import { describe, expect, it } from "vitest";
import {
  editSpotlightCues, planSpotlightCues,
  type SpotlightChange, type SpotlightCue, type SpotlightCueEdit,
  type SpotlightFailure, type SpotlightInput, type SpotlightTransition,
} from "../src/authoring-v2-spotlight-cues.js";
import { anchor, id, rowOf } from "./support/helper-examples-v2.js";

const on = (groupId: string): SpotlightChange => ({ groupId, direction: "on" });
const off = (groupId: string): SpotlightChange => ({ groupId, direction: "off" });

function fixture(): SpotlightInput {
  const words = ["before", "echo", "[pause]", "echo", "switch", "clear", "hold", "last", "after"];
  const row = rowOf(words.join(" "));
  let offset = 0;
  row.tokens = words.map((value, i) => {
    const token = {
      id: id(1000 + i), value, startOffset: offset, endOffset: offset + value.length,
      ...(i === 2 ? { spoken: false as const } : {}),
    };
    offset += value.length + 1;
    return token;
  });
  row.version = 7;
  return { row, startTokenIndex: 1, endTokenIndexExclusive: 7, groupIds: ["C", "B", "A"], cues: [], fadeMs: 240 };
}
function cue(rawIndex: number, ...changes: SpotlightChange[]): SpotlightCue {
  return { id: id(500 + rawIndex), anchor: anchor(fixture().row, rawIndex), changes };
}
function transition(
  point: SpotlightCue, wordIndex: number, activated: string[], deactivated: string[],
  inactiveGroupIds: string[], bright: string[],
): SpotlightTransition {
  return {
    cueId: point.id, anchor: point.anchor, wordIndex, fadeMs: 240,
    on: activated, off: deactivated, inactiveGroupIds,
    state: bright.length ? { kind: "bright_groups", groupIds: bright } : { kind: "normal_page" },
  };
}
function planned(...transitions: SpotlightTransition[]) {
  return { ok: true, initial: { kind: "normal_page" }, transitions };
}
function plan(input: SpotlightInput) {
  const snapshot = structuredClone(input);
  const result = planSpotlightCues(input);
  expect(input).toEqual(snapshot);
  if (result.ok) {
    for (const point of result.transitions) {
      expect(point.anchor).not.toBe(input.cues.find((saved) => saved.id === point.cueId)!.anchor);
    }
  }
  return result;
}
function edit(input: SpotlightInput, request: SpotlightCueEdit) {
  const snapshot = structuredClone({ input, request });
  const result = editSpotlightCues(input, request);
  expect({ input, request }).toEqual(snapshot);
  if (result.ok) {
    expect(result.cues).not.toBe(input.cues);
    for (const point of result.cues) {
      const old = input.cues.find((saved) => saved.id === point.id);
      if (old) {
        expect(point).not.toBe(old);
        expect(point.anchor).not.toBe(old.anchor);
        expect(point.changes).not.toBe(old.changes);
        for (const change of point.changes) {
          const previous = old.changes.find((saved) => saved.groupId === change.groupId);
          if (previous) expect(change).not.toBe(previous);
        }
      }
      if ("anchor" in request) expect(point.anchor).not.toBe(request.anchor);
      expect(result.plan.transitions.find((t) => t.cueId === point.id)!.anchor).not.toBe(point.anchor);
    }
  }
  return result;
}
function edited(
  input: SpotlightInput, request: SpotlightCueEdit, cues: SpotlightCue[], ...transitions: SpotlightTransition[]
): SpotlightInput {
  const result = edit(input, request);
  expect(result).toEqual({ ok: true, cues, plan: planned(...transitions) });
  if (!result.ok) throw new Error("expected successful Spotlight edit");
  const next = { ...input, cues: result.cues };
  expect(plan(next)).toEqual(planned(...transitions));
  return next;
}

