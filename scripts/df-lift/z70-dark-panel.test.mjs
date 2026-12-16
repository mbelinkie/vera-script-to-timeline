/* global URL, structuredClone, URLSearchParams */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import * as floating from "../../packages/project-service-host/browser/next/z70-floating-shell.generated.js";
import * as side from "../../packages/project-service-host/browser/next/z70-side-shell.generated.js";
import * as header from "../../packages/project-service-host/browser/next/z70-side-header.generated.js";

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const viewports = ["1280x800", "1024x768"];
const document = {
  createTextNode: text => ({ text }),
  createElementNS(namespace, tag) {
    return { namespace, tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; },
      append(...children) { this.children.push(...children); },
    };
  },
};
const elements = node => [node, ...node.children.filter(child => child.tag).flatMap(elements)];
const text = node => node.text ?? node.children.map(text).join("");
const cssRoot = (css, name, viewport) => {
  const selector = '[data-df-lift="' + name + '"][data-df-variant="' + viewport + '"][data-df-node="0"] {';
  const start = css.indexOf(selector);
  assert.notEqual(start, -1);
  return css.slice(start, css.indexOf("}", start));
};

test("Z70 uses only the re-briefed S17 states and separates reusable shells from feature contents", async () => {
  const { commands } = JSON.parse(await readFile(new URL("./regions/z70.lift.json", import.meta.url), "utf8"));
  assert.deepEqual(commands.map(args => args[args.indexOf("--name") + 1]), [floating.name, side.name, header.name]);
  assert.deepEqual(commands.map(args => args[args.indexOf("--state") + 1]), ["s17.1b", "s17.3a", "s17.3a"]);
  assert.ok(commands.every(args => args[args.indexOf("--design") + 1] === "s17-r10"));
  assert.ok(commands[0].includes("--stop-at"));
  assert.ok(commands[1].includes("--shell"));
  for (const viewport of viewports) {
    const f = floating.variants[viewport].tree;
    assert.equal(f.attrs.role, "dialog");
    const body = f.children.filter(child => child.tag).at(-1);
    assert.equal(body.boundary, true);
    assert.deepEqual(body.children, []);
    assert.equal(side.variants[viewport].tree.tag, "aside");
    assert.deepEqual(side.variants[viewport].tree.children, []);
    for (const mod of [floating, header]) {
      const shape = elements(mod.variants[viewport].tree);
      assert.equal(shape.filter(node => node.tag === "h3").length, 1);
      assert.equal(shape.filter(node => node.tag === "button").length, 1);
      assert.equal(shape.find(node => node.tag === "button").attrs.type, "button");
    }
  }
});

