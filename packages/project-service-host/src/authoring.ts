import { HISTORY_FIRST_NAMES } from "./history-author-labels.js";
import { PRESENTER_IMAGE_HEADERS, presenterImageRoute } from "./presenter-image-authoring.js";
import { COUNTDOWN_FRAME_HEADERS, isCountdownBrowserRoute } from "./countdown-authoring.js";
import { isPresenterImportRoute } from "./presenter-import.js";
import { isPresenterMediaRoute } from "./presenter-media.js";
import { readEv24AutomaticText } from "@vera/contracts/ev24-lower-third";
import { EV24_MINIMUM_FRAMES, EV24_SETTING_HASH } from "@vera/contracts/ev24-identity";
import { EV24_TABLE_DEFAULTS, EV24_TABLE_LIMITS, EV24_TABLE_SETTING_HASH } from "@vera/contracts/ev24-table";
import scriptDocumentSchema from "../../../contracts/script-document-v2.schema.json" with { type: "json" };
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { availableMusicFrames } from "@vera/contracts/row-audio-music";
import { rowAudioLevelGainDbV2 } from "@vera/contracts/row-audio-cue";
import {
  applyRowEditV2, captureResearchStashItemV2, captureResearchQuoteBoxV2, consumeResearchStashItemV2, consumePlacedResearchStashAudioV2, researchQuoteBoxForStashV2, applyVisualSequenceEditV2, createRowEditSessionV2, createSortingTrialV2,
  findPrimaryResearchOwnerV2, findYouTubePresentationOwnerV2, isPresenterChoicesCommandV2, validYouTubePresentationCommandV2, type TrustedYouTubePresentationV2, LEGACY_VISUAL_HOLD_MS, placeResearchQuoteV2, projectPrimarySequenceV2, projectVisualAudioMatchesV2, spokenTokensV2, validateScriptDocumentV2,
  type ResearchQuoteBoxCaptureV2, type ResearchStashLocationV2, type ResearchQuotePlacementV2, type RowEditCommandV2, type PlaceRowAudioV2, type RowEditResultV2, type VisualSequenceEditCommandV2,
} from "@vera/contracts/authoring-v2";
import { validTableHighlightCommandV2, validTransitionCommand, validTransitionMenuCommand } from "@vera/contracts/authoring-v2-rows";
import { CROSS_DISSOLVE_MENU_ID, projectTransitionMenuV2, projectTransitionsV2, rowTransitionDefaultV2, transitionPrefillV2, transitionMenuRequestAvailabilityV2, type TransitionBuildTargetV2 } from "@vera/contracts/transition-menu-v2";
import { presenterPairedTakeIds } from "@vera/contracts/presenter-edit";
import type { AuthoringProjectSettingsV1, AuthoringProjectSettingsV2, PresenterAnalysisV1, PresenterRecordingsV1, ResearchQuotePictureV2, RowAudioSourceV2, ScriptDocumentV2, VisualOnlyBlockV2, YouTubePresentationV2 } from "@vera/contracts/v2";
import { selectNewQuoteTemplatePin, type SelectableQuoteTemplate, type QuoteTemplatePin } from "@vera/contracts/quote-template-profile";
import { editMusicCueSettingsV2, projectMusicCueSettingsV2, projectVerifiedRowAudioGeometryV2, verifiedRowAudioCandidateProblemV2, resolveAuthoringTransitionSettingsV2, validateTransitionMenuCandidateV2, resolveSavedRowAudioSourceFramesV2, type MusicCueSettingsCommandV2 } from "@vera/contracts/compiler-core-v2";
import { transcriptResearchClipV2 } from "@vera/contracts/research-plain-clip";
import { editCitationText } from "@vera/contracts/research-quote-citations";
import { fullPrompterLines, prepareSavedPrompter } from "./prompter-authoring.js";
import { isPrompterExportSettings } from "@vera/contracts/prompter-export";
import { compareLastPrompterExportV2 } from "@vera/contracts/prompter-staleness";
import { pickupSettings, prepareSavedPickups } from "./pickup-authoring.js";
import {
  boundedResearchMemberName, publicResearchQuote, readResearchImportProvenance, ResearchReadError, validResearchLabel, type createResearchClient, type ResearchQuoteRecord,
} from "@vera/contracts/research-clip-client";
import {
  insertResearchClipBrowserV2, type ResearchClipBrowserInsertV2,
} from "@vera/contracts/research-clip-browser-insert";
import {
  insertResearchStillBrowserV2, type ResearchStillBrowserInsertV2,
} from "@vera/contracts/research-still-browser-insert";
import { ProjectAuthError } from "@vera/project-authorization";
import { ProjectDocumentError, type DocumentView, type FootageReplacementSave, type FootageReplacementRequest, type YouTubePresentationSave, type ProjectDocumentService,
  type PresenterStatusView, type PrompterExportReceipt, type PrompterExportStore, type PrompterSnapshot } from "@vera/project-documents";
import { createLocalFileAuthoring, isLocalFileRoute } from "./local-file-authoring.js";
import { handleResearchClipPriorUse } from "./research-clip-prior-use.js";
import { handleResearchFootageOverlap } from "./research-footage-overlap.js";
import { handleLibraryBadgeCounts } from "./library-badge-counts.js";
import { readAuthorizedAudioSelection, resolveResearchAudioSource, resolveResearchMusicSource, type PreparedResearchMusic } from "./research-music-authoring.js";
import { handleResearchLibraryMedia, handleResearchMedia, readYouTubePresentationTiming, readAuthorizedClipAudioPin, readResearchClipPicture, resolveResearchClipAudioSource, runResearchMediaWorker, type ResearchMediaConfig } from "./research-media-authoring.js";
import { authorizedResearchClip, prepareResearchReplacement } from "./research-clip-replacement.js";
import { handleResearchRange, isResearchRangeRoute } from "./research-range-authoring.js";
import { clipAudioReceiptCodec } from "./research-clip-audio-receipt.js";
import { isProjectEntry, serveNextAsset } from "./next-assets.js";
import { createScriptPreviewHttp, PREVIEW_ROUTE, type ScriptPreviewPort } from "./script-preview-http.js";
import { handlePreview, isPreviewRoute, type ScriptSpeech } from "./preview-authoring.js";
import { PROBLEM_REPORT_BROWSER_PATH } from "./problem-reports.js";

export const DEFAULT_AUTHORING_PORT = "38429";

/** Server-side placement entry for an already authorized, prepared source.
 * Library integration supplies the trusted pin separately; never take it from command JSON.
 */
export function placePreparedRowAudioV2(document: ScriptDocumentV2, expectedRevision: number,
  command: PlaceRowAudioV2, preparedSource: RowAudioSourceV2): RowEditResultV2 {
  return applyRowEditV2(document, expectedRevision, command, undefined, preparedSource);
}

let ev24AutomaticText: ReturnType<typeof readEv24AutomaticText> | undefined;

// Stable public paths consumed by both shells (including transitive imports).
// Do not retire these with the classic view. Generated schema/collaboration
// modules are handled by their existing dedicated routes.
const SHARED_AUTHORING_ASSETS = new Map<string, readonly [string, string]>([
  ["/clip-breaker.css", ["clip-breaker.css", "text/css; charset=utf-8"]],
  ["/clip-breaker.js", ["clip-breaker.js", "text/javascript; charset=utf-8"]],
  ["/clip-breaker-model.js", ["clip-breaker-model.js", "text/javascript; charset=utf-8"]],
  ["/clip-breaker-segments.js", ["clip-breaker-segments.js", "text/javascript; charset=utf-8"]],
  ["/clip-breaker-physics.js", ["clip-breaker-physics.js", "text/javascript; charset=utf-8"]],
  ["/clip-breaker-observer.js", ["clip-breaker-observer.js", "text/javascript; charset=utf-8"]],
  ["/member-controls.js", ["member-controls.js", "text/javascript; charset=utf-8"]],
  ["/range-proposal.js", ["range-proposal.js", "text/javascript; charset=utf-8"]],
  ["/sorting-rebase.js", ["sorting-rebase.js", "text/javascript; charset=utf-8"]],
  ["/live-authoring.js", ["live-authoring.js", "text/javascript; charset=utf-8"]],
  ["/comments-client.js", ["comments-client.js", "text/javascript; charset=utf-8"]],
  ["/stash-actions.js", ["stash-actions.js", "text/javascript; charset=utf-8"]],
  ["/research-panel.js", ["research-panel.js", "text/javascript; charset=utf-8"]],
  ["/contracts/browser/authoring-v2-json.js", ["../../contracts/browser/authoring-v2-json.js", "text/javascript; charset=utf-8"]],
  ["/research-still-panel.js", ["research-still-panel.js", "text/javascript; charset=utf-8"]],
  ["/footage-player.js", ["footage-player.js", "text/javascript; charset=utf-8"]],
  ["/footage-trim-timing.js", ["footage-trim-timing.js", "text/javascript; charset=utf-8"]],
  ["/research-search.js", ["research-search.js", "text/javascript; charset=utf-8"]],
  ["/lower-third.js", ["lower-third.js", "text/javascript; charset=utf-8"]],
  ["/table-paste.js", ["table-paste.js", "text/javascript; charset=utf-8"]],
  ["/visual-selection.js", ["visual-selection.js", "text/javascript; charset=utf-8"]],
  ["/visual-only-actions.js", ["visual-only-actions.js", "text/javascript; charset=utf-8"]],
  ["/row-model.js", ["row-model.js", "text/javascript; charset=utf-8"]],
  ["/comment-model.js", ["comment-model.js", "text/javascript; charset=utf-8"]],
  ["/history-comparison-model.js", ["history-comparison-model.js", "text/javascript; charset=utf-8"]],
  ["/spellcheck-menu.js", ["spellcheck-menu.js", "text/javascript; charset=utf-8"]],
  ["/spellcheck-controller.js", ["spellcheck-controller.js", "text/javascript; charset=utf-8"]],
  ["/spellcheck-input.js", ["spellcheck-input.js", "text/javascript; charset=utf-8"]],
  ["/spellcheck.css", ["spellcheck.css", "text/css; charset=utf-8"]],
  ["/spellcheck-core.js", ["spellcheck-core.js", "text/javascript; charset=utf-8"]],
  ["/spellcheck-preference.js", ["spellcheck-preference.js", "text/javascript; charset=utf-8"]],
  ["/spellcheck-worker.js", ["spellcheck-worker.js", "text/javascript; charset=utf-8"]],
  ["/spellcheck-vendor.js", ["spellcheck-vendor.js", "text/javascript; charset=utf-8"]],
  ["/spellcheck-dictionary-key.js", ["spellcheck-dictionary-key.js", "text/javascript; charset=utf-8"]],
  // Edit row on a Stash item (#2229) opens this editor in both shells.
  ["/stash-row-editor.js", ["stash-row-editor.js", "text/javascript; charset=utf-8"]],
  ["/stash-row-editor.css", ["stash-row-editor.css", "text/css; charset=utf-8"]],
  ["/view.js", ["view.js", "text/javascript; charset=utf-8"]],
  ["/rows-editor.css", ["rows-editor.css", "text/css; charset=utf-8"]],
  ["/narration-editor.js", ["narration-editor.js", "text/javascript; charset=utf-8"]],
  ["/narration-editor.css", ["narration-editor.css", "text/css; charset=utf-8"]],
  // The browser tab icon. Behind the shared front door, Research serves the same address.
  ["/vera-icon.svg", ["vera-icon.svg", "image/svg+xml"]],
  ["/vera-icon-32.png", ["vera-icon-32.png", "image/png"]],
]);

