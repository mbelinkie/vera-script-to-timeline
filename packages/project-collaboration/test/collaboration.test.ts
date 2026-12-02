import { randomUUID } from "node:crypto";

import type { NarrationBlockV2, ScriptDocumentV2, SupportingItemV2 } from "@vera/contracts/v2";
import { ProjectDocumentError } from "@vera/project-documents";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

import { CollaborationClient } from "../src/client.js";
import { CLOSE_ACCESS_REMOVED } from "../src/hub.js";
import { encodeMessage } from "../src/protocol.js";
import { sameJson, type JsonObject } from "../src/tree.js";
import { editRow, harness, link, rowText, server, settle } from "./helpers.js";

const clients: CollaborationClient[] = [];
function client(): CollaborationClient {
  const created = new CollaborationClient({ undoCaptureMs: 0 });
  clients.push(created);
  return created;
}
afterEach(() => { for (const item of clients.splice(0)) item.destroy(); });

const LIVE = ["liveHeadSequence", "liveStateVector", "liveContentHash"];
function content(document: unknown): JsonObject {
  const copy = { ...(document as JsonObject) };
  for (const key of LIVE) delete copy[key];
  return copy;
}
const documentOf = (item: CollaborationClient) => (item.read() as unknown as { document: ScriptDocumentV2 }).document;

