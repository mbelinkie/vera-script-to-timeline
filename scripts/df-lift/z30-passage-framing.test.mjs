import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { savedCardSlots } from "../../packages/project-service-host/browser/next/z20-card-order.js";
import { cameraAppearances, captureCameraFraming, fullCameraCards } from "../../packages/project-service-host/browser/next/z30-on-camera-data.js";
import { projectReturnCards } from "../../packages/project-service-host/browser/next/z35-data.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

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

test("each cutaway return compares with its closest earlier camera appearance", () => {
  for (const [pattern, resumes] of [["W1W", [2]], ["WT1W", []], ["WT1W2W3T4T", [5, 9]]]) {
    const document = documentOf(pattern);
    for (const source of [document, JSON.parse(JSON.stringify(document))]) {
      const row = rowOf(source);
      const expected = [...pattern].flatMap((letter, index) => /[WT]/u.test(letter)
        ? [[letter === "W" ? "wide" : "tight", resumes.includes(index), index, index + 1]] : []);
      const drawn = cards => shape(cards).map(([, ...rest]) => rest);
      assert.deepEqual(drawn(cameraAppearances(row)), expected, pattern);
      assert.deepEqual(drawn(projectReturnCards(row).cards.filter(card => card.kind === "on_camera")), expected, pattern);
      assert.deepEqual(drawn(fullCameraCards(row)), expected.filter(card => !card[1]), pattern);
    }
  }
});

test("the page's writer sends one framing command and undoes and redoes it as one step", async () => {
  const before = documentOf("......."), after = documentOf("wwTTTww"), sent = [];
  let revision = 1;
  const request = async (path, options) => {
    if (options.method === "PUT") {
      revision += 1;
      return { ok: true, status: 200, json: async () => ({ revision, digest: "sha256:" + String(revision).repeat(64) }) };
    }
    sent.push(JSON.parse(options.body));
    return { ok: true, status: 200, json: async () => ({ ok: true, document: after }) };
  };
  let n = 0;
  const writer = createScriptWriter({ projectId: id(2), head: { document: before, revision, digest: "sha256:" + "1".repeat(64) },
    headers: {}, request, now: () => 1000, newId: () => id(9000 + ++n) });
  const { tokens } = rowOf(before);
  const command = { kind: "set_on_camera_framing_range", blockId: id(6), startTokenId: tokens[2].id, endTokenId: tokens[4].id, framing: "tight" };
  assert.equal((await writer.visual(id(6), command, "Set words Tight")).ok, true);
  await writer.settled();
  assert.deepEqual(sent.map(body => [body.command, body.expectedSequenceVersion]), [[command, 1]]);
  assert.equal(writer.read().undo.length, 1);
  await writer.undo();
  await writer.settled();
  assert.deepEqual(writer.read().document, before);
  assert.equal(writer.read().undo.length, 0);
  await writer.redo();
  await writer.settled();
  assert.deepEqual(writer.read().document, after);
  assert.equal(writer.read().save, "saved");
});

test("re-selecting a hand-set framing does not save or add Undo; other refusals remain visible", async () => {
  const before = documentOf("WWWW"), row = rowOf(before);
  const basis = captureCameraFraming(before, row.id, fullCameraCards(row)[0]);
  assert.ok(basis);
  const commands = [];
  let code = "FRAMING_UNCHANGED";
  const writer = createScriptWriter({ projectId: id(2), head: { document: before, revision: 1, digest: "sha256:" + "1".repeat(64) },
    headers: {}, now: () => 1000, request: async (_path, options) => {
      assert.equal(options.method, "POST", "a no-op must not persist anything");
      commands.push(JSON.parse(options.body));
      return { ok: false, status: 409, json: async () => ({ ok: false, diagnostics: [{ code, message: code }] }) };
    } });
  const intent = { kind: "camera_framing_intent", basis, framing: "wide" };
  assert.deepEqual(await writer.visual(row.id, intent, "Set On Camera Wide"), { ok: true, unchanged: true });
  await writer.settled();
  assert.deepEqual(commands.map(body => body.command), [
    { kind: "set_on_camera_framing", blockId: row.id, slotId: basis.slotId, framing: "wide" },
  ]);
  assert.deepEqual(writer.read().document, before);
  assert.equal(writer.read().undo.length, 0);
  code = "SEQUENCE_VERSION_STALE";
  assert.equal((await writer.visual(row.id, intent, "Set On Camera Wide")).ok, false);
  assert.equal(writer.read().message, code);
  assert.equal(writer.read().undo.length, 0);
});
