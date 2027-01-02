import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { addMenu, cardMenu, menuAction, mountVisualMenus, placeMenu, selectionMenu, standaloneSoundItems, typeMenu, visualOf } from "../../packages/project-service-host/browser/next/z51-visual-menus.js";
import { createEdits } from "../../packages/project-service-host/browser/next/z50-typing.js";
import { captureSelection, resolveSelection, selectionHeading, selectionAction, selectionTypeAvailable, rowAddAction } from "../../packages/project-service-host/browser/next/z51-selection-model.js";
import { captureMoveRow, captureNarratedCard } from "../../packages/project-service-host/browser/next/z53-card-drag-model.js";
import { createScriptWriter, undoTitle } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
import { savedGraphics } from "../../packages/project-service-host/browser/next/z33-graphics-data.js";
import { createGraphicCard } from "../../packages/project-service-host/browser/next/z33-graphics.js";

// DF-51 (#1158): the visual menus of S03 r29 as carried in r36 (baseVals menuItems).
const items = menu => menu.items.map(({ label, meta, action }) => [label, meta ?? null, action]);

test("a Footage card's ⋯ lists only supported actions", () => {
  assert.equal(cardMenu({ kind: "clip", words: true, cutaway: false }).label, "Footage actions");
  assert.deepEqual(items(cardMenu({ kind: "clip", words: true, cutaway: false })), [
    ["Change type…", null, "type"],
    ["Delete", null, "delete"],
  ]);
});

test("On Camera and the other kinds keep r36's conditions for each action", () => {
  // Unsupported On Camera actions are omitted, not inert.
  assert.deepEqual(items(cardMenu({ kind: "oc", words: true, cutaway: false })),
    []);
  // Drawn on its exact words, On Camera changes type by adding a visual there. It is never deleted.
  const camera = { rowId: "r", slotId: "oc" };
  assert.deepEqual(items(cardMenu({ kind: "oc", words: true, camera, commentAnchor: { kind: "card" } })),
    [["Change type…", null, "type"], ["Comment", null, "comment"]]);
  assert.deepEqual(items(typeMenu({ kind: "oc", camera })), [
    ["Web Capture", null, "change:capture"], ["Onscreen Placeholder", null, "change:placeholder"],
    ["Need to Find", null, "change:needfind"], ["Visual Undefined", null, "change:undefined"]]);
  const oc = { rowId: "r", slotId: "oc", kind: "oc", camera };
  assert.deepEqual(menuAction("change:needfind", { visual: oc, rowId: "r" }, () => "x"),
    { command: { kind: "camera_type_intent", basis: camera, visualType: "need_to_find" }, label: "Change type to Need to Find" });
  for (const action of ["change:still", "change:clip", "change:oc", "delete"])
    assert.equal(menuAction(action, { visual: oc, rowId: "r" }, () => "x"), null, action);
  // A plain save cannot change a pinned Research clip in place; deleting it is fine.
  assert.deepEqual(items(cardMenu({ kind: "clip", words: true, pinned: true })).filter(([, , action]) => action),
    [["Delete", null, "delete"]]);
  // #2330: in the middle of a visual it can be deleted, which gives the words back to that visual.
  const middle = { ...oc, cutaway: true, placement: "placed" };
  assert.deepEqual(items(cardMenu({ ...middle, commentAnchor: { kind: "card" } })),
    [["Change type…", null, "type"], ["Comment", null, "comment"], ["Delete", null, "delete"]]);
  assert.deepEqual(menuAction("delete", { visual: middle }, () => "unused"),
    { command: { kind: "delete_visual", blockId: "r", slotId: "oc" }, label: "Delete On Camera" });
  assert.equal(menuAction("delete", { visual: oc }, () => "unused"), null);
  assert.equal(cardMenu({ kind: "oc", words: true, cutaway: false }).label, "On Camera actions");
  // A Still Image without words has nothing to reselect; it has no media to trim.
  assert.deepEqual(cardMenu({ kind: "still", words: false, cutaway: false }).items.map(item => item.label),
    ["Change type…", "Delete"]);
  assert.deepEqual(cardMenu({ kind: "undefined", words: true, cutaway: false }).items.map(item => item.label),
    ["Change type…", "Delete"]);
  assert.equal(cardMenu({ kind: "undefined", words: true, cutaway: false }).label, "Visual Undefined actions");
  assert.deepEqual(cardMenu({ kind: "placeholder", words: true, cutaway: false }).items.map(item => item.label),
    ["Change type…", "Delete"]);
});

test("Change type lists every other type; the ones the app can save are wired", () => {
  const menu = typeMenu({ kind: "clip", cutaway: false });
  assert.equal(menu.label, "Change type");
  assert.deepEqual(items(menu), [
    ["On Camera", null, "change:oc"],
    ["Still Image", null, "change:still"],
    ["Web Capture", null, "change:capture"],
    ["Onscreen Placeholder", null, "change:placeholder"],
    ["Need to Find", null, "change:needfind"],
    ["Visual Undefined", null, "change:undefined"],
  ]);
  // A cutaway cannot become On Camera (r36 vtype).
  assert.ok(!typeMenu({ kind: "still", cutaway: true }).items.some(item => item.label === "On Camera"));
  assert.ok(typeMenu({ kind: "oc", cutaway: false }).items.every(item => item.label !== "On Camera"));
});

test("+ Visual lists the eight types, Footage first; a wordless row can add the source-free ones", () => {
  const narrated = addMenu({ wordless: false, picker: true, range: true, graphics: true });
  assert.equal(narrated.label, "Add a visual");
  assert.deepEqual(items(narrated), [
    ["Footage", "choose from clips logged in VERA Research", "pick:clip"],
    ["On Camera", null, "range:oc"], ["Still Image", null, "pick:still"], ["Web Capture", null, "add:capture"], ["Graphic", null, "range:graphic"],
    ["Onscreen Placeholder", null, "add:placeholder"], ["Need to Find", null, "add:needfind"],
    ["Visual Undefined", "choose the type later", "range:undefined"],
  ]);
  assert.deepEqual(addMenu({ wordless: true }).items.filter(item => item.action).map(item => item.action),
    ["add:capture", "add:placeholder", "add:needfind"]);
  // Wall of Text (#610) is offered only where the script can hold it.
  assert.equal(addMenu({ wordless: true, wallAllowed: true }).items.at(-1).action, "add:wall");
  assert.ok(![narrated, addMenu({ wordless: true })].some(menu => menu.items.some(item => item.action === "add:wall")));
});

const row = { id: "r1", type: "narration", state: "active", text: "Fog rolls in.",
  tokens: [{ id: "t1", value: "Fog", startOffset: 0, endOffset: 3 }],
  primaryVisualSequence: { id: "seq", version: 7, slots: [
    { id: "s1", kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "visual", pictureKind: "intentional_placeholder" } },
    { id: "s2", kind: "content", relation: { kind: "cutaway", parentSlotId: "s1" },
      payload: { kind: "on_camera" } },
  ] } };
const document = { projectId: "p", rowEditRevision: 3, activeDraft: { blocks: [row,
  { id: "v1", type: "visual_only", state: "active", payloads: [] }] } };

test("wordless Web Capture menu dispatches the supported guarded row command", () => {
  const model = { projectId: "project", id: "doc", rowEditRevision: 3, activeDraft: { blocks: [
    { id: "v1", type: "visual_only", version: 1,
      payload: { kind: "visual", payloadId: "existing", pictureKind: "intentional_placeholder" } },
  ] } };
  const basis = captureMoveRow(model, "v1");
  assert.ok(basis);
  assert.ok(addMenu({ wordless: true }).items.some(item => item.action === "add:capture"));
  let id = 0;
  assert.deepEqual(rowAddAction("capture", model, basis, () => "id-" + ++id), {
    command: { kind: "add_visual_to_wordless_row", rowId: "v1", payloadId: "id-1", slotId: "id-2", visualType: "web_capture" },
    label: "Add Web Capture",
  });
  const stale = structuredClone(model);
  stale.activeDraft.blocks[0].version++;
  assert.equal(rowAddAction("capture", stale, basis, () => assert.fail("stale basis allocated an identity")), null);
});

test("a card's ⋯ resolves to its saved row, slot and r36 kind", () => {
  assert.deepEqual(visualOf(document, "r1", "s1"), { rowId: "r1", slotId: "s1", kind: "placeholder", words: true, cutaway: false, pinned: false, placement: "placed" });
  assert.deepEqual(visualOf(document, "r1", "s2"), { rowId: "r1", slotId: "s2", kind: "oc", words: true, cutaway: true, pinned: false, placement: "placed" });
  assert.equal(visualOf(document, "r1", "missing"), null);
  assert.equal(visualOf(document, "v1", "s1"), null);
});

test("each wired pick becomes the model's own command and r36's Undo label", () => {
  const ids = (() => { let n = 0; return () => "id-" + ++n; })();
  const visual = visualOf(document, "r1", "s1");
  assert.deepEqual(menuAction("delete", { visual }, ids),
    { command: { kind: "delete_visual", blockId: "r1", slotId: "s1" }, label: "Delete Placeholder" });
  assert.deepEqual(menuAction("change:needfind", { visual }, ids),
    { command: { kind: "change_visual_type", blockId: "r1", slotId: "s1", to: { type: "need_to_find" } },
      label: "Change type to Need to Find" });
  assert.deepEqual(menuAction("change:still", { visual }, ids).command.to, { type: "still_image" });
  assert.deepEqual(menuAction("add:placeholder", { rowId: "v1" }, ids), {
    command: { kind: "add_visual_to_wordless_row", rowId: "v1", payloadId: "id-1", slotId: "id-2", visualType: "onscreen_placeholder" },
    label: "Add Placeholder" });
  assert.equal(menuAction("type", { visual }, ids), null);
  assert.equal(menuAction(null, { visual }, ids), null);
});

