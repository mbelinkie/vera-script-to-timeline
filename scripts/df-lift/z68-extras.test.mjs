// DF-68 (#1171): the Extras view (Stash, From the script) follows TL1107 r4's
// words and shapes, filled only from the saved project: Stash bundles that left
// the script keep their original gap (section and anchor row).
import assert from "node:assert/strict";
import { test } from "node:test";
import { URL, URLSearchParams } from "node:url";
import { fourOrdinaryItems, polishedFewFixture, provisionZ68EmptyFixture } from "./z68-extras-fixture.mjs";
import * as few from "../../packages/project-service-host/browser/next/z68-extras-few.generated.js";
import * as empty from "../../packages/project-service-host/browser/next/z68-extras-empty.generated.js";
import { projectZ68, extrasBreakdown, extrasCountLine, OPEN } from "../../packages/project-service-host/browser/next/z68-extras-model.js";
import { createViewPreferences } from "../../packages/project-service-host/browser/next/view-preferences.js";
import { renderZ68, viewAddress, z68Template, z68View, renderExtraMenu } from "../../packages/project-service-host/browser/next/z68-extras.js";
import region from "../../packages/project-service-host/browser/next/98-z68-extras.region.js";

class Element {
  constructor(tag, text = "") { this.tag = tag; this.text = text; this.nodes = []; this.attrs = {}; this.listeners = {}; this.style = {}; }
  get localName() { return this.tag; }
  get textContent() { return this.text + this.nodes.map(child => child.textContent).join(""); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  removeAttribute(name) { delete this.attrs[name]; }
  focus() {}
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
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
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

test("Extras owns one shared Stash header, native close, arrival focus and resize cleanup", () => {
  for (const savedProject of [sample(), blank("editor")]) {
    const slot = new Element("div"), receipts = new Map(), navigations = [];
    const href = "https://example.test/next/?project=p&panel=stash&stash-view=script&other=kept";
    const view = { location: { href, assign: destination => navigations.push(destination) },
      sessionStorage: { setItem: (key, value) => receipts.set(key, value) } };
    const document = { ...dom, defaultView: view };
    const params = new URL(href).searchParams;
    let viewport = sizes[0], resize, dispose;
    const ctx = { document, params, savedProject, viewport: () => viewport,
      requireSlot: name => { assert.equal(name, "sidePanel"); return slot; },
      defer: fn => { dispose = fn; }, onResize: fn => { resize = fn; } };
    assert.equal(region.shouldLoadStyles(ctx), true);
    assert.deepEqual(region.sharedStyles, ["z40-library-header.generated.css", "z40-library.css"]);
    const before = globalThis.structuredClone(savedProject);
    region.mount(ctx);
    for (const size of sizes) {
      viewport = size;
      resize();
      assert.equal(slot.nodes.length, 2);
      const [title, body] = slot.nodes;
      assert.equal(title.getAttribute("data-df-lift"), "z40-library-header");
      assert.equal(title.getAttribute("data-df-variant"), size);
      assert.match(title.textContent, /Stash/);
      assert.equal(body.getAttribute("data-df-variant"), size);
      const close = title.one("[data-cmt-side-close]");
      assert.equal(close.localName, "button");
      assert.equal(close.getAttribute("aria-label"), "Close the sidebar. Drafts are kept.");
      assert.equal(close.hasAttribute("data-z40-unwired"), false);
      close.fire("click");
    }
    const destination = href.replace("panel=stash", "panel=closed");
    assert.deepEqual(navigations, [destination, destination]);
    assert.equal(receipts.get("vera.next.arrival-focus.stash"), destination);
    // A busy Sorting trial must not navigate or replace the receipt.
    params.set("z56-state", "sorting");
    savedProject.sortTrial = { read: () => ({ busy: true }) };
    slot.nodes[0].one("[data-cmt-side-close]").fire("click");
    assert.equal(navigations.length, 2);
    delete savedProject.sortTrial;
    assert.deepEqual(savedProject, before);
    dispose();
    assert.equal(slot.nodes.length, 0);
    params.set("panel", "closed");
    assert.equal(region.shouldLoadStyles(ctx), false);
    region.mount(ctx);
    assert.equal(slot.nodes.length, 0);
    params.set("panel", "stash");
    ctx.savedProject = { ...savedProject, headerContext: { role: "viewer" } };
    assert.equal(region.shouldLoadStyles(ctx), true);
    region.mount(ctx);
    assert.equal(slot.nodes.length, 2);
    assert.equal(slot.querySelectorAll("[data-xrestore]").length, 0);
    assert.equal(slot.querySelectorAll("[data-more]").length, 0);
    dispose();
  }
});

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
    assert.equal(root.one("[data-strel]").getAttribute("aria-valuetext"), null);
  }
});

