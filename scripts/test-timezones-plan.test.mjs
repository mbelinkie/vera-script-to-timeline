import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { URL, fileURLToPath } from "node:url";
import { buildTimezonePlan, discoverTests } from "./test-timezones-plan.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the real timezone plan has no possible browser launch warnings", () => {
  assert.deepEqual(buildTimezonePlan(root).warnings.filter(w => w.startsWith("Possible browser launch")), []);
});

test("timezone plan covers every root/workspace test file once, or explicitly excludes it", () => {
  const { suites, skipped } = buildTimezonePlan(root);
  const inventory = JSON.parse(readFileSync(join(root, "scripts/test-timezones-inventory.json"), "utf8"));
  const onDisk = discoverTests(root, ["scripts", "tools", ...Object.keys(inventory.workspaces).map(dir => "packages/" + dir)]).sort();
  const covered = [...suites.flatMap(s => s.files), ...skipped.filter(s => !s.test).map(s => s.file)].sort();
  assert.deepEqual(covered, onDisk);
  assert.equal(new Set(suites.map(s => s.id)).size, suites.length);
  assert.equal(suites.filter(s => s.kind === "vitest" && !s.expectedTests).length, 10);
  assert.ok(suites.find(s => s.id === "root").files.includes("scripts/long-script.test.mjs"));
  for (const file of ["scripts/df-lift/premac.test.mjs", "scripts/df-lift/z10-report.test.mjs",
    "scripts/df-lift/z54-quote-placement.test.mjs", "scripts/df-lift/region-style-loading.test.mjs"]) {
    assert.ok(suites.find(s => s.id === "root/lift").files.includes(file));
    assert.ok(!suites.find(s => s.id === "root").files.includes(file));
  }
  assert.ok(!skipped.some(s => s.file === "scripts/df-lift/z54-quote-placement.test.mjs"));
  assert.ok(skipped.some(s => s.file === "packages/project-service-host/test/youtube-presentation-camera.browser.test.ts" && !s.test));
  for (const file of ["scripts/design-seed-app.test.mjs", "scripts/df-lift/next-seed.test.mjs",
    "scripts/visual-fidelity.test.mjs", "scripts/visual-fidelity-next.test.mjs", "scripts/visual-fidelity-selfrender.test.mjs",
    "scripts/df-lift/z31-footage-inventory-gate.test.mjs", "scripts/df-lift/z11-hidden-count-startup.browser.test.mjs",
    "scripts/df-lift/region-style-loading.browser.test.mjs"]) {
    assert.ok(skipped.some(s => s.file === file && !s.test), file);
  }
});

test("mixed host and capture suites select the pure cases, never the known real browser cases", () => {
  const { suites, skipped, warnings } = buildTimezonePlan(root);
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
  // One line per case, so two PRs that each add one don't share a count. Listing a case here stops it
  // running in every zone: only add a case that really drives Chromium.
  assert.deepEqual(omissions.map(s => s.file.slice("scripts/df-lift/".length) + " :: " + s.test).sort(), [
    "z10-account.test.mjs :: live account menu: keyboard, resize, outside dismissal and fake signout",
    "z10-header-failed-color.test.mjs :: Z10 failed dot is red in the enrolled synthetic capture at both sizes, with inert retry",
    "z10-report.test.mjs :: Report a problem survives a script remount and a viewport switch",
    "z10-report.test.mjs :: live header accepts keyboard input throughout a held script redraw",
    "z10-report.test.mjs :: the header's bug button opens the panel, sends to the endpoint and shows each state",
    "z10-row1-tips.test.mjs :: header long title truncates before the switch and role at both sizes",
    "z10-row1-tips.test.mjs :: row 1 shows the gear tooltip and 'Not available yet' only on hover or focus",
    "z50-history-pointer.test.mjs :: first native pointer click after acknowledged typing reaches History and row2",
  ].sort());
  assert.equal(lift.expectedExcluded.length, omissions.length);
  assert.ok(omissions.some(s => s.file === "scripts/df-lift/z50-history-pointer.test.mjs" &&
    s.test === "first native pointer click after acknowledged typing reaches History and row2"));
  for (const omitted of omissions) {
    assert.ok(skipPattern.test(omitted.test));
    assert.ok(!warnings.some(w => w.startsWith("Possible browser launch") && w.includes(omitted.file + ":")), omitted.file);
  }
  assert.ok(!skipPattern.test("Report a problem picks the r3 state from its data; offline wins over a failure"));
});

