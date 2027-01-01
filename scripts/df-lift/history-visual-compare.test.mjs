/* global structuredClone */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createStageOwner, mountHistoryVisualCompare, passageSelection, passageView, savedAnchorFacts } from "../../packages/project-service-host/browser/next/history-visual-compare.js";
import { projectVisualPassages } from "../../packages/project-service-host/browser/next/z62-history-visual-data.js";
import { loadStyles, loadStateStyleBatch } from "../../packages/project-service-host/browser/next/region-runtime.js";
import { styleDocument, tick } from "./region-style-fixture.mjs";

const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const row = (n, words, more = {}) => {
  let offset = 0;
  const tokens = words.map(([n, value]) => {
    const token = { id: id(n), value, startOffset: offset, endOffset: offset + value.length, spoken: true };
    offset += value.length + 1;
    return token;
  });
  return { type: "narration", id: id(n), text: words.map(w => w[1]).join(" "), tokens, state: "active",
    timingPolicy: "narration_spine", notes: [], overlayEvents: [], ...more };
};
const doc = (blocks, more = {}) => ({ projectId: id(1), id: id(2), activeDraft: { blocks, supportingItems: [] }, ...more });
const change = (surface, entityId, kinds, fields = []) => ({ surface, entityId, kinds, fields,
  before: kinds.includes("added") ? null : { content: {} }, after: kinds.includes("removed") ? null : { content: {} } });
function compare(before, after, changes) {
  const passages = projectVisualPassages(before, after, changes);
  return { before, after, changes, passages, fromRevision: 1, toRevision: 2, totalChanges: changes.length, truncated: false };
}
const heading = { id: id(3), type: "section", title: "Opening" };
const a = row(4, [[40, "First"]]), b = row(5, [[50, "Old"], [51, "word"]]), c = row(6, [[60, "Last"]]);
const edited = row(5, [[52, "New"], [51, "word"]]);

test("bounded navigation uses stable passage keys and exact contextual rows", () => {
  const data = compare(doc([heading, a, b, c]), doc([heading, a, edited, c]),
    [change("row", b.id, ["edited"], ["text", "tokens"])]);
  const p = data.passages[0], snapshot = structuredClone(data);
  assert.equal(passageSelection([], "missing"), null);
  for (const delta of [-100, 0, 100]) assert.equal(passageSelection(data.passages, p.key, delta), p);
  const bare = passageView(data, p, "after", null, false);
  assert.deepEqual(bare.view.document.activeDraft.blocks.map(r => r.id), [b.id]);
  assert.equal(bare.selected.row, edited);
  assert.deepEqual(bare.marks.map(mark => [mark.kind, mark.changed]), [["words", [id(52)]]]);
  assert.equal(bare.markFallback, false);
  const context = passageView(data, p, "before", null, true);
  assert.deepEqual(context.view.document.activeDraft.blocks.map(r => r.id), [heading.id, a.id, b.id, c.id]);
  assert.deepEqual(context.marks.map(mark => [mark.kind, mark.words]), [["gone", { removed: [], changed: [[id(50)]] }]]);
  assert.deepEqual(data, snapshot);
  const many = Array.from({length: 80}, (_, i) => ({key: String(i)}));
  assert.equal(passageSelection(many, "40", 1), many[41]);
  assert.equal(passageSelection(many, "79", 1), many[79]);
});