test("the menu opens below its trigger, or above when it does not fit (r36 menuPlace)", () => {
  const scroller = { top: 100, bottom: 780 };
  const below = placeMenu({ trigger: { left: 700, right: 760, top: 300, bottom: 324 }, height: 200, scroller,
    viewport: { width: 1280, height: 800 }, align: "left" });
  assert.deepEqual(below, { left: 700, top: 330, maxHeight: 440 });
  const above = placeMenu({ trigger: { left: 700, right: 760, top: 700, bottom: 724 }, height: 300, scroller,
    viewport: { width: 1280, height: 800 }, align: "left" });
  assert.deepEqual(above, { left: 700, top: 394, maxHeight: 588 });
  // A card's ⋯ lines the menu's right side up with it, 280 px to its left.
  const right = placeMenu({ trigger: { left: 1040, right: 1060, top: 300, bottom: 320 }, height: 100, scroller,
    viewport: { width: 1280, height: 800 }, align: "right" });
  assert.equal(right.left, 780);
});

// The writer sends each visual command with the version the Authoring host checks.
test("the writer saves a visual command as one Undo step with its expected version", async () => {
  const calls = [];
  let revision = 4;
  const request = async (path, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path, body });
    if (path !== "/authoring/command") {
      revision += 1;
      return { ok: true, status: 200, json: async () => ({ revision, digest: "sha256:" + "1".repeat(64) }) };
    }
    if (body.command.slotId === "refused") {
      return { ok: false, status: 422, json: async () => ({ ok: false, diagnostics: [{ message: "Keep one visual." }] }) };
    }
    const blocks = body.document.activeDraft.blocks.map(block => block.id === "r1"
      ? { ...block, primaryVisualSequence: { ...block.primaryVisualSequence, slots: block.primaryVisualSequence.slots.slice(1) } } : block);
    return { ok: true, status: 200, json: async () => ({ ok: true, document: { ...body.document, activeDraft: { blocks } } }) };
  };
  const w = createScriptWriter({ projectId: "p", head: { document, revision: 4, digest: "sha256:" + "0".repeat(64) },
    headers: {}, request, newId: () => "x" });
  const focus = { selector: "#z20-script [data-addvisual=\"r1\"]" };
  const result = await w.visual("r1", { kind: "delete_visual", blockId: "r1", slotId: "s1" }, "Delete Placeholder", focus);
  assert.deepEqual(result, { ok: true, focus, undoToken: w.read().undoEpoch });
  assert.deepEqual(calls[0], { path: "/authoring/command", body: { document,
    command: { kind: "delete_visual", blockId: "r1", slotId: "s1" }, expectedSequenceVersion: 7 } });
  assert.equal(undoTitle(w.read()), "Undo Delete Placeholder (Cmd/Ctrl+Z)");
  await w.settled();
  assert.equal(w.read().save, "saved");
  assert.equal(w.read().document.activeDraft.blocks[0].primaryVisualSequence.slots.length, 1);
  // Undo puts the visual back.
  await w.undo();
  assert.equal(w.read().document, document);

  await w.visual("v1", { kind: "add_visual_to_wordless_row", rowId: "v1", payloadId: "a", slotId: "b", visualType: "need_to_find" }, "Add Need to Find");
  assert.equal(calls.at(-2).body.expectedRowEditRevision, 3);
  assert.equal(Object.hasOwn(calls.at(-2).body, "expectedSequenceVersion"), false);

  const refused = await w.visual("r1", { kind: "delete_visual", blockId: "r1", slotId: "refused" }, "Delete Placeholder");
  assert.deepEqual(refused, { ok: false, message: "Keep one visual." });
  assert.equal(w.read().message, "Keep one visual.");
});

test("Trim is wired only when the actual occurrence controller is supported", () => {
  assert.equal(cardMenu({ kind: "clip", pinned: true, trim: true }).items.find(i => i.label === "Trim").action, "trim");
  assert.equal(cardMenu({ kind: "clip", pinned: true }).items.find(i => i.label === "Trim"), undefined);
  assert.deepEqual(cardMenu({ kind: "clip", pinned: true, trim: true, standalone: true }).items.filter(i => i.action).map(i => i.action), ["trim"]);
  assert.equal(menuAction("trim", {}, () => "unused"), null);
});

test("waiting cards use the waiting slot ID, never payload ID or narrated words", () => {
  const payload = { kind: "visual", payloadId: "wp", pictureKind: "intentional_placeholder" };
  const d = { activeDraft: { blocks: [{ ...row, unattachedVisuals: [
    { slotId: "w1", version: 1, payload },
    { slotId: "w2", version: 1, payload: { kind: "visual", pictureKind: "unresolved_visual", researchClip: { researchProjectId: "rp", clipId: "c" } } },
    { slotId: "w3", version: 1, payload: { kind: "on_camera" } },
    { slotId: "w4", version: 1, payload: { kind: "visual", pictureKind: "unknown" } },
  ] }] } };
  const v = visualOf(d, "r1", "w1");
  assert.deepEqual(v, { rowId: "r1", slotId: "w1", kind: "placeholder", words: false, cutaway: false, pinned: false, placement: "waiting", payloadId: "wp" });
  for (const id of ["wp", "w3", "w4", "", undefined]) assert.equal(visualOf(d, "r1", id), null);
  assert.equal(visualOf(d, "other", "w1"), null);
  assert.equal(cardMenu(v).label, "Onscreen Placeholder actions");
  assert.equal(typeMenu(v).items.find(i => i.label === "Visual Undefined"), undefined);
  assert.deepEqual(menuAction("delete", { visual: v }, () => "unused").command,
    { kind: "delete_visual", blockId: "r1", slotId: "w1" });
  assert.deepEqual(menuAction("change:needfind", { visual: v }, () => "unused").command,
    { kind: "change_visual_type", blockId: "r1", slotId: "w1", to: { type: "need_to_find" } });
  assert.equal(menuAction("change:undefined", { visual: v }, () => "unused"), null);
  const pin = visualOf(d, "r1", "w2");
  assert.equal(pin.kind, "clip");
  assert.equal(pin.pinned, true);
  assert.ok(!cardMenu(pin).items.some(i => i.label === "Reselect range"));
  assert.deepEqual(cardMenu(pin).items.filter(i => i.action).map(i => i.action), ["delete"]);
  assert.equal(menuAction("change:still", { visual: pin }, () => "unused"), null);
});

test("standalone Z32 primary and additional cards use payload IDs and have no slot mutations", () => {
  const d = { activeDraft: { blocks: [{ id: "v", type: "visual_only",
    payload: { kind: "visual", pictureKind: "image", payloadId: "p1" },
    additionalVisuals: [{ payload: { kind: "visual", pictureKind: "graphic", payloadId: "p2" } }] }] } };
  const v = visualOf(d, "v", "p1");
  assert.deepEqual(v, { rowId: "v", slotId: "p1", kind: "still", words: false, cutaway: false, pinned: false, placement: "standalone", payloadId: "p1" });
  assert.equal(cardMenu(v).label, "Still Image actions");
  assert.ok(cardMenu(v).items.every(i => i.action === null));
  assert.ok(!cardMenu(v).items.some(i => i.label === "Reselect range"));
  assert.ok(typeMenu(v).items.every(i => i.action === null));
  assert.equal(visualOf(d, "v", "v"), null);
  assert.equal(visualOf(d, "v", "p2").kind, "graphic");
  assert.equal(menuAction("delete", { visual: v }, () => "unused"), null);
  assert.equal(menuAction("change:needfind", { visual: v }, () => "unused"), null);
});

test("standalone first footage uses row identity and its separate pin; additional cards use payload identity", () => {
  const d = { activeDraft: { blocks: [{ id: "v", type: "visual_only",
    payload: { kind: "visual", pictureKind: "unresolved_visual", payloadId: "p1" },
    researchClip: { researchProjectId: "rp", clipId: "c" },
    additionalVisuals: [{ payload: { kind: "visual", pictureKind: "clip", payloadId: "p2" } }] }] } };
  const v = visualOf(d, "v", "v");
  assert.equal(v.kind, "clip");
  assert.equal(v.pinned, true);
  assert.equal(v.words, false);
  assert.equal(cardMenu(v).label, "Footage actions");
  assert.equal(visualOf(d, "v", "p1"), null);
  assert.equal(visualOf(d, "v", "p2").kind, "clip");
  assert.equal(visualOf(d, "other", "p2"), null);
});

test("return and overlay IDs do not resolve; unsupported direct picks fail closed", () => {
  const d = { activeDraft: { blocks: [{ ...row, primaryVisualSequence: { slots: [
    ...row.primaryVisualSequence.slots, { id: "ret", kind: "return", parentSlotId: "s1" },
  ] }, overlayEvents: [{ id: "overlay", payload: { kind: "visual", pictureKind: "graphic" } }] }] } };
  assert.equal(visualOf(d, "r1", "ret"), null);
  assert.equal(visualOf(d, "r1", "overlay"), null);
  const oc = visualOf(d, "r1", "s2");
  assert.equal(menuAction("delete", { visual: { ...oc, cutaway: false } }, () => "unused"), null);
  assert.deepEqual(menuAction("delete", { visual: oc }, () => "unused").command, { kind: "delete_visual", blockId: "r1", slotId: "s2" });
  assert.equal(menuAction("change:still", { visual: oc }, () => "unused"), null);
  assert.equal(menuAction("delete", {}, () => "unused"), null);
  assert.equal(menuAction("change:still", {}, () => "unused"), null);
});

// #1560: snapshots use real UTF-16 token positions, never a substring match.
const selectionRow = { ...row, version: 4, text: "😀Fog [quiet] fog rolls.",
  tokens: [
    { id: "first", value: "😀Fog", startOffset: 0, endOffset: 5 },
    { id: "stage", value: "quiet", startOffset: 7, endOffset: 12, spoken: false },
    { id: "second", value: "fog", startOffset: 14, endOffset: 17 },
    { id: "last", value: "rolls.", startOffset: 18, endOffset: 24 },
  ] };
