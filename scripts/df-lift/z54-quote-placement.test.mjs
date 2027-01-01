import assert from "node:assert/strict";
import { test } from "node:test";
import { captureQuoteTarget, resolveQuoteTarget, quoteIdentity, quoteTargetFromSelection } from "../../packages/project-service-host/browser/next/z54-quote-placement-model.js";

const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const row = { id: id(3), type: "narration", state: "active", text: "First line. Next line!",
  version: 3, primaryVisualSequence: { id: id(4), version: 5, slots: [] },
  tokens: [[0,5],[6,11],[12,16],[17,22]].map(([startOffset,endOffset], i) =>
    ({ id: id(10+i), value: "First line. Next line!".slice(startOffset,endOffset), startOffset, endOffset })) };
const model = { projectId: id(1), id: id(2), activeDraft: { blocks: [row], supportingItems: [] } };
const at = (start,end=start) => ({ rowId: row.id, text: row.text, selection: { start,end } });

test("only exact sentence boundaries (including whitespace) are insertion targets", () => {
  for (const [offset, beforeTokenId] of [[0,id(10)],[11,id(12)],[12,id(12)],[22,null]]) {
    const snapshot = captureQuoteTarget(model, at(offset));
    assert.deepEqual(resolveQuoteTarget(model,snapshot), { kind:"insert", rowId:row.id,
      expectedRowVersion:3, expectedSequenceVersion:5, beforeTokenId });
  }
  for (const offset of [-1,1,5,6,15,16,17,23]) assert.equal(captureQuoteTarget(model,at(offset)),null);
  const direction = globalThis.structuredClone(model);
  direction.activeDraft.blocks[0].tokens[2].spoken = false;
  assert.equal(captureQuoteTarget(direction,at(12)),null);
});

for (const ending of ["…", "—", "…”", "—’", "…]", "—}", "…”)"]) {
  test("ellipsis and em dash sentence boundaries: " + ending, () => {
    const first = "First" + ending, text = first + " Next.";
    const candidate = { ...row, text, tokens: [
      { id: id(10), value: first, startOffset: 0, endOffset: first.length },
      { id: id(11), value: "Next.", startOffset: first.length + 1, endOffset: text.length },
    ] };
    const doc = { ...model, activeDraft: { ...model.activeDraft, blocks: [candidate] } };
    for (const offset of [first.length, first.length + 1]) {
      const target = { rowId: row.id, text, selection: { start: offset, end: offset } };
      assert.deepEqual(resolveQuoteTarget(doc, captureQuoteTarget(doc, target)), {
        kind: "insert", rowId: row.id, expectedRowVersion: 3, expectedSequenceVersion: 5, beforeTokenId: id(11),
      });
    }
    const last = { ...candidate, text: first, tokens: candidate.tokens.slice(0, 1) };
    const lastDoc = { ...doc, activeDraft: { ...doc.activeDraft, blocks: [last] } };
    const end = { rowId: row.id, text: first, selection: { start: first.length, end: first.length } };
    assert.deepEqual(resolveQuoteTarget(lastDoc, captureQuoteTarget(lastDoc, end)), {
      kind: "insert", rowId: row.id, expectedRowVersion: 3, expectedSequenceVersion: 5, beforeTokenId: null,
    });
    assert.equal(captureQuoteTarget(doc, { ...end, text, selection: { start: 2, end: 2 } }), null);
  });
}

test("selected words retain exact spoken identities; stale scope, sequence or token refuses", () => {
  const snapshot = captureQuoteTarget(model, at(1,10));
  assert.deepEqual(resolveQuoteTarget(model,snapshot), { kind:"selected_words", rowId:row.id,
    expectedRowVersion:3, expectedSequenceVersion:5,startTokenId:id(10),endTokenId:id(11) });
  const caret = captureQuoteTarget(model,at(12));
  for (const mutate of [
    m => m.projectId=id(99), m => m.id=id(99), m => m.activeDraft.blocks[0].version++,
    m => m.activeDraft.blocks[0].primaryVisualSequence.version++,
    m => m.activeDraft.blocks[0].primaryVisualSequence.id=id(99),
    m => m.activeDraft.blocks[0].state="excluded", m => m.activeDraft.blocks[0].plainDirection=true,
    m => m.activeDraft.blocks[0].text="Changed", m => m.activeDraft.blocks[0].id=id(99),
  ]) {
    const changed=globalThis.structuredClone(model); mutate(changed);
    assert.equal(resolveQuoteTarget(changed,snapshot),null);
    assert.equal(resolveQuoteTarget(changed,caret),null);
  }
  const changed=globalThis.structuredClone(model);
  changed.activeDraft.blocks[0].tokens[0].id=id(98);
  changed.activeDraft.blocks[0].tokens[2].id=id(99);
  assert.equal(resolveQuoteTarget(changed,snapshot),null);
  assert.equal(resolveQuoteTarget(changed,caret),null);
});

test("gap targets require exact section and adjacent rows", () => {
  const target={kind:"gap",destination:{sectionId:null,afterRowId:row.id,beforeRowId:null}};
  const snapshot=captureQuoteTarget(model,target);
  assert.deepEqual(resolveQuoteTarget(model,snapshot),target);
  const changed=globalThis.structuredClone(model);
  changed.activeDraft.blocks.push({...row,id:id(99)});
  assert.equal(resolveQuoteTarget(changed,snapshot),null);
  assert.equal(captureQuoteTarget(model,{...target,destination:{...target.destination,sectionId:id(99)}}),null);
});

test("card identity excludes preview text and requires exact positive version and UUIDs", () => {
  const card={projectId:id(6),itemId:id(7),sourceId:id(8),itemVersion:2,text:"Preview"};
  assert.deepEqual(quoteIdentity(card),{projectId:id(6),itemId:id(7),sourceId:id(8),itemVersion:2});
  assert.equal(quoteIdentity({...card,itemVersion:0}),null);
  assert.equal(quoteIdentity({...card,sourceId:"foreign"}),null);
});

