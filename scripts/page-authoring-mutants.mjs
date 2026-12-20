// #1037: run only on the validation worker's disposable, detached Linux checkout.
// Each guard must fail a named assertion, then pass with the exact source restored.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
const clean = () => {
  const result = git("status", "--porcelain");
  return result.status === 0 && result.stdout.trim() === "";
};
if (process.platform !== "linux" || !realpathSync(".").startsWith("/tmp/vera-validation-managed-") ||
    git("symbolic-ref", "-q", "HEAD").status !== 1 || !clean()) {
  throw new Error("Requires the clean detached managed Linux checkout");
}
const capture = "requires a target-matched use decision before selecting review output";
const document = "CAS switches one Page, preserves historical/sibling pins, rejects bypass, and replays after a lost response";
const legacyRows = [
  ["authorization", "project-authorization", "service.ts",
    "await this.check(db, projectId, principal, action, sessionId, true);",
    "", "page-authoring.test.ts", document, "project-documents"],
  ["warning", "public-page-capture", "authoring-capture.ts",
    'if (!input.acknowledgeWarnings) throw new CaptureServiceError("revision_requires_review", "Capture warnings must be acknowledged.");',
    "", "commit.test.ts", capture],
  ["use-reference", "public-page-capture", "service.ts",
    "AND context_occurrence_id = $5 AND decision = 'preview_acknowledged'",
    "AND $5::uuid IS NOT NULL AND decision = 'preview_acknowledged'", "commit.test.ts", capture],
  ["selection-cas", "public-page-capture", "service.ts",
    "if ((previous?.selection_id ?? null) !== request.expectedPreviousSelectionId) {",
    "if (false) {", "commit.test.ts", capture],
  ["generic-write", "project-documents", "service.ts",
    "if (!verifiedPageCommand) assertPageWrites(previousDocument, next.document);",
    "", "page-authoring.test.ts", document],
  ["document-cas", "project-documents", "service.ts",
    "if (int(current.revision) !== expected || current.content_digest !== input.expectedDigest) throw conflict();",
    "if (int(current.revision) !== expected) throw conflict();", "page-authoring.test.ts", document],
  ["idempotency", "project-documents", "service.ts",
    "if (prior.rows[0].request_digest !== this.pageRequestDigest(projectId, input)) throw reused();",
    "", "page-authoring.test.ts", document],
  ["atomicity", "project-documents", "service.ts",
    "if (restore) {\n      await db.query(",
    'if (verifiedPageCommand) { await db.query("COMMIT"); await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE"); }\n    if (restore) {\n      await db.query(',
    "page-authoring.test.ts", document],
];
// #1835: isolate capture-response checks from the older write-path mutants.
// Each row names the exact test that must fail; the harness restores source
// and reruns that test before making another mutation.
const responseRow = (id, from, to, name) =>
  [id, "project-documents", "page-authoring.ts", from, to, "page-authoring.test.ts", name];
