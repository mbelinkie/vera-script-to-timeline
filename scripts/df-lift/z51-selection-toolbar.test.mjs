import assert from "node:assert/strict";
import { test } from "node:test";
import { renderSelectionToolbar, selectionActions, selectionPosition, readSelection, snapSelection, mountSelectionToolbar } from "../../packages/project-service-host/browser/next/z51-selection-toolbar.js";

import { captureRowTransform, captureSelection, resolveRowTransform, rowTransformRange, captureStashSelection, resolveStashSelection } from "../../packages/project-service-host/browser/next/z51-selection-model.js";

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
  const collapsed = { ...selection, isCollapsed: true, getRangeAt: () => ({ ...range, endContainer: range.startContainer, endOffset: range.startOffset }) };
  assert.equal(readSelection(root, collapsed), null);
  assert.deepEqual(readSelection(root, collapsed, { caret: true }).target.selection, { start: 4, end: 4 });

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

// A mounted toolbar with native-like focus transfer, including synchronous
// focusout while removing a focused descendant (the lifecycle under test).
function mountedToolbar({ pendingCapture, reselectOwns, onTransform, onStash } = {}) {
  const listeners = new Map();
  const dispatch = (name, event) => listeners.get(name)?.(event);
  let removals = 0, leaves = 0, selections = 0;
  const fragment = text => ({ textContent: text, querySelectorAll: () => [] });
  const doc = {
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name),
    createElementNS: (_, tag) => new MountedNode(tag),
    createTextNode: text => new MountedNode("#text", text),
    getSelection: () => selection,
    createRange() {
      let text = "";
      return { selectNodeContents() {}, setEnd(node, at) { text = node.text.slice(0, at); },
        cloneContents: () => fragment(text) };
    },
  };
  class MountedNode extends Node {
    constructor(tag, text) {
      super(tag, text);
      this.nodeType = tag === "#text" ? 3 : 1;
      this.ownerDocument = doc;
      this.style = {};
      this.events = new Map();
    }
    append(...nodes) {
      super.append(...nodes);
      for (const node of nodes) node.parentElement = this;
    }
    contains(node) { return this === node || this.nodes.some(child => child.contains(node)); }
    get isConnected() { return doc.body.contains(this); }
    getAttribute(key) { return this.attrs[key] ?? null; }
    closest(selector) {
      const attributes = [...selector.matchAll(/\[([^=\]]+)(?:="([^"\]]+)")?\]/g)];
      const matches = attributes.length > 0 && attributes.every(([, key, value]) => Object.hasOwn(this.attrs, key) && (value === undefined || this.attrs[key] === value));
      return matches ? this : this.parentElement?.closest(selector) ?? null;
    }
    querySelector(selector) {
      for (const child of this.nodes) {
        if (Object.hasOwn(child.attrs, selector.slice(1, -1))) return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
      return null;
    }
    addEventListener(name, fn) { this.events.set(name, fn); }
    removeEventListener(name) { this.events.delete(name); }
    cloneNode() { return fragment(this.textContent); }
    focus(options) {
      this.focusOptions = options;
      const previous = doc.activeElement;
      doc.activeElement = this;
      if (previous !== this) dispatch("focusout", { target: previous, relatedTarget: this });
    }
    remove() {
      if (this.attrs["data-cmt-selbar"]) removals++;
      if (this.contains(doc.activeElement)) {
        const previous = doc.activeElement;
        doc.activeElement = doc.body;
        dispatch("focusout", { target: previous, relatedTarget: null });
      }
      if (this.parentElement) {
        this.parentElement.nodes = this.parentElement.nodes.filter(node => node !== this);
        this.parentElement = undefined;
      }
    }
  }
  doc.body = new MountedNode("body");
  const scroller = new MountedNode("div"), root = new MountedNode("main"), prose = new MountedNode("div");
  const outside = new MountedNode("button");
  const menu = new MountedNode("div"), menuItem = new MountedNode("button");
  menu.setAttribute("data-menu-pop", "1");
  menu.setAttribute("data-df-lift", "z51-menu");
  menu.append(menuItem);
  doc.body.append(scroller, outside, menu);
  scroller.append(root);
  root.append(prose);
  prose.setAttribute("data-prose", row.id);
  prose.isContentEditable = true;
  const text = new MountedNode("#text", row.text);
  prose.append(text);
  doc.activeElement = prose;
  const range = { startContainer: text, endContainer: text, startOffset: 4, endOffset: 7,
    getBoundingClientRect: () => ({ left: 10, bottom: 20 }) };
  const selection = { rangeCount: 1, isCollapsed: false, getRangeAt: () => range,
    removeAllRanges() { this.rangeCount = 0; this.isCollapsed = true; } };
  Object.assign(scroller, { getBoundingClientRect: () => ({ left: 0, top: 0 }), scrollTop: 0, clientWidth: 800 });
  const mountedRow = { ...row, version: 1, primaryVisualSequence: { version: 1 },
    tokens: row.tokens.map((token, i) => ({ ...token, id: "t" + i })) };
  const model = { projectId: "p", id: "doc", activeDraft: { blocks: [mountedRow] } };
  const owner = mountSelectionToolbar({ root, scroller, viewport: () => "1280x800", model: () => model,
    writable: true, viewer: false, capture: async target => {
      if (pendingCapture) await pendingCapture;
      return captureSelection(model, target);
    }, onLeave: () => { leaves++; }, onSelection: () => { selections++; }, reselectOwns, onTransform, onStash });
  const key = value => {
    const event = { key: value, target: doc.activeElement, preventDefault() { this.prevented = true; },
      stopPropagation() { this.stopped = true; } };
    dispatch("keydown", event);
    return event;
  };
  const bar = () => scroller.querySelector("[data-cmt-selbar]");
  return { doc, owner, prose, outside, selection, scroller, bar, key, dispatch, range, model,
    counts: () => ({ removals, leaves }), selectionCount: () => selections, menu, menuItem };
}

