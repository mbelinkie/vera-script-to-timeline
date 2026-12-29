import { createHash } from "node:crypto";
import type {
  ContentSlot,
  NarrationBlockV2,
  NarrationTokenTimingMapV2,
  NarrationBoundaryEvidenceV1,
  OverlayEventV2,
  RationalTime,
  ReturnSlot,
  ScriptDocumentV2,
  TimedPlacement,
} from "./generated/contracts-v2.js";
import type {
  AuthoringDiagnosticV2,
  LoggedMediaBoundsV2,
  MediaCutEstimateV2,
  PrimarySequenceProjectionOptionsV2,
  PrimarySequenceProjectionV2,
  PrimarySequenceRowProjectionV2,
  ProjectedAppearanceV2,
  ProjectedBracketV2,
  ProjectedCardV2,
  ProjectedHostStateV2,
  ProjectedOverlayV2,
  ProjectedPrimarySlotV2,
  ProjectedReturnV2,
  ProjectedTokenV2,
} from "./authoring-v2.js";
import {
  pointWordIndexV2,
  validateScriptDocumentV2,
  wordIndexV2,
  wordCoverageOffsetV2,
  wordBoundaryOrderV2,
} from "./authoring-v2-validation.js";

import { boundaryEvidenceProblemV2 } from "./narration-boundary-evidence-v2.js";
import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";
import { onCameraFramingV2, type OnCameraFramingV2 } from "./authoring-v2-coverage.js";

import { projectVisualAudioMatchesV2 } from "./authoring-v2-music-cues.js";

type ProjectionTiming = NarrationTokenTimingMapV2 | NarrationBoundaryEvidenceV1;
type PointAnchor = NonNullable<TimedPlacement["start"]>;
type RootSlot = ContentSlot & {
  relation: Extract<ContentSlot["relation"], { kind: "base" | "sequential" }>;
};

interface RootGroup {
  root: RootSlot;
  rootIndex: number;
  children: ContentSlot[];
  returnIndex?: number;
  returnSlot?: ReturnSlot;
  endIndex: number;
  nextRootIndex?: number;
}

interface OccurrenceOrder {
  id: string;
  kind: "primary" | "overlay";
  start: number | null;
  time: BigFraction | null;
  ordinal: number | null;
}

interface BigFraction {
  n: bigint;
  d: bigint;
}

/** Pure view shared by pointer and keyboard consumers; no ranges or ordinals are serialized. */
export function projectPrimarySequenceV2(
  input: unknown,
  options: PrimarySequenceProjectionOptionsV2 = {},
): PrimarySequenceProjectionV2 {
  const validation = validateScriptDocumentV2(input);
  if (!isDocument(input)) {
    return { rows: [], diagnostics: validation.diagnostics };
  }
  const document = input;
  const rows = document.activeDraft.blocks.flatMap((block) => {
    if (block.type !== "narration" || block.state !== "active") return [];
    return [projectRow(document, block, validation.diagnostics, options)];
  });
  const visualAudioMatches = validation.valid ? projectVisualAudioMatchesV2(document) : [];
  return { rows, diagnostics: validation.diagnostics, ...(visualAudioMatches.length ? { visualAudioMatches } : {}) };
}

