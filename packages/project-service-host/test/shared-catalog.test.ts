import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { expect, it, vi } from "vitest";
import { applyProjectAuthorizationMigration, applySharedCatalogMigration,
  ProjectAuthorizationService, canPerformProjectAction, type SqlPool } from "@vera/project-authorization";
import { applyProjectDocumentsMigration, applyProjectCommentsMigration, applyProjectHistoryMigration,
  applyProjectIdeasMigration, applyProjectSubtitleCopiesMigration, applyProjectPresenterRecordingsMigration, ProjectDocumentService,
  ProjectCommentService, ResearchChoiceReadService, createProjectApiHandler } from "@vera/project-documents";
import { applyProjectBuildsMigration, ProjectAgentPairingService, ProjectAgentAuthenticationService,
  AGENT_PROTOCOL_VERSION, createProjectBuildPairingApiHandler, agentResponseDelivery, createProjectBuildHttpHandler,
  ProjectBuildStatusService, ProjectBuildSubmissionService, ProjectResolveInventoryService } from "@vera/project-builds";
import { applyProjectCollaborationMigration } from "@vera/project-collaboration";
import { allRows } from "../../project-builds/test/all-rows.js";
import { checkedDocument, sha256 } from "../../project-documents/src/model.js";
import { extrasDocumentFor, initialProject } from "../../project-documents/test/helpers.js";
import { catalogIdentity } from "../src/qa-identity.js";
import { parseSharedCatalogConfig } from "../src/qa-config.js";
import { createAccountAuthoringHandler } from "../src/account-session.js";
import { listenQaHttp } from "../src/http.js";
import { createResearchReaderPort } from "../src/research-readers.js";
import { unusedLoopbackPort } from "./loopback-port.js";
import { createSharedResearchAccess, RESEARCH_CREDENTIAL_PATH } from "../src/shared-research.js";

/* eslint-disable @typescript-eslint/require-await -- isolated fixture implements async ports. */
vi.setConfig({ testTimeout: 120_000 });

it("maps the four roles to the closed Authoring permission matrix", () => {
  const reader = ["view_document","view_history","view_comments","view_build_results","comment","capture_read"];
  const editor = ["edit_document","create_checkpoint","preview_build","capture_create","capture_configure",
    "capture_request_now","capture_request_on_build","capture_commit","capture_select","capture_use_preview"];
  const producer = ["approve_checkpoint","release_build","manage_members","manage_settings","choose_release_destination",
    "apply_regeneration_plan","capture_use_release","capture_pin"];
  for (const role of ["producer","editor","researcher","viewer"]) {
    for (const action of [...reader, ...editor, ...producer,"link_research","read_research","invalid"]) {
      expect(canPerformProjectAction(role, action), role + ":" + action).toBe(reader.includes(action) ||
        (["producer","editor"].includes(role) && editor.includes(action)) ||
        (role === "producer" && producer.includes(action)));
    }
  }
  for (const role of ["owner","administrator",null]) {
    expect(canPerformProjectAction(role, "view_document")).toBe(false);
  }
});

