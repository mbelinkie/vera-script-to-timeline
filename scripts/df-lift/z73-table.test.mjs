import { test } from "node:test";
import assert from "node:assert/strict";
import { blankTable, pasteTable, tableGroups, tableAction, tableBasis, tableCardOpenBasis, rangeTokens } from "../../packages/project-service-host/browser/next/z73-table-model.js";
import { setTableCardOpen, tableCardOpenTarget } from "../../packages/project-service-host/browser/next/z73-table-card.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
import { renderTablePreview } from "../../packages/project-service-host/browser/next/z73-table-preview.js";
import { captureSelection } from "../../packages/project-service-host/browser/next/z51-selection-model.js";
const schema = { revision: "pinned", defaults: { layout: "auto", highlightRows: [], tableTextSize: 60, shrinkToFit: false },
  limits: { single: { maxColumns: 6, maxRows: 13 }, twoGroups: { minColumns: 2, maxColumns: 3, maxRows: 26 } } };
const document = () => ({ id: "doc", projectId: "project", activeDraft: { id: "draft", blocks: [{
  type: "narration", state: "active", id: "r", version: 1, text: "one two", tokens: [
    { id: "a", value: "one", startOffset: 0, endOffset: 3 }, { id: "b", value: "two", startOffset: 4, endOffset: 7 }],
  primaryVisualSequence: { version: 1 }, overlayEvents: [{ id: "unrelated" }],
}] } });
const data = () => pasteTable("A\tB\nx\ty", blankTable(schema), schema).values;

test("a new Table carries the background effect it was placed with, and nothing when none was given", () => {
  const doc = document(), row = doc.activeDraft.blocks[0], backgroundEffect = { enabled: true, blur: .025, darken: .6 };
  const snapshot = captureSelection(doc, { rowId: row.id, text: row.text, selection: { start: 0, end: 7 } });
  const place = extra => tableAction(doc, { type: "place", draftId: "draft", snapshot, values: data(), ...extra }, schema, () => "new").command.row.overlayEvents.at(-1);
  assert.deepEqual(place({ backgroundEffect }).backgroundEffect, backgroundEffect);
  assert.equal(Object.hasOwn(place({}), "backgroundEffect"), false);
});

test("opening a Table resolves the live row, event, payload and pinned template together", () => {
  const doc = document(), row = doc.activeDraft.blocks[0];
  const snapshot = captureSelection(doc, { rowId: row.id, text: row.text, selection: { start: 0, end: 7 } });
  let next = 0;
  const placed = tableAction(doc, { type: "place", draftId: "draft", snapshot, values: data() }, schema, () => String(++next));
  doc.activeDraft.blocks[0] = placed.command.row;
  const event = placed.command.row.overlayEvents.at(-1);
  const target = { rowId: row.id, overlayId: event.id, payloadId: event.payload.payloadId };
  assert.deepEqual(tableCardOpenBasis(doc, target, schema), tableBasis(doc, row.id, event.id));
  for (const change of [{ rowId: "other" }, { overlayId: "unrelated" }, { payloadId: "replacement" }])
    assert.equal(tableCardOpenBasis(doc, { ...target, ...change }, schema), null);
  assert.equal(tableCardOpenBasis(doc, target, null), null);
  assert.equal(tableCardOpenBasis(doc, target, { ...schema, revision: "other" }), null);
  event.payload.payloadId = "replacement";
  assert.equal(tableCardOpenBasis(doc, target, schema), null);
});

