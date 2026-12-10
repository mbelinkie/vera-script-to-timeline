/* global URL */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { overlayLastToken, typedWords, wordRange } from "../seed-design-script.mjs";

const row = (length) => ({ tokens: Array.from({ length }, (_, i) => ({ id: `w${i}` })) });

test("Harbor Lights first cutaway ends at the design's inclusive outAt", async () => {
  const seed = JSON.parse(await readFile(new URL("../../design/fidelity/seed/harbor-lights.json", import.meta.url), "utf8"));
  const first = seed.script.rows.find((item) => item.id === "nrq30");
  const index = first.visuals.findIndex((visual) => visual.id === "v7b");
  const visual = first.visuals[index];
  assert.deepEqual([visual.cue, visual.outAt, visual.returnAt], [27, 49, 50]);
  const narration = row(typedWords(first.words).trim().split(/\s+/u).length);
  assert.deepEqual(wordRange(narration, first.visuals, index),
    { startTokenId: "w27", endTokenId: "w49" });
});

test("fallback stops before the next non-overlay cue at the same level", () => {
  const visuals = [{ level: 1, cue: 2 }, { level: 1, cue: 3, overlay: true },
    { level: 0, cue: 4 }, { level: 1, cue: null }, { level: 1 }, { level: 1, cue: 7 }];
  assert.deepEqual(wordRange(row(10), visuals, 0), { startTokenId: "w2", endTokenId: "w6" });
});

test("explicit inclusive end takes precedence over a following cue", () => {
  const visuals = [{ level: 0, cue: 2, outAt: 5 }, { level: 0, cue: 8 }];
  assert.deepEqual(wordRange(row(10), visuals, 0), { startTokenId: "w2", endTokenId: "w5" });
});

test("explicit inclusive zero is a valid single-word range", () => {
  const visuals = [{ level: 0, cue: 0, outAt: 0 }, { level: 0, cue: 4 }];
  assert.deepEqual(wordRange(row(10), visuals, 0), { startTokenId: "w0", endTokenId: "w0" });
});

test("without explicit or next cue, the last row token is included", () => {
  assert.deepEqual(wordRange(row(4), [{ level: 0 }], 0), { startTokenId: "w0", endTokenId: "w3" });
});

test("the c3 lower third ends on the design's inclusive outAt word, as r36 draws 2│ after “window.”", async () => {
  const seed = JSON.parse(await readFile(new URL("../../design/fidelity/seed/harbor-lights.json", import.meta.url), "utf8"));
  const entry = seed.script.rows.find((item) => item.id === "c3");
  const visual = entry.visuals.find((item) => item.id === "c3ov");
  assert.equal(visual.outAt, 4);
  assert.equal(overlayLastToken(row(5), visual).id, "w4");
  assert.equal(overlayLastToken(row(5), { overlay: true }).id, "w4");
  assert.equal(overlayLastToken(row(3), visual).id, "w2");
});
