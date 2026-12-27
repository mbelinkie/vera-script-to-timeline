import assert from "node:assert/strict";
import { test } from "node:test";
import { bracketTarget, moveBracket, rangeCommand, rangeLabel } from "../../packages/project-service-host/browser/next/z52-bracket-model.js";
import { createScriptWriter, undoTitle } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

// DF-52 (#1159): dragging a range bracket (S03 r29 in r36) with the app's own
// range rules (classic range-proposal.js) and the DF-50 Undo path.
const projectId = "11111111-2222-4333-8444-555555555555";
// Three visuals over ten spoken words: [0,3) [3,7) [7,10).
const brackets = [
  { slotId: "a", startTokenIndex: 0, endTokenIndexExclusive: 3 },
  { slotId: "b", startTokenIndex: 3, endTokenIndexExclusive: 7 },
  { slotId: "c", startTokenIndex: 7, endTokenIndexExclusive: 10 },
];
const range = slot => brackets.find(item => item.slotId === slot);

test("drag start: the pointer's word sets the start (⟦) or the last word (⟧)", () => {
  assert.equal(bracketTarget("start", 5), 5);
  assert.equal(bracketTarget("end", 5), 6);
});

test("drag move: the start stops at the previous visual's end and keeps one word", () => {
  assert.deepEqual(moveBracket(range("b"), "start", 1, 10, brackets), { startIndex: 3, endIndexExclusive: 7 });
  assert.deepEqual(moveBracket(range("b"), "start", 5, 10, brackets), { startIndex: 5, endIndexExclusive: 7 });
  assert.deepEqual(moveBracket(range("b"), "start", 9, 10, brackets), { startIndex: 6, endIndexExclusive: 7 });
});

test("drag move: the end may shorten the next visual but leaves its last word", () => {
  assert.deepEqual(moveBracket(range("b"), "end", 9, 10, brackets), { startIndex: 3, endIndexExclusive: 9 });
  assert.deepEqual(moveBracket(range("b"), "end", 10, 10, brackets), { startIndex: 3, endIndexExclusive: 9 });
  assert.deepEqual(moveBracket(range("b"), "end", 2, 10, brackets), { startIndex: 3, endIndexExclusive: 4 });
  // The first visual's start can reach the row's first word; the last one's end its last word.
  assert.deepEqual(moveBracket(range("c"), "end", 12, 10, brackets), { startIndex: 7, endIndexExclusive: 10 });
  assert.deepEqual(moveBracket(range("a"), "start", -4, 10, brackets), { startIndex: 0, endIndexExclusive: 3 });
});

test("drop: a changed range is one set_visual_range on the saved token ids; an unchanged one is nothing", () => {
  const row = { id: "row-1", tokens: Array.from({ length: 11 }, (_, i) => ({ id: "t" + i, spoken: i !== 4 })) };
  // Token t4 is unspoken, so spoken index 4 is token t5.
  assert.deepEqual(rangeCommand(row, range("b"), { startIndex: 4, endIndexExclusive: 7 }),
    { kind: "set_visual_range", blockId: "row-1", slotId: "b", startTokenId: "t5", endTokenId: "t7" });
  assert.equal(rangeCommand(row, range("b"), { startIndex: 3, endIndexExclusive: 7 }), null);
  assert.equal(rangeLabel, "Adjust visual range");
});

const tokens = (id, text) => [...text.matchAll(/\S+/gu)].map((match, index) => ({
  id: id + ":" + index, value: match[0], startOffset: match.index, endOffset: match.index + match[0].length }));
const row = (id, text, slots) => ({ id, type: "narration", state: "active", text, tokens: tokens(id, text), slots,
  primaryVisualSequence: { version: 3 } });
const doc = (...blocks) => ({ projectId, activeDraft: { blocks } });

function writer(document, { refuse = false } = {}) {
  const calls = [];
  let revision = 4;
  const request = async (path, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path, body });
    if (path !== "/authoring/command") {
      revision += 1;
      return { ok: true, status: 200, json: async () => ({ revision, digest: "sha256:" + String(revision).repeat(64).slice(0, 64) }) };
    }
    if (refuse) return { ok: false, status: 422, json: async () => ({ ok: false, diagnostics: [{ message: "A visual keeps at least one word." }] }) };
    const { document, command } = body;
    const blocks = document.activeDraft.blocks.map(block => block.id === command.blockId
      ? { ...block, slots: { ...block.slots, [command.slotId]: [command.startTokenId, command.endTokenId] } } : block);
    return { ok: true, status: 200, json: async () => ({ ok: true, document: { ...document, activeDraft: { blocks } } }) };
  };
  const w = createScriptWriter({ projectId, head: { document, revision: 4, digest: "sha256:" + "0".repeat(64) }, headers: {},
    request, now: () => 1000, newId: (() => { let n = 0; return () => "id-" + ++n; })() });
  return { w, calls };
}

