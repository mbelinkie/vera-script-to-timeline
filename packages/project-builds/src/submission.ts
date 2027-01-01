import { randomUUID } from "node:crypto";

import {
  ProjectAuthError, ProjectAuthorizationService, ProjectSerializationConflictError,
  type SqlClient, type SqlPool,
} from "@vera/project-authorization";
import {
  type CheckpointSource, type CommentAnchorResolver, fingerprint, ProjectDocumentError,
  readCheckpointSource, readProductionNotes, sha256,
} from "@vera/project-documents";

import { buildIntentFingerprint, parseBuildIntent, type BuildIntent, type SourcePin, type UpdateSelection } from "./model.js";
import { type BuildClock, validProjectUuid } from "./pairing.js";
import { parsePlanReport } from "./update-plans.js";

type Decision = Awaited<ReturnType<ProjectAuthorizationService["authorizeInTransaction"]>>;
type UserPrincipal = Parameters<ProjectAuthorizationService["authorizeRequest"]>[1];
export type BuildStatus = "blocked" | "queued" | "leased" | "running" | "needs_action" |
  "stale_snapshot" | "waiting_reconcile" | "ready_to_import" | "import_confirmed" |
  "verified_package" | "verified_native" | "plan_ready" | "update_finished" | "refused" | "failed" | "cancelled";

export class BuildServiceError extends Error {
  override readonly name = "BuildServiceError";
  constructor(
    readonly code: "invalid_build_request" | "not_found" | "idempotency_conflict" |
      "build_request_open" | "timeline_update_unavailable" | "update_plan_changed" |
      "stale_snapshot" | "tampered_snapshot" | "settings_unavailable" |
      "saved_head_pending" | "saved_head_unstorable" | "checkpoint_not_found" |
      "checkpoint_unapproved" | "checkpoint_mismatch" | "release_unapproved" |
      "submitter_access_changed" | "production_notes_too_large" |
      "source_unverified" | "invalid_transition" | "lease_conflict" | "service_unavailable",
    readonly status: 400 | 404 | 409 | 503,
  ) { super(code); }
}

/**
 * Host-installed. Runs in the submitting transaction, before the saved script is
 * read. Must hold live edits off until commit, and refuse with the live state in
 * `metadata.liveHead` while an accepted live edit is not in the saved script, or
 * when a live sequence is given and the live script is at another one.
 */
export type SavedHeadBuildGuard = (db: SqlClient, projectId: string, liveSequence?: number) => Promise<void>;

/**
 * Host-installed. Called only for a Preview that passed its permission and repeat
 * checks and then met live edits this host has not saved. Saves them if this
 * Preview would then be made; otherwise saves nothing and says why it would not.
 */
export type SaveForPreview = (projectId: string, intent: BuildIntent & { buildClass: "preview" }) =>
  Promise<"saved" | "saved_head_pending" | "saved_head_unstorable" | "stale_snapshot">;

export interface AcceptedSourceAuthority {
  /** Trusted backend adapter. Must read *accepted*, versioned records using this exact SQL transaction.
   * Hold any mutable acceptance state stable until the transaction ends.
   * A user-supplied list, #158 observation or general Research access is NOT an implementation. */
  verifySelected(db: SqlClient, projectId: string, selected: readonly SourcePin[]):
    Promise<readonly SourcePin[] | null>;
}

export interface BuildReceipt {
  readonly jobId: string;
  readonly targetId: string;
  readonly status: BuildStatus;
  readonly reasonCode: "source_unverified" | null;
  readonly duplicateDelivery: boolean;
  readonly snapshotDigest: string;
}

export interface FrozenRow {
  id: string;
  project_id: string;
  target_id: string;
  submitted_by: string;
  request_digest: string;
  build_class: BuildIntent["buildClass"];
  job_kind: "build" | "update_plan" | "update_apply";
  update_request: (UpdateSelection & { agentId: string }) | null;
  mode: BuildIntent["mode"];
  expected_revision: number | string;
  document_id: string;
  document_json: string;
  document_digest: string;
  settings_revision: number | string;
  settings_json: string;
  settings_digest: string;
  snapshot_digest: string;
  /** Null when the script never had a production note. */
  production_notes_json: string | null;
  /** Null only on rows older than migration 006. */
  source_kind: "saved_head" | "approved_checkpoint" | null;
  checkpoint_id: string | null;
  /** Null only on rows older than migration 007. */
  submitter_membership_version: number | null;
  /** Shared mode only. */
  submitter_admission_generation: string | null;
}

