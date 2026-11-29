import { describe, expect, it } from "vitest";

import { findFootageReplacementTargetV2, replaceResearchClipV2 } from "../src/research-clip-replacement.js";
import { boundPrimaryFixture, researchCandidate, researchId, researchOccurrence } from "./issue-367-fixture.js";

const candidate = { ...researchCandidate(), id: researchId(886001), englishText: "Replacement" };
const binding = {
  clipId: candidate.id, clipVersion: candidate.version, mediaReferenceId: researchId(886002),
  loggedStartFrame: 0, loggedEndFrame: 6,
};
const rate = { numerator: 24000, denominator: 1001 };
const duration = { numerator: 1, denominator: 4 };

describe("replace the exact Research Footage occurrence", () => {
  it("keeps primary placement identity, anchors and the other picture", () => {
    const { doc, row, slot } = boundPrimaryFixture();
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing fixture slot");
    const target = { rowId: row.id, rowVersion: row.version, placementId: slot.id, payloadId: slot.payload.payloadId };
    const original = structuredClone(doc);
    const result = replaceResearchClipV2(doc, target, candidate, binding, rate, duration);
    expect(result?.ok, JSON.stringify(result?.diagnostics)).toBe(true);
    const changed = findFootageReplacementTargetV2(result!.document, { ...target, rowVersion: row.version + 1 });
    expect(changed).toMatchObject({
      kind: "anchored",
      slot: { id: slot.id, boundaryBefore: slot.boundaryBefore, relation: slot.relation },
      payload: { payloadId: slot.payload.payloadId, selectedSourceRange: { startFrame: 0, durationFrames: 6 },
        researchClip: { clipId: candidate.id }, frameBinding: binding },
      row: { tokens: row.tokens, text: row.text, unattachedVisuals: row.unattachedVisuals },
    });
    expect(result!.document.rowEditRevision).toBe((doc.rowEditRevision ?? 0) + 1);
    expect(doc).toEqual(original);
    expect(replaceResearchClipV2(doc, { ...target, rowVersion: row.version + 1 }, candidate, binding, rate, duration)).toBeNull();
    expect(replaceResearchClipV2(doc, target, candidate, { ...binding, loggedEndFrame: 5 }, rate, duration)).toBeNull();
  });

  it("keeps a wordless hold exact even when the source frame grid overshoots it", () => {
    const { doc } = boundPrimaryFixture();
    const row = researchOccurrence(887000, false);
    row.visualOnlyTiming.durationOverrideMs = 250;
    doc.activeDraft.blocks.push(row);
    const target = { rowId: row.id, rowVersion: row.version, placementId: row.id, payloadId: row.payload.payloadId };
    const result = replaceResearchClipV2(doc, target, candidate, binding, rate, duration);
    expect(result?.ok, JSON.stringify(result?.diagnostics)).toBe(true);
    expect(result!.document.activeDraft.blocks[0]).toEqual(doc.activeDraft.blocks[0]);
    expect(result!.document.activeDraft.blocks[1]).toMatchObject({
      id: row.id, orderKey: row.orderKey,
      visualOnlyTiming: { placementDuration: duration, selectedSourceRange: { startFrame: 0, durationFrames: 6 } },
    });
  });
});
