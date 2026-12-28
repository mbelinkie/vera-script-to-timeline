import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, statfs } from "node:fs/promises";
import { request as nodeRequest } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProjectAuthorizationService } from "@vera/project-authorization";
import { type BuildRequestEmail, type BuildRequestEmailOptions, AGENT_PROTOCOL_VERSION, ProjectAgentAuthenticationService, ProjectAgentPairingService,
  ProjectBuildStatusService, ProjectBuildSubmissionService } from "@vera/project-builds";
import { BROWSER_COLLABORATION_PROTOCOL, BROWSER_TICKET_PREFIX, CollaborationClient, decodeMessage,
  type Message } from "@vera/project-collaboration";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { MAX_PROJECT_API_BODY_BYTES, PresenterRecordingsService, ProjectCommentService, ProjectDocumentService,
  type CommentView } from "@vera/project-documents";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { checkedDocument } from "../../project-documents/src/model.js";
import { extrasDocumentFor, initialProject } from "../../project-documents/test/helpers.js";
import { readHistorySize } from "../src/history-size.js";
import { applyQaMigrations, assertSharedDatabaseTarget } from "../src/migrate.js";
import { createQaPgPool, createSharedCatalogPgPool, type QaPgPool } from "../src/pg-pool.js";
import type { QaConfig, SharedCatalogConfig } from "../src/qa-config.js";
import { digestAuthoringRecords, relocateAuthoringArchive } from "../src/relocate-archive.js";
import { startSharedCatalogServer, type QaRunningServer } from "../src/serve.js";
import { SharedAdmissionGate } from "../src/shared-admission-fence.js";
import { browserCommands, projectWrites } from "./project-writes.js";
import { hasPostgres, startDisposablePostgres, type DisposablePostgres } from "./disposable-postgres.js";
import { allRows, refusedWithoutChange } from "../../project-builds/test/all-rows.js";
import { unusedLoopbackPort } from "./loopback-port.js";
import { migrateShared, ownAuthoringSchema, provisionCatalog, seedPerson } from "./shared-postgres-fixture.js";

// Only free disk space is made up, so the size warnings do not depend on this computer.
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, statfs: vi.fn(real.statfs) };
});
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
const CATALOG = "vera_catalog_synthetic", LEGACY = "vera_stt_qa_legacy";
const people = ["owner", "administrator", "editor", "second", "researcher", "viewer", "outsider"] as const;
type Person = (typeof people)[number];

