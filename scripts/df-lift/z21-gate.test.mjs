// Run the unchanged gate individually for every pending Z21 region and size.
// Preserve raw report and exit independently of the real seeded comparison.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { REPOSITORY_ROOT, VIEWPORTS } from "../visual-fidelity.mjs";

test("Z21 unchanged gate reports each full region at both sizes", { timeout: 900_000 }, () => {
  const output = path.join(REPOSITORY_ROOT, "out", "df-lift", "z21-gate");
  mkdirSync(output, { recursive: true });
  for (const state of ["default", "text-small", "thumbs-off"]) {
    const region = "s03.dfz-z21-prose." + state;
    for (const viewport of Object.keys(VIEWPORTS)) {
      const args = ["run", "fidelity:gate", "--", "--region", region, "--viewport", viewport];
      const run = spawnSync("npm", args, { cwd: REPOSITORY_ROOT, stdio: "inherit", timeout: 120_000 });
      console.log("Z21 unchanged gate:", JSON.stringify({ command: ["npm", ...args], exitCode: run.status, signal: run.signal }));
      assert.ifError(run.error);
      const raw = readFileSync(path.join(REPOSITORY_ROOT, "out", "fidelity", "report.json"), "utf8");
      writeFileSync(path.join(output, region + "-" + viewport + ".json"), raw);
      console.log("Z21 unchanged gate raw report:", raw);
      const report = JSON.parse(raw);
      assert.equal(run.status, 0, "unchanged gate must pass its own requirements");
      assert.equal(report.pass, true);
      assert.equal(report.results.length, 1);
      const result = report.results[0];
      assert.equal(result.region, region);
      assert.equal(result.viewport, viewport);
      assert.equal(result.status, "pending");
      assert.equal(result.selfCheck.pass, true);
      if (!result.app.measured) {
        assert.equal(result.app.reason, "app side could not be captured: region " + region + ": unknown app state next-project");
        console.log("Z21 gate app pixels and structure unavailable; see independent seeded measurement for", region, viewport);
      } else {
        console.log("Z21 gate app measurement:", JSON.stringify({
          region, viewport, pixels: result.app.pixels,
          count: result.app.structure.differenceCount, differences: result.app.structure.differences.slice(0, 10),
        }));
      }
    }
  }
});
