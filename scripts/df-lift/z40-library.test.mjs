/* global URL, URLSearchParams */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import * as header from "../../packages/project-service-host/browser/next/z40-library-header.generated.js";
import * as quotes from "../../packages/project-service-host/browser/next/z40-library-quotes-list.generated.js";
import * as footage from "../../packages/project-service-host/browser/next/z40-library-footage-list.generated.js";
import { renderLibraryControls, renderLibraryHeader, renderLibraryList } from "../../packages/project-service-host/browser/next/z40-library-controls.js";
import { controlTemplates, mountLibrary, shouldMountLibrary } from "../../packages/project-service-host/browser/next/z40-library.js";
import { mountLibraryQuotes, renderQuoteCard } from "../../packages/project-service-host/browser/next/z42-quotes.js";
import { stateHook } from "./z40-library.measure-state.mjs";
import { audioMarks } from "../../packages/project-service-host/browser/next/library-import-mark.js";
import { discoverStateHooks, resolveState, withMeasurementState } from "./measure-region.mjs";

const walk = node => node.children ? [node, ...node.children.flatMap(walk)] : [];
const content = node => node.text ?? node.children.map(content).join("");
const matches = (node, selector) => {
  if (!selector.startsWith("[")) return node.tag === selector;
  const [key, value] = selector.slice(1, -1).split("=");
  return Object.hasOwn(node.attrs, key) && (value === undefined || node.attrs[key] === value.slice(1, -1));
};
const document = {
  createTextNode: text => ({ text }),
  createElementNS: (_, tag) => ({
    tag, attrs: {}, children: [], listeners: new Map(),
    addEventListener(key, fn) { this.listeners.set(key, fn); },
    focus() {},
    closest(selector) { return selector.split(", ").includes(this.tag) ? this : null; },
    setAttribute(key, value) { this.attrs[key] = value; },
    getAttribute(key) { return this.attrs[key] ?? null; },
    hasAttribute(key) { return Object.hasOwn(this.attrs, key); },
    removeAttribute(key) { delete this.attrs[key]; },
    get parentNode() { return this.parentElement; },
    append(...nodes) { for (const node of nodes) this.insertBefore(node, null); },
    insertBefore(node, reference) {
      if (node.parentElement) node.parentElement.children.splice(node.parentElement.children.indexOf(node), 1);
      node.parentElement = this;
      this.children.splice(reference ? this.children.indexOf(reference) : this.children.length, 0, node);
    },
    remove() {
      if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
      this.parentElement = undefined;
    },
    replaceWith(node) { this.parentElement.insertBefore(node, this); this.remove(); },
    querySelectorAll(selector) {
      return walk(this).slice(1).filter(node => selector.split(", ").some(part => matches(node, part)));
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
  }),
};

test("Z40 binds the design's chrome; all filter controls are available", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const [kind, template] of Object.entries(controlTemplates)) {
      const root = renderLibraryControls(document, viewport, template, { kind, query: "", use: "all", sort: "new" });
      assert.equal(root.attrs["data-df-family"], "z40-library-controls");
      assert.equal(root.attrs["data-df-lift"], `z40-library-controls-${kind === "all" ? "default" : kind}`);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.deepEqual(root.querySelectorAll("[data-q30kind]").map(node => [node.attrs["data-q30kind"], content(node)]),
        [["all", "All"], ["footage", "Footage"], ["quotes", "Quotes"]]);
      assert.equal(root.querySelector("[data-q30kinds]").attrs.role, "radiogroup");
      assert.equal(root.querySelector("[data-q30kinds]").attrs["aria-label"], "Show");
      assert.equal(root.querySelector("[data-fp-q]").attrs.placeholder, "Search titles, transcripts, quotes, speakers, sources");
      assert.equal(root.querySelector("[data-fp-q]").type, "search");
      assert.equal(root.querySelector("[data-fp-q]").value, "");
      const checkbox = root.querySelector("[data-fp-shortcb]");
      assert.equal(checkbox.type, "checkbox");
      assert.equal(checkbox.checked, false);
      assert.match(content(root.querySelector("[data-fp-short]")), /saved in this browser/);
      const slider = root.querySelector("[data-fp-thumb]");
      assert.deepEqual([slider.type, slider.min, slider.max, slider.step, slider.value], ["range", "0", "100", "5", "40"]);
      for (const key of ["data-q30kind", "data-fp-use"]) {
        assert.deepEqual(root.querySelectorAll("[" + key + "]").map(node =>
          [node.attrs[key], node.attrs["aria-checked"]]),
        (key === "data-q30kind" ? ["all", "footage", "quotes"] : ["all", "unused", "used"])
          .map(value => [value, String(value === (key === "data-q30kind" ? kind : "all"))]));
      }
      assert.equal(root.querySelector("[data-fp-use]").parentElement.attrs.role, "radiogroup");
      for (const node of root.querySelectorAll("input, select, button")) assert.equal(node.attrs.disabled, undefined);
      assert.deepEqual(root.querySelectorAll("[data-z40-unwired]").map(node => Object.keys(node.attrs).find(key => key.startsWith("data-fp-"))),
        []);
      for (const node of root.querySelectorAll("[data-z40-unwired]")) assert.equal(node.attrs["aria-disabled"], undefined);
      for (const key of ["data-q30kind", "data-fp-use"]) {
        assert.deepEqual(root.querySelectorAll("[" + key + "]").map(node => node.tabIndex ?? Number(node.attrs.tabindex)),
          (key === "data-q30kind" ? ["all", "footage", "quotes"] : ["all", "unused", "used"])
            .map(value => value === (key === "data-q30kind" ? kind : "all") ? 0 : -1));
      }
      assert.deepEqual(root.querySelector("[data-fp-logger]").querySelectorAll("option").map(content), ["Any logger"]);
      assert.deepEqual(root.querySelector("[data-fp-label]").querySelectorAll("option").map(content), ["Any label"]);
      assert.deepEqual(root.querySelector("[data-fp-sort]").querySelectorAll("option").map(content), ["Newest logged first", "Oldest logged first", "Title A–Z"]);
      for (const [key, value] of [["data-fp-logger", ""], ["data-fp-label", ""], ["data-fp-sort", "new"]]) {
        assert.equal(root.querySelector("[" + key + "]").value, value);
      }
      assert.equal(content(root.querySelector("[data-fp-count]")), "Library count unavailable");
      assert.equal(root.querySelector("[data-fp-count]").attrs.role, "status");
    }
    const title = renderLibraryHeader(document, viewport, header);
    assert.equal(title.attrs["data-df-variant"], viewport);
    assert.match(content(title), /Library/);
    assert.equal(title.querySelector("button").attrs["aria-label"], "Close the sidebar. Drafts are kept.");
    assert.equal(title.querySelector("button").attrs["data-z40-unwired"], undefined);
    assert.equal(title.querySelector("button").attrs.disabled, undefined);
    for (const [template, label] of [[quotes, "Quotes"], [footage, "Project footage"]]) {
      const list = renderLibraryList(document, viewport, template, label);
      assert.equal(list.attrs["aria-label"], label);
      assert.equal(list.children.length, 0);
    }
  }
});

test("the two truthful header lifts share one binding factory and identical normalized artifacts", () => {
  const read = name => readFileSync(new URL("../../packages/project-service-host/browser/next/" + name, import.meta.url), "utf8");
  for (const ext of ["js", "css"]) {
    const normalized = name => read(name + ".generated." + ext).replaceAll(name, "side-panel-header");
    assert.equal(normalized("z40-library-header"), normalized("z45-comments-header"));
  }
  assert.match(read("z40-library-controls.js"), /return renderSidePanelHeader\(document, viewport, template, "Library"\)/);
  assert.match(read("z40-library.js"), /renderLibraryHeader\(ctx.document, viewport, header\)/);
  assert.match(read("z45-comments.js"), /renderSidePanelHeader\(document, viewport, header, "Comments"\)/);
  assert.match(read("98-z44-stash.region.js"), /renderSidePanelHeader\(ctx.document, viewport, header, "Stash"\)/);
});

