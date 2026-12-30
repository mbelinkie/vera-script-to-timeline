import assert from "node:assert/strict";
import { test } from "node:test";
import { savedMusicBody } from "../../packages/project-service-host/browser/next/z71-music-model.js";

const fixture = () => ({
  activeDraft: { blocks: [
    { id: "a", type: "narration", text: "First words", tokens: [{ id: "t1", value: "First" }] },
    { id: "b", type: "narration", text: "Second words", tokens: [{ id: "t2", value: "Second" }] },
    { id: "c", type: "narration", text: "Last words", tokens: [] },
  ] },
  rowAudioSpans: [
    { id: "other", role: "ambience" },
    { id: "music", startRowId: "a", endRowId: "b",
      source: { researchSelection: { startMs: 1000, endMs: 7000 } },
      timing: { sourceInFrame: 0, timelineOut: { kind: "row_edge", blockId: "b", edge: "end" } },
      settings: { fadeInMs: 0, fadeOutMs: 2000 } },
  ],
});

test("selected saved range follows changed pins and saved trim/fade without mutating input", () => {
  const doc = fixture();
  const original = structuredClone(doc);
  const first = savedMusicBody(doc, "music");
  assert.equal(first.range, "Start of First words → End of Second words");
  assert.equal(first.sourceInFrame, 0);
  assert.equal(first.sourceOutFrame, null);
  assert.equal(first.fadeInMs, 0);
  assert.equal(first.fadeOutMs, 2000);
  assert.equal(first.selectionDurationMs, 6000);
  assert.deepEqual(doc, original);
  const cue = doc.rowAudioSpans[1];
  cue.timing.timelineOut.blockId = "c";
  cue.timing.sourceInFrame = 12;
  cue.timing.sourceOutFrame = 48;
  cue.settings.fadeOutMs = 0;
  const changed = savedMusicBody(doc, "music");
  assert.equal(changed.range, "Calculated → End of Last words");
  assert.equal(changed.pins.timelineIn, false);
  assert.equal(changed.derived, "timelineIn");
  assert.equal(changed.sourceInFrame, 12);
  assert.equal(changed.sourceOutFrame, 48);
  assert.equal(changed.fadeOutMs, 0);
  assert.equal(first.timelineOut.blockId, "b");
});

test("unset timing and fades are not explicit zero or measured duration", () => {
  const doc = fixture(), cue = doc.rowAudioSpans[1];
  delete cue.timing;
  cue.settings = { fadeOutFrames: 12 };
  const body = savedMusicBody(doc, "music");
  assert.equal(body.sourceInFrame, null);
  assert.equal(body.fadeInMs, null);
  assert.equal(body.fadeOutMs, null);
  assert.equal(body.legacyFadeOutFrames, 12);
  assert.equal(body.range, "Start of First words → End of Second words");
});

test("word pins validate current token and quote, frame pins preserve units", () => {
  const doc = fixture(), cue = doc.rowAudioSpans[1];
  cue.timing.timelineIn = { kind: "word", anchor: { blockId: "a", tokenId: "t1", quotedWord: "First", affinity: "before" } };
  cue.timing.timelineOut = { kind: "frame", frame: 0 };
  assert.equal(savedMusicBody(doc, "music").range, "Before “First” → Frame 0");
  cue.timing.timelineIn.anchor.quotedWord = "stale";
  assert.equal(savedMusicBody(doc, "music").range, null);
  cue.timing.timelineIn.anchor.quotedWord = "First";
  cue.timing.timelineOut.frame = -1;
  assert.equal(savedMusicBody(doc, "music").range, null);
});

test("unknown-role, missing and duplicate identities fail closed", () => {
  const doc = fixture();
  assert.equal(savedMusicBody(doc, "other").id, "other");
  doc.rowAudioSpans[0].role = "unknown";
  assert.equal(savedMusicBody(doc, "other"), null);
  assert.equal(savedMusicBody(doc, "missing"), null);
  doc.rowAudioSpans.push({ id: "music", role: "effects" });
  assert.equal(savedMusicBody(doc, "music"), null);
});

test("all four roles expose the same exact saved timing and level", () => {
  const doc = fixture();
  const cue = doc.rowAudioSpans[1];
  const expected = savedMusicBody(doc, "music");
  for (const role of ["music", "effects", "ambience", "dialogue"]) {
    cue.role = role;
    assert.deepEqual(savedMusicBody(doc, "music"), expected);
  }
});
