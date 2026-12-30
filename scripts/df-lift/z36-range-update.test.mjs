/* global structuredClone */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
import { footageOccurrences } from "../../packages/project-service-host/browser/next/z31-footage-model.js";
import { cardForUse, mediaUnbuildable, playedText, rangeFailure, rangePair, savedRangeUse, shortfallText }
  from "../../packages/project-service-host/browser/next/z36-range-model.js";

const projectId = "11111111-2222-4333-8444-555555555555";
const pin = (clipVersion, exportStartMs, exportEndMs) => ({ researchProjectId: "p", clipId: "c", clipVersion,
  video: { title: "Pilot boat" }, loggedSelection: { exportStartMs, exportEndMs } });
const cut = version => ({ clipId: "c", clipVersion: version, mediaReferenceId: "m" + version, loggedStartFrame: 0, loggedEndFrame: 192 });
const visual = (id, version = 3, range = { startFrame: 48, durationFrames: 96 }) => ({ type: "visual_only", id, version: 1,
  payload: { kind: "visual", payloadId: id + "-payload", pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: "m3" } },
  researchClip: pin(version, 24_000, 32_000), frameBinding: cut(version), visualOnlyTiming: { selectedSourceRange: range } });
const words = text => ({ type: "narration", id: "words", state: "active", text });
const doc = (...blocks) => ({ id: "document", projectId, activeDraft: { blocks } });
const digest = n => "sha256:" + n.toString(16).padStart(64, "0");
const view = { occurrenceId: "clip", researchProjectId: "p", clipId: "c",
  saved: { clipVersion: 3 }, changed: { clipVersion: 4, startMs: 134_000, endMs: 142_000 } };

// Revisions are stored whole, as the service stores them. `answer` may replace one choice's reply.
function host(first) {
  const revisions = [first], receipts = new Map(), calls = [];
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => structuredClone(body) });
  const store = next => { revisions.push(structuredClone(next)); return { revision: revisions.length - 1, digest: digest(revisions.length - 1) }; };
  const state = { revisions, calls, answer: null, version: 4 };
  state.request = async (path, init) => {
    const body = init.body && JSON.parse(init.body);
    calls.push({ path, method: init.method, body });
    if (path === "/authoring/command") {
      const next = structuredClone(body.document), row = next.activeDraft.blocks.find(item => item.id === body.command.rowId);
      row.text = row.text.slice(0, body.command.startOffset) + body.command.insertedText + row.text.slice(body.command.endOffset);
      return reply(200, { ok: true, document: next });
    }
    if (path.endsWith("/document")) {
      if (init.method === "GET") return reply(200, { revision: revisions.length - 1, digest: digest(revisions.length - 1), document: revisions.at(-1) });
      const versions = d => d.activeDraft.blocks.map(row => row.researchClip?.clipVersion);
      // An ordinary save can never move a clip to another Research version.
      if (JSON.stringify(versions(body.document)) !== JSON.stringify(versions(revisions.at(-1)))) return reply(409, { error: "version_conflict" });
      return reply(200, store(body.document));
    }
    const scripted = state.answer?.(body);
    if (body.expectedRevision !== revisions.length - 1 && !receipts.has(body.clientMutationId)) return reply(409, { error: "version_conflict" });
    if (path.endsWith("/undo")) {
      if (scripted) return reply(...scripted);
      return reply(200, store(revisions[body.originalRevision]));
    }
    if (scripted && scripted !== "lost") return reply(...scripted);
    if (body.expectedLatestVersion !== state.version) return reply(409, { error: "version_conflict" });
    if (body.choice === "keep") return reply(200, { unchanged: true });
    if (!receipts.has(body.clientMutationId)) {
      const next = structuredClone(revisions.at(-1)), row = [...next.activeDraft.blocks, ...(next.stash ?? []).flatMap(bundle => bundle.rows)].find(item => item.id === "clip");
      row.researchClip = pin(4, 134_000, 142_000);
      delete row.frameBinding; delete row.visualOnlyTiming.selectedSourceRange;
      receipts.set(body.clientMutationId, { ...store(next), undoProof: "proof-" + body.expectedRevision });
    }
    if (scripted === "lost") throw new TypeError("network");
    return reply(200, receipts.get(body.clientMutationId));
  };
  return state;
}
function open() {
  const first = doc(words("The harbor"), visual("clip"), visual("other"));
  const service = host(first);
  let id = 0;
  const writer = createScriptWriter({ projectId, head: { document: first, revision: 0, digest: digest(0) }, headers: {},
    request: service.request, newId: () => "id-" + ++id });
  return { writer, service, first };
}
const labels = writer => writer.read().undo.map(({ label }) => label);

