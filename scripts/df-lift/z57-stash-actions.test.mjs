import assert from "node:assert/strict";
import { test } from "node:test";
import { claimOverlay, releaseOverlay } from "../../packages/project-service-host/browser/next/z64-overlays.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
import { menuPlacement, rowMenuItems, stashCommand, stashReturnLabel, mountRowMenu } from "../../packages/project-service-host/browser/next/z57-stash-actions.js";

const projectId = "11111111-2222-4333-8444-555555555555";
const onCamera = { id: "seq", version: 1, slots: [{ id: "slot", kind: "content", payload: { kind: "on_camera" } }] };
const row = (id, text, extra = {}) => ({ id, type: "narration", state: "active", text, primaryVisualSequence: onCamera,
  overlayEvents: [], ...extra });
const doc = (...rows) => ({ projectId, activeDraft: { blocks: rows }, stash: [] });

test("r36 cmRMVals: an ordinary row offers Stash, audio, Delete row and Select range, in that order", () => {
  const items = rowMenuItems(row("r1", "Across the channel, the keeper checks."));
  assert.deepEqual(items.map(item => [item.key, item.label, item.sub]), [
    ["stash", "Stash", "Leaves the script and build. Returns as a row (edited)."],
    ["music", "Add audio bed starting in this row", ""],
    ["delete", "Delete row", "Asks first."],
    ["range", "Select range", "This row starts the range; the next row you choose in this section ends it."],
  ]);
});

test("a row with no words names audio from the row's start, and an empty row deletes without asking", () => {
  const items = rowMenuItems(row("r1", "  [pause] "));
  assert.equal(items[1].label, "Add audio starting at this row’s start");
  assert.equal(items[1].sub, "The visual keeps its own hold; the audio can continue into the next row.");
  assert.equal(items[2].sub, "Empty row. Undo stays available.");
  const pictured = rowMenuItems(row("r1", "", { primaryVisualSequence: { slots: [{ payload: { kind: "still" } }] } }));
  assert.equal(pictured[2].sub, "Asks first.");
});

test("r36 stReturnLabel, read from the row's saved Stash origin", () => {
  assert.equal(stashReturnLabel(row("r1", "a")), "Returns as a row (edited)");
  assert.equal(stashReturnLabel(row("r1", "a", { stashOrigin: { kind: "note", returnEligible: true } })), "Returns as a note");
  assert.equal(stashReturnLabel(row("r1", "a", { stashOrigin: { kind: "clip", returnEligible: true } })), "Returns as a clip");
  assert.equal(stashReturnLabel(row("r1", "a", { stashOrigin: { kind: "note", returnEligible: false } })), "Returns as a row (edited)");
  assert.equal(stashReturnLabel(row("r1", "a", { stashOrigin: { kind: "note", returnEligible: true, sourceNoteRowId: "n1" } })),
    "Removes this copy; the note stays in Stash");
  assert.equal(stashReturnLabel(row("r1", "a", { stashOrigin: { kind: "note", returnEligible: false, sourceNoteRowId: "n1" } })),
    "Saves this row in Stash (its link to the note ended)");
});

test("r36 cmRMOpen: 280 px wide, 4 px under the ⋯, right edges aligned, kept 8 px inside the scroller", () => {
  const scroller = { top: 136, left: 1, clientWidth: 933, scrollTop: 40 };
  assert.deepEqual(menuPlacement(scroller, { bottom: 235.3, right: 909 }), { top: 143, left: 628 });
  assert.deepEqual(menuPlacement(scroller, { bottom: 235.3, right: 120 }), { top: 143, left: 8 });
  assert.deepEqual(menuPlacement(scroller, { bottom: 235.3, right: 1300 }), { top: 143, left: 645 });
});

test("Stash is the existing stash_rows command for that one row, with a fresh bundle", () => {
  assert.deepEqual(stashCommand("r1", () => "b1"), { kind: "stash_rows", rowIds: ["r1"], bundleId: "b1" });
});

test("the writer applies a row action through /authoring/command as one named Undo step", async () => {
  const calls = [];
  let revision = 4;
  const request = async (path, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path, body });
    if (path === "/authoring/command") {
      const { document, command } = body;
      const stashed = document.activeDraft.blocks.filter(block => command.rowIds.includes(block.id));
      return { ok: true, json: async () => ({ ok: true, document: { ...document,
        activeDraft: { blocks: document.activeDraft.blocks.filter(block => !command.rowIds.includes(block.id)) },
        stash: [{ id: command.bundleId, rows: stashed }] } }) };
    }
    revision += 1;
    return { ok: true, status: 200, json: async () => ({ revision, digest: "sha256:" + "1".repeat(64) }) };
  };
  const original = doc(row("r1", "One."), row("r2", "Two."));
  const w = createScriptWriter({ projectId, head: { document: original, revision, digest: "sha256:" + "0".repeat(64) },
    headers: {}, request, newId: () => "id" });
  const result = await w.action(stashCommand("r1", () => "b1"), "Stash “One.”", { selector: "#rm-r1" }, { selector: "#next-z11-row2 [data-undo]" });
  assert.equal(result.ok, true);
  await w.settled();
  assert.deepEqual(calls.map(call => call.path), ["/authoring/command", `/authoring/projects/${projectId}/document`]);
  assert.deepEqual(calls[0].body.command, { kind: "stash_rows", rowIds: ["r1"], bundleId: "b1" });
  const state = w.read();
  assert.deepEqual(state.document.activeDraft.blocks.map(block => block.id), ["r2"]);
  assert.deepEqual(state.document.stash.map(bundle => bundle.id), ["b1"]);
  assert.deepEqual(state.undo, [{ label: "Stash “One.”" }]);
  assert.equal(state.revision, 5);
  // Undo puts the row back exactly and returns focus to its ⋯.
  const undone = await w.undo();
  assert.equal(undone.document, original);
  assert.deepEqual(undone.focus, { selector: "#rm-r1" });
  const redone = await w.redo();
  assert.deepEqual(redone.document, state.document);
  assert.deepEqual(redone.focus, { selector: "#next-z11-row2 [data-undo]" });
  await w.settled();
});

test("a refused row action changes nothing and says why", async () => {
  const request = async () => ({ ok: false, json: async () => ({ ok: false, diagnostics: [{ message: "Review the audio first." }] }) });
  const original = doc(row("r1", "One."));
  const w = createScriptWriter({ projectId, head: { document: original, revision: 4, digest: "d" }, headers: {}, request });
  const result = await w.action(stashCommand("r1", () => "b1"), "Stash", null);
  assert.deepEqual(result, { ok: false, message: "Review the audio first." });
  assert.equal(w.read().document, original);
  assert.deepEqual(w.read().undo, []);
  assert.equal(w.read().message, "Review the audio first.");
});

import { captureStashInsert, stashInsertFor, createPlacementChooser, filterChoices, placementIntent, placementFocus, sourceSection, stashMenuItems } from "../../packages/project-service-host/browser/next/z57-placement-model.js";
import * as placementModel from "../../packages/project-service-host/browser/next/z57-placement-model.js";
import { projectZ44 } from "../../packages/project-service-host/browser/next/z44-stash-model.js";
import { savedPlacementCommand } from "../../packages/project-service-host/browser/stash-actions.js";

function savedFixture() {
  const saved = [row("saved", "Saved narration"), row("note", "A note", { attachedFootage: { clip: {
    id: "attached", type: "visual_only", payload: { pictureKind: "clip" } } } }),
  row("done", "Done descendant", { stashChecklist: { completed: true } }),
  row("under", "Unfinished grandchild"), { id: "clip", type: "visual_only", payload: { pictureKind: "clip" } },
  { id: "checked", type: "visual_only", payload: { pictureKind: "clip" }, stashChecklist: { completed: true } },
  row("g1", "Group one"), row("g2", "Group two")];
  const outline = (rowId, kind, parentRowId = null) => ({ rowId, kind, parentRowId, sectionId: "stash-sec" });
  return {
    ...doc(row("r1", "First row in the script"), { id: "sec", type: "section", title: "Harbor" },
      row("r2", "Second row contains a very distinctive phrase"), { id: "empty", type: "section", title: "Empty heading" }),
    id: "document", schemaVersion: "script-document/v2",
    stash: [{ id: "bundle", rows: saved, supportingItems: [], originalGap: { sectionId: "sec", afterRowId: null, beforeRowId: "r2" } }],
    stashSections: [{ id: "stash-sec", title: "Current stash heading", rowIds: [] }],
    stashOutline: [outline("saved", "row"), outline("note", "note"), outline("done", "note", "note"),
      outline("under", "row", "done"), outline("clip", "clip", "note"), outline("checked", "clip"),
      outline("g1", "row"), outline("g2", "row")],
    stashGroups: [{ id: "group", rowIds: ["g1", "g2"] }],
  };
}

