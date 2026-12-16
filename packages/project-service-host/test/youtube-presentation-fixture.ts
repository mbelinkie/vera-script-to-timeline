import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createResearchClipOccurrenceV2 } from "@vera/contracts/authoring-v2";
import { presentationTimeBase, type ResearchPresentationTiming } from "@vera/contracts/research-presentation-timing";
import type { ResearchWordEvidence } from "@vera/contracts/research-clip-client";
import type { YouTubePresentationV2 } from "@vera/contracts/v2";
import { researchCandidate, researchId, researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import type { PresentationEvidence } from "../src/youtube-presentation-projection.js";

export const hash = "sha256:" + "a".repeat(64);
const q = (numerator: number, denominator = 1) => ({ numerator, denominator });
const wordEvidence: ResearchWordEvidence = {
  transcriptVersionId: "transcript-v4", trackId: researchId(710005), trackVersion: 4,
  firstFrame: q(2), frameDuration: q(1, 24), frameCount: 96,
  words: [2200, 3000, 4200, 5000].map((startMs, index) => ({
    tokenId: researchId(910100 + index), segmentId: researchId(710007), text: "repeat", startMs, endMs: startMs + 100,
  })),
};
const offset = q(-1, 2);
export const full = presentationTimeBase(wordEvidence, offset, { startFrame: 0, durationFrames: 96 });
export const timing: ResearchPresentationTiming = { status: "word", sourceTrackRole: "english_only",
  sourceBasis: presentationTimeBase(wordEvidence, offset, { startFrame: 24, durationFrames: 36 }) };
export const evidence: PresentationEvidence = { timing, footage: {
  startSeconds: full.playerRange.start.numerator / full.playerRange.start.denominator,
  endSeconds: full.playerRange.end.numerator / full.playerRange.end.denominator,
} };
export const anchor = (index: number) => {
  const hold = full.holds[index]!;
  return { ref: hold.ref, text: hold.text, ordinal: index };
};
export function pins() {
  return { capture: { captureId: researchId(990001), revisionId: researchId(990002), rasterDigest: hash },
    template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash } };
}
export function state(): YouTubePresentationV2 {
  return { ...pins(), enabled: true,
    frames: [
      { id: researchId(990003), first: anchor(0), last: anchor(1), crop: { x: 0, y: 0, width: 640 }, outgoing: "ease" },
      { id: researchId(990004), first: anchor(3), last: anchor(3), crop: { x: 0, y: 300, width: 640 }, outgoing: "cut" },
    ],
    groups: [{ id: researchId(990005), on: anchor(1), off: anchor(2), fadeInSeconds: 0.3, fadeOutSeconds: 0.3,
      boxes: [{ id: researchId(990006), x: 10, y: 20, width: 50, height: 60 },
        { id: researchId(990007), x: 100, y: 200, width: 80, height: 90 }] }],
  };
}
export function fixture() {
  const doc = researchStashFixture().doc;
  const row = createResearchClipOccurrenceV2({
    rowId: researchId(990100), payloadId: researchId(990101), orderKey: "clip-990100", candidate: researchCandidate(),
    frameBinding: { clipId: researchId(710001), clipVersion: 3, mediaReferenceId: researchId(710008),
      loggedStartFrame: 0, loggedEndFrame: 96 }, selectedRange: { startFrame: 24, endFrame: 60 },
  });
  row.payload.audioPolicy = "full";
  doc.activeDraft.blocks = [row];
  const head = { document: doc, revision: 4, digest: hash };
  const card = { kind: "visual_only", rowId: row.id, placementId: row.id, payloadId: row.payload.payloadId };
  return { head, row, card };
}

export function captureFixture() {
  // Actual encoded synthetic image, only in the test; the product does not
  // create a fallback or accept browser-supplied capture bytes.
  const { PNG } = createRequire(import.meta.url)("pngjs") as {
    PNG: { new(options: { width: number; height: number }): { data: Buffer };
      sync: { write(png: { data: Buffer }): Buffer } };
  };
  const image = new PNG({ width: 1280, height: 2880 });
  image.data.fill(255);
  const png = PNG.sync.write(image);
  const pin = { ...pins().capture, rasterDigest: "sha256:" + createHash("sha256").update(png).digest("hex") };
  return { pin, png };
}

