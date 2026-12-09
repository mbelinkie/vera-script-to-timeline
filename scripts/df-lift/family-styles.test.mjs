// The live page loads each family's base plus only the delta of the state it renders,
// in the position the previous per-state stylesheet held.
// A new region's own assertions belong in its zNN-*.test.mjs, not in this shared file.
import assert from "node:assert/strict";
import { test } from "node:test";
import { access, readdir, readFile } from "node:fs/promises";
import { loadRegions } from "./region-index.mjs";
import { createRegionRuntime, loadStateStyles, orderedStyles } from "../../packages/project-service-host/browser/next/region-runtime.js";
import { headerStyleStates } from "../../packages/project-service-host/browser/next/z10-header.js";
import { row2StyleStates } from "../../packages/project-service-host/browser/next/z11-row2.js";
import { narrationTemplate } from "../../packages/project-service-host/browser/next/narration-region.js";

const regions = await loadRegions();

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);

function fakeDocument(baseFiles) {
  const links = [];
  const make = () => {
    const link = new EventTarget();
    link.remove = () => { link.removed = true; links.splice(links.indexOf(link), 1); };
    link.after = other => links.splice(links.indexOf(link) + 1, 0, other);
    return link;
  };
  for (const file of baseFiles) { const link = make(); link.href = "./" + file; links.push(link); }
  return {
    links,
    createElement: make,
    head: { querySelector: selector => links.find(link => selector === `link[href="${link.href}"]`) ?? null },
  };
}
const template = (delta, base = "fam-base.generated.css") => ({ styleFiles: { base, delta } });

test("a state's delta loads once, directly after its family base and before handwritten CSS", async () => {
  const document = fakeDocument(["fam-base.generated.css", "fam.css"]);
  const first = loadStateStyles(document, template("fam-viewer.generated.css"));
  assert.deepEqual(document.links.map(link => link.href), ["./fam-base.generated.css", "./fam-viewer.generated.css", "./fam.css"]);
  assert.equal(loadStateStyles(document, template("fam-viewer.generated.css")), first, "a second request reuses the first");
  assert.equal(document.links.length, 3);
  let ready = false;
  first.then(() => { ready = true; });
  await Promise.resolve();
  assert.equal(ready, false, "waits for the stylesheet to load");
  document.links[1].dispatchEvent(new Event("load"));
  await first;
});

test("a state with no delta loads nothing; a failed delta rejects, is removed and may be retried", async () => {
  const document = fakeDocument(["fam-base.generated.css"]);
  await loadStateStyles(document, template(null));
  assert.equal(document.links.length, 1);
  const failing = loadStateStyles(document, template("fam-stash.generated.css"));
  document.links[1].dispatchEvent(new Event("error"));
  await assert.rejects(failing, /fam-stash\.generated\.css/);
  assert.deepEqual(document.links.map(link => link.href), ["./fam-base.generated.css"]);
  const retry = loadStateStyles(document, template("fam-stash.generated.css"));
  assert.equal(document.links.length, 2);
  document.links[1].dispatchEvent(new Event("load"));
  await retry;
});

test("a delta is refused without its base, with a bad file name, or from a non-family template", () => {
  assert.throws(() => loadStateStyles(fakeDocument([]), template("fam-a.generated.css")), /Base stylesheet is not loaded/);
  assert.throws(() => loadStateStyles(fakeDocument(["fam-base.generated.css"]), template("../escape.css")), /Invalid CSS/);
  assert.throws(() => loadStateStyles(fakeDocument([]), {}), /Not a family template/);
  assert.throws(() => loadStateStyles(fakeDocument([]), { styleFiles: { base: "a.css", delta: undefined } }), /Not a family template/);
});

test("the runtime loads exactly the deltas the regions' live mounts will render", async () => {
  const document = fakeDocument(["fam-base.generated.css"]);
  const seen = [];
  const region = {
    id: "fam", styleOrder: 10, styles: ["fam-base.generated.css"], mount() {},
    styleStates: ctx => { seen.push(ctx.savedProject); return [template("fam-a.generated.css")]; },
  };
  const runtime = createRegionRuntime({ document, frame: {}, status: {}, compact: new EventTarget(), params: new URLSearchParams() }, [region, { id: "plain", styleOrder: 20, styles: ["plain.css"], mount() {} }]);
  const saved = { head: {} };
  const loading = runtime.loadStateStyles(saved);
  document.links[1].dispatchEvent(new Event("load"));
  await loading;
  assert.deepEqual(seen, [saved]);
  assert.deepEqual(document.links.map(link => link.href), ["./fam-base.generated.css", "./fam-a.generated.css"]);
});

const receipt = headerContext => ({ project: { title: "Saved" }, headerContext });

test("each region names the template its live mount renders, with that state's delta file", () => {
  for (const [role, name] of [["producer", "z10-header-authoring-producer"], ["viewer", "z10-header-authoring-viewer"], ["editor", "z10-header-authoring-editor"], [undefined, "z10-header-authoring-viewer"], ["researcher", "z10-header-authoring-viewer"]]) {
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
  for (const [role, state] of [["editor", "default"], ["producer", "default"], ["viewer", "viewer"], [undefined, "default"]]) {
    const selected = z22.styleStates({ savedProject: receipt({ role }) });
    assert.deepEqual(selected.map(template => template.family), capFamilies);
    for (const template of selected) {
      assert.equal(template.name, template.family + "-" + state);
      assert.equal(template.styleFiles.base, template.family + "-base.generated.css");
      assert.equal(template.styleFiles.delta, template.name + ".generated.css");
    }
  }
  const camera = regions.find(region => region.id === "z30-on-camera");
  for (const [role, prefix] of [["editor", "z30-oc-"], ["viewer", "z30-oc-viewer-"]]) {
    assert.deepEqual(camera.styleStates({ savedProject: receipt({ role }), params: new URLSearchParams("z30-state=role-viewer") })
      .map(template => template.name), [prefix + "wide", prefix + "tight"]);
  }
  const z33 = regions.find(region => region.id === "z33-graphics");
  for (const [role, query, name] of [
    ["editor", "", "z33-graphic-default"],
    // The old preview query no longer switches chrome; only the real role does.
    ["producer", "z33-state=role-viewer", "z33-graphic-default"],
    ["viewer", "", "z33-graphic-viewer"],
    ["viewer", "z33-state=default", "z33-graphic-viewer"],
  ]) {
    const [selected] = z33.styleStates({ savedProject: receipt({ role }), params: new URLSearchParams(query) });
    assert.equal(selected.name, name);
    assert.equal(selected.family, "z33-graphic");
    assert.equal(selected.styleFiles.base, "z33-graphic-base.generated.css");
    assert.equal(selected.styleFiles.delta, name + ".generated.css");
  }
  const z34 = regions.find(region => region.id === "z34-connectors");
  for (const [role, state] of [["editor", "default"], ["producer", "default"], ["viewer", "role-viewer"], [undefined, "default"]]) {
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
      if (module.styleFiles.delta) assert.ok((await readFile(new URL(module.styleFiles.delta, next), "utf8")).length > 0);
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
