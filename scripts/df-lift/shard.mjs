// CI sharding helpers for the lift drift check (GitHub Pro, 2026-12-15): split a long sequential check
// across parallel jobs. "i/N" picks every N-th item starting at item i (1-based),
// so each item lands in exactly one shard and the union of all shards is the whole.

// "2/4" -> { index: 2, total: 4 }; undefined or "" -> null (no sharding).
export function parseShard(value) {
  if (value === undefined || value === "") return null;
  const match = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(String(value));
  if (!match) throw new Error("Invalid shard (expected i/N): " + value);
  const index = Number(match[1]), total = Number(match[2]);
  if (index > total) throw new Error("Shard index above total: " + value);
  return { index, total };
}

// Keeps the keys (in their given order) that belong to the shard. No shard -> all.
export function shardKeys(keys, shard) {
  if (!shard) return [...keys];
  return keys.filter((_, position) => position % shard.total === shard.index - 1);
}