function projectRow(
  document: ScriptDocumentV2,
  row: NarrationBlockV2,
  allDiagnostics: AuthoringDiagnosticV2[],
  options: PrimarySequenceProjectionOptionsV2,
): PrimarySequenceRowProjectionV2 {
  const path = `/activeDraft/blocks/${document.activeDraft.blocks.indexOf(row)}`;
  const diagnostics = allDiagnostics.filter(
    (diagnostic) => diagnostic.blockId === row.id || diagnostic.jsonPath.startsWith(path),
  );
  const sequence = row.primaryVisualSequence;
  if (row.attachedFootage) {
    const clip = row.attachedFootage.clip;
    const slot = sequence?.slots.length === 1 ? sequence.slots[0] : undefined;
    const payload = slot?.kind === "content" && slot.payload.kind === "visual" ? slot.payload : undefined;
    const selected = clip.visualOnlyTiming.selectedSourceRange;
    if (!payload || payload.pictureKind !== clip.payload.pictureKind ||
      payload.framingPolicy !== clip.payload.framingPolicy ||
      payload.audioPolicy !== (clip.payload.audioPolicy === "quiet" ? "quiet" : "mute") ||
      !sameAuthoringJsonV2(payload.source, clip.payload.source) ||
      !sameAuthoringJsonV2(payload.researchClip, clip.researchClip) ||
      !sameAuthoringJsonV2(payload.frameBinding, clip.frameBinding) ||
      !sameAuthoringJsonV2(payload.selectedSourceRange, selected) ||
      !sameAuthoringJsonV2(payload.sourceUsage, selected ? { sourceInFrame: selected.startFrame } : null)) {
      diagnostics.push({
        code: "ATTACHED_FOOTAGE_VISUAL_STALE",
        message: "The displayed visual no longer matches the saved attached footage. Manual review is required; no alternative clip is inferred.",
        jsonPath: `${path}/primaryVisualSequence`, blockId: row.id,
      });
    }
  }
  const unresolvedResearch = row.attachedFootage?.clip.researchClip &&
    (row.attachedFootage.clip.payload.pictureKind !== "clip" || !row.attachedFootage.clip.frameBinding);
  if (unresolvedResearch) diagnostics.push({
    code: "RESEARCH_MEDIA_UNRESOLVED",
    message: "Attached Research footage has no evidenced playable media/frame binding; this row is not render-ready.",
    jsonPath: `${path}/attachedFootage`, blockId: row.id,
  });
  if (sequence?.slots.some((slot) => slot.kind === "content" && slot.payload.kind === "visual" &&
    slot.payload.researchClip && (slot.payload.pictureKind !== "clip" || !slot.payload.frameBinding))) {
    diagnostics.push({
      code: "RESEARCH_MEDIA_UNRESOLVED",
      message: "Research visual source is unresolved; this sequence cannot claim readiness.",
      jsonPath: `${path}/primaryVisualSequence`, blockId: row.id,
    });
  }
  if (!sequence) {
    diagnostics.push({
      code: "PRIMARY_SEQUENCE_MISSING",
      message: "The active narration row has no primary visual sequence.",
      jsonPath: `${path}/primaryVisualSequence`,
      blockId: row.id,
    });
    return emptyRow(row.id, diagnostics);
  }
  const spokenTokens = spokenTokensV2(row);

  const occurrenceOrders = buildOccurrenceOrders(document, row, options, diagnostics);
  const orderById = new Map(occurrenceOrders.map((item) => [item.id, item]));
  const groups = rootGroups(sequence.slots);
  const slotViews: ProjectedPrimarySlotV2[] = [];
  const returnViews: ProjectedReturnV2[] = [];
  const rootIntervals = new Map<string, { start: number | null; end: number | null }>();
  const childIntervals = new Map<string, { start: number | null; end: number | null }>();
  const returnTokenIndices = new Map<string, number | null>();

  for (const group of groups) {
    const start = slotStart(group.root, row);
    const nextRoot = group.nextRootIndex === undefined ? undefined : sequence.slots[group.nextRootIndex];
    const end = nextRoot?.kind === "content"
      ? slotStart(nextRoot, row)
      : spokenTokens.length;
    rootIntervals.set(group.root.id, { start, end });
    for (let index = 0; index < group.children.length; index += 1) {
      const child = group.children[index]!;
      const childStart = slotStart(child, row);
      const nextChild = group.children[index + 1];
      const childEnd = nextChild
        ? slotStart(nextChild, row)
        : group.returnSlot?.inpoint
          ? wordCoverageOffsetV2(group.returnSlot.inpoint, row)
          : null;
      childIntervals.set(child.id, { start: childStart, end: childEnd });
    }
    if (group.returnSlot) {
      const returnIndex = group.returnSlot.inpoint
        ? wordCoverageOffsetV2(group.returnSlot.inpoint, row)
        : null;
      returnTokenIndices.set(group.returnSlot.id, returnIndex);
    }
  }

  const ordinalOrder = orderById;
  sequence.slots.forEach((slot, structuralIndex) => {
    if (slot.kind === "return") {
      const parent = sequence.slots.find(
        (candidate): candidate is RootSlot => candidate.kind === "content" && candidate.id === slot.parentSlotId && candidate.relation.kind !== "cutaway",
      );
      returnViews.push({
        returnSlotId: slot.id,
        parentSlotId: slot.parentSlotId,
        structuralIndex,
        parentOrdinal: parent ? ordinalOrder.get(parent.id)?.ordinal ?? null : null,
        startTokenIndex: returnTokenIndices.get(slot.id) ?? null,
      });
      return;
    }
    slotViews.push({
      slotId: slot.id,
      payloadId: payloadId(slot.payload),
      structuralIndex,
      humanOrdinal: ordinalOrder.get(slot.id)?.ordinal ?? null,
      relation: slot.relation.kind,
      parentSlotId: slot.relation.kind === "cutaway" ? slot.relation.parentSlotId : null,
      startTokenIndex: slotStart(slot, row),
      payloadKind: slot.payload.kind,
    });
  });

  const tokens: ProjectedTokenV2[] = spokenTokens.map((token, tokenIndex) => {
    const rootGroup = activeRootAt(groups, row, tokenIndex);
    const rootInterval = rootGroup ? rootIntervals.get(rootGroup.root.id) : undefined;
    if (!rootGroup || !rootInterval || rootInterval.start === null || rootInterval.end === null) {
      return {
        tokenId: token.id,
        text: token.value,
        primarySlotId: null,
        payloadId: null,
        humanOrdinal: null,
        hostState: "unresolved",
        onCameraResumes: false,
      };
    }
    if (tokenIndex < rootInterval.start || tokenIndex >= rootInterval.end) {
      return {
        tokenId: token.id,
        text: token.value,
        primarySlotId: null,
        payloadId: null,
        humanOrdinal: null,
        hostState: "unresolved",
        onCameraResumes: false,
      };
    }
    let visible: ContentSlot = rootGroup.root;
    if (rootGroup.children.length > 0) {
      const child = rootGroup.children.find((candidate) => {
        const interval = childIntervals.get(candidate.id);
        return interval?.start !== null && interval?.start !== undefined &&
          tokenIndex >= interval.start &&
          (interval.end === null || tokenIndex < interval.end);
      });
      if (child) {
        const interval = childIntervals.get(child.id);
        if (interval?.end === null && tokenIndex >= interval.start!) {
          return {
            tokenId: token.id,
            text: token.value,
            primarySlotId: null,
            payloadId: null,
            humanOrdinal: null,
            hostState: "unresolved",
            onCameraResumes: false,
          };
        }
        visible = child;
      } else if (rootGroup.returnSlot?.inpoint === null) {
        const lastChild = rootGroup.children.at(-1);
        const lastStart = lastChild ? childIntervals.get(lastChild.id)?.start : null;
        if (lastStart !== null && lastStart !== undefined && tokenIndex >= lastStart) {
          return {
            tokenId: token.id,
            text: token.value,
            primarySlotId: null,
            payloadId: null,
            humanOrdinal: null,
            hostState: "unresolved",
            onCameraResumes: false,
          };
        }
      }
    }
    return {
      tokenId: token.id,
      text: token.value,
      primarySlotId: visible.id,
      payloadId: payloadId(visible.payload),
      humanOrdinal: ordinalOrder.get(visible.id)?.ordinal ?? null,
      hostState: hostState(visible),
      onCameraResumes: false,
    };
  });

  const framingBySlot = new Map<string, OnCameraFramingV2>();
  for (const slot of sequence.slots) {
    // Only an explicit framing is recorded here, so it wins over a passage nobody framed.
    if (slot.kind === "content" && slot.payload.kind === "on_camera" && slot.payload.framing) {
      framingBySlot.set(slot.id, onCameraFramingV2(slot.payload)!);
    }
  }
  const appearances = coalesceAppearances(tokens, slotViews, framingBySlot);
  for (const appearance of appearances) {
    if (!appearance.onCameraResumes) continue;
    tokens[appearance.startTokenIndex] = { ...tokens[appearance.startTokenIndex]!, onCameraResumes: true };
  }
  const { cards, brackets } = projectCards(appearances, slotViews, row);
  const overlays = row.overlayEvents.map((event) => projectOverlay(event, row, orderById));
  const supportingItems = document.activeDraft.supportingItems.map((item) => ({
    itemId: item.id,
    role: item.role,
    placementKind: item.placement.kind,
    placement: item.placement,
    interval: null,
  }));
  const mediaCutEstimates = estimateMediaCuts(row, groups, options, diagnostics);
  const hasErrors = diagnostics.some((diagnostic) => diagnostic.severity !== "warning");
  return {
    blockId: row.id,
    sequenceId: sequence.id,
    renderable: !hasErrors && tokens.every((token) => token.hostState !== "unresolved"),
    tokens,
    appearances,
    cards,
    brackets,
    unattached: (row.unattachedVisuals ?? []).map((item) => ({
      slotId: item.slotId,
      payloadId: item.payload.payloadId,
      recovery: "attach_to_words" as const,
    })),
    slots: slotViews,
    returns: returnViews,
    overlays,
    supportingItems,
    mediaCutEstimates,
    diagnostics,
  };
}

