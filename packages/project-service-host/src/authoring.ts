import { isResolveCheckBrowserRoute } from "./resolve-check-handler.js";
import { HISTORY_FIRST_NAMES } from "./history-author-labels.js";
import { introOutroRoute } from "./intro-outro-authoring.js";
import { validIntroOutroCommandV2 } from "@vera/contracts/authoring-v2-intro-outro";
import { PRESENTER_IMAGE_HEADERS, presenterImageRoute } from "./presenter-image-authoring.js";
import { COUNTDOWN_FRAME_HEADERS, isCountdownBrowserRoute } from "./countdown-authoring.js";
import { isPresenterImportRoute } from "./presenter-import.js";
import { isNativePresenterVideo, isPresenterMediaRoute, permitsPresenterVideo, presenterVideoCookie } from "./presenter-media.js";
import { readEv24AutomaticText } from "@vera/contracts/ev24-lower-third";
import { EV24_MINIMUM_FRAMES, EV24_SETTING_HASH } from "@vera/contracts/ev24-identity";
import { EV24_TABLE_DEFAULTS, EV24_TABLE_LIMITS, EV24_TABLE_SETTING_HASH } from "@vera/contracts/ev24-table";
import scriptDocumentSchema from "../../../contracts/script-document-v2.schema.json" with { type: "json" };
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { consumeRestoredResearchQuoteV2, resolveReviewedResearchQuoteV2, type ResearchQuoteReviewChoiceV2,
  type ResearchQuoteReviewSourceV2, type StashResearchItemV2, type AuthorizedResearchQuoteV2 } from "@vera/contracts/authoring-v2";
import { availableMusicFrames } from "@vera/contracts/row-audio-music";
import { rowAudioLevelGainDbV2 } from "@vera/contracts/row-audio-cue";
import {
  applyRowEditV2, captureResearchStashItemV2, captureResearchQuoteBoxV2, consumeResearchStashItemV2, consumePlacedResearchStashAudioV2, researchQuoteBoxForStashV2, applyVisualSequenceEditV2, createRowEditSessionV2, createSortingTrialV2,
  findPrimaryResearchOwnerV2, isQuoteBackground, quotePassageEvidence, isPresenterChoicesCommandV2, validYouTubePresentationCommandV2, type TrustedYouTubePresentationV2, LEGACY_VISUAL_HOLD_MS, placeResearchQuoteV2, projectPrimarySequenceV2, projectVisualAudioMatchesV2, spokenTokensV2, snapshotResearchCandidateV2, validateScriptDocumentV2, verifiedResearchGapAudioPolicyV2,
  replayCoverCoverageV2, fullSoundTransitionReasonV2, rowTransitionDividerV2, authoringTransitionDividerShapeV2, type ResearchQuoteBoxCaptureV2, type ResearchStashLocationV2, type ResearchQuotePlacementV2, type RowEditCommandV2, type PlaceRowAudioV2, type RowEditResultV2, type VisualSequenceEditCommandV2,
} from "@vera/contracts/authoring-v2";
import { validTableHighlightCommandV2, validTransitionCommand, validTransitionMenuCommand, validStandaloneClipSoundCommandV2, standaloneClipSoundOwnerV2, type TrustedStandaloneClipSoundV2 } from "@vera/contracts/authoring-v2-rows";
import { CROSS_DISSOLVE_MENU_ID, SWISH_FRAMES, SWISH_MENU_ID, projectTransitionMenuV2, projectTransitionsV2, rowTransitionDefaultV2, transitionPrefillV2, transitionMenuRequestAvailabilityV2, type TransitionBuildTargetV2 } from "@vera/contracts/transition-menu-v2";
import { presenterPairedTakeIds } from "@vera/contracts/presenter-edit";
import { DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE } from "@vera/contracts/graphic-background-effect";
import type { AuthoringProjectSettingsV1, AuthoringProjectSettingsV2, PresenterAnalysisV1, PresenterRecordingsV1, ResearchQuotePassageV2, ResearchQuotePictureV2, RowAudioSourceV2, ScriptDocumentV2, VisualOnlyBlockV2, YouTubePresentationV2 } from "@vera/contracts/v2";
import { selectNewQuoteTemplatePin, type SelectableQuoteTemplate, type QuoteTemplatePin } from "@vera/contracts/quote-template-profile";
import { editMusicCueSettingsV2, projectMusicCueSettingsV2, projectVerifiedRowAudioGeometryV2, verifiedRowAudioCandidateProblemV2, resolveAuthoringTransitionSettingsV2, validateTransitionMenuCandidateV2, resolveSavedRowAudioSourceFramesV2, type MusicCueSettingsCommandV2 } from "@vera/contracts/compiler-core-v2";
import { estimatedTimingDocumentV2, estimatedTimingV2 } from "@vera/contracts/preview-plan-v2";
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
import { CaptureServiceError, type watchAuthoringStatus } from "@vera/public-page-capture";
import { presentationOwner } from "./youtube-presentation-projection.js";
import { ProjectAuthError } from "@vera/project-authorization";
import { admitVerifiedStandaloneClipSound, ProjectDocumentError, type DocumentView, type FootageReplacementSave, type FootageReplacementRequest, type YouTubePresentationSave, type ProjectDocumentService,
  type ResearchFollowUpQuoteOperation, type ResolvedFollowUpQuote, type PresenterStatusView, type PrompterExportReceipt, type PrompterExportStore, type PrompterSnapshot, type EffectiveProjectSettings, videoFormatTimeline } from "@vera/project-documents";
import { createLocalFileAuthoring, isLocalFileRoute } from "./local-file-authoring.js";
import { handleResearchClipPriorUse } from "./research-clip-prior-use.js";
import { handleResearchFootageOverlap } from "./research-footage-overlap.js";
import { handleLibraryBadgeCounts } from "./library-badge-counts.js";
import { readAuthorizedAudioSelection, resolveResearchAudioSource, resolveResearchMusicSource, type PreparedResearchMusic } from "./research-music-authoring.js";
import { acquireConfirmedTimedFootage, verifyStandaloneClipSound, handleResearchLibraryMedia, handleResearchMedia, readYouTubePresentationEvidence, readAuthorizedClipAudioPin, readResearchClipPicture, resolveResearchClipAudioSource, resolveResearchMedia, runResearchMediaWorker, type ResearchMediaConfig } from "./research-media-authoring.js";
import { authorizedResearchClip, prepareResearchReplacement } from "./research-clip-replacement.js";
import { handleResearchRange, isResearchRangeRoute } from "./research-range-authoring.js";
import { clipAudioReceiptCodec } from "./research-clip-audio-receipt.js";
import { hostNextBundle, isProjectEntry, serveNextAsset } from "./next-assets.js";
import { collaborationClient } from "./collaboration-client.js";
import { buildNextBundle } from "./next-bundle.js";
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
  ["/plain-research-card.js", ["plain-research-card.js", "text/javascript; charset=utf-8"]],
  ["/contracts/browser/graphic-background-effect.js", ["../../contracts/browser/graphic-background-effect.js", "text/javascript; charset=utf-8"]],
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
/** The file behind a root address the rebuilt page imports or links. */
export function nextRootAsset(path: string): URL | undefined {
  const asset = SHARED_AUTHORING_ASSETS.get(path);
  return asset && new URL(`../browser/${asset[0]}`, import.meta.url);
}

const lowerThirdSchemaModule = (): string => {
  try { ev24AutomaticText ??= readEv24AutomaticText(); } catch { /* Resolve remains responsible for automatic text. */ }
  const schema = { revision: EV24_SETTING_HASH, minimumFrames: EV24_MINIMUM_FRAMES,
    values: scriptDocumentSchema.$defs.LowerThirdValuesV2, automatic: ev24AutomaticText };
  return `export default ${JSON.stringify(schema)};\n`;
};
const tableSchemaModule = (): string => {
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
  return `export default ${JSON.stringify(schema)};\n`;
};
/** Page modules written here rather than read from a file, by address. */
const SCHEMA_MODULES: ReadonlyMap<string, () => string> = new Map([
  ["/ev24-lower-third-schema.js", lowerThirdSchemaModule], ["/ev24-table-schema.js", tableSchemaModule]]);

/** Join the page's files, once per process. The host commands call this at start, so the first
 * visitor does not wait; a host that tests or review tools build serves the separate files. */
export function startNextBundle(): void {
  void hostNextBundle(async () => buildNextBundle(nextRootAsset, {
    "/collaboration-client.js": await collaborationClient(),
    ...Object.fromEntries([...SCHEMA_MODULES].map(([path, body]) => [path, body()])),
  }));
}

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
const PRESENTER_EDIT_PREVIEW = /^\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/presenter-recordings\/edit-preview$/u;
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
  let change: { displayText: string } | { speakerName: string } | { speakerTitle: string } | { citationText: string } | { delete: true } |
    { range: { startTokenId: string; endTokenId: string } };
  if (exact(edit, ["displayText"]) && quoteText(edit.displayText) && edit.displayText.trim()) {
    change = { displayText: edit.displayText };
  } else if (exact(edit, ["speakerName"]) && quoteText(edit.speakerName)) {
    change = { speakerName: edit.speakerName };
  } else if (exact(edit, ["speakerTitle"]) && quoteText(edit.speakerTitle)) {
    change = { speakerTitle: edit.speakerTitle };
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

type QuoteReview = ResearchQuoteReviewChoiceV2 & { proof: string };
function quoteReview(value: unknown): QuoteReview | null {
  if (!record(value) || typeof value.proof !== "string" || !/^[0-9a-f]{64}$/u.test(value.proof)) return null;
  if (value.kind === "removed" && exact(value, ["kind", "proof"])) return { kind: "removed", proof: value.proof };
  if (!revision(value.version) || value.version < 1) return null;
  if (value.kind === "current" && exact(value, ["kind", "version", "proof"])) return { kind: "current", version: value.version, proof: value.proof };
  if (value.kind === "changed" && exact(value, ["kind", "version", "choice", "proof"]) &&
      (value.choice === "use_current" || value.choice === "keep_saved")) {
    return { kind: "changed", version: value.version, choice: value.choice, proof: value.proof };
  }
  return null;
}
type SortingOperation =
  | { kind: "command"; command: RowEditCommandV2 }
  | { kind: "visual"; command: VisualSequenceEditCommandV2; expectedSequenceVersion: number }
  | { kind: "restore_quote"; itemId: string; placement: unknown; review: QuoteReview; seed: string }
  | { kind: "undo" }
  | { kind: "batch"; operations: Array<Exclude<SortingOperation, { kind: "batch" | "undo" }>> };

function sortingOperation(value: unknown): SortingOperation | null {
  if (!record(value) || typeof value.kind !== "string") return null;
  if (value.kind === "undo") return exact(value, ["kind"]) ? { kind: "undo" } : null;
  if (value.kind === "restore_quote") {
    const review = quoteReview(value.review);
    return exact(value, ["kind", "itemId", "placement", "review", "seed"]) &&
      uuid(value.itemId) && uuid(value.seed) && review && record(value.placement)
      ? { kind: "restore_quote", itemId: value.itemId, placement: value.placement, review, seed: value.seed } : null;
  }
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
      if (!record(item) || (item.kind !== "command" && item.kind !== "visual" && item.kind !== "restore_quote")) return null;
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
    "clipVersion", "expectedDocumentRevision", "placement", ...(Object.hasOwn(value, "form") ? ["form"] : []), ...(Object.hasOwn(value, "trim") ? ["trim"] : [])]) ||
    (Object.hasOwn(value, "form") && value.form !== "library_item" && value.form !== "player_range") ||
    !uuid(value.timelineProjectId) || !uuid(value.researchProjectId) || !uuid(value.clipId) ||
    !Number.isSafeInteger(value.clipVersion) || (value.clipVersion as number) < 1 ||
    !Number.isSafeInteger(value.expectedDocumentRevision) || (value.expectedDocumentRevision as number) < 0 ||
    !validateScriptDocumentV2(value.document).valid ||
    (value.document as ScriptDocumentV2).projectId?.toLowerCase() !== value.timelineProjectId.toLowerCase() ||
    !record(value.placement)) return null;
  if (Object.hasOwn(value, "trim")) {
    const trim = value.trim;
    if (value.placement.kind === "stash_replacement" || !record(trim) ||
        !exact(trim, ["mediaReferenceId", "startFrame", "endFrame", ...(Object.hasOwn(trim, "anchor") ? ["anchor"] : [])]) ||
        !uuid(trim.mediaReferenceId) || !Number.isSafeInteger(trim.startFrame) || !Number.isSafeInteger(trim.endFrame) ||
        Number(trim.startFrame) < 0 || Number(trim.endFrame) <= Number(trim.startFrame) ||
        (Object.hasOwn(trim, "anchor") && (trim.anchor !== "out" || value.placement.kind !== "selected_words"))) return null;
  }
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
  } else if (placement.kind === "stash_replacement") {
    if (!exact(placement, ["kind", "rowId", "expectedRowVersion", "missingFileId"]) ||
        !uuid(placement.rowId) || !uuid(placement.missingFileId) ||
        !Number.isSafeInteger(placement.expectedRowVersion) || (placement.expectedRowVersion as number) < 0) return null;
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
  if (p.kind === "gap") {
    const gap = p.destination;
    return exact(p, ["kind", "destination"]) && record(gap) &&
      exact(gap, ["sectionId", "afterRowId", "beforeRowId"]) &&
      [gap.sectionId, gap.afterRowId, gap.beforeRowId].every((target) => target === null || uuid(target))
      ? value as unknown as NonNullable<ReturnType<typeof stillInsertRequest>> : null;
  }
  const keys = ["kind", "rowId", "expectedRowVersion", "expectedSequenceVersion"];
  if (p.kind === "selected_words") {
    if (!exact(p, [...keys, "startTokenId", "endTokenId"]) || !uuid(p.startTokenId) || !uuid(p.endTokenId)) return null;
  } else if (p.kind !== "unattached" || !exact(p, keys)) return null;
  if (!uuid(p.rowId) ||
      !Number.isSafeInteger(p.expectedRowVersion) || (p.expectedRowVersion as number) < 0 ||
      !Number.isSafeInteger(p.expectedSequenceVersion) || (p.expectedSequenceVersion as number) < 0) return null;
  return value as unknown as NonNullable<ReturnType<typeof stillInsertRequest>>;
}

/** A project with no prepared inputs has no timing to refresh, so say what its writer can do. */
const audioTimingRefusal = (media: ResearchMediaConfig | undefined) => media?.preparedInputs
  ? "Current verified source and timeline timing are required. Refresh timing before adjusting this cue."
  : "This sound couldn't be checked. Make sure its words are still in the script and the sound is still in the Library, then open it again.";
