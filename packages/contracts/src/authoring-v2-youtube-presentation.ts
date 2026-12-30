import type {
  YouTubePresentationV2,
  NarrationBlockV2, ScriptDocumentV2, WordInpointAnchor, YouTubeNarrationCuesV2,
  YouTubePresentationWordV2,
} from "./generated/contracts-v2.js";
import {
  evaluateYouTubePresentation, PAGE_HEIGHT, PAGE_WIDTH, validCameraCrop,
  type EvaluationInput, type ResolvedFrame, type ResolvedHighlight, type TrimProjection,
} from "./youtube-presentation-evaluator.js";
import { projectPrimarySequenceV2 } from "./authoring-v2-projection.js";
import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";
import type {
  PresentationTime, PresentationWordRef, PresentationWordHold,
  ResearchPresentationTimeBase, ResearchPresentationTiming,
} from "./research-presentation-timing.js";

export interface YouTubePresentationStaticProblemV2 {
  path: string;
  message: string;
}

/**
 * Validate the semantic invariants of an already schema-checked saved presentation.
 * The ordinal is an immutable full-cut order witness, not timing evidence. Neither
 * this check nor the persisted word text authorizes rendering or retargeting.
 * Fresh verified Research evidence is required for edits and playable projection.
 */
export function youtubePresentationStaticProblemsV2(
  state: YouTubePresentationV2,
): YouTubePresentationStaticProblemV2[] {
  const problems: YouTubePresentationStaticProblemV2[] = [];
  const report = (path: string, message: string): void => { problems.push({ path, message }); };
  const ids = new Set<string>();
  const addId = (id: string, path: string): void => {
    const key = id.toLowerCase();
    if (ids.has(key)) report(path, "Presentation entity IDs must be distinct within a placement.");
    ids.add(key);
  };
  const wordsByToken = new Map<string, YouTubePresentationWordV2>();
  const tokensByOrdinal = new Map<number, string>();
  let track: YouTubePresentationWordV2["ref"] | undefined;
  const checkWord = (word: YouTubePresentationWordV2, path: string): void => {
    const ref = word.ref;
    track ??= ref;
    if (ref.transcriptVersionId !== track.transcriptVersionId || ref.trackId !== track.trackId ||
        ref.trackVersion !== track.trackVersion) {
      report(path, "Presentation anchors must refer to the same exact versioned source track.");
    }
    const prior = wordsByToken.get(ref.tokenId);
    if (prior && (prior.text !== word.text || prior.ordinal !== word.ordinal)) {
      report(path, "The same word identity must retain a consistent text and order witness.");
    }
    const priorToken = tokensByOrdinal.get(word.ordinal);
    if (priorToken !== undefined && priorToken !== ref.tokenId) {
      report(path, "Distinct source words cannot share an order witness.");
    }
    wordsByToken.set(ref.tokenId, word);
    tokensByOrdinal.set(word.ordinal, ref.tokenId);
  };
  const validRect = (x: number, y: number, width: number, height: number): boolean =>
    [x, y, width, height].every(Number.isFinite) && x >= 0 && y >= 0 && width > 0 && height > 0 &&
    x + width <= PAGE_WIDTH && y + height <= PAGE_HEIGHT;

  const holds = state.frames.map((frame, index) => {
    const path = `/frames/${index}`;
    addId(frame.id, `${path}/id`);
    checkWord(frame.first, `${path}/first`);
    checkWord(frame.last, `${path}/last`);
    if (frame.first.ordinal > frame.last.ordinal) report(path, "Camera hold words must be in source order.");
    if (!validCameraCrop(frame.crop)) {
      report(`${path}/crop`, "Camera crop must be 160 to 2560 page units wide and show some of the page.");
    }
    return { start: frame.first.ordinal, end: frame.last.ordinal, path };
  }).sort((a, b) => a.start - b.start);
  let lastEnd = -1;
  for (const hold of holds) {
    // First and last are inclusive; sharing a word overlaps a hold.
    if (hold.start <= lastEnd) report(hold.path, "Camera holds must not overlap.");
    lastEnd = Math.max(lastEnd, hold.end);
  }

  for (const kind of ["measured", "correction"] as const) {
    const player = state.player?.[kind];
    if (player && !validRect(player.x, player.y, player.width, player.height)) {
      report(`/player/${kind}`, "Player rectangle must be inside the page.");
    }
  }

  const comment = state.topComment;
  if (comment && (!validRect(comment.x, comment.y, comment.width, comment.height) ||
      comment.textRight !== undefined && comment.textRight <= comment.x)) {
    report("/topComment", "Top comment measurement must be inside the page.");
  }

  let boxCount = 0;
  state.groups.forEach((group, index) => {
    const path = `/groups/${index}`;
    addId(group.id, `${path}/id`);
    checkWord(group.on, `${path}/on`);
    if (group.off) {
      checkWord(group.off, `${path}/off`);
      if (group.off.ordinal < group.on.ordinal) report(`${path}/off`, "Fade out cannot start before fade in.");
    }
    group.boxes.forEach((box, boxIndex) => {
      const boxPath = `${path}/boxes/${boxIndex}`;
      addId(box.id, `${boxPath}/id`);
      if (!validRect(box.x, box.y, box.width, box.height)) report(boxPath, "Highlight box must be inside the page.");
    });
    boxCount += group.boxes.length;
  });
  if (state.narration) {
    if ((state.frames.length || state.groups.length) && (state.narration.frames.length || state.narration.groups.length)) {
      report("/narration", "Source and narration cues cannot both be authored on a placement.");
    }
    state.narration.frames.forEach((frame, index) => {
      const path = `/narration/frames/${index}`;
      addId(frame.id, `${path}/id`);
      if (!validCameraCrop(frame.crop)) report(`${path}/crop`, "Camera crop must be 160 to 2560 page units wide and show some of the page.");
    });
    state.narration.groups.forEach((group, index) => {
      const path = `/narration/groups/${index}`;
      addId(group.id, `${path}/id`);
      group.boxes.forEach((box, boxIndex) => {
        const boxPath = `${path}/boxes/${boxIndex}`;
        addId(box.id, `${boxPath}/id`);
        if (!validRect(box.x, box.y, box.width, box.height)) report(boxPath, "Highlight box must be inside the page.");
      });
      boxCount += group.boxes.length;
    });
  }
  if (boxCount > 2000) report("/groups", "A placement may contain at most 2000 highlight boxes.");
  return problems;
}