test("prepared insertion must carry the exact quote provenance immediately before the captured word", async () => {
  const { matchesQuoteDestination } = await import("../../packages/project-service-host/browser/next/z54-quote-placement-model.js");
  const placement=resolveQuoteTarget(model,captureQuoteTarget(model,at(12)));
  const box={researchProjectId:id(6),researchQuoteId:id(7),researchSourceId:id(8),researchQuoteUseId:id(9)};
  const event={quoteBox:box,timing:{start:{anchor:{tokenId:id(20)}},end:{anchor:{tokenId:id(20)}}}};
  const inserted={id:id(20),value:"Quote",researchQuoteProvenance:{researchProjectId:id(6),
    researchQuoteId:id(7),researchSourceId:id(8),useId:id(9)}};
  const prepared={...row,tokens:[...row.tokens.slice(0,2),inserted,...row.tokens.slice(2)]};
  assert.equal(matchesQuoteDestination(model,placement,prepared,event),true);
  assert.equal(matchesQuoteDestination(model,placement,{...row,tokens:[...row.tokens,inserted]},event),false);
  assert.equal(matchesQuoteDestination(model,placement,{...prepared,tokens:prepared.tokens.map(t=>
    t.id===inserted.id?{...t,researchQuoteProvenance:{...inserted.researchQuoteProvenance,useId:id(99)}}:t)},event),false);
  // A valid destination and new provenance alone cannot authorize dropping,
  // replacing or re-identifying existing words outside the inserted range.
  for (const tokens of [prepared.tokens.slice(1),
    prepared.tokens.map(t => t.id === id(10) ? {...t, value:"Changed"} : t),
    prepared.tokens.map(t => t.id === id(10) ? {...t, id:id(99)} : t),
    prepared.tokens.map(t => t.id === id(10) ? {...t, spoken:false} : t)]) {
    assert.equal(matchesQuoteDestination(model,placement,{...prepared,tokens},event),false);
  }
});

test("prepared attachment retains the whole original narration token sequence", async () => {
  const { matchesQuoteDestination } = await import("../../packages/project-service-host/browser/next/z54-quote-placement-model.js");
  const placement = resolveQuoteTarget(model,captureQuoteTarget(model,at(1,10)));
  const event = { timing: { start: { anchor: { tokenId: id(10) } }, end: { anchor: { tokenId: id(11) } } } };
  assert.equal(matchesQuoteDestination(model,placement,row,event),true);
  const changed = {...row,tokens:row.tokens.map(t => t.id === id(12) ? {...t,id:id(99)} : t)};
  assert.equal(matchesQuoteDestination(model,placement,changed,event),false);
});

test("prepared gap placement must split the exact captured adjacency in its original section", async () => {
  const { matchesQuoteDestination } = await import("../../packages/project-service-host/browser/next/z54-quote-placement-model.js");
  const heading = { type: "section", id: id(30) }, second = { ...row, id: id(31) };
  const prior = { ...model, activeDraft: { blocks: [heading, row, second], supportingItems: [] } };
  const placement = { kind: "gap", destination: { sectionId: heading.id, afterRowId: row.id, beforeRowId: second.id } };
  const box = { researchProjectId: id(6), researchQuoteId: id(7), researchSourceId: id(8), researchQuoteUseId: id(9) };
  const event = { quoteBox: box, timing: { start: { anchor: { tokenId: id(20) } }, end: { anchor: { tokenId: id(20) } } } };
  const inserted = { ...row, id: id(32), tokens: [{ id: id(20), value: "Quote", researchQuoteProvenance: {
    researchProjectId: id(6), researchQuoteId: id(7), researchSourceId: id(8), useId: id(9),
  } }] };
  const prepared = blocks => ({ ...prior, activeDraft: { ...prior.activeDraft, blocks } });
  assert.equal(matchesQuoteDestination(prior, placement, inserted, event, prepared([heading, row, inserted, second])), true);
  for (const blocks of [[heading, inserted, row, second], [heading, row, second, inserted],
    [heading, row, { type: "section", id: id(33) }, inserted, second]]) {
    assert.equal(matchesQuoteDestination(prior, placement, inserted, event, prepared(blocks)), false);
  }
});

import { mountQuotePlacement, quoteGapAt, quoteDialogPosition, quoteTargetRects, quoteDestinationText } from "../../packages/project-service-host/browser/next/z54-quote-placement.js";