const selectionDoc = { ...document, id: "doc", activeDraft: { blocks: [selectionRow] } };
const selected = { rowId: "r1", text: selectionRow.text, selection: { start: 15, end: 21 } };
const withRow = (nextRow, doc = selectionDoc) => ({ ...doc, activeDraft: { blocks: [nextRow] } });
const selectionIntent = (snapshot, type = "needfind") => ({ kind: "selected_words_visual", snapshot, type });

function selectionWriter({ initial = selectionDoc, editResult, deferEdit, refuse = false } = {}) {
  const calls = [];
  let revision = 4, n = 0;
  const request = async (path, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path, body });
    if (path !== "/authoring/command") return { ok: true, status: 200,
      json: async () => ({ revision: ++revision, digest: "saved" }) };
    if (body.command.kind === "edit_narration_text") {
      if (deferEdit) await deferEdit;
      if (!editResult) return { ok: false, status: 422, json: async () => ({ ok: false }) };
      return { ok: true, json: async () => ({ ok: true, document: typeof editResult === "function" ? editResult(body) : editResult }) };
    }
    if (refuse) return { ok: false, status: 422, json: async () => ({ ok: false, diagnostics: [{ message: "Refused by model." }] }) };
    const current = body.document.activeDraft.blocks[0];
    return { ok: true, json: async () => ({ ok: true, document: withRow({ ...current,
      primaryVisualSequence: { ...current.primaryVisualSequence, version: current.primaryVisualSequence.version + 1,
        slots: [...current.primaryVisualSequence.slots, { id: body.command.slotId }] } }, body.document) }) };
  };
  const writer = createScriptWriter({ projectId: "p", head: { document: initial, revision, digest: "initial" },
    headers: {}, request, newId: () => "new-" + ++n });
  return { writer, calls, allocated: () => n };
}

test("selection capture snaps partial repeated words, skips directions and produces the r36 heading", () => {
  const input = globalThis.structuredClone(selected);
  const snap = captureSelection(selectionDoc, input);
  assert.ok(Object.isFrozen(snap) && Object.isFrozen(snap.selection));
  input.selection.start = 0;
  const words = resolveSelection(selectionDoc, snap);
  assert.deepEqual(words, { startTokenId: "second", endTokenId: "last", startOffset: 14, endOffset: 24, first: "fog", last: "rolls." });
  assert.equal(selectionHeading(words), "Add a visual on “fog” … “rolls”");
  const one = captureSelection(selectionDoc, { ...selected, selection: { start: 2, end: 3 } });
  assert.equal(selectionHeading(resolveSelection(selectionDoc, one)), "Add a visual on “😀Fog”");
  const across = captureSelection(selectionDoc, { ...selected, selection: { start: 7, end: 16 } });
  assert.equal(selectionHeading(resolveSelection(selectionDoc, across)), "Add a visual on “fog”");
  for (const range of [{ start: 7, end: 12 }, { start: 5, end: 6 }, { start: 15, end: 15 },
    { start: 21, end: 15 }, { start: -1, end: 2 }, { start: 0, end: 25 }]) {
    assert.equal(captureSelection(selectionDoc, { ...selected, selection: range }), null);
  }
  assert.equal(captureSelection(withRow({ ...selectionRow, plainDirection: true }), selected), null);
  assert.equal(captureSelection(withRow({ ...selectionRow, tokens: selectionRow.tokens.map(t => ({ ...t, id: undefined })) }), selected), null);
});

for (const [shape, range, heading] of [
  ["multiple", selected.selection, "Add a visual on “fog” … “rolls”"],
  ["single", { start: 2, end: 3 }, "Add a visual on “😀Fog”"],
]) test("selected visual menu offers all configured choices for " + shape + " words", () => {
  const snapshot = captureSelection(selectionDoc, { ...selected, selection: range });
  const words = resolveSelection(selectionDoc, snapshot);
  assert.ok(words);
  const menu = selectionMenu(words, "Ctrl+Shift+F", true, true);
  assert.equal(menu.label, heading);
  assert.deepEqual(items(menu), [
    ["Footage", "Ctrl+Shift+F", "select:clip"], ["On Camera", null, "select:oc"], ["Still Image", null, "select:still"],
    ["Web Capture", null, "select:capture"], ["Graphic", null, "select:graphic"], ["Onscreen Placeholder", null, "select:placeholder"],
    ["Need to Find", null, "select:needfind"], ["Visual Undefined", null, "select:undefined"],
  ]);
});

const invalidSelectedTypes = [undefined, null, "unknown", "clip", "visual_undefined", "__proto__", "constructor"];

test("removed or unknown selected type cannot resolve or allocate IDs", () => {
  const snapshot = captureSelection(selectionDoc, selected);
  for (const type of invalidSelectedTypes) {
    assert.equal(selectionTypeAvailable(type), false, String(type));
    assert.equal(selectionAction(type, selectionDoc, snapshot, () => {
      assert.fail("invalid selected type allocated an ID");
    }), null, String(type));
  }
});

test("removed or unknown selected intent cannot allocate IDs, send a command or save", async () => {
  for (const type of invalidSelectedTypes) {
    const { writer, calls, allocated } = selectionWriter();
    const snapshot = await writer.captureSelection(selected);
    assert.ok(snapshot);
    const result = await writer.visual("r1", { kind: "selected_words_visual", snapshot, type });
    await writer.settled();
    assert.equal(result.ok, false, String(type));
    assert.equal(calls.length, 0);
    assert.equal(allocated(), 0);
    assert.deepEqual(writer.read().undo, []);
    assert.equal(writer.read().document, selectionDoc);
  }
});

for (const [type, visualType, label] of [
  ["placeholder", "onscreen_placeholder", "Add Placeholder on selected words"],
  ["needfind", "need_to_find", "Add Need to Find on selected words"],
  ["undefined", "visual_undefined", "Add Undefined on selected words"],
  ["capture", "web_capture", "Add Web Capture on selected words"],
  ["oc", "on_camera", "Add On Camera on selected words"],
]) test("selected " + type + " sends exact IDs and sequence version, saves once and undoes exactly", async () => {
  const { writer, calls } = selectionWriter();
  const snapshot = await writer.captureSelection(selected);
  assert.ok(snapshot);
  assert.equal((await writer.visual("r1", selectionIntent(snapshot, type))).ok, true);
  await writer.settled();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { path: "/authoring/command", body: { document: selectionDoc,
    command: { kind: "add_visual_on_selection", blockId: "r1", slotId: "new-1", payloadId: "new-2",
      startTokenId: "second", endTokenId: "last", visualType }, expectedSequenceVersion: 7 } });
  assert.deepEqual(calls[1].body.document, writer.read().document);
  assert.equal(undoTitle(writer.read()), "Undo " + label + " (Cmd/Ctrl+Z)");
  assert.equal(writer.read().undo.length, 1);
  await writer.undo();
  await writer.settled();
  assert.deepEqual(calls.at(-1).body.document, selectionDoc);
  assert.equal(writer.read().document, selectionDoc);
  assert.equal(writer.read().undo.length, 0);
});

test("stale selected identity, unsupported type and model refusal never save or add Undo", async () => {
  const snapshot = captureSelection(selectionDoc, selected);
  for (const initial of [
    { ...selectionDoc, id: "other" },
    withRow({ ...selectionRow, version: 5 }),
    withRow({ ...selectionRow, text: "changed" }),
    withRow({ ...selectionRow, state: "excluded" }),
    withRow({ ...selectionRow, primaryVisualSequence: { ...selectionRow.primaryVisualSequence, version: 8 } }),
    withRow({ ...selectionRow, tokens: selectionRow.tokens.map(t => t.id === "second" ? { ...t, id: "replacement" } : t) }),
  ]) {
    const { writer, calls, allocated } = selectionWriter({ initial });
    assert.equal((await writer.visual("r1", selectionIntent(snapshot))).ok, false);
    await writer.settled();
    assert.equal(calls.length, 0);
    assert.equal(allocated(), 0);
    assert.deepEqual(writer.read().undo, []);
    assert.equal(writer.read().document, initial);
  }
  const { writer, calls, allocated } = selectionWriter({ refuse: true });
  assert.equal((await writer.visual("r1", selectionIntent(snapshot, "clip"))).ok, false);
  assert.equal((await writer.visual("r1", selectionIntent({ ...snapshot, projectId: "other" }))).ok, false);
  assert.equal((await writer.visual("other", selectionIntent(snapshot))).ok, false);
  assert.equal(allocated(), 0);
  assert.equal(calls.length, 0);
  assert.equal((await writer.visual("r1", selectionIntent(snapshot))).ok, false);
  await writer.settled();
  assert.equal(calls.length, 1);
  assert.deepEqual(writer.read().undo, []);
  assert.equal(writer.read().document, selectionDoc);
  assert.equal(writer.read().message, "Refused by model.");
});

test("a selection captured before a queued coverage change cannot use its newer sequence version", async () => {
  const { writer, calls } = selectionWriter();
  const snapshot = await writer.captureSelection(selected);
  const prior = writer.visual("r1", { kind: "delete_visual", blockId: "r1", slotId: "s1" }, "Delete");
  const pick = writer.visual("r1", selectionIntent(snapshot));
  assert.equal((await prior).ok, true);
  assert.equal((await pick).ok, false);
  await writer.settled();
  assert.equal(calls.filter(c => c.path === "/authoring/command").length, 1);
  assert.deepEqual(writer.read().undo, [{ label: "Delete" }]);
});

// A held pointer may retain the mounted document across its own typing PUT.
const typeCard = { ...selectionRow.primaryVisualSequence.slots[0], version: 1,
  payload: { kind: "visual", pictureKind: "image", payloadId: "still-payload" } };
const typeDoc = withRow({ ...selectionRow, primaryVisualSequence: {
  ...selectionRow.primaryVisualSequence, slots: [typeCard, selectionRow.primaryVisualSequence.slots[1]] } });