test("verified roles on Stash with the From the script view get it", () => {
  const params = query => new URLSearchParams(query);
  assert.equal(z68View(params("panel=stash&stash-view=script")), "script");
  assert.equal(z68View(params("panel=stash")), null);
  assert.equal(z68Template(sample(), params("panel=stash&stash-view=script")), few);
  assert.equal(z68Template(blank("producer"), params("panel=stash&stash-view=script")), empty);
  assert.equal(z68Template(blank("viewer"), params("panel=stash&stash-view=script")), empty);
  assert.equal(z68Template(sample(), params("stash-view=script")), null);
  assert.equal(z68Template(sample(), params("panel=stash")), null);
});

test("Extras uses the real Stash address and preserves project, sorting and fragment", () => {
  const original = "https://local.example/next/?project=p&panel=comments&z56-state=sorting#row";
  const stash = original.replace("panel=comments", "panel=stash");
  const script = stash.replace("#row", "&stash-view=script#row");
  assert.equal(viewAddress(original, "script"), script);
  assert.equal(viewAddress(script, "notes"), stash);
  assert.equal(viewAddress(script, "all"), stash);
  for (const panel of ["library", "comments", "role-producer", "role-viewer", "administrator"]) {
    const query = new URLSearchParams("panel=" + panel + "&stash-view=script&role=producer");
    assert.equal(z68View(query), null, panel);
    assert.equal(z68Template(sample(), query), null, panel);
  }
  const scriptParams = new URL(script).searchParams;
  assert.equal(z68View(scriptParams), "script");
  assert.equal(z68Template(sample(), scriptParams), few);
  scriptParams.set("role", "producer");
  assert.equal(z68Template(blank("viewer"), scriptParams), empty, "read-only view is based on the receipt, not the address");
});

test("Without a writable owner Restore and ⋯ are inert; the shared size, picker and filter are live", () => {
  const picks = [], filters = [], preferences = createViewPreferences();
  preferences.set("stash", 160);
  const saved = sample(), before = structuredClone(saved);
  const root = renderZ68(dom, "1280x800", saved, { section: "all", pick: view => picks.push(view), filter: key => filters.push(key), preferences });
  for (const control of [...root.querySelectorAll("[data-xrestore]"), ...root.querySelectorAll("[data-more]")]) {
    for (const name of ["disabled", "tabindex"]) assert.equal(control.getAttribute(name), null, name);
    assert.ok(control.hasAttribute("data-z68-unwired"));
    assert.equal(control.fire("click").defaultPrevented, true);
  }
  const slider = root.one("[data-strel]");
  assert.equal(slider.value, "160");
  assert.equal(slider.hasAttribute("data-z68-unwired"), false);
  assert.equal(slider.fire("keydown", { key: "ArrowRight" }).defaultPrevented, false);
  assert.equal(slider.fire("pointerdown").defaultPrevented, false);
  assert.equal(root.one("[data-tree]").style.zoom, "1.6");
  slider.value = "80";
  slider.fire("change");
  assert.equal(preferences.get().stash, 80);
  assert.equal(root.one("[data-tree]").style.zoom, "0.8");
  assert.equal(root.one("[data-stashctl]").style.zoom, undefined);
  slider.fire("dblclick");
  assert.equal(slider.value, "100");
  assert.deepEqual(saved, before);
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
  const before = globalThis.structuredClone(document);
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
  const params = new URLSearchParams("panel=stash&stash-view=script");
  for (const role of ["producer", "editor", "viewer", "researcher", undefined]) {
    const saved = { headerContext: { role }, head: { document } };
    assert.equal(z68Template(saved, params), ["producer", "editor", "viewer", "researcher"].includes(role) ? few : null);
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
  const invalid = globalThis.structuredClone(saved);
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
      return alter({ status: 200, body: { projectId: document.projectId, revision: 0, digest, document: globalThis.structuredClone(document) } });
    } };
  };
  const page = fake();
  const result = await provisionZ68Fixture(page, { baseProjectId });
  const emptyPage = fake();
  const isolatedEmpty = await provisionZ68EmptyFixture(emptyPage, { baseProjectId });
  assert.notEqual(isolatedEmpty.projectId, result.projectId);
  assert.deepEqual(projectZ68(isolatedEmpty.saved.document).counts, { notes: 4, script: 0, all: 4 });
  assert.deepEqual(projectZ68(result.saved.document).counts, { notes: 5, script: 6, all: 10 });
  assert.equal(emptyPage.calls.length, 2);
  assert.equal(result.saved.document.projectId, result.projectId);
  assert.equal(page.calls.length, 2);
  await assert.rejects(provisionZ68Fixture(fake(response => ({ ...response, status: 403 })), { baseProjectId }));
  await assert.rejects(provisionZ68Fixture(fake(response => ({ ...response, body: { ...response.body, digest: "wrong" } })), { baseProjectId }));
  await assert.rejects(provisionZ68Fixture(fake(response => ({ ...response, body: { ...response.body, document: { ...response.body.document, stash: [] } } })), { baseProjectId }));
});

