/* global URL, EventTarget, URLSearchParams, Event, setImmediate, Response */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { loadRegions } from "./region-index.mjs";
import { styleDocument, tick, installStyles } from "./region-style-fixture.mjs";
import { createRegionRuntime, loadStyles, orderedStyles, assertAggregateSource, initialViewportCSS } from "../../packages/project-service-host/browser/next/region-runtime.js";

import { startLibraryBadgeRead } from "../../packages/project-service-host/browser/next/library-badge-read.js";

const regions = await loadRegions();

test("current region styles preserve the original independent cascade", async () => {
  const originalIds = ["z10-header", "z11-row2", "z12-shell", "z20-rows", "z21-narration"];
  assert.deepEqual(regions.map(r => r.id).filter(id => originalIds.includes(id)), originalIds);
  const originalStyles = [
    "dfz-page-scroller.generated.css", "dfz-change-shell.generated.css", "dfz-tabpanel-shell.generated.css",
    "dfz-page-shell.generated.css", "dfz-doc-body-shell.generated.css", "dfz-footer.generated.css",
    "z10-header-shell.generated.css",
    // The state delta is inserted after its family base at load time.
    "z10-header-base.generated.css",
    "z10-header.css",
    "z11-row2-base.generated.css",
    "z11-row2.css",
    "z21-prose-base.generated.css",
    ...["section", "section-viewer", "row", "rowstrip", "rowstrip-viewer"].map(v => "z20-" + v + ".generated.css"),
  ];
  assert.deepEqual(orderedStyles(regions).filter(file => originalStyles.includes(file)), originalStyles);
  // The side panel column's shells come first in Z12, before the scroller they sit beside.
  const ordered = orderedStyles(regions);
  const row = ordered.indexOf("dfz-body-row.generated.css");
  assert.deepEqual(ordered.slice(row, row + 4),
    ["dfz-body-row.generated.css", "dfz-side-divider.generated.css", "dfz-side-panel.generated.css", "dfz-page-scroller.generated.css"]);
  for (const file of orderedStyles(regions)) {
    const css = await readFile(new URL("../../packages/project-service-host/browser/next/" + file, import.meta.url), "utf8");
    assert.ok(css.length);
    assertAggregateSource(file, css);
  }
});

const descriptor = (id, styleOrder, mount = () => {}) => ({ id, styleOrder, styles: [id + ".css"], mount });

test("registry rejects duplicate IDs, order and CSS, malformed CSS and missing mounts", () => {
  const a = descriptor("a", 10), b = descriptor("b", 20);
  for (const invalid of [[], [a, { ...b, id: "a" }], [a, { ...b, styleOrder: 10 }],
    [a, { ...b, styles: a.styles }], [{ ...a, styles: ["../escape.css"] }],
    [{ ...a, mount: undefined }], [{ ...a, shouldLoadStyles: true }], [{ ...a, read: true }], [{ ...a, styles: [] }],
    [{ ...a, persistOnScriptRemount: "true" }]]) {
    assert.throws(() => orderedStyles(invalid));
  }
  assert.deepEqual(orderedStyles([b, a]), ["a.css", "b.css"]);
});

function fixture() {
  const compact = new EventTarget();
  compact.matches = false;
  const children = [];
  const document = {
    getElementById: id => children.find(node => node.id === id),
    createElement: tag => ({ tag, setAttribute(name, value) { this[name] = value; } }),
  };
  const status = { id: "next-status", before: node => children.splice(children.indexOf(status), 0, node) };
  children.push(status);
  const frame = { append: node => children.push(node) };
  return { document, frame, status, compact, params: new URLSearchParams(), children };
}

test("prepared anchors preserve idle DOM order before any saved mount", () => {
  const env = fixture();
  const runtime = createRegionRuntime(env, regions);
  runtime.prepare();
  const original = ["next-z10-header", "next-status", "next-z11-row2"];
  assert.deepEqual(env.children.map(node => node.id).filter(id => original.includes(id)), original);
  assert.equal(env.document.getElementById("next-narration"), undefined);
});

test("mount uses explicit slots, resizes in registration order and cleans in reverse", () => {
  const env = fixture(), events = [], saved = {};
  const a = descriptor("a", 20, ctx => {
    assert.equal(ctx.savedProject, saved);
    ctx.slots.set("rowMount", saved);
    ctx.defer(() => { events.push("a"); ctx.slots.delete("rowMount"); });
    ctx.onResize(() => events.push(ctx.viewport()));
  });
  const b = descriptor("b", 10, ctx => {
    assert.equal(ctx.requireSlot("rowMount"), saved);
    ctx.defer(() => events.push("b"));
    ctx.onResize(() => events.push("b resized"));
  });
  const runtime = createRegionRuntime(env, [a, b]);
  runtime.prepare();
  runtime.mount(saved);
  assert.throws(() => runtime.mount(saved), /already mounted/);
  env.compact.matches = true;
  env.compact.dispatchEvent(new Event("change"));
  runtime.dispose();
  runtime.dispose();
  env.compact.dispatchEvent(new Event("change"));
  assert.deepEqual(events, ["1024x768", "b resized", "b", "a"]);
});

