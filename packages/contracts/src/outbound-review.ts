import { outboundCardsAndEdits, type OutboundEdits, type OutboundReviewCard, type OutboundReviewInput } from "./outbound-review-cards.js";
import {
  freezeOutbound, outboundHash, selectOutbound, type OutboundChange, type OutboundPlan,
} from "./selective-outbound.js";

/** outboundReviewInput from three_way_compare_cli --outbound. */
export interface OutboundComparison extends OutboundReviewInput {
  readonly resolveChangedRows: readonly string[];
  /** Rows whose "Keep current script" no longer matches Resolve. They need a new inbound review. */
  readonly staleCorrections?: readonly string[];
  readonly offlineSourceIds: readonly string[];
}

const resolveFirst = "Resolve changed this row too. Review Resolve changes first.";
const offline = "Media for this change is offline.";

/**
 * Block what can't be sent without a blocked change (#2100). One script edit can change several
 * rows: a join, a split or a moved passage. Sending part of it would lose or repeat words.
 */
function sendTogether(cards: readonly OutboundReviewCard[], reasons: readonly (string | null)[],
  seeds: ReadonlyMap<string, string>, { together, placed }: OutboundEdits): (string | null)[] {
  const rowed = cards.map(({ kinds }) => kinds.some((kind) => kind !== "marker" && kind !== "music"));
  let groups: Set<string>[] = [];
  for (const link of [...cards.filter((_, index) => rowed[index]).map(({ rows }) => rows), ...together]) {
    const joined = groups.filter((group) => link.some((row) => group.has(row)));
    groups = [...groups.filter((group) => !joined.includes(group)), new Set([...link, ...joined.flatMap((group) => [...group])])];
  }
  const waits = new Map<string, string>();
  for (const group of groups) {
    const found = [...[...group].map((row) => seeds.get(row)),
      ...cards.map(({ rows }, index) => rowed[index] && rows.some((row) => group.has(row)) ? reasons[index] : null)]
      .filter((reason): reason is string => Boolean(reason)).sort();
    const first = [resolveFirst, offline].find((reason) => found.includes(reason)) ?? found[0];
    if (first) for (const row of group) waits.set(row, first);
  }
  return cards.map(({ rows, kinds }, index) => {
    if (reasons[index] || !rowed[index]) return reasons[index] ?? null;
    // Nor can a transition go beside a new or moved row that waits.
    const near = kinds.includes("transition-added") || kinds.includes("transition-changed")
      ? [...rows, ...rows[0]!.split("|").filter((row) => placed.has(row))] : rows;
    return near.map((row) => waits.get(row)).find((reason) => reason !== undefined) ?? null;
  });
}

/** Keep each grouped card atomic, including a structural edit sharing a music owner. */
export function buildOutboundReview(
  input: OutboundComparison,
  context: Pick<OutboundPlan, "source" | "target" | "baseline">,
  selection: readonly string[] | "safe" | "clear" = "safe",
  /** Rows skipped in the last finished update, from outbound-review-memory. */
  skippedLastUpdate: readonly string[] = [],
) {
  const conflicts = new Set(input.resolveChangedRows);
  const missing = new Set(input.offlineSourceIds);
  const offlineRows = new Set<string>();
  for (const { provenance } of input.currentManifest.events) {
    if (provenance.sourceId && missing.has(provenance.sourceId)) offlineRows.add(provenance.blockId);
  }

  // A moved bed's card is owned by its baseline row, while its current
  // source provenance belongs to the new row.
  const baselineBeds = new Map(input.baselineManifest.events
    .filter(event => event.kind === "music" || (event.kind === "resolve_clip" && event.trackRole === "music"))
    .map(event => [event.eventId, event.music?.startRowId ?? event.provenance.blockId]));
  for (const event of input.currentManifest.events) {
    if ((event.kind === "music" || (event.kind === "resolve_clip" && event.trackRole === "music")) &&
        event.provenance.sourceId && missing.has(event.provenance.sourceId)) {
      const owner = baselineBeds.get(event.eventId);
      if (owner) offlineRows.add(owner);
    }
  }

  const { cards: grouped, edits } = outboundCardsAndEdits(input);
  const seeds = new Map([...edits.refused, ...[...offlineRows].map((row) => [row, offline] as const),
    ...[...conflicts].map((row) => [row, resolveFirst] as const)]);
  const reasons = sendTogether(grouped, grouped.map(({ rows, cannotUpdate }) => rows.some(row => conflicts.has(row)) ? resolveFirst
      : rows.some(row => offlineRows.has(row)) ? offline : cannotUpdate ?? null), seeds, edits);
  const changes = grouped.map(({ rows, kinds }, order): OutboundChange => {
    const blocked = reasons[order] ?? null;
    const kind = kinds.length > 1 ? "structural"
      : kinds[0] === "music" ? "spanning-audio"
      : kinds[0] === "row-edited" ? "cut" : "structural";
    return {
      id: outboundHash({ rows, kinds }), order, kind, blocked,
      edits: rows.map(rowId => {
        const items = (input.resolveCorrections ?? []).filter(item => item.rows.includes(rowId))
          .flatMap(item => item.resolveItemIds);
        return { rowId, kinds: kinds.join(","), ...(items.length ? { resolveItemIds: items.join(",") } : {}) };
      }),
    };
  });
  const chosen = selectOutbound(changes, selection);
  // Empty, cleared and fully blocked reviews are readable but cannot be frozen.
  const plan = chosen.changeIds.length ? freezeOutbound(changes, chosen, context) : null;
  const counts = { selected: 0, skipped: 0, blocked: 0 };
  const cards = grouped.map(({ rows, kinds }, index) => {
    const { id, blocked } = changes[index]!;
    const disposition: OutboundPlan["changes"][number]["disposition"] =
      plan?.changes[index]?.disposition ?? (blocked ? "blocked" : "skipped");
    counts[disposition]++;
    return {
      id, rows, kinds, disposition, blockedReason: blocked,
      ...(rows.some(row => skippedLastUpdate.includes(row)) ? { skippedLastUpdate: true as const } : {}),
    };
  });
  return { cards, counts, plan };
}
