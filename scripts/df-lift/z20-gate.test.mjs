// Preserve the unchanged gate diagnostic and independent real-seed results
// together in managed-checkout stdout before the disposable checkout is removed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { REPOSITORY_ROOT, VIEWPORTS } from "../visual-fidelity.mjs";

test("Z20 unchanged gate and independent seeded evidence cover both regions at both sizes", { timeout: 900_000 }, async () => {
  const ids = ["s03.dfz-z20-section.default", "s03.dfz-z20-row-frame.default"];
  const viewports = Object.keys(VIEWPORTS);
  const parent = path.join(REPOSITORY_ROOT, "out", "fidelity");
  await mkdir(parent, { recursive: true });
  const evidence = await mkdtemp(path.join(parent, "z20-"));
  const run = spawnSync("npm", ["run", "fidelity:gate", "--", "--region", ids.join(","),
    "--viewport", viewports.join(","), "--evidence", evidence], {
    cwd: REPOSITORY_ROOT, stdio: "inherit", timeout: 870_000,
  });
  assert.ifError(run.error);
  const raw = await readFile(path.join(evidence, "report.json"), "utf8");
  console.log("Z20 unchanged gate report:", raw);
  const report = JSON.parse(raw);
  assert.equal(report.results.length, ids.length * viewports.length);
  const markdown = ["## Z20 regional fidelity evidence", ""];
  for (const id of ids) for (const viewport of viewports) {
    const matches = report.results.filter((item) => item.region === id && item.viewport === viewport);
    assert.equal(matches.length, 1, id + " " + viewport);
    const result = matches[0];
    assert.equal(result.status, id === "s03.dfz-z20-section.default" ? "locked" : "pending");
    assert.equal(result.selfCheck.pass, true);
    if (!result.app.measured) {
      assert.equal(result.app.captureFailed, true);
      assert.match(result.app.reason, /unknown app state next-project/);
    }
    const independent = JSON.parse(await readFile(path.join(REPOSITORY_ROOT, "out", "df-lift",
      "next-seeded", id + "-" + viewport + ".json"), "utf8"));
    assert.equal(independent.region, id);
    assert.equal(independent.state, "s03.default");
    assert.equal(independent.viewport, viewport);
    assert.ok(Number.isSafeInteger(independent.structure.differenceCount));
    assert.equal(independent.structure.differences.slice(0, 10).length,
      Math.min(10, independent.structure.differenceCount));
    const pixels = independent.pixels;
    assert.ok(pixels.geometryMatch ? Number.isSafeInteger(pixels.changedPixels) : pixels.source && pixels.candidate);
    const pixelSummary = pixels.geometryMatch ? pixels.changedPixels + " differing pixels" :
      "pixel count unavailable (geometry " + JSON.stringify(pixels.source) + " vs " + JSON.stringify(pixels.candidate) + ")";
    markdown.push("### " + id + " — " + viewport,
      "- Unchanged gate: self " + result.selfCheck.summary + "; app " + (result.app.summary ?? result.app.reason),
      "- Independent seeded app: " + pixelSummary + "; " + independent.structure.differenceCount + " structure differences.",
      "- First ten structure differences: " + JSON.stringify(independent.structure.differences.slice(0, 10)), "");
  }
  const summary = markdown.join("\n") + "\n";
  await writeFile(path.join(evidence, "z20-pr-evidence.md"), summary);
  console.log(summary);
  assert.equal(run.status, 0, "unchanged gate must pass");
  assert.equal(report.pass, true);
});
