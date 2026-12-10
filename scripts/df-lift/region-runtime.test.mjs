import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { loadRegions } from "./region-index.mjs";
import { createRegionRuntime, loadStyles, orderedStyles } from "../../packages/project-service-host/browser/next/region-runtime.js";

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
    assert.ok((await readFile(new URL("../../packages/project-service-host/browser/next/" + file, import.meta.url))).length);
  }
});

const descriptor = (id, styleOrder, mount = () => {}) => ({ id, styleOrder, styles: [id + ".css"], mount });

test("registry rejects duplicate IDs, order and CSS, malformed CSS and missing mounts", () => {
  const a = descriptor("a", 10), b = descriptor("b", 20);
  for (const invalid of [[], [a, { ...b, id: "a" }], [a, { ...b, styleOrder: 10 }],
    [a, { ...b, styles: a.styles }], [{ ...a, styles: ["../escape.css"] }],
    [{ ...a, mount: undefined }], [{ ...a, styles: [] }]]) {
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

function styleDocument() {
  const links = [];
  return {
    links,
    createElement() {
      const link = new EventTarget();
      link.remove = () => {
        link.removed = true;
        links.splice(links.indexOf(link), 1);
      };
      link.before = next => links.splice(links.indexOf(link), 0, next);
      link.after = next => links.splice(links.indexOf(link) + 1, 0, next);
      return link;
    },
    head: {
      append: link => links.push(link),
      querySelector: selector => links.find(link => selector === 'link[href="' + link.href + '"]'),
    },
  };
}

test("style readiness awaits every link without reordering on load", async () => {
  const document = styleDocument();
  let ready = false;
  const promise = loadStyles(document, ["a.css", "b.css"]).then(() => { ready = true; });
  assert.deepEqual(document.links.map(link => link.href), ["./a.css", "./b.css"]);
  document.links[1].dispatchEvent(new Event("load"));
  await Promise.resolve();
  assert.equal(ready, false);
  document.links[0].dispatchEvent(new Event("load"));
  await promise;
  assert.equal(ready, true);
});

test("style failure rejects readiness and removes partially loaded links", async () => {
  const document = styleDocument();
  const promise = loadStyles(document, ["a.css", "b.css"]);
  const attempted = [...document.links];
  document.links[0].dispatchEvent(new Event("load"));
  document.links[1].dispatchEvent(new Event("error"));
  await assert.rejects(promise, /b.css/);
  assert.ok(attempted.every(link => link.removed));
  assert.deepEqual(document.links, []);
});

function styleFixture() {
  const env = fixture();
  const styles = styleDocument();
  Object.assign(env.document, styles);
  const paths = () => styles.links.map(link => link.href.slice(2));
  const fire = (file, event = "load") => {
    const link = styles.links.find(link => link.href === "./" + file);
    assert.ok(link, file);
    link.dispatchEvent(new Event(event));
  };
  return { env, paths, fire };
}

test("opt-in bases and deltas stay hidden until eligible, late bases keep global cascade", async () => {
  const { env, paths, fire } = styleFixture();
  let predicates = 0, states = 0, mounts = 0;
  const a = { ...descriptor("a", 10), styles: ["a.css", "a-hand.css"],
    styleStates: () => [{ styleFiles: { base: "a.css", delta: "a-state.css" } }] };
  const b = { ...descriptor("b", 20, () => { mounts++; }), styles: ["b.css", "b-hand.css"],
    shouldLoadStyles(ctx) { predicates++; return ctx.savedProject.showB; },
    styleStates() { states++; return [{ styleFiles: { base: "b.css", delta: "b-state.css" } }]; } };
  const c = descriptor("c", 30);
  const runtime = createRegionRuntime(env, [c, b, a]);
  assert.deepEqual(runtime.prepare(), ["a.css", "a-hand.css", "b.css", "b-hand.css", "c.css"]);
  let pending = runtime.loadBaseStyles();
  assert.deepEqual(paths(), ["a.css", "a-hand.css", "c.css"]);
  assert.equal(predicates, 0, "no saved receipt, no predicate evaluation");
  fire("c.css"); fire("a-hand.css"); fire("a.css"); await pending;
  await runtime.loadBaseStyles({ showB: false });
  pending = runtime.loadStateStyles({ showB: false });
  fire("a-state.css"); await pending;
  assert.equal(states, 0);
  assert.deepEqual(paths(), ["a.css", "a-state.css", "a-hand.css", "c.css"]);
  await runtime.mount({ showB: false });
  assert.equal(mounts, 1, "style eligibility must not suppress mount");
  runtime.dispose();
  pending = runtime.loadBaseStyles({ showB: true });
  assert.deepEqual(paths(), ["a.css", "a-state.css", "a-hand.css", "b.css", "b-hand.css", "c.css"]);
  let settled = false;
  pending.then(() => { settled = true; });
  fire("b-hand.css");
  await Promise.resolve();
  assert.equal(settled, false);
  fire("b.css"); await pending;
  pending = runtime.loadStateStyles({ showB: true });
  assert.deepEqual(paths(), ["a.css", "a-state.css", "a-hand.css", "b.css", "b-state.css", "b-hand.css", "c.css"]);
  fire("b-state.css"); await pending;
  await runtime.mount({ showB: true });
  runtime.dispose();
  await runtime.loadBaseStyles({ showB: false });
  await runtime.loadStateStyles({ showB: false });
  await runtime.loadBaseStyles({ showB: true });
  await runtime.loadStateStyles({ showB: true });
  assert.deepEqual(paths(), ["a.css", "a-state.css", "a-hand.css", "b.css", "b-state.css", "b-hand.css", "c.css"]);
});

test("failed late base batch rolls back only new links and can retry", async () => {
  const { env, paths, fire } = styleFixture();
  const a = descriptor("a", 10);
  const b = { ...descriptor("b", 20), styles: ["b.css", "b-hand.css"], shouldLoadStyles: () => true };
  const c = descriptor("c", 30);
  const runtime = createRegionRuntime(env, [a, b, c]);
  runtime.prepare();
  let pending = runtime.loadBaseStyles();
  fire("a.css"); fire("c.css"); await pending;
  pending = runtime.loadBaseStyles({});
  fire("b.css"); fire("b-hand.css", "error");
  await assert.rejects(pending, /b-hand.css/);
  assert.deepEqual(paths(), ["a.css", "c.css"]);
  pending = runtime.loadBaseStyles({});
  assert.deepEqual(paths(), ["a.css", "b.css", "b-hand.css", "c.css"]);
  fire("b.css"); fire("b-hand.css"); await pending;
  await runtime.loadBaseStyles({});
  assert.deepEqual(paths(), ["a.css", "b.css", "b-hand.css", "c.css"]);
});

test("hidden descriptors are validated before any style filtering", () => {
  const { env, paths } = styleFixture();
  const a = descriptor("a", 10);
  const b = { ...descriptor("b", 20), shouldLoadStyles: () => false };
  for (const invalid of [
    { ...b, shouldLoadStyles: true },
    { ...b, styles: ["../escape.css"] },
    { ...b, styles: a.styles },
    { ...b, styleOrder: a.styleOrder },
  ]) {
    assert.throws(() => createRegionRuntime(env, [a, invalid]).prepare());
    assert.deepEqual(paths(), []);
  }
});
