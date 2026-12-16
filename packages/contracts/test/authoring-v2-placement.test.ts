import { describe, expect, it } from "vitest";
import {
  placementAnchorKeyV2, resolveTimedPlacementV2,
} from "../src/authoring-v2-placement.js";
import type { PlacementResolutionContextV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, RationalTime, TimedPlacement, UnplacedPlacement } from "@vera/contracts/v2";
import { anchor, docOf, id, rowOf } from "./support/helper-examples-v2.js";

type Point = NonNullable<TimedPlacement["start"]>;
const rat = (numerator: number, denominator = 1): RationalTime => ({ numerator, denominator });
const point = (row: NarrationBlockV2, i: number) => ({ kind: "word", anchor: anchor(row, i) } as const);
const audible = (row: NarrationBlockV2, i: number) =>
  ({ kind: "audible_word_end", anchor: { ...anchor(row, i), affinity: "after" } } as const);
const gap = (beforeBlockId: string, afterBlockId: string) =>
  ({ kind: "between_blocks", beforeBlockId, afterBlockId } as const);
const edge = (eventId: string, side: "start" | "end") =>
  ({ kind: "event_edge", eventId, edge: side } as const);
const bindings = (...entries: [Point, RationalTime][]) =>
  Object.fromEntries(entries.map(([p, time]) => [placementAnchorKeyV2(p), time]));

function context(row = rowOf(), times: Record<string, RationalTime> = {}): PlacementResolutionContextV2 {
  return { document: docOf(row), blockId: row.id, rowBounds: { start: rat(0), end: rat(5) }, anchorTimes: times };
}
function resolved(start: RationalTime, end: RationalTime, duration: RationalTime) {
  return { status: "resolved", interval: { start, end, duration }, diagnostics: [] };
}
function resolve(placement: TimedPlacement | UnplacedPlacement, ctx: PlacementResolutionContextV2) {
  const before = structuredClone({ placement, ctx });
  const result = resolveTimedPlacementV2(placement, ctx);
  expect({ placement, ctx }).toEqual(before);
  return result;
}
function refusal(placement: TimedPlacement, ctx: PlacementResolutionContextV2, code: string) {
  const result = resolve(placement, ctx);
  expect(result).toMatchObject({
    status: "refused", interval: null,
    diagnostics: [{ code, jsonPath: "/placement" }],
  });
  expect(typeof result.diagnostics[0]!.message).toBe("string");
  expect(result.diagnostics[0]!.message).not.toBe("");
}

describe("placement anchor identity", () => {
  it("keys each point by independent identity fields and survives serialization", () => {
    const row = rowOf();
    const a = anchor(row, 0);
    const word = point(row, 0);
    const cases: [Point, unknown[]][] = [
      [word, ["word", id(10), id(1000), "before", "one", 1]],
      [point(row, 2), ["word", id(10), id(1002), "before", "one", 1]],
      [{ kind: "word", anchor: { ...a, blockId: id(99) } }, ["word", id(99), id(1000), "before", "one", 1]],
      [{ kind: "word", anchor: { ...a, quotedWord: "other" } }, ["word", id(10), id(1000), "before", "other", 1]],
      [{ kind: "word", anchor: { ...a, anchorVersion: 2 } }, ["word", id(10), id(1000), "before", "one", 2]],
      [audible(row, 0), ["word", id(10), id(1000), "after", "one", 1]],
      [gap(id(10), id(20)), ["between_blocks", id(10), id(20)]],
      [gap(id(20), id(10)), ["between_blocks", id(20), id(10)]],
      [gap(id(10), id(30)), ["between_blocks", id(10), id(30)]],
      [edge(id(500), "start"), ["event_edge", id(500), "start"]],
      [edge(id(500), "end"), ["event_edge", id(500), "end"]],
      [edge(id(501), "start"), ["event_edge", id(501), "start"]],
    ];
    const keys = cases.map(([p, tuple]) => {
      const expected = JSON.stringify(tuple);
      const snapshot = structuredClone(p);
      expect(placementAnchorKeyV2(p)).toBe(expected);
      expect(placementAnchorKeyV2(structuredClone(p))).toBe(expected);
      expect(p).toEqual(snapshot);
      return expected;
    });
    expect(new Set(keys).size).toBe(cases.length);
  });
});

