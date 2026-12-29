import { describe, expect, it } from "vitest";

import type {
  ContributionCutoff, ContributionLocation, ContributionPage, ContributionRecord, ContributionText,
} from "../src/contribution-evidence.js";
import {
  projectContributions, type ContributionProjectionRequest, type CurrentContributionTarget,
} from "../src/contribution-projection.js";

const start: ContributionCutoff = { liveSequence: 0, documentRevision: 0, commentRevision: 0 };
const cutoff: ContributionCutoff = { liveSequence: 20, documentRevision: 20, commentRevision: 20 };
const script = (collection = "row", parentId: string | null = null, index = 0): ContributionLocation =>
  ({ surface: "script", collection, parentId, sectionId: null, index });
const stash = (collection = "row", parentId: string | null = null): ContributionLocation =>
  ({ surface: "stash", collection, parentId, sectionId: "section", index: 0 });

function words(...items: [string, string][]): ContributionText {
  let value = "";
  const tokens = items.map(([id, word]) => {
    if (value) value += " ";
    const startOffset = value.length;
    value += word;
    return { id, startOffset, endOffset: value.length };
  });
  return { value, tokens };
}
type Entity = Extract<ContributionRecord["evidence"], { kind: "entity" }>;
function event(position: number, actorId: string, semanticId: string, changeKind: ContributionRecord["changeKind"],
  evidence: Partial<Entity>, options: Partial<Omit<ContributionRecord, "evidence">> = {}): ContributionRecord {
  return { sourceCursor: { stream: "live", position, ordinal: 0 }, actorId, semanticId, changeKind,
    occurredAt: "2026-11-29T12:00:00.000Z", origin: "user", targetKind: "script", ...options,
    evidence: { kind: "entity", fields: [], before: script(), after: script(), beforeContentId: null,
      afterContentId: null, beforeText: null, afterText: null, ...evidence } };
}
function target(semanticId: string, location: ContributionLocation, extra: Partial<CurrentContributionTarget> = {}):
  CurrentContributionTarget {
  return { semanticId, collection: location.collection, location, state: "present", ...extra };
}
function page(records: ContributionRecord[], options: Partial<ContributionPage> = {}): ContributionPage {
  return { boundaryToken: "frozen", cutoff, records, coverage: "complete", gaps: [], nextPageToken: null, ...options };
}
function project(records: ContributionRecord[], current: CurrentContributionTarget[],
  options: Partial<ContributionProjectionRequest> = {}) {
  return projectContributions({ pages: [page(records)], current, selfActorId: "me", reviewed: start,
    window: { includeSelf: false }, showRemoved: true, ...options });
}

