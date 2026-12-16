import {
  createResearchClipOccurrenceV2, type ResearchLoggedCandidateInputV2,
} from "./authoring-v2-research-snapshot.js";
import { applyRowEditV2 } from "./authoring-v2-rows.js";
import type {
  RationalRate, RationalTime, ResearchFrameBindingV2, ScriptDocumentV2,
} from "./generated/contracts-v2.js";
import { sourceFramesForDurationV2 } from "./compiler-core-v2.js";

export interface FootageReplacementTargetV2 {
  rowId: string;
  rowVersion: number;
  placementId: string;
  payloadId: string;
}

export interface VerifiedFootageReplacementV2 {
  target: FootageReplacementTargetV2;
  candidate: ResearchLoggedCandidateInputV2;
  binding: ResearchFrameBindingV2;
  sourceRate: RationalRate;
  duration: RationalTime;
}

export function findFootageReplacementTargetV2(document: ScriptDocumentV2, target: FootageReplacementTargetV2) {
  const row = document.activeDraft.blocks.find((item) => item.id === target.rowId);
  if (!row || row.version !== target.rowVersion || row.version >= Number.MAX_SAFE_INTEGER ||
      document.stashGroups?.some((group) => group.rowIds.includes(row.id))) return null;
  if (row.type === "visual_only") {
    const visual = target.placementId === row.id ? row : row.additionalVisuals?.find((item) =>
      item.payload.payloadId === target.placementId);
    if (!visual?.researchClip || visual.payload.payloadId !== target.payloadId ||
        visual.visualOnlyTiming.matchAudioDuration) return null;
    return { kind: "wordless" as const, row, visual };
  }
  if (row.type !== "narration" || row.state !== "active" || row.attachedFootage) return null;
  const sequence = row.primaryVisualSequence;
  const slot = sequence?.slots.find((item) => item.id === target.placementId);
  if (!sequence || sequence.version >= Number.MAX_SAFE_INTEGER || slot?.kind !== "content" ||
      slot.version >= Number.MAX_SAFE_INTEGER || slot.playoutPolicy !== "match_structural_interval" ||
      slot.payload.kind !== "visual" || !slot.payload.researchClip ||
      slot.payload.payloadId !== target.payloadId) return null;
  return { kind: "anchored" as const, row, sequence, slot, payload: slot.payload };
}

/** The caller supplies separately verified source and placement clocks. */
export function replaceResearchClipV2(
  document: ScriptDocumentV2, target: FootageReplacementTargetV2,
  candidate: ResearchLoggedCandidateInputV2, binding: ResearchFrameBindingV2,
  sourceRate: RationalRate, duration: RationalTime,
) {
  const updated = structuredClone(document);
  const owner = findFootageReplacementTargetV2(updated, target);
  // A new source cannot inherit authored words or an immutable raster from a different clip.
  if (!owner || (owner.kind === "anchored" ? owner.payload : owner.visual.payload).youtubePresentation) return null;
  const startFrame = binding.loggedStartFrame;
  const durationFrames = sourceFramesForDurationV2(duration, sourceRate);
  if (durationFrames > binding.loggedEndFrame - startFrame) return null;
  const replacement = createResearchClipOccurrenceV2({
    rowId: owner.row.id, payloadId: target.payloadId, orderKey: owner.row.orderKey,
    candidate, frameBinding: binding, selectedRange: { startFrame, endFrame: startFrame + durationFrames },
  });
  const range = replacement.visualOnlyTiming.selectedSourceRange!;
  const source = { pictureKind: replacement.payload.pictureKind, source: replacement.payload.source };
  if (owner.kind === "anchored") {
    Object.assign(owner.payload, source, {
      researchClip: replacement.researchClip, frameBinding: binding,
      selectedSourceRange: range, sourceUsage: { sourceInFrame: startFrame },
    });
    owner.slot.version++;
    owner.sequence.version++;
  } else {
    Object.assign(owner.visual, { researchClip: replacement.researchClip, frameBinding: binding,
      visualOnlyTiming: { kind: "visual_only", selectedSourceRange: range, placementDuration: duration },
    });
    Object.assign(owner.visual.payload, source);
  }
  owner.row.version++;
  return applyRowEditV2(document, document.rowEditRevision ?? 0,
    { kind: "edit_row", rowId: owner.row.id, row: owner.row });
}
