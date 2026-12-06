import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import "./z11-row2.test.mjs";
import { captureDocument, resolveInput } from "./capture.mjs";
import { normalize, auditSnapshots } from "./normalize.mjs";
import { emitFrame, emitTemplate } from "./emit.mjs";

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

test("Z20 generated shells have both responsive variants, no sample children and explicit role chrome", async () => {
  const templates = ["section", "row", "rowstrip", "section-viewer", "rowstrip-viewer"];
  for (const name of templates) {
    const base = new URL("../../packages/project-service-host/browser/next/z20-" + name + ".generated", import.meta.url);
    const { variants } = await import(base.href + ".js");
    const css = await readFile(new URL(base.href + ".css"), "utf8");
    assert.deepEqual(Object.keys(variants), ["1280x800", "1024x768"]);
    assert.doesNotMatch(css, /url\s*\(|data:image|blob:/iu);
    for (const variant of Object.values(variants)) {
      const slots = new Set(variant.slots.map((s) => s.key));
      assert.ok(!variant.slots.some((s) => s.kind.startsWith("media")));
      const visit = (node) => {
        if (Object.hasOwn(node, "whitespace")) {
          assert.match(node.whitespace, /^\s*$/u);
          return;
        }
        if (node.slot) {
          assert.ok(slots.has(node.slot));
          return;
        }
        assert.equal(node.supported, true);
        for (const [attr, value] of Object.entries(node.attrs)) {
          assert.doesNotMatch(attr, /^(?:on|src|href|style|contenteditable|poster|formaction)/iu);
          if (attr.startsWith("data-") || ["id", "aria-label"].includes(attr)) {
            assert.ok(slots.has(value.slot), "expected caller-owned value for " + attr);
          }
        }
        for (const child of node.children) visit(child);
      };
      visit(variant.tree);
      if (name === "row") {
        assert.deepEqual(variant.tree.children.map((child) => Object.keys(child.attrs)), [["data-leftcell"], ["data-rowid"]]);
        assert.ok(variant.tree.children.every((child) => child.boundary && child.children.length === 0));
        assert.equal(variant.slots.length, 3);
      } else {
        const menu = name.startsWith("section") ? "data-secmore" : "data-rowmenu";
        assert.equal(variant.slots.some((s) => s.kind === menu), !name.endsWith("-viewer"));
      }
    }
  }
});

test("Z20 projects active blocks in saved order, including empty and trailing sections", async () => {
  const { z20Blocks } = await import("../../packages/project-service-host/browser/next/z20-model.js");
  const blocks = [
    { id: "r0", type: "narration", text: "before any heading" },
    { id: "h1", type: "section", title: "Repeated" },
    { id: "h2", type: "section", title: "Repeated" },
    { id: "r1", type: "direction", text: "<script>not markup</script>" },
    { id: "r2", type: "visual_only", clearedNarration: true },
    { id: "r3", type: "note_draft", text: "" },
    { id: "h3", type: "section", title: "Trailing" },
  ];
  const document = { activeDraft: { blocks, supportingItems: [{ id: "support" }] }, stash: [{ id: "parked" }] };
  const before = JSON.stringify(document);
  const actual = z20Blocks(document);
  assert.deepEqual(actual.map((item) => item.id), blocks.map((item) => item.id));
  assert.deepEqual(actual.filter((item) => item.kind === "heading").map((item) => item.title),
    ["Repeated", "Repeated", "Trailing"]);
  assert.deepEqual(actual.filter((item) => item.kind === "row").map((item) => [item.type, item.sectionId, item.label]),
    [["narration", null, "before any heading"], ["direction", "h2", "<script>not markup</script>"],
      ["visual_only", "h2", "Visual-only row"], ["note_draft", "h2", "Empty draft note"]]);
  assert.equal(JSON.stringify(document), before);
  assert.throws(() => z20Blocks({ activeDraft: { blocks: [blocks[0], blocks[0]] } }), /duplicate/);
  assert.deepEqual(z20Blocks({ activeDraft: { blocks: [{ type: "unknown", id: "future" }] } }), []);
  assert.equal(z20Blocks({ activeDraft: { blocks: [{ type: "section", id: "h" }] } })[0].title, "Untitled section");
});

test("Z20 generated shell bindings are literal saved values and stable mounts at both sizes", async () => {
  const { createZ20Block } = await import("../../packages/project-service-host/browser/next/z20-row-frame.js");
  const names = ["section", "section-viewer", "row", "rowstrip", "rowstrip-viewer"];
  for (const name of names) {
    const { variants } = await import("../../packages/project-service-host/browser/next/z20-" + name + ".generated.js");
    // In-place responsive switching relies on identical tree and slot schemas.
    assert.deepEqual(variants["1280x800"].tree, variants["1024x768"].tree);
    assert.deepEqual(variants["1280x800"].slots, variants["1024x768"].slots);
  }
  const document = {
    createTextNode: (text) => ({ text }),
    createElementNS: (namespace, tag) => ({ namespace, tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; }, append(...children) { this.children.push(...children); } }),
  };
  const title = "<img src=x onerror=alert(1)>";
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const role of [undefined, "viewer"]) {
      const heading = createZ20Block(document, { kind: "heading", id: "h", title }, viewport, role);
      assert.equal(heading.attrs["data-z20-block"], "h");
      assert.equal(heading.children[0].children[0].children[0].text, title);
      assert.equal(heading.children.length, role === "viewer" ? 2 : 3);
      const row = createZ20Block(document, { kind: "row", id: "r", type: "direction", sectionId: "h", label: title }, viewport, role);
      assert.equal(row.attrs["data-z20-row-kind"], "direction");
      assert.equal(row.attrs["aria-label"], title);
      assert.equal(row.attrs["data-z20-section-id"], "h");
      assert.equal(row.children[0].attrs["data-z20-mount"], "left");
      assert.equal(row.children[0].attrs["data-leftcell"], "r");
      assert.equal(row.children[1].attrs["data-z20-mount"], "right");
      assert.equal(row.children[1].attrs["data-rowid"], "r");
      const strip = row.children[1].children[0];
      assert.equal(strip.attrs["data-df-variant"], viewport);
      assert.equal(strip.children.length, role === "viewer" ? 1 : 2);
      if (role !== "viewer") {
        assert.equal(strip.children[1].attrs.type, "button");
        assert.equal(strip.children[1].attrs.id, "z20-row-menu-r");
      }
    }
  }
});
// Keep Z10 pure binding regression tests in the existing fidelity suite.
import "./z10-header.test.mjs";
