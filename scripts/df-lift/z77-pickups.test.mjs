import assert from "node:assert/strict";
import { test } from "node:test";
import { checkedPickups, contextParts, firstWords, otherWarnings, passageCount, passageReasons, pickupRequest, readBlocks, readNoMore,
  readToo, recordingStatusKey, unlabeledPassages } from "../../packages/project-service-host/browser/next/z77-pickups-model.js";
import { defaultPrompterOptions } from "../../packages/project-service-host/browser/next/z77-prompter-model.js";

const digest = "sha256:" + "a".repeat(64), head = { projectId: "p", revision: 7, digest };
const line = (id, text, readCamera = "on_camera") => ({ id, rowId: "row", endTokenId: id + "-end", text, readCamera, cameraCues: [{ offset: 0, camera: readCamera }] });
const entry = over => ({ kind: "changed", picture: "on_camera", sentences: 1, hasTakes: true, cutaway: null, availability: "available",
  changedAt: null, addedAt: null, recordedOn: null, ...over });
const passage = (lines, readText, over = {}) => ({ id: lines[0].id, included: true, entries: [entry()], lines, addedLineIds: [], before: null, after: null, section: null, readText, ...over });
const script = (...passages) => ({ ...head, text: "", textSha256: digest, canCreate: true, unlisted: 0, warnings: [], lastShotOn: null, needed: [], hasWords: true, passages });
const joined = blocks => blocks.map(block => block.kind === "note" ? block.text : block.parts.map(({ text }) => text).join("")).join("\n");

test("asks only for which saved lines to read, never with words", () => {
  const request = pickupRequest(head, defaultPrompterOptions(), { a: { excluded: true } });
  assert.deepEqual(request, { expectedRevision: 7, expectedDigest: digest, settings: { includeSectionNavigation: false, includeBeatNumbers: false,
    includeNonSpokenAnnotations: true }, pickups: { includeContext: true, choices: { a: { excluded: true } } } });
});

test("an answer for another version, or a damaged one, is refused", () => {
  const good = script(passage([line("a", "One.")], "[OC] One."));
  assert.equal(checkedPickups(good, head), good);
  for (const bad of [{ revision: 8 }, { digest: "x" }, { text: null }, { textSha256: "" }, { canCreate: 1 }, { passages: null }, { needed: null },
    { passages: [{ ...good.passages[0], lines: [] }] }, { passages: [{ ...good.passages[0], entries: [] }] }, { passages: [{ ...good.passages[0], after: {} }] }]) {
    assert.throws(() => checkedPickups({ ...good, ...bad }, head), undefined, JSON.stringify(bad));
  }
});

test("a saved pickup receipt matches the same recording status even when its JSON keys moved", () => {
  const entries = [{ kind: "pickup", pickups: [{ id: "p", note: "Again" }] }, { kind: "changed" }];
  const receipt = [{ pickups: [{ note: "Again", id: "p" }], kind: "pickup" }, { kind: "changed" }];
  assert.equal(recordingStatusKey(entries), recordingStatusKey(receipt));
  assert.notEqual(recordingStatusKey(entries), recordingStatusKey(receipt.toReversed()));
  assert.notEqual(recordingStatusKey(entries), recordingStatusKey([{ kind: "changed" }, { kind: "changed" }]));
});

test("reasons use the Recording panel's words, and a shoot day stays that day in any time zone", () => {
  const now = new Date(2026, 11, 20);
  const say = (...entries) => passageReasons({ entries }, "2026-11-14", now).map(({ name, facts }) => name + " " + facts);
  assert.deepEqual(say(entry({ kind: "pickup", recordedOn: "2026-11-14" })), ["Marked for pickup · On camera · Recorded 14 Nov"]);
  assert.deepEqual(say(entry({ kind: "pickup" })), ["Marked for pickup · On camera · Recorded"]);
  assert.deepEqual(say(entry({ kind: "never_recorded", picture: null, hasTakes: false, sentences: 5 })), ["Not recorded · Visual not chosen · 5 sentences"]);
  assert.deepEqual(say(entry({ kind: "video_missing", cutaway: { side: "before" } }), entry({ kind: "video_missing" }), entry({ kind: "pickup", recordedOn: "2025-01-01" })),
    ["Presenter video needed · On camera · Voice recorded · cutaway ends earlier", "Marked for pickup · On camera · Recorded 1 Jan 2025"]);
});

