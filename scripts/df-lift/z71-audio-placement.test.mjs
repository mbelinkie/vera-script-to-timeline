import assert from "node:assert/strict";
import { test } from "node:test";
import { audioChoice, audioIntent, matchesAudioPlacement } from "../../packages/project-service-host/browser/next/z71-audio-placement.js";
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
