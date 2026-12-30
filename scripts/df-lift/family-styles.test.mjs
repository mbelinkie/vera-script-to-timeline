// The live page loads each family's base plus only the delta of the state it renders,
// in the position the previous per-state stylesheet held.
// A new region's own assertions belong in its zNN-*.test.mjs, not in this shared file.
import assert from "node:assert/strict";
import { test } from "node:test";
import { access, readdir, readFile } from "node:fs/promises";
import { loadRegions } from "./region-index.mjs";
import { styleDocument, tick, installStyles } from "./region-style-fixture.mjs";
import { createRegionRuntime, loadStyles, loadStateStyles, loadStateStyleBatch, orderedStyles, assertAggregateSource } from "../../packages/project-service-host/browser/next/region-runtime.js";
import { headerStyleStates } from "../../packages/project-service-host/browser/next/z10-header.js";
import { row2StyleStates } from "../../packages/project-service-host/browser/next/z11-row2.js";
import { narrationTemplate } from "../../packages/project-service-host/browser/next/narration-region.js";

const regions = await loadRegions();

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);

const template = (delta, base = "fam-base.generated.css") => ({ styleFiles: { base, delta } });
const base = "fam-base.generated.css";
const files = [base, "fam.css", "other.css"];
const names = document => document.css.split("\n").map(css => css.split(" ")[0]);

test("state batches preserve newest-first order and deduplicate concurrent and completed requests", async () => {
  const document = styleDocument();
  await installStyles(document, loadStyles, files);
  const first = loadStateStyleBatch(document, [template("a.css"), template("b.css"), template("c.css", "other.css")]);
  const second = loadStateStyleBatch(document, [template("d.css"), template("a.css"), template(null)]);
  await tick();
  document.finish("c.css");
  document.finish("b.css");
  await tick();
  assert.deepEqual(names(document), [".fam-base-generated-css", ".fam-css", ".other-css"]);
  document.finish("a.css");
  await first;
  await tick();
  document.finish("d.css");
  await second;
  assert.deepEqual(names(document), [".fam-base-generated-css", ".d-css", ".b-css", ".a-css", ".fam-css", ".other-css", ".c-css"]);
  const sheet = document.adoptedStyleSheets[1];
  await loadStateStyles(document, template("a.css"));
  assert.equal(document.adoptedStyleSheets[1], sheet);
  assert.equal(document.adoptedStyleSheets.length, 2);
  assert.equal(document.requests.filter(r => r.file === "a.css").length, 1);
});

test("identical pending requests share failure; a retry waits for every fetch to settle", async () => {
  const document = styleDocument();
  await installStyles(document, loadStyles, files);
  const requests = [template("a.css"), template("b.css")];
  const first = loadStateStyleBatch(document, requests);
  assert.equal(loadStateStyleBatch(document, requests), first);
  let settled = false;
  const rejection = assert.rejects(first, /a.css/).then(() => { settled = true; });
  await tick();
  document.finish("a.css", {ok: false});
  await tick();
  assert.equal(settled, false);
  document.finish("b.css");
  await rejection;
  const retry = loadStateStyleBatch(document, requests);
  await tick();
  document.finish("a.css");
  document.finish("b.css");
  await retry;
  assert.deepEqual(names(document), [".fam-base-generated-css", ".b-css", ".a-css", ".fam-css", ".other-css"]);
});

test("failed fetch, parse or adoption rolls back the entire state batch and permits retry", async () => {
  for (const failure of ["fetch", "parse", "adoption"]) {
    const document = styleDocument();
    await installStyles(document, loadStyles, files);
    const previous = document.adoptedStyleSheets;
    const failing = loadStateStyleBatch(document, [template("a.css"), template("b.css")]);
    await tick();
    document.failParse = failure === "parse";
    if (failure === "adoption") Object.defineProperty(document, "adoptedStyleSheets", { configurable: true, get: () => previous, set() { throw Error("adoption failed"); } });
    document.finish("a.css");
    document.finish("b.css", {ok: failure !== "fetch"});
    await assert.rejects(failing, /b.css|parse failed|adoption failed/);
    assert.equal(document.adoptedStyleSheets, previous);
    document.failParse = false;
    Object.defineProperty(document, "adoptedStyleSheets", { configurable: true, writable: true, value: previous });
    const retry = loadStateStyleBatch(document, [template("a.css"), template("b.css")]);
    await tick();
    document.finish("a.css");
    document.finish("b.css");
    await retry;
    assert.deepEqual(names(document), [".fam-base-generated-css", ".b-css", ".a-css", ".fam-css", ".other-css"]);
  }
});

