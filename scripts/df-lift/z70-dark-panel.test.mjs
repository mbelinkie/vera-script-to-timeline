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

test("saved audio model excludes unknown roles and binds real titles literally without mutating data", () => {
  const doc = { rowAudioSpans: [
    { id: "fx", role: "sound_effect", source: { researchSelection: { title: "FX" } } },
    { id: "music-a", source: { researchSelection: { title: "Saved <literal> & title" } } },
    { id: "music-b", role: "music", source: {} },
    { id: "", role: "music" },
    null,
  ] };
  const before = structuredClone(doc);
  assert.deepEqual(savedMusicPanels(doc), [
    { id: "music-a", title: "Saved <literal> & title", selection: null },
    { id: "music-b", title: "Saved sound", selection: null },
  ]);
  assert.deepEqual(firstSavedMusicPanel(doc), { id: "music-a", title: "Saved <literal> & title", selection: null });
  assert.deepEqual(doc, before);
  for (const input of [undefined, {}, { rowAudioSpans: [] }, { rowAudioSpans: [doc.rowAudioSpans[0]] }]) {
    assert.equal(firstSavedMusicPanel(input), null);
  }
  for (const [startMs, endMs, expected] of [[0, 160_000, "2:40"], [1000, 6000, "0:05"], [0, 2500, "0:02.5"],
    [0, 72_250, "1:12.25"], [5000, 5000, null], [-1, 5000, null], [0, undefined, null], ["0", 5000, null]]) {
    const cue = { id: "m", source: { researchSelection: { title: "T", startMs, endMs } } };
    assert.equal(firstSavedMusicPanel({ rowAudioSpans: [cue] }).selection, expected);
  }
});

test("floating and reusable side base bind heading and inert close at both sizes", () => {
  for (const viewport of viewports) {
    const cue = { id: "saved-music-id", title: "Music <literal>" };
    for (const root of [createFloatingPanel(runtimeDocument, viewport, cue),
      createSidePanel(runtimeDocument, viewport, cue.title)]) {
      const h3 = root.querySelector("h3"), close = root.querySelector("button");
      assert.equal(text(h3), root.attrs["data-z70-shell-tone"] === "audio-trim" ? "Trim and timing · ♪ " + cue.title : cue.title);
      assert.equal(root.attrs["aria-labelledby"], h3.attrs.id);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(close.attrs["aria-disabled"], "true");
      assert.equal(close.attrs.tabindex, "-1");
      assert.equal(close.attrs.disabled, "");
      assert.equal(close.attrs.type, "button");
      assert.equal(text(close), "✕");
      assert.ok(elements(root).every(node => !Object.keys(node.attrs).some(key => key.startsWith("on"))));
    }
    const music = createFloatingPanel(runtimeDocument, viewport, cue);
    assert.equal(music.attrs["data-z70-dark-panel"], cue.id);
    assert.equal(music.attrs["data-z70-shell-tone"], "audio-trim");
    assert.equal(text(elements(music).find(node => node.attrs?.["data-f"] === "tsrcid")), "Audio file · length not saved");
    const footer = music.children[2];
    assert.equal(footer.attrs["data-f"], "tfoot");
    const controls = elements(footer).filter(node => node.tag === "button");
    assert.deepEqual(controls.map(node => node.attrs["data-f"]), ["step-back", "play", "step-fwd", "prange", "loop", "set-in", "set-out"]);
    assert.ok(controls.every(node => node.attrs.disabled === "" && node.attrs.tabindex === "-1"));
    assert.equal(music.attrs["data-audit-audio-timing"], "diagnostic");
    assert.equal(music.attrs["data-audit-audio-editable"], "false");
    assert.ok(controls.every(node => node.attrs["data-z70-unwired"] === "" &&
      node.attrs["data-unavailable-condition"] === "audio.trim.no-verified-geometry"));
    assert.equal(text(elements(footer).find(node => node.attrs?.["data-f"] === "phlabel")), "—");
    const shell = createFloatingShell(runtimeDocument, viewport, "Shared title");
    assert.equal(shell.attrs["data-z70-dark-panel"], undefined);
    assert.equal(shell.attrs["data-z70-shell-tone"], undefined);
    assert.equal(shell.children.length, 2);
    assert.equal(text(shell.querySelector("h3")), "Shared title");
    assert.equal(shell.querySelector("button").attrs.disabled, "");
  }
});

