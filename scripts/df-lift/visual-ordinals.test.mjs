import assert from "node:assert/strict";
import { test } from "node:test";
import { primaryOrdinals } from "../../packages/project-service-host/browser/next/z22-annotations.js";
import { connectorRow, savedConnectors } from "../../packages/project-service-host/browser/next/z34-connector-data.js";
import { footageOccurrences } from "../../packages/project-service-host/browser/next/z31-footage-model.js";
import { z32Rows } from "../../packages/project-service-host/browser/next/z32-card-model.js";
import { savedGraphics, cardLabel } from "../../packages/project-service-host/browser/next/z33-graphics-data.js";
import { visualOrdinals } from "../../packages/project-service-host/browser/next/z20-card-order.js";

// #1391 / #1393: r36 ordinals() gives each visual one number, shared by the
// card badge (and its label), the prose bracket and the connector lane. It
// numbers neither On Camera nor Visual Undefined.
const WORDS = "The keeper climbs the stair to light the harbor lamp".split(" ");
function row(slots, overlayEvents = []) {
  let offset = 0;
  const tokens = WORDS.map((value, i) => {
    const token = { id: "t" + i, value, startOffset: offset, endOffset: offset + value.length };
    offset += value.length + 1;
    return token;
  });
  return { id: "row", type: "narration", state: "active", text: WORDS.join(" "), tokens,
    primaryVisualSequence: { id: "seq", slots }, overlayEvents };
}
const at = (i, affinity = "before") => ({ blockId: "row", tokenId: "t" + i, quotedWord: WORDS[i], affinity });
const slot = (id, payload, start, relation = start === 0 ? "base" : "sequential") => ({
  id, kind: "content", payload, relation: { kind: relation }, playoutPolicy: "match_structural_interval",
  boundaryBefore: start === 0 ? { kind: "row_start" } : { kind: "spoken_word", anchor: at(start) },
});
const camera = id => ({ kind: "on_camera", id: "cam-" + id });
const visual = (payloadId, pictureKind, extra = {}) => ({ kind: "visual", pictureKind, payloadId,
  displayName: payloadId, source: { kind: "media_reference", mediaReferenceId: "m-" + payloadId }, ...extra });
const undefinedVisual = payloadId => ({ kind: "undefined", payloadId, description: "" });
const doc = block => ({ activeDraft: { blocks: [block] } });

function numbers(document) {
  const block = document.activeDraft.blocks[0];
  return {
    brackets: Object.fromEntries(primaryOrdinals(block, document)),
    lanes: Object.fromEntries(savedConnectors(document).map(range => [range.occurrenceId, range.ordinal])),
    graphics: Object.fromEntries(savedGraphics(document).map(g => [g.id, g.number])),
    stills: Object.fromEntries(z32Rows(document)[0].cards.map(card => [card.occurrenceId, card.displayOrdinal])),
    footage: Object.fromEntries(footageOccurrences(document).map(card => [card.placementId, card.ordinal])),
  };
}

test("#1391: a Graphic after On Camera is visual 1 on its card, label, bracket and lane", () => {
  const document = doc(row([slot("oc", camera("a"), 0), slot("map", visual("harbor-map", "graphic"), 4)]));
  const n = numbers(document);
  assert.equal(n.brackets.map, 1);
  assert.equal(n.lanes.map, 1);
  assert.equal(n.graphics.map, 1);
  const [graphic] = savedGraphics(document);
  assert.match(cardLabel(graphic), /, visual 1, Graphic, harbor-map/u);
});

test("#1391: an overlay Graphic over an On Camera row is visual 1 on its card and lane", () => {
  const overlay = { id: "ov", payload: visual("ov-graphic", "graphic"), version: 1,
    timing: { kind: "timed", start: { kind: "word", anchor: at(2) }, end: { kind: "audible_word_end", anchor: at(5, "after") } } };
  const document = doc(row([slot("oc", camera("a"), 0)], [overlay]));
  const n = numbers(document);
  assert.equal(n.lanes.ov, 1);
  assert.equal(n.graphics.ov, 1);
});

test("#1393: Visual Undefined is unnumbered everywhere and does not shift later visuals", () => {
  const document = doc(row([
    slot("u1", undefinedVisual("u-payload"), 0),
    slot("s1", visual("harbor-entrance", "image"), 2),
    slot("oc", camera("b"), 4),
    slot("s2", visual("tide-clock", "image"), 6),
    slot("f1", visual("bell-footage", "clip"), 8),
  ]));
  const n = numbers(document);
  const expected = { s1: 1, s2: 2, f1: 3 };
  assert.deepEqual(n.brackets, expected);
  assert.deepEqual(n.lanes, expected, "Undefined has no lane, as in r36 (lanes are drawn only for numbered visuals)");
  assert.deepEqual(n.stills, { u1: null, s1: 1, s2: 2 });
  assert.deepEqual(n.footage, { f1: 3 });
  assert.deepEqual(Object.fromEntries(visualOrdinals(document.activeDraft.blocks[0], document)), expected);
});

test("connectorRow without a document keeps the shared numbering", () => {
  const block = row([slot("u1", undefinedVisual("u"), 0), slot("s1", visual("still", "image"), 3)]);
  assert.deepEqual(connectorRow(block).map(range => [range.occurrenceId, range.ordinal]), [["s1", 1]]);
});

test("a row typed entirely in square brackets keeps spoken tokens, so its bracketed visual is numbered", () => {
  const block = row([slot("s1", visual("dawn", "image"), 0)]);
  block.text = "[" + block.text.slice(1, -1) + "]";
  block.tokens[0].value = "[" + block.tokens[0].value.slice(1);
  const last = block.tokens.at(-1);
  last.value = last.value.slice(0, -1) + "]";
  const document = doc(block);
  // Brackets and lanes go by the saved tokens' spoken flag, so the number must too.
  assert.deepEqual(connectorRow(block, document).map(range => [range.occurrenceId, range.ordinal]), [["s1", 1]]);
  assert.deepEqual(Object.fromEntries(primaryOrdinals(block, document)), { s1: 1 });
});