test("the page draws the text to read as it is, and knows which sentence each part belongs to", () => {
  const read = "[NOTE: Slower, on “go.”]\n[OC] [turns] We go “now.” [VO] [beat] Then [softly] we stop. [waves] [OC] Last one.";
  const drawn = readBlocks(passage([line("a", "We go “now.”"), line("b", "Then we stop.", "voiceover"), line("c", "Last one.", "unresolved")], read));
  assert.equal(joined(drawn), read);
  assert.deepEqual(drawn[0], { kind: "note", text: "[NOTE: Slower, on “go.”]" });
  assert.deepEqual(drawn[1].parts.filter(({ kind }) => kind !== "space").map(({ kind, text, line: at, unresolved }) => [kind, text, at, ...unresolved ? [true] : []]), [
    ["camera", "[OC]", 0], ["direction", "[turns]", 0], ["spoken", "We go “now.”", 0], ["camera", "[VO]", 1], ["direction", "[beat]", 1],
    ["spoken", "Then", 1], ["direction", "[softly]", 1], ["spoken", "we stop.", 1], ["direction", "[waves]", 1],
    ["camera", "[OC]", 2, true], ["spoken", "Last one.", 2]]);
  // Two sentences with no cue between them, a note in the middle, and one that meets the next with no space.
  assert.deepEqual(readBlocks(passage([line("a", "One."), line("b", "Two.")], "[OC] One. Two."))[0].parts.slice(-3).map(({ text, line: at }) => [text, at]),
    [["One.", 0], [" ", 0], ["Two.", 1]]);
  assert.deepEqual(readBlocks(passage([line("a", "One."), line("b", "Two.")], "[OC] One.Two."))[0].parts.slice(-2).map(({ text, line: at }) => [text, at]), [["One.", 0], ["Two.", 1]]);
  const middle = "[OC] One.\n[NOTE: Up.]\nTwo.";
  assert.deepEqual(readBlocks(passage([line("a", "One."), line("b", "Two.")], middle)).map(({ kind }) => kind), ["read", "note", "read"]);
  assert.equal(joined(readBlocks(passage([line("a", "One."), line("b", "Two.")], middle))), middle);
});

test("a grey line has a badge at its start and at each cut", () => {
  assert.deepEqual(contextParts({ text: "At the pier.", cameraCues: [{ offset: 0, camera: "voiceover" }, { offset: 7, camera: "on_camera" }] }),
    [{ camera: "voiceover" }, { text: "At the " }, { camera: "on_camera" }, { text: "pier." }]);
});

test("Read this too moves out by one, and Don't read this also drops what was only there beside it", () => {
  const five = ["a", "b", "c", "d", "e"].map(id => line(id, id));
  const now = passage(five, "", { addedLineIds: ["a", "b", "d", "e"] });
  assert.deepEqual(readToo(now, "before"), { before: 3 });
  assert.deepEqual(readToo(now, "after"), { after: 3 });
  assert.deepEqual(readNoMore(now, "a"), { before: 1 });
  assert.deepEqual(readNoMore(now, "b"), { before: 0 });
  assert.deepEqual(readNoMore(now, "d"), { after: 0 });
  assert.deepEqual(readNoMore(now, "e"), { after: 1 });
});

test("only a passage that will be read is warned about, and other warnings are said once", () => {
  const open = passage([line("a", "Known."), line("b", "The final maintenance report arrived two weeks after.", "unresolved")], "");
  const value = script(open, { ...open, id: "x", included: false });
  assert.deepEqual(unlabeledPassages(value).map(({ name, item }) => [name, item.blockId, item.passage.startTokenId]), [["The final maintenance report arrived …", "row", "b"]]);
  assert.equal(passageCount(value), "1 of 2 passages");
  assert.equal(passageCount(script()), "0 passages");
  assert.equal(firstWords(open), "“Known. The final maintenance report arrived two weeks after.”");
  const warning = { code: "PROMPTER_DIRECTION_UNCLEAR", message: "Some words", blockId: "row" };
  assert.deepEqual(otherWarnings({ warnings: [{ code: "PROMPTER_HOST_VISIBILITY_UNRESOLVED", message: "x" }, warning, warning] }), ["Some words"]);
});
