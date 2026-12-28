import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { request as nodeRequest } from "node:http";
import { AGENT_PROTOCOL_VERSION } from "@vera/project-builds";
import { BROWSER_COLLABORATION_PROTOCOL, BROWSER_TICKET_PREFIX, CollaborationClient } from "@vera/project-collaboration";
import { createResearchClipOccurrenceV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { FRONT_DOOR_ANSWER_HEADER, FRONT_DOOR_HEADER, FRONT_DOOR_ITEM_USE_PATH, FRONT_DOOR_LAST_CHANGES_PATH, FRONT_DOOR_SESSION_ENDED_PATH, signHandover, type Handover } from "../src/front-door.js";
import { hasPostgres } from "./disposable-postgres.js";
import { sharedNextHost, type CatalogPerson, type SharedNextHost } from "./shared-next-host.js";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 120_000 });
const secret = randomBytes(32).toString("base64url");

/** Research #287: the real shared server, reached the way the front door reaches it and every way it must not be. */
describe.skipIf(!hasPostgres)("shared Authoring behind the front door", () => {
  let host: SharedNextHost, origin: string;
  const sessions = new Map<string, { sessionId: string; csrfToken: string }>();
  beforeAll(async () => { host = await sharedNextHost(secret, true); origin = `http://127.0.0.1:${host.port}`; });
  afterAll(async () => { await host?.stop(); });

  const sessionOf = (who: string) => {
    if (!sessions.has(who)) sessions.set(who, { sessionId: randomBytes(32).toString("base64url"), csrfToken: randomBytes(32).toString("base64url") });
    return sessions.get(who)!;
  };
  const statement = (who: CatalogPerson, method: string, path: string, change: Partial<Handover> = {}) => signHandover(secret, {
    kind: "http", method, path, issuedAt: Date.now(), expiresAt: Date.now() + 3_600_000, personId: host.ids[who], ...sessionOf(who), ...change });
  const browser = (who: CatalogPerson) => ({ origin, "sec-fetch-site": "same-origin", "x-vera-authoring": "1",
    "x-vera-csrf": sessionOf(who).csrfToken, "content-type": "application/json" });
  const call = (who: CatalogPerson, path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) =>
    fetch(origin + path, { method, headers: { ...browser(who), [FRONT_DOOR_HEADER]: statement(who, method, path), ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }) });
  const project = () => `/authoring/projects/${host.projectId}`;

  // #793: the key comes from the front door's own secret, and the tables are used through the restricted login.
  it("lets each catalog person catch up and acknowledge only for themselves", async () => {
    const path = project() + "/contributions";
    const read = async (who: CatalogPerson, query = "") => {
      const response = await call(who, path + query);
      return { status: response.status, view: await response.json() as { selfActorId: string; pendingCount: number; boundaryToken: string; viewToken: string } };
    };
    const review = async (who: CatalogPerson, boundaryToken: string) =>
      (await call(who, path + "/review", "POST", { boundaryToken, clientMutationId: randomUUID() })).status;
    expect(await (await call("editor", "/authoring/account")).json()).toMatchObject({ contributions: true });
    for (const who of ["editor", "viewer"] as const) expect((await read(who)).view).toMatchObject({ selfActorId: host.ids[who], pendingCount: 0 });
    const { document, revision } = await host.documents.getDocument(host.projectId, host.as("owner"));
    await host.documents.putDocument(host.projectId, host.as("owner"), { expectedRevision: revision, clientMutationId: randomUUID(),
      document: { ...document, title: "Retitled" } });
    const mine = (await read("editor")).view, theirs = (await read("viewer")).view;
    expect(mine.pendingCount).toBeGreaterThan(0);
    expect([await review("owner", mine.boundaryToken), await review("editor", theirs.boundaryToken), await review("viewer", theirs.boundaryToken)])
      .toEqual([400, 400, 403]);
    expect(await review("editor", mine.boundaryToken)).toBe(200);
    const again = await read("editor", "?" + new URLSearchParams({ viewToken: mine.viewToken, refresh: "true", range: "rev" }).toString());
    expect([again.status, again.view.pendingCount, (await read("viewer")).view.pendingCount]).toEqual([200, 0, theirs.pendingCount]);
  });

  const ticketFor = async (who: CatalogPerson) => {
    const access = await (await call(who, project() + "/access")).json() as Record<string, unknown>;
    const issued = await call(who, project() + "/collaboration-ticket", "POST", { actorId: access.actorId,
      membershipVersion: access.membershipVersion, admissionGeneration: access.admissionGeneration });
    expect(issued.status).toBe(200);
    return (await issued.json() as { ticket: string }).ticket;
  };
  const connect = (ticket: string, headers: Record<string, string>) => new WebSocket(origin.replace("http", "ws") + project() + "/collaboration",
    [BROWSER_COLLABORATION_PROTOCOL, BROWSER_TICKET_PREFIX + ticket], { headers: { origin, ...headers } });
  const upgradeStatement = (who: CatalogPerson, change: Partial<Handover> = {}) =>
    ({ [FRONT_DOOR_HEADER]: statement(who, "GET", project() + "/collaboration", { kind: "upgrade", ...change }) });
  const outcome = (socket: WebSocket) => new Promise<number>(resolve => {
    socket.on("unexpected-response", (_request, response) => { resolve(response.statusCode!); });
    socket.on("open", () => { resolve(101); });
    socket.on("error", () => undefined);
  });
  const join = async (who: CatalogPerson) => {
    const socket = connect(await ticketFor(who), upgradeStatement(who));
    const client = new CollaborationClient();
    socket.binaryType = "nodebuffer";
    socket.on("message", (data: Buffer) => { if (data[0] !== 7) client.receive(new Uint8Array(data)); });
    const closed = new Promise<number>(resolve => socket.on("close", code => { client.detached(); resolve(code); }));
    expect(await outcome(socket)).toBe(101);
    client.attach({ send: bytes => { if (socket.readyState === WebSocket.OPEN) socket.send(bytes); }, close: () => { socket.close(); } });
    await client.whenSynced();
    return { client, socket, closed };
  };
  const type = (client: CollaborationClient, text: string) => {
    client.change(value => {
      (value as unknown as { document: ScriptDocumentV2 }).document.activeDraft.blocks.find(b => b.type === "narration")!.text += text;
    });
  };
  const endSession = (who: string, change: Partial<Handover> = {}) => fetch(origin + FRONT_DOOR_SESSION_ENDED_PATH, { method: "POST", headers: {
    [FRONT_DOOR_HEADER]: signHandover(secret, { kind: "control", method: "POST", path: FRONT_DOOR_SESSION_ENDED_PATH, issuedAt: Date.now(),
      sessionId: sessionOf(who).sessionId, expiresAt: Date.now() + 3_600_000, ...change }) } });

  it("knows the signed person, answers the statement, and keeps its own token check", async () => {
    const account = await call("editor", "/authoring/account");
    expect(await account.json()).toMatchObject({ mode: "account", actorId: host.ids.editor, csrfToken: sessionOf("editor").csrfToken });
    const path = "/next/?project=" + host.projectId, header = statement("viewer", "GET", path);
    const page = await fetch(origin + path, { headers: { [FRONT_DOOR_HEADER]: header } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('src="/next/app.js"');
    expect(page.headers.get(FRONT_DOOR_ANSWER_HEADER)).toBe(createHmac("sha256", secret).update("vera-front-door-answer/v1\n").update(header).digest("base64url"));
    expect((await call("editor", project() + "/write-session", "POST", {})).status).toBe(200);
    for (const csrf of ["", sessionOf("viewer").csrfToken]) {
      expect((await call("editor", project() + "/write-session", "POST", {}, { "x-vera-csrf": csrf })).status).toBe(403);
    }
    expect((await call("viewer", project() + "/write-session", "POST", {})).status).toBe(403);
  });

  it("refuses every address sent straight to its port", async () => {
    const forged = { "x-vera-front-door-person": host.ids.owner, "x-user-id": host.ids.owner, cookie: "s=owner", authorization: "Bearer " + host.ids.owner };
    for (const [method, path] of [["GET", "/"], ["GET", "/next/"], ["GET", "/next/app.js"], ["GET", "/live-authoring.js"], ["GET", "/collaboration-client.js"],
      ["GET", "/authoring/account"], ["POST", "/authoring/account/sign-in"], ["POST", "/authoring/account/sign-out"], ["GET", project()],
      ["GET", project() + "/document"], ["PUT", project() + "/document"], ["POST", project() + "/collaboration-ticket"],
      ["POST", project() + "/agent-pairing-offers"], ["GET", `/authoring/research/${host.projectId}/library-counts`], ["POST", "/authoring/command"],
      ["POST", "/api/problem-reports"], ["GET", `/v1/projects/${host.projectId}/document`], ["POST", FRONT_DOOR_SESSION_ENDED_PATH]] as const) {
      for (const headers of [{}, forged, { ...forged, [FRONT_DOOR_HEADER]: signHandover("x".repeat(20) + secret.slice(20), {} as Handover) },
        { ...forged, [FRONT_DOOR_HEADER]: statement("owner", method, "/authoring/account?elsewhere") }]) {
        const response = await fetch(origin + path, { method, headers: { ...browser("owner"), ...headers }, ...(method !== "GET" && { body: "{}" }) });
        expect(response.status, `${method} ${path}`).toBe(403);
        expect(await response.json()).toEqual({ error: "front_door_required" });
        expect(response.headers.get(FRONT_DOOR_ANSWER_HEADER)).toBeNull();
      }
    }
  });

  it("refuses before reading a body", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const outgoing = nodeRequest(origin + project() + "/document", { method: "PUT", timeout: 5_000, headers: { ...browser("owner"), "content-length": 1_000_000 } },
        response => { resolve(response.statusCode!); response.resume(); outgoing.destroy(); });
      outgoing.on("timeout", () => { outgoing.destroy(new Error("waited for the body")); });
      outgoing.on("error", reject);
      outgoing.flushHeaders();
    });
    expect(status).toBe(403);
  });

  it("opens a live connection only with a signed upgrade and its own unused ticket", async () => {
    const ticket = await ticketFor("editor");
    for (const headers of [{}, { cookie: "s=editor" }, { "x-vera-front-door-person": host.ids.editor },
      { [FRONT_DOOR_HEADER]: statement("editor", "GET", project() + "/collaboration") },
      upgradeStatement("editor", { path: "/elsewhere" }), upgradeStatement("editor", { issuedAt: Date.now() - 60_000 })]) {
      expect(await outcome(connect(ticket, headers))).toBe(403);
    }
    // Somebody else's session cannot use the ticket either.
    expect(await outcome(connect(ticket, upgradeStatement("owner")))).toBe(401);
    const socket = connect(ticket, upgradeStatement("editor"));
    expect(await outcome(socket)).toBe(101);
    expect(await outcome(connect(ticket, upgradeStatement("editor")))).toBe(403);
    socket.terminate();
  });

  it("closes a session's connections when the front door ends it, and no one else's", async () => {
    const editor = await join("editor"), owner = await join("owner"), unused = await ticketFor("editor");
    type(editor.client, " Before.");
    await vi.waitFor(() => { expect(JSON.stringify(owner.client.read())).toContain("Before."); }, 5000);
    expect((await fetch(origin + FRONT_DOOR_SESSION_ENDED_PATH, { method: "POST" })).status).toBe(403);
    expect((await endSession("editor")).status).toBe(204);
    expect(await editor.closed).toBe(4401);
    expect((await call("editor", "/authoring/account")).status).toBe(403);
    expect(await outcome(connect(unused, upgradeStatement("editor")))).toBe(403);
    type(owner.client, " After.");
    await vi.waitFor(() => { expect(owner.client.hasUnsyncedChanges).toBe(false); }, 5000);
    expect(JSON.stringify(editor.client.read())).not.toContain("After.");
    // Signing in again is a new session and works.
    sessions.delete("editor");
    const again = await join("editor");
    expect(JSON.stringify(again.client.read())).toContain("After.");
    again.socket.close(); owner.socket.close();
    await Promise.all([again.closed, owner.closed]);
  });

  // Research #1058: asked before a Library item is deleted, so a script never points at nothing.
  it("tells Research whether any script uses a Library item, and nothing more", async () => {
    const itemUse = (item: string, change: Partial<Handover> = {}) => {
      const path = `${FRONT_DOOR_ITEM_USE_PATH}?item=${item}`;
      return fetch(origin + path, { method: "POST", headers: { [FRONT_DOOR_HEADER]: signHandover(secret, { kind: "control", method: "POST",
        path, issuedAt: Date.now(), sessionId: "r".repeat(43), expiresAt: Date.now() + 30_000, ...change }) } });
    };
    const used = async (item: string) => {
      const response = await itemUse(item);
      expect(response.status).toBe(200);
      return await response.json() as unknown;
    };
    const clip = randomUUID(), idea = randomUUID(), elsewhere = randomUUID(), other = randomUUID();
    expect(await used(clip)).toEqual({ used: false });

    // Placed by somebody writing live. The answer covers it as soon as the server has it.
    const owner = await join("owner");
    owner.client.change(value => {
      const { document } = value as unknown as { document: ScriptDocumentV2 };
      document.activeDraft.blocks.push(createResearchClipOccurrenceV2({ rowId: randomUUID(), payloadId: randomUUID(), orderKey: "zz",
        candidate: { id: clip, projectId: other, catalogVideoId: randomUUID(), version: 1, englishText: "Synthetic words",
          video: { youtubeVideoId: "synthetic01", canonicalUrl: "https://www.youtube.com/watch?v=synthetic01", title: "Synthetic" },
          selection: { trackId: randomUUID(), transcriptVersion: 1, firstSegmentId: randomUUID(), lastSegmentId: randomUUID(),
            transcriptStartMs: 0, transcriptEndMs: 1000, exportStartMs: 0, exportEndMs: 1000, text: "Synthetic words", timingPrecision: "cue" } } }));
    });
    await vi.waitFor(() => { expect(owner.client.hasUnsyncedChanges).toBe(false); }, 5000);
    expect(await used(clip)).toEqual({ used: true });
    expect(await used(clip.toUpperCase())).toEqual({ used: true });
    owner.socket.close(); await owner.closed;
    await vi.waitFor(async () => {
      expect((await host.documents.getDocument(host.projectId, host.as("owner"))).document.activeDraft.blocks.length).toBeGreaterThan(1);
      const { rows } = await host.admin.query("SELECT 1 FROM stt_authoring.stt_document_heads WHERE position($1 in document_json)>0", [clip]);
      expect(rows).toHaveLength(1);
    }, 5000);

    // Each place by itself: the live text alone, then the saved script alone.
    const swap = (table: string, column: string, value: string) => host.admin.query(`UPDATE stt_authoring.${table} SET ${column}=$2 WHERE project_id=$1`, [host.projectId, value]);
    const { rows: [saved] } = await host.admin.query<{ document_json: string; state_base64: string }>(
      "SELECT d.document_json,l.state_base64 FROM stt_authoring.stt_document_heads d JOIN stt_authoring.stt_live_heads l USING(project_id) WHERE project_id=$1", [host.projectId]);
    await swap("stt_document_heads", "document_json", "{}");
    expect(await used(clip)).toEqual({ used: true });
    await swap("stt_live_heads", "state_base64", "");
    expect(await used(clip)).toEqual({ used: false });
    await swap("stt_document_heads", "document_json", saved!.document_json);
    expect(await used(clip)).toEqual({ used: true });
    await swap("stt_live_heads", "state_base64", saved!.state_base64);

    // A project the asker may know nothing about, and Ideas.
    await host.admin.query("INSERT INTO public.projects VALUES($1,'Another')", [other]);
    await host.admin.query("INSERT INTO stt_authoring.stt_projects(id,title,created_by,client_create_request_id,create_request_digest) SELECT $1,'Another',created_by,$2,create_request_digest FROM stt_authoring.stt_projects WHERE id=$3",
      [other, randomUUID(), host.projectId]);
    await host.admin.query("INSERT INTO stt_authoring.stt_document_heads(project_id,document_id,revision,document_json,content_digest,updated_by) SELECT $1,$2,0,$3,content_digest,updated_by FROM stt_authoring.stt_document_heads WHERE project_id=$4",
      [other, randomUUID(), JSON.stringify({ stash: [{ researchStill: { itemId: elsewhere } }] }), host.projectId]);
    await host.admin.query("INSERT INTO stt_authoring.stt_idea_heads(project_id,document_id,revision,ideas_json,content_digest,updated_by) SELECT $1,document_id,1,$2,content_digest,updated_by FROM stt_authoring.stt_document_heads WHERE project_id=$1",
      [other, JSON.stringify([{ itemId: idea }])]);
    expect(await used(elsewhere)).toEqual({ used: true });
    expect(await used(idea)).toEqual({ used: true });
    expect(await used(randomUUID())).toEqual({ used: false });

    // Taken out of the script again by live editing: free to delete, with nothing left behind.
    const again = await join("owner");
    again.client.change(value => {
      const { activeDraft } = (value as unknown as { document: ScriptDocumentV2 }).document;
      activeDraft.blocks = activeDraft.blocks.filter(block => !JSON.stringify(block).includes(clip));
    });
    await vi.waitFor(async () => { expect(await used(clip)).toEqual({ used: false }); }, 5000);
    again.socket.close(); await again.closed;

    // Only Research's own signed question is answered.
    const path = `${FRONT_DOOR_ITEM_USE_PATH}?item=${clip}`;
    expect((await fetch(origin + path, { method: "POST" })).status).toBe(403);
    expect((await fetch(origin + path, { method: "POST", headers: { [FRONT_DOOR_HEADER]: statement("owner", "POST", path) } })).status).toBe(403);
    expect((await itemUse(clip, { path: `${FRONT_DOOR_ITEM_USE_PATH}?item=${randomUUID()}` })).status).toBe(403);
    for (const bad of ["", "clip", clip + "&item=" + clip, "%25"]) expect((await itemUse(bad)).status, bad).toBe(404);
  });

  // Research #1103: Home names who last changed each script. Its own host, so nobody has changed anything yet.
  it("tells Research who last changed each script a person may see, and when", async () => {
    const own = await sharedNextHost(secret);
    try {
      const at = `http://127.0.0.1:${own.port}`;
      const ask = (person: string, change: Partial<Handover> = {}) => {
        const path = `${FRONT_DOOR_LAST_CHANGES_PATH}?person=${person}`;
        return fetch(at + path, { method: "POST", headers: { [FRONT_DOOR_HEADER]: signHandover(secret, { kind: "control", method: "POST",
          path, issuedAt: Date.now(), sessionId: "r".repeat(43), expiresAt: Date.now() + 30_000, ...change }) } });
      };
      const changes = async (who: CatalogPerson = "viewer") => {
        const response = await ask(own.ids[who]);
        expect(response.status).toBe(200);
        return (await response.json() as { projects: { projectId: string; actorId: string; at: string }[] }).projects;
      };
      const now = async () => (await own.admin.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0]!.now.getTime();
      const sql = (text: string, values: unknown[] = []) => own.admin.query(text, values);
      // An empty script that somebody only created.
      expect(await changes()).toEqual([]);

      const before = await now();
      const { document, revision } = await own.documents.getDocument(own.projectId, own.as("owner"));
      await own.documents.putDocument(own.projectId, own.as("owner"), { expectedRevision: revision, clientMutationId: randomUUID(),
        document: { ...document, title: "Retitled" } });
      const [saved, ...none] = await changes();
      expect(none).toEqual([]);
      expect(saved).toEqual({ projectId: own.projectId, actorId: own.ids.owner, at: expect.stringMatching(/Z$/u) as string });
      expect(Date.parse(saved!.at)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(saved!.at)).toBeLessThanOrEqual(await now());

      // Somebody opens it: the rows this writes are nobody's change.
      const live = (sequence: number, who: CatalogPerson, origin: string, seconds: number) => sql(
        "INSERT INTO stt_authoring.stt_live_updates(project_id,live_sequence,actor_id,origin,update_base64,created_at) VALUES($1,$2,$3,$4,'',now()+$5*interval '1 second')",
        [own.projectId, sequence, own.ids[who], origin, seconds]);
      await live(1, "administrator", "seed", 10);
      await live(2, "administrator", "document_save", 11);
      expect(await changes()).toEqual([saved]);
      // A live edit counts at once. Writing it into the saved script later does not change who or when.
      await live(3, "editor", "client", 20);
      const [edited] = await changes();
      expect(edited!.actorId).toBe(own.ids.editor);
      await sql("INSERT INTO stt_authoring.stt_live_materializations(project_id,live_sequence,document_revision) VALUES($1,3,$2)", [own.projectId, revision + 1]);
      await sql("UPDATE stt_authoring.stt_document_heads SET updated_by=$2,updated_at=now()+interval '30 seconds' WHERE project_id=$1", [own.projectId, own.ids.administrator]);
      expect(await changes()).toEqual([edited]);
      // Ideas saved without live editing.
      await sql("INSERT INTO stt_authoring.stt_idea_heads(project_id,document_id,revision,ideas_json,content_digest,updated_by,updated_at) SELECT project_id,document_id,1,'[]',content_digest,$2,now()+interval '40 seconds' FROM stt_authoring.stt_document_heads WHERE project_id=$1",
        [own.projectId, own.ids.owner]);
      const [ideas] = await changes();
      expect(ideas!.actorId).toBe(own.ids.owner);

      // A comment counts until it is deleted, and then neither it nor the deletion does.
      const comment = (n: number, operation: object) => sql("INSERT INTO stt_authoring.stt_comment_events(project_id,comment_revision,expected_comment_revision,document_revision,actor_id,client_mutation_id,request_digest,operation_json,created_at)" +
        " SELECT project_id,$2::int,$2::int-1,0,$3,$4,content_digest,$5,now()+(50+$2::int)*interval '1 second' FROM stt_authoring.stt_document_heads WHERE project_id=$1",
      [own.projectId, n, own.ids.viewer, randomUUID(), JSON.stringify(operation)]);
      await comment(1, { kind: "create", body: 'Say "kind":"delete" and "redacted":true', mentionActorIds: [] });
      expect((await changes())[0]!.actorId).toBe(own.ids.viewer);
      await sql("UPDATE stt_authoring.stt_comment_events SET operation_json=$2 WHERE project_id=$1", [own.projectId, JSON.stringify({ kind: "create", redacted: true })]);
      await comment(2, { kind: "delete" });
      expect(await changes()).toEqual([ideas]);

      // Only a current member of an active project is told anything.
      expect(await (await ask(randomUUID())).json()).toEqual({ projects: [] });
      await sql("DELETE FROM public.project_members WHERE user_id=$1", [own.ids.researcher]);
      expect(await changes("researcher")).toEqual([]);
      await sql("UPDATE public.users SET admission_disabled=true WHERE id=$1", [own.ids.editor]);
      expect(await changes("editor")).toEqual([]);
      // Research decides what to call somebody who has gone, so their change is still reported.
      await sql("DELETE FROM public.project_members WHERE user_id=$1", [own.ids.owner]);
      expect(await changes()).toEqual([ideas]);
      await sql("UPDATE public.projects SET state='archived'");
      expect(await changes()).toEqual([]);

      // Only Research's own signed question is answered.
      const path = `${FRONT_DOOR_LAST_CHANGES_PATH}?person=${own.ids.viewer}`;
      expect((await fetch(at + path, { method: "POST" })).status).toBe(403);
      expect((await fetch(at + path, { method: "POST", headers: { [FRONT_DOOR_HEADER]: signHandover(secret, { kind: "http", method: "POST", path,
        issuedAt: Date.now(), expiresAt: Date.now() + 30_000, personId: own.ids.viewer, ...sessionOf("viewer") }) } })).status).toBe(403);
      expect((await ask(own.ids.viewer, { path: `${FRONT_DOOR_LAST_CHANGES_PATH}?person=${own.ids.owner}` })).status).toBe(403);
      for (const bad of ["", "viewer", own.ids.viewer + "&person=" + own.ids.owner]) expect((await ask(bad)).status, bad).toBe(404);
    } finally { await own.stop(); }
  }, 120_000);

  it("tells Research about a real live edit, and keeps its time once the edit is saved", async () => {
    const latest = async () => {
      const path = `${FRONT_DOOR_LAST_CHANGES_PATH}?person=${host.ids.viewer}`;
      const response = await fetch(origin + path, { method: "POST", headers: { [FRONT_DOOR_HEADER]: signHandover(secret, { kind: "control",
        method: "POST", path, issuedAt: Date.now(), sessionId: "r".repeat(43), expiresAt: Date.now() + 30_000 }) } });
      return (await response.json() as { projects: { projectId: string; actorId: string; at: string }[] }).projects.find(p => p.projectId === host.projectId);
    };
    const revision = async () => (await host.documents.getDocument(host.projectId, host.as("owner"))).revision;
    const before = await revision(), editor = await join("editor");
    type(editor.client, " Last change.");
    await vi.waitFor(() => { expect(editor.client.hasUnsyncedChanges).toBe(false); }, 5000);
    const { rows: [edit] } = await host.admin.query<{ created_at: Date }>(
      "SELECT created_at FROM stt_authoring.stt_live_updates WHERE project_id=$1 AND origin='client' ORDER BY live_sequence DESC LIMIT 1", [host.projectId]);
    const expected = { projectId: host.projectId, actorId: host.ids.editor, at: edit!.created_at.toISOString() };
    await vi.waitFor(async () => { expect(await revision()).toBeGreaterThan(before); }, 5000);
    expect(await latest()).toEqual(expected);
    // Another person opening the script changes nothing.
    const viewer = await join("viewer");
    expect(await latest()).toEqual(expected);
    editor.socket.close(); viewer.socket.close();
    await Promise.all([editor.closed, viewer.closed]);
  });

  it("loses no edit while two people write at once", async () => {
    // The short, local version of Research's ten-minute `npm run front-door:live-edit`.
    const writers = [await join("owner"), await join("editor")], typed: string[] = [];
    for (const until = Date.now() + 4_000; Date.now() < until;) {
      for (const [person, { client }] of writers.entries()) {
        const word = `<${person}.${typed.length}>`;
        type(client, word);
        typed.push(word);
      }
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    const text = (client: CollaborationClient) => (client.read() as unknown as { document: ScriptDocumentV2 }).document.activeDraft.blocks.find(b => b.type === "narration")!.text;
    await vi.waitFor(() => {
      for (const { client } of writers) expect(client.hasUnsyncedChanges).toBe(false);
      expect(text(writers[0]!.client)).toBe(text(writers[1]!.client));
    }, 10_000);
    const saved = await (await call("owner", project() + "/document")).json() as { document: ScriptDocumentV2 };
    const final = saved.document.activeDraft.blocks.find(b => b.type === "narration")!.text;
    expect(typed.filter(word => final.split(word).length !== 2)).toEqual([]);
    expect(typed.length).toBeGreaterThan(50);
    for (const { socket } of writers) socket.close();
    await Promise.all(writers.map(({ closed }) => closed));
  });

  it("holds a locked script against an Editor who comes through the front door, and says so live (#2046)", async () => {
    const owner = await join("owner"), editor = await join("editor");
    const lock = (who: CatalogPerson, locked: boolean) => call(who, project() + "/script-lock", "PUT", { locked });
    const text = (client: CollaborationClient) => JSON.stringify(client.read());
    expect((await lock("editor", true)).status).toBe(403);
    type(editor.client, " Before the lock.");
    expect((await lock("owner", true)).status).toBe(200);
    const saved = async () => await (await call("owner", project() + "/document")).json() as { revision: number; document: ScriptDocumentV2 };
    const before = await saved();
    expect(JSON.stringify(before.document)).toContain("Before the lock.");
    await vi.waitFor(() => { expect(editor.client.lockedOut).toBe(true); }, 5000);
    expect(owner.client.lockedOut).toBe(false);

    // A held lease and an open connection, each used straight past the page.
    const { writeSessionId } = await (await call("editor", project() + "/write-session", "POST", {})).json() as { writeSessionId: string };
    const save = await call("editor", project() + "/document", "PUT", { expectedRevision: before.revision,
      clientMutationId: randomUUID(), document: { ...before.document, title: "REFUSED" }, liveHead: {} }, { "x-vera-write-session": writeSessionId });
    expect([save.status, await save.json()]).toEqual([403, { error: "script_locked" }]);
    type(editor.client, " REFUSED");
    await vi.waitFor(() => { expect(editor.client.retainedRestoreDrafts.map(({ reason }) => reason)).toEqual(["script_locked"]); }, 5000);
    // It keeps those words to copy and starts again from the shared script, as a page does.
    editor.socket.close(); await editor.closed;
    const again = await join("editor");
    expect(again.client.lockedOut).toBe(true);
    type(owner.client, " By the owner.");
    await vi.waitFor(() => { expect(text(again.client)).toContain("By the owner."); }, 5000);
    for (const path of ["/document", "/comments", "/history"]) expect((await call("editor", project() + path)).status, path).toBe(200);

    expect((await lock("owner", false)).status).toBe(200);
    await vi.waitFor(() => { expect(again.client.lockedOut).toBe(false); }, 5000);
    type(again.client, " Unlocked.");
    await vi.waitFor(() => { expect(text(owner.client)).toContain("Unlocked."); }, 5000);
    expect(JSON.stringify(await saved())).not.toContain("REFUSED");
    owner.socket.close(); again.socket.close();
    await Promise.all([owner.closed, again.closed]);
  });

  it("closes at the session's last moment even if nobody says so", async () => {
    const socket = connect(await ticketFor("viewer"), upgradeStatement("viewer", { expiresAt: Date.now() + 2_000 }));
    expect(await outcome(socket)).toBe(101);
    expect(await new Promise(resolve => socket.on("close", resolve))).toBe(4401);
  });

  it("closes a removed member's idle connection and refuses them everywhere", async () => {
    const removed = await join("researcher");
    await host.admin.query("DELETE FROM public.project_members WHERE project_id=$1 AND user_id=$2", [host.projectId, host.ids.researcher]);
    expect(await removed.closed).toBe(4403);
    for (const path of ["", "/document", "/access", "/comments"]) expect((await call("researcher", project() + path)).status, path).toBe(403);
  });

  it("lets the owner, and nobody below, revoke a pairing offer and a paired agent", async () => {
    const offers = project() + "/agent-pairing-offers";
    const offer = async () => await (await call("owner", offers, "POST", { agentLabel: "Synthetic Mac", protocolVersion: AGENT_PROTOCOL_VERSION })).json() as
      { offerId: string; offerToken: string };
    const consume = (offerToken: string) => fetch(origin + "/v1/agent-pairing/consume", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: host.projectId, offerToken, protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["free_package_v1"] }) });
    const withdrawn = await offer();
    expect((await call("viewer", `${offers}/${withdrawn.offerId}`, "DELETE")).status).toBe(403);
    expect((await call("owner", `${offers}/${withdrawn.offerId}`, "DELETE")).status).toBe(200);
    expect((await consume(withdrawn.offerToken)).ok).toBe(false);
    const { agentId, agentToken } = await (await consume((await offer()).offerToken)).json() as { agentId: string; agentToken: string };
    const beat = async () => (await fetch(`${origin}/v1/agent/projects/${host.projectId}/heartbeat`, { method: "POST",
      headers: { authorization: "Bearer " + agentToken, "x-agent-credential-version": "1" } })).status;
    expect(await beat()).toBe(200);
    expect((await call("viewer", `${project()}/agents/${agentId}`, "DELETE")).status).toBe(403);
    expect((await call("owner", `${project()}/agents/${agentId}`, "DELETE")).status).toBe(200);
    expect(await beat()).toBe(401);
  });

  it("leaves the build agent's own calls alone, and gives them no person", async () => {
    const offer = await call("owner", project() + "/agent-pairing-offers", "POST", { agentLabel: "Synthetic Mac", protocolVersion: AGENT_PROTOCOL_VERSION });
    expect(offer.status).toBe(201);
    const paired = await fetch(origin + "/v1/agent-pairing/consume", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: host.projectId, offerToken: (await offer.json() as { offerToken: string }).offerToken,
        protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["free_package_v1"] }) });
    expect(paired.status).toBe(201);
    const { agentToken } = await paired.json() as { agentToken: string };
    const beat = (headers: Record<string, string>) => fetch(`${origin}/v1/agent/projects/${host.projectId}/heartbeat`, { method: "POST", headers });
    expect((await beat({ authorization: "Bearer " + agentToken, "x-agent-credential-version": "1" })).status).toBe(200);
    // Its other calls get past the front door too, to be judged by the agent's own credential.
    const list = { status: "complete", reason: null };
    const report = () => JSON.stringify({ schemaVersion: "vera-resolve-inventory/v1", checkId: randomUUID(), checkedAt: new Date().toISOString(),
      outcome: "checked", resolve: { edition: "studio", version: "21.2.0.6" }, items: [], lists: { fusion_transition: list, title_template: list,
        render_preset: list, builtin_transition: { status: "partial", reason: "no_enumeration" } } });
    for (const [method, call] of [["GET", "jobs"], ["GET", "queue"], ["POST", "resolve-inventory"]] as const) {
      const ask = (headers: Record<string, string>) => fetch(`${origin}/v1/agent/projects/${host.projectId}/${call}`, { method,
        headers: { "content-type": "application/json", ...headers }, ...(method === "POST" && { body: report() }) });
      expect((await ask({ authorization: "Bearer " + agentToken, "x-agent-credential-version": "1" })).status, call).toBe(200);
      expect((await ask({})).status, call).toBe(401);
    }
    const path = `/v1/agent/projects/${host.projectId}/heartbeat`;
    expect((await beat({ [FRONT_DOOR_HEADER]: statement("owner", "POST", path) })).status).toBe(401);
    // A made-up project never becomes a way around the front door.
    expect((await fetch(`${origin}/v1/agent/projects/${randomUUID()}/other`, { method: "POST" })).status).toBe(403);
  });
});
