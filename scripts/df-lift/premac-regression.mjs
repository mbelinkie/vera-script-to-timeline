// One-off acceptance evidence for TL#1579. Run only in the managed Linux
// validation checkout, which has the pinned Git objects and locked dependencies.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";

const root = await realpath(process.cwd());
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
assert.ok(process.platform === "linux" && root.startsWith("/tmp/") && process.getuid() !== 0,
  "Regression evidence requires an unprivileged Linux-local disposable checkout");
assert.equal(git(root, "rev-parse", "--show-toplevel"), root);
assert.equal(git(root, "status", "--porcelain"), "", "Require clean candidate");
const candidate = git(root, "rev-parse", "HEAD");
const objects = git(root, "rev-parse", "--path-format=absolute", "--git-path", "objects");
const main = git(root, "rev-parse", "origin/main");

async function exists(file) {
  try { await lstat(file); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

assert.ok(await exists(path.join(root, "node_modules")), "Require locked installed dependencies");

async function execute(cwd, args) {
  const began = performance.now();
  console.log("SHA", git(cwd, "rev-parse", "HEAD"), "command: npm run premac", ...args);
  const child = spawnSync("npm", ["run", "premac", "--", ...args], { cwd, encoding: "utf8", stdio: "inherit" });
  console.log("EXIT", child.status, "elapsedMs", Math.round(performance.now() - began));
  assert.ok(!child.error && !child.signal, "premac process did not exit normally");
  const report = JSON.parse(await readFile(path.join(cwd, "out/premac/report.json"), "utf8"));
  console.log(JSON.stringify(report, null, 2));
  assert.equal(report.sha, git(cwd, "rev-parse", "HEAD"));
  let log = "";
  for (const browser of report.browser) {
    const output = await readFile(path.join(cwd, browser.log), "utf8");
    log += output;
    console.log("Runner log tail:\n" + output.split("\n").slice(-60).join("\n"));
    if (browser.status === "failed") {
      console.log("Historical interaction diagnostics:\n" + output.split("\n")
        .filter(line => /waitForRequest|Route is already handled|Seed state failure/iu.test(line)).join("\n"));
    }
  }
  return { code: child.status, report, log };
}

// A separate detached Git checkout, retaining the historical dispatcher, seed
// checks and product code. Reuse (not reinstall) the same locked dependencies,
// moving them temporarily so relative workspace symlinks resolve to that tree.
// The managed checkout is exclusively owned by this serial focused command.
async function historical(sha, id, verify) {
  const scratch = await mkdtemp(path.join(path.dirname(root), "premac-history-"));
  const moved = [];
  try {
    git(scratch, "init", "--quiet");
    await writeFile(path.join(scratch, ".git/objects/info/alternates"), objects + "\n");
    git(scratch, "checkout", "--quiet", "--detach", sha);
    git(scratch, "update-ref", "refs/remotes/origin/main", main);
    assert.equal(git(scratch, "rev-parse", "HEAD"), sha);
    for (const lock of ["package-lock.json", "uv.lock"]) {
      assert.deepEqual(await readFile(path.join(scratch, lock)), await readFile(path.join(root, lock)),
        "Historical dependency lock differs: " + lock);
    }
    await copyFile(path.join(root, "scripts/df-lift/premac.mjs"), path.join(scratch, "scripts/df-lift/premac.mjs"));
    const pkgPath = path.join(scratch, "package.json");
    const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
    pkg.scripts.premac = "node scripts/df-lift/premac.mjs";
    await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
    const packages = await readdir(path.join(root, "packages"));
    const dependencies = ["node_modules", ".venv", ...packages.map(name => path.join("packages", name, "node_modules"))];
    for (const relative of dependencies) {
      const from = path.join(root, relative), to = path.join(scratch, relative);
      if (!await exists(from)) continue;
      await mkdir(path.dirname(to), { recursive: true });
      await rename(from, to);
      moved.push([from, to]);
    }
    verify(await execute(scratch, [id]));
  } finally {
    for (const [from, to] of moved.reverse()) await rename(to, from);
    await rm(scratch, { recursive: true, force: true });
  }
}

await historical("540a8b38a17117c388aff153df80b2fe5ad8cda0", "youtube-footage-entry", ({ code, report }) => {
  assert.equal(code, 1);
  assert.equal(report.status, "failed");
  assert.equal(report.steps.length, 1);
  assert.equal(report.steps[0].name, "seed-ownership");
  assert.match(report.steps[0].reason, /owners do not match.*youtube-footage-entry/u);
  assert.equal(report.browser.length, 0);
});

await historical("694744b3452f9b4cb2ba47e4a481b1df088f038a", "z50", ({ code, report, log }) => {
  assert.deepEqual(report.ids, ["z50-typing"]);
  if (code === 0) {
    assert.equal(report.status, "passed");
    assert.deepEqual(report.browser[0].viewports, { "1280x800": "passed", "1024x768": "passed" });
    console.log("Historical z50 browser failure did not reproduce on Linux; both viewports passed.");
  } else {
    assert.equal(code, 1);
    const failed = report.steps.at(-1);
    if (failed.name === "seeded-browser") {
      assert.match(log, /waitForRequest|Route is already handled/iu,
        "Unrelated setup or browser failure is not the historical z50 reproduction");
    } else {
      assert.equal(failed.name, "route-hygiene");
      assert.ok(report.warnings.some(warning => warning.changed && warning.file.includes("z50-typing")),
        "Unrelated route warning is not the historical z50 reproduction");
    }
    console.log("Historical z50 result:", failed.name, failed.reason);
  }
});

// One-region timing and real Linux Chromium pre-work on the exact candidate.
const smoke = await execute(root, ["z35-visual-chrome"]);
assert.equal(smoke.code, 0);
assert.equal(smoke.report.status, "passed");
assert.ok(smoke.report.elapsedMs < 600_000, "One region must complete within ten minutes");
assert.equal(git(root, "rev-parse", "HEAD"), candidate);
assert.equal(git(root, "status", "--porcelain"), "");
