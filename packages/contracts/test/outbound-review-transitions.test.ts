import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildOutboundReview, type OutboundComparison } from "../src/outbound-review.js";
import { buildOutboundReviewCards } from "../src/outbound-review-cards.js";
import type { TransitionPlanSnapshot } from "../src/outbound-review-transitions.js";

const context = { source: "script", target: "timeline", baseline: "original" };
const neighbor = "Changing a row next to a transition is not proved yet.";
const plan = (change: Partial<TransitionPlanSnapshot> = {}): TransitionPlanSnapshot => ({
  fromRowId: "r13", toRowId: "r14", trackId: "v1", effectIdentity: { name: "Cross Dissolve" },
  requestedDurationFrames: 12, alignment: "center", disposition: "apply", ...change,
});

function input(id: string, built: TransitionPlanSnapshot[], script: TransitionPlanSnapshot[]): OutboundComparison {
  const saved = JSON.parse(readFileSync(new URL(
    `../../../tests/data/review_scenarios/${id}/outbound.json`, import.meta.url), "utf8")) as OutboundComparison;
  return {
    ...saved, resolveChangedRows: [], offlineSourceIds: [],
    baselineManifest: { ...saved.baselineManifest, transitions: built },
    currentManifest: { ...saved.currentManifest, transitions: script },
  };
}

