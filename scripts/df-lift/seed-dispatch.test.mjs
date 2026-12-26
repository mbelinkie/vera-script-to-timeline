import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { pathToFileURL, URL } from "node:url";
import { assertSeedOwners, createSeedDispatcher, loadSeedChecks, parseSeedSelection, resolveSeedSelection, seedCheckIds, seedCheckNames } from "./seed-dispatch.mjs";

test("seed discovery finds flat owners in deterministic order and rejects malformed or missing entries", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "df-seed-checks-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const url = pathToFileURL(directory + sep);
  const a = "10-first.seed-check.mjs";
  const b = "20-added.seed-check.mjs";
  for (const [name, id] of [[b, "added"], [a, "first"]]) {
    await writeFile(new URL(name, url), `export default { id: "${id}", async afterLoad(ctx) { ctx.push("${id}"); } };`);
  }
  await writeFile(new URL("ignored.test.mjs", url), 'throw new Error("must not import");');
  assert.deepEqual(seedCheckNames([b, a, "ignored.test.mjs"]), [a, b]);
  const actual = [];
  const checks = createSeedDispatcher(await loadSeedChecks(url));
  await checks.setup(actual);
  await checks.run("afterLoad", actual);
  assert.deepEqual(actual, ["first", "added"]);
  assertSeedOwners([a, b], ["50-added.region.js", "10-first.region.js"]);
  assert.throws(() => assertSeedOwners([a], ["50-added.region.js", "10-first.region.js"]), /do not match/);
  for (const names of [[], [a, a], ["bad.seed-check.mjs"]]) {
    assert.throws(() => seedCheckNames(names));
  }
  await mkdir(new URL("30-directory.seed-check.mjs", url));
  await assert.rejects(loadSeedChecks(url), /Not a regular/);
  await rm(new URL("30-directory.seed-check.mjs", url), { recursive: true });
  await writeFile(new URL("30-wrong.seed-check.mjs", url), 'export default { id: "first", afterLoad() {} };');
  await assert.rejects(loadSeedChecks(url), /id does not match/);
});

test("every tracked browser region owns a seeded check", async () => {
  const seedNames = await readdir(new URL(".", import.meta.url));
  const browserNames = await readdir(new URL("../../packages/project-service-host/browser/next/", import.meta.url));
  assertSeedOwners(seedNames, browserNames);
});

test("YouTube Footage owner registers the separate viewport interaction without changing its load hook", async () => {
  const checks = await loadSeedChecks(new URL(".", import.meta.url),
    new URL("../../packages/project-service-host/browser/next/", import.meta.url), { only: ["youtube-footage-entry"] });
  assert.equal(checks.length, 1);
  assert.equal(typeof checks[0].afterLoad, "function");
  assert.equal(typeof checks[0].perViewportStates, "function");
});

test("dispatcher retains private setup state, sequential execution and reverse resize cleanup", async () => {
  const log = [];
  const owner = id => ({
    id,
    setup: async () => id + "-state",
    async afterLoad(ctx, state) {
      assert.equal(state, id + "-state");
      ctx.push(id + "-load");
    },
    async beforeResize() { log.push(id + "-before"); return id + "-handle"; },
    async resized(ctx, state, handle) {
      assert.equal(state, id + "-state");
      assert.equal(handle, id + "-handle");
      log.push(id + "-" + ctx);
    },
    async afterResize(ctx, state, handle) {
      assert.equal(ctx, log);
      assert.equal(state, id + "-state");
      assert.equal(handle, id + "-handle");
      log.push(id + "-cleanup");
    },
  });
  const checks = createSeedDispatcher([owner("first"), owner("second")]);
  await checks.setup(log);
  await checks.run("afterLoad", log);
  await assert.rejects(checks.aroundResize(log, async resized => {
    await resized("compact");
    await resized("wide");
    throw new Error("resize failed");
  }), /resize failed/);
  assert.deepEqual(log, ["first-load", "second-load", "first-before", "second-before",
    "first-compact", "second-compact", "first-wide", "second-wide", "second-cleanup", "first-cleanup"]);
  await assert.rejects(checks.run("typo", log), /Invalid seed dispatch stage/);
  await assert.rejects(checks.timed("first", "extra", async () => { throw new Error("extra failed"); }), /extra failed/);
  assert.deepEqual(checks.seconds(), { first: 0, second: 0 });
});

