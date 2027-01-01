import { randomUUID } from "node:crypto";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { CollaborationClient, connectCollaborationSocket } from "@vera/project-collaboration";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { browserCommands, projectWrites, type Write } from "./project-writes.js";
import { boundPrimaryFixture } from "../../contracts/test/issue-367-fixture.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;

const readOnly = ["researcher", "viewer"] as const;
const text = (value: unknown) => JSON.stringify(value);

it("#2296 persists shot replacement evidence when the same revision edits narration", async () => {
  const { doc, row, slot } = boundPrimaryFixture();
  if (slot.payload.kind !== "visual") throw new Error("Missing pinned clip");
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false,
    undefined, undefined, undefined, doc);
  try {
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const anchor = { kind: "card", blockId: row.id, cardId: slot.id };
    const path = `/authoring/projects/${h.projectId}/comments`;
    const commented = await h.request(path + "/operations", "editor", { method: "POST",
      headers: { "content-type": "application/json" }, body: text({
        expectedCommentRevision: 0, clientMutationId: randomUUID(),
        operation: { kind: "create", threadId: randomUUID(), messageId: randomUUID(), body: "Discuss this shot",
          mentionActorIds: [], anchor, anchorCapture: { projectId: h.projectId, documentRevision: before.revision, anchor } },
      }) });
    expect(commented.status, await commented.text()).toBe(200);
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const command = { kind: "replace_research_clip", blockId: row.id, slotId: slot.id,
      payloadId: slot.payload.payloadId, visualType: "need_to_find", newSlotId: randomUUID(), newPayloadId: randomUUID() };
    const answer = await h.request("/authoring/command", "editor", { method: "POST",
      headers: { "content-type": "application/json", "x-vera-write-session": lease },
      body: text({ document: before.document, expectedSequenceVersion: row.primaryVisualSequence!.version, command }) });
    const replacement = await answer.json() as { ok: boolean; document: ScriptDocumentV2 };
    expect(replacement.ok).toBe(true);
    const textEdit = { kind: "edit_narration_text", rowId: row.id,
      startOffset: row.text.length, endOffset: row.text.length, insertedText: " today", editId: randomUUID() } as const;
    const combined = applyRowEditV2(replacement.document, replacement.document.rowEditRevision ?? 0, textEdit);
    expect(combined.ok).toBe(true);
    const save = (document: ScriptDocumentV2, expectedRevision: number, shotReplacement?: unknown) =>
      fetch(`${h.origin}/v1/projects/${h.projectId}/document`, { method: "PUT",
        headers: { "content-type": "application/json", authorization: h.bearers.editor! },
        body: text({ document, expectedRevision, shotReplacement, clientMutationId: randomUUID(), writeSessionId: lease }),
      });
    const forged = await save(combined.document, before.revision, { ...command, payloadId: randomUUID() });
    expect(forged.status).toBe(400);
    expect(await forged.json()).toMatchObject({ error: "invalid_request" });
    const saved = await save(combined.document, before.revision, command);
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(await saved.json()).toMatchObject({ revision: before.revision + 1 });
    const comments = async (): Promise<unknown> => (await h.request(path, "editor")).json();
    expect(await comments()).toMatchObject({ threads: [{ attachment: { status: "stale", replacedShotPayloadId: slot.payload.payloadId } }] });
    const restored = applyRowEditV2(before.document, before.document.rowEditRevision ?? 0, textEdit);
    expect(restored.ok).toBe(true);
    const undone = await save(restored.document, before.revision + 1);
    expect(undone.status, await undone.clone().text()).toBe(200);
    expect(await undone.json()).toMatchObject({ revision: before.revision + 2 });
    expect(await comments()).toMatchObject({ threads: [{ attachment: { status: "attached", anchor: { cardId: slot.id } } }] });
    expect((await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks[0])
      .toMatchObject({ text: row.text + " today", primaryVisualSequence: { slots: [slot] } });
  } finally { await h.stop(); }
}, 90_000);