function domFixture() {
  const rect = { left: 20, top: 80, right: 300, bottom: 100, width: 280, height: 20 };
  const listeners = new Map(), viewListeners = new Map(), frames = new Map();
  let frameId = 0;
  const viewport = { left: 0, top: 20, right: 320, bottom: 220, width: 320, height: 200 };
  let selection = null, current = true, writable = true, currentModel = model, captured = [], writes = [], holds = 0, closed = 0;
  const doc = {
    activeElement: null, getSelection: () => selection,
    addEventListener(k, fn) { listeners.set(k, fn); },
    removeEventListener(k, fn) { if (listeners.get(k) === fn) listeners.delete(k); },
    dispatchEvent() {}, querySelector: () => ({ getBoundingClientRect: () => rect }),
    querySelectorAll(selector) {
      assert.equal(selector, '#next-side-panel [data-fplace], #next-side-panel [data-q30place]:not([aria-disabled="true"])');
      return doc.body.querySelectorAll("[data-q30place]").filter(node => node.getAttribute("aria-disabled") !== "true");
    },
    defaultView: {
      location: { href: "http://localhost/next/" }, CustomEvent: class {},
      addEventListener(k, fn) { viewListeners.set(k, fn); },
      removeEventListener(k) { viewListeners.delete(k); },
      requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
      cancelAnimationFrame(id) { frames.delete(id); },
    },
    createElement(tag) { return new Node(tag); },
    getElementById: id => id === "next-page-scroller" ? scroller : null,
    createTreeWalker(prose) {
      let node = { length: row.text.length, parentElement: prose };
      return { nextNode() { const next = node; node = null; return next; } };
    },
    createRange() {
      let start = 0, end = 0;
      return { selectNodeContents() {}, setStart(_node, offset) { start = offset; }, setEnd(_node, offset) { end = offset; },
        cloneContents: () => fragment(row.text.slice(0, end)),
        getClientRects: () => [{ ...rect, left: rect.left + start * 10, right: rect.left + end * 10, width: (end - start) * 10 }] };
    },
    elementFromPoint: () => null,
  };
  const fragment = text => ({ textContent: text, querySelectorAll: () => [] });
  class Node {
    constructor(tag) { this.tag = tag; this.nodeType = 1; this.attrs = {}; this.dataset = {}; this.style = {}; this.children = []; this.listeners = new Map(); this.ownerDocument = doc; }
    get isConnected() { return this === doc.body || !!this.parentElement?.isConnected; }
    get offsetHeight() { return 100; }
    get offsetWidth() { return 220; }
    setAttribute(k,v) { this.attrs[k] = v; }
    getAttribute(k) { return this.attrs[k] ?? null; }
    removeAttribute(k) { delete this.attrs[k]; }
    append(...nodes) { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(n => n !== this); this.parentElement = null; }
    contains(n) { return n === this || this.children.some(c => c.contains(n)); }
    matches(s) { return s.startsWith("[") ? Object.hasOwn(this.attrs, s.slice(1,-1)) : this.tag === s; }
    closest(s) { return s.split(/, */u).some(part => this.matches(part)) ? this : this.parentElement?.closest(s); }
    querySelectorAll(s) { return this.children.flatMap(n => [...(n.matches(s) ? [n] : []), ...n.querySelectorAll(s)]); }
    querySelector(s) { return this.querySelectorAll(s)[0]; }
    addEventListener(k, fn) { this.listeners.set(k, fn); }
    focus(options) { doc.activeElement = this; this.focusOptions = options; }
    getBoundingClientRect() { return rect; }
    cloneNode() { return fragment(row.text); }
    setPointerCapture(id) { this.capturedPointer = id; }
    releasePointerCapture(id) { assert.equal(this.capturedPointer, id); this.capturedPointer = null; }
  }
  doc.body = new Node("body");
  const scroller = new Node("div"), root = new Node("main"), band = new Node("div"), prose = new Node("p"), cardRoot = new Node("article"), button = new Node("button");
  band.setAttribute("data-rowband", row.id); prose.setAttribute("data-prose", row.id);
  cardRoot.setAttribute("data-z42-card", id(7)); button.setAttribute("data-q30place", "");
  scroller.id = "next-page-scroller";
  scroller.getBoundingClientRect = () => viewport;
  Object.assign(scroller, { clientWidth: viewport.width, clientHeight: viewport.height, scrollHeight: 600, clientTop: 0, clientLeft: 0 });
  let scrollTop = 50;
  Object.defineProperty(scroller, "scrollTop", {
    get: () => scrollTop,
    set(value) {
      const next = Math.max(0, Math.min(value, scroller.scrollHeight - scroller.clientHeight));
      rect.top -= next - scrollTop; rect.bottom -= next - scrollTop;
      scrollTop = next;
    },
  });
  doc.body.append(scroller, cardRoot); scroller.append(root); root.append(band); band.append(prose); cardRoot.append(button);
  const card = { projectId: id(6), itemId: id(7), sourceId: id(8), itemVersion: 1, text: "Preview", speaker: "Speaker" };
  const edits = {
    get writable() { return writable; },
    state: () => ({ document: currentModel }),
    captureQuoteTarget(target) { captured.push(target); return Promise.resolve(captureQuoteTarget(currentModel,target)); },
    holdBlurRefresh() { holds++; return () => { holds--; }; },
    async placeQuote(card, snapshot, opts) { writes.push({ card, snapshot, opts, current: opts.current() }); return { ok: true }; },
  };
  const controller = mountQuotePlacement({root,frame:doc.body,scroller,edits,closeOthers:()=>{closed++;}});
  controller.bind(cardRoot,button,card,"missing",()=>current);
  const fire = (node, type, props = {}) => {
    const event = { target: node, button: 0, pointerId: 1, clientX: 40, clientY: 10,
      defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},stopPropagation(){},stopImmediatePropagation(){},...props };
    (node === doc ? listeners : node === doc.defaultView ? viewListeners : node.listeners).get(type)?.(event);
    return event;
  };
  function choose(start,end=start) {
    const range = { startContainer: prose, endContainer: prose, startOffset:start,endOffset:end,
      getBoundingClientRect: () => rect, getClientRects: () => [rect] };
    selection = { rangeCount:1,isCollapsed:start===end,getRangeAt:()=>range };
    prose.focus(); fire(doc,"selectionchange");
  }
  const tick = async () => { await Promise.resolve(); await Promise.resolve(); };
  const click = async node => { fire(node,"click"); await tick(); };
  return { doc, root, prose, band, scroller, cardRoot, button, card, controller, edits, fire, choose, click, tick, captured, writes,
    moveBand(top) { Object.assign(rect, { top, bottom: top + rect.height }); },
    caretAt(offset) {
      doc.elementFromPoint = () => prose;
      doc.caretRangeFromPoint = () => ({ startContainer: prose, endContainer: prose,
        startOffset: offset, endOffset: offset, getBoundingClientRect: () => rect });
    },
    get queuedFrames() { return [...frames.values()]; },
    stepFrame() { const pending = [...frames]; for (const [id, fn] of pending) if (frames.delete(id)) fn(16); },
    get pendingFrames(){return frames.size;},
    get holds(){return holds;}, get closed(){return closed;}, stale(){current=false;}, readOnly(){writable=false;},
    change(){currentModel=globalThis.structuredClone(model);currentModel.activeDraft.blocks[0].version++;},
    replaceWords(){currentModel=globalThis.structuredClone(model);currentModel.activeDraft.blocks[0].tokens[0].id=id(99);},
    get listeners(){return listeners.size+viewListeners.size;} };
}

