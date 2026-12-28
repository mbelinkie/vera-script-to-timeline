/* global structuredClone, AbortController */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { test } from "node:test";
import { mountReselect, reselectImpact } from "../../packages/project-service-host/browser/next/z51-reselect.js";
import { projectReturnCards } from "../../packages/project-service-host/browser/next/z35-data.js";
import { canReselect, captureReselectHead, planReselect } from "../../packages/project-service-host/browser/next/z51-reselect-model.js";
import { captureSelection } from "../../packages/project-service-host/browser/next/z51-selection-model.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

function fixture() {
  const document = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")).document;
  const row = document.activeDraft.blocks[0], [parent, child] = row.primaryVisualSequence.slots;
  child.payload = { ...parent.payload, payloadId: "00000000-0000-4000-8000-000000000099", pictureKind: "image" };
  return { document, row, parent, child, head: { document, revision: 4, digest: "saved", writable: true, save: "saved" } };
}
const selected = (document, row, start, end) => captureSelection(document, { rowId: row.id, text: row.text, selection: { start, end } });
test("exact eligible saved occurrence and selected word identity, including a swap", () => {
  const { document, row, parent, child, head } = fixture();
  assert.equal(canReselect(document, row.id, parent.id), true);
  assert.equal(canReselect(document, row.id, child.id), true);
  assert.equal(canReselect(document, row.id, row.primaryVisualSequence.slots[2].id), false);
  assert.equal(canReselect(document, row.id, child.payload.payloadId), false);
  const basis = captureReselectHead(head, row.id, parent.id);
  assert.ok(Object.isFrozen(basis));
  const snapshot = selected(document, row, 6, 10);
  const plan = planReselect(head, basis, snapshot);
  assert.equal(plan.ok, true);
  assert.equal(plan.wordCount, 1);
  assert.deepEqual(plan.setCommand, { kind: "set_visual_range", blockId: row.id, slotId: parent.id,
    startTokenId: row.tokens[1].id, endTokenId: row.tokens[1].id });
  assert.deepEqual(plan.swapCommand, { kind: "swap_ranges", blockId: row.id, firstSlotId: parent.id, secondSlotId: child.id });
  assert.equal(planReselect(head, basis, selected(document, row, 0, row.text.length)).ok, false);
  assert.equal(planReselect(head, basis, { ...snapshot, selection: { start: 10, end: 6 } }).ok, false);
  assert.equal(planReselect(head, basis, { ...snapshot, rowId: "elsewhere" }).ok, false);
  assert.equal(planReselect(head, basis, { ...snapshot, startTokenId: row.tokens[0].id }).ok, false);
  for (const changed of [{ ...head, revision: 5 }, { ...head, digest: "other" }, { ...head, writable: false }])
    assert.equal(planReselect(changed, basis, snapshot).ok, false);
  for (const mutate of [r => r.version++, r => r.primaryVisualSequence.version++, r => r.text += "!",
    r => r.primaryVisualSequence.slots[0].payload.payloadId = "00000000-0000-4000-8000-000000000098",
    r => r.state = "excluded", r => r.plainDirection = true]) {
    const changed = structuredClone(document);
    mutate(changed.activeDraft.blocks[0]);
    assert.equal(planReselect({ ...head, document: changed }, basis, snapshot).ok, false);
  }
  assert.equal(captureReselectHead({ ...head, save: "saving" }, row.id, parent.id), null);
  assert.equal(captureReselectHead({ ...head, writable: false }, row.id, parent.id), null);
  parent.payload.pictureKind = "unresolved_visual";
  parent.payload.source = { kind: "unresolved_visual" };
  parent.payload.researchClip = { researchProjectId: "research", clipId: "clip" };
  assert.equal(canReselect(document, row.id, parent.id), true);
});

test("#2330 a visual's own words are a real choice only while On Camera sits in the middle of it", () => {
  const { document, row, parent, child, head } = fixture();
  const own = () => {
    const basis = captureReselectHead(head, row.id, parent.id);
    const [first, last] = [basis.startTokenId, basis.lastTokenId].map(id => row.tokens.find(token => token.id === id));
    return planReselect(head, basis, selected(document, row, first.startOffset, last.endOffset));
  };
  assert.equal(own().ok, false);
  child.payload = { kind: "on_camera", presenterChoiceId: null };
  assert.equal(own().setCommand?.kind, "set_visual_range");
});

