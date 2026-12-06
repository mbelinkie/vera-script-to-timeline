// Keep Z21 saved-data guards in the existing CI visual-fidelity suite.
import "./narration-data.test.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import "./z11-row2.test.mjs";
import { resolveInput } from "./capture.mjs";
import { normalize, auditSnapshots } from "./normalize.mjs";
import { emitFrame, emitTemplate } from "./emit.mjs";
import { loadFidelityInputs } from "../visual-fidelity.mjs";

const html = "http://www.w3.org/1999/xhtml";
const svg = "http://www.w3.org/2000/svg";
const node = (tag, attrs = {}, children = [], styles = {}, namespace = html, pseudo = {}) => ({ tag, attrs, children, styles, namespace, pseudo });
const sample = "SAMPLE NARRATION SECRET";
const row = (kind) => node("div", { "data-occ": "sample-occurrence", "data-logical": "sample-row" }, [
  node("h2", {}, [{ text: sample }]),
  node("div", { "data-rowband": "sample-row" }, [
    { text: " " }, node("span", { "data-w": "sample:0" }, [{ text: sample }]),
    ...(kind ? [node("button", { "data-slot": "sample-id", "aria-label": sample, onclick: "sample()", contenteditable: "true" }, [
      node("span", { role: "img", "aria-label": sample }, [], { "background-image": 'url("data:image/png;base64,SAMPLE")' }),
      node("svg", { viewBox: "0 0 24 24" }, [node("path", { d: "M 0 0 L 10 10", fill: "none" }, [], {}, svg)], {}, svg),
    ])] : []),
  ], { "border-top-style": "solid", "border-top-color": "rgb(1, 2, 3)", "border-top-width": "1px", width: "auto", "grid-template-columns": "1fr auto",
    "--sample": 'url("blob:sample")' }, html, { "::before": { content: '""', color: "rgb(1, 2, 3)" },
    "::after": { content: '"' + sample + '"' } }),
]);

test("locked IDs and exact entry paths are resolved, foreign states and arbitrary files rejected", () => {
  const refs = { references: { designs: [{ id: "one", entries: { default: "locked/a.html", other: "locked/b.html" } }] },
    states: { states: [{ id: "one.other", design: "one", entry: "other", setup: [] }] } };
  assert.equal(resolveInput(refs, { design: "locked/b.html", state: "one.other" }).entry, "other");
  assert.throws(() => resolveInput(refs, { design: "one", state: "one.other" }), /State/);
  assert.throws(() => resolveInput(refs, { design: "/tmp/a.html" }), /locked/);
  assert.throws(() => resolveInput(refs, { design: "one", entry: "missing" }), /entry/);
});

test("still, footage and no-card patterns are inventoried, repeated occurrences are not collapsed", () => {
  const rows = ["s11", "clip", "s11", "heading"].map((logical, index) => ({
    logical, occurrence: "o" + index, bands: index === 3 ? 0 : 1, index,
    root: index === 3 ? node("h2", {}, [{ text: sample }]) : row(index !== 2),
  }));
  const snapshots = ["1280x800", "1024x768"].map((viewport) => ({ viewport, occurrenceCount: 4, bandCount: 3, rows }));
  const result = auditSnapshots(snapshots);
  assert.deepEqual(result[0].rows.map((r) => r.logical), ["s11", "clip", "s11", "heading"]);
  assert.ok(result[0].rows[0].constructs.includes("media"));
  assert.ok(!result[0].rows[2].constructs.includes("visual-slot"));
  assert.ok(result[0].rows[3].constructs.includes("heading"));
  assert.throws(() => auditSnapshots([{ ...snapshots[0], bandCount: 4 }]), /Incomplete/);
});

test("template has ordered semantic bindings, scoped border longhands, SVG and separate responsive variants", async () => {
  const snapshots = [{ viewport: "1280x800", root: row(true) }, { viewport: "1024x768", root: row(false) }];
  const result = emitTemplate("row", snapshots);
  assert.deepEqual(result, emitTemplate("row", snapshots));
  assert.match(result.css, /border-top-width: 1px/);
  assert.match(result.css, /grid-template-columns: 1fr auto/);
  assert.match(result.css, /::before/);
  assert.doesNotMatch(result.css + result.js, /SAMPLE NARRATION SECRET|sample-occurrence|sample-id|data:image|blob:sample|sample\(\)/);
  const module = await import("data:text/javascript," + encodeURIComponent(result.js));
  const document = {
    createTextNode: (value) => ({ text: value }),
    createElementNS: (namespace, tag) => ({ namespace, tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; }, append(value) { this.children.push(value); } }),
  };
  const render = (viewport, value) => module.instantiate(document, viewport,
    Object.fromEntries(module.variants[viewport].slots.map(({ key }) => [key, value])));
  const a = render("1280x800", "real project A"), b = render("1280x800", "real project B");
  assert.equal(a.children[0].children[0].text, "real project A");
  assert.equal(b.children[0].children[0].text, "real project B");
  assert.equal(a.children[1].children[0].text, " ");
  assert.equal(a.children[1].children[2].children[1].namespace, svg);
  assert.equal(a.children[1].children[2].attrs.type, "button");
  assert.equal(render("1024x768", "real").children[1].children.length, 2);
  assert.throws(() => module.instantiate(document, "1280x800", {}), /Missing/);
});