test("mounted Escape returns toolbar focus to the prose without reentrant leave", async () => {
  const f = mountedToolbar();
  try {
    await f.owner.refresh(false);
    const bar = f.bar();
    assert.ok(bar);
    assert.equal(f.key("Tab").prevented, true);
    assert.equal(f.doc.activeElement.getAttribute("data-cmt-selbtn"), "visual");
    assert.equal(f.key("Escape").prevented, true);
    assert.equal(f.doc.activeElement, f.prose);
    assert.equal(bar.isConnected, false);
    assert.equal(f.selection.isCollapsed, true);
    assert.deepEqual(f.counts(), { removals: 1, leaves: 0 });
  } finally { f.owner.dispose(); }
});

test("scroll restores owned focus without scrolling back or clearing the range", async () => {
  const f = mountedToolbar();
  try {
    await f.owner.refresh(false);
    const bar = f.bar();
    f.key("Tab");
    f.scroller.scrollTop = 40;
    f.scroller.events.get("scroll")();
    assert.equal(bar.isConnected, false);
    assert.equal(f.doc.activeElement, f.prose);
    assert.deepEqual(f.prose.focusOptions, { preventScroll: true });
    assert.equal(f.scroller.scrollTop, 40);
    assert.equal(f.selection.isCollapsed, false);
    assert.deepEqual(f.counts(), { removals: 1, leaves: 0 });
    f.owner.close();
    assert.deepEqual(f.counts(), { removals: 1, leaves: 0 });
  } finally { f.owner.dispose(); }
});

test("focus moves within toolbar, then genuine leave closes once without stealing focus", async () => {
  const f = mountedToolbar();
  try {
    await f.owner.refresh(false);
    const bar = f.bar();
    f.key("Tab");
    bar.nodes[0].nodes[1].focus();
    assert.equal(bar.isConnected, true);
    f.outside.focus();
    assert.equal(f.doc.activeElement, f.outside);
    assert.equal(bar.isConnected, false);
    assert.deepEqual(f.counts(), { removals: 1, leaves: 1 });
  } finally { f.owner.dispose(); }
});