test("a real visual boundary change uses saved bracket identities, not offsets", () => {
  const words = [[70, "One"], [71, "two"], [72, "three"], [73, "four"]];
  const anchor = (n, word) => ({ blockId: id(7), tokenId: id(n), affinity: "before", quotedWord: word, anchorVersion: 1 });
  const payload = n => ({ kind: "visual", payloadId: id(n), pictureKind: "image",
    source: { kind: "media_reference", mediaReferenceId: id(n + 100) }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" });
  const slot = (n, relation, boundaryBefore) => ({ id: id(n), kind: "content", relation, boundaryBefore,
    payload: payload(n + 1000), playoutPolicy: "match_structural_interval", version: 1 });
  const make = (n, word) => row(7, words, { primaryVisualSequence: { id: id(700), version: 1, slots: [
    slot(701, { kind: "base" }, { kind: "row_start" }),
    slot(702, { kind: "sequential" }, { kind: "spoken_word", anchor: anchor(n, word) }),
  ] } });
  const data = compare(doc([make(71, "two")]), doc([make(72, "three")]),
    [change("visual", id(702), ["edited"], ["boundaryBefore"])]);
  const p = data.passages[0], model = passageView(data, p, "after", null, false);
  assert.deepEqual(passageView(data, p, "before", null, false).marks[0].edges.find(edge => edge.slotId === id(702)), { slotId: id(702), side: "start" });
  assert.ok(model.marks.some(m => m.kind === "boundary" && m.edges.some(edge => edge.slotId === id(702) && edge.side === "start")));
  assert.deepEqual(savedAnchorFacts(p.changes[0], "before", data.before), ["Boundary: before “two”"]);
  assert.deepEqual(savedAnchorFacts(p.changes[0], "after", data.after), ["Boundary: before “three”"]);
});

test("absent sides, mixed edits and cross-parent changes never invent rows or marks", () => {
  const data = compare(doc([a, b, c]), doc([c, a]), [change("row", b.id, ["removed"]), change("row", c.id, ["moved"])]);
  const removed = data.passages.find(p => p.entityId === b.id), moved = data.passages.find(p => p.entityId === c.id);
  assert.equal(passageView(data, removed, "after", null, false).view, null);
  const near = passageView(data, removed, "after", null, true);
  assert.equal(near.absent, true);
  assert.equal(near.contextOnly, true);
  assert.ok(near.view.document.activeDraft.blocks.every(r => r.id !== b.id));
  assert.equal(passageView(data, moved, "after", null, false).frame, "moved");
  const complex = compare(doc([b]), doc([row(5, [[51, "word"]], { notes: ["different"] })]),
    [change("row", b.id, ["edited"], ["text", "tokens", "notes"])]);
  const fallback = passageView(complex, complex.passages[0], "before", null, false);
  assert.equal(fallback.markFallback, true);
  assert.deepEqual(fallback.marks, []);
  assert.equal(fallback.selected.row.text, "Old word");
  const only = compare(doc([b]), doc([]), [change("row", b.id, ["removed"])]);
  assert.equal(passageView(only, only.passages[0], "after", null, true).view, null);
  const card = { id: id(91), kind: "content", payload: { kind: "undefined" } };
  const left = { ...a, primaryVisualSequence: { slots: [card] } };
  const right = { ...b, primaryVisualSequence: { slots: [card] } };
  const across = compare(doc([left, b]), doc([a, right]), [change("visual", card.id, ["moved"])]);
  const p = across.passages[0];
  const oldView = passageView(across, p, "before", null, false);
  assert.equal(oldView.selected.row, left);
  assert.deepEqual(oldView.rows.map(r => r.id), [a.id, b.id]);
  assert.equal(passageView(across, p, "after", null, false).selected.row, right);
});

test("style roots have independent base and delta cascades, leaving the page untouched", async () => {
  const document = styleDocument(), shadow = { adoptedStyleSheets: [] };
  const main = loadStyles(document, ["page.css"]);
  document.finish("page.css"); await main;
  const original = document.adoptedStyleSheets;
  const isolated = loadStyles(document, ["row.css", "marks.css"], ["row.css", "marks.css"], shadow);
  document.finish("row.css"); document.finish("marks.css"); await isolated;
  const delta = loadStateStyleBatch(document, [{ styleFiles: { base: "row.css", delta: "viewer.css" } }], shadow);
  await tick(); document.finish("viewer.css"); await delta;
  assert.equal(document.adoptedStyleSheets, original);
  assert.equal(shadow.adoptedStyleSheets[0].css, ".row-css {}\n.viewer-css {}\n.marks-css {}");
  assert.equal(document.css, ".page-css {}");
});

test("pending mounts are cleaned immediately on replacement and stale late completions disposed", async () => {
  const owner = createStageOwner(), events = [];
  let finish;
  const first = owner.replace(async (current, own) => {
    own(() => events.push("early"));
    await new Promise(resolve => { finish = resolve; });
    assert.equal(current(), false);
    return () => events.push("late");
  }, () => assert.fail("stale failure"));
  await owner.replace(async current => {
    assert.equal(current(), true);
    return () => events.push("second");
  }, () => assert.fail("unexpected failure"));
  assert.deepEqual(events, ["early"]);
  finish(); await first;
  owner.close(); owner.close();
  assert.deepEqual(events, ["early", "late", "second"]);
  await owner.replace(() => assert.fail("closed owner mounted"), () => assert.fail());
});

class Element {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.events = {}; }
  setAttribute(key, value) { this.attrs[key] = value; }
  append(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); }
  replaceWith(n) { const p = this.parent; p.children[p.children.indexOf(this)] = n; n.parent = p; }
  addEventListener(type, fn) { this.events[type] = fn; }
  get textContent() { return (this.text ?? "") + this.children.map(n => n.textContent).join(""); }
  set textContent(value) { this.text = value; this.children = []; }
  all(tag) { return this.children.flatMap(n => [...(n.tag === tag ? [n] : []), ...n.all(tag)]); }
}
test("comparison controls are read-only, render safe text, recover mark failure and clean on close", async () => {
  const data = compare(doc([b, c]), doc([edited, a, c]), [
    change("row", b.id, ["edited"], ["text", "tokens"]), change("row", a.id, ["added"])]);
  const document = { createElement: tag => new Element(tag) }, host = new Element("host"), calls = [], disposed = [];
  const instance = mountHistoryVisualCompare({ document, host, comparison: data, checkpoint: { name: "<Old cut>", approval: null },
    mountRows: async args => {
      calls.push(args);
      assert.ok(Object.hasOwn(args.host.attrs, "inert"));
      if (args.marks.length) throw Error("unsupported mark target");
      return () => disposed.push(args.revision);
    } });
  await instance.settled();
  assert.match(host.textContent, /<Old cut>.*Not approved.*Current saved revision 2/);
  assert.match(host.textContent, /Inline marks unavailable/);
  assert.deepEqual(host.all("button").map(n => n.textContent), ["Previous passage", "Next passage", "Show surrounding rows"]);
  assert.equal(host.all("button")[0].disabled, true);
  assert.equal(host.all("input").length, 0);
  assert.deepEqual(calls.map(call => call.revision), [1, 2, 1, 2]);
  assert.deepEqual(instance.state().rowIds, { before: b.id, after: b.id });
  // Both sides are marked, so both fall back to plain saved rows.
  assert.deepEqual(calls.map(call => call.marks.length), [1, 1, 0, 0]);
  host.all("button")[1].events.click();
  await instance.settled();
  assert.match(host.textContent, /Not present in this saved revision/);
  assert.equal(instance.state().key, data.passages[1].key);
  assert.equal(host.all("button")[1].disabled, true);
  instance.close(); instance.close();
  assert.deepEqual(host.children, []);
  assert.deepEqual(disposed, [1, 2, 2]);
});