const typeBasis = captureMoveRow(typeDoc, "r1");
const typedCardDoc = card => withRow({ ...typeDoc.activeDraft.blocks[0], text: selectionRow.text + "!",
  version: 5, primaryVisualSequence: { ...typeDoc.activeDraft.blocks[0].primaryVisualSequence,
    version: 8, slots: [card, selectionRow.primaryVisualSequence.slots[1]] } }, typeDoc);
const changeIntent = basis => ({ kind: "card_type_intent", basis, slotId: "s1", payloadId: "still-payload", to: { type: "need_to_find" } });

test("#2296 a stale document PUT never installs the reviewed replacement or creates Undo", async () => {
  const original = globalThis.structuredClone(typeDoc);
  const old = original.activeDraft.blocks[0].primaryVisualSequence.slots[0];
  old.payload = { kind: "visual", pictureKind: "clip", payloadId: "old-payload", researchClip: { clipId: "pin" } };
  const document = globalThis.structuredClone(original);
  document.activeDraft.blocks[0].primaryVisualSequence.slots[0] = {
    ...old, id: "new-slot", payload: { kind: "undefined", payloadId: "new-payload" },
  };
  const calls = [];
  const dropped = [{ what: "research_clip", message: "The link was dropped." }];
  const writer = createScriptWriter({ projectId: original.projectId, head: {
    document: original, revision: 4, digest: "sha256:" + "0".repeat(64),
  }, headers: {}, newId: () => "mutation", request: async (path, init) => {
    calls.push([path, JSON.parse(init.body)]);
    return path === "/authoring/command"
      ? { ok: true, status: 200, json: async () => ({ ok: true, document, evidence: { dropped } }) }
      : { ok: false, status: 409 };
  } });
  const basis = writer.cardTypeBasis(original, captureMoveRow(original, "r1"), old.id, old.payload.payloadId);
  assert.ok(basis);
  const edit = { kind: "replace_research_clip", blockId: "r1", slotId: old.id, payloadId: old.payload.payloadId,
    newSlotId: "new-slot", newPayloadId: "new-payload", visualType: "visual_undefined" };
  assert.equal((await writer.visual("r1", edit)).ok, false);
  assert.deepEqual(calls, []);
  const reviewed = writer.visual("r1", { kind: "card_type_intent", basis, slotId: edit.slotId, payloadId: edit.payloadId,
    replacement: edit, confirmReplacement: details => {
      assert.deepEqual(details, dropped);
      assert.equal(calls.length, 1);
      assert.equal(writer.read().document, original);
      return true;
    } }, "Change type to Visual Undefined");
  assert.equal((await reviewed).ok, false);
  assert.equal(calls[1][1].expectedRevision, 4);
  assert.equal(writer.read().document, original);
  assert.deepEqual(writer.read().undo, []);
});

test("#2226 held card type uses only the acknowledged own typing transition and sends its exact sequence version", async () => {
  const typed = typedCardDoc({ ...typeCard, version: 2 });
  const { writer, calls } = selectionWriter({ initial: typeDoc, editResult: typed });
  const edit = writer.edit("r1", selectionRow.text, selectionRow.text + "!", { typing: true });
  assert.equal(writer.cardTypeBasis?.(typeDoc, typeBasis, "s1", "still-payload") ?? null, null);
  assert.equal((await edit).ok, true);
  await writer.settled();
  const basis = writer.cardTypeBasis?.(typeDoc, typeBasis, "s1", "still-payload");
  assert.deepEqual(basis, { ...captureNarratedCard(typed, "r1", "s1", "still-payload"), draftId: null });
  assert.equal((await writer.visual("r1", changeIntent(basis))).ok, true);
  await writer.settled();
  assert.equal(calls[2].body.expectedSequenceVersion, 8);
  assert.equal(calls[2].body.command.slotId, "s1");
  assert.equal(writer.read().undo.length, 2);
});

test("#2226 stale card type cannot rebase across unknown document, changed payload, pin or non-typing edit", async () => {
  const typed = typedCardDoc({ ...typeCard, version: 2 });
  for (const [initial, editResult, typing] of [
    [typed, null, false],
    [typeDoc, typedCardDoc({ ...typeCard, payload: { ...typeCard.payload, displayName: "Collaborator rename" } }), true],
    [typeDoc, typedCardDoc({ ...typeCard, payload: { ...typeCard.payload, researchStill: { id: "pin" } } }), true],
    [typeDoc, typed, false],
  ]) {
    const { writer, calls } = selectionWriter({ initial, editResult });
    if (editResult) assert.equal((await writer.edit("r1", selectionRow.text, selectionRow.text + "!", { typing })).ok, true);
    await writer.settled();
    assert.equal(writer.cardTypeBasis?.(typeDoc, typeBasis, "s1", "still-payload") ?? null, null);
    const count = calls.length;
    assert.equal((await writer.visual("r1", changeIntent({ ...captureNarratedCard(typeDoc, "r1", "s1", "still-payload"), draftId: null }))).ok, false);
    assert.equal(calls.length, count);
  }
});

test("optimistic selection waits for its queued typing, then uses committed IDs and Undo restores typed document", async () => {
  const typed = withRow({ ...selectionRow, text: selectionRow.text + " Again", version: 5,
    tokens: [...selectionRow.tokens, { id: "real-new-word", value: "Again", startOffset: 25, endOffset: 30 }],
    primaryVisualSequence: { ...selectionRow.primaryVisualSequence, version: 8 } });
  let release;
  const deferEdit = new Promise(resolve => { release = resolve; });
  const { writer, calls } = selectionWriter({ editResult: typed, deferEdit });
  const edit = writer.edit("r1", selectionRow.text, typed.activeDraft.blocks[0].text, { typing: true });
  const target = { ...selected, text: typed.activeDraft.blocks[0].text, selection: { start: 26, end: 29 } };
  const pending = writer.captureSelection(target);
  target.selection.start = 0;
  release();
  assert.equal((await edit).ok, true);
  const snapshot = await pending;
  assert.equal(snapshot.startTokenId, "real-new-word");
  assert.equal(snapshot.sequenceVersion, 8);
  await writer.settled();
  assert.equal((await writer.visual("r1", selectionIntent(snapshot))).ok, true);
  await writer.settled();
  const sent = calls.filter(c => c.path === "/authoring/command").at(-1).body;
  assert.equal(sent.expectedSequenceVersion, 8);
  assert.equal(sent.command.startTokenId, "real-new-word");
  assert.equal(sent.command.endTokenId, "real-new-word");
  await writer.undo();
  await writer.settled();
  assert.deepEqual(calls.at(-1).body.document, typed);
  assert.deepEqual(writer.read().undo, [{ label: "Edit narration" }]);
});

test("optimistic selection cannot resolve without matching successful queued typing", async () => {
  const { writer, calls } = selectionWriter();
  const target = { ...selected, text: selected.text + "!", selection: { start: 15, end: 21 } };
  assert.equal(await writer.captureSelection(target), null);
  const edit = writer.edit("r1", selected.text, target.text);
  const snapshot = writer.captureSelection(target);
  assert.equal((await edit).ok, false);
  assert.equal(await snapshot, null);
  assert.equal((await writer.visual("r1", selectionIntent(null))).ok, false);
  await writer.settled();
  assert.equal(calls.length, 1);
  assert.deepEqual(writer.read().undo, []);
});

test("a pending text edit invalidates authoritative snapshots, even when the old words still exist", async () => {
  const typed = withRow({ ...selectionRow, text: selectionRow.text + "!",
    version: 5, tokens: selectionRow.tokens.map(t => t.id === "last" ? { ...t, value: "rolls.!", endOffset: 25 } : t) });
  const { writer, calls } = selectionWriter({ editResult: typed });
  const snapshot = await writer.captureSelection(selected);
  const edit = writer.edit("r1", selectionRow.text, typed.activeDraft.blocks[0].text);
  const pick = writer.visual("r1", selectionIntent(snapshot));
  assert.equal((await edit).ok, true);
  assert.equal((await pick).ok, false);
  await writer.settled();
  assert.equal(calls.length, 2); // typing POST and PUT only
  assert.deepEqual(writer.read().undo, [{ label: "Edit narration" }]);
  assert.equal(writer.read().document, typed);
});

test("selection commands cannot bypass the snapshot guard or be retargeted by mutating a queued intent", async () => {
  const { writer, calls, allocated } = selectionWriter();
  const snapshot = await writer.captureSelection(selected);
  assert.equal((await writer.visual("r1", { kind: "add_visual_on_selection", blockId: "r1",
    slotId: "s", payloadId: "p", startTokenId: "second", endTokenId: "last", visualType: "need_to_find" })).ok, false);
  assert.equal(calls.length, 0);
  assert.equal(allocated(), 0);
  const intent = selectionIntent(globalThis.structuredClone(snapshot));
  const pick = writer.visual("r1", intent);
  intent.type = "placeholder";
  intent.snapshot.selection.start = 0;
  intent.snapshot.startTokenId = "first";
  assert.equal((await pick).ok, true);
  await writer.settled();
  assert.equal(calls[0].body.command.visualType, "need_to_find");
  assert.equal(calls[0].body.command.startTokenId, "second");
});

test("capture waits for pending same-row round-trip edits even when text equals the saved text", async () => {
  const typed = withRow({ ...selectionRow, text: selectionRow.text + "x", version: 5 });
  const restored = withRow({ ...selectionRow, version: 6 });
  const { writer } = selectionWriter({ editResult: ({ document }) => document.activeDraft.blocks[0].version === 4 ? typed : restored });
  const first = writer.edit("r1", selected.text, selected.text + "x");
  const second = writer.edit("r1", selected.text + "x", selected.text);
  const captured = writer.captureSelection(selected);
  assert.equal((await first).ok, true);
  assert.equal((await second).ok, true);
  assert.equal((await captured).rowVersion, 6);
  await writer.settled();
});

