import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { extractValues, formatReport, newValues, readRules } from "./design-values-report.mjs";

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

test("it never fails, even when it cannot read the pull request", () => {
  const run = spawnSync(process.execPath, [path.join(root, "scripts/design-values-report.mjs")],
    { cwd: root, encoding: "utf8", env: { ...process.env, VERA_BASE_SHA: "nope", VERA_HEAD_SHA: "nope", GITHUB_STEP_SUMMARY: "" } });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /couldn’t be made/);
});
