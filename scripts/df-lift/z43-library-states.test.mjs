import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { discoverStateHooks, resolveState } from "./measure-region.mjs";
import { loadSeedChecks } from "./seed-dispatch.mjs";
import { libraryStatus } from "../../packages/project-service-host/browser/next/z43-library-state-data.js";
import { mountZ43, renderLibraryStatus } from "../../packages/project-service-host/browser/next/z43-library-states.js";
import descriptor from "../../packages/project-service-host/browser/next/98-z43-library-states.region.js";
import { orderedStyles } from "../../packages/project-service-host/browser/next/region-runtime.js";

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const viewports = ["1280x800", "1024x768"];
const states = [
  {
    name: "empty", state: "s03.library-empty",
    copy: [
      "Nothing in the Library yet",
      "Clips and quotes appear here once they are logged in VERA Research. Log one there, then place it from here.",
      "Open in VERA Research",
    ],
  },
  {
    name: "media", state: "s03.library-unavailable",
    copy: [
      "Pictures can’t be loaded right now",
      "Quote text and citations still work. A quote placed now gets a Need to Find background you can replace later.",
    ],
  },
];
const selector = name => '[data-fpanel] [data-q30state="' + name + '"]';
const document = {
  createElementNS(namespace, tag) {
    return { namespace, tag, attrs: {}, children: [], ownerDocument: this, parentNode: null,
      setAttribute(key, value) { this.attrs[key] = value; },
      append(...children) {
        for (const child of children) {
          child.remove?.();
          child.parentNode = this;
          this.children.push(child);
        }
      },
      remove() {
        if (this.parentNode) {
          this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
          this.parentNode = null;
        }
      },
      replaceWith(replacement) {
        const parent = this.parentNode;
        const index = parent.children.indexOf(this);
        this.remove();
        replacement.parentNode = parent;
        parent.children.splice(index, 0, replacement);
      } };
  },
  createTextNode(text) { return { text }; },
};
const elements = node => node.children.filter(child => child.tag);
const textContent = node => node.tag ? node.children.map(textContent).join("") : node.text;

test("Z43 manifest and lift recipe own only the two full approved status roots", async () => {
  const manifest = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z43.json", import.meta.url), "utf8"));
  const recipe = JSON.parse(await readFile(new URL("./regions/z43.lift.json", import.meta.url), "utf8"));
  const inputs = await loadFidelityInputs();
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.regions.length, states.length);
  assert.equal(recipe.commands.length, states.length);
  for (const [index, { name, state }] of states.entries()) {
    const region = manifest.regions[index];
    assert.equal(region.id, "s03.dfz-z43-library." + name);
    assert.equal(region.kind, "region");
    assert.equal(region.status, "pending");
    assert.equal(region.authority, "s03-r30");
    assert.deepEqual(region.reference, { design: "s03-r36", entry: "default" });
    assert.equal(region.state, state);
    assert.deepEqual(region.viewports, viewports);
    assert.deepEqual(region.design, { selector: selector(name) });
    assert.equal(region.app.state, "next-project");
    assert.equal(region.app.selector, '#next-side-panel [data-q30state="' + name + '"][data-z43-status]');
    assert.ok(region.app.unreachable.length >= 20);
    assert.equal(resolveState(region, []), null);
    assert.deepEqual(inputs.regions.regions.filter(entry => entry.id === region.id), [region]);
    const args = recipe.commands[index];
    assert.equal(args[args.indexOf("--name") + 1], "z43-" + name);
    assert.equal(args[args.indexOf("--design") + 1], "s03-r36");
    assert.equal(args[args.indexOf("--state") + 1], state);
    assert.equal(args[args.indexOf("--selector") + 1], selector(name));
    assert.ok(!args.includes("--shell") && !args.includes("--stop-at"));
  }
});

