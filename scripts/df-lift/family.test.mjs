// A family emits one base stylesheet plus a delta per state. Base plus delta must
// give exactly the declarations of the previous full per-state copy, at both sizes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { emitFamily, emitTemplate } from "./emit.mjs";

const html = "http://www.w3.org/1999/xhtml";
const node = (tag, attrs = {}, children = [], styles = {}, pseudo = {}) => ({ tag, attrs, children, styles, namespace: html, pseudo });
const shared = { display: "flex", color: "rgb(1, 2, 3)", "font-size": "14px" };

function tree(variant, { color = shared.color, extra = false, pseudoColor = "red", gap, pseudo = true } = {}) {
  const wide = variant === "1280x800";
  return node("div", {}, [
    node("span", { "data-w": "label" }, [{ text: "sample" }], { ...shared, color, "font-size": wide ? "14px" : "12px", ...(gap ? { gap } : {}) },
      pseudo ? { "::before": { content: '""', color: pseudoColor } } : {}),
    ...(extra ? [node("button", {}, [{ text: "extra" }], { display: "block", "border-top-width": "1px" })] : []),
  ], { display: "grid", width: wide ? "1280px" : "1024px" });
}
const snapshots = (options) => ["1280x800", "1024x768"].map(viewport => ({ viewport, root: tree(viewport, options) }));
const states = [
  { name: "default", snapshots: snapshots({}) },
  { name: "role-viewer", snapshots: snapshots({ color: "rgb(9, 9, 9)" }) },
  { name: "presence", snapshots: snapshots({ extra: true, pseudoColor: "blue", gap: "4px" }) },
];

// "scope suffix { declarations }" blocks to a Map of "viewport\nsuffix" to declarations.
function parse(css, scopeAttribute) {
  const rules = new Map();
  for (const [, selector, body] of css.matchAll(/^(\S.*?) \{\n([\s\S]*?)\n\}$/gmu)) {
    const match = selector.match(new RegExp(`^\\[${scopeAttribute}="[^"]+"\\]\\[data-df-variant="([^"]+)"\\](.*)$`, "u"));
    assert.ok(match, "scoped selector " + selector);
    const declarations = Object.fromEntries(body.split("\n").map(line => {
      const [, property, value] = line.match(/^ {2}(\S+): (.*);$/u);
      return [property, value];
    }));
    rules.set(match[1] + "\n" + match[2], declarations);
  }
  return rules;
}

test("every state's base plus delta equals its previous full copy, at both sizes", () => {
  const family = emitFamily("sample-family", states);
  const base = parse(family.base.css, "data-df-family");
  assert.deepEqual(family.members.map(member => member.name),
    states.map(state => "sample-family-" + state.name));
  for (const [index, member] of family.members.entries()) {
    const full = parse(emitTemplate(member.name, states[index].snapshots).css, "data-df-lift");
    const delta = parse(member.css ?? "", "data-df-lift");
    // The base may name nodes this state does not have (they match nothing here), but never a pseudo-element.
    const unused = [...base.keys()].filter(key => !full.has(key));
    assert.ok(unused.every(key => !key.includes("::")), member.name + " base adds no pseudo-element");
    assert.ok([...delta.keys()].every(key => full.has(key)), member.name + " delta only names its own selectors");
    assert.deepEqual([...new Set([...base.keys(), ...delta.keys()])].filter(key => full.has(key)).sort(), [...full.keys()].sort(), member.name + " selectors");
    for (const key of full.keys()) {
      const own = delta.get(key) ?? {}, common = base.get(key) ?? {};
      assert.deepEqual(Object.keys(own).filter(property => Object.hasOwn(common, property)), [],
        member.name + " never repeats a base declaration: " + key);
      assert.deepEqual({ ...common, ...own }, full.get(key), member.name + " " + key);
    }
  }
});

test("the base holds only what every state has, and a state with nothing extra has no delta", () => {
  const family = emitFamily("sample-family", states);
  const base = parse(family.base.css, "data-df-family");
  const topLabel = "1280x800\n [data-df-node=\"0.0\"]";
  assert.equal(base.get(topLabel).display, "flex");
  assert.equal(Object.hasOwn(base.get(topLabel), "color"), false, "color differs by state");
  assert.ok([...base.keys()].some(key => key.includes('"0.1"')), "a node only one state has constrains nobody else, so it is in the base");
  assert.equal(family.members[1].deltaFile, "sample-family-role-viewer.generated.css");
  assert.ok(family.members[1].css.length < family.base.css.length, "the delta is smaller than the base");
  // A state holding only what every state shares has no delta at all.
  const pair = emitFamily("pair", [{ name: "rich", snapshots: snapshots({ gap: "4px" }) }, { name: "plain", snapshots: snapshots({}) }]);
  const [rich, plain] = pair.members;
  assert.equal(plain.deltaFile, null);
  assert.equal(plain.css, null);
  assert.deepEqual(JSON.parse(plain.js.match(/export const styleFiles = (.*);/u)[1]), { base: "pair-base.generated.css", delta: null });
  assert.equal(rich.deltaFile, "pair-rich.generated.css");
  assert.match(rich.css, /gap: 4px;/u);
});

test("family modules mark their root with the family and keep the template attributes", () => {
  const [first] = emitFamily("sample-family", states).members;
  assert.match(first.js, /export const family = "sample-family";/u);
  assert.match(first.js, /element\.setAttribute\("data-df-family", family\);/u);
  assert.doesNotMatch(emitTemplate("plain", states[0].snapshots).js, /data-df-family|styleFiles/u);
  assert.throws(() => emitFamily("sample-family", [states[0]]), /at least two/);
  assert.throws(() => emitFamily("sample-family", [states[0], states[0]]), /Duplicate family state/);
});

test("a pseudo-element is shared only when every state has it", () => {
  const withPseudo = [{ name: "a", snapshots: snapshots({}) }, { name: "b", snapshots: snapshots({ pseudo: false }) }];
  const family = emitFamily("pseudo-family", withPseudo);
  assert.doesNotMatch(family.base.css, /::before/u, "no shared pseudo-element that one state lacks");
  const [a, b] = family.members;
  assert.match(a.css, /::before/u);
  assert.doesNotMatch(b.css ?? "", /::before/u);
  for (const [index, member] of family.members.entries()) {
    const full = parse(emitTemplate(member.name, withPseudo[index].snapshots).css, "data-df-lift");
    const joined = new Map();
    for (const [key, declarations] of [...parse(family.base.css, "data-df-family"), ...parse(member.css ?? "", "data-df-lift")]) {
      joined.set(key, { ...joined.get(key), ...declarations });
    }
    assert.deepEqual(joined, full, member.name);
  }
});