test("Z40 binds the chosen kind's tree and the filters' search, sort and usage", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const [kind, template] of Object.entries(controlTemplates)) {
      const filters = { kind, query: "west gauge", use: "used", sort: "title" };
      const root = renderLibraryControls(document, viewport, template, filters);
      assert.deepEqual(root.querySelectorAll("[data-q30kind]").map(node => node.attrs["aria-checked"]),
        ["all", "footage", "quotes"].map(value => String(value === kind)));
      assert.deepEqual(root.querySelectorAll("[data-fp-use]").map(node => [node.attrs["aria-checked"], node.tabIndex]),
        [["false", -1], ["false", -1], ["true", 0]]);
      assert.equal(root.querySelector("[data-fp-q]").value, "west gauge");
      assert.equal(root.querySelector("[data-fp-sort]").value, "title");
    }
  }
  assert.deepEqual(Object.keys(controlTemplates), ["all", "footage", "quotes"]);
});

test("Z40 preserves list mounts and foreign panel children across both breakpoints and cleanup", () => {
  const element = tag => document.createElementNS("", tag);
  let panel = element("aside"), viewport = "1280x800";
  const sibling = element("div"), cleanup = [], resizes = [];
  panel.append(sibling);
  const slots = new Map([["sidePanel", panel]]);
  const ctx = { document, slots, savedProject: { headerContext: { role: "producer" } },
    viewport: () => viewport, requireSlot: name => slots.get(name),
    defer: fn => cleanup.push(fn), onResize: fn => resizes.push(fn) };
  mountLibrary(ctx);
  const interior = panel.querySelector("[data-fpanel]");
  const quote = slots.get("libraryQuotes"), footageList = slots.get("libraryFootage");
  const futureCard = element("article");
  quote.append(futureCard);
  assert.equal(panel.querySelectorAll("[data-z40-side-close]").length, 1);
  assert.equal(panel.querySelectorAll("[data-cmt-side-close]").length, 1);
  assert.equal(panel.querySelector("[data-cmt-side-close]"), panel.querySelector("[data-z40-side-close]"));
  assert.equal(panel.querySelector("[data-cmt-side-close]").attrs["data-z40-unwired"], undefined);
  // A close inside a future list belongs to that list, not to the panel owner.
  futureCard.setAttribute("data-cmt-side-close", "1");
  const resize = size => {
    viewport = size;
    const replacement = element("aside");
    replacement.append(...panel.children);
    panel = replacement;
    slots.set("sidePanel", panel);
    resizes.forEach(fn => fn());
    assert.equal(panel.querySelector("[data-fpanel]"), interior);
    assert.equal(slots.get("libraryQuotes"), quote);
    assert.equal(slots.get("libraryFootage"), footageList);
    assert.equal(quote.children[0], futureCard);
    assert.equal(sibling.parentNode, panel);
    for (const node of [interior, quote, footageList]) assert.equal(node.attrs["data-df-variant"], size);
    assert.equal(panel.children.filter(node => node !== interior &&
      (node.querySelector("[data-z40-side-close]") || node.querySelector("[data-cmt-side-close]"))).length, 1);
  };
  resize("1024x768");
  // A subsequently supplied shared header replaces only the Z40 fallback.
  const shared = element("div"), close = element("button");
  close.setAttribute("data-cmt-side-close", "1");
  shared.append(close);
  panel.insertBefore(shared, interior);
  resize("1280x800");
  assert.equal(shared.parentNode, panel);
  assert.equal(panel.children.length, 3);
  cleanup.reverse().forEach(fn => fn());
  assert.deepEqual(panel.children, [sibling, shared]);
  assert.equal(slots.has("libraryQuotes"), false);
  assert.equal(slots.has("libraryFootage"), false);
  assert.equal(slots.get("sidePanel"), panel);
});

test("Z40 counts only authorized listed footage and distinguishes unreadable from empty quotes", () => {
  const panel = document.createElementNS("", "aside");
  const slots = new Map([["sidePanel", panel]]), resizes = [], cleanup = [];
  let viewport = "1280x800", apply;
  const savedProject = { headerContext: { role: "producer" }, libraryFootage: { status: "unavailable" } };
  const ctx = { document: { ...document, defaultView: { MutationObserver: class {
    constructor(callback) { apply = callback; }
    observe() {}
    disconnect() {}
  } } }, slots, savedProject, viewport: () => viewport, requireSlot: key => slots.get(key),
  defer: fn => cleanup.push(fn), onResize: fn => resizes.push(fn) };
  mountLibrary(ctx);
  const count = () => panel.querySelector("[data-fp-count]").textContent;
  const clips = slots.get("libraryFootage"), quoteList = slots.get("libraryQuotes");
  const card = id => {
    const node = document.createElementNS("", "article");
    node.setAttribute("data-z41-card", id);
    return node;
  };
  clips.append(card("actual"), card("foreign"));
  apply();
  assert.equal(count(), "Library count unavailable");
  assert.equal(quoteList.hasAttribute("data-z40-hidden"), true);
  savedProject.libraryFootage = { status: "available", cards: [
    { clipId: "actual", title: "Harbor", transcript: "", loggedAt: null, scriptCount: 1 },
  ] };
  for (const state of ["loading", "unavailable"]) {
    quoteList.setAttribute("data-z42-state", state);
    apply();
    assert.equal(count(), state === "loading" ? "1 clips · 1 used in the script. Click a clip to preview it." : "Library count unavailable");
    assert.equal(quoteList.hasAttribute("data-z40-hidden"), true);
  }
  quoteList.setAttribute("data-z42-state", "available");
  apply();
  assert.equal(count(), "0 quotes · 1 clips · 1 used in the script. Click a clip to preview it.");
  viewport = "1024x768";
  resizes.forEach(fn => fn());
  assert.equal(count(), "0 quotes · 1 clips · 1 used in the script. Click a clip to preview it.");
  savedProject.libraryFootage = { status: "unavailable" };
  apply();
  assert.equal(count(), "Library count unavailable");
  cleanup.reverse().forEach(fn => fn());
});

test("Z40 cannot mount without a saved read or overwrite an existing list owner", () => {
  const slots = new Map([["libraryQuotes", {}]]);
  assert.doesNotThrow(() => mountLibrary({ slots }));
  assert.throws(() => mountLibrary({ slots, savedProject: {} }), /Duplicate Library slot/);
  assert.equal(slots.size, 1);
});