/** The immutable script a build froze. `kind` is null when an old row never recorded it. */
export interface FrozenBuildSource {
  readonly kind: FrozenRow["source_kind"];
  readonly documentId: string;
  readonly revision: number;
  readonly digest: string;
  readonly checkpointId: string | null;
}

export function frozenSource(row: FrozenRow): FrozenBuildSource {
  return { kind: row.source_kind, documentId: row.document_id, revision: safeNumber(row.expected_revision),
    digest: row.document_digest, checkpointId: row.checkpoint_id };
}

/** Same bound as the script and the settings, and as migration 009. */
const MAX_PRODUCTION_NOTES_BYTES = 524_288;

interface HeadRow {
  document_id: string;
  revision: number | string;
  document_json: string;
  content_digest: string;
}
interface SettingsRow {
  settings_revision: number | string;
  settings_json: string;
  content_digest: string;
}

export function safeNumber(value: number | string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new BuildServiceError("tampered_snapshot", 409);
  return n;
}

export function checkedNow(clock: BuildClock): string {
  const now = clock();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw Error("invalid_service_clock");
  return now.toISOString();
}

function validStoredJson(json: string, projectId: string, documentId?: string): boolean {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const record = parsed as Record<string, unknown>;
    return validProjectUuid(record.projectId) &&
      record.projectId.toLowerCase() === projectId.toLowerCase() &&
      (documentId === undefined || (validProjectUuid(record.id) &&
        record.id.toLowerCase() === documentId.toLowerCase()));
  } catch { return false; }
}

function verifyStoredBytes(json: string, digest: string, projectId: string, id?: string): void {
  if (sha256(json) !== digest || !validStoredJson(json, projectId, id)) {
    throw new BuildServiceError("tampered_snapshot", 409);
  }
}

/** Never let a mutable or untrusted source selection become a verified source pin. */
export async function verifiedPins(
  db: SqlClient, projectId: string, selected: readonly SourcePin[],
  authority?: AcceptedSourceAuthority,
): Promise<boolean> {
  if (selected.length === 0) return true;
  if (!authority) return false;
  const records = await authority.verifySelected(db, projectId, selected);
  if (!records || records.length !== selected.length) return false;
  const expected = new Map(selected.map((pin) => [pin.sourceId, pin]));
  const seen = new Set<string>();
  for (const record of records) {
    const original = expected.get(record.sourceId);
    if (!original || seen.has(record.sourceId) ||
        original.revision !== record.revision || original.sha256 !== record.sha256) return false;
    seen.add(record.sourceId);
  }
  return seen.size === selected.length;
}

export function snapshotFingerprint(
  row: Pick<FrozenRow, "project_id" | "target_id" | "submitted_by" |
    "build_class" | "mode" | "expected_revision" | "document_id" |
    "document_json" | "document_digest" | "settings_revision" |
    "settings_json" | "settings_digest" | "job_kind" | "update_request" | "source_kind" | "checkpoint_id" | "production_notes_json">,
  pins: readonly SourcePin[],
): string {
  return fingerprint({
    projectId: row.project_id, targetId: row.target_id, submittedBy: row.submitted_by,
    buildClass: row.build_class, mode: row.mode, revision: safeNumber(row.expected_revision),
    documentId: row.document_id, documentJson: row.document_json,
    documentDigest: row.document_digest, settingsRevision: safeNumber(row.settings_revision),
    settingsJson: row.settings_json, settingsDigest: row.settings_digest,
    selectedSources: pins,
    ...(row.job_kind !== "build" && { jobKind: row.job_kind }),
    ...(row.update_request && { update: row.update_request }),
    // Rows older than migration 006 keep the digest they were stored with.
    ...(row.source_kind === null ? {} : { sourceKind: row.source_kind, checkpointId: row.checkpoint_id }),
    // A build without production notes keeps the digest it always had.
    ...(row.production_notes_json === null ? {} : { productionNotes: row.production_notes_json }),
  });
}