it("#2296 refuses Viewer, excluded row, unsupported type, stale revision, and forged Research replacement IDs", async () => {
  const { doc, row, slot } = boundPrimaryFixture();
  if (slot.payload.kind !== "visual") throw new Error("Missing pinned clip");
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false,
    undefined, undefined, undefined, doc);
  try {
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const read = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const before = await read();
    const command = { kind: "replace_research_clip", blockId: row.id, slotId: slot.id,
      payloadId: slot.payload.payloadId, visualType: "need_to_find", newSlotId: randomUUID(), newPayloadId: randomUUID() };
    const version = row.primaryVisualSequence!.version;
    const post = (edit: unknown, who = "editor", document = before.document, expectedSequenceVersion = version) =>
      h.request("/authoring/command", who, { method: "POST",
        headers: { "content-type": "application/json", "x-vera-write-session": lease },
        body: text({ document, expectedSequenceVersion, command: edit }),
      });
    expect((await post(command, "viewer")).status).toBe(403);
    for (const visualType of ["footage", "still_image", "graphic"]) {
      expect((await post({ ...command, visualType })).status).toBe(400);
    }
    const excluded = structuredClone(before.document);
    const locked = excluded.activeDraft.blocks[0];
    if (locked?.type !== "narration") throw new Error("Missing narration");
    locked.state = "excluded";
    const waiting = row.unattachedVisuals![0]!;
    const refused = [
      [await post(command, "editor", excluded), "RESEARCH_CLIP_REPLACEMENT_UNAVAILABLE"],
      [await post(command, "editor", before.document, version - 1), "SEQUENCE_VERSION_STALE"],
      [await post({ ...command, slotId: randomUUID() }), "RESEARCH_CLIP_REPLACEMENT_UNAVAILABLE"],
      [await post({ ...command, payloadId: randomUUID() }), "RESEARCH_CLIP_REPLACEMENT_UNAVAILABLE"],
      [await post({ ...command, slotId: waiting.slotId, payloadId: waiting.payload.payloadId }), "RESEARCH_CLIP_REPLACEMENT_UNAVAILABLE"],
      [await post({ ...command, newSlotId: slot.id }), "RESEARCH_CLIP_REPLACEMENT_ID"],
      [await post({ ...command, newPayloadId: waiting.payload.payloadId }), "RESEARCH_CLIP_REPLACEMENT_ID"],
    ] as const;
    for (const [response, code] of refused) {
      expect(await response.json()).toMatchObject({ ok: false, diagnostics: [{ code }] });
    }
    const candidate = (await (await post(command)).json()) as { ok: boolean; document: ScriptDocumentV2 };
    expect(candidate.ok).toBe(true);
    const put = (document: ScriptDocumentV2, expectedRevision = before.revision) =>
      h.documents.putDocument(h.projectId, h.actors.editor!, { document, expectedRevision,
        clientMutationId: randomUUID(), writeSessionId: lease });
    const inPlace = await post({ kind: "change_visual_type", blockId: row.id, slotId: slot.id, to: { type: "need_to_find" } });
    const invalid = (await inPlace.json()) as { ok: boolean; document: ScriptDocumentV2 };
    expect(invalid.ok).toBe(true);
    await expect(put(invalid.document)).rejects.toMatchObject({ code: "version_conflict" });
    expect(await read()).toEqual(before);
    expect((await put(candidate.document)).revision).toBe(before.revision + 1);
    await expect(put(before.document)).rejects.toMatchObject({ code: "version_conflict" });
    const after = await read();
    expect(after.document.activeDraft.blocks).toEqual(candidate.document.activeDraft.blocks);
    const lock = await h.request(`/authoring/projects/${h.projectId}/script-lock`, "owner", {
      method: "PUT", headers: { "content-type": "application/json" }, body: text({ locked: true }),
    });
    expect(lock.status).toBe(200);
    expect((await post(command)).status).toBe(403);
    expect(await read()).toEqual(after);
  } finally { await h.stop(); }
}, 90_000);

