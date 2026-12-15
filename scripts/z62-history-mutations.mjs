// DF-62 acceptance only: reversible mutations in a clean, owned disposable
// Linux checkout. Not an aggregate gate or a production code path.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.equal(process.platform, "linux");
assert.ok(root.startsWith("/tmp/") && process.getuid() !== 0, "Use the unprivileged managed Linux checkout");
const clean = () => assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim(), "");
clean();
const scratch = mkdtempSync(join(tmpdir(), "vera-z62-mutations-"));
const next = "packages/project-service-host/browser/next/";
const host = "packages/project-service-host/src/";
const data = next + "z62-history-data.js";
const actions = next + "z62-history-actions.js";
const writer = next + "z50-script-writer.js";
const hostTest = "test/next-history.test.ts";
const local = "admits only the exact proofed local restore";
const service = "uses the authorized append-only restore";
const unit = (file, before, after, test, pattern, count = 1) =>
  ({ file, before, after, test: "scripts/df-lift/" + test + ".test.mjs", pattern, count });
const server = (file, before, after, pattern, failure) =>
  ({ file, before, after, test: hostTest, pattern, failure, count: 1 });
const cases = [
  unit(data, "body?.projectId !== projectId || !Array.isArray(body.revisions)", "!Array.isArray(body.revisions)",
    "z62-history", "invalid or inconsistent receipt"),
  unit(data, "item.revision === head.revision && item.digest !== head.digest", "false",
    "z62-history", "invalid or inconsistent receipt"),
  unit(data, "item.documentId !== saved.head.document.id || !nonempty(item.name)", "!nonempty(item.name)",
    "z62-history", "checkpoint projection"),
  unit(data, 'if (!active()) throw Error("Session changed");', 'if (false) throw Error("Session changed");',
    "z62-history", "late list responses", 3),
  unit(actions, '!["producer", "editor"].includes(saved.headerContext.role) || state?.writable !== true', "state?.writable !== true",
    "z62-history-actions", "only acknowledged local writers"),
  unit(actions, 'state.save !== "saved" || state.revision !== revision', "state.revision !== revision",
    "z62-history-actions", "only acknowledged local writers"),
  unit(actions, "receipt.clientMutationId !== attempt.body.clientMutationId ||", "",
    "z62-history-actions", "create posts only the immutable intent"),
  unit(actions, "if (!pending) {\n        const body = checkpointIntent", "if (true) {\n        const body = checkpointIntent",
    "z62-history-actions", "lost response retries"),
  unit(actions, "!!basis && row?.projectId === basis.projectId && row.documentId === basis.documentId", "!!basis && row?.documentId === basis.documentId",
    "z62-history-actions", "restore is exact"),
  unit(actions, "receipt.digest === attempt.checkpoint.sourceDigest &&", "",
    "z62-history-actions", "restore is exact"),
  unit(actions, "JSON.stringify(head.document) === JSON.stringify(detail?.document) &&", "",
    "z62-history-actions", "restore is exact"),
  unit(actions, "origin?.checkpointId === attempt.checkpoint.checkpointId &&\n    origin.sourceRevision === attempt.checkpoint.sourceRevision && origin.sourceDigest === receipt.digest", "true",
    "z62-history-actions", "restore is exact"),
  unit(actions, "const attempt = pending ?? restoreIntent(basis, checkpoint, makeId);", "const attempt = restoreIntent(basis, checkpoint, makeId);",
    "z62-history-actions", "wrong receipt retains writer lock"),
  unit(writer, "queued || saving || dirty || pending || failure) return false;", "saving || dirty || pending || failure) return false;",
    "z50-script-writer", "restore barrier refuses queued"),
  unit(writer, 'if (restoreLock) return Promise.resolve({ ok: false, message: "History restore is pending." });', "",
    "z50-script-writer", "restore barrier refuses queued"),
  // Failed saves retain the pending body; either conjunct refuses admission.
  // Mutate the semantic guard together rather than claim either redundant
  // conjunct alone can be distinguished by a reachable writer state.
  unit(writer, "queued || saving || dirty || pending || failure) return false;", "queued || saving || dirty) return false;",
    "z50-script-writer", "restore refuses an unacknowledged"),
  unit(next + "z50-typing.js", "!composing && !redraws && !!writer?.beginRestore(basis, token)", "!redraws && !!writer?.beginRestore(basis, token)",
    "z50-script-writer", "restore admission refuses IME"),
  unit(next + "z50-typing.js", "!composing && !redraws && !!writer?.beginRestore(basis, token)", "!composing && !!writer?.beginRestore(basis, token)",
    "z50-script-writer", "restore admission refuses IME"),
  server(host + "authoring.ts",
    'if (!trustedAccountBrowser && (startsSession || !matchesProof(request.headers.get("x-vera-session"), browserProof)))',
    'if (!restoreRoute && !trustedAccountBrowser && (startsSession || !matchesProof(request.headers.get("x-vera-session"), browserProof)))',
    local, "local restore requires enrolled proof"),
  server(host + "authoring.ts", 'request.headers.get("sec-fetch-site") !== "same-origin" ||',
    '(!restoreRoute && request.headers.get("sec-fetch-site") !== "same-origin") ||',
    local, "local restore requires same origin"),
  server(host + "authoring.ts", "if (restoreRoute && !trustedAccountBrowser) {",
    "if (false && restoreRoute && !trustedAccountBrowser) {", local, "local restore rejects a browser supplied live basis"),
  server("packages/project-collaboration/src/service.ts",
    'if (stored.rows.length) throw new ProjectDocumentError("version_conflict", 409, { liveHead: "room_exists" });',
    'if (false && stored.rows.length) throw new ProjectDocumentError("version_conflict", 409, { liveHead: "room_exists" });',
    service, "durable room must refuse local restore"),
  server("packages/project-documents/src/api.ts",
    'if (!deps.noLiveRestoreGuard) throw new ProjectDocumentError("service_unavailable", 503, { liveHead: "unavailable" });',
    "if (!deps.noLiveRestoreGuard) return;", service, "collaboration host without durable local guard fails closed"),
  server("packages/project-documents/src/api.ts", "await deps.noLiveRestoreGuard(db, id);",
    "void db; void id;", service, "durable room must refuse local restore"),
  server(host + "serve.ts", "!accessProbe && !restore && collaboration.hasPending(projectId)",
    "!accessProbe && collaboration.hasPending(projectId)", service, "restore cannot flush pending collaboration edits"),
  server(host + "serve.ts", '!localRestore && response.ok && collaboration.isActive(projectId)',
    'response.ok && collaboration.isActive(projectId)', service, "local restore cannot revalidate a live room"),
];

