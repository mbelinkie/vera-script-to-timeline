/* global AbortController, Response, structuredClone */
import assert from "node:assert/strict";
import { test } from "node:test";
import { audioChoice, audioIntent, matchesAudioPlacement, audioLevelIntent, matchesAudioLevelEdit, audioSettingsIntent, matchesAudioSettingsEdit, sourceAudioTimingEdit, scriptAudioTimingEdit, modeAudioTimingEdit, pickedAudioModeEdit, pickedAudioWord } from "../../packages/project-service-host/browser/next/z71-audio-placement.js";
import { captureSelection } from "../../packages/project-service-host/browser/next/z51-selection-model.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
const id = n => "11111111-2222-4333-8444-" + String(n).padStart(12, "0");
const projectId = id(1), researchProjectId = id(2), cueId = id(3);
const row = { id: id(4), version: 1, type: "narration", state: "active", text: "one two",
  primaryVisualSequence: { version: 1 }, tokens: [
    { id: id(5), value: "one", startOffset: 0, endOffset: 3 },
    { id: id(6), value: "two", startOffset: 4, endOffset: 7 },
  ] };
const doc = { id: id(7), projectId, activeDraft: { blocks: [row] }, rowEditRevision: 0 };
const target = captureSelection(doc, { rowId: row.id, text: row.text, selection: { start: 0, end: 7 } });
const clip = { kind: "clip", researchProjectId, clipId: id(8), clipVersion: 4 };
const pin = { researchClipAudio: { snapshot: { researchProjectId, clipId: clip.clipId, clipVersion: 4 } } };
const anchor = tokenId => ({ kind: "word", anchor: { tokenId } });
const cue = { id: cueId, role: "dialogue", source: pin, startRowId: row.id, endRowId: row.id,
  timing: { timelineIn: anchor(id(5)), timelineOut: anchor(id(6)) }, settings: { overlapPolicy: "allow_overlap" } };