// Classic entry and view assets. Keep these until their supported callers
// have a verified replacement or an explicit retirement decision.
const LEGACY_AUTHORING_ASSETS = new Map<string, readonly [string, string]>([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/classic", ["index.html", "text/html; charset=utf-8"]],
  ["/authoring.css", ["authoring.css", "text/css; charset=utf-8"]],
  ["/account-panel.js", ["account-panel.js", "text/javascript; charset=utf-8"]],
  ["/typed-drafts.js", ["typed-drafts.js", "text/javascript; charset=utf-8"]],
  ["/collaboration-panel.js", ["collaboration-panel.js", "text/javascript; charset=utf-8"]],
  ["/collaboration-panel.css", ["collaboration-panel.css", "text/css; charset=utf-8"]],
  ["/history-panel.css", ["history-panel.css", "text/css; charset=utf-8"]],
  ["/history-panel.js", ["history-panel.js", "text/javascript; charset=utf-8"]],
  ["/history-compare.css", ["history-compare.css", "text/css; charset=utf-8"]],
  ["/history-compare.js", ["history-compare.js", "text/javascript; charset=utf-8"]],
  ["/history-restore.js", ["history-restore.js", "text/javascript; charset=utf-8"]],
  ["/comments-panel.css", ["comments-panel.css", "text/css; charset=utf-8"]],
  ["/comments-panel.js", ["comments-panel.js", "text/javascript; charset=utf-8"]],
  ["/comments-composer.js", ["comments-composer.js", "text/javascript; charset=utf-8"]],
  ["/comments-authoring.js", ["comments-authoring.js", "text/javascript; charset=utf-8"]],
  ["/account-panel.css", ["account-panel.css", "text/css; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/stash-panel.js", ["stash-panel.js", "text/javascript; charset=utf-8"]],
  ["/rows-editor.js", ["rows-editor.js", "text/javascript; charset=utf-8"]],
]);
/** Page files read from the checkout. They use no account, API or database, so
 * shared mode serves them without a maintenance lease. Anything not listed
 * here, or not a GET, takes one. */
export function isPublicAssetRequest(method: string | undefined, path: string): boolean {
  return method === "GET" && (SHARED_AUTHORING_ASSETS.has(path) || LEGACY_AUTHORING_ASSETS.has(path) || path === "/next" || path.startsWith("/next/") ||
    path === "/ev24-lower-third-schema.js" || path === "/ev24-table-schema.js" || path === "/collaboration-client.js");
}
// History exposes saved list/detail/comparison reads and checkpoint operations.
// The document API independently validates the exact query/body and membership.
export function isHistoryBrowserRoute(path: string, method: string): boolean {
  if (method === "GET" && /^\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/history(?:\/(?:compare|[0-9]+))?$/u.test(path)) return true;
  const match = /^\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/checkpoints(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\/approve)?)?$/u.exec(path);
  if (!match) return false;
  return method === "GET" ? !match[2] : method === "POST" && (!match[1] || !!match[2]);
}