test("optimistic capture follows its own row despite a later queued edit in another row", async () => {
  const other = { ...selectionRow, id: "r2" };
  const initial = { ...selectionDoc, activeDraft: { blocks: [selectionRow, other] } };
  const { writer } = selectionWriter({ initial, editResult: ({ document, command }) => ({
    ...document, activeDraft: { blocks: document.activeDraft.blocks.map(row => row.id === command.rowId
      ? { ...row, text: row.text + "x", version: row.version + 1 } : row) },
  }) });
  const first = writer.edit("r1", selected.text, selected.text + "x");
  const second = writer.edit("r2", selected.text, selected.text + "x");
  const captured = writer.captureSelection({ ...selected, text: selected.text + "x" });
  assert.equal((await first).ok, true);
  assert.equal((await second).ok, true);
  assert.equal((await captured).rowVersion, 5);
  await writer.settled();
});

test("optimistic capture refuses an intervening queued non-typing action", async () => {
  const typed = withRow({ ...selectionRow, text: selectionRow.text + "!", version: 5 });
  const { writer, calls } = selectionWriter({ editResult: typed });
  const edit = writer.edit("r1", selectionRow.text, typed.activeDraft.blocks[0].text);
  const prior = writer.visual("r1", { kind: "delete_visual", blockId: "r1", slotId: "s1" }, "Delete");
  const snap = await writer.captureSelection({ ...selected, text: typed.activeDraft.blocks[0].text });
  assert.equal(snap, null);
  assert.equal((await edit).ok, true);
  assert.equal((await prior).ok, true);
  await writer.settled();
  assert.equal(calls.filter(c => c.path === "/authoring/command").length, 2);
});

// Minimal DOM contract: exercise the actual menu owner without launching a browser.
function mountMenuFixture(savedDocument, controls = [], { withFootage = false, onReselect, commentable, viewport = "1280x800" } = {}) {
  const listeners = new Map(), calls = [], footageCalls = [];
  const focusState = { active: undefined };
  let holds = 0;
  const holdEvents = [];
  class Element {
    constructor(tag, text) { this.tag = tag; this.text = text; this.attrs = {}; this.children = []; this.style = {}; this.scrollHeight = 200; this.events = new Map(); }
    addEventListener(name, fn) { this.events.set(name, fn); }
    setAttribute(k, v) { this.attrs[k] = v; }
    getAttribute(k) { return this.attrs[k] ?? null; }
    hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    get attributes() { return Object.keys(this.attrs).map(name => ({ name })); }
    get textContent() { return this.text ?? this.children.map(child => child.textContent).join(""); }
    set textContent(value) { this.text = value; this.children = []; }
    append(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n); } }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); }
    contains(node) { return this === node || this.children.some(n => n.contains(node)); }
    focus() { focusState.active = this; }
    matches(selector) {
      return selector.split(",").some(part => {
        const match = part.trim().match(/^\[([^=\]]+)(?:=([^\]]+))?\]$/u);
        return match && this.hasAttribute(match[1]) && (match[2] === undefined || this.attrs[match[1]] === match[2]);
      });
    }
    querySelectorAll(selector) {
      return this.children.flatMap(node => [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0]; }
    closest(selector) {
      if (selector.startsWith("[data-menu-pop] [role=")) {
        const item = this.closest(selector.slice("[data-menu-pop] ".length));
        return item?.parent?.closest("[data-menu-pop]") ? item : null;
      }
      return this.matches(selector) ? this : this.parent?.closest(selector) ?? null;
    }
    getBoundingClientRect() { return { left: 700, right: 730, top: 200, bottom: 224 }; }
  }
  const frame = new Element("frame");
  const scroller = new Element("scroller");
  scroller.getBoundingClientRect = () => ({ top: 0, bottom: 800 });
  const doc = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag), createTextNode: text => new Element("#text", text),
    get activeElement() { return focusState.active; }, defaultView: { innerWidth: 1280, innerHeight: 800, navigator: { platform: "MacIntel" },
      addEventListener() {}, removeEventListener() {}, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout },
    getElementById: id => id === "next-page-scroller" ? scroller : null, addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name) };
  const root = new Element("root");
  root.ownerDocument = doc;
  const buttons = controls.map(({ rowId, id, marker = "data-z32-unwired", add = false, footage, graphic }) => {
    const rowNode = new Element("row");
    rowNode.setAttribute("data-rowid", rowId);
    root.append(rowNode);
    if (graphic) {
      const card = createGraphicCard(doc, graphic, viewport);
      rowNode.append(card);
      return card.querySelector("[data-vmore]");
    }
    const button = new Element("button");
    button.setAttribute(add ? "data-addvisual" : "data-vmore", id);
    button.setAttribute(marker, "");
    button.setAttribute("aria-haspopup", "menu");
    if (footage) {
      const card = new Element("card");
      for (const [key, value] of Object.entries(footage)) card.setAttribute(key, value);
      rowNode.append(card);
      card.append(button);
    } else rowNode.append(button);
    return button;
  });
  const edits = { writable: true, savedDocument, save: "saved",
    state: () => ({ document: edits.savedDocument, writable: edits.writable, save: edits.save, revision: edits.revision, digest: edits.digest }),
    leave() {}, settled: async () => {}, holdBlurRefresh: () => {
      holds++;
      holdEvents.push("hold");
      let released = false;
      return () => {
        assert.equal(released, false, "each hold released once");
        released = true;
        holds--;
        holdEvents.push("release");
      };
    }, visual: (...args) => { holdEvents.push("visual:" + holds); calls.push(args); } };
  if (withFootage) edits.openFootage = (...args) => footageCalls.push(args);
  const owner = mountVisualMenus({ root, frame, edits, savedDocument, viewport: () => viewport, onReselect, commentable });
  return { owner, frame, scroller, edits, buttons, listeners, calls, footageCalls,
    get active() { return focusState.active; }, get holds() { return holds; }, holdEvents, Element };
}

test("a saved placed Graphic and exact overlay each name their applicable menu", () => {
  const payload = { kind: "visual", pictureKind: "graphic", payloadId: "placed-payload" };
  const saved = { activeDraft: { blocks: [{
    ...row, version: 1, primaryVisualSequence: { ...row.primaryVisualSequence, slots: [
      { id: "placed", version: 1, kind: "content", payload, boundaryBefore: { kind: "row_start" } },
    ] },
    overlayEvents: [{ id: "overlay", version: 1, payload: { ...payload, payloadId: "overlay-payload" } }],
  }] }, id: "doc", projectId: "project" };
  const f = mountMenuFixture(saved, savedGraphics(saved).map(graphic => ({ rowId: row.id, graphic })), { commentable: () => true });
  try {
    assert.equal(f.buttons.length, 2);
    const [placed, overlay] = f.buttons;
    const click = target => f.listeners.get("click")({ target, detail: 1 });
    click(overlay);
    const overlayMenu = f.frame.querySelector("[data-menu-pop]");
    assert.ok(overlayMenu, "the exact saved overlay opens its own menu");
    assert.deepEqual(overlayMenu.querySelectorAll("[role=menuitem]").map(item => item.textContent), ["Comment", "Delete"]);
    assert.equal(overlay.getAttribute("aria-label"), "Visual actions: Comment, Delete");
    assert.equal(overlay.hasAttribute("data-z33-unwired"), false);
    assert.equal(overlay.closest("[data-z33-card]").getAttribute("data-z33-note"), "This graphic has no fields to edit.");
    click(overlay);
    click(placed);
    const menu = f.frame.querySelector("[data-menu-pop]");
    assert.ok(menu, "the saved placed Graphic opens its menu");
    const labels = menu.querySelectorAll("[role=menuitem]").map(item => item.textContent.replace(/…$/u, ""));
    assert.deepEqual(labels, ["Change type", "Stash", "Comment", "Delete"]);
    assert.equal(placed.getAttribute("aria-label"), "Visual actions: " + labels.join(", "));
  } finally { f.owner(); }
});

test("graphic overlay picks retain the event snapshot captured when opening the menu", async () => {
  globalThis.CSS ??= { escape: String };
  const payload = { kind: "visual", pictureKind: "graphic", payloadId: "overlay-payload" };
  const saved = { id: "doc", projectId: "project", activeDraft: { blocks: [{ ...row,
    version: 1, overlayEvents: [{ id: "overlay", version: 1, payload }],
  }] } };
  const f = mountMenuFixture(saved, savedGraphics(saved).map(graphic => ({ rowId: row.id, graphic })));
  try {
    const [button] = f.buttons;
    const click = target => f.listeners.get("click")({ target, detail: 1 });
    click(button);
    const pick = () => f.frame.querySelector("[data-z51-action=delete]");
    assert.ok(pick());
    const changed = structuredClone(saved);
    changed.activeDraft.blocks[0].overlayEvents[0].payload.displayName = "Collaborator changed the title";
    f.edits.savedDocument = changed;
    click(pick());
    await Promise.resolve();
    assert.deepEqual(f.calls, [], "a previously opened menu cannot edit a changed event");
    assert.equal(f.frame.children.length, 0);
    click(button);
    click(pick());
    await Promise.resolve();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0][1].kind, "graphic_delete_intent");
    assert.equal(JSON.parse(f.calls[0][1].basis.eventSnapshot).payload.displayName, "Collaborator changed the title");
  } finally { f.owner(); }
});

