import assert from "node:assert/strict";
import { test } from "node:test";
import { addMenu, cardMenu, menuAction, placeMenu, typeMenu, visualOf } from "../../packages/project-service-host/browser/next/z51-visual-menus.js";
import { createScriptWriter, undoTitle } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

// DF-51 (#1158): the visual menus of S03 r29 as carried in r36 (baseVals menuItems).
const items = menu => menu.items.map(({ label, meta, action }) => [label, meta ?? null, action]);

test("a Footage card's ⋯ lists r36's actions; only Change type… and Delete are wired", () => {
  assert.equal(cardMenu({ kind: "clip", words: true, cutaway: false }).label, "Footage actions");
  assert.deepEqual(items(cardMenu({ kind: "clip", words: true, cutaway: false })), [
    ["Rename…", "this placement only; the source file keeps its name", null],
    ["Reselect range", "select new words; the current range stays until you confirm", null],
    ["Trim", null, null],
    ["Change type…", null, "type"],
    ["Stash", null, null],
    ["Comment", null, null],
    ["Delete", null, "delete"],
  ]);
});

test("On Camera and the other kinds keep r36's conditions for each action", () => {
  // The model refuses to change or delete On Camera (ON_CAMERA_NOT_A_VISUAL): r36's items stay, unwired.
  assert.deepEqual(items(cardMenu({ kind: "oc", words: true, cutaway: false })),
    [["Change type…", null, null], ["Comment", null, null], ["Delete", null, null]]);
  // A plain save cannot change a pinned Research clip in place; deleting it is fine.
  assert.deepEqual(items(cardMenu({ kind: "clip", words: true, pinned: true })).filter(([, , action]) => action),
    [["Delete", null, "delete"]]);
  assert.equal(cardMenu({ kind: "oc", words: true, cutaway: false }).label, "On Camera actions");
  // A Still Image without words has nothing to reselect; it has no media to trim.
  assert.deepEqual(cardMenu({ kind: "still", words: false, cutaway: false }).items.map(item => item.label),
    ["Rename…", "Change type…", "Stash", "Comment", "Delete"]);
  assert.deepEqual(cardMenu({ kind: "undefined", words: true, cutaway: false }).items.map(item => item.label),
    ["Change type…", "Comment", "Delete"]);
  assert.equal(cardMenu({ kind: "undefined", words: true, cutaway: false }).label, "Visual Undefined actions");
  assert.deepEqual(cardMenu({ kind: "placeholder", words: true, cutaway: false }).items.map(item => item.label),
    ["Change type…", "Stash", "Comment", "Delete"]);
});

test("Change type lists every other type; the ones the app can save are wired", () => {
  const menu = typeMenu({ kind: "clip", cutaway: false });
  assert.equal(menu.label, "Change type");
  assert.deepEqual(items(menu), [
    ["On Camera", null, null],
    ["Still Image", null, "change:still"],
    ["Web Capture", null, null],
    ["Graphic", null, null],
    ["Onscreen Placeholder", null, "change:placeholder"],
    ["Need to Find", null, "change:needfind"],
    ["Visual Undefined", null, "change:undefined"],
  ]);
  // A cutaway cannot become On Camera (r36 vtype).
  assert.ok(!typeMenu({ kind: "still", cutaway: true }).items.some(item => item.label === "On Camera"));
  assert.ok(typeMenu({ kind: "oc", cutaway: false }).items.every(item => item.label !== "On Camera"));
});

test("+ Visual lists the eight types, Footage first; a wordless row can add the source-free ones", () => {
  const narrated = addMenu({ wordless: false });
  assert.equal(narrated.label, "Add a visual");
  assert.deepEqual(items(narrated), [
    ["Footage", "choose from clips logged in VERA Research", null],
    ["On Camera", null, null], ["Still Image", null, null], ["Web Capture", null, null], ["Graphic", null, null],
    ["Onscreen Placeholder", null, null], ["Need to Find", null, null],
    ["Visual Undefined", "choose the type later", null],
  ]);
  assert.deepEqual(addMenu({ wordless: true }).items.filter(item => item.action).map(item => item.action),
    ["add:placeholder", "add:needfind"]);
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
  assert.deepEqual(result, { ok: true, focus });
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

test("waiting cards use the waiting slot ID, never payload ID or narrated words", () => {
  const payload = { kind: "visual", payloadId: "wp", pictureKind: "intentional_placeholder" };
  const d = { activeDraft: { blocks: [{ ...row, unattachedVisuals: [
    { slotId: "w1", version: 1, payload },
    { slotId: "w2", version: 1, payload: { kind: "visual", pictureKind: "unresolved_visual", researchClip: { researchProjectId: "rp", clipId: "c" } } },
    { slotId: "w3", version: 1, payload: { kind: "on_camera" } },
    { slotId: "w4", version: 1, payload: { kind: "visual", pictureKind: "unknown" } },
  ] }] } };
  const v = visualOf(d, "r1", "w1");
  assert.deepEqual(v, { rowId: "r1", slotId: "w1", kind: "placeholder", words: false, cutaway: false, pinned: false, placement: "waiting" });
  for (const id of ["wp", "w3", "w4", "", undefined]) assert.equal(visualOf(d, "r1", id), null);
  assert.equal(visualOf(d, "other", "w1"), null);
  assert.equal(cardMenu(v).label, "Onscreen Placeholder actions");
  assert.equal(typeMenu(v).items.find(i => i.label === "Visual Undefined").action, null);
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
  assert.deepEqual(v, { rowId: "v", slotId: "p1", kind: "still", words: false, cutaway: false, pinned: false, placement: "standalone" });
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
  assert.equal(menuAction("delete", { visual: oc }, () => "unused"), null);
  assert.equal(menuAction("change:still", { visual: oc }, () => "unused"), null);
  assert.equal(menuAction("delete", {}, () => "unused"), null);
  assert.equal(menuAction("change:still", {}, () => "unused"), null);
});
