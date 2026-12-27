// #1700: ticket-scoped proof for the pending long-failed header, not a lock.
// The managed worker runs the actual gate before report mode and the real
// computed browser test before mutants mode. Neither mode modifies the candidate.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const id = "s03.dfz-z10.header-row1.long-sync-failed";
const viewports = ["1280x800", "1024x768"];
const next = "packages/project-service-host/browser/next";
const regression = "scripts/df-lift/z10-header-failed-color.test.mjs";
const testName = "Z10 failed dot is red in the enrolled synthetic capture at both sizes";

function report(evidence) {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
  assert.equal(head.status, 0);
  const sha = head.stdout.trim();
  const result = JSON.parse(readFileSync(path.join(evidence, "report.json"), "utf8"));
  assert.equal(result.pass, true);
  assert.equal(result.results.length, viewports.length);
  const lines = ["# #1590 remaining differences — #1700", "",
    "Candidate " + sha + "; " + id + " remains pending.",
    "No visual inspection or exception approval is claimed. Inspect retained design/app/diff PNGs before any lock."];
  for (const viewport of viewports) {
    const matches = result.results.filter(r => r.region === id && r.viewport === viewport);
    assert.equal(matches.length, 1, viewport);
    const r = matches[0];
    assert.equal(r.status, "pending");
    assert.equal(r.selfCheck.pass, true);
    assert.equal(r.app.measured, true);
    assert.notEqual(r.app.captureFailed, true);
    for (const name of ["design.png", "app.png", "app-diff.png"]) {
      assert.ok(statSync(path.join(evidence, viewport, id, name)).size > 0, viewport + " " + name);
    }
    lines.push("", "## " + viewport, "Design self-check: " + r.selfCheck.summary,
      "App: " + r.app.summary, "Applied exceptions: " + JSON.stringify(r.app.exceptionsApplied),
      "Pixel metrics: " + JSON.stringify(r.app.pixels), "Structure: " + JSON.stringify(r.app.structure));
  }
  const note = lines.join("\n") + "\n";
  writeFileSync(path.join(evidence, "remaining-differences-1590.md"), note);
  console.log(note);
}

function mutants() {
  const scratch = mkdtempSync(path.join(tmpdir(), "vera-1700-computed-"));
  try {
    for (const p of ["scripts", next, "package.json", "packages/project-service-host/package.json", "design/fidelity"]) {
      const dest = path.join(scratch, p);
      mkdirSync(path.dirname(dest), { recursive: true });
      cpSync(p, dest, { recursive: true });
    }
    symlinkSync(path.resolve("node_modules"), path.join(scratch, "node_modules"), "dir");
    const cases = [
      ["failed-color", next + "/z10-header.js",
        'root.querySelector("[data-sync]").parentNode.setAttribute("data-save-tone", "failed");',
        'root.querySelector("[data-sync]").parentNode.setAttribute("data-save-tone", "saved");',
        "explicit failed dot"],
      ["missing-retry", "scripts/df-lift/z10-header.measure-state.mjs",
        'retry: state === "long-sync-failed"', "retry: false", "0 !== 1"],
    ];
    const run = () => {
      const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", regression],
        { cwd: scratch, encoding: "utf8", timeout: 180_000, maxBuffer: 8 * 1024 * 1024 });
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      const out = result.stdout + "\n" + result.stderr;
      console.log(out);
      return { status: result.status, out };
    };
    for (const [name, file, before, after, expected] of cases) {
      const dest = path.join(scratch, file);
      const original = readFileSync(dest, "utf8");
      assert.equal(original.split(before).length, 2, name + " nonunique mutation");
      try {
        writeFileSync(dest, original.replace(before, () => after));
        console.log(name + " MUTANT");
        const red = run();
        assert.equal(red.status, 1);
        assert.ok(red.out.includes("not ok 1 - " + testName), name + " missing named red");
        assert.match(red.out, /ERR_ASSERTION/);
        assert.ok(red.out.includes(expected), name + " failed for wrong reason");
      } finally {
        writeFileSync(dest, original);
      }
      console.log(name + " RESTORED");
      const restored = run();
      assert.equal(restored.status, 0);
      assert.ok(restored.out.includes("ok 1 - " + testName), name + " missing named green");
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const [mode, evidence] = process.argv.slice(2);
if (mode === "report" && evidence) report(evidence);
else if (mode === "mutants" && !evidence) mutants();
else throw Error("Usage: z10-failed-capture-proof.mjs report <evidence-dir> | mutants");