test("only a connected Table root and its own enabled Edit button activate, not menu or comment controls", () => {
  // Small DOM double supporting the selectors used by the delegated handler.
  class Element {
    constructor(tag, attributes = {}, parent = null) {
      this.tag = tag; this.attributes = attributes; this.parent = parent; this.children = [];
      parent?.children.push(this);
    }
    setAttribute(key, value) { this.attributes[key] = value; }
    removeAttribute(key) { delete this.attributes[key]; }
    hasAttribute(key) { return Object.hasOwn(this.attributes, key); }
    getAttribute(key) { return this.attributes[key] ?? null; }
    matches(selector) {
      return selector.split(", ").some(part => part.startsWith("[")
        ? [...part.matchAll(/\[([^=\]]+)(?:=([^\]]+))?\]/gu)].every(([, key, value]) =>
          value === undefined ? this.hasAttribute(key) : this.getAttribute(key) === value)
        : part.startsWith(".") ? this.getAttribute("class") === part.slice(1) : this.tag === part);
    }
    closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
    querySelector(selector) {
      for (const child of this.children) {
        const found = child.matches(selector) ? child : child.querySelector(selector);
        if (found) return found;
      }
      return null;
    }
    contains(node) { return node === this || !!node.parent && this.contains(node.parent); }
  }
  const root = new Element("div"), row = new Element("div", { "data-rowid": "r" }, root);
  const card = new Element("div", { "data-z73-row": "r", "data-z33-card": "event", "data-z33-payload": "payload" }, row);
  const summary = new Element("span", { class: "z73-card-summary" }, card); summary.textContent = "Table title";
  const edit = new Element("button", { "data-z73-edit": "event" }, card);
  const menu = new Element("button", { "data-vmore": "event" }, card);
  const comment = new Element("button", { "data-cmt-marker": "comment" }, card);
  const nested = new Element("span", {}, comment);
  const click = target => tableCardOpenTarget({ type: "click", target }, root);
  const key = (target, key) => tableCardOpenTarget({ type: "keydown", target, key }, root);
  const expected = { rowId: "r", overlayId: "event", payloadId: "payload", fromCard: true };
  assert.equal(click(summary), null);
  setTableCardOpen(card, true);
  assert.equal(card.getAttribute("role"), "button");
  assert.equal(card.getAttribute("tabindex"), "0");
  assert.equal(card.getAttribute("aria-label"), "Edit table · Table title");
  assert.deepEqual(click(summary), expected);
  assert.deepEqual(click(card), expected);
  assert.deepEqual(click(edit), { ...expected, fromCard: false });
  assert.deepEqual(key(card, "Enter"), expected);
  assert.deepEqual(key(card, " "), expected);
  for (const target of [menu, comment, nested]) assert.equal(click(target), null);
  assert.equal(key(edit, "Enter"), null);
  assert.equal(key(card, "Escape"), null);
  assert.equal(tableCardOpenTarget({ type: "click", target: summary, defaultPrevented: true }, root), null);
  assert.equal(tableCardOpenTarget({ type: "click", target: summary }, new Element("div")), null);
  row.setAttribute("data-rowid", "other");
  assert.equal(click(summary), null);
  row.setAttribute("data-rowid", "r");
  edit.setAttribute("data-z73-edit", "other");
  assert.equal(click(summary), null);
  edit.setAttribute("data-z73-edit", "event");
  edit.disabled = true;
  setTableCardOpen(card, true);
  assert.equal(click(summary), null);
  assert.equal(card.hasAttribute("data-z73-open"), false);
  edit.disabled = false;
  setTableCardOpen(card, true);
  setTableCardOpen(card, false);
  assert.equal(click(summary), null);
  assert.equal(card.hasAttribute("tabindex"), false);
  const reader = new Element("div", { "data-z73-row": "r" }, row);
  setTableCardOpen(reader, true);
  assert.equal(reader.hasAttribute("data-z73-open"), false);
});
test("paste refuses bad or header-only rectangles without changing values", () => {
  const original = data(), before = structuredClone(original);
  for (const text of ["A\tB", "A\tB\nx", '"unclosed', ""]) assert.equal(pasteTable(text, original, schema).ok, false);
  assert.deepEqual(original, before);
  assert.deepEqual(pasteTable('A\tB\n"x\ty"\t', original, schema).values.tableData, [["A","B"],["x\ty",""]]);
});
test("grouped preview repeats the header and preserves one-based row identity", () => {
  const values = { ...data(), tableData: [["A","B"], ...Array.from({length: 15}, (_,i) => [String(i), ""])] };
  const groups = tableGroups(values, "two_groups");
  assert.deepEqual(groups.map(group => group.body.length), [8,7]);
  assert.deepEqual(groups.map(group => group.body[0].index), [1,9]);
  assert.deepEqual(groups[0].header, groups[1].header);
});
test("placement is an anchored overlay; stale selection refuses before allocating IDs", () => {
  const doc = document();
  const snapshot = captureSelection(doc, { rowId: "r", text: "one two", selection: { start: 0, end: 7 } });
  let next = 0;
  const place = () => tableAction(doc, { type: "place", draftId: "draft", snapshot, values: data() }, schema, () => String(++next));
  const result = place();
  assert.equal(result.ok, true);
  const row = result.command.row, event = row.overlayEvents[1];
  assert.deepEqual(row.overlayEvents[0], { id: "unrelated" });
  assert.deepEqual(rangeTokens(row, event.timing).map(t => t.id), ["a","b"]);
  assert.equal(event.table.templateRevision, schema.revision);
  assert.equal(event.timing.end.anchor.affinity, "after");
  assert.equal(doc.activeDraft.blocks[0].overlayEvents.length, 1);
  doc.activeDraft.blocks[0].version++;
  assert.equal(place().ok, false);
  assert.equal(next, 4);
});
test("field writes preserve siblings and highlight changes use the exact guarded command", () => {
  const doc = document(), row = doc.activeDraft.blocks[0];
  const snapshot = captureSelection(doc, { rowId: "r", text: row.text, selection: { start: 0, end: 7 } });
  let next = 0;
  const placed = tableAction(doc, { type: "place", draftId: "draft", snapshot, values: data() }, schema, () => String(++next));
  doc.activeDraft.blocks[0] = placed.command.row;
  const basis = tableBasis(doc, "r", placed.overlayId);
  const fields = tableAction(doc, { type: "fields", basis, values: { ...data(), title: "New title" } }, schema);
  assert.equal(fields.command.row.overlayEvents[1].version, 2);
  assert.deepEqual(fields.command.row.overlayEvents[0], { id: "unrelated" });
  const highlight = tableAction(doc, { type: "highlight", basis, edit: { kind: "set_rows", rows: [1] } }, schema);
  assert.deepEqual(highlight.command, {kind: "edit_table_highlights", rowId: "r", overlayId: placed.overlayId, expectedRowVersion: 1, expectedOverlayVersion: 1, edit: {kind:"set_rows", rows:[1]}});
  doc.activeDraft.blocks[0] = fields.command.row;
  assert.equal(tableAction(doc, { type: "highlight", basis, edit: { kind:"clear_word" } }, schema).ok, false);
});