test("close is a real teardown: it cleans up like dispose, then releases each region once", () => {
  const env = fixture(), events = [];
  const a = { ...descriptor("a", 10, ctx => ctx.defer(() => events.push("a cleaned"))),
    release: ctx => { assert.equal(typeof ctx.requireSlot, "function"); events.push("a released"); } };
  const b = descriptor("b", 20, ctx => ctx.defer(() => events.push("b cleaned")));
  assert.throws(() => orderedStyles([{ ...a, release: true }]));
  const runtime = createRegionRuntime(env, [a, b]);
  runtime.prepare();
  runtime.mount({});
  runtime.dispose();
  // A remount's dispose never releases.
  assert.deepEqual(events, ["b cleaned", "a cleaned"]);
  runtime.mount({});
  runtime.close();
  runtime.close();
  assert.deepEqual(events, ["b cleaned", "a cleaned", "b cleaned", "a cleaned", "a released"]);
  assert.throws(() => runtime.mount({}), /closed/);
});

test("mount settles only after every region's own reads, and a failed read does not reject", async () => {
  const env = fixture(), events = [];
  let release;
  const a = descriptor("a", 10, () => new Promise(resolve => { release = resolve; }).then(() => events.push("a read")));
  const b = descriptor("b", 20, () => Promise.reject(new Error("read failed")));
  const c = descriptor("c", 30, () => { events.push("c mounted"); });
  const runtime = createRegionRuntime(env, [a, b, c]);
  runtime.prepare();
  const settled = runtime.mount({});
  let done = false;
  settled.then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false, "a region's pending read holds the page short of ready");
  release();
  assert.equal(await settled, undefined);
  assert.deepEqual(events, ["c mounted", "a read"]);
});

test("partial mount failure rolls back both owners and removes resize listener", () => {
  const env = fixture(), events = [];
  const a = descriptor("a", 10, ctx => {
    ctx.defer(() => events.push("a"));
    ctx.onResize(() => events.push("unexpected"));
  });
  const b = descriptor("b", 20, ctx => {
    ctx.defer(() => events.push("b"));
    ctx.requireSlot("missing");
  });
  const runtime = createRegionRuntime(env, [a, b]);
  runtime.prepare();
  assert.throws(() => runtime.mount({}), /Missing region slot/);
  env.compact.dispatchEvent(new Event("change"));
  assert.deepEqual(events, ["b", "a"]);
});

test("style readiness awaits every source and publishes one ordered sheet", async () => {
  const document = styleDocument();
  const promise = loadStyles(document, ["a.css", "b.css"]);
  assert.equal(loadStyles(document, ["a.css", "b.css"]), promise);
  assert.throws(() => loadStyles(document, ["b.css", "a.css"]), /order changed/);
  assert.deepEqual(document.requests.map(r => r.url), ["https://example.test/next/a.css", "https://example.test/next/b.css"]);
  assert.ok(document.requests.every(r => r.options.mode === "same-origin" && r.options.redirect === "error"));
  document.finish("b.css");
  await tick();
  assert.equal(document.adoptedStyleSheets.length, 1);
  document.finish("a.css");
  await promise;
  assert.deepEqual(document.adoptedStyleSheets.map(s => s.css), [undefined, ".a-css {}\n.b-css {}"]);
  assert.equal(document.adoptedStyleSheets[0], document.staticSheet);
});

const generatedHeader = "/* Generated by df-lift. Styles from locked design. */\n";
const viewportRule = (size, name = "a") => `[data-df-lift="${name}"][data-df-variant="${size}"][data-df-node="0"] {\n  width: 12px;\n}\n`;
const wideRule = viewportRule("1280x800"), narrowRule = viewportRule("1024x768");
const pairedCSS = generatedHeader + wideRule + narrowRule;

test("cold CSS selection preserves exact rules and leaves unfamiliar sources whole", () => {
  for (const [size, rule] of [["1280x800", wideRule], ["1024x768", narrowRule]]) {
    assert.equal(initialViewportCSS("a.generated.css", pairedCSS, size), generatedHeader + rule);
    assert.equal(initialViewportCSS("a.css", pairedCSS, size), pairedCSS);
    for (const css of [pairedCSS + ".unknown {}\n", pairedCSS.replace("width: 12px;", "& { width: 12px; }"),
      pairedCSS.replace('][data-df-node="0"]', '], .global'), "body { margin: 0; }\n"]) {
      assert.equal(initialViewportCSS("a.generated.css", css, size), css);
    }
  }
  assert.equal(initialViewportCSS("a.generated.css", pairedCSS, "other"), pairedCSS);
});

