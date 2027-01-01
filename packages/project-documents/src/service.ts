import { assertStandaloneClipSoundWrite, enablesStandaloneClipSound } from "./standalone-clip-sound.js";
import { isDeepStrictEqual } from "node:util";
import { assertPageWrites, editPage, pageOccurrence, pageRestorationState, pageCueRestorationState, pageCueHistoryStep, pageWriteRestorations, type PageOperation, type PageWriteCheck, type VerifiedPageEvidence } from "./page-authoring.js";
import { randomUUID } from "node:crypto";

import { applyRowEditV2, applyVisualSequenceEditV2, findYouTubePresentationOwnerV2, validYouTubePresentationCommandV2, previewSecondaryTimingReconcileV2, type AuthoringDiagnosticV2, type StashWordPlacementV2, type TrustedYouTubePresentationV2, type VisualSequenceEditCommandV2, type YouTubePresentationCommandV2 } from "@vera/contracts/authoring-v2";
import type { ReplacedShotV2 } from "@vera/contracts/authoring-v2-comments";
import {
  LOCAL_FILE_RELINK_MESSAGES, relinkLocalFileV2, type LocalFileFingerprintV2, type LocalFileRelinkV2,
} from "@vera/contracts/authoring-v2-local-relink";
import { replaceResearchClipV2, type FootageReplacementTargetV2, type VerifiedFootageReplacementV2 } from "@vera/contracts/research-clip-replacement";
import { takeUpTimedVersionV2, type TimedCutV2 } from "@vera/contracts/research-timed-version";
import { selectNewQuoteTemplatePin, type SelectableQuoteTemplate } from "@vera/contracts/quote-template-profile";
import type { TemplateLibraryService } from "@vera/contracts/template-library";
import type { DraftOccurrenceReference, PrincipalRef } from "@vera/contracts";
import { isProjectDictionaryWord, projectDictionaryWordKey, PROJECT_DICTIONARY_LIMIT } from "@vera/contracts/project-dictionary";
import type { AuthoringProjectDictionaryV1, ProjectDictionaryMutationV1, AuthoringProjectSettingsV2, ResearchClipSnapshotV2,
  ResearchFrameBindingV2, RowGapV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import {
  ProjectAuthError,
  ProjectAuthorizationService,
  ProjectSerializationConflictError,
  normalizeTrustedDisplayName,
  type SqlClient,
  type SqlPool,
} from "@vera/project-authorization";

import {
  assertFrozenQuotePinsOnPut,
  assertFrozenYouTubePresentationsOnPut,
  assertTransitionDefaultsRetained,
  youtubePresentationOwnerFingerprint,
  assertNoNewYouTubePresentations,
  checkedDocument,
  checkedSettings,
  checkedStoredSettings,
  defaultSettings,
  effectiveSettings,
  mergedSettings,
  requireJsonValue,
  requireSettingKey,
  sameSettingValue,
  settingValue,
  SettingConflictError,
  upgradeSettingsV1,
  type EffectiveProjectSettings,
  type ProjectSettings,
  type ProjectSettingKey,
  type ProjectSettingValue,
  fingerprint,
  ProjectDocumentError,
  ProjectDocumentInputError,
  requireCheckpointName,
  requireHistoryLimit,
  requireObject,
  requireRevision,
  requireTitle,
  requireUuid,
  sha256,
} from "./model.js";
import {
  completeStashReturns,
  reconcileCommentsForDocumentRevision,
  rememberStashWordPlacements,
  type CommentAnchorResolver,
  type CommentDocumentRevisionContext,
  type CommentLiveHead,
} from "./comments.js";
import { compareDocuments, compareDocumentsStructured, summarizeRevisionChange, type SemanticChange,
  type StructuredChange } from "./semantic-diff.js";
import { chooseVersionForm, SavedVersions, STORED_VERSION_COLUMNS, damagedVersion, type OpenedVersion, type StoredVersion } from "./version-storage.js";
import { applyExtrasHistory, undoResearchFollowUp } from "./extras-history.js";
import { applyExtrasStorageOperation, parseExtrasHistoryCommand, parseExtrasOperationCommand,
  canBindStashClipTrim, stashClipTrimLocked, stashClipTrimRow, supportedStashClipTrim } from "./extras-operations.js";
import { applyResearchFollowUp, parseResearchFollowUp, type ResearchFollowUp, type ResolvedFollowUpQuote } from "./research-follow-up.js";
import { assertFrozenResearchPinsOnPut, enumerateResearchOccurrences, updateResearchOccurrence } from "./research-choices.js";
import { assertRenderPresetChanges, viewRenderPresets, type ProjectRenderPresetsView, type ReadRenderPresetInventory } from "./render-presets.js";
import type { SecondaryTimingOperationInput, VerifiedSecondaryTimingEvidence } from "./secondary-timing.js";
import { presenterPaceSamples } from "./presenter-recordings.js";
import {
  checkedIdeas, checkedPromotionPositionV1, emptyIdeasV1, promoteIdeaToNoteV1,
  type IdeaOutlineV1, type IdeaItemV1,
} from "./ideas-model.js";

type Digest = string;
interface HeadRow {
  document_id: string;
  revision: string;
  document_json: string;
  content_digest: Digest;
}
interface SettingsRow {
  settings_id: string;
  settings_revision: string;
  settings_json: string;
  content_digest: Digest;
}
interface ProjectRow {
  id: string;
  title: string;
  project_version: string;
  linked_research_project_ids: string[];
}
interface MutationRow {
  request_digest: string;
  revision: string;
  content_digest: string;
}
interface IdeasHeadRow {
  document_id: string;
  revision: string;
  ideas_json: string;
  content_digest: string;
  revision_document_id: string | null;
  revision_expected: string | null;
  revision_json: string | null;
  revision_digest: string | null;
}
interface IdeasReceiptRow {
  operation: string;
  request_digest: string;
  ideas_revision: string;
  ideas_digest: string;
  document_revision: string | null;
  document_digest: string | null;
  revision_document_id: string | null;
  revision_request_digest: string | null;
  revision_json: string | null;
  revision_digest: string | null;
  revision_operation: string | null;
  revision_document_revision: string | null;
  revision_actor_id: string | null;
  revision_mutation_id: string | null;
  revision_expected: string | null;
  revision_number: string | null;
}
interface PromotionDocumentRow extends StoredVersion {
  revision: string;
  expected_revision: string | null;
  document_id: string;
  actor_id: string;
  client_mutation_id: string;
  request_digest: string;
}
interface TitleMutationRow {
  request_digest: string;
  project_version: string;
  title: string;
}
interface StoredRevisionRow extends StoredVersion {
  document_id: string;
  revision: string;
  expected_revision: string | null;
  actor_id: string;
  client_mutation_id: string;
  created_at: Date | string;
  restore_checkpoint_id: string | null;
  restore_source_revision: string | null;
  restore_source_digest: string | null;
  restored_by: string | null;
  restore_mutation_id: string | null;
}
type RevisionRow = OpenedVersion<StoredRevisionRow>;

interface CheckpointRow {
  project_id: string;
  checkpoint_id: string;
  name: string;
  source_revision: string;
  document_id: string;
  document_json: string;
  source_digest: string;
  created_by: string;
  client_mutation_id: string;
  request_digest: string;
  created_at: Date | string;
  revision_document_id: string;
  /** Null when the source version is stored as a difference. */
  revision_document_json: string | null;
  revision_digest: string;
  approved_by: string | null;
  approval_mutation_id: string | null;
  approval_request_digest: string | null;
  approved_at: Date | string | null;
}

const CHECKPOINT_COLUMNS =
  "c.project_id,c.checkpoint_id,c.name,c.source_revision::text,c.document_id," +
  "c.document_json,c.source_digest,c.created_by,c.client_mutation_id,c.request_digest,c.created_at," +
  "r.document_id AS revision_document_id,r.document_json AS revision_document_json," +
  "r.content_digest AS revision_digest,a.approved_by," +
  "a.client_mutation_id AS approval_mutation_id,a.request_digest AS approval_request_digest,a.approved_at";
const CHECKPOINT_FROM =
  " FROM stt_document_checkpoints c JOIN stt_document_revisions r" +
  " ON r.project_id=c.project_id AND r.revision=c.source_revision" +
  " LEFT JOIN stt_checkpoint_approvals a" +
  " ON a.project_id=c.project_id AND a.checkpoint_id=c.checkpoint_id";

// Restoration attribution lives in the separate append-only provenance table.
const REVISION_COLUMNS =
  "r.document_id,r.revision::text,r.expected_revision::text,r.actor_id," +
  "r.client_mutation_id," + STORED_VERSION_COLUMNS + ",r.created_at," +
  "x.checkpoint_id AS restore_checkpoint_id,x.source_revision::text AS restore_source_revision," +
  "x.source_digest AS restore_source_digest,x.restored_by," +
  "x.client_mutation_id AS restore_mutation_id";
const REVISION_FROM =
  " FROM stt_document_revisions r LEFT JOIN stt_document_restores x " +
  "ON x.project_id=r.project_id AND x.new_revision=r.revision";

export interface DocumentRevisionSummary {
  revision: number;
  expectedRevision: number | null;
  actorId: string;
  clientMutationId: string;
  digest: string;
  createdAt: string;
  restoreOrigin: { checkpointId: string; sourceRevision: number; sourceDigest: string } | null;
}
/** Presentation enrichment is list-only; immutable detail and compare receipts stay unchanged. */
export interface DocumentHistoryEntry extends DocumentRevisionSummary {
  changeSummary?: string;
  actorDisplayName?: string;
}
export interface DocumentHistoryPage {
  projectId: string;
  revisions: readonly DocumentHistoryEntry[];
  /** Exclusive cursor for the next page, or null when fully consumed. */
  nextBeforeRevision: number | null;
}
export interface DocumentRevisionView extends DocumentView {
  attribution: DocumentRevisionSummary;
}
export interface DocumentComparisonView {
  projectId: string;
  from: DocumentRevisionSummary;
  to: DocumentRevisionSummary;
  changes: readonly SemanticChange[];
  totalChanges: number;
  truncated: boolean;
  structured?: {
    changes: readonly StructuredChange[];
    totalChanges: number;
    truncated: boolean;
  };
}

export interface CheckpointApproval {
  approvedBy: string;
  approvedAt: string;
}
export interface CheckpointSummary {
  checkpointId: string;
  name: string;
  sourceRevision: number;
  sourceDigest: string;
  documentId: string;
  createdBy: string;
  createdAt: string;
  approval: CheckpointApproval | null;
}
export interface CheckpointView extends CheckpointSummary {
  projectId: string;
  document: ScriptDocumentV2;
}
export interface CheckpointHistoryEntry extends CheckpointSummary {
  createdByDisplayName?: string;
  approvedByDisplayName?: string;
}
export interface CheckpointPage {
  projectId: string;
  checkpoints: readonly CheckpointHistoryEntry[];
  nextBeforeCheckpointId: string | null;
}
export interface CheckpointCreateReceipt extends Omit<CheckpointView, "approval"> {
  /** Approval is a later independent event, never part of the creation receipt. */
  approval: null;
  clientMutationId: string;
  duplicateDelivery: boolean;
}
export interface CheckpointApprovalReceipt extends CheckpointApproval {
  projectId: string;
  checkpointId: string;
  clientMutationId: string;
  duplicateDelivery: boolean;
}

export interface CreateCheckpointInput {
  checkpointId: string;
  clientMutationId: string;
  name: string;
  sourceRevision: number;
}
export interface ApproveCheckpointInput {
  clientMutationId: string;
}
export interface SavedHeadBasis {
  projectId: string;
  revision: number;
  digest: string;
  liveSequence: number;
}

export type SavedHeadGuard = (db: SqlClient, basis: SavedHeadBasis) => Promise<void>;
export type PageWriteGuard = (db: SqlClient, projectId: string) => Promise<void>;

export interface RestoreCheckpointInput {
  expectedRevision: number;
  clientMutationId: string;
  writeSessionId?: string;
}

const MAX_COMPARISON_CHANGES = 200;

/** What the live-collaboration service needs to know about the saved heads. */
export interface LiveBasis {
  projectId: string;
  documentId: string;
  documentRevision: number;
  document: ScriptDocumentV2;
  documentUpdatedBy: string;
  ideasRevision: number;
  ideas: IdeaOutlineV1;
  documentDigest: string;
}

export interface CreateProjectInput {
  clientRequestId: string;
  projectId: string;
  title: string;
  document: ScriptDocumentV2;
  settings?: ProjectSettings;
}
export interface PutDocumentInput {
  expectedRevision: number;
  clientMutationId: string;
  document: ScriptDocumentV2;
  writeSessionId?: string;
  shotReplacement?: unknown;
}

function verifiedShotReplacement(before: ScriptDocumentV2, after: ScriptDocumentV2, input: unknown): ReplacedShotV2 {
  const value = requireObject(input);
  const id = (key: string) => {
    const original = value[key];
    requireUuid(original);
    return original as string;
  };
  const blockId = id("blockId"), slotId = id("slotId"), payloadId = id("payloadId");
  const base = { kind: "replace_research_clip" as const, blockId, slotId, payloadId };
  const { visualType } = value;
  let command: Extract<VisualSequenceEditCommandV2, { kind: "replace_research_clip" }>;
  if (visualType === "on_camera") {
    command = { ...base, visualType };
  } else if (visualType === "onscreen_placeholder" || visualType === "need_to_find" ||
      visualType === "visual_undefined" || visualType === "web_capture") {
    command = { ...base, visualType, newSlotId: id("newSlotId"), newPayloadId: id("newPayloadId") };
  } else throw new ProjectDocumentInputError("Invalid shot replacement.");
  if (fingerprint(value) !== fingerprint(command)) throw new ProjectDocumentInputError("Invalid shot replacement.");
  const sequence = (document: ScriptDocumentV2) => {
    const row = document.activeDraft.blocks.find(block => block.id === blockId);
    return row?.type === "narration" ? row.primaryVisualSequence : undefined;
  };
  const prior = sequence(before);
  const intended = prior && applyVisualSequenceEditV2(before, prior.version, command);
  const saved = sequence(after);
  // The occurrence and its coverage must match the command. Narration and
  // row versions can also change in this revision.
  if (!intended?.ok || !saved || saved.id !== prior?.id ||
      fingerprint(sequence(intended.document)?.slots) !== fingerprint(saved.slots)) {
    throw new ProjectDocumentInputError("The saved shot does not match the replacement.");
  }
  return { blockId, slotId, payloadId };
}

export interface ResearchChoiceInput {
  choice: "keep" | "update";
  occurrenceId: string;
  researchProjectId: string;
  clipId: string;
  expectedRevision: number;
  expectedClipVersion: number;
  expectedLatestVersion: number;
  clientMutationId?: string;
  writeSessionId?: string;
  /** With "update" only: the item's other changed clips, and where it goes, in the same revision. */
  followUp?: ResearchFollowUp;
}
export interface FootageReplacementRequest {
  timelineProjectId: string;
  clientMutationId: string;
  expectedRevision: number;
  expectedDigest: string;
  expectedRowEditRevision: number;
  researchProjectId: string;
  clipId: string;
  clipVersion: number;
  target: FootageReplacementTargetV2;
}

export interface FootageReplacementSave {
  expectedRevision: number;
  expectedDigest: string;
  clientMutationId: string;
  edit: { kind: "replace"; request: FootageReplacementRequest; verified: VerifiedFootageReplacementV2 } |
    /** `savedDigest`: the revision after the original, when it was saved with a `followUp` (#2229).
     * Its Undo keeps what other people have saved since; without it, nothing else may have been. */
    { kind: "undo"; originalRevision: number; savedDigest?: string } |
    /** #2465: the host verified that Research only timed this clip's words, and both cuts of a use with footage.
     * No `cut` means the use has no footage. */
    { kind: "timed"; occurrenceId: string; latest: ResearchClipSnapshotV2; cut?: TimedCutV2 };
}
/** Host port (#945): what the trusted import worker's private records prove about one pick. */
export interface LocalFileRelinkVerifier {
  /**
   * The receipt's SHA-256 and size, and those of the project copy now at the
   * receipt's locator, but only if the worker restored or reused that copy for
   * exactly this `relinkId`. Null otherwise. Every pick needs a new ID; reuse one
   * only to retry the same pick.
   */
  confirm(projectId: string, mediaReferenceId: string, relinkId: string):
    Promise<{ expected: LocalFileFingerprintV2; measured: LocalFileFingerprintV2 } | null>;
}

/**
 * Host-only (#945). The worker's `relink_local_file` runs first, with this
 * `clientMutationId` as its relink ID. Undo names the revision before the
 * relink and repeats the same relink request.
 */
export interface LocalFileRelinkSave {
  expectedRevision: number;
  expectedDigest: string;
  clientMutationId: string;
  edit: { kind: "relink"; relink: LocalFileRelinkV2 } |
    { kind: "undo"; originalRevision: number; relink: LocalFileRelinkV2 };
}
/** Internal host port only: never parsed from public API JSON. */
export interface YouTubePresentationSave {
  expectedRevision: number;
  expectedDigest: string;
  expectedRowEditRevision: number;
  clientMutationId: string;
  command: YouTubePresentationCommandV2;
  evidence?: TrustedYouTubePresentationV2;
  /** A reference to the original actor-owned ordinary authored gesture. */
  history?: { originalMutationId: string; originalCommand: YouTubePresentationCommandV2 };
}
export interface ExtrasOperationInput {
  expectedRevision: number;
  clientMutationId: string;
  /** Validated as an exact Extras command inside the authorized transaction. */
  operation: unknown;
  writeSessionId?: string;
  recordHistory?: unknown;
}
export interface PutIdeasInput {
  expectedIdeasRevision: number;
  clientMutationId: string;
  ideas: IdeaOutlineV1;
  writeSessionId?: string;
}
export interface IdeasView {
  projectId: string;
  ideasRevision: number;
  digest: string;
  ideas: IdeaOutlineV1;
}
export interface IdeasMutationReceipt {
  projectId: string;
  clientMutationId: string;
  ideasRevision: number;
  ideasDigest: string;
  duplicateDelivery: boolean;
}
export interface PromoteIdeaInput {
  expectedIdeasRevision: number;
  expectedRevision: number;
  clientMutationId: string;
  ideaId: string;
  draftBlockId: string;
  orderKey: string;
  destination: RowGapV2;
  writeSessionId?: string;
}
export interface IdeaPromotionReceipt extends IdeasMutationReceipt {
  documentRevision: number;
  documentDigest: string;
}
export interface PutSettingsInput {
  expectedSettingsRevision: number;
  clientMutationId: string;
  settings: ProjectSettings;
}
export interface PatchSettingInput {
  clientMutationId: string;
  baseSettingsRevision: number;
  setting: ProjectSettingKey;
  value: unknown;
}
export interface PatchSettingReceipt {
  projectId: string;
  clientMutationId: string;
  settingsRevision: number;
  digest: string;
  setting: ProjectSettingKey;
  value: ProjectSettingValue;
  duplicateDelivery: boolean;
}
export interface PatchProjectInput {
  writeSessionId?: string;
  expectedProjectVersion: number;
  clientMutationId: string;
  title: string;
}
export interface ProjectView {
  projectId: string;
  title: string;
  projectVersion: number;
  linkedResearchProjectIds: readonly string[];
}
export interface DocumentView {
  projectId: string;
  revision: number;
  digest: string;
  document: ScriptDocumentV2;
}
export interface SettingsView {
  projectId: string;
  settingsRevision: number;
  digest: string | null;
  settings: AuthoringProjectSettingsV2 | null;
  effective: EffectiveProjectSettings;
  renderPresets?: ProjectRenderPresetsView;
  settingChange?: {
    setting: ProjectSettingKey;
    currentValue: ProjectSettingValue;
    currentSettingsRevision: number;
    currentChangedBy: string | null;
    currentChangedAt: string;
  };
}
export interface MutationReceipt {
  projectId: string;
  clientMutationId: string;
  revision: number;
  digest: string;
  duplicateDelivery: boolean;
  /** The save succeeded, but the person should know this about it. Absent when there is nothing to say. */
  warnings?: { code: string; message: string; rowId?: string }[];
}

export interface ResearchKeepReceipt {
  projectId: string;
  choice: "keep";
  revision: number;
  digest: string;
  unchanged: true;
}

/** What a copy left out, for its receipt; nothing at all when it left nothing out. */
function savedWarnings(diagnostics: readonly AuthoringDiagnosticV2[] = []): Pick<MutationReceipt, "warnings"> {
  const warnings = diagnostics.filter((item) => item.severity === "warning")
    .map(({ code, message, blockId }) => ({ code, message, ...(blockId ? { rowId: blockId } : {}) }));
  return warnings.length ? { warnings } : {};
}

const unavailable = (): ProjectDocumentError =>
  new ProjectDocumentError("service_unavailable", 503);
const missing = (): ProjectDocumentError =>
  new ProjectDocumentError("not_found", 404);
const conflict = (metadata?: Readonly<Record<string, string | number | null>>): ProjectDocumentError =>
  new ProjectDocumentError("version_conflict", 409, metadata);
const reused = (): ProjectDocumentError =>
  new ProjectDocumentError("idempotency_conflict", 409);

function pgCode(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

// Adding a word counts the project's words, so every pair of simultaneous adds
// conflicts and one retries. Each round lets one through; three rounds are too
// few for a small team, and the random pause stops the rest colliding again.
const DICTIONARY_WRITE_ATTEMPTS = 12;
const DICTIONARY_RETRY_PAUSE_MS = 15;

/** Retry *whole* SERIALIZABLE operations only; never retry a genuine stale CAS. */
async function retryTransaction<T>(operation: () => Promise<T>, attempts = 3, pauseMs = 0): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0 && pauseMs > 0) await new Promise(resolve => setTimeout(resolve, Math.random() * pauseMs * attempt));
    try {
      return await operation();
    } catch (error) {
      if (error instanceof ProjectDocumentError || error instanceof ProjectAuthError) throw error;
      if (error instanceof ProjectSerializationConflictError ||
          pgCode(error) === "40001" || pgCode(error) === "40P01") {
        if (attempt < attempts - 1) continue;
        throw unavailable();
      }
      if (pgCode(error) === "23505") {
        throw new ProjectDocumentError("already_exists", 409);
      }
      throw unavailable();
    }
  }
  throw unavailable();
}

