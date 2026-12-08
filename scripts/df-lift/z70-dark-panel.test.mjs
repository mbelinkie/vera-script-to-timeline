import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import * as floating from "../../packages/project-service-host/browser/next/z70-floating-base.generated.js";
import * as side from "../../packages/project-service-host/browser/next/z70-side-base.generated.js";
import * as header from "../../packages/project-service-host/browser/next/z70-side-header.generated.js";

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const viewports = ["1280x800", "1024x768"];
const document = {
  createTextNode: text => ({ text }),
  createElementNS(namespace, tag) {
    return { namespace, tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; },
      append(...children) { this.children.push(...children); },
    };
  },
};
const elements = node => [node, ...node.children.filter(child => child.tag).flatMap(elements)];
const text = node => node.text ?? node.children.map(text).join("");
const cssRoot = (css, name, viewport) => {
  const selector = '[data-df-lift="' + name + '"][data-df-variant="' + viewport + '"][data-df-node="0"] {';
  const start = css.indexOf(selector);
  assert.notEqual(start, -1);
  return css.slice(start, css.indexOf("}", start));
};

test("Z70 uses only the re-briefed S17 states and separates reusable shells from feature contents", async () => {
  const { commands } = JSON.parse(await readFile(new URL("./regions/z70.lift.json", import.meta.url), "utf8"));
  assert.deepEqual(commands.map(args => args[args.indexOf("--name") + 1]), [floating.name, side.name, header.name]);
  assert.deepEqual(commands.map(args => args[args.indexOf("--state") + 1]), ["s17.1b", "s17.3a", "s17.3a"]);
  assert.ok(commands.every(args => args[args.indexOf("--design") + 1] === "s17-r10"));
  assert.ok(commands[0].includes("--stop-at"));
  assert.ok(commands[1].includes("--shell"));
  for (const viewport of viewports) {
    const f = floating.variants[viewport].tree;
    assert.equal(f.attrs.role, "dialog");
    const body = f.children.filter(child => child.tag).at(-1);
    assert.equal(body.boundary, true);
    assert.deepEqual(body.children, []);
    assert.equal(side.variants[viewport].tree.tag, "aside");
    assert.deepEqual(side.variants[viewport].tree.children, []);
    for (const mod of [floating, header]) {
      const shape = elements(mod.variants[viewport].tree);
      assert.equal(shape.filter(node => node.tag === "h3").length, 1);
      assert.equal(shape.filter(node => node.tag === "button").length, 1);
      assert.equal(shape.find(node => node.tag === "button").attrs.type, "button");
    }
  }
});

test("Z70 variants retain dark surfaces and require all caller-owned values without sample content", async () => {
  for (const mod of [floating, side, header]) {
    assert.deepEqual(Object.keys(mod.variants), viewports);
    const css = await readFile(new URL(mod.name + ".generated.css", next), "utf8");
    assert.doesNotMatch(css, /url\s*\(|data:image|blob:/iu);
    for (const viewport of viewports) {
      const { slots, tree, diagnostics } = mod.variants[viewport];
      assert.deepEqual(diagnostics, mod === side ? [] : ["unsupported-attribute: type"]);
      assert.equal(new Set(slots.map(slot => slot.key)).size, slots.length);
      assert.doesNotMatch(JSON.stringify(tree), /EV24|Nemo|Eurovision|Place audio only|Library/);
      assert.ok(slots.every(slot => !slot.kind.startsWith("media") && !slot.kind.startsWith("pseudo-")));
      const values = Object.fromEntries(slots.map(slot => [slot.key, slot.kind === "text" ? "Caller text" : "caller-id"]));
      const root = mod.instantiate(document, viewport, values);
      assert.equal(root.attrs["data-df-variant"], viewport);
      assert.equal(root.attrs["data-df-lift"], mod.name);
      assert.equal(text(root).trim().replace(/\s+/g, " "), mod === side ? "" : "Caller textCaller text");
      for (const key of Object.keys(values)) {
        const incomplete = { ...values };
        delete incomplete[key];
        assert.throws(() => mod.instantiate(document, viewport, incomplete), /Missing text\/attribute binding/);
      }
      const declarations = cssRoot(css, mod.name, viewport);
      if (mod === floating) {
        assert.match(declarations, /background-color: rgb\(22, 25, 32\);/);
        assert.match(declarations, /position: absolute;/);
        assert.match(declarations, new RegExp("width: " + (viewport === "1280x800" ? "560" : "520") + "px;"));
      } else if (mod === side) {
        assert.match(declarations, /background-color: rgb\(21, 24, 29\);/);
        assert.match(declarations, /padding-top: 12px;/);
        assert.match(declarations, new RegExp("width: " + (viewport === "1280x800" ? "340" : "296") + "px;"));
      }
    }
  }
});