test("Stash context uses real saved outline rows and does not fabricate an active draft", () => {
  const stash = rows => ({ stash: [{ id: id(900), rows, supportingItems: [] }],
    stashOutline: rows.map(row => ({ rowId: row.id, parentRowId: null, sectionId: null })) });
  const data = compare(doc([], stash([a, b, c])), doc([], stash([a, edited, c])),
    [change("row", b.id, ["edited"], ["text", "tokens"])]);
  const model = passageView(data, data.passages[0], "after", null, true);
  assert.equal(model.view, null);
  assert.equal(model.selected.row, edited);
  assert.deepEqual(model.stashContext, [a, c]);
  assert.equal(model.absent, false);
});

test("empty and capped comparisons have honest counts without mounting unrelated rows", async () => {
  const document = { createElement: tag => new Element(tag) }, host = new Element("host");
  const empty = compare(doc([a]), doc([a]), []);
  const mounted = mountHistoryVisualCompare({ document, host, comparison: empty,
    mountRows: () => assert.fail("empty comparison mounted") });
  assert.match(host.textContent, /0 changes.*No supported saved Script changes/);
  assert.equal(host.all("button").length, 0);
  mounted.close();
  const data = compare(doc([b]), doc([edited]), [change("row", b.id, ["edited"], ["text"])]);
  const capped = mountHistoryVisualCompare({ document, host, comparison: { ...data, truncated: true, totalChanges: 300 },
    mountRows: async () => () => {} });
  await capped.settled();
  assert.match(host.textContent, /Showing 1 of 300 changes/);
  capped.close();
});