function writer({ fail = false, waitPreview = null } = {}) {
  const data = fixture(), calls = [];
  let revision = 4;
  const w = createScriptWriter({ projectId: data.document.projectId, head: data.head, headers: {},
    newId: () => "mutation", scheduleRetry: () => 1, cancelRetry: () => {},
    request: async (path, init) => {
      const body = JSON.parse(init.body);
      calls.push({ path, body, method: init.method });
      if (path === "/authoring/visual-preview" && waitPreview) await waitPreview;
      if (init.method === "PUT") return fail
        ? { ok: false, status: 400, json: async () => ({}) }
        : { ok: true, status: 200, json: async () => ({ revision: ++revision, digest: "saved-" + revision }) };
      const document = structuredClone(body.document);
      document.activeDraft.blocks[0].primaryVisualSequence.version++;
      return { ok: true, json: async () => ({ ok: true, document, projection: { rows: [] } }) };
    },
  });
  const basis = w.captureReselect(data.row.id, data.parent.id);
  const snapshot = selected(data.document, data.row, 6, 10);
  return { ...data, w, calls, basis, snapshot };
}

test("preview never commits; only a reviewed exact choice can save once and Undo exactly", async () => {
  const { w, document, calls, row, parent, child, basis, snapshot } = writer();
  const reviewed = await w.previewReselect(basis, snapshot);
  assert.equal(reviewed.ok, true);
  assert.ok(reviewed.set.intent && reviewed.swap.intent);
  assert.deepEqual(w.read().document, document);
  assert.equal(w.read().undo.length, 0);
  assert.deepEqual(calls.map(c => c.path), ["/authoring/visual-preview", "/authoring/visual-preview"]);
  assert.equal((await w.visual(row.id, { ...reviewed.swap.intent }, "Swap ranges")).ok, false);
  assert.equal((await w.visual("other-row", reviewed.swap.intent, "Swap ranges")).ok, false);
  assert.equal(calls.filter(c => c.path === "/authoring/command" || c.method === "PUT").length, 0);
  assert.equal((await w.visual(row.id, reviewed.swap.intent, "Swap ranges")).ok, true);
  await w.settled();
  assert.equal(calls.filter(c => c.path === "/authoring/command").length, 1);
  assert.deepEqual(calls.find(c => c.path === "/authoring/command").body.command,
    { kind: "swap_ranges", blockId: row.id, firstSlotId: parent.id, secondSlotId: child.id });
  assert.equal(calls.find(c => c.path === "/authoring/command").body.expectedSequenceVersion, row.primaryVisualSequence.version);
  assert.equal(calls.filter(c => c.method === "PUT").length, 1);
  assert.equal(w.read().undo.length, 1);
  assert.equal((await w.visual(row.id, reviewed.swap.intent, "Swap ranges")).ok, false);
  await w.undo();
  await w.settled();
  assert.deepEqual(w.read().document, document);
});

test("queued prior change or failed PUT invalidates reviewed intent without retry or extra Undo", async () => {
  for (const fail of [false, true]) {
    const { w, row, parent, basis, snapshot, calls } = writer({ fail });
    const reviewed = await w.previewReselect(basis, snapshot);
    const first = w.visual(row.id, { kind: "set_visual_range", blockId: row.id, slotId: parent.id,
      startTokenId: row.tokens[0].id, endTokenId: row.tokens[0].id }, "Other edit");
    const second = w.visual(row.id, reviewed.set.intent, "Reselect visual range");
    await first;
    assert.equal((await second).ok, false);
    await w.settled();
    assert.equal(calls.filter(c => c.path === "/authoring/command").length, 1);
    assert.equal(calls.filter(c => c.method === "PUT").length, 1);
    assert.equal(w.read().undo.length, 1);
  }
});