test("unlisted tests run with a warning, unlisted browser tests are skipped, and deleted entries only warn", t => {
  const scratch = mkdtempSync(join(tmpdir(), "timezone-plan-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const put = (file, text = "") => {
    mkdirSync(dirname(join(scratch, file)), { recursive: true });
    writeFileSync(join(scratch, file), text);
  };
  const listFile = "scripts/test-timezones-inventory.json";
  const inventory = JSON.parse(readFileSync(join(root, listFile), "utf8"));
  const packages = Object.keys(inventory.workspaces).map(dir => "packages/" + dir);
  for (const dir of packages) put(dir + "/package.json", readFileSync(join(root, dir, "package.json"), "utf8"));
  const present = discoverTests(root, ["scripts", "tools", ...packages]);
  for (const file of present) put(file);
  inventory.root = present.filter(file => !file.startsWith("packages/"));
  for (const dir of packages) {
    inventory.workspaces[dir.slice("packages/".length)] = present.filter(file => file.startsWith(dir + "/")).map(file => file.slice(dir.length + 1));
  }
  put(listFile, JSON.stringify(inventory));
  // Everything is listed. Only a real browser test nobody has sorted yet may still be named here.
  const before = buildTimezonePlan(scratch).warnings;
  assert.deepEqual(before.filter(text => !text.includes("not excluded as browser tests")), []);

  const host = "packages/project-service-host/test/";
  const runs = ["scripts/new-unit.test.mjs", "scripts/df-lift/new-value.test.mjs", host + "new-unit.test.ts"];
  const browser = ["scripts/df-lift/new-screen.browser.test.mjs", host + "new-screen.browser.test.ts"];
  for (const file of [...runs, ...browser]) put(file);
  inventory.root.push("scripts/deleted.test.mjs");
  put(listFile, JSON.stringify(inventory));
  const { suites, skipped, warnings } = buildTimezonePlan(scratch);
  const running = suites.flatMap(suite => suite.files);
  for (const file of runs) assert.equal(running.filter(name => name === file).length, 1, file);
  for (const file of browser) {
    assert.ok(!running.includes(file), file);
    assert.ok(skipped.some(entry => entry.file === file && !entry.test), file);
  }
  assert.ok(suites.find(suite => suite.id === "@vera/project-service-host").args.includes("test/new-screen.browser.test.ts"));
  const text = warnings.join("\n");
  for (const file of [...runs, ...browser].map(file => file.replace("packages/project-service-host/", ""))) assert.ok(text.includes(file), file);
  assert.match(text, /in the inventory but deleted: scripts\/deleted\.test\.mjs/u);

  // Listing a browser test without excluding it turned the nightly run red on December 24. It must not run.
  inventory.root.push(browser[0]);
  inventory.workspaces["project-service-host"].push("test/new-screen.browser.test.ts");
  put(listFile, JSON.stringify(inventory));
  const listed = buildTimezonePlan(scratch);
  for (const file of browser) {
    assert.ok(!listed.suites.some(suite => suite.files.includes(file)), file);
    assert.ok(listed.skipped.some(entry => entry.file === file && !entry.test), file);
  }
  assert.ok(listed.suites.find(suite => suite.id === "@vera/project-service-host").args.includes("test/new-screen.browser.test.ts"));
  // The warning names exactly the real files nobody has sorted yet, if any, and the new one.
  const unsorted = (warnings, context) => {
    const start = context + " test files in the inventory but not excluded as browser tests, so skipped: ";
    return warnings.filter(text => text.startsWith(start)).flatMap(text => text.slice(start.length).split(", ")).sort();
  };
  for (const [context, file] of [["root", browser[0]], ["@vera/project-service-host", "test/new-screen.browser.test.ts"]]) {
    assert.deepEqual(unsorted(listed.warnings, context), [...unsorted(before, context), file].sort());
  }
  // A conventional filename and inventory membership must not hide actual launches.
  const liftFile = "scripts/df-lift/z10-account.test.mjs";
  const otherLiftFile = "scripts/df-lift/z10-report.test.mjs";
  const accountCase = "live account menu: keyboard, resize, outside dismissal and fake signout";
  const mixedFile = host + "history-panel.test.ts";
  const authoringFile = host + "authoring.browser.test.ts";
  put(authoringFile, [
    'import { chromium } from "playwright";',
    'beforeAll(async () => chromium.launch());',
    'describe("browser authoring over the local project service", () => {',
    '  beforeAll(async () => chromium.launch());',
    '});',
    'describe("pure plain clipboard grouping", () => {',
    '  beforeAll(async () => chromium.launch());',
    '});',
    'describe.each(["x"])("browser authoring %s", () => {',
    '  beforeAll(async () => chromium.launch());',
    '});',
  ].join("\n"));
  put(runs[0], `import { chromium as engine } from "playwright";
    test("listed launch", async () => engine.launch());
    test("server launch", async () => engine.launchServer());`);
  inventory.root.push(runs[0]);
  put(runs[2], `import * as pw from "playwright";
    it("unlisted launch", async () => pw.firefox.launchPersistentContext("scratch"));`);
  put(liftFile, readFileSync(join(root, liftFile), "utf8") + `
    test("new mixed launch", async () => {
      const { chromium: engine } = await import("playwright");
      await engine.launch();
    });
    test(${JSON.stringify(accountCase + " follow-up")}, async () => {
      const { chromium } = await import("playwright");
      await chromium.launch();
    });`);
  put(otherLiftFile, `import { chromium } from "playwright";
    test(${JSON.stringify(accountCase)}, async () => chromium.launch());`);
  put(mixedFile, `import { chromium } from "playwright";
    describe("history controls using stored, attributed HTTP fixtures", () => {
      it("pages stable identities, gates actions and retries an identical committed checkpoint/approval after a lost response", async () => chromium.launch());
      it("mounts the standalone controls in Chromium and hands exact saved selections to the child callbacks", async () => chromium.launch());
      it(computedName, async () => chromium.launch());
    });
    describe.each(["x"])("computed %s", () => {
      it("not in positive pattern", async () => chromium.launch());
    });
    it("not in positive pattern", chromium.launch());
    group("history controls using stored, attributed HTTP fixtures", () => {
      it("pages stable identities, gates actions and retries an identical committed checkpoint/approval after a lost response", async () => chromium.launch());
    });`);
  put(runs[1], `import { chromium as real } from "playwright";
    const chromium = { launch() {} };
    test("shadowed", () => { const real = chromium; real.launch(); });
    test("fake", () => chromium.launch());
    // import { chromium } from "playwright"; chromium.launch();
    const source = 'import { chromium } from "playwright"; chromium.launch()';`);
  put(runs[0], readFileSync(join(scratch, runs[0]), "utf8") + `
    test("live account menu: keyboard, resize, outside dismissal and fake signout", async () => engine.launch());`);
  put(listFile, JSON.stringify(inventory));
  const audited = buildTimezonePlan(scratch);
  const launches = audited.warnings.filter(w => w.startsWith("Possible browser launch"));
  // The selected suite and the root/ambiguous hooks may still run. Only the
  // known disjoint suite's hook is outside the positive selection.
  assert.deepEqual(launches.filter(w => w.includes(authoringFile + ":")).map(w =>
    Number(w.split(authoringFile + ":")[1].split(" :: ")[0])), [2, 7, 10]);
  for (const [file, name] of [[runs[0], "listed launch"], [runs[0], "server launch"], [runs[2], "unlisted launch"],
    [liftFile, "new mixed launch"], [mixedFile, "pages stable identities"]]) {
    assert.ok(launches.some(w => w.includes(file + ":") && w.includes(name)), `${file}: ${name}`);
  }
  assert.equal(launches.filter(w => w.includes(mixedFile + ":") && w.includes("unknown test")).length, 4);
  assert.ok(launches.some(w => w.includes(runs[0] + ":") && w.includes("live account menu:")));
  assert.ok(launches.some(w => w.includes(otherLiftFile + ":") && w.includes(" :: " + accountCase + ";")));
  assert.ok(launches.some(w => w.includes(liftFile + ":") && w.includes(" :: " + accountCase + " follow-up;")));
  assert.ok(!launches.some(w => w.includes(liftFile + ":") && w.includes(" :: " + accountCase + ";")));
  for (const name of ["mounts the standalone controls", runs[1]]) {
    assert.ok(!launches.some(w => w.includes(name)), name);
  }
  assert.deepEqual(audited.suites, listed.suites);
  assert.deepEqual(audited.skipped, listed.skipped);
});

test("the PDF selection browser test is skipped here as a browser test", () => {
  const { suites, skipped } = buildTimezonePlan(root);
  const file = "packages/project-service-host/test/capture-pdf-selection.browser.test.ts";
  assert.ok(!suites.some(suite => suite.files.includes(file)));
  assert.ok(skipped.some(entry => entry.file === file && entry.reason.startsWith("Chromium")));
});

test("audited discovery includes the two new units without recursion and lists real skips", () => {
  const plan = buildTimezonePlan(root);
  const rootSuite = plan.suites.find(suite => suite.id === "root");
  for (const file of ["scripts/test-timezones-plan.test.mjs", "scripts/test-timezones.test.mjs"]) assert.ok(rootSuite.files.includes(file));
  assert.ok(plan.skipped.some(entry => entry.file.endsWith("design-seed-app.test.mjs")));
  const lift = plan.suites.find(suite => suite.id === "root/lift");
  assert.ok(lift.files.includes("scripts/df-lift/authoring-content-stress.test.mjs"));
  assert.ok(lift.expectedExcluded.includes("first native pointer click after acknowledged typing reaches History and row2"));
});
