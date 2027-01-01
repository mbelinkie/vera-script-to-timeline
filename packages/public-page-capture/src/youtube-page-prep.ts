/**
 * #165: turn the saved YouTube page of each placed clip into compiler input.
 *
 * Nothing here captures or fetches a page. The host's ports authorize every
 * read; the stored copy only gives the renderer a path and never grants access.
 */
import {
  findYouTubePresentationOwnerV2, isDefaultYouTubeMoveV2, resolveYouTubePresentationV2,
} from "@vera/contracts/authoring-v2";
import { sourceFramesForDurationV2 } from "@vera/contracts/compiler-core-v2";
import type { ResearchPresentationTiming } from "@vera/contracts/research-presentation-timing";
import type {
  PixelSizeV1, RationalRate, ScriptDocumentV2, StandaloneVisualPayloadV2, VisualOnlyTimingV2,
  YouTubePageInputV1, YouTubePresentationCapturePinV2, YouTubePresentationCropV2, YouTubePresentationV2,
} from "@vera/contracts/v2";
import { PAGE_HEIGHT, PAGE_WIDTH } from "@vera/contracts/youtube-presentation-evaluator";
import { youTubeStillFraming } from "@vera/contracts/youtube-page-composite";

import { sha256 } from "./crypto.js";
import { publishPinnedPageStill } from "./prep-media.js";
import { RasterVerificationError, verifyPngWithinBounds } from "./raster.js";

const PAGE_LIMITS = { maxWidth: 3840, maxHeight: 8640, maxBytes: 32 * 1024 * 1024, maxPixels: 3840 * 8640 };
const TOP: YouTubePresentationCropV2 = { x: 0, y: 0, width: PAGE_WIDTH };

export interface YouTubePagePrepOptions {
  readonly projectId: string;
  /** Trusted project root. */
  readonly projectRoot: string;
  /** Timeline rate, so a slate lasts exactly as long as the clip it replaces. */
  readonly frameRate: RationalRate;
  /** Prepare a single occurrence when servicing a frozen Build lease. */
  readonly onlyPayloadId?: string;
  /** The host's authorized read of one pinned picture; undefined when it is missing or denied. */
  readonly readCapture: (document: ScriptDocumentV2, rowId: string, payloadId: string,
    pin: YouTubePresentationCapturePinV2, signal: AbortSignal) =>
    Promise<{ pin: YouTubePresentationCapturePinV2; png: Uint8Array } | undefined>;
  /** The placed clip's display size (after pixel aspect), null when the clip is missing or denied. */
  readonly readClip: (document: ScriptDocumentV2, rowId: string, payloadId: string, signal: AbortSignal) =>
    Promise<{ size: PixelSizeV1 | null; frameRate: RationalRate }>;
  /** Trusted word timing. Only read when camera holds or highlights are saved. */
  readonly readTiming: (document: ScriptDocumentV2, rowId: string, payloadId: string, signal: AbortSignal) =>
    Promise<ResearchPresentationTiming>;
  readonly signal?: AbortSignal;
}

export interface YouTubePagePreparation {
  readonly rowId: string;
  readonly payloadId: string;
  /** review_required: saved moves, highlights or words that the Build will refuse. */
  readonly status: "ready" | "reused" | "timing_pending" | "review_required" | "failed";
  readonly reason: string | null;
  readonly rasterPath: string | null;
}

export interface YouTubePagePrepOutcome {
  /** Build-only projection; the authored document is never rewritten. */
  readonly document: ScriptDocumentV2;
  readonly youtubePages: YouTubePageInputV1[];
  readonly pages: readonly YouTubePagePreparation[];
}

function pagePicture(state: YouTubePresentationV2,
  read: { pin: YouTubePresentationCapturePinV2; png: Uint8Array } | undefined) {
  const { capture } = state;
  if (!read || read.pin.captureId !== capture.captureId || read.pin.revisionId !== capture.revisionId ||
      read.pin.rasterDigest !== capture.rasterDigest) return null;
  const bytes = Buffer.from(read.png);
  if (sha256(bytes) !== capture.rasterDigest) return null;
  try {
    const { width, height } = verifyPngWithinBounds(bytes, PAGE_LIMITS);
    return width * PAGE_HEIGHT === height * PAGE_WIDTH ? { bytes, raster: { width, height } } : null;
  } catch (error) {
    if (error instanceof RasterVerificationError) return null;
    throw error;
  }
}

/** Longest whole-millisecond hold that still rounds up to the clip's own frame count. */
function slateDurationMs(timing: VisualOnlyTimingV2, sourceRate: RationalRate, frameRate: RationalRate): number {
  const range = timing.selectedSourceRange;
  if (!range) throw new Error("A placed clip needs its selected source range.");
  // The compiler's own rules: a fixed hold rounds its way, a selected range rounds up.
  const divisor = BigInt(sourceRate.numerator) * BigInt(frameRate.denominator);
  const frames = timing.placementDuration ? sourceFramesForDurationV2(timing.placementDuration, frameRate) : Number(
    (BigInt(range.durationFrames) * BigInt(sourceRate.denominator) * BigInt(frameRate.numerator) + divisor - 1n) / divisor);
  return Math.floor(frames * 1000 * frameRate.denominator / frameRate.numerator);
}

