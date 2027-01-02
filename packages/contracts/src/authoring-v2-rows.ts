import type { YouTubePresentationV2, YouTubePresentationPlayerRectV2, ResearchClipSnapshotV2, ResearchFrameBindingV2, ScriptDocumentV2, RowGapV2, SupportingItemV2, StashOutlineEntryV2, StashOriginV2, StashRowGroupV2, NarrationBlockV2, NarratedVisualPayloadV2, VisualOnlyBlockV2, RowAudioSourceV2, MusicCueTimingV2 } from "./generated/contracts-v2.js";
import type { AuthoringDiagnosticV2, VisualSequenceEditCommandV2, VisualSequenceEditResultV2 } from "./authoring-v2.js";
import { applyVisualSequenceEditV2 } from "./authoring-v2-edits.js";
import { isQuoteBackground, quotePassageEvidence } from "./research-quote-spotlight.js";
import { consumeRestoredResearchQuoteV2, editResearchStashItemsV2, isResearchStashCommandV2, reconcileResearchStashLocationsV2, retireUnusedQuoteBackgroundV2, type ResearchStashCommandV2 } from "./research-stash-v2.js";
import { editMusicCueV2, moveMusicCueEndpointV2, type MoveMusicCueEndpointV2, type MusicCueEditV2, type MusicCueEditResultV2 } from "./authoring-v2-music-cues.js";
import { validateScriptDocumentV2, isMusicCuePointCurrentV2, isSupportingPlacementCurrentV2, wordBoundaryOrderV2, wordAnchorForTokenV2, isWordAnchorCurrentV2 } from "./authoring-v2-validation.js";
import { planDirectClipAudioV2, ROW_AUDIO_NOMINAL_GAIN_DB, type PlaceDirectClipAudioV2, type RowAudioRoleV2 } from "./row-audio-cue.js";
import { applyStageDirectionEditV2, defaultDirectionNarrationRowV2, type StageDirectionEditCommandV2 } from "./authoring-v2-stage-direction-edits.js";
import { applyStashRowEditV2 } from "./authoring-v2-stash.js";
import { markStashOriginEditedV2, preserveStashOriginAfterEditV2 } from "./authoring-v2-stash-origin.js";
import { copyStashNoteAsSpokenV2, invalidateChangedStashSourceLinksV2, stashChecklistV2, stashNoteContentStampV2 } from "./authoring-v2-stash-checklist.js";
import { findPrimaryResearchOwnerV2, trimNarratedResearchPayloadV2, trimResearchClipOccurrenceV2, type ResearchClipTrimChangeV2 } from "./authoring-v2-research-snapshot.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";
import { transcriptResearchClipV2 } from "./research-plain-clip.js";
import { transitionMenuIdsV2, sameTransitionMenuOrderV2, transitionMenuUsesV2, transitionMenuDescriptorV2,
  transitionMenuAvailabilityV2, transitionMenuRequestAvailabilityV2, CROSS_DISSOLVE_MENU_ID, swishSettingsProblemV2, type TransitionBuildTargetV2 } from "./transition-menu-v2.js";
import type { V2ExplicitTransitionSettings } from "./transition-boundary-v2.js";
import { editIntroOutroV2, validIntroOutroCommandV2, type IntroOutroCommandV2 } from "./authoring-v2-intro-outro.js";
import { standaloneClipSoundTransitionReasonV2, fullSoundTransitionReasonV2, rowTransitionDividerV2, authoringTransitionDividerShapeV2, rowTransitionConflictsV2 } from "./authoring-v2-row-transitions.js";
import { chooseReturnSlotV2, freezeOriginalParentContextV2, freezeOriginalSiblingCandidatesV2 } from "./authoring-v2-stash-return-location.js";
import type { SaveStashGroupCommandV2 } from "./authoring-v2-stash-groups.js";
import { liftVisualV2 } from "./authoring-v2-visual-lifecycle.js";
import {
  appendWordlessV2, defaultWordlessHoldV2, hasNondefaultAuthoredHoldV2, liftWordlessV2, newWallOfTextPlacementV2, newWordlessPlaceholderV2,
  LEGACY_VISUAL_HOLD_MS, NEW_VISUAL_HOLD_MS, preserveWordlessHoldV2,
  promoteWordlessNarrationV2, stashedResearchStillRowV2, stashedResearchStillV2, toNarratedPlacementV2, wordlessPlacementsV2,
} from "./authoring-v2-wordless.js";
import { TABLE_FATAL_CODES } from "./ev24-table-codes.js";
import { pageCueRowPayloads, prunePageCues } from "./authoring-v2-page.js";
import { spliceNarrationTextV2 } from "./authoring-v2-narration-text.js";
import {
  applyPresenterChoicesV2, hasPresenterChoicesV2, isPresenterChoicesCommandV2, lostPresenterChoicesV2,
  settlePresenterChoicesV2, type PresenterChoicesCommandV2,
} from "./presenter-choices.js";
import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import { refreshTypedWordsV2 } from "./authoring-v2-typed-words.js";
import { attachVisualV2, emptyRowCoverageV2, isCoverageRefusalV2, originalVisualCueV2, reconcileNarrationTextCoverageV2 } from "./authoring-v2-coverage.js";
import {
  applySplitOrJoinV2,
  isSplitOrJoinCommandV2,
  joinReversesSplitV2,
  type JoinRowsCommandV2,
  type SplitRowCommandV2,
} from "./authoring-v2-row-split-join.js";
import {
  isInsertStashNoteWordsCommandV2,
  isStashSelectedWordsCommandV2,
  prepareStashWordCutV2,
  spliceSpokenStashNoteV2,
  type InsertStashNoteWordsCommandV2,
  type StashSelectedWordsCommandV2,
} from "./authoring-v2-stash-words.js";

import { isDefaultYouTubeMoveV2, resolveYouTubePresentationV2, youtubePresentationModeV2,
  youtubeNarrationCoverageV2, youtubeNarrationCueProblemsV2, validYouTubeNarrationCueEditV2 } from "./authoring-v2-youtube-presentation.js";
import type { ResearchPresentationTiming } from "./research-presentation-timing.js";

type Block = ScriptDocumentV2["activeDraft"]["blocks"][number];
type Row = Exclude<Block, { type: "section" }>;
export type { RowGapV2 } from "./generated/contracts-v2.js";

/**
 * D135/D146: use the existing ordered visuals-only row when clearing several pictures.
 * `settlePresenterChoicesV2` then keeps the row's take choices in the nearest narration row.
 */
function clearToVisualOnlyRow(row: NarrationBlockV2): VisualOnlyBlockV2 | AuthoringDiagnosticV2 | null {
  const sequence = row.primaryVisualSequence;
  if (!sequence) return null;
  const slots = sequence.slots;
  const visuals = [
    ...slots.flatMap((slot) => slot.kind === "content" && slot.payload.kind === "visual"
      ? [{ id: slot.id, version: slot.version, payload: slot.payload }] : []),
    ...(row.unattachedVisuals ?? []).map((item) => ({ id: item.slotId, version: item.version, payload: item.payload })),
  ];
  if (visuals.length < 2) return null;
  if (slots.some((slot) => slot.kind === "content" && slot.playoutPolicy !== "match_structural_interval")) {
    return diagnostic("RANGE_SEQUENCE_UNRESOLVED", "A clip that plays to its own end cannot be moved to wordless playout without losing its timing.");
  }
  if (row.attachedFootage || row.notes.length || row.overlayEvents.length ||
      row.annotations?.length || row.performanceBeats?.length ||
      slots.some((slot) => slot.kind === "content" &&
        (slot.payload.kind === "undefined" || slot.payload.kind === "on_camera" && slot.payload.presenterChoiceId !== null))) {
    return diagnostic("RANGE_SEQUENCE_UNRESOLVED", "Review the row's additional picture or narration settings before clearing all its words.");
  }
  const placements = [];
  for (const { payload: visual } of visuals) {
    const { selectedSourceRange, sourceUsage, researchClip, frameBinding, ...payload } = visual;
    if (payload.pictureKind === "clip" && (!selectedSourceRange ||
        sourceUsage?.sourceInFrame !== selectedSourceRange.startFrame)) {
      return diagnostic("RANGE_SEQUENCE_UNRESOLVED", "Give each clip a selected source range before clearing its narration.");
    }
    placements.push({
      payload,
      visualOnlyTiming: { kind: "visual_only" as const, ...(selectedSourceRange
        ? { selectedSourceRange } : { durationOverrideMs: NEW_VISUAL_HOLD_MS }) },
      ...(researchClip ? { researchClip } : {}),
      ...(frameBinding ? { frameBinding } : {}),
    });
  }
  const [firstSlot, secondSlot, ...remainingSlots] = visuals.map(({ id, version, payload }) => ({
    id, version, visualId: payload.payloadId,
  }));
  return {
    type: "visual_only", id: row.id, orderKey: row.orderKey, version: row.version + 1,
    ...placements[0]!,
    additionalVisuals: [placements[1]!, ...placements.slice(2)],
    clearedNarration: {
      id: sequence.id, version: sequence.version,
      slots: [firstSlot!, secondSlot!, ...remainingSlots],
    },
    ...(row.stashOrigin ? { stashOrigin: row.stashOrigin } : {}),
    ...(row.stashChecklist ? { stashChecklist: row.stashChecklist } : {}),
  };
}

/**
 * Preserve every picture without assigning it a new cue. On Camera covers
 * the new narration until the writer attaches pictures to words.
 */
function restoreClearedNarration(
  row: VisualOnlyBlockV2,
  sequence: NonNullable<VisualOnlyBlockV2["clearedNarration"]>,
): NarrationBlockV2 | AuthoringDiagnosticV2 {
  const visuals = [row, ...(row.additionalVisuals ?? [])];
  const slots = new Map(sequence.slots.map((slot) => [slot.visualId, slot]));
  const restored = [];
  for (const visual of visuals) {
    const slot = slots.get(visual.payload.payloadId);
    const { audioPolicy, pictureKind, source } = visual.payload;
    if (pictureKind === "wall_of_text" || source.kind === "wall_of_text") {
      return diagnostic("WALL_OF_TEXT_NOT_EXCLUSIVE", "Move the entire Wall of Text row instead.");
    }
    const { selectedSourceRange } = visual.visualOnlyTiming;
    // A frozen system default can be discarded when the visual waits for words;
    // custom timing and active music matching cannot.
    if (!slot || (audioPolicy === "full" && pictureKind !== "clip") || visual.visualOnlyTiming.matchAudioDuration ||
        hasNondefaultAuthoredHoldV2(visual.visualOnlyTiming)) {
      return diagnostic("RANGE_SEQUENCE_UNRESOLVED", "Review this row’s picture timing and audio before adding narration.");
    }
    const payload: NarratedVisualPayloadV2 = {
      ...visual.payload,
      pictureKind,
      source,
      audioPolicy: audioPolicy === "full" ? "mute" : audioPolicy,
      sourceUsage: selectedSourceRange ? { sourceInFrame: selectedSourceRange.startFrame } : null,
      ...(selectedSourceRange ? { selectedSourceRange } : {}),
      ...(visual.researchClip ? { researchClip: visual.researchClip } : {}),
      ...(visual.frameBinding ? { frameBinding: visual.frameBinding } : {}),
    };
    restored.push({ slotId: slot.id, version: slot.version + 1, payload });
  }
  return {
    type: "narration", id: row.id, orderKey: row.orderKey, version: row.version,
    state: "active", timingPolicy: "narration_spine",
    text: "", tokens: [], overlayEvents: [], notes: [],
    primaryVisualSequence: {
      id: sequence.id, version: sequence.version + 1,
      slots: emptyRowCoverageV2(sequence.id),
    },
    unattachedVisuals: restored,
    ...(row.stashOrigin ? { stashOrigin: row.stashOrigin } : {}),
    ...(row.stashChecklist ? { stashChecklist: row.stashChecklist } : {}),
  };
}

/** Exact outline gap for a deliberate Stash drop (not an active-Draft RowGap). */
export type StashReturnDestinationV2 = RowGapV2 & { parentRowId: string | null };

/** Serialized request carries intent only; a trusted host supplies the prepared source pin separately. */
type PlaceRowAudioBaseV2 = {
  kind: "place_row_audio";
  cueId: string;
  expectedRevision: number;
  point: Extract<NonNullable<MusicCueTimingV2["timelineIn"]>, { kind: "word" }>;
  sourceInFrame: number;
};
export type PlaceRowAudioV2 = PlaceRowAudioBaseV2 & (
  | { role: "effects"; sourceOutFrame: number }
  // By default the measured end is a desired boundary; exactEnd opts into strict pin review.
  | { role: "ambience"; endPoint: Extract<NonNullable<MusicCueTimingV2["timelineOut"]>, { kind: "word" }>; exactEnd?: true }
  | { role: "dialogue"; sourceOutFrame: number; endPoint: Extract<NonNullable<MusicCueTimingV2["timelineOut"]>, { kind: "word" }>; acknowledgeNarrationOverlap?: boolean }
);

/** Edit only occurrence-owned fields; source identity is never a command argument. */
export type EditSavedRowAudioV2 = {
  kind: "edit_saved_row_audio";
  cueId: string;
  expectedRevision: number;
  edit:
    | { kind: "move_endpoint"; endpoint: "timelineIn" | "timelineOut"; point: PlaceRowAudioBaseV2["point"] }
    | { kind: "gain"; gainDb: number }
    | { kind: "level"; level: "full" | "low" }
    | { kind: "fades"; fadeInMs: number; fadeOutMs: number }
    | { kind: "timing"; timing: MusicCueTimingV2 }
    | { kind: "trim"; sourceInFrame: number; sourceOutFrame?: number }
    | { kind: "delete" };
};

type DraftSupportingPointV2 = Extract<SupportingItemV2["placement"], { kind: "point" }>;
type DraftSupportingRangeV2 = Extract<SupportingItemV2["placement"], { kind: "range" }>;
type DraftSupportingInitialPlacementV2 = { kind: "unplaced"; reason: string };
type DraftSupportingTargetV2 = { itemId: string; expectedItemVersion: number };

/** Bounded Draft-only authoring; callers cannot supply versions or historical evidence on creation. */
export type DraftSupportingItemCommandV2 =
  | ({ kind: "create_draft_supporting_item"; itemId: string; orderKey: string; content: string } & (
      | { role: "editor_note"; placement: DraftSupportingPointV2 | DraftSupportingInitialPlacementV2 }
      | { role: "citation"; placement: DraftSupportingPointV2 | DraftSupportingRangeV2 | DraftSupportingInitialPlacementV2 }
    ))
  | (DraftSupportingTargetV2 & { kind: "edit_draft_supporting_item"; content: string })
  | (DraftSupportingTargetV2 & { kind: "reattach_draft_supporting_item"; placement: DraftSupportingPointV2 | DraftSupportingRangeV2 })
  | (DraftSupportingTargetV2 & { kind: "unplace_draft_supporting_item"; reason: string })
  | (DraftSupportingTargetV2 & { kind: "dismiss_draft_supporting_item" });

/** Host-owned resolver, evaluated against the current saved document, not client geometry. */
export type TrustedTransitionSettingsV2 = (
  document: ScriptDocumentV2,
  divider: { transitionId: string; fromRowId?: string; toRowId: string },
  settings?: V2ExplicitTransitionSettings,
) => { ok: true; settings: V2ExplicitTransitionSettings } | { ok: false; reason: string };

type TransitionIntent = NonNullable<ScriptDocumentV2["rowTransitions"]>[number];
export type TransitionChoiceV2 = { menuId: string; settings: V2ExplicitTransitionSettings & { angle?: number } };
export type TransitionUseSnapshotV2 = { intent: TransitionIntent; fromVersion: number | null; toVersion: number | null };
export type TransitionMenuCommandV2 = {
  kind: "set_transition_menu";
  expectedMenu: string[];
  menu: string[];
  removals: { menuId: string; expectedUses: TransitionUseSnapshotV2[];
    actions: ({ transitionId: string; kind: "cut" } | ({ transitionId: string; kind: "replace" } & TransitionChoiceV2))[] }[];
};
export type TrustedTransitionMenuV2 = {
  menuIds?: readonly string[];
  target?: TransitionBuildTargetV2;
  /** Only the host may admit intent on a verified current saved head without a target. */
  authoringWithoutTarget?: boolean;
  /** Preserve configured timing checks for already-prepared clip dividers. */
  requirePreparedTiming?: boolean;
  validateCandidate: (original: ScriptDocumentV2, candidate: ScriptDocumentV2,
    choices: readonly { transitionId: string; choice: TransitionChoiceV2 }[]) =>
    { ok: true } | { ok: false; reason: string };
};

export function transitionUseSnapshotsV2(document: ScriptDocumentV2, menuId: string): TransitionUseSnapshotV2[] {
  const rows = [...document.activeDraft.blocks, ...(document.stash ?? []).flatMap(bundle => bundle.rows)];
  const version = (id: string | undefined) => rows.find(row => row.id === id)?.version ?? null;
  return transitionMenuUsesV2(document, menuId).map(intent => ({
    intent: structuredClone(intent), fromVersion: version(intent.fromRowId), toVersion: version(intent.toRowId),
  }));
}

type TableHighlightEditV2 =
  | { kind: "set_rows"; rows: number[] }
  | { kind: "set_word"; tokenId: string }
  | { kind: "clear_word" };

export type TableHighlightCommandV2 = {
  kind: "edit_table_highlights";
  rowId: string;
  overlayId: string;
  expectedRowVersion: number;
  expectedOverlayVersion: number;
  edit: TableHighlightEditV2;
};

/** One completed gesture; pins and timing never come from client JSON. */
export type YouTubePresentationCommandV2 = {
  kind: "edit_youtube_presentation";
  rowId: string;
  payloadId: string;
  expectedRowVersion: number;
  expectedSequenceVersion: number | null;
  expectedSlotVersion: number | null;
  edit: { kind: "set_enabled"; enabled: boolean } |
    { kind: "set_authored"; frames: YouTubePresentationV2["frames"]; groups: YouTubePresentationV2["groups"] } |
    ({ kind: "set_narration_authored" } & NonNullable<YouTubePresentationV2["narration"]>) |
    /** The writer's player rectangle in page units for the selected capture; null returns to the measured one. */
    { kind: "set_player"; rect: { x: number; y: number; width: number; height: number } | null };
};

/** Trusted caller resolves evidence against the exact saved occurrence and head. */
export type TrustedYouTubePresentationV2 = {
  documentId: string;
  rowEditRevision: number;
  rowId: string;
  payloadId: string;
  rowVersion: number;
  sequenceVersion: number | null;
  slotVersion: number | null;
  researchClip: ResearchClipSnapshotV2;
  frameBinding: ResearchFrameBindingV2;
  selectedSourceRange: { startFrame: number; durationFrames: number };
  capture: YouTubePresentationV2["capture"];
  template: YouTubePresentationV2["template"];
  /** Read from the pinned page by the host. Saved when the page is turned on. */
  measuredPlayer?: YouTubePresentationPlayerRectV2;
  /** The first comment, read and saved the same way. */
  measuredComment?: YouTubePresentationV2["topComment"];
  timing: ResearchPresentationTiming;
};

export type RowEditCommandV2 =
  | YouTubePresentationCommandV2
  | TableHighlightCommandV2
  | DraftSupportingItemCommandV2
  | TransitionMenuCommandV2
  | IntroOutroCommandV2
  | EditSavedRowAudioV2
  | PlaceDirectClipAudioV2
  | ResearchStashCommandV2
  | PresenterChoicesCommandV2
  | { kind: "move_rows"; rowIds: string[]; destination: RowGapV2 }
  | { kind: "move_section"; sectionId: string; destination: { afterSectionId: string | null; beforeSectionId: string | null } }
  | { kind: "create_section"; sectionId: string; title: string; destination: RowGapV2 }
  | { kind: "rename_section"; sectionId: string; title: string }
  | { kind: "delete_section_break"; sectionId: string }
  | { kind: "stash_rows"; rowIds: string[]; bundleId: string; destination?: StashReturnDestinationV2 }
  | StashSelectedWordsCommandV2
  | InsertStashNoteWordsCommandV2
  | { kind: "stash_group_rows"; rowIds: string[]; bundleId: string; groupId: string; sectionId: string | null; parentRowId: string | null; afterRowId: string | null; createdBy?: string; createdAt?: string }
  | { kind: "group_stash_rows"; rowIds: string[]; groupId: string; createdBy?: string; createdAt?: string }
  | { kind: "move_stash_group"; groupId: string; sectionId: string | null; parentRowId: string | null; afterRowId: string | null }
  | { kind: "ungroup_stash_group"; groupId: string }
  | { kind: "delete_stash_group"; groupId: string }
  | { kind: "place_stash_group"; groupId: string; destination: RowGapV2 }
  | { kind: "save_stash_group"; groupId: string; expectedRevision: number; expectedRowIds: string[]; members: Row[] }
  | { kind: "restore_stash"; bundleId: string; destination: RowGapV2 }
  | { kind: "restore_stash_rows"; rowIds: string[]; destination: RowGapV2 }
  | { kind: "create_stash_section"; sectionId: string; title: string }
  | { kind: "rename_stash_section"; sectionId: string; title: string }
  | { kind: "delete_stash_section"; sectionId: string }
  | { kind: "move_stash_rows"; rowIds: string[]; sectionId: string | null }
  | { kind: "create_stash_note"; bundleId: string; row: NarrationBlockV2; sectionId: string | null; parentRowId: string | null; afterRowId: string | null; mode?: "default_direction" | "authored"; atStart?: true }
  | { kind: "create_stash_clip"; bundleId: string; row: VisualOnlyBlockV2; sectionId: string | null; parentRowId: string | null; afterRowId: string | null; atStart?: true }
  /** Stash one visual (D91): lift it out of its row into a new Stash item with its source and trim. Never On Camera. */
  | { kind: "stash_visual"; rowId: string; slotId: string; bundleId: string; stashRowId: string; sectionId: string | null; parentRowId: string | null; afterRowId: string | null }
  | { kind: "insert_stash_visual"; stashRowId: string; destinationRowId: string; destinationSlotId: string }
  | { kind: "attach_stash_footage"; noteRowId: string; clipRowId: string }
  | { kind: "replace_stash_footage"; noteRowId: string; clipRowId: string; releasedBundleId: string }
  | { kind: "detach_stash_footage"; noteRowId: string; bundleId: string; destination?: StashReturnDestinationV2 }
  | { kind: "cleanup_blank_stash_note"; noteRowId: string; clipBundleId: string; clearText?: true }
  | ({ kind: "trim_research_clip" } & ({ clipRowId: string; payloadId?: never } | { payloadId: string; clipRowId?: never }) & ResearchClipTrimChangeV2)
  | { kind: "place_attached_footage"; noteRowId: string; destination: RowGapV2 }
  | { kind: "set_stash_outline"; entries: StashOutlineEntryV2[] }
  | { kind: "place_stash_rows"; rowIds: string[]; destination: RowGapV2; includeDescendants?: boolean }
  | { kind: "set_stash_completion"; rowId: string; completed: boolean }
  | { kind: "edit_row"; rowId: string; row: Row }
  | { kind: "edit_narration_text"; rowId: string; startOffset: number; endOffset: number; insertedText: string; editId: string }
  /** Rename this use of a clip/still, never its shared media source. Blank clears the alias. */
  | { kind: "set_quote_passage_highlight"; rowId: string; payloadId: string; overlayId: string; enabled: boolean }
  | { kind: "rename_visual_placement"; rowId: string; payloadId: string; name: string }
  /** Reorder the first and additional visuals together without changing their metadata. */
  | { kind: "reorder_visual_only"; rowId: string; payloadIds: string[] }
  | StandaloneClipSoundCommandV2
  | { kind: "set_visual_only_hold"; rowId: string; payloadId: string; holdSeconds: number }
  /** Add a new source-free picture or promote an empty narration row, in one saved revision. */
  | { kind: "add_visual_to_wordless_row"; rowId: string; payloadId: string; slotId: string; visualType: "onscreen_placeholder" | "need_to_find" | "wall_of_text" | "web_capture" }
  /** Save the plain copy of one exclusive Wall of Text, without normalization. */
  | { kind: "set_wall_of_text_copy"; rowId: string; payloadId: string; text: string }
  /** Move one whole wordless placement. A narrated target receives it waiting for words. */
  | { kind: "move_wordless_visual"; sourceRowId: string; payloadId: string; destinationRowId: string;
      destinationSlotId?: string; replacementPayloadId?: string; expectedDestinationSequenceVersion?: number }
  /** Explicitly match or unmatch one untimed visual to one saved music cue. */
  | { kind: "set_visual_only_audio_match"; rowId: string; payloadId: string; cueId: string | null }
  /** Start a bounded cue with a source selected from the caller's trusted project catalog. */
  /** Without pins the sound plays under the whole row. `from` and `through` limit it to chosen words (#1194). */
  | { kind: "create_row_audio_span"; cueId: string; rowId: string; expectedRowVersion: number; source: RowAudioSourceV2;
    from?: MusicCueTimingV2["timelineIn"]; through?: MusicCueTimingV2["timelineOut"]; startingLevelRole?: RowAudioRoleV2 }
  /** Delete one saved music cue and restore fixed holds for visuals explicitly matched to it. */
  | { kind: "delete_row_audio_span"; cueId: string }
  | MoveMusicCueEndpointV2
  | PlaceRowAudioV2
  | { kind: "add_row_transition"; transitionId: string; toRowId: string; expectedToVersion: number; fromRowId?: string; expectedFromVersion?: number; choice?: TransitionChoiceV2 }
  | { kind: "edit_row_transition"; transitionId: string; toRowId: string; expectedToVersion: number; fromRowId?: string; expectedFromVersion?: number; settings: V2ExplicitTransitionSettings }
  | { kind: "remove_row_transition"; transitionId: string; toRowId: string; expectedToVersion: number; fromRowId?: string; expectedFromVersion?: number }
  | { kind: "create_row"; row: Row; destination: RowGapV2 }
  | { kind: "delete_rows"; rowIds: string[]; stashBranch?: { attachedClipIds: string[] } }
  | SplitRowCommandV2
  | JoinRowsCommandV2
  | StageDirectionEditCommandV2;

/** A menu gesture addresses one exact saved clip, never another use of its source.
 * Quiet is accepted only for an authorized replay of a previously saved Quiet policy. */
export type StandaloneClipSoundCommandV2 = {
  kind: "set_visual_only_clip_audio_policy";
  rowId: string;
  payloadId: string;
  expectedRowVersion: number;
  expectedPolicy: "full" | "quiet" | "mute";
  policy: "full" | "mute";
} | {
  kind: "set_visual_only_clip_audio_policy";
  rowId: string;
  payloadId: string;
  expectedRowVersion: number;
  expectedPolicy: "full" | "quiet" | "mute";
  policy: "quiet";
  historyRevision: number;
};

export function validStandaloneClipSoundCommandV2(value: unknown): value is StandaloneClipSoundCommandV2 {
  if (!plainObject(value) || !isJsonValue(value) || value.kind !== "set_visual_only_clip_audio_policy") return false;
  const quiet = value.policy === "quiet";
  return exactKeys(value, ["kind", "rowId", "payloadId", "expectedRowVersion", "expectedPolicy", "policy",
      ...(quiet ? ["historyRevision"] : [])]) &&
    uuid(value.rowId) && uuid(value.payloadId) &&
    Number.isSafeInteger(value.expectedRowVersion) && Number(value.expectedRowVersion) > 0 &&
    (value.expectedPolicy === "full" || value.expectedPolicy === "quiet" || value.expectedPolicy === "mute") &&
    (value.policy === "full" || value.policy === "mute" ||
      quiet && Number.isSafeInteger(value.historyRevision) && Number(value.historyRevision) >= 0);
}

/** Only a single bound clip in its own Draft row is a sound-switch owner. */
export function standaloneClipSoundOwnerV2(document: ScriptDocumentV2, rowId: string, payloadId: string): VisualOnlyBlockV2 | undefined {
  const matches = document.activeDraft.blocks.filter(block => block.id === rowId);
  const row = matches[0];
  if (matches.length !== 1 || row?.type !== "visual_only" || row.additionalVisuals?.length ||
      row.clearedNarration || row.researchGapAudioDefaultPending || row.payload.payloadId !== payloadId ||
      row.payload.kind !== "visual" || row.payload.pictureKind !== "clip" ||
      row.payload.source.kind !== "media_reference" || !row.visualOnlyTiming.selectedSourceRange ||
      row.visualOnlyTiming.matchAudioDuration || row.visualOnlyTiming.placementDuration) return undefined;
  if (row.researchClip && (!row.frameBinding ||
      row.frameBinding.mediaReferenceId !== row.payload.source.mediaReferenceId ||
      row.frameBinding.clipId !== row.researchClip.clipId || row.frameBinding.clipVersion !== row.researchClip.clipVersion)) return undefined;
  return row;
}

/** Trusted only when supplied by the authorized host, not by command JSON. */
export interface TrustedStandaloneClipSoundV2 {
  row: VisualOnlyBlockV2;
  audio: "audible" | "silent";
  quietHistoryRevision?: number;
}

/** Public bounded Stash ownership commands, used through applyRowEditV2. */
export type StashFootageCommandV2 = Extract<RowEditCommandV2, {
  kind: "attach_stash_footage" | "replace_stash_footage" |
    "detach_stash_footage" | "cleanup_blank_stash_note" | "trim_research_clip" | "place_attached_footage";
}>;

/** One-revision, no-nesting Stash organization commands; group IDs are not bundle IDs. */
export type StashGroupCommandV2 = Extract<RowEditCommandV2, {
  kind: "stash_group_rows" | "group_stash_rows" | "move_stash_group" |
    "ungroup_stash_group" | "delete_stash_group" | "place_stash_group" | "save_stash_group";
}>;

/** Exact source and newly minted words from an executed Stash placement. */
export interface StashWordPlacementV2 {
  noteRowId: string;
  sourceStamp: string;
  tokenIds: string[];
  /** Stash removed this exact placed copy and reused its source note. */
  reversibleCopyId?: string;
}

export interface RowEditResultV2 {
  ok: boolean;
  document: ScriptDocumentV2;
  diagnostics: AuthoringDiagnosticV2[];
  stashWordPlacements?: StashWordPlacementV2[];
  reversibleStashCopyId?: string;
  placementCounts?: { copiedNotes: number; movedClips: number; movedSavedRows: number; skippedCompleted: number; attachedFootageCopies: number };
}

interface Section { id: string | null; start: number; end: number; rows: Row[] }
function sections(blocks: Block[]): Section[] {
  const result: Section[] = [{ id: null, start: 0, end: 0, rows: [] }];
  blocks.forEach((block, index) => {
    if (block.type === "section") {
      result[result.length - 1]!.end = index;
      result.push({ id: block.id, start: index + 1, end: blocks.length, rows: [] });
    } else result[result.length - 1]!.rows.push(block);
  });
  result[result.length - 1]!.end = blocks.length;
  return result;
}

const diagnostic = (code: string, message: string): AuthoringDiagnosticV2 => ({ code, message, jsonPath: "/activeDraft" });
const refused = (document: ScriptDocumentV2, code: string, message: string): RowEditResultV2 => ({ ok: false, document, diagnostics: [diagnostic(code, message)] });

function plainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  try {
    if (Object.getPrototypeOf(value) !== Object.prototype) return false;
    return Reflect.ownKeys(value).every((key) => typeof key === "string" && "value" in Object.getOwnPropertyDescriptor(value, key)!);
  } catch {
    return false;
  }
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const ownKeys = Reflect.ownKeys(value);
  return ownKeys.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isJsonValue(value: unknown, ancestors = new Set<object>()): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || ancestors.has(value)) return false;
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype || Object.getOwnPropertySymbols(value).length > 0 || Object.getOwnPropertyNames(value).length !== value.length + 1) return false;
      ancestors.add(value);
      const valid = value.every((item, index) => Object.hasOwn(value, index) && isJsonValue(item, ancestors));
      ancestors.delete(value);
      return valid;
    }
    if (Object.getPrototypeOf(value) !== Object.prototype || Object.getOwnPropertySymbols(value).length > 0) return false;
    ancestors.add(value);
    const valid = Reflect.ownKeys(value).every((key) => {
      if (typeof key !== "string") return false;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return !!descriptor?.enumerable && "value" in descriptor && isJsonValue(descriptor.value, ancestors);
    });
    ancestors.delete(value);
    return valid;
  } catch {
    ancestors.delete(value);
    return false;
  }
}

/** Exact gesture payload shared with the revisioned authoring transport. */
export function validTableHighlightCommandV2(value: unknown): value is TableHighlightCommandV2 {
  if (!plainObject(value) ||
      !exactKeys(value, ["kind", "rowId", "overlayId", "expectedRowVersion", "expectedOverlayVersion", "edit"]) ||
      value.kind !== "edit_table_highlights" ||
      typeof value.rowId !== "string" || !value.rowId ||
      typeof value.overlayId !== "string" || !value.overlayId ||
      typeof value.expectedRowVersion !== "number" || !Number.isSafeInteger(value.expectedRowVersion) || value.expectedRowVersion < 1 ||
      typeof value.expectedOverlayVersion !== "number" || !Number.isSafeInteger(value.expectedOverlayVersion) || value.expectedOverlayVersion < 1 ||
      !plainObject(value.edit) || !isJsonValue(value)) return false;
  const edit = value.edit;
  if (edit.kind === "set_rows") {
    if (!exactKeys(edit, ["kind", "rows"]) || !Array.isArray(edit.rows)) return false;
    const rows = edit.rows;
    // Require actual JSON array entries, not holes or accessor properties.
    for (let index = 0; index < rows.length; index++) {
      const entry = Object.getOwnPropertyDescriptor(rows, String(index));
      if (!entry?.enumerable || !("value" in entry) || typeof entry.value !== "number" ||
          !Number.isSafeInteger(entry.value) || entry.value < 1) return false;
    }
    return new Set(rows).size === rows.length;
  }
  if (edit.kind === "set_word") {
    return exactKeys(edit, ["kind", "tokenId"]) && typeof edit.tokenId === "string" && edit.tokenId.length > 0;
  }
  return edit.kind === "clear_word" && exactKeys(edit, ["kind"]);
}

export function validYouTubePresentationCommandV2(value: unknown): value is YouTubePresentationCommandV2 {
  const version = (v: unknown): boolean => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
  if (!plainObject(value) || !exactKeys(value, ["kind", "rowId", "payloadId", "expectedRowVersion",
    "expectedSequenceVersion", "expectedSlotVersion", "edit"]) ||
    value.kind !== "edit_youtube_presentation" ||
    typeof value.rowId !== "string" || !value.rowId ||
    typeof value.payloadId !== "string" || !value.payloadId ||
    !version(value.expectedRowVersion) ||
    !(value.expectedSequenceVersion === null || version(value.expectedSequenceVersion)) ||
    !(value.expectedSlotVersion === null || version(value.expectedSlotVersion)) ||
    !plainObject(value.edit)) return false;
  const edit = value.edit;
  if (edit.kind === "set_enabled") return exactKeys(edit, ["kind", "enabled"]) &&
    typeof edit.enabled === "boolean" && isJsonValue(value);
  if (edit.kind === "set_player") {
    const { rect } = edit;
    return exactKeys(edit, ["kind", "rect"]) && (rect === null || plainObject(rect) &&
      exactKeys(rect, ["x", "y", "width", "height"]) && Object.values(rect).every(Number.isFinite)) && isJsonValue(value);
  }
  return (edit.kind === "set_authored" || edit.kind === "set_narration_authored") && exactKeys(edit, ["kind", "frames", "groups"]) &&
    Array.isArray(edit.frames) && edit.frames.length <= 500 &&
    Array.isArray(edit.groups) && edit.groups.length <= 500 &&
    edit.groups.every(group => plainObject(group) && Array.isArray(group.boxes) && group.boxes.length <= 100) &&
    isJsonValue(value);
}

function rowPayload(value: unknown): value is Row {
  return plainObject(value) && isJsonValue(value) && typeof value.id === "string" && value.id.length > 0 &&
    ["narration", "direction", "visual_only", "note_draft"].includes(String(value.type));
}

function rowGapPayload(value: unknown): value is RowGapV2 {
  return plainObject(value) && exactKeys(value, ["sectionId", "afterRowId", "beforeRowId"]) &&
    (value.sectionId === null || typeof value.sectionId === "string") &&
    (value.afterRowId === null || typeof value.afterRowId === "string") &&
    (value.beforeRowId === null || typeof value.beforeRowId === "string");
}

function stashReturnDestinationPayload(value: unknown): value is StashReturnDestinationV2 {
  return plainObject(value) && exactKeys(value, ["sectionId", "parentRowId", "afterRowId", "beforeRowId"]) &&
    (value.parentRowId === null || typeof value.parentRowId === "string" && value.parentRowId.length > 0) &&
    (value.sectionId === null || typeof value.sectionId === "string") &&
    (value.afterRowId === null || typeof value.afterRowId === "string") &&
    (value.beforeRowId === null || typeof value.beforeRowId === "string");
}