test("#2430 shared player derives each saved occurrence's own range without modifying the catalog clip", async () => {
  const { playedClip } = await import("../../packages/project-service-host/browser/next/z57-stash-placement.js");
  const clip = { id: "source", selection: { exportStartMs: 24000, exportEndMs: 32000, transcriptStartMs: 24000 } };
  const before = structuredClone(clip);
  const row = { researchClip: { loggedSelection: clip.selection },
    frameBinding: { loggedStartFrame: 0, loggedEndFrame: 192 } };
  for (const [startFrame, durationFrames, start, end] of [[48, 96, 26000, 30000], [96, 72, 28000, 31000]]) {
    const result = playedClip(clip, { ...row, visualOnlyTiming: { selectedSourceRange: { startFrame, durationFrames } } });
    assert.deepEqual(result.selection, { ...clip.selection, exportStartMs: start, exportEndMs: end });
  }
  assert.deepEqual(playedClip(clip, row), before);
  assert.deepEqual(clip, before);
});

test("#2430 resolves exact saved preview occurrences and rejects stale or unverified targets", () => {
  const model = savedFixture();
  const rows = model.stash[0].rows;
  const standalone = rows.find(row => row.id === "clip");
  const note = rows.find(row => row.id === "note");
  const attachment = note.attachedFootage.clip;
  const pin = { researchProjectId: projectId, clipId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    clipVersion: 3, loggedSelection: { exportStartMs: 24000, exportEndMs: 32000 } };
  standalone.researchClip = structuredClone(pin);
  attachment.researchClip = structuredClone(pin);
  const { stashPreviewRow: resolve, stashPreviewIdentity: identity } = placementModel;
  const intent = identity(attachment);
  const before = structuredClone(model);
  assert.equal(resolve(model, "clip", "clip", "clip", identity(standalone)), standalone);
  assert.equal(resolve(model, "clip", "clip"), standalone);
  assert.equal(resolve(model, "note", "attachment", "attached", intent), attachment);
  for (const args of [
    ["note", "clip"], ["clip", "attachment"], ["attached", "attachment"],
    ["note", "attachment", "clip"], ["note", "attachment", null], ["missing", "clip"],
    ["note", "unknown"], ["note", "attachment", "attached", null],
    ["note", "attachment", "attached", identity(standalone)],
  ]) assert.equal(resolve(model, ...args), null, JSON.stringify(args));
  assert.deepEqual(model, before);
  for (const clipVersion of [undefined, "3", 0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    attachment.researchClip.clipVersion = clipVersion;
    assert.equal(resolve(model, "note", "attachment"), null);
  }
  attachment.researchClip.clipVersion = 4;
  assert.equal(resolve(model, "note", "attachment", "attached", intent), null);
  attachment.researchClip = structuredClone(pin);
  for (const clipId of [null, "", "bad", [pin.clipId]]) {
    attachment.researchClip.clipId = clipId;
    assert.equal(resolve(model, "note", "attachment"), null);
  }
  attachment.researchClip = structuredClone(pin);
  attachment.visualOnlyTiming = { selectedSourceRange: { startFrame: 24, durationFrames: 48 } };
  assert.equal(resolve(model, "note", "attachment", "attached", intent), null);
  delete attachment.visualOnlyTiming;
  note.attachedFootage.clip = { ...attachment, id: "replacement" };
  assert.equal(resolve(model, "note", "attachment", "attached", intent), null);
  note.attachedFootage.clip = { ...attachment, id: "clip" };
  assert.equal(resolve(model, "note", "attachment"), null); // invalid saved ownership
  delete note.attachedFootage;
  assert.equal(resolve(model, "note", "attachment"), null);
});

test("saved source actions match r36 variants; group operations are whole-group only", () => {
  const model = savedFixture();
  const items = (id, writable) => stashMenuItems(model, id, writable);
  const pairs = id => items(id).map(item => [item.key, item.wired]);
  assert.deepEqual(pairs("saved"), [["delete", true], ["place", true], ["edit", true], ["copy", true], ["move", true]]);
  assert.deepEqual(pairs("note"), [["delete", true], ["place", true], ["replace", true], ["detach", true], ["move", true]]);
  assert.deepEqual(pairs("done"), [["delete", true], ["place", true], ["footage", true], ["move", true]]);
  assert.deepEqual(pairs("clip"), [["delete", true], ["place", true], ["open", false], ["move", true]]);
  assert.equal(items("checked")[1].label, "Place in script… · every item here is completed");
  assert.equal(items("checked")[1].wired, false);
  assert.deepEqual(items("g1").filter(item => item.wired).map(item => item.key), ["delete", "edit", "move"]);
  assert.ok(items("saved", false).every(item => !item.wired && item.key !== "copy"));
  assert.deepEqual(items("missing"), []);
  for (const copy of [true, false]) assert.equal(createPlacementChooser(model, "g1", copy), null);
  assert.equal(createPlacementChooser(model, "checked"), null);
  assert.equal(createPlacementChooser(model, "note", true), null);
  assert.equal(createPlacementChooser(model, "missing"), null);
});

test("#2343 a stashed Research still is named by its title and only goes back onto a row with words", () => {
  const model = savedFixture();
  const slots = [{ id: "s", kind: "content", payload: { kind: "visual", payloadId: "p", pictureKind: "image",
    researchStill: { itemId: "item", itemVersion: 3, title: "Harbor at dawn", credit: "Archive" } } }];
  model.stash[0].rows[0] = row("saved", "", { plainDirection: true, tokens: [], primaryVisualSequence: { id: "q", version: 1, slots } });
  Object.assign(model.activeDraft.blocks[0], { version: 1, tokens: [{ id: "t", value: "First" }] });
  const entry = projectZ44(model).sections.flatMap(section => section.entries).find(item => item.rowId === "saved");
  assert.equal(entry.label, "Harbor at dawn");
  const chooser = createPlacementChooser(model, "saved");
  assert.ok(chooser.choices.length > 0);
  assert.ok(chooser.choices.every(choice => choice.intent.kind === "stash_insert_intent"));
  assert.equal(stashMenuItems(model, "saved").find(item => item.key === "copy").wired, false);
  assert.equal(createPlacementChooser(model, "saved", true), null);
  assert.equal(stashInsertFor(model, chooser.choices[0].intent, () => "new-slot")?.kind, "insert_stash_visual");
  // An ordinary empty direction, with no still in it, keeps its row destinations.
  slots[0].payload = { kind: "on_camera" };
  assert.ok(createPlacementChooser(model, "saved").choices.some(choice => choice.intent.kind !== "stash_insert_intent"));
});

test("exact gaps include the boundaries of every section and empty headings; filtering never confirms a hidden gap", () => {
  const model = savedFixture();
  const chooser = createPlacementChooser(model, "saved");
  const expected = [
    { sectionId: null, afterRowId: null, beforeRowId: "r1" },
    { sectionId: null, afterRowId: "r1", beforeRowId: null },
    { sectionId: "sec", afterRowId: null, beforeRowId: "r2" },
    { sectionId: "sec", afterRowId: "r2", beforeRowId: null },
    { sectionId: "empty", afterRowId: null, beforeRowId: null },
  ];
  assert.deepEqual(chooser.choices.map(c => c.intent.destination), expected);
  assert.deepEqual(chooser.choices.map(c => c.section), ["Script", "Script", "Harbor", "Harbor", "Empty heading"]);
  const [first, , third, fourth, last] = chooser.choices;
  assert.equal(first.label, "At the start, before “First row in the script”");
  assert.equal(last.label, "Empty section");
  assert.equal(filterChoices(chooser.choices, "", null).selectedKey, first.key);
  assert.equal(filterChoices(chooser.choices, " HARBOR ", fourth.key).selectedKey, fourth.key);
  assert.equal(filterChoices(chooser.choices, "harbor", first.key).selectedKey, third.key);
  assert.equal(filterChoices(chooser.choices, "distinctive phrase", null).selectedKey, third.key);
  assert.deepEqual(filterChoices(chooser.choices, "nonsense", first.key), { visible: [], selectedKey: null });
  assert.equal(placementIntent(chooser, "harbor", first.key), null);
  assert.equal(placementIntent(chooser, "", null), null);
  assert.deepEqual(savedPlacementCommand(model, placementIntent(chooser, "", last.key)), {
    kind: "restore_stash_rows", rowIds: ["saved"], destination: expected[4],
  });
  model.activeDraft.blocks = [];
  const empty = createPlacementChooser(model, "saved");
  assert.deepEqual(empty.choices[0].intent.destination, { sectionId: null, afterRowId: null, beforeRowId: null });
});

test("note previews copy the selected note, skip checked descendants but include unfinished grandchildren and clips", () => {
  const model = savedFixture();
  const unchanged = globalThis.structuredClone(model);
  const chooser = createPlacementChooser(model, "note");
  assert.equal(chooser.kind, "place_stash_rows");
  assert.equal(chooser.includeEnabled, true);
  const { withChildren, withoutChildren } = chooser;
  assert.deepEqual([withChildren.count, withChildren.copiedNotes, withChildren.movedSavedRows,
    withChildren.movedClips, withChildren.skippedCompleted, withChildren.attachedFootageCopies], [3, 1, 1, 1, 1, 1]);
  assert.deepEqual([withoutChildren.count, withoutChildren.copiedNotes, withoutChildren.movedClips], [1, 1, 0]);
  assert.match(withChildren.label, /Notes are copied and stay in Stash, checked/);
  assert.match(withoutChildren.label, /items below stay in Stash/);
  const intent = placementIntent(chooser, "", chooser.choices[0].key, false);
  assert.equal(intent.includeDescendants, false);
  assert.equal(savedPlacementCommand(model, intent).kind, "place_stash_rows");
  assert.equal(createPlacementChooser(model, "done").withoutChildren.copiedNotes, 1);
  const clip = createPlacementChooser(model, "clip");
  assert.equal(clip.withChildren.movedClips, 1);
  assert.deepEqual(placementFocus(clip).after, { selector: '[data-rowmenu="clip"]' });
  assert.equal(createPlacementChooser(model, "under").kind, "place_stash_rows");
  assert.deepEqual(model, unchanged);
  // Entire grouped branches can move together under the existing contract,
  // but a partial eligible group may not be submitted.
  model.stashOutline[6].parentRowId = "note";
  model.stashOutline[7].parentRowId = "note";
  model.stashOutline.splice(5, 0, ...model.stashOutline.splice(6, 2));
  assert.equal(createPlacementChooser(model, "note").withChildren.allowed, true);
  model.stash[0].rows.find(r => r.id === "g1").stashChecklist = { completed: true };
  const partial = createPlacementChooser(model, "note");
  assert.equal(partial.withChildren.allowed, false);
  assert.equal(placementIntent(partial, "", partial.choices[0].key, true), null);
  assert.ok(placementIntent(partial, "", partial.choices[0].key, false));
});

test("copy has its own operation, snapshots remain exact across toggles, and history focus uses stable identities", () => {
  const model = savedFixture();
  const copy = createPlacementChooser(model, "saved", true);
  const intent = placementIntent(copy, "", copy.choices[2].key);
  assert.equal(copy.kind, "duplicate_stash_rows");
  assert.equal(copy.withChildren.movedSavedRows, 0);
  assert.equal(copy.withChildren.label, "Places 1 new row. The original stays in Stash.");
  assert.equal(copy.withChildren.count, 1);
  assert.deepEqual(copy.withChildren, copy.withoutChildren);
  assert.deepEqual(savedPlacementCommand(model, intent), {
    kind: "duplicate_stash_rows", rowIds: ["saved"], destination: { sectionId: "sec", afterRowId: null, beforeRowId: "r2" },
  });
  assert.equal(Object.isFrozen(intent.destination), true);
  assert.equal(copy.choices[0].intent.stashSnapshot, intent.stashSnapshot);
  assert.equal(copy.choices[0].intent.draftSnapshot, intent.draftSnapshot);
  assert.deepEqual(placementFocus(copy), { undoFocus: { selector: '[data-more="saved"]' },
    after: { selector: "#next-z11-row2 [data-undo]" } });
  assert.deepEqual(placementFocus(createPlacementChooser(model, "saved")).after, { selector: '[data-rowmenu="saved"]' });
  const note = createPlacementChooser(model, "note");
  for (const change of [
    m => m.activeDraft.blocks[0].text = "Changed outside destination",
    m => m.stash[0].rows[0].text = "Changed source",
    m => m.activeDraft.supportingItems = [{ id: "other" }],
    m => m.stashGroups = [],
  ]) {
    const altered = globalThis.structuredClone(model); change(altered);
    assert.throws(() => savedPlacementCommand(altered, intent), /changed/);
    assert.throws(() => savedPlacementCommand(altered, placementIntent(note, "", note.choices[0].key, false)), /changed/);
  }
});

test("provenance uses the original Draft heading, not current Stash heading or a guessed title", () => {
  const model = savedFixture();
  assert.equal(sourceSection(model, "saved"), "From Harbor");
  model.activeDraft.blocks[1].title = "Renamed";
  assert.equal(sourceSection(model, "saved"), "From Renamed");
  model.activeDraft.blocks.splice(1, 1);
  assert.equal(sourceSection(model, "saved"), null);
  delete model.stash[0].originalGap;
  assert.equal(sourceSection(model, "saved"), null);
});

test("plain direction and visual-only row still use the ordinary action order and no-word audio wording", () => {
  for (const value of [{ id: "v", type: "visual_only", payload: { kind: "visual", pictureKind: "clip" } },
    row("d", "[camera direction]", { plainDirection: true })]) {
    const items = rowMenuItems(value);
    assert.deepEqual(items.map(item => item.key), ["stash", "music", "delete", "range"]);
    assert.equal(items[1].label, "Add audio starting at this row’s start");
    assert.equal(items[2].sub, "Asks first.");
  }
});

import { renderPlacementDialog, renderStashMenu, mountStashPlacement, restoreExtra, rehomeStashNoteEditor, retainSavedRowText } from "../../packages/project-service-host/browser/next/z57-stash-placement.js";

// Lightweight DOM double: these tests exercise the real generated template
// binders and event handlers without a browser or pixel comparison.
function fakeDOM() {
  const listeners = () => ({
    events: new Map(),
    addEventListener(name, fn) { const set = this.events.get(name) ?? new Set(); set.add(fn); this.events.set(name, set); },
    removeEventListener(name, fn) { this.events.get(name)?.delete(fn); },
    fire(name, extra = {}) {
      const event = { type: name, target: this, preventDefault() { this.prevented = true; },
        stopPropagation() {}, stopImmediatePropagation() {}, ...extra };
      for (const fn of this.events.get(name) ?? []) fn(event);
      return event;
    },
  });
  const document = { ...listeners(), defaultView: listeners(), activeElement: null };
  const match = (node, selector) => {
    if (selector.includes(",")) return selector.split(",").some(s => match(node, s.trim()));
    if (selector.includes(" ")) {
      const at = selector.lastIndexOf(" ");
      return match(node, selector.slice(at + 1)) && !!node.parent?.closest(selector.slice(0, at));
    }
    const not = selector.match(/:not\(([^)]+)\)/u);
    if (not && match(node, not[1])) return false;
    selector = selector.replace(/:not\([^)]+\)/gu, "");
    if (selector.endsWith(":checked")) { if (!node.checked) return false; selector = selector.replace(":checked", ""); }
    const tag = selector.match(/^[a-z]+/u);
    if (tag && node.tag !== tag[0]) return false;
    for (const [, key, value] of selector.matchAll(/\[([^=\]]+)(?:="([^"]+)")?\]/gu)) {
      if (!node.hasAttribute(key) || (value !== undefined && node.getAttribute(key) !== value)) return false;
    }
    return node.tag !== "#text";
  };
  class Element {
    constructor(tag, text = "") {
      Object.assign(this, listeners());
      this.tag = tag; this.text = text; this.attrs = {}; this.nodes = []; this.style = {};
      this.ownerDocument = document; this.inert = false;
    }
    get children() { return this.nodes.filter(n => n.tag !== "#text"); }
    get textContent() { return this.text + this.nodes.map(n => n.textContent).join(""); }
    set textContent(text) { this.text = text; this.replaceChildren(); }
    get disabled() { return this.hasAttribute("disabled"); }
    set disabled(value) { if (value) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
    setAttribute(key, value) { this.attrs[key] = String(value); }
    getAttribute(key) { return this.attrs[key] ?? null; }
    hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
    removeAttribute(key) { delete this.attrs[key]; }
    append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.nodes.push(node); } }
    replaceChildren(...nodes) { for (const node of [...this.nodes]) node.remove(); this.append(...nodes); }
    remove() { if (this.parent) { this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1); this.parent = undefined; } }
    after(node) { const parent = this.parent; node.remove(); node.parent = parent; parent.nodes.splice(parent.nodes.indexOf(this) + 1, 0, node); }
    before(node) { const parent = this.parent; node.remove(); node.parent = parent; parent.nodes.splice(parent.nodes.indexOf(this), 0, node); }
    contains(node) { return this === node || this.nodes.some(n => n.contains(node)); }
    closest(selector) { return match(this, selector) ? this : this.parent?.closest(selector) ?? null; }
    querySelectorAll(selector) { return this.children.flatMap(n => [...(match(n, selector) ? [n] : []), ...n.querySelectorAll(selector)]); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    focus() { document.activeElement = this; document.fire("focusin", { target: this }); }
  }
  document.createElement = tag => new Element(tag);
  document.createElementNS = (_, tag) => new Element(tag);
  document.createTextNode = text => new Element("#text", text);
  return document;
}
const node = (document, tag, attrs = {}) => {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  return el;
};

