import { ProjectAuthError, type ProjectAuthorizationService, type SqlClient } from "@vera/project-authorization";
import { ProjectDocumentError, type ProjectDocumentService } from "@vera/project-documents";

import { type BuildClock, validProjectUuid } from "./pairing.js";
import { reconcileBuildLease } from "./status.js";
import { BuildServiceError, checkedNow, retrySerializable, safeNumber, type BuildStatus, type SavedHeadBuildGuard } from "./submission.js";

type User = Parameters<ProjectAuthorizationService["authorizeRequest"]>[1];
type Kind = "rough_cut" | "finished_video";
type Outcome = "taken_back" | "approved" | "needs_changes";
type Command = "take-back" | "seen" | "reuse" | "deliver" | "review";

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

function view(row: RequestRow, actor: string, role: string) {
  const status = row.outcome ?? (row.video_url !== null ? "ready_to_watch" :
    row.started_at === null ? "sent" : verified(row) ?
      row.kind === "finished_video" ? "polishing" : "exporting" : "building");
  return {
    id: row.id, producerId: row.producer_id, editorId: row.editor_id, kind: row.kind, note: row.note,
    checkpointId: row.id, sourceRevision: safeNumber(row.source_revision), sourceDigest: row.source_digest,
    status, jobId: row.job_id ?? row.reuse_job_id, jobStatus: row.status, reasonCode: row.reason_code,
    reusesTimeline: row.reuse_job_id !== null, updateFromJobId: row.update_from_job_id, videoUrl: row.video_url,
    unread: (role === "editor" && actor === row.editor_id && row.outcome === null && row.editor_seen_at === null) ||
      (role === "producer" && actor === row.producer_id && row.video_url !== null && row.producer_seen_at === null),
  };
}