test("only quote cards hold the typing refresh when focus enters the side panel", () => {
  const f = domFixture();
  const stash = { closest: selector => selector.includes("#next-side-panel") ? stash : null };
  f.choose(12);
  f.fire(f.doc, "focusout", { target: f.prose, relatedTarget: stash });
  assert.equal(f.holds, 0);
  f.fire(f.doc, "focusout", { target: f.prose, relatedTarget: f.button });
  assert.equal(f.holds, 1);
  f.fire(f.doc, "focusout", { target: f.button, relatedTarget: stash });
  assert.equal(f.holds, 0);
  f.controller.dispose();
});

test("a queued side-panel scroll closes the dialog only if its card moved", async () => {
  const f = domFixture();
  await f.click(f.button);
  const scroll = () => f.fire(f.doc, "scroll", { target: { id: "next-side-panel" } });
  scroll();
  assert.ok(f.doc.body.querySelector("[data-q30dlg]"));
  const rect = f.cardRoot.getBoundingClientRect();
  f.cardRoot.getBoundingClientRect = () => ({ ...rect, top: rect.top - 10 });
  scroll();
  assert.equal(f.doc.body.querySelector("[data-q30dlg]"), undefined);
  f.controller.dispose();
});

test("dialog uses the design heading and destination IDREFs in every target state", async () => {
  for (const [selection, action, destination, description] of [
    [[12], "Insert quote", "Insert quote", /Adds the quote before/u],
    [[2], null, "No place chosen in the script", /caret is inside a sentence/u],
    [null, null, "No place chosen in the script", /Click a sentence boundary/u],
  ]) {
    const f = domFixture();
    if (selection) f.choose(...selection);
    await f.click(f.button);
    const dialog = f.doc.body.querySelector("[data-q30dlg]");
    assert.equal(dialog.getAttribute("role"), "dialog");
    assert.equal(dialog.getAttribute("aria-modal"), "false");
    assert.equal(dialog.getAttribute("aria-label"), null);
    const heading = dialog.querySelector("[data-z54-header]").children[0];
    const desc = dialog.querySelector("[data-z54-destination]");
    assert.equal(heading.tag, "span");
    assert.equal(heading.textContent, "Place in script");
    assert.equal(heading.getAttribute("id"), "q30dlg-h");
    assert.equal(dialog.getAttribute("aria-labelledby"), heading.getAttribute("id"));
    assert.equal(desc.getAttribute("id"), "q30dlg-d");
    assert.equal(dialog.getAttribute("aria-describedby"), desc.getAttribute("id"));
    assert.equal(desc.children[0].tag, "span");
    assert.equal(desc.children[0].textContent, destination);
    assert.match(desc.children[1].textContent, description);
    assert.equal(dialog.querySelector("[data-z54-header]").children[1].textContent, "“Preview” · Speaker");
    const go = dialog.querySelector("[data-q30go]"), cancel = dialog.querySelector("[data-q30cancel]");
    assert.equal(go?.textContent ?? null, action);
    assert.equal(f.doc.activeElement, go ?? cancel);
    assert.deepEqual(f.doc.activeElement.focusOptions, { preventScroll: true });
    assert.equal(f.writes.length, 0);
    await f.click(cancel);
    assert.equal(f.doc.body.querySelector("[data-q30dlg]"), undefined);
    assert.equal(f.doc.activeElement, f.button);
    assert.equal(f.writes.length, 0);
    assert.equal(f.holds, 0);
    f.controller.dispose();
  }
});

test("native caret confirms once, holds blur, then releases the overlay and focus", async () => {
  const f=domFixture(); f.choose(12);
  await f.click(f.button);
  const dialog=f.doc.body.querySelector("[data-q30dlg]"), go=dialog.querySelector("[data-q30go]");
  assert.equal(go.textContent,"Insert quote");
  assert.equal(f.doc.activeElement,go); assert.equal(f.holds,1); assert.equal(f.closed,1);
  assert.ok(f.doc.body.querySelector("[data-z54-caret]"));
  f.fire(go,"click"); f.fire(go,"click"); await f.tick();
  assert.equal(f.writes.length,1); assert.equal(f.writes[0].card,f.card); assert.equal(f.writes[0].snapshot.beforeTokenId,id(12)); assert.equal(f.writes[0].current,true);
  assert.equal(f.holds,0); assert.equal(f.doc.activeElement,f.button); assert.equal(f.controller.owns(),false);
  f.controller.dispose(); assert.equal(f.listeners,0);
});

test("#2476 native range adds the original quote directly once and restores focus", async () => {
  const f = domFixture(); f.choose(1, 10);
  assert.equal(f.button.textContent, "Add to selected words");
  f.fire(f.button, "click"); f.fire(f.button, "click"); await f.tick();
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].card, f.card);
  assert.equal(f.writes[0].snapshot.kind, "selected_words");
  assert.equal(f.writes[0].snapshot.startTokenId, id(10));
  assert.equal(f.writes[0].snapshot.endTokenId, id(11));
  assert.equal(f.writes[0].current, true);
  assert.equal(f.doc.activeElement, f.button);
  assert.equal(f.doc.body.querySelector("[data-q30dlg]"), undefined);
  assert.equal(f.holds, 0);
  f.controller.dispose();
});

test("#2476 direct quote selection rebases unchanged words but refuses a replaced token", async () => {
  const unchanged = domFixture(); unchanged.choose(1, 10); unchanged.change();
  await unchanged.click(unchanged.button);
  assert.equal(unchanged.writes.length, 1);
  assert.equal(unchanged.writes[0].snapshot.rowVersion, row.version + 1);
  assert.equal(unchanged.writes[0].snapshot.startTokenId, id(10));
  unchanged.controller.dispose();

  const changed = domFixture(); changed.choose(1, 10); changed.replaceWords();
  await changed.click(changed.button);
  assert.equal(changed.writes.length, 0);
  assert.equal(changed.doc.body.querySelector("[data-q30dlg]"), undefined);
  assert.equal(changed.button.textContent, "⚠ Words changed");
  assert.match(changed.button.getAttribute("aria-label"), /selected words changed/iu);
  changed.controller.dispose();
});

