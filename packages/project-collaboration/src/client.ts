import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { toBase64 } from "lib0/buffer";
import * as awarenessProtocol from "y-protocols/awareness";
import * as Y from "yjs";

import { decodeMessage, encodeMessage, type Message, type RosterEntry } from "./protocol.js";
import type { AcceptedEdit, LiveStatus } from "./service.js";
import { applyRootChange, carryRestoredTokenIds, findDraftRowText, guardRemoval, lostAppendAnchor, overlappingJoin, readRoot, ROOT_KEY, undoRemovalRow, type DraftTextEdit, type JsonObject, type RestoredItems } from "./tree.js";

/** The five states the editor shows (product spec 6.8). */
export type SyncState = "offline" | "local changes" | "syncing" | "synced" | "sync failed";

export interface ClientTransport {
  send(bytes: Uint8Array): void;
  close(): void;
}

export interface ClientOptions {
  /** Typing within this many milliseconds is undone as one step. Default 500. */
  undoCaptureMs?: number;
  /** The browser supplies a durable store scoped to the current account and project. */
  restoreDraftStore?: RestoreDraftStore;
  /** A lock is about to take hold: resolve once everything typed so far is in the document. */
  beforeLock?: () => Promise<void> | void;
}

export interface RetainedRestoreDraft {
  id: string;
  /** Why it was kept. Absent for a Restore. A refused update cannot be replayed. */
  reason?: "script_locked" | "update_refused";
  /** The edit generation and last known shared revision of the local draft. */
  restoreRevision: number;
  basis?: Pick<LiveStatus, "documentRevision" | "liveSequence">;
  /** Local Draft, Ideas and Extras as they were before seeing the Restore or the lock. */
  root: JsonObject;
}

/** Local draft reads are independent of the live document's server-sync state. */
export type RestoreDraftReadState = "idle" | "loading" | "ready" | "failed";

export interface RestoreDraftStore {
  load(): RetainedRestoreDraft[] | Promise<RetainedRestoreDraft[]>;
  save(draft: RetainedRestoreDraft): void | Promise<void>;
}

const REMOTE = "remote";

function canDeleteUndoItem(doc: Y.Doc, item: Y.Item): boolean {
  if (item.deleted || item.parentSub !== "version" || !(item.parent instanceof Y.Map)) {
    return true;
  }
  const document: unknown = doc.getMap(ROOT_KEY).get("document");
  if (!(document instanceof Y.Map)) return true;
  const draft: unknown = document.get("activeDraft");
  if (!(draft instanceof Y.Map)) return true;
  const blocks: unknown = draft.get("blocks");
  if (!(blocks instanceof Y.Map) || item.parent.parent !== blocks) return true;
  const row = item.parent as Y.Map<unknown>;
  const id = row.get("id");
  if (typeof id !== "string" || blocks.get(id) !== row) return true;
  const version = row.get("version");
  // For a surviving direct row version, normal redo has already tried to
  // restore the previous value. If a remote conflict prevented restoration,
  // don't delete the last valid bookkeeping value (#907/#952).
  // The row entity itself can still be removed by Undo.
  return !(typeof version === "number" && Number.isSafeInteger(version) && version > 0);
}

