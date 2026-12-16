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