test("Web Capture, Onscreen Placeholder, Need to Find and Visual Undefined name their mounted menu actions", () => {
  const cases = [
    ["Web Capture", { kind: "visual", pictureKind: "capture" }],
    ["Web Capture", { kind: "visual", pictureKind: "unresolved_visual", source: { kind: "unresolved_visual", wantedPictureKind: "capture" } }],
    ["Onscreen Placeholder", { kind: "visual", pictureKind: "intentional_placeholder" }],
    ["Need to Find", { kind: "visual", pictureKind: "unresolved_visual" }],
    ["Visual Undefined", { kind: "undefined" }],
  ];
  for (const [name, payload] of cases) {
    const slot = { ...row.primaryVisualSequence.slots[0], version: 1, payload: { ...payload, payloadId: "payload" } };
    const saved = { id: "doc", projectId: "project", activeDraft: { blocks: [{ ...row, version: 1,
      primaryVisualSequence: { ...row.primaryVisualSequence, slots: [slot] },
    }] } };
    const expected = payload.kind === "undefined" ? ["Change type", "Comment", "Delete"] : ["Change type", "Stash", "Comment", "Delete"];
    for (const viewport of ["1280x800", "1024x768"]) {
      const f = mountMenuFixture(saved, [{ rowId: row.id, id: slot.id }], { viewport, commentable: () => true });
      try {
        const [button] = f.buttons;
        f.listeners.get("click")({ target: button, detail: 1 });
        const menu = f.frame.querySelector("[data-menu-pop]");
        assert.equal(menu?.getAttribute("aria-label"), name + " actions");
        const labels = menu.querySelectorAll("[role=menuitem]").map(item => item.textContent.replace(/…$/u, ""));
        assert.deepEqual(labels, expected);
        assert.equal(button.getAttribute("aria-label"), "Visual actions: " + labels.join(", "));
      } finally { f.owner(); }
    }
  }
});

test("excluded row card and add triggers remain unwired while active cards open", () => {
  const saved = { activeDraft: { blocks: [row, { ...row, id: "excluded", state: "excluded" }] } };
  const { owner, frame, buttons: [excluded, add, active], listeners, calls } = mountMenuFixture(saved, [
    { rowId: "excluded", id: "s1" },
    { rowId: "excluded", id: "excluded", add: true, marker: "data-z35-unwired" },
    { rowId: "r1", id: "s1" },
  ]);
  try {
    assert.ok(excluded.hasAttribute("data-z32-unwired"), "excluded row must retain its unavailable marker");
    assert.equal(excluded.getAttribute("aria-disabled"), "true");
    assert.equal(excluded.getAttribute("aria-haspopup"), null);
    assert.equal(excluded.getAttribute("aria-expanded"), null);
    assert.ok(add.hasAttribute("data-z35-unwired"));
    assert.equal(add.getAttribute("aria-disabled"), "true");
    assert.equal(add.getAttribute("aria-haspopup"), null);
    assert.equal(add.getAttribute("aria-expanded"), null);
    for (const button of [excluded, add]) {
      listeners.get("click")({ target: button, detail: 1 });
      assert.equal(frame.children.length, 0);
    }
    assert.deepEqual(calls, []);
    assert.equal(active.hasAttribute("data-z32-unwired"), false);
    listeners.get("click")({ target: active, detail: 1 });
    assert.equal(active.getAttribute("aria-expanded"), "true");
    assert.equal(frame.children[0].attrs["aria-label"], "Onscreen Placeholder actions");
  } finally { owner(); }
});

test("standalone menus require an actual action; eligible Trim and narrated menus stay wired", async () => {
  const pin = { researchProjectId: "rp", clipId: "c" };
  const clip = { kind: "visual", pictureKind: "clip", payloadId: "clip-payload" };
  const saved = { activeDraft: { blocks: [
    { id: "still", type: "visual_only", state: "active",
      payload: { kind: "visual", pictureKind: "image", payloadId: "still-payload" },
      additionalVisuals: [{ payload: { kind: "visual", pictureKind: "graphic", payloadId: "graphic-payload" } },
        { payload: { ...clip, payloadId: "extra-clip" }, researchClip: pin }] },
    { id: "clip", type: "visual_only", state: "active", payload: clip, researchClip: pin },
    { id: "unbound", type: "visual_only", state: "active", payload: { ...clip, payloadId: "unbound-payload" } },
    { ...row, unattachedVisuals: [{ slotId: "waiting", payload: { kind: "visual", pictureKind: "intentional_placeholder" } }],
      // On Camera after the visual, not in the middle of it, has nothing to offer here.
      primaryVisualSequence: { ...row.primaryVisualSequence, slots: row.primaryVisualSequence.slots.map(slot =>
        slot.id === "s2" ? { ...slot, relation: { kind: "sequential" } } : slot) } },
  ] } };
  const footage = (rowId, id, payloadId) => ({ "data-z31-footage": "card", "data-z31-row": rowId,
    "data-z31-placement": id, "data-z31-payload": payloadId });
  const { owner, frame, buttons, listeners, calls, footageCalls } = mountMenuFixture(saved, [
    { rowId: "still", id: "still-payload" },
    { rowId: "still", id: "graphic-payload", marker: "data-z33-unwired" },
    { rowId: "still", id: "extra-clip", marker: "data-z31-unwired", footage: footage("still", "extra-clip", "extra-clip") },
    { rowId: "unbound", id: "unbound", marker: "data-z31-unwired", footage: footage("unbound", "unbound", "unbound-payload") },
    { rowId: "clip", id: "clip", marker: "data-z31-unwired", footage: footage("clip", "clip", "clip-payload") },
    { rowId: "r1", id: "waiting" },
    { rowId: "r1", id: "s2", marker: "data-z30-unwired" },
  ], { withFootage: true });
  const click = target => listeners.get("click")({ target, detail: 1 });
  try {
    for (const button of buttons.slice(0, 4)) {
      assert.ok(button.hasAttribute("hidden"));
      assert.ok(!button.attributes.some(({ name }) => /unwired/u.test(name)));
      assert.equal(button.getAttribute("aria-disabled"), "true");
      assert.equal(button.getAttribute("aria-haspopup"), null);
      assert.equal(button.getAttribute("aria-expanded"), null);
      click(button);
      assert.equal(frame.children.length, 0);
    }
    const [trim, waiting, oc] = buttons.slice(4);
    for (const button of [trim, waiting]) {
      assert.ok(!button.attributes.some(({ name }) => /unwired/u.test(name)));
      assert.equal(button.getAttribute("aria-expanded"), "false");
    }
    click(trim);
    const trimItems = frame.children[0].querySelectorAll("[role=menuitem]");
    assert.deepEqual(trimItems.map(n => n.getAttribute("data-z51-action")).filter(Boolean), ["trim"]);
    click(trimItems.find(n => n.getAttribute("data-z51-action") === "trim"));
    await Promise.resolve();
    assert.equal(footageCalls.length, 1);
    assert.equal(footageCalls[0][0].rowId, "clip");
    assert.equal(footageCalls[0][1], true);
    assert.equal(frame.children.length, 0);
    assert.equal(waiting.getAttribute("aria-label"), "Visual actions: Change type, Delete");
    click(waiting);
    assert.ok(frame.children[0].querySelectorAll("[role=menuitem]").some(n => n.getAttribute("data-z51-action") === "delete"));
    owner.close();
    assert.equal(oc.getAttribute("aria-disabled"), "true");
    assert.equal(oc.getAttribute("aria-haspopup"), null);
    click(oc);
    assert.equal(frame.children.length, 0);
    assert.deepEqual(calls, []);
  } finally { owner(); }
});

// A real mounted pick waits for an independently controlled prior save.
function pendingMenu(t, action = "delete") {
  const prior = globalThis.CSS;
  globalThis.CSS = { escape: value => value };
  const fixture = mountMenuFixture(document, [{ rowId: "r1", id: "s1" }]);
  const { owner, frame, buttons: [button], listeners, edits, Element } = fixture;
  let settle;
  const gate = new Promise(resolve => { settle = resolve; });
  edits.save = "saving";
  edits.settled = () => gate;
  const click = target => listeners.get("click")({ target, detail: 1 });
  click(button);
  const item = frame.children[0].querySelector("[data-z51-action=" + action + "]");
  assert.ok(item);
  click(item);
  t.after(() => { owner(); if (prior === undefined) delete globalThis.CSS; else globalThis.CSS = prior; });
  return Object.assign(fixture, {
    button, item, click,
    outside() {
      const target = new Element("outside");
      listeners.get("pointerdown")({ target, isPrimary: true, button: 0, pointerId: 1, preventDefault() {} });
      click(target);
    },
    scroll() {
      button.getBoundingClientRect = () => ({ left: 700, right: 730, top: 160, bottom: 184 });
      listeners.get("scroll")({ target: fixture.scroller });
    },
    async finish(save = "saved") {
      edits.save = save;
      settle();
      await gate;
      await Promise.resolve();
    },
  });
}

const deleteCall = ["r1", { kind: "delete_visual", blockId: "r1", slotId: "s1" }, "Delete Placeholder"];

for (const dismiss of ["outside", "scroll"]) test("committed Delete survives " + dismiss + " while a save settles", async t => {
  const f = pendingMenu(t);
  f.click(f.item); // a second click on the same pick cannot queue a duplicate
  assert.deepEqual(f.calls, []);
  f[dismiss]();
  assert.equal(f.frame.children.length, 0);
  const heldWhileDismissed = f.holds;
  f.click(f.button); // a second menu cannot queue another pick during settlement
  assert.equal(f.frame.children.length, 0);
  await f.finish();
  assert.deepEqual(f.calls, [[...deleteCall, undefined]]);
  assert.ok(heldWhileDismissed > 0, "dismissal must not release the committed pick hold");
  assert.ok(f.holdEvents.some(e => /^visual:[1-9]/u.test(e)), "queue before releasing the final hold");
  assert.equal(f.holds, 0);
  assert.equal(f.frame.children.length, 0);
});

test("normal slow Delete dispatches once with its original focus target", async t => {
  const f = pendingMenu(t);
  f.click(f.item);
  await f.finish();
  assert.deepEqual(f.calls, [[...deleteCall, { selector: '#z20-script [data-rowid="r1"] [data-addvisual="r1"]' }]]);
  assert.equal(f.holds, 0);
  assert.equal(f.frame.children.length, 0);
});

for (const save of ["failed", "conflict"]) test("prior " + save + " save does not dispatch or retry Delete", async t => {
  const f = pendingMenu(t);
  // Failed remains writable in the real writer; conflict does not.
  f.edits.writable = save !== "conflict";
  await f.finish(save);
  assert.deepEqual(f.calls, []);
  assert.equal(f.edits.save, save);
  assert.equal(f.holds, 0);
  assert.equal(f.frame.children.length, 0);
});