test("every current generated template rule survives in its own viewport in the original order", async () => {
  const root = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
  let removed = 0;
  for (const file of (await readdir(root)).filter(name => name.endsWith(".generated.css"))) {
    const source = await readFile(new URL(file, root), "utf8");
    if (file === "foundation-frame.generated.css") {
      assert.equal(initialViewportCSS(file, source, "1280x800"), source);
      continue;
    }
    const headerEnd = source.indexOf("\n") + 1;
    const header = source.slice(0, headerEnd);
    const rules = source.slice(headerEnd).split(/(?<=\n\}\n)/u).filter(Boolean);
    for (const size of ["1280x800", "1024x768"]) {
      const own = rules.filter(rule => rule.startsWith("[data-df-") && rule.split("\n", 1)[0].includes(`[data-df-variant="${size}"]`));
      const result = initialViewportCSS(file, source, size);
      assert.equal(result, header + own.join(""), `${file}: ${size}`);
      assertAggregateSource(file, result);
      removed += rules.length - own.length;
    }
  }
  assert.ok(removed > 4000, "both sizes actually omit the other viewport's rules");
});

test("first breakpoint crossing restores both variants before region layout, with no extra fetch or later swap", async () => {
  for (const initialCompact of [false, true]) {
    const document = styleDocument(), env = { ...fixture(), document };
    env.compact.matches = initialCompact;
    const seen = [];
    const region = { ...descriptor("a", 10, ctx => ctx.onResize(() => seen.push(document.css))), styles: ["a.generated.css"] };
    const runtime = createRegionRuntime(env, [region]);
    runtime.prepare();
    const ready = runtime.loadBaseStyles();
    document.finish("a.generated.css", { css: pairedCSS });
    await ready;
    assert.equal(document.css, generatedHeader + (initialCompact ? narrowRule : wideRule));
    await runtime.mount({});
    env.compact.matches = !initialCompact;
    env.compact.dispatchEvent(new Event("change"));
    assert.deepEqual(seen, [pairedCSS]);
    const full = document.adoptedStyleSheets[1];
    env.compact.matches = initialCompact;
    env.compact.dispatchEvent(new Event("change"));
    assert.deepEqual(seen, [pairedCSS, pairedCSS]);
    assert.equal(document.adoptedStyleSheets[1], full);
    assert.equal(document.requests.length, 1);
    runtime.close();
  }
});

test("the page and isolated History root restore only their own styles before resizing", async () => {
  const document = styleDocument();
  document.documentElement = { dataset: { nextFiles: "/published/next/" } };
  const historyStatic = {};
  const shadow = { adoptedStyleSheets: [historyStatic] };
  const pageEnv = { ...fixture(), document };
  const historyEnv = { ...fixture(), document, styleRoot: shadow };
  historyEnv.compact.matches = true;

  const pageSeen = [], historySeen = [];
  const page = createRegionRuntime(pageEnv, [{
    ...descriptor("page", 10, ctx => ctx.onResize(() => pageSeen.push(document.css))),
    styles: ["page.generated.css"],
  }]);
  const history = createRegionRuntime(historyEnv, [{
    ...descriptor("history", 10, ctx => ctx.onResize(() => historySeen.push(shadow.adoptedStyleSheets[1].css))),
    styles: ["history.generated.css"],
  }]);
  page.prepare();
  history.prepare();

  const pageReady = page.loadBaseStyles(), historyReady = history.loadBaseStyles();
  const historyWide = viewportRule("1280x800", "history"), historyNarrow = viewportRule("1024x768", "history");
  const historyCSS = generatedHeader + historyWide + historyNarrow;
  document.finish("page.generated.css", { css: pairedCSS });
  document.finish("history.generated.css", { css: historyCSS });
  await Promise.all([pageReady, historyReady]);
  assert.deepEqual(document.requests.map(({ url }) => url), [
    "https://example.test/published/next/page.generated.css",
    "https://example.test/published/next/history.generated.css",
  ]);
  await page.mount({});
  await history.mount({});
  const initialPageSheet = document.adoptedStyleSheets[1];
  assert.equal(initialPageSheet.css, generatedHeader + wideRule);
  assert.equal(shadow.adoptedStyleSheets[1].css, generatedHeader + historyNarrow);

  historyEnv.compact.matches = false;
  historyEnv.compact.dispatchEvent(new Event("change"));
  assert.deepEqual(historySeen, [historyCSS]);
  assert.equal(document.adoptedStyleSheets[1], initialPageSheet);
  const historySheet = shadow.adoptedStyleSheets[1];

  pageEnv.compact.matches = true;
  pageEnv.compact.dispatchEvent(new Event("change"));
  assert.deepEqual(pageSeen, [pairedCSS]);
  assert.equal(shadow.adoptedStyleSheets[1], historySheet);
  assert.equal(document.adoptedStyleSheets[0], document.staticSheet);
  assert.equal(shadow.adoptedStyleSheets[0], historyStatic);
  assert.equal(document.requests.length, 2);
  page.close();
  history.close();
});