function rowIdsPayload(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  try {
    if (Object.getPrototypeOf(value) !== Array.prototype || Object.getOwnPropertySymbols(value).length > 0 || Object.getOwnPropertyNames(value).length !== value.length + 1) return false;
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor?.enumerable || !("value" in descriptor) || typeof descriptor.value !== "string" || descriptor.value.length === 0) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function isStageDirectionKind(kind: unknown): kind is StageDirectionEditCommandV2["kind"] {
  return kind === "make_stage_direction" || kind === "make_spoken" || kind === "delete_direction_delimiter";
}

function validStageDirectionCommand(value: unknown): value is StageDirectionEditCommandV2 {
  if (!plainObject(value) || typeof value.blockId !== "string" || value.blockId.length === 0) return false;
  if (value.kind === "delete_direction_delimiter") return exactKeys(value, ["kind", "blockId", "offset"]) && Number.isSafeInteger(value.offset);
  return (value.kind === "make_stage_direction" || value.kind === "make_spoken") &&
    exactKeys(value, ["kind", "blockId", "startOffset", "endOffset"]) &&
    Number.isSafeInteger(value.startOffset) && Number.isSafeInteger(value.endOffset);
}

function validAuthoredRowCommand(value: unknown): boolean {
  try {
    if (!plainObject(value)) return false;
    if (value.kind === "edit_narration_text") {
      return isJsonValue(value) && exactKeys(value, ["kind", "rowId", "startOffset", "endOffset", "insertedText", "editId"]) &&
        typeof value.rowId === "string" && value.rowId.length > 0 &&
        typeof value.editId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value.editId) &&
        Number.isSafeInteger(value.startOffset) && Number.isSafeInteger(value.endOffset) &&
        typeof value.insertedText === "string";
    }
    if (value.kind === "edit_row") {
      return exactKeys(value, ["kind", "rowId", "row"]) && typeof value.rowId === "string" && value.rowId.length > 0 &&
        rowPayload(value.row) && value.row.id === value.rowId;
    }
    if (value.kind === "create_row") {
      return exactKeys(value, ["kind", "row", "destination"]) && rowPayload(value.row) &&
        !hasPresenterChoicesV2(value.row) && !Object.hasOwn(value.row, "stashOrigin") && !Object.hasOwn(value.row, "stashChecklist") &&
        !Object.hasOwn(value.row, "clearedNarration") && rowGapPayload(value.destination);
    }
    if (value.kind === "delete_rows") {
      const branch = value.stashBranch;
      return exactKeys(value, Object.hasOwn(value, "stashBranch") ? ["kind", "rowIds", "stashBranch"] : ["kind", "rowIds"]) &&
        (!Object.hasOwn(value, "stashBranch") || plainObject(branch) && exactKeys(branch, ["attachedClipIds"]) && rowIdsPayload(branch.attachedClipIds)) &&
        rowIdsPayload(value.rowIds) && value.rowIds.length > 0 && new Set(value.rowIds).size === value.rowIds.length;
    }
    return false;
  } catch {
    return false;
  }
}

const uuid = (item: unknown): item is string => typeof item === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(item);

/** Reserve all document UUID values, including IDs in media, Stash and extras. */
function documentUuids(value: unknown, result = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    if (uuid(value)) result.add(value.toLowerCase());
  } else if (value && typeof value === "object") {
    for (const child of Object.values(value)) documentUuids(child, result);
  }
  return result;
}

export function validTransitionCommand(value: unknown): boolean {
  if (!plainObject(value) || !isJsonValue(value) ||
      (value.kind !== "add_row_transition" && value.kind !== "edit_row_transition" && value.kind !== "remove_row_transition")) return false;
  const keys = ["kind", "transitionId", "toRowId", "expectedToVersion"];
  const hasFrom = Object.hasOwn(value, "fromRowId");
  if (hasFrom) keys.push("fromRowId", "expectedFromVersion");
  if (value.kind === "add_row_transition" && Object.hasOwn(value, "choice")) {
    keys.push("choice");
    if (!validTransitionChoice(value.choice)) return false;
  }
  if (value.kind === "edit_row_transition") {
    keys.push("settings");
    const settings = value.settings;
    if (!plainObject(settings) || !exactKeys(settings, ["durationFrames", "alignment"]) ||
        typeof settings.durationFrames !== "number" || !Number.isSafeInteger(settings.durationFrames) ||
        (settings.alignment !== "left" && settings.alignment !== "center" && settings.alignment !== "right")) return false;
  }
  const version = (item: unknown): boolean => typeof item === "number" && Number.isSafeInteger(item) && item > 0;
  return exactKeys(value, keys) && uuid(value.transitionId) && uuid(value.toRowId) &&
    version(value.expectedToVersion) && (!hasFrom || uuid(value.fromRowId) && version(value.expectedFromVersion));
}

function validMenuId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 100 && /^resolve\/(?:native\/simple|fusion\/transition)\/[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value);
}
function validMenuList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(validMenuId) && new Set(value).size === value.length;
}
function validTransitionChoice(value: unknown): value is TransitionChoiceV2 {
  if (!plainObject(value) || !exactKeys(value, ["menuId", "settings"]) || !validMenuId(value.menuId) ||
      !plainObject(value.settings)) return false;
  const settings = value.settings;
  return exactKeys(settings, ["durationFrames", "alignment", ...(Object.hasOwn(settings, "angle") ? ["angle"] : [])]) &&
    typeof settings.durationFrames === "number" && Number.isSafeInteger(settings.durationFrames) &&
    settings.durationFrames > 0 && settings.durationFrames % 2 === 0 &&
    (settings.alignment === "left" || settings.alignment === "center" || settings.alignment === "right") &&
    (!Object.hasOwn(settings, "angle") || settings.angle === 180);
}
export function validTransitionMenuCommand(value: unknown): value is TransitionMenuCommandV2 {
  if (!plainObject(value) || !isJsonValue(value) || value.kind !== "set_transition_menu" ||
      !exactKeys(value, ["kind", "expectedMenu", "menu", "removals"]) ||
      !validMenuList(value.expectedMenu) || !validMenuList(value.menu) || !Array.isArray(value.removals)) return false;
  const version = (v: unknown) => v === null || typeof v === "number" && Number.isSafeInteger(v) && v > 0;
  return value.removals.length <= 1 && value.removals.every((removal: unknown) => plainObject(removal) &&
    exactKeys(removal, ["menuId", "expectedUses", "actions"]) && validMenuId(removal.menuId) &&
    Array.isArray(removal.expectedUses) && removal.expectedUses.every((snapshot: unknown) => {
      if (!plainObject(snapshot) || !exactKeys(snapshot, ["intent", "fromVersion", "toVersion"]) ||
          !version(snapshot.fromVersion) || !version(snapshot.toVersion) || !plainObject(snapshot.intent)) return false;
      const intent = snapshot.intent;
      return exactKeys(intent, ["id", "toRowId", "effect", "settings", "state", ...(Object.hasOwn(intent, "fromRowId") ? ["fromRowId"] : [])]) &&
        uuid(intent.id) && uuid(intent.toRowId) && (!Object.hasOwn(intent, "fromRowId") || uuid(intent.fromRowId)) &&
        typeof intent.effect === "string" && plainObject(intent.settings) && (intent.state === "active" || intent.state === "needs_review");
    }) && Array.isArray(removal.actions) && removal.actions.every((action: unknown) => {
      if (!plainObject(action) || !uuid(action.transitionId)) return false;
      return action.kind === "cut" ? exactKeys(action, ["kind", "transitionId"]) :
        action.kind === "replace" && exactKeys(action, ["kind", "transitionId", "menuId", "settings"]) &&
        validTransitionChoice({ menuId: action.menuId, settings: action.settings });
    }));
}

/** Exact divider rules for ordinary edits. The narrow reviewed fallback lets
 * an exact saved needs-review occurrence be removed wherever its rows now are
 * (Draft, Stash, or split between them); its row versions are still checked. */
function currentTransitionDivider(document: ScriptDocumentV2, fromRowId: string | undefined,
  toRowId: string, reviewed: boolean) {
  const blocks = document.activeDraft.blocks;
  const find = (id: string) => blocks.find((block): block is Row => block.type !== "section" && block.id === id) ??
    (reviewed ? stashRowById(document, id) : undefined);
  const from = fromRowId === undefined ? undefined : find(fromRowId);
  const to = find(toRowId);
  return rowTransitionDividerV2(blocks, fromRowId, toRowId) ??
    (reviewed && to && (fromRowId === undefined || from) ? { from, to } : null);
}

function exactTransitionIndex(transitions: readonly TransitionIntent[], id: string, fromRowId: string | undefined, toRowId: string) {
  return transitions.findIndex(intent => intent.id === id && intent.fromRowId === fromRowId && intent.toRowId === toRowId);
}

function matchesTransitionUses(current: TransitionUseSnapshotV2[], expected: TransitionUseSnapshotV2[]) {
  const byId = new Map(current.map(item => [item.intent.id, item]));
  return current.length === expected.length && byId.size === current.length &&
    new Set(expected.map(item => item.intent.id)).size === expected.length &&
    expected.every(item => sameAuthoringJsonV2(byId.get(item.intent.id), item));
}

function applyTransitionMenu(document: ScriptDocumentV2, working: ScriptDocumentV2,
  command: TransitionMenuCommandV2, trusted?: TrustedTransitionMenuV2): RowEditResultV2 | null {
  const fail = (code: string, message: string) => refused(document, code, message);
  const deferred = trusted?.authoringWithoutTarget === true && trusted.target === undefined;
  const before = transitionMenuIdsV2(document.scriptSettings);
  if (!sameTransitionMenuOrderV2(before, command.expectedMenu)) return fail("ROW_TRANSITION_STALE", "The saved transition menu changed. Review it again.");
  const removed = before.filter(id => !command.menu.includes(id));
  const removalIds = command.removals.map(removal => removal.menuId);
  if (removed.length > 1 || removalIds.length !== removed.length || !removed.every(id => removalIds.includes(id)) ||
      removed.length > 0 && !sameTransitionMenuOrderV2(before.filter(id => !removed.includes(id)), command.menu)) return fail("ROW_COMMAND_INVALID", "Confirm one removed entry without unrelated menu changes.");
  for (const id of command.menu.filter(id => !before.includes(id))) {
    const availability = transitionMenuAvailabilityV2(id, trusted?.target, deferred);
    if (!availability.available) return fail("ROW_TRANSITION_UNAVAILABLE", availability.reason);
  }
  const choices: { transitionId: string; choice: TransitionChoiceV2 }[] = [];
  for (const removal of command.removals) {
    const snapshots = transitionUseSnapshotsV2(document, removal.menuId);
    if (!matchesTransitionUses(snapshots, removal.expectedUses)) return fail("ROW_TRANSITION_STALE", "Saved transition uses or neighboring row versions changed. Review them again.");
    if (new Set(removal.actions.map(action => action.transitionId)).size !== removal.actions.length) {
      return fail("ROW_COMMAND_INVALID", "Select each occurrence at most once.");
    }
    for (const action of removal.actions) {
      const snapshot = snapshots.find(item => item.intent.id === action.transitionId);
      if (!snapshot) return fail("ROW_TRANSITION_STALE", "Choose only a confirmed occurrence of the removed entry.");
      const { intent } = snapshot;
      // Cut removes only the exact confirmed occurrence: the complete use
      // snapshot (intent and both row versions) was checked above, wherever
      // its rows now are (Draft, Stash or split). A replacement still
      // requires an active occurrence at the current Draft divider.
      const divider = action.kind === "replace"
        ? currentTransitionDivider(document, intent.fromRowId, intent.toRowId, false) : null;
      if (action.kind === "replace" && (!divider || intent.state !== "active")) return fail("ROW_TRANSITION_PAIR_INVALID", "Keep parked or reviewed occurrences unless they can be safely changed at the exact saved divider.");
      const index = exactTransitionIndex(working.rowTransitions ?? [], intent.id, intent.fromRowId, intent.toRowId);
      if (index < 0) return fail("ROW_TRANSITION_STALE", "The selected occurrence is no longer saved.");
      if (action.kind === "cut") working.rowTransitions!.splice(index, 1);
      else {
        const descriptor = transitionMenuDescriptorV2(action.menuId);
        if (!command.menu.includes(action.menuId) || !descriptor) return fail("ROW_TRANSITION_UNAVAILABLE", "Choose a verified replacement in the proposed menu.");
        if (!divider || !authoringTransitionDividerShapeV2(divider, descriptor.effect, deferred)) {
          return fail("ROW_TRANSITION_INELIGIBLE", "Each row at this divider needs one full-row muted video clip.");
        }
        const availability = transitionMenuRequestAvailabilityV2(action.menuId, trusted?.target, {
          placement: intent.fromRowId === undefined ? "opening" : "adjacent", ...action.settings,
        }, [], false, deferred);
        if (!availability.available) return fail("ROW_TRANSITION_UNAVAILABLE", availability.reason);
        working.rowTransitions![index] = { ...intent, effect: descriptor.effect, settings: { ...action.settings } };
        choices.push({ transitionId: intent.id, choice: { menuId: action.menuId, settings: action.settings } });
      }
    }
  }
  if (working.rowTransitions?.length === 0 && document.rowTransitions?.length) delete working.rowTransitions;
  if (sameTransitionMenuOrderV2(before, command.menu)) return fail("ROW_EDIT_NO_CHANGE", "The transition menu is unchanged.");
  working.scriptSettings = { ...working.scriptSettings, transitionMenu: [...command.menu] };
  if (choices.length && !deferred) {
    const result = trusted?.validateCandidate(document, working, choices);
    if (!result?.ok) return fail("ROW_TRANSITION_UNAVAILABLE", result?.reason ?? "Qualified transition evidence is unavailable.");
  }
  return null;
}

function validVisualOnlyCommand(value: unknown): boolean {
  if (!plainObject(value) || !isJsonValue(value)) return false;
  if (value.kind === "create_row_audio_span") {
    const source = value.source;
    const pins = ["from", "through"].filter((key) => Object.hasOwn(value, key));
    const hasLevelRole = Object.hasOwn(value, "startingLevelRole");
    return exactKeys(value, ["kind", "cueId", "rowId", "expectedRowVersion", "source", ...pins,
      ...(hasLevelRole ? ["startingLevelRole"] : [])]) &&
      (!hasLevelRole || typeof value.startingLevelRole === "string" && Object.hasOwn(ROW_AUDIO_NOMINAL_GAIN_DB, value.startingLevelRole)) &&
      (pins.length === 0 || pins.length === 2 && pins.every((key) => plainObject(value[key]))) &&
      uuid(value.cueId) && uuid(value.rowId) &&
      Number.isSafeInteger(value.expectedRowVersion) && (value.expectedRowVersion as number) > 0 &&
      plainObject(source) && exactKeys(source, ["mediaReferenceId", "artifactId", "artifactVersion", "contentHash",
        ...(Object.hasOwn(source, "researchSelection") ? ["researchSelection"] : [])]) &&
      uuid(source.mediaReferenceId) && uuid(source.artifactId) &&
      Number.isSafeInteger(source.artifactVersion) && (source.artifactVersion as number) > 0 &&
      typeof source.contentHash === "string" && /^sha256:[a-f0-9]{64}$/u.test(source.contentHash);
  }
  if (value.kind === "delete_row_audio_span") {
    return exactKeys(value, ["kind", "cueId"]) && typeof value.cueId === "string" && value.cueId.length > 0;
  }
  if (value.kind === "move_wordless_visual") {
    const optional = ["destinationSlotId", "replacementPayloadId", "expectedDestinationSequenceVersion"]
      .filter((key) => Object.hasOwn(value, key));
    return exactKeys(value, ["kind", "sourceRowId", "payloadId", "destinationRowId", ...optional]) &&
      uuid(value.sourceRowId) && uuid(value.payloadId) && uuid(value.destinationRowId) &&
      (!Object.hasOwn(value, "destinationSlotId") || uuid(value.destinationSlotId)) &&
      (!Object.hasOwn(value, "replacementPayloadId") || uuid(value.replacementPayloadId)) &&
      (!Object.hasOwn(value, "expectedDestinationSequenceVersion") ||
        Number.isSafeInteger(value.expectedDestinationSequenceVersion) && (value.expectedDestinationSequenceVersion as number) >= 0);
  }
  if (value.kind === "add_visual_to_wordless_row") {
    return exactKeys(value, ["kind", "rowId", "payloadId", "slotId", "visualType"]) &&
      uuid(value.rowId) && uuid(value.payloadId) && uuid(value.slotId) &&
      (value.visualType === "onscreen_placeholder" || value.visualType === "need_to_find" || value.visualType === "wall_of_text" || value.visualType === "web_capture");
  }
  if (value.kind === "set_wall_of_text_copy") {
    return exactKeys(value, ["kind", "rowId", "payloadId", "text"]) &&
      uuid(value.rowId) && uuid(value.payloadId) && typeof value.text === "string";
  }
  if (typeof value.rowId !== "string" || value.rowId.length === 0) return false;
  if (value.kind === "reorder_visual_only") {
    return exactKeys(value, ["kind", "rowId", "payloadIds"]) && rowIdsPayload(value.payloadIds) &&
      value.payloadIds.length > 1 && new Set(value.payloadIds).size === value.payloadIds.length;
  }
  if (value.kind === "set_visual_only_hold") {
    return exactKeys(value, ["kind", "rowId", "payloadId", "holdSeconds"]) &&
      typeof value.payloadId === "string" && value.payloadId.length > 0 && typeof value.holdSeconds === "number";
  }
  if (value.kind === "set_visual_only_audio_match") {
    return exactKeys(value, ["kind", "rowId", "payloadId", "cueId"]) &&
      typeof value.payloadId === "string" && value.payloadId.length > 0 &&
      (value.cueId === null || typeof value.cueId === "string" && value.cueId.length > 0);
  }
  return false;
}

function validRenameVisualPlacementCommand(value: unknown): boolean {
  return plainObject(value) && isJsonValue(value) &&
    exactKeys(value, ["kind", "rowId", "payloadId", "name"]) &&
    value.kind === "rename_visual_placement" &&
    typeof value.rowId === "string" && value.rowId.length > 0 &&
    typeof value.payloadId === "string" && value.payloadId.length > 0 &&
    typeof value.name === "string";
}

/** Locate one saved placement by payload identity, including waiting and wordless visuals. */
function rowVisualPlacements(row: NarrationBlockV2 | VisualOnlyBlockV2): Array<NarratedVisualPayloadV2 | VisualOnlyBlockV2["payload"]> {
  if (row.type === "visual_only") {
    return [row.payload, ...(row.additionalVisuals ?? []).map((visual) => visual.payload)];
  }
  return [
    ...(row.primaryVisualSequence?.slots ?? []).flatMap((slot) =>
      slot.kind === "content" && slot.payload.kind === "visual" ? [slot.payload] : []),
    ...(row.unattachedVisuals ?? []).map((visual) => visual.payload),
  ];
}

/** Active editable occurrences only. An attached clip is owned inside its
 * note, never by the derived primary mirror. Waiting/overlay/Stash work is
 * retained but not an editable presentation target. Neither is a clip without
 * transcript evidence: a presentation needs its YouTube identity. */
export function findYouTubePresentationOwnerV2(document: ScriptDocumentV2, rowId: string, payloadId: string) {
  const row = document.activeDraft.blocks.find(block => block.id === rowId);
  if (!row || row.type === "section") return undefined;
  if (row.type === "visual_only") {
    const matches = [row, ...(row.additionalVisuals ?? [])].filter(visual => visual.payload.payloadId === payloadId);
    const visual = matches.length === 1 ? matches[0] : undefined;
    const researchClip = transcriptResearchClipV2(visual?.researchClip);
    if (!visual || !researchClip) return undefined;
    return { row, payload: visual.payload, researchClip, frameBinding: visual.frameBinding,
      selectedSourceRange: visual.visualOnlyTiming.selectedSourceRange, sequence: undefined, slot: undefined };
  }
  if (row.type !== "narration" || row.state !== "active" || row.attachedFootage || !row.primaryVisualSequence) return undefined;
  const sequence = row.primaryVisualSequence;
  const matches = sequence.slots.filter(slot => slot.kind === "content" &&
    slot.payload.kind === "visual" && slot.payload.payloadId === payloadId);
  const slot = matches.length === 1 ? matches[0] : undefined;
  if (slot?.kind !== "content" || slot.payload.kind !== "visual") return undefined;
  const researchClip = transcriptResearchClipV2(slot.payload.researchClip);
  if (!researchClip) return undefined;
  const payload = slot.payload;
  return { row, payload, researchClip, frameBinding: payload.frameBinding,
    selectedSourceRange: payload.selectedSourceRange, sequence, slot };
}

function draftSectionKind(kind: unknown): kind is "create_section" | "rename_section" | "delete_section_break" {
  return kind === "create_section" || kind === "rename_section" || kind === "delete_section_break";
}

/** Strict JSON command boundary; section IDs follow the document's UUID identity contract. */
function validDraftSectionCommand(value: unknown): boolean {
  if (!plainObject(value) || !isJsonValue(value) || typeof value.sectionId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.sectionId)) return false;
  if (value.kind === "delete_section_break") return exactKeys(value, ["kind", "sectionId"]);
  if (value.kind !== "create_section" && value.kind !== "rename_section") return false;
  if (typeof value.title !== "string" || value.title.trim().length === 0) return false;
  return value.kind === "create_section"
    ? exactKeys(value, ["kind", "sectionId", "title", "destination"]) && rowGapPayload(value.destination)
    : exactKeys(value, ["kind", "sectionId", "title"]);
}

/** Section organization commands must be exact plain JSON with a section UUID. */
function validStashSectionChangeCommand(value: unknown): boolean {
  if (!plainObject(value) || !isJsonValue(value) || typeof value.sectionId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.sectionId)) return false;
  if (value.kind === "delete_stash_section") return exactKeys(value, ["kind", "sectionId"]);
  return value.kind === "rename_stash_section" && exactKeys(value, ["kind", "sectionId", "title"]) &&
    typeof value.title === "string" && value.title.trim().length > 0;
}

function validAttachmentCommand(value: unknown): boolean {
  if (!plainObject(value) || typeof value.kind !== "string") return false;
  if (value.kind === "trim_research_clip") {
    const selector = Object.hasOwn(value, "payloadId") ? "payloadId" : "clipRowId";
    const keys = ["kind", selector, "edge"];
    const id = value[selector];
    return typeof id === "string" && id.length > 0 &&
      (value.edge === "clear_out" || value.edge === "reset" ? exactKeys(value, keys) :
        value.edge === "range" ?
          exactKeys(value, [...keys, "startFrame", "endFrame"]) &&
          Number.isSafeInteger(value.startFrame) && (value.startFrame as number) >= 0 &&
          Number.isSafeInteger(value.endFrame) && (value.endFrame as number) >= 0 :
        (value.edge === "in" || value.edge === "out") &&
        exactKeys(value, [...keys, "frame"]) &&
        Number.isSafeInteger(value.frame) && (value.frame as number) >= 0);
  }
  if (typeof value.noteRowId !== "string" || value.noteRowId.length === 0) return false;
  switch (value.kind) {
    case "place_attached_footage":
      return exactKeys(value, ["kind", "noteRowId", "destination"]) && rowGapPayload(value.destination);
    case "attach_stash_footage":
      return exactKeys(value, ["kind", "noteRowId", "clipRowId"]) && typeof value.clipRowId === "string" && value.clipRowId.length > 0;
    case "replace_stash_footage":
      return exactKeys(value, ["kind", "noteRowId", "clipRowId", "releasedBundleId"]) &&
        typeof value.clipRowId === "string" && value.clipRowId.length > 0 &&
        typeof value.releasedBundleId === "string" && value.releasedBundleId.length > 0;
    case "detach_stash_footage":
      return exactKeys(value, ["kind", "noteRowId", "bundleId", ...(Object.hasOwn(value, "destination") ? ["destination"] : [])]) &&
        typeof value.bundleId === "string" && value.bundleId.length > 0 &&
        (!Object.hasOwn(value, "destination") || stashReturnDestinationPayload(value.destination));
    case "cleanup_blank_stash_note":
      return exactKeys(value, ["kind", "noteRowId", "clipBundleId", ...(Object.hasOwn(value, "clearText") ? ["clearText"] : [])]) &&
        (!Object.hasOwn(value, "clearText") || value.clearText === true) &&
        typeof value.clipBundleId === "string" && value.clipBundleId.length > 0;
    default: return false;
  }
}

function attachmentKind(kind: unknown): boolean {
  return kind === "attach_stash_footage" || kind === "replace_stash_footage" ||
    kind === "detach_stash_footage" || kind === "cleanup_blank_stash_note" ||
    kind === "trim_research_clip" || kind === "place_attached_footage";
}

function groupKind(kind: unknown): kind is StashGroupCommandV2["kind"] {
  return ["stash_group_rows", "group_stash_rows", "move_stash_group", "ungroup_stash_group", "delete_stash_group", "place_stash_group", "save_stash_group"].includes(String(kind));
}

function validGroupCommand(value: unknown): boolean {
  if (!plainObject(value) || !groupKind(value.kind) || !isJsonValue(value) ||
    typeof value.groupId !== "string" || value.groupId.length === 0) return false;
  const location = (): boolean =>
    (value.sectionId === null || typeof value.sectionId === "string") &&
    (value.parentRowId === null || typeof value.parentRowId === "string") &&
    (value.afterRowId === null || typeof value.afterRowId === "string");
  const metadata = (): boolean =>
    (value.createdBy === undefined || typeof value.createdBy === "string") &&
    (value.createdAt === undefined || typeof value.createdAt === "string");
  const created = (): boolean => {
    const keys = ["kind", "groupId", "rowIds", ...(value.kind === "stash_group_rows" ? ["bundleId", "sectionId", "parentRowId", "afterRowId"] : []),
      ...(Object.hasOwn(value, "createdBy") ? ["createdBy"] : []), ...(Object.hasOwn(value, "createdAt") ? ["createdAt"] : [])];
    return exactKeys(value, keys) && rowIdsPayload(value.rowIds) && value.rowIds.length >= 2 &&
      new Set(value.rowIds).size === value.rowIds.length && metadata();
  };
  switch (value.kind) {
    case "save_stash_group":
      return exactKeys(value, ["kind", "groupId", "expectedRevision", "expectedRowIds", "members"]) &&
        Number.isSafeInteger(value.expectedRevision) && (value.expectedRevision as number) >= 0 &&
        rowIdsPayload(value.expectedRowIds) && value.expectedRowIds.length >= 2 &&
        new Set(value.expectedRowIds).size === value.expectedRowIds.length &&
        Array.isArray(value.members) && value.members.every(rowPayload) &&
        new Set(value.members.map((row) => row.id)).size === value.members.length;
    case "stash_group_rows": return created() && typeof value.bundleId === "string" && value.bundleId.length > 0 && location();
    case "group_stash_rows": return created();
    case "move_stash_group": return exactKeys(value, ["kind", "groupId", "sectionId", "parentRowId", "afterRowId"]) && location();
    case "place_stash_group": return exactKeys(value, ["kind", "groupId", "destination"]) && rowGapPayload(value.destination);
    default: return exactKeys(value, ["kind", "groupId"]);
  }
}

/** Shared exact command gate for direct edits and serialized Sorting trials. */
export function isStashGroupCommandV2(value: unknown): value is StashGroupCommandV2 {
  return validGroupCommand(value);
}

/** Range selection clamps to the anchor's section, in document order. */
export function selectRowRangeV2(document: ScriptDocumentV2, anchorRowId: string, focusRowId: string): { rowIds: string[]; boundaryReached: boolean; diagnostics: AuthoringDiagnosticV2[] } {
  const blocks = document.activeDraft.blocks;
  const section = sections(blocks).find((part) => part.rows.some((row) => row.id === anchorRowId));
  const focusIndex = blocks.findIndex((block) => block.id === focusRowId && block.type !== "section");
  if (!section || focusIndex < 0) return { rowIds: [], boundaryReached: false, diagnostics: [diagnostic("ROW_SELECTION_INVALID", "Select existing rows, rather than section headings.")] };
  const anchor = blocks.findIndex((block) => block.id === anchorRowId);
  const focus = Math.max(section.start, Math.min(section.end - 1, focusIndex));
  return { rowIds: blocks.slice(Math.min(anchor, focus), Math.max(anchor, focus) + 1).map((row) => row.id), boundaryReached: focus !== focusIndex, diagnostics: [] };
}

function selectedRows(blocks: Block[], ids: string[]): Row[] | null {
  if (!Array.isArray(ids) || ids.length === 0 || new Set(ids).size !== ids.length) return null;
  const section = sections(blocks).find((part) => part.rows.some((row) => row.id === ids[0]));
  const index = section?.rows.findIndex((row) => row.id === ids[0]) ?? -1;
  const rows = section?.rows.slice(index, index + ids.length);
  return rows?.length === ids.length && rows.every((row, i) => row.id === ids[i]) ? rows : null;
}

function gapIndex(blocks: Block[], gap: RowGapV2): number | null {
  if (!gap) return null;
  const section = sections(blocks).find((part) => part.id === gap.sectionId);
  if (!section) return null;
  for (let index = 0; index <= section.rows.length; index++) {
    if ((section.rows[index - 1]?.id ?? null) === gap.afterRowId && (section.rows[index]?.id ?? null) === gap.beforeRowId) return section.start + index;
  }
  return null;
}

/** Resolve only supported anchor fields, never quoted text or proximity. */
function supportingRows(item: SupportingItemV2, blocks: Block[], ignoreHistoricalPlacement = false): Set<string> {
  const result = new Set<string>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (["blockId", "beforeBlockId", "afterBlockId"].includes(key) && typeof child === "string") result.add(child);
      else if (key === "eventId" && typeof child === "string") {
        const owner = blocks.find((block) => block.type === "narration" && block.overlayEvents.some((event) => event.id === child));
        if (owner) result.add(owner.id);
        else result.add(child); // Unknown anchors cannot be silently carried as row-local.
      } else visit(child);
    }
  };
  if (!ignoreHistoricalPlacement || item.placement.kind !== "unplaced") visit(item.placement);
  visit(item.displayAttachment);
  return result;
}

/** Only these Draft placements have the explicit recoverable-anchor policy. */
function recoverableSupportingPlacement(item: SupportingItemV2): boolean {
  return ((item.role === "editor_note" || item.role === "citation") && item.placement.kind === "point") ||
    (item.role === "citation" && item.placement.kind === "range");
}

/** Preserve the exact original placement as evidence, not as a live display anchor. */
function unplaceSupportingItem(item: SupportingItemV2, reason: string): AuthoringDiagnosticV2 | null {
  const placement = item.placement;
  if (!recoverableSupportingPlacement(item) || (placement.kind !== "point" && placement.kind !== "range")) return null;
  if (!Number.isSafeInteger(item.version) || item.version === Number.MAX_SAFE_INTEGER) {
    return diagnostic("ROW_CONTENT_INVALID", "The supporting item version cannot advance safely.");
  }
  item.placement = {
    kind: "unplaced", reason, sourceOrderKey: item.orderKey,
    priorAnchor: structuredClone(placement.kind === "point" ? placement.anchor : placement.range),
  };
  delete item.displayAttachment;
  item.version += 1;
  return null;
}

function isDraftSupportingCommand(command: RowEditCommandV2): command is DraftSupportingItemCommandV2 {
  return command.kind === "create_draft_supporting_item" || command.kind === "edit_draft_supporting_item" ||
    command.kind === "reattach_draft_supporting_item" || command.kind === "unplace_draft_supporting_item" ||
    command.kind === "dismiss_draft_supporting_item";
}

function nonblankSupportingText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validDraftSupportingCommand(value: unknown): boolean {
  if (!plainObject(value) || !isJsonValue(value) || !uuid(value.itemId)) return false;
  if (value.kind === "create_draft_supporting_item") {
    return exactKeys(value, ["kind", "itemId", "role", "orderKey", "content", "placement"]) &&
      (value.role === "editor_note" || value.role === "citation") &&
      nonblankSupportingText(value.orderKey) && nonblankSupportingText(value.content) &&
      plainObject(value.placement) &&
      (value.placement.kind === "point" || value.role === "citation" && value.placement.kind === "range" ||
        value.placement.kind === "unplaced" && exactKeys(value.placement, ["kind", "reason"]) &&
        nonblankSupportingText(value.placement.reason));
  }
  if (typeof value.expectedItemVersion !== "number" || !Number.isSafeInteger(value.expectedItemVersion) ||
      value.expectedItemVersion < 1) return false;
  const keys = ["kind", "itemId", "expectedItemVersion"];
  switch (value.kind) {
    case "edit_draft_supporting_item":
      return exactKeys(value, [...keys, "content"]) && nonblankSupportingText(value.content);
    case "reattach_draft_supporting_item":
      return exactKeys(value, [...keys, "placement"]) && plainObject(value.placement) &&
        (value.placement.kind === "point" || value.placement.kind === "range");
    case "unplace_draft_supporting_item":
      return exactKeys(value, [...keys, "reason"]) && nonblankSupportingText(value.reason);
    case "dismiss_draft_supporting_item":
      return exactKeys(value, keys);
    default:
      return false;
  }
}

/** A new attachment must cite the current row version as well as exact token evidence. */
function freshSupportingAnchorVersion(item: SupportingItemV2, document: ScriptDocumentV2): boolean {
  const placement = item.placement;
  const evidence = placement.kind === "range" ? placement.range :
    placement.kind === "point" && (placement.anchor.kind === "word" || placement.anchor.kind === "audible_word_end")
      ? placement.anchor.anchor : null;
  return !evidence || document.activeDraft.blocks.some((row) =>
    row.id === evidence.blockId && row.version === evidence.anchorVersion);
}

/** Only this Draft item changes. The shared document revision guard runs before this helper. */
function editDraftSupportingItem(
  document: ScriptDocumentV2, expectedRevision: number, command: DraftSupportingItemCommandV2,
): RowEditResultV2 {
  const fail = (message: string) => refused(document, "ROW_CONTENT_INVALID", message);
  const working = structuredClone(document);
  const items = working.activeDraft.supportingItems;
  let item: SupportingItemV2;
  if (command.kind === "create_draft_supporting_item") {
    if (documentUuids(document).has(command.itemId.toLowerCase())) return fail("Choose an unused supporting item ID.");
    item = {
      id: command.itemId, version: 1, orderKey: command.orderKey, role: command.role,
      content: command.content, placement: structuredClone(command.placement),
    };
    items.push(item);
  } else {
    const index = items.findIndex((candidate) => candidate.id === command.itemId);
    const target = items[index];
    if (!target || (target.role !== "editor_note" && target.role !== "citation") ||
        (target.placement.kind !== "unplaced" && !recoverableSupportingPlacement(target))) {
      return fail("Choose an existing Draft production note or citation with a supported placement.");
    }
    if (target.version !== command.expectedItemVersion) {
      return refused(document, "ROW_REVISION_STALE", "The supporting item changed before this edit.");
    }
    item = target;
    if (command.kind === "dismiss_draft_supporting_item") {
      items.splice(index, 1);
    } else {
      if (!Number.isSafeInteger(item.version) || item.version === Number.MAX_SAFE_INTEGER) {
        return fail("The supporting item version cannot advance safely.");
      }
      if (command.kind === "unplace_draft_supporting_item") {
        if (!recoverableSupportingPlacement(item)) return fail("Choose a placed Draft production note or citation.");
        const problem = unplaceSupportingItem(item, command.reason);
        if (problem) return { ok: false, document, diagnostics: [problem] };
      } else {
        if (command.kind === "edit_draft_supporting_item") {
          item.content = command.content;
        } else {
          if (item.role === "editor_note" && command.placement.kind !== "point") {
            return fail("A production note must use a point anchor.");
          }
          item.placement = structuredClone(command.placement);
          delete item.displayAttachment;
        }
        item.version += 1;
      }
    }
  }
  working.rowEditRevision = expectedRevision + 1;
  // Schema validation rejects nested extra keys and malformed anchors before inspecting them.
  const saved = serializedDocument(working);
  if (!saved) return fail("The supporting item edit must be valid saved JSON.");
  if (command.kind !== "dismiss_draft_supporting_item" &&
      (!isSupportingPlacementCurrentV2(item, saved) ||
        (command.kind === "create_draft_supporting_item" || command.kind === "reattach_draft_supporting_item") &&
          !freshSupportingAnchorVersion(item, saved))) {
    return fail("Choose an exact current supporting item placement.");
  }
  return { ok: true, document: saved, diagnostics: [] };
}

/** Exact anchors do not follow a token ID inherited by a split or joined word. */
function supportingTextTokens(item: SupportingItemV2, row: NarrationBlockV2): string[] {
  const placement = item.placement;
  if (placement.kind === "point") {
    const anchor = placement.anchor;
    return (anchor.kind === "word" || anchor.kind === "audible_word_end") && anchor.anchor.blockId === row.id
      ? [anchor.anchor.tokenId] : [];
  }
  if (placement.kind !== "range" || placement.range.blockId !== row.id) return [];
  const start = row.tokens.findIndex((token) => token.id === placement.range.startTokenId);
  const end = row.tokens.findIndex((token) => token.id === placement.range.endTokenId);
  return start >= 0 && end >= start ? row.tokens.slice(start, end + 1).map((token) => token.id) : [];
}