function buildOccurrenceOrders(
  document: ScriptDocumentV2,
  row: NarrationBlockV2,
  options: PrimarySequenceProjectionOptionsV2,
  diagnostics: AuthoringDiagnosticV2[],
): OccurrenceOrder[] {
  const sequence = row.primaryVisualSequence;
  if (!sequence) return [];
  const timingInputs = options.narrationTimingMaps?.filter((item) => item.blockId === row.id) ?? [];
  const evidenceInputs = options.narrationBoundaryEvidence?.filter((item) => item.blockId === row.id) ?? [];
  const timingMap = timingInputs.length === 1 && evidenceInputs.length === 0 && validPreviewTiming(row, timingInputs[0]!) ? timingInputs[0] : undefined;
  const evidence = evidenceInputs.length === 1 && timingInputs.length === 0 && !boundaryEvidenceProblemV2(row, evidenceInputs[0]) ? evidenceInputs[0] : undefined;
  const timing = timingMap ?? evidence;
  const candidates: Omit<OccurrenceOrder, "ordinal">[] = [];
  for (const slot of sequence.slots) {
    if (slot.kind === "return" || slot.payload.kind === "on_camera") continue;
    candidates.push({
      id: slot.id,
      kind: "primary",
      start: slot.boundaryBefore.kind === "row_start" ? 0 : "anchor" in slot.boundaryBefore ? wordBoundaryOrderV2(slot.boundaryBefore.anchor, row) : null,
      time: timing ? slotTime(slot, row, timing, options, new Set()) : null,
    });
  }
  const terminal = edgeTerminalResolver(row);
  const startTime = timing ? overlayStartTimer(row, document, timing) : undefined;
  for (const event of row.overlayEvents) {
    const time = timing
      ? startTime!(event)
      : null;
    if (!event.timing.start && event.timing.end && event.timing.durationMs !== undefined && time === null) {
      diagnostics.push({
        code: "OVERLAY_START_UNRESOLVED",
        message: "The overlay has no exact start word; its timed start needs verified narration timing.",
        jsonPath: `/activeDraft/blocks/${row.id}/overlayEvents/${event.id}/timing/start`,
        severity: "warning",
        blockId: row.id,
        entityId: event.id,
      });
    }
    candidates.push({
      id: event.id,
      kind: "overlay",
      start: pointIndex(event.timing.start, event, row, document, terminal),
      time,
    });
  }
  const timeSortable = timing !== undefined && candidates.every((item) => item.time !== null);
  const ordered = candidates.filter((item) => timeSortable ? item.time !== null : item.start !== null).sort((left, right) =>
    (timeSortable ? compare(left.time!, right.time!) : left.start! - right.start!) ||
    (left.kind === right.kind ? 0 : left.kind === "primary" ? -1 : 1) ||
    left.id.localeCompare(right.id),
  );
  const ordinalById = new Map(ordered.map((item, index) => [item.id, index + 1]));
  return candidates.map((item) => ({
    ...item,
    ordinal: item.start === null && !(timeSortable && item.kind === "overlay" && item.time !== null)
      ? null
      : ordinalById.get(item.id) ?? null,
  }));
}