// #1681: the isolated measurement fixtures use the same persisted shapes as
// these regressions, never design-only data in the product projection.
const fixtureId = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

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
  const { document } = fourOrdinaryItems();
  const before = globalThis.structuredClone(document);
  const expected = { notes: 4, script: 0, all: 4 };
  assert.deepEqual(projectZ68(document).counts, expected);
  assertTabs(document, expected);
  assert.deepEqual(document, before);
});

test("#1681 few: ordinary compact footage does not become a visual-only script row; the nested extra overlaps Notes", async () => {
  const { document, clip } = fourOrdinaryItems({ few: true });
  const before = globalThis.structuredClone(document);
  const expected = { notes: 5, script: 5, all: 9 };
  const model = projectZ68(document);
  assert.deepEqual(model.counts, expected);
  assert.equal(model.extras.some(item => item.id === clip.id), false);
  assertTabs(document, expected);
  assert.deepEqual(document, before);
});

test("#1681 frozen Research quote without a script gap remains in Notes/All, not a fabricated script extra", async () => {
  const { document, note } = fourOrdinaryItems();
  document.stashResearchItems = [{
    id: fixtureId(805000), sectionId: null, noteRowId: note.id, kind: "quote",
    quote: { researchQuoteId: fixtureId(805001), researchProjectId: fixtureId(805002),
      researchSourceId: fixtureId(805003), researchQuoteVersion: 1,
      displayText: "Frozen display wording", spokenText: "Original spoken wording",
      speakerName: "Synthetic speaker", speakerTitle: "", citationText: "Synthetic citation",
      italicSpan: null, templateRevision: "template-v1" },
    background: null,
  }];
  const before = globalThis.structuredClone(document);
  const expected = { notes: 5, script: 0, all: 5 };
  assert.deepEqual(projectZ68(document).counts, expected);
  assertTabs(document, expected);
  assert.deepEqual(document, before);
});

test("#1681 note-owned footage contributes once to Notes and All, not to From the script", async () => {
    const { document, note, clip } = fourOrdinaryItems();
    document.stash = document.stash.filter(bundle => bundle.rows[0].id !== clip.id);
    document.stashOutline = document.stashOutline.filter(entry => entry.rowId !== clip.id);
    note.attachedFootage = { clip };
    const before = globalThis.structuredClone(document);
    const expected = { notes: 4, script: 0, all: 4 };
    assert.deepEqual(projectZ68(document).counts, expected);
    assertTabs(document, expected);
    assert.deepEqual(document, before);
  });

test("#1681 a compact clip returned from a Draft row has a saved row gap, not an invented word anchor", async () => {
    const { document, clip, ordinaryClip } = polishedFewFixture();
    const before = globalThis.structuredClone(document);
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
      assert.equal(root.one("[data-z68-no-thumbnail]").textContent, "No thumbnail");
      assert.equal(root.one("[data-clipopen]").querySelectorAll("img").length, 0);
      assert.match(item.aria, /0:07, logged 0:08–0:15/u);
    }
    assert.deepEqual(document, before);
  });

