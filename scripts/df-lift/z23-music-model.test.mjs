import assert from "node:assert/strict";
import { test } from "node:test";
import { bedDuration, rowLabel, savedMusicBrackets, spineGeometry } from "../../packages/project-service-host/browser/next/z23-music-model.js";

const token = (row, value, i, extra = {}) => ({ id: row + "-t" + i, value, ...extra });
const narration = (id, text) => {
  let at = 0;
  const tokens = text.split(" ").map((value, i) => {
    const t = token(id, value, i, { startOffset: at, endOffset: at + value.length });
    at += value.length + 1;
    return t;
  });
  return { id, type: "narration", state: "active", text, tokens };
};
const visual = id => ({ id, type: "visual_only" });
const section = id => ({ id, type: "section", title: id });
const cue = (id, startRowId, endRowId, extra = {}) => ({
  id, startRowId, endRowId, source: { researchSelection: { title: "Harbor Tide Bed" } }, settings: {}, ...extra,
});
const edge = (blockId, side) => ({ kind: "row_edge", blockId, edge: side });
const word = (blockId, i, affinity, quotedWord) =>
  ({ kind: "word", anchor: { blockId, tokenId: blockId + "-t" + i, affinity, quotedWord, anchorVersion: 1 } });
const rows = () => [section("n1"), narration("a", "one two three"), visual("v"), narration("b", "four five"),
  section("n2"), narration("c", "six seven eight nine")];
const doc = (spans, blocks = rows()) => ({ activeDraft: { blocks }, rowAudioSpans: spans });

test("a saved cue's pins, not its row span alone, decide the covered rows", () => {
  // The seed saves startRowId = endRowId = first row and moves timelineOut to a later row edge.
  const saved = doc([cue("m1", "a", "a", { timing: { sourceInFrame: 0, timelineIn: edge("a", "start"), timelineOut: edge("c", "end") } })]);
  const before = JSON.stringify(saved);
  const [bed] = savedMusicBrackets(saved);
  assert.equal(JSON.stringify(saved), before);
  assert.equal(bed.id, "m1");
  assert.equal(bed.title, "Harbor Tide Bed");
  assert.deepEqual(bed.rows, ["a", "v", "b", "c"]);
  assert.deepEqual([bed.startToken, bed.endToken], ["a-t0", "c-t3"]);
  assert.equal(bed.words, 3 + 2 + 4);
});

test("untimed cues use the saved row span; word pins use the saved token", () => {
  const [plain, worded] = savedMusicBrackets(doc([
    cue("m1", "a", "b"),
    cue("m2", "a", "c", { timing: { timelineIn: word("a", 1, "before", "two"), timelineOut: word("c", 2, "after", "eight") } }),
  ]));
  assert.deepEqual(plain.rows, ["a", "v", "b"]);
  assert.deepEqual([plain.startToken, plain.endToken, plain.words], ["a-t0", "b-t1", 5]);
  assert.deepEqual([worded.startToken, worded.endToken, worded.words], ["a-t1", "c-t2", 2 + 2 + 3]);
});

test("a visual-only endpoint has no word cap", () => {
  const [bed] = savedMusicBrackets(doc([cue("m1", "v", "v")]));
  assert.deepEqual(bed.rows, ["v"]);
  assert.deepEqual([bed.startToken, bed.endToken, bed.words], [null, null, 0]);
});

test("nothing is inferred: missing, reversed, stale, non-music and duplicate cues are left out", () => {
  assert.deepEqual(savedMusicBrackets(doc([
    cue("missing", "absent", "c"),
    cue("reversed", "c", "a"),
    cue("fx", "a", "b", { role: "effects" }),
    cue("stale", "a", "b", { timing: { timelineIn: word("a", 1, "before", "changed") } }),
    cue("pinned-elsewhere", "a", "b", { timing: { timelineOut: edge("absent", "end") } }),
    cue("same", "a", "b"), cue("same", "b", "c"),
  ])), []);
  assert.deepEqual(savedMusicBrackets(doc([])), []);
  assert.deepEqual(savedMusicBrackets(doc(undefined)), []);
});

test("rows follow the current document order, and each cue keeps its own identity", () => {
  const moved = [narration("a", "one"), narration("c", "two"), narration("b", "three")];
  const beds = savedMusicBrackets(doc([cue("m1", "a", "b"), cue("m2", "a", "b")], moved));
  assert.deepEqual(beds.map(bed => [bed.id, bed.rows]), [["m1", ["a", "c", "b"]], ["m2", ["a", "c", "b"]]]);
  assert.equal(savedMusicBrackets(doc([cue("m1", "a", "a", { source: {} })]))[0].title, "Saved music cue");
});

test("duration follows r36's bedSecs estimate from the saved words", () => {
  assert.equal(bedDuration(140), "~53.2s");
  assert.equal(bedDuration(0), "~0.0s");
});

test("spine geometry follows r36's bedMeasure from the live boxes", () => {
  const cells = [{ top: 100, bottom: 400 }, { top: 401, bottom: 500 }, { top: 500, bottom: 700 }];
  assert.deepEqual(spineGeometry(cells, { top: 153 }, { bottom: 640 }), [
    { top: 51, endY: null }, { top: -2, endY: null }, { top: -1, endY: 141 },
  ]);
  // Row-edge style ends without caps: the start runs from the cell top, no end.
  assert.deepEqual(spineGeometry([{ top: 0, bottom: 10 }], null, null), [{ top: 0, endY: null }]);
});

test("Text small: zoomed boxes give the same CSS offsets as full size", () => {
  const cells = [{ top: 100, bottom: 200 }, { top: 210, bottom: 300 }, { top: 310, bottom: 500 }];
  const small = box => Object.fromEntries(Object.entries(box).map(([side, value]) => [side, value * 0.8]));
  assert.deepEqual(spineGeometry(cells.map(small), small({ top: 150 }), small({ bottom: 450 }), 0.8),
    spineGeometry(cells, { top: 150 }, { bottom: 450 }));
});

test("rows are named as r36 names them in bed labels", () => {
  assert.equal(rowLabel("The amber lantern was never the brightest object in the room, marker for a shared moment.", "x"),
    "The amber lantern… marker for a shared moment.");
  assert.equal(rowLabel("Short [pause] row here.", "x"), "Short row here.");
  assert.equal(rowLabel("", "Visual-only row"), "Visual-only row");
});
