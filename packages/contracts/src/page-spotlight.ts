/** #169: time a page's saved highlight cues, or say in the writer's terms why they cannot be built. */
import { planSpotlightCues } from "./authoring-v2-spotlight-cues.js";
import { pagePlacementProblem } from "./authoring-v2-page.js";
import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import type {
  NarratedVisualPayloadV2, NarrationBlockV2, PageSpotlightInputV1, PageSpotlightV1, RationalRate, StandaloneVisualPayloadV2, TimelineEventV2,
} from "./generated/contracts-v2.js";
import { readPageRevision } from "./page-revision.js";
import { DEFAULT_FADE_SECONDS } from "./youtube-presentation-evaluator.js";

const FADE_MS = DEFAULT_FADE_SECONDS * 1000;

/** Rounded up like every compiled time: eight frames at 24 fps, as proved in Resolve. */
export const fadeFrames = ({ numerator, denominator }: RationalRate): number =>
  Math.ceil(FADE_MS * numerator / (1000 * denominator));

export interface PageSpotlightPlacement {
  payload: NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;
  projectId: string;
  row: NarrationBlockV2 | undefined;
  /** Each spoken word's program frame. */
  wordFrames: ReadonlyMap<string, number>;
  pictures: readonly Pick<TimelineEventV2, "recordRange" | "pictureTreatment">[];
  frameRate: RationalRate;
}

export function pageSpotlight(placement: PageSpotlightPlacement, input: PageSpotlightInputV1 | undefined): PageSpotlightV1 | string {
  const { payload, row, pictures } = placement;
  const picture = pictures[0];
  if (!picture || pictures.length !== 1 || !row)
    return "A page with highlight cues must be one uninterrupted shot over its own narration.";
  if (picture.pictureTreatment && "background" in picture.pictureTreatment)
    return "Highlights can't be built on a page with a colored background. Use black for this project's images.";
  const { recordRange } = picture;
  const { source, pageCues: cues = [] } = payload;
  if (!input) return "The highlights for this page are not prepared. Prepare the page again.";
  const problem = pagePlacementProblem(payload, placement.projectId);
  if (problem) return problem;
  const revision = readPageRevision(input.revision);
  const { capture } = revision;
  if (source.kind !== "research_page_revision" || revision.pageId !== source.pageId || revision.sourceId !== source.sourceId ||
      revision.revision !== source.revision || revision.revisionHash !== source.revisionHash ||
      capture.captureId !== source.captureId || capture.rasterDigest !== source.rasterDigest ||
      capture.width !== source.width || capture.height !== source.height) {
    return "The prepared highlights are not from the page version saved in this script. Prepare the page again.";
  }
  const plan = planSpotlightCues({ row, startTokenIndex: 0, endTokenIndexExclusive: spokenTokensV2(row).length,
    groupIds: revision.groups.map(group => group.id), cues, fadeMs: FADE_MS });
  if (!plan.ok) return "A highlight cue on this page no longer matches its word or its highlight. Review the page's cues.";
  const timed: PageSpotlightV1["cues"] = [];
  for (const { cueId, anchor, on, off, state } of plan.transitions) {
    const at = placement.wordFrames.get(anchor.tokenId);
    if (at === undefined || at < recordRange.startFrame || at >= recordRange.endFrame) {
      return "A highlight cue falls on a word spoken while this page is not on screen. Move the cue.";
    }
    const groupIds = state.kind === "bright_groups" ? state.groupIds : [];
    if (groupIds.some(id => !revision.groups.find(group => group.id === id)!.regions.length)) {
      return "A cued highlight has nothing marked on this page version. Review the page's cues.";
    }
    // A saved change with no effect here is kept in the script but fades nothing.
    if (on.length || off.length) timed.push({ cueId, frame: at - recordRange.startFrame, groupIds });
  }
  return { version: 1, revisionHash: revision.revisionHash, appearance: { ...input.appearance },
    fadeFrames: fadeFrames(placement.frameRate), cues: timed };
}
