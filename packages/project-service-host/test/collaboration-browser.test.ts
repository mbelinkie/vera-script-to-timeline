import { randomUUID } from "node:crypto";

import { applyRootChange, findDraftRowText, readRoot, seedRoot, type JsonObject,
  type RetainedRestoreDraft } from "@vera/project-collaboration/client";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

import { scriptFor } from "../../project-collaboration/test/helpers.js";
import { applyRowEditV2, browserRestoreDraftStore, CollaborationClient, watchDraftRowText } from "../src/collaboration-browser.js";

type Key = string[];
type RecordValue = { actorId: string; projectId: string; draft: RetainedRestoreDraft };
type Handler = (() => void) | null;
class Request<T> {
  result!: T;
  error: Error | null = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
}

// Resolve the declared key paths, not the expected scope in the test.
function keyOf(record: RecordValue, paths: Key): string {
  return JSON.stringify(paths.map((path) => path.split(".").reduce<unknown>(
    (value, part) => (value as Record<string, unknown>)[part], record,
  )));
}

class DraftDatabase {
  readonly records = new Map<string, RecordValue>();
  readonly opens: { name: string; version: number }[] = [];
  readonly transactions: { name: string; mode: string; durability: string }[] = [];
  readonly indexes = new Map<string, Key>();
  storeName = "";
  keyPath: Key = [];
  closes = 0;
  failOpen = false;
  failTransaction = false;
  abortNext = false;
  holdCompletion = false;
  complete: (() => void) | undefined;

