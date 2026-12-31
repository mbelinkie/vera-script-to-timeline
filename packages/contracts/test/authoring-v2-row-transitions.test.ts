import { describe, expect, it } from "vitest";
import type {
  ContentSlot, DirectionBlock, NarrationBlockV2, NarratedVisualPayloadV2,
  NoteDraftBlock, RowTransitionIntentV2, SectionBlock, VisualOnlyBlockV2,
} from "@vera/contracts/v2";
import {
  hasSavedRowTransitionV2, fullSoundTransitionReasonV2, qualifiedTransitionRowShapeV2, rowTransitionConflictsV2, rowTransitionDividerV2,
} from "../src/authoring-v2-row-transitions.js";
import { anchor, clipRow, docOf, id, rowOf } from "./support/helper-examples-v2.js";

const section = (n: number): SectionBlock => ({
  type: "section", id: id(n), orderKey: `a${n}`, title: "Next chapter", version: 1,
});
const direction = (n: number): DirectionBlock => ({
  type: "direction", id: id(n), orderKey: `a${n}`, text: "Hold picture",
  buildBehavior: "timeline_marker", version: 1,
});
const note = (n: number): NoteDraftBlock => ({
  type: "note_draft", id: id(n), orderKey: `a${n}`, text: "Draft note", state: "excluded", version: 1,
});
function root(row: NarrationBlockV2): ContentSlot {
  const slot = row.primaryVisualSequence?.slots[0];
  if (slot?.kind !== "content") throw Error("Expected content fixture");
  return slot;
}
function visual(row: NarrationBlockV2): NarratedVisualPayloadV2 {
  const payload = root(row).payload;
  if (payload.kind !== "visual") throw Error("Expected clip fixture");
  return payload;
}
function wordless(n: number): VisualOnlyBlockV2 {
  return {
    type: "visual_only", id: id(n), orderKey: `a${n}`, version: 1,
    payload: {
      kind: "visual", payloadId: id(n * 100 + 92), pictureKind: "clip",
      source: { kind: "media_reference", mediaReferenceId: id(n * 100 + 93) },
      audioPolicy: "mute", framingPolicy: "contain",
    },
    visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 12, durationFrames: 72 } },
  };
}
function intent(n: number, from: string | undefined, to: string,
  state: RowTransitionIntentV2["state"] = "active"): RowTransitionIntentV2 {
  return {
    id: id(n), ...(from === undefined ? {} : { fromRowId: from }), toRowId: to,
    effect: "Cross Dissolve",
    settings: { durationFrames: 24, alignment: from === undefined ? "right" : "center" }, state,
  };
}

describe("direct row transition dividers", () => {
  it("crosses any number of sections but preserves row identity and direction", () => {
    const a = clipRow(10), b = wordless(40), c = rowOf("", 50);
    const headings = [section(20), section(30)];
    const blocks = docOf(section(5), a, ...headings, b, c, section(60)).activeDraft.blocks;
    const before = structuredClone(blocks);
    const divider = rowTransitionDividerV2(blocks, a.id, b.id);
    expect(divider).toEqual({ from: a, to: b });
    expect(divider?.from).toBe(a);
    expect(divider?.to).toBe(b);
    expect(rowTransitionDividerV2(blocks, b.id, c.id)).toEqual({ from: b, to: c });
    expect(rowTransitionDividerV2(blocks, undefined, a.id)).toEqual({ to: a });
    for (const [from, to] of [
      [a.id, c.id], [b.id, a.id], [a.id, a.id], [c.id, id(999)],
      [id(999), a.id], [a.id, id(999)], [headings[0]!.id, b.id], [a.id, headings[0]!.id],
    ] as const) expect(rowTransitionDividerV2(blocks, from, to)).toBeNull();
    expect(rowTransitionDividerV2(blocks, undefined, b.id)).toBeNull();
    expect(blocks).toEqual(before);
  });

  it("opening skips excluded narration, directions and notes; ordinary dividers skip only sections", () => {
    const excluded = { ...rowOf("Excluded", 10), state: "excluded" as const };
    const d = direction(20), n = note(30), b = wordless(40), c = clipRow(50);
    const blocks = docOf(section(5), excluded, d, n, section(35), b, c).activeDraft.blocks;
    const before = structuredClone(blocks);
    expect(rowTransitionDividerV2(blocks, undefined, b.id)).toEqual({ to: b });
    for (const row of [excluded, d, n, c]) {
      expect(rowTransitionDividerV2(blocks, undefined, row.id)).toBeNull();
    }
    expect(rowTransitionDividerV2(blocks, excluded.id, d.id)).toEqual({ from: excluded, to: d });
    expect(rowTransitionDividerV2(blocks, d.id, n.id)).toEqual({ from: d, to: n });
    expect(rowTransitionDividerV2(blocks, n.id, b.id)).toEqual({ from: n, to: b });
    expect(rowTransitionDividerV2(blocks, excluded.id, b.id)).toBeNull();
    expect(rowTransitionDividerV2(blocks, d.id, b.id)).toBeNull();
    expect(blocks).toEqual(before);
  });

  it("opening is the first active row, not the first qualified clip", () => {
    const ordinary = rowOf("Ordinary", 10), clip = clipRow(20);
    expect(rowTransitionDividerV2([ordinary, clip], undefined, ordinary.id)).toEqual({ to: ordinary });
    expect(rowTransitionDividerV2([ordinary, clip], undefined, clip.id)).toBeNull();
    expect(rowTransitionDividerV2([clip], undefined, clip.id)).toEqual({ to: clip });
    expect(rowTransitionDividerV2([clip], clip.id, clip.id)).toBeNull();
    expect(rowTransitionDividerV2([], undefined, clip.id)).toBeNull();
    expect(rowTransitionDividerV2([], clip.id, clip.id)).toBeNull();
    expect(rowTransitionDividerV2([section(5), direction(6), note(7)], undefined, clip.id)).toBeNull();
  });
});

