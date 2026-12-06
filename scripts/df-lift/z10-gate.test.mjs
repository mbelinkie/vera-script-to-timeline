// Run the unchanged CLI and retain its complete report in the managed log.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";

test("Z10 unchanged gate covers all eight pending regions at both sizes", { timeout: 900_000 }, async () => {
  const states = ["default", "role-producer", "role-viewer", "sync-offline", "sync-hold",
    "presence-jonah", "long-title", "made-viewer"];
  const ids = states.map((state) => "s03.dfz-z10.header-row1." + state);
  const viewports = ["1280x800", "1024x768"];
  const parent = path.join(REPOSITORY_ROOT, "out", "fidelity");
  await mkdir(parent, { recursive: true });
  const evidence = await mkdtemp(path.join(parent, "z10-"));
  const run = spawnSync(process.execPath, ["scripts/visual-fidelity.mjs", "gate",
    "--region", ids.join(","), "--viewport", viewports.join(","), "--evidence", evidence],
    { cwd: REPOSITORY_ROOT, stdio: "inherit", timeout: 870_000 });
  const report = JSON.parse(await readFile(path.join(evidence, "report.json"), "utf8"));
  assert.equal(report.results.length, 16);
  const markdown = ["## Z10 regional fidelity evidence", "",
    "Unchanged gate diagnostics and independent seeded /next/ comparisons. Non-producer states are explicit synthetic fixtures; no masks or ignored properties.", ""];
  for (const id of ids) {
    for (const viewport of viewports) {
      const matches = report.results.filter((item) => item.region === id && item.viewport === viewport);
      assert.equal(matches.length, 1, id + " " + viewport);
      const result = matches[0];
      console.log("Z10 unchanged gate:", JSON.stringify(result));
      assert.equal(result.status, "pending");
      assert.equal(result.selfCheck.pass, true);
      // A pending capture diagnostic is expected from the existing gate's
      // unsupported next-project launcher. Never treat it as app success.
      if (!result.app.measured) {
        assert.equal(result.app.captureFailed, true);
        assert.match(result.app.reason, /unknown app state next-project/);
      }
      const state = id.slice("s03.dfz-z10.header-row1.".length);
      const independent = JSON.parse(await readFile(path.join(REPOSITORY_ROOT, "out", "df-lift",
        "next-seeded", "z10-" + state + "-" + viewport + ".json"), "utf8"));
      assert.equal(independent.region, id);
      assert.equal(independent.viewport, viewport);
      assert.ok(Number.isSafeInteger(independent.structure.differenceCount));
      const pixels = independent.pixels;
      const pixelSummary = pixels.geometryMatch ? pixels.changedPixels + " differing pixels" :
        "pixel count unavailable (geometry " + JSON.stringify(pixels.source) + " vs " + JSON.stringify(pixels.candidate) + ")";
      markdown.push("### " + id + " — " + viewport,
        "- Unchanged gate: self " + result.selfCheck.summary + "; app " + (result.app.summary ?? result.app.reason),
        "- Independent seeded app: " + pixelSummary + "; " + independent.structure.differenceCount + " structure differences.",
        "- First ten structure differences: " + JSON.stringify(independent.structure.differences.slice(0, 10)), "");

    }
  }
  const summary = markdown.join("\n") + "\n";
  await writeFile(path.join(evidence, "z10-pr-evidence.md"), summary);
  console.log(summary);
  assert.ifError(run.error);
  assert.equal(run.status, 0);
  assert.equal(report.pass, true);
});