test("Use changes one use in one revision and one Undo restores it exactly", async () => {
  const { writer, service, first } = open();
  const result = await writer.rangeChoice("update", view, { selector: "card" });
  assert.equal(result.ok, true);
  assert.equal(service.revisions.length, 2);
  assert.deepEqual(labels(writer), ["Use changed range"]);
  const [text, clip, other] = writer.read().document.activeDraft.blocks;
  assert.equal(clip.researchClip.clipVersion, 4);
  assert.equal(clip.visualOnlyTiming.selectedSourceRange, undefined);
  assert.deepEqual([text, other], [first.activeDraft.blocks[0], first.activeDraft.blocks[2]]);
  const undone = await writer.undo();
  assert.equal(undone.ok, true);
  assert.deepEqual(undone.focus, { selector: "card" });
  assert.deepEqual(writer.read().document, first);
  assert.equal(writer.read().save, "saved");
  assert.equal(service.revisions.length, 3);
  assert.equal(service.calls.some(call => call.method === "PUT"), false);
});

test("Undo and Redo cross a range change among ordinary edits, one step at a time", async () => {
  const { writer, service, first } = open();
  await writer.edit("words", "The harbor", "The harbor light");
  await writer.rangeChoice("update", view);
  await writer.edit("words", "The harbor light", "The harbor light is green");
  await writer.settled();
  const last = writer.read().document;
  assert.deepEqual(labels(writer), ["Edit narration", "Use changed range", "Edit narration"]);
  assert.equal((await writer.undo(3)).ok, true);
  await writer.settled();
  assert.deepEqual(writer.read().document, first);
  assert.deepEqual([writer.read().save, writer.read().undo.length, writer.read().redo.length], ["saved", 0, 1]);
  assert.equal((await writer.redo()).ok, true);
  await writer.settled();
  assert.deepEqual(writer.read().document, last);
  assert.equal(writer.read().save, "saved");
  assert.equal(service.revisions.at(-1).activeDraft.blocks[1].researchClip.clipVersion, 4);
});

test("Redo asks again, so a newer range or lost access is refused and nothing moves", async () => {
  const { writer, service, first } = open();
  await writer.rangeChoice("update", view);
  await writer.undo();
  service.version = 5;
  assert.equal((await writer.redo()).ok, false);
  assert.deepEqual(writer.read().document, first);
  assert.equal(writer.read().redo.length, 1);
  assert.equal(writer.read().writable, true);
});

test("Keep writes nothing and adds no Undo step", async () => {
  const { writer, service, first } = open();
  assert.equal((await writer.rangeChoice("keep", view)).ok, true);
  assert.equal(service.revisions.length, 1);
  assert.equal("clientMutationId" in service.calls[0].body, false);
  assert.deepEqual([writer.read().document, labels(writer)], [first, []]);
});

test("denied, stale and unconfirmed choices leave the saved use and the writer usable", async () => {
  for (const [status, body, failure] of [[403, { error: "action_not_allowed" }, "denied"], [409, { error: "version_conflict" }, "stale"],
    [409, { error: "version_conflict", operationCode: "YOUTUBE_PRESENTATION_REVIEW_REQUIRED" }, "presentation"],
    [503, { error: "service_unavailable" }, "unconfirmed"]]) {
    const { writer, service, first } = open();
    service.answer = () => [status, body];
    assert.deepEqual(await writer.rangeChoice("update", view), { ok: false, failure });
    assert.deepEqual(writer.read().document, first);
    assert.deepEqual([labels(writer), writer.read().save, writer.read().writable], [[], "saved", true]);
  }
});

test("a lost answer is replayed with the same mutation; a second loss locks the writer", async () => {
  const once = open();
  let lost = false;
  once.service.answer = () => { if (!lost) { lost = true; return "lost"; } return null; };
  assert.equal((await once.writer.rangeChoice("update", view)).ok, true);
  assert.equal(once.service.revisions.length, 2);
  const ids = once.service.calls.filter(call => call.body?.choice).map(call => call.body.clientMutationId);
  assert.deepEqual([ids.length, new Set(ids).size], [2, 1]);

  const twice = open();
  twice.service.answer = () => "lost";
  assert.equal((await twice.writer.rangeChoice("update", view)).failure, "uncertain");
  assert.equal(twice.writer.read().writable, false);
  assert.match(twice.writer.read().message, /could not be confirmed/u);
});

