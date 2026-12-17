// #1701: opt-in negative controls for the real PGlite History service tests.
// Run only in the managed Linux validation checkout. Mutate a private copy of
// project-documents; resolve immutable schemas, fixtures and dependencies from
// the pinned checkout so neither its tracked files nor another job are changed.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, URL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const baseline = process.argv[2];
assert.match(baseline ?? "", /^[a-f0-9]{40}$/u, "Pass the pinned main baseline SHA");
const packagePath = "packages/project-documents";
const servicePath = packagePath + "/src/service.ts";
const baselineSource = execFileSync("git", ["show", baseline + ":" + servicePath], { cwd: root, encoding: "utf8" });
const scratch = mkdtempSync(path.join(os.tmpdir(), "vera-1701-backend-"));
const pkg = path.join(scratch, packagePath);
const file = path.join(scratch, servicePath);
const summary = "summarizes adjacent verified revisions";
const predecessor = "refuses a missing, nonadjacent or foreign-document lookahead predecessor";
const names = "enriches only requested project actors";

try {
  mkdirSync(path.dirname(pkg), { recursive: true });
  cpSync(path.join(root, packagePath), pkg, { recursive: true, filter: entry => path.basename(entry) !== "node_modules" });
  // The service imports root contracts by a relative path, not only via npm.
  // Keep that path, root fixtures and sibling workspace imports resolvable.
  for (const entry of ["node_modules", "contracts", "tests", "tsconfig.base.json"]) {
    symlinkSync(path.join(root, entry), path.join(scratch, entry));
  }
  for (const entry of readdirSync(path.join(root, "packages"))) {
    if (entry !== "project-documents") symlinkSync(path.join(root, "packages", entry), path.join(scratch, "packages", entry));
  }
  writeFileSync(path.join(scratch, "package.json"), '{"type":"module","private":true}');
  const original = readFileSync(file, "utf8");
  function run(label, pattern, expected) {
    console.log("RUN", label, pattern);
    const result = spawnSync(process.execPath, [path.join(root, "node_modules/vitest/vitest.mjs"),
      "run", "--maxWorkers=1", "test/history.service.test.ts", "-t", pattern],
    { cwd: pkg, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    const output = (result.stdout ?? "") + (result.stderr ?? "");
    console.log(output);
    console.log("EXIT", result.status);
    if (result.error) throw result.error;
    assert.equal(result.status, expected, label);
    if (expected === 1) {
      assert.ok(output.includes(pattern) && /AssertionError|expected .* to /iu.test(output), label + " must fail its named assertion");
      assert.doesNotMatch(output, /Failed Suites|Tests\s+no tests|Cannot find module/u, label + " must execute the regression");
    }
  }
  run("initial candidate", [summary, predecessor, names].join("|"), 0);
  const cases = [
    ["baseline-no-summary", null, null, summary],
    ["missing-predecessor", "(!previous || previous.revision !== row.revision - 1 ||", "(previous && (previous.revision !== row.revision - 1 ||", predecessor],
    ["nonadjacent-predecessor", "previous.revision !== row.revision - 1 ||\n            ", "", predecessor],
    ["foreign-document", "previous.document.id !== row.document.id", "false", predecessor],
    ["lookahead-digest", "const snapshots = result.rows.map(row => verifiedRevision(projectId, row));",
      "const snapshots = result.rows.map((row,index) => index === 0 ? verifiedRevision(projectId, row) : verifiedRevision(projectId, {...row,content_digest:sha256(row.document_json)}));", predecessor],
    ["project-name-scope", "this.historyAuthorNames?.(projectId, ids)", 'this.historyAuthorNames?.("wrong-project", ids)', names],
    ["actor-name-scope", "this.historyAuthorNames?.(projectId, ids)", "this.historyAuthorNames?.(projectId, [])", names],
  ];
  for (const [label, old, replacement, pattern] of cases) {
    let mutant = baselineSource;
    if (old !== null) {
      assert.equal(original.split(old).length, 2, label + " mutation anchor");
      mutant = original.replace(old, replacement);
      if (label === "missing-predecessor") {
        // Close the additional parenthesis in this isolated guard mutation.
        mutant = mutant.replace("previous.document.id !== row.document.id)) throw unavailable();",
          "previous.document.id !== row.document.id))) throw unavailable();");
      }
    }
    try {
      writeFileSync(file, mutant);
      run("MUTANT " + label, pattern, 1);
    } finally {
      writeFileSync(file, original);
    }
    assert.equal(readFileSync(file, "utf8"), original, label + " restored source");
    run("RESTORED " + label, pattern, 0);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
