import { buildOutboundReviewCards, type OutboundReviewInput } from "./outbound-review-cards.js";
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

  const grouped = buildOutboundReviewCards(input).cards;
  const changes = grouped.map(({ rows, kinds, cannotUpdate }, order): OutboundChange => {
    const blocked = rows.some(row => conflicts.has(row)) ? resolveFirst
      : rows.some(row => offlineRows.has(row)) ? offline : cannotUpdate ?? null;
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
