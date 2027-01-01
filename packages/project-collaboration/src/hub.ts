import type { PrincipalRef } from "@vera/contracts";
import { ProjectAuthError, type ScriptLock } from "@vera/project-authorization";
import { ProjectDocumentError } from "@vera/project-documents";
import * as awarenessProtocol from "y-protocols/awareness";
import * as Y from "yjs";

import { CLOSE_ACCESS_REMOVED, CLOSE_ACCOUNT_SESSION_ENDED, CLOSE_MEMBERSHIP_CHANGED } from "./browser-socket.js";
import { awarenessClientIds, decodeMessage, encodeMessage, type Message, type RosterEntry } from "./protocol.js";
import { CollaborationError, type AcceptedEdit, type LiveAuthority, type LiveEvent, type LiveStatus, type ProjectCollaborationService } from "./service.js";

/** Whatever carries bytes to one client: a WebSocket in production, a function pair in tests. */
export interface ConnectionTransport {
  send(bytes: Uint8Array): void;
  close(code: number, reason: string): void;
}

export { CLOSE_ACCESS_REMOVED } from "./browser-socket.js";
export const CLOSE_SERVER_STOPPING = 1001;
/** Setup was cancelled before any service or database work started. */
export class CollaborationSetupCancelled extends Error {}
/** How long a lock waits for the pages open on the script to send what was just typed. */
export const LOCK_WAIT_MS = 2_000;
const MAX_QUEUED_MESSAGES = 64;
const MAX_QUEUED_BYTES = 4 * 1024 * 1024;
// Six retries over roughly sixteen seconds, then discard the local tracking.
const LEASE_RELEASE_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000, 8_000];

interface PendingLeaseRelease { wake: (() => void) | undefined; work?: Promise<void> }

export interface PresenceEntry { actorId: string; canEdit: boolean; states: unknown[] }

interface ProjectPresence {
  awareness: awarenessProtocol.Awareness;
  connections: Set<CollaborationConnection>;
  unsubscribe: () => void;
}

function base64ToBytes(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "base64"));
}

/** One signed-in person's live connection to one project. */
export class CollaborationConnection {
  readonly awarenessIds = new Set<number>();
  private readonly inbox: Uint8Array[] = [];
  private queuedBytes = 0;
  private processing: Promise<void> | undefined;
  private ackedSeq = 0;
  /** Later Yjs updates may depend on bytes from a permanently refused update. */
  private updateRefused = false;
  private readonly outbox: Uint8Array[] = [];
  private outboundBytes = 0;
  private sending: Promise<void> | undefined;
  private departure: Promise<void> | undefined;
  open = true;
  /** Waiting for this page to say it has sent everything (see setScriptLock). */
  private lockWaiters: (() => void)[] = [];
  private received = 0;
  private handled = 0;
  private handledWaiters: { upTo: number; done: () => void }[] = [];

  constructor(
    private readonly hub: CollaborationHub,
    readonly projectId: string,
    readonly principal: PrincipalRef,
    readonly actorId: string,
    public canEdit: boolean,
    public writeSessionId: string | undefined,
    private readonly transport: ConnectionTransport,
    private readonly browserAuthority?: () => Promise<void>,
    private readonly authority?: LiveAuthority,
    /** A Producer, who goes on editing while the script is locked. */
    public mayLock = false,
  ) {}