test("primary pointer press inside dialog retains focus and native action clicks", async () => {
  const f = domFixture();
  for (const action of ["[data-q30cancel]", "[data-q30go]"]) {
    f.choose(12); await f.click(f.button);
    const dlg = f.doc.body.querySelector("[data-q30dlg]");
    const go = dlg.querySelector("[data-q30go]");
    for (const target of [dlg.querySelector("[data-z54-header]").children[0],
      dlg.querySelector("[data-z54-destination]").children[1], dlg.querySelector(action)]) {
      const event = f.fire(f.doc, "pointerdown", { target });
      // Fake events do not propagate or perform browser default focusing.
      // Reproduce the null-relatedTarget blur if the press was not prevented.
      if (!event.defaultPrevented) f.fire(f.doc, "focusout", { target: go, relatedTarget: null });
      assert.equal(f.doc.body.querySelector("[data-q30dlg]"), dlg, "internal primary press must not dismiss");
      assert.equal(event.defaultPrevented, true);
      assert.equal(f.doc.activeElement, go);
      assert.equal(f.holds, 1);
      assert.ok(f.doc.body.querySelector("[data-z54-caret]"));
    }
    await f.click(dlg.querySelector(action));
    assert.equal(f.controller.owns(), false);
    assert.equal(f.holds, 0);
    assert.equal(f.writes.length, action === "[data-q30go]" ? 1 : 0);
  }
  assert.equal(f.writes[0].snapshot.beforeTokenId, id(12));
  f.controller.dispose();
});

test("outside focus and outside pointer press still cancel without writes", async () => {
  for (const leave of ["focusout", "pointerdown", "null-focusout"]) {
    const f = domFixture(); f.choose(12); await f.click(f.button);
    const dlg = f.doc.body.querySelector("[data-q30dlg]");
    const right = f.fire(f.doc, "pointerdown", { target: dlg, button: 2 });
    assert.equal(right.defaultPrevented, false);
    if (leave === "pointerdown") f.fire(f.doc, "pointerdown", { target: f.prose });
    else f.fire(f.doc, "focusout", { target: dlg.querySelector("[data-q30go]"), relatedTarget: leave === "null-focusout" ? null : f.prose });
    assert.equal(f.controller.owns(), false);
    assert.equal(f.writes.length, 0);
    assert.equal(f.holds, 0);
    f.controller.dispose();
  }
});

test("#2476 clicking elsewhere in the script clears selected words; an invalid caret cannot reuse them", async () => {
  const f=domFixture(); f.choose(1,10);
  assert.equal(f.button.textContent, "Add to selected words");
  assert.equal(f.button.dataset.librarySelected, "true", "only a retained target enables the selected placement style");
  f.fire(f.doc,"pointerdown",{target:f.prose}); f.choose(2);
  assert.equal(f.button.textContent, "Place in script…");
  assert.equal(f.button.dataset.librarySelected, undefined, "clearing the selection restores ordinary card styling");
  await f.click(f.button);
  assert.equal(f.doc.body.querySelector("[data-q30go]"),undefined);
  assert.equal(f.doc.body.querySelector("[data-q30cancel]").textContent,"Close");
  assert.equal(f.writes.length,0);
  f.fire(f.doc,"keydown",{key:"Escape"}); assert.equal(f.holds,0);
  f.controller.dispose();
});

test("stale role, card and row invalidate the exact confirmation; disposal cancels pending capture", async () => {
  for (const change of ["stale","readOnly","change"]) {
    const f=domFixture(); f.choose(12); await f.click(f.button);
    const go=f.doc.body.querySelector("[data-q30go]"); f[change](); await f.click(go);
    assert.equal(f.writes.length,0); assert.equal(f.holds,0); f.controller.dispose();
  }
  const f=domFixture(); f.choose(12); f.fire(f.button,"click"); f.controller.dispose(); await f.tick();
  assert.equal(f.doc.body.querySelector("[data-q30dlg]"),undefined); assert.equal(f.holds,0);
});

test("drag requires a matching preview and release; pointercancel and unmatched drop do not write", async () => {
  for (const end of ["pointercancel","unmatched","pointerup"]) {
    const f=domFixture();
    f.fire(f.cardRoot,"pointerdown");
    f.fire(f.cardRoot,"pointermove",{clientY:100});
    assert.ok(f.doc.body.querySelector("[data-z54-gap]"));
    f.fire(f.cardRoot,end==="unmatched"?"pointerup":end,{clientY:end==="unmatched"?10:100});
    await f.tick();
    assert.equal(f.writes.length,end==="pointerup"?1:0);
    if (end==="pointerup") assert.equal(f.writes[0].snapshot.destination.afterRowId,row.id);
    assert.equal(f.holds,0); assert.equal(f.doc.body.querySelector("[data-z54-gap]"),undefined);
    f.controller.dispose();
  }
});

test("script scroll during drag updates stationary pointer to exact new gap", async () => {
  const f = domFixture();
  f.fire(f.cardRoot, "pointerdown");
  f.fire(f.cardRoot, "pointermove", { clientY: 100 });
  assert.ok(f.doc.body.querySelector("[data-z54-gap]"));
  assert.equal(quoteGapAt(f.root, model.activeDraft.blocks, 40, 100).target.destination.afterRowId, row.id);
  f.scroller.scrollTop -= 20;
  f.fire(f.doc, "scroll", { target: f.scroller });
  assert.equal(f.controller.owns(), true, "script scroll must preserve active drag");
  assert.equal(f.holds, 1);
  assert.equal(f.cardRoot.capturedPointer, 1);
  assert.ok(f.doc.body.querySelector("[data-z54-gap]"));
  f.fire(f.cardRoot, "pointerup", { clientY: 100 });
  await f.tick();
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.writes[0].snapshot.destination, { sectionId: null, afterRowId: null, beforeRowId: row.id });
  assert.equal(f.holds, 0);
  f.controller.dispose();
});