function locations(document: ScriptDocumentV2): Section[] {
  return [...sections(document.activeDraft.blocks), ...(document.stash ?? []).map((bundle) => ({ id: bundle.id, start: 0, end: bundle.rows.length, rows: bundle.rows }))];
}

function stashRowsInVisibleOrder(document: ScriptDocumentV2): Row[] {
  const rows = (document.stash ?? []).flatMap((bundle) => bundle.rows);
  const byId = new Map(rows.map((row) => [row.id, row]));
  if (document.stashOutline) return document.stashOutline.flatMap((entry) => {
    const row = byId.get(entry.rowId);
    return row ? [row] : [];
  });
  const sectioned = new Set((document.stashSections ?? []).flatMap((section) => section.rowIds));
  return [
    ...rows.filter((row) => !sectioned.has(row.id)),
    ...(document.stashSections ?? []).flatMap((section) => section.rowIds.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    })),
  ];
}

/** Upgrade legacy row/section order only when a command first writes the mixed outline. */
function ensureStashOutline(document: ScriptDocumentV2): StashOutlineEntryV2[] {
  if (document.stashOutline) return document.stashOutline;
  const sectionForRow = new Map((document.stashSections ?? []).flatMap((section) => section.rowIds.map((rowId) => [rowId, section.id] as const)));
  document.stashOutline = stashRowsInVisibleOrder(document).map((row) => ({
    rowId: row.id,
    kind: "row",
    parentRowId: null,
    sectionId: sectionForRow.get(row.id) ?? null,
  }));
  if (document.stashSections) document.stashSections = document.stashSections.map((section) => ({ ...section, rowIds: [] }));
  return document.stashOutline;
}

function outlineMap(entries: StashOutlineEntryV2[]): Map<string, StashOutlineEntryV2> {
  return new Map(entries.map((entry) => [entry.rowId, entry]));
}

function isOutlineDescendant(entry: StashOutlineEntryV2, ancestorRowId: string, byId: Map<string, StashOutlineEntryV2>): boolean {
  let parentRowId = entry.parentRowId;
  while (parentRowId !== null) {
    if (parentRowId === ancestorRowId) return true;
    parentRowId = byId.get(parentRowId)?.parentRowId ?? null;
  }
  return false;
}

function outlineSubtreeEnd(entries: StashOutlineEntryV2[], rootRowId: string): number {
  const byId = outlineMap(entries);
  let end = entries.findIndex((entry) => entry.rowId === rootRowId);
  for (let index = end + 1; index < entries.length; index += 1) {
    if (isOutlineDescendant(entries[index]!, rootRowId, byId)) end = index;
  }
  return end;
}

function outlineInsertionIndex(
  document: ScriptDocumentV2,
  entries: StashOutlineEntryV2[],
  parentRowId: string | null,
  sectionId: string | null,
  afterRowId: string | null,
): number | null {
  const siblings = entries.filter((entry) => entry.parentRowId === parentRowId && entry.sectionId === sectionId);
  if (afterRowId !== null) {
    if (!siblings.some((entry) => entry.rowId === afterRowId)) return null;
    return outlineSubtreeEnd(entries, afterRowId) + 1;
  }
  const lastSibling = siblings.at(-1);
  if (lastSibling) return outlineSubtreeEnd(entries, lastSibling.rowId) + 1;
  if (parentRowId !== null) {
    const parentIndex = entries.findIndex((entry) => entry.rowId === parentRowId);
    return parentIndex < 0 ? null : parentIndex + 1;
  }
  const sectionOrder = (id: string | null) => id === null ? -1 : (document.stashSections ?? []).findIndex((section) => section.id === id);
  const targetOrder = sectionOrder(sectionId);
  const nextSection = entries.findIndex((entry) => entry.parentRowId === null && sectionOrder(entry.sectionId) > targetOrder);
  return nextSection < 0 ? entries.length : nextSection;
}

function stashRowById(document: ScriptDocumentV2, rowId: string): Row | undefined {
  return document.stash?.flatMap((bundle) => bundle.rows).find((row) => row.id === rowId);
}

function groupById(document: ScriptDocumentV2, groupId: string): StashRowGroupV2 | undefined {
  return document.stashGroups?.find((group) => group.id === groupId);
}

function removeGroup(document: ScriptDocumentV2, groupId: string): void {
  if (document.stashGroups) document.stashGroups = document.stashGroups.filter((group) => group.id !== groupId);
  if (document.stashGroups?.length === 0) delete document.stashGroups;
}

/** Move only an entire flat sibling range; never silently reparent its children. */
function relocateGroupRows(
  document: ScriptDocumentV2, rowIds: string[], sectionId: string | null,
  parentRowId: string | null, afterRowId: string | null,
): string | null {
  const outline = ensureStashOutline(document);
  if (!sectionExists(document, sectionId)) return "Choose an existing Stash section.";
  const selected = new Set(rowIds);
  if (parentRowId !== null) {
    const parent = outline.find((entry) => entry.rowId === parentRowId);
    if (!parent || parent.kind !== "note" || parent.sectionId !== sectionId || selected.has(parentRowId)) {
      return "Group rows may be nested only under an existing compact note in the destination section.";
    }
  }
  if (afterRowId !== null && selected.has(afterRowId)) return "The destination must be outside the moving group.";
  const moving = rowIds.map((rowId) => outline.find((entry) => entry.rowId === rowId));
  if (moving.some((entry) => !entry)) return "Every member must exist in the Stash outline.";
  const remaining = outline.filter((entry) => !selected.has(entry.rowId));
  const index = outlineInsertionIndex(document, remaining, parentRowId, sectionId, afterRowId);
  if (index === null) return "Choose a current sibling position in the destination Stash section.";
  remaining.splice(index, 0, ...moving.map((entry) => ({
    ...entry!, kind: "row" as const, sectionId, parentRowId,
  })));
  document.stashOutline = remaining;
  return null;
}

/** Convert compact rows to full independent members, preserving each canonical payload. */
function formStashGroup(
  document: ScriptDocumentV2, rowIds: string[], groupId: string,
  createdBy?: string, createdAt?: string,
  destination?: { sectionId: string | null; parentRowId: string | null; afterRowId: string | null },
): string | null {
  if (groupById(document, groupId)) return "Choose an unused group identity.";
  const outline = ensureStashOutline(document);
  const byId = outlineMap(outline);
  if (rowIds.some((id) => !byId.has(id) || !stashRowById(document, id) ||
    document.stashGroups?.some((group) => group.rowIds.includes(id)))) {
    return "Select existing, ungrouped Stash rows.";
  }
  const selected = new Set(rowIds);
  if (outline.some((entry) => rowIds.some((id) =>
    entry.rowId !== id && isOutlineDescendant(entry, id, byId)))) {
    return "A compact Stash note with children cannot be converted without reviewing its dependent branch.";
  }
  if (destination) {
    const problem = relocateGroupRows(document, rowIds, destination.sectionId, destination.parentRowId, destination.afterRowId);
    if (problem) return problem;
  } else {
    const positions = rowIds.map((id) => outline.findIndex((entry) => entry.rowId === id));
    const first = byId.get(rowIds[0]!)!;
    if (positions.some((position, index) => position !== positions[0]! + index) ||
      rowIds.some((id) => byId.get(id)!.parentRowId !== first.parentRowId || byId.get(id)!.sectionId !== first.sectionId)) {
      return "Select consecutive sibling rows in the same Stash section, in visible order.";
    }
    for (const entry of outline) if (selected.has(entry.rowId)) entry.kind = "row";
  }
  for (const id of rowIds) {
    const row = stashRowById(document, id)!;
    if (row.stashOrigin?.kind !== "row" && row.stashOrigin) row.stashOrigin.returnEligible = false;
  }
  (document.stashGroups ??= []).push({
    id: groupId, rowIds: [...rowIds] as [string, string, ...string[]],
    ...(createdBy === undefined ? {} : { createdBy }),
    ...(createdAt === undefined ? {} : { createdAt }),
  });
  return null;
}

/** An attachment is owned by a note, never by its ordinary outline children. */
function compactNote(document: ScriptDocumentV2, rowId: string): NarrationBlockV2 | null {
  const row = stashRowById(document, rowId);
  return row?.type === "narration" &&
    document.stashOutline?.some((entry) => entry.rowId === rowId && entry.kind === "note")
    ? row : null;
}

function hasExternalRowReferences(document: ScriptDocumentV2, rowId: string, ignoreSavedNeighbours = false): boolean {
  if ((document.rowReferences ?? []).some((item) => item.rowId === rowId) ||
    (document.rowTransitions ?? []).some((item) => item.fromRowId === rowId || item.toRowId === rowId) ||
    (document.rowAudioSpans ?? []).some((item) => item.startRowId === rowId || item.endRowId === rowId)) return true;
  const rows = [...document.activeDraft.blocks, ...(document.stash ?? []).flatMap((bundle) => bundle.rows)];
  if (rows.some((row) => row.id !== rowId && row.type !== "section" &&
    row.stashOrigin && [row.stashOrigin.parentRowId,
      ...(ignoreSavedNeighbours ? [] : [row.stashOrigin.afterSiblingRowId, row.stashOrigin.beforeSiblingRowId])].includes(rowId))) return true;
  if ((document.stash ?? []).some((bundle) =>
    bundle.originalGap?.afterRowId === rowId || bundle.originalGap?.beforeRowId === rowId)) return true;
  return [document.activeDraft.supportingItems, ...(document.stash ?? []).map((bundle) => bundle.supportingItems)]
    .some((items) => items.some((item) => supportingRows(item, rows).has(rowId)));
}

function removeOrdinaryStashClip(document: ScriptDocumentV2, rowId: string, includeSavedVisuals?: false): VisualOnlyBlockV2 | null;
function removeOrdinaryStashClip(document: ScriptDocumentV2, rowId: string, includeSavedVisuals: true): VisualOnlyBlockV2 | NarrationBlockV2 | null;
function removeOrdinaryStashClip(document: ScriptDocumentV2, rowId: string, includeSavedVisuals = false): VisualOnlyBlockV2 | NarrationBlockV2 | null {
  const entry = document.stashOutline?.find((candidate) => candidate.rowId === rowId);
  const bundle = document.stash?.find((candidate) => candidate.rows.some((row) => row.id === rowId));
  const row = bundle?.rows.find((candidate) => candidate.id === rowId);
  // Do not silently migrate supporting-item or origin references into an embedded owner.
  // A visual going onto words has no such owner. Another card's saved Stash position may
  // still name it as a neighbour: old location evidence, which a return skips once the
  // neighbour is gone, exactly as after deleting a saved row (see deleteRows).
  if (!entry || (entry.kind !== "clip" && !(includeSavedVisuals && entry.kind === "row")) ||
    !bundle || row?.type !== "visual_only" && !(includeSavedVisuals && row?.type === "narration" && stashedResearchStillV2(row)) ||
    bundle.supportingItems.length > 0 || hasExternalRowReferences(document, rowId, includeSavedVisuals)) return null;
  bundle.rows = bundle.rows.filter((candidate) => candidate.id !== rowId) as typeof bundle.rows;
  document.stash = document.stash!.filter((candidate) => candidate.rows.length > 0);
  document.stashOutline = document.stashOutline!.filter((candidate) => candidate.rowId !== rowId);
  for (const section of document.stashSections ?? []) section.rowIds = section.rowIds.filter((id) => id !== rowId);
  const result = structuredClone(row);
  delete result.stashOrigin;
  return result;
}

function releaseAttachedClip(
  document: ScriptDocumentV2, noteId: string, bundleId: string, parentRowId: string | null,
  sectionId: string | null, insertAt: number,
): VisualOnlyBlockV2 | null {
  const note = compactNote(document, noteId);
  if (!note?.attachedFootage || document.stash?.some((bundle) => bundle.id === bundleId)) return null;
  const clip = note.attachedFootage.clip;
  delete note.attachedFootage;
  const released = structuredClone(clip);
  delete released.stashOrigin;
  (document.stash ??= []).push({ id: bundleId, rows: [released], supportingItems: [] });
  document.stashOutline!.splice(insertAt, 0, { rowId: released.id, kind: "clip", parentRowId, sectionId });
  return released;
}

/** Stable synthetic payload identity, so command replay and Sorting snapshots are deterministic. */
function attachedVisualPayloadId(noteId: string, clipId: string, slotId: string): string {
  const source = ["attached-footage/v1", noteId, clipId, slotId].join(":");
  const pieces = [2166136261, 2166136261 ^ 0x9e3779b9, 2166136261 ^ 0x85ebca6b, 2166136261 ^ 0xc2b2ae35].map((seed, index) => {
    let hash = seed >>> 0;
    for (let position = 0; position < source.length; position++) {
      hash = Math.imul(hash ^ (source.charCodeAt(position) + index), 16777619) >>> 0;
    }
    return hash.toString(16).padStart(8, "0");
  });
  const hex = pieces.join("");
  return [hex.slice(0, 8), hex.slice(8, 12), "4" + hex.slice(13, 16), "8" + hex.slice(17, 20), hex.slice(20)].join("-");
}

function mirroredAttachmentPayload(noteId: string, clip: VisualOnlyBlockV2, slotId: string): NarratedVisualPayloadV2 | null {
  const { pictureKind, source } = clip.payload;
  if (pictureKind === "wall_of_text" || source.kind === "wall_of_text") return null;
  const selected = clip.visualOnlyTiming.selectedSourceRange;
  return {
    kind: "visual", payloadId: attachedVisualPayloadId(noteId, clip.id, slotId), pictureKind,
    source: structuredClone(source), sourceUsage: selected ? { sourceInFrame: selected.startFrame } : null,
    audioPolicy: clip.payload.audioPolicy === "quiet" ? "quiet" : "mute",
    ...(clip.payload.framingPolicy !== undefined ? { framingPolicy: clip.payload.framingPolicy } : {}),
    ...(clip.payload.displayName !== undefined ? { displayName: clip.payload.displayName } : {}),
    ...(clip.researchClip ? { researchClip: structuredClone(clip.researchClip) } : {}),
    ...(clip.frameBinding ? { frameBinding: structuredClone(clip.frameBinding) } : {}),
    ...(clip.payload.youtubePresentation ? { youtubePresentation: structuredClone(clip.payload.youtubePresentation) } : {}),
    ...(selected ? { selectedSourceRange: structuredClone(selected) } : {}),
  };
}

/** Explicit transfer into narrated ownership consumes the pending default and mutes full clips.
 * Non-clip Full remains unsupported; a refused edit discards its working clone. */
function normalizeAttachedClipAudioV2(clip: VisualOnlyBlockV2): boolean {
  if (clip.payload.audioPolicy === "full") {
    if (clip.payload.pictureKind !== "clip" || !Number.isSafeInteger(clip.version + 1)) return false;
    clip.payload.audioPolicy = "mute";
    clip.version++;
  }
  delete clip.researchGapAudioDefaultPending;
  return true;
}

/** Active representation mirrors the owned clip in one primary visual slot; no second clip row is created. */
export function presentAttachedFootageForSortingV2(note: NarrationBlockV2, normalizeFullClip = false): boolean {
  const clip = note.attachedFootage?.clip;
  if (!clip) return true;
  // Read/re-presentation callers remain strict. Only an actual narrated transfer may mute Full.
  if (clip.payload.audioPolicy === "full" && !normalizeFullClip) return false;
  const sequence = note.primaryVisualSequence;
  const slot = sequence?.slots.length === 1 ? sequence.slots[0] : undefined;
  if (!slot || slot.kind !== "content" || slot.relation.kind !== "base" ||
    slot.boundaryBefore.kind !== "row_start" || slot.playoutPolicy !== "match_structural_interval" ||
    slot.payload.kind !== "on_camera" || slot.payload.presenterChoiceId !== null) return false;
  const mirror = mirroredAttachmentPayload(note.id, clip, slot.id);
  if (!mirror || (normalizeFullClip && !normalizeAttachedClipAudioV2(clip))) return false;
  slot.payload = mirror;
  return true;
}

export function parkAttachedFootageForSortingV2(note: NarrationBlockV2): boolean {
  if (!note.attachedFootage) return true;
  const slot = note.primaryVisualSequence?.slots[0];
  if (!slot || note.primaryVisualSequence?.slots.length !== 1 ||
    slot.kind !== "content" || slot.payload.kind !== "visual" ||
    slot.relation.kind !== "base" || slot.boundaryBefore.kind !== "row_start" ||
    slot.playoutPolicy !== "match_structural_interval") return false;
  const clip = note.attachedFootage.clip;
  const mirror = mirroredAttachmentPayload(note.id, clip, slot.id);
  if (!mirror || !sameAuthoringJsonV2(slot.payload, mirror)) return false;
  slot.payload = { kind: "on_camera", presenterChoiceId: null };
  return true;
}

function sectionExists(document: ScriptDocumentV2, sectionId: string | null): boolean {
  return sectionId === null || (document.stashSections ?? []).some((section) => section.id === sectionId);
}

function outlineSiblingAnchors(entries: StashOutlineEntryV2[], rowId: string): { afterSiblingRowId: string | null; beforeSiblingRowId: string | null } | null {
  const entry = entries.find((item) => item.rowId === rowId);
  if (!entry) return null;
  const siblings = entries.filter((item) => item.parentRowId === entry.parentRowId && item.sectionId === entry.sectionId);
  const index = siblings.findIndex((item) => item.rowId === rowId);
  return {
    afterSiblingRowId: siblings[index - 1]?.rowId ?? null,
    beforeSiblingRowId: siblings[index + 1]?.rowId ?? null,
  };
}

function selectedOutlineSubtree(entries: StashOutlineEntryV2[], roots: string[]): StashOutlineEntryV2[] | null {
  if (!Array.isArray(roots) || roots.length === 0 || roots.some((rowId) => typeof rowId !== "string") || new Set(roots).size !== roots.length) return null;
  const byId = outlineMap(entries);
  if (roots.some((rowId) => !byId.has(rowId))) return null;
  const rootSet = new Set(roots);
  if (roots.some((rowId) => {
    let parentRowId = byId.get(rowId)!.parentRowId;
    while (parentRowId !== null) {
      if (rootSet.has(parentRowId)) return true;
      parentRowId = byId.get(parentRowId)?.parentRowId ?? null;
    }
    return false;
  })) return null;
  return entries.filter((entry) => rootSet.has(entry.rowId) || roots.some((rootRowId) => isOutlineDescendant(entry, rootRowId, byId)));
}

/**
 * Plan against a cloned outline. Selected rows are inserted as one transaction;
 * no live parent, unrelated outline peer, or media owner is moved to make room.
 */
function planStashReturn(
  document: ScriptDocumentV2, rows: Row[], entries: StashOutlineEntryV2[],
  destination?: StashReturnDestinationV2,
  asGroup = false,
): StashOutlineEntryV2[] | null {
  const result = structuredClone(entries);
  const selected = new Map(rows.map((row) => [row.id, row]));
  const returnedKinds = new Map(rows.map((row) => [row.id,
    row.stashOrigin?.returnEligible && row.stashOrigin.kind !== "row" ? row.stashOrigin.kind : "row"] as const));
  // An edited note cannot turn into an ordinary full row while carrying an
  // embedded clip owner. Never copy or silently detach that owned occurrence.
  // Group formation explicitly retains the full canonical note (and its owned
  // clip) as a member. Ordinary returns must never make that conversion.
  if (!asGroup && rows.some((row) => row.type === "narration" && row.attachedFootage &&
    returnedKinds.get(row.id) === "row" && !row.stashOrigin?.sourceNoteRowId)) return null;
  const sectionIds = new Set((document.stashSections ?? []).map((section) => section.id));
  const original = new Map(rows.map((row) => [row.id, row.stashOrigin] as const));
  const placed = new Set<string>();
  const cursors = new Map<string, string>();
  // #373: when several independent copies are saved together as full rows,
  // the run must keep its authored order. Their distinct source-note anchors
  // can otherwise insert the second copy *before* the first copy.
  const copiedBatchCursors = new Map<string, string>();

  if (destination) {
    if (!sectionExists(document, destination.sectionId)) return null;
    if (destination.parentRowId !== null && !result.some((entry) =>
      entry.rowId === destination.parentRowId && entry.kind === "note" && entry.sectionId === destination.sectionId)) return null;
    const peers = result.filter((entry) =>
      entry.parentRowId === destination.parentRowId && entry.sectionId === destination.sectionId);
    const after = peers.findIndex((entry) => entry.rowId === destination.afterRowId);
    const before = peers.findIndex((entry) => entry.rowId === destination.beforeRowId);
    // An explicit drop names the CURRENT adjacent gap, including its edges.
    if (destination.afterRowId === null ? before !== 0 && peers.length !== 0 :
      after < 0 || (destination.beforeRowId === null ? after !== peers.length - 1 : before !== after + 1)) return null;
    if (destination.beforeRowId !== null && before < 0) return null;
    if (destination.afterRowId === null && destination.beforeRowId === null && peers.length !== 0) return null;
  }

  // A row must wait until its selected ancestor is placed: no row may become
  // the child of a saved full row (only a genuine saved note owns children).
  const pending = [...rows];
  while (pending.length > 0) {
    const index = pending.findIndex((row) => {
      const parentId = original.get(row.id)?.parentRowId;
      return !parentId || !selected.has(parentId) || placed.has(parentId);
    });
    if (index < 0) return null; // cyclic/corrupt selected parent chain
    const row = pending.splice(index, 1)[0]!;
    const source = original.get(row.id);
    const sourceParentId = source?.parentRowId ?? null;
    const selectedParent = sourceParentId ? selected.get(sourceParentId) : undefined;
    const parentEntry = selectedParent ? result.find((entry) => entry.rowId === sourceParentId) : undefined;
    if (selectedParent && !parentEntry) return null;
    const nestedInSelectedNote = !!parentEntry && parentEntry.kind === "note";
    const promotedBySelectedRow = !!parentEntry && parentEntry.kind !== "note";
    const activeParent = sourceParentId && !selectedParent
      ? document.activeDraft.blocks.find((item): item is Row => item.type !== "section" && item.id === sourceParentId)
      : undefined;
    const storedParent = sourceParentId && !selectedParent
      ? result.find((entry) => entry.rowId === sourceParentId)
      : undefined;
    const ownerAnchors = storedParent ? outlineSiblingAnchors(result, storedParent.rowId) : null;
    const stableFormerAttachment = !destination && !!source?.originalAttachedNoteRowId &&
      storedParent?.kind === "note" && storedParent.rowId === source.originalAttachedNoteRowId &&
      storedParent.sectionId === source.sectionId &&
      storedParent.parentRowId === (source.originalAttachedNoteParentRowId ?? null) &&
      (source.originalAttachedNoteAfterSiblingRowId == null || source.originalAttachedNoteAfterSiblingRowId === ownerAnchors?.afterSiblingRowId) &&
      (source.originalAttachedNoteBeforeSiblingRowId == null || source.originalAttachedNoteBeforeSiblingRowId === ownerAnchors?.beforeSiblingRowId);
    const promotedByActiveParent = !!activeParent;
    let parentRowId: string | null = null;
    let sectionId: string | null = source?.sectionId ?? null;
    let parentChoice: { kind: "root" } | { kind: "note"; rowId: string } | { kind: "invalid" } = { kind: "root" };
    let historical = source;
    let promotedRootPreceding: string[] | undefined;
    let promotedRootFollowing: string[] | undefined;

    if (destination && !selectedParent) {
      parentRowId = destination.parentRowId;
      sectionId = destination.sectionId;
    } else if (nestedInSelectedNote) {
      parentRowId = parentEntry.rowId;
      sectionId = parentEntry.sectionId;
      parentChoice = { kind: "note", rowId: parentRowId };
      // The selected note was just returned in this same atomic transaction.
      // Its location is intentional even if its own old parent disappeared.
      historical = source && { ...source, sectionId, parentRowId,
        originalParentContext: {
          parentRowId: parentEntry.parentRowId, sectionId,
          precedingSiblingRowIds: [], followingSiblingRowIds: [],
        } };
    } else if (promotedBySelectedRow) {
      parentRowId = parentEntry.parentRowId;
      sectionId = parentEntry.sectionId;
      parentChoice = parentRowId === null ? { kind: "root" } : { kind: "note", rowId: parentRowId };
      historical = source && { ...source, sectionId,
        ...(parentRowId !== null ? { parentRowId, originalParentContext: {
          parentRowId: result.find((entry) => entry.rowId === parentRowId)?.parentRowId ?? null,
          sectionId, precedingSiblingRowIds: [], followingSiblingRowIds: [],
        } } : {}) };
      promotedRootPreceding = [parentEntry.rowId];
      promotedRootFollowing = [];
    } else if (storedParent) {
      parentRowId = storedParent.rowId;
      parentChoice = { kind: "note", rowId: parentRowId };
    } else if (promotedByActiveParent) {
      // A formerly nested child becomes a root while its note is still Draft.
      // Only historical *root* anchors or previously returned sibling roots
      // can give evidence; current unrelated neighbors cannot.
      const parentOrigin = activeParent.stashOrigin;
      parentRowId = null;
      if (parentOrigin && parentOrigin.sectionId === sectionId) {
        const siblingRoots = result.filter((entry) => entry.parentRowId === null && entry.sectionId === sectionId);
        const oldSiblings = (ids: readonly string[] | undefined) => (ids ?? []).filter((id) =>
          siblingRoots.some((entry) => entry.rowId === id));
        const siblingBefore = oldSiblings(source?.precedingSiblingRowIds ?? (source?.afterSiblingRowId ? [source.afterSiblingRowId] : []));
        const siblingAfter = oldSiblings(source?.followingSiblingRowIds ?? (source?.beforeSiblingRowId ? [source.beforeSiblingRowId] : []));
        // A formerly nested sibling returned separately outranks the original
        // parent's root neighbors; otherwise reversed Draft order wins.
        const hasReturnedSibling = siblingBefore.length > 0 || siblingAfter.length > 0;
        promotedRootPreceding = hasReturnedSibling ? siblingBefore :
          oldSiblings(parentOrigin.precedingSiblingRowIds ?? (parentOrigin.afterSiblingRowId ? [parentOrigin.afterSiblingRowId] : []));
        promotedRootFollowing = hasReturnedSibling ? siblingAfter :
          oldSiblings(parentOrigin.followingSiblingRowIds ?? (parentOrigin.beforeSiblingRowId ? [parentOrigin.beforeSiblingRowId] : []));
      } else parentChoice = { kind: "invalid" };
    } else if (sourceParentId !== null) {
      parentChoice = { kind: "invalid" };
    }

    let insertAt: number;
    if (destination) {
      if (!selectedParent) {
        const cursor = cursors.get("explicit-root");
        insertAt = cursor ? outlineSubtreeEnd(result, cursor) + 1 : destination.beforeRowId !== null
          ? result.findIndex((entry) => entry.rowId === destination.beforeRowId)
          : destination.afterRowId !== null
            ? outlineSubtreeEnd(result, destination.afterRowId) + 1
            : outlineInsertionIndex(document, result, parentRowId, sectionId, null) ?? -1;
        if (destination.afterRowId === null && destination.beforeRowId === null) {
          // The exact empty target may be a named section or an empty note.
          insertAt = cursor ? outlineSubtreeEnd(result, cursor) + 1 :
            parentRowId === null ? (result.findIndex((entry) => entry.parentRowId === null && entry.sectionId === sectionId) >= 0
              ? -1 : outlineInsertionIndex(document, result, null, sectionId, null) ?? -1)
              : result.findIndex((entry) => entry.rowId === parentRowId) + 1;
        }
        cursors.set("explicit-root", row.id);
      } else if (nestedInSelectedNote) {
        const cursor = cursors.get(`explicit-child:${parentRowId}`);
        insertAt = cursor ? outlineSubtreeEnd(result, cursor) + 1 : result.findIndex((entry) => entry.rowId === parentRowId) + 1;
        cursors.set(`explicit-child:${parentRowId}`, row.id);
      } else {
        const cursor = cursors.get(`explicit-promoted:${parentEntry!.rowId}`);
        insertAt = cursor ? outlineSubtreeEnd(result, cursor) + 1 : outlineSubtreeEnd(result, parentEntry!.rowId) + 1;
        cursors.set(`explicit-promoted:${parentEntry!.rowId}`, row.id);
      }
    } else if (stableFormerAttachment) {
      // #367: a separately placed clip returns as an ordinary saved child if
      // the original note remains in its proven slot but is now occupied.
      // Never create a second embedded owner or overwrite the occupied slot.
      parentRowId = storedParent.rowId;
      sectionId = storedParent.sectionId;
      insertAt = outlineSubtreeEnd(result, parentRowId) + 1;
    } else {
      const slot = chooseReturnSlotV2({
        origin: historical, entries: result, sectionIds, parent: parentChoice,
        ...(promotedByActiveParent || promotedBySelectedRow && parentRowId === null
          ? { promotedRootPreceding: promotedRootPreceding ?? [], promotedRootFollowing: promotedRootFollowing ?? [] } : {}),
      });
      parentRowId = slot.parentRowId;
      sectionId = slot.sectionId;
      if (slot.kind === "after") {
        const key = `after:${slot.siblingRowId}`;
        const anchor = cursors.get(key) ?? slot.siblingRowId;
        insertAt = outlineSubtreeEnd(result, anchor) + 1;
        cursors.set(key, row.id);
      } else if (slot.kind === "before") {
        insertAt = result.findIndex((entry) => entry.rowId === slot.siblingRowId);
      } else {
        const key = `${slot.kind}:${parentRowId ?? ""}:${sectionId ?? ""}`;
        const cursor = cursors.get(key);
        insertAt = cursor ? outlineSubtreeEnd(result, cursor) + 1 :
          slot.kind === "unsectioned_top" ? 0 :
          slot.kind === "first_child" ? result.findIndex((entry) => entry.rowId === parentRowId) + 1 :
          (() => { const first = result.findIndex((entry) => entry.parentRowId === null && entry.sectionId === sectionId);
            return first >= 0 ? first : outlineInsertionIndex(document, result, null, sectionId, null) ?? -1; })();
        cursors.set(key, row.id);
      }
    }
    if (!destination && rows.length > 1 && row.type === "narration" && row.stashOrigin?.sourceNoteRowId) {
      const key = `${parentRowId ?? "root"}:${sectionId ?? "unsectioned"}`;
      const predecessor = copiedBatchCursors.get(key);
      if (predecessor) insertAt = outlineSubtreeEnd(result, predecessor) + 1;
      copiedBatchCursors.set(key, row.id);
    }
    if (insertAt < 0 || insertAt > result.length) return null;
    result.splice(insertAt, 0, { rowId: row.id, kind: returnedKinds.get(row.id)!, parentRowId, sectionId });
    placed.add(row.id);
  }
  return result;
}

function takeStashRows(document: ScriptDocumentV2, selected: Set<string>, visibleOrder: string[]): { rows: Row[] } | AuthoringDiagnosticV2 {
  const moved = visibleOrder.filter((rowId) => selected.has(rowId)).map((rowId) => stashRowById(document, rowId)).filter((row): row is Row => row !== undefined);
  if (moved.length !== selected.size) return diagnostic("ROW_SELECTION_INVALID", "Every selected row must still be in Stash.");
  const restoredItems: SupportingItemV2[] = [];
  const allRows = [...document.activeDraft.blocks, ...(document.stash ?? []).flatMap((bundle) => bundle.rows)];
  for (const bundle of document.stash ?? []) {
    const selectedInBundle = bundle.rows.filter((row) => selected.has(row.id));
    if (selectedInBundle.length === 0) continue;
    if (selectedInBundle.length === bundle.rows.length) {
      restoredItems.push(...bundle.supportingItems);
      bundle.supportingItems = [];
      continue;
    }
    const selectedBundleIds = new Set(selectedInBundle.map((row) => row.id));
    const remainingBundleIds = new Set(bundle.rows.filter((row) => !selected.has(row.id)).map((row) => row.id));
    const remainingItems: SupportingItemV2[] = [];
    for (const item of bundle.supportingItems) {
      const references = supportingRows(item, allRows);
      if (item.placement.kind === "timed") {
        if (!item.placement.start || !item.placement.end) return diagnostic("ROW_REFERENCE_REVIEW_REQUIRED", "Review duration-ended supporting items before restoring part of their saved rows.");
        const placementOnly = { ...item };
        delete placementOnly.displayAttachment;
        const placementReferences = supportingRows(placementOnly, bundle.rows);
        const positions = bundle.rows.flatMap((row, index) => placementReferences.has(row.id) ? [index] : []);
        if (positions.length > 1) {
          for (let position = Math.min(...positions); position <= Math.max(...positions); position += 1) references.add(bundle.rows[position]!.id);
        }
      }
      const touchesSelected = [...references].some((id) => selectedBundleIds.has(id));
      const touchesRemaining = [...references].some((id) => remainingBundleIds.has(id));
      if (!references.size || touchesSelected && touchesRemaining) return diagnostic("ROW_REFERENCE_REVIEW_REQUIRED", "A supporting item crosses the selected row boundary or has no row anchor. Review its anchors before restoring these rows.");
      if (touchesSelected) restoredItems.push(item);
      else remainingItems.push(item);
    }
    bundle.supportingItems = remainingItems;
  }
  if (document.stash) {
    document.stash = document.stash.flatMap((bundle) => {
      const rows = bundle.rows.filter((row) => !selected.has(row.id));
      return rows.length ? [{ ...bundle, rows: [rows[0]!, ...rows.slice(1)] }] : [];
    });
  }
  for (const section of document.stashSections ?? []) section.rowIds = section.rowIds.filter((rowId) => !selected.has(rowId));
  if (document.stashOutline) document.stashOutline = document.stashOutline.filter((entry) => !selected.has(entry.rowId));
  document.activeDraft.supportingItems.push(...restoredItems);
  return { rows: moved };
}

// Highlighted Tables validate against their timing bundle's outside neighbours.
// Refresh only a retained Table edge, and only when the exact old gap and the
// entire actual insertion order prove adjacency. Ordinary parked overlays keep
// their historical gap (including the existing join behaviour).
function refreshPartialRestoreBoundary(
  before: ScriptDocumentV2, working: ScriptDocumentV2, destination: RowGapV2, inserted: readonly Row[],
): void {
  const insertedIds = inserted.map((row) => row.id);
  if (!insertedIds.length) return;
  const sameIds = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((id, index) => id === b[index]);
  const highlightedTable = (row: Row) => row.type === "narration" &&
    row.overlayEvents.some((event) => event.table?.values.highlightWord !== undefined);
  for (const bundle of working.stash ?? []) {
    const old = before.stash?.find((candidate) => candidate.id === bundle.id);
    const gap = old?.originalGap;
    if (!old || !gap || old.rows.length <= bundle.rows.length ||
      gap.sectionId !== destination.sectionId || gap.afterRowId !== destination.afterRowId ||
      gap.beforeRowId !== destination.beforeRowId) continue;
    const prior = old.rows.map((row) => row.id);
    const remaining = bundle.rows.map((row) => row.id);
    if (highlightedTable(bundle.rows[0]) && sameIds(prior, [...insertedIds, ...remaining])) {
      bundle.originalGap = { ...gap, afterRowId: insertedIds.at(-1)! };
    } else if (highlightedTable(bundle.rows.at(-1)!) && sameIds(prior, [...remaining, ...insertedIds])) {
      bundle.originalGap = { ...gap, beforeRowId: insertedIds[0]! };
      // The former tail has moved; its historical following heading must not be lent to another row.
      delete bundle.originalFollowingSection;
    }
  }
}

function moveOutlineRowsToSection(document: ScriptDocumentV2, rowIds: string[], sectionId: string | null): string | null {
  const entries = ensureStashOutline(document);
  const selected = new Set(rowIds);
  const byId = outlineMap(entries);
  const selectedEntries = entries.filter((entry) => selected.has(entry.rowId));
  if (selectedEntries.length !== selected.size) return "Every selected row must still appear in the Stash outline.";
  if (sectionId !== null && !sectionExists(document, sectionId)) return "Choose an existing Stash section or the unsectioned Stash area.";
  for (const entry of selectedEntries) {
    if (entry.parentRowId !== null && !selected.has(entry.parentRowId) && byId.get(entry.parentRowId)?.sectionId !== sectionId) {
      return "Move a nested item only with its parent section or move its complete branch.";
    }
    if (entry.sectionId !== sectionId && entries.some((child) => isOutlineDescendant(child, entry.rowId, byId) && !selected.has(child.rowId))) {
      return "Move a nested item only with its complete branch.";
    }
  }
  if (selectedEntries.every((entry) => entry.sectionId === sectionId)) return null;
  const moving = selectedEntries.map((entry) => ({ ...entry, sectionId }));
  const remaining = entries.filter((entry) => !selected.has(entry.rowId));
  const targetRoots = remaining.filter((entry) => entry.parentRowId === null && entry.sectionId === sectionId);
  const insertionIndex = targetRoots.length
    ? outlineSubtreeEnd(remaining, targetRoots.at(-1)!.rowId) + 1
    : outlineInsertionIndex(document, remaining, null, sectionId, null);
  if (insertionIndex === null || insertionIndex < 0) return "The destination Stash section has no unambiguous outline slot.";
  remaining.splice(insertionIndex, 0, ...moving);
  document.stashOutline = remaining;
  return null;
}

