import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const elements = tree => tree.tag ? [tree, ...(tree.children ?? []).flatMap(elements)] : [];

test("Z30 whole-card lifts preserve full camera controls and read-only viewer topology at both sizes", async () => {
  for (const state of ["wide", "tight", "viewer-wide", "viewer-tight"]) {
    const name = "z30-oc-" + state;
    const module = await import(new URL(name + ".generated.js", next).href);
    assert.equal(module.family, "z30-oc");
    assert.equal(module.styleFiles.base, "z30-oc-base.generated.css");
    const css = await readFile(new URL(module.styleFiles.base, next), "utf8") +
      (module.styleFiles.delta ? await readFile(new URL(module.styleFiles.delta, next), "utf8") : "");
    assert.doesNotMatch(css, /url\s*\(|pilot_addq30|PILOT-newer/iu, "never embed sample media or occurrence IDs");
    assert.deepEqual(Object.keys(module.variants), ["1280x800", "1024x768"]);
    for (const [viewport, { tree, slots }] of Object.entries(module.variants)) {
      const label = state + " " + viewport;
      assert.equal(tree.tag, "div", label);
      assert.deepEqual(tree.attrs["data-slot"], { slot: "0:data-slot" }, label);
      assert.deepEqual(tree.attrs["aria-label"], { slot: "0:aria-label" }, label);
      assert.equal(tree.children.filter(child => child.tag).length, 2, label + " header and body");
      const nodes = elements(tree);
      assert.ok(nodes.every(node => node.supported), label + " supported full-card tree");
      assert.equal(new Set(slots.map(slot => slot.key)).size, slots.length, label + " unique binding keys");
      assert.ok(nodes.some(node => node.attrs.role === "img"), label + " lifted thumbnail chrome");
      assert.doesNotMatch(JSON.stringify(tree), /pilot_addq30|PILOT-newer|data:image/iu);
      const buttons = nodes.filter(node => node.tag === "button");
      if (state.startsWith("viewer-")) {
        assert.equal(buttons.length, 0, label + " viewer has no editing buttons");
        assert.equal(nodes.filter(node => Object.hasOwn(node.attrs, "data-r32framing")).length, 1, label + " static framing");
        assert.deepEqual([tree.attrs.role, tree.attrs.tabindex, tree.attrs["aria-expanded"]], ["button", "0", "false"], label);
        assert.ok(nodes.slice(1).every(node => !["data-frame", "data-vmore", "tabindex", "contenteditable"].some(attr =>
          Object.hasOwn(node.attrs, attr)) && !["button", "link", "menuitem"].includes(node.attrs.role)), label + " no descendant editing controls");
      } else {
        assert.equal(buttons.length, 3, label + " overflow and both framing controls");
        const frames = buttons.filter(node => Object.hasOwn(node.attrs, "data-frame"));
        assert.equal(frames.length, 2, label);
        assert.deepEqual(frames.map(node => node.attrs["aria-pressed"]), state === "wide" ? ["true", "false"] : ["false", "true"], label + " exact selected framing");
        assert.ok(buttons.every(node => node.attrs.type === "button"), label + " no submit controls");
      }
    }
  }
});