describe("direct Spotlight saved-intent journey", () => {
  it("plans reverse-order saved cues and carries exact intent through attach, add, move and delete", () => {
    const initialOff = cue(1, off("C"));
    const first = cue(3, on("A"));
    const clear = cue(5, off("A"), off("C"));
    const hold = cue(6, on("B"));
    const attach = cue(4, on("B"));
    const expanded = cue(5, off("A"), off("B"), off("C"));
    const moved = { ...expanded, anchor: cue(7).anchor };
    const pruned = { ...moved, changes: [off("B"), off("C")] };
    const input = { ...fixture(), cues: [hold, clear, first, initialOff] };
    const initialSnapshot = structuredClone(input);

    // Same spoken spelling on either side of a nonspoken token, different saved identities.
    expect(initialOff.anchor.quotedWord).toBe(first.anchor.quotedWord);
    expect(initialOff.anchor.tokenId).not.toBe(first.anchor.tokenId);
    const inactive = transition(initialOff, 1, [], [], ["C"], []);
    const brightA = transition(first, 2, ["A"], [], [], ["A"]);
    const brightAB = transition(attach, 3, ["B"], [], [], ["A", "B"]);
    const clearA = transition(clear, 4, [], ["A"], ["C"], []);
    const brightB = transition(hold, 5, ["B"], [], [], ["B"]);
    expect(plan(input)).toEqual(planned(inactive, brightA, clearA, brightB));

    const attached = edited(input, {
      kind: "attach", cueId: attach.id, anchor: attach.anchor, groupIds: ["B"],
    }, [initialOff, first, attach, clear, hold],
    inactive, brightA, brightAB,
    transition(clear, 4, [], ["A"], ["C"], ["B"]),
    transition(hold, 5, [], [], ["B"], ["B"]));

    const added = edited(attached, { kind: "add_groups", cueId: clear.id, groupIds: ["B"] },
      [initialOff, first, attach, expanded, hold],
      inactive, brightA, brightAB, transition(expanded, 4, [], ["A", "B"], ["C"], []), brightB);

    const relocated = edited(added, { kind: "move", cueId: clear.id, anchor: moved.anchor },
      [initialOff, first, attach, hold, moved],
      inactive, brightA, brightAB,
      transition(hold, 5, [], [], ["B"], ["A", "B"]),
      transition(moved, 6, [], ["A", "B"], ["C"], []));

    edited(relocated, { kind: "delete", cueId: first.id },
      [initialOff, attach, hold, pruned],
      inactive, transition(attach, 3, ["B"], [], [], ["B"]),
      transition(hold, 5, [], [], ["B"], ["B"]),
      transition(pruned, 6, [], ["B"], ["C"], []));
    // No synthesized end cue in the initial, attached or added plans.
    expect(input).toEqual(initialSnapshot);
  });

  it("drops an emptied cue but preserves a separate preexisting inactive one and leaves surviving groups bright", () => {
    const initialOff = cue(1, off("C"));
    const first = cue(3, on("A"));
    const clear = cue(5, off("A"));
    const hold = cue(6, on("B"));
    const input = { ...fixture(), cues: [clear, hold, first, initialOff] };
    edited(input, { kind: "delete", cueId: first.id }, [initialOff, hold],
      transition(initialOff, 1, [], [], ["C"], []),
      transition(hold, 5, ["B"], [], [], ["B"]));
  });
});