it("requires explicit shared database and trusted identity configuration", async () => {
  const sha = "a".repeat(40);
  const env = {
    VERA_STT_MODE: "shared-catalog", VERA_STT_SHARED_HOST: "127.0.0.1",
    VERA_STT_SHARED_PORT: "38429", VERA_STT_SOURCE_SHA: sha,
    VERA_STT_SHARED_DATABASE_URL: "postgresql://vera_authoring_runtime:synthetic@127.0.0.1/catalog_synthetic",
  };
  const database = { databaseName: "catalog_synthetic", databaseOid: "16384", systemIdentifier: "7654321098765432100" };
  expect(parseSharedCatalogConfig(env, sha, database)).toMatchObject({ databaseUser: "vera_authoring_runtime" });
  for (const override of [
    { VERA_STT_MODE: "development-qa" }, { VERA_STT_QA_IDENTITY_FILE: "/tmp/qa" },
    { VERA_STT_SHARED_DATABASE_URL: env.VERA_STT_SHARED_DATABASE_URL + "?options=bad" },
    { VERA_STT_SHARED_DATABASE_URL: env.VERA_STT_SHARED_DATABASE_URL.replace("vera_authoring_runtime","root") },
  ]) expect(() => parseSharedCatalogConfig({ ...env,...override },sha,database)).toThrow();
  expect(() => parseSharedCatalogConfig(env,sha,{ ...database, databaseName: "different" })).toThrow();
  const personId = randomUUID();
  const identity = catalogIdentity({ async verifyCatalogPerson(req) {
    if (req.headers.get("authorization") !== "Bearer synthetic") throw new Error("unverified");
    return { personId };
  } });
  await expect(identity.authenticate(new Request("https://test.invalid", { headers: { "x-vera-person": personId } }))).rejects.toThrow();
  await expect(identity.authenticate(new Request("https://test.invalid", { headers: { authorization: "Bearer synthetic" } })))
    .resolves.toEqual({ issuer: "vera-catalog", subject: personId });
});

it("retries a person's first request when a parallel one inserts the same actor row, within a limit", async () => {
  const personId = randomUUID();
  const service = (conflicts: number) => {
    let inserts = 0;
    const auth = new ProjectAuthorizationService({ connect: async () => ({
      query: async <R>(sql: string) => {
        if (sql.startsWith("INSERT") && inserts++ < conflicts) throw Object.assign(new Error("conflict"), { code: "40001" });
        return { rows: (sql.startsWith("SELECT") ? [{ id: personId }] : []) as R[] };
      },
    }) }, undefined, "shared-catalog");
    return { resolve: () => auth.resolveActor({ issuer: "vera-catalog", subject: personId }), inserts: () => inserts };
  };
  await expect(service(1).resolve()).resolves.toEqual({ principalKind: "user", principalId: personId });
  const busy = service(Infinity);
  await expect(busy.resolve()).rejects.toThrow("serialization_conflict");
  expect(busy.inserts()).toBe(3);
});

