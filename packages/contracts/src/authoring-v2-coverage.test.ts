import { describe, expect, it } from "vitest";
import {
  attachVisualV2, derivedCoverageIdV2, emptyRowCoverageV2, isCoverageRefusalV2,
  normalizeCoverageV2, onCameraFramingV2, placedVisualsAsUnattachedV2,
  reconcileNarrationTextCoverageV2, redistributeCoverageV2, removeVisualV2,
  setOnCameraFramingV2, setVisualRangeV2,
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
  expect(isCoverageRefusalV2(result)).toBe(true);
  expect(result).toMatchObject({ code, message: expect.any(String), ...(entityId ? { entityId } : {}) });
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
    const original = withSlots(r, [content(r, 200, picture(300)), content(r, 12, camera(), 3)], [waiting(201)]);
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
