import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = name => readFileSync(new URL(
  "../../packages/project-service-host/browser/next/" + name + ".css", import.meta.url), "utf8");

test("+ Visual gets the same full-opacity gold outline on pointer and keyboard focus", () => {
  const source = css("z35-visual-chrome");
  assert.match(source, /\[data-rowband\]:hover \[data-z35-addzone\] \[data-addvisual\],\s*#z20-script \[data-z35-addzone\] \[data-addvisual\]:focus\s*\{\s*opacity: 1;/);
  assert.match(source, /#z20-script \[data-z35-addzone\] \[data-addvisual\]:focus\s*\{\s*outline: 2px solid #c49b50;\s*outline-offset: 2px;/);
  assert.doesNotMatch(source, /\[data-addvisual\]:focus-visible/);
});

test("row hover is owned by the row frame; standalone footage retains its focus tint", () => {
  assert.match(css("z20-row-frame"), /#z20-script \[data-rowband\]:hover\s*\{\s*background-color: #fdfdfc;\s*\}/);
  const footage = css("z31-footage");
  assert.doesNotMatch(footage, /\[data-rowband\]:hover:has/);
  assert.match(footage, /\[data-rowband\]:has\(> \[data-z20-mount="right"\] > \[data-z31-footage\]\[data-z31-kind="visual_only"\]:focus\)\s*\{\s*background-color: #fdfdfc;/);
});

test("a focused card of any type tints its whole row, as r36 focusCard does (#1529)", () => {
  assert.match(css("z20-row-frame"),
    /#z20-script \[data-rowband\]:has\(> \[data-z20-mount="right"\] > \[data-slot\]:focus\)\s*\{\s*background-color: #fdfdfc;\s*\}/);
});
