import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { buildOutboundReview, type OutboundComparison } from "../src/outbound-review.js";
import { executeOutbound, outboundCounts, startOutbound } from "../src/selective-outbound.js";

const context = { source: "script", target: "timeline", baseline: "original" };

function reviewInput(id: string, resolveChangedRows: string[] = []): OutboundComparison {
  const folder = new URL(`../../../tests/data/review_scenarios/${id}/`, import.meta.url);
  const read = <T>(name: string) => JSON.parse(readFileSync(new URL(name, folder), "utf8")) as T;
  return {
    ...read<OutboundComparison>("outbound.json"), resolveChangedRows,
    offlineSourceIds: ["CR-O", "O09"].includes(id) ? read<{ offline: string[] }>("future.json").offline : [],
  };
}

it("freezes a new row and its music bed as one atomic change, or leaves it clear or blocked", () => {
  const row = { id: "r1", type: "narration", text: "Original" };
  const added = { id: "rNew", type: "narration", text: "New" };
  const input: OutboundComparison = {
    baselineDocument: { activeDraft: { blocks: [row] } },
    currentDocument: { activeDraft: { blocks: [row, added] } },
    baselineManifest: { events: [] },
    currentManifest: { events: [{
      eventId: "new-bed", kind: "music", trackId: "A2",
      recordRange: { startFrame: 10, endFrame: 20 },
      sourceRange: { startFrame: 0, endFrame: 10 },
      provenance: { blockId: "rNew", sourceId: "music-source", deliveredSourceHash: "music-hash" },
      music: { startRowId: "rNew", endRowId: "rNew", gainDb: -12, requestedEndFrame: 20 },
    }] },
    resolveChangedRows: [], offlineSourceIds: [],
  };
  const review = buildOutboundReview(input, context);
  const id = review.cards[0]!.id;
  expect(review.cards).toEqual([{
    id, rows: ["rNew"], kinds: ["music", "rows-added"], disposition: "selected", blockedReason: null,
  }]);
  expect(review.counts).toEqual({ selected: 1, skipped: 0, blocked: 0 });
  expect(review.plan!.changes).toEqual([{
    disposition: "selected",
    change: { id, order: 0, kind: "structural", blocked: null, edits: [{ rowId: "rNew", kinds: "music,rows-added" }] },
  }]);
  expect(outboundCounts(review.plan!)).toEqual(review.counts);
  expect(Object.isFrozen(review.plan!.changes[0]!.change.edits[0])).toBe(true);
  expect(buildOutboundReview(input, context, [id])).toEqual(review);
  const cleared = buildOutboundReview(input, context, "clear");
  expect(cleared).toEqual({
    cards: [{ ...review.cards[0]!, disposition: "skipped" }],
    counts: { selected: 0, skipped: 1, blocked: 0 }, plan: null,
  });
  const offline = { ...input, offlineSourceIds: ["music-source"] };
  const blocked = buildOutboundReview(offline, context);
  expect(blocked).toEqual({
    cards: [{ ...review.cards[0]!, disposition: "blocked", blockedReason: "Media for this change is offline." }],
    counts: { selected: 0, skipped: 0, blocked: 1 }, plan: null,
  });
  expect(buildOutboundReview(offline, context, "clear")).toEqual(blocked);
  expect(() => buildOutboundReview(offline, context, [id])).toThrow(/blocked/);
});

it("C17a gives Resolve priority and cannot create a plan", () => {
  const input = reviewInput("C17a", ["r15"]);
  const review = buildOutboundReview(input, context);
  expect(review.cards[0]).toMatchObject({
    rows: ["r15"], disposition: "blocked",
    blockedReason: "Resolve changed this row too. Review Resolve changes first.",
  });
  expect(review.plan).toBeNull();
  expect(() => buildOutboundReview(input, context, [review.cards[0]!.id])).toThrow(/blocked/);
});

it("CR-O counts cards, keeps C05 atomic and preserves blocked cards when cleared", () => {
  const input = reviewInput("CR-O");
  const review = buildOutboundReview(input, context);
  expect(review.counts).toEqual({ selected: 3, skipped: 0, blocked: 1 });
  expect(outboundCounts(review.plan!)).toEqual(review.counts);
  expect(review.cards[3]).toMatchObject({
    rows: ["r19"], disposition: "blocked", blockedReason: "Media for this change is offline.",
  });
  expect(buildOutboundReview(input, context, "clear").counts).toEqual({
    selected: 0, skipped: 3, blocked: 1,
  });
  const partial = buildOutboundReview(input, context, [review.cards[1]!.id]);
  expect(partial.counts).toEqual({ selected: 1, skipped: 2, blocked: 1 });
  expect(partial.plan!.changes[1]!.change.edits.map(edit => edit.rowId)).toEqual(["r11", "r12", "r13"]);
  expect(buildOutboundReview({ ...input, resolveChangedRows: ["r12"] }, context)
    .cards[1]!.disposition).toBe("blocked");
});

it("O09 verifies C09, C05 and C01 without attempting C16", async () => {
  const plan = buildOutboundReview(reviewInput("O09"), context).plan!;
  let attempt = startOutbound(plan);
  let fingerprint = context.baseline;
  const applied: string[] = [];
  const result = await executeOutbound({
    exclusive: work => work(), load: () => Promise.resolve(attempt),
    save: next => { attempt = next; return Promise.resolve(); },
  }, {
    observe: () => Promise.resolve({ ...context, fingerprint }),
    apply: change => {
      applied.push(String(change.edits[0]!.rowId));
      const before = fingerprint;
      fingerprint = change.id;
      return Promise.resolve({ plan: plan.hash, change: change.id, target: context.target, before, after: fingerprint });
    },
    verify: (receipt, change) => Promise.resolve(
      receipt.change === change.id && applied.includes(String(change.edits[0]!.rowId)),
    ),
    reconcile: () => Promise.resolve("unknown" as const),
  });
  expect(applied).toEqual(["r5", "r11", "r18"]);
  expect(result.outcomes.map(item => item.status)).toEqual(["verified", "verified", "verified", "blocked"]);
  expect(result.outcomes[3]!.receipt).toBeNull();
});

it("C15c blocks the old owner when its moved music source is offline", () => {
  const input = { ...reviewInput("C15c"), offlineSourceIds: ["src-harbor-tide-bed"] };
  const review = buildOutboundReview(input, context);
  expect(review.cards).toMatchObject([{ rows: ["r8"], kinds: ["music"], disposition: "blocked", blockedReason: "Media for this change is offline." }]);
  expect(review.counts).toEqual({ selected: 0, skipped: 0, blocked: 1 });
  expect(review.plan).toBeNull();
  expect(() => buildOutboundReview(input, context, [review.cards[0]!.id])).toThrow(/blocked/);
});

it("C15c honors a Resolve music slip before offline and leaves unchanged music alone", () => {
  const input = reviewInput("C15c", ["r8"]);
  const normal = buildOutboundReview(reviewInput("C15c"), context);
  expect(normal.counts).toEqual({ selected: 1, skipped: 0, blocked: 0 });
  expect(normal.plan).not.toBeNull();
  const slipped = buildOutboundReview({ ...input, offlineSourceIds: ["src-harbor-tide-bed"] }, context);
  expect(slipped.cards).toMatchObject([{ rows: ["r8"], disposition: "blocked", blockedReason: "Resolve changed this row too. Review Resolve changes first." }]);
  expect(slipped.counts).toEqual({ selected: 0, skipped: 0, blocked: 1 });
  expect(slipped.plan).toBeNull();
});
