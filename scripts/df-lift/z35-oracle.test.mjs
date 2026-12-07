import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { projectReturnCards } from "../../packages/project-service-host/browser/next/z35-data.js";
import { cases, compactShape, rowOf } from "./z35-test-fixtures.mjs";

test("canonical primary sequence agrees on real appearance identity, framing, order and ordinal", () => {
  const samples = cases();
  const oracle = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    const samples = JSON.parse(readFileSync(0, "utf8"));
    console.log(JSON.stringify(Object.fromEntries(Object.entries(samples).map(([name, document]) =>
      [name, projectPrimarySequenceV2(document).rows[0]]))));
  `], { input: JSON.stringify(samples), encoding: "utf8" }));
  for (const name of ["visual", "tight", "terminal", "adjacent", "sequential", "changed", "repeated", "wordless"]) {
    const saved = samples[name];
    const expected = oracle[name];
    assert.ok(expected, name);
    assert.deepEqual(compactShape(projectReturnCards(rowOf(saved), saved.activeDraft.blocks).cards),
      compactShape(expected.cards), name);
    if (["visual", "tight", "sequential", "changed", "repeated"].includes(name)) {
      assert.equal(expected.renderable, true, name + ": " + JSON.stringify(expected.diagnostics));
    }
  }
  for (const name of ["stale", "unresolved", "badParent"]) {
    const saved = samples[name];
    const expected = oracle[name];
    assert.equal(expected.renderable, false, name);
    assert.deepEqual(compactShape(projectReturnCards(rowOf(saved)).cards), [], name);
  }
});
