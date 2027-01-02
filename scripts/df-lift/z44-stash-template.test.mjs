/* global URL, URLSearchParams */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, readdir } from "node:fs/promises";
import * as populated from "../../packages/project-service-host/browser/next/z44-stash-populated.generated.js";
import * as empty from "../../packages/project-service-host/browser/next/z44-stash-empty.generated.js";
import { z44Elements, z44Inert, z44Part, z44Template, renderZ44Shell } from "../../packages/project-service-host/browser/next/z44-stash.js";
import libraryRegion from "../../packages/project-service-host/browser/next/96-z40-library.region.js";
import region from "../../packages/project-service-host/browser/next/98-z44-stash.region.js";
import { orderedStyles } from "../../packages/project-service-host/browser/next/region-runtime.js";
import { assertSeedOwners } from "./seed-dispatch.mjs";

class Element {
  constructor(tag, text = "") { this.tag = tag; this.text = text; this.nodes = []; this.attrs = {}; this.style = {}; this.events = new Map(); }
  get textContent() { return this.text + this.nodes.map(child => child.textContent).join(""); }
  set textContent(value) { this.text = value; this.nodes = []; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  removeAttribute(name) { delete this.attrs[name]; }
  get localName() { return this.tag; }
  addEventListener(name, fn) { this.events.set(name, fn); }
  fire(name) { this.events.get(name)?.({ preventDefault() {}, stopPropagation() {} }); }
  focus() { dom.activeElement = this; }
  get ownerDocument() { return dom; }
  get isConnected() { return Boolean(this.parent); }
  getClientRects() { return this.isConnected ? [{}] : []; }
  scrollIntoView() { this.scrolledIntoView = true; }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.nodes.push(node); } }
  prepend(node) { node.remove(); node.parent = this; this.nodes.unshift(node); }
  before(node) { node.remove(); node.parent = this.parent; this.parent.nodes.splice(this.parent.nodes.indexOf(this), 0, node); }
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

