import { URL } from "node:url";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { footageEntries } from "../seed-design-research.mjs";

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const recipe = JSON.parse(await readFile(new URL("./regions/z41.lift.json", import.meta.url), "utf8"));
const manifest = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z41.json", import.meta.url), "utf8"));
const sizes = ["1280x800", "1024x768"];
const expected = {
  "used-multiple-default": { labels: 1, used: true, mark: true },
  "used-single-default": { labels: 1, used: true, mark: true },
  "used-single-plain-default": { labels: 1, used: true, mark: false },
  "unused-default": { labels: 1, used: false, mark: true },
  "unlabeled-default": { labels: 0, used: false, mark: true },
  "unlabeled-plain-default": { labels: 0, used: false, mark: false },
  "multiple-labels-default": { labels: 2, used: false, mark: true },
  "used-multiple-library-footage": { labels: 1, used: true, mark: true },
  "unused-library-footage": { labels: 1, used: false, mark: true },
};
const walk = node => [node, ...(node.children ?? []).flatMap(walk)];
const byAttr = (nodes, attr) => nodes.filter(node => Object.hasOwn(node.attrs ?? {}, attr));
const document = {
  createElementNS(namespace, tag) {
    return { namespace, tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; },
      append(...children) { this.children.push(...children); } };
  },
  createTextNode(text) { return { text }; },
};