export async function loadFrozen(db: SqlClient, projectId: string, jobId: string): Promise<{
  row: FrozenRow; pins: SourcePin[];
}> {
  const result = await db.query<FrozenRow>(
    "SELECT id,project_id,target_id,submitted_by,request_digest,build_class,mode,job_kind,update_request," +
      "expected_revision,document_id,document_json,document_digest,settings_revision," +
      "settings_json,settings_digest,snapshot_digest,source_kind,checkpoint_id,production_notes_json," +
      "submitter_membership_version,submitter_admission_generation::text FROM stt_build_submissions " +
      "WHERE project_id=$1 AND id=$2", [projectId, jobId],
  );
  const row = result.rows[0];
  if (!row) throw new BuildServiceError("not_found", 404);
  const pins = (await db.query<{ source_id: string; source_revision: string; source_digest: string }>(
    "SELECT source_id,source_revision,source_digest FROM stt_build_source_pins " +
      "WHERE project_id=$1 AND job_id=$2 ORDER BY source_id",
    [projectId, jobId],
  )).rows.map((pin) => ({
    sourceId: pin.source_id, revision: pin.source_revision, sha256: pin.source_digest,
  }));
  verifyStoredBytes(row.document_json, row.document_digest, projectId, row.document_id);
  verifyStoredBytes(row.settings_json, row.settings_digest, projectId);
  if (snapshotFingerprint(row, pins) !== row.snapshot_digest) {
    throw new BuildServiceError("tampered_snapshot", 409);
  }
  return { row, pins };
}

/** Any change to the submitter's membership since submitting ends the build's
 * authority, so removal is final even if the person is invited back. */
function assertSameAccess(auth: ProjectAuthorizationService, row: FrozenRow, decision: Decision): void {
  // Development databases may hold builds older than the record; shared mode never accepts one.
  if (row.submitter_membership_version === null && !auth.sharedCatalog) return;
  if (row.submitter_membership_version !== decision.membershipVersion ||
      row.submitter_admission_generation !== (decision.admissionGeneration ?? null)) {
    throw new BuildServiceError("submitter_access_changed", 409);
  }
}

/** The submitter must still hold the permission. Returns their current decision. */
export async function authorizeSubmitter(
  db: SqlClient, auth: ProjectAuthorizationService, row: FrozenRow,
): Promise<Decision> {
  const decision = await auth.authorizeInTransaction(db, row.project_id,
    { principalKind: "user", principalId: row.submitted_by }, "preview_build");
  if (decision.role === "producer" || (row.build_class === "preview" && row.mode === "free")) return decision;
  if (row.build_class === "release" && row.mode === "studio") {
    const request = (await db.query<{ outcome: string | null }>(
      "SELECT outcome FROM stt_build_requests WHERE project_id=$1 AND job_id=$2 AND editor_id=$3 AND id=$4",
      [row.project_id, row.id, row.submitted_by, row.checkpoint_id],
    )).rows[0];
    if (request?.outcome === null) return decision;
    if (request) throw new BuildServiceError("invalid_transition", 409);
  }
  throw new ProjectAuthError("action_not_allowed", 403);
}

/** Required before a build may have any effect: same permission, same membership. */
export async function assertSubmitter(
  db: SqlClient, auth: ProjectAuthorizationService, row: FrozenRow,
): Promise<void> {
  assertSameAccess(auth, row, await authorizeSubmitter(db, auth, row));
}

/** Act on an existing build as `principal`, holding its submitter's membership too.
 * The shared catalog requires every person to be locked before any membership,
 * so the immutable submitter is found first, without locks. */
export async function withBuildParticipants<T>(
  pool: SqlPool, auth: ProjectAuthorizationService, projectId: string, principal: UserPrincipal,
  jobId: string, operation: (db: SqlClient) => Promise<T>,
): Promise<T> {
  let participants: string[] = [];
  if (auth.sharedCatalog) {
    const db = await pool.connect();
    try {
      participants = (await db.query<{ submitted_by: string }>(
        "SELECT submitted_by FROM stt_build_submissions WHERE project_id=$1 AND id=$2", [projectId, jobId],
      )).rows.map((row) => row.submitted_by);
    } finally { db.release?.(); }
  }
  return await auth.withAuthorizedMutation(projectId, principal, "view_build_results", operation,
    undefined, participants);
}