test("each listed use finds its own card, including an attached clip's projected picture", () => {
  const slot = { ...visual("x").payload, payloadId: "projected", researchClip: pin(3, 24_000, 32_000), frameBinding: cut(3) };
  const note = { ...words("Look"), id: "note", tokens: [], attachedFootage: { clip: visual("attached") },
    primaryVisualSequence: { slots: [{ id: "slot", kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" }, payload: slot }] } };
  const document = doc(visual("clip"), note), cards = footageOccurrences(document);
  const find = (occurrenceId, kind, rowId) => cardForUse(cards, { occurrenceId, location: { kind, rowId } }, document)?.payloadId;
  assert.equal(find("clip", "active_visual", "clip"), "clip-payload");
  assert.equal(find("attached", "active_attachment", "note"), "projected");
  assert.equal(find("clip", "stash_visual", "clip"), undefined);
  assert.equal(find("gone", "active_visual", "gone"), undefined);
});

test("ranges read on the source clock, with tenths only when whole seconds hide the change", () => {
  assert.deepEqual(playedText(savedRangeUse(doc(visual("clip")), "clip")),
    { plays: "Plays 00:26–00:30", note: "Trimmed from logged 00:24–00:32" });
  assert.deepEqual(playedText(savedRangeUse(doc(visual("clip", 3, { startFrame: 0, durationFrames: 192 })), "clip")),
    { plays: "Plays 00:24–00:32", note: "Full logged range" });
  assert.deepEqual(rangePair({ startMs: 26_000, endMs: 30_000 }, { startMs: 134_000, endMs: 142_000 }),
    { saved: "00:26–00:30", changed: "02:14–02:22" });
  assert.deepEqual(rangePair({ startMs: 1_000, endMs: 4_000 }, { startMs: 1_400, endMs: 4_300 }),
    { saved: "00:01.0–00:04.0", changed: "00:01.4–00:04.3" });
});

test("the deterministic media refusal explains the actual sound lead limit", () => {
  assert.equal(mediaUnbuildable("00:24–00:32"),
    "Media for 00:24–00:32 can’t be built because its sound starts more than one video frame before its picture. The clip range is saved.");
});

test("a range shorter than its narration is named before the choice", () => {
  assert.match(shortfallText({ needSeconds: 5 }, { startMs: 0, endMs: 3000 }), /^About 2\.0s shorter/u);
  assert.equal(shortfallText({ needSeconds: 3 }, { startMs: 0, endMs: 3000 }), "");
  assert.equal(shortfallText({ needSeconds: null }, { startMs: 0, endMs: 10 }), "");
  assert.equal(rangeFailure(500, null), "unconfirmed");
});

test("a saved Stash occurrence has its own pin and trim and uses the same guarded Undo", async () => {
  const clip = visual("clip"), other = visual("other");
  const first = { ...doc(words("The harbor")), stash: [{ id: "bundle", rows: [clip, other] }] };
  const service = host(first);
  let id = 0;
  const writer = createScriptWriter({ projectId, head: { document: first, revision: 0, digest: digest(0) },
    headers: {}, request: service.request, newId: () => "stash-" + ++id });
  assert.equal(savedRangeUse(first, "CLIP").pin.clipVersion, 3);
  assert.deepEqual(savedRangeUse(first, "clip").range, clip.visualOnlyTiming.selectedSourceRange);
  assert.equal(cardForUse([], { occurrenceId: "clip", location: { kind: "stash_visual" } }, first), null);
  assert.equal((await writer.rangeChoice("keep", view)).ok, true);
  assert.equal(service.revisions.length, 1);
  assert.equal((await writer.rangeChoice("update", view)).ok, true);
  assert.equal(savedRangeUse(writer.read().document, "clip").pin.clipVersion, 4);
  assert.equal(savedRangeUse(writer.read().document, "other").pin.clipVersion, 3);
  assert.equal(savedRangeUse(service.revisions.at(-1), "clip").range, null);
  assert.deepEqual(labels(writer), ["Use changed range"]);
  assert.equal((await writer.undo()).ok, true);
  assert.deepEqual(service.revisions.at(-1), first);
});

test("saved Stash lookup finds additional, attached, primary, waiting and overlay uses", () => {
  const clip = visual("attached");
  const payload = id => ({ payloadId: id, researchClip: pin(3, 24_000, 32_000), frameBinding: cut(3),
    selectedSourceRange: { startFrame: 4, durationFrames: 8 } });
  const child = { ...visual("child"), payload: { payloadId: "child-payload" } };
  const row = { ...words("The harbor"), attachedFootage: { clip },
    primaryVisualSequence: { slots: [{ payload: payload("primary") }] },
    unattachedVisuals: [{ payload: payload("waiting") }], overlayEvents: [{ payload: payload("overlay") }] };
  const saved = { ...doc(), stash: [{ rows: [{ ...visual("parent"), additionalVisuals: [child] }, row] }] };
  for (const id of ["parent", "child-payload", "attached", "primary", "waiting", "overlay"])
    assert.equal(savedRangeUse(saved, id)?.pin.clipVersion, 3, id);
  assert.equal(savedRangeUse(saved, "not-saved"), null);
});
