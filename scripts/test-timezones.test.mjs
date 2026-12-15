import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { URL, fileURLToPath } from "node:url";
import { test } from "node:test";
import { buildTimezonePlan } from "./test-timezones-plan.mjs";
import { parseTap, parseVitest, runTimezones, TIMEZONES } from "./test-timezones.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const summary = ({ passed = 1, failed = 0, skipped = 0, cancelled = 0, todo = 0 } = {}) =>
  "# tests " + (passed + failed + skipped + cancelled + todo) + "\n# suites 0\n# pass " + passed +
  "\n# fail " + failed + "\n# cancelled " + cancelled + "\n# skipped " + skipped + "\n# todo " + todo + "\n# duration_ms 1.25\n";
const tap = "TAP version 13\nok 1 - pure\n1..1\n" + summary();
const nodeSuite = id => ({ id, kind: "node", command: process.execPath, args: ["--test", id + ".test.mjs"], files: [id + ".test.mjs"] });
const vitestSuite = { id: "mixed", kind: "vitest", command: "npm",
  args: ["run", "test", "-w", "synthetic", "--", "mixed.test.ts", "--testNamePattern", "^pure case$"],
  files: ["mixed.test.ts"], expectedTests: 1 };

function vitestReport(assertions, overrides = {}) {
  const counts = status => assertions.filter(a => a.status === status).length;
  return {
    success: !counts("failed"), numTotalTests: assertions.length, numPassedTests: counts("passed"),
    numFailedTests: counts("failed"), numPendingTests: counts("skipped") + counts("pending"),
    numTodoTests: counts("todo"),
    testResults: [{ name: join(root, vitestSuite.files[0]), status: counts("failed") ? "failed" : "passed", assertionResults: assertions }],
    ...overrides,
  };
}

test("TAP counts actual pass/fail/skip/todo, names nested red tests and detects execution of audited exclusions", () => {
  const output = "TAP version 13\n    not ok 1 - nested red\nnot ok 1 - parent\nok 2 - browser # SKIP\nnot ok 3 - someday # TODO\n" +
    summary({ passed: 0, failed: 2, skipped: 1, todo: 1 });
  const parsed = parseTap(output, ["browser"]);
  assert.deepEqual(parsed.counts, { passed: 0, failed: 2, skipped: 1, todo: 1, cancelled: 0 });
  assert.deepEqual(parsed.failures, ["nested red", "parent"]);
  assert.deepEqual(parsed.problems, []);
  assert.match(parseTap(output, ["nested red"]).problems[0], /audited browser case was not excluded/u);
  assert.deepEqual(parseTap(tap, ["filtered out"]).problems, []);
  assert.throws(() => parseTap("ok 1 - incomplete"), /terminal TAP/u);
  assert.throws(() => parseTap(summary({ passed: 0 })), /empty/u);
  assert.throws(() => parseTap(summary({ passed: 0, skipped: 1 })), /empty/u);
  assert.throws(() => parseTap(summary({ failed: 1 })), /without named/u);
});

test("Vitest JSON verifies actual names, files, selected count and failures instead of treating skips as passes", () => {
  const assertions = [{ fullName: "pure case", status: "passed" }, { fullName: "browser", status: "skipped" }];
  const parsed = parseVitest(vitestReport(assertions), vitestSuite, root);
  assert.deepEqual(parsed.counts, { passed: 1, failed: 0, skipped: 1, todo: 0, cancelled: 0 });
  assert.deepEqual(parsed.problems, []);
  const failed = parseVitest(vitestReport([{ fullName: "pure case", status: "failed" }]), vitestSuite, root);
  assert.match(failed.failures[0], /mixed\.test\.ts :: pure case/u);
  assert.deepEqual(failed.problems, []);
  assert.match(parseVitest(vitestReport([{ fullName: "browser", status: "passed" }]), vitestSuite, root).problems.join(), /unexpected executed mixed test/u);
  assert.match(parseVitest(vitestReport([]), vitestSuite, root).problems.join(), /empty Vitest execution.*expected 1/u);
  assert.match(parseVitest(vitestReport(assertions, { testResults: [] }), vitestSuite, root).problems.join(), /missing Vitest file/u);
  assert.match(parseVitest(vitestReport(assertions, { numPassedTests: 9 }), vitestSuite, root).problems.join(), /inconsistent Vitest numPassedTests/u);
  const wrong = vitestReport(assertions);
  wrong.testResults[0].name = join(root, "unexpected-browser.test.ts");
  assert.throws(() => parseVitest(wrong, vitestSuite, root), /unexpected or duplicate Vitest file/u);
  assert.throws(() => parseVitest({}, vitestSuite, root), /invalid Vitest JSON/u);
  const collection = vitestReport([], { success: false });
  collection.testResults[0].status = "failed";
  collection.testResults[0].message = "setup failed";
  assert.match(parseVitest(collection, vitestSuite, root).failures[0], /file\/collection failure: setup failed/u);
});