const preparedOnly = ({ preparedInputs }: ResearchMediaConfig) => preparedInputs ? { preparedInputs } : {};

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
  if (value.action === "review_quote") {
    if (!exact(value, [...keys, "itemId"]) || !uuid(value.itemId)) return null;
    const item = common.document.stashResearchItems?.find(({ id }) => id === value.itemId);
    return item?.kind === "quote" && item.originalQuoteCue
      ? { ...common, action: "review_quote" as const, item } : null;
  }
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
    const historical = item.kind === "quote" && !!item.originalQuoteCue;
    if (!exact(value, [...keys, "itemId", "placement", ...(historical ? ["review", "seed"] : [])])) return null;
    if (item.kind === "quote") {
      const review = historical ? quoteReview(value.review) : null;
      const seed = historical && uuid(value.seed) ? value.seed : null;
      if (historical && (!review || !seed)) return null;
      const parsed = quotePlacementRequest({ ...common, researchProjectId: item.quote.researchProjectId,
        quoteId: item.quote.researchQuoteId, quoteVersion: item.quote.researchQuoteVersion, placement: value.placement });
      return parsed && (!historical || parsed.request.destination.kind === "selected_words") ? { ...common, action: "place" as const, item, review, seed, target: { kind: "quote" as const, request: parsed.request } } : null;
    }
    const parsed = stillInsertRequest({ ...common, researchProjectId: item.still.researchProjectId,
      itemId: item.still.itemId, itemVersion: item.still.itemVersion, placement: value.placement });
    return parsed && parsed.placement.kind !== "gap" ? { ...common, action: "place" as const, item, review: null, seed: null, target: { kind: "still" as const,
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
  "add_visual_on_selection", "add_waiting_visual", "change_visual_type", "delete_visual", "replace_research_clip",
  "set_visual_range", "swap_ranges", "set_on_camera_framing", "set_on_camera_framing_range", "set_research_still_credit", "move_visual_to_row", "attach_visual_to_words",
]);
const CARD_STASH_KINDS = new Set(["stash_visual", "stash_rows", "insert_stash_visual"]);
const REVISIONED_ROW_KINDS = new Set([
  "add_visual_to_wordless_row", "set_wall_of_text_copy", "move_wordless_visual", "reorder_visual_only", "set_visual_only_hold", "set_visual_only_clip_audio_policy",
  "set_transition_menu", "add_row_transition", "edit_row_transition", "remove_row_transition", "move_music_cue_endpoint", "edit_saved_row_audio", "set_visual_only_audio_match",
  "edit_table_highlights", "edit_presenter_choices", "set_quote_passage_highlight", "rename_visual_placement", "edit_intro_outro",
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
    case "attach_visual_to_words": {
      const keys = ["kind", "blockId", "slotId", "startTokenId", "endTokenId"];
      if (Object.hasOwn(value, "restoreCutaways")) {
        keys.push("restoreCutaways");
        if (!Array.isArray(value.restoreCutaways) || value.restoreCutaways.length > 1000 ||
            !value.restoreCutaways.every(range => record(range) && exact(range, ["startTokenId", "endTokenId"]) &&
              uuid(range.startTokenId) && uuid(range.endTokenId))) return null;
      }
      if (!exact(value, keys) || !uuid(value.blockId) || !uuid(value.slotId) ||
          !uuid(value.startTokenId) || !uuid(value.endTokenId)) return null;
      break;
    }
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
    case "replace_research_clip": {
      const keys = ["kind", "blockId", "slotId", "payloadId", "visualType"];
      if (![value.blockId, value.slotId, value.payloadId].every(uuid)) return null;
      if (value.visualType === "on_camera") {
        if (!exact(value, keys)) return null;
      } else if (!exact(value, [...keys, "newSlotId", "newPayloadId"]) ||
          !uuid(value.newSlotId) || !uuid(value.newPayloadId) ||
          !["onscreen_placeholder", "need_to_find", "visual_undefined", "web_capture"].includes(String(value.visualType))) return null;
      break;
    }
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
    case "set_quote_passage_highlight":
      if (!exact(value, ["kind", "rowId", "payloadId", "overlayId", "enabled"]) ||
          ![value.rowId, value.payloadId, value.overlayId].every(uuid) || typeof value.enabled !== "boolean") return null;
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
    case "edit_intro_outro":
      if (!validIntroOutroCommandV2(value)) return null;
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
    case "set_visual_only_clip_audio_policy":
      if (!validStandaloneClipSoundCommandV2(value)) return null;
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
  Partial<Pick<ResearchClient, "members" | "stills" | "still" | "stillThumbnail" | "quotes" | "quote" | "quoteForReview" | "setQuoteDisplayText" | "setClipLabel" | "matchedClipCues" | "matchedCutTranscript" | "countCandidates" |
    "musicSelections" | "musicSelection" | "musicPlayback" | "audioSelections" | "audioSelection" | "audioPreparationSelection" |
    "placementCatalog" | "plainClip" | "localClipPreview"> & {
    quotePicture(projectId: string, quote: ResearchQuoteRecord): Promise<ResearchQuotePictureV2 | null>;
    quotePassage(projectId: string, quote: ResearchQuoteRecord): Promise<ResearchQuotePassageV2 | null>;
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
  let passage: ResearchQuotePassageV2 | null = null;
  try {
    passage = await catalog.quotePassage?.(researchProjectId, quote) ?? null;
  } catch (error) {
    if (error instanceof ResearchReadError && [401, 403].includes(error.status)) throw error;
    // The toggle can retry evidence discovery when someone asks to highlight.
  }
  return {
    quote: {
      ...(passage ? { passage } : {}),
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

type SavedQuote = Extract<StashResearchItemV2, { kind: "quote" }>;
async function reviewedQuoteSource(catalog: AuthoringResearchCatalog, item: SavedQuote): Promise<ResearchQuoteReviewSourceV2> {
  const saved = item.quote;
  if (!catalog.quoteForReview) throw new ResearchReadError(503, "Quote review is unavailable.");
  const visible = async () => (await catalog.projects()).some(({ id }) => id.toLowerCase() === saved.researchProjectId);
  if (!await visible()) throw new ResearchReadError(403, "Research project forbidden.");
  const current = await catalog.quoteForReview(saved.researchProjectId, saved.researchQuoteId);
  if (!current) {
    if (!await visible()) throw new ResearchReadError(403, "Research project forbidden.");
    return { kind: "removed" };
  }
  if (current.researchProjectId !== saved.researchProjectId || current.sourceId !== saved.researchSourceId ||
      current.itemId !== saved.researchQuoteId || !revision(current.itemVersion) ||
      current.itemVersion < saved.researchQuoteVersion) throw new ResearchReadError(409, "Quote identity or version changed.");
  const quote: AuthorizedResearchQuoteV2 = { ...saved, researchQuoteVersion: current.itemVersion,
    spokenText: /[[\]]/u.test(current.displayText) ? current.text : current.displayText,
    displayText: current.displayText, speakerName: current.speakerName ?? "", speakerTitle: current.speakerTitle ?? "",
    citationText: current.citationText, italicSpan: current.italicSpan };
  delete quote.sourceRemoved;
  delete quote.citationOverridden;
  if (current.citationOverridden) quote.citationOverridden = true;
  return { kind: "found", quote };
}
function quoteReviewProof(authorization: string, timelineProjectId: string, item: SavedQuote, live: ResearchQuoteReviewSourceV2) {
  return createHmac("sha256", authorization).update(JSON.stringify(["quote-review/v1", timelineProjectId,
    item.id, item.originalQuoteCue, item.quote, item.background, live])).digest("hex");
}
async function resolveQuoteTransfer(catalog: AuthoringResearchCatalog, authorization: string, timelineProjectId: string,
  item: SavedQuote, review: QuoteReview) {
  const live = await reviewedQuoteSource(catalog, item);
  if (!matchesProof(review.proof, Buffer.from(quoteReviewProof(authorization, timelineProjectId, item, live), "hex"))) {
    throw new ResearchReadError(409, "Review the current quote again.");
  }
  const resolved = resolveReviewedResearchQuoteV2(item.quote, live, review);
  if (!resolved) throw new ResearchReadError(409, "Choose the reviewed quote wording.");
  if (item.background && (!catalog.retainedQuotePicture || !await catalog.retainedQuotePicture(item.background.picture))) {
    throw new ResearchReadError(404, "Retained quote picture unavailable.");
  }
  return resolved;
}
function quoteReplayIds(seed: string): string[] {
  return Array.from({ length: 32 }, (_, index) => {
    const bytes = createHash("sha256").update("vera/quote-restore/v1\0" + seed.toLowerCase() + "\0" + index).digest().subarray(0, 16);
    bytes[6] = (bytes[6]! & 15) | 64;
    bytes[8] = (bytes[8]! & 63) | 128;
    const h = bytes.toString("hex");
    return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
  });
}
/** Same review boundary as direct/ordinary Sorting, used by the atomic range transaction.
 * The caller has checked Timeline edit permission and supplies the actual saved head.
 */
export async function resolveResearchFollowUpQuote(catalog: AuthoringResearchCatalog, authorization: string,
  projectId: string, document: ScriptDocumentV2, operation: ResearchFollowUpQuoteOperation): Promise<ResolvedFollowUpQuote> {
  const saved = document.stashResearchItems?.find(item => item.id === operation.itemId);
  if (!authorization || document.projectId !== projectId || saved?.kind !== "quote" || !saved.originalQuoteCue)
    throw new ProjectDocumentError("version_conflict", 409);
  try {
    return { resolved: await resolveQuoteTransfer(catalog, authorization, projectId, saved, operation.review),
      ids: quoteReplayIds(operation.seed) };
  } catch (error) {
    if (error instanceof ResearchReadError) {
      if (error.status === 401 || error.status === 403) throw new ProjectAuthError("action_not_allowed", 403);
      if (error.status === 409 || error.status === 404) throw new ProjectDocumentError("version_conflict", 409);
    }
    throw error;
  }
}
function exactOriginalQuoteTarget(document: ScriptDocumentV2, item: SavedQuote, request: ResearchQuotePlacementV2) {
  const cue = item.originalQuoteCue;
  if (!cue || request.destination.kind !== "selected_words" || cue.rowId !== request.rowId ||
      cue.startTokenId !== request.destination.startTokenId || cue.endTokenId !== request.destination.endTokenId) return false;
  const row = document.activeDraft.blocks.find(block => block.id === cue.rowId);
  if (row?.type !== "narration") return false;
  const words = spokenTokensV2(row);
  const start = words.findIndex(word => word.id === cue.startTokenId);
  return start >= 0 && isDeepStrictEqual(words.slice(start, start + cue.tokenIds.length).map(word => word.id), cue.tokenIds);
}

export interface AuthoringResearchAccess {
  catalog: AuthoringResearchCatalog;
  authorizeTimelineProject(projectId: string, action?: "view_document" | "work_beside_script" | "edit_document" | "manage_settings"): Promise<void>;
}

async function prepareQuotePassageHighlight(
  document: ScriptDocumentV2, expectedRevision: number,
  command: Extract<RowEditCommandV2, { kind: "set_quote_passage_highlight" }>,
  catalog: AuthoringResearchCatalog | undefined,
) {
  const result = applyRowEditV2(document, expectedRevision, command);
  if (result.ok || result.diagnostics[0]?.code !== "QUOTE_PASSAGE_EVIDENCE_REQUIRED" ||
      !catalog?.quote || !catalog.quotePassage) return result;
  const candidate = structuredClone(document);
  const row = candidate.activeDraft.blocks.find(block => block.id === command.rowId);
  const box = row?.type === "narration" && row.overlayEvents.find(event => event.id === command.overlayId)?.quoteBox;
  if (!box || !box.researchQuoteUseId || !box.researchProjectId || !box.researchSourceId || !box.researchQuoteVersion) return result;
  const projectId = box.researchProjectId;
  try {
    const quote = await catalog.quote(projectId, box.researchQuoteId);
    // Research binds passage evidence to the quote and source. A later
    // display-text edit does not change that locator or the saved box wording.
    if (quote.researchProjectId !== projectId || quote.itemId !== box.researchQuoteId ||
        quote.sourceId !== box.researchSourceId || quote.itemVersion < box.researchQuoteVersion) return result;
    const passage = await catalog.quotePassage(projectId, quote);
    if (!passage) return result;
    box.passage = passage;
    const prepared = applyRowEditV2(candidate, expectedRevision, command);
    if (prepared.ok) return prepared;
  } catch (error) {
    if (error instanceof ResearchReadError && [401, 403].includes(error.status)) {
      return { ...result, diagnostics: result.diagnostics.map(diagnostic => ({
        ...diagnostic, message: "Research access is required to verify this quote's saved passage.",
      })) };
    }
  }
  return result;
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
type WatchGestureArgs = [document: ScriptDocumentV2, rowId: string, payloadId: string, commandId: string, basis: string];
export type YouTubePresentationHostPort = import("./youtube-presentation-projection.js").PresentationReadPort & {
  beginCapture?: (...args: WatchGestureArgs) => ReturnType<typeof watchAuthoringStatus>;
  captureStatus?: (...args: [...WatchGestureArgs, jobId: string]) => ReturnType<typeof watchAuthoringStatus>;
  finalizeCapture?: (...args: [...WatchGestureArgs, jobId: string, acknowledgeWarnings: boolean]) => Promise<PresentationPins>;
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
  playsMedia = Boolean(defaultResearchMedia || research?.catalog.localClipPreview),
  readReplacementReceipt?: (request: FootageReplacementRequest) =>
    ReturnType<ProjectDocumentService["readFootageReplacementReceipt"]>,
  localActorId?: () => Promise<string>,
  prepareStashWordPlacements?: import("./account-session.js").AccountAuthoring["prepareStashWordPlacements"],
  prompterExports?: PrompterExportStore,
) {
  const replaceFootage = !trustedAccountBrowser || research ? saveFootageReplacement : undefined;
  const resolveTransitionTarget = (document: ScriptDocumentV2) =>
    transitionEvidence?.projectId === document.projectId ? transitionEvidence.resolveTarget?.(document) : undefined;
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

  async function projectGraphicBackground(projectId: string) {
    const response = await projects(new Request(`${origin}/v1/projects/${projectId}/settings`, { headers: { authorization } }));
    if (response.status === 404) return { enabled: true, ...DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE };
    if (!response.ok) throw new Error("Project graphic background settings are unavailable.");
    const { settings } = await response.json() as { settings?: AuthoringProjectSettingsV1 | AuthoringProjectSettingsV2 | null };
    return { enabled: true, ...(settings?.schemaVersion === "authoring-project-settings/v2"
      ? settings.graphicBackgroundAppearance ?? DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE : DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE) };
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
  /** The saved head carries collaboration stamps that the shared editor does
   * not update. Compare all authored content, then recheck the saved receipt. */
  const isSavedScript = (saved: ScriptDocumentV2, document: ScriptDocumentV2) => {
    const content = (script: ScriptDocumentV2) => {
      const authored: Partial<ScriptDocumentV2> = { ...script };
      delete authored.liveHeadSequence;
      delete authored.liveStateVector;
      delete authored.liveContentHash;
      return authored;
    };
    return isDeepStrictEqual(saved, document) ||
      trustedAccountBrowser && isDeepStrictEqual(content(saved), content(document));
  };
  /** The project's own format, as Preview and a first Build use it. */
  async function projectFormat(projectId: string) {
    const response = await projects(new Request(`${origin}/v1/projects/${projectId}/settings`, {
      headers: { authorization },
    }));
    if (!response.ok) throw new ResearchReadError(response.status, "The project settings couldn't be read. Reload the page and try again.");
    const { effective } = await response.json() as { effective: EffectiveProjectSettings };
    return effective;
  }
  /** Prepared build inputs name the rate when this project has them. */
  async function audioFrameRate(media: ResearchMediaConfig, projectId: string) {
    return media.preparedInputs ? researchAudioFrameRate(media, projectId)
      : videoFormatTimeline((await projectFormat(projectId)).videoFormat).frameRate;
  }
  /** What the media worker times sounds against: prepared inputs, or Preview's estimate before there are any. */
  async function audioTiming(media: ResearchMediaConfig, document: ScriptDocumentV2, holdMs: number) {
    if (media.preparedInputs) return { request: { preparedInputs: media.preparedInputs }, timed: (script: ScriptDocumentV2) => script };
    const { videoFormat, narrationPace: pace } = await projectFormat(document.projectId);
    return { timed: estimatedTimingDocumentV2, request: { estimatedTiming: estimatedTimingV2({ document,
      frameRate: videoFormatTimeline(videoFormat).frameRate, visualOnlyStillDurationMs: holdMs,
      wordsPerMinute: pace.source === "measured" && pace.measured ? pace.measured.wordsPerMinute : pace.manualWordsPerMinute }) } };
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
    if (researchMedia?.projectId !== document.projectId) {
      throw new Error("Project sounds are unavailable.");
    }
    await authorizeTimelineProject?.(document.projectId, "edit_document");
    const readHead = () => projects(new Request(`${origin}/v1/projects/${document.projectId}/document`, { headers: { authorization } }));
    const saved = await readHead();
    if (!saved.ok) throw new ResearchReadError(saved.status, "The saved script is unavailable.");
    const head = await saved.json() as DocumentView;
    if (!isSavedScript(head.document, document)) {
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
    const { request: timing, timed } = await audioTiming(researchMedia, head.document, holdMs);
    const inputs: unknown = JSON.parse((await runResearchMediaWorker(researchMedia, {
      action: "music_settings_inputs", ...timing, document: head.document, holdMs, lowDb,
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
    return { inputs, timed, assertCurrent };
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
    const schemaModule = request.method === "GET" ? SCHEMA_MODULES.get(url.pathname) : undefined;
    if (schemaModule) {
      return new Response(schemaModule(), {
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
    const imageRoute = presenterImageRoute(path, request.method) ?? introOutroRoute(path, request.method);
    const presenterMedia = isPresenterMediaRoute(path, request.method);
    const presenterVideo = isNativePresenterVideo(request, path, origin);
    const countdownRoute = isCountdownBrowserRoute(path, request.method);
    const visualHoldDefault = request.method === "GET" ? VISUAL_HOLD_DEFAULT.exec(path) : null;
    const stillRoute = RESEARCH_STILLS.exec(path);
    const quoteRoute = RESEARCH_QUOTES.exec(path);
    const musicRoute = RESEARCH_MUSIC.exec(path);
    const audioRoute = RESEARCH_AUDIO.exec(path);
    const quotePictureRoute = RESEARCH_QUOTE_PICTURE.exec(path);
    const quotePictureRevision = url.searchParams.get("revision");
    const quotePictureQuery = quotePictureRoute && (!url.search ||
      url.searchParams.size === 1 && uuid(quotePictureRevision));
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
    const isPageAuthoring = /^\/projects\/[0-9a-f-]{36}\/document\/page-authoring\/(?:compare|operations|acquire|job|preview|current|saved-page|article-presentation|article-raster)$/iu.test(path) && request.method === "POST";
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
    const resolveCheckRoute = isResolveCheckBrowserRoute(path, request.method);
    const presenterTakes = isPresenterTakesRead(path, request.method) && request.body === null;
    const presenterImport = isPresenterImportRoute(path, request.method);
    const allowed = resolveCheckRoute || presenterTakes || speechRoute || isDictionaryBrowserRoute(path, request.method) || countdownRoute || imageRoute || presenterMedia || presenterImport || researchRange || isPageAuthoring || historyRoute || restoreRoute || (accountRoute ? ["GET", "PATCH", "POST"].includes(request.method) : path === "/projects" ? request.method === "POST" :
      (route && (request.method === "GET" || (route[1] === "/settings" && request.method === "PATCH") ||
        route[1] !== "/quote-template-options" && request.method === (route[1] ? "PUT" : "PATCH"))) ||
      visualHoldDefault || localFileRoute || (musicWarnings && request.method === "GET") ||
      (PRESENTER_RECORDINGS.test(path) && request.method === "GET" && request.body === null) ||
      (PRESENTER_EDIT_PREVIEW.test(path) && request.method === "POST") ||
      ((BUILD_DISPLAY.test(path) || RESOLVE_INVENTORY.test(path)) && request.method === "GET" && request.body === null) ||
      (researchRoute && request.method === "GET" && request.body === null));
    if ((!allowed && !isProblemReport && !startsSession && !isCommand && !isVisualCommand && !isVisualPreview &&
        !isScriptPreview && !isResearchMedia && !isResearchLibraryMedia && !isPriorUse && !isResearchOverlap && !isResearchReplace && !isResearchReplaceUndo && !isYouTubePresentation && !isTrim && !isTrimTiming &&
        !isProjection && !isPrompterExport && !isResearchInsert && !isResearchClipAudio && !isResearchClipAudioPrepare && !isResearchAudio && !isStillInsert && !isQuoteInsert &&
        !isResearchStash && !isQuoteBoxEdit && !isQuoteDisplayDefault && !isResearchLabel && !isSortingTrial && !isExtrasOperation) ||
        (clipPictureRoute || stillRoute || quoteRoute || musicRoute || audioRoute ? researchNumber === null :
          quotePictureRoute ? !quotePictureQuery : url.search && !historyRoute && !presenterMedia && !isSettingsBrowserRead(path, request.method) && !presenterTakes)) {
      return isPrompterExport ? prompterReply({ error: "not_found" }, 404) :
        Response.json({ error: "not_found" }, { status: 404 });
    }

    // Cross-origin browser code cannot set this header without a successful
    // CORS preflight. Fetch Metadata also excludes other sites and local ports.
    if (!presenterVideo && !sameOriginBrowser(request)) {
      return isPrompterExport ? prompterReply({ error: "same_origin_required" }, 403) :
        Response.json({ error: "same_origin_required" }, { status: 403 });
    }
    if (startsSession && matchesProof(request.headers.get("x-vera-launch"), launchProof)) {
      return Response.json({ sessionProof: browserProof.toString("hex") });
    }
    if (presenterVideo ? !permitsPresenterVideo(request, authorization, origin) :
      !trustedAccountBrowser && (startsSession || !matchesProof(request.headers.get("x-vera-session"), browserProof))) {
      return isPrompterExport ? prompterReply({ error: "authoring_browser_required" }, 401) :
        Response.json({ error: "authoring_browser_required" }, { status: 401 });
    }
    if (resolveCheckRoute) {
      if (request.body !== null) return Response.json({ error: "invalid_request" }, { status: 400 });
      return await projects(new Request(origin + "/v1" + path, { method: "POST",
        headers: { authorization }, signal: request.signal }));
    }
    if (localFileRoute) return await localFiles(request, path);
    if (restoreRoute && !trustedAccountBrowser) {
      // Local enrollment is not a live write session. Do not accept a browser
      // supplied live basis or session; the API applies the durable room guard.
      if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
        return Response.json({ error: "invalid_request" }, { status: 400 });
      const body: unknown = await request.clone().json().catch(() => null);
      if (!record(body) || !exact(body, ["expectedRevision", "clientMutationId"]) ||
          !Number.isSafeInteger(body.expectedRevision) || Number(body.expectedRevision) < 0 ||
          !uuid(body.clientMutationId))
        return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    if (trustedAccountBrowser) {
      // Even pure command previews must check current membership before computing edits.
      const mutates = request.method !== "GET" && !isProjection && !isPrompterExport && !isVisualPreview;
      if (startsSession) return Response.json({ error: "not_found" }, { status: 404 });
      if (mutates && (isCommand || isVisualCommand || isExtrasOperation || isSortingTrial ||
          isYouTubePresentation || isResearchInsert || isResearchClipAudio || isResearchClipAudioPrepare || isResearchAudio || isStillInsert || isQuoteInsert || isQuoteBoxEdit || isQuoteDisplayDefault || isResearchLabel)) {
        const body = await request.clone().json().catch(() => null) as { document?: { projectId?: string }; timelineProjectId?: string } | null;
        const projectId = sortingRoute?.[1] ?? /\/projects\/([^/]+)/u.exec(path)?.[1] ??
          body?.document?.projectId ?? body?.timelineProjectId;
        if (!uuid(projectId)) return Response.json({ error: "invalid_request" }, { status: 400 });
        const access = await projects(new Request(`${origin}/v1/projects/${projectId}/access`, { headers: { authorization } }));
        if (!access.ok) return access;
        const { role } = await access.json() as { role: string };
        if (role !== "producer" && role !== "editor") return Response.json({ error: "action_not_allowed" }, { status: 403 });
      }
    }
    if (speechRoute) {
      const as = (target: string) => new Request(origin + target, { headers: { authorization } });
      return await handlePreview(request, path, speech.narration, (target) => projects(as(target)), (target) => speech.readSaved(as(target)));
    }
    if (visualHoldDefault) {
      try {
        return Response.json({ milliseconds: await projectVisualHoldMs(visualHoldDefault[1]!) });
      } catch {
        return Response.json({ error: "visual_hold_default_unavailable" }, { status: 503 });
      }
    }
    if (isExtrasOperation && request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    if (isScriptPreview) return preview ? preview.command(request) : researchResponse(404, { error: "preview_unconfigured" });
    if (researchRange) {
      const credentials = research?.catalog.clipAudioCredentials;
      const response = await handleResearchRange(request, path, { origin, authorization, projects, media: researchMedia,
        authorizeEdit: authorizeTimelineProject && ((projectId) => authorizeTimelineProject(projectId, "edit_document")),
        ...(credentials && researchMedia?.exportRoot && {
          acquireTimedCut: (pin, signal) => acquireConfirmedTimedFootage(credentials, pin, signal),
        }),
        saveUndo: saveFootageReplacement,
        signUndo: (...basis) => footageUndoProof(...basis).toString("hex"),
        verifyUndo: (proof, ...basis) => matchesProof(proof, footageUndoProof(...basis)) });
      if (request.method === "POST" && response.ok && !/\/(?:preview|prepare)$/u.test(path)) lastSplit = null;
      return response;
    }
    if (isResearchLibraryMedia) {
      if (!research) return researchResponse(503, { error: "research_unavailable" });
      return handleResearchLibraryMedia(request, research, researchMedia);
    }
    if (isResearchMedia) {
      if (!research) return researchResponse(404, { error: "research_media_unconfigured" });
      try {
        return await handleResearchMedia(request, researchMedia, research, projects, authorization, youtubePresentation, speech?.narration);
      } catch (error) {
        request.signal.throwIfAborted();
        if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
        if (error instanceof ResearchReadError && [401, 403, 404].includes(error.status)) {
          return researchResponse(403, { error: "research_project_forbidden" });
        }
        return researchResponse(503, { error: "research_media_unavailable" });
      }
    }
    if (isPriorUse) return await handleResearchClipPriorUse(request, research, readSavedHead, authorization);
    if (isResearchOverlap) {
      if (!research) return researchResponse(503, { error: "research_unavailable" });
      // Trimmed occurrences require read-only verification of the exact pinned cut and offset.
      return await handleResearchFootageOverlap(request, research, readSavedHead, authorization, researchMedia);
    }
    if (isResearchReplace || isResearchReplaceUndo) {
      const body: unknown = await request.json().catch(() => null);
      const common = ["timelineProjectId", "expectedRevision", "expectedDigest", "clientMutationId"];
      if (!record(body) || !uuid(body.timelineProjectId) || !uuid(body.clientMutationId) ||
        typeof body.expectedDigest !== "string" || !SAVED_DIGEST.test(body.expectedDigest) ||
        typeof body.expectedRevision !== "number" || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0) {
        return researchResponse(400, { error: "invalid_research_replacement" });
      }
      if (researchMedia?.projectId !== body.timelineProjectId) {
        return researchResponse(404, { error: "Verified Library media is unavailable for this script." });
      }
      const projectId = body.timelineProjectId;
      const basis = { clientMutationId: body.clientMutationId, expectedRevision: body.expectedRevision,
        expectedDigest: body.expectedDigest };
      try {
        if (isResearchReplaceUndo) {
          if (!exact(body, [...common, "originalRevision", "undoProof"]) ||
              typeof body.originalRevision !== "number" || !Number.isSafeInteger(body.originalRevision) ||
              body.originalRevision < 0 || body.originalRevision >= body.expectedRevision ||
              typeof body.undoProof !== "string" ||
              !matchesProof(body.undoProof, footageUndoProof(projectId, body.originalRevision, body.expectedDigest))) {
            return researchResponse(409, { error: "This Undo no longer matches the saved replacement." });
          }
          if (!replaceFootage) return researchResponse(503, { error: "Footage save is unavailable." });
          const saved = await replaceFootage(projectId, {
            ...basis, edit: { kind: "undo", originalRevision: body.originalRevision },
          });
          lastSplit = null;
          return researchResponse(200, saved);
        }
        if (!exact(body, [...common, "expectedRowEditRevision", "researchProjectId", "clipId", "clipVersion", "target"]) ||
            !uuid(body.researchProjectId) || !uuid(body.clipId) ||
            ![body.expectedRowEditRevision, body.clipVersion].every((version) =>
              typeof version === "number" && Number.isSafeInteger(version) && version >= 0) ||
            body.clipVersion === 0 || !record(body.target) ||
            !exact(body.target, ["rowId", "rowVersion", "placementId", "payloadId"]) ||
            !uuid(body.target.rowId) || !uuid(body.target.placementId) || !uuid(body.target.payloadId) ||
            typeof body.target.rowVersion !== "number" || !Number.isSafeInteger(body.target.rowVersion) || body.target.rowVersion < 0) {
          return researchResponse(400, { error: "invalid_research_replacement" });
        }
        if (!research) return researchResponse(503, { error: "Research is unavailable." });
        await research.authorizeTimelineProject(projectId, "edit_document");
        if (!replaceFootage) return researchResponse(503, { error: "Footage save is unavailable." });
        const replacement = body as unknown as FootageReplacementRequest;
        const confirm = (saved: Awaited<ReturnType<typeof replaceFootage>>) => researchResponse(200, { ...saved,
          undoProof: footageUndoProof(projectId, basis.expectedRevision, saved.digest).toString("hex"),
        });
        const prior = await readReplacementReceipt?.(replacement);
        if (prior) return confirm(prior);
        const verified = await prepareResearchReplacement(replacement, researchMedia, research,
          () => projects(new Request(`${origin}/v1/projects/${projectId}/document`, { headers: { authorization } })),
          () => projectVisualHoldMs(projectId));
        if (verified instanceof Response) {
          // A concurrent delivery may have saved after the first receipt lookup.
          const concurrent = verified.status === 409 && await readReplacementReceipt?.(replacement);
          return concurrent ? confirm(concurrent) : verified;
        }
        const saved = await replaceFootage(projectId, { ...basis, edit: { kind: "replace", request: replacement, verified } });
        lastSplit = null;
        return confirm(saved);
      } catch (error) {
        if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
        if (error instanceof ProjectDocumentError) return researchResponse(error.status, {
          error: error.status === 409 ? "The saved script changed. Reopen it before replacing footage." : error.code,
        });
        if (error instanceof ResearchReadError && [401, 403].includes(error.status)) {
          return researchResponse(403, { error: "You no longer have access to this Library clip." });
        }
        return researchResponse(422, { error: "Verified media for this Library clip is unavailable." });
      }
    }
    if (isYouTubePresentation) {
      const body: unknown = await request.json().catch(() => null);
      if (!record(body) || !exact(body, ["timelineProjectId", "expectedRevision", "expectedDigest",
        "expectedRowEditRevision", "clientMutationId", "command", ...(Object.hasOwn(body, "history") ? ["history"] : []), ...(Object.hasOwn(body, "acquisition") ? ["acquisition"] : [])]) || !uuid(body.timelineProjectId) ||
        !uuid(body.clientMutationId) || !revision(body.expectedRevision) || !revision(body.expectedRowEditRevision) ||
        typeof body.expectedDigest !== "string" || !SAVED_DIGEST.test(body.expectedDigest) ||
        !validYouTubePresentationCommandV2(body.command) || !uuid(body.command.rowId) || !uuid(body.command.payloadId)) {
        return researchResponse(400, { error: "invalid_youtube_presentation" });
      }
      if (!authorizeTimelineProject || !youtubePresentation) return researchResponse(503, { error: "youtube_presentation_unavailable" });
      const projectId = body.timelineProjectId;
      const command = body.command;
      const history = body.history;
      if (Object.hasOwn(body, "history") && (!record(history) || !exact(history, ["originalMutationId", "originalCommand"]) ||
          !uuid(history.originalMutationId) || !validYouTubePresentationCommandV2(history.originalCommand) ||
          history.originalCommand.rowId !== command.rowId || history.originalCommand.payloadId !== command.payloadId ||
          history.originalCommand.edit.kind !== command.edit.kind ||
          (command.edit.kind !== "set_authored" && command.edit.kind !== "set_narration_authored"))) {
        return researchResponse(400, { error: "invalid_youtube_presentation" });
      }
      const acquisition = body.acquisition;
      if (acquisition !== undefined && (!record(acquisition) ||
          !(acquisition.kind === "begin" && exact(acquisition, ["kind"]) ||
            acquisition.kind === "status" && exact(acquisition, ["kind", "jobId"]) && uuid(acquisition.jobId) ||
            acquisition.kind === "finalize" && exact(acquisition, ["kind", "jobId", "acknowledgeWarnings"]) &&
              uuid(acquisition.jobId) && typeof acquisition.acknowledgeWarnings === "boolean") ||
          command.edit.kind !== "set_enabled" || !command.edit.enabled)) {
        return researchResponse(400, { error: "invalid_youtube_acquisition" });
      }
      const read = () => projects(new Request(`${origin}/v1/projects/${projectId}/document`, { headers: { authorization } }));
      const stale = () => researchResponse(409, { error: "youtube_presentation_stale" });
      const matches = (head: unknown): head is DocumentView => record(head) && head.projectId === projectId &&
        head.revision === body.expectedRevision && head.digest === body.expectedDigest &&
        validateScriptDocumentV2(head.document).valid &&
        (head.document as ScriptDocumentV2).projectId === projectId &&
        ((head.document as ScriptDocumentV2).rowEditRevision ?? 0) === body.expectedRowEditRevision;
      try {
        await authorizeTimelineProject(projectId, "edit_document");
        const saved = await read();
        if (!saved.ok) return saved;
        const head: unknown = await saved.json();
        if (!matches(head)) return stale();
        const owner = presentationOwner(head.document, command.rowId, command.payloadId);
        if (!owner || owner.row.version !== command.expectedRowVersion ||
            (owner.sequence?.version ?? null) !== command.expectedSequenceVersion ||
            (owner.slot?.version ?? null) !== command.expectedSlotVersion) return stale();
        let evidence: TrustedYouTubePresentationV2 | undefined;
        if (command.edit.kind !== "set_enabled" || command.edit.enabled) {
          if (!research || !researchMedia || researchMedia.projectId !== projectId || owner.payload.pictureKind !== "clip" ||
              !owner.frameBinding || !owner.selectedSourceRange) {
            return researchResponse(422, { error: "youtube_presentation_evidence_unavailable" });
          }
          const existing = owner.payload.youtubePresentation;
          // Verify the current Research clip and binding before any acquisition,
          // including status and finalize. No provider URL or pin comes from JSON.
          const { timing, durationSeconds } = await readYouTubePresentationEvidence(research, researchMedia, head.document,
            command.rowId, command.payloadId, request.signal);
          if (timing.status !== "word" && (!(typeof durationSeconds === "number" && Number.isFinite(durationSeconds) && durationSeconds > 0) ||
              (timing.status === "unavailable" && ["unbound_range", "invalid_range"].includes(timing.reason)))) {
            return researchResponse(422, { error: "youtube_presentation_evidence_unavailable" });
          }
          let pins: PresentationPins | undefined = existing ?? await youtubePresentation.selectedPins?.(head.document, command.rowId, command.payloadId);
          if (record(acquisition)) {
            if (existing?.enabled) return stale();
            await authorizeTimelineProject(projectId, "edit_document");
            const current = await read();
            if (!current.ok) return current;
            if (!matches(await current.json())) return stale();
            request.signal.throwIfAborted();
            const args: WatchGestureArgs = [head.document, command.rowId, command.payloadId, body.clientMutationId,
              `${body.expectedRevision}:${body.expectedDigest}:${body.expectedRowEditRevision}:${command.rowId}:${command.expectedRowVersion}:${command.expectedSequenceVersion}:${command.expectedSlotVersion}`];
            if (acquisition.kind === "begin" && pins) return researchResponse(200, { status: "reusable" });
            if (!youtubePresentation.watchCaptureEnabled)
              return researchResponse(422, { error: "youtube_capture_disabled" });
            if (acquisition.kind === "begin" || acquisition.kind === "status") {
              const observation = acquisition.kind === "begin" ?
                await youtubePresentation.beginCapture?.(...args) :
                await youtubePresentation.captureStatus?.(...args, acquisition.jobId as string);
              if (!observation) return researchResponse(422, { error: "youtube_capture_unavailable" });
              // Polling can include a warning preview: recheck both authorities
              // and the exact head before returning candidate bytes.
              await authorizeTimelineProject(projectId, "edit_document");
              await readYouTubePresentationEvidence(research, researchMedia, head.document,
                command.rowId, command.payloadId, request.signal);
              const latest = await read();
              if (!latest.ok) return latest;
              if (!matches(await latest.json())) return stale();
              request.signal.throwIfAborted();
              return researchResponse(200, observation);
            }
            if (acquisition.kind === "finalize" && youtubePresentation.finalizeCapture && !existing) {
              pins = await youtubePresentation.finalizeCapture(...args, acquisition.jobId as string,
                acquisition.acknowledgeWarnings === true);
              // The worker candidate and the selection write are separate
              // from the script CAS; recheck Research authority before saving.
              await readYouTubePresentationEvidence(research, researchMedia, head.document,
                command.rowId, command.payloadId, request.signal);
            } else return researchResponse(422, { error: "youtube_capture_unavailable" });
          }
          if (!pins) return researchResponse(422, { error: "youtube_presentation_selection_unavailable" });
          let measurements: PresentationMeasurements | undefined;
          if (command.edit.kind === "set_enabled") {
            // Re-enabling reads the pinned revision, including pages saved before measurements were copied into the script.
            measurements = await youtubePresentation.readMeasurements?.(head.document, command.payloadId, pins.capture);
            if (!measurements) {
              const selected = existing ? await youtubePresentation.selectedPins?.(head.document, command.rowId, command.payloadId) : pins;
              if (selected?.capture.captureId === pins.capture.captureId && selected.capture.revisionId === pins.capture.revisionId &&
                  selected.capture.rasterDigest === pins.capture.rasterDigest) measurements = selected;
            }
          }
          evidence = { documentId: head.document.id, rowEditRevision: body.expectedRowEditRevision,
            rowId: command.rowId, payloadId: command.payloadId, rowVersion: owner.row.version,
            sequenceVersion: owner.sequence?.version ?? null, slotVersion: owner.slot?.version ?? null,
            researchClip: owner.researchClip, frameBinding: owner.frameBinding,
            selectedSourceRange: owner.selectedSourceRange, capture: pins.capture, template: pins.template,
            ...(measurements?.measuredPlayer ? { measuredPlayer: measurements.measuredPlayer } : {}),
            ...(measurements?.measuredComment ? { measuredComment: measurements.measuredComment } : {}), timing };
        }
        await authorizeTimelineProject(projectId, "edit_document");
        const latest = await read();
        if (!latest.ok) return latest;
        if (!matches(await latest.json())) return stale();
        request.signal.throwIfAborted();
        const result = await youtubePresentation.save(projectId, {
          expectedRevision: body.expectedRevision, expectedDigest: body.expectedDigest,
          expectedRowEditRevision: body.expectedRowEditRevision, clientMutationId: body.clientMutationId,
          command, ...(evidence ? { evidence } : {}),
          ...(record(history) && uuid(history.originalMutationId) && validYouTubePresentationCommandV2(history.originalCommand)
            ? { history: { originalMutationId: history.originalMutationId, originalCommand: history.originalCommand } } : {}),
        });
        lastSplit = null;
        return researchResponse(200, result);
      } catch (error) {
        if (error instanceof ProjectAuthError || error instanceof ProjectDocumentError) {
          return researchResponse(error.status, { error: error.code });
        }
        if (error instanceof CaptureServiceError) return researchResponse(error.status, { error: error.code });
        if (error instanceof ResearchReadError) return researchResponse(error.status === 401 ? 403 : error.status, { error: "youtube_presentation_evidence_unavailable" });
        return researchResponse(422, { error: "youtube_presentation_evidence_unavailable" });
      }
    }
    if (isTrim || isTrimTiming) {
      let body: unknown;
      try { body = await request.json(); } catch { body = null; }
      if (!record(body) || !exact(body, ["timelineProjectId", "expectedRevision", "expectedDigest",
        "expectedRowEditRevision", isTrim ? "command" : Object.hasOwn(body, "payloadId") ? "payloadId" : "clipRowId"]) ||
        !uuid(body.timelineProjectId) || !Number.isSafeInteger(body.expectedRevision) ||
        (body.expectedRevision as number) < 0 || typeof body.expectedDigest !== "string" ||
        !SAVED_DIGEST.test(body.expectedDigest) || !Number.isSafeInteger(body.expectedRowEditRevision) ||
        (body.expectedRowEditRevision as number) < 0 ||
        (isTrim ? !trimCommand(body.command) : !uuid(body.payloadId ?? body.clipRowId))) {
        return researchResponse(400, { error: "invalid_research_trim" });
      }
      if (!authorizeTimelineProject) return researchResponse(503, { error: "timeline_authorization_unavailable" });
      try {
        const projectId = body.timelineProjectId;
        await authorizeTimelineProject(projectId, isTrim ? "edit_document" : "view_document");
        const saved = await projects(new Request(`${origin}/v1/projects/${projectId}/document`, {
          headers: { authorization },
        }));
        if (!saved.ok) return researchResponse([401, 403, 404].includes(saved.status) ? saved.status : 503,
          { error: "saved_script_unavailable" });
        const head: unknown = await saved.json();
        if (!record(head) || head.projectId !== projectId || !validateScriptDocumentV2(head.document).valid ||
            (head.document as ScriptDocumentV2).projectId !== projectId) {
          return researchResponse(503, { error: "saved_script_unavailable" });
        }
        const document = head.document as ScriptDocumentV2;
        if (head.revision !== body.expectedRevision || head.digest !== body.expectedDigest ||
            (document.rowEditRevision ?? 0) !== body.expectedRowEditRevision) {
          return researchResponse(409, { error: "research_trim_stale" });
        }
        const command = body.command as TrimCommand;
        const payloadId = isTrim ? command.payloadId : body.payloadId;
        const clip = typeof payloadId === "string"
          ? findPrimaryResearchOwnerV2(document, payloadId)?.payload
          : occurrence(document, isTrim ? command.clipRowId! : body.clipRowId as string);
        if (!clip?.researchClip) return researchResponse(404, { error: "research_occurrence_unavailable" });
        if (isTrim) {
          const result = applyRowEditV2(document, body.expectedRowEditRevision, command);
          if (result.ok) lastSplit = null;
          // The caller saves with the same original revision via the normal
          // authorized document PUT; a concurrent writer cannot be overwritten.
          return researchResponse(200, result);
        }
        if (!research?.catalog.matchedClipCues) return researchResponse(200, { cues: null });
        const pin = transcriptResearchClipV2(clip.researchClip);
        if (!pin) return researchResponse(200, { cues: null });
        const visible = await research.catalog.projects();
        if (!visible.some(p => p.id === pin.researchProjectId)) return researchResponse(403, { error: "research_project_forbidden" });
        const cues = await research.catalog.matchedClipCues(pin);
        // A read can outlive the head or its membership. Do not publish timing
        // for an occurrence the current principal can no longer inspect.
        const latest = await projects(new Request(`${origin}/v1/projects/${projectId}/document`, {
          headers: { authorization },
        }));
        if (!latest.ok) return researchResponse([401, 403, 404].includes(latest.status) ? latest.status : 503,
          { error: "saved_script_unavailable" });
        const current: unknown = await latest.json();
        if (!record(current) || current.projectId !== projectId ||
            current.revision !== head.revision || current.digest !== head.digest) {
          return researchResponse(409, { error: "research_trim_stale" });
        }
        return researchResponse(200, { cues });
      } catch (error) {
        if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
        if (error instanceof ResearchReadError && [401, 403].includes(error.status)) {
          return researchResponse(403, { error: "research_project_forbidden" });
        }
        return isTrimTiming ? researchResponse(200, { cues: null }) :
          researchResponse(503, { error: "research_trim_unavailable" });
      }
    }
    if (isSortingTrial) {
      let body: unknown;
      try { body = await request.json(); } catch { body = null; }
      const legacy = record(body) && exact(body, ["expectedRevision", "expectedDigest", "moves", "action"]);
      const current = record(body) && (exact(body, ["expectedRevision", "expectedDigest", "operations", "action"]) ||
        exact(body, ["expectedRevision", "expectedDigest", "operations", "action", "outcome"]));
      const withinBodyLimit = !!body && record(body) && JSON.stringify(body).length <= 5_000_000;
      const operationList: unknown[] | null = record(body) && Array.isArray(body.operations) ? body.operations : null;
      const withinOperationLimit = !!operationList && operationList.length <= 1000 &&
        operationList.reduce<number>((count, item) => count + (record(item) && item.kind === "batch" && Array.isArray(item.operations)
          ? item.operations.length : 1), 0) <= 1000;
      if (!record(body) || (!legacy && !current) ||
          !Number.isSafeInteger(body.expectedRevision) || (body.expectedRevision as number) < 0 ||
          typeof body.expectedDigest !== "string" || !SAVED_DIGEST.test(body.expectedDigest) ||
          !["preview", "accept", "discard"].includes(body.action as string) ||
          (legacy ? !Array.isArray(body.moves) || body.moves.length > 1000 || !body.moves.every(sortingMove) :
            !withinBodyLimit || !withinOperationLimit ||
            !operationList || !operationList.every((item) => sortingOperation(item) !== null) ||
            body.action === "accept" && Object.hasOwn(body, "outcome") &&
              !["all", "edits_only", "sorting_only"].includes(body.outcome as string) ||
            body.action !== "accept" && Object.hasOwn(body, "outcome")) ||
          !withinBodyLimit) {
        return researchResponse(400, { error: "invalid_sorting_trial" });
      }
      try {
        // Rebuild from the exact authorized saved head every time; browser
        // commands cannot replace content and trial requests never write.
        const projectId = sortingRoute[1]!;
        const saved = await projects(new Request(`${origin}/v1/projects/${projectId}/document`, {
          method: "GET", headers: { authorization },
        }));
        if (!saved.ok) {
          return researchResponse([401, 403, 404].includes(saved.status) ? saved.status : 503,
            { error: "saved_script_unavailable" });
        }
        const head: unknown = await saved.json();
        if (!record(head) || head.projectId !== projectId ||
            !validateScriptDocumentV2(head.document).valid ||
            (head.document as ScriptDocumentV2).projectId !== projectId) {
          return researchResponse(503, { error: "saved_script_unavailable" });
        }
        if (head.revision !== body.expectedRevision || head.digest !== body.expectedDigest) {
          return researchResponse(409, { ok: false, diagnostics: [{
            code: "SORTING_BASELINE_CHANGED", jsonPath: "/activeDraft",
            message: "The saved script changed. Discard this trial and reload before sorting again.",
          }] });
        }
        const baseline = head.document as ScriptDocumentV2;
        const operations: SortingOperation[] = legacy
          ? (body.moves as unknown[]).map((move) => ({ kind: "command", command: move as RowEditCommandV2 }))
          : body.operations as SortingOperation[];
        const flat = operations.flatMap((item) => item.kind === "batch" ? item.operations : [item]);
        const needsProjectHold = flat.some((item) => item.kind === "visual"
          ? item.command.kind === "move_visual_to_row"
          : item.kind === "command" && ["add_visual_to_wordless_row", "move_wordless_visual"].includes(item.command.kind));
        const projectHoldMs = needsProjectHold ? await projectVisualHoldMs(projectId) : LEGACY_VISUAL_HOLD_MS;
        const trial = createSortingTrialV2(baseline, projectHoldMs);
        const maxOperations = (items: SortingOperation[]): number => items.reduce((count, item) =>
          count + (item.kind === "batch" ? item.operations.length : 1), 0);
        if (maxOperations(operations) > 1000) return researchResponse(400, { error: "invalid_sorting_trial" });
        let placementCounts: RowEditResultV2["placementCounts"];
        const apply = async (item: SortingOperation): Promise<RowEditResultV2 | null> => {
          if (item.kind === "batch") {
            for (const nested of item.operations) {
              const result = await apply(nested);
              if (result && !result.ok) return result;
            }
            return null;
          }
          if (item.kind === "undo") return trial.undo();
          if (item.kind === "restore_quote") {
            if (!research) throw new ResearchReadError(503, "Research unavailable.");
            await research.authorizeTimelineProject(projectId, "edit_document");
            const doc = trial.document;
            const saved = doc.stashResearchItems?.find(candidate => candidate.id === item.itemId);
            if (saved?.kind !== "quote" || !saved.originalQuoteCue) throw new ResearchReadError(409, "Saved quote changed.");
            const parsed = quotePlacementRequest({ timelineProjectId: projectId, document: doc,
              expectedDocumentRevision: doc.rowEditRevision ?? 0, researchProjectId: saved.quote.researchProjectId,
              quoteId: saved.quote.researchQuoteId, quoteVersion: saved.quote.researchQuoteVersion, placement: item.placement });
            if (!parsed || parsed.request.destination.kind !== "selected_words") throw new ResearchReadError(409, "Choose spoken words.");
            const resolved = await resolveQuoteTransfer(research.catalog, authorization, projectId, saved, item.review);
            return trial.applyReviewedQuote({ kind: "reviewed_quote", itemId: saved.id, request: parsed.request,
              resolved, ids: quoteReplayIds(item.seed) });
          }
          const result = item.kind === "visual"
            ? trial.applyVisual(item.command, item.expectedSequenceVersion)
            : trial.apply(item.command);
          if (result.ok) placementCounts = result.placementCounts;
          return result;
        };
        if (body.action === "discard" && flat.some(item => item.kind === "restore_quote")) {
          return researchResponse(200, { ...trial.discard(baseline), changed: false, movedRowIds: [],
            projection: projectPrimarySequenceV2(baseline) });
        }
        for (const operation of operations) {
          const result = await apply(operation);
          if (result && !result.ok) return researchResponse(200, { ...result, document: baseline });
        }
        if (body.action === "preview") {
          const document = trial.preview();
          return researchResponse(200, { ok: true, document, movedRowIds: trial.movedRowIds,
            undoDepth: trial.undoDepth, projection: projectPrimarySequenceV2(document),
            ...(placementCounts ? { placementCounts } : {}) });
        }
        if (body.action === "discard") {
          const result = trial.discard(baseline);
          return researchResponse(200, { ...result, changed: false, movedRowIds: [],
            projection: projectPrimarySequenceV2(baseline) });
        }
        // The normal authorized document PUT still uses the original revision.
        const outcome = body.outcome as "all" | "edits_only" | "sorting_only" | undefined;
        const { stashWordPlacements, ...accepted } = trial.accept(baseline, outcome ?? (legacy ? "sorting_only" : "all"));
        if (accepted.ok && accepted.changed && stashWordPlacements?.length) {
          await prepareStashWordPlacements?.(projectId, request.headers.get("x-vera-write-session") || undefined, stashWordPlacements);
        }
        return researchResponse(200, accepted);
      } catch (error) {
        if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
        if (error instanceof ResearchReadError) return researchQuoteError(error);
        return researchResponse(503, { error: "sorting_trial_unavailable" });
      }
    }
    if (isPrompterExport) {
      // Never accept a client-supplied document. The project API owns current
      // saved-head reads, pending-collaboration flush and view_document permission.
      let body: unknown;
      try {
        if (!/^application\/json(?:\s*;|\s*$)/iu.test(request.headers.get("content-type") ?? "")) {
          return prompterReply({ error: "invalid_prompter_export" }, 400);
        }
        body = await request.json();
      } catch {
        return prompterReply({ error: "invalid_prompter_export" }, 400);
      }
      const pickupsOnly = record(body) && Object.hasOwn(body, "pickups");
      const make = record(body) && body.make === true;
      const hasCreationId = record(body) && make && Object.hasOwn(body, "creationId");
      if (!record(body) ||
          !exact(body, ["expectedRevision", "expectedDigest", ...(Object.hasOwn(body, "settings") ? ["settings"] : []),
            ...(pickupsOnly ? ["pickups"] : []), ...(make ? ["make"] : []), ...(hasCreationId ? ["creationId"] : [])]) ||
          hasCreationId && (typeof body.creationId !== "string" ||
            !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(body.creationId)) ||
          !Number.isSafeInteger(body.expectedRevision) || (body.expectedRevision as number) < 0 ||
          typeof body.expectedDigest !== "string" || !SAVED_DIGEST.test(body.expectedDigest)) {
        return prompterReply({ error: "invalid_prompter_export" }, 400);
      }
      const requestedSettings = body.settings;
      const pickups = pickupsOnly ? pickupSettings(requestedSettings, body.pickups) : undefined;
      if (pickups === null) return prompterReply({ error: "invalid_prompter_export" }, 400);
      if (requestedSettings !== undefined && !isPrompterExportSettings(requestedSettings)) {
        return prompterReply({ error: "invalid_prompter_export" }, 400);
      }
      const settings = requestedSettings ?? { includeSectionNavigation: false, includeBeatNumbers: false };
      try {
        const projectId = prompterRoute[1]!;
        const creationId = hasCreationId ? body.creationId as string : randomUUID();
        if (hasCreationId) {
          const previous = await prompterExports?.replay(projectId, creationId);
          if (previous) return savedPrompterReply(previous);
        }
        const read = (part: string) => projects(new Request(`${origin}/v1/projects/${prompterRoute[1]}/${part}`, {
          method: "GET", headers: { authorization },
        }));
        // Preserve permission/not-found status without reflecting project API errors.
        const refused = (response: Response) => prompterReply({ error: "saved_script_unavailable" },
          [401, 403, 404].includes(response.status) ? response.status : 503);
        const saved = await read("document");
        if (!saved.ok) return refused(saved);
        const expected = { projectId, revision: body.expectedRevision as number, digest: body.expectedDigest };
        const view = await saved.json() as DocumentView;
        const full = pickups ? undefined : prepareSavedPrompter(view, expected, settings);
        if (full && (!make || full.status !== 200)) return prompterReply(full.body, full.status);
        // The document read also saves anything still pending. Match the separate status read to that head.
        const recording = await read("presenter-recordings/status");
        if (!recording.ok) return refused(recording);
        const status = await recording.json() as PresenterStatusView;
        if (make && (status?.script?.revision !== expected.revision || status.script.digest !== expected.digest)) {
          return prompterReply({ error: "saved_script_changed" }, 409);
        }
        const result = pickups ? prepareSavedPickups(view, status, expected, pickups) : full!;
        if (result.status !== 200) return prompterReply(result.body, result.status);
        const output = result.body, pickup = "passages" in output ? output : null;
        if (!make || pickup?.canCreate === false) {
          return prompterReply(pickup ? { ...output, lastPrompter: status?.lastPrompter } : output, 200);
        }
        if (!prompterExports || !status) return prompterReply({ error: "saved_script_unavailable" }, 503);
        const range = ({ rowId, startTokenId, endTokenId }: { rowId: string; startTokenId: string; endTokenId: string }) =>
          ({ rowId, startTokenId, endTokenId });
        const snapshot: PrompterSnapshot = {
          scope: pickup ? "pickups" : "full", text: output.text,
          lines: pickup ? pickup.passages.filter(({ included }) => included).flatMap(({ lines }) =>
            lines.map(({ rowId, id, endTokenId }) => ({ rowId, startTokenId: id, endTokenId }))) : fullPrompterLines(view.document, status),
          recording: {
            unreadableRowIds: status.unreadableRowIds,
            sentences: status.sentences.map(range),
            entries: status.entries.map(entry => ({ ...range(entry), kind: entry.kind, pickups: entry.pickups })),
          },
        };
        const current = { document: view.document, recording: status };
        const lastPrompter = pickup ? compareLastPrompterExportV2({ ...snapshot, document: view.document }, current) : undefined;
        return savedPrompterReply(await prompterExports.save(projectId, creationId, expected.revision, expected.digest, snapshot, {
          output: { ...output }, ...(lastPrompter && { lastPrompter: { ...lastPrompter, scope: snapshot.scope } }),
        }));
      } catch (error) {
        if (error instanceof ProjectAuthError && [401, 403, 404].includes(error.status)) {
          return prompterReply({ error: "saved_script_unavailable" }, error.status);
        }
        if (error instanceof ProjectDocumentError && error.status === 409) return prompterReply({ error: "saved_script_changed" }, 409);
        return prompterReply({ error: "saved_script_unavailable" }, 503);
      }
    }
    if (clipPictureRoute && researchNumber !== null) {
      if (!research) return researchResponse(503, { error: "research_unavailable" });
      try {
        const png = await readResearchClipPicture(research, researchMedia,
          clipPictureRoute[1]!.toLowerCase(), clipPictureRoute[2]!.toLowerCase(),
          clipPictureRoute[3]!.toLowerCase(), researchNumber, request.signal);
        return new Response(Buffer.from(png), { headers: { ...RESEARCH_HEADERS,
          "Content-Type": "image/png", "Cross-Origin-Resource-Policy": "same-origin" } });
      } catch (error) {
        if (error instanceof ProjectAuthError) {
          return researchResponse([401, 403, 404].includes(error.status) ? 403 : 503,
            { error: [401, 403, 404].includes(error.status) ? "action_not_allowed" : "timeline_authorization_unavailable" });
        }
        if (error instanceof ResearchReadError) {
          if (error.status === 404) return researchResponse(404, { error: "research_clip_picture_unavailable" });
          if (error.status === 409) return researchResponse(409, { error: "research_clip_changed" });
          if (error.status === 401 || error.status === 403) {
            return researchResponse(403, { error: "research_project_forbidden" });
          }
        }
        return researchResponse(503, { error: "research_unavailable" });
      }
    }
    if (researchRoute) {
      if (!research) return researchResponse(503, { error: "research_unavailable" });
      const timelineProjectId = researchRoute[1]!;
      const researchProjectId = researchRoute[2];
      const clipId = researchRoute[3];
      // Bound the thumbnail catalog read below the browser's 12s limit.
      const thumbnailSignal = quoteRoute?.[3] ? AbortSignal.any([request.signal, AbortSignal.timeout(8_000)]) : undefined;
      // The browser session proves only that this is the local editor. It never
      // substitutes for a fresh Timeline membership/permission check.
      try {
        await research.authorizeTimelineProject(timelineProjectId);
      } catch (error) {
        if (error instanceof ProjectAuthError) {
          return researchResponse(error.status, { error: error.code });
        }
        return researchResponse(503, { error: "timeline_authorization_unavailable" });
      }
      if (libraryCountsRoute) return handleLibraryBadgeCounts(request, timelineProjectId, research, readSavedHead,
        authorization, publicResearchClip);
      try {
        // Independently recheck Research visibility on EVERY catalog/clip read;
        // neither a UUID supplied by the browser nor a previous list is proof.
        const visible = await (thumbnailSignal ? research.catalog.projects(thumbnailSignal) : research.catalog.projects());
        thumbnailSignal?.throwIfAborted();
        if (quotePictureRoute) {
          if (!research.catalog.retainedQuotePicture) return researchResponse(503, { error: "research_unavailable" });
          const saved = await projects(new Request(`${origin}/v1/projects/${timelineProjectId.toLowerCase()}/document`, {
            headers: { authorization },
          }));
          if (!saved.ok) return researchResponse(404, { error: "research_quote_picture_unavailable" });
          const head: unknown = await saved.json();
          if (!record(head) || !validateScriptDocumentV2(head.document).valid) {
            return researchResponse(503, { error: "saved_script_unavailable" });
          }
          const doc = head.document as ScriptDocumentV2;
          if (doc.projectId !== timelineProjectId.toLowerCase()) return researchResponse(404, { error: "not_found" });
          const payloadId = quotePictureRoute[2]!.toLowerCase();
          // Pending Sorting restores still own their original payload in saved Stash.
          const savedRows = [...doc.activeDraft.blocks, ...(doc.stash ?? []).flatMap((bundle) => bundle.rows)];
          const picture = savedRows.flatMap((row) => {
            if (row.type !== "narration" || row.state !== "active") return [];
            return (row.primaryVisualSequence?.slots ?? []).flatMap((slot) => {
              if (slot.kind !== "content" || slot.payload.kind !== "visual" || slot.payload.payloadId !== payloadId) return [];
              const boxes = row.overlayEvents.flatMap(({ quoteBox }) => quoteBox?.backgroundPayloadId === payloadId ? [quoteBox] : []);
              const box = boxes.length === 1 ? boxes[0] : undefined;
              const passage = box?.highlightPassage && isQuoteBackground(slot.payload) && quotePassageEvidence(box);
              if (passage) return [passage.picture];
              return slot.payload.researchQuotePicture ? [slot.payload.researchQuotePicture] : [];
            });
          })[0];
          if (!picture || quotePictureRevision && quotePictureRevision !== picture.revisionId) {
            return researchResponse(404, { error: "research_quote_picture_unavailable" });
          }
          if (!visible.some(({ id }) => id.toLowerCase() === picture.researchProjectId.toLowerCase())) {
            return researchResponse(403, { error: "research_project_forbidden" });
          }
          const bytes = await research.catalog.retainedQuotePicture(picture);
          if (!bytes) return researchResponse(404, { error: "research_quote_picture_unavailable" });
          return new Response(Buffer.from(bytes), { headers: { ...RESEARCH_HEADERS,
            "Content-Type": picture.original.mimeType, "Cross-Origin-Resource-Policy": "same-origin" } });
        }
        if (!researchProjectId) {
          return researchResponse(200, { projects: visible.map(({ id, name }) => ({ id, name })) });
        }
        if (!visible.some(({ id }) => id.toLowerCase() === researchProjectId.toLowerCase())) {
          return researchResponse(403, { error: "research_project_forbidden" });
        }
        if (audioRoute && researchNumber !== null) {
          if (clipId) {
            if (!research.catalog.audioSelection) return researchResponse(503, { error: "research_unavailable" });
            const choice = await research.catalog.audioSelection(researchProjectId, clipId, researchNumber);
            const { importProvenance, ...rest } = choice;
            assertCatalogTarget(choice.selection.researchProjectId, researchProjectId, choice.selection.itemId, clipId);
            const names = await currentResearchLoggerNames(research.catalog, researchProjectId, [importProvenance?.importedBy]);
            return researchResponse(200, { ...rest, ...publicImportFields(importProvenance, researchProjectId, choice.selection.itemId, names) });
          }
          if (!research.catalog.audioSelections) return researchResponse(503, { error: "research_unavailable" });
          const { audio, nextOffset } = await research.catalog.audioSelections(researchProjectId, researchNumber);
          for (const choice of audio) assertCatalogTarget(choice.selection.researchProjectId, researchProjectId);
          const names = await currentResearchLoggerNames(research.catalog, researchProjectId,
            audio.map(choice => choice.importProvenance?.importedBy));
          return researchResponse(200, { audio: audio.map(({ importProvenance, ...choice }) => ({
            ...choice, ...publicImportFields(importProvenance, researchProjectId, choice.selection.itemId, names),
          })), nextOffset });
        }
        if (musicRoute && researchNumber !== null) {
          if (researchMedia?.projectId !== timelineProjectId.toLowerCase() || !research.catalog.musicSelections) {
            return researchResponse(503, { error: "research_music_unconfigured" });
          }
          return researchResponse(200, await research.catalog.musicSelections(researchProjectId, researchNumber));
        }
        if (quoteRoute && researchNumber !== null) {
          const quoteId = quoteRoute[3]?.toLowerCase();
          if (quoteId) {
            if (!research.catalog.quote || !research.catalog.quoteThumbnail) {
              return researchResponse(503, { error: "research_unavailable" });
            }
            const quote = await research.catalog.quote(researchProjectId, quoteId, thumbnailSignal);
            thumbnailSignal?.throwIfAborted();
            if (quote.itemId !== quoteId || quote.researchProjectId !== researchProjectId.toLowerCase()) {
              return researchResponse(404, { error: "research_quote_unavailable" });
            }
            if (quote.itemVersion !== researchNumber) return researchResponse(409, { error: "research_quote_changed" });
            const image = await research.catalog.quoteThumbnail(researchProjectId, quote, thumbnailSignal);
            thumbnailSignal?.throwIfAborted();
            if (!image) return researchResponse(404, { error: "research_quote_picture_unavailable" });
            return new Response(Buffer.from(image.bytes), { headers: { ...RESEARCH_HEADERS,
              "Content-Type": image.mimeType, "Cross-Origin-Resource-Policy": "same-origin" } });
          }
          if (!research.catalog.quotes) return researchResponse(503, { error: "research_unavailable" });
          const { quotes, nextOffset } = await research.catalog.quotes(researchProjectId, researchNumber);
          for (const quote of quotes) assertCatalogTarget(quote.researchProjectId, researchProjectId);
          const names = await currentResearchLoggerNames(research.catalog, researchProjectId,
            quotes.flatMap(({ logger, importProvenance }) => [logger, importProvenance?.importedBy]));
          return researchResponse(200, { quotes: quotes.map((quote) => {
            const loggerName = quote.logger === undefined ? undefined : boundedResearchMemberName(names.get(quote.logger.toLowerCase()));
            return { ...publicResearchQuote(quote), ...(loggerName === undefined ? {} : { loggerName }),
              ...publicImportFields(quote.importProvenance, researchProjectId, quote.itemId, names) };
          }), nextOffset });
        }
        if (stillRoute && researchNumber !== null) {
          const stillId = stillRoute[3];
          if (stillId && research.catalog.stillThumbnail) {
            const { bytes, mimeType } = await research.catalog.stillThumbnail(researchProjectId, stillId, researchNumber);
            return new Response(Buffer.from(bytes), { headers: { ...RESEARCH_HEADERS, "Content-Type": mimeType,
              "Cross-Origin-Resource-Policy": "same-origin" } });
          }
          if (!stillId && research.catalog.stills) {
            const { stills, nextOffset } = await research.catalog.stills(researchProjectId, researchNumber);
            for (const still of stills) assertCatalogTarget(still.researchProjectId, researchProjectId);
            const names = await currentResearchLoggerNames(research.catalog, researchProjectId,
              stills.map(still => still.importProvenance?.importedBy));
            return researchResponse(200, { stills: stills.map(({ importProvenance, ...still }) => ({
              ...still, ...publicImportFields(importProvenance, researchProjectId, still.itemId, names),
            })), nextOffset });
          }
          return researchResponse(503, { error: "research_unavailable" });
        }
        if (clipId) {
          const clip = await research.catalog.clip(researchProjectId, clipId);
          assertCatalogTarget(clip.projectId, researchProjectId, clip.id, clipId);
          const names = await currentResearchLoggerNames(research.catalog, researchProjectId, [clip.createdBy, clip.importProvenance?.importedBy]);
          return researchResponse(200, { clip: publicResearchClip(clip, names) });
        }
        const { clips, plainClips } = research.catalog.placementCatalog
          ? await research.catalog.placementCatalog(researchProjectId, request.signal)
          : { clips: await research.catalog.clips(researchProjectId, request.signal), plainClips: [] };
        for (const clip of clips) assertCatalogTarget(clip.projectId, researchProjectId);
        for (const clip of plainClips) assertCatalogTarget(clip.researchProjectId, researchProjectId);
        const names = await currentResearchLoggerNames(research.catalog, researchProjectId,
          clips.flatMap(({ createdBy, importProvenance }) => [createdBy, importProvenance?.importedBy]));
        request.signal.throwIfAborted();
        if (!(await research.catalog.projects(request.signal)).some(({ id }) => id.toLowerCase() === researchProjectId.toLowerCase())) {
          return researchResponse(403, { error: "research_project_forbidden" });
        }
        await research.authorizeTimelineProject(timelineProjectId);
        request.signal.throwIfAborted();
        return researchResponse(200, { clips: clips.map((clip) => publicResearchClip(clip, names)),
          ...(plainClips.length ? { plainClips } : {}),
          ...(research.catalog.setClipLabel ? { labelWrites: true } : {}) });
      } catch (error) {
        // Research's errors and headers can contain user data or credentials.
        if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
        if (quoteRoute || quotePictureRoute) return researchQuoteError(error);
        if (stillRoute) return researchStillError(error);
        if (audioRoute && clipId && error instanceof ResearchReadError && [404, 409].includes(error.status)) {
          return researchResponse(error.status, { error: "research_audio_changed" });
        }
        if ((musicRoute || audioRoute) && error instanceof ResearchReadError && [401, 403, 404].includes(error.status)) {
          return researchResponse(403, { error: "research_project_forbidden" });
        }
        return researchResponse(503, { error: "research_unavailable" });
      }
    }
    if (isResearchLabel) {
      if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
        return researchResponse(400, { error: "invalid_research_label" });
      const body: unknown = await request.json().catch(() => null);
      if (!record(body) || !exact(body, ["timelineProjectId", "researchProjectId", "clipId", "expectedVersion", "action", "label"]) ||
          !uuid(body.timelineProjectId) || !uuid(body.researchProjectId) || !uuid(body.clipId) ||
          typeof body.expectedVersion !== "number" || !Number.isSafeInteger(body.expectedVersion) ||
          body.expectedVersion < 1 || body.expectedVersion >= Number.MAX_SAFE_INTEGER ||
          (body.action !== "add" && body.action !== "remove") || !validResearchLabel(body.label)) {
        return researchResponse(400, { error: "invalid_research_label" });
      }
      if (!research?.catalog.setClipLabel) return researchResponse(503, { error: "research_label_unavailable" });
      const { timelineProjectId, researchProjectId, clipId, expectedVersion, action, label } = body;
      const visible = async () => (await research.catalog.projects(request.signal))
        .some(({ id }) => id.toLowerCase() === researchProjectId.toLowerCase());
      try {
        await research.authorizeTimelineProject(timelineProjectId, "edit_document");
        if (!await visible()) return researchResponse(403, { error: "research_project_forbidden" });
        request.signal.throwIfAborted();
        await research.authorizeTimelineProject(timelineProjectId, "edit_document");
        const receipt = await research.catalog.setClipLabel(researchProjectId, clipId, expectedVersion, action, label, async () => {
          if (!await visible()) throw new ResearchReadError(403, "Research project forbidden.");
          await research.authorizeTimelineProject(timelineProjectId, "edit_document");
          request.signal.throwIfAborted();
        });
        // The client read back the exact version and full metadata using the
        // same credential. Never disclose its receipt after access is lost.
        await research.authorizeTimelineProject(timelineProjectId, "edit_document");
        if (!await visible()) return researchResponse(403, { error: "research_project_forbidden" });
        request.signal.throwIfAborted();
        if (receipt.version !== expectedVersion + 1 || !validResearchLabel(receipt.label) ||
            (action === "remove" ? receipt.label !== label :
              receipt.label.normalize("NFKC").toLocaleLowerCase("en-US") !== label.normalize("NFKC").toLocaleLowerCase("en-US")))
          return researchResponse(409, { error: "research_label_changed" });
        return researchResponse(200, { researchProjectId, clipId, version: receipt.version, label: receipt.label });
      } catch (error) {
        if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
        if (error instanceof ResearchReadError) {
          if ([401, 403].includes(error.status)) return researchResponse(403, { error: "research_project_forbidden" });
          if ([404, 409].includes(error.status)) return researchResponse(409, { error: "research_label_changed" });
          if (error.status === 422) return researchResponse(422, { error: "research_label_uneditable" });
        }
        return researchResponse(503, { error: "research_label_unconfirmed" });
      }
    }
    if (isResearchStash) {
      let body: ReturnType<typeof researchStashRequest>;
      try { body = researchStashRequest(await request.json()); } catch { body = null; }
      if (!body) return researchResponse(400, { error: "invalid_research_stash" });
      if (!research) return researchResponse(503, { error: "research_unavailable" });
      try {
        await research.authorizeTimelineProject(body.timelineProjectId, body.action === "review_quote" ? "view_document" : "edit_document");
      } catch (error) {
        if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
        return researchResponse(503, { error: "timeline_authorization_unavailable" });
      }
      const { document, expectedDocumentRevision } = body;
      if (expectedDocumentRevision !== (document.rowEditRevision ?? 0) ||
          expectedDocumentRevision === Number.MAX_SAFE_INTEGER) return researchResponse(409, { error: "research_stash_changed" });
      const source = body.action === "capture_quote_box" ? researchQuoteBoxForStashV2(document, body.boxRequest) : null;
      if (body.action === "capture_quote_box" && !source) return researchResponse(409, { error: "quote_box_changed" });
      const researchProjectId = body.action === "capture_quote_box" ? source!.box.researchProjectId! :
        body.action === "review_quote" ? body.item.quote.researchProjectId :
        body.action === "place" ? (body.item.kind === "quote" ? body.item.quote.researchProjectId : body.item.still.researchProjectId) :
          body.action === "place_audio" ? (body.item.source.researchSelection?.researchProjectId ??
            body.item.source.researchClipAudio!.snapshot.researchProjectId) : body.researchProjectId;
      const stillAction = body.action === "capture_still" || body.action === "place" && body.item.kind === "still";
      const audioAction = body.action === "capture_audio" || body.action === "capture_clip_audio" || body.action === "place_audio";
      const suppliedReceipt = (body as { preparedReceipt?: unknown }).preparedReceipt;
      if (!audioAction && (isResearchStashAudioPrepare || suppliedReceipt !== undefined)) {
        return researchResponse(400, { error: "invalid_research_stash" });
      }
      try {
        const catalog = research.catalog;
        if (!(await catalog.projects()).some(({ id }) => id.toLowerCase() === researchProjectId.toLowerCase())) {
          return researchResponse(403, { error: "research_project_forbidden" });
        }
        // Historical quote review and direct restore use the exact saved head,
        // not a browser-authored snapshot or destination.
        if (body.action === "review_quote" || body.action === "place" && body.item.kind === "quote") {
          const saved = await readSavedHead(new Request(`${origin}/v1/projects/${body.timelineProjectId}/document`, {
            method: "GET", headers: { authorization },
          }));
          if (!saved.ok) return researchResponse([401, 403, 404].includes(saved.status) ? saved.status : 503, { error: "saved_script_unavailable" });
          const head: unknown = await saved.json();
          if (!record(head) || head.projectId !== body.timelineProjectId || !validateScriptDocumentV2(head.document).valid) {
            return researchResponse(409, { error: "research_stash_changed" });
          }
          const itemId = body.item.id;
          const item = (head.document as ScriptDocumentV2).stashResearchItems?.find(candidate => candidate.id === itemId);
          // A quote from the Library needs only its own saved copy. A live page's script lacks the saved
          // head's collaboration stamps, and may be a few words ahead of it.
          if (item?.kind !== "quote" || !isDeepStrictEqual(item, body.item) ||
              (body.action === "review_quote" || item.originalQuoteCue) && !isDeepStrictEqual(head.document, document)) {
            return researchResponse(409, { error: "research_stash_changed" });
          }
          if (body.action === "review_quote") {
            if (!item.originalQuoteCue) return researchResponse(409, { error: "research_stash_changed" });
            const live = await reviewedQuoteSource(catalog, item);
            return researchResponse(200, { itemId: item.id, saved: item.quote,
              kind: live.kind === "removed" ? "removed" : live.quote.researchQuoteVersion === item.quote.researchQuoteVersion ? "current" : "changed",
              ...(live.kind === "found" ? { version: live.quote.researchQuoteVersion, current: live.quote } : {}),
              proof: quoteReviewProof(authorization, body.timelineProjectId, item, live) });
          }
          if (item.originalQuoteCue) {
            if (body.target.kind !== "quote" || !body.review || !body.seed ||
                !exactOriginalQuoteTarget(document, item, body.target.request)) return researchResponse(409, { error: "research_quote_cue_changed" });
            const resolved = await resolveQuoteTransfer(catalog, authorization, body.timelineProjectId, item, body.review);
            const ids = quoteReplayIds(body.seed);
            let index = 0;
            const result = consumeRestoredResearchQuoteV2(document, item.id, body.target.request, resolved, () => ids[index++] ?? "");
            if (result.ok) lastSplit = null;
            return researchResponse(200, result);
          }
        }
        let result: RowEditResultV2;
        const hashOf = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
        if ((body.action === "capture_audio" || body.action === "capture_clip_audio" || body.action === "place_audio") &&
            (isResearchStashAudioPrepare || suppliedReceipt !== undefined)) {
          if (!researchMedia || researchMedia.projectId !== body.timelineProjectId) {
            return researchResponse(503, { error: "Verified Research audio is unavailable." });
          }
          const kept = body.action === "place_audio" ? body.item.source.researchSelection : undefined;
          const clipPin = body.action === "place_audio" ? body.item.source.researchClipAudio?.snapshot : undefined;
          const role = body.action === "capture_audio" ? body.role : body.action === "capture_clip_audio" ? "dialogue" :
            (body).item.role;
          // Bind everything the browser chose, but not the whole-document revision:
          // unrelated edits may advance it while audio is prepared.
          let identity: string;
          let selection: string;
          if (body.action === "place_audio") {
            const { row, tokens, first, last } = currentResearchAudioWords(document, body.placement);
            identity = hashOf([body.timelineProjectId, document.id, body.action, body.item.id, body.item.source, role, body.cueId]);
            selection = hashOf([row.id, row.version, row.primaryVisualSequence?.version, row.text,
              body.placement.startTokenId, body.placement.endTokenId, tokens.slice(first, last + 1).map(t => [t.id, t.value])]);
          } else {
            const noteRow = document.activeDraft.blocks.find(block => block.id === body.location.noteRowId);
            identity = hashOf([body.timelineProjectId, document.id, body.action, body.researchProjectId,
              body.action === "capture_audio" ? [body.itemId, body.itemVersion, body.sourceVersion, role] : [body.clipId, body.clipVersion]]);
            selection = hashOf([body.location, noteRow?.version ?? null,
              body.afterItemId === null || !!document.stashResearchItems?.some(({ id }) => id === body.afterItemId)]);
          }
          if (isResearchStashAudioPrepare) {
            let prepared: PreparedResearchMusic;
            if (body.action === "capture_audio") {
              prepared = await resolveResearchAudioSource(research, researchMedia, body.timelineProjectId,
                body.researchProjectId, body.itemId, body.itemVersion, role, body.sourceVersion);
            } else if (body.action === "capture_clip_audio") {
              prepared = await resolveResearchClipAudioSource(research, researchMedia, body.timelineProjectId,
                body.researchProjectId, body.clipId, body.clipVersion, request.signal);
            } else if (kept) {
              prepared = await resolveResearchAudioSource(research, researchMedia, body.timelineProjectId,
                kept.researchProjectId, kept.itemId, kept.itemVersion, role, kept.sourceVersion);
            } else {
              prepared = await resolveResearchClipAudioSource(research, researchMedia, body.timelineProjectId,
                clipPin!.researchProjectId, clipPin!.clipId, clipPin!.clipVersion, request.signal);
            }
            if (body.action === "place_audio" && !isDeepStrictEqual(prepared.source, body.item.source)) {
              return researchResponse(409, { error: "The saved Research audio changed. Keep the Stash item until its source can be verified." });
            }
            return researchResponse(200, { ok: true, preparedReceipt: stashAudioReceipts.seal({
              identity, selection, source: prepared.source, durationSamples: prepared.durationSamples }) });
          }
          const receipt = stashAudioReceipts.open(suppliedReceipt);
          if (!receipt || receipt.identity !== identity) {
            return researchResponse(422, { error: "The prepared audio receipt is invalid or expired." });
          }
          if (receipt.selection !== selection) {
            return researchResponse(409, { error: "The destination changed. Keep the Stash item and choose again." });
          }
          // Revalidate the live catalog pin against the sealed source.
          await research.authorizeTimelineProject(body.timelineProjectId, "edit_document");
          const receiptKept = receipt.source.researchSelection;
          const receiptClip = receipt.source.researchClipAudio?.snapshot;
          if (receiptKept) {
            const current = await research.catalog.audioPreparationSelection?.(
              receiptKept.researchProjectId, receiptKept.itemId, receiptKept.itemVersion);
            if (!current || !isDeepStrictEqual(current.selection, receiptKept)) {
              return researchResponse(409, { error: "The saved Research audio changed. Keep the Stash item until its source can be verified." });
            }
          } else if (receiptClip) {
            const live = await readAuthorizedClipAudioPin(research, body.timelineProjectId,
              receiptClip.researchProjectId, receiptClip.clipId, receiptClip.clipVersion);
            if (!isDeepStrictEqual(live, receiptClip)) {
              return researchResponse(409, { error: "The logged clip changed. Choose it again." });
            }
          } else return researchResponse(422, { error: "The prepared audio receipt is invalid or expired." });
          if (body.action === "place_audio") {
            if (!isDeepStrictEqual(receipt.source, body.item.source)) {
              return researchResponse(409, { error: "The saved Research audio changed. Keep the Stash item until its source can be verified." });
            }
            const destination = currentResearchAudioWords(document, body.placement);
            const rate = await audioFrameRate(researchMedia, body.timelineProjectId);
            result = consumePlacedResearchStashAudioV2(document, body.item.id, body.cueId,
              placeResolvedResearchAudioV2(document, expectedDocumentRevision, body.cueId, role, destination, receipt, rate, body.acknowledged));
          } else {
            const pinMatches = body.action === "capture_audio"
              ? receiptKept?.researchProjectId === body.researchProjectId && receiptKept.itemId === body.itemId &&
                receiptKept.itemVersion === body.itemVersion && receiptKept.sourceVersion === body.sourceVersion
              : receiptClip?.researchProjectId === body.researchProjectId && receiptClip.clipId === body.clipId &&
                receiptClip.clipVersion === body.clipVersion;
            if (!pinMatches) return researchResponse(422, { error: "The prepared audio receipt is invalid or expired." });
            result = captureResearchStashItemV2(document, expectedDocumentRevision,
              { ...body.location, id: randomUUID(), kind: "audio", role, source: receipt.source }, body.afterItemId);
          }
        } else if (body.action === "capture_audio" || body.action === "capture_clip_audio") {
          if (!researchMedia || researchMedia.projectId !== body.timelineProjectId) {
            return researchResponse(503, { error: "Verified Research audio is unavailable." });
          }
          const role = body.action === "capture_audio" ? body.role : "dialogue";
          const prepared = body.action === "capture_audio"
            ? await resolveResearchAudioSource(research, researchMedia, body.timelineProjectId,
              body.researchProjectId, body.itemId, body.itemVersion, role, body.sourceVersion)
            : await resolveResearchClipAudioSource(research, researchMedia, body.timelineProjectId,
              body.researchProjectId, body.clipId, body.clipVersion, request.signal);
          result = captureResearchStashItemV2(document, expectedDocumentRevision,
            { ...body.location, id: randomUUID(), kind: "audio", role, source: prepared.source }, body.afterItemId);
        } else if (body.action === "place_audio") {
          const destination = currentResearchAudioWords(document, body.placement);
          if (!researchMedia) return researchResponse(503, { error: "Verified Research audio is unavailable." });
          const rate = await audioFrameRate(researchMedia, body.timelineProjectId);
          const { item } = body;
          const pin = item.source.researchSelection;
          const clip = item.source.researchClipAudio;
          const prepared = pin
            ? await resolveResearchAudioSource(research, researchMedia, body.timelineProjectId,
              pin.researchProjectId, pin.itemId, pin.itemVersion, item.role, pin.sourceVersion)
            : await resolveResearchClipAudioSource(research, researchMedia, body.timelineProjectId,
              clip!.snapshot.researchProjectId, clip!.snapshot.clipId, clip!.snapshot.clipVersion, request.signal);
          if (!isDeepStrictEqual(prepared.source, item.source)) {
            return researchResponse(409, { error: "The saved Research audio changed. Keep the Stash item until its source can be verified." });
          }
          result = consumePlacedResearchStashAudioV2(document, item.id, body.cueId,
            placeResolvedResearchAudioV2(document, expectedDocumentRevision, body.cueId, item.role, destination, prepared, rate, body.acknowledged));
        } else if (body.action === "capture_quote") {
          const snapshot = await resolveResearchQuote(catalog, researchProjectId, body.itemId, body.itemVersion, () => projectQuotePin(body.timelineProjectId));
          result = captureResearchStashItemV2(document, expectedDocumentRevision,
            { ...body.location, id: randomUUID(), kind: "quote", ...snapshot }, body.afterItemId);
        } else if (body.action === "capture_still") {
          if (!catalog.still) return researchResponse(503, { error: "research_unavailable" });
          const still = await catalog.still(researchProjectId, body.itemId, body.itemVersion);
          if (still.researchProjectId !== researchProjectId || still.itemId !== body.itemId || still.itemVersion !== body.itemVersion) {
            return researchResponse(409, { error: "research_still_changed" });
          }
          result = captureResearchStashItemV2(document, expectedDocumentRevision,
            { ...body.location, id: randomUUID(), kind: "still", still }, body.afterItemId);
        } else if (body.action === "capture_quote_box") {
          // Only the review read can say a quote was removed. Without it, the plain read still
          // finds the wording, and a quote it cannot read is refused.
          const read = catalog.quoteForReview ?? catalog.quote;
          if (!read) return researchResponse(503, { error: "research_unavailable" });
          const box = source!.box;
          const quote = await read.call(catalog, researchProjectId, box.researchQuoteId);
          if (quote && (quote.researchProjectId !== researchProjectId || quote.itemId !== box.researchQuoteId ||
              quote.sourceId !== box.researchSourceId || quote.itemVersion < box.researchQuoteVersion!)) {
            return researchResponse(409, { error: "research_quote_changed" });
          }
          if (!quote && !(await catalog.projects()).some(({ id }) => id.toLowerCase() === researchProjectId.toLowerCase())) {
            return researchResponse(403, { error: "research_project_forbidden" });
          }
          const originalWording = quote && quote.itemVersion === box.researchQuoteVersion
            ? /[[\]]/u.test(quote.displayText) ? quote.text : quote.displayText : null;
          result = captureResearchQuoteBoxV2(document, body.boxRequest, body.location, randomUUID(), originalWording, body.afterItemId);
        } else if (body.action === "place") {
          const item = body.item;
          if (item.kind === "quote") {
            if (!catalog.quote) return researchResponse(503, { error: "research_unavailable" });
            const quote = await catalog.quote(researchProjectId, item.quote.researchQuoteId);
            // A later Library display edit must not replace the frozen box fields.
            if (quote.researchProjectId !== researchProjectId || quote.itemId !== item.quote.researchQuoteId ||
                quote.sourceId !== item.quote.researchSourceId || quote.itemVersion < item.quote.researchQuoteVersion) {
              return researchResponse(409, { error: "research_quote_changed" });
            }
            if (item.background && (!catalog.retainedQuotePicture ||
                !await catalog.retainedQuotePicture(item.background.picture))) {
              return researchResponse(404, { error: "research_quote_picture_unavailable" });
            }
          } else {
            if (!catalog.still) return researchResponse(503, { error: "research_unavailable" });
            const current = await catalog.still(researchProjectId, item.still.itemId, item.still.itemVersion);
            if (!isDeepStrictEqual(current, item.still)) return researchResponse(409, { error: "research_still_changed" });
          }
          result = consumeResearchStashItemV2(document, item.id, body.target,
            item.kind === "quote" ? await projectGraphicBackground(body.timelineProjectId) : undefined);
        } else return researchResponse(400, { error: "invalid_research_stash" });
        if (result.ok) lastSplit = null;
        return researchResponse(200, result);
      } catch (error) {
        if (audioAction) {
          if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
          if (error instanceof ResearchReadError) return researchResponse(error.status, { error: error.message });
          return researchResponse(503, { error: "Verified Research audio is unavailable." });
        }
        return stillAction ? researchStillError(error) : researchQuoteError(error);
      }
    }
    if (isQuoteInsert) {
      let body: ReturnType<typeof quotePlacementRequest>;
      try { body = quotePlacementRequest(await request.json()); } catch { body = null; }
      if (!body) return researchResponse(400, { error: "invalid_research_insert" });
      if (!research?.catalog.quote) return researchResponse(503, { error: "research_unavailable" });
      try {
        await research.authorizeTimelineProject(body.timelineProjectId, "edit_document");
      } catch (error) {
        if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
        return researchResponse(503, { error: "timeline_authorization_unavailable" });
      }
      try {
        const { researchProjectId, quoteId, quoteVersion, document } = body;
        const visible = await research.catalog.projects();
        if (!visible.some(({ id }) => id.toLowerCase() === researchProjectId)) {
          return researchResponse(403, { error: "research_project_forbidden" });
        }
        const { quote, background } = await resolveResearchQuote(research.catalog, researchProjectId, quoteId, quoteVersion, () => projectQuotePin(body.timelineProjectId));
        const result = placeResearchQuoteV2(document, quote, background, body.request, undefined,
          { backgroundEffect: await projectGraphicBackground(body.timelineProjectId) });
        if (result.ok) lastSplit = null;
        return researchResponse(200, result);
      } catch (error) {
        return researchQuoteError(error);
      }
    }
    if (isQuoteBoxEdit) {
      let body: ReturnType<typeof editQuoteBoxRequest>;
      try { body = editQuoteBoxRequest(await request.json()); } catch { body = null; }
      if (!body) return researchResponse(400, { error: "invalid_quote_box_edit" });
      const { document, rowId, overlayId, edit } = body;
      const row = document.activeDraft.blocks.find(({ id }) => id === rowId);
      if (row?.type !== "narration" || row.state !== "active" || row.version !== body.expectedRowVersion) {
        return researchResponse(409, { error: "quote_box_changed" });
      }
      const overlay = row.overlayEvents.find(({ id }) => id === overlayId);
      if (!overlay?.quoteBox || overlay.version !== body.expectedOverlayVersion ||
          overlay.version === Number.MAX_SAFE_INTEGER) return researchResponse(409, { error: "quote_box_changed" });
      let timing = overlay.timing;
      if ("range" in edit) {
        const words = spokenTokensV2(row);
        const start = words.findIndex(({ id }) => id === edit.range.startTokenId);
        const end = words.findIndex(({ id }) => id === edit.range.endTokenId);
        if (start < 0 || end < start) return researchResponse(409, { error: "quote_range_changed" });
        const anchor = <Affinity extends "before" | "after">(index: number, affinity: Affinity) => ({
          blockId: rowId, tokenId: words[index]!.id, quotedWord: words[index]!.value, affinity, anchorVersion: row.version,
        });
        timing = { kind: "timed", start: { kind: "word", anchor: anchor(start, "before") },
          end: { kind: "audible_word_end", anchor: anchor(end, "after") } };
      }
      const overlayEvents = "delete" in edit ? row.overlayEvents.filter((event) => event !== overlay)
        : row.overlayEvents.map((event) => {
          if (event !== overlay || !event.quoteBox) return event;
          const quoteBox = "displayText" in edit || "speakerName" in edit || "speakerTitle" in edit
            ? { ...event.quoteBox, ...edit }
            : "citationText" in edit
              ? { ...event.quoteBox, ...editCitationText(event.quoteBox, edit.citationText), citationOverridden: true as const }
              : event.quoteBox;
          return { ...event, version: event.version + 1, quoteBox, timing };
        });
      const result = applyRowEditV2(document, body.expectedDocumentRevision, {
        kind: "edit_row", rowId, row: { ...row, overlayEvents },
      });
      if (result.ok) lastSplit = null;
      return researchResponse(200, result);
    }
    if (isQuoteDisplayDefault) {
      let body: unknown;
      try { body = await request.json(); } catch { body = null; }
      const displayKeys = ["timelineProjectId", "rowId", "overlayId", "expectedRevision", "expectedDigest"];
      if (!record(body) || !exact(body, Object.hasOwn(body, "undo") ? [...displayKeys, "undo"] : displayKeys) ||
          !uuid(body.timelineProjectId) || !uuid(body.rowId) || !uuid(body.overlayId) ||
          !revision(body.expectedRevision) || typeof body.expectedDigest !== "string" ||
          !SAVED_DIGEST.test(body.expectedDigest)) return researchResponse(400, { error: "invalid_quote_box_edit" });
      let undo: QuoteDefaultUndo | undefined;
      if (Object.hasOwn(body, "undo")) {
        const wire = typeof body.undo === "string" && body.undo.length <= 400_000
          ? /^([A-Za-z0-9_-]+)\.([a-f0-9]{64})$/u.exec(body.undo) : null;
        if (!wire || !matchesProof(wire[2], quoteDefaultProof(authorization, wire[1]!))) {
          return researchResponse(400, { error: "invalid_quote_box_edit" });
        }
        undo = JSON.parse(Buffer.from(wire[1]!, "base64url").toString("utf8")) as QuoteDefaultUndo;
      }
      if (!research?.catalog.quote || !research.catalog.setQuoteDisplayText) {
        return researchResponse(503, { error: "research_unavailable" });
      }
      const { timelineProjectId, rowId, overlayId, expectedRevision, expectedDigest } = body;
      try {
        await research.authorizeTimelineProject(timelineProjectId, "edit_document");
      } catch (error) {
        if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
        return researchResponse(503, { error: "timeline_authorization_unavailable" });
      }
      try {
        const saved = await projects(new Request(`${origin}/v1/projects/${timelineProjectId}/document`, {
          method: "GET", headers: { authorization },
        }));
        if (!saved.ok) return researchResponse(503, { error: "saved_script_unavailable" });
        const head: unknown = await saved.json();
        if (!record(head) || head.projectId !== timelineProjectId || !validateScriptDocumentV2(head.document).valid) {
          return researchResponse(503, { error: "saved_script_unavailable" });
        }
        if (head.revision !== expectedRevision || head.digest !== expectedDigest) {
          return researchResponse(409, { error: "quote_box_changed" });
        }
        const row = (head.document as ScriptDocumentV2).activeDraft.blocks.find(({ id }) => id === rowId);
        const box = row?.type === "narration" && row.state === "active"
          ? row.overlayEvents.find(({ id }) => id === overlayId)?.quoteBox : undefined;
        if (!box?.researchProjectId || !box.researchSourceId || !quoteText(box.displayText)) {
          return researchResponse(404, { error: "research_quote_unavailable" });
        }
        const { researchProjectId, researchQuoteId } = box;
        const visible = await research.catalog.projects();
        if (!visible.some(({ id }) => id.toLowerCase() === researchProjectId)) {
          return researchResponse(403, { error: "research_project_forbidden" });
        }
        const current = await research.catalog.quote(researchProjectId, researchQuoteId);
        if (current.researchProjectId !== researchProjectId || current.itemId !== researchQuoteId ||
            current.sourceId !== box.researchSourceId) return researchResponse(409, { error: "research_quote_changed" });
        if (undo) {
          if (undo.timelineProjectId !== timelineProjectId || undo.rowId !== rowId || undo.overlayId !== overlayId ||
              undo.researchProjectId !== researchProjectId || undo.researchQuoteId !== researchQuoteId ||
              undo.revision >= expectedRevision || box.displayText.trim() === undo.after ||
              current.displayText !== undo.after) return researchResponse(409, { error: "research_quote_changed" });
          await research.catalog.setQuoteDisplayText(researchProjectId, researchQuoteId, current.itemVersion, undo.before);
          return new Response(null, { status: 204, headers: RESEARCH_HEADERS });
        }
        if (current.displayText !== box.displayText) {
          const after = box.displayText.trim();
          if (after === current.displayText) return new Response(null, { status: 204, headers: RESEARCH_HEADERS });
          await research.catalog.setQuoteDisplayText(researchProjectId, researchQuoteId, current.itemVersion, after);
          const receipt: QuoteDefaultUndo = { timelineProjectId, rowId, overlayId,
            researchProjectId, researchQuoteId, before: current.displayText, after, revision: expectedRevision };
          const encoded = Buffer.from(JSON.stringify(receipt)).toString("base64url");
          return researchResponse(200, { undo: `${encoded}.${quoteDefaultProof(authorization, encoded).toString("hex")}` });
        }
        return new Response(null, { status: 204, headers: RESEARCH_HEADERS });
      } catch (error) {
        return researchQuoteError(error);
      }
    }
    if (isStillInsert) {
      let body: ReturnType<typeof stillInsertRequest>;
      try { body = stillInsertRequest(await request.json()); } catch { body = null; }
      if (!body) return researchResponse(400, { error: "invalid_research_insert" });
      if (!research?.catalog.still) return researchResponse(503, { error: "research_unavailable" });
      try {
        await research.authorizeTimelineProject(body.timelineProjectId, "edit_document");
      } catch (error) {
        if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
        return researchResponse(503, { error: "timeline_authorization_unavailable" });
      }
      try {
        const projects = await research.catalog.projects();
        const { document, researchProjectId, itemId, itemVersion } = body;
        if (!projects.some(({ id }) => id.toLowerCase() === researchProjectId.toLowerCase())) {
          return researchResponse(403, { error: "research_project_forbidden" });
        }
        const snapshot = await research.catalog.still(researchProjectId, itemId, itemVersion);
        const result = insertResearchStillBrowserV2(document, snapshot, body);
        if (result.ok) lastSplit = null;
        return researchResponse(200, result);
      } catch (error) {
        return researchStillError(error);
      }
    }
    if (isResearchClipAudio || isResearchClipAudioPrepare || isResearchAudio) {
      const body: unknown = await request.json().catch(() => null);
      const policyRequest = !isResearchAudio && record(body) && Object.hasOwn(body, "overlapPolicy");
      if (!record(body) || !exact(body, ["timelineProjectId", "document", "researchProjectId",
        ...(isResearchAudio ? ["itemId", "itemVersion", "sourceVersion", "role"] : ["clipId", "clipVersion", "authorizationConfirmed"]),
        "expectedDocumentRevision", "placement", "cueId", policyRequest ? "overlapPolicy" : "acknowledgeNarrationOverlap",
        // A page loaded before #2444 still places a saved file without a receipt.
        ...(isResearchClipAudio || isResearchAudio && !isResearchAudioPrepare && Object.hasOwn(body, "preparedReceipt")
          ? ["preparedReceipt"] : [])]) ||
        !uuid(body.timelineProjectId) || !uuid(body.researchProjectId) || !uuid(body.cueId) ||
        (isResearchAudio ? !uuid(body.itemId) || !revision(body.itemVersion) || body.itemVersion === 0 ||
          !revision(body.sourceVersion) || body.sourceVersion === 0 ||
          !researchAudioRole(body.role) ||
          typeof body.acknowledgeNarrationOverlap !== "boolean" :
          !uuid(body.clipId) || !revision(body.clipVersion) || body.clipVersion === 0 ||
          body.authorizationConfirmed !== true ||
          (policyRequest ? body.overlapPolicy !== "allow_overlap" : body.acknowledgeNarrationOverlap !== true)) ||
        !revision(body.expectedDocumentRevision) || !validateScriptDocumentV2(body.document).valid ||
        !researchAudioWords(body.placement)) {
        return researchResponse(400, { error: isResearchAudio ? "Choose saved audio and current spoken words." : "Choose a logged clip and confirm audio-only placement over narration." });
      }
      const staleSelection = (message: string, status = 409) =>
        researchResponse(status, { error: message, ...(isResearchAudio ? {} : { code: "stale-selection" }) });
      const document = body.document as ScriptDocumentV2;
      const role = (isResearchAudio ? body.role : "dialogue") as ResearchAudioRole;
      const projectId = body.timelineProjectId.toLowerCase();
      if (document.projectId !== projectId || (document.rowEditRevision ?? 0) !== body.expectedDocumentRevision) {
        return staleSelection("The script changed. Select the words again.");
      }
      try {
        let destination: ReturnType<typeof currentResearchAudioWords>;
        try {
          destination = currentResearchAudioWords(document, body.placement);
        } catch (error) {
          if (error instanceof ResearchReadError) return staleSelection(error.message, error.status);
          throw error;
        }
        if (!research || researchMedia?.projectId !== projectId) {
          return researchResponse(503, { error: "This project's sounds can't be reached right now. Reload the page and try again." });
        }
        await research.authorizeTimelineProject(projectId, "edit_document");
        const rate = await audioFrameRate(researchMedia, projectId);
        let prepared: PreparedResearchMusic;
        const { row, tokens, first, last } = destination;
        const placement = body.placement;
        const researchProjectId = body.researchProjectId.toLowerCase();
        const fingerprint = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
        // Exclude the whole-document revision: unrelated edits may advance it
        // while acquisition runs. Bind the exact selected row and word range.
        const selection = fingerprint([row.id, row.version, row.primaryVisualSequence?.version,
          row.text, placement.startTokenId, placement.endTokenId,
          tokens.slice(first, last + 1).map(token => [token.id, token.value])]);
        if (isResearchAudio) {
          const itemId = (body.itemId as string).toLowerCase();
          const itemVersion = body.itemVersion as number;
          const sourceVersion = body.sourceVersion as number;
          const identity = fingerprint([projectId, document.id, researchProjectId, itemId, itemVersion, sourceVersion, role,
            body.cueId, body.acknowledgeNarrationOverlap]);
          if (isResearchAudioPrepare || !Object.hasOwn(body, "preparedReceipt")) {
            prepared = await resolveResearchAudioSource(research, researchMedia, projectId,
              researchProjectId, itemId, itemVersion, role, sourceVersion);
            if (isResearchAudioPrepare) {
              return researchResponse(200, { ok: true, preparedReceipt: fileAudioReceipts.seal({
                identity, selection, source: prepared.source, durationSamples: prepared.durationSamples,
              }) });
            }
          } else {
            const receipt = fileAudioReceipts.open(body.preparedReceipt);
            if (!receipt || receipt.identity !== identity) {
              return researchResponse(422, { error: "The prepared audio receipt is invalid or expired." });
            }
            if (receipt.selection !== selection) return staleSelection("The selected narration changed. Select the words again.");
            const live = await readAuthorizedAudioSelection(research, projectId, researchProjectId, itemId, itemVersion, role, sourceVersion);
            if (!isDeepStrictEqual(live.selection, receipt.source.researchSelection)) {
              return researchResponse(409, { error: "The saved audio selection changed. Choose the item again." });
            }
            prepared = receipt;
          }
        } else {
          const clipId = (body.clipId as string).toLowerCase();
          const clipVersion = body.clipVersion as number;
          const identity = fingerprint([projectId, document.id, researchProjectId, clipId, clipVersion,
            body.cueId, body.authorizationConfirmed, policyRequest ? body.overlapPolicy : body.acknowledgeNarrationOverlap]);
          if (isResearchClipAudioPrepare) {
            prepared = await resolveResearchClipAudioSource(research, researchMedia, projectId,
              researchProjectId, clipId, clipVersion, request.signal);
            return researchResponse(200, { ok: true, preparedReceipt: clipAudioReceipts.seal({
              identity, selection, source: prepared.source, durationSamples: prepared.durationSamples,
            }) });
          }
          const receipt = clipAudioReceipts.open(body.preparedReceipt);
          if (!receipt || receipt.identity !== identity) {
            return researchResponse(422, { error: "The prepared audio receipt is invalid or expired." });
          }
          if (receipt.selection !== selection) return staleSelection("The selected narration changed. Select the words again.");
          const pin = await readAuthorizedClipAudioPin(research, projectId, researchProjectId, clipId, clipVersion);
          if (!isDeepStrictEqual(pin, receipt.source.researchClipAudio?.snapshot)) {
            return researchResponse(409, { error: "The logged clip changed. Choose it again." });
          }
          prepared = receipt;
        }
        const result = placeResolvedResearchAudioV2(document, body.expectedDocumentRevision,
          body.cueId, role, destination, prepared, rate, body.acknowledgeNarrationOverlap === true);
        if (result.ok) lastSplit = null;
        return researchResponse(200, result);
      } catch (error) {
        if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
        if (error instanceof ResearchReadError) return researchResponse(error.status, {
          error: error.message, ...(!isResearchAudio && [401, 403].includes(error.status) ? { code: "denied" } : {}),
        });
        return researchResponse(503, { error: "Verified Research audio is unavailable." });
      }
    }
    if (isResearchInsert) {
      let body: ReturnType<typeof researchInsertRequest>;
      try { body = researchInsertRequest(await request.json()); } catch { body = null; }
      if (!body) return researchResponse(400, { error: "invalid_research_insert" });
      if (!research) return researchResponse(503, { error: "research_unavailable" });
      try {
        await research.authorizeTimelineProject(body.timelineProjectId, "edit_document");
      } catch (error) {
        if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
        return researchResponse(503, { error: "timeline_authorization_unavailable" });
      }
      let candidate: Parameters<typeof insertResearchClipBrowserV2>[1] | null;
      try {
        // A previous GET/list is never sufficient authorization to mutate a script.
        if (body.form) {
          if (!research.catalog.plainClip) return researchResponse(503, { error: "research_unavailable" });
          const projects = await research.catalog.projects();
          candidate = projects.some(({ id }) => id.toLowerCase() === body.researchProjectId.toLowerCase())
            ? await research.catalog.plainClip(body.researchProjectId, body.clipId, body.clipVersion, body.form)
            : null;
        } else {
          candidate = await authorizedResearchClip(research, body.researchProjectId, body.clipId);
        }
        if (!candidate) {
          return researchResponse(403, { error: "research_project_forbidden" });
        }
      } catch (error) {
        if (body.form && error instanceof ResearchReadError) {
          if (error.status === 409) return researchResponse(409, { error: "research_pin_changed" });
          if (error.status === 404) return researchResponse(404, { error: "research_clip_unavailable" });
          if (error.status === 401 || error.status === 403) return researchResponse(403, { error: "research_project_forbidden" });
        }
        return researchResponse(503, { error: "research_unavailable" });
      }
      if (body.placement.kind === "stash_replacement") {
        // The client cannot declare a source missing. Re-read the local host's authorized
        // file inventory immediately before the replacement, and refuse remote sessions.
        const path = `/projects/${body.timelineProjectId}/local-files`;
        const evidence = trustedAccountBrowser ? null : await localFiles(new Request(origin + "/authoring" + path), path);
        const status = evidence?.ok ? await evidence.json() as { available?: boolean; files?: { fileId: string; kind: string; original: string }[] } : null;
        const { missingFileId: fileId, rowId } = body.placement;
        if (!status?.available || !status.files?.some(file => file.fileId === fileId && file.kind === "video" && file.original === "missing")) {
          return researchResponse(409, { error: "The original is no longer confirmed missing. Choose the item again." });
        }
        // The saved row, rather than a browser-provided missing-file claim, owns the edit.
        try {
          const saved = await readSavedHead(new Request(`${origin}/v1/projects/${body.timelineProjectId}/document`, {
            headers: { authorization }, signal: request.signal,
          }));
          if (!saved.ok) return researchResponse(409, { error: "The saved Stash is unavailable. Nothing changed." });
          const head = await saved.json() as { document: ScriptDocumentV2 };
          const target = (doc: ScriptDocumentV2) => doc.stash?.flatMap(bundle => bundle.rows).find(row => row.id === rowId);
          if (!head.document || head.document.id !== body.document.id || head.document.projectId !== body.timelineProjectId ||
              !target(head.document) || !isDeepStrictEqual(target(head.document), target(body.document)) ||
              !isDeepStrictEqual(head.document.stashOutline, body.document.stashOutline) ||
              !isDeepStrictEqual(head.document.stashGroups, body.document.stashGroups)) {
            return researchResponse(409, { error: "The saved Stash changed. Choose the item again." });
          }
          await research.authorizeTimelineProject(body.timelineProjectId, "edit_document");
        }
        catch (error) {
          if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
          return researchResponse(503, { error: "timeline_authorization_unavailable" });
        }
      }
      let binding: Awaited<ReturnType<typeof resolveResearchMedia>>["binding"] | undefined;
      let gapAudio: "full" | "mute" | undefined;
      let makeId: (() => string) | undefined;
      if (body.trim) {
        if ("transcriptEvidence" in candidate) {
          return researchResponse(422, { error: "Verified Library trim is unavailable for this clip." });
        }
        if (!researchMedia || researchMedia.projectId !== body.timelineProjectId) {
          return researchResponse(404, { error: "Verified Library media is unavailable for this script." });
        }
        try {
          const pin = snapshotResearchCandidateV2(candidate);
          if (pin.clipId !== body.clipId || pin.clipVersion !== body.clipVersion || pin.researchProjectId !== body.researchProjectId) {
            return researchResponse(409, { error: "The logged clip changed." });
          }
          const rowId = randomUUID(), payloadId = randomUUID();
          const cut = await resolveResearchMedia(researchMedia, pin, rowId, payloadId, false, false, request.signal);
          binding = cut.binding;
          if (binding.mediaReferenceId !== body.trim.mediaReferenceId || binding.loggedStartFrame !== 0 ||
              cut.sourceFrameMap?.decodedPackageFrameCount !== binding.loggedEndFrame || body.trim.endFrame > binding.loggedEndFrame) {
            return researchResponse(409, { error: "The verified Library trim changed." });
          }
          if (body.placement.kind === "gap") {
            const { descriptor, sourceFrameMap } = cut;
            if (!descriptor || descriptor.owner?.kind !== "visual_only_block" || descriptor.owner.blockId !== rowId ||
                descriptor.payloadId !== payloadId || descriptor.mediaReferenceId !== binding.mediaReferenceId ||
                descriptor.sourceSnapshot?.system !== "research" || descriptor.sourceSnapshot.snapshotId !== pin.clipId ||
                descriptor.sourceSnapshot.version !== pin.clipVersion || descriptor.sourceSnapshot.probeHash !== sourceFrameMap?.probeHash ||
                binding.clipId !== pin.clipId || binding.clipVersion !== pin.clipVersion ||
                !isDeepStrictEqual(descriptor.sourceFrameMap, sourceFrameMap)) {
              return researchResponse(422, { error: "Verified Library audio is unavailable." });
            }
            gapAudio = verifiedResearchGapAudioPolicyV2(sourceFrameMap);
            if (gapAudio === undefined) return researchResponse(422, { error: "Verified Library audio is unavailable." });
            // The verified descriptor is scoped to the same fresh occurrence
            // the pure insertion will create, never to browser-supplied IDs.
            const ids = [rowId, payloadId];
            makeId = () => ids.shift() ?? randomUUID();
          }
          await research.authorizeTimelineProject(body.timelineProjectId, "edit_document");
          const fresh = await authorizedResearchClip(research, body.researchProjectId, body.clipId);
          if (!fresh || !isDeepStrictEqual(snapshotResearchCandidateV2(fresh), pin)) {
            return researchResponse(409, { error: "The logged clip changed." });
          }
          request.signal.throwIfAborted();
        } catch (error) {
          if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
          return researchResponse(422, { error: "Verified Library trim is unavailable." });
        }
      }
      const result = insertResearchClipBrowserV2(body.document, candidate, body, makeId, binding, gapAudio);
      if (result.ok) lastSplit = null;
      return researchResponse(200, result);
    }
    if (isProjection) {
      try {
        const body: unknown = await request.json();
        if (!record(body) || !exact(body, ["document",
            ...(Object.hasOwn(body, "includeTransitionMenu") ? ["includeTransitionMenu"] : []),
            ...(Object.hasOwn(body, "transitionDivider") ? ["transitionDivider"] : [])]) ||
            Object.hasOwn(body, "includeTransitionMenu") && body.includeTransitionMenu !== true ||
            !validateScriptDocumentV2(body.document).valid) {
          return Response.json({ error: "invalid_projection" }, { status: 400 });
        }
        let divider: { transitionId: string; fromRowId?: string; toRowId: string } | undefined;
        if (Object.hasOwn(body, "transitionDivider")) {
          const value = body.transitionDivider;
          if (body.includeTransitionMenu !== true || !record(value) ||
              !exact(value, ["transitionId", "toRowId", ...(Object.hasOwn(value, "fromRowId") ? ["fromRowId"] : [])]) ||
              !uuid(value.transitionId) || !uuid(value.toRowId) ||
              Object.hasOwn(value, "fromRowId") && !uuid(value.fromRowId)) {
            return Response.json({ error: "invalid_projection" }, { status: 400 });
          }
          divider = { transitionId: value.transitionId, toRowId: value.toRowId,
            ...(typeof value.fromRowId === "string" ? { fromRowId: value.fromRowId } : {}) };
        }
        // Read-only: a projection cannot create, redeem or invalidate D124 split context.
        const projection = projectPrimarySequenceV2(body.document);
        if (body.includeTransitionMenu !== true) return Response.json({ projection });
        const document = body.document as ScriptDocumentV2;
        // The ordinary projection is pure. An explicit capability request
        // may use scoped host facts, only for the current authorized saved head.
        const savedTransitions = await readProjectTransitions(document.projectId);
        let target: TransitionBuildTargetV2 | undefined;
        let inputs: unknown;
        let matchesSavedHead = false;
        // A signed-in script also adds its first Cross Dissolve from prepared timing alone.
        const curates = !trustedAccountBrowser || savedTransitions !== undefined || divider !== undefined;
        if (curates || divider && transitionEvidence?.projectId === document.projectId && transitionEvidence.preparedInputs) {
          try {
            const readHead = () => projects(new Request(
              `${origin}/v1/projects/${document.projectId}/document`, { headers: { authorization } }));
            const saved = await readHead();
            if (saved.ok) {
              const head = await saved.json() as { document: ScriptDocumentV2; revision: number; digest: string };
              matchesSavedHead = isSavedScript(head.document, document);
              if (matchesSavedHead) {
                if (curates) target = resolveTransitionTarget(head.document);
                if (divider && transitionEvidence?.projectId === document.projectId && transitionEvidence.preparedInputs) {
                  try {
                    const frozen: unknown = JSON.parse(await readFile(join(transitionEvidence.preparedInputs, "compiler-dependencies.json"), "utf8"));
                    const latest = await readHead();
                    if (latest.ok) {
                      const current = await latest.json() as typeof head;
                      matchesSavedHead = current.revision === head.revision && current.digest === head.digest &&
                        isDeepStrictEqual(current.document, head.document);
                      if (matchesSavedHead) inputs = await currentTransitionEvidence(frozen, current);
                    } else matchesSavedHead = false;
                  } catch { /* Missing evidence does not hide the saved menu. */ }
                  if (!matchesSavedHead) target = undefined;
                }
              }
            }
          } catch { matchesSavedHead = false; target = undefined; }
        }
        const projectTransitions = projectTransitionsV2(savedTransitions, document.scriptSettings);
        const deferred = curates && matchesSavedHead && target === undefined;
        const menu = projectTransitionMenuV2({ transitionMenu: projectTransitions.entries.map(entry => entry.id) }, target, target === undefined);
        const prefill = divider && transitionPrefillV2(projectTransitions,
          rowTransitionDefaultV2(document, divider.fromRowId, divider.toRowId));
        const selectedDivider = divider;
        const exactDivider = divider && rowTransitionDividerV2(document.activeDraft.blocks, divider.fromRowId, divider.toRowId);
        const fullSoundReason = exactDivider && !document.rowTransitions?.some(intent =>
          intent.id === divider!.transitionId) ? fullSoundTransitionReasonV2(exactDivider, "Swish") : undefined;
        const logicalDefault = divider && inputs !== undefined
          ? resolveAuthoringTransitionSettingsV2(document, inputs, divider) : undefined;
        const legacyDefault = target === undefined && savedTransitions === undefined && document.scriptSettings?.transitionMenu === undefined &&
          logicalDefault?.ok ? logicalDefault.settings : undefined;
        // Editing names an existing active Cross Dissolve or Swish at exactly this divider.
        const saved = divider ? document.rowTransitions?.find(item => item.id === divider.transitionId) : undefined;
        const editing = saved?.state === "active" && (saved.effect === "Cross Dissolve" || saved.effect === "Swish") &&
          saved.fromRowId === divider?.fromRowId && saved.toRowId === divider?.toRowId ? saved : undefined;
        // Legacy settings may omit alignment or use rational seconds. Resolve
        // frames only from current verified timing; never guess a rate.
        let editSettings: { durationFrames: number; alignment: "left" | "center" | "right" } | undefined;
        if (editing) {
          const { durationFrames, durationSeconds, alignment } = editing.settings as { durationFrames?: unknown;
            durationSeconds?: { numerator?: unknown; denominator?: unknown }; alignment?: unknown };
          const rate = record(inputs) && record(inputs.timeline) && record(inputs.timeline.frameRate) ? inputs.timeline.frameRate : undefined;
          const frames = typeof durationFrames === "number" ? durationFrames :
            typeof durationSeconds?.numerator === "number" && typeof durationSeconds.denominator === "number" &&
            typeof rate?.numerator === "number" && typeof rate.denominator === "number"
              ? durationSeconds.numerator * rate.numerator / (durationSeconds.denominator * rate.denominator) : undefined;
          const resolvedAlignment = alignment === undefined ? editing.fromRowId ? "center" : "right" : alignment;
          if (frames !== undefined && Number.isSafeInteger(frames) && frames > 0 && frames % 2 === 0 &&
              (resolvedAlignment === "left" || resolvedAlignment === "center" || resolvedAlignment === "right")) {
            editSettings = { durationFrames: frames, alignment: resolvedAlignment };
          }
        }
        // Say why the saved values no longer fit, so the author can fix them before a Build does.
        const checkTiming = (effect: string | undefined) => deferred && exactDivider !== undefined &&
          !!exactDivider && transitionEvidence?.projectId === document.projectId && !!transitionEvidence.preparedInputs &&
          authoringTransitionDividerShapeV2(exactDivider, effect, false);
        const editFit = (!deferred || checkTiming(editing?.effect)) && editSettings && editing?.fromRowId && divider && inputs !== undefined
          ? resolveAuthoringTransitionSettingsV2(document, inputs, divider, editSettings) : undefined;
        // Edit recovery mirrors the edit command: current geometry, then the
        // same final-candidate qualification when a target adapter is configured.
        const editQualified = target !== undefined;
        const swishLengths: { durationFrames: number; alignment: "center" }[] = [];
        if (editing?.effect === "Swish") for (let durationFrames: number = SWISH_FRAMES.longest; durationFrames >= SWISH_FRAMES.shortest; durationFrames -= 2) {
          if (durationFrames !== editSettings?.durationFrames) swishLengths.push({ durationFrames, alignment: "center" });
        }
        const editRecoveries = editing?.effect === "Cross Dissolve" && editing.fromRowId && divider && (deferred || inputs !== undefined)
          ? (["center", "left", "right"] as const).flatMap(alignment => {
            const legal: Array<{ durationFrames: number; alignment: typeof alignment }> = [];
            for (let durationFrames = 24; durationFrames >= 2; durationFrames -= 2) {
              const settings = { durationFrames, alignment };
              if (isDeepStrictEqual(settings, editing.settings) ||
                  ((!deferred || checkTiming(editing.effect)) && !resolveAuthoringTransitionSettingsV2(document, inputs, divider, settings).ok) ||
                  (deferred && (!exactDivider || !authoringTransitionDividerShapeV2(exactDivider, editing.effect, true)))) continue;
              const candidate: ScriptDocumentV2 = { ...document, rowTransitions: document.rowTransitions!.map(item =>
                item.id === editing.id ? { ...item, settings } : item) };
              if (editQualified && !validateTransitionMenuCandidateV2(document, candidate, inputs, resolveTransitionTarget(candidate),
                [{ transitionId: editing.id, choice: { menuId: CROSS_DISSOLVE_MENU_ID, settings } }]).ok) continue;
              legal.push(settings);
            }
            return legal;
          }) : undefined;
        // The short default comes from current geometry, never from a target
        // preset or a browser-supplied handle count. Other options stay exact.
        const withChoices = (entry: (typeof menu.inMenu)[number]) => ({
          ...entry,
          choices: (["opening", "adjacent"] as const).flatMap(placement => {
            const swish = entry.id === SWISH_MENU_ID;
            const short = entry.id === CROSS_DISSOLVE_MENU_ID && (target?.build === "21.1.1.10" || deferred) &&
              placement === "adjacent" && divider?.fromRowId && logicalDefault?.ok
              ? logicalDefault.settings.durationFrames : 12;
            const starting = savedTransitions?.entries.find(item => item.id === entry.id)?.startingDurationFrames;
            const lengths = swish ? [starting ?? SWISH_FRAMES.default, SWISH_FRAMES.default, SWISH_FRAMES.shortest] : [starting ?? short, short, 12, 24];
            return (placement === "opening" ? swish ? [] : [24] : [...new Set(lengths)]).map(durationFrames => {
              const settings = { durationFrames, alignment: placement === "opening" ? "right" as const : "center" as const,
                ...(entry.descriptor?.effect === "Edge Wipe" ? { angle: 180 } : {}) };
              if (deferred && divider && (!exactDivider || placement !== (divider.fromRowId ? "adjacent" : "opening") ||
                  !authoringTransitionDividerShapeV2(exactDivider, entry.descriptor?.effect, true))) {
                return { placement, settings, availability: { available: false as const, reason: "This transition cannot be placed between these rows." } };
              }
              if (!matchesSavedHead && divider) return { placement, settings, availability: {
                available: false as const, reason: "Save the current script before choosing a transition." } };
              const availability = transitionMenuRequestAvailabilityV2(entry.id, target, { placement, ...settings }, [], false, target === undefined);
              if (availability.available && deferred && divider && checkTiming(entry.descriptor?.effect) &&
                  (swish || entry.id === CROSS_DISSOLVE_MENU_ID)) {
                const candidate: ScriptDocumentV2 = { ...document, rowTransitions: [...document.rowTransitions ?? [], {
                  id: divider.transitionId, ...(divider.fromRowId ? { fromRowId: divider.fromRowId } : {}), toRowId: divider.toRowId,
                  effect: entry.descriptor!.effect, state: "active", settings,
                }] };
                const fit = inputs === undefined ? { ok: false as const,
                  reason: "Prepare current project timing and source evidence before choosing a transition." } :
                  resolveAuthoringTransitionSettingsV2(candidate, inputs, divider, settings);
                return { placement, settings, availability: fit.ok ? availability : { available: false as const, reason: fit.reason } };
              }
              return { placement, settings, availability };
            });
          }),
          // Recovery buttons are offered only for exact settings that pass
          // the same final-candidate validator on the current saved basis.
          recoveries: entry.id === SWISH_MENU_ID ? swishLengths : entry.id === CROSS_DISSOLVE_MENU_ID && editRecoveries ? editRecoveries :
            entry.id === CROSS_DISSOLVE_MENU_ID && !editing && target?.build === "21.1.1.10" &&
            selectedDivider?.fromRowId && inputs !== undefined ? (["center", "left", "right"] as const).flatMap(alignment => {
              const legal: Array<{ durationFrames: number; alignment: typeof alignment }> = [];
              for (let durationFrames = 24; durationFrames >= 2; durationFrames -= 2) {
                const settings = { durationFrames, alignment };
                const candidate: ScriptDocumentV2 = { ...document, rowTransitions: [...document.rowTransitions ?? [], {
                  id: selectedDivider.transitionId, fromRowId: selectedDivider.fromRowId!, toRowId: selectedDivider.toRowId,
                  effect: "Cross Dissolve", state: "active", settings,
                }] };
                if (validateTransitionMenuCandidateV2(document, candidate, inputs, resolveTransitionTarget(candidate),
                  [{ transitionId: selectedDivider.transitionId, choice: { menuId: entry.id, settings } }]).ok) legal.push(settings);
              }
              return legal;
            }) : [],
        });
        const editable = !trustedAccountBrowser && matchesSavedHead && savedTransitions === undefined;
        return Response.json({ projection, transitionMenu: { inMenu: menu.inMenu.map(withChoices),
          outsideMenu: menu.outsideMenu.map(withChoices) },
          projectTransitions,
          transitionPrefill: prefill ?? null,
          transitionMenuEditable: editable,
          transitionCompatibilityDeferred: target === undefined,
          ...(fullSoundReason ? { transitionFullSoundReason: fullSoundReason } : {}),
          ...(legacyDefault ? { legacyTransitionDefault: legacyDefault } : {}),
          ...(editSettings ? { transitionEditSettings: editSettings } : {}),
          ...(editFit?.ok === false ? { transitionEditProblem: editFit.reason } : {}),
          ...(editable ? {} : { transitionMenuUnavailableReason: savedTransitions ?
            "Manage the transition list in Project settings." : trustedAccountBrowser ?
              "Transition menu changes require a single-writer saved script." : "Save the current script before editing the transition menu." }) });
      } catch {
        return Response.json({ error: "invalid_projection" }, { status: 400 });
      }
    }
    if (isCommand) {
      try {
        const body = await request.json() as { document: ScriptDocumentV2; command: RowEditCommandV2;
          splitProof?: string; expectedSequenceVersion?: unknown; expectedRowEditRevision?: unknown };
        const { command, document, splitProof } = body;
        if (record(command) && ["get_row_audio_settings", "get_row_audio_waveform", "preview_row_audio_range", "preview_row_audio_source"].includes(String(command.kind))) {
          const selector: Record<string, unknown> = command;
          if (!record(body) || !exact(body, ["document", "command", "expectedRowEditRevision"]) ||
              !exact(selector, ["kind", "cueId", "expectedRevision"]) || !uuid(selector.cueId) ||
              !revision(selector.expectedRevision) || !revision(body.expectedRowEditRevision) ||
              !validateScriptDocumentV2(document).valid) return researchResponse(400, { error: "invalid_command" });
          if (selector.expectedRevision !== body.expectedRowEditRevision || selector.expectedRevision !== (document.rowEditRevision ?? 0)) {
            return researchResponse(409, { ok: false, diagnostics: [{ message: "The saved script changed. Select the cue again." }] });
          }
          try {
            const { inputs, timed, assertCurrent } = await verifiedRowAudioInputs(document, selector.cueId, researchMedia);
            const settings = projectVerifiedRowAudioGeometryV2(timed(document), selector.cueId, inputs);
            if (settings && selector.kind === "get_row_audio_settings") return researchResponse(200, { ok: true, settings });
            if (settings && researchMedia && selector.kind === "get_row_audio_waveform") {
              const bytes = await runResearchMediaWorker(researchMedia, {
                action: "saved_audio_peaks", ...preparedOnly(researchMedia), document, cueId: selector.cueId,
              }, undefined, request.signal);
              await assertCurrent();
              return new Response(new Uint8Array(bytes), { headers: { "Cache-Control": "no-store",
                "Content-Type": "application/octet-stream", "X-Content-Type-Options": "nosniff" } });
            }
            if (settings && researchMedia && (selector.kind === "preview_row_audio_range" || selector.kind === "preview_row_audio_source")) {
              const bytes = await runResearchMediaWorker(researchMedia, {
                action: "saved_audio_range_preview", ...preparedOnly(researchMedia),
                document, cueId: selector.cueId, geometry: selector.kind === "preview_row_audio_source"
                  ? { ...settings, sourceRange: { startFrame: 0, endFrame: settings.sourceFrames }, fadeInFrames: 0, fadeOutFrames: 0 }
                  : settings,
              }, undefined, request.signal);
              await assertCurrent();
              return new Response(new Uint8Array(bytes), { headers: { "Cache-Control": "no-store",
                "Content-Type": "audio/wav", "X-Content-Type-Options": "nosniff" } });
            }
          } catch (error) {
            if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
            if (error instanceof ResearchReadError) return researchResponse(error.status, { error: "research_audio_unavailable" });
          }
          return researchResponse(422, { ok: false, diagnostics: [{ message: researchMedia?.preparedInputs ? "Current verified source and timeline timing are required." : audioTimingRefusal(researchMedia) }] });
        }
        if (record(command) && ["get_music_cue_settings", "set_music_cue_source_trim", "set_music_cue_fade_out"].includes(String(command.kind))) {
          const selector: Record<string, unknown> = command;
          const reading = selector.kind === "get_music_cue_settings";
          const keys = ["kind", "cueId", "expectedRevision", ...(reading ? [] :
            [selector.kind === "set_music_cue_source_trim" ? "sourceInFrame" : "fadeOutMs"])];
          if (!record(body) || !exact(body, ["document", "command", "expectedRowEditRevision"]) ||
              !exact(selector, keys) || !uuid(selector.cueId) || !revision(selector.expectedRevision) ||
              !revision(body.expectedRowEditRevision) || !validateScriptDocumentV2(document).valid) {
            return researchResponse(400, { error: "invalid_command" });
          }
          const refuse = (message: string, status = 422) => researchResponse(status, { ok: false, diagnostics: [{ message }] });
          const stale = () => refuse("The saved script changed. Select the music cue again.", 409);
          if (selector.expectedRevision !== body.expectedRowEditRevision ||
              selector.expectedRevision !== (document.rowEditRevision ?? 0)) return stale();
          if (researchMedia?.projectId !== document.projectId) {
            return refuse("This project's sounds can't be reached right now. Reload the page and try again.");
          }
          try {
            await authorizeTimelineProject?.(document.projectId, "edit_document");
            const readHead = () => projects(new Request(`${origin}/v1/projects/${document.projectId}/document`, { headers: { authorization } }));
            const saved = await readHead();
            if (!saved.ok) return saved;
            const head = await saved.json() as { document: ScriptDocumentV2; revision: number; digest: string };
            if (!isSavedScript(head.document, document)) return stale();
            const holdMs = await projectVisualHoldMs(document.projectId);
            const { request: timing, timed } = await audioTiming(researchMedia, head.document, holdMs);
            const inputs: unknown = JSON.parse((await runResearchMediaWorker(researchMedia, {
              action: "music_settings_inputs", ...timing, document: head.document, holdMs,
            })).toString());
            await authorizeTimelineProject?.(document.projectId, "edit_document");
            const latest = await readHead();
            if (!latest.ok) return latest;
            const current = await latest.json() as typeof head;
            if (current.revision !== head.revision || current.digest !== head.digest ||
                holdMs !== await projectVisualHoldMs(document.projectId)) return stale();
            if (reading) {
              const settings = projectMusicCueSettingsV2(timed(head.document), selector.cueId, inputs);
              return settings ? researchResponse(200, { ok: true, settings }) :
                refuse(audioTimingRefusal(researchMedia));
            }
            const edited = editMusicCueSettingsV2(timed(head.document), body.expectedRowEditRevision,
              selector as MusicCueSettingsCommandV2, inputs);
            // Only the cue and its revision change; the rest of the script is the saved one.
            const { rowAudioSpans, rowEditRevision } = edited.document;
            const result = { ...edited, document: !edited.ok ? head.document : { ...head.document,
              ...(rowAudioSpans && { rowAudioSpans }), ...(rowEditRevision !== undefined && { rowEditRevision }) } };
            if (result.ok) lastSplit = null;
            return researchResponse(200, result);
          } catch (error) {
            if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
            return refuse(audioTimingRefusal(researchMedia));
          }
        }
        if (record(command) && command.kind === "create_row_audio_span") {
          const selector: Record<string, unknown> = command;
          const { selection } = selector;
          // The browser identifies the catalog item and version. The host prepares the pin.
          if (!record(body) || !exact(body, ["document", "command", "expectedRowEditRevision"]) ||
              !exact(selector, ["kind", "cueId", "rowId", "expectedRowVersion", "selection"]) ||
              !uuid(command.cueId) || !uuid(command.rowId) ||
              !Number.isSafeInteger(command.expectedRowVersion) || command.expectedRowVersion <= 0 ||
              !Number.isSafeInteger(body.expectedRowEditRevision) || (body.expectedRowEditRevision as number) < 0 ||
              !record(selection) || !uuid(selection.researchProjectId) ||
              !validateScriptDocumentV2(document).valid) {
            return researchResponse(400, { error: "invalid_command" });
          }
          const row = document.activeDraft.blocks.find((block) => block.id === command.rowId);
          if (body.expectedRowEditRevision !== (document.rowEditRevision ?? 0) ||
              row?.version !== command.expectedRowVersion) {
            return researchResponse(409, { ok: false, diagnostics: [{
              message: "The script row changed. Reopen the saved script and choose audio again.",
            }] });
          }
          const unavailable = () => researchResponse(503, { ok: false, diagnostics: [{ message: "Research audio is unavailable." }] });
          if (!research) return unavailable();
          try {
            const { researchProjectId } = selection;
            let prepared: PreparedResearchMusic & { startingLevelRole?: ResearchAudioRole };
            if (exact(selection, ["researchProjectId", "itemId", "itemVersion", "sourceVersion"])) {
              if (!uuid(selection.itemId) || !revision(selection.itemVersion) || selection.itemVersion === 0 ||
                  !revision(selection.sourceVersion) || selection.sourceVersion === 0) {
                return researchResponse(400, { error: "invalid_command" });
              }
              if (!researchMedia) return unavailable();
              prepared = await resolveResearchAudioSource(research, researchMedia, document.projectId,
                researchProjectId.toLowerCase(), selection.itemId.toLowerCase(),
                selection.itemVersion, undefined, selection.sourceVersion);
            } else {
              prepared = await resolveResearchMusicSource(research, researchMedia, document.projectId,
                researchProjectId, selection);
            }
            const { source, startingLevelRole } = prepared;
            const result = applyRowEditV2(document, body.expectedRowEditRevision, {
              kind: "create_row_audio_span", cueId: command.cueId, rowId: command.rowId,
              expectedRowVersion: command.expectedRowVersion, source,
              ...(startingLevelRole === undefined ? {} : { startingLevelRole }),
            }, undefined, undefined, [source]);
            if (result.ok) lastSplit = null;
            return researchResponse(200, result);
          } catch (error) {
            if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
            if (error instanceof ResearchReadError) return researchResponse(error.status, { ok: false,
              diagnostics: [{ message: error.message }] });
            return unavailable();
          }
        }
        if (record(command) && VISUAL_KINDS.has(String(command.kind))) {
          const visual = visualCommand(command);
          if (!visual || !record(body) || !exact(body, ["document", "command", "expectedSequenceVersion"]) ||
              !Number.isSafeInteger(body.expectedSequenceVersion) ||
              (body.expectedSequenceVersion as number) < 0 ||
              !validateScriptDocumentV2(document).valid) {
            return Response.json({ error: "invalid_command" }, { status: 400 });
          }
          // A Viewer is refused the change itself, not only its saving.
          try { await authorizeTimelineProject?.(document.projectId, "edit_document"); }
          catch (error) {
            if (error instanceof ProjectAuthError) return Response.json({ error: error.code }, { status: error.status });
            throw error;
          }
          const projectHoldMs = visual.kind === "move_visual_to_row" &&
            usesProjectVisualHold(document.activeDraft.blocks.find((block) => block.id === visual.destinationBlockId))
            ? await projectVisualHoldMs(document.projectId) : undefined;
          const result = applyVisualSequenceEditV2(document, body.expectedSequenceVersion as number, visual, projectHoldMs);
          if (result.ok) lastSplit = null; // Any successful visual edit breaks immediate split restoration.
          return Response.json(result);
        }
        if (record(command) && (REVISIONED_ROW_KINDS.has(String(command.kind)) ||
            CARD_STASH_KINDS.has(String(command.kind)) && Object.hasOwn(body, "expectedRowEditRevision"))) {
          const rowCommand = revisionedRowCommand(command);
          if (!rowCommand || !record(body) || !exact(body, ["document", "command", "expectedRowEditRevision"]) ||
              !Number.isSafeInteger(body.expectedRowEditRevision) || (body.expectedRowEditRevision as number) < 0) {
            return Response.json({ error: "invalid_command" }, { status: 400 });
          }
          const validation = validateScriptDocumentV2(document);
          // Allow the existing row model to repair a stale music match, but do
          // not relax document validation for other edits or unrelated errors.
          const clearingMatch = rowCommand.kind === "set_visual_only_audio_match" && rowCommand.cueId === null;
          if (!validation.valid && !(clearingMatch && validation.diagnostics.every((item) =>
              item.severity === "warning" || item.code === "MUSIC_MATCH_INVALID"))) {
            return Response.json({ error: "invalid_command" }, { status: 400 });
          }
          if (rowCommand.kind === "set_visual_only_clip_audio_policy") {
            const expected = body.expectedRowEditRevision as number;
            const reduce = (trusted?: TrustedStandaloneClipSoundV2) => applyRowEditV2(document, expected, rowCommand,
              undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, trusted);
            const refuse = (code: string, message: string) => Response.json({ ok: false, document,
              diagnostics: [{ code, jsonPath: "/activeDraft/blocks", message }] });
            try {
              await authorizeTimelineProject?.(document.projectId, "edit_document");
              const readHead = () => projects(new Request(`${origin}/v1/projects/${document.projectId}/document`, { headers: { authorization } }));
              const saved = await readHead();
              if (!saved.ok) return saved;
              const head = await saved.json() as DocumentView;
              const content = (script: ScriptDocumentV2) => {
                const rest: Partial<ScriptDocumentV2> = { ...script };
                delete rest.liveHeadSequence;
                delete rest.liveStateVector;
                delete rest.liveContentHash;
                return rest;
              };
              if (!isDeepStrictEqual(head.document, document) &&
                  !(trustedAccountBrowser && isDeepStrictEqual(content(head.document), content(document)))) {
                return refuse("CLIP_SOUND_STALE", "The saved script changed. Open the clip menu again.");
              }
              const preliminary = reduce();
              if (preliminary.ok || preliminary.diagnostics[0]?.code !== "CLIP_SOUND_UNVERIFIED") {
                if (preliminary.ok) lastSplit = null;
                return Response.json(preliminary);
              }
              const row = standaloneClipSoundOwnerV2(head.document, rowCommand.rowId, rowCommand.payloadId);
              if (!row || !researchMedia || !research) return Response.json(preliminary);
              let quietHistoryRevision: number | undefined;
              if (rowCommand.policy === "quiet") {
                if (rowCommand.historyRevision >= head.revision) return refuse("CLIP_SOUND_HISTORY", "The saved Quiet history is unavailable.");
                const prior = await projects(new Request(`${origin}/v1/projects/${document.projectId}/history/${rowCommand.historyRevision}`, { headers: { authorization } }));
                if (!prior.ok) return prior;
                const historical = await prior.json() as DocumentView;
                const previous = standaloneClipSoundOwnerV2(historical.document, row.id, row.payload.payloadId);
                if (historical.revision !== rowCommand.historyRevision || historical.document.id !== document.id ||
                    historical.document.projectId !== document.projectId || previous?.payload.audioPolicy !== "quiet" ||
                    !isDeepStrictEqual(previous.researchClip, row.researchClip) ||
                    !isDeepStrictEqual(previous.frameBinding, row.frameBinding) ||
                    !isDeepStrictEqual(previous.payload.source, row.payload.source) ||
                    !isDeepStrictEqual(previous.visualOnlyTiming, row.visualOnlyTiming)) {
                  return refuse("CLIP_SOUND_HISTORY", "The saved Quiet history is unavailable.");
                }
                quietHistoryRevision = historical.revision;
              }
              const audio = await verifyStandaloneClipSound(researchMedia, research, document.projectId, row, request.signal);
              if (audio === undefined) return Response.json(preliminary);
              await authorizeTimelineProject?.(document.projectId, "edit_document");
              const latest = await readHead();
              if (!latest.ok) return latest;
              const current = await latest.json() as DocumentView;
              if (current.revision !== head.revision || current.digest !== head.digest ||
                  !isDeepStrictEqual(current.document, head.document)) return refuse("CLIP_SOUND_STALE", "The saved script changed. Open the clip menu again.");
              request.signal.throwIfAborted();
              const result = reduce({ row, audio, ...(quietHistoryRevision === undefined ? {} : { quietHistoryRevision }) });
              if (result.ok) {
                admitVerifiedStandaloneClipSound(head.revision, head.document, result.document);
                lastSplit = null;
              }
              return Response.json(result);
            } catch (error) {
              if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
              if (error instanceof ResearchReadError) return researchResponse(error.status, { error: "research_audio_unavailable" });
              return refuse("CLIP_SOUND_UNVERIFIED", "Verified clip audio is unavailable.");
            }
          }
          if (rowCommand.kind === "edit_saved_row_audio" && (rowCommand.edit.kind === "timing" || rowCommand.edit.kind === "fades")) {
            const expected = body.expectedRowEditRevision as number;
            if (expected !== (document.rowEditRevision ?? 0) || expected !== rowCommand.expectedRevision) {
              return Response.json(applyRowEditV2(document, expected, rowCommand));
            }
            const refuse = (message: string) => Response.json({ ok: false, document, diagnostics: [{
              code: "ROW_AUDIO_TIMING_UNAVAILABLE", jsonPath: "/rowAudioSpans", message,
            }] });
            try {
              const { inputs, timed } = await verifiedRowAudioInputs(document, rowCommand.cueId, researchMedia);
              const ceiling = resolveSavedRowAudioSourceFramesV2(document, inputs, rowCommand.cueId);
              if (ceiling === undefined) return refuse("The exact audio source is unavailable.");
              const result = applyRowEditV2(document, expected, rowCommand, undefined, undefined, undefined, ceiling);
              if (!result.ok) return Response.json(result);
              const problem = verifiedRowAudioCandidateProblemV2(timed(result.document), rowCommand.cueId, inputs);
              if (problem) return refuse(problem);
              lastSplit = null;
              return Response.json(result);
            } catch (error) {
              if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
              if (error instanceof ResearchReadError) return researchResponse(error.status, { error: "research_audio_unavailable" });
              return refuse(audioTimingRefusal(researchMedia));
            }
          }
          if (rowCommand.kind === "edit_presenter_choices" || rowCommand.kind === "edit_intro_outro" || rowCommand.kind === "set_quote_passage_highlight" ||
              rowCommand.kind === "rename_visual_placement" || rowCommand.kind === "add_visual_to_wordless_row" || CARD_STASH_KINDS.has(rowCommand.kind)) {
            // Refuse preparation as well as persistence for a Viewer.
            try { await authorizeTimelineProject?.(document.projectId, "edit_document"); }
            catch (error) {
              if (error instanceof ProjectAuthError) return Response.json({ error: error.code }, { status: error.status });
              throw error;
            }
          }
          if (rowCommand.kind === "set_quote_passage_highlight") {
            const result = await prepareQuotePassageHighlight(document, body.expectedRowEditRevision as number,
              rowCommand, research?.catalog);
            if (result.ok) lastSplit = null;
            return Response.json(result);
          }
          if (rowCommand.kind === "edit_presenter_choices" &&
              body.expectedRowEditRevision === (document.rowEditRevision ?? 0) &&
              rowCommand.changes.some((change) => change.kind === "set_shortlist" && !change.shortlisted)) {
            const read = (part: string) => projects(new Request(
              `${origin}/v1/projects/${document.projectId}/presenter-recordings${part}`, { headers: { authorization } }));
            const response = await read("");
            if (!response.ok) return response;
            const { recordings } = await response.json() as PresenterRecordingsV1;
            const soundHashes = new Set(recordings.filter((recording) => !recording.hasPicture).map(({ file }) => file.sha256));
            const paired = recordings.filter((recording) => recording.hasPicture && recording.sync.state === "paired" &&
              recording.separateSound && soundHashes.has(recording.separateSound.sha256));
            const usedHashes = new Set(paired.map((recording) => recording.separateSound!.sha256));
            const relevant = [...paired, ...recordings.filter((recording) => !recording.hasPicture && usedHashes.has(recording.file.sha256))];
            const fetched = await Promise.all([...new Set(relevant.map(({ latestAnalysisId }) => latestAnalysisId))]
              .map((id) => read(`/analyses/${id}`)));
            const failure = fetched.find((analysis) => !analysis.ok);
            if (failure) return failure;
            const analyses = await Promise.all(fetched.map((analysis) => analysis.json() as Promise<PresenterAnalysisV1>));
            const result = applyRowEditV2(document, body.expectedRowEditRevision, rowCommand,
              undefined, undefined, undefined, undefined, undefined, undefined, undefined,
              presenterPairedTakeIds({ recordings, analyses }));
            if (result.ok) lastSplit = null;
            return Response.json(result);
          }
          let needsProjectHold = false;
          const blocks = document.activeDraft.blocks;
          if (rowCommand.kind === "add_visual_to_wordless_row") {
            needsProjectHold = usesProjectVisualHold(blocks.find((block) => block.id === rowCommand.rowId));
          } else if (rowCommand.kind === "move_wordless_visual") {
            const source = blocks.find((block) => block.id === rowCommand.sourceRowId);
            const destination = blocks.find((block) => block.id === rowCommand.destinationRowId);
            const wordlessDestination = destination?.type === "visual_only" ||
              destination?.type === "narration" && destination.text === "";
            needsProjectHold = usesProjectVisualHold(destination) ||
              wordlessDestination && usesProjectVisualHold(source) && source.payload.payloadId === rowCommand.payloadId;
          }
          if (rowCommand.kind === "set_visual_only_audio_match" && rowCommand.cueId !== null &&
              body.expectedRowEditRevision === (document.rowEditRevision ?? 0)) {
            const match = projectVisualAudioMatchesV2(document).find((item) =>
              item.rowId === rowCommand.rowId && item.payloadId === rowCommand.payloadId);
            if (!match?.choices.some((choice) => choice.cueId === rowCommand.cueId)) {
              return Response.json({ ok: false, document, diagnostics: [{ code: "VISUAL_AUDIO_MATCH_INVALID",
                jsonPath: "/rowAudioSpans", message: "Choose an eligible saved music cue spanning this visual row." }] });
            }
          }
          let verifiedSourceFrames: number | undefined;
          if (rowCommand.kind === "edit_saved_row_audio" && rowCommand.edit.kind !== "delete") {
            const span = document.rowAudioSpans?.find(item => item.id === rowCommand.cueId);
            if (span && rowCommand.edit.kind === "level" && rowCommand.edit.level === "low") {
              try {
                await authorizeTimelineProject?.(document.projectId, "edit_document");
                const { lowDb } = await projectAudioSettings(document.projectId);
                const gain = rowAudioLevelGainDbV2(span, "low", lowDb);
                if (!gain.ok) return Response.json({ ok: false, document, diagnostics: [{
                  code: "ROW_AUDIO_GAIN_INVALID", jsonPath: "/rowAudioSpans", message: gain.message,
                }] });
              } catch (error) {
                if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
                return researchResponse(503, { error: "project_audio_settings_unavailable" });
              }
            }
            const pin = span?.source.researchSelection;
            if (pin) {
              try {
                if (!research?.catalog.audioSelection) throw new Error("Audio source is unavailable.");
                await research.authorizeTimelineProject(document.projectId, "edit_document");
                if (!(await research.catalog.projects()).some(project => project.id.toLowerCase() === pin.researchProjectId.toLowerCase())) {
                  return researchResponse(403, { error: "research_project_forbidden" });
                }
                const current = await research.catalog.audioSelection(pin.researchProjectId, pin.itemId, pin.itemVersion,
                  { verifyUnassignedPlayback: true });
                if ((current.status !== "candidate" && current.status !== "unassigned") || !Object.entries(pin).every(([key, expected]) =>
                    Reflect.get(current.selection, key) === expected)) {
                  return researchResponse(409, { error: "research_audio_changed" });
                }
              } catch (error) {
                if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
                if (error instanceof ResearchReadError) return researchResponse(error.status, { error: "research_audio_unavailable" });
                return researchResponse(503, { error: "research_audio_unavailable" });
              }
            }
          }
          if (rowCommand.kind === "edit_saved_row_audio" && rowCommand.edit.kind === "trim" &&
              researchMedia?.projectId === document.projectId) {
            try {
              const frozen = researchMedia.preparedInputs
                ? JSON.parse(await readFile(join(researchMedia.preparedInputs, "compiler-dependencies.json"), "utf8")) as unknown
                : (await verifiedRowAudioInputs(document, rowCommand.cueId, researchMedia)).inputs;
              verifiedSourceFrames = resolveSavedRowAudioSourceFramesV2(document, frozen, rowCommand.cueId);
            } catch { /* Without a verified ceiling, the model permits only the known saved window. */ }
            const clip = document.rowAudioSpans?.find(span => span.id === rowCommand.cueId)?.source.researchClipAudio;
            if (clip && verifiedSourceFrames === undefined && body.expectedRowEditRevision === (document.rowEditRevision ?? 0)) {
              // A freshly placed clip need not occur in the previous compiler
              // inputs. Reuse the exact project-local PCM verifier, without
              // acquiring the clip again or trusting a browser duration.
              try {
                await authorizeTimelineProject?.(document.projectId, "edit_document");
                const readHead = () => projects(new Request(`${origin}/v1/projects/${document.projectId}/document`, { headers: { authorization } }));
                const saved = await readHead();
                if (!saved.ok) return saved;
                const head = await saved.json() as DocumentView;
                if (isDeepStrictEqual(head.document, document) && research) {
                  const { researchProjectId, clipId, clipVersion } = clip.snapshot;
                  const pin = await readAuthorizedClipAudioPin(research, document.projectId, researchProjectId, clipId, clipVersion);
                  if (!isDeepStrictEqual(pin, clip.snapshot)) return researchResponse(409, { error: "research_audio_changed" });
                  const rate = await audioFrameRate(researchMedia, document.projectId);
                  const result: unknown = JSON.parse((await runResearchMediaWorker(researchMedia, {
                    action: "saved_clip_audio_duration", document: head.document, cueId: rowCommand.cueId,
                  })).toString());
                  await authorizeTimelineProject?.(document.projectId, "edit_document");
                  const latest = await readHead();
                  if (!latest.ok) return latest;
                  const current = await latest.json() as DocumentView;
                  if (current.revision !== head.revision || current.digest !== head.digest ||
                      !isDeepStrictEqual(rate, await audioFrameRate(researchMedia, document.projectId))) {
                    return researchResponse(409, { error: "research_audio_changed" });
                  }
                  if (record(result) && revision(result.durationSamples) && result.durationSamples > 0 &&
                      result.durationSamples === clip.endSample - clip.firstSample) {
                    verifiedSourceFrames = availableMusicFrames(result.durationSamples, 48000, rate);
                  }
                }
              } catch (error) {
                if (error instanceof ProjectAuthError) return researchResponse(error.status, { error: error.code });
                if (error instanceof ResearchReadError) return researchResponse(error.status, { error: "research_audio_unavailable" });
                // No new source ceiling is available. Preserve the existing
                // contract's conservative handling of the known saved window.
              }
            }
          }
          const projectHoldMs = needsProjectHold ? await projectVisualHoldMs(document.projectId) : undefined;
          // The client submits intent, not media geometry. Only the configured
          // project's current saved head may use its trusted frozen inputs.
          // No evidence is necessary to remove a saved or reviewed intent.
          let transitionInputs: unknown;
          const savedTransitions = rowCommand.kind === "set_transition_menu" || rowCommand.kind === "add_row_transition" || rowCommand.kind === "edit_row_transition"
            ? await readProjectTransitions(document.projectId) : undefined;
          const menuCommand = rowCommand.kind === "set_transition_menu" ||
            rowCommand.kind === "add_row_transition" && rowCommand.choice !== undefined;
          const legacyGeometry = rowCommand.kind === "add_row_transition" || rowCommand.kind === "edit_row_transition";
          const refuseMenu = (message: string) => Response.json({ ok: false, document, diagnostics: [{
            code: "ROW_TRANSITION_UNAVAILABLE", jsonPath: "/scriptSettings/transitionMenu", message,
          }] });
          // Curation uses the settings transaction. The legacy live path
          // cannot confirm changes to the menu and row intent together.
          if (savedTransitions && rowCommand.kind === "set_transition_menu") {
            return refuseMenu("Save the transition list in Project settings.");
          }
          if (savedTransitions && rowCommand.kind === "add_row_transition" && rowCommand.choice === undefined) {
            return refuseMenu("Choose an effect from the project transition list.");
          }
          if (trustedAccountBrowser && rowCommand.kind === "set_transition_menu") {
            return refuseMenu("Transition menu changes require a single-writer saved script; live collaboration cannot confirm them atomically.");
          }
          let currentMenuHead = false;
          let target: TransitionBuildTargetV2 | undefined;
          if ((menuCommand || legacyGeometry) && body.expectedRowEditRevision === (document.rowEditRevision ?? 0)) {
            try {
              await authorizeTimelineProject?.(document.projectId,
                rowCommand.kind === "set_transition_menu" ? "manage_settings" : "edit_document");
              const readProject = (path: string) => projects(new Request(
                `${origin}/v1/projects/${document.projectId}/${path}`, { headers: { authorization } }));
              const saved = await readProject("document");
              if (saved.ok) {
                const head = await saved.json() as DocumentView;
                if (isSavedScript(head.document, document)) {
                  const scoped = transitionEvidence?.projectId === document.projectId ? transitionEvidence : undefined;
                  let frozen: unknown;
                  if (scoped?.preparedInputs) {
                    try {
                      frozen = JSON.parse(await readFile(join(scoped.preparedInputs, "compiler-dependencies.json"), "utf8")) as unknown;
                    } catch { /* Menu-only actions do not need timing. */ }
                  }
                  if (menuCommand || legacyGeometry) target = resolveTransitionTarget(head.document);
                  const latest = await readProject("document");
                  if (latest.ok) {
                    const current = await latest.json() as typeof head;
                    if (current.revision === head.revision && current.digest === head.digest &&
                        isDeepStrictEqual(current.document, head.document)) {
                      currentMenuHead = true;
                      // Storage revision is independent of the live sequence.
                      transitionInputs = await currentTransitionEvidence(frozen, current);
                    }
                  }
                }
              }
            } catch { /* Fail closed; no unverified geometry or head admission. */ }
          }
          if ((menuCommand || rowCommand.kind === "edit_row_transition") && body.expectedRowEditRevision === (document.rowEditRevision ?? 0) && !currentMenuHead) {
            return refuseMenu("The saved script changed or could not be verified. Open the current script and review the transition menu again.");
          }
          const result = applyRowEditV2(document, body.expectedRowEditRevision as number, rowCommand, projectHoldMs,
            undefined, undefined, verifiedSourceFrames,
            transitionInputs === undefined ? undefined : (current, divider, settings) =>
              resolveAuthoringTransitionSettingsV2(current, transitionInputs, divider, settings),
            (menuCommand || target !== undefined && legacyGeometry || rowCommand.kind === "edit_row_transition") && currentMenuHead ? {
              ...(target === undefined ? {} : { target }),
              ...(savedTransitions ? { menuIds: savedTransitions.entries.map(entry => entry.id) } : {}),
              ...(target === undefined ? { authoringWithoutTarget: true,
                requirePreparedTiming: transitionEvidence?.projectId === document.projectId && !!transitionEvidence.preparedInputs } : {}),
              validateCandidate: (original, candidate, choices) =>
                validateTransitionMenuCandidateV2(original, candidate, transitionInputs,
                  resolveTransitionTarget(candidate), choices),
            } : undefined);
          if (result.ok) lastSplit = null;
          return Response.json(result);
        }
        if (!record(command) || typeof command.kind !== "string" || command.kind === "trim_research_clip" ||
            Object.hasOwn(body, "expectedSequenceVersion") || Object.hasOwn(body, "expectedRowEditRevision")) {
          return Response.json({ error: "invalid_command" }, { status: 400 });
        }
        if (splitProof !== undefined) {
          const validProof = typeof splitProof === "string" && PROOF.test(splitProof) && lastSplit &&
            timingSafeEqual(Buffer.from(splitProof, "hex"), Buffer.from(lastSplit.proof, "hex"));
          const validJoin = command?.kind === "join_rows" && command.direction === "previous" &&
            command.rowId === lastSplit?.newRowId && command.words === null;
          const validDocument = lastSplit && JSON.stringify(document) === lastSplit.documentJson &&
            document.rowEditRevision === lastSplit.session.revision;
          if (!validProof || !validJoin || !validDocument) {
            return Response.json({ ok: false, document, diagnostics: [{
              code: "ROW_SPLIT_CONTEXT_STALE", jsonPath: "/activeDraft",
              message: "The immediate split restoration is no longer available.",
            }] });
          }
          const session = lastSplit!.session;
          lastSplit = null;
          return Response.json(session.apply(command));
        }
        if (command?.kind === "split_row") {
          const session = createRowEditSessionV2(document);
          const result = session.apply(command);
          if (!result.ok) return Response.json(result);
          const proof = randomBytes(32).toString("hex");
          lastSplit = {
            proof, rowId: command.rowId, newRowId: command.newRowId,
            documentJson: JSON.stringify(result.document), session,
          };
          return Response.json({ ...result, splitProof: proof });
        }
        if (CARD_STASH_KINDS.has(command.kind) || command.kind === "stash_selected_words") {
          try { await authorizeTimelineProject?.(document.projectId, "edit_document"); }
          catch (error) {
            if (error instanceof ProjectAuthError) return Response.json({ error: error.code }, { status: error.status });
            throw error;
          }
        }
        const result = applyRowEditV2(document, document.rowEditRevision ?? 0, command);
        if (result.ok) {
          lastSplit = null;
          if (result.stashWordPlacements?.length) await prepareStashWordPlacements?.(document.projectId,
            request.headers.get("x-vera-write-session") || undefined, result.stashWordPlacements);
        }
        delete result.stashWordPlacements;
        delete result.reversibleStashCopyId;
        return Response.json(result);
      } catch {
        return Response.json({ error: "invalid_command" }, { status: 400 });
      }
    }
    if (isVisualCommand || isVisualPreview) {
      try {
        const input: unknown = await request.json();
        if (isVisualPreview && record(input) && input.kind === "replay_presenter_cover") {
          const { document: supplied, expected, desired, rowId } = input;
          if (!exact(input, ["kind", "document", "expected", "desired", "rowId"]) || !uuid(rowId) ||
              !validateScriptDocumentV2(supplied).valid || !record(expected) || !record(desired)) {
            return Response.json({ error: "invalid_cover_history" }, { status: 400 });
          }
          const document = supplied as ScriptDocumentV2;
          const row = document.activeDraft.blocks.find(block => block.id === rowId);
          if (row?.type !== "narration") return Response.json({ error: "cover_history_changed" }, { status: 409 });
          const [before, after] = [expected, desired].map(({ primaryVisualSequence, unattachedVisuals }) => {
            const snapshot = { ...row, primaryVisualSequence, unattachedVisuals } as typeof row;
            const blocks = document.activeDraft.blocks.map(block => block === row ? snapshot : block);
            return validateScriptDocumentV2({ ...document, activeDraft: { ...document.activeDraft, blocks } }).valid ? snapshot : null;
          });
          if (!before || !after || !replayCoverCoverageV2(row, before, after) || !validateScriptDocumentV2(document).valid) {
            return Response.json({ error: "cover_history_changed" }, { status: 409 });
          }
          return Response.json({ ok: true, document });
        }
        const body = input as {
          document?: ScriptDocumentV2;
          command?: VisualSequenceEditCommandV2;
          expectedSequenceVersion?: number;
        };
        const { document, command, expectedSequenceVersion } = body;
        if (!record(body) || !exact(body, ["document", "command", "expectedSequenceVersion"]) ||
            !document || !validateScriptDocumentV2(document).valid || !record(command) ||
            !AUTHORING_VISUAL_KINDS.has(command.kind) ||
            ((command.kind === "set_research_still_credit" || command.kind === "set_on_camera_framing" || command.kind === "set_on_camera_framing_range") && !visualCommand(command)) ||
            !Number.isSafeInteger(expectedSequenceVersion) || expectedSequenceVersion! < 0) {
          return Response.json({ error: "invalid_visual_command" }, { status: 400 });
        }
        if (isVisualCommand) {
          try { await authorizeTimelineProject?.(document.projectId, "edit_document"); }
          catch (error) {
            if (error instanceof ProjectAuthError) return Response.json({ error: error.code }, { status: error.status });
            throw error;
          }
        }
        const result = applyVisualSequenceEditV2(document, expectedSequenceVersion!, command);
        // Read-only Reselect previews must not consume the one-time proof for
        // immediately restoring a split. Only a committed edit breaks it.
        if (result.ok && isVisualCommand) lastSplit = null;
        return Response.json(result.ok ? { ...result, projection: projectPrimarySequenceV2(result.document) } : result);
      } catch {
        return Response.json({ error: "invalid_visual_command" }, { status: 400 });
      }
    }
    const headers = new Headers({ authorization });
    const contentType = request.headers.get("content-type");
    if (contentType) headers.set("content-type", contentType);
    if (historyRoute && request.headers.get(HISTORY_FIRST_NAMES) === "1") headers.set(HISTORY_FIRST_NAMES, "1");
    const assetHeaders = countdownRoute ? COUNTDOWN_FRAME_HEADERS : imageRoute ? PRESENTER_IMAGE_HEADERS : presenterMedia ? ["range"] : [];
    for (const key of assetHeaders) {
      const value = request.headers.get(key);
      if (value !== null) headers.set(key, value);
    }
    if ((isPageAuthoring || PRESENTER_EDIT_PREVIEW.test(path)) && trustedAccountBrowser) {
      const lease = request.headers.get("x-vera-write-session");
      if (lease) headers.set("x-vera-write-session", lease);
    }
    const query = historyRoute || isPageAuthoring || presenterMedia || isSettingsBrowserRead(path, request.method) || presenterTakes ? url.search : "";
    const response = await projects(new Request(`${origin}/v1${path}${query}`, {
      method: request.method,
      headers,
      body: request.body ? await request.arrayBuffer() : null,
      ...((presenterMedia || presenterImport) && { signal: request.signal }),
    }));
    if (presenterMedia && path.endsWith("/preview") && response.ok) {
      response.headers.append("Set-Cookie", presenterVideoCookie(authorization, origin, url.pathname + "/video"));
    }
    return response;
  };
  return { launchCode: launchProof.toString("hex"), handle, canReadLargeBody, closePreview: () => preview?.close() };
}
