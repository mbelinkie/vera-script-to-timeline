import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { URL, fileURLToPath } from "node:url";
import { buildTimezonePlan } from "./test-timezones-plan.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

test("timezone plan covers every audited root/workspace file once, or explicitly excludes it", () => {
  const { suites, skipped } = buildTimezonePlan(root);
  const inventory = JSON.parse(readFileSync(join(root, "scripts/test-timezones-inventory.json"), "utf8"));
  const audited = [...inventory.root, ...Object.entries(inventory.workspaces)
    .flatMap(([dir, files]) => files.map(file => "packages/" + dir + "/" + file))].sort();
  const covered = [...suites.flatMap(s => s.files), ...skipped.filter(s => !s.test).map(s => s.file)].sort();
  assert.deepEqual(covered, audited);
  assert.equal(new Set(suites.map(s => s.id)).size, suites.length);
  assert.equal(suites.filter(s => s.kind === "vitest" && !s.expectedTests).length, 10);
  assert.ok(suites.find(s => s.id === "root").files.includes("scripts/long-script.test.mjs"));
  for (const file of ["scripts/df-lift/premac.test.mjs", "scripts/df-lift/z10-report.test.mjs",
    "scripts/df-lift/z54-quote-placement.test.mjs"]) {
    assert.ok(suites.find(s => s.id === "root/lift").files.includes(file));
    assert.ok(!suites.find(s => s.id === "root").files.includes(file));
  }
  assert.ok(!skipped.some(s => s.file === "scripts/df-lift/z54-quote-placement.test.mjs"));
  assert.ok(skipped.some(s => s.file === "packages/project-service-host/test/youtube-presentation-camera.browser.test.ts" && !s.test));
  for (const file of ["scripts/design-seed-app.test.mjs", "scripts/df-lift/next-seed.test.mjs",
    "scripts/visual-fidelity.test.mjs", "scripts/visual-fidelity-next.test.mjs", "scripts/visual-fidelity-selfrender.test.mjs",
    "scripts/df-lift/z31-footage-inventory-gate.test.mjs", "scripts/df-lift/z11-hidden-count-startup.browser.test.mjs"]) {
    assert.ok(skipped.some(s => s.file === file && !s.test), file);
  }
});

test("mixed host and capture suites select the pure cases, never the known real browser cases", () => {
  const { suites, skipped } = buildTimezonePlan(root);
  const mixed = suites.filter(s => s.expectedTests);
  assert.equal(mixed.length, 7);
  assert.equal(mixed.reduce((n, s) => n + s.expectedTests, 0), 26);
  for (const suite of mixed) {
    const pattern = new RegExp(suite.args.at(-1), "u");
    for (const omission of skipped.filter(s => s.file === suite.files[0] && s.test)) {
      assert.ok(!pattern.test(omission.test), omission.test);
    }
    const main = suites.find(s => s.id === suite.id.split("/test/")[0]);
    assert.ok(main.args.includes(suite.files[0].split("/").slice(2).join("/")));
  }
  const acceptance = mixed.find(s => s.id.endsWith("/history-acceptance.browser.test.ts"));
  const acceptancePattern = new RegExp(acceptance.args.at(-1), "u");
  assert.ok(acceptancePattern.test("#896 authenticated saved History seam: three real roles, exclusive paging and immutable approved checkpoint"));
  assert.ok(!acceptancePattern.test("#896 Chromium rebuilt account History: three roles, paginated read, reload/restart and denied access"));
  const history = mixed.find(s => s.id.endsWith("/history-panel.test.ts"));
  const pattern = new RegExp(history.args.at(-1), "u");
  assert.ok(pattern.test("#1090 refreshes the newest page without consuming the older cursor, even during an older-page read"));
  assert.ok(pattern.test("history controls using stored, attributed HTTP fixtures ignores delayed prior project pages and mutations; shows bounded read errors and retries"));
  assert.ok(!pattern.test("unrelated new browser case"));
  const lift = suites.find(s => s.id === "root/lift");
  const skipPattern = new RegExp(lift.args[1].slice("--test-skip-pattern=".length), "u");
  const omissions = skipped.filter(s => s.reason === "real Chromium case imported by lift");
  assert.equal(omissions.length, 8);
  for (const omitted of omissions) assert.ok(skipPattern.test(omitted.test));
  assert.ok(!skipPattern.test("Report a problem picks the r3 state from its data; offline wins over a failure"));
});

test("new root tests fail closed until reviewed, and stale inventory fails closed", t => {
  const scratch = mkdtempSync(join(tmpdir(), "timezone-plan-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  for (const dir of ["scripts", "tools", "packages"]) mkdirSync(join(scratch, dir));
  const path = join(scratch, "scripts", "test-timezones-inventory.json");
  writeFileSync(path, JSON.stringify({ workspaces: {}, root: [] }));
  writeFileSync(join(scratch, "scripts", "unknown.test.mjs"), "");
  assert.throws(() => buildTimezonePlan(scratch), /unaudited=scripts\/unknown\.test\.mjs/u);
  writeFileSync(path, JSON.stringify({ workspaces: {}, root: ["scripts/unknown.test.mjs", "scripts/missing.test.mjs"] }));
  assert.throws(() => buildTimezonePlan(scratch), /stale=scripts\/missing\.test\.mjs/u);
});

test("audited discovery includes the two new units without recursion and lists real skips", () => {
  const plan = buildTimezonePlan(root);
  const rootSuite = plan.suites.find(suite => suite.id === "root");
  for (const file of ["scripts/test-timezones-plan.test.mjs", "scripts/test-timezones.test.mjs"]) assert.ok(rootSuite.files.includes(file));
  assert.ok(plan.skipped.some(entry => entry.file.endsWith("design-seed-app.test.mjs")));
  const lift = plan.suites.find(suite => suite.id === "root/lift");
  assert.ok(lift.files.includes("scripts/df-lift/authoring-content-stress.test.mjs"));
  assert.ok(lift.expectedExcluded.includes("first native pointer click after acknowledged typing reaches History and row2"));
  assert.equal(lift.expectedExcluded.length, 8);
});