function updateRelationships(before: ScriptDocumentV2, after: ScriptDocumentV2, command: RowEditCommandV2, moved: Set<string>): AuthoringDiagnosticV2 | null {
  const priorLocations = locations(before);
  const nextLocations = locations(after);
  for (const pair of after.rowTransitions ?? []) {
    if (pair.state === "needs_review") continue;
    const divider = rowTransitionDividerV2(after.activeDraft.blocks, pair.fromRowId, pair.toRowId);
    const stashedPair = pair.fromRowId !== undefined && after.stash?.some((bundle) =>
      bundle.rows.some((row, index) => row.id === pair.fromRowId && bundle.rows[index + 1]?.id === pair.toRowId));
    // An explicitly placed transition may cross a section. Inserting a new
    // heading through an existing transition still puts it up for review.
    const newHeading = command.kind === "create_section" && pair.fromRowId !== undefined &&
      command.destination.afterRowId === pair.fromRowId && command.destination.beforeRowId === pair.toRowId;
    if ((!divider && !stashedPair) || newHeading) pair.state = "needs_review";
  }
  const spans = before.rowAudioSpans ?? [];
  const flattenedCoverage = (document: ScriptDocumentV2, start: string, end: string): string[] | null => {
    const rows = document.activeDraft.blocks.filter((row) => row.type !== "section");
    const from = rows.findIndex((row) => row.id === start);
    const to = rows.findIndex((row) => row.id === end);
    // Even reversed endpoints bound a safety fence, never an inferred audible span.
    return from >= 0 && to >= 0 ? rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((row) => row.id) : null;
  };
  const covered = (parts: Section[], start: string, end: string): string[] | null => {
    const part = parts.find((part) => part.rows.some((row) => row.id === start));
    const from = part?.rows.findIndex((row) => row.id === start) ?? -1;
    const to = part?.rows.findIndex((row) => row.id === end) ?? -1;
    return part && to >= from && from >= 0 ? part.rows.slice(from, to + 1).map((row) => row.id) : null;
  };
  const matchedRows = (document: ScriptDocumentV2, cueId: string): string[] => document.activeDraft.blocks.flatMap((block) => {
    if (block.type !== "visual_only") return [];
    const timings = [block.visualOnlyTiming, ...(block.additionalVisuals ?? []).map((visual) => visual.visualOnlyTiming)];
    return timings.some((timing) => timing.matchAudioDuration?.cueId === cueId) ? [block.id] : [];
  });
  const isRowBound = (span: typeof spans[number], rowId: string) =>
    span.startRowId === rowId && span.endRowId === rowId &&
    (!span.timing || [span.timing.timelineIn, span.timing.timelineOut].every((pin) =>
      pin?.kind === "word" ? pin.anchor.blockId === rowId : pin?.kind === "row_edge" && pin.blockId === rowId)) &&
    matchedRows(before, span.id).every((matchedRowId) => matchedRowId === rowId);
  for (const [index, span] of spans.entries()) {
    const oldRows = covered(priorLocations, span.startRowId, span.endRowId);
    const nextRows = covered(nextLocations, span.startRowId, span.endRowId);
    const oldFlat = flattenedCoverage(before, span.startRowId, span.endRowId);
    const nextFlat = flattenedCoverage(after, span.startRowId, span.endRowId);
    const touches = moved.has(span.startRowId) || moved.has(span.endRowId) || oldRows?.some((id) => moved.has(id)) || oldFlat?.some((id) => moved.has(id)) || JSON.stringify(oldRows) !== JSON.stringify(nextRows) || JSON.stringify(oldFlat) !== JSON.stringify(nextFlat);
    if (!touches) continue;
    const problem = () => diagnostic("AUDIO_REVIEW_REQUIRED", "This edit could change when a sound plays. Check where the sound starts and ends before trying again.");
    if (!oldRows || command.kind === "stash_rows" || command.kind === "stash_group_rows" || command.kind === "restore_stash" || command.kind === "restore_stash_rows" || command.kind === "place_stash_rows" || command.kind === "place_stash_group") return problem();
    if (span.role === "dialogue") return problem();
    if ((span.role ?? "music") !== "music") continue;
    // Cues pinned to the same row keep their relationship when that row moves intact.
    const movingTogether = (command.kind === "move_rows" || command.kind === "move_section") && moved.has(span.startRowId) &&
      isRowBound(span, span.startRowId);
    const overlaps = spans.some((other, otherIndex) => otherIndex !== index && (other.role ?? "music") === "music" &&
      !(movingTogether && isRowBound(other, span.startRowId)) &&
      covered(priorLocations, other.startRowId, other.endRowId)?.some((id) => oldRows.includes(id)));
    if (overlaps) return problem();
    if (JSON.stringify(oldRows) === JSON.stringify(nextRows)) continue;
    const oldSection = priorLocations.find((part) => part.rows.some((row) => row.id === span.startRowId));
    const newStartSection = nextLocations.find((part) => part.rows.some((row) => row.id === span.startRowId));
    const newEndSection = nextLocations.find((part) => part.rows.some((row) => row.id === span.endRowId));
    const withinSectionMove = command.kind === "move_rows" && [...moved].every((id) =>
      priorLocations.find((part) => part.rows.some((row) => row.id === id))?.id === oldSection?.id &&
      nextLocations.find((part) => part.rows.some((row) => row.id === id))?.id === oldSection?.id);
    if (!withinSectionMove || !newStartSection || oldSection?.id !== newStartSection.id || oldSection?.id !== newEndSection?.id) return problem();
    const startIndex = newStartSection.rows.findIndex((row) => row.id === span.startRowId);
    let retainedEndRowId = span.startRowId;
    for (let offset = 1; offset < oldRows.length; offset++) {
      if (newStartSection.rows[startIndex + offset]?.id !== oldRows[offset]) break;
      retainedEndRowId = oldRows[offset]!;
    }
    const retainedRows = covered(nextLocations, span.startRowId, retainedEndRowId) ?? [];
    const stranded = matchedRows(before, span.id).filter((rowId) => oldRows.includes(rowId) && !retainedRows.includes(rowId));
    if (stranded.length > 0) {
      return {
        ...diagnostic("MUSIC_MATCH_STRANDED", "This move would shorten a music cue away from a matched still. Clear Match audio duration on the affected visual or keep it inside the cue, then try again."),
        blockId: stranded[0]!,
        entityId: span.id,
      };
    }
    const target = after.rowAudioSpans![index]!;
    target.review ??= { previousEndRowId: span.endRowId, previousSettings: structuredClone(span.settings), alert: "Music shortened by this move" };
    target.review.alert = "Music shortened by this move";
    target.endRowId = retainedEndRowId;
  }
  return null;
}

function audioSpanTouchesRows(document: ScriptDocumentV2, selected: Set<string>): boolean {
  const activeRows = document.activeDraft.blocks.filter((block): block is Row => block.type !== "section");
  const places = locations(document);
  return (document.rowAudioSpans ?? []).some((span) => {
    if (selected.has(span.startRowId) || selected.has(span.endRowId)) return true;
    if ([span.timing?.timelineIn, span.timing?.timelineOut].some((point) =>
      point?.kind === "word" ? selected.has(point.anchor.blockId) : point?.kind === "row_edge" && selected.has(point.blockId))) return true;
    const samePlace = places.find((part) => part.rows.some((row) => row.id === span.startRowId) && part.rows.some((row) => row.id === span.endRowId));
    if (samePlace) {
      const start = samePlace.rows.findIndex((row) => row.id === span.startRowId);
      const end = samePlace.rows.findIndex((row) => row.id === span.endRowId);
      if (samePlace.rows.slice(Math.min(start, end), Math.max(start, end) + 1).some((row) => selected.has(row.id))) return true;
    }
    const start = activeRows.findIndex((row) => row.id === span.startRowId);
    const end = activeRows.findIndex((row) => row.id === span.endRowId);
    return start >= 0 && end >= 0 && activeRows.slice(Math.min(start, end), Math.max(start, end) + 1).some((row) => selected.has(row.id));
  });
}

function deleteRows(working: ScriptDocumentV2, rowIds: string[], stashBranch?: { attachedClipIds: string[] }): { rows: Row[] } | AuthoringDiagnosticV2 {
  const activeRows = working.activeDraft.blocks.filter((block): block is Row => block.type !== "section");
  const stashedRows = (working.stash ?? []).flatMap((bundle) => bundle.rows);
  const activeIds = new Set(activeRows.map((row) => row.id));
  const stashIds = new Set(stashedRows.map((row) => row.id));
  const activeSelected = rowIds.filter((rowId) => activeIds.has(rowId));
  const stashSelected = rowIds.filter((rowId) => stashIds.has(rowId));
  if (activeSelected.length + stashSelected.length !== rowIds.length || activeSelected.length > 0 && stashSelected.length > 0) {
    return diagnostic("ROW_SELECTION_INVALID", "Delete existing rows from Draft or Stash in separate edits.");
  }

  const selected = new Set(rowIds);
  const removedRows = [...activeRows, ...stashedRows].filter((row) => selected.has(row.id));
  const attached = removedRows.flatMap((row) => row.type === "narration" && row.attachedFootage ? [row.attachedFootage.clip.id] : []);
  if (stashBranch) {
    const expected = new Set(stashBranch.attachedClipIds);
    if (activeSelected.length || attached.length !== stashBranch.attachedClipIds.length || attached.some((id) => !expected.has(id))) {
      return diagnostic("STASH_ATTACHMENT_REVIEW_REQUIRED", "Delete only saved Stash items with their current attached footage.");
    }
    for (const group of working.stashGroups ?? []) {
      if (!group.rowIds.some((id) => selected.has(id))) continue;
      if (!group.rowIds.every((id) => selected.has(id))) {
        return diagnostic("STASH_GROUP_ATOMIC_REQUIRED", "Delete all rows of a Stash group together.");
      }
      removeGroup(working, group.id);
    }
  } else if (attached.length) {
    return diagnostic("STASH_ATTACHMENT_REVIEW_REQUIRED", "Detach the owned footage or use explicit blank-note cleanup before deleting its note.");
  }
  if (audioSpanTouchesRows(working, selected)) return diagnostic("AUDIO_REVIEW_REQUIRED", "A saved row audio span touches these rows. Review or remove that audio intent before deleting them.");

  for (const pair of working.rowTransitions ?? []) {
    const toSelected = selected.has(pair.toRowId);
    if (pair.fromRowId === undefined && toSelected) {
      return diagnostic("ROW_REFERENCE_REVIEW_REQUIRED", "Remove the opening fade before deleting its target row.");
    }
    const fromSelected = pair.fromRowId !== undefined && selected.has(pair.fromRowId);
    if (fromSelected !== toSelected) return diagnostic("ROW_REFERENCE_REVIEW_REQUIRED", "A row transition links a selected row to a surviving row. Review or remove that transition before deleting these rows.");
  }

  // stashOrigin holds *historical location evidence*, not a live relationship.
  // Deleting an old anchor/parent is safe: the return resolver can fall back.
  if (activeSelected.length > 0 && (working.stash ?? []).some((bundle) =>
    bundle.rows.some((row) => !selected.has(row.id)) &&
    (selected.has(bundle.originalGap?.afterRowId ?? "") || selected.has(bundle.originalGap?.beforeRowId ?? "")))) {
    return diagnostic("ROW_REFERENCE_REVIEW_REQUIRED", "A saved Stash row uses a selected row as its restore boundary. Restore or review that saved relationship before deleting these rows.");
  }

  if (stashSelected.length > 0) {
    const outline = ensureStashOutline(working);
    const byId = outlineMap(outline);
    if (stashSelected.some((rowId) => !byId.has(rowId))) return diagnostic("ROW_SELECTION_INVALID", "Every selected row must still appear in the Stash outline.");
    if (outline.some((entry) => stashSelected.some((root) => isOutlineDescendant(entry, root, byId)) && !selected.has(entry.rowId))) {
      return diagnostic("STASH_OUTLINE_BRANCH_REQUIRED", "Select a complete Stash branch before deleting a parent row.");
    }
  }

  const allRows = [...working.activeDraft.blocks, ...stashedRows];
  const filterSupportingItems = (items: SupportingItemV2[], isDraft = false): SupportingItemV2[] | AuthoringDiagnosticV2 => {
    const retained: SupportingItemV2[] = [];
    for (const item of items) {
      const recoverDraftItem = isDraft && activeSelected.length > 0 && (item.role === "editor_note" || item.role === "citation");
      // Prior anchors on already-Unplaced Draft markers/citations are evidence,
      // not live row ownership. Leave the existing Stash and other role rules alone.
      const references = supportingRows(item, allRows, recoverDraftItem);
      const touchesSelected = [...references].some((rowId) => selected.has(rowId));
      if (!touchesSelected) {
        retained.push(item);
        continue;
      }
      if (recoverDraftItem && recoverableSupportingPlacement(item)) {
        const placementOnly = { ...item };
        delete placementOnly.displayAttachment;
        // A separate display attachment does not invalidate a still-live
        // semantic placement; keep the existing boundary guard in that case.
        if ([...supportingRows(placementOnly, allRows)].some((rowId) => selected.has(rowId))) {
          const problem = unplaceSupportingItem(item, "The anchored Draft row was deleted.");
          if (problem) return problem;
          retained.push(item);
          continue;
        }
      }
      if ([...references].some((rowId) => !selected.has(rowId))) {
        return diagnostic("ROW_REFERENCE_REVIEW_REQUIRED", isDraft
          ? "A supporting item crosses the selected row boundary. Review its anchors before deleting these rows."
          : "A saved supporting item crosses the selected row boundary. Review its anchors before deleting these rows.");
      }
    }
    return retained;
  };
  const activeItems = filterSupportingItems(working.activeDraft.supportingItems, true);
  if (!Array.isArray(activeItems)) return activeItems;
  const bundleItems = new Map<string, SupportingItemV2[]>();
  for (const bundle of working.stash ?? []) {
    const items = filterSupportingItems(bundle.supportingItems);
    if (!Array.isArray(items)) return items;
    if (bundle.rows.every((row) => selected.has(row.id)) && items.length > 0) {
      return diagnostic("ROW_REFERENCE_REVIEW_REQUIRED", "A saved supporting item has no safe row anchor in the deleted Stash bundle. Review it before deleting these rows.");
    }
    bundleItems.set(bundle.id, items);
  }

  working.activeDraft.supportingItems = activeItems;
  for (const bundle of working.stash ?? []) bundle.supportingItems = bundleItems.get(bundle.id)!;
  if (working.rowTransitions) working.rowTransitions = working.rowTransitions.filter((pair) => !(pair.fromRowId !== undefined && selected.has(pair.fromRowId) && selected.has(pair.toRowId)));
  if (working.rowReferences) working.rowReferences = working.rowReferences.filter((reference) => !selected.has(reference.rowId));
  if (working.rowTransitions?.length === 0) delete working.rowTransitions;
  if (working.rowReferences?.length === 0) delete working.rowReferences;
  if (activeSelected.length > 0) {
    working.activeDraft.blocks = working.activeDraft.blocks.filter((block) => !selected.has(block.id));
  } else {
    if (working.stash) working.stash = working.stash.flatMap((bundle) => {
      const rows = bundle.rows.filter((row) => !selected.has(row.id));
      return rows.length ? [{ ...bundle, rows: [rows[0]!, ...rows.slice(1)] }] : [];
    });
    for (const section of working.stashSections ?? []) section.rowIds = section.rowIds.filter((rowId) => !selected.has(rowId));
    if (working.stashOutline) working.stashOutline = working.stashOutline.filter((entry) => !selected.has(entry.rowId));
  }
  return { rows: removedRows };
}

/** Save a detached group stage against the exact membership it was opened with. */
function saveStashGroup(working: ScriptDocumentV2, command: SaveStashGroupCommandV2): AuthoringDiagnosticV2 | null {
  const problem = (code: string, message: string) => diagnostic(code, message);
  const group = groupById(working, command.groupId);
  if (!group) return problem("STASH_GROUP_NOT_FOUND", "Choose an existing Stash group to save.");
  if (!sameAuthoringJsonV2(group.rowIds, command.expectedRowIds)) {
    return problem("STASH_GROUP_STALE", "The saved group membership changed while the member editor was open.");
  }
  const outline = ensureStashOutline(working);
  const currentIds = new Set(group.rowIds);
  const desiredIds = new Set(command.members.map((row) => row.id));
  const deletedIds = group.rowIds.filter((id) => !desiredIds.has(id));
  const stored = new Map((working.stash ?? []).flatMap((bundle) => bundle.rows.map((row) => [row.id, row] as const)));
  const activeIds = new Set(working.activeDraft.blocks.map((row) => row.id));
  const addedSaved = command.members.filter((row) => !currentIds.has(row.id) && stored.has(row.id));
  const outsideGroup = new Set((working.stashGroups ?? []).filter((other) => other.id !== group.id).flatMap((other) => other.rowIds));
  const first = outline.find((entry) => entry.rowId === group.rowIds[0])!;
  const selected = new Set([...group.rowIds, ...addedSaved.map((row) => row.id)]);
  const existingPositions = outline.flatMap((entry, index) => selected.has(entry.rowId) ? [index] : []);
  if (addedSaved.some((row) => {
    const entry = outline.find((candidate) => candidate.rowId === row.id);
    return !entry || entry.kind !== "row" || entry.sectionId !== first.sectionId ||
      entry.parentRowId !== first.parentRowId || outsideGroup.has(row.id);
  }) || existingPositions.length !== selected.size ||
      existingPositions.some((index, offset) => index !== existingPositions[0]! + offset)) {
    return problem("STASH_GROUP_MEMBERS_INVALID", "Additional saved members must be ungrouped, adjacent sibling rows in the group's current Stash location.");
  }
  if (command.members.some((row) => activeIds.has(row.id))) {
    return problem("STASH_GROUP_MEMBERS_INVALID", "An active Draft row cannot be copied into a saved group.");
  }
  const proposedOrder = command.members.map((row) => row.id);
  if ((!sameAuthoringJsonV2(proposedOrder, group.rowIds) || deletedIds.length > 0) &&
      audioSpanTouchesRows(working, selected)) {
    return problem("AUDIO_REVIEW_REQUIRED", "Review the saved audio span before changing group membership or order.");
  }
  const allItems = [...working.activeDraft.supportingItems, ...(working.stash ?? []).flatMap((bundle) => bundle.supportingItems)];
  if (deletedIds.some((id) => (working.rowReferences ?? []).some((reference) => reference.rowId === id) ||
      allItems.some((item) => supportingRows(item, [...working.activeDraft.blocks, ...stored.values()]).has(id)))) {
    return problem("ROW_REFERENCE_REVIEW_REQUIRED", "Removing a group member would discard a citation or saved row reference. Review its anchors first.");
  }

  const anchorBundle = working.stash?.find((bundle) => bundle.rows.some((row) => row.id === group.rowIds[0]));
  if (!anchorBundle) return problem("STASH_GROUP_MEMBERS_INVALID", "The group's original saved-row bundle is missing.");
  for (const member of command.members) {
    const previous = stored.get(member.id);
    if (!previous) {
      if (member.stashOrigin) return problem("STASH_GROUP_MEMBERS_INVALID", "New group members cannot forge saved-return provenance.");
      anchorBundle.rows.push(structuredClone(member));
      continue;
    }
    if (previous.type !== member.type) {
      return problem("STASH_GROUP_MEMBERS_INVALID", "Existing saved members must keep their row identity and type.");
    }
    if (previous.type === "narration" && member.type === "narration" &&
        (previous.plainDirection !== member.plainDirection ||
          !sameAuthoringJsonV2(previous.attachedFootage, member.attachedFootage))) {
      return problem("STASH_ATTACHMENT_REVIEW_REQUIRED", "A group Save cannot silently change speech intent or owned footage. Use explicit review commands.");
    }
    if (previous.type === "visual_only" && member.type === "visual_only" &&
        (!sameAuthoringJsonV2(previous.researchClip, member.researchClip) ||
         !sameAuthoringJsonV2(previous.frameBinding, member.frameBinding) ||
         !sameAuthoringJsonV2(previous.payload, member.payload) ||
         !sameAuthoringJsonV2(previous.visualOnlyTiming, member.visualOnlyTiming))) {
      return problem("STASH_ATTACHMENT_REVIEW_REQUIRED", "Footage identity and source ranges require an explicit clip command, not a group member replacement.");
    }
    // Exact provenance is kept until an authored change marks an origin ineligible.
    const authoredBefore = structuredClone(previous);
    const authoredNext = structuredClone(member);
    delete authoredBefore.stashOrigin;
    delete authoredNext.stashOrigin;
    const edited = !sameAuthoringJsonV2(authoredBefore, authoredNext);
    const replacement = edited ? preserveStashOriginAfterEditV2(previous, structuredClone(member)) : structuredClone(previous);
    if (!currentIds.has(member.id) && replacement.stashOrigin?.kind !== "row" && replacement.stashOrigin) {
      replacement.stashOrigin.returnEligible = false;
    }
    // A surviving supporting anchor must still identify its original word/event.
    const inspect = (value: unknown, referenceRowId?: string): boolean => {
        if (!value || typeof value !== "object") return true;
        if (!Array.isArray(value) && ("blockId" in value && value.blockId === member.id || referenceRowId === member.id) &&
            "tokenId" in value && typeof value.tokenId === "string") {
          const tokens = replacement.type === "narration" ? replacement.tokens : [];
          const token = tokens.find((candidate) => candidate.id === value.tokenId);
          if (!token || "quotedWord" in value && token.value !== value.quotedWord) return false;
        }
        if (!Array.isArray(value) && "eventId" in value && typeof value.eventId === "string" &&
            previous.type === "narration" && previous.overlayEvents.some((event) => event.id === value.eventId) &&
            (replacement.type !== "narration" || !replacement.overlayEvents.some((event) => event.id === value.eventId))) {
          return false;
        }
        return Object.values(value).every((child) => inspect(child, referenceRowId));
    };
    if (allItems.some((item) => !inspect(item.placement) || !inspect(item.displayAttachment)) ||
        (working.rowReferences ?? []).some((reference) => reference.rowId === member.id && !inspect(reference.anchor, member.id))) {
      return problem("ROW_REFERENCE_REVIEW_REQUIRED", "A group edit would invalidate an existing citation or comment anchor.");
      }
    const bundle = working.stash!.find((candidate) => candidate.rows.some((row) => row.id === member.id))!;
    bundle.rows[bundle.rows.findIndex((row) => row.id === member.id)] = replacement;
  }

  // Remove the group metadata before using the regular protected row deletion.
  // No intermediate state is returned or revisioned; any refusal discards it all.
  removeGroup(working, group.id);
  if (deletedIds.length > 0) {
    const deleted = deleteRows(working, deletedIds);
    if ("code" in deleted) return deleted;
  }
  const insertion = outline.slice(0, existingPositions[0]).filter((entry) => !selected.has(entry.rowId)).length;
  const otherEntries = outline.filter((entry) => !selected.has(entry.rowId));
  const oldEntries = new Map(outline.map((entry) => [entry.rowId, entry] as const));
  otherEntries.splice(insertion, 0, ...command.members.map((member) => oldEntries.get(member.id) ?? {
    rowId: member.id, kind: "row" as const, sectionId: first.sectionId, parentRowId: first.parentRowId,
  }));
  working.stashOutline = otherEntries;
  if (command.members.length >= 2) {
    (working.stashGroups ??= []).push({ ...group, rowIds: proposedOrder as [string, string, ...string[]] });
  }
  return null;
}

function currentRowAudioWord(document: ScriptDocumentV2, point: MusicCueTimingV2["timelineIn"],
  affinity: "before" | "after", fresh = false) {
  if (!point || point.kind !== "word" || !plainObject(point.anchor) || point.anchor.affinity !== affinity) return null;
  const rowIndex = document.activeDraft.blocks.findIndex(row => row.id === point.anchor.blockId);
  const row = document.activeDraft.blocks[rowIndex];
  if (row?.type !== "narration" || fresh && row.version !== point.anchor.anchorVersion ||
      !isMusicCuePointCurrentV2(point, row)) return null;
  const order = wordBoundaryOrderV2(point.anchor, row);
  return order === null ? null : { rowIndex, order, rowId: row.id };
}

function orderedRowAudioWords(document: ScriptDocumentV2, start: ReturnType<typeof currentRowAudioWord>,
  end: ReturnType<typeof currentRowAudioWord>): boolean {
  return !!start && !!end && (start.rowIndex < end.rowIndex ||
    start.rowIndex === end.rowIndex && start.order < end.order) &&
    !document.activeDraft.blocks.slice(start.rowIndex, end.rowIndex + 1).some(row => row.type === "section");
}

function rowAudioWordRows(document: ScriptDocumentV2, timing: MusicCueTimingV2, fresh = false) {
  const start = currentRowAudioWord(document, timing.timelineIn, "before", fresh);
  const end = currentRowAudioWord(document, timing.timelineOut, "after", fresh);
  if ((Object.hasOwn(timing, "timelineIn") && !start) || (Object.hasOwn(timing, "timelineOut") && !end) ||
      (!start && !end) || (start && end && !orderedRowAudioWords(document, start, end))) return null;
  return { startRowId: (start ?? end)!.rowId, endRowId: (end ?? start)!.rowId };
}

/** Reuse the exact saved occurrence and existing word pins, not a source lookup or a new placement. */
function editSavedRowAudioV2(document: ScriptDocumentV2, expectedRevision: number, command: EditSavedRowAudioV2, verifiedSourceFrames?: number): RowEditResultV2 {
  const fail = (code: string, message: string) => refused(document, code, message);
  if (!isJsonValue(command) || !exactKeys(command, ["kind", "cueId", "expectedRevision", "edit"]) ||
      typeof command.cueId !== "string" || !plainObject(command.edit)) {
    return fail("ROW_COMMAND_INVALID", "Choose one saved audio occurrence and an exact edit.");
  }
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      expectedRevision === Number.MAX_SAFE_INTEGER || command.expectedRevision !== expectedRevision ||
      expectedRevision !== (document.rowEditRevision ?? 0)) {
    return fail("ROW_REVISION_STALE", "The script changed before this audio edit. Choose the occurrence again.");
  }
  const spans = document.rowAudioSpans ?? [];
  const index = spans.findIndex(span => span.id === command.cueId);
  const span = spans[index];
  const edit = command.edit;
  const shared = edit.kind === "level" || edit.kind === "fades" || edit.kind === "timing";
  if (!span || (!shared && (!span.role || span.role === "music"))) {
    return fail("ROW_AUDIO_NOT_FOUND", "Choose a saved audio occurrence that supports this edit.");
  }
  const working = structuredClone(document);
  // A document may reuse nested source, timing or settings objects across
  // occurrences. Clone the selected occurrence separately so edits cannot
  // follow shared object references into a neighbouring saved placement.
  const target = structuredClone(span);
  working.rowAudioSpans![index] = target;
  if (edit.kind === "delete") {
    if (!exactKeys(edit, ["kind"])) return fail("ROW_COMMAND_INVALID", "Choose one exact audio occurrence to remove.");
    working.rowAudioSpans!.splice(index, 1);
    if (!working.rowAudioSpans!.length) delete working.rowAudioSpans;
  } else if (edit.kind === "level") {
    if (!exactKeys(edit, ["kind", "level"]) || (edit.level !== "full" && edit.level !== "low")) {
      return fail("ROW_AUDIO_GAIN_INVALID", "Choose Full or Low.");
    }
    if (edit.level === (target.settings.level ?? "full")) return fail("ROW_EDIT_NO_CHANGE", "The audio level is unchanged.");
    if (edit.level === "low") target.settings.level = "low";
    else delete target.settings.level;
  } else if (edit.kind === "fades") {
    const { fadeInMs, fadeOutMs } = edit;
    if (!exactKeys(edit, ["kind", "fadeInMs", "fadeOutMs"]) ||
        ![fadeInMs, fadeOutMs].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 8000)) {
      return fail("ROW_COMMAND_INVALID", "Choose fade durations between zero and eight seconds in whole milliseconds.");
    }
    if (fadeInMs === target.settings.fadeInMs && fadeOutMs === target.settings.fadeOutMs) {
      return fail("ROW_EDIT_NO_CHANGE", "The audio fades are unchanged.");
    }
    delete target.settings.fadeInFrames;
    delete target.settings.fadeOutFrames;
    Object.assign(target.settings, { fadeInMs, fadeOutMs });
  } else if (edit.kind === "timing") {
    const timing = edit.timing;
    if (!exactKeys(edit, ["kind", "timing"]) || timing === null || typeof timing !== "object" ||
        Array.isArray(timing) || Object.keys(timing).length !== 3 ||
        Object.keys(timing).some(key => !["sourceInFrame", "sourceOutFrame", "timelineIn", "timelineOut"].includes(key))) {
      return fail("ROW_COMMAND_INVALID", "Set exactly three source or script timing points.");
    }
    const { sourceInFrame, sourceOutFrame } = timing;
    if ([sourceInFrame, sourceOutFrame].some(value => value !== undefined && (!Number.isSafeInteger(value) || value < 0)) ||
        sourceOutFrame === 0 || (sourceInFrame !== undefined && sourceOutFrame !== undefined && sourceOutFrame <= sourceInFrame) ||
        (verifiedSourceFrames !== undefined &&
          (sourceInFrame !== undefined && sourceInFrame >= verifiedSourceFrames || sourceOutFrame !== undefined && sourceOutFrame > verifiedSourceFrames))) {
      return fail("ROW_AUDIO_TRIM_INVALID", "Choose an ordered trim inside the verified source in whole frames.");
    }
    if (verifiedSourceFrames === undefined) {
      const priorIn = target.timing?.sourceInFrame ?? 0;
      const priorOut = target.timing?.sourceOutFrame;
      if ((sourceInFrame !== undefined && (priorOut === undefined
        ? sourceInFrame > priorIn : sourceInFrame < priorIn || sourceInFrame >= priorOut)) ||
        (sourceOutFrame !== undefined && (priorOut === undefined || sourceOutFrame > priorOut))) {
        return fail("ROW_AUDIO_TRIM_UNVERIFIED", "Choose a trim within the verified source window. Prepare the source to edit a wider window.");
      }
    }
    const rows = rowAudioWordRows(document, timing, true);
    if (!rows) {
      return fail("ROW_AUDIO_ANCHOR_INVALID", "Choose ordered current spoken words within one section.");
    }
    if (sameAuthoringJsonV2(target.timing, timing) && target.startRowId === rows.startRowId && target.endRowId === rows.endRowId && !target.review) {
      return fail("ROW_EDIT_NO_CHANGE", "The audio timing is unchanged.");
    }
    Object.assign(target, { timing: structuredClone(timing), ...rows });
    delete target.review;
  } else {
    if (!target.timing || target.review) return fail("ROW_AUDIO_REVIEW_REQUIRED", "Review the saved audio timing before editing it.");
    if (edit.kind === "move_endpoint") {
      if (!exactKeys(edit, ["kind", "endpoint", "point"]) ||
          (edit.endpoint !== "timelineIn" && edit.endpoint !== "timelineOut") ||
          !plainObject(edit.point) || !target.timing[edit.endpoint] ||
          !currentRowAudioWord(document, edit.point, edit.endpoint === "timelineIn" ? "before" : "after", true)) {
        return fail("ROW_AUDIO_ANCHOR_INVALID", "Choose a current spoken word at the appropriate audio boundary.");
      }
      const prior = target.timing[edit.endpoint];
      if (prior?.kind === "word" && prior.anchor.blockId === edit.point.anchor.blockId &&
          prior.anchor.tokenId === edit.point.anchor.tokenId && prior.anchor.affinity === edit.point.anchor.affinity &&
          prior.anchor.quotedWord === edit.point.anchor.quotedWord) return fail("ROW_EDIT_NO_CHANGE", "The audio boundary is unchanged.");
      target.timing[edit.endpoint] = structuredClone(edit.point);
    } else if (edit.kind === "gain") {
      if (!exactKeys(edit, ["kind", "gainDb"]) || !Number.isFinite(edit.gainDb) || edit.gainDb < -60 || edit.gainDb > 0) {
        return fail("ROW_AUDIO_GAIN_INVALID", "Choose a gain between −60 and 0 dB.");
      }
      const defaultGain = span.role === "ambience" ? -18 : span.role === "dialogue" ? -6 : -12;
      if (edit.gainDb === (span.settings.gainDb ?? defaultGain)) return fail("ROW_EDIT_NO_CHANGE", "The audio gain is unchanged.");
      target.settings.gainDb = edit.gainDb;
    } else if (edit.kind === "trim") {
      const fixedWindow = target.timing.sourceOutFrame !== undefined;
      if (!exactKeys(edit, ["kind", "sourceInFrame", ...(fixedWindow ? ["sourceOutFrame"] : [])]) ||
          !Number.isSafeInteger(edit.sourceInFrame) || edit.sourceInFrame < 0 ||
          (fixedWindow && (!Number.isSafeInteger(edit.sourceOutFrame) || edit.sourceOutFrame! <= edit.sourceInFrame))) {
        return fail("ROW_AUDIO_TRIM_INVALID", "Choose an ordered source trim in whole frames.");
      }
      const oldIn = target.timing.sourceInFrame;
      const oldOut = target.timing.sourceOutFrame;
      // A verified host clock authorizes a larger window. Without it, only
      // an inward fixed-window trim or reducing a previously saved range offset
      // is knowable from the authored pins alone.
      const verified = Number.isSafeInteger(verifiedSourceFrames) && verifiedSourceFrames! > 0;
      if (oldIn === undefined || fixedWindow && oldOut === undefined ||
          (verified ? edit.sourceInFrame >= verifiedSourceFrames! || fixedWindow && edit.sourceOutFrame! > verifiedSourceFrames! :
            fixedWindow ? edit.sourceInFrame < oldIn || edit.sourceOutFrame! > oldOut! : edit.sourceInFrame > oldIn)) {
        return fail("ROW_AUDIO_TRIM_UNVERIFIED", "Choose a trim within the verified source window. Prepare the source to edit a wider window.");
      }
      if (edit.sourceInFrame === target.timing.sourceInFrame && edit.sourceOutFrame === target.timing.sourceOutFrame) {
        return fail("ROW_EDIT_NO_CHANGE", "The audio trim is unchanged.");
      }
      target.timing.sourceInFrame = edit.sourceInFrame;
      if (fixedWindow) target.timing.sourceOutFrame = edit.sourceOutFrame!;
    } else return fail("ROW_COMMAND_INVALID", "Choose a supported audio edit.");
    const rows = rowAudioWordRows(document, target.timing);
    if (!rows) {
      return fail("ROW_AUDIO_ANCHOR_INVALID", "Choose ordered current spoken words within one section.");
    }
    if (edit.kind !== "move_endpoint" && (target.startRowId !== rows.startRowId || target.endRowId !== rows.endRowId)) {
      return fail("ROW_AUDIO_ANCHOR_INVALID", "Review the saved audio row anchors before changing its settings.");
    }
    Object.assign(target, rows);
  }
  working.rowEditRevision = expectedRevision + 1;
  const saved = serializedDocument(working);
  return saved && validateScriptDocumentV2(saved).valid
    ? { ok: true, document: saved, diagnostics: [] }
    : fail("ROW_CONTENT_INVALID", "The audio edit cannot be saved without changing other intent.");
}