export type YouTubePresentationReviewReasonV2 =
  "missing" | "version" | "rewritten" | "ambiguous" | "outside" | "order" | "invalid_timing";
export type YouTubePresentationWordLookupV2 =
  | { ok: true; word: PresentationWordHold }
  | { ok: false; reason: YouTubePresentationReviewReasonV2 };

function sameTrack(a: ResearchPresentationTimeBase["track"], b: ResearchPresentationTimeBase["track"]): boolean {
  return a.transcriptVersionId === b.transcriptVersionId &&
    a.trackId === b.trackId && a.trackVersion === b.trackVersion;
}

export function sameWordRef(a: PresentationWordRef, b: PresentationWordRef): boolean {
  return sameTrack(a, b) && a.tokenId === b.tokenId;
}

type WordIndex = Map<string, { word: PresentationWordHold; ordinal: number }[]>;
function indexWords(base: ResearchPresentationTimeBase): WordIndex {
  const index: WordIndex = new Map();
  base.holds.forEach((word, ordinal) => {
    if (!sameTrack(word.ref, base.track)) return;
    const matches = index.get(word.ref.tokenId) ?? [];
    matches.push({ word, ordinal });
    index.set(word.ref.tokenId, matches);
  });
  return index;
}

function resolveWord(anchor: YouTubePresentationWordV2, base: ResearchPresentationTimeBase,
  index: WordIndex): YouTubePresentationWordLookupV2 {
  if (!sameTrack(anchor.ref, base.track)) return { ok: false, reason: "version" };
  const matches = index.get(anchor.ref.tokenId);
  if (!matches?.length) return { ok: false, reason: "missing" };
  if (matches.length !== 1) return { ok: false, reason: "ambiguous" };
  const { word, ordinal } = matches[0]!;
  if (anchor.text !== word.text) return { ok: false, reason: "rewritten" };
  if (anchor.ordinal !== ordinal) return { ok: false, reason: "order" };
  return { ok: true, word };
}

