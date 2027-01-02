/* global structuredClone, setImmediate */
// #2461: a placed Quote Box opens its own fields, and a graphic without fields says so.
import assert from "node:assert/strict";
import { test } from "node:test";
import { savedGraphics } from "../../packages/project-service-host/browser/next/z33-graphics-data.js";
import { createGraphicCard, graphicTemplate } from "../../packages/project-service-host/browser/next/z33-graphics.js";
import { mountQuoteBoxes } from "../../packages/project-service-host/browser/next/z33-quote-box.js";
import { quoteBoxBasis, quoteBoxRequest, quotePageTarget } from "../../packages/project-service-host/browser/next/z33-quote-box-action.js";
import { mountPageCapture, openPageFraming } from "../../packages/project-service-host/browser/next/z32-page-capture.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

const PROJECT = "11111111-2222-4333-8444-555555555555";
const box = { researchQuoteId: "quote", displayText: "The harbor closed.", speakerName: "Maya Chen", speakerTitle: "Harbor master",
  citationText: "The Harbor Ledger, 1931.", italicSpan: { start: 0, end: 17 }, templateRevision: "sha256:pin", backgroundPayloadId: "still" };
const graphic = payloadId => ({ kind: "visual", pictureKind: "graphic", payloadId, source: { kind: "graphic_revision", graphicId: "g", revisionId: "r" } });
const timing = { kind: "timed", start: { kind: "word", anchor: { blockId: "row", tokenId: "word" } } };
function script(change = () => {}) {
  const saved = { id: "document", projectId: PROJECT, rowEditRevision: 7, activeDraft: { id: "draft", blocks: [{ id: "row", type: "narration", state: "active",
    version: 3, text: "Saved words", tokens: [{ id: "word", value: "Saved", startOffset: 0, endOffset: 5 }],
    overlayEvents: [{ id: "quote-event", version: 2, payload: graphic("quote-payload"), timing, quoteBox: structuredClone(box) },
      { id: "plain-event", version: 1, payload: graphic("plain-payload"), timing }] }] } };
  change(saved.activeDraft.blocks[0]);
  return saved;
}
const pageSource = { kind: "research_page_revision", pageId: "page", captureId: "capture", revision: 1,
  revisionHash: "sha256:revision", rasterDigest: "sha256:raster" };
const pageSlot = (id, payloadId, source = pageSource) => ({ kind: "content", id, relation: { kind: "base" },
  payload: { kind: "visual", payloadId, pictureKind: "capture", source: structuredClone(source) } });
function pagesBehindQuote(row) {
  row.primaryVisualSequence = { slots: [pageSlot("other-slot", "other"), pageSlot("background-slot", "still")] };
}
test("framing targets only the quote's exact saved page, in its own active row", () => {
  const target = doc => quotePageTarget(doc, "row", "quote-event");
  const saved = script(pagesBehindQuote);
  assert.deepEqual(target(saved), { rowId: "row", occurrenceId: "background-slot", payloadId: "still",
    pin: JSON.stringify(["capture", "sha256:revision", "sha256:raster"]) });
  const local = script(row => {
    pagesBehindQuote(row);
    row.primaryVisualSequence.slots[1].payload.source = { kind: "capture_revision", captureId: "local",
      revisionId: "local-revision", identity: { rasterDigest: "sha256:local" } };
  });
  assert.deepEqual(target(local), { rowId: "row", occurrenceId: "background-slot", payloadId: "still",
    pin: JSON.stringify(["local", "local-revision", "sha256:local"]) });
  for (const change of [
    row => { row.primaryVisualSequence.slots.pop(); },
    row => { row.primaryVisualSequence.slots.push(pageSlot("duplicate", "still")); },
    row => { row.primaryVisualSequence.slots[1].payload.pictureKind = "image"; },
    row => { row.primaryVisualSequence.slots[1].payload.source = { kind: "url", url: "https://example.org" }; },
    row => { row.primaryVisualSequence.slots[1].payload.source = { kind: "capture_revision", revisionId: "missing" }; },
    row => { row.primaryVisualSequence.slots[1].kind = "return"; },
    row => { row.state = "stashed"; },
    row => { row.overlayEvents.shift(); },
  ]) assert.equal(target(script(row => { pagesBehindQuote(row); change(row); })), null);
  assert.equal(quotePageTarget(saved, "another-row", "quote-event"), null);
});

