// DF-05 (#1136): constructs of the S03 r36 authoring designs (and the Table
// mockups) that the original lift rules refused. Rule set 2 is opt-in, so every
// existing recipe keeps its exact bytes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { normalize } from "./normalize.mjs";
import { emitStructure, outlineOfBuilt, outlineOfRaw } from "./emit.mjs";
import { resolveInput } from "./capture.mjs";
import { outputsFor, planCommands } from "./regenerate.mjs";

const html = "http://www.w3.org/1999/xhtml";
const svg = "http://www.w3.org/2000/svg";
const SAMPLE = "SAMPLE PROJECT SECRET";
const el = (tag, attrs = {}, children = [], namespace = html, styles = {}) => ({ tag, attrs, children, styles, namespace, pseudo: {} });

// One synthetic capture holding every construct DF-05 adds, in r36's shapes.
const authoring = () => el("div", { "data-frame": "1" }, [
  el("form", { "data-addv": "1", action: "/submit" }, [
    el("input", { type: "range", min: "0", max: "100", step: "5", value: SAMPLE }),
    el("input", { type: "checkbox", checked: "" }),
    el("input", { type: "search", placeholder: SAMPLE }),
  ]),
  el("div", { role: "radiogroup", "aria-label": SAMPLE }, [el("button", { role: "radio", type: "button", "aria-checked": "true" }, [{ text: SAMPLE }])]),
  el("div", { role: "alert" }, [{ text: SAMPLE }]),
  el("p", { "data-prose": "x" }, [el("mark", { "data-hit": "1" }, [{ text: SAMPLE }])]),
  el("div", { draggable: "true", "data-qcard": "1" }, [el("pre", {}, [{ text: SAMPLE }]), el("output", {}, [{ text: SAMPLE }])]),
  el("details", { open: "" }, [el("summary", {}, [{ text: SAMPLE }]), el("table", {}, [el("thead", {}, [el("tr", {}, [el("th", {}, [{ text: SAMPLE }])])]),
    el("tbody", {}, [el("tr", {}, [el("td", {}, [{ text: SAMPLE }])])])])]),
  el("div", { class: "sc-host", "data-sc-name": "S03 Comment Discussion r32", "data-dc-tpl": "9" }, [el("div", { "data-cd": "1" }, [{ text: SAMPLE }])]),
  el("svg", { viewBox: "0 0 4 4" }, [el("path", { d: "M0 0L4 4" }, [], svg)], svg),
], html, { "--font-ui": "Inter,sans-serif", "--font-mono": 'ui-monospace,"Menlo Pro",monospace', "--type-pill-family": "Inter,sans-serif",
  "--font-evil": "x;}body{color:red", "--other": "Inter" });

test("rule set 1 is unchanged: the new constructs are still reported", () => {
  const { diagnostics } = normalize(authoring());
  for (const expected of ["unsupported-element: mark", "unsupported-element: form", "unsupported-element: details",
    "unsupported-element: summary", "unsupported-element: pre", "unsupported-element: output", "unsupported-attribute: type",
    "unsupported-attribute: min", "unsupported-attribute: draggable", "unsupported-attribute: checked", "unsupported-attribute: role",
    "unresolved-custom-property: --font-ui"]) assert.ok(diagnostics.includes(expected), expected);
});

test("rule set 2 lifts every r36 and Table construct without an unsupported diagnostic", () => {
  const { tree, diagnostics, constructs } = normalize(authoring(), { rules: 2 });
  assert.deepEqual(diagnostics.filter((d) => /^unsupported-element|^unsupported-attribute: (?!action$)|^unresolved-custom-property: --(?:font-ui|font-mono|type-pill)/u.test(d)), []);
  // Active or unsafe things stay out, exactly as before.
  assert.ok(diagnostics.includes("unsupported-attribute: action"));
  assert.ok(diagnostics.includes("unresolved-custom-property: --font-evil"));
  assert.ok(diagnostics.includes("unresolved-custom-property: --other"));
  for (const c of ["form-control", "imported-component", "table", "disclosure", "highlight"]) assert.ok(constructs.includes(c), c);
  const form = tree.children[0];
  assert.deepEqual(form.attrs, { "data-addv": { slot: "0.0:data-addv" } });
  assert.deepEqual(form.children[0].attrs, { type: "range", min: "0", max: "100", step: "5", value: { slot: "0.0.0:value" }, disabled: "" });
  assert.deepEqual(form.children[1].attrs, { type: "checkbox", checked: "", disabled: "" });
  assert.equal(tree.children[1].attrs.role, "radiogroup");
  assert.equal(tree.children[1].children[0].attrs.type, "button");
  assert.equal(tree.children[2].attrs.role, "alert");
  assert.equal(tree.children[4].attrs.draggable, "true");
  assert.equal(tree.children[5].attrs.open, "");
  // The imported component keeps its design name; its sample content is still slotted.
  assert.deepEqual(tree.children[6].attrs, { "data-sc-name": "S03 Comment Discussion r32" });
  assert.ok(!JSON.stringify(tree).includes(SAMPLE));
});

