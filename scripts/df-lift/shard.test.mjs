import assert from "node:assert/strict";
import { test } from "node:test";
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
