import { randomUUID } from "node:crypto";
import { applyRowEditV2, applyVisualSequenceEditV2, validateScriptDocumentV2, type RowEditCommandV2,
  type VisualSequenceEditCommandV2 } from "@vera/contracts/authoring-v2";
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

/** A saved script with two words, each under its own picture, and the edits main gained since the lock
 * was built (#1965 take choices, DF-51 Swap ranges) as commands and as the scripts they make. */
async function laterEdits(h: Fixture) {
  const document = structuredClone(h.document);
  const row = document.activeDraft.blocks[0]!;
  if (row.type !== "narration") throw new Error("missing narration");
  const slots = row.primaryVisualSequence!.slots, first = slots[0]!;
  if (first.kind !== "content" || first.payload.kind !== "visual") throw new Error("missing visual");
  const one = row.tokens[0]!, two = { ...one, id: randomUUID(), startOffset: 6, endOffset: 11 };
  row.text = "hello hello";
  row.tokens.push(two);
  const second = { ...first, id: randomUUID(), relation: { kind: "sequential" as const },
    boundaryBefore: { kind: "spoken_word" as const, anchor: { blockId: row.id, tokenId: two.id, quotedWord: two.value,
      affinity: "before" as const, anchorVersion: 1 } }, payload: { ...first.payload, payloadId: randomUUID() } };
  slots.push(second);
  expect(validateScriptDocumentV2(document).valid).toBe(true);
  await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document });
  const readingId = randomUUID(), takeId = randomUUID();
  const choose: RowEditCommandV2 = { kind: "edit_presenter_choices", changes: [
    { kind: "use_reading", rowId: row.id, id: randomUUID(), words: { startTokenId: one.id, endTokenId: one.id },
      readingId, from: 0, to: 0, chosenBy: "editor" },
    { kind: "set_shortlist", rowId: row.id, takeId, shortlisted: true }] };
  const swap: VisualSequenceEditCommandV2 = { kind: "swap_ranges", blockId: row.id, firstSlotId: first.id, secondSlotId: second.id };
  const chosen = applyRowEditV2(document, document.rowEditRevision ?? 0, choose);
  const swapped = applyVisualSequenceEditV2(document, row.primaryVisualSequence!.version, swap);
  expect([chosen.ok, swapped.ok]).toEqual([true, true]);
  return { document, readingId, takeId,
    commands: [
      { name: "take choices", body: { document, command: choose, expectedRowEditRevision: document.rowEditRevision ?? 0 }, made: chosen.document },
      { name: "Swap ranges", body: { document, command: swap, expectedSequenceVersion: row.primaryVisualSequence!.version }, made: swapped.document },
    ] };
}

it("refuses take choices and Swap ranges, as a command and as a save, and accepts the same ones unlocked", async () => {
  const h = await accountFixture();
  try {
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const { commands } = await laterEdits(h);
    const browser = { "content-type": "application/json", "x-vera-write-session": lease };
    let revision = 1;
    const send = async ({ body, made }: (typeof commands)[number], who = "editor") => {
      const save = { expectedRevision: revision, document: made };
      const command = await h.request("/authoring/command", who, { method: "POST", headers: browser, body: json(body) });
      const page = await h.request(`/authoring/projects/${h.projectId}/document`, who,
        { method: "PUT", headers: browser, body: json({ ...save, clientMutationId: randomUUID() }) });
      const api = await direct(h, who, { method: "PUT", path: "/document", body: { ...save, clientMutationId: randomUUID() } });
      return await Promise.all([command, page, api].map(async (response) => [response.status, await response.json()] as const));
    };
    expect((await lock(h, "owner", true)).status).toBe(200);
    const before = await scriptTables(h);
    for (const command of commands) {
      expect(await send(command), command.name).toEqual(Array(3).fill([403, { error: "script_locked" }]));
    }
    expect(await scriptTables(h)).toEqual(before);
    expect((await lock(h, "owner", false)).status).toBe(200);
    for (const { name, body, made } of commands) {
      const answer = await h.request("/authoring/command", "editor", { method: "POST", headers: browser, body: json(body) });
      expect(await answer.json(), name).toMatchObject({ ok: true });
      const saved = await direct(h, "editor", { method: "PUT", path: "/document",
        body: { expectedRevision: revision, clientMutationId: randomUUID(), document: made } });
      expect(saved.status, name).toBe(200);
      revision += 1;
    }
  } finally { await h.stop(); }
}, 90_000);

