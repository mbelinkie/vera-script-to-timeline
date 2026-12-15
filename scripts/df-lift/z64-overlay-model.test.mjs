import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import * as view from "../../packages/project-service-host/browser/next/z64-view-settings.generated.js";
import * as undo from "../../packages/project-service-host/browser/next/z64-toast-undo.generated.js";

const sizes = ["1280x800", "1024x768"];
const dom = {
  createElementNS: (_, tag) => ({ tag, attrs: {}, children: [],
    setAttribute(key, value) { this.attrs[key] = value; },
    append(...children) { this.children.push(...children); } }),
  createTextNode: text => ({ text }),
};
const walk = node => [node, ...(node.children ?? []).flatMap(walk)];
const values = (template, size) => Object.fromEntries(template.variants[size].slots.map(s => [s.key, "bound:" + s.key]));

test("Z64 state book uses real design controls for stash, not injected overlays", async () => {
  const { states } = await loadFidelityInputs();
  const find = id => states.states.find(s => s.id === id);
  const stash = find("s03.z64-toast-undo");
  assert.deepEqual(stash.viewports, sizes);
  assert.deepEqual(stash.setup, [
    { action: "focus", target: { selector: '[data-rowmenu="nrq30"]' } },
    { action: "press", key: "Enter" },
    { action: "click", target: { selector: '[data-cmt-rm-item="stash"]' } },
  ]);
  assert.equal(find("s03.view-settings").setup[0].target.selector, "[data-r33view-btn]");
});

test("Z64 personal view is nonmodal with two inert captured ranges and explicit value slots", () => {
  for (const size of sizes) {
    const bound = values(view, size);
    const root = view.instantiate(dom, size, bound);
    assert.equal(root.attrs.role, "dialog");
    assert.equal(root.attrs["aria-modal"], undefined);
    const sliders = walk(root).filter(n => n.tag === "input");
    assert.deepEqual(sliders.map(n => [n.attrs.type, n.attrs.min, n.attrs.max, n.attrs.step, n.attrs.disabled]),
      [["range", "80", "150", "5", ""], ["range", "0", "100", "5", ""]]);
    for (const slider of sliders) assert.match(slider.attrs.value, /^bound:.*:value$/u);
    delete bound["0.1.1:value"];
    assert.throws(() => view.instantiate(dom, size, bound), /Missing text\/attribute binding/);
  }
});

test("Z64 toast variants require caller text and only the actionable shape includes Undo", () => {
  for (const size of sizes) {
    for (const actionable of [true, false]) {
      const template = undo;
      const bound = values(template, size);
      bound["0:aria-live"] = "polite";
      const message = template.variants[size].slots.find(s => s.kind === "text" && s.semantic === "span");
      assert.ok(message);
      bound[message.key] = "Actual receipt";
      const root = template.instantiate(dom, size, bound, { shallow: true });
      root.append(template.instantiate(dom, size, bound, { path: "0.0" }));
      if (actionable) root.append(template.instantiate(dom, size, bound, { path: "0.1" }));
      root.append(template.instantiate(dom, size, bound, { path: "0.2" }));
      const nodes = walk(root);
      assert.equal(root.attrs.role, "status");
      assert.equal(root.attrs["aria-live"], "polite");
      assert.equal(nodes.filter(n => n.tag === "button").length, actionable ? 2 : 1);
      assert.equal(nodes.some(n => Object.hasOwn(n.attrs ?? {}, "data-cmt-undo")), actionable);
      assert.equal(nodes.filter(n => Object.hasOwn(n.attrs ?? {}, "data-cmt-toast-x")).length, 1);
      assert.ok(nodes.some(n => n.text === "Actual receipt"));
      assert.ok(!nodes.some(n => Object.keys(n.attrs ?? {}).some(k => /^on/iu.test(k))));
      delete bound[message.key];
      assert.throws(() => template.instantiate(dom, size, bound), /Missing text\/attribute binding/);
    }
  }
});