const intent = (document, field, value, was = box[field]) => ({ basis: quoteBoxBasis(document, "row", "quote-event"), field, was, value });

test("one field of the placed box is asked for with the row's and box's present versions", () => {
  const saved = script();
  for (const [field, value] of [["displayText", "Closed."], ["speakerName", ""], ["speakerTitle", "Pilot"], ["citationText", "Ledger, 1931."]]) {
    assert.deepEqual(quoteBoxRequest(saved, intent(saved, field, value)), { rowId: "row", expectedRowVersion: 3,
      overlayId: "quote-event", expectedOverlayVersion: 2, edit: { [field]: value } });
  }
  // Words typed in the row since, or another field changed, don't stop it.
  const typed = script(row => { row.version = 9; row.overlayEvents[0].version = 5; row.overlayEvents[0].quoteBox.speakerName = "M. Chen"; });
  assert.deepEqual(quoteBoxRequest(typed, intent(saved, "displayText", "Closed.")), { rowId: "row", expectedRowVersion: 9,
    overlayId: "quote-event", expectedOverlayVersion: 5, edit: { displayText: "Closed." } });
});

test("a changed field, another draft, an empty quote, no change and a graphic without fields ask for nothing", () => {
  const saved = script(), ask = (document, asked) => quoteBoxRequest(document, asked);
  assert.equal(ask(script(row => { row.overlayEvents[0].quoteBox.displayText = "Theirs."; }), intent(saved, "displayText", "Mine.")), null);
  assert.equal(ask({ ...saved, activeDraft: { ...saved.activeDraft, id: "other" } }, intent(saved, "displayText", "Mine.")), null);
  assert.equal(ask({ ...saved, projectId: "other" }, intent(saved, "displayText", "Mine.")), null);
  assert.equal(ask(script(row => { row.state = "stashed"; }), intent(saved, "displayText", "Mine.")), null);
  assert.equal(ask(script(row => { row.overlayEvents.shift(); }), intent(saved, "displayText", "Mine.")), null);
  assert.equal(ask(saved, intent(saved, "displayText", "  ")), null);
  assert.equal(ask(saved, intent(saved, "speakerName", box.speakerName)), null);
  assert.equal(ask(saved, intent(saved, "citationText", box.citationText + " ")), null, "the saved citation is trimmed");
  assert.equal(ask(saved, intent(saved, "templateRevision", "other")), null, "the template is pinned");
  assert.equal(quoteBoxBasis(saved, "row", "plain-event"), null);
});

function writer(answer) {
  const calls = [];
  let revision = 4;
  const w = createScriptWriter({ projectId: PROJECT, head: { document: script(), revision, digest: "sha256:" + "0".repeat(64) }, headers: {},
    newId: (() => { let n = 0; return () => "id-" + ++n; })(), scheduleRetry: () => 1, cancelRetry: () => {},
    request: async (path, init) => {
      const body = JSON.parse(init.body);
      calls.push({ path, body });
      if (init.method === "POST") return answer(body);
      return { ok: true, json: async () => ({ revision: ++revision, digest: "sha256:" + "1".repeat(64) }) };
    } });
  return { w, calls };
}
const applied = body => {
  const document = structuredClone(body.document), event = document.activeDraft.blocks[0].overlayEvents[0];
  Object.assign(event.quoteBox, body.edit);
  event.version++;
  document.rowEditRevision++;
  return { ok: true, json: async () => ({ ok: true, document }) };
};
const action = (w, field, value) => ({ kind: "quote_box_action", intent: intent(w.read().document, field, value) });

test("a field saves once through the host's quote box route, with one Undo", async () => {
  const { w, calls } = writer(applied), before = w.read().document;
  const result = await w.visual("row", action(w, "speakerName", "M. Chen"), "Edit quote box speaker name", { selector: "card" });
  assert.equal(result.ok, true);
  assert.deepEqual(calls.map(call => call.path), ["/authoring/research-quote-box-edit", `/authoring/projects/${PROJECT}/document`]);
  assert.deepEqual(calls[0].body, { document: before, expectedDocumentRevision: 7, rowId: "row", expectedRowVersion: 3,
    overlayId: "quote-event", expectedOverlayVersion: 2, edit: { speakerName: "M. Chen" } });
  assert.equal(calls[1].body.document.activeDraft.blocks[0].overlayEvents[0].quoteBox.speakerName, "M. Chen");
  assert.deepEqual(w.read().undo.map(entry => entry.label), ["Edit quote box speaker name"]);
  await w.undo(); await w.settled();
  assert.deepEqual(calls.at(-1).body.document, before);
});