test("crossing before mount or while a family delta is pending cannot publish stale viewport CSS", async () => {
  for (const when of ["fetch", "mount", "delta"]) {
    const document = styleDocument(), env = { ...fixture(), document };
    const region = { ...descriptor("a", 10), styles: ["a.generated.css"],
      styleStates: () => [{ styleFiles: { base: "a.generated.css", delta: "a-state.generated.css" } }] };
    const runtime = createRegionRuntime(env, [region]);
    runtime.prepare();
    const ready = runtime.loadBaseStyles();
    if (when === "fetch") env.compact.matches = true;
    document.finish("a.generated.css", { css: pairedCSS });
    await ready;
    if (when === "mount") env.compact.matches = true;
    await runtime.mount({});
    const pending = runtime.loadStateStyles({});
    await tick();
    if (when === "delta") {
      env.compact.matches = true;
      env.compact.dispatchEvent(new Event("change"));
    }
    const deltaCSS = generatedHeader + viewportRule("1280x800", "a-state") + viewportRule("1024x768", "a-state");
    document.finish("a-state.generated.css", { css: deltaCSS });
    await pending;
    assert.equal(document.css, pairedCSS + "\n" + deltaCSS);
    assert.equal(document.requests.length, 2);
    runtime.close();
  }
});

test("style failure rejects readiness, leaves existing sheets and permits retry", async () => {
  for (const failure of [{ok: false}, {mime: "text/html"}, {css: '@import "other.css";'}]) {
    const document = styleDocument();
    const promise = loadStyles(document, ["a.css", "b.css"]);
    document.finish("a.css");
    document.finish("b.css", failure);
    await assert.rejects(promise, /b.css/);
    assert.deepEqual(document.adoptedStyleSheets, [document.staticSheet]);
    await installStyles(document, loadStyles, ["a.css", "b.css"]);
    assert.equal(document.adoptedStyleSheets.length, 2);
  }
});

test("invalid names and unsupported sheet-local constructs are refused", () => {
  const document = styleDocument();
  for (const files of [[], ["../escape.css"], ["a.css", "a.css"], ["a.js"]]) {
    assert.throws(() => loadStyles(document, files), /Invalid or duplicate CSS/);
  }
  assert.equal(document.requests.length, 0);
  for (const css of ['@namespace svg "http://example.test";', '@charset "UTF-8";', '.x { background: url(a.png) }']) {
    assert.throws(() => assertAggregateSource("a.css", css), /Unsupported aggregate CSS/);
  }
});

test("a source that leaves a comment, string or block open cannot swallow the next source", () => {
  for (const css of [".a { color: red", "/* open .a { }", '.a::after { content: "x }', ".a { } }", ".a { b: (1 }"]) {
    assert.throws(() => assertAggregateSource("a.css", css), /Malformed aggregate CSS/);
  }
  for (const css of ['.a::after { content: "}" }', "/* { */ .a { b: c }", '.a { content: "\\"" }', "@media (x) { .a { b: c } }"]) {
    assert.doesNotThrow(() => assertAggregateSource("a.css", css));
  }
});

test("pre-reads settle in descriptor order before state styles and mount", async () => {
  const env = fixture(), saved = {}, events = [];
  const get = () => {};
  let release, readScope;
  const a = {...descriptor("a", 20), async read(ctx, read, scope) {
    assert.equal(ctx.savedProject, saved);
    assert.equal(read, get);
    readScope = scope;
    scope.set("shared", 7);
    await new Promise(resolve => { release = resolve; });
    saved.count = 7;
    events.push("first");
  }};
  const b = {...descriptor("b", 10), read(ctx, read, scope) {
    assert.equal(scope.get("shared"), 7);
    assert.equal(ctx.savedProject.count, 7);
    events.push("second");
  }};
  const runtime = createRegionRuntime(env, [a, b]);
  runtime.prepare();
  const reading = runtime.readRegions(saved, get);
  assert.deepEqual(events, []);
  release();
  await reading;
  assert.deepEqual(events, ["first", "second"]);
  assert.deepEqual(saved, {count: 7});
  assert.equal(readScope.size, 0, "raw shared reads are discarded before mount");
});