test("outside pointer and unowned scroll do not steal focus or double-call leave", async () => {
  const f = mountedToolbar();
  try {
    await f.owner.refresh(false);
    f.key("Tab");
    f.dispatch("pointerdown", { target: f.outside });
    f.outside.focus();
    assert.equal(f.doc.activeElement, f.outside);
    assert.deepEqual(f.counts(), { removals: 1, leaves: 1 });
    await f.owner.refresh(false);
    f.scroller.events.get("scroll")();
    assert.equal(f.doc.activeElement, f.outside);
    assert.deepEqual(f.counts(), { removals: 2, leaves: 1 });
  } finally { f.owner.dispose(); }
});

test("scroll with detached prose leaves once rather than restoring invalid focus", async () => {
  const f = mountedToolbar();
  try {
    await f.owner.refresh(false);
    f.key("Tab");
    f.prose.remove();
    f.scroller.events.get("scroll")();
    assert.equal(f.doc.activeElement, f.doc.body);
    assert.deepEqual(f.counts(), { removals: 1, leaves: 1 });
  } finally { f.owner.dispose(); }
});

test("close invalidates pending capture even before a toolbar exists", async () => {
  let release;
  const pendingCapture = new Promise(resolve => { release = resolve; });
  const f = mountedToolbar({ pendingCapture });
  try {
    const refreshing = f.owner.refresh(false);
    f.owner.close();
    release();
    await refreshing;
    assert.equal(f.bar(), null);
    assert.deepEqual(f.counts(), { removals: 0, leaves: 0 });
  } finally { f.owner.dispose(); }
});

test("ordinary Z51 menu mouseup does not refresh a surviving prose selection", async () => {
  const f = mountedToolbar();
  try {
    await f.owner.refresh(false);
    f.owner.close(); // ordinary card menu opening closes the toolbar
    assert.equal(f.selection.isCollapsed, false);
    const before = f.selectionCount();
    f.dispatch("mouseup", { target: f.menuItem });
    assert.equal(f.selectionCount(), before, "must not call the owner that closes ordinary menus");
    f.menu.setAttribute("data-df-lift", "unrelated-menu");
    f.dispatch("mouseup", { target: f.menuItem });
    assert.equal(f.selectionCount(), before + 1, "unrelated popup is not excluded");
    f.dispatch("mouseup", { target: f.outside });
    assert.equal(f.selectionCount(), before + 2, "ordinary outside selection refresh remains enabled");
  } finally { f.owner.dispose(); }
});

test("Reselect ownership suppresses pending and new ordinary selection toolbars", async () => {
  let release, owns = false;
  const pendingCapture = new Promise(resolve => { release = resolve; });
  const f = mountedToolbar({ pendingCapture, reselectOwns: () => owns });
  try {
    const refreshing = f.owner.refresh(false);
    owns = true;
    release();
    await refreshing;
    assert.equal(f.bar(), null);
    await f.owner.refresh(false);
    assert.equal(f.bar(), null);
    owns = false;
    await f.owner.refresh(false);
    assert.ok(f.bar(), "ordinary selection resumes after ownership ends");
  } finally { f.owner.dispose(); }
});

test("explicit reattachment selection never advertises Add comment or Add visual", () => {
  const picks = actions(4,7,{writable:true,reattaching:true,commentable:true});
  assert.deepEqual(picks.map(({key,label,available})=>({key,label,available})),
    [{key:"comment",label:"Attach discussion here",available:true}]);
  assert.equal(actions(4,7,{writable:true,reattaching:true,commentable:false})[0].available,false);
});

test("#2251 a leading selection invokes the exact split intent, not a caret split", async () => {
  const calls = [];
  const f = mountedToolbar({ onTransform: intent => { calls.push(intent); return true; } });
  try {
    f.range.startOffset = 0;
    await f.owner.refresh(false);
    const bar = f.bar(), button = bar.nodes[0].nodes.find(item => item.attrs["data-cmt-selbtn"] === "split");
    assert.equal(button.attrs["data-z51-unwired"], undefined);
    bar.events.get("click")({ target: button, stopPropagation() {} });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "split");
    assert.equal(calls[0].selection.startTokenId, "t0");
    assert.equal(calls[0].selection.endTokenId, "t1");
    assert.equal(f.bar(), null);
  } finally { f.owner.dispose(); }
});