test("Extras visual-only summaries prefer a saved placement label over the source filename", () => {
  const saved = sample();
  saved.head.document.stash.find(bundle => bundle.id === "b-vo").rows[0].payload = { displayName: "Wake close-up" };
  const visual = projectZ68(saved.head.document).blocks.flatMap(block => block.items).find(item => item.id === "v1");
  assert.equal(visual.text, "Wake close-up · 0:06");
  assert.equal(visual.sum, "Visual-only row “Wake close-up”");
  assert.equal(visual.aria, "From Arrival. Visual-only row “Wake close-up”. After “The ferry comes round the…”");
});

test("direct Restore captures the displayed exact gap, complete group and no unproven cue", async () => {
  const { captureExtraRestore, originalExtraGap } = await import("../../packages/project-service-host/browser/next/z68-extras-model.js");
  const document = sample().head.document;
  const gap = (sectionId, afterRowId, beforeRowId) => ({ sectionId, afterRowId, beforeRowId });
  assert.deepEqual(originalExtraGap(document, gap("h2", "a2", null)), gap("h1", "a2", null));
  assert.deepEqual(originalExtraGap(document, gap("h1", null, "a2")), gap("h1", "a1", "a2"));
  assert.deepEqual(originalExtraGap(document, gap("h3", "lost", null)), gap("h3", null, null));
  assert.equal(originalExtraGap(document, gap("gone", "a2", null)), null);
  assert.equal(originalExtraGap(document, gap("h2", "lost", "g1")), null);
  assert.equal(originalExtraGap(document, {}), null);
  const group = captureExtraRestore(document, "m1");
  assert.deepEqual(group.rowIds, ["m1", "m2"]);
  assert.equal(group.groupId, "g");
  assert.equal(group.kind, "place_stash_group");
  assert.equal(captureExtraRestore(document, "m2"), null, "not a second independent item");
  assert.equal(captureExtraRestore(document, "r1").kind, "place_stash_rows");
  assert.deepEqual(captureExtraRestore(document, "r1").destination, gap("h1", "a2", null));
  assert.equal(captureExtraRestore(document, "v1").kind, "restore_stash_rows");
  assert.equal(captureExtraRestore(document, "l1"), null);
  assert.equal(captureExtraRestore(document, "d1"), null);
  const changed = structuredClone(document);
  changed.stash.find(bundle => bundle.id === "b-grp").rows.pop();
  changed.stash.push({ id: "other", rows: [row("m2", "Second of the pair.")], originalGap: gap("h2", "g1", null) });
  assert.equal(captureExtraRestore(changed, "m1"), null, "mixed origins cannot prove one group destination");
});

test("writable Restore sends the captured intent, not a recaptured source; read-only cannot dispatch", () => {
  const saved = sample(), calls = [];
  const root = renderZ68(dom, sizes[0], saved, { writable: true, restore: (intent, item) => calls.push([intent, item.id]) });
  const controls = root.querySelectorAll("[data-xrestore]");
  assert.equal(controls[0].hasAttribute("data-z68-unwired"), false);
  saved.head.document.stash[1].originalGap.afterRowId = "changed-after-render";
  controls[0].fire("click");
  assert.equal(calls[0][1], "v1");
  assert.deepEqual(calls[0][0].rowIds, ["v1"]);
  assert.deepEqual(calls[0][0].destination, { sectionId: "h1", afterRowId: "a1", beforeRowId: "a2" });
  controls[1].fire("click");
  assert.deepEqual(calls[1][0].rowIds, ["m1", "m2"]);
  controls[3].fire("click");
  assert.equal(calls.length, 2, "Sorting fallback cannot mutate directly");
  const locked = renderZ68(dom, sizes[0], saved, { writable: false, restore: () => assert.fail("read-only dispatch") });
  assert.equal(locked.querySelectorAll("[data-xrestore]").length, 0);
  assert.equal(locked.querySelectorAll("[data-more]").length, 0);
  const viewer = renderZ68(dom, sizes[0], { ...saved, headerContext: { role: "viewer" } }, { writable: true, restore: () => assert.fail("Viewer dispatch") });
  assert.equal(viewer.querySelectorAll("[data-xrestore]").length, 0);
});