test("Z40 preserves the default entry and pins the five measured pending decisions", () => {
  const { regions } = JSON.parse(readFileSync(new URL("../../design/fidelity/regions/z40.json", import.meta.url), "utf8"));
  assert.deepEqual(regions[0], {
    id: "s03.dfz-z40-library.default",
    kind: "region",
    status: "pending",
    authority: "s03-r30",
    reference: { design: "s03-r36", entry: "default" },
    state: "s03.default",
    viewports: ["1280x800", "1024x768"],
    design: { selector: "[data-cmt-sidebar]" },
    app: { state: "next-project", title: "Harbor Lights Explainer", selector: "#next-side-panel" },
    note: "Whole Library sidebar; default is the seeded read-only frame. Catalog results and non-default states are not inferred from saved placements. Stays pending (#1568): the sidebar root is 2 px shorter in the app (610.42 vs 608.42 at 1280x800, 580 vs 578 px captured at 1024x768). That is a box height, not glyph rasterisation, so it is named here and not excepted.",
  });
  assert.deepEqual(regions.slice(1).map(({ state, status, note }) => [state, status, note]), [
    ["s03.library-quotes", "pending",
      "Whole Library sidebar, Show Quotes on the populated authorized seed; stays pending after Linux measurement (#1753): 1280x800: 340x610 equal raster bounds, 26,680 changed pixels, 2,065 structure differences; 1024x768: 300x580 equal raster bounds, 23,894 changed pixels, 2,072 structure differences. The retained hidden footage/card DOM and filter option inventory differ (145 design vs 352 app elements); the sidebar aria-label also differs. No whole-sidebar exception."],
    ["s03.library-footage", "pending",
      "Whole Library sidebar, Show Footage on the populated authorized seed; stays pending after Linux measurement (#1753): 1280x800: 340x610 equal raster bounds, 47,148 changed pixels, 5,873 structure differences; 1024x768: 300x580 equal raster bounds, 31,264 changed pixels, 5,868 structure differences. The retained hidden quote/card DOM and filter option inventory differ (295 design vs 352 app elements); the sidebar aria-label also differs. No whole-sidebar exception."],
    ["s03.library-empty", "pending",
      "Whole Library sidebar, confirmed empty authorized clip and quote catalog; stays pending after Linux measurement (#1753): 1280x800: 340x610 equal raster bounds, 1,379 changed pixels, 14 structure differences; 1024x768: 300x580 equal raster bounds, 1,277 changed pixels, 14 structure differences. The app retains hidden controls/list slots (11 design vs 53 app elements), the interior is 10 px shorter at both sizes, and the sidebar aria-label differs. No whole-sidebar exception."],
    ["s03.library-unavailable", "pending",
      "Whole Library sidebar, picture-service unavailable, with authorized quotes and footage retained; stays pending after Linux measurement (#1753): 1280x800: 340x610 equal raster bounds, 16,516 changed pixels, 6,093 structure differences; 1024x768: 300x580 equal raster bounds, 9,528 changed pixels, 6,094 structure differences. The card/filter tree differs (375 design vs 355 app elements), the interior height differs, and the sidebar aria-label differs. No whole-sidebar exception."],
    ["s03.research-none", "pending",
      "Whole Library sidebar, available authorized catalog with no clips and original quotes retained; stays pending after Linux measurement (#1753): 1280x800: 340x610 equal raster bounds, 92,570 changed pixels, 1,532 structure differences; 1024x768: 300x580 equal raster bounds, 81,818 changed pixels, 1,533 structure differences. The actual zero-clip catalog retains quotes and lacks the reference's dedicated no-footage card; the tree differs (88 design vs 125 app elements). No whole-sidebar exception."],
  ]);
});

test("Z40 measurement hook resolves all six whole-sidebar states", async () => {
  const { regions } = JSON.parse(readFileSync(new URL("../../design/fidelity/regions/z40.json", import.meta.url), "utf8"));
  assert.deepEqual(regions.map(region => region.state), ["s03.default", "s03.library-quotes",
    "s03.library-footage", "s03.library-empty", "s03.library-unavailable", "s03.research-none"]);
  const hooks = await discoverStateHooks();
  for (const region of regions) {
    assert.equal(stateHook.matches(region), true);
    const plan = resolveState(region, hooks);
    assert.equal(region.status, "pending");
    assert.equal(region.app.selector, "#next-side-panel");
    assert.equal(Object.hasOwn(region.app, "unreachable"), false);
    assert.deepEqual(region.viewports, ["1280x800", "1024x768"]);
    if (region.state === "s03.default") {
      assert.deepEqual(plan.query, {});
      assert.match(plan.label, /seeded Library default/);
      assert.equal(typeof plan.verify, "function");
    } else {
      assert.deepEqual(plan.query, {});
      assert.equal(typeof plan.setup, "function");
      assert.equal(typeof plan.verify, "function");
      assert.equal(typeof plan.restore, "function");
      assert.throws(() => resolveState({ ...region, app: { ...region.app,
        unreachable: "The seed cannot reach this state yet." } }, hooks), /declared unreachable but the seeded app reaches it/);
    }
  }
  assert.equal(stateHook.matches({ id: "s03.dfz-z41-library.default" }), false);
});

function kindPage(viewport, fault) {
  let kind = "all", reloads = 0;
  const clicks = [], steps = [];
  const page = {
    evaluate: async () => ({
      head: { version: fault === "head" && kind !== "all" ? 2 : 1 },
      project: { projectId: "timeline" }, libraryStatus: null,
      libraryFootage: { status: "available", projectId: "research", cards: [{ clipId: "f1" }] },
    }),
    locator: selector => ({
      count: async () => 1,
      waitFor: async options => {
        if (selector.includes("next-frame")) assert.equal(options.timeout, 30_000);
        else assert.equal(options.state, "attached");
      },
      getAttribute: async name => {
        if (name === "data-z42-state") return fault === "unavailable" ||
          (fault === "selected-unavailable" && kind !== "all") ? "unavailable" : "available";
        if (name === "data-df-variant") return viewport;
        if (name === "data-df-lift") return selector.includes("data-df-family")
          ? "z40-library-controls-" + (kind === "all" ? "default" : kind) : "z40-library-shell";
        assert.fail("unexpected attribute " + name);
      },
      evaluate: async () => ({
        selected: [fault === "wrong-kind" && kind !== "all" ? "all" : kind],
        footage: [{ id: "f1", text: "Harbor", visible: kind !== "quotes" || fault === "visible" }],
        quotes: [{ id: "q1", text: "Harbor quote", visible: kind !== "footage" }],
        quoteListVisible: kind !== "footage", footageListVisible: true,
        controlsVisible: true, countVisible: true, count: "", statuses: [], legacyCards: 0,
      }),
      click: async () => {
        const match = /^#next-side-panel \[data-q30kind="(all|quotes|footage)"\]$/u.exec(selector);
        assert.ok(match, selector);
        clicks.push(match[1]);
        steps.push("click " + match[1]);
        if (fault === "restore" && match[1] === "all") return;
        kind = match[1];
        if (fault === "click" && kind !== "all") throw new Error("click interrupted");
      },
    }),
    reload: async () => {
      assert.equal(kind, "all", "must not reload a selected kind");
      reloads += 1;
      steps.push("reload");
    },
  };
  return { page, clicks, steps, reloads: () => reloads, selected: () => kind };
}

const wholeKindPlan = kind => stateHook.plan({
  id: "s03.dfz-z40-library.library-" + kind, state: "s03.library-" + kind,
  app: { selector: "#next-side-panel" },
});

test("Z40 whole-sidebar kind capture verifies real card visibility and restores All at both sizes", async () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const kind of ["quotes", "footage"]) {
      const { page, clicks, selected, reloads } = kindPage(viewport);
      await withMeasurementState(wholeKindPlan(kind), { page, viewport }, async () => {
        assert.equal(selected(), kind);
      });
      assert.deepEqual(clicks, [kind, "all"]);
      assert.equal(selected(), "all");
      assert.equal(reloads(), 0);
    }
  }
});

test("Z40 whole-sidebar kind refuses terminal product settlement without reloading before or after selection", async () => {
  const args = { viewport: "1280x800" };
  const terminal = kindPage(args.viewport, "unavailable");
  const before = wholeKindPlan("quotes");
  await assert.rejects(before.setup({ ...args, page: terminal.page }), /quote catalog unavailable/);
  assert.deepEqual(terminal.steps, []);
  assert.equal(terminal.reloads(), 0);

  const selected = kindPage(args.viewport, "selected-unavailable");
  const plan = wholeKindPlan("quotes"), input = { ...args, page: selected.page };
  await plan.setup(input);
  await assert.rejects(plan.verify(input), /quote catalog unavailable/);
  assert.equal(selected.reloads(), 0);
  await plan.restore(input);
  assert.deepEqual(selected.steps, ["click quotes", "click all"]);
  assert.equal(selected.selected(), "all");
});