test("rule set 2 still refuses unsafe values of the new attributes", () => {
  const { diagnostics, tree } = normalize(el("div", {}, [
    el("input", { type: "image", min: "1;x", step: "any" }), el("div", { draggable: "auto" }), el("details", { open: "yes" }),
    el("div", { role: "application" }), el("div", { class: "sc-host", "data-sc-name": "<script>" }),
  ]), { rules: 2 });
  for (const d of ["unsupported-attribute: type", "unsupported-attribute: min", "unsupported-attribute: draggable",
    "unsupported-attribute: open", "unsupported-attribute: role"]) assert.ok(diagnostics.includes(d), d);
  assert.equal(tree.children[0].attrs.step, "any");
  assert.deepEqual(tree.children[4].attrs, { "data-sc-name": { slot: "0.4:data-sc-name" } });
});

test("a missing imported component is reported, not lifted as design", () => {
  const { diagnostics } = normalize(el("div", {}, [el("div", { class: "sc-host sc-has-error", "data-sc-name": "S03 Outline Sorting Comparison r11" })]), { rules: 2 });
  assert.ok(diagnostics.includes("unresolved-imported-component: S03 Outline Sorting Comparison r11"));
});

test("root font tokens are emitted under rule set 2 only", async () => {
  const { emitTemplate } = await import("./emit.mjs");
  const one = emitTemplate("probe", [{ viewport: "1280x800", root: authoring() }]);
  const two = emitTemplate("probe", [{ viewport: "1280x800", root: authoring() }], { rules: 2 });
  assert.doesNotMatch(one.css, /--font-ui/);
  assert.match(two.css, /--font-ui: Inter,sans-serif;/);
  assert.match(two.css, /--font-mono: ui-monospace,"Menlo Pro",monospace;/);
  assert.doesNotMatch(two.css, /--font-evil|body\{/);
});

test("the generated markup's element outline equals the design's", async () => {
  const raw = authoring();
  const result = emitStructure("probe-structure", [{ viewport: "1280x800", root: raw }, { viewport: "1024x768", root: raw }]);
  assert.equal(result.js, emitStructure("probe-structure", [{ viewport: "1280x800", root: raw }, { viewport: "1024x768", root: raw }]).js);
  const expected = outlineOfRaw(raw);
  assert.equal(expected[0], "div [data-frame]");
  assert.ok(expected.includes("  form [data-addv]"));
  assert.ok(expected.includes("  div [data-sc-name]"));
  assert.ok(expected.includes("    svg:path"));
  assert.ok(expected.includes("          td"));
  const module = await import("data:text/javascript," + encodeURIComponent(result.js));
  assert.deepEqual(module.outlines, [{ viewports: ["1280x800", "1024x768"], lines: expected }]);
  assert.equal(module.nodeCount, 26);
  assert.deepEqual(module.diagnostics.filter((d) => d.startsWith("unsupported-element")), []);
  assert.doesNotMatch(result.js, /SAMPLE|Comment Discussion|\/submit/u);
});

test("structure output refuses markup that does not reproduce the design", () => {
  // Rule set 1 drops the mark element's support, so instantiation cannot match.
  assert.throws(() => emitStructure("probe-structure", [{ viewport: "1280x800", root: authoring() }], { rules: 1 }), /Unsupported|does not match/u);
  const raw = authoring();
  const built = { localName: "div", namespaceURI: html, attributes: { "data-frame": "1", "data-df-node": "0" }, children: [{ text: "x" }] };
  assert.deepEqual(outlineOfBuilt(built), ["div [data-frame]"]);
  assert.notDeepEqual(outlineOfBuilt(built), outlineOfRaw(raw));
});

test("different viewport structures are kept apart", async () => {
  const small = el("div", { "data-frame": "1" }, [el("span")]);
  const result = emitStructure("probe-structure", [{ viewport: "1280x800", root: authoring() }, { viewport: "1024x768", root: small }]);
  const module = await import("data:text/javascript," + encodeURIComponent(result.js));
  assert.deepEqual(module.outlines.map((o) => o.viewports), [["1280x800"], ["1024x768"]]);
});

test("a design measured at one size is captured at that size only", () => {
  const refs = { references: { designs: [{ id: "table", viewports: ["1280x800"], entries: { Paste: "Paste.html" } },
    { id: "s03", entries: { default: "s03.html" } }] }, states: { states: [{ id: "table.paste", design: "table", entry: "Paste", setup: [] }] } };
  assert.deepEqual(resolveInput(refs, { design: "table", entry: "Paste", state: "table.paste" }).viewports, ["1280x800"]);
  assert.deepEqual(resolveInput(refs, { design: "s03" }).viewports, ["1280x800", "1024x768"]);
});

test("recipes accept structure mode and rule set 2, and refuse nonsense", () => {
  const base = ["--design", "s03-r36", "--state", "s03.default", "--selector", "[data-frame=\"1\"]", "--name", "s03-frame-structure"];
  assert.deepEqual(outputsFor([...base, "--mode", "structure"]), ["s03-frame-structure.generated.js"]);
  assert.deepEqual(outputsFor([...base, "--rules", "2"]), ["s03-frame-structure.generated.css", "s03-frame-structure.generated.js"]);
  assert.throws(() => outputsFor([...base, "--rules", "3"]), /Invalid/);
  assert.throws(() => outputsFor([...base, "--mode", "structure", "--shell"]), /Invalid/);
  assert.throws(() => outputsFor([...base, "--mode", "frame", "--rules", "2"]), /Invalid/);
});

test("the CI drift check can leave named regions out but still checks every file's owner", () => {
  const manifests = [{ region: "a", commands: [["--design", "d", "--selector", "x", "--name", "a-one"]] },
    { region: "b", commands: [["--design", "d", "--selector", "x", "--name", "b-one"]] }];
  const files = ["a-one.generated.css", "a-one.generated.js", "b-one.generated.css", "b-one.generated.js"];
  assert.deepEqual(planCommands(manifests, files, { check: true, skip: ["a"] }).map((p) => p.region), ["b"]);
  assert.throws(() => planCommands(manifests, files, { skip: ["zz"] }), /Unknown skipped region/);
  assert.throws(() => planCommands(manifests, files.slice(1), { skip: ["a"] }), /inventory/);
});

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);

