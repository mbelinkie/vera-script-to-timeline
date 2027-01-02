import { describe, expect, it } from "vitest";
import {
  attachVisualV2, derivedCoverageIdV2, emptyRowCoverageV2, isCoverageRefusalV2,
  normalizeCoverageV2, onCameraFramingV2, placedVisualsAsUnattachedV2,
  reconcileNarrationTextCoverageV2, redistributeCoverageV2, removeVisualV2,
  setOnCameraFramingV2, setOnCameraFramingRangeV2, setVisualRangeV2,
  type CoverageEditOutcomeV2, type CoverageRefusalV2,
} from "./authoring-v2-coverage.js";
import { validateScriptDocumentV2 } from "./authoring-v2-validation.js";
import type {
  ContentSlot, NarratedVisualPayloadV2, NarrationBlockV2, NarrationToken,
  ReturnSlot, ScriptDocumentV2, UnattachedVisualV2, WordInpointAnchor,
} from "./generated/contracts-v2.js";

type Slot = ContentSlot | ReturnSlot;
const id = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const camera = (framing?: "wide" | "tight"): ContentSlot["payload"] =>
  ({ kind: "on_camera", presenterChoiceId: null, ...(framing ? { framing } : {}) });
const picture = (n: number): NarratedVisualPayloadV2 => ({
  kind: "visual", payloadId: id(n), pictureKind: "image",
  source: { kind: "media_reference", mediaReferenceId: id(n + 10000) },
  sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
});
const waiting = (n: number): UnattachedVisualV2 =>
  ({ slotId: id(n), payload: picture(n + 100), version: 1 });

function words(values: string[], first = 1000): NarrationToken[] {
  let offset = 0;
  return values.map((value, i) => {
    const token = { id: id(first + i), value, startOffset: offset, endOffset: offset + value.length };
    offset += value.length + 1;
    return token;
  });
}

function withTokens(row: NarrationBlockV2, tokens: NarrationToken[]): NarrationBlockV2 {
  let offset = 0;
  return { ...row, text: tokens.map(t => t.value).join(" "), tokens: tokens.map(t => {
    const next = { ...t, startOffset: offset, endOffset: offset + t.value.length };
    offset += t.value.length + 1;
    return next;
  }) };
}

function anchor(row: NarrationBlockV2, at: number): WordInpointAnchor {
  const token = row.tokens[at]!;
  return { blockId: row.id, tokenId: token.id, affinity: "before", quotedWord: token.value, anchorVersion: 1 };
}

function content(row: NarrationBlockV2, n: number, payload: ContentSlot["payload"],
  at = 0, parent?: string): ContentSlot {
  return {
    id: id(n), kind: "content", payload,
    relation: parent ? { kind: "cutaway", parentSlotId: parent } : { kind: at === 0 ? "base" : "sequential" },
    boundaryBefore: at === 0 ? { kind: "row_start" } : { kind: "spoken_word", anchor: anchor(row, at) },
    playoutPolicy: "match_structural_interval", version: 1,
  };
}

function row(n = 10, tokens = words("one two three four five six seven eight".split(" "))): NarrationBlockV2 {
  const result = withTokens({
    id: id(n), type: "narration", orderKey: n === 10 ? "a0" : "a1", text: "", tokens: [],
    primaryVisualSequence: { id: id(n + 1), version: 1, slots: [] },
    overlayEvents: [], state: "active", timingPolicy: "narration_spine", notes: [], version: 1,
  }, tokens);
  result.primaryVisualSequence!.slots = [content(result, n + 2, camera())];
  return result;
}

function withSlots(r: NarrationBlockV2, slots: Slot[], unattachedVisuals = r.unattachedVisuals ?? []): NarrationBlockV2 {
  return { ...r, primaryVisualSequence: { ...r.primaryVisualSequence!, slots }, unattachedVisuals };
}