  /** Ask this page to finish, and wait until all it typed is stored. A page that does not
   * answer is given `ms`; what it had already sent by then is still stored first, however long
   * a busy database takes. That is a bounded queue, and later messages are not waited for. */
  async finishEditing(ms: number): Promise<void> {
    if (!this.open || !this.canEdit || this.mayLock) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.lockWaiters.push(() => { clearTimeout(timer); resolve(); });
      this.send({ type: "lockPending", body: { pending: true } });
    });
    const upTo = this.received;
    if (this.open && this.handled < upTo) await new Promise<void>((done) => { this.handledWaiters.push({ upTo, done }); });
  }

  private wakeHandled(): void {
    const ready = this.handledWaiters.filter(({ upTo }) => !this.open || this.handled >= upTo);
    this.handledWaiters = this.handledWaiters.filter((waiter) => !ready.includes(waiter));
    for (const { done } of ready) done();
  }

  private finishedEditing(): void {
    for (const done of this.lockWaiters.splice(0)) done();
  }

  send(message: Message): void {
    if (!this.open) return;
    try { this.sendBytes(encodeMessage(message)); } catch { this.close(1013, "send_unavailable"); }
  }

  sendBytes(bytes: Uint8Array): void {
    if (!this.open) return;
    try {
      if (!this.authority) { this.transport.send(bytes); return; }
      if (this.outbox.length >= MAX_QUEUED_MESSAGES ||
          this.outboundBytes + bytes.byteLength > MAX_QUEUED_BYTES) {
        this.close(1013, "send_limit");
        return;
      }
      this.outbox.push(bytes);
      this.outboundBytes += bytes.byteLength;
      if (!this.sending) {
        this.sending = Promise.resolve().then(() => this.drainOutbound());
        this.hub.trackOutbound(this.sending);
      }
    } catch { this.close(1013, "send_unavailable"); }
  }

  private async drainOutbound(): Promise<void> {
    try {
      while (this.open && this.outbox.length) {
        await this.browserAuthority?.();
        if (!this.open) return;
        await this.hub.service.deliver(this.projectId, this.principal, this.authority!, () => {
          // No await or deferred transport send while catalog locks are held.
          for (let count = 0; this.open && count < 16 && this.outbox.length; count += 1) {
            const bytes = this.outbox.shift()!;
            this.outboundBytes -= bytes.byteLength;
            this.transport.send(bytes);
          }
        }, this.writeSessionId);
      }
    } catch (error) {
      // COMMIT/transport uncertainty must close, never replay an enqueued frame.
      this.closeAuthorityFailure(error);
    } finally {
      this.sending = undefined;
    }
  }

  private closeAuthorityFailure(error: unknown): void {
    if (error instanceof ProjectAuthError && error.status === 401) {
      this.close(CLOSE_ACCOUNT_SESSION_ENDED, "account_session_ended");
    } else if (error instanceof ProjectAuthError && (error.code === "version_conflict" || error.code === "project_archived")) {
      // The browser reconnects with the access it has now: read-only once archived.
      this.close(CLOSE_MEMBERSHIP_CHANGED, "membership_changed");
    } else if (error instanceof ProjectAuthError && error.status === 403) {
      this.close(CLOSE_ACCESS_REMOVED, "access_removed");
    } else {
      this.close(1011, "unavailable");
    }
  }

  sendStatus(status: LiveStatus, acceptedEdit?: AcceptedEdit): void {
    this.send({ type: "status", body: { status, actorId: this.actorId,
      canEdit: this.canEdit && (!status.scriptLock || this.mayLock), ackedSeq: this.ackedSeq,
      ...(acceptedEdit ? { acceptedEdit } : {}) } });
  }

  /** Feed one incoming binary message. Messages are handled strictly in order. */
  receive(bytes: Uint8Array): void {
    if (!this.open) return;
    if (this.inbox.length >= MAX_QUEUED_MESSAGES || this.queuedBytes + bytes.byteLength > MAX_QUEUED_BYTES) {
      this.close(1013, "receive_limit");
      return;
    }
    this.inbox.push(bytes);
    this.received += 1;
    this.queuedBytes += bytes.byteLength;
    if (!this.processing) {
      this.processing = this.drain();
      this.hub.trackOutbound(this.processing);
    }
  }

  /** Resolves when everything received so far has been handled. */
  async settled(): Promise<void> {
    await this.processing;
    await this.sending;
  }

  private async drain(): Promise<void> {
    try {
      while (this.inbox.length) {
        const bytes = this.inbox.shift()!;
        this.queuedBytes -= bytes.byteLength;
        await this.handle(bytes);
        this.handled += 1;
        this.wakeHandled();
      }
    } catch {
      // A failed state read cannot leave this client waiting for its handshake.
      this.close(1011, "unavailable");
    } finally {
      this.processing = undefined;
    }
  }

  private async handle(bytes: Uint8Array): Promise<void> {
    if (!this.open) return;
    const message = decodeMessage(bytes);
    if (!message) return;
    if ((message.type !== "clientUpdate" || !this.canEdit) && !await this.checkBrowserAuthority()) return;
    if (message.type === "stateVector") {
      const { update, status } = await this.hub.service.encodeSyncState(this.projectId, message.stateVector);
      this.send({ type: "update", update, restoreRevision: status.restoreRevision ?? 0 });
      this.sendStatus(status);
    } else if (message.type === "awareness") {
      this.hub.acceptAwareness(this, message.update);
    } else if (message.type === "clientUpdate") {
      await this.store(message.seq, message.update, message.restoreRevision);
    } else if (message.type === "lockReady") {
      // Messages are handled in order, so every edit sent before this one is stored.
      this.finishedEditing();
    }
  }

  private async store(seq: number, update: Uint8Array, restoreRevision: number): Promise<void> {
    // Do not accept or acknowledge dependent frames already queued behind a
    // rejected change. The client must reconnect from the accepted head.
    if (this.updateRefused) {
      this.send({ type: "refused", body: { code: "update_refused", seq } });
      return;
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        if (!this.canEdit || this.writeSessionId === undefined) throw new ProjectAuthError("action_not_allowed", 403);
        const status = await this.hub.service.applyUpdate(this.projectId, this.principal, this.writeSessionId, update, restoreRevision,
          this, this.browserAuthority ? {
            verify: async () => {
              if (!await this.checkBrowserAuthority()) throw new ProjectAuthError("authentication_required", 401);
            },
            assertOpen: () => {
              if (!this.open) throw new ProjectAuthError("authentication_required", 401);
            },
          } : undefined);
        this.ackedSeq = Math.max(this.ackedSeq, seq);
        this.sendStatus(status);
        return;
      } catch (error) {
        // Their role may have changed since this session opened: recheck
        // against current membership, and try once more if they may still edit.
        const access = error instanceof ProjectAuthError ? await this.hub.recheck(this) : "view";
        if (!this.hasBrowserAuthority && attempt === 0 && error instanceof ProjectAuthError &&
            error.code !== "script_locked" && access === "edit") continue;
        const code = error instanceof ProjectAuthError || error instanceof CollaborationError ||
          error instanceof ProjectDocumentError ? error.code : "service_unavailable";
        if (code === "update_refused") this.updateRefused = true;
        this.send({ type: "refused", body: { code, seq } });
        if (access === "gone") this.close(CLOSE_ACCESS_REMOVED, "access_removed");
        return;
      }
    }
  }

  /** Browser sockets never acquire a replacement lease in place. */
  async checkBrowserAuthority(): Promise<boolean> {
    if (!this.open) return false;
    if (!this.hasBrowserAuthority) return true;
    try {
      if (this.browserAuthority) await this.browserAuthority();
      if (this.authority) await this.hub.service.deliver(this.projectId, this.principal,
        this.authority, () => undefined, this.writeSessionId);
    } catch (error) {
      this.closeAuthorityFailure(error);
    }
    return this.open;
  }

  get hasBrowserAuthority(): boolean { return this.browserAuthority !== undefined || this.authority !== undefined; }

  close(code: number, reason: string): void {
    if (!this.open) return;
    this.disconnected();
    try { this.transport.close(code, reason); } catch { /* already gone */ }
  }

  /** Wait for in-flight receive/send and durable departure, not just transport closure. */
  async departed(): Promise<void> {
    await this.settled();
    await this.departure;
  }

  /** Call when the transport closed on its own. */
  disconnected(): void {
    if (!this.open) return;
    this.open = false;
    this.finishedEditing();
    this.wakeHandled();
    this.inbox.length = 0;
    this.queuedBytes = 0;
    this.outbox.length = 0;
    this.outboundBytes = 0;
    this.departure = this.hub.left(this);
    void this.departure.catch(() => undefined);
  }
}

