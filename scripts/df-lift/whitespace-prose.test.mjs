// Literal saved whitespace in the lift: computed white-space longhands survive capture and
// scoped emission, and saved prose bindings keep their text despite collapsed sample styling.
import assert from "node:assert/strict";
import { test } from "node:test";
import { captureDocument } from "./capture.mjs";
import { normalize, styling } from "./normalize.mjs";
import { emitTemplate } from "./emit.mjs";

const html = "http://www.w3.org/1999/xhtml";
const node = (tag, attrs = {}, children = [], styles = {}, namespace = html, pseudo = {}) => ({ tag, attrs, children, styles, namespace, pseudo });
const sample = "SAMPLE NARRATION SECRET";

test("computed whitespace longhands survive capture and scoped emission without widening the allowlist", (t) => {
  const leaf = {
    nodeType: 1, localName: "span", namespaceURI: html,
    attributes: [], childNodes: [{ nodeType: 3, textContent: "saved slot" }],
    matches: () => false, getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 20 }),
    computedStyleMap: () => new Map(),
  };
  const root = { ...leaf, localName: "p", childNodes: [leaf] };
  const globals = {
    document: { querySelectorAll: () => [root] },
    getComputedStyle: (element, pseudo) => {
      const styles = {
        "white-space-collapse": element === root ? "preserve" : "break-spaces",
        "text-wrap-mode": "wrap", "white-space-unknown": "preserve",
      };
      return Object.assign([...Object.keys(styles), "content"], {
        content: pseudo === "::before" ? '""' : "none",
        getPropertyValue: key => key === "content" ? (pseudo === "::before" ? '""' : "none") : styles[key],
      });
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => prior ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key));
  }
  const captured = captureDocument({ selector: "p", propertyPattern: styling.source, layout: [] });
  assert.deepEqual(captured.root.styles, { "white-space-collapse": "preserve", "text-wrap-mode": "wrap", content: "none" });
  assert.equal(captured.root.children[0].styles["white-space-collapse"], "break-spaces");
  assert.equal(captured.root.pseudo["::before"]["white-space-collapse"], "preserve");
  const result = emitTemplate("spacing", [{ viewport: "1280x800", ...captured }]);
  const scope = '[data-df-lift="spacing"][data-df-variant="1280x800"]';
  assert.ok(result.css.includes(scope + '[data-df-node="0"] {\n  text-wrap-mode: wrap;\n  white-space-collapse: preserve;'));
  assert.ok(result.css.includes(scope + ' [data-df-node="0.0"] {\n  text-wrap-mode: wrap;\n  white-space-collapse: break-spaces;'));
  assert.doesNotMatch(result.css, /white-space-unknown/u);
  assert.doesNotMatch(result.js, /saved slot|white-space-collapse/u);
  const unsafe = normalize(node("p", {}, [], { "white-space-collapse": "preserve; color: red", "white-space-unknown": "preserve" }));
  assert.deepEqual(unsafe.tree.styles, {});
  assert.ok(unsafe.diagnostics.includes("unsafe-style: white-space-collapse"));
});

test("saved prose bindings preserve literal text despite collapsed sample styling", () => {
  const styles = { "white-space-collapse": "collapse", "text-wrap-mode": "wrap" };
  const root = node("div", {}, [
    node("p", { "data-prose": "sample-row" }, [
      node("span", {}, [node("span", { "data-w": "sample-word" }, [{ text: sample }], styles)], styles),
      node("span", {}, [{ text: " " }], { ...styles, "white-space-collapse": "break-spaces" }),
      node("button", {}, [{ text: "sample control" }], styles),
    ], styles),
    node("p", {}, [node("span", {}, [{ text: sample }], styles)], styles),
  ], styles);
  const before = structuredClone(root);
  const { tree } = normalize(root);
  assert.deepEqual(root, before, "capture stays truthful");
  assert.equal(tree.styles["white-space-collapse"], "collapse");
  const [prose, unrelated] = tree.children;
  assert.deepEqual(prose.styles, { ...styles, "white-space-collapse": "preserve" });
  assert.deepEqual(prose.children[0].styles, prose.styles);
  assert.deepEqual(prose.children[0].children[0].styles, prose.styles);
  assert.equal(prose.children[1].styles["white-space-collapse"], "break-spaces");
  assert.deepEqual(prose.children[2].styles, styles, "control styling is unchanged");
  assert.deepEqual(unrelated.styles, styles);
  assert.deepEqual(unrelated.children[0].styles, styles);
  const result = emitTemplate("literal-prose", [{ viewport: "1280x800", root }]);
  assert.equal((result.css.match(/white-space-collapse: preserve;/gu) ?? []).length, 3);
  assert.equal((result.css.match(/white-space-collapse: collapse;/gu) ?? []).length, 4);
  assert.doesNotMatch(result.js, /SAMPLE NARRATION SECRET|sample-row|sample-word|sample control/);
});
