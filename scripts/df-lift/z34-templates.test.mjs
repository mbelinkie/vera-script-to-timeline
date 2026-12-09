import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const recipe = new URL("./regions/z34.lift.json", import.meta.url);
const lanes = ["z34-lane-primary", "z34-lane-overlay", "z34-lane-footage"];
const families = ["z34-overlay-open", "z34-overlay-close"];
const names = [...lanes, ...families.flatMap(family => ["default", "role-viewer"].map(state => family + "-" + state))];
const viewports = ["1280x800", "1024x768"];

function element(document, tag, namespace) {
  return { tag, namespace, attrs: {}, children: [],
    setAttribute(key, value) { this.attrs[key] = value; },
    append(...children) { this.children.push(...children); },
    ownerDocument: document };
}
const document = {
  createElementNS(namespace, tag) { return element(this, tag, namespace); },
  createTextNode(text) { return { text }; },
};
const elements = node => node.children.filter(child => child.tag);
const declarations = (css, name, viewport, path) => {
  const scope = `[data-df-lift="${name}"][data-df-variant="${viewport}"]`;
  const key = `[data-df-node="${path}"]`;
  const start = css.indexOf(scope + (path === "0" ? "" : " ") + key + " {");
  assert.notEqual(start, -1, name + " " + viewport + " " + path);
  return css.slice(start, css.indexOf("}", start));
};

test("Z34 recipe captures exactly the complete owned lane and overlay-cap roots", async () => {
  const { commands } = JSON.parse(await readFile(recipe, "utf8"));
  assert.deepEqual(commands.map(entry => Array.isArray(entry) ? entry[entry.indexOf("--name") + 1] : entry.family), [...lanes, ...families]);
  for (const entry of commands) {
    const args = Array.isArray(entry) ? entry : entry.args;
    if (!Array.isArray(entry)) assert.deepEqual(entry.states, [{name:"default",args:["--state","s03.default"]},{name:"role-viewer",args:["--state","s03.role-viewer"]}]);
    assert.equal(args[args.indexOf("--design") + 1], "s03-r36");
    if (Array.isArray(entry)) assert.equal(args[args.indexOf("--state") + 1], "s03.default");
    const selector = args[args.indexOf("--selector") + 1];
    assert.match(selector, /^\[data-scroller\] \[data-occ\]\[data-logical="(?:c3|nrq30)"\] > \[data-rowband\] > /u);
    assert.match(selector, /(?:\[data-lane\]|\[data-overlay-cap="(?:open|close)"\])/u);
    assert.ok(!args.includes("--shell") && !args.includes("--stop-at"));
  }
});

test("Z34 templates retain complete HTML topology, explicit data slots and locked scoped paint at both sizes", async () => {
  for (const name of names) {
    const module = await import(new URL(name + ".generated.js", next).href);
    const css = await readFile(new URL(name + ".generated.css", next), "utf8");
    const family = families.find(f => name.startsWith(f + "-"));
    if (family) {
      const base = await readFile(new URL(family + "-base.generated.css", next), "utf8");
      assert.doesNotMatch(base, /url\s*\(|data:image|blob:/iu);
      assert.match(css, name.endsWith("-role-viewer") ? /cursor: default;/u : /cursor: ew-resize;/u);
    }
    assert.deepEqual(Object.keys(module.variants), viewports);
    assert.doesNotMatch(css, /url\s*\(|data:image|blob:/iu);
    for (const [viewport, { tree, slots }] of Object.entries(module.variants)) {
      const slotKeys = new Set(slots.map(s => s.key));
      assert.equal(slotKeys.size, slots.length);
      assert.equal(slots.filter(s => s.kind === "text").length, 1);
      assert.ok(!slots.some(s => s.kind.startsWith("media") || s.kind.startsWith("pseudo-")));
      const visit = node => {
        if (Object.hasOwn(node, "whitespace")) {
          assert.match(node.whitespace, /^\s*$/u);
          return;
        }
        if (node.slot) {
          assert.ok(slotKeys.has(node.slot));
          return;
        }
        assert.equal(node.supported, true);
        assert.equal(node.namespace, "http://www.w3.org/1999/xhtml");
        for (const [attr, value] of Object.entries(node.attrs)) {
          assert.doesNotMatch(attr, /^(?:on|src|href|style|contenteditable|poster|formaction)/iu);
          if (attr.startsWith("data-") || ["id", "aria-label"].includes(attr)) {
            assert.ok(slotKeys.has(value.slot), "caller-owned " + attr);
          }
        }
        for (const child of node.children) visit(child);
      };
      visit(tree);
      const values = Object.fromEntries(slots.map(s => [s.key, s.kind === "text" ? "42" : "saved-occurrence"]));
      const root = module.instantiate(document, viewport, values);
      assert.equal(root.attrs["data-df-lift"], name);
      assert.equal(root.attrs["data-df-variant"], viewport);
      const text = n => n.text ?? n.children.map(text).join("");
      assert.equal(text(root).trim(), "42");
      const textKey = slots.find(s => s.kind === "text").key;
      const incomplete = { ...values };
      delete incomplete[textKey];
      assert.throws(() => module.instantiate(document, viewport, incomplete), /Missing text\/attribute binding/);
      if (name.startsWith("z34-lane-")) {
        assert.equal(tree.tag, "span");
        assert.deepEqual(tree.attrs["data-lane"], { slot: "0:data-lane" });
        const children = elements(tree);
        assert.deepEqual(children.map(child => child.tag), Array(6).fill("span"));
        assert.deepEqual(elements(root).map(child => child.tag), Array(6).fill("span"));
        assert.match(declarations(css, name, viewport, "0"), /position: absolute;/u);
        assert.match(declarations(css, name, viewport, "0"), /pointer-events: none;/u);
        for (const child of children) assert.match(declarations(css, name, viewport, child.path), /position: absolute;/u);
        // Stem/rail/drop/port are one-pixel orthogonal HTML rules, not SVG.
        for (const [index, dimension] of [[0, "width"], [2, "height"], [3, "width"], [4, "height"]]) {
          assert.match(declarations(css, name, viewport, children[index].path), new RegExp(dimension + ": 1px;"));
        }
        assert.match(declarations(css, name, viewport, children[1].path), /width: 16px;/u);
        assert.match(declarations(css, name, viewport, children[5].path), /width: 7px;/u);
      } else {
        assert.equal(tree.tag, "button");
        assert.equal(root.attrs.type, "button");
        assert.deepEqual(tree.attrs["data-cap"], { slot: "0:data-cap" });
        assert.deepEqual(tree.attrs["data-overlay-cap"], { slot: "0:data-overlay-cap" });
        assert.ok(slotKeys.has("0:aria-label"));
        assert.equal(slotKeys.has("0:id"), name.startsWith("z34-overlay-open-"));
      }
    }
  }
});