test("audio preview only returns a WAV for the same current saved occurrence", async () => {
  const before = { ...doc, rowAudioSpans: [cue] };
  let release, started, current = true;
  const wait = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { started = resolve; });
  const calls = [];
  const writer = createScriptWriter({ projectId, head: { document: before, revision: 1, digest: "sha256:" + "0".repeat(64) },
    headers: {}, request: async (path, init) => {
      calls.push([path, JSON.parse(init.body)]); started(); await wait;
      return new Response(new Uint8Array(46), { headers: { "Content-Type": "audio/wav" } });
    } });
  const stale = writer.previewAudioRange(cue, undefined, () => current);
  await ready; current = false; release();
  assert.equal(await stale, null);
  assert.deepEqual(calls[0], ["/authoring/command", { document: before, expectedRowEditRevision: 0,
    command: { kind: "preview_row_audio_range", cueId, expectedRevision: 0 } }]);
  current = true;
  assert.equal((await writer.previewAudioRange(cue, undefined, () => current)).size, 46);
  const abort = new AbortController(); abort.abort();
  assert.equal(await writer.previewAudioRange(cue, abort.signal), null);
  assert.equal(calls.length, 2);
  assert.equal((await writer.previewAudioRange(cue, undefined, () => current, "source")).size, 46);
  assert.equal(calls.at(-1)[1].command.kind, "preview_row_audio_source");
  assert.equal(await writer.previewAudioRange(cue, undefined, () => current, "arbitrary"), null);
  assert.equal(calls.length, 3);
});
test("explicit mode conversion preserves the source and changes only three current pins", () => {
  const point = (token, affinity) => ({ kind: "word", anchor: { blockId: row.id, tokenId: token.id,
    quotedWord: token.value, anchorVersion: row.version, affinity } });
  const timelineIn = point(row.tokens[0], "before"), timelineOut = point(row.tokens[1], "after");
  const geometry = { sourceFrames: 100, sourceRange: { startFrame: 12, endFrame: 36 }, modeTimelineIn: timelineIn, modeTimelineOut: timelineOut };
  for (const timing of [undefined, { timelineIn, timelineOut, sourceInFrame: 12, sourceOutFrame: 36 },
    { timelineIn, timelineOut, sourceInFrame: 12 }]) {
    const saved = { ...cue, timing };
    if (!timing) delete saved.timing;
    const before = { ...doc, rowAudioSpans: [saved] };
    const fixed = modeAudioTimingEdit(before, saved, geometry, "fixed");
    assert.deepEqual(fixed, { kind: "timing", timing: { timelineIn, sourceInFrame: 12, sourceOutFrame: 36 } });
    const command = audioSettingsIntent(before, saved, fixed);
    const after = { ...before, rowEditRevision: 1, rowAudioSpans: [{ ...saved, timing: fixed.timing }] };
    assert.ok(matchesAudioSettingsEdit(before, after, command));
    const range = modeAudioTimingEdit(after, after.rowAudioSpans[0], geometry, "range-in");
    assert.deepEqual(range, { kind: "timing", timing: { timelineIn, timelineOut, sourceInFrame: 12 } });
    assert.deepEqual(modeAudioTimingEdit(before, saved, geometry, "range-out")?.timing, { timelineIn, timelineOut, sourceOutFrame: 36 });
    assert.equal(modeAudioTimingEdit(before, saved, { ...geometry, modeTimelineOut: null }, "range-in"), null);
    assert.equal(modeAudioTimingEdit(before, saved, geometry, "fixed", { startFrame: 25, endFrame: 101 }), null);
    assert.deepEqual(saved.timing, timing);
  }
});
test("fixed-length conversion with an unmeasured edge requires an explicit current word", () => {
  const timelineIn = { kind: "word", anchor: { blockId: row.id, tokenId: row.tokens[0].id,
    quotedWord: "one", anchorVersion: row.version, affinity: "before" } };
  const saved = { ...cue, timing: { timelineIn, sourceInFrame: 12, sourceOutFrame: 36 } };
  const before = { ...doc, rowAudioSpans: [saved] };
  const geometry = { sourceFrames: 100, sourceRange: { startFrame: 12, endFrame: 36 }, modeTimelineIn: timelineIn, modeTimelineOut: null };
  const target = { rowId: row.id, text: row.text, selection: { start: 5, end: 5 } };
  assert.equal(modeAudioTimingEdit(before, saved, geometry, "range-in"), null);
  assert.equal(pickedAudioModeEdit(before, saved, geometry, "range-in", "timelineOut", { ...target, text: "changed" }), null);
  const edit = pickedAudioModeEdit(before, saved, geometry, "range-in", "timelineOut", target);
  assert.equal(edit.timing.timelineOut.anchor.tokenId, row.tokens[1].id);
  assert.equal(edit.timing.sourceInFrame, 12);
  assert.deepEqual(edit.timing.timelineIn, timelineIn);
  assert.equal(Object.keys(edit.timing).length, 3);
});
test("legacy frame-pinned fixed length can collect two explicit words without an intermediate edit", () => {
  const saved = { ...cue, timing: { timelineIn: { kind: "frame", frame: 10 }, sourceInFrame: 12, sourceOutFrame: 36 } };
  const before = { ...doc, rowAudioSpans: [saved] };
  const geometry = { sourceFrames: 100, sourceRange: { startFrame: 12, endFrame: 36 }, modeTimelineIn: null, modeTimelineOut: null };
  const inTarget = { rowId: row.id, text: row.text, selection: { start: 1, end: 1 } };
  const outTarget = { rowId: row.id, text: row.text, selection: { start: 5, end: 5 } };
  const first = pickedAudioWord(before, "timelineIn", inTarget);
  assert.ok(first);
  assert.equal(modeAudioTimingEdit(before, saved, { ...geometry, modeTimelineIn: first }, "range-in"), null);
  const edit = pickedAudioModeEdit(before, saved, { ...geometry, modeTimelineIn: first }, "range-in", "timelineOut", outTarget);
  assert.equal(edit.timing.timelineIn.anchor.tokenId, row.tokens[0].id);
  assert.equal(edit.timing.timelineOut.anchor.tokenId, row.tokens[1].id);
  assert.equal(before.rowEditRevision, 0);
  assert.equal(saved.timing.timelineIn.kind, "frame");
});
test("word picking keeps exactly three points and resolves current narration tokens", () => {
  const point = (token, affinity) => ({ kind: "word", anchor: { blockId: row.id, tokenId: token.id,
    quotedWord: token.value, anchorVersion: row.version, affinity } });
  const saved = { ...cue, timing: { timelineIn: point(row.tokens[0], "before"), sourceInFrame: 2, sourceOutFrame: 25 } };
  const document = { ...doc, rowAudioSpans: [saved] };
  const pick = { rowId: row.id, text: row.text, selection: { start: 5, end: 5 } };
  assert.deepEqual(scriptAudioTimingEdit(document, saved, "timelineOut", pick), { kind: "timing", timing: {
    timelineOut: point(row.tokens[1], "after"), sourceInFrame: 2, sourceOutFrame: 25 } });
  assert.equal(scriptAudioTimingEdit(document, saved, "timelineOut", { ...pick, text: "stale" }), null);
  assert.deepEqual(pickedAudioWord(document, "timelineOut", { ...pick, selection: { start: 3, end: 3 } }), point(row.tokens[0], "after"));
  assert.equal(scriptAudioTimingEdit(document, saved, "timelineOut", { ...pick, selection: { start: 4, end: 7 } }), null);
  const range = { ...saved, timing: { timelineIn: point(row.tokens[0], "before"), timelineOut: point(row.tokens[0], "after"), sourceInFrame: 2 } };
  assert.deepEqual(scriptAudioTimingEdit({ ...doc, rowAudioSpans: [range] }, range, "timelineOut", pick), {
    kind: "timing", timing: { ...range.timing, timelineOut: point(row.tokens[1], "after") } });
});
test("catalog roles, identity, and stale/unavailable selections", () => {
  const selection = { researchProjectId, itemId: id(9), sourceVersion: 2, itemVersion: 3, title: "Audio" };
  for (const [role, expected] of [["sound_effect", "effects"], ["music", "music"], ["ambience", "ambience"], ["speech", "dialogue"]]) {
    const source = audioChoice({ status: "candidate", selection: { ...selection, role } }, researchProjectId);
    assert.equal(source.role, expected);
    assert.equal(audioIntent(source, doc, target, cueId, true).body.role, expected);
  }
  assert.equal(audioChoice({ status: "unavailable", selection }, researchProjectId), null);
  assert.equal(audioChoice({ status: "unassigned", selection }, researchProjectId).role, "music");
  assert.equal(audioIntent(clip, doc, target, cueId, false), null);
  const changed = structuredClone(doc); changed.activeDraft.blocks[0].version++;
  assert.equal(audioIntent(clip, changed, target, cueId, true), null);
});
test("direct clip uses a sealed prepare/insert and explicit overlap, never an invented acknowledgment", () => {
  const intent = audioIntent(clip, doc, target, cueId, true);
  assert.equal(intent.prepare, "research-clip-audio-prepare");
  assert.equal(intent.body.overlapPolicy, "allow_overlap");
  const next = { ...doc, rowEditRevision: 1, rowAudioSpans: [cue] };
  assert.ok(matchesAudioPlacement(doc, next, clip, cueId, intent.body.placement));
  assert.equal(matchesAudioPlacement(doc, { ...next, rowAudioSpans: [{ ...cue, settings: { narrationOverlapAcknowledged: true } }] },
    clip, cueId, intent.body.placement), false);
});
test("slow clip preparation leaves the authoring queue free; changed narration refuses insert", async () => {
  let release, started;
  const hold = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { started = resolve; });
  const calls = [];
  let n = 3;
  const writer = createScriptWriter({ projectId, head: { document: doc, revision: 1, digest: "sha256:" + "0".repeat(64) },
    headers: {}, newId: () => id(n++), request: async (path, init) => {
      calls.push(path);
      if (path.endsWith("research-clip-audio-prepare")) {
        started(); await hold;
        return { ok: true, json: async () => ({ ok: true, preparedReceipt: "sealed" }) };
      }
      if (path === "/authoring/command") {
        const changed = structuredClone(doc); changed.activeDraft.blocks[0].text = "one two!";
        changed.activeDraft.blocks[0].version++;
        return { ok: true, json: async () => ({ ok: true, document: changed }) };
      }
      if (init.method === "PUT") return { ok: true, json: async () => ({ revision: 2, digest: "sha256:" + "1".repeat(64) }) };
      throw Error("Unexpected request: " + path);
    } });
  const placement = writer.placeAudio(clip, target, { confirmed: true });
  await ready;
  try {
    assert.equal((await writer.edit(row.id, "one two", "one two!")).ok, true);
  } finally { release(); }
  assert.equal((await placement).ok, false);
  assert.ok(!calls.some(path => path.endsWith("research-clip-audio-insert")));
});