describe("trusted contribution projection", () => {
  it("attributes independent current words to their latest editor without painting unchanged words or a move", () => {
    const before = words(["a", "Hello"], ["b", "world"]);
    const dana = words(["a", "Hello"], ["d", "wet"], ["b", "world"]);
    const jonah = words(["a", "Hello"], ["d", "wet"], ["b", "world"], ["j", "today"]);
    const records = [
      event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: before, afterText: dana }),
      event(2, "Jonah", "row", "modified", { fields: ["text"], beforeText: dana, afterText: jonah }),
      event(3, "Dana", "row", "moved", { before: script(), after: stash(), beforeText: jonah, afterText: jonah },
        { targetKind: "stash" }),
    ];
    const result = project(records, [target("row", stash(), { text: jonah })]);
    expect(result.pendingCount).toBe(3);
    expect(result.visibleReferences.map(ref => [ref.actorId, ref.parts.map(part => [part.part, part.state, part.interval])]))
      .toEqual([
        ["Dana", [["word:d", "current", { startOffset: 6, endOffset: 9 }]]],
        ["Jonah", [["word:j", "current", { startOffset: 16, endOffset: 21 }]]],
        ["Dana", [["location", "current", null]]],
      ]);
    expect(result.visibleReferences[0]?.parts[0]?.location).toEqual(stash());
    expect(result.coverage).toBe("complete");
  });

  it("reserves a verified token match before text-only edge matching, so a prepended duplicate word is attributed", () => {
    const before = words(["a", "go"]);
    const after = words(["n", "go"], ["a", "go"]);
    const records = [event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: before, afterText: after })];
    const result = project(records, [target("row", script(), { text: after })]);
    expect(result.pendingCount).toBe(1);
    expect(result.visibleReferences.map(ref => ref.parts.map(part => [part.part, part.state, part.interval])))
      .toEqual([[["word:n", "current", { startOffset: 0, endOffset: 2 }]]]);
    expect(result.coverage).toBe("complete");
  });

  it("does not match equal words across a verified token, so a fresh word after a kept word keeps its attribution", () => {
    const before = words(["a", "go"], ["s", "stay"]);
    const after = words(["s", "stay"], ["n", "go"]);
    const records = [event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: before, afterText: after })];
    const result = project(records, [target("row", script(), { text: after })]);
    expect(result.visibleReferences.map(ref => ref.parts.map(part => [part.part, part.state, part.interval])))
      .toEqual([[["word:a", "removed", { startOffset: 0, endOffset: 2 }], ["word:n", "current", { startOffset: 5, endOffset: 7 }]]]);
    // An equal word inside the same bounded run is still an unchanged regenerated token.
    const rekeyed = words(["s", "stay"], ["n", "go"]);
    const same = project([event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: words(["s", "stay"], ["a", "go"]), afterText: rekeyed })],
      [target("row", script(), { text: rekeyed })]);
    expect(same.visibleReferences.flatMap(ref => ref.parts.map(part => part.part))).toEqual(["field:text"]);
  });

  it("treats a retained ID with a different word as an edit and never pairs the original word with a fresh copy", () => {
    // The original ID stays on the new word. The fresh trailing `stay` is a new word, not the old one.
    const before = words(["s", "stay"]);
    const after = words(["s", "stop"], ["n", "stay"]);
    const result = project([event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: before, afterText: after })],
      [target("row", script(), { text: after })]);
    expect(result.visibleReferences.map(ref => ref.parts.map(part => [part.part, part.state, part.interval]))).toEqual([[
      ["word:s", "removed", { startOffset: 0, endOffset: 4 }],
      ["word:s", "current", { startOffset: 0, endOffset: 4 }],
      ["word:n", "current", { startOffset: 5, endOffset: 9 }],
    ]]);
  });

  it("matches no words by text when the verified anchors are reordered", () => {
    const before = words(["a", "alpha"], ["g", "go"], ["b", "beta"]);
    const after = words(["b", "beta"], ["n", "go"], ["a", "alpha"]);
    const result = project([event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: before, afterText: after })],
      [target("row", script(), { text: after })]);
    expect(result.visibleReferences.map(ref => ref.parts.map(part => [part.part, part.state]))).toEqual([[
      ["word:g", "removed"], ["word:n", "current"],
    ]]);
  });

  it("never lets one regenerated word consume both copies of a repeated word", () => {
    const before = words(["a", "go"]);
    const after = words(["x", "go"], ["y", "go"]);
    const result = project([event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: before, afterText: after })],
      [target("row", script(), { text: after })]);
    // One addition is known, but either copy could have been prepended.
    expect(result.visibleReferences.map(ref => ref.parts.map(part => [part.part, part.state, part.interval])))
      .toEqual([[["word:y", "unknown", null]]]);
  });

  it("keeps a located text-field part when a text edit leaves every word token unchanged", () => {
    const before = words(["a", "please"], ["b", "go"], ["c", "now"]);
    const after: ContributionText = { value: "please [go] now", tokens: [
      { id: "a", startOffset: 0, endOffset: 6 }, { id: "b", startOffset: 8, endOffset: 10 },
      { id: "c", startOffset: 12, endOffset: 15 }] };
    const records = [event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: before, afterText: after })];
    const result = project(records, [target("row", script(), { text: after })]);
    expect(result.coverage).toBe("complete");
    expect(result.visibleReferences.map(ref => ref.parts.map(part => [part.part, part.state, part.location])))
      .toEqual([[["field:text", "current", script()], ["field:text", "current", script()]]]);
  });

  it("does not keep a punctuation-only text part current after a later word edit removes the punctuation", () => {
    const before = words(["a", "please"], ["b", "go"], ["c", "now"]);
    const bracketed: ContributionText = { value: "please [go] now", tokens: [
      { id: "a", startOffset: 0, endOffset: 6 }, { id: "b", startOffset: 8, endOffset: 10 },
      { id: "c", startOffset: 12, endOffset: 15 }] };
    const stop = words(["a", "please"], ["n", "stop"], ["c", "now"]);
    const records = [
      event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: before, afterText: bracketed }),
      event(2, "Jonah", "row", "modified", { fields: ["text"], beforeText: bracketed, afterText: stop }),
    ];
    const result = project(records, [target("row", script(), { text: stop })]);
    expect(result.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
    expect(result.visibleReferences.map(ref => [ref.actorId, ref.parts.map(part => [part.part, part.state])]))
      .toEqual([["Jonah", [["word:b", "removed"], ["word:n", "current"]]]]);
    // While the punctuation is still in the current text, Dana's part stays current.
    const kept = project(records.slice(0, 1), [target("row", script(), { text: bracketed })]);
    expect(kept.visibleReferences.map(ref => ref.parts.map(part => [part.part, part.state])))
      .toEqual([[["field:text", "current"], ["field:text", "current"]]]);
    expect(kept.overwrittenSummaries).toEqual([]);
  });

  it("counts an atomic reorder once when one swapped row is also edited, keeping the text edit as evidence", () => {
    const before = words(["a", "Hello"]);
    const after = words(["a", "Hello"], ["n", "there"]);
    const records = [
      event(1, "Dana", "A", "modified", { fields: ["text", "order"], before: script("row", null, 0), after: script("row", null, 1),
        beforeText: before, afterText: after }),
      event(1, "Dana", "B", "reordered", { before: script("row", null, 1), after: script("row", null, 0) },
        { sourceCursor: { stream: "live", position: 1, ordinal: 1 } }),
    ];
    const result = project(records, [target("A", script("row", null, 1), { text: after }), target("B", script("row", null, 0))]);
    expect(result.pendingCount).toBe(1);
    expect(result.rangeCount).toBe(1);
    expect(result.visibleReferences).toHaveLength(1);
    expect(result.visibleReferences[0]?.records).toHaveLength(2);
    expect(result.visibleReferences[0]?.parts.map(part => [part.semanticId, part.part, part.state]))
      .toEqual([["A", "location", "current"], ["A", "word:n", "current"], ["B", "location", "current"]]);
  });

  it("navigates an atomic reorder to the surviving row after its original representative moves to Stash", () => {
    const a0 = script("row", null, 0);
    const a1 = script("row", null, 1);
    const b1 = script("row", null, 1);
    const b0 = script("row", null, 0);
    const swap = [
      event(1, "Dana", "A", "reordered", { before: a0, after: a1 }),
      event(1, "Dana", "B", "reordered", { before: b1, after: b0 },
        { sourceCursor: { stream: "live", position: 1, ordinal: 1 } }),
    ];
    const original = project(swap, [target("A", a1), target("B", b0)]).visibleReferences[0]!;
    expect(original).toMatchObject({ semanticId: "A", targetKind: "script",
      referenceId: JSON.stringify(["live", 1]) + ":move" });
    const records = [...swap, event(2, "me", "A", "moved",
      { before: a1, after: stash() }, { targetKind: "stash" })];
    const current = [
      target("A", stash(), { label: "Stashed A" }),
      target("B", b0, { label: "Surviving row B" }),
    ];
    for (const showRemoved of [true, false]) {
      const result = project(records, current, { showRemoved, actorId: "Dana" });
      expect(result).toMatchObject({ pendingCount: 1, rangeCount: 1,
        contributors: [{ actorId: "Dana", count: 1 }] });
      expect(result.visibleReferences).toHaveLength(1);
      expect(result.visibleReferences[0]).toMatchObject({
        ...swap[1], referenceId: original.referenceId, label: "Surviving row B", removed: false,
        parts: [{ semanticId: "B", collection: "row", part: "location", state: "current", location: b0 }],
        records: swap,
      });
      expect(result.visibleReferences[0]!.parts).toHaveLength(1);
      expect(result.overwrittenSummaries).toEqual([
        expect.objectContaining({ referenceId: original.referenceId, actorId: "Dana", records: swap }),
      ]);
    }
  });

  it("pages removed and overwritten summaries with the references while global counts and the cutoff stay frozen", () => {
    const big: ContributionCutoff = { liveSequence: 600, documentRevision: 0, commentRevision: 0 };
    const records = Array.from({ length: 501 }, (_, index) =>
      event(index + 1, "Jonah", "row" + index, "removed", { before: script(), after: null }));
    const request = (options: Partial<ContributionProjectionRequest>) => project(records, [],
      { pages: [page(records, { cutoff: big })], ...options });
    const first = request({ limit: 1 });
    expect(first.removedSummaries.map(summary => summary.referenceId)).toEqual([first.visibleReferences[0]!.referenceId]);
    expect(first.overwrittenSummaries).toEqual([]);
    expect(first).toMatchObject({ pendingCount: 501, rangeCount: 501, cutoff: big });
    const next = request({ limit: 1, afterReferenceId: first.nextReferenceId! });
    expect(next.removedSummaries).toHaveLength(1);
    expect(next.removedSummaries[0]?.referenceId).not.toBe(first.removedSummaries[0]?.referenceId);
    expect(next).toMatchObject({ pendingCount: 501, cutoff: big, boundaryToken: first.boundaryToken });
    const seen = new Set<string>();
    let cursor: string | undefined, pages = 0;
    do {
      const result = request(cursor === undefined ? { limit: 500 } : { limit: 500, afterReferenceId: cursor });
      expect(result.removedSummaries.length).toBeLessThanOrEqual(500);
      expect(result.removedSummaries).toHaveLength(result.visibleReferences.length);
      for (const summary of result.removedSummaries) seen.add(summary.referenceId);
      cursor = result.nextReferenceId ?? undefined; pages++;
    } while (cursor !== undefined);
    expect([seen.size, pages]).toEqual([501, 2]);
  });

  it("pages overwrite-only units and a visible reference one at a time, each exactly once", () => {
    const base = words(["a", "Hello"]);
    const mid = words(["a", "Hello"], ["b", "wet"]);
    const last = words(["a", "Hello"], ["c", "dry"]);
    const records: ContributionRecord[] = [];
    const current: CurrentContributionTarget[] = [];
    for (const [index, row] of ["r1", "r2", "r3"].entries()) {
      // Dana's pending word is replaced by the reviewer (self), so only a summary remains.
      records.push(event(index === 0 ? 1 : index + 2, "Dana", row, "modified", { fields: ["text"], beforeText: base, afterText: mid }));
      records.push(event(10 + index, "me", row, "modified", { fields: ["text"], beforeText: mid, afterText: last }));
      current.push(target(row, script(), { text: last }));
    }
    records.push(event(2, "Jonah", "v", "modified", { fields: ["text"], beforeText: base, afterText: mid }));
    current.push(target("v", script(), { text: mid }));
    const pages: [string[], string[]][] = [];
    let cursor: string | undefined;
    do {
      const result = project(records, current, cursor === undefined ? { limit: 1 } : { limit: 1, afterReferenceId: cursor });
      expect(result).toMatchObject({ pendingCount: 4, rangeCount: 4, cutoff, boundaryToken: "frozen",
        contributors: [{ actorId: "Dana", count: 0 }, { actorId: "Jonah", count: 1 }] });
      pages.push([result.overwrittenSummaries.map(summary => summary.actorId + summary.referenceId),
        result.visibleReferences.map(ref => ref.actorId + ref.referenceId)]);
      cursor = result.nextReferenceId ?? undefined;
    } while (cursor !== undefined && pages.length < 10);
    expect(pages.map(([summaries, refs]) => [summaries.length, refs.length])).toEqual([[1, 0], [0, 1], [1, 0], [1, 0]]);
    const summaryIds = pages.flatMap(([summaries]) => summaries);
    expect(new Set(summaryIds).size).toBe(3);
    expect(new Set(pages.flatMap(([, refs]) => refs)).size).toBe(1);
    // A single large page returns all of them once.
    const all = project(records, current, { limit: 500 });
    expect(all).toMatchObject({ pendingCount: 4, rangeCount: 4, cutoff, boundaryToken: "frozen",
      contributors: [{ actorId: "Dana", count: 0 }, { actorId: "Jonah", count: 1 }] });
    expect([all.overwrittenSummaries.length, all.visibleReferences.length, all.nextReferenceId]).toEqual([3, 1, null]);
    for (const actorId of ["Dana", "Jonah"]) {
      const filtered = project(records, current, { actorId, showRemoved: false, limit: 1 });
      expect(filtered.contributors).toEqual(all.contributors);
      expect(filtered).toMatchObject({ pendingCount: 4, rangeCount: 4, cutoff, boundaryToken: "frozen" });
    }
  });

  it("places each removed row among the rows there now, whatever left or arrived since", () => {
    const gone = (at: number, id: string, index: number, beforePrevious: string | null, actor = "Dana") =>
      event(at, actor, id, "removed", { before: script("row", null, index), after: null, beforePrevious });
    const places = (records: ContributionRecord[], current: CurrentContributionTarget[] = []) =>
      Object.fromEntries(project(records, current).visibleReferences.flatMap(ref => ref.parts)
        .filter(part => part.part === "entity").map(part => [part.semanticId, part.former]));
    // Rows a to g. f goes, then b: f still stands after e.
    expect(places([gone(1, "f", 5, "e"), gone(2, "b", 1, "a")])).toEqual({ f: { after: "e", order: 0 }, b: { after: "a", order: 0 } });
    // b, c and d go in different orders, one of them by the reader. They keep the order they stood in.
    const stood = { b: { after: "a", order: 0 }, d: { after: "a", order: 2 } };
    expect(places([gone(1, "c", 2, "b", "me"), gone(2, "b", 1, "a"), gone(3, "d", 1, "a")])).toEqual(stood);
    expect(places([gone(1, "d", 3, "c"), gone(2, "c", 2, "b", "me"), gone(3, "b", 1, "a")])).toEqual(stood);
    // Two in one step, whichever is listed first, after one between them had already gone.
    const together = [gone(2, "d", 2, "b"), { ...gone(2, "b", 1, "a"), sourceCursor: { stream: "live" as const, position: 2, ordinal: 1 } }];
    expect(places([gone(1, "c", 2, "b", "me"), ...together])).toEqual(stood);
    // The row before it went to Stash. The first row stood above them all.
    const parked = event(2, "Jonah", "b", "moved", { before: script("row", null, 1), after: stash(), beforePrevious: "a" }, { targetKind: "stash" });
    expect(places([gone(1, "c", 2, "b"), parked, gone(3, "a", 0, null)], [target("b", stash())]))
      .toEqual({ a: { after: null, order: 0 }, c: { after: null, order: 2 } });
    // It came back from Stash, so it is there to stand after.
    expect(places([gone(1, "c", 2, "b"), parked], [target("b", script())])).toEqual({ c: { after: "b", order: 0 } });
  });

  it("says a change was replaced by the reader's own edit only when their edit removed that very word", () => {
    const base = words(["a", "Hello"]), wet = words(["a", "Hello"], ["d", "wet"]), dry = words(["a", "Hello"], ["n", "dry"]);
    const wetter = words(["a", "Hello"], ["d", "wetter"]);
    const added = event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: base, afterText: wet });
    const replaced = (records: ContributionRecord[], text: typeof dry) => project([added, ...records], [target("row", script(), { text })])
      .overwrittenSummaries.map(summary => [summary.actorId, summary.replacedBySelf]);
    const swap = (actor: string) => event(2, actor, "row", "modified", { fields: ["text"], beforeText: wet, afterText: dry });
    expect(replaced([swap("me")], dry)).toEqual([["Dana", true]]);
    expect(replaced([swap("Jonah")], dry)).toEqual([["Dana", false]]);
    // Dana finished the word first. The reader then replaced the finished word, not the half-typed one.
    const finished = event(2, "Dana", "row", "modified", { fields: ["text"], beforeText: wet, afterText: wetter });
    const own = event(3, "me", "row", "modified", { fields: ["text"], beforeText: wetter, afterText: dry });
    expect(replaced([finished, own], dry)).toEqual([["Dana", false], ["Dana", true]]);
  });

  it("links a saved-revision token removal to a live insertion only when the save's live basis covers it", () => {
    const base = words(["a", "Hello"]);
    const wet = words(["a", "Hello"], ["d", "wet"]);
    const dry = words(["a", "Hello"], ["n", "dry"]);
    const insertion = (position = 1) => event(position, "Dana", "row", "modified", { fields: ["text"], beforeText: base, afterText: wet });
    const save = (liveBasis?: number) => event(2, "Jonah", "row", "modified", { fields: ["text"], beforeText: wet, afterText: dry },
      { sourceCursor: { stream: "document", position: 2, ordinal: 0 }, ...liveBasis === undefined ? {} : { liveBasis } });
    const run = (records: ContributionRecord[]) => project(records, [target("row", script(), { text: dry })]);
    const result = run([insertion(), save(1)]);
    expect(result.coverage).toBe("complete");
    expect(result.pendingCount).toBe(2);
    expect(result.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
    expect(result.visibleReferences.map(ref => [ref.actorId, ref.parts.map(part => [part.part, part.state])]))
      .toEqual([["Jonah", [["word:d", "removed"], ["word:n", "current"]]]]);
    // A basis above the live position covers it as well.
    expect(run([insertion(), save(5)]).overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
    // Without a basis the two streams are unordered, so nothing is overwritten.
    const unordered = run([insertion(), save()]);
    expect(unordered.overwrittenSummaries).toEqual([]);
    expect(unordered.visibleReferences.find(ref => ref.actorId === "Dana")?.parts.map(part => part.state)).toEqual(["unknown"]);
    // A live insertion above the basis is not covered by it.
    expect(run([insertion(3), save(2)]).overwrittenSummaries).toEqual([]);
    // A word that was reviewed or replaced with a different word is not linked.
    const other = words(["a", "Hello"], ["d", "xyz"]);
    const unlinked = run([insertion(), { ...save(1), evidence: { ...(save(1).evidence as object), beforeText: other } } as ContributionRecord]);
    expect(unlinked.overwrittenSummaries).toEqual([]);
  });

  it("never orders a saved insertion before a live removal, because a saved row does not record the revision it folded in", () => {
    const base = words(["a", "Hello"]);
    const wet = words(["a", "Hello"], ["d", "wet"]);
    const records = [
      event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: base, afterText: wet },
        { sourceCursor: { stream: "document", position: 1, ordinal: 0 }, liveBasis: 1 }),
      event(9, "Jonah", "row", "modified", { fields: ["text"], beforeText: wet, afterText: base }),
    ];
    const result = project(records, [target("row", script(), { text: base })]);
    expect(result.overwrittenSummaries).toEqual([]);
    expect(result.visibleReferences.find(ref => ref.actorId === "Dana")?.parts.map(part => part.state)).toEqual(["unknown"]);
  });

  it("orders operations globally, so a save that removes one row's word and adds another's proves nothing about a later live reinsertion", () => {
    const empty = words();
    const wet = words(["d", "wet"]);
    const zig = words(["z", "zig"]);
    const rekeyed = words(["x", "wet"]);
    const saved = (ordinal: number) => ({ sourceCursor: { stream: "document" as const, position: 1, ordinal } });
    const records = [
      event(1, "Jonah", "A", "modified", { fields: ["text"], beforeText: wet, afterText: empty }, saved(0)),
      event(1, "Jonah", "B", "modified", { fields: ["text"], beforeText: empty, afterText: zig }, saved(1)),
      event(1, "Dana", "B", "modified", { fields: ["text"], beforeText: zig, afterText: empty }),
      event(2, "Dana", "A", "modified", { fields: ["text"], beforeText: empty, afterText: wet }),
    ];
    const result = project(records, [target("A", script(), { text: rekeyed }), target("B", script(), { text: empty })]);
    expect(result.overwrittenSummaries.map(summary => summary.actorId)).not.toContain("Dana");
    const dana = result.visibleReferences.filter(ref => ref.actorId === "Dana").flatMap(ref => ref.parts)
      .find(part => part.semanticId === "A");
    expect(dana?.state).toBe("unknown");
  });

  it("does not link a removal to an insertion whose order across streams is contradicted by another link", () => {
    const base = words(["a", "Hello"], ["d", "wet"]);
    const wetness = words(["a", "Hello"], ["d", "wetness"]);
    const rekeyed = words(["a", "Hello"], ["x", "wet"]);
    const records = [
      // A saved edit extends wet to wetness, then Dana trims it back live with the same ID.
      event(1, "Jonah", "row", "modified", { fields: ["text"], beforeText: base, afterText: wetness },
        { sourceCursor: { stream: "document", position: 1, ordinal: 0 } }),
      event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: wetness, afterText: base }),
      // A later token-only save rekeys the surviving word.
      event(2, "me", "row", "modified", { fields: ["text"], beforeText: base, afterText: rekeyed },
        { sourceCursor: { stream: "document", position: 2, ordinal: 0 } }),
    ];
    const result = project(records, [target("row", script(), { text: rekeyed })]);
    expect(result.overwrittenSummaries).toEqual([]);
    expect(result.visibleReferences.find(ref => ref.actorId === "Dana")?.parts.map(part => [part.part, part.state]))
      .toEqual([["word:d", "removed"], ["word:d", "unknown"]]);
    expect(result.coverage).toBe("partial");
  });

  describe("occurrences, not token IDs, carry attribution", () => {
    const saved = (position: number, liveBasis?: number) => ({
      sourceCursor: { stream: "document" as const, position, ordinal: 0 }, ...liveBasis === undefined ? {} : { liveBasis },
    });
    const dana = (result: ReturnType<typeof project>) => result.visibleReferences.filter(ref => ref.actorId === "Dana")
      .map(ref => ref.parts.map(part => [part.part, part.state]));

    it("keeps a trimmed-back word unoverwritten when a later save only rekeys it", () => {
      const wet = words(["d", "wet"]);
      const wetness = words(["d", "wetness"]);
      const rekeyed = words(["x", "wet"]);
      const records = [
        event(1, "Jonah", "row", "modified", { fields: ["text"], beforeText: wet, afterText: wetness }, saved(1)),
        event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: wetness, afterText: wet }),
        event(2, "me", "row", "modified", { fields: ["text"], beforeText: wetness, afterText: rekeyed }, saved(2, 1)),
      ];
      const result = project(records, [target("row", script(), { text: rekeyed })]);
      expect(result.overwrittenSummaries.map(summary => summary.actorId)).not.toContain("Dana");
      expect(dana(result)).toEqual([[["word:d", "removed"], ["word:d", "unknown"]]]);
    });

    it("treats reinserting the same word under the same ID as a new occurrence", () => {
      const empty = words();
      const wet = words(["d", "wet"]);
      const records = [
        event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: empty, afterText: wet }),
        event(2, "Jonah", "row", "modified", { fields: ["text"], beforeText: wet, afterText: empty }),
        event(3, "Dana", "row", "modified", { fields: ["text"], beforeText: empty, afterText: wet }),
      ];
      const result = project(records, [target("row", script(), { text: wet })]);
      expect(result.overwrittenSummaries.map(summary => [summary.actorId, summary.referenceId]))
        .toEqual([["Dana", JSON.stringify(["live", 1, 0])]]);
      expect(result.visibleReferences.map(ref => [ref.actorId, ref.sourceCursor.position, ref.parts.map(part => part.state)]))
        .toEqual([["Jonah", 2, ["removed"]], ["Dana", 3, ["current"]]]);
    });

    it("overwrites an occurrence when a later occurrence of the same ID is proven later, and only then", () => {
      const empty = words();
      const wet = words(["d", "wet"]);
      const records = (liveBasis?: number) => [
        event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: empty, afterText: wet }),
        event(2, "Jonah", "row", "modified", { fields: ["text"], beforeText: empty, afterText: wet }, saved(2, liveBasis)),
      ];
      const proven = project(records(1), [target("row", script(), { text: wet })]);
      expect(proven.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
      expect(proven.visibleReferences.map(ref => [ref.actorId, ref.parts.map(part => part.state)])).toEqual([["Jonah", ["current"]]]);
      // Unordered claims on the same ID are not settled by stream order.
      const unordered = project(records(), [target("row", script(), { text: wet })]);
      expect(unordered.overwrittenSummaries).toEqual([]);
      expect(unordered.visibleReferences.map(ref => [ref.actorId, ref.parts.map(part => part.state)]))
        .toEqual([["Dana", ["unknown"]], ["Jonah", ["unknown"]]]);
    });
  });

  describe("a gap is the text between two occurrences", () => {
    const text = (value: string, ...ids: string[]): ContributionText => {
      const tokens = [...value.matchAll(/[a-z]+/gu)].map((match, at) => ({ id: ids[at]!, startOffset: match.index, endOffset: match.index + match[0].length }));
      return { value, tokens };
    };
    const edit = (position: number, actorId: string, before: ContributionText, after: ContributionText) =>
      event(position, actorId, "row", "modified", { fields: ["text"], beforeText: before, afterText: after });
    const states = (result: ReturnType<typeof project>, actorId: string) =>
      result.visibleReferences.filter(ref => ref.actorId === actorId).map(ref => ref.parts.map(part => [part.part, part.state]));

    it("does not credit an untouched or restored spacing gap to a different occurrence of the same words", () => {
      const original = text("go go  go", "a", "b", "c");
      const dana = text("go  go  go", "a", "b", "c");
      const jonah = text("go go  go home", "a", "b", "c", "h");
      const result = project([edit(1, "Dana", original, dana), edit(2, "Jonah", dana, jonah)],
        [target("row", script(), { text: jonah })]);
      expect(result.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
      expect(states(result, "Jonah")).toEqual([[["field:text", "current"], ["word:h", "current"]]]);
    });

    it("tracks independent token-neutral edits separately", () => {
      const original = text("please go now today", "a", "b", "c", "d");
      const dana = text("please [go] now today", "a", "b", "c", "d");
      const jonah = text("please [go] now  today", "a", "b", "c", "d");
      const result = project([edit(1, "Dana", original, dana), edit(2, "Jonah", dana, jonah)],
        [target("row", script(), { text: jonah })]);
      expect(result.overwrittenSummaries).toEqual([]);
      expect(states(result, "Dana")).toEqual([[["field:text", "current"], ["field:text", "current"]]]);
      expect(states(result, "Jonah")).toEqual([[["field:text", "current"]]]);
    });

    it("overwrites a gap that was reverted with the words intact", () => {
      const original = text("please go now", "a", "b", "c");
      const dana = text("please [go] now", "a", "b", "c");
      const result = project([edit(1, "Dana", original, dana), edit(2, "Jonah", dana, original)],
        [target("row", script(), { text: original })]);
      expect(result.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
      // The reverted gap is not current even before the reverting edit is applied.
      const stale = project([edit(1, "Dana", original, dana)], [target("row", script(), { text: original })]);
      expect(stale.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
    });

    it("overwrites the same brackets around a different word", () => {
      const original = text("please go now", "a", "b", "c");
      const dana = text("please [go] now", "a", "b", "c");
      const stop = text("please [stop] now", "a", "n", "c");
      const result = project([edit(1, "Dana", original, dana), edit(2, "Jonah", dana, stop)],
        [target("row", script(), { text: stop })]);
      expect(result.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
      // Only the word is checked when the current text happens to repeat the brackets with another word.
      const other = project([edit(1, "Dana", original, dana)], [target("row", script(), { text: text("please [stop] now", "a", "b", "c") })]);
      expect(other.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
    });
  });

  it("keeps a word the current text still holds unknown, not overwritten, when its target has no location", () => {
    const base = words(["a", "Hello"]);
    const wet = words(["a", "Hello"], ["d", "wet"]);
    const dry = words(["a", "Hello"], ["n", "dry"]);
    const records = [
      event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: base, afterText: wet }),
      event(2, "Jonah", "row", "modified", { fields: ["text"], beforeText: wet, afterText: dry },
        { sourceCursor: { stream: "document", position: 2, ordinal: 0 }, liveBasis: 1 }),
    ];
    const hidden = project(records, [target("row", script(), { text: wet, location: null })]);
    expect(hidden.overwrittenSummaries).toEqual([]);
    expect(hidden.visibleReferences.find(ref => ref.actorId === "Dana")?.parts.map(part => [part.part, part.state, part.location]))
      .toEqual([["word:d", "unknown", null]]);
    // The same removal still overwrites it once the current text no longer holds the word.
    const gone = project(records, [target("row", script(), { text: dry, location: null })]);
    expect(gone.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
    // A verified gap is protected the same way.
    const original = { value: "please go now", tokens: [{ id: "a", startOffset: 0, endOffset: 6 }, { id: "b", startOffset: 7, endOffset: 9 },
      { id: "c", startOffset: 10, endOffset: 13 }] };
    const bracketed = { value: "please [go] now", tokens: [{ id: "a", startOffset: 0, endOffset: 6 }, { id: "b", startOffset: 8, endOffset: 10 },
      { id: "c", startOffset: 12, endOffset: 15 }] };
    const gap = project([
      event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: original, afterText: bracketed }),
      event(2, "Jonah", "row", "modified", { fields: ["text"], beforeText: bracketed, afterText: words(["a", "please"], ["c", "now"]) },
        { sourceCursor: { stream: "document", position: 2, ordinal: 0 }, liveBasis: 1 }),
    ], [target("row", script(), { text: bracketed, location: null })]);
    expect(gap.overwrittenSummaries).toEqual([]);
    expect(gap.visibleReferences.find(ref => ref.actorId === "Dana")?.parts.map(part => part.state)).toEqual(["unknown", "unknown"]);
  });

  it("treats regenerated unchanged edge IDs as unchanged, but a retained ID with different text as an edit", () => {
    const before = words(["a", "Hello"], ["b", "world"]);
    const regenerated = words(["x", "Hello"], ["y", "brave"], ["z", "world"]);
    const edges = project([event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: before, afterText: regenerated })],
      [target("row", script(), { text: regenerated })]);
    expect(edges.visibleReferences.map(ref => ref.parts.map(part => [part.part, part.state]))).toEqual([[["word:y", "current"]]]);
    const wet = words(["a", "Hello"], ["d", "wet"]);
    const wetness = words(["a", "Hello"], ["d", "wetness"]);
    const same = project([event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: wet, afterText: wetness })],
      [target("row", script(), { text: wetness })]);
    expect(same.visibleReferences.map(ref => ref.parts.map(part => [part.part, part.state, part.interval])))
      .toEqual([[["word:d", "removed", { startOffset: 6, endOffset: 9 }], ["word:d", "current", { startOffset: 6, endOffset: 13 }]]]);
  });

  describe("cross-stream overwrite linking guards", () => {
    const base = words(["a", "Hello"]);
    const wet = words(["a", "Hello"], ["d", "wet"]);
    const dry = words(["a", "Hello"], ["n", "dry"]);
    const rekeyed = words(["a", "Hello"], ["x", "wet"]);
    const saved = (position: number) => ({ sourceCursor: { stream: "document" as const, position, ordinal: 0 }, liveBasis: 1 });
    const insertion = () => event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: base, afterText: wet });
    const danaWord = (result: ReturnType<typeof project>) =>
      result.visibleReferences.find(ref => ref.actorId === "Dana")?.parts.find(part => part.part === "word:d");

    it("does not link a removal of a different token that has the same word", () => {
      const other = words(["a", "Hello"], ["e", "wet"]);
      const records = [insertion(), event(2, "Jonah", "row", "modified", { fields: ["text"], beforeText: other, afterText: dry }, saved(2))];
      const result = project(records, [target("row", script(), { text: dry })]);
      expect(result.overwrittenSummaries).toEqual([]);
      expect(danaWord(result)?.state).toBe("unknown");
    });

    it("does not link an earlier removal in the same stream as the insertion", () => {
      const records = [
        event(1, "Jonah", "row", "modified", { fields: ["text"], beforeText: wet, afterText: dry }),
        event(2, "Dana", "row", "modified", { fields: ["text"], beforeText: dry, afterText: wet }),
      ];
      const result = project(records, [target("row", script(), { text: rekeyed })]);
      // Only Jonah's own dry word is replaced; Dana's later word is not overwritten by the earlier removal.
      expect(result.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Jonah"]);
      expect(danaWord(result)?.state).toBe("unknown");
    });

    it("does not link a removal when the token is still present at the cutoff", () => {
      const records = [insertion(), event(2, "Jonah", "row", "modified", { fields: ["text"], beforeText: wet, afterText: dry }, saved(2))];
      const result = project(records, [target("row", script(), { text: wet })]);
      expect(result.overwrittenSummaries).toEqual([]);
      expect(danaWord(result)?.state).toBe("current");
    });
  });

  it("filters competing overwritten summaries by actor, and rejects a summary-only cursor once the actor filter changes", () => {
    const base = words(["a", "Hello"]);
    const mid = words(["a", "Hello"], ["b", "wet"]);
    const last = words(["a", "Hello"], ["c", "dry"]);
    const records = [
      event(1, "Dana", "r1", "modified", { fields: ["text"], beforeText: base, afterText: mid }),
      event(2, "Jonah", "r2", "modified", { fields: ["text"], beforeText: base, afterText: mid }),
      event(11, "me", "r1", "modified", { fields: ["text"], beforeText: mid, afterText: last }),
      event(12, "me", "r2", "modified", { fields: ["text"], beforeText: mid, afterText: last }),
    ];
    const current = [target("r1", script(), { text: last }), target("r2", script(), { text: last })];
    const actors = (options: Partial<ContributionProjectionRequest>) =>
      project(records, current, options).overwrittenSummaries.map(summary => summary.actorId);
    expect(actors({})).toEqual(["Dana", "Jonah"]);
    expect(actors({ actorId: "Jonah" })).toEqual(["Jonah"]);
    expect(actors({ actorId: "Dana" })).toEqual(["Dana"]);
    expect(actors({ actorId: "Jonah", showRemoved: false })).toEqual(["Jonah"]);
    const first = project(records, current, { limit: 1 });
    expect(first.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
    expect(project(records, current, { limit: 1, afterReferenceId: first.nextReferenceId! }).overwrittenSummaries
      .map(summary => summary.actorId)).toEqual(["Jonah"]);
    expect(() => project(records, current, { actorId: "Jonah", limit: 1, afterReferenceId: first.overwrittenSummaries[0]!.referenceId }))
      .toThrow("Unknown contribution continuation");
  });

  it("counts a whole added row and its cards once, retains later edits and distinguishes a card replacement from a property", () => {
    const first = words(["a", "Hello"]);
    const second = words(["a", "Hello"], ["b", "there"]);
    const visual = script("visual", "row");
    const records = [
      event(1, "Dana", "card", "added", { before: null, after: visual, afterContentId: "old" }),
      event(1, "Dana", "row", "added", { before: null, afterText: first },
        { sourceCursor: { stream: "live", position: 1, ordinal: 1 } }),
      event(2, "Jonah", "row", "modified", { fields: ["text"], beforeText: first, afterText: second }),
      event(3, "Jonah", "card", "modified", { before: visual, after: visual,
        beforeContentId: "old", afterContentId: "old", fields: ["payload.framing"] }),
      event(4, "me", "card", "modified", { before: visual, after: visual,
        beforeContentId: "old", afterContentId: "new", fields: ["payload.payloadId", "payload.framing"] }),
      event(5, "Dana", "card", "modified", { before: visual, after: visual,
        beforeContentId: "new", afterContentId: "new", fields: ["payload.framing"] }),
    ];
    const result = project(records, [target("row", script(), { text: second }),
      target("card", visual, { contentId: "new" })], { window: { includeSelf: true } });
    expect(result.pendingCount).toBe(4);
    expect(result.rangeCount).toBe(5);
    expect(result.contributors).toEqual([
      { actorId: "Dana", count: 2, displayName: "Dana" },
      { actorId: "Jonah", count: 1, displayName: "Jonah" },
      { actorId: "me", count: 1, displayName: "me" },
    ]);
    expect(result.visibleReferences[0]).toMatchObject({ semanticId: "row", records: [{ semanticId: "card" }, { semanticId: "row" }] });
    expect(result.visibleReferences.find(ref => ref.sourceCursor.position === 4)?.parts.map(part => part.part)).toEqual(["payload"]);
    expect(result.visibleReferences.find(ref => ref.sourceCursor.position === 5)?.parts.map(part => part.part)).toEqual(["field:payload.framing"]);
    expect(result.overwrittenSummaries.map(ref => ref.actorId)).toContain("Jonah");
    expect(result.visibleReferences.some(ref => ref.sourceCursor.position === 3)).toBe(false);
  });

  it("keeps a zero-count actor and overwritten pending word until reviewed, and never restores the old word", () => {
    const old = words(["a", "Hello"]);
    const middle = words(["a", "Hello"], ["b", "wet"]);
    const last = words(["a", "Hello"], ["c", "dry"]);
    const records = [
      event(1, "Dana", "row", "modified", { fields: ["text"], beforeText: old, afterText: middle }),
      event(2, "me", "row", "modified", { fields: ["text"], beforeText: middle, afterText: last }),
    ];
    const current = [target("row", script(), { text: last })];
    const displayNames = { Dana: "Dana Example" };
    for (const showRemoved of [true, false]) {
      const result = project(records, current, { actorId: "Dana", showRemoved, displayNames, limit: 1 });
      expect(result).toMatchObject({ pendingCount: 1, rangeCount: 1, boundaryToken: "frozen", cutoff,
        contributors: [{ actorId: "Dana", count: 0, displayName: "Dana Example" }],
        visibleReferences: [], removedSummaries: [], nextReferenceId: null,
        overwrittenSummaries: [{ actorId: "Dana", referenceId: JSON.stringify(["live", 1, 0]), records: [records[0]] }] });
      expect(project(records, current, { showRemoved, displayNames }).contributors).toEqual(result.contributors);
    }
    const reviewed = { ...start, liveSequence: 1 };
    expect(project(records, current, { reviewed, window: { after: reviewed, includeSelf: false } }))
      .toMatchObject({ pendingCount: 0, rangeCount: 0, cutoff, boundaryToken: "frozen",
        contributors: [], visibleReferences: [], overwrittenSummaries: [] });
    expect(project(records, current, { reviewed, displayNames }))
      .toMatchObject({ pendingCount: 0, rangeCount: 1, cutoff, boundaryToken: "frozen",
        contributors: [{ actorId: "Dana", count: 0, displayName: "Dana Example" }],
        visibleReferences: [], overwrittenSummaries: [] });
  });

  it("coalesces atomic Stash moves and deletion, and filters by actor and Show removed one control at a time without shrinking global acknowledgment", () => {
    const records = [
      event(1, "Dana", "row", "moved", { before: script(), after: stash() }, { targetKind: "stash" }),
      event(1, "Dana", "card", "moved", { before: script("visual", "row"), after: stash("visual", "row") },
        { targetKind: "stash", sourceCursor: { stream: "live", position: 1, ordinal: 1 } }),
      event(2, "Jonah", "row2", "removed", { before: script(), after: null }),
      event(2, "Jonah", "card2", "removed", { before: script("visual", "row2"), after: null },
        { sourceCursor: { stream: "live", position: 2, ordinal: 1 } }),
      event(3, "Jonah", "card3", "modified", { fields: ["payload.framing"], before: script("visual"), after: script("visual") }),
    ];
    const current = [target("row", stash()), target("card", stash("visual", "row")), target("card3", script("visual"))];
    const all = project(records, current);
    expect(all).toMatchObject({ pendingCount: 3, rangeCount: 3,
      contributors: [{ actorId: "Dana", count: 1 }, { actorId: "Jonah", count: 2 }] });
    expect(all.visibleReferences.map(ref => [ref.actorId, ref.removed, ref.records.length]))
      .toEqual([["Dana", false, 2], ["Jonah", true, 2], ["Jonah", false, 1]]);
    expect(all.removedSummaries.map(summary => summary.actorId)).toEqual(["Jonah"]);
    const visible = (options: Partial<ContributionProjectionRequest>) => {
      const result = project(records, current, options);
      expect(result.pendingCount).toBe(all.pendingCount);
      expect(result.rangeCount).toBe(all.rangeCount);
      expect(result.contributors).toEqual(all.contributors);
      expect(result.cutoff).toEqual(all.cutoff);
      expect(result.boundaryToken).toBe(all.boundaryToken);
      return [result.visibleReferences.map(ref => [ref.actorId, ref.removed]), result.removedSummaries.map(summary => summary.actorId)];
    };
    // Actor alone hides Jonah's removal and edit. Show removed alone hides only the removal.
    expect(visible({ actorId: "Dana" })).toEqual([[["Dana", false]], []]);
    expect(visible({ showRemoved: false })).toEqual([[["Dana", false], ["Jonah", false]], []]);
    expect(visible({ actorId: "Jonah" })).toEqual([[["Jonah", true], ["Jonah", false]], ["Jonah"]]);
    expect(visible({ actorId: "Dana", showRemoved: false })).toEqual([[["Dana", false]], []]);
  });

  it("projects saved document-stream Stash additions, edits and deletions", () => {
    const first = words(["a", "Hello"]);
    const second = words(["a", "Hello"], ["b", "there"]);
    const saved = (position: number) => ({ sourceCursor: { stream: "document" as const, position, ordinal: 0 }, targetKind: "stash" as const });
    const records = [
      event(1, "Dana", "stashed", "added", { before: null, after: stash(), afterText: first }, saved(1)),
      event(2, "Jonah", "stashed", "modified", { fields: ["text"], before: stash(), after: stash(), beforeText: first, afterText: second }, saved(2)),
      event(3, "Dana", "gone", "removed", { before: stash(), after: null, beforeText: first }, saved(3)),
    ];
    const result = project(records, [target("stashed", stash(), { text: second }),
      { collection: "row", semanticId: "gone", state: "absent", location: null }]);
    expect(result).toMatchObject({ coverage: "complete", pendingCount: 3, rangeCount: 3 });
    expect(result.visibleReferences.map(ref => [ref.actorId, ref.targetKind, ref.removed,
      ref.parts.map(part => [part.semanticId, part.part, part.state, part.location?.surface ?? null, part.interval])])).toEqual([
      ["Dana", "stash", false, [["stashed", "entity", "current", "stash", null],
        ["stashed", "word:a", "current", "stash", { startOffset: 0, endOffset: 5 }]]],
      ["Jonah", "stash", false, [["stashed", "word:b", "current", "stash", { startOffset: 6, endOffset: 11 }]]],
      ["Dana", "stash", true, [["gone", "entity", "removed", "stash", null]]],
    ]);
    expect(result.removedSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
    expect(result.overwrittenSummaries).toEqual([]);
  });

  it("counts actual discussion actions, excludes system and unknown actions, and uses inclusive exact dates and stable paging", () => {
    const comment = (position: number, actorId: string, changeKind: ContributionRecord["changeKind"], occurredAt: string):
      ContributionRecord => ({
      sourceCursor: { stream: "comment", position, ordinal: 0 }, actorId, changeKind, occurredAt,
      origin: "user", semanticId: "thread", targetKind: "comment", evidence: { kind: "comment", documentRevision: 1 },
    });
    const records = [
      comment(1, "Dana", "create", "2026-11-29T11:59:59.999Z"),
      comment(2, "Dana", "reply", "2026-11-29T12:00:00.000Z"),
      comment(3, "me", "resolve", "2026-11-29T12:00:59.999Z"),
      comment(4, "Jonah", "reopen", "2026-11-29T12:01:00.000Z"),
      { ...event(1, "ignored", "project", "seed", {}), origin: "system" as const, actorId: null, evidence: { kind: "system" as const, reason: "seed" as const } },
      { ...event(2, "ignored", "project", "unattributed", {}), origin: "unknown" as const, actorId: null, evidence: { kind: "unknown" as const, reason: "unlinked_reconciliation" as const } },
    ];
    const current = [target("thread", script(), { collection: "comment" })];
    const window = { includeSelf: true, from: "2026-11-29T12:00:00.000Z", to: "2026-11-29T12:00:59.999Z" };
    const first = project(records, current, { window, limit: 1 });
    expect(first).toMatchObject({ pendingCount: 3, rangeCount: 2, contributors: [{ actorId: "Dana", count: 1 }, { actorId: "me", count: 1 }] });
    expect(first.visibleReferences[0]?.changeKind).toBe("reply");
    const next = project(records.slice().reverse(), current, { window, limit: 1, afterReferenceId: first.nextReferenceId! });
    expect(next.visibleReferences[0]?.changeKind).toBe("resolve");
    expect(next.nextReferenceId).toBeNull();
  });

  it("keeps missing locations and competing independent-stream writers honest", () => {
    const records = [
      event(1, "Dana", "card", "modified", { fields: ["payload.framing"], before: script("visual"), after: script("visual") }),
      event(1, "Jonah", "card", "modified", { fields: ["payload.framing"], before: script("visual"), after: script("visual") },
        { sourceCursor: { stream: "document", position: 1, ordinal: 0 } }),
      event(2, "Dana", "missing", "modified", { fields: ["title"] }),
    ];
    const result = project(records, [target("card", script("visual"))]);
    expect(result.coverage).toBe("partial");
    expect(result).toMatchObject({ pendingCount: 3, rangeCount: 3,
      contributors: [{ actorId: "Dana", count: 2 }, { actorId: "Jonah", count: 1 }] });
    expect(result.visibleReferences.flatMap(ref => ref.parts).map(part => [part.state, part.location]))
      .toEqual([["unknown", null], ["unknown", null], ["unknown", null]]);
    expect(project([], [], { pages: [page([], { coverage: "unavailable", gaps: [{ stream: "live", position: 1, reason: "missing_history" }] })] }))
      .toMatchObject({ coverage: "unavailable", pendingCount: 0, gaps: [{ reason: "missing_history" }] });
    expect(project([], [], { pages: [page([], { nextPageToken: "more" })] }).coverage).toBe("partial");
    expect(() => project([], [], { pages: [page([]), page([], { boundaryToken: "different" })] })).toThrow("different boundaries");
  });

  it("retains a pending discussion action without inventing its missing location", () => {
    const record: ContributionRecord = {
      sourceCursor: { stream: "comment", position: 1, ordinal: 0 }, actorId: "Dana",
      occurredAt: "2026-11-29T12:00:00.000Z", origin: "user", semanticId: "thread",
      targetKind: "comment", changeKind: "reply", evidence: { kind: "comment", documentRevision: 1 },
    };
    const result = project([record], [target("thread", script(), { collection: "comment", location: null })]);
    expect(result).toMatchObject({ pendingCount: 1, coverage: "partial",
      visibleReferences: [{ parts: [{ state: "unknown", location: null }] }] });
  });
});

