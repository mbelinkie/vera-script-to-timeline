import assert from "node:assert/strict";
import { test } from "node:test";
import { bedDuration, rowLabel, savedMusicBrackets, soundCrowdMessage, soundCrowds, soundRails, spineGeometry } from "../../packages/project-service-host/browser/next/z23-music-model.js";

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

test("nothing is inferred: missing, reversed, stale and duplicate cues are left out", () => {
  assert.deepEqual(savedMusicBrackets(doc([
    cue("missing", "absent", "c"),
    cue("reversed", "c", "a"),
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
  assert.equal(savedMusicBrackets(doc([cue("m1", "a", "a", { source: {} })]))[0].title, "Saved sound");
});

test("overlapping beds retain independent saved endpoints across a visual-only row", () => {
  const saved = doc([
    cue("m1", "a", "a", { timing: {
      timelineIn: word("a", 1, "before", "two"), timelineOut: word("b", 0, "after", "four"),
    } }),
    cue("m2", "v", "c", { source: { researchSelection: { title: "Second saved bed" } },
      timing: { timelineIn: edge("v", "start"), timelineOut: edge("c", "end") } }),
  ]);
  const before = structuredClone(saved);
  const beds = savedMusicBrackets(saved);
  assert.deepEqual(beds, [
    { id: "m1", title: "Harbor Tide Bed", rows: ["a", "v", "b"], startToken: "a-t1", endToken: "b-t0", words: 3 },
    { id: "m2", title: "Second saved bed", rows: ["v", "b", "c"], startToken: null, endToken: "c-t3", words: 6 },
  ]);
  assert.deepEqual(beds.map(bed => bedDuration(bed.words)), ["~1.1s", "~2.3s"]);
  assert.deepEqual(saved, before);
});

test("same-row reversed or empty word intervals and ambiguous token pins fail closed", () => {
  const reversed = cue("reverse", "a", "a", { timing: {
    timelineIn: word("a", 2, "after", "three"), timelineOut: word("a", 0, "before", "one"),
  } });
  const empty = cue("empty", "a", "a", { timing: {
    timelineIn: word("a", 0, "after", "one"), timelineOut: word("a", 1, "before", "two"),
  } });
  assert.deepEqual(savedMusicBrackets(doc([reversed, empty])), []);
  const bad = narration("a", "one two three");
  bad.tokens[2].id = bad.tokens[1].id;
  const ambiguous = cue("ambiguous", "a", "a", { timing: {
    timelineIn: word("a", 1, "before", "two"), timelineOut: edge("a", "end"),
  } });
  assert.deepEqual(savedMusicBrackets(doc([ambiguous], [bad])), []);
});

test("non-spoken tokens contribute neither caps nor estimated duration", () => {
  const row = narration("a", "one pause three");
  row.tokens[1].spoken = false;
  const cueWithDirectionPin = cue("invalid", "a", "a", { timing: {
    timelineIn: word("a", 1, "before", "pause"), timelineOut: edge("a", "end"),
  } });
  assert.deepEqual(savedMusicBrackets(doc([cue("valid", "a", "a"), cueWithDirectionPin], [row])), [
    { id: "valid", title: "Harbor Tide Bed", rows: ["a"], startToken: "a-t0", endToken: "a-t2", words: 2 },
  ]);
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

test("#1194 every saved sound is drawn alike, whatever its label", () => {
  const timing = { sourceInFrame: 0, timelineIn: word("a", 0, "before", "one"), timelineOut: word("a", 2, "after", "three") };
  const strip = ({ id: _id, ...bed }) => bed;
  const [first, ...rest] = savedMusicBrackets(doc([undefined, "music", "ambience", "effects", "dialogue"].map((role, i) =>
    cue("s" + i, "a", "a", { timing, ...(role ? { role } : {}) })))).map(strip);
  assert.equal(rest.length, 4);
  for (const bed of rest) assert.deepEqual(bed, first);
  // A sound with only its start and length pinned ends where the length runs out.
  const [once] = savedMusicBrackets(doc([cue("once", "a", "a", { role: "effects",
    timing: { sourceInFrame: 0, sourceOutFrame: 12, timelineIn: word("a", 0, "before", "one") } })]));
  assert.deepEqual([once.startToken, once.endToken, once.calculatedEnd], ["a-t0", "a-t1", true]);
  // Pinned at its end instead (S17 r11 3b), it starts that much earlier.
  const [late] = savedMusicBrackets(doc([cue("late", "b", "b", { role: "dialogue",
    timing: { sourceInFrame: 24, sourceOutFrame: 36, timelineOut: word("b", 1, "after", "five") } })]));
  assert.deepEqual([late.startToken, late.endToken, late.calculatedStart, late.calculatedEnd], ["b-t0", "b-t1", true, undefined]);
});

test("#1194 r11 rails: overlapping sounds take the next rail, touching ones share it", () => {
  const span = (id, from, to, quoted, extra = {}) => cue(id, "c", "c", { ...extra, timing: { sourceInFrame: 0,
    timelineIn: word("c", from, "before", quoted[0]), timelineOut: word("c", to, "after", quoted[1]) } });
  const saved = doc([
    span("a", 0, 2, ["six", "eight"]), span("b", 1, 1, ["seven", "seven"], { role: "ambience" }),
    span("c", 3, 3, ["nine", "nine"], { role: "dialogue" }), span("d", 2, 3, ["eight", "nine"]),
  ]);
  assert.deepEqual([...soundRails(saved)], [["a", 0], ["b", 1], ["d", 1], ["c", 0]]);
  assert.deepEqual(soundCrowds(saved), []);
  assert.equal(soundRails(doc([])).size, 0);
});

test("#1194 a fifth sound at once is named before the build, without a type", () => {
  const crowd = count => doc(Array.from({ length: count }, (_, i) => cue("s" + i, "a", "a",
    { source: { researchSelection: { title: "Take " + (i + 1) } } })));
  assert.deepEqual(soundCrowds(crowd(4)), []);
  const [found, ...more] = soundCrowds(crowd(5));
  assert.equal(more.length, 0);
  assert.equal(found.rowId, "a");
  assert.equal(soundCrowdMessage(found), "About 5 sounds play at once here: Take 1, Take 2, Take 3, Take 4, Take 5. "
    + "VERA can build 4 at a time. Move, trim or remove one before you build.");
  // A short file is over before the fifth starts.
  const short = crowd(5);
  short.rowAudioSpans[0].source.researchSelection = { title: "Take 1", startMs: 0, endMs: 300 };
  short.rowAudioSpans[4].timing = { sourceInFrame: 0, timelineIn: word("a", 1, "before", "two"), timelineOut: edge("a", "end") };
  assert.deepEqual(soundCrowds(short), []);
});

test("rows are named as r36 names them in bed labels", () => {
  assert.equal(rowLabel("The amber lantern was never the brightest object in the room, marker for a shared moment.", "x"),
    "The amber lantern… marker for a shared moment.");
  assert.equal(rowLabel("Short [pause] row here.", "x"), "Short row here.");
  assert.equal(rowLabel("", "Visual-only row"), "Visual-only row");
});

test("music measurement plans require the matching saved receipt and unique viewport part", async () => {
  const { stateHook, isZ23AudioVisualOnly } = await import("./z23-music-brackets.measure-state.mjs");
  const { seedId } = await import("../seed-design-script.mjs");
  const region = { id: "s03.dfz-z23-music-face.audio-visual-only", state: "s03.audio-visual-only",
    app: { selector: "[data-z23-face]" } };
  assert.equal(isZ23AudioVisualOnly(region), true);
  assert.equal(isZ23AudioVisualOnly({ ...region, id: "s03.dfz-z22-other.audio-visual-only" }), false);
  const plan = stateHook.plan(region);
  const row = key => seedId("row", key);
  const savedCue = (key, title, first, last) => cue(seedId("music-cue", key), row(first), row(first), {
    source: { researchSelection: { title } },
    timing: { timelineIn: edge(row(first), "start"), timelineOut: edge(row(last), "end") },
  });
  const primary = savedCue("M1", "Harbor Tide Bed", "s16", "s18");
  const second = savedCue("Z23-visual-only", "Pier Morning Strings", "s02", "s03");
  const blocks = [narration(row("s02"), "one two"), visual("k1"), narration(row("s03"), "three four"),
    narration(row("s16"), "five"), narration(row("s17"), "six"), narration(row("s18"), "seven")];
  const fakePage = (document, count = 1, variant = "1280x800") => ({
    evaluate: async () => ({ head: { document } }),
    locator: selector => {
      assert.equal(selector, region.app.selector);
      return { count: async () => count, evaluate: async () => variant };
    },
  });
  const verify = document => plan.verify({ viewport: "1280x800", page: fakePage(document) });
  await verify(doc([primary, second], blocks));
  await assert.rejects(verify(doc([primary], blocks)), /unexpected saved bed count/u);
  await assert.rejects(verify(doc([primary, { ...second, timing: { ...second.timing,
    timelineOut: edge(row("s02"), "end") } }], blocks)), /missing saved pins/u);
  await assert.rejects(verify(doc([primary, second], blocks.filter(block => block.id !== "k1"))), /visual-only row/u);
  const defaultPlan = stateHook.plan({ ...region, id: "s03.dfz-z23-music-face.default", state: undefined });
  await defaultPlan.verify({ viewport: "1280x800", page: fakePage(doc([primary], blocks)) });
  await assert.rejects(defaultPlan.verify({ viewport: "1280x800", page: fakePage(doc([primary, second], blocks)) }),
    /unexpected saved bed count/u);
  for (const count of [0, 2]) {
    await assert.rejects(plan.verify({ viewport: "1280x800", page: fakePage(doc([primary, second], blocks), count) }),
      /expected one saved music bracket part/u);
  }
  await assert.rejects(plan.verify({ viewport: "1280x800", page: fakePage(doc([primary, second], blocks), 1, "1024x768") }),
    /not drawn for 1280x800/u);
  assert.equal(stateHook.plan({ ...region, id: "s03.dfz-z23-music-face.role-viewer", state: "s03.role-viewer" }), null);
});

test("the gate measures the bed over the visuals-only row at enrolled sizes, revealed per region", async () => {
  const { loadFidelityInputs, designSideOf } = await import("../visual-fidelity.mjs");
  const { planRenderWork } = await import("../visual-fidelity-capture.mjs");
  const { isZ23AudioVisualOnly } = await import("./z23-music-brackets.measure-state.mjs");
  const { regions, states } = await loadFidelityInputs();
  const wanted = regions.regions.filter(isZ23AudioVisualOnly);
  assert.equal(wanted.length, 6);
  const state = states.states.find(item => item.id === "s03.audio-visual-only");
  for (const { groups, viewportName } of planRenderWork([state], wanted, states)) {
    const routed = groups.filter(group => group.routed);
    // The spine is 1280 only: at 1024 it is not whole inside the design's scroller.
    assert.equal(routed.length, viewportName === "1024x768" ? 5 : 6, viewportName);
    for (const group of routed) {
      const [region] = group.regions;
      assert.ok(["pending", "locked"].includes(region.status), region.id);
      if (region.status === "locked") {
        assert.deepEqual([...region.viewports].sort(), ["1024x768", "1280x800"], region.id + " locks both required viewports");
      }
      // The state's click draws the second bed, so the region cannot be the screen waited for.
      assert.equal(group.screen, state.frame);
      assert.deepEqual(designSideOf(region, states).setup, [...state.setup, ...region.design.setup]);
      assert.deepEqual(group.side.setup, designSideOf(region, states).setup);
    }
  }
});

test("each saved audio role has an occurrence-owned bracket and shared cue identity", () => {
  const spans = ["music", "effects", "ambience", "dialogue"].map(role => cue(role, "a", "b", { role,
    timing: { timelineIn: word("a", 1, "before", "two"), timelineOut: word("b", 0, "after", "four"), sourceInFrame: 0 } }));
  const before = structuredClone(spans);
  assert.deepEqual(savedMusicBrackets(doc(spans)).map(bed => [bed.id, bed.startToken, bed.endToken]),
    spans.map(span => [span.id, "a-t1", "b-t0"]));
  assert.deepEqual(spans, before);
});