test("shell binds actual count or true empty state, not prototype data; only unrelated controls are inert", () => {
  for (const viewport of sizes) {
    const saved = receipt(rows);
    const original = JSON.stringify(saved);
    assert.equal(z44Template(saved, "stash"), populated);
    const root = renderZ44Shell(dom, viewport, saved, populated);
    assert.equal(root.getAttribute("data-df-variant"), viewport);
    assert.equal(root.querySelectorAll("[data-breakdown]")[0].textContent, "2 rows");
    assert.equal(root.querySelectorAll("[data-empty]").length, 0);
    assert.deepEqual(root.querySelectorAll("[data-sitem]").map(node => node.getAttribute("data-sitem")), ["saved-first", "saved-second"]);
    assert.match(root.textContent, /First saved text/);
    assert.match(root.textContent, /Second saved text/);
    assert.equal(root.querySelectorAll("[data-tree]")[0].getAttribute("role"), "tree");
    // Unwired as r36 draws them (z44-stash-r36.test.mjs covers the behaviour).
    for (const button of root.querySelectorAll("button")) {
      assert.equal(button.getAttribute("type"), "button");
      assert.equal(button.getAttribute("aria-disabled"), null);
      assert.ok(button.hasAttribute("data-z44-unwired"));
    }
    for (const input of root.querySelectorAll("input")) {
      assert.equal(input.getAttribute("disabled"), null);
      assert.equal(input.hasAttribute("data-z44-unwired"), !input.hasAttribute("data-strel"));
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
  for (const role of ["viewer", "researcher"]) {
    const saved = receipt(rows, role);
    assert.equal(z44Template(saved, "stash"), populated);
    const root = renderZ44Shell(dom, sizes[0], saved, populated, true);
    assert.equal(root.querySelectorAll("[data-sitem]").length, 2);
    assert.match(root.textContent, /First saved text/);
    for (const marker of ["data-more", "data-open", "data-addsplit", "data-addsec", "data-done"])
      assert.equal(root.querySelectorAll("[" + marker + "]").length, 0);
  }
  for (const role of [null, "unknown", "owner", "administrator"]) {
    assert.equal(z44Template(receipt(rows, role), "stash"), null);
  }
  assert.equal(z44Template(null, "stash"), null);
  assert.equal(z44Template(receipt(rows, null), "stash"), null);
  assert.equal(z44Template(receipt([{ id: "duplicate" }, { id: "duplicate" }]), "stash"), null);
});

test("descriptor owns only its two mounted siblings; resize follows sidePanel and cleanup preserves siblings", async () => {
  const first = new Element("aside");
  const sibling = new Element("div");
  first.append(sibling);
  let slot = first, viewport = sizes[0], resize, cleanup;
  const savedProject = receipt(rows);
  const ctx = { document: dom, savedProject, params: new URLSearchParams("panel=stash"),
    viewport: () => viewport, requireSlot(name) { assert.equal(name, "sidePanel"); return slot; },
    onResize(fn) { resize = fn; }, defer(fn) { cleanup = fn; } };
  assert.equal(region.styleOrder, 144);
  assert.deepEqual(orderedStyles([region, libraryRegion]), [...libraryRegion.styles, "z44-stash-base.generated.css", "z44-stash.css"]);
  assert.deepEqual(region.sharedStyles, ["z40-library-header.generated.css", "z40-library.css"]);
  assert.deepEqual(region.styleStates(ctx), [populated]);
  region.mount(ctx);
  const [oldTitle, oldRoot] = first.nodes.slice(1);
  assert.deepEqual(first.nodes, [sibling, oldTitle, oldRoot]);
  assert.equal(oldTitle.getAttribute("data-df-lift"), "z40-library-header");
  assert.match(oldTitle.textContent, /Stash/);
  const close = oldTitle.querySelectorAll("[data-cmt-side-close]")[0];
  assert.equal(close.getAttribute("data-z40-unwired"), null);
  assert.equal(close.getAttribute("data-z40-side-close"), "1");
  assert.equal(close.getAttribute("disabled"), null);
  assert.equal(close.getAttribute("aria-label"), "Close the sidebar. Drafts are kept.");
  slot = new Element("aside");
  slot.append(...first.nodes.slice());
  viewport = sizes[1];
  resize();
  assert.equal(slot.nodes[0], sibling);
  assert.equal(slot.nodes.length, 3);
  assert.notEqual(slot.nodes[1], oldTitle);
  assert.notEqual(slot.nodes[2], oldRoot);
  for (const node of slot.nodes.slice(1)) assert.equal(node.getAttribute("data-df-variant"), viewport);
  cleanup();
  assert.deepEqual(slot.nodes, [sibling]);
  const pending = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z44.json", import.meta.url), "utf8"));
  assert.equal(pending.schemaVersion, 1);
  assert.equal(pending.regions.length, 5);
  // controls and ending are locked with #1155's accepted differences (z44-accepted.test.mjs).
  const locked = new Set(["s03.dfz-z44-stash.controls", "s03.dfz-z44-stash.ending"]);
  for (const item of pending.regions) {
    assert.equal(item.status, locked.has(item.id) ? "locked" : "pending");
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
    assert.deepEqual(items.map(node => node.querySelectorAll("[data-done]")[0]?.checked), [false, true, false, undefined, undefined]);
    assert.equal(root.querySelectorAll("[data-foottitle]")[0].textContent, "Actual attached clip0:02 · logged 0:00–0:02");
    assert.match(root.querySelectorAll("[data-clipopen]")[0].textContent, /Actual standalone clip.*Logged range unavailable/);
    assert.equal(root.querySelectorAll("[data-unavail]").length, 0);
    assert.equal(root.querySelectorAll("[data-z44-group]").length, 1);
    assert.equal(root.querySelectorAll("[data-z44-group]")[0].querySelectorAll("[data-sitem]").length, 2);
    assert.match(items[1].querySelectorAll("[data-z44-research-id]")[0].textContent, /Actual saved quote/);
    assert.deepEqual(root.querySelectorAll("[data-z44-section-index]").map(node => node.getAttribute("data-z44-section-index")), ["1", "2"]);
    assert.deepEqual(root.querySelectorAll("[data-sechead]").map(node => node.textContent), ["▾Actual section7", "▾Actual empty0"]);
    assert.match(root.textContent, /No items yet\. Drag items here, or use \+ Note\./);
    assert.equal(JSON.stringify(saved), original);
  }
});

test("#2430 only exact verified preview buttons bypass inert listeners in a writable Stash", () => {
  const pin = { researchProjectId: "11111111-2222-4333-8444-555555555555",
    clipId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", clipVersion: 3 };
  const saved = receipt([
    { id: "note", text: "A note", attachedFootage: { clip: { id: "attachment", researchClip: { ...pin } } } },
    { id: "clip", researchClip: { ...pin } },
    { id: "unverified", researchClip: { ...pin, clipVersion: 0 } },
  ]);
  saved.head.document.stashOutline = [["note", "note"], ["clip", "clip"], ["unverified", "clip"]]
    .map(([rowId, kind]) => ({ rowId, kind, parentRowId: null, sectionId: null }));
  const original = structuredClone(saved);
  for (const viewport of sizes) {
    const root = renderZ44Shell(dom, viewport, saved, populated, true);
    const [clip, unavailable] = root.querySelectorAll("[data-clipopen]");
    const [thumb] = root.querySelectorAll("[data-footthumb]");
    const [title] = root.querySelectorAll("[data-foottitle]");
    for (const [control, rowId] of [[clip, "clip"], [thumb, "attachment"], [title, "attachment"]]) {
      assert.equal(control.getAttribute("data-z44-preview-row"), rowId);
      assert.ok(control.hasAttribute("data-z44-preview-identity"));
      assert.equal(control.getAttribute("type"), "button");
      assert.equal(control.hasAttribute("disabled"), false);
      assert.equal(control.hasAttribute("data-z44-unwired"), false);
      assert.equal(control.events.has("click"), false);
    }
    assert.equal(thumb.getAttribute("data-footthumb"), "note");
    assert.equal(title.getAttribute("data-foottitle"), "note");
    assert.equal(thumb.getAttribute("data-z44-preview-identity"), title.getAttribute("data-z44-preview-identity"));
    assert.equal(unavailable.hasAttribute("data-z44-preview-identity"), false);
    assert.equal(unavailable.hasAttribute("disabled"), true);
    assert.equal(unavailable.hasAttribute("data-z44-readonly-content"), true);
    assert.match(unavailable.getAttribute("title"), /no verified Research version/);
    assert.equal(unavailable.hasAttribute("data-z44-unwired"), false);
    assert.equal(root.querySelectorAll("[data-open]")[0].hasAttribute("data-z44-unwired"), false);
    for (const role of ["producer", "viewer", "researcher"]) {
      const readonly = renderZ44Shell(dom, viewport, { ...saved, headerContext: { role } }, populated, role !== "producer");
      for (const marker of ["data-clipopen", "data-footthumb", "data-foottitle"]) {
        const buttons = readonly.querySelectorAll("[" + marker + "]");
        assert.ok(buttons.length);
        for (const button of buttons) {
          assert.equal(button.hasAttribute("disabled"), true);
          assert.equal(button.hasAttribute("data-z44-unwired"), false);
          assert.match(button.getAttribute("title"), /read-only session/);
        }
      }
    }
  }
  assert.deepEqual(saved, original);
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

test("only wired writable Stash triggers are connected; saved row provenance comes from its original gap", () => {
  const saved = receipt([rows[0]]);
  saved.head.document.activeDraft = { blocks: [{ id: "section1", type: "section", title: "Opening" }] };
  saved.head.document.stash[0].originalGap = { sectionId: "section1", afterRowId: null, beforeRowId: null };
  saved.head.document.stashSections = [{ id: "later", title: "Later", rowIds: [] }];
  for (const viewport of sizes) {
    const root = renderZ44Shell(dom, viewport, saved, populated, true);
    const trigger = root.querySelectorAll("[data-more]")[0];
    assert.equal(trigger.hasAttribute("data-z44-unwired"), false);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    const wired = ["data-open", "data-more", "data-addnote", "data-addnotemenu", "data-addsec", "data-secmorest", "data-secnote", "data-secclip"];
    for (const marker of wired) assert.equal(root.querySelectorAll("[" + marker + "]").length, 1, marker);
    for (const button of root.querySelectorAll("button")) {
      assert.equal(button.hasAttribute("data-z44-unwired"), !wired.some(marker => button.hasAttribute(marker)));
    }
    assert.equal(root.querySelectorAll("[data-r32from]")[0].textContent, "From Opening");
    const readonly = renderZ44Shell(dom, viewport, saved, populated, false);
    assert.ok(readonly.querySelectorAll("[data-more]")[0].hasAttribute("data-z44-unwired"));
    for (const marker of ["data-open", "data-addsec", "data-secmorest"]) {
      assert.ok(readonly.querySelectorAll("[" + marker + "]")[0].hasAttribute("data-z44-unwired"), marker);
    }
    for (const role of ["viewer", "researcher"]) {
      const restricted = structuredClone(saved);
      restricted.headerContext.role = role;
      const view = renderZ44Shell(dom, viewport, restricted, populated, true);
      for (const marker of ["data-addsec", "data-secmorest"]) assert.equal(view.querySelectorAll("[" + marker + "]").length, 0, role + ": " + marker);
    }
  }
});

test("Find and Replace stay unavailable without an authorized recovery controller", () => {
  for (const writable of [true, false]) {
    const root = new Element("div");
    for (const marker of ["data-stfind", "data-streplace"]) {
      const button = new Element("button");
      button.setAttribute(marker, "row");
      root.append(button);
    }
    z44Inert(root, writable);
    for (const button of root.querySelectorAll("button")) {
      assert.equal(button.hasAttribute("data-z44-unwired"), true);
      assert.match(button.getAttribute("data-unavailable-condition"), /^stash\.(find|replace)-source\.unavailable$/u);
    }
  }
});

test("#2271 only confirmed missing standalone local clips expose the approved recovery controls", () => {
  const clip = { type: "visual_only", id: "missing", version: 1,
    payload: { pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: "local" } },
    visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 12, durationFrames: 20 } } };
  const other = structuredClone(clip); other.id = "other"; other.payload.source.mediaReferenceId = "other-file";
  const saved = receipt([clip, other]);
  saved.head.document.stashOutline = [clip, other].map(row => ({ rowId: row.id, kind: "clip", parentRowId: null, sectionId: null }));
  const before = JSON.stringify(saved), actions = [];
  const file = { fileId: "local", kind: "video", original: "missing" };
  const recovery = { files: [file, { fileId: "other-file", kind: "video", original: "available" }],
    find: (entry, original) => actions.push(["find", entry.rowId, original.fileId]),
    replace: (entry, original) => actions.push(["replace", entry.rowId, original.fileId]) };
  for (const viewport of sizes) {
    const root = renderZ44Shell(dom, viewport, saved, populated, true, new Map(), undefined, null, null, null, null, recovery);
    assert.equal(root.querySelectorAll("[data-unavail]").length, 1);
    for (const marker of ["data-stfind", "data-streplace"]) {
      const buttons = root.querySelectorAll("[" + marker + "]");
      assert.equal(buttons.length, 1);
      assert.equal(buttons[0].getAttribute(marker), "missing");
      assert.equal(buttons[0].hasAttribute("data-z44-unwired"), false);
      buttons[0].fire("click");
    }
    const readonly = renderZ44Shell(dom, viewport, saved, populated, false, new Map(), undefined, null, null, null, null, { files: recovery.files });
    assert.ok(readonly.querySelectorAll("[data-stfind]")[0].hasAttribute("data-z44-unwired"));
    const checking = renderZ44Shell(dom, viewport, saved, populated, true, new Map(), undefined, null, null, null, null,
      { ...recovery, files: [{ ...file, original: "checking" }] });
    assert.equal(checking.querySelectorAll("[data-stfind]").length, 0);
  }
  assert.deepEqual(actions, Array(2).fill([["find", "missing", "local"], ["replace", "missing", "local"]]).flat());
  assert.equal(JSON.stringify(saved), before);
});

test("group folding is personal, retains focus and survives viewport redraw without editing the saved model", async () => {
  const saved = receipt(rows);
  saved.head.document.stashOutline = rows.map(row => ({ rowId: row.id, kind: "row", parentRowId: null, sectionId: null }));
  saved.head.document.stashGroups = [{ id: "group", rowIds: rows.map(row => row.id) }];
  const before = JSON.stringify(saved), slot = new Element("aside");
  let viewport = sizes[0], resize, cleanup;
  const ctx = { document: dom, savedProject: saved, edits: { writable: true }, params: new URLSearchParams("panel=stash"),
    viewport: () => viewport, requireSlot: () => slot, onResize(fn) { resize = fn; }, defer(fn) { cleanup = fn; } };
  await region.mount(ctx);
  const fold = () => slot.querySelectorAll("[data-z44-group-fold]")[0];
  assert.equal(fold().getAttribute("aria-expanded"), "true");
  assert.equal(slot.querySelectorAll("[data-sitem]").length, 2);
  fold().fire("click");
  assert.equal(fold().getAttribute("aria-expanded"), "false");
  assert.equal(slot.querySelectorAll("[data-sitem]").length, 1);
  assert.equal(dom.activeElement, fold());
  viewport = sizes[1]; resize();
  assert.equal(fold().getAttribute("aria-expanded"), "false");
  cleanup(); await region.mount(ctx);
  assert.equal(fold().getAttribute("aria-expanded"), "false");
  fold().fire("click");
  assert.equal(slot.querySelectorAll("[data-sitem]").length, 2);
  assert.equal(dom.activeElement, fold());
  assert.equal(JSON.stringify(saved), before);
  cleanup();
});

test("named section folds independently, keeps focus through resize, and never writes the saved model", async () => {
  const saved = receipt(rows);
  saved.head.document.stashSections = [{ id: "ending", title: "Ending ideas", rowIds: [] }];
  saved.head.document.stashOutline = rows.map((row, index) => ({ rowId: row.id, kind: "row",
    parentRowId: null, sectionId: index ? null : "ending" }));
  const before = JSON.stringify(saved), slot = new Element("aside");
  let viewport = sizes[0], resize, cleanup;
  const ctx = { document: dom, savedProject: saved, edits: { writable: true }, params: new URLSearchParams("panel=stash"),
    viewport: () => viewport, requireSlot: () => slot, onResize(fn) { resize = fn; }, defer(fn) { cleanup = fn; } };
  await region.mount(ctx);
  const fold = () => slot.querySelectorAll("[data-z44-section-fold]")[0];
  assert.equal(fold().getAttribute("aria-expanded"), "true");
  assert.equal(fold().hasAttribute("data-z44-unwired"), false);
  fold().fire("click");
  assert.equal(fold().getAttribute("aria-expanded"), "false");
  assert.equal(slot.querySelectorAll("[data-sitem]").length, 1);
  assert.equal(dom.activeElement, fold());
  viewport = sizes[1]; resize();
  assert.equal(fold().getAttribute("aria-expanded"), "false");
  fold().fire("click");
  assert.equal(slot.querySelectorAll("[data-sitem]").length, 2);
  assert.equal(JSON.stringify(saved), before);
  cleanup();
});


test("All Stash overlays verified pending rows without increasing durable count or wiring ordinary actions", () => {
  const saved = receipt(rows);
  const state = { writable: true, busy: false, pendingOut: [{ bundleId: "pending", rowIds: ["p"] }],
    document: { stash: [{ id: "pending", rows: [{ id: "p", text: "Pending row" }] }] } };
  saved.sortTrial = { read: () => state };
  const calls = [];
  for (const viewport of sizes) {
    const root = renderZ44Shell(dom, viewport, saved, populated, false, new Map(), undefined, null, state, id => calls.push(id));
    assert.equal(root.querySelectorAll("[data-breakdown]")[0].textContent, "2 rows");
    assert.deepEqual(root.querySelectorAll("[data-sitem]").map(node => node.getAttribute("data-sitem")), ["p", "saved-first", "saved-second"]);
    assert.equal(root.querySelectorAll("[data-ostashdrop]").length, 1);
    const more = root.querySelectorAll("[data-z56-pending-more]")[0];
    assert.equal(more.hasAttribute("data-z44-unwired"), false);
    more.fire("click");
    const menu = root.querySelectorAll("[data-z56-pending-menu]")[0];
    assert.equal(menu.querySelectorAll("[data-sact]").length, 1);
    const action = menu.querySelectorAll("[data-sact]")[0];
    assert.equal(action.textContent, "Put back in the list");
    action.fire("click");
    assert.equal(root.querySelectorAll("[data-z56-pending-menu]").length, 0);
  }
  assert.deepEqual(calls, ["p", "p"]);
  assert.deepEqual(saved.head.document.stash[0].rows, rows);
});

test("#2429 note disclosure is personal, read-only, retains nested folds and reveals comment ancestors", async () => {
  const outline = [
    ["parent", "note", null, "s"], ["child", "note", "parent", "s"],
    ["grandchild", "note", "child", "s"], ["target", "row", "grandchild", "s"],
    ["member", "row", "grandchild", "s"], ["sibling", "note", "parent", "s"],
    ["other", "note", null, "s"], ["other-child", "note", "other", "s"],
    ["outside", "note", null, null],
  ];
  const saved = receipt(outline.map(([id]) => ({ id, text: "Same note" })));
  Object.assign(saved.head.document, {
    id: "d", projectId: "p",
    stashSections: [{ id: "s", title: "Section", rowIds: [] }],
    stashOutline: outline.map(([rowId, kind, parentRowId, sectionId]) => ({ rowId, kind, parentRowId, sectionId })),
    stashGroups: [{ id: "g", rowIds: ["target", "member"] }],
  });
  const original = JSON.stringify(saved);
  const mount = async (savedProject, edits) => {
    const slot = new Element("aside");
    let viewport = sizes[0], resize, cleanup;
    const ctx = { document: dom, savedProject, edits, params: new URLSearchParams("panel=stash"),
      viewport: () => viewport, requireSlot: () => slot, onResize(fn) { resize = fn; }, defer(fn) { cleanup = fn; } };
    await region.mount(ctx);
    const find = (marker, id) => slot.querySelectorAll("[" + marker + "]").find(node => node.getAttribute(marker) === id);
    return { slot, ctx, find, fold: id => find("data-z44-note-fold", id),
      ids: () => slot.querySelectorAll("[data-sitem]").map(node => node.getAttribute("data-sitem")),
      resize: () => { viewport = sizes[1]; resize(); }, dispose: () => cleanup() };
  };
  const owner = { writable: true }, editor = await mount(saved, owner);
  const viewerSaved = JSON.parse(original);
  viewerSaved.headerContext.role = "viewer";
  const viewerBefore = JSON.stringify(viewerSaved);
  const viewer = await mount(viewerSaved, { writable: false });
  const all = ["outside", "parent", "child", "grandchild", "target", "member", "sibling", "other", "other-child"];
  assert.deepEqual(editor.ids(), all);
  assert.deepEqual(viewer.ids(), all);
  const assertState = (h, id, expanded) => {
    const button = h.fold(id), item = h.find("data-sitem", id);
    assert.ok(button);
    assert.equal(button.localName, "button");
    assert.equal(button.getAttribute("type"), "button");
    assert.equal(button.hasAttribute("data-z44-unwired"), false);
    assert.equal(button.getAttribute("aria-expanded"), String(expanded));
    assert.equal(item.getAttribute("aria-expanded"), String(expanded));
    assert.equal(button.getAttribute("aria-label"), (expanded ? "Collapse" : "Expand") + " items under “Same note”");
    assert.equal(button.textContent, expanded ? "▾" : "▸");
  };
  assertState(editor, "parent", true);
  editor.find("data-z44-group-fold", "g").fire("click");
  editor.fold("grandchild").fire("click");
  editor.fold("child").fire("click");
  editor.fold("parent").fire("click");
  assert.deepEqual(editor.ids(), ["outside", "parent", "other", "other-child"]);
  assertState(editor, "parent", false);
  assert.equal(dom.activeElement, editor.fold("parent"));
  editor.resize();
  assert.equal(dom.activeElement, editor.fold("parent"));
  assertState(editor, "parent", false);
  assert.deepEqual(viewer.ids(), all);
  viewer.fold("other").fire("click");
  assertState(viewer, "other", false);
  assert.equal(viewer.slot.querySelectorAll("[data-more]").length, 0);
  assert.deepEqual(editor.ids(), ["outside", "parent", "other", "other-child"]);
  editor.fold("parent").fire("click");
  assertState(editor, "child", false);
  assert.deepEqual(editor.ids(), ["outside", "parent", "child", "sibling", "other", "other-child"]);
  editor.fold("child").fire("click");
  assertState(editor, "grandchild", false);
  editor.fold("grandchild").fire("click");
  assert.equal(editor.find("data-z44-group-fold", "g").getAttribute("aria-expanded"), "false");
  editor.fold("other").fire("click");
  editor.fold("grandchild").fire("click");
  editor.fold("child").fire("click");
  editor.fold("parent").fire("click");
  editor.find("data-z44-section-fold", "s").fire("click");
  assert.deepEqual(editor.ids(), ["outside"]);
  assert.equal(saved.revealCommentStash("member"), true);
  assert.deepEqual(editor.ids(), all.slice(0, -1));
  assertState(editor, "other", false);
  for (const id of ["parent", "child", "grandchild"]) assertState(editor, id, true);
  assert.equal(editor.find("data-z44-group-fold", "g").getAttribute("aria-expanded"), "true");
  assert.equal(dom.activeElement, editor.find("data-sitem", "member"));
  assert.ok(dom.activeElement.hasAttribute("data-comment-destination"));
  assert.ok(dom.activeElement.scrolledIntoView);
  editor.dispose();
  await region.mount(editor.ctx);
  assertState(editor, "other", false);
  editor.dispose();
  const switched = JSON.parse(original);
  switched.head.document.projectId = "new-project";
  const different = await mount(switched, owner);
  assertState(different, "other", true);
  different.dispose();
  viewer.dispose();
  assert.equal(JSON.stringify(saved), original);
  assert.equal(JSON.stringify(viewerSaved), viewerBefore);
});
