import assert from "node:assert/strict";
import { test } from "node:test";
import { capturePlacement, renameFor, captureStashCard, stashFor } from "../../packages/project-service-host/browser/next/z51-card-action-model.js";
import { visualOf, cardMenu, menuAction } from "../../packages/project-service-host/browser/next/z51-visual-menus.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
import { footageOccurrences } from "../../packages/project-service-host/browser/next/z31-footage-model.js";
import { z32CardData } from "../../packages/project-service-host/browser/next/z32-card-model.js";

const pin = { researchProjectId: "research", clipId: "shared", video: { title: "Source" },
  englishText: "Same source words" };
const clip = (payloadId, displayName) => ({ kind: "visual", pictureKind: "clip", payloadId, researchClip: pin,
  ...(displayName ? { displayName } : {}) });
const still = { kind: "visual", pictureKind: "image", payloadId: "image", researchStill: { title: "Still source" } };
const slot = (id, payload) => ({ id, kind: "content", version: 1, payload, relation: { kind: "base" },
  boundaryBefore: { kind: "row_start" } });
function fixture() {
  return { projectId: "project", id: "document", rowEditRevision: 4, activeDraft: { id: "draft", blocks: [
    { id: "row", type: "narration", version: 3, state: "active", text: "one", tokens: [
      { id: "word", value: "one", startOffset: 0, endOffset: 3 },
    ], primaryVisualSequence: { id: "seq", version: 2, slots: [slot("placed", clip("placed-p", "Old")),
      { id: "return", kind: "return", version: 1 }] },
    unattachedVisuals: [{ slotId: "waiting", version: 1, payload: clip("waiting-p") }] },
    { id: "wordless", type: "visual_only", version: 1, payload: clip("first"), researchClip: pin,
      additionalVisuals: [{ payload: clip("second"), researchClip: pin }, { payload: still }] },
  ] } };
}
const command = (rowId, payloadId, name) => ({ kind: "rename_visual_placement", rowId, payloadId, name });

test("each menu occurrence carries the canonical payload, including the standalone primary row ID", () => {
  const doc = fixture();
  for (const [row, occurrence, payload] of [
    ["row", "placed", "placed-p"], ["row", "waiting", "waiting-p"],
    ["wordless", "wordless", "first"], ["wordless", "second", "second"], ["wordless", "image", "image"],
  ]) {
    const visual = visualOf(doc, row, occurrence);
    assert.equal(visual.payloadId, payload);
    assert.equal(cardMenu(visual).items.find(item => item.label === "Rename…").action, "rename");
    assert.equal(visual.renameBasis.payloadId, payload);
    assert.deepEqual(renameFor(doc, visual.renameBasis, "  New  "), command(row, payload, "New"));
  }
  assert.equal(visualOf(doc, "row", "return"), null);
  assert.equal(visualOf(doc, "wordless", "first"), null);
  assert.equal(capturePlacement(doc, "row", "placed", "waiting-p"), null);
  assert.equal(capturePlacement(doc, "wordless", "wordless", "wordless"), null);
  assert.equal(capturePlacement(doc, "wordless", "wordless", "second"), null);
  assert.equal(capturePlacement(doc, "wordless", "first", "first"), null);
});

test("rename preserves source identity, refuses no-op/cancel and restores default on blank or source name", () => {
  const doc = fixture();
  const basis = capturePlacement(doc, "row", "placed", "placed-p");
  const untouched = structuredClone(doc);
  assert.equal(basis.displayName, "Old");
  assert.equal(basis.sourceName, "Source");
  assert.ok(Object.isFrozen(basis));
  for (const name of ["Old", " Old ", null, undefined]) assert.equal(renameFor(doc, basis, name), null);
  for (const name of ["", "   ", "Source", " Source "]) assert.deepEqual(renameFor(doc, basis, name), command("row", "placed-p", ""));
  const waiting = capturePlacement(doc, "row", "waiting", "waiting-p");
  for (const name of ["", "Source", " Source "]) assert.equal(renameFor(doc, waiting, name), null);
  assert.deepEqual(doc, untouched);
});