const entry = "    checkBasis(head, input);\n    const target = pageOccurrence(head.document, input.occurrenceId);";
const responseRows = [
  ...["acquire", "preview"].map(kind => responseRow(`over-strict-${kind}`,
    "    checkCaptureTarget(head, target, after);", "    checkBasis(after, input);",
    `returns the held Page ${kind} response after an unrelated narration save`)),
  responseRow("entry-revision", entry,
    "    if (head.digest !== input.expectedDigest) throw stale();\n    const target = pageOccurrence(head.document, input.occurrenceId);",
    "refuses a stale initial Page revision without invoking the capture port"),
  responseRow("entry-digest", entry,
    "    if (head.revision !== input.expectedRevision) throw stale();\n    const target = pageOccurrence(head.document, input.occurrenceId);",
    "refuses a stale initial Page digest without invoking the capture port"),
  ...["changed source", "changed owner timing", "moved"].map(change => responseRow(`owner-${change.replaceAll(" ", "-")}`,
    "  if (!isDeepStrictEqual(target.owners, current.owners)) throw stale();", "  void current;",
    `refuses a held Page response when the target is ${change}`)),
  responseRow("active-target", "  const current = pageOccurrence(after.document, target.payload.payloadId);",
    "  const current = (() => { try { return pageOccurrence(after.document, target.payload.payloadId); } catch { return target; } })();",
    "refuses a held Page response when the target is deleted"),
  ...[
    ["view project", "before.projectId !== after.projectId || "],
    ["document id", "before.document.id !== after.document.id ||\n      "],
    ["document project", "||\n      before.document.projectId !== after.document.projectId"],
  ].map(([field, from]) => responseRow(`identity-${field.replaceAll(" ", "-")}`, from, "",
    `refuses a held Page response with different ${field} identity`)),
  ...["membership", "write session"].map(field => responseRow(`reauthorize-${field.replaceAll(" ", "-")}`,
    "    const after = await this.documents.getEditableResearchChoiceDocument(projectId, principal, input.writeSessionId);",
    "    const after = await this.documents.getDocument(projectId, principal);",
    `refuses a held Page preview after revoking ${field}`)),
];
const rows = process.argv.includes("--capture-response") ? responseRows : legacyRows;
const scratch = mkdtempSync(join(tmpdir(), "page-authoring-mutants-"));
function run(pkg, file, name) {
  const report = join(scratch, "report.json");
  rmSync(report, { force: true });
  const result = spawnSync("npm", ["test", "-w", "@vera/" + pkg, "--", "test/" + file,
    "-t", name, "--reporter=json", "--outputFile", report], { stdio: "inherit" });
  const tests = JSON.parse(readFileSync(report, "utf8")).testResults.flatMap(s => s.assertionResults ?? []);
  const named = tests.find(t => t.title === name);
  if (!named || result.signal || result.error) throw new Error("No terminal named test: " + name);
  return { code: result.status, named };
}
function isAssertionKill(id, message) {
  if (id === "over-strict-acquire" || id === "over-strict-preview") {
    // The positive tests must reach .resolves and reject specifically because
    // restoring the old post-await CAS rejects an unrelated saved edit.
    return /^Error: promise rejected "ProjectDocumentError: version_conflict[^\n]*" instead of resolving\n/.test(message) &&
      /\bat _Assertion\.__VITEST_RESOLVES__\b/.test(message);
  }
  return /AssertionError|promise resolved .*instead of rejecting|expected .* to (?:be|equal|match)/is.test(message);
}
let failed = false;
try {
  for (const [id, pkg, src, from, to, file, name, testPkg = pkg] of rows) {
    const path = join("packages", pkg, "src", src);
    const original = readFileSync(path, "utf8");
    if (original.split(from).length !== 2) throw new Error("Nonunique mutation: " + id);
    const baseline = run(testPkg, file, name);
    if (baseline.code !== 0 || baseline.named.status !== "passed") throw new Error("Baseline failed: " + id);
    try {
      writeFileSync(path, original.replace(from, () => to));
      const mutated = run(testPkg, file, name);
      const assertion = mutated.named.failureMessages?.some(message => isAssertionKill(id, message));
      const killed = mutated.code !== 0 && mutated.named.status === "failed" && assertion;
      console.log(id, killed ? "KILLED" : "NOT KILLED", mutated.named.failureMessages ?? []);
      if (!killed) failed = true;
    } finally {
      writeFileSync(path, original);
    }
    if (!clean()) throw new Error("Restore left dirty checkout: " + id);
    const restored = run(testPkg, file, name);
    if (restored.code !== 0 || restored.named.status !== "passed") throw new Error("Restored test failed: " + id);
    console.log("RESTORED", id);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
  if (!clean()) { console.error("Mutation check left dirty checkout"); failed = true; }
}
if (failed) process.exitCode = 1;
