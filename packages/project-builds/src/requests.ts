import { ProjectAuthError, type ProjectAuthorizationService, type SqlClient, type SqlPool } from "@vera/project-authorization";
import { ProjectDocumentError, type ProjectDocumentService } from "@vera/project-documents";

import { validProjectUuid } from "./pairing.js";
import type { BuildRequestEmailDelivery, EmailEvent, EmailState } from "./request-email.js";
import { disclosedBuildReason } from "./build-problems.js";
import { BuildServiceError, retrySerializable, safeNumber, type BuildStatus, type SavedHeadBuildGuard } from "./submission.js";

type User = Parameters<ProjectAuthorizationService["authorizeRequest"]>[1];
type Kind = "rough_cut" | "finished_video";
type Outcome = "taken_back" | "approved" | "needs_changes";
type Command = "take-back" | "seen" | "reuse" | "deliver" | "review" | "edit";

interface RequestRow {
  id: string;
  producer_id: string;
  editor_id: string;
  kind: Kind;
  note: string;
  source_revision: string | number;
  source_digest: string;
  job_id: string | null;
  reuse_job_id: string | null;
  update_from_job_id: string | null;
  started_at: Date | string | null;
  video_url: string | null;
  outcome: Outcome | null;
  editor_seen_at: Date | string | null;
  producer_seen_at: Date | string | null;
  request_email: EmailState;
  video_email: EmailState;
  status: BuildStatus | null;
  reason_code: string | null;
  native_verified: boolean;
}

const REQUEST = "SELECT r.*, d.status, d.reason_code, EXISTS (" +
  "SELECT 1 FROM stt_build_evidence e WHERE e.project_id=r.project_id AND e.job_id=d.job_id " +
  "AND e.stage_key='verifying_timeline' AND e.evidence_kind='native_readback') AS native_verified " +
  "FROM stt_build_requests r LEFT JOIN stt_build_dispatches d ON d.project_id=r.project_id " +
  "AND d.job_id=coalesce(r.job_id,r.reuse_job_id) WHERE r.project_id=$1";

function invalid(): never { throw new BuildServiceError("invalid_build_request", 400); }
function transition(): never { throw new BuildServiceError("invalid_transition", 409); }
function forbidden(): never { throw new ProjectAuthError("action_not_allowed", 403); }

function verified(row: RequestRow): boolean {
  return row.status === "verified_native" && row.native_verified;
}

function unreadFor(row: RequestRow, actor: string, role: string): boolean {
  return row.outcome === null && (role === "editor" && actor === row.editor_id && row.editor_seen_at === null ||
    role === "producer" && actor === row.producer_id && row.video_url !== null && row.producer_seen_at === null);
}

function view(row: RequestRow, actor: string, role: string, names?: ReadonlyMap<string, string>, sending = false) {
  const status = row.outcome ?? (row.video_url !== null ? "ready_to_watch" :
    row.started_at === null ? "sent" : verified(row) ?
      row.kind === "finished_video" ? "polishing" : "exporting" : "building");
  const copyMessage = row.outcome === null && !sending && (
    actor === row.producer_id && role === "producer" && row.request_email === "attempted" ||
    actor === row.editor_id && role === "editor" && row.video_email === "attempted");
  return {
    id: row.id, producerId: row.producer_id, editorId: row.editor_id, kind: row.kind, note: row.note,
    producerName: names?.get(row.producer_id), editorName: names?.get(row.editor_id),
    checkpointId: row.id, sourceRevision: safeNumber(row.source_revision), sourceDigest: row.source_digest,
    status, jobId: row.job_id ?? row.reuse_job_id, jobStatus: row.status, reasonCode: disclosedBuildReason(row.reason_code, role),
    reusesTimeline: row.reuse_job_id !== null, updateFromJobId: row.update_from_job_id, videoUrl: row.video_url,
    ...(copyMessage && { emailStatus: "copy_message" as const }),
    unread: unreadFor(row, actor, role),
  };
}