test("the exact captured row, slot, payload and Draft basis is required; duplicate identities fail closed", () => {
  const doc = fixture(), basis = capturePlacement(doc, "row", "placed", "placed-p");
  for (const mutate of [
    d => d.projectId = "other", d => d.id = "other", d => d.activeDraft.id = "other",
    d => d.activeDraft.blocks[0].version++, d => d.activeDraft.blocks[0].primaryVisualSequence.version++,
    d => d.activeDraft.blocks[0].primaryVisualSequence.id = "other-seq",
    d => d.activeDraft.blocks[0].primaryVisualSequence.slots[0].version++,
    d => d.activeDraft.blocks[0].primaryVisualSequence.slots[0].payload.payloadId = "other-payload",
    d => d.activeDraft.blocks[0].primaryVisualSequence.slots[0].payload.displayName = "Collaborator",
    d => d.activeDraft.blocks[0].state = "excluded",
    d => d.activeDraft.blocks[0].unattachedVisuals.push({ slotId: "placed", version: 1, payload: clip("other") }),
    d => d.activeDraft.blocks[0].unattachedVisuals.push({ slotId: "duplicate", version: 1, payload: clip("placed-p") }),
    d => d.activeDraft.blocks.push(structuredClone(d.activeDraft.blocks[0])),
  ]) {
    const changed = structuredClone(doc);
    mutate(changed);
    assert.equal(renameFor(changed, basis, "New"), null, String(mutate));
  }
  const wordless = capturePlacement(doc, "wordless", "wordless", "first");
  const reordered = structuredClone(doc);
  const row = reordered.activeDraft.blocks[1];
  [row.payload, row.additionalVisuals[0].payload] = [row.additionalVisuals[0].payload, row.payload];
  assert.equal(renameFor(reordered, wordless, "New"), null);
  row.additionalVisuals[0].payload = row.payload;
  assert.equal(capturePlacement(reordered, "wordless", "wordless", row.payload.payloadId), null);
  const unresolved = structuredClone(doc);
  unresolved.activeDraft.blocks[0].unattachedVisuals[0].payload.pictureKind = "unresolved_visual";
  assert.equal(capturePlacement(unresolved, "row", "waiting", "waiting-p"), null);
});

function writerFor(initial = fixture(), { failSave = false } = {}) {
  const calls = [];
  let revision = 3;
  const writer = createScriptWriter({ projectId: initial.projectId,
    head: { document: initial, revision, digest: "sha256:" + "0".repeat(64) }, headers: {},
    request: async (path, options) => {
      const body = JSON.parse(options.body);
      calls.push({ path, body });
      if (path !== "/authoring/command") {
        if (failSave) return { ok: false, status: 422, json: async () => ({ error: "refused" }) };
        return { ok: true, status: 200, json: async () => ({ revision: ++revision, digest: "sha256:" + "1".repeat(64) }) };
      }
      const next = structuredClone(body.document);
      const row = next.activeDraft.blocks.find(r => r.id === body.command.rowId);
      const payload = row.type === "visual_only" ? [row.payload, ...row.additionalVisuals.map(v => v.payload)].find(p => p.payloadId === body.command.payloadId)
        : [...row.primaryVisualSequence.slots, ...row.unattachedVisuals].find(v => v.payload?.payloadId === body.command.payloadId).payload;
      if (body.command.name) payload.displayName = body.command.name;
      else delete payload.displayName;
      row.version++;
      next.rowEditRevision++;
      return { ok: true, status: 200, json: async () => ({ ok: true, document: next }) };
    },
  });
  return { writer, calls };
}

test("one guarded writer action uses only canonical payload ID and row edit revision, saves once and undoes", async () => {
  const initial = fixture(), { writer, calls } = writerFor(initial);
  const basis = capturePlacement(initial, "wordless", "wordless", "first");
  const intent = { kind: "rename_card_intent", basis: structuredClone(basis), name: "New" };
  const pick = writer.visual("wordless", intent, "Rename placement");
  intent.basis.payloadId = "second";
  intent.name = "Wrong";
  assert.equal((await pick).ok, true);
  await writer.settled();
  assert.deepEqual(calls[0], { path: "/authoring/command", body: { document: initial,
    command: command("wordless", "first", "New"), expectedRowEditRevision: 4 } });
  assert.equal(calls.length, 2);
  const saved = writer.read().document.activeDraft.blocks[1];
  assert.equal(saved.payload.displayName, "New");
  assert.equal(saved.additionalVisuals[0].payload.displayName, undefined);
  assert.deepEqual(saved.payload.researchClip, pin);
  assert.deepEqual(writer.read().undo, [{ label: "Rename placement" }]);
  assert.equal(writer.read().save, "saved");
  await writer.undo();
  await writer.settled();
  assert.deepEqual(writer.read().document, initial);
});

