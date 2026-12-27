import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { join, resolve } from "node:path";
import { URL, fileURLToPath } from "node:url";
import { buildTimezonePlan } from "./test-timezones-plan.mjs";

export const TIMEZONES = ["UTC", "America/New_York", "Pacific/Chatham"];

// Unset runs every zone. Any set value, even an empty one, names exactly one
// zone, which runTimezones checks before running anything.
export const requestedZones = env => env.VERA_TIMEZONE === undefined ? TIMEZONES : [env.VERA_TIMEZONE];

const emptyCounts = () => ({ passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0 });
const integer = value => Number.isSafeInteger(value) && value >= 0;
const requireReport = (condition, message) => {
  if (!condition) throw new Error(message);
};

// Node 24's TAP reporter emits an unindented terminal summary even for nested
// tests. Match result records, not "# Subtest" announcements or diagnostics.
export function parseTap(output, expectedExcluded = []) {
  const summary = output.match(/^# tests (\d+)\r?\n# suites \d+\r?\n# pass (\d+)\r?\n# fail (\d+)\r?\n# cancelled (\d+)\r?\n# skipped (\d+)\r?\n# todo (\d+)\r?\n# duration_ms [\d.]+\s*$/mu);
  requireReport(summary && summary.index + summary[0].length === output.length, "missing or incomplete terminal TAP summary");
  const [total, passed, failed, cancelled, skipped, todo] = summary.slice(1).map(Number);
  requireReport([total, passed, failed, cancelled, skipped, todo].every(integer) &&
    total === passed + failed + cancelled + skipped + todo && passed + failed + cancelled > 0,
  "empty or inconsistent TAP counts");
  const failures = [], problems = [];
  for (const [, status, name, directive] of output.matchAll(/^\s*(not ok|ok) \d+ - (.*?)(?: # (SKIP|TODO)(?: .*)?)?\r?$/gmu)) {
    const decoded = name.replace(/\\#/gu, "#").replace(/\\\\/gu, "\\");
    if (expectedExcluded.includes(decoded) && directive !== "SKIP") problems.push("audited browser case was not excluded: " + decoded);
    if (status === "not ok" && !directive) failures.push(decoded);
  }
  requireReport(failed + cancelled === 0 || failures.length > 0, "TAP reports failures without named results");
  // Node 24 filters --test-skip-pattern matches before emitting TAP. The
  // separate plan inventory lists these omissions; a reported execution is red.
  return { counts: { passed, failed, skipped, todo, cancelled }, failures, problems };
}

export function parseVitest(report, suite, root) {
  requireReport(report && Array.isArray(report.testResults) && typeof report.success === "boolean", "invalid Vitest JSON report");
  const counts = emptyCounts(), failures = [], problems = [];
  const expectedFiles = new Set(suite.files.map(file => resolve(root, file)));
  const reportedFiles = new Set();
  const pattern = suite.expectedTests === undefined ? null : new RegExp(suite.args.at(-1), "u");
  for (const file of report.testResults) {
    requireReport(file && typeof file.name === "string" && Array.isArray(file.assertionResults), "invalid Vitest file result");
    const path = resolve(root, file.name);
    requireReport(expectedFiles.has(path) && !reportedFiles.has(path), "unexpected or duplicate Vitest file: " + file.name);
    reportedFiles.add(path);
    for (const assertion of file.assertionResults) {
      const name = assertion?.fullName;
      requireReport(typeof name === "string" && name.trim(), "unnamed Vitest assertion");
      switch (assertion.status) {
        case "passed": counts.passed++; break;
        case "failed": counts.failed++; failures.push(file.name + " :: " + name); break;
        case "pending":
        case "skipped": counts.skipped++; break;
        case "todo": counts.todo++; break;
        default: throw new Error("unknown Vitest assertion status: " + assertion.status);
      }
      if (pattern && ["passed", "failed"].includes(assertion.status) && !pattern.test(name)) {
        problems.push("unexpected executed mixed test: " + name);
      }
    }
    if (file.status === "failed" && !file.assertionResults.some(assertion => assertion.status === "failed")) {
      failures.push(file.name + " :: file/collection failure" + (file.message ? ": " + file.message : ""));
    }
    if (!["passed", "failed", "skipped", "pending"].includes(file.status)) problems.push("unknown file status: " + file.status);
  }
  for (const file of expectedFiles) {
    if (!reportedFiles.has(file)) problems.push("missing Vitest file: " + file);
  }
  const executed = counts.passed + counts.failed;
  if (!executed) problems.push("empty Vitest execution");
  if (suite.expectedTests !== undefined && executed !== suite.expectedTests) {
    problems.push("mixed selection executed " + executed + "; expected " + suite.expectedTests);
  }
  for (const [field, expected] of Object.entries({
    numPassedTests: counts.passed, numFailedTests: counts.failed,
    numPendingTests: counts.skipped, numTodoTests: counts.todo,
    numTotalTests: executed + counts.skipped + counts.todo,
  })) {
    if (report[field] !== expected) problems.push("inconsistent Vitest " + field + ": " + report[field] + " (expected " + expected + ")");
  }
  if (!report.success && !failures.length) problems.push("Vitest reports success=false without named failures");
  return { counts, failures, problems };
}

function statusProblems(result) {
  const problems = [];
  if (result.error) problems.push("spawn error: " + result.error.message);
  if (result.signal) problems.push("signal " + result.signal);
  if (result.status !== 0) problems.push("exit status " + String(result.status));
  return problems;
}

function zoneEnvironment(env, zone) {
  const child = { ...env, TZ: zone };
  // When the runner's synthetic checks run inside node:test, do not mark
  // independently launched Node test processes as children of that harness.
  delete child.NODE_TEST_CONTEXT;
  // The suites include this runner's own tests; keep the job's choice out of them.
  delete child.VERA_TIMEZONE;
  return child;
}

const zoneProbe = "console.log(JSON.stringify({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, offset: new Date().getTimezoneOffset() }))";

export function runTimezones({ root, plan = buildTimezonePlan(root), env = process.env, spawn = spawnSync, write = console.log, zones = TIMEZONES }) {
  const unknown = zones.filter(zone => !TIMEZONES.includes(zone));
  if (!zones.length || unknown.length) {
    throw new Error("Unknown or empty time zone " + JSON.stringify(unknown) + "; VERA_TIMEZONE must be unset or one of " + TIMEZONES.join(", "));
  }
  if (!plan.suites.length || plan.suites.some(suite => !suite.files.length)) throw new Error("Empty timezone test plan");
  const reportDir = mkdtempSync(join(tmpdir(), "vera-timezones-"));
  const results = [];
  const invoke = (command, args, zone) => spawn(command, args, {
    cwd: root, env: zoneEnvironment(env, zone), encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  try {
    for (const warning of plan.warnings ?? []) write("::warning title=Time zone test inventory::" + warning);
    write("Audited browser exclusions (" + plan.skipped.length + " entries):");
    for (const { file, test, reason } of plan.skipped) write("  SKIP " + file + (test ? " :: " + test : "") + " — " + reason);
    for (const zone of zones) {
      const start = performance.now();
      const zoneResult = { zone, suites: [], probeProblems: [], counts: emptyCounts(), elapsedMs: 0 };
      results.push(zoneResult);
      try {
        const probe = invoke(process.execPath, ["-e", zoneProbe], zone);
        zoneResult.probeProblems.push(...statusProblems(probe));
        const actual = JSON.parse(probe.stdout);
        if (actual.zone !== zone || !Number.isFinite(actual.offset)) throw new Error("unexpected child zone: " + probe.stdout);
        write("\n=== " + zone + " (child offset minutes: " + actual.offset + ") ===");
      } catch (error) {
        zoneResult.probeProblems.push("zone probe: " + error.message);
      }
      for (const [index, suite] of plan.suites.entries()) {
        const started = performance.now();
        const entry = { id: suite.id, counts: emptyCounts(), failures: [], problems: [] };
        zoneResult.suites.push(entry);
        write("[" + zone + "] " + suite.id);
        let child;
        try {
          const reportFile = join(reportDir, results.length + "-" + index + ".json");
          const args = suite.kind === "vitest"
            ? [...suite.args, "--reporter=default", "--reporter=json", "--outputFile.json=" + reportFile]
            : ["--test-reporter=tap", ...suite.args];
          requireReport(["node", "vitest"].includes(suite.kind), "unknown test suite kind");
          child = invoke(suite.command, args, zone);
          entry.problems.push(...statusProblems(child));
          const parsed = suite.kind === "vitest"
            ? parseVitest(JSON.parse(readFileSync(reportFile, "utf8")), suite, root)
            : parseTap(child.stdout, suite.expectedExcluded);
          entry.counts = parsed.counts;
          entry.failures = parsed.failures;
          entry.problems.push(...(parsed.problems ?? []));
        } catch (error) {
          entry.problems.push("report/runner: " + error.message);
        }
        entry.ok = !entry.problems.length && !entry.failures.length && !entry.counts.failed && !entry.counts.cancelled;
        for (const key of Object.keys(zoneResult.counts)) zoneResult.counts[key] += entry.counts[key];
        write("  " + (entry.ok ? "PASS" : "FAIL") + " (" + ((performance.now() - started) / 1000).toFixed(1) + "s)");
        if (!entry.ok) {
          if (child?.stdout) write(child.stdout);
          if (child?.stderr) write(child.stderr);
        }
      }
      zoneResult.elapsedMs = performance.now() - start;
      zoneResult.ok = !zoneResult.probeProblems.length && zoneResult.suites.every(suite => suite.ok);
    }
    write("\nZone | Result | Suites passed/total | Tests passed | Failed | Skipped | Todo | Cancelled | Seconds");
    for (const { zone, ok, suites, counts, elapsedMs } of results) {
      write([zone, ok ? "PASS" : "FAIL", suites.filter(suite => suite.ok).length + "/" + suites.length,
        counts.passed, counts.failed, counts.skipped, counts.todo, counts.cancelled, (elapsedMs / 1000).toFixed(1)].join(" | "));
    }
    write("\nFailures (zone / suite / test or infrastructure error):");
    for (const { zone, probeProblems, suites } of results) {
      for (const problem of probeProblems) write(zone + " / zone probe / " + problem);
      for (const suite of suites) {
        for (const failure of [...suite.failures, ...suite.problems]) write(zone + " / " + suite.id + " / " + failure);
      }
    }
    const ok = results.every(result => result.ok);
    if (ok) write("None");
    return { ok, results };
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = runTimezones({ root: fileURLToPath(new URL("..", import.meta.url)), zones: requestedZones(process.env) }).ok ? 0 : 1;
  } catch (error) {
    console.error("Timezone runner: " + error.message);
    process.exitCode = 1;
  }
}