function observedTime(timing: ProjectionTiming, row: NarrationBlockV2, tokenId: string, affinity: "before" | "after"): BigFraction | null {
  if ("verification" in timing) {
    const mark = timing.tokens.find((item) => item.tokenId === tokenId);
    return wireFraction(affinity === "before" ? mark?.onset : mark?.audibleEnd);
  }
  const index = spokenTokensV2(row).findIndex((item) => item.id === tokenId);
  const mark = timing.tokens[index];
  return wireFraction(affinity === "before" ? mark?.startTime : mark?.endBasis === "evidenced_audible_end" ? mark.audibleEnd : undefined);
}

function slotTime(
  slot: ContentSlot,
  row: NarrationBlockV2,
  timing: ProjectionTiming,
  options: PrimarySequenceProjectionOptionsV2,
  visiting: Set<string>,
): BigFraction | null {
  if (visiting.has(slot.id)) return null;
  const boundary = slot.boundaryBefore;
  if (boundary.kind === "row_start") return fraction(0n, 1n);
  if (boundary.kind === "spoken_word" || boundary.kind === "audible_word_end") {
    return wordIndexV2(boundary.anchor, row) === null ? null : observedTime(timing, row, boundary.anchor.tokenId, boundary.anchor.affinity);
  }
  const controllerId = boundary.controllingSlotId;
  visiting.add(slot.id);
  const controller = row.primaryVisualSequence?.slots.find(
    (candidate): candidate is ContentSlot => candidate.kind === "content" && candidate.id === controllerId,
  );
  const payload = controller?.payload;
  if (!controller || payload?.kind !== "visual" || payload.pictureKind !== "clip" || payload.sourceUsage === null || payload.source.kind !== "media_reference") return null;
  const controllerStart = slotTime(controller, row, timing, options, visiting);
  const mediaReferenceId = payload.source.mediaReferenceId;
  const sourceInFrame = payload.sourceUsage.sourceInFrame;
  const bounds = options.mediaBounds?.find((item) => item.mediaReferenceId === mediaReferenceId);
  if (!controllerStart || !bounds || sourceInFrame === undefined || !validBounds(bounds, sourceInFrame)) return null;
  return add(controllerStart, fraction(
    BigInt(bounds.loggedEndExclusiveFrame - sourceInFrame) * BigInt(bounds.frameRate.denominator),
    BigInt(bounds.frameRate.numerator),
  ));
}

type OverlayStartTime = (event: OverlayEventV2) => BigFraction | null;

/**
 * Time an overlay's start from the row's narration timing. Event edges are followed iteratively and each edge is
 * timed once per row, so a long acyclic chain neither overflows the stack nor costs quadratic time; a cycle or a
 * missing target or edge times to null.
 */
function overlayStartTimer(row: NarrationBlockV2, document: ScriptDocumentV2, timing: ProjectionTiming): OverlayStartTime {
  const events = new Map(row.overlayEvents.map((event) => [event.id, event]));
  const timed = new Map<string, BigFraction | null>();
  type Step = { key: string; durationMs: number; sign: -1 | 0 | 1 };
  // Each edge names one other point, shifted by the overlay's duration when the edge is implied by the other one.
  const next = (eventId: string, edge: "start" | "end"): { point: PointAnchor; durationMs: number; sign: -1 | 0 | 1 } | null => {
    const target = events.get(eventId);
    if (!target) return null;
    const { start, end, durationMs } = target.timing;
    if (edge === "start") {
      if (start) return { point: start, durationMs: 0, sign: 0 };
      return end && durationMs !== undefined && durationMs > 0 ? { point: end, durationMs, sign: -1 } : null;
    }
    if (end) return { point: end, durationMs: 0, sign: 0 };
    return "verification" in timing && durationMs !== undefined && durationMs > 0
      ? { point: { kind: "event_edge", eventId, edge: "start" }, durationMs, sign: 1 }
      : null;
  };
  return (event) => {
    const path: Step[] = [];
    const onPath = new Set<string>();
    let point: PointAnchor | null = { kind: "event_edge", eventId: event.id, edge: "start" };
    let value: BigFraction | null = null;
    while (point) {
      if (point.kind !== "event_edge") { value = directPointTime(point, row, document, timing); break; }
      const key = `${point.eventId}:${point.edge}`;
      if (timed.has(key)) { value = timed.get(key)!; break; }
      if (onPath.has(key)) break;
      onPath.add(key);
      const step = next(point.eventId, point.edge);
      path.push({ key, durationMs: step?.durationMs ?? 0, sign: step?.sign ?? 0 });
      point = step?.point ?? null;
    }
    for (let index = path.length - 1; index >= 0; index -= 1) {
      const { key, durationMs, sign } = path[index]!;
      if (value && sign !== 0) {
        const shift = fraction(BigInt(durationMs), 1000n);
        value = sign < 0 ? subtract(value, shift) : add(value, shift);
        if (value.n < 0n) value = null;
      }
      timed.set(key, value);
    }
    return value;
  };
}