function actorId(principal: PrincipalRef): string {
  if (principal.principalKind !== "user") throw new ProjectDocumentInputError("Expected suite user actor.");
  return requireUuid(principal.principalId);
}
function int(value: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw unavailable();
  return number;
}
function viewProject(row: ProjectRow): ProjectView {
  // Research links are deliberately disabled; the schema also rejects nonempty arrays.
  return {
    projectId: row.id,
    title: row.title,
    projectVersion: int(row.project_version),
    linkedResearchProjectIds: row.linked_research_project_ids,
  };
}
function viewDocument(projectId: string, row: HeadRow): DocumentView {
  return { projectId, revision: int(row.revision), digest: row.content_digest,
    document: JSON.parse(row.document_json) as ScriptDocumentV2 };
}
/** Storage integrity failures are not malformed client requests. */
function verifiedSettingsRow(projectId: string, row: SettingsRow): ProjectSettings {
  try {
    if (int(row.settings_revision) < 1 || sha256(row.settings_json) !== row.content_digest) throw unavailable();
    return checkedStoredSettings(JSON.parse(row.settings_json), projectId, row.settings_id).settings;
  } catch {
    throw unavailable();
  }
}
function sameLegacyTransitionMenu(before: ScriptDocumentV2, after: ScriptDocumentV2): boolean {
  return JSON.stringify(before.scriptSettings?.transitionMenu) === JSON.stringify(after.scriptSettings?.transitionMenu);
}

function viewSettings(projectId: string, row?: SettingsRow): SettingsView {
  const settings = row ? upgradeSettingsV1(verifiedSettingsRow(projectId, row)) : null;
  return { projectId, settingsRevision: row ? int(row.settings_revision) : 0,
    digest: row?.content_digest ?? null, settings, effective: effectiveSettings(settings) };
}

// A missing head cannot be row-locked. Only its project PK collision is a
// first-save race; other unique constraints retain their usual error mapping.
class FirstSettingsInsertRace extends ProjectDocumentError {
  constructor() { super("already_exists", 409); }
}
async function retryFirstSettingsInsert<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!(error instanceof FirstSettingsInsertRace)) throw error;
    // authorized() has rolled back; retry must reauthorize and reread.
    return await operation();
  }
}

function verifiedIdeas(projectId: string, documentId: string, row: IdeasHeadRow | undefined): IdeasView {
  if (!row) {
    const ideas = emptyIdeasV1(documentId);
    return { projectId, ideasRevision: 0, digest: sha256(JSON.stringify(ideas)), ideas };
  }
  const revision = int(row.revision);
  if (revision < 1 || row.document_id !== documentId ||
      row.revision_document_id !== documentId ||
      row.revision_expected === null || int(row.revision_expected) !== revision - 1 ||
      row.ideas_json !== row.revision_json || row.content_digest !== row.revision_digest ||
      sha256(row.ideas_json) !== row.content_digest) throw unavailable();
  try {
    const ideas = checkedIdeas(JSON.parse(row.ideas_json) as unknown, documentId);
    // Normalization must never change persisted data under a verified digest.
    if (JSON.stringify(ideas) !== row.ideas_json) throw unavailable();
    return { projectId, ideasRevision: revision, digest: row.content_digest, ideas };
  } catch { throw unavailable(); }
}

function assertIdeaVersions(previous: IdeaOutlineV1, next: IdeaOutlineV1): void {
  const older = new Map(previous.items.map((item) => [item.id, item]));
  for (const item of next.items) {
    const old = older.get(item.id);
    if (!old) {
      if (item.version !== 1 || item.linkedDraftBlockIds.length || item.state !== "open") {
        throw new ProjectDocumentInputError("New Ideas must start open, unlinked, at version 1.");
      }
      continue;
    }
    // Backlinks are authored only by atomic promotion, never forged by an ordinary PUT.
    if (JSON.stringify(item.linkedDraftBlockIds) !== JSON.stringify(old.linkedDraftBlockIds)) {
      throw new ProjectDocumentInputError("Draft backlinks require promotion.");
    }
    const changed = (Object.keys(item) as Array<keyof IdeaItemV1>)
      .some((key) => key !== "version" && JSON.stringify(item[key]) !== JSON.stringify(old[key]));
    if (old.version === Number.MAX_SAFE_INTEGER && changed ||
        item.version !== old.version + (changed ? 1 : 0)) {
      throw new ProjectDocumentInputError("Invalid Idea item version transition.");
    }
  }
}

/**
 * Put merged Ideas into the stored outline's canonical order: each parent
 * followed by its children, siblings by order key. A merge can leave an Idea
 * whose parent was deleted, or two siblings with the same key; neither Idea is
 * dropped. The orphan moves to the top level and the tied key is nudged.
 */
function canonicalIdeaOrder(items: IdeaItemV1[]): IdeaItemV1[] {
  const ids = new Set(items.map((item) => item.id));
  const children = new Map<string | null, IdeaItemV1[]>();
  for (const item of items) {
    const parent = typeof item.parentId === "string" && ids.has(item.parentId) ? item.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), item]);
  }
  const out: IdeaItemV1[] = [];
  const seen = new Set<string>();
  const visit = (parentId: string | null, list: IdeaItemV1[]): void => {
    let previous: string | undefined;
    for (const item of [...list].sort((a, b) =>
      a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : a.id < b.id ? -1 : 1)) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const orderKey = previous !== undefined && typeof item.orderKey === "string" && item.orderKey <= previous
        ? previous + "!" : item.orderKey;
      previous = orderKey;
      out.push({ ...item, parentId, orderKey });
      visit(item.id, children.get(item.id) ?? []);
    }
  };
  visit(null, children.get(null) ?? []);
  // Anything unreachable (two Ideas made each other's parent) becomes top-level.
  visit(null, items.filter((item) => !seen.has(item.id)));
  return out;
}

/** Reject corrupted historical bytes, typed documents or provenance; never return partial history. */
function verifiedRevision(projectId: string, row: RevisionRow): DocumentRevisionView {
  if (sha256(row.document_json) !== row.content_digest) throw unavailable();
  let document: ScriptDocumentV2;
  try {
    document = checkedDocument(JSON.parse(row.document_json) as unknown,
      projectId, row.document_id).document;
  } catch {
    throw unavailable();
  }
  const revision = int(row.revision);
  const expectedRevision = row.expected_revision === null ? null : int(row.expected_revision);
  if ((revision === 0 && expectedRevision !== null) ||
      (revision > 0 && expectedRevision !== revision - 1)) throw unavailable();
  let createdAt: string;
  try {
    createdAt = new Date(row.created_at).toISOString();
  } catch {
    throw unavailable();
  }
  let restoreOrigin: DocumentRevisionSummary["restoreOrigin"] = null;
  if (row.restore_checkpoint_id !== null) {
    if (row.restore_source_revision === null || row.restore_source_digest === null ||
        row.restore_source_digest !== row.content_digest || row.restored_by !== row.actor_id ||
        row.restore_mutation_id !== row.client_mutation_id) throw unavailable();
    restoreOrigin = { checkpointId: row.restore_checkpoint_id,
      sourceRevision: int(row.restore_source_revision), sourceDigest: row.restore_source_digest };
  }
  return {
    projectId, revision, digest: row.content_digest, document,
    attribution: { revision, expectedRevision, actorId: row.actor_id,
      clientMutationId: row.client_mutation_id, digest: row.content_digest, createdAt, restoreOrigin },
  };
}

function asIso(value: Date | string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw unavailable();
  return date.toISOString();
}

/** Verify the immutable checkpoint against its immutable source, not just its own hash. A source stored as a
 * difference is compared by digest, so damage to its full copy cannot take the checkpoint with it. */
function verifiedCheckpoint(projectId: string, row: CheckpointRow): CheckpointView {
  const sourceRevision = int(row.source_revision);
  if (row.project_id !== projectId ||
      row.document_id !== row.revision_document_id ||
      row.source_digest !== row.revision_digest ||
      (row.revision_document_json !== null && row.document_json !== row.revision_document_json) ||
      sha256(row.document_json) !== row.source_digest ||
      row.request_digest !== fingerprint({ kind: "create_checkpoint", projectId,
        checkpointId: row.checkpoint_id, name: row.name, sourceRevision })) throw unavailable();
  let document: ScriptDocumentV2;
  try {
    document = checkedDocument(JSON.parse(row.document_json) as unknown,
      projectId, row.document_id).document;
    requireCheckpointName(row.name);
    requireUuid(row.checkpoint_id);
    requireUuid(row.client_mutation_id);
    requireUuid(row.created_by);
  } catch {
    throw unavailable();
  }
  const approval = row.approved_by === null ? null : {
    approvedBy: row.approved_by, approvedAt: asIso(row.approved_at!),
  };
  if (row.approved_by === null ?
    (row.approval_mutation_id !== null || row.approval_request_digest !== null || row.approved_at !== null) :
    (row.approval_mutation_id === null || row.approved_at === null ||
      row.approval_request_digest !== fingerprint({ kind: "approve_checkpoint", projectId,
        checkpointId: row.checkpoint_id }))) throw unavailable();
  return { projectId, checkpointId: row.checkpoint_id, name: row.name, sourceRevision,
    sourceDigest: row.source_digest, documentId: row.document_id, document,
    createdBy: row.created_by, createdAt: asIso(row.created_at), approval };
}

async function selectCheckpointRow(
  db: SqlClient, projectId: string, checkpointId: string,
): Promise<CheckpointRow | undefined> {
  return (await db.query<CheckpointRow>(
    "SELECT " + CHECKPOINT_COLUMNS + CHECKPOINT_FROM +
      " WHERE c.project_id=$1 AND c.checkpoint_id=$2",
    [projectId, checkpointId],
  )).rows[0];
}

/** A checkpoint's exact stored script bytes and identity, for a build to freeze. */
export interface CheckpointSource {
  readonly checkpointId: string;
  readonly documentId: string;
  readonly revision: number;
  readonly digest: string;
  readonly documentJson: string;
  readonly approval: CheckpointApproval | null;
}

/**
 * Call inside the caller's authorized transaction. Null when this project has
 * no such checkpoint; throws when the stored checkpoint, its source revision or
 * its approval does not verify.
 */
export async function readCheckpointSource(
  db: SqlClient, projectIdInput: string, checkpointIdInput: string,
): Promise<CheckpointSource | null> {
  const projectId = requireUuid(projectIdInput);
  const row = await selectCheckpointRow(db, projectId, requireUuid(checkpointIdInput));
  if (!row) return null;
  const { checkpointId, documentId, sourceRevision, sourceDigest, approval } = verifiedCheckpoint(projectId, row);
  return { checkpointId, documentId, revision: sourceRevision, digest: sourceDigest,
    documentJson: row.document_json, approval };
}

function checkpointSummary(view: CheckpointView): CheckpointSummary {
  const { checkpointId, name, sourceRevision, sourceDigest, documentId,
    createdBy, createdAt, approval } = view;
  return { checkpointId, name, sourceRevision, sourceDigest, documentId,
    createdBy, createdAt, approval };
}

type ListQuoteTemplates = TemplateLibraryService["listSelectableQuoteTemplates"];
export interface ProjectQuoteTemplates {
  listSelectableQuoteTemplates(...args: Parameters<ListQuoteTemplates>):
    ReturnType<ListQuoteTemplates> | Promise<ReturnType<ListQuoteTemplates>>;
}

/** Host-owned, project-scoped lookup of verified Timeline actor IDs. No identity inference. */
export type HistoryAuthorNames = (projectId: string, actorIds: readonly string[]) => ReadonlyMap<string, string>;

export interface ProjectCountdownVerifier {
  verify(projectId: string, actorId: string | undefined,
    reference: NonNullable<AuthoringProjectSettingsV2["wallOfTextCountdown"]>): boolean | Promise<boolean>;
}

export class ProjectDocumentService {
  private foldStashReturn?: (db: SqlClient, projectId: string) => Promise<void>;

  setStashReturnSynchronizer(fold: (db: SqlClient, projectId: string) => Promise<void>): void {
    this.foldStashReturn = fold;
  }

  async prepareStashWordPlacements(projectId: string, principal: PrincipalRef, writeSessionId: string | undefined,
    placements: StashWordPlacementV2[]): Promise<void> {
    if (!placements.length) return;
    await this.authorized(requireUuid(projectId), principal, "edit_document",
      db => rememberStashWordPlacements(db, projectId, placements), writeSessionId);
  }

  constructor(
    private readonly pool: SqlPool,
    private readonly auth: ProjectAuthorizationService,
    private readonly quoteTemplates?: ProjectQuoteTemplates,
    private readonly countdownVerifier?: ProjectCountdownVerifier,
    private readonly historyAuthorNames?: HistoryAuthorNames,
    private readonly localRelinks?: LocalFileRelinkVerifier,
    private readonly onScriptEdit?: (db: SqlClient, projectId: string, actor: string) => Promise<void>,
    private readonly readRenderPresetInventory?: ReadRenderPresetInventory,
    private readonly resolveCommentAnchors?: CommentAnchorResolver,
  ) {}

  private async historyNames(db: SqlClient, projectId: string,
    actorIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const ids = [...new Set(actorIds)];
    // Default uses the already authorized transaction; SQL/authorization failures
    // must propagate. The explicit synthetic override retains its optional semantics.
    if (!this.historyAuthorNames) return await this.auth.historyAuthorNamesInTransaction(db, projectId, ids);
    try {
      const supplied = this.historyAuthorNames(projectId, ids);
      const names = new Map<string, string>();
      for (const id of ids) {
        const name = normalizeTrustedDisplayName(supplied.get(id));
        if (name && name !== id) names.set(id, name);
      }
      return names;
    } catch {
      // Presentation metadata is optional and must not prevent authorized history reads.
      return new Map();
    }
  }

  private async assertCountdown(projectId: string, actor: string, next: ProjectSettings | undefined,
    previous?: ProjectSettings | null): Promise<void> {
    const reference = next?.schemaVersion === "authoring-project-settings/v2" ? next.wallOfTextCountdown : undefined;
    if (!reference) return;
    const prior = previous?.schemaVersion === "authoring-project-settings/v2" ? previous.wallOfTextCountdown : undefined;
    if (prior && fingerprint(prior) === fingerprint(reference)) return;
    // Another Producer may choose the thumbnail of an already attached asset,
    // but may not adopt a different actor's unreferenced upload.
    const asset = { ...reference };
    delete asset.thumbnailFrame;
    const oldAsset = prior && { ...prior };
    if (oldAsset) delete oldAsset.thumbnailFrame;
    const sameAsset = oldAsset && fingerprint(asset) === fingerprint(oldAsset);
    if (!await this.countdownVerifier?.verify(projectId, sameAsset ? undefined : actor, reference)) {
      throw new ProjectDocumentInputError("Countdown asset is unavailable for this project.");
    }
  }

  private async selectableQuoteTemplates(projectId: string, actor: string): Promise<SelectableQuoteTemplate[]> {
    const result = await this.quoteTemplates?.listSelectableQuoteTemplates({ id: actor, grants: [
      { capability: "project:member", scope: projectId }, { capability: "template:discover", scope: projectId },
    ] }, projectId);
    if (result?.ok === false) throw unavailable();
    return result?.value.filter((choice) => choice.projectId === projectId) ?? [];
  }

  private async assertQuoteDefault(projectId: string, actor: string, settings: ProjectSettings | undefined): Promise<void> {
    if (!settings?.quoteTemplateProjectRevisionId) return;
    const choices = await this.selectableQuoteTemplates(projectId, actor);
    try { selectNewQuoteTemplatePin(projectId, settings, choices); }
    catch { throw new ProjectDocumentInputError("Selected quote template is unavailable for this project."); }
  }

  private async assertMeasuredPace(db: SqlClient, projectId: string, next: ProjectSettings | undefined,
    previous?: ProjectSettings | null): Promise<void> {
    const pace = next?.schemaVersion === "authoring-project-settings/v2" ? next.narrationPace : undefined;
    if (!pace?.measured) return;
    const prior = previous?.schemaVersion === "authoring-project-settings/v2" ? previous.narrationPace : undefined;
    // Existing settings can still be edited or switched back to manual without their old sample.
    const measured = pace.measured;
    if (prior?.measured && fingerprint(prior.measured) === fingerprint(measured) &&
        (pace.source === "manual" || prior.source === "measured")) return;
    const [sample] = await presenterPaceSamples(db, projectId, measured.sampleMediaReferenceId);
    if (!sample || measured.durationMs !== sample.durationMs || measured.spokenWords !== sample.spokenWords ||
        measured.wordsPerMinute !== sample.wordsPerMinute || sample.wordsPerMinute < 60 || sample.wordsPerMinute > 260) {
      throw new ProjectDocumentInputError("Measured pace does not match a usable presenter take in this project.");
    }
  }

  private async transaction<T>(operation: (db: SqlClient) => Promise<T>,
    isolation: "SERIALIZABLE" | "READ COMMITTED" = "SERIALIZABLE"): Promise<T> {
    return await retryTransaction(async () => {
      const db = await this.pool.connect();
      try {
        await db.query("BEGIN ISOLATION LEVEL " + isolation);
        try {
          const result = await operation(db);
          await db.query("COMMIT");
          return result;
        } catch (error) {
          await db.query("ROLLBACK").catch(() => undefined);
          throw error;
        }
      } finally {
        db.release?.();
      }
    });
  }

  private async authorized<T>(
    projectId: string,
    principal: PrincipalRef,
    action: "view_document" | "view_history" | "edit_document" | "manage_settings" |
      "create_checkpoint" | "approve_checkpoint",
    operation: (db: SqlClient, actor: string) => Promise<T>,
    writeSessionId?: string,
  ): Promise<T> {
    return await retryTransaction(async () =>
      await this.auth.withAuthorizedMutation(projectId, principal, action, operation, writeSessionId));
  }

  private async authorizedDictionaryWrite<T>(projectId: string, principal: PrincipalRef,
    action: "work_beside_script" | "manage_settings", operation: (db: SqlClient) => Promise<T>): Promise<T> {
    return await retryTransaction(async () => await this.auth.withAuthorizedMutation(projectId, principal, action, operation),
      DICTIONARY_WRITE_ATTEMPTS, DICTIONARY_RETRY_PAUSE_MS);
  }

  private async selectProject(db: SqlClient, projectId: string, lockLocal = false): Promise<ProjectRow> {
    // In shared mode the catalog's name and version are the only truth (Research #286).
    // stt_projects.title keeps the name from the first open and is never read here.
    const result = await db.query<ProjectRow>(this.auth.sharedCatalog ?
      "SELECT s.id,p.name AS title,p.version::text AS project_version,s.linked_research_project_ids " +
        "FROM stt_projects s JOIN public.projects p ON p.id=s.id WHERE s.id=$1" :
      "SELECT id,title,project_version::text,linked_research_project_ids FROM stt_projects WHERE id=$1" +
        (lockLocal ? " FOR UPDATE" : ""),
      [projectId],
    );
    const row = result.rows[0];
    if (!row) throw missing();
    return row;
  }