/** One immutable local transaction. A refusal returns the original input object. */
export function applyRowEditV2(
  document: ScriptDocumentV2, expectedRevision: number, command: RowEditCommandV2,
  projectHoldMs = LEGACY_VISUAL_HOLD_MS,
  trustedRowAudioSource?: RowAudioSourceV2,
  eligibleMusicSources: readonly RowAudioSourceV2[] = [],
  verifiedRowAudioSourceFrames?: number,
  trustedTransitionSettings?: TrustedTransitionSettingsV2,
  trustedTransitionMenu?: TrustedTransitionMenuV2,
  trustedYouTubePresentation?: TrustedYouTubePresentationV2,
  pairedPresenterTakeIds?: ReadonlyMap<string, string>,
  // Exact previously saved intent, proved by the authorized document service.
  // Never sourced from a row command or browser-provided evidence.
  trustedYouTubeHistory?: YouTubePresentationV2,
  trustedStandaloneClipSound?: TrustedStandaloneClipSoundV2,
): RowEditResultV2 {
  if (!plainObject(command)) return refused(document, "ROW_COMMAND_INVALID", "Provide a row edit command.");
  try {
    if (isDraftSupportingCommand(command) && !validDraftSupportingCommand(command)) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide an exact Draft production note or citation command.");
    }
    if ((command.kind === "move_stash_research_item" || command.kind === "delete_stash_research_item") &&
        (!isJsonValue(command) || !isResearchStashCommandV2(command))) return refused(document, "ROW_COMMAND_INVALID", "Provide an exact saved Research occurrence and location.");
    if (command.kind === "set_visual_only_clip_audio_policy" && !validStandaloneClipSoundCommandV2(command)) {
      return refused(document, "ROW_COMMAND_INVALID", "Choose one exact standalone clip and sound policy.");
    }
    if (command.kind === "edit_intro_outro" && !validIntroOutroCommandV2(command)) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide one exact Intro or Outro change.");
    }
    if (command.kind === "set_transition_menu" && !validTransitionMenuCommand(command)) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide exact menu order and removal confirmations.");
    }
    if ((command.kind === "add_row_transition" || command.kind === "edit_row_transition" || command.kind === "remove_row_transition") && !validTransitionCommand(command)) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide the exact transition ID and current IDs and versions for its divider.");
    }
    if (command.kind === "stash_rows" && (!isJsonValue(command) ||
      !exactKeys(command, Object.hasOwn(command, "destination") ? ["kind", "rowIds", "bundleId", "destination"] : ["kind", "rowIds", "bundleId"]) ||
      !rowIdsPayload(command.rowIds) || typeof command.bundleId !== "string" || command.bundleId.length === 0 ||
      Object.hasOwn(command, "destination") && !stashReturnDestinationPayload(command.destination))) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide a valid Stash return and an exact optional outline drop destination.");
    }
    if (command.kind === "stash_selected_words" && (!isJsonValue(command) || !isStashSelectedWordsCommandV2(command))) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide one exact word selection, source row and unused Stash IDs.");
    }
    if (command.kind === "insert_stash_note_words" && (!isJsonValue(command) || !isInsertStashNoteWordsCommandV2(command))) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide one saved Stash note, receiving row and spoken-word gap.");
    }
    if (groupKind(command.kind) && !validGroupCommand(command)) return refused(document, "ROW_COMMAND_INVALID", "Provide an exact Stash group command with distinct row IDs and an unambiguous location.");
    if ((command.kind === "edit_row" || command.kind === "edit_narration_text" || command.kind === "create_row" || command.kind === "delete_rows") && !validAuthoredRowCommand(command)) return refused(document, "ROW_COMMAND_INVALID", "Provide a complete authored row edit command with exact row IDs and destinations.");
    if ((command.kind === "reorder_visual_only" || command.kind === "set_visual_only_hold" || command.kind === "set_visual_only_audio_match" || command.kind === "create_row_audio_span" || command.kind === "delete_row_audio_span" || command.kind === "add_visual_to_wordless_row" || command.kind === "set_wall_of_text_copy" || command.kind === "move_wordless_visual") && !validVisualOnlyCommand(command)) return refused(document, "ROW_COMMAND_INVALID", "Provide an exact visual order, hold, music cue, audio-match, or wordless picture command.");
    if (command.kind === "edit_youtube_presentation" && !validYouTubePresentationCommandV2(command)) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide an exact bounded presentation gesture and occurrence versions.");
    }
    if (command.kind === "edit_table_highlights" && !validTableHighlightCommandV2(command)) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide one exact Table highlight change and current occurrence versions.");
    }
    if (command.kind === "edit_presenter_choices" && (!isJsonValue(command) || !isPresenterChoicesCommandV2(command))) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide an exact list of take choice changes.");
    }
    if (command.kind === "rename_visual_placement" && !validRenameVisualPlacementCommand(command)) return refused(document, "ROW_COMMAND_INVALID", "Provide one visual placement and a text name, with no extra fields.");
    if (draftSectionKind(command.kind) && !validDraftSectionCommand(command)) return refused(document, "ROW_COMMAND_INVALID", "Provide an exact script section command with a valid ID, nonblank title, and current row gap.");
    if ((command.kind === "rename_stash_section" || command.kind === "delete_stash_section") && !validStashSectionChangeCommand(command)) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide an exact Stash section command with a valid section ID and, for rename, a nonblank title.");
    }
    if (attachmentKind(command.kind) && (!isJsonValue(command) || !validAttachmentCommand(command))) return refused(document, "ROW_COMMAND_INVALID", "Provide an exact footage attachment command.");
    if (command.kind === "place_stash_rows" &&
      (!isJsonValue(command) ||
        !exactKeys(command, Object.hasOwn(command, "includeDescendants") ? ["kind", "rowIds", "destination", "includeDescendants"] : ["kind", "rowIds", "destination"]) ||
        !rowIdsPayload(command.rowIds) || !rowGapPayload(command.destination) ||
        Object.hasOwn(command, "includeDescendants") && typeof command.includeDescendants !== "boolean")) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide a valid Stash placement with an optional boolean includeDescendants.");
    }
    if (command.kind === "set_stash_completion" &&
      (!isJsonValue(command) || !exactKeys(command, ["kind", "rowId", "completed"]) ||
      typeof command.rowId !== "string" || command.rowId.length === 0 || typeof command.completed !== "boolean")) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide an exact Stash note or clip completion change.");
    }
    if (isStageDirectionKind(command.kind) && !validStageDirectionCommand(command)) return refused(document, "ROW_COMMAND_INVALID", "Provide a complete stage-direction edit command.");
    if ((command.kind === "split_row" || command.kind === "join_rows") && (!isJsonValue(command) || !isSplitOrJoinCommandV2(command))) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide a complete split or join command: the row, the cursor or selected words, and for a split an unused new row ID.");
    }
  } catch {
    return refused(document, "ROW_COMMAND_INVALID", "Provide a complete row edit command with plain JSON values.");
  }
  if (command.kind === "edit_intro_outro") {
    if (expectedRevision !== (document.rowEditRevision ?? 0)) return refused(document, "ROW_EDIT_STALE", "The script changed. Try again on the current script.");
    const edited = editIntroOutroV2(document, command);
    if (!edited.ok) return refused(document, edited.code, edited.message);
    if (sameAuthoringJsonV2(edited.document, document)) return refused(document, "ROW_EDIT_NO_CHANGE", "The edit would leave the script unchanged.");
    edited.document.rowEditRevision = expectedRevision + 1;
    const saved = serializedDocument(edited.document);
    return saved ? { ok: true, document: saved, diagnostics: [] }
      : refused(document, "ROW_CONTENT_INVALID", "The Intro or Outro could not be saved.");
  }
  if (command.kind === "edit_saved_row_audio") return editSavedRowAudioV2(document, expectedRevision, command, verifiedRowAudioSourceFrames);
  let directAudio: NonNullable<ScriptDocumentV2["rowAudioSpans"]>[number] | undefined;
  if (command.kind === "place_direct_clip_audio") {
    const keys = ["kind", "cueId", "expectedRevision", "point", "endPoint", "sourceInFrame", "overlap",
      ...(Object.hasOwn(command, "sourceOutFrame") ? ["sourceOutFrame"] : [])];
    if (!trustedRowAudioSource || !isJsonValue(trustedRowAudioSource) || !isJsonValue(command) ||
        !exactKeys(command, keys) || !plainObject(command.overlap) || !exactKeys(command.overlap, ["kind"]) ||
        typeof command.cueId !== "string" || documentUuids(document).has(command.cueId.toLowerCase())) {
      return refused(document, "ROW_COMMAND_INVALID", "Choose a verified logged clip and a new audio cue ID.");
    }
    if (command.expectedRevision !== expectedRevision || expectedRevision !== (document.rowEditRevision ?? 0)) {
      return refused(document, "ROW_REVISION_STALE", "The script changed before audio-only placement.");
    }
    const plan = planDirectClipAudioV2(trustedRowAudioSource, command);
    if (!plan.ok) return refused(document, plan.code, plan.message);
    if (verifiedRowAudioSourceFrames !== undefined &&
        (command.sourceInFrame >= verifiedRowAudioSourceFrames ||
          (command.sourceOutFrame !== undefined && command.sourceOutFrame > verifiedRowAudioSourceFrames))) {
      return refused(document, "ROW_AUDIO_TRIM_INVALID", "Choose a trim within the verified logged clip audio.");
    }
    if (plan.command.kind === "place_row_audio") {
      return applyRowEditV2(document, expectedRevision, plan.command, projectHoldMs, trustedRowAudioSource,
        eligibleMusicSources, verifiedRowAudioSourceFrames, trustedTransitionSettings);
    }
    if (!orderedRowAudioWords(document, currentRowAudioWord(document, command.point, "before", true),
        currentRowAudioWord(document, command.endPoint, "after", true))) {
      return refused(document, "MUSIC_CUE_ANCHOR_INVALID", "Choose ordered current spoken words within one Draft section.");
    }
    directAudio = plan.span;
  }
  if (command.kind === "place_row_audio") {
    const ambience = command.role === "ambience";
    const dialogue = command.role === "dialogue";
    const keys = ["kind", "role", "cueId", "expectedRevision", "point", "sourceInFrame",
      ...(ambience ? ["endPoint", ...(command.exactEnd === undefined ? [] : ["exactEnd"])] : ["sourceOutFrame"])];
    if (dialogue) {
      keys.push("endPoint");
      if (Object.hasOwn(command, "acknowledgeNarrationOverlap")) keys.push("acknowledgeNarrationOverlap");
    }
    if (!trustedRowAudioSource || !isJsonValue(command) || !isJsonValue(trustedRowAudioSource) ||
        !exactKeys(command, keys) || !["effects", "ambience", "dialogue"].includes(command.role) ||
        !plainObject(command.point) || command.point.kind !== "word" ||
        !plainObject(command.point.anchor) || command.point.anchor.affinity !== "before" ||
        !Number.isSafeInteger(command.sourceInFrame) || command.sourceInFrame < 0 ||
        (ambience ? command.exactEnd !== undefined && command.exactEnd !== true :
          !Number.isSafeInteger(command.sourceOutFrame) || command.sourceOutFrame <= command.sourceInFrame)) {
      return refused(document, "ROW_COMMAND_INVALID", ambience ? "Choose a verified Ambience source and exact spoken-word range through the authorized host." : dialogue ? "Choose a verified audio source window and exact spoken-word start through the authorized host." : "Choose a verified Effects source window and an exact spoken-word start through the authorized host.");
    }
    if (command.expectedRevision !== expectedRevision || expectedRevision !== (document.rowEditRevision ?? 0)) {
      return refused(document, "ROW_REVISION_STALE", ambience ? "The row document changed before Ambience was placed." : dialogue ? "The row document changed before the audio was placed." : "The row document changed before the sound effect was placed.");
    }
    const blocks = document.activeDraft.blocks;
    const row = blocks.find((row) => row.id === command.point.anchor.blockId);
    if (row?.version !== command.point.anchor.anchorVersion || !isMusicCuePointCurrentV2(command.point, row)) {
      return refused(document, "MUSIC_CUE_ANCHOR_INVALID", ambience ? "Choose a current spoken word for the Ambience start." : dialogue ? "Choose a current spoken word for the audio start." : "Choose a current spoken word for the sound effect.");
    }
    if (ambience) {
      const end = command.endPoint;
      if (!plainObject(end) || end.kind !== "word" || !plainObject(end.anchor) || end.anchor.affinity !== "after") {
        return refused(document, "MUSIC_CUE_ANCHOR_INVALID", "Choose a current audible word end for Ambience.");
      }
      const last = blocks.find((block) => block.id === end.anchor.blockId);
      const firstIndex = blocks.indexOf(row);
      const lastIndex = last ? blocks.indexOf(last) : -1;
      if (!last || last.version !== end.anchor.anchorVersion || !isMusicCuePointCurrentV2(end, last) ||
          lastIndex < firstIndex || blocks.slice(firstIndex, lastIndex + 1).some((block) => block.type === "section") ||
          (row === last && row?.type === "narration" &&
            row.tokens.findIndex((token) => token.id === command.point.anchor.tokenId) >
            row.tokens.findIndex((token) => token.id === end.anchor.tokenId))) {
        return refused(document, "MUSIC_CUE_ANCHOR_INVALID", "Choose ordered current spoken words within one section for Ambience.");
      }
    }
    if (dialogue) {
      const end = command.endPoint;
      if (!plainObject(end) || end.kind !== "word" || !plainObject(end.anchor) || end.anchor.affinity !== "after" ||
          Object.hasOwn(command, "acknowledgeNarrationOverlap") && typeof command.acknowledgeNarrationOverlap !== "boolean") {
        return refused(document, "ROW_COMMAND_INVALID", "Choose the audible end of the last spoken word for Speech.");
      }
      const last = blocks.find((block) => block.id === end.anchor.blockId);
      const from = blocks.indexOf(row);
      const through = last ? blocks.indexOf(last) : -1;
      if (last?.version !== end.anchor.anchorVersion || !isMusicCuePointCurrentV2(end, last) ||
          through < from || blocks.slice(from, through + 1).some((block) => block.type === "section") ||
          row?.type === "narration" && row === last &&
            row.tokens.findIndex((token) => token.id === command.point.anchor.tokenId) > row.tokens.findIndex((token) => token.id === end.anchor.tokenId)) {
        return refused(document, "MUSIC_CUE_ANCHOR_INVALID", "Choose ordered current spoken words within one Draft section.");
      }
      if (command.acknowledgeNarrationOverlap !== true) {
        return { ok: false, document, diagnostics: [{ ...diagnostic("SPEECH_NARRATION_OVERLAP", "Speech will play over the existing narration. Confirm the overlap to place it without changing narration."), severity: "warning" }] };
      }
    }
  }
  if (command.kind === "move_music_cue_endpoint") {
    if (!isJsonValue(command) || !exactKeys(command, ["kind", "cueId", "endpoint", "point", "expectedRevision"]) ||
        typeof command.cueId !== "string" || !command.cueId ||
        (command.endpoint !== "timelineIn" && command.endpoint !== "timelineOut") ||
        !plainObject(command.point) || (command.point.kind !== "word" && command.point.kind !== "row_edge")) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide one exact music cue endpoint and gesture revision.");
    }
    return moveMusicCueEndpointV2(document, expectedRevision, command);
  }
  const before = validateScriptDocumentV2(document);
  // A concurrently removed cue leaves an explicit stale match. Keep the
  // document editable so the author can clear it; the compiler remains
  // fail-closed while the link is present.
  if (before.diagnostics.some((item) => ["SCHEMA_INVALID", "PAGE_PLACEMENT_INVALID", "ENTITY_ID_DUPLICATE", "BLOCK_ID_DUPLICATE", "ROW_REFERENCE_INVALID", "PLAIN_DIRECTION_INTENT_INVALID", "FOOTAGE_OWNER_DUPLICATE", "RESEARCH_CLIP_INVALID", "YOUTUBE_PRESENTATION_INVALID", "STASH_GROUP_INVALID", "STASH_VISUAL_CUE_INVALID", "RESEARCH_STASH_INVALID", "PRESENTER_CHOICES_INVALID", "CLEARED_NARRATION_INVALID", "WALL_OF_TEXT_NOT_EXCLUSIVE"].includes(item.code))) return { ok: false, document, diagnostics: before.diagnostics };
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== (document.rowEditRevision ?? 0) || expectedRevision === Number.MAX_SAFE_INTEGER) return refused(document, "ROW_REVISION_STALE", "The row document changed before this edit, or its revision cannot advance.");
  if (isDraftSupportingCommand(command)) return editDraftSupportingItem(document, expectedRevision, command);
  if (command.kind === "save_stash_group" && command.expectedRevision !== expectedRevision) {
    return refused(document, "ROW_REVISION_STALE", "A staged group Save must use the exact revision at which its member editor opened.");
  }

  // Existing single-member edit routes cannot bypass the group's atomic Save boundary.
  const grouped = new Set((document.stashGroups ?? []).flatMap((group) => group.rowIds));
  if ((command.kind === "edit_row" || command.kind === "edit_narration_text" || command.kind === "set_quote_passage_highlight" || command.kind === "rename_visual_placement" || command.kind === "reorder_visual_only" || command.kind === "set_visual_only_hold" || command.kind === "set_visual_only_audio_match" || command.kind === "add_visual_to_wordless_row" || command.kind === "set_wall_of_text_copy") && grouped.has(command.rowId) ||
    command.kind === "move_wordless_visual" && (grouped.has(command.sourceRowId) || grouped.has(command.destinationRowId)) ||
    isStageDirectionKind(command.kind) && grouped.has((command as StageDirectionEditCommandV2).blockId)) {
    return refused(document, "STASH_GROUP_ATOMIC_REQUIRED", "Edit grouped members with a single group Save, not an independent row command.");
  }
  if (command.kind === "trim_research_clip" && command.clipRowId !== undefined && (grouped.has(command.clipRowId) ||
    document.stash?.some((bundle) => bundle.rows.some((row) =>
      grouped.has(row.id) && row.type === "narration" && row.attachedFootage?.clip.id === command.clipRowId)))) {
    return refused(document, "STASH_GROUP_ATOMIC_REQUIRED", "Trim a grouped row's footage through the staged group editor, not an independent row edit.");
  }

  if (isStageDirectionKind(command.kind)) {
    const stageCommand = command as unknown as StageDirectionEditCommandV2;
    const row = document.activeDraft.blocks.find((block): block is NarrationBlockV2 => block.id === stageCommand.blockId && block.type === "narration") ??
      document.stash?.flatMap((bundle) => bundle.rows).find((item): item is NarrationBlockV2 => item.id === stageCommand.blockId && item.type === "narration");
    const edited = applyStageDirectionEditV2(document, row?.version ?? -1, stageCommand);
    if (!edited.ok) return { ok: false, document, diagnostics: edited.diagnostics };
    const stageResult = { ...edited.document, rowEditRevision: expectedRevision + 1 };
    invalidateChangedStashSourceLinksV2(document, stageResult);
    const serialized = serializedDocument(stageResult);
    return serialized
      ? { ok: true, document: serialized, diagnostics: [] }
      : refused(document, "ROW_CONTENT_INVALID", "The edited row must be losslessly representable as valid saved JSON.");
  }

  if (command.kind === "edit_row") {
    const bundle = document.stash?.find((candidate) => candidate.rows.some((row) => row.id === command.rowId));
    if (bundle) {
      try {
        return applyStashRowEditV2(document, expectedRevision, { bundleId: bundle.id, rowId: command.rowId, row: command.row });
      } catch {
        return refused(document, "ROW_CONTENT_INVALID", "The edited row must be losslessly representable as valid saved JSON.");
      }
    }
  }

  const working = structuredClone(document);
  const blocks = working.activeDraft.blocks;
  let moved: Row[] = [];
  let placementCounts: RowEditResultV2["placementCounts"];
  const stashWordPlacements: StashWordPlacementV2[] = [];
  let reversibleStashCopyId: string | undefined;
  let operationDiagnostics: AuthoringDiagnosticV2[] = [];
  if (command.kind === "edit_youtube_presentation") {
    const owner = findYouTubePresentationOwnerV2(working, command.rowId, command.payloadId);
    if (!owner || grouped.has(command.rowId)) return refused(document, "YOUTUBE_PRESENTATION_TARGET_INVALID",
      "Choose one active owned Research footage placement.");
    const { row, payload, researchClip, frameBinding, selectedSourceRange, sequence, slot } = owner;
    if (row.version !== command.expectedRowVersion ||
        (sequence?.version ?? null) !== command.expectedSequenceVersion ||
        (slot?.version ?? null) !== command.expectedSlotVersion ||
        [row.version, sequence?.version ?? 1, slot?.version ?? 1].some(v => !Number.isSafeInteger(v + 1))) {
      return refused(document, "YOUTUBE_PRESENTATION_STALE", "The placement changed before this gesture.");
    }
    const old = payload.youtubePresentation;
    const edit = command.edit;
    const restoring = trustedYouTubeHistory !== undefined &&
      (edit.kind === "set_authored" || edit.kind === "set_narration_authored");
    if (edit.kind === "set_enabled" && (old?.enabled ?? false) === edit.enabled) {
      return refused(document, "ROW_EDIT_NO_CHANGE", "Presentation is already in this state.");
    }
    const disabling = edit.kind === "set_enabled" && !edit.enabled;
    const proof = trustedYouTubePresentation;
    if (!disabling && (!proof || proof.documentId !== document.id || proof.rowEditRevision !== expectedRevision ||
        proof.rowId !== row.id || proof.payloadId !== payload.payloadId || proof.rowVersion !== row.version ||
        proof.sequenceVersion !== (sequence?.version ?? null) || proof.slotVersion !== (slot?.version ?? null) ||
        payload.pictureKind !== "clip" || !frameBinding || !selectedSourceRange ||
        !sameAuthoringJsonV2(proof.researchClip, researchClip) ||
        !sameAuthoringJsonV2(proof.frameBinding, frameBinding) ||
        !sameAuthoringJsonV2(proof.selectedSourceRange, selectedSourceRange) ||
        [proof.measuredPlayer, proof.measuredComment].some(rect => rect && rect.revisionId !== proof.capture.revisionId) ||
        (old && (!sameAuthoringJsonV2(old.capture, proof.capture) || !sameAuthoringJsonV2(old.template, proof.template))))) {
      return refused(document, "YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED", "Current verified source timing and immutable capture/template pins are required.");
    }
    if (!old && edit.kind !== "set_enabled") {
      return refused(document, "YOUTUBE_PRESENTATION_TARGET_INVALID", "Enable this placement before authoring its frames or highlights.");
    }
    const candidate: YouTubePresentationV2 = old ? structuredClone(old) : {
      enabled: false, capture: structuredClone(proof!.capture), template: structuredClone(proof!.template), frames: [], groups: [],
    };
    if (edit.kind === "set_enabled") {
      candidate.enabled = edit.enabled;
      if (edit.enabled && proof?.measuredPlayer) {
        candidate.player = { ...candidate.player, measured: structuredClone(proof.measuredPlayer) };
      }
      if (edit.enabled && proof?.measuredComment) candidate.topComment = structuredClone(proof.measuredComment);
    } else if (edit.kind === "set_player") {
      const player = { ...candidate.player };
      if (edit.rect) player.correction = { revisionId: candidate.capture.revisionId, ...edit.rect };
      else delete player.correction;
      if (Object.keys(player).length) candidate.player = player;
      else delete candidate.player;
    } else {
      const mode = youtubePresentationModeV2(old, row.type === "narration" && spokenTokensV2(row).length > 0);
      if (edit.kind === "set_narration_authored") {
        if (mode !== "narration" && !restoring) return refused(document, "YOUTUBE_PRESENTATION_REVIEW_REQUIRED", "Clear existing source cues before authoring narration cues.");
        if (edit.frames.length || edit.groups.length) candidate.narration = { frames: structuredClone(edit.frames), groups: structuredClone(edit.groups) };
        else delete candidate.narration;
      } else {
        if (mode !== "source" && !restoring) return refused(document, "YOUTUBE_PRESENTATION_REVIEW_REQUIRED", "This placement uses narration cues.");
        candidate.frames = structuredClone(edit.frames);
        candidate.groups = structuredClone(edit.groups);
      }
    }
    if (trustedYouTubeHistory !== undefined && (!restoring || !sameAuthoringJsonV2(candidate, trustedYouTubeHistory))) {
      return refused(document, "YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED", "The presentation is not the verified history state.");
    }
    if (sameAuthoringJsonV2(old, candidate)) return refused(document, "ROW_EDIT_NO_CHANGE", "Presentation is unchanged.");
    payload.youtubePresentation = candidate;
    // Check the complete shape before invoking the typed timing resolver.
    const candidateValidation = validateScriptDocumentV2(working);
    const invalid = candidateValidation.diagnostics.filter(d => ["SCHEMA_INVALID", "ENTITY_ID_DUPLICATE", "YOUTUBE_PRESENTATION_INVALID"].includes(d.code));
    if (invalid.length) return { ok: false, document, diagnostics: invalid };
    // A replay restores only an exact previously saved state (which may need
    // review); it does not assert that its old timing is currently valid.
    // A default camera needs no word timing, but it does need a verified range.
    const unverifiedRange = proof?.timing.status === "unavailable" && ["unbound_range", "invalid_range"].includes(proof.timing.reason);
    if (!disabling && !restoring && (unverifiedRange || !isDefaultYouTubeMoveV2(candidate))) {
      let ready: boolean;
      if (candidate.narration && youtubePresentationModeV2(candidate, false) === "narration") {
        const narrated = row.type === "narration" ? row : undefined;
        const coverage = narrated && slot ? youtubeNarrationCoverageV2(working, row.id, slot.id, payload.payloadId) : [];
        ready = edit.kind === "set_narration_authored"
          ? validYouTubeNarrationCueEditV2(candidate.narration, old?.narration, narrated, coverage)
          : youtubeNarrationCueProblemsV2(candidate.narration, narrated, coverage).length === 0;
      } else {
        ready = resolveYouTubePresentationV2(candidate, proof!.timing).status === "ready";
      }
      if (!ready) return refused(document, "YOUTUBE_PRESENTATION_REVIEW_REQUIRED", "The exact authored words or their timing need review.");
    }
    // Word identity did not change: fence narrated edits with slot/sequence
    // versions, without invalidating unrelated narration word anchors.
    if (sequence && slot) { sequence.version++; slot.version++; }
    else row.version++;
    markStashOriginEditedV2(row);
  } else if (command.kind === "edit_presenter_choices") {
    const problem = applyPresenterChoicesV2(working, command, documentUuids(document), pairedPresenterTakeIds);
    if (problem) return { ok: false, document, diagnostics: [problem] };
  } else if (command.kind === "move_stash_research_item" || command.kind === "delete_stash_research_item") {
    const error = editResearchStashItemsV2(working, command);
    if (error) return refused(document, "RESEARCH_STASH_INVALID", error);
  } else if (directAudio) {
    (working.rowAudioSpans ??= []).push(directAudio);
  } else if (command.kind === "place_row_audio") {
    if (typeof command.cueId !== "string" || documentUuids(document).has(command.cueId.toLowerCase())) {
      return refused(document, "ROW_COMMAND_INVALID", "Use a new occurrence ID.");
    }
    const rowId = command.point.anchor.blockId;
    (working.rowAudioSpans ??= []).push({
      id: command.cueId, role: command.role, startRowId: rowId,
      endRowId: command.role !== "effects" ? command.endPoint.anchor.blockId : rowId,
      source: structuredClone(trustedRowAudioSource!),
      settings: command.role === "ambience" ? { gainDb: -18, ...(command.exactEnd ? { exactEnd: true } : {}) } : command.role === "dialogue" ? { gainDb: -6, narrationOverlapAcknowledged: true } : { gainDb: -12 },
      timing: { sourceInFrame: command.sourceInFrame, timelineIn: structuredClone(command.point),
        ...(command.role === "ambience" ? { timelineOut: structuredClone(command.endPoint) } : { sourceOutFrame: command.sourceOutFrame, ...(command.role === "dialogue" ? { timelineOut: structuredClone(command.endPoint) } : {}) }) },
    });
  } else if (command.kind === "set_transition_menu") {
    const failure = applyTransitionMenu(document, working, command, trustedTransitionMenu);
    if (failure) return failure;
  } else if (command.kind === "add_row_transition" || command.kind === "edit_row_transition" || command.kind === "remove_row_transition") {
    const transitions = working.rowTransitions ?? [];
    const reviewed = command.kind === "remove_row_transition" && transitions.some((intent) =>
      intent.state === "needs_review" && intent.id === command.transitionId &&
      intent.fromRowId === command.fromRowId && intent.toRowId === command.toRowId);
    const divider = currentTransitionDivider(working, command.fromRowId, command.toRowId, reviewed);
    if (!divider) return refused(document, "ROW_TRANSITION_PAIR_INVALID", "Choose the opening divider, two consecutive rows, or an exact saved transition that needs review.");
    if (divider.from?.version !== command.expectedFromVersion || divider.to.version !== command.expectedToVersion) {
      return refused(document, "ROW_TRANSITION_STALE", "A neighboring row changed. Choose the current divider again.");
    }
    const selectedIndex = exactTransitionIndex(transitions, command.transitionId, command.fromRowId, command.toRowId);
    if (command.kind !== "remove_row_transition") {
      const deferred = trustedTransitionMenu?.authoringWithoutTarget === true && trustedTransitionMenu.target === undefined;
      const effect = command.kind === "add_row_transition"
        ? command.choice ? transitionMenuDescriptorV2(command.choice.menuId)?.effect : "Cross Dissolve"
        : transitions[selectedIndex]?.effect;
      const swish = effect === "Swish" ? "Swish" : undefined;
      const checkTiming = deferred && trustedTransitionMenu?.requirePreparedTiming === true &&
        authoringTransitionDividerShapeV2(divider, effect, false);
      if (!authoringTransitionDividerShapeV2(divider, effect, deferred)) {
        return refused(document, "ROW_TRANSITION_INELIGIBLE", (command.kind === "add_row_transition" ? fullSoundTransitionReasonV2(divider, swish) : undefined) ??
          (swish ? "Each row at this divider needs one full-row muted video clip, or On Camera for the whole row." : "Each row at this divider needs one full-row muted video clip for this transition."));
      }
      const fromId = divider.from?.id;
      const toId = divider.to.id;
      const selected = transitions[selectedIndex];
      if (command.kind === "add_row_transition") {
        if (documentUuids(document).has(command.transitionId.toLowerCase())) {
          return refused(document, "ROW_TRANSITION_ID_OCCUPIED", "Use a new transition ID.");
        }
        if (rowTransitionConflictsV2(transitions, fromId, toId)) {
          return refused(document, "ROW_TRANSITION_PAIR_OCCUPIED", "Review the existing transition before adding another one at this divider.");
        }
      } else if (!selected || selected.state !== "active" || selected.effect !== "Cross Dissolve" && selected.effect !== "Swish") {
        return refused(document, "ROW_TRANSITION_NOT_FOUND", "Choose the exact active Cross Dissolve or Swish at this divider.");
      }
      if (command.kind === "add_row_transition" && command.choice) {
        const descriptor = transitionMenuDescriptorV2(command.choice.menuId);
        if (!descriptor || !(trustedTransitionMenu?.menuIds ?? transitionMenuIdsV2(document.scriptSettings)).includes(command.choice.menuId)) {
          return refused(document, "ROW_TRANSITION_UNAVAILABLE", "Choose a verified effect in the current menu.");
        }
        const availability = transitionMenuRequestAvailabilityV2(command.choice.menuId, trustedTransitionMenu?.target, {
          placement: fromId === undefined ? "opening" : "adjacent", ...command.choice.settings,
        }, [], false, deferred);
        if (!availability.available) return refused(document, "ROW_TRANSITION_UNAVAILABLE", availability.reason);
        (working.rowTransitions ??= []).push({
          id: command.transitionId, ...(fromId === undefined ? {} : { fromRowId: fromId }), toRowId: toId,
          effect: descriptor.effect, settings: { ...command.choice.settings }, state: "active",
        });
        if (checkTiming && (swish || descriptor.effect === "Cross Dissolve")) {
          const { durationFrames, alignment } = command.choice.settings;
          const resolved = trustedTransitionSettings?.(working, {
            transitionId: command.transitionId, ...(fromId === undefined ? {} : { fromRowId: fromId }), toRowId: toId,
          }, { durationFrames, alignment });
          if (!resolved?.ok) return refused(document, "ROW_TRANSITION_UNAVAILABLE", resolved?.reason ??
            "Prepare current project timing and source evidence before choosing a transition.");
        } else if (!deferred) {
          const resolved = trustedTransitionMenu?.validateCandidate(document, working, [{ transitionId: command.transitionId, choice: command.choice }]);
          if (!resolved?.ok) return refused(document, "ROW_TRANSITION_UNAVAILABLE", resolved?.reason ?? "Qualified transition evidence is unavailable.");
        }
      } else if (command.kind === "edit_row_transition" && deferred && !checkTiming && selected && !swish) {
        const availability = transitionMenuRequestAvailabilityV2(CROSS_DISSOLVE_MENU_ID, undefined, {
          placement: fromId === undefined ? "opening" : "adjacent", ...command.settings,
        }, [], false, true);
        if (!availability.available) return refused(document, "ROW_TRANSITION_SETTINGS_INVALID", availability.reason);
        if (sameAuthoringJsonV2(selected.settings, command.settings)) {
          return refused(document, "ROW_EDIT_NO_CHANGE", "The edit would leave the saved transition unchanged.");
        }
        selected.settings = { ...command.settings };
      } else if (command.kind === "edit_row_transition" && swish && selected) {
        // Its measured lengths are fixed. A Build that finds too few spare frames makes a named Cut.
        const { durationFrames, alignment } = command.settings;
        const problem = swishSettingsProblemV2({ placement: fromId === undefined ? "opening" : "adjacent", durationFrames, alignment });
        if (problem) return refused(document, "ROW_TRANSITION_SETTINGS_INVALID", problem);
        if (sameAuthoringJsonV2(selected.settings, { durationFrames, alignment })) {
          return refused(document, "ROW_EDIT_NO_CHANGE", "The edit would leave the saved transition unchanged.");
        }
        selected.settings = { durationFrames, alignment };
      } else {
        if (command.kind === "add_row_transition" && (trustedTransitionMenu?.menuIds !== undefined || document.scriptSettings?.transitionMenu !== undefined)) {
          return refused(document, "ROW_TRANSITION_UNAVAILABLE", "Choose an explicit verified effect from the saved menu.");
        }
        const requested = command.kind === "edit_row_transition" ? command.settings : undefined;
        if (requested && (requested.durationFrames <= 0 || requested.durationFrames % 2 !== 0)) {
          return refused(document, "ROW_TRANSITION_SETTINGS_INVALID", "Choose a positive even frame duration.");
        }
        if (requested && fromId === undefined && (requested.durationFrames !== 24 || requested.alignment !== "right")) {
          return refused(document, "ROW_TRANSITION_SETTINGS_INVALID", "Opening fades support only 24 frames aligned right.");
        }
        if (!trustedTransitionSettings) {
          return refused(document, "ROW_TRANSITION_UNAVAILABLE", "Prepare current project timing and source evidence before choosing a transition.");
        }
        const resolved = trustedTransitionSettings(document, {
          transitionId: command.transitionId, ...(fromId === undefined ? {} : { fromRowId: fromId }), toRowId: toId,
        }, requested);
        if (!resolved.ok) return refused(document, "ROW_TRANSITION_UNAVAILABLE", resolved.reason);
        const settings = resolved.settings;
        if (!Number.isSafeInteger(settings.durationFrames) || settings.durationFrames <= 0 || settings.durationFrames % 2 !== 0 ||
            (settings.alignment !== "left" && settings.alignment !== "center" && settings.alignment !== "right") ||
            (fromId === undefined && (settings.durationFrames !== 24 || settings.alignment !== "right")) ||
            (requested ? settings.durationFrames !== requested.durationFrames || settings.alignment !== requested.alignment :
              fromId !== undefined && (settings.durationFrames > 12 || settings.alignment !== "center"))) {
          return refused(document, "ROW_TRANSITION_UNAVAILABLE", "Current transition evidence did not resolve the exact supported settings.");
        }
        const savedSettings = { durationFrames: settings.durationFrames, alignment: settings.alignment };
        if (command.kind === "edit_row_transition" && selected) {
          if (sameAuthoringJsonV2(selected.settings, savedSettings)) {
            return refused(document, "ROW_EDIT_NO_CHANGE", "The edit would leave the saved transition unchanged.");
          }
          selected.settings = savedSettings;
          // The same exact Build target governs changed settings as new
          // selections. Do not rewrite historic intent merely on read/Undo.
          if (trustedTransitionMenu && !deferred) {
            const qualified = trustedTransitionMenu.validateCandidate(document, working, [{
              transitionId: selected.id, choice: { menuId: CROSS_DISSOLVE_MENU_ID, settings: savedSettings },
            }]);
            if (!qualified.ok) return refused(document, "ROW_TRANSITION_UNAVAILABLE", qualified.reason);
          }
        } else {
          (working.rowTransitions ??= []).push({
            id: command.transitionId, ...(fromId === undefined ? {} : { fromRowId: fromId }), toRowId: toId,
            effect: "Cross Dissolve", settings: savedSettings, state: "active",
          });
          if (trustedTransitionMenu && !deferred) {
            const qualified = trustedTransitionMenu.validateCandidate(document, working, [{
              transitionId: command.transitionId, choice: { menuId: CROSS_DISSOLVE_MENU_ID, settings: savedSettings },
            }]);
            if (!qualified.ok) return refused(document, "ROW_TRANSITION_UNAVAILABLE", qualified.reason);
          }
        }
      }
    } else {
      if (selectedIndex < 0) return refused(document, "ROW_TRANSITION_NOT_FOUND", "The named transition is not saved for these rows.");
      transitions.splice(selectedIndex, 1);
      if (transitions.length === 0) delete working.rowTransitions;
    }
  } else if (command.kind === "stash_selected_words") {
    // Construct both sides before writing: an unsafe selection never leaves
    // half a note in Stash or removes only part of the narration text.
    const cut = prepareStashWordCutV2(document, command, documentUuids(document));
    if ("code" in cut) return { ok: false, document, diagnostics: [cut] };
    const index = blocks.findIndex((block) => block.id === command.rowId);
    blocks.splice(index, 1, cut.updated);
    const outline = ensureStashOutline(working);
    // Always prepend to unsectioned Stash (not the old afterRowId:null append
    // behaviour), preserving all existing section roots and child preorders.
    outline.unshift({ rowId: cut.saved.id, kind: cut.kind, sectionId: null, parentRowId: null });
    (working.stash ??= []).push({ id: command.bundleId, rows: [cut.saved], supportingItems: [] });
  } else if (command.kind === "insert_stash_note_words") {
    const entry = working.stashOutline?.find((candidate) => candidate.rowId === command.noteRowId);
    const source = stashRowById(working, command.noteRowId);
    const index = blocks.findIndex((block) => block.id === command.rowId);
    const target = blocks[index];
    if (!entry || entry.kind !== "note" || grouped.has(command.noteRowId) || source?.type !== "narration" || source.plainDirection !== true ||
      !source.text.trim() || source.tokens.length === 0) {
      return refused(document, "STASH_NOTE_CONTENT_INVALID", "Choose a nonblank Stash note with literal words.");
    }
    if (source.overlayEvents.length || source.annotations?.length || source.performanceBeats?.length ||
      source.unattachedVisuals?.length || hasPresenterChoicesV2(source)) {
      return refused(document, "STASH_NOTE_CONTENT_INVALID", "A note with additional word-owned objects needs an explicit placement review.");
    }
    if (target?.type !== "narration" || target.state !== "active" || target.plainDirection === true ||
      target.attachedFootage || !target.primaryVisualSequence) {
      return refused(document, "NARRATION_TEXT_TARGET_INVALID", "Choose an active spoken row with a supported visual sequence.");
    }
    if (!Number.isSafeInteger(target.version) || target.version === Number.MAX_SAFE_INTEGER ||
      !Number.isSafeInteger(target.primaryVisualSequence.version) || target.primaryVisualSequence.version === Number.MAX_SAFE_INTEGER) {
      return refused(document, "ROW_CONTENT_INVALID", "The receiving row version cannot advance.");
    }
    // Every use of the source note is a fresh occurrence. No link back to the
    // source is created: later edits/deletions cannot undo its completion.
    // Sorting acceptance can rewind rowEditRevision relative to an in-trial
    // edit. Include the edited row version and exact gap so a subsequent
    // insertion cannot mint the same owned token/clip identities.
    const copy = copyStashNoteAsSpokenV2(source,
      `${document.id}:${expectedRevision}:${source.id}:inline:${target.id}:${target.version}:${command.beforeTokenId}`);
    const spliced = spliceSpokenStashNoteV2(target, copy, command.beforeTokenId);
    if ("error" in spliced) return refused(document, "STASH_NOTE_INSERT_INVALID", spliced.error);
    const newIds = copy.tokens.map((token) => token.id);
    let picture: { id: string; payload: NarratedVisualPayloadV2; version: number } | undefined;
    if (source.attachedFootage) {
      if (!presentAttachedFootageForSortingV2(copy, true)) {
        return refused(document, "STASH_ATTACHMENT_VISUAL_CONFLICT", "The attached footage needs one unambiguous source slot and quiet or muted audio.");
      }
      const slot = copy.primaryVisualSequence?.slots[0];
      if (!slot || slot.kind !== "content" || slot.payload.kind !== "visual") {
        return refused(document, "STASH_ATTACHMENT_VISUAL_CONFLICT", "The note's attached footage could not be represented as a placed visual.");
      }
      const presentation = copy.attachedFootage?.clip.payload.youtubePresentation;
      if (presentation) slot.payload.youtubePresentation = structuredClone(presentation);
      picture = { id: slot.id, payload: slot.payload, version: slot.version };
      newIds.push(slot.id, slot.payload.payloadId);
    }
    const reserved = documentUuids(document);
    if (new Set(newIds.map((id) => id.toLowerCase())).size !== newIds.length ||
      newIds.some((id) => reserved.has(id.toLowerCase()))) {
      return refused(document, "STASH_WORD_ID_DUPLICATE", "A copied word or visual identity already belongs to another document entity.");
    }
    // Inline Stash insertion preserves every receiver token ID; none are reshaped.
    const coverage = reconcileNarrationTextCoverageV2(target, spliced.row, new Map());
    if (isCoverageRefusalV2(coverage)) return refused(document, coverage.code, coverage.message);
    const updated = spliced.row;
    updated.primaryVisualSequence!.slots = coverage.slots;
    if (coverage.unattachedVisuals.length) updated.unattachedVisuals = coverage.unattachedVisuals;
    else delete updated.unattachedVisuals;
    if (picture) {
      updated.unattachedVisuals = [...updated.unattachedVisuals ?? [], {
        slotId: picture.id, payload: picture.payload, version: picture.version,
      }];
      const attached = attachVisualV2(updated, picture.id, spliced.firstInsertedTokenId, spliced.firstInsertedTokenId);
      if (isCoverageRefusalV2(attached) || attached.unattached.length !== 0) {
        return refused(document, isCoverageRefusalV2(attached) ? attached.code : "STASH_ATTACHMENT_VISUAL_CONFLICT",
          isCoverageRefusalV2(attached) ? attached.message : "Adding footage would strand an existing visual.");
      }
      updated.primaryVisualSequence!.slots = attached.slots;
      updated.unattachedVisuals = (updated.unattachedVisuals ?? []).filter((item) => item.slotId !== picture.id);
      if (!updated.unattachedVisuals.length) delete updated.unattachedVisuals;
    }
    if (!sameAuthoringJsonV2(updated.primaryVisualSequence!.slots, target.primaryVisualSequence.slots)) {
      updated.primaryVisualSequence!.version += 1;
    }
    updated.version += 1;
    markStashOriginEditedV2(updated);
    blocks[index] = updated;
    const checklist = stashChecklistV2(source);
    stashWordPlacements.push({ noteRowId: source.id, sourceStamp: stashNoteContentStampV2(source),
      tokenIds: copy.tokens.map(({ id }) => id) });
    // Once an inline occurrence exists, no reversible whole-row copy may
    // uncheck the note on return. Preserve manual history, but retire the
    // earlier automaticCopyId (if any).
    source.stashChecklist = { completed: true, manualRevision: checklist.manualRevision };
  } else if (command.kind === "restore_stash" || command.kind === "restore_stash_rows") {
    const index = gapIndex(blocks, command.destination);
    if (index === null) return refused(document, "ROW_DESTINATION_INVALID", "Choose an exact current section gap.");
    const outline = ensureStashOutline(working);
    if (command.kind === "restore_stash") {
      const bundleIndex = working.stash?.findIndex((bundle) => bundle.id === command.bundleId) ?? -1;
      if (bundleIndex < 0) return refused(document, "ROW_DESTINATION_INVALID", "Choose an existing Stash bundle.");
      const bundle = working.stash![bundleIndex]!;
      moved = [...bundle.rows];
      const movedIds = new Set(moved.map((row) => row.id));
      const compactOrNested = outline.some((entry) => movedIds.has(entry.rowId) && (entry.kind !== "row" || entry.parentRowId !== null || outline.some((child) => isOutlineDescendant(child, entry.rowId, outlineMap(outline)))));
      if (compactOrNested) return refused(document, "STASH_OUTLINE_PLACEMENT_REQUIRED", "Use place_stash_rows for compact or nested Stash items so their source positions are preserved.");
      working.stash!.splice(bundleIndex, 1);
      for (const section of working.stashSections ?? []) section.rowIds = section.rowIds.filter((id) => !movedIds.has(id));
      working.stashOutline = outline.filter((entry) => !movedIds.has(entry.rowId));
      working.activeDraft.supportingItems.push(...bundle.supportingItems);
    } else {
      if (!Array.isArray(command.rowIds) || command.rowIds.length === 0 || command.rowIds.some((id) => typeof id !== "string") || new Set(command.rowIds).size !== command.rowIds.length) {
        return refused(document, "ROW_SELECTION_INVALID", "Select one or more distinct saved rows.");
      }
      const selected = new Set(command.rowIds);
      const stashRows = stashRowsInVisibleOrder(working);
      const byId = outlineMap(outline);
      const compactOrNested = command.rowIds.some((rowId) => {
        const entry = byId.get(rowId);
        return !entry || entry.kind !== "row" || entry.parentRowId !== null || outline.some((child) => isOutlineDescendant(child, rowId, byId));
      });
      if (compactOrNested) return refused(document, "STASH_OUTLINE_PLACEMENT_REQUIRED", "Use place_stash_rows for compact or nested Stash items so their source positions are preserved.");
      moved = stashRows.filter((row) => selected.has(row.id));
      if (moved.length !== selected.size) return refused(document, "ROW_SELECTION_INVALID", "Every selected row must still be in Stash.");
      const taken = takeStashRows(working, selected, stashRows.map((row) => row.id));
      if ("code" in taken) return { ok: false, document, diagnostics: [taken] };
      moved = taken.rows;
    }
    blocks.splice(index, 0, ...moved);
  } else if (command.kind === "create_section") {
    const index = gapIndex(blocks, command.destination);
    // A section divider cannot be at a document edge or replace an existing divider.
    if (index === null || blocks[index - 1]?.type === "section" || blocks[index]?.type === "section" ||
      blocks[index - 1]?.id !== command.destination.afterRowId || blocks[index]?.id !== command.destination.beforeRowId) {
      return refused(document, "ROW_DESTINATION_INVALID", "Create a section only at an exact gap between two adjacent rows in one section.");
    }
    if (blocks.some((block) => block.id === command.sectionId)) {
      return refused(document, "SECTION_ID_DUPLICATE", "A new section needs an unused block ID.");
    }
    blocks.splice(index, 0, {
      type: "section", id: command.sectionId, orderKey: `section-${command.sectionId}`, title: command.title, version: 1,
    });
  } else if (command.kind === "rename_section") {
    const heading = blocks.find((block): block is Extract<Block, { type: "section" }> =>
      block.type === "section" && block.id === command.sectionId);
    if (!heading) return refused(document, "ROW_SELECTION_INVALID", "Choose an existing section heading to rename.");
    if (heading.title === command.title) return refused(document, "ROW_EDIT_NO_CHANGE", "The section already has that title.");
    if (!Number.isSafeInteger(heading.version) || heading.version >= Number.MAX_SAFE_INTEGER) {
      return refused(document, "ROW_CONTENT_INVALID", "The section version cannot advance safely.");
    }
    heading.title = command.title;
    heading.version += 1;
  } else if (command.kind === "delete_section_break") {
    const index = blocks.findIndex((block) => block.type === "section" && block.id === command.sectionId);
    if (index < 0) return refused(document, "ROW_SELECTION_INVALID", "Choose an existing script section break to delete.");
    // Removing only the heading keeps all row objects, IDs, order and attached intent.
    // The shared relationship guard below refuses any newly ambiguous audio coverage.
    blocks.splice(index, 1);
  } else if (command.kind === "move_section") {
    const section = sections(blocks).find((part) => part.id === command.sectionId && part.id !== null);
    const headings = blocks.filter((block) => block.type === "section");
    const gap = headings.findIndex((heading, index) => heading.id === command.destination?.beforeSectionId && (headings[index - 1]?.id ?? null) === command.destination?.afterSectionId);
    const atEnd = command.destination?.beforeSectionId === null && (headings.at(-1)?.id ?? null) === command.destination?.afterSectionId;
    if (!section || gap < 0 && !atEnd || command.destination.afterSectionId === command.sectionId || command.destination.beforeSectionId === command.sectionId) return refused(document, "ROW_DESTINATION_INVALID", "Choose an exact section gap outside the moved section.");
    const index = atEnd ? blocks.length : blocks.findIndex((block) => block.id === headings[gap]!.id);
    const from = section.start - 1;
    const selected = blocks.splice(from, section.end - from);
    blocks.splice(index > from ? index - selected.length : index, 0, ...selected);
    moved = section.rows;
  } else if (command.kind === "move_rows" || command.kind === "stash_rows" || command.kind === "stash_group_rows") {
    const rows = selectedRows(blocks, command.rowIds);
    if (!rows) return refused(document, "ROW_SELECTION_INVALID", "Select an ordered contiguous run within one section.");
    moved = rows;
    // Reordering a Draft row retains the exact pending occurrence. Stashing it
    // changes ownership and must cancel the automatic default.
    if (command.kind !== "move_rows") {
      for (const row of rows) if (row.type === "visual_only") delete row.researchGapAudioDefaultPending;
    }
    const from = blocks.findIndex((block) => block.id === rows[0]!.id);
    if (command.kind === "move_rows") {
      const index = gapIndex(blocks, command.destination);
      if (index === null || rows.some((row) => row.id === command.destination.afterRowId || row.id === command.destination.beforeRowId)) return refused(document, "ROW_DESTINATION_INVALID", "Choose an exact current gap outside the moved rows.");
      blocks.splice(from, rows.length);
      blocks.splice(index > from ? index - rows.length : index, 0, ...rows);
    } else {
      if (typeof command.bundleId !== "string" || !command.bundleId || (working.stash ?? []).some((bundle) => bundle.id === command.bundleId)) {
        return refused(document, "ROW_COMMAND_INVALID", "Provide an unused Stash bundle ID.");
      }
      const onlyCopy = rows.length === 1 && command.kind === "stash_rows" && !command.destination &&
        rows[0]?.type === "narration" && rows[0].stashOrigin?.sourceNoteRowId ? rows[0] : null;
      const source = onlyCopy ? stashRowById(working, onlyCopy.stashOrigin!.sourceNoteRowId!) : undefined;
      const reversible = onlyCopy && source?.type === "narration" && onlyCopy.stashOrigin?.returnEligible &&
        !hasPresenterChoicesV2(onlyCopy) && onlyCopy.stashOrigin.sourceContentStamp === stashNoteContentStampV2(source);
      if (reversible && onlyCopy && source?.type === "narration") {
        if (audioSpanTouchesRows(working, new Set([onlyCopy.id]))) {
          return refused(document, "AUDIO_REVIEW_REQUIRED", "Review the audio crossing the copied note before returning it.");
        }
        if (hasExternalRowReferences(working, onlyCopy.id) || working.activeDraft.supportingItems.some((item) =>
          supportingRows(item, blocks).has(onlyCopy.id))) {
          return refused(document, "ROW_REFERENCE_REVIEW_REQUIRED", "Review external row or visual references before removing this copy.");
        }
        blocks.splice(from, 1);
        reversibleStashCopyId = onlyCopy.id;
        if (onlyCopy.tokens.length) stashWordPlacements.push({ noteRowId: source.id,
          sourceStamp: stashNoteContentStampV2(source), tokenIds: onlyCopy.tokens.map(({ id }) => id),
          reversibleCopyId: onlyCopy.id });
        const checklist = stashChecklistV2(source);
        if (onlyCopy.stashOrigin?.completionCaused && checklist.completed &&
          checklist.automaticCopyId === onlyCopy.id &&
          checklist.manualRevision === onlyCopy.stashOrigin.completionManualRevision) {
          source.stashChecklist = { completed: false, manualRevision: checklist.manualRevision };
        }
      } else {
      const selected = new Set(rows.map((row) => row.id));
      const items: SupportingItemV2[] = [];
      for (const item of working.activeDraft.supportingItems) {
        const refs = supportingRows(item, blocks);
        if (![...refs].some((id) => selected.has(id))) continue;
        if ([...refs].some((id) => !selected.has(id))) return refused(document, "ROW_REFERENCE_REVIEW_REQUIRED", "A supporting item crosses the selected bundle boundary. Review its anchors before stashing.");
        items.push(item);
      }
      const section = sections(blocks).find((part) => part.rows.includes(rows[0]!))!;
      const rowIndex = section.rows.indexOf(rows[0]!);
      const originalGap: RowGapV2 = { sectionId: section.id, afterRowId: section.rows[rowIndex - 1]?.id ?? null, beforeRowId: section.rows[rowIndex + rows.length]?.id ?? null };
      const following = blocks[from + rows.length];
      const originalFollowingSection = originalGap.beforeRowId === null && following?.type === "section"
        ? { rowId: rows[rows.length - 1]!.id, sectionId: following.id }
        : undefined;
      const outline = ensureStashOutline(working);
      const reattached = new Set<string>();
      for (const row of rows) {
        if (row.type !== "visual_only" || !row.stashOrigin?.originalAttachedNoteRowId) continue;
        const origin = row.stashOrigin;
        const ownerId = origin.originalAttachedNoteRowId;
        if (!ownerId) continue;
        const owner = compactNote(working, ownerId);
        const ownerEntry = outline.find((entry) => entry.rowId === ownerId);
        const ownerAnchors = ownerEntry ? outlineSiblingAnchors(outline, ownerId) : null;
        const ownerUnmoved = !!owner && !!ownerEntry && ownerEntry.sectionId === origin.sectionId &&
          ownerEntry.parentRowId === origin.originalAttachedNoteParentRowId &&
          (origin.originalAttachedNoteAfterSiblingRowId === null ||
            origin.originalAttachedNoteAfterSiblingRowId === ownerAnchors?.afterSiblingRowId) &&
          (origin.originalAttachedNoteBeforeSiblingRowId === null ||
            origin.originalAttachedNoteBeforeSiblingRowId === ownerAnchors?.beforeSiblingRowId);
        // A deliberate Stash outline drop always wins over auto-reattachment,
        // even when the historical note's footage slot is still empty.
        if ((command.kind === "stash_group_rows" || !command.destination) && origin.returnEligible && ownerUnmoved && !owner.attachedFootage) {
          if (hasExternalRowReferences(working, row.id) || items.some((item) => supportingRows(item, blocks).has(row.id))) {
            return refused(document, "ROW_REFERENCE_REVIEW_REQUIRED", "The independently placed footage has references that cannot be transferred into an attachment.");
          }
          const attached = structuredClone(row);
          delete attached.stashOrigin;
          if (!normalizeAttachedClipAudioV2(attached)) return refused(document, "STASH_ATTACHMENT_VISUAL_CONFLICT", "The attached footage cannot be represented safely.");
          owner.attachedFootage = { clip: attached };
          reattached.add(row.id);
          continue;
        }
        if (!ownerUnmoved && (!owner || !!ownerEntry)) {
          // Original owner was deleted, moved, or the occurrence was edited.
          // Reuse anchored return ordering to the ORIGINAL location; ambiguity
          // refuses the transaction rather than choosing another note.
          if (!owner || ownerEntry) {
            origin.parentRowId = origin.originalAttachedNoteParentRowId ?? null;
            origin.afterSiblingRowId = origin.originalAttachedNoteAfterSiblingRowId ?? null;
            origin.beforeSiblingRowId = origin.originalAttachedNoteBeforeSiblingRowId ?? null;
          }
        }
      }
      const ordinaryReturns = rows.filter((row) => !reattached.has(row.id));
      if (command.kind === "stash_group_rows" && reattached.size) {
        return refused(document, "STASH_GROUP_ATTACHMENT_REVIEW_REQUIRED", "A group must retain each selected row; returning separate footage to its old note would change membership.");
      }
      // A multi-row/grouped return, edited copy, or missing/changed source is
      // preserved as a complete saved row; its old source is never re-created.
      for (const row of ordinaryReturns) {
        if (!row.stashOrigin?.sourceNoteRowId) continue;
        row.stashOrigin.returnEligible = false;
        // A copied note is now an ordinary authored row. Its active visual
        // (including a move or deletion) is authoritative, not the note's
        // attachment mirror. The independently retained source note is untouched.
        if (row.type === "narration") {
          const clip = row.attachedFootage?.clip;
          if (clip?.payload.youtubePresentation) {
            const slots = row.primaryVisualSequence?.slots ?? [];
            const slot = slots.find(item => item.kind === "content" && item.payload.kind === "visual" &&
              sameAuthoringJsonV2(item.payload, mirroredAttachmentPayload(row.id, clip, item.id)));
            if (slot?.kind !== "content" || slot.payload.kind !== "visual") {
              return refused(document, "YOUTUBE_PRESENTATION_REVIEW_REQUIRED",
                "The copied note's footage changed. Review the saved presentation before returning it as a full row.");
            }
            // The copy's clip ceases to be the owner; the former mirror now
            // becomes an ordinary primary visual with the same authored IDs.
            slot.payload.youtubePresentation = structuredClone(clip.payload.youtubePresentation);
          }
          delete row.attachedFootage;
        }
      }
      const returnedOutline = planStashReturn(working, ordinaryReturns, outline,
        command.kind === "stash_rows" ? command.destination : undefined, command.kind === "stash_group_rows");
      if (!returnedOutline) return refused(document, "STASH_ORIGIN_DESTINATION_INVALID", "The requested Stash outline destination, return hierarchy, or attachment ownership cannot be preserved.");
      for (const row of rows) {
        if (row.type === "narration" && !row.stashOrigin?.sourceNoteRowId && !parkAttachedFootageForSortingV2(row)) {
          return refused(document, "STASH_ATTACHMENT_VISUAL_CONFLICT", "The attached footage's active visual slot changed; review it before returning the note.");
        }
      }
      blocks.splice(from, rows.length);
      working.activeDraft.supportingItems = working.activeDraft.supportingItems.filter((item) => !items.includes(item));
      for (const row of rows) delete row.stashOrigin;
      if (ordinaryReturns.length) (working.stash ??= []).push({ id: command.bundleId, rows: [ordinaryReturns[0]!, ...ordinaryReturns.slice(1)], supportingItems: items, originalGap,
        ...(originalFollowingSection && ordinaryReturns.at(-1)?.id === originalFollowingSection.rowId ? { originalFollowingSection } : {}),
      });
      working.stashOutline = returnedOutline;
      if (command.kind === "stash_group_rows") {
        const problem = formStashGroup(working, command.rowIds, command.groupId, command.createdBy, command.createdAt, {
          sectionId: command.sectionId, parentRowId: command.parentRowId, afterRowId: command.afterRowId,
        });
        if (problem) return refused(document, "STASH_GROUP_INVALID", problem);
      }
      }
    }
  } else if (command.kind === "group_stash_rows") {
    const problem = formStashGroup(working, command.rowIds, command.groupId, command.createdBy, command.createdAt);
    if (problem) return refused(document, "STASH_GROUP_INVALID", problem);
  } else if (command.kind === "move_stash_group") {
    const group = groupById(working, command.groupId);
    if (!group) return refused(document, "STASH_GROUP_NOT_FOUND", "Choose an existing saved group.");
    if (audioSpanTouchesRows(working, new Set(group.rowIds))) return refused(document, "AUDIO_REVIEW_REQUIRED", "Review group audio intent before moving these saved rows.");
    const problem = relocateGroupRows(working, group.rowIds, command.sectionId, command.parentRowId, command.afterRowId);
    if (problem) return refused(document, "STASH_GROUP_DESTINATION_INVALID", problem);
    moved = group.rowIds.map((rowId) => stashRowById(working, rowId)!);
  } else if (command.kind === "ungroup_stash_group") {
    if (!groupById(working, command.groupId)) return refused(document, "STASH_GROUP_NOT_FOUND", "Choose an existing saved group.");
    removeGroup(working, command.groupId);
  } else if (command.kind === "delete_stash_group") {
    const group = groupById(working, command.groupId);
    if (!group) return refused(document, "STASH_GROUP_NOT_FOUND", "Choose an existing saved group.");
    removeGroup(working, command.groupId);
    const deleted = deleteRows(working, group.rowIds);
    if ("code" in deleted) return { ok: false, document, diagnostics: [deleted] };
    moved = deleted.rows;
  } else if (command.kind === "place_stash_group") {
    const group = groupById(working, command.groupId);
    if (!group) return refused(document, "STASH_GROUP_NOT_FOUND", "Choose an existing saved group.");
    const index = gapIndex(blocks, command.destination);
    if (index === null) return refused(document, "ROW_DESTINATION_INVALID", "Choose an exact current Draft gap.");
    const outline = ensureStashOutline(working);
    for (const rowId of group.rowIds) {
      const entry = outline.find((item) => item.rowId === rowId)!;
      const anchors = outlineSiblingAnchors(outline, rowId)!;
      const row = stashRowById(working, rowId)!;
      row.stashOrigin = { kind: "row", parentRowId: entry.parentRowId, sectionId: entry.sectionId,
        ...anchors, returnEligible: true };
      if (row.type === "narration" && !presentAttachedFootageForSortingV2(row, true)) {
        return refused(document, "STASH_ATTACHMENT_VISUAL_CONFLICT", "The attached footage cannot be represented safely in the active row's visual slot.");
      }
    }
    const order = stashRowsInVisibleOrder(working).map((row) => row.id);
    removeGroup(working, command.groupId);
    const taken = takeStashRows(working, new Set(group.rowIds), order);
    if ("code" in taken) return { ok: false, document, diagnostics: [taken] };
    moved = taken.rows;
    blocks.splice(index, 0, ...moved);
  } else if (command.kind === "save_stash_group") {
    const problem = saveStashGroup(working, command);
    if (problem) return { ok: false, document, diagnostics: [problem] };
    // All surviving and removed members participate in relationship/audio review.
    moved = document.stash?.flatMap((bundle) => bundle.rows).filter((row) => command.expectedRowIds.includes(row.id)) ?? [];
  } else if (command.kind === "edit_narration_text") {
    const index = blocks.findIndex((block) => block.id === command.rowId);
    const block = blocks[index];
    if (!block) return refused(document, "ROW_NOT_FOUND", "Choose an existing active Draft narration row.");
    const restored = block.type === "visual_only" && block.clearedNarration
      ? restoreClearedNarration(block, block.clearedNarration) : null;
    if (restored && !("type" in restored)) return { ok: false, document, diagnostics: [restored] };
    const current = restored ?? block;
    if (current.type !== "narration" || current.state !== "active" || current.plainDirection === true) {
      return refused(document, "NARRATION_TEXT_TARGET_INVALID", "Only active ordinary narration rows can be edited with a text splice.");
    }
    if (!Number.isSafeInteger(current.version) || current.version === Number.MAX_SAFE_INTEGER) {
      return refused(document, "NARRATION_TEXT_REVISION_INVALID", "The narration row version cannot advance.");
    }
    const splice = spliceNarrationTextV2(current, command, {
      documentId: document.id, revision: expectedRevision, reservedIds: documentUuids(document),
    });
    if (!splice.ok) return refused(document, splice.code, splice.message);
    const wordless = splice.row.text === "" ? clearToVisualOnlyRow(current) : null;
    if (restored) {
      blocks[index] = { ...splice.row, version: current.version + 1 };
    } else if (wordless) {
      if (!("type" in wordless)) return { ok: false, document, diagnostics: [wordless] };
      blocks[index] = wordless;
    } else {
      const coverage = reconcileNarrationTextCoverageV2(current, splice.row, splice.reshapedTokenIds);
      if (isCoverageRefusalV2(coverage)) return refused(document, coverage.code, coverage.message);
      const row = { ...splice.row, version: current.version + 1,
        primaryVisualSequence: {
          ...current.primaryVisualSequence!, slots: coverage.slots,
          version: current.primaryVisualSequence!.version +
            (sameAuthoringJsonV2(coverage.slots, current.primaryVisualSequence!.slots) ? 0 : 1),
        },
      };
      if (coverage.unattachedVisuals.length > 0) row.unattachedVisuals = coverage.unattachedVisuals;
      else delete row.unattachedVisuals;
      // Notes and citations keep their own policy: an edited word unplaces them below.
      if (!refreshTypedWordsV2(current, row, splice.reshapedTokenIds, working.activeDraft.supportingItems.filter((item) =>
        item.placement.kind !== "unplaced" && !recoverableSupportingPlacement(item)), working.rowAudioSpans ?? [])) {
        return refused(document, "TABLE_HIGHLIGHT_STALE", "An overlay or other item on these words cannot advance its version.");
      }
      blocks[index] = row;
    }
    const nextRow = blocks[index];
    if (nextRow.type === "narration" || nextRow.type === "visual_only") {
      try {
        for (const { payload } of pageCueRowPayloads(nextRow)) {
          const pruned = prunePageCues(payload, anchor => nextRow.type === "narration" &&
            isWordAnchorCurrentV2(anchor, nextRow));
          if (pruned !== payload) Object.assign(payload, pruned);
        }
      } catch {
        return refused(document, "PAGE_CUE_VERSION_EXHAUSTED", "The Page cue placement version cannot advance.");
      }
    }
    const lostIds = new Set([...splice.deletedTokenIds, ...splice.reshapedTokenIds.keys()]);
    const nextTokens = new Map(splice.row.tokens.map((token) => [token.id, token]));
    for (const token of current.tokens) {
      const next = nextTokens.get(token.id);
      if (!next || next.value !== token.value || next.spoken !== token.spoken) lostIds.add(token.id);
    }
    for (const item of working.activeDraft.supportingItems) {
      if (!recoverableSupportingPlacement(item)) continue;
      const tokens = supportingTextTokens(item, current);
      if (tokens.length === 0 || !isSupportingPlacementCurrentV2(item, document)) continue;
      if (!tokens.some((id) => lostIds.has(id)) && isSupportingPlacementCurrentV2(item, working)) continue;
      const problem = unplaceSupportingItem(item, "The exact anchored narration text was removed or reshaped.");
      if (problem) return { ok: false, document, diagnostics: [problem] };
    }
  } else if (command.kind === "set_stash_completion") {
    const entry = working.stashOutline?.find((candidate) => candidate.rowId === command.rowId);
    const row = stashRowById(working, command.rowId);
    if (!entry || !["note", "clip"].includes(entry.kind) ||
      !row || row.type !== "narration" && row.type !== "visual_only") {
      return refused(document, "STASH_CHECKLIST_ITEM_INVALID", "Check a saved Stash note or standalone clip, not a full saved row.");
    }
    const checklist = stashChecklistV2(row);
    if (checklist.completed === command.completed) return refused(document, "ROW_EDIT_NO_CHANGE", "The Stash checkbox already has this state.");
    if (checklist.manualRevision === Number.MAX_SAFE_INTEGER) return refused(document, "STASH_CHECKLIST_REVISION_EXHAUSTED", "Manual checkbox history cannot advance.");
    row.stashChecklist = { completed: command.completed, manualRevision: checklist.manualRevision + 1 };
  } else if (command.kind === "set_quote_passage_highlight") {
    if (typeof command.enabled !== "boolean" || !exactKeys(command, ["kind", "rowId", "payloadId", "overlayId", "enabled"])) {
      return refused(document, "ROW_COMMAND_INVALID", "Choose one quote background and whether to highlight its passage.");
    }
    const row = blocks.find(block => block.type === "narration" && block.id === command.rowId);
    if (row?.type !== "narration" || row.state !== "active") return refused(document, "ROW_NOT_FOUND", "Choose a quote background in an active row.");
    const slot = row.primaryVisualSequence?.slots.find(slot =>
      slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.payloadId === command.payloadId);
    const owners = row.overlayEvents.filter(({ quoteBox }) => quoteBox?.backgroundPayloadId === command.payloadId);
    const owner = owners.find(({ id }) => id === command.overlayId);
    const box = owner?.quoteBox;
    if (!owner || !box) return refused(document, "QUOTE_PASSAGE_UNAVAILABLE", "This quote no longer owns the background.");
    if (command.enabled) {
      if (owners.length !== 1) return refused(document, "QUOTE_PASSAGE_UNAVAILABLE", "Highlighting needs a background for just one quote.");
      if (slot?.kind !== "content" || slot.payload.kind !== "visual" || !isQuoteBackground(slot.payload)) {
        return refused(document, "QUOTE_PASSAGE_UNAVAILABLE", "Choose a still image background for this quote.");
      }
      if (!quotePassageEvidence(box)) return refused(document, "QUOTE_PASSAGE_EVIDENCE_REQUIRED",
        "Research could not verify a saved passage picture and highlight rectangles for this quote.");
    }
    if (Boolean(box.highlightPassage) === command.enabled) return refused(document, "ROW_EDIT_NO_CHANGE", "The passage already has that setting.");
    if (command.enabled) {
      box.highlightPassage = true;
      // The blur would hide the highlight, so a quote uses one or the other. Its amounts are kept.
      if (owner.backgroundEffect) owner.backgroundEffect.enabled = false;
    } else delete box.highlightPassage;
    owner.version += 1;
    row.version += 1;
    markStashOriginEditedV2(row);
  } else if (command.kind === "rename_visual_placement") {
    const row = [...blocks, ...(working.stash ?? []).flatMap((bundle) => bundle.rows)]
      .find((item): item is NarrationBlockV2 | VisualOnlyBlockV2 =>
        item.id === command.rowId && (item.type === "narration" || item.type === "visual_only"));
    if (!row) return refused(document, "ROW_NOT_FOUND", "Choose an existing visual row in Draft or Stash.");
    const candidates = rowVisualPlacements(row).filter((item) => item.payloadId === command.payloadId);
    if (candidates.length !== 1) return refused(document, "VISUAL_NOT_FOUND", "Choose exactly one visual placement in this row.");
    const payload = candidates[0]!;
    if (payload.pictureKind !== "clip" && payload.pictureKind !== "image") {
      return refused(document, "VISUAL_RENAME_UNSUPPORTED", "Only Footage and Still Image placements can have custom names.");
    }
    const name = command.name.trim();
    if ((payload.displayName ?? "") === name) return refused(document, "ROW_EDIT_NO_CHANGE", "This placement already has that name.");
    if (name) payload.displayName = name;
    else delete payload.displayName;
    // Attached footage has one visible mirrored slot and one owned source payload.
    // Keep both names aligned without touching the source's media reference.
    const attached = row.type === "narration" ? row.attachedFootage : undefined;
    if (row.type === "narration" && attached &&
      row.primaryVisualSequence?.slots.some((slot) => slot.kind === "content" && slot.payload === payload &&
        payload.payloadId === attachedVisualPayloadId(row.id, attached.clip.id, slot.id))) {
      if (name) attached.clip.payload.displayName = name;
      else delete attached.clip.payload.displayName;
    }
    markStashOriginEditedV2(row);
  } else if (command.kind === "create_row_audio_span") {
    const row = blocks.find((block) => block.id === command.rowId);
    if (!row || row.type === "section" || row.version !== command.expectedRowVersion ||
        row.type === "narration" && (row.state !== "active" || row.plainDirection === true || spokenTokensV2(row).length === 0)) {
      return refused(document, "MUSIC_CUE_ROW_INVALID", "Choose the start of a current timed Draft row.");
    }
    const source = eligibleMusicSources.find((candidate) => sameAuthoringJsonV2(candidate, command.source));
    if (!source) return refused(document, "MUSIC_CUE_SOURCE_UNAVAILABLE", "Choose an eligible music source from this project.");
    if (documentUuids(document).has(command.cueId.toLowerCase()) ||
        [source.mediaReferenceId, source.artifactId].some((id) => id.toLowerCase() === command.cueId.toLowerCase())) {
      return refused(document, "MUSIC_CUE_ID_OCCUPIED", "Use a new music cue ID.");
    }
    const { from, through } = command;
    const pinned = (point: typeof from, edge: "start" | "end") => point?.kind === "row_edge"
      ? point.blockId === row.id && point.edge === edge
      : point?.kind === "word" && point.anchor.blockId === row.id && point.anchor.affinity === (edge === "start" ? "before" : "after") &&
        isMusicCuePointCurrentV2(point, row);
    if (from && through && !(pinned(from, "start") && pinned(through, "end") &&
        (from.kind !== "word" || through.kind !== "word" || orderedRowAudioWords(document,
          currentRowAudioWord(document, from, "before", true), currentRowAudioWord(document, through, "after", true))))) {
      return refused(document, "MUSIC_CUE_ANCHOR_INVALID", "Choose ordered current spoken words in this row.");
    }
    // Initial intent uses the existing bounded row-span planner: from the
    // row's start to its end, source starts at zero and short audio is not
    // looped. No guessed source length, frame clock or change to still holds.
    // #587's explicit three-pin timing can be set later by its existing editor.
    (working.rowAudioSpans ??= []).push({
      id: command.cueId, startRowId: row.id, endRowId: row.id,
      source: structuredClone(source), settings: { gainDb: ROW_AUDIO_NOMINAL_GAIN_DB[command.startingLevelRole ?? "music"] },
      ...(from && through ? { timing: { sourceInFrame: 0, timelineIn: structuredClone(from), timelineOut: structuredClone(through) } } : {}),
    });
  } else if (command.kind === "delete_row_audio_span") {
    const spanIndex = working.rowAudioSpans?.findIndex((span) => span.id === command.cueId) ?? -1;
    if (spanIndex < 0) return refused(document, "MUSIC_CUE_NOT_FOUND", "Choose an existing music cue to remove.");
    const matched = [...blocks, ...(working.stash ?? []).flatMap((bundle) => bundle.rows)].flatMap((block) => {
      if (block.type !== "visual_only") return [];
      const visuals = [
        { payload: block.payload, visualOnlyTiming: block.visualOnlyTiming },
        ...(block.additionalVisuals ?? []),
      ];
      return visuals.some((visual) => visual.visualOnlyTiming.matchAudioDuration?.cueId === command.cueId)
        ? [{ block, visuals }] : [];
    });
    if (matched.some(({ block }) => block.version === Number.MAX_SAFE_INTEGER)) {
      return refused(document, "ROW_CONTENT_INVALID", "A matched visual row cannot advance its version safely.");
    }
    working.rowAudioSpans!.splice(spanIndex, 1);
    if (working.rowAudioSpans!.length === 0) delete working.rowAudioSpans;
    for (const { block, visuals } of matched) {
      let restored = false;
      for (const visual of visuals) {
        if (visual.visualOnlyTiming.matchAudioDuration?.cueId !== command.cueId) continue;
        const restoredMilliseconds = visual.visualOnlyTiming.durationOverrideMs ?? 4000;
        visual.visualOnlyTiming = {
          kind: "visual_only", durationOverrideMs: restoredMilliseconds,
          ...(visual.visualOnlyTiming.systemPreservedDefaultHold ? { systemPreservedDefaultHold: true } : {}),
        };
        operationDiagnostics.push({
          ...diagnostic("VISUAL_AUDIO_MATCH_CLEARED", `Removed the music cue; restored the fixed hold of ${(restoredMilliseconds / 1000).toFixed(3).replace(/0+$/, "").replace(/\.$/, "")} s.`),
          severity: "warning",
          blockId: block.id,
          entityId: visual.payload.payloadId,
        });
        restored = true;
      }
      if (!restored) continue;
      const [first, ...rest] = visuals;
      block.payload = first!.payload;
      block.visualOnlyTiming = first!.visualOnlyTiming;
      if (rest.length > 0) block.additionalVisuals = rest as NonNullable<VisualOnlyBlockV2["additionalVisuals"]>;
      block.version += 1;
      markStashOriginEditedV2(block);
    }
  } else if (command.kind === "add_visual_to_wordless_row") {
    const reserved = documentUuids(document);
    if (reserved.has(command.payloadId.toLowerCase()) || reserved.has(command.slotId.toLowerCase()) ||
        command.payloadId.toLowerCase() === command.slotId.toLowerCase()) {
      return refused(document, "VISUAL_ID_DUPLICATE", "Use fresh and distinct picture and slot identities.");
    }
    const index = blocks.findIndex((item) => item.id === command.rowId);
    const row = blocks[index];
    if (command.visualType === "wall_of_text" && (document.rowTransitions ?? []).some(
      (pair) => pair.fromRowId === command.rowId || pair.toRowId === command.rowId)) {
      return refused(document, "WALL_OF_TEXT_NOT_EXCLUSIVE", "Remove the row's transitions before adding a Wall of Text.");
    }
    const placement = command.visualType === "wall_of_text"
      ? newWallOfTextPlacementV2(command.payloadId)
      : newWordlessPlaceholderV2(command.payloadId, command.visualType);
    if (row?.type === "visual_only") {
      const issue = appendWordlessV2(row, placement, command.slotId, 1, projectHoldMs);
      if (issue) return refused(document, issue.code, issue.message);
      markStashOriginEditedV2(row);
    } else if (row?.type === "narration") {
      const conversion = promoteWordlessNarrationV2(row, placement, command.slotId);
      if (!("value" in conversion)) return refused(document, conversion.code, conversion.message);
      blocks[index] = conversion.value;
      markStashOriginEditedV2(conversion.value);
    } else return refused(document, "ROW_NOT_FOUND", "Choose an existing wordless Draft row.");
  } else if (command.kind === "set_wall_of_text_copy") {
    const row = blocks.find((item) => item.id === command.rowId);
    if (row?.type !== "visual_only" || row.payload.payloadId !== command.payloadId ||
        row.payload.pictureKind !== "wall_of_text" || row.payload.source.kind !== "wall_of_text") {
      return refused(document, "WALL_OF_TEXT_NOT_EXCLUSIVE", "Choose the Wall of Text in its Draft row to edit its copy.");
    }
    if (row.payload.source.text === command.text) return refused(document, "ROW_EDIT_NO_CHANGE", "The Wall of Text copy is unchanged.");
    if (row.version === Number.MAX_SAFE_INTEGER) return refused(document, "ROW_CONTENT_INVALID", "The visual row revision cannot advance safely.");
    row.payload.source = { kind: "wall_of_text", text: command.text };
    row.version += 1;
    markStashOriginEditedV2(row);
  } else if (command.kind === "move_wordless_visual") {
    if (command.sourceRowId === command.destinationRowId) return refused(document, "CROSS_ROW_REQUIRED", "Use Reorder for visuals in the same row.");
    const source = blocks.find((item): item is VisualOnlyBlockV2 => item.type === "visual_only" && item.id === command.sourceRowId);
    const destinationIndex = blocks.findIndex((item) => item.id === command.destinationRowId);
    const target = blocks[destinationIndex];
    if (!source || !target || target.type === "section" || target.type === "direction") {
      return refused(document, "MOVE_DESTINATION_MISSING", "Choose an existing wordless source and Draft destination row.");
    }
    const reserved = documentUuids(document);
    if (command.replacementPayloadId && reserved.has(command.replacementPayloadId.toLowerCase()) ||
        command.destinationSlotId && reserved.has(command.destinationSlotId.toLowerCase()) ||
        command.replacementPayloadId && command.replacementPayloadId.toLowerCase() === command.destinationSlotId?.toLowerCase()) {
      return refused(document, "VISUAL_ID_DUPLICATE", "A fresh slot or replacement must not reuse an existing document identity.");
    }
    const destSequence = target.type === "narration" ? target.primaryVisualSequence : undefined;
    if (destSequence && command.expectedDestinationSequenceVersion !== destSequence.version) {
      return refused(document, "SEQUENCE_VERSION_STALE", "The destination picture sequence has changed.");
    }
    if (!destSequence && command.expectedDestinationSequenceVersion !== undefined) {
      return refused(document, "ROW_COMMAND_INVALID", "A wordless destination has no narrated sequence version.");
    }
    const original = wordlessPlacementsV2(source).find((entry) => entry.payload.payloadId === command.payloadId);
    if (!original) return refused(document, "VISUAL_NOT_FOUND", "The picture was not found in its source row.");
    if (original.payload.pictureKind === "wall_of_text") return refused(document, "WALL_OF_TEXT_NOT_EXCLUSIVE", "Move the entire Wall of Text row instead.");
    if (target.type === "visual_only" && target.payload.pictureKind === "wall_of_text") return refused(document, "WALL_OF_TEXT_NOT_EXCLUSIVE", "A Wall of Text must be the only visual in its own row.");
    if (target.type === "narration" && spokenTokensV2(target).length > 0) {
      if (!destSequence || destSequence.version === Number.MAX_SAFE_INTEGER || target.version === Number.MAX_SAFE_INTEGER || target.state !== "active" || target.plainDirection) {
        return refused(document, "MOVE_DESTINATION_UNSAFE", "Choose an active narrated destination with a current picture sequence.");
      }
      const conversion = toNarratedPlacementV2(original);
      if (!("value" in conversion)) return refused(document, conversion.code, conversion.message);
      const mapped = source.clearedNarration?.slots.find((slot) => slot.visualId === command.payloadId);
      if (!mapped && !command.destinationSlotId) return refused(document, "WORDLESS_DESTINATION_SLOT_REQUIRED", "Provide a fresh slot ID to attach this picture to narration later.");
      if (mapped && command.destinationSlotId) return refused(document, "ROW_COMMAND_INVALID", "Keep the picture's original narration slot rather than minting another.");
      const slotId = mapped?.id ?? command.destinationSlotId!;
      const taken = liftWordlessV2(source, command.payloadId, command.replacementPayloadId);
      if (!("value" in taken)) return refused(document, taken.code, taken.message);
      target.unattachedVisuals = [...(target.unattachedVisuals ?? []), { slotId, payload: conversion.value, version: mapped ? mapped.version + 1 : 1 }];
      destSequence.version += 1;
      target.version += 1;
    } else if (target.type === "visual_only" || target.type === "narration") {
      if (target.type === "narration" && !command.destinationSlotId && !source.clearedNarration?.slots.some((item) => item.visualId === command.payloadId)) {
        return refused(document, "WORDLESS_DESTINATION_SLOT_REQUIRED", "Provide a fresh slot ID for the receiving blank row.");
      }
      const mapped = source.clearedNarration?.slots.find((item) => item.visualId === command.payloadId);
      const slotId = mapped?.id ?? command.destinationSlotId ?? "";
      const placement = preserveWordlessHoldV2(original, defaultWordlessHoldV2(source, projectHoldMs));
      // Verify the destination before lifting. A refused move must leave the source untouched.
      if (target.type === "narration") {
        const promoted = promoteWordlessNarrationV2(target, placement, slotId, mapped ? mapped.version + 1 : 1);
        if (!("value" in promoted)) return refused(document, promoted.code, promoted.message);
        const taken = liftWordlessV2(source, command.payloadId, command.replacementPayloadId);
        if (!("value" in taken)) return refused(document, taken.code, taken.message);
        blocks[destinationIndex] = promoted.value;
      } else {
        if (target.clearedNarration && !slotId) {
          return refused(document, "WORDLESS_DESTINATION_SLOT_REQUIRED", "Provide a unique slot ID to preserve cleared narration.");
        }
        const preview = structuredClone(target);
        const issue = appendWordlessV2(preview, placement, slotId, mapped ? mapped.version + 1 : 1, projectHoldMs);
        if (issue) return refused(document, issue.code, issue.message);
        const taken = liftWordlessV2(source, command.payloadId, command.replacementPayloadId);
        if (!("value" in taken)) return refused(document, taken.code, taken.message);
        Object.assign(target, preview);
      }
    } else return refused(document, "MOVE_DESTINATION_UNSAFE", "The receiving row must be a visual or ordinary narration row.");
    markStashOriginEditedV2(source);
    const changedTarget = blocks[destinationIndex];
    if (changedTarget && changedTarget.type !== "section") markStashOriginEditedV2(changedTarget);
  } else if (command.kind === "set_visual_only_clip_audio_policy") {
    const row = standaloneClipSoundOwnerV2(working, command.rowId, command.payloadId);
    if (!row || row.version !== command.expectedRowVersion || row.payload.audioPolicy !== command.expectedPolicy ||
        !Number.isSafeInteger(row.version + 1) || grouped.has(command.rowId)) {
      return refused(document, "CLIP_SOUND_STALE", "The saved clip changed. Open its menu again.");
    }
    if (row.payload.audioPolicy === command.policy) return refused(document, "ROW_EDIT_NO_CHANGE", "The clip already has that sound policy.");
    if (command.policy !== "mute") {
      const transitionReason = standaloneClipSoundTransitionReasonV2(document, row.id);
      if (transitionReason) return refused(document, "CLIP_SOUND_TRANSITION", transitionReason);
      if (!trustedStandaloneClipSound || !sameAuthoringJsonV2(trustedStandaloneClipSound.row, row)) {
        return refused(document, "CLIP_SOUND_UNVERIFIED", "Verified clip audio is unavailable.");
      }
      if (trustedStandaloneClipSound.audio !== "audible") return refused(document, "CLIP_SOUND_NO_AUDIO", "This clip has no audio.");
      if (command.policy === "quiet" && command.historyRevision !== trustedStandaloneClipSound.quietHistoryRevision) {
        return refused(document, "CLIP_SOUND_HISTORY", "Quiet sound can only be restored from the saved history of this clip.");
      }
    }
    row.payload.audioPolicy = command.policy;
    row.version++;
    markStashOriginEditedV2(row);
  } else if (command.kind === "reorder_visual_only" || command.kind === "set_visual_only_hold" || command.kind === "set_visual_only_audio_match") {
    const candidates = command.kind === "set_visual_only_audio_match" && command.cueId === null
      ? [...blocks, ...(working.stash ?? []).flatMap((bundle) => bundle.rows)]
      : blocks;
    const row = candidates.find((item): item is VisualOnlyBlockV2 => item.type === "visual_only" && item.id === command.rowId);
    if (!row) return refused(document, "ROW_NOT_FOUND", "Choose an existing visuals-only Draft row.");
    if (row.version === Number.MAX_SAFE_INTEGER) return refused(document, "ROW_CONTENT_INVALID", "The visual row version cannot advance safely.");
    const visuals = [
      { payload: row.payload, visualOnlyTiming: row.visualOnlyTiming, ...(row.researchClip ? { researchClip: row.researchClip } : {}), ...(row.frameBinding ? { frameBinding: row.frameBinding } : {}) },
      ...row.additionalVisuals ?? [],
    ];
    if (command.kind === "reorder_visual_only") {
      const oldIds = visuals.map((item) => item.payload.payloadId);
      if (command.payloadIds.length !== oldIds.length || new Set(command.payloadIds).size !== oldIds.length ||
        command.payloadIds.some((id) => !oldIds.includes(id))) {
        return refused(document, "VISUAL_ORDER_INVALID", "Choose every existing visual exactly once; no visual may be lost or added.");
      }
      if (command.payloadIds.every((id, index) => id === oldIds[index])) return refused(document, "ROW_EDIT_NO_CHANGE", "The visuals already have this order.");
      const ordered = command.payloadIds.map((id) => visuals.find((item) => item.payload.payloadId === id)!);
      const [first, ...rest] = ordered;
      row.payload = first!.payload;
      row.visualOnlyTiming = first!.visualOnlyTiming;
      if (first!.researchClip) row.researchClip = first!.researchClip; else delete row.researchClip;
      if (first!.frameBinding) row.frameBinding = first!.frameBinding; else delete row.frameBinding;
      row.additionalVisuals = rest as NonNullable<VisualOnlyBlockV2["additionalVisuals"]>;
    } else if (command.kind === "set_visual_only_hold") {
      // Convert the canonical decimal, not its binary floating-point product.
      // A numeric command must represent an exact, positive millisecond hold.
      const matched = /^(\d+)(?:\.(\d{1,3}))?$/u.exec(String(command.holdSeconds));
      const milliseconds = matched ? Number(matched[1] + (matched[2] ?? "").padEnd(3, "0")) : NaN;
      if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0 || milliseconds / 1000 !== command.holdSeconds) {
        return refused(document, "VISUAL_HOLD_INVALID", "Hold must be a positive number of seconds, precise to one millisecond (for example 4.0 or 2.5).");
      }
      const target = visuals.find((item) => item.payload.payloadId === command.payloadId);
      if (!target) return refused(document, "VISUAL_NOT_FOUND", "Choose an existing visual in this row.");
      if (target.payload.pictureKind === "clip" || target.visualOnlyTiming.selectedSourceRange) {
        return refused(document, "VISUAL_HOLD_INVALID", "Only a still or other untimed visual can have an editable hold; clips use their trimmed length.");
      }
      if (target.visualOnlyTiming.matchAudioDuration) {
        return refused(document, "VISUAL_HOLD_MATCHED", "This visual follows its matched music cue; clear Match audio duration before editing its fixed hold.");
      }
      if (target.visualOnlyTiming.durationOverrideMs === milliseconds) return refused(document, "ROW_EDIT_NO_CHANGE", "This visual already has that hold.");
      target.visualOnlyTiming = { kind: "visual_only", durationOverrideMs: milliseconds };
      row.visualOnlyTiming = visuals[0]!.visualOnlyTiming;
      if (visuals.length > 1) row.additionalVisuals = visuals.slice(1) as NonNullable<VisualOnlyBlockV2["additionalVisuals"]>;
    } else {
      const target = visuals.find((item) => item.payload.payloadId === command.payloadId);
      if (!target) return refused(document, "VISUAL_NOT_FOUND", "Choose an existing visual in this row.");
      if (target.payload.pictureKind === "wall_of_text") return refused(document, "VISUAL_AUDIO_MATCH_UNSUPPORTED", "A Wall of Text uses a fixed reading hold and cannot match a music cue.");
      if (target.payload.pictureKind === "clip" || target.payload.pictureKind === "unresolved_visual") {
        return refused(document, "VISUAL_AUDIO_MATCH_UNSUPPORTED", "Only a still or other untimed visual can match a music cue; clips use their trimmed length.");
      }
      if (command.cueId === null) {
        if (!target.visualOnlyTiming.matchAudioDuration) return refused(document, "ROW_EDIT_NO_CHANGE", "This visual is not matched to a music cue.");
        const restoredMilliseconds = target.visualOnlyTiming.durationOverrideMs ?? 4000;
        target.visualOnlyTiming = {
          kind: "visual_only",
          durationOverrideMs: restoredMilliseconds,
          ...(target.visualOnlyTiming.systemPreservedDefaultHold ? { systemPreservedDefaultHold: true } : {}),
        };
        operationDiagnostics = [{
          ...diagnostic("VISUAL_AUDIO_MATCH_CLEARED", `Match audio duration was cleared; restored the fixed hold of ${(restoredMilliseconds / 1000).toFixed(3).replace(/0+$/, "").replace(/\.$/, "")} s.`),
          severity: "warning",
          blockId: row.id,
          entityId: target.payload.payloadId,
        }];
      } else {
        const span = working.rowAudioSpans?.find((item) => item.id === command.cueId);
        const sourceIn = span?.timing?.sourceInFrame;
        const sourceOut = span?.timing?.sourceOutFrame;
        if ((span?.role ?? "music") !== "music" || sourceIn === undefined || sourceOut === undefined || sourceOut <= sourceIn) {
          return refused(document, "VISUAL_AUDIO_MATCH_INVALID", "Choose a saved music cue with fixed source in and out points.");
        }
        if (target.visualOnlyTiming.matchAudioDuration?.cueId === command.cueId) {
          return refused(document, "ROW_EDIT_NO_CHANGE", "This visual already matches that music cue.");
        }
        target.visualOnlyTiming = {
          ...target.visualOnlyTiming,
          durationOverrideMs: target.visualOnlyTiming.durationOverrideMs ?? 4000,
          matchAudioDuration: { cueId: command.cueId },
        };
      }
      row.visualOnlyTiming = visuals[0]!.visualOnlyTiming;
      if (visuals.length > 1) row.additionalVisuals = visuals.slice(1) as NonNullable<VisualOnlyBlockV2["additionalVisuals"]>;
    }
    row.version += 1;
    markStashOriginEditedV2(row);
  } else if (command.kind === "edit_table_highlights") {
    const row = blocks.find((block): block is NarrationBlockV2 =>
      block.type === "narration" && block.id === command.rowId &&
      block.state === "active" && block.plainDirection !== true);
    const event = row?.overlayEvents.find((item) => item.id === command.overlayId);
    if (!row || !event?.table) {
      return refused(document, "TABLE_HIGHLIGHT_TARGET_INVALID", "Choose an existing Table in the active narration.");
    }
    if (row.version !== command.expectedRowVersion ||
        event.version !== command.expectedOverlayVersion || event.version === Number.MAX_SAFE_INTEGER) {
      return refused(document, "TABLE_HIGHLIGHT_STALE", "The Table or its narration changed. Reopen its fields.");
    }
    const values = event.table.values;
    const edit = command.edit;
    if (edit.kind === "set_rows") {
      const rows = [...edit.rows].sort((a, b) => a - b);
      const beforeRows = [...values.highlightRows].sort((a, b) => a - b);
      if (rows.length === beforeRows.length && rows.every((n, i) => n === beforeRows[i])) {
        return refused(document, "ROW_EDIT_NO_CHANGE", "The selected Table rows have not changed.");
      }
      values.highlightRows = rows;
      // Keep the saved anchor dormant when every row is unticked.
    } else {
      if (values.highlightRows.length === 0) {
        return refused(document, "TABLE_HIGHLIGHT_ROWS_REQUIRED", "Highlight at least one data row before changing the highlight word.");
      }
      if (edit.kind === "clear_word") {
        if (!values.highlightWord) return refused(document, "ROW_EDIT_NO_CHANGE", "No Table highlight word is set.");
        delete values.highlightWord;
      } else {
        const anchor = wordAnchorForTokenV2(row, edit.tokenId, row.version, "before");
        if (!anchor) return refused(document, "TABLE_HIGHLIGHT_WORD_INVALID", "Choose a spoken word inside the Table range.");
        if (values.highlightWord?.tokenId === anchor.tokenId) {
          return refused(document, "ROW_EDIT_NO_CHANGE", "This Table highlight word is already selected.");
        }
        // The common candidate validator resolves the Table's actual timed range.
        values.highlightWord = { ...anchor, affinity: "before" };
      }
    }
    event.version += 1;
  } else if (command.kind === "edit_row") {
    const index = blocks.findIndex((block) => block.type !== "section" && block.id === command.rowId);
    if (index < 0) return refused(document, "ROW_NOT_FOUND", "Choose an existing Draft or Stash row to edit.");
    const current = blocks[index] as Row;
    let replacement: Row;
    try { replacement = structuredClone(command.row); }
    catch { return refused(document, "ROW_CONTENT_INVALID", "The edited row must be losslessly representable as valid saved JSON."); }
    if (replacement.id !== current.id || replacement.type !== current.type) return refused(document, "ROW_IDENTITY_INVALID", "An authored row edit must preserve the row's existing ID and type.");
    if (current.type === "visual_only" && replacement.type === "visual_only" &&
      !sameAuthoringJsonV2(current.clearedNarration, replacement.clearedNarration)) {
      return refused(document, "ROW_CONTENT_INVALID", "Only a narration text edit can change whether a row contains cleared narration.");
    }
    if (current.type === "narration" && replacement.type === "narration" && current.plainDirection !== replacement.plainDirection) {
      return refused(document, "ROW_CONTENT_INVALID", "Use explicit Make spoken or Make stage direction to change plain-note speech intent.");
    }
    if (current.type === "narration" && replacement.type === "narration" &&
      !sameAuthoringJsonV2(current.attachedFootage, replacement.attachedFootage)) {
      return refused(document, "STASH_ATTACHMENT_REVIEW_REQUIRED", "Use explicit footage commands to change an attached clip.");
    }
    if (!sameAuthoringJsonV2("stashChecklist" in current ? current.stashChecklist : undefined,
      "stashChecklist" in replacement ? replacement.stashChecklist : undefined)) {
      return refused(document, "STASH_CHECKLIST_COMMAND_REQUIRED", "Checkbox changes require the dedicated Stash completion command.");
    }
    if ((current.type === "narration" || current.type === "visual_only") &&
        (replacement.type === "narration" || replacement.type === "visual_only")) {
      const inventory = (row: NarrationBlockV2 | VisualOnlyBlockV2) => {
        const owners = row.type === "visual_only"
          ? [row, ...(row.additionalVisuals ?? [])].map(visual => ({
              payload: visual.payload, researchClip: visual.researchClip, frameBinding: visual.frameBinding }))
          : [...rowVisualPlacements(row), ...row.overlayEvents.map(event => event.payload)].map(payload => ({
              payload, researchClip: "researchClip" in payload ? payload.researchClip : undefined,
              frameBinding: "frameBinding" in payload ? payload.frameBinding : undefined }));
        return owners.filter(owner => owner.payload.youtubePresentation).map(owner => ({
          id: owner.payload.payloadId, state: owner.payload.youtubePresentation,
          source: owner.payload.source, researchClip: owner.researchClip, frameBinding: owner.frameBinding,
        })).sort((a, b) => a.id.localeCompare(b.id));
      };
      if (!sameAuthoringJsonV2(inventory(current), inventory(replacement))) {
        return refused(document, "YOUTUBE_PRESENTATION_REVIEW_REQUIRED",
          "Use the dedicated presentation gesture or an explicit placement operation, not a whole-row rewrite.");
      }
    }
    // An exact title-only removal must not leave the generated quote-only
    // missing-picture slate as a new build blocker. Stash capture has already
    // retired that slate in its own private row. Leave broader row edits and
    // independently authored/shared pictures alone.
    if (current.type === "narration" && replacement.type === "narration") {
      const removed = current.overlayEvents.filter(event => !replacement.overlayEvents.some(other => other.id === event.id));
      const box = removed.length === 1 ? removed[0]?.quoteBox : undefined;
      if (box && sameAuthoringJsonV2(replacement, { ...current,
        overlayEvents: current.overlayEvents.filter(event => event.id !== removed[0]!.id) })) {
        const problem = retireUnusedQuoteBackgroundV2(replacement, box.backgroundPayloadId);
        if (problem) return refused(document, problem.code, problem.message);
      }
    }
    const currentContent = structuredClone(current);
    const replacementContent = structuredClone(replacement);
    delete currentContent.stashOrigin;
    delete replacementContent.stashOrigin;
    if (sameAuthoringJsonV2(currentContent, replacementContent)) return refused(document, "ROW_EDIT_NO_CHANGE", "The row already has this content.");
    blocks[index] = preserveStashOriginAfterEditV2(current, replacement);
  } else if (command.kind === "create_row") {
    const index = gapIndex(blocks, command.destination);
    if (index === null) return refused(document, "ROW_DESTINATION_INVALID", "Choose an exact current section gap.");
    const row = structuredClone(command.row);
    if ([...blocks, ...(working.stash ?? []).flatMap((bundle) => bundle.rows)].some((existing) => existing.id === row.id)) return refused(document, "ROW_ID_DUPLICATE", "A new row needs an unused row ID.");
    // New authored still cards start at D146's four-second hold. Never migrate
    // historical single-visual rows or change their frozen default/goldens.
    if (row.type === "visual_only") {
      for (const visual of [row, ...row.additionalVisuals ?? []]) {
        if (visual.payload.pictureKind !== "clip" && visual.payload.pictureKind !== "unresolved_visual" &&
          visual.visualOnlyTiming.durationOverrideMs === undefined) {
          visual.visualOnlyTiming.durationOverrideMs = NEW_VISUAL_HOLD_MS;
        }
      }
    }
    blocks.splice(index, 0, row);
    moved = [row];
  } else if (command.kind === "delete_rows") {
    const deleted = deleteRows(working, command.rowIds, command.stashBranch);
    if ("code" in deleted) return { ok: false, document, diagnostics: [deleted] };
    moved = deleted.rows;
  } else if (command.kind === "split_row" || command.kind === "join_rows") {
    // Word identities, visuals and row references are settled inside; any refusal discards the clone.
    const problem = applySplitOrJoinV2(working, command);
    if (problem) return { ok: false, document, diagnostics: [problem] };
  } else if (attachmentKind(command.kind)) {
    // Exact payload discrimination is checked above; all graph changes happen only on the clone.
    const attachmentCommand = command as StashFootageCommandV2;
    if (attachmentCommand.kind === "trim_research_clip") {
      if (attachmentCommand.payloadId !== undefined) {
        const target = findPrimaryResearchOwnerV2(working, attachmentCommand.payloadId);
        if (!target) return refused(document, "RESEARCH_CLIP_NOT_FOUND", "Choose an existing owned primary Research visual.");
        const { row, item, payload } = target;
        if (grouped.has(row.id)) return refused(document, "STASH_GROUP_ATOMIC_REQUIRED", "Trim a grouped row's footage through the staged group editor, not an independent row edit.");
        const sequence = row.primaryVisualSequence;
        if (!sequence || [row.version, item.version, sequence.version].some(version => !Number.isSafeInteger(version + 1))) {
          return refused(document, "RESEARCH_CLIP_TRIM_INVALID", "The owning visual revision cannot advance.");
        }
        let trimmed;
        try {
          trimmed = trimNarratedResearchPayloadV2(payload, attachmentCommand);
        } catch {
          return refused(document, "RESEARCH_CLIP_TRIM_INVALID", "The selected source frame must remain inside the original evidenced logged interval, with a positive duration.");
        }
        if (sameAuthoringJsonV2(payload.selectedSourceRange, trimmed.selectedSourceRange)) {
          return refused(document, "ROW_EDIT_NO_CHANGE", "The clip already uses this source range.");
        }
        Object.assign(payload, trimmed);
        item.version++;
        sequence.version++;
        row.version++;
        markStashOriginEditedV2(row);
      } else {
        const stashClip = stashRowById(working, attachmentCommand.clipRowId);
        const activeClip = blocks.find((row) => row.id === attachmentCommand.clipRowId);
        const owner = [...blocks, ...(working.stash ?? []).flatMap((bundle) => bundle.rows)].find(
          (row): row is NarrationBlockV2 => row.type === "narration" &&
            row.attachedFootage?.clip.id === attachmentCommand.clipRowId,
        );
        const clip = owner?.attachedFootage?.clip ?? (stashClip?.type === "visual_only" ? stashClip :
          activeClip?.type === "visual_only" ? activeClip : undefined);
        if (!clip) return refused(document, "RESEARCH_CLIP_NOT_FOUND", "Choose an existing Research clip occurrence, including an attached one.");
        let trimmed: VisualOnlyBlockV2;
        try {
          trimmed = trimResearchClipOccurrenceV2(clip, attachmentCommand);
        } catch {
          return refused(document, "RESEARCH_CLIP_TRIM_INVALID", "The selected source frame must remain inside the original evidenced logged interval, with a positive duration.");
        }
        if (sameAuthoringJsonV2(trimmed.visualOnlyTiming, clip.visualOnlyTiming)) {
          return refused(document, "ROW_EDIT_NO_CHANGE", "The clip already uses this source range.");
        }
        trimmed.version = clip.version + 1;
        if (!Number.isSafeInteger(trimmed.version)) return refused(document, "RESEARCH_CLIP_TRIM_INVALID", "The clip revision cannot advance.");
        if (owner) {
          owner.attachedFootage = { clip: trimmed };
          // Active note visuals are derived from this one authoritative clip.
          // Verify the old mirror before refreshing it, never replace an unrelated edit.
          if (blocks.includes(owner)) {
            const slot = owner.primaryVisualSequence?.slots[0];
            if (!slot || owner.primaryVisualSequence?.slots.length !== 1 || slot.kind !== "content" ||
              !sameAuthoringJsonV2(slot.payload, mirroredAttachmentPayload(owner.id, clip, slot.id))) {
              return refused(document, "STASH_ATTACHMENT_VISUAL_CONFLICT", "The active note's visual no longer matches its owned footage.");
            }
            const mirror = mirroredAttachmentPayload(owner.id, trimmed, slot.id);
            if (!mirror) return refused(document, "STASH_ATTACHMENT_VISUAL_CONFLICT", "The owned footage cannot be represented on narration.");
            slot.payload = mirror;
          }
        } else {
          const target = stashClip?.type === "visual_only" ? stashClip : activeClip as VisualOnlyBlockV2;
          const replacement = { ...trimmed, ...(target.stashOrigin ? { stashOrigin: structuredClone(target.stashOrigin) } : {}) };
          markStashOriginEditedV2(replacement);
          if (stashClip) {
            const bundle = working.stash!.find((b) => b.rows.some((row) => row.id === target.id))!;
            bundle.rows.splice(bundle.rows.findIndex((row) => row.id === target.id), 1, replacement);
          } else blocks.splice(blocks.findIndex((row) => row.id === target.id), 1, replacement);
        }
      }
    } else if (attachmentCommand.kind === "place_attached_footage") {
      const index = gapIndex(blocks, attachmentCommand.destination);
      if (index === null) return refused(document, "ROW_DESTINATION_INVALID", "Choose an exact current Draft gap for the footage.");
      const entries = ensureStashOutline(working);
      const note = compactNote(working, attachmentCommand.noteRowId);
      const entry = entries.find((item) => item.rowId === attachmentCommand.noteRowId);
      const anchors = outlineSiblingAnchors(entries, attachmentCommand.noteRowId);
      if (!note || !entry || !anchors || !note.attachedFootage) {
        return refused(document, "STASH_ATTACHMENT_SLOT_EMPTY", "Choose an attached clip on an existing compact Stash note.");
      }
      if (hasExternalRowReferences(working, note.attachedFootage.clip.id)) {
        return refused(document, "ROW_REFERENCE_REVIEW_REQUIRED", "The attached footage has unsupported external references.");
      }
      const clip = structuredClone(note.attachedFootage.clip);
      delete note.attachedFootage;
      clip.stashOrigin = {
        kind: "clip", parentRowId: note.id, sectionId: entry.sectionId,
        afterSiblingRowId: null, beforeSiblingRowId: null, returnEligible: true,
        originalAttachedNoteRowId: note.id,
        originalAttachedNoteParentRowId: entry.parentRowId,
        originalAttachedNoteAfterSiblingRowId: anchors.afterSiblingRowId,
        originalAttachedNoteBeforeSiblingRowId: anchors.beforeSiblingRowId,
      };
      blocks.splice(index, 0, clip);
      moved = [clip];
    } else {
    const entries = ensureStashOutline(working);
    const note = compactNote(working, attachmentCommand.noteRowId);
    const noteEntry = entries.find((entry) => entry.rowId === attachmentCommand.noteRowId);
    if (!note || !noteEntry) return refused(document, "STASH_ATTACHMENT_NOTE_INVALID", "Choose an existing compact Stash note.");
    if (attachmentCommand.kind === "attach_stash_footage" || attachmentCommand.kind === "replace_stash_footage") {
      if (attachmentCommand.kind === "attach_stash_footage" && note.attachedFootage ||
        attachmentCommand.kind === "replace_stash_footage" && !note.attachedFootage) {
        return refused(document, "STASH_ATTACHMENT_SLOT_OCCUPIED", "Attach only to an empty slot; replace only an occupied slot.");
      }
      const clipEntry = entries.find((entry) => entry.rowId === attachmentCommand.clipRowId);
      if (!clipEntry || clipEntry.kind !== "clip") return refused(document, "STASH_ATTACHMENT_CLIP_INVALID", "Choose an independent saved footage clip, not a note or an already owned clip.");
      const clip = removeOrdinaryStashClip(working, attachmentCommand.clipRowId);
      if (!clip) return refused(document, "STASH_ATTACHMENT_CLIP_REFERENCED", "This clip has external references or a saved supporting item; it cannot be transferred implicitly.");
      if (attachmentCommand.kind === "replace_stash_footage") {
        const at = working.stashOutline!.findIndex((entry) => entry.rowId === note.id) + 1;
        if (!releaseAttachedClip(working, note.id, attachmentCommand.releasedBundleId, note.id, noteEntry.sectionId, at)) {
          return refused(document, "STASH_ATTACHMENT_BUNDLE_INVALID", "Choose an unused bundle ID for the released footage.");
        }
      }
      if (!normalizeAttachedClipAudioV2(clip)) return refused(document, "STASH_ATTACHMENT_VISUAL_CONFLICT", "The attached footage cannot be represented safely.");
      note.attachedFootage = { clip };
    } else if (attachmentCommand.kind === "detach_stash_footage") {
      if (!note.attachedFootage) return refused(document, "STASH_ATTACHMENT_SLOT_EMPTY", "This note has no footage to detach.");
      const destination = attachmentCommand.destination;
      const parentId = destination ? destination.parentRowId : note.id;
      const sectionId = destination ? destination.sectionId : noteEntry.sectionId;
      let at = entries.findIndex((entry) => entry.rowId === note.id) + 1;
      if (destination) {
        const siblings = entries.filter((entry) => entry.parentRowId === parentId && entry.sectionId === sectionId);
        const after = destination.afterRowId === null ? -1 : siblings.findIndex((entry) => entry.rowId === destination.afterRowId);
        const before = siblings[after + 1]?.rowId ?? null;
        if (!sectionExists(working, sectionId) || (parentId !== null && !entries.some((entry) =>
          entry.rowId === parentId && entry.kind === "note" && entry.sectionId === sectionId)) ||
          destination.afterRowId !== null && after < 0 || before !== destination.beforeRowId) {
          return refused(document, "STASH_OUTLINE_SLOT_INVALID", "Choose a current exact Stash location for the detached footage.");
        }
        at = destination.beforeRowId !== null && destination.afterRowId === null
          ? entries.findIndex((entry) => entry.rowId === destination.beforeRowId)
          : outlineInsertionIndex(working, entries, parentId, sectionId, destination.afterRowId)!;
      }
      if (!releaseAttachedClip(working, note.id, attachmentCommand.bundleId, parentId, sectionId, at)) {
        return refused(document, "STASH_ATTACHMENT_BUNDLE_INVALID", "Choose an unused bundle ID for the detached footage.");
      }
    } else {
      const noteSlot = note.primaryVisualSequence?.slots.length === 1 ? note.primaryVisualSequence.slots[0] : undefined;
      const clearingText = attachmentCommand.clearText === true;
      if (!note.attachedFootage || note.plainDirection !== true ||
        (!clearingText && (note.text.trim() !== "" || note.tokens.length !== 0)) || note.overlayEvents.length !== 0 ||
        note.annotations?.length || note.performanceBeats?.length || note.notes.length !== 0 || hasPresenterChoicesV2(note) ||
        noteSlot?.kind !== "content" || noteSlot.relation.kind !== "base" ||
        noteSlot.boundaryBefore.kind !== "row_start" || noteSlot.payload.kind !== "on_camera" ||
        noteSlot.payload.presenterChoiceId !== null) {
        return refused(document, "STASH_BLANK_NOTE_REQUIRED", "Only a truly blank plain-direction note with attached footage can be cleaned up.");
      }
      const noteBundle = working.stash!.find((bundle) => bundle.rows.some((row) => row.id === note.id));
      if (!noteBundle || noteBundle.supportingItems.length > 0 || hasExternalRowReferences(working, note.id)) {
        return refused(document, "ROW_REFERENCE_REVIEW_REQUIRED", "The blank note has referenced content; review it before removal.");
      }
      const at = entries.findIndex((entry) => entry.rowId === note.id);
      if (!releaseAttachedClip(working, note.id, attachmentCommand.clipBundleId, noteEntry.parentRowId, noteEntry.sectionId, at + 1)) {
        return refused(document, "STASH_ATTACHMENT_BUNDLE_INVALID", "Choose an unused bundle ID for the promoted footage.");
      }
      // Promote only direct children; deeper descendants retain their own note parents.
      for (const entry of working.stashOutline!) if (entry.parentRowId === note.id) entry.parentRowId = noteEntry.parentRowId;
      working.stashOutline = working.stashOutline!.filter((entry) => entry.rowId !== note.id);
      noteBundle.rows = noteBundle.rows.filter((row) => row.id !== note.id) as typeof noteBundle.rows;
      working.stash = working.stash!.filter((bundle) => bundle.rows.length > 0);
      for (const section of working.stashSections ?? []) section.rowIds = section.rowIds.filter((id) => id !== note.id);
    }
    }
  } else if (command.kind === "create_stash_section") {
    if (typeof command.sectionId !== "string" || !command.sectionId || typeof command.title !== "string" || !command.title) {
      return refused(document, "STASH_SECTION_INVALID", "Provide a section ID and a non-empty title.");
    }
    ensureStashOutline(working);
    (working.stashSections ??= []).push({ id: command.sectionId, title: command.title, rowIds: [] });
  } else if (command.kind === "rename_stash_section") {
    const section = working.stashSections?.find((item) => item.id === command.sectionId);
    if (!section) return refused(document, "STASH_SECTION_NOT_FOUND", "Choose an existing Stash section.");
    // Rename only the heading; legacy rowIds are intentionally left untouched.
    section.title = command.title;
  } else if (command.kind === "delete_stash_section") {
    const sectionIndex = working.stashSections?.findIndex((item) => item.id === command.sectionId) ?? -1;
    if (sectionIndex < 0) return refused(document, "STASH_SECTION_NOT_FOUND", "Choose an existing Stash section.");
    const hasLegacyRows = working.stashSections![sectionIndex]!.rowIds.length > 0;
    const hasCanonicalRows = working.stashOutline?.some((entry) => entry.sectionId === command.sectionId) ?? false;
    if (hasLegacyRows || hasCanonicalRows) {
      // Upgrade before removing the legacy section so its membership is not lost.
      const entries = ensureStashOutline(working);
      const promoted = entries.filter((entry) => entry.sectionId === command.sectionId)
        .map((entry) => ({ ...entry, sectionId: null }));
      const remaining = entries.filter((entry) => entry.sectionId !== command.sectionId);
      // A single contiguous preorder block at the very top of unsorted.
      working.stashOutline = [...promoted, ...remaining];
    }
    working.stashSections!.splice(sectionIndex, 1);
  } else if (command.kind === "move_stash_rows") {
    if (!Array.isArray(command.rowIds) || command.rowIds.length === 0 || command.rowIds.some((id) => typeof id !== "string") || new Set(command.rowIds).size !== command.rowIds.length) {
      return refused(document, "ROW_SELECTION_INVALID", "Select one or more distinct saved rows.");
    }
    const selected = new Set(command.rowIds);
    const stashRows = stashRowsInVisibleOrder(working);
    moved = stashRows.filter((row) => selected.has(row.id));
    if (moved.length !== selected.size) return refused(document, "ROW_SELECTION_INVALID", "Every selected row must still be in Stash.");
    if (command.sectionId !== null && typeof command.sectionId !== "string") return refused(document, "STASH_SECTION_NOT_FOUND", "Choose an existing Stash section or the unsectioned Stash area.");
    const byId = outlineMap(ensureStashOutline(working));
    moved = moved.filter((row) => byId.get(row.id)?.sectionId !== command.sectionId);
    const moveError = moveOutlineRowsToSection(working, moved.map((row) => row.id), command.sectionId);
    if (moveError) return refused(document, "STASH_SECTION_NOT_FOUND", moveError);
  } else if (command.kind === "create_stash_note" || command.kind === "create_stash_clip") {
    if (
      !command || typeof command.bundleId !== "string" || !command.bundleId ||
      !command.row || typeof command.row !== "object" ||
      command.row.stashOrigin !== undefined ||
      typeof command.sectionId !== "string" && command.sectionId !== null ||
      typeof command.parentRowId !== "string" && command.parentRowId !== null ||
      typeof command.afterRowId !== "string" && command.afterRowId !== null
    ) return refused(document, "STASH_COMPACT_COMMAND_INVALID", "Provide a new saved note or clip and an exact Stash outline location.");
    if ((working.stash ?? []).some((bundle) => bundle.id === command.bundleId)) return refused(document, "ROW_COMMAND_INVALID", "Provide an unused Stash bundle ID.");
    if (blocks.some((block) => block.id === command.row.id) || stashRowById(working, command.row.id)) return refused(document, "ROW_ID_DUPLICATE", "A compact Stash item needs a new saved-row ID.");
    ensureStashOutline(working);
    const entries = working.stashOutline!;
    if (!sectionExists(working, command.sectionId)) return refused(document, "STASH_SECTION_NOT_FOUND", "Choose an existing Stash section or the unsectioned Stash area.");
    if (command.parentRowId !== null) {
      const parent = entries.find((entry) => entry.rowId === command.parentRowId);
      if (!parent || parent.kind !== "note" || parent.sectionId !== command.sectionId) return refused(document, "STASH_OUTLINE_PARENT_INVALID", "Nest an item under a saved note in the same Stash section.");
    }
    if (Object.hasOwn(command, "atStart") &&
        (command.atStart !== true || command.afterRowId !== null)) {
      return refused(document, "STASH_OUTLINE_SLOT_INVALID", "Choose an exact start or sibling position.");
    }
    const first = command.atStart
      ? entries.findIndex((entry) => entry.parentRowId === command.parentRowId && entry.sectionId === command.sectionId) : -1;
    const insertAt = first >= 0 ? first :
      outlineInsertionIndex(working, entries, command.parentRowId, command.sectionId, command.afterRowId);
    if (insertAt === null) return refused(document, "STASH_OUTLINE_SLOT_INVALID", "Choose a current sibling in the same Stash outline location.");
    let row: Row;
    let kind: StashOutlineEntryV2["kind"];
    if (command.kind === "create_stash_note") {
      if (command.row.type !== "narration" || hasPresenterChoicesV2(command.row) || command.mode !== undefined && command.mode !== "default_direction" && command.mode !== "authored") {
        return refused(document, "STASH_NOTE_CONTENT_INVALID", "A Stash note needs a narration row and a supported authored-content mode.");
      }
      let note: NarrationBlockV2 | null;
      try {
        note = command.mode === "authored" ? structuredClone(command.row) : defaultDirectionNarrationRowV2(command.row);
      } catch {
        return refused(document, "STASH_NOTE_CONTENT_INVALID", "A Stash note needs a complete narration row with usable text tokens.");
      }
      if (!note) return refused(document, "STASH_NOTE_CONTENT_INVALID", "A note must supply valid raw text and frozen tokens; literal brackets need no special syntax.");
      row = note;
      row.stashChecklist = { completed: false, manualRevision: 0 };
      kind = "note";
    } else {
      const payload = (command.row as unknown as { payload?: unknown }).payload;
      const unresolvedResearch = command.row.type === "visual_only" &&
        command.row.payload?.pictureKind === "unresolved_visual" &&
        command.row.payload?.source?.kind === "unresolved_visual" &&
        command.row.researchClip !== undefined && command.row.frameBinding === undefined &&
        command.row.visualOnlyTiming?.selectedSourceRange === undefined;
      if (command.row.type !== "visual_only" || !payload || typeof payload !== "object" || Array.isArray(payload) ||
        (payload as { pictureKind?: unknown }).pictureKind !== "clip" && !unresolvedResearch) {
        return refused(document, "STASH_CLIP_CONTENT_INVALID", "A compact Stash clip needs a saved footage row or an unresolved Research-logged occurrence.");
      }
      row = structuredClone(command.row);
      row.stashChecklist = { completed: false, manualRevision: 0 };
      kind = "clip";
    }
    entries.splice(insertAt, 0, { rowId: row.id, kind, parentRowId: command.parentRowId, sectionId: command.sectionId });
    (working.stash ??= []).push({ id: command.bundleId, rows: [row], supportingItems: [] });
  } else if (command.kind === "stash_visual") {
    const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
    const place = (value: unknown): value is string | null => value === null || text(value);
    if (!isJsonValue(command) ||
      !exactKeys(command, ["kind", "rowId", "slotId", "bundleId", "stashRowId", "sectionId", "parentRowId", "afterRowId"]) ||
      !text(command.rowId) || !text(command.slotId) || !text(command.bundleId) || !text(command.stashRowId) ||
      !place(command.sectionId) || !place(command.parentRowId) || !place(command.afterRowId)) {
      return refused(document, "ROW_COMMAND_INVALID", "Provide the row, the visual, new Stash IDs and an exact Stash outline location.");
    }
    const row = blocks.find((block): block is NarrationBlockV2 => block.type === "narration" && block.id === command.rowId);
    if (!row || row.state !== "active" || row.plainDirection) return refused(document, "ROW_SELECTION_INVALID", "Choose a visual in an active script row with narration to stash.");
    if ((working.stash ?? []).some((bundle) => bundle.id === command.bundleId)) return refused(document, "ROW_COMMAND_INVALID", "Provide an unused Stash bundle ID.");
    if (blocks.some((block) => block.id === command.stashRowId) || stashRowById(working, command.stashRowId)) return refused(document, "ROW_ID_DUPLICATE", "A stashed visual needs a new saved-row ID.");
    ensureStashOutline(working);
    const entries = working.stashOutline!;
    if (!sectionExists(working, command.sectionId)) return refused(document, "STASH_SECTION_NOT_FOUND", "Choose an existing Stash section or the unsectioned Stash area.");
    if (command.parentRowId !== null) {
      const parent = entries.find((entry) => entry.rowId === command.parentRowId);
      if (!parent || parent.kind !== "note" || parent.sectionId !== command.sectionId) return refused(document, "STASH_OUTLINE_PARENT_INVALID", "Nest an item under a saved note in the same Stash section.");
    }
    const insertAt = outlineInsertionIndex(working, entries, command.parentRowId, command.sectionId, command.afterRowId);
    if (insertAt === null) return refused(document, "STASH_OUTLINE_SLOT_INVALID", "Choose a current sibling in the same Stash outline location.");
    const originalVisualCue = originalVisualCueV2(row, command.slotId,
      sections(blocks).find(section => section.rows.includes(row))?.id ?? null);
    const lifted = liftVisualV2(row, command.slotId, "stashed");
    if (isCoverageRefusalV2(lifted)) return { ok: false, document, diagnostics: [{ ...diagnostic(lifted.code, lifted.message), blockId: row.id, entityId: lifted.entityId ?? command.slotId }] };
    const visual = lifted.payload;
    if (visual.researchQuotePicture) {
      return refused(document, "WORDLESS_RESEARCH_STILL_UNSUPPORTED",
        "Stash the whole row to keep this Research picture's saved-copy provenance.");
    }
    if (visual.pageCues?.length || visual.pictureKind !== "capture" && (visual.pagePin || visual.pageFraming)) {
      return refused(document, "WORDLESS_PAGE_CAPTURE_UNSUPPORTED",
        "Stash the whole row to keep this page picture’s saved pin, cues and framing.");
    }
    const footage = visual.pictureKind === "clip";
    if (footage && !visual.selectedSourceRange) {
      return refused(document, "STASH_VISUAL_TRIM_REQUIRED", "This footage has an in-point but no chosen length, so Stash cannot keep its trim. Trim it in the row first, then stash it.");
    }
    if (footage ? visual.sourceUsage?.sourceInFrame !== visual.selectedSourceRange!.startFrame
      : visual.selectedSourceRange || visual.sourceUsage) {
      return refused(document, "WORDLESS_SOURCE_UNSUPPORTED", "Keep the source usage in its current row until it can be transferred without losing timing.");
    }
    const saved: Row = visual.researchStill ? stashedResearchStillRowV2(command.stashRowId, row.orderKey, command.slotId, visual) : {
      type: "visual_only", id: command.stashRowId, orderKey: row.orderKey, version: 1,
      payload: {
        kind: "visual", payloadId: visual.payloadId, pictureKind: visual.pictureKind, source: visual.source,
        audioPolicy: visual.audioPolicy,
        ...(visual.framingPolicy !== undefined ? { framingPolicy: visual.framingPolicy } : {}),
        ...(visual.imageMotion !== undefined ? { imageMotion: visual.imageMotion } : {}),
        ...(visual.displayName !== undefined ? { displayName: visual.displayName } : {}),
        ...(visual.youtubePresentation ? { youtubePresentation: structuredClone(visual.youtubePresentation) } : {}),
        ...(visual.pagePin ? { pagePin: visual.pagePin } : {}),
        ...(visual.pageCues ? { pageCues: visual.pageCues } : {}),
        ...(visual.pageFraming ? { pageFraming: visual.pageFraming } : {}),
      },
      visualOnlyTiming: { kind: "visual_only", ...(footage ? { selectedSourceRange: visual.selectedSourceRange! } : {}) },
      ...(visual.researchClip ? { researchClip: visual.researchClip } : {}),
      ...(visual.frameBinding ? { frameBinding: visual.frameBinding } : {}),
    };
    // Footage arrives as a compact Stash clip; any other visual is an ordinary saved row holding that one picture.
    const compact = footage || visual.pictureKind === "unresolved_visual" && visual.researchClip !== undefined && visual.frameBinding === undefined;
    markStashOriginEditedV2(row);
    entries.splice(insertAt, 0, { rowId: saved.id, kind: compact ? "clip" : "row", parentRowId: command.parentRowId, sectionId: command.sectionId });
    (working.stash ??= []).push({ id: command.bundleId, rows: [saved], supportingItems: [],
      ...(originalVisualCue ? { originalVisualCue } : {}) });
  } else if (command.kind === "insert_stash_visual") {
    if (!exactKeys(command, ["kind", "stashRowId", "destinationRowId", "destinationSlotId"]) ||
      !uuid(command.stashRowId) || !uuid(command.destinationRowId) || !uuid(command.destinationSlotId)) {
      return refused(document, "ROW_COMMAND_INVALID", "Choose a saved visual, receiving row and a fresh visual slot.");
    }
    const target = blocks.find((row): row is NarrationBlockV2 =>
      row.type === "narration" && row.id === command.destinationRowId);
    const sequence = target?.primaryVisualSequence;
    if (!target || !sequence || target.state !== "active" || target.plainDirection || !spokenTokensV2(target).length ||
      target.version === Number.MAX_SAFE_INTEGER || sequence.version === Number.MAX_SAFE_INTEGER) {
      return refused(document, "MOVE_DESTINATION_UNSAFE", "Choose an active row with spoken words to receive this visual.");
    }
    if (documentUuids(document).has(command.destinationSlotId.toLowerCase())) {
      return refused(document, "VISUAL_ID_DUPLICATE", "Choose a new visual slot.");
    }
    ensureStashOutline(working);
    const source = stashRowById(working, command.stashRowId);
    const still = stashedResearchStillV2(source);
    if (!source || !still && (source.type !== "visual_only" || source.clearedNarration || source.additionalVisuals?.length) ||
      (working.stashGroups ?? []).some((group) => group.rowIds.includes(command.stashRowId))) {
      return refused(document, "STASH_VISUAL_UNAVAILABLE", "Choose a single ungrouped stashed visual.");
    }
    const converted = still ? { value: still } : toNarratedPlacementV2(wordlessPlacementsV2(source as VisualOnlyBlockV2)[0]!);
    if (!("value" in converted)) return refused(document, converted.code, converted.message);
    if (!removeOrdinaryStashClip(working, command.stashRowId, true)) {
      return refused(document, "STASH_VISUAL_UNAVAILABLE", "This visual has saved references that require restoring its whole row.");
    }
    target.unattachedVisuals = [...(target.unattachedVisuals ?? []), {
      slotId: command.destinationSlotId, payload: converted.value, version: 1,
    }];
    sequence.version += 1;
    target.version += 1;
    markStashOriginEditedV2(target);
  } else if (command.kind === "set_stash_outline") {
    if (!Array.isArray(command.entries)) return refused(document, "STASH_OUTLINE_COMMAND_INVALID", "Provide the complete ordered Stash outline.");
    const current = ensureStashOutline(working);
    const currentKinds = outlineMap(current);
    if (command.entries.some((entry) => !entry || typeof entry !== "object" || currentKinds.get(entry.rowId)?.kind !== entry.kind) || command.entries.length !== current.length) {
      return refused(document, "STASH_OUTLINE_KIND_IMMUTABLE", "Organizing the outline cannot create, remove, or reclassify saved rows.");
    }
    for (const group of working.stashGroups ?? []) {
      if (!audioSpanTouchesRows(working, new Set(group.rowIds))) continue;
      const location = (entries: StashOutlineEntryV2[]) => entries.flatMap((entry, index) =>
        group.rowIds.includes(entry.rowId) ? [{ rowId: entry.rowId, index, parentRowId: entry.parentRowId, sectionId: entry.sectionId }] : []);
      if (!sameAuthoringJsonV2(location(current), location(command.entries))) {
        return refused(document, "AUDIO_REVIEW_REQUIRED", "Review the grouped audio intent before changing this Stash outline location.");
      }
    }
    working.stashOutline = structuredClone(command.entries);
  } else if (command.kind === "place_stash_rows") {
    const index = gapIndex(blocks, command.destination);
    if (index === null) return refused(document, "ROW_DESTINATION_INVALID", "Choose an exact current section gap.");
    const entries = ensureStashOutline(working);
    const subtree = selectedOutlineSubtree(entries, command.rowIds);
    if (!subtree) return refused(document, "ROW_SELECTION_INVALID", "Select distinct Stash outline items without selecting a descendant twice; each selected item's descendants move with it.");
    const requested = command.includeDescendants === false ? subtree.filter((entry) => command.rowIds.includes(entry.rowId)) : subtree;
    // Place ignores completed descendants and checked standalone clips even when
    // Hide completed is off. An explicitly selected completed note remains a
    // deliberate whole-note copy (S03-STASH-020).
    const eligible = requested.filter((entry) => {
      const row = stashRowById(working, entry.rowId);
      return row && (!stashChecklistV2(row).completed || entry.kind === "note" && command.rowIds.includes(entry.rowId));
    });
    if (eligible.length === 0) return refused(document, "STASH_NOTHING_TO_PLACE", "There is no unfinished Stash material to place in the script.");
    const moving = new Set(eligible.filter((entry) => entry.kind !== "note").map((entry) => entry.rowId));
    for (const group of working.stashGroups ?? []) {
      if (!group.rowIds.some((rowId) => moving.has(rowId))) continue;
      if (group.rowIds.some((rowId) => command.rowIds.includes(rowId)) ||
          !group.rowIds.every((rowId) => moving.has(rowId))) {
        return refused(document, "STASH_GROUP_ATOMIC_REQUIRED", "Place all rows of a Stash group together.");
      }
      removeGroup(working, group.id);
    }
    const origins = new Map<string, StashOriginV2>();
    for (const entry of eligible) {
      const anchors = outlineSiblingAnchors(entries, entry.rowId);
      if (!anchors) return refused(document, "ROW_SELECTION_INVALID", "Each selected row needs a current Stash outline location.");
      origins.set(entry.rowId, {
        kind: entry.kind,
        parentRowId: entry.parentRowId,
        sectionId: entry.sectionId,
        ...anchors,
        ...(freezeOriginalSiblingCandidatesV2(entries, entry.rowId) ?? {}),
        ...(freezeOriginalParentContextV2(entries, entry.rowId) ? {
          originalParentContext: freezeOriginalParentContextV2(entries, entry.rowId)!,
        } : {}),
        returnEligible: true,
      });
    }
    const copies = new Map<string, NarrationBlockV2>();
    for (const [ordinal, entry] of eligible.entries()) {
      const row = stashRowById(working, entry.rowId);
      if (entry.kind === "note") {
        if (row?.type !== "narration") return refused(document, "STASH_NOTE_CONTENT_INVALID", "A saved note must contain a narration row.");
        const checklist = stashChecklistV2(row);
        const copied = copyStashNoteAsSpokenV2(row, `${document.id}:${expectedRevision}:${entry.rowId}:${ordinal}`);
        const firstCheck = !checklist.completed;
        copied.stashOrigin = {
          ...origins.get(entry.rowId)!,
          sourceNoteRowId: row.id,
          sourceContentStamp: stashNoteContentStampV2(row),
          completionCaused: firstCheck,
          completionManualRevision: checklist.manualRevision,
        };
        if (!presentAttachedFootageForSortingV2(copied, true)) {
          return refused(document, "STASH_ATTACHMENT_VISUAL_CONFLICT", "The copied note needs one safe visual slot for its owned footage.");
        }
        if (firstCheck) row.stashChecklist = {
          completed: true, manualRevision: checklist.manualRevision, automaticCopyId: copied.id,
        };
        copies.set(row.id, copied);
        if (copied.tokens.length) stashWordPlacements.push({ noteRowId: row.id,
          sourceStamp: copied.stashOrigin.sourceContentStamp!, tokenIds: copied.tokens.map(({ id }) => id) });
      } else if (row) {
        row.stashOrigin = origins.get(entry.rowId)!;
        if (row.type === "visual_only") delete row.stashChecklist;
        if (row.type === "narration" && !presentAttachedFootageForSortingV2(row, true)) {
          return refused(document, "STASH_ATTACHMENT_VISUAL_CONFLICT", "The note needs an unambiguous primary visual slot and footage with an explicitly muted or quiet source-audio policy.");
        }
      }
    }
    if (command.includeDescendants === false) {
      // Keep ordinary children in Stash and promote only direct children of moved roots.
      for (const entry of entries) {
        if (entry.parentRowId !== null && moving.has(entry.parentRowId)) {
          entry.parentRowId = origins.get(entry.parentRowId)!.parentRowId;
        }
      }
    }
    const stashOrder = stashRowsInVisibleOrder(working).map((row) => row.id);
    const taken = moving.size ? takeStashRows(working, moving, stashOrder) : { rows: [] as Row[] };
    if ("code" in taken) return { ok: false, document, diagnostics: [taken] };
    const movedById = new Map(taken.rows.map((row) => [row.id, row]));
    moved = eligible.flatMap((entry) => {
      const row = copies.get(entry.rowId) ?? movedById.get(entry.rowId);
      return row ? [row] : [];
    });
    placementCounts = {
      copiedNotes: copies.size,
      movedClips: eligible.filter((entry) => entry.kind === "clip").length,
      movedSavedRows: eligible.filter((entry) => entry.kind === "row").length,
      skippedCompleted: requested.length - eligible.length,
      attachedFootageCopies: [...copies.values()].filter((row) => !!row.attachedFootage).length,
    };
    blocks.splice(index, 0, ...moved);
  } else return refused(document, "ROW_COMMAND_INVALID", "Unknown row edit command.");
  if (command.kind === "restore_stash_rows" || command.kind === "place_stash_rows" || command.kind === "place_stash_group") {
    refreshPartialRestoreBoundary(document, working, command.destination, moved);
  }
  if (moved.some((row) => stashedResearchStillV2(row))) {
    return refused(document, "STASH_STILL_NEEDS_WORDS", "Place this Research still in a row with spoken words, so it keeps its Research record.");
  }
  const transitionOnly = command.kind === "set_transition_menu" || command.kind === "add_row_transition" || command.kind === "edit_row_transition" || command.kind === "remove_row_transition";
  if (!transitionOnly) {
    if (working.stashSections?.length === 0) delete working.stashSections;
    if (working.stashOutline?.length === 0 && !working.stashSections?.length) delete working.stashOutline;
    if (working.stash?.length === 0 && document.stash === undefined) delete working.stash;
  }
  if (command.kind !== "edit_presenter_choices" && !transitionOnly) {
    settlePresenterChoicesV2(document, working);
    const lost = lostPresenterChoicesV2(document, working);
    if (lost) return { ok: false, document, diagnostics: [lost] };
  }
  const researchLocationProblem = transitionOnly ? null : reconcileResearchStashLocationsV2(working);
  if (researchLocationProblem) return refused(document, "RESEARCH_STASH_INVALID", researchLocationProblem);
  if (JSON.stringify(working) === JSON.stringify(document)) return refused(document, "ROW_EDIT_NO_CHANGE", "The edit would leave Stash and Draft unchanged.");
  // A split or join has already moved each transition and music cue to the row that holds its words.
  const relationshipProblem = transitionOnly || command.kind === "split_row" || command.kind === "join_rows"
    ? null
    : updateRelationships(document, working, command, new Set(moved.map((row) => row.id)));
  if (relationshipProblem) return { ok: false, document, diagnostics: [relationshipProblem] };
  working.rowEditRevision = expectedRevision + 1;
  if (!transitionOnly) invalidateChangedStashSourceLinksV2(document, working);
  const after = validateScriptDocumentV2(working);
  const signature = (document: ScriptDocumentV2, item: AuthoringDiagnosticV2) => {
    if (item.code === "MUSIC_MATCH_INVALID") return JSON.stringify([item.code, item.blockId, item.entityId, item.message]);
    const path = item.jsonPath.replace(/^\/activeDraft\/(blocks|supportingItems)\/(\d+)(?=\/|$)/, (_match: string, collection: "blocks" | "supportingItems", index: string) => `/activeDraft/${collection}/${document.activeDraft[collection][Number(index)]?.id ?? index}`);
    return JSON.stringify([item.code, item.blockId, item.entityId, item.message, path]);
  };
  const existing = new Map<string, number>();
  before.diagnostics.filter((item) => item.severity !== "warning").forEach((item) => {
    const key = signature(document, item);
    existing.set(key, (existing.get(key) ?? 0) + 1);
  });
  const errors = after.diagnostics.filter((item) => {
    if (item.severity === "warning") return false;
    const key = signature(working, item);
    const count = existing.get(key) ?? 0;
    if (count === 0) return true;
    existing.set(key, count - 1);
    return false;
  });
  if (errors.length) return { ok: false, document, diagnostics: errors };
  const stashEvidence = {
    ...(stashWordPlacements.length ? { stashWordPlacements } : {}),
    ...(reversibleStashCopyId ? { reversibleStashCopyId } : {}),
  };
  if (transitionOnly || command.kind === "set_visual_only_clip_audio_policy" || command.kind === "edit_presenter_choices" || command.kind === "edit_youtube_presentation" || command.kind === "edit_table_highlights" || command.kind === "place_direct_clip_audio" || command.kind === "place_row_audio" || command.kind === "edit_row" || command.kind === "edit_narration_text" || command.kind === "stash_selected_words" || command.kind === "insert_stash_note_words" || command.kind === "set_quote_passage_highlight" || command.kind === "rename_visual_placement" || command.kind === "reorder_visual_only" || command.kind === "set_visual_only_hold" || command.kind === "set_visual_only_audio_match" || command.kind === "add_visual_to_wordless_row" || command.kind === "set_wall_of_text_copy" || command.kind === "move_wordless_visual" || command.kind === "create_row_audio_span" || command.kind === "delete_row_audio_span" || command.kind === "create_row" || command.kind === "delete_rows" || command.kind === "save_stash_group" ||
    command.kind === "split_row" || command.kind === "join_rows" || command.kind === "create_section" ||
    command.kind === "rename_section" || command.kind === "delete_section_break") {
    const saved = serializedDocument(working);
    return saved
      ? { ok: true, document: saved, diagnostics: operationDiagnostics, ...stashEvidence }
      : refused(document, "ROW_CONTENT_INVALID", "The row edit must be losslessly representable as valid saved JSON.");
  }
  return { ok: true, document: working, diagnostics: [], ...stashEvidence, ...(placementCounts ? { placementCounts } : {}) };
}