test("Full and Low change only the exact occurrence and preserve clip overlap provenance", () => {
  const before = { ...doc, rowAudioSpans: [cue, { ...structuredClone(cue), id: id(10) }] };
  const command = audioLevelIntent(before, cue, "low");
  assert.deepEqual(command, { kind: "edit_saved_row_audio", cueId, expectedRevision: 0,
    edit: { kind: "level", level: "low" } });
  const low = structuredClone(before);
  low.rowEditRevision++;
  low.rowAudioSpans[0].settings.level = "low";
  assert.ok(matchesAudioLevelEdit(before, low, command));
  assert.equal(audioLevelIntent(low, cue, "low"), null);
  const fullCommand = audioLevelIntent(low, low.rowAudioSpans[0], "full");
  const full = structuredClone(before); full.rowEditRevision = 2;
  assert.ok(matchesAudioLevelEdit(low, full, fullCommand));
  const wrong = structuredClone(low);
  wrong.rowAudioSpans[1].settings.level = "low";
  assert.equal(matchesAudioLevelEdit(before, wrong, command), false);
  delete wrong.rowAudioSpans[0].settings.overlapPolicy;
  assert.equal(matchesAudioLevelEdit(before, wrong, command), false);
  assert.equal(audioLevelIntent({ ...before, rowAudioSpans: [cue, cue] }, cue, "low"), null);
  const shared = { ...doc, rowAudioSpans: [cue, { ...cue, id: id(10) }] };
  const changedBoth = structuredClone(shared);
  changedBoth.rowEditRevision++;
  changedBoth.rowAudioSpans[0].settings.level = "low";
  assert.equal(matchesAudioLevelEdit(shared, changedBoth, command), false);
  assert.equal(matchesAudioLevelEdit(shared, low, command), true);
});

