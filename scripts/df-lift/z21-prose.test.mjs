import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";

test("Z21 generated captures contain repeatable normal, on-camera and direction text at both sizes", async () => {
  const base = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
  for (const state of ["default", "text-small", "thumbs-off"]) {
    const filename = "z21-prose-" + state + ".generated";
    const module = await import(new URL(filename + ".js", base).href);
    // The state's declarations are its family base plus its delta (if it has one).
    const { styleFiles } = module;
    const baseCss = await readFile(new URL(styleFiles.base, base), "utf8");
    const deltaCss = styleFiles.delta === null ? "" : await readFile(new URL(styleFiles.delta, base), "utf8");
    const declarationsOf = (css, scope, viewport, path) => {
      const selector = `[${scope}][data-df-variant="${viewport}"] [data-df-node="${path}"] {`;
      const start = css.indexOf(selector);
      return start === -1 ? "" : css.slice(start + selector.length, css.indexOf("}", start));
    };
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
        const selector = `${module.name} ${viewport} ${path}`;
        const declarations = declarationsOf(baseCss, `data-df-family="${module.family}"`, viewport, path) +
          declarationsOf(deltaCss, `data-df-lift="${module.name}"`, viewport, path);
        assert.notEqual(declarations, "", selector);
        assert.ok(declarations.includes(`font-weight: ${weight};`), selector);
        assert.ok(declarations.includes(`font-style: ${style};`), selector);
      }
    }
  }
});
