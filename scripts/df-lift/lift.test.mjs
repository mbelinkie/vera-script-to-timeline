import assert from "node:assert/strict";
import { test } from "node:test";
import { captureDocument, resolveInput } from "./capture.mjs";
import { normalize, auditSnapshots } from "./normalize.mjs";
import { emitFrame, emitTemplate } from "./emit.mjs";
import { createFooter, footerBindings, spokenWordCount } from "../../packages/project-service-host/browser/next/footer.js";
import { createPageScroller } from "../../packages/project-service-host/browser/next/page-scroller.js";
import { instantiate as instantiateFooter, variants as footerVariants } from "../../packages/project-service-host/browser/next/dfz-footer.generated.js";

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

const narration = (tokens, extra = {}) => ({ type: "narration", state: "active", tokens, ...extra });
const savedDocument = {
  title: "A <literal> project",
  activeDraft: { blocks: [
    narration([{ id: "a" }, { id: "b", spoken: false }, { id: "c", spoken: true }]),
    narration([{ id: "d" }], { plainDirection: true }),
    narration([{ id: "e" }], { state: "excluded" }),
    { type: "section", title: "Heading" },
    { type: "direction", text: "Stage only" },
    { type: "visual_only", state: "active" },
  ], supportingItems: [narration([{ id: "support" }])] },
  stash: [narration([{ id: "stash" }])],
};
const emptyDocument = { title: "Empty", activeDraft: { blocks: [], supportingItems: [] } };
const receipt = (document) => ({ project: { projectId: "synthetic-project", title: document.title }, head: { document } });
const draftDom = {
  createTextNode: (text) => ({ text }),
  createElementNS: (namespace, tag) => ({
    namespace, tag, attrs: {}, children: [],
    setAttribute(key, value) { this.attrs[key] = value; },
    set id(value) { this.attrs.id = value; },
    append(...values) { this.children.push(...values); },
  }),
};
const descendants = (element) => [element, ...(element.children ?? []).flatMap(descendants)];

test("footer counts only active spoken tokens and reports unavailable runtime and picture metrics", () => {
  assert.equal(spokenWordCount(savedDocument), 2);
  assert.equal(spokenWordCount(emptyDocument), 0);
  assert.equal(spokenWordCount({ activeDraft: { blocks: [narration([{ spoken: false }])] } }), 0);
  assert.match(footerBindings(savedDocument)["0.3.1.1.0.0:text"], /^2 spoken words · no pace set$/);
  assert.match(footerBindings(emptyDocument)["0.3.1.1.0.0:text"], /^0 spoken words · no pace set$/);
  assert.match(footerBindings(savedDocument)["0.3.0.0.0.0:text"], /unavailable/i);
});

test("both lifted footer variants use explicit slots, and missing bindings fail closed", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const values = footerBindings(savedDocument);
    assert.deepEqual(Object.keys(values).sort(), footerVariants[viewport].slots.map(({ key }) => key).sort());
    for (const key of Object.keys(values)) {
      const incomplete = { ...values };
      delete incomplete[key];
      assert.throws(() => instantiateFooter(draftDom, viewport, incomplete), /Missing text\/attribute binding/);
    }
    const footer = createFooter(draftDom, viewport, receipt(savedDocument));
    assert.equal(footer.attrs.id, "next-footer");
    assert.equal(footer.attrs["data-df-variant"], viewport);
    const button = descendants(footer).find((item) => item.tag === "button");
    assert.equal(button.attrs.type, "button");
    assert.match(button.attrs["aria-label"], /2 spoken words.*Read-only draft/);
    assert.ok(descendants(button).some((item) => item.text === "2 spoken words · no pace set"));
    assert.doesNotMatch(JSON.stringify(footer), /3,117|52 picture changes|150 wpm/);
  }
});

test("page scroller retains five nested locked shells, real labels and an empty row mount", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const document of [savedDocument, emptyDocument]) {
      const { root, rowMount } = createPageScroller(draftDom, viewport, receipt(document));
      assert.equal(root.attrs.id, "next-page-scroller");
      const elements = descendants(root);
      assert.deepEqual(elements.map((item) => item.attrs["data-df-lift"]), [
        "dfz-page-scroller", "dfz-change-shell", "dfz-tabpanel-shell", "dfz-page-shell", "dfz-doc-body-shell",
      ]);
      assert.ok(elements.every((item) => item.attrs["data-df-variant"] === viewport));
      const [, section, panel] = elements;
      assert.equal(section.attrs["data-change"], "synthetic-project");
      assert.equal(section.attrs["aria-label"], document.title + " — Draft");
      assert.equal(panel.attrs["aria-labelledby"], section.attrs.id);
      assert.equal(rowMount.attrs.id, "next-doc-body");
      assert.deepEqual(rowMount.children, []);
      assert.equal(elements.at(-1), rowMount);
    }
  }
});
