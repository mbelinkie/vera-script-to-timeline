import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { snapshotResearchCandidateV2 } from "../src/authoring-v2-research-snapshot.js";
import { validateScriptDocumentV2 } from "../src/authoring-v2.js";
import type { ScriptDocumentV2, VisualOnlyBlockV2 } from "../src/generated/contracts-v2.js";
import { isTimedVersionV2, takeUpTimedVersionV2 } from "../src/research-timed-version.js";
import { researchCandidate, researchId, researchOccurrence } from "./issue-367-fixture.js";

const saved = snapshotResearchCandidateV2(researchCandidate());
const timed = (selection: object = {}, clip: object = {}) => {
  const base = researchCandidate();
  return snapshotResearchCandidateV2({ ...base, version: 4, ...clip, selection: { ...base.selection, trackId: researchId(720001),
    transcriptVersion: 5, firstTokenId: researchId(720002), lastTokenId: researchId(720003), timingPrecision: "word", ...selection } });
};
/** The same clip logged without padding: only these edges follow the timed words. */
const bare = snapshotResearchCandidateV2({ ...researchCandidate(), selection: { ...researchCandidate().selection,
  exportStartMs: 1000, exportEndMs: 4000 } });
const moved = { transcriptStartMs: 1100, transcriptEndMs: 3900, exportStartMs: 1100, exportEndMs: 3900 };
const cut = (frames: [number, number], sameFrameRate = true) => ({ sameFrameRate, binding: { clipId: saved.clipId, clipVersion: 4,
  mediaReferenceId: researchId(720004), loggedStartFrame: frames[0], loggedEndFrame: frames[1] } });
const seed = JSON.parse(await readFile(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json",
  import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
function script(change: (row: VisualOnlyBlockV2) => void = () => undefined) {
  const document = structuredClone(seed.document), row = researchOccurrence(730000);
  change(row);
  document.activeDraft.blocks = [row];
  return { document, id: row.id };
}
const row = (document: ScriptDocumentV2 | null) => document!.activeDraft.blocks[0] as VisualOnlyBlockV2;
const whole = (use: VisualOnlyBlockV2) => { use.researchClip = bare; use.visualOnlyTiming.selectedSourceRange = { startFrame: 12, durationFrames: 96 }; };

describe("a Research version that only timed the words", () => {
  it("is the next version, with the same words on a newer transcript", () => {
    expect(isTimedVersionV2(saved, timed())).toBe(true);
    expect(isTimedVersionV2(bare, timed(moved))).toBe(true);
    // A padded edge never follows the words, and no edge moves anywhere else.
    expect(isTimedVersionV2(saved, timed(moved))).toBe(false);
    expect(isTimedVersionV2(bare, timed({ ...moved, exportStartMs: 1050 }))).toBe(false);
    // Timing that found only part of the words is still that version.
    expect(isTimedVersionV2(saved, timed({ timingPrecision: "cue" }))).toBe(true);
    for (const other of [timed({ text: "Other words" }), timed({ firstSegmentId: researchId(720009) }),
      timed({ trackId: saved.loggedSelection.trackId }), timed({ transcriptVersion: 4 }), timed({}, { version: 5 }),
      timed({}, { version: 3 }), timed({}, { englishText: "Edited" }), timed({}, { id: researchId(720010) })]) {
      expect(isTimedVersionV2(saved, other)).toBe(false);
    }
    expect(isTimedVersionV2(timed(), timed({ trackId: researchId(720011), transcriptVersion: 6 }, { version: 5 }))).toBe(false);
  });

  it("keeps a trim whose frames did not move, with the new cut", () => {
    const { document, id } = script(), original = structuredClone(document);
    const next = takeUpTimedVersionV2(document, id, timed(), cut([12, 108]));
    expect(validateScriptDocumentV2(next)).toMatchObject({ valid: true });
    expect(row(next)).toMatchObject({ researchClip: { clipVersion: 4 }, frameBinding: cut([12, 108]).binding,
      payload: { source: { mediaReferenceId: researchId(720004) } } });
    expect(row(next).visualOnlyTiming).toEqual(row(original).visualOnlyTiming);
    expect(row(next).version).toBe(row(original).version + 1);
    expect(document).toEqual(original);
  });

  it("leaves a trim to review when its frames moved or run at another rate", () => {
    const trimmed = script(use => { use.researchClip = bare; });
    expect(takeUpTimedVersionV2(trimmed.document, trimmed.id, timed(moved))).toBeNull();
    const { document, id } = script();
    for (const other of [cut([10, 106]), cut([12, 108], false)]) {
      expect(takeUpTimedVersionV2(document, id, timed(), other)).toBeNull();
    }
  });

  it("follows moved edges only for a whole clip with no length of its own", () => {
    const { document, id } = script(whole);
    expect(takeUpTimedVersionV2(document, id, timed(moved))).not.toBeNull();
    expect(row(takeUpTimedVersionV2(document, id, timed(moved), cut([12, 103]))).visualOnlyTiming.selectedSourceRange)
      .toEqual({ startFrame: 12, durationFrames: 91 });
    const held = script(use => { whole(use); use.visualOnlyTiming.placementDuration = { numerator: 4, denominator: 1 }; });
    expect(takeUpTimedVersionV2(held.document, held.id, timed(moved), cut([12, 103]))).toBeNull();
  });

  it("keeps a default YouTube page, and asks when it has authored moves", () => {
    const hash = "sha256:" + "a".repeat(64);
    const page = { enabled: true, capture: { captureId: researchId(720020), revisionId: researchId(720021), rasterDigest: hash },
      template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash }, frames: [], groups: [] };
    const { document, id } = script(use => { use.payload.youtubePresentation = page; });
    expect(row(takeUpTimedVersionV2(document, id, timed(), cut([12, 108]))).payload.youtubePresentation).toEqual(page);
    row(document).payload.youtubePresentation!.groups = [{} as never];
    expect(takeUpTimedVersionV2(document, id, timed(), cut([12, 108]))).toBeNull();
  });

  it("moves an unbound use's version alone, and nothing it cannot find", () => {
    const { document } = script(), unbound = researchOccurrence(730100, false);
    unbound.researchClip = bare;
    document.activeDraft.blocks = [unbound];
    const next = row(takeUpTimedVersionV2(document, unbound.id, timed(moved), cut([12, 103])));
    expect(next.researchClip).toMatchObject({ clipVersion: 4 });
    expect(next.frameBinding).toBeUndefined();
    expect(takeUpTimedVersionV2(document, researchId(720030), timed())).toBeNull();
  });
});
