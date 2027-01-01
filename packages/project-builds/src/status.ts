import { randomUUID } from "node:crypto";

import type { ScriptDocumentV2 } from "@vera/contracts/v2";

import { CROSS_DISSOLVE_MENU_ID, EDGE_WIPE_MENU_ID, SWISH_MENU_ID, TRANSITION_MENU_BUILDS_V2, transitionMenuDescriptorV2 } from "@vera/contracts/transition-menu-v2";
import { sha256CanonicalJson } from "@vera/contracts/compiler-core";
import { checkedStoredSettings, effectiveSettings, fingerprint, ProjectDocumentError, sha256, type ProjectSettings } from "@vera/project-documents";

import {
  ProjectAuthError, type ProjectAuthorizationService, type SqlClient, type SqlPool,
} from "@vera/project-authorization";

import { type AgentCredentialInput, ProjectAgentAuthenticationService } from "./agent-auth.js";
import { type BuildProblemDetails, disclosedBuildReason, isBuildProblemCode, producerBuildProblem } from "./build-problems.js";
import { type BuildClock, validProjectUuid } from "./pairing.js";
import {
  appendEvent, assertReleaseSource, assertSubmitter, authorizeSubmitter, BuildServiceError, checkedNow, frozenSource, loadFrozen, retrySerializable, safeNumber,
  stillCurrent, type AcceptedSourceAuthority, type BuildStatus, type SavedHeadBuildGuard, verifiedPins,
  withBuildParticipants,
} from "./submission.js";

import { parsePlanObservation, parsePlanReport, parseUpdateReport, type PlanObservation } from "./update-plans.js";

type UserPrincipal = Parameters<ProjectAuthorizationService["authorizeRequest"]>[1];
const DIGEST = /^sha256:[0-9a-f]{64}$/u;
const STAGE = /^[a-z][a-z0-9_-]{0,63}$/u;
const LEASE_MS = 60_000;

interface DispatchRow {
  status: BuildStatus;
  reason_code: string | null;
  partial_project_name: string | null;
  lease_epoch: number | string;
  assigned_agent_id: string | null;
  lease_expires_at: string | Date | null;
}
const MUSIC_WARNING_CODES = new Set([
  "MUSIC_FILE_MISSING", "MUSIC_SOURCE_SHORTER", "MUSIC_SPAN_INVALID", "MUSIC_SETTINGS_UNSUPPORTED", "SPEECH_OVER_NARRATION", "MORE_MUSIC_WARNINGS",
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });
}
export interface MusicBuildWarning {
  readonly code: string;
  readonly message: string;
}
export interface LatestMusicWarnings {
  readonly buildId: string;
  readonly documentId: string;
  readonly documentRevision: number;
  readonly musicWarnings: readonly MusicBuildWarning[];
  readonly updatedAt: string;
}
interface MusicWarningsInput extends Omit<LatestMusicWarnings, "updatedAt" | "documentRevision"> {
  readonly documentDigest: string;
  readonly builtAt: string;
  readonly projectId: string;
}

function parseMusicWarningsInput(projectId: string, value: unknown): MusicWarningsInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  const input = value as Record<string, unknown>;
  const keys = ["projectId", "documentId", "documentDigest", "buildId", "builtAt", "musicWarnings"];
  if (Object.keys(input).length !== keys.length || keys.some((key) => !Object.hasOwn(input, key)) ||
      typeof input.projectId !== "string" || input.projectId.toLowerCase() !== projectId ||
      typeof input.documentId !== "string" || !UUID.test(input.documentId) ||
      typeof input.buildId !== "string" || !UUID.test(input.buildId) ||
      typeof input.documentDigest !== "string" || !DIGEST.test(input.documentDigest) ||
      typeof input.builtAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(input.builtAt) ||
      !Number.isFinite(Date.parse(input.builtAt)) || !Array.isArray(input.musicWarnings) || input.musicWarnings.length > 32) {
    return invalid();
  }
  const musicWarnings = input.musicWarnings.map((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
    const warning = value as Record<string, unknown>;
    if (Object.keys(warning).length !== 2 || !Object.hasOwn(warning, "code") ||
        !Object.hasOwn(warning, "message") || typeof warning.code !== "string" ||
        !MUSIC_WARNING_CODES.has(warning.code) || typeof warning.message !== "string" ||
        warning.message.length < 1 || warning.message.length > 1000 ||
        hasControlCharacter(warning.message)) return invalid();
    return { code: warning.code, message: warning.message };
  });
  return {
    projectId, documentId: input.documentId.toLowerCase(),
    documentDigest: input.documentDigest, builtAt: input.builtAt, buildId: input.buildId.toLowerCase(), musicWarnings,
  };
}

export interface BarResults {
  changed: { eventId: string; sourceId: string; zoom: number }[];
  skipped: { eventId: string; sourceId: string; reason: string }[];
}

function parseBarResults(raw: unknown): BarResults {
  function fields(value: unknown, keys: string[]): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
    const row = value as Record<string, unknown>;
    if (Object.keys(row).length !== keys.length || keys.some((key) => !Object.hasOwn(row, key))) return invalid();
    return row;
  }
  const input = fields(raw, ["changed", "skipped"]);
  const seen = new Set<string>();
  function identity(row: Record<string, unknown>) {
    if (typeof row.eventId !== "string" || !UUID.test(row.eventId) ||
        typeof row.sourceId !== "string" || !UUID.test(row.sourceId) ||
        seen.has(row.eventId.toLowerCase())) return invalid();
    seen.add(row.eventId.toLowerCase());
    return { eventId: row.eventId, sourceId: row.sourceId };
  }
  if (!Array.isArray(input.changed) || input.changed.length > 1000 ||
      !Array.isArray(input.skipped) || input.skipped.length > 1000) return invalid();
  const changed = input.changed.map((value) => {
    const row = fields(value, ["eventId", "sourceId", "zoom"]);
    if (typeof row.zoom !== "number" || !Number.isFinite(row.zoom) || row.zoom <= 1 || row.zoom > 1.4) return invalid();
    return { ...identity(row), zoom: row.zoom };
  });
  const skipped = input.skipped.map((value) => {
    const row = fields(value, ["eventId", "sourceId", "reason"]);
    if (typeof row.reason !== "string" || !/^[a-z][a-z0-9_]{0,63}$/u.test(row.reason)) return invalid();
    return { ...identity(row), reason: row.reason };
  });
  return { changed, skipped };
}

/** Small browser-only projection; never drives the build state machine. */
export interface LatestBuildDisplay extends Partial<BuildProblemDetails> {
  readonly projectId: string;
  readonly jobId: string;
  readonly targetId: string | null;
  readonly revision: number;
  readonly documentDigest: string;
  readonly mode: "free" | "studio";
  readonly status: BuildStatus;
  readonly stageKey: string | null;
  readonly leaseEpoch: number;
  readonly buildElapsedMs: number | null;
  readonly superseded?: true;
}

function verifiedElapsedMs(submitted: Date | string | null, verified: Date | string | null): number | null {
  if (submitted == null || verified == null) return null;
  const elapsed = new Date(verified).getTime() - new Date(submitted).getTime();
  return Number.isSafeInteger(elapsed) && elapsed >= 0 ? elapsed : null;
}