describe("round 3: identity carried across representation-only changes", () => {
  const saved = (position: number, liveBasis?: number) => ({
    sourceCursor: { stream: "document" as const, position, ordinal: 0 }, ...liveBasis === undefined ? {} : { liveBasis },
  });
  const modify = (position: number, actor: string, beforeText: ContributionText, afterText: ContributionText,
    options: Partial<ContributionRecord> = {}) =>
    event(position, actor, "row", "modified", { fields: ["text"], beforeText, afterText }, options);
  const states = (result: ReturnType<typeof project>, actor: string) => result.visibleReferences
    .filter(ref => ref.actorId === actor).map(ref => ref.parts.map(part => [part.part, part.state]));

  it("keeps same-stream attribution when an unrelated token is rekeyed between saves", () => {
    const base = words(["a", "Hello"]);
    const wet = words(["a", "Hello"], ["d", "wet"]);
    const rekeyed = words(["h", "Hello"], ["d", "wet"]);
    const dry = words(["h", "Hello"], ["n", "dry"]);
    const records = [
      // Dana's live edit, a save that only rekeys Hello, then a live edit made from the rekeyed text.
      modify(1, "Dana", base, wet),
      modify(2, "Jonah", wet, rekeyed, saved(2, 1)),
      modify(3, "Alex", rekeyed, dry),
    ];
    const result = project(records, [target("row", script(), { text: dry })]);
    expect(result.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
    expect(states(result, "Dana")).toEqual([]);
  });

  it("reserves retained IDs before pairing identical words, so a reorder cannot move Dana's word", () => {
    const base = words(["g", "go"]);
    const prepended = words(["n", "go"], ["g", "go"]);
    const swapped = words(["g", "go"], ["n", "go"]);
    const remaining = words(["n", "go"]);
    const records = [
      modify(1, "Dana", base, prepended),
      event(2, "Jonah", "row", "reordered", { fields: ["order"], beforeText: prepended, afterText: swapped }),
      modify(3, "Alex", swapped, remaining),
    ];
    const result = project(records, [target("row", script(), { text: remaining })]);
    expect(result.overwrittenSummaries.map(summary => summary.actorId)).not.toContain("Dana");
    expect(states(result, "Dana")).toEqual([[["word:n", "current"]]]);
  });

  it("reports a word unknown, not current, once a save regenerated its ID (no rekey tracing)", () => {
    const base = words(["a", "Hello"]);
    const wet = words(["a", "Hello"], ["d", "wet"]);
    const regenerated = words(["a2", "Hello"], ["d2", "wet"], ["t", "today"]);
    const records = [modify(1, "Dana", base, wet, saved(1)), modify(2, "Jonah", wet, regenerated, saved(2))];
    const result = project(records, [target("row", script(), { text: regenerated })]);
    expect(states(result, "Dana")).toEqual([[["word:d", "unknown"]]]);
    expect(result.visibleReferences.find(ref => ref.actorId === "Dana")!.parts[0]!.interval).toBeNull();
    expect(result.coverage).toBe("partial");
  });

  it("resolves gap writes across streams when the live basis proves succession", () => {
    const plain = words(["a", "go"], ["b", "now"]);
    const bracketed: ContributionText = { value: "go [now]", tokens: [
      { id: "a", startOffset: 0, endOffset: 2 }, { id: "b", startOffset: 4, endOffset: 7 }] };
    const records = [
      modify(1, "Dana", plain, bracketed),
      modify(2, "Jonah", bracketed, plain, saved(2, 1)),
      modify(3, "Alex", plain, bracketed, saved(3, 1)),
    ];
    const result = project(records, [target("row", script(), { text: bracketed })]);
    expect(result.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana", "Jonah"]);
    expect(states(result, "Alex").flat().every(([, state]) => state === "current")).toBe(true);
    expect(states(result, "Dana")).toEqual([]);
    // Without a basis tying the save to Dana's live edit, the claims are unordered.
    const unordered = project([records[0]!, modify(2, "Jonah", bracketed, plain, saved(2)), modify(3, "Alex", plain, bracketed, saved(3))],
      [target("row", script(), { text: bracketed })]);
    expect(unordered.overwrittenSummaries.map(summary => summary.actorId)).not.toContain("Dana");
  });

  it("projects a 2,000-word paste without scanning every insertion per word", () => {
    const pasted = words(...Array.from({ length: 2000 }, (_, i): [string, string] => ["t" + i, "w" + i]));
    const records = [modify(1, "Dana", words(), pasted)];
    const started = performance.now();
    const result = project(records, [target("row", script(), { text: pasted })]);
    const elapsed = performance.now() - started;
    expect(result.visibleReferences[0]?.parts).toHaveLength(2000);
    expect(elapsed).toBeLessThan(1000);
  });
});

describe("narrow rule (Producer 2026-12-02): credit only what the record proves, else unknown", () => {
  const saved = (position: number, liveBasis?: number) => ({
    sourceCursor: { stream: "document" as const, position, ordinal: 0 }, ...liveBasis === undefined ? {} : { liveBasis },
  });
  const modify = (position: number, actor: string, beforeText: ContributionText, afterText: ContributionText,
    options: Partial<ContributionRecord> = {}) =>
    event(position, actor, "row", "modified", { fields: ["text"], beforeText, afterText }, options);
  const states = (result: ReturnType<typeof project>, actor: string) => result.visibleReferences
    .filter(ref => ref.actorId === actor).map(ref => ref.parts.map(part => [part.part, part.state]));
  const text = (value: string, ...ids: string[]): ContributionText => ({ value,
    tokens: [...value.matchAll(/[a-z]+/gu)].map((match, at) => ({ id: ids[at]!, startOffset: match.index, endOffset: match.index + match[0].length })) });
  const noOne = (result: ReturnType<typeof project>, actor: string) =>
    expect(states(result, actor).flat().filter(([, state]) => state === "current")).toEqual([]);

  it("never credits a word through regenerated IDs on identical text (no identical-text or positional pairing)", () => {
    const base = text("go", "b");
    const two = text("go go", "a", "b");
    const regenerated = text("go go", "x", "y");
    const swapped = text("go go", "b", "y");
    const records = [
      modify(1, "Dana", base, two),
      modify(2, "Jonah", two, swapped),
      modify(3, "Alex", swapped, text("go", "y")),
    ];
    const result = project(records, [target("row", script(), { text: text("go", "y") })]);
    noOne(result, "Dana");
    expect(result.overwrittenSummaries.map(summary => summary.actorId)).not.toContain("Jonah");
    const regen = project([modify(1, "Dana", base, two), modify(2, "Jonah", two, regenerated, saved(2, 1))],
      [target("row", script(), { text: regenerated })]);
    expect(states(regen, "Dana")).toEqual([[["word:a", "unknown"]]]);
    expect(regen.coverage).toBe("partial");
  });

  it("keeps a surviving verified ID credited across an intervening save that edits an unrelated word", () => {
    const base = text("hello", "a");
    const wet = text("hello wet", "a", "d");
    const hallo = text("hallo wet", "a", "d");
    const result = project([modify(1, "Dana", base, wet), modify(2, "Jonah", wet, hallo, saved(2, 1))],
      [target("row", script(), { text: hallo })]);
    expect(states(result, "Dana")).toEqual([[["word:d", "current"]]]);
    expect(result.overwrittenSummaries).toEqual([]);
  });

  it("reports a rekeyed occurrence unknown and never overwrites it when another edit reuses its original ID", () => {
    const empty = text("");
    const wet = text("wet", "d");
    const rekeyed = text("wet", "r");
    const both = text("wet dry", "r", "d");
    const records = [
      modify(1, "Dana", empty, wet),
      modify(2, "Jonah", wet, rekeyed),
      modify(3, "Eli", rekeyed, both),
    ];
    const result = project(records, [target("row", script(), { text: both })]);
    expect(result.overwrittenSummaries.map(summary => summary.actorId)).not.toContain("Dana");
    noOne(result, "Dana");
    expect(states(result, "Eli")).toEqual([[["word:d", "current"]]]);
  });

  describe("gaps", () => {
    const go = text("go now", "a", "b");
    const wide = text("go  now", "a", "b");
    const edit = modify;

    it("reports a saved spacing change with regenerated IDs unknown after a live reversal", () => {
      const rekeyed = text("go  now", "x", "y");
      const restored = text("go now", "x", "y");
      const result = project([edit(1, "Dana", go, rekeyed, saved(1)), edit(2, "Jonah", rekeyed, restored)],
        [target("row", script(), { text: restored })]);
      expect(result.visibleReferences.filter(ref => ref.actorId === "Dana").flatMap(ref => ref.parts)).toEqual([
        { semanticId: "row", collection: "row", part: "field:text", state: "unknown", location: null, interval: null },
      ]);
      expect(states(result, "Jonah")).toEqual([[["field:text", "current"]]]);
      expect(result.overwrittenSummaries).toEqual([]);
      expect(result.coverage).toBe("partial");
    });

    it("still reports a saved spacing change overwritten after a live reversal with stable IDs", () => {
      const result = project([edit(1, "Dana", go, wide, saved(1)), edit(2, "Jonah", wide, go)],
        [target("row", script(), { text: go })]);
      expect(states(result, "Dana")).toEqual([]);
      expect(result.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
      expect(states(result, "Jonah")).toEqual([[["field:text", "current"]]]);
      expect(result.coverage).toBe("complete");
    });

    it("never credits a recreated gap to the earlier author, and a competing unordered writer makes both unknown", () => {
      const result = project([edit(1, "Dana", go, wide), edit(2, "Jonah", wide, go, saved(2)), edit(3, "Eli", go, wide, saved(3))],
        [target("row", script(), { text: wide })]);
      noOne(result, "Dana");
      // Eli's save comes after Jonah's in the same stream, but Dana's live edit is unordered with both.
      expect(states(result, "Dana").flat().every(([, state]) => state === "unknown")).toBe(true);
      expect(states(result, "Eli").flat().every(([, state]) => state === "unknown")).toBe(true);
      expect(result.coverage).toBe("partial");
    });

    it("reports two unordered writers of the same gap unknown and coverage partial", () => {
      const result = project([edit(1, "Dana", go, wide), edit(2, "Jonah", go, wide, saved(2))],
        [target("row", script(), { text: wide })]);
      expect(states(result, "Dana")).toEqual([[["field:text", "unknown"]]]);
      expect(states(result, "Jonah")).toEqual([[["field:text", "unknown"]]]);
      expect(result.coverage).toBe("partial");
    });

    it("credits a gap writer when the save's verified live basis proves it later", () => {
      const result = project([edit(1, "Dana", go, wide), edit(2, "Jonah", go, wide, saved(2, 1))],
        [target("row", script(), { text: wide })]);
      expect(states(result, "Jonah")).toEqual([[["field:text", "current"]]]);
      expect(result.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
    });

    it("reports a gap unknown when a same-stream rekey of its bounding word changed the ID", () => {
      const rekeyed = text("go  now", "a", "q");
      const result = project([edit(1, "Dana", go, wide), edit(2, "Jonah", wide, rekeyed)],
        [target("row", script(), { text: rekeyed })]);
      noOne(result, "Dana");
      expect(result.overwrittenSummaries.map(summary => summary.actorId)).not.toContain("Dana");
    });

    it("overwrites a gap whose bounding ID now holds a different word, but not when only the ID differs", () => {
      const stop = text("go  stop", "a", "b");
      const sameWordOtherId = text("go  now", "a", "z");
      const different = project([edit(1, "Dana", go, wide)], [target("row", script(), { text: stop })]);
      expect(different.overwrittenSummaries.map(summary => summary.actorId)).toEqual(["Dana"]);
      const otherId = project([edit(1, "Dana", go, wide)], [target("row", script(), { text: sameWordOtherId })]);
      expect(otherId.overwrittenSummaries).toEqual([]);
      expect(states(otherId, "Dana")).toEqual([[["field:text", "unknown"]]]);
    });
  });

  it("projects a duplicate-word deletion with regenerated IDs as one removal and no addition (mirror of go -> go go)", () => {
    const two = text("go go", "a", "b");
    const regenerated = text("go", "n");
    const result = project([modify(1, "Jonah", two, regenerated)], [target("row", script(), { text: regenerated })]);
    expect(states(result, "Jonah")).toEqual([[["word:b", "removed"]]]);
  });
});
