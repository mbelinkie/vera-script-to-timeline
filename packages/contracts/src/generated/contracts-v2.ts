/**
 * Generated from /contracts by npm run generate:contracts.
 * Do not edit by hand.
 */
/* eslint-disable @typescript-eslint/no-duplicate-type-constituents -- JSON Schema conditionals repeat shared token fields. */

export type NarrationBlockV2 = {
  [k: string]: unknown;
} & {
  resolveCut?: ResolveCutV2;
  type: "narration";
  id: string;
  orderKey: string;
  text: string;
  tokens: NarrationToken[];
  /**
   * Whole-row nonspoken intent: text is exact literal content, including square brackets, never a parsed direction delimiter. Omit for ordinary and legacy narration; false is not a valid value.
   */
  plainDirection?: true;
  /**
   * Optional typed narration annotations. Omission is equivalent to an empty array.
   */
  annotations?: NarrationAnnotation[];
  /**
   * Optional explicit performance beats. Omission or an empty array derives deterministic sentence beats at export time.
   */
  performanceBeats?: PerformanceBeat[];
  primaryVisualSequence?: PrimaryVisualSequence;
  overlayEvents: OverlayEventV2[];
  timingPolicy: "narration_spine";
  state: "active" | "excluded";
  notes: string[];
  stashOrigin?: StashOriginV2;
  stashChecklist?: StashChecklistV2;
  version: number;
  /**
   * Explicitly owned footage clip; never an ordinary Stash outline row. The contained clip row is authoritative until converted into an active visual occurrence.
   */
  attachedFootage?: AttachedFootageV2;
  /**
   * Deliberately placed visuals that lost every anchor word in a range edit. They are kept for Attach to words recovery and are never built. On Camera is never stored here. Omission is equivalent to an empty array.
   */
  unattachedVisuals?: UnattachedVisualV2[];
  /**
   * The take chosen for each run of words, in the order chosen. Omitted when empty. Where a live merge leaves two items on one word, the later item applies.
   *
   * @minItems 1
   */
  presenterReadings?: [PresenterReadingChoiceV2, ...PresenterReadingChoiceV2[]];
  /**
   * Words marked to be recorded again. Omitted when empty.
   *
   * @minItems 1
   */
  presenterPickups?: [PresenterPickupV2, ...PresenterPickupV2[]];
  /**
   * What was decided about individual cuts. Omitted when empty.
   *
   * @minItems 1
   */
  presenterCuts?: [PresenterCutV2, ...PresenterCutV2[]];
  /**
   * Takes shortlisted for this row. Omitted when empty.
   *
   * @minItems 1
   */
  presenterShortlist?: [PresenterShortlistedTakeV2, ...PresenterShortlistedTakeV2[]];
  /**
   * Deleted sentences that had take choices, kept so the choices are not lost. Omitted when empty.
   *
   * @minItems 1
   */
  presenterRemoved?: [PresenterRemovedSentenceV2, ...PresenterRemovedSentenceV2[]];
};
export type NarratedVisualPayloadV2 = {
  [k: string]: unknown;
} & {
  kind: "visual";
  payloadId: string;
  youtubePresentation?: YouTubePresentationV2;
  /**
   * Optional name for this visual placement only, never the referenced media source.
   */
  displayName?: string;
  pictureKind:
    | "unresolved_visual"
    | "clip"
    | "image"
    | "capture"
    | "graphic"
    | "intentional_placeholder";
  source:
    | MediaReferenceSource
    | CaptureRevisionSource
    | ResearchPageRevisionSourceV2
    | ResearchSavedPageSourceV2
    | GraphicRevisionSource
    | UnresolvedVisualSource
    | IntentionalPlaceholderSource
    | UrlSource;
  sourceUsage:
    | (
        | {
            sourceInFrame: number;
            sourceOutFrame?: never;
          }
        | {
            sourceInFrame?: never;
            sourceOutFrame: number;
          }
      )
    | null;
  audioPolicy: "mute" | "quiet";
  pagePin?: PagePlacementPinV2;
  pageCues?: PageSpotlightCueV2[];
  pageFraming?: PageFramingV2;
  articlePresentation?: ArticlePresentationV2;
  framingPolicy?: "contain" | "cover" | "native";
  /**
   * Per-occurrence still-image override; absent inherits the frozen authoring default.
   */
  imageMotion?:
    | {
        mode: "none";
      }
    | {
        mode: "native_dynamic_zoom";
        start: ImageMotionFrameV1;
        end: ImageMotionFrameV1;
        easing: "linear" | "ease_in" | "ease_out" | "ease_in_out";
      };
  researchClip?: ResearchClipSnapshotV2 | ResearchPlainClipSnapshotV2;
  researchStill?: ResearchStillSnapshotV2;
  /**
   * Per-occurrence on-screen credit; absent is off.
   */
  showResearchStillCredit?: boolean;
  researchQuotePicture?: ResearchQuotePictureV2;
  frameBinding?: ResearchFrameBindingV2;
  selectedSourceRange?: {
    startFrame: number;
    durationFrames: number;
  };
};
export type OverlayEventV2 = {
  [k: string]: unknown;
} & {
  id: string;
  payload: NarratedVisualPayloadV2;
  timing: TimedPlacement;
  quoteBox?: QuoteBoxV2;
  lowerThird?: LowerThirdV2;
  table?: TableV2;
  backgroundEffect?: GraphicBackgroundEffectV2;
  version: number;
};
export type TimedPlacement = (
  | {
      start: unknown;
      end: unknown;
      [k: string]: unknown;
    }
  | {
      start: unknown;
      durationMs: unknown;
      [k: string]: unknown;
    }
  | {
      end: unknown;
      durationMs: unknown;
      [k: string]: unknown;
    }
) & {
  kind: "timed";
  start?:
    | {
        kind: "word";
        anchor: WordInpointAnchor;
      }
    | {
        kind: "between_blocks";
        beforeBlockId: string;
        afterBlockId: string;
      }
    | {
        kind: "event_edge";
        eventId: string;
        edge: "start" | "end";
      }
    | {
        kind: "audible_word_end";
        anchor: WordAudibleEndAnchor;
      };
  end?:
    | {
        kind: "word";
        anchor: WordInpointAnchor;
      }
    | {
        kind: "between_blocks";
        beforeBlockId: string;
        afterBlockId: string;
      }
    | {
        kind: "event_edge";
        eventId: string;
        edge: "start" | "end";
      }
    | {
        kind: "audible_word_end";
        anchor: WordAudibleEndAnchor;
      };
  durationMs?: number;
};
export type VisualOnlyBlockV2 = {
  [k: string]: unknown;
} & {
  resolveCut?: ResolveCutV2;
  type: "visual_only";
  id: string;
  orderKey: string;
  payload: StandaloneVisualPayloadV2;
  visualOnlyTiming: VisualOnlyTimingV2;
  /**
   * One-shot default for a newly inserted, still-unbound logged Research clip in its own Draft row.
   */
  researchGapAudioDefaultPending?: true;
  /**
   * @minItems 1
   */
  additionalVisuals?: [VisualOnlyAdditionalV2, ...VisualOnlyAdditionalV2[]];
  /**
   * The picture sequence of a wordless row that came from clearing editable narration.
   */
  clearedNarration?: {
    id: string;
    version: number;
    /**
     * @minItems 2
     */
    slots: [
      {
        id: string;
        version: number;
        visualId: string;
      },
      {
        id: string;
        version: number;
        visualId: string;
      },
      ...{
        id: string;
        version: number;
        visualId: string;
      }[],
    ];
  };
  stashChecklist?: StashChecklistV2;
  stashOrigin?: StashOriginV2;
  version: number;
  researchClip?: ResearchClipSnapshotV2 | ResearchPlainClipSnapshotV2;
  frameBinding?: ResearchFrameBindingV2;
};
export type StandaloneVisualPayloadV2 = {
  [k: string]: unknown;
} & {
  kind: "visual";
  payloadId: string;
  youtubePresentation?: YouTubePresentationV2;
  /**
   * Optional name for this visual placement only, never the referenced media source.
   */
  displayName?: string;
  pictureKind:
    | "clip"
    | "image"
    | "capture"
    | "graphic"
    | "intentional_placeholder"
    | "unresolved_visual"
    | "wall_of_text";
  source:
    | (
        | MediaReferenceSource
        | CaptureRevisionSource
        | ResearchPageRevisionSourceV2
        | ResearchSavedPageSourceV2
        | GraphicRevisionSource
        | UnresolvedVisualSource
        | IntentionalPlaceholderSource
        | UrlSource
      )
    | WallOfTextSource;
  researchStill?: ResearchStillSnapshotV21;
  audioPolicy: "mute" | "quiet" | "full";
  pagePin?: PagePlacementPinV2;
  pageCues?: PageSpotlightCueV2[];
  pageFraming?: PageFramingV2;
  articlePresentation?: ArticlePresentationV2;
  framingPolicy?: "contain" | "cover" | "native";
  /**
   * Per-occurrence still-image override; absent inherits the frozen authoring default.
   */
  imageMotion?:
    | {
        mode: "none";
      }
    | {
        mode: "native_dynamic_zoom";
        start: ImageMotionFrameV1;
        end: ImageMotionFrameV1;
        easing: "linear" | "ease_in" | "ease_out" | "ease_in_out";
      };
};
export type VisualOnlyTimingV2 = {
  [k: string]: unknown;
} & {
  kind: "visual_only";
  durationOverrideMs?: number;
  /**
   * Exact hold in seconds, retained independently of the source range when replacing a wordless clip.
   */
  placementDuration?: {
    numerator: number;
    denominator: number;
  };
  /**
   * The fixed hold was materialized from the prior effective system default to keep wordless playout unchanged. Omitted for custom or unknown-origin fixed holds.
   */
  systemPreservedDefaultHold?: true;
  /**
   * Explicit opt-in to match this untimed visual's duration to one saved music cue. The fixed hold remains the fallback if the match is cleared.
   */
  matchAudioDuration?: {
    cueId: string;
  };
  selectedSourceRange?: {
    startFrame: number;
    durationFrames: number;
  };
};
export type VisualOnlyAdditionalV2 = {
  [k: string]: unknown;
} & {
  payload: StandaloneVisualPayloadV2;
  visualOnlyTiming: VisualOnlyTimingV2;
  researchClip?: ResearchClipSnapshotV2 | ResearchPlainClipSnapshotV2;
  frameBinding?: ResearchFrameBindingV2;
} & {
  payload: StandaloneVisualPayloadV2;
  visualOnlyTiming: VisualOnlyTimingV2;
  researchClip?: ResearchClipSnapshotV2 | ResearchPlainClipSnapshotV2;
  frameBinding?: ResearchFrameBindingV2;
};
export type SupportingItemV2 = {
  [k: string]: unknown;
} & {
  id: string;
  version: number;
  orderKey: string;
  role:
    "picture" | "audio_cue" | "citation" | "editor_note" | "draft_note" | "reference";
  content: string;
  pictureKind?:
    | "unresolved_visual"
    | "clip"
    | "image"
    | "capture"
    | "graphic"
    | "intentional_placeholder";
  source?:
    | MediaReferenceSource
    | CaptureRevisionSource
    | ResearchPageRevisionSourceV2
    | ResearchSavedPageSourceV2
    | GraphicRevisionSource
    | UnresolvedVisualSource
    | IntentionalPlaceholderSource
    | UrlSource;
  placement: UnplacedPlacement | RangePlacement | PointPlacement | TimedPlacement;
  displayAttachment?:
    | TextAnchorRange
    | (
        | {
            kind: "word";
            anchor: WordInpointAnchor;
          }
        | {
            kind: "between_blocks";
            beforeBlockId: string;
            afterBlockId: string;
          }
        | {
            kind: "event_edge";
            eventId: string;
            edge: "start" | "end";
          }
        | {
            kind: "audible_word_end";
            anchor: WordAudibleEndAnchor;
          }
      );
};
export type BuildIdentityV2 = {
  [k: string]: unknown;
} & {
  buildId: string;
  manifestId: string;
  reportId: string;
  buildClass: "preview" | "release";
  /**
   * Explicit forced Preview for undefined/request slates; never bypasses structural, timing, source, or preparation failures.
   */
  forcePreviewVisuals?: boolean;
};
export type TokenTimingV2 = {
  [k: string]: unknown;
} & {
  [k: string]: unknown;
} & {
  tokenId: string;
  startOffset: number;
  endOffset: number;
  quotedText: string;
  startTime: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  audibleEnd?: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  endBasis: "evidenced_audible_end" | "next_word_derived" | "unknown";
} & {
  tokenId: string;
  startOffset: number;
  endOffset: number;
  quotedText: string;
  startTime: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  audibleEnd?: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  endBasis: "evidenced_audible_end" | "next_word_derived" | "unknown";
};
export type OccurrenceMediaResolutionV2 = {
  [k: string]: unknown;
} & {
  payloadId: string;
  owner:
    | {
        kind: "primary_slot";
        sequenceId: string;
        slotId: string;
      }
    | {
        kind: "overlay_event";
        blockId: string;
        overlayEventId: string;
      }
    | {
        kind: "visual_only_block";
        blockId: string;
      };
  mediaReferenceId: string;
  /**
   * Exact independently verified saved Page identity, not merely equal raster bytes.
   */
  selectedPage?:
    | LocalPageCaptureIdentityV2
    | ResearchPageRevisionSourceV2
    | ResearchSavedPageSourceV2;
  researchStill?: ResearchStillSnapshotV23;
  sourceSnapshot: {
    system: "research" | "local_import" | "captured_frame" | "graphic_asset";
    snapshotId: string;
    version: number;
    packageId: string;
    contentHash: string;
    probeHash: string;
  };
  logicalSourceBounds: LogicalSourceBoundsV2;
  sourceFrameMap: SourceFrameMapV1;
  occurrenceSourceInFrame: number;
  selectedSourceRange: FrameRangeV2 | null;
  preparedMediaRequirementKey: string | null;
  graphicContentClass?: "legacy_unclassified" | "manual" | "derived";
  graphicContentBinding?: GraphicContentBinding;
};
export type PreparedMediaBindingV1 = {
  [k: string]: unknown;
} & {
  requirementKey: string;
  mode: "verified_reuse" | "derived_cfr";
  /**
   * Exact independently verified saved Page identity, not merely equal raster bytes.
   */
  selectedPage?:
    | LocalPageCaptureIdentityV2
    | ResearchPageRevisionSourceV2
    | ResearchSavedPageSourceV2;
  originalSource: {
    mediaReferenceId: string;
    contentHash: string;
    probeHash: string;
  };
  targetRate: RationalRate;
  requestedRange: RequestedPreparationRangeV1;
  profile: PreparationProfileV1;
  timeMapping: PreparationTimeMappingV1;
  verification: PreparedMediaVerificationV1;
  authorizationReference: string;
  artifactLocator: string;
  derivation?: PreparationDerivationV1;
  stillBackground?:
    PreparedSolidStillBackgroundV1 | PreparedBlurredCopyStillBackgroundV1;
};
export type BoundaryTokenEvidenceV1 = (
  | {
      onset: RationalTime & {
        numerator?: number;
        [k: string]: unknown;
      };
      [k: string]: unknown;
    }
  | {
      audibleEnd: RationalTime & {
        numerator?: number;
        [k: string]: unknown;
      };
      [k: string]: unknown;
    }
) & {
  tokenId: string;
  startOffset: number;
  endOffset: number;
  quotedText: string;
  onset?: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  audibleEnd?: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
};
export type MeasuredBoundaryVerificationV1 = {
  [k: string]: unknown;
} & {
  method: "measured_audio_boundaries/v1";
  algorithm: MeasuredBoundaryAlgorithmV1;
  /**
   * Canonical slash-separated project-relative locator; absolute paths and dot segments are not accepted.
   */
  measurementArtifactLocator: string;
  measurementArtifactHash: string;
  onsetBasis: "provider_word_marks_lag_verified" | "local_acoustic_alignment";
  onsetUncertainty: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  audibleEndUncertainty: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
};
export type GraphicProvenanceDerivation = {
  [k: string]: unknown;
} & {
  mode: "manual" | "deterministic";
  version: string;
  note: string;
  method: null | GraphicProvenanceMethod;
  parameters: JsonObject;
};
export type TimelineEventV2 = {
  [k: string]: unknown;
} & {
  resolveClip?: ResolveClipV2;
  eventId: string;
  kind:
    | "resolve_clip"
    | "narration"
    | "primary_visual"
    | "overlay_visual"
    | "quote_box"
    | "lower_third"
    | "table"
    | "still_credit"
    | "wall_of_text"
    | "source_audio"
    | "music"
    | "row_audio"
    | "placeholder"
    | "script_marker";
  trackId: string;
  trackRole:
    | "primary_root"
    | "child"
    | "overlay"
    | "presenter"
    | "narration"
    | "source_audio"
    | "music"
    | "ambience"
    | "effects"
    | "dialogue"
    | "placeholder"
    | "marker"
    | "subtitle";
  recordRange: FrameRangeV2;
  provenance: EventProvenanceV2;
  sourceRange: FrameRangeV2 | null;
  sourceTimeMapping: PreparationTimeMappingV1 | null;
  preparationBindingHash: string | null;
  audio: SourceAudioEventV2 | null;
  wallOfText?: WallOfTextTitleV2;
  /**
   * Frozen project intent for optional package-time baked-bar analysis.
   */
  encodedBars?:
    | {
        mode: "detect_and_fill";
      }
    | {
        mode: "keep";
        reason:
          | "explicit_framing"
          | "framing_ambiguous"
          | "still_route_unproven"
          | "motion_route_unproven"
          | "unsupported_picture_kind";
      };
  /**
   * An exact article sequence binding, separate from PDF, YouTube and legacy native motion.
   */
  articleFrameComposite?: {
    inventoryHash: string;
    shot: ArticleFrameShotV1;
  };
  ordinaryPdfComposite?: OrdinaryPdfCompositeV1;
  pageSpotlight?: PageSpotlightV1;
  youtubePageComposite?: YouTubePageCompositeV1;
  music?: MusicEventV2;
  pictureTreatment?:
    | (StillPictureTreatmentV2 | SlatePictureTreatmentV2 | StillFramePictureTreatmentV2)
    | null;
  stillCredit?: {
    pictureEventId: string;
    text: string;
  };
  quoteBox?: QuoteBoxV2;
  introBubble?: IntroBubbleV2;
  backgroundEffect?: GraphicBackgroundEffectV2;
  lowerThird?: LowerThirdV2;
  table?: TableV2;
  /**
   * Row-local ownership of one continuous Research quote still.
   *
   * @minItems 2
   */
  quoteBackgroundParts?: [
    {
      blockId: string;
      sequenceId: string;
      slotId: string;
      payloadId: string;
      recordRange: FrameRangeV2;
    },
    {
      blockId: string;
      sequenceId: string;
      slotId: string;
      payloadId: string;
      recordRange: FrameRangeV2;
    },
    ...{
      blockId: string;
      sequenceId: string;
      slotId: string;
      payloadId: string;
      recordRange: FrameRangeV2;
    }[],
  ];
  marker?: ScriptMarkerTreatmentV2;
};
export type SourceAudioEventV2 = {
  [k: string]: unknown;
} & {
  audioPolicy: "quiet" | "full";
  levelPolicyVersion: string;
  gainDb: -18 | -0.1 | 0;
  streamIndex: number;
  audioHash: string;
  sampleRange: FrameRangeV2;
};
export type SupportingItemResultV2 = {
  [k: string]: unknown;
} & {
  itemId: string;
  version: number;
  role:
    "picture" | "audio_cue" | "citation" | "editor_note" | "draft_note" | "reference";
  disposition: "placed" | "unplaced" | "omitted" | "blocked";
  recordRange: FrameRangeV2 | null;
  reason: string | null;
};
/**
 * Versioned report for one frozen v2 build, including typed diagnostics, source sufficiency, preparation state, migration issues, readiness, and recovery actions.
 */
