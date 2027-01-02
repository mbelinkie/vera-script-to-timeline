import { Buffer } from "node:buffer";

import type { PrincipalRef } from "@vera/contracts";
import { validateScriptDocumentV2, type CommentAnchorV2 } from "@vera/contracts/authoring-v2";
import { sha256CanonicalJson } from "@vera/contracts/compiler-core";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import {
  canPerformProjectAction,
  ProjectAuthError,
  ProjectSerializationConflictError,
  type ProjectAuthorizationService,
  type ProjectDecision,
  type ScriptLock,
  type SqlClient,
  type SqlPool,
} from "@vera/project-authorization";
import {
  checkedDocument,
  completeStashReturns,
  ProjectDocumentError,
  ProjectDocumentInputError,
  requireUuid,
  type ProjectDocumentService,
  type SavedHeadBasis,
} from "@vera/project-documents";
import * as Y from "yjs";

import { captureLiveCommentAnchor, commentDocument } from "./comment-selection.js";

import {
  applyRootChange, characterKey, discardRepeatedJoin, prepareJoinCopies, findDraftRowText, lostAppendAnchor, splitConflictsWithAccepted, needsRowUpgrade, observeDraftRowEdit, readRoot, sameJson, seedRoot, checkRowRemovals, upgradeRows,
  type JsonObject,
} from "./tree.js";

/** `current`: the saved script holds the live text. `pending`: not written yet. `unstorable`: the merge cannot be saved as a script. */
export type Materialization = "current" | "pending" | "unstorable";

export interface LiveDiagnostic { code: string; message: string; blockId?: string }

export interface LiveStatus {
  projectId: string;
  /** Server order of accepted changes. */
  liveSequence: number;
  /** Base64 Yjs state vector of everything the server has durably accepted. */
  stateVector: string;
  /** Newest saved script revision. This is the only thing a build may freeze. */
  documentRevision: number;
  /** Digest of that exact saved revision, not of the pending live text. */
  documentDigest?: string;
  ideasRevision: number;
  /** Latest Restore's saved revision. Its absence denotes the initial edit generation. */
  restoreRevision?: number;
  materialization: Materialization;
  /** True only when the saved revision holds the live text and passes script validation. */
  buildable: boolean;
  diagnostics: LiveDiagnostic[];
  /** Present while only a Producer may change the script (#2046). */
  scriptLock?: ScriptLock;
}

export interface LiveEvent {
  status: LiveStatus;
  /** Yjs updates accepted in this step, in order. Absent when only the status changed. */
  updates: Uint8Array[];
  /** Opaque tag of whoever sent a change in this step, and which update was theirs. */
  source?: unknown;
  sourceUpdate?: Uint8Array;
  acceptedEdit?: AcceptedEdit;
}

export interface AcceptedEdit { actorId: string; rowId: string }

export type LiveAuthority = Readonly<Pick<ProjectDecision,
  "membershipVersion" | "admissionGeneration" | "role" | "archived">>;

export interface LiveSession {
  authority?: LiveAuthority;
  actorId: string;
  /** The person has an editing role. A lock is separate: see `status.scriptLock` and `mayLock`. */
  canEdit: boolean;
  /** A Producer: may turn the lock on or off, and may edit while it is on. */
  mayLock: boolean;
  writeSessionId?: string;
  status: LiveStatus;
}

export interface LiveHistoryEntry {
  liveSequence: number;
  actorId: string;
  origin: "seed" | "client" | "document_save";
  createdAt: string;
}

/** Rolls back a save its caller turned out not to want. */
class UnwantedSave extends Error {
  constructor(readonly status: LiveStatus) { super("unwanted_save"); }
}

export class CollaborationError extends Error {
  override readonly name = "CollaborationError";
  constructor(readonly code: "update_refused" | "update_too_large" | "client_identity_conflict" | "not_found" |
    "restore_epoch_mismatch") {
    super(code);
  }
}

export interface CollaborationOptions {
  /**
   * How long to wait after a change before writing the merged script as a new
   * saved revision. 0 writes it in the same transaction as the change. A delay
   * keeps revision history from growing with every keystroke; `flush` writes
   * immediately whenever something needs the saved script to be current.
   */
  materializeDelayMs?: number;
  maxUpdateBytes?: number;
  onProducerScriptEdit?: (db: SqlClient, projectId: string, actor: string) => Promise<void>;
  /** Required for shared background work; the startup lease covers final drain. */
  materializerAdmission?: () => Promise<{ release(): Promise<void> }>;
  onMaterializerUncertain?: () => void;
}

interface Room {
  doc: Y.Doc;
  liveSequence: number;
  documentRevision: number;
  documentDigest?: string;
  ideasRevision: number;
  materializedSequence: number;
  restoreRevision: number | undefined;
  materialization: Materialization;
  diagnostics: LiveDiagnostic[];
  lastActor: string;
  /** The version of the lock row that `scriptLock` was read from. */
  lockVersion?: number;
  scriptLock?: ScriptLock;
}

interface HeadRow {
  live_sequence: string;
  state_base64: string;
  document_revision: string;
  ideas_revision: string;
  materialized_sequence: string;
  restore_revision: string | null;
  materialization: Materialization;
  diagnostics_json: string;
  last_actor_id: string;
  lock_version: number;
}

const LIVE_FIELDS = ["liveHeadSequence", "liveStateVector", "liveContentHash"] as const;
const MAX_DIAGNOSTICS = 20;

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const fromBase64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "base64"));

/** The collaboration-owned bookkeeping fields are not script content. */
/** A row with words leaves Draft. Comments on them, and a returned Stash copy, are
 * checked against its live characters, so save it before the head loses them. */
function removesWords(previous: unknown, next: unknown): boolean {
  const before = (previous as Partial<ScriptDocumentV2> | null)?.activeDraft?.blocks;
  const after = (next as Partial<ScriptDocumentV2> | null)?.activeDraft?.blocks;
  if (!Array.isArray(before) || !Array.isArray(after)) return false;
  const kept = new Set(after.map(block => block?.id));
  return before.some(block => block?.type === "narration" && !kept.has(block.id));
}

function withoutLiveFields(document: unknown): JsonObject {
  const copy = { ...(document as JsonObject) };
  for (const field of LIVE_FIELDS) delete copy[field];
  return copy;
}

function diagnosticsFor(document: unknown): LiveDiagnostic[] {
  return validateScriptDocumentV2(document).diagnostics.slice(0, MAX_DIAGNOSTICS)
    .map(({ code, message, blockId }) => ({ code, message, ...(blockId ? { blockId } : {}) }));
}