test("dispatcher fails loudly on bad hooks and propagates owner errors", async () => {
  const check = { id: "good", afterLoad() {} };
  for (const invalid of [[], [check, check], [{ id: "missing" }],
    [{ ...check, denied: true }], [{ ...check, typo() {} }], [{ ...check, beforeResize() {} }]]) {
    assert.throws(() => createSeedDispatcher(invalid));
  }
  const called = [];
  const checks = createSeedDispatcher([
    { id: "broken", async afterLoad() { throw new Error("owner failed"); } },
    { id: "later", afterLoad() { called.push("later"); } },
  ]);
  await assert.rejects(checks.run("afterLoad", {}), /owner failed/);
  assert.deepEqual(called, []);
});

test("region filter selects named checks, rejects unknown or empty, keeps the full owner check, and no filter loads all", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "df-seed-filter-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const url = pathToFileURL(directory + sep);
  const browser = await mkdtemp(join(tmpdir(), "df-seed-filter-browser-"));
  t.after(() => rm(browser, { recursive: true, force: true }));
  const names = [["10-alpha-one", "alpha-one"], ["20-beta", "beta"], ["30-gamma", "gamma"]];
  for (const [file, id] of names) {
    await writeFile(new URL(file + ".seed-check.mjs", url), `export default { id: "${id}", afterLoad() {} };`);
    await writeFile(join(browser, file + ".region.js"), "");
  }
  const ids = checks => checks.map(check => check.id);
  assert.deepEqual(ids(await loadSeedChecks(url, pathToFileURL(browser + sep))), ["alpha-one", "beta", "gamma"]);
  assert.deepEqual(ids(await loadSeedChecks(url, pathToFileURL(browser + sep), { only: undefined })), ["alpha-one", "beta", "gamma"]);
  assert.deepEqual(ids(await loadSeedChecks(url, pathToFileURL(browser + sep), { only: ["gamma", "alpha-one"] })), ["alpha-one", "gamma"]);
  assert.deepEqual(ids(await loadSeedChecks(url, undefined, { only: ["beta"] })), ["beta"]);
  // CI shards (DF_NEXT_SEED_SHARD): balanced by recorded seconds, the shards together cover every check once.
  const durations = { "alpha-one": 50, beta: 90, gamma: 30 };
  assert.deepEqual(ids(await loadSeedChecks(url, pathToFileURL(browser + sep), { durations, shard: { index: 1, total: 2 } })), ["beta"]);
  assert.deepEqual(ids(await loadSeedChecks(url, pathToFileURL(browser + sep), { durations, shard: { index: 2, total: 2 } })), ["alpha-one", "gamma"]);
  assert.deepEqual(ids(await loadSeedChecks(url, undefined, { durations, only: ["gamma", "beta"], shard: { index: 2, total: 2 } })), ["gamma"]);
  await assert.rejects(loadSeedChecks(url, undefined, { shard: { index: 4, total: 4 } }), /No seed checks in this selection/);
  assert.deepEqual(resolveSeedSelection(["z34-connectors", "z35-visual-chrome"], ["z34"]), ["z34-connectors"]);
  assert.deepEqual(resolveSeedSelection(["z34-connectors"], ["z34", "z34-connectors"]), ["z34-connectors"]);
  assert.deepEqual(parseSeedSelection(undefined), null);
  assert.deepEqual(parseSeedSelection(""), []);
  assert.deepEqual(parseSeedSelection("a, b"), ["a", "b"]);
  await assert.rejects(loadSeedChecks(url, undefined, { only: ["nope"] }), /Unknown seed check name: nope/);
  await assert.rejects(loadSeedChecks(url, undefined, { only: ["alpha-one", "nope"] }), /Unknown/);
  await assert.rejects(loadSeedChecks(url, undefined, { only: [] }), /No seed check names/);
  await assert.rejects(loadSeedChecks(url, undefined, { only: parseSeedSelection("") }), /No seed check names/);
  // Ambiguous short form
  await writeFile(new URL("40-alpha-two.seed-check.mjs", url), 'export default { id: "alpha-two", afterLoad() {} };');
  await assert.rejects(loadSeedChecks(url, undefined, { only: ["alpha"] }), /Ambiguous/);
  // Owner check runs on the full set even when the selection names only a matching check.
  await assert.rejects(loadSeedChecks(url, pathToFileURL(browser + sep), { only: ["beta"] }), /do not match/);
  await rm(new URL("40-alpha-two.seed-check.mjs", url));
  await rm(join(browser, "30-gamma.region.js"));
  await assert.rejects(loadSeedChecks(url, pathToFileURL(browser + sep), { only: ["beta"] }), /do not match/);
  assert.deepEqual(await seedCheckIds(url), ["alpha-one", "beta", "gamma"]);
});