for (const [name, change] of [
  ["different document", f => { f.edits.savedDocument = { ...document, id: "other" }; }],
  ["different project", f => { f.edits.savedDocument = { ...document, projectId: "other" }; }],
  ["missing occurrence", f => { f.edits.savedDocument = withRow({ ...row, primaryVisualSequence: { slots: [] } }, document); }],
  ["changed kind", f => { f.edits.savedDocument = withRow({ ...row, primaryVisualSequence: { slots: [
    { ...row.primaryVisualSequence.slots[0], payload: { kind: "on_camera" } },
  ] } }, document); }],
  ["excluded row", f => { f.edits.savedDocument = withRow({ ...row, state: "excluded" }, document); }],
  ["read-only", f => { f.edits.writable = false; }],
]) test("dismissed Delete refuses " + name + " at settlement", async t => {
  const f = pendingMenu(t);
  f.outside();
  change(f);
  await f.finish();
  assert.deepEqual(f.calls, []);
  assert.equal(f.holds, 0);
});

test("disposing a pending committed pick releases every hold and prevents dispatch", async t => {
  const f = pendingMenu(t);
  f.outside();
  const held = f.holds;
  f.owner();
  assert.equal(f.holds, 0);
  await f.finish();
  assert.ok(held > 0);
  assert.deepEqual(f.calls, []);
  assert.equal(f.frame.children.length, 0);
  assert.equal(f.holds, 0);
});

test("dismissed Change type navigation never reopens a submenu", async t => {
  const f = pendingMenu(t, "type");
  f.outside();
  assert.equal(f.holds, 0, "navigation is cancelable immediately");
  await f.finish();
  assert.equal(f.frame.children.length, 0);
  assert.deepEqual(f.calls, []);
});

test("canceling slow navigation permits a fresh committed pick", async t => {
  const f = pendingMenu(t, "type");
  f.outside();
  f.click(f.button);
  f.click(f.frame.children[0].querySelector("[data-z51-action=delete]"));
  await f.finish();
  assert.deepEqual(f.calls, [[...deleteCall, { selector: '#z20-script [data-rowid="r1"] [data-addvisual="r1"]' }]]);
  assert.equal(f.holds, 0);
  assert.equal(f.frame.children.length, 0);
});

test("one menu owner keeps the detached selection rect and dispatches only guarded picks", () => {
  const fixture = mountMenuFixture(selectionDoc);
  const { listeners, calls, frame, scroller, edits, owner, Element } = fixture;
  const snapshot = captureSelection(selectionDoc, selected);
  const prose = new Element("prose");
  const trigger = { snapshot, rect: { left: 150, right: 220, top: 100, bottom: 130 }, prose, keyboard: true };
  assert.equal(owner.openSelection({ ...trigger, snapshot: { ...snapshot, rowVersion: 999 } }), false);
  assert.equal(frame.children.length, 0);
  const originalAppend = frame.append.bind(frame);
  frame.append = (...nodes) => {
    for (const node of nodes) assert.ok(node.hasAttribute("data-z51-selection-menu"),
      "selection menu is marked before insertion and its first layout measurement");
    originalAppend(...nodes);
  };
  assert.equal(owner.openSelection(trigger), true);
  assert.equal(frame.children.length, 1);
  assert.equal(frame.children[0].style.left, "150px");
  assert.equal(frame.children[0].style.top, "136px");
  assert.equal(frame.children[0].attrs["aria-label"], "Add a visual on “fog” … “rolls”");
  const items = frame.children[0].querySelectorAll("[role=menuitem]");
  assert.equal(items.length, 5);
  assert.ok(items.every(item => item.hasAttribute("data-z51-action")));
  owner.openSelection(trigger);
  assert.equal(frame.children.length, 1);
  const current = frame.children[0].querySelectorAll("[role=menuitem]");
  edits.writable = false;
  listeners.get("click")({ target: current[3], detail: 1 });
  assert.deepEqual(calls, []);
  edits.writable = true;
  listeners.get("click")({ target: current[3], detail: 1 });
  assert.deepEqual(calls, [["r1", selectionIntent(snapshot), "Add Need to Find on selected words", { rowId: "r1", offset: 24 }]]);
  assert.equal(frame.children.length, 0);
  owner.openSelection(trigger);
  listeners.get("keydown")({ key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(fixture.active, prose);
  assert.equal(frame.children.length, 0);
  owner.openSelection(trigger);
  listeners.get("scroll")({ target: frame.children[0] });
  assert.equal(frame.children.length, 1);
  listeners.get("scroll")({ target: scroller });
  assert.equal(frame.children.length, 0);
  owner();
  assert.equal(listeners.size, 0);
});

test("typing redraw is deferred only while focus owns the selected words UI", async () => {
  const prior = globalThis.CSS;
  globalThis.CSS = { escape: x => x };
  try {
    let redraws = 0;
    const document = { activeElement: null, querySelector: () => null };
    const writer = { read: () => ({ document: selectionDoc, writable: true, message: "" }),
      edit: async () => ({ ok: true }), settled: async () => {},
      captureSelection: async target => captureSelection(selectionDoc, target) };
    const edits = createEdits({ document, status: {}, remount: async () => { redraws++; } });
    edits.attach(writer);
    assert.deepEqual(await edits.captureSelection(selected), captureSelection(selectionDoc, selected));
    await edits.type("r1", "before", "after");
    document.activeElement = { closest: selector => selector.includes("data-cmt-selbar") ? {} : null };
    await edits.leave(null);
    assert.equal(redraws, 0);
    document.activeElement = null;
    await edits.leave(null);
    assert.equal(redraws, 1);
  } finally {
    if (prior === undefined) delete globalThis.CSS;
    else globalThis.CSS = prior;
  }
});

test("quote selection capture waits for the exact queued typing result and copies the live range", async () => {
  const typed = withRow({ ...selectionRow, text: selectionRow.text + " Again", version: 5,
    tokens: [...selectionRow.tokens, { id: "real-new-word", value: "Again", startOffset: 25, endOffset: 30 }],
    primaryVisualSequence: { ...selectionRow.primaryVisualSequence, version: 8 } });
  let release;
  const deferEdit = new Promise(resolve => { release = resolve; });
  const { writer, calls } = selectionWriter({ editResult: typed, deferEdit });
  const target = { ...selected, text: typed.activeDraft.blocks[0].text, selection: { start: 26, end: 29 } };
  assert.equal(await writer.captureQuoteTarget(target), null);
  const edit = writer.edit("r1", selectionRow.text, target.text, { typing: true });
  const pending = writer.captureQuoteTarget(target);
  target.selection.start = 0;
  release();
  assert.equal((await edit).ok, true);
  const snapshot = await pending;
  assert.equal(snapshot.kind, "selected_words");
  assert.equal(snapshot.startTokenId, "real-new-word");
  assert.equal(snapshot.endTokenId, "real-new-word");
  assert.equal(snapshot.sequenceVersion, 8);
  assert.equal(snapshot.selection.start, 26);
  await writer.settled();
  assert.equal(calls.length, 2);
});

test("quote selection capture refuses an intervening non-typing action", async () => {
  const typed = withRow({ ...selectionRow, text: selectionRow.text + " Again", version: 5,
    tokens: [...selectionRow.tokens, { id: "real-new-word", value: "Again", startOffset: 25, endOffset: 30 }],
    primaryVisualSequence: { ...selectionRow.primaryVisualSequence, version: 8 } });
  let release;
  const deferEdit = new Promise(resolve => { release = resolve; });
  const { writer } = selectionWriter({ editResult: typed, deferEdit });
  const edit = writer.edit("r1", selectionRow.text, typed.activeDraft.blocks[0].text, { typing: true });
  const capture = writer.captureQuoteTarget({ ...selected, text: typed.activeDraft.blocks[0].text });
  const visual = writer.visual("r1", { kind: "delete_visual", blockId: "r1", slotId: "s1" }, "Delete");
  release();
  assert.equal((await edit).ok, true);
  assert.equal(await capture, null);
  await visual;
  await writer.settled();
});

test("eligible Still and Footage menu navigation hands off once without committing a visual action", async t => {
  const prior = globalThis.CSS; globalThis.CSS = { escape: value => value };
  t.after(() => { if (prior === undefined) delete globalThis.CSS; else globalThis.CSS = prior; });
  for (const still of [false, true]) {
    const saved = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")).document;
    const row = saved.activeDraft.blocks[0], slot = row.primaryVisualSequence.slots[0];
    if (still) slot.payload.pictureKind = "image";
    const navigations = [];
    const f = mountMenuFixture(saved, [{ rowId: row.id, id: slot.id }], {
      onReselect: (...args) => { assert.ok(f.holds > 0); navigations.push(args); },
    });
    try {
      const button = f.buttons[0];
      const click = target => f.listeners.get("click")({ target, detail: 1 });
      click(button);
      const item = f.frame.children[0].querySelector("[data-z51-action=reselect]");
      assert.ok(item);
      click(item); click(item);
      for (let i = 0; i < 8; i++) await Promise.resolve();
      assert.deepEqual(navigations, [[row.id, slot.id, button]]);
      assert.deepEqual(f.calls, []);
      assert.equal(f.frame.children.length, 0);
      assert.equal(f.holds, 0);
    } finally { f.owner(); }
  }
});

test("placement Rename opens the r36 dialog; Escape, Cancel and unchanged Save do not queue an edit", async t => {
  const prior = globalThis.CSS;
  globalThis.CSS = { escape: value => value };
  t.after(() => { globalThis.CSS = prior; });
  const saved = { id: "doc", projectId: "p", activeDraft: { id: "draft", blocks: [
    { id: "row", type: "visual_only", version: 2, payload: { kind: "visual", pictureKind: "clip",
      payloadId: "primary", displayName: "Old", researchClip: { video: { title: "Source" } } } },
  ] } };
  const f = mountMenuFixture(saved, [{ rowId: "row", id: "row" }]);
  t.after(f.owner);
  const [button] = f.buttons;
  const click = target => f.listeners.get("click")({ target, detail: 1 });
  const open = async () => {
    click(button);
    const choice = f.frame.children[0].querySelector("[data-z51-action=rename]");
    assert.ok(choice);
    click(choice);
    await Promise.resolve();
    const dialog = f.frame.children[0];
    assert.equal(dialog.getAttribute("role"), "dialog");
    assert.equal(dialog.getAttribute("data-r20ren"), "1");
    assert.equal(f.holds, 1);
    const input = dialog.querySelector("[data-r20renin]");
    assert.equal(input.value, "Old");
    assert.equal(f.active, input);
    return { dialog, input };
  };
  const key = (dialog, input, key) => dialog.events.get("keydown")({
    key, target: input, preventDefault() {}, stopPropagation() {},
  });
  let { dialog, input } = await open();
  input.value = "Not saved";
  key(dialog, input, "Escape");
  assert.equal(f.active, button);
  assert.equal(f.holds, 0);
  assert.deepEqual(f.calls, []);
  ({ dialog, input } = await open());
  dialog.querySelector("[data-r20rencancel]").events.get("click")();
  assert.deepEqual(f.calls, []);
  ({ dialog, input } = await open());
  key(dialog, input, "Enter");
  assert.deepEqual(f.calls, []);
  ({ dialog, input } = await open());
  input.value = "New";
  key(dialog, input, "Enter");
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][1].kind, "rename_card_intent");
  assert.equal(f.calls[0][1].basis.payloadId, "primary");
  assert.equal(f.calls[0][1].name, "New");
  assert.equal(f.frame.children.length, 0);
  assert.equal(f.holds, 0);
  assert.ok(f.holdEvents.includes("visual:1"), "queue owns the action before releasing the dialog hold");
});

