import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildOutboundReviewCards,
  type OutboundReviewInput,
} from "../src/outbound-review-cards.js";

function fixture(id: string): OutboundReviewInput {
  return JSON.parse(readFileSync(new URL(
    `../../../tests/data/review_scenarios/${id}/outbound.json`, import.meta.url,
  ), "utf8")) as OutboundReviewInput;
}

function card(rows: string[], kind: string) {
  return { rows, kinds: [kind], disposition: "selected" };
}

function doc(...ids: string[]) {
  return { activeDraft: { blocks: ids.map((id) => ({ id, type: "narration", text: id })) } };
}

function event(eventId: string, blockId: string, startFrame: number) {
  return {
    eventId, kind: "visual", trackId: "V1",
    recordRange: { startFrame, endFrame: startFrame + 10 },
    sourceRange: { startFrame: 0, endFrame: 10 },
    provenance: { blockId, deliveredSourceHash: "media-a" },
    pictureTreatment: { scale: 1 },
  };
}

function synthetic(before: string[], after: string[], baselineEvents = [event("a", "r1", 0)], currentEvents = baselineEvents): OutboundReviewInput {
  return {
    baselineDocument: doc(...before), currentDocument: doc(...after),
    baselineManifest: { events: baselineEvents }, currentManifest: { events: currentEvents },
  };
}

describe("outbound review structural and row-local cards", () => {
  it.each([
    ["C05", [card(["r11", "r12", "r13"], "rows-removed")]],
    ["C06", [card(["r11", "r12", "r13"], "rows-moved")]],
    ["C07", [card(["r5"], "rows-moved")]],
    ["C12", [card(["r8"], "row-edited")]],
    ["C13", [card(["r6"], "row-edited"), card(["r7"], "row-edited")]],
  ] as const)("%s: exact selected card partition and counts", (id, cards) => {
    expect(buildOutboundReviewCards(fixture(id))).toEqual({
      cards, counts: { selected: cards.length, skipped: 0, blocked: 0 },
    });
  });

  it("does not make a card for an unchanged snapshot", () => {
    expect(buildOutboundReviewCards(synthetic(["r1"], ["r1"]))).toEqual({
      cards: [], counts: { selected: 0, skipped: 0, blocked: 0 },
    });
  });

  it("ignores absolute ripple and event ordering but detects a relative clip move", () => {
    const baseline = [event("a", "r1", 10), event("b", "r1", 15), event("c", "r2", 30)];
    const rippled = [event("c", "r2", 80), event("b", "r1", 45), event("a", "r1", 40)];
    expect(buildOutboundReviewCards(synthetic(["r1", "r2"], ["r1", "r2"], baseline, rippled)).cards).toEqual([]);
    const changed = [event("c", "r2", 80), event("b", "r1", 46), event("a", "r1", 40)];
    expect(buildOutboundReviewCards(synthetic(["r1", "r2"], ["r1", "r2"], baseline, changed)).cards)
      .toEqual([card(["r1"], "row-edited")]);
  });

  it("groups adjacent additions but not additions across an unchanged row", () => {
    expect(buildOutboundReviewCards(synthetic(["r1", "r2"], ["a", "b", "r1", "c", "r2"])).cards)
      .toEqual([card(["a", "b"], "rows-added"), card(["c"], "rows-added")]);
  });

  it("detects framing, source range, media and duration independently", () => {
    const baseline = event("a", "r1", 0);
    for (const changed of [
      { ...baseline, pictureTreatment: { scale: 2 } },
      { ...baseline, sourceRange: { startFrame: 1, endFrame: 11 } },
      { ...baseline, provenance: { blockId: "r1", deliveredSourceHash: "media-b" } },
      { ...baseline, recordRange: { startFrame: 0, endFrame: 11 } },
    ]) {
      expect(buildOutboundReviewCards(synthetic(["r1"], ["r1"], [baseline], [changed])).cards)
        .toEqual([card(["r1"], "row-edited")]);
    }
  });

  it("chooses the passage moved later on an equal-length swap", () => {
    expect(buildOutboundReviewCards(synthetic(["a", "b", "c", "d"], ["c", "d", "a", "b"], [], [])).cards)
      .toEqual([card(["a", "b"], "rows-moved")]);
  });
});
