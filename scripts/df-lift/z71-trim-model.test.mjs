import assert from "node:assert/strict";
import { test } from "node:test";
import { duration, fadeFrames, fadeMs, parseDuration, quoteWord, rulerTicks, scriptWords, timecode, trimModel, visibleFrames, zoomed } from "../../packages/project-service-host/browser/next/z71-trim-model.js";

const film = { numerator: 24, denominator: 1 };
function row(id, text) {
  let at = 0;
  return { id, type: "narration", state: "active", version: 1, text, tokens: text.split(" ").map((chunk, i) => {
    const value = chunk.replace(/[.,]$/u, ""), token = { id: id + i, value, spoken: true, startOffset: at, endOffset: at + value.length };
    at += chunk.length + 1;
    return token;
  }) };
}
// S17 r11's own sample script and sounds.
const script = { activeDraft: { blocks: [row("a", "In Malmö, twenty-five acts made the final."),
  row("b", "Then the twelfth act walked out. Nemo sang The Code, and the juries were sold."),
  row("c", "The scoreboard flipped twice before midnight."), row("d", "By the last televote, the margin was nine points.")] } };
const words = scriptWords(script);
const pin = (index, affinity) => ({ kind: "word", anchor: { blockId: words[index].rowId, tokenId: words[index].token.id,
  quotedWord: words[index].token.value, anchorVersion: 1, affinity } });
const geometry = (inWord, outWord, script, source, extra = {}) => ({ frameRate: film, programEndFrame: 698, sourceFrames: 4320,
  modeTimelineIn: pin(inWord, "before"), modeTimelineOut: pin(outWord, "after"), scriptRange: { startFrame: script[0], endFrame: script[1] },
  recordRange: { startFrame: script[0], endFrame: script[1] }, sourceRange: { startFrame: source[0], endFrame: source[1] },
  shortfall: null, fadeInFrames: 0, fadeOutFrames: 0, maxFadeMs: 6000, ...extra });

test("times, lengths and typed fades read as S17 r11 writes them", () => {
  assert.deepEqual([4032, 4320, 1140, -5].map(f => timecode(f, 24)), ["2:48:00", "3:00:00", "0:47:12", "−0:00:05"]);
  assert.deepEqual([0, 12, 36, 302, 1440, 1464].map(f => duration(f, 24)), ["0 f", "12 f", "1 s 12 f", "12 s 14 f", "1 min 0 s", "1 min 1 s"]);
  assert.deepEqual(["12", "12 f", "1.5 s", "1 s 6 f", "1:06", "Off", "0", "soon", "-3", ""].map(t => parseDuration(t, 24)),
    [12, 12, 36, 30, 30, 0, 0, null, null, null]);
});

test("every fade length survives being saved in milliseconds, at every supported rate", () => {
  for (const rate of [film, { numerator: 24000, denominator: 1001 }, { numerator: 25, denominator: 1 }, { numerator: 30000, denominator: 1001 }, { numerator: 60, denominator: 1 }]) {
    for (let frames = 0; frames <= 190; frames++) {
      const ms = fadeMs(frames, rate);
      // The compiler rounds the saved milliseconds up to a frame.
      assert.equal(Math.ceil(ms * rate.numerator / (1000 * rate.denominator)), frames, rate.numerator + ": " + frames);
    }
    // Half of a cue in frames always fits the limit the host reports in milliseconds.
    for (const cue of [1, 2, 7, 24, 101]) {
      const maxMs = Math.floor(cue * 1000 * rate.denominator / (2 * rate.numerator));
      assert.ok(fadeMs(fadeFrames(maxMs, rate), rate) <= maxMs);
    }
  }
});

test("words keep their punctuation, and a repeated word takes a neighbour", () => {
  const find = text => words.findIndex(word => word.text === text);
  assert.equal(quoteWord(words, find("sold.")), "“sold.”");
  assert.equal(quoteWord(words, words.findIndex(({ rowId, token }) => rowId === "c" && token.id === "c0")), "“The scoreboard…”");
  assert.equal(quoteWord(words, find("Malmö,")), "“Malmö”");
});