function valid(...rows: NarrationBlockV2[]): void {
  const doc: ScriptDocumentV2 = {
    schemaVersion: "script-document/v2", id: id(1), projectId: id(2), title: "Coverage examples",
    activeDraft: { blocks: rows, supportingItems: [] }, ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"a".repeat(64)}`,
  };
  const result = validateScriptDocumentV2(doc);
  expect(result.diagnostics).toEqual([]);
  expect(result.valid).toBe(true);
}

function success<T>(result: T | CoverageRefusalV2): T {
  if (isCoverageRefusalV2(result)) throw new Error(`${result.code}: ${result.message}`);
  return result;
}

function refused(result: unknown, code: string, entityId?: string): void {
  if (!isCoverageRefusalV2(result)) throw new Error(`Expected coverage refusal ${code}`);
  expect(result).toMatchObject({ code, ...(entityId ? { entityId } : {}) });
  expect(typeof result.message).toBe("string");
  expect(result.message.length).toBeGreaterThan(0);
}

function apply(r: NarrationBlockV2, result: CoverageEditOutcomeV2, attached?: string): NarrationBlockV2 {
  const next = withSlots(r, result.slots, [
    ...(r.unattachedVisuals ?? []).filter(item => item.slotId !== attached), ...result.unattached,
  ]);
  valid(next);
  return next;
}

const token = (r: NarrationBlockV2, index: number) => r.tokens[index]!.id;
const slots = (r: NarrationBlockV2) => r.primaryVisualSequence!.slots;

// Independent visible ownership oracle: each boundary changes the active slot;
// returns switch back to their named parent, not to a new payload.
function owners(r: NarrationBlockV2): string[] {
  const result = Array<string>(r.tokens.length).fill("");
  let start = 0;
  for (const slot of slots(r)) {
    const mark = slot.kind === "return" ? slot.inpoint :
      slot.boundaryBefore.kind === "spoken_word" ? slot.boundaryBefore.anchor : undefined;
    if (mark) start = r.tokens.findIndex(t => t.id === mark.tokenId);
    const owner = slot.kind === "return" ? slots(r).find(s => s.id === slot.parentSlotId)! : slot;
    const name = owner.kind === "content" && owner.payload.kind === "on_camera" ? "OC" : owner.id;
    result.fill(name, start);
  }
  return result;
}

describe("direct coverage edits", () => {
  it("attaches to words then removes the last visual, restoring the exact camera card", () => {
    const original = { ...row(), unattachedVisuals: [waiting(200)] };
    valid(original);
    const before = structuredClone(original);
    const attached = success(attachVisualV2(original, id(200), token(original, 2), token(original, 4)));
    const placed = apply(original, attached, id(200));
    expect(owners(placed)).toEqual(["OC", "OC", id(200), id(200), id(200), "OC", "OC", "OC"]);
    expect(slots(placed)[1]).toMatchObject({ id: id(200), relation: { kind: "cutaway", parentSlotId: id(12) }, payload: waiting(200).payload });
    expect(slots(placed)[2]).toMatchObject({ kind: "return", parentSlotId: id(12), inpoint: anchor(original, 5) });
    expect(attached.payloadIds).toEqual([waiting(200).payload.payloadId]);
    expect(attached.changedSlotIds).toContain(id(200));
    const removed = success(removeVisualV2(placed, id(200)));
    const restored = apply(placed, removed);
    expect(slots(restored)).toEqual(slots(original));
    expect(removed.payloadIds).toEqual([waiting(200).payload.payloadId]);
    expect(removed.changedSlotIds).toEqual(expect.arrayContaining([id(200), slots(placed)[2]!.id]));
    expect(original).toEqual(before);
  });

  it.each([[0, 1], [6, 7], [0, 7]])("attaches at row edges %i..%i", (start, end) => {
    const r = { ...row(), unattachedVisuals: [waiting(200)] };
    const result = apply(r, success(attachVisualV2(r, id(200), token(r, start), token(r, end))), id(200));
    expect(owners(result)).toEqual(r.tokens.map((_, i) => i >= start && i <= end ? id(200) : "OC"));
    expect(slots(result).some(s => s.kind === "return")).toBe(false);
  });

  it("ranges across preceding, engulfed and following visuals, keeping the displaced payload", () => {
    const r = row();
    const start = withSlots(r, [
      content(r, 200, picture(300)), content(r, 201, picture(301), 2),
      content(r, 202, picture(302), 4), content(r, 203, picture(303), 6),
    ]);
    valid(start);
    const result = success(setVisualRangeV2(start, id(203), token(start, 1), token(start, 4)));
    const next = apply(start, result);
    expect(owners(next)).toEqual([id(200), id(203), id(203), id(203), id(203), id(202), "OC", "OC"]);
    expect(result.unattached).toEqual([{ slotId: id(201), payload: picture(301), version: 1 }]);
    expect(slots(next)[0]).toEqual(slots(start)[0]);
    expect(result.payloadIds.sort()).toEqual([301, 302, 303].map(id).sort());
    expect(slots(next).find(s => s.id === id(202))).toMatchObject({ version: 2, boundaryBefore: { anchor: { tokenId: token(start, 5), anchorVersion: 2 } } });
    expect(normalizeCoverageV2(next)).toBeNull();
  });

  it("attaches inside a visual and removes its parent without losing the child", () => {
    const r = row();
    const original = withSlots(r, [content(r, 200, picture(300))], [waiting(201)]);
    const nested = apply(original, success(attachVisualV2(original, id(201), token(original, 2), token(original, 4))), id(201));
    expect(owners(nested)).toEqual([id(200), id(200), id(201), id(201), id(201), id(200), id(200), id(200)]);
    expect(slots(nested)[1]).toMatchObject({ relation: { kind: "cutaway", parentSlotId: id(200) } });
    const next = apply(nested, success(removeVisualV2(nested, id(200))));
    expect(owners(next)).toEqual(["OC", "OC", id(201), id(201), id(201), "OC", "OC", "OC"]);
    expect(slots(next).find(s => s.id === id(201))).toMatchObject({ payload: waiting(201).payload, relation: { kind: "sequential" } });
  });

  it("attaches a separate cutaway sequentially rather than making its parent return twice", () => {
    const r = row();
    const original = withSlots(r, [
      content(r, 200, picture(300)),
      content(r, 201, picture(301), 2, id(200)),
      { id: id(205), kind: "return", parentSlotId: id(200), inpoint: anchor(r, 4), version: 1 },
    ], [waiting(202)]);
    valid(original);
    const result = success(attachVisualV2(original, id(202), token(r, 6), token(r, 6)));
    const next = apply(original, result, id(202));
    expect(owners(next)).toEqual([id(200), id(200), id(201), id(201), id(200), id(200), id(202), "OC"]);
    expect(slots(next)[2]).toEqual(slots(original)[2]);
    expect(slots(next)[3]).toMatchObject({ id: id(202), relation: { kind: "sequential" }, payload: waiting(202).payload });
    expect(result.unattached).toEqual([]);
  });

  it("refuses spoken ranges on a wordless row without losing its waiting visual", () => {
    const r = row(10, []);
    const original = withSlots(r, [content(r, 200, picture(300))], [waiting(201)]);
    const before = structuredClone(original);
    refused(setVisualRangeV2(original, id(200), id(999), id(999)), "RANGE_OUTSIDE_ROW", id(200));
    refused(attachVisualV2(original, id(201), id(999), id(999)), "RANGE_OUTSIDE_ROW", id(201));
    const multiple = withSlots(r, [content(r, 200, picture(300)), content(r, 202, picture(302))]);
    refused(removeVisualV2(multiple, id(200)), "RANGE_SEQUENCE_UNRESOLVED", id(200));
    expect(original).toEqual(before);
  });

  it("reframes a camera passage and its return, leaving the visual intact", () => {
    const r = { ...row(), unattachedVisuals: [waiting(200)] };
    const placed = apply(r, success(attachVisualV2(r, id(200), token(r, 2), token(r, 4))), id(200));
    const outcome = success(setOnCameraFramingV2(placed, id(12), "tight"));
    const next = apply(placed, outcome);
    expect(slots(next)[0]).toMatchObject({ payload: camera("tight"), version: 2 });
    expect(slots(next).slice(1)).toEqual(slots(placed).slice(1));
    expect(outcome.changedSlotIds).toEqual([id(12)]);
    expect(outcome.payloadIds).toEqual([]);
    expect(owners(next)).toEqual(owners(placed));
    expect(normalizeCoverageV2(next)).toBeNull();
  });

  it("claims a default Wide passage and its return without changing their identities", () => {
    const r = { ...row(), unattachedVisuals: [waiting(200)] };
    const placed = apply(r, success(attachVisualV2(r, id(200), token(r, 2), token(r, 4))), id(200));
    const next = apply(placed, success(setOnCameraFramingV2(placed, id(12), "wide")));
    expect(slots(next)[0]).toMatchObject({ id: id(12), payload: camera("wide"), version: 2 });
    expect(slots(next).slice(1)).toEqual(slots(placed).slice(1));
    expect(owners(next)).toEqual(owners(placed));
    refused(setOnCameraFramingRangeV2(next, token(next, 0), token(next, 7), "tight", "vera"), "FRAMING_SET_BY_HAND");
    refused(setOnCameraFramingV2(next, id(12), "wide"), "FRAMING_UNCHANGED", id(12));
    expect(normalizeCoverageV2(next)).toBeNull();
  });

  it("claims a default Wide camera cutaway without moving its surrounding picture", () => {
    const r = row();
    const original = withSlots(r, [
      content(r, 200, picture(300)),
      content(r, 12, camera(), 2, id(200)),
      { id: id(205), kind: "return", parentSlotId: id(200), inpoint: anchor(r, 5), version: 1 },
    ]);
    valid(original);
    const next = apply(original, success(setOnCameraFramingV2(original, id(12), "wide")));
    expect(slots(next)[1]).toEqual({ ...slots(original)[1], payload: camera("wide"), version: 2 });
    expect(slots(next)[0]).toEqual(slots(original)[0]);
    expect(slots(next)[2]).toEqual(slots(original)[2]);
    refused(setOnCameraFramingRangeV2(next, token(next, 2), token(next, 4), "tight", "vera"), "FRAMING_SET_BY_HAND");
    refused(setOnCameraFramingV2(next, id(12), "wide"), "FRAMING_UNCHANGED", id(12));
  });

  it("removes a wordless picture and provides a deterministic empty camera", () => {
    const r = row(10, []);
    const original = withSlots(r, [content(r, 200, picture(300))]);
    valid(original);
    const next = apply(original, success(removeVisualV2(original, id(200))));
    expect(slots(next)).toEqual(emptyRowCoverageV2(r.primaryVisualSequence!.id));
    expect(normalizeCoverageV2(next)).toBeNull();
  });

  it("refuses missing, inappropriate, reversed and unchanged selections without mutation", () => {
    const r = row();
    const original = withSlots(r, [content(r, 200, picture(300)), content(r, 12, camera("wide"), 3)], [waiting(201)]);
    const before = structuredClone(original);
    const missing = { ...original };
    delete missing.primaryVisualSequence;
    const first = token(original, 0), last = token(original, 2);
    refused(setVisualRangeV2(missing, id(200), first, last), "PRIMARY_SEQUENCE_MISSING");
    refused(attachVisualV2(missing, id(201), first, last), "PRIMARY_SEQUENCE_MISSING");
    refused(removeVisualV2(missing, id(200)), "PRIMARY_SEQUENCE_MISSING");
    refused(setOnCameraFramingV2(missing, id(12), "tight"), "PRIMARY_SEQUENCE_MISSING");
    refused(setVisualRangeV2(original, id(999), first, last), "RANGE_SLOT_MISSING", id(999));
    refused(setVisualRangeV2(original, id(12), first, last), "ON_CAMERA_RANGE_DERIVED", id(12));
    refused(setVisualRangeV2(original, id(200), id(999), last), "RANGE_OUTSIDE_ROW", id(200));
    refused(setVisualRangeV2(original, id(200), last, first), "RANGE_REVERSED", id(200));
    refused(setVisualRangeV2(original, id(200), first, last), "RANGE_UNCHANGED", id(200));
    refused(attachVisualV2(original, id(999), first, last), "ATTACH_VISUAL_MISSING", id(999));
    refused(attachVisualV2(original, id(201), first, id(999)), "RANGE_OUTSIDE_ROW", id(201));
    refused(attachVisualV2(original, id(201), last, first), "RANGE_REVERSED", id(201));
    refused(removeVisualV2(original, id(12)), "VISUAL_SLOT_MISSING", id(12));
    refused(removeVisualV2(original, id(999)), "VISUAL_SLOT_MISSING", id(999));
    refused(setOnCameraFramingV2(original, id(200), "tight"), "FRAMING_SLOT_MISSING", id(200));
    refused(setOnCameraFramingV2(original, id(12), "wide"), "FRAMING_UNCHANGED", id(12));
    expect(original).toEqual(before);
  });

  it("refuses unresolved media-timed coverage rather than guessing its words", () => {
    const r = row();
    const timed = { ...content(r, 200, picture(300)), playoutPolicy: "complete_logged_clip" as const };
    const original = withSlots(r, [timed], [waiting(201)]);
    const before = structuredClone(original);
    refused(setVisualRangeV2(original, id(200), token(r, 1), token(r, 3)), "RANGE_SEQUENCE_UNRESOLVED", id(200));
    refused(attachVisualV2(original, id(201), token(r, 1), token(r, 3)), "RANGE_SEQUENCE_UNRESOLVED", id(200));
    refused(removeVisualV2(original, id(200)), "RANGE_SEQUENCE_UNRESOLVED", id(200));
    expect(normalizeCoverageV2(original)).toBeNull();
    expect(original).toEqual(before);
  });

  it("refuses a range that would force a parent to resume twice", () => {
    const r = row();
    const original = withSlots(r, [
      content(r, 200, picture(300)),
      content(r, 201, picture(301), 2, id(200)),
      content(r, 202, picture(302), 3, id(200)),
      { id: id(205), kind: "return", parentSlotId: id(200), inpoint: anchor(r, 5), version: 1 },
    ]);
    valid(original);
    const copy = structuredClone(original);
    refused(setVisualRangeV2(original, id(201), token(original, 1), token(original, 1)), "RANGE_RETURN_ORPHANED", id(200));
    expect(original).toEqual(copy);
  });

  it("normalizes neither a stale word anchor nor a missing return", () => {
    const r = row();
    const parent = content(r, 200, picture(300));
    const child = content(r, 201, picture(301), 2, id(200));
    const absentReturn = withSlots(r, [parent, child]);
    expect(normalizeCoverageV2(absentReturn)).toBeNull();
    refused(removeVisualV2(absentReturn, id(201)), "RANGE_SEQUENCE_UNRESOLVED", id(200));
    const stale = withSlots(r, [parent, {
      ...content(r, 202, picture(302), 3),
      boundaryBefore: { kind: "spoken_word", anchor: { ...anchor(r, 3), tokenId: id(999) } },
    }]);
    expect(normalizeCoverageV2(stale)).toBeNull();
    refused(setVisualRangeV2(stale, id(200), token(r, 1), token(r, 2)), "RANGE_SEQUENCE_UNRESOLVED", id(202));
  });
});

describe("coverage helpers", () => {
  it("distinguishes default and explicit framing from non-camera payloads", () => {
    expect(onCameraFramingV2(camera())).toBe("wide");
    expect(onCameraFramingV2(camera("wide"))).toBe("wide");
    expect(onCameraFramingV2(camera("tight"))).toBe("tight");
    expect(onCameraFramingV2(picture(300))).toBeNull();
  });

  it("recognizes refusals but not successful edits, arrays or null", () => {
    expect(isCoverageRefusalV2({ code: "X", message: "reason" })).toBe(true);
    for (const candidate of [null, undefined, 1, "X", [], {}, { code: "X" }, { message: "reason" }, { slots: [], unattached: [] }]) {
      expect(isCoverageRefusalV2(candidate)).toBe(false);
    }
  });

  it("derives stable UUIDs and a single valid base camera for empty rows", () => {
    expect(derivedCoverageIdV2("abc")).toBe("ba7816bf-8f01-5fea-8141-40de5dae2223");
    expect(derivedCoverageIdV2("abc")).not.toBe(derivedCoverageIdV2("abcd"));
    const r = row(10, []);
    const empty = emptyRowCoverageV2(r.primaryVisualSequence!.id);
    expect(empty).toEqual([{
      id: derivedCoverageIdV2(`${r.primaryVisualSequence!.id}:on_camera:empty`), kind: "content",
      relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: camera(), playoutPolicy: "match_structural_interval", version: 1,
    }]);
    valid(withSlots(r, empty));
  });

  it("normalizes adjacent camera cards, preferring authored framing, and is idempotent", () => {
    const r = row();
    const original = withSlots(r, [content(r, 12, camera()), content(r, 13, camera("tight"), 3)]);
    const normalized = normalizeCoverageV2(original);
    expect(normalized).not.toBeNull();
    const next = withSlots(original, normalized!);
    valid(next);
    expect(slots(next)).toHaveLength(1);
    expect(slots(next)[0]).toMatchObject({ id: id(13), relation: { kind: "base" }, payload: camera("tight"), version: 2 });
    expect(normalizeCoverageV2(next)).toBeNull();
    const missing = { ...r };
    delete missing.primaryVisualSequence;
    expect(normalizeCoverageV2(missing)).toBeNull();
  });

  it("extracts only placed media, preserving order, identity and payload", () => {
    const r = row();
    const original = withSlots(r, [
      content(r, 12, camera()), content(r, 200, picture(300), 1, id(12)),
      { id: id(205), kind: "return", parentSlotId: id(12), inpoint: anchor(r, 3), version: 1 },
      content(r, 201, picture(301), 5),
    ], [waiting(202)]);
    valid(original);
    expect(placedVisualsAsUnattachedV2(original)).toEqual([
      { slotId: id(200), payload: picture(300), version: 1 },
      { slotId: id(201), payload: picture(301), version: 1 },
    ]);
    const missing = { ...r };
    delete missing.primaryVisualSequence;
    expect(placedVisualsAsUnattachedV2(missing)).toEqual([]);
  });
});

function splice(r: NarrationBlockV2, at: number, count: number, additions: string[]): NarrationBlockV2 {
  const tokens = [...r.tokens];
  tokens.splice(at, count, ...words(additions, 5000));
  return withTokens(r, tokens);
}

function reconcile(before: NarrationBlockV2, after: NarrationBlockV2,
  reshaped = new Map<string, readonly string[]>()): NarrationBlockV2 {
  const outcome = success(reconcileNarrationTextCoverageV2(before, after, reshaped));
  const next = withSlots(after, outcome.slots, outcome.unattachedVisuals);
  valid(next);
  return next;
}

function rangedRow(): NarrationBlockV2 {
  const r = row();
  return withSlots(r, [
    content(r, 12, camera()), content(r, 200, picture(300), 2), content(r, 13, camera("tight"), 6),
  ]);
}

describe("reconcileNarrationTextCoverageV2", () => {
  // Each expected string is a word-by-word independent ownership inventory.
  // O is On Camera; V is the same visual, not just any picture.
  it.each([
    { label: "insert before", at: 1, count: 0, additions: ["new"], expected: "OOOVVVVOO" },
    { label: "delete before", at: 0, count: 1, additions: [], expected: "OVVVVOO" },
    { label: "replace before", at: 1, count: 1, additions: ["new", "word"], expected: "OOOVVVVOO" },
    { label: "insert inside", at: 4, count: 0, additions: ["new"], expected: "OOVVVVVOO" },
    { label: "delete inside", at: 4, count: 1, additions: [], expected: "OOVVVOO" },
    { label: "replace inside", at: 4, count: 1, additions: ["new", "word"], expected: "OOVVVVVOO" },
    { label: "insert after", at: 7, count: 0, additions: ["new"], expected: "OOVVVVOOO" },
    { label: "delete after", at: 7, count: 1, additions: [], expected: "OOVVVVO" },
    { label: "replace after", at: 7, count: 1, additions: ["new", "word"], expected: "OOVVVVOOO" },
  ])("$label a covered range", ({ at, count, additions, expected }) => {
    const original = rangedRow();
    const copy = structuredClone(original);
    valid(original);
    const next = reconcile(original, splice(original, at, count, additions));
    expect(owners(next)).toEqual([...expected].map(c => c === "V" ? id(200) : "OC"));
    expect(slots(next).find(s => s.id === id(200))).toMatchObject({
      payload: picture(300), boundaryBefore: { anchor: { tokenId: token(original, 2) } },
    });
    expect(slots(next).find(s => s.id === id(13))).toMatchObject({ payload: camera("tight") });
    expect(next.unattachedVisuals).toEqual([]);
    expect(original).toEqual(copy);
  });

  it("follows a reshaped first token, rather than another equal word", () => {
    const original = rangedRow();
    const after = splice(original, 2, 1, ["three", "again"]);
    const next = reconcile(original, after, new Map([[token(original, 2), [token(after, 2), token(after, 3)]]]));
    expect(owners(next)).toEqual([... "OOVVVVVOO"].map(c => c === "V" ? id(200) : "OC"));
    expect(slots(next).find(s => s.id === id(200))).toMatchObject({
      payload: picture(300), boundaryBefore: { anchor: { tokenId: token(after, 2), quotedWord: "three", anchorVersion: 2 } },
    });
  });

  it("retains a visual whose start disappeared for explicit reattachment, preserving existing waiting pictures", () => {
    const original = { ...rangedRow(), unattachedVisuals: [waiting(201)] };
    valid(original);
    const next = reconcile(original, splice(original, 2, 1, []));
    expect(owners(next)).toEqual(Array(7).fill("OC"));
    expect(next.unattachedVisuals).toEqual([waiting(201), { slotId: id(200), payload: picture(300), version: 1 }]);
    expect(slots(next)).toHaveLength(1);
    expect(slots(next)[0]).toMatchObject({ payload: camera("tight") });
  });

  it("keeps a single picture through clearing all words and giving the row narration again", () => {
    const r = row();
    const original = withSlots(r, [content(r, 200, picture(300))]);
    const cleared = reconcile(original, withTokens(original, []));
    expect(slots(cleared)).toEqual(slots(original));
    const next = reconcile(cleared, withTokens(cleared, words(["new", "words"], 5000)));
    expect(owners(next)).toEqual([id(200), id(200)]);
    expect(slots(next)).toEqual(slots(original));
  });

  it("promotes the sole waiting picture when clearing all narration", () => {
    const original = { ...row(), unattachedVisuals: [waiting(200)] };
    const next = reconcile(original, withTokens(original, []));
    expect(slots(next)).toEqual([content(next, 200, waiting(200).payload)]);
    expect(next.unattachedVisuals).toEqual([]);
  });

  it("returns the same slots for unchanged spoken words", () => {
    const original = rangedRow();
    const next = success(reconcileNarrationTextCoverageV2(original, structuredClone(original), new Map()));
    expect(next.slots).toBe(slots(original));
    expect(next.unattachedVisuals).toEqual([]);
  });

  it("preserves the actual return cue when words change inside a cutaway over another visual", () => {
    const r = row();
    const original = withSlots(r, [
      content(r, 200, picture(300)), content(r, 201, picture(301), 2, id(200)),
      { id: id(205), kind: "return", parentSlotId: id(200), inpoint: anchor(r, 5), version: 1 },
    ]);
    valid(original);
    const after = splice(original, 3, 1, ["new", "word"]);
    const next = reconcile(original, after);
    expect(owners(next)).toEqual([id(200), id(200), id(201), id(201), id(201), id(201), id(200), id(200), id(200)]);
    expect(slots(next)[2]).toEqual(slots(original)[2]);
    expect(slots(next)[1]).toEqual(slots(original)[1]);
  });

  it("keeps newly inserted words immediately before a nested return with the cutaway", () => {
    const r = row();
    const original = withSlots(r, [
      content(r, 200, picture(300)), content(r, 201, picture(301), 2, id(200)),
      { id: id(205), kind: "return", parentSlotId: id(200), inpoint: anchor(r, 5), version: 1 },
    ]);
    valid(original);
    const next = reconcile(original, splice(original, 5, 0, ["new"]));
    expect(owners(next)).toEqual([id(200), id(200), id(201), id(201), id(201), id(201), id(200), id(200), id(200)]);
    expect(slots(next)[2]).toEqual(slots(original)[2]);
  });

  it("preserves an On Camera return across an insertion before the cutaway", () => {
    const r = { ...row(), unattachedVisuals: [waiting(200)] };
    const original = apply(r, success(attachVisualV2(r, id(200), token(r, 2), token(r, 4))), id(200));
    const next = reconcile(original, splice(original, 1, 0, ["new"]));
    expect(owners(next)).toEqual([... "OOOVVVOOO"].map(c => c === "V" ? id(200) : "OC"));
    expect(slots(next)[2]).toEqual(slots(original)[2]);
  });

  it("refuses sequence replacement, clearing multiple pictures, lost parent and lost return cue", () => {
    const r = row();
    const original = withSlots(r, [
      content(r, 12, camera()), content(r, 200, picture(300), 1),
      content(r, 201, picture(301), 3, id(200)),
      { id: id(205), kind: "return", parentSlotId: id(200), inpoint: anchor(r, 5), version: 1 },
    ]);
    valid(original);
    const copy = structuredClone(original);
    const missing = { ...original };
    delete missing.primaryVisualSequence;
    refused(reconcileNarrationTextCoverageV2(original, missing, new Map()), "PRIMARY_SEQUENCE_MISSING");
    refused(reconcileNarrationTextCoverageV2(original, { ...original, primaryVisualSequence: { ...original.primaryVisualSequence!, id: id(999) } }, new Map()), "PRIMARY_SEQUENCE_MISSING");
    refused(reconcileNarrationTextCoverageV2(original, withTokens(original, []), new Map()), "RANGE_SEQUENCE_UNRESOLVED");
    refused(reconcileNarrationTextCoverageV2(original, splice(original, 1, 1, []), new Map()), "RANGE_SEQUENCE_UNRESOLVED");
    refused(reconcileNarrationTextCoverageV2(original, splice(original, 5, 1, []), new Map()), "RANGE_SEQUENCE_UNRESOLVED", id(205));
    expect(original).toEqual(copy);
  });
});

function redistributed(sources: NarrationBlockV2[], targets: NarrationBlockV2[]): NarrationBlockV2[] {
  const result = success(redistributeCoverageV2(sources, targets));
  const next = targets.map((target, i) => result[i] ? withSlots(target, result[i]) : target);
  valid(...next);
  return next;
}

describe("redistributeCoverageV2", () => {
  it("splits a ranged visual with its first words, then joins without duplicating it", () => {
    const original = rangedRow();
    const copy = structuredClone(original);
    valid(original);
    const [left, right] = redistributed([original], [
      withTokens(original, original.tokens.slice(0, 4)),
      row(20, original.tokens.slice(4)),
    ]);
    expect(owners(left!)).toEqual(["OC", "OC", id(200), id(200)]);
    expect(owners(right!)).toEqual(["OC", "OC", "OC", "OC"]);
    expect(slots(right!)[0]).toMatchObject({ payload: camera("tight") });
    expect(slots(left!)[1]).toMatchObject({ id: id(200), payload: picture(300), boundaryBefore: { anchor: anchor(left!, 2) } });
    const [joined] = redistributed([left!, right!], [withTokens(left!, [...left!.tokens, ...right!.tokens])]);
    expect(owners(joined!)).toEqual(["OC", "OC", id(200), id(200), "OC", "OC", "OC", "OC"]);
    expect(slots(joined!).filter(s => s.kind === "content" && s.payload.kind === "visual")).toHaveLength(1);
    expect(original).toEqual(copy);
  });

  it("carries an explicit camera framing into both rows with distinct identities", () => {
    const r = row();
    const original = withSlots(r, [content(r, 12, camera("tight"))]);
    const [left, right] = redistributed([original], [
      withTokens(original, original.tokens.slice(0, 3)), row(20, original.tokens.slice(3)),
    ]);
    expect(slots(left!)[0]).toEqual(slots(original)[0]);
    expect(slots(right!)[0]).toMatchObject({
      id: derivedCoverageIdV2(`${right!.primaryVisualSequence!.id}:carried:${id(12)}`),
      payload: camera("tight"), relation: { kind: "base" },
    });
    expect(owners(left!)).toEqual(Array(3).fill("OC"));
    expect(owners(right!)).toEqual(Array(5).fill("OC"));
  });

  it("reanchors a cutaway in its new row as an independent picture", () => {
    const r = row();
    const original = withSlots(r, [
      content(r, 200, picture(300)), content(r, 201, picture(301), 2, id(200)),
      { id: id(205), kind: "return", parentSlotId: id(200), inpoint: anchor(r, 5), version: 1 },
    ]);
    const [left, right] = redistributed([original], [
      withTokens(original, original.tokens.slice(0, 2)), row(20, original.tokens.slice(2)),
    ]);
    expect(owners(left!)).toEqual([id(200), id(200)]);
    expect(owners(right!)).toEqual([id(201), id(201), id(201), "OC", "OC", "OC"]);
    expect(slots(right!)[0]).toMatchObject({ id: id(201), relation: { kind: "base" }, boundaryBefore: { kind: "row_start" }, payload: picture(301), version: 2 });
  });

  it("preserves a previously wordless row and fills a newly empty target with its own camera", () => {
    const source = row();
    const empty = row(20, []);
    const stored = withSlots(empty, [content(empty, 200, picture(300))]);
    const targets = [withTokens(source, []), row(30, source.tokens)];
    const result = success(redistributeCoverageV2([source, stored], [...targets, stored]));
    expect(result[0]).toEqual(emptyRowCoverageV2(source.primaryVisualSequence!.id));
    expect(result[2]).toBeNull();
    const next = targets.map((r, i) => withSlots(r, result[i]!));
    // The helper's default order key is only unique for two rows; the third
    // target has an explicit later key in this three-row document.
    valid(...next, { ...stored, orderKey: "a2" });
  });

  it("returns null where sources have no sequence; refuses missing targets, lost words and unresolved sources", () => {
    const original = rangedRow();
    const missing = { ...original };
    delete missing.primaryVisualSequence;
    expect(redistributeCoverageV2([missing], [missing])).toEqual([null]);
    refused(redistributeCoverageV2([original], [missing]), "PRIMARY_SEQUENCE_MISSING", original.id);
    refused(redistributeCoverageV2([original], [withTokens(original, original.tokens.slice(3))]), "RANGE_OUTSIDE_ROW");
    const invalid = withSlots(original, [{ ...content(original, 200, picture(300)), playoutPolicy: "complete_logged_clip" }]);
    refused(redistributeCoverageV2([invalid], [original]), "RANGE_SEQUENCE_UNRESOLVED", id(200));
  });
});