describe("live collaboration", () => {
  it("#871 releases only the disconnected write lease after the database recovers", async () => {
    const h = await harness();
    const transport = { send: () => undefined, close: () => undefined };
    try {
      const disconnected = await h.hub.connect(h.projectId, h.editor, transport);
      const live = await h.hub.connect(h.projectId, h.editor, transport);
      const disconnectedId = disconnected.writeSessionId;
      const liveId = live.writeSessionId;
      expect(disconnectedId).toBeDefined();
      expect(liveId).toBeDefined();
      expect(liveId).not.toBe(disconnectedId);
      const leaseIds = async () => (await h.db.query<{ id: string }>(
        "SELECT id FROM vera_project_write_sessions WHERE project_id=$1", [h.projectId],
      )).rows.map(({ id }) => id);
      expect(await leaseIds()).toEqual(expect.arrayContaining([disconnectedId, liveId]));
      const pool = vi.spyOn(h.pool, "connect").mockRejectedValue(new Error("database unavailable"));
      const release = vi.spyOn(h.collaboration, "closeWriteSession");
      try {
        disconnected.disconnected();
        disconnected.disconnected();
        await expect(release.mock.results[0]!.value).rejects.toThrow();
        expect(await leaseIds()).toContain(disconnectedId);
      } finally { pool.mockRestore(); }
      await vi.waitFor(async () => {
        expect(await leaseIds()).toEqual([liveId]);
        expect(h.hub["pendingLeaseReleases"].size).toBe(0);
        expect(h.hub["closingWork"].size).toBe(0);
      }, { timeout: 4_000 });
      expect(live.open).toBe(true);
      await expect(h.auth.authorizeRequest(h.projectId, h.editor, "edit_document", liveId)).resolves.toBeDefined();
      expect(release.mock.calls.every(([, id]) => id === disconnectedId)).toBe(true);
    } finally { await h.hub.close(); }
  });

  it("#871 retries pending releases during shutdown without waiting for backoff", async () => {
    const h = await harness();
    const connection = await h.hub.connect(h.projectId, h.owner, { send: () => undefined, close: () => undefined });
    const id = connection.writeSessionId;
    expect(id).toBeDefined();
    const release = vi.spyOn(h.collaboration, "closeWriteSession");
    const pool = vi.spyOn(h.pool, "connect").mockRejectedValue(new Error("database unavailable"));
    try {
      connection.disconnected();
      await expect(release.mock.results[0]!.value).rejects.toThrow();
    } finally { pool.mockRestore(); }
    await h.hub.close();
    expect(release).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenLastCalledWith(h.projectId, id);
    expect((await h.db.query("SELECT id FROM vera_project_write_sessions WHERE id=$1", [id])).rows).toEqual([]);
    expect(h.hub["pendingLeaseReleases"].size).toBe(0);
    expect(h.hub["closingWork"].size).toBe(0);
  });

  it("#871 drops exhausted retry tracking after the bounded retry window", async () => {
    const h = await harness();
    const transport = { send: () => undefined, close: () => undefined };
    const connection = await h.hub.connect(h.projectId, h.owner, transport);
    const live = await h.hub.connect(h.projectId, h.editor, transport);
    const id = connection.writeSessionId!;
    const release = vi.spyOn(h.collaboration, "closeWriteSession").mockRejectedValue(new Error("database unavailable"));
    try {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      connection.disconnected();
      await vi.advanceTimersByTimeAsync(249);
      expect(release).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(release).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(15_500);
      expect(release).toHaveBeenCalledTimes(7);
      expect(h.hub["pendingLeaseReleases"].size).toBe(0);
      expect(h.hub["closingWork"].size).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(release).toHaveBeenCalledTimes(7);
      expect(release.mock.calls.every(([, leaseId]) => leaseId === id)).toBe(true);
      expect(live.open).toBe(true);
    } finally {
      vi.useRealTimers();
      release.mockRestore();
      await h.hub.close();
      await h.auth.closeWriteSession(id);
    }
  });

  it("merges two people typing in the same paragraph at once and saves the result", async () => {
    const h = await harness(["hello world"]);
    const [row] = h.rowIds as [string];
    const a = client();
    const b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    expect([a.state, b.state]).toEqual(["synced", "synced"]);

    // Both type before either has seen the other's change.
    editRow(a, row, (text) => text.replace("hello", "hello there"));
    editRow(b, row, (text) => text + " and goodbye");
    expect(a.state).toBe("local changes");
    await settle(la, lb);

    expect(rowText(a, row)).toBe("hello there world and goodbye");
    expect(sameJson(a.read(), b.read())).toBe(true);
    expect([a.state, b.state]).toEqual(["synced", "synced"]);
    expect(a.status?.materialization).toBe("current");
    expect(a.status?.buildable).toBe(true);

    // The saved script is the merged text, as an ordinary new revision.
    const saved = await h.documents.getDocument(h.projectId, h.viewer);
    expect(saved.revision).toBe(a.status?.documentRevision);
    expect(saved.digest).toBe(a.status?.documentDigest);
    expect(sameJson(content(saved.document), content(documentOf(a)))).toBe(true);
    expect(saved.document.liveHeadSequence).toBe(a.status?.liveSequence);

    // Each change is attributed to the signed-in person who made it.
    const runs = await h.collaboration.authorship(h.projectId, h.owner, row);
    expect(runs.map((run) => run.text).join("")).toBe("hello there world and goodbye");
    expect(runs.find((run) => run.text.includes("there"))?.actorId).toBe(h.owner.principalId);
    expect(runs.find((run) => run.text.includes("goodbye"))?.actorId).toBe(h.editor.principalId);
  });

  it("waits for the remote status even when a deletion leaves the state vector unchanged", async () => {
    const h = await harness(["hello world"], { materializeDelayMs: 60_000 });
    const rowId = h.rowIds[0]!;
    const writer = client();
    const reader = client();
    const writerLink = await link(h.hub, h.projectId, h.owner, writer);
    const readerLink = await link(h.hub, h.projectId, h.viewer, reader);
    await settle(writerLink, readerLink);
    expect(reader.hasAcknowledgedDocument).toBe(true);
    const originalVector = reader.status?.stateVector;
    const observed: boolean[] = [];
    const unsubscribe = reader.onChange(() => {
      if (rowText(reader, rowId) === "hello") observed.push(reader.hasAcknowledgedDocument);
    });
    try {
      editRow(writer, rowId, () => "hello");
      await settle(writerLink, readerLink);
      expect(reader.status?.stateVector).toBe(originalVector);
      expect(observed[0]).toBe(false);
      expect(observed.at(-1)).toBe(true);
    } finally { unsubscribe(); await h.hub.close(); }
  });

  it("bounds a busy connection's receive queue while another editor keeps saving", async () => {
    const h = await harness();
    const row = h.rowIds[0]!;
    const owner = client();
    const editor = client();
    try {
      const ownerLink = await link(h.hub, h.projectId, h.owner, owner);
      const editorLink = await link(h.hub, h.projectId, h.editor, editor);
      await settle(ownerLink, editorLink);
      const state = await h.collaboration.encodeState(h.projectId);
      let release!: () => void;
      const pending = new Promise<Uint8Array>((resolve) => { release = () => { resolve(state); }; });
      const encode = vi.spyOn(h.collaboration, "encodeState").mockReturnValueOnce(pending);
      const request = encodeMessage({ type: "stateVector", stateVector: Uint8Array.of(0) });
      try {
        editorLink.connection.receive(request);
        for (let i = 0; i < 64; i += 1) editorLink.connection.receive(request);
        expect(editorLink.connection.open).toBe(true);
        editorLink.connection.receive(request);
        await Promise.resolve();
        expect(editorLink.closedWith).toBe(1013);
        expect(editor.state).toBe("offline");
        expect(owner.roster.map(({ actorId }) => actorId)).toEqual([h.owner.principalId]);

        editRow(owner, row, (value) => value + " from the active editor");
        await settle(ownerLink);
        expect(owner.state).toBe("synced");
        const saved = await h.documents.getDocument(h.projectId, h.viewer);
        expect((saved.document.activeDraft.blocks[1] as NarrationBlockV2).text)
          .toBe("hello world from the active editor");
        expect(encode).toHaveBeenCalledTimes(1);
      } finally {
        release();
        await editorLink.connection.settled();
        encode.mockRestore();
      }
    } finally { await h.hub.close(); }
  });

  it("merges edits made while disconnected, including deletions, when the client returns", async () => {
    const h = await harness(["one two three"]);
    const [row] = h.rowIds as [string];
    const a = client();
    const b = client();
    let la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);

    la.drop();
    expect(a.state).toBe("offline");
    editRow(a, row, (text) => text.replace("one ", "") + " four");
    expect(a.hasUnsyncedChanges).toBe(true);
    editRow(b, row, (text) => text.replace("two", "2"));
    await settle(lb);
    expect(rowText(b, row)).toBe("one 2 three");

    la = await link(h.hub, h.projectId, h.owner, a);
    await settle(la, lb);
    expect(rowText(a, row)).toBe("2 three four");
    expect(sameJson(a.read(), b.read())).toBe(true);
    expect([a.state, b.state]).toEqual(["synced", "synced"]);
    const saved = await h.documents.getDocument(h.projectId, h.owner);
    expect((saved.document.activeDraft.blocks[1] as NarrationBlockV2).text).toBe("2 three four");
  });

  it("#979 keeps token IDs when the same person undoes and redoes typed text", async () => {
    const h = await harness(["hello world"]);
    const [row] = h.rowIds as [string];
    const a = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    await settle(la);
    const tokens = () => (documentOf(a).activeDraft.blocks.find((block) => block.id === row) as NarrationBlockV2).tokens;
    const original = tokens();
    editRow(a, row, (text) => text + " Auditword.");
    await settle(la);
    const typed = tokens();
    expect(typed.map((token) => token.value)).toEqual(["hello", "world", "Auditword."]);
    expect(typed.slice(0, 2)).toEqual(original);

    a.undo();
    await settle(la);
    expect(tokens()).toEqual(original);
    a.redo();
    await settle(la);
    expect(tokens()).toEqual(typed);
    a.undo();
    a.redo();
    expect(tokens()).toEqual(typed);
  });

  it("#979 keeps the ID of a restored character that only becomes a word start in a later edit", async () => {
    const h = await harness(["a"]);
    const [row] = h.rowIds as [string];
    const a = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    await settle(la);
    const tokens = () => (documentOf(a).activeDraft.blocks.find((block) => block.id === row) as NarrationBlockV2).tokens;
    editRow(a, row, (text) => text + "b");
    editRow(a, row, (text) => text.replace("ab", "a b"));
    await settle(la);
    const split = tokens();
    expect(split.map((token) => token.value)).toEqual(["a", "b"]);
    a.undo(); a.undo();
    a.redo(); a.redo();
    await settle(la);
    expect(tokens()).toEqual(split);
  });

  it("#979 keeps token IDs unique when two editors restore the same deleted word", async () => {
    const h = await harness(["base Echo."]);
    const [row] = h.rowIds as [string];
    const a = client();
    const b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    const tokens = (c: CollaborationClient) =>
      (documentOf(c).activeDraft.blocks.find((block) => block.id === row) as NarrationBlockV2).tokens;
    const original = tokens(a);
    editRow(a, row, (text) => text.replace(" Echo.", ""));
    editRow(b, row, (text) => text.replace(" Echo.", ""));
    await settle(la, lb);
    expect(rowText(a, row)).toBe("base");
    a.undo();
    b.undo();
    await settle(la, lb);
    const ids = tokens(a).map((token) => token.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(tokens(a)).toEqual(tokens(b));
    expect(tokens(a)[0]).toEqual(original[0]);
    const saved = await h.documents.getDocument(h.projectId, h.viewer);
    expect((saved.document.activeDraft.blocks.find((block) => block.id === row) as NarrationBlockV2).tokens)
      .toEqual(tokens(a));
  });

  it("#979 keeps a large Redo well under the update limit", async () => {
    const h = await harness(["a"]);
    const [row] = h.rowIds as [string];
    const a = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    await settle(la);
    const words = " b".repeat(10_000);
    editRow(a, row, (text) => text + words);
    await settle(la);
    const typed = (documentOf(a).activeDraft.blocks.find((block) => block.id === row) as NarrationBlockV2).tokens;
    a.undo();
    await settle(la);
    const sizes: number[] = [];
    a.doc.on("update", (update: Uint8Array) => { sizes.push(update.byteLength); });
    a.redo();
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThan(100_000);
    await settle(la);
    expect((documentOf(a).activeDraft.blocks.find((block) => block.id === row) as NarrationBlockV2).tokens)
      .toEqual(typed);
  }, 60_000);

  it("undoes only the person's own change", async () => {
    const h = await harness(["hello world"]);
    const [row] = h.rowIds as [string];
    const a = client();
    const b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    editRow(a, row, (text) => "A " + text);
    await settle(la, lb);
    editRow(b, row, (text) => text + " B");
    await settle(la, lb);
    expect(rowText(a, row)).toBe("A hello world B");

    a.undo();
    await settle(la, lb);
    expect(rowText(a, row)).toBe("hello world B");
    expect(rowText(b, row)).toBe("hello world B");
    a.redo();
    b.undo();
    await settle(la, lb);
    expect(rowText(b, row)).toBe("A hello world");
    expect(sameJson(a.read(), b.read())).toBe(true);
  });

  // Yjs keeps one winner per map key. By default an Undo cannot restore a key
  // that another person changed concurrently, so whichever side won lost the
  // key outright (here the row's `version`) and the merged script became
  // unstorable until a later edit. Try both sides so the winner always undoes.
  for (const undoer of ["first", "second"] as const) {
    it(`keeps a row's fields when the ${undoer} of two concurrent offline edits is undone`, async () => {
      const h = await harness(["hello world"]);
      const [row] = h.rowIds as [string];
      const a = client();
      const b = client();
      let la = await link(h.hub, h.projectId, h.owner, a);
      let lb = await link(h.hub, h.projectId, h.editor, b);
      await settle(la, lb);
      la.drop();
      lb.drop();
      const edit = (item: CollaborationClient, version: number, suffix: string) => item.change((root) => {
        const block = (root as unknown as { document: ScriptDocumentV2 }).document.activeDraft.blocks
          .find((candidate) => candidate.id === row) as NarrationBlockV2;
        block.text += suffix;
        block.version = version;
      });
      edit(a, 5, " A");
      edit(b, 6, " B");
      la = await link(h.hub, h.projectId, h.owner, a);
      lb = await link(h.hub, h.projectId, h.editor, b);
      await settle(la, lb);
      expect(sameJson(a.read(), b.read())).toBe(true);

      (undoer === "first" ? a : b).undo();
      await settle(la, lb);
      for (const item of [a, b]) {
        const block = documentOf(item).activeDraft.blocks.find((candidate) => candidate.id === row) as NarrationBlockV2;
        expect(typeof block.version).toBe("number");
      }
      expect(sameJson(a.read(), b.read())).toBe(true);
      await vi.waitFor(async () => {
        const saved = await h.documents.getDocument(h.projectId, h.owner);
        const block = saved.document.activeDraft.blocks.find((candidate) => candidate.id === row) as NarrationBlockV2;
        expect(block.text).toBe(rowText(a, row));
      }, { timeout: 4_000 });
    });
  }

  it("lets a viewer watch but refuses a viewer's change", async () => {
    const h = await harness(["hello world"]);
    const [row] = h.rowIds as [string];
    const a = client();
    const v = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lv = await link(h.hub, h.projectId, h.viewer, v);
    await settle(la, lv);
    expect([a.canEdit, v.canEdit]).toEqual([true, false]);

    editRow(a, row, (text) => text + "!");
    await settle(la, lv);
    expect(rowText(v, row)).toBe("hello world!");
    const before = await h.documents.getDocument(h.projectId, h.owner);

    editRow(v, row, () => "vandalised");
    await settle(la, lv);
    expect(v.state).toBe("sync failed");
    expect(v.failure).toBe("action_not_allowed");
    expect(v.hasUnsyncedChanges).toBe(true);
    expect(rowText(a, row)).toBe("hello world!");
    expect(await h.documents.getDocument(h.projectId, h.owner)).toEqual(before);
  });

  it("disconnects a removed member and refuses their later changes", async () => {
    const h = await harness(["hello world"]);
    const [row] = h.rowIds as [string];
    const a = client();
    const b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    const before = await h.documents.getDocument(h.projectId, h.owner);

    await h.auth.changeMembership(h.projectId, h.owner, h.editor.principalId, null);
    // Their change races the removal: it is refused inside the storing transaction.
    editRow(b, row, (text) => text + " sneaky");
    await settle(la, lb);
    expect(b.failure).toBe("action_not_allowed");
    expect(lb.closedWith).toBe(CLOSE_ACCESS_REMOVED);
    expect(b.state).toBe("offline");
    expect(rowText(a, row)).toBe("hello world");
    expect(await h.documents.getDocument(h.projectId, h.owner)).toEqual(before);
    await expect(link(h.hub, h.projectId, h.editor, b)).rejects.toMatchObject({ code: "action_not_allowed" });

    // A member who is removed while idle is disconnected by the periodic recheck.
    const v = client();
    const lv = await link(h.hub, h.projectId, h.viewer, v);
    await settle(lv);
    await h.auth.changeMembership(h.projectId, h.owner, h.viewer.principalId, null);
    await h.hub.revalidate(h.projectId);
    expect(lv.closedWith).toBe(CLOSE_ACCESS_REMOVED);
  });

  it("keeps editing when a person's role changes mid-session", async () => {
    const h = await harness(["hello world"]);
    const [row] = h.rowIds as [string];
    const b = client();
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(lb);
    await h.auth.changeMembership(h.projectId, h.owner, h.editor.principalId, "producer");
    editRow(b, row, (text) => text + " still here");
    await settle(lb);
    expect(b.state).toBe("synced");
    await h.auth.changeMembership(h.projectId, h.owner, h.editor.principalId, "viewer");
    editRow(b, row, (text) => text + " not any more");
    await settle(lb);
    expect(b.state).toBe("sync failed");
    const saved = await h.documents.getDocument(h.projectId, h.owner);
    expect((saved.document.activeDraft.blocks[1] as NarrationBlockV2).text).toBe("hello world still here");

    // A refused edit is never counted as stored: once they may edit again, it goes up with the next change.
    await h.auth.changeMembership(h.projectId, h.owner, h.editor.principalId, "editor");
    await h.hub.revalidate(h.projectId);
    editRow(b, row, (text) => text + "!");
    await settle(lb);
    expect(b.state).toBe("synced");
    const later = await h.documents.getDocument(h.projectId, h.owner);
    expect((later.document.activeDraft.blocks[1] as NarrationBlockV2).text)
      .toBe("hello world still here not any more!");
  });

  it("reopens after a restart with the merged text and every change's author", async () => {
    const h = await harness(["hello world"]);
    const [row] = h.rowIds as [string];
    const a = client();
    const b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    editRow(a, row, (text) => "Well, " + text);
    editRow(b, row, (text) => text + " again");
    await settle(la, lb);
    await h.hub.close();

    const restarted = server(h.db);
    const c = client();
    const lc = await link(restarted.hub, h.projectId, h.viewer, c);
    await settle(lc);
    expect(rowText(c, row)).toBe("Well, hello world again");
    expect(sameJson(c.read(), a.read())).toBe(true);

    const history = await restarted.collaboration.history(h.projectId, h.owner);
    expect(history.map((entry) => entry.origin)).toEqual(["seed", "client", "client"]);
    expect(history.slice(1).map((entry) => entry.actorId).sort())
      .toEqual([h.owner.principalId, h.editor.principalId].sort());
    const runs = await restarted.collaboration.authorship(h.projectId, h.owner, row);
    expect(runs.find((run) => run.text.includes("Well"))?.actorId).toBe(h.owner.principalId);
    expect(runs.find((run) => run.text.includes("again"))?.actorId).toBe(h.editor.principalId);
    expect(runs.find((run) => run.text.includes("hello"))?.actorId).toBe(h.owner.principalId);
  });

  it("keeps a merge that fails validation, reports it as not buildable, and loses no text", async () => {
    const h = await harness(["hello world", "second row"]);
    const [row, other] = h.rowIds as [string, string];
    const a = client();
    const b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    const word = (documentOf(a).activeDraft.blocks[1] as NarrationBlockV2).tokens[1]!;

    // Each edit is valid alone. Together: a citation pinned to a word that no longer exists.
    editRow(a, row, () => "hello");
    b.change((root) => {
      const anchor = { kind: "word" as const, anchor: { blockId: row, tokenId: word.id,
        affinity: "before" as const, quotedWord: word.value, anchorVersion: 1 } };
      const citation: SupportingItemV2 = { id: randomUUID(), role: "citation", version: 1, orderKey: "a",
        content: "Source for world", placement: { kind: "point", anchor }, displayAttachment: anchor };
      (root as unknown as { document: ScriptDocumentV2 }).document.activeDraft.supportingItems.push(citation);
    });
    editRow(b, other, (text) => text + " kept");
    await settle(la, lb);

    expect(sameJson(a.read(), b.read())).toBe(true);
    expect(a.status?.buildable).toBe(false);
    expect(a.status?.diagnostics.length).toBeGreaterThan(0);
    // Nothing either person wrote was removed to make the script valid.
    expect(rowText(a, row)).toBe("hello");
    expect(rowText(a, other)).toBe("second row kept");
    expect(documentOf(a).activeDraft.supportingItems.map((item) => item.content)).toEqual(["Source for world"]);

    // Typing the word again makes a new word (a new ID), so the citation stays
    // flagged until someone re-points or removes it; removing it clears the flag.
    editRow(a, row, () => "hello world");
    await settle(la, lb);
    expect(a.status?.buildable).toBe(false);
    b.change((root) => { (root as unknown as { document: ScriptDocumentV2 }).document.activeDraft.supportingItems = []; });
    await settle(la, lb);
    expect(a.status?.buildable).toBe(true);
    const saved = await h.documents.getDocument(h.projectId, h.owner);
    expect(sameJson(content(saved.document), content(documentOf(b)))).toBe(true);
  });

  it("saves concurrent deletions that leave a valid one-picture row with no narration", async () => {
    const h = await harness(["hello world"]);
    const [row] = h.rowIds as [string];
    const a = client();
    const b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);

    editRow(a, row, () => "world");
    editRow(b, row, () => "hello ");
    await settle(la, lb);
    expect(rowText(a, row).trim()).toBe("");
    expect(a.status?.materialization).toBe("current");
    const saved = await h.documents.getDocument(h.projectId, h.owner);
    const block = saved.document.activeDraft.blocks[1] as NarrationBlockV2;
    expect(block.text).toBe("");
    expect(block.tokens).toEqual([]);
    expect(block.primaryVisualSequence?.slots).toHaveLength(1);
    expect(block.unattachedVisuals ?? []).toEqual([]);
    expect(sameJson(content(saved.document), content(documentOf(a)))).toBe(true);
  });

  it("holds the last good saved revision while a merge cannot be saved as a script at all", async () => {
    const h = await harness(["hello world"]);
    const [row] = h.rowIds as [string];
    // A wordless single-picture row is now valid (#580). Seed a valid waiting
    // visual so each deletion is individually storable, but their merged
    // wordless row cannot silently discard or store that extra picture.
    const before = await h.documents.getDocument(h.projectId, h.owner);
    const seeded = structuredClone(before.document);
    const seededRow = seeded.activeDraft.blocks[1] as NarrationBlockV2;
    const picture = seededRow.primaryVisualSequence?.slots[0];
    if (!picture || picture.kind !== "content" || picture.payload.kind !== "visual") {
      throw new Error("Expected the fixture's single base picture");
    }
    const waiting = { slotId: randomUUID(), payload: { ...picture.payload, payloadId: randomUUID() }, version: 1 };
    seededRow.unattachedVisuals = [waiting];
    await h.documents.putDocument(h.projectId, h.owner, {
      expectedRevision: before.revision, clientMutationId: randomUUID(), document: seeded,
    });
    const a = client();
    const b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    const start = await h.documents.getDocument(h.projectId, h.owner);

    editRow(a, row, () => "world");
    editRow(b, row, () => "hello ");
    await settle(la, lb);
    // Both deletions merge into a wordless row with waiting media: not storable.
    expect(rowText(a, row).trim()).toBe("");
    expect((documentOf(a).activeDraft.blocks[1] as NarrationBlockV2).unattachedVisuals).toEqual([waiting]);
    expect(a.status?.materialization).toBe("unstorable");
    expect(a.status?.buildable).toBe(false);
    expect(a.status?.diagnostics.length).toBeGreaterThan(0);
    const held = await h.documents.getDocument(h.projectId, h.owner);
    await expect(h.documents.putDocument(h.projectId, h.owner, {
      expectedRevision: held.revision, clientMutationId: randomUUID(), document: held.document,
    }, (db) => h.collaboration.assertSavedHead(db, { projectId: h.projectId, revision: held.revision,
      digest: held.digest, liveSequence: a.status!.liveSequence }))).rejects.toMatchObject({
      status: 409, metadata: { liveHead: "unstorable" },
    });
    expect(held.revision).toBeGreaterThanOrEqual(start.revision);
    expect((held.document.activeDraft.blocks[1] as NarrationBlockV2).tokens.length).toBeGreaterThan(0);
    expect((held.document.activeDraft.blocks[1] as NarrationBlockV2).unattachedVisuals).toEqual([waiting]);
    expect(a.status?.documentRevision).toBe(held.revision);

    editRow(b, row, (text) => text + "back again");
    await settle(la, lb);
    expect(a.status?.materialization).toBe("current");
    const saved = await h.documents.getDocument(h.projectId, h.owner);
    expect((saved.document.activeDraft.blocks[1] as NarrationBlockV2).text).toBe(rowText(a, row));
    expect((saved.document.activeDraft.blocks[1] as NarrationBlockV2).unattachedVisuals).toEqual([waiting]);
    expect(rowText(a, row)).toContain("back again");
  });

  it("folds a whole-document save into the live document without overwriting live edits", async () => {
    const h = await harness(["first row", "second row"]);
    const [first, second] = h.rowIds as [string, string];
    const a = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    await settle(la);
    editRow(a, first, (text) => text + " live");
    await settle(la);

    // Someone saves the whole script the old way, based on the current revision.
    const head = await h.documents.getDocument(h.projectId, h.editor);
    const next = structuredClone(head.document);
    const target = next.activeDraft.blocks.find((block) => block.id === second) as NarrationBlockV2;
    target.text = "second row saved";
    target.tokens = [...target.tokens, { id: randomUUID(), value: "saved", startOffset: 11, endOffset: 16 }];
    const receipt = await h.documents.putDocument(h.projectId, h.editor,
      { expectedRevision: head.revision, clientMutationId: randomUUID(), document: next });
    // A second save based on the old revision is still refused, exactly as before.
    await expect(h.documents.putDocument(h.projectId, h.editor,
      { expectedRevision: head.revision, clientMutationId: randomUUID(), document: next }))
      .rejects.toBeInstanceOf(ProjectDocumentError);

    // The live editor types before hearing about the save.
    editRow(a, first, (text) => text + " edit");
    await h.collaboration.flush(h.projectId);
    await settle(la);
    expect(rowText(a, first)).toBe("first row live edit");
    expect(rowText(a, second)).toBe("second row saved");
    const saved = await h.documents.getDocument(h.projectId, h.owner);
    expect(saved.revision).toBeGreaterThan(receipt.revision);
    expect(sameJson(content(saved.document), content(documentOf(a)))).toBe(true);
    // The token the saver supplied keeps the ID they gave it.
    expect((saved.document.activeDraft.blocks[2] as NarrationBlockV2).tokens.at(-1)?.id).toBe(target.tokens.at(-1)?.id);
    const history = await h.collaboration.history(h.projectId, h.owner);
    expect(history.find((entry) => entry.origin === "document_save")?.actorId).toBe(h.editor.principalId);
  });

  it("saves typing that arrives after an Extras move and preserves its author on return to Draft", async () => {
    const h = await harness(["hello world"], { materializeDelayMs: 0 });
    const rowId = h.rowIds[0]!;
    const sectionId = h.document.activeDraft.blocks[0]!.id;
    const bundleId = randomUUID();
    const writer = client();
    const connection = await link(h.hub, h.projectId, h.owner, writer);
    await settle(connection);

    const before = await h.documents.getDocument(h.projectId, h.editor);
    await h.documents.applyExtrasOperation(h.projectId, h.editor, {
      expectedRevision: before.revision, clientMutationId: randomUUID(),
      operation: { kind: "stash_rows", rowIds: [rowId], bundleId },
    });
    // This writer has yet to receive the move through the collaboration connection.
    editRow(writer, rowId, () => "hello brave world");
    await settle(connection);

    const parked = await h.documents.getDocument(h.projectId, h.editor);
    expect(parked.document.stash?.[0]?.rows[0]).toMatchObject({ id: rowId, text: "hello brave world" });
    await h.documents.applyExtrasOperation(h.projectId, h.editor, {
      expectedRevision: parked.revision, clientMutationId: randomUUID(),
      operation: {
        kind: "restore_stash", bundleId,
        destination: { sectionId, afterRowId: null, beforeRowId: null },
      },
    });
    await h.collaboration.flush(h.projectId);
    await settle(connection);

    expect(rowText(writer, rowId)).toBe("hello brave world");
    const runs = await h.collaboration.authorship(h.projectId, h.editor, rowId);
    expect(runs.find((run) => run.text.includes("brave"))?.actorId).toBe(h.owner.principalId);
  });

  it("syncs Ideas as part of the same shared document", async () => {
    const h = await harness(["hello world"]);
    const a = client();
    const b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    const idea = (text: string) => ({ id: randomUUID(), parentId: null, orderKey: "a", text,
      state: "open", linkedDraftBlockIds: [], collapsed: false, version: 1 });
    a.change((root) => { ((root.ideas as JsonObject).items as JsonObject[]).push(idea("Open on the harbour")); });
    b.change((root) => { ((root.ideas as JsonObject).items as JsonObject[]).push(idea("End on the bridge")); });
    await settle(la, lb);
    expect(sameJson(a.read(), b.read())).toBe(true);
    const ideas = await h.documents.getIdeas(h.projectId, h.viewer);
    expect(ideas.ideas.items.map((item) => item.text).sort()).toEqual(["End on the bridge", "Open on the harbour"]);
    expect(ideas.ideasRevision).toBe(a.status?.ideasRevision);

    const versionBefore = ideas.ideas.items.find((item) => item.text.startsWith("Open"))!.version;
    b.change((root) => {
      const items = (root.ideas as JsonObject).items as { text: string }[];
      items.find((item) => item.text.startsWith("Open"))!.text = "Open on the harbour at dawn";
    });
    await settle(la, lb);
    const edited = (await h.documents.getIdeas(h.projectId, h.viewer)).ideas.items
      .find((item) => item.text.endsWith("dawn"));
    expect(edited?.version).toBe(versionBefore + 1);
    expect(a.status?.materialization).toBe("current");
  });

  it("shares presence without saving it or touching the script", async () => {
    const h = await harness(["hello world"]);
    const [row] = h.rowIds as [string];
    const a = client();
    const v = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lv = await link(h.hub, h.projectId, h.viewer, v);
    await settle(la, lv);
    const before = await h.documents.getDocument(h.projectId, h.owner);
    const sequence = a.status?.liveSequence;

    a.setPresence({ selectedRowId: row, cursor: 5 });
    v.setPresence({ selectedRowId: row });
    await settle(la, lv);
    expect(v.awareness.getStates().get(a.doc.clientID)).toEqual({ selectedRowId: row, cursor: 5 });
    expect(a.roster.map((entry) => [entry.actorId, entry.canEdit]).sort()).toEqual(
      [[h.owner.principalId, true], [h.viewer.principalId, false]].sort());
    expect(h.hub.presence(h.projectId).find((entry) => entry.actorId === h.viewer.principalId)?.states)
      .toEqual([{ selectedRowId: row }]);

    lv.drop();
    await settle(la);
    expect(a.roster.map((entry) => entry.actorId)).toEqual([h.owner.principalId]);
    expect(a.awareness.getStates().has(v.doc.clientID)).toBe(false);

    const rejoined = await link(h.hub, h.projectId, h.viewer, v);
    await settle(la, rejoined);
    expect(a.awareness.getStates().get(v.doc.clientID)).toEqual({ selectedRowId: row });
    expect(v.awareness.getStates().get(a.doc.clientID)).toEqual({ selectedRowId: row, cursor: 5 });
    expect(await h.documents.getDocument(h.projectId, h.owner)).toEqual(before);
    expect(a.status?.liveSequence).toBe(sequence);
  });

  it("refuses a change written under another person's Yjs identity", async () => {
    const h = await harness(["hello world"]);
    const [row] = h.rowIds as [string];
    const a = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    await settle(la);
    editRow(a, row, (text) => text + " mine");
    await settle(la);

    const forged = new Y.Doc();
    Y.applyUpdate(forged, Y.encodeStateAsUpdate(a.doc));
    const vector = Y.encodeStateVector(forged);
    forged.clientID = a.doc.clientID;
    forged.getMap("vera").set("forged", true);
    const session = await h.collaboration.open(h.projectId, h.editor);
    await expect(h.collaboration.applyUpdate(h.projectId, h.editor, session.writeSessionId!,
      Y.encodeStateAsUpdate(forged, vector))).rejects.toMatchObject({ code: "client_identity_conflict" });
    expect(a.read().forged).toBeUndefined();
  });

  it("checks a saved-head consumer in the transaction against pending and newer accepted work", async () => {
    const h = await harness(["hello world"], { materializeDelayMs: 60_000 });
    const [row] = h.rowIds as [string];
    const a = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    await settle(la);
    const start = await h.documents.getDocument(h.projectId, h.owner);
    const checkpointId = randomUUID();
    await h.documents.createCheckpoint(h.projectId, h.owner, {
      checkpointId, clientMutationId: randomUUID(), name: "Before live edits", sourceRevision: start.revision,
    });
    const restore = (revision: number, digest: string, liveSequence: number) => h.documents.restoreCheckpoint(
      h.projectId, h.owner, checkpointId, { expectedRevision: revision, clientMutationId: randomUUID() },
      (db) => h.collaboration.assertSavedHead(db, { projectId: h.projectId, revision, digest, liveSequence }),
    );
    const oldSequence = a.status!.liveSequence;
    editRow(a, row, (text) => text + " from the live editor");
    await settle(la);
    await expect(restore(start.revision, start.digest, oldSequence)).rejects.toMatchObject({
      status: 409, metadata: { liveHead: "pending" },
    });
    await h.collaboration.flush(h.projectId);
    const saved = await h.documents.getDocument(h.projectId, h.owner);
    await expect(restore(saved.revision, saved.digest, oldSequence)).rejects.toMatchObject({
      status: 409, metadata: { liveHead: "conflict" },
    });
    await expect(restore(saved.revision, saved.digest, a.status!.liveSequence)).resolves.toMatchObject({
      revision: saved.revision + 1, digest: start.digest,
    });
    await h.collaboration.flush(h.projectId);
    expect(rowText(a, row)).toBe("hello world");
    expect(a.undoManager.canUndo()).toBe(false);
    await h.hub.close();
  });

  it("can delay writing saved revisions and still be current the moment something asks", async () => {
    const h = await harness(["hello world"], { materializeDelayMs: 60_000 });
    const [row] = h.rowIds as [string];
    const a = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    await settle(la);
    const start = await h.documents.getDocument(h.projectId, h.owner);
    for (const word of ["one", "two", "three"]) {
      editRow(a, row, (text) => `${text} ${word}`);
      await settle(la);
    }
    expect(a.state).toBe("synced");
    expect(a.status?.materialization).toBe("pending");
    expect(a.status?.documentDigest).toBe(start.digest);
    expect((await h.documents.getDocument(h.projectId, h.owner)).revision).toBe(start.revision);

    await h.collaboration.flush(h.projectId);
    await settle(la);
    const saved = await h.documents.getDocument(h.projectId, h.owner);
    expect(saved.revision).toBe(start.revision + 1);
    expect(a.status?.documentDigest).toBe(saved.digest);
    expect((saved.document.activeDraft.blocks[1] as NarrationBlockV2).text).toBe("hello world one two three");
    expect(a.status?.materialization).toBe("current");
    await h.hub.close();
  });
});