test("a range to the end of the file reads as r11 2a", () => {
  const cue = { settings: {}, timing: { timelineIn: pin(22, "before"), timelineOut: pin(words.length - 1, "after"), sourceOutFrame: 4320 } };
  const model = trimModel(script, cue, { ...geometry(22, words.length - 1, [396, 698], [4018, 4320]), displayFilename: "scoreboard-tension.wav" });
  assert.equal(model.heading, "Audio file · scoreboard-tension.wav · 3:00:00");
  assert.equal(model.sentence, "Plays from “The scoreboard…” to End of video, 12 s 14 f of audio ending at End of file.");
  assert.deepEqual(model.pinned, { tIn: true, tOut: true, sIn: false, sOut: true });
  assert.deepEqual(model.sources.map(({ value, sub }) => [value, sub]), [["2:47:10", "VERA · calculated"], ["3:00:00", "End of file"]]);
  // An internal id is never shown as a file name.
  assert.equal(trimModel(script, cue, { ...geometry(22, words.length - 1, [396, 698], [4018, 4320]),
    displayFilename: "558cfc10-0fbe-5335-8c23-cf85f4b12073.wav" }).heading, "Audio file · 3:00:00");
});

test("a fixed length ending on a word reads as r11 3b", () => {
  const cue = { settings: {}, source: { researchClipAudio: {} }, timing: { sourceInFrame: 1140, sourceOutFrame: 1176, timelineOut: pin(21, "after") } };
  const model = trimModel(script, cue, { ...geometry(19, 21, [360, 396], [1140, 1176]), sourceFrames: 3120, onWordEdge: { before: true, after: true } });
  assert.equal(model.heading, "Footage clip · sound only · 2:10:00");
  assert.equal(model.sentence, "Plays 0:47:12–0:49:00 (1 s 12 f) ending after “sold.”.");
  assert.deepEqual(model.pinned, { tIn: false, tOut: true, sIn: true, sOut: true });
  assert.equal(model.script[0].sub, "VERA · start · 0:15:00");
});

test("each shortfall is named on the side where the sound is missing", () => {
  const range = { settings: {}, timing: { timelineIn: pin(0, "before"), timelineOut: pin(12, "after"), sourceOutFrame: 252 } };
  const start = trimModel(script, range, { ...geometry(0, 12, [0, 302], [0, 252]), sourceFrames: 252,
    recordRange: { startFrame: 50, endFrame: 302 }, shortfall: { uncoveredStartFrames: 50, cutOffFrames: 0, cutOffAtStart: false } });
  assert.deepEqual(start.warning, { head: "⚠ 50 f (2.1s) at the start has no audio", text: "The file is 10 s 12 f; the cue is 12 s 14 f." });
  assert.equal(start.edgeNote.text, "← 50 f (2.1s) with no audio before the file starts");
  assert.equal(start.sources[0].sub, "VERA · held at file start");
  const open = { settings: {}, timing: { timelineIn: pin(0, "before"), timelineOut: pin(12, "after"), sourceInFrame: 0 } };
  const end = trimModel(script, open, { ...geometry(0, 12, [0, 302], [0, 252]), sourceFrames: 252, recordRange: { startFrame: 0, endFrame: 252 } });
  assert.equal(end.warning.head, "⚠ 50 f (2.1s) at the end has no audio");
  assert.equal(end.edgeNote.side, "right");
  const fixed = { settings: {}, timing: { sourceInFrame: 0, sourceOutFrame: 100, timelineOut: pin(0, "after") } };
  const cut = trimModel(script, fixed, { ...geometry(0, 0, [-76, 24], [76, 100]), shortfall: { uncoveredStartFrames: 0, cutOffFrames: 76, cutOffAtStart: true } });
  assert.equal(cut.warning.head, "⚠ 76 f (3.2s) is cut off before the video starts");
  assert.equal(cut.sentence, "Plays 0:00:00–0:04:04 (4 s 4 f) ending after “In”.");
  assert.deepEqual([cut.script[0].value, cut.play.in], ["Before the video", 76]);
});

test("the waveform zooms around the playhead, down to one second, and back out", () => {
  let view = null;
  for (const span of [2880, 1440, 720, 240]) { view = zoomed(view, 4320, 24, 4018, 1); assert.equal(view.span, span); }
  assert.ok(view.start <= 4018 && view.start + view.span >= 4018);
  for (let i = 0; i < 5; i++) view = zoomed(view, 4320, 24, 4018, 1);
  assert.equal(view.span, 24);
  for (let i = 0; i < 9; i++) view = zoomed(view, 4320, 24, 4018, -1);
  assert.equal(view, null);
  assert.deepEqual(visibleFrames(null, 4320), { start: 0, span: 4320 });
  assert.deepEqual(rulerTicks(visibleFrames(null, 4320), 514, 24).map(tick => tick.text), ["0:00:00", "1:00:00", "2:00:00"]);
});