test("a refused, foreign or stale quote box edit leaves the script as it is, in plain words", async () => {
  for (const [answer, message] of [
    [async () => ({ ok: false, status: 409, json: async () => ({ error: "quote_box_changed" }) }), "This quote box changed. Open it again."],
    [async () => ({ ok: false, status: 403, json: async () => ({ error: "action_not_allowed" }) }), "This quote box could not be saved."],
    [body => ({ ok: true, json: async () => ({ ok: true, document: { ...body.document, id: "other" } }) }), "This quote box could not be saved."],
    [body => ({ ok: true, json: async () => ({ ok: true, document: body.document }) }), "This quote box could not be saved."],
  ]) {
    const { w, calls } = writer(answer), before = w.read().document;
    const result = await w.visual("row", action(w, "displayText", "Closed."), "Edit quote box display text", null);
    assert.deepEqual([result.ok, result.message], [false, message]);
    assert.equal(calls.length, 1);
    assert.deepEqual(w.read().document, before);
    assert.deepEqual(w.read().undo, []);
  }
  const { w, calls } = writer(applied);
  const stale = { kind: "quote_box_action", intent: { ...intent(script(), "displayText", "Closed."), was: "Something else" } };
  assert.equal((await w.visual("row", stale, "Edit quote box display text", null)).message, "This quote box changed. Open it again.");
  assert.equal((await w.visual("other-row", action(w, "displayText", "Closed."), "Edit quote box display text", null)).ok, false);
  assert.equal(calls.length, 0);
});