test("all zones and later suites run despite bad exits, signal, missing or malformed reports, wrong probe and named red", () => {
  const env = { TZ: "parent", VERA_SENTINEL: "preserve", NODE_TEST_CONTEXT: "child-v8" };
  const calls = [], lines = [], reportPaths = [];
  const plan = { skipped: [{ file: "browser.test.ts", test: "real browser", reason: "Chromium" }],
    suites: [nodeSuite("red"), nodeSuite("signal"), nodeSuite("absent"), vitestSuite, nodeSuite("later")] };
  const result = runTimezones({ root, plan, env, write: line => lines.push(line), spawn: (command, args, options) => {
    assert.equal(options.env.VERA_SENTINEL, "preserve");
    assert.equal(options.env.NODE_TEST_CONTEXT, undefined);
    assert.notEqual(options.env, env);
    assert.equal(options.cwd, root);
    const zone = options.env.TZ;
    if (args[0] === "-e") return { status: 0, stdout: JSON.stringify({ zone: zone === "UTC" ? "wrong" : zone, offset: 0 }) };
    const id = args.includes("--reporter=json") ? "mixed" : args.at(-1).split(".")[0];
    calls.push([zone, id]);
    if (id === "red" && zone === "America/New_York") return { status: 1, stdout: "not ok 1 - calendar rollover\n" + summary({ passed: 0, failed: 1 }) };
    if (id === "signal" && zone === "UTC") return { status: null, signal: "SIGTERM", stdout: tap };
    if (id === "absent" && zone === "Pacific/Chatham") return { status: 0, stdout: "" };
    if (id === "mixed") {
      assert.equal(command, "npm");
      const path = args.find(arg => arg.startsWith("--outputFile.json=")).split("=")[1];
      reportPaths.push(path);
      if (zone === "UTC") writeFileSync(path, "{broken");
      else if (zone === "Pacific/Chatham") writeFileSync(path, JSON.stringify(vitestReport([{ fullName: "pure case", status: "failed" }])));
      // Eastern deliberately produces no report at all.
      return { status: 0, stdout: "" };
    }
    return { status: 0, stdout: tap };
  } });
  assert.deepEqual(calls, TIMEZONES.flatMap(zone => plan.suites.map(suite => [zone, suite.id])));
  assert.deepEqual(env, { TZ: "parent", VERA_SENTINEL: "preserve", NODE_TEST_CONTEXT: "child-v8" });
  assert.equal(new Set(reportPaths).size, 3);
  assert.equal(result.ok, false);
  assert.ok(result.results.every(zone => !zone.ok && zone.suites.at(-1).ok));
  const output = lines.join("\n");
  for (const pattern of [/SKIP browser\.test\.ts :: real browser/u, /UTC \/ zone probe \/ zone probe/u,
    /America\/New_York \/ red \/ calendar rollover/u, /UTC \/ signal \/ signal SIGTERM/u,
    /Pacific\/Chatham \/ absent \/ report\/runner/u, /America\/New_York \/ mixed \/ report\/runner/u,
    /Pacific\/Chatham \/ mixed \/ .*mixed\.test\.ts :: pure case/u,
    /Pacific\/Chatham \| FAIL/u]) assert.match(output, pattern);
});

test("bad or unavailable exit status, signal and spawn error independently cannot pass with a good-looking report", () => {
  for (const [child, diagnostic] of [
    [{ status: null }, "exit status null"],
    [{ status: undefined }, "exit status undefined"],
    [{ status: 2 }, "exit status 2"],
    [{ status: 0, signal: "SIGTERM" }, "signal SIGTERM"],
    [{ status: 0, error: new Error("synthetic spawn failure") }, "spawn error: synthetic spawn failure"],
  ]) {
    const result = runTimezones({ root, plan: { skipped: [], suites: [nodeSuite("one")] }, write: () => {},
      spawn: (_command, args, options) => args[0] === "-e"
        ? { status: 0, stdout: JSON.stringify({ zone: options.env.TZ, offset: 0 }) }
        : { ...child, stdout: tap } });
    assert.equal(result.ok, false);
    assert.ok(result.results.every(zone => !zone.ok && zone.suites[0].problems.includes(diagnostic)));
  }
});