test("Z40 whole-sidebar kind refuses unavailable, wrong selection, wrong visibility or changed receipt and restores after failure", async () => {
  const viewport = "1280x800";
  for (const [fault, message] of [
    ["unavailable", /settle available/], ["selected-unavailable", /settle available/],
    ["wrong-kind", /wrong selected Library kind/], ["visible", /wrong visible footage/],
    ["head", /changed saved head or catalog/], ["click", /click interrupted/],
  ]) {
    const { page, clicks, selected, reloads } = kindPage(viewport, fault);
    await assert.rejects(withMeasurementState(wholeKindPlan("quotes"), { page, viewport },
      async () => assert.fail("must not capture wrong state")), message);
    assert.deepEqual(clicks, fault === "unavailable" ? [] : ["quotes", "all"]);
    assert.equal(selected(), "all");
    assert.equal(reloads(), 0);
  }
  const { page, clicks } = kindPage(viewport);
  await assert.rejects(withMeasurementState(wholeKindPlan("footage"), { page, viewport }, async () => {
    throw new Error("capture failed");
  }), /capture failed/);
  assert.deepEqual(clicks, ["footage", "all"]);
  const failedRestore = kindPage(viewport, "restore");
  await assert.rejects(withMeasurementState(wholeKindPlan("footage"), { page: failedRestore.page, viewport },
    async () => {}), /wrong seeded state\/template/);
  assert.deepEqual(failedRestore.clicks, ["footage", "all"]);
});

const catalogPlan = variant => {
  const state = { empty: "library-empty", media: "library-unavailable", noClips: "research-none" }[variant];
  return stateHook.plan({ id: "s03.dfz-z40-library." + state, state: "s03." + state,
    app: { selector: "#next-side-panel" } });
};

function catalogPage(viewport, variant, fault) {
  const url = "https://vera.test/next/?project=timeline";
  const routes = new Map(), removed = [], navigation = [];
  const base = "https://vera.test/authoring/research/timeline/projects/research";
  let current = null, attempts = 0;
  const status = () => current === "noClips" ? null : current;
  const hasClips = () => current !== "empty" && current !== "noClips";
  const page = {
    url: () => url,
    evaluate: async () => ({
      head: { version: current && fault === "head" ? 2 : 1 },
      project: { projectId: current && fault === "project" ? "foreign" : "timeline" },
      libraryStatus: current && fault === "receipt-status" ? "denied" : status(),
      libraryFootage: { status: current && fault === "denied" ? "unavailable" : "available",
        projectId: current && fault === "research" ? "foreign" : "research",
        cards: hasClips() ? [{ clipId: "f1" }] : [] },
    }),
    route: async (match, handler) => {
      if (++attempts === 2 && fault === "partial") throw Error("second route refused");
      routes.set(match, handler);
    },
    unroute: async (match, handler) => {
      assert.equal(routes.get(match), handler, "must remove the original pair");
      removed.push(match);
      if (fault === "cleanup" && removed.length === 1) throw Error("unroute refused");
      routes.delete(match);
    },
    goto: async href => {
      assert.equal(href, url);
      navigation.push(href);
      if (fault === "navigation" && navigation.length === 1) throw Error("navigation failed");
      // Model the three distinct responses, using the actual registered matchers.
      const paths = ["/clips", "/quotes?offset=0", "/quotes/q1/thumbnail?version=1"];
      const replies = [];
      for (const path of paths) {
        const hits = [...routes].filter(([match]) => match(new URL(base + path)));
        assert.ok(hits.length <= 1);
        if (hits.length) await hits[0][1]({ fulfill: async reply => replies.push([path, reply.status, JSON.parse(reply.body)]) });
      }
      current = replies.some(([path, code]) => path.includes("/thumbnail") && code === 503) ? "media"
        : replies.some(([path, code, body]) => path.startsWith("/quotes?") && code === 200 && !body.quotes.length) ? "empty"
          : replies.some(([path, code, body]) => path === "/clips" && code === 200 && !body.clips.length) ? "noClips" : null;
      if (navigation.length === 1 && fault !== "partial") assert.equal(current, variant);
    },
    locator: selector => ({
      count: async () => 1,
      waitFor: async () => {},
      getAttribute: async name => {
        if (name === "data-z42-state") return current && fault === "quotes-unavailable" ? "unavailable" : "available";
        if (name === "data-df-variant") return viewport;
        if (name === "data-df-lift") return selector.includes("data-z43-status") ? "z43-" + status()
          : selector.includes("data-df-family") ? "z40-library-controls-default" : "z40-library-shell";
        assert.fail("unexpected attribute " + name);
      },
      evaluate: async () => ({
        selected: ["all"],
        footage: hasClips() ? [{ id: "f1", text: "Harbor", visible: true }] : [],
        quotes: current === "empty" ? [] : [{ id: "q1", text: current && fault === "quote-text" ? "changed" : "Harbor quote", visible: true }],
        quoteListVisible: current !== "empty", footageListVisible: current !== "empty",
        controlsVisible: current !== "empty" || fault === "empty-controls",
        countVisible: current !== "empty", count: current && fault === "count" ? "Library count unavailable" :
          "1 quote · " + Number(hasClips()) + " clips · 0 used in the script. Click a clip to preview it.",
        statuses: status() ? [{ status: fault === "rendered-status" ? "wrong" : status(),
          visible: fault !== "hidden-status", first: true, text: "Status copy" }] : [],
        legacyCards: current && fault === "legacy-card" ? 1 : 0,
      }),
    }),
  };
  return { page, routes, removed, navigation, current: () => current };
}

test("Z40 whole-sidebar catalog variants use real fixture response scopes and restore original catalog at both sizes", async () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const variant of ["empty", "media", "noClips"]) {
      const { page, routes, removed, navigation, current } = catalogPage(viewport, variant);
      await withMeasurementState(catalogPlan(variant), { page, viewport, saved: { version: 1 } }, async () => {
        assert.equal(current(), variant);
        assert.equal(routes.size, variant === "empty" ? 2 : 1);
      });
      assert.equal(current(), null);
      assert.equal(routes.size, 0);
      assert.equal(removed.length, variant === "empty" ? 2 : 1);
      assert.equal(navigation.length, 2);
    }
  }
});

test("Z40 catalog plans refuse false receipt, status and card evidence, and restore after failure", async () => {
  for (const [variant, fault, message] of [
    ["empty", "receipt-status", /wrong Library receipt status/],
    ["empty", "empty-controls", /true !== false/],
    ["media", "head", /changed saved head/],
    ["media", "project", /changed saved head, project or retained cards/],
    ["media", "research", /changed saved head, project or retained cards/],
    ["media", "rendered-status", /wrong rendered Library status/],
    ["media", "hidden-status", /status card must be visible/],
    ["media", "quote-text", /changed saved head, project or retained cards/],
    ["noClips", "denied", /unavailable/],
    ["noClips", "quotes-unavailable", /settle available/],
    ["noClips", "legacy-card", /no fabricated no-footage card/],
    ["noClips", "count", /catalog count must describe/],
    ["empty", "partial", /second route refused/],
    ["media", "navigation", /navigation failed/],
  ]) {
    const { page, routes, removed, current } = catalogPage("1280x800", variant, fault);
    await assert.rejects(withMeasurementState(catalogPlan(variant), { page, viewport: "1280x800" },
      async () => assert.fail("must not capture false state")), message);
    assert.equal(routes.size, 0);
    assert.equal(current(), null);
    assert.equal(removed.length, variant === "empty" && fault !== "partial" ? 2 : 1);
  }
  const { page, routes, current } = catalogPage("1280x800", "media");
  await assert.rejects(withMeasurementState(catalogPlan("media"), { page, viewport: "1280x800" },
    async () => { throw Error("capture failed"); }), /capture failed/);
  assert.equal(routes.size, 0);
  assert.equal(current(), null);

  const failed = catalogPage("1280x800", "empty", "cleanup");
  await assert.rejects(withMeasurementState(catalogPlan("empty"), { page: failed.page, viewport: "1280x800" },
    async () => {}), error => error instanceof AggregateError && error.errors.some(e => /unroute refused/.test(e.message)));
  assert.equal(failed.removed.length, 2, "attempt every exact unroute despite failure");
  assert.equal(failed.navigation.length, 2, "attempt restoration even after cleanup error");
});