test("invalid templates, unknown bases, base aliases and conflicting ownership are refused", async () => {
  const document = styleDocument();
  assert.throws(() => loadStateStyles(document, template("a.css")), /Base stylesheet is not loaded/);
  await installStyles(document, loadStyles, files);
  assert.throws(() => loadStateStyles(document, template("../escape.css")), /Invalid CSS/);
  assert.throws(() => loadStateStyles(document, template("fam.css")), /Invalid CSS/);
  assert.throws(() => loadStateStyles(document, {}), /Not a family template/);
  assert.throws(() => loadStateStyles(document, {styleFiles: {base, delta: undefined}}), /Not a family template/);
  await assert.rejects(loadStateStyleBatch(document, [template("a.css"), template("a.css", "other.css")]), /Conflicting base/);
  assert.equal(document.requests.length, files.length);
  const loading = loadStateStyles(document, template("a.css"));
  await tick();
  document.finish("a.css");
  await loading;
  await assert.rejects(loadStateStyles(document, template("a.css", "other.css")), /Conflicting base/);
  await loadStateStyles(document, template(null));
  assert.equal(document.requests.length, files.length + 1);
});

test("runtime waits for exactly the deltas its live mounts will render", async () => {
  const document = styleDocument();
  await installStyles(document, loadStyles, [base, "plain.css"]);
  const seen = [];
  const region = {
    id: "fam", styleOrder: 10, styles: [base], mount() {},
    styleStates: ctx => { seen.push(ctx.savedProject); return [template("fam-a.generated.css")]; },
  };
  const runtime = createRegionRuntime({ document, frame: {}, status: {}, compact: new EventTarget(), params: new URLSearchParams() }, [region, { id: "plain", styleOrder: 20, styles: ["plain.css"], mount() {} }]);
  const saved = { head: {} };
  let ready = false;
  const loading = runtime.loadStateStyles(saved).then(() => { ready = true; });
  await tick();
  assert.equal(ready, false);
  document.finish("fam-a.generated.css");
  await loading;
  assert.deepEqual(seen, [saved]);
  assert.deepEqual(names(document), [".fam-base-generated-css", ".fam-a-generated-css", ".plain-css"]);
});

const receipt = headerContext => ({ project: { title: "Saved" }, headerContext });

test("each region names the template its live mount renders, with that state's delta file", () => {
  for (const [role, name] of [["producer", "z10-header-authoring-producer"], ["viewer", "z10-header-authoring-viewer"], ["editor", "z10-header-authoring-editor"], [undefined, "z10-header-authoring-viewer"], ["researcher", "z10-header-authoring-researcher"]]) {
    const [selected] = headerStyleStates(receipt({ mode: "local", role }));
    assert.equal(selected.name, name);
    assert.equal(selected.family, "z10-header");
  }
  for (const [param, name] of [["stash", "z11-row2-stash"], ["comments", "z11-row2-comments"], ["role-viewer", "z11-row2-role-viewer"], ["role-producer", "z11-row2-role-producer"], ["default", "z11-row2-default"], ["bogus", "z11-row2-default"], [null, "z11-row2-default"]]) {
    assert.equal(row2StyleStates(param)[0].name, name);
  }
  for (const [query, name] of [["", "z21-prose-default"], ["text=small", "z21-prose-text-small"], ["thumbs=0", "z21-prose-thumbs-off"]]) {
    assert.equal(narrationTemplate(new URLSearchParams(query)).name, name);
  }
  assert.deepEqual(regions.filter(region => region.styleStates).map(region => region.id),
    regions.filter(region => region.styles.some(file => file.endsWith("-base.generated.css"))).map(region => region.id),
    "exactly the regions with a family base choose a state delta");
  const z22 = regions.find(region => region.id === "z22-annotations");
  const capFamilies = ["z22-cap-open", "z22-cap-close", "z22-clip-cap-open", "z22-clip-cap-close"];
  for (const [role, state] of [["editor", "default"], ["producer", "default"], ["viewer", "viewer"], ["researcher", "viewer"], [undefined, "viewer"], ["unknown", "viewer"]]) {
    const selected = z22.styleStates({ savedProject: receipt({ role }) });
    assert.deepEqual(selected.map(template => template.family), capFamilies);
    for (const template of selected) {
      assert.equal(template.name, template.family + "-" + state);
      assert.equal(template.styleFiles.base, template.family + "-base.generated.css");
      assert.equal(template.styleFiles.delta, template.name + ".generated.css");
    }
  }
  const camera = regions.find(region => region.id === "z30-on-camera");
  for (const [role, prefix] of [["editor", "z30-oc-"], ["viewer", "z30-oc-viewer-"], ["researcher", "z30-oc-viewer-"]]) {
    assert.deepEqual(camera.styleStates({ savedProject: receipt({ role }), params: new URLSearchParams("z30-state=role-viewer") })
      .map(template => template.name), [prefix + "wide", prefix + "tight"]);
  }
  const z33 = regions.find(region => region.id === "z33-graphics");
  for (const [role, query, name] of [
    ["editor", "", "z33-graphic-default"],
    // The old preview query no longer switches chrome; only the real role does.
    ["producer", "z33-state=role-viewer", "z33-graphic-default"],
    ["viewer", "", "z33-graphic-viewer"],
    ["researcher", "", "z33-graphic-viewer"],
    ["viewer", "z33-state=default", "z33-graphic-viewer"],
  ]) {
    const [selected] = z33.styleStates({ savedProject: receipt({ role }), params: new URLSearchParams(query) });
    assert.equal(selected.name, name);
    assert.equal(selected.family, "z33-graphic");
    assert.equal(selected.styleFiles.base, "z33-graphic-base.generated.css");
    assert.equal(selected.styleFiles.delta, name + ".generated.css");
  }
  const z34 = regions.find(region => region.id === "z34-connectors");
  for (const [role, state] of [["editor", "default"], ["producer", "default"], ["viewer", "role-viewer"], ["researcher", "role-viewer"], [undefined, "role-viewer"], ["unknown", "role-viewer"]]) {
    const selected = z34.styleStates({ savedProject: receipt({ role }) });
    assert.equal(selected.length, 2);
    for (const [i, edge] of ["open", "close"].entries()) {
      const family = "z34-overlay-" + edge;
      assert.equal(selected[i].name, family + "-" + state);
      assert.equal(selected[i].family, family);
      assert.equal(selected[i].styleFiles.base, family + "-base.generated.css");
      assert.equal(selected[i].styleFiles.delta, family + "-" + state + ".generated.css");
    }
  }
  const z35 = regions.find(region => region.id === "z35-visual-chrome");
  for (const [role, query, names] of [
    ["editor", "", ["z35-return-default", "z35-addzone-default"]],
    ["producer", "z35-state=add-visual&z35-row=row1", ["z35-return-default", "z35-addzone-default"]],
    ["editor", "z35-state=viewer", ["z35-return-default", "z35-addzone-default"]],
    ["viewer", "z35-state=add-visual&z35-row=row1", ["z35-return-viewer", "z35-addzone-viewer"]],
    ["researcher", "", ["z35-return-viewer", "z35-addzone-viewer"]],
    [undefined, "", ["z35-return-viewer", "z35-addzone-viewer"]],
  ]) {
    assert.deepEqual(z35.styleStates({ savedProject: receipt({ role }), params: new URLSearchParams(query) }).map(template => template.name), names);
  }
  const viewer = { project: { title: "Saved" }, headerContext: { role: "viewer" } };
  const z10 = regions.find(region => region.id === "z10-header");
  assert.equal(z10.styleStates({ savedProject: viewer })[0].name, "z10-header-authoring-viewer");
  for (const [role, query, name] of [
    ["producer", "z10-state=role-viewer", "z10-header-authoring-producer"],
    ["viewer", "z10-state=role-producer", "z10-header-authoring-viewer"],
    ["editor", "z10-state=signin-unavailable-in-app", "z10-header-authoring-editor"],
  ]) {
    assert.equal(z10.styleStates({ savedProject: receipt({ role }), params: new URLSearchParams(query) })[0].name, name);
  }
  assert.equal(regions.find(region => region.id === "z21-narration").styleStates({ params: new URLSearchParams("thumbs=0") })[0].name, "z21-prose-thumbs-off");
});