test("a held optional count allows mounts and script redraws while full readiness waits", async () => {
  const env = fixture(), events = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const task = startLibraryBadgeRead(() => {
    events.push("count request");
    return held;
  }, "00000000-0000-4000-8000-000000000005", { activeDraft: { blocks: [], supportingItems: [] } });
  const saved = { head: { revision: 1 }, libraryBadgeRead: task };
  const countRegion = descriptor("count", 10, ctx => {
    const receipt = ctx.savedProject;
    events.push("mount " + receipt.head.revision);
    ctx.defer(receipt.libraryBadgeRead.subscribe(() => events.push("badge " + receipt.head.revision)));
  });
  const runtime = createRegionRuntime(env, [countRegion]);
  runtime.prepare();
  let ready = false;
  const startup = (async () => {
    await runtime.readRegions(saved, () => assert.fail("no ordered count pre-read"));
    await runtime.loadStateStyles(saved);
    const mounted = runtime.mount(saved);
    await Promise.all([mounted, task.settled]);
    ready = true;
  })();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready, false);
  assert.deepEqual(events, ["count request", "mount 1"]);
  await runtime.remount({ ...saved, head: { revision: 2 } });
  assert.equal(ready, false);
  assert.deepEqual(events, ["count request", "mount 1", "mount 2"]);
  release(Response.json({ quotes: 0, clips: 0 }));
  await startup;
  assert.equal(ready, true);
  assert.deepEqual(events, ["count request", "mount 1", "mount 2", "badge 2"]);
  assert.deepEqual(task.counts, { quotes: 0, clips: 0 });
  runtime.close();
});

test("script redraw retains only opted-in owners through state styles and closes in reverse order", async () => {
  const env = fixture(), events = [];
  env.document = styleDocument();
  const a = { ...descriptor("a", 10, ctx => {
    events.push("header mounted");
    ctx.defer(() => events.push("header cleaned"));
    ctx.onResize(() => events.push("header resized"));
  }), persistOnScriptRemount: true, release: () => events.push("header released") };
  let oldReceipt, liveContext;
  const tokens = [];
  const b = { ...descriptor("b", 20, ctx => {
    liveContext = ctx;
    if (!oldReceipt) oldReceipt = ctx.savedProject;
    events.push("script mounted " + ctx.savedProject.head.revision);
    tokens.push(ctx.scriptRemountToken);
    ctx.defer(() => { tokens.push(ctx.scriptRemountToken); events.push("script cleaned"); });
    ctx.onResize(() => events.push("script resized"));
  }), styleStates: ctx => [{ styleFiles: { base: "b.css", delta: ctx.savedProject.head.revision === 2 ? "held.css" : null } }] };
  const runtime = createRegionRuntime(env, [a, b]);
  await installStyles(env.document, loadStyles, runtime.prepare());
  const saved = { project: {}, headerContext: {}, requestHeaders: {}, head: { revision: 1 } };
  await runtime.mount(saved);
  // The discussion region may update its own live projection after mounting.
  const next = { ...saved, head: { revision: 2 } };
  saved.commentPanelView = { revision: 1 };
  const redraw = runtime.remount(next);
  await tick();
  assert.equal(liveContext.savedProject, undefined, "old script receipt is invalid during the gap");
  assert.throws(() => runtime.mount(saved), /already mounted|remount/);
  await assert.rejects(runtime.remount(next), /cannot remount/);
  env.compact.dispatchEvent(new Event("change"));
  assert.deepEqual(events, ["header mounted", "script mounted 1", "script cleaned", "header resized"]);
  env.document.finish("held.css");
  await redraw;
  assert.equal(liveContext.savedProject, next);
  assert.equal(tokens[0], null);
  assert.ok(tokens[1]);
  assert.equal(tokens[1], tokens[2], "old cleanup and replacement mount see exactly the same token");
  assert.equal(liveContext.scriptRemountToken, null);
  assert.notEqual(liveContext.savedProject, oldReceipt);
  env.compact.dispatchEvent(new Event("change"));
  for (const key of ["project", "headerContext", "requestHeaders", "actorId", "projectSettings", "pictures"]) {
    await assert.rejects(runtime.remount({ ...next, [key]: {} }), /receipt|project/i);
  }
  runtime.close();
  runtime.close();
  assert.equal(tokens[3], null, "full teardown never carries a remount token");
  env.compact.dispatchEvent(new Event("change"));
  assert.deepEqual(events, ["header mounted", "script mounted 1", "script cleaned", "header resized",
    "script mounted 2", "header resized", "script resized", "script cleaned", "header cleaned", "header released"]);
});