// Every table, not only the script: a refused write must leave nothing behind.
async function stored(h: Fixture) {
  const tables = await h.db.query<{ name: string }>("SELECT table_name AS name FROM information_schema.tables " +
    "WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name");
  const contents: Record<string, unknown[]> = {};
  for (const { name } of tables.rows) {
    contents[name] = (await h.db.query<{ row: string }>(`SELECT t::text AS row FROM "${name}" t ORDER BY 1`))
      .rows.map(({ row }) => row);
  }
  return contents;
}

it("refuses every Authoring write from a Researcher or Viewer on the server and stores nothing", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
    const attempts = await projectWrites({ ...h, owner: h.actors.owner!, outsiderId: h.actors.outsider!.principalId });
    const direct = (who: string, { method, path, body }: Write) => fetch(`${h.origin}/v1/projects/${h.projectId}${path}`, {
      method, headers: { authorization: h.bearers[who]!, "content-type": "application/json" }, body: text(body),
    });
    const browser = (who: string, { method, path, body }: Write, lease?: string) =>
      h.request(`/authoring/projects/${h.projectId}${path}`, who, {
        method, body: text(body), headers: { "content-type": "application/json", ...(lease && { "x-vera-write-session": lease }) },
      });
    // A real, open Editor lease must be worthless to anybody else.
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const before = await stored(h);
    for (const who of readOnly) {
      for (const attempt of attempts) {
        const name = `${who} ${attempt.method} ${attempt.path || "/"}`;
        expect((await direct(who, attempt)).status, name + " by API").toBe(403);
        // The browser gateway does not expose build-agent pairing at all.
        const hidden = attempt.path === "/agent-pairing-offers";
        const refused = async (value?: string) => {
          const { status } = await browser(who, attempt, value);
          expect(hidden ? [403, 404] : [403], name + " by browser").toContain(status);
        };
        await refused();
        await refused(lease);
      }
      for (const path of browserCommands) {
        for (const value of [undefined, lease]) {
          const response = await h.request("/authoring" + path, who, { method: "POST",
            headers: { "content-type": "application/json", ...(value && { "x-vera-write-session": value }) },
            body: text({ timelineProjectId: h.projectId, document: h.document }) });
          expect(response.status, `${who} ${path}`).toBe(403);
        }
      }
    }
    expect(await stored(h)).toEqual(before);

    // The same requests get past the permission check for a Producer, so the
    // refusals above are about the role and not a malformed or unknown route.
    for (const attempt of attempts) {
      const { status } = await direct("owner", attempt);
      expect([400, 401, 403, 404, 503], `owner ${attempt.method} ${attempt.path}`).not.toContain(status);
    }
  } finally { await h.stop(); }
}, 90_000);

it("#2226 placement rename is denied to Viewer and Researcher with a valid command", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
    const row = h.document.activeDraft.blocks[0];
    if (row?.type !== "narration") throw new Error("missing narration");
    const slot = row.primaryVisualSequence?.slots[0];
    if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("missing visual");
    const body = { document: h.document, expectedRowEditRevision: h.document.rowEditRevision ?? 0,
      command: { kind: "rename_visual_placement", rowId: row.id, payloadId: slot.payload.payloadId, name: "Placement only" } };
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const post = (who: string, writeSessionId?: string) => h.request("/authoring/command", who, {
      method: "POST", headers: { "content-type": "application/json",
        ...(writeSessionId ? { "x-vera-write-session": writeSessionId } : {}) }, body: text(body),
    });
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    for (const who of readOnly) {
      const denied = await post(who, lease);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
    }
    const unleased = await post("editor");
    expect(unleased.status).toBe(403);
    expect(await unleased.json()).toMatchObject({ error: "write_session_required" });
    const editor = await post("editor", lease);
    expect(editor.status).toBe(200);
    expect(await editor.json()).toMatchObject({ ok: true, document: { activeDraft: { blocks: [
      { primaryVisualSequence: { slots: [{ payload: { displayName: "Placement only" } }] } },
    ] } } });
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  } finally { await h.stop(); }
}, 90_000);