// Just enough of a page for delegated events, focus and moving nodes between redraws.
let page;
class Node {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.style = {}; this.ownerDocument = page; this.listeners = {}; this.value = ""; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return name in this.attrs; }
  removeAttribute(name) { delete this.attrs[name]; }
  append(...nodes) { for (const node of nodes) { const child = typeof node === "string" ? Object.assign(new Node("#text"), { text: node }) : node; child.parent?.drop(child); child.parent = this; this.children.push(child); } }
  replaceChildren(...nodes) { for (const child of [...this.children]) this.drop(child); this.append(...nodes); }
  drop(child) { this.children = this.children.filter(node => node !== child); child.parent = undefined; }
  remove() {
    const active = page.activeElement;
    if (active && this.contains(active)) {
      page.activeElement = page.body;
      // Chrome tells a focused, changed field that it lost focus when its node goes.
      active.fire("focusout");
    }
    this.parent?.drop(this);
  }
  contains(node) { for (; node; node = node.parent) if (node === this) return true; return false; }
  get isConnected() { return page.body.contains(this); }
  get textContent() { return this.text ?? this.children.map(child => child.textContent).join(""); }
  set textContent(text) { this.children = []; if (text) this.append(text); }
  matches(selector) { return selector.split(",").some(one => /^\w+$/u.test(one) ? this.tag === one
    : [...one.matchAll(/\[([\w-]+)(?:="?([^"\]]*)"?)?\]/gu)].every(([, name, value]) => value === undefined ? this.hasAttribute(name) : this.getAttribute(name) === value)); }
  closest(selector) { for (let node = this; node; node = node.parent) if (node.matches?.(selector)) return node; return null; }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.attrs && child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(name, listener) { (this.listeners[name] ??= []).push(listener); }
  removeEventListener(name, listener) { this.listeners[name] = (this.listeners[name] ?? []).filter(one => one !== listener); }
  fire(type, more = {}) {
    const event = { type, target: this, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...more };
    for (let node = this; node && !event.stopped; node = node.parent) for (const listener of node.listeners[type] ?? []) listener(event);
    return event;
  }
  focus() { const left = page.activeElement; if (left === this) return; page.activeElement = this; left?.fire?.("focusout", { relatedTarget: this }); }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
}
function studio({ role = "editor", save, withPages = false, projectPage } = {}) {
  page = { createElement: tag => new Node(tag), createElementNS: (_, tag) => new Node(tag), createTextNode: text => Object.assign(new Node("#text"), { text }), defaultView: { AbortController: globalThis.AbortController } };
  page.body = new Node("body");
  page.activeElement = page.body;
  let state = script(withPages ? pagesBehindQuote : undefined), session, disposals, root, held = 0;
  const kept = [], sent = [], measured = [], requested = [], watchers = new Set();
  const edits = { writable: role === "editor", article: null,
    beginArticle() { if (!this.writable || this.article) return null; return this.article = {}; },
    endArticle(token) { if (this.article === token) this.article = null; },
    async articlePresentation(card) { requested.push(card.payloadId); return projectPage ? await projectPage() : null; },
    state: () => ({ document: state }), retain: text => kept.push(text),
    holdBlurRefresh() { held++; return async () => { held--; }; },
    subscribe(watch) { watchers.add(watch); return () => watchers.delete(watch); },
    async panel(rowId, command, label) {
      sent.push([rowId, command.intent.field, command.intent.value, label]);
      const refused = await save?.(command.intent);
      if (refused) return refused;
      const next = structuredClone(state);
      next.activeDraft.blocks[0].overlayEvents[0].quoteBox[command.intent.field] = command.intent.value;
      state = next;
      draw();
      return { ok: true };
    } };
  const receipt = () => ({ head: { document: state }, headerContext: { role } });
  function draw() {
    const carried = session?.carry();
    disposals?.reverse().forEach(dispose => dispose());
    root?.remove();
    disposals = [];
    root = new Node("div");
    page.body.append(root);
    const cell = new Node("div");
    cell.setAttribute("data-rowid", "row");
    root.append(cell);
    for (const slot of state.activeDraft.blocks[0].primaryVisualSequence?.slots ?? []) {
      const card = new Node("div"), payloadId = slot.payload.payloadId;
      card.setAttribute("data-z32-row", "row");
      card.setAttribute("data-z32-occurrence", slot.id);
      card.setAttribute("data-z32-payload", payloadId);
      cell.append(card);
      disposals.push(mountPageCapture(card, slot.payload, edits.writable ? edits : null,
        { rowId: "row", occurrenceId: slot.id, payloadId, placement: "content", rowWords: true }, root));
    }
    for (const item of savedGraphics(state)) cell.append(createGraphicCard(page, item, "1280x800", graphicTemplate(receipt())));
    session = mountQuoteBoxes({ document: page, edits, savedProject: receipt(), requireSlot: () => root,
      slots: new Map([["measureConnectors", () => measured.push("again")]]), defer: dispose => disposals.push(dispose) }, carried);
  }
  draw();
  const card = id => root.querySelector(`[data-z33-card="${id}"]`), field = name => root.querySelector(`[data-q30ed-f="${name}"]`);
  return { card, field, sent, kept, draw, measured, requested, held: () => held, root: () => root, change: edit => { const next = structuredClone(state); edit(next.activeDraft.blocks[0]); state = next; },
    lock() { edits.writable = false; for (const watch of watchers) watch(); },
    type(name, text) { field(name).focus(); field(name).value = text; } };
}
const quiet = () => new Promise(resolve => setImmediate(resolve));
const NO_FIELDS = "This graphic has no fields to edit.", READ_ONLY = "You can view this graphic but not edit it.";

test("clicking or pressing Enter opens the saved fields in the card, and closes them again", () => {
  const s = studio(), card = s.card("quote-event");
  assert.equal(card.getAttribute("aria-expanded"), "false");
  assert.equal(card.getAttribute("data-z33-note"), null);
  card.focus();
  assert.equal(card.fire("keydown", { key: "Enter" }).prevented, true);
  assert.equal(card.getAttribute("aria-expanded"), "true");
  assert.deepEqual(["text", "name", "title", "cite"].map(name => s.field(name).value),
    [box.displayText, box.speakerName, box.speakerTitle, box.citationText]);
  assert.match(card.textContent, /Quote box · this use only.*Edits here change only this box\. The narration and the saved quote in the Library stay as they are\..*EV24 Quote Box · pinned/u);
  assert.equal(s.held(), 1, "leaving the script's text doesn't redraw under the open card");
  // Enter in the quote is a new line, not the card's key; a click in the fields doesn't close them.
  assert.equal(s.field("text").fire("keydown", { key: "Enter" }).prevented, false);
  s.field("text").fire("click");
  assert.equal(card.getAttribute("aria-expanded"), "true");
  assert.equal(s.field("text").fire("keydown", { key: "Escape" }).prevented, true);
  assert.equal(card.getAttribute("aria-expanded"), "false");
  assert.equal(page.activeElement, card);
  assert.equal(s.held(), 0);
  assert.deepEqual(s.measured, ["again"], "the script's range lines follow the shorter card");
  card.fire("click");
  assert.ok(s.field("text"));
  card.fire("click");
  assert.equal(s.field("text"), null);
  card.fire("click");
  s.root().fire("click");
  assert.equal(s.field("text"), null, "clicking elsewhere in the script closes it");
  assert.deepEqual(s.sent, []);
});

test("leaving a changed field saves it, and typing goes on through the redraw", async () => {
  let finish;
  const s = studio({ save: () => new Promise(resolve => { finish = resolve; }) });
  s.card("quote-event").fire("click");
  s.type("text", "Closed.");
  s.field("name").focus();
  await quiet();
  assert.deepEqual(s.sent, [["row", "displayText", "Closed.", "Edit quote box display text"]]);
  s.field("name").value = "M. Che";
  s.field("name").setSelectionRange(6, 6);
  const name = s.field("name");
  finish();
  await quiet();
  assert.equal(s.field("name"), name, "the same field moved into the redrawn card");
  assert.equal(page.activeElement, name);
  assert.deepEqual([name.value, name.selectionStart], ["M. Che", 6]);
  assert.equal(s.sent.length, 1, "a half-typed name is not saved by the redraw");
  assert.equal(s.card("quote-event").getAttribute("aria-expanded"), "true");
  name.value = "M. Chen";
  s.card("quote-event").focus();
  await quiet();
  finish();
  await quiet();
  assert.deepEqual(s.sent.at(-1), ["row", "speakerName", "M. Chen", "Edit quote box speaker name"]);
  // Undo, or anyone else's change, shows in a field nobody is typing in.
  s.change(row => { row.overlayEvents[0].quoteBox.displayText = box.displayText; });
  s.draw();
  assert.equal(s.field("text").value, box.displayText);
  s.change(row => { row.overlayEvents.shift(); });
  s.draw();
  assert.equal(s.field("text"), null, "a removed box closes");
});

test("closing saves the last words; an empty quote and a refused save say so and lose nothing", async () => {
  let refused;
  const s = studio({ save: () => refused });
  s.card("quote-event").fire("click");
  s.type("cite", "Ledger, 1931.");
  s.field("cite").fire("keydown", { key: "Escape" });
  await quiet();
  assert.deepEqual(s.sent, [["row", "citationText", "Ledger, 1931.", "Edit quote box citation"]]);
  s.card("quote-event").fire("click");
  s.type("text", " ");
  s.field("name").focus();
  await quiet();
  assert.equal(s.sent.length, 1);
  assert.match(s.card("quote-event").textContent, /Enter the display text\./u);
  refused = { ok: false, message: "This quote box could not be saved." };
  s.type("text", "Closed for good.");
  s.field("name").focus();
  await quiet();
  assert.match(s.card("quote-event").textContent, /This quote box could not be saved\./u);
  assert.equal(s.field("text").value, "Closed for good.");
  s.field("name").fire("keydown", { key: "Escape" });
  await quiet();
  assert.equal(s.sent.length, 2, "closing doesn't try the refused words again");
  assert.deepEqual(s.kept, ["Closed for good."], "they stay on the page to copy");
});

test("losing edit access closes the fields and keeps unsaved words to copy", async () => {
  const s = studio();
  s.card("quote-event").fire("click");
  s.type("title", "Pilot");
  s.lock();
  await quiet();
  assert.equal(s.field("title"), null);
  assert.deepEqual([s.sent, s.kept], [[], ["Pilot"]]);
});

test("a graphic without fields and a reader's cards say so plainly, and open nothing", () => {
  const editor = studio();
  assert.equal(editor.card("plain-event").getAttribute("data-z33-note"), NO_FIELDS);
  assert.equal(editor.card("plain-event").getAttribute("aria-description"), NO_FIELDS);
  editor.card("plain-event").fire("click");
  assert.equal(editor.field("text"), null);
  for (const role of ["viewer", "researcher"]) {
    const s = studio({ role });
    for (const id of ["quote-event", "plain-event"]) {
      assert.equal(s.card(id).getAttribute("data-z33-note"), READ_ONLY);
      s.card(id).fire("click");
      s.card(id).fire("keydown", { key: "Enter" });
      assert.equal(s.card(id).getAttribute("aria-expanded"), "false");
    }
    assert.equal(s.field("text"), null);
  }
});


test("the quote's native framing button routes to the mounted background editor, not an adjacent page", async () => {
  const s = studio({ withPages: true });
  const card = s.card("quote-event"), control = card.querySelector('[aria-label="Cues and framing for quote background"]');
  assert.equal(control.tag, "button");
  assert.equal(control.type, "button");
  control.fire("click");
  await quiet();
  assert.deepEqual(s.requested, ["still"]);
  assert.match(card.textContent, /Could not open Cues and framing/);
  assert.equal(card.getAttribute("aria-expanded"), "false");
  // A native button's keyboard activation dispatches a click; the enclosing
  // quote editor must not also toggle on its keydown.
  control.focus();
  assert.equal(control.fire("keydown", { key: "Enter" }).stopped, true);
  control.fire("click");
  await quiet();
  assert.deepEqual(s.requested, ["still", "still"]);
  card.fire("click");
  s.field("text").fire("click");
  s.field("text").fire("keydown", { key: "Enter" });
  card.querySelector('[aria-label="Blur"]').fire("click");
  assert.deepEqual(s.requested, ["still", "still"]);
  assert.equal(card.getAttribute("aria-expanded"), "true");
  assert.deepEqual(s.sent, []);
});

test("missing, retargeted, disposed and read-only quote backgrounds cannot open a different page", async () => {
  const missing = studio();
  const note = missing.card("quote-event").querySelector("[data-z33-page-framing]");
  assert.match(note.textContent, /No saved page.*Add a page.*Web Capture/);
  assert.equal(note.querySelector("button"), null);
  const s = studio({ withPages: true });
  const control = s.card("quote-event").querySelector('[aria-label="Cues and framing for quote background"]');
  const oldPage = s.root().querySelector('[data-z32-occurrence="background-slot"]');
  s.change(row => { row.overlayEvents[0].quoteBox.backgroundPayloadId = "other"; });
  control.fire("click");
  await quiet();
  assert.deepEqual(s.requested, [], "retargeting before a redraw refuses the stale button");
  s.draw();
  assert.equal(await openPageFraming(oldPage), false, "disposed page cannot be reopened");
  const next = s.card("quote-event").querySelector('[aria-label="Cues and framing for quote background"]');
  s.change(row => { row.primaryVisualSequence.slots[0].payload.source.revisionHash = "changed"; });
  next.fire("click");
  await quiet();
  assert.deepEqual(s.requested, [], "a changed saved capture is not the one displayed");
  s.lock();
  assert.equal(s.card("quote-event").querySelector("[data-z33-page-framing]"), null);
  next.fire("click");
  await quiet();
  assert.deepEqual(s.requested, []);
  const viewer = studio({ role: "viewer", withPages: true });
  assert.equal(!!viewer.card("quote-event").querySelector("[data-z33-page-framing]"), false);
  assert.equal(await openPageFraming(viewer.root().querySelector('[data-z32-occurrence="background-slot"]')), false);
  assert.deepEqual(viewer.requested, []);
});

test("a detached quote button and a changed background during projection cannot open framing", async () => {
  let resolve;
  const s = studio({ withPages: true, projectPage: () => new Promise(done => { resolve = done; }) });
  const framing = () => s.card("quote-event").querySelector('[aria-label="Cues and framing for quote background"]');
  const old = framing();
  s.draw();
  old.fire("click");
  await quiet();
  assert.deepEqual(s.requested, [], "a detached control cannot open the new mount");
  framing().fire("click");
  await quiet();
  assert.deepEqual(s.requested, ["still"]);
  s.change(row => { row.overlayEvents[0].quoteBox.backgroundPayloadId = "other"; });
  // A stale projection must be discarded before the editor can even inspect it.
  let inspected = false;
  resolve(new Proxy({}, { get(_, property) {
    if (property === "then") return undefined;
    inspected = true; throw new Error("Stale projection was inspected");
  } }));
  await quiet();
  assert.equal(inspected, false);
  assert.match(s.card("quote-event").textContent, /Could not open Cues and framing/);
});