function run(item, report) {
  const result = item.failure
    ? spawnSync("npm", ["run", "test", "--workspace", "@vera/project-service-host", "--", item.test, "-t", item.pattern,
      "--reporter=json", "--outputFile=" + report], { cwd: root, encoding: "utf8" })
    : spawnSync(process.execPath, ["--test", "--test-name-pattern=" + item.pattern, item.test], { cwd: root, encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  console.log(result.stdout, result.stderr);
  return result;
}
try {
  const serverOnly = process.argv.includes("--server-only");
  const unitOnly = process.argv.includes("--unit-only");
  assert.ok(!(serverOnly && unitOnly));
  for (const [index, item] of cases.entries()) {
    if ((serverOnly && !item.failure) || (unitOnly && item.failure)) continue;
    const file = join(root, item.file), original = readFileSync(file, "utf8");
    assert.equal(original.split(item.before).length - 1, item.count, "Exact mutation anchor: " + item.file);
    const report = join(scratch, index + ".json");
    try {
      writeFileSync(file, original.replaceAll(item.before, item.after));
      const red = run(item, report);
      assert.equal(red.status, 1, "Mutation must fail: " + item.file + " " + item.pattern);
      if (item.failure) {
        const failed = JSON.parse(readFileSync(report, "utf8")).testResults
          .flatMap(suite => suite.assertionResults).filter(test => test.status === "failed");
        assert.equal(failed.length, 1);
        assert.ok(failed[0].fullName.includes(item.pattern));
        assert.ok(failed[0].failureMessages.some(message => message.includes(item.failure)), "Expected named guard assertion: " + item.failure);
      } else {
        assert.ok(red.stdout.includes("AssertionError") && red.stdout.includes("failing tests:") &&
          red.stdout.includes(item.pattern), "Not a targeted assertion failure");
      }
      console.log("Z62 DETECTED:", item.file, item.failure ?? item.pattern);
    } finally {
      writeFileSync(file, original);
    }
    clean();
    assert.equal(run(item, report).status, 0, "Restored test must pass: " + item.pattern);
    console.log("Z62 RESTORED:", item.file, item.failure ?? item.pattern);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
  clean();
}