test("paired passage mounts both exact revisions, each with its own side's marks", async () => {
  const data = compare(doc([heading, a, b]), doc([heading, a, edited]),
    [change("row", b.id, ["edited"], ["text", "tokens"])]);
  const document = { createElement: tag => new Element(tag) }, host = new Element("host"), calls = [];
  const instance = mountHistoryVisualCompare({ document, host, comparison: data,
    mountRows: async args => { calls.push(args); } });
  await instance.settled();
  assert.deepEqual(calls.map(call => call.revision).sort(), [1, 2]);
  assert.deepEqual(calls.find(call => call.revision === 1).marks.map(mark => [mark.kind, mark.words]), [["gone", { removed: [], changed: [[id(50)]] }]]);
  assert.deepEqual(calls.find(call => call.revision === 2).marks.map(mark => [mark.kind, mark.changed]), [["words", [id(52)]]]);
  const pair = host.all("div").find(el => el.attrs.class === "history-visual-pair");
  assert.equal(pair.children.length, 2);
  assert.match(pair.children[0].textContent, /Checkpoint.*Position 3.*Old word/);
  assert.match(pair.children[1].textContent, /Current saved revision.*Position 3.*New word/);
  instance.close();
});

test("a visual card fact reports its containing draft row position, not its slot index", async () => {
  const slot = { id: id(91), kind: "content", payload: { kind: "undefined" } };
  const data = compare(doc([heading, a, { ...b, primaryVisualSequence: { slots: [slot] } }]),
    doc([heading, a, { ...b, primaryVisualSequence: { slots: [{ ...slot, version: 2 }] } }]),
    [change("visual", slot.id, ["edited"], ["version"])]);
  const document = { createElement: tag => new Element(tag) }, host = new Element("host");
  const instance = mountHistoryVisualCompare({ document, host, comparison: data, mountRows: async () => {} });
  await instance.settled();
  const fact = host.all("article")[0];
  assert.equal(fact.textContent.match(/Position 3/g)?.length, 2, fact.textContent);
  instance.close();
});

