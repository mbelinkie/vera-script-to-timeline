import assert from "node:assert/strict";
import { test } from "node:test";
import { renderSelectionToolbar, selectionActions, selectionPosition, readSelection, snapSelection } from "../../packages/project-service-host/browser/next/z51-selection-toolbar.js";

const row = { id: "r", type: "narration", state: "active", text: "one two one",
  tokens: [{ value: "one", startOffset: 0, endOffset: 3 }, { value: "two", startOffset: 4, endOffset: 7 },
    { value: "one", startOffset: 8, endOffset: 11 }] };
const blocks = [{ ...row, id: "prev" }, { type: "section", id: "s" }, row, { ...row, id: "next" }];
const options = { writable: true };
const actions = (startOffset, endOffset, opts = options, list = blocks) =>
  selectionActions(list, row.id, { startOffset, endOffset }, opts);
const keys = items => items.map(item => [item.key, item.border]);

test("middle, leading, trailing and whole-row actions follow r36 groups", () => {
  assert.deepEqual(keys(actions(4, 7)), [["visual", "first"], ["comment", "next"], ["stash", "group"]]);
  const start = actions(0, 7);
  assert.deepEqual(keys(start), [["visual", "first"], ["comment", "next"], ["split", "group"], ["joinprev", "next"], ["stash", "group"]]);
  assert.equal(start[3].label, "Join to previous row · section break");
  assert.equal(start[3].sectionBreak, true);
  assert.deepEqual(keys(actions(8, 11)), [["visual", "first"], ["comment", "next"], ["split", "group"], ["joinnext", "next"], ["stash", "group"]]);
  assert.deepEqual(keys(actions(0, 11)), [["visual", "first"], ["comment", "next"], ["joinprev", "group"], ["joinnext", "next"], ["stash", "group"]]);
  assert.deepEqual(keys(actions(0, 11, options, [row])), [["visual", "first"], ["comment", "next"], ["stash", "group"]]);
});

test("only the editable visual action is available; Viewer and read-only never get it", () => {
  assert.deepEqual(actions(0, 11).filter(item => item.available).map(item => item.key), ["visual"]);
  for (const opts of [{ viewer: true, writable: true }, { writable: false }]) {
    assert.deepEqual(keys(actions(0, 11, opts)), [["comment", "next"]]);
    assert.equal(actions(0, 11, opts)[0].available, false);
  }
  for (const invalid of [{ ...row, plainDirection: true }, { ...row, state: "excluded" }, { ...row, type: "direction" }]) {
    assert.deepEqual(actions(0, 11, options, [invalid]), []);
  }
  assert.deepEqual(selectionActions(blocks, "missing", { startOffset: 0, endOffset: 3 }, options), []);
});

test("placement is relative to the scrolling page with r36's clamp", () => {
  assert.deepEqual(selectionPosition({ left: 120.4, bottom: 210.5 }, { left: 40, top: 80 }, 34, 600), { left: 80, top: 171 });
  assert.deepEqual(selectionPosition({ left: 900, bottom: 210 }, { left: 40, top: 80 }, 0, 500), { left: 170, top: 136 });
  assert.equal(selectionPosition({ left: 0, bottom: 0 }, { left: 40, top: 80 }, 0, 500).left, 8);
});

class Node {
  constructor(tag, text) { this.tag = tag; this.text = text; this.attrs = {}; this.nodes = []; }
  setAttribute(key, value) { this.attrs[key] = value; }
  append(...nodes) { this.nodes.push(...nodes); }
  get textContent() { return this.text ?? this.nodes.map(n => n.textContent).join(""); }
}
const document = { createElementNS: (_, tag) => new Node(tag), createTextNode: text => new Node("#text", text) };