export interface HubOptions {
  /** How often to recheck every connection's permission. 0 turns the timer off. */
  revalidateIntervalMs?: number;
}

/**
 * Everything that is about connections rather than storage: who is connected,
 * presence, fan-out of accepted changes, and removing people who lose access.
 * Presence lives only in memory here; it is never saved and never touches the
 * script or a build.
 */
export class CollaborationHub {
  private readonly projects = new Map<string, ProjectPresence>();
  private readonly timer: ReturnType<typeof setInterval> | undefined;
  private readonly closingWork = new Set<Promise<unknown>>();
  private readonly pendingLeaseReleases = new Map<string, PendingLeaseRelease>();
  private sweep: Promise<void> | undefined;
  private closing = false;

  constructor(readonly service: ProjectCollaborationService, options: HubOptions = {}) {
    const interval = options.revalidateIntervalMs ?? 5_000;
    if (interval > 0) {
      this.timer = setInterval(() => {
        this.sweep ??= this.revalidateAll().catch(() => undefined).finally(() => { this.sweep = undefined; });
      }, interval);
      this.timer.unref();
    }
  }

  /** Authorizes, joins and greets one connection. Throws ProjectAuthError if the person may not view. */
  connect(
    projectId: string, principal: PrincipalRef, transport: ConnectionTransport,
    browserAuthority?: () => Promise<void>, stillConnected = () => true,
  ): Promise<CollaborationConnection> {
    const joining = this.join(projectId, principal, transport, browserAuthority, stillConnected);
    this.trackClose(joining);
    return joining;
  }

