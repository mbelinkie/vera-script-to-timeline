import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildOutboundReview, type OutboundComparison } from "../src/outbound-review.js";
import type { ResolveCorrection } from "../src/outbound-review-cards.js";

const context = { source: "script", target: "timeline", baseline: "original" };
function input(id: string, resolveCorrections: ResolveCorrection[]): OutboundComparison {
  const saved = JSON.parse(readFileSync(new URL(
    `../../../tests/data/review_scenarios/${id}/outbound.json`, import.meta.url), "utf8")) as OutboundComparison;
  return { ...saved, resolveChangedRows: [], offlineSourceIds: [], resolveCorrections };
}
const kept = (rows: string[], change: Partial<ResolveCorrection> = {}): ResolveCorrection =>
  ({ rows, resolveItemIds: ["native-1"], afterRowId: null, cannotUpdate: null, ...change });

describe("#2067 Keep current script in the next outbound review", () => {
  it("adds a Selected card, and tells the update which clips to put back", () => {
    const review = buildOutboundReview(input("O01b", [kept(["r7"])]), context);
    expect(review.cards).toMatchObject([{ rows: ["r7"], kinds: ["resolve-correction"], disposition: "selected" }]);
    expect(review.plan!.changes[0]!.change.edits).toEqual([
      { rowId: "r7", kinds: "resolve-correction", resolveItemIds: "native-1" },
    ]);
  });

  it("shares one card with the script's own change to that row (C17a)", () => {
    const review = buildOutboundReview(input("C17a", [kept(["r15"])]), context);
    expect(review.cards).toMatchObject([{ rows: ["r15"], kinds: ["resolve-correction", "row-edited"], disposition: "selected" }]);
  });

  it("places clips from a gap after the row they follow", () => {
    const review = buildOutboundReview(input("CR-O", [kept(["r5b"], { afterRowId: "r5" }), kept(["r0b"])]), context);
    expect(review.cards.map(({ rows }) => rows[0])).toEqual(["r0b", "r5", "r5b", "r11", "r18", "r19"]);
  });

  it("says why one can't be carried out yet", () => {
    const review = buildOutboundReview(input("O01b", [kept(["r13|r14"], { cannotUpdate: "Not proved." })]), context);
    expect(review.cards).toMatchObject([{ rows: ["r13|r14"], disposition: "blocked", blockedReason: "Not proved." }]);
    expect(review.plan).toBeNull();
  });

  it("gives a correction's own reason before the general one, as Python does", () => {
    const saved = input("O01b", [kept(["r13"], { cannotUpdate: "Its own reason." })]);
    const review = buildOutboundReview({
      ...saved, cannotUpdateRows: { r13: "The general reason." },
      currentDocument: { ...saved.currentDocument, activeDraft: { blocks: saved.currentDocument.activeDraft.blocks
        .map((block) => block.id === "r13" ? { ...block, text: `${block.text} Again.` } : block) } },
    }, context);
    expect(review.cards).toMatchObject([{ rows: ["r13"], blockedReason: "Its own reason." }]);
  });
});