test("a preview returning after a different queued edit cannot approve a choice", async () => {
  let release;
  const waitPreview = new Promise(resolve => { release = resolve; });
  const { w, row, parent, basis, snapshot } = writer({ waitPreview });
  const preview = w.previewReselect(basis, snapshot);
  await w.visual(row.id, { kind: "set_visual_range", blockId: row.id, slotId: parent.id,
    startTokenId: row.tokens[0].id, endTokenId: row.tokens[0].id }, "Other edit");
  release();
  assert.equal((await preview).ok, false);
  await w.settled();
});

test("cancel and restart invalidate preview replies and already reviewed choices without writes", async () => {
  let release;
  const waitPreview = new Promise(resolve => { release = resolve; });
  const { w, row, parent, basis, snapshot, calls } = writer({ waitPreview });
  const pending = w.previewReselect(basis, snapshot);
  w.cancelReselect(basis);
  release();
  assert.equal((await pending).ok, false);
  const next = w.captureReselect(row.id, parent.id);
  const controller = new AbortController();
  const reviewed = await w.previewReselect(next, snapshot, controller.signal);
  assert.equal(reviewed.ok, true);
  controller.abort();
  assert.equal((await w.visual(row.id, reviewed.set.intent, "Reselect visual range")).ok, false);
  const final = await w.previewReselect(next, snapshot);
  assert.equal(final.ok, true);
  w.captureReselect(row.id, parent.id);
  assert.equal((await w.visual(row.id, final.swap.intent, "Swap ranges")).ok, false);
  assert.equal(calls.filter(c => c.method === "PUT" || c.path === "/authoring/command").length, 0);
  assert.equal(w.read().undo.length, 0);
});

test("preview freezes caller-owned selection before its first await", async () => {
  let release;
  const waitPreview = new Promise(resolve => { release = resolve; });
  const { w, row, parent, basis, snapshot, calls } = writer({ waitPreview });
  const input = structuredClone(snapshot);
  const pending = w.previewReselect(basis, input);
  input.selection.start = 0;
  input.startTokenId = row.tokens[0].id;
  release();
  const reviewed = await pending;
  assert.equal(reviewed.ok, true);
  assert.equal((await w.visual(row.id, reviewed.set.intent, "Reselect visual range")).ok, true);
  assert.deepEqual(calls.find(c => c.path === "/authoring/command").body.command,
    { kind: "set_visual_range", blockId: row.id, slotId: parent.id, startTokenId: row.tokens[1].id, endTokenId: row.tokens[1].id });
});