test("live Extras Restore tolerates peer prose but refuses changed source or original gap", async () => {
  for (const scenario of ["peer", "classic", "gap", "source"]) {
    const savedProject = sample(), slot = new Element("div"), calls = [], alerts = [];
    Object.assign(savedProject.head.document.stash[1].rows[0].researchClip,
      { researchProjectId: "rp", clipId: "c", clipVersion: 2 });
    const head = structuredClone(savedProject.head.document);
    savedProject.project = { projectId: "p" };
    savedProject.scriptActions = { state: () => ({ document: head }), captureCurrent: () => () => true,
      headers: () => ({ "X-VERA-Authoring": "1", "X-VERA-CSRF": "synthetic" }),
      request: async (path, options) => {
        assert.equal(path, "/authoring/projects/p/research-choices/v1");
        assert.equal(options.method, "GET");
        assert.equal(options.headers["X-VERA-CSRF"], "synthetic");
        return Response.json({ kind: "current", occurrenceId: "v1", researchProjectId: "rp", clipId: "c",
          saved: { clipVersion: 2 } });
      } };
    const href = "https://example.test/next/?panel=stash&stash-view=script";
    const document = { ...dom, defaultView: { location: { href }, alert: message => alerts.push(message) } };
    const edits = { writable: true, live: scenario !== "classic", state: () => ({ document: head }),
      placement: async intent => { calls.push(intent); return { ok: true }; } };
    region.mount({ document, params: new URL(href).searchParams, savedProject, edits, viewport: () => sizes[0],
      requireSlot: () => slot, defer() {}, onResize() {} });
    head.activeDraft.blocks.find(block => block.id === "a1").text += " peer";
    if (scenario === "gap") head.activeDraft.blocks.splice(head.activeDraft.blocks.findIndex(block => block.id === "a2"), 0, row("new", "New row"));
    if (scenario === "source") head.stash.find(bundle => bundle.rows.some(row => row.id === "v1")).rows[0].text = "changed";
    slot.nodes[1].querySelectorAll("[data-xrestore]")[0].fire("click");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, scenario === "peer" ? 1 : 0, scenario + ": " + alerts.join("; "));
    if (scenario === "peer") assert.deepEqual(calls[0].destination, { sectionId: "h1", afterRowId: "a1", beforeRowId: "a2" });
  }
});

test("Extras menu separates idle, held and placed commands; group identity is exact", async () => {
  const { captureExtraSource, sameExtraSource, extraMenuItems, extraTransferOperations } =
    await import("../../packages/project-service-host/browser/next/z68-extras-model.js");
  const doc = sample().head.document;
  const group = captureExtraSource(doc, "m1");
  assert.deepEqual(group.ids, ["m1", "m2"]);
  const menuActions = extraMenuItems(doc, "m1", null, true);
  assert.match(menuActions[0].sub, /^(Back|Its place)/);
  assert.equal(menuActions[1].sub, "Choose a different row");
  const trigger = dom.createElementNS("", "button");
  trigger.setAttribute("data-more", "m1");
  trigger.setAttribute("aria-label", "Actions");
  const menu = renderExtraMenu(dom, trigger, menuActions);
  assert.equal(menu.getAttribute("role"), "menu");
  assert.equal(menu.querySelectorAll("[data-sact]").length, 4);
  assert.deepEqual(menu.querySelectorAll("[data-z68-action-sub]").map(node => node.textContent), menuActions.slice(0, 2).map(item => item.sub));
  assert.deepEqual(menuActions.map(item => item.key),
    ["restore-extra", "elsewhere", "duplicate-extra", "delete"]);
  assert.deepEqual(extraMenuItems(doc, "m1", {}, true).map(item => item.key), ["add-extra"]);
  assert.deepEqual(extraMenuItems(doc, "m1", { held: [group] }, true).map(item => item.key), ["choose", "cancel-extra"]);
  assert.deepEqual(extraMenuItems(doc, "m1", { placed: ["m1"] }, true).map(item => item.key), ["cancel-extra"]);
  assert.deepEqual(extraMenuItems(doc, "m1", null, false), []);
  const gap = { sectionId: "h3", afterRowId: null, beforeRowId: null };
  assert.deepEqual(extraTransferOperations(doc, group, { gap }, () => "unused"),
    { kind: "command", command: { kind: "place_stash_group", groupId: "g", destination: gap } });
  // Keep the representative and order resolvable: a change inside the second
  // member must independently invalidate the captured group's saved snapshot.
  const edited = structuredClone(doc);
  edited.stash.flatMap(bundle => bundle.rows).find(row => row.id === "m2").text += " Peer edit.";
  const currentGroup = captureExtraSource(edited, "m1");
  assert.deepEqual(currentGroup.ids, group.ids);
  assert.equal(currentGroup.groupId, group.groupId);
  assert.notEqual(currentGroup.snapshot, group.snapshot);
  assert.equal(sameExtraSource(edited, group), false, "changed member invalidates a still-resolvable group");
  assert.equal(extraTransferOperations(edited, group, { gap }, () => "unused"), null);
  doc.stashGroups[0].rowIds.reverse();
  assert.equal(sameExtraSource(doc, group), false);
  assert.equal(extraTransferOperations(doc, group, { gap }, () => "unused"), null);
});

