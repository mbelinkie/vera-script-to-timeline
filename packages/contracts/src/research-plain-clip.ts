/** The two forms of a placed Research clip: with transcript evidence, and without. */
import type { ResearchClipSnapshotV2, ResearchPlainClipSnapshotV2 } from "./generated/contracts-v2.js";

export type ResearchClipRecordV2 = ResearchClipSnapshotV2 | ResearchPlainClipSnapshotV2;

export function isPlainResearchClipV2(clip: ResearchClipRecordV2 | undefined): clip is ResearchPlainClipSnapshotV2 {
  return clip !== undefined && "transcriptEvidence" in clip;
}

/** The transcript form, or undefined: a plain clip never stands in for evidence. */
export function transcriptResearchClipV2(clip: ResearchClipRecordV2 | undefined): ResearchClipSnapshotV2 | undefined {
  return isPlainResearchClipV2(clip) ? undefined : clip;
}

export function researchClipTitleV2(clip: ResearchClipRecordV2): string {
  return isPlainResearchClipV2(clip) ? clip.title ?? clip.source.title ?? "Untitled clip" : clip.video.title;
}

/** Why a build stops here. Building from a local original is #194's work. */
export function plainResearchClipBuildRefusalV2(clip: ResearchPlainClipSnapshotV2): string {
  return `The clip "${researchClipTitleV2(clip)}" can't be built yet. ${clip.source.localFile
    ? "Its original is a file on someone's Mac, and builds can't use those files yet."
    : "It was placed without a transcript, and builds can't use clips like that yet."} Move it to the Stash to build the rest of the script.`;
}
