/** Pure, one-revision bridge from an authorized Research candidate to a script picture. */
import { randomUUID } from "node:crypto";

import type { ResearchFrameBindingV2, ResearchPlainClipSnapshotV2, RowGapV2, ScriptDocumentV2 } from "./generated/contracts-v2.js";
import { createResearchClipOccurrenceV2, type ResearchLoggedCandidateInputV2 } from "./authoring-v2-research-snapshot.js";
import { isCoverageRefusalV2 } from "./authoring-v2-coverage.js";
import { applyRowEditV2, type RowEditCommandV2, type RowEditResultV2 } from "./authoring-v2-rows.js";
import { attachVisualToWordsV2 } from "./authoring-v2-visual-lifecycle.js";
import { toNarratedPlacementV2, wordlessPlacementsV2 } from "./authoring-v2-wordless.js";

export type ResearchClipBrowserDestinationV2 =
  | { kind: "gap"; destination: RowGapV2 }
  | { kind: "stash"; sectionId: string | null; noteRowId: string | null; replace: boolean }
  | { kind: "stash_replacement"; rowId: string; expectedRowVersion: number; missingFileId: string }
  | { kind: "unattached"; rowId: string; expectedRowVersion: number; expectedSequenceVersion: number }
  | { kind: "selected_words"; rowId: string; expectedRowVersion: number; expectedSequenceVersion: number;
      startTokenId: string; endTokenId: string };

/** The caller supplies identity/version expectations, NOT the clip contents or frame binding. */
export interface ResearchClipBrowserInsertV2 {
  expectedDocumentRevision: number;
  researchProjectId: string;
  clipId: string;
  clipVersion: number;
  form?: ResearchPlainClipSnapshotV2["form"];
  placement: ResearchClipBrowserDestinationV2;
  trim?: { mediaReferenceId: string; startFrame: number; endFrame: number; anchor?: "out" };
}