test("visual choice captures exact spoken IDs and refuses a changed row or missing duration", async () => {
  const { captureExtraSource, extraCueSelection, extraTransferOperations } =
    await import("../../packages/project-service-host/browser/next/z68-extras-model.js");
  const doc = sample().head.document;
  doc.id = "doc"; doc.projectId = "project";
  const target = doc.activeDraft.blocks[1];
  Object.assign(target, { text: "One two", state: "active", version: 1,
    tokens: [{ id: "one", startOffset: 0, endOffset: 3 }, { id: "two", startOffset: 4, endOffset: 7 }],
    primaryVisualSequence: { version: 1 } });
  doc.stashOutline.find(entry => entry.rowId === "v1").kind = "clip";
  const source = captureExtraSource(doc, "v1");
  const cue = extraCueSelection(doc, target.id, "one", "two");
  assert.ok(cue);
  const batch = extraTransferOperations(doc, source, { cue }, () => "slot");
  assert.deepEqual(batch.operations.map(item => item.command.kind), ["insert_stash_visual", "attach_visual_to_words"]);
  assert.equal(batch.operations[1].expectedSequenceVersion, 2);
  assert.equal(batch.operations[1].command.endTokenId, "two");
  const gap = { sectionId: "h3", afterRowId: null, beforeRowId: null };
  assert.equal(extraTransferOperations(doc, source, { gap }, () => "slot"), null);
  const row = doc.stash.flatMap(bundle => bundle.rows).find(row => row.id === "v1");
  row.visualOnlyTiming = { kind: "visual_only", selectedSourceRange: { startFrame: 2, durationFrames: 12 } };
  const bounded = captureExtraSource(doc, "v1");
  assert.equal(extraTransferOperations(doc, bounded, { gap }, () => "slot")?.command.kind, "place_stash_rows");
  row.visualOnlyTiming.selectedSourceRange.durationFrames = 0;
  assert.equal(extraTransferOperations(doc, captureExtraSource(doc, "v1"), { gap }, () => "slot"), null);
  delete row.visualOnlyTiming;
  target.version++;
  assert.equal(extraTransferOperations(doc, source, { cue }, () => "slot"), null);
  target.tokens[1].spoken = false;
  assert.equal(extraCueSelection(doc, target.id, "one", "two"), null);
});