test("unsupported embeds, unsafe attributes and dynamic pseudo text are reported", () => {
  const result = normalize(node("div", {}, [node("iframe", { srcdoc: sample }), row(true)]));
  assert.ok(result.diagnostics.includes("unsupported-element: iframe"));
  assert.ok(result.diagnostics.includes("omitted-active-attribute: srcdoc"));
  assert.ok(result.diagnostics.includes("unbound-pseudo-content: ::after"));
  assert.ok(result.diagnostics.includes("external-or-dynamic-style: background-image"));
  assert.ok(result.diagnostics.includes("omitted-active-attribute: onclick"));
});

test("empty frame emits only locked governing styles, not sampled child structure", () => {
  const make = (viewport, width) => ({ viewport, root: node("div", {}, [row(true)], {
    width, height: "800px", "background-color": "rgb(1, 2, 3)", "--bp-compact": "1024px",
    "--sample": '"secret sample"', "background-image": "url(data:image/png;base64,SAMPLE)",
  }), body: node("body", {}, [], { "margin-top": "0px", "font-family": "Inter, sans-serif" }) });
  const snapshots = [make("1280x800", "1280px"), make("1024x768", "1024px")];
  const css = emitFrame(snapshots);
  assert.equal(css, emitFrame(snapshots));
  assert.match(css, /#next-frame/);
  assert.match(css, /background-color: rgb\(1, 2, 3\)/);
  assert.match(css, /@media \(max-width: 1024px\)/);
  assert.match(css, /width: 1024px/);
  assert.doesNotMatch(css, /sample|data:image|data-slot|SAMPLE/);
});

test("lifted elements can be composed repeatedly without binding the sample's unused children", async () => {
  const root = node("p", { "data-prose": "sample-row" }, [
    node("span", { "data-w": "sample:0" }, [{ text: sample }], { "font-weight": "400" }),
    node("span", { "data-w": "sample:1" }, [{ text: sample }], { "font-weight": "700" }),
  ]);
  const result = emitTemplate("prose", [{ viewport: "1280x800", root }]);
  const module = await import("data:text/javascript," + encodeURIComponent(result.js));
  const document = {
    createTextNode: (value) => ({ text: value }),
    createElementNS: (namespace, tag) => ({ namespace, tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; }, append(value) { this.children.push(value); } }),
  };
  const region = module.instantiate(document, "1280x800", { "0:data-prose": "saved" }, { shallow: true });
  assert.equal(region.attrs["data-df-lift"], "prose");
  for (const [i, text] of ["First ", "second ", "third."].entries()) {
    const path = i === 1 ? "0.1" : "0.0";
    const word = module.instantiate(document, "1280x800", {
      [path + ":data-w"]: "saved:" + i, [path + ".0:text"]: text,
    }, { path });
    region.append(word);
  }
  assert.deepEqual(region.children.map((c) => c.children[0].text), ["First ", "second ", "third."]);
  assert.deepEqual(region.children.map((c) => c.attrs["data-df-node"]), ["0.0", "0.1", "0.0"]);
  assert.ok(region.children.every(c => !Object.hasOwn(c.attrs, "data-df-lift")));
  assert.match(result.css, /\[data-df-node="0\.1"\] \{\n  font-weight: 700;/);
  assert.throws(() => module.instantiate(document, "1280x800", {}, { path: "0.1" }), /Missing/);
  assert.throws(() => module.instantiate(document, "1280x800", {}, { path: "0.9" }), /Unknown template element/);
});


test("synthetic template setup appends validated UI steps without altering the locked state book", async () => {
  const inputs = await loadFidelityInputs();
  const options = { design: "s03-r36", state: "s03.default" };
  const base = structuredClone(inputs.states);
  const step = { action: "focus", target: { selector: "[data-r33view-btn]" } };
  const resolved = resolveInput(inputs, { ...options, setup: [step] });
  assert.deepEqual(resolved.side.setup, [step]);
  assert.deepEqual(inputs.states, base);
  assert.throws(() => resolveInput(inputs, { ...options, setup: [{ action: "evaluate", code: "alert(1)" }] }), /unknown action/);
  assert.throws(() => resolveInput(inputs, { ...options, setup: [] }), /nonempty/);
  assert.throws(() => resolveInput(inputs, { design: "s03-r36", setup: [step] }), /named state/);
});


test("Z21 generated captures contain repeatable normal, on-camera and direction text at both sizes", async () => {
  const base = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
  for (const state of ["default", "text-small", "thumbs-off"]) {
    const filename = "z21-prose-" + state + ".generated";
    const module = await import(new URL(filename + ".js", base).href);
    const css = await readFile(new URL(filename + ".css", base), "utf8");
    assert.deepEqual(Object.keys(module.variants), ["1280x800", "1024x768"]);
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
// Keep Z10 pure binding regression tests in the existing fidelity suite.
import "./z10-header.test.mjs";