test("saved audio level edits use the row revision, ordinary save and exact Undo", async () => {
  const before = { ...doc, rowAudioSpans: [cue] };
  const requests = [];
  let revision = 1;
  const writer = createScriptWriter({ projectId, head: { document: before, revision,
    digest: "sha256:" + "0".repeat(64) }, headers: {}, request: async (path, init) => {
      const body = JSON.parse(init.body);
      requests.push({ path, method: init.method, body });
      if (path === "/authoring/command") {
        assert.deepEqual(body.command, audioLevelIntent(before, cue, "low"));
        assert.equal(body.expectedRowEditRevision, 0);
        const next = structuredClone(body.document);
        next.rowEditRevision++;
        next.rowAudioSpans[0].settings.level = "low";
        return { ok: true, json: async () => ({ ok: true, document: next }) };
      }
      assert.equal(init.method, "PUT");
      return { ok: true, json: async () => ({ revision: ++revision, digest: "sha256:" + "1".repeat(64) }) };
    } });
  assert.equal((await writer.setAudioLevel(cue, "low")).ok, true);
  await writer.settled();
  assert.equal(writer.read().save, "saved");
  assert.equal(writer.read().document.rowAudioSpans[0].settings.level, "low");
  assert.equal(writer.read().undo.at(-1).label, "Change audio level");
  assert.equal((await writer.setAudioLevel(cue, "full")).ok, false);
  assert.equal(requests.filter(r => r.path === "/authoring/command").length, 1);
  await writer.undo();
  await writer.settled();
  assert.deepEqual(writer.read().document.rowAudioSpans, before.rowAudioSpans);
  assert.equal(requests.filter(r => r.method === "PUT").length, 2);
});

test("three timing pins and paired fades admit only the requested saved occurrence", () => {
  const before = { ...doc, rowAudioSpans: [cue, { ...structuredClone(cue), id: id(10) }] };
  const word = (token, affinity) => ({ kind: "word", anchor: { blockId: row.id, tokenId: token.id,
    quotedWord: token.value, anchorVersion: row.version, affinity } });
  const timing = { timelineIn: word(row.tokens[0], "before"), timelineOut: word(row.tokens[1], "after"), sourceInFrame: 12 };
  const command = audioSettingsIntent(before, cue, { kind: "timing", timing });
  assert.ok(command);
  const next = structuredClone(before); next.rowEditRevision++;
  next.rowAudioSpans[0].timing = timing;
  assert.ok(matchesAudioSettingsEdit(before, next, command));
  assert.equal(audioSettingsIntent(before, cue, { kind: "timing", timing: { ...timing, sourceOutFrame: 24 } }), null);
  assert.equal(audioSettingsIntent(before, cue, { kind: "timing", timing: { ...timing, timelineIn: word(row.tokens[0], "after") } }), null);
  const fades = audioSettingsIntent(next, next.rowAudioSpans[0], { kind: "fades", fadeInMs: 100, fadeOutMs: 200 });
  const faded = structuredClone(next); faded.rowEditRevision++;
  Object.assign(faded.rowAudioSpans[0].settings, { fadeInMs: 100, fadeOutMs: 200 });
  assert.ok(matchesAudioSettingsEdit(next, faded, fades));
  faded.rowAudioSpans[1].settings.fadeInMs = 100;
  assert.equal(matchesAudioSettingsEdit(next, faded, fades), false);
});