function directPointTime(
  point: Exclude<PointAnchor, { kind: "event_edge" }>,
  row: NarrationBlockV2,
  document: ScriptDocumentV2,
  timing: ProjectionTiming,
): BigFraction | null {
  if (point.kind === "word" || point.kind === "audible_word_end") {
    return wordIndexV2(point.anchor, row) === null ? null : observedTime(timing, row, point.anchor.tokenId, point.anchor.affinity);
  }
  const before = document.activeDraft.blocks.findIndex((block) => block.id === point.beforeBlockId);
  const after = document.activeDraft.blocks.findIndex((block) => block.id === point.afterBlockId);
  const rowIndex = document.activeDraft.blocks.findIndex((block) => block.id === row.id);
  if (before === rowIndex - 1 && after === rowIndex) return fraction(0n, 1n);
  if (before === rowIndex && after === rowIndex + 1) {
    if ("verification" in timing) return fraction(BigInt(timing.audio.durationSamples), BigInt(timing.audio.sampleRate));
    const lastIndex = timing.tokens.length - 1;
    const last = timing.tokens[lastIndex];
    return last ? wireFraction(timingEnd(timing, lastIndex)) : null;
  }
  return null;
}

function wireFraction(value: RationalTime | undefined): BigFraction | null {
  return value && validTime(value)
    ? fraction(BigInt(value.numerator), BigInt(value.denominator))
    : null;
}

function projectOverlay(
  event: OverlayEventV2,
  row: NarrationBlockV2,
  orders: ReadonlyMap<string, OccurrenceOrder>,
): ProjectedOverlayV2 {
  return {
    overlayEventId: event.id,
    payloadId: event.payload.payloadId,
    humanOrdinal: orders.get(event.id)?.ordinal ?? null,
    startTokenIndex: event.timing.start ? pointWordIndexV2(event.timing.start, row) : null,
    endTokenIndex: event.timing.end ? pointWordIndexV2(event.timing.end, row) : null,
    timing: event.timing,
    parentSlotId: null,
  };
}

function pointIndex(
  point: PointAnchor | undefined,
  event: OverlayEventV2,
  row: NarrationBlockV2,
  document: ScriptDocumentV2,
  terminal: EdgeTerminal,
): number | null {
  if (point?.kind === "event_edge") point = point.eventId === event.id ? undefined : terminal(point) ?? undefined;
  if (!point) return null;
  if (point.kind === "word" || point.kind === "audible_word_end") return wordBoundaryOrderV2(point.anchor, row);
  if (point.kind === "between_blocks") {
    const before = document.activeDraft.blocks.findIndex((block) => block.id === point.beforeBlockId);
    const after = document.activeDraft.blocks.findIndex((block) => block.id === point.afterBlockId);
    const rowIndex = document.activeDraft.blocks.findIndex((block) => block.id === row.id);
    if (before === rowIndex - 1 && after === rowIndex) return 0;
    if (before === rowIndex && after === rowIndex + 1) return spokenTokensV2(row).length;
  }
  return null;
}

type EdgeTerminal = (point: Extract<PointAnchor, { kind: "event_edge" }>) => Exclude<PointAnchor, { kind: "event_edge" }> | null;

/**
 * Resolve event edges to the word or gap they finally name. The walk is iterative and each edge is resolved once
 * per row, so a long acyclic chain neither overflows the stack nor costs quadratic time; a cycle or a missing
 * target or edge resolves to null.
 */
function edgeTerminalResolver(row: NarrationBlockV2): EdgeTerminal {
  const events = new Map(row.overlayEvents.map((event) => [event.id, event]));
  const resolved = new Map<string, Exclude<PointAnchor, { kind: "event_edge" }> | null>();
  return (start) => {
    const path: string[] = [];
    const onPath = new Set<string>();
    let point: PointAnchor | undefined = start;
    let result: Exclude<PointAnchor, { kind: "event_edge" }> | null = null;
    while (point) {
      if (point.kind !== "event_edge") { result = point; break; }
      const key = `${point.eventId}:${point.edge}`;
      if (resolved.has(key)) { result = resolved.get(key)!; break; }
      if (onPath.has(key)) break;
      path.push(key);
      onPath.add(key);
      point = events.get(point.eventId)?.timing[point.edge];
    }
    for (const key of path) resolved.set(key, result);
    return result;
  };
}

function rootGroups(slots: (ContentSlot | ReturnSlot)[]): RootGroup[] {
  return slots.flatMap((slot, rootIndex) => {
    if (slot.kind !== "content" || slot.relation.kind === "cutaway") return [];
    const root = slot as RootSlot;
    const children: ContentSlot[] = [];
    let cursor = rootIndex + 1;
    while (cursor < slots.length) {
      const candidate = slots[cursor]!;
      if (candidate.kind !== "content" || candidate.relation.kind !== "cutaway" || candidate.relation.parentSlotId !== root.id) break;
      children.push(candidate);
      cursor += 1;
    }
    const possibleReturn = children.length > 0 ? slots[cursor] : undefined;
    const returnSlot = possibleReturn?.kind === "return" && possibleReturn.parentSlotId === root.id
      ? possibleReturn
      : undefined;
    const nextIndex = returnSlot ? cursor + 1 : cursor;
    const nextRootIndex = nextIndex < slots.length && slots[nextIndex]!.kind === "content" && slots[nextIndex]!.relation.kind !== "cutaway"
      ? nextIndex
      : undefined;
    return [{
      root,
      rootIndex,
      children,
      ...(returnSlot ? { returnSlot, returnIndex: cursor } : {}),
      endIndex: returnSlot ? cursor : cursor - 1,
      ...(nextRootIndex !== undefined ? { nextRootIndex } : {}),
    }];
  });
}

