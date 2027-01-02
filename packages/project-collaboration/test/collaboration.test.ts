import { randomUUID } from "node:crypto";

import type { ContentSlot, NarratedVisualPayloadV2, NarrationBlockV2, ScriptDocumentV2, SupportingItemV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import { PageAuthoringService, ProjectDocumentError } from "@vera/project-documents";
import { pageWriteRestorations } from "../../project-documents/src/page-authoring.js";
import { buildBaseHistory, ids } from "../../contracts/test/page-revision-scenario.js";
import { applyRowEditV2, findYouTubePresentationOwnerV2 } from "@vera/contracts/authoring-v2";
import { presentationTimeBase } from "@vera/contracts/research-presentation-timing";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

import { CollaborationClient, type RetainedRestoreDraft } from "../src/client.js";
import { CLOSE_ACCESS_REMOVED } from "../src/hub.js";
import { decodeMessage, encodeMessage } from "../src/protocol.js";
import { applyRootChange, findDraftRowText, readRoot, sameJson, type JsonObject } from "../src/tree.js";
import { database, editRow, harness, link, narrationRow, rowText, server, settle } from "./helpers.js";
import { researchId, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";

const clients: CollaborationClient[] = [];
function client(options: ConstructorParameters<typeof CollaborationClient>[0] = {}): CollaborationClient {
  const created = new CollaborationClient({ undoCaptureMs: 0, ...options });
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

function narrationOf(item: CollaborationClient, row: string): NarrationBlockV2 {
  const block = documentOf(item).activeDraft.blocks.find((candidate) => candidate.id === row);
  if (!block || block.type !== "narration") throw new Error("Missing narration fixture");
  return block;
}

describe("#1193 retained draft client", () => {
  const stored: RetainedRestoreDraft = {
    id: "stored", restoreRevision: 1, root: { document: { text: "previous draft" } },
  };

  it("reports failed reads independently of live sync and retries only storage", async () => {
    const load = vi.fn<() => Promise<RetainedRestoreDraft[]>>()
      .mockRejectedValueOnce(new Error("read failed"))
      .mockRejectedValueOnce(new Error("read failed again"))
      .mockResolvedValueOnce([stored]);
    const save = vi.fn();
    const item = client({ restoreDraftStore: { load, save } });
    const send = vi.fn();
    const remote = new Y.Doc();
    const observed: unknown[] = [];
    item.onChange(() => observed.push(item.restoreDraftReadState));
    try {
      item.attach({ send, close: () => undefined });
      item.receive(encodeMessage({ type: "update", update: Y.encodeStateAsUpdate(remote) }));
      await vi.waitFor(() => expect(item.restoreDraftReadState).toBe("failed"));
      expect(observed).toContain("failed");
      expect(item.state).toBe("synced");
      expect(item.failure).toBeUndefined();
      expect(item.retainedRestoreDrafts).toEqual([]);
      send.mockClear();
      observed.length = 0;
      item.retryRestoreDraftLoad();
      expect(item.restoreDraftReadState).toBe("loading");
      item.retryRestoreDraftLoad();
      await vi.waitFor(() => expect(item.restoreDraftReadState).toBe("failed"));
      expect(observed).toEqual(["loading", "failed"]);
      expect(load).toHaveBeenCalledTimes(2);
      item.retryRestoreDraftLoad();
      await vi.waitFor(() => expect(item.restoreDraftReadState).toBe("ready"));
      expect(item.retainedRestoreDrafts).toEqual([stored]);
      expect(item.hasKeptOfflineRestoreDraft).toBe(false);
      expect(item.state).toBe("synced");
      expect(send).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    } finally { remote.destroy(); }
  });

  it("distinguishes a synchronous read failure, an empty successful read and an absent store", async () => {
    const load = vi.fn<() => RetainedRestoreDraft[]>()
      .mockImplementationOnce(() => { throw new Error("unavailable"); })
      .mockReturnValueOnce([]);
    const item = client({ restoreDraftStore: { load, save: vi.fn() } });
    const observed: unknown[] = [];
    item.onChange(() => observed.push(item.restoreDraftReadState));
    expect(item.restoreDraftReadState).toBe("loading");
    await vi.waitFor(() => expect(item.restoreDraftReadState).toBe("failed"));
    expect(observed).toContain("failed");
    item.retryRestoreDraftLoad();
    await vi.waitFor(() => expect(item.restoreDraftReadState).toBe("ready"));
    expect(item.retainedRestoreDrafts).toEqual([]);
    item.retryRestoreDraftLoad();
    expect(load).toHaveBeenCalledTimes(2);
    const noStore = client();
    noStore.retryRestoreDraftLoad();
    expect(noStore.restoreDraftReadState).toBe("idle");
  });

  it("merges a delayed load with the current retained draft exactly once", async () => {
    let complete!: (drafts: RetainedRestoreDraft[]) => void;
    const load = vi.fn(() => new Promise<RetainedRestoreDraft[]>((resolve) => { complete = resolve; }));
    const item = client({ restoreDraftStore: { load, save: vi.fn() } });
    const remote = new Y.Doc();
    try {
      item.attach({ send: () => undefined, close: () => undefined });
      item.receive(encodeMessage({ type: "update", update: Y.encodeStateAsUpdate(remote) }));
      item.doc.getMap("fixture").set("local", "in flight");
      item.receive(encodeMessage({ type: "update", update: Y.encodeStateAsUpdate(remote), restoreRevision: 1 }));
      await vi.waitFor(() => expect(item.hasPendingRestoreDraft).toBe(false));
      const current = item.retainedRestoreDrafts[0]!;
      complete([stored, { ...current, root: {} }]);
      await vi.waitFor(() => expect(item.restoreDraftReadState).toBe("ready"));
      expect(item.retainedRestoreDrafts).toEqual([stored, current]);
      expect(item.hasKeptOfflineRestoreDraft).toBe(false);
    } finally { remote.destroy(); }
  });

  it.each([false, true])("ignores a completed read after destroy (reject: %s)", async (reject) => {
    let finish!: () => void;
    const load = vi.fn(() => new Promise<RetainedRestoreDraft[]>((resolve, fail) => {
      finish = () => reject ? fail(new Error("late failure")) : resolve([stored]);
    }));
    const item = client({ restoreDraftStore: { load, save: vi.fn() } });
    const notify = vi.fn();
    item.onChange(notify);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    item.destroy();
    notify.mockClear();
    finish();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(item.retainedRestoreDrafts).toEqual([]);
    expect(item.restoreDraftReadState).toBe("loading");
    expect(notify).not.toHaveBeenCalled();
  });

  it.each(["restore_epoch_mismatch", "script_locked", "broadcast"] as const)(
    "rejects waiters for locally retained edits (%s), but permits a fresh live sync", async (reason) => {
      let finish!: () => void;
      const item = client({ restoreDraftStore: {
        load: () => [stored],
        save: () => new Promise<void>((resolve) => { finish = resolve; }),
      } });
      const remote = new Y.Doc();
      const transport = { send: () => undefined, close: () => undefined };
      const update = encodeMessage({ type: "update", update: Y.encodeStateAsUpdate(remote) });
      const result = () => item.whenSynced().then(() => "resolved", (error: Error) => error.message);
      try {
        item.attach(transport);
        item.receive(update);
        await expect(item.whenSynced()).resolves.toBeUndefined();
        item.doc.getMap("fixture").set("local", "in flight");
        const before = [result(), result()];
        if (reason === "broadcast") {
          item.receive(encodeMessage({ type: "update", update: Y.encodeStateAsUpdate(remote), restoreRevision: 1 }));
        } else {
          item.receive(encodeMessage({ type: "refused", body: { seq: 1, code: reason } }));
        }
        expect(item.hasPendingRestoreDraft).toBe(true);
        const pending = result();
        const refusal = reason === "broadcast" ? "restore_epoch_mismatch" : reason;
        const settled = vi.fn();
        void Promise.all([...before, pending]).then(settled);
        // The server has refused the edit, even before local persistence completes.
        await vi.waitFor(() => expect(settled).toHaveBeenCalledExactlyOnceWith([refusal, refusal, refusal]));
        finish();
        await vi.waitFor(() => expect(item.hasPendingRestoreDraft).toBe(false));
        item.attach(transport);
        item.receive(update);
        expect(await Promise.all([...before, pending])).toEqual([refusal, refusal, refusal]);
        await expect(item.whenSynced()).resolves.toBeUndefined();
        expect(item.retainedRestoreDrafts).toHaveLength(2);
      } finally { remote.destroy(); }
    },
  );
});

describe("live collaboration", () => {
  // The first harness otherwise pays for cold PGlite startup and six migrations.
  // Keep that fixture setup outside the lease-recovery test’s five-second budget.
  beforeAll(async () => { await database(); }, 30_000);

  it("#957 tracks an applied handshake per transport, independently of pending edits", () => {
    const item = client();
    const transport = { send: () => undefined, close: () => undefined };
    const remote = new Y.Doc();
    const observed: boolean[] = [];
    item.onChange(() => observed.push(item.hasCompletedHandshake));
    try {
      remote.getMap("fixture").set("seed", "initial document");
      const update = encodeMessage({ type: "update", update: Y.encodeStateAsUpdate(remote) });
      const vector = encodeMessage({ type: "stateVector", stateVector: Y.encodeStateVector(remote) });
      const roster = encodeMessage({ type: "roster", body: [] });
      expect(item.hasCompletedHandshake).toBe(false);
      item.attach(transport);
      expect(item.state).toBe("syncing");
      expect(item.hasCompletedHandshake).toBe(false);
      item.receive(vector);
      item.receive(roster);
      item.receive(Uint8Array.of(255)); // malformed varuint, not a successful update
      expect(item.hasCompletedHandshake).toBe(false);
      item.receive(update);
      expect(item.hasCompletedHandshake).toBe(true);
      expect(observed.at(-1)).toBe(true);
      expect(item.doc.getMap("fixture").get("seed")).toBe("initial document");
      item.detached();
      expect(item.hasCompletedHandshake).toBe(false);
      expect(observed.at(-1)).toBe(false);
      expect(item.doc.getMap("fixture").get("seed")).toBe("initial document");
      // A local offline edit keeps the new handshake syncing even after a valid update.
      item.doc.getMap("fixture").set("offline", "pending");
      expect(item.hasUnsyncedChanges).toBe(true);
      item.attach(transport);
      expect(item.hasCompletedHandshake).toBe(false);
      item.receive(vector);
      expect(item.hasCompletedHandshake).toBe(false);
      // A valid no-op diff is sufficient on an already-loaded reconnect.
      item.receive(encodeMessage({ type: "update", update: Y.encodeStateAsUpdate(remote, Y.encodeStateVector(remote)) }));
      expect(item.hasCompletedHandshake).toBe(true);
      expect(item.state).toBe("syncing");
      expect(item.hasAcknowledgedDocument).toBe(false);
      expect(item.doc.getMap("fixture").get("offline")).toBe("pending");
      item.detached();
      expect(item.hasCompletedHandshake).toBe(false);
      expect(observed.at(-1)).toBe(false);
    } finally { remote.destroy(); }
  });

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
      const state = await h.collaboration.encodeSyncState(h.projectId);
      let release!: () => void;
      const pending = new Promise<typeof state>((resolve) => { release = () => { resolve(state); }; });
      const encode = vi.spyOn(h.collaboration, "encodeSyncState").mockReturnValueOnce(pending);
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

  function joinPrevious(writer: CollaborationClient, source: string) {
    const doc = documentOf(writer);
    const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0,
      { kind: "join_rows", rowId: source, direction: "previous", words: null });
    expect(result.ok).toBe(true);
    writer.change(root => { root.document = result.document as unknown as JsonObject; });
  }

  it("#2539 saves one removal of 500 rows after 1,000 editing sessions", async () => {
    const h = await harness(Array.from({ length: 500 }, () => "Narration"));
    const history = new Y.Doc();
    try {
      // The size limit depends on distinct Yjs session clocks. Seed those
      // clocks in one update without opening 1,000 sockets.
      const session = await h.collaboration.open(h.projectId, h.owner);
      for (let i = 0; i < 1_000; i += 1) {
        const past = new Y.Doc();
        past.clientID = 0xffff_ffff - i;
        past.getMap("fixture-history").set("last-session", i);
        Y.applyUpdate(history, Y.encodeStateAsUpdate(past));
        past.destroy();
      }
      await h.collaboration.applyUpdate(h.projectId, h.owner, session.writeSessionId!,
        Y.encodeStateAsUpdate(history), session.status.restoreRevision ?? 0);
      await h.collaboration.closeWriteSession(h.projectId, session.writeSessionId!);

      const writer = client();
      const connection = await link(h.hub, h.projectId, h.owner, writer);
      await settle(connection);
      expect(Y.decodeStateVector(Y.encodeStateVector(writer.doc)).size).toBeGreaterThanOrEqual(1_000);
      expect(documentOf(writer).activeDraft.blocks).toHaveLength(501);
      writer.change(root => {
        const draft = (root.document as unknown as ScriptDocumentV2).activeDraft;
        draft.blocks = draft.blocks.filter(row => row.type === "section");
      });
      await expect(writer.whenSynced()).resolves.toBeUndefined();
      const saved = await h.documents.getDocument(h.projectId, h.viewer);
      expect(saved.document.activeDraft.blocks.map(row => row.id)).toEqual([h.document.activeDraft.blocks[0]!.id]);
      expect(writer.doc.getMap("vera-remove-row").size).toBe(1);

      writer.undo();
      await expect(writer.whenSynced()).resolves.toBeUndefined();
      expect(documentOf(writer).activeDraft.blocks).toHaveLength(501);
      writer.redo();
      await expect(writer.whenSynced()).resolves.toBeUndefined();
      expect((await h.documents.getDocument(h.projectId, h.viewer)).document.activeDraft.blocks)
        .toEqual(saved.document.activeDraft.blocks);
      expect(writer.doc.getMap("vera-remove-row").size).toBe(2);
    } finally { history.destroy(); await h.hub.close(); }
  }, 20_000);

  it.each([
    { legacy: true, unseen: false },
    { legacy: true, unseen: true },
    { legacy: false, unseen: true },
  ])("#2539 reopens a removal draft (legacy receipt: $legacy, unseen writing: $unseen)", async ({ legacy, unseen }) => {
    const h = await harness(["First row", "Second row"]);
    const writer = client(), peer = client();
    const writerLink = await link(h.hub, h.projectId, h.owner, writer);
    const peerLink = await link(h.hub, h.projectId, h.editor, peer);
    const reopened = server(h.db);
    try {
      await settle(writerLink, peerLink);
      writerLink.drop();
      if (legacy) {
        const blocks = findDraftRowText(writer.doc, h.rowIds[0]!)?.parent?.parent;
        if (!(blocks instanceof Y.Map)) throw new Error("Missing row map");
        writer.doc.transact(() => {
          for (const rowId of h.rowIds) {
            // The receipt stored by the previous client, one full vector per row.
            const key = `${writer.doc.clientID}:${Y.getState(writer.doc.store, writer.doc.clientID)}`;
            writer.doc.getMap("vera-remove-row").set(key, { rowId, seen: Y.encodeStateVector(writer.doc) });
            blocks.delete(rowId);
          }
        });
      } else {
        writer.change(root => {
          const draft = (root.document as unknown as ScriptDocumentV2).activeDraft;
          draft.blocks = draft.blocks.filter(row => row.type === "section");
        });
      }
      const draft = writer.unsentUpdate()!;
      if (unseen) {
        editRow(peer, h.rowIds[1]!, text => text + " with more words");
        await settle(peerLink);
      }

      const reader = client();
      const readerLink = await link(h.hub, h.projectId, h.owner, reader);
      await settle(readerLink);
      expect(reader.adopt(draft)).toBe(true);
      await settle(readerLink);
      expect(reader.updateRefusals).toBe(unseen ? 1 : 0);

      const latest = client();
      await settle(await link(reopened.hub, h.projectId, h.viewer, latest));
      expect(documentOf(latest).activeDraft.blocks.filter(row => row.type === "narration").map(row => row.text))
        .toEqual(unseen ? ["First row", "Second row with more words"] : []);
      if (legacy && !unseen) expect(latest.doc.getMap("vera-remove-row").size).toBe(2);
    } finally { await h.hub.close(); await reopened.hub.close(); }
  });

  it.each(["join", "delete", "join again"])("#2501 saves an offline replacement followed by %s", async action => {
    const h = await harness(["first row", "second paragraph"]);
    const [target, source] = h.rowIds as [string, string];
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      la.drop();
      editRow(a, source, () => "changed paragraph");
      if (action === "delete") {
        const doc = documentOf(a);
        const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0, { kind: "delete_rows", rowIds: [source] });
        expect(result.ok).toBe(true);
        a.change(root => { root.document = result.document as unknown as JsonObject; });
      } else {
        joinPrevious(a, source);
        if (action === "join again") {
          a.undo();
          expect(rowText(a, source)).toBe("changed paragraph");
          joinPrevious(a, source);
        }
      }
      await settle(await link(h.hub, h.projectId, h.owner, a), lb);
      expect(a.updateRefusals).toBe(0);
      expect(a.retainedRestoreDrafts).toHaveLength(0);
      expect(a.state).toBe("synced");
      for (const current of [documentOf(a), documentOf(b), (await h.documents.getDocument(h.projectId, h.viewer)).document]) {
        expect(current.activeDraft.blocks.filter(row => row.type === "narration"))
          .toMatchObject([{ id: target, text: action === "delete" ? "first row" : "first row\nchanged paragraph" }]);
      }
    } finally { await h.hub.close(); }
  });

  it.each(["Undo split", "Redo Join", "unguarded deletion"])("#2501 protects an unseen sentence during offline %s", async action => {
    const h = await harness(["first row second paragraph"]);
    const target = h.rowIds[0]!, source = randomUUID();
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      const doc = documentOf(a);
      const split = applyRowEditV2(doc, doc.rowEditRevision ?? 0, { kind: "split_row", rowId: target,
        newRowId: source, at: { beforeTokenId: narrationOf(a, target).tokens[2]!.id } });
      expect(split.ok).toBe(true);
      a.change(root => { root.document = split.document as unknown as JsonObject; });
      await settle(la, lb);
      if (action === "Redo Join") {
        joinPrevious(a, source);
        await settle(la, lb);
        a.undo();
        await settle(la, lb);
      }
      la.drop();
      editRow(b, source, text => text + ". Bob was here.");
      await settle(lb);
      if (action === "unguarded deletion") {
        const blocks = findDraftRowText(a.doc, source)?.parent?.parent;
        if (!(blocks instanceof Y.Map)) throw new Error("Missing row map");
        blocks.delete(source);
      } else if (action === "Redo Join") a.redo();
      else a.undo();
      expect(documentOf(a).activeDraft.blocks.some(row => row.id === source)).toBe(false);
      await settle(await link(h.hub, h.projectId, h.owner, a), lb);
      if (!a.isDocumentReady) await settle(await link(h.hub, h.projectId, h.owner, a), lb);
      expect(a.updateRefusals).toBe(1);
      for (const current of [documentOf(a), documentOf(b), (await h.documents.getDocument(h.projectId, h.viewer)).document]) {
        expect(current.activeDraft.blocks.filter(row => row.type === "narration"))
          .toMatchObject([{ id: target, text: "first row" }, { id: source, text: "second paragraph. Bob was here." }]);
      }
    } finally { await h.hub.close(); }
  });

  it.each([false, true])("#2501 protects peer words during offline Join (undone: %s)", async undone => {
    const h = await harness(["first row", "second paragraph"]);
    const [target, source] = h.rowIds as [string, string];
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      la.drop();
      joinPrevious(a, source);
      if (undone) expect(a.undoJoin(target)).toBe(true);
      editRow(a, target, text => text + " my words");
      editRow(b, source, text => text + " peer words");
      await settle(lb);
      await settle(await link(h.hub, h.projectId, h.owner, a), lb);
      if (!a.isDocumentReady) await settle(await link(h.hub, h.projectId, h.owner, a), lb);
      for (const current of [documentOf(a), documentOf(b), (await h.documents.getDocument(h.projectId, h.viewer)).document]) {
        expect(current.activeDraft.blocks.filter(row => row.type === "narration"))
          .toMatchObject([{ id: target, text: "first row" }, { id: source, text: "second paragraph peer words" }]);
      }
      const draft = a.retainedRestoreDrafts.at(-1);
      expect(draft?.reason).toBe("update_refused");
      const original = draft?.root.document as unknown as ScriptDocumentV2;
      expect(original.activeDraft.blocks.find(row => row.id === target))
        .toMatchObject({ text: (undone ? "first row" : "first row\nsecond paragraph") + " my words" });
    } finally { await h.hub.close(); }
  });

  it.each(["", " my words"])("#2501 rejoins a saved split offline with suffix '%s'", async suffix => {
    const h = await harness(["first row", "second paragraph"]);
    const [target, source] = h.rowIds as [string, string];
    const a = client(), b = client(), tail = randomUUID();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      joinPrevious(a, source);
      await settle(la, lb);
      const doc = documentOf(a);
      const split = applyRowEditV2(doc, doc.rowEditRevision ?? 0, { kind: "split_row", rowId: target,
        newRowId: tail, at: { beforeTokenId: narrationOf(a, target).tokens[2]!.id } });
      expect(split.ok).toBe(true);
      a.change(root => { root.document = split.document as unknown as JsonObject; });
      await settle(la, lb);
      la.drop();
      joinPrevious(a, tail);
      if (suffix) editRow(a, target, text => text + suffix);
      await settle(await link(h.hub, h.projectId, h.owner, a), lb);
      for (const current of [documentOf(a), documentOf(b), (await h.documents.getDocument(h.projectId, h.viewer)).document]) {
        expect(current.activeDraft.blocks.filter(row => row.type === "narration"))
          .toMatchObject([{ id: target, text: "first row\nsecond paragraph" + suffix }]);
      }
    } finally { await h.hub.close(); }
  });

  it("#2501 plain client Undo keeps a peer's continuation in the joined row", async () => {
    const h = await harness(["first row", "second paragraph"]);
    const [target, source] = h.rowIds as [string, string];
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      joinPrevious(a, source);
      await settle(la, lb);
      editRow(b, target, text => text + ". BELL-76.");
      await settle(la, lb);
      a.undo();
      await settle(la, lb);
      for (const current of [documentOf(a), documentOf(b), (await h.documents.getDocument(h.projectId, h.viewer)).document]) {
        expect(current.activeDraft.blocks.filter(row => row.type === "narration"))
          .toMatchObject([{ id: target, text: "first row\nsecond paragraph. BELL-76." }]);
      }
    } finally { await h.hub.close(); }
  });

  it.each([false, true])("#2501 a refused Undo Join preserves earlier Undo steps (redone: %s)", async redone => {
    const h = await harness(["first row", "second paragraph"]);
    const [target, source] = h.rowIds as [string, string];
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      editRow(a, target, () => "first line");
      await settle(la, lb);
      joinPrevious(a, source);
      await settle(la, lb);
      if (redone) {
        a.undo();
        await settle(la, lb);
        a.redo();
        await settle(la, lb);
        expect(rowText(a, target)).toBe("first line\nsecond paragraph");
      }
      la.drop();
      editRow(b, target, text => text + " peer words");
      await settle(lb);
      if (redone) a.undo();
      else expect(a.undoJoin(target)).toBe(true);
      await settle(await link(h.hub, h.projectId, h.owner, a), lb);
      const back = await link(h.hub, h.projectId, h.owner, a);
      await settle(back, lb);
      for (const writer of [a, b]) expect(rowText(writer, target)).toBe("first line\nsecond paragraph peer words");
      expect(a.undoManager.undoStack).toHaveLength(1);
      a.undo();
      await settle(back, lb);
      for (const current of [documentOf(a), documentOf(b), (await h.documents.getDocument(h.projectId, h.viewer)).document]) {
        expect(current.activeDraft.blocks.filter(row => row.type === "narration"))
          .toMatchObject([{ id: target, text: "first row\nsecond paragraph peer words" }]);
      }
    } finally { await h.hub.close(); }
  });

  it("#2501 refuses a stale Undo merged over a saved Stash move before it can orphan the outline", async () => {
    const h = await harness(["keep writing"]);
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      const row = narrationRow("new row");
      a.change(root => { (root.document as unknown as ScriptDocumentV2).activeDraft.blocks.push(row); });
      await settle(la, lb);
      la.drop();
      editRow(b, row.id, text => text + " by B");
      await settle(lb);
      const doc = documentOf(b);
      const move = applyRowEditV2(doc, doc.rowEditRevision ?? 0,
        { kind: "stash_rows", rowIds: [row.id], bundleId: randomUUID() });
      expect(move.ok, JSON.stringify(move.diagnostics)).toBe(true);
      b.change(root => { root.document = move.document as unknown as JsonObject; });
      await settle(lb);
      a.undo();
      await settle(await link(h.hub, h.projectId, h.owner, a), lb);
      expect(a.retainedRestoreDrafts.at(-1)?.reason).toBe("update_refused");
      const rejoined = await link(h.hub, h.projectId, h.owner, a);
      await settle(rejoined, lb);
      editRow(a, h.rowIds[0]!, text => text + " A");
      await settle(rejoined, lb);
      editRow(b, h.rowIds[0]!, text => text + " B");
      await settle(rejoined, lb);
      for (const current of [documentOf(a), documentOf(b), (await h.documents.getDocument(h.projectId, h.viewer)).document]) {
        expect(current.stashOutline).toMatchObject([{ rowId: row.id }]);
        expect(current.stash?.flatMap(bundle => bundle.rows)).toMatchObject([{ id: row.id, text: "new row by B" }]);
        expect(current.activeDraft.blocks[1]).toMatchObject({ id: h.rowIds[0], text: "keep writing A B" });
      }
    } finally { await h.hub.close(); }
  });

  it("#2501 saves edits alongside a join undone during one disconnect", async () => {
    const h = await harness(["first row", "second paragraph", "third"]);
    const [target, source, other] = h.rowIds as [string, string, string];
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      la.drop();
      const doc = documentOf(a);
      const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0,
        { kind: "join_rows", rowId: source, direction: "previous", words: null });
      expect(result.ok).toBe(true);
      a.change(root => { root.document = result.document as unknown as JsonObject; });
      expect(a.undoJoin(target)).toBe(true);
      editRow(a, other, text => text + " saved");
      await settle(await link(h.hub, h.projectId, h.owner, a), lb);
      for (const current of [documentOf(b), documentOf(a), (await h.documents.getDocument(h.projectId, h.viewer)).document]) {
        expect(current.activeDraft.blocks.filter(row => row.type === "narration"))
          .toMatchObject([{ id: target, text: "first row" }, { id: source, text: "second paragraph" },
            { id: other, text: "third saved" }]);
      }
      expect(a.retainedRestoreDrafts).toEqual([]);
    } finally { await h.hub.close(); }
  });

  it.each(["caret", "start", "end"])("#2501 preserves typing at the %s during a repeated join", async position => {
    const h = await harness(["first row", "second paragraph"]);
    const [target, source] = h.rowIds as [string, string];
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      lb.drop();
      for (const writer of [b, a]) {
        const doc = documentOf(writer);
        const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0,
          { kind: "join_rows", rowId: source, direction: "previous", words: null });
        expect(result.ok).toBe(true);
        writer.change(root => { root.document = result.document as unknown as JsonObject; });
      }
      const expected = position === "caret" ? "first row\nnew second paragraph"
        : position === "start" ? "new first row\nsecond paragraph" : "first row\nsecond paragraph new";
      editRow(b, target, () => expected);
      await settle(la);
      await settle(la, await link(h.hub, h.projectId, h.editor, b));
      for (const current of [documentOf(a), documentOf(b), (await h.documents.getDocument(h.projectId, h.viewer)).document]) {
        expect(current.activeDraft.blocks.filter(row => row.type === "narration"))
          .toMatchObject([{ id: target, text: expected }]);
      }
      expect([a.state, b.state]).toEqual(["synced", "synced"]);
    } finally { await h.hub.close(); }
  });

  it("#2501 preserves revisions made between two joins of the same rows", async () => {
    const h = await harness(["first row", "second paragraph"]);
    const [target, source] = h.rowIds as [string, string];
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      lb.drop();
      for (const writer of [a, b]) {
        const doc = documentOf(writer);
        const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0,
          { kind: "join_rows", rowId: source, direction: "previous", words: null });
        expect(result.ok).toBe(true);
        writer.change(root => { root.document = result.document as unknown as JsonObject; });
      }
      await settle(la);
      editRow(a, target, text => text.replace("second", "revised"));
      await settle(la);
      await settle(la, await link(h.hub, h.projectId, h.editor, b));
      expect(b.retainedRestoreDrafts.at(-1)?.reason).toBe("update_refused");
      const kept = b.retainedRestoreDrafts.at(-1)?.root.document as unknown as ScriptDocumentV2;
      expect(kept.activeDraft.blocks.filter(row => row.type === "narration"))
        .toMatchObject([{ id: target, text: "first row\nsecond paragraph" }]);
      await settle(la, await link(h.hub, h.projectId, h.editor, b));
      for (const current of [documentOf(a), documentOf(b), (await h.documents.getDocument(h.projectId, h.viewer)).document]) {
        expect(current.activeDraft.blocks.filter(row => row.type === "narration"))
          .toMatchObject([{ id: target, text: "first row\nrevised paragraph" }]);
      }
      expect([a.state, b.state]).toEqual(["synced", "synced"]);
    } finally { await h.hub.close(); }
  });

  it.each(["", " five"])("#2501 refuses an append delivered after the server committed a split (later keys: %s)", async later => {
    const h = await harness(["one two three"]);
    const row = h.rowIds[0]!, tail = randomUUID();
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      const send = la.connection.receive.bind(la.connection);
      const held: Uint8Array[] = [];
      vi.spyOn(la.connection, "receive").mockImplementation(bytes => { held.push(bytes); });
      editRow(a, row, text => text + " four");
      await settle(la);
      const doc = documentOf(b);
      const split = applyRowEditV2(doc, doc.rowEditRevision ?? 0, { kind: "split_row", rowId: row,
        newRowId: tail, at: { beforeTokenId: narrationOf(b, row).tokens[1]!.id } });
      expect(split.ok).toBe(true);
      b.change(root => { root.document = split.document as unknown as JsonObject; });
      await settle(lb);
      expect(held.some(bytes => decodeMessage(bytes)?.type === "clientUpdate")).toBe(true);
      if (later) editRow(a, row, text => text + later);
      held.forEach(send);
      await settle(la, lb);
      const saved = (await h.documents.getDocument(h.projectId, h.viewer)).document;
      expect(saved.activeDraft.blocks.filter(block => block.type === "narration"))
        .toMatchObject([{ id: row, text: "one" }, { id: tail, text: "two three" }]);
      const draft = a.retainedRestoreDrafts.at(-1);
      expect(draft?.reason).toBe("update_refused");
      const original = draft?.root.document as unknown as ScriptDocumentV2;
      expect(original.activeDraft.blocks.find(block => block.id === row)).toMatchObject({ text: "one two three four" + later });
    } finally { await h.hub.close(); }
  });

  it("#2524 refuses a later unseen split even when typing intentionally followed an earlier split", async () => {
    const h = await harness(["one two three four"]);
    const row = h.rowIds[0]!, oldTail = randomUUID(), newTail = randomUUID();
    const copies: RetainedRestoreDraft[] = [];
    const a = client({ restoreDraftStore: {
      load: () => copies, save: draft => { copies.push(structuredClone(draft)); },
    } }), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a), lb = await link(h.hub, h.projectId, h.editor, b);
    const split = (writer: CollaborationClient, index: number, newRowId: string) => {
      const doc = documentOf(writer);
      const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0, { kind: "split_row", rowId: row,
        newRowId, at: { beforeTokenId: narrationOf(writer, row).tokens[index]!.id } });
      expect(result.ok).toBe(true);
      writer.change(root => { root.document = result.document as unknown as JsonObject; });
    };
    try {
      await settle(la, lb);
      split(b, 2, oldTail);
      await settle(la, lb);
      // Alice deliberately appends to the head of a known split. That
      // intention does not exempt a later unseen split of the same head.
      const send = la.connection.receive.bind(la.connection), held: Uint8Array[] = [];
      const outgoing = vi.spyOn(la.connection, "receive").mockImplementation(bytes => {
        if (decodeMessage(bytes)?.type === "clientUpdate") held.push(bytes);
        else send(bytes);
      });
      editRow(a, row, text => text + " ALICE");
      await settle(la);
      // One batch so the split conflict arrives before the peer's text can
      // be merged into the local copy.
      editRow(b, row, text => text + " BOB");
      split(b, 1, newTail);
      await settle(lb);
      editRow(a, row, text => text + " later keys");
      await settle(la);
      expect(held.length).toBeGreaterThanOrEqual(2);
      outgoing.mockRestore();
      held.forEach(send);
      await settle(la, lb);
      expect(a.updateRefusals).toBe(1);
      const again = await link(h.hub, h.projectId, h.owner, a);
      await settle(again, lb);
      expect(copies).toHaveLength(1);
      const kept = copies[0]!.root.document as unknown as ScriptDocumentV2;
      expect(kept.activeDraft.blocks.filter(block => block.type === "narration")).toMatchObject([
        { id: row, text: "one two ALICE later keys" }, { id: oldTail, text: "three four" },
      ]);
      expect(copies[0]!.reason).toBe("update_refused");
      expect((await h.collaboration.flush(h.projectId))?.materialization).toBe("current");
      const accepted = [{ id: row, text: "one" }, { id: newTail, text: "two BOB" }, { id: oldTail, text: "three four" }];
      for (const doc of [documentOf(a), documentOf(b), (await h.documents.getDocument(h.projectId, h.viewer)).document]) {
        expect(doc.activeDraft.blocks.filter(block => block.type === "narration")).toMatchObject(accepted);
      }
      editRow(a, row, text => text + " after both splits");
      await settle(again, lb);
      expect(rowText(b, row)).toBe("one after both splits");
      expect(copies).toHaveLength(1);
    } finally { await h.hub.close(); }
  });

  it("#2524 refuses to adopt an offline continuation against a newly split head without consuming the original copy", async () => {
    const h = await harness(["one two three"]);
    const row = h.rowIds[0]!, tail = randomUUID();
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a), lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      const basis = Y.encodeStateAsUpdate(a.doc);
      la.drop();
      editRow(a, row, text => text + " ALICE");
      const kept = a.unsentUpdate()!;
      editRow(b, row, text => text + " BOB");
      await settle(lb);
      const doc = documentOf(b);
      const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0, { kind: "split_row", rowId: row,
        newRowId: tail, at: { beforeTokenId: narrationOf(b, row).tokens[1]!.id } });
      expect(result.ok).toBe(true);
      b.change(root => { root.document = result.document as unknown as JsonObject; });
      await settle(lb);
      const reopened = client();
      await settle(await link(h.hub, h.projectId, h.owner, reopened));
      expect(reopened.adopt(kept)).toBe(false);
      expect(reopened.hasUnsyncedChanges).toBe(false);
      expect(documentOf(reopened).activeDraft.blocks.filter(block => block.type === "narration"))
        .toMatchObject([{ id: row, text: "one" }, { id: tail, text: "two three BOB" }]);
      const original = new Y.Doc();
      try {
        Y.applyUpdate(original, basis);
        Y.applyUpdate(original, kept.update);
        expect((readRoot(original).document as unknown as ScriptDocumentV2).activeDraft.blocks.filter(block => block.type === "narration"))
          .toMatchObject([{ id: row, text: "one two three ALICE" }]);
      } finally { original.destroy(); }
    } finally { await h.hub.close(); }
  });

  it.each(["offline typo", "earlier typo", "replace punctuation"])("#2501 protects appends after Backspace (%s)", async scenario => {
    const h = await harness(["one two three."]);
    const row = h.rowIds[0]!, tail = randomUUID();
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      if (scenario !== "earlier typo") la.drop();
      if (scenario !== "replace punctuation") editRow(a, row, text => text + "x");
      editRow(a, row, text => text.slice(0, -1));
      if (scenario === "earlier typo") {
        await settle(la, lb);
        la.drop();
      }
      editRow(a, row, text => text + (scenario === "replace punctuation" ? ". LIGHT-75." : " LIGHT-75."));
      const doc = documentOf(b);
      const split = applyRowEditV2(doc, doc.rowEditRevision ?? 0, { kind: "split_row", rowId: row,
        newRowId: tail, at: { beforeTokenId: narrationOf(b, row).tokens[1]!.id } });
      expect(split.ok).toBe(true);
      b.change(root => { root.document = split.document as unknown as JsonObject; });
      await settle(lb);
      await settle(await link(h.hub, h.projectId, h.owner, a), lb);
      const saved = (await h.documents.getDocument(h.projectId, h.viewer)).document;
      expect(saved.activeDraft.blocks.filter(block => block.type === "narration"))
        .toMatchObject([{ id: row, text: "one" }, { id: tail, text: "two three." }]);
      const original = a.retainedRestoreDrafts.at(-1)?.root.document as unknown as ScriptDocumentV2;
      expect(original.activeDraft.blocks.find(block => block.id === row)).toMatchObject({ text: "one two three. LIGHT-75." });
    } finally { await h.hub.close(); }
  });

  it("#2501 merges an offline append after removal of punctuation", async () => {
    const h = await harness(["one two."]);
    const row = h.rowIds[0]!;
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    try {
      await settle(la, lb);
      la.drop();
      editRow(a, row, text => text + " Three.");
      editRow(b, row, text => text.slice(0, -1));
      await settle(lb);
      await settle(await link(h.hub, h.projectId, h.owner, a), lb);
      expect(rowText(b, row)).toBe("one two Three.");
      expect(rowText(a, row)).toBe("one two Three.");
      expect(a.retainedRestoreDrafts).toEqual([]);
    } finally { await h.hub.close(); }
  });

  it("#2501 joins the same rows concurrently just once, including after reopening", async () => {
    // Identical paragraphs are intentional. Only the second move of the same words is redundant.
    const h = await harness(["again here", "again here"]);
    const [target, source] = h.rowIds as [string, string];
    const a = client(), b = client();
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    const moved = narrationOf(a, source).tokens.map(token => token.id);
    for (const writer of [a, b]) {
      const doc = documentOf(writer);
      const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0,
        { kind: "join_rows", rowId: source, direction: "previous", words: null });
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      writer.change(root => { root.document = result.document as unknown as JsonObject; });
    }
    await settle(la, lb);
    const check = (doc: ScriptDocumentV2) => {
      const rows = doc.activeDraft.blocks.filter(row => row.type === "narration");
      expect(rows.map(row => row.text)).toEqual(["again here\nagain here"]);
      expect(rows[0]!.id).toBe(target);
      expect(rows[0]!.tokens.slice(2).map(token => token.id)).toEqual(moved);
    };
    check(documentOf(a));
    check(documentOf(b));
    expect([a.state, b.state]).toEqual(["synced", "synced"]);
    check((await h.documents.getDocument(h.projectId, h.viewer)).document);
    await h.hub.close();
    const restarted = server(h.db), reader = client();
    try {
      await settle(await link(restarted.hub, h.projectId, h.viewer, reader));
      check(documentOf(reader));
    } finally { await restarted.hub.close(); }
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

  for (const undoer of ["winner", "loser"] as const) {
    it(`#952 retains peer text and a savable version on ${undoer} Undo`, async () => {
      const h = await harness(["hello world"]);
      try {
        const [row] = h.rowIds as [string];
        const first = client();
        const second = client();
        const [a, b] = [first, second].sort((x, y) => x.doc.clientID - y.doc.clientID) as
          [CollaborationClient, CollaborationClient];
        let la = await link(h.hub, h.projectId, h.owner, a);
        let lb = await link(h.hub, h.projectId, h.editor, b);
        await settle(la, lb);
        expect(a.doc.clientID).toBeLessThan(b.doc.clientID);
        expect(a.hasAcknowledgedDocument && b.hasAcknowledgedDocument).toBe(true);
        la.drop();
        lb.drop();
        const edit = (item: CollaborationClient, version: number, suffix: string) => item.change((root) => {
          const document = (root as unknown as { document: ScriptDocumentV2 }).document;
          const block = document.activeDraft.blocks.find((candidate) => candidate.id === row) as NarrationBlockV2;
          block.text += suffix;
          block.version = version;
        });
        edit(a, 5, " A");
        edit(b, 6, " B");
        expect(narrationOf(a, row)).toMatchObject({ version: 5, text: "hello world A" });
        expect(narrationOf(b, row)).toMatchObject({ version: 6, text: "hello world B" });
        la = await link(h.hub, h.projectId, h.owner, a);
        lb = await link(h.hub, h.projectId, h.editor, b);
        await settle(la, lb);
        const before = await h.documents.getDocument(h.projectId, h.owner);
        for (const item of [a, b]) {
          expect(narrationOf(item, row)).toMatchObject({ version: 6, text: "hello world A B" });
          expect(item.status?.materialization).toBe("current");
          expect(item.hasAcknowledgedDocument).toBe(true);
        }
        expect(sameJson(a.read(), b.read())).toBe(true);
        expect(before.document.activeDraft.blocks.find(candidate => candidate.id === row))
          .toMatchObject({ version: 6, text: "hello world A B" });
        expect(sameJson(content(before.document), content(documentOf(a)))).toBe(true);
        const target = undoer === "winner" ? b : a;
        expect(target.undoManager.canUndo()).toBe(true);
        // Exercise precisely the manager entry point the browser uses.
        expect(target.undoManager.undo()).not.toBeNull();
        await settle(la, lb);
        const expected = undoer === "winner" ? "hello world A" : "hello world B";
        for (const item of [a, b]) {
          const block = narrationOf(item, row);
          expect(block.text).toBe(expected);
          expect(Number.isSafeInteger(block.version)).toBe(true);
          expect(block.version).toBeGreaterThan(0);
          // Narrow policy: the current valid winner's bookkeeping value survives.
          expect(block.version).toBe(6);
          expect(item.state).toBe("synced");
          expect(item.hasAcknowledgedDocument).toBe(true);
          expect(item.status?.materialization).toBe("current");
        }
        expect(sameJson(a.read(), b.read())).toBe(true);
        const saved = await h.documents.getDocument(h.projectId, h.owner);
        expect(saved.revision).toBeGreaterThan(before.revision);
        expect(saved.document.activeDraft.blocks.find(candidate => candidate.id === row))
          .toMatchObject({ version: 6, text: expected });
        expect(sameJson(content(saved.document), content(documentOf(a)))).toBe(true);
        expect(a.status?.documentDigest).toBe(saved.digest);
        expect(b.status?.documentDigest).toBe(saved.digest);
        expect(a.status?.documentRevision).toBe(saved.revision);
        expect(b.status?.documentRevision).toBe(saved.revision);
      } finally { await h.hub.close(); }
    });
  }

  it("#952 Undo cannot overwrite a peer's later synced visual hold", async () => {
    const h = await harness(["hello world"]);
    try {
      const a = client(), b = client();
      const la = await link(h.hub, h.projectId, h.owner, a);
      const lb = await link(h.hub, h.projectId, h.editor, b);
      await settle(la, lb);
      const id = randomUUID();
      const initial: VisualOnlyBlockV2 = {
        type: "visual_only", id, orderKey: "z", version: 1,
        payload: {
          kind: "visual", payloadId: randomUUID(), pictureKind: "image",
          source: { kind: "media_reference", mediaReferenceId: randomUUID() },
          audioPolicy: "mute", framingPolicy: "contain",
        },
        visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
      };
      a.change(root => {
        const document = (root as unknown as { document: ScriptDocumentV2 }).document;
        document.activeDraft.blocks.push(initial);
      });
      await settle(la, lb);
      a.undoManager.clear(); // setup only, not product fix
      const holdRow = (document: ScriptDocumentV2): VisualOnlyBlockV2 => {
        const row = document.activeDraft.blocks.find(block => block.id === id);
        if (!row || row.type !== "visual_only") throw new Error("Missing hold fixture");
        return row;
      };
      const setHold = (item: CollaborationClient, ms: number, version: number) => item.change(root => {
        const row = holdRow((root as unknown as { document: ScriptDocumentV2 }).document);
        row.visualOnlyTiming = { kind: "visual_only", durationOverrideMs: ms };
        row.version = version;
      });
      const check = async (ms: number, version: number) => {
        for (const item of [a, b]) {
          expect(holdRow(documentOf(item))).toMatchObject({
            version, visualOnlyTiming: { kind: "visual_only", durationOverrideMs: ms },
          });
          expect(item.state).toBe("synced");
          expect(item.hasAcknowledgedDocument).toBe(true);
          expect(item.status?.materialization).toBe("current");
        }
        expect(sameJson(a.read(), b.read())).toBe(true);
        const saved = await h.documents.getDocument(h.projectId, h.owner);
        expect(holdRow(saved.document)).toMatchObject({ version, visualOnlyTiming: { durationOverrideMs: ms } });
        expect(sameJson(content(saved.document), content(documentOf(a)))).toBe(true);
        expect(a.status?.documentDigest).toBe(saved.digest);
        expect(b.status?.documentDigest).toBe(saved.digest);
        expect(a.status?.documentRevision).toBe(saved.revision);
        expect(b.status?.documentRevision).toBe(saved.revision);
        return saved;
      };
      await check(4000, 1);
      setHold(a, 6000, 2);
      await settle(la, lb);
      await check(6000, 2);
      setHold(b, 8000, 3);
      await settle(la, lb);
      const before = await check(8000, 3);
      expect(a.undoManager.canUndo()).toBe(true);
      a.undoManager.undo();
      await settle(la, lb);
      const saved = await check(8000, 3);
      expect(saved.revision).toBe(before.revision); // pure superseded action is a no-op
      // No edits, reseed, retries-as-edits, or repair writes after Undo.
    } finally { await h.hub.close(); }
  });

  it("#952 normal local Undo and Redo restore text, version and whole rows", async () => {
    const h = await harness(["hello world"]);
    try {
      const a = client(), b = client();
      const la = await link(h.hub, h.projectId, h.owner, a);
      const lb = await link(h.hub, h.projectId, h.editor, b);
      await settle(la, lb);
      const row = h.rowIds[0]!;
      const original = narrationOf(a, row);
      const check = async () => {
        await settle(la, lb);
        const saved = await h.documents.getDocument(h.projectId, h.owner);
        for (const item of [a, b]) {
          expect(item.hasAcknowledgedDocument).toBe(true);
          expect(item.status?.materialization).toBe("current");
          expect(item.status?.documentDigest).toBe(saved.digest);
          expect(item.status?.documentRevision).toBe(saved.revision);
          expect(sameJson(content(saved.document), content(documentOf(item)))).toBe(true);
        }
        return saved.document;
      };
      a.change(root => {
        const block = (root as unknown as { document: ScriptDocumentV2 }).document.activeDraft.blocks
          .find(candidate => candidate.id === row) as NarrationBlockV2;
        block.text += " local";
        block.version += 1;
      });
      await check();
      expect(narrationOf(a, row)).toMatchObject({ version: original.version + 1, text: "hello world local" });
      expect(a.undoManager.undo()).not.toBeNull();
      await check();
      expect(narrationOf(a, row)).toMatchObject({ version: original.version, text: original.text });
      expect(a.undoManager.redo()).not.toBeNull();
      await check();
      expect(narrationOf(a, row)).toMatchObject({ version: original.version + 1, text: "hello world local" });

      const inserted = narrationRow("new row");
      inserted.orderKey = "z";
      a.change(root => {
        (root as unknown as { document: ScriptDocumentV2 }).document.activeDraft.blocks.push(inserted);
      });
      await check();
      expect(narrationOf(a, inserted.id)).toMatchObject({ version: inserted.version, text: inserted.text });
      expect(a.undoManager.undo()).not.toBeNull();
      expect((await check()).activeDraft.blocks.some(block => block.id === inserted.id)).toBe(false);
      expect(a.undoManager.redo()).not.toBeNull();
      const restored = await check();
      expect(restored.activeDraft.blocks.find(block => block.id === inserted.id)).toMatchObject({
        id: inserted.id, type: inserted.type, version: inserted.version, text: inserted.text,
        primaryVisualSequence: inserted.primaryVisualSequence,
      });
    } finally { await h.hub.close(); }
  });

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

  it("lists live history in the order it happened past the ninth entry", async () => {
    const h = await harness(["hello world"]);
    const [row] = h.rowIds as [string];
    const writer = client();
    const connection = await link(h.hub, h.projectId, h.owner, writer);
    await settle(connection);
    for (let edit = 0; edit < 11; edit++) {
      editRow(writer, row, (text) => text + "!");
      await settle(connection);
    }
    const order = (await h.collaboration.history(h.projectId, h.owner)).map(({ liveSequence }) => liveSequence);
    expect(order).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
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
      Y.encodeStateAsUpdate(forged, vector), session.status.restoreRevision ?? 0))
      .rejects.toMatchObject({ code: "client_identity_conflict" });
    expect(a.read().forged).toBeUndefined();
  });

  it.each([0, 60_000])("reconciles exact Page cues in live row edits and history (delay %i)", async delay => {
    const h = await harness(["one two one"], { materializeDelayMs: delay });
    try {
      const initial = await h.documents.getDocument(h.projectId, h.owner);
      const seed = structuredClone(initial.document);
      const rowId = h.rowIds[0]!;
      const rowOf = (doc: ScriptDocumentV2) => doc.activeDraft.blocks.find(r => r.id === rowId) as NarrationBlockV2;
      const payloadOf = (doc: ScriptDocumentV2) => (rowOf(doc).primaryVisualSequence!.slots[0] as ContentSlot).payload as NarratedVisualPayloadV2;
      const row = rowOf(seed);
      const occurrenceId = randomUUID();
      row.primaryVisualSequence!.slots = [{ id: randomUUID(), kind: "content", relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval", version: 1,
        payload: { kind: "visual", payloadId: occurrenceId, pictureKind: "capture", sourceUsage: null,
          audioPolicy: "mute", framingPolicy: "contain", source: { kind: "url", url: "https://example.com/article" } } }];
      await h.documents.putDocument(h.projectId, h.owner, {
        expectedRevision: initial.revision, clientMutationId: randomUUID(), document: seed,
      });
      const revision = buildBaseHistory().revisions.at(-1)!;
      const pages = new PageAuthoringService(h.documents, { readResearch: vi.fn().mockResolvedValue(revision),
        stageLocal: vi.fn(), latestResearch: vi.fn().mockResolvedValue(revision) });
      const head = () => h.documents.getDocument(h.projectId, h.owner);
      const basis = async () => { const saved = await head(); return { occurrenceId,
        expectedRevision: saved.revision, expectedDigest: saved.digest, clientMutationId: randomUUID() }; };
      await pages.apply(h.projectId, h.owner, { ...await basis(), command: { kind: "insert_research",
        target: { researchProjectId: randomUUID(), sourceId: revision.sourceId, pageId: revision.pageId,
          revision: revision.revision, revisionHash: revision.revisionHash },
        framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } } } });
      const pinned = payloadOf((await head()).document).pagePin!;
      const cues = row.tokens.slice(0, 2).map((token, index) => ({ id: randomUUID(),
        anchor: { blockId: rowId, tokenId: token.id, affinity: "before" as const, quotedWord: token.value, anchorVersion: 1 },
        changes: [{ groupId: index === 0 ? ids.revenue : ids.qualification, direction: "on" as const }] as [{ groupId: string; direction: "on" }] }));
      await pages.apply(h.projectId, h.owner, { ...await basis(), command: { kind: "cues", expectedPin: {
        revision: pinned.revision, revisionHash: pinned.revisionHash, placementVersion: pinned.placementVersion,
        cuedGroupIds: pinned.cuedGroupIds }, cues } });
      const saved = await head();
      const a = client(), la = await link(h.hub, h.projectId, h.owner, a);
      await settle(la);
      const applyText = (startOffset: number, endOffset: number, insertedText: string) => {
        const doc = documentOf(a);
        const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0, { kind: "edit_narration_text", rowId,
          startOffset, endOffset, insertedText, editId: randomUUID() });
        expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
        a.change(root => { (root as unknown as { document: ScriptDocumentV2 }).document = result.document; },
          { rowId, startOffset, endOffset, insertedText });
      };
      applyText(0, 3, "new");
      await settle(la);
      expect(a.state).toBe("synced");
      expect(a.status?.materialization).toBe("current");
      const first = await head();
      expect(payloadOf(first.document)).toMatchObject({ pageCues: [cues[1]], pagePin: {
        placementVersion: 3, cuedGroupIds: [ids.qualification] } });
      const session = await h.collaboration.open(h.projectId, h.editor);
      const forged = new Y.Doc();
      try {
        Y.applyUpdate(forged, await h.collaboration.encodeState(h.projectId));
        const vector = Y.encodeStateVector(forged);
        const before = readRoot(forged), after = structuredClone(before);
        const proposed = (after as unknown as { document: ScriptDocumentV2 }).document;
        const edit = applyRowEditV2(proposed, proposed.rowEditRevision ?? 0, { kind: "edit_narration_text",
          rowId, startOffset: 8, endOffset: 11, insertedText: "end", editId: randomUUID() });
        expect(edit.ok).toBe(true);
        (after as unknown as { document: ScriptDocumentV2 }).document = edit.document;
        payloadOf(edit.document).pageCues = [];
        payloadOf(edit.document).pagePin!.cuedGroupIds = [];
        payloadOf(edit.document).pagePin!.placementVersion++;
        forged.transact(() => applyRootChange(forged, before, after));
        await expect(h.collaboration.applyUpdate(h.projectId, h.editor, session.writeSessionId!,
          Y.encodeStateAsUpdate(forged, vector), session.status.restoreRevision ?? 0))
          .rejects.toMatchObject({ code: "update_refused" });
        expect(await head()).toEqual(first);
      } finally {
        forged.destroy();
        await h.collaboration.closeWriteSession(h.projectId, session.writeSessionId!);
      }
      if (delay === 0) {
        // A collaborator really saves more than sixteen pages of intervening
        // history. The cue and its owner remain unchanged throughout.
        const next = structuredClone(first.document);
        const section = next.activeDraft.blocks[0]!;
        if (section.type !== "section") throw new Error("Missing section fixture");
        let expectedRevision = first.revision;
        for (let i = 0; i < 257; i++) {
          section.title = "Peer save " + i;
          section.version++;
          const receipt = await h.documents.putDocument(h.projectId, h.editor, {
            expectedRevision, clientMutationId: randomUUID(), document: next,
          });
          expect(receipt.revision).toBe(++expectedRevision);
        }
        await h.collaboration.flush(h.projectId);
        await settle(la);
        const later = await head();
        expect(later.revision).toBeGreaterThanOrEqual(first.revision + 257);
        expect(payloadOf(later.document)).toEqual(payloadOf(first.document));
        // A plausible inverse of the text prune with an invented cue ID
        // enters the same history-proof path, but has no authoritative match.
        const invented = structuredClone(saved.document);
        payloadOf(invented).pageCues![0]!.id = randomUUID();
        expect(pageWriteRestorations(later.document, invented).restorations.get(occurrenceId))
          .toMatchObject({ kind: "cue_history" });
        const db = await h.pool.connect();
        try {
          await expect(h.documents.assertLivePageWrites(db, h.projectId, later.document, invented))
            .rejects.toMatchObject({ metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } });
        } finally { db.release?.(); }
      }
      a.undo(); await settle(la);
      expect(a.state).toBe("synced");
      expect(payloadOf((await head()).document)).toEqual(payloadOf(saved.document));
      a.redo(); await settle(la);
      expect(a.state).toBe("synced");
      expect(payloadOf((await head()).document)).toEqual(payloadOf(first.document));
      applyText(4, 8, ""); await settle(la);
      expect(a.state).toBe("synced");
      expect(payloadOf((await head()).document)).toMatchObject({ pageCues: [], pagePin: {
        placementVersion: 4, cuedGroupIds: [] } });
      const second = await head();
      expect(rowOf(second.document).text).toBe("new one");
      // Ordinary repeated Undo must traverse intervening saved Redo states.
      a.undo(); await settle(la);
      expect(a.state).toBe("synced");
      expect(payloadOf((await head()).document)).toEqual(payloadOf(first.document));
      a.undo(); await settle(la);
      expect(a.state).toBe("synced");
      expect(payloadOf((await head()).document)).toEqual(payloadOf(saved.document));
      // Actual grouped typing/Undo spans two independent pin advances.
      a.undoManager.stopCapturing();
      a.undoManager.captureTimeout = 60_000;
      applyText(0, 3, "new"); await settle(la);
      applyText(4, 8, ""); await settle(la);
      expect(payloadOf((await head()).document)).toEqual(payloadOf(second.document));
      a.undo(); await settle(la);
      expect(a.state).toBe("synced");
      expect(payloadOf((await head()).document)).toEqual(payloadOf(saved.document));
      a.redo(); await settle(la);
      expect(a.state).toBe("synced");
      expect(payloadOf((await head()).document)).toEqual(payloadOf(second.document));
    } finally { await h.hub.close(); }
  }, 120_000);

  it("#2274 retains a refused Undo and queued typing, then saves fresh typing after recovery", async () => {
    const h = await harness(["hello world", "peer row"]);
    const [row, other] = h.rowIds as [string, string];
    let complete!: () => void;
    const save = vi.fn(() => new Promise<void>(resolve => { complete = resolve; }));
    const a = client({ restoreDraftStore: { load: () => [], save } }), b = client();
    const guard = vi.spyOn(h.documents, "assertLivePageWrites");
    try {
      const la = await link(h.hub, h.projectId, h.owner, a);
      const lb = await link(h.hub, h.projectId, h.editor, b);
      await settle(la, lb);
      editRow(a, row, text => text + " accepted");
      await settle(la, lb);
      expect(rowText(b, row)).toBe("hello world accepted");
      guard.mockClear();
      // The real host rejection/transaction rollback, at the same guard
      // that refuses a Page history proof. The next frame is already queued.
      guard.mockRejectedValueOnce(new ProjectDocumentError("invalid_request", 400, { operationCode: "PAGE_COMMAND_REQUIRED" }));
      a.undo();
      await Promise.resolve();
      editRow(a, other, text => text + " queued");
      await settle(la, lb);
      expect(a.failure).toBe("update_refused");
      expect(a.hasPendingRestoreDraft).toBe(true);
      expect(a.isDocumentReady).toBe(false);
      expect(guard).toHaveBeenCalledTimes(1);
      expect(rowText(b, row)).toBe("hello world accepted");
      expect(rowText(b, other)).toBe("peer row");
      expect(a.retainedRestoreDrafts).toHaveLength(1);
      const retained = a.retainedRestoreDrafts[0]!;
      expect(retained.reason).toBe("update_refused");
      const retainedDocument = retained.root.document as unknown as ScriptDocumentV2;
      expect(retainedDocument.activeDraft.blocks.find(block => block.id === other))
        .toMatchObject({ id: other, text: "peer row queued" });

      // Another collaborator can save while this client retains its draft.
      editRow(b, other, text => text + " saved by peer");
      await settle(lb);
      complete();
      await vi.waitFor(() => expect(a.state).toBe("offline"));
      const reconnected = await link(h.hub, h.projectId, h.owner, a);
      await settle(reconnected, lb);
      expect(a.state).toBe("synced");
      expect(rowText(a, row)).toBe("hello world accepted");
      expect(rowText(a, other)).toBe("peer row saved by peer");
      expect(a.undoManager.canUndo()).toBe(false);
      editRow(a, row, text => text + " typed next");
      await settle(reconnected, lb);
      expect(a.state).toBe("synced");
      expect(a.hasAcknowledgedDocument).toBe(true);
      expect(rowText(b, row)).toBe("hello world accepted typed next");
      const saved = await h.documents.getDocument(h.projectId, h.owner);
      expect(saved.document.activeDraft.blocks).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: row, text: "hello world accepted typed next" }),
        expect.objectContaining({ id: other, text: "peer row saved by peer" }),
      ]));
    } finally { guard.mockRestore(); await h.hub.close(); }
  }, 30_000);

  it.each([0, 60_000])("restores a deleted exact Page through live Undo (delay %i)", async delay => {
    const h = await harness(["hello world"], { materializeDelayMs: delay });
    try {
      const before = await h.documents.getDocument(h.projectId, h.owner);
      const seed = structuredClone(before.document);
      const clip: VisualOnlyBlockV2 = {
        type: "visual_only", id: randomUUID(), orderKey: "z", version: 1,
        payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "capture", audioPolicy: "mute",
          framingPolicy: "contain", source: { kind: "url", url: "https://example.com/article" } },
        visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
      };
      seed.activeDraft.blocks.push(clip);
      await h.documents.putDocument(h.projectId, h.owner, {
        expectedRevision: before.revision, clientMutationId: randomUUID(), document: seed,
      });
      const head = await h.documents.getDocument(h.projectId, h.owner);
      const revision = buildBaseHistory().revisions.at(-1)!;
      const pages = new PageAuthoringService(h.documents, { readResearch: vi.fn(), stageLocal: vi.fn(),
        latestResearch: vi.fn().mockResolvedValue(revision) });
      await pages.apply(h.projectId, h.owner, {
        expectedRevision: head.revision, expectedDigest: head.digest, clientMutationId: randomUUID(),
        occurrenceId: clip.payload.payloadId, command: { kind: "insert_research",
          target: { researchProjectId: randomUUID(), sourceId: revision.sourceId, pageId: revision.pageId,
            revision: revision.revision, revisionHash: revision.revisionHash },
          framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } } },
      });
      const saved = await h.documents.getDocument(h.projectId, h.owner);
      const savedClip = saved.document.activeDraft.blocks.find(row => row.id === clip.id)!;
      expect(savedClip).toMatchObject({ payload: { pagePin: { revisionHash: revision.revisionHash } } });
      const a = client();
      const la = await link(h.hub, h.projectId, h.owner, a);
      await settle(la);
      a.change(root => {
        const document = (root as unknown as { document: ScriptDocumentV2 }).document;
        document.activeDraft.blocks = document.activeDraft.blocks.filter(row => row.id !== clip.id);
      });
      await settle(la);
      const deleted = await h.documents.getDocument(h.projectId, h.owner);
      expect(documentOf(a).activeDraft.blocks.some(row => row.id === clip.id)).toBe(false);
      expect(deleted.document.activeDraft.blocks.some(row => row.id === clip.id)).toBe(delay > 0);
      expect(a.status?.materialization).toBe(delay > 0 ? "pending" : "current");
      // A client cannot use the saved history to recreate this exact Page in a different row.
      const malicious = new Y.Doc();
      const session = await h.collaboration.open(h.projectId, h.editor);
      try {
        Y.applyUpdate(malicious, await h.collaboration.encodeState(h.projectId));
        const vector = Y.encodeStateVector(malicious);
        const previous = readRoot(malicious);
        const next = structuredClone(previous);
        (next as unknown as { document: ScriptDocumentV2 }).document.activeDraft.blocks.push({
          ...savedClip, id: randomUUID(),
        });
        malicious.transact(() => applyRootChange(malicious, previous, next));
        const logCount = async () => (await h.db.query<{ n: number }>(
          "SELECT count(*)::integer AS n FROM stt_live_updates WHERE project_id=$1", [h.projectId],
        )).rows[0]!.n;
        const count = await logCount();
        await expect(h.collaboration.applyUpdate(h.projectId, h.editor, session.writeSessionId!,
          Y.encodeStateAsUpdate(malicious, vector), session.status.restoreRevision ?? 0))
          .rejects.toMatchObject({ code: "update_refused" });
        expect(await logCount()).toBe(count);
        expect(await h.documents.getDocument(h.projectId, h.owner)).toEqual(deleted);
      } finally {
        malicious.destroy();
        await h.collaboration.closeWriteSession(h.projectId, session.writeSessionId!);
      }
      a.undo();
      await settle(la);
      expect(a.state).toBe("synced");
      expect((await h.collaboration.flush(h.projectId))?.materialization).toBe("current");
      expect((await h.documents.getDocument(h.projectId, h.owner)).document.activeDraft.blocks)
        .toEqual(saved.document.activeDraft.blocks);
      a.redo();
      await settle(la);
      expect((await h.collaboration.flush(h.projectId))?.materialization).toBe("current");
      expect((await h.documents.getDocument(h.projectId, h.owner)).document.activeDraft.blocks
        .some(row => row.id === clip.id)).toBe(false);
      a.undo();
      await settle(la);
      expect((await h.collaboration.flush(h.projectId))?.materialization).toBe("current");
      expect((await h.documents.getDocument(h.projectId, h.owner)).document.activeDraft.blocks)
        .toEqual(saved.document.activeDraft.blocks);
    } finally { await h.hub.close(); }
  }, 30_000);

  it("materializes Undo and Redo of a deleted saved YouTube placement", async () => {
    const h = await harness(["hello world"]);
    try {
      const before = await h.documents.getDocument(h.projectId, h.owner);
      const seed = structuredClone(before.document);
      const clip = researchOccurrence(990200);
      seed.activeDraft.blocks.push(clip);
      await h.documents.putDocument(h.projectId, h.owner, {
        expectedRevision: before.revision, clientMutationId: randomUUID(), document: seed,
      });
      const head = await h.documents.getDocument(h.projectId, h.owner);
      const placement = findYouTubePresentationOwnerV2(head.document, clip.id, clip.payload.payloadId)!;
      const hash = "sha256:" + "a".repeat(64);
      const t = (numerator: number, denominator = 1) => ({ numerator, denominator });
      const track = { transcriptVersionId: "synthetic-v4", trackId: researchId(710005), trackVersion: 4 };
      await h.documents.saveYouTubePresentation(h.projectId, h.owner, {
        expectedRevision: head.revision, expectedDigest: head.digest,
        expectedRowEditRevision: head.document.rowEditRevision ?? 0, clientMutationId: randomUUID(),
        command: { kind: "edit_youtube_presentation", rowId: clip.id, payloadId: clip.payload.payloadId,
          expectedRowVersion: placement.row.version, expectedSequenceVersion: null, expectedSlotVersion: null,
          edit: { kind: "set_enabled", enabled: true } },
        evidence: { documentId: head.document.id, rowEditRevision: head.document.rowEditRevision ?? 0,
          rowId: clip.id, payloadId: clip.payload.payloadId, rowVersion: placement.row.version,
          sequenceVersion: null, slotVersion: null, researchClip: placement.researchClip,
          frameBinding: placement.frameBinding!, selectedSourceRange: placement.selectedSourceRange!,
          capture: { captureId: researchId(990001), revisionId: researchId(990002), rasterDigest: hash },
          template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash },
          timing: { status: "word", sourceTrackRole: "original", sourceBasis: presentationTimeBase({
            ...track, firstFrame: t(1), frameDuration: t(1, 24), frameCount: 108,
            words: [{ tokenId: "a", segmentId: "one", text: "first", startMs: 1100, endMs: 1200 }],
          }, t(0), placement.selectedSourceRange!) } },
      });
      const saved = await h.documents.getDocument(h.projectId, h.owner);
      const savedClip = saved.document.activeDraft.blocks.find(row => row.id === clip.id);
      expect(savedClip).toMatchObject({ payload: { youtubePresentation: { enabled: true } } });
      const a = client();
      const la = await link(h.hub, h.projectId, h.owner, a);
      await settle(la);
      a.change(root => {
        const document = (root as unknown as { document: ScriptDocumentV2 }).document;
        document.activeDraft.blocks = document.activeDraft.blocks.filter(row => row.id !== clip.id);
      });
      await settle(la);
      const deleted = await h.documents.getDocument(h.projectId, h.owner);
      expect(deleted.document.activeDraft.blocks.some(row => row.id === clip.id)).toBe(false);
      a.undo();
      await settle(la);
      expect((await h.collaboration.flush(h.projectId))?.materialization).toBe("current");
      const restored = await h.documents.getDocument(h.projectId, h.owner);
      expect(restored.revision).toBeGreaterThan(deleted.revision);
      expect(restored.document.activeDraft.blocks.find(row => row.id === clip.id)).toEqual(savedClip);
      a.redo();
      await settle(la);
      expect((await h.collaboration.flush(h.projectId))?.materialization).toBe("current");
      expect((await h.documents.getDocument(h.projectId, h.owner)).document.activeDraft.blocks
        .some(row => row.id === clip.id)).toBe(false);
      a.undo();
      await settle(la);
      expect((await h.collaboration.flush(h.projectId))?.materialization).toBe("current");
      expect((await h.documents.getDocument(h.projectId, h.owner)).document.activeDraft.blocks
        .find(row => row.id === clip.id)).toEqual(savedClip);
    } finally { await h.hub.close(); }
  });

  it("keeps an unverified live presentation unstorable and recovers after correction", async () => {
    const h = await harness(["hello world"], { materializeDelayMs: 60_000 });
    try {
      const before = await h.documents.getDocument(h.projectId, h.owner);
      const seed = structuredClone(before.document);
      const clip = researchOccurrence(990100);
      seed.activeDraft.blocks.push(clip);
      await h.documents.putDocument(h.projectId, h.owner, {
        expectedRevision: before.revision, clientMutationId: randomUUID(), document: seed,
      });
      const a = client();
      const la = await link(h.hub, h.projectId, h.owner, a);
      await settle(la);
      const start = await h.documents.getDocument(h.projectId, h.owner);
      const hash = "sha256:" + "a".repeat(64);
      a.change(root => {
        const document = (root as unknown as { document: ScriptDocumentV2 }).document;
        const row = document.activeDraft.blocks.find(item => item.id === clip.id) as VisualOnlyBlockV2;
        row.payload.youtubePresentation = { enabled: true, frames: [], groups: [],
          capture: { captureId: researchId(990001), revisionId: researchId(990002), rasterDigest: hash },
          template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash } };
      });
      await settle(la);
      const refused = await h.collaboration.flush(h.projectId);
      expect(refused?.materialization).toBe("unstorable");
      expect(refused?.diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: "YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED" }),
      ]));
      expect(await h.documents.getDocument(h.projectId, h.owner)).toEqual(start);
      a.change(root => {
        const document = (root as unknown as { document: ScriptDocumentV2 }).document;
        const row = document.activeDraft.blocks.find(item => item.id === clip.id) as VisualOnlyBlockV2;
        delete row.payload.youtubePresentation;
      });
      await settle(la);
      expect((await h.collaboration.flush(h.projectId))?.materialization).toBe("current");
    } finally { await h.hub.close(); }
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
    const staleEditor = await h.collaboration.open(h.projectId, h.editor);
    const stale = new Y.Doc();
    try {
      Y.applyUpdate(stale, await h.collaboration.encodeState(h.projectId));
      const basis = Y.encodeStateVector(stale);
      findDraftRowText(stale, row)!.insert(0, "Unaccepted ");
      await expect(restore(saved.revision, saved.digest, a.status!.liveSequence)).resolves.toMatchObject({
        revision: saved.revision + 1, digest: start.digest,
      });
      // This update arrives before any flush or connection handshake has observed the Restore.
      await expect(h.collaboration.applyUpdate(h.projectId, h.editor, staleEditor.writeSessionId!,
        Y.encodeStateAsUpdate(stale, basis), staleEditor.status.restoreRevision ?? 0))
        .rejects.toMatchObject({ code: "restore_epoch_mismatch" });
    } finally { stale.destroy(); }
    await h.collaboration.flush(h.projectId);
    expect(rowText(a, row)).toBe("hello world");
    expect(a.undoManager.canUndo()).toBe(false);
    await h.hub.close();
  });

  it("#1184 sends edits kept from an earlier visit once, beside what others wrote, and only as their writer", async () => {
    const h = await harness(["hello world", "second row"]);
    const [row, other] = h.rowIds as [string, string];
    const online = client(), before = client();
    const owner = await link(h.hub, h.projectId, h.owner, online);
    const first = await link(h.hub, h.projectId, h.editor, before);
    await settle(owner, first);
    expect(before.unsentUpdate()).toBeUndefined();
    first.drop();
    editRow(before, row, text => text + " offline");
    const kept = before.unsentUpdate()!;
    editRow(online, row, text => "Oh " + text);
    editRow(online, other, text => text + " too");
    await settle(owner);

    // Somebody else's page could not send them even if it had them.
    const stranger = client();
    const intruding = await link(h.hub, h.projectId, h.owner, stranger);
    await settle(owner, intruding);
    const again = client();
    const returned = await link(h.hub, h.projectId, h.editor, again);
    await settle(owner, returned);
    expect(again.adopt({ ...kept, restoreRevision: kept.restoreRevision + 1 })).toBe(false);
    expect(again.hasUnsyncedChanges).toBe(false);
    expect(again.adopt(kept)).toBe(true);
    expect(again.hasUnsyncedChanges).toBe(true);
    await settle(owner, returned);
    expect(again.hasUnsyncedChanges).toBe(false);
    expect(rowText(online, row)).toBe("Oh hello world offline");
    expect(rowText(online, other)).toBe("second row too");
    // Taking them twice, or the first page coming back as well, repeats nothing.
    expect(again.adopt(kept)).toBe(true);
    expect(again.hasUnsyncedChanges).toBe(false);
    const second = await link(h.hub, h.projectId, h.editor, before);
    await settle(owner, returned, second);
    expect(before.hasUnsyncedChanges).toBe(false);
    expect(rowText(online, row)).toBe("Oh hello world offline");
    // They are not this visit's edits to undo.
    expect(again.undoManager.canUndo()).toBe(false);

    first.drop();
    second.drop();
    editRow(before, row, text => text + " secret");
    expect(stranger.adopt(before.unsentUpdate()!)).toBe(true);
    await settle(owner, intruding);
    expect(stranger.failure).toBe("client_identity_conflict");
    expect(rowText(online, row)).toBe("Oh hello world offline");
    await h.hub.close();
  });

  it.each([false, true])("#1095 keeps offline edits across Restore (first storage write fails: %s)", async (failFirstWrite) => {
    const h = await harness();
    const row = h.rowIds[0]!;
    const online = client();
    const savedDrafts: RetainedRestoreDraft[] = [];
    let storageUnavailable = failFirstWrite;
    let finishWrite: (() => void) | undefined;
    const store = { load: () => [...savedDrafts], save: async (draft: RetainedRestoreDraft) => {
      if (storageUnavailable) throw new Error("Quota exceeded");
      if (failFirstWrite) await new Promise<void>((resolve) => { finishWrite = resolve; });
      savedDrafts.push(draft);
    } };
    const offline = client({ restoreDraftStore: store });
    const messages = vi.spyOn(offline, "receive");
    try {
      const owner = await link(h.hub, h.projectId, h.owner, online);
      const editor = await link(h.hub, h.projectId, h.editor, offline);
      await settle(owner, editor);
      const checkpointId = randomUUID();
      await h.documents.createCheckpoint(h.projectId, h.owner, {
        checkpointId, clientMutationId: randomUUID(), name: "Before later edits",
        sourceRevision: online.status!.documentRevision,
      });
      editRow(online, row, () => "hello world with later edits");
      await settle(owner, editor);
      expect(rowText(offline, row)).toBe("hello world with later edits");
      editor.drop();
      editRow(offline, row, (text) => text.replace("hello", "goodbye"));
      const draftRoot = offline.read();
      const waiter = offline.whenSynced().then(() => "resolved", (error: Error) => error.message);

      const { documentRevision: revision, documentDigest: digest, liveSequence } = online.status!;
      const restored = await h.documents.restoreCheckpoint(h.projectId, h.owner, checkpointId, {
        expectedRevision: revision, clientMutationId: randomUUID(),
      }, (db) => h.collaboration.assertSavedHead(db, { projectId: h.projectId, revision, digest: digest!, liveSequence }));

      const returning = await link(h.hub, h.projectId, h.editor, offline);
      await settle(owner, returning);
      expect(messages.mock.calls.map(([bytes]) => decodeMessage(bytes))).toContainEqual({
        type: "refused", body: { code: "restore_epoch_mismatch", seq: 1 },
      });
      if (failFirstWrite) {
        expect(offline.failure).toBe("restore_draft_storage_failed");
        expect(offline.read()).toEqual(draftRoot);
        expect(offline.retainedRestoreDrafts).toHaveLength(1);
        expect(offline.hasKeptOfflineRestoreDraft).toBe(false); // not kept until it is stored
        offline.retry();
        await settle(owner, returning);
        expect(savedDrafts).toEqual([]);
        storageUnavailable = false;
        offline.retry();
        expect(offline.hasPendingRestoreDraft).toBe(true);
        expect(offline.read()).toEqual(draftRoot);
        finishWrite!();
        await settle(owner, returning);
      }
      expect(savedDrafts).toEqual([expect.objectContaining({
        restoreRevision: 0, basis: { documentRevision: revision, liveSequence }, root: draftRoot,
      })]);
      expect(offline.hasUnsyncedChanges).toBe(false);
      expect(offline.hasKeptOfflineRestoreDraft).toBe(true);
      expect(online.hasKeptOfflineRestoreDraft).toBe(false);
      expect(await h.documents.getDocument(h.projectId, h.owner)).toMatchObject({
        revision: restored.revision, digest: restored.digest,
      });
      expect(rowText(online, row)).toBe("hello world");
      expect(online.hasAcknowledgedDocument).toBe(true);

      const resumed = await link(h.hub, h.projectId, h.editor, offline);
      await settle(owner, resumed);
      offline.retry();
      expect(rowText(offline, row)).toBe("hello world");
      expect(offline.hasAcknowledgedDocument).toBe(true);
      expect(await waiter).toBe("restore_epoch_mismatch");
      await expect(offline.whenSynced()).resolves.toBeUndefined();
      expect(offline.retainedRestoreDrafts).toEqual(savedDrafts);
      expect(offline.hasKeptOfflineRestoreDraft).toBe(true);
      resumed.drop();
      const reloaded = client({ restoreDraftStore: store });
      const reloadedLink = await link(h.hub, h.projectId, h.editor, reloaded);
      await settle(owner, reloadedLink);
      expect(reloaded.retainedRestoreDrafts).toEqual(savedDrafts);
      expect(reloaded.hasKeptOfflineRestoreDraft).toBe(false);
      expect(rowText(reloaded, row)).toBe("hello world");
      expect(await h.documents.getDocument(h.projectId, h.owner)).toMatchObject({
        revision: restored.revision, digest: restored.digest,
      });

      editRow(online, row, (text) => text + " after Restore");
      await settle(owner, reloadedLink);
      expect(rowText(reloaded, row)).toBe("hello world after Restore");
      expect(online.hasAcknowledgedDocument).toBe(true);
      expect(online.retainedRestoreDrafts).toEqual([]);
    } finally { await h.hub.close(); }
  });

  it("#1412 does not say a draft was kept after ordinary offline edits", async () => {
    const h = await harness();
    const row = h.rowIds[0]!;
    const offline = client();
    try {
      const editor = await link(h.hub, h.projectId, h.editor, offline);
      await settle(editor);
      editor.drop();
      editRow(offline, row, (text) => text + " offline");
      const waiter = offline.whenSynced();
      await settle(await link(h.hub, h.projectId, h.editor, offline));
      await expect(waiter).resolves.toBeUndefined();
      expect(offline.state).toBe("synced");
      expect(rowText(offline, row)).toBe("hello world offline");
      expect(offline.retainedRestoreDrafts).toEqual([]);
      expect(offline.hasKeptOfflineRestoreDraft).toBe(false);
    } finally { await h.hub.close(); }
  });

  it("#1412 does not call an edit offline when a Restore lands while connected", async () => {
    const item = client();
    const remote = new Y.Doc();
    try {
      remote.getMap("fixture").set("seed", "before");
      item.attach({ send: () => undefined, close: () => undefined });
      item.receive(encodeMessage({ type: "stateVector", stateVector: Y.encodeStateVector(remote) }));
      item.receive(encodeMessage({ type: "update", update: Y.encodeStateAsUpdate(remote) }));
      item.doc.getMap("fixture").set("local", "in flight");
      item.receive(encodeMessage({ type: "update", update: Y.encodeStateAsUpdate(remote), restoreRevision: 1 }));
      await vi.waitFor(() => { expect(item.hasPendingRestoreDraft).toBe(false); });
      expect(item.retainedRestoreDrafts).toHaveLength(1);
      expect(item.hasKeptOfflineRestoreDraft).toBe(false);
    } finally { remote.destroy(); }
  });

  it("#1095 re-enables Try again after a retried draft save fails twice, then succeeds", async () => {
    const h = await harness();
    const row = h.rowIds[0]!;
    const online = client();
    const savedDrafts: RetainedRestoreDraft[] = [];
    let failures = 3; // the first save plus two retries
    const store = { load: () => [...savedDrafts], save: (draft: RetainedRestoreDraft) => {
      if (failures-- > 0) return Promise.reject(new Error("Quota exceeded"));
      savedDrafts.push(draft);
      return Promise.resolve();
    } };
    const offline = client({ restoreDraftStore: store });
    try {
      const owner = await link(h.hub, h.projectId, h.owner, online);
      const editor = await link(h.hub, h.projectId, h.editor, offline);
      await settle(owner, editor);
      const checkpointId = randomUUID();
      await h.documents.createCheckpoint(h.projectId, h.owner, {
        checkpointId, clientMutationId: randomUUID(), name: "Before later edits",
        sourceRevision: online.status!.documentRevision,
      });
      editRow(online, row, () => "hello world with later edits");
      await settle(owner, editor);
      editor.drop();
      editRow(offline, row, (text) => text.replace("hello", "goodbye"));
      const { documentRevision: revision, documentDigest: digest, liveSequence } = online.status!;
      await h.documents.restoreCheckpoint(h.projectId, h.owner, checkpointId, {
        expectedRevision: revision, clientMutationId: randomUUID(),
      }, (db) => h.collaboration.assertSavedHead(db, { projectId: h.projectId, revision, digest: digest!, liveSequence }));
      const returning = await link(h.hub, h.projectId, h.editor, offline);
      await settle(owner, returning);
      expect(offline.failure).toBe("restore_draft_storage_failed");

      // The panel keeps Try again disabled after a click until it sees a render with no retry offered.
      let retryPending = false, enabled = true;
      const render = () => {
        const canRetry = offline.state === "sync failed" && offline.failure === "restore_draft_storage_failed";
        if (!canRetry) retryPending = false;
        enabled = canRetry && !retryPending;
      };
      offline.onChange(render);
      render();
      const clickTryAgain = async () => {
        expect(enabled).toBe(true);
        retryPending = true; enabled = false;
        offline.retry();
        await settle(owner, returning);
      };
      await clickTryAgain();
      expect(offline.failure).toBe("restore_draft_storage_failed");
      await clickTryAgain(); // fails again; the button must be usable again
      expect(offline.failure).toBe("restore_draft_storage_failed");
      await clickTryAgain(); // storage has room now
      expect(savedDrafts).toHaveLength(1);
      expect(offline.hasPendingRestoreDraft).toBe(false);
    } finally { await h.hub.close(); }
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
