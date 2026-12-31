import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  applyRowEditV2,
  applyVisualSequenceEditV2,
  createRowEditSessionV2,
  deserializeAuthoringDocumentV2,
  projectPrimarySequenceV2,
  serializeAuthoringDocumentV2,
  validateScriptDocumentV2,
  type VisualSequenceEditCommandV2,
} from "../src/authoring-v2.js";
import { normalizeCoverageV2 } from "../src/authoring-v2-coverage.js";
import { compileTimelineV2 } from "../src/compiler-core-v2.js";
import type { CompilerDependenciesV2, ContentSlot, NarrationBlockV2, ReturnSlot, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";

/**
 * TL#1963: one On Camera passage can be Wide, then Tight, then Wide.
 *
 * Rows are written one letter per word: W/T is explicit framing set by hand,
 * w/t is explicit framing VERA wrote out, "." is On Camera with no framing and
 * a digit is a picture. "shown" reads the same row back from the projection.
 */
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const id = (value: number): string => `00000000-0000-4000-8000-${value.toString(16).padStart(12, "0")}`;
const ROW = id(6);
const FRAMES_PER_WORD = 12;
type Slot = ContentSlot | ReturnSlot;

const cameraPayload = (letter: string): ContentSlot["payload"] => ({
  kind: "on_camera", presenterChoiceId: null,
  ...(letter === "." ? {} : { framing: letter.toLowerCase() === "w" ? "wide" as const : "tight" as const }),
  ...(letter === "w" || letter === "t" ? { framingBy: "vera" as const } : {}),
});
const letterOf = (payload: ContentSlot["payload"]): string => {
  if (payload.kind !== "on_camera") return "#";
  if (!payload.framing) return ".";
  const letter = payload.framing === "wide" ? "W" : "T";
  return payload.framingBy === "vera" ? letter.toLowerCase() : letter;
};

function documentOf(pattern: string, rowId = ROW, base = 0): ScriptDocumentV2 {
  let offset = 0;
  const tokens = [...pattern].map((_, index) => {
    const value = `word${index}`;
    const token = { id: id(1000 + base + index), value, startOffset: offset, endOffset: offset + value.length };
    offset += value.length + 1;
    return token;
  });
  const slots: Slot[] = [];
  [...pattern].forEach((letter, index) => {
    if (letter === pattern[index - 1]) return;
    const token = tokens[index]!;
    slots.push({
      id: id(100 + base + index), kind: "content", relation: { kind: index === 0 ? "base" : "sequential" },
      boundaryBefore: index === 0 ? { kind: "row_start" } : {
        kind: "spoken_word", anchor: { blockId: rowId, tokenId: token.id, affinity: "before", quotedWord: token.value, anchorVersion: 1 },
      },
      payload: /\d/u.test(letter) ? {
        kind: "visual", payloadId: id(500 + base + index), pictureKind: "intentional_placeholder",
        source: { kind: "intentional_placeholder", text: letter }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
      } : cameraPayload(letter),
      playoutPolicy: "match_structural_interval", version: 1,
    });
  });
  const row: NarrationBlockV2 = {
    type: "narration", id: rowId, orderKey: `a${base}`, text: tokens.map((token) => token.value).join(" "), tokens: [tokens[0]!, ...tokens.slice(1)],
    primaryVisualSequence: { id: id(9 + base), slots, version: 1 },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  };
  return {
    schemaVersion: "script-document/v2", id: id(1), projectId: id(2), title: "Passage framing",
    activeDraft: { blocks: [row], supportingItems: [] }, ideaOutline: [], extras: [], liveHeadSequence: 0,
    liveStateVector: "", liveContentHash: `sha256:${"a".repeat(64)}`,
  };
}

const rowIn = (doc: ScriptDocumentV2, index = 0): NarrationBlockV2 => doc.activeDraft.blocks[index] as NarrationBlockV2;
const slotsIn = (doc: ScriptDocumentV2, index = 0): Slot[] => rowIn(doc, index).primaryVisualSequence!.slots;

/** What is stored for each word, in the row notation above. */
function storedWords(doc: ScriptDocumentV2, index = 0): string {
  const slots = new Map(slotsIn(doc, index).flatMap((slot) => slot.kind === "content" ? [[slot.id, slot]] : []));
  return projectPrimarySequenceV2(doc).rows[index]!.tokens.map((token) => letterOf(slots.get(token.primarySlotId!)!.payload)).join("");
}

/** The cards the script page draws: "wide 0-3", "tight 3-5", "picture 5-6", "wide resumes 6-8". */
function cards(doc: ScriptDocumentV2, index = 0): string[] {
  return projectPrimarySequenceV2(doc).rows[index]!.cards.map((card) =>
    `${card.framing ?? "picture"}${card.compact ? " resumes" : ""} ${card.startTokenIndex}-${card.endTokenIndexExclusive}`);
}

function frame(doc: ScriptDocumentV2, first: number, last: number, framing: "wide" | "tight", framingBy?: "vera"): VisualSequenceEditCommandV2 {
  const { tokens } = rowIn(doc);
  return {
    kind: "set_on_camera_framing_range", blockId: ROW, startTokenId: tokens[first]!.id, endTokenId: tokens[last]!.id, framing,
    ...(framingBy ? { framingBy } : {}),
  };
}

function apply(doc: ScriptDocumentV2, command: VisualSequenceEditCommandV2): ScriptDocumentV2 {
  const before = JSON.stringify(doc);
  const result = applyVisualSequenceEditV2(doc, rowIn(doc).primaryVisualSequence!.version, command);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  expect(JSON.stringify(doc)).toBe(before);
  settled(result.document);
  return result.document;
}

function refusedWith(doc: ScriptDocumentV2, command: VisualSequenceEditCommandV2): string {
  const result = applyVisualSequenceEditV2(doc, rowIn(doc).primaryVisualSequence!.version, command);
  expect(result.ok).toBe(false);
  expect(result.document).toBe(doc);
  return result.diagnostics[0]!.code;
}

/** Valid, already canonical, and built exactly as the page shows it. */
function settled(doc: ScriptDocumentV2): void {
  expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
  expect(normalizeCoverageV2(rowIn(doc))).toBeNull();
  const shown = projectPrimarySequenceV2(doc).rows[0]!.cards.filter((card) => card.framing);
  const pieces = builtPieces(doc);
  // A return is the same slot playing on, so it is one event under the cutaway.
  for (const card of shown) {
    const at = card.startTokenIndex! * FRAMES_PER_WORD;
    expect(pieces.find((piece) => piece.start <= at && at < piece.end)?.framing).toBe(card.framing);
  }
}

function builtPieces(doc: ScriptDocumentV2): { framing: string; start: number; end: number }[] {
  const row = rowIn(doc);
  const deps = JSON.parse(readFileSync(`${repo}tests/data/authoring_v2/compiler-dependencies-v2.json`, "utf8")) as CompilerDependenciesV2;
  const half = (count: number) => count % 2 === 0 ? { numerator: count / 2, denominator: 1 } : { numerator: count, denominator: 2 };
  const map = deps.narrationTimingMaps[0]!;
  map.blockId = row.id;
  map.blockRevision = row.version;
  map.textHash = `sha256:${createHash("sha256").update(row.text, "utf8").digest("hex")}`;
  map.tokenizationVersion = "script-document/v2-frozen-tokens";
  const timed = row.tokens.map((token, index) => ({
    tokenId: token.id, startOffset: token.startOffset, endOffset: token.endOffset, quotedText: token.value,
    startTime: half(index), audibleEnd: half(index + 1), endBasis: "evidenced_audible_end" as const,
  }));
  map.tokens = [timed[0]!, ...timed.slice(1)];
  map.audio = {
    narrationAssetId: map.narrationAssetId, audioHash: map.audioHash, timingHash: map.timingHash, cacheAssetId: "a".repeat(64),
    locator: "Builds/narration/row.wav", durationSamples: row.tokens.length * 24_000, sampleRate: 48_000, channels: 1,
  };
  deps.document.textHash = map.textHash;
  deps.timeline.durationFrames = row.tokens.length * FRAMES_PER_WORD;
  deps.occurrenceResolutions = [];
  deps.preparedMedia = [];
  deps.authoringDefaults.presenterFraming = {
    wide: { zoomPercent: 100, centerX: 0.5, centerY: 0.5 }, tight: { zoomPercent: 240, centerX: 0.48, centerY: 0.27 },
  };
  deps.tracks.push(
    { id: "placeholder", kind: "video", index: 2, name: "Placeholder" }, { id: "presenter", kind: "video", index: 3, name: "Presenter" },
    { id: "markers", kind: "video", index: 4, name: "Markers" }, { id: "video-child", kind: "video", index: 5, name: "Cutaways" },
  );
  deps.roles.presenterTrackId = "presenter";
  deps.roles.placeholderTrackId = "placeholder";
  deps.roles.markerTrackId = "markers";
  deps.roles.childTrackIds = ["video-child"];
  const compiled = compileTimelineV2(doc, deps);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled).slice(0, 2000));
  return compiled.manifest.events.flatMap((event) =>
    event.kind === "placeholder" && event.pictureTreatment?.kind === "still" && event.pictureTreatment.composition.presenterCrop
      ? [{ framing: event.pictureTreatment.composition.presenterCrop.framing, start: event.recordRange.startFrame, end: event.recordRange.endFrame }]
      : []);
}