/** Exact identity only. The text and ordinal are witnesses, never search keys. */
export function lookupWord(anchor: YouTubePresentationWordV2,
  base: ResearchPresentationTimeBase): YouTubePresentationWordLookupV2 {
  const result = resolveWord(anchor, base, indexWords(base));
  return result.ok ? { ok: true, word: structuredClone(result.word) } : result;
}

type Fraction = readonly [bigint, bigint];
function fraction(t: PresentationTime): Fraction {
  if (!t || !Number.isSafeInteger(t.numerator) || !Number.isSafeInteger(t.denominator) ||
      t.denominator <= 0) throw new RangeError("Invalid rational");
  return [BigInt(t.numerator), BigInt(t.denominator)];
}
const subtract = (a: Fraction, b: Fraction): Fraction => [a[0] * b[1] - b[0] * a[1], a[1] * b[1]];
const equal = (a: Fraction, b: Fraction): boolean => a[0] * b[1] === b[0] * a[1];
const zero: PresentationTime = { numerator: 0, denominator: 1 };
function compare(a: PresentationTime, b: PresentationTime): number {
  const [n] = subtract(fraction(a), fraction(b));
  return n < 0n ? -1 : n > 0n ? 1 : 0;
}
function seconds(t: PresentationTime): number {
  fraction(t);
  return t.numerator / t.denominator;
}

/** Defense in depth for ephemeral evidence. Its provenance (exact clip, pin,
 * binding and selected range) still belongs to the trusted server caller. */
function validBasis(base: ResearchPresentationTimeBase, index: WordIndex): boolean {
  const { track, alignmentRange, playerRange, duration, holds } = base;
  if (!track.transcriptVersionId.trim() || !track.trackId.trim() ||
      !Number.isSafeInteger(track.trackVersion) || track.trackVersion < 1 ||
      holds.length === 0 || holds.length > 3000 || index.size !== holds.length ||
      compare(alignmentRange.start, zero) < 0 || compare(playerRange.start, zero) < 0 ||
      compare(duration, zero) <= 0) return false;
  const shift = subtract(fraction(playerRange.start), fraction(alignmentRange.start));
  if (!equal(subtract(fraction(playerRange.end), fraction(playerRange.start)), fraction(duration)) ||
      !equal(subtract(fraction(alignmentRange.end), fraction(alignmentRange.start)), fraction(duration))) return false;
  let previous: PresentationWordHold | undefined;
  for (const word of holds) {
    const { loggedHold, playerOnset } = word;
    if (!word.ref.tokenId.trim() || !word.segmentId.trim() || !word.text.trim() ||
        !sameTrack(word.ref, track) ||
        !Number.isSafeInteger(word.acousticOnsetMs) || !Number.isSafeInteger(word.acousticEndMs) ||
        word.acousticOnsetMs < 0 || word.acousticEndMs <= word.acousticOnsetMs ||
        !equal(subtract(fraction(playerOnset), [BigInt(word.acousticOnsetMs), 1000n]), shift) ||
        compare(loggedHold.start, zero) < 0 || compare(loggedHold.start, loggedHold.end) >= 0 ||
        compare(loggedHold.start, playerOnset) < 0 ||
        (previous && (word.acousticOnsetMs < previous.acousticEndMs ||
          compare(loggedHold.start, playerOnset) !== 0 ||
          compare(previous.loggedHold.end, loggedHold.start) !== 0))) return false;
    previous = word;
  }
  return true;
}

export interface YouTubePresentationReviewV2 {
  id: string;
  edge: string;
  reason: YouTubePresentationReviewReasonV2;
}
export interface YouTubePresentationLabelV2 extends TrimProjection {
  rank: number;
  label: string;
}
export type YouTubePresentationResolutionV2 =
  | { status: "unavailable"; timingStatus: ResearchPresentationTiming["status"] }
  | { status: "review"; issues: YouTubePresentationReviewV2[] }
  | { status: "ready"; input: EvaluationInput; frames: YouTubePresentationLabelV2[]; groups: YouTubePresentationLabelV2[] };
