import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { extractValues, formatReport, newValues, readRules } from "./design-values-report.mjs";
import { labelColors } from "../packages/project-service-host/browser/next/z41-library-data.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rules = readRules((file) => readFileSync(path.join(root, file), "utf8"));
const css = (before, after) => newValues([{ file: "a.css", before, after }], rules).map(({ kind, value }) => `${kind} ${value}`);

test("the approved values come from the real design rules", () => {
  // Shared style file, later decision, exception, citation; then rule 6, rule 9 and the sorted tables.
  for (const key of ["color #c49b50", "color #16181c", "color #2f6fd0", "color #56609a",
    "size 9.5px", "size 16px", "corner 6px", "corner 999px", "corner 50%"]) {
    assert.ok(rules.approved.has(key), key);
  }
  // Replaced by a later decision, or listed to switch.
  for (const key of ["color #2a1c1b", "size 22px", "corner 4px"]) assert.ok(!rules.approved.has(key), key);
  assert.match(rules.switchTo.get("corner 4px"), /5 px/);
});

test("a new color, text size and corner are listed; approved ones are not", () => {
  const after = "#add { color: #123456; background: rgb(196, 155, 80); font: 500 17px/20px Inter; border-radius: 11px 6px; }";
  assert.deepEqual(css("", after), ["color #123456", "size 17px", "corner 11px"]);
});

test("moving, keeping or removing a style lists nothing", () => {
  const style = ".a { color: #123456; font-size: 17px }";
  assert.deepEqual(css(style, `.b { margin: 0 } ${style}`), []);
  assert.deepEqual(css(style, ""), []);
  assert.deepEqual(newValues([{ file: "a.css", before: style, after: "" }, { file: "b.css", before: "", after: style }], rules), []);
});

test("styles in code count, issue numbers and comments do not", () => {
  const code = 'const s = { fontSize: "17px", borderRadius: 11, color: "#123456" }; // #abcdef\nthrow Error("see #692");';
  assert.deepEqual([...extractValues(code, false).keys()].sort(), ["color #123456", "corner 11px", "size 17px"]);
});

test("styles set from code count, and private methods named like colors do not", () => {
  const code = `el.style.fontSize = "17px"; el.style.setProperty("border-radius", "11px"); el.innerHTML = '<i style="color:#333">';
    const ink = "#111"; class A { #add() {} go() { this.#add(1); } }`;
  assert.deepEqual([...extractValues(code, false).keys()].sort(), ["color #111111", "color #333333", "corner 11px", "size 17px"]);
});

test("the report says what to use instead, and says when there is nothing", () => {
  const found = newValues([{ file: "x/a.css", before: "", after: ".a { border-radius: 4px }" }], rules);
  assert.match(formatReport(found, 1), /\| Corner \| `4px` \| 5 px.*\| `a\.css` \|/);
  assert.match(formatReport([], 1), /None\./);
});

test("a novel literal OKLCH survives extraction, canonicalization and the full report", () => {
  const value = "oklch(0.6 0.12 235)";
  const file = "packages/project-service-host/browser/next/probe.js";
  const after = 'el.style.color = "oklch(0.60 0.12 235)";';
  assert.equal(extractValues(after, false).get(`color ${value}`), 1);
  assert.deepEqual(css("", ".a { color: OKLCH(60% 30% 235deg / 100%); }"), [`color ${value}`]);
  const found = newValues([{ file, before: "", after }], rules);
  assert.deepEqual(found, [{ kind: "color", value, use: "", files: [file] }]);
  assert.ok(formatReport(found, 1).includes("| Color | `oklch(0.6 0.12 235)` | Not in the rules | `probe.js` |"));
  const style = ".a { color: oklch(.6 .12 235); }";
  assert.deepEqual(css(style, ".a { color: OKLCH(0.60  0.120 235deg); }"), []);
  assert.deepEqual(css(style, ""), []);
  assert.deepEqual(newValues([{ file: "a.css", before: style, after: "" }, { file, before: "", after }], rules), []);
});