test("audio trim shell has the S17 r10 tone and geometry without restyling the neutral shell or side body", async () => {
  const css = await readFile(new URL("z70-dark-panel.css", next), "utf8");
  const selector = '[data-z70-shell-tone="audio-trim"][data-df-lift="z70-floating-shell"]';
  const rule = (suffix) => {
    const start = css.indexOf(selector + suffix + '[data-df-node="0"] {');
    assert.notEqual(start, -1);
    return css.slice(start, css.indexOf("}", start));
  };
  assert.match(rule("[data-df-variant]"), /background-color: #1a1724;/);
  assert.match(rule("[data-df-variant]"), /border-color: #4a4170;/);
  for (const [viewport, width, left] of [[viewports[0], 540, 730], [viewports[1], 480, 534]]) {
    const declarations = rule('[data-df-variant="' + viewport + '"]');
    assert.match(declarations, new RegExp("width: " + width + "px;"));
    assert.match(declarations, new RegExp("left: " + left + "px;"));
    assert.match(declarations, new RegExp("inset-inline-start: " + left + "px;"));
    assert.equal(Number(viewport.split("x")[0]) - width - left, 10);
  }
  assert.match(css, /@media \(1024px < width < 1280px\) \{[\s\S]*?right: 10px;/u);
  assert.match(css, /inset-inline-end: 10px;/u);
  assert.match(css, /max-height: min\(656px, calc\(100vh - 144px\)\);/u);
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
  assert.equal(frame.children[1].attrs["data-z70-shell-tone"], "audio-trim");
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
    ["float=lower-third", "lower-third"], ["float=history", "history"], ["float=unknown", null], ["panel=stash", null]]) {
    assert.equal(requestedFloat(new URLSearchParams(query)), expected);
  }
});

async function fieldsCapture() {
  const { stateHook, floatingRegionId, audioRegionId, sideRegionId, fieldsTitleRegionId, trimPartRegionIds, lockedRegionIds } = await import("./z70-dark-panel.measure-state.mjs");
  const manifest = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z70.json", import.meta.url), "utf8"));
  const owned = manifest.regions.filter(stateHook.matches);
  assert.deepEqual(owned.map(region => region.id), [floatingRegionId, audioRegionId, sideRegionId, fieldsTitleRegionId, ...trimPartRegionIds]);
  assert.deepEqual(owned.filter(region => region.status === "locked").map(region => region.id), lockedRegionIds);
  assert.ok(owned.filter(region => region !== owned[2]).every(region => stateHook.plan(region)));
  assert.equal(stateHook.plan({ id: "s17.dfz-z70-unreachable" }), null);
  return { region: owned[0], plan: stateHook.plan(owned[0]) };
}

test("Z70 fields manifest selects the real lower-third root", async () => {
  const { region } = await fieldsCapture();
  assert.equal(region.app.selector, "[data-z72-panel]");
  assert.equal(region.status, "pending");
  assert.match(region.note, /cause proven/);
  assert.deepEqual(region.viewports, viewports);
});

test("Z70 fields capture requests lower-third rather than music", async () => {
  const { plan } = await fieldsCapture();
  assert.deepEqual(plan.query, { float: "lower-third" });
});

test("Z70 fields capture requires a saved occurrence and default fields body at both sizes", async () => {
  const { plan } = await fieldsCapture();
  const selector = "[data-z72-panel]";
  const body = selector + ' > [data-df-family="z72-fields"]';
  for (const viewport of viewports) {
    const root = { "data-df-lift": "z70-floating-shell", "data-df-variant": viewport, "data-z72-panel": "saved-overlay" };
    const fields = { "data-df-lift": "z72-fields-default", "data-df-variant": viewport };
    const nodes = new Map([[selector, root], [body, fields]]);
    const page = { locator: key => ({
      count: async () => Number(nodes.has(key)),
      getAttribute: async attr => nodes.get(key)?.[attr],
    }) };
    const verify = () => plan.verify({ page, viewport });
    await verify();
    nodes.delete(body);
    await assert.rejects(verify, /matched 0 elements/);
    nodes.set(body, fields);
    fields["data-df-lift"] = "z72-fields-lookup-unavailable";
    await assert.rejects(verify, /wrong seeded state/);
    fields["data-df-lift"] = "z72-fields-default";
    fields["data-df-variant"] = viewports.find(size => size !== viewport);
    await assert.rejects(verify, /wrong seeded state/);
    fields["data-df-variant"] = viewport;
    delete root["data-z72-panel"];
    await assert.rejects(verify, /real saved lower-third occurrence/);
    root["data-z72-panel"] = "saved-overlay";
    root["data-z70-shell-tone"] = "audio-trim";
    await assert.rejects(verify, /neutral fields shell/);
    delete root["data-z70-shell-tone"];
    nodes.set("[data-z70-dark-panel]", { "data-z70-dark-panel": "saved-music" });
    await assert.rejects(verify, /only floating panel/);
    nodes.delete("[data-z70-dark-panel]");
    nodes.delete(selector);
    await assert.rejects(verify, /matched 0 elements/);
  }
});

test("Z70 audio capture reaches the matching saved cue and real trim body at both approved sizes", async () => {
  const { stateHook, audioRegionId } = await import("./z70-dark-panel.measure-state.mjs");
  const { regions } = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z70.json", import.meta.url), "utf8"));
  const region = regions.find(r => r.id === audioRegionId);
  assert.equal(region.status, "pending");
  assert.match(region.note, /cause proven/);
  assert.equal(region.state, "s17.2a");
  assert.deepEqual(region.viewports, viewports);
  const plan = stateHook.plan(region);
  assert.deepEqual(plan.query, { float: "music" });
  const selector = region.app.selector;
  const body = selector + ' > [data-z71-music-body]';
  for (const viewport of viewports) {
    const root = { "data-df-lift": "z70-floating-shell", "data-df-variant": viewport,
      "data-z70-dark-panel": "saved-music", "data-z70-shell-tone": "audio-trim" };
    const content = { "data-df-lift": "z71-music-body", "data-df-variant": viewport, "data-z71-music-body": "saved-music" };
    const nodes = new Map([[selector, root], [body, content], ['[data-f="float"]', root]]);
    const page = { locator: key => ({ count: async () => Number(nodes.has(key)), getAttribute: async attr => nodes.get(key)?.[attr] }) };
    const verify = () => plan.verify({ page, viewport });
    await verify();
    content["data-z71-music-body"] = "another-cue";
    await assert.rejects(verify, /real saved cue/);
    content["data-z71-music-body"] = "saved-music";
    delete root["data-z70-shell-tone"];
    await assert.rejects(verify, /audio-trim shell/);
    root["data-z70-shell-tone"] = "audio-trim";
    nodes.set("[data-z72-panel]", {});
    await assert.rejects(verify, /only floating panel/);
    nodes.delete("[data-z72-panel]");
    nodes.delete(body);
    await assert.rejects(verify, /matched 0 elements/);
  }
});

test("Z70 side base remains pending and cannot substitute the Library column for a role chooser", async () => {
  const { stateHook, sideRegionId } = await import("./z70-dark-panel.measure-state.mjs");
  const { regions } = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z70.json", import.meta.url), "utf8"));
  const region = regions.find(r => r.id === sideRegionId);
  assert.equal(region.status, "pending");
  assert.equal(region.state, "s17.3a");
  assert.equal(region.app.selector, '[data-df-lift="z70-side-shell"]');
  assert.match(region.app.unreachable, /no mounted role-chooser consumer/);
  assert.match(region.note, /#1124 owns placement and must verify and lock this region/);
  assert.deepEqual(region.viewports, viewports);
  assert.equal(stateHook.plan(region), null);
});

test("all saved roles share one selectable panel and unknown or duplicate IDs fail closed", () => {
  const spans = ["music", "effects", "ambience", "dialogue"].map(role => ({ id: role, role, source: { researchSelection: { title: role } } }));
  assert.deepEqual(savedMusicPanels({ rowAudioSpans: spans }).map(cue => cue.id), spans.map(cue => cue.id));
  assert.deepEqual(savedMusicPanels({ rowAudioSpans: [...spans, { ...spans[0], role: "effects" }] }).map(cue => cue.id), ["effects", "ambience", "dialogue"]);
});