test("both viewport lifts bind real menu, source, section headings and exact gaps; filter, include and pending controls", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const document = fakeDOM(), model = savedFixture();
    const row = node(document, "div", { "data-sitem": "note", "aria-level": "3" });
    const trigger = node(document, "button", { "data-more": "note", "aria-label": "Note actions" });
    row.append(trigger);
    const menu = renderStashMenu(document, viewport, trigger, stashMenuItems(model, "note"));
    assert.equal(menu.getAttribute("data-smenu"), "note");
    assert.equal(menu.getAttribute("data-df-variant"), viewport);
    assert.equal(menu.style.marginLeft, "36px");
    assert.deepEqual(menu.querySelectorAll("[data-sact]").map(el => el.getAttribute("data-sact")), ["delete", "place", "replace", "detach", "move"]);
    assert.equal(menu.querySelector('[data-sact="delete"]').hasAttribute("data-z57-unwired"), false);
    const chooser = createPlacementChooser(model, "note");
    const ui = renderPlacementDialog(document, viewport, chooser);
    const dialog = ui.dialog, q = dialog.querySelector("[data-placeq]"), incl = dialog.querySelector("[data-incl]");
    assert.equal(dialog.getAttribute("aria-modal"), "true");
    assert.equal(dialog.getAttribute("data-df-variant"), viewport);
    assert.ok(dialog.textContent.includes("A note"));
    assert.equal(q.disabled, false);
    assert.equal(incl.disabled, false);
    assert.equal(incl.checked, true);
    assert.equal(dialog.querySelectorAll("[data-gap]").length, chooser.choices.length);
    assert.equal(ui.intent().includeDescendants, true);
    incl.checked = false;
    incl.fire("change");
    assert.equal(ui.intent().includeDescendants, false);
    assert.ok(dialog.querySelector("[data-placecount]").textContent.includes("items below stay"));
    q.value = "empty heading";
    q.fire("input");
    assert.equal(dialog.querySelectorAll("[data-gap]").length, 1);
    assert.equal(ui.intent().destination.sectionId, "empty");
    q.value = "nothing here matches";
    q.fire("input");
    assert.equal(ui.intent(), null);
    assert.equal(ui.go.disabled, true);
    assert.equal(dialog.querySelector("[data-placenone]").textContent, "No destinations match.");
    q.value = "";
    q.fire("input");
    assert.equal(ui.go.disabled, false);
    ui.setBusy(true);
    assert.equal(ui.intent(), null);
    assert.ok(dialog.querySelectorAll("input, button").every(el => el.disabled));
    ui.setBusy(false);
    assert.equal(ui.intent().includeDescendants, false);
    const copy = renderPlacementDialog(document, viewport, createPlacementChooser(model, "saved", true));
    assert.equal(copy.dialog.querySelector("[data-incl]"), null);
    assert.equal(copy.intent().kind, "duplicate_stash_rows");
    assert.match(copy.dialog.querySelector("[data-placecount]").textContent, /original stays/u);
  }
});