test("a bad zone probe alone fails that zone even when all suites pass", () => {
  for (const probe of [
    { status: 0, stdout: '{"zone":"UTC","offset":0}' },
    { status: 0, stdout: '{"zone":"America/New_York","offset":null}' },
    { status: 1, stdout: '{"zone":"America/New_York","offset":300}' },
    { status: 0, stdout: "not JSON" },
  ]) {
    const result = runTimezones({ root, plan: { skipped: [], suites: [nodeSuite("one")] }, write: () => {},
      spawn: (_command, args, options) => args[0] !== "-e" ? { status: 0, stdout: tap }
        : options.env.TZ === "America/New_York" ? probe
          : { status: 0, stdout: JSON.stringify({ zone: options.env.TZ, offset: 0 }) } });
    assert.equal(result.ok, false);
    assert.deepEqual(result.results.map(zone => [zone.zone, zone.ok, zone.suites[0].ok]), [
      ["UTC", true, true], ["America/New_York", false, true], ["Pacific/Chatham", true, true],
    ]);
  }
});

test("real subprocesses: one Eastern named failure exits nonzero, all later suites execute, and skips stay skipped", t => {
  const scratch = mkdtempSync(join(tmpdir(), "timezone-runner-test-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const seen = join(scratch, "seen.txt");
  const makeFixture = (name, body) => writeFileSync(join(scratch, name + ".test.mjs"), `
    import { test } from "node:test";
    import assert from "node:assert/strict";
    import { appendFileSync } from "node:fs";
    test(${JSON.stringify(name + " named case")}, () => {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      assert.equal(zone, process.env.TZ);
      assert.equal(process.env.VERA_SYNTHETIC, "preserved");
      appendFileSync(${JSON.stringify(seen)}, zone + " " + ${JSON.stringify(name)} + "\\n");
      ${body}
    });
    test("browser sentinel", () => { throw new Error("must never run"); });
  `);
  makeFixture("first", 'assert.notEqual(zone, "America/New_York");');
  makeFixture("later", "");
  const driver = join(scratch, "driver.mjs");
  writeFileSync(driver, `
    import { runTimezones } from ${JSON.stringify(new URL("./test-timezones.mjs", import.meta.url).href)};
    const plan = { skipped: [{ file: "fixture", test: "browser sentinel", reason: "synthetic browser exclusion" }],
      suites: ["first", "later"].map(id => ({ id, kind: "node", command: process.execPath,
        args: ["--test", "--test-skip-pattern=^browser sentinel$", id + ".test.mjs"],
        files: [id + ".test.mjs"], expectedExcluded: ["browser sentinel"] })) };
    process.exitCode = runTimezones({ root: ${JSON.stringify(scratch)}, plan }).ok ? 0 : 1;
  `);
  const env = { ...process.env, TZ: "Pacific/Honolulu", VERA_SYNTHETIC: "preserved" };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, [driver], { env, encoding: "utf8", timeout: 60000 });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 1, child.stdout + child.stderr);
  assert.match(child.stdout, /America\/New_York \/ first \/ first named case/u);
  assert.match(child.stdout, /UTC \| PASS \| 2\/2/u);
  assert.match(child.stdout, /America\/New_York \| FAIL \| 1\/2/u);
  assert.match(child.stdout, /Pacific\/Chatham \| PASS \| 2\/2/u);
  assert.deepEqual(readFileSync(seen, "utf8").trim().split("\n"), TIMEZONES.flatMap(zone => ["first", "later"].map(id => zone + " " + id)));
  assert.equal(env.TZ, "Pacific/Honolulu");
});

test("audited discovery includes the two new units without recursion and lists real skips", () => {
  const plan = buildTimezonePlan(root);
  const rootSuite = plan.suites.find(suite => suite.id === "root");
  for (const file of ["scripts/test-timezones-plan.test.mjs", "scripts/test-timezones.test.mjs"]) assert.ok(rootSuite.files.includes(file));
  const scripts = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts;
  assert.equal(scripts["test:timezones"], "node scripts/test-timezones.mjs");
  assert.match(scripts["test:ci"], /scripts\/test-timezones-plan\.test\.mjs scripts\/test-timezones\.test\.mjs/u);
  assert.doesNotMatch(scripts["test:ci"], /npm run test:timezones/u);
  assert.ok(plan.skipped.some(entry => entry.file.endsWith("design-seed-app.test.mjs")));
  assert.equal(plan.suites.find(suite => suite.id === "root/lift").expectedExcluded.length, 3);
});