/** Serialized authoring drafts may contain unresolved intent; schema/identity corruption is refused. */
export function serializeAuthoringDocumentV2(document: ScriptDocumentV2): string {
  const ancestors = new Set<object>();
  const isJson = (value: unknown): boolean => {
    if (value === null || typeof value === "string" || typeof value === "boolean") return true;
    if (typeof value === "number") return Number.isFinite(value);
    if (typeof value !== "object" || ancestors.has(value)) return false;
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return false;
    ancestors.add(value);
    const valid = Object.values(value).every(isJson);
    ancestors.delete(value);
    return valid;
  };
  if (!isJson(document)) throw new Error("Saved authoring data must be losslessly representable as JSON.");
  const result = deserializeAuthoringDocumentV2(JSON.stringify(document));
  if (!result.ok) throw new Error(result.diagnostics.map((item) => item.message).join("; "));
  return JSON.stringify(result.document);
}

function serializedDocument(document: ScriptDocumentV2): ScriptDocumentV2 | null {
  try {
    return JSON.parse(serializeAuthoringDocumentV2(document)) as ScriptDocumentV2;
  } catch {
    return null;
  }
}

/** Problems that mean a saved script cannot be read. Everything else is unfinished authoring. */
export const UNREADABLE_DOCUMENT_CODES_V2: readonly string[] = ["SCHEMA_INVALID", "PAGE_PLACEMENT_INVALID", "ENTITY_ID_DUPLICATE", "BLOCK_ID_DUPLICATE", "ROW_REFERENCE_INVALID", "PLAIN_DIRECTION_INTENT_INVALID", "FOOTAGE_OWNER_DUPLICATE", "RESEARCH_CLIP_INVALID", "YOUTUBE_PRESENTATION_INVALID", "STASH_GROUP_INVALID", "STASH_VISUAL_CUE_INVALID", "RESEARCH_STASH_INVALID", "PRESENTER_CHOICES_INVALID", "CLEARED_NARRATION_INVALID", "WALL_OF_TEXT_NOT_EXCLUSIVE", "QUOTE_BOX_TEXT_INVALID", "QUOTE_BOX_ITALIC_SPAN_INVALID", ...TABLE_FATAL_CODES];