it("lets an Editor add a dictionary word while the script is locked, and takes none from a Viewer", async () => {
  const h = await accountFixture();
  try {
    expect((await lock(h, "owner", true)).status).toBe(200);
    const before = await scriptTables(h);
    const add = (who: string, word: string) => h.request(`/authoring/projects/${h.projectId}/dictionary/words`, who,
      { method: "POST", headers: { "content-type": "application/json" }, body: json({ word }) });
    expect((await add("editor", "Zanzibar")).status).toBe(200);
    expect((await add("viewer", "Nope")).status).toBe(403);
    expect((await h.documents.getDictionary(h.projectId, h.actors.viewer!)).words).toEqual(["Zanzibar"]);
    expect(await scriptTables(h)).toEqual(before);
  } finally { await h.stop(); }
}, 90_000);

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
      "/research-stash-audio-prepare", "/research-audio-prepare", `/projects/${h.projectId}/sorting-trial`,
      ...["operations", "acquire", "job", "preview", "compare", "saved-page"].map(kind => `/projects/${h.projectId}/document/page-authoring/${kind}`),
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

// These need verified outside evidence to succeed, so each is asked where it would store its edit. Unlocked,
// the same call gets past the lock and is refused for its missing evidence instead.
it("refuses the edits that carry outside evidence in the transaction that would store them", async () => {
  const h = await accountFixture();
  try {
    const { documents, projectId } = h, editor = h.actors.editor!, id = randomUUID;
    const digest = "sha256:" + "a".repeat(64), at = () => ({ expectedRevision: 0, expectedDigest: digest, clientMutationId: id() });
    const clip = { researchProjectId: id(), clipId: id(), clipVersion: 2 };
    const none = {} as never;
    const edits: Record<string, () => Promise<unknown>> = {
      "secondary timing": () => documents.applySecondaryTimingOperation(projectId, editor, { ...at(), operation: {} } as never, none),
      "a repeated secondary timing": () => documents.getSecondaryTimingReplay(projectId, editor, { ...at(), operation: {} } as never),
      "Update from Research": () => documents.applyResearchChoice(projectId, editor, { choice: "update", occurrenceId: id(),
        researchProjectId: clip.researchProjectId, clipId: clip.clipId, expectedClipVersion: 1, expectedLatestVersion: 2, ...at() }, clip as never),
      "Keep the Research version": () => documents.applyResearchChoice(projectId, editor, { choice: "keep", occurrenceId: id(),
        researchProjectId: clip.researchProjectId, clipId: clip.clipId, expectedClipVersion: 1, expectedLatestVersion: 2, expectedRevision: 0 }, clip as never),
      "relinking a moved file": () => documents.relinkLocalFile(projectId, editor, { ...at(),
        edit: { kind: "relink", relink: { mediaReferenceId: id() } } } as never),
      "a web page": () => documents.applyPageOperation(projectId, editor, at() as never, none),
      "replaced footage": () => documents.saveFootageReplacement(projectId, editor, at() as never),
      "a YouTube page": () => documents.saveYouTubePresentation(projectId, editor, { ...at(), expectedRowEditRevision: 0,
        command: { kind: "edit_youtube_presentation", rowId: id(), payloadId: id(), expectedRowVersion: 1, expectedSequenceVersion: null,
          expectedSlotVersion: null, edit: { kind: "set_enabled", enabled: true } } }),
    };
    const outcome = (edit: () => Promise<unknown>) => edit().then(() => "accepted", (error: { code?: string }) => error.code ?? "other");
    expect((await lock(h, "owner", true)).status).toBe(200);
    const before = await scriptTables(h);
    for (const [name, edit] of Object.entries(edits)) expect(await outcome(edit), name).toBe("script_locked");
    expect(await scriptTables(h)).toEqual(before);
    expect((await lock(h, "owner", false)).status).toBe(200);
    for (const [name, edit] of Object.entries(edits)) expect(await outcome(edit), name).not.toBe("script_locked");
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
    // #1351: deleting your own comment is commenting too. A Viewer has no write session and still may.
    for (const who of ["editor", "viewer"]) {
      const threadId = randomUUID(), messageId = randomUUID();
      await comment(who, { kind: "create", threadId, messageId, body: "Take this back", mentionActorIds: [], anchor, anchorCapture });
      await comment(who, { kind: "delete", threadId, messageId });
    }
    expect(await (await direct(h, "viewer", { method: "GET", path: "/comments" })).text()).not.toContain("Take this back");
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
      ["a take choice", (root) => {
        const { document } = root, row = document.activeDraft.blocks.find((block) => block.type === "narration")!;
        const chosen = applyRowEditV2(document, document.rowEditRevision ?? 0, { kind: "edit_presenter_choices",
          changes: [{ kind: "set_shortlist", rowId: row.id, takeId: randomUUID(), shortlisted: true }] });
        expect(chosen.ok).toBe(true);
        root.document = chosen.document;
      }],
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
    expect(await saved()).not.toContain("presenterShortlist");
  } finally {
    for (const socket of sockets) { socket.close(); await socket.closed; }
    for (const client of clients) client.destroy();
    await h.stop();
  }
}, 90_000);