test("Z35 requires its exact supplemental seed and existing primary owner even under a filter", async t => {
  const primary = "95-z35-visual-chrome.seed-check.mjs";
  const supplement = "96-z35-viewer.seed-check.mjs";
  const unrelated = "10-first.seed-check.mjs";
  const owner = "95-z35-visual-chrome.region.js";
  const other = "10-first.region.js";
  assertSeedOwners([primary, supplement, unrelated], [owner, other]);
  assert.throws(() => assertSeedOwners([primary, unrelated], [owner, other]), /Supplemental/);
  assert.throws(() => assertSeedOwners([supplement, unrelated], [owner, other]), /Supplemental/);
  assert.throws(() => assertSeedOwners([primary, supplement, unrelated], [other]), /Supplemental/);
  assert.throws(() => assertSeedOwners([supplement, unrelated], [other]), /Supplemental/);
  assert.throws(() => assertSeedOwners([primary, unrelated, "97-z35-viewer.seed-check.mjs"], [owner, other]), /Supplemental/);
  assert.throws(() => assertSeedOwners([primary, supplement, unrelated, "97-extra.seed-check.mjs"], [owner, other]), /do not match/);

  const directory = await mkdtemp(join(tmpdir(), "df-seed-supplement-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const browser = await mkdtemp(join(tmpdir(), "df-seed-supplement-browser-"));
  t.after(() => rm(browser, { recursive: true, force: true }));
  const url = pathToFileURL(directory + sep);
  const browserURL = pathToFileURL(browser + sep);
  for (const [name, id] of [[primary, "z35-visual-chrome"], [supplement, "z35-viewer"], [unrelated, "first"]]) {
    await writeFile(new URL(name, url), `export default { id: "${id}", afterLoad() {} };`);
  }
  for (const name of [owner, other]) await writeFile(join(browser, name), "");
  assert.deepEqual((await loadSeedChecks(url, browserURL)).map(check => check.id),
    ["first", "z35-visual-chrome", "z35-viewer"]);
  assert.deepEqual((await loadSeedChecks(url, browserURL, { only: ["z35-viewer"] })).map(check => check.id), ["z35-viewer"]);
  assert.throws(() => resolveSeedSelection(["z35-visual-chrome", "z35-viewer"], ["z35"]), /Ambiguous/);
  await rm(new URL(primary, url));
  await assert.rejects(loadSeedChecks(url, browserURL, { only: ["first"] }), /Supplemental/);
});

test("the actual full acceptance inventory includes the Z35 Viewer check", async () => {
  const ids = await seedCheckIds(new URL(".", import.meta.url));
  assert.ok(ids.includes("z35-visual-chrome"));
  assert.ok(ids.includes("z35-viewer"));
  const { default: viewer } = await import("./96-z35-viewer.seed-check.mjs");
  assert.equal(viewer.id, "z35-viewer");
  assert.equal(typeof viewer.afterLoad, "function");
});

test("the YouTube load-time assertion precedes the Z31 footage interactions", async () => {
  const ids = await seedCheckIds(new URL(".", import.meta.url));
  const entry = ids.indexOf("youtube-footage-entry");
  const footage = ids.indexOf("z31-footage");
  assert.ok(entry >= 0 && footage >= 0 && entry < footage,
    "the fresh-load panel absence assertion must run before Z31 opens and hides a panel");
});

test("unavailable control walk is a required supplemental owner, with its own selected seed hook", async () => {
  const directory = new URL(".", import.meta.url);
  const browser = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
  const names = await readdir(directory);
  const regions = await readdir(browser);
  assertSeedOwners(names, regions);
  assert.throws(() => assertSeedOwners(names.filter(name => name !== "99-unavailable-controls.seed-check.mjs"), regions),
    /Supplemental seed check and primary owner must coexist: 99-unavailable-controls/);
  const checks = await loadSeedChecks(directory, browser, { only: ["unavailable-controls"] });
  assert.equal(checks.length, 1);
  assert.equal(typeof checks[0].afterStates, "function");
});