function activeRootAt(groups: RootGroup[], row: NarrationBlockV2, tokenIndex: number): RootGroup | undefined {
  let active: RootGroup | undefined;
  for (const group of groups) {
    const start = slotStart(group.root, row);
    if (start === null) return undefined;
    if (start > tokenIndex) break;
    active = group;
  }
  if (!active) return undefined;
  return active;
}

function slotStart(slot: ContentSlot, row: NarrationBlockV2): number | null {
  if (slot.boundaryBefore.kind === "row_start") return 0;
  return (slot.boundaryBefore.kind === "spoken_word" || slot.boundaryBefore.kind === "audible_word_end")
    ? wordCoverageOffsetV2(slot.boundaryBefore.anchor, row)
    : null;
}

function hostState(slot: ContentSlot): Exclude<ProjectedHostStateV2, "unresolved"> {
  if (slot.payload.kind === "on_camera") return "on_camera";
  if (slot.payload.kind === "undefined") return "undefined";
  return "voiceover";
}

function payloadId(payload: ContentSlot["payload"]): string | null {
  return payload.kind === "on_camera" ? null : payload.payloadId;
}

/**
 * One appearance per uninterrupted picture. Adjacent On Camera coverage is a
 * single passage whatever slots store it (D182, D190), unless two explicit
 * framings differ (TL#1963; the same rule as `cameraRuns` in coverage). A
 * passage is a return only when a real visual comes right before it and the
 * same shot appeared earlier in the row (D193). Nothing here depends on how
 * the return is stored.
 */
function coalesceAppearances(
  tokens: ProjectedTokenV2[],
  slots: ProjectedPrimarySlotV2[],
  framingBySlot: ReadonlyMap<string, OnCameraFramingV2>,
): ProjectedAppearanceV2[] {
  const slotById = new Map(slots.map((slot) => [slot.slotId, slot]));
  const appearances: ProjectedAppearanceV2[] = [];
  for (let start = 0; start < tokens.length;) {
    const token = tokens[start]!;
    if (!token.primarySlotId || token.hostState === "unresolved") {
      start += 1;
      continue;
    }
    const onCamera = token.hostState === "on_camera";
    let explicit = framingBySlot.get(token.primarySlotId);
    let end = start + 1;
    for (; end < tokens.length; end += 1) {
      const next = tokens[end]!;
      if (next.primarySlotId === token.primarySlotId) continue;
      if (!onCamera || next.hostState !== "on_camera") break;
      const framing = framingBySlot.get(next.primarySlotId ?? "");
      if (framing && explicit && framing !== explicit) break;
      explicit ??= framing;
    }
    const slot = slotById.get(token.primarySlotId);
    if (slot) {
      const framing = onCamera ? explicit ?? "wide" : null;
      const before = appearances.at(-1);
      const onCameraResumes = framing !== null && before !== undefined && before.hostState !== "on_camera" &&
        before.endTokenIndexExclusive === start &&
        appearances.some((earlier) => earlier.hostState === "on_camera" && earlier.framing === framing);
      appearances.push({
        framing,
        slotId: slot.slotId,
        payloadId: slot.payloadId,
        structuralIndex: slot.structuralIndex,
        humanOrdinal: slot.humanOrdinal,
        hostState: token.hostState,
        startTokenIndex: start,
        endTokenIndexExclusive: end,
        startTokenId: tokens[start]?.tokenId ?? null,
        endTokenId: tokens[end]?.tokenId ?? null,
        onCameraResumes,
      });
    }
    start = end;
  }
  return appearances;
}

/**
 * The card stack and brackets, read from the same appearances as the words.
 * A visual's first appearance is its full card; a later one is the compact
 * "resumes" card after a cutaway. On Camera has cards but never brackets.
 */
function projectCards(
  appearances: ProjectedAppearanceV2[],
  slots: ProjectedPrimarySlotV2[],
  row: NarrationBlockV2,
): { cards: ProjectedCardV2[]; brackets: ProjectedBracketV2[] } {
  const slotById = new Map(slots.map((slot) => [slot.slotId, slot]));
  const spoken = spokenTokensV2(row);
  const seen = new Set<string>();
  const cards: ProjectedCardV2[] = appearances.map((appearance) => {
    const onCamera = appearance.hostState === "on_camera";
    const compact = onCamera ? appearance.onCameraResumes : seen.has(appearance.slotId);
    seen.add(appearance.slotId);
    return {
      kind: onCamera ? "on_camera" : slotById.get(appearance.slotId)?.payloadKind === "undefined" ? "undefined" : "visual",
      compact,
      slotId: appearance.slotId,
      payloadId: appearance.payloadId,
      humanOrdinal: appearance.humanOrdinal,
      framing: appearance.framing,
      startTokenIndex: appearance.startTokenIndex,
      endTokenIndexExclusive: appearance.endTokenIndexExclusive,
      recovery: null,
    };
  });
  // D135/D146: an ordinary narration row can have no words yet still own its
  // one main picture. With no token appearances, project a zero-word card
  // rather than making that retained picture disappear from the editor.
  if (spoken.length === 0 && row.text === "" && row.plainDirection !== true && slots.length === 1) {
    const only = slots[0]!;
    const stored = row.primaryVisualSequence?.slots[0];
    const framing = stored?.kind === "content" && stored.payload.kind === "on_camera"
      ? onCameraFramingV2(stored.payload) : null;
    cards.push({
      kind: only.payloadKind === "on_camera" ? "on_camera" : only.payloadKind === "undefined" ? "undefined" : "visual",
      compact: false, slotId: only.slotId, payloadId: only.payloadId, humanOrdinal: only.humanOrdinal,
      framing, startTokenIndex: 0, endTokenIndexExclusive: 0, recovery: null,
    });
  }
  for (const item of row.unattachedVisuals ?? []) {
    cards.push({
      kind: "unattached_visual", compact: false, slotId: item.slotId, payloadId: item.payload.payloadId,
      humanOrdinal: null, framing: null, startTokenIndex: null, endTokenIndexExclusive: null, recovery: "attach_to_words",
    });
  }
  const brackets: ProjectedBracketV2[] = [];
  for (const appearance of appearances) {
    if (appearance.hostState === "on_camera") continue;
    const existing = brackets.find((bracket) => bracket.slotId === appearance.slotId);
    if (existing) {
      existing.endTokenIndexExclusive = appearance.endTokenIndexExclusive;
      existing.lastTokenId = spoken[appearance.endTokenIndexExclusive - 1]?.id ?? null;
      continue;
    }
    brackets.push({
      slotId: appearance.slotId,
      payloadId: appearance.payloadId,
      startTokenIndex: appearance.startTokenIndex,
      endTokenIndexExclusive: appearance.endTokenIndexExclusive,
      startTokenId: appearance.startTokenId,
      lastTokenId: spoken[appearance.endTokenIndexExclusive - 1]?.id ?? null,
    });
  }
  return { cards, brackets };
}

