import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import * as header from "../../packages/project-service-host/browser/next/z40-library-header.generated.js";
import * as quotes from "../../packages/project-service-host/browser/next/z40-library-quotes-list.generated.js";
import * as footage from "../../packages/project-service-host/browser/next/z40-library-footage-list.generated.js";
import { renderLibraryControls, renderLibraryHeader, renderLibraryList } from "../../packages/project-service-host/browser/next/z40-library-controls.js";
import { controlTemplates, mountLibrary, shouldMountLibrary } from "../../packages/project-service-host/browser/next/z40-library.js";
import { mountLibraryQuotes } from "../../packages/project-service-host/browser/next/z42-quotes.js";
import { stateHook } from "./z40-library.measure-state.mjs";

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

test("Z40 binds the design's chrome; unwired controls are marked, never disabled", () => {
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
        ["data-fp-shortcb", "data-fp-logger", "data-fp-label", "data-fp-thumb"]);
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
  assert.match(read("98-z44-stash.region.js"), /renderSidePanelHeader\(ctx.document, ctx.viewport\(\), header, "Stash"\)/);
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
  assert.equal(panel.querySelectorAll("[data-cmt-side-close]").length, 1);
  assert.equal(panel.querySelector("[data-cmt-side-close]").attrs["data-z40-unwired"], "");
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
    assert.equal(panel.children.filter(node => node.querySelector("[data-cmt-side-close]") && node !== interior).length, 1);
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

test("Z40 measurement hook never fabricates the five nondefault live states", () => {
  const { regions } = JSON.parse(readFileSync(new URL("../../design/fidelity/regions/z40.json", import.meta.url), "utf8"));
  assert.equal(regions.length, 6);
  for (const region of regions) {
    assert.equal(stateHook.matches(region), true);
    const plan = stateHook.plan(region);
    if (region.state === "s03.default") {
      assert.deepEqual(plan.query, {});
      assert.match(plan.label, /seeded Library default/);
      assert.equal(typeof plan.verify, "function");
    } else assert.equal(plan, null, region.state);
  }
  assert.equal(stateHook.matches({ id: "s03.dfz-z41-library.default" }), false);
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
        getAttribute: async () => "available" }),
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
    } else assert.deepEqual(steps.filter(step => !step.startsWith("wait ")), [], region.id);
    await plan.restore?.({ page });
    assert.equal(routes.size, 0, "every route is removed again");
    assert.deepEqual(clicks, region.id.includes("-filters.") && kind
      ? ['#next-side-panel [data-q30kind="' + kind + '"]', '#next-side-panel [data-q30kind="all"]'] : []);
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
      assert.equal(shouldMountLibrary(ctx(role, "role=producer&panel=" + panel)), role === "viewer" && panel === "stash",
        "the saved role, not a role query, decides whether Library remains mounted");
    }
  }
  // A Viewer keeps the Library for the Stash but may open Comments (DF-58).
  assert.equal(shouldMountLibrary(ctx("viewer", "panel=stash")), true);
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
      const card = document.createElementNS("", "article");
      card.setAttribute("data-z42-card", "new-quote");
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

test("Z40 filter capture waits for product settlement without reloading or resetting Show", async () => {
  const selector = "#next-side-panel [data-fp-count]";
  const settled = '#next-side-panel [aria-label="Quotes"][data-z42-state]:not([data-z42-state="loading"])';
  const plan = stateHook.plan({ id: "s03.dfz-z40-filters.library-quotes", state: "s03.library-quotes",
    app: { selector } });
  for (const state of ["available", "unavailable"]) {
    let kind = "all", variant = "1280x800";
    const steps = [];
    const page = {
      locator: target => ({
        async waitFor(options) {
          assert.equal(target, settled);
          assert.deepEqual(options, { state: "attached", timeout: 30_000 });
          steps.push("settled " + state);
        },
        async click() {
          kind = target.includes('="quotes"') ? "quotes" : "all";
          steps.push("select " + kind);
        },
        async count() { assert.equal(target, selector); return 1; },
        async getAttribute(key) {
          if (key === "data-z42-state") return state;
          assert.equal(target, selector);
          return key === "data-df-lift" ? "z40-library-controls-" + kind : variant;
        },
      }),
      async reload() { assert.fail("capture must not reload after product settlement"); },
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
    assert.deepEqual(steps, ["settled " + state, "select quotes", "settled " + state,
      "settled " + state, "select all"]);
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
  const ctx = { document: { ...document, defaultView: {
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
