import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { assertSeedOwners, createSeedDispatcher, loadSeedChecks, seedCheckNames } from "./seed-dispatch.mjs";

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