function estimateMediaCuts(
  row: NarrationBlockV2,
  groups: RootGroup[],
  options: PrimarySequenceProjectionOptionsV2,
  diagnostics: AuthoringDiagnosticV2[],
): MediaCutEstimateV2[] {
  const estimates: MediaCutEstimateV2[] = [];
  for (const group of groups) {
    const controller = group.root;
    const next = group.nextRootIndex === undefined
      ? undefined
      : row.primaryVisualSequence!.slots[group.nextRootIndex];
    if (controller.playoutPolicy !== "complete_logged_clip" || next?.kind !== "content") continue;
    const payload = controller.payload;
    if (payload.kind !== "visual" || payload.pictureKind !== "clip" || payload.sourceUsage === null || payload.source.kind !== "media_reference") continue;
    const mediaReferenceId = payload.source.mediaReferenceId;
    const bounds = options.mediaBounds?.find((item) => item.mediaReferenceId === mediaReferenceId);
    if (!bounds || payload.sourceUsage.sourceInFrame === undefined || !validBounds(bounds, payload.sourceUsage.sourceInFrame)) continue;
    const startIndex = slotStart(controller, row);
    if (startIndex === null) continue;
    const timingMap = options.narrationTimingMaps?.find((item) => item.blockId === row.id);
    const preview = timingMap && !options.narrationBoundaryEvidence?.some((item) => item.blockId === row.id) && validPreviewTiming(row, timingMap) ? timingMap : null;
    const source = preview ? "verified_preview" : "400ms_per_token_fallback";
    const tokenTimes = preview ? previewTokenTimes(row, preview) : fallbackTokenTimes(row);
    const startTime = startIndex === 0
      ? fraction(0n, 1n)
      : tokenTimes[startIndex]?.start ?? null;
    if (!startTime) continue;
    const sourceDuration = fraction(
      BigInt(bounds.loggedEndExclusiveFrame - payload.sourceUsage.sourceInFrame) * BigInt(bounds.frameRate.denominator),
      BigInt(bounds.frameRate.numerator),
    );
    const cutTime = add(startTime, sourceDuration);
    const nextToken = tokenTimes.findIndex((time) => compare(time.end, cutTime) > 0);
    const spokenTokens = spokenTokensV2(row);
    const windowStart = nextToken < 0
      ? spokenTokens.length
      : Math.max(0, Math.min(nextToken - 2, spokenTokens.length - 5));
    const window = nextToken < 0 ? [] : spokenTokens.slice(windowStart, Math.min(windowStart + 5, spokenTokens.length)).map((token) => token.id);
    const cutWire = fractionToWire(cutTime);
    if (!cutWire) {
      diagnostics.push({
        code: "MEDIA_CUT_ESTIMATE_OVERFLOW",
        message: "The display estimate exceeds the rational time range.",
        jsonPath: `/activeDraft/blocks/${row.id}/primaryVisualSequence`,
        severity: "warning",
        blockId: row.id,
        entityId: controller.id,
      });
      continue;
    }
    const hasStageDirections = row.tokens.some((token) => token.spoken === false);
    const hashInput = JSON.stringify({
      policy: "media_cut_estimate/v1",
      blockId: row.id,
      blockVersion: row.version,
      text: row.text,
      tokens: row.tokens.map((token) => hasStageDirections
        ? [token.id, token.value, token.startOffset, token.endOffset, token.spoken !== false]
        : [token.id, token.value, token.startOffset, token.endOffset]),
      controllerSlotId: controller.id,
      payloadId: payload.payloadId,
      boundaryBefore: controller.boundaryBefore,
      playoutPolicy: controller.playoutPolicy,
      sourceInFrame: payload.sourceUsage.sourceInFrame,
      bounds,
      previewTimingHash: preview?.timingHash ?? null,
      tokenTimes: preview ? preview.tokens.map((token) => [token.tokenId, token.startTime, token.audibleEnd ?? null, token.endBasis]) : null,
    });
    estimates.push({
      policy: "media_cut_estimate/v1",
      label: "Estimated media-timed cut",
      controllerSlotId: controller.id,
      nextSlotId: next.id,
      timingSource: source,
      estimatedCutSeconds: cutWire,
      tokenWindow: window,
      inputHash: sha256(hashInput),
      numberedCapsOmitted: true,
    });
  }
  return estimates;
}