for (const asked of [false, true]) test("#1982: opening a view replaces only its own kept owners, and readiness waits for its " + (asked ? "returned" : "announced") + " reads", async () => {
  const env = fixture(), events = [];
  env.document = styleDocument();
  let arrived;
  const read = new Promise(resolve => { arrived = resolve; });
  const owner = (id, order, extra) => ({ ...descriptor(id, order, ctx => {
    events.push(id + " mounted" + (ctx.opensView("panel") ? " open" : ""));
    ctx.defer(() => events.push(id + " cleaned"));
    // Either way of handing over its reads holds back readiness only.
    if (id === "panel") return asked && ctx.opensView("panel") ? read : ctx.readyAfter(read) ? undefined : Promise.resolve();
  }), ...extra });
  const seen = [];
  const runtime = createRegionRuntime(env, [owner("header", 10, { persistOnScriptRemount: true }), owner("script", 20),
    owner("panel", 30, { persistOnScriptRemount: true, view: "panel", read: ctx => { seen.push(ctx.params.get("panel")); } }),
    owner("float", 40, { persistOnScriptRemount: true, view: "float" })]);
  await installStyles(env.document, loadStyles, runtime.prepare());
  const saved = { project: {}, headerContext: {}, requestHeaders: {}, head: {} };
  await runtime.mount(saved);
  events.length = 0;
  // The next view is read with its own address, and the mounted one is not touched.
  await runtime.prepareView({ ...saved }, new URLSearchParams("panel=stash"), () => {});
  assert.deepEqual([seen, events, env.params.get("panel")], [["stash"], [], null]);
  const { settled } = await runtime.remount({ ...saved }, new Set(["panel"]));
  assert.deepEqual(events, ["panel cleaned", "script cleaned", "script mounted open", "panel mounted open"]);
  let ready = false;
  void settled.then(() => { ready = true; });
  await tick();
  assert.equal(ready, false);
  arrived();
  await settled;
  events.length = 0;
  await runtime.remount({ ...saved });
  assert.deepEqual(events, ["script cleaned", "script mounted"], "an ordinary redraw keeps every kept owner");
});

test("failed or cancelled script redraw cleans and releases the retained header exactly once", async () => {
  for (const failure of ["style", "mount", "cleanup", "close"]) {
    const env = fixture(), events = [];
    env.document = styleDocument();
    const header = { ...descriptor("header", 10, ctx => {
      events.push("header mounted");
      ctx.defer(() => events.push("header cleaned"));
      ctx.onResize(() => events.push("unexpected resize"));
    }), persistOnScriptRemount: true, release: () => events.push("header released") };
    const script = { ...descriptor("script", 20, ctx => {
      const revision = ctx.savedProject.head.revision;
      events.push("script mounted " + revision);
      ctx.defer(() => {
        events.push("script cleaned " + revision);
        if (failure === "cleanup") throw Error("cleanup failed");
      });
      if (revision === 2 && failure === "mount") throw Error("mount failed");
    }), styleStates: ctx => [{ styleFiles: { base: "script.css", delta: ctx.savedProject.head.revision === 2 ? "held.css" : null } }] };
    const runtime = createRegionRuntime(env, [header, script]);
    const saved = { head: { revision: 1 } };
    await assert.rejects(runtime.remount(saved), /cannot remount/);
    await installStyles(env.document, loadStyles, runtime.prepare());
    await runtime.mount(saved);
    const redraw = runtime.remount({ ...saved, head: { revision: 2 } });
    const rejected = assert.rejects(redraw, /Could not load held|mount failed|cleanup failed|cancelled/i);
    if (failure !== "cleanup") {
      await tick();
      if (failure === "close") runtime.close();
      env.document.finish("held.css", { ok: failure !== "style" });
    }
    await rejected;
    runtime.close();
    env.compact.dispatchEvent(new Event("change"));
    assert.throws(() => runtime.mount(saved), /closed/);
    assert.deepEqual(events, ["header mounted", "script mounted 1", "script cleaned 1",
      ...(failure === "mount" ? ["script mounted 2", "script cleaned 2"] : []),
      "header cleaned", "header released"], failure);
  }
});


test("closing after remounted owners start reads invalidates the redraw and releases all owners", async () => {
  const env = fixture(), events = [];
  env.document = styleDocument();
  let context, finishRead;
  const header = { ...descriptor("header", 10, ctx => {
    context = ctx;
    ctx.defer(() => events.push("header cleaned"));
  }), persistOnScriptRemount: true, release: () => events.push("header released") };
  const script = descriptor("script", 20, ctx => {
    const revision = ctx.savedProject.head.revision;
    events.push("script mounted " + revision);
    ctx.defer(() => events.push("script cleaned " + revision));
    if (revision === 2) return new Promise(resolve => { finishRead = resolve; });
  });
  const runtime = createRegionRuntime(env, [header, script]);
  await installStyles(env.document, loadStyles, runtime.prepare());
  const saved = { head: { revision: 1 } };
  await runtime.mount(saved);
  assert.throws(() => context.defer(() => {}), /during region mount/);
  const redraw = runtime.remount({ ...saved, head: { revision: 2 } });
  await tick();
  assert.deepEqual(events, ["script mounted 1", "script cleaned 1", "script mounted 2"]);
  const rejected = assert.rejects(redraw, /cancelled/);
  runtime.close();
  finishRead();
  await rejected;
  assert.equal(context.savedProject, undefined);
  assert.equal(context.scriptRemountToken, null);
  await assert.rejects(runtime.remount(saved), /cannot remount/);
  assert.deepEqual(events, ["script mounted 1", "script cleaned 1", "script mounted 2",
    "script cleaned 2", "header cleaned", "header released"]);
});