  open(name: string, version: number) {
    this.opens.push({ name, version });
    const request = new Request<DraftDatabase>() as Request<DraftDatabase> & { onupgradeneeded?: Handler };
    queueMicrotask(() => {
      if (this.failOpen) {
        request.error = new Error("open denied");
        request.onerror?.();
        return;
      }
      request.result = this;
      if (!this.storeName) request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  }

  createObjectStore(name: string, { keyPath }: { keyPath: Key }) {
    this.storeName = name;
    this.keyPath = keyPath;
    return { createIndex: (index: string, paths: Key) => { this.indexes.set(index, paths); } };
  }

  transaction(name: string, mode: string, { durability }: { durability: string }) {
    this.transactions.push({ name, mode, durability });
    if (name !== this.storeName || this.failTransaction) throw new Error("transaction unavailable");
    const transaction = {
      error: null as Error | null,
      onabort: null as Handler,
      oncomplete: null as Handler,
      onerror: null as Handler,
      objectStore: (store: string) => {
        if (store !== this.storeName) throw new Error("missing store");
        return {
          put: (value: RecordValue) => {
            if (mode !== "readwrite") throw new Error("readonly");
            const snapshot = structuredClone(value);
            const key = keyOf(snapshot, this.keyPath);
            return request(key, () => { this.records.set(key, snapshot); });
          },
          index: (index: string) => {
            const paths = this.indexes.get(index);
            if (!paths) throw new Error("missing index");
            return { getAll: (key: Key) => request(structuredClone([...this.records.values()]
              .filter((record) => keyOf(record, paths) === JSON.stringify(key)))) };
          },
        };
      },
    };
    const request = <T>(result: T, commit = () => {}) => {
      const operation = new Request<T>();
      const abort = this.abortNext;
      this.abortNext = false;
      queueMicrotask(() => {
        operation.result = result;
        operation.onsuccess?.();
        // Even a successful request can be followed by transaction rollback.
        const finish = () => {
          this.complete = undefined;
          if (abort) {
            transaction.error = new Error("storage rollback");
            transaction.onabort?.();
          } else {
            commit();
            transaction.oncomplete?.();
          }
        };
        if (this.holdCompletion) this.complete = finish;
        else queueMicrotask(finish);
      });
      return operation;
    };
    return transaction;
  }

  close() { this.closes++; }
}

function storage() {
  const db = new DraftDatabase();
  vi.stubGlobal("indexedDB", db);
  return db;
}

const scope = { actorId: "actor-a", projectId: "project-a" };
const retained = (text: string, id = "same-id"): RetainedRestoreDraft => ({
  id, restoreRevision: 7, basis: { documentRevision: 4, liveSequence: 12 },
  root: { document: { text }, ideas: [] },
});

afterEach(() => { vi.unstubAllGlobals(); });

describe("browserRestoreDraftStore", () => {
  it("upserts exact composite keys and reads only the requested actor and project", async () => {
    const db = storage();
    const scopes = [scope, { actorId: "actor-b", projectId: "project-a" },
      { actorId: "actor-a", projectId: "project-b" }, { actorId: "actor-b", projectId: "project-b" }];
    const drafts = scopes.map((_, index) => retained("draft " + index));
    for (const [index, access] of scopes.entries()) await browserRestoreDraftStore(access).save(drafts[index]!);
    const updated = retained("updated");
    const second = retained("another id", "other-id");
    await browserRestoreDraftStore(scope).save(updated);
    await browserRestoreDraftStore(scope).save(second);
    expect(await browserRestoreDraftStore(scope).load()).toEqual(expect.arrayContaining([updated, second]));
    expect(await browserRestoreDraftStore(scope).load()).toHaveLength(2);
    for (let index = 1; index < scopes.length; index++) {
      expect(await browserRestoreDraftStore(scopes[index]!).load()).toEqual([drafts[index]]);
    }
    expect(await browserRestoreDraftStore({ ...scope, actorId: "unknown" }).load()).toEqual([]);
    expect(await browserRestoreDraftStore({ ...scope, projectId: "unknown" }).load()).toEqual([]);
    expect(db.records.size).toBe(5);
    expect(db.keyPath).toEqual(["actorId", "projectId", "draft.id"]);
    expect(db.indexes.get("scope")).toEqual(["actorId", "projectId"]);
    expect(db.opens.every((open) => open.name === "vera-authoring-restore-drafts" && open.version === 1)).toBe(true);
    expect(db.transactions).toEqual([
      ...Array.from({ length: 6 }, () => ({ name: "drafts", mode: "readwrite", durability: "strict" })),
      ...Array.from({ length: 7 }, () => ({ name: "drafts", mode: "readonly", durability: "strict" })),
    ]);
    expect(db.closes).toBe(db.opens.length);
  });

  it("stores and loads independent structured snapshots", async () => {
    storage();
    const draft = retained("original");
    await browserRestoreDraftStore(scope).save(draft);
    draft.root.document = { text: "mutated input" };
    const loaded = await browserRestoreDraftStore(scope).load();
    expect(loaded).toEqual([retained("original")]);
    loaded[0]!.root.document = { text: "mutated output" };
    expect(await browserRestoreDraftStore(scope).load()).toEqual([retained("original")]);
  });

  it("waits for transaction completion rather than request success on save and load", async () => {
    const db = storage();
    db.holdCompletion = true;
    const store = browserRestoreDraftStore(scope);
    const saved = vi.fn();
    const saving = Promise.resolve(store.save(retained("durable"))).then(saved);
    await vi.waitFor(() => expect(db.complete).toBeTypeOf("function"));
    expect(saved).not.toHaveBeenCalled();
    expect(db.records.size).toBe(0);
    expect(db.closes).toBe(0);
    db.complete!();
    await saving;
    expect(saved).toHaveBeenCalledTimes(1);
    expect(db.records.size).toBe(1);
    const loaded = vi.fn();
    const loading = Promise.resolve(store.load()).then(loaded);
    await vi.waitFor(() => expect(db.complete).toBeTypeOf("function"));
    expect(loaded).not.toHaveBeenCalled();
    expect(db.closes).toBe(1);
    db.complete!();
    await loading;
    expect(loaded).toHaveBeenCalledExactlyOnceWith([retained("durable")]);
    expect(db.closes).toBe(2);
  });

  it("rejects open failure with its cause without opening a transaction", async () => {
    const db = storage();
    db.failOpen = true;
    await expect(browserRestoreDraftStore(scope).load()).rejects.toMatchObject({
      message: "Could not open Restore draft storage", cause: new Error("open denied"),
    });
    expect(db.transactions).toEqual([]);
    expect(db.closes).toBe(0);
  });

  it("rejects aborted writes and reads, closes connections and preserves the previous durable draft", async () => {
    const db = storage();
    const store = browserRestoreDraftStore(scope);
    const original = retained("original");
    await store.save(original);
    db.abortNext = true;
    await expect(store.save(retained("uncommitted"))).rejects.toMatchObject({
      message: "Restore draft transaction aborted", cause: new Error("storage rollback"),
    });
    expect(db.closes).toBe(2);
    db.abortNext = true;
    await expect(store.load()).rejects.toThrow("Restore draft transaction aborted");
    expect(db.closes).toBe(3);
    expect(await store.load()).toEqual([original]);
    expect(db.closes).toBe(4);
  });

  it("#1193 recovers a failed client read without changing the scoped durable drafts", async () => {
    const db = storage();
    const store = browserRestoreDraftStore(scope);
    const original = retained("original");
    await store.save(original);
    await browserRestoreDraftStore({ ...scope, actorId: "other" }).save(retained("other actor"));
    db.abortNext = true;
    const item = new CollaborationClient({ restoreDraftStore: store });
    try {
      await vi.waitFor(() => expect(item.restoreDraftReadState).toBe("failed"));
      expect(item.retainedRestoreDrafts).toEqual([]);
      expect(db.records.size).toBe(2);
      db.failOpen = true;
      item.retryRestoreDraftLoad();
      await vi.waitFor(() => expect(item.restoreDraftReadState).toBe("failed"));
      db.failOpen = false;
      item.retryRestoreDraftLoad();
      await vi.waitFor(() => expect(item.restoreDraftReadState).toBe("ready"));
      expect(item.retainedRestoreDrafts).toEqual([original]);
      expect(item.hasKeptOfflineRestoreDraft).toBe(false);
      expect(db.records.size).toBe(2);
      expect(db.transactions.filter((transaction) => transaction.mode === "readwrite")).toHaveLength(2);
    } finally { item.destroy(); }
  });

  it("closes the database even when starting a transaction throws synchronously", async () => {
    const db = storage();
    db.failTransaction = true;
    await expect(browserRestoreDraftStore(scope).save(retained("failed"))).rejects.toThrow("transaction unavailable");
    expect(db.closes).toBe(1);
    expect(db.records.size).toBe(0);
  });
});

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function remoteRows(basis = "hello world") {
  const client = new CollaborationClient();
  const peer = new Y.Doc();
  cleanups.push(() => { peer.destroy(); client.destroy(); });
  const document = scriptFor(randomUUID(), [basis, "other"]);
  const row = document.activeDraft.blocks[1]!.id;
  const other = document.activeDraft.blocks[2]!.id;
  seedRoot(client.doc, { document, ideas: { schemaVersion: "stt-idea-outline/v1", documentId: document.id, items: [] } } as unknown as JsonObject);
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(client.doc));
  const change = (edit: () => void) => {
    const vector = Y.encodeStateVector(peer);
    peer.transact(edit);
    Y.applyUpdate(client.doc, Y.encodeStateAsUpdate(peer, vector), "remote");
  };
  const text = (id = row) => findDraftRowText(peer, id)!;
  const watch = () => {
    const result = watchDraftRowText(client, row, basis);
    expect(result).not.toBeNull();
    cleanups.push(() => { result!.close(); });
    return result!;
  };
  return { client, peer, row, other, change, text, watch };
}

describe("watchDraftRowText", () => {
  it("requires a current exact text basis and ignores remote changes to another row", () => {
    const { client, row, other, text, change, watch } = remoteRows();
    expect(watchDraftRowText(client, "missing", "hello world")).toBeNull();
    expect(watchDraftRowText(client, row, "hello")).toBeNull();
    const watched = watch();
    expect(watched.basis).toBe("hello world");
    expect(watched.changed).toBe(false);
    change(() => { text(other).insert(0, "new "); });
    expect(findDraftRowText(client.doc, other)?.toJSON()).toBe("new other");
    expect(watched.changed).toBe(false);
    expect(watched.map(6, 11, true)).toEqual({ start: 6, end: 11 });
    change(() => { text().insert(0, "hi "); });
    expect(watched.changed).toBe(true);
    expect(watched.map(6, 11, true)).toEqual({ start: 9, end: 14 });
    change(() => { text().insert(10, "!"); });
    expect(findDraftRowText(client.doc, row)?.toJSON()).toBe("hi hello w!orld");
    expect(watched.map(6, 11, true)).toBeNull();
    expect(watched.map(6, 11, false)).toEqual({ start: 9, end: 15 });
  });

  it("maps insertions at the selection boundaries and distinguishes caret affinity", () => {
    const { change, text, watch } = remoteRows();
    const watched = watch();
    change(() => { text().insert(6, "new "); });
    expect(watched.map(6, 11, true)).toEqual({ start: 10, end: 15 });
    expect(watched.map(6, 11, false)).toEqual({ start: 10, end: 15 });
    expect(watched.map(6, 6, true)).toEqual({ start: 10, end: 10 });
    expect(watched.map(6, 6, false)).toEqual({ start: 6, end: 6 });
    change(() => { text().insert(15, "!"); });
    expect(watched.map(6, 11, true)).toEqual({ start: 10, end: 15 });
    expect(watched.map(11, 11, true)).toEqual({ start: 16, end: 16 });
    expect(watched.map(11, 11, false)).toEqual({ start: 15, end: 15 });
  });

  it("maps sequential remote deletions and refuses overlapping edits, including carets inside deletions", () => {
    const { change, text, watch } = remoteRows();
    const watched = watch();
    change(() => { text().delete(0, 2); });
    expect(watched.map(6, 11, true)).toEqual({ start: 4, end: 9 });
    change(() => { text().delete(3, 3); });
    expect(watched.map(6, 11, true)).toBeNull();
    expect(watched.map(6, 11, false)).toEqual({ start: 3, end: 6 });
    expect(watched.map(6, 6, true)).toBeNull();
    expect(watched.map(6, 6, false)).toEqual({ start: 3, end: 3 });
  });

  it("handles multi-part remote deltas in UTF-16 coordinates", () => {
    const { client, row, change, text, watch } = remoteRows("ab world cd");
    const watched = watch();
    change(() => {
      text().insert(0, "😀");
      text().delete(3, 1);
      text().insert(9, "!");
    });
    expect(findDraftRowText(client.doc, row)?.toJSON()).toBe("😀a world! cd");
    expect(watched.map(3, 8, true)).toEqual({ start: 4, end: 9 });
    change(() => { text().insert(6, "🚀"); });
    expect(watched.map(3, 8, true)).toBeNull();
    expect(watched.map(3, 8, false)).toEqual({ start: 4, end: 11 });
  });

  it("rejects a replaced Y.Text even when its visible string is identical", () => {
    const { client, row, change, text, watch } = remoteRows();
    const watched = watch();
    const original = findDraftRowText(client.doc, row);
    change(() => {
      (text().parent as Y.Map<unknown>).set("text", new Y.Text("hello world"));
    });
    expect(findDraftRowText(client.doc, row)?.toJSON()).toBe("hello world");
    expect(findDraftRowText(client.doc, row)).not.toBe(original);
    expect(watched.map(0, 5, true)).toBeNull();
    expect(watched.map(0, 5, false)).toBeNull();
  });

  it.each(["deleted", "stashed"])("rejects a %s row after remote structural change", (action) => {
    const { client, peer, row, change, watch } = remoteRows();
    const watched = watch();
    change(() => {
      const before = readRoot(peer);
      const document = structuredClone(before.document) as unknown as ScriptDocumentV2;
      if (action === "stashed") {
        const parked = applyRowEditV2(document, 0, { kind: "stash_rows", rowIds: [row], bundleId: randomUUID() });
        expect(parked.ok).toBe(true);
        applyRootChange(peer, before, { ...before, document: parked.document as unknown as JsonObject });
      } else {
        document.activeDraft.blocks = document.activeDraft.blocks.filter((block) => block.id !== row);
        applyRootChange(peer, before, { ...before, document: document as unknown as JsonObject });
      }
    });
    expect(findDraftRowText(client.doc, row)).toBeUndefined();
    expect(watchDraftRowText(client, row, "hello world")).toBeNull();
    expect(watched.map(0, 5, true)).toBeNull();
    expect(watched.map(0, 5, false)).toBeNull();
  });

  it("unobserves on close, without collecting subsequent remote changes", () => {
    const { client, row, change, text } = remoteRows();
    const watched = watchDraftRowText(client, row, "hello world")!;
    watched.close();
    change(() => { text().insert(0, "hi "); });
    expect(findDraftRowText(client.doc, row)?.toJSON()).toBe("hi hello world");
    expect(watched.changed).toBe(false);
  });
});