test("#2251 split and join use exact edge IDs and pin the adjacent destination", () => {
  const make = id => ({ ...row, id, version: 1, primaryVisualSequence: { id: id + "-seq", version: 1, slots: [] },
    tokens: row.tokens.map((token, i) => ({ ...token, id: id + i })) });
  const model = { projectId: "p", id: "doc", activeDraft: { id: "draft", blocks: [make("prev"), make("r"), make("next")] } };
  const snapshot = (start, end) => captureSelection(model, { rowId: "r", text: row.text, selection: { start, end } });
  const intent = (key, start, end) => captureRowTransform(model, snapshot(start, end), key);
  const plan = i => resolveRowTransform(model, i, () => "new");
  assert.deepEqual(plan(intent("split", 0, 7)).command, { kind: "split_row", rowId: "r", newRowId: "new",
    at: { startTokenId: "r0", endTokenId: "r1" } });
  assert.deepEqual(plan(intent("split", 8, 11)).command.at, { startTokenId: "r2", endTokenId: "r2" });
  assert.equal(intent("split", 0, 11), null);
  assert.equal(intent("split", 4, 7), null);
  assert.equal(intent("joinprev", 8, 11), null);
  assert.equal(intent("joinnext", 0, 7), null);
  const previous = intent("joinprev", 0, 3), next = intent("joinnext", 8, 11);
  assert.deepEqual(plan(previous).command, { kind: "join_rows", rowId: "r", direction: "previous",
    destinationRowId: "prev", words: { startTokenId: "r0", endTokenId: "r0" } });
  assert.deepEqual(plan(next).command, { kind: "join_rows", rowId: "r", direction: "next",
    destinationRowId: "next", words: { startTokenId: "r2", endTokenId: "r2" } });
  assert.deepEqual(plan(intent("joinnext", 0, 11)).command.words, { startTokenId: "r0", endTokenId: "r2" },
    "whole selection is not the paragraph-inserting Backspace command");
  model.activeDraft.blocks.splice(1, 0, { id: "s", type: "section" });
  assert.equal(plan(previous), null);
  assert.equal(intent("joinprev", 0, 3), null);
  const section = selectionActions(model.activeDraft.blocks, "r", { startOffset: 0, endOffset: 3 },
    { writable: true, rowTransform: key => intent(key, 0, 3) }).find(item => item.key === "joinprev");
  assert.equal(section.disabled, true);
  assert.equal(section.available, false);
  assert.equal(section.label, "Join to previous row · section break");
  model.activeDraft.blocks.at(-1).version++;
  assert.equal(plan(next), null, "a changed neighbour is not silently retargeted");
  model.activeDraft.blocks.at(-1).version--;
  model.activeDraft.id = "replacement-draft";
  assert.equal(plan(next), null);
  model.activeDraft.id = "draft";
  const source = model.activeDraft.blocks.find(item => item.id === "r");
  source.primaryVisualSequence.id = "replacement-sequence";
  assert.equal(plan(next), null, "a replacement sequence cannot reuse a stale selection");
  source.primaryVisualSequence.id = "r-seq";
  const alternate = make("alternate");
  model.activeDraft.blocks.splice(model.activeDraft.blocks.length - 1, 0, alternate);
  assert.equal(plan(next), null, "the original destination must still be adjacent");
  model.activeDraft.blocks.splice(model.activeDraft.blocks.indexOf(alternate), 1);
  model.activeDraft.blocks.find(item => item.id === "r").version++;
  assert.equal(plan(next), null, "even identical text cannot reuse a stale selection");
});