test("drop and Undo: one saved range edit is one Undo step that restores the exact document", async () => {
  const original = doc(row("r1", "The harbor light is green.", { v: ["r1:0", "r1:1"] }));
  const { w, calls } = writer(original);
  const command = { kind: "set_visual_range", blockId: "r1", slotId: "v", startTokenId: "r1:0", endTokenId: "r1:3" };
  const result = await w.visual("r1", command, rangeLabel, { selector: "#cap" });
  assert.equal(result.ok, true);
  await w.settled();
  assert.deepEqual(w.read().document.activeDraft.blocks[0].slots.v, ["r1:0", "r1:3"]);
  const sent = calls.filter(call => call.path === "/authoring/command");
  assert.deepEqual(sent.map(call => call.body.command), [command]);
  assert.equal(sent[0].body.expectedSequenceVersion, 3);
  assert.equal(w.read().save, "saved");
  assert.equal(undoTitle(w.read()), "Undo Adjust visual range (Cmd/Ctrl+Z)");
  const undone = await w.undo();
  await w.settled();
  assert.deepEqual(undone.focus, { selector: "#cap" });
  assert.deepEqual(w.read().document, original);
  assert.equal(undoTitle(w.read()), "Nothing to undo in this session");
  assert.equal(w.read().redo[0].label, "Adjust visual range");
});

test("a refused range edit changes nothing and adds no Undo step", async () => {
  const original = doc(row("r1", "The harbor light.", { v: ["r1:0", "r1:1"] }));
  const { w } = writer(original, { refuse: true });
  const result = await w.visual("r1", { kind: "set_visual_range", blockId: "r1", slotId: "v", startTokenId: "r1:2", endTokenId: "r1:2" }, rangeLabel);
  assert.deepEqual(result, { ok: false, message: "A visual keeps at least one word." });
  assert.equal(w.read().document, original);
  assert.equal(w.read().undo.length, 0);
  assert.equal(w.read().message, "A visual keeps at least one word.");
});