export function deserializeAuthoringDocumentV2(json: string): { ok: true; document: ScriptDocumentV2 } | { ok: false; diagnostics: AuthoringDiagnosticV2[] } {
  let document: unknown;
  try { document = JSON.parse(json); } catch { return { ok: false, diagnostics: [diagnostic("DOCUMENT_JSON_INVALID", "The saved document is not valid JSON.")] }; }
  const validation = validateScriptDocumentV2(document);
  // A stale match is recoverable authoring state after concurrent cue removal;
  // retain it for an explicit clear and let the compiler refuse to guess.
  const fatal = validation.diagnostics.filter((item) => UNREADABLE_DOCUMENT_CODES_V2.includes(item.code));
  return fatal.length ? { ok: false, diagnostics: fatal } : { ok: true, document: document as ScriptDocumentV2 };
}

/** Session-owned history is independent of consumer views; no collaborative undo is implied. */
export function createRowEditSessionV2(initial: ScriptDocumentV2, projectHoldMs = LEGACY_VISUAL_HOLD_MS,
  eligibleMusicSources: readonly RowAudioSourceV2[] = [], trustedTransitionSettings?: TrustedTransitionSettingsV2, trustedTransitionMenu?: TrustedTransitionMenuV2) {
  let current = structuredClone(initial);
  let revision = current.rowEditRevision ?? 0;
  const history: ScriptDocumentV2[] = [];
  const redoHistory: ScriptDocumentV2[] = [];
  /**
   * D124: the split this session made last, while nothing has changed since.
   * Every edit and every Undo advances the revision, so one number proves that.
   */
  let lastSplit: { revision: number; before: ScriptDocumentV2; rowIds: [string, string] } | null = null;
  return {
    get document() { return structuredClone(current); },
    get revision() { return revision; },
    get undoDepth() { return history.length; },
    get redoDepth() { return redoHistory.length; },
    view(kind: "script" | "outline" | "stash") {
      if (kind === "stash") return structuredClone(current.stash ?? []);
      return structuredClone(kind === "outline" ? current.activeDraft.blocks.filter((block) => block.type === "section") : current.activeDraft.blocks);
    },
    apply(command: RowEditCommandV2, expectedRevision = revision, trustedRowAudioSource?: RowAudioSourceV2, trustedYouTubePresentation?: TrustedYouTubePresentationV2): RowEditResultV2 {
      if (expectedRevision !== revision) return refused(structuredClone(current), "ROW_REVISION_STALE", "The session changed before this edit.");
      const split = lastSplit;
      if (split && split.revision === revision && revision !== Number.MAX_SAFE_INTEGER &&
        isSplitOrJoinCommandV2(command) && command.kind === "join_rows" && joinReversesSplitV2(current, command, split.rowIds)) {
        // Joining the two halves straight back restores the row exactly as it was before the
        // split: clipped visuals get their words back and no paragraph break is added. It is
        // still one edit, so Undo returns to the split rows.
        lastSplit = null;
        history.push(current);
        redoHistory.length = 0;
        revision++;
        current = { ...structuredClone(split.before), rowEditRevision: revision };
        return { ok: true, document: structuredClone(current), diagnostics: [] };
      }
      const result = applyRowEditV2(current, current.rowEditRevision ?? 0, command, projectHoldMs, trustedRowAudioSource, eligibleMusicSources, undefined, trustedTransitionSettings, trustedTransitionMenu, trustedYouTubePresentation);
      if (result.ok) {
        lastSplit = command.kind === "split_row"
          ? { revision: revision + 1, before: current, rowIds: [command.rowId, command.newRowId] }
          : null;
        history.push(current); current = result.document; revision++;
        redoHistory.length = 0;
      }
      return { ...result, document: structuredClone(result.document) };
    },
    /**
     * Visual edits share the row history. A confirmed range change and all its
     * fallout (neighbouring ranges, On Camera passages, framing, returns, card
     * order) are exactly one entry; a refused edit adds none.
     */
    applyVisualEdit(command: VisualSequenceEditCommandV2, expectedRevision = revision): VisualSequenceEditResultV2 {
      if (expectedRevision !== revision || revision === Number.MAX_SAFE_INTEGER) {
        return refused(structuredClone(current), "ROW_REVISION_STALE", "The session changed before this edit, or its revision cannot advance.");
      }
      const blockId = command.kind === "move_payload" ? command.sourceBlockId : command.blockId;
      const row = current.activeDraft.blocks.find((block) => block.id === blockId);
      const sequenceVersion = row?.type === "narration" ? row.primaryVisualSequence?.version ?? 0 : 0;
      const result = applyVisualSequenceEditV2(current, sequenceVersion, command, projectHoldMs);
      if (!result.ok) return { ...result, document: structuredClone(current) };
      history.push(current);
      redoHistory.length = 0;
      revision++;
      current = { ...result.document, rowEditRevision: revision };
      return { ...result, document: structuredClone(current) };
    },
    /** A host-resolved quote transfer participates in the same atomic history. */
    applyReviewedQuote(itemId: string, request: import("./research-quote-placement.js").ResearchQuotePlacementV2,
      resolved: import("./research-quote-placement.js").AuthorizedResearchQuoteV2, makeId: () => string): RowEditResultV2 {
      const result = consumeRestoredResearchQuoteV2(current, itemId, request, resolved, makeId);
      if (result.ok) {
        history.push(current);
        redoHistory.length = 0;
        lastSplit = null;
        current = result.document;
        revision++;
      }
      return { ...result, document: structuredClone(result.document) };
    },
    applyMusicCueEdit(edit: MusicCueEditV2, expectedRevision = revision): MusicCueEditResultV2 {
      const result = editMusicCueV2(current, expectedRevision, edit);
      if (result.ok) {
        history.push(current);
        redoHistory.length = 0;
        lastSplit = null;
        current = result.document;
        revision++;
      }
      return { ...result, document: structuredClone(result.document) };
    },
    undo(): RowEditResultV2 {
      if (revision === Number.MAX_SAFE_INTEGER) return refused(structuredClone(current), "ROW_REVISION_STALE", "The session revision cannot advance.");
      const previous = history.pop();
      if (!previous) return refused(structuredClone(current), "ROW_UNDO_EMPTY", "There is no row transaction to undo.");
      redoHistory.push(current);
      lastSplit = null;
      revision++;
      current = { ...previous, rowEditRevision: revision };
      return { ok: true, document: structuredClone(current), diagnostics: [] };
    },
    redo(): RowEditResultV2 {
      if (revision === Number.MAX_SAFE_INTEGER) return refused(structuredClone(current), "ROW_REVISION_STALE", "The session revision cannot advance.");
      const next = redoHistory.pop();
      if (!next) return refused(structuredClone(current), "ROW_REDO_EMPTY", "There is no row transaction to redo.");
      history.push(current);
      lastSplit = null;
      revision++;
      current = { ...next, rowEditRevision: revision };
      return { ok: true, document: structuredClone(current), diagnostics: [] };
    },
  };
}