  private async join(
    projectId: string, principal: PrincipalRef, transport: ConnectionTransport,
    browserAuthority: (() => Promise<void>) | undefined, stillConnected: () => boolean,
  ): Promise<CollaborationConnection> {
    if (this.closing || !stillConnected()) throw new CollaborationSetupCancelled("connection_closed");
    const session = await this.service.open(projectId, principal);
    const id = session.status.projectId;
    const connection = new CollaborationConnection(this, id, principal, session.actorId,
      session.canEdit, session.writeSessionId, transport, browserAuthority, session.authority, session.mayLock);
    if (this.closing || !stillConnected()) { connection.disconnected(); return connection; }
    // Check again after creating the lease, before greeting the browser.
    if (connection.hasBrowserAuthority && !await connection.checkBrowserAuthority()) return connection;
    if (this.closing || !stillConnected()) { connection.disconnected(); return connection; }
    let project = this.projects.get(id);
    if (!project) {
      const awareness = new awarenessProtocol.Awareness(new Y.Doc());
      awareness.setLocalState(null);
      const created: ProjectPresence = {
        awareness, connections: new Set(),
        unsubscribe: this.service.subscribe(id, (event) => { this.fanOut(created, event); }),
      };
      awareness.on("update", (changes: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
        const update = awarenessProtocol.encodeAwarenessUpdate(awareness,
          [...changes.added, ...changes.updated, ...changes.removed]);
        for (const other of created.connections) if (other !== origin) other.send({ type: "awareness", update });
      });
      this.projects.set(id, project = created);
    }
    project.connections.add(connection);
    connection.send({ type: "stateVector", stateVector: base64ToBytes(session.status.stateVector),
      restoreRevision: session.status.restoreRevision ?? 0 });
    connection.sendStatus(session.status);
    const present = [...project.awareness.getStates().keys()];
    if (present.length) {
      connection.send({ type: "awareness", update: awarenessProtocol.encodeAwarenessUpdate(project.awareness, present) });
    }
    this.sendRoster(project);
    return connection;
  }

  private fanOut(project: ProjectPresence, event: LiveEvent): void {
    for (const connection of project.connections) {
      for (const update of event.updates) {
        // The sender already has their own change, but not a save folded in beside it.
        if (connection !== event.source || update !== event.sourceUpdate) {
          connection.send({ type: "update", update, restoreRevision: event.status.restoreRevision ?? 0 });
        }
      }
      connection.sendStatus(event.status, event.acceptedEdit);
    }
  }

  private roster(project: ProjectPresence): RosterEntry[] {
    return [...project.connections].map((connection) => ({
      actorId: connection.actorId, canEdit: connection.canEdit, awarenessClientIds: [...connection.awarenessIds],
    }));
  }

  private sendRoster(project: ProjectPresence): void {
    const body = this.roster(project);
    for (const connection of project.connections) connection.send({ type: "roster", body });
  }

