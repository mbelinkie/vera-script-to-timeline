import { randomUUID } from "node:crypto";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { CollaborationClient, connectCollaborationSocket } from "@vera/project-collaboration";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { browserCommands, projectWrites } from "./project-writes.js";

// #2046: every route and live message that can change a script, each sent straight
// to a running host by an Editor while the script is locked. No page is involved.
type Fixture = Awaited<ReturnType<typeof accountFixture>>;
type Route = { method: string; path: string; body?: unknown };
const json = (value: unknown) => JSON.stringify(value);

const direct = (h: Fixture, who: string, { method, path, body }: Route) => fetch(`${h.origin}/v1/projects/${h.projectId}${path}`, {
  method, headers: { authorization: h.bearers[who]!, "content-type": "application/json" },
  ...(body !== undefined && { body: json(body) }) });
const lock = (h: Fixture, who: string, locked: boolean) => h.request(`/authoring/projects/${h.projectId}/script-lock`, who, {
  method: "PUT", body: json({ locked }), headers: { "content-type": "application/json" } });

/** Everything that holds script content, so a refused edit must leave it all as it was. */
async function scriptTables(h: Fixture) {
  const contents: Record<string, unknown[]> = {};
  for (const name of ["stt_projects", "stt_document_heads", "stt_document_revisions", "stt_document_restores", "stt_idea_heads",
    "stt_idea_revisions", "stt_subtitle_copy_heads", "stt_subtitle_copy_revisions", "stt_live_heads", "stt_live_updates"]) {
    contents[name] = (await h.db.query<{ row: string }>(`SELECT t::text AS row FROM "${name}" t ORDER BY 1`)).rows.map(({ row }) => row);
  }
  return contents;
}

/** The script routes in project-writes.ts, and those it does not list because each has its own suite. */
async function scriptEdits(h: Fixture): Promise<Route[]> {
  const listed = await projectWrites({ ...h, owner: h.actors.owner!, outsiderId: h.actors.outsider!.principalId });
  const edits = listed.filter(({ path }) => /^\/(?:document|ideas)|\/restore$/u.test(path));
  expect(edits.map(({ method, path }) => method + " " + path.replace(/[0-9a-f-]{36}/u, "ID"))).toEqual([
    "PUT /document", "POST /document/extras-operations", "PUT /ideas", "POST /ideas/promotions", "POST /checkpoints/ID/restore"]);
  const rowId = h.document.activeDraft.blocks[0]!.id, digest = "sha256:" + "a".repeat(64), clientMutationId = randomUUID();
  const { digest: documentDigest } = await h.documents.getDocument(h.projectId, h.actors.owner!);
  const subtitles = `/subtitle-copies/${randomUUID()}`;
  return [...edits,
    { method: "POST", path: subtitles + "/derive", body: { expectedSourceDigest: digest, expectedDocumentRevision: 0,
      expectedDocumentDigest: documentDigest, clientMutationId } },
    { method: "POST", path: subtitles + "/rederive", body: { expectedSourceDigest: digest, expectedVersion: 1, clientMutationId } },
    { method: "PATCH", path: subtitles, body: { operation: "edit", expectedSourceDigest: digest, expectedVersion: 1, clientMutationId, englishText: "No" } },
    { method: "PATCH", path: subtitles, body: { operation: "approve", expectedSourceDigest: digest, expectedVersion: 1, clientMutationId } },
    { method: "PUT", path: "/document", body: { expectedRevision: 0, clientMutationId, document: { ...h.document,
      activeDraft: { ...h.document.activeDraft, blocks: h.document.activeDraft.blocks.filter(({ id }) => id !== rowId) } } } },
  ];
}