export type AdaptedYouTubePresentationV2 = { status: "off" } | YouTubePresentationResolutionV2;

function letter(rank: number): string {
  let result = "";
  while (rank > 0) {
    rank--;
    result = String.fromCharCode(65 + rank % 26) + result;
    rank = Math.floor(rank / 26);
  }
  return result;
}

function labels(projections: readonly TrimProjection[], orderedIds: readonly string[]): YouTubePresentationLabelV2[] {
  const byId = new Map(projections.map(p => [p.id, p]));
  return orderedIds.map((id, i) => ({ ...byId.get(id)!, rank: i + 1, label: letter(i + 1) }));
}

/** The page with its default camera: nothing in it is anchored to a word, so it
 * needs no word timing to save, preview or build. */
type AuthoredCues = Pick<YouTubePresentationV2, "frames" | "groups" | "narration">;

export function isDefaultYouTubeMoveV2(state: AuthoredCues): boolean {
  return state.frames.length === 0 && state.groups.length === 0 &&
    !state.narration?.frames.length && !state.narration?.groups.length;
}

/** Saved populated intent wins; empty presentations follow the current owner. */
export function youtubePresentationModeV2(state: AuthoredCues | undefined, narrated: boolean): "source" | "narration" {
  if (state?.frames.length || state?.groups.length) return "source";
  if (state?.narration?.frames.length || state?.narration?.groups.length) return "narration";
  return narrated ? "narration" : "source";
}

/** Current visible words of this exact primary occurrence, using the same
 * structural projection as authoring (including cutaways and returns). */
export function youtubeNarrationCoverageV2(document: ScriptDocumentV2, rowId: string,
  slotId: string, payloadId: string): WordInpointAnchor[] {
  const rows = document.activeDraft.blocks.filter(row => row.id === rowId);
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row?.type !== "narration" || row.state !== "active" || row.attachedFootage) return [];
  const slots = row.primaryVisualSequence?.slots.filter(slot => slot.id === slotId);
  const slot = slots?.length === 1 ? slots[0] : undefined;
  if (slot?.kind !== "content" || slot.payload.kind !== "visual" || slot.payload.payloadId !== payloadId) return [];
  const projection = projectPrimarySequenceV2(document).rows.find(item => item.blockId === row.id);
  const words = spokenTokensV2(row);
  return (projection?.tokens ?? []).flatMap((token, index) => {
    const word = words[index];
    if (token.primarySlotId !== slotId || token.payloadId !== payloadId || !word || token.tokenId !== word.id ||
        row.tokens.filter(item => item.id === word.id).length !== 1 ||
        row.text.slice(word.startOffset, word.endOffset) !== word.value) return [];
    return [{ blockId: row.id, tokenId: word.id, quotedWord: word.value, affinity: "before" as const, anchorVersion: row.version }];
  });
}

export type YouTubeNarrationAnchorLookupV2 =
  { ok: true; index: number } | { ok: false; reason: YouTubePresentationReviewReasonV2 };

/** A historical anchorVersion and changed ordinal do not invalidate an exact
 * surviving word. Never resolve by spelling, ordinal, or an unrelated row. */
export function lookupYouTubeNarrationAnchorV2(anchor: WordInpointAnchor, row: NarrationBlockV2 | undefined,
  coverage: readonly WordInpointAnchor[]): YouTubeNarrationAnchorLookupV2 {
  if (!row || row.state !== "active" || anchor.blockId !== row.id || anchor.affinity !== "before") return { ok: false, reason: "outside" };
  const matches = row.tokens.filter(word => word.id === anchor.tokenId);
  if (!matches.length) return { ok: false, reason: "missing" };
  if (matches.length !== 1) return { ok: false, reason: "ambiguous" };
  const word = matches[0]!;
  if (!spokenTokensV2(row).some(item => item.id === word.id)) return { ok: false, reason: "outside" };
  if (word.value !== anchor.quotedWord || row.text.slice(word.startOffset, word.endOffset) !== word.value) return { ok: false, reason: "rewritten" };
  const indices = coverage.flatMap((item, index) => item.blockId === anchor.blockId && item.tokenId === anchor.tokenId &&
    item.quotedWord === anchor.quotedWord && item.affinity === "before" ? [index] : []);
  if (!indices.length) return { ok: false, reason: "outside" };
  if (indices.length !== 1) return { ok: false, reason: "ambiguous" };
  return { ok: true, index: indices[0]! };
}