export type BuildReportV2 = {
  [k: string]: unknown;
} & {
  schemaVersion: "build-report/v2";
  id: string;
  buildId: string;
  buildClass: "preview" | "release";
  status: "ready" | "blocked";
  document: DocumentBindingV2;
  compiler: CompilerIdentityV2;
  dependenciesHash: string;
  manifest: ManifestReferenceV2;
  timeline: TimelineSettingsV2;
  summary: BuildSummaryV2;
  eventResults: EventResultV2[];
  itemResults: (SupportingItemResultV2 | CitationReportItemResultV2)[];
  diagnostics: BuildDiagnosticV2[];
  recoveryActions: (
    | {
        kind: "repair_document";
        documentId: string;
        entity: EntityReferenceV2;
        instruction: string;
      }
    | {
        kind: "REPLACE_TEMPORARY_PRESENTER";
        documentId: string;
        slotId: string;
        instruction: string;
      }
    | {
        kind: "refresh_timing";
        blockId: string;
        expectedRevision: number;
        instruction: string;
      }
    | {
        kind: "rebind_media";
        occurrenceKey: string;
        mediaReferenceId: string;
        instruction: string;
      }
    | {
        kind: "prepare_media";
        requirementKey: string;
        instruction: string;
      }
    | {
        kind: "reattach_unplaced_item";
        supportingItemId: string;
        instruction: string;
      }
    | {
        kind: "select_supported_profile";
        profileHash: string;
        instruction: string;
      }
    | {
        kind: "retry_stage";
        stage: "narration" | "preparation" | "compilation";
        instruction: string;
      }
    | {
        kind: "manual_review";
        entity: EntityReferenceV2;
        instruction: string;
      }
    | {
        kind: "none";
        instruction: string;
      }
  )[];
  mediaPreparation: MediaPreparationSummaryV2;
  sourceSufficiency: SourceSufficiencyV2[];
  migrationIssues: MigrationDiagnosticV2[];
  readiness: ReadinessV2;
  manualCompletionItems: ManualCompletionItemV2[];
};
export type CitationReportItemResultV2 = {
  [k: string]: unknown;
} & {
  itemId: string;
  version: number;
  role: "citation";
  disposition: "placed" | "unplaced" | "omitted" | "blocked";
  recordRange: FrameRangeV2 | null;
  reason: string | null;
  /**
   * Exact frozen author-entered text of an active citation, with no limit beyond the saved script's own. Present only in a build report whose frozen compiler identity carries reportCitationText.
   */
  content: string;
};
export type SourceSufficiencyV2 = {
  [k: string]: unknown;
} & {
  requirementKey: string;
  status: "sufficient" | "insufficient" | "unknown";
  requiredRange: FrameRangeV2;
  availableRange: FrameRangeV2 | null;
  diagnosticId: string | null;
};
/**
 * A refused result has diagnostics and recovery guidance only; a compiled result always carries both a manifest and report, including when the report is blocked.
 */
export type CompilerResultV2 =
  | {
      kind: "compiled";
      manifest: TimelineManifestV2;
      report: BuildReportV2;
    }
  | {
      kind: "refused";
      /**
       * @minItems 1
       */
      diagnostics: [BuildDiagnosticV2, ...BuildDiagnosticV2[]];
      recoveryActions: (
        | {
            kind: "repair_document";
            documentId: string;
            entity: EntityReferenceV2;
            instruction: string;
          }
        | {
            kind: "REPLACE_TEMPORARY_PRESENTER";
            documentId: string;
            slotId: string;
            instruction: string;
          }
        | {
            kind: "refresh_timing";
            blockId: string;
            expectedRevision: number;
            instruction: string;
          }
        | {
            kind: "rebind_media";
            occurrenceKey: string;
            mediaReferenceId: string;
            instruction: string;
          }
        | {
            kind: "prepare_media";
            requirementKey: string;
            instruction: string;
          }
        | {
            kind: "reattach_unplaced_item";
            supportingItemId: string;
            instruction: string;
          }
        | {
            kind: "select_supported_profile";
            profileHash: string;
            instruction: string;
          }
        | {
            kind: "retry_stage";
            stage: "narration" | "preparation" | "compilation";
            instruction: string;
          }
        | {
            kind: "manual_review";
            entity: EntityReferenceV2;
            instruction: string;
          }
        | {
            kind: "none";
            instruction: string;
          }
      )[];
    };

/**
 * Generated aggregate type surface for the VERA shared contracts.
 */
export interface VeraContractsV2 {
  scriptDocument: ScriptDocumentV2;
  authoringProjectSettings: AuthoringProjectSettingsV1;
  compilerDependencies: CompilerDependenciesV2;
  timelineManifest: TimelineManifestV2;
  buildReport: BuildReportV2;
  compilerResult: CompilerResultV2;
  boundaryTokenEvidence: BoundaryTokenEvidenceV1;
  boundaryVerification: ReviewedBoundaryVerificationV1 | MeasuredBoundaryVerificationV1;
  wordAudibleEndAnchor: WordAudibleEndAnchor;
  authoringProjectSettingsV2: AuthoringProjectSettingsV2;
  presenterRecordings: PresenterRecordingsV1;
  presenterAnalysis: PresenterAnalysisV1;
  presenterAnalysisSubmission: PresenterAnalysisSubmissionV1;
  presenterReadingRecord: PresenterReadingRecordV1;
  authoringProjectDictionary: AuthoringProjectDictionaryV1;
  addProjectDictionaryWord: AddProjectDictionaryWordV1;
  projectDictionaryMutation: ProjectDictionaryMutationV1;
}
/**
 * Editor-independent ScriptDocument with structural primary visuals and independent overlay timing.
 */
export interface ScriptDocumentV2 {
  schemaVersion: "script-document/v2";
  id: string;
  projectId: string;
  title: string;
  scriptSettings?: ScriptSettings;
  activeDraft: ActiveDraft;
  /**
   * Reserved document surface; it remains empty until its owning contract is introduced.
   *
   * @maxItems 0
   */
  ideaOutline: never[];
  /**
   * Reserved document surface; it remains empty until its owning contract is introduced.
   *
   * @maxItems 0
   */
  extras: never[];
  liveHeadSequence: number;
  /**
   * Base64-encoded acknowledged collaborative state-vector evidence; it may be empty before collaboration exists.
   */
  liveStateVector: string;
  liveContentHash: string;
  /**
   * Local optimistic whole-row revision; absent means zero. Does not acknowledge or advance the collaborative live head.
   */
  rowEditRevision?: number;
  /**
   * Saved whole-row scratchpad, separate from Ideas/Extras and never build-eligible. Array and row order are authoritative.
   */
  stash?: RowStashBundleV2[];
  /**
   * Optional user-created Stash headings and their ordered saved-row membership.
   */
  stashSections?: StashSectionV2[];
  /**
   * Optional canonical mixed Stash order and note-parent relationships. When present, every saved row appears exactly once and stashSections rowIds are empty.
   */
  stashOutline?: StashOutlineEntryV2[];
  /**
   * Optional persisted organization of adjacent ordinary saved rows. Members reference canonical Stash identities, never copied row payloads or nested groups.
   */
  stashGroups?: StashRowGroupV2[];
  /**
   * Ordered compact, frozen Research occurrences. Each has one section and optionally one canonical Stash note owner. Never build-eligible.
   */
  stashResearchItems?: (
    StashResearchQuoteV2 | StashResearchStillV2 | StashResearchAudioV2
  )[];
  /**
   * Explicit picture-transition intent at an opening or between rows. Intent does not transfer automatically to new neighbors.
   */
  rowTransitions?: RowTransitionIntentV2[];
  /**
   * At most one Intro and one Outro. An entry whose row is gone is ignored, so two people editing at once never make the script unreadable.
   */
  introOutro?: (IntroV2 | OutroV2)[];
  /**
   * Saved row-span audio intent. The music build uses compiled active-row geometry and an explicit verified local file binding; a missing file is reported and omitted.
   */
  rowAudioSpans?: RowAudioSpanIntentV2[];
  rowReferences?: OpaqueRowReferenceV2[];
}
export interface ScriptSettings {
  presenterStillOverride?: PresenterStillReference;
  /**
   * Ordered project chooser identities, not applied transition policy. Absence uses the legacy menu; an empty array offers only Cut.
   */
  transitionMenu?: string[];
}
export interface PresenterStillReference {
  mediaReferenceId: string;
  artifactId: string;
  artifactVersion: number;
  contentHash: string;
  /**
   * Canonical slash-separated project-relative locator; absolute paths and dot segments are not accepted.
   */
  projectRelativeLocator: string;
  width: number;
  height: number;
  provenance: LocalImportProvenance | CapturedFrameProvenance;
}
export interface LocalImportProvenance {
  origin: "local_import";
  originalFilename: string;
}
export interface CapturedFrameProvenance {
  origin: "captured_frame";
  sourceMediaReferenceId: string;
  sourceFrame: number;
}
export interface ActiveDraft {
  blocks: (
    | SectionBlock
    | NarrationBlockV2
    | DirectionBlock
    | VisualOnlyBlockV2
    | NoteDraftBlock
  )[];
  supportingItems: SupportingItemV2[];
}
export interface SectionBlock {
  type: "section";
  id: string;
  orderKey: string;
  title: string;
  version: number;
}
export interface ResolveCutV2 {
  narrationFrames?: number;
  narrationSourceStartFrame?: number;
  /**
   * The recording narrationFrames and narrationSourceStartFrame were measured on. They apply to no other recording.
   */
  narrationAudioHash?: string;
  clips: ResolveClipV2[];
  fulfilsRequest?: boolean;
}
export interface ResolveClipV2 {
  trackKind: "audio" | "video";
  trackIndex: number;
  offset: number;
  durationFrames: number;
  sourceStartFrame?: number;
  sourceEndFrame?: number;
  name?: string;
  mediaId: string;
  dormant?: boolean;
  framing?:
    | string
    | {
        [k: string]: number | boolean;
      };
}
/**
 * Stable text-token identity plus UTF-16 offsets into NarrationBlockV2.text. Omitted spoken means spoken; false marks a nonspoken token in a recognized paired direction or a whole-row plain direction.
 */
export interface NarrationToken {
  id: string;
  value: string;
  spoken?: boolean;
  startOffset: number;
  endOffset: number;
  researchQuoteProvenance?: ResearchQuoteProvenanceV2;
}
export interface ResearchQuoteProvenanceV2 {
  researchProjectId: string;
  researchQuoteId: string;
  researchSourceId: string;
  useId: string;
}
/**
 * Typed, exact-range pronunciation or performance metadata. It is never spoken narration or provider syntax.
 */
export interface NarrationAnnotation {
  id: string;
  kind: "pronunciation_alias" | "pronunciation_phoneme" | "performance_note";
  range: TextAnchorRange;
  value: string;
  includeInPrompter: boolean;
  version: number;
}
/**
 * Exact authored text range. Token existence, order and quoted-text agreement remain semantic validation.
 */
export interface TextAnchorRange {
  blockId: string;
  startTokenId: string;
  endTokenId: string;
  startAffinity: "before" | "after";
  endAffinity: "before" | "after";
  quotedText: string;
  anchorVersion: number;
}
/**
 * Stable recording-take identity over an exact narration token range.
 */
export interface PerformanceBeat {
  id: string;
  range: TextAnchorRange;
  version: number;
}
export interface PrimaryVisualSequence {
  id: string;
  slots: (ContentSlot | ReturnSlot)[];
  version: number;
}
export interface ContentSlot {
  id: string;
  kind: "content";
  relation:
    | {
        kind: "base";
      }
    | {
        kind: "sequential";
      }
    | {
        kind: "cutaway";
        parentSlotId: string;
      };
  boundaryBefore:
    | {
        kind: "row_start";
      }
    | {
        kind: "spoken_word";
        anchor: WordInpointAnchor;
      }
    | {
        kind: "previous_media_end";
        controllingSlotId: string;
      }
    | {
        kind: "audible_word_end";
        anchor: WordAudibleEndAnchor;
      };
  payload:
    | {
        kind: "on_camera";
        presenterChoiceId: string | null;
        /**
         * Wide or Tight presenter framing for this On Camera passage. Omission means wide. On Camera fills the narration no visual covers; only this choice is authored.
         */
        framing?: "wide" | "tight";
        /**
         * Who chose an explicit framing. Omission with framing means set by hand, including every value saved before this field; vera marks a piece nobody set by hand, which VERA may change.
         */
        framingBy?: "vera";
      }
    | NarratedVisualPayloadV2
    | {
        kind: "undefined";
        payloadId: string;
        description: string;
      };
  playoutPolicy: "match_structural_interval" | "complete_logged_clip";
  version: number;
}
export interface WordInpointAnchor {
  blockId: string;
  tokenId: string;
  affinity: "before";
  quotedWord: string;
  anchorVersion: number;
}
export interface WordAudibleEndAnchor {
  blockId: string;
  tokenId: string;
  affinity: "after";
  quotedWord: string;
  anchorVersion: number;
}
/**
 * Optional placement-owned authored presentation. Absence is off; disabling retains all state. Existing selectedSourceRange remains the only trim authority.
 */