// Native-like fake DOM: actual selection reader and snapper operate on a text
// node, while the host preview and the writer's one commit are independently
// controllable promises. Two rects represent a wrapped selection.
function mountedReselect({ waitPreview, waitCommit, waitOpening, writable = true } = {}) {
  const { document: model, row, parent, head } = fixture();
  const events = new Map(), viewEvents = new Map(), calls = [];
  const rect = { left: 30, top: 90, width: 400, height: 40, bottom: 130, right: 430 };
  let holds = 0, notify, currentHead = head, selected, activeElement;
  const doc = {
    defaultView: { innerWidth: 1280, innerHeight: 800, AbortController,
      setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
      addEventListener: (name, fn) => viewEvents.set(name, fn), removeEventListener: name => viewEvents.delete(name) },
    get activeElement() { return activeElement; },
    set activeElement(node) { activeElement = node; },
    createElement: tag => new Node(tag),
    getElementById: () => null,
    getSelection: () => selected,
    addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener: name => events.delete(name),
    createRange() {
      let content = "";
      return { selectNodeContents() {}, setEnd(node, offset) { content = node.textContent.slice(0, offset); },
        cloneContents: () => fragment(content) };
    },
    createTreeWalker() { let done = false; return { nextNode() { if (done) return null; done = true; return text; } }; },
    querySelector(selector) {
      if (selector.includes("[data-rowid=")) return selector.includes(parent.id) ? card : null;
      return root.querySelector(selector) ?? frame.querySelector(selector);
    },
  };
  const fragment = content => ({ textContent: content, querySelectorAll: () => [] });
  class Node {
    constructor(tag, value = "") {
      this.nodeType = tag === "#text" ? 3 : 1;
      this.ownerDocument = doc;
      this.tag = tag; this.attrs = {}; this.children = []; this.style = {}; this.listeners = new Map();
      this.textContent = value; this.hidden = false; this.disabled = false;
    }
    get length() { return this.textContent.length; }
    setAttribute(k, v) { this.attrs[k] = v; }
    getAttribute(k) { return this.attrs[k] ?? null; }
    hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
    removeAttribute(k) { delete this.attrs[k]; }
    append(...nodes) { for (const n of nodes) { n.remove(); this.children.push(n); n.parentElement = this; } }
    remove() { if (this.parentElement) { this.parentElement.children = this.parentElement.children.filter(n => n !== this); this.parentElement = null; } }
    replaceChildren(...nodes) { for (const n of [...this.children]) n.remove(); this.append(...nodes); }
    contains(node) { return node === this || this.children.some(n => n.contains(node)); }
    closest(selector) {
      const m = /^\[([^=\]]+)(?:="([^"]+)")?\]$/u.exec(selector);
      return m && this.hasAttribute(m[1]) && (m[2] === undefined || this.getAttribute(m[1]) === m[2])
        ? this : this.parentElement?.closest(selector) ?? null;
    }
    querySelector(selector) {
      for (const n of this.children) {
        if (n.closest(selector) === n) return n;
        const found = n.querySelector(selector);
        if (found) return found;
      }
      return null;
    }
    focus() { doc.activeElement = this; }
    cloneNode() { return fragment(this.textContent || this.children.map(n => n.textContent).join("")); }
    getBoundingClientRect() { return rect; }
    addEventListener(name, fn) { this.listeners.set(name, fn); }
    click() { this.listeners.get("click")?.(); }
  }
  const root = new Node("main"), frame = new Node("frame"), prose = new Node("div", row.text),
    card = new Node("article"), more = new Node("button"), hover = new Node("button"), right = new Node("div");
  const text = new Node("#text", row.text);
  prose.setAttribute("data-prose", row.id);
  prose.isContentEditable = true;
  prose.append(text);
  right.setAttribute("data-rowid", row.id);
  card.setAttribute("data-slot", parent.id);
  card.setAttribute("data-next-card-payload", parent.payload.payloadId);
  more.setAttribute("data-vmore", parent.id);
  hover.setAttribute("data-reselect", parent.id);
  card.append(more, hover); right.append(card); root.append(prose, right);
  const select = (start, end) => {
    const range = { startContainer: text, endContainer: text, startOffset: start, endOffset: end,
      getBoundingClientRect: () => rect, getClientRects: () => [rect, { ...rect, top: 131, bottom: 171 }],
      cloneRange() { return { ...this }; } };
    selected = { rangeCount: 1, isCollapsed: false, anchorNode: text, anchorOffset: start,
      getRangeAt: () => range, removeAllRanges() { this.rangeCount = 0; this.isCollapsed = true; },
      setBaseAndExtent(a, x, b, y) { range.startContainer = a; range.endContainer = b; range.startOffset = x; range.endOffset = y; } };
    return selected;
  };
  select(0, 1);
  const intentSet = { kind: "reselect_words_visual" }, intentSwap = { kind: "reselect_words_visual" };
  const projection = { rows: [projectReturnCards(row, model.activeDraft.blocks)] };
  const edits = { writable, state: () => ({ ...currentHead, writable: edits.writable }),
    holdBlurRefresh() { holds++; let released = false; return () => { assert.equal(released, false); released = true; holds--; }; },
    settled: async () => { if (waitOpening) await waitOpening; },
    captureReselect: (rowId, slotId) => captureReselectHead(edits.state(), rowId, slotId),
    captureSelection: async target => captureSelection(model, target),
    previewReselect: async (basis, snapshot, signal) => {
      calls.push({ preview: true, basis, snapshot, signal });
      if (waitPreview) await waitPreview;
      return { ok: true, wordCount: 1, set: { ok: true, intent: intentSet, projection }, swap: { ok: true, intent: intentSwap, projection } };
    },
    cancelReselect: basis => calls.push({ cancelled: basis }),
    visual: async (...args) => { calls.push({ args }); if (waitCommit) await waitCommit; return { ok: true }; },
    subscribe(fn) { notify = fn; return () => { notify = null; }; },
  };
  const owner = mountReselect({ root, frame, edits });
  const fire = (name, target, extra = {}) => {
    const e = { target, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...extra };
    events.get(name)?.(e); return e;
  };
  const panel = () => frame.querySelector("[data-z51-reselect-panel]");
  const changeHead = next => { currentHead = { ...currentHead, ...next }; notify?.(); };
  return { owner, root, frame, doc, row, parent, prose, more, hover, edits, calls, fire, panel, select, changeHead,
    intentSet, intentSwap, get holds() { return holds; }, events, viewEvents };
}
const settleUi = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