test("inline menu, Escape and modal cancel restore the trigger; only a confirmed visible gap dispatches once", async () => {
  const document = fakeDOM(), model = savedFixture(), frame = node(document, "main");
  const stash = node(document, "div", { "data-cmt-stash": "1" });
  const row = node(document, "div", { "data-sitem": "saved", "aria-level": "1" });
  const trigger = node(document, "button", { "data-more": "saved", "aria-label": "Saved row actions", "aria-expanded": "false" });
  row.append(trigger); stash.append(row); frame.append(stash);
  let release, resize;
  const calls = [];
  const edits = { writable: true, state: () => ({ document: model }), placement(...args) {
    calls.push(args); return new Promise(resolve => { release = resolve; });
  } };
  const dispose = mountStashPlacement({ host: frame, frame, edits, viewport: () => "1280x800", onResize: fn => { resize = fn; } });
  const click = target => frame.fire("click", { target });
  click(trigger);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  const menu = stash.querySelector("[data-smenu]");
  assert.equal(menu.parent, stash);
  assert.equal(document.activeElement.getAttribute("data-sact"), "delete");
  document.defaultView.fire("keydown", { key: "ArrowDown", target: document.activeElement });
  assert.equal(document.activeElement.getAttribute("data-sact"), "place");
  document.defaultView.fire("keydown", { key: "Escape", target: document.activeElement });
  assert.equal(document.activeElement, trigger);
  assert.equal(stash.querySelector("[data-smenu]"), null);
  click(trigger); click(stash.querySelector('[data-sact="delete"]'));
  assert.ok(frame.querySelector("dialog"));
  const deleteDialog = frame.querySelector("dialog");
  assert.equal(deleteDialog.children[0].className, "z57-dialog-heading");
  const deleteFooter = deleteDialog.children.at(-1);
  assert.equal(deleteFooter.className, "z57-dialog-footer");
  assert.equal(deleteFooter.children[1].className, "z57-dialog-primary");
  assert.equal(deleteFooter.children[0].textContent, "Cancel");
  frame.querySelector("dialog").fire("cancel");
  assert.equal(frame.querySelector("dialog"), null);
  assert.equal(document.activeElement, trigger);
  assert.equal(calls.length, 0);
  click(trigger); click(stash.querySelector('[data-sact="place"]'));
  let modal = frame.querySelector("[data-place]");
  assert.equal(stash.inert, true);
  modal.querySelector("[data-placecancel]").fire("click");
  assert.equal(frame.querySelector("[data-place]"), null);
  assert.equal(stash.inert, false);
  assert.equal(document.activeElement, trigger);
  click(trigger); resize();
  assert.equal(stash.querySelector("[data-smenu]"), null);
  click(trigger); click(stash.querySelector('[data-sact="copy"]'));
  modal = frame.querySelector("[data-place]");
  const go = modal.querySelector("[data-placego]");
  go.fire("click"); go.fire("click");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0].kind, "duplicate_stash_rows");
  assert.deepEqual(calls[0][2], placementFocus(createPlacementChooser(model, "saved", true)));
  release({ ok: false });
  await new Promise(resolve => globalThis.setImmediate(resolve));
  assert.equal(frame.querySelector("[data-place]"), null);
  assert.equal(document.activeElement, trigger);
  edits.writable = false;
  click(trigger);
  assert.equal(stash.querySelector("[data-smenu]"), null);
  dispose();
});

test("duplicate preview counts the complete canonical note branch, including checked descendants", () => {
  const model = savedFixture(), before = globalThis.structuredClone(model);
  const entries = projectZ44(model).sections.flatMap(section => section.entries);
  const root = entries.find(entry => entry.rowId === "note");
  // Same closed-branch semantics as extras-duplicate.test.ts; note roots
  // are valid service inputs but intentionally not exposed by the Copy menu.
  for (const include of [true, false]) {
    const p = placementModel.preview(entries, root, "duplicate_stash_rows", include);
    assert.equal(p.count, 4);
    assert.equal(p.label, "Places 4 new rows. The originals stay in Stash.");
    assert.deepEqual([p.skippedCompleted, p.movedClips, p.movedSavedRows], [0, 0, 0]);
  }
  assert.equal(createPlacementChooser(model, "note", true), null);
  assert.deepEqual(model, before);
});

