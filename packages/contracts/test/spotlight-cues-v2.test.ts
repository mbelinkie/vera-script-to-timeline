import { describe, expect, it } from "vitest";
import {
  planSpotlightCues,
  type SpotlightChange,
  type SpotlightCue,
  type SpotlightInput,
} from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, WordInpointAnchor } from "@vera/contracts/v2";

const id = (value: number): string =>
  `00000000-0000-4000-8000-${value.toString(16).padStart(12, "0")}`;

function fixture(cues: readonly SpotlightCue[] = []): SpotlightInput {
  const words = ["before", "one", "two", "three", "four", "five", "after"];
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