test("hover entry holds the first press; native pointer review freezes wrapped words and commits once", async t => {
  const previous = globalThis.CSS; globalThis.CSS = { escape: s => s }; t.after(() => { globalThis.CSS = previous; });
  let finishCommit;
  const f = mountedReselect({ waitCommit: new Promise(resolve => { finishCommit = resolve; }) });
  t.after(f.owner.dispose);
  f.fire("pointerdown", f.hover, { isPrimary: true, button: 0, pointerId: 4 });
  assert.equal(f.holds, 1);
  assert.equal(f.fire("click", f.hover).stopped, true);
  await settleUi();
  assert.equal(f.holds, 1);
  assert.equal(f.doc.activeElement, f.prose);
  assert.equal(f.root.hasAttribute("data-z51-reselect-active"), true);
  assert.equal(f.panel().hidden, true);
  assert.match(f.hover.textContent, /Select new words/u);
  f.select(6, 10);
  f.fire("mouseup", f.prose);
  await settleUi();
  assert.equal(f.calls.filter(c => c.preview).length, 1);
  assert.equal(f.calls.filter(c => c.args).length, 0);
  const panel = f.panel(), swap = panel.querySelector("[data-z51-reselect-swap]"), set = panel.querySelector("[data-z51-reselect-set]");
  assert.equal(f.doc.activeElement, swap, "exact-match swap is offered and focused first");
  assert.equal(f.frame.querySelector("[data-z51-reselect-overlay]").children.length, 2);
  assert.equal(panel.getAttribute("role"), "alertdialog");
  assert.equal(panel.querySelector("[data-z51-reselect-title]").textContent, "New range highlighted in the script · 1 word");
  assert.match(panel.querySelector("[data-z51-reselect-message]").textContent, /Swap ranges exchanges only the two placements/u);
  assert.equal(f.hover.getAttribute("aria-pressed"), "true");
  swap.click(); set.click(); swap.click();
  assert.equal(f.calls.filter(c => c.args).length, 1);
  assert.equal(f.calls.find(c => c.args).args[1], f.intentSwap);
  f.fire("keydown", swap, { key: "Escape" });
  assert.ok(f.owner.owns(), "a dispatched edit cannot be cancelled");
  finishCommit(); await settleUi();
  assert.equal(f.owner.owns(), false);
  assert.equal(f.holds, 0);
  assert.equal(f.doc.activeElement, f.hover);
  assert.equal(f.hover.getAttribute("aria-pressed"), "false");
});