test("TL1107 asks per saved occurrence, not per Research source; Cancel writes nothing", async () => {
  const { captureExtraSource } = await import("../../packages/project-service-host/browser/next/z68-extras-model.js");
  const { extraResearchUses, resolveExtraResearch } = await import("../../packages/project-service-host/browser/next/z68-research.js");
  const doc = sample().head.document;
  const row = doc.stash[1].rows[0];
  Object.assign(row.researchClip, { researchProjectId: "rp", clipId: "c", clipVersion: 2 });
  row.additionalVisuals = [{ payload: { payloadId: "child" }, researchClip: { ...row.researchClip } }];
  const source = captureExtraSource(doc, "v1"), requests = [], notices = [], before = structuredClone(doc);
  assert.deepEqual(extraResearchUses(doc, source).map(use => use.id), ["v1", "child"]);
  const compare = async id => {
    requests.push(id);
    return { kind: "update_available", occurrenceId: id, researchProjectId: "rp", clipId: "c",
      saved: { clipVersion: 2, startMs: 2000, endMs: 8000 }, changed: { clipVersion: 3, startMs: 3000, endMs: 9000 } };
  };
  const result = await resolveExtraResearch({ source, state: () => ({ document: doc, revision: 1 }), compare,
    decide: async notice => { notices.push(notice.use.id); return notices.length === 1 ? "update" : "cancel"; } });
  assert.deepEqual(requests, ["v1", "child"]);
  assert.deepEqual(notices, requests);
  assert.equal(result.ok, false);
  assert.deepEqual(doc, before);
});

test("Use is remembered with the item and writes nothing; Keep and an unknown source never offer it", async () => {
  const { captureExtraSource, sameExtraSource } = await import("../../packages/project-service-host/browser/next/z68-extras-model.js");
  const { resolveExtraResearch, confirmSortingSources } = await import("../../packages/project-service-host/browser/next/z68-research.js");
  const doc = sample().head.document;
  Object.assign(doc.stash[1].rows[0].researchClip, { researchProjectId: "rp", clipId: "c", clipVersion: 2 });
  const source = captureExtraSource(doc, "v1"), before = structuredClone(doc);
  const view = { kind: "update_available", occurrenceId: "v1", researchProjectId: "rp", clipId: "c",
    saved: { clipVersion: 2, startMs: 2000, endMs: 8000 }, changed: { clipVersion: 3, startMs: 3000, endMs: 9000 } };
  const args = { source, state: () => ({ document: doc, revision: 5 }), compare: async () => view };
  assert.deepEqual((await resolveExtraResearch({ ...args, decide: async () => "keep" })).updates, []);
  const unknown = await resolveExtraResearch({ ...args, compare: async () => null, decide: async notice => {
    assert.equal(notice.view, null); return "keep";
  } });
  assert.deepEqual([unknown.ok, unknown.updates], [true, []]);
  assert.equal((await resolveExtraResearch({ ...args, compare: async () => ({ ...view, clipId: "wrong" }),
    decide: async notice => { assert.equal(notice.view, null); return "update"; } })).ok, false);
  const result = await resolveExtraResearch({ ...args, decide: async () => "update" });
  assert.deepEqual([result.ok, result.updates], [true, [view]]);
  assert.deepEqual(doc, before);
  assert.ok(sameExtraSource(doc, result.source), "the item with its choice is still the saved item");

  // Before Accept it is read again: the same offer is not asked twice, a newer one is.
  const again = decide => resolveExtraResearch({ ...args, source: result.source, decide });
  assert.deepEqual((await again(() => assert.fail("already chosen"))).updates, [view]);
  const newer = { ...view, changed: { clipVersion: 4, startMs: 4000, endMs: 9000 } };
  let asked = 0;
  const keep = await resolveExtraResearch({ ...args, source: result.source, compare: async () => newer,
    decide: async () => { asked++; return "keep"; } });
  assert.deepEqual([asked, keep.updates], [1, []]);
  const saved = sample(), used = [];
  saved.project = { projectId: "p" };
  saved.scriptActions = { state: () => ({ document: doc }), captureCurrent: () => () => true, headers: () => ({}),
    request: async () => Response.json(view) };
  assert.equal(await confirmSortingSources({ alert: assert.fail }, saved, [result.source], (...choice) => used.push(choice)), true);
  assert.deepEqual(used, [["v1", [view]]]);
});