test("the whole r36 frame lifts with nothing unsupported, landmarks in page order", async () => {
  const module = await import(new URL("s03-frame-structure.generated.js", next));
  assert.equal(module.name, "s03-frame-structure");
  assert.deepEqual(module.outlines.flatMap((o) => o.viewports).sort(), ["1024x768", "1280x800"]);
  assert.deepEqual(module.diagnostics.filter((d) => /^unsupported|^unresolved-imported/u.test(d)), []);
  for (const { lines } of module.outlines) {
    assert.match(lines[0], /^div .*\[data-frame\]/u);
    const at = (pattern) => lines.findIndex((line) => pattern.test(line));
    const order = [/\[data-product-nav\]/u, /\[data-topline1\]/u, /\[data-topline2\]/u, /\[data-scroller\]/u,
      /\[data-occ\]/u, /\[data-rowband\]/u, /\[data-stdiv\]/u, /^\s+aside .*\[data-cmt-sidebar\]/u];
    const positions = order.map(at);
    assert.ok(positions.every((p) => p > 0), "every landmark is present: " + positions);
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, "landmarks follow the design's page order");
    assert.ok(lines.some((line) => /^\s+mark\b/u.test(line)), "search highlights are lifted");
  }
});

test("the Table mockup lifts at its single designed size", async () => {
  const module = await import(new URL("table-paste-structure.generated.js", next));
  assert.deepEqual(module.outlines.map((o) => o.viewports), [["1280x800"]]);
  assert.deepEqual(module.diagnostics.filter((d) => d.startsWith("unsupported")), []);
  const lines = module.outlines[0].lines.map((line) => line.trim().split(" ")[0]);
  for (const tag of ["table", "thead", "tbody", "th", "td", "details", "summary", "input", "svg:path"]) assert.ok(lines.includes(tag), tag);
  const text = await readFile(new URL("table-paste-structure.generated.js", next), "utf8");
  assert.doesNotMatch(text, /url\(|https?:/u);
});