function remountFixture() {
  const document = fakeDOM(), model = savedFixture();
  const edits = { writable: true, state: () => ({ document: model }), placement() { assert.fail("unexpected write"); } };
  let dispose, frame, trigger, resize;
  const mount = (owner = edits, id = "saved", unwired = false) => {
    dispose?.();
    frame = node(document, "main");
    const stash = node(document, "div", { "data-cmt-stash": "1" });
    const row = node(document, "div", { "data-sitem": id, "aria-level": "1" });
    trigger = node(document, "button", { "data-more": id, "aria-label": "Saved actions", "aria-expanded": "false" });
    if (unwired) trigger.setAttribute("data-z44-unwired", "");
    row.append(trigger); stash.append(row); frame.append(stash);
    dispose = mountStashPlacement({ host: frame, frame, edits: owner, viewport: () => "1280x800", onResize: fn => { resize = fn; } });
  };
  mount();
  return { document, edits, model, mount, get trigger() { return trigger; }, get frame() { return frame; },
    menu: () => frame.querySelector("[data-smenu]"),
    press: () => document.fire("pointerdown", { target: trigger, button: 0, pointerId: 1 }),
    click: (detail = 1) => frame.fire("click", { target: trigger, detail, pointerId: 1 }),
    escape: () => document.defaultView.fire("keydown", { target: document.activeElement, key: "Escape" }),
    resize: () => resize(), dispose: () => dispose() };
}

test("first physical Stash press survives remount, trailing click is consumed only once", () => {
  const f = remountFixture();
  f.press();
  f.mount();
  assert.ok(f.menu());
  assert.equal(f.trigger.getAttribute("aria-expanded"), "true");
  assert.equal(f.document.activeElement.getAttribute("data-sact"), "delete");
  f.document.fire("pointerup", { target: f.trigger, pointerId: 1 });
  f.click();
  assert.ok(f.menu(), "trailing physical click must not toggle the restored menu closed");
  f.mount();
  assert.ok(f.menu(), "already open menu survives another writer redraw");
  f.press(); f.click();
  assert.equal(f.menu(), null, "independent second click toggles normally");
  f.press(); f.click();
  f.escape();
  assert.equal(f.document.activeElement, f.trigger);
  f.mount();
  assert.equal(f.menu(), null, "Escape cannot resurrect a menu");
  f.dispose();
});

test("Stash pointer holds the typing blur redraw until the click opens the menu", async () => {
  const f = remountFixture();
  let holds = 0, releases = 0, openAtRelease = false;
  f.edits.holdBlurRefresh = () => {
    holds++;
    return () => { holds--; releases++; openAtRelease = !!f.menu(); };
  };
  f.press();
  assert.equal(holds, 1, "a physical press must protect the live trigger before prose blur");
  f.document.fire("pointerup", { target: f.trigger, pointerId: 1 });
  assert.equal(holds, 1, "native click still needs the original trigger");
  f.click();
  assert.ok(f.menu());
  assert.equal(holds, 0);
  assert.equal(releases, 1);
  assert.equal(openAtRelease, true, "the blur refresh must see the opened menu");
  f.mount();
  assert.ok(f.menu(), "the blur redraw carries the opened menu, not an unfinished press");
  assert.equal(f.document.activeElement.getAttribute("data-sact"), "delete");
  f.escape();
  f.press();
  f.document.fire("pointercancel", { target: f.trigger, pointerId: 1 });
  assert.equal(holds, 0);
  f.press();
  f.document.fire("pointerup", { target: f.trigger, pointerId: 1 });
  await new Promise(resolve => globalThis.setTimeout(resolve, 10));
  assert.equal(holds, 0, "a pointerup without a click releases its hold");
  assert.equal(f.menu(), null);
  f.press();
  f.document.defaultView.fire("blur");
  assert.equal(holds, 0);
  f.press();
  f.dispose();
  assert.equal(holds, 0);
});

test("cancelled, outside, resized, nonwritable and different-controller presses do not reopen", () => {
  const f = remountFixture();
  f.press(); f.document.fire("pointercancel", { target: f.trigger, pointerId: 1 }); f.mount();
  assert.equal(f.menu(), null);
  f.press(); f.mount();
  assert.ok(f.menu());
  f.document.fire("pointercancel", { target: f.trigger, pointerId: 1 });
  assert.equal(f.menu(), null);
  f.mount();
  assert.equal(f.menu(), null);
  f.press(); f.document.fire("pointerup", { target: f.frame, pointerId: 1 }); f.mount();
  assert.equal(f.menu(), null);
  f.press(); f.document.fire("pointerdown", { target: f.frame, button: 0 }); f.mount();
  assert.equal(f.menu(), null);
  f.press(); f.resize(); f.mount();
  assert.equal(f.menu(), null);
  f.press(); f.edits.writable = false; f.mount();
  assert.equal(f.menu(), null);
  f.edits.writable = true; f.mount();
  assert.equal(f.menu(), null);
  f.press(); f.mount(f.edits, "saved", true);
  assert.equal(f.menu(), null);
  f.mount();
  assert.equal(f.menu(), null);
  f.press(); f.model.id = "different-document"; f.mount();
  assert.equal(f.menu(), null);
  f.press(); f.mount({ ...f.edits });
  assert.equal(f.menu(), null);
  f.dispose();
});

function draftMenuFixture() {
  const document = fakeDOM(), host = node(document, "main"), root = node(document, "div");
  host.append(root);
  host.getBoundingClientRect = () => ({ top: 0, left: 0 });
  host.clientWidth = 900; host.scrollTop = 0;
  const spoken = { ...row("b", "Two"), tokens: [{ id: "word-b", value: "Two", startOffset: 0, endOffset: 3 }] };
  const model = { ...doc(row("a", "[pause]"), spoken, row("c", "Three"),
    { id: "section", type: "section", title: "Other" }, row("d", "Four")), id: "draft" };
  const buttons = {}, bands = {};
  for (const id of ["a", "b", "c", "d"]) {
    const band = bands[id] = node(document, "div", { "data-rowband": id });
    const button = buttons[id] = node(document, "button", { "data-rowmenu": id, "aria-label": "Actions " + id, "aria-haspopup": "menu" });
    button.getBoundingClientRect = () => ({ bottom: 100, right: 800 });
    band.append(button); root.append(band);
  }
  const calls = [], prompts = [], audioChoices = [], subscribers = new Set();
  let accept = true, resolve, resize;
  document.defaultView.confirm = message => { prompts.push(message); return accept; };
  const edits = { writable: true, state: () => ({ document: model }),
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
    action(...args) { calls.push(args); return new Promise(done => { resolve = done; }); } };
  const mount = () => mountRowMenu({ root, scroller: () => host, edits,
    viewport: () => "1280x800", onResize: fn => { resize = fn; },
    openAudio: options => { audioChoices.push(options); } });
  let dispose = mount();
  const menu = () => host.querySelector("[data-cmt-rm]");
  const toolbar = () => root.querySelector("[data-z57-range]");
  const click = target => root.fire("click", { target });
  const open = id => click(buttons[id]);
  const pick = key => { const m = menu(); m.fire("click", { target: m.querySelector('[data-cmt-rm-item="' + key + '"]') }); };
  return { document, root, host, model, edits, buttons, bands, calls, prompts, audioChoices, menu, toolbar, click, open, pick,
    answer: value => { accept = value; },
    finish: async ok => { resolve({ ok }); await new Promise(done => setImmediate(done)); },
    start: id => { open(id); pick("range"); },
    key: (key, target = document.activeElement, extra = {}) => document.fire("keydown", { key, target, ...extra }),
    action: key => toolbar().querySelector('[data-z57-range-action="' + key + '"]'),
    selected: () => root.querySelectorAll("[data-z57-range-selected]").map(el => el.getAttribute("data-rowband")),
    changed: () => { for (const fn of subscribers) fn(); },
    resize: () => resize(), dispose: () => dispose(),
    remount: () => { dispose(); dispose = mount(); } };
}

test("Draft menu opens the audio chooser for that row, guards blank Delete, and keeps the Stash command", async () => {
  const f = draftMenuFixture();
  f.open("b"); f.pick("music");
  assert.equal(f.menu(), null);
  assert.equal(f.audioChoices[0].row.id, "b");
  assert.equal(f.calls.length, 0);
  f.open("a"); f.pick("delete");
  assert.equal(f.prompts.length, 0);
  assert.deepEqual(f.calls[0][0], { kind: "delete_rows", rowIds: ["a"] });
  assert.deepEqual(f.calls[0][2].rowIntent.rowIds, ["a"]);
  assert.deepEqual(f.calls[0][2].undoFocus, { selector: "#rm-a" });
  assert.deepEqual(f.calls[0][2].after, { selector: "#next-z11-row2 [data-undo]" });
  f.open("b"); assert.equal(f.menu(), null, "in-flight action prevents another dispatch");
  await f.finish(false);
  assert.equal(f.document.activeElement, f.buttons.a);
  f.open("b"); f.pick("stash");
  assert.equal(f.calls[1][0].kind, "stash_rows");
  assert.deepEqual(f.calls[1][0].rowIds, ["b"]);
  assert.equal(f.calls[1][2].rowIntent, undefined);
  await f.finish(true);
  f.dispose();
});

