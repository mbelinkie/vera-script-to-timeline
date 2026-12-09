import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, readdir } from "node:fs/promises";
import * as populated from "../../packages/project-service-host/browser/next/z44-stash-populated.generated.js";
import * as empty from "../../packages/project-service-host/browser/next/z44-stash-empty.generated.js";
import { z44Elements, z44Part, z44Template, renderZ44Shell } from "../../packages/project-service-host/browser/next/z44-stash.js";
import region from "../../packages/project-service-host/browser/next/98-z44-stash.region.js";
import { orderedStyles } from "../../packages/project-service-host/browser/next/region-runtime.js";
import { assertSeedOwners } from "./seed-dispatch.mjs";

class Element {
  constructor(tag, text = "") { this.tag = tag; this.text = text; this.nodes = []; this.attrs = {}; }
  get textContent() { return this.text + this.nodes.map(child => child.textContent).join(""); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  removeAttribute(name) { delete this.attrs[name]; }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.nodes.push(node); } }
  remove() { if (this.parent) { this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1); this.parent = undefined; } }
  querySelectorAll(selector) {
    const match = node => selector.startsWith("[") ? node.hasAttribute(selector.slice(1, -1)) : node.tag === selector;
    return this.nodes.flatMap(node => [...(match(node) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
}
const dom = {
  createElementNS: (_, tag) => new Element(tag),
  createTextNode: text => new Element("#text", text),
};
const receipt = (rows = [], role = "producer") => ({
  headerContext: { role },
  head: { document: { schemaVersion: "script-document/v2", stash: rows.length ? [{ rows }] : [] } },
});
const rows = [{ id: "saved-first", text: "First saved text" }, { id: "saved-second", text: "Second saved text" }];
const sizes = ["1280x800", "1024x768"];

test("both settled family variants expose full reusable control, tree, section and row parts", () => {
  for (const viewport of sizes) {
    for (const template of [populated, empty]) {
      assert.equal(template.family, "z44-stash");
      assert.equal(template.styleFiles.base, "z44-stash-base.generated.css");
      assert.equal(z44Part(template, viewport, "data-cmt-stash").path, "0");
      assert.ok(z44Elements(template.variants[viewport].tree).every(node =>
        !Object.hasOwn(node.attrs ?? {}, "data-cmt-side-close") &&
        !Object.hasOwn(node.attrs ?? {}, "data-cmt-sidebar")));
      assert.ok(z44Part(template, viewport, "data-stashctl").path);
      assert.ok(z44Part(template, viewport, "data-tree").path);
      for (const marker of ["data-breakdown", "data-addnote", "data-addnotemenu", "data-addsec", "data-hidedone", "data-strel"]) {
        assert.ok(z44Part(template, viewport, marker));
      }
    }
    const tree = z44Part(populated, viewport, "data-tree");
    const nodes = z44Elements(tree);
    const withMarker = marker => nodes.filter(node => Object.hasOwn(node.attrs ?? {}, marker));
    assert.equal(withMarker("data-block").length, 3);
    assert.equal(withMarker("data-sitem").length, 7);
    assert.equal(withMarker("data-foot").length, 1);
    assert.equal(withMarker("data-clipopen").length, 2);
    assert.equal(withMarker("data-unavail").length, 1);
    assert.equal(z44Elements(z44Part(empty, viewport, "data-tree")).length, 1);
    assert.ok(z44Part(empty, viewport, "data-empty"));
  }
});

test("shell binds actual count or true empty state, not prototype data; controls are inert", () => {
  for (const viewport of sizes) {
    const saved = receipt(rows);
    const original = JSON.stringify(saved);
    assert.equal(z44Template(saved, "stash"), populated);
    const root = renderZ44Shell(dom, viewport, saved, populated);
    assert.equal(root.getAttribute("data-df-variant"), viewport);
    assert.equal(root.querySelectorAll("[data-breakdown]")[0].textContent, "2 items · 0 notes · 0 clips · 2 saved rows");
    assert.equal(root.querySelectorAll("[data-empty]").length, 0);
    assert.deepEqual(root.querySelectorAll("[data-sitem]").map(node => node.getAttribute("data-sitem")), ["saved-first", "saved-second"]);
    assert.match(root.textContent, /First saved text/);
    assert.match(root.textContent, /Second saved text/);
    assert.equal(root.querySelectorAll("[data-tree]")[0].getAttribute("role"), "tree");
    for (const button of root.querySelectorAll("button")) {
      assert.equal(button.getAttribute("type"), "button");
      assert.equal(button.getAttribute("aria-disabled"), "true");
      assert.equal(button.getAttribute("tabindex"), "-1");
      assert.equal(button.getAttribute("aria-haspopup"), null);
    }
    for (const input of root.querySelectorAll("input")) {
      assert.equal(input.getAttribute("disabled"), "");
      assert.equal(input.getAttribute("tabindex"), "-1");
    }
    const slider = root.querySelectorAll("[data-strel]")[0];
    assert.equal(slider.getAttribute("type"), "range");
    assert.equal(slider.value, "100");
    assert.equal(root.querySelectorAll("[data-hidedone]")[0].checked, false);
    assert.equal(JSON.stringify(saved), original);
    const genuineEmpty = receipt();
    assert.equal(z44Template(genuineEmpty, "stash"), empty);
    const emptyRoot = renderZ44Shell(dom, viewport, genuineEmpty, empty);
    assert.equal(emptyRoot.querySelectorAll("[data-breakdown]")[0].textContent, "Nothing in Stash");
    assert.match(emptyRoot.querySelectorAll("[data-empty]")[0].textContent, /^Stash is empty/);
  }
  assert.equal(z44Template(receipt(rows), "default"), null);
  assert.equal(z44Template(receipt(rows), "comments"), null);
  assert.equal(z44Template(receipt(rows, "viewer"), "stash"), null);
  assert.equal(z44Template(null, "stash"), null);
  assert.equal(z44Template(receipt(rows, null), "stash"), null);
  assert.equal(z44Template(receipt([{ id: "duplicate" }, { id: "duplicate" }]), "stash"), null);
});

test("descriptor owns exactly the shared header and body; resize and cleanup preserve foreign siblings", async () => {
  for (const [savedProject, template, count] of [
    [receipt(rows), populated, "2 items · 0 notes · 0 clips · 2 saved rows"],
    [receipt(), empty, "Nothing in Stash"],
    [receipt(rows, "editor"), populated, "2 items · 0 notes · 0 clips · 2 saved rows"],
  ]) {
    const first = new Element("aside");
    const sibling = new Element("div");
    first.append(sibling);
    let slot = first, viewport = sizes[0], resize, cleanup;
    const ctx = { document: dom, savedProject, params: new URLSearchParams("z11-state=stash"),
      viewport: () => viewport, requireSlot(name) { assert.equal(name, "sidePanel"); return slot; },
      onResize(fn) { resize = fn; }, defer(fn) { cleanup = fn; } };
    assert.equal(region.styleOrder, 144);
    assert.deepEqual(orderedStyles([region]), ["z44-stash-base.generated.css"]);
    assert.deepEqual(region.styleStates(ctx), [template]);
    const assertPair = () => {
      assert.equal(slot.nodes.length, 3);
      const [foreign, header, body] = slot.nodes;
      assert.equal(foreign, sibling);
      assert.equal(header.getAttribute("data-df-lift"), "z40-library-header");
      assert.equal(header.getAttribute("data-df-variant"), viewport);
      assert.equal(header.nodes[0].textContent, "Stash");
      assert.equal(body.getAttribute("data-df-lift"), template === populated ? "z44-stash-populated" : "z44-stash-empty");
      assert.equal(body.getAttribute("data-df-variant"), viewport);
      assert.equal(body.getAttribute("data-cmt-stash"), "1");
      assert.equal(body.querySelectorAll("[data-breakdown]")[0].textContent, count);
      assert.equal(body.querySelectorAll("[data-cmt-side-close]").length, 0);
      const closes = slot.querySelectorAll("[data-cmt-side-close]");
      assert.equal(closes.length, 1);
      assert.equal(closes[0].parent, header);
      assert.equal(closes[0].getAttribute("aria-disabled"), "true");
      assert.equal(closes[0].getAttribute("disabled"), "");
      assert.equal(closes[0].tabIndex, -1);
      return [header, body];
    };
    region.mount(ctx);
    const [oldHeader, oldBody] = assertPair();
    slot = new Element("aside");
    slot.append(...first.nodes.slice()); // Z12 transfers every child.
    viewport = sizes[1];
    resize();
    const [header, body] = assertPair();
    assert.notEqual(header, oldHeader);
    assert.notEqual(body, oldBody);
    assert.equal(oldHeader.parent, undefined);
    assert.equal(oldBody.parent, undefined);
    assert.deepEqual(first.nodes, []);
    cleanup();
    cleanup();
    assert.deepEqual(slot.nodes, [sibling]);
  }
  for (const [savedProject, state] of [
    [receipt(rows, "viewer"), "stash"], [receipt(rows, null), "stash"],
    [null, "stash"], [receipt([{ id: "same" }, { id: "same" }]), "stash"],
    [receipt(rows), "default"], [receipt(rows), "comments"],
  ]) {
    const reject = () => assert.fail("refused Stash must not mount anything");
    const ctx = { savedProject, params: new URLSearchParams("z11-state=" + state),
      requireSlot: reject, defer: reject, onResize: reject, viewport: reject };
    assert.deepEqual(region.styleStates(ctx), []);
    region.mount(ctx);
  }
  const recipe = JSON.parse(await readFile(new URL("./regions/z44.lift.json", import.meta.url), "utf8"));
  const args = recipe.commands[0].args;
  assert.equal(args[args.indexOf("--selector") + 1], '[data-cmt-stash="1"]');
  const pending = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z44.json", import.meta.url), "utf8"));
  assert.equal(pending.schemaVersion, 1);
  assert.equal(pending.regions.length, 5);
  for (const item of pending.regions) {
    assert.equal(item.status, "pending");
    assert.match(item.id, /z44/);
    assert.deepEqual(item.viewports, sizes);
  }
  assertSeedOwners(await readdir(new URL(".", import.meta.url)), await readdir(new URL("../../packages/project-service-host/browser/next/", import.meta.url)));
});

test("lifted saved section, note, attached clip, nested completion, group and research render at both sizes", () => {
  const saved = receipt([
    { id: "parent", text: "Actual parent", attachedFootage: { clip: { id: "attached", researchClip: {
      video: { title: "Actual attached clip" }, loggedSelection: { exportStartMs: 0, exportEndMs: 2000 },
    } } } },
    { id: "child", text: "Actual child", stashChecklist: { completed: true } },
    { id: "clip", researchClip: { video: { title: "Actual standalone clip" } } },
    { id: "first", text: "Actual member one" }, { id: "second", text: "Actual member two" },
  ]);
  const document = saved.head.document;
  document.stashSections = [{ id: "section", title: "Actual section", rowIds: [] }, { id: "empty", title: "Actual empty", rowIds: [] }];
  document.stashOutline = [
    ["parent", "note", null], ["child", "note", "parent"], ["clip", "clip", "child"],
    ["first", "row", null], ["second", "row", null],
  ].map(([rowId, kind, parentRowId]) => ({ rowId, kind, parentRowId, sectionId: "section" }));
  document.stashGroups = [{ id: "group", rowIds: ["first", "second"] }];
  document.stashResearchItems = [{ id: "quote", kind: "quote", sectionId: "section", noteRowId: "child",
    quote: { displayText: "Actual saved quote" } }];
  const original = JSON.stringify(saved);
  for (const viewport of sizes) {
    const root = renderZ44Shell(dom, viewport, saved, populated);
    const items = root.querySelectorAll("[data-sitem]");
    assert.deepEqual(items.map(node => node.getAttribute("data-sitem")), ["parent", "child", "clip", "first", "second"]);
    assert.deepEqual(items.map(node => node.getAttribute("aria-level")), ["1", "2", "3", "1", "1"]);
    assert.deepEqual(items.map(node => node.querySelectorAll("[data-done]")[0].checked), [false, true, false, false, false]);
    assert.equal(root.querySelectorAll("[data-foottitle]")[0].textContent, "Actual attached clip2.0 s");
    assert.match(root.querySelectorAll("[data-clipopen]")[0].textContent, /Actual standalone clip.*Logged range unavailable/);
    assert.equal(root.querySelectorAll("[data-unavail]").length, 0);
    assert.equal(root.querySelectorAll("[data-z44-group]").length, 1);
    assert.equal(root.querySelectorAll("[data-z44-group]")[0].querySelectorAll("[data-sitem]").length, 2);
    assert.match(items[1].querySelectorAll("[data-z44-research-id]")[0].textContent, /Actual saved quote/);
    assert.deepEqual(root.querySelectorAll("[data-z44-section-index]").map(node => node.getAttribute("data-z44-section-index")), ["1", "2"]);
    assert.deepEqual(root.querySelectorAll("[data-sechead]").map(node => node.textContent), ["▾Actual section7", "▾Actual empty0"]);
    assert.match(root.textContent, /No items in this section/);
    assert.equal(JSON.stringify(saved), original);
  }
});

test("a genuine empty Stash retains saved headings without manufacturing items", () => {
  const saved = receipt();
  saved.head.document.stashSections = [{ id: "heading", title: "Retained heading", rowIds: [] }];
  for (const viewport of sizes) {
    const root = renderZ44Shell(dom, viewport, saved, empty);
    assert.equal(root.querySelectorAll("[data-sitem]").length, 0);
    assert.match(root.querySelectorAll("[data-empty]")[0].textContent, /Stash is empty/);
    assert.match(root.querySelectorAll("[data-sechead]")[0].textContent, /Retained heading/);
  }
});
