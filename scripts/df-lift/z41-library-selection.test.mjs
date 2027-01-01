import assert from "node:assert/strict";
import test from "node:test";
import { trackLibraryWords, captureLibraryWords, refreshLibraryWords, selectedInRange, selectedPointRange, setLibraryTrimOwner, libraryTrimMemory, libraryTrimForIntent, warnLibraryPlacement, clearLibraryPlacementWarning, refreshLibraryButtons } from "../../packages/project-service-host/browser/next/z41-library-selection.js";
import { trimKey } from "../../packages/project-service-host/browser/next/z55-library-trim-model.js";
const id = n => "aaaaaaaa-bbbb-4ccc-8ddd-" + String(n).padStart(12, "0");
const fixture = () => ({ id: id(20), projectId: id(21), activeDraft: { blocks: [{
  id: id(1), type: "narration", state: "active", version: 2, text: "same same",
  tokens: [{ id: id(3), value: "same", startOffset: 0, endOffset: 4 }, { id: id(4), value: "same", startOffset: 5, endOffset: 9 }],
  primaryVisualSequence: { id: id(2), version: 4, slots: [] }
}] } });
const raw = { rowId: id(1), text: "same same", selection: { start: 5, end: 9 } };
test("retains the exact second occurrence through picture revisions, not changed words or identities", () => {
  const model = fixture(), held = captureLibraryWords(model, raw);
  assert.equal(held.target.range.startTokenId, id(4));
  assert.equal(held.target.range.endTokenId, id(4));
  const changed = fixture(), row = changed.activeDraft.blocks[0];
  row.version++; row.primaryVisualSequence.version++;
  assert.equal(refreshLibraryWords(changed, held).target.row.rowVersion, 3);
  row.tokens[1].id = id(5);
  assert.equal(refreshLibraryWords(changed, held), null);
  assert.equal(refreshLibraryWords({ ...model, id: id(99) }, held), null);
  assert.equal(captureLibraryWords(model, { ...raw, selection: { start: 5, end: 5 } }), null);
});
test("in-point remains fixed; estimate reports missing frames without stretching", () => {
  const rate = { numerator: 24, denominator: 1 };
  assert.deepEqual(selectedInRange(8, 80, 2, 120, rate), { start: 8, end: 32, shortfall: 0 });
  assert.deepEqual(selectedInRange(70, 80, 2, 120, rate), { start: 70, end: 80, shortfall: 14 });
  assert.deepEqual(selectedInRange(8, 80, 2, null, rate), { start: 8, end: 80, shortfall: 0 });
});
test("verified trim is scoped to actor, clip and document; a refused trim cannot silently insert", async () => {
  const document = {}, model = fixture(), source = { projectId: id(10), clipId: id(11), clipVersion: 3 };
  const gap = { kind: "library-gap", source };
  setLibraryTrimOwner(document, id(30), model);
  const entry = libraryTrimMemory(document, model, source, { mediaReferenceId: id(40), totalFrames: 80 }, { start: 4, end: 60 }, null);
  assert.deepEqual(await libraryTrimForIntent(document, model, gap), { ok: true, trim: { mediaReferenceId: id(40), startFrame: 4, endFrame: 60 } });
  entry.pending = Promise.resolve(false);
  assert.deepEqual(await libraryTrimForIntent(document, model, gap), { ok: false });
  assert.deepEqual(await libraryTrimForIntent(document, { ...model, id: id(99) }, gap), { ok: true });
  setLibraryTrimOwner(document, id(31), model);
  assert.deepEqual(await libraryTrimForIntent(document, model, gap), { ok: true });
});

test("refusal is button text and accessible explanation, survives a redraw, and clears for retry", () => {
  const model = fixture(), attrs = { "data-z41-card": id(11), "data-z41-project": id(10) };
  let button;
  const document = { querySelectorAll: () => [button], dispatchEvent() {}, defaultView: { CustomEvent: class {} } };
  const makeButton = () => {
    const a = { "aria-label": "Place clip in script" };
    return { ownerDocument: document, isConnected: true, dataset: {},
      closest: () => ({ getAttribute: name => attrs[name] ?? null }),
      getAttribute: name => a[name] ?? null, setAttribute: (name, value) => { a[name] = value; },
      removeAttribute: name => { delete a[name]; } };
  };
  setLibraryTrimOwner(document, id(30), model);
  button = makeButton();
  warnLibraryPlacement(button, "The Library trim could not be saved.", "⚠ Trim not saved");
  assert.equal(button.textContent, "⚠ Trim not saved");
  assert.equal(button.getAttribute("aria-label"), "The Library trim could not be saved.");
  button = makeButton();
  refreshLibraryButtons(document, model);
  assert.equal(button.textContent, "⚠ Trim not saved");
  clearLibraryPlacementWarning(button);
  refreshLibraryButtons(document, model);
  assert.equal(button.textContent, "Place in script…");
  assert.equal(button.getAttribute("aria-label"), "Place clip in script");
});