export interface StageProgress {
  readonly leaseEpoch: number;
  readonly status: "running" | "needs_action" | "waiting_reconcile" | "failed";
  readonly stageKey: string;
  readonly receiptDigest: string | null;
  readonly reasonCode: string | null;
  readonly partialProjectName?: string;
}
export interface VerifiedInspection {
  readonly kind: "synthetic" | "verified_package" | "native_readback";
  readonly stageKey: string;
  readonly receiptDigest: string;
  readonly outputDigest: string;
  readonly verificationDigest: string;
}
/** Trust boundary: a real inspector must *independently* validate stored effects
 * and readback, not simply echo an agent's claims. No inspector = no proof. */
export interface IndependentEvidenceInspector {
  /** Installed by trusted backend infrastructure, never supplied by HTTP.
   * Independently inspect the frozen job, exact target and stored effects;
   * machine reports and native start responses alone are not verification. */
  inspect(db: SqlClient, projectId: string, jobId: string, stageKey: string,
    receiptDigest: string): Promise<VerifiedInspection | null>;
}

function validId(value: unknown): value is string {
  return validProjectUuid(value);
}
function validEpoch(epoch: unknown): epoch is number {
  return typeof epoch === "number" && Number.isSafeInteger(epoch) && epoch > 0;
}
function validReason(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && /^[a-z][a-z0-9_]{0,79}$/u.test(value));
}
function validStage(value: unknown): value is string {
  return typeof value === "string" && STAGE.test(value);
}
function validDigest(value: unknown): value is string {
  return typeof value === "string" && DIGEST.test(value);
}
function invalid(): never { throw new BuildServiceError("invalid_build_request", 400); }

async function dispatchForUpdate(db: SqlClient, projectId: string, jobId: string): Promise<DispatchRow> {
  const row = (await db.query<DispatchRow>(
    "SELECT status,reason_code,partial_project_name,lease_epoch,assigned_agent_id,lease_expires_at " +
      "FROM stt_build_dispatches WHERE project_id=$1 AND job_id=$2 FOR UPDATE",
    [projectId, jobId],
  )).rows[0];
  if (!row) throw new BuildServiceError("not_found", 404);
  return row;
}
async function checkLease(db: SqlClient, projectId: string, jobId: string,
  agentId: string, epoch: number, now: string): Promise<DispatchRow> {
  const row = await dispatchForUpdate(db, projectId, jobId);
  assertLease(row, agentId, epoch, now);
  return row;
}

function assertLease(row: DispatchRow, agentId: string, epoch: number, now: string): void {
  if (row.assigned_agent_id !== agentId || safeNumber(row.lease_epoch) !== epoch ||
      !["leased", "running"].includes(row.status) || row.lease_expires_at === null ||
      new Date(row.lease_expires_at).getTime() <= new Date(now).getTime()) {
    throw new BuildServiceError("lease_conflict", 409);
  }
}

export type PrepareFrozenPageInputs = (input: {
  projectId: string;
  payloadId: string;
  principal: UserPrincipal;
  revision: number;
  digest: string;
  document: ScriptDocumentV2;
  settings: ProjectSettings;
  signal: AbortSignal;
}) => Promise<{ projectRoot: string; handoff: unknown } | undefined>;

export class ProjectBuildStatusService {
  constructor(
    private readonly pool: SqlPool,
    private readonly auth: ProjectAuthorizationService,
    private readonly agents: ProjectAgentAuthenticationService,
    private readonly sources?: AcceptedSourceAuthority,
    private readonly clock: BuildClock = () => new Date(),
    private readonly evidenceInspector?: IndependentEvidenceInspector,
    private readonly preparePageInputs?: PrepareFrozenPageInputs,
    private readonly applySavedHead?: SavedHeadBuildGuard,
  ) {}

  /** Store only the music-warning projection of a local successful build report. */
  async publishMusicWarnings(projectId: string, editor: UserPrincipal, raw: unknown): Promise<void> {
    if (!validId(projectId)) return invalid();
    const input = parseMusicWarningsInput(projectId.toLowerCase(), raw);
    await this.auth.withAuthorizedMutation(projectId, editor, "preview_build", async (db) => {
      const head = (await db.query<{ document_json: string; revision: number | string }>(
        "SELECT document_json,revision FROM stt_document_heads WHERE project_id=$1 AND document_id=$2 FOR SHARE",
        [projectId, input.documentId],
      )).rows[0];
      if (!head || sha256CanonicalJson(JSON.parse(head.document_json)) !== input.documentDigest) return invalid();
      const now = checkedNow(this.clock);
      if (Date.parse(input.builtAt) > Date.parse(now) + 60_000) return invalid();
      await db.query(
        "INSERT INTO stt_project_latest_music_warnings(project_id,document_id,document_revision," +
          "build_id,music_warnings,built_at,updated_at) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7) " +
          "ON CONFLICT(project_id) DO UPDATE SET document_id=EXCLUDED.document_id," +
          "document_revision=EXCLUDED.document_revision,build_id=EXCLUDED.build_id," +
          "music_warnings=EXCLUDED.music_warnings,built_at=EXCLUDED.built_at,updated_at=EXCLUDED.updated_at " +
          "WHERE (stt_project_latest_music_warnings.document_revision,stt_project_latest_music_warnings.built_at) " +
          "< (EXCLUDED.document_revision,EXCLUDED.built_at)",
        [projectId, input.documentId, safeNumber(head.revision), input.buildId,
          JSON.stringify(input.musicWarnings), input.builtAt, now],
      );
    });
  }

  async latestMusicWarnings(projectId: string, viewer: UserPrincipal): Promise<LatestMusicWarnings | null> {
    if (!validId(projectId)) return invalid();
    return await this.auth.withAuthorizedMutation(projectId, viewer, "view_build_results", async (db) => {
      const row = (await db.query<{
        document_id: string; document_revision: number | string; build_id: string;
        music_warnings: MusicBuildWarning[] | string; updated_at: Date | string;
      }>(
        "SELECT document_id,document_revision,build_id,music_warnings,updated_at " +
          "FROM stt_project_latest_music_warnings WHERE project_id=$1",
        [projectId],
      )).rows[0];
      if (!row) return null;
      const warnings = typeof row.music_warnings === "string" ? JSON.parse(row.music_warnings) as unknown : row.music_warnings;
      return { buildId: row.build_id, documentId: row.document_id,
        documentRevision: safeNumber(row.document_revision),
        musicWarnings: warnings as MusicBuildWarning[],
        updatedAt: new Date(row.updated_at).toISOString() };
    });
  }