test("region Research wiring refuses missing capabilities and stale page ownership before Sorting acceptance", async () => {
  const { captureExtraSource } = await import("../../packages/project-service-host/browser/next/z68-extras-model.js");
  const { confirmSortingSources } = await import("../../packages/project-service-host/browser/next/z68-research.js");
  const saved = sample(), doc = saved.head.document, alerts = [];
  Object.assign(doc.stash[1].rows[0].researchClip, { researchProjectId: "rp", clipId: "c", clipVersion: 2 });
  const source = captureExtraSource(doc, "v1");
  const view = { alert: text => alerts.push(text) };
  saved.project = { projectId: "p" };
  assert.equal(await confirmSortingSources(view, saved, [source]), false);
  let current = true;
  saved.scriptActions = { state: () => ({ document: doc }), captureCurrent: () => () => current,
    headers: () => ({ "X-VERA-Authoring": "1" }), request: async () => {
      current = false;
      return Response.json({ kind: "current", occurrenceId: "v1", researchProjectId: "rp", clipId: "c",
        saved: { clipVersion: 2 } });
    } };
  assert.equal(await confirmSortingSources(view, saved, [source]), false);
  assert.match(alerts[0], /could not be verified/u);
  assert.match(alerts[1], /saved item changed/u);
});

test("mounted Extras shares the relative size and updates without rebuilding the filtered tree", () => {
  const slot = new Element("div"), preferences = createViewPreferences();
  const document = { ...dom, defaultView: { location: { href: "https://example.test/next/?panel=stash&stash-view=script" } } };
  const savedProject = sample();
  let dispose;
  const ctx = { document, savedProject, viewPreferences: preferences,
    params: new URLSearchParams("panel=stash&stash-view=script"), viewport: () => sizes[0],
    requireSlot: () => slot, defer: fn => { dispose = fn; }, onResize() {} };
  region.mount(ctx);
  let root = slot.nodes[1];
  const filter = root.one("[data-xsec]");
  // The fixture's filter event moves focus after the ordinary re-render.
  {
    filter.value = "h1";
    filter.fire("change");
    root = slot.nodes[1];
    const slider = root.one("[data-strel]"), tree = root.one("[data-tree]");
    preferences.set("stash", 180);
    assert.equal(root.one("[data-xsec]").value, "h1");
    assert.equal(slot.nodes[1], root);
    assert.equal(slider.value, "180");
    assert.equal(tree.style.zoom, "1.8");
    slider.value = "85";
    slider.fire("input");
    assert.equal(preferences.get().stash, 85);
    assert.equal(root.one("[data-xsec]").value, "h1");
    dispose();
    preferences.set("stash", 150);
    assert.equal(slider.value, "85");
  }
});


test("From the script pending rows are separate from saved counts and have only Put back", async () => {
  const { extraMenuItems } = await import("../../packages/project-service-host/browser/next/z68-extras-model.js");
  const saved = blank("editor");
  const state = { writable: true, busy: false, held: [], placed: [], pendingOut: [{ bundleId: "out", rowIds: ["p"] }],
    document: { stash: [{ id: "out", rows: [row("p", "Pending text")] }] } };
  saved.sortTrial = { read: () => state };
  const calls = [];
  for (const viewport of sizes) {
    const root = renderZ68(dom, viewport, saved, { writable: true, trial: state, putBack: id => calls.push(id) });
    assert.equal(root.querySelectorAll("[data-z56-pending-out]").length, 1);
    assert.match(root.textContent, /Leaves the script when you accept/u);
    const more = root.one("[data-z56-pending-more]");
    more.fire("click");
    assert.deepEqual(root.querySelectorAll("[data-sact]").map(node => node.textContent), ["Put back in the list"]);
    // Chromium fires focusout synchronously when the focused menu is removed.
    // Re-entering remove() on the same node would abort the Put back callback.
    const card = root.one("[data-z56-pending-out]");
    card.contains = target => target === card || card.querySelectorAll("button").includes(target);
    const menu = root.one("[data-z56-pending-menu]");
    const remove = menu.remove.bind(menu);
    let removing = false;
    menu.remove = () => {
      assert.equal(removing, false, "must not remove the focused menu recursively");
      removing = true;
      card.fire("focusout", { relatedTarget: null });
      remove();
    };
    root.one("[data-sact]").fire("click");
    assert.equal(more.getAttribute("aria-expanded"), "false");
    assert.equal(root.querySelectorAll("[data-z56-pending-menu]").length, 0);
  }
  assert.deepEqual(calls, ["p", "p"]);
  assert.equal(projectZ68(saved.head.document).counts.script, 0);
  assert.deepEqual(extraMenuItems(saved.head.document, "p", state, true), [{ key: "put-back", label: "Put back in the list", wired: true }]);
  assert.deepEqual(extraMenuItems(saved.head.document, "p", state, false), []);
});
