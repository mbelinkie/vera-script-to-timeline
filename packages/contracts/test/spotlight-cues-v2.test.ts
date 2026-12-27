import { describe, expect, it } from "vitest";
import {
  editSpotlightCues,
  planSpotlightCues,
  type SpotlightChange,
  type SpotlightCue,
  type SpotlightInput,
} from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, WordInpointAnchor } from "@vera/contracts/v2";

const id = (value: number): string =>
  `00000000-0000-4000-8000-${value.toString(16).padStart(12, "0")}`;

function fixture(cues: readonly SpotlightCue[] = []): SpotlightInput {
  const words = ["before", "one", "two", "three", "two", "five", "after"];
  let offset = 0;
  const row: NarrationBlockV2 = {
    type: "narration",
    id: id(1),
    orderKey: "a0",
    text: words.join(" "),
    tokens: words.map((value, index) => {
      const token = { id: id(index + 10), value, startOffset: offset, endOffset: offset + value.length };
      offset += value.length + 1;
      return token;
    }),
    overlayEvents: [],
    timingPolicy: "narration_spine",
    state: "active",
    notes: [],
    version: 1,
  };
  return { row, startTokenIndex: 1, endTokenIndexExclusive: 6, groupIds: ["A", "B"], cues, fadeMs: 240 };
}

function cue(index: number, ...changes: SpotlightChange[]): SpotlightCue {
  const { row } = fixture();
  const token = row.tokens[index]!;
  const anchor: WordInpointAnchor = {
    blockId: row.id,
    tokenId: token.id,
    quotedWord: token.value,
    affinity: "before",
    anchorVersion: 1,
  };
  return { id: id(100 + index), anchor, changes };
}

const on = (groupId: string): SpotlightChange => ({ groupId, direction: "on" });
const off = (groupId: string): SpotlightChange => ({ groupId, direction: "off" });

describe("saved Spotlight cue planning", () => {
  it("starts as a normal page without cues", () => {
    expect(planSpotlightCues(fixture())).toEqual({
      ok: true, initial: { kind: "normal_page" }, transitions: [],
    });
  });

  it("keeps a positive-duration placement with no eligible words normal and refuses cue attachment", () => {
    // A Page can span a gap between audible words. Its half-open word range
    // is empty even though the placement has positive duration.
    for (const index of [0, 1, 7]) {
      const input = { ...fixture(), startTokenIndex: index, endTokenIndexExclusive: index };
      expect(planSpotlightCues(input)).toEqual({
        ok: true, initial: { kind: "normal_page" }, transitions: [],
      });
    }
    const input = { ...fixture(), startTokenIndex: 1, endTokenIndexExclusive: 1 };
    const point = cue(1, on("A"));
    const failure = { ok: false, code: "SPOTLIGHT_ANCHOR_OUTSIDE", cueId: point.id };
    expect(planSpotlightCues({ ...input, cues: [point] })).toEqual(failure);
    expect(editSpotlightCues(input, {
      kind: "attach", cueId: point.id, anchor: point.anchor, groupIds: ["A"],
    })).toEqual(failure);
    expect(input.cues).toEqual([]);
  });

  it("keeps the page normal until the first delayed word and retains an earlier group", () => {
    const first = cue(2, on("B"));
    const second = cue(4, on("A"));
    expect(planSpotlightCues(fixture([second, first]))).toEqual({
      ok: true,
      initial: { kind: "normal_page" },
      transitions: [
        {
          cueId: first.id, anchor: first.anchor, wordIndex: 2, fadeMs: 240,
          on: ["B"], off: [], inactiveGroupIds: [], state: { kind: "bright_groups", groupIds: ["B"] },
        },
        {
          cueId: second.id, anchor: second.anchor, wordIndex: 4, fadeMs: 240,
          on: ["A"], off: [], inactiveGroupIds: [], state: { kind: "bright_groups", groupIds: ["A", "B"] },
        },
      ],
    });
  });

  it("allows activation at the first included word, switches groups simultaneously, and clears to normal", () => {
    const first = cue(1, on("A"));
    const switchGroups = cue(3, on("B"), off("A"));
    const clear = cue(5, off("B"));
    expect(planSpotlightCues(fixture([clear, switchGroups, first]))).toEqual({
      ok: true,
      initial: { kind: "normal_page" },
      transitions: [
        {
          cueId: first.id, anchor: first.anchor, wordIndex: 1, fadeMs: 240,
          on: ["A"], off: [], inactiveGroupIds: [], state: { kind: "bright_groups", groupIds: ["A"] },
        },
        {
          cueId: switchGroups.id, anchor: switchGroups.anchor, wordIndex: 3, fadeMs: 240,
          on: ["B"], off: ["A"], inactiveGroupIds: [], state: { kind: "bright_groups", groupIds: ["B"] },
        },
        {
          cueId: clear.id, anchor: clear.anchor, wordIndex: 5, fadeMs: 240,
          on: [], off: ["B"], inactiveGroupIds: [], state: { kind: "normal_page" },
        },
      ],
    });
  });

  it("retains redundant saved directions as inactive, with no artificial fade or end cue", () => {
    const first = cue(1, off("A"), on("B"));
    const second = cue(3, on("B"));
    expect(planSpotlightCues(fixture([first, second]))).toEqual({
      ok: true,
      initial: { kind: "normal_page" },
      transitions: [
        {
          cueId: first.id, anchor: first.anchor, wordIndex: 1, fadeMs: 240,
          on: ["B"], off: [], inactiveGroupIds: ["A"], state: { kind: "bright_groups", groupIds: ["B"] },
        },
        {
          cueId: second.id, anchor: second.anchor, wordIndex: 3, fadeMs: 240,
          on: [], off: [], inactiveGroupIds: ["B"], state: { kind: "bright_groups", groupIds: ["B"] },
        },
      ],
    });
  });
});