test("Z40 filter and header regions: every state the design shows them in, reached as the book does", async () => {
  const { regions } = JSON.parse(readFileSync(new URL("../../design/fidelity/regions/z40-filters.json", import.meta.url), "utf8"));
  const ids = regions.map(region => region.id);
  assert.deepEqual(ids.filter(id => id.includes("-filters.")).map(id => id.split(".").pop()),
    ["default", "library-quotes", "library-footage", "library-unavailable", "quote-caret", "quote-select"]);
  assert.deepEqual(ids.filter(id => id.includes("-header.")).map(id => id.split(".").pop()),
    ["default", "library-quotes", "library-footage", "library-empty", "library-unavailable", "research-none", "quote-caret", "quote-select"]);
  for (const region of regions) {
    assert.ok(stateHook.matches(region));
    assert.equal(region.state, "s03." + region.id.split(".").pop());
    assert.deepEqual(region.viewports, ["1280x800", "1024x768"]);
    const plan = stateHook.plan(region);
    assert.deepEqual(plan.query, {});
    const clicks = [], steps = [], routes = new Map();
    const page = {
      locator: selector => ({ click: async () => clicks.push(selector), waitFor: async () => steps.push("wait " + selector),
        count: async () => routes.size ? 2 : 12,
        screenshot: async () => { assert.equal(selector, region.app.selector); return Buffer.from("same"); },
        getAttribute: async () => "available" }),
      evaluate: async () => {},
      route: async (match, handler) => { routes.set(match, handler); steps.push("route"); },
      unroute: async match => { assert.ok(routes.delete(match)); steps.push("unroute"); },
      reload: async () => steps.push("reload"),
    };
    await plan.setup?.({ page });
    const kind = { "s03.library-quotes": "quotes", "s03.library-footage": "footage" }[region.state];
    if (region.id === "s03.dfz-z40-header.library-empty") {
      // The real empty Library, reached as DF-43's seed check reaches it: only
      // the authorized clips and quotes reads answer with an empty catalog.
      const at = path => new URL("https://vera.test" + path);
      const answered = [];
      for (const path of ["/authoring/research/p1/projects/r1/clips", "/authoring/research/p1/projects/r1/quotes"]) {
        const hits = [...routes].filter(([match]) => match(at(path)));
        assert.equal(hits.length, 1, path);
        await hits[0][1]({ fulfill: async reply => answered.push([reply.status, JSON.parse(reply.body)]) });
      }
      assert.deepEqual(answered, [[200, { clips: [] }], [200, { quotes: [], nextOffset: null }]]);
      const paged = [...routes].filter(([match]) => match(at("/authoring/research/p1/projects/r1/quotes?offset=0")));
      assert.equal(paged.length, 1, "Z42's first quote page is answered too");
      for (const path of ["/authoring/research/p1/projects/r1/quotes?offset=1", "/authoring/research/p1/projects/r1/clips?offset=1", "/authoring/research/p1/projects/r1/quotes/q1/thumbnail",
        "/authoring/projects/p1", "/next/app.js"]) {
        assert.equal([...routes].some(([match]) => match(at(path))), false, path);
      }
      assert.deepEqual(steps, ["route", "route", "reload", 'wait #next-frame[data-state="ready"]',
        'wait #next-side-panel [data-fpanel] > [data-z43-status="empty"]']);
    } else if (region.id.includes("-filters.")) {
      // E1's Any-only dropdowns: the real catalog, less its people and labels.
      assert.deepEqual(steps.filter(step => !step.startsWith("wait ")), ["route", "route", "reload"], region.id);
      const at = path => new URL("https://vera.test/authoring/research/p1/projects/r1" + path);
      const item = { id: "i1", version: 3, notes: "kept", createdBy: "u1", logger: "u1" };
      for (const [path, list, personal] of [["/clips", "clips", { createdByName: "Dana Pell", tags: ["Fog"] }],
        ["/quotes", "quotes", { loggerName: "Dana Pell", topics: ["Fog"] }],
        ["/quotes?offset=50", "quotes", { loggerName: "Dana Pell", topics: ["Fog"] }]]) {
        const hits = [...routes].filter(([match]) => match(at(path)));
        assert.equal(hits.length, 1, path);
        const answered = [];
        const reply = (ok, body) => ({ request: () => ({ headers: () => ({ "x-vera-session": "s" }) }),
          fetch: async ({ headers }) => {
            assert.deepEqual(headers, { "x-vera-session": "s", "sec-fetch-site": "same-origin" });
            return { ok: () => ok, json: async () => body };
          },
          fulfill: async ({ json }) => answered.push(json) });
        await hits[0][1](reply(true, { [list]: [{ ...item, ...personal }], nextOffset: null }));
        await hits[0][1](reply(false, { error: "research_unavailable" }));
        assert.deepEqual(answered, [{ [list]: [item], nextOffset: null }, undefined], "a refusal passes through unchanged");
      }
      for (const path of ["/clips/c1", "/quotes/q1/thumbnail", ""]) {
        assert.equal([...routes].some(([match]) => match(at(path))), false, path);
      }
    } else assert.deepEqual(steps.filter(step => !step.startsWith("wait ")), [], region.id);
    await plan.restore?.({ page });
    assert.equal(routes.size, 0, "every route is removed again");
    assert.deepEqual(clicks, region.id.includes("-filters.") && kind
      ? [kind, "all", kind, "all"].map(name => '#next-side-panel [data-q30kind="' + name + '"]') : []);
  }
});

test("Z40 only mounts within an authorized saved project and respects the real sidebar panel", () => {
  const ctx = (role, query = "") => ({ savedProject: { headerContext: { role } }, params: new URLSearchParams(query) });
  assert.equal(shouldMountLibrary({ params: new URLSearchParams() }), false);
  assert.equal(shouldMountLibrary(ctx("producer")), true);
  assert.equal(shouldMountLibrary(ctx("viewer")), true);
  assert.equal(shouldMountLibrary(ctx("producer", "panel=stash")), false);
  assert.equal(shouldMountLibrary(ctx("producer", "panel=comments")), false);
  for (const role of ["producer", "editor", "viewer"]) {
    assert.equal(shouldMountLibrary(ctx(role, "role=viewer&panel=administrator")), true);
    assert.equal(shouldMountLibrary(ctx(role, "panel=role-viewer")), true);
    for (const panel of ["stash", "comments"]) {
      assert.equal(shouldMountLibrary(ctx(role, "role=producer&panel=" + panel)), false,
        "the saved role, not a role query, decides whether Library remains mounted");
    }
  }
  // A Viewer may open read-only Stash and Comments.
  assert.equal(shouldMountLibrary(ctx("viewer", "panel=stash")), false);
  assert.equal(shouldMountLibrary(ctx("viewer", "panel=comments")), false);
});