/** Read once, in the submitting transaction: a later note edit can never reach this build. */
async function frozenProductionNotes(
  db: SqlClient, projectId: string, source: HeadRow, resolveAnchors?: CommentAnchorResolver,
): Promise<string | null> {
  let notes;
  try {
    notes = await readProductionNotes(db, projectId,
      { revision: safeNumber(source.revision), documentJson: source.document_json }, resolveAnchors);
  } catch (error) {
    if (error instanceof ProjectDocumentError) throw new BuildServiceError("service_unavailable", 503);
    throw error;
  }
  if (notes === null) return null;
  const json = JSON.stringify(notes);
  if (Buffer.byteLength(json, "utf8") > MAX_PRODUCTION_NOTES_BYTES) {
    throw new BuildServiceError("production_notes_too_large", 409);
  }
  return json;
}

/** The approved checkpoint in this project, or a refusal. */
async function approvedCheckpoint(
  db: SqlClient, projectId: string, checkpointId: string,
): Promise<CheckpointSource> {
  let checkpoint: CheckpointSource | null;
  try {
    checkpoint = await readCheckpointSource(db, projectId, checkpointId);
  } catch (error) {
    if (error instanceof ProjectDocumentError) throw new BuildServiceError("tampered_snapshot", 409);
    throw error;
  }
  // Another project's checkpoint looks exactly like a missing one.
  if (!checkpoint) throw new BuildServiceError("checkpoint_not_found", 404);
  if (!checkpoint.approval) throw new BuildServiceError("checkpoint_unapproved", 409);
  return checkpoint;
}

/** A Release may have effects only while its frozen script is provably an approved
 * checkpoint. Older rows without that record stay readable but are refused here. */
export async function assertReleaseSource(db: SqlClient, row: FrozenRow): Promise<void> {
  if (row.build_class !== "release") return;
  if (row.source_kind !== "approved_checkpoint" || row.checkpoint_id === null) {
    throw new BuildServiceError("release_unapproved", 409);
  }
  const checkpoint = await approvedCheckpoint(db, row.project_id, row.checkpoint_id);
  if (checkpoint.documentId !== row.document_id || checkpoint.digest !== row.document_digest ||
      checkpoint.revision !== safeNumber(row.expected_revision) ||
      checkpoint.documentJson !== row.document_json) {
    throw new BuildServiceError("tampered_snapshot", 409);
  }
}

/** During delivery, lock mutable inputs through enqueue. Release uses the append-only checkpoint. */
export async function stillCurrent(db: SqlClient, row: FrozenRow, lock = false): Promise<boolean> {
  await assertReleaseSource(db, row);
  const settings = (await db.query<SettingsRow>(
    "SELECT settings_revision,settings_json,content_digest FROM stt_project_settings " +
      "WHERE project_id=$1" + (lock ? " FOR SHARE" : ""), [row.project_id],
  )).rows[0];
  if (!settings) return false;
  verifyStoredBytes(settings.settings_json, settings.content_digest, row.project_id);
  if (safeNumber(settings.settings_revision) !== safeNumber(row.settings_revision) ||
      settings.content_digest !== row.settings_digest) return false;
  if (row.build_class === "release") return true;
  const head = (await db.query<HeadRow>(
    "SELECT document_id,revision,document_json,content_digest FROM stt_document_heads " +
      "WHERE project_id=$1" + (lock ? " FOR SHARE" : ""), [row.project_id],
  )).rows[0];
  if (!head) return false;
  verifyStoredBytes(head.document_json, head.content_digest, row.project_id, head.document_id);
  return head.document_id === row.document_id &&
    safeNumber(head.revision) === safeNumber(row.expected_revision) &&
    head.content_digest === row.document_digest;
}

