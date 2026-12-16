// Run the unchanged CLI and retain its complete report in the managed log.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { headerFixtureKeys, headerFixtureFor, syncFixtureIds, syncFixtureFor, stateHook } from "./z10-header.measure-state.mjs";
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
  for (const id of [...headerFixtureKeys.map(key => "s03.dfz-z10.header-row1." + key), ...syncFixtureIds]) {
    const viewer = id.endsWith(".role-viewer") || id.endsWith(".made-viewer");
    const region = inputs.regions.regions.find(item => item.id === id);
    assert.ok(headerFixtureFor(region) || syncFixtureFor(region));
    const refusal = { measured: false, reason: `the seeded /next/ cannot reach state ${region.state} yet (no df-lift state hook)` };
    assertGateAppDiagnostic(region, viewer ? refusal : { measured: true });
    assert.throws(() => assertGateAppDiagnostic(region, viewer ? { measured: true } : refusal));
    assert.throws(() => assertGateAppDiagnostic(region, { ...refusal, captureFailed: true }));
    assert.throws(() => assertGateAppDiagnostic(region, { measured: true, captureFailed: true }));
    assert.throws(() => assertGateAppDiagnostic(region, { ...refusal, reason: refusal.reason.replace(region.state, "tl1104.wrong") }));
    assert.throws(() => assertGateAppDiagnostic(region, { measured: false, reason: "unknown app state next-project" }));
  }
});

test("DF-61 exact scoped fixtures never alias account revalidation or neighboring regions", async () => {
  const { regions } = await loadFidelityInputs();
  const expected = [
    ["saved", "tl1104.authoring-producer", "tl1104-shell-r3", "Saved"],
    ["held", "s03.sync-hold", "s03-r36", "Saving…"],
    ["failed", "tl1104.authoring-sync-failed", "tl1104-shell-r3", "Sync failed"],
    ["retry", "tl1104.authoring-sync-failed", "tl1104-shell-r3", "Sync failed"],
  ];
  assert.deepEqual(syncFixtureIds, expected.map(([key]) => "s03.dfz-z10.save-status." + key));
  for (const [key, state, design, label] of expected) {
    const region = regions.regions.find(r => r.id === "s03.dfz-z10.save-status." + key);
    assert.equal(region.status, "pending");
    assert.deepEqual(region.viewports, ["1280x800", "1024x768"]);
    const entry = syncFixtureFor(region);
    assert.deepEqual([entry.state, entry.design, entry.label], [state, design, label]);
    assert.ok(stateHook.matches(region));
    assert.ok(stateHook.plan(region));
    for (const invalid of [
      { ...region, id: region.id + "-other" },
      { ...region, state: "tl1104.signin-reconnect-checking" },
      { ...region, authority: "s03-r29" },
      { ...region, reference: { ...region.reference, entry: "wrong" } },
      { ...region, design: { selector: "[data-topline1]" } },
      { ...region, app: { ...region.app, selector: "#next-z10-header" } },
      { ...region, app: { ...region.app, state: "other" } },
    ]) {
      assert.equal(syncFixtureFor(invalid), null);
      assert.equal(stateHook.plan(invalid), null);
    }
  }
  const checking = regions.regions.find(r => r.id === "s03.dfz-z10.header-row1.sync-hold");
  assert.equal(checking.state, "tl1104.signin-reconnect-checking");
  assert.equal(syncFixtureFor(checking), null);
  assert.equal(headerFixtureFor(checking).template, "signin-reconnect-checking");
});

test("Z10 gate covers all registered header regions at both sizes", { timeout: 900_000 }, async () => {
  const ids = [...headerFixtureKeys.map((state) => "s03.dfz-z10.header-row1." + state), ...syncFixtureIds];
  const inputs = await loadFidelityInputs();
  assert.equal(ids.length, 16);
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
    "Gate diagnostics from the seeded /next/ project. Role-producer and scoped saved status are live; held, failed and inert retry status comparisons are synthetic (real PUT recovery is independently checked by Z50); the presence-jonah fixture shares its r3 reference but has explicit synthetic presence. Other reachable states are synthetic presentations; the two viewer states are refused by the producer seed.", ""];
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
      const entry = headerFixtureFor(region) || syncFixtureFor(region);
      assert.ok(entry, "exact scoped fixture mapping");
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