test("only proven Library-wide empty hides filter chrome and both retained slots, including after resize", () => {
  for (const status of ["empty", "media", null, "denied"]) {
    const panel = document.createElementNS("", "aside");
    const slots = new Map([["sidePanel", panel]]), resize = [];
    let viewport = "1280x800";
    mountLibrary({ document, slots, savedProject: { libraryStatus: status, headerContext: { role: "producer" } },
      viewport: () => viewport, requireSlot: name => slots.get(name), defer() {}, onResize: fn => resize.push(fn) });
    const footage = slots.get("libraryFootage"), quote = slots.get("libraryQuotes");
    quote.setAttribute("data-z42-state", "available");
    for (const size of ["1280x800", "1024x768", "1280x800"]) {
      viewport = size;
      resize.forEach(fn => fn());
      assert.equal(slots.get("libraryFootage"), footage);
      assert.equal(slots.get("libraryQuotes"), quote);
      const filters = panel.querySelector("[data-fp-count]");
      assert.ok(filters);
      assert.equal(filters.parentElement.hasAttribute("data-z40-hidden"), status === "empty");
      assert.equal(footage.hasAttribute("data-z40-hidden"), status === "empty");
      if (status === "empty") assert.equal(quote.hasAttribute("data-z40-hidden"), true);
    }
    if (status === "empty") {
      const card = renderQuoteCard(document, viewport, {
        itemId: "new-quote", title: "New", text: "New quote", citation: "", speaker: "", useCount: 0,
        presentationKind: "article",
      });
      quote.append(card);
      resize.forEach(fn => fn());
      assert.equal(quote.hasAttribute("data-z40-hidden"), false);
      assert.equal(panel.querySelector("[data-fp-count]").parentElement.hasAttribute("data-z40-hidden"), false);
      card.remove();
      quote.setAttribute("data-z42-state", "unavailable");
      resize.forEach(fn => fn());
      assert.equal(footage.hasAttribute("data-z40-hidden"), false);
    }
  }
});

test("Z40 filter capture waits for product settlement and never reloads once Show is chosen", async () => {
  const selector = "#next-side-panel [data-fp-count]";
  const settled = '#next-side-panel [aria-label="Quotes"][data-z42-state]:not([data-z42-state="loading"])';
  const plan = stateHook.plan({ id: "s03.dfz-z40-filters.library-quotes", state: "s03.library-quotes",
    app: { selector } });
  for (const state of ["available", "unavailable"]) {
    let kind = "all", variant = "1280x800", routes = 0;
    const steps = [];
    const page = {
      locator: target => ({
        async waitFor(options) {
          if (target.includes("next-frame")) return;
          // ready() waits for the quotes too, by the same marker.
          if (target !== settled) { assert.match(target, /data-z42-state/u); return; }
          assert.deepEqual(options, { state: "attached", timeout: 30_000 });
          steps.push("settled " + state);
        },
        async click() {
          kind = target.includes('="quotes"') ? "quotes" : "all";
          steps.push("select " + kind);
        },
        async count() {
          if (target.includes("[data-fp-logger] > option")) return routes ? 2 : 12;
          assert.equal(target, selector);
          return 1;
        },
        async getAttribute(key) {
          if (key === "data-z42-state") return state;
          assert.equal(target, selector);
          return key === "data-df-lift" ? "z40-library-controls-" + kind : variant;
        },
        async screenshot() { assert.equal(target, selector); steps.push("picture " + kind); return Buffer.from("same"); },
      }),
      async evaluate() {},
      async route() { routes += 1; },
      async unroute() { routes -= 1; },
      async reload() {
        assert.equal(kind, "all", "capture must not reload while a kind is chosen");
        steps.push("reload");
      },
    };
    if (state === "unavailable") {
      await assert.rejects(plan.setup({ page }), /quote catalog unavailable/iu);
      await assert.rejects(plan.verify({ page, viewport: "1280x800" }), /quote catalog unavailable/iu);
      assert.equal(kind, "all");
      assert.deepEqual(steps, ["settled unavailable", "settled unavailable"]);
      continue;
    }
    await plan.setup({ page });
    await plan.verify({ page, viewport: "1280x800" });
    assert.equal(kind, "quotes");
    variant = "1024x768";
    await assert.rejects(plan.verify({ page, viewport: "1280x800" }), /wrong seeded state\/template or viewport/u);
    await plan.restore({ page });
    assert.deepEqual(steps, ["settled " + state, "select quotes", "picture quotes", "select all", "reload",
      "settled " + state, "select quotes", "picture quotes", "settled " + state, "settled " + state, "select all", "reload"]);
  }
});

// Real authorized reader and mounted Z40/Z42 owners; only transport and DOM
// are substituted. Deliver observer notifications at explicit checkpoints.
function mountedCatalog(statuses) {
  const id = n => n.toString(16).padStart(8, "0") + "-1111-4111-8111-111111111111";
  const timeline = id(1), research = id(2), first = id(3), second = id(4), source = id(5);
  const base = "/authoring/research/" + timeline + "/projects";
  const page = base + "/" + research + "/quotes?offset=0";
  const quote = { researchProjectId: research, itemId: first, sourceId: source, itemVersion: 1,
    text: "saved words", sourceTitle: "Source", speakerName: "Speaker" };
  const panel = document.createElementNS("", "aside"), slots = new Map([["sidePanel", panel]]);
  const cleanup = [], resizes = [], calls = [];
  let apply, viewport = "1280x800", releaseFirst;
  const firstPage = new Promise(resolve => { releaseFirst = resolve; });
  const savedProject = { project: { projectId: timeline }, head: { projectId: timeline,
    document: { projectId: timeline, activeDraft: { blocks: [] }, stash: [] } },
    headerContext: { mode: "local", role: "producer" },
    libraryFootage: { status: "available", cards: [
      { clipId: "actual", title: "Harbor", transcript: "", loggedAt: null, scriptCount: 1 },
    ] }, libraryStatus: "empty" };
  const ctx = { document: { ...document,
    querySelectorAll(selector) {
      assert.equal(selector, '#next-side-panel [data-fplace], #next-side-panel [data-q30place]:not([aria-disabled="true"])');
      return [...panel.querySelectorAll("[data-fplace]"), ...panel.querySelectorAll("[data-q30place]")
        .filter(button => button.getAttribute("aria-disabled") !== "true")];
    },
    dispatchEvent(event) { assert.equal(event.type, "vera:library-words"); return true; },
    defaultView: {
    CustomEvent: class { constructor(type) { this.type = type; } },
    MutationObserver: class {
      constructor(callback) { apply = callback; }
      observe() {}
      disconnect() {}
    },
    localStorage: { getItem: () => "a".repeat(64) },
    async fetch(path, options) {
      calls.push(path);
      assert.equal(options.method, "GET");
      if (path === "/authoring/account") return { ok: false, status: 404, json: async () => ({ mode: "local" }) };
      assert.equal(options.headers["X-VERA-Session"], "a".repeat(64));
      if (path === base) return { ok: true, json: async () => ({ projects: [{ id: research }] }) };
      if (path === page) {
        const status = statuses.shift();
        releaseFirst();
        if (status === 200) return { ok: true, json: async () => ({ quotes: [quote, { ...quote, itemId: second }], nextOffset: null }) };
        assert.ok(status, "unexpected extra attempt");
        return { ok: false, status };
      }
      assert.match(path, /\/thumbnail\?version=1$/u);
      return { status: 503 };
    },
  } }, slots, savedProject, params: new URLSearchParams({ project: timeline }),
    viewport: () => viewport, requireSlot: name => slots.get(name),
    defer: fn => cleanup.push(fn), onResize: fn => resizes.push(fn) };
  function mount() {
    mountLibrary(ctx);
    const clip = document.createElementNS("", "article");
    clip.setAttribute("data-z41-card", "actual");
    slots.get("libraryFootage").append(clip);
    const list = slots.get("libraryQuotes");
    let settle;
    const settled = new Promise(resolve => { settle = resolve; });
    const setAttribute = list.setAttribute;
    list.setAttribute = function(key, value) {
      setAttribute.call(this, key, value);
      if (key === "data-z42-state" && value !== "loading") settle(value);
    };
    const pending = mountLibraryQuotes(ctx);
    apply();
    return { list, pending, settled };
  }
  return { mount, calls, firstPage, page, base, ids: [first, second], panel,
    update: () => apply(), count: () => panel.querySelector("[data-fp-count]").textContent,
    resize() { viewport = "1024x768"; resizes.forEach(fn => fn()); },
    select(kind) {
      const target = panel.querySelector('[data-q30kind="' + kind + '"]');
      let owner = target;
      while (owner && !owner.listeners.has("click")) owner = owner.parentElement;
      assert.ok(owner, "controls listener");
      owner.listeners.get("click")({ target });
    },
    dispose() { cleanup.splice(0).reverse().forEach(fn => fn()); resizes.length = 0; } };
}