// Drive the actual mounted document/cap listeners, with deterministic text
// hit rectangles. The real browser fixture separately checks native geometry.
class Element {
  constructor(doc, tag, text) {
    this.ownerDocument = doc; this.tag = tag; this.text = text; this.nodes = []; this.attrs = new Map();
    this.listeners = new Map();
    const key = name => "data-" + name.replace(/[A-Z]/gu, c => "-" + c.toLowerCase());
    this.dataset = new Proxy({}, {
      get: (_, name) => this.attrs.get(key(name)),
      set: (_, name, value) => { this.attrs.set(key(name), value); return true; },
      deleteProperty: (_, name) => this.attrs.delete(key(name)),
    });
  }
  get parentElement() { return this.parent ?? null; }
  get children() { return this.nodes.filter(n => n.tag !== "#text"); }
  get childNodes() { return [...this.nodes]; }
  get firstElementChild() { return this.children[0]; }
  get nextSibling() { return this.parent?.nodes[this.parent.nodes.indexOf(this) + 1] ?? null; }
  get nextElementSibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; }
  get textContent() { return this.text ?? this.nodes.map(n => n.textContent).join(""); }
  set textContent(value) { this.text = value; }
  get isConnected() { return this.ownerDocument.root.contains(this); }
  contains(node) { return !!node && (node === this || this.nodes.some(child => child.contains(node))); }
  setAttribute(name, value) { this.attrs.set(name, value); }
  getAttribute(name) { return this.attrs.get(name) ?? null; }
  removeAttribute(name) { this.attrs.delete(name); }
  remove() { if (this.parent) { this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1); this.parent = null; } }
  append(...nodes) { for (const n of nodes) { n.remove(); n.parent = this; this.nodes.push(n); } }
  insert(n, after) {
    n.remove(); const parent = this.parent;
    parent.nodes.splice(parent.nodes.indexOf(this) + after, 0, n); n.parent = parent;
  }
  insertBefore(n, ref) { if (ref) ref.before(n); else this.append(n); }
  before(n) { this.insert(n, 0); }
  after(n) { this.insert(n, 1); }
  replaceWith(...nodes) { for (const n of nodes) this.before(n); this.remove(); }
  querySelectorAll(selector) {
    const match = n => [...selector.matchAll(/\[([^=\]]+)(?:="([^"]+)")?\]/gu)]
      .every(([, name, value]) => n.attrs.has(name) && (value === undefined || n.attrs.get(name) === value));
    return this.children.flatMap(n => [...(match(n) ? [n] : []), ...n.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(name, fn) { this.listeners.set(name, fn); }
  removeEventListener(name, fn) { if (this.listeners.get(name) === fn) this.listeners.delete(name); }
  focus() { this.ownerDocument.activeElement = this; }
}
const uid = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
async function previewFixture() {
  const { createNarrationRow, locateWord, wordElement } = await import("../../packages/project-service-host/browser/next/narration-region.js");
  const { mountBracketDrag } = await import("../../packages/project-service-host/browser/next/z52-bracket-drag.js");
  const frames = new Map();
  let frameId = 0, hits = 0;
  const doc = {
    defaultView: { requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
      cancelAnimationFrame(id) { frames.delete(id); } },
    listeners: new Map(),
    addEventListener(name, fn) { this.listeners.set(name, fn); },
    removeEventListener(name, fn) { if (this.listeners.get(name) === fn) this.listeners.delete(name); },
    createElementNS(_, tag) { return new Element(this, tag); },
    createTextNode(text) { return new Element(this, "#text", text); },
    elementFromPoint() { hits++; return this.hit.node.parentElement; },
    caretPositionFromPoint() { return { offsetNode: this.hit.node, offset: this.hit.offset }; },
    createRange() {
      let start, end;
      return { setStart(_, at) { start = at; }, setEnd(_, at) { end = at; },
        getClientRects() { return [{ left: start * 10, right: end * 10, top: 0, bottom: 10 }]; } };
    },
  };
  const text = "alpha bravo charlie delta echo";
  const r = row(uid(1), text, {});
  r.tokens.forEach((token, i) => { token.id = uid(10 + i); });
  r.primaryVisualSequence.id = uid(2);
  r.primaryVisualSequence.slots = [{ id: uid(3), kind: "content", relation: { kind: "base" },
    boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval",
    payload: { kind: "visual", pictureKind: "still", payloadId: uid(4) } }];
  const root = doc.root = new Element(doc, "div");
  const prose = createNarrationRow(doc, r, "1280x800", undefined, { editable: true });
  root.append(prose); prose.setAttribute("data-z22-row", ""); prose.focus();
  const start = wordElement(prose, r.tokens[0].id);
  const last = wordElement(prose, r.tokens.at(-1).id);
  const caps = {};
  for (const [edge, leaf] of [["start", start], ["end", last]]) {
    const cap = caps[edge] = new Element(doc, "span");
    cap.dataset.z22Cap = edge; cap.dataset.z22Slot = uid(3);
    if (edge === "start") leaf.before(cap); else leaf.after(cap);
  }
  const calls = [];
  const oldCSS = globalThis.CSS;
  globalThis.CSS = { escape: value => value };
  const mounted = mountBracketDrag(root, { head: { document: { activeDraft: { blocks: [r] } } } },
    { visual(...args) { calls.push(args); } }, () => "1280x800");
  const event = extra => ({ pointerId: 1, button: 0, preventDefault() {}, stopPropagation() {}, ...extra });
  const point = i => locateWord(prose, r.tokens[i].id);
  const frame = () => { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn()); };
  return {
    prose, doc, caps, calls, start, last, point, frame, hits: () => hits, pending: () => frames.size,
    count: () => prose.querySelectorAll("[data-w]").length,
    press: edge => caps[edge].listeners.get("pointerdown")(event()),
    move(i, flush = true) { const p = point(i) ?? (i === 4 ? { node: last.nodes[0].nodes[0], offset: 0 } : null); assert.ok(p); doc.hit = { node: p.node, offset: p.offset + 1 };
      doc.listeners.get("pointermove")(event({ clientX: (p.offset + 1) * 10 + 1, clientY: 5 })); if (flush) frame(); },
    release: () => doc.listeners.get("pointerup")(event()),
    cancel: () => doc.listeners.get("keydown")(event({ key: "Escape" })),
    cancelPointer: () => doc.listeners.get("pointercancel")(event()),
    dispose() { mounted.dispose(); globalThis.CSS = oldCSS; },
  };
}

test("a missing second endpoint rolls back only the new split, never an invisible range", async () => {
  const f = await previewFixture();
  try {
    f.press("start");
    f.last.nodes[0].nodes[0].text = ""; // no live word, not a valid edited endpoint
    assert.doesNotThrow(() => f.move(1));
    assert.equal(f.count(), 2);
    assert.equal(f.caps.start.nextElementSibling, f.start);
    f.release();
    assert.equal(f.calls.length, 0);
    assert.equal(f.doc.activeElement, f.prose);
  } finally { f.dispose(); }
});

test("a missing first endpoint leaves the original range and sends no writer command", async () => {
  const f = await previewFixture();
  try {
    f.press("end");
    f.start.nodes[0].text = "two words";
    assert.doesNotThrow(() => f.move(2));
    assert.equal(f.count(), 2);
    f.release();
    assert.equal(f.calls.length, 0);
  } finally { f.dispose(); }
});

test("a failed later preview retains the last shown range for drop", async () => {
  const f = await previewFixture();
  try {
    f.press("start");
    f.move(1);
    const shown = f.caps.start.nextElementSibling;
    assert.equal(shown.dataset.w, uid(11));
    f.last.nodes[0].nodes[0].text = "";
    assert.doesNotThrow(() => f.move(2));
    assert.equal(f.caps.start.nextElementSibling, shown);
    assert.equal(f.count(), 3, "the prior split survives, the new one is rolled back");
    f.release();
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0][1], { kind: "set_visual_range", blockId: uid(1), slotId: uid(3),
      startTokenId: uid(11), endTokenId: uid(14) });
  } finally { f.dispose(); }
});

