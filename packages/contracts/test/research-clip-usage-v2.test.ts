import { describe, expect, it } from "vitest";
import {
  deriveResearchClipOverlapUsageV2, indexResearchClipUsageV2, insertResearchClipBrowserV2,
  hasTranscriptSnapshotV2, listSavedResearchClipOccurrencesV2, resetResearchClipOccurrenceV2, savedResearchTrimEvidenceKeyV2,
  trimResearchClipOccurrenceV2, type ResearchSourceIntervalV2,
} from "../src/authoring-v2.js";
import { validateScriptDocumentV2 } from "../src/authoring-v2-validation.js";
import { createRowEditSessionV2 } from "../src/authoring-v2-rows.js";
import type { NarrationBlockV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import {
  boundPrimaryFixture, researchCandidate, researchClipAudioFixture, researchId, researchMirroredNote, researchNestedNote, researchNote,
  researchOccurrence, researchStashFixture,
} from "./issue-367-fixture.js";

const clipId = researchId(710001);
const projectId = researchId(710002);
const transcriptOccurrences = (document: ScriptDocumentV2) =>
  listSavedResearchClipOccurrencesV2(document).filter(hasTranscriptSnapshotV2);

function assertValid(document: ScriptDocumentV2): void {
  const checked = validateScriptDocumentV2(document);
  expect(checked.diagnostics.filter((item) => item.severity !== "warning")).toEqual([]);
}

/** Preserve token IDs for visual anchors while exercising authored-text excerpts. */
function setText(row: NarrationBlockV2, text: string): void {
  const oldTokens = row.tokens;
  row.text = text;
  row.tokens = [...text.matchAll(/\S+/gu)].map((match, index) => ({
    id: oldTokens[index]?.id ?? researchId(900000 + index),
    value: match[0],
    startOffset: match.index,
    endOffset: match.index + match[0].length,
    spoken: row.plainDirection !== true,
  }));
}

describe("Research clip usage derived from the saved document", () => {
  it.each([false, true])("counts a saved clip audio placement separately from picture (mixed=%s)", (mixed) => {
    const { doc, row, span, snapshot } = researchClipAudioFixture(970100);
    const picture = researchOccurrence(970200, false);
    if (mixed) doc.activeDraft.blocks.push(picture);
    const saved = JSON.parse(JSON.stringify(doc)) as ScriptDocumentV2;
    assertValid(saved);
    const before = structuredClone(saved);
    const pictureUses = transcriptOccurrences(saved);
    expect(pictureUses).toHaveLength(mixed ? 1 : 0);
    expect(indexResearchClipUsageV2(saved)).toEqual([{
      researchProjectId: snapshot.researchProjectId, clipId: snapshot.clipId,
      scriptCount: mixed ? 2 : 1, stashCount: 0, stashUses: [],
      scriptUses: [
        ...pictureUses.map((use) => use.location),
        { rowId: row.id, placementId: span.id, kind: "audio", rowExcerpt: "Look closer" },
      ],
    }]);
    expect(saved).toEqual(before);
  });

  it("counts browser-added gap and waiting placements separately from Stash-only occurrences", () => {
    const { doc } = researchStashFixture(false);
    const row = researchNote(764000);
    delete row.plainDirection;
    row.tokens.forEach((token) => { token.spoken = true; });
    doc.activeDraft.blocks = [row];
    const before = structuredClone(doc);
    const candidate = researchCandidate();
    const choose = (placement: Parameters<typeof insertResearchClipBrowserV2>[2]["placement"], expectedDocumentRevision: number) => ({
      placement, expectedDocumentRevision, researchProjectId: candidate.projectId,
      clipId: candidate.id, clipVersion: candidate.version,
    });
    const gap = insertResearchClipBrowserV2(doc, candidate, choose({
      kind: "gap", destination: { sectionId: null, afterRowId: row.id, beforeRowId: null },
    }, 0), (() => { let next = 764100; return () => researchId(next++); })());
    expect(gap.ok, JSON.stringify(gap.diagnostics)).toBe(true);
    const waiting = insertResearchClipBrowserV2(gap.document, candidate, choose({
      kind: "unattached", rowId: row.id, expectedRowVersion: row.version,
      expectedSequenceVersion: row.primaryVisualSequence!.version,
    }, 1), (() => { let next = 764200; return () => researchId(next++); })());
    expect(waiting.ok, JSON.stringify(waiting.diagnostics)).toBe(true);
    expect(indexResearchClipUsageV2(waiting.document)[0]).toMatchObject({
      clipId: candidate.id, researchProjectId: candidate.projectId,
      scriptCount: 2, stashCount: 1,
      scriptUses: [
        { rowId: row.id, placementId: researchId(764203), kind: "unattached" },
        { rowId: researchId(764100), placementId: researchId(764100), kind: "visual_only" },
      ],
    });
    expect(waiting.document.rowEditRevision).toBe(2);
    expect(doc).toEqual(before);
  });

  it("returns independent primary and overlay uses followed by one exact attached mirror", () => {
    const { doc, note } = researchStashFixture(false);
    const nested = researchNestedNote(760100);
    const mirrored = researchMirroredNote(760200, false);
    doc.activeDraft.blocks = [nested, mirrored];
    assertValid(doc);
    const before = structuredClone(doc);

    const [usage] = indexResearchClipUsageV2(doc);
    expect(usage).toMatchObject({ researchProjectId: projectId, clipId, scriptCount: 3, stashCount: 1 });
    expect(usage?.scriptUses).toEqual([
      { rowId: nested.id, placementId: nested.primaryVisualSequence!.slots[0]!.id,
        kind: "primary", rowExcerpt: "Look closer" },
      { rowId: nested.id, placementId: nested.overlayEvents[0]!.id,
        kind: "overlay", rowExcerpt: "Look closer" },
      { rowId: mirrored.id, placementId: mirrored.primaryVisualSequence!.slots[0]!.id,
        kind: "primary", rowExcerpt: "Look closer" },
    ]);
    expect(usage?.stashUses).toEqual([{
      rowId: note.id, placementId: note.attachedFootage!.clip.id,
      kind: "attached", rowExcerpt: "Look closer",
    }]);
    expect(doc).toEqual(before);
    expect(indexResearchClipUsageV2(doc)).toEqual([usage]);
  });

  it("collects each bound owner's own pin, media and selected range without changing identity locations", () => {
    const { doc, row, slot } = boundPrimaryFixture();
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing bound primary");
    const primary = slot.payload;
    const waiting = row.unattachedVisuals![0]!;
    waiting.payload.selectedSourceRange = { startFrame: 32, durationFrames: 12 };
    waiting.payload.sourceUsage = { sourceInFrame: 32 };
    const overlay = researchNestedNote(850100).overlayEvents[0]!;
    overlay.payload = {
      ...structuredClone(primary), payloadId: researchId(851010),
      selectedSourceRange: { startFrame: 44, durationFrames: 20 }, sourceUsage: { sourceInFrame: 44 },
    };
    row.overlayEvents = [overlay];

    const standalone = researchOccurrence(851100);
    const additional = researchOccurrence(851200);
    // Deliberately distinct pin and media, not merely a second copy of the base range.
    additional.researchClip!.clipVersion = 7;
    additional.frameBinding!.clipVersion = 7;
    additional.frameBinding!.mediaReferenceId = researchId(8512010);
    additional.payload.source = { kind: "media_reference", mediaReferenceId: researchId(8512010) };
    additional.visualOnlyTiming.selectedSourceRange = { startFrame: 52, durationFrames: 16 };
    standalone.additionalVisuals = [{
      payload: additional.payload, visualOnlyTiming: additional.visualOnlyTiming,
      researchClip: additional.researchClip!, frameBinding: additional.frameBinding!,
    }];

    const mirror = researchMirroredNote(851300);
    const mirrorSlot = mirror.primaryVisualSequence!.slots[0]!;
    if (mirrorSlot.kind !== "content" || mirrorSlot.payload.kind !== "visual") throw new Error("Missing bound mirror");
    const mirrorPayload = mirrorSlot.payload;
    // JSON property order and return provenance must not change canonical mirror equality.
    mirrorPayload.selectedSourceRange = { durationFrames: 36, startFrame: 24 };
    mirror.stashOrigin!.returnEligible = false;
    const parked = doc.stash?.[1]?.rows[0];
    if (parked?.type !== "narration" || !parked.attachedFootage) throw new Error("Missing parked owner");
    const attached = parked.attachedFootage.clip;
    attached.visualOnlyTiming.selectedSourceRange = { startFrame: 64, durationFrames: 8 };
    const unresolved = researchOccurrence(851400, false);
    doc.activeDraft.blocks = [standalone, row, mirror, unresolved];
    assertValid(doc);
    const before = structuredClone(doc);

    const occurrences = transcriptOccurrences(doc);
    const [usage] = indexResearchClipUsageV2(doc);
    expect(occurrences.map(({ surface, location }) => [surface, location.rowId, location.kind, location.placementId]))
      .toEqual([
        ["script", standalone.id, "visual_only", standalone.id],
        ["script", standalone.id, "visual_only", additional.payload.payloadId],
        ["script", row.id, "primary", slot.id],
        ["script", row.id, "overlay", overlay.id],
        ["script", row.id, "unattached", waiting.slotId],
        ["script", mirror.id, "primary", mirrorSlot.id],
        ["script", unresolved.id, "visual_only", unresolved.id],
        ["stash", parked.id, "attached", attached.id],
      ]);
    expect(occurrences.map(({ payloadId, pictureKind, snapshot, frameBinding, selectedSourceRange, mediaReferenceId }) =>
      ({ payloadId, pictureKind, snapshot, frameBinding, selectedSourceRange, mediaReferenceId })))
      .toEqual([
        ...[standalone, additional].map((owner) => ({
          payloadId: owner.payload.payloadId, pictureKind: "clip", snapshot: owner.researchClip,
          frameBinding: owner.frameBinding, selectedSourceRange: owner.visualOnlyTiming.selectedSourceRange,
          mediaReferenceId: owner.frameBinding!.mediaReferenceId,
        })),
        ...[primary, overlay.payload, waiting.payload, mirrorPayload].map((owner) => ({
          payloadId: owner.payloadId, pictureKind: "clip", snapshot: owner.researchClip,
          frameBinding: owner.frameBinding, selectedSourceRange: owner.selectedSourceRange,
          mediaReferenceId: owner.frameBinding!.mediaReferenceId,
        })),
        {
          payloadId: unresolved.payload.payloadId, pictureKind: "unresolved_visual", snapshot: unresolved.researchClip,
          frameBinding: undefined, selectedSourceRange: undefined, mediaReferenceId: undefined,
        },
        {
          payloadId: attached.payload.payloadId, pictureKind: "clip", snapshot: attached.researchClip,
          frameBinding: attached.frameBinding, selectedSourceRange: attached.visualOnlyTiming.selectedSourceRange,
          mediaReferenceId: attached.frameBinding!.mediaReferenceId,
        },
      ]);
    expect(usage?.scriptCount).toBe(7);
    expect(usage?.stashCount).toBe(1);
    expect(usage?.scriptUses).toEqual(occurrences.filter((item) => item.surface === "script").map((item) => item.location));
    expect(usage?.stashUses).toEqual(occurrences.filter((item) => item.surface === "stash").map((item) => item.location));
    expect(doc).toEqual(before);

    // Every bound ownership shape needs its own proof, even with identical pins.
    const candidate = revisedCandidate(2000, 3000);
    const evidence = new Map(occurrences.filter(item => item.selectedSourceRange !== undefined)
      .map((item, index) => [savedResearchTrimEvidenceKeyV2(doc, item),
        index % 2 === 0 ? interval(2100, 2200) : interval(3000, 3100)] as const));
    const saved = structuredClone({ doc, candidate, evidence });
    const overlap = deriveResearchClipOverlapUsageV2(doc, candidate, evidence);
    expect(overlap).toEqual({
      script: { count: 4, confirmedUses: [occurrences[0], occurrences[2], occurrences[4], occurrences[6]].map(item => item!.location) },
      stash: { count: 1, confirmedUses: [occurrences[7]!.location] },
    });
    for (const owner of occurrences.filter(item => item.selectedSourceRange !== undefined)) {
      const missing = new Map(evidence);
      missing.delete(savedResearchTrimEvidenceKeyV2(doc, owner));
      const result = deriveResearchClipOverlapUsageV2(doc, candidate, missing);
      expect(result[owner.surface].count).toBeNull();
      const other = owner.surface === "script" ? "stash" : "script";
      expect(result[other]).toEqual(overlap[other]);
      expect(result[owner.surface].confirmedUses).toEqual(
        overlap[owner.surface].confirmedUses.filter(use => use.placementId !== owner.location.placementId),
      );
    }
    expect({ doc, candidate, evidence }).toEqual(saved);

    // A changed bound primary range is independent of the attached owner.
    mirrorPayload.selectedSourceRange = { startFrame: 28, durationFrames: 20 };
    mirrorPayload.sourceUsage = { sourceInFrame: 28 };
    assertValid(doc);
    const independent = transcriptOccurrences(doc).filter((item) => item.location.rowId === mirror.id);
    expect(independent.map((item) => [item.location.kind, item.location.placementId, item.selectedSourceRange])).toEqual([
      ["primary", mirrorSlot.id, mirrorPayload.selectedSourceRange],
      ["attached", mirror.attachedFootage!.clip.id, mirror.attachedFootage!.clip.visualOnlyTiming.selectedSourceRange],
    ]);
    expect(indexResearchClipUsageV2(doc)[0]?.scriptCount).toBe(8);
    // The old exact-mirror key cannot prove the changed primary or the hidden attached owner.
    const changed = deriveResearchClipOverlapUsageV2(doc, candidate, evidence);
    expect(changed.script.count).toBeNull();
    expect(changed.script.confirmedUses).toEqual(overlap.script.confirmedUses);
    const separateProof = new Map(evidence);
    for (const owner of independent) {
      separateProof.set(savedResearchTrimEvidenceKeyV2(doc, owner), interval(2100, 2200));
    }
    const separate = deriveResearchClipOverlapUsageV2(doc, candidate, separateProof);
    expect(separate.script).toEqual({
      count: 6,
      confirmedUses: [
        occurrences[0]!.location, occurrences[2]!.location, occurrences[4]!.location,
        ...independent.map(owner => owner.location), occurrences[6]!.location,
      ],
    });
  });

  it("uses the first three and last five authored words, or the entire short row", () => {
    const { doc } = researchStashFixture(false);
    const long = researchNestedNote(760300);
    const short = researchMirroredNote(760400, false);
    setText(long, "Look closer café ☕ begins the vivid winding final coastal scene!");
    setText(short, "  Look   closer  ");
    doc.activeDraft.blocks = [long, short];
    const [usage] = indexResearchClipUsageV2(doc);
    expect(usage?.scriptUses.map((use) => use.rowExcerpt)).toEqual([
      "Look closer café … vivid winding final coastal scene!",
      "Look closer café … vivid winding final coastal scene!",
      "Look   closer",
    ]);
    // A footage-only row has no authored spoken words to excerpt.
    doc.activeDraft.blocks.push(researchOccurrence(760500, false));
    expect(indexResearchClipUsageV2(doc)[0]?.scriptUses.at(-1)?.rowExcerpt).toBe("");
  });

  it("counts standalone, unresolved and unattached visuals, even in an excluded row", () => {
    const { doc } = researchStashFixture(false);
    const standalone = researchOccurrence(761000, false);
    const excluded = researchNestedNote(761100);
    excluded.state = "excluded";
    const baseSlot = excluded.primaryVisualSequence!.slots[0]!;
    if (baseSlot.kind !== "content" || baseSlot.payload.kind !== "visual") throw new Error("Missing clip slot");
    const loose = structuredClone(baseSlot.payload);
    loose.payloadId = researchId(761200);
    excluded.unattachedVisuals = [{ slotId: researchId(761201), payload: loose, version: 1 }];
    doc.activeDraft.blocks = [standalone, excluded];
    assertValid(doc);

    const [usage] = indexResearchClipUsageV2(doc);
    expect(usage?.scriptCount).toBe(4);
    expect(usage?.scriptUses).toEqual([
      { rowId: standalone.id, placementId: standalone.id, kind: "visual_only", rowExcerpt: "" },
      { rowId: excluded.id, placementId: baseSlot.id, kind: "primary", rowExcerpt: "Look closer" },
      { rowId: excluded.id, placementId: excluded.overlayEvents[0]!.id,
        kind: "overlay", rowExcerpt: "Look closer" },
      { rowId: excluded.id, placementId: researchId(761201),
        kind: "unattached", rowExcerpt: "Look closer" },
    ]);
    expect(usage?.stashCount).toBe(1);
  });

  it("reports Stash-only clips as unused and optionally seeds truly unseen catalog clips", () => {
    const { doc, note } = researchStashFixture();
    const unseen = researchId(999999);
    assertValid(doc);
    const indexed = indexResearchClipUsageV2(doc, [
      { researchProjectId: projectId, clipId },
      { researchProjectId: projectId, clipId: unseen },
      { researchProjectId: projectId, clipId: unseen },
    ]);

    expect(indexed).toHaveLength(2);
    expect(indexed[0]).toMatchObject({ clipId, scriptCount: 0, stashCount: 1 });
    expect(indexed[0]?.stashUses[0]?.rowId).toBe(note.id);
    expect(indexed[1]).toEqual({
      researchProjectId: projectId, clipId: unseen,
      scriptCount: 0, scriptUses: [], stashCount: 0, stashUses: [],
    });
  });

  it("groups revisions and trims by (Research project, clip ID), not by clip version", () => {
    const { doc } = researchStashFixture(false);
    delete doc.stash;
    delete doc.stashOutline;
    const first = researchOccurrence(762000, false);
    const newer = researchOccurrence(762100, false);
    newer.researchClip!.clipVersion = 42;
    newer.researchClip!.video.title = "Retitled revision";
    newer.researchClip!.loggedSelection.text = "Revised transcript";
    const otherProject = researchOccurrence(762200, false);
    otherProject.researchClip!.researchProjectId = researchId(762300);
    doc.activeDraft.blocks = [first, newer, otherProject];
    assertValid(doc);

    const result = indexResearchClipUsageV2(doc);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ researchProjectId: projectId, clipId, scriptCount: 2 });
    expect(result[0]?.scriptUses.map((use) => use.rowId)).toEqual([first.id, newer.id]);
    expect(result[1]).toMatchObject({ researchProjectId: researchId(762300), clipId, scriptCount: 1 });
    expect(result[1]?.scriptUses[0]?.rowId).toBe(otherProject.id);
  });

  it("reads Stash's canonical mixed order including nested uses, not a second script", () => {
    const { doc, note } = researchStashFixture(false);
    const standalone = researchOccurrence(763000, false);
    const nested = researchNestedNote(763100);
    doc.stash!.push({ id: researchId(763200), rows: [standalone, nested], supportingItems: [] });
    doc.stashOutline = [
      { rowId: standalone.id, kind: "clip", parentRowId: null, sectionId: null },
      ...doc.stashOutline!,
      { rowId: nested.id, kind: "note", parentRowId: null, sectionId: null },
    ];
    assertValid(doc);

    const [usage] = indexResearchClipUsageV2(doc);
    expect(usage?.scriptCount).toBe(0);
    expect(usage?.stashCount).toBe(4);
    expect(usage?.stashUses.map((use) => [use.rowId, use.kind])).toEqual([
      [standalone.id, "visual_only"], [note.id, "attached"],
      [nested.id, "primary"], [nested.id, "overlay"],
    ]);
    const assertParkedOrder = (rowIds: string[]): void => {
      const occurrences = transcriptOccurrences(doc);
      expect(occurrences.map((item) => item.surface)).toEqual(["stash", "stash", "stash", "stash"]);
      expect(occurrences.map((item) => item.location.rowId)).toEqual(rowIds);
      expect(indexResearchClipUsageV2(doc)[0]?.stashUses).toEqual(occurrences.map((item) => item.location));
    };
    assertParkedOrder([standalone.id, note.id, nested.id, nested.id]);
    // For legacy/partial outlines, no saved row is silently lost or counted twice.
    doc.stashOutline = doc.stashOutline.filter((item) => item.rowId !== standalone.id);
    doc.stashOutline.push(doc.stashOutline[0]!);
    expect(indexResearchClipUsageV2(doc)[0]?.stashCount).toBe(4);
    assertParkedOrder([note.id, nested.id, nested.id, standalone.id]);
    delete doc.stashOutline;
    expect(indexResearchClipUsageV2(doc)[0]?.stashCount).toBe(4);
    assertParkedOrder([note.id, standalone.id, nested.id, nested.id]);
  });

  it("keeps near-mirrors distinct but counts an exact mirror once after provenance changes", () => {
    const { doc } = researchStashFixture(false);
    const owned = researchMirroredNote(764000, false);
    const independent = structuredClone(owned);
    independent.id = researchId(764100);
    independent.stashOrigin!.returnEligible = false;
    const different = researchMirroredNote(764200, false);
    const slot = different.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing mirror");
    slot.payload.sourceUsage = { sourceInFrame: 12 }; // No longer an exact mirror.
    doc.activeDraft.blocks = [owned, independent, different];

    const [usage] = indexResearchClipUsageV2(doc);
    expect(usage?.scriptCount).toBe(4); // 1 original mirror + 1 edited-origin mirror + 2 near-mirror
    expect(usage?.scriptUses.map((use) => use.kind)).toEqual([
      "primary", "primary", "primary", "attached",
    ]);
  });

  it("recomputes after a note copy and Undo, preserving its independent source-use count", () => {
    const { doc, note } = researchStashFixture(false);
    const before = indexResearchClipUsageV2(doc)[0]!;
    expect([before.scriptCount, before.stashCount]).toEqual([0, 1]);
    const session = createRowEditSessionV2(doc);
    const returned = session.apply({
      kind: "place_stash_rows", rowIds: [note.id],
      destination: { sectionId: null, afterRowId: null, beforeRowId: null },
    });
    expect(returned.ok, JSON.stringify(returned.diagnostics)).toBe(true);
    assertValid(returned.document);
    const moved = indexResearchClipUsageV2(returned.document)[0]!;
    expect([moved.scriptCount, moved.stashCount]).toEqual([1, 1]);
    const copyId = returned.document.activeDraft.blocks.find((row) =>
      row.type === "narration" && row.stashOrigin?.sourceNoteRowId === note.id)?.id;
    expect(copyId).toBeTruthy();
    expect(copyId).not.toBe(note.id);
    if (!copyId) throw new Error("Missing independent copy ID");
    expect(moved.scriptUses[0]?.rowId).toBe(copyId);
    expect(moved.stashUses[0]?.rowId).toBe(note.id);

    // A real authored edit clears Stash return eligibility, not the one-slot
    // mirror. It must not turn one saved footage placement into two uses.
    const editedRow = structuredClone(returned.document.activeDraft.blocks.find((row) => row.id === copyId));
    if (editedRow?.type !== "narration") throw new Error("Returned note missing");
    setText(editedRow, "Look closer now");
    const edited = session.apply({ kind: "edit_row", rowId: copyId, row: editedRow });
    expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);
    assertValid(edited.document);
    const savedEdit = edited.document.activeDraft.blocks.find((row) => row.id === copyId);
    if (savedEdit?.type !== "narration") throw new Error("Edited note missing");
    expect(savedEdit.stashOrigin?.returnEligible).toBe(false);
    expect(indexResearchClipUsageV2(edited.document)[0]).toMatchObject({ scriptCount: 1, stashCount: 1 });

    const undoEdit = session.undo();
    expect(undoEdit.ok, JSON.stringify(undoEdit.diagnostics)).toBe(true);
    expect(indexResearchClipUsageV2(undoEdit.document)[0]).toMatchObject({ scriptCount: 1, stashCount: 1 });

    const undone = session.undo();
    expect(undone.ok, JSON.stringify(undone.diagnostics)).toBe(true);
    assertValid(undone.document);
    expect(indexResearchClipUsageV2(undone.document)[0]).toMatchObject({
      researchProjectId: projectId, clipId, scriptCount: 0, stashCount: 1,
    });
    expect(indexResearchClipUsageV2(doc)).toEqual([before]);
  });
});