function isSerializationConflict(error: unknown): boolean {
  if (error instanceof ProjectSerializationConflictError) return true;
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return code === "40001" || code === "40P01";
}

function userId(principal: PrincipalRef): string {
  if (principal.principalKind !== "user") throw new ProjectAuthError("action_not_allowed", 403);
  return requireUuid(principal.principalId);
}

/**
 * One shared Yjs document per project, saved beside the existing script store.
 *
 * The saved script (`stt_document_heads`) stays the truth every other feature
 * reads. The Yjs state is the merge machinery: every accepted change is logged
 * with its author, and the merged result is written back as an ordinary
 * script revision. Whole-document saves made outside this service are folded
 * into the Yjs state as a three-way merge before the next change is applied.
 */
export class ProjectCollaborationService {
  private readonly rooms = new Map<string, Room>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly listeners = new Map<string, Set<(event: LiveEvent) => void>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Projects this process knows have live text not yet in the saved script. */
  private readonly waiting = new Set<string>();
  private readonly delay: number;
  private readonly maxUpdateBytes: number;
  private closing = false;
  private readonly background = new Set<Promise<void>>();
  private readonly materializing = new Set<string>();
  private uncertainMaterialization = false;

  constructor(
    private readonly pool: SqlPool,
    private readonly auth: ProjectAuthorizationService,
    private readonly documents: ProjectDocumentService,
    private readonly options: CollaborationOptions = {},
  ) {
    this.delay = options.materializeDelayMs ?? 0;
    this.maxUpdateBytes = options.maxUpdateBytes ?? 1024 * 1024;
    this.documents.setStashReturnSynchronizer((db, projectId) => this.foldStashReturn(db, projectId));
  }

  get sharedCatalog(): boolean { return this.auth.sharedCatalog; }

  // ---- plumbing ------------------------------------------------------------