test("a changed occurrence after opening the menu cannot open Rename", async t => {
  const saved = { id: "doc", projectId: "p", activeDraft: { id: "draft", blocks: [
    { id: "row", type: "visual_only", version: 1, payload: { kind: "visual", pictureKind: "clip", payloadId: "p" } },
  ] } };
  const f = mountMenuFixture(saved, [{ rowId: "row", id: "row" }]);
  t.after(f.owner);
  f.listeners.get("click")({ target: f.buttons[0], detail: 1 });
  const choice = f.frame.children[0].querySelector("[data-z51-action=rename]");
  assert.ok(choice);
  f.edits.savedDocument = structuredClone(saved);
  f.edits.savedDocument.activeDraft.blocks[0].payload.payloadId = "replaced";
  f.listeners.get("click")({ target: choice, detail: 1 });
  await Promise.resolve();
  assert.equal(f.frame.children.length, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.holds, 0);
});

test("typing in the row since it was drawn leaves its card and + Visual working, on the row as it is now", async t => {
  const saved = { id: "doc", projectId: "p", activeDraft: { id: "draft", blocks: [
    { id: "row", type: "visual_only", version: 1, payload: { kind: "visual", pictureKind: "clip", payloadId: "p" } },
  ] } };
  const f = mountMenuFixture(saved, [{ rowId: "row", id: "row" }]);
  t.after(f.owner);
  f.edits.savedDocument = structuredClone(saved);
  f.edits.savedDocument.activeDraft.blocks[0].version = 2;
  f.listeners.get("click")({ target: f.buttons[0], detail: 1 });
  const choice = f.frame.children[0].querySelector("[data-z51-action=rename]");
  assert.ok(choice, "Rename is still offered");
  f.listeners.get("click")({ target: choice, detail: 1 });
  await Promise.resolve();
  assert.equal(f.frame.children.length, 1, "its box opens");
});

const soundPin = { researchProjectId: "rp", clipId: "c", clipVersion: 1 };
const soundRow = (policy = "mute") => ({
  id: "sound-row", version: 4, type: "visual_only", state: "active",
  payload: { kind: "visual", pictureKind: "clip", payloadId: "sound-payload",
    source: { kind: "media_reference", mediaReferenceId: "media" }, audioPolicy: policy },
  researchClip: soundPin,
  frameBinding: { clipId: "c", clipVersion: 1, mediaReferenceId: "media", loggedStartFrame: 0, loggedEndFrame: 20 },
  visualOnlyTiming: { selectedSourceRange: { startFrame: 0, durationFrames: 20 } },
});
const soundDoc = (policy = "mute") => ({ id: "doc", projectId: "project", activeDraft: { id: "draft", blocks: [soundRow(policy)] } });
test("#2570 sound choices reflect saved Full/No/Quiet, preserving disabled reasons and existing actions", () => {
  for (const policy of ["full", "mute", "quiet"]) {
    const visual = visualOf(soundDoc(policy), "sound-row", "sound-row");
    const sound = { ...visual.sound, fullRefusal: null };
    const choices = standaloneSoundItems(sound);
    assert.deepEqual(choices.map(c => [c.label, c.radio, c.checked, c.action]), [
      ["Full sound", true, policy === "full", "sound:full"], ["No sound", true, policy === "mute", "sound:mute"],
    ]);
    assert.deepEqual(cardMenu({ ...visual, sound, trim: true }).items.filter(c => c.radio), choices);
    const grouped = cardMenu({ ...visual, sound, trim: true, stashBasis: {} }).items;
    assert.deepEqual(grouped.filter(c => ["trim", "sound:full", "sound:mute", "stash"].includes(c.action))
      .map(c => [c.action, !!c.separatorBefore]), [["trim", false], ["sound:full", true], ["sound:mute", false], ["stash", true]]);
    for (const refusal of ["This clip has no audio.", "Verified clip audio is unavailable."]) {
      const disabled = { ...sound, fullRefusal: refusal };
      const full = cardMenu({ ...visual, sound: disabled }).items.find(c => c.radio);
      assert.equal(full.action, null);
      assert.equal(full.meta, refusal);
      assert.equal(full.checked, policy === "full");
      assert.equal(menuAction("sound:full", { visual: { ...visual, sound: disabled } }), null);
    }
    for (const desired of ["full", "mute"]) {
      const picked = menuAction("sound:" + desired, { visual: { ...visual, sound } });
      if (desired === policy) assert.equal(picked, null);
      else assert.deepEqual(picked.command, { kind: "set_visual_only_clip_audio_policy", rowId: "sound-row",
        payloadId: "sound-payload", expectedRowVersion: 4, expectedPolicy: policy, policy: desired });
    }
    for (const other of [{ placement: "placed" }, { kind: "still" }]) {
      assert.ok(!cardMenu({ ...visual, sound, ...other }).items.some(c => c.radio));
    }
  }
});

test("#2570 mounted sound radios verify exact saved audio, close no-op and return focus; stale read cannot enable Full", async t => {
  const oldCSS = globalThis.CSS;
  globalThis.CSS = { escape: value => value };
  t.after(() => { globalThis.CSS = oldCSS; });
  const saved = { ...soundDoc(), rowTransitions: [{ id: "transition", toRowId: "sound-row", effect: "Cross Dissolve",
    settings: { alignment: "right", durationFrames: 12 }, state: "active" }] };
  const f = mountMenuFixture(saved, [{ rowId: "sound-row", id: "sound-row", marker: "data-z31-unwired" }]);
  t.after(f.owner);
  f.edits.revision = 3;
  f.edits.digest = "digest";
  let resolve, signal;
  f.edits.standaloneSoundEvidence = (row, abortSignal) => {
    assert.equal(row.payload.payloadId, "sound-payload");
    signal = abortSignal;
    return new Promise(done => { resolve = done; });
  };
  const click = target => f.listeners.get("click")({ target, detail: 0 });
  const radios = () => f.frame.children[0].querySelectorAll("[role=menuitemradio]");
  const tick = () => new Promise(done => setImmediate(done));
  click(f.buttons[0]);
  await tick();
  let [full, mute] = radios();
  assert.equal(full.getAttribute("aria-disabled"), "true");
  assert.match(full.textContent, /Checking clip audio/);
  assert.equal(mute.getAttribute("aria-checked"), "true");
  assert.equal(f.frame.children[0].querySelectorAll("[role=separator]").length, 2);
  mute.focus();
  f.listeners.get("keydown")({ key: "ArrowUp", target: mute, preventDefault() {} });
  assert.equal(f.active, full);
  resolve({ audio: "silent", revision: 3, digest: "digest" });
  await tick();
  [full, mute] = radios();
  assert.equal(f.active, full);
  assert.match(full.textContent, /This clip has no audio\./);
  assert.equal(full.getAttribute("aria-disabled"), "true");
  click(full);
  assert.equal(f.calls.length, 0);
  click(mute);
  await tick();
  assert.equal(f.frame.children.length, 0);
  assert.equal(f.active, f.buttons[0]);
  assert.equal(f.calls.length, 0);
  assert.equal(signal.aborted, true);

  click(f.buttons[0]);
  await tick();
  resolve({ audio: "audible", revision: 3, digest: "digest" });
  await tick();
  [full] = radios();
  assert.equal(full.getAttribute("data-z51-action"), "sound:full");
  assert.equal(full.getAttribute("aria-disabled"), null);
  click(full);
  await tick();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0][1], { kind: "set_visual_only_clip_audio_policy", rowId: "sound-row",
    payloadId: "sound-payload", expectedRowVersion: 4, expectedPolicy: "mute", policy: "full" });
  assert.equal(f.active, f.buttons[0]);
  click(f.buttons[0]);
  await tick();
  f.edits.revision++;
  resolve({ audio: "audible", revision: 3, digest: "digest" });
  await tick();
  assert.equal(radios()[0].getAttribute("aria-disabled"), "true");
  f.listeners.get("keydown")({ key: "Escape", target: radios()[0], preventDefault() {}, stopPropagation() {} });
  assert.equal(f.active, f.buttons[0]);
  assert.equal(f.frame.children.length, 0);
});
