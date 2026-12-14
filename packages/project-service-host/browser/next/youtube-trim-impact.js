// Compare evaluated projections, not source times or display letters.
// A snapshot contains one item per frame, ordered transition or highlight group.
const nonempty = value => typeof value === "string" && value.length > 0;

function indexItems(items) {
  const indexed = new Map();
  for (const item of items) {
    const transition = item.kind === "transition";
    if (!(transition
      ? Array.isArray(item.id) && item.id.length === 2 && nonempty(item.id[0]) && nonempty(item.id[1])
      : (item.kind === "frame" || item.kind === "highlight") && nonempty(item.id))) {
      throw new TypeError("Invalid trim item identity");
    }
    if (item.status === "clipped"
      ? transition || !["in", "out", "both"].includes(item.side)
      : !["active", "inactive"].includes(item.status) || item.side !== undefined) {
      throw new TypeError("Invalid trim item state");
    }
    const key = JSON.stringify([item.kind, item.id]);
    if (indexed.has(key)) throw new TypeError("Duplicate trim item identity");
    indexed.set(key, item);
  }
  return indexed;
}

export function classify(before, after) {
  if (before.status === after.status &&
      (after.status !== "clipped" || before.side === after.side)) return null;
  if (after.status === "inactive") return "excluded";
  if (before.status === "inactive" || after.status === "active") return "restored";
  return "shortened";
}

export function severity(items, changes) {
  if (!changes.length) return null;
  if (items.length && items.every(item => item.status === "inactive")) return "all";
  if (changes.some(change => change.category === "excluded")) return "excluded";
  if (changes.some(change => change.category === "restored")) return "restored";
  return "shortened";
}

const zeroCounts = () => ({ excluded: 0, restored: 0, shortened: 0 });
const state = item => item.status === "clipped"
  ? { status: item.status, side: item.side }
  : { status: item.status };

// The caller must supply the same set of normalized identities on both sides.
// Invalid snapshots are programmer errors, not evidence of trim exclusions.
export function compareTrim(before, after, enabled = true) {
  if (!enabled) return { preview: { status: "disabled", warning: false }, notice: null };
  const prior = indexItems(before);
  const next = indexItems(after);
  if (prior.size !== next.size || [...next.keys()].some(key => !prior.has(key))) {
    throw new TypeError("Trim snapshots must contain the same identities");
  }

  const changes = [];
  const counts = zeroCounts();
  const byKind = { frame: zeroCounts(), transition: zeroCounts(), highlight: zeroCounts() };
  // Sorting the compound keys makes details independent of snapshot order.
  for (const key of [...next.keys()].sort()) {
    const item = next.get(key);
    const previous = prior.get(key);
    const category = classify(previous, item);
    if (!category) continue;
    changes.push({
      kind: item.kind,
      id: item.kind === "transition" ? [...item.id] : item.id,
      category,
      before: state(previous),
      after: state(item),
    });
    counts[category]++;
    byKind[item.kind][category]++;
  }

  const level = severity(after, changes);
  if (level === null) return { preview: { status: "unchanged", warning: false }, notice: null };
  const notice = { severity: level, counts, byKind, changes };
  return { preview: { status: "changed", warning: counts.excluded > 0, impact: notice }, notice };
}