test("Z70 variants retain dark surfaces and require all caller-owned values without sample content", async () => {
  for (const mod of [floating, side, header]) {
    assert.deepEqual(Object.keys(mod.variants), viewports);
    const css = await readFile(new URL(mod.name + ".generated.css", next), "utf8");
    assert.doesNotMatch(css, /url\s*\(|data:image|blob:/iu);
    for (const viewport of viewports) {
      const { slots, tree, diagnostics } = mod.variants[viewport];
      assert.deepEqual(diagnostics, mod === side ? [] : ["unsupported-attribute: type"]);
      assert.equal(new Set(slots.map(slot => slot.key)).size, slots.length);
      assert.doesNotMatch(JSON.stringify(tree), /EV24|Nemo|Eurovision|Place audio only|Library/);
      assert.ok(slots.every(slot => !slot.kind.startsWith("media") && !slot.kind.startsWith("pseudo-")));
      const values = Object.fromEntries(slots.map(slot => [slot.key, slot.kind === "text" ? "Caller text" : "caller-id"]));
      const root = mod.instantiate(document, viewport, values);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(root.attrs["data-df-lift"], mod.name);
      assert.equal(text(root).trim().replace(/\s+/g, " "), mod === side ? "" : "Caller textCaller text");
      for (const key of Object.keys(values)) {
        const incomplete = { ...values };
        delete incomplete[key];
        assert.throws(() => mod.instantiate(document, viewport, incomplete), /Missing text\/attribute binding/);
      }
      const declarations = cssRoot(css, mod.name, viewport);
      if (mod === floating) {
        assert.match(declarations, /background-color: rgb\(22, 25, 32\);/);
        assert.match(declarations, /position: absolute;/);
        assert.match(declarations, new RegExp("width: " + (viewport === "1280x800" ? "560" : "520") + "px;"));
      } else if (mod === side) {
        assert.match(declarations, /background-color: rgb\(21, 24, 29\);/);
        assert.match(declarations, /padding-top: 12px;/);
        assert.match(declarations, new RegExp("width: " + (viewport === "1280x800" ? "340" : "296") + "px;"));
      }
    }
  }
});

import { firstSavedMusicPanel, savedMusicPanels } from "../../packages/project-service-host/browser/next/z70-dark-panel-model.js";
import { createFloatingPanel, createSidePanel, mountZ70, requestedFloat } from "../../packages/project-service-host/browser/next/z70-dark-panel.js";
import { createFloatingShell } from "../../packages/project-service-host/browser/next/z70-floating-shell.js";
import descriptor from "../../packages/project-service-host/browser/next/96-z70-dark-panel.region.js";

function fakeElement(tag) {
  return {
    tag, attrs: {}, children: [], parent: null,
    setAttribute(key, value) { this.attrs[key] = value; },
    append(...children) {
      for (const child of children) {
        child.parent = this;
        this.children.push(child);
      }
    },
    querySelector(tag) { return elements(this).find(node => node.tag === tag); },
    remove() {
      if (this.parent) {
        this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.parent = null;
      }
    },
  };
}
const runtimeDocument = {
  createElementNS(_namespace, tag) { return fakeElement(tag); },
  createTextNode(value) { return { text: value }; },
};

test("saved music model excludes nonmusic and binds real titles literally without mutating data", () => {
  const doc = { rowAudioSpans: [
    { id: "fx", role: "sound_effect", source: { researchSelection: { title: "FX" } } },
    { id: "music-a", source: { researchSelection: { title: "Saved <literal> & title" } } },
    { id: "music-b", role: "music", source: {} },
    { id: "", role: "music" },
    null,
  ] };
  const before = structuredClone(doc);
  assert.deepEqual(savedMusicPanels(doc), [
    { id: "music-a", title: "Saved <literal> & title" },
    { id: "music-b", title: "Saved music cue" },
  ]);
  assert.deepEqual(firstSavedMusicPanel(doc), { id: "music-a", title: "Saved <literal> & title" });
  assert.deepEqual(doc, before);
  for (const input of [undefined, {}, { rowAudioSpans: [] }, { rowAudioSpans: [doc.rowAudioSpans[0]] }]) {
    assert.equal(firstSavedMusicPanel(input), null);
  }
});

test("floating and reusable side base bind heading and inert close at both sizes", () => {
  for (const viewport of viewports) {
    const cue = { id: "saved-music-id", title: "Music <literal>" };
    for (const root of [createFloatingPanel(runtimeDocument, viewport, cue),
      createSidePanel(runtimeDocument, viewport, cue.title)]) {
      const h3 = root.querySelector("h3"), close = root.querySelector("button");
      assert.equal(text(h3), cue.title);
      assert.equal(root.attrs["aria-labelledby"], h3.attrs.id);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(close.attrs["aria-disabled"], "true");
      assert.equal(close.attrs.tabindex, "-1");
      assert.equal(close.attrs.disabled, "");
      assert.equal(close.attrs.type, "button");
      assert.equal(text(close), "✕");
      assert.ok(elements(root).every(node => !Object.keys(node.attrs).some(key => key.startsWith("on"))));
    }
    assert.equal(createFloatingPanel(runtimeDocument, viewport, cue).attrs["data-z70-dark-panel"], cue.id);
    const shell = createFloatingShell(runtimeDocument, viewport, "Shared title");
    assert.equal(shell.attrs["data-z70-dark-panel"], undefined);
    assert.equal(text(shell.querySelector("h3")), "Shared title");
    assert.equal(shell.querySelector("button").attrs.disabled, "");
  }
});

test("region mounts only an owned floating panel, resizes and disposes without disturbing shell", () => {
  assert.equal(descriptor.styleOrder, 170);
  assert.equal(descriptor.mount, mountZ70);
  assert.deepEqual(descriptor.styles, [floating.name + ".generated.css", side.name + ".generated.css",
    header.name + ".generated.css", "z70-dark-panel.css"]);
  assert.ok(descriptor.styles.every(file => !file.endsWith("-base.generated.css")),
    "standalone lifts must not use the reserved family base suffix");
  const frame = fakeElement("main");
  const row = fakeElement("div"), scroller = fakeElement("section"), panel = fakeElement("aside");
  row.append(scroller, panel);
  frame.append(row);
  const disposals = [], resizes = [];
  let viewport = viewports[0];
  const ctx = {
    frame, document: runtimeDocument, viewport: () => viewport, params: new URLSearchParams("float=music"),
    savedProject: { head: { document: { activeDraft: { blocks: [] }, rowAudioSpans: [
      { id: "actual", role: "music", source: { researchSelection: { title: "Actual track" } } },
    ] } } },
    requireSlot(name) { assert.equal(name, "sidePanel"); return panel; },
    defer(fn) { disposals.push(fn); },
    onResize(fn) { resizes.push(fn); },
  };
  mountZ70(ctx);
  assert.equal(frame.children.length, 2);
  const old = frame.children[1];
  assert.equal(old.attrs["data-z70-dark-panel"], "actual");
  assert.equal(old.attrs["data-df-variant"], viewport);
  viewport = viewports[1];
  resizes[0]();
  assert.equal(old.parent, null);
  assert.equal(frame.children.length, 2);
  assert.equal(frame.children[1].attrs["data-df-variant"], viewport);
  assert.deepEqual(row.children, [scroller, panel]);
  assert.equal(panel.children.length, 0);
  disposals[0]();
  assert.deepEqual(frame.children, [row]);
  for (const query of ["", "float=unknown", "float=lower-third", "float=Music"]) {
    ctx.params = new URLSearchParams(query);
    mountZ70(ctx);
    assert.deepEqual(frame.children, [row]);
  }
  ctx.params = new URLSearchParams("float=music");
  ctx.savedProject = { head: { document: { rowAudioSpans: [] } } };
  mountZ70(ctx);
  assert.deepEqual(frame.children, [row]);
});

test("only the three explicit float values are recognized", () => {
  for (const [query, expected] of [["", null], ["float=", null], ["float=music", "music"],
    ["float=lower-third", "lower-third"], ["float=history", "history"], ["float=unknown", null], ["z11-state=stash", null]]) {
    assert.equal(requestedFloat(new URLSearchParams(query)), expected);
  }
});

test("Z70 measure hook explicitly selects saved music on the shared shell", async () => {
  const { stateHook, floatingRegionId } = await import("./z70-dark-panel.measure-state.mjs");
  const selector = "[data-z70-dark-panel]";
  const plan = stateHook.plan({ id: floatingRegionId, app: { selector } });
  assert.deepEqual(plan.query, { float: "music" });
  assert.equal(stateHook.plan({ id: "s17.dfz-z70-unreachable" }), null);
  const attrs = { "data-df-lift": "z70-floating-shell", "data-df-variant": viewports[0], "data-z70-dark-panel": "saved-music" };
  const page = { locator(key) {
    assert.equal(key, selector);
    return { count: async () => 1, getAttribute: async attr => attrs[attr] };
  } };
  await plan.verify({ page, viewport: viewports[0] });
  delete attrs["data-z70-dark-panel"];
  await assert.rejects(plan.verify({ page, viewport: viewports[0] }), /real saved music cue/);
});