it("edits as a catalog-only member, refuses stale leases and legacy actors, preserves archives and checks current mentions", async () => {
  const db = new PGlite();
  await db.waitReady;
  try {
    await db.exec(`
      CREATE TABLE public.users(id uuid PRIMARY KEY, display_name text NOT NULL DEFAULT '', admission_disabled boolean NOT NULL DEFAULT false, admission_generation bigint NOT NULL DEFAULT 0);
      CREATE TABLE public.projects(id uuid PRIMARY KEY, state text NOT NULL DEFAULT 'active',
        name text NOT NULL DEFAULT 'Synthetic', version integer NOT NULL DEFAULT 1);
      CREATE TABLE public.project_members(project_id uuid REFERENCES public.projects(id), user_id uuid REFERENCES public.users(id),
        role text NOT NULL, version integer NOT NULL, PRIMARY KEY(project_id,user_id));
      -- This is a synthetic catalog contract; restricted-role and lock-order
      -- evidence against the real Research migrations is separate.
      CREATE FUNCTION public.lock_authoring_membership(p uuid,u uuid)
        RETURNS TABLE(stored_role text,generation integer,admission_generation bigint)
        LANGUAGE plpgsql AS $$ BEGIN
          PERFORM id FROM public.users WHERE id=u FOR SHARE;
          RETURN QUERY SELECT m.role,m.version,a.admission_generation FROM public.project_members m
            JOIN public.users a ON a.id=m.user_id WHERE m.project_id=p AND m.user_id=u AND NOT a.admission_disabled FOR SHARE OF m;
        END $$;
      CREATE FUNCTION public.lock_authoring_memberships(p uuid,us uuid[])
        RETURNS TABLE(user_id uuid,stored_role text,generation integer,admission_generation bigint)
        LANGUAGE plpgsql AS $$ BEGIN
          PERFORM id FROM public.users WHERE id=ANY(us) ORDER BY id FOR SHARE;
          RETURN QUERY SELECT m.user_id,m.role,m.version,a.admission_generation FROM public.project_members m
            JOIN public.users a ON a.id=m.user_id WHERE m.project_id=p AND m.user_id=ANY(us) AND NOT a.admission_disabled ORDER BY m.user_id FOR SHARE OF m;
        END $$;
      CREATE SCHEMA stt_authoring;
      SET search_path TO stt_authoring,pg_catalog,pg_temp;
    `);
    for (const migrate of [applyProjectAuthorizationMigration,applyProjectDocumentsMigration,applyProjectCommentsMigration,
      applyProjectHistoryMigration,applyProjectIdeasMigration,applyProjectSubtitleCopiesMigration,
      applyProjectPresenterRecordingsMigration,applyProjectBuildsMigration,
      applyProjectCollaborationMigration]) await migrate(db);
    const pool: SqlPool = { connect: async () => db };
    const legacy = new ProjectAuthorizationService(pool);
    const legacyDocs = new ProjectDocumentService(pool, legacy);
    const old = await legacy.resolveActor({ issuer: "urn:legacy", subject: "person" });
    const archive = initialProject();
    await legacyDocs.createProject(old, archive);
    const oldLease = await legacy.openWriteSession(archive.projectId, old);
    const collision = randomUUID();
    await db.query("INSERT INTO vera_identity_actors(id,issuer,subject) VALUES($1,'vera-catalog',$1::uuid::text)",[collision]);
    const snapshot = async () => {
      const tables = ["vera_identity_actors","vera_project_members","vera_project_membership_audit","vera_project_write_sessions",
        "stt_projects","stt_document_heads","stt_document_revisions"];
      const data = [];
      for (const table of tables) {
        const filter = table === "vera_identity_actors" ? "WHERE id IN ($1,$2)" :
          table === "stt_projects" ? "WHERE id=$1" : "WHERE project_id=$1";
        const params = table === "vera_identity_actors" ? [old.principalId,collision] : [archive.projectId];
        // Only original fields: new lease columns do not rewrite old values.
        const select = table === "vera_project_write_sessions" ? "to_jsonb(t)-'catalog_generation'-'admission_generation'" : "to_jsonb(t)";
        const rows = await db.query("SELECT " + select + " AS row FROM " + table + " t " + filter + " ORDER BY to_jsonb(t)::text",params);
        data.push(rows.rows);
      }
      return sha256(JSON.stringify(data));
    };
    const archiveDigest = await snapshot();
    await applySharedCatalogMigration(db);
    await applySharedCatalogMigration(db);
    await db.exec("SET search_path TO pg_catalog,stt_authoring,pg_temp");
    const researchAccess = createSharedResearchAccess(pool, "http://127.0.0.1:38429", "synthetic-secret");
    const auth = new ProjectAuthorizationService(pool, undefined, "shared-catalog", researchAccess.readRoleChangedBy);
    const docs = new ProjectDocumentService(pool,auth);
    const comments = new ProjectCommentService(pool,auth);
    const ids = { owner: randomUUID(), admin: randomUUID(), editor: randomUUID(), researcher: randomUUID(),
      viewer: randomUUID(), outsider: randomUUID() };
    const projectId = randomUUID();
    const otherId = randomUUID();
    for (const id of [old.principalId, collision, ...Object.values(ids)]) await db.query("INSERT INTO public.users(id) VALUES($1)",[id]);
    for (const id of [projectId, otherId, archive.projectId]) await db.query("INSERT INTO public.projects(id) VALUES($1)",[id]);
    await db.query("UPDATE public.users SET display_name='Synthetic Viewer' WHERE id=$1",[ids.viewer]);
    await db.query("UPDATE public.users SET display_name='private@example.invalid' WHERE id=$1",[ids.editor]);
    let generation = 10;
    for (const role of ["owner","admin","editor","researcher","viewer"] as const) {
      await db.query("INSERT INTO public.project_members VALUES($1,$2,$3,$4)",
        [projectId,ids[role],role === "admin" ? "administrator" : role,generation++]);
    }
    for (const id of [old.principalId,collision]) await db.query("INSERT INTO public.project_members VALUES($1,$2,'editor',$3)",[projectId,id,generation++]);
    await db.query("INSERT INTO public.project_members VALUES($1,$2,'editor',$3)",[archive.projectId,ids.editor,generation++]);
    await db.query("INSERT INTO public.project_members VALUES($1,$2,'editor',$3)",[otherId,ids.outsider,generation++]);
    const resolve = (subject: string) => auth.resolveActor({ issuer:"vera-catalog",subject });
    const owner = await resolve(ids.owner);
    const editor = await resolve(ids.editor);
    const researcher = await resolve(ids.researcher);
    await expect(resolve(old.principalId)).rejects.toMatchObject({status:403});
    await expect(resolve(collision)).rejects.toMatchObject({status:403});
    await expect(auth.resolveActor({issuer:"urn:legacy",subject:"person"})).rejects.toMatchObject({status:401});
    await expect(auth.authorizeRequest(projectId,old,"view_document")).rejects.toMatchObject({status:403});
    await expect(auth.authorizeRequest(archive.projectId,editor,"view_document")).rejects.toMatchObject({status:403});
    await expect(auth.authorizeRequest(otherId,editor,"view_document")).rejects.toMatchObject({status:403});
    await expect(auth.authorizeRequest(projectId,await resolve(ids.admin),"manage_members")).resolves.toMatchObject({role:"producer"});
    await expect(auth.authorizeRequest(projectId,researcher,"comment")).resolves.toMatchObject({role:"researcher",admissionGeneration:"0"});
    await expect(auth.openWriteSession(projectId,researcher)).rejects.toMatchObject({status:403});
    await expect(auth.changeMembership(projectId,owner,ids.editor,null)).rejects.toMatchObject({status:403});
    await expect(docs.createProject(owner,initialProject(projectId))).rejects.toMatchObject({status:403});

    // Synthetic F3 seed, deliberately without an Authoring membership row.
    const { document,rowId } = extrasDocumentFor(projectId);
    const checked = checkedDocument(document,projectId);
    const create = randomUUID();
    await db.query("INSERT INTO stt_projects(id,title,created_by,client_create_request_id,create_request_digest) VALUES($1,$2,$3,$4,$5)",
      [projectId,"Catalog project",owner.principalId,create,checked.digest]);
    await db.query("INSERT INTO stt_document_heads(project_id,document_id,revision,document_json,content_digest,updated_by) VALUES($1,$2,0,$3,$4,$5)",
      [projectId,document.id,checked.documentJson,checked.digest,owner.principalId]);
    await db.query("INSERT INTO stt_document_revisions(project_id,revision,document_id,actor_id,client_mutation_id,request_digest,content_digest,document_json) VALUES($1,0,$2,$3,$4,$5,$5,$6)",
      [projectId,document.id,owner.principalId,create,checked.digest,checked.documentJson]);
    expect((await db.query("SELECT * FROM vera_project_members WHERE project_id=$1",[projectId])).rows).toHaveLength(0);
    const identity = catalogIdentity({ async verifyCatalogPerson(req) {
      const bearer = req.headers.get("authorization");
      if (!bearer?.startsWith("Bearer test-")) throw new Error("unverified");
      const id = ids[bearer.slice(12) as keyof typeof ids];
      if (!id) throw new Error("unverified");
      return {personId:id};
    } });
    const api = createProjectApiHandler({ identity,authorization:auth,documents:docs,comments });
    const request = (path: string, who: string, method = "GET", data?: unknown) => api(new Request("https://test.invalid/v1/projects/"+projectId+path,{
      method, headers:{authorization:"Bearer test-"+who,"content-type":"application/json"},
      ...(data === undefined ? {} : {body:JSON.stringify(data)}),
    }));
    let roleChangedBy: unknown = "Mira Chen", researchStatus = 200;
    const attribution = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
      const target = new URL(url instanceof Request ? url.url : url), headers = new Headers(options?.headers);
      expect(target.origin).toBe("http://127.0.0.1:38429");
      if (target.pathname === RESEARCH_CREDENTIAL_PATH) {
        expect(options?.method).toBe("POST");
        expect(headers.has("authorization")).toBe(false);
        if (typeof options?.body !== "string") throw new Error("Missing Research credential request");
        const { personId, admissionGeneration } = JSON.parse(options.body) as {
          personId: string; admissionGeneration: string;
        };
        expect(admissionGeneration).toBe("0");
        expect([ids.researcher, ids.viewer]).toContain(personId);
        return new Response(null, { status: 204, headers: { "X-Vera-Research-Credential": "test-" + personId } });
      }
      expect(options?.method).toBe("GET");
      expect(target.pathname).toBe(`/api/authoring/projects/${projectId}/my-role-changed-by`);
      const affected = headers.get("authorization") === "Bearer test-" + ids.researcher;
      if (!affected) expect(headers.get("authorization")).toBe("Bearer test-" + ids.viewer);
      expect(target.search).toBe(affected ? "?membershipVersion=13" : "?membershipVersion=14");
      return Response.json({ roleChangedBy: affected ? roleChangedBy : null }, { status: researchStatus });
    });
    try {
      expect(await (await request("/access", "researcher")).json()).toMatchObject({
        role: "researcher", admissionGeneration: "0", roleChangedBy: "Mira Chen",
      });
      expect(attribution).toHaveBeenCalledTimes(2);
      roleChangedBy = "Rina Shah";
      expect(await (await request("/access", "researcher")).json()).toMatchObject({ roleChangedBy: "Rina Shah" });
      const viewerAccess: unknown = await (await request("/access", "viewer")).json();
      expect(viewerAccess).toMatchObject({ actorId: ids.viewer, displayName: "Synthetic Viewer" });
      expect(viewerAccess).not.toHaveProperty("roleChangedBy");
      expect(attribution).toHaveBeenCalledTimes(6);
      expect((await request("/access", "outsider")).status).toBe(403);
      expect(attribution).toHaveBeenCalledTimes(6);
      for (const [status, name] of [[200, null], [200, "  "], [200, ids.owner],
        [200, "private@example.invalid"], [200, 42], [404, null], [500, null]] as const) {
        researchStatus = status;
        roleChangedBy = name;
        const response = await request("/access", "researcher");
        expect(response.status).toBe(200);
        expect(await response.json()).not.toHaveProperty("roleChangedBy");
      }
    } finally { attribution.mockRestore(); }
    expect((await request("/members/"+ids.editor,"owner","PATCH",{role:null})).status).toBe(403);
    expect(await auth.listActiveProjectMembers(projectId,owner)).toEqual(expect.arrayContaining([
      // Names come from the catalog person; an address-shaped name is never shown.
      {actorId:ids.viewer,role:"viewer",membershipVersion:14,displayName:"Synthetic Viewer"},
      {actorId:ids.editor,role:"editor",membershipVersion:12},
    ]));
    expect((await comments.getMentionTargets(projectId,researcher)).targets).toContainEqual({actorId:ids.viewer});
    const threadId = randomUUID();
    await expect(comments.applyOperation(projectId,researcher,{expectedCommentRevision:0,clientMutationId:randomUUID(),operation:{
      kind:"create",threadId,messageId:randomUUID(),body:"Synthetic catalog mention",mentionActorIds:[ids.viewer],anchor:{kind:"block",blockId:rowId},
    }})).resolves.toMatchObject({commentRevision:1});
    // Research reads use only the catalog person's own credential; an old
    // actor's credential never answers for anyone.
    const research = vi.fn<typeof fetch>(async () => Response.json({},{status:403}));
    const readers = createResearchReaderPort({readers:[{issuer:"urn:legacy",subject:"person",bearer:"old-credential"},
      {issuer:"vera-catalog",subject:ids.editor,bearer:"editor-credential"}]},pool,research);
    await expect(readers.readCurrentClip(researcher,projectId,rowId)).rejects.toMatchObject({name:"ResearchReadDeniedError"});
    await expect(new ResearchChoiceReadService(docs,readers).list(projectId,old)).rejects.toMatchObject({status:403});
    expect(research).not.toHaveBeenCalled();
    await expect(readers.readCurrentClip(editor,projectId,rowId)).rejects.toMatchObject({name:"ResearchReadDeniedError"});
    expect(new Headers(research.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer editor-credential");
    const lease = await auth.openWriteSession(projectId,editor);
    const before = await docs.getDocument(projectId,editor);
    const changed = {...before.document,title:"Edited in shared mode"};
    const write = (writeSessionId: string, expectedRevision: number, title: string) => request("/document","editor","PUT",
      {writeSessionId,expectedRevision,clientMutationId:randomUUID(),document:{...changed,title}});
    expect((await write(lease,before.revision,changed.title)).status).toBe(200);
    await db.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=$2",[projectId,ids.editor]);
    expect((await write(lease,1,"Removed edit")).status).toBe(403);
    await db.query("INSERT INTO public.project_members VALUES($1,$2,'editor',$3)",[projectId,ids.editor,generation++]);
    expect((await write(lease,1,"Stale edit")).status).toBe(409);
    const fresh = await auth.openWriteSession(projectId,editor);
    await db.query("UPDATE public.users SET admission_generation=admission_generation+1 WHERE id=$1",[ids.editor]);
    expect((await write(fresh,1,"Old admission")).status).toBe(409);
    await db.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=$2",[projectId,ids.viewer]);
    expect((await comments.getMentionTargets(projectId,researcher)).targets).not.toContainEqual({actorId:ids.viewer});
    await expect(comments.applyOperation(projectId,researcher,{expectedCommentRevision:1,clientMutationId:randomUUID(),operation:{
      kind:"reply",threadId,messageId:randomUUID(),body:"Stale mention",mentionActorIds:[ids.viewer],
    }})).rejects.toMatchObject({status:403});
    // An edit keeps a mention of someone who has since left, but adds only current catalog members.
    // The saved title change above is comment revision 2.
    const mentioned = async () => (await comments.getComments(projectId,researcher)).threads[0]!.messages[0]!;
    const { id: messageId } = await mentioned();
    const edit = async (expectedCommentRevision: number, body: string, mentionActorIds: string[]) => await comments.applyOperation(projectId,researcher,
      {expectedCommentRevision,clientMutationId:randomUUID(),operation:{kind:"edit",threadId,messageId,body,mentionActorIds}});
    await expect(edit(2,"Edited, viewer has left",[ids.viewer])).resolves.toMatchObject({commentRevision:3});
    await expect(edit(3,"Adds a member",[ids.viewer,ids.editor])).resolves.toMatchObject({commentRevision:4});
    await expect(edit(4,"Adds a stranger",[ids.viewer,randomUUID()])).rejects.toMatchObject({status:403});
    expect(await mentioned()).toMatchObject({body:"Adds a member",mentionActorIds:[ids.viewer,ids.editor]});
    expect((await docs.getDocument(projectId,editor)).document.title).toBe(changed.title);
    await auth.closeWriteSession(oldLease);
    await expect(db.query("UPDATE stt_projects SET title='rewritten' WHERE id=$1",[archive.projectId])).rejects.toThrow();
    await expect(db.query("DELETE FROM vera_identity_actors WHERE id=$1",[old.principalId])).rejects.toThrow();
    expect(await snapshot()).toBe(archiveDigest);

    // Ticket binds both clocks and the verified browser session; stale
    // credentials cannot be redeemed after an admission or membership change.
    const browserOrigin = "https://test.invalid";
    const ticketAccount = createAccountAuthoringHandler(browserOrigin,{
      identity,sessions:{session:async () => ({sessionId:"synthetic",authorization:"Bearer test-editor",csrfToken:"x".repeat(32)}),
        signIn:async () => Response.json({}),signOut:async () => Response.json({})},
    },auth,api);
    const ticketPath = browserOrigin+"/authoring/projects/"+projectId+"/collaboration-ticket";
    const issueTicket = async () => {
      const access = await auth.authorizeRequest(projectId,editor,"view_document");
      const result = await ticketAccount.handle(new Request(ticketPath,{method:"POST",
        headers:{origin:browserOrigin,"sec-fetch-site":"same-origin","x-vera-authoring":"1","x-vera-csrf":"x".repeat(32),
          "content-type":"application/json"},body:JSON.stringify({actorId:ids.editor,membershipVersion:access.membershipVersion,
            admissionGeneration:access.admissionGeneration})}));
      expect(result?.status).toBe(200);
      return await result!.json() as {ticket:string;bindingId:string};
    };
    const redeem = (proof:string) => ticketAccount.browserUpgrade!.redeem(new Request(browserOrigin),projectId,proof);
    const firstTicket = await issueTicket();
    const active = await redeem(firstTicket.ticket);
    await active.assertCurrent();
    const staleTicket = await issueTicket();
    await db.query("UPDATE public.users SET admission_generation=admission_generation+1 WHERE id=$1",[ids.editor]);
    await expect(active.assertCurrent()).rejects.toMatchObject({status:409});
    await expect(redeem(staleTicket.ticket)).rejects.toMatchObject({status:409});
    const regrantTicket = await issueTicket();
    await db.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=$2",[projectId,ids.editor]);
    await expect(redeem(regrantTicket.ticket)).rejects.toMatchObject({status:403});
    await db.query("INSERT INTO public.project_members VALUES($1,$2,'editor',$3)",[projectId,ids.editor,generation++]);
    await expect(redeem(regrantTicket.ticket)).rejects.toMatchObject({status:409});
    const newTicket = await issueTicket();
    expect(newTicket.bindingId).not.toBe(firstTicket.bindingId);
    const newGrant = await redeem(newTicket.ticket);
    await newGrant.assertCurrent();
    await expect(redeem(newTicket.ticket)).rejects.toMatchObject({status:403});
    active.release(); newGrant.release();

    // Offer and paired agent retain their issuer's original generation, even
    // when the same producer is re-invited with the same role.
    const pairing = new ProjectAgentPairingService(pool,auth);
    const agents = new ProjectAgentAuthenticationService(pool,auth);
    const offerInput = {agentLabel:"Synthetic",protocolVersion:AGENT_PROTOCOL_VERSION};
    const consume = (offerToken:string) => pairing.consumeOffer({projectId,offerToken,protocolVersion:AGENT_PROTOCOL_VERSION,
      capabilities:["free_package_v1"]});
    const oldOffer = await pairing.createOffer(projectId,owner,offerInput);
    const paired = await consume((await pairing.createOffer(projectId,owner,offerInput)).offerToken);
    await expect(agents.heartbeat(paired)).resolves.toMatchObject({authenticated:true});

    // Hold a prepared Preview at the HTTP send boundary. The Producer's Mac
    // still has access, but a new membership must not revive the Editor's build.
    await docs.putSettings(projectId, owner, { expectedSettingsRevision: 0, clientMutationId: randomUUID(),
      settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId,
        version: 1, settingsHash: sha256("synthetic settings") } });
    const head = await docs.getDocument(projectId, owner);
    const submissions = new ProjectBuildSubmissionService(pool, auth, async () => undefined);
    const status = new ProjectBuildStatusService(pool, auth, agents);
    const built = await submissions.submit(projectId, editor, { buildClass: "preview", mode: "free",
      expectedRevision: head.revision, expectedDigest: head.digest, idempotencyKey: randomUUID(),
      selectedSources: [], render: false, delivery: false });
    const { leaseEpoch } = await status.claim(paired, built.jobId);
    const buildApi = createProjectBuildHttpHandler({ authorization: auth, identity, submissions, status, agents,
      resolveInventory: new ProjectResolveInventoryService(auth, agents) });
    const port = await unusedLoopbackPort();
    let replaceMembership = false;
    let afterRevocation: Awaited<ReturnType<typeof allRows>> | undefined;
    const server = await listenQaHttp("127.0.0.1", port, async request => {
      const prepared = await buildApi(request);
      if (replaceMembership) {
        await db.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=$2", [projectId, ids.editor]);
        await db.query("INSERT INTO public.project_members VALUES($1,$2,'editor',$3)", [projectId, ids.editor, generation++]);
        afterRevocation = await allRows(db);
      }
      return prepared;
    });
    try {
      const read = () => fetch(`http://127.0.0.1:${port}/v1/agent/projects/${projectId}/jobs/${built.jobId}/leases/${leaseEpoch}/frozen`, {
        headers: { authorization: "Bearer " + paired.agentToken, "x-agent-credential-version": String(paired.credentialVersion) },
      });
      const allowed = await read();
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toMatchObject({ documentDigest: head.digest, source: { kind: "saved_head" } });
      replaceMembership = true;
      const withheld = await read();
      expect(withheld.status).toBe(409);
      expect(await withheld.json()).toEqual({ error: "submitter_access_changed" });
      expect(await allRows(db)).toEqual(afterRevocation);
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }

    const pairingApi = createProjectBuildPairingApiHandler({authorization:auth,identity,pairing,agents});
    const responseBeforeRemoval = await pairingApi(new Request(browserOrigin+"/v1/agent/projects/"+projectId+"/heartbeat",
      {method:"POST",headers:{authorization:"Bearer "+paired.agentToken,"x-agent-credential-version":"1"}}));
    expect(responseBeforeRemoval.status).toBe(200);
    const deliver = agentResponseDelivery(responseBeforeRemoval);
    expect(deliver).toBeDefined();
    const enqueue = vi.fn();
    await deliver!(enqueue);
    expect(enqueue).toHaveBeenCalledTimes(1);
    await db.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=$2",[projectId,ids.owner]);
    await expect(agents.heartbeat(paired)).rejects.toMatchObject({status:401});
    await expect(deliver!(enqueue)).rejects.toMatchObject({status:401});
    expect(enqueue).toHaveBeenCalledTimes(1);
    await db.query("INSERT INTO public.project_members VALUES($1,$2,'owner',$3)",[projectId,ids.owner,generation++]);
    await expect(consume(oldOffer.offerToken)).rejects.toMatchObject({status:401});
    await expect(agents.pollAssignedJobs(paired)).rejects.toMatchObject({status:401});
    await expect(pairing.rotateAgent(projectId,owner,paired.agentId)).rejects.toMatchObject({status:404});
    expect((await pairing.readiness(projectId,researcher)).agents).toEqual([]);
    const freshAgent = await consume((await pairing.createOffer(projectId,owner,offerInput)).offerToken);
    await expect(agents.heartbeat(freshAgent)).resolves.toMatchObject({authenticated:true});
    expect((await pairing.readiness(projectId,researcher)).agents).toHaveLength(1);
    await db.query("UPDATE public.users SET admission_generation=admission_generation+1 WHERE id=$1",[ids.owner]);
    await expect(agents.heartbeat(freshAgent)).rejects.toMatchObject({status:401});
    await expect(pairing.rotateAgent(projectId,owner,freshAgent.agentId)).rejects.toMatchObject({status:404});
    expect(await snapshot()).toBe(archiveDigest);

    const signIn = vi.fn(async () => Response.json({url:"/legacy"}));
    const account = createAccountAuthoringHandler("https://test.invalid",{
      identity,scriptPresence:false,sessions:{session:async () => ({sessionId:"synthetic",authorization:"Bearer test-editor",csrfToken:"x".repeat(32)}),
        signIn,signOut:async () => Response.json({ok:true})},
    },auth,api);
    const response = await account.handle(new Request("https://test.invalid/authoring/account/sign-in",{method:"POST",
      headers:{origin:"https://test.invalid","sec-fetch-site":"same-origin","x-vera-authoring":"1"}}));
    expect(response?.status).toBe(403);
    expect(signIn).not.toHaveBeenCalled();
    expect(account.browserUpgrade).toBeUndefined();
  } finally { await db.close(); }
});