test("#2251 mixed stage directions stay with their first word at structural selection edges", () => {
  const text = "[pause here] one two [look up]";
  const source = { ...row, text, version: 1, primaryVisualSequence: { id: "seq", version: 1, slots: [] },
    tokens: [...text.matchAll(/\w+/gu)].map((match, i) => ({ id: "t" + i, value: match[0],
      startOffset: match.index, endOffset: match.index + match[0].length,
      ...(i < 2 || i > 3 ? { spoken: false } : {}) })) };
  const model = { id: "doc", projectId: "p", activeDraft: { id: "d", blocks: [source] } };
  const selection = (start, end) => captureSelection(model, { rowId: source.id, text, selection: { start, end } });
  const plan = (start, end) => resolveRowTransform(model, captureRowTransform(model, selection(start, end), "split"), () => "new");
  const leading = plan(0, 16);
  assert.deepEqual(leading.command.at, { startTokenId: "t0", endTokenId: "t2" });
  assert.equal(leading.undoFocus.offset, 0);
  const captured = captureRowTransform(model, selection(0, 16), "split");
  source.tokens[0].id = "changed-direction-token";
  assert.equal(resolveRowTransform(model, captured, () => "new"), null,
    "a changed nonspoken identity cannot be mistaken for the same selection");
  source.tokens[0].id = "t0";
  assert.deepEqual(plan(17, 29).command.at, { startTokenId: "t3", endTokenId: "t5" });
  // Starting inside the first direction excludes that direction entirely.
  assert.equal(plan(7, 16), null);
  const endingInside = rowTransformRange(source, { start: 17, end: 26 });
  assert.deepEqual(endingInside, { first: false, last: true, startTokenId: "t3", endTokenId: "t5",
    startOffset: 17, endOffset: 30 });
  const middle = rowTransformRange(source, { start: 13, end: 20 });
  assert.deepEqual(selectionActions([source], source.id, { startOffset: 13, endOffset: 20 },
    { writable: true, structuralRange: middle, rowTransform: () => null }).map(item => item.key),
    ["visual", "comment", "stash"]);
});

test("#2251 changed selection cannot trigger the original mounted transform", async () => {
  const calls = [];
  const f = mountedToolbar({ onTransform: intent => { calls.push(intent); return true; } });
  try {
    f.range.startOffset = 0;
    await f.owner.refresh(false);
    const bar = f.bar(), button = bar.nodes[0].nodes.find(item => item.attrs["data-cmt-selbtn"] === "split");
    f.range.startOffset = 4;
    bar.events.get("click")({ target: button, stopPropagation() {} });
    assert.deepEqual(calls, []);
    f.model.activeDraft.blocks.length = 0;
    bar.events.get("click")({ target: button, stopPropagation() {} });
    assert.deepEqual(calls, []);
  } finally { f.owner.dispose(); }
});

test("#2252 Stash captures the exact repeated word and whole-row Stash uses the existing row command", () => {
  const source = { ...row, version: 1, primaryVisualSequence: { id: "seq", version: 1, slots: [] },
    tokens: row.tokens.map((token, i) => ({ ...token, id: "t" + i })) };
  const model = { projectId: "p", id: "doc", activeDraft: { id: "draft", blocks: [source] } };
  const select = (start, end) => captureStashSelection(model,
    captureSelection(model, { rowId: "r", text: source.text, selection: { start, end } }));
  const partial = select(8, 11), whole = select(0, 11);
  let i = 0;
  const plan = intent => resolveStashSelection(model, intent, () => "id" + (++i));
  assert.deepEqual(plan(partial).command, { kind: "stash_selected_words", rowId: "r",
    words: { startTokenId: "t2", endTokenId: "t2" }, bundleId: "id1", stashRowId: "id2" });
  assert.deepEqual(plan(whole).command, { kind: "stash_rows", rowIds: ["r"], bundleId: "id3" });
  source.notes = ["changed"];
  assert.equal(plan(partial), null);
  assert.equal(plan(whole), null);
  delete source.notes;
  model.activeDraft.id = "other";
  assert.equal(plan(partial), null);
});

test("#2252 mounted Stash click acts on the frozen words, not a later native selection", async () => {
  const calls = [];
  const f = mountedToolbar({ onStash: intent => { calls.push(intent); return true; } });
  try {
    await f.owner.refresh(false);
    const bar = f.bar(), button = bar.nodes[0].nodes.find(item => item.attrs["data-cmt-selbtn"] === "stash");
    assert.equal(button.attrs["data-z51-unwired"], undefined);
    f.range.startOffset = 8; f.range.endOffset = 11;
    bar.events.get("click")({ target: button, stopPropagation() {} });
    assert.deepEqual(calls, []);
    f.range.startOffset = 4; f.range.endOffset = 7;
    bar.events.get("click")({ target: button, stopPropagation() {} });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].source.words, { startTokenId: "t1", endTokenId: "t1" });
    assert.equal(f.bar(), null);
  } finally { f.owner.dispose(); }
});