test("Z41 whole-card comparisons use native rest setup at both sizes, independent of the lift recipe", async () => {
  const [family] = recipe.commands;
  assert.equal(recipe.commands.length, 1);
  assert.equal(family.family, "z41-footage");
  assert.deepEqual(family.args, ["--design", "s03-r36"]);
  assert.deepEqual(family.states.map(s => s.name), Object.keys(expected));
  const { states, regions } = await loadFidelityInputs();
  assert.equal(manifest.schemaVersion, 1);
  const cards = manifest.regions.filter(r => r.id.startsWith("s03.dfz-z41-footage-"));
  assert.equal(cards.length, family.states.length);
  // The oldest logged clip is the last card in the newest-first list, where the
  // product footer's shadow paints its bottom rows. The design logs an
  // uncaptured clip there; the app cannot (label colours follow logging order),
  // so that one card is captured with the list sorted oldest first.
  const seed = JSON.parse(await readFile(new URL("../../design/fidelity/seed/harbor-lights.json", import.meta.url)));
  const bottomTitle = footageEntries(seed)[0].title;
  const sorted = cards.filter(r => r.app.selector === '[data-z41-card][data-z41-title="' + bottomTitle + '"]');
  assert.equal(sorted.length, 1, "exactly one whole-card region owns the oldest logged clip");
  for (const [i, member] of family.states.entries()) {
    const region = cards[i];
    const arg = name => member.args[member.args.indexOf(name) + 1];
    const state = states.states.find(s => s.id === arg("--state"));
    assert.ok(state);
    assert.ok(["pending", "locked"].includes(region.status));
    assert.equal(region.authority, "s03-r30");
    assert.deepEqual(region.reference, { design: "s03-r36", entry: "default" });
    assert.deepEqual(region.viewports, sizes);
    assert.equal(region.state, undefined, "standalone whole-card rest setup");
    assert.equal(region.design.selector, arg("--selector"));
    assert.match(region.design.selector, /^\[data-fpanel\] \[role="list"\]\[aria-label="Project footage"\] > \[role="listitem"\]\[data-fitem="[a-z0-9]+"\]$/u);
    assert.ok(!member.args.includes("--shell") && !member.args.includes("--stop-at"));
    const focus = JSON.parse(arg("--setup"));
    assert.deepEqual(focus, [{ action: "focus", target: { selector: region.design.selector + " [data-fthumb]" } }]);
    assert.deepEqual(region.design.window, state.window);
    assert.deepEqual(region.design.setup, [
      ...Object.entries(state.viewportSetup ?? {}).flatMap(([viewport, steps]) => steps.map(s => ({ ...s, viewport }))),
      ...state.setup, { action: "reveal", target: { selector: region.design.selector },
        ...(region.id.includes("footage-used-multiple.") ? { center: true } : {}) },
    ]);
    assert.ok(region.id.startsWith("s03.dfz-z41-footage-"));
    assert.equal(regions.regions.filter(r => r.id === region.id).length, 1);
    assert.match(region.app.selector, /^\[data-z41-card\]\[data-z41-title="/u);
    assert.deepEqual(region.app.setup, [
      ...(state.id === "s03.library-footage" ? [{ action: "click", target: { selector: '#next-side-panel [data-q30kind="footage"]' } }] : []),
      ...(sorted.includes(region) ? [{ action: "select", target: { selector: "#next-side-panel [data-fp-sort]" }, value: "old" }] : []),
      { action: "reveal", target: { selector: region.app.selector },
        ...(region.id.includes("footage-used-multiple.") ? { center: true } : {}) },
    ]);
  }
});

for (const [name, shape] of Object.entries(expected)) {
  test("Z41 whole-card explicit slots and scoped family: " + name, async () => {
    const module = await import(new URL("z41-footage-" + name + ".generated.js", next));
    assert.equal(module.family, "z41-footage");
    assert.deepEqual(Object.keys(module.variants), sizes);
    assert.equal(module.styleFiles.base, "z41-footage-base.generated.css");
    for (const [viewport, { tree, slots, diagnostics }] of Object.entries(module.variants)) {
      const keys = new Set(slots.map(slot => slot.key));
      assert.equal(keys.size, slots.length);
      assert.equal(tree.tag, "div");
      assert.equal(tree.attrs.role, "listitem");
      assert.deepEqual(tree.attrs["data-fitem"], { slot: "0:data-fitem" });
      const nodes = walk(tree);
      for (const attr of ["data-fhead", "data-fthumb", "data-ftitle", "data-flabs", "data-flabadd", "data-ftr", "data-ftrmark", "data-ffoot", "data-fplace"]) {
        assert.equal(byAttr(nodes, attr).length, 1, attr + " must stay within the whole card");
      }
      assert.equal(byAttr(nodes, "data-flab").length, shape.labels);
      assert.equal(byAttr(nodes, "data-flabfilter").length, shape.labels);
      assert.equal(byAttr(nodes, "data-flabrm").length, shape.labels);
      assert.equal(byAttr(nodes, "data-fpill").length, Number(shape.used));
      const mark = byAttr(nodes, "data-ftrmark")[0];
      assert.equal(walk(mark).some(n => n.slot && keys.has(n.slot)), shape.mark);
      for (const node of nodes) {
        if (node.slot) assert.ok(keys.has(node.slot));
        if (!node.tag) continue;
        assert.equal(node.supported, node !== mark, "only the locked transcript mark is unsupported");
        assert.ok(!node.boundary, "whole-card recursion");
        for (const [attr, value] of Object.entries(node.attrs)) {
          assert.doesNotMatch(attr, /^(?:on|src|href|style|contenteditable|poster|formaction|draggable)/iu);
          if (attr.startsWith("data-") || attr === "aria-label") assert.ok(keys.has(value.slot), "explicit " + attr);
        }
        if (node.tag === "button") assert.equal(node.attrs.type, "button");
      }
      assert.ok(slots.some(s => s.kind === "media"), "thumbnail remains an explicit media responsibility");
      assert.ok(diagnostics.some(s => /external-or-dynamic-style: background-image/u.test(s)));
      const values = Object.fromEntries(slots.map(s => [s.key, s.kind === "text" ? "<saved text>" : "saved-field"]));
      // The shared generator deliberately rejects <mark>. Retain its full
      // capture and diagnostic, but compose the plain saved transcript from
      // the lifted transcript container; the read-only draft has no search.
      assert.equal(mark.tag, "mark");
      assert.ok(diagnostics.includes("unsupported-element: mark"));
      assert.throws(() => module.instantiate(document, viewport, values), /Unsupported element: mark/);
      const root = module.instantiate(document, viewport, values, { shallow: true });
      const transcript = byAttr(nodes, "data-ftr")[0];
      for (const child of tree.children) {
        if (child === transcript) {
          const part = module.instantiate(document, viewport, values, { path: child.path, shallow: true });
          part.append(document.createTextNode("<saved text>"));
          root.append(part);
        } else {
          root.append(module.instantiate(document, viewport, values, { path: child.path }));
        }
      }
      assert.equal(byAttr(walk(root), "data-ftr").length, 1);
      assert.equal(walk(root).some(n => n.tag === "mark"), false);
      assert.equal(root.attrs["data-df-lift"], module.name);
      assert.equal(root.attrs["data-df-family"], module.family);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(root.attrs["data-fitem"], "saved-field");
      const textNodes = walk(root).filter(n => Object.hasOwn(n, "text") && n.text.trim());
      assert.ok(textNodes.length > 0);
      assert.ok(textNodes.every(n => n.text === "<saved text>"), "no implicit sample text or markup");
      const missing = { ...values };
      delete missing["0:data-fitem"];
      assert.throws(() => module.instantiate(document, viewport, missing, { shallow: true }), /Missing text\/attribute binding/);
      const label = byAttr(nodes, "data-flab")[0];
      if (label) {
        const a = module.instantiate(document, viewport, values, { path: label.path });
        const b = module.instantiate(document, viewport, values, { path: label.path });
        assert.notEqual(a, b, "repeatable labels are independent elements");
        assert.equal(a.attrs["data-df-node"], label.path);
        assert.equal(b.attrs["data-df-node"], label.path);
      }
    }
    for (const file of Object.values(module.styleFiles).filter(Boolean)) {
      const css = await readFile(new URL(file, next), "utf8");
      assert.doesNotMatch(css, /url\s*\(|data:image|blob:/iu);
      for (const line of css.split("\n").filter(line => line.endsWith(" {"))) {
        assert.match(line, /^\[data-df-(?:family|lift)="z41-footage[^"]*"\]\[data-df-variant="(?:1280x800|1024x768)"\]/u);
      }
    }
  });
}