  /** Observe the newest submission, including terminal ones, without reconciling
   * leases or reading frozen script/settings content. A single statement binds
   * dispatch and stage to the same project, job and lease epoch, and checks
   * whether the script has since been saved at another revision. */
  async latestDisplay(projectId: string, viewer: UserPrincipal): Promise<LatestBuildDisplay | null> {
    if (!validId(projectId)) return invalid();
    return await this.auth.withAuthorizedMutation(projectId, viewer, "view_build_results", async (db, _actor, { role }) => {
      const row = (await db.query<{
        project_id: string; job_id: string; target_id: string;
        expected_revision: number | string; document_digest: string;
        mode: LatestBuildDisplay["mode"]; status: BuildStatus;
        reason_code: string | null; partial_project_name: string | null;
        lease_epoch: number | string; lease_expires_at: Date | string | null;
        stage_key: string | null; submitted_at: Date | string | null; verified_at: Date | string | null;
        superseded: boolean;
      }>(
        "SELECT s.project_id,s.id AS job_id,s.target_id,s.expected_revision,s.document_digest,s.mode," +
          "d.status,d.reason_code,d.partial_project_name,d.lease_epoch,d.lease_expires_at,e.stage_key,s.submitted_at,v.verified_at," +
          "NOT EXISTS (SELECT 1 FROM stt_document_heads h WHERE h.project_id=s.project_id " +
          "AND h.revision=s.expected_revision AND h.content_digest=s.document_digest) AS superseded " +
          "FROM (SELECT project_id,id,target_id,expected_revision,document_digest,mode,submitted_at " +
          "FROM stt_build_submissions WHERE project_id=$1 AND job_kind='build' ORDER BY submitted_at DESC,id DESC LIMIT 1) s " +
          "JOIN stt_build_dispatches d ON d.project_id=s.project_id AND d.job_id=s.id " +
          "LEFT JOIN LATERAL (SELECT stage_key FROM stt_build_events " +
          "WHERE project_id=s.project_id AND job_id=s.id AND lease_epoch=d.lease_epoch " +
          "ORDER BY id DESC LIMIT 1) e ON true " +
          "LEFT JOIN LATERAL (SELECT created_at AS verified_at FROM stt_build_events " +
          "WHERE project_id=s.project_id AND job_id=s.id AND lease_epoch=d.lease_epoch " +
          "AND ((s.mode='free' AND status='verified_package' AND evidence_kind='verified_package') " +
          "OR (s.mode='studio' AND status='verified_native' AND evidence_kind='native_readback')) " +
          "ORDER BY id DESC LIMIT 1) v ON true",
        [projectId],
      )).rows[0];
      if (!row) return null;
      const active = row.status === "leased" || row.status === "running";
      const expired = active && (row.lease_expires_at === null ||
        new Date(row.lease_expires_at).getTime() <= Date.parse(checkedNow(this.clock)));
      const status = expired ? "waiting_reconcile" : row.status;
      const ready = (row.mode === "free" && status === "verified_package") ||
        (row.mode === "studio" && status === "verified_native");
      return {
        projectId: row.project_id, jobId: row.job_id, targetId: ready ? row.target_id : null,
        revision: safeNumber(row.expected_revision), documentDigest: row.document_digest,
        mode: row.mode, status, leaseEpoch: safeNumber(row.lease_epoch),
        stageKey: status === "running" && validStage(row.stage_key) ? row.stage_key : null,
        buildElapsedMs: ready ? verifiedElapsedMs(row.submitted_at, row.verified_at) : null,
        ...producerBuildProblem(role, row.reason_code, row.partial_project_name),
        ...(row.superseded && { superseded: true }),
      };
    });
  }

  /** Scoped discovery only; discovering a job never assigns or authorizes an effect. */
  private async agentSupports(db: SqlClient, projectId: string, agentId: string, capability: string) {
    const agent = (await db.query<{ capabilities: { supported?: unknown } }>(
      "SELECT capabilities FROM stt_project_build_agents WHERE project_id=$1 AND id=$2",
      [projectId, agentId],
    )).rows[0];
    return Array.isArray(agent?.capabilities.supported) && agent.capabilities.supported.includes(capability);
  }

  private async recordPlanObservation(db: SqlClient, projectId: string, agentId: string, now: string,
    observation: PlanObservation): Promise<void> {
    await db.query(
      "INSERT INTO stt_update_plan_observations(project_id,agent_id,document_id,baseline_id,timeline_name,timeline_digest,observed_at) " +
      "VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (project_id,agent_id,document_id) DO UPDATE SET " +
      "baseline_id=excluded.baseline_id,timeline_name=excluded.timeline_name,timeline_digest=excluded.timeline_digest,observed_at=excluded.observed_at " +
      "WHERE stt_update_plan_observations.observed_at<=excluded.observed_at",
      [projectId, agentId, observation.documentId, observation.baseline?.id ?? null,
        observation.baseline?.timelineName ?? null, observation.timelineDigest, now],
    );
  }

  async observeUpdatePlanTarget(input: AgentCredentialInput, raw: unknown): Promise<void> {
    const observation = parsePlanObservation(raw);
    await this.agents.withAuthenticatedAgent(input, async (db, agentId, now) => {
      const projectId = input.projectId as string;
      if (!input.supportsUpdatePlan || !await this.agentSupports(db, projectId, agentId, "update_plan_v1")) {
        throw new BuildServiceError("invalid_transition", 409);
      }
      await this.recordPlanObservation(db, projectId, agentId, now, observation);
    });
  }

  async reportUpdatePlan(input: AgentCredentialInput, jobId: string, epoch: number, raw: unknown): Promise<void> {
    if (!validId(input.projectId) || !validId(jobId) || !validEpoch(epoch) || !input.supportsUpdatePlan) return invalid();
    const report = parsePlanReport(raw);
    await this.agents.withAuthenticatedAgent(input, async (db, agentId, now) => {
      const projectId = input.projectId as string;
      const dispatch = await dispatchForUpdate(db, projectId, jobId);
      const frozen = await loadFrozen(db, projectId, jobId);
      if (frozen.row.job_kind !== "update_plan") throw new BuildServiceError("invalid_transition", 409);
      await assertSubmitter(db, this.auth, frozen.row);
      const content = { ...report, scriptDigest: frozen.row.document_digest };
      const planDigest = fingerprint({ ...content, snapshotDigest: frozen.row.snapshot_digest });
      const result = JSON.stringify({ ...content, planDigest });
      if (dispatch.status === "plan_ready" || dispatch.status === "refused") {
        if (dispatch.assigned_agent_id !== agentId || safeNumber(dispatch.lease_epoch) !== epoch) {
          throw new BuildServiceError("lease_conflict", 409);
        }
        const prior = (await db.query<{ matches: boolean }>(
          "SELECT result=$3::jsonb AS matches FROM stt_update_plans WHERE project_id=$1 AND job_id=$2",
          [projectId, jobId, result],
        )).rows[0];
        if (!prior?.matches) throw new BuildServiceError("idempotency_conflict", 409);
        return;
      }
      assertLease(dispatch, agentId, epoch, now);
      if (!await verifiedPins(db, projectId, frozen.pins, this.sources)) {
        throw new BuildServiceError("source_unverified", 409);
      }
      const status = report.refusal ? "refused" : "plan_ready";
      await db.query("INSERT INTO stt_update_plans(project_id,job_id,result) VALUES($1,$2,$3)",
        [projectId, jobId, result]);
      await db.query("UPDATE stt_build_dispatches SET status=$3,reason_code=$4,lease_expires_at=NULL,updated_at=$5 " +
        "WHERE project_id=$1 AND job_id=$2", [projectId, jobId, status, report.refusal, now]);
      await appendEvent(db, projectId, jobId, status, epoch, now, report.refusal, agentId, "update_plan", planDigest);
    }, { jobId });
  }