// Dictionary operations are independent of script writes. Keep method and path
// matching shared across the browser gateway and the collaboration routing seam.
export function isDictionaryBrowserRoute(path: string, method: string): boolean {
  const match = /^\/projects\/[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\/dictionary(?:\/(words)(?:\/([^/]+))?)?$/u.exec(path);
  if (!match) return false;
  return (method === "GET" && match[1] === undefined) ||
    (method === "POST" && match[1] === "words" && match[2] === undefined) ||
    (method === "DELETE" && match[2] !== undefined);
}

const PROJECT = /^\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(\/document|\/settings|\/quote-template-options)?$/u;
export const isSettingsBrowserRead = (path: string, method: string): boolean =>
  method === "GET" && PROJECT.exec(path)?.[1] === "/settings";
const VISUAL_HOLD_DEFAULT = /^\/projects\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/visual-hold-default$/u;
// Read only: recordings are published by the local import, never by the page.
const PRESENTER_RECORDINGS = /^\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/presenter-recordings(?:\/(?:status|pace-samples|export-sequence)|\/(?:analyses|readings)\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?$/u;
const PRESENTER_TAKES = /^\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/presenter-recordings\/takes$/u;
export const isPresenterTakesRead = (path: string, method: string): boolean =>
  method === "GET" && PRESENTER_TAKES.test(path);
const EXTRAS = /^\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/document\/extras-operations$/u;
const RESEARCH = /^\/research\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/projects(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/clips(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?)?$/iu;
const LIBRARY_COUNTS = /^\/research\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/library-counts$/iu;
const RESEARCH_CLIP_PICTURE = /^\/research\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/projects\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/clips\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/picture$/iu;
const RESEARCH_STILLS = /^\/research\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/projects\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/stills(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/thumbnail)?$/iu;
const RESEARCH_QUOTES = /^\/research\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/projects\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/quotes(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/thumbnail)?$/iu;
const RESEARCH_MUSIC = /^\/research\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/projects\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/music$/iu;
const RESEARCH_AUDIO = /^\/research\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/projects\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/audio(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/iu;
const BUILD_DISPLAY = /^\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/builds\/latest-display$/u;
const MUSIC_WARNINGS = /^\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/music-warnings$/u;
const RESOLVE_INVENTORY = /^\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/resolve-inventory$/u;
const RESEARCH_QUOTE_PICTURE = /^\/research\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/quote-pictures\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/iu;
const PROMPTER_EXPORT = /^\/projects\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/prompter-export$/u;
const SORTING_TRIAL = /^\/projects\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/sorting-trial$/u;
const SAVED_DIGEST = /^sha256:[0-9a-f]{64}$/u;
const PROOF = /^[0-9a-f]{64}$/u;
const RESEARCH_INSERT = "/research-insert";
// #66 is allowed to change ranges and OC framing, not to create/move/delete
// pictures. Other visual operations belong to separate browser stories.
const AUTHORING_VISUAL_KINDS = new Set<VisualSequenceEditCommandV2["kind"]>([
  "set_visual_range", "swap_ranges", "set_on_camera_framing", "set_on_camera_framing_range", "set_research_still_credit",
]);

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exact(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function id(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function uuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
}

function revision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function quoteText(value: unknown): value is string {
  return typeof value === "string" && value.length <= 20_000 && !/[\0\p{Surrogate}]/u.test(value);
}

function quotePlacementRequest(value: unknown) {
  if (!record(value) || !exact(value, ["timelineProjectId", "document", "researchProjectId", "quoteId", "quoteVersion",
    "expectedDocumentRevision", "placement"]) || !uuid(value.timelineProjectId) || !uuid(value.researchProjectId) ||
      !uuid(value.quoteId) || !revision(value.quoteVersion) || value.quoteVersion < 1 ||
      !revision(value.expectedDocumentRevision) || !validateScriptDocumentV2(value.document).valid ||
      !record(value.placement)) return null;
  const document = value.document as ScriptDocumentV2;
  if (document.projectId?.toLowerCase() !== value.timelineProjectId.toLowerCase()) return null;
  const p = value.placement;
  const expectedDocumentRevision = value.expectedDocumentRevision;
  let request: ResearchQuotePlacementV2;
  if (p.kind === "gap") {
    const gap = p.destination;
    if (!exact(p, ["kind", "destination"]) || !record(gap) ||
        !exact(gap, ["sectionId", "afterRowId", "beforeRowId"]) ||
        ![gap.sectionId, gap.afterRowId, gap.beforeRowId].every((target) => target === null || uuid(target))) return null;
    request = { expectedDocumentRevision, destination: { kind: "gap",
      sectionId: gap.sectionId as string | null, afterRowId: gap.afterRowId as string | null,
      beforeRowId: gap.beforeRowId as string | null,
    } };
  } else {
    if (!uuid(p.rowId) || !revision(p.expectedRowVersion) || !revision(p.expectedSequenceVersion)) return null;
    const row = { expectedDocumentRevision, rowId: p.rowId,
      expectedRowVersion: p.expectedRowVersion, expectedSequenceVersion: p.expectedSequenceVersion };
    const keys = ["kind", "rowId", "expectedRowVersion", "expectedSequenceVersion"];
    if (p.kind === "insert" && exact(p, [...keys, "beforeTokenId"]) &&
        (p.beforeTokenId === null || uuid(p.beforeTokenId))) {
      request = { ...row, destination: { kind: "insert", beforeTokenId: p.beforeTokenId } };
    } else if (p.kind === "selected_words" && exact(p, [...keys, "startTokenId", "endTokenId"]) &&
        uuid(p.startTokenId) && uuid(p.endTokenId)) {
      request = { ...row, destination: { kind: "selected_words", startTokenId: p.startTokenId, endTokenId: p.endTokenId } };
    } else return null;
  }
  return { request, document, timelineProjectId: value.timelineProjectId.toLowerCase(),
    researchProjectId: value.researchProjectId.toLowerCase(), quoteId: value.quoteId.toLowerCase(),
    quoteVersion: value.quoteVersion };
}

function editQuoteBoxRequest(value: unknown) {
  if (!record(value) || !exact(value, ["document", "expectedDocumentRevision", "rowId", "expectedRowVersion",
    "overlayId", "expectedOverlayVersion", "edit"]) || !revision(value.expectedDocumentRevision) ||
      !uuid(value.rowId) || !uuid(value.overlayId) || !revision(value.expectedRowVersion) ||
      !revision(value.expectedOverlayVersion) || !record(value.edit) ||
      !validateScriptDocumentV2(value.document).valid) return null;
  const { edit } = value;
  let change: { displayText: string } | { citationText: string } | { delete: true } |
    { range: { startTokenId: string; endTokenId: string } };
  if (exact(edit, ["displayText"]) && quoteText(edit.displayText) && edit.displayText.trim()) {
    change = { displayText: edit.displayText };
  } else if (exact(edit, ["citationText"]) && quoteText(edit.citationText)) {
    change = { citationText: edit.citationText };
  } else if (exact(edit, ["delete"]) && edit.delete === true) {
    change = { delete: true };
  } else if (exact(edit, ["range"]) && record(edit.range) &&
      exact(edit.range, ["startTokenId", "endTokenId"]) &&
      uuid(edit.range.startTokenId) && uuid(edit.range.endTokenId)) {
    change = { range: { startTokenId: edit.range.startTokenId, endTokenId: edit.range.endTokenId } };
  } else return null;
  return { document: value.document as ScriptDocumentV2, expectedDocumentRevision: value.expectedDocumentRevision,
    rowId: value.rowId, expectedRowVersion: value.expectedRowVersion, overlayId: value.overlayId,
    expectedOverlayVersion: value.expectedOverlayVersion, edit: change };
}

/** Only Draft row moves belong to this browser trial. */
function sortingMove(value: unknown): value is Extract<RowEditCommandV2, { kind: "move_rows" }> {
  return record(value) && exact(value, ["kind", "rowIds", "destination"]) &&
    value.kind === "move_rows" && Array.isArray(value.rowIds) &&
    value.rowIds.length > 0 && value.rowIds.every(uuid) &&
    new Set(value.rowIds).size === value.rowIds.length &&
    record(value.destination) && exact(value.destination, ["sectionId", "afterRowId", "beforeRowId"]) &&
    Object.values(value.destination).every((item) => item === null || uuid(item));
}

type SortingOperation =
  | { kind: "command"; command: RowEditCommandV2 }
  | { kind: "visual"; command: VisualSequenceEditCommandV2; expectedSequenceVersion: number }
  | { kind: "undo" }
  | { kind: "batch"; operations: Array<Exclude<SortingOperation, { kind: "batch" | "undo" }>> };

function sortingOperation(value: unknown): SortingOperation | null {
  if (!record(value) || typeof value.kind !== "string") return null;
  if (value.kind === "undo") return exact(value, ["kind"]) ? { kind: "undo" } : null;
  if (value.kind === "command") {
    return exact(value, ["kind", "command"]) && record(value.command)
      ? { kind: "command", command: value.command as RowEditCommandV2 } : null;
  }
  if (value.kind === "visual") {
    if (!exact(value, ["kind", "command", "expectedSequenceVersion"]) ||
        !Number.isSafeInteger(value.expectedSequenceVersion) || (value.expectedSequenceVersion as number) < 0) return null;
    const command = visualCommand(value.command);
    return command ? { kind: "visual", command, expectedSequenceVersion: value.expectedSequenceVersion as number } : null;
  }
  if (value.kind === "batch") {
    if (!exact(value, ["kind", "operations"]) || !Array.isArray(value.operations) ||
        value.operations.length === 0 || value.operations.length > 1000) return null;
    const operations: Array<Exclude<SortingOperation, { kind: "batch" | "undo" }>> = [];
    for (const item of value.operations) {
      if (!record(item) || (item.kind !== "command" && item.kind !== "visual")) return null;
      const operation = sortingOperation(item);
      if (!operation || operation.kind === "batch" || operation.kind === "undo") return null;
      operations.push(operation);
    }
    return { kind: "batch", operations };
  }
  return null;
}

function researchReadNumber(params: URLSearchParams, thumbnail: boolean): number | null {
  if (!thumbnail && params.size === 0) return 0;
  const raw = params.get(thumbnail ? "version" : "offset");
  if (params.size !== 1 || raw === null || !/^\d+$/u.test(raw)) return null;
  const number = Number(raw);
  return Number.isSafeInteger(number) && (thumbnail ? number > 0 : number <= 100_000) ? number : null;
}

/** The exported script is confidential, including validation and denial responses. */
function prompterReply(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: {
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
  } });
}

function savedPrompterReply({ output, createdAt, lastPrompter }: PrompterExportReceipt): Response {
  return prompterReply({ ...output, createdAt, ...(lastPrompter && { lastPrompter: { ...lastPrompter, createdAt } }) }, 200);
}

/** Reject client-supplied Research records, frame bindings and arbitrary row commands. */
function researchInsertRequest(value: unknown): (ResearchClipBrowserInsertV2 & { timelineProjectId: string;
  document: ScriptDocumentV2 }) | null {
  if (!record(value) || !exact(value, ["timelineProjectId", "document", "researchProjectId", "clipId",
    "clipVersion", "expectedDocumentRevision", "placement"]) ||
    !uuid(value.timelineProjectId) || !uuid(value.researchProjectId) || !uuid(value.clipId) ||
    !Number.isSafeInteger(value.clipVersion) || (value.clipVersion as number) < 1 ||
    !Number.isSafeInteger(value.expectedDocumentRevision) || (value.expectedDocumentRevision as number) < 0 ||
    !validateScriptDocumentV2(value.document).valid ||
    (value.document as ScriptDocumentV2).projectId?.toLowerCase() !== value.timelineProjectId.toLowerCase() ||
    !record(value.placement)) return null;
  const placement = value.placement;
  if (placement.kind === "gap") {
    const destination = placement.destination;
    if (!exact(placement, ["kind", "destination"]) || !record(destination) ||
        !exact(destination, ["sectionId", "afterRowId", "beforeRowId"]) ||
        !["sectionId", "afterRowId", "beforeRowId"].every((key) =>
          destination[key] === null || uuid(destination[key]))) return null;
  } else if (placement.kind === "stash") {
    if (!exact(placement, ["kind", "sectionId", "noteRowId", "replace"]) ||
        !(placement.sectionId === null || uuid(placement.sectionId)) ||
        !(placement.noteRowId === null || uuid(placement.noteRowId)) ||
        typeof placement.replace !== "boolean") return null;
  } else if (placement.kind === "unattached" || placement.kind === "selected_words") {
    if (!exact(placement, placement.kind === "unattached"
      ? ["kind", "rowId", "expectedRowVersion", "expectedSequenceVersion"]
      : ["kind", "rowId", "expectedRowVersion", "expectedSequenceVersion", "startTokenId", "endTokenId"]) ||
      !uuid(placement.rowId) || !Number.isSafeInteger(placement.expectedRowVersion) ||
      (placement.expectedRowVersion as number) < 0 ||
      !Number.isSafeInteger(placement.expectedSequenceVersion) ||
      (placement.expectedSequenceVersion as number) < 0 ||
      (placement.kind === "selected_words" && (!uuid(placement.startTokenId) || !uuid(placement.endTokenId)))) return null;
  } else return null;
  return value as unknown as ResearchClipBrowserInsertV2 & {
    timelineProjectId: string; document: ScriptDocumentV2;
  };
}

function stillInsertRequest(value: unknown): (ResearchStillBrowserInsertV2 & {
  timelineProjectId: string; document: ScriptDocumentV2;
}) | null {
  if (!record(value) || !exact(value, ["timelineProjectId", "document", "researchProjectId", "itemId",
    "itemVersion", "expectedDocumentRevision", "placement"]) || !uuid(value.timelineProjectId) ||
    !uuid(value.researchProjectId) || !uuid(value.itemId) || !Number.isSafeInteger(value.itemVersion) ||
    (value.itemVersion as number) < 1 || !Number.isSafeInteger(value.expectedDocumentRevision) ||
    (value.expectedDocumentRevision as number) < 0 || !validateScriptDocumentV2(value.document).valid ||
    (value.document as ScriptDocumentV2).projectId?.toLowerCase() !== value.timelineProjectId.toLowerCase() ||
    !record(value.placement)) return null;
  const p = value.placement;
  const keys = ["kind", "rowId", "expectedRowVersion", "expectedSequenceVersion"];
  if (p.kind === "selected_words") {
    if (!exact(p, [...keys, "startTokenId", "endTokenId"]) || !uuid(p.startTokenId) || !uuid(p.endTokenId)) return null;
  } else if (p.kind !== "unattached" || !exact(p, keys)) return null;
  if (!uuid(p.rowId) ||
      !Number.isSafeInteger(p.expectedRowVersion) || (p.expectedRowVersion as number) < 0 ||
      !Number.isSafeInteger(p.expectedSequenceVersion) || (p.expectedSequenceVersion as number) < 0) return null;
  return value as unknown as NonNullable<ReturnType<typeof stillInsertRequest>>;
}

type ResearchAudioRole = NonNullable<NonNullable<ScriptDocumentV2["rowAudioSpans"]>[number]["role"]>;

function researchAudioRole(value: unknown): value is ResearchAudioRole {
  return typeof value === "string" && ["effects", "ambience", "dialogue", "music"].includes(value);
}

function researchAudioWords(value: unknown): value is Record<string, unknown> {
  return record(value) && exact(value, ["kind", "rowId", "expectedRowVersion",
    "expectedSequenceVersion", "startTokenId", "endTokenId"]) && value.kind === "selected_words";
}

function currentResearchAudioWords(document: ScriptDocumentV2, placement: Record<string, unknown>) {
  const row = document.activeDraft.blocks.find(item => item.id === placement.rowId);
  if (row?.type !== "narration" || row.state !== "active" || row.plainDirection ||
      row.version !== placement.expectedRowVersion || row.primaryVisualSequence?.version !== placement.expectedSequenceVersion) {
    throw new ResearchReadError(409, "The selected narration changed. Select the words again.");
  }
  const tokens = spokenTokensV2(row);
  const first = tokens.findIndex(token => token.id === placement.startTokenId);
  const last = tokens.findIndex(token => token.id === placement.endTokenId);
  if (first < 0 || last < first) throw new ResearchReadError(422, "Select ordered spoken words.");
  return { row, tokens, first, last };
}

async function researchAudioFrameRate(config: ResearchMediaConfig, projectId: string) {
  if (!config.preparedInputs || config.projectId !== projectId) {
    throw new ResearchReadError(503, "Verified audio or the project frame rate is unavailable.");
  }
  const dependencies: unknown = JSON.parse(await readFile(join(config.preparedInputs, "compiler-dependencies.json"), "utf8"));
  if (!record(dependencies) || !record(dependencies.document) || dependencies.document.projectId !== projectId ||
      !record(dependencies.timeline) || !record(dependencies.timeline.frameRate)) {
    throw new ResearchReadError(422, "Prepare the current project frame rate before placing audio.");
  }
  const rate = dependencies.timeline.frameRate;
  if (!revision(rate.numerator) || rate.numerator === 0 || !revision(rate.denominator) || rate.denominator === 0) {
    throw new ResearchReadError(422, "The project frame rate is unavailable.");
  }
  return { numerator: rate.numerator, denominator: rate.denominator };
}

/** Both Library and Stash use the same authorized source and role placement rules. */
function placeResolvedResearchAudioV2(document: ScriptDocumentV2, expectedRevision: number, cueId: string,
  role: ResearchAudioRole, destination: ReturnType<typeof currentResearchAudioWords>,
  prepared: PreparedResearchMusic, rate: Awaited<ReturnType<typeof researchAudioFrameRate>>,
  acknowledged: boolean): RowEditResultV2 {
  const { row, tokens, first, last } = destination;
  const sourceOutFrame = availableMusicFrames(prepared.durationSamples, 48000, rate);
  const anchor = (index: number, affinity: "before" | "after") => ({
    kind: "word" as const, anchor: { blockId: row.id, tokenId: tokens[index]!.id,
      quotedWord: tokens[index]!.value, anchorVersion: row.version, affinity },
  });
  const base = { kind: "place_row_audio" as const, cueId,
    expectedRevision, point: anchor(first, "before"), sourceInFrame: 0 };
  const whole = first === 0 && last === tokens.length - 1;
  const edge = (side: "start" | "end") => ({ kind: "row_edge" as const, blockId: row.id, edge: side });
  // Speech over narration is the writer's call: save the overlap, never an acknowledgment nobody gave (#1194).
  if (role === "dialogue" && !acknowledged) {
    return applyRowEditV2(document, expectedRevision, {
      ...base, kind: "place_direct_clip_audio", endPoint: anchor(last, "after"), overlap: { kind: "allow_overlap" },
    }, undefined, prepared.source, undefined, sourceOutFrame);
  }
  return role === "music"
    ? applyRowEditV2(document, expectedRevision, {
      kind: "create_row_audio_span", cueId, rowId: row.id, expectedRowVersion: row.version,
      source: prepared.source, ...(whole ? {} : {
        from: first === 0 ? edge("start") : anchor(first, "before"),
        through: last === tokens.length - 1 ? edge("end") : anchor(last, "after") }),
    }, undefined, undefined, [prepared.source])
    : placePreparedRowAudioV2(document, expectedRevision, role === "effects"
      ? { ...base, role, sourceOutFrame }
      : role === "ambience"
        ? { ...base, role, endPoint: anchor(last, "after") }
        : { ...base, role, endPoint: anchor(last, "after"), sourceOutFrame,
          acknowledgeNarrationOverlap: true }, prepared.source);
}

function researchStashRequest(value: unknown) {
  if (!record(value) || !uuid(value.timelineProjectId) || !revision(value.expectedDocumentRevision) ||
      !validateScriptDocumentV2(value.document).valid ||
      (value.document as ScriptDocumentV2).projectId?.toLowerCase() !== value.timelineProjectId.toLowerCase()) return null;
  const common = { timelineProjectId: value.timelineProjectId.toLowerCase(), document: value.document as ScriptDocumentV2,
    expectedDocumentRevision: value.expectedDocumentRevision };
  const keys = ["action", "timelineProjectId", "document", "expectedDocumentRevision",
    ...("preparedReceipt" in value ? ["preparedReceipt"] : [])];
  const preparedReceipt = value.preparedReceipt;
  if (value.action === "place") {
    if (!uuid(value.itemId)) return null;
    const item = common.document.stashResearchItems?.find(({ id }) => id === value.itemId);
    if (!item) return null;
    if (item.kind === "audio") {
      const clip = !!item.source.researchClipAudio;
      if (!exact(value, [...keys, "itemId", "placement", "cueId", "acknowledgeNarrationOverlap",
        ...(clip ? ["authorizationConfirmed"] : [])]) || !uuid(value.cueId) ||
        !researchAudioWords(value.placement) || typeof value.acknowledgeNarrationOverlap !== "boolean" ||
        clip && value.authorizationConfirmed !== true) return null;
      return { ...common, preparedReceipt, action: "place_audio" as const, item, placement: value.placement, cueId: value.cueId,
        acknowledged: value.acknowledgeNarrationOverlap };
    }
    if (!exact(value, [...keys, "itemId", "placement"])) return null;
    if (item.kind === "quote") {
      const parsed = quotePlacementRequest({ ...common, researchProjectId: item.quote.researchProjectId,
        quoteId: item.quote.researchQuoteId, quoteVersion: item.quote.researchQuoteVersion, placement: value.placement });
      return parsed ? { ...common, action: "place" as const, item, target: { kind: "quote" as const, request: parsed.request } } : null;
    }
    const parsed = stillInsertRequest({ ...common, researchProjectId: item.still.researchProjectId,
      itemId: item.still.itemId, itemVersion: item.still.itemVersion, placement: value.placement });
    return parsed ? { ...common, action: "place" as const, item, target: { kind: "still" as const,
      placement: parsed.placement, expectedDocumentRevision: common.expectedDocumentRevision } } : null;
  }
  if (!record(value.location) || !exact(value.location, ["sectionId", "noteRowId", "afterItemId"]) ||
      ![value.location.sectionId, value.location.noteRowId, value.location.afterItemId].every((v) => v === null || uuid(v))) return null;
  const { sectionId, noteRowId, afterItemId } = value.location as ResearchStashLocationV2 & { afterItemId: string | null };
  const location = { sectionId, noteRowId };
  if (value.action === "capture_audio") {
    if (!exact(value, [...keys, "location", "researchProjectId", "itemId", "itemVersion", "sourceVersion", "role"]) ||
        !uuid(value.researchProjectId) || !uuid(value.itemId) || !revision(value.itemVersion) || value.itemVersion === 0 ||
        !revision(value.sourceVersion) || value.sourceVersion === 0 || !researchAudioRole(value.role)) return null;
    return { ...common, preparedReceipt, action: "capture_audio" as const, location, afterItemId,
      researchProjectId: value.researchProjectId.toLowerCase(), itemId: value.itemId.toLowerCase(),
      itemVersion: value.itemVersion, sourceVersion: value.sourceVersion, role: value.role };
  }
  if (value.action === "capture_clip_audio") {
    if (!exact(value, [...keys, "location", "researchProjectId", "clipId", "clipVersion", "authorizationConfirmed"]) ||
        !uuid(value.researchProjectId) || !uuid(value.clipId) || !revision(value.clipVersion) ||
        value.clipVersion === 0 || value.authorizationConfirmed !== true) return null;
    return { ...common, preparedReceipt, action: "capture_clip_audio" as const, location, afterItemId,
      researchProjectId: value.researchProjectId.toLowerCase(), clipId: value.clipId.toLowerCase(), clipVersion: value.clipVersion };
  }
  if (value.action === "capture_quote_box") {
    if (!exact(value, [...keys, "location", "rowId", "expectedRowVersion", "overlayId", "expectedOverlayVersion"]) ||
        !uuid(value.rowId) || !uuid(value.overlayId) || !revision(value.expectedRowVersion) || !revision(value.expectedOverlayVersion)) return null;
    const boxRequest: ResearchQuoteBoxCaptureV2 = { expectedDocumentRevision: common.expectedDocumentRevision,
      rowId: value.rowId, overlayId: value.overlayId, expectedRowVersion: value.expectedRowVersion, expectedOverlayVersion: value.expectedOverlayVersion };
    return { ...common, action: "capture_quote_box" as const, location, afterItemId, boxRequest };
  }
  if ((value.action !== "capture_quote" && value.action !== "capture_still") ||
      !exact(value, [...keys, "location", "researchProjectId", "itemId", "itemVersion"]) ||
      !uuid(value.researchProjectId) || !uuid(value.itemId) || !revision(value.itemVersion) || value.itemVersion < 1) return null;
  return { ...common, action: value.action === "capture_quote" ? "capture_quote" as const : "capture_still" as const, location, afterItemId, researchProjectId: value.researchProjectId.toLowerCase(),
    itemId: value.itemId.toLowerCase(), itemVersion: value.itemVersion };
}

const VISUAL_KINDS = new Set([
  "add_visual_on_selection", "add_waiting_visual", "change_visual_type", "delete_visual",
  "set_visual_range", "swap_ranges", "set_on_camera_framing", "set_on_camera_framing_range", "set_research_still_credit", "move_visual_to_row", "attach_visual_to_words",
]);
const CARD_STASH_KINDS = new Set(["stash_visual", "stash_rows", "insert_stash_visual"]);
const REVISIONED_ROW_KINDS = new Set([
  "add_visual_to_wordless_row", "set_wall_of_text_copy", "move_wordless_visual", "reorder_visual_only", "set_visual_only_hold",
  "set_transition_menu", "add_row_transition", "edit_row_transition", "remove_row_transition", "move_music_cue_endpoint", "edit_saved_row_audio", "set_visual_only_audio_match",
  "edit_table_highlights", "edit_presenter_choices", "rename_visual_placement",
]);

/** Only the commands this browser editor can issue, with exact JSON shapes. */
function visualCommand(value: unknown): VisualSequenceEditCommandV2 | null {
  if (!record(value) || !VISUAL_KINDS.has(String(value.kind)) || !id(value.blockId)) return null;
  if (value.kind === "swap_ranges") {
    if (!exact(value, ["kind", "blockId", "firstSlotId", "secondSlotId"]) ||
        !id(value.firstSlotId) || !id(value.secondSlotId) || value.firstSlotId === value.secondSlotId) return null;
    return { kind: "swap_ranges", blockId: value.blockId, firstSlotId: value.firstSlotId, secondSlotId: value.secondSlotId };
  }
  if (value.kind !== "set_on_camera_framing_range" && !id(value.slotId)) return null;
  switch (value.kind) {
    case "move_visual_to_row": {
      const keys = ["kind", "blockId", "slotId", "destinationBlockId"];
      if (Object.hasOwn(value, "expectedDestinationRowVersion")) keys.push("expectedDestinationRowVersion");
      if (!exact(value, keys) || !uuid(value.blockId) || !uuid(value.slotId) ||
          !uuid(value.destinationBlockId) ||
          (Object.hasOwn(value, "expectedDestinationRowVersion") &&
            (!Number.isSafeInteger(value.expectedDestinationRowVersion) ||
              (value.expectedDestinationRowVersion as number) < 0))) return null;
      break;
    }
    case "attach_visual_to_words":
      if (!exact(value, ["kind", "blockId", "slotId", "startTokenId", "endTokenId"]) ||
          !uuid(value.blockId) || !uuid(value.slotId) ||
          !uuid(value.startTokenId) || !uuid(value.endTokenId)) return null;
      break;
    case "add_visual_on_selection":
      if (!exact(value, ["kind", "blockId", "slotId", "payloadId", "startTokenId", "endTokenId", "visualType"]) ||
          !id(value.payloadId) || !id(value.startTokenId) || !id(value.endTokenId) ||
          !["onscreen_placeholder", "need_to_find", "visual_undefined", "web_capture", "on_camera"].includes(String(value.visualType))) return null;
      break;
    case "add_waiting_visual":
      if (!exact(value, ["kind", "blockId", "slotId", "payloadId", "visualType"]) ||
          !uuid(value.blockId) || !uuid(value.slotId) || !uuid(value.payloadId) ||
          !["onscreen_placeholder", "need_to_find", "web_capture"].includes(String(value.visualType))) return null;
      break;
    case "set_visual_range":
      if (!exact(value, ["kind", "blockId", "slotId", "startTokenId", "endTokenId"]) ||
          !id(value.startTokenId) || !id(value.endTokenId)) return null;
      break;
    case "set_research_still_credit":
      if (!exact(value, ["kind", "blockId", "slotId", "payloadId", "show"]) ||
          !uuid(value.blockId) || !uuid(value.slotId) || !uuid(value.payloadId) ||
          typeof value.show !== "boolean") return null;
      break;
    case "set_on_camera_framing":
      if (!exact(value, ["kind", "blockId", "slotId", "framing"]) ||
          (value.framing !== "wide" && value.framing !== "tight")) return null;
      break;
    case "set_on_camera_framing_range": {
      // A run of words names no card. `framingBy` is only ever "vera"; a choice made by hand leaves it out.
      const keys = ["kind", "blockId", "startTokenId", "endTokenId", "framing"];
      if (Object.hasOwn(value, "framingBy")) keys.push("framingBy");
      if (!exact(value, keys) || !id(value.startTokenId) || !id(value.endTokenId) ||
          (value.framing !== "wide" && value.framing !== "tight") ||
          (Object.hasOwn(value, "framingBy") && value.framingBy !== "vera")) return null;
      break;
    }
    case "delete_visual":
      if (!exact(value, ["kind", "blockId", "slotId"])) return null;
      break;
    case "change_visual_type": {
      if (!exact(value, ["kind", "blockId", "slotId", "to"]) || !record(value.to)) return null;
      const to = value.to;
      if (to.type === "visual_undefined") {
        if (!exact(to, ["type"])) return null;
      } else if (to.type === "onscreen_placeholder" || to.type === "need_to_find") {
        const optional = to.type === "onscreen_placeholder" ? "text" : "description";
        if (!exact(to, Object.hasOwn(to, optional) ? ["type", optional] : ["type"]) ||
            (Object.hasOwn(to, optional) && (typeof to[optional] !== "string" || to[optional].length > 4096))) return null;
      } else if (to.type === "still_image" || to.type === "web_capture" || to.type === "on_camera") {
        // A Still Image with no picture chosen yet (#1131): the model keeps it as an unresolved
        // visual that wants an image. Picking the image waits for the media-picker issues.
        if (!exact(to, ["type"])) return null;
      } else return null; // Other media-bearing type changes wait for the media-picker issues.
      break;
    }
  }
  return value as VisualSequenceEditCommandV2;
}

/** Only a legacy singleton with an implicit fixed hold uses the project setting. */
function usesProjectVisualHold(row: ScriptDocumentV2["activeDraft"]["blocks"][number] | undefined): row is VisualOnlyBlockV2 {
  return row?.type === "visual_only" && !row.additionalVisuals?.length &&
    row.payload.pictureKind !== "clip" && !row.visualOnlyTiming.selectedSourceRange &&
    !row.visualOnlyTiming.matchAudioDuration && row.visualOnlyTiming.durationOverrideMs === undefined;
}

/** Strictly bounded revisioned Draft operations; the model still owns all state changes/refusals. */
function revisionedRowCommand(value: unknown): RowEditCommandV2 | null {
  if (!record(value) || (!REVISIONED_ROW_KINDS.has(String(value.kind)) && !CARD_STASH_KINDS.has(String(value.kind)))) return null;
  switch (value.kind) {
    case "stash_visual":
      if (!exact(value, ["kind", "rowId", "slotId", "bundleId", "stashRowId", "sectionId", "parentRowId", "afterRowId"]) ||
          ![value.rowId, value.slotId, value.bundleId, value.stashRowId].every(uuid) ||
          ![value.sectionId, value.parentRowId, value.afterRowId].every(item => item === null || uuid(item))) return null;
      break;
    case "stash_rows":
      if (!exact(value, ["kind", "rowIds", "bundleId"]) || !Array.isArray(value.rowIds) ||
          value.rowIds.length !== 1 || !value.rowIds.every(uuid) || !uuid(value.bundleId)) return null;
      break;
    case "insert_stash_visual":
      if (!exact(value, ["kind", "stashRowId", "destinationRowId", "destinationSlotId"]) ||
          ![value.stashRowId, value.destinationRowId, value.destinationSlotId].every(uuid)) return null;
      break;
    case "rename_visual_placement":
      if (!exact(value, ["kind", "rowId", "payloadId", "name"]) ||
          !uuid(value.rowId) || !uuid(value.payloadId) || typeof value.name !== "string") return null;
      break;
    case "edit_presenter_choices":
      if (!isPresenterChoicesCommandV2(value)) return null;
      break;
    case "edit_table_highlights":
      if (!validTableHighlightCommandV2(value) || !uuid(value.rowId) || !uuid(value.overlayId) ||
          (value.edit.kind === "set_word" && !uuid(value.edit.tokenId))) return null;
      break;
    case "edit_saved_row_audio":
      if (!exact(value, ["kind", "cueId", "expectedRevision", "edit"]) ||
          !uuid(value.cueId) || !revision(value.expectedRevision) || !record(value.edit)) return null;
      break;
    case "move_music_cue_endpoint":
      if (!exact(value, ["kind", "cueId", "endpoint", "point", "expectedRevision"]) ||
          !uuid(value.cueId) || !record(value.point) ||
          (value.endpoint !== "timelineIn" && value.endpoint !== "timelineOut") ||
          !Number.isSafeInteger(value.expectedRevision) || (value.expectedRevision as number) < 0) return null;
      break;
    case "set_transition_menu":
      if (!validTransitionMenuCommand(value)) return null;
      break;
    case "add_row_transition":
    case "edit_row_transition":
    case "remove_row_transition":
      if (!validTransitionCommand(value)) return null;
      break;
    case "add_visual_to_wordless_row":
      if (!exact(value, ["kind", "rowId", "payloadId", "slotId", "visualType"]) ||
          !uuid(value.rowId) || !uuid(value.payloadId) || !uuid(value.slotId) ||
          (value.visualType !== "onscreen_placeholder" && value.visualType !== "need_to_find" &&
            value.visualType !== "wall_of_text" && value.visualType !== "web_capture")) return null;
      break;
    case "set_wall_of_text_copy":
      if (!exact(value, ["kind", "rowId", "payloadId", "text"]) ||
          !uuid(value.rowId) || !uuid(value.payloadId) || typeof value.text !== "string") return null;
      break;
    case "move_wordless_visual": {
      const keys = ["kind", "sourceRowId", "payloadId", "destinationRowId"];
      for (const optional of ["destinationSlotId", "replacementPayloadId", "expectedDestinationSequenceVersion"]) {
        if (Object.hasOwn(value, optional)) keys.push(optional);
      }
      if (!exact(value, keys) || !uuid(value.sourceRowId) || !uuid(value.payloadId) ||
          !uuid(value.destinationRowId) ||
          (Object.hasOwn(value, "destinationSlotId") && !uuid(value.destinationSlotId)) ||
          (Object.hasOwn(value, "replacementPayloadId") && !uuid(value.replacementPayloadId)) ||
          (Object.hasOwn(value, "expectedDestinationSequenceVersion") &&
            (!Number.isSafeInteger(value.expectedDestinationSequenceVersion) ||
              (value.expectedDestinationSequenceVersion as number) < 0))) return null;
      break;
    }
    case "reorder_visual_only":
      if (!exact(value, ["kind", "rowId", "payloadIds"]) || !uuid(value.rowId) ||
          !Array.isArray(value.payloadIds) || !value.payloadIds.every(uuid)) return null;
      break;
    case "set_visual_only_audio_match":
      if (!exact(value, ["kind", "rowId", "payloadId", "cueId"]) ||
          !uuid(value.rowId) || !uuid(value.payloadId) ||
          value.cueId !== null && !uuid(value.cueId)) return null;
      break;
    case "set_visual_only_hold":
      if (!exact(value, ["kind", "rowId", "payloadId", "holdSeconds"]) ||
          !uuid(value.rowId) || !uuid(value.payloadId) ||
          typeof value.holdSeconds !== "number" || !Number.isFinite(value.holdSeconds)) return null;
      break;
  }
  return value as RowEditCommandV2;
}

type TrimCommand = Extract<RowEditCommandV2, { kind: "trim_research_clip" }>;

function trimCommand(value: unknown): value is TrimCommand {
  if (!record(value) || value.kind !== "trim_research_clip") return false;
  const selector = Object.hasOwn(value, "payloadId") ? "payloadId" : "clipRowId";
  if (!uuid(value[selector])) return false;
  const keys = ["kind", selector, "edge"];
  return value.edge === "reset" ? exact(value, keys) :
    value.edge === "range" && exact(value, [...keys, "startFrame", "endFrame"]) &&
    Number.isSafeInteger(value.startFrame) && (value.startFrame as number) >= 0 &&
    Number.isSafeInteger(value.endFrame) && (value.endFrame as number) > (value.startFrame as number);
}

function occurrence(document: ScriptDocumentV2, clipRowId: string) {
  for (const row of [...document.activeDraft.blocks, ...(document.stash ?? []).flatMap(b => b.rows)]) {
    if (row.type === "visual_only" && row.id === clipRowId) return row;
    if (row.type === "narration" && row.attachedFootage?.clip.id === clipRowId) return row.attachedFootage.clip;
  }
  return undefined;
}

function matchesProof(value: string | null | undefined, expected: Buffer): boolean {
  return !!value && PROOF.test(value) && timingSafeEqual(Buffer.from(value, "hex"), expected);
}

function quoteDefaultProof(authorization: string, encoded: string): Buffer {
  return createHmac("sha256", authorization).update("vera-quote-default-undo:").update(encoded).digest();
}

interface QuoteDefaultUndo {
  timelineProjectId: string;
  rowId: string;
  overlayId: string;
  researchProjectId: string;
  researchQuoteId: string;
  before: string;
  after: string;
  revision: number;
}

/** Host-only Research authority. No request transport or bearer reaches the browser. */
type ResearchClient = ReturnType<typeof createResearchClient>;
export type AuthoringResearchCatalog = Pick<ResearchClient, "projects" | "clips" | "clip"> &
  Partial<Pick<ResearchClient, "members" | "stills" | "still" | "stillThumbnail" | "quotes" | "quote" | "setQuoteDisplayText" | "setClipLabel" | "matchedClipCues" | "matchedCutTranscript" | "countCandidates" |
    "musicSelections" | "musicSelection" | "musicPlayback" | "audioSelections" | "audioSelection" | "audioPreparationSelection"> & {
    quotePicture(projectId: string, quote: ResearchQuoteRecord): Promise<ResearchQuotePictureV2 | null>;
    retainedQuotePicture(picture: ResearchQuotePictureV2): Promise<Uint8Array | null>;
    clipAudioCredentials?: { origin: string; currentBearer: () => Promise<string> };
    quoteThumbnail(projectId: string, quote: ResearchQuoteRecord, signal?: AbortSignal): Promise<{
      bytes: Uint8Array; mimeType: ResearchQuotePictureV2["original"]["mimeType"];
    } | null>;
  }>;

/** Shared catalog conversion for Library insert and Stash capture. */
async function resolveResearchQuote(
  catalog: AuthoringResearchCatalog, researchProjectId: string, quoteId: string, quoteVersion: number,
  getPin: () => Promise<QuoteTemplatePin>,
) {
  if (!catalog.quote) throw new ResearchReadError(503, "Research quote unavailable.");
  const quote = await catalog.quote(researchProjectId, quoteId);
  if (quote.researchProjectId !== researchProjectId || quote.itemId !== quoteId || !uuid(quote.sourceId)) {
    throw new ResearchReadError(503, "Research quote identity mismatch.");
  }
  if (quote.itemVersion !== quoteVersion) throw new ResearchReadError(409, "Research quote changed.");
  const pin = await getPin();
  let picture: ResearchQuotePictureV2 | null = null;
  try {
    picture = await catalog.quotePicture?.(researchProjectId, quote) ?? null;
  } catch (error) {
    if (error instanceof ResearchReadError && [401, 403].includes(error.status)) throw error;
    // An unverifiable or unavailable asset cannot become a saved pin.
  }
  if (picture && (picture.researchProjectId !== researchProjectId ||
      picture.ownerKind === "source" && picture.ownerId !== quote.sourceId ||
      picture.ownerKind === "quote" && picture.ownerId !== quoteId)) picture = null;
  return {
    quote: {
      researchQuoteId: quoteId, researchProjectId, researchSourceId: quote.sourceId,
      researchQuoteVersion: quoteVersion,
      spokenText: /[[\]]/u.test(quote.displayText) ? quote.text : quote.displayText,
      displayText: quote.displayText, speakerName: quote.speakerName ?? "", speakerTitle: quote.speakerTitle ?? "",
      citationText: quote.citationText, italicSpan: quote.italicSpan, ...pin,
      ...(quote.citationOverridden ? { citationOverridden: true as const } : {}),
    },
    background: picture ? { kind: "still_image" as const, picture,
      ...(quote.sourceTitle ? { displayName: quote.sourceTitle } : {}) } : null,
  };
}

export interface AuthoringResearchAccess {
  catalog: AuthoringResearchCatalog;
  authorizeTimelineProject(projectId: string, action?: "view_document" | "work_beside_script" | "edit_document" | "manage_settings"): Promise<void>;
}

const RESEARCH_HEADERS = {
  "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
};

function researchResponse(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: RESEARCH_HEADERS });
}

function researchStillError(error: unknown): Response {
  if (error instanceof ResearchReadError) {
    if (error.status === 404) return researchResponse(404, { error: "research_still_unavailable" });
    if (error.status === 409) return researchResponse(409, { error: "research_still_changed" });
    if (error.status === 422) return researchResponse(422, { error: "research_still_size_unsupported" });
    if (error.status === 401 || error.status === 403) {
      return researchResponse(403, { error: "research_project_forbidden" });
    }
  }
  return researchResponse(503, { error: "research_unavailable" });
}

class QuoteTemplateUnavailable extends Error {}

function researchQuoteError(error: unknown): Response {
  if (error instanceof QuoteTemplateUnavailable) return researchResponse(409, { error: "quote_template_unavailable" });
  if (error instanceof ResearchReadError) {
    if (error.status === 404) return researchResponse(404, { error: "research_quote_unavailable" });
    if (error.status === 409) return researchResponse(409, { error: "research_quote_changed" });
    if (error.status === 401 || error.status === 403) {
      return researchResponse(403, { error: "research_project_forbidden" });
    }
  }
  return researchResponse(503, { error: "research_unavailable" });
}

type ResearchCatalogClip = Awaited<ReturnType<AuthoringResearchCatalog["clip"]>>;

/** Optional enrichment only after the authorized catalog read succeeds. Never cache roster data. */
async function currentResearchLoggerNames(catalog: AuthoringResearchCatalog, projectId: string,
  loggerIds: readonly (string | undefined)[]): Promise<Map<string, string>> {
  if (!catalog.members || !loggerIds.some((id) => id !== undefined)) return new Map();
  try {
    return new Map((await catalog.members(projectId)).map(({ userId, displayName }) =>
      [userId.toLowerCase(), displayName]));
  } catch {
    return new Map(); // An unavailable roster must not hide authorized clips.
  }
}

/** Only persisted provenance on the already authorized target is published.
 * Names come from the same target roster, never from an origin project read. */
function publicImportFields(value: unknown, projectId: string, itemId: string, names: ReadonlyMap<string, string>) {
  const importProvenance = readResearchImportProvenance(value, projectId, itemId);
  if (!importProvenance) return {};
  const name = boundedResearchMemberName(names.get(importProvenance.importedBy));
  return { importProvenance, ...(name && !uuid(name) ? { importedByName: name } : {}) };
}

function assertCatalogTarget(actual: string, requested: string, actualItem?: string, requestedItem?: string) {
  if (!uuid(actual) || actual.toLowerCase() !== requested.toLowerCase() ||
      requestedItem !== undefined && (!uuid(actualItem) || actualItem.toLowerCase() !== requestedItem.toLowerCase())) {
    throw new ResearchReadError(503, "Research catalog identity mismatch.");
  }
}

/** Project-scoped transcript DTO only: upstream extras never reach the browser. */
// DF-41: the logged note (the Library card's title) and labels, bounded plain text only.
const plainLabel = (value: unknown, max: number) => typeof value === "string" &&
  value.trim().length > 0 && value.trim().length <= max && !/\p{Cc}/u.test(value) ? value.trim() : undefined;
function clipNotesAndTags(candidate: object) {
  const { notes, tags } = candidate as { notes?: unknown; tags?: unknown };
  const note = plainLabel(notes, 500);
  const labels = Array.isArray(tags) && tags.length > 0 && tags.length <= 50 ? tags.map((tag) => plainLabel(tag, 80)) : [];
  return { ...(note === undefined ? {} : { notes: note }),
    ...(labels.length && labels.every((tag) => tag !== undefined) ? { tags: labels } : {}) };
}

function publicResearchClip(candidate: ResearchCatalogClip, names: ReadonlyMap<string, string> = new Map()) {
  const { id, projectId, catalogVideoId, version, createdBy, createdAt, updatedAt,
    englishText, originalText } = candidate;
  const createdByName = createdBy === undefined ? undefined : boundedResearchMemberName(names.get(createdBy.toLowerCase()));
  const { youtubeVideoId, canonicalUrl, title, channel, sourceLanguage } = candidate.video;
  const { trackId, transcriptVersion, firstSegmentId, lastSegmentId, firstTokenId, lastTokenId,
    transcriptStartMs, transcriptEndMs, exportStartMs, exportEndMs, text, timingPrecision } = candidate.selection;
  return {
    id, projectId, catalogVideoId, version,
    ...(createdBy === undefined ? {} : { createdBy }),
    ...(createdByName === undefined ? {} : { createdByName }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    video: { youtubeVideoId, canonicalUrl, title,
      ...(channel === undefined ? {} : { channel }),
      ...(sourceLanguage === undefined ? {} : { sourceLanguage }) },
    selection: { trackId, transcriptVersion, firstSegmentId, lastSegmentId,
      ...(firstTokenId === undefined ? {} : { firstTokenId }),
      ...(lastTokenId === undefined ? {} : { lastTokenId }),
      transcriptStartMs, transcriptEndMs, exportStartMs, exportEndMs, text, timingPrecision },
    englishText, ...(originalText === undefined ? {} : { originalText }),
    ...clipNotesAndTags(candidate),
    ...publicImportFields(candidate.importProvenance, projectId, id, names),
  };
}

/** Read-only project scope; account sessions do not inherit Research media operations. */
export type TransitionEvidenceConfig = Pick<ResearchMediaConfig, "projectId" | "preparedInputs"> & {
  /** Trusted host adapter, bound to the exact document being evaluated. Missing
   * facts leave effects unavailable. Never start Resolve to obtain them here. */
  resolveTarget?: (document: ScriptDocumentV2) => TransitionBuildTargetV2 | undefined;
};

type PresentationPins = import("./youtube-presentation-projection.js").PresentationPins;
type PresentationMeasurements = Pick<PresentationPins, "measuredPlayer" | "measuredComment">;
/** A server-owned selection from the existing capture/template system.
 * No implementation may take these pins from the gesture request. */
export type YouTubePresentationHostPort = import("./youtube-presentation-projection.js").PresentationReadPort & {
  readMeasurements?: (document: ScriptDocumentV2, payloadId: string, capture: YouTubePresentationV2["capture"]) =>
    Promise<PresentationMeasurements | undefined>;
  save: (projectId: string, input: YouTubePresentationSave) =>
    ReturnType<ProjectDocumentService["saveYouTubePresentation"]>;
};

/** Same-origin access to only the single-writer project/document routes. */
export function createAuthoringHandler(
  origin: string,
  authorization: string,
  projects: (request: Request) => Promise<Response>,
  research?: AuthoringResearchAccess,
  // Only the account gateway may use this after per-request identity/CSRF verification.
  trustedAccountBrowser = false,
  authorizeTimelineProject = research?.authorizeTimelineProject.bind(research),
  defaultResearchMedia?: ResearchMediaConfig,
  saveFootageReplacement?: (projectId: string, input: FootageReplacementSave) =>
    ReturnType<ProjectDocumentService["saveFootageReplacement"]>,
  transitionEvidence: TransitionEvidenceConfig | undefined = defaultResearchMedia,
  // The authenticated saved-document read WITHOUT the host's flush-before-read wrapper. A Library
  // count must never turn a pending live edit into a saved revision as a side effect.
  readSavedHead: (request: Request) => Promise<Response> = projects,
  youtubePresentation?: YouTubePresentationHostPort,
  scriptPreview?: ScriptPreviewPort,
  localFiles: ReturnType<typeof createLocalFileAuthoring> = createLocalFileAuthoring(undefined, undefined),
  speech?: ScriptSpeech,
  playsMedia = Boolean(defaultResearchMedia),
  readReplacementReceipt?: (request: FootageReplacementRequest) =>
    ReturnType<ProjectDocumentService["readFootageReplacementReceipt"]>,
  localActorId?: () => Promise<string>,
  prepareStashWordPlacements?: import("./account-session.js").AccountAuthoring["prepareStashWordPlacements"],
  prompterExports?: PrompterExportStore,
) {
  const replaceFootage = !trustedAccountBrowser || research ? saveFootageReplacement : undefined;
  const resolveTransitionTarget = (document: ScriptDocumentV2) => {
    try {
      return transitionEvidence?.projectId === document.projectId ? transitionEvidence.resolveTarget?.(document) : undefined;
    } catch {
      return undefined;
    }
  };
  // Timing evidence names one storage revision. A later saved head may reuse
  // it only when that exact revision's saved basis is identical apart from
  // transition intent (menu order, row transitions and the row revision).
  const transitionBasis = (document: ScriptDocumentV2) => {
    const basis: Partial<ScriptDocumentV2> = structuredClone(document);
    delete basis.rowEditRevision;
    delete basis.rowTransitions;
    if (basis.scriptSettings) {
      delete basis.scriptSettings.transitionMenu;
      if (!Object.keys(basis.scriptSettings).length) delete basis.scriptSettings;
    }
    return basis;
  };
  const currentTransitionEvidence = async (frozen: unknown, head: { document: ScriptDocumentV2; revision: number }) => {
    if (!record(frozen) || !record(frozen.document)) return undefined;
    const evidenceRevision = frozen.document.revision;
    if (evidenceRevision === head.revision) return frozen;
    if (typeof evidenceRevision !== "number" || !Number.isSafeInteger(evidenceRevision) || evidenceRevision < 1 ||
        evidenceRevision >= head.revision) return undefined;
    const basis = await projects(new Request(`${origin}/v1/projects/${head.document.projectId}/history/${evidenceRevision}`,
      { headers: { authorization } }));
    if (!basis.ok) return undefined;
    const view = await basis.json() as { document?: ScriptDocumentV2; revision?: number };
    if (view.revision !== evidenceRevision || !record(view.document) ||
        !isDeepStrictEqual(transitionBasis(view.document), transitionBasis(head.document))) return undefined;
    return { ...frozen, document: { ...frozen.document, revision: head.revision } };
  };
  const preview = !trustedAccountBrowser && scriptPreview ? createScriptPreviewHttp(scriptPreview, origin) : undefined;
  const launchProof = randomBytes(32);
  const clipAudioReceipts = clipAudioReceiptCodec(randomBytes(32), origin);
  const stashAudioReceipts = clipAudioReceiptCodec(randomBytes(32), origin, "stash");
  const fileAudioReceipts = clipAudioReceiptCodec(randomBytes(32), origin, "file");
  // Keep the enrolled browser working after host restart. Tie it to the
  // configured identity and port without giving the browser the API token.
  const browserProof = createHmac("sha256", authorization).update(`vera-authoring:${origin}`).digest();
  const sameOriginBrowser = (request: Request) => {
    const suppliedOrigin = request.headers.get("origin");
    return request.headers.get("sec-fetch-site") === "same-origin" &&
      request.headers.get("x-vera-authoring") === "1" &&
      (suppliedOrigin === null || suppliedOrigin === origin);
  };
  // Transport pre-check for oversized local saves; the ordinary handler
  // still enforces the same proof and all command/document authorization.
  const canReadLargeBody = (request: Request) => !trustedAccountBrowser &&
    sameOriginBrowser(request) && matchesProof(request.headers.get("x-vera-session"), browserProof);
  const footageUndoProof = (projectId: string, originalRevision: number, replacementDigest: string, followUp = false) =>
    createHmac("sha256", authorization).update(JSON.stringify([
      followUp ? "vera-research-follow-up-undo" : "vera-footage-undo", origin, projectId, originalRevision, replacementDigest,
    ])).digest();
  // D124 is session history, not a property of the submitted document. Keep
  // exactly one server-owned split and require its opaque proof and *whole*
  // resulting document before using the model's exact restoration path.
  let lastSplit: {
    proof: string;
    rowId: string;
    newRowId: string;
    documentJson: string;
    session: ReturnType<typeof createRowEditSessionV2>;
  } | null = null;
  async function readProjectTransitions(projectId: string) {
    const response = await projects(new Request(`${origin}/v1/projects/${projectId}/settings`, {
      headers: { authorization },
    }));
    if (!response.ok) return undefined;
    const view = await response.json() as { settings?: AuthoringProjectSettingsV1 | AuthoringProjectSettingsV2 | null };
    return view.settings?.schemaVersion === "authoring-project-settings/v2" ? view.settings.transitions : undefined;
  }

  async function projectVisualHoldMs(projectId: string): Promise<number> {
    const response = await projects(new Request(`${origin}/v1/projects/${projectId}/settings`, {
      headers: { authorization },
    }));
    if (response.status === 404) return LEGACY_VISUAL_HOLD_MS;
    if (!response.ok) throw new Error("Project visual hold setting is unavailable.");
    const { settings } = await response.json() as { settings: { visualOnlyStillDurationMs?: number } | null };
    return settings?.visualOnlyStillDurationMs ?? LEGACY_VISUAL_HOLD_MS;
  }
  async function projectAudioSettings(projectId: string) {
    const response = await projects(new Request(`${origin}/v1/projects/${projectId}/settings`, {
      headers: { authorization },
    }));
    if (!response.ok) throw new ResearchReadError(response.status, "Project audio settings are unavailable.");
    const view = await response.json() as { settingsRevision: number; settings: {
      visualOnlyStillDurationMs?: number; rowAudioLowAttenuationDb?: number;
    } | null };
    const lowDb = view.settings?.rowAudioLowAttenuationDb ?? -15;
    if (!revision(view.settingsRevision) || !Number.isFinite(lowDb) || lowDb < -60 || lowDb > 0) {
      throw new Error("Invalid project audio settings.");
    }
    return { revision: view.settingsRevision, lowDb, holdMs: view.settings?.visualOnlyStillDurationMs ?? LEGACY_VISUAL_HOLD_MS };
  }
  async function verifiedRowAudioInputs(document: ScriptDocumentV2, cueId: string, researchMedia: ResearchMediaConfig | undefined) {
    if (researchMedia?.projectId !== document.projectId || !researchMedia.preparedInputs) {
      throw new Error("Refresh current verified source and timeline timing before adjusting this cue.");
    }
    await authorizeTimelineProject?.(document.projectId, "edit_document");
    const readHead = () => projects(new Request(`${origin}/v1/projects/${document.projectId}/document`, { headers: { authorization } }));
    const saved = await readHead();
    if (!saved.ok) throw new ResearchReadError(saved.status, "The saved script is unavailable.");
    const head = await saved.json() as DocumentView;
    // The saved head carries collaboration stamps that the shared editor does
    // not update. Compare all authored content, then recheck the saved receipt.
    const content = (document: ScriptDocumentV2) => {
      const script: Partial<ScriptDocumentV2> = { ...document };
      delete script.liveHeadSequence;
      delete script.liveStateVector;
      delete script.liveContentHash;
      return script;
    };
    if (!isDeepStrictEqual(head.document, document) &&
        !(trustedAccountBrowser && isDeepStrictEqual(content(head.document), content(document)))) {
      throw new ResearchReadError(409, "The saved script changed. Select the cue again.");
    }
    const matches = (head.document.rowAudioSpans ?? []).filter(span => span.id === cueId);
    const span = matches[0];
    if (matches.length !== 1 || !span) throw new Error("Select one saved audio cue.");
    const verifySource = async () => {
      const selection = span.source.researchSelection;
      const clip = span.source.researchClipAudio;
      if (selection) {
        if (!research?.catalog.audioSelection) throw new ResearchReadError(503, "The audio source is unavailable.");
        if (!(await research.catalog.projects()).some(project => project.id.toLowerCase() === selection.researchProjectId.toLowerCase())) {
          throw new ResearchReadError(403, "Research project access was refused.");
        }
        const current = await research.catalog.audioSelection(selection.researchProjectId, selection.itemId, selection.itemVersion,
          { verifyUnassignedPlayback: true });
        if ((current.status !== "candidate" && current.status !== "unassigned") ||
            !Object.entries(selection).every(([key, expected]) => Reflect.get(current.selection, key) === expected)) {
          throw new ResearchReadError(409, "The audio source changed. Choose it again.");
        }
      }
      if (clip) {
        if (!research) throw new ResearchReadError(503, "The logged clip is unavailable.");
        const { researchProjectId, clipId, clipVersion } = clip.snapshot;
        const current = await readAuthorizedClipAudioPin(research, document.projectId, researchProjectId, clipId, clipVersion);
        if (!isDeepStrictEqual(current, clip.snapshot)) throw new ResearchReadError(409, "The logged clip changed. Choose it again.");
      }
    };
    await verifySource();
    const audioSettings = await projectAudioSettings(document.projectId);
    const { holdMs, lowDb } = audioSettings;
    const inputs: unknown = JSON.parse((await runResearchMediaWorker(researchMedia, {
      action: "music_settings_inputs", preparedInputs: researchMedia.preparedInputs, document: head.document, holdMs, lowDb,
    })).toString());
    const assertCurrent = async () => {
      await authorizeTimelineProject?.(document.projectId, "edit_document");
      await verifySource();
      const latest = await readHead();
      if (!latest.ok) throw new ResearchReadError(latest.status, "The saved script is unavailable.");
      const current = await latest.json() as DocumentView;
      if (current.revision !== head.revision || current.digest !== head.digest || !isDeepStrictEqual(audioSettings, await projectAudioSettings(document.projectId))) {
        throw new ResearchReadError(409, "The saved script changed. Select the cue again.");
      }
    };
    await assertCurrent();
    return { inputs, assertCurrent };
  }
  async function projectQuotePin(projectId: string): Promise<QuoteTemplatePin> {
    const options = await projects(new Request(`${origin}/v1/projects/${projectId}/quote-template-options`, { headers: { authorization } }));
    if (!options.ok) throw new QuoteTemplateUnavailable();
    const result = await options.json() as { projectId: string; settings: { settings: AuthoringProjectSettingsV1 } | null; choices: SelectableQuoteTemplate[] };
    if (result.projectId !== projectId || !Array.isArray(result.choices) || !Object.hasOwn(result, "settings") ||
        (result.settings !== null && !result.settings?.settings)) throw new QuoteTemplateUnavailable();
    try { return selectNewQuoteTemplatePin(projectId, result.settings?.settings, result.choices); }
    catch { throw new QuoteTemplateUnavailable(); }
  }
  const handle = async (request: Request, researchMedia = defaultResearchMedia): Promise<Response | undefined> => {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/ev24-lower-third-schema.js") {
      try { ev24AutomaticText ??= readEv24AutomaticText(); } catch { /* Resolve remains responsible for automatic text. */ }
      const schema = { revision: EV24_SETTING_HASH, minimumFrames: EV24_MINIMUM_FRAMES,
        values: scriptDocumentSchema.$defs.LowerThirdValuesV2, automatic: ev24AutomaticText };
      return new Response(`export default ${JSON.stringify(schema)};\n`, {
        headers: { "Content-Type": "text/javascript; charset=utf-8", "X-Content-Type-Options": "nosniff" },
      });
    }
    if (request.method === "GET" && url.pathname === "/ev24-table-schema.js") {
      const defs = scriptDocumentSchema.$defs;
      const schema = {
        revision: EV24_TABLE_SETTING_HASH,
        values: {
          ...defs.TableValuesV2,
          // Keep the value schema independently compilable, including highlightWord.
          $defs: {
            WordInpointAnchor: defs.WordInpointAnchor,
            EntityId: defs.EntityId,
            EntityVersion: defs.EntityVersion,
            PositiveSafeInteger: defs.PositiveSafeInteger,
          },
        },
        defaults: EV24_TABLE_DEFAULTS,
        limits: {
          single: { maxColumns: EV24_TABLE_LIMITS.single.maxColumns, maxRows: EV24_TABLE_LIMITS.single.maxBodyRows },
          twoGroups: {
            minColumns: EV24_TABLE_LIMITS.two_groups.minColumns,
            maxColumns: EV24_TABLE_LIMITS.two_groups.maxColumns,
            maxRows: EV24_TABLE_LIMITS.two_groups.maxBodyRows,
          },
        },
      };
      return new Response(`export default ${JSON.stringify(schema)};\n`, {
        headers: { "Content-Type": "text/javascript; charset=utf-8", "X-Content-Type-Options": "nosniff" },
      });
    }
    // Keep the chooser at bare root; a root address naming a project uses the
    // rebuilt shell and its existing asset headers. An empty or malformed link
    // stays with the chooser, which says what to enter. API authorization is unchanged.
    if (request.method === "GET" && isProjectEntry(url)) {
      return await serveNextAsset(request);
    }
    const asset = request.method === "GET" ? (SHARED_AUTHORING_ASSETS.get(url.pathname) ?? LEGACY_AUTHORING_ASSETS.get(url.pathname)) : undefined;
    if (asset) {
      const [file, mime] = asset;
      const contents = await readFile(new URL(`../browser/${file}`, import.meta.url));
      return new Response(new Uint8Array(contents), { headers: {
        "Content-Type": mime,
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; " +
          "connect-src 'self'; frame-src https://www.youtube-nocookie.com; " +
          (playsMedia ? "media-src blob:; " : "") +
          "img-src 'self' data: blob: https://i.ytimg.com; font-src 'self' data:; " +
          "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Referrer-Policy": "no-referrer",
      } });
    }
    if (url.pathname === "/next" || url.pathname.startsWith("/next/")) return await serveNextAsset(request);
    const reportsProblem = url.pathname === PROBLEM_REPORT_BROWSER_PATH;
    if (!reportsProblem && !url.pathname.startsWith("/authoring/")) return undefined;
    if (url.pathname.startsWith(PREVIEW_ROUTE + "/bytes/")) {
      return preview ? preview.media(request) : researchResponse(404, { error: "preview_unconfigured" });
    }
    const path = reportsProblem ? "/problem-reports" : url.pathname.slice("/authoring".length);
    if (path === "/account" && request.method === "GET" && !trustedAccountBrowser) {
      // Keep the default account probe consistent for callers that already send proof.
      if (localActorId && url.search === "?memberCode=1" && sameOriginBrowser(request) &&
          matchesProof(request.headers.get("x-vera-session"), browserProof)) {
        return Response.json({ mode: "local", actorId: await localActorId() }, { headers: { "Cache-Control": "no-store" } });
      }
      return Response.json({ mode: "local" }, { status: 404 });
    }
    const accountRoute = /^\/projects\/[0-9a-f-]{36}\/(?:access|open|write-session|members(?:\/[0-9a-f-]{36})?)$/iu.test(path);

    const historyRoute = isHistoryBrowserRoute(path, request.method);
    const restoreRoute = request.method === "POST" &&
      /^\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/checkpoints\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/restore$/iu.test(path);
    const route = PROJECT.exec(path);
    const imageRoute = presenterImageRoute(path, request.method);
    const presenterMedia = isPresenterMediaRoute(path, request.method);
    const countdownRoute = isCountdownBrowserRoute(path, request.method);
    const visualHoldDefault = request.method === "GET" ? VISUAL_HOLD_DEFAULT.exec(path) : null;
    const stillRoute = RESEARCH_STILLS.exec(path);
    const quoteRoute = RESEARCH_QUOTES.exec(path);
    const musicRoute = RESEARCH_MUSIC.exec(path);
    const audioRoute = RESEARCH_AUDIO.exec(path);
    const quotePictureRoute = RESEARCH_QUOTE_PICTURE.exec(path);
    const clipPictureRoute = RESEARCH_CLIP_PICTURE.exec(path);
    const libraryCountsRoute = LIBRARY_COUNTS.exec(path);
    const researchRoute = clipPictureRoute ?? stillRoute ?? quoteRoute ?? musicRoute ?? audioRoute ?? quotePictureRoute ?? libraryCountsRoute ?? RESEARCH.exec(path);
    const researchNumber = clipPictureRoute ? researchReadNumber(url.searchParams, true)
      : stillRoute || quoteRoute || musicRoute || audioRoute
        ? researchReadNumber(url.searchParams, Boolean(stillRoute?.[3] || quoteRoute?.[3] || audioRoute?.[3]))
        : null;
    const musicWarnings = MUSIC_WARNINGS.test(path);
    const prompterRoute = PROMPTER_EXPORT.exec(path);
    const isPrompterExport = !!prompterRoute && request.method === "POST";
    const sortingRoute = SORTING_TRIAL.exec(path);
    const isSortingTrial = !!sortingRoute && request.method === "POST";
    const isExtrasOperation = EXTRAS.test(path) && request.method === "POST";
    const isPageAuthoring = /^\/projects\/[0-9a-f-]{36}\/document\/page-authoring\/(?:compare|operations|acquire|job|preview|current|saved-page)$/iu.test(path) && request.method === "POST";
    const startsSession = path === "/session" && request.method === "POST";
    const isScriptPreview = url.pathname === PREVIEW_ROUTE && request.method === "POST";
    const isResearchMedia = path === "/research-media" && request.method === "POST";
    const isResearchLibraryMedia = path === "/research-library-media" && request.method === "POST";
    const isResearchOverlap = path === "/research-footage-overlap" && request.method === "POST";
    const isPriorUse = path === "/research-clip-prior-use" && request.method === "POST";
    const isResearchReplace = path === "/research-replace" && request.method === "POST";
    const isResearchReplaceUndo = path === "/research-replace/undo" && request.method === "POST";
    const isYouTubePresentation = path === "/youtube-presentation" && request.method === "POST";
    const isTrim = path === "/research-trim" && request.method === "POST";
    const isTrimTiming = path === "/research-trim-timing" && request.method === "POST";
    const isCommand = path === "/command" && request.method === "POST";
    const isVisualCommand = path === "/visual-command" && request.method === "POST";
    const isVisualPreview = path === "/visual-preview" && request.method === "POST";
    const isProjection = path === "/projection" && request.method === "POST";
    const isResearchInsert = path === RESEARCH_INSERT && request.method === "POST";
    const isResearchClipAudioPrepare = path === "/research-clip-audio-prepare" && request.method === "POST";
    const isResearchClipAudio = path === "/research-clip-audio-insert" && request.method === "POST";
    const isResearchAudioPrepare = path === "/research-audio-prepare" && request.method === "POST";
    const isResearchAudio = (path === "/research-audio-insert" || isResearchAudioPrepare) && request.method === "POST";
    const isStillInsert = path === "/research-still-insert" && request.method === "POST";
    const isQuoteInsert = path === "/research-quote-insert" && request.method === "POST";
    const isResearchStashAudioPrepare = path === "/research-stash-audio-prepare" && request.method === "POST";
    const isResearchStash = (path === "/research-stash" || isResearchStashAudioPrepare) && request.method === "POST";
    const isQuoteBoxEdit = path === "/research-quote-box-edit" && request.method === "POST";
    const isResearchLabel = path === "/research-clip-label" && request.method === "POST";
    const isQuoteDisplayDefault = path === "/research-quote-display-default" && request.method === "POST";
    const localFileRoute = !trustedAccountBrowser && isLocalFileRoute(path, request.method);
    const isProblemReport = reportsProblem && request.method === "POST";
    const researchRange = isResearchRangeRoute(path, request.method);
    const speechRoute = speech !== undefined && isPreviewRoute(path, request.method);
    const presenterTakes = isPresenterTakesRead(path, request.method) && request.body === null;
    const allowed = presenterTakes || speechRoute || isDictionaryBrowserRoute(path, request.method) || countdownRoute || imageRoute || presenterMedia || isPresenterImportRoute(path, request.method) || researchRange || isPageAuthoring || historyRoute || restoreRoute || (accountRoute ? ["GET", "PATCH", "POST"].includes(request.method) : path === "/projects" ? request.method === "POST" :