export async function takeBackForProducerEdit(db: SqlClient, projectId: string, actor: string): Promise<void> {
  const closed = await db.query("UPDATE stt_build_requests SET outcome='taken_back',resolved_by=$2 " +
    "WHERE project_id=$1 AND outcome IS NULL AND started_at IS NULL RETURNING id", [projectId, actor]);
  if (closed.rows.length) await db.query("UPDATE vera_script_locks SET locked=false,changed_by=$2," +
    "changed_at=now(),version=version+1 WHERE project_id=$1 AND locked", [projectId, actor]);
}

function videoLink(input: unknown): string {
  if (typeof input !== "string" || input.length > 4096 || input !== input.trim() ||
      Array.from(input).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return invalid();
  const url = URL.parse(input);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) return invalid();
  return input;
}

export class ProjectBuildRequestService {
  constructor(
    private readonly pool: SqlPool,
    private readonly auth: ProjectAuthorizationService,
    private readonly documents: ProjectDocumentService,
    private readonly savedHead: SavedHeadBuildGuard,
    private readonly email?: BuildRequestEmailDelivery,
  ) {}

  notify(projectId: string, request: ReturnType<typeof view>, event: EmailEvent): void {
    if (!request.emailStatus && !["taken_back", "approved", "needs_changes"].includes(request.status)) {
      this.email?.enqueue(projectId.toLowerCase(), request.id, event);
    }
  }

  resumeEmails(): void { this.email?.resume(); }
  async close(): Promise<void> { await this.email?.close(); }

  private view(projectId: string, row: RequestRow, actor: string, role: string, names?: ReadonlyMap<string, string>) {
    return view(row, actor, role, names,
      this.email?.sending(projectId.toLowerCase(), row.id, role === "producer" ? "request_sent" : "video_ready"));
  }

  async send(projectId: string, user: User, input: Record<string, unknown>) {
    const { requestId, editorId, kind, note, sourceRevision, sourceDigest, lockScript } = input;
    if (!validProjectUuid(projectId) || !validProjectUuid(requestId) || !validProjectUuid(editorId) ||
        (lockScript !== undefined && typeof lockScript !== "boolean") ||
        (kind !== "rough_cut" && kind !== "finished_video") ||
        typeof note !== "string" || note.length > 8000 || note.includes("\0") ||
        typeof sourceRevision !== "number" || !Number.isSafeInteger(sourceRevision) || sourceRevision < 0 ||
        typeof sourceDigest !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(sourceDigest)) return invalid();
    const id = requestId.toLowerCase();
    const editor = editorId.toLowerCase();
    return await retrySerializable(() =>
      this.auth.withAuthorizedMutation(projectId, user, lockScript ? "lock_script" : "approve_checkpoint", async (db, actor, { role }) => {
        const prior = (await db.query<RequestRow>(REQUEST + " AND r.id=$2", [projectId, id])).rows[0];
        if (prior) {
          if (prior.producer_id !== actor || prior.editor_id !== editor || prior.kind !== kind ||
              prior.note !== note || safeNumber(prior.source_revision) !== sourceRevision ||
              prior.source_digest !== sourceDigest) throw new BuildServiceError("idempotency_conflict", 409);
          return this.view(projectId, prior, actor, role);
        }
        const assignee = await this.auth.authorizeInTransaction(db, projectId,
          { principalKind: "user", principalId: editor }, "preview_build");
        if (assignee.role !== "editor") return forbidden();
        try {
          await this.savedHead(db, projectId);
          await this.documents.approveBuildRequestHead(db, projectId, user, id, sourceRevision, sourceDigest);
        } catch (error) {
          if (!(error instanceof ProjectDocumentError)) throw error;
          if (error.status !== 409) throw error;
          const state = error.metadata?.liveHead;
          throw new BuildServiceError(state === "pending" ? "saved_head_pending" :
            state === "unstorable" ? "saved_head_unstorable" : "stale_snapshot", 409);
        }
        if ((await db.query("SELECT id FROM stt_build_requests WHERE project_id=$1 AND outcome IS NULL", [projectId])).rows[0]) {
          throw new BuildServiceError("build_request_open", 409);
        }
        // The last delivered timeline for this Editor can be worked on again
        // without a second job when the approved script bytes are identical.
        const previous = (await db.query<RequestRow>(REQUEST +
          " AND r.editor_id=$2 AND r.outcome IN ('approved','needs_changes')" +
          " ORDER BY r.sent_at DESC,r.id DESC LIMIT 1", [projectId, editor])).rows[0];
        const priorJobId = previous && verified(previous) ? previous.job_id ?? previous.reuse_job_id : null;
        const sameScript = previous?.source_digest === sourceDigest;
        await db.query("INSERT INTO stt_build_requests(project_id,id,producer_id,editor_id,kind,note," +
          "source_revision,source_digest,reuse_job_id,update_from_job_id,request_email) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
        [projectId, id, actor, editor, kind, note, sourceRevision, sourceDigest,
          sameScript ? priorJobId : null, sameScript ? null : priorJobId, this.email ? "pending" : null]);
        const row = (await db.query<RequestRow>(REQUEST + " AND r.id=$2", [projectId, id])).rows[0]!;
        if (lockScript && !await this.auth.holdScriptLock(db, projectId)) {
          await this.auth.changeScriptLock(db, projectId, actor, true);
        }
        return this.view(projectId, row, actor, role);
      }));
  }