async function reviewedUpdate(
  db: SqlClient, projectId: string, update: UpdateSelection,
  script: Pick<FrozenRow, "document_id" | "document_digest" | "expected_revision" |
    "settings_digest" | "settings_revision" | "production_notes_json">,
  pins: readonly SourcePin[],
): Promise<NonNullable<FrozenRow["update_request"]>> {
  const saved = (await db.query<{ result: ReturnType<typeof parsePlanReport> &
    { scriptDigest: string; planDigest: string }; agent_id: string }>(
    "SELECT p.result,d.assigned_agent_id AS agent_id FROM stt_update_plans p " +
    "JOIN stt_build_dispatches d ON d.project_id=p.project_id AND d.job_id=p.job_id " +
    "JOIN stt_project_build_agents a ON a.project_id=d.project_id AND a.id=d.assigned_agent_id " +
    "WHERE p.project_id=$1 AND p.job_id=$2 AND d.status='plan_ready' AND a.revoked_at IS NULL",
    [projectId, update.planJobId],
  )).rows[0];
  if (!saved || saved.result.planDigest !== update.planDigest) {
    throw new BuildServiceError("update_plan_changed", 409);
  }
  const plan = await loadFrozen(db, projectId, update.planJobId);
  const { planDigest, ...content } = saved.result;
  if (plan.row.job_kind !== "update_plan" || content.refusal !== null ||
      fingerprint({ ...content, snapshotDigest: plan.row.snapshot_digest }) !== planDigest ||
      (update.rows !== "all_safe" && update.rows.some(id => !content.rows.some(row => row.rowId === id)))) {
    throw new BuildServiceError("update_plan_changed", 409);
  }
  if (script.document_id !== plan.row.document_id || script.document_digest !== plan.row.document_digest ||
      safeNumber(script.expected_revision) !== safeNumber(plan.row.expected_revision) ||
      script.settings_digest !== plan.row.settings_digest ||
      safeNumber(script.settings_revision) !== safeNumber(plan.row.settings_revision) ||
      script.production_notes_json !== plan.row.production_notes_json ||
      fingerprint(pins) !== fingerprint(plan.pins)) {
    throw new BuildServiceError("stale_snapshot", 409);
  }
  return { ...update, agentId: saved.agent_id };
}

