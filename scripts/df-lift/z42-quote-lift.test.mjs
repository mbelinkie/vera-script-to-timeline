import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { familyMembers, familyOutputs } from "./regenerate.mjs";

import { quoteTemplates } from "../../packages/project-service-host/browser/next/z42-quotes.js";
import region from "../../packages/project-service-host/browser/next/99-z42-quotes.region.js";

const directory = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const recipe = JSON.parse(await readFile(new URL("regions/z42.lift.json", import.meta.url), "utf8"));
const pending = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z42.json", import.meta.url), "utf8"));
const viewports = ["1280x800", "1024x768"];
const cases = [
  ["article", "s03.default", "Q-0031", true, false],
  ["article-shared", "s03.default", "Q-0032", true, false],
  ["book", "s03.default", "Q-0033", true, false],
  ["interview", "s03.default", "Q-0034", false, false],
  ["article-used", "s03.quote-gazette", "Q-0031", true, true],
  ["article-shared-used", "s03.quote-gazette", "Q-0032", true, true],
  ["article-unavailable", "s03.library-unavailable", "Q-0031", false, false],
  ["book-unavailable", "s03.library-unavailable", "Q-0033", false, false],
];
const rootSelector = key => `[data-q30list][role="list"][aria-label="Quotes"] > [role="listitem"][data-q30card="${key}"]`;
const nodesOf = node => node.tag ? [node, ...node.children.flatMap(nodesOf)] : [];
const has = (node, attribute) => Object.hasOwn(node.attrs, attribute);
const flag = (args, name) => args[args.indexOf(name) + 1];

test("Z42 recipes own only complete quote-card roots and both locked viewport variants", async () => {
  assert.equal(recipe.commands.length, 1);
  const family = recipe.commands[0];
  assert.equal(family.family, "z42-quote");
  const members = familyMembers(family);
  assert.deepEqual(members.map(m => m.name), cases.map(([name]) => "z42-quote-" + name));
  const outputs = familyOutputs(family);
  assert.ok(outputs.required.includes("z42-quote-base.generated.css"));
  for (const [index, [name, state, key]] of cases.entries()) {
    const args = members[index].args;
    assert.equal(flag(args, "--design"), "s03-r36");
    assert.equal(flag(args, "--state"), state);
    assert.equal(flag(args, "--selector"), rootSelector(key));
    assert.deepEqual(JSON.parse(flag(args, "--setup")), [
      { action: "focus", target: { selector: rootSelector(key) + " [data-q30place]" } },
    ]);
    assert.ok(!args.includes("--shell") && !args.includes("--stop-at"));
    assert.ok(outputs.required.includes("z42-quote-" + name + ".generated.js"));
  }
  for (const file of outputs.required) await readFile(new URL(file, directory));
});