  /** Internal capture reference authority, not a document read API. CaptureService
   * authorizes the actor before invoking this lookup. A saved liveContentHash
   * is a collaboration stamp, not the storage digest: ordinary saves can share
   * it. Verify existence of the exact occurrence tuple in immutable history,
   * never return a snapshot or infer a particular revision from the stamp.
   * Page commands separately check the current document revision/digest CAS. */
  async hasSavedDraftOccurrence(projectId: string, reference: DraftOccurrenceReference): Promise<boolean> {
    if (reference.projectId !== projectId || !/^sha256:[0-9a-f]{64}$/u.test(reference.resourceVersionDigest)) return false;
    try {
      requireUuid(projectId);
      requireUuid(reference.resourceId);
      requireUuid(reference.occurrenceId);
    } catch (error) {
      if (error instanceof ProjectDocumentInputError) return false;
      throw error;
    }
    return await this.transaction(async db => {
      let before: number | null = null;
      const versions = new SavedVersions(db, projectId);
      for (;;) {
        // Text matches are candidate filters; verify the stored digest,
        // typed document identity, exact stamp and actual active visual owner.
        const result: { rows: readonly StoredRevisionRow[] } = await db.query<StoredRevisionRow>(
          "SELECT " + REVISION_COLUMNS + REVISION_FROM +
            " WHERE r.project_id=$1 AND r.document_id=$2 AND (r.document_json IS NULL OR" +
            " (strpos(r.document_json,$3)>0 AND strpos(r.document_json,$4)>0)) AND ($5::bigint IS NULL OR r.revision<$5)" +
            " ORDER BY r.revision DESC LIMIT 16",
          [projectId, reference.resourceId, reference.resourceVersionDigest, reference.occurrenceId, before],
        );
        for (const row of result.rows) {
          before = int(row.revision);
          const opened = await versions.open(row);
          if (row.document_json === null && !(opened.document_json.includes(reference.resourceVersionDigest) &&
              opened.document_json.includes(reference.occurrenceId))) continue;
          const saved = verifiedRevision(projectId, opened);
          if (saved.document.id !== reference.resourceId ||
              saved.document.liveContentHash !== reference.resourceVersionDigest) continue;
          try {
            pageOccurrence(saved.document, reference.occurrenceId);
            return true;
          } catch (error) {
            if (!(error instanceof ProjectDocumentError) || error.code !== "version_conflict") throw error;
          }
        }
        if (result.rows.length < 16) return false;
      }
    });
  }

  /** Only call inside a transaction that has already passed view_history authorization. */
  private async selectRevision(db: SqlClient, projectId: string, revision: number): Promise<DocumentRevisionView> {
    const result = await db.query<StoredRevisionRow>(
      "SELECT " + REVISION_COLUMNS + REVISION_FROM + " WHERE r.project_id=$1 AND r.revision=$2",
      [projectId, revision],
    );
    if (!result.rows[0]) throw missing();
    return verifiedRevision(projectId, await new SavedVersions(db, projectId).open(result.rows[0]));
  }

  private async selectCheckpoint(db: SqlClient, projectId: string, checkpointId: string): Promise<CheckpointView> {
    const row = await selectCheckpointRow(db, projectId, checkpointId);
    if (!row) throw missing();
    return verifiedCheckpoint(projectId, row);
  }

  /** Internal transaction-only cross-operation receipt guard shared with subtitle-copy writes.
   * Call after authorization, before looking up an operation's own replay receipt.
   */
  async assertNoForeignMutation(
    db: SqlClient, projectId: string, actor: string, mutationId: string,
    operation: "create_checkpoint" | "approve_checkpoint" | "edit_document" | "put_ideas" | "promote_idea" | "subtitle_copy",
  ): Promise<void> {
    // Independent legacy hosts may not have migrated history/Ideas yet.
    // Reject partial installs, but allow complete absent extensions for old consumers.
    const installed = await db.query<{
      checkpoints: boolean; approvals: boolean; ideas_heads: boolean;
      ideas_revisions: boolean; ideas_receipts: boolean; subtitle_heads: boolean; subtitle_revisions: boolean;
    }>(
      "SELECT to_regclass('stt_document_checkpoints') IS NOT NULL AS checkpoints," +
        " to_regclass('stt_checkpoint_approvals') IS NOT NULL AS approvals," +
        " to_regclass('stt_idea_heads') IS NOT NULL AS ideas_heads," +
        " to_regclass('stt_idea_revisions') IS NOT NULL AS ideas_revisions," +
        " to_regclass('stt_ideas_mutation_receipts') IS NOT NULL AS ideas_receipts," +
        " to_regclass('stt_subtitle_copy_heads') IS NOT NULL AS subtitle_heads," +
        " to_regclass('stt_subtitle_copy_revisions') IS NOT NULL AS subtitle_revisions",
    );
    const state = installed.rows[0];
    if (!state || state.checkpoints !== state.approvals ||
        state.ideas_heads !== state.ideas_revisions ||
        state.ideas_revisions !== state.ideas_receipts ||
        state.subtitle_heads !== state.subtitle_revisions ||
        (operation === "subtitle_copy" && !state.subtitle_revisions) ||
        ((operation === "put_ideas" || operation === "promote_idea") && !state.ideas_receipts)) {
      throw unavailable();
    }
    const tables = [
      ...(operation === "edit_document" || operation === "promote_idea" ? [] : ["stt_document_revisions"]),
      ...(state.checkpoints && operation !== "create_checkpoint" ? ["stt_document_checkpoints"] : []),
      ...(state.approvals && operation !== "approve_checkpoint" ? ["stt_checkpoint_approvals"] : []),
      ...(state.ideas_receipts && operation !== "put_ideas" && operation !== "promote_idea" ?
        ["stt_ideas_mutation_receipts"] : []),
      ...(state.subtitle_revisions && operation !== "subtitle_copy" ? ["stt_subtitle_copy_revisions"] : []),
    ];
    for (const table of tables) {
      const actorColumn = table === "stt_document_revisions" ? "actor_id" :
        table === "stt_checkpoint_approvals" ? "approved_by" :
        table === "stt_document_checkpoints" ? "created_by" : "actor_id";
      const found = await db.query<{ exists: number }>(
        `SELECT 1 AS exists FROM ${table} WHERE project_id=$1 AND ${actorColumn}=$2 AND client_mutation_id=$3`,
        [projectId, actor, mutationId],
      );
      if (found.rows.length) throw reused();
    }
  }

  /** Read both Ideas snapshots with the same project/document identity and exact stored digest. */
  private async selectIdeas(db: SqlClient, projectId: string, lockDocument = false): Promise<IdeasView> {
    const doc = await db.query<HeadRow>(
      "SELECT document_id,revision::text,document_json,content_digest FROM stt_document_heads " +
        "WHERE project_id=$1" + (lockDocument ? " FOR SHARE" : ""), [projectId],
    );
    const current = doc.rows[0];
    if (!current) throw missing();
    if (sha256(current.document_json) !== current.content_digest) throw unavailable();
    try {
      checkedDocument(JSON.parse(current.document_json) as unknown, projectId, current.document_id);
    } catch { throw unavailable(); }
    const head = await db.query<IdeasHeadRow>(
      "SELECT h.document_id,h.revision::text,h.ideas_json,h.content_digest," +
        "r.document_id AS revision_document_id,r.expected_revision::text AS revision_expected," +
        "r.ideas_json AS revision_json,r.content_digest AS revision_digest" +
        " FROM stt_idea_heads h LEFT JOIN stt_idea_revisions r" +
        " ON r.project_id=h.project_id AND r.revision=h.revision WHERE h.project_id=$1",
      [projectId],
    );
    return verifiedIdeas(projectId, current.document_id, head.rows[0]);
  }

  /** PostgreSQL cannot search a version stored as a difference, so it returns every one
   * and the same search runs here. Undefined when the text is not in it. */
  private async openedMatch(versions: SavedVersions, row: StoredRevisionRow, text: string): Promise<RevisionRow | undefined> {
    const opened = await versions.open(row);
    return row.document_json === null && !opened.document_json.toLowerCase().includes(text) ? undefined : opened;
  }

  /** Find the most recent actual owner before the locked head. Text search is
   * only a candidate filter; the typed, digest-verified revision decides identity.
   * Page candidates so an absent or forged identity cannot load all history at once. */
  private async lastSavedYouTubeOwner(db: SqlClient, projectId: string, documentId: string,
    beforeRevision: number, payloadId: string): Promise<string | undefined> {
    let before = beforeRevision;
    const versions = new SavedVersions(db, projectId);
    for (;;) {
      const result = await db.query<StoredRevisionRow>(
        "SELECT " + REVISION_COLUMNS + REVISION_FROM +
          " WHERE r.project_id=$1 AND r.document_id=$2 AND r.revision < $3" +
          " AND (r.document_json IS NULL OR strpos(lower(r.document_json), $4) > 0) ORDER BY r.revision DESC LIMIT 16",
        [projectId, documentId, before, payloadId],
      );
      for (const row of result.rows) {
        before = int(row.revision);
        const opened = await this.openedMatch(versions, row, payloadId);
        if (!opened) continue;
        const owner = youtubePresentationOwnerFingerprint(verifiedRevision(projectId, opened).document, payloadId);
        if (owner !== undefined) return owner;
      }
      if (result.rows.length < 16) return undefined;
    }
  }

  /** The most recent page this visual held is authoritative, parked or not. Never skip an
   * incompatible page for an older pin. Versions where it held no page are passed over. */
  private async lastSavedPageState(db: SqlClient, projectId: string, documentId: string,
    beforeRevision: number, payloadId: string): Promise<unknown> {
    let before = beforeRevision;
    const versions = new SavedVersions(db, projectId);
    for (;;) {
      const result = await db.query<StoredRevisionRow>(
        "SELECT " + REVISION_COLUMNS + REVISION_FROM +
          " WHERE r.project_id=$1 AND r.document_id=$2 AND r.revision < $3" +
          " AND (r.document_json IS NULL OR strpos(lower(r.document_json), $4) > 0) ORDER BY r.revision DESC LIMIT 16",
        [projectId, documentId, before, payloadId.toLowerCase()],
      );
      for (const row of result.rows) {
        before = int(row.revision);
        const opened = await this.openedMatch(versions, row, payloadId.toLowerCase());
        if (!opened) continue;
        const state = pageRestorationState(verifiedRevision(projectId, opened).document, payloadId);
        if (state !== undefined) return state;
      }
      if (result.rows.length < 16) return undefined;
    }
  }

  /** Walk only contiguous, verified same-owner cue history. Stop at the
   * first explicit Page change, deletion, moved owner, or missing revision.
   * Repeated saves/Undo/Redo of the same cue state may intervene. Page in
   * bounded batches without treating an arbitrary history depth as a refusal. */
  private async hasSavedCueHistory(db: SqlClient, projectId: string, saved: ScriptDocumentV2,
    revision: number, payloadId: string, proposed: unknown): Promise<boolean> {
    if (isDeepStrictEqual(pageCueRestorationState(saved, payloadId), proposed)) return true;
    let cursor = saved, before = revision;
    const versions = new SavedVersions(db, projectId);
    for (;;) {
      const result = await db.query<StoredRevisionRow>(
        "SELECT " + REVISION_COLUMNS + REVISION_FROM +
          " WHERE r.project_id=$1 AND r.document_id=$2 AND r.revision < $3" +
          " AND (r.document_json IS NULL OR strpos(lower(r.document_json), $4) > 0) ORDER BY r.revision DESC LIMIT 16",
        [projectId, saved.id, before, payloadId.toLowerCase()],
      );
      for (const row of result.rows) {
        const opened = await this.openedMatch(versions, row, payloadId.toLowerCase());
        // A version without this page breaks the unbroken history this walk needs.
        if (!opened) return false;
        const prior = verifiedRevision(projectId, opened);
        if (prior.revision !== before - 1 || !pageCueHistoryStep(prior.document, cursor, payloadId)) return false;
        if (isDeepStrictEqual(pageCueRestorationState(prior.document, payloadId), proposed)) return true;
        cursor = prior.document;
        before = prior.revision;
      }
      if (result.rows.length < 16) return false;
    }
  }

  private async verifyPageRestorations(db: SqlClient, projectId: string, saved: ScriptDocumentV2,
    revision: number, check: PageWriteCheck): Promise<void> {
    for (const [id, { state: proposed, kind }] of check.restorations) {
      if (kind === "cue_history") {
        if (!await this.hasSavedCueHistory(db, projectId, saved, revision, id, proposed))
          throw new ProjectDocumentError("invalid_request", 400, { operationCode: "PAGE_COMMAND_REQUIRED" });
        continue;
      }
      const current = pageRestorationState(saved, id);
      const authoritative = current === undefined
        ? await this.lastSavedPageState(db, projectId, saved.id, revision, id) : current;
      if (!isDeepStrictEqual(authoritative, proposed))
        throw new ProjectDocumentError("invalid_request", 400, { operationCode: "PAGE_COMMAND_REQUIRED" });
    }
  }

  /** Live ingress is already authorized and serialized by collaboration.
   * For a pending deletion the locked saved head itself is the proof. */
  async assertLivePageWrites(db: SqlClient, projectId: string, previous: unknown, next: unknown): Promise<boolean> {
    // Live updates cannot bypass the verified saved-head command/CAS path.
    if (enablesStandaloneClipSound(previous as ScriptDocumentV2, next as ScriptDocumentV2))
      throw new ProjectDocumentError("invalid_request", 400, { operationCode: "CLIP_SOUND_COMMAND_REQUIRED" });
    const check = pageWriteRestorations(previous, next);
    if (!check.restorations.size) return check.cueChange;
    const basis = await this.readLiveBasis(db, projectId);
    const proposed = requireObject(next);
    if (proposed.id !== basis.documentId || proposed.projectId !== projectId)
      throw new ProjectDocumentError("invalid_request", 400, { operationCode: "PAGE_COMMAND_REQUIRED" });
    await this.verifyPageRestorations(db, projectId, basis.document, basis.documentRevision, check);
    return check.cueChange;
  }

