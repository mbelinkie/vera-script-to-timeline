import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

const root = process.cwd();
const source = "packages/contracts/src/authoring-v2-comments.ts";
const test = "packages/contracts/test/comments-v2.test.ts";
const liveSource = "packages/project-documents/src/comments.ts";
const liveTest = "test/comments-document.test.ts";
// The original phase-1 red fixture is retained verbatim in ticket evidence.
const archivedRed = readFileSync(process.argv[2]);
if (createHash("sha256").update(archivedRed).digest("hex") !==
    "5f68792b53c68c39ad23bccafd014ad9cf3ee9fed4452c86e44b0f36df3f9546") {
  throw new Error("Unexpected archived red fixture");
}
const clean = () => execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim() === "";
if (!root.startsWith("/tmp/") || !clean()) throw new Error("Require clean Linux disposable checkout");
const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
console.log("Mutation acceptance checkout", sha);
const temp = mkdtempSync(join(tmpdir(), "vera-1279-vitest-"));
const saved = readFileSync(source, "utf8"), savedTest = readFileSync(test, "utf8");
const savedLiveSource = readFileSync(liveSource, "utf8");
let count = 0;
function expectFailure(name, title, pattern, assertionLine, workspace = "@vera/contracts", testPath = "test/comments-v2.test.ts") {
  const report = join(temp, "result-" + (++count) + ".json");
  const args = ["run", "test", "--workspace", workspace, "--", testPath,
    "-t", title, "--reporter=json", "--outputFile=" + report];
  console.log(name, "npm", JSON.stringify(args));
  const result = spawnSync("npm", args, { encoding: "utf8", timeout: 180000, env: { ...process.env, CI: "1" } });
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  if (result.error || result.status !== 1) throw new Error(name + " did not exit 1: " + result.error + " " + result.status);
  const json = JSON.parse(readFileSync(report, "utf8"));
  const cases = json.testResults.flatMap(file => file.assertionResults);
  const failed = cases.filter(item => item.status === "failed");
  const failure = failed[0]?.failureMessages.join("\n") ?? "";
  // Vitest's JSON reporter omits the pretty-printed expected/received object
  // diff. Require the assertion message AND exact archived assertion site for
  // the historical deep equality case, not a textual diff it never emits.
  const atAssertion = assertionLine === undefined ||
    failure.includes("/" + testPath + ":" + assertionLine + ":");
  if (json.numFailedTests !== 1 || failed.length !== 1 ||
      !failed[0].fullName.includes(title) || !pattern.test(failure) || !atAssertion) {
    throw new Error(name + " failed for an unexpected reason: " + JSON.stringify(failed));
  }
  console.log("EXPECTED ASSERTION FAILURE", name, failed[0].fullName, failed[0].failureMessages.join("\n"));
}
function mutateMany(name, replacements, title, pattern) {
  let changed = saved;
  for (const [from, to] of replacements) {
    if (changed.split(from).length !== 2) throw new Error("Mutation site not unique: " + name);
    changed = changed.replace(from, to);
  }
  try {
    writeFileSync(source, changed);
    expectFailure(name, title, pattern);
  } finally { writeFileSync(source, saved); }
}
function mutate(name, from, to, title, pattern) {
  mutateMany(name, [[from, to]], title, pattern);
}
function mutateLive(name, from, to, title, pattern) {
  if (savedLiveSource.split(from).length !== 2) throw new Error("Mutation site not unique: " + name);
  try {
    writeFileSync(liveSource, savedLiveSource.replace(from, to));
    expectFailure(name, title, pattern, undefined, "@vera/project-documents", liveTest);
  } finally { writeFileSync(liveSource, savedLiveSource); }
}
let mutationFailed = false;
let mutationFailure;
try {
  // Historical source and red test, held against the same focused fixture and
  // locked candidate dependencies. This is not a full baseline gate.
  try {
    writeFileSync(source, execFileSync("git", ["show", "1fbccab4bb37d9ff8b781ebf6be23ad822673989:" + source]));
    writeFileSync(test, archivedRed);
    expectFailure("pre-implementation source red", "reattaches the original discussion after real Stash restore",
      /AssertionError: expected .* to deeply equal /u, 137);
  } finally { writeFileSync(source, saved); writeFileSync(test, savedTest); }
  const stale = /expected ['"]attached['"] to be ['"]stale['"]/iu;
  mutate("ordered token identity", "!sameAuthoringJsonV2(range.tokens, saved.tokens) ||", "false ||",
    "never reattaches a parked range returned with fresh interior ID", stale);
  mutate("attached-to-Stash provenance", "if (!proof) return saved;", "if (!proof) return attachment(after, saved.anchor) ?? saved;",
    "does not grant a previously stale thread parking proof from a later move", stale);
  mutate("continuous parking", "if (continuous && !active.length && matches(parked)) return saved;",
    "if (!active.length && parked.length) return saved;",
    "loses parking proof on a parked edit even if reverted before the actual restore", /expected[\s\S]*undefined/iu);
  mutate("raw span", "const matches = (owners: NarrationBlockV2[]) => owners.length === 1 &&\n    owners[0]!.id === proof.rowId && exactWordEvidence(owners[0]!, saved)?.raw === proof.raw;",
    "const matches = (owners: NarrationBlockV2[]) => owners.length === 1 && owners[0]!.id === proof.rowId;",
    "never reattaches a parked range returned with raw delimiters", stale);
  mutate("compact-note source provenance",
    'if (thread.attachment.status === "stale" && op.kind === "replace_document" && parked &&\n              op.stashNoteReturnsV1?.includes(parked.rowId)) {\n            const returned = followStashNoteCopy(state.document, document, thread.attachment, op.stashNoteReturnsV1);',
    'if (thread.attachment.status === "stale" && op.kind === "replace_document" && parked) {\n            const returned = followStashNoteCopy(state.document, document, thread.attachment, [parked.rowId]);',
    "reattaches a cut-word comment only to the exact authorized spoken copy of its Stash note", stale);
  // The same raw-evidence invariant is checked on both source and result;
  // exercise the complete invariant rather than leaving a redundant guard.
  mutateMany("compact-note raw span", [
    ["if (!prior || !current || prior.raw !== proof.raw || current.raw !== proof.raw) return null;",
      "if (!prior || !current) return null;"],
    ["copy.text.slice(copy.tokens[startTokenIndex]!.startOffset, copy.tokens[endTokenIndex]!.endOffset) !== proof.raw",
      "false"],
  ], "reattaches a cut-word comment only to the exact authorized spoken copy of its Stash note", stale);
  mutate("legacy replay opt-in", 'op.kind === "replace_document" && op.stashReturnV1 === true',
    'op.kind === "replace_document"', "replays legacy Stash/Restore/manual Reattach", stale);
  mutateLive("pre-Stash live snapshot guard",
    "const matches = !context.live.materialized && context.live.matchesBeforeCurrent\n            ? await context.live.matchesBeforeCurrent(capture, oldDocument.id, oldDocument)\n            : await context.live.matches(capture, oldDocument.id);",
    "const matches = true;",
    "does not park a live comment whose original CRDT selection was already stale before word Stash",
    /to be undefined/iu);
  mutateLive("persisted replacement character identity",
    "capture.liveText?.quote !== pending.raw) capture = null;",
    "capture.liveText?.quote === pending.raw) capture = null;",
    "reattaches a cut word to the fresh spoken row created by the authorized compact-note placement",
    /anchorCapture|to match object|toMatchObject/iu);
} catch (error) {
  mutationFailed = true;
  mutationFailure = error;
} finally {
  writeFileSync(source, saved);
  writeFileSync(test, savedTest);
  writeFileSync(liveSource, savedLiveSource);
  rmSync(temp, { recursive: true, force: true });
}
if (!clean()) throw new Error("Mutation checkout not restored");
if (mutationFailed) throw mutationFailure;
console.log("All expected red assertions observed; restored source and test.");
const green = spawnSync("npm", ["run", "test", "--workspace", "@vera/contracts", "--", "test/comments-v2.test.ts"],
  { stdio: "inherit", timeout: 180000, env: { ...process.env, CI: "1" } });
const greenDocuments = spawnSync("npm", ["run", "test", "--workspace", "@vera/project-documents", "--", liveTest],
  { stdio: "inherit", timeout: 180000, env: { ...process.env, CI: "1" } });
if (green.error || green.status !== 0 || greenDocuments.error || greenDocuments.status !== 0 || !clean()) process.exit(1);