test("queued stale, cancelled and no-op rename intents cannot send or create an Undo", async () => {
  const initial = fixture(), { writer, calls } = writerFor(initial);
  const basis = capturePlacement(initial, "row", "placed", "placed-p");
  for (const [row, value] of [
    ["wordless", { kind: "rename_card_intent", basis, name: "Other" }],
    ["row", { kind: "rename_card_intent", basis, name: " Old " }],
    ["row", { kind: "rename_card_intent", basis, name: null }],
    ["row", command("row", "placed-p", "Bypass")],
  ]) assert.equal((await writer.visual(row, value, "Rename")).ok, false);
  assert.equal(calls.length, 0);
  assert.deepEqual(writer.read().undo, []);
  const first = writer.visual("row", { kind: "rename_card_intent", basis, name: "First" }, "Rename");
  const second = writer.visual("row", { kind: "rename_card_intent", basis, name: "Second" }, "Rename");
  assert.equal((await first).ok, true);
  assert.equal((await second).ok, false);
  assert.equal(calls.length, 2);
  assert.equal(writer.read().undo.length, 1);
});

test("a failed save refuses the next rename without replaying the PUT", async () => {
  const initial = fixture(), { writer, calls } = writerFor(initial, { failSave: true });
  const basis = capturePlacement(initial, "row", "placed", "placed-p");
  const result = await writer.visual("row", { kind: "rename_card_intent", basis, name: "First" }, "Rename");
  assert.equal(result.ok, false);
  assert.equal(result.committed, true);
  assert.equal(calls.length, 2);
  const fresh = capturePlacement(writer.read().document, "row", "placed", "placed-p");
  assert.equal((await writer.visual("row", { kind: "rename_card_intent", basis: fresh, name: "Second" }, "Rename")).ok, false);
  assert.equal(calls.length, 2);
});

test("the renamed label is occurrence-local and separate from the source transcript", () => {
  const doc = fixture();
  const row = doc.activeDraft.blocks[1];
  row.payload.displayName = "New";
  const cards = footageOccurrences(doc);
  const first = cards.find(c => c.payloadId === "first"), second = cards.find(c => c.payloadId === "second");
  assert.equal(first.displayName, "New");
  assert.equal(first.title, "New");
  assert.equal(first.transcript, "Same source words");
  assert.equal(second.title, "Source");
  delete row.payload.displayName;
  assert.equal(footageOccurrences(doc).find(c => c.payloadId === "first").title, "Source");
  assert.equal(z32CardData({ ...still, displayName: "My still" }).detail, "My still");
  assert.equal(z32CardData(still).detail, "Still source");
});

test("#2343 a Research still on words offers Stash and captures its exact placement", () => {
  const doc = fixture(), slot = doc.activeDraft.blocks[0].primaryVisualSequence.slots[0];
  slot.payload = { kind: "visual", payloadId: "placed-p", pictureKind: "image", audioPolicy: "mute", sourceUsage: null,
    source: { kind: "media_reference", mediaReferenceId: "still-media" }, researchStill: { itemId: "item", itemVersion: 3, title: "Harbor", credit: "Archive" } };
  assert.equal(cardMenu(visualOf(doc, "row", "placed")).items.find(item => item.label === "Stash")?.action, "stash");
  const basis = captureStashCard(doc, "row", "placed", "placed-p");
  assert.deepEqual(JSON.parse(basis.placementSnapshot).payload, slot.payload);
  assert.equal(stashFor(doc, basis, () => "new")?.kind, "stash_visual");
});

test("#2397 a captured page can be stashed unless it has word-bound cues", () => {
  const doc = fixture(), slot = doc.activeDraft.blocks[0].primaryVisualSequence.slots[0];
  slot.payload = { kind: "visual", pictureKind: "capture", payloadId: "placed-p", audioPolicy: "mute",
    sourceUsage: null, source: { kind: "research_page_revision" }, pagePin: { cuedGroupIds: [] },
    pageFraming: { startPercent: 30, endPercent: 90 } };
  const stashItem = () => cardMenu(visualOf(doc, "row", "placed")).items.find(item => item.label === "Stash");
  assert.equal(stashItem()?.action, "stash");
  const basis = captureStashCard(doc, "row", "placed", "placed-p");
  assert.equal(stashFor(doc, basis, () => "new")?.kind, "stash_visual");
  slot.payload.pageCues = [{ id: "cue-on-words" }];
  assert.equal(stashItem()?.action, null);
  assert.match(stashItem()?.meta, /Stash the whole row/u);
  assert.equal(stashFor(doc, basis, () => assert.fail("stale action allocated an ID")), null);
});