test("populated Delete asks first, cancellation makes no write, and permission or identity loss refuses", async () => {
  const f = draftMenuFixture();
  f.answer(false); f.open("b"); f.pick("delete");
  assert.deepEqual(f.prompts, ["Delete this row?"]);
  assert.equal(f.calls.length, 0); assert.equal(f.document.activeElement, f.buttons.b);
  f.answer(true); f.open("b");
  f.edits.writable = false; f.pick("delete"); assert.equal(f.calls.length, 0);
  f.dispose();
  const g = draftMenuFixture();
  g.open("b"); g.model.id = "different"; g.pick("delete");
  assert.equal(g.calls.length, 0); g.dispose();
  const staleStash = draftMenuFixture();
  staleStash.open("b"); staleStash.model.id = "different"; staleStash.pick("stash");
  assert.equal(staleStash.calls.length, 0, "stale menu cannot invoke even the legacy unguarded Stash route");
  staleStash.dispose();
  const h = draftMenuFixture();
  h.open("b"); h.document.defaultView.confirm = () => { h.model.activeDraft.blocks[1].text = "changed"; return true; };
  h.pick("delete"); assert.equal(h.calls.length, 0); h.dispose();
  const i = draftMenuFixture();
  i.open("b"); i.pick("delete");
  assert.deepEqual(i.calls[0][0], { kind: "delete_rows", rowIds: ["b"] });
  assert.deepEqual(i.prompts, ["Delete this row?"]);
  await i.finish(true); i.dispose();
});

test("range refuses crossing, confirms inclusive backwards order, and dispatches one exact Delete group", async () => {
  const f = draftMenuFixture();
  f.start("c");
  assert.deepEqual(f.selected(), ["c"]);
  assert.equal(f.action("delete").disabled, true);
  f.action("delete").fire("click"); assert.equal(f.calls.length, 0);
  // Even if a stale DOM control becomes enabled, an unconfirmed intent must
  // not dispatch. UI disabled state is not the command guard.
  f.action("delete").disabled = false;
  f.action("delete").fire("click"); assert.equal(f.calls.length, 0);
  f.click(f.bands.d);
  assert.match(f.toolbar().textContent, /one section/);
  assert.equal(f.action("stash-group").disabled, true);
  assert.deepEqual(f.selected(), ["c"]); assert.equal(f.calls.length, 0);
  f.click(f.bands.a);
  assert.deepEqual(f.selected(), ["a", "b", "c"]);
  assert.match(f.toolbar().textContent, /3 rows selected/);
  assert.equal(f.document.activeElement, f.action("delete"));
  f.answer(false); f.action("delete").fire("click");
  assert.equal(f.calls.length, 0); assert.equal(f.document.activeElement, f.buttons.c);
  f.answer(true); f.start("c"); f.click(f.bands.a);
  const old = f.action("delete");
  old.fire("click"); old.fire("click");
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0][0], { kind: "delete_rows", rowIds: ["a", "b", "c"] });
  assert.deepEqual(f.calls[0][2].rowIntent.rowIds, ["a", "b", "c"]);
  assert.deepEqual(f.prompts, ["Delete 3 selected rows?", "Delete 3 selected rows?"]);
  await f.finish(false); assert.equal(f.document.activeElement, f.buttons.c);
  f.dispose();
});

test("keyboard previews without writing; Enter confirms; Stash group uses its own command", async () => {
  const f = draftMenuFixture();
  f.start("a");
  assert.equal(f.document.activeElement, f.buttons.a);
  assert.equal(f.key("ArrowDown").prevented, true);
  assert.deepEqual(f.selected(), ["a", "b"]);
  assert.equal(f.action("stash-group").disabled, true);
  assert.equal(f.key("Enter").prevented, true);
  assert.equal(f.action("stash-group").disabled, false);
  f.action("stash-group").fire("click");
  const [command, label, options] = f.calls[0];
  assert.equal(command.kind, "stash_group_rows");
  assert.deepEqual(command.rowIds, ["a", "b"]);
  assert.ok(command.bundleId && command.groupId && command.bundleId !== command.groupId);
  assert.deepEqual([command.sectionId, command.parentRowId, command.afterRowId], [null, null, null]);
  assert.equal(label, "Stash group");
  assert.deepEqual(options.rowIntent.rowIds, ["a", "b"]);
  assert.equal(f.prompts.length, 0);
  await f.finish(true); f.dispose();
});

test("range cancels with Escape, outside, resize, overlay replacement, disposal, and stale basis", () => {
  const f = draftMenuFixture();
  f.start("a"); f.click(f.bands.b);
  const old = f.action("delete");
  assert.equal(old.disabled, false);
  assert.equal(f.key("Escape").prevented, true);
  assert.equal(f.toolbar(), null);
  assert.equal(f.document.activeElement, f.buttons.a);
  assert.equal(f.buttons.a.getAttribute("aria-label"), "Actions a");
  assert.equal(f.buttons.a.getAttribute("aria-haspopup"), "menu");
  f.start("b"); f.click(f.bands.c);
  old.fire("click"); assert.equal(f.calls.length, 0, "detached controls cannot dispatch a new range");
  f.document.fire("pointerdown", { target: f.host });
  assert.equal(f.toolbar(), null);
  f.start("a"); f.resize(); assert.equal(f.toolbar(), null);
  f.start("a");
  assert.equal(f.buttons.a.hasAttribute("aria-haspopup"), false);
  const other = () => {};
  claimOverlay(f.document, other); assert.equal(f.toolbar(), null);
  releaseOverlay(f.document, other);
  f.start("a"); f.click(f.bands.b);
  f.model.activeDraft.blocks[1].text = "changed"; f.changed();
  assert.match(f.toolbar().textContent, /changed/);
  assert.equal(f.action("delete").disabled, true);
  f.action("delete").fire("click"); assert.equal(f.calls.length, 0);
  f.action("cancel").fire("click");
  f.start("a"); f.edits.writable = false; f.changed(); assert.equal(f.toolbar(), null);
  f.edits.writable = true; f.start("a"); f.remount();
  assert.equal(f.toolbar(), null); assert.deepEqual(f.selected(), []);
  f.start("a"); f.dispose(); assert.equal(f.toolbar(), null);
  assert.equal(f.key("ArrowDown", f.buttons.a).prevented, undefined);
});

test("a single blank range confirms endpoint, offers only Delete row, and does not prompt", async () => {
  const f = draftMenuFixture();
  f.start("a"); f.key("Enter");
  assert.equal(f.action("delete").textContent, "Delete row");
  assert.equal(f.action("stash-group").disabled, true);
  f.action("delete").fire("click");
  assert.equal(f.prompts.length, 0);
  assert.deepEqual(f.calls[0][0], { kind: "delete_rows", rowIds: ["a"] });
  await f.finish(true); f.dispose();
});

test("Draft menu carries an open logical row across typing redraw but not across project identity", () => {
  const f = draftMenuFixture();
  let held = 0;
  f.edits.holdBlurRefresh = () => { held++; return () => { held--; }; };
  f.document.fire("pointerdown", { target: f.buttons.b, button: 0, pointerId: 1 });
  assert.equal(held, 1);
  f.document.fire("pointerup", { target: f.buttons.b, pointerId: 1 });
  f.open("b");
  assert.equal(held, 0); assert.ok(f.menu());
  f.remount(); assert.ok(f.menu());
  f.model.id = "new-project"; f.remount(); assert.equal(f.menu(), null);
  f.dispose();
});

test("range does not intercept typing, IME or global Undo, and late refusal cannot focus a disposed mount", async () => {
  const f = draftMenuFixture();
  f.start("b");
  assert.equal(f.key("z", f.buttons.b, { ctrlKey: true }).prevented, undefined);
  assert.equal(f.key("ArrowDown", f.buttons.b, { isComposing: true }).prevented, undefined);
  const prose = node(f.document, "div", { contenteditable: "true" });
  f.bands.b.append(prose);
  prose.focus();
  assert.equal(f.toolbar(), null);
  assert.equal(f.key("ArrowDown", prose).prevented, undefined);
  f.open("a"); f.pick("delete");
  f.remount();
  f.buttons.c.focus();
  await f.finish(false);
  assert.equal(f.document.activeElement, f.buttons.c);
  f.dispose();
});


