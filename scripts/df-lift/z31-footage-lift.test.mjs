import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";

const directory = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const states = ["narrated", "viewer-narrated", "wordless-comment", "viewer-wordless-comment", "wordless", "viewer-wordless"];
test("r36 clamps narrated headlines only, in both lifted role variants", async () => {
  const css = await readFile(new URL("z31-footage.css", directory), "utf8");
  // The locked r36 excerptStyle clamps narrated titles, but not visual-only
  // transcripts. The generated lift records flow-root, not the clamp.
  const rule = /#z20-script \[data-z31-footage\]\[data-df-lift="z31-footage-narrated"\] \[data-df-node="0\.1\.1\.0"\],\s*#z20-script \[data-z31-footage\]\[data-df-lift="z31-footage-viewer-narrated"\] \[data-df-node="0\.1\.1\.0"\]\s*\{([^}]+)\}/u.exec(css);
  assert.ok(rule, "clamp is scoped to the two narrated templates");
  assert.deepEqual(rule[1].trim().split(/;\s*/u).filter(Boolean), [
    "display: -webkit-box", "-webkit-box-orient: vertical", "-webkit-line-clamp: 2", "line-clamp: 2",
  ]);
  assert.equal(css.match(/(?:^|[;{])\s*(?:-webkit-)?line-clamp\s*:/gu)?.length, 2,
    "no additional clamp rule for Sorting inspection or other templates");
  for (const state of states) {
    const { variants } = await import(new URL("z31-footage-" + state + ".generated.js", directory));
    for (const { tree, slots } of Object.values(variants)) {
      assert.equal(tree.children[1].children[1].children[0].tag, "span");
      assert.ok(slots.some(slot => slot.key === "0.1.1.0.0.0:text"));
    }
  }
});
test("standalone footage row tint follows hover and card focus without changing geometry", async () => {
  const owner = '#z20-script [data-rowband]';
  const card = '> [data-z20-mount="right"] > [data-z31-footage][data-z31-kind="visual_only"]';
  // Z20 now owns hover for every row. Z31 still owns standalone card focus.
  for (const [file, expected] of [
    ["z20-row-frame.css", owner + ':hover'],
    ["z31-footage.css", owner + ':has(' + card + ':focus)'],
  ]) {
    const css = await readFile(new URL(file, directory), "utf8");
    const rule = css.split('}').find(block => block.includes('background-color: #fdfdfc;'));
    assert.ok(rule, file);
    const [selectors, declarations] = rule.replace(/\/\*[\s\S]*?\*\//gu, '').split('{');
    assert.equal(selectors.trim(), expected, file);
    assert.equal(declarations.trim(), 'background-color: #fdfdfc;', file);
  }
});
test("both viewport lifts expose the row backing at standalone card corners and bottom", async () => {
  const rowCss = await readFile(new URL("z20-row.generated.css", directory), "utf8");
  const cardCss = await readFile(new URL("z31-footage-base.generated.css", directory), "utf8");
  const declarations = (css, selector) => {
    const start = css.indexOf(selector + " {");
    assert.notEqual(start, -1, selector);
    const block = css.slice(start + selector.length + 2).split("}")[0];
    return new Map(block.trim().split(/;\s*/u).filter(Boolean).map(line => line.split(": ")));
  };
  for (const size of ["1280x800", "1024x768"]) {
    const row = `[data-df-lift="z20-row"][data-df-variant="${size}"][data-df-node="0"]`;
    const backing = declarations(rowCss, row);
    const cell = declarations(rowCss, row + ' > [data-df-node="0.1"]');
    assert.equal(backing.get("background-color"), "rgba(0, 0, 0, 0)", size);
    assert.equal(cell.get("background-color"), "rgba(0, 0, 0, 0)", size);
    assert.equal(cell.get("background-image"), "none", size);
    assert.equal(cell.get("border-bottom-width"), "0px", size);
    const card = declarations(cardCss, `[data-df-family="z31-footage"][data-df-variant="${size}"][data-df-node="0"]`);
    for (const corner of ["top-left", "top-right", "bottom-left", "bottom-right"]) {
      assert.equal(card.get(`border-${corner}-radius`), "8px", size);
    }
    assert.equal(card.get("border-bottom-width"), "1px", size);
    assert.equal(card.get("background-clip"), "border-box", size);
  }
});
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