describe("#2067 outbound transition cards", () => {
  it("T1 leaves an unchanged transition out", () => {
    expect(buildOutboundReview(input("O01b", [plan()], [plan()]), context).cards).toEqual([]);
  });

  it.each([
    ["T2 added", [], [plan()], "transition-added", null],
    ["T3 removed", [plan()], [], "transition-removed", null],
    ["T4 changed", [plan()], [plan({ alignment: "left" })], "transition-changed", "Replacing a transition in Resolve is not proved yet."],
    ["T6 handles too short", [], [plan({ disposition: "cut_insufficient_handles" })], "transition-added",
      "The requested transition is too long for the adjacent clips or available handles. Shorten it or choose Cut."],
  ])("%s", (_, built, script, kind, blockedReason) => {
    const review = buildOutboundReview(input("O01b", built, script), context);
    expect(review.cards).toMatchObject([
      { rows: ["r13|r14"], kinds: [kind], blockedReason, disposition: blockedReason ? "blocked" : "selected" },
    ]);
    const conflict = buildOutboundReview({ ...input("O01b", built, script), resolveChangedRows: ["r13|r14"] }, context);
    expect(conflict.cards[0]!.blockedReason).toBe("Resolve changed this row too. Review Resolve changes first.");
  });

  it.each(["C05", "C06"])("T5 blocks %s, which moves or removes a row beside a transition", (id) => {
    const review = buildOutboundReview(input(id, [plan()], []), context);
    expect(review.cards).toMatchObject([{
      rows: ["r11", "r12", "r13"], disposition: "blocked", blockedReason: "Changing a row next to a transition is not proved yet.",
    }]);
    expect(review.plan).toBeNull();
  });

  // #2100
  it("blocks a row the script moved between two joined rows", () => {
    const saved = input("O01b", [plan()], []);
    const blocks = [...saved.currentDocument.activeDraft.blocks];
    const [moved] = blocks.splice(blocks.findIndex(({ id }) => id === "r17"), 1);
    blocks.splice(blocks.findIndex(({ id }) => id === "r14"), 0, moved!);
    const { cards } = buildOutboundReview({ ...saved, currentDocument: { ...saved.currentDocument, activeDraft: { blocks } } }, context);
    expect(cards).toMatchObject([{ rows: ["r17"], kinds: ["rows-moved"], blockedReason: neighbor }]);
  });

  it("blocks the row that took the words of a joined row", () => {
    const saved = input("O01b", [plan()], []);
    const words = saved.currentDocument.activeDraft.blocks.find(({ id }) => id === "r13")!.text!;
    const blocks = saved.currentDocument.activeDraft.blocks.filter(({ id }) => id !== "r13")
      .map((block) => block.id === "r12" ? { ...block, text: `${block.text} ${words}` } : block);
    const { cards } = buildOutboundReview({ ...saved, currentDocument: { ...saved.currentDocument, activeDraft: { blocks } } }, context);
    expect(cards.find(({ rows }) => rows.includes("r12"))).toMatchObject({ disposition: "blocked", blockedReason: neighbor });
  });

  it("blocks rows and dividers beside a transition only Resolve has", () => {
    const saved = input("O01b", [], [plan()]);
    const blocks = saved.currentDocument.activeDraft.blocks.map((block) =>
      ["r12", "r13"].includes(block.id) ? { ...block, text: `${block.text} Again.` } : block);
    const review = buildOutboundReview({
      ...saved, currentDocument: { ...saved.currentDocument, activeDraft: { blocks } },
      cannotUpdateRows: { r13: neighbor, r14: neighbor, "r13|r14": "Replacing a transition in Resolve is not proved yet." },
    }, context);
    expect(review.cards.map(({ rows, disposition, blockedReason }) => [rows[0], disposition, blockedReason])).toEqual([
      ["r12", "selected", null], ["r13", "blocked", neighbor],
      ["r13|r14", "blocked", "Replacing a transition in Resolve is not proved yet."],
    ]);
  });

  it.each([[plan()], []])("blocks both rows of a join, and a transition between two new rows there", (...built) => {
    const saved = input("O01b", built, [plan({ fromRowId: "one", toRowId: "two" })]);
    const old = saved.currentDocument.activeDraft.blocks;
    const gone = old.find(({ id }) => id === "r14")!;
    const review = (blocks: typeof old, script: TransitionPlanSnapshot[]) => buildOutboundReview({
      ...saved, currentDocument: { ...saved.currentDocument, activeDraft: { blocks } },
      currentManifest: { ...saved.currentManifest, transitions: script },
      ...(built.length ? {} : { cannotUpdateRows: { r13: neighbor, r14: neighbor, one: neighbor, two: neighbor } }),
    }, context).cards.map(({ rows, blockedReason }) => [rows.join("+"), blockedReason]);
    expect(review(old.filter((block) => block !== gone)
      .map((block) => block.id === "r15" ? { ...block, text: `${gone.text} ${block.text}` } : block), []))
      .toEqual([["r14", neighbor], ["r15", neighbor]]);
    const added = ["one", "two"].map((id) => ({ ...gone, id, text: `New words ${id}.` }));
    expect(review(old.flatMap((block) => block === gone ? [...added, block] : [block]), [plan({ fromRowId: "one", toRowId: "two" })]))
      .toEqual([["one+two", neighbor], ["one|two", neighbor]]);
  });

  it("keeps a join with the row Resolve changed, which has no card of its own", () => {
    const saved = input("O01b", [], []);
    const old = saved.currentDocument.activeDraft.blocks, gone = old.find(({ id }) => id === "r15")!;
    const blocks = old.filter((block) => block !== gone).map((block) => block.id === "r14" ? { ...block, text: `${block.text} ${gone.text}` } : block);
    const review = (resolveChangedRows: string[]) => buildOutboundReview({ ...saved, resolveChangedRows,
      currentDocument: { ...saved.currentDocument, activeDraft: { blocks } } }, context).cards.map(({ rows, blockedReason }) => [rows[0], blockedReason]);
    expect(review(["r15"])).toEqual([["r14", "Resolve changed this row too. Review Resolve changes first."]]);
    expect(review([])).toEqual([["r14", null]]);
  });

  it.each([1, 2, 4].flatMap((count) => [["r14", "r15", count], ["r15", "r14", count]] as const))("keeps both rows together when only some words join %s to %s (%i)", (from, to, count) => {
    const saved = input("O01b", [], []);
    const text = (id: string) => saved.currentDocument.activeDraft.blocks.find((block) => block.id === id)!.text!.split(" ");
    const down = from < to, moved = down ? text(from).slice(-count) : text(from).slice(0, count);
    const texts: Record<string, string[]> = {
      [from]: down ? text(from).slice(0, -count) : text(from).slice(count),
      [to]: down ? [...moved, ...text(to)] : [...text(to), ...moved],
    };
    const blocks = saved.currentDocument.activeDraft.blocks.map((block) =>
      texts[block.id] ? { ...block, text: texts[block.id]!.join(" ") } : block);
    const { cards } = buildOutboundReview({ ...saved, currentDocument: { ...saved.currentDocument, activeDraft: { blocks } },
      cannotUpdateRows: { r13: neighbor, r14: neighbor } }, context);
    expect(cards.map(({ rows, blockedReason }) => [rows[0], blockedReason])).toEqual([["r14", neighbor], ["r15", neighbor]]);
  });

  it("makes both rows wait when it is unclear whether a word moved", () => {
    const saved = input("O01b", [], []);
    // r13's "The" went up, and another "The" arrived in its place.
    const texts: Record<string, (text: string) => string> = {
      r12: (text) => `${text} The`, r13: (text) => `${text.replace("The ", "")} The end.`,
    };
    const blocks = saved.currentDocument.activeDraft.blocks.map((block) => texts[block.id] ? { ...block, text: texts[block.id]!(block.text!) } : block);
    const { cards } = buildOutboundReview({ ...saved, currentDocument: { ...saved.currentDocument, activeDraft: { blocks } },
      cannotUpdateRows: { r13: neighbor, r14: neighbor } }, context);
    expect(cards.map(({ rows, blockedReason }) => [rows[0], blockedReason])).toEqual([["r12", neighbor], ["r13", neighbor]]);
  });

  it("lets a neighbour go when it only gained a word the blocked row still has", () => {
    const saved = input("O01b", [], []);
    const texts: Record<string, [string, string]> = { r14: ["a slow", "a very slow"], r15: ["in a phrase", "in the phrase"] };
    const blocks = saved.currentDocument.activeDraft.blocks.map((block) =>
      texts[block.id] ? { ...block, text: block.text!.replace(...texts[block.id]!) } : block);
    const { cards } = buildOutboundReview({ ...saved, resolveChangedRows: ["r14"],
      currentDocument: { ...saved.currentDocument, activeDraft: { blocks } } }, context);
    expect(cards.map(({ rows, disposition }) => [rows[0], disposition])).toEqual([["r14", "blocked"], ["r15", "selected"]]);
  });

  it("puts a transition just before its second row and flags a newer choice", () => {
    const review = input("CR-O", [], [plan({ fromRowId: "r17", toRowId: "r18" })]);
    const latest = { ...review.currentDocument, rowTransitions: [{ fromRowId: "r17", toRowId: "r18" }] };
    const { cards } = buildOutboundReviewCards(review, latest);
    expect(cards.map(({ rows }) => rows[0])).toEqual(["r5", "r11", "r17|r18", "r18", "r19"]);
    expect(cards.filter(({ badge }) => badge).map(({ newerRows }) => newerRows)).toEqual([["r17|r18"]]);
  });
});
