import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

const root = process.cwd();
const source = "packages/contracts/src/authoring-v2-comments.ts";
const test = "packages/contracts/test/comments-v2.test.ts";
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
let count = 0;
function expectFailure(name, title, pattern, assertionLine) {
  const report = join(temp, "result-" + (++count) + ".json");
  const args = ["run", "test", "--workspace", "@vera/contracts", "--", "test/comments-v2.test.ts",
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
    failure.includes("/" + test + ":" + assertionLine + ":");
  if (json.numFailedTests !== 1 || failed.length !== 1 ||
      !failed[0].fullName.includes(title) || !pattern.test(failure) || !atAssertion) {
    throw new Error(name + " failed for an unexpected reason: " + JSON.stringify(failed));
  }
  console.log("EXPECTED ASSERTION FAILURE", name, failed[0].fullName, failed[0].failureMessages.join("\n"));
}
function mutate(name, from, to, title, pattern) {
  if (saved.split(from).length !== 2) throw new Error("Mutation site not unique: " + name);
  try {
    writeFileSync(source, saved.replace(from, to));
    expectFailure(name, title, pattern);
  } finally { writeFileSync(source, saved); }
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
  mutate("raw span", "exactWordEvidence(owners[0]!, saved)?.raw === proof.raw",
    "exactWordEvidence(owners[0]!, saved) !== null",
    "never reattaches a parked range returned with raw delimiters", stale);
  mutate("legacy replay opt-in", 'op.kind === "replace_document" && op.stashReturnV1 === true',
    'op.kind === "replace_document"', "replays legacy Stash/Restore/manual Reattach", stale);
} catch (error) {
  mutationFailed = true;
  mutationFailure = error;
} finally {
  writeFileSync(source, saved);
  writeFileSync(test, savedTest);
  rmSync(temp, { recursive: true, force: true });
}
if (!clean()) throw new Error("Mutation checkout not restored");
if (mutationFailed) throw mutationFailure;
console.log("All expected red assertions observed; restored source and test.");
const green = spawnSync("npm", ["run", "test", "--workspace", "@vera/contracts", "--", "test/comments-v2.test.ts"],
  { stdio: "inherit", timeout: 180000, env: { ...process.env, CI: "1" } });
if (green.error || green.status !== 0 || !clean()) process.exit(1);
