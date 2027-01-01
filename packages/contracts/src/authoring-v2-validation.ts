import { PRESENTER_CHOICE_FIELDS, presenterWordMarkV2 } from "./presenter-choices.js";
import type { ErrorObject } from "ajv/dist/2020.js";
import { validateStructure } from "./authoring-v2-structure.js";
import type {
  ContentSlot,
  NarratedVisualPayloadV2,
  NarrationBlockV2,
  MusicCueTimingV2,
  ReturnSlot,
  RowGapV2,
  RowStashBundleV2,
  ScriptDocumentV2,
  StashOutlineEntryV2,
  SupportingItemV2,
  TextAnchorRange,
  TimedPlacement,
  ResearchFrameBindingV2,
  ResearchPlainClipSnapshotV2,
  QuoteBoxV2,
  TableV2,
  VisualOnlyBlockV2,
  StandaloneVisualPayloadV2,
} from "./generated/contracts-v2.js";
import type {
  WordBoundaryAnchorV2,
  AuthoringDiagnosticV2,
  AuthoringValidationResultV2,
} from "./authoring-v2.js";
import { inspectStageDirectionsV2, spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import { ev24TableProblems } from "./ev24-table.js";
import { TABLE_FATAL_CODES } from "./ev24-table-codes.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";
import { isPlainResearchClipV2, transcriptResearchClipV2, type ResearchClipRecordV2 } from "./research-plain-clip.js";
import { researchStashLocationProblemV2, researchStashSnapshotProblemV2 } from "./research-stash-v2.js";
import { rowTransitionDividerV2 } from "./authoring-v2-row-transitions.js";
import { youtubePresentationStaticProblemsV2 } from "./authoring-v2-youtube-presentation.js";
import { stashGroupLocationProblemV2 } from "./authoring-v2-stash-groups.js";

import { stashedResearchStillV2 } from "./authoring-v2-wordless.js";
import { pagePlacementProblem } from "./authoring-v2-page.js";

type DraftBlock = ScriptDocumentV2["activeDraft"]["blocks"][number];
type PointAnchor = NonNullable<TimedPlacement["start"]>;

/** The one lawful state of a clip without transcript evidence: placed, with no media claim. */
function plainClipProblem(
  clip: ResearchPlainClipSnapshotV2, pictureKind: string, sourceKind: string, claims: readonly unknown[],
): string | undefined {
  if (clip.startMs >= clip.endMs) return "A Research clip must start before it ends.";
  if (clip.form === "library_item" ? clip.source.youtubeVideoId !== undefined : clip.source.localFile !== undefined) {
    return "Only a clip marked on the player names a YouTube video, and only a Library clip names a local file.";
  }
  return pictureKind !== "unresolved_visual" || sourceKind !== "unresolved_visual" ||
    claims.some((claim) => claim !== undefined && claim !== null)
    ? "A Research clip without transcript evidence cannot claim media frames yet." : undefined;
}

/** A wall is a complete standalone picture row, never a placement inside another row. */
function wallRowProblem(row: VisualOnlyBlockV2, embedded: boolean): boolean {
  if (row.additionalVisuals?.some(visual => visual.payload.pictureKind === "wall_of_text")) return true;
  if (row.payload.pictureKind !== "wall_of_text") return false;
  const timing = row.visualOnlyTiming;
  return embedded || row.additionalVisuals !== undefined || row.clearedNarration !== undefined ||
    row.researchClip !== undefined || row.frameBinding !== undefined ||
    timing.selectedSourceRange !== undefined || timing.matchAudioDuration !== undefined ||
    timing.placementDuration !== undefined || timing.durationOverrideMs === undefined;
}

/** Validate v2 serialization and authored semantics without repair or inference. */
export function validateScriptDocumentV2(
  input: unknown,
): AuthoringValidationResultV2 {
  return validateDocumentV2(input);
}

function validateDocumentV2(
  input: unknown,
  parkedGap?: RowGapV2,
  originalFollowingSection?: RowStashBundleV2["originalFollowingSection"],
): AuthoringValidationResultV2 {
  if (!validateStructure(input)) {
    return {
      valid: false,
      diagnostics: (validateStructure.errors ?? []).map(schemaDiagnostic),
    };
  }
  const document = input;
  const diagnostics: AuthoringDiagnosticV2[] = [];
  // All schema-validated visual payloads, including parked/attached rows and
  // secondary standalone pictures. No server-side evidence is inferred here.
  const inspectPages = (value: unknown, path: string, row?: NarrationBlockV2): void => {
    if (Array.isArray(value)) {
      value.forEach((child, index) => inspectPages(child, `${path}/${index}`, row));
      return;
    }
    if (!value || typeof value !== "object") return;
    const object = value as Record<string, unknown>;
    if (object.type === "narration") row = object as unknown as NarrationBlockV2;
    else if (object.type === "visual_only") row = undefined;
    if (object.kind === "visual" && typeof object.payloadId === "string") {
      const payload = object as unknown as NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;
      const error = pagePlacementProblem(payload, document.projectId);
      if (error) diagnostics.push({ code: "PAGE_PLACEMENT_INVALID", message: error, jsonPath: path, entityId: payload.payloadId });
      if (payload.pageCues?.some(cue => !row || wordIndexV2(cue.anchor, row) === null)) {
        diagnostics.push({ code: "PAGE_CUE_ANCHOR_INVALID", message: "Page cues must name a current spoken word in their narration row.", jsonPath: `${path}/pageCues`, entityId: payload.payloadId });
      }
    }
    for (const [key, child] of Object.entries(object)) inspectPages(child, `${path}/${key}`, row);
  };
  inspectPages(document, "");

  const ids = new Map<string, string>();
  const blocksById = new Map<string, DraftBlock>();
  const overlayIds = new Set(
    document.activeDraft.blocks.flatMap((block) =>
      block.type === "narration" ? block.overlayEvents.map((event) => event.id) : [],
    ),
  );
  const cueIds = new Set((document.rowAudioSpans ?? []).filter((span) => (span.role ?? "music") === "music").map((span) => span.id));
  const matchedCues = new Set<string>();
  const validateAudioMatch = (
    timing: { matchAudioDuration?: { cueId: string } },
    pictureKind: string,
    path: string,
    blockId: string,
    payloadId: string,
  ): void => {
    const match = timing.matchAudioDuration;
    if (!match) return;
    if (!["image", "capture", "graphic", "intentional_placeholder"].includes(pictureKind)) {
      diagnostics.push({
        code: "MUSIC_MATCH_INVALID",
        message: "Only a still or other untimed visual can match a music cue.",
        jsonPath: `${path}/visualOnlyTiming/matchAudioDuration`,
        blockId,
        entityId: payloadId,
      });
    }
    if (!cueIds.has(match.cueId) || matchedCues.has(match.cueId)) {
      diagnostics.push({
        code: "MUSIC_MATCH_INVALID",
        message: cueIds.has(match.cueId)
          ? "A music cue can match only one visual. Clear the other visual's match first."
          : "The matched music cue is missing. Choose another cue or clear the match.",
        jsonPath: `${path}/visualOnlyTiming/matchAudioDuration/cueId`,
        blockId,
        entityId: payloadId,
      });
    }
    matchedCues.add(match.cueId);
  };

  const validatePresentation = (
    payload: NarratedVisualPayloadV2 | StandaloneVisualPayloadV2,
    researchClip: ResearchClipRecordV2 | undefined,
    path: string,
    blockId: string,
    claims?: Pick<VisualOnlyBlockV2, "frameBinding"> & { selectedSourceRange?: unknown; sourceUsage?: unknown },
  ): void => {
    const narrated = "sourceUsage" in payload ? payload as NarratedVisualPayloadV2 : undefined;
    if (narrated?.sourceUsage?.sourceOutFrame !== undefined) {
      const { frameBinding, selectedSourceRange, sourceUsage } = narrated;
      const snapshot = transcriptResearchClipV2(researchClip);
      if (payload.pictureKind !== "clip" || payload.source.kind !== "media_reference" ||
          !snapshot || !frameBinding || !selectedSourceRange ||
          frameBinding.clipId !== snapshot.clipId || frameBinding.clipVersion !== snapshot.clipVersion ||
          frameBinding.mediaReferenceId !== payload.source.mediaReferenceId ||
          selectedSourceRange.startFrame !== frameBinding.loggedStartFrame ||
          selectedSourceRange.startFrame + selectedSourceRange.durationFrames !== sourceUsage.sourceOutFrame ||
          sourceUsage.sourceOutFrame <= frameBinding.loggedStartFrame ||
          sourceUsage.sourceOutFrame > frameBinding.loggedEndFrame) {
        diagnostics.push({ code: "RESEARCH_CLIP_INVALID", message: "A pinned out point needs its exact verified logged start and exclusive out frame.",
          jsonPath: path, blockId, entityId: payload.payloadId });
      }
    }
    if (isPlainResearchClipV2(researchClip)) {
      // Every placement passes through here, including waiting and overlay visuals.
      const owned = claims ?? payload as NarratedVisualPayloadV2;
      const problem = plainClipProblem(researchClip, payload.pictureKind, payload.source.kind,
        [owned.frameBinding, owned.selectedSourceRange, owned.sourceUsage, payload.youtubePresentation]);
      if (problem) diagnostics.push({ code: "RESEARCH_CLIP_INVALID", message: problem, jsonPath: path, blockId, entityId: payload.payloadId });
      return;
    }
    if (!payload.youtubePresentation) return;
    const report = (suffix: string, message: string): void => {
      diagnostics.push({ code: "YOUTUBE_PRESENTATION_INVALID", message,
        jsonPath: `${path}/youtubePresentation${suffix}`, blockId, entityId: payload.payloadId });
    };
    // An unresolved Research clip may retain authored work for explicit review.
    if (!researchClip || (payload.pictureKind !== "clip" && payload.pictureKind !== "unresolved_visual")) {
      report("", "YouTube presentation belongs to a Research footage placement.");
    }
    // Narration anchor currency is reviewed at the exact occurrence, not here:
    // a text/coverage edit or stash move must retain stale authored intent.
    for (const problem of youtubePresentationStaticProblemsV2(payload.youtubePresentation)) {
      report(problem.path, problem.message);
    }
  };

  const addId = (id: string, path: string, owner?: string): void => {
    const prior = ids.get(id);
    if (prior !== undefined) {
      diagnostics.push({
        code: "ENTITY_ID_DUPLICATE",
        message: `Entity ID duplicates the entity at ${prior}.`,
        jsonPath: path,
        ...(owner ? { blockId: owner } : {}),
        entityId: id,
      });
    } else {
      ids.set(id, path);
    }
  };

  const checkWallRow = (row: VisualOnlyBlockV2, path: string, embedded: boolean): void => {
    if (wallRowProblem(row, embedded)) diagnostics.push({
      code: "WALL_OF_TEXT_NOT_EXCLUSIVE",
      message: "A Wall of Text must be the only visual in its own narration-free row, with an untimed hold.",
      jsonPath: path, blockId: row.id, entityId: row.payload.payloadId,
    });
  };

  for (const [blockIndex, block] of document.activeDraft.blocks.entries()) {
    const path = `/activeDraft/blocks/${blockIndex}`;
    const prior = blocksById.get(block.id);
    if (prior) {
      diagnostics.push({
        code: "BLOCK_ID_DUPLICATE",
        message: `Block ID duplicates another active block.`,
        jsonPath: `${path}/id`,
        blockId: block.id,
        entityId: block.id,
      });
    } else blocksById.set(block.id, block);
    addId(block.id, `${path}/id`, block.id);
    if (block.type === "visual_only") checkWallRow(block, path, false);
    if (block.type === "narration" && block.attachedFootage) {
      checkWallRow(block.attachedFootage.clip, `${path}/attachedFootage/clip`, true);
    }
    if (block.type === "visual_only" && block.clearedNarration) {
      const visualIds = [block.payload, ...(block.additionalVisuals ?? []).map((item) => item.payload)]
        .map((visual) => visual.payloadId);
      const slotVisualIds = new Set(block.clearedNarration.slots.map((slot) => slot.visualId));
      if (slotVisualIds.size !== block.clearedNarration.slots.length ||
          visualIds.length !== slotVisualIds.size || visualIds.some((id) => !slotVisualIds.has(id))) {
        diagnostics.push({
          code: "CLEARED_NARRATION_INVALID",
          message: "A cleared narration picture sequence must identify each picture exactly once.",
          jsonPath: `${path}/clearedNarration/slots`,
          blockId: block.id,
        });
      }
    }
    if (block.type !== "narration") continue;

    validateTokens(block, path, diagnostics, addId);
    if (block.plainDirection === true) {
      block.tokens.forEach((token, tokenIndex) => {
        if (token.spoken !== false) diagnostics.push({
          code: "PLAIN_DIRECTION_INTENT_INVALID",
          message: "A plain direction requires every frozen token to be explicitly nonspoken.",
          jsonPath: `${path}/tokens/${tokenIndex}/spoken`,
          blockId: block.id,
          entityId: token.id,
        });
      });
    }
    // Literal brackets in whole-row plain directions are text, not #341 syntax.
    const stageDirections = block.plainDirection === true
      ? { issues: [] }
      : inspectStageDirectionsV2(block);
    stageDirections.issues.forEach((issue) => diagnostics.push({
      code: "STAGE_DIRECTION_PAIR_INVALID",
      message: issue.message,
      jsonPath: `${path}/tokens/${issue.tokenIndex}`,
      blockId: block.id,
      ...(block.tokens[issue.tokenIndex] ? { entityId: block.tokens[issue.tokenIndex]!.id } : {}),
    }));
    block.annotations?.forEach((annotation, annotationIndex) => {
      addId(annotation.id, `${path}/annotations/${annotationIndex}/id`, block.id);
      validateTextRange(
        annotation.range,
        document,
        `${path}/annotations/${annotationIndex}/range`,
        diagnostics,
        block.id,
      );
      if (textRangeIncludesDirection(annotation.range, block)) diagnostics.push({
        code: "STAGE_DIRECTION_REFERENCE_INVALID",
        message: "Prompter annotations must target spoken tokens; direction text cannot carry a word-bound performance cue.",
        jsonPath: `${path}/annotations/${annotationIndex}/range`,
        blockId: block.id,
        entityId: annotation.id,
      });
    });
    block.performanceBeats?.forEach((beat, beatIndex) => {
      addId(beat.id, `${path}/performanceBeats/${beatIndex}/id`, block.id);
      validateTextRange(
        beat.range,
        document,
        `${path}/performanceBeats/${beatIndex}/range`,
        diagnostics,
        block.id,
      );
      if (textRangeIncludesDirection(beat.range, block)) diagnostics.push({
        code: "STAGE_DIRECTION_REFERENCE_INVALID",
        message: "Recording performance beats cannot include nonspoken direction tokens.",
        jsonPath: `${path}/performanceBeats/${beatIndex}/range`,
        blockId: block.id,
        entityId: beat.id,
      });
    });

    const sequence = block.primaryVisualSequence;
    if (block.state === "active" && !sequence) {
      diagnostics.push({
        code: "PRIMARY_SEQUENCE_MISSING",
        message: "An active narration row requires one primary visual sequence.",
        jsonPath: `${path}/primaryVisualSequence`,
        blockId: block.id,
      });
    }
    if (sequence) {
      addId(sequence.id, `${path}/primaryVisualSequence/id`, block.id);
      validateSequence(block, sequence.slots, path, diagnostics, addId);
      sequence.slots.forEach((slot, slotIndex) => {
        if (slot.kind === "content" && slot.payload.kind === "visual") {
          validatePresentation(slot.payload, slot.payload.researchClip,
            `${path}/primaryVisualSequence/slots/${slotIndex}/payload`, block.id);
        }
      });
    }
    validatePresenterChoices(block, path, diagnostics);
    (block.unattachedVisuals ?? []).forEach((item, itemIndex) => {
      addId(item.slotId, `${path}/unattachedVisuals/${itemIndex}/slotId`, block.id);
      addId(item.payload.payloadId, `${path}/unattachedVisuals/${itemIndex}/payload/payloadId`, block.id);
      validatePresentation(item.payload, item.payload.researchClip, `${path}/unattachedVisuals/${itemIndex}/payload`, block.id);
    });
    block.overlayEvents.forEach((event, eventIndex) => {
      const eventPath = `${path}/overlayEvents/${eventIndex}`;
      overlayIds.add(event.id);
      addId(event.id, `${eventPath}/id`, block.id);
      addId(event.payload.payloadId, `${eventPath}/payload/payloadId`, block.id);
      validateTimedAnchors(
        event.timing,
        document,
        block.id,
        `${eventPath}/timing`,
        diagnostics,
        event.id,
        overlayIds,
      );
      if (event.quoteBox) {
        validateQuoteBox(event.quoteBox, `${eventPath}/quoteBox`, block.id, event.id, diagnostics);
        const useId = event.quoteBox.researchQuoteUseId;
        if (useId) {
          const uses = block.tokens.filter((token) =>
            token.researchQuoteProvenance?.useId.toLowerCase() === useId.toLowerCase());
          if (uses.some((token) => {
            const provenance = token.researchQuoteProvenance!;
            return provenance.researchProjectId.toLowerCase() !== event.quoteBox!.researchProjectId?.toLowerCase() ||
              provenance.researchQuoteId.toLowerCase() !== event.quoteBox!.researchQuoteId.toLowerCase() ||
              provenance.researchSourceId.toLowerCase() !== event.quoteBox!.researchSourceId?.toLowerCase();
          })) diagnostics.push({
            code: "RESEARCH_QUOTE_PROVENANCE_INVALID",
            message: "The quote box and its spoken words must keep the same Research identity.",
            jsonPath: `${eventPath}/quoteBox/researchQuoteUseId`, blockId: block.id, entityId: event.id,
          });
        }
      }
      if (event.table) validateTable(event.table, event.timing, document, block, `${eventPath}/table`, event.id, diagnostics, parkedGap, originalFollowingSection);
      validateQuotePicture(event.payload, `${eventPath}/payload`, block.id, diagnostics);
      validatePresentation(event.payload, event.payload.researchClip, `${eventPath}/payload`, block.id);
    });
  }

  for (const [itemIndex, item] of document.activeDraft.supportingItems.entries()) {
    const path = `/activeDraft/supportingItems/${itemIndex}`;
    addId(item.id, `${path}/id`);
    validateSupportingItem(item, document, path, diagnostics, overlayIds);
  }

  // All saved surfaces share identity, but parked authoring problems do not block the Draft.
  // An attached clip owns its presentation; an exact single-slot mirror
  // shares those authored IDs, not a second editable placement. All other
  // ID occurrences (including mismatched mirrors) stay subject to the tree guard.
  const projectedPresentations = new Set<string>();
  const registerMirror = (row: DraftBlock, path: string): void => {
    if (row.type !== "narration" || !row.attachedFootage) return;
    const clip = row.attachedFootage.clip;
    const slots = row.primaryVisualSequence?.slots;
    const slot = slots?.length === 1 ? slots[0] : undefined;
    if (slot?.kind !== "content" || slot.payload.kind !== "visual" ||
        slot.relation.kind !== "base" || slot.boundaryBefore.kind !== "row_start" ||
        slot.playoutPolicy !== "match_structural_interval" || !clip.payload.youtubePresentation ||
        clip.additionalVisuals?.length || clip.clearedNarration) return;
    const payload = slot.payload;
    const range = clip.visualOnlyTiming.selectedSourceRange;
    if (payload.pictureKind === clip.payload.pictureKind &&
        payload.audioPolicy === (clip.payload.audioPolicy === "quiet" ? "quiet" : "mute") &&
        payload.framingPolicy === clip.payload.framingPolicy &&
        sameAuthoringJsonV2(payload.source, clip.payload.source) &&
        sameAuthoringJsonV2(payload.researchClip, clip.researchClip) &&
        sameAuthoringJsonV2(payload.frameBinding, clip.frameBinding) &&
        sameAuthoringJsonV2(payload.selectedSourceRange, range) &&
        sameAuthoringJsonV2(payload.sourceUsage, range ? { sourceInFrame: range.startFrame } : null) &&
        sameAuthoringJsonV2(payload.youtubePresentation, clip.payload.youtubePresentation)) {
      projectedPresentations.add(`${path}/primaryVisualSequence/slots/0/payload/youtubePresentation`);
    }
  };
  document.activeDraft.blocks.forEach((row, index) => registerMirror(row, `/activeDraft/blocks/${index}`));
  document.stash?.forEach((bundle, bundleIndex) => bundle.rows.forEach((row, rowIndex) =>
    registerMirror(row, `/stash/${bundleIndex}/rows/${rowIndex}`)));
  const registerTree = (value: unknown, path: string): void => {
    if (!value || typeof value !== "object" || projectedPresentations.has(path)) return;
    for (const [key, child] of Object.entries(value)) {
      // A take can be shortlisted in two rows, and two people splitting one row
      // at once make the same half twice. Neither may make the script unusable.
      if ((PRESENTER_CHOICE_FIELDS as readonly string[]).includes(key)) continue;
      const childPath = `${path}/${key}`;
      if ((key === "id" || key === "payloadId") && typeof child === "string") {
        if (ids.get(child) !== childPath) addId(child, childPath);
      } else registerTree(child, childPath);
    }
  };
  registerTree(document.activeDraft, "/activeDraft");
  const allRows = new Set(document.activeDraft.blocks.filter((row) => row.type !== "section").map((row) => row.id));
  const surfaces = [document.activeDraft.blocks];
  for (const [bundleIndex, bundle] of (document.stash ?? []).entries()) {
    const path = `/stash/${bundleIndex}`;
    registerTree(bundle, path);
    const cue = bundle.originalVisualCue;
    if (cue) {
      const row = bundle.rows[0];
      let previousEnd = 0;
      const invalidCutaway = (cue.cameraCutaways ?? []).some(range => {
        const start = cue.tokenIds.indexOf(range.startTokenId);
        const end = cue.tokenIds.indexOf(range.endTokenId);
        const invalid = start <= previousEnd || end < start || end >= cue.tokenIds.length - 1;
        previousEnd = end;
        return invalid;
      });
      if (invalidCutaway || bundle.rows.length !== 1 ||
          !(row?.type === "visual_only" && !row.additionalVisuals?.length && !row.clearedNarration || stashedResearchStillV2(row)) ||
          bundle.supportingItems.length ||
          bundle.originalGap || bundle.originalFollowingSection ||
          cue.tokenIds[0] !== cue.startTokenId || cue.tokenIds.at(-1) !== cue.endTokenId ||
          new Set(cue.tokenIds.map(id => id.toLowerCase())).size !== cue.tokenIds.length) {
        diagnostics.push({
          code: "STASH_VISUAL_CUE_INVALID",
          message: "An original visual cue must name one saved visual and its ordered original words.",
          jsonPath: `${path}/originalVisualCue`,
        });
      }
    }
    bundle.rows.forEach((row) => allRows.add(row.id));
    surfaces.push(bundle.rows);
    // Empty ordinary narration is a Draft-only authoring state (#580).
    // Parked Stash notes retain their historical contract: empty note text
    // requires explicit plainDirection intent, not an ordinary wordless row.
    bundle.rows.forEach((row, rowIndex) => {
      if (row.type === "narration" && row.plainDirection !== true && row.text === "") diagnostics.push({
        code: "PLAIN_DIRECTION_INTENT_INVALID",
        message: "An empty Stash note requires explicit plain-direction intent.",
        jsonPath: `${path}/rows/${rowIndex}/text`,
        blockId: row.id,
      });
    });
    const parked = validateDocumentV2({ ...document, stash: undefined, stashSections: undefined, stashOutline: undefined, stashGroups: undefined, stashResearchItems: undefined, rowTransitions: undefined, rowAudioSpans: undefined, rowReferences: undefined, activeDraft: { blocks: bundle.rows, supportingItems: bundle.supportingItems } }, bundle.originalGap, bundle.originalFollowingSection);
    diagnostics.push(...parked.diagnostics.filter((item) => !["ENTITY_ID_DUPLICATE", "BLOCK_ID_DUPLICATE", "MUSIC_MATCH_INVALID"].includes(item.code)).map((item) => ({
      ...item,
      // Parked authoring may be unfinished, but corrupt row intent and wall
      // exclusivity are never safe to import or later place in the Draft.
      ...(["PLAIN_DIRECTION_INTENT_INVALID", "CLEARED_NARRATION_INVALID", "WALL_OF_TEXT_NOT_EXCLUSIVE", "YOUTUBE_PRESENTATION_INVALID", ...TABLE_FATAL_CODES].includes(item.code) ? {} : { severity: "warning" as const }),
      jsonPath: item.jsonPath.replace("/activeDraft/blocks", `${path}/rows`).replace("/activeDraft/supportingItems", `${path}/supportingItems`),
    })));
  }
  const stashedRowIds = new Set((document.stash ?? []).flatMap((bundle) => bundle.rows.map((row) => row.id)));
  const stashedRowsById = new Map((document.stash ?? []).flatMap((bundle) => bundle.rows.map((row) => [row.id, row] as const)));
  // The outline describes hierarchy, not footage ownership. An attached clip is
  // stored once inside the note; it must never also be a saved or active row.
  const clipLocations = new Map<string, string>();
  const registerClip = (clip: VisualOnlyBlockV2, path: string): void => {
    const prior = clipLocations.get(clip.id);
    if (prior !== undefined) diagnostics.push({
      code: "FOOTAGE_OWNER_DUPLICATE",
      message: `The same footage row is owned at ${prior} and ${path}.`,
      jsonPath: path, entityId: clip.id,
    });
    else clipLocations.set(clip.id, path);
  };
  const reportClip = (message: string, path: string, entityId: string): void => {
    diagnostics.push({ code: "RESEARCH_CLIP_INVALID", message, jsonPath: path, entityId });
  };
  const validateBoundedResearch = (
    snapshot: ResearchClipRecordV2 | undefined,
    binding: ResearchFrameBindingV2 | undefined,
    selected: { startFrame: number; durationFrames: number } | undefined,
    pictureKind: string,
    mediaReferenceId: string | undefined,
    path: string,
    entityId: string,
  ): void => {
    if (selected && pictureKind !== "clip") {
      reportClip("Only a clip can carry a selected source-frame range.", path, entityId);
    }
    if (isPlainResearchClipV2(snapshot)) return; // validatePresentation checked every placement.
    if (!snapshot && !binding) return; // Legacy rows have no Research binding.
    if (!snapshot) {
      reportClip("A frame binding requires the frozen Research candidate snapshot.", path, entityId);
      return;
    }
    const s = snapshot.loggedSelection;
    if (!(s.exportStartMs <= s.transcriptStartMs && s.transcriptStartMs < s.transcriptEndMs &&
      s.transcriptEndMs <= s.exportEndMs)) {
      reportClip("Research transcript selection must be inside its logged export interval.", path, entityId);
    }
    if (pictureKind === "unresolved_visual") {
      if (binding || selected) reportClip("Unresolved Research footage cannot claim media frames.", path, entityId);
      return;
    }
    if (pictureKind !== "clip") {
      reportClip("Research footage must be a clip or unresolved visual.", path, entityId);
      return;
    }
    if (!binding) {
      reportClip("Research footage cannot claim a media reference without a frame binding.", path, entityId);
      return;
    }
    if (binding.clipId !== snapshot.clipId || binding.clipVersion !== snapshot.clipVersion ||
      binding.mediaReferenceId !== mediaReferenceId || binding.loggedStartFrame >= binding.loggedEndFrame) {
      reportClip("Frame binding must match the exact logged Research revision and media reference.", path, entityId);
    }
    if (!selected || selected.startFrame < binding.loggedStartFrame ||
      selected.startFrame >= binding.loggedEndFrame ||
      selected.startFrame + selected.durationFrames > binding.loggedEndFrame ||
      !Number.isSafeInteger(selected.startFrame + selected.durationFrames)) {
      reportClip("Selected use range must be inside the evidenced logged frame interval.", path, entityId);
    }
  };
  const inspectClip = (row: VisualOnlyBlockV2, path: string): void => {
    registerClip(row, path);
    validatePresentation(row.payload, row.researchClip, `${path}/payload`, row.id,
      { ...row.visualOnlyTiming, ...(row.frameBinding ? { frameBinding: row.frameBinding } : {}) });
    const sourceId = row.payload.source.kind === "media_reference" ? row.payload.source.mediaReferenceId : undefined;
    validateBoundedResearch(row.researchClip, row.frameBinding,
      row.visualOnlyTiming.selectedSourceRange, row.payload.pictureKind, sourceId, path, row.id);
    validateAudioMatch(row.visualOnlyTiming, row.payload.pictureKind, path, row.id, row.payload.payloadId);
    if (row.additionalVisuals?.length) {
      const payloadIds = new Set([row.payload.payloadId]);
      row.additionalVisuals.forEach((visual, index) => {
        const visualPath = `${path}/additionalVisuals/${index}`;
        if (payloadIds.has(visual.payload.payloadId)) diagnostics.push({
          code: "ENTITY_ID_DUPLICATE", message: "Each visual in this row needs a distinct payload ID.",
          jsonPath: `${visualPath}/payload/payloadId`, entityId: visual.payload.payloadId,
        });
        payloadIds.add(visual.payload.payloadId);
        const mediaReferenceId = visual.payload.source.kind === "media_reference" ? visual.payload.source.mediaReferenceId : undefined;
        validateBoundedResearch(visual.researchClip, visual.frameBinding,
          visual.visualOnlyTiming.selectedSourceRange, visual.payload.pictureKind, mediaReferenceId,
          visualPath, row.id);
        validateAudioMatch(visual.visualOnlyTiming, visual.payload.pictureKind, visualPath, row.id, visual.payload.payloadId);
        validatePresentation(visual.payload, visual.researchClip, `${visualPath}/payload`, row.id,
          { ...visual.visualOnlyTiming, ...(visual.frameBinding ? { frameBinding: visual.frameBinding } : {}) });
      });
    }
    if (row.stashOrigin?.originalAttachedNoteRowId && row.stashOrigin.kind !== "clip") {
      reportClip("Historical attached-note return provenance requires a clip origin.", path, row.id);
    }
  };
  const inspectNote = (row: NarrationBlockV2, path: string, stashed: boolean): void => {
    const attachment = row.attachedFootage;
    if (!attachment) return;
    const clip = attachment.clip;
    if (clip.payload.pictureKind !== "clip" && clip.payload.pictureKind !== "unresolved_visual") {
      reportClip("Only a footage clip can occupy an explicit note attachment.", `${path}/attachedFootage`, clip.id);
    }
    if (stashed && (!document.stashOutline ||
      !document.stashOutline.some((entry) => entry.rowId === row.id &&
        (entry.kind === "note" || entry.kind === "row")))) {
      reportClip("Attached footage requires its owning row in the canonical Stash outline.", `${path}/attachedFootage`, clip.id);
    }
    inspectClip(clip, `${path}/attachedFootage/clip`);
    // Parked-row semantic validation re-runs each bundle as a synthetic
    // activeDraft; only a converted note with its Stash origin has a mirror.
    if (!stashed && row.stashOrigin?.kind === "note" && row.stashOrigin.returnEligible) {
      const slots = row.primaryVisualSequence?.slots;
      const slot = slots?.length === 1 ? slots[0] : undefined;
      const payload = slot?.kind === "content" && slot.payload.kind === "visual" ? slot.payload : undefined;
      const selected = clip.visualOnlyTiming.selectedSourceRange;
      if (!payload || !sameAuthoringJsonV2(payload.source, clip.payload.source) ||
        payload.framingPolicy !== clip.payload.framingPolicy ||
        payload.audioPolicy !== (clip.payload.audioPolicy === "quiet" ? "quiet" : "mute") ||
        payload.pictureKind !== clip.payload.pictureKind ||
        !sameAuthoringJsonV2(payload.researchClip, clip.researchClip) ||
        !sameAuthoringJsonV2(payload.frameBinding, clip.frameBinding) ||
        !sameAuthoringJsonV2(payload.youtubePresentation, clip.payload.youtubePresentation) ||
        !sameAuthoringJsonV2(payload.selectedSourceRange, selected) ||
        !sameAuthoringJsonV2(payload.sourceUsage, selected ? { sourceInFrame: selected.startFrame } : null)) {
        reportClip("Active attached footage must have an exact mirror of its owning clip; no alternate media or stale range may be substituted.", `${path}/primaryVisualSequence`, clip.id);
      }
    }
  };
  document.activeDraft.blocks.forEach((row, index) => {
    const path = `/activeDraft/blocks/${index}`;
    if (row.type === "visual_only") inspectClip(row, path);
    if (row.type === "narration") inspectNote(row, path, false);
  });
  (document.stash ?? []).forEach((bundle, bundleIndex) => bundle.rows.forEach((row, rowIndex) => {
    const path = `/stash/${bundleIndex}/rows/${rowIndex}`;
    if (row.type === "visual_only") inspectClip(row, path);
    if (row.type === "narration") inspectNote(row, path, true);
  }));
  document.activeDraft.blocks.forEach((row, index) => {
    if (row.type !== "narration") return;
    row.primaryVisualSequence?.slots.forEach((slot, slotIndex) => {
      if (slot.kind !== "content" || slot.payload.kind !== "visual") return;
      const payload = slot.payload;
      validateQuotePicture(payload,
        `/activeDraft/blocks/${index}/primaryVisualSequence/slots/${slotIndex}/payload`, row.id, diagnostics);
      const sourceId = payload.source.kind === "media_reference" ? payload.source.mediaReferenceId : undefined;
      validateBoundedResearch(payload.researchClip, payload.frameBinding,
        payload.selectedSourceRange, payload.pictureKind, sourceId,
        `/activeDraft/blocks/${index}/primaryVisualSequence/slots/${slotIndex}/payload`, row.id);
    });
  });
  const sectionedRowIds = new Set<string>();
  for (const [sectionIndex, section] of (document.stashSections ?? []).entries()) {
    const path = `/stashSections/${sectionIndex}`;
    addId(section.id, `${path}/id`);
    for (const [rowIndex, rowId] of section.rowIds.entries()) {
      if (!stashedRowIds.has(rowId) || sectionedRowIds.has(rowId)) {
        diagnostics.push({
          code: "ROW_REFERENCE_INVALID",
          message: "A Stash section names a missing saved row or assigns a row to multiple sections.",
          jsonPath: `${path}/rowIds/${rowIndex}`,
          entityId: rowId,
        });
      } else sectionedRowIds.add(rowId);
    }
  }
  if (document.stashOutline !== undefined) {
    const outlineById = new Map<string, StashOutlineEntryV2>();
    for (const [index, entry] of document.stashOutline.entries()) {
      const path = `/stashOutline/${index}`;
      const row = stashedRowsById.get(entry.rowId);
      if (!row || outlineById.has(entry.rowId)) {
        diagnostics.push({ code: "ROW_REFERENCE_INVALID", message: "A Stash outline entry must name a distinct saved row.", jsonPath: `${path}/rowId`, entityId: entry.rowId });
      } else outlineById.set(entry.rowId, entry);
      if (entry.sectionId !== null && !(document.stashSections ?? []).some((section) => section.id === entry.sectionId)) {
        diagnostics.push({ code: "ROW_REFERENCE_INVALID", message: "A Stash outline entry names a missing section.", jsonPath: `${path}/sectionId`, entityId: entry.sectionId });
      }
      const compactClip = row?.type === "visual_only" &&
        (row.payload.pictureKind === "clip" ||
          row.payload.pictureKind === "unresolved_visual" && row.researchClip !== undefined &&
          row.payload.source.kind === "unresolved_visual" && row.frameBinding === undefined);
      if (entry.kind === "note" && row?.type !== "narration" || entry.kind === "clip" && !compactClip) {
        diagnostics.push({ code: "ROW_REFERENCE_INVALID", message: "A compact Stash note or clip must use its matching saved-row payload.", jsonPath: `${path}/kind`, entityId: entry.rowId });
      }
      if (entry.parentRowId !== null && (entry.parentRowId === entry.rowId || !stashedRowIds.has(entry.parentRowId))) {
        diagnostics.push({ code: "ROW_REFERENCE_INVALID", message: "A nested Stash item must name a different saved parent row.", jsonPath: `${path}/parentRowId`, entityId: entry.parentRowId });
      }
    }
    for (const [index, section] of (document.stashSections ?? []).entries()) {
      if (section.rowIds.length > 0) diagnostics.push({ code: "ROW_REFERENCE_INVALID", message: "Canonical Stash outline documents keep section rowIds empty.", jsonPath: `/stashSections/${index}/rowIds` });
    }
    for (const rowId of stashedRowIds) {
      if (!outlineById.has(rowId)) diagnostics.push({ code: "ROW_REFERENCE_INVALID", message: "Every saved Stash row must appear exactly once in the canonical outline.", jsonPath: "/stashOutline", entityId: rowId });
    }
    for (const [index, entry] of document.stashOutline.entries()) {
      if (entry.parentRowId === null) continue;
      const parent = outlineById.get(entry.parentRowId);
      if (!parent || parent.kind !== "note" || parent.sectionId !== entry.sectionId) {
        diagnostics.push({ code: "ROW_REFERENCE_INVALID", message: "Nested Stash items require a note parent in the same section.", jsonPath: `/stashOutline/${index}/parentRowId`, entityId: entry.parentRowId });
      }
    }
    const expectedPreorder: string[] = [];
    const appendChildren = (parentRowId: string | null, ancestors: Set<string>): void => {
      for (const entry of document.stashOutline!) {
        if (entry.parentRowId !== parentRowId) continue;
        if (ancestors.has(entry.rowId)) continue;
        expectedPreorder.push(entry.rowId);
        appendChildren(entry.rowId, new Set([...ancestors, entry.rowId]));
      }
    };
    appendChildren(null, new Set());
    if (expectedPreorder.length !== document.stashOutline.length || expectedPreorder.some((rowId, index) => rowId !== document.stashOutline![index]!.rowId)) {
      diagnostics.push({ code: "ROW_REFERENCE_INVALID", message: "The Stash outline must be a deterministic depth-first preorder without cycles.", jsonPath: "/stashOutline" });
    }
  }
  const groupMembers = new Set<string>();
  for (const [index, group] of (document.stashGroups ?? []).entries()) {
    const path = `/stashGroups/${index}`;
    addId(group.id, `${path}/id`);
    const problem = stashGroupLocationProblemV2(document, group);
    if (problem) diagnostics.push({
      code: "STASH_GROUP_INVALID", message: problem, jsonPath: `${path}/rowIds`, entityId: group.id,
    });
    for (const [memberIndex, rowId] of group.rowIds.entries()) {
      if (groupMembers.has(rowId)) diagnostics.push({
        code: "STASH_GROUP_INVALID", message: "A saved row cannot belong to multiple Stash groups.",
        jsonPath: `${path}/rowIds/${memberIndex}`, entityId: rowId,
      });
      groupMembers.add(rowId);
    }
  }
  const referenceProblem = (id: string, path: string): void => {
    diagnostics.push({ code: "ROW_REFERENCE_INVALID", message: "A saved row relationship names a missing row or invalid active pair.", jsonPath: path, entityId: id });
  };
  const wallRowIds = new Set(surfaces.flatMap(rows => rows.flatMap(row =>
    row.type === "visual_only" && row.payload.pictureKind === "wall_of_text" ? [row.id] : [])));
  for (const [index, pair] of (document.rowTransitions ?? []).entries()) {
    addId(pair.id, `/rowTransitions/${index}/id`);
    if (wallRowIds.has(pair.toRowId) || (pair.fromRowId !== undefined && wallRowIds.has(pair.fromRowId))) {
      diagnostics.push({
        code: "WALL_OF_TEXT_NOT_EXCLUSIVE",
        message: "A Wall of Text cannot have a transition at either edge.",
        jsonPath: `/rowTransitions/${index}`, entityId: pair.id,
      });
    }
    const possibleSurfaces = pair.fromRowId === undefined ? [document.activeDraft.blocks] : surfaces;
    if (!allRows.has(pair.toRowId) || pair.fromRowId !== undefined && !allRows.has(pair.fromRowId) ||
        pair.state === "active" && !possibleSurfaces.some((rows) => rowTransitionDividerV2(rows, pair.fromRowId, pair.toRowId))) {
      referenceProblem(pair.id, `/rowTransitions/${index}`);
    }
  }
  const introOutroKinds = new Set<string>();
  for (const [index, item] of (document.introOutro ?? []).entries()) {
    addId(item.id, `/introOutro/${index}/id`);
    if (introOutroKinds.has(item.kind)) diagnostics.push({ code: "INTRO_OUTRO_DUPLICATE", message: "A script has one Intro and one Outro.",
      jsonPath: `/introOutro/${index}`, entityId: item.id });
    introOutroKinds.add(item.kind);
  }
  for (const [index, span] of (document.rowAudioSpans ?? []).entries()) {
    addId(span.id, `/rowAudioSpans/${index}/id`);
    const clipAudio = span.source.researchClipAudio;
    if (clipAudio && (span.source.researchSelection || span.role !== "dialogue" ||
        clipAudio.endSample - clipAudio.firstSample !==
          (clipAudio.snapshot.loggedSelection.exportEndMs - clipAudio.snapshot.loggedSelection.exportStartMs) * 48 ||
        clipAudio.endSample <= clipAudio.firstSample)) {
      diagnostics.push({ code: "RESEARCH_CLIP_INVALID", message: "Logged clip audio requires a verified Dialogue source window.",
        jsonPath: `/rowAudioSpans/${index}/source/researchClipAudio`, entityId: span.id });
    }
    if (!allRows.has(span.startRowId) || !allRows.has(span.endRowId)) referenceProblem(span.id, `/rowAudioSpans/${index}`);
    for (const endpoint of ["timelineIn", "timelineOut"] as const) {
      const point = span.timing?.[endpoint];
      if (!point || point.kind === "frame") continue;
      const blockId = point.kind === "word" ? point.anchor.blockId : point.blockId;
      if (isMusicCuePointCurrentV2(point, blocksById.get(blockId))) continue;
      const label = point.kind === "word" ? `word “${point.anchor.quotedWord}”` : "row edge";
      diagnostics.push({
        code: "MUSIC_CUE_ANCHOR_REVIEW",
        severity: "warning",
        message: span.role === "ambience" ? `The Ambience cue's ${endpoint === "timelineIn" ? "start" : "end"} ${label} is no longer current. Select a current measured spoken word.` : `The music cue's ${endpoint === "timelineIn" ? "start" : "end"} ${label} is no longer current. Select an exact spoken word or a row edge.`,
        jsonPath: `/rowAudioSpans/${index}/timing/${endpoint}`,
        blockId,
        entityId: span.id,
      });
    }
  }
  for (const [index, reference] of (document.rowReferences ?? []).entries()) {
    addId(reference.id, `/rowReferences/${index}/id`);
    if (!allRows.has(reference.rowId)) referenceProblem(reference.id, `/rowReferences/${index}`);
  }

  const occurrenceIds = new Set([...ids.keys(), document.id, document.projectId].map((id) => id.toLowerCase()));
  for (const [index, item] of (document.stashResearchItems ?? []).entries()) {
    const path = `/stashResearchItems/${index}`;
    const id = item.id.toLowerCase();
    if (occurrenceIds.has(id)) diagnostics.push({
      code: "ENTITY_ID_DUPLICATE", message: "A saved Research occurrence needs its own distinct identity.", jsonPath: `${path}/id`, entityId: item.id,
    });
    occurrenceIds.add(id);
    const error = researchStashLocationProblemV2(document, item) ?? researchStashSnapshotProblemV2(item);
    if (error) diagnostics.push({ code: "RESEARCH_STASH_INVALID", message: error, jsonPath: path, entityId: item.id });
  }

  return {
    valid: diagnostics.every((diagnostic) => diagnostic.severity === "warning"),
    diagnostics,
  };
}

export function isMusicCuePointCurrentV2(point: NonNullable<MusicCueTimingV2["timelineIn"]>, row: DraftBlock | undefined): boolean {
  if (point.kind === "frame") return true;
  if (point.kind === "row_edge") return row?.type === "visual_only" || row?.type === "narration" && row.state === "active";
  return row?.type === "narration" && row.state === "active" && row.plainDirection !== true && isWordAnchorCurrentV2(point.anchor, row);
}

export function isWordAnchorCurrentV2(
  anchor: WordBoundaryAnchorV2,
  row: NarrationBlockV2,
): boolean {
  if (anchor.blockId !== row.id) return false;
  const matches = row.tokens.filter((token) => token.id === anchor.tokenId);
  if (matches.length !== 1 || matches[0]!.spoken === false) return false;
  const token = matches[0]!;
  return token.value === anchor.quotedWord &&
    Number.isSafeInteger(token.startOffset) &&
    Number.isSafeInteger(token.endOffset) &&
    token.startOffset >= 0 &&
    token.endOffset > token.startOffset &&
    token.endOffset <= row.text.length &&
    row.text.slice(token.startOffset, token.endOffset) === token.value;
}

export function wordIndexV2(
  anchor: WordBoundaryAnchorV2,
  row: NarrationBlockV2,
): number | null {
  if (!isWordAnchorCurrentV2(anchor, row)) return null;
  return spokenTokensV2(row).findIndex((token) => token.id === anchor.tokenId);
}

/** Ordering distinguishes two edges on the same frozen token. */
export function wordBoundaryOrderV2(anchor: WordBoundaryAnchorV2, row: NarrationBlockV2): number | null {
  const index = wordIndexV2(anchor, row);
  return index === null ? null : index + (anchor.affinity === "after" ? 0.5 : 0);
}

export function wordCoverageOffsetV2(anchor: WordBoundaryAnchorV2, row: NarrationBlockV2): number | null {
  const index = wordIndexV2(anchor, row);
  return index === null ? null : index + (anchor.affinity === "after" ? 1 : 0);
}

export function boundaryForWordAnchorV2(anchor: WordBoundaryAnchorV2): ContentSlot["boundaryBefore"] {
  return anchor.affinity === "after" ? { kind: "audible_word_end", anchor } : { kind: "spoken_word", anchor };
}

export function pointWordIndexV2(
  anchor: PointAnchor,
  row: NarrationBlockV2,
): number | null {
  return (anchor.kind === "word" || anchor.kind === "audible_word_end") ? wordIndexV2(anchor.anchor, row) : null;
}

export function wordAnchorForTokenV2(
  row: NarrationBlockV2,
  tokenId: string,
  anchorVersion: number,
  affinity: "before" | "after" = "before",
): WordBoundaryAnchorV2 | null {
  const token = spokenTokensV2(row).find((candidate) => candidate.id === tokenId);
  return token
    ? {
        blockId: row.id,
        tokenId,
        affinity,
        quotedWord: token.value,
        anchorVersion,
      }
    : null;
}

function schemaDiagnostic(error: ErrorObject): AuthoringDiagnosticV2 {
  return {
    code: "SCHEMA_INVALID",
    message: `${error.instancePath || "/"} ${error.message ?? "does not match the v2 schema"}.`,
    jsonPath: error.instancePath || "/",
  };
}

/**
 * Only what a merge can never cause. A choice whose words are gone is not
 * reported: those words changed since, and the script stays usable.
 */
function validatePresenterChoices(row: NarrationBlockV2, path: string, diagnostics: AuthoringDiagnosticV2[]): void {
  const readings = [...row.presenterReadings ?? [], ...(row.presenterRemoved ?? []).flatMap((entry) => entry.readings)];
  for (const { id, words } of readings) {
    if (words.to - words.from + 1 !== words.wordMarks.length / 4) diagnostics.push({
      code: "PRESENTER_CHOICES_INVALID", message: "A take choice must mark every word of the reading it uses.",
      jsonPath: `${path}/presenterReadings`, blockId: row.id, entityId: id,
    });
  }
  for (const entry of row.presenterRemoved ?? []) {
    const evidence = entry.recordedEvidence;
    if (evidence && (evidence.tokenIds.map(presenterWordMarkV2).join("") !== entry.wordMarks ||
        evidence.readings.some(({ from, to }) => from > to))) diagnostics.push({
      code: "PRESENTER_CHOICES_INVALID", message: "Removed recording evidence must match the original word marks and reading ranges.",
      jsonPath: `${path}/presenterRemoved`, blockId: row.id, entityId: entry.id,
    });
  }
  for (const field of PRESENTER_CHOICE_FIELDS) {
    const seen = new Set<string>();
    row[field]?.forEach(({ id }, index) => {
      if (seen.has(id)) diagnostics.push({
        code: "PRESENTER_CHOICES_INVALID", message: "Two take choices in one row share an ID.",
        jsonPath: `${path}/${field}/${index}/id`, blockId: row.id, entityId: id,
      });
      seen.add(id);
    });
  }
}

function hasUnpairedSurrogate(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff || Number.isNaN(next)) return true;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function validateTokens(
  row: NarrationBlockV2,
  path: string,
  diagnostics: AuthoringDiagnosticV2[],
  addId: (id: string, path: string, owner?: string) => void,
): void {
  let previousEnd = 0;
  // Preserve legacy ordinary-narration validation semantics: the compiler and
  // omission adapters issue their own more specific Unicode diagnostics.
  // The new text splice independently refuses unpaired input and insertion.
  if (row.plainDirection === true && hasUnpairedSurrogate(row.text)) {
    diagnostics.push({
      code: "PLAIN_DIRECTION_INTENT_INVALID",
      message: "Plain direction text must contain complete UTF-16 surrogate pairs.",
      jsonPath: `${path}/text`,
      blockId: row.id,
    });
  }
  if (row.text === "" && row.plainDirection !== true) {
    const slots = row.primaryVisualSequence?.slots;
    const picture = slots?.[0];
    if (row.tokens.length !== 0 || (row.unattachedVisuals?.length ?? 0) !== 0 ||
        slots?.length !== 1 || picture?.kind !== "content" ||
        picture.relation.kind !== "base" || picture.boundaryBefore.kind !== "row_start" ||
        picture.playoutPolicy !== "match_structural_interval") {
      diagnostics.push({
        code: "EMPTY_NARRATION_VISUAL_INVALID",
        message: "An empty narration row keeps exactly one base picture, with no word anchors or waiting pictures.",
        jsonPath: `${path}/primaryVisualSequence`,
        blockId: row.id,
      });
    }
  }
  const isSplitSurrogate = (offset: number): boolean => {
    const before = row.text.charCodeAt(offset - 1);
    const after = row.text.charCodeAt(offset);
    return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
  };
  const quoteUses = new Map<string, NonNullable<NarrationBlockV2["tokens"][number]["researchQuoteProvenance"]>>();
  row.tokens.forEach((token, index) => {
    const tokenPath = `${path}/tokens/${index}`;
    addId(token.id, `${tokenPath}/id`, row.id);
    if (token.researchQuoteProvenance) {
      if (token.spoken === false) diagnostics.push({
        code: "RESEARCH_QUOTE_PROVENANCE_INVALID",
        message: "Only spoken narration tokens can retain Research quote attribution.",
        jsonPath: `${tokenPath}/researchQuoteProvenance`, blockId: row.id, entityId: token.id,
      });
      const useId = token.researchQuoteProvenance.useId.toLowerCase();
      const prior = quoteUses.get(useId);
      if (prior && (prior.researchProjectId.toLowerCase() !== token.researchQuoteProvenance.researchProjectId.toLowerCase() ||
          prior.researchQuoteId.toLowerCase() !== token.researchQuoteProvenance.researchQuoteId.toLowerCase() ||
          prior.researchSourceId.toLowerCase() !== token.researchQuoteProvenance.researchSourceId.toLowerCase())) diagnostics.push({
        code: "RESEARCH_QUOTE_PROVENANCE_INVALID",
        message: "A Research quote use must keep one project, quote and source identity across its spoken words.",
        jsonPath: `${tokenPath}/researchQuoteProvenance`, blockId: row.id, entityId: token.id,
      });
      else quoteUses.set(useId, token.researchQuoteProvenance);
    }
    if (
      token.startOffset < previousEnd ||
      token.endOffset <= token.startOffset ||
      token.endOffset > row.text.length ||
      row.text.slice(token.startOffset, token.endOffset) !== token.value ||
      (row.plainDirection === true && (isSplitSurrogate(token.startOffset) || isSplitSurrogate(token.endOffset)))
    ) {
      diagnostics.push({
        code: row.plainDirection === true ? "PLAIN_DIRECTION_INTENT_INVALID" : "TOKEN_TEXT_MISMATCH",
        message: "Token offsets must be ordered and quote the exact UTF-16 text slice.",
        jsonPath: tokenPath,
        blockId: row.id,
        entityId: token.id,
      });
    }
    previousEnd = Math.max(previousEnd, token.endOffset);
  });
}

function validateSequence(
  row: NarrationBlockV2,
  slots: (ContentSlot | ReturnSlot)[],
  path: string,
  diagnostics: AuthoringDiagnosticV2[],
  addId: (id: string, path: string, owner?: string) => void,
): void {
  const sequencePath = `${path}/primaryVisualSequence`;
  if (slots.length === 0) {
    diagnostics.push({
      code: "PRIMARY_SEQUENCE_EMPTY",
      message: "A primary visual sequence must contain a base content slot.",
      jsonPath: `${sequencePath}/slots`,
      blockId: row.id,
    });
    return;
  }

  const slotById = new Map<string, ContentSlot>();
  const childrenByParent = new Map<string, ContentSlot[]>();
  const roots: ContentSlot[] = [];
  const indexedBoundaries: { index: number; path: string; id: string }[] = [];
  const appendBoundary = (
    anchor: WordBoundaryAnchorV2,
    ownerPath: string,
    ownerId: string,
  ): number | null => {
    const index = wordBoundaryOrderV2(anchor, row);
    if (index === null) {
      diagnostics.push({
        code: "STALE_WORD_ANCHOR",
        message: "The anchor must name this row, a current stable token ID, and its exact spoken text.",
        jsonPath: ownerPath,
        blockId: row.id,
        entityId: ownerId,
      });
      return null;
    }
    indexedBoundaries.push({ index, path: ownerPath, id: ownerId });
    return index;
  };

  let cursor = 0;
  while (cursor < slots.length) {
    const slot = slots[cursor]!;
    const slotPath = `${sequencePath}/slots/${cursor}`;
    if (slot.kind === "return") {
      addId(slot.id, `${slotPath}/id`, row.id);
      diagnostics.push({
        code: "RETURN_WITHOUT_CUTAWAY",
        message: "A return must immediately follow a cutaway group.",
        jsonPath: slotPath,
        blockId: row.id,
        entityId: slot.id,
      });
      cursor += 1;
      continue;
    }

    addId(slot.id, `${slotPath}/id`, row.id);
    slotById.set(slot.id, slot);
    if (slot.payload.kind !== "on_camera") {
      addId(slot.payload.payloadId, `${slotPath}/payload/payloadId`, row.id);
    }
    if (slot.relation.kind === "cutaway") {
      diagnostics.push({
        code: "CUTAWAY_PARENT_ORDER_INVALID",
        message: "A cutaway must follow its root inside that root's one-level group.",
        jsonPath: `${slotPath}/relation`,
        blockId: row.id,
        entityId: slot.id,
      });
      if (!childrenByParent.has(slot.relation.parentSlotId)) {
        childrenByParent.set(slot.relation.parentSlotId, []);
      }
      childrenByParent.get(slot.relation.parentSlotId)!.push(slot);
      if (slot.boundaryBefore.kind === "spoken_word" || slot.boundaryBefore.kind === "audible_word_end") {
        appendBoundary(slot.boundaryBefore.anchor, `${slotPath}/boundaryBefore/anchor`, slot.id);
      }
      cursor += 1;
      continue;
    }

    const expectedRelation = cursor === 0 ? "base" : "sequential";
    if (slot.relation.kind !== expectedRelation) {
      diagnostics.push({
        code: "ROOT_RELATION_INVALID",
        message: `Root slot ${cursor} must have relation ${expectedRelation}.`,
        jsonPath: `${slotPath}/relation`,
        blockId: row.id,
        entityId: slot.id,
      });
    }
    if (cursor === 0 && slot.boundaryBefore.kind !== "row_start") {
      diagnostics.push({
        code: "BASE_BOUNDARY_INVALID",
        message: "The base slot begins at row_start.",
        jsonPath: `${slotPath}/boundaryBefore`,
        blockId: row.id,
        entityId: slot.id,
      });
    } else if (cursor === 0) {
      indexedBoundaries.push({ index: 0, path: `${slotPath}/boundaryBefore`, id: slot.id });
    } else if (cursor > 0) {
      if (slot.boundaryBefore.kind === "row_start") {
        diagnostics.push({
          code: "ROOT_BOUNDARY_INVALID",
          message: "Only the base slot may begin at row_start.",
          jsonPath: `${slotPath}/boundaryBefore`,
          blockId: row.id,
          entityId: slot.id,
        });
      } else if (slot.boundaryBefore.kind === "spoken_word" || slot.boundaryBefore.kind === "audible_word_end") {
        appendBoundary(slot.boundaryBefore.anchor, `${slotPath}/boundaryBefore/anchor`, slot.id);
      }
    }
    roots.push(slot);
    cursor += 1;

    const childSlots: ContentSlot[] = [];
    while (cursor < slots.length) {
      const child = slots[cursor]!;
      if (child.kind !== "content" || child.relation.kind !== "cutaway") break;
      const childPath = `${sequencePath}/slots/${cursor}`;
      addId(child.id, `${childPath}/id`, row.id);
      if (child.payload.kind !== "on_camera") {
        addId(child.payload.payloadId, `${childPath}/payload/payloadId`, row.id);
      }
      slotById.set(child.id, child);
      childSlots.push(child);
      childrenByParent.set(slot.id, childSlots);
      if (child.relation.parentSlotId !== slot.id) {
        diagnostics.push({
          code: "CUTAWAY_PARENT_MISMATCH",
          message: "Every child in a cutaway group must name the immediately active root.",
          jsonPath: `${childPath}/relation/parentSlotId`,
          blockId: row.id,
          entityId: child.id,
        });
      }
      if (child.playoutPolicy !== "match_structural_interval") {
        diagnostics.push({
          code: "CUTAWAY_COMPLETE_CLIP_FORBIDDEN",
          message: "Cutaways cannot use complete-clip playout.",
          jsonPath: `${childPath}/playoutPolicy`,
          blockId: row.id,
          entityId: child.id,
        });
      }
      if (child.boundaryBefore.kind === "spoken_word" || child.boundaryBefore.kind === "audible_word_end") {
        appendBoundary(child.boundaryBefore.anchor, `${childPath}/boundaryBefore/anchor`, child.id);
      } else {
        diagnostics.push({
          code: "CUTAWAY_BOUNDARY_INVALID",
          message: "A cutaway begins at an exact spoken-word boundary.",
          jsonPath: `${childPath}/boundaryBefore`,
          blockId: row.id,
          entityId: child.id,
        });
      }
      cursor += 1;
    }

    if (childSlots.length > 0) {
      const possibleReturn = slots[cursor];
      if (!possibleReturn || possibleReturn.kind !== "return") {
        diagnostics.push({
          code: "CUTAWAY_RETURN_MISSING",
          message: "A cutaway group requires one return before the next root.",
          jsonPath: `${sequencePath}/slots/${cursor}`,
          blockId: row.id,
          entityId: slot.id,
        });
      } else {
        const returnPath = `${sequencePath}/slots/${cursor}`;
        addId(possibleReturn.id, `${returnPath}/id`, row.id);
        if (possibleReturn.parentSlotId !== slot.id) {
          diagnostics.push({
            code: "RETURN_PARENT_MISMATCH",
            message: "The return must name the root that owns the cutaway group.",
            jsonPath: `${returnPath}/parentSlotId`,
            blockId: row.id,
            entityId: possibleReturn.id,
          });
        }
        if (possibleReturn.inpoint === null) {
          diagnostics.push({
            code: "RETURN_INPOINT_MISSING",
            message: "Choose an exact word to make the cutaway row renderable.",
            jsonPath: `${returnPath}/inpoint`,
            blockId: row.id,
            entityId: possibleReturn.id,
          });
        } else {
          appendBoundary(possibleReturn.inpoint, `${returnPath}/inpoint`, possibleReturn.id);
        }
        cursor += 1;
      }
    }
  }

  for (const [boundaryIndex, boundary] of indexedBoundaries.entries()) {
    const previous = indexedBoundaries[boundaryIndex - 1];
    if (!previous) continue;
    if (boundary.index <= previous.index) {
      diagnostics.push({
        code: boundary.index === previous.index ? "BOUNDARY_DUPLICATE" : "BOUNDARY_ORDER_INVALID",
        message: "Spoken-word structural boundaries must be unique and strictly increasing.",
        jsonPath: boundary.path,
        blockId: row.id,
        entityId: boundary.id,
      });
    }
  }

  for (const root of roots) {
    const children = childrenByParent.get(root.id) ?? [];
    if (root.playoutPolicy !== "complete_logged_clip") continue;
    const rootPosition = roots.indexOf(root);
    const next = roots[rootPosition + 1];
    const validClip = root.payload.kind === "visual" &&
      root.payload.pictureKind === "clip" &&
      root.payload.sourceUsage?.sourceInFrame !== undefined;
    if (!validClip || children.length > 0 || !next || next.payload.kind !== "visual" || next.payload.pictureKind !== "clip") {
      diagnostics.push({
        code: "COMPLETE_CLIP_SHAPE_INVALID",
        message: "Complete-clip playout requires a child-free root clip followed by another root clip.",
        jsonPath: `${sequencePath}/slots/${slots.indexOf(root)}/playoutPolicy`,
        blockId: row.id,
        entityId: root.id,
      });
    }
    if (
      next &&
      (next.boundaryBefore.kind !== "previous_media_end" || next.boundaryBefore.controllingSlotId !== root.id)
    ) {
      diagnostics.push({
        code: "COMPLETE_CLIP_NEXT_BOUNDARY_INVALID",
        message: "The immediate next root must start at this clip's previous_media_end.",
        jsonPath: `${sequencePath}/slots/${slots.indexOf(next)}/boundaryBefore`,
        blockId: row.id,
        entityId: root.id,
      });
    }
    const previous = roots[rootPosition - 1];
    if (previous?.payload.kind === "on_camera") {
      diagnostics.push({
        code: "COMPLETE_CLIP_ON_CAMERA_ADJACENT",
        message: "A complete-clip root cannot be adjacent to On Camera.",
        jsonPath: `${sequencePath}/slots/${slots.indexOf(root)}/playoutPolicy`,
        blockId: row.id,
        entityId: root.id,
      });
    }
  }

  for (const root of roots) {
    if (root.boundaryBefore.kind !== "previous_media_end") continue;
    const previous = roots[roots.indexOf(root) - 1];
    if (
      !previous ||
      previous.id !== root.boundaryBefore.controllingSlotId ||
      previous.playoutPolicy !== "complete_logged_clip"
    ) {
      diagnostics.push({
        code: "MEDIA_END_CONTROLLER_INVALID",
        message: "A media-end boundary must name the immediately preceding complete-clip root.",
        jsonPath: `${sequencePath}/slots/${slots.indexOf(root)}/boundaryBefore`,
        blockId: row.id,
        entityId: root.id,
      });
    }
  }

  for (const slot of slotById.values()) {
    if (slot.playoutPolicy === "complete_logged_clip" && slot.relation.kind === "cutaway") {
      diagnostics.push({
        code: "COMPLETE_CLIP_CUTAWAY_FORBIDDEN",
        message: "Complete-clip playout cannot be assigned to a child slot.",
        jsonPath: `${sequencePath}/slots/${slots.indexOf(slot)}/playoutPolicy`,
        blockId: row.id,
        entityId: slot.id,
      });
    }
  }
}

/** Use the same exact placement checks during edits, before final document validation. */
export function isSupportingPlacementCurrentV2(
  item: SupportingItemV2,
  document: ScriptDocumentV2,
): boolean {
  const diagnostics: AuthoringDiagnosticV2[] = [];
  const overlayIds = new Set(document.activeDraft.blocks.flatMap((block) =>
    block.type === "narration" ? block.overlayEvents.map((event) => event.id) : []));
  validateSupportingItem(item, document, "", diagnostics, overlayIds);
  return !diagnostics.some((diagnostic) => diagnostic.severity !== "warning");
}

function validateSupportingItem(
  item: SupportingItemV2,
  document: ScriptDocumentV2,
  path: string,
  diagnostics: AuthoringDiagnosticV2[],
  overlayIds: ReadonlySet<string>,
): void {
  const placement = item.placement;
  if (placement.kind === "unplaced") {
    if (item.role === "picture") {
      diagnostics.push({
        code: "SUPPORTING_PICTURE_UNPLACED",
        message: "This picture has no derived interval until an author explicitly places it.",
        jsonPath: `${path}/placement`,
        severity: "warning",
        entityId: item.id,
      });
    }
    return;
  }
  if (item.role === "picture" && (!item.pictureKind || !item.source)) {
    diagnostics.push({
      code: "SUPPORTING_PICTURE_IDENTITY_MISSING",
      message: "A placed picture requires an explicit subtype and source identity.",
      jsonPath: path,
      entityId: item.id,
    });
  }
  if (placement.kind === "range") {
    validateTextRange(placement.range, document, `${path}/placement/range`, diagnostics, undefined);
  } else if (placement.kind === "point") {
    validatePointAnchor(placement.anchor, document, undefined, `${path}/placement/anchor`, diagnostics, overlayIds);
  } else {
    validateTimedAnchors(placement, document, undefined, `${path}/placement`, diagnostics, undefined, overlayIds);
  }
}

function validateTextRange(
  range: TextAnchorRange,
  document: ScriptDocumentV2,
  path: string,
  diagnostics: AuthoringDiagnosticV2[],
  owner?: string,
): void {
  const row = document.activeDraft.blocks.find(
    (block): block is NarrationBlockV2 => block.type === "narration" && block.id === range.blockId,
  );
  const start = row?.tokens.find((token) => token.id === range.startTokenId);
  const end = row?.tokens.find((token) => token.id === range.endTokenId);
  const startPosition = start
    ? range.startAffinity === "before" ? start.startOffset : start.endOffset
    : -1;
  const endPosition = end
    ? range.endAffinity === "before" ? end.startOffset : end.endOffset
    : -1;
  if (
    !row ||
    !start ||
    !end ||
    row.tokens.indexOf(start) > row.tokens.indexOf(end) ||
    startPosition >= endPosition ||
    row.text.slice(startPosition, endPosition) !== range.quotedText
  ) {
    diagnostics.push({
      code: "STALE_TEXT_RANGE",
      message: "The text range must resolve to its exact current token text and offsets.",
      jsonPath: path,
      ...(owner ? { blockId: owner } : {}),
      ...(owner ? { entityId: owner } : {}),
    });
  }
}

function textRangeIncludesDirection(range: TextAnchorRange, row: NarrationBlockV2): boolean {
  const start = row.tokens.findIndex((token) => token.id === range.startTokenId);
  const end = row.tokens.findIndex((token) => token.id === range.endTokenId);
  if (start < 0 || end < start) return false;
  if (row.tokens[start]!.spoken === false || row.tokens[end]!.spoken === false) return true;
  const from = start + Number(range.startAffinity === "after");
  const to = end + Number(range.endAffinity === "after");
  return row.tokens.slice(from, to).some((token) => token.spoken === false);
}

function validateTimedAnchors(
  placement: TimedPlacement,
  document: ScriptDocumentV2,
  ownerBlockId: string | undefined,
  path: string,
  diagnostics: AuthoringDiagnosticV2[],
  ownerId?: string,
  overlayIds?: ReadonlySet<string>,
): void {
  for (const edge of ["start", "end"] as const) {
    const anchor = placement[edge];
    if (!anchor) continue;
    validatePointAnchor(
      anchor,
      document,
      ownerBlockId,
      `${path}/${edge}`,
      diagnostics,
      overlayIds,
      ownerId,
    );
    if (anchor.kind === "event_edge" && anchor.eventId === ownerId) {
      diagnostics.push({
        code: "EVENT_EDGE_SELF_REFERENCE",
        message: "A timed placement cannot resolve one of its own event edges.",
        jsonPath: `${path}/${edge}`,
        ...(ownerBlockId ? { blockId: ownerBlockId } : {}),
        ...(ownerId ? { entityId: ownerId } : {}),
      });
    }
  }
}

function validateQuoteBox(
  quoteBox: QuoteBoxV2,
  path: string,
  blockId: string,
  eventId: string,
  diagnostics: AuthoringDiagnosticV2[],
): void {
  const identityFields = [quoteBox.researchProjectId, quoteBox.researchSourceId,
    quoteBox.researchQuoteUseId, quoteBox.researchQuoteVersion];
  if (identityFields.some((value) => value !== undefined) && identityFields.some((value) => value === undefined)) {
    diagnostics.push({
      code: "RESEARCH_QUOTE_PROVENANCE_INVALID",
      message: "A Research quote box must retain its complete project, source, use and version identity.",
      jsonPath: path, blockId, entityId: eventId,
    });
  }
  for (const field of ["displayText", "speakerName", "speakerTitle", "citationText"] as const) {
    if (!hasUnpairedSurrogate(quoteBox[field])) continue;
    diagnostics.push({
      code: "QUOTE_BOX_TEXT_INVALID",
      message: "Quote box text must contain complete UTF-16 surrogate pairs.",
      jsonPath: `${path}/${field}`,
      blockId,
      entityId: eventId,
    });
  }
  if (quoteBox.italicSpan === null) return;
  const { start, end } = quoteBox.italicSpan;
  const citationLength = [...quoteBox.citationText.trim()].length;
  if (start >= end || end > citationLength) {
    diagnostics.push({
      code: "QUOTE_BOX_ITALIC_SPAN_INVALID",
      message: `A quote box italic span must be a non-empty half-open range within the trimmed citation (${citationLength} Unicode code points).`,
      jsonPath: `${path}/italicSpan`,
      blockId,
      entityId: eventId,
    });
  }
}

function validateTable(
  table: TableV2,
  timing: TimedPlacement,
  document: ScriptDocumentV2,
  block: NarrationBlockV2,
  path: string,
  eventId: string,
  diagnostics: AuthoringDiagnosticV2[],
  parkedGap?: RowGapV2,
  originalFollowingSection?: RowStashBundleV2["originalFollowingSection"],
): void {
  const { values } = table;
  const at = (jsonPath: string, code: string, message: string) => diagnostics.push({
    code, message, jsonPath: `${path}/values${jsonPath}`, blockId: block.id, entityId: eventId,
  });
  if (hasUnpairedSurrogate(values.title)) {
    at("/title", "TABLE_TEXT_INVALID", "The table title must contain complete UTF-16 surrogate pairs.");
  }
  values.tableData.forEach((row, rowIndex) => row.forEach((cell, cellIndex) => {
    if (hasUnpairedSurrogate(cell)) at(`/tableData/${rowIndex}/${cellIndex}`, "TABLE_TEXT_INVALID",
      `Table cell ${cellIndex + 1} of row ${rowIndex + 1} must contain complete UTF-16 surrogate pairs.`);
  }));
  for (const problem of ev24TableProblems(values)) at(problem.path, problem.code, problem.message);
  const word = values.highlightWord;
  if (!word) return;
  // The word must be a current spoken token of this row between the overlay's own start and end.
  const tokens = block.tokens;
  const index = tokens.findIndex((token) => token.id === word.tokenId);
  const events = new Map(block.overlayEvents.map((event) => [event.id, event]));
  // A bound is the time just before a word's onset ("before") or just after its audible end ("after").
  type Bound = { at: number; side: "before" | "after" } | "unresolved" | "invalid";
  const bound = (start: PointAnchor | undefined, role: "lower" | "upper"): Bound => {
    // Follow event edges iteratively with one visited set, so a long acyclic chain cannot overflow the stack. A visit
    // is one edge of an overlay, not the overlay: a chain may legitimately reach both edges of the same overlay.
    const visited = new Set<string>();
    let point = start;
    // An edge the target only derives from its other anchor and duration sits earlier (start) or later (end) than that
    // anchor. It still bounds the range on one side only: a start shifted later cannot go below the anchor's word, an
    // end shifted earlier cannot go above it. On the other side, or when both directions meet, the bound is open.
    let earlier = false;
    let later = false;
    while (point?.kind === "event_edge") {
      const target = events.get(point.eventId);
      if (!target || target.id === eventId) return "invalid";
      const key = `${target.id}:${point.edge}`;
      if (visited.has(key)) return "invalid";
      visited.add(key);
      const direct: PointAnchor | undefined = target.timing[point.edge];
      if (direct) { point = direct; continue; }
      const other: PointAnchor | undefined = target.timing[point.edge === "start" ? "end" : "start"];
      const duration = target.timing.durationMs;
      if (other && duration !== undefined && duration > 0) {
        if (point.edge === "start") earlier = true; else later = true;
      }
      point = other && duration !== undefined && duration > 0 ? other : undefined;
    }
    const drifted = role === "lower" ? earlier : later;
    if (!point) return "unresolved";
    const open = (found: Bound): Bound => (drifted && found !== "invalid" ? "unresolved" : found);
    if (point.kind === "between_blocks") {
      // Only the current gaps right next to this row resolve: the one before it is the row start, the one after it
      // the row end. A gap elsewhere or a stale one cannot bound the range.
      const blocks = document.activeDraft.blocks;
      const row = blocks.indexOf(block);
      if (row < 0) return "invalid";
      // A parked bundle is validated alone, so its first and last rows take their former neighbours from the
      // bundle's recorded originalGap (afterRowId is the row before the gap, beforeRowId the row after it).
      // At the start of a section the gap's row before is null: the section heading is the block before the gap.
      const previous = blocks[row - 1]?.id ?? (row === 0 ? parkedGap?.afterRowId ?? parkedGap?.sectionId : undefined) ?? undefined;
      // A section-end gap has no following row. Its historical heading can
      // bound only the original tail row, never another row left after partial restore.
      const historicalHeading = parkedGap?.beforeRowId === null && originalFollowingSection?.rowId === block.id
        ? originalFollowingSection.sectionId : undefined;
      const following = blocks[row + 1]?.id ?? (row === blocks.length - 1
        ? parkedGap?.beforeRowId ?? historicalHeading : undefined) ?? undefined;
      if (previous !== undefined && previous === point.beforeBlockId && point.afterBlockId === block.id) return open({ at: 0, side: "before" });
      if (point.beforeBlockId === block.id && following !== undefined && following === point.afterBlockId) return open({ at: tokens.length - 1, side: "after" });
      return "invalid";
    }
    if (point.kind !== "word" && point.kind !== "audible_word_end") return "unresolved";
    if (point.anchor.blockId !== block.id || !isWordAnchorCurrentV2(point.anchor, block)) return "invalid";
    const at = tokens.findIndex((token) => token.id === point.anchor.tokenId);
    return at < 0 ? "invalid" : open({ at, side: point.kind === "word" ? "before" : "after" });
  };
  const first = bound(timing.start, "lower");
  const last = bound(timing.end, "upper");
  const lowest = first === "unresolved" ? 0 : first === "invalid" ? Infinity : first.side === "before" ? first.at : first.at + 1;
  const highest = last === "unresolved" ? tokens.length - 1 : last === "invalid" ? -1 : last.side === "after" ? last.at : last.at - 1;
  const inRange = index >= lowest && index <= highest;
  if (!isWordAnchorCurrentV2(word, block) || word.blockId !== block.id || !inRange || (first === "unresolved" && last === "unresolved")) {
    at("/highlightWord", "TABLE_HIGHLIGHT_WORD_INVALID",
      "The highlight word must be a word of this narration row that sits inside the table's own range. Choose another word or clear it.");
  }
}

function validateQuotePicture(
  payload: NarratedVisualPayloadV2,
  path: string,
  blockId: string,
  diagnostics: AuthoringDiagnosticV2[],
): void {
  if (!payload.researchQuotePicture || payload.pictureKind === "image") return;
  diagnostics.push({
    code: "RESEARCH_QUOTE_PICTURE_INVALID",
    message: "A pinned Research quote picture must remain an image background.",
    jsonPath: `${path}/researchQuotePicture`, blockId, entityId: payload.payloadId,
  });
}

function validatePointAnchor(
  anchor: PointAnchor,
  document: ScriptDocumentV2,
  ownerBlockId: string | undefined,
  path: string,
  diagnostics: AuthoringDiagnosticV2[],
  overlayIds: ReadonlySet<string> = new Set(),
  ownerId?: string,
): void {
  let current: boolean;
  if (anchor.kind === "word" || anchor.kind === "audible_word_end") {
    const row = document.activeDraft.blocks.find(
      (block): block is NarrationBlockV2 => block.type === "narration" && block.id === anchor.anchor.blockId,
    );
    current = !!row &&
      (!ownerBlockId || ownerBlockId === row.id) &&
      isWordAnchorCurrentV2(anchor.anchor, row);
  } else if (anchor.kind === "between_blocks") {
    const blocks = document.activeDraft.blocks;
    const before = blocks.findIndex((block) => block.id === anchor.beforeBlockId);
    const after = blocks.findIndex((block) => block.id === anchor.afterBlockId);
    current = before >= 0 && after === before + 1;
  } else {
    current = overlayIds.has(anchor.eventId);
  }
  if (!current) {
    diagnostics.push({
      code: "STALE_PLACEMENT_ANCHOR",
      message: "The placement anchor must identify a current exact row, token, adjacent block pair, or event edge.",
      jsonPath: path,
      ...(ownerBlockId ? { blockId: ownerBlockId } : {}),
      ...(ownerId ? { entityId: ownerId } : {}),
    });
  }
}