const dragMove = (f, clientY, clientX = 40) => {
  f.fire(f.cardRoot, "pointerdown");
  f.fire(f.cardRoot, "pointermove", { clientX, clientY });
};
const scriptScroll = f => f.fire(f.doc, "scroll", { target: f.scroller });
const assertCleanDrag = f => {
  assert.equal(f.controller.owns(), false);
  assert.equal(f.holds, 0);
  assert.equal(f.pendingFrames, 0);
  assert.equal(f.cardRoot.capturedPointer, null);
  for (const attr of ["data-z54-gap", "data-z54-ghost", "data-z54-caret", "data-z54-range", "data-z54-tag", "data-z54-dragging"])
    assert.equal(f.doc.body.querySelector("[" + attr + "]"), undefined, attr);
};

test("scroll clears invalid previews and can recover without a pointermove", async () => {
  const f = domFixture();
  dragMove(f, 100);
  f.scroller.scrollTop += 70; scriptScroll(f);
  assert.equal(f.doc.body.querySelector("[data-z54-gap]"), undefined);
  assert.match(f.doc.body.querySelector("[data-z54-ghost]").children[0].textContent, /Choose/u);
  assert.equal(f.controller.owns(), true);
  f.scroller.scrollTop -= 90; scriptScroll(f);
  assert.ok(f.doc.body.querySelector("[data-z54-gap]"));
  assert.equal(f.doc.body.querySelector("[data-z54-gap]").style.top, "100px");
  f.fire(f.cardRoot, "pointerup", { clientY: 100 }); await f.tick();
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].snapshot.destination.beforeRowId, row.id);
  assertCleanDrag(f);
  f.controller.dispose();
});

test("clipped gaps, pointer outside script and obscuring chrome cannot be drop destinations", async () => {
  for (const [top, y, x, obscured] of [[-10, 19, 40, false], [222, 215, 40, false], [80, 100, 321, false], [80, 100, 40, true]]) {
    const f = domFixture(); f.moveBand(top);
    if (obscured) f.doc.elementFromPoint = () => f.cardRoot;
    dragMove(f, y, x);
    assert.equal(f.doc.body.querySelector("[data-z54-gap]"), undefined);
    assert.equal(f.controller.owns(), true);
    f.fire(f.cardRoot, "pointerup", { clientY: y, clientX: x });
    await f.tick(); assert.equal(f.writes.length, 0); assertCleanDrag(f); f.controller.dispose();
  }
});

test("a newly valid or changed gap before scroll delivery cannot be dropped unpreviewed", async () => {
  for (const initiallyValid of [true, false]) {
    const f = domFixture(); if (!initiallyValid) f.moveBand(140);
    dragMove(f, 100);
    assert.equal(!!f.doc.body.querySelector("[data-z54-gap]"), initiallyValid);
    f.moveBand(100); // layout changed but its scroll event has not arrived
    f.fire(f.cardRoot, "pointerup", { clientY: 100 });
    await f.tick(); assert.equal(f.writes.length, 0); assertCleanDrag(f); f.controller.dispose();
  }
});

test("caret preview refresh uses the latest exact token boundary, invalid interiors and stale versions fail closed", async () => {
  for (const mode of ["updated", "invalid", "stale"]) {
    const f = domFixture(); f.caretAt(12); dragMove(f, 90, 140);
    assert.ok(f.doc.body.querySelector("[data-z54-caret]"));
    if (mode === "stale") f.change();
    else {
      f.caretAt(mode === "updated" ? 22 : 15);
      f.scroller.scrollTop += 5; scriptScroll(f);
      assert.equal(!!f.doc.body.querySelector("[data-z54-caret]"), mode === "updated");
      assert.equal(f.doc.body.querySelector("[data-z54-gap]"), undefined, "invalid interiors must not fall back to a gap");
    }
    f.fire(f.cardRoot, "pointerup", { clientX: 140, clientY: 90 });
    await f.tick();
    assert.equal(f.writes.length, mode === "updated" ? 1 : 0);
    if (mode === "updated") assert.equal(f.writes[0].snapshot.beforeTokenId, null);
    assertCleanDrag(f); f.controller.dispose();
  }
});

test("selected words clipped above the viewport cannot be dropped even within hit padding", async () => {
  const f = domFixture(); f.choose(1, 10); await f.tick();
  dragMove(f, 90); await f.tick();
  f.fire(f.cardRoot, "pointermove", { clientY: 90, clientX: 50 });
  assert.ok(f.doc.body.querySelector("[data-z54-range]"));
  f.moveBand(-1); scriptScroll(f);
  f.fire(f.cardRoot, "pointermove", { clientY: 20, clientX: 50 });
  assert.equal(f.doc.body.querySelector("[data-z54-range]"), undefined);
  f.fire(f.cardRoot, "pointerup", { clientY: 20, clientX: 50 });
  await f.tick(); assert.equal(f.writes.length, 0); assertCleanDrag(f); f.controller.dispose();
});