test("only complete literal OKLCH colors count, with distinct nonzero alpha", () => {
  const code = 'const dynamic = "oklch(0.56 0.12 " + hue + ")"; // oklch(.6 .1 123)\n' +
    'const valid = "oklch(.6 .12 235 / 50%)"; const malformed = "oklch(.6 .12 nope)";' +
    'const nested = "oklch(var(--l) .12 235)"; const overflow = "oklch(1e999 .12 235)";' +
    'const template = `oklch(.6 .12 ${hue})`; const missing = "oklch(.6 .12)";';
  assert.deepEqual([...extractValues(code, false)], [["color oklch(0.6 0.12 235 / 0.5)", 1]]);
  const style = '.a { color: oklch(.6 .12 235 / 0%); background: url("oklch(.6 .12 234)"); } /* oklch(.6 .12 233) */';
  assert.equal(extractValues(style, true).size, 0);
  assert.deepEqual(css("", ".a { color: oklch(.6 .12 235 / .5); background: oklch(.6 .12 235); }"),
    ["color oklch(0.6 0.12 235 / 0.5)", "color oklch(0.6 0.12 235)"]);
});

test("documented OKLCH decisions use complete canonical values and first cells only", () => {
  const comparison = [
    "## Colors to add", "| Color | Name |", "| --- | --- |",
    "| `oklch(.63 .12 235)` | oklch(.66 .12 235) in reason |",
    "## Colors that are exceptions", "| `OKLCH(.61 .12 235)` | local exception | test |",
    "## Colors to switch", "| `oklch(.62 .12 235)` | use an existing value |",
    "## Text sizes", "## Corners",
  ].join("\n");
  const local = readRules(file => file === "docs/design-rules/comparison.md"
    ? comparison : readFileSync(path.join(root, file), "utf8"));
  for (const l of ["0.61", "0.63"]) assert.ok(local.approved.has(`color oklch(${l} 0.12 235)`));
  for (const l of ["0.62", "0.66"]) assert.ok(!local.approved.has(`color oklch(${l} 0.12 235)`));
  const found = newValues([{ file: "a.css", before: "", after: ".a { color: oklch(.62 .12 235); }" }], local);
  assert.deepEqual(found, [{ kind: "color", value: "oklch(0.62 0.12 235)", use: "use an existing value", files: ["a.css"] }]);
  assert.ok(formatReport(found, 1).includes("| Color | `oklch(0.62 0.12 235)` | use an existing value | `a.css` |"));
});

test("the eight actual Library palette colors are individual inventory exceptions", () => {
  const expected = [235, 75, 20, 150, 300, 195, 110, 350].map(hue => `oklch(0.56 0.12 ${hue})`);
  const colors = labelColors([{ clipId: "fixture", loggedAt: "2026-12-01T00:00:00.000Z",
    labels: Array.from({ length: 9 }, (_, i) => `Label ${i}`) }]);
  assert.deepEqual([...colors.values()], [...expected, expected[0]]);
  const comparison = readFileSync(path.join(root, "docs/design-rules/comparison.md"), "utf8");
  const exceptions = comparison.split("## Colors that are exceptions\n")[1].split("## Colors to switch\n")[0];
  const rows = [...exceptions.matchAll(/^\| `([^`]+)` \|/gm)].map(([, value]) => value);
  assert.deepEqual(rows.filter(value => value.startsWith("oklch(")), expected);
  for (const value of expected) {
    assert.ok(rules.approved.has(`color ${value}`), value);
    assert.deepEqual(css("", `.a { color: ${value}; }`), []);
  }
  assert.deepEqual(css("", ".a { color: oklch(.56 .12 236); }"), ["color oklch(0.56 0.12 236)"]);
});

test("it never fails, even when it cannot read the pull request", () => {
  const run = spawnSync(process.execPath, [path.join(root, "scripts/design-values-report.mjs")],
    { cwd: root, encoding: "utf8", env: { ...process.env, VERA_BASE_SHA: "nope", VERA_HEAD_SHA: "nope", GITHUB_STEP_SUMMARY: "" } });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /couldn’t be made/);
});