/** Current-word review, not saved-document validity. Text and structural edits
 * retain the whole authored intent even when one or more anchors become stale. */
export function youtubeNarrationCueProblemsV2(cues: YouTubeNarrationCuesV2,
  row: NarrationBlockV2 | undefined, coverage: readonly WordInpointAnchor[]): YouTubePresentationReviewV2[] {
  const issues: YouTubePresentationReviewV2[] = [];
  const report = (id: string, edge: string, reason: YouTubePresentationReviewReasonV2) => { issues.push({ id, edge, reason }); };
  const resolve = (id: string, edge: string, anchor: WordInpointAnchor): number | undefined => {
    const result = lookupYouTubeNarrationAnchorV2(anchor, row, coverage);
    if (result.ok) return result.index;
    report(id, edge, result.reason);
    return undefined;
  };
  const holds = cues.frames.flatMap(frame => {
    const first = resolve(frame.id, "first", frame.first), last = resolve(frame.id, "last", frame.last);
    if (first === undefined || last === undefined) return [];
    if (first > last) { report(frame.id, "hold", "order"); return []; }
    return [{ id: frame.id, first, last }];
  }).sort((a, b) => a.first - b.first);
  let furthest: typeof holds[number] | undefined;
  for (const hold of holds) {
    if (furthest && hold.first <= furthest.last) {
      report(hold.id, "hold", "order");
      report(furthest.id, "hold", "order");
    }
    if (!furthest || hold.last > furthest.last) furthest = hold;
  }
  for (const group of cues.groups) {
    const on = resolve(group.id, "on", group.on);
    const off = group.off ? resolve(group.id, "off", group.off) : undefined;
    if (on !== undefined && off !== undefined && off < on) report(group.id, "fade", "order");
  }
  return issues;
}

/** A repair can leave an unrelated stale cue intact, but cannot introduce a
 * new invalid cue, change a stale cue without repairing it, or create overlap. */
export function validYouTubeNarrationCueEditV2(next: YouTubeNarrationCuesV2, previous: YouTubeNarrationCuesV2 | undefined,
  row: NarrationBlockV2 | undefined, coverage: readonly WordInpointAnchor[]): boolean {
  const problems = youtubeNarrationCueProblemsV2(next, row, coverage);
  if (!problems.length) return true;
  if (!previous) return false;
  const prior = youtubeNarrationCueProblemsV2(previous, row, coverage);
  const nextCues = [...next.frames, ...next.groups];
  const priorCues = [...previous.frames, ...previous.groups];
  return problems.every(problem => prior.some(item => sameAuthoringJsonV2(item, problem)) &&
    sameAuthoringJsonV2(nextCues.find(cue => cue.id === problem.id), priorCues.find(cue => cue.id === problem.id)));
}

/**
 * Resolve the complete authored candidate even when disabled, for edit
 * validation and independent review. Never return a partial evaluator input.
 * The supplied timing must be obtained from the exact saved occurrence, not
 * from client JSON. No saved field is a substitute for trusted evidence.
 */
