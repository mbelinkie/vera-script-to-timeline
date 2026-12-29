import assert from "node:assert/strict";
import { test } from "node:test";
import {
  distinctPhrase, laterReserve, rowExcerpt, rowName, rowSummaryDetail, sortTiles, sortingView,
} from "../../packages/project-service-host/browser/next/z56-sort-model.js";

// A saved row's words as tokens, the way the product stores them.
function narration(id, text, slots = []) {
  const tokens = [];
  for (const match of text.matchAll(/\S+/gu)) {
    tokens.push({ id: id + "-t" + tokens.length, value: match[0], startOffset: match.index,
      endOffset: match.index + match[0].length });
  }
  return { type: "narration", id, text, tokens, state: "active", primaryVisualSequence: { slots } };
}
const at = (row, index) => ({ kind: "spoken_word",
  anchor: { blockId: row.id, tokenId: row.tokens[index].id, quotedWord: row.tokens[index].value, affinity: "before" } });
const camera = (id, boundary = { kind: "row_start" }) =>
  ({ kind: "content", id, relation: { kind: "base" }, boundaryBefore: boundary, payload: { kind: "on_camera" } });
const still = (id, relation, boundaryBefore, url = "/media/" + id + ".png") => ({ kind: "content", id, relation, boundaryBefore,
  payload: { kind: "visual", payloadId: "p-" + id, pictureKind: "image", source: { kind: "url", url }, displayName: "Still " + id } });
const footageRow = (id, transcript) => ({ type: "visual_only", id,
  researchClip: { clipId: "clip-" + id, clipVersion: 1, video: { title: id + ".mov" }, englishText: transcript,
    loggedSelection: { text: transcript } },
  payload: { kind: "visual", payloadId: "p-" + id, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: "m" } } });
const section = (id, title) => ({ type: "section", id, title });
const doc = blocks => ({ schemaVersion: "script-document/v2", activeDraft: { blocks, supportingItems: [] }, stash: [] });

test("sections carry their own rows, in saved order, with r36's count labels", () => {
  const a = narration("a", "One short line."), b = narration("b", "Another short line.");
  const view = sortingView(doc([section("s1", "Harbor Arrival"), a, b, section("s2", "Alone"), narration("c", "Third."),
    section("s3", "")]));
  assert.deepEqual(view.sections.map(s => [s.id, s.title, s.rows.map(r => r.id), s.countLabel]),
    [["s1", "Harbor Arrival", ["a", "b"], "2 rows"], ["s2", "Alone", ["c"], "1 row"], ["s3", "Untitled section", [], "Empty"]]);
  assert.equal(view.sections[0].countLabel, "2 rows");
});

test("on-camera words are bold; directions and covered-by-a-cutaway words are not", () => {
  const row = narration("r", "Across the [beat] channel the keeper checks");
  row.tokens[2].spoken = false;
  row.primaryVisualSequence.slots = [camera("oc"), still("cut", { kind: "cutaway", parentSlotId: "oc" }, at(row, 3)),
    { kind: "return", id: "ret", parentSlotId: "oc", inpoint: at(row, 5).anchor }];
  const [item] = sortingView(doc([section("s", "S"), row])).sections[0].rows;
  assert.deepEqual(item.words, [
    { t: "Across", b: true }, { t: "the", b: true }, { t: "[beat]", b: false }, { t: "channel", b: false },
    { t: "the", b: false }, { t: "keeper", b: true }, { t: "checks", b: true }]);
  assert.equal(item.kind, "words");
  // Beats are the visible visual of each stretch in word order: OC, the cutaway, OC again.
  assert.deepEqual(item.beats.map(b => b.kind + ":" + (b.payloadId ?? "")), ["on-camera:", "picture:p-cut", "on-camera:"]);
});

test("a footage row is summarized by its saved transcript, quoted, with no bold", () => {
  const [item] = sortingView(doc([section("s", "S"), footageRow("k", "The bell rings twice.")])).sections[0].rows;
  assert.equal(item.kind, "clip");
  assert.deepEqual(item.words.map(w => w.t), ["The", "bell", "rings", "twice."]);
  assert.ok(item.words.every(w => !w.b));
  assert.deepEqual(item.beats.map(b => b.kind), ["picture"]);
  assert.equal(item.beats[0].rowId, "k");
});

test("a visual-only row with no transcript says so", () => {
  const row = { type: "visual_only", id: "v", payload: { kind: "on_camera" } };
  const [item] = sortingView(doc([section("s", "S"), row])).sections[0].rows;
  assert.equal(item.kind, "visual-only");
  assert.deepEqual(item.words, []);
  assert.equal(rowName(item), "Visual only · On camera");
});