describe("direct qualified transition row shape", () => {
  it("accepts single full-row muted clips in narration and wordless rows, not ordinary or empty rows", () => {
    const rows = [clipRow(10), wordless(20), rowOf("ordinary", 30), rowOf("", 40), direction(50), note(60)];
    const before = structuredClone(rows);
    expect(rows.map(qualifiedTransitionRowShapeV2)).toEqual([true, true, false, false, false, false]);
    expect(rows).toEqual(before);
  });

  const narrationCases: [string, (row: NarrationBlockV2) => void][] = [
    ["excluded", row => { row.state = "excluded"; }],
    ["plain direction", row => { row.plainDirection = true; }],
    ["overlay event", row => { row.overlayEvents = [{
      id: id(7000), payload: { ...visual(row), payloadId: id(7001), pictureKind: "image", sourceUsage: null },
      timing: { kind: "timed", start: { kind: "word", anchor: anchor(row, 0) },
        end: { kind: "word", anchor: anchor(row, 1) } }, version: 1,
    }]; }],
    ["absent sequence", row => { delete row.primaryVisualSequence; }],
    ["empty slots", row => { row.primaryVisualSequence!.slots = []; }],
    ["second content slot", row => { row.primaryVisualSequence!.slots.push({
      ...structuredClone(root(row)), id: id(7002), relation: { kind: "sequential" },
      boundaryBefore: { kind: "spoken_word", anchor: anchor(row, 1) },
    }); }],
    ["return rather than content", row => { row.primaryVisualSequence!.slots = [{
      kind: "return", id: id(7003), parentSlotId: root(row).id, inpoint: null, version: 1,
    }]; }],
    ["nonbase relation", row => { root(row).relation = { kind: "sequential" }; }],
    ["noninitial boundary", row => { root(row).boundaryBefore = { kind: "spoken_word", anchor: anchor(row, 1) }; }],
    ["complete logged clip policy", row => { root(row).playoutPolicy = "complete_logged_clip"; }],
    ["on camera payload", row => { root(row).payload = { kind: "on_camera", presenterChoiceId: null }; }],
    ["still picture", row => { visual(row).pictureKind = "image"; visual(row).sourceUsage = null; }],
    ["quiet clip", row => { visual(row).audioPolicy = "quiet"; }],
  ];
  // Some one-field variants are intentionally invalid documents; these isolate
  // the structural predicate, not the full document validator.
  it.each(narrationCases)("refuses narration with %s", (_name, change) => {
    const row = clipRow(10);
    expect(qualifiedTransitionRowShapeV2(row)).toBe(true);
    change(row);
    const before = structuredClone(row);
    expect(qualifiedTransitionRowShapeV2(row)).toBe(false);
    expect(row).toEqual(before);
  });

  const standaloneCases: [string, (row: VisualOnlyBlockV2) => void][] = [
    ["additional visual", row => { const second = wordless(20);
      row.additionalVisuals = [{ payload: second.payload, visualOnlyTiming: second.visualOnlyTiming }]; }],
    ["still picture", row => { row.payload.pictureKind = "image"; }],
    ["quiet audio", row => { row.payload.audioPolicy = "quiet"; }],
    ["full audio", row => { row.payload.audioPolicy = "full"; }],
    ["wall of text", row => { row.payload.pictureKind = "wall_of_text"; row.payload.source = { kind: "wall_of_text", text: "Chapter card" }; }],
  ];
  it.each(standaloneCases)("refuses wordless row with %s", (_name, change) => {
    const row = wordless(10);
    expect(qualifiedTransitionRowShapeV2(row)).toBe(true);
    change(row);
    const before = structuredClone(row);
    expect(qualifiedTransitionRowShapeV2(row)).toBe(false);
    expect(row).toEqual(before);
  });
});