describe("TL#1963 Wide, Tight, Wide in one passage", () => {
  it.each(["......", "wwwwww"])("choosing Wide on a %s card saves a hand-set choice", (pattern) => {
    const doc = documentOf(pattern);
    const slotId = slotsIn(doc)[0]!.id;
    const command = { kind: "set_on_camera_framing" as const, blockId: ROW, slotId, framing: "wide" as const };
    const hand = apply(doc, command);
    expect(storedWords(hand)).toBe("WWWWWW");
    expect(cards(hand)).toEqual(cards(doc));
    expect(slotsIn(hand)[0]!.id).toBe(slotId);
    expect(refusedWith(hand, command)).toBe("FRAMING_UNCHANGED");
    const saved = serializeAuthoringDocumentV2(hand);
    const loaded = deserializeAuthoringDocumentV2(saved);
    if (!loaded.ok) throw new Error(JSON.stringify(loaded.diagnostics));
    expect(serializeAuthoringDocumentV2(loaded.document)).toBe(saved);
    expect(storedWords(loaded.document)).toBe("WWWWWW");
    expect(refusedWith(loaded.document, frame(loaded.document, 0, 5, "tight", "vera"))).toBe("FRAMING_SET_BY_HAND");
  });

  it("splits a passage nobody framed, marks the pieces around the choice as VERA's, and builds three matching pieces", () => {
    const doc = documentOf("..........");
    const split = apply(doc, frame(doc, 3, 5, "tight"));
    expect(storedWords(split)).toBe("wwwTTTwwww");
    expect(cards(split)).toEqual(["wide 0-3", "tight 3-6", "wide 6-10"]);
    expect(builtPieces(split)).toEqual([
      { framing: "wide", start: 0, end: 36 }, { framing: "tight", start: 36, end: 72 }, { framing: "wide", start: 72, end: 120 },
    ]);
    // The first piece keeps the passage's identity, so nothing pointing at the card is lost.
    expect(slotsIn(split)[0]!.id).toBe(slotsIn(doc)[0]!.id);
    expect(new Set(slotsIn(split).map((slot) => slot.id)).size).toBe(3);
  });

  it("counts framing saved before this field as set by hand and keeps it by hand on both sides of a split", () => {
    const doc = documentOf("WWWWWW");
    expect(storedWords(apply(doc, frame(doc, 2, 3, "tight")))).toBe("WWTTWW");
    for (const letter of ["W", "T"]) {
      const saved = documentOf(letter.repeat(6));
      expect(refusedWith(saved, frame(saved, 2, 3, letter === "W" ? "tight" : "wide", "vera"))).toBe("FRAMING_SET_BY_HAND");
    }
  });

  it("records VERA's own choice and lets VERA change only what nobody set by hand", () => {
    const doc = documentOf("......");
    const vera = apply(doc, frame(doc, 2, 3, "tight", "vera"));
    expect(storedWords(vera)).toBe("wwttww");
    expect(storedWords(apply(vera, frame(vera, 0, 5, "wide", "vera")))).toBe("wwwwww");
    // The same words chosen by hand are no longer VERA's to change.
    const hand = apply(vera, frame(vera, 2, 3, "tight"));
    expect(storedWords(hand)).toBe("wwTTww");
    expect(refusedWith(hand, frame(hand, 0, 5, "wide", "vera"))).toBe("FRAMING_SET_BY_HAND");
  });

  it("shows matching framing together while preserving who set each passage", () => {
    const doc = documentOf("wwTTww");
    const merged = apply(doc, frame(doc, 2, 3, "wide"));
    expect(storedWords(merged)).toBe("wwWWww");
    expect(slotsIn(merged)).toHaveLength(3);
    expect(cards(merged)).toEqual(["wide 0-6"]);
    const reframed = apply(merged, { kind: "set_on_camera_framing", blockId: ROW, slotId: slotsIn(merged)[0]!.id, framing: "tight" });
    expect(storedWords(reframed)).toBe("TTTTTT");
    expect(cards(reframed)).toEqual(["tight 0-6"]);
    const legacy = documentOf("wwWW..");
    expect(cards(legacy)).toEqual(["wide 0-6"]);
    expect(normalizeCoverageV2(rowIn(legacy))).toBeNull();
    expect(storedWords(legacy)).toBe("wwWW..");
  });

  it("changes the same saved framing from the card and from a run of words", () => {
    const doc = documentOf("......");
    const whole = { kind: "set_on_camera_framing" as const, blockId: ROW, slotId: slotsIn(doc)[0]!.id, framing: "tight" as const };
    expect(slotsIn(apply(doc, whole))).toEqual(slotsIn(apply(doc, frame(doc, 0, 5, "tight"))));
    const split = apply(doc, frame(doc, 2, 3, "tight"));
    // Wide on the middle card undoes the run's choice; Wide on a piece VERA wrote out makes it the writer's.
    const middle = slotsIn(split)[1]!.id;
    expect(storedWords(apply(split, { ...whole, slotId: middle, framing: "wide" }))).toBe("wwWWww");
    expect(storedWords(apply(split, { ...whole, slotId: slotsIn(split)[0]!.id, framing: "wide" }))).toBe("WWTTww");
    // An older unmerged row: the control changes the whole card it sits on.
    const older = documentOf("..TT");
    expect(cards(older)).toEqual(["tight 0-4"]);
    expect(storedWords(apply(older, { ...whole, slotId: slotsIn(older)[0]!.id, framing: "wide" }))).toBe("WWWW");
  });

  it.each([
    ["WW1TT", "WWWTT", ["wide 0-3", "tight 3-5"]],
    ["ww1TT", "wwwTT", ["wide 0-3", "tight 3-5"]],
    ["TT1WW", "TTTWW", ["tight 0-3", "wide 3-5"]],
    ["..1TT", "TTTTT", ["tight 0-5"]],
    ["TT1..", "TTTTT", ["tight 0-5"]],
    ["TT1TT", "TTTTT", ["tight 0-5"]],
    ["..1..", ".....", ["wide 0-5"]],
    ["1TTWW", "TTTWW", ["tight 0-3", "wide 3-5"]],
  ])("removing the visual from %s leaves %s", (before, after, shown) => {
    const doc = documentOf(before);
    const visual = slotsIn(doc).find((slot) => slot.kind === "content" && slot.payload.kind === "visual")!;
    const removed = apply(doc, { kind: "delete_slot", blockId: ROW, slotId: visual.id });
    expect(storedWords(removed)).toBe(after);
    expect(cards(removed)).toEqual(shown);
  });

  it("frames words on both sides of a visual, leaves the visual alone and keeps its return", () => {
    const doc = documentOf("........");
    const { tokens } = rowIn(doc);
    const covered = apply(doc, {
      kind: "add_visual_on_selection", blockId: ROW, slotId: id(401), payloadId: id(402),
      startTokenId: tokens[2]!.id, endTokenId: tokens[3]!.id, visualType: "onscreen_placeholder",
    });
    expect(slotsIn(covered).map((slot) => slot.kind)).toEqual(["content", "content", "return"]);
    // Splitting only the part after the visual keeps the visual a cutaway over the same shot.
    const after = apply(covered, frame(covered, 5, 6, "tight"));
    expect(storedWords(after)).toBe("ww##wTTw");
    expect(slotsIn(after).map((slot) => slot.kind)).toEqual(["content", "content", "return", "content", "content"]);
    expect(slotsIn(after)[1]).toEqual(slotsIn(covered)[1]);
    expect(cards(after)).toEqual(["wide 0-2", "picture 2-4", "wide resumes 4-5", "tight 5-7", "wide 7-8"]);
    const across = apply(covered, frame(covered, 1, 4, "tight"));
    expect(storedWords(across)).toBe("wT##Twww");
    expect(cards(across)).toEqual(["wide 0-1", "tight 1-2", "picture 2-4", "tight resumes 4-5", "wide 5-8"]);
    // Framing one side by hand does not claim the other side.
    expect(storedWords(apply(covered, frame(covered, 4, 7, "wide")))).toBe("..##WWWW");
  });

  it("refuses what it cannot do, naming the reason and changing nothing", () => {
    const doc = documentOf("..11TT");
    expect(refusedWith(doc, frame(doc, 2, 3, "tight"))).toBe("FRAMING_NO_CAMERA_WORDS");
    expect(refusedWith(doc, frame(doc, 4, 5, "tight"))).toBe("FRAMING_UNCHANGED");
    expect(refusedWith(doc, frame(doc, 0, 1, "wide", "vera"))).toBe("FRAMING_UNCHANGED");
    expect(refusedWith(doc, frame(doc, 5, 4, "wide"))).toBe("RANGE_REVERSED");
    expect(refusedWith(doc, { ...frame(doc, 0, 1, "tight"), endTokenId: id(9999) } as VisualSequenceEditCommandV2)).toBe("RANGE_OUTSIDE_ROW");
    expect(applyVisualSequenceEditV2(doc, 99, frame(doc, 0, 1, "tight")).diagnostics[0]!.code).toBe("SEQUENCE_VERSION_STALE");
  });

  it("undoes and redoes as one step and reloads byte-identical", () => {
    const doc = documentOf("........");
    const session = createRowEditSessionV2(doc);
    const split = session.applyVisualEdit(frame(doc, 2, 4, "tight"));
    expect(split.ok).toBe(true);
    expect(session.undoDepth).toBe(1);
    expect(rowIn(session.undo().document)).toEqual(rowIn(doc));
    expect(session.undoDepth).toBe(0);
    expect(rowIn(session.redo().document)).toEqual(rowIn(split.document));
    const saved = serializeAuthoringDocumentV2(split.document);
    const loaded = deserializeAuthoringDocumentV2(saved);
    if (!loaded.ok) throw new Error(JSON.stringify(loaded.diagnostics));
    const reloaded = loaded.document;
    expect(serializeAuthoringDocumentV2(reloaded)).toBe(saved);
    expect(storedWords(reloaded)).toBe("wwTTTwww");
    expect(cards(reloaded)).toEqual(cards(split.document));
  });

  it("carries each piece's framing and author through typing, a row split and the join back", () => {
    const start = documentOf("wwTTWW");
    const row = rowIn(start);
    const typed = applyRowEditV2(start, 0, {
      kind: "edit_narration_text", rowId: ROW, startOffset: row.tokens[2]!.startOffset, endOffset: row.tokens[2]!.startOffset,
      insertedText: "new ", editId: id(700),
    });
    expect(typed.ok, JSON.stringify(typed.diagnostics)).toBe(true);
    // A word typed at a cut belongs to the shot before it, as it does before a visual.
    expect(storedWords(typed.document)).toBe("wwwTTWW");
    const cut = applyRowEditV2(typed.document, typed.document.rowEditRevision!, {
      kind: "split_row", rowId: ROW, newRowId: id(701), at: { beforeTokenId: rowIn(typed.document).tokens[4]!.id },
    });
    expect(cut.ok, JSON.stringify(cut.diagnostics)).toBe(true);
    expect([storedWords(cut.document, 0), storedWords(cut.document, 1)]).toEqual(["wwwT", "TWW"]);
    const joined = applyRowEditV2(cut.document, cut.document.rowEditRevision!, {
      kind: "join_rows", rowId: id(701), direction: "previous", words: null,
    });
    expect(joined.ok, JSON.stringify(joined.diagnostics)).toBe(true);
    expect(storedWords(joined.document)).toBe("wwwTTWW");
    settled(joined.document);
  });

  it("shows one Wide shot after deleting the middle while keeping both framing owners", () => {
    const start = documentOf("wwTTWW");
    const { tokens } = rowIn(start);
    const cut = applyRowEditV2(start, 0, {
      kind: "edit_narration_text", rowId: ROW, startOffset: tokens[2]!.startOffset, endOffset: tokens[4]!.startOffset,
      insertedText: "", editId: id(702),
    });
    expect(cut.ok, JSON.stringify(cut.diagnostics)).toBe(true);
    expect(storedWords(cut.document)).toBe("wwWW");
    expect(slotsIn(cut.document)).toHaveLength(2);
    expect(cards(cut.document)).toEqual(["wide 0-4"]);
  });

  it("refuses an author without a framing, and any author but VERA", () => {
    for (const payload of [
      { kind: "on_camera", presenterChoiceId: null, framingBy: "vera" },
      { kind: "on_camera", presenterChoiceId: null, framing: "wide", framingBy: "editor" },
    ]) {
      const doc = documentOf("...");
      (slotsIn(doc)[0] as { payload: unknown }).payload = payload;
      expect(validateScriptDocumentV2(doc).valid).toBe(false);
    }
  });
});
