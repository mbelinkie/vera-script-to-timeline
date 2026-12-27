import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { URL, pathToFileURL } from "node:url";
import { runPremac, mapChangedFiles, routeWarnings, viewportResults, markdownSummary, fontConfig, runSeededBrowser } from "./premac.mjs";

test("fails at seed ownership when a region has no seed check", async t => {
  const root = await mkdtemp(join(tmpdir(), "premac-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const seedDirectory = pathToFileURL(root + "/seeds/");
  const browserDirectory = pathToFileURL(root + "/browser/");
  await mkdir(seedDirectory);
  await mkdir(browserDirectory);
  await writeFile(new URL("10-first.seed-check.mjs", seedDirectory),
    'export default { id: "first", afterLoad() {} };');
  await writeFile(new URL("10-first.region.js", browserDirectory), "");
  await writeFile(new URL("20-orphan.region.js", browserDirectory), "");
  const report = await runPremac({
    root, seedDirectory, browserDirectory, sha: "a".repeat(40),
    changedFiles: () => assert.fail("must stop before mapping"),
    runBrowser: () => assert.fail("must stop before browser"),
    log: () => {},
  });
  assert.equal(report.status, "failed");
  assert.equal(report.steps[0].name, "seed-ownership");
  assert.match(report.steps[0].reason, /owners do not match.*orphan/i);
  assert.equal(report.steps.length, 1);
  assert.deepEqual(JSON.parse(await readFile(join(root, "out/premac/report.json"), "utf8")), report);
});


test("maps numbered owners, recipes, seed checks and focused tests without unrelated paths", () => {
  const ids = ["z50-typing", "z35-visual-chrome", "z35-viewer", "youtube-footage-entry"];
  const next = "packages/project-service-host/browser/next/";
  const lift = "scripts/df-lift/";
  const expected = [
    { file: next + "90-z50-typing.region.js", ids: ["z50-typing"] },
    { file: next + "95-z35-visual-chrome.region.js", ids: ["z35-viewer", "z35-visual-chrome"] },
    { file: next + "99-youtube-footage-entry.region.js", ids: ["youtube-footage-entry"] },
    { file: next + "z50-script-writer.js", ids: ["z50-typing"] },
    { file: lift + "90-z50-typing.seed-check.mjs", ids: ["z50-typing"] },
    { file: lift + "96-z35-viewer.seed-check.mjs", ids: ["z35-viewer"] },
    { file: lift + "regions/z35.lift.json", ids: ["z35-viewer", "z35-visual-chrome"] },
    { file: lift + "regions/z50.lift.json", ids: ["z50-typing"] },
    { file: lift + "youtube-footage-entry.test.mjs", ids: ["youtube-footage-entry"] },
    { file: lift + "z50-structural.test.mjs", ids: ["z50-typing"] },
  ];
  assert.deepEqual(mapChangedFiles([
    "docs/z50-typing.test.mjs", "scripts/df-lift/z500-unrelated.test.mjs", "README.md",
    ...expected.map(item => item.file).reverse(), expected[0].file,
  ], ids), expected);
});

test("named lift recipes select their owning seed family without broadening exact owners", () => {
  const ids = ["z10-header", "z51-visual-menus", "z35-visual-chrome", "z35-viewer", "youtube-footage-entry"];
  const lift = "scripts/df-lift/";
  const expected = [
    { file: lift + "30-z10-header.seed-check.mjs", ids: ["z10-header"] },
    { file: lift + "96-z35-viewer.seed-check.mjs", ids: ["z35-viewer"] },
    { file: lift + "regions/youtube-footage-entry.lift.json", ids: ["youtube-footage-entry"] },
    { file: lift + "regions/z10-presence.lift.json", ids: ["z10-header"] },
    { file: lift + "regions/z35-chrome.lift.json", ids: ["z35-viewer", "z35-visual-chrome"] },
    { file: lift + "regions/z35-viewer.lift.json", ids: ["z35-viewer"] },
    { file: lift + "regions/z51-selection.lift.json", ids: ["z51-visual-menus"] },
  ];
  assert.deepEqual(mapChangedFiles([
    ...expected.map(item => item.file),
    "docs/z10-presence.lift.json", lift + "z51-selection.lift.json",
    lift + "regions/nested/z10-presence.lift.json", lift + "regions/z100-presence.lift.json",
    lift + "regions/other-z51-selection.lift.json", lift + "regions/youtube-other.lift.json",
    lift + "regions/z51-selection.json", lift + "99-z35-chrome.seed-check.mjs",
  ], ids), expected);
});

test("route hygiene matches receiver, pattern, handler and step, or an actual one-shot", () => {
  const file = "scripts/df-lift/90-z50-typing.seed-check.mjs";
  const source = [
    'async function first(next, page, pattern, handler, other) {',
    '  await next.route(pattern, handler);',
    '  try {} finally { await next.unroute(pattern, handler); }',
    '  await page.route("a", handler, { times: 1 });',
    '  await page.route("b", handler);',
    '  await page.unroute("b");',
    '  await next.route("c", handler);',
    '  await page.unroute("c", handler);',
    '  await next.route("d", handler);',
    '  await next.unroute("d", other);',
    '  await next.route("e", handler, { times: 2 });',
    '  await next.route("f", handler, { times: 1, ...other });',
    '  await next.route("g", () => {});',
    '  await next.unroute("g", () => {});',
    '  await next.unroute("h", handler);',
    '  await next.route("h", handler);',
    '  // await next.route("not code", handler);',
    '  const text = "next.route(not code)";',
    '}',
    'async function second(next, handler) {',
    '  await next.unroute("c", handler);',
    '  await next.route("i", handler);',
    '  await next.unroute("wrong pattern", handler);',
    '}',
    'async function loop(next, scenario) {',
    '  for (const [match, handler] of scenario.routes) await next.route(match, handler);',
    '  try {} finally { for (const [match, handler] of scenario.routes) await next.unroute(match, handler); }',
    '}',
  ].join("\n");
  assert.deepEqual(routeWarnings(source, file).map(w => [w.file, w.line]), [7, 9, 11, 12, 13, 16, 22].map(line => [file, line]));
  assert.deepEqual(routeWarnings('async function clean(next) { await next.route("x", () => {}, { times: 1 }); }', file), []);
  assert.equal(routeWarnings('async function first(next, h) { await next.route("x", h); } async function later(next, h) { await next.unroute("x", h); }', file).length, 1);
  assert.equal(routeWarnings('async function wrongPage(next, page, h) { await next.route("x", h); await page.unroute("x", h); }', file).length, 1);
});

async function fixture(t, sources = {}) {
  const root = await mkdtemp(join(tmpdir(), "premac-run-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const seedDirectory = pathToFileURL(root + "/seeds/");
  const browserDirectory = pathToFileURL(root + "/browser/");
  await mkdir(seedDirectory);
  await mkdir(browserDirectory);
  for (const [name, id] of [["10-z10-header", "z10-header"], ["20-z20-rows", "z20-rows"]]) {
    await writeFile(new URL(name + ".seed-check.mjs", seedDirectory),
      'export default { id: "' + id + '", async afterLoad({ next }) { ' + (sources[id] ?? "") + ' } };');
    await writeFile(new URL(name + ".region.js", browserDirectory), "");
  }
  const runs = [], logs = [];
  const options = {
    root, seedDirectory, browserDirectory, sha: "b".repeat(40), platform: "linux",
    changedFiles: () => [], getFontConfig: () => "/fixture/fonts.conf",
    runBrowser: async ({ id, config }) => {
      runs.push([id, config]);
      return { status: "passed", exitCode: 0, viewports: viewportResults("Seeded empty saved project verified: 1280x800\nSeeded empty saved project verified: 1024x768", true), log: "out/premac/" + id + ".log" };
    },
    log: message => logs.push(message),
  };
  return { root, options, runs, logs };
}

test("report includes SHA, selection, ordered steps, timings and per-size browser outcomes", async t => {
  const { root, options, runs, logs } = await fixture(t);
  const report = await runPremac({ ...options,
    changedFiles: () => ["scripts/df-lift/regions/z20.lift.json", "scripts/df-lift/10-z10-header.seed-check.mjs"] });
  assert.equal(report.status, "passed");
  assert.equal(report.sha, options.sha);
  assert.deepEqual(report.ids, ["z10-header", "z20-rows"]);
  assert.deepEqual(runs, [["z10-header", "/fixture/fonts.conf"], ["z20-rows", "/fixture/fonts.conf"]]);
  assert.deepEqual(report.steps.map(step => [step.name, step.status]), [
    ["seed-ownership", "passed"], ["changed-regions", "passed"], ["seeded-browser", "passed"], ["route-hygiene", "passed"],
  ]);
  for (const step of report.steps) assert.ok(Number.isInteger(step.elapsedMs) && step.elapsedMs >= 0);
  for (const browser of report.browser) {
    assert.deepEqual(browser.viewports, { "1280x800": "passed", "1024x768": "passed" });
    assert.equal(browser.exitCode, 0);
  }
  assert.ok(logs.some(log => log.includes("regions/z20.lift.json -> z20-rows")));
  assert.deepEqual(JSON.parse(await readFile(join(root, "out/premac/report.json"), "utf8")), report);
  const summary = await readFile(join(root, "out/premac/summary.md"), "utf8");
  assert.equal(summary, markdownSummary(report));
  assert.match(summary, /1280x800: passed, 1024x768: passed/);
  assert.match(summary, /not Mac capture or visual acceptance/);
});

test("explicit selection overrides mapping and invalid selection stops before browser", async t => {
  const { options, runs } = await fixture(t);
  const changedFiles = () => ["scripts/df-lift/regions/z20.lift.json"];
  const report = await runPremac({ ...options, changedFiles, requested: ["z10"] });
  assert.deepEqual(report.ids, ["z10-header"]);
  assert.deepEqual(report.mapping[0].ids, ["z20-rows"]);
  assert.deepEqual(runs, [["z10-header", "/fixture/fonts.conf"]]);
  const invalid = await runPremac({ ...options, changedFiles, requested: ["missing"] });
  assert.equal(invalid.status, "failed");
  assert.equal(invalid.steps.length, 2);
  assert.match(invalid.steps[1].reason, /Unknown seed check name/);
  assert.equal(runs.length, 1);
});

test("selected browser checks reject non-Linux before starting Chromium", async t => {
  const { options, runs } = await fixture(t);
  const report = await runPremac({ ...options, requested: ["z10"], platform: "darwin" });
  assert.equal(report.status, "failed");
  assert.match(report.steps[2].reason, /requires Linux Chromium/);
  assert.deepEqual(runs, []);
});

test("no changed owners skips the browser, but still scans route hygiene", async t => {
  const { options, runs, logs } = await fixture(t, { "z10-header": 'await next.route("x", () => {});' });
  const report = await runPremac(options);
  assert.equal(report.status, "passed");
  assert.deepEqual(report.ids, []);
  assert.deepEqual(runs, []);
  assert.equal(report.steps[2].status, "skipped");
  assert.equal(report.steps[3].status, "passed");
  assert.equal(report.warnings.length, 1);
  assert.equal(report.warnings[0].changed, false);
  assert.ok(logs.some(log => log.startsWith("WARNING ")));
  const changed = await runPremac({ ...options, changedFiles: () => ["scripts/df-lift/10-z10-header.seed-check.mjs"] });
  assert.equal(changed.status, "failed");
  assert.equal(changed.steps[3].status, "failed");
  assert.equal(changed.warnings[0].changed, true);
});

test("first browser failure stops subsequent IDs and route scan, and keeps partial viewport proof", async t => {
  const { root, options } = await fixture(t, { "z10-header": 'await next.route("x", () => {});' });
  const seen = [];
  const viewports = viewportResults('Seeded viewport verified: 1280x800\nSeed state failure: {"viewport":"1024x768","state":"ready"}', false);
  assert.deepEqual(viewports, { "1280x800": "passed", "1024x768": "failed" });
  assert.deepEqual(viewportResults("early setup failure", false), { "1280x800": "not-verified", "1024x768": "not-verified" });
  assert.deepEqual(viewportResults("exit zero without receipts", true), { "1280x800": "not-verified", "1024x768": "not-verified" });
  assert.deepEqual(viewportResults("Seeded viewport verified: 1280x800", true), { "1280x800": "not-verified", "1024x768": "not-verified" });
  const report = await runPremac({ ...options, requested: ["z10", "z20"], runBrowser: async ({ id }) => {
    seen.push(id);
    return { status: "failed", exitCode: 1, viewports, log: "out/premac/first.log", reason: "waitForRequest timeout" };
  } });
  assert.equal(report.status, "failed");
  assert.deepEqual(seen, ["z10-header"]);
  assert.equal(report.steps.length, 3);
  assert.match(report.steps[2].reason, /waitForRequest timeout/);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(JSON.parse(await readFile(join(root, "out/premac/report.json"), "utf8")), report);
});

test("one region without any seed file fails the real ownership stage", async t => {
  const root = await mkdtemp(join(tmpdir(), "premac-no-seed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const seedDirectory = pathToFileURL(root + "/seeds/");
  const browserDirectory = pathToFileURL(root + "/browser/");
  await mkdir(seedDirectory);
  await mkdir(browserDirectory);
  await writeFile(new URL("10-orphan.region.js", browserDirectory), "");
  const report = await runPremac({
    root, seedDirectory, browserDirectory, sha: "c".repeat(40),
    changedFiles: () => assert.fail("must not map"),
    log: () => {},
  });
  assert.equal(report.status, "failed");
  assert.equal(report.steps.length, 1);
  assert.match(report.steps[0].reason, /No seed checks/);
});

test("font configuration uses explicit gate config, then existing z35 artifact, then checked-in fidelity fonts", async t => {
  const root = await mkdtemp(join(tmpdir(), "premac-fonts-&-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fonts = join(root, "design/fidelity/fonts"), out = join(root, "out/premac");
  await mkdir(fonts, { recursive: true });
  await mkdir(out, { recursive: true });
  await writeFile(join(fonts, "Inter.ttc"), "fixture");
  await writeFile(join(fonts, "no-hinting.conf"), "fixture");
  const generated = await fontConfig(root, out, {});
  assert.equal(generated, join(out, "fonts.conf"));
  const content = await readFile(generated, "utf8");
  assert.match(content, /<reset-dirs\/>/);
  assert.match(content, /&amp;-.*\/design\/fidelity\/fonts<\/dir>/);
  assert.match(content, /no-hinting.conf<\/include>/);
  const prior = join(root, "out/z35-fonts.conf");
  await writeFile(prior, "gate");
  assert.equal(await fontConfig(root, out, {}), prior);
  assert.equal(await readFile(prior, "utf8"), "gate");
  const explicit = join(root, "explicit.conf");
  await writeFile(explicit, "explicit");
  assert.equal(await fontConfig(root, out, { FONTCONFIG_FILE: "explicit.conf" }), explicit);
  await assert.rejects(fontConfig(root, out, { FONTCONFIG_FILE: "absent.conf" }), /ENOENT/);
});

test("real npm wrapper preserves argument and font config, logs exit and rejects missing receipts", async t => {
  const root = await mkdtemp(join(tmpdir(), "premac-child-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "out/premac");
  await mkdir(out, { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ scripts: {
    "df:next-acceptance:only": "node fake-runner.mjs",
  } }));
  await writeFile(join(root, "fake-runner.mjs"), [
    'import assert from "node:assert/strict";',
    'assert.equal(process.env.FONTCONFIG_FILE, "/fixture/gate.conf");',
    'const id = process.argv[2];',
    'if (id === "z10-header") {',
    '  console.log("Seeded empty saved project verified: 1280x800");',
    '  console.log("Seeded empty saved project verified: 1024x768");',
    '} else if (id === "z20-rows") {',
    '  console.log("Seeded viewport verified: 1280x800");',
    '  console.error(\'Seed state failure: {"viewport":"1024x768"}\');',
    '  console.error("TimeoutError: page.waitForRequest");',
    '  process.exitCode = 1;',
    '} else if (id === "z40-library") {',
    '  console.log("Seeded empty saved project verified: 1280x800");',
    '  console.log("Seeded empty saved project verified: 1024x768");',
    '  process.exitCode = 1;',
    '}',
  ].join("\n"));
  const run = id => runSeededBrowser({ root, out, id, config: "/fixture/gate.conf" });
  const green = await run("z10-header");
  assert.equal(green.status, "passed");
  assert.equal(green.exitCode, 0);
  assert.match(await readFile(join(root, green.log), "utf8"), /1024x768/);
  const red = await run("z20-rows");
  assert.equal(red.status, "failed");
  assert.equal(red.exitCode, 1);
  assert.match(red.reason, /page.waitForRequest/);
  assert.deepEqual(red.viewports, { "1280x800": "passed", "1024x768": "failed" });
  const falseGreen = await run("z30-on-camera");
  assert.equal(falseGreen.status, "failed");
  assert.equal(falseGreen.exitCode, 0);
  assert.match(falseGreen.reason, /missing successful viewport receipts/);
  const lateFailure = await run("z40-library");
  assert.equal(lateFailure.status, "failed");
  assert.equal(lateFailure.exitCode, 1);
});