  async readUpdatePlan(projectId: string, viewer: UserPrincipal, jobId: string) {
    if (!validId(projectId) || !validId(jobId)) return invalid();
    return await this.auth.withAuthorizedMutation(projectId, viewer, "view_build_results", async db => {
      const frozen = await loadFrozen(db, projectId, jobId);
      if (frozen.row.job_kind !== "update_plan") throw new BuildServiceError("not_found", 404);
      const dispatch = await dispatchForUpdate(db, projectId, jobId);
      const stored = (await db.query<{ result: ReturnType<typeof parsePlanReport> &
        { scriptDigest: string; planDigest: string } }>(
        "SELECT result FROM stt_update_plans WHERE project_id=$1 AND job_id=$2", [projectId, jobId],
      )).rows[0]?.result ?? null;
      const now = checkedNow(this.clock);
      const target = stored ? (await db.query(
        "SELECT 1 FROM stt_update_plan_observations o JOIN stt_project_build_agents a " +
        "ON a.project_id=o.project_id AND a.id=o.agent_id AND a.revoked_at IS NULL " +
        "WHERE o.project_id=$1 AND o.agent_id=$2 AND o.document_id=$3 " +
        "AND o.baseline_id IS NOT DISTINCT FROM $4 AND o.timeline_name IS NOT DISTINCT FROM $5 " +
        "AND o.timeline_digest IS NOT DISTINCT FROM $6 AND o.observed_at>$7",
        [projectId, dispatch.assigned_agent_id, frozen.row.document_id, stored.baseline?.id ?? null,
          stored.baseline?.timelineName ?? null, stored.timelineDigest, new Date(Date.parse(now) - LEASE_MS).toISOString()],
      )).rows.length > 0 : false;
      const outOfDate = !await stillCurrent(db, frozen.row) || (stored !== null && !target);
      return { status: outOfDate ? "out_of_date" : dispatch.status, plan: stored };
    });
  }

  async reportUpdateApply(input: AgentCredentialInput, jobId: string, epoch: number, raw: unknown): Promise<void> {
    if (!validId(input.projectId) || !validId(jobId) || !validEpoch(epoch) || !input.supportsUpdateApply) return invalid();
    const report = parseUpdateReport(raw);
    await this.agents.withAuthenticatedAgent(input, async (db, agentId, now) => {
      const projectId = input.projectId as string;
      const dispatch = await dispatchForUpdate(db, projectId, jobId);
      const { row } = await loadFrozen(db, projectId, jobId);
      if (row.job_kind !== "update_apply" || row.update_request?.agentId !== agentId)
        throw new BuildServiceError("invalid_transition", 409);
      await assertSubmitter(db, this.auth, row);
      const result = JSON.stringify(report);
      const prior = (await db.query<{ matches: boolean }>(
        "SELECT result=$3::jsonb AS matches FROM stt_update_plans WHERE project_id=$1 AND job_id=$2",
        [projectId, jobId, result],
      )).rows[0];
      const sameAttempt = dispatch.assigned_agent_id === agentId && safeNumber(dispatch.lease_epoch) === epoch;
      if (prior) {
        if (!sameAttempt) throw new BuildServiceError("lease_conflict", 409);
        if (!prior.matches) throw new BuildServiceError("idempotency_conflict", 409);
        return;
      }
      // Cancellation ends the write lease. Only the assigned attempt can
      // still deliver its report through this endpoint.
      const cancelledAttempt = sameAttempt && dispatch.status === "waiting_reconcile" &&
        dispatch.reason_code === "cancelled" && dispatch.lease_expires_at === null;
      if (!cancelledAttempt) assertLease(dispatch, agentId, epoch, now);
      const status = report.status === "stopped" ? "waiting_reconcile" :
        report.status === "refused" ? "refused" : "update_finished";
      await db.query("INSERT INTO stt_update_plans(project_id,job_id,result) VALUES($1,$2,$3)", [projectId, jobId, result]);
      await db.query("UPDATE stt_build_dispatches SET status=$3,reason_code=$4,lease_expires_at=NULL,updated_at=$5 " +
        "WHERE project_id=$1 AND job_id=$2", [projectId, jobId, status, report.reason, now]);
      await appendEvent(db, projectId, jobId, status, epoch, now, report.reason, agentId, "update_apply");
    }, { jobId });
  }

  async readUpdateReport(projectId: string, viewer: UserPrincipal, jobId: string) {
    if (!validId(projectId) || !validId(jobId)) return invalid();
    return await this.auth.withAuthorizedMutation(projectId, viewer, "view_build_results", async db => {
      const { row } = await loadFrozen(db, projectId, jobId);
      if (row.job_kind !== "update_apply") throw new BuildServiceError("not_found", 404);
      const dispatch = await dispatchForUpdate(db, projectId, jobId);
      const report = (await db.query<{ result: ReturnType<typeof parseUpdateReport> }>(
        "SELECT result FROM stt_update_plans WHERE project_id=$1 AND job_id=$2", [projectId, jobId],
      )).rows[0]?.result ?? null;
      return { status: dispatch.status, reasonCode: dispatch.reason_code, report };
    });
  }

  async pollQueued(input: AgentCredentialInput): Promise<readonly string[]> {
    return await this.agents.withAuthenticatedAgent(input, async (db, agentId, now) => {
      const plans = input.supportsUpdatePlan && await this.agentSupports(db, input.projectId as string, agentId, "update_plan_v1");
      const applies = input.supportsUpdateApply &&
        await this.agentSupports(db, input.projectId as string, agentId, "studio_readback_v1");
      const rows = await db.query<{ job_id: string }>(
        // An old Release without a recorded approval can never be claimed.
        "SELECT d.job_id FROM stt_build_dispatches d " +
          "JOIN stt_build_submissions s ON s.project_id=d.project_id AND s.id=d.job_id " +
          "WHERE d.project_id=$1 AND (s.build_class='preview' OR s.source_kind='approved_checkpoint') " +
          "AND (s.job_kind='build' OR (s.job_kind='update_plan' AND $4) OR " +
            "(s.job_kind='update_apply' AND $5 AND s.update_request->>'agentId'=($2::uuid)::text)) " +
          "AND ((d.status='queued' AND d.assigned_agent_id IS NULL AND d.lease_expires_at IS NULL) " +
            "OR (s.job_kind<>'build' AND d.assigned_agent_id=$2::uuid AND d.status IN ('leased','running') " +
            "AND d.lease_expires_at<=$3)) " +
          // Nor can a build whose submitter's membership has changed. Listing one
          // would hide newer work behind it.
          (this.auth.sharedCatalog
            ? "AND EXISTS (SELECT 1 FROM public.project_members m JOIN public.users u ON u.id=m.user_id " +
              "WHERE m.project_id=s.project_id AND m.user_id=s.submitted_by AND u.admission_disabled=false " +
              "AND m.version=s.submitter_membership_version " +
              "AND u.admission_generation=s.submitter_admission_generation) "
            : "AND EXISTS (SELECT 1 FROM vera_project_members m JOIN vera_identity_actors a ON a.id=m.actor_id " +
              "WHERE m.project_id=s.project_id AND m.actor_id=s.submitted_by AND m.active=true " +
              "AND a.disabled_at IS NULL " +
              "AND (s.submitter_membership_version IS NULL OR m.version=s.submitter_membership_version)) ") +
          "ORDER BY d.updated_at,d.job_id LIMIT 50",
        [input.projectId, agentId, now, Boolean(plans), Boolean(applies)],
      );
      return rows.rows.map(({ job_id }) => job_id);
    });
  }