  /** A connection may only speak for presence IDs that no other connection owns. */
  acceptAwareness(connection: CollaborationConnection, update: Uint8Array): void {
    const project = this.projects.get(connection.projectId);
    const ids = awarenessClientIds(update);
    if (!project?.connections.has(connection) || !ids) return;
    for (const other of project.connections) {
      if (other !== connection && ids.some((id) => other.awarenessIds.has(id))) return;
    }
    const before = connection.awarenessIds.size;
    for (const id of ids) connection.awarenessIds.add(id);
    awarenessProtocol.applyAwarenessUpdate(project.awareness, update, connection);
    if (connection.awarenessIds.size !== before) this.sendRoster(project);
  }

  left(connection: CollaborationConnection): Promise<void> {
    const release = this.releaseWriteSession(connection.projectId, connection.writeSessionId);
    connection.writeSessionId = undefined;
    const project = this.projects.get(connection.projectId);
    const removed = project?.connections.delete(connection);
    if (project && removed) {
      awarenessProtocol.removeAwarenessStates(project.awareness, [...connection.awarenessIds], connection);
      for (const id of connection.awarenessIds) project.awareness.meta.delete(id);
      connection.awarenessIds.clear();
      if (project.connections.size) {
        this.sendRoster(project);
      } else {
        project.unsubscribe();
        project.awareness.doc.destroy();
        this.projects.delete(connection.projectId);
      }
    }
    // Shared departures must prove write-session release and write-back, even
    // when a different socket remains or setup ended before joining presence.
    const work = this.service.sharedCatalog
      ? (async () => {
        await connection.settled();
        await release;
        await this.service.settleLive(connection.projectId);
      })().catch(() => {
        // Leaving is over either way. The edits are durable: retry in the
        // background now, and the final drain proves them before it finishes.
        this.service.retryLive(connection.projectId);
      })
      : removed && !project!.connections.size ? this.service.flush(connection.projectId).then(() => undefined) : Promise.resolve();
    this.trackClose(work);
    return work;
  }

  trackOutbound(work: Promise<void>): void { this.trackClose(work); }

  private trackClose(work: Promise<unknown>): void {
    const tracked = work.catch(() => undefined).finally(() => { this.closingWork.delete(tracked); });
    this.closingWork.add(tracked);
  }

  private releaseWriteSession(projectId: string, id: string | undefined): Promise<void> {
    if (id === undefined) return Promise.resolve();
    const existing = this.pendingLeaseReleases.get(id);
    if (existing?.work) return existing.work;
    const pending: PendingLeaseRelease = { wake: undefined };
    this.pendingLeaseReleases.set(id, pending);
    const work = this.retryLeaseRelease(projectId, id, pending).finally(() => {
      this.pendingLeaseReleases.delete(id);
    });
    pending.work = work;
    this.trackClose(work);
    return work;
  }