test("every family file a region or template names exists, and a delta file exists only when named", async () => {
  const expected = new Map();
  for (const region of regions) for (const file of region.styles) if (file.endsWith("-base.generated.css")) expected.set(file, region);
  const families = await manifestFamilies();
  assert.deepEqual([...expected.keys()].sort(), families.map(entry => entry.family + "-base.generated.css").sort());
  for (const base of expected.keys()) {
    const family = base.replace(/-base\.generated\.css$/u, "");
    await access(new URL(base, next));
    for (const [state, expectedDelta] of Object.entries(await familyStates(family))) {
      const module = await import(new URL(family + "-" + state + ".generated.js", next).href);
      assert.equal(module.family, family);
      assert.equal(module.styleFiles.base, base);
      assert.equal(module.styleFiles.delta, expectedDelta ? family + "-" + state + ".generated.css" : null);
      if (module.styleFiles.delta) {
        const css = await readFile(new URL(module.styleFiles.delta, next), "utf8");
        assert.ok(css.length > 0);
        assertAggregateSource(module.styleFiles.delta, css);
      }
      else await assert.rejects(access(new URL(family + "-" + state + ".generated.css", next)), "no stale delta for " + family + "-" + state);
    }
  }
  for (const file of orderedStyles(regions)) await access(new URL(file, next));
});

// Families and their state names come from the manifests, so the test cannot drift from what is generated.
async function manifestFamilies() {
  const manifests = new URL("./regions/", import.meta.url);
  const entries = [];
  for (const name of (await readdir(manifests)).filter(name => name.endsWith(".lift.json")).sort()) {
    entries.push(...JSON.parse(await readFile(new URL(name, manifests), "utf8")).commands.filter(entry => entry.family));
  }
  return entries;
}

async function familyStates(family) {
  const entries = (await manifestFamilies()).filter(entry => entry.family === family);
  assert.equal(entries.length, 1, "one manifest entry for " + family);
  const states = {};
  for (const state of entries[0].states) {
    const css = await readFile(new URL(family + "-" + state.name + ".generated.css", next), "utf8").catch(() => null);
    states[state.name] = css !== null;
  }
  return states;
}