test("the later phrase names where two long rows with the same opening and ending differ (r36 srtDistinct)", () => {
  const one = "When the harbor bell sounded just after a gull called and it is still considered.".split(" ");
  const two = "When the harbor bell sounded just after dawn, people came and it is still considered.".split(" ");
  assert.equal(distinctPhrase(one, [two]), "a gull called and it");
  assert.equal(distinctPhrase(two, [one]), "dawn, people came and it");
  assert.equal(distinctPhrase("Short row".split(" "), [two]), "");
  assert.equal(distinctPhrase(one, ["Something else entirely with a different opening and closing here".split(" ")]), "");
});

test("rows are named as r36 names them in the Sorting list", () => {
  const view = sortingView(doc([section("s", "S"), narration("a", "One two three four five six seven eight nine ten eleven twelve"),
    footageRow("k", "Short clip words.")]));
  const [a, k] = view.sections[0].rows;
  assert.equal(rowName(a), "One two three four five … eight nine ten eleven twelve");
  assert.equal(rowName(k), "Footage · “Short clip words.”");
});

// A fixed-width measure: every character is 1 unit, so the arithmetic is visible.
const measure = text => text.length;
test("footage uses the saved English transcript before logged selection, preserving tile identity", () => {
  const clip = footageRow("saved-clip", "Unique saved clip has a different ending.");
  clip.researchClip.loggedSelection.text = "Older logged selection.";
  const fallback = footageRow("fallback", "Fallback saved words.");
  fallback.researchClip.englishText = " ";
  // Payload identity alone cannot identify a frame across distinct rows.
  fallback.payload.payloadId = clip.payload.payloadId;
  const source = doc([section("s", "Actual section"), clip, fallback]);
  const before = structuredClone(source);
  const [first, second] = sortingView(source).sections[0].rows;
  for (const [row, saved, transcript] of [[first, clip, clip.researchClip.englishText],
    [second, fallback, fallback.researchClip.loggedSelection.text]]) {
    assert.equal(row.id, saved.id);
    assert.deepEqual(row.words, transcript.split(" ").map(t => ({ t, b: false })));
    assert.equal(rowName(row), "Footage · “" + transcript + "”");
    const [tile] = sortTiles(row.beats);
    assert.equal(tile.column, 3);
    assert.equal(tile.beat.rowId, saved.id);
    assert.equal(tile.beat.payloadId, saved.payload.payloadId);
    assert.equal(tile.beat.undefinedVisual, false);
    assert.equal(rowExcerpt(row, { width: 200, measure }).once.map(w => w.t).join(""), "“" + transcript + "”");
  }
  assert.deepEqual(source, before);
});

test("later phrase from a stashed alternative reserves space without replacing saved visuals", () => {
  const opening = "One two three four five";
  const ending = "six seven eight nine ten";
  const active = narration("r", opening + " unique actual saved middle words " + ending);
  const alternative = narration("stashed", opening + " different middle " + ending);
  const unresolved = { kind: "content", id: "unknown", relation: { kind: "base" },
    boundaryBefore: { kind: "row_start" }, payload: { kind: "undefined", payloadId: "p-unknown", description: "Find a view" } };
  const image = still("actual", { kind: "base" }, at(active, 5));
  active.primaryVisualSequence.slots = [unresolved, image];
  const source = doc([section("s", "S"), active]);
  source.stash = [{ rows: [alternative] }];
  const before = structuredClone(source);
  const [row] = sortingView(source).sections[0].rows;
  assert.equal(row.later, "unique actual saved middle words");
  assert.equal(rowName(row), opening + " … " + ending + " · later “" + row.later + "”");
  const tiles = sortTiles(row.beats);
  assert.deepEqual(tiles.map(t => [t.column, t.beat.rowId, t.beat.payloadId, t.beat.undefinedVisual]),
    [[1, "r", "p-unknown", true], [3, "r", "p-actual", false]]);
  const reserve = laterReserve(row.later, measure);
  assert.ok(reserve > 0);
  assert.equal(rowExcerpt(row, { width: 200, measure, reserve }).once.map(w => w.t).join(""), active.text);
  const narrow = rowExcerpt(row, { width: 100, measure, reserve });
  assert.equal(narrow.once, undefined);
  assert.equal(narrow.close.map(w => w.t).join("").endsWith("ten"), true);
  assert.equal(rowExcerpt(row, { width: 100, measure }).once.map(w => w.t).join(""), active.text);
  assert.deepEqual(source, before);
});

