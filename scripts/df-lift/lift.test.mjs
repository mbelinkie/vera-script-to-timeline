import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { captureDocument, resolveInput } from "./capture.mjs";
import { normalize, auditSnapshots } from "./normalize.mjs";
import { emitFrame, emitTemplate } from "./emit.mjs";
import { importPureTests } from "./test-discovery.mjs";

await importPureTests(new URL(".", import.meta.url));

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

test("explicit shell boundaries retain their geometry and mount roots, not child content", async (t) => {
  // Minimal DOM for captureDocument's traversal; the real locked browser capture
  // is independently checked by the documented generation commands.
  const element = (tag, attrs = {}, children = []) => ({
    nodeType: 1, localName: tag, namespaceURI: html,
    attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
    childNodes: children,
    matches: (selector) => /^\[data-[a-z]+\]$/u.test(selector) && Object.hasOwn(attrs, selector.slice(1, -1)),
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 200, height: 40 }),
    computedStyleMap: () => new Map([["width", "auto"]]),
  });
  const left = element("div", { "data-leftcell": "sample-id" }, [{ nodeType: 3, textContent: sample }]);
  const right = element("div", { "data-rowid": "sample-id" }, [element("img", { src: "data:image/png;base64,SAMPLE" })]);
  const chrome = element("button", { onclick: "sample()" }, [{ nodeType: 3, textContent: "Menu" }]);
  const root = element("div", { "data-rowband": "sample-id" }, [left, chrome, right]);
  const globals = { document: { querySelectorAll: () => [root] },
    getComputedStyle: () => Object.assign(["display"], { content: "none", getPropertyValue: () => "flex" }),
  };
  for (const [key, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => prior ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key));
  }
  const options = { selector: "[data-rowband]", propertyPattern: "^display$", layout: ["width"], stopAt: ["[data-leftcell]", "[data-rowid]"] };
  const captured = captureDocument(options);
  assert.deepEqual(captured.root.children.map((n) => n.boundary ?? false), [true, false, true]);
  assert.deepEqual(captured.root.children[0].box, { x: 0, y: 0, width: 200, height: 40 });
  assert.equal(captured.root.children[0].styles.width, "auto");
  assert.deepEqual(captured.root.children[0].children, []);
  assert.deepEqual(captured.root.children[2].children, []);
  assert.throws(() => captureDocument({ ...options, stopAt: ["[data-missing]"] }), /not reached/);
  assert.throws(() => captureDocument({ ...options, stopAt: ["[data-rowband]"] }), /inside the selected root/);
  const snapshots = ["1280x800", "1024x768"].map((viewport) => ({ viewport, ...captured }));
  const result = emitTemplate("test-shell", snapshots);
  assert.deepEqual(result, emitTemplate("test-shell", snapshots));
  assert.match(result.css, /\[data-df-node="0"\] > \[data-df-node="0\.0"\]/u);
  assert.doesNotMatch(result.css, /\[data-df-variant="1280x800"\] \[data-df-node="0\.0"\]/u);
  assert.doesNotMatch(result.js + result.css, /SAMPLE|sample-id|sample\(\)|data:image/);
  const module = await import("data:text/javascript," + encodeURIComponent(result.js));
  for (const viewport of Object.keys(module.variants)) {
    const variant = module.variants[viewport];
    assert.deepEqual(variant.tree.children.filter((n) => n.boundary).map((n) => n.path), ["0.0", "0.2"]);
    assert.deepEqual(variant.slots.filter((s) => s.kind.startsWith("data-")).map((s) => s.semantic), ["data-rowband", "data-leftcell", "data-rowid"]);
    assert.ok(variant.diagnostics.includes("omitted-active-attribute: onclick"));
    assert.ok(!variant.slots.some((s) => s.kind.startsWith("media")));
  }
});

test("shell capture keeps the selected root and typed layout but excludes child content only on request", () => {
  const box = { x: 10, y: 20, width: 480, height: 320 };
  const element = (localName, attributes, childNodes = []) => ({
    nodeType: 1, localName, namespaceURI: html, attributes, childNodes,
    getBoundingClientRect: () => box,
    computedStyleMap: () => new Map([["width", "auto"], ["height", "100%"]]),
  });
  const child = element("article", [{ name: "data-occ", value: "sample-occurrence" }], [
    { nodeType: 3, textContent: sample },
  ]);
  const root = element("main", [{ name: "data-shell", value: "1" }], [child]);
  const options = { selector: "[data-shell]", layout: ["width", "height"], propertyPattern: "^(?:display|width|height)$" };
  const previousDocument = globalThis.document;
  const previousStyle = globalThis.getComputedStyle;
  try {
    globalThis.document = { querySelectorAll: (selector) => selector === options.selector ? [root] : [] };
    globalThis.getComputedStyle = () => ({
      content: "none",
      *[Symbol.iterator]() { yield "display"; yield "width"; yield "height"; },
      getPropertyValue: (key) => ({ display: "flex", width: "480px", height: "320px" })[key],
    });
    const full = captureDocument(options).root;
    const shell = captureDocument({ ...options, shell: true }).root;
    assert.deepEqual(shell, { ...full, children: [] });
    assert.equal(full.children[0].children[0].text, sample);
    assert.equal(shell.styles.width, "auto");
    assert.equal(shell.styles.height, "100%");
    assert.equal(shell.styles.display, "flex");
    assert.deepEqual(shell.box, box);
    const emitted = emitTemplate("page-shell", [{ viewport: "1280x800", root: shell }]);
    assert.match(emitted.css, /width: auto/);
    assert.doesNotMatch(emitted.js, /article|data-occ|SAMPLE NARRATION SECRET/);
    assert.throws(() => captureDocument({ ...options, selector: "missing", shell: true }), /exactly one/);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousStyle === undefined) delete globalThis.getComputedStyle;
    else globalThis.getComputedStyle = previousStyle;
  }
});