export interface YouTubePresentationV2 {
  enabled: boolean;
  capture: YouTubePresentationCapturePinV2;
  template: YouTubePresentationTemplatePinV2;
  player?: YouTubePresentationPlayerV2;
  topComment?: YouTubePresentationCommentRectV2;
  /**
   * @minItems 0
   * @maxItems 500
   */
  frames: YouTubePresentationFrameV2[];
  narration?: YouTubeNarrationCuesV2;
  /**
   * @minItems 0
   * @maxItems 500
   */
  groups: YouTubePresentationHighlightV2[];
}
export interface YouTubePresentationCapturePinV2 {
  captureId: string;
  revisionId: string;
  rasterDigest: string;
}
export interface YouTubePresentationTemplatePinV2 {
  projectRevisionId: string;
  packageDigest: string;
}
/**
 * Where the clip plays on the page. Absent uses the template rectangle. A measurement never replaces a writer's correction for the same revision.
 */
export interface YouTubePresentationPlayerV2 {
  measured?: YouTubePresentationPlayerRectV2;
  correction?: YouTubePresentationPlayerRectV2;
}
/**
 * Page units (1280 by 2880), checked against one immutable capture revision.
 */
export interface YouTubePresentationPlayerRectV2 {
  revisionId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
/**
 * The first comment in page units (1280 by 2880), measured on one immutable capture revision. textRight is the right edge of its widest line; older captures do not have it.
 */
export interface YouTubePresentationCommentRectV2 {
  revisionId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  textRight?: number;
}
export interface YouTubePresentationFrameV2 {
  id: string;
  first: YouTubePresentationWordV2;
  last: YouTubePresentationWordV2;
  crop: YouTubePresentationCropV2;
  outgoing: "ease" | "linear" | "cut";
  /**
   * The framing this crop was last set from. The crop itself is authoritative and may since have been adjusted.
   */
  preset?: "whole_player" | "video" | "details" | "top_comment";
}
export interface YouTubePresentationWordV2 {
  ref: YouTubePresentationWordRefV2;
  text: string;
  /**
   * Original zero-based order in the full verified logged cut; integrity witness only, never a playback clock or a fallback word selector.
   */
  ordinal: number;
}
export interface YouTubePresentationWordRefV2 {
  transcriptVersionId: string;
  trackId: string;
  trackVersion: number;
  tokenId: string;
}
/**
 * Top-left and width in page units; height is width * 9 / 16. A framing may reach past the 1280 by 2880 page, where it is white, but always shows some of it.
 */
export interface YouTubePresentationCropV2 {
  x: number;
  y: number;
  width: number;
}
/**
 * Narration-clock authored intent. Nonempty narration cues are exclusive with nonempty source-clock frames and groups. Retained anchors can become stale without losing the saved intent.
 */
export interface YouTubeNarrationCuesV2 {
  /**
   * @minItems 0
   * @maxItems 500
   */
  frames: YouTubeNarrationFrameV2[];
  /**
   * @minItems 0
   * @maxItems 500
   */
  groups: YouTubeNarrationHighlightV2[];
}
export interface YouTubeNarrationFrameV2 {
  id: string;
  first: WordInpointAnchor;
  last: WordInpointAnchor;
  crop: YouTubePresentationCropV2;
  outgoing: "ease" | "linear" | "cut";
  /**
   * The framing this crop was last set from. The crop itself is authoritative and may since have been adjusted.
   */
  preset?: "whole_player" | "video" | "details" | "top_comment";
}
/**
 * Absent off word means the highlight remains on through the end.
 */
export interface YouTubeNarrationHighlightV2 {
  id: string;
  on: WordInpointAnchor;
  off?: WordInpointAnchor;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  /**
   * @minItems 1
   * @maxItems 100
   */
  boxes: [YouTubePresentationBoxV2, ...YouTubePresentationBoxV2[]];
}
export interface YouTubePresentationBoxV2 {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
/**
 * Absent off word means the highlight remains on through the end.
 */
export interface YouTubePresentationHighlightV2 {
  id: string;
  on: YouTubePresentationWordV2;
  off?: YouTubePresentationWordV2;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  /**
   * @minItems 1
   * @maxItems 100
   */
  boxes: [YouTubePresentationBoxV2, ...YouTubePresentationBoxV2[]];
}
export interface MediaReferenceSource {
  kind: "media_reference";
  mediaReferenceId: string;
}
export interface CaptureRevisionSource {
  kind: "capture_revision";
  captureId: string;
  revisionId: string;
  identity?: LocalPageCaptureIdentityV2;
}
export interface LocalPageCaptureIdentityV2 {
  schema: "vera.local-page-capture.v1";
  projectId: string;
  captureId: string;
  revisionId: string;
  artifactId: string;
  rasterDigest: string;
  byteLength: number;
  provenanceId: string;
  provenanceDigest: string;
  profileId: string;
  profileVersion: 1 | 2;
  profileDigest: string;
  settingsDigest: string;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  deviceScaleFactor: number;
  region: PageRasterRectV2;
  committedAt: string;
  /**
   * @maxItems 64
   */
  warningCodes: string[];
  status: "ready" | "review_required";
  useDecisionId?: string;
  /**
   * Exact previously authorized draft reference version under which the capture selection was protected.
   */
  selectionReferenceDigest?: string;
}
export interface PageRasterRectV2 {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface ResearchPageRevisionSourceV2 {
  kind: "research_page_revision";
  researchProjectId: string;
  sourceId: string;
  pageId: string;
  revision: number;
  revisionHash: string;
  captureId: string;
  rasterDigest: string;
  width: number;
  height: number;
}
/**
 * One exact long page saved in Research. savedPageDigest covers its sizes, strips and words. The raster is a small registered overview for provenance; a Build draws from the strips.
 */
export interface ResearchSavedPageSourceV2 {
  kind: "research_saved_page";
  researchProjectId: string;
  sourceId: string;
  savedPageId: string;
  savedPageDigest: string;
  /**
   * The joined strips, in whole picture pixels. Camera and framing coordinates are on this grid.
   */
  pictureWidth: number;
  pictureHeight: number;
  rasterDigest: string;
  width: number;
  height: number;
}
export interface GraphicRevisionSource {
  kind: "graphic_revision";
  graphicId: string;
  revisionId: string;
}
export interface UnresolvedVisualSource {
  kind: "unresolved_visual";
  description: string;
  /**
   * The type the writer chose for this visual before picking its media (Change type to Footage, Still Image, Web Capture or Graphic with nothing selected yet). Omitted for an ordinary Need to Find.
   */
  wantedPictureKind?: "clip" | "image" | "capture" | "graphic";
}
export interface IntentionalPlaceholderSource {
  kind: "intentional_placeholder";
  text: string;
}
export interface UrlSource {
  kind: "url";
  url: string;
}
export interface PagePlacementPinV2 {
  schema: "vera.page-placement-pin.v1";
  placementId: string;
  pageId: string;
  revision: number;
  revisionHash: string;
  captureId: string;
  cuedGroupIds: string[];
  placementVersion: number;
}
export interface PageSpotlightCueV2 {
  id: string;
  anchor: WordInpointAnchor;
  /**
   * @minItems 1
   */
  changes: [
    {
      groupId: string;
      direction: "on" | "off";
    },
    ...{
      groupId: string;
      direction: "on" | "off";
    }[],
  ];
}
export interface PageFramingV2 {
  startPercent: number;
  endPercent: number;
  target:
    | {
        kind: "auto";
      }
    | {
        kind: "group";
        groupId: string;
      }
    | {
        kind: "box";
        rect: PageRasterRectV2;
      };
}
/**
 * Occurrence-local article camera and highlights on the exact saved capture. Word anchors are narration identities, not estimated preview timestamps.
 */
export interface ArticlePresentationV2 {
  captureId: string;
  captureVersion: string;
  rasterDigest: string;
  /**
   * @maxItems 500
   */
  frames: ArticlePresentationFrameV2[];
  /**
   * @maxItems 500
   */
  groups: ArticlePresentationHighlightV2[];
}
export interface ArticlePresentationFrameV2 {
  id: string;
  first: WordInpointAnchor;
  last: WordInpointAnchor;
  crop: ArticlePresentationCropV2;
  outgoing: "ease" | "linear" | "cut";
  preset?: "wide" | "top_center";
  automatic?: boolean;
  /**
   * @minItems 1
   * @maxItems 500
   */
  matchedGroupIds?: [string, ...string[]];
}
export interface ArticlePresentationCropV2 {
  x: number;
  y: number;
  width: number;
}
export interface ArticlePresentationHighlightV2 {
  id: string;
  on: WordInpointAnchor;
  off?: WordInpointAnchor;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  /**
   * @minItems 1
   * @maxItems 100
   */
  boxes: [ArticlePresentationBoxV2, ...ArticlePresentationBoxV2[]];
}
export interface ArticlePresentationBoxV2 {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
/**
 * Source-normalized focus and scale relative to the selected framing policy; runtime qualification, not this schema, decides the safe Resolve envelope.
 */
export interface ImageMotionFrameV1 {
  focusX: number;
  focusY: number;
  scale: number;
}
export interface ResearchClipSnapshotV2 {
  researchProjectId: string;
  clipId: string;
  clipVersion: number;
  catalogVideoId: string;
  createdBy?: string;
  video: {
    youtubeVideoId: string;
    canonicalUrl: string;
    title: string;
    channel?: string;
    sourceLanguage?: string;
  };
  loggedSelection: {
    trackId: string;
    transcriptVersion: number;
    firstSegmentId: string;
    lastSegmentId: string;
    firstTokenId?: string;
    lastTokenId?: string;
    transcriptStartMs: number;
    transcriptEndMs: number;
    exportStartMs: number;
    exportEndMs: number;
    text: string;
    timingPrecision: "word" | "cue" | "estimated";
  };
  englishText: string;
  originalText?: string;
  createdAt?: string;
  updatedAt?: string;
}
/**
 * A Research clip placed without transcript evidence. It names no track, segment or word timing, and its own words are never timed.
 */
export interface ResearchPlainClipSnapshotV2 {
  /**
   * library_item is stored only in the Library; player_range was marked by hand on the player. Each has its own exact-version read in Research.
   */
  form: "library_item" | "player_range";
  /**
   * This record carries none, even if Research has a transcript of the source.
   */
  transcriptEvidence: "none";
  researchProjectId: string;
  clipId: string;
  clipVersion: number;
  sourceId: string;
  source: {
    /**
     * Absent when nobody has named the source.
     */
    title?: string;
    url?: string;
    youtubeVideoId?: string;
    /**
     * The original's media identity when it is a file on someone's Mac. Never a path.
     */
    localFile?: {
      sha256: string;
      byteSize: number;
    };
  };
  startMs: number;
  endMs: number;
  title?: string;
  text?: string;
  originalText?: string;
  speaker?: string;
}
/**
 * Immutable Research kept-still identity and original asset pin for this image occurrence. Display and thumbnail assets are acquired later and are never persisted here.
 */
export interface ResearchStillSnapshotV2 {
  researchProjectId: string;
  itemId: string;
  itemVersion: number;
  sourceId: string;
  title: string;
  credit?: string;
  licence?: string;
  usageNote?: string;
  provenance: ResearchStillProvenanceV2;
  original: ResearchStillAssetV2;
}
export interface ResearchStillProvenanceV2 {
  kind: "url" | "file" | "page_picture" | "still_crop";
  sourceUrl?: string;
  resolvedUrl?: string;
  pageUrl?: string;
  altText?: string;
  parentItemId?: string;
  crop?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  inputSha256: string;
}
export interface ResearchStillAssetV2 {
  versionId: string;
  sha256: string;
  byteCount: number;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
}
/**
 * Immutable original image pin selected for a Research quote background.
 */
export interface ResearchQuotePictureV2 {
  researchProjectId: string;
  ownerKind: "web_capture" | "source" | "quote";
  ownerId: string;
  revisionId: string;
  original: ResearchStillAssetV2;
}
export interface ResearchFrameBindingV2 {
  clipId: string;
  clipVersion: number;
  mediaReferenceId: string;
  loggedStartFrame: number;
  loggedEndFrame: number;
}
export interface ReturnSlot {
  id: string;
  kind: "return";
  parentSlotId: string;
  inpoint: WordInpointAnchor | WordAudibleEndAnchor | null;
  version: number;
}
export interface QuoteBoxV2 {
  passage?: ResearchQuotePassageV2;
  highlightPassage?: true;
  researchQuoteId: string;
  researchProjectId?: string;
  researchSourceId?: string;
  researchQuoteUseId?: string;
  researchQuoteVersion?: number;
  /**
   * The exact Research quote was confirmed removed when this occurrence was restored.
   */
  sourceRemoved?: true;
  displayText: string;
  speakerName: string;
  speakerTitle: string;
  citationText: string;
  /**
   * The per-use citationText and italicSpan were edited locally and survive a refresh from Research.
   */
  citationOverridden?: true;
  italicSpan: null | {
    start: number;
    end: number;
  };
  /**
   * Immutable authorized project template revision paired with the raw setting SHA.
   */
  templateProjectRevisionId?: string;
  templateRevision: string;
  backgroundPayloadId: string;
}
export interface ResearchQuotePassageV2 {
  picture: ResearchQuotePictureV21;
  /**
   * @minItems 1
   * @maxItems 200
   */
  rectangles: [
    {
      x: number;
      y: number;
      width: number;
      height: number;
    },
    ...{
      x: number;
      y: number;
      width: number;
      height: number;
    }[],
  ];
}
export interface ResearchQuotePictureV21 {
  researchProjectId: string;
  ownerKind: "web_capture" | "source" | "quote";
  ownerId: string;
  revisionId: string;
  original: ResearchStillAssetV2;
}
/**
 * An editable occurrence of the pinned EV24 Lower Third.
 */
export interface LowerThirdV2 {
  templateRevision: string;
  values: LowerThirdValuesV2;
}
export interface LowerThirdValuesV2 {
  country:
    | "albania"
    | "andorra"
    | "armenia"
    | "australia"
    | "austria"
    | "azerbaijan"
    | "belarus"
    | "belgium"
    | "bosnia-and-herzegovina"
    | "bulgaria"
    | "canada"
    | "croatia"
    | "cyprus"
    | "czechia"
    | "denmark"
    | "estonia"
    | "finland"
    | "france"
    | "georgia"
    | "germany"
    | "greece"
    | "hungary"
    | "iceland"
    | "ireland"
    | "israel"
    | "italy"
    | "latvia"
    | "lithuania"
    | "luxembourg"
    | "malta"
    | "moldova"
    | "monaco"
    | "montenegro"
    | "morocco"
    | "netherlands"
    | "north-macedonia"
    | "norway"
    | "poland"
    | "portugal"
    | "romania"
    | "russia"
    | "san-marino"
    | "serbia"
    | "serbia-and-montenegro"
    | "slovakia"
    | "slovenia"
    | "spain"
    | "sweden"
    | "switzerland"
    | "turkiye"
    | "ukraine"
    | "united-kingdom"
    | "yugoslavia"
    | "otis";
  year?: number;
  topLineOverride: string | null;
  bottomLineOverride: string | null;
  badgeOverrideAssetId: string | null;
}
/**
 * An editable occurrence of the pinned EV24 Table graphic. Box Width and Panel Opacity stay at template defaults and are not stored.
 */
export interface TableV2 {
  /**
   * The accepted EV24 Table .setting hash (#1040).
   */
  templateRevision: "sha256:1fc770b580cb205824a693dee592d7e044764b25e1d58a407fc8d2eb294cb274";
  values: TableValuesV2;
}
/**
 * Template column and row limits depend on the layout and are checked by semantic validation, which reports what does not fit.
 */
export interface TableValuesV2 {
  title: string;
  /**
   * The pasted rectangle: header row first, every cell plain text, blank cells kept as empty strings.
   *
   * @minItems 1
   */
  tableData: [[string, ...string[]], ...[string, ...string[]][]];
  layout: "auto" | "single" | "two_groups";
  /**
   * One-based data row numbers; the header row cannot be highlighted.
   */
  highlightRows: number[];
  tableTextSize: number;
  shrinkToFit: boolean;
  /**
   * Optional, one positive width per column.
   *
   * @minItems 1
   */
  columnWidths?: [number, ...number[]];
  highlightWord?: WordInpointAnchor1;
}
/**
 * A word token inside the overlay's own range, anchored by token id like a visual cue.
 */
export interface WordInpointAnchor1 {
  blockId: string;
  tokenId: string;
  affinity: "before";
  quotedWord: string;
  anchorVersion: number;
}
/**
 * Picture effect owned by a Quote Box or Table; absence means off.
 */
export interface GraphicBackgroundEffectV2 {
  enabled: boolean;
  blur: number;
  darken: number;
}
export interface StashOriginV2 {
  kind: "note" | "clip" | "row";
  parentRowId: string | null;
  sectionId: string | null;
  afterSiblingRowId: string | null;
  beforeSiblingRowId: string | null;
  /**
   * Original preceding siblings, nearest first. Frozen when leaving Stash; absent in legacy documents.
   */
  precedingSiblingRowIds?: string[];
  /**
   * Original following siblings, nearest first. Frozen when leaving Stash; absent in legacy documents.
   */
  followingSiblingRowIds?: string[];
  originalParentContext?: StashParentOriginContextV2;
  returnEligible: boolean;
  /**
   * Stable original Stash note identity for a copied spoken row; a missing source is not resurrected.
   */
  sourceNoteRowId?: string;
  /**
   * Exact frozen authored source/attachment content at placement, excluding checklist toggles and organization.
   */
  sourceContentStamp?: string;
  /**
   * Whether this insertion was the first unchecked-to-checked transition.
   */
  completionCaused?: boolean;
  completionManualRevision?: number;
  /**
   * Historical exclusive owner note for an independently placed clip. Not a current ownership edge.
   */
  originalAttachedNoteRowId?: string;
  /**
   * The note's Stash parent at separation; null for a root. Used to reject stale reattachment after a move.
   */
  originalAttachedNoteParentRowId?: string | null;
  /**
   * Historical preceding sibling of the owner note for an anchored ordinary return.
   */
  originalAttachedNoteAfterSiblingRowId?: string | null;
  /**
   * Historical following sibling of the owner note for an anchored ordinary return.
   */
  originalAttachedNoteBeforeSiblingRowId?: string | null;
}
/**
 * Frozen position of the original note parent, to distinguish a moved parent from an interposed unrelated peer.
 */
export interface StashParentOriginContextV2 {
  /**
   * Original parent of the note parent, or null when the note parent was a root.
   */
  parentRowId: string | null;
  sectionId: string | null;
  /**
   * Original peers before the note parent, nearest first.
   */
  precedingSiblingRowIds: string[];
  /**
   * Original peers after the note parent, nearest first.
   */
  followingSiblingRowIds: string[];
}
/**
 * Manual toggles and a first automatic check are separate persisted events. Returns never count active copies.
 */
export interface StashChecklistV2 {
  completed: boolean;
  manualRevision: number;
  automaticCopyId?: string;
}
export interface AttachedFootageV2 {
  clip: VisualOnlyBlockV2;
}
export interface WallOfTextSource {
  kind: "wall_of_text";
  text: string;
}
/**
 * Immutable Research kept-still identity and original asset pin for this image occurrence.
 */
export interface ResearchStillSnapshotV21 {
  researchProjectId: string;
  itemId: string;
  itemVersion: number;
  sourceId: string;
  title: string;
  credit?: string;
  licence?: string;
  usageNote?: string;
  provenance: ResearchStillProvenanceV2;
  original: ResearchStillAssetV2;
}
export interface UnattachedVisualV2 {
  /**
   * The content slot ID the visual had while it was attached, kept so reattachment and occurrence bindings can reuse it.
   */
  slotId: string;
  payload: NarratedVisualPayloadV2;
  version: number;
}
export interface PresenterReadingChoiceV2 {
  id: string;
  /**
   * A reading in the project's presenter recordings catalogue.
   */
  readingId: string;
  words: PresenterReadingWordsV2;
  chosenBy: "editor" | "suggestion";
  /**
   * The editor listened to uncertain timing and accepted it.
   */
  timingAccepted?: true;
}
/**
 * A run of script words and the words of the reading they use. One value, so a live merge never mixes two people's edges. A word ID missing from the script means the words changed since; it is never invalid.
 */
export interface PresenterReadingWordsV2 {
  startTokenId: string;
  endTokenId: string;
  /**
   * First position used in the reading's words.
   */
  from: number;
  /**
   * Last position used, included.
   */
  to: number;
  /**
   * One mark for each position from from to to.
   */
  wordMarks: string;
}
export interface PresenterPickupV2 {
  id: string;
  words: {
    startTokenId: string;
    endTokenId: string;
    /**
     * Four characters for each word, derived from its word ID, in order. They tell which position a surviving word had after other words were added or removed. ---- is a position with no word in the script.
     */
    wordMarks: string;
  };
  note: string;
}
export interface PresenterCutV2 {
  id: string;
  /**
   * The word the cut leads into and the reading on each side; null is no reading. When the script no longer has this cut, the record waits and does not apply.
   */
  at: {
    tokenId: string;
    fromReadingId: string | null;
    toReadingId: string | null;
  };
  flag?: {
    note: string;
    /**
     * Flagging this cut also cleared an uncertain timing warning, which returns with the flag's removal.
     */
    clearedTiming: boolean;
  };
  /**
   * The editor chose to keep this jump cut.
   */
  keptJumpCut?: true;
  /**
   * The visual added to cover this jump cut.
   */
  coverPayloadId?: string;
}
export interface PresenterShortlistedTakeV2 {
  /**
   * The take's ID in the presenter recordings catalogue.
   */
  id: string;
}
export interface PresenterRemovedSentenceV2 {
  id: string;
  /**
   * The sentence as it stood. Null when it had already lost words before the last of it was deleted, such as by backspacing; the readings then say what it was.
   */
  text: string | null;
  /**
   * Four characters for each word, derived from its word ID, in order. They tell which position a surviving word had after other words were added or removed. ---- is a position with no word in the script.
   */
  wordMarks: string;
  /**
   * The nearest surviving words of this row on each side when the sentence was deleted.
   */
  place: {
    afterTokenId: string | null;
    beforeTokenId: string | null;
  };
  readings: PresenterReadingChoiceV2[];
  recordedEvidence?: PresenterRemovedRecordingV2;
  /**
   * @minItems 1
   */
  pickups?: [PresenterPickupV2, ...PresenterPickupV2[]];
  /**
   * @minItems 1
   */
  cuts?: [PresenterCutV2, ...PresenterCutV2[]];
}
/**
 * Immutable catalogue provenance of a recorded sentence that was removed, not a take choice.
 */
export interface PresenterRemovedRecordingV2 {
  /**
   * @minItems 1
   */
  tokenIds: [string, ...string[]];
  /**
   * @minItems 1
   */
  readings: [PresenterRemovedReadingV2, ...PresenterRemovedReadingV2[]];
}
export interface PresenterRemovedReadingV2 {
  readingId: string;
  from: number;
  to: number;
}
export interface DirectionBlock {
  type: "direction";
  id: string;
  orderKey: string;
  text: string;
  buildBehavior: "none" | "timeline_marker";
  stashOrigin?: StashOriginV2;
  version: number;
}
export interface NoteDraftBlock {
  type: "note_draft";
  id: string;
  orderKey: string;
  text: string;
  state: "excluded";
  stashOrigin?: StashOriginV2;
  version: number;
}
export interface UnplacedPlacement {
  kind: "unplaced";
  reason: string;
  priorAnchor?:
    | WordInpointAnchor
    | TextAnchorRange
    | (
        | {
            kind: "word";
            anchor: WordInpointAnchor;
          }
        | {
            kind: "between_blocks";
            beforeBlockId: string;
            afterBlockId: string;
          }
        | {
            kind: "event_edge";
            eventId: string;
            edge: "start" | "end";
          }
        | {
            kind: "audible_word_end";
            anchor: WordAudibleEndAnchor;
          }
      );
  sourceOrderKey?: string;
  /**
   * @maxItems 2
   */
  neighboringBlockIds?: [] | [string] | [string, string];
}
export interface RangePlacement {
  kind: "range";
  range: TextAnchorRange;
}
export interface PointPlacement {
  kind: "point";
  anchor:
    | {
        kind: "word";
        anchor: WordInpointAnchor;
      }
    | {
        kind: "between_blocks";
        beforeBlockId: string;
        afterBlockId: string;
      }
    | {
        kind: "event_edge";
        eventId: string;
        edge: "start" | "end";
      }
    | {
        kind: "audible_word_end";
        anchor: WordAudibleEndAnchor;
      };
}
export interface RowStashBundleV2 {
  id: string;
  /**
   * @minItems 1
   */
  rows: [
    NarrationBlockV2 | DirectionBlock | VisualOnlyBlockV2 | NoteDraftBlock,
    ...(NarrationBlockV2 | DirectionBlock | VisualOnlyBlockV2 | NoteDraftBlock)[],
  ];
  supportingItems: SupportingItemV2[];
  originalGap?: RowGapV2;
  originalVisualCue?: OriginalVisualCueV2;
  /**
   * Historical next section heading immediately after the original last parked row.
   */
  originalFollowingSection?: {
    rowId: string;
    sectionId: string;
  };
}
export interface RowGapV2 {
  sectionId: string | null;
  afterRowId: string | null;
  beforeRowId: string | null;
}
/**
 * Historical spoken-word coverage of a single stashed visual; references may become stale.
 */
export interface OriginalVisualCueV2 {
  rowId: string;
  sectionId: string | null;
  startTokenId: string;
  endTokenId: string;
  /**
   * @minItems 1
   */
  tokenIds: [string, ...string[]];
  /**
   * Exact historical On Camera intervals inside this visual; Stash may coalesce those passages into ordinary camera coverage.
   *
   * @minItems 1
   */
  cameraCutaways?: [
    {
      startTokenId: string;
      endTokenId: string;
    },
    ...{
      startTokenId: string;
      endTokenId: string;
    }[],
  ];
}
export interface StashSectionV2 {
  id: string;
  title: string;
  rowIds: string[];
}
export interface StashOutlineEntryV2 {
  rowId: string;
  kind: "note" | "clip" | "row";
  parentRowId: string | null;
  sectionId: string | null;
}
export interface StashRowGroupV2 {
  id: string;
  /**
   * @minItems 2
   */
  rowIds: [string, string, ...string[]];
  /**
   * Optional creator identity for the group only; does not change member authorship.
   */
  createdBy?: string;
  createdAt?: string;
}
export interface StashResearchQuoteV2 {
  id: string;
  sectionId: null | string;
  noteRowId: null | string;
  kind: "quote";
  quote: StashResearchQuoteSnapshotV2;
  backgroundEffect?: GraphicBackgroundEffectV2;
  originalQuoteCue?: OriginalVisualCueV21;
  background: null | {
    kind: "still_image";
    picture: ResearchQuotePictureV21;
    displayName?: string;
  };
}
export interface StashResearchQuoteSnapshotV2 {
  passage?: ResearchQuotePassageV2;
  researchQuoteId: string;
  researchProjectId: string;
  researchSourceId: string;
  researchQuoteVersion: number;
  /**
   * The exact Research quote was confirmed removed when this occurrence was restored.
   */
  sourceRemoved?: true;
  displayText: string;
  speakerName: string;
  speakerTitle: string;
  citationText: string;
  /**
   * The per-use citationText and italicSpan were edited locally and survive a refresh from Research.
   */
  citationOverridden?: true;
  italicSpan: null | {
    start: number;
    end: number;
  };
  /**
   * Immutable authorized project template revision paired with the raw setting SHA.
   */
  templateProjectRevisionId?: string;
  templateRevision: string;
  spokenText: string;
}
/**
 * Historical spoken-word coverage of a single stashed visual; references may become stale.
 */
export interface OriginalVisualCueV21 {
  rowId: string;
  sectionId: string | null;
  startTokenId: string;
  endTokenId: string;
  /**
   * @minItems 1
   */
  tokenIds: [string, ...string[]];
  /**
   * Exact historical On Camera intervals inside this visual; Stash may coalesce those passages into ordinary camera coverage.
   *
   * @minItems 1
   */
  cameraCutaways?: [
    {
      startTokenId: string;
      endTokenId: string;
    },
    ...{
      startTokenId: string;
      endTokenId: string;
    }[],
  ];
}
export interface StashResearchStillV2 {
  id: string;
  sectionId: null | string;
  noteRowId: null | string;
  kind: "still";
  still: ResearchStillSnapshotV22;
}
export interface ResearchStillSnapshotV22 {
  researchProjectId: string;
  itemId: string;
  itemVersion: number;
  sourceId: string;
  title: string;
  credit?: string;
  licence?: string;
  usageNote?: string;
  provenance: ResearchStillProvenanceV2;
  original: ResearchStillAssetV2;
}
export interface StashResearchAudioV2 {
  id: string;
  sectionId: null | string;
  noteRowId: null | string;
  kind: "audio";
  role: "music" | "ambience" | "effects" | "dialogue";
  source: RowAudioSourceV2;
}
export interface RowAudioSourceV2 {
  researchSelection?: ResearchMusicSelectionV2;
  researchClipAudio?: ResearchClipAudioV2;
  mediaReferenceId: string;
  artifactId: string;
  artifactVersion: number;
  contentHash: string;
}
/**
 * Exact saved Research item and kept original used to prepare a zero-based selection WAV.
 */
export interface ResearchMusicSelectionV2 {
  researchProjectId: string;
  sourceId: string;
  sourceVersion: number;
  itemId: string;
  itemVersion: number;
  title: string;
  startMs: number;
  endMs: number;
  playbackHash: string;
}
/**
 * Verified logged cut and decoded audio source window used for the project WAV.
 */
export interface ResearchClipAudioV2 {
  snapshot: ResearchClipSnapshotV2;
  cutHash: string;
  probeHash: string;
  streamIndex: number;
  sourceAudioHash: string;
  firstSample: number;
  endSample: number;
}
export interface RowTransitionIntentV2 {
  id: string;
  /**
   * Omit only for an opening fade from black into the first active timeline row.
   */
  fromRowId?: string;
  toRowId: string;
  effect: string;
  /**
   * For an active named picture transition, exactly one durationFrames (positive even whole frames) or durationSeconds ({numerator,denominator} positive rational mapping exactly to even frames at the frozen timeline rate), with optional alignment left/center/right (default center). Saved needs_review settings remain opaque. The compiler validates active settings; the editor preserves inactive values.
   */
  settings: {
    [k: string]: unknown;
  };
  state: "active" | "needs_review";
}
export interface IntroV2 {
  id: string;
  kind: "intro";
  rowId: string;
  version: IntroOutroVersionPinV2;
  picture?: PresenterStillReference1;
  placement: IntroPicturePlacementV2;
}
/**
 * The named version of the show's intro and outro this script uses.
 */
export interface IntroOutroVersionPinV2 {
  id: string;
  name: string;
}
/**
 * The picture in the bubble. Absent until one is chosen.
 */
export interface PresenterStillReference1 {
  mediaReferenceId: string;
  artifactId: string;
  artifactVersion: number;
  contentHash: string;
  /**
   * Canonical slash-separated project-relative locator; absolute paths and dot segments are not accepted.
   */
  projectRelativeLocator: string;
  width: number;
  height: number;
  provenance: LocalImportProvenance | CapturedFrameProvenance;
}
/**
 * The installed title's Image Size, Image Position, Image Rotation and Photo Boost. x and y are percent of the frame from the title's own centre; 0 leaves it there.
 */
export interface IntroPicturePlacementV2 {
  size: number;
  x: number;
  y: number;
  rotation: number;
  photoBoost: number;
}
export interface OutroV2 {
  id: string;
  kind: "outro";
  rowId: string;
  version: IntroOutroVersionPinV2;
  musicStart: OutroMusicStartV2;
}
/**
 * The word the music fades in on, as the writer chose it. If that word is deleted, the other fields find the word that followed it.
 */
export interface OutroMusicStartV2 {
  blockId: string;
  tokenId: string;
  quotedWord: string;
  wordsBefore: number;
  /**
   * The next 20 spoken words, nearest first.
   */
  followingTokenIds: string[];
  nextBlockId: string | null;
}
export interface RowAudioSpanIntentV2 {
  id: string;
  startRowId: string;
  endRowId: string;
  source: RowAudioSourceV2;
  role?: "music" | "ambience" | "effects" | "dialogue";
  /**
   * Per-cue Full gain, optional Low choice and independent fade durations. Legacy probe settings can still be saved; the compiler checks which settings it can deliver.
   */
  settings: {
    gainDb?: number;
    /**
     * Save low to apply the Low attenuation relative to gainDb or the role nominal. Omit for Full.
     */
    level?: "low";
    /**
     * Explicit fade-in in milliseconds, including zero. Omit for the legacy short fade.
     */
    fadeInMs?: number;
    /**
     * Explicit fade-out in milliseconds, including zero. Omit for the legacy short fade.
     */
    fadeOutMs?: number;
    [k: string]: unknown;
  };
  timing?: MusicCueTimingV2;
  review?: RowAudioReviewV2;
}
/**
 * Fix three points at normal playback speed. Legacy Dialogue can retain all four. Source points are frame boundaries on the build's timeline rate.
 */
export interface MusicCueTimingV2 {
  sourceInFrame?: number;
  sourceOutFrame?: number;
  timelineIn?:
    | {
        kind: "frame";
        frame: number;
      }
    | {
        kind: "row_edge";
        blockId: string;
        edge: "start" | "end";
      }
    | {
        kind: "word";
        anchor: WordInpointAnchor | WordAudibleEndAnchor;
      };
  timelineOut?:
    | {
        kind: "frame";
        frame: number;
      }
    | {
        kind: "row_edge";
        blockId: string;
        edge: "start" | "end";
      }
    | {
        kind: "word";
        anchor: WordInpointAnchor | WordAudibleEndAnchor;
      };
}
export interface RowAudioReviewV2 {
  previousEndRowId: string;
  previousSettings: {
    [k: string]: unknown;
  };
  alert: "Music now ends with this row. Review" | "Music shortened by this move";
}
export interface OpaqueRowReferenceV2 {
  id: string;
  rowId: string;
  kind: "comment" | "reference";
  anchor: {
    [k: string]: unknown;
  };
}
/**
 * Narrow project-level authoring defaults with immutable presenter-still identity.
 */
export interface AuthoringProjectSettingsV1 {
  schemaVersion: "authoring-project-settings/v1";
  id: string;
  projectId: string;
  version: number;
  settingsHash: string;
  presenterStill?: PresenterStillReference2;
  visualOnlyStillDurationMs?: number;
  /**
   * Configured automatic image motion for new builds; older settings without this field retain legacy still behavior.
   */
  imageMotionDefault?:
    | {
        mode: "none";
      }
    | {
        mode: "native_dynamic_zoom";
        start: ImageMotionFrameV11;
        end: ImageMotionFrameV11;
        easing: "linear" | "ease_in" | "ease_out" | "ease_in_out";
      };
  /**
   * Exact validated project template revision for new quote uses; absent means legacy EV24.
   */
  quoteTemplateProjectRevisionId?: string;
  /**
   * Opt in to detecting and removing stable baked-in bars from eligible video clips during new builds; absent means off.
   */
  hideEncodedBars?: boolean;
}
export interface PresenterStillReference2 {
  mediaReferenceId: string;
  artifactId: string;
  artifactVersion: number;
  contentHash: string;
  /**
   * Canonical slash-separated project-relative locator; absolute paths and dot segments are not accepted.
   */
  projectRelativeLocator: string;
  width: number;
  height: number;
  provenance: LocalImportProvenance1 | CapturedFrameProvenance1;
}
export interface LocalImportProvenance1 {
  origin: "local_import";
  originalFilename: string;
}
export interface CapturedFrameProvenance1 {
  origin: "captured_frame";
  sourceMediaReferenceId: string;
  sourceFrame: number;
}
/**
 * Source-normalized focus and scale relative to authored framing; safe native delivery limits are qualified separately.
 */
export interface ImageMotionFrameV11 {
  focusX: number;
  focusY: number;
  scale: number;
}
/**
 * Frozen v2 compiler inputs with occurrence-specific source maps, token timing, and verified preparation attestations.
 */
export interface CompilerDependenciesV2 {
  schemaVersion: "compiler-dependencies/v2";
  build: BuildIdentityV2;
  document: DocumentBindingV2;
  compiler: CompilerIdentityV2;
  authoringDefaults: AuthoringDefaultsV2;
  timeline: TimelineSettingsV2;
  /**
   * @minItems 1
   */
  tracks: [TrackV2, ...TrackV2[]];
  roles: TrackRolesV2;
  narrationTimingMaps: NarrationTokenTimingMapV2[];
  /**
   * Build computer's frozen inventory evidence for previously seen transition effects now missing.
   */
  missingResolveTransitions?: ("Cross Dissolve" | "Edge Wipe" | "Swish")[];
  /**
   * Frozen attenuation relative to a cue's Full gain. Omitted uses the S17 default of -15 dB.
   */
  rowAudioLowAttenuationDb?: number;
  rowAudioTreatment?: RowAudioTreatmentV2;
  /**
   * Opt in to the offline music and ambience level curve under narration and speech. Prep Media does not set this input.
   */
  rowAudioDucking?: "speech-v1";
  /**
   * Optional frozen, explicitly resolved row music sources. Missing is an absent path before freeze, never a hash-validation fallback.
   */
  musicBindings?: (ReadyMusicBindingV2 | MissingMusicBindingV2)[];
  occurrenceResolutions: OccurrenceMediaResolutionV2[];
  preparedMedia: PreparedMediaBindingV1[];
  articleFrameDelivery?: ArticleFrameDeliveryV1;
  /**
   * Trusted frozen, exact-pin ordinary PDF deliveries; absent for legacy raster Builds.
   */
  ordinaryPdfDeliveries?: OrdinaryPdfDeliveryV1[];
  /**
   * Verified page pictures for enabled YouTube presentations. Absent when none is enabled.
   */
  youtubePages?: YouTubePageInputV1[];
  /**
   * Verified highlight geometry for pages with saved word cues. Absent when no page has any.
   */
  pageSpotlights?: PageSpotlightInputV1[];
  presenterAlignmentResolutions: PresenterAlignmentResolutionV1[];
  /**
   * The Intro and Outro whose show files Prep Media placed in this script. One it did not prepare blocks the Build.
   */
  introOutro?: {
    /**
     * @minItems 1
     * @maxItems 2
     */
    items:
      | [
          {
            kind: "intro" | "outro";
            rowId: string;
            version: IntroOutroVersionPinV2;
          },
        ]
      | [
          {
            kind: "intro" | "outro";
            rowId: string;
            version: IntroOutroVersionPinV2;
          },
          {
            kind: "intro" | "outro";
            rowId: string;
            version: IntroOutroVersionPinV2;
          },
        ];
    bubble?: IntroBubbleV2;
    outroMinimumFrames?: number;
    /**
     * The show's own music, delivered as the file is.
     */
    musicSpanIds: string[];
  };
  /**
   * Frozen project countdown sequence identity. Its manifest hash binds the ordered PNGs.
   */
  wallOfTextCountdown?: {
    assetId: string;
    contentHash: string;
    frameCount: number;
  };
  /**
   * Frozen hash of the installed EV24 Lower Third and its verified built-in badge atlas. Null records an unavailable installation.
   */
  lowerThirdTemplateRevision?: string | null;
  /**
   * Frozen hash of the installed EV24 Table .setting. Null records an unavailable installation; a different readable hash records a mismatch.
   */
  tableTemplateRevision?: string | null;
  /**
   * Optional frozen hash of the installed EV24 Quote Box .setting. Omitted for documents without quote boxes; null records a missing or mismatched installed template.
   */
  quoteBoxTemplateRevision?: string | null;
  /**
   * Verified registered quote templates frozen by the trusted build host. Missing bindings never fall back to the scalar legacy EV24 pin.
   */
  quoteBoxTemplateBindings?: QuoteBoxTemplateBindingV2[];
  /**
   * Production-note comments frozen with the build, oldest first. Absent means the build was not told about notes; an empty array means there are none.
   */
  productionNotes?: FrozenProductionNoteV2[];
  narrationBoundaryEvidence?: NarrationBoundaryEvidenceV1[];
  /**
   * Quiet intervals observed on the delivered narration PCM and bound to its frozen timing map.
   */
  narrationQuietGapEvidence?: NarrationQuietGapEvidenceV1[];
  graphicProvenanceSnapshots?: GraphicProvenanceSnapshot[];
  resolvedGraphicContents?: ResolvedGraphicContent[];
}
export interface DocumentBindingV2 {
  documentId: string;
  projectId: string;
  revision: number;
  liveHeadSequence: number;
  contentHash: string;
  textHash: string;
  settingsHash: string;
}
export interface CompilerIdentityV2 {
  version: string;
  sourceHash: string;
  profileHash: string;
  /**
   * Frozen provenance: the build report retains the exact author-entered text of every active citation row. Absent on builds frozen before this evidence existed, whose reports never carry citation text and keep verifying under their original rules.
   */
  reportCitationText?: "report-citation-text/v1";
}
export interface AuthoringDefaultsV2 {
  settingsHash: string;
  visualOnlyStillDurationMs: number;
  presenterStill: PresenterStillReference | null;
  /**
   * Frozen project image-motion configuration used by the compiler, not a live Resolve default.
   */
  imageMotionDefault?:
    | {
        mode: "none";
      }
    | {
        mode: "native_dynamic_zoom";
        start: ImageMotionFrameV1;
        end: ImageMotionFrameV1;
        easing: "linear" | "ease_in" | "ease_out" | "ease_in_out";
      };
  /**
   * Frozen opt-in to detect stable baked-in bars on eligible video clips; absent means off.
   */
  hideEncodedBars?: boolean;
  imageBackground?:
    | {
        mode: "black";
      }
    | {
        mode: "blurred_copy";
      }
    | {
        mode: "solid";
        color: string;
      };
  presenterFraming?: PresenterFramingV2;
  sourceAudioLevelPolicy: {
    version: string;
    quietGainDb: -18;
    fullGainDb: 0 | -0.1;
  };
}
export interface PresenterFramingV2 {
  stillContentHash?: string;
  wide: CompilerStillCropV2;
  tight: CompilerStillCropV2;
}
export interface CompilerStillCropV2 {
  zoomPercent: number;
  centerX: number;
  centerY: number;
}
export interface TimelineSettingsV2 {
  frameRate: RationalRate;
  width: number;
  height: number;
  audioSampleRate: number;
  startFrame: number;
  durationFrames: number;
}
export interface RationalRate {
  numerator: number;
  denominator: number;
}
export interface TrackV2 {
  id: string;
  kind: "video" | "audio" | "subtitle";
  index: number;
  name: string;
}
export interface TrackRolesV2 {
  primaryRootTrackId: string;
  childTrackIds: string[];
  overlayTrackIds: string[];
  presenterTrackId: string;
  placeholderTrackId: string;
  narrationTrackId: string;
  sourceAudioTrackIds: string[];
  /**
   * Dedicated A5 audio track, present only for a resolved music bed.
   */
  musicTrackId?: string;
  ambienceTrackId?: string;
  effectsTrackId?: string;
  dialogueTrackId?: string;
  markerTrackId: string;
}
export interface NarrationTokenTimingMapV2 {
  blockId: string;
  blockRevision: number;
  textHash: string;
  tokenizationVersion: string;
  narrationAssetId: string;
  audioHash: string;
  timingHash: string;
  alignmentVersion: string;
  precision: "audible_word_marks" | "next_word_derived" | "sentence_only" | "estimated";
  audio?: NarrationAudioBindingV2;
  /**
   * @minItems 1
   */
  tokens: [TokenTimingV2, ...TokenTimingV2[]];
}
export interface NarrationAudioBindingV2 {
  narrationAssetId: string;
  audioHash: string;
  cacheAssetId: string;
  /**
   * Canonical slash-separated project-relative locator; absolute paths and dot segments are not accepted.
   */
  locator: string;
  durationSamples: number;
  sampleRate: number;
  channels: number;
  timingHash: string;
}
/**
 * A reduced signed fraction of seconds. Reduction is checked by the compiler; this schema validates its safe-integer wire shape.
 */
export interface RationalTime {
  numerator: number;
  denominator: number;
}
/**
 * Frozen Producer sound defaults (#646). Omitted keeps the earlier short fades and the refusal of unacknowledged speech over narration.
 */
export interface RowAudioTreatmentV2 {
  /**
   * Fade in and out for each saved role when the cue saves no fade. A default shortens to fit a short cue.
   */
  defaultFadeMs: {
    music: number;
    ambience: number;
    effects: number;
    dialogue: number;
  };
  /**
   * Speech over narration builds with a warning. Neither sound is muted.
   */
  speechOverNarration: "warn";
}
export interface ReadyMusicBindingV2 {
  spanId: string;
  source: RowAudioSourceV2;
  displayFilename: string;
  status: "ready";
  sampleRate: 48000;
  /**
   * Mono, or the show's own stereo Intro and Outro music.
   */
  channels: 1 | 2;
  durationSamples: number;
}
export interface MissingMusicBindingV2 {
  spanId: string;
  source: RowAudioSourceV2;
  displayFilename: string;
  status: "missing";
}
/**
 * Verified kept-image pin, independently of the content hash of the normalized build image.
 */
export interface ResearchStillSnapshotV23 {
  researchProjectId: string;
  itemId: string;
  itemVersion: number;
  sourceId: string;
  title: string;
  credit?: string;
  licence?: string;
  usageNote?: string;
  provenance: ResearchStillProvenanceV2;
  original: ResearchStillAssetV2;
}
export interface LogicalSourceBoundsV2 {
  startFrame: number;
  endFrame: number;
  frameRate: RationalRate;
}
export interface SourceFrameMapV1 {
  packageFrameZeroLogicalFrame: number;
  packageVideoPtsOrigin: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  loggedTimeAtPackageFrameZero: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  decodedPackageFrameRate: RationalRate;
  decodedPackageFrameCount: number;
  packageVideoTimeBase: RationalRate;
  sourceAudioStreamMappings: SourceAudioStreamMappingV1[];
  descriptorHash: string;
  probeHash: string;
}
export interface SourceAudioStreamMappingV1 {
  streamIndex: number;
  sampleRate: number;
  packagePtsOrigin: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  loggedTimeAtPackageOrigin: RationalTime;
  audioHash: string;
  probeHash: string;
}
export interface FrameRangeV2 {
  startFrame: number;
  endFrame: number;
}
export interface GraphicContentBinding {
  graphicId: string;
  revisionId: string;
  provenanceHash: string;
}
export interface RequestedPreparationRangeV1 {
  sourceInFrame: number;
  duration: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  preHandle: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  postHandle: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
}
export interface PreparationProfileV1 {
  policyHash: string;
  profileHash: string;
  toolHash: string;
  profileVersion: string;
}
export interface PreparationTimeMappingV1 {
  sourceOrigin: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  deliveredOrigin: RationalTime & {
    numerator?: number;
    [k: string]: unknown;
  };
  sourceRate: RationalRate;
  deliveredRate: RationalRate;
  sourceFrameMap: SourceFrameMapV1;
  mappingHash: string;
}
export interface PreparedMediaVerificationV1 {
  deliveredHash: string;
  probeHash: string;
  decodedFrameCount: number;
  decodedFrameRate: RationalRate;
  videoTimeBase: RationalRate;
  sourceAudio: {
    status: "aligned" | "absent" | "not_applicable" | "failed";
    offset: RationalTime | null;
    maxDrift:
      | (RationalTime & {
          numerator?: number;
          [k: string]: unknown;
        })
      | null;
    sampleRate: number | null;
  };
}
export interface PreparationDerivationV1 {
  method: "cfr_sample/v1";
  sourceHash: string;
  outputHash: string;
  toolHash: string;
  profileHash: string;
  commandHash: string;
}
export interface PreparedSolidStillBackgroundV1 {
  mode: "solid";
  color: string;
  width: number;
  height: number;
}
export interface PreparedBlurredCopyStillBackgroundV1 {
  mode: "blurred_copy";
  width: number;
  height: number;
}
/**
 * Derived only after independent inspection of the immutable article raster sequence. The base dependency digest excludes this binding.
 */
export interface ArticleFrameDeliveryV1 {
  inventoryHash: string;
  baseDependenciesHash: string;
  documentBytesHash: string;
  width: number;
  height: number;
  /**
   * @minItems 1
   * @maxItems 18000
   */
  shots: [ArticleFrameShotV1, ...ArticleFrameShotV1[]];
}
export interface ArticleFrameShotV1 {
  payloadId: string;
  eventId: string;
  mediaReferenceId: string;
  captureId: string;
  captureVersion: string;
  rasterDigest: string;
  recordRange: FrameRangeV2;
  frameRate: RationalRate;
  frameCount: number;
}
export interface OrdinaryPdfDeliveryV1 {
  payloadId: string;
  pin: OrdinaryPdfPinV1 | OrdinarySavedPagePinV1;
  clock: {
    in: RationalTime;
    out: RationalTime;
    fps: RationalRate;
  };
  output: PixelSizeV1;
  boundaryFill: "black" | "transparent";
  segments: (
    | {
        firstFrame: number;
        endFrame: number;
        kind: "still";
        picture: OrdinaryPdfArtifactV1;
        cameraBaked: true;
        frames: OrdinaryPdfCameraFrameV1[];
        mattes: OrdinaryPdfMatteV1[];
      }
    | {
        firstFrame: number;
        endFrame: number;
        kind: "sequence";
        cameraBaked: true;
        manifestDigest: string;
        frames: OrdinaryPdfSequenceFrameV1[];
        mattes: OrdinaryPdfMatteV1[];
      }
    | {
        firstFrame: number;
        endFrame: number;
        kind: "fill";
        frames: OrdinaryPdfCameraFrameV1[];
      }
  )[];
}
export interface OrdinaryPdfPinV1 {
  projectId: string;
  /**
   * Exact independently verified saved Page identity, not merely equal raster bytes.
   */
  selectedPage:
    | LocalPageCaptureIdentityV2
    | ResearchPageRevisionSourceV2
    | ResearchSavedPageSourceV2;
  rasterArtifactId: string;
  pdfArtifactId: string;
  pdfDigest: string;
  manifestDigest: string;
  pageIndex: number;
}
/**
 * A delivery drawn from a saved page's strips instead of a PDF. The selected page names the exact version.
 */
export interface OrdinarySavedPagePinV1 {
  projectId: string;
  selectedPage: ResearchSavedPageSourceV2;
}
export interface PixelSizeV1 {
  width: number;
  height: number;
}
export interface OrdinaryPdfArtifactV1 {
  digest: string;
  width: number;
  height: number;
}
export interface OrdinaryPdfCameraFrameV1 {
  frame: number;
  geometry: OrdinaryPdfGeometryV1;
}
export interface OrdinaryPdfGeometryV1 {
  source: OrdinaryPdfRectV1;
  compositor: OrdinaryPdfRectV1;
  footprint: OrdinaryPdfRectV1;
}
export interface OrdinaryPdfRectV1 {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface OrdinaryPdfMatteV1 {
  firstFrame: number;
  endFrame: number;
  pictureDigest: string;
  receiptDigest: string;
  artifact: OrdinaryPdfArtifactV1;
}
export interface OrdinaryPdfSequenceFrameV1 {
  frame: number;
  geometry: OrdinaryPdfGeometryV1;
  picture: OrdinaryPdfArtifactV1;
}
/**
 * raster is the decoded size of the pinned page picture; clip is the clip's display size after any pixel aspect ratio.
 */
export interface YouTubePageInputV1 {
  payloadId: string;
  capture: YouTubePresentationCapturePinV2;
  raster: PixelSizeV1;
  clip: PixelSizeV1;
  framing?: YouTubePresentationCropV21;
}
/**
 * Top-left and width in page units; height is width * 9 / 16. A framing may reach past the 1280 by 2880 page, where it is white, but always shows some of it.
 */
export interface YouTubePresentationCropV21 {
  x: number;
  y: number;
  width: number;
}
export interface PageSpotlightInputV1 {
  payloadId: string;
  /**
   * The complete vera.page-revision.v1 record. Its own hash covers every field, and the script pins that hash.
   */
  revision: {
    [k: string]: unknown;
  };
  appearance: HighlightAppearanceV1;
}
/**
 * The project's highlight look when the page was prepared.
 */
export interface HighlightAppearanceV1 {
  dimPercent: number;
  featherPageUnits: number;
}
export interface PresenterAlignmentResolutionV1 {
  schemaVersion: "presenter-alignment/v1";
  slotId: string;
  takeId: string;
  masterIdentity: {
    masterId: string;
    contentHash: string;
    probeHash: string;
    frameRate: RationalRate;
  };
  sourceStartFrame: number;
  alignmentVersion: string;
  precision: "audible_word" | "next_word_derived" | "between_words";
  expectedWord: {
    tokenId: string;
    text: string;
  };
  recognizedWord: {
    text: string;
  };
}
/**
 * The installed title over the Intro's first shot, with the values its own controls take.
 */
export interface IntroBubbleV2 {
  blockId: string;
  title: string;
  /**
   * The show's own render, at its own rate.
   */
  animationHash: string;
  animationRate: RationalRate;
  animationFrames: number;
  pictureHash: string;
  size: number;
  centerX: number;
  centerY: number;
  angle: number;
  photoBoost: number;
}
export interface QuoteBoxTemplateBindingV2 {
  projectId: string;
  projectRevisionId: string;
  settingSha256: string;
  packageDigest: string;
  profileDigest: string;
  receiptDigest: string;
}
export interface FrozenProductionNoteV2 {
  threadId: string;
  /**
   * The whole comment. Comments are limited to 20,000 bytes when they are saved.
   */
  note: string;
  status: "attached" | "stale";
  anchor:
    | {
        kind: "text";
        blockId: string;
        startTokenId: string;
        endTokenId: string;
      }
    | {
        kind: "card";
        blockId: string;
        cardId: string;
      }
    | {
        kind: "block";
        blockId: string;
      }
    | {
        kind: "between_blocks";
        afterBlockId: string;
        beforeBlockId: string;
      };
}
export interface NarrationBoundaryEvidenceV1 {
  blockId: string;
  blockRevision: number;
  textHash: string;
  tokenizationVersion: "script-document/v2-frozen-tokens";
  narrationAssetId: string;
  audioHash: string;
  timingHash: string;
  alignmentVersion: string;
  audio: NarrationAudioBindingV2;
  tokens: BoundaryTokenEvidenceV1[];
  schemaVersion: "narration-boundary-evidence/v1";
  verification: ReviewedBoundaryVerificationV1 | MeasuredBoundaryVerificationV1;
}
export interface ReviewedBoundaryVerificationV1 {
  method: "reviewed_audio_boundaries/v1";
  reviewId: string;
  reviewRevision: number;
  reviewerReference: string;
  /**
   * Canonical slash-separated project-relative locator; absolute paths and dot segments are not accepted.
   */
  reviewArtifactLocator: string;
  reviewArtifactHash: string;
}
export interface MeasuredBoundaryAlgorithmV1 {
  id: "vera-polly-marks-energy-ends" | "vera-local-acoustic-recovery";
  version: "1" | "2" | "3";
  parametersHash: string;
  parameters: {
    [k: string]: unknown;
  };
}
export interface NarrationQuietGapEvidenceV1 {
  schemaVersion: "vera-speech-gaps/v1";
  method: "pcm_quiet_windows_between_onsets/v1";
  blockId: string;
  timingHash: string;
  audioHash: string;
  audio: {
    sampleRate: number;
    channels: number;
    durationSamples: number;
  };
  parameters: {
    analysisWindowMs: 5;
    analysisHopMs: 1;
    quietThresholdDbfs: -42;
    minimumQuietDurationMs: 30;
  };
  tokenPairs: {
    beforeTokenId: string;
    afterTokenId: string;
    onsetWindow: QuietGapSampleRange;
    status: "detected" | "absent" | "ambiguous";
    gapDurationSamples: number;
    quietWindow: null | {
      startSample: number;
      endSample: number;
      durationSamples: number;
    };
    reason:
      | "unique_terminal_quiet_run"
      | "no_qualifying_quiet_run"
      | "nonterminal_quiet_run"
      | "multiple_qualifying_quiet_runs";
  }[];
}
export interface QuietGapSampleRange {
  startSample: number;
  endSample: number;
}
export interface GraphicProvenanceSnapshot {
  schemaVersion: "graphic-provenance/v1";
  projectId: string;
  template: GraphicTemplatePin;
  semanticSnapshot: GraphicProvenanceSemanticSnapshot;
  semanticSnapshotHash: string;
  /**
   * @minItems 1
   */
  sources: [GraphicProvenanceSource, ...GraphicProvenanceSource[]];
  derivation: GraphicProvenanceDerivation;
}
export interface GraphicTemplatePin {
  templateKey: "ev24-lower-third";
  projectRevisionId: string;
  packageDigest: string;
  entryAssetHash: string;
}
export interface GraphicProvenanceSemanticSnapshot {
  values: Ev24SemanticInputs;
  badgeAsset: null | {
    assetId: string;
    contentHash: string;
  };
}
export interface Ev24SemanticInputs {
  country:
    | "albania"
    | "andorra"
    | "armenia"
    | "australia"
    | "austria"
    | "azerbaijan"
    | "belarus"
    | "belgium"
    | "bosnia-and-herzegovina"
    | "bulgaria"
    | "canada"
    | "croatia"
    | "cyprus"
    | "czechia"
    | "denmark"
    | "estonia"
    | "finland"
    | "france"
    | "georgia"
    | "germany"
    | "greece"
    | "hungary"
    | "iceland"
    | "ireland"
    | "israel"
    | "italy"
    | "latvia"
    | "lithuania"
    | "luxembourg"
    | "malta"
    | "moldova"
    | "monaco"
    | "montenegro"
    | "morocco"
    | "netherlands"
    | "north-macedonia"
    | "norway"
    | "poland"
    | "portugal"
    | "romania"
    | "russia"
    | "san-marino"
    | "serbia"
    | "serbia-and-montenegro"
    | "slovakia"
    | "slovenia"
    | "spain"
    | "sweden"
    | "switzerland"
    | "turkiye"
    | "ukraine"
    | "united-kingdom"
    | "yugoslavia"
    | "otis";
  year?: number;
  topLineOverride: string | null;
  bottomLineOverride: string | null;
  badgeOverrideAssetId: string | null;
}
export interface GraphicProvenanceSource {
  sourceKey: string;
  citation: GraphicProvenanceCitation;
  snapshot: GraphicProvenanceSourceSnapshot;
}
export interface GraphicProvenanceCitation {
  title: string;
  publisher: string;
  originalLocator: string | null;
  versionLabel: string | null;
}
export interface GraphicProvenanceSourceSnapshot {
  artifactId: string;
  contentHash: string;
  mediaType: string;
}
export interface GraphicProvenanceMethod {
  id: string;
  version: string;
  artifactId: string;
  contentHash: string;
}
export interface JsonObject {
  [k: string]: unknown;
}
export interface ResolvedGraphicContent {
  graphicId: string;
  revisionId: string;
  projectId: string;
  template: GraphicTemplatePin;
  semanticSnapshot: GraphicProvenanceSemanticSnapshot;
  semanticSnapshotHash: string;
  provenance:
    | {
        kind: "manual";
      }
    | {
        kind: "derived";
        snapshotHash: string;
      };
}
/**
 * Deterministic integer-frame v2 timeline with frozen source, timing, preparation, sequence, and boundary evidence.
 */
export interface TimelineManifestV2 {
  schemaVersion: "timeline-manifest/v2";
  id: string;
  buildId: string;
  buildClass: "preview" | "release";
  document: DocumentBindingV2;
  compiler: CompilerIdentityV2;
  authoringDefaults: AuthoringDefaultsV2;
  timeline: TimelineSettingsV2;
  /**
   * @minItems 1
   */
  tracks: [TrackV2, ...TrackV2[]];
  roles: TrackRolesV2;
  sources: (
    VisualManifestSourceV2 | NarrationManifestSourceV2 | MusicManifestSourceV2
  )[];
  events: TimelineEventV2[];
  /**
   * Optional signed picture-boundary decisions. Omit entirely for cut-only builds to retain existing canonical manifest bytes.
   */
  transitions?: TransitionPlanV2[];
  visualSequenceResolutions: VisualSequenceResolutionV2[];
  supportingItemResults: SupportingItemResultV2[];
  preparationBindings: PreparedMediaBindingV1[];
  durationBasis: DurationBasisV2;
  composition: CompositionEvidenceV2;
  boundaryEvidence: BoundaryEvidenceV2[];
}
export interface VisualManifestSourceV2 {
  id: string;
  mediaReferenceId: string;
  /**
   * Exact independently verified saved Page identity, not merely equal raster bytes.
   */
  selectedPage?:
    | LocalPageCaptureIdentityV2
    | ResearchPageRevisionSourceV2
    | ResearchSavedPageSourceV2;
  originalHash: string;
  originalProbeHash: string;
  deliveredHash: string;
  deliveredProbeHash: string;
  sourceFrameMap: SourceFrameMapV1;
  sourceTimeMapping: PreparationTimeMappingV1;
  preparationRequirementKey: string | null;
}
export interface NarrationManifestSourceV2 {
  id: string;
  narrationAudio: NarrationAudioBindingV2;
}
/**
 * One content-hash-bound, verified local WAV source for a music span.
 */
export interface MusicManifestSourceV2 {
  id: string;
  musicAudio: ReadyMusicBindingV2;
}
export interface EventProvenanceV2 {
  documentId: string;
  blockId: string | null;
  sequenceId: string | null;
  slotId: string | null;
  payloadId: string | null;
  overlayEventId: string | null;
  sourceId: string | null;
  originalSourceHash: string | null;
  deliveredSourceHash: string | null;
  timingMapHash: string | null;
  compilerVersion: string;
  graphicProvenanceHash?: string;
  boundaryEvidenceHash?: string;
  /**
   * Method of the boundary evidence behind boundaryEvidenceHash. Emitted only for measured evidence; absence with a boundaryEvidenceHash means reviewed_audio_boundaries/v1. Measured evidence is never labelled reviewed.
   */
  boundaryEvidenceMethod?:
    "reviewed_audio_boundaries/v1" | "measured_audio_boundaries/v1";
}
export interface WallOfTextTitleV2 {
  text: string;
  countdown?: WallOfTextCountdownPlacementV2;
}
export interface WallOfTextCountdownPlacementV2 {
  predecessorEventId: string;
  recordRange: FrameRangeV2;
  sourceRange: FrameRangeV2;
  trackIndex: number;
}
/**
 * Original camera stays available to overlays; background samples are rebased into delivered PNG space.
 */
export interface OrdinaryPdfCompositeV1 {
  delivery: OrdinaryPdfDeliveryV1;
  backgroundFrames: {
    frame: number;
    geometry: OrdinaryPdfGeometryV1 | null;
  }[];
}
/**
 * Present when saved words light parts of this page. The page, its range and its zoom stay on the event.
 */
export interface PageSpotlightV1 {
  version: 1;
  revisionHash: string;
  appearance: HighlightAppearanceV1;
  fadeFrames: number;
  /**
   * In order. Each fades from whatever shows at its frame to the page with exactly these groups bright.
   */
  cues: {
    cueId: string;
    /**
     * Counted from the start of this event.
     */
    frame: number;
    /**
     * Empty returns to the normal page.
     */
    groupIds: string[];
  }[];
}
/**
 * Present when this clip plays inside its frozen YouTube page. The clip, trim and sound stay on the event.
 */
export interface YouTubePageCompositeV1 {
  version: 1;
  page: {
    capture: YouTubePresentationCapturePinV2;
    raster: PixelSizeV1;
  };
  template: YouTubePresentationTemplatePinV2;
  player: {
    x: number;
    y: number;
    width: number;
    height: number;
    origin: "correction" | "measured" | "template";
    reviewRequired: boolean;
  };
  /**
   * The whole clip centered in the player; the rest of the player is fill.
   */
  clip: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  fill: "#000000";
  /**
   * Present when the framing reaches past the page: what shows there.
   */
  beyondPage?: "#FFFFFF";
  framing: YouTubePresentationCropV2;
}
/**
 * Verified row audio treatment in timeline-rate frames. The fade-out may be authored and cannot exceed the cue duration.
 */
export interface MusicEventV2 {
  spanId: string;
  startRowId: string;
  endRowId: string;
  audioHash: string;
  gainDb: number;
  /**
   * Music and ambience only. Strictly ordered by frame offset from the cue's record start, including its end boundary when needed. Interpolate linearly in dB and use gainDb outside the points.
   *
   * @minItems 2
   */
  levelPoints?: [RowAudioLevelPointV2, RowAudioLevelPointV2, ...RowAudioLevelPointV2[]];
  fadeInFrames: number;
  fadeOutFrames: number;
  requestedEndFrame: number;
}
export interface RowAudioLevelPointV2 {
  frameOffset: number;
  /**
   * Gain in thousandths of a decibel, rounded to the nearest integer with ties toward the higher gain.
   */
  gainMilliDb: number;
}
export interface StillPictureTreatmentV2 {
  kind: "still";
  reference: PresenterStillReference;
  composition: {
    framingPolicy: "contain";
    horizontalAlignment: "center";
    verticalAlignment: "center";
    backgroundColor: "#000000";
    motionPreset: "none";
    presenterCrop?: {
      framing: "wide" | "tight";
      zoomPercent: number;
      centerX: number;
      centerY: number;
    };
  };
}
export interface SlatePictureTreatmentV2 {
  kind: "slate";
  purpose: "intentional" | "undefined" | "unresolved";
  text: string;
}
export interface StillFramePictureTreatmentV2 {
  kind: "still_frame";
  pictureKind: "image" | "capture" | "graphic";
  framingPolicy: "contain" | "cover" | "native";
  /**
   * Resolved frozen image-motion intent; absent only for historical compiler input without a motion default or override.
   */
  imageMotion?:
    | {
        mode: "none";
      }
    | {
        mode: "native_dynamic_zoom";
        start: ImageMotionFrameV1;
        end: ImageMotionFrameV1;
        easing: "linear" | "ease_in" | "ease_out" | "ease_in_out";
      };
  background?: SolidStillBackgroundV1 | BlurredCopyStillBackgroundV1;
}
export interface SolidStillBackgroundV1 {
  mode: "solid";
  color: string;
}
export interface BlurredCopyStillBackgroundV1 {
  mode: "blurred_copy";
}
export interface ScriptMarkerTreatmentV2 {
  supportingItemId: string;
  text: string;
}
/**
 * One explicitly authored opening or adjacent-row picture transition. No event is added to the portable OTIO.
 */
export interface TransitionPlanV2 {
  id: string;
  fromRowId?: string;
  toRowId: string;
  trackId: string;
  boundaryFrame: number;
  outgoingEventId?: string;
  incomingEventId: string;
  effectIdentity: TransitionEffectIdentityV2;
  angle?: 90 | 180;
  requestedDurationFrames: number;
  alignment: "left" | "center" | "right";
  startFrame: number;
  endFrame: number;
  disposition: "apply" | "cut_insufficient_handles";
  reason?: string;
}
/**
 * Exact verified Resolve library binding, not a name-only Effects Library lookup.
 */
export interface TransitionEffectIdentityV2 {
  category: "simple" | "fusion";
  name: string;
  sourceIdentity: string;
  fingerprint: string;
  resolveBuild: string;
  route: "direct_add_transition" | "seeded_native_otio";
}
export interface VisualSequenceResolutionV2 {
  documentId: string;
  blockId: string;
  blockRevision: number;
  sequenceId: string;
  sequenceVersion: number;
  structuralSlotIndex: number;
  relation: "root" | "child" | "return";
  slotId: string | null;
  payloadId: string | null;
  returnSlotId: string | null;
  boundaryKind:
    | "word_start"
    | "word_end"
    | "between_blocks"
    | "event_edge"
    | "media_end"
    | "visual_only_start";
  resolvedRecordFrame: number;
  boundaryDelta: RationalTime;
  rootRanges: FrameRangeV2[];
  childRanges: FrameRangeV2[];
  topmostAppearances: {
    eventId: string;
    recordRange: FrameRangeV2;
  }[];
  hostState: "on_camera" | "voiceover";
  visualOrdinal: number | null;
  eventIds: string[];
  sourceRange: FrameRangeV2 | null;
  sourceTimeMapping: PreparationTimeMappingV1 | null;
  preparationRequirementKey: string | null;
  presenterChoice: "temporary_still" | "recorded" | "not_applicable";
  alignmentPrecision:
    | "audible_word"
    | "next_word_derived"
    | "between_words"
    | "unknown"
    | "not_applicable"
    | "verified_onset";
  boundaryEvidenceHash?: string;
  /**
   * Method of the boundary evidence behind boundaryEvidenceHash. Emitted only for measured evidence; absence with a boundaryEvidenceHash means reviewed_audio_boundaries/v1. Measured evidence is never labelled reviewed.
   */
  boundaryEvidenceMethod?:
    "reviewed_audio_boundaries/v1" | "measured_audio_boundaries/v1";
}
export interface DurationBasisV2 {
  kind: "narration_spine" | "visual_only_duration" | "standalone_clip";
  entityId: string;
  recordFrames: number;
  sourceRange: FrameRangeV2 | null;
  narrationTimingMapHash: string | null;
}
export interface CompositionEvidenceV2 {
  topology: "primary_root_child_overlay";
  primaryRootTrackId: string;
  childTrackIds: string[];
  overlayTrackIds: string[];
  rootContinuous: boolean;
  returns: ReturnResolutionV2[];
}
export interface ReturnResolutionV2 {
  returnSlotId: string;
  rootEventId: string;
  recordFrame: number;
  emitsNewSourceEvent: false;
}
export interface BoundaryEvidenceV2 {
  entityId: string;
  kind:
    | "word_start"
    | "word_end"
    | "media_end"
    | "visual_only_duration"
    | "complete_clip_duration"
    | "independent_timing"
    | "row_start"
    | "row_end";
  inputTime: RationalTime;
  resolvedRecordFrame: number;
  delta: RationalTime;
  precision:
    | "audible_word"
    | "next_word_derived"
    | "between_words"
    | "unknown"
    | "visual_only_default"
    | "complete_clip_quantized"
    | "verified_onset";
  /**
   * Relation to exact token supports at a media-led cut; derived ends never prove silence.
   */
  wordRelation?:
    | "at_word_start"
    | "inside_word"
    | "between_words"
    | "derived_or_unknown"
    | "at_word_end";
  relatedTokenId?: string | null;
  boundaryEvidenceHash?: string;
  /**
   * Method of the boundary evidence behind boundaryEvidenceHash. Emitted only for measured evidence; absence with a boundaryEvidenceHash means reviewed_audio_boundaries/v1. Measured evidence is never labelled reviewed.
   */
  boundaryEvidenceMethod?:
    "reviewed_audio_boundaries/v1" | "measured_audio_boundaries/v1";
}
export interface ManifestReferenceV2 {
  id: string;
  contentHash: string;
}
export interface BuildSummaryV2 {
  sourceCount: number;
  eventCount: number;
  placedCount: number;
  placeholderCount: number;
  blockedCount: number;
  supportingItemCount: number;
  diagnosticCount: number;
  recoveryActionCount: number;
  manualCompletionCount: number;
}
export interface EventResultV2 {
  eventId: string;
  kind:
    | "resolve_clip"
    | "narration"
    | "primary_visual"
    | "overlay_visual"
    | "quote_box"
    | "lower_third"
    | "table"
    | "still_credit"
    | "wall_of_text"
    | "source_audio"
    | "music"
    | "row_audio"
    | "placeholder"
    | "script_marker";
  disposition: "placed" | "placeholder" | "manual_completion" | "blocked";
  sourceId: string | null;
  trackId: string | null;
  recordRange: FrameRangeV2 | null;
  message: string;
}
export interface BuildDiagnosticV2 {
  id: string;
  severity: "info" | "warning" | "error" | "blocking";
  code:
    | "INVALID_DOCUMENT"
    | "STALE_DOCUMENT_REVISION"
    | "DOCUMENT_HASH_MISMATCH"
    | "TEXT_HASH_MISMATCH"
    | "STALE_TIMING_MAP"
    | "TIMING_HASH_MISMATCH"
    | "WORD_TIMING_REQUIRED"
    | "MISSING_OCCURRENCE_BINDING"
    | "EXTRA_OCCURRENCE_BINDING"
    | "STALE_MEDIA_HASH"
    | "PREPARATION_HASH_MISMATCH"
    | "RATIONAL_NOT_REDUCED"
    | "SOURCE_MAPPING_MISMATCH"
    | "SOURCE_INSUFFICIENT"
    | "UNSUPPORTED_FRAME_RATE"
    | "STALE_ANCHOR"
    | "COLLAPSED_BOUNDARY"
    | "UNPLACED_SUPPORTING_ITEM"
    | "UNATTACHED_VISUAL"
    | "VISUAL_UNDEFINED"
    | "SOURCE_AUDIO_OVERLAP"
    | "TRACK_ROLE_COLLISION"
    | "MIGRATION_REVIEW_REQUIRED"
    | "PRESENTER_ALIGNMENT_UNRESOLVED"
    | "TEMPORARY_PRESENTER_STILL"
    | "WALL_COUNTDOWN_NOT_SET"
    | "GRAPHIC_BACKGROUND_RESOLVE_UNAVAILABLE"
    | "BOUNDARY_EVIDENCE_REQUIRED"
    | "GRAPHIC_PROVENANCE_INCOMPLETE"
    | "GRAPHIC_PROVENANCE_MISMATCH"
    | "GRAPHIC_PROVENANCE_UNAVAILABLE"
    | "GRAPHIC_PROVENANCE_UNAUTHORIZED"
    | "GRAPHIC_PROVENANCE_UNEXPECTED"
    | "ROW_TRANSITION_CUT_SHORT_HANDLES"
    | "ROW_TRANSITION_CUT_MISSING_EFFECT"
    | "MUSIC_FILE_MISSING"
    | "MUSIC_SOURCE_SHORTER"
    | "MUSIC_SPAN_INVALID"
    | "MUSIC_SETTINGS_UNSUPPORTED"
    | "SPEECH_OVER_NARRATION"
    | "QUOTE_BOX_TEMPLATE_MISSING"
    | "QUOTE_BOX_TEMPLATE_MISMATCH"
    | "LOWER_THIRD_TEMPLATE_MISSING"
    | "LOWER_THIRD_TEMPLATE_MISMATCH"
    | "LOWER_THIRD_TOO_SHORT"
    | "LOWER_THIRD_CUSTOM_BADGE_UNAVAILABLE"
    | "TABLE_BUILD_UNAVAILABLE"
    | "TABLE_TEMPLATE_MISSING"
    | "TABLE_TEMPLATE_MISMATCH"
    | "TABLE_TOO_SHORT"
    | "TABLE_HIGHLIGHT_WORD_UNAPPLIED"
    | "INTRO_OUTRO_BUILD_UNAVAILABLE"
    | "YOUTUBE_PAGE_UNAVAILABLE"
    | "YOUTUBE_PLAYER_REVIEW_REQUIRED"
    | "PAGE_SPOTLIGHT_UNAVAILABLE"
    | "SAVED_PAGE_SHOT_SOFT"
    | "PRODUCTION_NOTE_OMITTED";
  message: string;
  entity: EntityReferenceV2;
  evidence:
    | {
        kind: "reference_mismatch";
        referenceType:
          | "document_revision"
          | "document_hash"
          | "text_hash"
          | "timing_hash"
          | "media_hash"
          | "preparation_hash";
        expected: string;
        actual: string;
      }
    | {
        kind: "rational_not_reduced";
        numerator: number;
        denominator: number;
        greatestCommonDivisor: number;
      }
    | {
        kind: "source_mapping_mismatch";
        expectedSourceTime: RationalTime;
        actualSourceTime: RationalTime;
        frameIndex: number;
      }
    | {
        kind: "occurrence_set_mismatch";
        missingKeys: string[];
        extraKeys: string[];
      }
    | {
        kind: "source_sufficiency";
        requiredRange: FrameRangeV2;
        availableRange: FrameRangeV2 | null;
      }
    | {
        kind: "anchor_issue";
        anchorId: string;
        reason: "missing" | "stale" | "collapsed" | "word_timing_required" | "unplaced";
      }
    | {
        kind: "details";
        message: string;
      };
  recoveryActionKinds: (
    | "repair_document"
    | "refresh_timing"
    | "rebind_media"
    | "prepare_media"
    | "reattach_unplaced_item"
    | "select_supported_profile"
    | "retry_stage"
    | "manual_review"
    | "REPLACE_TEMPORARY_PRESENTER"
    | "none"
  )[];
}
export interface EntityReferenceV2 {
  kind:
    | "document"
    | "block"
    | "token"
    | "sequence"
    | "slot"
    | "overlay_event"
    | "supporting_item"
    | "media_reference"
    | "occurrence"
    | "preparation"
    | "track"
    | "row_transition"
    | "settings"
    | "build";
  id: string | null;
  path: string | null;
}
export interface MediaPreparationSummaryV2 {
  status: "complete" | "blocked" | "not_required";
  requirements: {
    requirementKey: string;
    status: "reused" | "prepared" | "blocked" | "refused";
    originalHash: string;
    deliveredHash: string | null;
    bindingHash: string | null;
    diagnosticIds: string[];
  }[];
}
export interface MigrationDiagnosticV2 {
  kind:
    | "unplaced_item"
    | "legacy_state_requires_review"
    | "legacy_audio_policy_requires_repair";
  severity: "warning" | "blocking";
  entity: EntityReferenceV2;
  message: string;
  recoveryActionKind: "reattach_unplaced_item" | "repair_document" | "manual_review";
}
export interface ReadinessV2 {
  preview: "ready" | "blocked";
  release: "ready" | "blocked";
  blockingIssueIds: string[];
}
export interface ManualCompletionItemV2 {
  id: string;
  kind: "placeholder" | "manual_operation" | "editor_review";
  message: string;
  entity: EntityReferenceV2;
}
/**
 * Project settings with optional narration, delivery, still-image crop and highlight appearance defaults.
 */
export interface AuthoringProjectSettingsV2 {
  schemaVersion: "authoring-project-settings/v2";
  id: string;
  projectId: string;
  version: number;
  settingsHash: string;
  presenterStill?: PresenterStillReference3;
  visualOnlyStillDurationMs?: number;
  /**
   * Configured automatic image motion for new builds; older settings without this field retain legacy still behavior.
   */
  imageMotionDefault?:
    | {
        mode: "none";
      }
    | {
        mode: "native_dynamic_zoom";
        start: ImageMotionFrameV12;
        end: ImageMotionFrameV12;
        easing: "linear" | "ease_in" | "ease_out" | "ease_in_out";
      };
  /**
   * Opt in to detecting and removing stable baked-in bars from eligible video clips during new builds; absent means off.
   */
  hideEncodedBars?: boolean;
  /**
   * Do not flag or suggest against jump cuts between on-camera takes; absent means jump cuts are not allowed. Every join is still reported.
   */
  allowJumpCuts?: boolean;
  /**
   * Relative Low audio cue attenuation in dB; absent means -15 dB.
   */
  rowAudioLowAttenuationDb?: number;
  narrationPace?: SettingsNarrationPaceV2;
  narratorVoice?: SettingsNarratorVoiceV2;
  videoFormat?: SettingsVideoFormatV2;
  imageBackground?:
    | {
        mode: "black";
      }
    | {
        mode: "blurred_copy";
      }
    | {
        mode: "solid";
        color: string;
      };
  /**
   * Exact validated project template revision for new quote uses; absent means legacy EV24.
   */
  quoteTemplateProjectRevisionId?: string;
  framingProfile?: SettingsStillFramingProfileV2;
  /**
   * Shared project appearance for YouTube highlights and article Spotlight; absent uses 55% dim and 5 logical page units of Gaussian feather (sigma).
   */
  highlightAppearance?: {
    dimPercent: number;
    featherPageUnits: number;
  };
  /**
   * Starting amounts for newly placed quote backgrounds; blur is a share of frame height and darken is an opacity.
   */
  graphicBackgroundAppearance?: {
    blur: number;
    darken: number;
  };
  transitions?: ProjectTransitionsV2;
  renderPresets?: ProjectRenderPresetsV2;
  wallOfTextCountdown?: WallOfTextCountdownV2;
}
export interface PresenterStillReference3 {
  mediaReferenceId: string;
  artifactId: string;
  artifactVersion: number;
  contentHash: string;
  /**
   * Canonical slash-separated project-relative locator; absolute paths and dot segments are not accepted.
   */
  projectRelativeLocator: string;
  width: number;
  height: number;
  provenance: LocalImportProvenance2 | CapturedFrameProvenance2;
}
export interface LocalImportProvenance2 {
  origin: "local_import";
  originalFilename: string;
}
export interface CapturedFrameProvenance2 {
  origin: "captured_frame";
  sourceMediaReferenceId: string;
  sourceFrame: number;
}
/**
 * Source-normalized focus and scale relative to authored framing; safe native delivery limits are qualified separately.
 */
export interface ImageMotionFrameV12 {
  focusX: number;
  focusY: number;
  scale: number;
}
export interface SettingsNarrationPaceV2 {
  source: "manual" | "measured";
  manualWordsPerMinute: number;
  measured?: SettingsMeasuredPaceV2;
}
export interface SettingsMeasuredPaceV2 {
  sampleMediaReferenceId: string;
  spokenWords: number;
  durationMs: number;
  wordsPerMinute: number;
}
export interface SettingsNarratorVoiceV2 {
  profileId: string;
}
export interface SettingsVideoFormatV2 {
  frameRate: "23.976" | "25" | "29.97" | "30";
  resolution: "1920x1080" | "3840x2160";
  audioSampleRateHz: 48000;
}
export interface SettingsStillFramingProfileV2 {
  stillContentHash: string;
  wide: SettingsStillCropV2;
  tight: SettingsStillCropV2;
}
export interface SettingsStillCropV2 {
  zoomPercent: number;
  centerX: number;
  centerY: number;
}
export interface ProjectTransitionsV2 {
  entries: {
    id: string;
    startingDurationFrames: number;
  }[];
  defaults: {
    presenterToBroll: string | null;
    brollToPresenter: string | null;
    brollToBroll: string | null;
  };
}
/**
 * Project list of tested Resolve MP4 presets. Absent means an empty list.
 */
export interface ProjectRenderPresetsV2 {
  entries: ProjectRenderPresetV2[];
  /**
   * ID of one of the saved entries, or null when no default is set.
   */
  defaultId: string | null;
}
export interface ProjectRenderPresetV2 {
  id: string;
  name: string;
  fingerprint: string;
}
/**
 * Immutable project-owned PNG sequence; absent means no countdown.
 */
export interface WallOfTextCountdownV2 {
  assetId: string;
  contentHash: string;
  folderName: string;
  /**
   * Canonical project-relative immutable sequence directory.
   */
  projectRelativeLocator: string;
  frameCount: number;
  width: number;
  height: number;
  /**
   * One-based ordinal, absent means automatic frame 1.
   */
  thumbnailFrame?: number;
}
/**
 * A project's catalogue of presenter recordings and the analyses published for them. It holds what was found, never choices or suggestions, and never a local path.
 */
export interface PresenterRecordingsV1 {
  schemaVersion: "presenter-recordings/v1";
  projectId: string;
  /**
   * In import order.
   */
  recordings: CatalogueRecording[];
  /**
   * In publishing order.
   */
  analyses: AnalysisSummary[];
}
export interface CatalogueRecording {
  recordingId: string;
  /**
   * The order recordings joined the project; breaks ties when shoot times are missing.
   */
  importOrder: number;
  /**
   * The newest analysis covering this recording. The facts below come from it.
   */
  latestAnalysisId: string;
  file: MediaFile;
  /**
   * Sound recorded on another device. One sound file may serve several recordings.
   */
  separateSound: MediaFile1 | null;
  /**
   * False for a sound-only recording.
   */
  hasPicture: boolean;
  /**
   * Null exactly when there is no picture.
   */
  pictureSize: PictureSize | null;
  /**
   * For a sound-only recording, the frame grid its cuts are counted on.
   */
  frameRate: string;
  /**
   * Length of the main file.
   */
  durationMs: number;
  /**
   * Shoot date on the camera's own clock, or null when unknown.
   */
  shotOn: string | null;
  /**
   * Shoot time of day on the camera's own clock, or null when unknown. Never present without shotOn.
   */
  shotAt: string | null;
  sync: SoundSync;
}
/**
 * The main file. Its bytes identify the recording, and every frame number and time below is counted on its clock, from 0 at its first frame.
 */
export interface MediaFile {
  /**
   * A bare file name. Local folders never leave the Mac.
   */
  name: string;
  sha256: string;
  byteSize: number;
}
export interface MediaFile1 {
  /**
   * A bare file name. Local folders never leave the Mac.
   */
  name: string;
  sha256: string;
  byteSize: number;
}
export interface PictureSize {
  width: number;
  height: number;
}
export interface SoundSync {
  /**
   * not_needed: no separate sound. paired: lined up. unsure: needs a person to check. own_sound: the main file's own sound is used instead.
   */
  state: "not_needed" | "paired" | "unsure" | "own_sound";
  /**
   * The time in the separate sound at which the main file starts: time t in the main file is t + offsetMs in the separate sound. Required when paired.
   */
  offsetMs: number | null;
}
export interface AnalysisSummary {
  analysisId: string;
  /**
   * Publishing order in the project.
   */
  sequence: number;
  publishedAt: string;
  publishedBy: string;
  script: ScriptReference;
  /**
   * @minItems 1
   */
  recordingIds: [string, ...string[]];
}
/**
 * The exact saved script revision that was matched.
 */
export interface ScriptReference {
  documentId: string;
  revision: number;
  digest: string;
}
/**
 * One published analysis. It is never edited.
 */
export interface PresenterAnalysisV1 {
  schemaVersion: "presenter-analysis/v1";
  projectId: string;
  analysisId: string;
  sequence: number;
  publishedAt: string;
  publishedBy: string;
  script: ScriptReference;
  /**
   * Every recording this analysis covers, as it was when analysed.
   *
   * @minItems 1
   */
  recordings: [Recording, ...Recording[]];
  /**
   * The sentences looked for, in script order.
   */
  sentences: ScriptSentence[];
  takes: PublishedTake[];
}
export interface Recording {
  recordingId: string;
  file: MediaFile2;
  /**
   * Sound recorded on another device. One sound file may serve several recordings.
   */
  separateSound: MediaFile1 | null;
  /**
   * False for a sound-only recording.
   */
  hasPicture: boolean;
  /**
   * Null exactly when there is no picture.
   */
  pictureSize: PictureSize | null;
  /**
   * For a sound-only recording, the frame grid its cuts are counted on.
   */
  frameRate: string;
  /**
   * Length of the main file.
   */
  durationMs: number;
  /**
   * Shoot date on the camera's own clock, or null when unknown.
   */
  shotOn: string | null;
  /**
   * Shoot time of day on the camera's own clock, or null when unknown. Never present without shotOn.
   */
  shotAt: string | null;
  sync: SoundSync;
}
/**
 * The main file. Its bytes identify the recording, and every frame number and time below is counted on its clock, from 0 at its first frame.
 */
export interface MediaFile2 {
  /**
   * A bare file name. Local folders never leave the Mac.
   */
  name: string;
  sha256: string;
  byteSize: number;
}
export interface ScriptSentence {
  rowId: string;
  /**
   * The sentence's spoken words.
   *
   * @minItems 1
   */
  words: [ScriptWord, ...ScriptWord[]];
}
export interface ScriptWord {
  id: string;
  text: string;
}
export interface PublishedTake {
  takeId: string;
  rowId: string;
  /**
   * The take's number in its row. Never reused in that row.
   */
  number: number;
  recordingId: string;
  /**
   * Place in the recording, from 1. Later is higher.
   */
  order: number;
  span: FrameRange;
  readings: PublishedReading[];
  said?: SaidWords1;
}
/**
 * Start is included, end is not.
 */
export interface FrameRange {
  startFrame: number;
  endFrame: number;
}
export interface PublishedReading {
  /**
   * Permanent. The same performance of the same words keeps it in every later analysis.
   */
  readingId: string;
  /**
   * Position in the analysis's sentences.
   */
  sentenceIndex: number;
  /**
   * Where the reading can be cut out cleanly, or null.
   */
  cut: FrameRange1 | null;
  /**
   * Why there is no clean cut. Null exactly when cut is present.
   */
  noCutReason:
    | null
    | "word_not_placed"
    | "recording_edge"
    | "runs_on_before"
    | "runs_on_after"
    | "runs_on_both"
    | "no_quiet_gap"
    | "not_worked_out";
  said: SaidWords;
  /**
   * One entry for every word of the sentence, in order. Saved choices use positions in this list; a reading ID always has the same words at the same positions.
   *
   * @minItems 1
   */
  words: [TimedWord | UntimedWord, ...(TimedWord | UntimedWord)[]];
  /**
   * Every place where the words said differ from the script, in order. Empty for a word-perfect reading.
   */
  differences: ReadingDifference[];
  /**
   * The sentence's first word was said as written.
   */
  reachesStart: boolean;
  /**
   * The sentence's last word was said as written.
   */
  reachesEnd: boolean;
  /**
   * Quiet stretches between words inside the reading where a clean cut is possible. Each holds at least one frame edge and lies outside every measured word.
   */
  quietGaps: QuietGap[];
}
/**
 * Start is included, end is not.
 */
export interface FrameRange1 {
  startFrame: number;
  endFrame: number;
}
export interface SaidWords {
  /**
   * Position of the first of these words among all the words heard in the recording.
   */
  firstHeard: number;
  /**
   * The words actually said, one entry for each heard word.
   *
   * @minItems 1
   */
  words: [string, ...string[]];
}
export interface TimedWord {
  scriptWordId: string;
  /**
   * What the script asked for at this word when it was analysed: presenter on camera, voice only, or unclear.
   */
  camera: "on" | "off" | "unknown";
  heard: HeardRange;
  /**
   * measured: placed on the sound. estimated: only roughly placed.
   */
  timing: "measured" | "estimated";
  /**
   * Milliseconds, with fractions where they were measured.
   */
  startMs: number;
  /**
   * Milliseconds, with fractions where they were measured.
   */
  endMs: number;
}
/**
 * Positions among all the words heard in the recording. One script word can be several heard words (3.5, three point five).
 */
export interface HeardRange {
  first: number;
  last: number;
}
export interface UntimedWord {
  scriptWordId: string;
  /**
   * What the script asked for at this word when it was analysed: presenter on camera, voice only, or unclear.
   */
  camera: "on" | "off" | "unknown";
  /**
   * Null when the word was not said.
   */
  heard: HeardRange | null;
  timing: "missing";
  startMs: null;
  endMs: null;
}
/**
 * Positions in words and in said.words. From is included, to is not. added has no script words; omitted has no said words.
 */
export interface ReadingDifference {
  kind: "changed" | "added" | "omitted";
  scriptFrom: number;
  scriptTo: number;
  saidFrom: number;
  saidTo: number;
}
export interface QuietGap {
  /**
   * Milliseconds, with fractions where they were measured.
   */
  startMs: number;
  /**
   * Milliseconds, with fractions where they were measured.
   */
  endMs: number;
}
/**
 * Words heard across the whole take, including words outside its sentence readings. Absent in earlier analyses.
 */
export interface SaidWords1 {
  /**
   * Position of the first of these words among all the words heard in the recording.
   */
  firstHeard: number;
  /**
   * The words actually said, one entry for each heard word.
   *
   * @minItems 1
   */
  words: [string, ...string[]];
}
/**
 * What the take finder hands over. VERA gives out every permanent ID and take number.
 */
export interface PresenterAnalysisSubmissionV1 {
  schemaVersion: "presenter-analysis-submission/v1";
  projectId: string;
  script: ScriptReference;
  /**
   * Every recording this analysis covers, as it was when analysed.
   *
   * @minItems 1
   */
  recordings: [RecordingFacts, ...RecordingFacts[]];
  /**
   * The sentences looked for, in script order.
   */
  sentences: ScriptSentence[];
  takes: SubmittedTake[];
}
export interface RecordingFacts {
  file: MediaFile3;
  /**
   * Sound recorded on another device. One sound file may serve several recordings.
   */
  separateSound: MediaFile1 | null;
  /**
   * False for a sound-only recording.
   */
  hasPicture: boolean;
  /**
   * Null exactly when there is no picture.
   */
  pictureSize: PictureSize | null;
  /**
   * For a sound-only recording, the frame grid its cuts are counted on.
   */
  frameRate: string;
  /**
   * Length of the main file.
   */
  durationMs: number;
  /**
   * Shoot date on the camera's own clock, or null when unknown.
   */
  shotOn: string | null;
  /**
   * Shoot time of day on the camera's own clock, or null when unknown. Never present without shotOn.
   */
  shotAt: string | null;
  sync: SoundSync;
}
/**
 * The main file. Its bytes identify the recording, and every frame number and time below is counted on its clock, from 0 at its first frame.
 */
export interface MediaFile3 {
  /**
   * A bare file name. Local folders never leave the Mac.
   */
  name: string;
  sha256: string;
  byteSize: number;
}
export interface SubmittedTake {
  rowId: string;
  /**
   * The main file's hash.
   */
  recordingSha256: string;
  /**
   * Place in the recording, from 1. Later is higher.
   */
  order: number;
  span: FrameRange2;
  /**
   * At most one per sentence.
   */
  readings: ReadingEvidence[];
  said?: SaidWords2;
}
/**
 * Start is included, end is not.
 */
export interface FrameRange2 {
  startFrame: number;
  endFrame: number;
}
export interface ReadingEvidence {
  /**
   * Position in the analysis's sentences.
   */
  sentenceIndex: number;
  /**
   * Where the reading can be cut out cleanly, or null.
   */
  cut: FrameRange1 | null;
  /**
   * Why there is no clean cut. Null exactly when cut is present.
   */
  noCutReason:
    | null
    | "word_not_placed"
    | "recording_edge"
    | "runs_on_before"
    | "runs_on_after"
    | "runs_on_both"
    | "no_quiet_gap"
    | "not_worked_out";
  said: SaidWords;
  /**
   * One entry for every word of the sentence, in order. Saved choices use positions in this list; a reading ID always has the same words at the same positions.
   *
   * @minItems 1
   */
  words: [TimedWord | UntimedWord, ...(TimedWord | UntimedWord)[]];
  /**
   * Every place where the words said differ from the script, in order. Empty for a word-perfect reading.
   */
  differences: ReadingDifference[];
  /**
   * The sentence's first word was said as written.
   */
  reachesStart: boolean;
  /**
   * The sentence's last word was said as written.
   */
  reachesEnd: boolean;
  /**
   * Quiet stretches between words inside the reading where a clean cut is possible. Each holds at least one frame edge and lies outside every measured word.
   */
  quietGaps: QuietGap[];
}
/**
 * Words heard across the whole take, including words outside its sentence readings. Absent in earlier analyses.
 */
export interface SaidWords2 {
  /**
   * Position of the first of these words among all the words heard in the recording.
   */
  firstHeard: number;
  /**
   * The words actually said, one entry for each heard word.
   *
   * @minItems 1
   */
  words: [string, ...string[]];
}
/**
 * One reading exactly as first published, with the script words it was matched to. For a saved choice whose reading is no longer in a recording's latest analysis.
 */
export interface PresenterReadingRecordV1 {
  analysisId: string;
  recordingId: string;
  takeId: string;
  sentence: ScriptSentence;
  reading: PublishedReading;
}
export interface AuthoringProjectDictionaryV1 {
  schemaVersion: "authoring-project-dictionary/v1";
  projectId: string;
  /**
   * @maxItems 5000
   */
  words: string[];
}
export interface AddProjectDictionaryWordV1 {
  word: string;
}
export interface ProjectDictionaryMutationV1 {
  projectId: string;
  word: string;
  changed: boolean;
}
