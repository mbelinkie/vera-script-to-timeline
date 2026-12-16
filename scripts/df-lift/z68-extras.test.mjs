// DF-68 (#1171): the Extras view (Stash, From the script) follows TL1107 r4's
// words and shapes, filled only from the saved project: Stash bundles that left
// the script keep their original gap (section and anchor row).
import assert from "node:assert/strict";
import { test } from "node:test";
import * as few from "../../packages/project-service-host/browser/next/z68-extras-few.generated.js";
import * as empty from "../../packages/project-service-host/browser/next/z68-extras-empty.generated.js";
import { projectZ68, extrasBreakdown, extrasCountLine, OPEN } from "../../packages/project-service-host/browser/next/z68-extras-model.js";
import { renderZ68, z68Template, z68View } from "../../packages/project-service-host/browser/next/z68-extras.js";

class Element {
  constructor(tag, text = "") { this.tag = tag; this.text = text; this.nodes = []; this.attrs = {}; this.listeners = {}; }
  get localName() { return this.tag; }
  get textContent() { return this.text + this.nodes.map(child => child.textContent).join(""); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  removeAttribute(name) { delete this.attrs[name]; }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  fire(type, fields = {}) {
    const event = { type, defaultPrevented: false, ...fields, preventDefault() { this.defaultPrevented = true; } };
    for (const listener of this.listeners[type] ?? []) listener(event);
    return event;
  }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.nodes.push(node); } }
  remove() { if (this.parent) { this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1); this.parent = undefined; } }
  querySelectorAll(selector) {
    const match = node => selector.startsWith("[") ? node.hasAttribute(selector.slice(1, -1)) : node.tag === selector;
    return this.nodes.flatMap(node => [...(match(node) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  one(selector) {
    const found = this.querySelectorAll(selector);
    assert.equal(found.length, 1, selector);
    return found[0];
  }
}
const dom = { createElementNS: (_, tag) => new Element(tag), createTextNode: text => new Element("#text", text) };
const sizes = ["1280x800", "1024x768"];

// This test's own script and Stash, in the saved document's shape.
const row = (id, text) => ({ id, type: "narration", text });
const visual = (id, title, start, end) => ({ id, type: "visual_only",
  researchClip: { video: { title }, loggedSelection: { exportStartMs: start, exportEndMs: end } } });
function sample() {
  const document = {
    schemaVersion: "script-document/v2",
    activeDraft: { blocks: [
      { id: "h1", type: "section", title: "Arrival" },
      row("a1", "The ferry comes round the breakwater at six every morning."),
      row("a2", "Nobody on board looks up."),
      { id: "h2", type: "section", title: "The Gauge" },
      row("g1", "Short."),
      { id: "h3", type: "section", title: "Quiet Water" },
    ] },
    stash: [
      { id: "b-note", rows: [row("n1", "Ask the pilot about the fog horn schedule this week.")] },
      { id: "b-vo", rows: [visual("v1", "Wake · wide", 2000, 8000)],
        originalGap: { sectionId: "h1", afterRowId: "a1", beforeRowId: "a2" } },
      { id: "b-row", rows: [row("r1", "The gauge has a habit of reading high when the wind is from the east.")],
        originalGap: { sectionId: "h2", afterRowId: "a2", beforeRowId: null } },
      { id: "b-grp", rows: [row("m1", "First of the pair, which runs a little long here."), row("m2", "Second of the pair.")],
        originalGap: { sectionId: "h1", afterRowId: "a2", beforeRowId: null } },
      { id: "b-gone", rows: [row("d1", "From a section that is no longer in the script.")],
        originalGap: { sectionId: "h-deleted", afterRowId: "x", beforeRowId: null } },
      { id: "b-empty", rows: [row("e1", "Back into the quiet section.")],
        originalGap: { sectionId: "h3", afterRowId: null, beforeRowId: null } },
      { id: "b-lost", rows: [row("l1", "Its anchor was stashed too.")],
        originalGap: { sectionId: "h2", afterRowId: "r1", beforeRowId: null } },
    ],
    stashOutline: [
      ["n1", "note", null, null], ["r1", "row", null, "n1"], ["v1", "row", null, null],
      ["m1", "row", null, null], ["m2", "row", null, null], ["d1", "row", null, null],
      ["e1", "row", null, null], ["l1", "row", null, null],
    ].map(([rowId, kind, sectionId, parentRowId]) => ({ rowId, kind, sectionId, parentRowId })),
    stashGroups: [{ id: "g", rowIds: ["m1", "m2"] }],
  };
  return { headerContext: { role: "producer" }, head: { document } };
}
const blank = role => ({ headerContext: { role }, head: { document: { schemaVersion: "script-document/v2",
  activeDraft: { blocks: [] }, stash: [{ id: "b", rows: [row("n", "A note.")] }],
  stashOutline: [{ rowId: "n", kind: "note", sectionId: null, parentRowId: null }] } } });

test("TL1107's OPEN, breakdown and counts come from the saved Stash", () => {
  assert.equal(OPEN("one two three four five six", 5), "one two three four five…");
  assert.equal(OPEN("one two", 5), "one two");
  const model = projectZ68(sample().head.document);
  assert.deepEqual(model.counts, { notes: 2, script: 6, all: 7 });
  assert.equal(extrasBreakdown(model.extras),
    "From the script · 6 saved items: 4 rows · 1 visual-only row · 1 group (2 rows inside). A group counts as one item.");
  assert.equal(extrasBreakdown([]), "Nothing here");
  assert.equal(extrasCountLine(model, "all", true), "6 saved items from the script, grouped by the section they came from. " +
    "Not part of the build until restored. Restore puts one back where it was; drag to choose a place.");
  assert.equal(extrasCountLine(model, "h1", false), "2 of 6 from Arrival. Not part of the build until restored.");
  assert.deepEqual(model.options.map(option => [option.key, option.label]), [
    ["all", "All sections (6)"], ["h1", "Arrival (2)"], ["h2", "The Gauge (2)"], ["h3", "Quiet Water (1)"],
    ["h-deleted", "Deleted section · deleted (1)"]]);
  // Script order: section, then anchor position; deleted sections last.
  assert.deepEqual(model.blocks.map(block => [block.title, block.sub, block.items.map(item => item.id)]), [
    ["Arrival", "2 items", ["v1", "m1"]],
    ["The Gauge", "2 items", ["r1", "l1"]],
    ["Quiet Water", "section is empty · 1 item", ["e1"]],
    ["Deleted section", "section deleted · 1 item", ["d1"]],
  ]);
});

test("each extra says where it goes back, in TL1107's words", () => {
  const items = projectZ68(sample().head.document).blocks.flatMap(block => block.items);
  const by = Object.fromEntries(items.map(item => [item.id, item]));
  assert.equal(by.v1.where, "After “The ferry comes round the…”");
  assert.equal(by.v1.badge, "VISUAL ROW");
  assert.equal(by.v1.text, "Wake · wide · 0:06");
  assert.equal(by.v1.sum, "Visual-only row “Wake · wide”");
  assert.equal(by.r1.where, "After “Nobody on board looks up.” · its row is now in Arrival · Under note “Ask the pilot about the…”");
  assert.equal(by.r1.restore, "Restore");
  assert.equal(by.m1.badge, "2 ROWS");
  assert.deepEqual([by.m1.first, by.m1.last], ["First of the pair, which runs a little long here.", "Second of the pair."]);
  assert.equal(by.m1.sum, "2 rows, “First of the pair,…” to “Second of the pair.”");
  assert.equal(by.e1.where, "Quiet Water is empty · Restore makes this its only row");
  assert.equal(by.l1.where, "Its place in the script is gone");
  assert.equal(by.l1.restore, "Restore in Sorting…");
  assert.equal(by.l1.why, "Sorting opens with it waiting for a row; choose one, then its words.");
  assert.equal(by.d1.where, "");
  assert.equal(by.d1.why, "Its section was deleted. Sorting opens with it at the end of the nearest section.");
  assert.equal(by.d1.aria, "From Deleted section, section deleted. Row “From a section that is no…”");
  assert.equal(by.v1.aria, "From Arrival. Visual-only row “Wake · wide”. After “The ferry comes round the…”");
});

test("the view renders TL1107's labels and shapes at both sizes", () => {
  for (const viewport of sizes) {
    const root = renderZ68(dom, viewport, sample(), { section: "all" });
    assert.equal(root.getAttribute("data-df-lift"), "z68-extras-few");
    assert.deepEqual(root.querySelectorAll("[data-xshow-opt]").map(option =>
      [option.getAttribute("data-xshow-opt"), option.getAttribute("aria-checked"), option.textContent]),
    [["notes", "false", "Notes (2)"], ["script", "true", "From the script (6)"], ["all", "false", "All (7)"]]);
    assert.equal(root.one("[data-xshow]").getAttribute("aria-label"), "Show in Stash");
    assert.equal(root.one("[data-xshow]").getAttribute("role"), "radiogroup");
    assert.match(root.one("[data-breakdown]").textContent, /^From the script · 6 saved items/);
    assert.equal(root.one("[data-xsec]").getAttribute("aria-label"), "Original section");
    assert.deepEqual(root.querySelectorAll("option").map(option => option.textContent),
      ["All sections (6)", "Arrival (2)", "The Gauge (2)", "Quiet Water (1)", "Deleted section · deleted (1)"]);
    assert.match(root.one("[data-xcount]").textContent, /^6 saved items from the script/);
    assert.equal(root.one("[data-tree]").getAttribute("aria-label"), "Stash items from the script");
    assert.deepEqual(root.querySelectorAll("[data-block]").map(block => block.getAttribute("aria-label")),
      ["From Arrival", "From The Gauge", "From Quiet Water", "From Deleted section"]);
    assert.deepEqual(root.querySelectorAll("[data-origin]").map(head => head.textContent),
      ["Arrival2 items", "The Gauge2 items", "Quiet Watersection is empty · 1 item", "Deleted sectionsection deleted · 1 item"]);
    const items = root.querySelectorAll("[data-sitem]");
    assert.deepEqual(items.map(item => [item.getAttribute("data-kind"), item.getAttribute("tabindex")]),
      [["row", "0"], ["group", "-1"], ["row", "-1"], ["row", "-1"], ["row", "-1"], ["row", "-1"]]);
    assert.deepEqual(root.querySelectorAll("[data-xrestore]").map(button => button.textContent),
      ["Restore", "Restore", "Restore", "Restore in Sorting…", "Restore", "Restore in Sorting…"]);
    assert.equal(root.querySelectorAll("[data-restorewhy]").length, 2);
    assert.equal(items[1].one("[data-grpopen]").textContent, "2 ROWSFirst of the pair, which runs a little long here.Second of the pair.");
    assert.equal(items[0].one("[data-more]").getAttribute("aria-label"), "Actions for Visual-only row “Wake · wide”");
    assert.equal(items[0].one("[data-xrestore]").getAttribute("aria-label"), "Restore: After “The ferry comes round the…”");
    // The saved Stash holds no adder or date: TL1107's "@name date" line is left out.
    assert.equal(root.querySelectorAll("[data-by]").length, 0);
    assert.equal(root.querySelectorAll("[data-where]").length, 5);
  }
});

test("a section filter shows that section's extras only", () => {
  const root = renderZ68(dom, "1280x800", sample(), { section: "h2" });
  assert.deepEqual(root.querySelectorAll("[data-block]").map(block => block.getAttribute("aria-label")), ["From The Gauge"]);
  assert.equal(root.one("[data-xcount]").textContent, "2 of 6 from The Gauge. Not part of the build until restored. " +
    "Restore puts one back where it was; drag to choose a place.");
  assert.equal(root.one("[data-xsec]").value, "h2");
});

test("nothing from the script: TL1107's empty view", () => {
  for (const viewport of sizes) {
    const root = renderZ68(dom, viewport, blank("editor"), { section: "all" });
    assert.equal(root.getAttribute("data-df-lift"), "z68-extras-empty");
    assert.deepEqual(root.querySelectorAll("[data-xshow-opt]").map(option => option.textContent),
      ["Notes (1)", "From the script (0)", "All (1)"]);
    assert.equal(root.one("[data-breakdown]").textContent, "Nothing here");
    assert.equal(root.querySelectorAll("[data-xsec]").length, 0);
    assert.equal(root.one("[data-empty]").textContent, "Nothing from the script is in Stash" +
      "Rows, visuals and quotes you stash from the script show here, grouped by the section they came from, so you can put them back.");
    assert.equal(root.one("[data-strel]").getAttribute("aria-label"), "Stash text size, 100% of the Authoring size");
  }
});

test("only Producers and Editors on the Stash tab with the From the script view get it", () => {
  const params = query => new URLSearchParams(query);
  assert.equal(z68View(params("z11-state=stash&stash-view=script")), "script");
  assert.equal(z68View(params("z11-state=stash")), null);
  assert.equal(z68Template(sample(), params("z11-state=stash&stash-view=script")), few);
  assert.equal(z68Template(blank("producer"), params("z11-state=stash&stash-view=script")), empty);
  assert.equal(z68Template(blank("viewer"), params("z11-state=stash&stash-view=script")), null);
  assert.equal(z68Template(sample(), params("stash-view=script")), null);
  assert.equal(z68Template(sample(), params("z11-state=stash")), null);
});

test("Restore, ⋯ and text size are not wired yet; the picker and the filter are", () => {
  const picks = [], filters = [];
  const root = renderZ68(dom, "1280x800", sample(), { section: "all", pick: view => picks.push(view), filter: key => filters.push(key) });
  for (const control of [...root.querySelectorAll("[data-xrestore]"), ...root.querySelectorAll("[data-more]"), root.one("[data-strel]")]) {
    for (const name of ["disabled", "tabindex"]) assert.equal(control.getAttribute(name), null, name);
    assert.ok(control.hasAttribute("data-z68-unwired"));
    assert.equal(control.fire("click").defaultPrevented, true);
  }
  assert.equal(root.one("[data-strel]").fire("keydown", { key: "ArrowRight" }).defaultPrevented, true);
  assert.equal(root.one("[data-strel]").fire("keydown", { key: "Tab" }).defaultPrevented, false);
  for (const option of root.querySelectorAll("[data-xshow-opt]")) {
    assert.ok(!option.hasAttribute("data-z68-unwired"));
    option.fire("click");
  }
  assert.deepEqual(picks, ["notes", "script", "all"]);
  root.one("[data-xshow]").fire("keydown", { key: "ArrowRight", target: root.querySelectorAll("[data-xshow-opt]")[1] });
  assert.deepEqual(picks.at(-1), "all");
  const select = root.one("[data-xsec]");
  assert.ok(!select.hasAttribute("disabled"));
  select.value = "h1";
  select.fire("change");
  assert.deepEqual(filters, ["h1"]);
});

test("a row stashed from the top of its section goes back before the next row", () => {
  const document = {
    schemaVersion: "script-document/v2",
    activeDraft: { blocks: [
      { id: "h1", type: "section", title: "Arrival" },
      row("a2", "Nobody on board looks up."),
      row("a3", "The horn sounds twice."),
    ] },
    stash: [
      { id: "b-top", rows: [row("t1", "The ferry comes round the breakwater at six.")],
        originalGap: { sectionId: "h1", afterRowId: null, beforeRowId: "a2" } },
      { id: "b-mid", rows: [row("t2", "Between the two.")],
        originalGap: { sectionId: "h1", afterRowId: "a2", beforeRowId: "a3" } },
      { id: "b-lost", rows: [row("t3", "Its next row was stashed too.")],
        originalGap: { sectionId: "h1", afterRowId: null, beforeRowId: "t1" } },
      { id: "b-was-empty", rows: [row("t4", "Its section had no other rows then.")],
        originalGap: { sectionId: "h1", afterRowId: null, beforeRowId: null } },
    ],
    stashOutline: ["t1", "t2", "t3", "t4"].map(rowId => ({ rowId, kind: "row", sectionId: null, parentRowId: null })),
  };
  const items = projectZ68(document).blocks[0].items;
  assert.deepEqual(items.map(item => [item.id, item.where, item.restore]), [
    ["t1", "Before “Nobody on board looks up.”", "Restore"],
    ["t2", "After “Nobody on board looks up.”", "Restore"],
    ["t3", "Its place in the script is gone", "Restore in Sorting…"],
    ["t4", "Its place in the script is gone", "Restore in Sorting…"],
  ]);
  assert.equal(items[0].restoreAria, "Restore: Before “Nobody on board looks up.”");
});

test("isolated TL1107 few fixture projects real saved rows, group and nested note without changing inputs", async () => {
  const { z68FixtureDocument } = await import("./z68-extras-fixture.mjs");
  const document = z68FixtureDocument();
  const before = structuredClone(document);
  const separate = z68FixtureDocument();
  assert.notEqual(document.projectId, separate.projectId);
  assert.notEqual(document.id, separate.id);
  const model = projectZ68(document);
  assert.deepEqual(model.counts, { notes: 2, script: 5, all: 6 });
  assert.deepEqual(model.blocks.map(block => [block.title, block.items.length]), [
    ["Why the Signal Changes", 2], ["Following the Evidence", 1], ["Closing the Loop", 1], ["Deleted section", 1],
  ]);
  assert.deepEqual(model.extras.map(item => item.badge), ["VISUAL ROW", "ROW", "ROW", "2 ROWS", "ROW"]);
  assert.match(model.blocks[1].items[0].where, /Under note/);
  assert.equal(model.blocks[0].items[0].text, "Ferry wake · wide · 0:06");
  assert.equal(model.blocks[3].items[0].restore, "Restore in Sorting…");
  const params = new URLSearchParams("z11-state=stash&stash-view=script");
  for (const role of ["producer", "editor", "viewer", "researcher", undefined]) {
    const saved = { headerContext: { role }, head: { document } };
    assert.equal(z68Template(saved, params), ["producer", "editor"].includes(role) ? few : null);
  }
  const saved = { headerContext: { role: "producer" }, head: { document } };
  for (const viewport of sizes) {
    const root = renderZ68(dom, viewport, saved, { section: "not-a-section" });
    assert.equal(root.one("[data-xsec]").value, "all");
    assert.equal(root.querySelectorAll("[data-sitem]").length, 5);
    for (const item of root.querySelectorAll("[data-xrestore]")) {
      assert.ok(item.hasAttribute("data-z68-unwired"));
      assert.ok(item.fire("click").defaultPrevented);
    }
    assert.equal(root.querySelectorAll("[data-by]").length, 0);
  }
  assert.deepEqual(document, before);
  const invalid = structuredClone(saved);
  invalid.head.document.stash[1].rows[0].id = invalid.head.document.stash[0].rows[0].id;
  assert.equal(z68Template(invalid, params), null);
});

test("isolated fixture provisioning requires a matching creation and saved head receipt", async () => {
  const { provisionZ68Fixture } = await import("./z68-extras-fixture.mjs");
  const baseProjectId = "00000000-0000-4000-8000-000000000001";
  const digest = `sha256:${"a".repeat(64)}`;
  const fake = (alter = value => value) => {
    const calls = [];
    let document;
    return { calls, async evaluate(_fn, request) {
      calls.push(request);
      if (request.method === "POST") {
        document = request.body.document;
        assert.notEqual(document.projectId, baseProjectId);
        assert.equal(request.body.projectId, document.projectId);
        return { status: 201, body: { project: { projectId: document.projectId }, documentRevision: 0, documentDigest: digest, duplicateDelivery: false } };
      }
      assert.equal(request.pathname, `/authoring/projects/${document.projectId}/document`);
      return alter({ status: 200, body: { projectId: document.projectId, revision: 0, digest, document: structuredClone(document) } });
    } };
  };
  const page = fake();
  const result = await provisionZ68Fixture(page, { baseProjectId });
  assert.equal(result.saved.document.projectId, result.projectId);
  assert.equal(page.calls.length, 2);
  await assert.rejects(provisionZ68Fixture(fake(response => ({ ...response, status: 403 })), { baseProjectId }));
  await assert.rejects(provisionZ68Fixture(fake(response => ({ ...response, body: { ...response.body, digest: "wrong" } })), { baseProjectId }));
  await assert.rejects(provisionZ68Fixture(fake(response => ({ ...response, body: { ...response.body, document: { ...response.body.document, stash: [] } } })), { baseProjectId }));
});

// #1681: use the same persisted shape as the existing host-provisioned scene,
// but keep these candidate fixtures local to the tests until the untouched
// main fidelity baseline has been captured.
const fixtureId = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
async function fourOrdinaryItems({ few = false } = {}) {
  const { z68FixtureDocument } = await import("./z68-extras-fixture.mjs");
  const document = z68FixtureDocument();
  const note = document.stash[0].rows[0];
  const clip = structuredClone(document.stash[1].rows[0]);
  clip.id = fixtureId(800001);
  clip.orderKey = "row-800001";
  clip.payload.payloadId = fixtureId(800002);
  clip.researchClip.clipId = fixtureId(800003);
  clip.researchClip.video.title = "Gulls lift off the breakwater";
  Object.assign(clip.researchClip.loggedSelection, { exportStartMs: 1000, exportEndMs: 10000,
    transcriptStartMs: 1000, transcriptEndMs: 10000 });
  const question = (n, text) => {
    const result = structuredClone(note);
    result.id = fixtureId(n);
    result.orderKey = `row-${n}`;
    result.text = text;
    result.tokens = [...text.matchAll(/\S+/gu)].map((match, i) => ({
      id: fixtureId(n + 1 + i), value: match[0], startOffset: match.index,
      endOffset: match.index + match[0].length,
    }));
    result.primaryVisualSequence.id = fixtureId(n + 90);
    result.primaryVisualSequence.slots[0].id = fixtureId(n + 91);
    return result;
  };
  const ask = question(801000, "Ask the harbor authority for the date of the maintenance bulletin.");
  const status = question(802000, "Is the west gauge still on the public status page?");
  status.stashChecklist = { completed: true, manualRevision: 1 };
  if (!few) {
    document.stash = document.stash.slice(0, 1);
    document.stashOutline = document.stashOutline.slice(0, 1);
    document.stashGroups = [];
  }
  const sectionId = fixtureId(803000);
  document.stashSections = [{ id: sectionId, title: "Questions for the harbor authority", rowIds: [] }];
  for (const [index, item, kind, section] of [
    [1, clip, "clip", null], [2, ask, "note", sectionId], [3, status, "note", sectionId],
  ]) {
    document.stash.push({ id: fixtureId(804000 + index), rows: [item], supportingItems: [] });
    document.stashOutline.push({ rowId: item.id, kind, sectionId: section, parentRowId: null });
  }
  return { document, note, clip };
}

function assertTabs(document, expected) {
  const saved = { headerContext: { role: "producer" }, head: { document } };
  for (const viewport of sizes) {
    const root = renderZ68(dom, viewport, saved, { section: "all" });
    assert.deepEqual(root.querySelectorAll("[data-xshow-opt]").map(option => option.textContent),
      [`Notes (${expected.notes})`, `From the script (${expected.script})`, `All (${expected.all})`]);
    assert.equal(root.querySelectorAll("[data-by]").length, 0);
    assert.equal(root.querySelectorAll("[data-sitem]").length, expected.script);
  }
}

test("#1681 isolated empty: three notes and an ordinary compact clip are four saved items, not script extras", async () => {
  const { document } = await fourOrdinaryItems();
  const before = structuredClone(document);
  const expected = { notes: 4, script: 0, all: 4 };
  assert.deepEqual(projectZ68(document).counts, expected);
  assertTabs(document, expected);
  assert.deepEqual(document, before);
});

test("#1681 few: ordinary compact footage does not become a visual-only script row; the nested extra overlaps Notes", async () => {
  const { document, clip } = await fourOrdinaryItems({ few: true });
  const before = structuredClone(document);
  const expected = { notes: 5, script: 5, all: 9 };
  const model = projectZ68(document);
  assert.deepEqual(model.counts, expected);
  assert.equal(model.extras.some(item => item.id === clip.id), false);
  assertTabs(document, expected);
  assert.deepEqual(document, before);
});

test("#1681 frozen Research quote without a script gap remains in Notes/All, not a fabricated script extra", async () => {
  const { document, note } = await fourOrdinaryItems();
  document.stashResearchItems = [{
    id: fixtureId(805000), sectionId: null, noteRowId: note.id, kind: "quote",
    quote: { researchQuoteId: fixtureId(805001), researchProjectId: fixtureId(805002),
      researchSourceId: fixtureId(805003), researchQuoteVersion: 1,
      displayText: "Frozen display wording", spokenText: "Original spoken wording",
      speakerName: "Synthetic speaker", speakerTitle: "", citationText: "Synthetic citation",
      italicSpan: null, templateRevision: "template-v1" },
    background: null,
  }];
  const before = structuredClone(document);
  const expected = { notes: 5, script: 0, all: 5 };
  assert.deepEqual(projectZ68(document).counts, expected);
  assertTabs(document, expected);
  assert.deepEqual(document, before);
});

test("#1681 note-owned footage contributes once to Notes and All, not to From the script",
  { todo: "Activate in phase 2 after baseline; current Z68 ignores entry.attachment" }, async () => {
    const { document, note, clip } = await fourOrdinaryItems();
    document.stash = document.stash.filter(bundle => bundle.rows[0].id !== clip.id);
    document.stashOutline = document.stashOutline.filter(entry => entry.rowId !== clip.id);
    note.attachedFootage = { clip };
    const before = structuredClone(document);
    const expected = { notes: 4, script: 0, all: 4 };
    assert.deepEqual(projectZ68(document).counts, expected);
    assertTabs(document, expected);
    assert.deepEqual(document, before);
  });

test("#1681 a compact clip returned from a Draft row has a saved row gap, not an invented word anchor",
  { todo: "Activate in phase 2 after baseline; stash_rows preserves originalGap even for returned compact clips" }, async () => {
    const { document, clip: ordinaryClip } = await fourOrdinaryItems({ few: true });
    const clip = structuredClone(ordinaryClip);
    clip.id = fixtureId(806000);
    clip.orderKey = "row-806000";
    clip.payload.payloadId = fixtureId(806001);
    clip.researchClip.clipId = fixtureId(806002);
    clip.researchClip.video.title = "Channel light · wake reaches the piling";
    Object.assign(clip.researchClip.loggedSelection, { exportStartMs: 8000, exportEndMs: 14600,
      transcriptStartMs: 8000, transcriptEndMs: 14600 });
    const [section, , anchor] = document.activeDraft.blocks;
    document.stash.push({ id: fixtureId(806003), rows: [clip], supportingItems: [],
      originalGap: { sectionId: section.id, afterRowId: anchor.id, beforeRowId: null } });
    document.stashOutline.push({ rowId: clip.id, kind: "clip", sectionId: null, parentRowId: null });
    const before = structuredClone(document);
    const model = projectZ68(document);
    // Four ordinary items plus the nested script row overlap in Notes; the
    // returned compact clip has genuine row-gap provenance. Count the group once.
    const expected = { notes: 5, script: 6, all: 10 };
    assert.deepEqual(model.counts, expected);
    const item = model.extras.find(candidate => candidate.id === clip.id);
    assert.equal(item.kind, "clip");
    assert.equal(model.extras.some(candidate => candidate.id === ordinaryClip.id), false);
    assert.match(item.where, /^After “Down at the piling, the…/u);
    assert.match(extrasBreakdown(model.extras), / · 1 clip\. A group counts as one item\.$/u);
    assertTabs(document, expected);
    for (const viewport of sizes) {
      const root = renderZ68(dom, viewport, { headerContext: { role: "producer" }, head: { document } }, { section: "all" });
      assert.match(root.one("[data-clipopen]").textContent, /Channel light · wake reaches the piling/u);
      assert.match(root.one("[data-cliprange]").textContent, /0:07 · logged 0:08–0:15/u);
    }
    assert.deepEqual(document, before);
  });