test("lifted toolbar, dynamic labels and invalid status render at both viewports", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const rendered = renderSelectionToolbar(document, viewport, { actions: actions(0, 11) });
    assert.equal(rendered.attrs.role, "toolbar");
    assert.equal(rendered.attrs["aria-label"], "Selected words");
    const buttons = rendered.nodes[0].nodes;
    assert.deepEqual(buttons.map(node => node.attrs["data-cmt-selbtn"]), ["visual", "comment", "joinprev", "joinnext", "stash"]);
    assert.equal(buttons[0].attrs["data-z51-unwired"], undefined);
    assert.ok(buttons.slice(1).every(node => node.attrs["data-z51-unwired"] === ""));
    assert.equal(buttons[2].attrs["data-z51-section-break"], "");
    assert.equal(buttons[2].textContent, "Join to previous row · section break");
    const viewer = renderSelectionToolbar(document, viewport, { actions: actions(0, 11, { viewer: true }) });
    assert.equal(viewer.nodes[0].nodes[0].textContent, "Add comment");
    const invalid = renderSelectionToolbar(document, viewport, { bad: "Select words within one row" });
    assert.equal(invalid.nodes[0].attrs.role, "status");
    assert.equal(invalid.textContent, "Select words within one row");
  }
});

test("collapsed selection does not create a toolbar", () => {
  assert.equal(readSelection({}, { rangeCount: 0 }), null);
  assert.equal(readSelection({}, { rangeCount: 1, isCollapsed: true }), null);
});

test("native range offsets count UTF-16 narration, not cap text, and reject cross-row ranges", () => {
  const fragment = text => {
    const node = { textContent: text + "⟦1⟧" };
    node.querySelectorAll = () => [{ remove() { node.textContent = text; } }];
    return node;
  };
  const rect = { left: 10, bottom: 20 };
  const prose = { nodeType: 1, closest: () => prose, getAttribute: () => "r",
    cloneNode: () => fragment("😀 one one"), ownerDocument: { createRange: () => {
      let text = "";
      return { selectNodeContents() {}, setEnd(node, at) { text = node.prefix + node.text.slice(0, at); },
        cloneContents: () => fragment(text) };
    } } };
  const child = (prefix, text, parent = prose) => ({ nodeType: 3, parentElement: {
    closest: selector => selector === "[data-prose]" ? parent : null,
  }, prefix, text });
  const start = child("😀 ", "one "), end = child("😀 one ", "one");
  const range = { startContainer: start, startOffset: 1, endContainer: end, endOffset: 2, getBoundingClientRect: () => rect };
  const selection = { rangeCount: 1, isCollapsed: false, getRangeAt: () => range };
  const other = { ...prose };
  const root = { contains: node => node === prose || node === other };
  assert.deepEqual(readSelection(root, selection).target, {
    rowId: "r", text: "😀 one one", selection: { start: 4, end: 9 },
  });
  assert.ok(Object.isFrozen(readSelection(root, selection).target.selection));
  range.endContainer = child("", "other", other);
  assert.deepEqual(readSelection(root, selection), { bad: "Select words within one row", rect });
  range.startContainer = range.endContainer = child("", "cap", null);
  assert.equal(readSelection(root, selection), null);
});

test("native snap keeps reverse direction and skips decorated cap text", () => {
  const text = (data, cap = false) => ({ length: data.length, parentElement: { closest: () => cap ? {} : null } });
  const a = text("one "), cap = text("⟦1⟧", true), b = text("two one");
  const nodes = [a, cap, b];
  const prose = { ownerDocument: { createTreeWalker() {
    let i = 0;
    return { nextNode: () => nodes[i++] };
  } } };
  const range = { endContainer: b, endOffset: 2 };
  const calls = [];
  const selection = { anchorNode: b, anchorOffset: 2, getRangeAt: () => range,
    setBaseAndExtent: (...args) => calls.push(args) };
  snapSelection(prose, selection, { startOffset: 0, endOffset: 7 });
  assert.deepEqual(calls, [[b, 3, a, 0]]);
  selection.anchorNode = a;
  snapSelection(prose, selection, { startOffset: 4, endOffset: 7 });
  assert.deepEqual(calls[1], [b, 0, b, 3]);
});

test("verified account comment action is independent of local visual writer", () => {
  for (const opts of [{commentable: true}, {viewer: true, commentable: true}]) {
    assert.deepEqual(actions(8, 11, opts).filter(item => item.available).map(item => item.key), ["comment"]);
  }
  assert.equal(actions(8, 11, {writable:true})[1].available, false);
});