test("the excerpt shows the whole row when it fits", () => {
  const words = [{ t: "aa", b: false }, { t: "bb", b: true }];
  assert.deepEqual(rowExcerpt({ words, kind: "words" }, { width: 20, measure }),
    { once: [{ t: "aa ", b: false, n: true }, { t: "bb", b: true, n: false }] });
});

test("the excerpt keeps an opening and an ending around the omission, ending first (r36 excerpt)", () => {
  const words = "one two three four five six seven eight".split(" ").map(t => ({ t, b: false }));
  // avail = 30 - 6 = 24; room = 24 - 1 - 12 = 11; ending ≤ 4.62 → "eight" does not fit, so one word is forced.
  const result = rowExcerpt({ words, kind: "words" }, { width: 30, measure });
  assert.deepEqual(result.close.map(w => w.t), ["eight"]);
  // r36 spaces words inside each part only: the opening's last word has no trailing space.
  assert.deepEqual(result.open.map(w => w.t), ["one"]);
  assert.equal(result.once, undefined);
});

test("a footage excerpt is quoted and leaves room for the FOOTAGE chip", () => {
  const words = [{ t: "Short", b: false }, { t: "clip", b: false }];
  const result = rowExcerpt({ words, kind: "clip" }, { width: 100, measure });
  assert.deepEqual(result.once.map(w => w.t), ["“Short ", "clip”"]);
  assert.deepEqual(rowExcerpt({ words: [], kind: "visual-only" }, { width: 100, measure }), { vo: true });
});

test("tiles show the first and last visuals with the count between (r36 thumbs)", () => {
  const oc = { kind: "on-camera" }, pic = id => ({ kind: "picture", payloadId: id });
  assert.deepEqual(sortTiles([]), []);
  assert.deepEqual(sortTiles([oc]).map(t => [t.which, t.column, t.beat?.kind ?? t.more]), [["Only", 3, "on-camera"]]);
  assert.deepEqual(sortTiles([oc, pic("a")]).map(t => [t.which, t.column]), [["First", 1], ["Last", 3]]);
  assert.deepEqual(sortTiles([oc, pic("a"), pic("b"), oc]).map(t => [t.which, t.column, t.more ?? null]),
    [["First", 1, null], [null, 2, 2], ["Last", 3, null]]);
});

test("every face the excerpt measures is one the region loads before it measures", async () => {
  const { measuredFonts } = await import("../../packages/project-service-host/browser/next/z56-sort-model.js");
  const seen = new Set();
  const record = (text, font) => { seen.add(font); return text.length; };
  const long = "one two three four five six seven eight nine ten eleven".split(" ").map((t, i) => ({ t, b: i < 2 }));
  rowExcerpt({ words: long, kind: "clip" }, { width: 30, measure: record, reserve: laterReserve("a phrase", record) });
  rowExcerpt({ words: long, kind: "words" }, { width: 30, measure: record });
  assert.ok(seen.size >= 6);
  for (const font of seen) assert.ok(measuredFonts.includes(font), font);
});

test("excluded narration remains visible and counted in Sorting", () => {
  const source = doc([section("s", "S"), narration("a", "Active"),
    { ...narration("b", "Excluded"), state: "excluded" }, footageRow("c", "clip")]);
  const before = structuredClone(source);
  const view = sortingView(source);
  assert.deepEqual(view.sections[0].rows.map(row => row.id), ["a", "b", "c"]);
  assert.equal(view.sections[0].countLabel, "3 rows");
  assert.deepEqual(source, before);
});

test("expanded detail retains exact trial text and every visual beat", () => {
  const block = narration("a", "First  middle last");
  block.primaryVisualSequence.slots = [camera("oc"), still("cut", { kind: "cutaway", parentSlotId: "oc" }, at(block, 1)),
    { kind: "return", id: "ret", parentSlotId: "oc", inpoint: at(block, 2).anchor }];
  const clip = footageRow("k", "Full clip transcript");
  const visual = { type: "visual_only", id: "v", payload: { kind: "on_camera" } };
  const [a, k, v] = sortingView(doc([section("s", "S"), block, clip, visual])).sections[0].rows;
  const detail = rowSummaryDetail(block, a);
  assert.equal(detail.runs.map(r => r.text).join(""), block.text);
  assert.deepEqual(detail.beats.map(b => b.kind), ["on-camera", "picture", "on-camera"]);
  assert.deepEqual(rowSummaryDetail(clip, k).runs, [{ kind: "narration", text: "Full clip transcript" }]);
  assert.deepEqual(rowSummaryDetail(visual, v).runs, []);
  assert.equal(rowSummaryDetail(clip, a), null);
  assert.equal(rowSummaryDetail(null, a), null);
});