function pgCode(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error) {
    const code: unknown = error.code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

export async function retrySerializable<T>(callback: () => Promise<T>): Promise<T> {
  for (let n = 0; n < 3; n++) {
    try { return await callback(); } catch (error) {
      if (error instanceof ProjectSerializationConflictError ||
          pgCode(error) === "40001" || pgCode(error) === "40P01" ||
          // Another copy of this request committed first. Its row was invisible to this
          // attempt's snapshot; the next attempt finds it and answers from it.
          pgCode(error) === "23505") {
        if (n < 2) continue;
        throw new BuildServiceError("service_unavailable", 503);
      }
      throw error;
    }
  }
  throw new BuildServiceError("service_unavailable", 503);
}

export async function appendEvent(
  db: SqlClient, projectId: string, jobId: string, status: BuildStatus,
  epoch: number, now: string, reason: string | null = null, agentId: string | null = null,
  stageKey: string | null = null, receiptDigest: string | null = null,
  evidenceKind: "untrusted_report" | "synthetic" | "verified_package" | "native_readback" = "untrusted_report",
): Promise<string> {
  const event = await db.query<{ id: string }>(
    "INSERT INTO stt_build_events(project_id,job_id,agent_id,lease_epoch,status," +
      "reason_code,stage_key,receipt_digest,created_at,evidence_kind) " +
      "VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id::text",
    [projectId, jobId, agentId, epoch, status, reason, stageKey, receiptDigest, now, evidenceKind],
  );
  return event.rows[0]!.id;
}

export class ProjectBuildSubmissionService {
  constructor(
    private readonly pool: SqlPool,
    private readonly authorization: ProjectAuthorizationService,
    private readonly savedHead: SavedHeadBuildGuard,
    private readonly sources?: AcceptedSourceAuthority,
    private readonly clock: BuildClock = () => new Date(),
    private readonly saveForPreview?: SaveForPreview,
    private readonly resolveAnchors?: CommentAnchorResolver,
  ) {}

  /** Read the one script this build may freeze, inside the submitting transaction. */
  private async source(db: SqlClient, projectId: string, intent: BuildIntent): Promise<HeadRow> {
    if (intent.buildClass === "release") {
      const checkpoint = await approvedCheckpoint(db, projectId, intent.checkpointId);
      if (checkpoint.revision !== intent.expectedRevision || checkpoint.digest !== intent.expectedDigest) {
        throw new BuildServiceError("checkpoint_mismatch", 409);
      }
      return { document_id: checkpoint.documentId, revision: checkpoint.revision,
        document_json: checkpoint.documentJson, content_digest: checkpoint.digest };
    }
    try {
      await this.savedHead(db, projectId, intent.expectedLiveSequence);
    } catch (error) {
      if (!(error instanceof ProjectDocumentError)) throw error;
      const state = error.metadata?.liveHead;
      if (state === "pending") throw new BuildServiceError("saved_head_pending", 409);
      if (state === "unstorable") throw new BuildServiceError("saved_head_unstorable", 409);
      throw error.status === 409 ? new BuildServiceError("stale_snapshot", 409)
        : new BuildServiceError("service_unavailable", 503);
    }
    const head = (await db.query<HeadRow>(
      "SELECT document_id,revision,document_json,content_digest " +
        "FROM stt_document_heads WHERE project_id=$1", [projectId],
    )).rows[0];
    if (!head) throw new BuildServiceError("not_found", 404);
    verifyStoredBytes(head.document_json, head.content_digest, projectId, head.document_id);
    if (safeNumber(head.revision) !== intent.expectedRevision ||
        head.content_digest !== intent.expectedDigest) {
      throw new BuildServiceError("stale_snapshot", 409);
    }
    return head;
  }

  async submit(projectInput: string, principal: UserPrincipal, raw: unknown,
    handoff?: { id: string; buildNewTimeline: boolean },
  ): Promise<BuildReceipt> {
    if (!validProjectUuid(projectInput)) throw new BuildServiceError("invalid_build_request", 400);
    const projectId = projectInput.toLowerCase();
    const intent = parseBuildIntent(raw);
    const requestId = handoff?.id.toLowerCase();
    if (requestId !== undefined && (!validProjectUuid(requestId) || intent.buildClass !== "release" ||
        intent.mode !== "studio" || intent.checkpointId !== requestId)) {
      throw new BuildServiceError("invalid_build_request", 400);
    }
    const requestDigest = handoff === undefined ? buildIntentFingerprint(intent) :
      fingerprint({ requestId, buildNewTimeline: handoff.buildNewTimeline, intent });
    const action = intent.buildClass === "release" && requestId === undefined ? "release_build" : "preview_build";
    const attempt = () => retrySerializable(async () =>
      await this.authorization.withAuthorizedMutation(projectId, principal, action, async (db, actorId, decision) => {
        if (requestId !== undefined && decision.role !== "editor") {
          throw new ProjectAuthError("action_not_allowed", 403);
        }
        const request = requestId === undefined ? undefined : (await db.query<{
          started_at: Date | null; update_from_job_id: string | null;
        }>(
          "SELECT started_at,update_from_job_id FROM stt_build_requests WHERE project_id=$1 AND id=$2 AND editor_id=$3 " +
            "AND outcome IS NULL AND reuse_job_id IS NULL FOR UPDATE", [projectId, requestId, actorId],
        )).rows[0];
        if (requestId !== undefined && !request) throw new BuildServiceError("not_found", 404);
        // The frozen Studio job only creates a timeline. Preserve the prior
        // working timeline unless the Editor explicitly asks for a new one.
        if (request?.update_from_job_id && !handoff?.buildNewTimeline) {
          throw new BuildServiceError("timeline_update_unavailable", 409);
        }
        // An explicit key is exclusive across accepted jobs and preflight refusals.
        // Lock *before* checking either table; retry the whole SERIALIZABLE
        // transaction when a competing writer changed the initial snapshot.
        await db.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",
          [projectId + ":" + actorId, intent.idempotencyKey]);
        // The idempotency comparison precedes head lookup: retrying a previously
        // accepted frozen request never consumes an advanced live head.
        const existing = await db.query<{
          id: string; target_id: string; request_digest: string; snapshot_digest: string;
        }>(
          "SELECT id,target_id,request_digest,snapshot_digest FROM stt_build_submissions " +
            "WHERE project_id=$1 AND submitted_by=$2 AND idempotency_key=$3",
          [projectId, actorId, intent.idempotencyKey],
        );
        const prior = existing.rows[0];
        if (prior && prior.request_digest !== requestDigest) {
          throw new BuildServiceError("idempotency_conflict", 409);
        }
        if (requestId === undefined && decision.role !== "producer" && intent.mode === "studio") {
          throw new ProjectAuthError("action_not_allowed", 403);
        }
        if (prior) {
          const frozen = await loadFrozen(db, projectId, prior.id);
          assertSameAccess(this.authorization, frozen.row, decision);
          const dispatch = (await db.query<{ status: BuildStatus; reason_code: string | null }>(
            "SELECT status,reason_code FROM stt_build_dispatches WHERE job_id=$1 AND project_id=$2",
            [prior.id, projectId],
          )).rows[0];
          if (!dispatch) throw new BuildServiceError("tampered_snapshot", 409);
          return {
            jobId: prior.id, targetId: prior.target_id,
            // The replay is informational, never proof of successful work.
            status: dispatch.status,
            reasonCode: dispatch.reason_code === "source_unverified" ? "source_unverified" as const : null,
            duplicateDelivery: true,
            snapshotDigest: frozen.row.snapshot_digest,
          };
        }
        const refusal = (await db.query<{ request_digest: string; reason_code: string }>(
          "SELECT request_digest,reason_code FROM stt_build_preflight_refusals " +
            "WHERE project_id=$1 AND submitted_by=$2 AND idempotency_key=$3",
          [projectId, actorId, intent.idempotencyKey],
        )).rows[0];
        if (refusal) {
          if (refusal.request_digest !== requestDigest) {
            throw new BuildServiceError("idempotency_conflict", 409);
          }
          return { refused: "settings_unavailable" } as const;
        }
        if (request?.started_at) throw new BuildServiceError("invalid_transition", 409);
        const source = await this.source(db, projectId, intent);
        const settings = (await db.query<SettingsRow>(
          "SELECT settings_revision,settings_json,content_digest " +
            "FROM stt_project_settings WHERE project_id=$1", [projectId],
        )).rows[0];
        // No fake settings or snapshots just to satisfy NOT NULL constraints.
        if (!settings) {
          await db.query(
            "INSERT INTO stt_build_preflight_refusals(project_id,submitted_by,idempotency_key," +
              "request_digest,expected_revision,reason_code,created_at) " +
              "VALUES($1,$2,$3,$4,$5,'settings_unavailable',$6)",
            [projectId, actorId, intent.idempotencyKey, requestDigest,
              intent.expectedRevision, checkedNow(this.clock)],
          );
          return { refused: "settings_unavailable" } as const;
        }
        verifyStoredBytes(settings.settings_json, settings.content_digest, projectId);
        const accepted = await verifiedPins(db, projectId, intent.selectedSources, this.sources);
        const jobId = randomUUID();
        const targetId = randomUUID();
        const now = checkedNow(this.clock);
        const sourceRow = {
          project_id: projectId, target_id: targetId, submitted_by: actorId,
          build_class: intent.buildClass, mode: intent.mode,
          job_kind: intent.buildClass === "preview" ? intent.jobKind ?? "build" : "build" as const,
          expected_revision: intent.expectedRevision, document_id: source.document_id,
          document_json: source.document_json, document_digest: source.content_digest,
          settings_revision: safeNumber(settings.settings_revision),
          settings_json: settings.settings_json, settings_digest: settings.content_digest,
          ...(intent.buildClass === "release"
            ? { source_kind: "approved_checkpoint" as const, checkpoint_id: intent.checkpointId }
            : { source_kind: "saved_head" as const, checkpoint_id: null }),
          production_notes_json: await frozenProductionNotes(db, projectId, source, this.resolveAnchors),
        };
        const update = intent.buildClass === "preview" && intent.update;
        const row = { ...sourceRow,
          update_request: update ? await reviewedUpdate(db, projectId, update, sourceRow, intent.selectedSources) : null };
        const snapshotDigest = snapshotFingerprint(row, intent.selectedSources);
        await db.query(
          "INSERT INTO stt_build_submissions(id,project_id,target_id,submitted_by,idempotency_key," +
            "request_digest,build_class,mode,expected_revision,document_id,document_json," +
            "document_digest,settings_revision,settings_json,settings_digest,snapshot_digest,submitted_at,source_kind,checkpoint_id," +
            "production_notes_json,submitter_membership_version,submitter_admission_generation,job_kind,update_request) " +
            "VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)",
          [jobId, projectId, targetId, actorId, intent.idempotencyKey, requestDigest,
            row.build_class, row.mode, row.expected_revision, row.document_id, row.document_json,
            row.document_digest, row.settings_revision, row.settings_json,
            row.settings_digest, snapshotDigest, now, row.source_kind, row.checkpoint_id, row.production_notes_json,
            // The column refuses 0, so an unversioned decision can never be stored.
            decision.membershipVersion ?? 0, decision.admissionGeneration ?? null, row.job_kind,
            row.update_request && JSON.stringify(row.update_request)],
        );
        for (const pin of intent.selectedSources) {
          await db.query(
            "INSERT INTO stt_build_source_pins(project_id,job_id,source_id,source_revision,source_digest) " +
              "VALUES($1,$2,$3,$4,$5)",
            [projectId, jobId, pin.sourceId, pin.revision, pin.sha256],
          );
        }
        const status = accepted ? "queued" as const : "blocked" as const;
        const reasonCode = accepted ? null : "source_unverified" as const;
        await db.query(
          "INSERT INTO stt_build_dispatches(project_id,job_id,status,reason_code,updated_at) " +
            "VALUES($1,$2,$3,$4,$5)",
          [projectId, jobId, status, reasonCode, now],
        );
        await appendEvent(db, projectId, jobId, status, 0, now, reasonCode);
        if (requestId !== undefined) {
          await db.query("UPDATE stt_build_requests SET job_id=$3,started_at=$4 WHERE project_id=$1 AND id=$2",
            [projectId, requestId, jobId, now]);
        }
        return { jobId, targetId, status, reasonCode, duplicateDelivery: false, snapshotDigest };
      }));
    const outcome = await attempt().catch(async (error: unknown) => {
      if (!this.saveForPreview || intent.buildClass !== "preview" || intent.jobKind === "update_apply" ||
          !(error instanceof BuildServiceError) || error.code !== "saved_head_pending") throw error;
      const result = await this.saveForPreview(projectId, intent);
      if (result !== "saved") throw new BuildServiceError(result, 409);
      return await attempt();
    });
    if ("refused" in outcome) throw new BuildServiceError("settings_unavailable", 409);
    return outcome;
  }

  /** Only pre-execution source blocks can be retried: failed/uncertain stages may
   * have performed native effects and must remain for explicit reconciliation.
   * A retry that still cannot run is refused and changes nothing. */
  async resume(projectInput: string, principal: UserPrincipal, jobId: string): Promise<BuildStatus> {
    if (!validProjectUuid(projectInput) || !validProjectUuid(jobId)) {
      throw new BuildServiceError("invalid_build_request", 400);
    }
    const projectId = projectInput.toLowerCase();
    return await retrySerializable(async () =>
      await withBuildParticipants(this.pool, this.authorization, projectId, principal, jobId,
        async (db) => {
          const { role } = await this.authorization.authorizeInTransaction(db, projectId, principal, "preview_build");
          const frozen = await loadFrozen(db, projectId, jobId);
          if (role !== "producer" && principal.principalId !== frozen.row.submitted_by &&
              !(frozen.row.build_class === "preview" && frozen.row.mode === "free")) {
            throw new ProjectAuthError("action_not_allowed", 403);
          }
          await assertSubmitter(db, this.authorization, frozen.row);
          const row = (await db.query<{ status: BuildStatus; lease_epoch: number | string }>(
            "SELECT status,lease_epoch FROM stt_build_dispatches " +
              "WHERE project_id=$1 AND job_id=$2 FOR UPDATE", [projectId, jobId],
          )).rows[0];
          if (!row || row.status !== "blocked") {
            throw new BuildServiceError("invalid_transition", 409);
          }
          if (!await stillCurrent(db, frozen.row)) throw new BuildServiceError("stale_snapshot", 409);
          if (!await verifiedPins(db, projectId, frozen.pins, this.sources)) {
            throw new BuildServiceError("source_unverified", 409);
          }
          const now = checkedNow(this.clock);
          await db.query(
            "UPDATE stt_build_dispatches SET status='queued',reason_code=NULL,assigned_agent_id=NULL," +
              "lease_expires_at=NULL,updated_at=$3 WHERE project_id=$1 AND job_id=$2",
            [projectId, jobId, now],
          );
          await appendEvent(db, projectId, jobId, "queued", safeNumber(row.lease_epoch), now);
          return "queued" as const;
        }));
  }
}