it("#2226 card Stash and camera commands require an Editor's current write session", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
    const document = structuredClone(h.document);
    const row = document.activeDraft.blocks[0];
    if (row?.type !== "narration") throw new Error("missing narration");
    const slot = row.primaryVisualSequence?.slots[0];
    if (slot?.kind !== "content" || slot.payload.kind !== "visual" || slot.payload.pictureKind !== "clip") throw new Error("missing clip");
    slot.payload.selectedSourceRange = { startFrame: 0, durationFrames: 1 };
    slot.payload.sourceUsage = { ...slot.payload.sourceUsage, sourceInFrame: 0 };
    const revision = document.rowEditRevision ?? 0;
    const stash = { kind: "stash_visual" as const, rowId: row.id, slotId: slot.id, bundleId: randomUUID(),
      stashRowId: randomUUID(), sectionId: null, parentRowId: null, afterRowId: null };
    const stashed = applyRowEditV2(document, revision, stash);
    expect(stashed.ok, JSON.stringify(stashed.diagnostics)).toBe(true);
    if (!stashed.ok) throw new Error("invalid fixture");
    const stillDocument = structuredClone(document), stillRow = stillDocument.activeDraft.blocks[0];
    const stillSlot = stillRow?.type === "narration" ? stillRow.primaryVisualSequence?.slots[0] : undefined;
    if (stillSlot?.kind !== "content") throw new Error("missing still slot");
    stillSlot.payload = { kind: "visual", payloadId: slot.payload.payloadId, pictureKind: "image", audioPolicy: "mute",
      source: { kind: "media_reference", mediaReferenceId: randomUUID() }, sourceUsage: null,
      researchStill: { researchProjectId: randomUUID(), itemId: randomUUID(), itemVersion: 1, sourceId: randomUUID(), title: "Synthetic still",
        provenance: { kind: "url", sourceUrl: "https://offline.example.invalid/still.webp", inputSha256: "a".repeat(64) },
        original: { versionId: "original-v1", sha256: "a".repeat(64), byteCount: 34, mimeType: "image/webp", width: 1, height: 1 } } };
    const stashedStill = applyRowEditV2(stillDocument, revision, stash);
    expect(stashedStill.ok, JSON.stringify(stashedStill.diagnostics)).toBe(true);
    const target = stashed.document.activeDraft.blocks[0];
    if (target?.type !== "narration") throw new Error("missing target");
    const camera = target.primaryVisualSequence?.slots.find(s => s.kind === "content" && s.payload.kind === "on_camera");
    if (!camera) throw new Error("missing camera");
    const longDocument = structuredClone(document), longRow = longDocument.activeDraft.blocks[0];
    if (longRow?.type !== "narration") throw new Error("missing long row");
    longRow.text = "one two three";
    longRow.tokens = [{ id: randomUUID(), value: "one", startOffset: 0, endOffset: 3 },
      { id: randomUUID(), value: "two", startOffset: 4, endOffset: 7 }, { id: randomUUID(), value: "three", startOffset: 8, endOffset: 13 }];
    const middle = longRow.tokens[1]!;
    const bodies = [
      { document, expectedRowEditRevision: revision, command: stash },
      { document, command: stash },
      { document: stashed.document, expectedRowEditRevision: revision + 1, command: { kind: "insert_stash_visual",
        stashRowId: stash.stashRowId, destinationRowId: row.id, destinationSlotId: randomUUID() } },
      { document: stashed.document, expectedSequenceVersion: target.primaryVisualSequence!.version,
        command: { kind: "set_on_camera_framing", blockId: row.id, slotId: camera.id, framing: "tight" } },
      // #2330: On Camera on words in the middle of the visual.
      { document: longDocument, expectedSequenceVersion: row.primaryVisualSequence!.version, command: { kind: "add_visual_on_selection",
        blockId: row.id, slotId: randomUUID(), payloadId: randomUUID(), startTokenId: middle.id, endTokenId: middle.id, visualType: "on_camera" } },
      // #2343: the same two moves for a Research still.
      { document: stillDocument, expectedRowEditRevision: revision, command: stash },
      { document: stashedStill.document, expectedRowEditRevision: revision + 1, command: { kind: "insert_stash_visual",
        stashRowId: stash.stashRowId, destinationRowId: row.id, destinationSlotId: randomUUID() } },
    ];
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    for (const body of bodies) {
      const post = (who: string, writeSessionId?: string) => h.request("/authoring/command", who, {
        method: "POST", headers: { "content-type": "application/json",
          ...(writeSessionId ? { "x-vera-write-session": writeSessionId } : {}) }, body: text(body),
      });
      for (const who of readOnly) {
        const denied = await post(who, lease);
        expect(denied.status).toBe(403);
        expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
      }
      const unleased = await post("editor");
      expect(unleased.status).toBe(403);
      expect(await unleased.json()).toMatchObject({ error: "write_session_required" });
      const allowed = await post("editor", lease);
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toMatchObject({ ok: true });
    }
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  } finally { await h.stop(); }
}, 90_000);

