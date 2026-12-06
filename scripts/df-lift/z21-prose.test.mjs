import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";

test("Z21 generated captures contain repeatable normal, on-camera and direction text at both sizes", async () => {
  const base = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
  for (const state of ["default", "text-small", "thumbs-off"]) {
    const filename = "z21-prose-" + state + ".generated";
    const module = await import(new URL(filename + ".js", base).href);
    const css = await readFile(new URL(filename + ".css", base), "utf8");
    assert.deepEqual(Object.keys(module.variants), ["1280x800", "1024x768"]);
    assert.deepEqual(module.variants["1280x800"].tree, module.variants["1024x768"].tree,
      "in-place resize requires identical lifted trees");
    for (const [viewport, { tree, slots }] of Object.entries(module.variants)) {
      assert.equal(tree.tag, "p");
      assert.deepEqual(tree.attrs["data-prose"], { slot: "0:data-prose" });
      assert.ok(!Object.hasOwn(tree.attrs, "contenteditable"));
      for (const [path, weight, style] of [["0.1.1.0", "400", "normal"], ["0.0.1.0", "700", "normal"], ["0.0.0.0", "400", "italic"]]) {
        assert.ok(slots.some(s => s.key === path + ":data-w"));
        assert.ok(slots.some(s => s.key === path + ".0.0:text"));
        const selector = `[data-df-lift="${module.name}"][data-df-variant="${viewport}"] [data-df-node="${path}"] {`;
        const start = css.indexOf(selector);
        assert.notEqual(start, -1, selector);
        const declarations = css.slice(start + selector.length, css.indexOf("}", start));
        assert.ok(declarations.includes(`font-weight: ${weight};`), selector);
        assert.ok(declarations.includes(`font-style: ${style};`), selector);
      }
    }
  }
});