it("refuses every script edit an Editor sends to a locked script and stores nothing, while a Producer may go on", async () => {
  const h = await accountFixture();
  try {
    const edits = await scriptEdits(h);
    // Held since before the lock, as an open page's is.
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    expect(await (await lock(h, "owner", true)).json()).toMatchObject({ projectId: h.projectId,
      scriptLock: { lockedBy: h.actors.owner!.principalId } });
    const before = await scriptTables(h);
    const browser = { "content-type": "application/json", "x-vera-write-session": lease };
    const refused = async (response: Response, name: string) =>
      expect([response.status, await response.json()], name).toEqual([403, { error: "script_locked" }]);

    for (const edit of edits) {
      const name = edit.method + " " + edit.path;
      await refused(await direct(h, "editor", edit), name + " by API");
      await refused(await h.request(`/authoring/projects/${h.projectId}${edit.path}`, "editor",
        { method: edit.method, body: json(edit.body), headers: browser }), name + " by browser");
    }
    for (const path of [...browserCommands, "/research-replace/undo", "/research-clip-audio-insert", "/research-clip-audio-prepare",
      "/research-stash-audio-prepare", `/projects/${h.projectId}/sorting-trial`,
      ...["operations", "acquire", "job", "preview", "compare"].map(kind => `/projects/${h.projectId}/document/page-authoring/${kind}`),
      "/research-media"]) {
      await refused(await h.request("/authoring" + path, "editor", { method: "POST", headers: browser,
        body: json({ timelineProjectId: h.projectId, document: h.document, action: "bind" }) }), path);
    }
    expect(await scriptTables(h)).toEqual(before);

    // The first of the same requests is accepted from a Producer, and from the Editor once it is unlocked.
    const title = (revision: number, words: string): Route => ({ method: "PUT", path: "/document",
      body: { expectedRevision: revision, clientMutationId: randomUUID(), document: { ...h.document, title: words } } });
    expect((await direct(h, "owner", title(0, "By the Producer"))).status).toBe(200);
    expect((await direct(h, "editor", title(1, "Still locked"))).status).toBe(403);
    expect(await (await lock(h, "owner", false)).json()).toEqual({ projectId: h.projectId, scriptLock: null });
    expect((await direct(h, "editor", title(1, "By the Editor"))).status).toBe(200);
  } finally { await h.stop(); }
}, 90_000);

it("lets everyone go on reading and commenting while it is locked, for every role", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    expect((await lock(h, "owner", true)).status).toBe(200);
    let commentRevision = 0;
    const comment = async (who: string, operation: Record<string, unknown>) => {
      const response = await h.request(`/authoring/projects/${h.projectId}/comments/operations`, who, { method: "POST",
        headers: { "content-type": "application/json", ...(who === "editor" && { "x-vera-write-session": lease }) },
        body: json({ expectedCommentRevision: commentRevision, clientMutationId: randomUUID(), operation }) });
      expect(response.status, who + " " + String(operation.kind)).toBe(200);
      ({ commentRevision } = await response.json() as { commentRevision: number });
    };
    const row = h.document.activeDraft.blocks.find((block) => block.type === "narration")!;
    const anchor = { kind: "text", blockId: row.id, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[0]!.id };
    const anchorCapture = { projectId: h.projectId, documentRevision: 0, anchor };
    for (const who of ["owner", "editor", "researcher", "viewer"]) {
      for (const path of ["/document", "/history", "/settings", "/comments", "/ideas", "/checkpoints"]) {
        expect((await direct(h, who, { method: "GET", path })).status, who + path).toBe(200);
      }
      const threadId = randomUUID();
      await comment(who, { kind: "create", threadId, messageId: randomUUID(), body: "From " + who, mentionActorIds: [], anchor, anchorCapture });
      await comment("editor", { kind: "reply", threadId, messageId: randomUUID(), body: "Seen", mentionActorIds: [] });
      await comment("editor", { kind: "resolve", threadId });
    }
    // Naming a saved version changes no words, so an Editor may still do it.
    expect((await direct(h, "editor", { method: "POST", path: "/checkpoints", body: { checkpointId: randomUUID(),
      clientMutationId: randomUUID(), sourceRevision: 0, name: "Before the build" } })).status).toBe(201);
    // Pictures and playback are read with a POST; the lock is not what answers them.
    for (const path of ["/research-media", "/research-library-media", "/research-trim-timing", "/research-footage-overlap", "/research-clip-prior-use"]) {
      const response = await h.request("/authoring" + path, "editor", { method: "POST",
        headers: { "content-type": "application/json", "x-vera-write-session": lease },
        body: json({ timelineProjectId: h.projectId, action: "frame" }) });
      expect(await response.text(), path).not.toContain("script_locked");
    }
  } finally { await h.stop(); }
}, 90_000);