test("edge frames scroll in both directions, refresh preview, clamp at bounds and stop outside", async () => {
  const f = domFixture(); f.moveBand(229);
  dragMove(f, 215);
  assert.equal(f.doc.body.querySelector("[data-z54-gap]"), undefined);
  assert.equal(f.pendingFrames, 1);
  f.stepFrame();
  assert.ok(f.scroller.scrollTop > 50 && f.scroller.scrollTop <= 68);
  assert.ok(f.doc.body.querySelector("[data-z54-gap]"), "frame alone paints the newly visible gap");
  assert.equal(f.pendingFrames, 1);
  scriptScroll(f); scriptScroll(f);
  assert.equal(f.pendingFrames, 1, "scroll events cannot stack edge loops");
  f.fire(f.cardRoot, "pointermove", { clientY: 100 });
  assert.equal(f.pendingFrames, 0);
  f.fire(f.cardRoot, "pointermove", { clientY: 25 });
  const before = f.scroller.scrollTop;
  f.stepFrame(); assert.ok(f.scroller.scrollTop < before);
  f.scroller.scrollTop = 2; f.stepFrame();
  assert.equal(f.scroller.scrollTop, 0); assert.equal(f.pendingFrames, 0);
  f.fire(f.cardRoot, "pointermove", { clientY: 215 });
  f.scroller.scrollTop = 398; f.stepFrame();
  assert.equal(f.scroller.scrollTop, 400); assert.equal(f.pendingFrames, 0);
  f.scroller.scrollTop = 200; scriptScroll(f);
  assert.equal(f.pendingFrames, 1);
  f.fire(f.cardRoot, "pointermove", { clientY: 215, clientX: 321 });
  assert.equal(f.pendingFrames, 0);
  f.stepFrame(); assert.equal(f.scroller.scrollTop, 200);
  f.fire(f.cardRoot, "pointercancel"); assertCleanDrag(f); f.controller.dispose();
});

test("successful edge drop cancels its frame before releasing capture", async () => {
  const f = domFixture(); f.moveBand(229);
  dragMove(f, 215); f.stepFrame();
  assert.ok(f.doc.body.querySelector("[data-z54-gap]"));
  assert.equal(f.pendingFrames, 1);
  const late = f.queuedFrames[0], scroll = f.scroller.scrollTop;
  f.fire(f.cardRoot, "pointerup", { clientY: 215 }); await f.tick();
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].snapshot.destination.beforeRowId, row.id);
  assertCleanDrag(f); late(); assert.equal(f.scroller.scrollTop, scroll);
  assertCleanDrag(f); f.controller.dispose();
});

test("cancel, blur, unrelated scroll, stale current and disposal release capture, cues, frame and lease", async () => {
  const cases = [
    f => f.fire(f.cardRoot, "pointercancel"),
    f => f.fire(f.cardRoot, "lostpointercapture"),
    f => f.fire(f.doc, "keydown", { key: "Escape" }),
    f => f.fire(f.doc.defaultView, "blur"),
    f => f.fire(f.doc, "scroll", { target: { id: "next-side-panel" } }),
    f => { f.stale(); scriptScroll(f); },
    f => { f.readOnly(); f.stepFrame(); },
    f => { f.scroller.remove(); f.stepFrame(); },
    f => f.controller.dispose(),
  ];
  for (const cancel of cases) {
    const f = domFixture(); dragMove(f, 215);
    assert.equal(f.pendingFrames, 1);
    // Unrelated pointer cancellation must not steal the active pointer.
    f.fire(f.cardRoot, "pointercancel", { pointerId: 2 });
    assert.equal(f.controller.owns(), true);
    const late = f.queuedFrames[0], scroll = f.scroller.scrollTop;
    cancel(f); await f.tick(); assertCleanDrag(f);
    late(); f.stepFrame(); assert.equal(f.scroller.scrollTop, scroll);
    assertCleanDrag(f); assert.equal(f.writes.length, 0); f.controller.dispose();
  }
});

test("nonmoving gesture and active dialog still cancel on script scroll", async () => {
  const f = domFixture();
  f.fire(f.cardRoot, "pointerdown"); scriptScroll(f); assertCleanDrag(f);
  f.choose(12); await f.click(f.button);
  assert.ok(f.doc.body.querySelector("[data-q30dlg]"));
  scriptScroll(f); assert.equal(f.doc.body.querySelector("[data-q30dlg]"), undefined);
  assert.equal(f.holds, 0); assert.equal(f.writes.length, 0); f.controller.dispose();
});

test("dialog positions below the card when possible, beside when constrained", () => {
  assert.deepEqual(quoteDialogPosition({top:100,bottom:150},{top:0,bottom:700,left:900,right:1250,width:350},{top:0,bottom:800,left:0},100),
    {width:334,left:908,top:158});
  assert.equal(quoteDialogPosition({top:90,bottom:190},{top:0,bottom:250,left:700,right:1000,width:300},{top:0,bottom:250,left:0},150).left,408);
  const f=domFixture(); assert.equal(quoteGapAt(f.root,model.activeDraft.blocks,40,100).target.destination.afterRowId,row.id); f.controller.dispose();
});

test("cue geometry follows exact committed whole words and normalized sentence boundary", () => {
  const f = domFixture();
  const selected = captureQuoteTarget(model, at(1, 10));
  assert.deepEqual(quoteTargetRects(f.prose, row, selected), [
    { left: 20, right: 130, top: 80, bottom: 100, width: 110, height: 20 },
  ]);
  const before = captureQuoteTarget(model, at(11));
  assert.deepEqual(quoteTargetRects(f.prose, row, before), [
    { left: 140, right: 140, top: 80, bottom: 100, width: 0, height: 20 },
  ]);
  f.controller.dispose();
});

test("confirmation describes the exact committed destination without internal identifiers", () => {
  assert.equal(quoteDestinationText(row, captureQuoteTarget(model, at(11))), "before “Next line!…”");
  assert.equal(quoteDestinationText(row, captureQuoteTarget(model, at(22))), "at the end of “First line. Next…”");
  assert.equal(quoteDestinationText(row, captureQuoteTarget(model, at(1, 10))), "on “First line.” (2 words)");
});