test("Z42 pending regions retain full card boundaries and replay the approved state setups", async () => {
  const { states, regions } = await loadFidelityInputs();
  assert.equal(pending.schemaVersion, 1);
  const expected = [
    ...cases,
    ...["s03.library-quotes", "s03.quote-caret", "s03.quote-select"].map(state => ["article", state, "Q-0031"]),
  ];
  assert.equal(pending.regions.length, expected.length);
  assert.deepEqual(pending.regions.map(r => r.id), expected.map(([name, state]) => "s03.dfz-z42-quote-" + name + "." + state.slice(4)));
  for (const [index, [name, state, key]] of expected.entries()) {
    const region = pending.regions[index];
    assert.equal(region.status, "pending");
    assert.equal(region.authority, "s03-r30");
    assert.deepEqual(region.reference, { design: "s03-r36", entry: "default" });
    assert.deepEqual(region.viewports, viewports);
    assert.equal(region.design.selector, rootSelector(key));
    assert.equal(region.state, undefined, "offscreen roots have their own reveal setup");
    const locked = states.states.find(s => s.id === state);
    assert.ok(locked);
    assert.deepEqual(region.design.window, locked.window);
    assert.deepEqual(region.design.setup, [
      ...Object.entries(locked.viewportSetup ?? {}).flatMap(([viewport, steps]) => steps.map(step => ({ ...step, viewport }))),
      ...(locked.setup ?? []),
      { action: "focus", target: { selector: rootSelector(key) + " [data-q30place]" } },
    ]);
    assert.deepEqual(regions.regions.find(r => r.id === region.id), region);
    assert.match(region.app.selector, /^\[data-z42-card\]\[data-z42-text=/);
    assert.ok(!region.app.selector.includes(key), "app selector is not a design-only ID");
    if (name.endsWith("-used")) assert.match(region.app.selector, /\[data-z42-use-count="1"\]$/);
    if (name.endsWith("-unavailable")) assert.match(region.app.selector, /\[data-z42-picture="unavailable"\]$/);
  }
  const defaults = pending.regions.filter(r => r.id.endsWith(".default"));
  assert.equal(new Set(defaults.map(r => r.app.selector)).size, 4, "shared article does not collapse separate quotes");
});

for (const [name, , , pictured, used] of cases) {
  test("Z42 data-free full-card lift " + name, async () => {
    const m = await import(new URL("z42-quote-" + name + ".generated.js", directory));
    assert.equal(m.family, "z42-quote");
    assert.equal(m.styleFiles.base, "z42-quote-base.generated.css");
    assert.deepEqual(Object.keys(m.variants), viewports);
    for (const { tree, slots, diagnostics } of Object.values(m.variants)) {
      assert.equal(tree.tag, "div");
      assert.equal(tree.attrs.role, "listitem");
      assert.deepEqual(tree.attrs["data-q30card"], { slot: "0:data-q30card" });
      assert.deepEqual(tree.attrs["aria-label"], { slot: "0:aria-label" });
      const nodes = nodesOf(tree);
      assert.ok(nodes.every(node => node.supported), "whole card uses supported lifted nodes");
      for (const field of ["data-q30excerpt", "data-q30who", "data-q30cite", "data-q30cardpic", "data-q30pictext", "data-q30place"]) {
        assert.equal(nodes.filter(node => has(node, field)).length, 1, field);
      }
      assert.equal(nodes.filter(node => has(node, "data-q30used")).length, Number(used));
      const buttons = nodes.filter(node => node.tag === "button");
      assert.equal(buttons.length, used ? 2 : 1);
      assert.ok(buttons.every(node => node.attrs.type === "button"));
      const keys = slots.map(slot => slot.key);
      assert.equal(new Set(keys).size, keys.length);
      assert.equal(slots.filter(slot => slot.kind === "media").length, Number(pictured));
      assert.equal(diagnostics.includes("external-or-dynamic-style: background-image"), pictured);
      assert.ok(!diagnostics.some(message => message.startsWith("unsupported-element:")));
      assert.doesNotMatch(JSON.stringify(tree), /Q-003[1-4]|Harbour office|Harbor Lights Gazette|scratch_article_capture|blob:|data:image/iu);
    }
    for (const file of Object.values(m.styleFiles).filter(Boolean)) {
      const css = await readFile(new URL(file, directory), "utf8");
      assert.doesNotMatch(css, /url\s*\(|blob:|scratch_article_capture/iu);
      for (const line of css.split("\n").filter(line => line.endsWith(" {"))) {
        assert.match(line, /^\[data-df-(?:family|lift)="z42-quote[^"]*"\]\[data-df-variant="(?:1280x800|1024x768)"\]/u);
      }
    }
  });
}

test("Z42 preloads all eight renderer family members and preserves both-viewport trees", () => {
  assert.deepEqual(new Set(quoteTemplates.map(m => m.name)), new Set(cases.map(([name]) => "z42-quote-" + name)));
  assert.deepEqual(region.styleStates({ savedProject: {} }), quoteTemplates);
  assert.deepEqual(region.styleStates({}), []);
  assert.ok(region.styles.includes("z42-quotes.css"));
  for (const m of quoteTemplates) assert.deepEqual(m.variants["1280x800"].tree, m.variants["1024x768"].tree);
});