function revisedCandidate(start: number, end: number) {
  const candidate = researchCandidate();
  candidate.version += 1;
  candidate.selection = {
    ...candidate.selection, exportStartMs: start, exportEndMs: end,
    transcriptStartMs: start, transcriptEndMs: end,
  };
  return candidate;
}

function interval(start: number, end: number, denominator = 1000): ResearchSourceIntervalV2 {
  return { start: { numerator: start, denominator }, end: { numerator: end, denominator } };
}

function twoTrimmedUses() {
  const { doc } = researchStashFixture(false);
  doc.activeDraft.blocks = [researchOccurrence(910100), researchOccurrence(910200)];
  assertValid(doc);
  const uses = transcriptOccurrences(doc);
  const first = uses[0]!;
  const second = uses[1]!;
  const evidence = new Map([
    [savedResearchTrimEvidenceKeyV2(doc, first), interval(1500, 2500)],
    [savedResearchTrimEvidenceKeyV2(doc, second), interval(1000, 2000)],
  ]);
  return { doc, first, second, evidence };
}

describe("Research footage overlap on the original video clock", () => {
  it("counts partial overlap but not disjoint or touching ranges and retains identity usage", () => {
    const { doc, first, second, evidence } = twoTrimmedUses();
    expect(deriveResearchClipOverlapUsageV2(doc, revisedCandidate(2000, 3000), evidence)).toEqual({
      script: { count: 1, confirmedUses: [first.location] },
      stash: { count: 1, confirmedUses: indexResearchClipUsageV2(doc)[0]!.stashUses },
    });
    expect(deriveResearchClipOverlapUsageV2(doc, revisedCandidate(2500, 3000), evidence).script)
      .toEqual({ count: 0, confirmedUses: [] });
    expect(deriveResearchClipOverlapUsageV2(doc, revisedCandidate(500, 1000), evidence).script)
      .toEqual({ count: 0, confirmedUses: [] });
    expect(deriveResearchClipOverlapUsageV2(doc, revisedCandidate(5000, 6000), evidence))
      .toEqual({ script: { count: 0, confirmedUses: [] }, stash: { count: 0, confirmedUses: [] } });
    expect(indexResearchClipUsageV2(doc)[0]?.scriptUses).toEqual([first.location, second.location]);
  });

  it("keeps a confirmed lower bound without claiming an exact partial total in either order", () => {
    const { doc, first, second } = twoTrimmedUses();
    for (const owner of [first, second]) {
      const proof = new Map([[savedResearchTrimEvidenceKeyV2(doc, owner), interval(2100, 2300)]]);
      expect(deriveResearchClipOverlapUsageV2(doc, revisedCandidate(2000, 3000), proof)).toEqual({
        script: { count: null, confirmedUses: [owner.location] },
        stash: { count: 1, confirmedUses: indexResearchClipUsageV2(doc)[0]!.stashUses },
      });
    }
    // Even disjoint frozen requested bounds cannot prove a trimmed interval disjoint.
    expect(deriveResearchClipOverlapUsageV2(doc, revisedCandidate(9000, 10000)).script)
      .toEqual({ count: null, confirmedUses: [] });
  });

  it("counts fractional frames, including a positive sub-millisecond intersection", () => {
    const { doc, first, second } = twoTrimmedUses();
    const evidence = new Map([
      [savedResearchTrimEvidenceKeyV2(doc, first), interval(60059, 61060, 30000)],
      [savedResearchTrimEvidenceKeyV2(doc, second), interval(1, 2, 1)],
    ]);
    for (const end of [2002, 2036]) {
      expect(deriveResearchClipOverlapUsageV2(doc, revisedCandidate(2000, end), evidence).script)
        .toEqual({ count: 1, confirmedUses: [first.location] });
    }
    // The endpoints round to the same floating-point value but the rational interval is positive.
    const max = Number.MAX_SAFE_INTEGER;
    evidence.set(savedResearchTrimEvidenceKeyV2(doc, first), {
      start: { numerator: max - 2, denominator: max - 1 },
      end: { numerator: max - 1, denominator: max },
    });
    expect(deriveResearchClipOverlapUsageV2(doc, revisedCandidate(999, 1000), evidence).script)
      .toEqual({ count: 1, confirmedUses: [first.location] });
  });

  it.each(["projectId", "id", "catalogVideoId", "youtubeVideoId"] as const)(
    "skips a different %s before requiring trim proof", (field) => {
      const { doc } = twoTrimmedUses();
      const candidate = revisedCandidate(2000, 3000);
      if (field === "youtubeVideoId") candidate.video.youtubeVideoId = "different";
      else candidate[field] = researchId(990000);
      expect(deriveResearchClipOverlapUsageV2(doc, candidate)).toEqual({
        script: { count: 0, confirmedUses: [] }, stash: { count: 0, confirmedUses: [] },
      });
    },
  );

  it("does not propagate missing proof from a known different stored source video", () => {
    const { doc, first, second } = twoTrimmedUses();
    second.snapshot.video.youtubeVideoId = "different";
    const proof = new Map([[savedResearchTrimEvidenceKeyV2(doc, first), interval(2100, 2200)]]);
    expect(deriveResearchClipOverlapUsageV2(doc, revisedCandidate(2000, 3000), proof).script)
      .toEqual({ count: 1, confirmedUses: [first.location] });
    expect(indexResearchClipUsageV2(doc)[0]?.scriptCount).toBe(2);
  });

  it("uses frozen export padding for unresolved and reset uses, but not clear-out", () => {
    const { doc } = researchStashFixture(false);
    const unresolved = researchOccurrence(911100, false);
    const full = resetResearchClipOccurrenceV2(researchOccurrence(911200));
    const clearOut = trimResearchClipOccurrenceV2(researchOccurrence(911300), { edge: "clear_out" });
    doc.activeDraft.blocks = [unresolved, full, clearOut];
    assertValid(doc);
    const [a, b, c] = transcriptOccurrences(doc);
    const candidate = revisedCandidate(500, 600);
    expect(deriveResearchClipOverlapUsageV2(doc, candidate).script)
      .toEqual({ count: null, confirmedUses: [a!.location, b!.location] });
    const evidence = new Map([[savedResearchTrimEvidenceKeyV2(doc, c!), interval(1000, 2000)]]);
    expect(deriveResearchClipOverlapUsageV2(doc, candidate, evidence).script)
      .toEqual({ count: 2, confirmedUses: [a!.location, b!.location] });
    doc.activeDraft.blocks = [unresolved, full];
    expect(deriveResearchClipOverlapUsageV2(doc, revisedCandidate(4500, 5000)).script)
      .toEqual({ count: 0, confirmedUses: [] });
    expect(indexResearchClipUsageV2(doc)[0]?.scriptCount).toBe(2);
  });

  it("keeps script and Stash unknown independent and canonical Stash order", () => {
    const { doc, note, clip } = researchStashFixture();
    const second = researchNote(912000);
    second.attachedFootage = { clip: researchOccurrence(912100) };
    doc.stash?.push({ id: researchId(912200), rows: [second], supportingItems: [] });
    doc.stashOutline?.unshift({ rowId: second.id, kind: "note", parentRowId: null, sectionId: null });
    doc.activeDraft.blocks = [researchOccurrence(912300, false)];
    assertValid(doc);
    const parked = transcriptOccurrences(doc).filter(o => o.surface === "stash");
    expect(parked.map(o => o.location.rowId)).toEqual([second.id, note.id]);
    expect(parked[1]?.location.placementId).toBe(clip.id);
    const candidate = revisedCandidate(6000, 7000);
    const proof = new Map([[savedResearchTrimEvidenceKeyV2(doc, parked[1]!), interval(6100, 6200)]]);
    expect(deriveResearchClipOverlapUsageV2(doc, candidate, proof)).toEqual({
      script: { count: 0, confirmedUses: [] },
      stash: { count: null, confirmedUses: [parked[1]!.location] },
    });
    proof.set(savedResearchTrimEvidenceKeyV2(doc, parked[0]!), interval(6200, 6300));
    expect(deriveResearchClipOverlapUsageV2(doc, candidate, proof).stash)
      .toEqual({ count: 2, confirmedUses: parked.map(o => o.location) });
  });

  it("does not accept stale occurrence evidence after owner, pin, range or saved-head changes", () => {
    const { doc, first } = twoTrimmedUses();
    const proof = interval(2100, 2200);
    const candidate = revisedCandidate(2000, 3000);
    const original = savedResearchTrimEvidenceKeyV2(doc, first);
    const stale = [
      savedResearchTrimEvidenceKeyV2({ ...doc, id: researchId(999001) }, first),
      savedResearchTrimEvidenceKeyV2({ ...doc, liveHeadSequence: 1 }, first),
      savedResearchTrimEvidenceKeyV2({ ...doc, liveContentHash: "different" }, first),
      savedResearchTrimEvidenceKeyV2({ ...doc, rowEditRevision: 1 }, first),
      savedResearchTrimEvidenceKeyV2(doc, { ...first, surface: "stash" }),
      savedResearchTrimEvidenceKeyV2(doc, { ...first, location: { ...first.location, rowId: researchId(999002) } }),
      savedResearchTrimEvidenceKeyV2(doc, { ...first, location: { ...first.location, placementId: researchId(999003) } }),
      savedResearchTrimEvidenceKeyV2(doc, { ...first, payloadId: researchId(999004) }),
      savedResearchTrimEvidenceKeyV2(doc, { ...first, snapshot: { ...first.snapshot, clipVersion: 9 } }),
      savedResearchTrimEvidenceKeyV2(doc, { ...first, snapshot: { ...first.snapshot, catalogVideoId: researchId(999005) } }),
      savedResearchTrimEvidenceKeyV2(doc, { ...first, snapshot: { ...first.snapshot, researchProjectId: researchId(999006) } }),
      savedResearchTrimEvidenceKeyV2(doc, { ...first, snapshot: { ...first.snapshot, video: { ...first.snapshot.video, youtubeVideoId: "old" } } }),
      savedResearchTrimEvidenceKeyV2(doc, { ...first, mediaReferenceId: researchId(999007) }),
      savedResearchTrimEvidenceKeyV2(doc, { ...first, frameBinding: { ...first.frameBinding!, loggedStartFrame: 13 } }),
      savedResearchTrimEvidenceKeyV2(doc, { ...first, selectedSourceRange: { startFrame: 25, durationFrames: 35 } }),
    ];
    for (const key of stale) {
      expect(key).not.toBe(original);
      expect(deriveResearchClipOverlapUsageV2(doc, candidate, new Map([[key, proof]])).script)
        .toEqual({ count: null, confirmedUses: [] });
    }
    const row = doc.activeDraft.blocks[0];
    if (row?.type !== "visual_only") throw new Error("Missing trimmed row");
    doc.activeDraft.blocks[0] = trimResearchClipOccurrenceV2(row, { edge: "in", frame: 25 });
    expect(deriveResearchClipOverlapUsageV2(doc, candidate, new Map([[original, proof]])).script)
      .toEqual({ count: null, confirmedUses: [] });
  });

  it.each([
    interval(3, 2), interval(2, 2), interval(-1, 3), interval(1, 3, 0), interval(1, 3, -1),
    interval(1.5, 3), interval(1, 3, 1.5), interval(1, Infinity), interval(NaN, 3),
    interval(1, Number.MAX_SAFE_INTEGER + 1), interval(1, 3, Number.MAX_SAFE_INTEGER + 1),
    { start: { numerator: 1, denominator: 1 } } as ResearchSourceIntervalV2,
  ])("does not treat invalid proof as a definite non-overlap: %j", (bad) => {
    const { doc, first, second } = twoTrimmedUses();
    const evidence = new Map([
      [savedResearchTrimEvidenceKeyV2(doc, first), interval(2100, 2200)],
      [savedResearchTrimEvidenceKeyV2(doc, second), bad],
    ]);
    expect(deriveResearchClipOverlapUsageV2(doc, revisedCandidate(2000, 3000), evidence).script)
      .toEqual({ count: null, confirmedUses: [first.location] });
  });

  it("refuses invalid candidate intervals and cannot classify an invalid binding as full", () => {
    const { doc } = researchStashFixture(false);
    const row = resetResearchClipOccurrenceV2(researchOccurrence(913100));
    row.frameBinding!.clipVersion += 1;
    doc.activeDraft.blocks = [row];
    expect(deriveResearchClipOverlapUsageV2(doc, revisedCandidate(2000, 3000)).script)
      .toEqual({ count: null, confirmedUses: [] });
    for (const candidate of [revisedCandidate(2000, 2000), revisedCandidate(-1, 1000), revisedCandidate(1, Infinity)]) {
      expect(() => deriveResearchClipOverlapUsageV2(doc, candidate)).toThrow(RangeError);
    }
    const candidate = revisedCandidate(2000, 3000);
    candidate.id = "";
    expect(() => deriveResearchClipOverlapUsageV2(doc, candidate)).toThrow(RangeError);
  });
});