it("refuses live script changes from a Researcher or Viewer and never sends them to an Editor", async () => {
  const h = await accountFixture();
  const clients: CollaborationClient[] = [];
  const sockets: Awaited<ReturnType<typeof connectCollaborationSocket>>[] = [];
  const join = async (who: string) => {
    const client = new CollaborationClient();
    clients.push(client);
    sockets.push(await connectCollaborationSocket(client,
      `${h.origin.replace("http", "ws")}/v1/projects/${h.projectId}/collaboration`,
      { authorization: h.bearers[who]! }));
    await client.whenSynced();
    return client;
  };
  const append = (client: CollaborationClient, words: string) => client.change((root) => {
    const { document } = root as unknown as { document: ScriptDocumentV2 };
    document.activeDraft.blocks.find((block) => block.type === "narration")!.text += words;
  });
  try {
    await h.addResearcher();
    const editor = await join("editor");
    for (const who of readOnly) {
      const client = await join(who);
      expect(client.canEdit).toBe(false);
      append(client, ` Refused ${who} change.`);
      await expect.poll(() => client.failure).toBe("action_not_allowed");
    }
    // The Editor's own change arriving proves the connection was live throughout.
    append(editor, " Accepted editor change.");
    await expect.poll(async () => text(await h.documents.getDocument(h.projectId, h.actors.owner!)), { timeout: 20_000 })
      .toContain("Accepted editor change.");
    expect(text(editor.read())).not.toContain("Refused");
    expect(text(await h.documents.getDocument(h.projectId, h.actors.owner!))).not.toContain("Refused");
  } finally {
    for (const socket of sockets) { socket.close(); await socket.closed; }
    for (const client of clients) client.destroy();
    await h.stop();
  }
}, 90_000);

it("#2226 Add visual commands require an Editor's current write session", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
    const document = structuredClone(h.document);
    const row = document.activeDraft.blocks[0];
    if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("missing narration");
    const token = row.tokens.find(token => token.spoken !== false);
    if (!token) throw new Error("missing spoken word");
    const common = { blockId: row.id, slotId: randomUUID(), payloadId: randomUUID() };
    const commands = [
      { kind: "add_waiting_visual", ...common, visualType: "web_capture" },
      { kind: "add_visual_on_selection", ...common, visualType: "visual_undefined", startTokenId: token.id, endTokenId: token.id },
    ];
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    for (const command of commands) {
      const body = { document, expectedSequenceVersion: row.primaryVisualSequence.version, command };
      const post = (who: string, writeSessionId?: string) => h.request("/authoring/command", who, {
        method: "POST", headers: { "content-type": "application/json",
          ...(writeSessionId ? { "x-vera-write-session": writeSessionId } : {}) }, body: text(body),
      });
      for (const who of readOnly) {
        const denied = await post(who, lease);
        expect(denied.status).toBe(403);
        expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
      }
      const unleased = await post("editor");
      expect(unleased.status).toBe(403);
      const allowed = await post("editor", lease);
      expect(allowed.status, await allowed.clone().text()).toBe(200);
      expect(await allowed.json()).toMatchObject({ ok: true });
    }
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  } finally { await h.stop(); }
}, 90_000);