test("verified settings edit saves and undoes exactly once", async () => {
  const before = { ...doc, rowAudioSpans: [cue] };
  let revision = 1, saves = 0;
  const writer = createScriptWriter({ projectId, head: { document: before, revision,
    digest: "sha256:" + "0".repeat(64) }, headers: {}, request: async (path, init) => {
      const body = JSON.parse(init.body);
      if (path === "/authoring/command") {
        const next = structuredClone(body.document); next.rowEditRevision++;
        assert.equal(body.command.edit.kind, "fades");
        Object.assign(next.rowAudioSpans[0].settings, { fadeInMs: 100, fadeOutMs: 200 });
        return { ok: true, json: async () => ({ ok: true, document: next }) };
      }
      assert.equal(init.method, "PUT"); saves++;
      return { ok: true, json: async () => ({ revision: ++revision, digest: "sha256:" + "1".repeat(64) }) };
    } });
  assert.equal((await writer.setAudioSettings(cue, { kind: "fades", fadeInMs: 100, fadeOutMs: 200 })).ok, true);
  await writer.settled();
  assert.equal(writer.read().undo.at(-1).label, "Change audio fades");
  assert.equal(writer.read().document.rowAudioSpans[0].settings.fadeOutMs, 200);
  await writer.undo(); await writer.settled();
  assert.deepEqual(writer.read().document.rowAudioSpans, before.rowAudioSpans);
  assert.equal(saves, 2);
});

test("verified source pins swap in a range and preserve fixed-length script pins", () => {
  const word = (token, affinity) => ({ kind: "word", anchor: { blockId: row.id, tokenId: token.id,
    quotedWord: token.value, anchorVersion: row.version, affinity } });
  const timelineIn = word(row.tokens[0], "before"), timelineOut = word(row.tokens[1], "after");
  const saved = { ...cue, timing: { timelineIn, timelineOut, sourceInFrame: 12 } };
  const before = { ...doc, rowAudioSpans: [saved] };
  const geometry = { sourceFrames: 120 };
  const switched = sourceAudioTimingEdit(before, saved, geometry, "sourceOutFrame", 48);
  assert.deepEqual(switched, { kind: "timing", timing: { timelineIn, timelineOut, sourceOutFrame: 48 } });
  assert.deepEqual(sourceAudioTimingEdit(before, saved, geometry, "sourceInFrame", 13)?.timing,
    { timelineIn, timelineOut, sourceInFrame: 13 });
  assert.equal(sourceAudioTimingEdit(before, saved, geometry, "sourceOutFrame", 121), null);
  assert.equal(sourceAudioTimingEdit(before, saved, {}, "sourceOutFrame", 48), null);
  assert.equal(sourceAudioTimingEdit(before, saved, geometry, "sourceInFrame", 12), null);
  const fixed = { ...saved, timing: { timelineIn, sourceInFrame: 12, sourceOutFrame: 48 } };
  const fixedDoc = { ...doc, rowAudioSpans: [fixed] };
  assert.deepEqual(sourceAudioTimingEdit(fixedDoc, fixed, geometry, "sourceOutFrame", 50)?.timing,
    { timelineIn, sourceInFrame: 12, sourceOutFrame: 50 });
  assert.equal(sourceAudioTimingEdit(fixedDoc, fixed, geometry, "sourceInFrame", 48), null);
  const stale = structuredClone(before); stale.activeDraft.blocks[0].version++;
  assert.equal(sourceAudioTimingEdit(stale, stale.rowAudioSpans[0], geometry, "sourceOutFrame", 48), null);
  assert.deepEqual(saved.timing, { timelineIn, timelineOut, sourceInFrame: 12 });
});