const clipCount = "1 clips · 1 used in the script. Click a clip to preview it.";

test("Z40 real catalog recovery stays loading and publishes the full count without reload", async () => {
  const f = mountedCatalog([503, 200]);
  const { list, pending } = f.mount();
  await f.firstPage;
  f.update();
  assert.equal(list.getAttribute("data-z42-state"), "loading");
  assert.equal(f.count(), clipCount);
  assert.deepEqual(list.querySelectorAll("[data-z42-card]"), []);
  await pending;
  f.update();
  assert.equal(list.getAttribute("data-z42-state"), "available");
  const nodes = list.querySelectorAll("[data-z42-card]");
  assert.deepEqual(nodes.map(n => n.getAttribute("data-z42-card")), f.ids);
  assert.equal(f.count(), "2 quotes · " + clipCount);
  const attempt = ["/authoring/account", f.base, f.page];
  assert.deepEqual(f.calls.slice(0, 6), [...attempt, ...attempt]);
  assert.equal(f.calls.length, 8, "optional picture failures do not restart the catalog");
  f.resize();
  assert.equal(f.count(), "2 quotes · " + clipCount);
  assert.deepEqual(list.querySelectorAll("[data-z42-card]"), nodes);
  assert.equal(f.calls.length, 8);
  f.dispose();
});

test("Z40 mounted no-match message and Clear track settlement, input, filters and resize", async () => {
  const f = mountedCatalog([200]);
  const { pending } = f.mount();
  const root = f.panel;
  const notice = root.querySelector("[data-fp-none]");
  const clear = notice.querySelector("[data-fp-clear]");
  const hidden = () => notice.hasAttribute("data-z40-hidden");
  const input = value => {
    const target = root.querySelector("[data-fp-q]");
    target.value = value;
    let owner = target;
    while (owner && !owner.listeners.has("input")) owner = owner.parentElement;
    owner.listeners.get("input")({ target });
  };
  const clickClear = () => clear.listeners.get("click")({ target: clear });
  input("zzzz");
  assert.equal(hidden(), true, "pending quotes are not a zero-result catalog");
  await pending;
  f.update();
  assert.equal(hidden(), false);
  assert.equal(notice.children[0].textContent, "Nothing in the Library matches “zzzz”. Search looks at clip titles and transcripts, quote text, speakers and source titles.");
  assert.equal(root.querySelector("[data-z41-card]").hasAttribute("data-z40-hidden"), true);
  f.resize();
  assert.equal(root.querySelector("[data-fp-none]"), notice);
  assert.equal(hidden(), false);
  clickClear();
  assert.equal(root.querySelector("[data-fp-q]").value, "");
  assert.equal(hidden(), true);
  assert.equal(root.querySelector("[data-z41-card]").hasAttribute("data-z40-hidden"), false);
  f.select("quotes");
  const used = root.querySelector('[data-fp-use="used"]');
  let owner = used;
  while (owner && !owner.listeners.has("click")) owner = owner.parentElement;
  owner.listeners.get("click")({ target: used });
  assert.equal(hidden(), false);
  assert.equal(notice.children[0].textContent, "Nothing matches these filters.");
  clickClear();
  assert.equal(hidden(), true);
  assert.equal(root.querySelector('[data-fp-use="all"]').getAttribute("aria-checked"), "true");
  assert.equal(root.querySelector('[data-q30kind="quotes"]').getAttribute("aria-checked"), "true");
  f.dispose();
});

test("Z40 real catalog terminal failure is explicit, preserving footage and filter semantics", async () => {
  for (const [statuses, attempts] of [[[503, 503], 2], [[401], 1], [[403], 1]]) {
    const f = mountedCatalog(statuses);
    const { list, pending } = f.mount();
    await pending;
    f.update();
    assert.equal(list.getAttribute("data-z42-state"), "unavailable");
    assert.deepEqual(list.querySelectorAll("[data-z42-card]"), []);
    assert.equal(f.count(), "Library count unavailable");
    assert.equal(f.panel.querySelector("[data-fp-count]").parentElement.hasAttribute("data-z40-hidden"), false);
    f.select("quotes");
    assert.equal(f.count(), "Quotes unavailable");
    f.select("footage");
    assert.equal(f.count(), clipCount);
    f.select("all");
    f.resize();
    assert.equal(f.count(), "Library count unavailable");
    assert.deepEqual(f.calls, Array.from({ length: attempts }, () => ["/authoring/account", f.base, f.page]).flat());
    f.dispose();
  }
});

test("Z40 redraw aborts stale recovery and the new nonblocking owner publishes its own count", { timeout: 5000 }, async () => {
  const f = mountedCatalog([503, 200]);
  const old = f.mount();
  await f.firstPage;
  f.dispose();
  await old.pending;
  assert.deepEqual(old.list.querySelectorAll("[data-z42-card]"), []);
  assert.equal(old.list.getAttribute("data-z42-state"), null);
  assert.deepEqual(f.calls, ["/authoring/account", f.base, f.page]);
  const next = f.mount();
  assert.equal(next.pending, undefined, "script redraw remains nonblocking");
  assert.notEqual(next.list, old.list);
  assert.equal(await next.settled, "available");
  f.update();
  assert.equal(f.count(), "2 quotes · " + clipCount);
  assert.deepEqual(next.list.querySelectorAll("[data-z42-card]").map(n => n.getAttribute("data-z42-card")), f.ids);
  assert.deepEqual(old.list.querySelectorAll("[data-z42-card]"), []);
  assert.equal(f.calls.length, 8);
  f.dispose();
});

// TL1258 r3. A Library in a fake panel, with apply() standing in for the observer.
function importLibrary({ role = "editor", viewport = "1280x800", port, status, cards = [] } = {}) {
  const panel = document.createElementNS("", "aside"), slots = new Map([["sidePanel", panel]]);
  const cleanup = [], resizes = [], view = { viewport };
  if (port) slots.set("libraryImportDialog", port);
  let apply;
  const ctx = { document: { ...document, defaultView: { MutationObserver: class {
    constructor(callback) { apply = callback; }
    observe() {}
    disconnect() {}
  } } }, slots, savedProject: { headerContext: { role }, libraryStatus: status,
    libraryFootage: { status: "available", cards } }, viewport: () => view.viewport,
    requireSlot: key => slots.get(key), defer: fn => cleanup.push(fn), onResize: fn => resizes.push(fn) };
  mountLibrary(ctx);
  slots.get("libraryQuotes").setAttribute("data-z42-state", "available");
  apply();
  const owner = () => walk(panel).find(node => node.listeners?.has("change") && node.listeners?.has("keydown"));
  return { ctx, panel, slots, apply: () => apply(), owner, dispose: () => cleanup.reverse().forEach(fn => fn()),
    resize(next) { view.viewport = next; resizes.forEach(fn => fn()); } };
}
const r3Controls = ["data-imp-entry", "data-fp-from", "data-fp-filters-btn", "data-fp-filters", "data-fp-showall"];