describe("direct Spotlight refusal and boundary contracts", () => {
  const point = cue(3, on("A"));
  const later = cue(5, off("A"));
  const good = { ...fixture(), cues: [later, point] };
  const cases: [string, Partial<SpotlightInput>, SpotlightFailure][] = [
    ["duplicate change", { cues: [cue(3, on("A"), off("A"))] },
      { ok: false, code: "SPOTLIGHT_CHANGE_INVALID", cueId: point.id, groupId: "A" }],
    ["duplicate pinned identity", { groupIds: ["A", "A", "B"] }, { ok: false, code: "SPOTLIGHT_GROUPS_INVALID" }],
    ["blank pinned identity", { groupIds: ["A", "B", " "] }, { ok: false, code: "SPOTLIGHT_GROUPS_INVALID" }],
    ["unknown group", { cues: [cue(3, on("missing"))] },
      { ok: false, code: "SPOTLIGHT_GROUP_UNRESOLVED", cueId: point.id, groupId: "missing" }],
    ["duplicate cue identity", { cues: [point, { ...later, id: point.id }] },
      { ok: false, code: "SPOTLIGHT_DUPLICATE_CUE", cueId: point.id }],
    ["duplicate word identity", { cues: [point, { ...point, id: later.id }] },
      { ok: false, code: "SPOTLIGHT_DUPLICATE_WORD", cueId: later.id }],
    ["empty cue", { cues: [cue(3)] }, { ok: false, code: "SPOTLIGHT_EMPTY_CUE", cueId: point.id }],
    ["outside before", { cues: [cue(0, on("A"))] },
      { ok: false, code: "SPOTLIGHT_ANCHOR_OUTSIDE", cueId: cue(0).id }],
    ["outside at end", { cues: [cue(8, on("A"))] },
      { ok: false, code: "SPOTLIGHT_ANCHOR_OUTSIDE", cueId: cue(8).id }],
    ["nonspoken token", { cues: [cue(2, on("A"))] },
      { ok: false, code: "SPOTLIGHT_ANCHOR_STALE", cueId: cue(2).id }],
    ["stale quote", { cues: [{ ...point, anchor: { ...point.anchor, quotedWord: "switch" } }] },
      { ok: false, code: "SPOTLIGHT_ANCHOR_STALE", cueId: point.id }],
    ["raw count as spoken bound", { endTokenIndexExclusive: 9 }, { ok: false, code: "SPOTLIGHT_PLACEMENT_INVALID" }],
    ["unsafe fade", { fadeMs: Number.MAX_SAFE_INTEGER + 1 }, { ok: false, code: "SPOTLIGHT_FADE_INVALID" }],
  ];
  it.each(cases)("%s refuses both planning and editing invalid original intent atomically", (_name, patch, failure) => {
    const input = { ...good, ...patch };
    expect(plan(input)).toEqual(failure);
    // Even deletion cannot silently repair an invalid original.
    expect(edit(input, { kind: "delete", cueId: input.cues[0]!.id })).toEqual(failure);
  });

  it.each([NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, -1, 1.5])("refuses anchor version %s", (anchorVersion) => {
    const input = { ...good, cues: [{ ...point, anchor: { ...point.anchor, anchorVersion } }] };
    expect(plan(input)).toEqual({ ok: false, code: "SPOTLIGHT_ANCHOR_STALE", cueId: point.id });
  });

  it("accepts the inclusive first and last eligible spoken words and safe maximum fade", () => {
    const first = cue(1, on("A"));
    const last = cue(7, off("A"));
    const fadeMs = Number.MAX_SAFE_INTEGER;
    expect(plan({ ...fixture(), cues: [last, first], fadeMs })).toEqual(planned(
      { ...transition(first, 1, ["A"], [], [], ["A"]), fadeMs },
      { ...transition(last, 6, [], ["A"], [], []), fadeMs },
    ));
  });

  it("refuses missing edits, conflicting proposals and unresolved groups without partial attachment", () => {
    const missing = cue(4);
    const absent = { ok: false, code: "SPOTLIGHT_CUE_NOT_FOUND", cueId: missing.id };
    expect(edit(good, { kind: "move", cueId: missing.id, anchor: missing.anchor })).toEqual(absent);
    expect(edit(good, { kind: "delete", cueId: missing.id })).toEqual(absent);
    expect(edit(good, { kind: "add_groups", cueId: missing.id, groupIds: ["B"] })).toEqual(absent);
    expect(edit(good, { kind: "attach", cueId: missing.id, anchor: missing.anchor, groupIds: ["B", "missing"] }))
      .toEqual({ ok: false, code: "SPOTLIGHT_GROUP_UNRESOLVED", cueId: missing.id, groupId: "missing" });
    expect(edit(good, { kind: "add_groups", cueId: point.id, groupIds: ["B", "A"] }))
      .toEqual({ ok: false, code: "SPOTLIGHT_CHANGE_INVALID", cueId: point.id, groupId: "A" });
    // Validation reports the second conflicting cue in saved order, not necessarily the moved one.
    expect(edit(good, { kind: "move", cueId: later.id, anchor: point.anchor }))
      .toEqual({ ok: false, code: "SPOTLIGHT_DUPLICATE_WORD", cueId: point.id });
    expect(edit({ ...good, cues: [point, later] }, { kind: "move", cueId: later.id, anchor: point.anchor }))
      .toEqual({ ok: false, code: "SPOTLIGHT_DUPLICATE_WORD", cueId: later.id });
    expect(edit(good, { kind: "attach", cueId: point.id, anchor: missing.anchor, groupIds: ["B"] }))
      .toEqual({ ok: false, code: "SPOTLIGHT_DUPLICATE_CUE", cueId: point.id });
  });
});
