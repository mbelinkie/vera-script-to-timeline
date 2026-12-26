// Opt-in #2190 acceptance and guard mutations, run only in a managed validation slot.
// All edits and real PostgreSQL fixtures live in disposable Linux-local storage.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const sha = git(root, "rev-parse", "HEAD");
const baseline = "9d2587eb2"; // Tests-first commit, with unchanged pre-fix operator code.
const scratch = mkdtempSync(join(tmpdir(), "vera-2190-verify-"));
const repo = join(scratch, "repo");
const script = join(repo, "scripts/stt-qa-ops.mjs");
const test = "packages/project-service-host/test/qa-restore-regression.mjs";
const run = (label, file, expected, assertions) => {
  console.log(`\n${label} at ${git(repo, "rev-parse", "HEAD")}`);
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", file], {
    cwd: repo, encoding: "utf8", timeout: 180_000,
  });
  const output = result.stdout + result.stderr;
  console.log(output);
  assert.equal(result.error, undefined);
  assert.equal(result.status, expected, label);
  for (const pattern of assertions) assert.match(output, pattern, label);
};
const mutate = (original, label, change, assertions) => {
  const modified = change(original);
  assert.notEqual(modified, original, `${label} must actually change the operator`);
  writeFileSync(script, modified);
  try { run(label, test, 1, assertions); }
  finally { writeFileSync(script, original); }
};
try {
  git(root, "clone", "--shared", "--no-checkout", "--quiet", root, repo);
  git(repo, "sparse-checkout", "set", "--no-cone", "/package.json", "/scripts/stt-qa-ops.mjs",
    "/scripts/stt-qa-restore-regression.test.mjs", "/packages/*/migrations/*.sql",
    "/packages/project-service-host/test/disposable-postgres.ts", `/${test}`,
    "/packages/project-service-host/src/history-size-limits.ts");
  git(repo, "checkout", "--detach", "--quiet", baseline);
  const combined = /cross-collation restore and rollback must both succeed/u;
  const populated = /remainingTables: '[1-9][0-9]*'/u;
  run("baseline must reproduce both defects", "scripts/stt-qa-restore-regression.test.mjs", 1,
    [combined, /crossCollationExit: 1/u, populated]);
  git(repo, "checkout", "--detach", "--quiet", sha);
  run("candidate must pass on real PostgreSQL", test, 0, [/# pass 1/u, /# skipped 0/u]);
  const original = readFileSync(script, "utf8");
  mutate(original, "remove bytewise ordering", (source) => source.replaceAll(' COLLATE \\"C\\"', "").replaceAll(' COLLATE "C"', ""),
    [combined, /crossCollationExit: 1/u]);
  mutate(original, "disable inventory equality refusal", (source) => source.replace(
    '      refuse(JSON.stringify(actual) !== JSON.stringify(manifest.inventory));',
    '      // Deliberately disabled for the mutation test.'), [/0 !== 1/u]);
  mutate(original, "commit before verification", (source) => source.replace('    await execute("COMMIT");\n', "").replace(
    '    try {\n      const actual = await inventory(db, session);',
    '    await execute("COMMIT");\n    try {\n      const actual = await inventory(db, session);'), [combined, populated]);
  assert.equal(git(repo, "status", "--porcelain"), "");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
