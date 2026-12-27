// Batch all Z21 pairs into one gate run and retain its report independently of seed checks.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { REPOSITORY_ROOT, VIEWPORTS, loadFidelityInputs } from "../visual-fidelity.mjs";

test("Z21 gate measures all four regions at both sizes", { timeout: 900_000 }, async () => {
  const ids = ["default", "text-small", "thumbs-off", "role-viewer"].map(state => "s03.dfz-z21-prose." + state);
  const viewports = Object.keys(VIEWPORTS);
  const { regions } = await loadFidelityInputs();
  const parent = path.join(REPOSITORY_ROOT, "out", "fidelity");
  await mkdir(parent, { recursive: true });
  const evidence = await mkdtemp(path.join(parent, "z21-"));
  const run = spawnSync(process.execPath, ["scripts/visual-fidelity.mjs", "gate",
    "--region", ids.join(","), "--viewport", viewports.join(","), "--evidence", evidence],
    { cwd: REPOSITORY_ROOT, stdio: "inherit", timeout: 870_000 });
  assert.ifError(run.error);
  const raw = await readFile(path.join(evidence, "report.json"), "utf8");
  console.log("Z21 gate report:", raw);
  const report = JSON.parse(raw);
  assert.equal(report.results.length, ids.length * viewports.length);
  for (const id of ids) for (const viewport of viewports) {
    const matches = report.results.filter(item => item.region === id && item.viewport === viewport);
    assert.equal(matches.length, 1, id + " " + viewport);
    const result = matches[0];
    const region = regions.regions.find(item => item.id === id);
    assert.ok(region, id);
    assert.equal(result.status, region.status);
    assert.equal(result.selfCheck.pass, true);
    assert.equal(result.app.measured, true, id + " " + viewport + ": app capture required");
    assert.notEqual(result.app.captureFailed, true);
    if (region.status === "locked") assert.equal(result.app.pass, true, id + " " + viewport);
  }
  assert.equal(run.status, 0, "gate must pass its own requirements");
  assert.equal(report.pass, true);
});