export async function takeBackForProducerEdit(db: SqlClient, projectId: string, actor: string): Promise<void> {
  await db.query("UPDATE stt_build_requests SET outcome='taken_back',resolved_by=$2 " +
    "WHERE project_id=$1 AND outcome IS NULL AND started_at IS NULL", [projectId, actor]);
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
    private readonly auth: ProjectAuthorizationService,
    private readonly documents: ProjectDocumentService,
    private readonly savedHead: SavedHeadBuildGuard,
    private readonly clock: BuildClock = () => new Date(),
  ) {}

  async send(projectId: string, user: User, input: Record<string, unknown>) {
    const { requestId, editorId, kind, note, sourceRevision, sourceDigest } = input;
    if (!validProjectUuid(projectId) || !validProjectUuid(requestId) || !validProjectUuid(editorId) ||
        (kind !== "rough_cut" && kind !== "finished_video") ||
        typeof note !== "string" || note.length > 8000 || note.includes("\0") ||
        typeof sourceRevision !== "number" || !Number.isSafeInteger(sourceRevision) || sourceRevision < 0 ||
        typeof sourceDigest !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(sourceDigest)) return invalid();
    const id = requestId.toLowerCase();
    const editor = editorId.toLowerCase();
    return await retrySerializable(() =>
      this.auth.withAuthorizedMutation(projectId, user, "approve_checkpoint", async (db, actor, { role }) => {
        const prior = (await db.query<RequestRow>(REQUEST + " AND r.id=$2", [projectId, id])).rows[0];
        if (prior) {
          if (prior.producer_id !== actor || prior.editor_id !== editor || prior.kind !== kind ||
              prior.note !== note || safeNumber(prior.source_revision) !== sourceRevision ||
              prior.source_digest !== sourceDigest) throw new BuildServiceError("idempotency_conflict", 409);
          return view(prior, actor, role);
        }
        await this.auth.resolveBuildRequestEditor(db, projectId, editor);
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
        // The approved bytes stay pinned. For timeline reuse, compare only
        // the content of those checkpoints, ignoring collaboration bookkeeping.
        const previous = (await db.query<RequestRow>(REQUEST +
          " AND r.editor_id=$2 AND r.outcome IN ('approved','needs_changes')" +
          " ORDER BY r.sent_at DESC,r.id DESC LIMIT 1", [projectId, editor])).rows[0];
        const priorJobId = previous && verified(previous) ? previous.job_id ?? previous.reuse_job_id : null;
        const sameScript = previous && priorJobId !== null && (previous.source_digest === sourceDigest ||
          (await db.query<{ matches: boolean }>(
            "SELECT (old.document_json::jsonb - $4::text[]) = (fresh.document_json::jsonb - $4::text[]) AS matches " +
            "FROM stt_document_checkpoints old JOIN stt_document_checkpoints fresh USING (project_id) " +
            "WHERE old.project_id=$1 AND old.checkpoint_id=$2 AND fresh.checkpoint_id=$3",
            [projectId, previous.id, id, ["liveHeadSequence", "liveStateVector", "liveContentHash", "rowEditRevision"]],
          )).rows[0]?.matches === true);
        await db.query("INSERT INTO stt_build_requests(project_id,id,producer_id,editor_id,kind,note," +
          "source_revision,source_digest,reuse_job_id,update_from_job_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [projectId, id, actor, editor, kind, note, sourceRevision, sourceDigest,
          sameScript ? priorJobId : null, sameScript ? null : priorJobId]);
        const row = (await db.query<RequestRow>(REQUEST + " AND r.id=$2", [projectId, id])).rows[0]!;
        return view(row, actor, role);
      }, undefined, [editor], { allowMissingParticipants: true }));
  }

  async read(projectId: string, user: User, requestId?: string) {
    if (!validProjectUuid(projectId) || (requestId !== undefined && !validProjectUuid(requestId))) return invalid();
    return await retrySerializable(() =>
      this.auth.withAuthorizedMutation(projectId, user, "view_build_results", async (db, actor, { role }) => {
        if (role !== "producer" && role !== "editor") return forbidden();
        const unreadDelivery = "(r.producer_id=$4 AND r.video_url IS NOT NULL AND r.producer_seen_at IS NULL)";
        const row = (await db.query<RequestRow>(REQUEST +
          " AND ($2::uuid IS NULL AND (r.outcome IS NULL OR ($3 AND " + unreadDelivery + ")) OR r.id=$2)" +
          " AND ($3 OR r.editor_id=$4) ORDER BY " + unreadDelivery + " DESC, r.sent_at DESC, r.id DESC LIMIT 1",
          [projectId, requestId ?? null, role === "producer", actor])).rows[0];
        if (!row && requestId !== undefined) throw new BuildServiceError("not_found", 404);
        if (!row) return null;
        if (row.job_id && (row.status === "leased" || row.status === "running")) {
          const job = await reconcileBuildLease(db, projectId, row.job_id, checkedNow(this.clock));
          row.status = job.status;
          row.reason_code = job.reason_code;
        }
        return view(row, actor, role);
      }));
  }

  async change(projectId: string, user: User, requestId: string, command: Command, input?: unknown) {
    if (!validProjectUuid(projectId) || !validProjectUuid(requestId)) return invalid();
    const value = command === "deliver" ? videoLink(input) : input;
    if (command === "review" && value !== "approved" && value !== "needs_changes") return invalid();
    const action = command === "review" || command === "take-back" ? "approve_checkpoint" : "preview_build";
    return await retrySerializable(() =>
      this.auth.withAuthorizedMutation(projectId, user, action, async (db, actor, { role }) => {
        const args = [projectId, requestId];
        const row = (await db.query<RequestRow>(REQUEST + " AND r.id=$2 FOR UPDATE OF r", args)).rows[0];
        if (!row) throw new BuildServiceError("not_found", 404);
        if (role !== "producer" && (role !== "editor" || actor !== row.editor_id)) return forbidden();
        if ((command === "reuse" || command === "deliver") && role !== "editor") return forbidden();
        if ((command === "take-back" && row.outcome === "taken_back") ||
            (command === "review" && row.outcome === value) ||
            (command === "deliver" && row.video_url === value)) return view(row, actor, role);
        if (row.outcome !== null && !(command === "seen" && role === "producer" &&
          actor === row.producer_id && row.video_url !== null)) return transition();

        if (command === "seen") {
          if (role === "producer" && (row.video_url === null || actor !== row.producer_id)) return transition();
          const field = role === "producer" ? "producer_seen_at" : "editor_seen_at";
          await db.query("UPDATE stt_build_requests SET " + field + "=now() " +
            "WHERE project_id=$1 AND id=$2 AND " + field + " IS NULL", args);
        } else if (command === "take-back") {
          if (row.job_id !== null) {
            const job = await reconcileBuildLease(db, projectId, row.job_id, checkedNow(this.clock));
            if (!["cancelled", "verified_native", "waiting_reconcile"].includes(job.status)) return transition();
          }
          await db.query("UPDATE stt_build_requests SET outcome='taken_back',resolved_by=$3 " +
            "WHERE project_id=$1 AND id=$2", [...args, actor]);
        } else if (command === "reuse") {
          if (row.reuse_job_id === null || !verified(row)) return transition();
          await db.query("UPDATE stt_build_requests SET started_at=now() " +
            "WHERE project_id=$1 AND id=$2 AND started_at IS NULL", args);
        } else if (command === "deliver") {
          if (!verified(row) || row.started_at === null || row.video_url !== null) return transition();
          await db.query("UPDATE stt_build_requests SET video_url=$3 WHERE project_id=$1 AND id=$2", [...args, value]);
        } else {
          if (row.video_url === null) return transition();
          await db.query("UPDATE stt_build_requests SET outcome=$3,resolved_by=$4 WHERE project_id=$1 AND id=$2",
            [...args, value, actor]);
        }
        const saved = (await db.query<RequestRow>(REQUEST + " AND r.id=$2", args)).rows[0]!;
        return view(saved, actor, role);
      }));
  }
}