test("Escape and pointercancel restore original caps, runs, typed text and focus", async () => {
  for (const cancel of ["cancel", "cancelPointer"]) {
    const f = await previewFixture();
    try {
      f.last.nodes[0].nodes[0].text = "ecqho";
      const text = f.prose.textContent;
      f.press("start");
      f.move(1); f.move(2); f.move(4); // a one-word range is legal
      assert.equal(f.caps.start.nextElementSibling, f.last);
      f[cancel]();
      assert.equal(f.calls.length, 0, "cancelling a changed visible range never writes");
      assert.equal(f.caps.start.nextElementSibling, f.start);
      assert.equal(f.last.nextElementSibling, f.caps.end);
      assert.equal(f.count(), 2);
      assert.equal(f.prose.textContent, text);
      assert.equal(f.doc.activeElement, f.prose);
    } finally { f.dispose(); }
  }
});

test("cancel restores the original cap positions even if a saved endpoint no longer resolves", async () => {
  const f = await previewFixture();
  try {
    f.press("start");
    f.move(1);
    f.last.nodes[0].nodes[0].text = "";
    f.cancel();
    assert.equal(f.caps.start.nextElementSibling, f.start);
    assert.equal(f.last.nextElementSibling, f.caps.end);
    assert.equal(f.count(), 2);
    assert.equal(f.calls.length, 0);
  } finally { f.dispose(); }
});

test("a pointer burst reads live geometry once per frame and release flushes the latest sample", async () => {
  const f = await previewFixture();
  try {
    f.press("start");
    f.move(1, false); f.move(2, false); f.move(3, false);
    assert.equal(f.hits(), 0);
    assert.equal(f.pending(), 1);
    assert.equal(f.caps.start.nextElementSibling, f.start);
    f.frame();
    assert.equal(f.hits(), 1);
    assert.equal(f.caps.start.nextElementSibling.dataset.w, uid(13));
    const wash = f.prose.querySelector("[data-z52-wash]");
    f.move(2);
    assert.equal(f.prose.querySelector("[data-z52-wash]"), wash, "same wash is reused");
    f.move(1, false);
    assert.equal(f.calls.length, 0);
    f.release();
    assert.equal(f.pending(), 0);
    f.frame();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0][1].startTokenId, uid(11));
  } finally { f.dispose(); }
});

test("pending samples do not run after cancellation or disposal", async () => {
  for (const action of ["cancel", "cancelPointer", "dispose"]) {
    const f = await previewFixture();
    try {
      f.press("start");
      f.move(1, false);
      f[action]();
      assert.equal(f.pending(), 0);
      f.frame();
      assert.equal(f.hits(), 0);
      assert.equal(f.calls.length, 0);
      assert.equal(f.caps.start.nextElementSibling, f.start);
    } finally { if (action !== "dispose") f.dispose(); }
  }
});

test("closing cap changes only boundary siblings and retains the wash until the range shares a word", async () => {
  const f = await previewFixture();
  try {
    f.press("end");
    f.move(2);
    const wash = f.prose.querySelector("[data-z52-wash]");
    const originalStart = f.caps.start.nextElementSibling;
    f.move(3);
    assert.equal(f.prose.querySelector("[data-z52-wash]"), wash);
    assert.equal(f.caps.start.nextElementSibling, originalStart);
    f.move(3);
    assert.equal(f.prose.querySelector("[data-z52-wash]"), wash, "unchanged word does not repaint");
    f.move(0);
    assert.ok(f.prose.querySelector("[data-z52-wash]").contains(f.caps.start));
    assert.ok(f.prose.querySelector("[data-z52-wash]").contains(f.caps.end));
    f.release();
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0][1], { kind: "set_visual_range", blockId: uid(1), slotId: uid(3),
      startTokenId: uid(10), endTokenId: uid(10) });
  } finally { f.dispose(); }
});

test("a burst returning to the original range before release never writes", async () => {
  const f = await previewFixture();
  try {
    f.press("start");
    f.move(2, false);
    f.move(0, false);
    f.release();
    assert.equal(f.hits(), 1);
    assert.equal(f.calls.length, 0);
    assert.equal(f.pending(), 0);
    assert.equal(f.caps.start.nextElementSibling, f.start);
  } finally { f.dispose(); }
});
