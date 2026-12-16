// Run the unchanged CLI and retain its complete report in the managed log.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { headerFixtureKeys, headerFixtureFor } from "./z10-header.measure-state.mjs";
import { REPOSITORY_ROOT, loadFidelityInputs } from "../visual-fidelity.mjs";

function assertGateAppDiagnostic(region, app) {
  // The generic gate uses the producer seed, not a real viewer session.
  // Require the exact refusal for these two states and actual captures for
  // all reachable states. A capture error is not a viewer refusal.
  if (region.id.endsWith(".role-viewer") || region.id.endsWith(".made-viewer")) {
    assert.deepEqual(app, { measured: false,
      reason: `the seeded /next/ cannot reach state ${region.state} yet (no df-lift state hook)` });
  } else {
    assert.equal(app.measured, true, region.id + ": reachable app capture required");
    assert.notEqual(app.captureFailed, true);
  }
}

test("Z10 gate diagnostic distinguishes viewer refusal from capture failures", async () => {
  const inputs = await loadFidelityInputs();
  for (const fixture of headerFixtureKeys) {
    const id = "s03.dfz-z10.header-row1." + fixture;
    const viewer = fixture === "role-viewer" || fixture === "made-viewer";
    const region = inputs.regions.regions.find(item => item.id === id);
    assert.ok(headerFixtureFor(region));
    const refusal = { measured: false, reason: `the seeded /next/ cannot reach state ${region.state} yet (no df-lift state hook)` };
    assertGateAppDiagnostic(region, viewer ? refusal : { measured: true });
    assert.throws(() => assertGateAppDiagnostic(region, viewer ? { measured: true } : refusal));
    assert.throws(() => assertGateAppDiagnostic(region, { ...refusal, captureFailed: true }));
    assert.throws(() => assertGateAppDiagnostic(region, { measured: true, captureFailed: true }));
    assert.throws(() => assertGateAppDiagnostic(region, { ...refusal, reason: refusal.reason.replace(region.state, "tl1104.wrong") }));
    assert.throws(() => assertGateAppDiagnostic(region, { measured: false, reason: "unknown app state next-project" }));
  }
});

test("Z10 gate covers all registered header regions at both sizes", { timeout: 900_000 }, async () => {
  const ids = headerFixtureKeys.map((state) => "s03.dfz-z10.header-row1." + state);
  const inputs = await loadFidelityInputs();
  assert.equal(ids.length, 12);
  const viewports = ["1280x800", "1024x768"];
  const parent = path.join(REPOSITORY_ROOT, "out", "fidelity");
  await mkdir(parent, { recursive: true });
  const evidence = await mkdtemp(path.join(parent, "z10-"));
  const run = spawnSync(process.execPath, ["scripts/visual-fidelity.mjs", "gate",
    "--region", ids.join(","), "--viewport", viewports.join(","), "--evidence", evidence],
    { cwd: REPOSITORY_ROOT, stdio: "inherit", timeout: 870_000 });
  assert.ifError(run.error);
  const report = JSON.parse(await readFile(path.join(evidence, "report.json"), "utf8"));
  assert.equal(report.results.length, ids.length * viewports.length);
  const markdown = ["## Z10 regional fidelity evidence", "",
    "Gate diagnostics from the seeded /next/ project. Only role-producer is live; the presence-jonah fixture shares its r3 reference but has explicit synthetic presence. Other reachable states are synthetic presentations; the two viewer states are refused by the producer seed.", ""];
  for (const id of ids) {
    for (const viewport of viewports) {
      const matches = report.results.filter((item) => item.region === id && item.viewport === viewport);
      assert.equal(matches.length, 1, id + " " + viewport);
      const result = matches[0];
      console.log("Z10 gate:", JSON.stringify(result));
      assert.equal(result.selfCheck.pass, true);
      const region = inputs.regions.regions.find(item => item.id === id);
      assert.ok(region);
      assert.equal(result.status, region.status);
      assertGateAppDiagnostic(region, result.app);
      if (region.status === "locked") assert.equal(result.app.pass, true, id);
      const entry = headerFixtureFor(region);
      assert.ok(entry, "exact r3 fixture mapping");
      markdown.push("### " + id + " — " + viewport,
        "- Gate: self " + result.selfCheck.summary + "; app " + (result.app.summary ?? result.app.reason), "");

    }
  }
  const summary = markdown.join("\n") + "\n";
  await writeFile(path.join(evidence, "z10-pr-evidence.md"), summary);
  console.log(summary);
  assert.equal(run.status, 0);
  assert.equal(report.pass, true);
});
