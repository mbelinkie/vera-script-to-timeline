import { transcriptResearchClipV2 } from "@vera/contracts/research-plain-clip";
import { expect, it } from "vitest";
import { presentationTimeBase } from "@vera/contracts/research-presentation-timing";
import { researchCandidate, researchId } from "../../contracts/test/issue-367-fixture.js";
import { projectYouTubePresentation } from "../src/youtube-presentation-projection.js";
import { presentationSeedCatalog, presentationSeedClock, presentationSeedDocument, presentationSeedPorts } from "./youtube-presentation-seed-fixture.js";

it("synthetic presentation seed is deterministic, eligible and restricted to its exact occurrence", async () => {
  const candidate = researchCandidate();
  // Unit-level binding; the isolated browser host builds and verifies the real
  // corresponding media package with makeResearchBindingProofMedia.
  const binding = { clipId: candidate.id, clipVersion: candidate.version, mediaReferenceId: researchId(168309),
    loggedStartFrame: 0, loggedEndFrame: 8 };
  const document = presentationSeedDocument(binding);
  expect(presentationSeedDocument(binding)).toEqual(document);
  const row = document.activeDraft.blocks.find(b => b.type === "visual_only")!;
  expect(row.payload.youtubePresentation).toBeUndefined();
  const { payloadId } = row.payload;
  const catalog = presentationSeedCatalog();
  expect(await catalog.projects()).toEqual([{ id: candidate.projectId, name: "Synthetic Research" }]);
  expect(await catalog.clip(candidate.projectId, candidate.id)).toEqual(candidate);
  const clock = { ...presentationSeedClock, mediaSha256: "a".repeat(64) };
  const transcript = await catalog.matchedCutTranscript!(transcriptResearchClipV2(row.researchClip)!, clock);
  expect(transcript?.precision).toBe("word");
  if (transcript?.precision !== "word") throw new Error("expected matched acoustic word");
  expect(await catalog.matchedCutTranscript!(transcriptResearchClipV2(row.researchClip)!, { ...clock, trackVersion: 5 })).toBeNull();
  const offset = { numerator: -1, denominator: 2 };
  const full = presentationTimeBase(transcript.wordEvidence, offset, { startFrame: 0, durationFrames: 8 });
  const use = presentationTimeBase(transcript.wordEvidence, offset, row.visualOnlyTiming.selectedSourceRange!);
  const evidence = { timing: { status: "word" as const, sourceTrackRole: transcript.sourceTrackRole, sourceBasis: use },
    footage: { startSeconds: full.playerRange.start.numerator / full.playerRange.start.denominator,
      endSeconds: full.playerRange.end.numerator / full.playerRange.end.denominator } };
  const ports = presentationSeedPorts(document);
  const pins = await ports.youtubePresentationSelection(document, row.id, payloadId);
  expect(pins).toBeDefined();
  const head = { document, revision: 0, digest: "sha256:" + "0".repeat(64) };
  expect(projectYouTubePresentation(head, row.id, payloadId, evidence, pins)).toMatchObject({
    canEnable: true, captureStatus: "unavailable", saved: null, timeline: { words: [{ text: "Again" }] },
  });
  const other = structuredClone(document);
  other.projectId = researchId(168399);
  expect(await ports.youtubePresentationSelection(other, row.id, payloadId)).toBeUndefined();
  expect(await ports.youtubePresentationSelection(document, row.id, researchId(168398))).toBeUndefined();
  const signal = new AbortController().signal;
  expect(await ports.youtubePresentationCapture(other, row.id, payloadId, pins!.capture, signal)).toBeUndefined();
  expect(await ports.youtubePresentationCapture(document, row.id, payloadId,
    { ...pins!.capture, revisionId: researchId(168397) }, signal)).toBeUndefined();
  const raster = await ports.youtubePresentationCapture(document, row.id, payloadId, pins!.capture, signal);
  row.payload.youtubePresentation = { ...pins!, enabled: true, frames: [], groups: [] };
  expect(projectYouTubePresentation(head, row.id, payloadId, evidence, undefined, raster)).toMatchObject({
    canDisable: true, captureStatus: "ready", capture: { width: 1280, height: 2880 }, staticPreview: { crop: expect.any(Object) as object },
  });
});