function useSlate(document: ScriptDocumentV2, rowId: string, payloadId: string, text: string,
  sourceRate: RationalRate, frameRate: RationalRate): void {
  const { row, slot } = findYouTubePresentationOwnerV2(document, rowId, payloadId)!;
  const slate = { kind: "visual", payloadId, pictureKind: "intentional_placeholder",
    source: { kind: "intentional_placeholder", text }, audioPolicy: "mute", framingPolicy: "contain" } as const;
  if (slot) {
    slot.payload = { ...slate, sourceUsage: null };
    slot.playoutPolicy = "match_structural_interval";
    return;
  }
  if (row.type !== "visual_only") throw new Error("Unsupported YouTube page owner.");
  const visual: { payload: StandaloneVisualPayloadV2; visualOnlyTiming: VisualOnlyTimingV2;
    researchClip?: unknown; frameBinding?: unknown } =
    [row, ...row.additionalVisuals ?? []].find(item => item.payload.payloadId === payloadId)!;
  const durationOverrideMs = slateDurationMs(visual.visualOnlyTiming, sourceRate, frameRate);
  const { matchAudioDuration } = visual.visualOnlyTiming;
  visual.payload = slate;
  visual.visualOnlyTiming = { kind: "visual_only", durationOverrideMs, ...(matchAudioDuration ? { matchAudioDuration } : {}) };
  delete visual.researchClip;
  delete visual.frameBinding;
}

/**
 * Prepare every clip whose page is on. A missing or altered picture, or a clip
 * that cannot be read, becomes a named slate in the returned Build copy.
 */
export async function prepareYouTubePageComposites(authored: ScriptDocumentV2,
  options: YouTubePagePrepOptions): Promise<YouTubePagePrepOutcome> {
  if (authored.projectId !== options.projectId) throw new Error("The script belongs to another project.");
  const signal = options.signal ?? new AbortController().signal;
  const document = structuredClone(authored);
  const youtubePages: YouTubePageInputV1[] = [];
  const pages: YouTubePagePreparation[] = [];
  const placements = authored.activeDraft.blocks.flatMap(block => {
    const payloadIds = block.type === "visual_only"
      ? [block, ...block.additionalVisuals ?? []].map(visual => visual.payload.payloadId)
      : block.type === "narration" ? (block.primaryVisualSequence?.slots ?? []).flatMap(slot =>
        slot.kind === "content" && slot.payload.kind === "visual" ? [slot.payload.payloadId] : []) : [];
    return payloadIds.map(payloadId => ({ rowId: block.id, payloadId }));
  });
  for (const { rowId, payloadId } of placements) {
    const owner = findYouTubePresentationOwnerV2(authored, rowId, payloadId);
    const state = owner?.payload.youtubePresentation;
    // Anything else with its page on is refused by the compiler, never built plain.
    if (!owner || !state?.enabled || owner.payload.pictureKind !== "clip" ||
        (options.onlyPayloadId && options.onlyPayloadId !== payloadId)) continue;
    signal.throwIfAborted();
    const clip = await options.readClip(authored, rowId, payloadId, signal);
    const picture = clip.size && pagePicture(state, await options.readCapture(authored, rowId, payloadId, state.capture, signal));
    if (!clip.size || !picture) {
      const reason = `${owner.researchClip.video.title}: ${clip.size ? "the YouTube page picture is unavailable" : "the clip is unavailable"}`;
      useSlate(document, rowId, payloadId, reason, clip.frameRate, options.frameRate);
      pages.push({ rowId, payloadId, status: "failed", reason, rasterPath: null });
      continue;
    }
    const narrated = !!(state.narration?.frames.length || state.narration?.groups.length);
    // Frozen preparation has no program clock yet. Carry the verified raster
    // and clip, not a guessed framing; the compiler resolves measured cues.
    let framing: YouTubePresentationCropV2 | null = narrated ? null : TOP;
    if (!narrated && !isDefaultYouTubeMoveV2(state)) {
      const resolved = resolveYouTubePresentationV2(state, await options.readTiming(authored, rowId, payloadId, signal));
      framing = resolved.status === "ready" ? youTubeStillFraming(resolved.input) : null;
    }
    const still = await publishPinnedPageStill(options.projectRoot, options.projectId, state.capture, picture.bytes);
    youtubePages.push({ payloadId, capture: { ...state.capture }, raster: picture.raster, clip: { ...clip.size },
      ...(framing ? { framing } : {}) });
    pages.push({ rowId, payloadId, rasterPath: still.path,
      status: narrated ? "timing_pending" : !framing ? "review_required" : still.reused ? "reused" : "ready",
      reason: narrated ? "Narration timing is resolved by the frozen Build compiler." : framing ? null : "The camera moves, a highlight shows, or the saved words need review." });
  }
  return { document, youtubePages, pages };
}
