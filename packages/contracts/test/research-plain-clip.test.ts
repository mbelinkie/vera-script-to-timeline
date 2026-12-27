import { describe, expect, it } from "vitest";

import {
  deriveResearchClipOverlapUsageV2, findPrimaryResearchOwnerV2, hasTranscriptSnapshotV2, indexResearchClipUsageV2,
  listSavedResearchClipOccurrencesV2,
} from "../src/authoring-v2.js";
import { applyVisualSequenceEditV2 } from "../src/authoring-v2-edits.js";
import { applyRowEditV2, findYouTubePresentationOwnerV2 } from "../src/authoring-v2-rows.js";
import { validateScriptDocumentV2 } from "../src/authoring-v2-validation.js";
import type { ResearchPlainClipSnapshotV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "../src/generated/contracts-v2.js";
import { researchClipTitleV2 } from "../src/research-plain-clip.js";
import {
  plainLibraryClip, plainOccurrence, plainPlayerClip, researchCandidate, researchId, researchNestedNote, researchOccurrence,
} from "./issue-367-fixture.js";

function script(...blocks: ScriptDocumentV2["activeDraft"]["blocks"]): ScriptDocumentV2 {
  return {
    schemaVersion: "script-document/v2", id: researchId(1), projectId: researchId(2), title: "Plain clips",
    activeDraft: { blocks, supportingItems: [] }, ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"a".repeat(64)}`,
  };
}
const codes = (document: unknown) => validateScriptDocumentV2(document).diagnostics.map(({ code }) => code);
const binding = { clipId: researchId(710050), clipVersion: 2, mediaReferenceId: researchId(9), loggedStartFrame: 0, loggedEndFrame: 36 };

/** The same clip as a base visual, an overlay and a visual waiting for words. */
function narrated(clip: ResearchPlainClipSnapshotV2) {
  const note = researchNestedNote(720000);
  const slot = note.primaryVisualSequence!.slots[0]!;
  if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a base visual");
  slot.payload.researchClip = structuredClone(clip);
  note.overlayEvents[0]!.payload.researchClip = structuredClone(clip);
  note.unattachedVisuals = [{ slotId: researchId(720090), version: 1,
    payload: { ...structuredClone(slot.payload), payloadId: researchId(720091) } }];
  return { note, payloads: [slot.payload, note.overlayEvents[0]!.payload, note.unattachedVisuals[0]!.payload] };
}

describe("a Research clip without transcript evidence", () => {
  it("is valid in every placement, with or without a named source", () => {
    for (const clip of [plainLibraryClip(), plainPlayerClip()]) {
      expect(codes(script(plainOccurrence(720200, clip), narrated(clip).note))).toEqual([]);
    }
    expect(researchClipTitleV2(plainLibraryClip())).toBe("Boats leave");
    expect(researchClipTitleV2({ ...plainPlayerClip(), source: { ...plainPlayerClip().source, title: "Talk" } })).toBe("Talk");
    expect(researchClipTitleV2(plainPlayerClip())).toBe("Untitled clip");
  });

  it("refuses transcript fields, impossible times and mixed identities", () => {
    const clip = plainLibraryClip();
    for (const changed of [
      { ...clip, englishText: "Never" }, { ...clip, loggedSelection: {} }, { ...clip, transcriptEvidence: undefined },
      { ...clip, source: { ...clip.source, localFile: { sha256: "/Users/someone/reel.mov", byteSize: 1 } } },
    ]) expect(codes(JSON.parse(JSON.stringify(script(plainOccurrence(720300, changed as typeof clip)))))).not.toEqual([]);
    for (const changed of [
      { ...clip, endMs: clip.startMs }, { ...clip, source: { ...clip.source, youtubeVideoId: "synthetic" } },
      { ...plainPlayerClip(), source: { ...clip.source } },
    ]) expect(codes(script(plainOccurrence(720300, changed)))).toEqual(["RESEARCH_CLIP_INVALID"]);
  });

  it("cannot claim media frames in any placement", () => {
    const row = plainOccurrence(720400);
    const claims: VisualOnlyBlockV2[] = [
      { ...row, frameBinding: binding },
      { ...row, visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 1 } } },
      { ...row, payload: { ...row.payload, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: researchId(9) } } },
    ];
    for (const claim of claims) expect(codes(script(claim))).not.toEqual([]);
    const { payload, visualOnlyTiming, researchClip } = plainOccurrence(720450);
    const extra = { payload, visualOnlyTiming, researchClip: researchClip!, frameBinding: binding };
    expect(codes(script({ ...row, additionalVisuals: [extra] }))).not.toEqual([]);
    for (const index of [0, 1, 2]) {
      const { note, payloads } = narrated(plainLibraryClip());
      payloads[index]!.frameBinding = binding;
      expect(codes(script(note))).toContain("RESEARCH_CLIP_INVALID");
    }
  });

  it("counts each use, and never matches a transcript clip's source range", () => {
    const { note } = narrated(plainLibraryClip());
    const document = script(note, plainOccurrence(720500), researchOccurrence(720600, false));
    document.stash = [{ id: researchId(720700), rows: [plainOccurrence(720800)], supportingItems: [] }];
    const usage = indexResearchClipUsageV2(document).find(({ clipId }) => clipId === plainLibraryClip().clipId);
    expect(usage).toMatchObject({ scriptCount: 4, stashCount: 1 });
    expect(listSavedResearchClipOccurrencesV2(document).filter(hasTranscriptSnapshotV2)).toHaveLength(1);
    expect(deriveResearchClipOverlapUsageV2(document, researchCandidate()).script.count).toBe(1);
  });

  it("moves to the Stash unchanged and offers no YouTube page", () => {
    const row = plainOccurrence(720900);
    const document = script(row, researchOccurrence(721000, false));
    expect(findYouTubePresentationOwnerV2(document, row.id, row.payload.payloadId)).toBeUndefined();
    const { note, payloads } = narrated(plainLibraryClip());
    expect(findYouTubePresentationOwnerV2(script(note), note.id, payloads[0]!.payloadId)).toBeUndefined();
    expect(findPrimaryResearchOwnerV2(script(note), payloads[0]!.payloadId)?.payload.researchClip).toEqual(plainLibraryClip());
    // Dropping it for another type names the clip.
    const changed = applyVisualSequenceEditV2(script(note), 1, { kind: "change_visual_type", blockId: note.id,
      slotId: note.primaryVisualSequence!.slots[0]!.id, to: { type: "still_image" } });
    expect(JSON.stringify(changed)).toContain('Research clip \\"Boats leave\\" was dropped');
    const stashed = applyRowEditV2(document, 0, { kind: "stash_rows", rowIds: [row.id], bundleId: researchId(721100) });
    if (!stashed.ok) throw new Error(JSON.stringify(stashed.diagnostics));
    expect(stashed.document.stash![0]!.rows[0]).toMatchObject({ researchClip: plainLibraryClip() });
    expect(codes(stashed.document)).toEqual([]);
  });
});