// One row with one word added ("quickly"), one word taken out ("two"), one card added (703)
// and one card removed (702) since the checkpoint.
function twoWayRow() {
  const anchor = (n, word) => ({ blockId: id(8), tokenId: id(n), affinity: "before", quotedWord: word, anchorVersion: 1 });
  const slot = (n, relation, boundaryBefore) => ({ id: id(n), kind: "content", relation, boundaryBefore, version: 1,
    playoutPolicy: "match_structural_interval", payload: { kind: "visual", payloadId: id(n + 1000), pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: "Picture " + n }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" } });
  const base = slot(701, { kind: "base" }, { kind: "row_start" });
  const words = [[80, "One"], [81, "two"], [82, "three"], [83, "four"], [84, "five"], [85, "six"]];
  const make = (tokens, ...slots) => row(8, tokens, { primaryVisualSequence: { id: id(700), version: 1, slots: [base, ...slots] } });
  const before = make(words, slot(702, { kind: "sequential" }, { kind: "spoken_word", anchor: anchor(84, "five") }));
  const after = make([words[0], words[2], [86, "quickly"], ...words.slice(3)],
    slot(703, { kind: "sequential" }, { kind: "spoken_word", anchor: anchor(83, "four") }));
  return compare(doc([before]), doc([after]), [change("row", id(8), ["edited"], ["text", "tokens"]),
    change("visual", id(702), ["removed"]), change("visual", id(703), ["added"])]);
}

test("#690 marks run from the checkpoint to now: new things in Current, gone things in Checkpoint", async () => {
  const data = twoWayRow(), p = data.passages[0];
  const now = passageView(data, p, "after", null, false), then = passageView(data, p, "before", null, false);
  assert.equal(now.markFallback, false);
  assert.equal(then.markFallback, false);
  assert.deepEqual(now.marks.filter(mark => mark.kind === "card").map(mark => mark.slotId), [id(703)]);
  const words = now.marks.find(mark => mark.kind === "words");
  assert.deepEqual(words.added, [[id(86)]]);
  assert.deepEqual(words.cut, [{ afterTokenId: id(80), text: "two" }]);
  // The older side never uses a mark that says "New" or that writes in words it never had.
  assert.deepEqual(then.marks.map(mark => mark.kind), ["gone"]);
  const [gone] = then.marks;
  assert.deepEqual(gone.cards.map(card => [card.slotId, card.change]), [[id(702), "removed"]]);
  assert.deepEqual(gone.words, { removed: [[id(81)]], changed: [] });

  const document = { createElement: tag => new Element(tag) }, host = new Element("host");
  const instance = mountHistoryVisualCompare({ document, host, comparison: data, mountRows: async () => {} });
  await instance.settled();
  const [checkpoint, current] = host.all("div").find(el => el.attrs.class === "history-visual-pair").children
    .map(side => side.all("ul").find(list => list.attrs.class === "history-visual-marks"));
  assert.equal(checkpoint.attrs["aria-label"], "Removed or changed since this checkpoint");
  assert.deepEqual(checkpoint.all("li").map(item => item.textContent),
    ["Visual removed since: Onscreen Placeholder 2, Picture 702", "Words removed since: “two”",
      "Start, end or length changed since: Onscreen Placeholder 1, Picture 701"]);
  assert.equal(current.attrs["aria-label"], "New or changed since the checkpoint");
  assert.deepEqual(current.all("li").map(item => item.textContent).slice(0, 1), ["New visual: Onscreen Placeholder 2, Picture 703"]);
  assert.ok(current.textContent.includes("New words: “quickly”"));
  assert.ok(current.textContent.includes("Words cut, shown struck through: “two”"));
  assert.doesNotMatch(checkpoint.textContent, /new|quickly|703/iu);
  instance.close();
});

test("#690 a word or picture that only changed is not called removed, and a cut first word is still marked", () => {
  const data = compare(doc([row(9, [[90, "Gone"], [91, "stays"], [92, "Old"], [93, "end"]])]),
    doc([row(9, [[91, "stays"], [92, "New"], [93, "end"]])]), [change("row", id(9), ["edited"], ["text", "tokens"])]);
  const then = passageView(data, data.passages[0], "before", null, false), now = passageView(data, data.passages[0], "after", null, false);
  assert.deepEqual(then.marks[0].words, { removed: [[id(90)]], changed: [[id(92)]] });
  assert.deepEqual(now.marks.find(mark => mark.kind === "words").cut, [{ beforeTokenId: id(91), text: "Gone" }]);
  const swapped = twoWayRow();
  const card = snapshot => snapshot.activeDraft.blocks[0].primaryVisualSequence.slots;
  const before = structuredClone(swapped.before), after = structuredClone(swapped.before);
  card(after)[1].payload.source.text = "Another picture";
  const swap = compare(before, after, [change("visual", id(702), ["edited"], ["payload"])]);
  const [mark] = passageView(swap, swap.passages[0], "before", null, false).marks;
  assert.deepEqual(mark.cards.map(item => [item.slotId, item.change]), [[id(702), "changed"]]);
});

test("#690 a whole removed row is marked on the checkpoint, and a whole new one on the current side", () => {
  const data = compare(doc([a, b]), doc([a, c]), [change("row", b.id, ["removed"]), change("row", c.id, ["added"])]);
  const at = item => data.passages.find(p => p.entityId === item.id);
  assert.equal(passageView(data, at(b), "before", null, false).frame, "removed");
  assert.equal(passageView(data, at(c), "after", null, false).frame, "added");
});

test("#690 a live save that only stores fields in another order still gets its marks", () => {
  const reversed = value => Array.isArray(value) ? value.map(reversed) : value && typeof value === "object" ?
    Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reversed(item)])) : value;
  const data = twoWayRow(), live = { ...data, after: reversed(data.after) };
  for (const side of ["before", "after"]) {
    const plain = passageView(data, data.passages[0], side, null, false), after = passageView(live, data.passages[0], side, null, false);
    assert.equal(after.markFallback, false);
    assert.ok(after.marks.length);
    assert.deepEqual(after.marks, plain.marks);
  }
});