  /** Redacted durable event/evidence readback, authorized on every request. */
  async get(projectId: string, viewer: UserPrincipal, jobId: string) {
    if (!validId(projectId) || !validId(jobId)) return invalid();
    return await this.auth.withAuthorizedMutation(projectId, viewer, "view_build_results", async (db, _actor, { role }) => {
      const frozen = await loadFrozen(db, projectId, jobId);
      // History describes the submitted snapshot, not today's project head or qualification list.
      const raw = (() => {
        try {
          return checkedStoredSettings(JSON.parse(frozen.row.settings_json), projectId).settings;
        } catch {
          throw new BuildServiceError("tampered_snapshot", 409);
        }
      })();
      const dispatch = await dispatchForUpdate(db, projectId, jobId);
      // A crashed/offline worker must not appear indefinitely "running" after
      // its transport lease expires. Reconcile once on authorized readback;
      // never re-queue an uncertain stage or discard its earlier receipts.
      const now = checkedNow(this.clock);
      if (frozen.row.job_kind === "build" && (dispatch.status === "leased" || dispatch.status === "running") &&
          dispatch.lease_expires_at !== null &&
          new Date(dispatch.lease_expires_at).getTime() <= new Date(now).getTime()) {
        await db.query(
          "UPDATE stt_build_dispatches SET status='waiting_reconcile'," +
            "reason_code='lease_expired',lease_expires_at=NULL,updated_at=$3 " +
            "WHERE project_id=$1 AND job_id=$2",
          [projectId, jobId, now],
        );
        await appendEvent(db, projectId, jobId, "waiting_reconcile",
          safeNumber(dispatch.lease_epoch), now, "lease_expired", dispatch.assigned_agent_id);
        dispatch.status = "waiting_reconcile";
        dispatch.reason_code = "lease_expired";
      }
      const events = (await db.query<{
        id: string; lease_epoch: string | number; status: BuildStatus;
        stage_key: string | null; evidence_kind: string; receipt_digest: string | null;
        reason_code: string | null;
      }>(
        "SELECT id::text,lease_epoch,status,stage_key,evidence_kind,receipt_digest,reason_code " +
          "FROM stt_build_events WHERE project_id=$1 AND job_id=$2 ORDER BY id",
        [projectId, jobId],
      )).rows.map((event) => ({
        eventId: event.id, leaseEpoch: safeNumber(event.lease_epoch),
        status: event.status, stageKey: event.stage_key,
        evidenceKind: event.evidence_kind, receiptDigest: event.receipt_digest,
        reasonCode: disclosedBuildReason(event.reason_code, role),
      }));
      const evidence = (await db.query<{
        stage_key: string; receipt_digest: string; output_digest: string;
        verification_digest: string; evidence_kind: string;
      }>(
        "SELECT stage_key,receipt_digest,output_digest,verification_digest,evidence_kind " +
          "FROM stt_build_evidence WHERE project_id=$1 AND job_id=$2 ORDER BY created_at,id",
        [projectId, jobId],
      )).rows;
      const effective = effectiveSettings(raw);
      const appliedSettings = {
        videoFormat: effective.videoFormat,
        imageBackground: effective.imageBackground,
        presenterImage: {
          stillContentHash: raw.schemaVersion === "authoring-project-settings/v2"
            ? raw.framingProfile?.stillContentHash ?? null : null,
          wide: effective.framingProfile.wide,
          tight: effective.framingProfile.tight,
        },
        hideEncodedBars: raw.hideEncodedBars === true,
        imageMotionDefault: raw.imageMotionDefault ?? null,
        visualOnlyStillDurationMs: raw.visualOnlyStillDurationMs ?? null,
      };
      const barHiding = appliedSettings.hideEncodedBars ? (await db.query<BarResults>(
        "SELECT b.changed,b.skipped FROM stt_build_bar_results b WHERE b.project_id=$1 AND b.job_id=$2 " +
          "AND EXISTS (SELECT 1 FROM stt_build_evidence e JOIN stt_build_events v ON v.id=e.event_id " +
          "WHERE e.project_id=b.project_id AND e.job_id=b.job_id AND e.receipt_digest=b.receipt_digest " +
          "AND e.stage_key='verifying_import_package' AND e.evidence_kind='verified_package' " +
          "AND v.lease_epoch=b.lease_epoch)",
        [projectId, jobId],
      )).rows[0] ?? null : null;
      return {
        jobId, targetId: frozen.row.target_id, buildClass: frozen.row.build_class,
        ...(frozen.row.job_kind !== "build" && { jobKind: frozen.row.job_kind }),
        mode: frozen.row.mode, revision: safeNumber(frozen.row.expected_revision),
        documentDigest: frozen.row.document_digest,
        source: frozenSource(frozen.row),
        settingsRevision: safeNumber(frozen.row.settings_revision),
        settingsDigest: frozen.row.settings_digest,
        appliedSettings, barHiding,
        snapshotDigest: frozen.row.snapshot_digest,
        selectedSources: frozen.pins,
        status: dispatch.status, reasonCode: disclosedBuildReason(dispatch.reason_code, role),
        ...producerBuildProblem(role, dispatch.reason_code, dispatch.partial_project_name),
        leaseEpoch: safeNumber(dispatch.lease_epoch), events, evidence,
        // Never return raw stored authoring JSON, local paths, credentials or agent tokens.
      };
    });
  }

  /** Claim gives a bounded *transport* lease only, never permission for native effects. */
  async claim(input: AgentCredentialInput, jobId: string): Promise<{
    jobId: string; leaseEpoch: number; leaseExpiresAt: string; snapshotDigest: string;
  }> {
    if (!validId(input.projectId) || !validId(jobId)) return invalid();
    const outcome = await this.agents.withAuthenticatedAgent(input, async (db, agentId, now) => {
      const projectId = input.projectId as string;
      const frozen = await loadFrozen(db, projectId, jobId);
      const dispatch = await dispatchForUpdate(db, projectId, jobId);
      const plan = frozen.row.job_kind === "update_plan";
      const apply = frozen.row.job_kind === "update_apply";
      if (apply && (!input.supportsUpdateApply || frozen.row.update_request?.agentId !== agentId))
        throw new BuildServiceError("invalid_transition", 409);
      const restart = (plan || apply) && dispatch.assigned_agent_id === agentId &&
        ["leased", "running"].includes(dispatch.status) && dispatch.lease_expires_at !== null &&
        Date.parse(new Date(dispatch.lease_expires_at).toISOString()) <= Date.parse(now);
      if (!restart && (dispatch.status !== "queued" || dispatch.assigned_agent_id !== null ||
          dispatch.lease_expires_at !== null)) {
        throw new BuildServiceError("invalid_transition", 409);
      }
      const capability = plan ? "update_plan_v1" :
        frozen.row.mode === "free" ? "free_package_v1" : "studio_readback_v1";
      if ((plan && !input.supportsUpdatePlan) || !await this.agentSupports(db, projectId, agentId, capability)) {
        throw new BuildServiceError("invalid_transition", 409);
      }
      await assertSubmitter(db, this.auth, frozen.row);
      const available = plan || apply || await stillCurrent(db, frozen.row);
      const sourcesVerified = available && (apply || await verifiedPins(db, projectId, frozen.pins, this.sources));
      if (!available || !sourcesVerified) {
        const status = available ? "blocked" : "stale_snapshot";
        const reason = available ? "source_unverified" : "stale_snapshot";
        await db.query(
          "UPDATE stt_build_dispatches SET status=$3,reason_code=$4,updated_at=$5 " +
            "WHERE project_id=$1 AND job_id=$2",
          [projectId, jobId, status, reason, now],
        );
        await appendEvent(db, projectId, jobId, status, safeNumber(dispatch.lease_epoch), now, reason);
        return { refused: reason } as const;
      }
      const epoch = safeNumber(dispatch.lease_epoch) + 1;
      const expires = new Date(new Date(now).getTime() + LEASE_MS).toISOString();
      await db.query(
        "UPDATE stt_build_dispatches SET status='leased',reason_code=NULL," +
          "assigned_agent_id=$3,lease_epoch=$4,lease_expires_at=$5,updated_at=$6 " +
          "WHERE project_id=$1 AND job_id=$2 AND lease_epoch=$7",
        [projectId, jobId, agentId, epoch, expires, now, dispatch.lease_epoch],
      );
      await appendEvent(db, projectId, jobId, "leased", epoch, now, null, agentId);
      return { jobId, leaseEpoch: epoch, leaseExpiresAt: expires,
        snapshotDigest: frozen.row.snapshot_digest };
    }, { jobId });
    if ("refused" in outcome) {
      throw new BuildServiceError(outcome.refused === "stale_snapshot" ? "stale_snapshot" : "source_unverified", 409);
    }
    return outcome;
  }