test("Z43 lifts both complete status cards, with explicit text and attribute slots at both sizes", async () => {
  for (const { name, copy } of states) {
    const module = await import(new URL("z43-" + name + ".generated.js", next).href);
    const css = await readFile(new URL("z43-" + name + ".generated.css", next), "utf8");
    assert.deepEqual(Object.keys(module.variants), viewports);
    assert.doesNotMatch(css, /url\s*\(|data:image|blob:/iu);
    for (const [viewport, { tree, slots }] of Object.entries(module.variants)) {
      assert.equal(tree.tag, "div");
      assert.equal(tree.attrs.role, "status");
      assert.deepEqual(tree.attrs["data-q30state"], { slot: "0:data-q30state" });
      const children = elements(tree);
      assert.deepEqual(children.map(child => child.tag), name === "empty" ? ["span", "span", "button"] : ["span", "span"]);
      assert.ok(tree.supported && children.every(child => child.supported && !child.boundary));
      const values = { "0:data-q30state": name };
      for (const [index, child] of children.entries()) {
        const textSlots = child.children.filter(node => node.slot);
        assert.equal(textSlots.length, 1);
        values[textSlots[0].slot] = copy[index];
        if (child.tag === "button") {
          assert.equal(child.attrs.type, "button");
          assert.ok(child.attrs["data-fp-research"]?.slot);
          values[child.attrs["data-fp-research"].slot] = "1";
        }
      }
      assert.deepEqual(slots.map(slot => slot.key).sort(), Object.keys(values).sort(), name + " " + viewport);
      const root = module.instantiate(document, viewport, values);
      assert.equal(root.attrs.role, "status");
      assert.equal(root.attrs["data-q30state"], name);
      assert.deepEqual(elements(root).map(textContent), copy);
      for (const key of Object.keys(values)) {
        const missing = { ...values };
        delete missing[key];
        assert.throws(() => module.instantiate(document, viewport, missing), /Missing text\/attribute binding/);
      }
      assert.match(css, new RegExp('data-df-lift="z43-' + name + '"\\]\\[data-df-variant="' + viewport + '"\\]'));
      assert.doesNotMatch(JSON.stringify(tree), /"on(?:click|load)"|"href"|"src"/iu);
    }
  }
});

const verified = { authorized: true, catalogComplete: true };
const empty = Object.freeze({ ...verified, itemCount: 0 });
const media = Object.freeze({ ...verified, itemCount: 5,
  quoteMetadataReadable: true, picturesUnavailable: true });

test("only complete authorized zero catalog evidence renders empty", () => {
  assert.equal(libraryStatus(empty), "empty");
  for (const input of [undefined, null, {}, { itemCount: 0 },
    { ...empty, authorized: false }, { ...empty, authorized: "true" },
    { ...empty, catalogComplete: false }, { ...empty, catalogComplete: undefined },
    { ...verified }, { ...empty, itemCount: null }, { ...empty, itemCount: "0" },
    { ...empty, itemCount: -1 }, { ...empty, itemCount: 0.5 },
    { ...empty, itemCount: NaN }, { ...empty, itemCount: Infinity },
    { ...empty, itemCount: Number.MAX_SAFE_INTEGER + 1 },
    { authorized: true, filteredCount: 0 }, { authorized: true, savedPlacements: [] }]) {
    assert.equal(libraryStatus(input), null);
    assert.equal(renderLibraryStatus(document, viewports[0], input), null);
  }
});

test("media requires readable quote metadata and verified Library-wide picture outage", () => {
  assert.equal(libraryStatus(media), "media");
  assert.equal(libraryStatus({ ...media, itemCount: 0 }), "empty");
  for (const input of [{ ...media, authorized: false }, { ...media, catalogComplete: false },
    { ...media, itemCount: undefined }, { ...media, quoteMetadataReadable: undefined },
    { ...media, picturesUnavailable: false }, { ...media, picturesUnavailable: "true" },
    { ...verified, itemCount: 5, thumbnailMissing: true },
    { ...verified, itemCount: 5, httpStatus: 503 },
    { ...verified, itemCount: 5, quoteMetadataReadable: true },
    { ...verified, itemCount: 5, picturesUnavailable: true }]) {
    assert.equal(libraryStatus(input), null);
  }
});

test("owned renderer binds complete inert cards at both viewports without mutating evidence", () => {
  for (const [index, evidence] of [empty, media].entries()) {
    for (const viewport of viewports) {
      const { name, copy } = states[index];
      const root = renderLibraryStatus(document, viewport, evidence);
      assert.equal(root.attrs["data-z43-status"], name);
      assert.equal(root.attrs["data-q30state"], name);
      assert.equal(root.attrs["data-df-lift"], "z43-" + name);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(root.attrs.role, "status");
      assert.deepEqual(elements(root).map(textContent), copy);
      for (const child of elements(root)) {
        assert.ok(!Object.keys(child.attrs).some(key => /^on|^href$|^src$/iu.test(key)));
        if (child.tag === "button") {
          assert.equal(child.attrs.type, "button");
          assert.equal(child.attrs["data-fp-research"], "1");
          assert.equal(child.onclick, undefined);
        }
      }
    }
  }
});

test("responsive owner replaces only its root after Z12 transfers nodes, and disposes safely", () => {
  for (const evidence of [empty, media]) {
    const host = document.createElementNS("html", "aside");
    const first = document.createElementNS("html", "div");
    const last = document.createElementNS("html", "div");
    host.append(first);
    const mounted = mountZ43(host, viewports[0], evidence);
    const original = host.children[1];
    host.append(last);
    const nextHost = document.createElementNS("html", "aside");
    nextHost.append(...host.children);
    mounted.resize(nextHost, viewports[1]);
    const resized = nextHost.children[1];
    assert.notEqual(resized, original);
    assert.equal(resized.attrs["data-df-variant"], viewports[1]);
    assert.deepEqual(nextHost.children, [first, resized, last]);
    mounted.resize(nextHost, viewports[1]);
    assert.equal(nextHost.children[1], resized);
    mounted.resize(nextHost, viewports[0]);
    assert.equal(nextHost.children[1].attrs["data-df-variant"], viewports[0]);
    mounted.dispose();
    mounted.resize(nextHost, viewports[1]);
    mounted.dispose();
    assert.deepEqual(nextHost.children, [first, last]);
  }
});

test("descriptor stays neutral for real saved project, has unique styles and paired seed hook", async () => {
  const host = document.createElementNS("html", "aside");
  const sibling = document.createElementNS("html", "div");
  host.append(sibling);
  const disposals = [], resizes = [];
  const savedProject = Object.freeze({ head: { document: { activeDraft: { blocks: [], supportingItems: [] } } } });
  descriptor.mount({
    savedProject, viewport: () => viewports[0],
    requireSlot(name) { assert.equal(name, "sidePanel"); return host; },
    defer: fn => disposals.push(fn), onResize: fn => resizes.push(fn),
  });
  resizes.forEach(fn => fn());
  disposals.forEach(fn => fn());
  assert.deepEqual(host.children, [sibling]);
  assert.equal(descriptor.styleOrder, 143);
  assert.deepEqual(descriptor.styles, ["z43-empty.generated.css", "z43-media.generated.css"]);
  const owners = await Promise.all((await readdir(next)).filter(name => name.endsWith(".region.js"))
    .map(async name => (await import(new URL(name, next))).default));
  assert.ok(orderedStyles(owners).includes(descriptor.styles[0]));
  const checks = await loadSeedChecks(new URL(".", import.meta.url), next, { only: ["z43"] });
  assert.deepEqual(checks.map(check => check.id), [descriptor.id]);
  for (const stage of ["afterLoad", "beforeResize", "resized", "afterResize", "perViewportStates", "empty", "denied"]) {
    assert.equal(typeof checks[0][stage], "function");
  }
});

test("measurement owner explicitly declines both states without inventing URL switches", async () => {
  const hooks = await discoverStateHooks();
  const manifest = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z43.json", import.meta.url), "utf8"));
  for (const region of manifest.regions) {
    const owners = hooks.filter(hook => hook.matches(region));
    assert.equal(owners.length, 1);
    assert.equal(owners[0].plan(region), null);
    assert.equal(resolveState(region, hooks), null);
  }
});