describe("direct row transition conflicts", () => {
  const a = id(10), b = id(20), c = id(30), d = id(40);
  // Explicit expected results for each stored state, not a replica of the predicate.
  const matrix = [
    ["exact pair", a, b, true, true],
    ["reversed pair", b, a, true, false],
    ["shared outgoing", a, c, true, false],
    ["outgoing becomes incoming", c, a, true, false],
    ["incoming becomes outgoing", b, c, true, false],
    ["shared incoming", c, b, true, false],
    ["disjoint pair", c, d, false, false],
    ["opening into outgoing", undefined, a, false, false],
    ["opening into incoming", undefined, b, false, false],
    ["unrelated opening", undefined, c, false, false],
  ] as const;
  it.each(matrix)("%s: active versus reviewed pair", (_name, from, to, active, reviewed) => {
    const saved = [intent(9000, a, b), intent(9001, a, b, "needs_review")];
    const before = structuredClone(saved);
    expect(rowTransitionConflictsV2([saved[0]!], from, to)).toBe(active);
    expect(rowTransitionConflictsV2([saved[1]!], from, to)).toBe(reviewed);
    expect(saved).toEqual(before);
  });

  it.each(["active", "needs_review"] as const)("opening reservation in %s state permits adjacent dissolve", state => {
    const opening = [intent(9000, undefined, a, state)];
    const before = structuredClone(opening);
    expect(rowTransitionConflictsV2(opening, undefined, a)).toBe(true);
    expect(rowTransitionConflictsV2(opening, undefined, b)).toBe(false);
    expect(rowTransitionConflictsV2(opening, a, b)).toBe(false);
    expect(rowTransitionConflictsV2(opening, b, a)).toBe(false);
    expect(opening).toEqual(before);
  });

  it("finds a conflict anywhere in saved intents and permits unrelated requests", () => {
    const saved = [intent(9000, undefined, a), intent(9001, c, d, "needs_review"), intent(9002, a, b)];
    const before = structuredClone(saved);
    expect(rowTransitionConflictsV2([], a, b)).toBe(false);
    expect(rowTransitionConflictsV2(saved, b, c)).toBe(true);
    expect(rowTransitionConflictsV2(saved, c, d)).toBe(true);
    expect(rowTransitionConflictsV2(saved, d, c)).toBe(false);
    expect(saved).toEqual(before);
  });
});

it("protects both endpoints of saved transitions from a fresh audio default", () => {
  const a = wordless(10), b = wordless(20), c = wordless(30);
  const document = docOf(a, b, c);
  expect(hasSavedRowTransitionV2(document, a.id)).toBe(false);
  document.rowTransitions = [intent(99, a.id, b.id)];
  expect(hasSavedRowTransitionV2(document, a.id)).toBe(true);
  expect(hasSavedRowTransitionV2(document, b.id)).toBe(true);
  expect(hasSavedRowTransitionV2(document, c.id)).toBe(false);
});

it("explains Full standalone audio without weakening the muted transition rule", () => {
  const from = wordless(301), to = wordless(302);
  to.payload.audioPolicy = "full";
  expect(qualifiedTransitionRowShapeV2(to)).toBe(false);
  expect(fullSoundTransitionReasonV2({ from, to })).toBe("Switch this clip to No sound to add a transition.");
  to.payload.audioPolicy = "mute";
  expect(qualifiedTransitionRowShapeV2(to)).toBe(true);
  expect(fullSoundTransitionReasonV2({ from, to })).toBeUndefined();
});