describe("exact timed placement", () => {
  it("resolves all three two-fact combinations and an agreeing triple at row boundaries", () => {
    const row = rowOf();
    const start = point(row, 0), middle = point(row, 1), end = audible(row, 3);
    const ctx = context(row, bindings([start, rat(0)], [middle, rat(5, 2)], [end, rat(5)]));
    expect(resolve({ kind: "timed", start, end }, ctx)).toEqual(resolved(rat(0), rat(5), rat(5)));
    expect(resolve({ kind: "timed", start: middle, durationMs: 2500 }, ctx))
      .toEqual(resolved(rat(5, 2), rat(5), rat(5, 2)));
    expect(resolve({ kind: "timed", end: middle, durationMs: 2500 }, ctx))
      .toEqual(resolved(rat(0), rat(5, 2), rat(5, 2)));
    expect(resolve({ kind: "timed", start: middle, end, durationMs: 2500 }, ctx))
      .toEqual(resolved(rat(5, 2), rat(5), rat(5, 2)));
    refusal({ kind: "timed", start: middle, end, durationMs: 2499 }, ctx, "PLACEMENT_THREE_POINT_MISMATCH");
  });

  it("reduces fractional arithmetic exactly, including a saved older anchor version", () => {
    const row = rowOf();
    row.version = 4;
    const start = point(row, 0), end = audible(row, 0);
    const ctx = context(row, bindings([start, rat(1, 3)], [end, rat(5, 6)]));
    expect(resolve({ kind: "timed", start, durationMs: 500 }, ctx))
      .toEqual(resolved(rat(1, 3), rat(5, 6), rat(1, 2)));
    expect(resolve({ kind: "timed", end, durationMs: 500 }, ctx))
      .toEqual(resolved(rat(1, 3), rat(5, 6), rat(1, 2)));
    expect(resolve({ kind: "timed", start, end }, ctx))
      .toEqual(resolved(rat(1, 3), rat(5, 6), rat(1, 2)));
    const differentVersion = { ...start, anchor: { ...start.anchor, anchorVersion: 4 } };
    refusal({ kind: "timed", start: differentVersion, end }, ctx, "PLACEMENT_START_UNRESOLVED");
  });

  it("leaves unplaced and duration-only intent unresolved even before row lookup", () => {
    const ctx = { ...context(), document: docOf() };
    expect(resolve({ kind: "unplaced", reason: "Choose later" }, ctx))
      .toEqual({ status: "unplaced", interval: null, diagnostics: [] });
    // A duration-only intent is supported at runtime, before the two-fact saved shape.
    expect(resolve({ kind: "timed", durationMs: 900 } as TimedPlacement, ctx))
      .toMatchObject({ status: "unplaced", interval: null, diagnostics: [{
        code: "PLACEMENT_DURATION_ONLY", jsonPath: "/placement", blockId: ctx.blockId,
      }] });
    refusal({ kind: "point" } as unknown as TimedPlacement, ctx, "PLACEMENT_NOT_TIMED");
  });

  it.each([0, -1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])("refuses invalid duration %s", durationMs => {
    const row = rowOf(), start = point(row, 0);
    refusal({ kind: "timed", start, durationMs }, context(row, bindings([start, rat(1)])), "PLACEMENT_DURATION_INVALID");
  });

  it("refuses missing and excluded narration rows", () => {
    const row = rowOf(), start = point(row, 0);
    const ctx = context(row, bindings([start, rat(1)]));
    const placement = { kind: "timed", start, durationMs: 1000 } as const;
    refusal(placement, { ...ctx, blockId: id(99) }, "PLACEMENT_ROW_NOT_FOUND");
    refusal(placement, { ...ctx, document: docOf({ ...row, state: "excluded" }) }, "PLACEMENT_ROW_NOT_FOUND");
  });

  it.each([
    [rat(1), rat(1)], [rat(2), rat(1)], [rat(-1), rat(5)],
    [rat(0, 2), rat(5)], [rat(0), rat(10, 2)], [rat(0), rat(1, 0)],
    [rat(0), rat(1, -1)], [rat(0), rat(Number.MAX_SAFE_INTEGER + 1)],
  ])("refuses invalid row bounds %j .. %j", (startBound, endBound) => {
    const row = rowOf(), start = point(row, 0);
    const ctx = { ...context(row, bindings([start, rat(1)])), rowBounds: { start: startBound, end: endBound } };
    refusal({ kind: "timed", start, durationMs: 1000 }, ctx, "PLACEMENT_ROW_BOUNDS_INVALID");
  });

  it("requires two facts even when a single anchor is bound", () => {
    const row = rowOf(), start = point(row, 0), end = point(row, 3);
    const ctx = context(row, bindings([start, rat(1)], [end, rat(3)]));
    for (const input of [{ kind: "timed", start }, { kind: "timed", end }, { kind: "timed" }]) {
      refusal(input as TimedPlacement, ctx, "PLACEMENT_TWO_FACTS_REQUIRED");
    }
  });

  it.each([rat(2, 2), rat(0, 2), rat(-1), rat(1, 0), rat(1.5), rat(1, Number.MAX_SAFE_INTEGER + 1)])(
    "refuses an invalid cached time %j at either endpoint", bad => {
      const row = rowOf(), start = point(row, 0), end = point(row, 3);
      refusal({ kind: "timed", start, end }, context(row, bindings([start, bad], [end, rat(4)])), "PLACEMENT_START_UNRESOLVED");
      refusal({ kind: "timed", start, end }, context(row, bindings([start, rat(1)], [end, bad])), "PLACEMENT_END_UNRESOLVED");
    },
  );

  it("distinguishes missing start and end binding from current word membership", () => {
    const row = rowOf(), start = point(row, 0), end = point(row, 3);
    refusal({ kind: "timed", start, end }, context(row, bindings([end, rat(4)])), "PLACEMENT_START_UNRESOLVED");
    refusal({ kind: "timed", start, end }, context(row, bindings([start, rat(1)])), "PLACEMENT_END_UNRESOLVED");
  });

  it.each(["deleted", "duplicate", "quote", "nonspoken", "offset", "foreign row"] as const)(
    "refuses a %s anchor even with its exact cached binding", problem => {
      const row = rowOf(), start = point(row, 0), end = audible(row, 0);
      const ctx = context(row, bindings([start, rat(1)], [end, rat(2)]));
      switch (problem) {
        case "deleted":
          row.text = row.text.slice(4);
          row.tokens.shift();
          for (const token of row.tokens) {
            token.startOffset -= 4;
            token.endOffset -= 4;
          }
          break;
        case "duplicate": row.tokens.push({ ...row.tokens[0]! }); break;
        case "quote":
          row.text = "new" + row.text.slice(3);
          row.tokens[0]!.value = "new";
          break;
        case "nonspoken": row.tokens[0]!.spoken = false; break;
        case "offset": row.tokens[0]!.startOffset = 1; break;
        case "foreign row": {
          ctx.document = docOf({ ...row, id: id(20) });
          ctx.blockId = id(20);
          break;
        }
      }
      refusal({ kind: "timed", start, durationMs: 1000 }, ctx, "PLACEMENT_START_UNRESOLVED");
      refusal({ kind: "timed", end, durationMs: 1000 }, ctx, "PLACEMENT_END_UNRESOLVED");
    },
  );

  it("refuses equal, backwards and negative intervals before checking bounds", () => {
    const row = rowOf(), start = point(row, 0), end = point(row, 3);
    for (const endTime of [rat(2), rat(1)]) {
      refusal({ kind: "timed", start, end }, context(row, bindings([start, rat(2)], [end, endTime])), "PLACEMENT_INTERVAL_INVALID");
    }
    refusal({ kind: "timed", end, durationMs: 1000 }, context(row, bindings([end, rat(1, 2)])), "PLACEMENT_INTERVAL_INVALID");
  });

  it("refuses either endpoint outside a nonzero row, including derived endpoints", () => {
    const row = rowOf(), start = point(row, 0), end = point(row, 3);
    const ctx = { ...context(row, bindings([start, rat(2)], [end, rat(4)])), rowBounds: { start: rat(2), end: rat(4) } };
    expect(resolve({ kind: "timed", start, end }, ctx)).toEqual(resolved(rat(2), rat(4), rat(2)));
    refusal({ kind: "timed", start, durationMs: 2001 }, ctx, "PLACEMENT_OUT_OF_ROW");
    refusal({ kind: "timed", end, durationMs: 2001 }, ctx, "PLACEMENT_OUT_OF_ROW");
  });

  it("accepts safe rational limits but refuses unsafe exact output without rounding", () => {
    const row = rowOf(), start = point(row, 0), end = point(row, 3);
    const max = Number.MAX_SAFE_INTEGER;
    const ctx = context(row, bindings([start, rat(1, max)], [end, rat(2, max)]));
    expect(resolve({ kind: "timed", start, end }, ctx))
      .toEqual(resolved(rat(1, max), rat(2, max), rat(1, max)));
    refusal({ kind: "timed", start, durationMs: 1 }, ctx, "PLACEMENT_TIME_OVERFLOW");
    // Both endpoints and the duration numerator are safe. Only the exact
    // duration denominator (max * (max - 1)) exceeds the wire range.
    const denominatorOnly = context(row, bindings([start, rat(1, max)], [end, rat(1, max - 1)]));
    refusal({ kind: "timed", start, end }, denominatorOnly, "PLACEMENT_TIME_OVERFLOW");
    const nearMax = { ...context(row, bindings([start, rat(max - 1)], [end, rat(max)])),
      rowBounds: { start: rat(max - 2), end: rat(max) } };
    refusal({ kind: "timed", start, durationMs: 500 }, nearMax, "PLACEMENT_TIME_OVERFLOW");
  });

  it("requires actual consecutive blocks, not a cached gap across a section or reversed/missing blocks", () => {
    const row = rowOf(), next = rowOf("next words", 20);
    const between = gap(row.id, next.id), reversed = gap(next.id, row.id), missing = gap(row.id, id(99));
    const ctx = { ...context(row, bindings([between, rat(5)], [reversed, rat(5)], [missing, rat(5)])),
      document: docOf(row, next) };
    expect(resolve({ kind: "timed", end: between, durationMs: 1000 }, ctx))
      .toEqual(resolved(rat(4), rat(5), rat(1)));
    for (const end of [reversed, missing]) {
      refusal({ kind: "timed", end, durationMs: 1000 }, ctx, "PLACEMENT_END_UNRESOLVED");
    }
    const section = { type: "section", id: id(15), orderKey: "a15", title: "Section", version: 1 } as const;
    refusal({ kind: "timed", end: between, durationMs: 1000 },
      { ...ctx, document: docOf(row, section, next) }, "PLACEMENT_END_UNRESOLVED");
  });

  it("resolves named overlay edges only while the event belongs to the target row", () => {
    const row = rowOf(), next = rowOf("next words", 20);
    const start = edge(id(500), "start"), end = edge(id(500), "end");
    const event = {
      id: id(500), version: 1,
      payload: { kind: "visual", payloadId: id(501), pictureKind: "image",
        source: { kind: "media_reference", mediaReferenceId: id(502) },
        sourceUsage: null, audioPolicy: "mute" },
      timing: { kind: "timed", start: point(row, 0), end: audible(row, 3) },
    } as const;
    row.overlayEvents = [event];
    const ctx = { ...context(row, bindings([start, rat(1, 3)], [end, rat(7, 3)])), document: docOf(row, next) };
    expect(resolve({ kind: "timed", start, end }, ctx))
      .toEqual(resolved(rat(1, 3), rat(7, 3), rat(2)));
    row.overlayEvents = [];
    refusal({ kind: "timed", start, durationMs: 1000 }, ctx, "PLACEMENT_START_UNRESOLVED");
    next.overlayEvents = [{ ...event, timing: { kind: "timed", start: point(next, 0), end: audible(next, 1) } }];
    refusal({ kind: "timed", end, durationMs: 1000 }, ctx, "PLACEMENT_END_UNRESOLVED");
  });
});
