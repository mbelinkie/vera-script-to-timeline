// Explicit #1316 mutation acceptance. Run only in a disposable, pinned Linux checkout
// with locked dependencies already installed; never as part of a normal product run.
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";

const root = process.cwd();
const planOnly = process.argv.includes("--plan");
const rel = relative(tmpdir(), root);
if (!planOnly && (process.platform !== "linux" || !rel || rel.startsWith("..") || isAbsolute(rel))) {
  throw new Error("Mutation acceptance requires a disposable checkout under the temp directory");
}
function git(...args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}
function clean() {
  if (git("status", "--porcelain") !== "") throw new Error("Checkout must be clean");
}
const model = "packages/project-documents/src/model.ts";
const record = "docs/verification/video-formats/qualified-formats.json";
const inputs = "python/vera_timeline_agent/build_submission_inputs.py";
const status = "packages/project-builds/src/status.ts";
const submission = "packages/project-builds/src/submission.ts";
const ts = (workspace, file, name) =>
  ["npm", "run", "test", "--workspace", "@vera/" + workspace, "--", file, "-t", name];
const py = (name) => ["uv", "run", "--frozen", "pytest", "-q", "tests/test_issue507_inputs.py", "-k", name];
const history = ts("project-builds", "test/submission.test.ts", "keeps each build's frozen video format");
const parity = ts("project-documents", "test/model.test.ts", "matches the selectable formats exactly");
const write = ts("project-documents", "test/model.test.ts", "keeps the historical default fixed");
const mismatch = py("test_frozen_format_mismatch");
const qualified = py("test_matching_unqualified_format_refused");
const cases = [
  ["TS write qualifier", model, [["if (qualify && settings.videoFormat &&", "if (false && qualify && settings.videoFormat &&"]], write, /AssertionError/],
  ["TS evidence parity", record, [['"status":"passed"', '"status":"failed"']], parity, /AssertionError/],
  ["TS evidence path", record, [["docs/verification/issue-209/STUDIO_SMOKE.md", "docs/verification/issue-209/absent-evidence.md"]], parity, /ENOENT/],
  ["Python qualification", inputs, [["if _format_key(fmt) not in _qualified_video_formats():", "if False:"]], qualified, /DID NOT RAISE/],
  ...["frameRate", "width", "height", "audioSampleRate"].map(field => [
    "Python equality " + field, inputs,
    [["for key, value in want.items()", 'for key, value in want.items() if key != "' + field + '"']],
    mismatch, /DID NOT RAISE/,
  ]),
  ["Frozen history projection", status, [
    ["const appliedSettings = (() => {", "const appliedSettings = await (async () => {"],
    ["JSON.parse(frozen.row.settings_json)", 'JSON.parse((await db.query<{ settings_json: string }>("SELECT settings_json FROM stt_project_settings WHERE project_id=$1", [projectId])).rows[0]!.settings_json)'],
  ], history, /AssertionError/],
  ["Stale settings guard", submission, [[
    "head.content_digest === row.document_digest &&\n    safeNumber(settings.settings_revision) === safeNumber(row.settings_revision) &&\n    settings.content_digest === row.settings_digest;",
    "head.content_digest === row.document_digest;",
  ]], history, /AssertionError/],
];
function mutated(source, changes) {
  for (const [before, after] of changes) {
    if (source.split(before).length !== 2) throw new Error("Mutation target must occur exactly once: " + before);
    source = source.replace(before, after);
  }
  return source;
}
function run(command, expectFailure = null) {
  console.log("COMMAND", JSON.stringify(command));
  const result = spawnSync(command[0], command.slice(1), {
    encoding: "utf8", maxBuffer: 16 * 1024 * 1024, env: { ...process.env, CI: "1" },
  });
  const output = (result.stdout ?? "") + (result.stderr ?? "");
  console.log(output);
  console.log("EXIT", result.status);
  if (result.error || result.signal) throw new Error("Test did not exit normally");
  if (expectFailure) {
    if (result.status !== 1 || !expectFailure.test(output)) {
      throw new Error("Expected assertion/refusal failure was not demonstrated");
    }
  } else if (result.status !== 0) {
    throw new Error("Unmutated tests did not pass");
  }
}
clean();
for (const [name, file, changes] of cases) {
  mutated(readFileSync(resolve(root, file), "utf8"), changes);
  console.log("Mutation target verified:", name);
}
if (planOnly) process.exit(0);
const commands = [...new Map(cases.map(row => [JSON.stringify(row[3]), row[3]])).values()];
for (const command of commands) run(command);
for (const [name, file, changes, command, failure] of cases) {
  const path = resolve(root, file);
  const original = readFileSync(path, "utf8");
  console.log("MUTANT", name);
  try {
    writeFileSync(path, mutated(original, changes));
    run(command, failure);
  } finally {
    writeFileSync(path, original);
  }
  clean();
  console.log("DETECTED AND RESTORED", name);
}
for (const command of commands) run(command);
clean();
console.log("All video format mutations detected; restored checks passed.");
