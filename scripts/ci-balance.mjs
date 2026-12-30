// Splits a CI test list across parallel jobs by recorded duration. Used by the
// /next/ seed checks (scripts/df-lift/seed-dispatch.mjs) and the service-host
// tests (packages/project-service-host/vitest.config.ts); pytest's twin is
// ci_shards.py. Recorded seconds only decide balance, never what runs: a stale
// or missing entry can cost speed but cannot drop or repeat a test.

// A new test has no recorded time yet, so it counts as a typical (median) one.
function typicalSeconds(durations) {
  const known = Object.values(durations).sort((a, b) => a - b);
  return known.length ? known[Math.floor(known.length / 2)] : 1;
}

/**
 * Longest first, each to the shard with the least work so far. Returns `total`
 * lists that together hold every key exactly once, each in the given order.
 * The same keys (in any order) and durations always give the same split.
 */
export function balancedShards(keys, durations, total) {
  if (new Set(keys).size !== keys.length) throw new Error("Duplicate key in shard list");
  const typical = typicalSeconds(durations);
  // The floor keeps keys recorded as 0 from all landing in one shard.
  const seconds = key => Math.max(0.1, Object.hasOwn(durations, key) ? durations[key] : typical);
  const loads = Array.from({ length: total }, () => 0);
  const shardOf = new Map();
  for (const key of [...keys].sort((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1))) {
    const target = loads.indexOf(Math.min(...loads));
    shardOf.set(key, target);
    loads[target] += seconds(key);
  }
  return loads.map((_, index) => keys.filter(key => shardOf.get(key) === index));
}