test("#2226 Stash captures only the exact transferable occurrence, never an entire multi-card row", () => {
  const doc = fixture(), row = doc.activeDraft.blocks[0], owner = row.primaryVisualSequence.slots[0];
  owner.payload.sourceUsage = { sourceInFrame: 12 };
  owner.payload.selectedSourceRange = { startFrame: 12, durationFrames: 30 };
  const basis = captureStashCard(doc, "row", "placed", "placed-p");
  assert.ok(basis);
  assert.equal(cardMenu(visualOf(doc, "row", "placed")).items.find(item => item.label === "Stash").action, "stash");
  const picked = menuAction("stash", { visual: visualOf(doc, "row", "placed") }, () => assert.fail("IDs allocated only in writer"));
  assert.deepEqual(picked.command, { kind: "stash_card_intent", basis });
  let n = 0;
  assert.deepEqual(stashFor(doc, basis, () => "new-" + ++n), {
    kind: "stash_visual", rowId: "row", slotId: "placed", bundleId: "new-1",
    stashRowId: "new-2", sectionId: null, parentRowId: null, afterRowId: null,
  });
  assert.equal(captureStashCard(doc, "row", "waiting", "waiting-p"), null); // no trim
  assert.equal(captureStashCard(doc, "wordless", "second", "second"), null);
  assert.equal(captureStashCard(doc, "wordless", "wordless", "first"), null);
  assert.ok(!cardMenu(visualOf(doc, "wordless", "second")).items.some(item => item.label === "Stash" || item.label === "Delete" || item.label === "Change type…"));
  // Test initial admission as well as a previously captured intent. A changed
  // snapshot alone would reject stale pinned cards even if the pin guard were
  // removed; a newly opened menu must also refuse to discard provenance.
  for (const field of ["researchQuotePicture", "pagePin", "pageFraming"]) {
    const pinned = structuredClone(doc);
    pinned.activeDraft.blocks[0].primaryVisualSequence.slots[0].payload[field] = {};
    assert.equal(captureStashCard(pinned, "row", "placed", "placed-p"), null, field);
    assert.ok(!cardMenu(visualOf(pinned, "row", "placed")).items.some(item => item.action === "stash"), field);
  }
  for (const mutate of [
    d => d.activeDraft.id = "new-draft",
    d => d.activeDraft.blocks[0].version++,
    d => d.activeDraft.blocks[0].primaryVisualSequence.version++,
    d => d.activeDraft.blocks[0].primaryVisualSequence.slots[0].version++,
    d => d.activeDraft.blocks[0].primaryVisualSequence.slots[0].payload.payloadId = "other",
    d => d.activeDraft.blocks[0].primaryVisualSequence.slots[0].payload.selectedSourceRange.durationFrames++,
    d => d.activeDraft.blocks[0].primaryVisualSequence.slots[0].payload.pagePin = {},
    d => d.activeDraft.blocks[0].primaryVisualSequence.slots[0].payload.researchStill = {},
  ]) {
    const changed = structuredClone(doc);
    mutate(changed);
    assert.equal(stashFor(changed, basis, () => assert.fail("stale action allocated an ID")), null);
  }
  const single = doc.activeDraft.blocks[1];
  delete single.additionalVisuals;
  const singleBasis = captureStashCard(doc, "wordless", "wordless", "first");
  assert.deepEqual(stashFor(doc, singleBasis, () => "bundle"), {
    kind: "stash_rows", rowIds: ["wordless"], bundleId: "bundle",
  });
});

test("real V2 Drafts have no separate ID; document and exact saved row identity bind Rename and Stash", () => {
  const doc = fixture();
  delete doc.activeDraft.id;
  const placed = doc.activeDraft.blocks[0].primaryVisualSequence.slots[0].payload;
  placed.sourceUsage = { sourceInFrame: 12 };
  placed.selectedSourceRange = { startFrame: 12, durationFrames: 30 };
  const rename = capturePlacement(doc, "row", "placed", "placed-p");
  const stash = captureStashCard(doc, "row", "placed", "placed-p");
  assert.ok(rename);
  assert.ok(stash);
  assert.equal(renameFor(doc, structuredClone(rename), "New").payloadId, "placed-p");
  assert.equal(stashFor(doc, structuredClone(stash), () => "fresh").slotId, "placed");
  const changed = structuredClone(doc);
  changed.id = "different-document";
  assert.equal(renameFor(changed, rename, "New"), null);
  assert.equal(stashFor(changed, stash, () => assert.fail("stale ID")), null);
});
