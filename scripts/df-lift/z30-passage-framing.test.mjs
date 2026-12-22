import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { savedCardSlots } from "../../packages/project-service-host/browser/next/z20-card-order.js";
import { fullCameraCards } from "../../packages/project-service-host/browser/next/z30-on-camera-data.js";
import { projectReturnCards } from "../../packages/project-service-host/browser/next/z35-data.js";

// TL#1963. One letter per word: W/T set by hand, w/t written by VERA, "." On
// Camera with no framing, a digit a picture.
const id = n => "00000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");
function documentOf(pattern) {
  let offset = 0;
  const tokens = [...pattern].map((_, i) => {
    const value = "word" + i, token = { id: id(1000 + i), value, startOffset: offset, endOffset: offset + value.length };
    offset += value.length + 1;
    return token;
  });
  const slots = [...pattern].flatMap((letter, i) => letter === pattern[i - 1] ? [] : [{
    id: id(100 + i), kind: "content", relation: { kind: i ? "sequential" : "base" }, version: 1,
    boundaryBefore: i ? { kind: "spoken_word", anchor: { blockId: id(6), tokenId: tokens[i].id, affinity: "before",
      quotedWord: tokens[i].value, anchorVersion: 1 } } : { kind: "row_start" },
    playoutPolicy: "match_structural_interval",
    payload: /\d/u.test(letter) ? { kind: "visual", payloadId: id(500 + i), pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: letter }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" } :
      { kind: "on_camera", presenterChoiceId: null,
        ...(letter === "." ? {} : { framing: /w/iu.test(letter) ? "wide" : "tight" }), ...(/[wt]/u.test(letter) ? { framingBy: "vera" } : {}) },
  }]);
  return { schemaVersion: "script-document/v2", id: id(1), projectId: id(2), title: "Framing", ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: "sha256:" + "a".repeat(64),
    activeDraft: { supportingItems: [], blocks: [{ type: "narration", id: id(6), orderKey: "a0", tokens, version: 1,
      text: tokens.map(token => token.value).join(" "), primaryVisualSequence: { id: id(9), slots, version: 1 },
      overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [] }] } };
}
const rowOf = document => document.activeDraft.blocks[0];
const shape = cards => cards.map(card => [card.slotId, card.framing, Boolean(card.compact), card.startTokenIndex, card.endTokenIndexExclusive]);

// Every five-word row: 5^5 patterns, plus the canonical rewrite of each.
const patterns = [];
for (let n = 0; n < 5 ** 5; n++) {
  patterns.push(n.toString(5).padStart(5, "0").replaceAll("0", ".").replaceAll("1", "W").replaceAll("2", "T").replaceAll("3", "t").replaceAll("4", "8"));
}
const oracle = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
  import { readFileSync } from "node:fs";
  import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
  import { normalizeCoverageV2 } from "./packages/contracts/src/authoring-v2-coverage.ts";
  const cards = document => projectPrimarySequenceV2(document).rows[0].cards;
  console.log(JSON.stringify(JSON.parse(readFileSync(0, "utf8")).map(document => {
    const row = document.activeDraft.blocks[0], slots = normalizeCoverageV2(row);
    const before = cards(document);
    if (slots) row.primaryVisualSequence.slots = slots;
    return { before, after: cards(document), slots: row.primaryVisualSequence.slots, settled: normalizeCoverageV2(row) === null };
  })));
`], { cwd: new URL("../..", import.meta.url), input: JSON.stringify(patterns.map(documentOf)), encoding: "utf8", maxBuffer: 1 << 28 }));

test("the page draws the same passages as the canonical projection for every mix of framings", () => {
  patterns.forEach((pattern, i) => {
    const document = documentOf(pattern), row = rowOf(document), expected = oracle[i];
    assert.deepEqual(shape(projectReturnCards(row).cards), shape(expected.before), pattern);
    assert.deepEqual(shape(fullCameraCards(row)),
      shape(expected.before.filter(card => card.framing && !card.compact)), pattern);
    // Rewriting the row for storage never changes what the page shows.
    const drawn = cards => shape(cards).map(([, ...rest]) => rest);
    assert.equal(expected.settled, true, pattern);
    assert.deepEqual(drawn(expected.after), drawn(expected.before), pattern);
    row.primaryVisualSequence.slots = expected.slots;
    assert.deepEqual(shape(projectReturnCards(row).cards), shape(expected.after), pattern);
    // Each drawn card has one place in the row's card stack.
    assert.equal(savedCardSlots(row, document).length, expected.after.length, pattern);
  });
});

test("Wide, Tight, Wide draws three full cards; a framing change is never a return", () => {
  assert.deepEqual(shape(fullCameraCards(rowOf(documentOf("wwTTTww")))).map(([, ...rest]) => rest),
    [["wide", false, 0, 2], ["tight", false, 2, 5], ["wide", false, 5, 7]]);
  const cards = projectReturnCards(rowOf(documentOf("WW1TTWW"))).cards;
  assert.deepEqual(shape(cards).map(([, ...rest]) => rest),
    [["wide", false, 0, 2], [null, false, 2, 3], ["tight", false, 3, 5], ["wide", false, 5, 7]]);
});