function validPreviewTiming(row: NarrationBlockV2, timing: NarrationTokenTimingMapV2): boolean {
  const spokenTokens = spokenTokensV2(row);
  if (
    timing.blockRevision !== row.version ||
    timing.textHash !== sha256(row.text) ||
    !/^sha256:[a-f0-9]{64}$/u.test(timing.timingHash) ||
    !["audible_word_marks", "next_word_derived"].includes(timing.precision) ||
    timing.tokens.length !== spokenTokens.length
  ) return false;
  return spokenTokens.every((token, index) => {
    const timed = timing.tokens[index];
    const end = timingEnd(timing, index);
    return timed?.tokenId === token.id &&
      timed.startOffset === token.startOffset &&
      timed.endOffset === token.endOffset &&
      timed.quotedText === token.value &&
      validTime(timed.startTime) &&
      end !== undefined && validTime(end) &&
      compare(
        fraction(BigInt(end.numerator), BigInt(end.denominator)),
        fraction(BigInt(timed.startTime.numerator), BigInt(timed.startTime.denominator)),
      ) > 0;
  });
}

function previewTokenTimes(row: NarrationBlockV2, timing: NarrationTokenTimingMapV2): { start: BigFraction; end: BigFraction }[] {
  return spokenTokensV2(row).map((_, index) => {
    const timed = timing.tokens[index]!;
    const start = fraction(BigInt(timed.startTime.numerator), BigInt(timed.startTime.denominator));
    const endWire = timingEnd(timing, index);
    const end = fraction(BigInt(endWire!.numerator), BigInt(endWire!.denominator));
    return { start, end };
  });
}

function timingEnd(timing: NarrationTokenTimingMapV2, index: number): RationalTime | undefined {
  const token = timing.tokens[index];
  if (token?.endBasis === "evidenced_audible_end") return token.audibleEnd;
  if (token?.endBasis === "next_word_derived") return timing.tokens[index + 1]?.startTime;
  return undefined;
}

function fallbackTokenTimes(row: NarrationBlockV2): { start: BigFraction; end: BigFraction }[] {
  return spokenTokensV2(row).map((_, index) => ({
    start: fraction(BigInt(index * 400), 1000n),
    end: fraction(BigInt((index + 1) * 400), 1000n),
  }));
}

function validBounds(bounds: LoggedMediaBoundsV2, sourceInFrame: number): boolean {
  return Number.isSafeInteger(bounds.loggedStartFrame) &&
    Number.isSafeInteger(bounds.loggedEndExclusiveFrame) &&
    bounds.loggedEndExclusiveFrame > bounds.loggedStartFrame &&
    Number.isSafeInteger(sourceInFrame) &&
    sourceInFrame >= bounds.loggedStartFrame &&
    sourceInFrame < bounds.loggedEndExclusiveFrame &&
    Number.isSafeInteger(bounds.frameRate.numerator) &&
    bounds.frameRate.numerator > 0 &&
    Number.isSafeInteger(bounds.frameRate.denominator) &&
    bounds.frameRate.denominator > 0 &&
    /^sha256:[a-f0-9]{64}$/u.test(bounds.contentHash);
}

function validTime(value: RationalTime): boolean {
  return Number.isSafeInteger(value.numerator) &&
    value.numerator >= 0 &&
    Number.isSafeInteger(value.denominator) &&
    value.denominator > 0;
}

function fraction(n: bigint, d: bigint): BigFraction {
  const divisor = gcd(n, d);
  return { n: n / divisor, d: d / divisor };
}

function subtract(left: BigFraction, right: BigFraction): BigFraction {
  return fraction(left.n * right.d - right.n * left.d, left.d * right.d);
}

function add(left: BigFraction, right: BigFraction): BigFraction {
  return fraction(left.n * right.d + right.n * left.d, left.d * right.d);
}

function compare(left: BigFraction, right: BigFraction): number {
  const value = left.n * right.d - right.n * left.d;
  return value < 0n ? -1 : value > 0n ? 1 : 0;
}

function fractionToWire(value: BigFraction): RationalTime | null {
  const numerator = Number(value.n);
  const denominator = Number(value.d);
  return Number.isSafeInteger(numerator) && Number.isSafeInteger(denominator)
    ? { numerator, denominator }
    : null;
}

function gcd(left: bigint, right: bigint): bigint {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) [a, b] = [b, a % b];
  return a || 1n;
}

function sha256(value: string): string {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function emptyRow(blockId: string, diagnostics: AuthoringDiagnosticV2[]): PrimarySequenceRowProjectionV2 {
  return {
    blockId,
    sequenceId: null,
    renderable: false,
    tokens: [],
    appearances: [],
    cards: [],
    brackets: [],
    unattached: [],
    slots: [],
    returns: [],
    overlays: [],
    supportingItems: [],
    mediaCutEstimates: [],
    diagnostics,
  };
}

function isDocument(value: unknown): value is ScriptDocumentV2 {
  return typeof value === "object" && value !== null &&
    "schemaVersion" in value &&
    value.schemaVersion === "script-document/v2" &&
    "activeDraft" in value &&
    typeof value.activeDraft === "object" && value.activeDraft !== null &&
    "blocks" in value.activeDraft && Array.isArray(value.activeDraft.blocks);
}