  /** One operation at a time per project; a failed operation forgets the in-memory copy. */
  private serial<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(projectId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      try {
        return await work();
      } catch (error) {
        this.rooms.delete(projectId);
        throw error;
      }
    });
    this.chains.set(projectId, next);
    void next.catch(() => undefined).finally(() => {
      if (this.chains.get(projectId) === next) this.chains.delete(projectId);
    });
    return next;
  }

  /** Retry a whole transaction on a serialization conflict, always from the stored state. */
  private async retry<T>(projectId: string, work: () => Promise<T>, attempts = 3, pauseMs = 0): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await work();
      } catch (error) {
        this.rooms.delete(projectId);
        if (attempt >= attempts || !isSerializationConflict(error)) throw error;
        // Growing and uneven, so a stream of other writes leaves a gap to fit into.
        if (pauseMs) await new Promise((resolve) => setTimeout(resolve, Math.random() * pauseMs * Math.min(attempt, 8)));
      }
    }
  }

  private async transaction<T>(work: (db: SqlClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      try {
        const result = await work(db);
        await db.query("COMMIT");
        return result;
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    } finally {
      db.release?.();
    }
  }

  private statusOf(projectId: string, room: Room): LiveStatus {
    return {
      projectId,
      liveSequence: room.liveSequence,
      stateVector: base64(Y.encodeStateVector(room.doc)),
      documentRevision: room.documentRevision,
      ...(room.documentDigest !== undefined && { documentDigest: room.documentDigest }),
      ideasRevision: room.ideasRevision,
      ...(room.restoreRevision !== undefined && { restoreRevision: room.restoreRevision }),
      materialization: room.materialization,
      buildable: room.materialization === "current" && room.diagnostics.length === 0,
      diagnostics: room.diagnostics,
      ...(room.scriptLock && { scriptLock: room.scriptLock }),
    };
  }

  private emit(projectId: string, event: LiveEvent): void {
    for (const listener of this.listeners.get(projectId) ?? []) {
      try { listener(event); } catch { /* one bad listener must not stop the others */ }
    }
  }

  private schedule(projectId: string): void {
    if (this.closing || this.timers.has(projectId) || this.materializing.has(projectId)) return;
    const timer = setTimeout(() => {
      this.timers.delete(projectId);
      if (!this.sharedCatalog) {
        // QA retains its restart-recovery path.
        void this.flush(projectId).catch(() => { this.schedule(projectId); });
        return;
      }
      this.materializing.add(projectId);
      const work = this.runSharedMaterializer(projectId).finally(() => {
        this.background.delete(work);
        this.materializing.delete(projectId);
        if (this.waiting.has(projectId)) this.schedule(projectId);
      });
      this.background.add(work);
      void work.catch(() => undefined);
    }, Math.max(this.delay, 50));
    if (typeof timer === "object") timer.unref();
    this.timers.set(projectId, timer);
  }

  private async runSharedMaterializer(projectId: string): Promise<void> {
    if (this.closing) return;
    if (!this.options.materializerAdmission) {
      this.markMaterializerUncertain();
      return;
    }
    // A refused acquisition starts no DB work. An ambiguous gate write leaves
    // its own durable marker/mutex and cannot be mistaken for a drained gate.
    const lease = await this.options.materializerAdmission().catch(() => undefined);
    if (!lease) return;
    try {
      // A lease acquired before CLOSED is allowed to finish accepted work.
      await this.settleLive(projectId);
    } catch {
      // The edits are in the durable log. Try again later, or at the final
      // drain; one busy database must not stop everyone's editing.
      this.waiting.add(projectId);
    }
    try { await lease.release(); }
    catch (error) {
      this.markMaterializerUncertain();
      throw error;
    }
  }

  /** Save the live text, then read back that the stored rows account for every
   * accepted edit: either in a saved revision, or kept as typed because the
   * merged script cannot be saved yet. Nothing is lost in either case. */
  async settleLive(projectId: string): Promise<void> {
    const status = await this.flush(projectId);
    if (status) await this.verifyMaterialized(status);
    // Nobody has edited this project live, so there is nothing to retry.
    else this.waiting.delete(projectId);
  }

  /** Try a failed save again in the background. */
  retryLive(projectId: string): void {
    this.waiting.add(projectId);
    this.schedule(projectId);
  }

  /** Shared startup: save what an earlier process accepted but did not write. */
  async resumePending(): Promise<void> {
    for (const projectId of await this.unsettled()) this.retryLive(projectId);
  }

  private async unsettled(): Promise<string[]> {
    const db = await this.pool.connect();
    try {
      return (await db.query<{ project_id: string }>(
        "SELECT h.project_id FROM stt_live_heads h WHERE (h.materialization='pending' OR" +
        " (h.materialization='current' AND h.materialized_sequence <> h.live_sequence))" +
        (this.auth.sharedCatalog ? " AND NOT EXISTS (SELECT 1 FROM vera_archived_projects a WHERE a.project_id=h.project_id)" : ""),
      )).rows.map(row => row.project_id);
    } finally { db.release?.(); }
  }

  private markMaterializerUncertain(): void {
    this.uncertainMaterialization = true;
    this.beginDrain();
    this.options.onMaterializerUncertain?.();
  }

  private async verifyMaterialized(status: LiveStatus): Promise<void> {
    const db = await this.pool.connect();
    try {
      if (status.materialization !== "current") {
        const kept = await db.query<{ proven: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM stt_live_heads WHERE project_id=$1 AND live_sequence >= $2" +
          " AND materialization='unstorable') AS proven", [status.projectId, status.liveSequence]);
        if (kept.rows[0]?.proven !== true) throw new Error("Shared materialization readback incomplete");
        return;
      }
      const result = await db.query<{ proven: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM stt_live_heads h JOIN stt_document_heads d USING(project_id)" +
        " LEFT JOIN stt_idea_heads i USING(project_id) WHERE h.project_id=$1" +
        " AND h.materialized_sequence >= $2 AND d.revision >= $3 AND COALESCE(i.revision,0) >= $4" +
        " AND EXISTS (SELECT 1 FROM stt_document_revisions r WHERE r.project_id=h.project_id AND r.revision=$3)" +
        " AND ($4=0 OR EXISTS (SELECT 1 FROM stt_idea_revisions r WHERE r.project_id=h.project_id AND r.revision=$4))) AS proven",
        [status.projectId, status.liveSequence, status.documentRevision, status.ideasRevision]);
      if (result.rows[0]?.proven !== true) throw new Error("Shared materialization readback incomplete");
    } finally { db.release?.(); }
  }

  // ---- storage steps (all inside one caller transaction) ---------------------

  private async log(
    db: SqlClient, projectId: string, room: Room, actor: string,
    origin: LiveHistoryEntry["origin"], update: Uint8Array, clients: readonly number[], folded?: number,
  ): Promise<void> {
    room.liveSequence += 1;
    await db.query(
      "INSERT INTO stt_live_updates(project_id,live_sequence,actor_id,origin,update_base64,document_basis) VALUES($1,$2,$3,$4,$5,$6)",
      [projectId, room.liveSequence, actor, origin, base64(update), origin === "client" ? room.documentRevision : folded ?? null],
    );
    for (const client of clients) {
      await db.query(
        "INSERT INTO stt_live_clients(project_id,yjs_client_id,actor_id,origin,first_live_sequence)" +
          " VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
        [projectId, client, actor, origin, room.liveSequence],
      );
    }
  }

  private async readRestoreRevision(db: SqlClient, projectId: string, revision: number): Promise<number | undefined> {
    const restored = await db.query<{ revision: string | null }>(
      "SELECT max(new_revision)::text AS revision FROM stt_document_restores WHERE project_id=$1 AND new_revision<=$2",
      [projectId, revision],
    );
    const latest = restored.rows[0]?.revision;
    return latest == null ? undefined : Number(latest);
  }

  private async readScriptLock(db: SqlClient, projectId: string, room: Room): Promise<void> {
    const { version, lock } = await this.auth.scriptLockInTransaction(db, projectId);
    room.lockVersion = version;
    if (lock) room.scriptLock = lock;
    else delete room.scriptLock;
  }

  /** The room as stored, creating it from the saved script the first time. */
  private async load(db: SqlClient, projectId: string, create: boolean, useCache = true): Promise<{ room: Room; created: boolean } | null> {
    const stored = await db.query<HeadRow>(
      "SELECT live_sequence::text,state_base64,document_revision::text,ideas_revision::text," +
        "materialized_sequence::text,materialization,diagnostics_json,last_actor_id," +
        " (SELECT max(new_revision)::text FROM stt_document_restores" +
        " WHERE project_id=h.project_id AND new_revision<=h.document_revision) AS restore_revision," +
        " COALESCE((SELECT version FROM vera_script_locks WHERE project_id=h.project_id),0) AS lock_version" +
        " FROM stt_live_heads h WHERE project_id=$1 FOR UPDATE",
      [projectId],
    );
    const row = stored.rows[0];
    if (row) {
      const cached = this.rooms.get(projectId);
      if (useCache && cached && cached.liveSequence === Number(row.live_sequence) &&
          cached.documentRevision === Number(row.document_revision) &&
          cached.ideasRevision === Number(row.ideas_revision) &&
          cached.materialization === row.materialization) {
        if (cached.lockVersion !== Number(row.lock_version)) await this.readScriptLock(db, projectId, cached);
        return { room: cached, created: false };
      }
      const doc = new Y.Doc();
      Y.applyUpdate(doc, fromBase64(row.state_base64));
      const room: Room = {
        doc,
        liveSequence: Number(row.live_sequence),
        documentRevision: Number(row.document_revision),
        ideasRevision: Number(row.ideas_revision),
        materializedSequence: Number(row.materialized_sequence),
        restoreRevision: row.restore_revision === null ? undefined : Number(row.restore_revision),
        materialization: row.materialization,
        diagnostics: JSON.parse(row.diagnostics_json) as LiveDiagnostic[],
        lastActor: row.last_actor_id,
      };
      await this.readScriptLock(db, projectId, room);
      return { room, created: false };
    }
    if (!create) return null;
    const basis = await this.documents.readLiveBasis(db, projectId);
    const doc = new Y.Doc();
    const seed = { document: basis.document, ideas: basis.ideas } as unknown as JsonObject;
    doc.transact(() => { seedRoot(doc, seed); });
    // The shared form must hand back exactly the script it was given, or we
    // would rewrite someone's script just by opening it.
    if (!sameJson(readRoot(doc), seed)) throw new ProjectDocumentInputError("Script cannot be shared losslessly.");
    const room: Room = {
      doc, liveSequence: 0,
      documentRevision: basis.documentRevision, documentDigest: basis.documentDigest, ideasRevision: basis.ideasRevision,
      materializedSequence: 1, materialization: "current",
      restoreRevision: await this.readRestoreRevision(db, projectId, basis.documentRevision),
      diagnostics: diagnosticsFor(basis.document), lastActor: basis.documentUpdatedBy,
    };
    await this.log(db, projectId, room, basis.documentUpdatedBy, "seed", Y.encodeStateAsUpdate(doc), [doc.clientID]);
    await db.query(
      "INSERT INTO stt_live_heads(project_id,live_sequence,state_base64,document_revision,ideas_revision," +
        "materialized_sequence,materialization,diagnostics_json,last_actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [projectId, room.liveSequence, base64(Y.encodeStateAsUpdate(doc)), room.documentRevision,
        room.ideasRevision, room.materializedSequence, room.materialization,
        JSON.stringify(room.diagnostics), room.lastActor],
    );
    await this.readScriptLock(db, projectId, room);
    return { room, created: true };
  }

  /** The document service has already locked the live row, then the saved
   * head. Fold a verified return inside that save. Use a private room so a
   * rollback cannot publish tentative characters through the process cache. */
  private async foldStashReturn(db: SqlClient, projectId: string): Promise<void> {
    const loaded = await this.load(db, projectId, false, false);
    if (!loaded) return;
    const { room } = loaded;
    try {
      await this.reconcile(db, projectId, room, []);
      await this.save(db, projectId, room);
    } finally {
      room.doc.destroy();
    }
  }

  private stashCapture(room: Room, projectId: string, documentRevision: number) {
    return {
      liveSequence: room.liveSequence,
      materialized: room.materialization === "current",
      capture: async (anchor: CommentAnchorV2, documentId: string) =>
        commentDocument(room.doc).id === documentId
          ? await captureLiveCommentAnchor(room.doc, { projectId, documentRevision, liveSequence: room.liveSequence }, anchor)
          : null,
    };
  }

  /**
   * Fold in a script or Ideas save made outside this service (a whole-document
   * save, an Extras operation, a restore, an Idea promotion). Only what that
   * save changed is applied, so live edits made meanwhile are kept.
   */
  private async reconcile(db: SqlClient, projectId: string, room: Room, updates: Uint8Array[]): Promise<void> {
    const basis = await this.documents.readLiveBasis(db, projectId);
    // The same locked saved basis supplies both the revision and digest.
    room.documentDigest = basis.documentDigest;
    const saved = basis.documentRevision !== room.documentRevision || basis.ideasRevision !== room.ideasRevision;
    if (!saved && !needsRowUpgrade(room.doc)) return;
    const old = saved
      ? await this.documents.readLiveRevisions(db, projectId, room.documentRevision, room.ideasRevision)
      : undefined;
    const restoreRevision = basis.documentRevision !== room.documentRevision
      ? await this.readRestoreRevision(db, projectId, basis.documentRevision) : room.restoreRevision;
    // A restore over an unstorable merge replaces the actual live script. A
    // diff from the last saved revision would leave invalid live-only fields
    // (e.g. a dangling Stash entry) in place. Ideas keep their ordinary merge.
    const recovering = room.materialization === "unstorable" && restoreRevision !== room.restoreRevision;
    // A fresh Yjs client per save, so its characters are attributed to the saver alone.
    const fork = new Y.Doc();
    Y.applyUpdate(fork, Y.encodeStateAsUpdate(room.doc));
    const before = Y.encodeStateVector(fork);
    const changed = fork.transact(() => {
      if (!old) return upgradeRows(fork);
      applyRootChange(fork, { document: recovering ? readRoot(fork).document : old.document, ideas: old.ideas } as unknown as JsonObject,
        { document: basis.document, ideas: basis.ideas } as unknown as JsonObject);
      return true;
    });
    if (!changed) return;
    const update = Y.encodeStateAsUpdate(fork, before);
    Y.applyUpdate(room.doc, update, "document_save");
    await this.log(db, projectId, room, basis.documentUpdatedBy, "document_save", update, [fork.clientID], basis.documentRevision);
    updates.push(update);
    if (!saved) {
      if (room.materialization === "current") room.materializedSequence = room.liveSequence;
      return;
    }
    room.restoreRevision = restoreRevision;
    room.documentRevision = basis.documentRevision;
    room.ideasRevision = basis.ideasRevision;
    const live = readRoot(room.doc);
    if (sameJson(withoutLiveFields(live.document), withoutLiveFields(basis.document)) &&
        sameJson(live.ideas, basis.ideas)) {
      room.materialization = "current";
      room.materializedSequence = room.liveSequence;
      room.diagnostics = diagnosticsFor(basis.document);
    } else if (room.materialization === "current") {
      room.materialization = "pending";
    }
    // Capture in the exact server-applied Yjs update, before any next edit.
    await completeStashReturns(db, projectId, basis.documentUpdatedBy, {
      ...this.stashCapture(room, projectId, room.documentRevision), documentRevision: room.documentRevision,
    }, commentDocument(room.doc));
  }

  /** Accept one client's Yjs update. Return the exact bytes to broadcast, including any join correction. */
  private async accept(
    db: SqlClient, projectId: string, room: Room, actor: string, update: Uint8Array, producer: boolean,
  ): Promise<Uint8Array | undefined> {
    if (update.byteLength > this.maxUpdateBytes) throw new CollaborationError("update_too_large");
    let clients: number[];
    let unguardedWriters: () => Set<number>;
    const inserted: Y.ID[] = [];
    let deleted: ReturnType<typeof Y.createDeleteSet>;
    let decoded: ReturnType<typeof Y.decodeUpdate>;
    try {
      decoded = Y.decodeUpdate(update);
      if (lostAppendAnchor(room.doc, decoded) || splitConflictsWithAccepted(room.doc, decoded)) throw new CollaborationError("update_refused");
      unguardedWriters = checkRowRemovals(room.doc, decoded);
      const { structs, ds } = decoded;
      deleted = ds;
      clients = [...new Set(structs.map((struct) => struct.id.client))];
      if (ds.clients.size) for (const struct of structs) {
        if (struct instanceof Y.Item && struct.content instanceof Y.ContentString &&
            struct.id.clock >= Y.getState(room.doc.store, struct.id.client)) inserted.push(struct.id);
      }
    } catch {
      throw new CollaborationError("update_refused");
    }
    // A Yjs client ID belongs to one person for good; nobody can write as someone else.
    for (const client of clients) {
      const owner = await db.query<{ actor_id: string }>(
        "SELECT actor_id FROM stt_live_clients WHERE project_id=$1 AND yjs_client_id=$2",
        [projectId, client],
      );
      if (owner.rows[0] && owner.rows[0].actor_id !== actor) throw new CollaborationError("client_identity_conflict");
    }
    const previousDocument = readRoot(room.doc).document;
    let changed = false;
    const onUpdate = (bytes: Uint8Array, origin: unknown): void => {
      changed = true;
      if (origin === "join_correction") update = Y.mergeUpdates([update, bytes]);
    };
    room.doc.on("update", onUpdate);
    let joins: ReturnType<typeof prepareJoinCopies> | undefined;
    try {
      joins = prepareJoinCopies(room.doc, decoded, previousDocument);
      Y.applyUpdate(room.doc, update, "client");
      if (changed) room.doc.transact(() => {
        const handled = joins!.correct();
        for (const id of inserted) if (!handled(id)) discardRepeatedJoin(room.doc, previousDocument, id, deleted);
      }, "join_correction");
    } catch {
      throw new CollaborationError("update_refused");
    } finally {
      joins?.close();
      room.doc.off("update", onUpdate);
    }
    if (!changed) return undefined;
    for (const client of unguardedWriters()) {
      const owner = await db.query<{ actor_id: string }>(
        "SELECT actor_id FROM stt_live_clients WHERE project_id=$1 AND yjs_client_id=$2",
        [projectId, client],
      );
      if (owner.rows[0]?.actor_id !== actor) throw new CollaborationError("update_refused");
    }
    // Refuse protected Page changes before logging or broadcasting the client update.
    // The transaction/serial error path discards the mutated room cache.
    let cueChange: boolean;
    const nextDocument = readRoot(room.doc).document;
    // A stale Undo or Redo can delete a row just moved to Stash by a peer.
    // Reject the merge before it poisons the live head and blocks every save.
    const script = nextDocument as unknown as ScriptDocumentV2;
    if (script?.stashOutline?.length) {
      const saved = new Set(script.stash?.flatMap(bundle => bundle.rows.map(row => row.id)));
      if (script.stashOutline.some(entry => !saved.has(entry.rowId) ||
          (entry.parentRowId !== null && !saved.has(entry.parentRowId)))) throw new CollaborationError("update_refused");
    }
    try { cueChange = await this.documents.assertLivePageWrites(db, projectId, previousDocument, nextDocument); }
    catch { throw new CollaborationError("update_refused"); }
    if (producer && !sameJson(withoutLiveFields(previousDocument), withoutLiveFields(nextDocument))) {
      if (this.options.onProducerScriptEdit) {
        await this.options.onProducerScriptEdit(db, projectId, actor);
        await this.readScriptLock(db, projectId, room);
      }
    }
    await this.log(db, projectId, room, actor, "client", update, clients);
    room.lastActor = actor;
    room.materialization = "pending";
    // A cue delta advances its pin once. Persist each accepted delta so a
    // delayed batch cannot collapse multiple distinct pin advances into one
    // unverifiable saved transition (or lose the exact Undo basis).
    if (cueChange || removesWords(previousDocument, nextDocument)) {
      await this.materialize(db, projectId, room);
      if (cueChange && this.statusOf(projectId, room).materialization !== "current") throw new CollaborationError("update_refused");
    }
    return update;
  }

  /** Write the merged text as the next saved script/Ideas revision, if it can be saved. */
  private async materialize(db: SqlClient, projectId: string, room: Room): Promise<void> {
    const live = readRoot(room.doc);
    const basis = await this.documents.readLiveBasis(db, projectId);
    const problems: LiveDiagnostic[] = [];
    let documentRevision: number | null = null;
    let ideasRevision: number | null = null;

    const merged = live.document;
    if (!sameJson(withoutLiveFields(merged), withoutLiveFields(basis.document))) {
      const stamped: JsonObject = {
        ...withoutLiveFields(merged),
        liveHeadSequence: room.liveSequence,
        liveStateVector: base64(Y.encodeStateVector(room.doc)),
      };
      stamped.liveContentHash = sha256CanonicalJson(stamped);
      let storable = true;
      try {
        checkedDocument(stamped, projectId, basis.documentId);
      } catch (error) {
        if (!(error instanceof ProjectDocumentInputError)) throw error;
        storable = false;
      }
      if (storable) {
        try {
          // The document service checks both the locked head and verified
          // history before writing anything. Use that same authoritative
          // decision here rather than a head-only duplicate of the guard.
          const receipt = await this.documents.commitLiveDocument(db, projectId, room.lastActor, room.documentRevision, stamped,
            this.stashCapture(room, projectId, room.documentRevision + 1));
          room.documentRevision = documentRevision = receipt.revision;
          room.documentDigest = receipt.digest;
        } catch (error) {
          if (!(error instanceof ProjectDocumentError) || error.status !== 409 ||
              (error.metadata?.operationCode !== "YOUTUBE_PRESENTATION_PIN_IMMUTABLE" &&
               error.metadata?.operationCode !== "YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED")) throw error;
          problems.push({ code: String(error.metadata.operationCode),
            message: "The merged script changes a saved YouTube presentation without verified evidence. Restore the saved presentation before saving." });
          storable = false;
        }
      }
      if (!storable) {
        const found = diagnosticsFor(stamped);
        problems.push(...(found.length ? found : [{ code: "SCRIPT_UNSTORABLE", message: "The merged script cannot be saved yet." }]));
      }
    }

    try {
      const saved = await this.documents.commitLiveIdeas(db, projectId, room.lastActor, room.ideasRevision, live.ideas);
      if (saved.changed) room.ideasRevision = ideasRevision = saved.ideasRevision;
    } catch (error) {
      if (!(error instanceof ProjectDocumentInputError)) throw error;
      problems.push({ code: "IDEAS_UNSTORABLE", message: "The merged Ideas cannot be saved yet." });
    }

    if (documentRevision !== null || ideasRevision !== null) {
      await db.query(
        "INSERT INTO stt_live_materializations(project_id,live_sequence,document_revision,ideas_revision)" +
          " VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        [projectId, room.liveSequence, documentRevision, ideasRevision],
      );
    }
    if (problems.length) {
      // Nothing is discarded: the live text stays as typed and the last good
      // saved revision stays in place until an edit makes the merge savable.
      room.materialization = "unstorable";
      room.diagnostics = problems.slice(0, MAX_DIAGNOSTICS);
    } else {
      room.materialization = "current";
      room.materializedSequence = room.liveSequence;
      room.diagnostics = documentRevision === null ? diagnosticsFor(basis.document) : diagnosticsFor(merged);
    }
  }

  private async save(db: SqlClient, projectId: string, room: Room): Promise<void> {
    await db.query(
      "UPDATE stt_live_heads SET live_sequence=$2,state_base64=$3,document_revision=$4,ideas_revision=$5," +
        "materialized_sequence=$6,materialization=$7,diagnostics_json=$8,last_actor_id=$9,updated_at=now()" +
        " WHERE project_id=$1",
      [projectId, room.liveSequence, base64(Y.encodeStateAsUpdate(room.doc)), room.documentRevision,
        room.ideasRevision, room.materializedSequence, room.materialization,
        JSON.stringify(room.diagnostics), room.lastActor],
    );
  }

  /** Shared tail of every operation: remember the room, tell listeners, schedule the write-back. */
  private finish(
    projectId: string, room: Room, updates: Uint8Array[], changed: boolean,
    source?: unknown, sourceUpdate?: Uint8Array, acceptedEdit?: AcceptedEdit,
  ): LiveStatus {
    const cached = this.rooms.get(projectId);
    const durableAdvance = cached && cached !== room && cached.liveSequence < room.liveSequence;
    if (durableAdvance) updates = [Y.encodeStateAsUpdate(room.doc, Y.encodeStateVector(cached.doc))];
    this.rooms.set(projectId, room);
    const status = this.statusOf(projectId, room);
    if (changed || durableAdvance) {
      this.emit(projectId, { status, updates,
        ...(source === undefined ? {} : { source }), ...(sourceUpdate ? { sourceUpdate } : {}),
        ...(acceptedEdit ? { acceptedEdit } : {}) });
    }
    if (room.materialization === "pending") {
      this.waiting.add(projectId);
      this.schedule(projectId);
    } else {
      this.waiting.delete(projectId);
    }
    return status;
  }

  /** Everything about a room that is stored in its head row. */
  private stamp(room: Room): string {
    return [room.liveSequence, room.documentRevision, room.ideasRevision, room.materializedSequence,
      room.materialization, JSON.stringify(room.diagnostics)].join("|");
  }

  // ---- public API -----------------------------------------------------------

  /** Join a project. Viewers may watch; only people who may edit get a write session. */
  async open(projectIdInput: string, principal: PrincipalRef): Promise<LiveSession> {
    const projectId = requireUuid(projectIdInput);
    const actorId = userId(principal);
    const decision = this.auth.sharedCatalog
      ? await this.auth.authorizeRequest(projectId, principal, "view_document") : undefined;
    const authority = decision && Object.freeze({ role: decision.role,
      ...(decision.membershipVersion !== undefined && { membershipVersion: decision.membershipVersion }),
      ...(decision.admissionGeneration !== undefined && { admissionGeneration: decision.admissionGeneration }),
      ...(decision.archived && { archived: decision.archived }) });
    let mayLock = false;
    const status = await this.serial(projectId, () => this.retry(projectId, async () => {
      const updates: Uint8Array[] = [];
      const result = await this.auth.withAuthorizedMutation(projectId, principal, "view_document", async (db, _actor, { role }) => {
        mayLock = canPerformProjectAction(role, "lock_script");
        const loaded = await this.load(db, projectId, true);
        const room = loaded!.room;
        const before = this.stamp(room);
        await this.reconcile(db, projectId, room, updates);
        const changed = this.stamp(room) !== before;
        if (changed) await this.save(db, projectId, room);
        return { room, changed };
      });
      return this.finish(projectId, result.room, updates, result.changed);
    }));
    let writeSessionId: string | undefined;
    try {
      writeSessionId = await this.auth.openWriteSession(projectId, principal);
    } catch (error) {
      // A Viewer, or anyone in an archived project, may still look.
      if (!(error instanceof ProjectAuthError) ||
          (error.code !== "action_not_allowed" && error.code !== "project_archived")) throw error;
    }
    if (authority) {
      try {
        await this.deliver(projectId, principal, authority, () => undefined, writeSessionId);
      } catch (error) {
        if (writeSessionId !== undefined) await this.closeWriteSession(projectId, writeSessionId);
        throw error;
      }
    }
    return { actorId, canEdit: writeSessionId !== undefined, mayLock, status,
      ...(authority && { authority }),
      ...(writeSessionId === undefined ? {} : { writeSessionId }) };
  }

  async deliver(projectId: string, principal: PrincipalRef, authority: LiveAuthority,
    enqueue: () => void, writeSessionId?: string): Promise<void> {
    await this.auth.withAuthorizedDelivery(projectId, principal, authority, enqueue, writeSessionId);
  }

  /** Throws unless this person may still see the project. */
  async assertMayView(projectIdInput: string, principal: PrincipalRef): Promise<void> {
    await this.auth.authorizeRequest(requireUuid(projectIdInput), principal, "view_document");
  }

  /** Throws unless this person's write session is still good. A lock does not end one. */
  async assertMayEdit(projectIdInput: string, principal: PrincipalRef, writeSessionId: string): Promise<void> {
    await this.auth.authorizeRequest(requireUuid(projectIdInput), principal, "work_beside_script", writeSessionId);
  }

  /** Throws unless this person may lock and unlock the script. */
  async assertMayLock(projectIdInput: string, principal: PrincipalRef): Promise<void> {
    await this.auth.authorizeRequest(requireUuid(projectIdInput), principal, "lock_script");
  }

  /**
   * Lock or unlock the script (#2046) and tell everyone who has it open. Every
   * change accepted before the lock is written to the saved script in the same
   * transaction, and every later one is refused by its own permission check.
   */
  async setScriptLock(projectIdInput: string, principal: PrincipalRef, locked: boolean): Promise<ScriptLock | undefined> {
    const projectId = requireUuid(projectIdInput);
    return await this.serial(projectId, () => this.retry(projectId, async () => {
      const updates: Uint8Array[] = [];
      const result = await this.auth.withAuthorizedMutation(projectId, principal, "lock_script", async (db, actor) => {
        // Edits take the lock row before the live head too, so the two never wait on each other.
        const changed = await this.auth.holdScriptLock(db, projectId) !== locked;
        const room = (await this.load(db, projectId, false))?.room;
        if (changed && locked) {
          // Also a script nobody has opened live: an edit still in flight now collides with this read.
          if (!room) await this.documents.readLiveBasis(db, projectId);
          else {
            const before = this.stamp(room);
            await this.reconcile(db, projectId, room, updates);
            if (room.materialization !== "current") await this.materialize(db, projectId, room);
            if (this.stamp(room) !== before) await this.save(db, projectId, room);
          }
        }
        if (changed) {
          await this.auth.changeScriptLock(db, projectId, actor, locked);
          if (room) await this.readScriptLock(db, projectId, room);
        }
        return { room, changed, lock: (await this.auth.scriptLockInTransaction(db, projectId)).lock };
      });
      if (result.room) {
        this.finish(projectId, result.room, updates, result.changed);
        if (!this.listeners.has(projectId)) this.rooms.delete(projectId);
      }
      return result.lock;
      // An Editor's saves queue behind it. Anything else that writes beside it can still collide.
    }, 20, 25));
  }

  async closeWriteSession(projectId: string, writeSessionId: string): Promise<void> {
    await this.serial(projectId, () => this.auth.closeWriteSession(writeSessionId));
  }

  /**
   * Accept one person's change. Permission and the write session are checked
   * in the same transaction that stores it, so a viewer or a removed member is
   * refused and nothing is stored.
   */
  async applyUpdate(
    projectIdInput: string, principal: PrincipalRef, writeSessionId: string,
    update: Uint8Array, restoreRevision: number, source?: unknown,
    browserAdmission?: { verify: () => Promise<void>; assertOpen: () => void },
  ): Promise<LiveStatus> {
    const projectId = requireUuid(projectIdInput);
    const applied = await this.serial(projectId, () => this.retry(projectId, async () => {
      // Browser sign-out can happen while this update waits its turn.
      await browserAdmission?.verify();
      const updates: Uint8Array[] = [];
      const result = await this.auth.withAuthorizedMutation(projectId, principal, "edit_document", async (db, actor, { role }) => {
        const loaded = await this.load(db, projectId, true);
        const room = loaded!.room;
        const before = this.stamp(room);
        await this.reconcile(db, projectId, room, updates);
        browserAdmission?.assertOpen();
        let rowId: string | undefined;
        // Reconcile reads the locked saved head. A Restore that committed while
        // this writer was in flight takes effect here, even before fan-out.
        const epochMismatch = restoreRevision !== (room.restoreRevision ?? 0);
        if (!epochMismatch) {
          let stashChanged = false;
          const stopObserving = observeDraftRowEdit(room.doc, id => { rowId = id; }, () => { stashChanged = true; });
          try {
            const accepted = await this.accept(db, projectId, room, actor, update, role === "producer");
            if (accepted) updates.push(accepted);
          } finally { stopObserving(); }
          // Save a Stash transfer before save() replaces the locked pre-cut
          // Yjs head. Subsequent typing can still use the ordinary debounce.
          if (room.materialization === "pending" && (this.delay <= 0 || stashChanged)) {
            await this.materialize(db, projectId, room);
          }
        }
        const changed = this.stamp(room) !== before;
        if (changed) await this.save(db, projectId, room);
        return { room, changed, epochMismatch, acceptedEdit: rowId === undefined ? undefined : { actorId: actor, rowId } };
      }, writeSessionId);
      const status = this.finish(projectId, result.room, updates, result.changed, source, update, result.acceptedEdit);
      return { status, epochMismatch: result.epochMismatch };
    }));
    if (applied.epochMismatch) throw new CollaborationError("restore_epoch_mismatch");
    return applied.status;
  }

  /**
   * Call inside the transaction that consumes the saved head, before taking
   * the document lock. Live writes take these same locks in the same order.
   */
  async assertNoLiveRoom(db: SqlClient, projectIdInput: string): Promise<void> {
    const projectId = requireUuid(projectIdInput);
    // Same SERIALIZABLE transaction as restore; room creation reads and locks
    // the saved head before inserting. Its read/write dependency on that head
    // and this predicate read prevent a concurrent first room from slipping in.
    const stored = await db.query("SELECT project_id FROM stt_live_heads WHERE project_id=$1 FOR UPDATE", [projectId]);
    if (stored.rows.length) throw new ProjectDocumentError("version_conflict", 409, { liveHead: "room_exists" });
  }

  /** With `liveSequence`, also refuse unless that is the live script's own. */
  async assertNoPendingPageWrite(db: SqlClient, projectId: string, liveSequence?: number): Promise<void> {
    // Same live-row-before-saved-head lock order as materialization.
    const result = await db.query<{ materialization: string; live_sequence: string | number }>(
      "SELECT materialization,live_sequence FROM stt_live_heads WHERE project_id=$1 FOR UPDATE", [projectId]);
    const live = result.rows[0];
    if (live && live.materialization !== "current") {
      throw new ProjectDocumentError("version_conflict", 409, { liveHead: live.materialization });
    }
    if (live && liveSequence !== undefined && Number(live.live_sequence) !== liveSequence) {
      throw new ProjectDocumentError("version_conflict", 409, { liveHead: "conflict" });
    }
  }

  async assertSavedHead(db: SqlClient, basis: SavedHeadBasis, restoreBy?: PrincipalRef): Promise<void> {
    const projectId = requireUuid(basis.projectId);
    const loaded = await this.load(db, projectId, false);
    if (!loaded) throw new ProjectDocumentError("service_unavailable", 503, { liveHead: "unavailable" });
    const room = loaded.room;
    const recovering = room.materialization === "unstorable" && restoreBy &&
      (await this.auth.authorizeInTransaction(db, projectId, restoreBy, "edit_document")).role === "producer";
    if (room.materialization !== "current" && !recovering) {
      throw new ProjectDocumentError("version_conflict", 409, { liveHead: room.materialization });
    }
    const saved = await this.documents.readLiveBasis(db, projectId);
    if (saved.documentRevision !== basis.revision || saved.documentDigest !== basis.digest ||
        room.documentRevision !== basis.revision || room.ideasRevision !== saved.ideasRevision ||
        room.liveSequence !== basis.liveSequence ||
        (!recovering && room.materializedSequence !== basis.liveSequence)) {
      throw new ProjectDocumentError("version_conflict", 409, { liveHead: "conflict" });
    }
  }

  /**
   * Make the saved script current with the live text (and fold in any save
   * made elsewhere). Call before anything reads the saved script and after
   * anything else writes it. Does nothing for a project nobody has opened live.
   */
  async flush(projectIdInput: string): Promise<LiveStatus | null> {
    const projectId = requireUuid(projectIdInput);
    const timer = this.timers.get(projectId);
    if (timer) { clearTimeout(timer); this.timers.delete(projectId); }
    return await this.saveLive(projectId);
  }

  /**
   * Save as `flush` does, but only if the script would then stand where
   * `wanted` needs it. Otherwise nothing is stored, the text stays waiting for
   * its scheduled save, and `status` says where that save would have left it.
   */
  async flushIf(projectIdInput: string, wanted: (status: LiveStatus) => boolean):
    Promise<{ saved: boolean; status: LiveStatus } | null> {
    try {
      const status = await this.saveLive(requireUuid(projectIdInput), wanted);
      return status && { saved: true, status };
    } catch (error) {
      if (error instanceof UnwantedSave) return { saved: false, status: error.status };
      throw error;
    }
  }

  private async saveLive(projectId: string, wanted?: (status: LiveStatus) => boolean): Promise<LiveStatus | null> {
    return await this.serial(projectId, () => this.retry(projectId, async () => {
      const updates: Uint8Array[] = [];
      const result = await this.transaction(async (db) => {
        const loaded = await this.load(db, projectId, false);
        if (!loaded) return null;
        const room = loaded.room;
        const before = this.stamp(room);
        await this.reconcile(db, projectId, room, updates);
        if (room.materialization !== "current") await this.materialize(db, projectId, room);
        if (wanted) {
          const status = this.statusOf(projectId, room);
          if (!wanted(status)) throw new UnwantedSave(status);
        }
        const changed = this.stamp(room) !== before;
        if (changed) await this.save(db, projectId, room);
        return { room, changed };
      });
      if (!result) return null;
      const status = this.finish(projectId, result.room, updates, result.changed);
      if (!this.listeners.has(projectId)) {
        this.rooms.delete(projectId);
        result.room.doc.destroy();
      }
      return status;
    }));
  }

  async refreshScriptLock(projectIdInput: string): Promise<void> {
    const projectId = requireUuid(projectIdInput);
    await this.serial(projectId, async () => {
      const room = this.rooms.get(projectId);
      if (!room) return;
      const version = room.lockVersion;
      await this.transaction(db => this.readScriptLock(db, projectId, room));
      if (room.lockVersion !== version) this.emit(projectId, { status: this.statusOf(projectId, room), updates: [] });
    });
  }

  /** True while this process holds live text that is not yet in the saved script. No database access. */
  hasPending(projectId: string): boolean {
    return this.waiting.has(projectId.toLowerCase());
  }

  /** True while this process has the project open live. No database access. */
  isActive(projectId: string): boolean {
    const id = projectId.toLowerCase();
    return this.rooms.has(id) || this.listeners.has(id);
  }

  /** After a restart: write back anything that was accepted but not yet saved as a script revision. */
  async recover(): Promise<void> {
    const db = await this.pool.connect();
    let pending: readonly { project_id: string }[];
    try {
      pending = (await db.query<{ project_id: string }>(
        "SELECT project_id FROM stt_live_heads WHERE materialization='pending'")).rows;
    } finally {
      db.release?.();
    }
    for (const { project_id: projectId } of pending) {
      this.waiting.add(projectId);
      await this.flush(projectId).catch(() => { this.schedule(projectId); });
    }
  }

  /** The Yjs update a client needs, given the state vector it already has. */
  async encodeState(projectIdInput: string, stateVector?: Uint8Array): Promise<Uint8Array> {
    return (await this.encodeSyncState(projectIdInput, stateVector)).update;
  }

  /** Capture the update and its generation from the same room state. */
  async encodeSyncState(projectIdInput: string, stateVector?: Uint8Array): Promise<{ update: Uint8Array; status: LiveStatus }> {
    const projectId = requireUuid(projectIdInput);
    return await this.serial(projectId, async () => {
      let room = this.rooms.get(projectId);
      if (!room) {
        const loaded = await this.transaction((db) => this.load(db, projectId, false));
        if (!loaded) throw new CollaborationError("not_found");
        room = loaded.room;
        this.rooms.set(projectId, room);
      }
      return { update: Y.encodeStateAsUpdate(room.doc, stateVector), status: this.statusOf(projectId, room) };
    });
  }

  subscribe(projectIdInput: string, listener: (event: LiveEvent) => void): () => void {
    const projectId = requireUuid(projectIdInput);
    const set = this.listeners.get(projectId) ?? new Set();
    set.add(listener);
    this.listeners.set(projectId, set);
    return () => {
      set.delete(listener);
      if (!set.size) this.listeners.delete(projectId);
    };
  }

  /** Every accepted change, in server order, with the person who made it. */
  async history(projectIdInput: string, principal: PrincipalRef): Promise<LiveHistoryEntry[]> {
    const projectId = requireUuid(projectIdInput);
    return await this.auth.withAuthorizedMutation(projectId, principal, "view_history", async (db) => {
      // Order by the column: the bare name would mean the text selected beside it.
      const rows = await db.query<{ live_sequence: string; actor_id: string; origin: LiveHistoryEntry["origin"]; created_at: Date | string }>(
        "SELECT live_sequence::text,actor_id,origin,created_at FROM stt_live_updates" +
          " WHERE project_id=$1 ORDER BY stt_live_updates.live_sequence",
        [projectId],
      );
      return rows.rows.map((row) => ({
        liveSequence: Number(row.live_sequence), actorId: row.actor_id, origin: row.origin,
        createdAt: new Date(row.created_at).toISOString(),
      }));
    });
  }

  /** Who typed each stretch of one Draft row's current text. */
  async authorship(
    projectIdInput: string, principal: PrincipalRef, rowIdInput: string,
  ): Promise<{ actorId: string | null; text: string }[]> {
    const projectId = requireUuid(projectIdInput);
    const rowId = requireUuid(rowIdInput);
    const state = await this.encodeState(projectId);
    return await this.auth.withAuthorizedMutation(projectId, principal, "view_history", async (db) => {
      const owners = await db.query<{ yjs_client_id: string; actor_id: string }>(
        "SELECT yjs_client_id::text,actor_id FROM stt_live_clients WHERE project_id=$1", [projectId]);
      const byClient = new Map(owners.rows.map((row) => [row.yjs_client_id, row.actor_id]));
      const doc = new Y.Doc();
      Y.applyUpdate(doc, state);
      const node = findDraftRowText(doc, rowId);
      if (!node) throw new CollaborationError("not_found");
      const content = node.toJSON();
      const runs: { actorId: string | null; text: string }[] = [];
      for (let index = 0; index < content.length; index += 1) {
        const client = characterKey(node, index)?.split(":")[0];
        const actorId = (client === undefined ? undefined : byClient.get(client)) ?? null;
        const last = runs.at(-1);
        if (last && last.actorId === actorId) last.text += content[index]!;
        else runs.push({ actorId, text: content[index]! });
      }
      return runs;
    });
  }

  /** Stop timers. QA keeps its restart-recovery path; shared maintenance must
   * positively prove every non-archived durable head accounts for its edits. */
  beginDrain(): void {
    this.closing = true;
    // Shared final drain reads durable pending heads under the startup lease.
    if (this.sharedCatalog) {
      for (const timer of this.timers.values()) clearTimeout(timer);
      this.timers.clear();
    }
  }

  async close(strict = false): Promise<void> {
    this.beginDrain();
    const pending = [...this.timers.keys()];
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    try {
      if (strict) {
        while (this.background.size) await Promise.allSettled([...this.background]);
        await Promise.allSettled([...this.chains.values()]);
        if (this.uncertainMaterialization) throw new Error("Shared background materialization incomplete");
        for (const projectId of await this.unsettled()) await this.settleLive(projectId);
        if ((await this.unsettled()).length) throw new Error("Shared maintenance materialization incomplete");
      } else {
        await Promise.all(pending.map((projectId) => this.flush(projectId).catch(() => undefined)));
      }
      await Promise.allSettled([...this.chains.values()]);
    } finally {
      for (const room of this.rooms.values()) room.doc.destroy();
      this.rooms.clear();
    }
  }
}