  async read(projectId: string, user: User, requestId?: string) {
    if (!validProjectUuid(projectId) || (requestId !== undefined && !validProjectUuid(requestId))) return invalid();
    return await this.readRequest(projectId, user, requestId, false);
  }

  async listUnread(user: User) {
    const db = await this.pool.connect();
    let projects: readonly { project_id: string }[];
    try {
      projects = (await db.query<{ project_id: string }>(
        "SELECT project_id FROM stt_build_requests WHERE outcome IS NULL AND " +
        "((editor_id=$1 AND editor_seen_at IS NULL) OR " +
        "(producer_id=$1 AND video_url IS NOT NULL AND producer_seen_at IS NULL)) " +
        "ORDER BY sent_at DESC,id", [user.principalId])).rows;
    } finally {
      db.release?.();
    }
    const messages = [];
    for (const { project_id: projectId } of projects) {
      // A former recipient can remain on the request after their project access changes.
      const request = await this.readRequest(projectId, user, undefined, true).catch((error: unknown) => {
        if (error instanceof ProjectAuthError && (error.status === 403 || error.code === "project_archived")) return null;
        throw error;
      });
      if (request?.unread) messages.push({ projectId, id: request.id, kind: request.kind,
        ready: request.producerId === user.principalId, producerName: request.producerName });
    }
    return messages;
  }

  private async readRequest(projectId: string, user: User, requestId: string | undefined, unread: boolean) {
    return await this.auth.withAuthorizedMutation(projectId, user, unread ? "preview_build" : "view_build_results", async (db, actor, { role }) => {
      if (role !== "producer" && role !== "editor") return forbidden();
      const row = (await db.query<RequestRow>(REQUEST +
        " AND ($2::uuid IS NULL AND r.outcome IS NULL OR r.id=$2)" +
        " AND ($3 OR (r.editor_id=$4 AND r.outcome IS DISTINCT FROM 'taken_back'))", [projectId, requestId ?? null, role === "producer", actor])).rows[0];
      if (!row && requestId !== undefined) throw new BuildServiceError("not_found", 404);
      if (!row || (unread && !unreadFor(row, actor, role))) return null;
      const names = await this.auth.historyAuthorNamesInTransaction(db, projectId, [row.producer_id, row.editor_id]);
      return this.view(projectId, row, actor, role, names);
    });
  }