describe.skipIf(!hasPostgres)("the shared Authoring server under its restricted PostgreSQL login", () => {
  let postgres: DisposablePostgres, admin: pg.Client, runtime: QaPgPool, server: QaRunningServer, root: string, origin: string;
  let config: SharedCatalogConfig;
  let start: (buildRequestEmail?: BuildRequestEmailOptions) => Promise<QaRunningServer>;
  let archive: Record<string, string>, legacyProject: string, legacyActor: string;
  const ids = {} as Record<Person, string>;
  const sessions = new Map<string, { sessionId: string; authorization: string; csrfToken: string }>();
  const bearers = new Map<string, string>();
  const projectId = randomUUID(), otherId = randomUUID(), rolesId = randomUUID(),
    archivedId = randomUUID(), deletedId = randomUUID();
  let generation = 100;

  const member = async (project: string, who: Person, role: string) => {
    await admin.query("INSERT INTO public.project_members VALUES($1,$2,$3,$4)", [project, ids[who], role, generation++]);
  };
  const remove = async (who: Person) => {
    await admin.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=$2", [projectId, ids[who]]);
  };
  const call = (who: Person, path: string, method = "GET", body?: unknown, extra: Record<string, string> = {}) =>
    fetch(origin + "/authoring" + path, { method, headers: { cookie: "s=" + who, origin, "sec-fetch-site": "same-origin",
      "x-vera-authoring": "1", "x-vera-csrf": sessions.get("s=" + who)!.csrfToken, "content-type": "application/json", ...extra },
      ...(body !== undefined && { body: JSON.stringify(body) }) });
  const lease = async (who: Person, project = projectId) => {
    const response = await call(who, `/projects/${project}/write-session`, "POST", {});
    return { status: response.status, id: (await response.json() as { writeSessionId?: string }).writeSessionId ?? "" };
  };
  const live = async (who: Person, project = projectId) => {
    const access = await (await call(who, `/projects/${project}/access`)).json() as Record<string, unknown>;
    const issued = await call(who, `/projects/${project}/collaboration-ticket`, "POST", {
      actorId: access.actorId, membershipVersion: access.membershipVersion, admissionGeneration: access.admissionGeneration });
    expect(issued.status).toBe(200);
    const { ticket } = await issued.json() as { ticket: string };
    const connect = () => new WebSocket(origin.replace("http", "ws") + `/authoring/projects/${project}/collaboration`,
      [BROWSER_COLLABORATION_PROTOCOL, BROWSER_TICKET_PREFIX + ticket], { headers: { cookie: "s=" + who, origin } });
    return { ticket, connect };
  };
  const join_ = async (who: Person, project = projectId) => {
    const { connect } = await live(who, project);
    const socket = connect();
    const client = new CollaborationClient();
    const frames: Message[] = [];
    let code: number | undefined;
    socket.binaryType = "nodebuffer";
    socket.on("message", (data: Buffer) => {
      const bytes = new Uint8Array(data);
      const message = bytes[0] === 7 ? null : decodeMessage(bytes);
      if (message) { frames.push(message); client.receive(bytes); }
    });
    const closed = new Promise<number>(resolve => socket.on("close", c => { code = c; client.detached(); resolve(c); }));
    await new Promise<void>((resolve, reject) => { socket.on("open", resolve); socket.on("error", reject); });
    client.attach({ send: bytes => { if (socket.readyState === WebSocket.OPEN) socket.send(bytes); }, close: () => { socket.close(); } });
    await client.whenSynced();
    return { client, socket, frames, closed, code: () => code };
  };
  const type = (client: CollaborationClient, text: string) => {
    client.change(value => {
      const row = (value as unknown as { document: ScriptDocumentV2 }).document.activeDraft.blocks.find(b => b.type === "narration")!;
      row.text += text;
    });
  };

  beforeAll(async () => {
    postgres = await startDisposablePostgres();
    root = await mkdtemp("/tmp/vera1256-host-");
    const bootstrap = new pg.Client({ connectionString: postgres.url("operator", "postgres") });
    await bootstrap.connect();
    await bootstrap.query(`CREATE DATABASE ${CATALOG}`);
    // The development database has its own ordinary owner, as today.
    await bootstrap.query("CREATE ROLE legacy_app LOGIN");
    await bootstrap.query(`CREATE DATABASE ${LEGACY} OWNER legacy_app`);
    await bootstrap.end();
    const legacyConfig = { deploymentMode: "development-qa", databaseUrl: postgres.url("legacy_app", LEGACY),
      databaseName: LEGACY, databaseUser: "legacy_app" } as QaConfig;
    const legacyPool = createQaPgPool(legacyConfig);
    await applyQaMigrations(legacyPool, legacyConfig);
    const auth = new ProjectAuthorizationService(legacyPool), documents = new ProjectDocumentService(legacyPool, auth);
    const old = await auth.resolveActor({ issuer: "urn:legacy", subject: "old-person" });
    const project = initialProject();
    await documents.createProject(old, project);
    const session = await auth.openWriteSession(project.projectId, old);
    await documents.putDocument(project.projectId, old, { document: { ...project.document, title: "Old second version" },
      expectedRevision: 0, clientMutationId: randomUUID(), writeSessionId: session });
    legacyProject = project.projectId; legacyActor = old.principalId;
    await legacyPool.close();

    admin = new pg.Client({ connectionString: postgres.url("operator", CATALOG) });
    await admin.connect();
    const identity = await provisionCatalog(admin, CATALOG);
    const move = { sourceUrl: postgres.url("operator", LEGACY), targetUrl: postgres.url("operator", CATALOG), stagingDatabase: "archive_staging" };
    archive = await relocateAuthoringArchive(move);
    await expect(relocateAuthoringArchive(move)).rejects.toThrow();
    await ownAuthoringSchema(admin);
    await migrateShared(postgres, identity);
    await migrateShared(postgres, identity);

    for (const who of people) {
      ids[who] = await seedPerson(admin, who);
      const authorization = "Bearer " + randomBytes(16).toString("hex");
      bearers.set(authorization, ids[who]);
      sessions.set("s=" + who, { sessionId: randomUUID(), authorization, csrfToken: randomBytes(32).toString("hex") });
    }
    // A catalog person whose id happens to equal an old actor's.
    await admin.query("INSERT INTO public.users(id,handle) VALUES($1,'collision')", [legacyActor]);
    for (const id of [projectId, otherId, rolesId, archivedId, deletedId, legacyProject]) await admin.query("INSERT INTO public.projects VALUES($1,'Synthetic')", [id]);
    await member(projectId, "owner", "owner");
    for (const who of ["administrator", "editor", "researcher", "viewer"] as const) await member(projectId, who, who);
    await member(projectId, "second", "editor");
    await member(otherId, "outsider", "owner");
    for (const id of [rolesId, archivedId, deletedId]) {
      for (const who of ["owner", "editor", "researcher", "viewer"] as const) await member(id, who, who);
    }
    await member(legacyProject, "editor", "editor");
    await admin.query("INSERT INTO public.project_members VALUES($1,$2,'editor',$3)", [projectId, legacyActor, generation++]);

    config = { deploymentMode: "shared-catalog", bindHost: "127.0.0.1", port: await unusedLoopbackPort(), sourceSha: "a".repeat(40),
      databaseUrl: postgres.url("vera_authoring_runtime", CATALOG), databaseUser: "vera_authoring_runtime", ...identity };
    runtime = createSharedCatalogPgPool(config);
    // F3's first open of a script, through the same restricted login.
    const db = await runtime.connect();
    try {
      for (const [id, who] of [[projectId, "owner"], [otherId, "outsider"], [rolesId, "owner"],
        [archivedId, "owner"], [deletedId, "owner"]] as const) {
        const shared = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
        await shared.resolveActor({ issuer: "vera-catalog", subject: ids[who] });
        const checked = checkedDocument(extrasDocumentFor(id).document, id), create = randomUUID();
        await db.query("INSERT INTO stt_projects(id,title,created_by,client_create_request_id,create_request_digest) VALUES($1,'Synthetic',$2,$3,$4)",
          [id, ids[who], create, checked.digest]);
        await db.query("INSERT INTO stt_document_heads(project_id,document_id,revision,document_json,content_digest,updated_by) VALUES($1,$2,0,$3,$4,$5)",
          [id, checked.document.id, checked.documentJson, checked.digest, ids[who]]);
        await db.query("INSERT INTO stt_document_revisions(project_id,revision,document_id,actor_id,client_mutation_id,request_digest,content_digest,document_json) VALUES($1,0,$2,$3,$4,$5,$5,$6)",
          [id, checked.document.id, ids[who], create, checked.digest, checked.documentJson]);
      }
    } finally { db.release?.(); }

    // Passed on purpose, past the types: the shared host must ignore this computer's own import job.
    const localOnly = { presenterImport: { root: join(root, "imports"), python: "/nonexistent", cwd: root } };
    await mkdir(localOnly.presenterImport.root, { mode: 0o700 });
    const admission = join(root, "admission"), countdownRoot = join(root, "countdowns");
    await mkdir(admission, { mode: 0o700 }); await mkdir(countdownRoot, { mode: 0o700 });
    const gate = new SharedAdmissionGate(admission);
    const admissionIdentity = { deployment: randomUUID(), database: identity, epoch: 1 };
    await gate.openVerified(await gate.initializeClosed(admissionIdentity, randomUUID()), () => Promise.resolve("b".repeat(64)));
    origin = `http://127.0.0.1:${config.port}`;
    start = (buildRequestEmail) => startSharedCatalogServer(config, {
      ...(buildRequestEmail && { buildRequestEmail }),
      countdownRoot, admission: { root: admission, identity: admissionIdentity }, collaborationMaterializeDelayMs: 50,
      verifiedIdentity: { verifyCatalogPerson: request => {
        const personId = bearers.get(request.headers.get("authorization") ?? "");
        return personId ? Promise.resolve({ personId }) : Promise.reject(new Error("unverified"));
      } },
      sessions: { session: request => Promise.resolve(sessions.get(request.headers.get("cookie") ?? "") ?? null),
        signIn: () => Promise.reject(new Error("front door only")), signOut: () => Promise.reject(new Error("front door only")) },
      ...localOnly,
    });
    server = await start();
  });
  afterAll(async () => {
    await server?.stop(); await runtime?.close(); await admin?.end(); postgres?.stop();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("gives each catalog role exactly its Authoring permissions through the real server", async () => {
    for (const [who, role] of [["owner", "producer"], ["administrator", "producer"], ["editor", "editor"],
      ["researcher", "researcher"], ["viewer", "viewer"]] as const) {
      expect(await (await call(who, `/projects/${projectId}/access`)).json(), who).toMatchObject({ role, actorId: ids[who] });
      const edits = role === "producer" || role === "editor";
      expect((await lease(who)).status, who + " edit").toBe(edits ? 200 : 403);
      expect((await call(who, `/projects/${projectId}/members`)).status, who + " roster").toBe(role === "producer" ? 200 : 403);
      expect((await call(who, `/projects/${projectId}/comments`)).status, who + " comments").toBe(200);
    }
    expect((await call("outsider", `/projects/${projectId}/access`)).status).toBe(403);
    expect((await lease("editor", otherId)).status).toBe(403);
    expect((await call("editor", `/projects/${otherId}/document`)).status).toBe(403);
    // A first open (Research #286) never adopts a project from before the catalog, even for its catalog member.
    expect((await call("editor", `/projects/${legacyProject}/open`, "POST", {})).status).toBe(403);
    // The catalog is the only writer: Authoring's own grant command refuses.
    expect((await call("owner", `/projects/${projectId}/members/${ids.viewer}`, "PATCH", { role: "editor" })).status).toBe(403);
    expect((await admin.query("SELECT 1 FROM stt_authoring.vera_project_members WHERE project_id=ANY($1)", [[projectId, otherId]])).rows).toEqual([]);
  });

  it("refuses every write from a catalog Researcher or Viewer and stores nothing", async () => {
    const auth = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    const documents = new ProjectDocumentService(runtime, auth);
    const owner = { principalKind: "user" as const, principalId: ids.owner };
    const { document } = await documents.getDocument(rolesId, owner);
    const attempts = await projectWrites({ documents, projectId: rolesId, document, owner, outsiderId: ids.outsider });
    const stored = async () => {
      const { rows: tables } = await admin.query<{ name: string }>(
        "SELECT tablename AS name FROM pg_tables WHERE schemaname='stt_authoring' ORDER BY 1");
      const contents: Record<string, string[]> = {};
      for (const { name } of tables) {
        contents[name] = (await admin.query<{ row: string }>(`SELECT t::text AS row FROM stt_authoring.${name} t ORDER BY 1`)).rows.map(r => r.row);
      }
      contents.members = (await admin.query<{ row: string }>("SELECT t::text AS row FROM public.project_members t ORDER BY 1")).rows.map(r => r.row);
      return contents;
    };
    // The first request of each person records their catalog actor.
    for (const who of ["editor", "researcher", "viewer"] as const) expect((await call(who, `/projects/${rolesId}/access`)).status).toBe(200);
    // A real, open Editor lease must be worthless to anybody else.
    const held = await lease("editor", rolesId);
    expect(held.status).toBe(200);
    // Opening a script live for the first time starts its live copy, whoever opens it.
    const editor = await join_("editor", rolesId);
    const before = await stored();
    for (const who of ["researcher", "viewer"] as const) {
      for (const extra of [{}, { "x-vera-write-session": held.id }]) {
        for (const { method, path, body } of attempts) {
          expect((await call(who, `/projects/${rolesId}${path}`, method, body, extra)).status, `${who} ${method} ${path || "/"}`).toBe(403);
        }
        for (const path of browserCommands) {
          expect((await call(who, path, "POST", { timelineProjectId: rolesId, document }, extra)).status, `${who} ${path}`).toBe(403);
        }
      }
      const reader = await join_(who, rolesId);
      expect(reader.client.canEdit).toBe(false);
      type(reader.client, " Refused change.");
      await vi.waitFor(() => { expect(reader.client.failure).toBe("action_not_allowed"); }, 5000);
      reader.socket.close();
      await reader.closed;
    }
    expect(await stored()).toEqual(before);
    expect(JSON.stringify(editor.client.read())).not.toContain("Refused change.");
    editor.socket.close();
    await editor.closed;
    // A Producer passes the same permission checks, except that nobody changes members or the project's name here.
    // The browser gateway offers Ideas to nobody; its two requests stop at the route.
    const own = await lease("owner", rolesId);
    for (const { method, path, body } of attempts) {
      const { status } = await call("owner", `/projects/${rolesId}${path}`, method, body, { "x-vera-write-session": own.id });
      if (path.startsWith("/members/") || path === "") expect(status, `owner ${method} ${path}`).toBe(403);
      else if (path.startsWith("/ideas")) expect(status).toBe(404);
      else expect([400, 401, 403, 404, 503], `owner ${method} ${path}`).not.toContain(status);
    }
  });

  it("lets catalog Editors add dictionary words, only Producers remove them, and keeps projects and the archive apart", async () => {
    const words = async (who: Person, project: string = projectId) => {
      const response = await call(who, `/projects/${project}/dictionary`);
      return response.status === 200 ? (await response.json() as { words: string[] }).words : response.status;
    };
    const add = (who: Person, word: string, project: string = projectId) => call(who, `/projects/${project}/dictionary/words`, "POST", { word });
    const drop = (who: Person, word: string) => call(who, `/projects/${projectId}/dictionary/words/${encodeURIComponent(word)}`, "DELETE");
    const typed = ["José", "हिन्दी", "முருகன்", "東京"];
    // Four adds at once, from two people, through the restricted login.
    const added = await Promise.all(typed.map((word, index) => add(index % 2 ? "second" : "editor", word)));
    expect(added.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    const repeat = await add("administrator", "JOSE\u0301");
    expect(await repeat.json()).toEqual({ projectId, word: "José", changed: false });
    for (const who of ["owner", "administrator", "editor", "researcher", "viewer"] as const) {
      expect([...await words(who) as string[]].sort(), who).toEqual([...typed].sort());
    }
    expect(await words("outsider")).toBe(403);
    for (const who of ["researcher", "viewer", "outsider"] as const) expect((await add(who, "Grace")).status, who).toBe(403);
    for (const who of ["editor", "researcher", "viewer", "outsider"] as const) expect((await drop(who, "José")).status, who).toBe(403);
    expect(await words("outsider", otherId)).toEqual([]);
    expect(await (await drop("administrator", "JOSÉ")).json()).toEqual({ projectId, word: "José", changed: true });
    expect(await (await drop("owner", "東京")).json()).toEqual({ projectId, word: "東京", changed: true });
    expect(await (await drop("owner", "東京")).json()).toEqual({ projectId, word: "東京", changed: false });
    expect([...await words("viewer") as string[]].sort()).toEqual(["हिन्दी", "முருகன்"].sort());
    // Archived projects stay read only, whoever writes to the table.
    expect((await add("editor", "Ada", legacyProject)).status).toBe(403);
    await expect(admin.query("INSERT INTO stt_authoring.stt_project_dictionary_words VALUES($1,'ada','Ada')", [legacyProject]))
      .rejects.toThrow("Archived project is read only");
    await expect(admin.query("TRUNCATE stt_authoring.stt_project_dictionary_words")).rejects.toThrow("Authoring archive is immutable");
  });

  it("asks the catalog, not the old local members, who may upload a presenter analysis", async () => {
    const target = (project: string) => `${origin}/v1/projects/${project}/presenter-recordings/analyses`;
    const body = JSON.stringify({ padding: "x".repeat(MAX_PROJECT_API_BODY_BYTES) });
    // Announces the upload and never sends it, so any answer came before the body was read.
    const announce = (project: string, authorization?: string) => new Promise<number>((resolve, reject) => {
      const outgoing = nodeRequest(target(project), { method: "POST", timeout: 10_000, headers: {
        "content-type": "application/json", "content-length": Buffer.byteLength(body), ...(authorization && { authorization }) } },
      reply => { resolve(reply.statusCode!); reply.resume(); outgoing.destroy(); });
      outgoing.on("timeout", () => { outgoing.destroy(new Error("the host waited for the body")); });
      outgoing.on("error", reject);
      outgoing.flushHeaders();
    });
    const bearer = (who: Person) => sessions.get("s=" + who)!.authorization;
    const upload = async (who: Person) => (await fetch(target(projectId), { method: "POST", body,
      headers: { authorization: bearer(who), "content-type": "application/json" } })).status;

    // Nobody here has a local member row. The catalog's editors get past the size
    // check; the route itself stays behind the front door, like every raw user route.
    for (const who of ["owner", "administrator", "second"] as const) expect(await upload(who), who).toBe(404);
    for (const who of ["researcher", "viewer", "outsider"] as const) expect(await announce(projectId, bearer(who)), who).toBe(413);
    for (const authorization of [undefined, "Bearer old-person"]) expect(await announce(projectId, authorization)).toBe(413);

    // The old local records still call this person an active Producer. The catalog does not.
    expect((await admin.query("SELECT role,active FROM stt_authoring.vera_project_members WHERE project_id=$1 AND actor_id=$2",
      [legacyProject, legacyActor])).rows).toEqual([{ role: "producer", active: true }]);
    const collision = "Bearer " + randomBytes(16).toString("hex");
    bearers.set(collision, legacyActor);
    expect(await announce(legacyProject, collision)).toBe(413);

    await remove("second");
    expect(await announce(projectId, bearer("second"))).toBe(413);
    await member(projectId, "second", "editor");
    expect(await upload("second")).toBe(404);
  });

  it("never runs the local import of presenter recordings, which holds no maintenance lease", async () => {
    const response = await call("editor", `/projects/${projectId}/presenter-import`);
    expect(await response.json()).toEqual({ error: "presenter_import_unavailable" });
    expect(response.status).toBe(503);
  });

  it("stores presenter recordings under the restricted login for a catalog Editor only", async () => {
    const auth = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    const recordings = new PresenterRecordingsService(auth);
    const as = (who: Person) => ({ principalKind: "user" as const, principalId: ids[who] });
    for (const who of ["editor", "researcher", "viewer"] as const) expect((await call(who, `/projects/${rolesId}/access`)).status).toBe(200);
    const { digest, revision, document } = await new ProjectDocumentService(runtime, auth).getDocument(rolesId, as("owner"));
    const row = document.activeDraft.blocks.find(b => b.type === "narration" && b.tokens.some(({ spoken }) => spoken !== false));
    if (row?.type !== "narration") throw new Error("a narrated row is required");
    const words = row.tokens.filter(({ spoken }) => spoken !== false).map(({ id, value }) => ({ id, text: value }));
    const sha256 = "sha256:" + "a".repeat(64), span = { startFrame: 0, endFrame: words.length * 5 };
    const submission = { schemaVersion: "presenter-analysis-submission/v1", projectId: rolesId,
      script: { documentId: document.id, revision, digest },
      recordings: [{ file: { name: "A001.mov", sha256, byteSize: 1000 }, separateSound: null, hasPicture: true,
        pictureSize: { width: 1920, height: 1080 }, frameRate: "25/1", durationMs: span.endFrame * 40, shotOn: null, shotAt: null,
        sync: { state: "not_needed", offsetMs: null } }],
      sentences: [{ rowId: row.id, words }],
      takes: [{ rowId: row.id, recordingSha256: sha256, order: 1, span, readings: [{ sentenceIndex: 0, cut: span, noCutReason: null,
        said: { firstHeard: 0, words: words.map(({ text }) => text) },
        words: words.map(({ id }, i) => ({ scriptWordId: id, camera: "on", heard: { first: i, last: i }, timing: "measured",
          startMs: i * 200, endMs: i * 200 + 160 })),
        differences: [], reachesStart: true, reachesEnd: true, quietGaps: [] }] }] };
    for (const who of ["researcher", "viewer", "outsider"] as const) {
      await expect(recordings.publish(rolesId, as(who), submission), who).rejects.toMatchObject({ status: 403 });
    }
    const { analysis, duplicateDelivery } = await recordings.publish(rolesId, as("editor"), submission);
    expect(duplicateDelivery).toBe(false);
    expect((await recordings.publish(rolesId, as("editor"), submission)).duplicateDelivery).toBe(true);
    for (const table of ["recordings", "analyses", "analysis_recordings", "takes", "readings"]) {
      expect((await admin.query(`SELECT 1 FROM stt_authoring.stt_presenter_${table} WHERE project_id=$1`, [rolesId])).rows, table).toHaveLength(1);
    }
    // The page reads them by catalog membership and cannot publish.
    const page = `/projects/${rolesId}/presenter-recordings`;
    expect(await (await call("viewer", `${page}/analyses/${analysis.analysisId}`)).json()).toEqual(analysis);
    expect((await call("outsider", page)).status).toBe(403);
    const own = await lease("owner", rolesId);
    expect((await call("owner", page + "/analyses", "POST", submission, { "x-vera-write-session": own.id })).status).toBe(404);
    // An archived project takes no new recordings, even from the schema's owner.
    await expect(admin.query("INSERT INTO stt_authoring.stt_presenter_recordings(project_id,recording_id,import_order,source_sha256,created_by) " +
      "VALUES($1,$2,1,$3,$4)", [legacyProject, randomUUID(), sha256, legacyActor])).rejects.toThrow("Archived project is read only");
  });

  it("stops a removed member's save and live updates at the removal commit, for good", async () => {
    const editor = await join_("editor"), second = await join_("second"), viewer = await join_("viewer");
    type(editor.client, " Editor was here.");
    await vi.waitFor(() => { expect(JSON.stringify(second.client.read())).toContain("Editor was here."); }, 5000);
    const held = await lease("editor"), unused = await live("editor");
    expect(held.status).toBe(200);
    await vi.waitFor(async () => {
      expect(JSON.stringify(await (await call("editor", `/projects/${projectId}/document`)).json())).toContain("Editor was here.");
    }, 5000);
    // Removal and another person's change in the same instant.
    const before = editor.frames.length;
    await remove("editor");
    type(second.client, " After the removal.");
    await vi.waitFor(() => { expect(JSON.stringify(viewer.client.read())).toContain("After the removal."); }, 5000);
    expect(await editor.closed).toBe(4403);
    expect(editor.frames.slice(before)).toEqual([]);
    expect(JSON.stringify(editor.client.read())).not.toContain("After the removal.");
    const save = { document: extrasDocumentFor(projectId).document, expectedRevision: 1, clientMutationId: randomUUID(), liveHead: {} };
    expect((await call("editor", `/projects/${projectId}/document`, "PUT", save, { "x-vera-write-session": held.id })).status).toBe(403);

    // Being invited again starts afresh; nothing old wakes up.
    await member(projectId, "editor", "editor");
    expect((await call("editor", `/projects/${projectId}/document`, "PUT", save, { "x-vera-write-session": held.id })).status).toBe(409);
    const revived = unused.connect();
    expect(await new Promise(resolve => { revived.on("unexpected-response", (_q, r) => { resolve(r.statusCode); }); revived.on("open", () => { resolve("open"); }); })).toBe(409);
    const again = await join_("editor");
    expect(JSON.stringify(again.client.read())).toContain("After the removal.");
    for (const c of [second, viewer, again]) c.socket.close();
  });

  it("keeps serving when a script cannot be saved yet or a connection drops, and still stops cleanly", async () => {
    const other = await join_("owner");
    // A row emptied while pictures still wait on it cannot be saved as a script.
    other.client.change(value => {
      const { document } = value as unknown as { document: ScriptDocumentV2 };
      const row = document.activeDraft.blocks.find(b => b.type === "narration" &&
        b.primaryVisualSequence?.slots[0]?.kind === "content" && b.primaryVisualSequence.slots[0].payload.kind === "visual");
      if (row?.type !== "narration") throw new Error("a pictured row is required");
      const slot = row.primaryVisualSequence!.slots[0]!;
      if (slot.kind !== "content") throw new Error("a picture is required");
      row.unattachedVisuals = [{ slotId: randomUUID(), payload: { ...slot.payload, payloadId: randomUUID() }, version: 1 } as never];
      row.text = "";
    });
    await vi.waitFor(() => { expect(other.client.status?.materialization).toBe("unstorable"); }, 5000);
    const kept = JSON.stringify(other.client.read());
    other.socket.terminate();
    await other.closed;
    // Everyone else carries on: requests, new live connections, and a backup's stop.
    expect((await call("viewer", `/projects/${projectId}/access`)).status).toBe(200);
    const again = await join_("owner");
    expect(JSON.stringify(again.client.read())).toBe(kept);
    again.socket.close();
    await again.closed;
    await server.stop();
    server = await start();
    const back = await join_("owner");
    expect(JSON.stringify(back.client.read())).toBe(kept);
    back.client.change(value => {
      const { document } = value as unknown as { document: ScriptDocumentV2 };
      const row = document.activeDraft.blocks.find(b => b.type === "narration" && b.text === "");
      if (row?.type === "narration") row.text = "Savable again";
    });
    await vi.waitFor(() => { expect(back.client.status?.materialization).toBe("current"); }, 5000);
    // An edit an earlier process accepted but never saved is saved on start.
    back.socket.close();
    await back.closed;
    await server.stop();
    await admin.query("UPDATE stt_authoring.stt_live_heads SET materialization='pending' WHERE project_id=$1", [projectId]);
    server = await start();
    await vi.waitFor(async () => {
      expect((await admin.query("SELECT materialization AS m FROM stt_authoring.stt_live_heads WHERE project_id=$1", [projectId])).rows).toEqual([{ m: "current" }]);
    }, 5000);
  });

  it("lets a save finish or a removal win, never both", async () => {
    const shared = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    const principal = { principalKind: "user" as const, principalId: ids.second };
    const session = await shared.openWriteSession(projectId, principal);
    // The save holds the member; the catalog's removal waits for it.
    let removed = false, removal: Promise<void> | undefined;
    await shared.withAuthorizedMutation(projectId, principal, "edit_document", async () => {
      removal = remove("second").then(() => { removed = true; });
      const watcher = new pg.Client({ connectionString: postgres.url("operator", CATALOG) });
      await watcher.connect();
      try {
        await vi.waitFor(async () => {
          expect((await watcher.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'DELETE FROM public.project_members%'")).rows).toHaveLength(1);
        }, 5000);
      } finally { await watcher.end(); }
      expect(removed).toBe(false);
    }, session);
    await removal;
    const never = vi.fn(() => Promise.resolve());
    await expect(shared.withAuthorizedMutation(projectId, principal, "edit_document", never, session)).rejects.toMatchObject({ status: 403 });
    expect(never).not.toHaveBeenCalled();
    await member(projectId, "second", "editor");
    await expect(shared.withAuthorizedMutation(projectId, principal, "edit_document", never, session)).rejects.toMatchObject({ status: 409 });
    expect(never).not.toHaveBeenCalled();
  });

  it("lets each save land before a lock or be refused by it, under the restricted login (#2046)", async () => {
    const path = `/projects/${projectId}`;
    const lock = async (locked: boolean) => {
      const response = await call("owner", path + "/script-lock", "PUT", { locked });
      expect(response.status).toBe(200);
      return (await response.json() as { scriptLock: { lockedBy: string } | null }).scriptLock;
    };
    const saved = async () => (await call("owner", path + "/document")).json() as Promise<{ document: ScriptDocumentV2; revision: number }>;
    expect((await call("editor", path + "/script-lock", "PUT", { locked: true })).status).toBe(403);
    const { id } = await lease("editor");
    const auth = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    const documents = new ProjectDocumentService(runtime, auth);
    const editor = { principalKind: "user" as const, principalId: ids.editor };
    // Round 1 has no lock row yet and round 2 does: they are held apart in different ways.
    for (const round of [1, 2]) {
      const start = await saved();
      let finished = false;
      const attempts = Array.from({ length: 12 }, async (_, i) => {
        await new Promise(resolve => setTimeout(resolve, i * 4));
        let stored = 0;
        for (let revision = start.revision; ;) {
          try {
            ({ revision } = await documents.putDocument(projectId, editor, { expectedRevision: revision, clientMutationId: randomUUID(),
              document: { ...start.document, title: `Round ${round} save ${i} after ${revision}` }, writeSessionId: id }));
            stored = revision;
            // The last four go on saving until they are refused, so the lock always lands among saves
            // and never finds a pause in them.
            if (i < 8 || finished) return { stored, locked: false };
          } catch (error) {
            const { code, metadata } = error as { code?: string; metadata?: { currentRevision?: number } };
            if (code === "script_locked") return { stored, locked: true };
            if (finished) return { stored, locked: false };
            if (metadata?.currentRevision === undefined) { await new Promise(resolve => setTimeout(resolve, 5)); continue; }
            revision = metadata.currentRevision;
          }
        }
      });
      await new Promise(resolve => setTimeout(resolve, 20));
      const locked = await lock(true).catch(async (error: unknown) => {
        // Stop them first: a save still going would overwrite what the next test types.
        finished = true;
        await Promise.all(attempts);
        throw error;
      });
      setTimeout(() => { finished = true; }, 2_000);
      expect(locked).toMatchObject({ lockedBy: ids.owner });
      const atLock = await saved();
      const results = await Promise.all(attempts);
      const after = await saved();
      expect(after.revision, "nothing is stored after the lock was confirmed").toBe(atLock.revision);
      for (const { stored } of results) expect(stored).toBeLessThanOrEqual(atLock.revision);
      for (const { locked } of results.slice(8)) expect(locked).toBe(true);
      expect(await lock(false)).toBeNull();
    }
  });

  it("accounts for every key an Editor types while the lock is switched on", async () => {
    const lock = (locked: boolean) => call("owner", `/projects/${projectId}/script-lock`, "PUT", { locked });
    for (const round of [1, 2, 3]) {
      const editor = await join_("editor");
      let sent = "";
      // Faster than anyone types, but under the 64 waiting messages at which the host drops a connection.
      const typing = setInterval(() => { if (!editor.client.lockedOut) { sent += "x"; type(editor.client, "x"); } }, 30);
      type(editor.client, ` round${round}:`);
      await new Promise(resolve => setTimeout(resolve, 300));
      expect((await lock(true)).status).toBe(200);
      await new Promise(resolve => setTimeout(resolve, 300));
      clearInterval(typing);
      expect(sent.length).toBeGreaterThan(5);
      expect([editor.client.failure, editor.client.retainedRestoreDrafts.length]).toEqual([undefined, 0]);
      expect(JSON.stringify(await (await call("owner", `/projects/${projectId}/document`)).json())).toContain(` round${round}:${sent}`);
      editor.socket.close();
      await editor.closed;
      expect((await lock(false)).status).toBe(200);
    }
  });

  it("takes a Resolve check from a paired Mac under the restricted login and shows it to every member", async () => {
    const offered = await call("owner", `/projects/${projectId}/agent-pairing-offers`, "POST",
      { agentLabel: "Resolve Mac", protocolVersion: AGENT_PROTOCOL_VERSION });
    expect(offered.status).toBe(201);
    const { offerToken } = await offered.json() as { offerToken: string };
    const { agentToken } = await (await fetch(origin + "/v1/agent-pairing/consume", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId, offerToken,
        protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["free_package_v1"] }) })).json() as { agentToken: string };
    const list = (reason: string | null = null) => ({ status: reason ? "partial" : "complete", reason });
    const preset = { id: "resolve/render-preset/web-master", kind: "render_preset", name: "Web Master",
      fingerprint: "sha256:" + "a".repeat(64), unsupported: null, test: null };
    const send = async (minutesAgo: number, items: unknown[], token = agentToken) => await fetch(
      `${origin}/v1/agent/projects/${projectId}/resolve-inventory`, { method: "POST",
        headers: { authorization: "Bearer " + token, "x-agent-credential-version": "1", "content-type": "application/json" },
        body: JSON.stringify({ schemaVersion: "vera-resolve-inventory/v1", checkId: randomUUID(),
          checkedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), outcome: "checked",
          resolve: { edition: "studio", version: "21.2.0.6" }, items, lists: { builtin_transition: list("no_enumeration"),
            fusion_transition: list(), title_template: list(), render_preset: list() } }) });
    // Insert, then update, then mark gone: every kind of write the restricted login needs.
    for (const [minutesAgo, items] of [[3, [preset]], [2, [preset]], [1, []]] as const) {
      const sent = await send(minutesAgo, [...items]);
      expect(sent.status).toBe(200);
      expect(await sent.json()).toMatchObject({ recorded: true });
    }
    expect((await send(0, [], agentToken.slice(0, -4) + "AAAA")).status).toBe(401);
    for (const who of ["owner", "editor", "researcher", "viewer"] as const) {
      const response = await call(who, `/projects/${projectId}/resolve-inventory`);
      expect(response.status, who).toBe(200);
      expect(await response.json(), who).toMatchObject({ computers: [{ name: "Resolve Mac",
        lastCheck: { version: "21.2.0.6" }, items: [{ name: "Web Master", selectable: false, reason: { code: "missing" } }] }] });
    }
    expect((await call("outsider", `/projects/${projectId}/resolve-inventory`)).status).toBe(403);
  });

  it("kills a removed Producer's pairing offer and build agent, even after they return", async () => {
    const consume = async (offerToken: string) => await fetch(origin + "/v1/agent-pairing/consume", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId, offerToken,
        protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["free_package_v1"] }) });
    const offer = async () => {
      const response = await call("administrator", `/projects/${projectId}/agent-pairing-offers`, "POST",
        { agentLabel: "Synthetic Mac", protocolVersion: AGENT_PROTOCOL_VERSION });
      expect(response.status).toBe(201);
      return (await response.json() as { offerToken: string }).offerToken;
    };
    const unused = await offer();
    const paired = await consume(await offer());
    expect(paired.status).toBe(201);
    const { agentToken } = await paired.json() as { agentToken: string };
    const beat = async () => (await fetch(`${origin}/v1/agent/projects/${projectId}/heartbeat`, { method: "POST",
      headers: { authorization: "Bearer " + agentToken, "x-agent-credential-version": "1" } })).status;
    expect(await beat()).toBe(200);
    await remove("administrator");
    expect(await beat()).toBe(401);
    await member(projectId, "administrator", "administrator");
    expect(await beat()).toBe(401);
    expect((await consume(unused)).status).toBe(401);
    expect((await consume(await offer())).status).toBe(201);
  });

  // Research #286. The statements are the catalog command's own; its test runs that command against this service.
  const setState = async (db: pg.Client, id: string, state: "active" | "archived") => {
    await db.query("BEGIN");
    await db.query("UPDATE public.projects SET state=$2,version=version+1 WHERE id=$1", [id, state]);
    await db.query("UPDATE public.project_members SET role=role WHERE project_id=$1", [id]);
    await db.query("COMMIT");
  };
  const closeProject = async (db: pg.Client, id: string) => {
    await db.query("BEGIN");
    await db.query("SELECT 1 FROM public.project_members WHERE project_id=$1 ORDER BY user_id FOR UPDATE", [id]);
    await db.query("UPDATE public.projects SET state='closed',version=version+1 WHERE id=$1", [id]);
    await db.query("DELETE FROM public.project_members WHERE project_id=$1", [id]);
    await db.query("COMMIT");
  };
  const pair = async (id: string) => {
    const offer = async () => (await (await call("owner", `/projects/${id}/agent-pairing-offers`, "POST",
      { agentLabel: "Synthetic Mac", protocolVersion: AGENT_PROTOCOL_VERSION })).json() as { offerToken: string }).offerToken;
    const consume = (offerToken: string) => fetch(origin + "/v1/agent-pairing/consume", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId: id, offerToken,
        protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["free_package_v1"] }) });
    const paired = await consume(await offer());
    expect(paired.status).toBe(201);
    const { agentToken } = await paired.json() as { agentToken: string };
    const agent = async (path: string, method = "POST", body?: unknown) => (await fetch(`${origin}/v1/agent/projects/${id}${path}`, { method,
      headers: { authorization: "Bearer " + agentToken, "x-agent-credential-version": "1", "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }) })).status;
    return { agent, consume, unusedOffer: await offer() };
  };
  const storedFor = async (id: string) => {
    const { rows: tables } = await admin.query<{ name: string; key: string }>(
      `SELECT c.relname AS name,a.attname AS key FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='project_id'
       WHERE c.relnamespace='stt_authoring'::regnamespace AND c.relkind='r' AND c.relname<>'vera_project_write_sessions' ORDER BY 1`);
    const contents: Record<string, string[]> = {};
    for (const { name } of tables) contents[name] =
      (await admin.query<{ row: string }>(`SELECT t::text AS row FROM stt_authoring.${name} t WHERE project_id=$1 ORDER BY 1`, [id])).rows.map(r => r.row);
    return contents;
  };
  const queueBuild = async (id: string) => {
    const head = await (await call("owner", `/projects/${id}/document`)).json() as { revision: number; digest: string };
    const built = await (await call("owner", `/projects/${id}/builds`, "POST", { buildClass: "preview", mode: "free",
      expectedRevision: head.revision, expectedDigest: head.digest, idempotencyKey: randomUUID(), selectedSources: [], render: false, delivery: false }))
      .json() as { jobId: string };
    expect(built).toMatchObject({ status: "queued" });
    return built.jobId;
  };

  it("makes an archived project read-only for everyone and gives it all back on restore", async () => {
    const auth = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    const documents = new ProjectDocumentService(runtime, auth);
    const owner = { principalKind: "user" as const, principalId: ids.owner };
    const { document } = await documents.getDocument(archivedId, owner);
    const attempts = await projectWrites({ documents, projectId: archivedId, document, owner, outsiderId: ids.outsider });
    const { agent, consume, unusedOffer } = await pair(archivedId);
    expect(await agent("/heartbeat")).toBe(200);
    const editor = await join_("editor", archivedId), viewer = await join_("viewer", archivedId);
    const held = await lease("owner", archivedId);

    await setState(admin, archivedId, "archived");
    // Both sockets learn it and are told to come back with the access they have now.
    expect(await editor.closed).toBe(4409);
    expect(await viewer.closed).toBe(4409);
    const before = await storedFor(archivedId);
    for (const who of ["owner", "editor", "viewer"] as const) {
      expect(await (await call(who, `/projects/${archivedId}/access`)).json(), who).toMatchObject({ role: "viewer", archived: true });
      for (const path of ["", "/document", "/settings", "/comments"]) expect((await call(who, `/projects/${archivedId}${path}`)).status, who + path).toBe(200);
      expect((await lease(who, archivedId)).status, who).toBe(who === "viewer" ? 403 : 409);
    }
    for (const { method, path, body } of attempts) {
      const response = await call("owner", `/projects/${archivedId}${path}`, method, body, { "x-vera-write-session": held.id });
      // Members and the name are never changed through Authoring at all.
      expect(response.status, `${method} ${path}`).toBe(path.startsWith("/members/") || path === "" ? 403 : 409);
    }
    // Nor can a Producer lock the script (#2046).
    expect((await call("owner", `/projects/${archivedId}/script-lock`, "PUT", { locked: true }, { "x-vera-write-session": held.id })).status).toBe(409);
    expect((await call("viewer", `/projects/${archivedId}/comments`, "POST", {})).status).not.toBe(201);
    await expect(auth.authorizeRequest(archivedId, { principalKind: "user", principalId: ids.viewer }, "comment"))
      .rejects.toMatchObject({ code: "project_archived", status: 409 });
    // A build agent waits. It is not told that its pairing is dead.
    expect(await agent("/heartbeat")).toBe(409);
    expect((await consume(unusedOffer)).status).toBe(409);
    // An Editor may still look, live, and changes nothing.
    const reader = await join_("editor", archivedId);
    expect(reader.client.canEdit).toBe(false);
    type(reader.client, " Refused while archived.");
    await vi.waitFor(() => { expect(reader.client.failure).toBeTruthy(); }, 5000);
    expect(await storedFor(archivedId)).toEqual(before);

    await setState(admin, archivedId, "active");
    expect(await reader.closed).toBe(4409);
    expect(await (await call("owner", `/projects/${archivedId}/access`)).json()).toMatchObject({ role: "producer" });
    // Nobody was signed out or unpaired: the old lease and the old agent work again.
    expect(await agent("/heartbeat")).toBe(200);
    await auth.authorizeRequest(archivedId, owner, "edit_document", held.id);
    const again = await join_("editor", archivedId);
    type(again.client, " Back again.");
    await vi.waitFor(async () => {
      expect(JSON.stringify(await (await call("editor", `/projects/${archivedId}/document`)).json())).toContain("Back again.");
    }, 5000);
    again.socket.close();
  });

  it("orders an archive against a save, and stops a save that began before it", async () => {
    const shared = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    const principal = { principalKind: "user" as const, principalId: ids.editor };
    const session = await shared.openWriteSession(archivedId, principal);
    const other = new pg.Client({ connectionString: postgres.url("operator", CATALOG) });
    await other.connect();
    try {
      // The save holds the member; the archive waits for it.
      let archived = false, archive: Promise<void> | undefined;
      await shared.withAuthorizedMutation(archivedId, principal, "edit_document", async () => {
        archive = setState(other, archivedId, "archived").then(() => { archived = true; });
        await vi.waitFor(async () => {
          expect((await admin.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'UPDATE public.project_members%'")).rows).toHaveLength(1);
        }, 5000);
        expect(archived).toBe(false);
      }, session);
      await archive;
      await expect(shared.withAuthorizedMutation(archivedId, principal, "edit_document", () => Promise.resolve(), session))
        .rejects.toMatchObject({ code: "project_archived" });

      // This transaction's snapshot is older than the archive, so it still sees an active project.
      await setState(other, archivedId, "active");
      const db = await runtime.connect();
      try {
        await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
        expect((await db.query<{ state: string }>("SELECT state FROM public.projects WHERE id=$1", [archivedId])).rows).toEqual([{ state: "active" }]);
        await setState(other, archivedId, "archived");
        expect((await db.query<{ state: string }>("SELECT state FROM public.projects WHERE id=$1", [archivedId])).rows).toEqual([{ state: "active" }]);
        await expect(shared.authorizeInTransaction(db, archivedId, principal, "edit_document")).rejects.toMatchObject({ retryable: true });
      } finally { await db.query("ROLLBACK"); db.release?.(); }

      // Delivery checks run at READ COMMITTED and wait for an archive in progress. Only a statement after the wait sees it.
      await setState(other, archivedId, "active");
      await other.query("BEGIN");
      await other.query("UPDATE public.projects SET state='archived' WHERE id=$1", [archivedId]);
      await other.query("UPDATE public.project_members SET role=role WHERE project_id=$1", [archivedId]);
      const authority = await shared.authorizeRequest(archivedId, principal, "view_document");
      const enqueue = vi.fn();
      const delivery = shared.withAuthorizedDelivery(archivedId, principal, authority, enqueue).catch((error: unknown) => error);
      await vi.waitFor(async () => {
        expect((await admin.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%lock_authoring_membership(%'")).rows).toHaveLength(1);
      }, 5000);
      await other.query("COMMIT");
      expect(await delivery).toMatchObject({ code: "version_conflict" });
      expect(enqueue).not.toHaveBeenCalled();
    } finally { await other.end(); }
  });

  it("does not start a script in an archived project", async () => {
    const id = randomUUID();
    await admin.query("INSERT INTO public.projects(id,name,state) VALUES($1,'Never opened','archived')", [id]);
    await member(id, "owner", "owner");
    const opened = await call("owner", `/projects/${id}/open`, "POST", {});
    expect(opened.status).toBe(409);
    expect(await opened.json()).toEqual({ error: "project_archived" });
    expect((await admin.query("SELECT 1 FROM stt_authoring.stt_projects WHERE id=$1", [id])).rows).toEqual([]);
    await admin.query("UPDATE public.projects SET state='active' WHERE id=$1", [id]);
    expect((await call("owner", `/projects/${id}/open`, "POST", {})).status).toBe(201);
  });

  it("closes a deleted project for people, live connections and a build agent holding a job, and keeps its History", async () => {
    const shared = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    const { agent, consume, unusedOffer } = await pair(deletedId);
    const { settingsRevision } = await (await call("owner", `/projects/${deletedId}/settings`)).json() as { settingsRevision: number };
    expect((await call("owner", `/projects/${deletedId}/settings`, "PATCH", { baseSettingsRevision: settingsRevision, clientMutationId: randomUUID(),
      setting: "hideEncodedBars", value: true })).status).toBe(200);
    const job = await queueBuild(deletedId), waiting = await queueBuild(deletedId);
    expect(await agent(`/jobs/${job}/claim`)).toBe(200);
    expect(await agent(`/jobs/${job}/leases/1/frozen`, "GET")).toBe(200);
    const editor = await join_("editor", deletedId), viewer = await join_("viewer", deletedId);
    const held = await lease("owner", deletedId), ticket = await live("viewer", deletedId);
    type(editor.client, " Accepted before the deletion.");
    await vi.waitFor(() => { expect(JSON.stringify(viewer.client.read())).toContain("Accepted before the deletion."); }, 5000);

    // A save already under way finishes first; the deletion waits for it.
    const other = new pg.Client({ connectionString: postgres.url("operator", CATALOG) });
    await other.connect();
    let gone = false, deletion: Promise<void> | undefined;
    await shared.withAuthorizedMutation(deletedId, { principalKind: "user", principalId: ids.owner }, "edit_document", async () => {
      deletion = closeProject(other, deletedId).then(() => { gone = true; });
      await vi.waitFor(async () => {
        expect((await admin.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%FOR UPDATE%'")).rows).toHaveLength(1);
      }, 5000);
      expect(gone).toBe(false);
    }, held.id);
    await deletion;
    await other.end();

    expect(await editor.closed).toBe(4403);
    expect(await viewer.closed).toBe(4403);
    const refused = ticket.connect();
    expect(await new Promise(resolve => { refused.on("unexpected-response", (_q, r) => { resolve(r.statusCode); }); refused.on("open", () => { resolve("open"); }); })).toBe(403);
    // Text accepted while they had access reaches History once. Then nothing moves again.
    await vi.waitFor(async () => {
      expect((await admin.query("SELECT materialization AS m FROM stt_authoring.stt_live_heads WHERE project_id=$1", [deletedId])).rows).toEqual([{ m: "current" }]);
    }, 5000);
    expect((await admin.query<{ d: string }>("SELECT document_json AS d FROM stt_authoring.stt_document_heads WHERE project_id=$1", [deletedId])).rows[0]?.d)
      .toContain("Accepted before the deletion.");
    const before = await storedFor(deletedId);
    for (const who of ["owner", "editor", "researcher", "viewer"] as const) {
      for (const path of ["", "/document", "/history", "/comments", "/access"]) expect((await call(who, `/projects/${deletedId}${path}`)).status, who + path).toBeOneOf([403, 404]);
      expect((await call(who, `/projects/${deletedId}/access`)).status).toBe(403);
      expect((await lease(who, deletedId)).status).toBe(403);
      expect((await call(who, `/projects/${deletedId}/open`, "POST", {})).status).toBe(403);
    }
    expect((await call("owner", `/projects/${deletedId}/document`, "PUT", { document: {}, expectedRevision: 0, clientMutationId: randomUUID(), liveHead: {} },
      { "x-vera-write-session": held.id })).status).toBe(403);
    expect(await agent("/heartbeat")).toBe(401);
    expect(await agent("/queue", "GET")).toBe(401);
    expect(await agent(`/jobs/${job}/leases/1/frozen`, "GET")).toBe(401);
    expect(await agent(`/jobs/${job}/leases/1/progress`, "POST", { status: "running", stageKey: "prepare", receiptDigest: null, reasonCode: null })).toBe(401);
    expect(await agent(`/jobs/${waiting}/claim`)).toBe(401);
    expect((await consume(unusedOffer)).status).toBe(401);
    expect(await storedFor(deletedId)).toEqual(before);
    expect(before.stt_document_revisions!.length).toBeGreaterThan(1);
  });

  it("releases an approved checkpoint under the restricted login after the script moves on", async () => {
    const shared = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    const documents = new ProjectDocumentService(runtime, shared);
    const person = (who: Person) => ({ principalKind: "user" as const, principalId: ids[who] });
    const project = projectId;
    const saved = await documents.getDocument(project, person("owner"));
    await documents.putSettings(project, person("owner"), { expectedSettingsRevision: 0, clientMutationId: randomUUID(),
      settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId: project, version: 1,
        settingsHash: "sha256:" + "a".repeat(64) } });
    const checkpoint = await documents.createCheckpoint(project, person("owner"), { checkpointId: randomUUID(),
      clientMutationId: randomUUID(), sourceRevision: saved.revision, name: "Approved" });
    await documents.putDocument(project, person("owner"), { expectedRevision: saved.revision,
      clientMutationId: randomUUID(), document: { ...saved.document, title: "Later" },
      writeSessionId: await shared.openWriteSession(project, person("owner")) });
    const submissions = new ProjectBuildSubmissionService(runtime, shared, () => Promise.resolve());
    const intent = { buildClass: "release", mode: "free", checkpointId: checkpoint.checkpointId, expectedRevision: saved.revision,
      expectedDigest: checkpoint.sourceDigest, idempotencyKey: randomUUID(), selectedSources: [], render: false, delivery: false };
    await expect(submissions.submit(project, person("owner"), intent)).rejects.toMatchObject({ code: "checkpoint_unapproved" });
    await documents.approveCheckpoint(project, person("owner"), checkpoint.checkpointId, { clientMutationId: randomUUID() });
    await expect(submissions.submit(project, person("editor"), intent)).rejects.toMatchObject({ status: 403 });
    const built = await submissions.submit(project, person("owner"), intent);
    const pairing = new ProjectAgentPairingService(runtime, shared);
    const agents = new ProjectAgentAuthenticationService(runtime, shared);
    const { offerToken } = await pairing.createOffer(project, person("owner"),
      { agentLabel: "Synthetic Mac", protocolVersion: AGENT_PROTOCOL_VERSION });
    const agent = await pairing.consumeOffer({ projectId: project, offerToken,
      protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["free_package_v1"] });
    const status = new ProjectBuildStatusService(runtime, shared, agents);
    const claim = await status.claim(agent, built.jobId);
    expect(await status.frozenForAgent(agent, built.jobId, claim.leaseEpoch)).toMatchObject({
      documentDigest: checkpoint.sourceDigest, source: { kind: "approved_checkpoint", checkpointId: checkpoint.checkpointId } });
  });

  it("never revives a removed or disabled member's builds under the restricted login", async () => {
    const shared = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    const documents = new ProjectDocumentService(runtime, shared);
    const person = (who: Person) => ({ principalKind: "user" as const, principalId: ids[who] });
    const pin = { sourceId: randomUUID(), revision: "v1", sha256: "sha256:" + "b".repeat(64) };
    let accepted = false;
    const sources = { verifySelected: () => Promise.resolve(accepted ? [pin] : null) };
    const submissions = new ProjectBuildSubmissionService(runtime, shared, () => Promise.resolve(), sources);
    const head = await documents.getDocument(projectId, person("owner"));
    const intent = (selectedSources: typeof pin[] = []) => ({ buildClass: "preview", mode: "free",
      expectedRevision: head.revision, expectedDigest: head.digest, idempotencyKey: randomUUID(), selectedSources,
      render: false, delivery: false });
    const pairing = new ProjectAgentPairingService(runtime, shared);
    const { offerToken } = await pairing.createOffer(projectId, person("owner"),
      { agentLabel: "Synthetic Mac", protocolVersion: AGENT_PROTOCOL_VERSION });
    const agent = await pairing.consumeOffer({ projectId, offerToken, protocolVersion: AGENT_PROTOCOL_VERSION,
      capabilities: ["free_package_v1"] });
    const status = new ProjectBuildStatusService(runtime, shared, new ProjectAgentAuthenticationService(runtime, shared), sources);
    const request = async (label: string, attempt: () => Promise<unknown>, refusal: Record<string, unknown>) =>
      await refusedWithoutChange(admin, label, attempt, refusal);
    const changed = { code: "submitter_access_changed", status: 409 };

    const original = intent();
    const queued = await submissions.submit(projectId, person("editor"), original);
    const blocked = await submissions.submit(projectId, person("editor"), intent([pin]));
    accepted = true;
    const attempts = [
      ["claim", () => status.claim(agent, queued.jobId)],
      ["same-key retry", () => submissions.submit(projectId, person("editor"), original)],
      ["retry by the owner", () => submissions.resume(projectId, person("owner"), blocked.jobId)],
    ] as const;
    expect(await status.pollQueued(agent)).toContain(queued.jobId);
    await remove("editor");
    expect(await status.pollQueued(agent)).not.toContain(queued.jobId);
    for (const [label, attempt] of attempts) await request(label, attempt, { status: 403 });
    await member(projectId, "editor", "editor");
    expect(await status.pollQueued(agent)).not.toContain(queued.jobId);
    for (const [label, attempt] of attempts) await request(label, attempt, changed);

    // Disabling and re-enabling the account moves only the admission generation.
    const beforeDisabling = await submissions.submit(projectId, person("editor"), intent());
    const admit = (disabled: boolean) => admin.query(
      "UPDATE public.users SET admission_disabled=$2,admission_generation=admission_generation+1 WHERE id=$1", [ids.editor, disabled]);
    expect(await status.pollQueued(agent)).toContain(beforeDisabling.jobId);
    await admit(true);
    expect(await status.pollQueued(agent)).not.toContain(beforeDisabling.jobId);
    await request("disabled", () => status.claim(agent, beforeDisabling.jobId), { status: 403 });
    await admit(false);
    expect(await status.pollQueued(agent)).not.toContain(beforeDisabling.jobId);
    await request("enabled again", () => status.claim(agent, beforeDisabling.jobId), changed);

    // Shared mode never accepts a build without the record.
    const unrecorded = await submissions.submit(projectId, person("editor"), intent());
    await admin.query("ALTER TABLE stt_authoring.stt_build_submissions DISABLE TRIGGER tr_stt_build_submissions_immutable");
    await admin.query("UPDATE stt_authoring.stt_build_submissions SET submitter_membership_version=NULL," +
      "submitter_admission_generation=NULL WHERE id=$1", [unrecorded.jobId]);
    await admin.query("ALTER TABLE stt_authoring.stt_build_submissions ENABLE TRIGGER tr_stt_build_submissions_immutable");
    expect(await status.pollQueued(agent)).not.toContain(unrecorded.jobId);
    await request("no record", () => status.claim(agent, unrecorded.jobId), changed);

    // A current member's blocked build can be retried by someone else and claimed.
    accepted = false;
    const waiting = await submissions.submit(projectId, person("editor"), intent([pin]));
    await request("source not accepted", () => submissions.resume(projectId, person("owner"), waiting.jobId),
      { code: "source_unverified", status: 409 });
    accepted = true;
    // Neither retry nor cancel may hold a membership while it waits for a person's
    // row: a catalog change to both people would deadlock.
    const inOrder = async (attempt: () => Promise<unknown>) => {
      const catalog = new pg.Client({ connectionString: postgres.url("operator", CATALOG) });
      await catalog.connect();
      let result: Promise<unknown> | undefined;
      try {
        await catalog.query("BEGIN");
        await catalog.query("SELECT 1 FROM public.users WHERE id=$1 FOR UPDATE", [ids.editor]);
        result = attempt();
        await vi.waitFor(async () => {
          expect((await admin.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' " +
            "AND query LIKE '%lock_authoring_membership%'")).rows).toHaveLength(1);
        }, 5000);
        await catalog.query("SELECT 1 FROM public.project_members WHERE project_id=$1 AND user_id=$2 FOR UPDATE NOWAIT",
          [projectId, ids.owner]);
      } finally {
        await catalog.query("ROLLBACK");
        await catalog.end();
        await result?.catch(() => undefined);
      }
      return await result;
    };
    expect(await inOrder(() => submissions.resume(projectId, person("owner"), waiting.jobId))).toBe("queued");
    expect(await status.claim(agent, waiting.jobId)).toMatchObject({ leaseEpoch: 1 });
    const unwanted = await submissions.submit(projectId, person("editor"), intent());
    expect(await inOrder(() => status.cancel(projectId, person("owner"), unwanted.jobId))).toBe("cancelled");
  });

  it("starts builds through the front door only for the roles that may, and stores nothing for anyone else", async () => {
    const shared = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    const documents = new ProjectDocumentService(runtime, shared);
    const owner = { principalKind: "user" as const, principalId: ids.owner };
    const { settingsRevision } = await documents.getSettings(rolesId, owner);
    if (settingsRevision === 0) await documents.putSettings(rolesId, owner, { expectedSettingsRevision: 0,
      clientMutationId: randomUUID(), settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(),
        projectId: rolesId, version: 1, settingsHash: "sha256:" + "c".repeat(64) } });
    // Every person's first request records their catalog actor.
    for (const who of people) await call(who, `/projects/${rolesId}/access`);
    const head = await documents.getDocument(rolesId, owner);
    const checkpoint = await documents.createCheckpoint(rolesId, owner, { checkpointId: randomUUID(),
      clientMutationId: randomUUID(), sourceRevision: head.revision, name: "Front door" });
    await documents.approveCheckpoint(rolesId, owner, checkpoint.checkpointId, { clientMutationId: randomUUID() });
    const preview = () => ({ buildClass: "preview", mode: "free", expectedRevision: head.revision, expectedDigest: head.digest,
      idempotencyKey: randomUUID(), selectedSources: [], render: false, delivery: false });
    const release = () => ({ ...preview(), buildClass: "release", checkpointId: checkpoint.checkpointId });
    const send = async (who: Person, body: unknown) => {
      const response = await call(who, `/projects/${rolesId}/builds`, "POST", body);
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
    const stored = async () => JSON.stringify((await admin.query(
      "SELECT (SELECT count(*) FROM stt_authoring.stt_build_submissions),(SELECT count(*) FROM stt_authoring.stt_build_dispatches)," +
        "(SELECT count(*) FROM stt_authoring.stt_build_events),(SELECT count(*) FROM stt_authoring.stt_build_preflight_refusals)")).rows);
    const before = await stored();
    const forbidden = { status: 403, body: { error: "action_not_allowed" } };
    for (const who of ["researcher", "viewer", "outsider"] as const) {
      expect(await send(who, preview()), who + " Preview").toEqual(forbidden);
      expect(await send(who, release()), who + " Release").toEqual(forbidden);
    }
    expect(await send("editor", release()), "editor Release").toEqual(forbidden);
    // The raw route is not part of the shared server, whoever asks.
    expect((await fetch(`${origin}/v1/projects/${rolesId}/builds`, { method: "POST", body: JSON.stringify(preview()),
      headers: { "content-type": "application/json", authorization: sessions.get("s=owner")!.authorization } })).status).toBe(404);
    expect(await stored()).toBe(before);
    expect(await send("editor", preview())).toMatchObject({ status: 202, body: { status: "queued" } });
    const built = await send("owner", release());
    expect(built).toMatchObject({ status: 202, body: { status: "queued" } });
    const read = await call("viewer", `/projects/${rolesId}/builds/${built.body.jobId as string}`);
    expect(await read.json()).toMatchObject({ buildClass: "release",
      source: { kind: "approved_checkpoint", checkpointId: checkpoint.checkpointId, digest: head.digest } });

    const requestId = randomUUID();
    const requests = `/projects/${rolesId}/build-requests`;
    const opened = await call("owner", requests, "POST", { requestId, editorId: ids.editor,
      kind: "rough_cut", note: "Synthetic handoff", sourceRevision: head.revision, sourceDigest: head.digest });
    expect(opened.status).toBe(201);
    const unread = await call("editor", "/account?build-requests=unread");
    expect(unread.status).toBe(200);
    expect(await unread.json()).toEqual({ sharedCatalog: true, requests: [
      { projectId: rolesId, id: requestId, kind: "rough_cut", ready: false, producerName: "Synthetic owner" },
    ] });
    const path = requests + "/" + requestId;
    const [takenBack, started] = await Promise.all([
      call("owner", path + "/take-back", "POST"),
      call("editor", path + "/start", "POST", { ...release(), checkpointId: requestId, mode: "studio" }),
    ]);
    const current = await (await call("owner", path)).json() as {
      request: { status: string; jobId: string | null };
    };
    if (takenBack.status === 200) {
      expect(started.status).toBe(404);
      expect(current.request).toMatchObject({ status: "taken_back", jobId: null });
    } else {
      expect(takenBack.status).toBe(409);
      expect(started.status).toBe(202);
      expect(current.request).toMatchObject({ status: "building",
        jobId: (await started.json() as { jobId: string }).jobId });
    }
  });

  it("addresses the fake request email to the assigned Editor's verified catalog account", async () => {
    await admin.query("ALTER TABLE public.verified_member_emails ADD COLUMN observed_at timestamptz NOT NULL");
    const addresses = { owner: "account-132@example.invalid", editor: "account-697@example.invalid" };
    await admin.query("INSERT INTO public.verified_member_emails VALUES($1,$2,now()),($3,$4,now())",
      [ids.owner, addresses.owner, ids.editor, addresses.editor]);
    await admin.query("CREATE ROLE synthetic_handoff_directory LOGIN");
    await admin.query(`GRANT CONNECT ON DATABASE ${CATALOG} TO synthetic_handoff_directory;
      GRANT USAGE ON SCHEMA public TO synthetic_handoff_directory;
      GRANT SELECT (user_id,email,observed_at) ON public.verified_member_emails TO synthetic_handoff_directory`);
    const directory = createQaPgPool({ databaseUrl: postgres.url("synthetic_handoff_directory", CATALOG) });

    const emails: BuildRequestEmail[] = [];
    const auth = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    await auth.resolveActor({ issuer: "vera-catalog", subject: ids.editor });
    const docs = new ProjectDocumentService(runtime, auth);
    const head = await docs.getDocument(otherId, { principalKind: "user", principalId: ids.outsider });
    const requestId = randomUUID();
    const requests = `/projects/${otherId}/build-requests`;
    await member(otherId, "owner", "administrator");
    await member(otherId, "editor", "editor");
    await server.stop();
    try {
      server = await start({ origin, accountDirectory: directory, sender: { send(message) {
        emails.push(message);
        return Promise.resolve();
      } } });
      expect((await call("owner", requests, "POST", { requestId, editorId: ids.editor, kind: "rough_cut",
        note: "Check the ending", sourceRevision: head.revision, sourceDigest: head.digest })).status).toBe(201);
      await expect.poll(() => emails.map(email => email.to)).toEqual([addresses.editor]);
      expect(emails[0]!.text).toContain(`/p/${otherId}/authoring?buildRequest=${requestId}`);
      expect((await call("owner", requests + "/" + requestId + "/take-back", "POST")).status).toBe(200);
    } finally {
      await server.stop();
      await directory.close();
      await admin.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=ANY($2)", [otherId, [ids.owner, ids.editor]]);
      server = await start();
    }
  });

  it("retries a waiting build through the front door only for the roles that may start it", async () => {
    const shared = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    const documents = new ProjectDocumentService(runtime, shared);
    const owner = { principalKind: "user" as const, principalId: ids.owner };
    const head = await documents.getDocument(rolesId, owner);
    const checkpoint = await documents.createCheckpoint(rolesId, owner, { checkpointId: randomUUID(),
      clientMutationId: randomUUID(), sourceRevision: head.revision, name: "Retried" });
    await documents.approveCheckpoint(rolesId, owner, checkpoint.checkpointId, { clientMutationId: randomUUID() });
    // This server has no accepted-source adapter, so a build naming a source waits.
    const waiting = async (who: Person, extra: object) => {
      const response = await call(who, `/projects/${rolesId}/builds`, "POST", { buildClass: "preview", mode: "free",
        expectedRevision: head.revision, expectedDigest: head.digest, idempotencyKey: randomUUID(), render: false, delivery: false,
        selectedSources: [{ sourceId: randomUUID(), revision: "v1", sha256: "sha256:" + "b".repeat(64) }], ...extra });
      expect(response.status).toBe(202);
      return (await response.json() as { jobId: string }).jobId;
    };
    const preview = await waiting("editor", {});
    const release = await waiting("owner", { buildClass: "release", checkpointId: checkpoint.checkpointId });
    const refused = async (who: Person, jobId: string, action: "resume" | "cancel", status: number, error: string) => {
      const before = await allRows(admin);
      const response = await call(who, `/projects/${rolesId}/builds/${jobId}/${action}`, "POST");
      expect({ status: response.status, body: await response.json() as unknown }, `${who} ${action}`)
        .toEqual({ status, body: { error } });
      expect(await allRows(admin), `${who} ${action}`).toEqual(before);
    };
    for (const who of ["researcher", "viewer", "outsider"] as const) {
      for (const jobId of [preview, release]) {
        await refused(who, jobId, "resume", 403, "action_not_allowed");
        await refused(who, jobId, "cancel", 403, "action_not_allowed");
      }
    }
    await refused("editor", release, "resume", 403, "action_not_allowed");
    // Reaching the service's own answer proves that the shared server admits the route.
    await refused("editor", preview, "resume", 409, "source_unverified");
    await refused("owner", release, "resume", 409, "source_unverified");
  });

  it("lets a catalog Researcher change and delete only their own comment, under the restricted login", async () => {
    const comments = new ProjectCommentService(runtime, new ProjectAuthorizationService(runtime, undefined, "shared-catalog"));
    const by = (who: Person) => ({ principalKind: "user" as const, principalId: ids[who] });
    const { rows: [head] } = await admin.query<{ json: string }>("SELECT document_json AS json FROM stt_authoring.stt_document_heads WHERE project_id=$1", [projectId]);
    const blockId = (JSON.parse(head!.json) as ScriptDocumentV2).activeDraft.blocks[0]!.id;
    const threadId = randomUUID(), messageId = randomUUID();
    const apply = async (who: Person, operation: Record<string, unknown>) => await comments.applyOperation(projectId, by(who), {
      expectedCommentRevision: (await comments.getComments(projectId, by(who))).commentRevision, clientMutationId: randomUUID(), operation });
    await apply("researcher", { kind: "create", threadId, messageId, body: "First words", mentionActorIds: [], anchor: { kind: "block", blockId } });
    const edit = { kind: "edit", threadId, messageId, body: "Better words", mentionActorIds: [ids.owner] };
    await expect(apply("owner", edit)).rejects.toMatchObject({ status: 403 });
    await apply("researcher", edit);
    await apply("editor", { kind: "resolve", threadId });
    const response = await call("viewer", `/projects/${projectId}/comments`);
    expect(response.status).toBe(200);
    const view = await response.json() as CommentView;
    const discussion = view.threads.find(thread => thread.id === threadId);
    expect(discussion).toMatchObject({
      messages: [{ body: "Better words", authorLabel: "Synthetic researcher", versions: [{ body: "First words" }] }],
      history: [{ kind: "create" }, { kind: "resolve", authorLabel: "Synthetic editor" }],
    });
    expect(discussion?.history[1]?.actedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(JSON.stringify(discussion)).not.toContain("Synthetic owner");
    await apply("editor", { kind: "reopen", threadId });
    const remove = { kind: "delete", threadId, messageId };
    await expect(apply("owner", remove)).rejects.toMatchObject({ status: 403 });
    await apply("researcher", remove);
    expect((await comments.getComments(projectId, by("viewer"))).threads.some(thread => thread.id === threadId)).toBe(false);
    const { rows: kept } = await admin.query<{ text: string }>("SELECT operation_json AS text FROM stt_authoring.stt_comment_events WHERE project_id=$1 " +
      "UNION ALL SELECT state_json FROM stt_authoring.stt_comment_heads WHERE project_id=$1", [projectId]);
    expect(kept.length).toBeGreaterThan(3);
    expect(JSON.stringify(kept)).not.toMatch(/First words|Better words/u);
    // The login can take words out of the log, and nothing else.
    const db = await runtime.connect();
    try {
      await expect(db.query("UPDATE stt_comment_events SET actor_id=$1", [ids.owner])).rejects.toThrow(/permission denied/u);
      await expect(db.query("UPDATE stt_comment_events SET operation_json='{}' WHERE project_id=$1", [projectId])).rejects.toThrow(/append-only/u);
    } finally { db.release?.(); }
  });

  it("offers only current, enabled members as mentions", async () => {
    const targets = async () => (await (await call("researcher", `/projects/${projectId}/comments/mention-targets`)).json() as
      { targets: { actorId: string }[] }).targets.map(t => t.actorId);
    expect(await targets()).toContain(ids.viewer);
    expect(await targets()).not.toContain(ids.outsider);
    await admin.query("UPDATE public.users SET admission_disabled=true,admission_generation=admission_generation+1 WHERE id=$1", [ids.viewer]);
    expect(await targets()).not.toContain(ids.viewer);
    expect((await call("viewer", `/projects/${projectId}/access`)).status).toBe(403);
  });

  it("never signs in an old actor and leaves the archive byte-identical", async () => {
    const shared = new ProjectAuthorizationService(runtime, undefined, "shared-catalog");
    await expect(shared.resolveActor({ issuer: "urn:legacy", subject: "old-person" })).rejects.toMatchObject({ status: 401 });
    // Even a catalog person with the same id, who is a member, is refused.
    await expect(shared.resolveActor({ issuer: "vera-catalog", subject: legacyActor })).rejects.toMatchObject({ status: 403 });
    await expect(shared.authorizeRequest(projectId, { principalKind: "user", principalId: legacyActor }, "view_document")).rejects.toMatchObject({ status: 403 });
    expect((await fetch(`${origin}/v1/projects/${projectId}/document`, { headers: { authorization: "Bearer old-person" } })).status).toBe(404);
    expect((await call("editor", `/projects/${legacyProject}/document`)).status).toBe(403);
    // Compare the original columns of every archived row with the old database.
    const legacy = new pg.Client({ connectionString: postgres.url("operator", LEGACY) });
    await legacy.connect();
    try {
      expect(await digestAuthoringRecords(legacy, "public")).toEqual(archive);
      const { rows: tables } = await legacy.query<{ name: string; columns: string }>(
        "SELECT c.relname AS name,string_agg(quote_ident(a.attname),',' ORDER BY a.attnum) AS columns FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid " +
        "AND a.attnum>0 AND NOT a.attisdropped WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' GROUP BY 1");
      let archived = 0;
      for (const { name, columns } of tables) {
        const { rows: old } = await legacy.query<{ row: string }>(`SELECT ROW(${columns})::text AS row FROM public.${name}`);
        const { rows: now } = await admin.query<{ row: string }>(`SELECT ROW(${columns})::text AS row FROM stt_authoring.${name}`);
        const kept = new Set(now.map(r => r.row));
        expect(old.filter(r => !kept.has(r.row)), name).toEqual([]);
        archived += old.length;
      }
      expect(archived).toBeGreaterThan(20);
    } finally { await legacy.end(); }
    await expect(admin.query("UPDATE stt_authoring.stt_document_heads SET revision=9 WHERE project_id=$1", [legacyProject])).rejects.toThrow();
  });

  it("adds the dictionary to a shared database that was migrated before it existed", async () => {
    // Put the database back to the release before this table: no table, no receipts.
    await admin.query("DROP TABLE stt_authoring.stt_project_dictionary_words");
    await admin.query("DELETE FROM stt_authoring.vera_schema_migrations WHERE migration_name IN " +
      "('stt_project_dictionary_008','vera_shared_project_dictionary_004')");
    const check = async () => {
      const db = await runtime.connect();
      try { await assertSharedDatabaseTarget(db, config); } finally { db.release?.(); }
    };
    await expect(check()).rejects.toThrow();
    await migrateShared(postgres, config);
    await check();
    expect((await call("editor", `/projects/${projectId}/dictionary/words`, "POST", { word: "Ada" })).status).toBe(200);
    await expect(admin.query("INSERT INTO stt_authoring.stt_project_dictionary_words VALUES($1,'ada','Ada')", [legacyProject]))
      .rejects.toThrow("Archived project is read only");
    await expect(admin.query("TRUNCATE stt_authoring.stt_project_dictionary_words")).rejects.toThrow("Authoring archive is immutable");
  });

  it("refuses to start when any privilege differs from the reviewed list", async () => {
    const check = async () => {
      const db = await runtime.connect();
      try { await assertSharedDatabaseTarget(db, config); } finally { db.release?.(); }
    };
    await check();
    for (const [grant, undo] of [
      ["GRANT UPDATE ON stt_authoring.stt_document_revisions TO vera_authoring_runtime", "REVOKE UPDATE ON stt_authoring.stt_document_revisions FROM vera_authoring_runtime"],
      ["GRANT UPDATE(created_at) ON stt_authoring.stt_comment_events TO vera_authoring_runtime", "REVOKE UPDATE(created_at) ON stt_authoring.stt_comment_events FROM vera_authoring_runtime"],
      ["REVOKE INSERT ON stt_authoring.stt_live_updates FROM vera_authoring_runtime", "GRANT INSERT ON stt_authoring.stt_live_updates TO vera_authoring_runtime"],
      ["GRANT SELECT ON public.verified_member_emails TO vera_authoring_runtime", "REVOKE SELECT ON public.verified_member_emails FROM vera_authoring_runtime"],
      ["GRANT DELETE ON public.project_members TO vera_authoring_runtime", "REVOKE DELETE ON public.project_members FROM vera_authoring_runtime"],
      ["CREATE TABLE stt_authoring.unknown_table()", "DROP TABLE stt_authoring.unknown_table"],
    ] as const) {
      await admin.query(grant);
      await expect(check(), grant).rejects.toThrow();
      await admin.query(undo);
    }
    await check();
  });

  it("checks the size of saved history at startup and once a day while people only edit live, without holding up an edit", async () => {
    const free = (bytes: number) => { vi.mocked(statfs).mockResolvedValue({ bavail: bytes, bsize: 1 } as never); };
    await server.stop();
    const lines: string[] = [];
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation((line) => { lines.push(String(line)); return true; });
    const clock = vi.spyOn(Date, "now");
    const blocker = new pg.Client({ connectionString: postgres.url("operator", CATALOG) });
    await blocker.connect();
    try {
      free(500e9);
      // Nothing here asks for the check: the shared server makes it by itself.
      server = await start();
      await vi.waitFor(() => { expect(lines).toEqual([expect.stringMatching(/^Saved history: (?:less than 1|[\d.]+) MB\. Free disk space: 500 GB\.\n$/u)]); }, 5000);
      const writer = await join_("editor", rolesId), reader = await join_("researcher", rolesId);
      expect(lines.splice(0)).toEqual([expect.stringContaining("Saved history")]);

      // A day later nobody loads a page; the only traffic is typing. The check cannot finish yet.
      free(3e9);
      await blocker.query("BEGIN; LOCK TABLE stt_authoring.stt_settings_revisions IN ACCESS EXCLUSIVE MODE");
      const tomorrow = Date.now() + 86_400_000;
      clock.mockImplementation(() => tomorrow);
      type(writer.client, " Typed a day later.");
      await vi.waitFor(async () => {
        expect((await admin.query("SELECT 1 FROM pg_locks WHERE relation='stt_authoring.stt_settings_revisions'::regclass AND NOT granted")).rows).toHaveLength(1);
        expect(JSON.stringify(reader.client.read())).toContain("Typed a day later.");
      }, 5000);
      expect(lines).toEqual([]);
      await blocker.query("ROLLBACK");
      const warning = ["WARNING: This computer is low on disk space: 3.0 GB free.\n",
        "Nothing has been deleted. For the details, run: npm run history:size\n"];
      await vi.waitFor(() => { expect(lines).toEqual(warning); }, 5000);

      type(writer.client, " And again.");
      await vi.waitFor(() => { expect(JSON.stringify(reader.client.read())).toContain("And again."); }, 5000);
      for (const c of [writer, reader]) { c.socket.close(); await c.closed; }
      await server.stop(); // Waits for any check still running.
      expect(lines).toEqual(warning);
    } finally {
      await blocker.end();
      clock.mockRestore(); stderr.mockRestore(); vi.mocked(statfs).mockReset();
    }
    server = await start();
  });

  it("reports the shared database's saved history from npm run history:size, and an error when a table is missing", async () => {
    const report = (env: Record<string, string>) => new Promise<{ code: number; out: string; err: string }>((resolve) => {
      execFile(process.execPath, ["--import", "tsx", "src/history-size.ts"], {
        cwd: fileURLToPath(new URL("../", import.meta.url)), env: { PATH: process.env.PATH, HOME: root, ...env },
      }, (error, out, err) => { resolve({ code: error ? Number(error.code) : 0, out, err }); });
    });
    const shared = { VERA_STT_SHARED_DATABASE_URL: config.databaseUrl };
    const good = await report(shared);
    expect(good).toMatchObject({ code: 0, err: "" });
    expect(good.out).toMatch(/^Saved history takes (?:less than 1|[\d.]+) MB\. The whole database takes [\d.]+ MB\.\n/u);
    expect(good.out).toMatch(/ {2}Synthetic \(\d+ saved versions?, /u);
    expect(good.out).toContain("Nothing was changed or deleted.");

    const refused = [
      await report({ ...shared, VERA_STT_QA_DATABASE_URL: postgres.url("legacy_app", LEGACY) }), // Which one?
      await report({ VERA_STT_SHARED_DATABASE_URL: postgres.url("operator", CATALOG) }),
      await report({}),
    ];
    for (const { code, out, err } of refused) {
      expect({ code, out }).toEqual({ code: 1, out: "" });
      expect(err).toContain("VERA_STT_SHARED_DATABASE_URL");
      expect(err).not.toContain("synthetic");
    }

    await admin.query("ALTER TABLE stt_authoring.stt_live_clients RENAME TO moved_away");
    try {
      await expect(readHistorySize(runtime, root)).rejects.toThrow("history tables missing");
      const missing = await report(shared);
      expect(missing).toMatchObject({ code: 1, out: "" });
      expect(missing.err).toContain("The size of saved history could not be read.");
    } finally { await admin.query("ALTER TABLE stt_authoring.moved_away RENAME TO stt_live_clients"); }
  });
});