test("eligible bases wait for a saved receipt, preserve cascade and load each source once", async () => {
  const document = styleDocument(), env = {...fixture(), document};
  let predicates = 0, deltas = 0, mounts = 0;
  const a = {...descriptor("a", 10), styleStates: () => [{styleFiles:{base:"a.css", delta:"a-state.css"}}]};
  const b = {...descriptor("b", 20, () => { mounts++; }), styles:["b.css","b-hand.css"],
    shouldLoadStyles(ctx) { predicates++; return ctx.savedProject.showB; },
    styleStates() { deltas++; return [{styleFiles:{base:"b.css",delta:"b-state.css"}}]; }};
  const c = descriptor("c", 30);
  const runtime = createRegionRuntime(env, [c,b,a]);
  assert.deepEqual(runtime.prepare(), ["a.css","b.css","b-hand.css","c.css"]);
  const initial = runtime.loadBaseStyles();
  assert.equal(predicates, 0);
  assert.deepEqual(document.requests.map(r => r.file), ["a.css","c.css"]);
  document.finish("a.css"); document.finish("c.css"); await initial;
  await runtime.loadBaseStyles({showB:false});
  const hidden = runtime.loadStateStyles({showB:false});
  await tick(); document.finish("a-state.css"); await hidden;
  assert.equal(deltas, 0);
  assert.equal(document.css, ".a-css {}\n.a-state-css {}\n.c-css {}");
  await runtime.mount({showB:false}); assert.equal(mounts,1);
  runtime.dispose();
  const late = runtime.loadBaseStyles({showB:true});
  await tick();
  document.finish("b-hand.css"); await tick();
  assert.equal(document.css, ".a-css {}\n.a-state-css {}\n.c-css {}", "no partial publication");
  document.finish("b.css"); await late;
  const visible = runtime.loadStateStyles({showB:true});
  await tick(); document.finish("b-state.css"); await visible;
  const expected = ".a-css {}\n.a-state-css {}\n.b-css {}\n.b-state-css {}\n.b-hand-css {}\n.c-css {}";
  assert.equal(document.css, expected);
  await runtime.loadBaseStyles({showB:true}); await runtime.loadStateStyles({showB:true});
  assert.equal(document.css, expected);
  assert.equal(document.requests.length,6);
});

test("late base failure preserves the installed sheet, permits retry and rejects hidden deltas", async () => {
  const document = styleDocument(), files = ["a.css","b.css","c.css"];
  const initial = loadStyles(document,files,["a.css"]);
  document.finish("a.css"); await initial;
  const original = document.adoptedStyleSheets[1];
  const late = loadStyles(document,files,["b.css","c.css"]);
  await tick(); document.finish("b.css"); document.finish("c.css",{ok:false});
  await assert.rejects(late,/c.css/);
  assert.equal(document.adoptedStyleSheets[1],original);
  const retry = loadStyles(document,files,["b.css","c.css"]);
  await tick(); document.finish("c.css"); document.finish("b.css"); await retry;
  assert.equal(document.css,".a-css {}\n.b-css {}\n.c-css {}");
  const hidden = styleDocument();
  const installed = loadStyles(hidden,files,["a.css"]);
  hidden.finish("a.css"); await installed;
  const region = createRegionRuntime({...fixture(),document:hidden},[
    {...descriptor("b",20),styleStates:()=>[{styleFiles:{base:"b.css",delta:"b-state.css"}}]}]);
  await assert.rejects(region.loadStateStyles({}),/Base stylesheet is not loaded/);
  assert.deepEqual(hidden.requests.map(r=>r.file),["a.css"]);
});

test("script redraw awaits a newly eligible base before mounting and does not re-fetch on later redraws", async () => {
  const document = styleDocument(), env = {...fixture(), document};
  const seen = [];
  const a = descriptor("a",10);
  const b = {...descriptor("b",20,ctx => {
    if (ctx.savedProject.show) {
      assert.ok(document.css.includes(".b-css {}"));
      seen.push(ctx.savedProject.head.revision);
    }
  }), shouldLoadStyles:ctx=>ctx.savedProject.show};
  const runtime = createRegionRuntime(env,[a,b]);
  runtime.prepare();
  const start = runtime.loadBaseStyles();
  document.finish("a.css"); await start;
  const saved = {head:{revision:1},show:false};
  await runtime.mount(saved);
  const redraw = runtime.remount({...saved,head:{revision:2},show:true});
  await tick();
  assert.deepEqual(seen,[]);
  assert.equal(document.css,".a-css {}");
  document.finish("b.css"); await redraw;
  assert.deepEqual(seen,[2]);
  await runtime.remount({...saved,head:{revision:3},show:true});
  assert.deepEqual(seen,[2,3]);
  assert.deepEqual(document.requests.map(r=>r.file),["a.css","b.css"]);
});

