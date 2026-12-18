// Preserve the standalone gate report in managed-checkout stdout.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { REPOSITORY_ROOT, VIEWPORTS, loadFidelityInputs } from "../visual-fidelity.mjs";

test("Z20 gate measures both regions at both sizes", { timeout: 900_000 }, async () => {
  const ids = ["s03.dfz-z20-section.default", "s03.dfz-z20-row-frame.default"];
  const viewports = Object.keys(VIEWPORTS);
  const { regions } = await loadFidelityInputs();
  const parent = path.join(REPOSITORY_ROOT, "out", "fidelity");
  await mkdir(parent, { recursive: true });
  const evidence = await mkdtemp(path.join(parent, "z20-"));
  const run = spawnSync("npm", ["run", "fidelity:gate", "--", "--region", ids.join(","),
    "--viewport", viewports.join(","), "--evidence", evidence], {
    cwd: REPOSITORY_ROOT, stdio: "inherit", timeout: 870_000,
  });
  assert.ifError(run.error);
  const raw = await readFile(path.join(evidence, "report.json"), "utf8");
  console.log("Z20 gate report:", raw);
  const report = JSON.parse(raw);
  assert.equal(report.results.length, ids.length * viewports.length);
  const markdown = ["## Z20 regional fidelity evidence", ""];
  for (const id of ids) for (const viewport of viewports) {
    const matches = report.results.filter((item) => item.region === id && item.viewport === viewport);
    assert.equal(matches.length, 1, id + " " + viewport);
    const result = matches[0];
    const region = regions.regions.find(item => item.id === id);
    assert.ok(region, id);
    assert.equal(result.status, region.status);
    assert.equal(result.selfCheck.pass, true);
    assert.equal(result.app.measured, true, id + " " + viewport + ": app capture required");
    assert.notEqual(result.app.captureFailed, true);
    if (region.status === "locked") assert.equal(result.app.pass, true, id + " " + viewport);
    markdown.push("### " + id + " — " + viewport,
      "- Gate: self " + result.selfCheck.summary + "; app " + result.app.summary, "");

  }
  const summary = markdown.join("\n") + "\n";
  await writeFile(path.join(evidence, "z20-pr-evidence.md"), summary);
  console.log(summary);
  assert.equal(run.status, 0, "gate must pass");
  assert.equal(report.pass, true);
});
