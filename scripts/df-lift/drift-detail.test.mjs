import assert from "node:assert/strict";
import { test } from "node:test";
import { driftError } from "./drift-detail.mjs";

test("a drift error names the file and shows the first differing lines, checked-in against regenerated", () => {
  const error = driftError("a.css", "x {\n  width: 1px;\n  color: red;\n}\n", "x {\n  width: 2px;\n  color: red;\n}\n");
  assert.match(error.message, /^Generated output drift: a\.css\n/u);
  assert.match(error.message, /line 2: checked in " {2}width: 1px;" \| regenerated " {2}width: 2px;"/u);
  assert.doesNotMatch(error.message, /line 3/u);
});

test("a missing or unexpected file says so, and at most five lines are shown", () => {
  assert.match(driftError("b.css", undefined, "x").message, /checked in: missing/u);
  assert.match(driftError("c.css", "x", undefined).message, /regenerated: none/u);
  const many = Array.from({ length: 9 }, (_, i) => "l" + i).join("\n");
  const message = driftError("d.css", many, many.replaceAll("l", "m")).message;
  assert.equal(message.match(/line \d+:/gu).length, 5);
});
