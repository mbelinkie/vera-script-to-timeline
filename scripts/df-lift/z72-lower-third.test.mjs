import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { familyMembers, outputsFor } from "./regenerate.mjs";

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const viewports = ["1280x800", "1024x768"];
const dialog = '[data-f="float"][role="dialog"]';
const alert = '[data-f="gmissing"][role="alert"]';
const startup = 'aside[data-f="panel"]';
const names = ["z72-fields-default", "z72-fields-lookup-unavailable", "z72-template-missing"];
const states = ["s17.1b", "s17.1b-unavailable", "s17.1c"];
const ids = ["s17.dfz-z72-fields", "s17.dfz-z72-lookup-unavailable", "s17.dfz-z72-template-missing"];
const document = {
  createElementNS(namespace, tag) {
    return { namespace, tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; },
      append(...children) { this.children.push(...children); } };
  },
  createTextNode(text) { return { text }; },
};
const flatten = node => node.tag ? [node, ...node.children.flatMap(flatten)] : [];
const flag = (args, name) => args[args.indexOf(name) + 1];

test("Z72 registers only the complete S17 feature states and owns the reproducible lift", async () => {
  const { commands } = JSON.parse(await readFile(new URL("./regions/z72.lift.json", import.meta.url), "utf8"));
  assert.equal(commands.length, 2);
  const members = familyMembers(commands[0]);
  assert.deepEqual(members.map(m => m.name), names.slice(0, 2));
  const recipes = [...members.map(m => m.args), commands[1]];
  assert.deepEqual(recipes.map(a => flag(a, "--state")), states);
  for (const [index, args] of recipes.entries()) {
    assert.equal(flag(args, "--design"), "s17-r10");
    assert.equal(flag(args, "--selector"), (index === 2 ? alert : dialog) + ", " + startup);
    assert.deepEqual(outputsFor(args), [names[index] + ".generated.css", names[index] + ".generated.js"]);
    assert.ok(!args.includes("--shell") && !args.includes("--stop-at") && !args.includes("--setup"));
  }
  const { regions } = await loadFidelityInputs();
  const owned = regions.regions.filter(r => r.id.includes("z72"));
  assert.deepEqual(owned.map(r => r.id), ids);
  for (const [index, region] of owned.entries()) {
    assert.equal(region.status, "pending");
    assert.equal(region.kind, "region");
    assert.equal(region.authority, "s17-r10");
    assert.deepEqual(region.reference, { design: "s17-r10", entry: "default" });
    assert.equal(region.state, states[index]);
    assert.deepEqual(region.viewports, viewports);
    assert.deepEqual(region.design, { selector: index === 2 ? alert : dialog });
    assert.equal(region.app.state, "next-project");
    assert.equal(region.app.selector, index === 2 ? "[data-z72-template-missing]" : "[data-z72-panel]");
  }
});

test("Z72 lifts the whole dialog or alert, with explicit required bindings and no active controls", async () => {
  for (const [index, name] of names.entries()) {
    const template = await import(new URL(name + ".generated.js", next).href);
    const css = await readFile(new URL(index === 2 ? name + ".generated.css" : template.styleFiles.base, next), "utf8");
    assert.deepEqual(Object.keys(template.variants), viewports);
    assert.doesNotMatch(css, /url\s*\(|data:image|blob:/iu);
    for (const [viewport, { tree, slots, diagnostics }] of Object.entries(template.variants)) {
      const nodes = flatten(tree);
      const keys = new Set(slots.map(s => s.key));
      assert.equal(keys.size, slots.length);
      assert.equal(tree.tag, "div"); // never the startup Library aside
      assert.equal(tree.attrs["data-f"].slot, "0:data-f");
      assert.equal(nodes.length, index === 2 ? 7 : 54);
      assert.equal(slots.length, index === 2 ? 7 : 50);
      assert.ok(!slots.some(s => /^(?:media|pseudo-)/u.test(s.kind)));
      assert.ok(!diagnostics.some(d => /unsupported-element|unbound-media|unbound-pseudo-content/u.test(d)));
      for (const node of nodes) {
        assert.equal(node.supported, true);
        assert.equal(node.namespace, "http://www.w3.org/1999/xhtml");
        assert.ok(!node.boundary);
        for (const [attr, value] of Object.entries(node.attrs)) {
          assert.doesNotMatch(attr, /^(?:on|src|href|style|contenteditable|poster|formaction)/iu);
          if (typeof value !== "string") assert.ok(keys.has(value.slot));
        }
        if (["input", "select", "textarea"].includes(node.tag)) assert.equal(node.attrs.disabled, "");
        if (node.tag === "button") assert.equal(node.attrs.type, "button");
        assert.notEqual(node.tag, "form");
      }
      if (index !== 2) {
        assert.equal(tree.attrs.role, "dialog");
        assert.equal(nodes.filter(n => n.tag === "h3").length, 1);
        assert.equal(nodes.filter(n => n.tag === "select").length, 1);
        assert.equal(nodes.filter(n => n.tag === "option").length, 6);
        assert.equal(nodes.filter(n => n.tag === "input").length, 5);
        assert.equal(nodes.filter(n => n.tag === "button").length, 1);
        assert.equal(slots.filter(s => s.kind === "value").length, 9);
        assert.match(css, /position: absolute;/u);
        // The shared normalizer omits input type/min/max. Phase 2 restores semantic
        // inert control types and attributes in the owner renderer, not generated files.
        assert.ok(diagnostics.includes("unsupported-attribute: type"));
      } else {
        assert.equal(nodes.filter(n => n.tag === "button").length, 2);
        assert.equal(nodes.filter(n => n.tag === "input").length, 0);
        // Alert role is not in the shared normalizer's allowlist.
        assert.ok(diagnostics.includes("unsupported-attribute: role"));
      }
      const values = Object.fromEntries(slots.map(s => [s.key, "fixture-" + s.key]));
      const root = template.instantiate(document, viewport, values);
      assert.equal(root.attrs["data-df-lift"], name);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(flatten(root).length, nodes.length);
      for (const key of keys) {
        const incomplete = { ...values };
        delete incomplete[key];
        assert.throws(() => template.instantiate(document, viewport, incomplete), /Missing text\/attribute binding/u);
      }
    }
  }
});