function base64ToBytes(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

/**
 * One person's copy of a project's shared document. Offline edits merge on
 * reconnect within the same Restore generation.
 */
export class CollaborationClient {
  status: LiveStatus | undefined;
  acceptedEdit: AcceptedEdit | undefined;
  actorId: string | undefined;
  canEdit = false;
  roster: RosterEntry[] = [];
  /** Why the last change was not stored, when the state is `sync failed`. */
  failure: string | undefined;

  private readonly origin = {};
  private readonly carryOrigin = {};
  /** Edits from an earlier visit: sent like new ones, but not this session's to undo. */
  private readonly earlierOrigin = {};
  private readonly listeners = new Set<() => void>();
  private shared: ReturnType<CollaborationClient["createDocument"]>;
  private readonly drafts: RetainedRestoreDraft[] = [];
  private draftReadState: RestoreDraftReadState = "idle";
  /** A waiter belongs to this live document, not its replacement after retention. */
  private syncGeneration: { refusal?: "restore_epoch_mismatch" | "script_locked" | "update_refused" } = {};
  private readonly joins = new WeakMap<object, { id: string; text: string }>();
  private standaloneUndo: { seq: number; before: Uint8Array } | undefined;
  private deferredConflict: Uint8Array | undefined;
  private pendingDraft: RetainedRestoreDraft | undefined;
  private pendingDraftMissedRestore = false;
  private refusedByLock = 0;
  private refusedUpdates = 0;
  private lockAsked = false;
  private finishing = false;
  private keptOfflineDraft = false;
  private savingDraft = false;
  private destroyed = false;
  /** Generation of the document we have applied, even if a newer greeting arrived. */
  private restoreRevision = 0;
  private draftBasis: RetainedRestoreDraft["basis"];
  private transport: ClientTransport | undefined;
  private loaded = false;
  private handshaken = false;
  private awaitingRemoteStatus = false;
  private localSeq = 0;
  private ackedSeq = 0;
  private batch: Uint8Array[] = [];
  /** Set when the server refused something: the next send carries everything it lacks. */
  private resend = false;
  private batching = false;

  constructor(private readonly options: ClientOptions = {}) {
    this.shared = this.createDocument();
    if (options.restoreDraftStore) void this.loadRestoreDrafts(options.restoreDraftStore);
  }

  get doc(): Y.Doc { return this.shared.doc; }
  get awareness(): awarenessProtocol.Awareness { return this.shared.awareness; }
  /** Undo and redo cover only this person's own changes in this session. */
  get undoManager(): Y.UndoManager { return this.shared.undoManager; }
  get retainedRestoreDrafts(): readonly RetainedRestoreDraft[] { return this.drafts; }
  get restoreDraftReadState(): RestoreDraftReadState { return this.draftReadState; }
  /**
   * This client has just kept a draft because a checkpoint was restored while it
   * was offline. Drafts loaded from an earlier session do not count, nor does a
   * Restore that landed while connected. Stays true for the client's lifetime.
   */
  get hasKeptOfflineRestoreDraft(): boolean { return this.keptOfflineDraft; }
  get hasPendingRestoreDraft(): boolean { return this.pendingDraft !== undefined; }
  /** The client has a shared document available for changes, including ordinary offline edits. */
  get isDocumentReady(): boolean { return this.loaded && !this.pendingDraft; }

  /** Retry only the retained-draft read, without sending edits or reconnecting. */
  retryRestoreDraftLoad(): void {
    if (this.draftReadState === "failed" && this.options.restoreDraftStore) {
      void this.loadRestoreDrafts(this.options.restoreDraftStore);
    }
  }

  private async loadRestoreDrafts(store: RestoreDraftStore): Promise<void> {
    if (this.destroyed || this.draftReadState === "loading") return;
    this.draftReadState = "loading";
    this.notify();
    // Even a synchronous store failure becomes observable after construction.
    await Promise.resolve();
    if (this.destroyed) return;
    let saved: RetainedRestoreDraft[];
    try {
      saved = await store.load();
    } catch {
      if (this.destroyed) return;
      this.draftReadState = "failed";
      this.notify();
      return;
    }
    if (this.destroyed) return;
    const current = new Set(this.drafts.map((draft) => draft.id));
    this.drafts.unshift(...saved.filter((draft) => {
      if (current.has(draft.id)) return false;
      current.add(draft.id);
      return true;
    }));
    this.draftReadState = "ready";
    this.notify();
  }

  private createDocument() {
    const doc = new Y.Doc();
    const awareness = new awarenessProtocol.Awareness(doc);
    const removedRows: string[] = [];
    const undoManager = new Y.UndoManager(doc.getMap(ROOT_KEY), {
      trackedOrigins: new Set([this.origin]),
      captureTimeout: this.options.undoCaptureMs ?? 500,
      // Keep Yjs's default peer-map protection; only preserve a surviving
      // required Draft row version if ordinary replay cannot restore it.
      deleteFilter: (item) => {
        const rowId = undoRemovalRow(doc, item);
        if (rowId) removedRows.push(rowId);
        return canDeleteUndoItem(doc, item);
      },
    });
    // Not tracked: carrying IDs must neither become an Undo step nor drop the Redo stack.
    undoManager.on("stack-item-popped", ({ stackItem }: { stackItem: { deletions: RestoredItems } }) => {
      // The receipt and the Undo/Redo update travel in the same microtask batch.
      if (removedRows.length) guardRemoval(doc, removedRows.splice(0));
      // Redo creates a fresh stack item. Keep the Join destination for
      // another Undo, including after the editor has gone offline.
      const joined = this.joins.get(stackItem);
      const opposite = (undoManager.undoing ? undoManager.redoStack : undoManager.undoStack).at(-1);
      if (joined && opposite) this.joins.set(opposite, joined);
      carryRestoredTokenIds(doc, stackItem.deletions, this.carryOrigin);
    });
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) {
        // A deletion can change the tree without changing its state vector.
        if (this.handshaken) this.awaitingRemoteStatus = true;
        return;
      }
      this.localSeq += 1;
      if (this.pendingDraft) return;
      this.failure = undefined;
      if (this.transport) {
        this.batch.push(update);
        if (!this.batching) {
          this.batching = true;
          queueMicrotask(() => { this.batching = false; this.sendBatch(); });
        }
      }
      this.notify();
    });
    awareness.on("update", (changes: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin !== "local") return;
      this.send({ type: "awareness", update: awarenessProtocol.encodeAwarenessUpdate(awareness,
        [...changes.added, ...changes.updated, ...changes.removed]) });
    });
    return { doc, awareness, undoManager };
  }

  get state(): SyncState {
    if (!this.transport) return "offline";
    if (this.failure !== undefined) return "sync failed";
    if (!this.handshaken) return "syncing";
    if (this.batch.length) return "local changes";
    return this.ackedSeq >= this.localSeq ? "synced" : "syncing";
  }

  /** The current transport has successfully applied its first document update. */
  get hasCompletedHandshake(): boolean {
    return this.transport !== undefined && this.handshaken;
  }

  /** True when the visible tree agrees with its accepted collaboration status. */
  get hasAcknowledgedDocument(): boolean {
    return this.state === "synced" && !this.awaitingRemoteStatus && this.status !== undefined &&
      (this.status.restoreRevision ?? 0) === this.restoreRevision &&
      toBase64(Y.encodeStateVector(this.doc)) === this.status.stateVector;
  }

  /** How many times this client has kept a draft because the script was locked first. Earlier sessions do not count. */
  get lockRefusals(): number { return this.refusedByLock; }

  /** Permanently refused updates retained for copying, not for replay. */
  get updateRefusals(): number { return this.refusedUpdates; }

  /** The script is locked, or is about to be, and this person may not change it. */
  get lockedOut(): boolean { return this.finishing || (this.status?.scriptLock !== undefined && !this.canEdit); }

  private async finishBeforeLock(): Promise<void> {
    const transport = this.transport;
    try { await this.options.beforeLock?.(); } catch { /* What is not in the document yet cannot be waited for. */ }
    // The host stopped waiting, or the connection is another one now.
    if (this.destroyed || !this.lockAsked || !transport || this.transport !== transport) return;
    this.finishing = true;
    this.sendBatch();
    this.send({ type: "lockReady" });
    this.notify();
  }

  /** True while this person has changes the server has not yet stored. */
  get hasUnsyncedChanges(): boolean { return this.ackedSeq < this.localSeq; }

  /** This person's changes so far, and how many of them the server has stored. */
  get changeCount(): number { return this.localSeq; }
  get storedChangeCount(): number { return this.ackedSeq; }

  /** Check a change that added local Yjs structs against the durably stored live head. */
  watchStoredChange(): () => boolean {
    const doc = this.doc, clientId = doc.clientID, revision = this.restoreRevision;
    const clock = Y.getState(doc.store, clientId);
    return () => {
      const status = this.status;
      return this.doc === doc && this.hasCompletedHandshake && !this.awaitingRemoteStatus && status !== undefined &&
        (status.restoreRevision ?? 0) === revision && clock > 0 &&
        (Y.decodeStateVector(base64ToBytes(status.stateVector)).get(clientId) ?? 0) >= clock;
    };
  }

  /** Everything changed here that the server has not stored, for `adopt` on a later visit. */
  unsentUpdate(): { update: Uint8Array; restoreRevision: number } | undefined {
    if (!this.hasUnsyncedChanges || !this.isDocumentReady) return undefined;
    return { restoreRevision: this.restoreRevision, update: Y.encodeStateAsUpdate(this.doc,
      this.status && (this.status.restoreRevision ?? 0) === this.restoreRevision ? base64ToBytes(this.status.stateVector) : undefined) };
  }

  /**
   * Take back what `unsentUpdate` kept. It merges and is sent as an edit made while disconnected
   * would be; taking it twice, or after the server stored it, changes nothing. False if a
   * checkpoint was restored since: those edits have no place in this document.
   */
  adopt({ update, restoreRevision }: { update: Uint8Array; restoreRevision: number }): boolean {
    if (!this.isDocumentReady || restoreRevision !== this.restoreRevision || lostAppendAnchor(this.doc, Y.decodeUpdate(update))) return false;
    Y.applyUpdate(this.doc, update, this.earlierOrigin);
    return true;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private send(message: Message): void {
    try { this.transport?.send(encodeMessage(message)); } catch { /* the close handler reports it */ }
  }

  private sendUpdate(update: Uint8Array): void {
    if (this.pendingDraft) return;
    this.send({ type: "clientUpdate", seq: this.localSeq, update, restoreRevision: this.restoreRevision });
  }

  private sendBatch(): void {
    if (!this.transport || !this.handshaken || !this.batch.length || this.pendingDraft) return;
    const known = this.resend && this.status ? base64ToBytes(this.status.stateVector) : undefined;
    const update = known ? Y.encodeStateAsUpdate(this.doc, known)
      : this.batch.length === 1 ? this.batch[0]! : Y.mergeUpdates(this.batch);
    this.batch = [];
    this.resend = false;
    this.sendUpdate(update);
    this.notify();
  }

  /** A connection is open. The server speaks first. */
  attach(transport: ClientTransport): void {
    this.transport = transport;
    this.handshaken = false;
    this.awaitingRemoteStatus = false;
    if (!this.pendingDraft) this.failure = undefined;
    const presence = this.awareness.getLocalState();
    if (presence !== null) this.awareness.setLocalState(presence);
    this.notify();
  }

  /** The connection is gone. Local changes are kept for the next one. */
  detached(): void {
    if (!this.transport) return;
    this.transport = undefined;
    this.deferredConflict = undefined;
    this.handshaken = false;
    this.lockAsked = this.finishing = false;
    this.batch = [];
    const others = [...this.awareness.meta.keys()].filter((id) => id !== this.doc.clientID);
    awarenessProtocol.removeAwarenessStates(this.awareness, others, REMOTE);
    for (const id of others) this.awareness.meta.delete(id);
    this.roster = [];
    this.acceptedEdit = undefined;
    this.notify();
  }

  disconnect(): void {
    const transport = this.transport;
    this.detached();
    try { transport?.close(); } catch { /* already closed */ }
  }

  private recordDraftBasis(): void {
    const status = this.status;
    if (this.loaded && status && (status.restoreRevision ?? 0) === this.restoreRevision) {
      this.draftBasis = { documentRevision: status.documentRevision, liveSequence: status.liveSequence };
    }
  }

  private retainRestoreDraft(reason?: RetainedRestoreDraft["reason"]): void {
    if (this.pendingDraft) return;
    const draft: RetainedRestoreDraft = { id: crypto.randomUUID(), restoreRevision: this.restoreRevision, root: this.read(),
      ...(reason && { reason }),
      ...(this.draftBasis && { basis: this.draftBasis }) };
    this.drafts.push(draft);
    this.pendingDraft = draft;
    this.syncGeneration.refusal = reason ?? "restore_epoch_mismatch";
    if (reason === "script_locked") this.refusedByLock += 1;
    if (reason === "update_refused") this.refusedUpdates += 1;
    // Before this connection's first document update, the Restore was missed while away.
    this.pendingDraftMissedRestore = !this.handshaken && !reason;
    void this.saveRestoreDraft();
  }

  private async saveRestoreDraft(): Promise<void> {
    if (!this.pendingDraft || this.savingDraft) return;
    this.savingDraft = true;
    try {
      await this.options.restoreDraftStore?.save(this.pendingDraft);
    } catch {
      // Keep the draft and the old document in memory if browser storage is full or unavailable.
      this.failure = "restore_draft_storage_failed";
      if (!this.destroyed) this.notify();
      return;
    } finally {
      this.savingDraft = false;
    }
    if (this.destroyed) return;
    this.pendingDraft = undefined;
    if (this.pendingDraftMissedRestore) this.keptOfflineDraft = true;
    this.reloadAcceptedHead();
  }

  private reloadAcceptedHead(beforeUndo?: Uint8Array): void {
    this.standaloneUndo = undefined;
    this.failure = undefined;
    this.resend = false;
    this.loaded = false;
    this.localSeq = this.ackedSeq = 0;
    this.syncGeneration = {};
    if (!beforeUndo) this.restoreRevision = 0;
    this.draftBasis = undefined;
    const previous = this.shared;
    const presence = previous.awareness.getLocalState();
    this.shared = this.createDocument();
    if (beforeUndo) {
      // Stack items refer to Yjs IDs, including deleted text that the host
      // may already have collected. Keep it while loading the accepted base.
      this.doc.gc = false;
      Y.applyUpdate(this.doc, beforeUndo, REMOTE);
      this.doc.gc = true;
      this.undoManager.undoStack = previous.undoManager.undoStack.slice();
    }
    const connected = this.transport !== undefined;
    this.disconnect();
    previous.undoManager.destroy();
    previous.awareness.destroy();
    previous.doc.destroy();
    this.awareness.setLocalState(presence);
    if (!connected) this.notify();
  }

  receive(bytes: Uint8Array): void {
    if (!this.transport) return;
    const message = decodeMessage(bytes);
    if (!message) return;
    if (message.type === "stateVector") {
      const request: Message = { type: "stateVector", stateVector: Y.encodeStateVector(this.doc) };
      const missedRestore = (message.restoreRevision ?? 0) > this.restoreRevision;
      if (!missedRestore) this.send(request);
      this.batch = [];
      this.resend = false;
      if (this.hasUnsyncedChanges && !this.pendingDraft) {
        const pending = Y.encodeStateAsUpdate(this.doc, message.stateVector);
        // Wait for the matching head before sending edits anchored in offline text.
        if (missedRestore) this.sendUpdate(pending);
        else this.batch.push(pending);
      }
      // On a missed Restore, let the service refuse the edit before the new
      // document arrives. Keep normal handshakes state-read-first.
      if (missedRestore) this.send(request);
    } else if (message.type === "update") {
      if (this.pendingDraft) return;
      const revision = message.restoreRevision ?? 0;
      if (revision < this.restoreRevision) return;
      if (revision > this.restoreRevision) {
        if (this.hasUnsyncedChanges) {
          // Restore can arrive as a broadcast while a local edit is in flight.
          // Preserve the local draft before applying any bytes from the new head.
          this.retainRestoreDraft();
          this.notify();
          return;
        }
        this.undoManager.clear();
        this.restoreRevision = revision;
      }
      if (this.deferredConflict) {
        this.deferredConflict = Y.mergeUpdates([this.deferredConflict, message.update]);
        return;
      }
      if (this.hasUnsyncedChanges) {
        const incoming = Y.decodeUpdate(message.update);
        const pending = this.handshaken ? this.unsentUpdate() : undefined;
        const pendingUpdates = pending ? [pending.update] : this.batch;
        if (pendingUpdates.some(update => overlappingJoin(this.doc, Y.decodeUpdate(update), incoming))) {
          // Submit the original offline version without applying the peer's
          // overlapping copy. On refusal, the retained draft must be the
          // writer's own version, not a partially merged double paragraph.
          this.deferredConflict = message.update;
          if (!this.handshaken) {
            this.handshaken = true;
            this.sendBatch();
          }
          return;
        }
        if (incoming.ds.clients.size && incoming.structs.some(item => item instanceof Y.Item && (item.parent as unknown) === "vera-splits")) {
          if (pending && lostAppendAnchor(this.doc, Y.decodeUpdate(pending.update), incoming)) {
            // Keep typing on the original line until the server decides. A
            // refusal must retain even keys typed while its reply was in flight.
            this.deferredConflict = message.update;
            return;
          } else if (!this.handshaken && this.batch.some(update => lostAppendAnchor(this.doc, Y.decodeUpdate(update), incoming))) {
            this.retainRestoreDraft("update_refused");
            this.notify();
            return;
          }
        }
      }
      Y.applyUpdate(this.doc, message.update, REMOTE);
      this.loaded = true;
      this.handshaken = true;
      this.recordDraftBasis();
      this.sendBatch();
    } else if (message.type === "awareness") {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, message.update, REMOTE);
    } else if (message.type === "status") {
      this.ackedSeq = Math.max(this.ackedSeq, message.body.ackedSeq);
      if (this.standaloneUndo && this.ackedSeq >= this.standaloneUndo.seq) this.standaloneUndo = undefined;
      if (!this.hasUnsyncedChanges && this.deferredConflict) {
        Y.applyUpdate(this.doc, this.deferredConflict, REMOTE);
        this.deferredConflict = undefined;
      }
      if (this.status && message.body.status.liveSequence < this.status.liveSequence) return;
      this.status = message.body.status;
      this.acceptedEdit = message.body.acceptedEdit;
      this.awaitingRemoteStatus = false;
      this.actorId = message.body.actorId;
      this.canEdit = message.body.canEdit;
      this.recordDraftBasis();
    } else if (message.type === "refused") {
      if (message.body.seq <= this.ackedSeq || this.pendingDraft) return;
      if (message.body.code === "restore_epoch_mismatch") this.retainRestoreDraft();
      // Sending it again after an unlock would surprise everyone, so it is only kept to copy.
      else if (message.body.code === "script_locked") this.retainRestoreDraft("script_locked");
      else if (message.body.code === "update_refused" && message.body.seq === this.standaloneUndo?.seq &&
          this.localSeq === this.standaloneUndo.seq) {
        // Only the rejected Undo was pending. No new writing needs a copy prompt.
        this.syncGeneration.refusal = "update_refused";
        this.reloadAcceptedHead(this.standaloneUndo.before);
      }
      else if (message.body.code === "update_refused") {
        // A rejected Yjs update cannot be removed from the local document or
        // safely included in a later diff. Keep the unaccepted draft (including
        // any edits already in flight) before reconnecting to the accepted head.
        this.failure = message.body.code;
        this.retainRestoreDraft("update_refused");
      }
      else {
        this.failure = message.body.code;
        this.resend = true;
      }
    } else if (message.type === "lockPending") {
      this.lockAsked = message.body.pending;
      if (this.lockAsked) { void this.finishBeforeLock(); return; }
      this.finishing = false;
    } else if (message.type === "roster") {
      this.roster = message.body;
    }
    this.notify();
  }

  /** The shared document as plain JSON: `{ document, ideas }`. */
  read(): JsonObject {
    return readRoot(this.doc);
  }

  /**
   * Edit the shared document. `mutate` receives a private copy of the JSON and
   * changes it in place; only the difference is applied, so text edits merge
   * character by character with what other people are typing.
   */
  change(mutate: (root: JsonObject) => void, draftEdit?: DraftTextEdit): void {
    if (this.pendingDraft) throw new Error("The retained Restore draft could not be stored.");
    if (!this.loaded) throw new Error("The shared document has not been loaded yet.");
    const before = this.read();
    const after = structuredClone(before);
    mutate(after);
    this.doc.transact(() => { applyRootChange(this.doc, before, after, draftEdit); }, this.origin);
    // Plain client Undo has no editor history entry. Remember the destination
    // of a whole-row Join by the token that moved out of the removed row.
    const old = (before.document as unknown as ScriptDocumentV2)?.activeDraft?.blocks;
    const next = (after.document as unknown as ScriptDocumentV2)?.activeDraft?.blocks;
    const step = this.undoManager.undoStack.at(-1);
    if (!step || !old || !next || next.length !== old.length - 1) return;
    const remaining = new Set(next.map(row => row.id));
    const source = old.find(row => !remaining.has(row.id));
    const token = source?.type === "narration" && source.tokens[0]?.id;
    if (!token) return;
    for (const row of next) {
      if (row.type === "narration" && row.tokens.some(word => word.id === token)) {
        this.joins.set(step, { id: row.id, text: row.text });
        break;
      }
    }
  }

  /** Send again whatever the server refused (for example after a brief outage). */
  retry(): void {
    if (this.pendingDraft) {
      this.failure = undefined;
      this.notify();
      void this.saveRestoreDraft();
      return;
    }
    if (!this.transport || !this.handshaken || !this.resend || !this.status) return;
    this.failure = undefined;
    this.resend = false;
    this.sendUpdate(Y.encodeStateAsUpdate(this.doc, base64ToBytes(this.status.stateVector)));
    this.notify();
  }

  /** The Undo and its guard must travel in the same microtask batch. */
  undoJoin(rowId: string): boolean {
    if (this.pendingDraft) return false;
    const before = !this.hasUnsyncedChanges ? Y.encodeStateAsUpdate(this.doc) : undefined;
    this.sendBatch();
    const step = this.undoManager.undo();
    if (!step) return false;
    guardRemoval(this.doc, [rowId]);
    if (before) this.standaloneUndo = { seq: this.localSeq, before };
    this.sendBatch();
    return true;
  }

  undo(): void {
    if (this.pendingDraft) return;
    const stack = this.undoManager.undoStack;
    const step = stack.at(-1);
    const joined = step && this.joins.get(step);
    if (!joined) this.undoManager.undo();
    else if (findDraftRowText(this.doc, joined.id)?.toJSON() !== joined.text) stack.pop();
    else this.undoJoin(joined.id);
  }
  redo(): void { if (!this.pendingDraft) this.undoManager.redo(); }

  /** Publish this person's presence (cursor, selected row, ...). Never saved. */
  setPresence(state: JsonObject | null): void {
    this.awareness.setLocalState(state);
  }

  /** Resolves once everything changed here is durably stored; rejects if the server refused it. */
  whenSynced(): Promise<void> {
    const generation = this.syncGeneration;
    return new Promise((resolve, reject) => {
      const check = (): boolean => {
        if (generation.refusal) { stop(); reject(new Error(generation.refusal)); return true; }
        const state = this.state;
        if (state === "synced") { stop(); resolve(); return true; }
        if (state === "sync failed") { stop(); reject(new Error(this.failure ?? "sync failed")); return true; }
        return false;
      };
      const stop = this.onChange(() => { check(); });
      check();
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.disconnect();
    this.undoManager.destroy();
    this.awareness.destroy();
    this.doc.destroy();
  }
}