export function resolveYouTubePresentationV2(state: YouTubePresentationV2,
  timing: ResearchPresentationTiming): YouTubePresentationResolutionV2 {
  if (state.narration?.frames.length || state.narration?.groups.length) {
    return { status: "review", issues: [{ id: "presentation", edge: "narration", reason: "invalid_timing" }] };
  }
  if (timing.status !== "word") return { status: "unavailable", timingStatus: timing.status };
  const base = timing.sourceBasis;
  const issues: YouTubePresentationReviewV2[] = [];
  const report = (id: string, edge: string, reason: YouTubePresentationReviewReasonV2): void => {
    issues.push({ id, edge, reason });
  };
  try {
    const index = indexWords(base);
    const resolve = (anchor: YouTubePresentationWordV2, id: string, edge: string): PresentationWordHold | null => {
      const result = resolveWord(anchor, base, index);
      if (result.ok) return result.word;
      report(id, edge, result.reason);
      return null;
    };
    const exactFrames: { id: string; start: PresentationTime; end: PresentationTime }[] = [];
    const frames: ResolvedFrame[] = [];
    const groups: ResolvedHighlight[] = [];
    const groupOrder: { id: string; onset: PresentationTime }[] = [];
    for (const frame of state.frames) {
      const first = resolve(frame.first, frame.id, "first"), last = resolve(frame.last, frame.id, "last");
      if (!first || !last) continue;
      const start = first.loggedHold.start, end = last.loggedHold.end;
      if (compare(start, last.loggedHold.start) > 0 || compare(start, end) >= 0 ||
          compare(start, zero) < 0) {
        report(frame.id, "hold", "invalid_timing");
        continue;
      }
      exactFrames.push({ id: frame.id, start, end });
      frames.push({ id: frame.id, hold: { startSeconds: seconds(start), endSeconds: seconds(end) },
        crop: { ...frame.crop }, outgoing: frame.outgoing });
    }
    exactFrames.sort((a, b) => compare(a.start, b.start));
    let furthestEnd: PresentationTime | undefined;
    for (const frame of exactFrames) {
      if (furthestEnd && compare(furthestEnd, frame.start) > 0) report(frame.id, "hold", "invalid_timing");
      if (!furthestEnd || compare(furthestEnd, frame.end) < 0) furthestEnd = frame.end;
    }
    for (const group of state.groups) {
      const on = resolve(group.on, group.id, "on"), off = group.off ? resolve(group.off, group.id, "off") : null;
      if (!on || (group.off && !off)) continue;
      if (compare(on.playerOnset, zero) < 0 || (off && compare(off.playerOnset, on.playerOnset) < 0)) {
        report(group.id, "fade", "invalid_timing");
        continue;
      }
      groupOrder.push({ id: group.id, onset: on.playerOnset });
      groups.push({ id: group.id, onSeconds: seconds(on.playerOnset),
        ...(off ? { offSeconds: seconds(off.playerOnset) } : {}),
        fadeInSeconds: group.fadeInSeconds, fadeOutSeconds: group.fadeOutSeconds,
        boxes: group.boxes.map(box => ({ ...box })) });
    }
    if (!validBasis(base, index)) report("presentation", "basis", "invalid_timing");
    for (const problem of youtubePresentationStaticProblemsV2(state)) {
      report("presentation", problem.path, "invalid_timing");
    }
    if (issues.length) return { status: "review", issues };
    const input: EvaluationInput = {
      use: { startSeconds: seconds(base.playerRange.start), endSeconds: seconds(base.playerRange.end) },
      frames, groups,
    };
    // Evaluator is the final authority on representable numeric inputs, fades,
    // and trim projection. Validation also runs for disabled edit candidates.
    const sample = evaluateYouTubePresentation(input, input.use.startSeconds);
    groupOrder.sort((a, b) => compare(a.onset, b.onset));
    return { status: "ready", input, frames: labels(sample.frames, exactFrames.map(f => f.id)),
      groups: labels(sample.groups.map(({ id, status, visible }) => ({ id, status, visible })), groupOrder.map(g => g.id)) };
  } catch (error) {
    if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
    report("presentation", "evaluation", "invalid_timing");
    return { status: "review", issues };
  }
}

/** Off is a playback decision, not deletion. Call resolve separately for review
 * or candidate validation while disabled. */
export function adaptYouTubePresentationV2(state: YouTubePresentationV2 | undefined,
  timing: ResearchPresentationTiming): AdaptedYouTubePresentationV2 {
  return state?.enabled ? resolveYouTubePresentationV2(state, timing) : { status: "off" };
}
