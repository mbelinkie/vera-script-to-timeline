// Run only in the clean, disposable checkout owned by the validation worker.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = join(root, "src/page-revision.ts");
const manifest = JSON.parse(readFileSync(join(root, "test/page-revision-mutants.json"), "utf8"));
const require = createRequire(import.meta.url);
const vitest = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
const files = readdirSync(join(root, "test"))
  .filter((file) => /^page-revision.*\.test\.ts$/u.test(file)).sort().map((file) => "test/" + file);
const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
function clean() {
  const status = git("status", "--porcelain");
  return status.status === 0 && status.stdout.trim() === "" &&
    git("diff", "--quiet").status === 0 && git("diff", "--cached", "--quiet").status === 0;
}
if (!clean()) throw new Error("Mutation gate requires a clean checkout; refusing to alter source.");
if (!Array.isArray(manifest) || manifest.length < 1 || manifest.length >= 40 ||
    new Set(manifest.map((m) => m.id)).size !== manifest.length) throw new Error("Invalid mutant manifest size or duplicate ID.");
const original = readFileSync(source, "utf8");
const scratch = mkdtempSync(join(tmpdir(), "vera-page-mutants-"));
let child;
let interrupted;
let changed = false;
function restore() {
  if (changed) {
    writeFileSync(source, original);
    changed = false;
  }
}
function interrupt(signal) {
  interrupted = signal;
  child?.kill(signal);
  restore();
}
const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
const handlers = signals.map((signal) => () => interrupt(signal));
signals.forEach((signal, i) => process.on(signal, handlers[i]));

async function run(args) {
  return await new Promise((resolve, reject) => {
    child = spawn(process.execPath, [vitest, "run", ...args], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  }).finally(() => { child = undefined; });
}

const rows = [];
let failed = false;
try {
  for (const m of manifest) {
    if (interrupted) break;
    const { id, guard, find, replace, killedBy } = m;
    if (typeof id !== "string" || typeof guard !== "string" || typeof find !== "string" || !find ||
        typeof replace !== "string" || find === replace || !Array.isArray(killedBy) || !killedBy.length ||
        !killedBy.every((name) => typeof name === "string" && name.length > 0) ||
        original.split(find).length !== 2) {
      rows.push({ id, result: "survived (invalid or non-unique find)", killingTests: "" });
      failed = true;
      continue;
    }
    const report = join(scratch, "result.json");
    rmSync(report, { force: true });
    try {
      changed = true;
      writeFileSync(source, original.replace(find, () => replace));
      // The typed conformance case is expensive; its own mutant must still exercise it.
      const typed = /S-2\b|typed[- ]conformance/iu;
      const filter = killedBy.some((name) => typed.test(name)) ? [] :
        ["--testNamePattern", "^(?!.*(?:S-2\\b|[Tt]yped[- ]conformance)).*$"];
      const { code, signal } = await run([...files, ...filter, "--reporter=json", "--outputFile", report]);
      if (interrupted) break;
      let failures = [];
      try {
        const result = JSON.parse(readFileSync(report, "utf8"));
        failures = result.testResults.flatMap((suite) => suite.assertionResults ?? [])
          .filter((test) => test.status === "failed");
      } catch (error) {
        console.error(id + ": no usable Vitest JSON report:", error.message);
      }
      const named = failures.filter((test) => killedBy.some((prefix) => test.title?.startsWith(prefix)));
      const killed = typeof code === "number" && code !== 0 && !signal && named.length > 0;
      rows.push({ id, result: killed ? "killed" : "survived", killingTests: named.map((test) => test.fullName ?? test.title).join("; "),
        otherFailures: failures.filter((test) => !named.includes(test)).map((test) => test.fullName ?? test.title).join("; ") });
      if (!killed) failed = true;
    } finally {
      restore();
    }
  }
} finally {
  restore();
  signals.forEach((signal, i) => process.off(signal, handlers[i]));
  rmSync(scratch, { recursive: true, force: true });
  console.table(rows);
  if (!clean()) {
    console.error("Mutation gate left a dirty checkout.");
    failed = true;
  }
}
if (interrupted || failed) process.exitCode = 1;