test("out point stays fixed as the estimated duration changes, reporting the shortfall before it", () => {
  const point = { edge: "end", frame: 48 }, rate = { numerator: 24, denominator: 1 };
  assert.deepEqual(selectedPointRange(point, 80, 2, 120, rate), { start: 24, end: 48, shortfall: 0 });
  assert.deepEqual(selectedPointRange(point, 80, 3, 120, rate), { start: 12, end: 48, shortfall: 0 });
  assert.deepEqual(selectedPointRange(point, 80, 5, 120, rate), { start: 0, end: 48, shortfall: 12 });
});

test("an unopened Library card proposes its actor-scoped saved trim after reload", async () => {
  const model = fixture(), actor = id(30), source = { projectId: id(10), clipId: id(11), clipVersion: 3 };
  const key = trimKey(actor, model.projectId, source);
  const document = { defaultView: { localStorage: { getItem: name => name === key ? JSON.stringify({
    mediaReferenceId: id(40), total: 80, numerator: 24, denominator: 1, range: { start: 4, end: 60 }
  }) : null } } };
  setLibraryTrimOwner(document, actor, model);
  assert.deepEqual(await libraryTrimForIntent(document, model, { kind: "library-gap", source }),
    { ok: true, trim: { mediaReferenceId: id(40), startFrame: 4, endFrame: 60 } });
  assert.deepEqual(await libraryTrimForIntent(document, model, { kind: "library-selected", source }),
    { ok: true, trim: { mediaReferenceId: id(40), startFrame: 4, endFrame: 80 } });
  setLibraryTrimOwner(document, id(31), model);
  assert.deepEqual(await libraryTrimForIntent(document, model, { kind: "library-gap", source }), { ok: true });
});

// Model the native event order: pointerdown clears, mouseup still reports the
// old Range, selectionchange finally reports the collapsed caret.
test("explicit clear rejects stale native reads but permits a fresh selection and redraw retention", () => {
  const model = fixture();
  const fragment = textContent => ({ textContent, querySelectorAll: () => [] });
  const document = {
    createRange: () => ({ selectNodeContents() {}, setEnd(_node, offset) { this.offset = offset; },
      cloneContents() { return fragment("same same".slice(0, this.offset)); } }),
    getSelection: () => selection,
  };
  const prose = { nodeType: 1, ownerDocument: document, getAttribute: () => id(1),
    closest: selector => selector === "[data-prose]" ? prose : null, cloneNode: () => fragment("same same") };
  const node = { parentElement: prose };
  const range = () => ({ startContainer: node, endContainer: node, startOffset: 5, endOffset: 9, getBoundingClientRect: () => ({}) });
  let live = range();
  const selection = { rangeCount: 1, get isCollapsed() { return live.startOffset === live.endOffset; }, getRangeAt: () => live };
  const root = { contains: element => element === prose };
  document.activeElement = prose;
  setLibraryTrimOwner(document, id(30), model);
  const read = options => trackLibraryWords(document, root, model, options);
  assert.equal(read().target.range.startTokenId, id(4));
  assert.equal(read({ clear: true }), null);
  assert.equal(read(), null, "mouseup must not resurrect the old native range");
  live.endOffset = 5;
  assert.equal(read(), null, "native collapse stays cleared");
  live = range();
  assert.equal(read().target.range.startTokenId, id(4), "same words may be selected again");
  document.activeElement = {};
  live.endOffset = 5;
  assert.equal(read().target.range.startTokenId, id(4), "Library focus retains the exact words");
  document.activeElement = prose;
  live = range();
  assert.ok(read());
  assert.equal(read({ clear: true }), null);
  live.startOffset = 0;
  live.endOffset = 4;
  assert.equal(read().target.range.startTokenId, id(3), "a mutated live range is a new selection");
});