function refused(document: ScriptDocumentV2, code: string, message: string): RowEditResultV2 {
  return { ok: false, document, diagnostics: [{ code, message, severity: "error", jsonPath: "$" }] };
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function reservedIds(value: unknown, ids = new Set<string>()): Set<string> {
  if (typeof value === "string" && uuid.test(value)) ids.add(value.toLowerCase());
  else if (value && typeof value === "object") {
    for (const child of Object.values(value)) reservedIds(child, ids);
  }
  return ids;
}

/** A refused insertion returns the exact original document object, never a partially edited clone. */
export function insertResearchClipBrowserV2(
  document: ScriptDocumentV2,
  candidate: ResearchLoggedCandidateInputV2 | ResearchPlainClipSnapshotV2,
  request: ResearchClipBrowserInsertV2,
  makeId: () => string = randomUUID,
  verifiedBinding?: ResearchFrameBindingV2,
  // Host-only audio evidence for an already bound new Draft-gap insertion.
  verifiedGapAudio?: "full" | "mute",
): RowEditResultV2 & { rowCommands?: RowEditCommandV2[] } {
  const identity = candidate && ("transcriptEvidence" in candidate
    ? { projectId: candidate.researchProjectId, id: candidate.clipId, version: candidate.clipVersion, form: candidate.form }
    : candidate);
  if (!request || !identity || !uuid.test(request.researchProjectId ?? "") ||
      !uuid.test(request.clipId ?? "") || !Number.isSafeInteger(request.clipVersion) || request.clipVersion < 1 ||
      request.researchProjectId.toLowerCase() !== identity.projectId?.toLowerCase() ||
      request.clipId.toLowerCase() !== identity.id?.toLowerCase() || request.clipVersion !== identity.version ||
      request.form !== ("form" in identity ? identity.form : undefined)) {
    return refused(document, "RESEARCH_CLIP_STALE", "The authorized Research clip identity, project or version has changed.");
  }
  if (!Number.isSafeInteger(request.expectedDocumentRevision) ||
      request.expectedDocumentRevision !== (document.rowEditRevision ?? 0) ||
      request.expectedDocumentRevision === Number.MAX_SAFE_INTEGER) {
    return refused(document, "ROW_REVISION_STALE", "The script changed before this clip was chosen.");
  }
  const placement = request.placement;
  const trim = request.trim;
  if (trim && (placement?.kind === "stash_replacement" || !verifiedBinding || verifiedBinding.mediaReferenceId !== trim.mediaReferenceId ||
      verifiedBinding.clipId !== request.clipId || verifiedBinding.clipVersion !== request.clipVersion ||
      !Number.isSafeInteger(trim.startFrame) || !Number.isSafeInteger(trim.endFrame) ||
      trim.startFrame < verifiedBinding.loggedStartFrame || trim.endFrame > verifiedBinding.loggedEndFrame ||
      trim.startFrame >= trim.endFrame ||
      (trim.anchor !== undefined && (trim.anchor !== "out" || placement?.kind !== "selected_words" ||
        trim.startFrame !== verifiedBinding.loggedStartFrame)))) return refused(document, "RESEARCH_TRIM_STALE", "The verified Library trim changed. Choose it again.");
  if (trim && placement?.kind === "gap" && verifiedGapAudio !== "full" && verifiedGapAudio !== "mute") {
    return refused(document, "RESEARCH_TRIM_STALE", "Verified audio evidence is unavailable for the trimmed gap clip.");
  }
  if (!placement || !["gap", "stash", "stash_replacement", "unattached", "selected_words"].includes(placement.kind)) {
    return refused(document, "RESEARCH_PLACEMENT_INVALID", "Choose a current script gap or narration row.");
  }

  let row: Extract<ScriptDocumentV2["activeDraft"]["blocks"][number], { type: "narration" }> | undefined;
  if (placement.kind === "selected_words" || placement.kind === "unattached") {
    row = document.activeDraft.blocks.find((block) => block.id === placement.rowId && block.type === "narration") as typeof row;
    if (!row) return refused(document, "ROW_NOT_FOUND", "Choose an active narration row, not a saved Stash row.");
    if (row.version !== placement.expectedRowVersion ||
        row.primaryVisualSequence?.version !== placement.expectedSequenceVersion ||
        placement.expectedSequenceVersion === Number.MAX_SAFE_INTEGER || row.version === Number.MAX_SAFE_INTEGER) {
      return refused(document, "SEQUENCE_VERSION_STALE", "The narration row or picture sequence changed before insertion.");
    }
  }

  // Reserve every UUID in the document (including Stash, payloads and tokens)
  // and the candidate. A bad ID factory is a refusal, not an accidental retarget.
  const ids = reservedIds(candidate, reservedIds(document));
  const nextId = (): string => {
    const id = makeId();
    if (typeof id !== "string" || !uuid.test(id) || ids.has(id.toLowerCase())) {
      throw new RangeError("A new Research picture needs an unused UUID.");
    }
    ids.add(id.toLowerCase());
    return id;
  };
  try {
    const occurrence = createResearchClipOccurrenceV2({
      rowId: nextId(), payloadId: nextId(), orderKey: `research-${nextId()}`, candidate,
      ...(placement.kind === "gap" ? { defaultAudioOnVerifiedGapBind: true as const } : {}),
      // Only the host can supply frame authority, never the browser.
      ...(trim && verifiedBinding ? { frameBinding: verifiedBinding,
        selectedRange: { startFrame: trim.startFrame, endFrame: trim.endFrame } } : {}),
    });
    if (placement.kind === "stash_replacement") {
      const current = (document.stash ?? []).flatMap(bundle => bundle.rows).find(item => item.id === placement.rowId);
      const entry = document.stashOutline?.find(item => item.rowId === placement.rowId);
      if (current?.type !== "visual_only" || current.version !== placement.expectedRowVersion ||
          !Number.isSafeInteger(current.version + 1) || current.researchClip || current.frameBinding ||
          current.additionalVisuals?.length || current.clearedNarration || current.payload.youtubePresentation ||
          current.payload.pictureKind !== "clip" || current.payload.source.kind !== "media_reference" ||
          current.payload.source.mediaReferenceId !== placement.missingFileId ||
          (entry && entry.kind !== "row" && entry.kind !== "clip") ||
          document.stashOutline?.some(item => item.parentRowId === current.id) ||
          document.stashGroups?.some(group => group.rowIds.includes(current.id))) {
        return refused(document, "STASH_SOURCE_CHANGED", "Choose the same missing standalone Stash clip again.");
      }
      // An explicit replacement gets its own source and logged selection. Never carry the old
      // file's frame range, binding or placement payload ID onto the new Research source.
      const replacement = { ...occurrence, id: current.id, orderKey: current.orderKey, version: current.version + 1,
        ...(current.stashChecklist !== undefined ? { stashChecklist: current.stashChecklist } : {}) };
      return applyRowEditV2(document, request.expectedDocumentRevision, { kind: "edit_row", rowId: current.id, row: replacement });
    }

    if (placement.kind === "gap") {
      // #2569's pending default is consumed by binding. The #2476 trim path
      // already has that binding, so apply the host-verified default atomically.
      if (trim && verifiedGapAudio) occurrence.payload.audioPolicy = verifiedGapAudio;
      return applyRowEditV2(document, request.expectedDocumentRevision, {
        kind: "create_row", row: occurrence, destination: placement.destination,
      });
    }

    if (placement.kind === "stash") {
      const note = placement.noteRowId === null ? null : (document.stash ?? [])
        .flatMap((bundle) => bundle.rows).find((item) => item.id === placement.noteRowId);
      if ((placement.noteRowId !== null && (note?.type !== "narration" ||
          (note.attachedFootage !== undefined) !== placement.replace)) ||
          (placement.noteRowId === null && placement.replace)) {
        return refused(document, "STASH_ATTACHMENT_CHANGED", "The Stash note or its footage changed. Choose the clip again.");
      }
      const create: RowEditCommandV2 = {
        kind: "create_stash_clip", row: occurrence, bundleId: nextId(),
        sectionId: placement.sectionId, parentRowId: null, afterRowId: null,
        ...(placement.sectionId === null || note ? { atStart: true as const } : {}),
      };
      const added = applyRowEditV2(document, request.expectedDocumentRevision, create);
      if (!added.ok) return added;
      if (!note) return { ...added, rowCommands: [create] };
      const attach: RowEditCommandV2 = placement.replace
        ? { kind: "replace_stash_footage", noteRowId: note.id, clipRowId: occurrence.id, releasedBundleId: nextId() }
        : { kind: "attach_stash_footage", noteRowId: note.id, clipRowId: occurrence.id };
      const result = applyRowEditV2(added.document, added.document.rowEditRevision!, attach);
      return result.ok ? { ...result, rowCommands: [create, attach] } : { ...result, document };
    }

    const converted = toNarratedPlacementV2(wordlessPlacementsV2(occurrence)[0]!);
    if (!("value" in converted)) return refused(document, converted.code, converted.message);
    if (trim?.anchor === "out") converted.value.sourceUsage = { sourceOutFrame: trim.endFrame };
    const updated = structuredClone(row!);
    const slotId = nextId();
    updated.unattachedVisuals = [...(updated.unattachedVisuals ?? []), {
      slotId, payload: converted.value, version: 1,
    }];
    if (placement.kind === "selected_words") {
      const attached = attachVisualToWordsV2(updated, slotId, placement.startTokenId, placement.endTokenId);
      if (isCoverageRefusalV2(attached)) return refused(document, attached.code, attached.message);
    } else {
      updated.primaryVisualSequence!.version += 1;
    }
    updated.version += 1;
    return applyRowEditV2(document, request.expectedDocumentRevision, {
      kind: "edit_row", rowId: updated.id, row: updated,
    });
  } catch (error) {
    return refused(document, "RESEARCH_INSERT_INVALID", error instanceof Error ? error.message : "Cannot create this Research picture.");
  }
}
