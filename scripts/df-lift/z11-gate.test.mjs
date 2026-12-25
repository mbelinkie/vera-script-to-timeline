// Run the unchanged gate against every complete Z11 region in both viewports.
// Print the exact report before the managed checkout is removed, even on failure.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import path from "node:path";
import { REPOSITORY_ROOT, VIEWPORTS } from "../visual-fidelity.mjs";

test("unchanged Z11 fidelity gate reports every full region and viewport", { timeout: 1_200_000 }, async () => {
  const states = ["default", "role-producer", "role-viewer", "stash", "comments"];
  const regions = states.map((state) => "s03.dfz-z11-header-row2." + state);
  const viewports = Object.keys(VIEWPORTS);
  const evidence = path.join(REPOSITORY_ROOT, "out", "fidelity", "z11");
  const run = spawnSync("npm", ["run", "fidelity:gate", "--", "--region", regions.join(","),
    "--viewport", viewports.join(","), "--evidence", evidence], {
    cwd: REPOSITORY_ROOT, stdio: "inherit", timeout: 1_100_000,
  });
  if (run.error) throw run.error;
  const raw = await readFile(path.join(evidence, "report.json"), "utf8");
  console.log("Z11 unchanged gate report:", raw);
  const report = JSON.parse(raw);
  for (const region of regions) for (const viewport of viewports) {
    const matches = report.results.filter((item) => item.region === region && item.viewport === viewport);
    assert.equal(matches.length, 1);
    if (region === "s03.dfz-z11-header-row2.role-viewer") {
      const result = matches[0];
      assert.equal(result.selfCheck.pass, true);
      assert.equal(result.app.measured, true, result.app.reason);
      assert.notEqual(result.app.captureFailed, true);
      if (result.status === "locked") assert.equal(result.app.pass, true, result.app.summary);
    }
  }
  assert.equal(run.status, 0, "unchanged gate must pass");
  assert.equal(report.pass, true);
});