test("direct Restore holds the physical click through typing blur and dispatches captured identity only while writable", async () => {
  const f = remountFixture();
  const extras = node(f.document, "div", { "data-z68-extras": "" });
  const button = node(f.document, "button", { "data-xrestore": "saved" });
  extras.append(button); f.frame.append(extras);
  const intent = { rowIds: ["saved"], destination: { sectionId: null, afterRowId: null, beforeRowId: null } };
  const item = { id: "saved", sum: "Row" };
  let holds = 0; const calls = [];
  f.edits.holdBlurRefresh = () => { holds++; return () => { holds--; }; };
  f.edits.placement = async (...args) => { calls.push(args); return { ok: true }; };
  f.document.fire("pointerdown", { target: button, button: 0, pointerId: 1 });
  assert.equal(holds, 1);
  f.document.fire("pointerup", { target: button, pointerId: 1 });
  assert.equal(holds, 1);
  assert.equal((await restoreExtra(f.edits, intent, item)).ok, true);
  f.frame.fire("click", { target: button, detail: 1, pointerId: 1 });
  assert.equal(holds, 0);
  assert.equal(calls[0][0], intent);
  assert.equal(calls[0][2].undoFocus.selector, '[data-xrestore="saved"]');
  assert.deepEqual(calls[0][2].after, { selector: '[data-rowmenu="saved"]' });
  f.edits.writable = false;
  assert.equal((await restoreExtra(f.edits, intent, item)).ok, false);
  assert.equal(calls.length, 1);
  f.dispose();
});

test("Stash command chooser uses captured identity, exact section, and entire branches", async () => {
  const { createStashActions } = await import("../../packages/project-service-host/browser/stash-actions.js");
  const model = savedFixture();
  const basis = placementModel.stashActionBasis(model, "note");
  assert.deepEqual(basis.sections.map(section => section.id), [null]);
  assert.deepEqual(basis.clips.map(clip => clip.rowId), ["clip", "checked"]);
  let current = structuredClone(model), commands = [];
  const actions = createStashActions(async resolve => {
    commands.push(resolve(current)); return true;
  }, () => basis.model, () => "new-bundle");
  await actions.moveOutline("note", placementModel.stashSectionDestination(basis, null), basis.model);
  const moved = commands[0].outline ?? commands[0].entries;
  assert.deepEqual(moved.filter(item => item.sectionId === null).map(item => item.rowId), ["note", "done", "under", "clip"]);
  assert.equal(moved.find(item => item.rowId === "under").parentRowId, "done");
  await actions.attachFootage("note", "checked", true, basis.model);
  assert.deepEqual(commands[1], { kind: "replace_stash_footage", noteRowId: "note", clipRowId: "checked", releasedBundleId: "new-bundle" });
  await actions.detachFootage("note", undefined, basis.model);
  assert.deepEqual(commands[2], { kind: "detach_stash_footage", noteRowId: "note", bundleId: "new-bundle" });
  await actions.attachFootage("done", "checked", false, basis.model);
  assert.deepEqual(commands[3], { kind: "attach_stash_footage", noteRowId: "done", clipRowId: "checked" });
  await actions.deleteSaved("note", basis.model);
  assert.deepEqual(commands[4], { kind: "delete_rows", rowIds: ["note", "done", "under", "clip"], stashBranch: { attachedClipIds: ["attached"] } });
  await actions.deleteSaved("g2", basis.model);
  assert.deepEqual(commands[5].rowIds, ["g1", "g2"]);
  current.stash[0].rows[0].text = "Changed elsewhere";
  await assert.rejects(actions.detachFootage("note", undefined, basis.model), /saved Stash changed/);
  assert.equal(commands.length, 6);
  assert.equal(placementModel.stashSectionDestination(basis, "missing"), null);
  const pin = { researchProjectId: projectId, clipId: projectId, clipVersion: 1 };
  assert.equal(placementModel.verifiedStashClip({ researchClip: pin }), true);
  assert.equal(placementModel.verifiedStashClip({ researchClip: { ...pin, clipVersion: 0 } }), false);
  model.stash[0].rows.find(row => row.id === "clip").researchClip = pin;
  assert.equal(stashMenuItems(model, "clip").find(item => item.key === "open").wired, true);
});

test("classic staged editor captures exact ordered members without changing the saved branch", async () => {
  const { createStashRowEditorDocument } = await import("../../packages/project-service-host/browser/stash-row-editor.js");
  const model = savedFixture(), before = structuredClone(model);
  const basis = placementModel.stashActionBasis(model, "g2");
  assert.deepEqual(basis.members.map(row => row.id), ["g1", "g2"]);
  const staged = createStashRowEditorDocument(basis.model, basis.members, basis.groupId);
  assert.deepEqual(staged.activeDraft.blocks.slice(-2).map(row => row.id), ["g1", "g2"]);
  assert.equal(staged.stash[0].rows.some(row => row.id === "g1"), false);
  staged.activeDraft.blocks.at(-1).text = "Private edit";
  assert.deepEqual(model, before);
  assert.throws(() => createStashRowEditorDocument(model, basis.members.slice(0, 1), basis.groupId), /membership changed/);
  assert.throws(() => createStashRowEditorDocument(model, [...basis.members].reverse(), basis.groupId), /membership changed/);
  assert.throws(() => createStashRowEditorDocument(model, basis.members.slice(0, 1)), /as a group/);
});

test("a staged Stash edit saves over someone else's script change, never over a changed Stash", async () => {
  const { createStashActions, documentStashSnapshot } = await import("../../packages/project-service-host/browser/stash-actions.js");
  const model = savedFixture();
  for (const id of ["note", "g2"]) {
    const basis = placementModel.stashActionBasis(model, id);
    const current = structuredClone(model), commands = [];
    const actions = createStashActions(async resolve => { commands.push(resolve(current)); return true; }, () => basis.model, () => "id");
    const save = () => actions.saveMembers(basis.members, { groupId: basis.groupId, expectedRevision: model.rowEditRevision ?? 0,
      expectedRowIds: basis.members.map(row => row.id), stashSnapshot: documentStashSnapshot(basis.model) });
    // A peer's words advance the row revision and leave the saved rows alone.
    current.activeDraft.blocks.find(block => block.type !== "section").text += " peer";
    current.rowEditRevision = (model.rowEditRevision ?? 0) + 3;
    assert.equal(await save(), true);
    if (basis.groupId) assert.equal(commands[0].expectedRevision, current.rowEditRevision, "the group save names the current revision");
    else assert.deepEqual(commands[0], { kind: "edit_row", rowId: id, row: basis.members[0] });
    current.stash[0].rows[0].text = "Changed elsewhere";
    await assert.rejects(save(), /Stash group changed/);
    assert.equal(commands.length, 1);
  }
});

test("Stash section dialog cancels without writes and confirms only the selected destination", async () => {
  const document = fakeDOM(), model = savedFixture(), frame = node(document, "main");
  const stash = node(document, "div", { "data-cmt-stash": "1" });
  const row = node(document, "div", { "data-sitem": "g2", "aria-level": "1" });
  const trigger = node(document, "button", { "data-more": "g2", "aria-label": "Group actions", "aria-expanded": "false" });
  row.append(trigger); stash.append(row); frame.append(stash);
  const commands = [];
  const edits = { writable: true, state: () => ({ document: model }), async stashCommand(resolve, label) {
    commands.push([resolve(model), label]); return { ok: true };
  } };
  const dispose = mountStashPlacement({ host: frame, frame, edits, viewport: () => "1280x800", onResize() {} });
  const open = () => {
    frame.fire("click", { target: trigger });
    frame.fire("click", { target: stash.querySelector('[data-sact="move"]') });
    return frame.querySelector("dialog");
  };
  let dialog = open();
  const confirm = d => d.querySelectorAll("button").find(button => button.textContent === "Move");
  assert.equal(confirm(dialog).disabled, true);
  dialog.fire("cancel");
  assert.equal(commands.length, 0);
  assert.equal(document.activeElement, trigger);
  dialog = open();
  const radio = dialog.querySelector("input");
  radio.checked = true; radio.fire("change");
  assert.equal(confirm(dialog).disabled, false);
  confirm(dialog).fire("click"); confirm(dialog).fire("click");
  await new Promise(resolve => globalThis.setImmediate(resolve));
  assert.equal(commands.length, 1);
  const moved = commands[0][0].outline ?? commands[0][0].entries;
  assert.deepEqual(moved.filter(item => item.sectionId === null).map(item => item.rowId), ["g1", "g2"]);
  assert.equal(frame.querySelector("dialog"), null);
  assert.equal(document.activeElement, trigger);
  dispose();
});