  async change(projectId: string, user: User, requestId: string, command: Command, input?: unknown) {
    if (!validProjectUuid(projectId) || !validProjectUuid(requestId)) return invalid();
    const value = command === "deliver" ? videoLink(input) : input;
    if (command === "review" && value !== "approved" && value !== "needs_changes") return invalid();
    if (command === "edit" && value !== "sent" && value !== "started") return invalid();
    const changesLock = command === "review" || command === "take-back" || command === "edit";
    const action = changesLock ? "lock_script" : "preview_build";
    return await retrySerializable(() =>
      this.auth.withAuthorizedMutation(projectId, user, action, async (db, actor, { role }) => {
        const args = [projectId, requestId];
        const row = (await db.query<RequestRow>(REQUEST + " AND r.id=$2 FOR UPDATE OF r", args)).rows[0];
        if (!row) throw new BuildServiceError("not_found", 404);
        if (role !== "producer" && (role !== "editor" || actor !== row.editor_id)) return forbidden();
        if ((command === "reuse" || command === "deliver") && role !== "editor") return forbidden();
        if (((command === "take-back" || command === "edit" && value === "sent") && row.outcome === "taken_back") ||
            (command === "review" && row.outcome === value) ||
            (command === "deliver" && row.video_url === value)) return this.view(projectId, row, actor, role);
        if (row.outcome !== null) return transition();

        if (command === "seen") {
          if (role === "producer" && (row.video_url === null || actor !== row.producer_id)) return transition();
          const field = role === "producer" ? "producer_seen_at" : "editor_seen_at";
          await db.query("UPDATE stt_build_requests SET " + field + "=now() " +
            "WHERE project_id=$1 AND id=$2 AND " + field + " IS NULL", args);
        } else if (command === "edit") {
          // The Editor may have started since the question was shown. Ask again
          // using the new state rather than applying the wrong confirmation.
          if ((value === "sent") !== (row.started_at === null)) return transition();
          if (value === "sent") await takeBackForProducerEdit(db, projectId, actor);
        } else if (command === "take-back") {
          if (row.job_id !== null) {
            // Lock the dispatch so take-back cannot race a lease or status change.
            // An interrupted job keeps its reconciliation state after the request closes.
            const job = (await db.query<{ status: BuildStatus }>(
              "SELECT status FROM stt_build_dispatches WHERE project_id=$1 AND job_id=$2 FOR UPDATE",
              [projectId, row.job_id])).rows[0];
            if (!job || !["cancelled", "verified_native", "waiting_reconcile"].includes(job.status)) return transition();
          }
          await db.query("UPDATE stt_build_requests SET outcome='taken_back',resolved_by=$3 " +
            "WHERE project_id=$1 AND id=$2", [...args, actor]);
        } else if (command === "reuse") {
          if (row.reuse_job_id === null || !verified(row)) return transition();
          await db.query("UPDATE stt_build_requests SET started_at=now() " +
            "WHERE project_id=$1 AND id=$2 AND started_at IS NULL", args);
        } else if (command === "deliver") {
          if (!verified(row) || row.started_at === null || row.video_url !== null) return transition();
          await db.query("UPDATE stt_build_requests SET video_url=$3,video_email=$4 WHERE project_id=$1 AND id=$2",
            [...args, value, this.email ? "pending" : null]);
        } else {
          if (row.video_url === null) return transition();
          await db.query("UPDATE stt_build_requests SET outcome=$3,resolved_by=$4 WHERE project_id=$1 AND id=$2",
            [...args, value, actor]);
        }
        if (changesLock && await this.auth.holdScriptLock(db, projectId)) {
          await this.auth.changeScriptLock(db, projectId, actor, false);
        }
        const saved = (await db.query<RequestRow>(REQUEST + " AND r.id=$2", args)).rows[0]!;
        return this.view(projectId, saved, actor, role);
      }));
  }
}