test("without an import dialog or an imported item, the Library keeps the r36 controls at both sizes", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const library = importLibrary({ viewport });
    for (const marker of r3Controls) assert.equal(library.panel.querySelector("[" + marker + "]"), null, viewport + " " + marker);
    assert.equal(content(library.panel.querySelector("[data-fp-logger]").children[0]), "Any logger");
    assert.equal(library.panel.querySelector("[data-imp-entry-carry]").hasAttribute("data-z40-hidden"), true);
    library.dispose();
  }
});

test("r3 import entry opens the shared dialog, also for a Viewer and an empty Library, and cleans up", () => {
  const opened = [];
  let closed = 0;
  const library = importLibrary({ role: "viewer", status: "empty",
    port: { open: input => { opened.push(input); return () => closed++; } } });
  const entry = library.panel.querySelector("[data-imp-entry]");
  assert.ok(entry.parentElement.querySelector("[data-cmt-side-close]"));
  assert.equal(entry.parentElement.hasAttribute("data-z40-hidden"), false);
  entry.listeners.get("click")();
  assert.equal(opened[0].opener, entry);
  assert.equal(opened[0].query, "");
  assert.equal(opened[0].current(), true);
  library.resize("1024x768");
  assert.equal(library.panel.querySelector("[data-imp-entry]"), entry);
  library.dispose();
  assert.equal(closed, 1);
  assert.equal(opened[0].current(), false);
});

test("r3 controls appear when the dialog arrives after the Library, and leave with it", () => {
  const library = importLibrary();
  library.slots.set("libraryImportDialog", { open: () => () => {} });
  library.apply();
  assert.ok(library.panel.querySelector("[data-imp-entry]"));
  assert.ok(library.panel.querySelector("[data-fp-from]"));
  assert.equal(library.panel.querySelector("[data-fp-logger]").children[0].textContent, "Logged by: anyone");
  library.slots.delete("libraryImportDialog");
  library.apply();
  for (const marker of r3Controls) assert.equal(library.panel.querySelector("[" + marker + "]"), null, marker);
  assert.equal(library.panel.querySelector("[data-imp-entry-carry]").hasAttribute("data-z40-hidden"), true);
  library.dispose();
});

test("r3 controls stay the same nodes, with nothing lost, while a redraw reloads the lists", () => {
  const library = importLibrary(), sound = document.createElementNS("", "div"), list = library.slots.get("libraryFootage");
  sound.setAttribute("data-z71-audio-item", "Ferry horn");
  audioMarks.set(sound, { originProjectId: "ferry", originProjectName: "Ferry" });
  list.parentElement.insertBefore(sound, list);
  library.apply();
  const search = library.panel.querySelector("[data-fp-q]"), quotes = library.slots.get("libraryQuotes");
  assert.ok(library.panel.querySelector("[data-fp-from]"));
  sound.remove();
  for (const state of ["loading", "unavailable", "available"]) {
    quotes.setAttribute("data-z42-state", state);
    library.apply();
    assert.equal(library.panel.querySelector("[data-fp-q]"), search, state);
  }
  library.dispose();
});

test("a Library with only an imported sound is not shown as empty", () => {
  const library = importLibrary({ role: "viewer", status: "empty" }), { panel, slots } = library;
  const list = slots.get("libraryFootage"), card = document.createElementNS("", "div"), item = document.createElementNS("", "div");
  const hidden = () => [card, walk(panel).find(node => node.listeners?.has("keydown"))].map(node => node.hasAttribute("data-z40-hidden"));
  card.setAttribute("data-z43-status", "empty");
  list.parentElement.insertBefore(card, list);
  library.apply();
  assert.deepEqual(hidden(), [false, true]);
  item.setAttribute("data-z71-audio-item", "Ferry horn");
  audioMarks.set(item, null);
  list.parentElement.insertBefore(item, list);
  library.apply();
  assert.deepEqual(hidden(), [false, true], "this project's own sound keeps the approved empty card");
  audioMarks.set(item, { originProjectId: "ferry", originProjectName: "Ferry" });
  library.apply();
  assert.deepEqual(hidden(), [true, false]);
  assert.ok(panel.querySelector("[data-fp-from]"));
  library.dispose();
});

test("an imported sound brings the From filter, which then hides sounds from elsewhere", () => {
  const library = importLibrary(), { panel, slots, owner } = library;
  const section = document.createElementNS("", "section"), sounds = [null, { originProjectId: "ferry", originProjectName: "Ferry" }].map(mark => {
    const item = document.createElementNS("", "div");
    item.setAttribute("data-z71-audio-item", mark ? "Ferry horn" : "Harbor bell");
    audioMarks.set(item, mark);
    section.append(item);
    return item;
  });
  slots.get("libraryFootage").parentElement.insertBefore(section, slots.get("libraryFootage"));
  library.apply();
  const from = panel.querySelector("[data-fp-from]");
  const hidden = () => [...sounds, section].map(node => node.hasAttribute("data-z40-hidden"));
  const choose = value => { from.value = value; owner().listeners.get("change")({ target: from }); };
  assert.deepEqual(hidden(), [false, false, false]);
  choose("ferry");
  assert.deepEqual(hidden(), [true, false, false]);
  assert.equal(panel.querySelector("[data-fp-none]").hasAttribute("data-z40-hidden"), true);
  const none = () => !panel.querySelector("[data-fp-none]").hasAttribute("data-z40-hidden");
  owner().listeners.get("click")({ target: panel.querySelectorAll("[data-q30kind]").find(node => node.attrs["data-q30kind"] === "quotes") });
  assert.deepEqual(hidden(), [true, true, true], "Show Quotes lists no sound");
  owner().listeners.get("click")({ target: panel.querySelector("[data-fp-showall]") });
  const type = value => { const search = panel.querySelector("[data-fp-q]"); search.value = value; owner().listeners.get("input")({ target: search }); };
  type("horn");
  assert.deepEqual([...hidden(), none()], [true, false, false, false]);
  type("");
  const again = panel.querySelector("[data-fp-from]");
  again.value = "this";
  owner().listeners.get("change")({ target: again });
  assert.deepEqual(hidden(), [false, true, false]);
  section.remove();
  library.apply();
  assert.equal(again.value, "this");
  library.dispose();
});

test("a dialog that fails to open says so beside the entry", () => {
  const library = importLibrary({ port: { open() { throw new Error("no"); } } });
  library.panel.querySelector("[data-imp-entry]").listeners.get("click")();
  assert.match(library.panel.querySelector("[data-imp-entry-status]").textContent, /didn’t open/);
  library.dispose();
});

test("r3 narrow disclosure hides and reveals the same facet controls, counts them and Escape closes it", () => {
  const library = importLibrary({ viewport: "1024x768", port: { open: () => () => {} } });
  const { panel, owner } = library;
  const button = panel.querySelector("[data-fp-filters-btn]");
  const group = panel.querySelector("[data-fp-filters]");
  const logger = panel.querySelector("[data-fp-logger]");
  const from = panel.querySelector("[data-fp-from]");
  assert.equal(logger.parentElement, group);
  assert.equal(group.hasAttribute("data-z40-hidden"), true);
  owner().listeners.get("click")({ target: button });
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.equal(group.hasAttribute("data-z40-hidden"), false);
  from.value = "this";
  owner().listeners.get("change")({ target: from });
  assert.equal(from.value, "this");
  assert.equal(button.textContent, "Filters (1)");
  const showAll = panel.querySelector("[data-fp-showall]");
  assert.equal(showAll.hasAttribute("data-z40-hidden"), false);
  owner().listeners.get("click")({ target: showAll });
  assert.equal(from.value, "");
  assert.equal(button.textContent, "Filters");
  assert.equal(showAll.hasAttribute("data-z40-hidden"), true);
  let prevented = false;
  owner().listeners.get("keydown")({ target: logger, key: "Escape", preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(group.hasAttribute("data-z40-hidden"), true);
  assert.equal(panel.querySelector("[data-fp-logger]"), logger);
  library.dispose();
});