test("#2226 one compatible Stash visual can return to an exact narrated row, without guessing words", () => {
  const model = savedFixture();
  // Use the real ID-less ActiveDraft shape.
  const target = model.activeDraft.blocks[0];
  target.version = 2;
  target.tokens = [{ id: "word", value: "First" }];
  const clip = model.stash[0].rows.find(row => row.id === "clip");
  clip.payload = { kind: "visual", pictureKind: "clip", payloadId: "placed", source: { kind: "media_reference" } };
  clip.visualOnlyTiming = { kind: "visual_only", selectedSourceRange: { startFrame: 12, durationFrames: 30 } };
  clip.payload.audioPolicy = "full";
  const chooser = createPlacementChooser(model, "clip");
  const choice = chooser.choices.find(choice => choice.intent.kind === "stash_insert_intent");
  assert.match(choice.label, /attach to words later/);
  const intent = placementIntent(chooser, "", choice.key);
  assert.deepEqual(intent, captureStashInsert(model, "clip", target.id));
  assert.deepEqual(stashInsertFor(model, intent, () => "new-slot"), {
    kind: "insert_stash_visual", stashRowId: "clip", destinationRowId: target.id, destinationSlotId: "new-slot",
  });
  for (const mutate of [
    d => d.activeDraft.id = "other",
    d => d.activeDraft.blocks[0].version++,
    d => d.activeDraft.blocks[0].primaryVisualSequence.version++,
    d => d.activeDraft.blocks[0].tokens = [],
    d => d.stash[0].rows.find(row => row.id === "clip").visualOnlyTiming.selectedSourceRange.durationFrames++,
    d => d.stash[0].rows.find(row => row.id === "clip").visualOnlyTiming.durationOverrideMs = 8000,
    d => d.stash[0].rows.find(row => row.id === "clip").stashChecklist = { completed: true },
    d => d.stashGroups.push({ id: "new", rowIds: ["clip", "saved"] }),
  ]) {
    const changed = structuredClone(model);
    mutate(changed);
    assert.equal(stashInsertFor(changed, intent, () => assert.fail("stale placement allocated ID")), null);
  }
});

test("#2270 note body uses the exact note edit, preserves attachment and completion, and never writes cancelled or stale drafts", async () => {
  const { documentStashSnapshot } = await import("../../packages/project-service-host/browser/stash-actions.js");
  const document = fakeDOM(), model = savedFixture(), frame = node(document, "main");
  const note = model.stash[0].rows.find(row => row.id === "note");
  Object.assign(note, { plainDirection: true, version: 1, stashChecklist: { completed: true, manualRevision: 1 } });
  let current = structuredClone(model);
  const commands = [], retained = [];
  const edits = { writable: true, state: () => ({ document: current }), retain: text => retained.push(text),
    async stashCommand(resolve, label, focus, basis, research, after, beforeRedraw) {
      if (documentStashSnapshot(current) !== documentStashSnapshot(basis)) return { ok: false };
      commands.push({ command: resolve(current), label, focus, after });
      await beforeRedraw?.();
      return { ok: true };
    } };
  const makePanel = () => {
    const stash = node(document, "div", { "data-cmt-stash": "1" });
    const row = node(document, "div", { "data-sitem": "note" });
    const body = node(document, "button", { "data-open": "note" });
    row.append(body); stash.append(row); frame.append(stash);
    return { stash, body };
  };
  let { stash, body } = makePanel();
  const dispose = mountStashPlacement({ host: frame, frame, edits, viewport: () => "1280x800", onResize() {} });
  const click = () => frame.fire("click", { target: body });
  const form = () => frame.querySelector("[data-z44-edit-note]");
  const wait = () => new Promise(resolve => globalThis.setImmediate(resolve));
  edits.writable = false; click(); assert.equal(form(), null); edits.writable = true;
  body.setAttribute("data-z44-unwired", "1"); click(); assert.equal(form(), null); body.removeAttribute("data-z44-unwired");
  body.setAttribute("data-open", "done"); click(); assert.equal(form(), null); body.setAttribute("data-open", "note");
  click(); assert.equal(form().querySelector("textarea").value, "A note");
  form().querySelector("textarea").value = "Cancelled";
  form().querySelectorAll("button").find(button => button.textContent === "Cancel").fire("click");
  assert.equal(form(), null); assert.equal(document.activeElement, body); assert.equal(commands.length, 0);
  click(); form().fire("submit"); await wait(); assert.equal(form(), null); assert.equal(commands.length, 0);
  click();
  const editing = form(), input = editing.querySelector("textarea");
  input.value = "Edited [literal] note";
  const prior = stash;
  ({ stash, body } = makePanel());
  rehomeStashNoteEditor(edits, stash); prior.remove();
  assert.equal(form(), editing); assert.equal(document.activeElement, input); assert.equal(body.hidden, true);
  editing.fire("submit"); editing.fire("submit"); await wait();
  assert.equal(commands.length, 1); assert.equal(form(), null);
  const { command, focus } = commands[0];
  assert.equal(command.kind, "edit_row"); assert.equal(command.rowId, "note");
  assert.equal(command.row.id, note.id); assert.equal(command.row.version, 2);
  assert.equal(command.row.text, "Edited [literal] note");
  assert.deepEqual(command.row.attachedFootage, note.attachedFootage);
  assert.deepEqual(command.row.stashChecklist, note.stashChecklist);
  assert.ok(command.row.tokens.every(token => token.spoken === false));
  assert.equal(focus.selector, '[data-open="note"]');
  assert.equal(document.activeElement, body); assert.deepEqual(retained, []);
  click(); form().querySelector("textarea").value = "Stale draft";
  current.stash[0].rows.find(row => row.id === "note").text = "Peer edit";
  form().fire("submit"); await wait();
  assert.equal(commands.length, 1); assert.equal(form().querySelector("textarea").value, "Stale draft");
  assert.match(form().querySelector('[role="status"]').textContent, /not saved/);
  dispose(); assert.deepEqual(retained, ["Stale draft"]); assert.equal(form(), null);
});

test("#2270 deferred body activation refuses changed identity, permission, saved text, or focus", async () => {
  const document = fakeDOM(), frame = node(document, "main");
  const stash = node(document, "div", { "data-cmt-stash": "1" });
  const row = node(document, "div", { "data-sitem": "note" });
  const body = node(document, "button", { "data-open": "note" });
  row.append(body); stash.append(row); frame.append(stash);
  const initial = savedFixture();
  let current = structuredClone(initial), finish;
  const edits = { writable: true, state: () => ({ document: current }),
    holdBlurRefresh: () => () => new Promise(resolve => { finish = resolve; }),
    stashCommand() { assert.fail("opening a note cannot write"); } };
  const dispose = mountStashPlacement({ host: frame, frame, edits, viewport: () => "1280x800", onResize() {} });
  const form = () => frame.querySelector("[data-z44-edit-note]");
  const wait = () => new Promise(resolve => globalThis.setImmediate(resolve));
  const gesture = async change => {
    current = structuredClone(initial); edits.writable = true;
    document.fire("pointerdown", { target: body, button: 0, pointerId: 1, isPrimary: true });
    frame.fire("click", { target: body });
    assert.equal(typeof finish, "function");
    assert.equal(form(), null);
    change(); finish(); finish = undefined; await wait();
  };
  for (const change of [
    () => { current.id = "other-document"; },
    () => { current.projectId = "other-project"; },
    () => { current.stash[0].rows.find(item => item.id === "note").text = "Peer edit"; },
    () => { edits.writable = false; },
    () => { frame.focus(); },
  ]) {
    await gesture(change); assert.equal(form(), null);
  }
  await gesture(() => {}); assert.ok(form());
  edits.writable = false;
  form().querySelector("textarea").value = "Refused after opening";
  form().fire("submit"); await wait(); assert.ok(form());
  dispose();
});

test("#2581 retains refused row words synchronously only for the originating live editor scope", () => {
  const identity = {}, calls = [];
  let current = true;
  const model = { projectId: "project", id: "document" };
  const edits = { sessionIdentity: identity, writable: true, state: () => ({ document: model }),
    retain: text => calls.push(text) };
  const retain = () => retainSavedRowText(edits, identity, "project", "document", () => current, "HARBOUR");
  assert.equal(retain(), true);
  assert.deepEqual(calls, ["HARBOUR"]);
  edits.sessionIdentity = {};
  assert.equal(retain(), false);
  edits.sessionIdentity = identity;
  edits.writable = false;
  assert.equal(retain(), true); // copy-only recovery is not a canonical write
  edits.writable = true;
  model.projectId = "other";
  assert.equal(retain(), false);
  model.projectId = "project";
  model.id = "other";
  assert.equal(retain(), false);
  model.id = "document";
  current = false;
  assert.equal(retain(), false);
  current = true;
  delete edits.retain;
  assert.equal(retain(), false);
  assert.deepEqual(calls, ["HARBOUR", "HARBOUR"]);
});
