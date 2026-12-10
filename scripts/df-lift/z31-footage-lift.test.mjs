import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";

const directory = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const states = ["narrated", "viewer-narrated", "wordless-comment", "viewer-wordless-comment", "wordless", "viewer-wordless"];
for (const state of states) {
  test("Z31 whole-card lift " + state, async () => {
    const m = await import(new URL("z31-footage-" + state + ".generated.js", directory));
    assert.deepEqual(Object.keys(m.variants), ["1280x800", "1024x768"]);
    assert.equal(m.family, "z31-footage");
    assert.deepEqual(m.variants["1280x800"].tree, m.variants["1024x768"].tree);
    for (const { tree, slots, diagnostics } of Object.values(m.variants)) {
      assert.equal(tree.tag, "div");
      assert.deepEqual(tree.attrs["data-slot"], { slot: "0:data-slot" });
      assert.equal(tree.children.length, 2);
      const keys = slots.map(slot => slot.key);
      assert.equal(keys.length, new Set(keys).size);
      assert.equal(keys.some(key => key.endsWith(":data-vmore")), !state.startsWith("viewer-"));
      assert.ok(keys.includes("0.1.0:media"));
      assert.equal(diagnostics.includes("external-or-dynamic-style: background-image"), !state.endsWith("-comment"));
      assert.equal(tree.children[1].children[0].attrs.role, "img");
      assert.ok(!Object.hasOwn(tree.children[1].children[0].attrs, "src"));
      const buttons = tree.children[0].children.filter(node => node.tag === "button");
      assert.equal(buttons.length, Number(!state.startsWith("viewer-")) + Number(state.endsWith("-comment")));
      for (const button of buttons) assert.equal(button.attrs.type, "button");
    }
    for (const file of Object.values(m.styleFiles).filter(Boolean)) {
      const css = await readFile(new URL(file, directory), "utf8");
      assert.ok(!/url\s*\(/iu.test(css), "no captured media");
      for (const line of css.split("\n").filter(line => line.endsWith(" {"))) {
        assert.match(line, /^\[data-df-(family|lift)="z31-footage[^"]*"\]\[data-df-variant="(?:1280x800|1024x768)"\]/u);
      }
    }
  });
}