  /** Append a new immutable revision before CAS, all in the caller's authorized transaction. */
  private async appendDocumentHead(
    db: SqlClient, projectId: string, current: HeadRow, previousDocument: ScriptDocumentV2,
    expected: number, actor: string, mutationId: string, requestDigest: string,
    next: { document: ScriptDocumentV2; documentJson: string; digest: string },
    restore?: { checkpointId: string; sourceRevision: number; sourceDigest: string },
    verifiedPageCommand = false,
    trustedPresentationEdit = false,
    commentContext?: CommentDocumentRevisionContext,
    fromLive = false,
    returnedLive?: Omit<CommentLiveHead, "matches" | "documentRevision">,
    serverGeneratedCopyIds?: ReadonlySet<string>,
  ): Promise<MutationReceipt> {
    if (!restore) {
      assertStandaloneClipSoundWrite(expected, previousDocument, next.document);
      assertFrozenQuotePinsOnPut(previousDocument, next.document);
      if (!verifiedPageCommand) await this.verifyPageRestorations(db, projectId, previousDocument, expected,
        pageWriteRestorations(previousDocument, next.document));
      if (!trustedPresentationEdit) await assertFrozenYouTubePresentationsOnPut(previousDocument, next.document,
        payloadId => this.lastSavedYouTubeOwner(db, projectId, current.document_id, expected, payloadId), serverGeneratedCopyIds);
    }
    if (expected >= Number.MAX_SAFE_INTEGER) throw new ProjectDocumentInputError("Revision exhausted.");
    const revision = expected + 1;
    const form = await chooseVersionForm(db, projectId, revision, next.documentJson, next.digest);
    await db.query(
      "INSERT INTO stt_document_revisions(project_id,revision,document_id,expected_revision,actor_id," +
        "client_mutation_id,request_digest,content_digest,document_json,document_delta,base_revision)" +
        " VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
      [projectId, revision, current.document_id, expected, actor, mutationId,
        requestDigest, next.digest, form.documentJson, form.delta, form.baseRevision],
    );
    if (restore) {
      await db.query(
        "INSERT INTO stt_document_restores(project_id,new_revision,checkpoint_id,source_revision," +
          "source_digest,restored_by,client_mutation_id) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [projectId, revision, restore.checkpointId, restore.sourceRevision,
          restore.sourceDigest, actor, mutationId],
      );
    }
    const changed = await db.query<{ revision: string }>(
      "UPDATE stt_document_heads SET revision=$3,document_json=$4,content_digest=$5," +
        "updated_by=$6,updated_at=now() WHERE project_id=$1 AND revision=$2 RETURNING revision::text",
      [projectId, expected, revision, next.documentJson, next.digest, actor],
    );
    if (!changed.rows[0]) throw conflict({ currentRevision: expected });
    if (!fromLive && current.content_digest !== next.digest) await this.onScriptEdit?.(db, projectId, actor);
    // Keep anchored comments in lockstep with the restored document as well
    // as ordinary PUTs; a comment failure rolls back revision, origin and head.
    const pendingReturn = await reconcileCommentsForDocumentRevision(db, projectId, previousDocument, expected,
      next.document, revision, actor, commentContext);
    if (pendingReturn) {
      if (returnedLive) await completeStashReturns(db, projectId, actor,
        { ...returnedLive, documentRevision: revision }, next.document);
      else await this.foldStashReturn?.(db, projectId);
    }
    return { projectId, clientMutationId: mutationId, revision,
      digest: next.digest, duplicateDelivery: false };
  }

  /** Same actor/project mutation namespace as PUT, checkpoints and Extras.
   * The semantic request digest deliberately excludes mutable evidence: a
   * retry can retrieve its original immutable receipt after the head moves. */
  private secondaryTimingRequestDigest(projectId: string, input: SecondaryTimingOperationInput): string {
    return fingerprint({ kind: "secondary_timing_operation", projectId,
      expectedRevision: input.expectedRevision, expectedDigest: input.expectedDigest, command: input.command });
  }

  private async secondaryTimingReplay(db: SqlClient, projectId: string, actor: string,
    input: SecondaryTimingOperationInput): Promise<MutationReceipt | null> {
    await this.assertNoForeignMutation(db, projectId, actor, input.clientMutationId, "edit_document");
    const prior = await db.query<MutationRow>(
      "SELECT request_digest,revision::text,content_digest FROM stt_document_revisions" +
        " WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
      [projectId, actor, input.clientMutationId],
    );
    if (!prior.rows[0]) return null;
    if (prior.rows[0].request_digest !== this.secondaryTimingRequestDigest(projectId, input)) throw reused();
    const revision = await this.selectRevision(db, projectId, int(prior.rows[0].revision));
    if (revision.digest !== prior.rows[0].content_digest) throw unavailable();
    return { projectId, clientMutationId: input.clientMutationId, revision: revision.revision,
      digest: revision.digest, duplicateDelivery: true };
  }

  /** Check idempotency under edit authorization *before* external artifact IO.
   * Permission and write-session lease are rechecked on every replay. */
  async getSecondaryTimingReplay(projectIdInput: string, principal: PrincipalRef,
    input: SecondaryTimingOperationInput): Promise<MutationReceipt | null> {
    const projectId = requireUuid(projectIdInput);
    requireUuid(input.clientMutationId);
    requireRevision(input.expectedRevision);
    const sessionId = input.writeSessionId === undefined ? undefined : requireUuid(input.writeSessionId);
    return await this.authorized(projectId, principal, "edit_document", async (db, actor) =>
      await this.secondaryTimingReplay(db, projectId, actor, input), sessionId);
  }

  /** Persist only compiler-proved typed still/overlay edits. External verified
   * evidence was acquired outside SQL, and the original bytes/head/version
   * are checked again under the same lock as PUT, comments and live edits. */
  async applySecondaryTimingOperation(projectIdInput: string, principal: PrincipalRef,
    input: SecondaryTimingOperationInput, evidence: VerifiedSecondaryTimingEvidence): Promise<MutationReceipt> {
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expected = requireRevision(input.expectedRevision);
    const sessionId = input.writeSessionId === undefined ? undefined : requireUuid(input.writeSessionId);
    const requestDigest = this.secondaryTimingRequestDigest(projectId, input);
    return await this.authorized(projectId, principal, "edit_document", async (db, actor) => {
      const prior = await this.secondaryTimingReplay(db, projectId, actor, input);
      if (prior) return prior;
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest" +
          " FROM stt_document_heads WHERE project_id=$1 FOR UPDATE", [projectId],
      );
      const current = head.rows[0];
      if (!current) throw missing();
      if (sha256(current.document_json) !== current.content_digest) throw unavailable();
      if (int(current.revision) !== expected || current.content_digest !== input.expectedDigest) {
        throw conflict({ currentRevision: int(current.revision), currentDigest: current.content_digest });
      }
      let previousDocument: ScriptDocumentV2;
      try {
        previousDocument = checkedDocument(JSON.parse(current.document_json) as unknown,
          projectId, current.document_id).document;
      } catch { throw unavailable(); }
      // The port is never supplied from HTTP. Still independently check the
      // frozen evidence identity and hashes in case of a miswired internal host.
      if (evidence.projectId !== projectId || evidence.documentId !== current.document_id ||
          evidence.revision !== expected || evidence.digest !== current.content_digest ||
          fingerprint(evidence.manifest) !== evidence.manifestHash ||
          fingerprint(evidence.dependencies) !== evidence.dependenciesHash) throw unavailable();
      const result = previewSecondaryTimingReconcileV2(previousDocument,
        evidence.dependencies, evidence.manifest, input.command);
      if (!result.ok) {
        const stale = result.code === "STALE_TARGET" || result.code === "STALE_TIMING_MAP";
        const unavailableEvidence = result.code === "BASELINE_UNVERIFIED";
        throw new ProjectDocumentError(unavailableEvidence ? "service_unavailable" :
          stale ? "version_conflict" : "invalid_request", unavailableEvidence ? 503 : stale ? 409 : 400,
        { operationCode: result.code });
      }
      const next = checkedDocument(result.candidateDocument, projectId, current.document_id);
      if (next.documentJson === current.document_json) {
        throw new ProjectDocumentError("invalid_request", 400, { operationCode: "NO_FRAME_CHANGE" });
      }
      assertFrozenResearchPinsOnPut(previousDocument, next.document);
      return await this.appendDocumentHead(db, projectId, current, previousDocument,
        expected, actor, mutationId, requestDigest, next);
    }, sessionId);
  }

  async createCheckpoint(
    projectIdInput: string, principal: PrincipalRef, input: CreateCheckpointInput,
  ): Promise<CheckpointCreateReceipt> {
    const projectId = requireUuid(projectIdInput);
    const checkpointId = requireUuid(input.checkpointId);
    const mutationId = requireUuid(input.clientMutationId);
    const name = requireCheckpointName(input.name);
    const sourceRevision = requireRevision(input.sourceRevision);
    return await this.authorized(projectId, principal, "create_checkpoint", (db, actor) =>
      this.createCheckpointInTransaction(db, projectId, actor, checkpointId, mutationId, name, sourceRevision));
  }

  private async createCheckpointInTransaction(
    db: SqlClient, projectId: string, actor: string, checkpointId: string, mutationId: string, name: string, sourceRevision: number,
  ): Promise<CheckpointCreateReceipt> {
    const requestDigest = fingerprint({ kind: "create_checkpoint", projectId, checkpointId,
      name, sourceRevision });
    await this.assertNoForeignMutation(db, projectId, actor, mutationId, "create_checkpoint");
    const prior = await db.query<{ checkpoint_id: string; request_digest: string }>(
      "SELECT checkpoint_id,request_digest FROM stt_document_checkpoints " +
        "WHERE project_id=$1 AND created_by=$2 AND client_mutation_id=$3",
      [projectId, actor, mutationId],
    );
    if (prior.rows[0]) {
      if (prior.rows[0].request_digest !== requestDigest || prior.rows[0].checkpoint_id !== checkpointId) {
        throw reused();
      }
      const checkpoint = await this.selectCheckpoint(db, projectId, checkpointId);
      return { ...checkpoint, approval: null, clientMutationId: mutationId, duplicateDelivery: true };
    }
    // Re-read immutable source bytes in the authorized transaction; no payload comes from the caller.
    const revision = await db.query<StoredRevisionRow>(
      "SELECT " + REVISION_COLUMNS + REVISION_FROM +
        " WHERE r.project_id=$1 AND r.revision=$2",
      [projectId, sourceRevision],
    );
    if (!revision.rows[0]) throw missing();
    const source = await new SavedVersions(db, projectId).open(revision.rows[0]);
    verifiedRevision(projectId, source);
    await db.query(
      "INSERT INTO stt_document_checkpoints(project_id,checkpoint_id,name,source_revision," +
        "document_id,document_json,source_digest,created_by,client_mutation_id,request_digest)" +
        " VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
      [projectId, checkpointId, name, sourceRevision, source.document_id,
        source.document_json, source.content_digest, actor, mutationId, requestDigest],
    );
    const checkpoint = await this.selectCheckpoint(db, projectId, checkpointId);
    return { ...checkpoint, approval: null, clientMutationId: mutationId, duplicateDelivery: false };
  }

  async getCheckpoint(
    projectIdInput: string, principal: PrincipalRef, checkpointIdInput: string,
  ): Promise<CheckpointView> {
    const projectId = requireUuid(projectIdInput);
    const checkpointId = requireUuid(checkpointIdInput);
    return await this.authorized(projectId, principal, "view_history", async (db) =>
      await this.selectCheckpoint(db, projectId, checkpointId));
  }

  async listCheckpoints(
    projectIdInput: string, principal: PrincipalRef,
    options: { limit?: number; beforeCheckpointId?: string } = {},
  ): Promise<CheckpointPage> {
    const projectId = requireUuid(projectIdInput);
    const limit = requireHistoryLimit(options.limit ?? 50);
    const before = options.beforeCheckpointId === undefined ? null : requireUuid(options.beforeCheckpointId);
    return await this.authorized(projectId, principal, "view_history", async (db) => {
      const result = await db.query<CheckpointRow>(
        "SELECT " + CHECKPOINT_COLUMNS + CHECKPOINT_FROM +
          // Match the millisecond precision of the public createdAt DTO. Resolve
          // the UUID cursor within this project; a missing/foreign cursor yields no rows.
          " WHERE c.project_id=$1 AND ($2::uuid IS NULL OR" +
          " (date_trunc('milliseconds', c.created_at), c.checkpoint_id) <" +
          " (SELECT date_trunc('milliseconds', prior.created_at), prior.checkpoint_id" +
          " FROM stt_document_checkpoints prior WHERE prior.project_id=$1 AND prior.checkpoint_id=$2::uuid))" +
          " ORDER BY date_trunc('milliseconds', c.created_at) DESC, c.checkpoint_id DESC LIMIT $3",
        [projectId, before, limit + 1],
      );
      const summaries = result.rows.slice(0, limit)
        .map((row) => checkpointSummary(verifiedCheckpoint(projectId, row)));
      const names = await this.historyNames(db, projectId, summaries.flatMap(row =>
        [row.createdBy, ...(row.approval ? [row.approval.approvedBy] : [])]));
      const checkpoints: CheckpointHistoryEntry[] = summaries.map(row => {
        const createdByDisplayName = names.get(row.createdBy);
        const approvedByDisplayName = row.approval ? names.get(row.approval.approvedBy) : undefined;
        return { ...row, ...(createdByDisplayName ? { createdByDisplayName } : {}),
          ...(approvedByDisplayName ? { approvedByDisplayName } : {}) };
      });
      return { projectId, checkpoints, nextBeforeCheckpointId: result.rows.length > limit ?
        (checkpoints[checkpoints.length - 1]?.checkpointId ?? null) : null };
    });
  }

  async approveCheckpoint(
    projectIdInput: string, principal: PrincipalRef,
    checkpointIdInput: string, input: ApproveCheckpointInput,
  ): Promise<CheckpointApprovalReceipt> {
    const projectId = requireUuid(projectIdInput);
    const checkpointId = requireUuid(checkpointIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    return await this.authorized(projectId, principal, "approve_checkpoint", (db, actor) =>
      this.approveCheckpointInTransaction(db, projectId, actor, checkpointId, mutationId));
  }

  private async approveCheckpointInTransaction(
    db: SqlClient, projectId: string, actor: string, checkpointId: string, mutationId: string,
  ): Promise<CheckpointApprovalReceipt> {
    const requestDigest = fingerprint({ kind: "approve_checkpoint", projectId, checkpointId });
    await this.assertNoForeignMutation(db, projectId, actor, mutationId, "approve_checkpoint");
    const prior = await db.query<{ checkpoint_id: string; request_digest: string; approved_at: Date | string }>(
      "SELECT checkpoint_id,request_digest,approved_at FROM stt_checkpoint_approvals" +
        " WHERE project_id=$1 AND approved_by=$2 AND client_mutation_id=$3",
      [projectId, actor, mutationId],
    );
    if (prior.rows[0]) {
      if (prior.rows[0].request_digest !== requestDigest || prior.rows[0].checkpoint_id !== checkpointId) {
        throw reused();
      }
      await this.selectCheckpoint(db, projectId, checkpointId);
      return { projectId, checkpointId, clientMutationId: mutationId, approvedBy: actor,
        approvedAt: asIso(prior.rows[0].approved_at), duplicateDelivery: true };
    }
    const checkpoint = await this.selectCheckpoint(db, projectId, checkpointId);
    if (checkpoint.approval !== null) throw conflict();
    await db.query(
      "INSERT INTO stt_checkpoint_approvals(project_id,checkpoint_id,approved_by,client_mutation_id,request_digest)" +
        " VALUES($1,$2,$3,$4,$5)",
      [projectId, checkpointId, actor, mutationId, requestDigest],
    );
    const approved = await this.selectCheckpoint(db, projectId, checkpointId);
    if (!approved.approval) throw unavailable();
    return { projectId, checkpointId, clientMutationId: mutationId,
      ...approved.approval, duplicateDelivery: false };
  }

  /** Approve the exact saved head in the same transaction as sending a build request.
   * The caller holds the live-head guard before taking the saved-head lock here. */
  async approveBuildRequestHead(
    db: SqlClient, projectId: string, principal: PrincipalRef, checkpointId: string,
    revision: number, digest: string,
  ): Promise<void> {
    await this.auth.authorizeInTransaction(db, projectId, principal, "approve_checkpoint");
    const head = await this.readLiveBasis(db, projectId);
    if (head.documentRevision !== revision || head.documentDigest !== digest) {
      throw conflict({ currentRevision: head.documentRevision });
    }
    const actor = principal.principalId;
    await this.createCheckpointInTransaction(db, projectId, actor, checkpointId,
      randomUUID(), "Build request " + checkpointId, revision);
    await this.approveCheckpointInTransaction(db, projectId, actor, checkpointId, randomUUID());
  }

  async restoreCheckpoint(
    projectIdInput: string, principal: PrincipalRef,
    checkpointIdInput: string, input: RestoreCheckpointInput,
    guard?: (db: SqlClient) => Promise<void>,
  ): Promise<MutationReceipt> {
    const projectId = requireUuid(projectIdInput);
    const checkpointId = requireUuid(checkpointIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expected = requireRevision(input.expectedRevision);
    const sessionId = input.writeSessionId === undefined ? undefined : requireUuid(input.writeSessionId);
    const requestDigest = fingerprint({ kind: "restore_checkpoint", projectId, checkpointId,
      expectedRevision: expected });
    return await this.authorized(projectId, principal, "edit_document", async (db, actor) => {
      await this.assertNoForeignMutation(db, projectId, actor, mutationId, "edit_document");
      const prior = await db.query<MutationRow>(
        "SELECT request_digest,revision::text,content_digest FROM stt_document_revisions" +
          " WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
        [projectId, actor, mutationId],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_digest !== requestDigest) throw reused();
        // Replay is an immutable receipt, not a new head update, but still
        // refuse malformed provenance and corruption of frozen source bytes.
        const revision = await this.selectRevision(db, projectId, int(prior.rows[0].revision));
        const checkpoint = await this.selectCheckpoint(db, projectId, checkpointId);
        if (revision.attribution.restoreOrigin?.checkpointId !== checkpointId ||
            revision.attribution.restoreOrigin.sourceRevision !== checkpoint.sourceRevision ||
            revision.digest !== checkpoint.sourceDigest ||
            prior.rows[0].content_digest !== revision.digest) throw unavailable();
        return { projectId, clientMutationId: mutationId, revision: revision.revision,
          digest: revision.digest, duplicateDelivery: true };
      }
      const checkpoint = await this.selectCheckpoint(db, projectId, checkpointId);
      await guard?.(db);
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest " +
          "FROM stt_document_heads WHERE project_id=$1 FOR UPDATE",
        [projectId],
      );
      const current = head.rows[0];
      if (!current) throw missing();
      if (sha256(current.document_json) !== current.content_digest) throw unavailable();
      let previousDocument: ScriptDocumentV2;
      try {
        previousDocument = checkedDocument(JSON.parse(current.document_json) as unknown,
          projectId, current.document_id).document;
      } catch {
        throw unavailable();
      }
      if (checkpoint.documentId !== current.document_id) {
        throw new ProjectDocumentInputError("Document ID cannot change.");
      }
      if (int(current.revision) !== expected) {
        throw conflict({ currentRevision: int(current.revision), currentDigest: current.content_digest });
      }
      // The saved JSON is authoritative: serialize no replacement from the
      // caller, and retain its collaboration fields byte-for-byte.
      const snapshot = await db.query<{ document_json: string; source_digest: string }>(
        "SELECT document_json,source_digest FROM stt_document_checkpoints" +
          " WHERE project_id=$1 AND checkpoint_id=$2",
        [projectId, checkpointId],
      );
      const frozen = snapshot.rows[0];
      if (!frozen || sha256(frozen.document_json) !== checkpoint.sourceDigest ||
          frozen.source_digest !== checkpoint.sourceDigest) throw unavailable();
      if (!sameLegacyTransitionMenu(previousDocument, checkpoint.document)) {
        await this.auth.authorizeInTransaction(db, projectId, principal, "manage_settings");
      }
      return await this.appendDocumentHead(db, projectId, current, previousDocument,
        expected, actor, mutationId, requestDigest,
        { document: checkpoint.document, documentJson: frozen.document_json, digest: checkpoint.sourceDigest },
        { checkpointId, sourceRevision: checkpoint.sourceRevision, sourceDigest: checkpoint.sourceDigest });
    }, sessionId);
  }

  async listDocumentRevisions(
    projectIdInput: string, principal: PrincipalRef,
    options: { limit?: number; beforeRevision?: number } = {},
  ): Promise<DocumentHistoryPage> {
    const projectId = requireUuid(projectIdInput);
    const limit = requireHistoryLimit(options.limit ?? 50);
    const before = options.beforeRevision === undefined ? null : requireRevision(options.beforeRevision);
    return await this.authorized(projectId, principal, "view_history", async (db) => {
      const result = await db.query<StoredRevisionRow>(
        "SELECT " + REVISION_COLUMNS + REVISION_FROM +
          " WHERE r.project_id=$1 AND ($2::bigint IS NULL OR r.revision < $2)" +
          " ORDER BY r.revision DESC LIMIT $3",
        [projectId, before, limit + 1],
      );
      // The existing lookahead row is also the oldest displayed row's predecessor.
      // Verify both snapshots before deriving any presentation data.
      const versions = new SavedVersions(db, projectId);
      const snapshots: DocumentRevisionView[] = [];
      for (const row of result.rows) snapshots.push(verifiedRevision(projectId, await versions.open(row)));
      const displayed = snapshots.slice(0, limit);
      const verifiedEntries = displayed.map((row, index) => {
        const previous = snapshots[index + 1];
        if (row.revision > 0 && (!previous || previous.revision !== row.revision - 1 ||
            previous.document.id !== row.document.id)) throw unavailable();
        if (row.revision === 0 && previous) throw unavailable();
        const changeSummary = row.attribution.restoreOrigin
          ? "Restored from revision " + row.attribution.restoreOrigin.sourceRevision
          : previous ? summarizeRevisionChange(previous.document, row.document) : "Created script";
        return { ...row.attribution, changeSummary };
      });
      const names = await this.historyNames(db, projectId, verifiedEntries.map(row => row.actorId));
      const revisions: DocumentHistoryEntry[] = verifiedEntries.map(row => {
        const actorDisplayName = names.get(row.actorId);
        return { ...row, ...(actorDisplayName ? { actorDisplayName } : {}) };
      });
      return { projectId, revisions, nextBeforeRevision: result.rows.length > limit ?
        (revisions[revisions.length - 1]?.revision ?? null) : null };
    });
  }

  async getDocumentRevision(
    projectIdInput: string, principal: PrincipalRef, revisionInput: number,
  ): Promise<DocumentRevisionView> {
    const projectId = requireUuid(projectIdInput);
    const revision = requireRevision(revisionInput);
    return await this.authorized(projectId, principal, "view_history", async (db) =>
      await this.selectRevision(db, projectId, revision));
  }

  async compareDocumentRevisions(
    projectIdInput: string, principal: PrincipalRef, fromInput: number, toInput: number,
    detail?: "structured",
  ): Promise<DocumentComparisonView> {
    const projectId = requireUuid(projectIdInput);
    const fromRevision = requireRevision(fromInput);
    const toRevision = requireRevision(toInput);
    return await this.authorized(projectId, principal, "view_history", async (db) => {
      // Reuse the getDocumentRevision authorization and reader, under one SQL snapshot.
      const from = await this.selectRevision(db, projectId, fromRevision);
      const to = fromRevision === toRevision ? from :
        await this.selectRevision(db, projectId, toRevision);
      const allChanges = compareDocuments(from.document, to.document);
      const view: DocumentComparisonView = { projectId, from: from.attribution, to: to.attribution,
        changes: allChanges.slice(0, MAX_COMPARISON_CHANGES),
        totalChanges: allChanges.length, truncated: allChanges.length > MAX_COMPARISON_CHANGES };
      if (detail === "structured") {
        const changes = compareDocumentsStructured(from.document, to.document);
        view.structured = { changes: changes.slice(0, MAX_COMPARISON_CHANGES),
          totalChanges: changes.length, truncated: changes.length > MAX_COMPARISON_CHANGES };
      }
      return view;
    });
  }

  /** Script revision 0 and, with it, settings revision 1. */
  private async insertFirstVersion(
    db: SqlClient, projectId: string, creator: string, requestId: string, createDigest: string,
    document: ReturnType<typeof checkedDocument>, settings: ReturnType<typeof checkedSettings> | undefined,
  ): Promise<void> {
    await db.query(
      "INSERT INTO stt_document_heads(project_id,document_id,revision,document_json,content_digest,updated_by) " +
        "VALUES($1,$2,0,$3,$4,$5)",
      [projectId, document.document.id, document.documentJson, document.digest, creator],
    );
    await db.query(
      "INSERT INTO stt_document_revisions(project_id,revision,document_id,expected_revision,actor_id," +
        "client_mutation_id,request_digest,content_digest,document_json) " +
        "VALUES($1,0,$2,NULL,$3,$4,$5,$6,$7)",
      [projectId, document.document.id, creator, requestId, createDigest, document.digest, document.documentJson],
    );
    if (settings) {
      await db.query(
        "INSERT INTO stt_project_settings(project_id,settings_id,settings_revision,settings_json,content_digest,updated_by) " +
          "VALUES($1,$2,1,$3,$4,$5)",
        [projectId, settings.settings.id, settings.settingsJson, settings.digest, creator],
      );
      await db.query(
        "INSERT INTO stt_settings_revisions(project_id,settings_revision,settings_id,expected_revision," +
          "actor_id,client_mutation_id,request_digest,content_digest,settings_json) " +
          "VALUES($1,1,$2,NULL,$3,$4,$5,$6,$7)",
        [projectId, settings.settings.id, creator, requestId, createDigest, settings.digest, settings.settingsJson],
      );
    }
  }

  async createProject(principal: PrincipalRef, input: CreateProjectInput): Promise<{
    project: ProjectView; documentRevision: number; documentDigest: string;
    duplicateDelivery: boolean;
  }> {
    if (this.auth.sharedCatalog) throw new ProjectAuthError("action_not_allowed", 403);
    const projectId = requireUuid(input.projectId);
    const requestId = requireUuid(input.clientRequestId);
    const title = requireTitle(input.title);
    const document = checkedDocument(input.document, projectId);
    assertNoNewYouTubePresentations(document.document);
    const settings = input.settings === undefined ? undefined : checkedSettings(input.settings, projectId);
    if (settings?.settings.schemaVersion === "authoring-project-settings/v2" && settings.settings.renderPresets?.entries.length) {
      throw new ProjectDocumentInputError("Add render presets after creating and pairing the project.");
    }
    const createDigest = fingerprint({ projectId, title, document: document.document, settings: settings?.settings ?? null });
    const creator = actorId(principal);
    return await this.transaction(async (db) => {
      // Authentication happened before the request reached this transaction.
      // Recheck and lock the actor so a concurrent disable cannot interleave
      // between project insertion and first-Producer provisioning.
      const actor = await db.query<{ disabled_at: string | null }>(
        "SELECT disabled_at FROM vera_identity_actors WHERE id=$1 FOR SHARE", [creator],
      );
      if (!actor.rows[0] || actor.rows[0].disabled_at !== null) {
        throw new ProjectAuthError("action_not_allowed", 403);
      }
      // Unique per authenticated actor, independent of projectId. Replays must
      // be authorized again; the old bootstrap cannot act as a permission grant.
      const prior = await db.query<{ id: string; create_request_digest: string }>(
        "SELECT id,create_request_digest FROM stt_projects " +
          "WHERE created_by=$1 AND client_create_request_id=$2",
        [creator, requestId],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].create_request_digest !== createDigest) throw reused();
        await this.auth.authorizeInTransaction(db, prior.rows[0].id, principal, "view_document");
        const project = await this.selectProject(db, prior.rows[0].id);
        const head = await db.query<HeadRow>(
          "SELECT document_id,revision::text,document_json,content_digest FROM stt_document_heads WHERE project_id=$1",
          [project.id],
        );
        if (!head.rows[0]) throw missing();
        return { project: viewProject(project), documentRevision: int(head.rows[0].revision),
          documentDigest: head.rows[0].content_digest, duplicateDelivery: true };
      }
      assertPageWrites(undefined, document.document);
      await this.assertQuoteDefault(projectId, creator, settings?.settings);
      await this.assertCountdown(projectId, creator, settings?.settings);
      await this.assertMeasuredPace(db, projectId, settings?.settings);
      await db.query(
        "INSERT INTO stt_projects(id,title,created_by,client_create_request_id,create_request_digest) " +
          "VALUES($1,$2,$3,$4,$5)",
        [projectId, title, creator, requestId, createDigest],
      );
      await this.insertFirstVersion(db, projectId, creator, requestId, createDigest, document, settings);
      await this.auth.provisionFirstProducerInProjectTransaction(db, projectId, principal);
      const project = await this.selectProject(db, projectId);
      return { project: viewProject(project), documentRevision: 0,
        documentDigest: document.digest, duplicateDelivery: false };
    });
  }

  /**
   * The first open of a catalog project's script (Research #286). Repeat-safe: the project id
   * is the key, so every caller gets the same script. Any catalog member may do it; the
   * membership lock is taken first and held to the end, and no member row is written.
   *
   * READ COMMITTED on purpose. Under SERIALIZABLE, first opens of different projects abort each
   * other on these nearly empty tables. The primary key alone decides who makes the script.
   */
  async openCatalogProject(projectIdInput: string, principal: PrincipalRef): Promise<{
    project: ProjectView; documentId: string; documentRevision: number; documentDigest: string; created: boolean;
  }> {
    if (!this.auth.sharedCatalog) throw new ProjectAuthError("action_not_allowed", 403);
    const projectId = requireUuid(projectIdInput);
    const creator = actorId(principal);
    return await this.transaction(async (db) => {
      await this.auth.authorizeInTransaction(db, projectId, principal, "view_document");
      const existing = async () => {
        const head = (await db.query<HeadRow>(
          "SELECT document_id,revision::text,document_json,content_digest FROM stt_document_heads WHERE project_id=$1",
          [projectId],
        )).rows[0];
        return head && { project: viewProject(await this.selectProject(db, projectId)), documentId: head.document_id,
          documentRevision: int(head.revision), documentDigest: head.content_digest, created: false };
      };
      const saved = await existing();
      if (saved) return saved;
      // Nothing new starts in an archived project, not even its empty script (Research #286).
      const project = (await db.query<{ name: string; state: string }>(
        "SELECT name,state FROM public.projects WHERE id=$1", [projectId])).rows[0];
      if (!project) throw missing();
      if (project.state !== "active") throw new ProjectAuthError("project_archived", 409);
      const { name } = project;
      const requestId = randomUUID();
      const document = checkedDocument({
        schemaVersion: "script-document/v2", id: randomUUID(), projectId, title: name,
        activeDraft: { blocks: [], supportingItems: [] }, ideaOutline: [], extras: [],
        liveHeadSequence: 0, liveStateVector: "", liveContentHash: "sha256:" + "0".repeat(64),
      }, projectId);
      const settings = defaultSettings(projectId, randomUUID());
      const digest = fingerprint({ projectId, title: name, document: document.document, settings: settings.settings });
      const inserted = await db.query<{ id: string }>(
        "INSERT INTO stt_projects(id,title,created_by,client_create_request_id,create_request_digest) " +
          "VALUES($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING RETURNING id",
        [projectId, name, creator, requestId, digest],
      );
      if (!inserted.rows[0]) {
        // Another tab won. The insert waited for it, so its whole script is committed.
        const winner = await existing();
        if (!winner) throw unavailable();
        return winner;
      }
      await this.insertFirstVersion(db, projectId, creator, requestId, digest, document, settings);
      return { project: viewProject(await this.selectProject(db, projectId)), documentId: document.document.id,
        documentRevision: 0, documentDigest: document.digest, created: true };
    }, "READ COMMITTED");
  }

  async getProject(projectIdInput: string, principal: PrincipalRef): Promise<ProjectView> {
    const projectId = requireUuid(projectIdInput);
    return await this.authorized(projectId, principal, "view_document", async (db) =>
      viewProject(await this.selectProject(db, projectId)));
  }

  async getDictionary(projectIdInput: string, principal: PrincipalRef): Promise<AuthoringProjectDictionaryV1> {
    const projectId = requireUuid(projectIdInput);
    return await this.authorized(projectId, principal, "view_document", async (db) => {
      await this.selectProject(db, projectId);
      const result = await db.query<{ word: string }>(
        "SELECT word FROM stt_project_dictionary_words WHERE project_id=$1 ORDER BY word_key", [projectId]);
      return { schemaVersion: "authoring-project-dictionary/v1", projectId, words: result.rows.map(row => row.word) };
    });
  }

  async addDictionaryWord(projectIdInput: string, principal: PrincipalRef, word: unknown): Promise<ProjectDictionaryMutationV1> {
    const projectId = requireUuid(projectIdInput);
    if (!isProjectDictionaryWord(word)) throw new ProjectDocumentInputError("Invalid dictionary word.");
    const key = projectDictionaryWordKey(word);
    // The word list sits beside the script, so an Editor may add to it while the script is locked (#2046).
    return await this.authorizedDictionaryWrite(projectId, principal, "work_beside_script", async (db) => {
      await this.selectProject(db, projectId);
      const prior = await db.query<{ word: string }>(
        "SELECT word FROM stt_project_dictionary_words WHERE project_id=$1 AND word_key=$2", [projectId, key]);
      if (prior.rows[0]) return { projectId, word: prior.rows[0].word, changed: false };
      // The predicate read and insert must share the SERIALIZABLE transaction.
      // The existing whole-transaction retry handles concurrent inserts at the cap.
      const count = await db.query<{ n: number }>(
        "SELECT count(*)::integer AS n FROM stt_project_dictionary_words WHERE project_id=$1", [projectId]);
      if (count.rows[0]!.n >= PROJECT_DICTIONARY_LIMIT) {
        throw new ProjectDocumentError("dictionary_limit_reached", 409, { limit: PROJECT_DICTIONARY_LIMIT });
      }
      const inserted = await db.query<{ word: string }>(
        "INSERT INTO stt_project_dictionary_words(project_id,word_key,word) VALUES($1,$2,$3) " +
          "ON CONFLICT (project_id,word_key) DO NOTHING RETURNING word", [projectId, key, word]);
      // A concurrent insert invisible to this SERIALIZABLE snapshot must retry.
      if (!inserted.rows[0]) throw new ProjectSerializationConflictError();
      return { projectId, word: inserted.rows[0].word, changed: true };
    });
  }

  async removeDictionaryWord(projectIdInput: string, principal: PrincipalRef, word: unknown): Promise<ProjectDictionaryMutationV1> {
    const projectId = requireUuid(projectIdInput);
    if (!isProjectDictionaryWord(word)) throw new ProjectDocumentInputError("Invalid dictionary word.");
    const key = projectDictionaryWordKey(word);
    return await this.authorizedDictionaryWrite(projectId, principal, "manage_settings", async (db) => {
      await this.selectProject(db, projectId);
      const removed = await db.query<{ word: string }>(
        "DELETE FROM stt_project_dictionary_words WHERE project_id=$1 AND word_key=$2 RETURNING word", [projectId, key]);
      return { projectId, word: removed.rows[0]?.word ?? word, changed: removed.rows.length !== 0 };
    });
  }

  async getDocument(projectIdInput: string, principal: PrincipalRef): Promise<DocumentView> {
    const projectId = requireUuid(projectIdInput);
    return await this.authorized(projectId, principal, "view_document", async (db) => {
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest " +
          "FROM stt_document_heads WHERE project_id=$1",
        [projectId],
      );
      if (!head.rows[0]) throw missing();
      return viewDocument(projectId, head.rows[0]);
    });
  }

  /** Recheck both authorization and the exact stored head bytes for trusted timing reads.
   * The timing adapter calls this again after external artifact IO to refuse a
   * revoked principal or a document that changed while evidence was fetched.
   */
  async getVerifiedSecondaryTimingBasis(projectIdInput: string, principal: PrincipalRef): Promise<DocumentView> {
    const projectId = requireUuid(projectIdInput);
    return await this.authorized(projectId, principal, "view_document", async (db) => {
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest " +
          "FROM stt_document_heads WHERE project_id=$1", [projectId],
      );
      const row = head.rows[0];
      if (!row) throw missing();
      if (sha256(row.document_json) !== row.content_digest) throw unavailable();
      let document: ScriptDocumentV2;
      try {
        document = checkedDocument(JSON.parse(row.document_json) as unknown,
          projectId, row.document_id).document;
      } catch { throw unavailable(); }
      return { projectId, revision: int(row.revision), digest: row.content_digest, document };
    });
  }

  /** An editor preflight. Never use a view_document grant to start a Research choice. */
  async getEditableResearchChoiceDocument(
    projectIdInput: string, principal: PrincipalRef, writeSessionId?: string,
  ): Promise<DocumentView> {
    const projectId = requireUuid(projectIdInput);
    const sessionId = writeSessionId === undefined ? undefined : requireUuid(writeSessionId);
    return await this.authorized(projectId, principal, "edit_document", async (db) => {
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest " +
          "FROM stt_document_heads WHERE project_id=$1", [projectId],
      );
      if (!head.rows[0]) throw missing();
      const row = head.rows[0];
      if (sha256(row.document_json) !== row.content_digest) throw unavailable();
      try {
        const document = checkedDocument(JSON.parse(row.document_json) as unknown, projectId, row.document_id).document;
        return { ...viewDocument(projectId, row), document };
      } catch { throw unavailable(); }
    }, sessionId);
  }

  /** No Research network request is made within this authorized SQL transaction/retry. */
  async applyResearchChoice(
    projectIdInput: string, principal: PrincipalRef, input: ResearchChoiceInput,
    latest: ResearchClipSnapshotV2, followUpLatest: readonly ResearchClipSnapshotV2[] = [],
    reviewedQuotes: ReadonlyMap<string, ResolvedFollowUpQuote> = new Map(),
  ): Promise<MutationReceipt | ResearchKeepReceipt> {
    const projectId = requireUuid(projectIdInput);
    const occurrenceId = requireUuid(input.occurrenceId);
    const researchProjectId = requireUuid(input.researchProjectId);
    const clipId = requireUuid(input.clipId);
    const expected = requireRevision(input.expectedRevision);
    const pinnedVersion = requireRevision(input.expectedClipVersion);
    const latestVersion = requireRevision(input.expectedLatestVersion);
    const sessionId = input.writeSessionId === undefined ? undefined : requireUuid(input.writeSessionId);
    if ((input.choice !== "keep" && input.choice !== "update") || pinnedVersion < 1 ||
        latestVersion < pinnedVersion || latestVersion !== latest.clipVersion ||
        latest.researchProjectId.toLowerCase() !== researchProjectId ||
        latest.clipId.toLowerCase() !== clipId ||
        (input.choice === "update" && latestVersion === pinnedVersion)) {
      throw conflict();
    }
    if (input.choice === "keep" && input.clientMutationId !== undefined) {
      throw new ProjectDocumentInputError("Keep requires no mutation identifier.");
    }
    const mutationId = input.choice === "update" ? requireUuid(input.clientMutationId) : undefined;
    const followUp = input.followUp === undefined ? undefined : parseResearchFollowUp(input.followUp);
    if (followUp && input.choice !== "update") throw new ProjectDocumentInputError("Keep has no follow-up.");
    if ((followUp?.choices.length ?? 0) !== followUpLatest.length || followUp?.choices.some((choice, index) => {
      const next = followUpLatest[index]!;
      return next.clipVersion !== choice.expectedLatestVersion ||
        next.researchProjectId.toLowerCase() !== choice.researchProjectId || next.clipId.toLowerCase() !== choice.clipId;
    })) throw conflict();
    const requestDigest = fingerprint({ kind: "research_choice", projectId, choice: input.choice,
      occurrenceId, researchProjectId, clipId, expectedRevision: expected,
      expectedClipVersion: pinnedVersion, expectedLatestVersion: latestVersion,
      ...(followUp ? { followUp } : {}) });
    return await this.authorized(projectId, principal, "edit_document", async (db, actor) => {
      if (mutationId) {
        await this.assertNoForeignMutation(db, projectId, actor, mutationId, "edit_document");
        const prior = await db.query<MutationRow>(
          "SELECT request_digest,revision::text,content_digest FROM stt_document_revisions" +
            " WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
          [projectId, actor, mutationId],
        );
        if (prior.rows[0]) {
          if (prior.rows[0].request_digest !== requestDigest) throw reused();
          const saved = await this.selectRevision(db, projectId, int(prior.rows[0].revision));
          if (saved.digest !== prior.rows[0].content_digest) throw unavailable();
          return { projectId, clientMutationId: mutationId, revision: saved.revision,
            digest: saved.digest, duplicateDelivery: true };
        }
      }
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest " +
          "FROM stt_document_heads WHERE project_id=$1 FOR UPDATE", [projectId],
      );
      const current = head.rows[0];
      if (!current) throw missing();
      if (sha256(current.document_json) !== current.content_digest) throw unavailable();
      let previous: ScriptDocumentV2;
      try {
        previous = checkedDocument(JSON.parse(current.document_json) as unknown,
          projectId, current.document_id).document;
      } catch { throw unavailable(); }
      if (int(current.revision) !== expected) throw conflict();
      const occurrences = enumerateResearchOccurrences(previous);
      const reviewed = (choice: { occurrenceId: string; researchProjectId: string; clipId: string; expectedClipVersion: number }) => {
        const saved = occurrences.find((entry) => entry.occurrenceId === choice.occurrenceId)?.pinned;
        return !!saved && saved.clipVersion === choice.expectedClipVersion &&
          saved.researchProjectId.toLowerCase() === choice.researchProjectId && saved.clipId.toLowerCase() === choice.clipId;
      };
      if (!reviewed({ occurrenceId, researchProjectId, clipId, expectedClipVersion: pinnedVersion }) ||
          !(followUp?.choices ?? []).every(reviewed)) throw conflict();
      if (input.choice === "keep") {
        // No writes, head bump, receipt or suppression flag. Its old bytes remain valid.
        return { projectId, choice: "keep", revision: expected,
          digest: current.content_digest, unchanged: true };
      }
      let next = checkedDocument(updateResearchOccurrence(previous, occurrenceId, latest),
        projectId, current.document_id);
      if (followUp) {
        const updated = followUp.choices.reduce((document, choice, index) =>
          updateResearchOccurrence(document, choice.occurrenceId, followUpLatest[index]!), next.document);
        const basis = checkedDocument(updated, projectId, current.document_id).document;
        next = checkedDocument(applyResearchFollowUp(basis, followUp.operations, reviewedQuotes), projectId, current.document_id);
        // The moves carry the reviewed clips; they never change one.
        assertFrozenResearchPinsOnPut(basis, next.document);
        assertFrozenQuotePinsOnPut(basis, next.document);
      }
      return await this.appendDocumentHead(db, projectId, current, previous, expected,
        actor, mutationId!, requestDigest, next);
    }, sessionId);
  }

  async getIdeas(projectIdInput: string, principal: PrincipalRef): Promise<IdeasView> {
    const projectId = requireUuid(projectIdInput);
    return await this.authorized(projectId, principal, "view_document", async (db) =>
      await this.selectIdeas(db, projectId));
  }

  /** Ideas-only writes never alter script-document/v2 or the build's frozen input. */
  async putIdeas(
    projectIdInput: string, principal: PrincipalRef, input: PutIdeasInput,
  ): Promise<IdeasMutationReceipt> {
    const keys = input && typeof input === "object" && !Array.isArray(input) &&
      Object.getPrototypeOf(input) === Object.prototype ? Reflect.ownKeys(input) : [];
    if (keys.length < 3 || keys.length > 4 ||
        !["expectedIdeasRevision", "clientMutationId", "ideas"].every((key) => Object.hasOwn(input, key)) ||
        keys.some((key) => typeof key !== "string" ||
          !["expectedIdeasRevision", "clientMutationId", "ideas", "writeSessionId"].includes(key))) {
      throw new ProjectDocumentInputError("Invalid Ideas write envelope.");
    }
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expected = requireRevision(input.expectedIdeasRevision);
    const sessionId = input.writeSessionId === undefined ? undefined : requireUuid(input.writeSessionId);
    // Validate the closed typed value before DB access; the authoritative
    // document identity is rechecked under live authorization inside the tx.
    const claimedId = requireUuid((input.ideas as unknown as { documentId?: unknown })?.documentId);
    const ideas = checkedIdeas(input.ideas, claimedId);
    const ideasJson = JSON.stringify(ideas);
    const digest = sha256(ideasJson);
    const requestDigest = fingerprint({ kind: "put_ideas", projectId,
      expectedIdeasRevision: expected, ideas });
    return await this.authorized(projectId, principal, "edit_document", async (db, actor) => {
      await this.assertNoForeignMutation(db, projectId, actor, mutationId, "put_ideas");
      const prior = await db.query<IdeasReceiptRow>(
        "SELECT m.operation,m.request_digest,m.ideas_revision::text,m.ideas_digest," +
          "m.document_revision::text,m.document_digest," +
          "r.document_id AS revision_document_id,r.request_digest AS revision_request_digest," +
          "r.ideas_json AS revision_json,r.content_digest AS revision_digest," +
          "r.operation AS revision_operation,r.document_revision::text AS revision_document_revision," +
          "r.actor_id AS revision_actor_id,r.client_mutation_id AS revision_mutation_id," +
          "r.expected_revision::text AS revision_expected,r.revision::text AS revision_number" +
          " FROM stt_ideas_mutation_receipts m LEFT JOIN stt_idea_revisions r" +
          " ON r.project_id=m.project_id AND r.revision=m.ideas_revision" +
          " WHERE m.project_id=$1 AND m.actor_id=$2 AND m.client_mutation_id=$3",
        [projectId, actor, mutationId],
      );
      const receipt = prior.rows[0];
      if (receipt) {
        if (receipt.operation !== "put_ideas" || receipt.request_digest !== requestDigest) throw reused();
        if (receipt.document_revision !== null || receipt.document_digest !== null ||
            receipt.revision_document_revision !== null ||
            receipt.revision_operation !== "put_ideas" ||
            receipt.revision_document_id !== ideas.documentId ||
            receipt.revision_actor_id !== actor || receipt.revision_mutation_id !== mutationId ||
            receipt.revision_number !== receipt.ideas_revision ||
            receipt.revision_expected === null ||
            int(receipt.revision_expected) !== expected ||
            receipt.revision_request_digest !== requestDigest ||
            receipt.revision_digest !== receipt.ideas_digest ||
            receipt.revision_json === null || sha256(receipt.revision_json) !== receipt.ideas_digest) {
          throw unavailable();
        }
        try {
          const persisted = checkedIdeas(JSON.parse(receipt.revision_json) as unknown, ideas.documentId);
          if (JSON.stringify(persisted) !== receipt.revision_json) throw unavailable();
        } catch { throw unavailable(); }
        return { projectId, clientMutationId: mutationId,
          ideasRevision: int(receipt.ideas_revision), ideasDigest: receipt.ideas_digest,
          duplicateDelivery: true };
      }
      const current = await this.selectIdeas(db, projectId, true);
      if (ideas.documentId !== current.ideas.documentId) {
        throw new ProjectDocumentInputError("Ideas document identity cannot change.");
      }
      if (current.ideasRevision !== expected) {
        throw conflict({ currentIdeasRevision: current.ideasRevision, currentDigest: current.digest });
      }
      if (expected >= Number.MAX_SAFE_INTEGER) {
        throw new ProjectDocumentInputError("Ideas revision exhausted.");
      }
      assertIdeaVersions(current.ideas, ideas);
      const revision = expected + 1;
      await db.query(
        "INSERT INTO stt_idea_revisions(project_id,revision,expected_revision,document_id," +
          "actor_id,client_mutation_id,operation,request_digest,content_digest,ideas_json)" +
          " VALUES($1,$2,$3,$4,$5,$6,'put_ideas',$7,$8,$9)",
        [projectId, revision, expected, ideas.documentId, actor, mutationId,
          requestDigest, digest, ideasJson],
      );
      if (!expected) {
        await db.query(
          "INSERT INTO stt_idea_heads(project_id,document_id,revision,ideas_json,content_digest,updated_by)" +
            " VALUES($1,$2,$3,$4,$5,$6)",
          [projectId, ideas.documentId, revision, ideasJson, digest, actor],
        );
      } else {
        const updated = await db.query<{ revision: string }>(
          "UPDATE stt_idea_heads SET revision=$3,ideas_json=$4,content_digest=$5," +
            "updated_by=$6,updated_at=now() WHERE project_id=$1 AND revision=$2" +
            " AND content_digest=$7 AND document_id=$8 RETURNING revision::text",
          [projectId, expected, revision, ideasJson, digest, actor, current.digest, ideas.documentId],
        );
        if (!updated.rows[0]) throw conflict({ currentIdeasRevision: expected });
      }
      await db.query(
        "INSERT INTO stt_ideas_mutation_receipts(project_id,actor_id,client_mutation_id," +
          "operation,request_digest,ideas_revision,ideas_digest)" +
          " VALUES($1,$2,$3,'put_ideas',$4,$5,$6)",
        [projectId, actor, mutationId, requestDigest, revision, digest],
      );
      return { projectId, clientMutationId: mutationId,
        ideasRevision: revision, ideasDigest: digest, duplicateDelivery: false };
    }, sessionId);
  }

  /** Place one excluded Draft note and record its Ideas backlink as one durable transaction. */
  async promoteIdea(
    projectIdInput: string, principal: PrincipalRef, input: PromoteIdeaInput,
  ): Promise<IdeaPromotionReceipt> {
    const keys = input && typeof input === "object" && !Array.isArray(input) &&
      Object.getPrototypeOf(input) === Object.prototype ? Reflect.ownKeys(input) : [];
    const required = ["expectedIdeasRevision", "expectedRevision", "clientMutationId",
      "ideaId", "draftBlockId", "orderKey", "destination"];
    if (keys.length < required.length || keys.length > required.length + 1 ||
        !required.every((key) => Object.hasOwn(input, key)) ||
        keys.some((key) => typeof key !== "string" ||
          ![...required, "writeSessionId"].includes(key))) {
      throw new ProjectDocumentInputError("Invalid Ideas promotion envelope.");
    }
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expectedIdeas = requireRevision(input.expectedIdeasRevision);
    const expectedDocument = requireRevision(input.expectedRevision);
    const ideaId = requireUuid(input.ideaId);
    const blockId = requireUuid(input.draftBlockId);
    if (ideaId === blockId) throw new ProjectDocumentInputError("Draft and Idea IDs must differ.");
    const placement = checkedPromotionPositionV1(input.orderKey, input.destination);
    const sessionId = input.writeSessionId === undefined ? undefined : requireUuid(input.writeSessionId);
    const requestDigest = fingerprint({ kind: "promote_idea", projectId,
      expectedIdeasRevision: expectedIdeas, expectedRevision: expectedDocument,
      ideaId, draftBlockId: blockId, ...placement });

    return await this.authorized(projectId, principal, "edit_document", async (db, actor) => {
      // Promotion uses the document revision key *and* the Ideas receipt key.
      // Check each directly: a complete pair is replayable, a partial or
      // foreign operation is not. Cross-endpoint checkpoint keys are reserved.
      await this.assertNoForeignMutation(db, projectId, actor, mutationId, "promote_idea");
      const prior = await db.query<IdeasReceiptRow>(
        "SELECT m.operation,m.request_digest,m.ideas_revision::text,m.ideas_digest," +
          "m.document_revision::text,m.document_digest," +
          "r.document_id AS revision_document_id,r.request_digest AS revision_request_digest," +
          "r.ideas_json AS revision_json,r.content_digest AS revision_digest," +
          "r.operation AS revision_operation,r.document_revision::text AS revision_document_revision," +
          "r.actor_id AS revision_actor_id,r.client_mutation_id AS revision_mutation_id," +
          "r.expected_revision::text AS revision_expected,r.revision::text AS revision_number" +
          " FROM stt_ideas_mutation_receipts m LEFT JOIN stt_idea_revisions r" +
          " ON r.project_id=m.project_id AND r.revision=m.ideas_revision" +
          " WHERE m.project_id=$1 AND m.actor_id=$2 AND m.client_mutation_id=$3",
        [projectId, actor, mutationId],
      );
      const priorDocument = await db.query<PromotionDocumentRow>(
        "SELECT r.revision::text,r.expected_revision::text,r.document_id,r.actor_id,r.client_mutation_id," +
          "r.request_digest," + STORED_VERSION_COLUMNS + " FROM stt_document_revisions r" +
          " WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
        [projectId, actor, mutationId],
      );
      const receipt = prior.rows[0];
      const savedDocument = priorDocument.rows[0] &&
        await new SavedVersions(db, projectId).open(priorDocument.rows[0]);
      if (receipt) {
        if (receipt.operation !== "promote_idea" || receipt.request_digest !== requestDigest) throw reused();
        if (!savedDocument || receipt.document_revision === null || receipt.document_digest === null ||
            receipt.revision_document_id !== savedDocument.document_id ||
            receipt.revision_operation !== "promote_idea" ||
            receipt.revision_actor_id !== actor || receipt.revision_mutation_id !== mutationId ||
            receipt.revision_number !== receipt.ideas_revision ||
            receipt.revision_expected === null || int(receipt.revision_expected) !== expectedIdeas ||
            int(receipt.ideas_revision) !== expectedIdeas + 1 ||
            receipt.revision_request_digest !== requestDigest ||
            receipt.revision_digest !== receipt.ideas_digest ||
            receipt.revision_json === null || sha256(receipt.revision_json) !== receipt.ideas_digest ||
            receipt.revision_document_revision !== receipt.document_revision ||
            savedDocument.revision !== receipt.document_revision ||
            savedDocument.expected_revision === null ||
            int(savedDocument.expected_revision) !== expectedDocument ||
            int(savedDocument.revision) !== expectedDocument + 1 ||
            savedDocument.actor_id !== actor || savedDocument.client_mutation_id !== mutationId ||
            savedDocument.request_digest !== requestDigest ||
            savedDocument.content_digest !== receipt.document_digest ||
            sha256(savedDocument.document_json) !== receipt.document_digest) throw unavailable();
        try {
          const ideas = checkedIdeas(JSON.parse(receipt.revision_json) as unknown, savedDocument.document_id);
          const doc = checkedDocument(JSON.parse(savedDocument.document_json) as unknown,
            projectId, savedDocument.document_id);
          const source = ideas.items.find((item) => item.id === ideaId);
          const notes = doc.document.activeDraft.blocks.filter((row) => row.id === blockId);
          if (JSON.stringify(ideas) !== receipt.revision_json ||
              doc.documentJson !== savedDocument.document_json ||
              !source || !source.linkedDraftBlockIds.includes(blockId) ||
              notes.length !== 1 || notes[0]?.type !== "note_draft" ||
              notes[0].state !== "excluded" || notes[0].text !== source.text ||
              notes[0].orderKey !== placement.orderKey) throw unavailable();
        } catch { throw unavailable(); }
        return { projectId, clientMutationId: mutationId,
          ideasRevision: int(receipt.ideas_revision), ideasDigest: receipt.ideas_digest,
          documentRevision: int(receipt.document_revision), documentDigest: receipt.document_digest,
          duplicateDelivery: true };
      }
      if (savedDocument) throw reused();

      // Lock the ordinary Draft head first, exactly as putDocument does. All
      // state and expected-version checks run under the authorized transaction.
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest " +
          "FROM stt_document_heads WHERE project_id=$1 FOR UPDATE", [projectId],
      );
      const current = head.rows[0];
      if (!current) throw missing();
      if (sha256(current.document_json) !== current.content_digest) throw unavailable();
      let previousDocument: ScriptDocumentV2;
      try {
        previousDocument = checkedDocument(JSON.parse(current.document_json) as unknown,
          projectId, current.document_id).document;
      } catch { throw unavailable(); }
      const ideasHead = await this.selectIdeas(db, projectId);
      if (int(current.revision) !== expectedDocument) {
        throw conflict({ currentRevision: int(current.revision), currentDigest: current.content_digest });
      }
      if (ideasHead.ideasRevision !== expectedIdeas) {
        throw conflict({ currentIdeasRevision: ideasHead.ideasRevision, currentDigest: ideasHead.digest });
      }
      if (expectedIdeas === Number.MAX_SAFE_INTEGER || expectedDocument === Number.MAX_SAFE_INTEGER) {
        throw new ProjectDocumentInputError("Revision exhausted.");
      }
      const next = promoteIdeaToNoteV1(previousDocument, ideasHead.ideas,
        ideaId, blockId, placement.orderKey, placement.destination);
      const document = checkedDocument(next.document, projectId, current.document_id);
      const ideas = checkedIdeas(next.ideas, current.document_id);
      const ideasJson = JSON.stringify(ideas);
      const ideasDigest = sha256(ideasJson);
      const documentReceipt = await this.appendDocumentHead(db, projectId, current, previousDocument,
        expectedDocument, actor, mutationId, requestDigest, document);
      const ideasRevision = expectedIdeas + 1;
      await db.query(
        "INSERT INTO stt_idea_revisions(project_id,revision,expected_revision,document_id," +
          "actor_id,client_mutation_id,operation,request_digest,content_digest,ideas_json," +
          "document_revision,document_digest)" +
          " VALUES($1,$2,$3,$4,$5,$6,'promote_idea',$7,$8,$9,$10,$11)",
        [projectId, ideasRevision, expectedIdeas, current.document_id, actor, mutationId,
          requestDigest, ideasDigest, ideasJson, documentReceipt.revision, documentReceipt.digest],
      );
      const updated = await db.query<{ revision: string }>(
        "UPDATE stt_idea_heads SET revision=$3,ideas_json=$4,content_digest=$5," +
          "updated_by=$6,updated_at=now() WHERE project_id=$1 AND revision=$2" +
          " AND content_digest=$7 AND document_id=$8 RETURNING revision::text",
        [projectId, expectedIdeas, ideasRevision, ideasJson, ideasDigest, actor,
          ideasHead.digest, current.document_id],
      );
      if (!updated.rows[0]) throw conflict({ currentIdeasRevision: expectedIdeas });
      await db.query(
        "INSERT INTO stt_ideas_mutation_receipts(project_id,actor_id,client_mutation_id," +
          "operation,request_digest,ideas_revision,ideas_digest,document_revision,document_digest)" +
          " VALUES($1,$2,$3,'promote_idea',$4,$5,$6,$7,$8)",
        [projectId, actor, mutationId, requestDigest, ideasRevision, ideasDigest,
          documentReceipt.revision, documentReceipt.digest],
      );
      return { projectId, clientMutationId: mutationId, ideasRevision, ideasDigest,
        documentRevision: documentReceipt.revision, documentDigest: documentReceipt.digest,
        duplicateDelivery: false };
    }, sessionId);
  }

  async getSettings(projectIdInput: string, principal: PrincipalRef,
    readback?: { setting: ProjectSettingKey; baseSettingsRevision: number }): Promise<SettingsView> {
    const projectId = requireUuid(projectIdInput);
    return await this.authorized(projectId, principal, "view_document", async (db) => {
      await this.selectProject(db, projectId);
      const head = await db.query<SettingsRow>(
        "SELECT settings_id,settings_revision::text,settings_json,content_digest " +
          "FROM stt_project_settings WHERE project_id=$1",
        [projectId],
      );
      const row = head.rows[0];
      const view = viewSettings(projectId, row);
      if (readback && row && readback.baseSettingsRevision < view.settingsRevision) {
        const key = requireSettingKey(readback.setting);
        const base = requireRevision(readback.baseSettingsRevision);
        const previous = await this.settingsAtRevision(db, projectId, row, base);
        if (!sameSettingValue(previous, view.settings, key)) {
          view.settingChange = { setting: key, currentValue: settingValue(view.settings, key),
            currentSettingsRevision: view.settingsRevision,
            ...await this.settingAttribution(db, projectId, key, view.settings, base, view.settingsRevision) };
        }
      }
      if (this.readRenderPresetInventory) {
        view.renderPresets = viewRenderPresets(view.settings, await this.readRenderPresetInventory(db, projectId));
      }
      return view;
    });
  }

  async getQuoteTemplateOptions(projectIdInput: string, principal: PrincipalRef) {
    const projectId = requireUuid(projectIdInput);
    return await this.authorized(projectId, principal, "view_document", async (db, actor) => {
      await this.selectProject(db, projectId);
      const head = await db.query<SettingsRow>(
        "SELECT settings_id,settings_revision::text,settings_json,content_digest " +
          "FROM stt_project_settings WHERE project_id=$1", [projectId]);
      const row = head.rows[0];
      let settings: SettingsView | null = null;
      if (row) {
        if (sha256(row.settings_json) !== row.content_digest) throw unavailable();
        try {
          settings = viewSettings(projectId, row);
          checkedSettings(settings.settings, projectId, row.settings_id);
        } catch { throw unavailable(); }
      }
      return { projectId, settings, choices: await this.selectableQuoteTemplates(projectId, actor) };
    });
  }

  async putDocument(
    projectIdInput: string, principal: PrincipalRef, input: PutDocumentInput,
    guard?: (db: SqlClient) => Promise<void>,
  ): Promise<MutationReceipt> {
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expected = requireRevision(input.expectedRevision);
    const sessionId = input.writeSessionId === undefined ? undefined : requireUuid(input.writeSessionId);
    const document = checkedDocument(input.document, projectId);
    const requestDigest = fingerprint({ expectedRevision: expected, document: document.document,
      ...(input.shotReplacement === undefined ? {} : { shotReplacement: input.shotReplacement }) });
    return await this.authorized(projectId, principal, "edit_document", async (db, actor) => {
      await this.assertNoForeignMutation(db, projectId, actor, mutationId, "edit_document");
      const prior = await db.query<MutationRow>(
        "SELECT request_digest,revision::text,content_digest FROM stt_document_revisions " +
          "WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
        [projectId, actor, mutationId],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_digest !== requestDigest) throw reused();
        return { projectId, clientMutationId: mutationId, revision: int(prior.rows[0].revision),
          digest: prior.rows[0].content_digest, duplicateDelivery: true };
      }
      // Acquire the live head before the saved document lock. Reconciliation
      // can park a live word comment only if this pre-edit selection still matches.
      let live: Awaited<ReturnType<CommentAnchorResolver>> = null;
      try { live = await this.resolveCommentAnchors?.(db, projectId, "update") ?? null; }
      catch { /* Fail closed for live provenance; do not block an ordinary document save. */ }
      await guard?.(db);
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest " +
          "FROM stt_document_heads WHERE project_id=$1 FOR UPDATE",
        [projectId],
      );
      const current = head.rows[0];
      if (!current) throw missing();
      // Comment mutations lock this same row before the comment head. Holding
      // it through replacement prevents a comment write from racing the edit.
      if (sha256(current.document_json) !== current.content_digest) throw unavailable();
      let previousDocument: ScriptDocumentV2;
      try {
        previousDocument = checkedDocument(JSON.parse(current.document_json) as unknown,
          projectId, current.document_id).document;
      } catch {
        throw unavailable();
      }
      if (requireUuid(document.document.id) !== requireUuid(current.document_id)) {
        throw new ProjectDocumentInputError("Document ID cannot change.");
      }
      if (int(current.revision) !== expected) {
        throw conflict({ currentRevision: int(current.revision), currentDigest: current.content_digest });
      }
      // A whole-document replacement cannot silently upgrade/downgrade, edit,
      // or remove the frozen Research pin of an existing visual occurrence.
      // Historical checkpoint restoration and the explicit authorized Research
      // choice have separate paths and are intentionally not subject to PUT.
      if (!sameLegacyTransitionMenu(previousDocument, document.document)) {
        await this.auth.authorizeInTransaction(db, projectId, principal, "manage_settings");
      }
      assertFrozenResearchPinsOnPut(previousDocument, document.document);
      const replacedShot = input.shotReplacement === undefined ? undefined
        : verifiedShotReplacement(previousDocument, document.document, input.shotReplacement);
      return await this.appendDocumentHead(db, projectId, current, previousDocument,
        expected, actor, mutationId, requestDigest, document, undefined, false, false,
        { live, ...(replacedShot && { replacedShot }) });
    }, sessionId);
  }

  private pageRequestDigest(projectId: string, input: PageOperation): string {
    return fingerprint({ kind: "page_authoring", projectId, occurrenceId: input.occurrenceId,
      expectedRevision: input.expectedRevision, expectedDigest: input.expectedDigest, command: input.command });
  }

  private async pageReplay(db: SqlClient, projectId: string, actor: string, input: PageOperation): Promise<MutationReceipt | null> {
    await this.assertNoForeignMutation(db, projectId, actor, input.clientMutationId, "edit_document");
    const prior = await db.query<MutationRow>(
      "SELECT request_digest,revision::text,content_digest FROM stt_document_revisions WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
      [projectId, actor, input.clientMutationId],
    );
    if (!prior.rows[0]) return null;
    if (prior.rows[0].request_digest !== this.pageRequestDigest(projectId, input)) throw reused();
    const saved = await this.selectRevision(db, projectId, int(prior.rows[0].revision));
    if (saved.digest !== prior.rows[0].content_digest) throw unavailable();
    return { projectId, clientMutationId: input.clientMutationId, revision: saved.revision, digest: saved.digest, duplicateDelivery: true };
  }

  async getPageReplay(projectIdInput: string, principal: PrincipalRef, input: PageOperation): Promise<MutationReceipt | null> {
    const projectId = requireUuid(projectIdInput);
    requireUuid(input.clientMutationId);
    requireRevision(input.expectedRevision);
    return await this.authorized(projectId, principal, "edit_document", async (db, actor) =>
      this.pageReplay(db, projectId, actor, input), input.writeSessionId === undefined ? undefined : requireUuid(input.writeSessionId));
  }

  /** Only the trusted PageAuthoringService supplies independently verified evidence. */
  async applyPageOperation(projectIdInput: string, principal: PrincipalRef, input: PageOperation,
    evidence: VerifiedPageEvidence, guard?: PageWriteGuard): Promise<MutationReceipt> {
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expected = requireRevision(input.expectedRevision);
    return await this.authorized(projectId, principal, "edit_document", async (db, actor) => {
      const replay = await this.pageReplay(db, projectId, actor, input);
      if (replay) return replay;
      await guard?.(db, projectId);
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest FROM stt_document_heads WHERE project_id=$1 FOR UPDATE",
        [projectId]);
      const current = head.rows[0];
      if (!current) throw missing();
      if (sha256(current.document_json) !== current.content_digest) throw unavailable();
      if (int(current.revision) !== expected || current.content_digest !== input.expectedDigest) throw conflict();
      const previous = checkedDocument(JSON.parse(current.document_json) as unknown, projectId, current.document_id).document;
      let original: ScriptDocumentV2 | undefined;
      if (input.command.kind === "undo") {
        const revision = requireRevision(input.command.originalRevision);
        if (revision + 1 !== expected) throw conflict();
        const savedOriginal = await this.selectRevision(db, projectId, revision);
        const prior = await db.query<MutationRow>(
          "SELECT request_digest,revision::text,content_digest FROM stt_document_revisions WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
          [projectId, actor, requireUuid(input.command.originalMutationId)]);
        const originalDigest = this.pageRequestDigest(projectId, { occurrenceId: input.occurrenceId,
          expectedRevision: revision, expectedDigest: savedOriginal.digest, clientMutationId: input.command.originalMutationId,
          command: input.command.originalCommand });
        if (!prior.rows[0] || int(prior.rows[0].revision) !== expected ||
            prior.rows[0].content_digest !== current.content_digest || prior.rows[0].request_digest !== originalDigest) throw conflict();
        original = savedOriginal.document;
      }
      const next = checkedDocument(editPage(previous, input, evidence, original), projectId, current.document_id);
      if (next.documentJson === current.document_json) throw conflict();
      return this.appendDocumentHead(db, projectId, current, previous, expected, actor, mutationId,
        this.pageRequestDigest(projectId, input), next, undefined, true);
    }, input.writeSessionId === undefined ? undefined : requireUuid(input.writeSessionId));
  }

  /** Host-only saved-head gesture, re-evaluated against the locked document. */
  async saveYouTubePresentation(
    projectIdInput: string, principal: PrincipalRef, input: YouTubePresentationSave,
    guard?: (db: SqlClient) => Promise<void>,
  ): Promise<MutationReceipt & { document: ScriptDocumentV2 }> {
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expected = requireRevision(input.expectedRevision);
    const rowRevision = requireRevision(input.expectedRowEditRevision);
    if (!validYouTubePresentationCommandV2(input.command)) throw new ProjectDocumentInputError("Invalid presentation gesture.");
    const history = input.history;
    if (history && (!validYouTubePresentationCommandV2(history.originalCommand) ||
        !["set_authored", "set_narration_authored"].includes(input.command.edit.kind) ||
        history.originalCommand.edit.kind !== input.command.edit.kind ||
        history.originalCommand.rowId !== input.command.rowId || history.originalCommand.payloadId !== input.command.payloadId)) {
      throw new ProjectDocumentInputError("Invalid presentation history gesture.");
    }
    const requestDigest = fingerprint({ operation: "youtube_presentation", expected,
      expectedDigest: input.expectedDigest, rowRevision, command: input.command, ...(history && { history }) });
    return await this.authorized(projectId, principal, "edit_document", async (db, actor) => {
      await this.assertNoForeignMutation(db, projectId, actor, mutationId, "edit_document");
      const prior = await db.query<MutationRow>(
        "SELECT request_digest,revision::text,content_digest FROM stt_document_revisions " +
          "WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3", [projectId, actor, mutationId]);
      if (prior.rows[0]) {
        if (prior.rows[0].request_digest !== requestDigest) throw reused();
        const saved = await this.selectRevision(db, projectId, int(prior.rows[0].revision));
        if (saved.digest !== prior.rows[0].content_digest) throw unavailable();
        return { projectId, clientMutationId: mutationId, revision: saved.revision,
          digest: saved.digest, document: saved.document, duplicateDelivery: true };
      }
      await guard?.(db);
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest " +
          "FROM stt_document_heads WHERE project_id=$1 FOR UPDATE", [projectId]);
      const current = head.rows[0];
      if (!current) throw missing();
      if (sha256(current.document_json) !== current.content_digest) throw unavailable();
      const priorHead = viewDocument(projectId, current);
      try { checkedDocument(priorHead.document, projectId, current.document_id); } catch { throw unavailable(); }
      if (priorHead.revision !== expected || priorHead.digest !== input.expectedDigest ||
          (priorHead.document.rowEditRevision ?? 0) !== rowRevision) throw conflict();
      // Verify the original immutable ordinary edit and its before/after
      // documents under the current authorized head lock. A client cannot
      // declare arbitrary stale anchors to be an undo, or restore another
      // occurrence's intent. The same receipt supports both directions.
      let restoration;
      if (history) {
        const priorMutation = await db.query<MutationRow>(
          "SELECT request_digest,revision::text,content_digest FROM stt_document_revisions " +
            "WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
          [projectId, actor, requireUuid(history.originalMutationId)]);
        const original = priorMutation.rows[0];
        if (!original) throw conflict();
        const afterRevision = int(original.revision);
        if (afterRevision < 2 || afterRevision > expected) throw conflict();
        const before = await this.selectRevision(db, projectId, afterRevision - 1);
        const after = await this.selectRevision(db, projectId, afterRevision);
        if (before.document.id !== priorHead.document.id || after.document.id !== priorHead.document.id ||
            after.digest !== original.content_digest || original.request_digest !== fingerprint({
              operation: "youtube_presentation", expected: before.revision, expectedDigest: before.digest,
              rowRevision: before.document.rowEditRevision ?? 0, command: history.originalCommand,
            })) throw conflict();
        const { rowId, payloadId } = input.command;
        const locate = (doc: ScriptDocumentV2) => findYouTubePresentationOwnerV2(doc, rowId, payloadId);
        const old = locate(before.document), saved = locate(after.document), now = locate(priorHead.document);
        const basis = (owner: NonNullable<ReturnType<typeof locate>>) => ({
          sequence: owner.sequence?.id, slot: owner.slot?.id, researchClip: owner.researchClip,
          frameBinding: owner.frameBinding, range: owner.selectedSourceRange, pictureKind: owner.payload.pictureKind,
        });
        if (!old?.payload.youtubePresentation || !saved?.payload.youtubePresentation || !now?.payload.youtubePresentation ||
            !isDeepStrictEqual(basis(old), basis(saved)) || !isDeepStrictEqual(basis(saved), basis(now))) throw conflict();
        const oldState = old.payload.youtubePresentation, savedState = saved.payload.youtubePresentation;
        const currentState = now.payload.youtubePresentation;
        if (isDeepStrictEqual(oldState, savedState)) throw conflict();
        if (isDeepStrictEqual(currentState, savedState)) restoration = oldState;
        else if (isDeepStrictEqual(currentState, oldState)) restoration = savedState;
        else throw conflict();
      }
      const result = applyRowEditV2(priorHead.document, rowRevision, input.command,
        undefined, undefined, [], undefined, undefined, undefined, input.evidence, undefined, restoration);
      if (!result.ok) throw new ProjectDocumentError("version_conflict", 409,
        { operationCode: result.diagnostics[0]?.code ?? "YOUTUBE_PRESENTATION_INVALID" });
      const next = checkedDocument(result.document, projectId, current.document_id);
      assertFrozenResearchPinsOnPut(priorHead.document, next.document);
      const receipt = await this.appendDocumentHead(db, projectId, current, priorHead.document,
        expected, actor, mutationId, requestDigest, next, undefined, false, true);
      return { ...receipt, document: next.document };
    });
  }

  private async selectFootageReceipt(db: SqlClient, projectId: string, actor: string, mutationId: string,
    requestDigest: string): Promise<(MutationReceipt & { document: ScriptDocumentV2 }) | undefined> {
    await this.assertNoForeignMutation(db, projectId, actor, mutationId, "edit_document");
    const { rows: [prior] } = await db.query<MutationRow>(
      "SELECT request_digest,revision::text,content_digest FROM stt_document_revisions " +
        "WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3", [projectId, actor, mutationId]);
    if (!prior) return undefined;
    if (prior.request_digest !== requestDigest) throw reused();
    const saved = await this.selectRevision(db, projectId, int(prior.revision));
    if (saved.digest !== prior.content_digest) throw unavailable();
    return { projectId, clientMutationId: mutationId, revision: saved.revision, digest: saved.digest,
      document: saved.document, duplicateDelivery: true };
  }

  /** Look up an authorized retry before checking today's head or resolving media again. */
  async readFootageReplacementReceipt(principal: PrincipalRef, request: FootageReplacementRequest) {
    const projectId = requireUuid(request.timelineProjectId);
    const mutationId = requireUuid(request.clientMutationId);
    return await this.authorized(projectId, principal, "edit_document", (db, actor) =>
      this.selectFootageReceipt(db, projectId, actor, mutationId, fingerprint({ operation: "replace_footage", request })));
  }

  /** Host-only command. The caller verifies Research and signs the exact replacement's Undo. */
  async saveFootageReplacement(
    projectIdInput: string, principal: PrincipalRef, input: FootageReplacementSave,
    guard?: (db: SqlClient) => Promise<void>,
  ): Promise<MutationReceipt & { document: ScriptDocumentV2 }> {
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expected = requireRevision(input.expectedRevision);
    return await this.authorized(projectId, principal, "edit_document", async (db, actor) => {
      const requestDigest = input.edit.kind === "replace" ? fingerprint({ operation: "replace_footage", request: input.edit.request })
        : fingerprint({ operation: "footage_replacement", ...input });
      const prior = await this.selectFootageReceipt(db, projectId, actor, mutationId, requestDigest);
      if (prior) return prior;
      await guard?.(db);
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest " +
          "FROM stt_document_heads WHERE project_id=$1 FOR UPDATE", [projectId],
      );
      if (!head.rows[0]) throw missing();
      const current = head.rows[0];
      if (sha256(current.document_json) !== current.content_digest) throw unavailable();
      const priorHead = viewDocument(projectId, current);
      if (priorHead.revision !== expected || priorHead.digest !== input.expectedDigest) {
        // An identical delivery can commit between the first lookup and this lock.
        const concurrent = await this.selectFootageReceipt(db, projectId, actor, mutationId, requestDigest);
        if (concurrent) return concurrent;
        throw conflict();
      }

      let nextDocument: ScriptDocumentV2;
      if (input.edit.kind === "replace") {
        const { target, candidate, binding, sourceRate, duration } = input.edit.verified;
        const result = replaceResearchClipV2(priorHead.document, target, candidate, binding, sourceRate, duration);
        if (!result?.ok) throw conflict();
        nextDocument = result.document;
      } else if (input.edit.kind === "timed") {
        const { occurrenceId, latest, cut } = input.edit;
        const updated = takeUpTimedVersionV2(priorHead.document, occurrenceId, latest, cut);
        if (!updated) throw conflict();
        nextDocument = updated;
      } else {
        // The host's Undo proof binds this saved original to the exact replacement digest.
        const originalRevision = requireRevision(input.edit.originalRevision);
        if (originalRevision >= expected) throw conflict();
        const replacement = await this.selectRevision(db, projectId, originalRevision + 1);
        const original = await this.selectRevision(db, projectId, originalRevision);
        if (replacement.digest === priorHead.digest) nextDocument = original.document;
        else if (replacement.digest !== input.edit.savedDigest) throw conflict();
        else {
          const incompatible = () => conflict({ operationCode: "EXTRAS_HISTORY_INCOMPATIBLE" });
          const restored = await db.query("SELECT 1 FROM stt_document_restores WHERE project_id=$1 " +
            "AND new_revision>$2 AND new_revision<=$3 LIMIT 1", [projectId, replacement.revision, expected]);
          const reversed = restored.rows[0] ? null
            : undoResearchFollowUp(replacement.document, original.document, priorHead.document);
          if (!reversed) throw incompatible();
          try { nextDocument = checkedDocument(reversed, projectId, current.document_id).document; }
          catch (error) { throw error instanceof ProjectDocumentInputError ? incompatible() : error; }
        }
      }
      const next = checkedDocument(nextDocument, projectId, current.document_id);
      const receipt = await this.appendDocumentHead(db, projectId, current, priorHead.document,
        expected, actor, mutationId, requestDigest, next);
      return { ...receipt, document: next.document };
    });
  }

  /**
   * Relink a clip whose project copy went missing (#945): one revision, so one
   * Undo, with the clip's identity and trim unchanged. Undo restores the saved
   * original; it never deletes the restored project copy.
   */
  async relinkLocalFile(
    projectIdInput: string, principal: PrincipalRef, input: LocalFileRelinkSave,
  ): Promise<MutationReceipt & { document: ScriptDocumentV2 }> {
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expected = requireRevision(input.expectedRevision);
    const { edit } = input;
    const relinkDigest = (revision: number, digest: string): string =>
      fingerprint({ operation: "local_file_relink", revision, digest, relink: edit.relink });
    const requestDigest = edit.kind === "relink" ? relinkDigest(expected, input.expectedDigest)
      : fingerprint({ operation: "local_file_relink_undo", ...input });
    // Hashing a large copy must not hold the document lock, nor run for a stranger.
    await this.authorized(projectId, principal, "edit_document", () => Promise.resolve());
    if (!this.localRelinks) throw unavailable();
    const proof = edit.kind === "relink"
      ? await this.localRelinks.confirm(projectId, edit.relink.mediaReferenceId, mutationId) : null;
    return await this.authorized(projectId, principal, "edit_document", async (db, actor) => {
      await this.assertNoForeignMutation(db, projectId, actor, mutationId, "edit_document");
      const prior = await db.query<MutationRow>(
        "SELECT request_digest,revision::text,content_digest FROM stt_document_revisions " +
          "WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
        [projectId, actor, mutationId],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_digest !== requestDigest) throw reused();
        const saved = await this.selectRevision(db, projectId, int(prior.rows[0].revision));
        if (saved.digest !== prior.rows[0].content_digest) throw unavailable();
        return { projectId, clientMutationId: mutationId, revision: saved.revision, digest: saved.digest,
          document: saved.document, duplicateDelivery: true };
      }
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest " +
          "FROM stt_document_heads WHERE project_id=$1 FOR UPDATE", [projectId],
      );
      if (!head.rows[0]) throw missing();
      const current = head.rows[0];
      if (sha256(current.document_json) !== current.content_digest) throw unavailable();
      const priorHead = viewDocument(projectId, current);
      if (priorHead.revision !== expected || priorHead.digest !== input.expectedDigest) throw conflict();

      let nextDocument: ScriptDocumentV2;
      if (edit.kind === "relink") {
        if (!proof) {
          throw new ProjectDocumentError("content_mismatch", 409, { message: LOCAL_FILE_RELINK_MESSAGES.not_restored });
        }
        const result = relinkLocalFileV2(priorHead.document, edit.relink, proof.expected, proof.measured);
        if (!result.ok) {
          if (result.code === "content_mismatch") {
            throw new ProjectDocumentError("content_mismatch", 409, { message: result.message });
          }
          throw conflict({ reason: result.code, message: result.message });
        }
        nextDocument = result.document;
      } else {
        // The head must be exactly the saved result of this relink request. It may
        // be a later revision with the same bytes (relink A, relink B, undo B).
        const originalRevision = requireRevision(edit.originalRevision);
        if (originalRevision >= expected) throw conflict();
        const original = await this.selectRevision(db, projectId, originalRevision);
        const relinked = await db.query<MutationRow>(
          "SELECT request_digest,revision::text,content_digest FROM stt_document_revisions " +
            "WHERE project_id=$1 AND revision=$2", [projectId, originalRevision + 1],
        );
        if (relinked.rows[0]?.content_digest !== priorHead.digest ||
            relinked.rows[0].request_digest !== relinkDigest(originalRevision, original.digest)) throw conflict();
        nextDocument = original.document;
      }
      const next = checkedDocument(nextDocument, projectId, current.document_id);
      const receipt = await this.appendDocumentHead(db, projectId, current, priorHead.document,
        expected, actor, mutationId, requestDigest, next);
      return { ...receipt, document: next.document };
    });
  }

  /**
   * Live-collaboration seam (#384). These run inside a transaction the
   * collaboration service has already authorized; they never authorize.
   * Reads lock the document head, so a whole-document save and a live merge
   * are always ordered and neither can overwrite the other unseen.
   */
  async readLiveBasis(db: SqlClient, projectIdInput: string): Promise<LiveBasis> {
    const projectId = requireUuid(projectIdInput);
    const head = await db.query<HeadRow & { updated_by: string }>(
      "SELECT document_id,revision::text,document_json,content_digest,updated_by " +
        "FROM stt_document_heads WHERE project_id=$1 FOR UPDATE",
      [projectId],
    );
    const current = head.rows[0];
    if (!current) throw missing();
    if (sha256(current.document_json) !== current.content_digest) throw unavailable();
    let document: ScriptDocumentV2;
    try {
      document = checkedDocument(JSON.parse(current.document_json) as unknown, projectId, current.document_id).document;
    } catch { throw unavailable(); }
    const ideas = await this.selectIdeas(db, projectId);
    return { projectId, documentId: current.document_id, documentRevision: int(current.revision),
      document, documentDigest: current.content_digest, documentUpdatedBy: current.updated_by, ideasRevision: ideas.ideasRevision, ideas: ideas.ideas };
  }

  /** The exact saved script and Ideas at two earlier revisions, for a three-way merge. */
  async readLiveRevisions(
    db: SqlClient, projectIdInput: string, documentRevision: number, ideasRevision: number,
  ): Promise<{ document: ScriptDocumentV2; ideas: IdeaOutlineV1 }> {
    const projectId = requireUuid(projectIdInput);
    const saved = await db.query<StoredVersion & { document_id: string }>(
      "SELECT r.document_id," + STORED_VERSION_COLUMNS +
        " FROM stt_document_revisions r WHERE r.project_id=$1 AND r.revision=$2",
      [projectId, requireRevision(documentRevision)],
    );
    if (!saved.rows[0]) throw unavailable();
    const row = await new SavedVersions(db, projectId).open(saved.rows[0]);
    // The merge removes whatever is missing from this text, so it must be the exact saved text.
    if (sha256(row.document_json) !== row.content_digest) throw damagedVersion();
    let ideas = emptyIdeasV1(row.document_id);
    if (requireRevision(ideasRevision) > 0) {
      const older = await db.query<{ ideas_json: string }>(
        "SELECT ideas_json FROM stt_idea_revisions WHERE project_id=$1 AND revision=$2",
        [projectId, ideasRevision],
      );
      if (!older.rows[0]) throw unavailable();
      ideas = checkedIdeas(JSON.parse(older.rows[0].ideas_json) as unknown, row.document_id);
    }
    return { document: JSON.parse(row.document_json) as ScriptDocumentV2, ideas };
  }

  /** Save a merged script as the next ordinary revision. Throws invalid_request if it cannot be stored. */
  async commitLiveDocument(
    db: SqlClient, projectIdInput: string, actor: string, expectedRevision: number, input: unknown,
    returnedLive?: Omit<CommentLiveHead, "matches" | "documentRevision">,
  ): Promise<MutationReceipt> {
    const projectId = requireUuid(projectIdInput);
    const expected = requireRevision(expectedRevision);
    // A Stash transfer is materialized before the collaboration transaction
    // overwrites the locked live head. Only that pre-cut selection can match.
    let live: Awaited<ReturnType<CommentAnchorResolver>> = null;
    try { live = await this.resolveCommentAnchors?.(db, projectId) ?? null; }
    catch { /* Fail closed for live provenance; preserve the ordinary materialization. */ }
    const head = await db.query<HeadRow>(
      "SELECT document_id,revision::text,document_json,content_digest " +
        "FROM stt_document_heads WHERE project_id=$1 FOR UPDATE",
      [projectId],
    );
    const current = head.rows[0];
    if (!current) throw missing();
    if (int(current.revision) !== expected) throw conflict({ currentRevision: int(current.revision) });
    const next = checkedDocument(input, projectId, current.document_id);
    let previousDocument: ScriptDocumentV2;
    try {
      previousDocument = checkedDocument(JSON.parse(current.document_json) as unknown,
        projectId, current.document_id).document;
    } catch { throw unavailable(); }
    if (!sameLegacyTransitionMenu(previousDocument, next.document)) {
      throw new ProjectDocumentInputError("Save project transitions through project settings.");
    }
    return await this.appendDocumentHead(db, projectId, current, previousDocument, expected, actor,
      randomUUID(), fingerprint({ expectedRevision: expected, document: next.document }), next,
      undefined, false, false, { live }, true, returnedLive);
  }

  /**
   * Save merged Ideas as the next Ideas revision. Item versions and Draft
   * backlinks are server-owned: versions are recomputed from what changed, and
   * backlinks only ever come from an atomic promotion.
   */
  async commitLiveIdeas(
    db: SqlClient, projectIdInput: string, actor: string, expectedIdeasRevision: number, input: unknown,
  ): Promise<{ ideasRevision: number; changed: boolean }> {
    const projectId = requireUuid(projectIdInput);
    const expected = requireRevision(expectedIdeasRevision);
    const current = await this.selectIdeas(db, projectId, true);
    if (current.ideasRevision !== expected) throw conflict({ currentIdeasRevision: current.ideasRevision });
    const older = new Map(current.ideas.items.map((item) => [item.id, item]));
    const merged = requireObject(input);
    const items = canonicalIdeaOrder((Array.isArray(merged.items) ? merged.items : [])
      .map((value: unknown) => requireObject(value) as unknown as IdeaItemV1)).map((item) => {
      const old = older.get(item.id);
      const next = { ...item, linkedDraftBlockIds: old ? old.linkedDraftBlockIds : [],
        ...(old ? {} : { state: "open" as const }) };
      const changed = !old || (Object.keys(next) as (keyof IdeaItemV1)[])
        .some((key) => key !== "version" && JSON.stringify(next[key]) !== JSON.stringify(old[key]));
      return { ...next, version: old ? old.version + (changed ? 1 : 0) : 1 };
    });
    const ideas = checkedIdeas({ ...merged, items }, current.ideas.documentId);
    const ideasJson = JSON.stringify(ideas);
    if (ideasJson === JSON.stringify(current.ideas)) return { ideasRevision: expected, changed: false };
    const digest = sha256(ideasJson);
    const mutationId = randomUUID();
    const requestDigest = fingerprint({ kind: "put_ideas", projectId, expectedIdeasRevision: expected, ideas });
    const revision = expected + 1;
    await db.query(
      "INSERT INTO stt_idea_revisions(project_id,revision,expected_revision,document_id," +
        "actor_id,client_mutation_id,operation,request_digest,content_digest,ideas_json)" +
        " VALUES($1,$2,$3,$4,$5,$6,'put_ideas',$7,$8,$9)",
      [projectId, revision, expected, ideas.documentId, actor, mutationId, requestDigest, digest, ideasJson],
    );
    if (!expected) {
      await db.query(
        "INSERT INTO stt_idea_heads(project_id,document_id,revision,ideas_json,content_digest,updated_by)" +
          " VALUES($1,$2,$3,$4,$5,$6)",
        [projectId, ideas.documentId, revision, ideasJson, digest, actor],
      );
    } else {
      const updated = await db.query<{ revision: string }>(
        "UPDATE stt_idea_heads SET revision=$3,ideas_json=$4,content_digest=$5," +
          "updated_by=$6,updated_at=now() WHERE project_id=$1 AND revision=$2 RETURNING revision::text",
        [projectId, expected, revision, ideasJson, digest, actor],
      );
      if (!updated.rows[0]) throw conflict({ currentIdeasRevision: expected });
    }
    await db.query(
      "INSERT INTO stt_ideas_mutation_receipts(project_id,actor_id,client_mutation_id," +
        "operation,request_digest,ideas_revision,ideas_digest) VALUES($1,$2,$3,'put_ideas',$4,$5,$6)",
      [projectId, actor, mutationId, requestDigest, revision, digest],
    );
    return { ideasRevision: revision, changed: true };
  }

  /** Extras edits are a locked, authorized document write, never a read-then-PUT. */
  async applyExtrasOperation(
    projectIdInput: string, principal: PrincipalRef, input: ExtrasOperationInput,
    guard?: (db: SqlClient) => Promise<void>,
    verifyResearch?: (pin: ResearchClipSnapshotV2, row: VisualOnlyBlockV2, binding?: ResearchFrameBindingV2) => Promise<void>,
  ): Promise<MutationReceipt> {
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expected = requireRevision(input.expectedRevision);
    const sessionId = input.writeSessionId === undefined ? undefined : requireUuid(input.writeSessionId);
    let command: ReturnType<typeof parseExtrasOperationCommand> = null;
    let history: { direction: "undo" | "redo"; originalMutationId: string } | undefined;
    try {
      const replay = parseExtrasHistoryCommand(input.operation);
      if (replay) {
        history = { direction: replay.direction, originalMutationId: requireUuid(replay.originalMutationId) };
        command = replay.originalOperation;
      } else {
        command = parseExtrasOperationCommand(input.operation);
      }
    } catch {
      command = null;
    }
    // The Research read may take its own DB connection. Verify outside the write
    // transaction, then accept that evidence only for the exact saved head.
    let verifiedTrimDigest: string | undefined;
    if (!history && command?.kind === "trim_stash_clip" && verifyResearch) {
      const basis = await this.getEditableResearchChoiceDocument(projectId, principal, sessionId);
      if (basis.revision === expected && basis.digest === command.expectedDigest) {
        const row = stashClipTrimRow(basis.document, command);
        if (row?.researchClip && row.version === command.rowVersion && row.researchClip.clipId === command.clipId &&
            row.researchClip.researchProjectId === command.researchProjectId && row.researchClip.clipVersion === command.clipVersion &&
            !stashClipTrimLocked(basis.document, row.id) && supportedStashClipTrim(row) &&
            canBindStashClipTrim(row) === !!command.binding) {
          await verifyResearch(row.researchClip, row, command.binding);
          verifiedTrimDigest = basis.digest;
        }
      }
    }
    return await this.authorized(projectId, principal, "edit_document", async (db, actor) => {
      // Recheck permissions and the write-session lease BEFORE honoring a replay.
      if (!command || (input.recordHistory !== undefined && input.recordHistory !== true) ||
          ((history || input.recordHistory) && (!guard || !sessionId)) || (history && input.recordHistory)) {
        throw new ProjectDocumentError("invalid_request", 400,
        { operationCode: "EXTRAS_COMMAND_INVALID" });
      }
      const operationDigest = (expectedRevision: number, writeSession?: string) =>
        fingerprint({ kind: "extras_operation", projectId, expectedRevision, operation: command,
          ...(writeSession && { writeSession }) });
      const requestDigest = history ?
        fingerprint({ kind: "extras_history", ...history, sessionId, expected, operation: command }) :
        operationDigest(expected, input.recordHistory === true ? sessionId : undefined);
      await this.assertNoForeignMutation(db, projectId, actor, mutationId, "edit_document");
      const prior = await db.query<MutationRow>(
        "SELECT request_digest,revision::text,content_digest FROM stt_document_revisions " +
          "WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
        [projectId, actor, mutationId],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_digest !== requestDigest) throw reused();
        const revision = await this.selectRevision(db, projectId, int(prior.rows[0].revision));
        if (revision.digest !== prior.rows[0].content_digest) throw unavailable();
        // The first answer may have been lost, so a repeated copy says again what it left out.
        const copied = !history && (command.kind === "duplicate_stash_rows" || command.kind === "duplicate_within_stash") ? applyExtrasStorageOperation(
          (await this.selectRevision(db, projectId, revision.revision - 1)).document, command, randomUUID) : null;
        return { projectId, clientMutationId: mutationId, revision: revision.revision,
          digest: revision.digest, duplicateDelivery: true, ...savedWarnings(copied?.diagnostics) };
      }
      // Resolve the pre-command live head before the saved document lock. A
      // word Stash may park a comment only when its original CRDT selection
      // still identifies the exact characters being removed.
      let live: Awaited<ReturnType<CommentAnchorResolver>> = null;
      try { live = await this.resolveCommentAnchors?.(db, projectId, "update") ?? null; }
      catch { /* Fail closed for live provenance; do not block an ordinary Extras save. */ }
      // Comments acquire this same head lock: the edit and comment rebase
      // either commit together or roll back together.
      await guard?.(db);
      const head = await db.query<HeadRow>(
        "SELECT document_id,revision::text,document_json,content_digest " +
          "FROM stt_document_heads WHERE project_id=$1 FOR UPDATE",
        [projectId],
      );
      const current = head.rows[0];
      if (!current) throw missing();
      if (sha256(current.document_json) !== current.content_digest) throw unavailable();
      let previousDocument: ScriptDocumentV2;
      try {
        previousDocument = checkedDocument(JSON.parse(current.document_json) as unknown,
          projectId, current.document_id).document;
      } catch {
        throw unavailable();
      }
      if (int(current.revision) !== expected) {
        throw conflict({ currentRevision: int(current.revision), currentDigest: current.content_digest });
      }
      let next: ReturnType<typeof checkedDocument>;
      let reversibleStashCopyId: string | undefined;
      const serverGeneratedCopyIds = new Set<string>();
      let warnings: ReturnType<typeof savedWarnings> = {};
      if (history) {
        const incompatible = () => conflict({ operationCode: "EXTRAS_HISTORY_INCOMPATIBLE" });
        const original = await db.query<MutationRow>(
          "SELECT r.request_digest,r.revision::text,r.content_digest FROM stt_document_revisions r " +
            "WHERE r.project_id=$1 AND r.actor_id=$2 AND r.client_mutation_id=$3 AND r.revision<=$4 " +
            "AND NOT EXISTS (SELECT 1 FROM stt_document_restores x WHERE x.project_id=r.project_id " +
            "AND x.new_revision>r.revision AND x.new_revision<=$4)",
          [projectId, actor, history.originalMutationId, expected],
        );
        const source = original.rows[0];
        const revision = source && int(source.revision);
        if (!source || !revision || source.request_digest !== operationDigest(revision - 1, sessionId)) {
          throw incompatible();
        }
        const before = await this.selectRevision(db, projectId, revision - 1);
        const after = await this.selectRevision(db, projectId, revision);
        if (after.digest !== source.content_digest) throw unavailable();
        const undo = history.direction === "undo";
        const from = undo ? after.document : before.document, to = undo ? before.document : after.document;
        if (command.kind === "trim_stash_clip" &&
            (stashClipTrimLocked(previousDocument, command.rowId) || !stashClipTrimRow(previousDocument, command))) {
          throw incompatible();
        }
        const reversed = command.kind === "trim_stash_clip" ? undoResearchFollowUp(from, to, previousDocument)
          : applyExtrasHistory(from, to, previousDocument);
        if (!reversed) throw incompatible();
        try {
          next = checkedDocument(reversed, projectId, current.document_id);
        } catch (error) {
          if (error instanceof ProjectDocumentInputError) throw incompatible();
          throw error;
        }
      } else {
        if (command.kind === "trim_stash_clip" && current.content_digest !== command.expectedDigest) {
          throw conflict({ operationCode: "ROW_REVISION_STALE" });
        }
        const isDuplicate = command.kind === "duplicate_stash_rows" || command.kind === "duplicate_within_stash";
        const result = applyExtrasStorageOperation(previousDocument, command, isDuplicate ? () => {
          const id = randomUUID();
          serverGeneratedCopyIds.add(id);
          return id;
        } : randomUUID);
        if (!result.ok) {
          const operationCode = result.diagnostics[0]?.code ?? "EXTRAS_OPERATION_INVALID";
          const stale = operationCode === "ROW_REVISION_STALE";
          throw new ProjectDocumentError(stale ? "version_conflict" : "invalid_request", stale ? 409 : 400,
            { operationCode });
        }
        if (command.kind === "trim_stash_clip" && verifiedTrimDigest !== current.content_digest) throw unavailable();
        next = checkedDocument(result.document, projectId, current.document_id);
        reversibleStashCopyId = result.reversibleStashCopyId;
        warnings = savedWarnings(command.kind === "duplicate_stash_rows" || command.kind === "duplicate_within_stash" ? result.diagnostics : []);
      }
      if (next.documentJson === current.document_json) {
        throw new ProjectDocumentError("invalid_request", 400, { operationCode: "ROW_EDIT_NO_CHANGE" });
      }
      const previousActiveIds = new Set(previousDocument.activeDraft.blocks.map((row) => row.id));
      const noteIdsInStash = new Set((previousDocument.stash ?? []).flatMap((bundle) => bundle.rows)
        .filter((row) => row.type === "narration" &&
          previousDocument.stashOutline?.some((entry) => entry.rowId === row.id && entry.kind === "note"))
        .map((row) => row.id));
      const stashNoteReturnsV1 = !history && command.kind === "place_stash_rows"
        ? [...new Set(next.document.activeDraft.blocks.flatMap((row) => {
          if (row.type !== "narration" || previousActiveIds.has(row.id) || row.stashOrigin?.kind !== "note" ||
              row.stashOrigin.returnEligible !== true) return [];
          const sourceNoteRowId = row.stashOrigin.sourceNoteRowId;
          return typeof sourceNoteRowId === "string" && noteIdsInStash.has(sourceNoteRowId)
            ? [sourceNoteRowId] : [];
        }))].sort()
        : [];
      return { ...await this.appendDocumentHead(db, projectId, current, previousDocument,
        expected, actor, mutationId, requestDigest, next, undefined, false, false,
        { live, ...(reversibleStashCopyId ? { reversibleStashCopyId } : {}),
          ...(stashNoteReturnsV1.length ? { stashNoteReturnsV1 } : {}) },
        false, undefined, serverGeneratedCopyIds), ...warnings };
    }, sessionId);
  }

  async patchProject(
    projectIdInput: string, principal: PrincipalRef, input: PatchProjectInput,
  ): Promise<{ project: ProjectView; clientMutationId: string; duplicateDelivery: boolean }> {
    // The VERA catalog owns the project's name and Authoring may not write it. Changing only
    // this copy would leave Research and the home page with the old name.
    if (this.auth.sharedCatalog) throw new ProjectAuthError("action_not_allowed", 403);
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expected = requireRevision(input.expectedProjectVersion);
    if (!expected) throw new ProjectDocumentInputError("Project version must be positive.");
    const title = requireTitle(input.title);
    const sessionId = input.writeSessionId === undefined ? undefined : requireUuid(input.writeSessionId);
    const requestDigest = fingerprint({ expectedProjectVersion: expected, title });
    return await this.authorized(projectId, principal, "manage_settings", async (db, actor) => {
      const row = await this.selectProject(db, projectId, true);
      const prior = await db.query<TitleMutationRow>(
        "SELECT request_digest,project_version::text,title FROM stt_project_title_mutations " +
          "WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
        [projectId, actor, mutationId],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_digest !== requestDigest) throw reused();
        return { project: { projectId, title: prior.rows[0].title,
          projectVersion: int(prior.rows[0].project_version), linkedResearchProjectIds: [] },
        clientMutationId: mutationId, duplicateDelivery: true };
      }
      const currentProjectVersion = int(row.project_version);
      if (currentProjectVersion !== expected) {
        const change = (await db.query<{ actor_id: string; created_at: Date | string }>(
          "SELECT actor_id,created_at FROM stt_project_title_mutations WHERE project_id=$1 " +
          "AND project_version>$2 AND project_version<=$3 ORDER BY project_version DESC LIMIT 1",
          [projectId, expected, currentProjectVersion],
        )).rows[0];
        throw conflict({ currentProjectVersion, ...(change && { currentValue: row.title,
          ...await this.changeAttribution(db, projectId, change) }) });
      }
      if (expected >= Number.MAX_SAFE_INTEGER) throw new ProjectDocumentInputError("Project version exhausted.");
      const changed = await db.query<{ project_version: string }>(
        "UPDATE stt_projects SET title=$3,project_version=$4,updated_at=now() " +
          "WHERE id=$1 AND project_version=$2 RETURNING project_version::text",
        [projectId, expected, title, expected + 1],
      );
      if (!changed.rows[0]) throw conflict({ currentProjectVersion: expected });
      await db.query(
        "INSERT INTO stt_project_title_mutations(project_id,project_version,expected_project_version," +
          "actor_id,client_mutation_id,request_digest,title) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [projectId, expected + 1, expected, actor, mutationId, requestDigest, title],
      );
      return { project: { ...viewProject(row), title, projectVersion: expected + 1 },
        clientMutationId: mutationId, duplicateDelivery: false };
    }, sessionId);
  }

  private async lockedSettingsHead(db: SqlClient, projectId: string): Promise<SettingsRow | undefined> {
    await this.selectProject(db, projectId);
    const head = await db.query<SettingsRow>(
      "SELECT settings_id,settings_revision::text,settings_json,content_digest " +
        "FROM stt_project_settings WHERE project_id=$1 FOR UPDATE",
      [projectId],
    );
    return head.rows[0];
  }

  private async settingsReceipt(db: SqlClient, projectId: string, actor: string, mutationId: string) {
    const prior = await db.query<SettingsRow & { request_digest: string }>(
      "SELECT settings_id,settings_revision::text,settings_json,content_digest,request_digest " +
        "FROM stt_settings_revisions WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
      [projectId, actor, mutationId],
    );
    return prior.rows[0];
  }

  private async settingsAtRevision(db: SqlClient, projectId: string, head: SettingsRow | undefined, revision: number) {
    if (revision === 0) return null;
    if (!head) throw unavailable();
    if (revision === int(head.settings_revision)) return verifiedSettingsRow(projectId, head);
    const { rows: [row] } = await db.query<SettingsRow>(
      "SELECT settings_id,settings_revision::text,settings_json,content_digest " +
        "FROM stt_settings_revisions WHERE project_id=$1 AND settings_revision=$2", [projectId, revision]);
    if (!row || row.settings_id !== head.settings_id) throw unavailable();
    return verifiedSettingsRow(projectId, row);
  }

  private async settingAttribution(db: SqlClient, projectId: string, key: ProjectSettingKey,
    head: ProjectSettings | null, base: number, headRevision: number) {
    type Revision = SettingsRow & { actor_id: string; created_at: Date | string };
    let change: Revision | undefined;
    // Walk back to the start of the current value. Later revisions can save other keys.
    history: for (let revision = headRevision; revision > base;) {
      const { rows } = await db.query<Revision>(
        "SELECT settings_id,settings_revision::text,settings_json,content_digest,actor_id,created_at " +
        "FROM stt_settings_revisions WHERE project_id=$1 AND settings_revision BETWEEN $2 AND $3 " +
        "ORDER BY stt_settings_revisions.settings_revision DESC LIMIT 32", [projectId, base + 1, revision]);
      if (!rows.length) throw unavailable();
      for (const row of rows) {
        if (int(row.settings_revision) !== revision) throw unavailable();
        if (!sameSettingValue(verifiedSettingsRow(projectId, row), head, key)) break history;
        change = row;
        revision--;
      }
    }
    if (!change) throw unavailable();
    return await this.changeAttribution(db, projectId, change);
  }

  private async changeAttribution(db: SqlClient, projectId: string, change: { actor_id: string; created_at: Date | string }) {
    const names = await this.auth.historyAuthorNamesInTransaction(db, projectId, [change.actor_id]);
    return { currentChangedBy: names.get(change.actor_id) ?? null, currentChangedAt: asIso(change.created_at) };
  }

  private async appendSettings(
    db: SqlClient, projectId: string, current: SettingsRow | undefined, revision: number,
    expected: number, actor: string, mutationId: string, requestDigest: string,
    settings: ReturnType<typeof checkedSettings>,
  ): Promise<void> {
    if (!current) {
      try {
        // Insert head first so a missing-row race is distinguished from a
        // revision/receipt collision; both rows still commit atomically.
        await db.query(
          "INSERT INTO stt_project_settings(project_id,settings_id,settings_revision," +
            "settings_json,content_digest,updated_by) VALUES($1,$2,$3,$4,$5,$6)",
          [projectId, settings.settings.id, revision, settings.settingsJson, settings.digest, actor],
        );
      } catch (error) {
        if (pgCode(error) === "23505" && error && typeof error === "object" &&
            "constraint" in error && error.constraint === "stt_project_settings_pkey") {
          throw new FirstSettingsInsertRace();
        }
        throw error;
      }
    } else {
      const headRevision = int(current.settings_revision);
      const changed = await db.query<{ settings_revision: string }>(
        "UPDATE stt_project_settings SET settings_revision=$3,settings_json=$4," +
          "content_digest=$5,updated_by=$6,updated_at=now() WHERE project_id=$1 AND settings_revision=$2 " +
          "RETURNING settings_revision::text",
        [projectId, headRevision, revision, settings.settingsJson, settings.digest, actor],
      );
      if (!changed.rows[0]) throw conflict({ currentSettingsRevision: headRevision });
    }
    await db.query(
      "INSERT INTO stt_settings_revisions(project_id,settings_revision,settings_id,expected_revision," +
        "actor_id,client_mutation_id,request_digest,content_digest,settings_json) " +
        "VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [projectId, revision, settings.settings.id, expected, actor, mutationId,
        requestDigest, settings.digest, settings.settingsJson],
    );
  }

  async putSettings(
    projectIdInput: string, principal: PrincipalRef, input: PutSettingsInput,
  ): Promise<MutationReceipt> {
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expected = requireRevision(input.expectedSettingsRevision);
    const settings = checkedSettings(input.settings, projectId);
    const requestDigest = fingerprint({ expectedSettingsRevision: expected, settings: settings.settings });
    return await retryFirstSettingsInsert(() => this.authorized(projectId, principal, "manage_settings", async (db, actor) => {
      const current = await this.lockedSettingsHead(db, projectId);
      const prior = await this.settingsReceipt(db, projectId, actor, mutationId);
      if (prior) {
        if (prior.request_digest !== requestDigest) throw reused();
        verifiedSettingsRow(projectId, prior);
        return { projectId, clientMutationId: mutationId, revision: int(prior.settings_revision),
          digest: prior.content_digest, duplicateDelivery: true };
      }
      const currentRevision = current ? int(current.settings_revision) : 0;
      if (current) {
        verifiedSettingsRow(projectId, current);
        if (requireUuid(settings.settings.id) !== requireUuid(current.settings_id)) {
          throw new ProjectDocumentInputError("Settings ID cannot change.");
        }
      }
      if (currentRevision !== expected) {
        throw conflict({ currentSettingsRevision: currentRevision,
          ...(current ? { currentDigest: current.content_digest } : {}) });
      }
      const previous = current ? verifiedSettingsRow(projectId, current) : null;
      assertTransitionDefaultsRetained(previous, settings.settings);
      await this.assertMeasuredPace(db, projectId, settings.settings, previous);
      await assertRenderPresetChanges(db, projectId, this.readRenderPresetInventory, settings.settings, previous);
      await this.assertQuoteDefault(projectId, actor, settings.settings);
      await this.assertCountdown(projectId, actor, settings.settings, previous);
      if (expected >= Number.MAX_SAFE_INTEGER) throw new ProjectDocumentInputError("Settings revision exhausted.");
      const revision = expected + 1;
      await this.appendSettings(db, projectId, current, revision, expected, actor, mutationId, requestDigest, settings);
      return { projectId, clientMutationId: mutationId, revision,
        digest: settings.digest, duplicateDelivery: false };
    }));
  }

  async patchSetting(
    projectIdInput: string, principal: PrincipalRef, input: PatchSettingInput,
    options?: { retainPresenterFraming: true },
  ): Promise<PatchSettingReceipt> {
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const base = requireRevision(input.baseSettingsRevision);
    const key = requireSettingKey(input.setting);
    requireJsonValue(input.value);
    const value = structuredClone(input.value);
    const retainPresenterFraming = options?.retainPresenterFraming && key === "presenterImage" && value !== null;
    const requestDigest = fingerprint({ baseSettingsRevision: base, setting: key, value,
      ...(retainPresenterFraming && { retainPresenterFraming }) });
    return await retryFirstSettingsInsert(() => this.authorized(projectId, principal, "manage_settings", async (db, actor) => {
      const current = await this.lockedSettingsHead(db, projectId);
      const prior = await this.settingsReceipt(db, projectId, actor, mutationId);
      if (prior) {
        if (prior.request_digest !== requestDigest) throw reused();
        const doc = verifiedSettingsRow(projectId, prior);
        return { projectId, clientMutationId: mutationId, settingsRevision: int(prior.settings_revision),
          digest: prior.content_digest, setting: key, value: settingValue(doc, key), duplicateDelivery: true };
      }
      const headRevision = current ? int(current.settings_revision) : 0;
      if (base > headRevision) throw new ProjectDocumentInputError("Base settings revision exceeds head.");
      const headDoc = current ? verifiedSettingsRow(projectId, current) : null;
      const baseDoc = base === headRevision ? headDoc : await this.settingsAtRevision(db, projectId, current, base);
      if (!sameSettingValue(baseDoc, headDoc, key)) {
        const attribution = await this.settingAttribution(db, projectId, key, headDoc, base, headRevision);
        throw new SettingConflictError(key, settingValue(headDoc, key), headRevision, attribution);
      }
      if (headRevision >= Number.MAX_SAFE_INTEGER) throw new ProjectDocumentInputError("Settings revision exhausted.");
      const revision = headRevision + 1;
      // Rebind the crops from the same locked settings head used for conflict detection.
      const previousFraming = retainPresenterFraming && headDoc?.schemaVersion === "authoring-project-settings/v2"
        ? headDoc.framingProfile : undefined;
      let nextValue = value;
      if (previousFraming) {
        const group = requireObject(value);
        const still = requireObject(group.presenterStill);
        nextValue = { ...group, framingProfile: { ...previousFraming, stillContentHash: still.contentHash } };
      }
      const next = mergedSettings(headDoc, projectId, current?.settings_id ?? randomUUID(), revision, key, nextValue);
      assertTransitionDefaultsRetained(headDoc, next.settings);
      await this.assertMeasuredPace(db, projectId, next.settings, headDoc);
      if (key === "renderPresets") {
        await assertRenderPresetChanges(db, projectId, this.readRenderPresetInventory, next.settings, headDoc);
      }
      await this.assertCountdown(projectId, actor, next.settings, headDoc);
      if (key === "quoteTemplateProjectRevisionId") await this.assertQuoteDefault(projectId, actor, next.settings);
      await this.appendSettings(db, projectId, current, revision, base, actor, mutationId, requestDigest, next);
      return { projectId, clientMutationId: mutationId, settingsRevision: revision,
        digest: next.digest, setting: key, value: settingValue(next.settings, key), duplicateDelivery: false };
    }));
  }
}