describe("Spotlight cue edits", () => {
  it("derives earlier attachments in script order without rewriting later saved directions", () => {
    const later = cue(4, on("A"));
    const earlier = cue(2, on("A"));
    const input = fixture([later]);
    const result = editSpotlightCues(input, {
      kind: "attach", cueId: earlier.id, anchor: earlier.anchor, groupIds: ["A"],
    });
    expect(result).toMatchObject({
      ok: true, cues: [earlier, later],
      plan: { transitions: [
        { wordIndex: 2, on: ["A"], inactiveGroupIds: [] },
        { wordIndex: 4, on: [], inactiveGroupIds: ["A"] },
      ] },
    });
    // The two words have the same spelling but different saved token identities.
    expect(earlier.anchor.quotedWord).toBe(later.anchor.quotedWord);
    expect(earlier.anchor.tokenId).not.toBe(later.anchor.tokenId);
    expect(input.cues).toEqual([later]);
  });

  it("derives simultaneous opposite directions from the state strictly before a word", () => {
    const first = cue(1, on("A"));
    const later = cue(5, off("B"));
    const target = cue(3, off("A"), on("B"));
    const input = fixture([later, first]);
    const result = editSpotlightCues(input, {
      kind: "attach", cueId: target.id, anchor: target.anchor, groupIds: ["B", "A"],
    });
    expect(result).toMatchObject({
      ok: true, cues: [first, target, later],
      plan: { transitions: [
        { on: ["A"], off: [] },
        { wordIndex: 3, on: ["B"], off: ["A"], state: { kind: "bright_groups", groupIds: ["B"] } },
        { state: { kind: "normal_page" } },
      ] },
    });
    expect(editSpotlightCues(fixture([first, later]), {
      kind: "attach", cueId: target.id, anchor: target.anchor, groupIds: ["A", "B"],
    })).toEqual(result);
    expect(editSpotlightCues(fixture([first, cue(3, on("B")), later]), {
      kind: "add_groups", cueId: target.id, groupIds: ["A"],
    })).toEqual(result);
  });

  it("moves saved directions unchanged and recalculates effectiveness in script order (r6)", () => {
    const first = cue(2, on("A"));
    const second = cue(4, off("A"));
    const input = fixture([second, first]);
    const moved = editSpotlightCues(input, {
      kind: "move", cueId: second.id, anchor: cue(1).anchor,
    });
    expect(moved).toMatchObject({
      ok: true, cues: [{ ...second, anchor: cue(1).anchor }, first],
      plan: { transitions: [
        { wordIndex: 1, off: [], inactiveGroupIds: ["A"], state: { kind: "normal_page" } },
        { wordIndex: 2, on: ["A"], inactiveGroupIds: [] },
      ] },
    });
    if (!moved.ok) throw new Error("expected move");
    expect(editSpotlightCues({ ...input, cues: moved.cues }, {
      kind: "move", cueId: second.id, anchor: second.anchor,
    })).toEqual({ ok: true, cues: [first, second], plan: planSpotlightCues(input) });
  });

  it("deletes newly inactive changes and empty cues, but keeps preexisting inactive changes", () => {
    const first = cue(1, on("A"));
    const redundant = cue(2, off("B"));
    const switchGroups = cue(3, off("A"), on("B"));
    const activate = cue(4, on("A"));
    const clear = cue(5, off("A"));
    const result = editSpotlightCues(fixture([clear, redundant, switchGroups, activate, first]), {
      kind: "delete", cueId: first.id,
    });
    expect(result).toMatchObject({
      ok: true, cues: [redundant, cue(3, on("B")), activate, clear],
      plan: { transitions: [
        { inactiveGroupIds: ["B"], state: { kind: "normal_page" } },
        { on: ["B"], off: [] },
        { on: ["A"], off: [] },
        { off: ["A"], state: { kind: "bright_groups", groupIds: ["B"] } },
      ] },
    });
    expect(editSpotlightCues(fixture([first, cue(3, off("A"))]), {
      kind: "delete", cueId: first.id,
    })).toEqual({ ok: true, cues: [], plan: planSpotlightCues(fixture()) });
  });

  it("refuses conflicting and invalid edits without changing a deeply frozen input", () => {
    const first = cue(2, on("A"));
    const second = cue(4, off("A"));
    const input = fixture([first, second]);
    const snapshot = structuredClone(input);
    function freeze(value: unknown): void {
      if (value && typeof value === "object") {
        for (const child of Object.values(value)) freeze(child);
        Object.freeze(value);
      }
    }
    freeze(input);
    expect(editSpotlightCues(input, {
      kind: "attach", cueId: first.id, anchor: cue(1).anchor, groupIds: ["B"],
    })).toMatchObject({ ok: false, code: "SPOTLIGHT_DUPLICATE_CUE" });
    expect(editSpotlightCues(input, {
      kind: "attach", cueId: cue(1).id, anchor: first.anchor, groupIds: ["B"],
    })).toMatchObject({ ok: false, code: "SPOTLIGHT_DUPLICATE_WORD" });
    expect(editSpotlightCues(input, {
      kind: "move", cueId: second.id, anchor: first.anchor,
    })).toMatchObject({ ok: false, code: "SPOTLIGHT_DUPLICATE_WORD" });
    expect(editSpotlightCues(input, {
      kind: "move", cueId: second.id, anchor: { ...second.anchor, quotedWord: "stale" },
    })).toMatchObject({ ok: false, code: "SPOTLIGHT_ANCHOR_STALE" });
    expect(editSpotlightCues(input, {
      kind: "move", cueId: second.id, anchor: cue(6).anchor,
    })).toMatchObject({ ok: false, code: "SPOTLIGHT_ANCHOR_OUTSIDE" });
    expect(editSpotlightCues(input, {
      kind: "add_groups", cueId: first.id, groupIds: ["A"],
    })).toMatchObject({ ok: false, code: "SPOTLIGHT_CHANGE_INVALID", groupId: "A" });
    expect(editSpotlightCues(input, {
      kind: "attach", cueId: cue(1).id, anchor: cue(1).anchor, groupIds: ["missing"],
    })).toMatchObject({ ok: false, code: "SPOTLIGHT_GROUP_UNRESOLVED", groupId: "missing" });
    expect(editSpotlightCues(input, { kind: "delete", cueId: "missing" }))
      .toMatchObject({ ok: false, code: "SPOTLIGHT_CUE_NOT_FOUND" });
    expect(editSpotlightCues(input, { kind: "move", cueId: "missing", anchor: cue(1).anchor }))
      .toMatchObject({ ok: false, code: "SPOTLIGHT_CUE_NOT_FOUND" });
    expect(editSpotlightCues(input, { kind: "add_groups", cueId: first.id, groupIds: [] }))
      .toMatchObject({ ok: false, code: "SPOTLIGHT_EMPTY_CUE" });
    const result = editSpotlightCues(input, {
      kind: "attach", cueId: cue(1).id, anchor: cue(1).anchor, groupIds: ["B"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected attachment");
    expect(result.cues[1]).not.toBe(first);
    expect(result.cues[1]?.anchor).not.toBe(first.anchor);
    expect(result.cues[1]?.changes[0]).not.toBe(first.changes[0]);
    expect(input).toEqual(snapshot);
  });
});

describe("Spotlight validation boundaries", () => {
  it("rejects stale identity, quote, offset, affinity, version and nonspoken tokens", () => {
    const first = cue(2, on("A"));
    for (const anchor of [
      { ...first.anchor, blockId: id(999) },
      { ...first.anchor, tokenId: id(999) },
      { ...first.anchor, quotedWord: "other" },
      { ...first.anchor, affinity: "after" as const },
      { ...first.anchor, anchorVersion: 0 },
      { ...first.anchor, anchorVersion: 1.5 },
    ]) {
      expect(planSpotlightCues(fixture([{ ...first, anchor: anchor as WordInpointAnchor }])))
        .toMatchObject({ ok: false, code: "SPOTLIGHT_ANCHOR_STALE", cueId: first.id });
    }
    for (const tokenPatch of [{ startOffset: 0 }, { spoken: false }]) {
      const input = fixture([first]);
      input.row.tokens[2] = { ...input.row.tokens[2]!, ...tokenPatch };
      expect(planSpotlightCues(input)).toMatchObject({ ok: false, code: "SPOTLIGHT_ANCHOR_STALE" });
    }
    const duplicate = fixture([first]);
    duplicate.row.tokens[4] = { ...duplicate.row.tokens[4]!, id: first.anchor.tokenId };
    expect(planSpotlightCues(duplicate)).toMatchObject({ ok: false, code: "SPOTLIGHT_ANCHOR_STALE" });
  });

  it("rejects both outside boundaries, duplicate cue IDs, words and group entries", () => {
    const first = cue(2, on("A"));
    for (const index of [0, 6]) {
      expect(planSpotlightCues(fixture([cue(index, on("A"))])))
        .toMatchObject({ ok: false, code: "SPOTLIGHT_ANCHOR_OUTSIDE" });
    }
    expect(planSpotlightCues(fixture([first, { ...cue(4, on("B")), id: first.id }])))
      .toMatchObject({ ok: false, code: "SPOTLIGHT_DUPLICATE_CUE" });
    expect(planSpotlightCues(fixture([{ ...first, id: " " }])))
      .toMatchObject({ ok: false, code: "SPOTLIGHT_DUPLICATE_CUE" });
    expect(planSpotlightCues(fixture([first, { ...first, id: id(999) }])))
      .toMatchObject({ ok: false, code: "SPOTLIGHT_DUPLICATE_WORD" });
    expect(planSpotlightCues(fixture([cue(2, on("A"), off("A"))])))
      .toMatchObject({ ok: false, code: "SPOTLIGHT_CHANGE_INVALID", groupId: "A" });
    expect(planSpotlightCues(fixture([cue(2, { groupId: "A", direction: "toggle" } as unknown as SpotlightChange)])))
      .toMatchObject({ ok: false, code: "SPOTLIGHT_CHANGE_INVALID", groupId: "A" });
    expect(planSpotlightCues(fixture([cue(2)])))
      .toMatchObject({ ok: false, code: "SPOTLIGHT_EMPTY_CUE" });
  });

  it("refuses unresolved pinned groups rather than skipping or repairing them implicitly", () => {
    const first = cue(2, on("A"));
    const input = { ...fixture([first]), groupIds: ["B"] };
    const failure = { ok: false, code: "SPOTLIGHT_GROUP_UNRESOLVED", cueId: first.id, groupId: "A" };
    expect(planSpotlightCues(input)).toEqual(failure);
    expect(editSpotlightCues(input, { kind: "delete", cueId: first.id })).toEqual(failure);
    for (const groupIds of [["A", "A"], [" "]]) {
      expect(planSpotlightCues({ ...fixture(), groupIds }))
        .toMatchObject({ ok: false, code: "SPOTLIGHT_GROUPS_INVALID" });
    }
  });

  it("rejects invalid placement bounds and excluded or plain-direction rows", () => {
    const input = fixture();
    for (const patch of [
      { startTokenIndex: -1 }, { startTokenIndex: 1.5 },
      { endTokenIndexExclusive: 0 }, { endTokenIndexExclusive: 8 }, { endTokenIndexExclusive: 5.5 },
      { startTokenIndex: 8, endTokenIndexExclusive: 8 },
      { row: { ...input.row, state: "excluded" as const } },
      { row: { ...input.row, plainDirection: true as const } },
    ]) {
      expect(planSpotlightCues({ ...input, ...patch }))
        .toMatchObject({ ok: false, code: "SPOTLIGHT_PLACEMENT_INVALID" });
    }
  });

  it("keeps caller-supplied fade duration separate from point order and group state", () => {
    const input = fixture([cue(4, off("A"), on("B")), cue(2, on("A"))]);
    const original = planSpotlightCues(input);
    if (!original.ok) throw new Error("expected valid plan");
    for (const fadeMs of [0, 120, 1000]) {
      expect(planSpotlightCues({ ...input, fadeMs })).toEqual({
        ...original, transitions: original.transitions.map((transition) => ({ ...transition, fadeMs })),
      });
    }
    for (const fadeMs of [-1, 1.5, Infinity, NaN]) {
      expect(planSpotlightCues({ ...input, fadeMs }))
        .toMatchObject({ ok: false, code: "SPOTLIGHT_FADE_INVALID" });
    }
  });
});

describe("Spotlight review-gap fixtures", () => {
  function mixedRow(version = 1): NarrationBlockV2 {
    const { row } = fixture();
    return {
      ...row,
      text: "[before] one two",
      version,
      tokens: [
        { id: id(10), value: "[before]", startOffset: 0, endOffset: 8, spoken: false },
        { id: id(11), value: "one", startOffset: 9, endOffset: 12 },
        { id: id(12), value: "two", startOffset: 13, endOffset: 16 },
      ],
    };
  }
  const mixedCue = (tokenId: string, quotedWord: string, anchorVersion = 1): SpotlightCue => ({
    id: id(500),
    anchor: { blockId: id(1), tokenId, quotedWord, affinity: "before", anchorVersion },
    changes: [on("A")],
  });

  it("indexes spoken words, not raw tokens, on a row with a stage direction", () => {
    const row = mixedRow();
    const two = mixedCue(id(12), "two");
    const input = { ...fixture(), row, startTokenIndex: 1, endTokenIndexExclusive: 2, cues: [two] };
    expect(planSpotlightCues(input)).toMatchObject({ ok: true, transitions: [{ wordIndex: 1 }] });
    expect(planSpotlightCues({ ...input, cues: [mixedCue(id(11), "one")] }))
      .toMatchObject({ ok: false, code: "SPOTLIGHT_ANCHOR_OUTSIDE" });
    // Two spoken words: an end bound of 2 is valid, the raw token count (3) is not.
    expect(planSpotlightCues({ ...input, cues: [], endTokenIndexExclusive: 2 })).toMatchObject({ ok: true });
    expect(planSpotlightCues({ ...input, cues: [], endTokenIndexExclusive: 3 }))
      .toEqual({ ok: false, code: "SPOTLIGHT_PLACEMENT_INVALID" });
  });

  it("keeps a saved anchor valid after the row version advances with the token unchanged", () => {
    const input = { ...fixture(), row: mixedRow(2), startTokenIndex: 0, endTokenIndexExclusive: 2, cues: [mixedCue(id(12), "two", 1)] };
    expect(planSpotlightCues(input)).toMatchObject({ ok: true, transitions: [{ wordIndex: 1 }] });
  });

  it("derives attachment direction from the latest preceding state, not the earliest", () => {
    const result = editSpotlightCues(fixture([cue(1, on("A")), cue(2, off("A"))]), {
      kind: "attach", cueId: cue(3).id, anchor: cue(3).anchor, groupIds: ["A"],
    });
    expect(result).toMatchObject({
      ok: true,
      cues: [{ changes: [on("A")] }, { changes: [off("A")] }, { id: cue(3).id, changes: [on("A")] }],
      plan: { transitions: [{}, {}, { wordIndex: 3, on: ["A"], inactiveGroupIds: [], state: { kind: "bright_groups", groupIds: ["A"] } }] },
    });
  });

  it("reports a missing cue for add_groups", () => {
    expect(editSpotlightCues(fixture([cue(2, on("A"))]), { kind: "add_groups", cueId: id(999), groupIds: ["B"] }))
      .toEqual({ ok: false, code: "SPOTLIGHT_CUE_NOT_FOUND", cueId: id(999) });
  });

  it("orders group lists within a transition regardless of saved change order", () => {
    const groupIds = ["A", "B", "C", "D"];
    const build = (reverse: boolean) => {
      const order = <T,>(items: T[]): T[] => (reverse ? [...items].reverse() : items);
      return planSpotlightCues({
        ...fixture([
          cue(1, ...order([on("A"), on("B")])),
          cue(3, ...order([on("D"), on("C"), off("B"), off("A")])),
          cue(5, ...order([on("C"), off("D"), off("A")])),
        ]),
        groupIds,
      });
    };
    const forward = build(false);
    expect(forward).toMatchObject({
      ok: true,
      transitions: [{}, { on: ["C", "D"], off: ["A", "B"] }, { on: [], off: ["D"], inactiveGroupIds: ["A", "C"] }],
    });
    expect(build(true)).toEqual(forward);
  });
});