  private async retryLeaseRelease(projectId: string, id: string, pending: PendingLeaseRelease): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      // If shutdown begins while a normal attempt is in flight, a failure
      // still gets one final attempt before the service is closed.
      const finalAttempt = this.closing;
      try {
        await this.service.closeWriteSession(projectId, id);
        return;
      } catch (error) {
        if (finalAttempt) { if (this.service.sharedCatalog) throw error; return; }
        if (this.closing) continue;
        const delay = LEASE_RELEASE_DELAYS_MS[attempt];
        if (delay === undefined) { if (this.service.sharedCatalog) throw error; return; }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => { pending.wake = undefined; resolve(); }, delay);
          timer.unref();
          pending.wake = () => { clearTimeout(timer); pending.wake = undefined; resolve(); };
        });
      }
    }
  }

  /**
   * Lock or unlock a script. Before a lock takes hold, every Editor's open page
   * sends what is still being typed. A page that does not answer in time cannot
   * hold the lock up: its late edits are refused, and it keeps them to copy.
   */
  async setScriptLock(projectIdInput: string, principal: PrincipalRef, locked: boolean): Promise<ScriptLock | undefined> {
    if (!locked) return await this.service.setScriptLock(projectIdInput, principal, false);
    return await this.withEditorsSettled(projectIdInput, principal, () => this.service.setScriptLock(projectIdInput, principal, true));
  }

  async withEditorsSettled<T>(projectIdInput: string, principal: PrincipalRef, action: () => Promise<T>): Promise<T> {
    const projectId = projectIdInput.toLowerCase();
    // Only a Producer may make everyone's saves wait, even for a moment.
    await this.service.assertMayLock(projectId, principal);
    const connections = [...this.projects.get(projectId)?.connections ?? []];
    try {
      await Promise.all(connections.map((connection) => connection.finishEditing(LOCK_WAIT_MS)));
      return await action();
    } finally {
      for (const connection of connections) {
        if (connection.canEdit && !connection.mayLock) connection.send({ type: "lockPending", body: { pending: false } });
      }
    }
  }

  /** Who is connected right now, with whatever presence state they published. */
  presence(projectId: string): PresenceEntry[] {
    const project = this.projects.get(projectId.toLowerCase());
    if (!project) return [];
    const states = project.awareness.getStates();
    return [...project.connections].map((connection) => ({
      actorId: connection.actorId, canEdit: connection.canEdit,
      states: [...connection.awarenessIds].map((id) => states.get(id)).filter((state) => state !== undefined),
    }));
  }

  /**
   * Recheck one connection against current membership, refreshing its write
   * session if its role changed. `gone` means the person may no longer view.
   */
  async recheck(connection: CollaborationConnection): Promise<"edit" | "view" | "gone"> {
    if (!connection.open) return "gone";
    if (connection.hasBrowserAuthority) {
      if (!await connection.checkBrowserAuthority()) return "gone";
      return connection.canEdit ? "edit" : "view";
    }
    const project = this.projects.get(connection.projectId);
    const was = connection.canEdit;
    try {
      await this.service.assertMayView(connection.projectId, connection.principal);
    } catch (error) {
      // An unreachable database is not a removal; keep the connection.
      if (error instanceof ProjectAuthError && error.code !== "authorization_unavailable") return "gone";
      return connection.canEdit ? "edit" : "view";
    }
    try {
      if (connection.writeSessionId === undefined) throw new ProjectAuthError("version_conflict", 409);
      await this.service.assertMayEdit(connection.projectId, connection.principal, connection.writeSessionId);
    } catch (error) {
      if (!(error instanceof ProjectAuthError) || error.code === "authorization_unavailable") {
        return connection.canEdit ? "edit" : "view";
      }
      // The write session is stale (role changed) or editing is no longer allowed.
      try {
        const session = await this.service.open(connection.projectId, connection.principal);
        if (!connection.open) {
          void this.releaseWriteSession(connection.projectId, session.writeSessionId);
          return "gone";
        }
        void this.releaseWriteSession(connection.projectId, connection.writeSessionId);
        connection.canEdit = session.canEdit;
        connection.mayLock = session.mayLock;
        connection.writeSessionId = session.writeSessionId;
      } catch {
        void this.releaseWriteSession(connection.projectId, connection.writeSessionId);
        connection.canEdit = connection.mayLock = false;
        connection.writeSessionId = undefined;
      }
    }
    if (project && connection.canEdit !== was) this.sendRoster(project);
    return connection.canEdit ? "edit" : "view";
  }

  /** Recheck everyone connected to one project (call after a membership change). */
  async revalidate(projectId: string): Promise<void> {
    const project = this.projects.get(projectId.toLowerCase());
    if (!project) return;
    for (const connection of [...project.connections]) {
      if (await this.recheck(connection) === "gone") connection.close(CLOSE_ACCESS_REMOVED, "access_removed");
    }
  }

  async revalidateAll(): Promise<void> {
    for (const projectId of [...this.projects.keys()]) await this.revalidate(projectId);
  }

  /** Stop new socket admissions synchronously before draining HTTP work. */
  beginDrain(): void {
    this.service.beginDrain();
    this.disconnectAll();
  }

  /** End every live connection and admit no more. Edits still being stored get their scheduled save, which close() finishes. */
  disconnectAll(): void {
    this.closing = true;
    if (this.timer) clearInterval(this.timer);
    for (const pending of this.pendingLeaseReleases.values()) pending.wake?.();
    for (const project of [...this.projects.values()]) {
      for (const connection of [...project.connections]) connection.close(CLOSE_SERVER_STOPPING, "server_stopping");
    }
  }

  async close(strict = false): Promise<void> {
    this.beginDrain();
    await this.sweep;
    while (this.closingWork.size) await Promise.all(this.closingWork);
    await this.service.close(strict);
  }
}