test("#2249 menu picker freezes exact selected words, never re-captures a different caret", async () => {
  const { captureSelection } = await import("../../packages/project-service-host/browser/next/z51-selection-model.js");
  const { beginVisualPicker, currentVisualPicker, cancelVisualPicker } =
    await import("../../packages/project-service-host/browser/next/z51-library-picker.js");
  let doc = structuredClone(model);
  const edits = { writable: true, state: () => ({ document: doc }) };
  const document = { defaultView: { location: { href: "http://localhost/next/" }, CustomEvent: class {} },
    dispatchEvent() {}, querySelector() { return { getBoundingClientRect: () => ({ left: 10, top: 20 }) }; } };
  const ctx = { edits, document, savedProject: {} };
  const selected = captureSelection(doc, at(1,10));
  assert.ok(selected);
  assert.equal(beginVisualPicker(ctx, "quote", row.id, { ...selected, startTokenId: id(99) }), false);
  assert.equal(beginVisualPicker(ctx, "quote", row.id, captureSelection(doc, at(12))), false);
  assert.equal(beginVisualPicker(ctx, "quote", id(99), selected), false);
  assert.equal(beginVisualPicker(ctx, "quote", row.id, selected), true);
  const pick = currentVisualPicker(edits);
  assert.deepEqual(pick.target, quoteTargetFromSelection(doc, selected));
  assert.deepEqual(resolveQuoteTarget(doc, pick.target), {
    kind: "selected_words", rowId: row.id, expectedRowVersion: 3, expectedSequenceVersion: 5,
    startTokenId: id(10), endTokenId: id(11),
  });
  doc.activeDraft.blocks[0].version++;
  assert.equal(quoteTargetFromSelection(doc, selected), null);
  assert.equal(resolveQuoteTarget(doc, pick.target), null);
  assert.equal(currentVisualPicker(edits), pick, "stale intent must not silently fall back to the latest caret");
  cancelVisualPicker(edits, document);
  assert.equal(currentVisualPicker(edits), null);
  doc = structuredClone(model);
  assert.equal(beginVisualPicker(ctx, "quote", row.id, selected), true);
  edits.writable = false;
  assert.equal(currentVisualPicker(edits), null);
  assert.equal(beginVisualPicker(ctx, "quote", row.id, selected), false);
  edits.writable = true;
  assert.equal(currentVisualPicker(edits), null);
});

test("#2249 the real placement controller confirms only the menu picker anchors or refuses a stale picker", async () => {
  const { captureSelection } = await import("../../packages/project-service-host/browser/next/z51-selection-model.js");
  const { beginVisualPicker, currentVisualPicker, cancelVisualPicker } = await import("../../packages/project-service-host/browser/next/z51-library-picker.js");
  for (const scenario of ["attach", "cancel", "stale", "cancel-before-confirm", "role-revoked"]) {
    const f = domFixture();
    const ctx = { edits: f.edits, document: f.doc, savedProject: {} };
    assert.equal(beginVisualPicker(ctx, "quote", row.id, captureSelection(model, at(1,10))), true);
    const pick = currentVisualPicker(f.edits);
    f.choose(12);
    if (scenario === "stale") f.change();
    f.fire(f.button, "pointerdown");
    await f.click(f.button);
    const dialog = f.doc.body.querySelector("[data-q30dlg]");
    const go = dialog.querySelector("[data-q30go]");
    if (scenario === "stale") {
      assert.equal(go, undefined);
      assert.match(dialog.querySelector("[data-z54-destination]").children[1].textContent, /selected words changed/u);
    } else {
      assert.equal(go.textContent, "Attach quote");
    }
    if (scenario === "cancel-before-confirm") cancelVisualPicker(f.edits, f.doc);
    if (scenario === "role-revoked") f.readOnly();
    await f.click(["attach", "cancel-before-confirm", "role-revoked"].includes(scenario) ? go : dialog.querySelector("[data-q30cancel]"));
    assert.equal(f.writes.length, scenario === "attach" ? 1 : 0);
    if (scenario === "attach") {
      assert.deepEqual(f.writes[0].snapshot, pick.target);
      assert.equal(f.writes[0].current, true);
    }
    assert.equal(currentVisualPicker(f.edits), null);
    assert.equal(f.holds, 0);
    f.controller.dispose();
  }
});

test("#2249 dismissing or refusing a confirmation keeps the picker's words; cancelling or a committed placement lets them go", async () => {
  const { captureSelection } = await import("../../packages/project-service-host/browser/next/z51-selection-model.js");
  const { beginVisualPicker, currentVisualPicker } = await import("../../packages/project-service-host/browser/next/z51-library-picker.js");
  const go = f => f.click(f.doc.body.querySelector("[data-q30go]"));
  const answer = result => f => { f.edits.placeQuote = async () => result; return go(f); };
  const keeps = [
    f => f.fire(f.doc, "pointerdown", { target: f.prose }),
    f => f.fire(f.doc.defaultView, "blur"),
    f => scriptScroll(f),
    f => f.controller.close(false),
    answer({ ok: false }),
  ];
  const releases = [
    f => f.fire(f.doc, "keydown", { key: "Escape" }),
    f => f.click(f.doc.body.querySelector("[data-q30cancel]")),
    answer({ ok: true }),
    // Saved in this page, but the host has not answered yet: placing again would duplicate it.
    answer({ ok: false, committed: true }),
  ];
  for (const leave of [...keeps, ...releases]) {
    const f = domFixture();
    assert.equal(beginVisualPicker({ edits: f.edits, document: f.doc, savedProject: {} }, "quote", row.id,
      captureSelection(model, at(1, 10))), true);
    const pick = currentVisualPicker(f.edits);
    f.choose(12); // the caret is now at another place
    await f.click(f.button);
    await leave(f); await f.tick();
    assert.equal(f.doc.body.querySelector("[data-q30dlg]"), undefined);
    assert.equal(f.holds, 0);
    assert.equal(currentVisualPicker(f.edits), keeps.includes(leave) ? pick : null);
    await f.click(f.button);
    assert.equal(f.doc.body.querySelector("[data-q30go]").textContent, keeps.includes(leave) ? "Attach quote" : "Insert quote");
    f.controller.dispose();
  }
});