  private async readFrozenForAgent(input: AgentCredentialInput, jobId: string, epoch: number) {
    if (!validId(input.projectId) || !validId(jobId) || !validEpoch(epoch)) return invalid();
    const outcome = await this.agents.withAuthenticatedAgent(input, async (db, agentId, now) => {
      const projectId = input.projectId as string;
      const dispatch = await checkLease(db, projectId, jobId, agentId, epoch, now);
      const frozen = await loadFrozen(db, projectId, jobId);
      if ((frozen.row.job_kind === "update_plan" && !input.supportsUpdatePlan) ||
          (frozen.row.job_kind === "update_apply" && !input.supportsUpdateApply)) {
        throw new BuildServiceError("invalid_transition", 409);
      }
      await assertSubmitter(db, this.auth, frozen.row);
      // Recheck mutable head + selected accepted pins immediately before worker materialization.
      if (!await this.frozenInputIsCurrent(db, frozen)) {
        await db.query(
          "UPDATE stt_build_dispatches SET status='stale_snapshot',reason_code='stale_snapshot'," +
            "lease_expires_at=NULL,updated_at=$3 WHERE project_id=$1 AND job_id=$2",
          [projectId, jobId, now],
        );
        await appendEvent(db, projectId, jobId, "stale_snapshot",
          safeNumber(dispatch.lease_epoch), now, "stale_snapshot", agentId);
        return { refused: "stale_snapshot" } as const;
      }
      // An item absent from a partial inventory has unknown availability.
      const missing = await db.query<{ item_id: string }>(
        "SELECT item_id FROM stt_resolve_items WHERE project_id=$1 AND agent_id=$2 " +
          "AND item_id IN ($3,$4,$5) AND missing_since IS NOT NULL ORDER BY item_id",
        [projectId, agentId, CROSS_DISSOLVE_MENU_ID, EDGE_WIPE_MENU_ID, SWISH_MENU_ID],
      );
      const missingResolveTransitions = missing.rows.flatMap(({ item_id }) => {
        const effect = transitionMenuDescriptorV2(item_id)?.effect;
        return effect ? [effect] : [];
      });
      // Swish is tested in one Resolve version. In any other, or on a computer that has never
      // been checked, the Build uses a named Cut (#2557).
      const { rowTransitions } = JSON.parse(frozen.row.document_json) as Pick<ScriptDocumentV2, "rowTransitions">;
      if (!missingResolveTransitions.includes("Swish") && rowTransitions?.some(({ effect }) => effect === "Swish")) {
        const computer = await db.query<{ resolve_version: string | null }>(
          "SELECT resolve_version FROM stt_resolve_computers WHERE project_id=$1 AND agent_id=$2", [projectId, agentId]);
        const version = computer.rows[0]?.resolve_version;
        if (!TRANSITION_MENU_BUILDS_V2.swish.some(build => build === version)) missingResolveTransitions.push("Swish");
      }
      return { submitter: frozen.row.submitted_by, manifest: {
          ...(missingResolveTransitions.length ? { missingResolveTransitions } : {}),
          jobId, targetId: frozen.row.target_id, projectId,
          documentJson: frozen.row.document_json, documentDigest: frozen.row.document_digest,
          documentRevision: safeNumber(frozen.row.expected_revision),
          source: frozenSource(frozen.row),
          settingsJson: frozen.row.settings_json, settingsDigest: frozen.row.settings_digest,
          settingsRevision: safeNumber(frozen.row.settings_revision),
          selectedSources: frozen.pins, snapshotDigest: frozen.row.snapshot_digest,
          buildClass: frozen.row.build_class, mode: frozen.row.mode,
          ...(frozen.row.job_kind !== "build" && { jobKind: frozen.row.job_kind }),
          ...(frozen.row.update_request && { update: frozen.row.update_request }),
          ...(frozen.row.production_notes_json !== null && {
            productionNotesJson: frozen.row.production_notes_json,
            productionNotesDigest: sha256(frozen.row.production_notes_json),
          }),
      } };
    }, { jobId });
    if ("refused" in outcome) throw new BuildServiceError("stale_snapshot", 409);
    return outcome;
  }

  private async frozenInputIsCurrent(db: SqlClient, frozen: Awaited<ReturnType<typeof loadFrozen>>, lock = false) {
    // The apply agent can read frozen inputs to report an interruption even
    // after the head changes. The live check for new writes is separate.
    if (frozen.row.job_kind === "update_apply") return true;
    return (frozen.row.job_kind === "update_plan" || await stillCurrent(db, frozen.row, lock)) &&
      await verifiedPins(db, frozen.row.project_id, frozen.pins, this.sources);
  }

  /** Keep the submitter's membership, frozen-input authority and lease locked through HTTP enqueue. */
  async deliverFrozenToAgent(input: AgentCredentialInput, jobId: string, epoch: number, enqueue: () => void): Promise<void> {
    await this.agents.withAuthenticatedAgent(input, async (db, agentId, now) => {
      const projectId = input.projectId as string;
      const dispatch = await checkLease(db, projectId, jobId, agentId, epoch, now);
      const frozen = await loadFrozen(db, projectId, jobId);
      if ((frozen.row.job_kind === "update_plan" && !input.supportsUpdatePlan) ||
          (frozen.row.job_kind === "update_apply" && !input.supportsUpdateApply)) {
        throw new BuildServiceError("invalid_transition", 409);
      }
      await assertSubmitter(db, this.auth, frozen.row);
      if (!await this.frozenInputIsCurrent(db, frozen, true)) throw new BuildServiceError("stale_snapshot", 409);
      assertLease(dispatch, agentId, epoch, checkedNow(this.clock));
      enqueue();
    }, { jobId, delivery: true });
  }

  /** Private manifest read for the active transport lease. */
  async frozenForAgent(input: AgentCredentialInput, jobId: string, epoch: number) {
    return (await this.readFrozenForAgent(input, jobId, epoch)).manifest;
  }