it("lets only a Producer switch the lock, by either route, and takes only a plain yes or no", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
    for (const who of ["editor", "researcher", "viewer", "outsider"]) {
      for (const locked of [true, false]) {
        expect((await lock(h, who, locked)).status, who).toBe(403);
        expect((await direct(h, who, { method: "PUT", path: "/script-lock", body: { locked } })).status, who).toBe(403);
      }
    }
    for (const body of [{}, { locked: "yes" }, { locked: true, by: "someone else" }]) {
      expect((await direct(h, "owner", { method: "PUT", path: "/script-lock", body })).status).toBe(400);
    }
    expect((await direct(h, "owner", { method: "POST", path: "/script-lock", body: { locked: true } })).status).toBe(404);
    const crossSite = await fetch(`${h.origin}/authoring/projects/${h.projectId}/script-lock`, { method: "PUT",
      headers: { cookie: h.cookies.owner!, "content-type": "application/json" }, body: json({ locked: true }) });
    expect(crossSite.status).toBe(403);
    expect((await h.db.query("SELECT * FROM vera_script_locks")).rows).toEqual([]);
  } finally { await h.stop(); }
}, 90_000);

it("refuses every kind of live message that changes the script, and saves what was typed before the lock", async () => {
  const h = await accountFixture(false, 60_000);
  const clients: CollaborationClient[] = [];
  const sockets: Awaited<ReturnType<typeof connectCollaborationSocket>>[] = [];
  const join = async (who: string) => {
    const client = new CollaborationClient();
    clients.push(client);
    sockets.push(await connectCollaborationSocket(client, `${h.origin.replace("http", "ws")}/v1/projects/${h.projectId}/collaboration`,
      { authorization: h.bearers[who]! }));
    await client.whenSynced();
    return client;
  };
  type Root = { document: ScriptDocumentV2; ideas: { items: unknown[] } };
  const change = (client: CollaborationClient, edit: (root: Root) => void) => { client.change((root) => { edit(root as unknown as Root); }); };
  const text = (root: Root, words: string) => {
    root.document.activeDraft.blocks.find((block) => block.type === "narration")!.text += words;
  };
  const saved = async () => json((await h.documents.getDocument(h.projectId, h.actors.owner!)).document);
  try {
    const owner = await join("owner"), typing = await join("editor");
    change(typing, (root) => { text(root, " Typed just before."); });
    expect((await lock(h, "owner", true)).status).toBe(200);
    expect(await saved()).toContain("Typed just before.");
    const before = await scriptTables(h);

    const edits: [string, (root: Root) => void][] = [
      ["words", (root) => { text(root, " REFUSED"); }],
      ["a deleted row", (root) => { root.document.activeDraft.blocks.splice(0, 1); }],
      ["the title", (root) => { root.document.title = "REFUSED"; }],
      ["the Stash", (root) => { root.document.extras = [{ REFUSED: true }] as unknown as ScriptDocumentV2["extras"]; }],
      ["Ideas", (root) => { root.ideas.items = [{ id: randomUUID(), parentId: null, orderKey: "a", text: "REFUSED", state: "open",
        linkedDraftBlockIds: [], collapsed: false, version: 1 }]; }],
    ];
    for (const [name, edit] of edits) {
      const editor = await join("editor");
      change(editor, edit);
      await expect.poll(() => editor.retainedRestoreDrafts.map(({ reason }) => reason), { message: name, timeout: 10_000 }).toEqual(["script_locked"]);
    }
    expect(await scriptTables(h)).toEqual(before);
    change(owner, (root) => { text(root, " By the Producer."); });
    await owner.whenSynced();
    expect(json(owner.read())).not.toContain("REFUSED");
    expect((await lock(h, "owner", false)).status).toBe(200);
    expect(await saved()).toContain("Typed just before. By the Producer.");
    expect(await saved()).not.toContain("REFUSED");
  } finally {
    for (const socket of sockets) { socket.close(); await socket.closed; }
    for (const client of clients) client.destroy();
    await h.stop();
  }
}, 90_000);
