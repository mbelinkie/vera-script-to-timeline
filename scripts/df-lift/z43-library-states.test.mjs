import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { resolveState } from "./measure-region.mjs";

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
    return { namespace, tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; },
      append(...children) { this.children.push(...children); } };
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