  /** Transfer one pinned page so a slow page can be retried independently. */
  async frozenPageForAgent(input: AgentCredentialInput, jobId: string, epoch: number,
    payloadId: string, signal: AbortSignal) {
    if (!validId(payloadId)) return invalid();
    const { manifest, submitter } = await this.readFrozenForAgent(input, jobId, epoch);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
    // The Research reader may need its own database connection.
    const pageInputs = await this.preparePageInputs?.({
      projectId: manifest.projectId, payloadId, principal: { principalKind: "user", principalId: submitter },
      revision: manifest.documentRevision, digest: manifest.documentDigest,
      document: JSON.parse(manifest.documentJson) as ScriptDocumentV2,
      settings: JSON.parse(manifest.settingsJson) as ProjectSettings,
      signal: deadline,
    });
    deadline.throwIfAborted();
    if (!pageInputs) throw new BuildServiceError("not_found", 404);
    // Preparation can outlast the lease or overlap a change to the saved head.
    const latest = await this.frozenForAgent(input, jobId, epoch);
    if (latest.snapshotDigest !== manifest.snapshotDigest)
      throw new BuildServiceError("stale_snapshot", 409);
    deadline.throwIfAborted();
    return { snapshotDigest: manifest.snapshotDigest, pageInputs };
  }

  /** Untrusted agent report remains labeled as untrusted, never verified-native. */
  async appendProgress(input: AgentCredentialInput, jobId: string, report: StageProgress): Promise<string> {
    if (!validId(input.projectId) || !validId(jobId) || !validEpoch(report.leaseEpoch) ||
        !["running", "needs_action", "waiting_reconcile", "failed"].includes(report.status) ||
        !validStage(report.stageKey) ||
        (report.receiptDigest !== null && !validDigest(report.receiptDigest)) ||
        !validReason(report.reasonCode)) return invalid();
    const { partialProjectName, reasonCode } = report;
    if (isBuildProblemCode(reasonCode) && (report.status !== "waiting_reconcile" || report.receiptDigest !== null)) {
      return invalid();
    }
    if (reasonCode === "stopped_partway") {
      const prefix = `VERA Delivery ${jobId.toLowerCase()} `;
      if (typeof partialProjectName !== "string" ||
          !partialProjectName.startsWith(prefix) || partialProjectName.length !== prefix.length + 12 ||
          !/^[0-9a-f]{12}$/u.test(partialProjectName.slice(prefix.length))) return invalid();
    } else if (partialProjectName !== undefined) return invalid();
    return await this.agents.withAuthenticatedAgent(input, async (db, agentId, now) => {
      const projectId = input.projectId as string;
      const dispatch = await dispatchForUpdate(db, projectId, jobId);
      const frozen = await loadFrozen(db, projectId, jobId);
      // An expired build can still receive its terminal diagnosis. The original
      // agent and epoch remain attached, and the expiry stays closed.
      const expiredBuildDiagnosis = frozen.row.job_kind === "build" && isBuildProblemCode(reasonCode) &&
        dispatch.assigned_agent_id === agentId && safeNumber(dispatch.lease_epoch) === report.leaseEpoch &&
        ((dispatch.status === "waiting_reconcile" && dispatch.reason_code === "lease_expired") ||
          ((dispatch.status === "leased" || dispatch.status === "running") && dispatch.lease_expires_at !== null &&
            new Date(dispatch.lease_expires_at).getTime() <= Date.parse(now)));
      if (!expiredBuildDiagnosis) assertLease(dispatch, agentId, report.leaseEpoch, now);
      // Trouble may be recorded; only provable work may go on.
      if (report.status === "running") {
        await assertSubmitter(db, this.auth, frozen.row);
        await assertReleaseSource(db, frozen.row);
      } else await authorizeSubmitter(db, this.auth, frozen.row);
      if (frozen.row.job_kind === "update_apply") {
        if (!input.supportsUpdateApply || report.status !== "running" || report.receiptDigest !== null ||
            (report.stageKey !== "transport" && report.stageKey !== "update_apply"))
          throw new BuildServiceError("invalid_transition", 409);
        if (report.stageKey === "update_apply") {
          try {
            await this.applySavedHead?.(db, projectId);
          } catch (error) {
            if (error instanceof ProjectDocumentError && error.status === 409)
              throw new BuildServiceError("stale_snapshot", 409);
            throw error;
          }
          if (!await stillCurrent(db, frozen.row, true) ||
              !await verifiedPins(db, projectId, frozen.pins, this.sources))
            throw new BuildServiceError("stale_snapshot", 409);
          assertLease(dispatch, agentId, report.leaseEpoch, checkedNow(this.clock));
        }
      }
      let status: BuildStatus = report.status;
      if (status === "needs_action" && report.stageKey === "transport" &&
          report.receiptDigest === null && report.reasonCode === "countdown_unavailable") {
        // Retry a missing input through a fresh lease only before any build stage began.
        const started = await db.query(
          "SELECT 1 FROM stt_build_events WHERE project_id=$1 AND job_id=$2 AND stage_key<>'transport' LIMIT 1",
          [projectId, jobId],
        );
        if (!started.rows.length) status = "blocked";
      }
      const expires = report.status === "running"
        ? new Date(new Date(now).getTime() + LEASE_MS).toISOString() : null;
      await db.query(
        "UPDATE stt_build_dispatches SET status=$3,reason_code=$4," +
          "lease_expires_at=$5,updated_at=$6,partial_project_name=$8 WHERE project_id=$1 AND job_id=$2 AND lease_epoch=$7",
        [projectId, jobId, status, reasonCode, expires, now, dispatch.lease_epoch, partialProjectName ?? null],
      );
      return await appendEvent(db, projectId, jobId, status, report.leaseEpoch,
        now, report.reasonCode, agentId, report.stageKey, report.receiptDigest);
    }, { jobId });
  }

  /** Stage an immutable projection against the current lease's package receipt.
   * It is not itself proof, and remains hidden until independent inspection. */
  async reportBarResults(input: AgentCredentialInput, jobId: string, epoch: number, raw: unknown): Promise<void> {
    if (!validId(input.projectId) || !validId(jobId) || !validEpoch(epoch)) return invalid();
    const report = parseBarResults(raw);
    await this.agents.withAuthenticatedAgent(input, async (db, agentId, now) => {
      const projectId = input.projectId as string;
      await checkLease(db, projectId, jobId, agentId, epoch, now);
      const frozen = await loadFrozen(db, projectId, jobId);
      if (frozen.row.job_kind !== "build") throw new BuildServiceError("invalid_transition", 409);
      await assertSubmitter(db, this.auth, frozen.row);
      await assertReleaseSource(db, frozen.row);
      const settings = JSON.parse(frozen.row.settings_json) as ProjectSettings;
      if (settings.hideEncodedBars !== true) throw new BuildServiceError("invalid_transition", 409);
      const receipt = (await db.query<{ receipt_digest: string }>(
        "SELECT receipt_digest FROM stt_build_events WHERE project_id=$1 AND job_id=$2 " +
          "AND agent_id=$3 AND lease_epoch=$4 AND stage_key='verifying_import_package' " +
          "AND status='running' AND evidence_kind='untrusted_report' AND receipt_digest IS NOT NULL " +
          "ORDER BY id DESC LIMIT 1", [projectId, jobId, agentId, epoch],
      )).rows[0];
      if (!receipt) throw new BuildServiceError("invalid_transition", 409);
      const changed = JSON.stringify(report.changed);
      const skipped = JSON.stringify(report.skipped);
      const existing = (await db.query<{ matches: boolean }>(
        "SELECT (lease_epoch=$3 AND receipt_digest=$4 AND changed=$5::jsonb AND skipped=$6::jsonb) AS matches " +
          "FROM stt_build_bar_results WHERE project_id=$1 AND job_id=$2",
        [projectId, jobId, epoch, receipt.receipt_digest, changed, skipped],
      )).rows[0];
      if (existing) {
        if (!existing.matches) throw new BuildServiceError("idempotency_conflict", 409);
        return;
      }
      await db.query(
        "INSERT INTO stt_build_bar_results(project_id,job_id,lease_epoch,receipt_digest,changed,skipped,recorded_at) " +
          "VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)",
        [projectId, jobId, epoch, receipt.receipt_digest, changed, skipped, now],
      );
    }, { jobId });
  }