test("a script redraw updates the owners that stay in mount order, and hands a replaced owner's view on once", async () => {
  const env = fixture(), events = [];
  env.document = styleDocument();
  let view = "opened";
  const kept = [];
  const stays = { ...descriptor("stays", 10, ctx => {
    ctx.defer(() => events.push("stays cleaned"));
    ctx.onScriptRedraw(() => events.push("follows " + ctx.savedProject.head.revision));
  }), persistOnScriptRemount: true };
  const replaced = descriptor("replaced", 20, ctx => {
    kept.push(ctx.carry(() => { events.push("asked"); return view; }));
    events.push("mounted " + ctx.savedProject.head.revision);
    ctx.defer(() => events.push("cleaned"));
  });
  const last = { ...descriptor("last", 30, ctx => { ctx.onScriptRedraw(() => events.push("last follows")); }), persistOnScriptRemount: true };
  const runtime = createRegionRuntime(env, [stays, replaced, last]);
  await installStyles(env.document, loadStyles, runtime.prepare());
  const saved = { head: { revision: 1 } };
  await runtime.mount(saved);
  await runtime.remount({ ...saved, head: { revision: 2 } });
  view = undefined;
  await runtime.remount({ ...saved, head: { revision: 3 } });
  assert.deepEqual(events, ["mounted 1", "asked", "cleaned", "follows 2", "mounted 2", "last follows",
    "asked", "cleaned", "follows 3", "mounted 3", "last follows"]);
  assert.deepEqual(kept, [undefined, "opened", undefined]);
  // A full teardown is not a redraw: nothing is kept for the next mount, or asked for.
  view = "stale";
  runtime.dispose();
  events.length = 0;
  await runtime.mount(saved);
  assert.deepEqual(events, ["mounted 1"]);
  assert.equal(kept.at(-1), undefined);
  runtime.close();
});

test("#1979: a script redraw measures again after every owner has mounted, before it reports done", async () => {
  const env = fixture(), events = [];
  env.document = styleDocument();
  const cards = descriptor("cards", 10, ctx => {
    events.push("cards mounted");
    ctx.onRedrawSettled(() => events.push("cards measured " + (ctx.scriptRemountToken ? "in the redraw" : "late")));
  });
  const zones = descriptor("zones", 20, () => { events.push("zones mounted"); });
  const runtime = createRegionRuntime(env, [cards, zones]);
  await installStyles(env.document, loadStyles, runtime.prepare());
  const saved = { head: { revision: 1 } };
  await runtime.mount(saved);
  assert.deepEqual(events, ["cards mounted", "zones mounted"]);
  for (const revision of [2, 3]) {
    events.length = 0;
    await runtime.remount({ ...saved, head: { revision } });
    // Only the present mount measures; the replaced one's registration went with it.
    assert.deepEqual(events, ["cards mounted", "zones mounted", "cards measured in the redraw"]);
  }
  runtime.close();
});

test("view preferences follow verified mount receipts and clear on teardown", async () => {
  const env = fixture(), persisted = new Map(), observed = [];
  env.document.defaultView = { localStorage: {
    getItem: key => persisted.get(key),
    setItem: (key, value) => persisted.set(key, value),
  } };
  let preferences;
  const region = descriptor("personal-view", 10, ctx => {
    preferences = ctx.viewPreferences;
    observed.push(preferences.get().size);
    ctx.defer(preferences.subscribe(values => observed.push(values.size)));
  });
  const runtime = createRegionRuntime(env, [region]);
  runtime.prepare();
  await runtime.mount({ actorId: "one" });
  preferences.set("size", 145);
  assert.deepEqual(observed, [100, 145]);
  runtime.dispose();
  assert.equal(preferences.get().size, 100);
  assert.deepEqual(observed, [100, 145], "owner unsubscribes before actor clears");
  await runtime.mount({ actorId: "two" });
  assert.equal(preferences.get().size, 100);
  preferences.set("size", 85);
  runtime.dispose();
  await runtime.mount({ actorId: "one" });
  assert.equal(preferences.get().size, 145);
  runtime.dispose();
  await runtime.mount({ actorId: null });
  assert.equal(preferences.get().size, 100);
  preferences.set("size", 150);
  runtime.close();
  assert.equal(preferences.get().size, 100);
  assert.equal(persisted.size, 2, "anonymous state never writes to storage");
});