test("menu entry uses native keyboard selection, rejects typing and restores the menu opener on Cancel/Escape", async t => {
  const previous = globalThis.CSS; globalThis.CSS = { escape: s => s }; t.after(() => { globalThis.CSS = previous; });
  const f = mountedReselect(); t.after(f.owner.dispose);
  assert.equal(await f.owner.begin(f.row.id, f.parent.id, f.more), true);
  f.select(6, 10);
  assert.equal(f.fire("keydown", f.prose, { key: "ArrowRight", shiftKey: true }).prevented, undefined);
  assert.equal(f.fire("keydown", f.prose, { key: "Backspace" }).prevented, true);
  assert.equal(f.fire("beforeinput", f.prose).prevented, true);
  assert.equal(f.fire("input", f.prose).stopped, true);
  assert.equal(f.fire("compositionstart", f.prose).stopped, true);
  f.fire("selectionchange", f.prose);
  assert.equal(f.panel().hidden, true, "no narration panel while selecting");
  assert.match(f.hover.textContent, /1 word selected/u);
  assert.equal(f.hover.getAttribute("aria-pressed"), "true");
  assert.equal(f.calls.length, 0);
  assert.equal(f.fire("keydown", f.prose, { key: "Enter" }).stopped, true);
  await settleUi();
  f.panel().querySelector("[data-z51-reselect-cancel]").click();
  assert.equal(f.doc.activeElement, f.more);
  assert.equal(f.owner.owns(), false);
  assert.equal(f.holds, 0);
  assert.equal(f.calls.filter(c => c.args).length, 0);
  assert.equal(await f.owner.begin(f.row.id, f.parent.id, f.more), true);
  assert.equal(f.fire("keydown", f.more, { key: "Escape" }).prevented, true);
  assert.equal(f.doc.activeElement, f.more);
  assert.equal(f.holds, 0);
});

test("cancelled or stale async preview cannot reopen review or confirm; read-only never opens", async t => {
  const previous = globalThis.CSS; globalThis.CSS = { escape: s => s }; t.after(() => { globalThis.CSS = previous; });
  for (const cancel of ["escape", "stale", "role"]) {
    let resolve;
    const f = mountedReselect({ waitPreview: new Promise(done => { resolve = done; }) });
    await f.owner.begin(f.row.id, f.parent.id, f.more);
    f.select(6, 10); f.fire("keydown", f.prose, { key: "Enter" }); await settleUi();
    const panel = f.panel(), set = panel.querySelector("[data-z51-reselect-set]");
    assert.equal(set.disabled, true);
    if (cancel === "escape") f.fire("keydown", f.doc.activeElement, { key: "Escape" });
    if (cancel === "stale") f.changeHead({ revision: 5 });
    if (cancel === "role") { f.edits.writable = false; f.changeHead({}); }
    assert.equal(f.calls.find(c => c.preview).signal.aborted, true);
    resolve(); await settleUi(); set.click();
    assert.equal(f.panel(), null);
    assert.equal(f.calls.filter(c => c.args).length, 0);
    assert.equal(f.holds, 0);
    f.owner.dispose();
    assert.equal(f.events.size, 0);
    assert.equal(f.viewEvents.size, 0);
  }
  const viewer = mountedReselect({ writable: false });
  const opening = viewer.owner.begin(viewer.row.id, viewer.parent.id, viewer.more);
  assert.equal(viewer.panel(), null, "read-only cannot even transiently mount a selection panel");
  assert.equal(viewer.holds, 0);
  assert.equal(await opening, false);
  assert.equal(viewer.holds, 0);
  viewer.owner.dispose();
});

test("coverage preview describes compact return and On Camera changes without changing saved row", () => {
  const { document, row } = fixture();
  const before = JSON.stringify(document);
  const impact = reselectImpact(row, document.activeDraft.blocks, { rows: [{ blockId: row.id, cards: [
    { slotId: "oc", kind: "on_camera", startTokenIndex: 0, endTokenIndexExclusive: 3 },
  ] }] });
  assert.match(impact, /return point is removed/u);
  assert.match(impact, /On Camera changes from 0 to 3 spoken words/u);
  assert.equal(JSON.stringify(document), before);
});

test("a mounted card cannot retarget a replacement payload while opening settles", async t => {
  const previous = globalThis.CSS; globalThis.CSS = { escape: s => s }; t.after(() => { globalThis.CSS = previous; });
  let release;
  const f = mountedReselect({ waitOpening: new Promise(resolve => { release = resolve; }) });
  t.after(f.owner.dispose);
  const opening = f.owner.begin(f.row.id, f.parent.id, f.more);
  f.parent.payload.payloadId = "00000000-0000-4000-8000-000000000098";
  release();
  assert.equal(await opening, false);
  assert.equal(f.owner.owns(), false);
  assert.equal(f.holds, 0);
  assert.equal(f.calls.filter(c => c.preview || c.args).length, 0);
});
