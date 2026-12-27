import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import { balancedShards } from "../ci-balance.mjs";
import { loadSeedChecks, seedCheckIds } from "./seed-dispatch.mjs";
import { parseShard, shardKeys } from "./shard.mjs";

test("parseShard reads i/N and rejects anything else", () => {
  assert.equal(parseShard(undefined), null);
  assert.equal(parseShard(""), null);
  assert.deepEqual(parseShard("2/4"), { index: 2, total: 4 });
  for (const bad of ["0/4", "5/4", "1", "a/b", "1/0", "-1/2", "1/2/3"]) assert.throws(() => parseShard(bad), /shard/i, bad);
});

test("every key lands in exactly one shard and the shards cover the whole list", () => {
  const keys = Array.from({ length: 31 }, (_, i) => "k" + i);
  for (const total of [1, 2, 4, 6, 40]) {
    const parts = Array.from({ length: total }, (_, i) => shardKeys(keys, { index: i + 1, total }));
    assert.deepEqual(parts.flat().sort(), [...keys].sort());
    assert.equal(new Set(parts.flat()).size, keys.length);
  }
  assert.deepEqual(shardKeys(keys, null), keys);
});

const exactlyOnce = (parts, keys) => assert.deepEqual(parts.flat().sort(), [...keys].sort());

test("balanced shards run every key exactly once, whatever the recorded times say", () => {
  const keys = Array.from({ length: 31 }, (_, i) => "k" + i);
  const recorded = Object.fromEntries(keys.map((key, i) => [key, (i * 37) % 101]));
  for (const durations of [recorded, {}, { k3: 900, gone: 50 }]) {
    for (const total of [1, 2, 7, 40]) exactlyOnce(balancedShards(keys, durations, total), keys);
  }
  assert.throws(() => balancedShards(["a", "a"], {}, 2), /Duplicate/);
});

test("balanced shards spread the long keys, place unrecorded keys deterministically and keep the given order", () => {
  const durations = { long: 100, half: 60, rest: 50 };
  assert.deepEqual(balancedShards(["rest", "long", "half"], durations, 2), [["long"], ["rest", "half"]]);
  assert.deepEqual(balancedShards(["a", "b"], { a: 0, b: 0 }, 2), [["a"], ["b"]], "zero-second keys still spread");
  const keys = ["new-b", "rest", "long", "new-a", "half"];
  const split = parts => parts.map(part => [...part].sort());
  // Unrecorded keys count as the median (60) and tie-break by name, not by position.
  assert.deepEqual(balancedShards(keys, durations, 2), [["new-b", "long"], ["rest", "new-a", "half"]]);
  assert.deepEqual(split(balancedShards([...keys].reverse(), durations, 2)), split(balancedShards(keys, durations, 2)));
});

test("Validate's Design seed parts together run every real seed check exactly once", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/validate.yml", import.meta.url), "utf8");
  const parts = workflow.match(/^ {8}part: \[app, (.+)\]$/mu)[1].split(", ");
  assert.deepEqual(parts, parts.map((_, i) => (i + 1) + "/" + parts.length));
  const directory = new URL(".", import.meta.url);
  const loaded = [];
  for (const part of parts) loaded.push((await loadSeedChecks(directory, undefined, { shard: parseShard(part) })).map(check => check.id));
  exactlyOnce(loaded, await seedCheckIds(directory));
  // No filter is the local one-go run: everything, in filename order.
  assert.deepEqual((await loadSeedChecks(directory)).map(check => check.id), await seedCheckIds(directory));
});