test("Table intents refuse a reused row identity across drafts, projects or row revisions", () => {
  const doc = document(), row = doc.activeDraft.blocks[0];
  const snapshot = captureSelection(doc, { rowId: row.id, text: row.text, selection: { start: 0, end: 7 } });
  let allocated = 0;
  const place = { type: "place", draftId: doc.activeDraft.id, snapshot, values: data() };
  const newId = () => String(++allocated);
  const otherDraft = structuredClone(doc);
  otherDraft.activeDraft.id = "other-draft";
  assert.equal(tableAction(otherDraft, place, schema, newId).ok, false);
  assert.equal(allocated, 0);
  const placed = tableAction(doc, place, schema, newId);
  assert.equal(placed.ok, true);
  doc.activeDraft.blocks[0] = placed.command.row;
  const basis = tableBasis(doc, row.id, placed.overlayId);
  const edit = { type: "delete", basis };
  assert.equal(tableAction(doc, edit, schema).ok, true);
  for (const change of [
    d => { d.projectId = "other-project"; },
    d => { d.id = "other-document"; },
    d => { d.activeDraft.id = "other-draft"; },
    d => { d.activeDraft.blocks[0].overlayEvents.at(-1).version++; },
  ]) {
    const changed = structuredClone(doc);
    change(changed);
    assert.equal(tableAction(changed, edit, schema).ok, false);
  }
});

test("queued writer saves an exact Table once and refuses stale placement without dispatch", async () => {
  const doc = document(), calls = [];
  const snapshot = captureSelection(doc, { rowId: "r", text: "one two", selection: { start: 0, end: 7 } });
  let next = 0;
  const w = createScriptWriter({ projectId: doc.projectId, head: { document: doc, revision: 4, digest: "sha256:" + "0".repeat(64) },
    headers: {}, newId: () => "new-" + ++next,
    request: async (path, init) => {
      const body = JSON.parse(init.body); calls.push({ path, body });
      if (path === "/authoring/command") {
        const row = { ...body.command.row, version: 2 };
        return { ok: true, json: async () => ({ ok: true, document: { ...body.document, rowEditRevision: 1, activeDraft: { ...body.document.activeDraft, blocks: [row] } } }) };
      }
      return { ok: true, json: async () => ({ revision: 5, digest: "sha256:" + "1".repeat(64) }) };
    } });
  const intent = { kind: "table_intent", schema, intent: { type: "place", draftId: "draft", snapshot, values: data() } };
  const result = await w.visual("r", intent, "Place Table");
  assert.equal(result.ok, true);
  assert.equal(w.read().revision, 5);
  assert.equal(calls.length, 2);
  // The host refuses edit_row with a revision (invalid_command).
  assert.equal(Object.hasOwn(calls[0].body, "expectedRowEditRevision"), false);
  assert.equal(calls[1].body.document.activeDraft.blocks[0].overlayEvents[1].table.templateRevision, schema.revision);
  assert.equal((await w.visual("r", intent, "Place Table")).ok, false);
  assert.equal(calls.length, 2);
});
test("group preview builds real labeled checkboxes, keeps original row identity and expands on click", () => {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.style = { setProperty() {} }; this.attrs = {}; this.events = {}; }
    append(...children) { this.children.push(...children); }
    setAttribute(key, value) { this.attrs[key] = value; }
    addEventListener(key, fn) { this.events[key] = fn; }
  }
  const doc = { createElement: tag => new Element(tag) };
  const values = { ...data(), tableData: [["A", "B"], ["1", "2"], ["3", "4"], ["5", "6"]], highlightRows: [3] };
  const toggles = []; let expanded = 0;
  const view = renderTablePreview(doc, values, "two_groups", "panel", (...args) => toggles.push(args), () => expanded++);
  const walk = el => [el, ...el.children.flatMap(walk)];
  const checks = walk(view.wrap).filter(el => el.type === "checkbox");
  assert.deepEqual(checks.map(el => [el.attrs["aria-label"], el.checked]), [["Highlight row 1",false],["Highlight row 2",false],["Highlight row 3",true]]);
  checks[2].checked = false; checks[2].events.change();
  assert.deepEqual(toggles, [[3, false]]);
  walk(view.wrap).find(el => el.dataset.z73Key === "expand").events.click();
  assert.equal(expanded, 1);
});