  /** Independent verifier is mandatory; raw agent attestations cannot upgrade evidence tier. */
  async inspectEvidence(input: AgentCredentialInput, jobId: string, epoch: number,
    stageKey: string, receiptDigest: string): Promise<string> {
    if (!validId(input.projectId) || !validId(jobId) || !validEpoch(epoch) ||
        !validStage(stageKey) || !validDigest(receiptDigest)) return invalid();
    return await this.agents.withAuthenticatedAgent(input, async (db, agentId, now) => {
      const projectId = input.projectId as string;
      await checkLease(db, projectId, jobId, agentId, epoch, now);
      const frozen = await loadFrozen(db, projectId, jobId);
      if (frozen.row.job_kind !== "build") throw new BuildServiceError("invalid_transition", 409);
      await assertSubmitter(db, this.auth, frozen.row);
      // Revalidate the authority that the local agent was required to retain
      // before every stage. Revoked sources or an advanced head cannot elevate
      // an old untrusted receipt, even if an inspector is installed later.
      if (!await stillCurrent(db, frozen.row)) {
        throw new BuildServiceError("stale_snapshot", 409);
      }
      if (!await verifiedPins(db, projectId, frozen.pins, this.sources)) {
        throw new BuildServiceError("source_unverified", 409);
      }
      // Inspection must be attached to a progress receipt from this exact
      // agent, stage and lease epoch; arbitrary digests cannot be promoted.
      const reported = await db.query<{ id: string }>(
        "SELECT id::text FROM stt_build_events WHERE project_id=$1 AND job_id=$2 " +
          "AND agent_id=$3 AND lease_epoch=$4 AND stage_key=$5 AND receipt_digest=$6 " +
          "AND status='running' LIMIT 1",
        [projectId, jobId, agentId, epoch, stageKey, receiptDigest],
      );
      if (reported.rows.length !== 1) throw new BuildServiceError("invalid_transition", 409);
      if (stageKey === "verifying_import_package") {
        const prior = (await db.query<{ event_id: string }>(
          "SELECT e.event_id::text FROM stt_build_evidence e JOIN stt_build_events v ON v.id=e.event_id " +
            "WHERE e.project_id=$1 AND e.job_id=$2 AND e.stage_key=$3 AND e.receipt_digest=$4 " +
            "AND e.evidence_kind='verified_package' AND v.lease_epoch=$5 AND v.agent_id=$6",
          [projectId, jobId, stageKey, receiptDigest, epoch, agentId],
        )).rows[0];
        if (prior) return prior.event_id;
      }
      if (!this.evidenceInspector) throw new BuildServiceError("invalid_transition", 409);
      const proof = await this.evidenceInspector.inspect(db, projectId, jobId, stageKey, receiptDigest);
      if (!proof || proof.stageKey !== stageKey || proof.receiptDigest !== receiptDigest ||
          !validDigest(proof.outputDigest) || !validDigest(proof.verificationDigest) ||
          !["synthetic", "verified_package", "native_readback"].includes(proof.kind) ||
          (proof.kind === "native_readback" &&
            (frozen.row.mode !== "studio" || stageKey !== "verifying_timeline")) ||
          (proof.kind === "verified_package" && stageKey !== "verifying_import_package")) {
        throw new BuildServiceError("invalid_transition", 409);
      }
      // Studio must keep its live lease after the intermediate package proof
      // so it can continue into native build/readback without re-claiming.
      const status: BuildStatus = proof.kind === "verified_package" && frozen.row.mode === "free" ? "verified_package" :
        proof.kind === "native_readback" ? "verified_native" : "running";
      const eventId = await appendEvent(db, projectId, jobId, status, epoch, now,
        null, agentId, stageKey, receiptDigest, proof.kind);
      await db.query(
        "INSERT INTO stt_build_evidence(id,project_id,job_id,event_id,stage_key,receipt_digest," +
          "output_digest,evidence_kind,verification_digest,created_at) " +
          "VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [randomUUID(), projectId, jobId, eventId, stageKey, receiptDigest,
          proof.outputDigest, proof.kind, proof.verificationDigest, now],
      );
      if (status !== "running") {
        await db.query(
          "UPDATE stt_build_dispatches SET status=$3,lease_expires_at=NULL,updated_at=$4 " +
            "WHERE project_id=$1 AND job_id=$2",
          [projectId, jobId, status, now],
        );
      }
      return eventId;
    }, { jobId });
  }

  /** Cancelling leased/running work requires reconciliation, never another native mutation. */
  async cancel(projectId: string, user: UserPrincipal, jobId: string): Promise<BuildStatus> {
    if (!validId(projectId) || !validId(jobId)) return invalid();
    return await retrySerializable(async () =>
      await withBuildParticipants(this.pool, this.auth, projectId, user, jobId, async (db) => {
        const { role } = await this.auth.authorizeInTransaction(db, projectId, user, "preview_build");
        const frozen = await loadFrozen(db, projectId, jobId);
        if (role !== "producer") {
          if (user.principalId !== frozen.row.submitted_by &&
              !(frozen.row.build_class === "preview" && frozen.row.mode === "free")) {
            throw new ProjectAuthError("action_not_allowed", 403);
          }
          await authorizeSubmitter(db, this.auth, frozen.row);
        }
        const dispatch = await dispatchForUpdate(db, projectId, jobId);
        if (!["blocked", "queued", "leased", "running", "needs_action",
          "stale_snapshot", "failed"].includes(dispatch.status)) {
          throw new BuildServiceError("invalid_transition", 409);
        }
        const status: BuildStatus = ["leased", "running"].includes(dispatch.status)
          ? "waiting_reconcile" : "cancelled";
        const reason = status === "waiting_reconcile" && frozen.row.job_kind === "update_apply" ? "cancelled" : null;
        const now = checkedNow(this.clock);
        await db.query(
          "UPDATE stt_build_dispatches SET status=$3,reason_code=$4," +
            "lease_expires_at=NULL,updated_at=$5 WHERE project_id=$1 AND job_id=$2",
          [projectId, jobId, status, reason, now],
        );
        await appendEvent(db, projectId, jobId, status, safeNumber(dispatch.lease_epoch), now, reason);
        return status;
      }));
  }
}
