import { describe, expect, it } from "vitest";
import {
  blockEdgeHit, highlightSupportTarget, buildGeometry, clampSource, nearestWordEdge, edgePosition, edgeTarget, overlaps, cameraDisplayLane, layoutLane, endStopTransition, playbackRange, stepWord, timeDisplay, timeToX,
  validateTimeline, validateTimelineState, wordAction, wordAt, wordSeek, xToTime,
} from "../browser/next/youtube-timeline-model.js";

const input = {
  footage: { startSeconds: 10, endSeconds: 15 },
  use: { startSeconds: 11.1, endSeconds: 14.6 },
  words: [
    { id: "a", text: "repeat", startSeconds: 10.5, endSeconds: 11.4 },
    { id: "b", text: "repeat", startSeconds: 11.4, endSeconds: 11.9 },
    { id: "c", text: "extraordinary", startSeconds: 12, endSeconds: 14 },
    { id: "d", text: "end", startSeconds: 14, endSeconds: 15 },
  ],
  holds: [{ id: "hold-b", startSeconds: 11.4, endSeconds: 11.9 }],
  highlights: [
    { id: "h1", startSeconds: 11.4, endSeconds: 13 },
    { id: "h2", startSeconds: 12, endSeconds: 15 },
  ],
};

describe("YouTube word timeline", () => {
  it("snaps nearest exact source-word edges independently of trim and validates directed pairs", () => {
    const model = validateTimeline({ ...input, holds: [
      { id: "first", startSeconds: 10.5, endSeconds: 11.4 },
      { id: "last", startSeconds: 14, endSeconds: 15 },
    ] })!;
    const g = buildGeometry(model, () => 30)!;
    expect(nearestWordEdge(model.words, g, -100, "start")).toBe(0);
    expect(nearestWordEdge(model.words, g, 10000, "end")).toBe(3);
    expect(nearestWordEdge(model.words, g, timeToX(g, 11.4)!, "start")).toBe(1);
    expect(nearestWordEdge(model.words, g, timeToX(g, 11.4)!, "end")).toBe(0);
    const pair = { from: "first", to: "last", gap: 2, canMove: true, effective: "linear" };
    const selected = { kind: "transition", from: pair.from, to: pair.to };
    const state = { ...model, pairs: [pair], selected, sourceTimeSeconds: null, playing: false, clockAvailable: false };
    expect(validateTimelineState(state)?.selected).toEqual(selected);
    expect(validateTimelineState({ ...state, pairs: [{ ...pair, to: "first" }] })).toBeNull();
    expect(validateTimelineState({ ...state, selected: { ...selected, to: "missing" } })).toBeNull();
    expect(validateTimelineState({ ...state, pairs: [{ ...pair, gap: 0, canMove: false }] })).toBeNull();
  });

  it("keeps true word IDs and uses half-open source spans including silence", () => {
    const m = validateTimeline(input)!;
    expect(m).not.toBeNull();
    expect(wordAt(m.words, 11, m.use)).toBeNull();
    expect(wordAt(m.words, 11.1, m.use)?.id).toBe("a");
    expect(wordAt(m.words, 11.4, m.use)?.id).toBe("b");
    expect(wordAt(m.words, 11.95, m.use)).toBeNull();
    expect(wordAt(m.words, 12, m.use)?.id).toBe("c");
    expect(wordAt(m.words, 14.599, m.use)?.id).toBe("d");
    expect(wordAt(m.words, 14.6, m.use)).toBeNull();
    expect(wordAt(m.words, NaN, m.use)).toBeNull();
    expect(wordSeek(m, "a")).toBe(11.1);
    expect(wordSeek(m, "b")).toBe(11.4);
    expect(wordSeek(m, "repeat")).toBeNull();
    expect(wordAction(m, "a", "highlight", true)).toBe(false);
    expect(wordAction(m, "b", "camera", true)).toBe(false);
    expect(wordAction(m, "b", "highlight", true)).toBe(true);
    expect(wordAction(m, "c", "camera", true)).toBe(true);
    expect(wordAction(m, "d", "camera", true)).toBe(true);
    expect(wordAction(m, "c", "camera", false)).toBe(false);
    expect(wordAction(m, "c", "other" as "camera", true)).toBe(false);
    expect(wordAction(m, "unknown", "highlight", true)).toBe(false);
  });

  it("keeps a clipped logged first word seekable and camera-eligible but refuses its earlier highlight onset", () => {
    const model = validateTimeline({ footage: { startSeconds: 0, endSeconds: 4 },
      use: { startSeconds: 0, endSeconds: 4 }, holds: [], words: [
        { id: "clipped", text: "first", startSeconds: 0, endSeconds: 1, onsetSeconds: -0.1 },
        { id: "next", text: "next", startSeconds: 1, endSeconds: 4, onsetSeconds: 1 },
      ] })!;
    expect(model).not.toBeNull();
    expect(wordSeek(model, "clipped")).toBe(0);
    expect(wordAction(model, "clipped", "camera", true)).toBe(true);
    expect(wordAction(model, "clipped", "highlight", true)).toBe(false);
    expect(wordAction(model, "next", "highlight", true)).toBe(true);
  });

  it("checks the original whole word against retained holds and rechecks stale IDs", () => {
    const m = validateTimeline({ ...input, holds: [{ id: "after-out", startSeconds: 14.7, endSeconds: 15 }] })!;
    expect(wordAction(m, "d", "camera", true)).toBe(false);
    expect(wordAction(m, "d", "highlight", true)).toBe(true);
    const trimmed = validateTimeline({ ...m, use: { startSeconds: 11.4, endSeconds: 14 } })!;
    expect(wordSeek(trimmed, "a")).toBeNull();
    expect(wordSeek(trimmed, "d")).toBeNull();
    expect(wordAction(trimmed, "d", "highlight", true)).toBe(false);
    expect(wordAction(trimmed, "b", "camera", true)).toBe(true);
    expect(overlaps(input.words[0]!, input.words[1]!)).toBe(false);
    expect(overlaps(input.highlights[0]!, input.highlights[1]!)).toBe(true);
    const touching = validateTimeline({ ...input, holds: [
      { id: "one", startSeconds: 10, endSeconds: 11.4 },
      { id: "two", startSeconds: 11.9, endSeconds: 12 },
    ] })!;
    expect(wordAction(touching, "b", "camera", true)).toBe(true);
  });

  it("bounds transport, steps by actual word identity and resumes at In after Out", () => {
    const m = validateTimeline(input)!;
    expect(clampSource(m.use, -100)).toBe(11.1);
    expect(clampSource(m.use, 100)).toBe(14.6);
    expect(clampSource(m.use, Infinity)).toBeNull();
    expect(stepWord(m, 11.1, -1)).toBe(11.1);
    expect(stepWord(m, 11.1, 1)).toBe(11.4);
    expect(stepWord(m, 11.95, 1)).toBe(12);
    expect(stepWord(m, 11.95, -1)).toBe(11.4);
    expect(stepWord(m, 14.6, 1)).toBe(14);
    expect(stepWord(m, 14.6, -1)).toBe(14);
    expect(stepWord(m, NaN, 1)).toBeNull();
    expect(playbackRange(m, 13.123456)).toEqual({ startSeconds: 13.123456, endSeconds: 14.6 });
    expect(playbackRange(m, 14.6)).toEqual({ startSeconds: 11.1, endSeconds: 14.6 });
    expect(playbackRange(m, -1)).toEqual({ startSeconds: 11.1, endSeconds: 14.6 });
    expect(timeDisplay(m.use, 15)).toEqual({ elapsed: "3.5", duration: "3.5", source: "14.6" });
    expect(timeDisplay(m.use, NaN)).toBeNull();
    const one = validateTimeline({ ...input, use: { startSeconds: 12.5, endSeconds: 13 } })!;
    expect(stepWord(one, 12.9, -1)).toBe(12.5);
    expect(stepWord(one, 12.5, 1)).toBe(12.5);
    expect(wordAction(one, "c", "highlight", true)).toBe(false);
    expect(playbackRange(one, 13)).toEqual({ startSeconds: 12.5, endSeconds: 13 });
    const full = validateTimeline({ ...input, use: input.footage })!;
    expect(wordAt(full.words, 10, full.use)).toBeNull();
    expect(stepWord(full, 10, -1)).toBe(10);
    expect(stepWord(full, 10, 1)).toBe(10.5);
    expect(playbackRange(full, 14.9)?.endSeconds).toBe(15);
    expect(wordAt(full.words, 15, full.use)).toBeNull();
  });

  it("does not invent word or clock evidence when unavailable", () => {
    const empty = validateTimeline({ ...input, words: [] })!;
    expect(empty).not.toBeNull();
    expect(wordAction(empty, "a", "camera", true)).toBe(false);
    expect(stepWord(empty, 12, 1)).toBeNull();
    expect(playbackRange(empty, 12)).toBeNull();
    const silence = validateTimeline({ ...input, use: { startSeconds: 11.91, endSeconds: 11.99 } })!;
    expect(playbackRange(silence, 11.91)).toBeNull();
    expect(stepWord(silence, 11.91, 1)).toBeNull();
    const state = { ...input, sourceTimeSeconds: null, playing: false, clockAvailable: false };
    expect(validateTimelineState(state)?.editable).toBe(false);
    expect(validateTimelineState({ ...state, editable: "true" })?.editable).toBe(false);
    expect(validateTimelineState({ ...state, clockAvailable: true })).toBeNull();
    expect(validateTimelineState({ ...state, playing: true })).toBeNull();
    expect(validateTimelineState({ ...state, playing: "false" })).toBeNull();
    expect(validateTimelineState({ ...state, clockAvailable: "false" })).toBeNull();
    expect(validateTimelineState({ ...state, selected: { kind: "other", id: "h1" } })).toBeNull();
    expect(validateTimelineState({ ...state, selected: { kind: "highlight", id: "" } })).toBeNull();
    expect(validateTimelineState({ ...state, sourceTimeSeconds: NaN })).toBeNull();
    expect(validateTimelineState({ ...state, sourceTimeSeconds: 16, clockAvailable: true, editable: true })?.editable).toBe(true);
  });

  it("shares a reversible map for words, gaps, trim marks, lane spans and playhead", () => {
    const m = validateTimeline(input)!;
    const g = buildGeometry(m, w => w.text.length * 9 + 16)!;
    expect(g.pieces).toHaveLength(6);
    for (const t of [10, 10.25, 10.5, 11.1, 11.4, 11.9, 11.95, 12, 12.53, 14, 14.6, 15]) {
      expect(xToTime(g, timeToX(g, t)!)).toBeCloseTo(t, 10);
    }
    expect(timeToX(g, 10)).toBe(0);
    expect(timeToX(g, 15)).toBe(g.width);
    expect(xToTime(g, -1)).toBe(10);
    expect(xToTime(g, g.width + 1)).toBe(15);
    expect(timeToX(g, NaN)).toBeNull();
    expect(xToTime(g, Infinity)).toBeNull();
    expect(buildGeometry(m, () => 0)).toBeNull();
    expect(buildGeometry(m, () => NaN)).toBeNull();
    expect(buildGeometry(m, () => Number.MAX_VALUE)).toBeNull();
    expect(buildGeometry(m, () => 10, -1)).toBeNull();
    expect(buildGeometry(validateTimeline({ ...input, words: [] }), () => 10)?.width).toBe(16);
  });

  it("preserves monotonic geometry and input for long repeated irregular text", () => {
    let t = 0;
    const words = Array.from({ length: 140 }, (_, i) => {
      const startSeconds = t + (i % 3) * 0.03;
      t = startSeconds + 0.05 + (i % 7) * 0.09;
      return Object.freeze({ id: String(i), text: i % 7 ? "word" : "long".repeat(50), startSeconds, endSeconds: t });
    });
    const original = Object.freeze({ footage: Object.freeze({ startSeconds: 0, endSeconds: t }),
      use: Object.freeze({ startSeconds: 0.01, endSeconds: t - 0.01 }), words: Object.freeze(words),
      holds: Object.freeze([]) });
    const m = validateTimeline(original)!;
    const g = buildGeometry(m, w => w.text.length * 8 + 12)!;
    let prior = -1;
    for (let i = 0; i <= 1000; i++) {
      const time = t * i / 1000;
      const x = timeToX(g, time)!;
      expect(x).toBeGreaterThan(prior);
      expect(xToTime(g, x)).toBeCloseTo(time, 9);
      prior = x;
    }
    expect(m.words).toEqual(original.words);
    expect(wordAt(m.words, words[99]!.startSeconds, m.use)?.id).toBe("99");
  });

  it("packs overlapping display spans while preserving retained lane anchors", () => {
    const m = validateTimeline(input)!;
    const items = Object.freeze([
      Object.freeze({ id: "overlap", startSeconds: 12, endSeconds: 15 }),
      Object.freeze({ id: "first", startSeconds: 10, endSeconds: 12.5 }),
      Object.freeze({ id: "touch", startSeconds: 12.5, endSeconds: 13 }),
      Object.freeze({ id: "excluded", startSeconds: 10, endSeconds: 11.1 }),
    ]);
    const packed = layoutLane(items, m.use);
    expect(packed.map(({ item, row, startSeconds, endSeconds }) =>
      [item.id, row, startSeconds, endSeconds])).toEqual([
      ["excluded", 0, 10, 11.1], ["first", 0, 11.1, 12.5], ["overlap", 1, 12, 14.6], ["touch", 0, 12.5, 13],
    ]);
    expect(packed[1]?.item).toBe(items[1]);
    expect(packed.map(x => x.status)).toEqual(["inactive", "clipped", "clipped", "active"]);
    expect(items[0]?.endSeconds).toBe(15);
    expect(layoutLane([], m.use)).toEqual([]);
  });

  it("paints only chronological outer camera edges, preserving authored occupancy and trim status", () => {
    const first = Object.freeze({ id: "first", startSeconds: 11.4, endSeconds: 11.9 });
    const last = Object.freeze({ id: "last", startSeconds: 14, endSeconds: 15 });
    const model = validateTimeline({ ...input, use: input.footage, holds: Object.freeze([last, first]) })!;
    expect(cameraDisplayLane(model.holds, model.use)).toEqual([
      { item: first, row: 0, status: "active", startSeconds: 10, endSeconds: 11.9, startEditable: false, endEditable: true },
      { item: last, row: 0, status: "active", startSeconds: 14, endSeconds: 15, startEditable: true, endEditable: false },
    ]);
    expect(wordAction(model, "a", "camera", true)).toBe(true);
    expect(wordAction(model, "b", "camera", true)).toBe(false);
    expect(model.holds).toEqual([last, first]);
    expect(cameraDisplayLane([first], model.use)).toEqual([
      { item: first, row: 0, status: "active", startSeconds: 10, endSeconds: 15, startEditable: false, endEditable: false },
    ]);
    expect(cameraDisplayLane(model.holds, { startSeconds: 11.6, endSeconds: 13 })).toEqual([
      { item: first, row: 0, status: "clipped", startSeconds: 11.6, endSeconds: 13, startEditable: false, endEditable: false },
      { item: last, row: 0, status: "inactive", startSeconds: 14, endSeconds: 15, startEditable: true, endEditable: false },
    ]);
    expect(cameraDisplayLane(model.holds, { startSeconds: 12, endSeconds: 13 })).toEqual([
      { item: first, row: 0, status: "inactive", startSeconds: 11.4, endSeconds: 11.9, startEditable: false, endEditable: true },
      { item: last, row: 0, status: "inactive", startSeconds: 14, endSeconds: 15, startEditable: true, endEditable: false },
    ]);
    expect(cameraDisplayLane([], model.use)).toEqual([]);
    const middle = { id: "middle", startSeconds: 12, endSeconds: 13 };
    expect(cameraDisplayLane([last, middle, first], model.use)[1]).toMatchObject({
      item: middle, startSeconds: 12, endSeconds: 13, startEditable: true, endEditable: true,
    });
    expect(cameraDisplayLane([first, middle], model.use)[1]).toMatchObject({
      item: middle, startSeconds: 12, endSeconds: 15, endEditable: false,
    });
    // Trimming out both outer frames holds the middle one across the whole trim.
    expect(cameraDisplayLane([last, middle, first], { startSeconds: 11.95, endSeconds: 13.5 })).toEqual([
      { item: first, row: 0, status: "inactive", startSeconds: 11.4, endSeconds: 11.9, startEditable: false, endEditable: true },
      { item: middle, row: 0, status: "active", startSeconds: 11.95, endSeconds: 13.5, startEditable: false, endEditable: false },
      { item: last, row: 0, status: "inactive", startSeconds: 14, endSeconds: 15, startEditable: true, endEditable: false },
    ]);
  });

  it("retains excluded camera and overlapping highlights at exact source locations across both edges", () => {
    const full = validateTimeline({ ...input, use: input.footage })!;
    const original = structuredClone(full);
    for (const use of [{ startSeconds: 13, endSeconds: 14 }, { startSeconds: 10, endSeconds: 11 },
      { startSeconds: 11.9, endSeconds: 12 }]) {
      const cut = validateTimeline({ ...full, use })!;
      const frames = layoutLane(cut.holds, cut.use);
      expect(frames).toEqual([{ item: full.holds[0], row: 0, status: "inactive", startSeconds: 11.4, endSeconds: 11.9 }]);
      expect(layoutLane(cut.highlights, cut.use).map(x => x.item.id).sort()).toEqual(["h1", "h2"]);
      expect(layoutLane(full.holds, full.use)[0]?.status).toBe("active");
      expect(full).toEqual(original);
    }
    const empty = { id: "point", status: "inactive", startSeconds: 12, endSeconds: 12 } as const;
    const peer = { ...empty, id: "peer" };
    const fade = { id: "fade", status: "clipped", startSeconds: 14, endSeconds: 15 } as const;
    const open = { id: "open", status: "active", startSeconds: 14, endSeconds: 15 } as const;
    const model = validateTimeline({ ...full, highlights: [empty, peer, fade, open] })!;
    expect(layoutLane(model.highlights, model.use).map(x => [x.item.id, x.status, x.row])).toEqual([
      ["point", "inactive", 0], ["peer", "inactive", 1], ["fade", "clipped", 0], ["open", "active", 1],
    ]);
    expect(validateTimeline({ ...full, highlights: [{ ...empty, status: "active" }] })).toBeNull();
    expect(validateTimeline({ ...full, highlights: [{ ...fade, status: "inactive" }] })).toBeNull();
    expect(validateTimeline({ ...full, holds: [empty] })).toBeNull();
  });

  it("packs six simultaneous highlights into distinct reachable rows without changing their anchors", () => {
    const items = Array.from({ length: 6 }, (_, i) => ({
      id: "overlap-" + i, startSeconds: 11.4, endSeconds: 15,
      edges: { startWordId: "b", endWordId: "d" },
    }));
    const m = validateTimeline({ ...input, words: input.words.map(w => ({ ...w, onsetSeconds: w.startSeconds })),
      highlights: items })!;
    const rows = layoutLane(m.highlights, m.use);
    expect(rows.map(r => r.row)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(rows.map(r => r.item)).toEqual(items);
    expect(rows.every(r => r.endSeconds === m.use.endSeconds)).toBe(true);
    const retained = { id: "retained", startSeconds: 10.5, endSeconds: 11,
      edges: { startWordId: "a", endWordId: null } };
    expect(layoutLane([retained], m.use)).toEqual([{ item: retained, status: "inactive",
      startSeconds: 10.5, endSeconds: 11, row: 0 }]);
  });

  it("snaps to exact full-source onsets, distinguishes repeated words and last vs beyond", () => {
    const m = validateTimeline({ ...input, words: input.words.map(w => ({ ...w, onsetSeconds: w.startSeconds })),
      highlights: [{ ...input.highlights[0]!, edges: { startWordId: "a", endWordId: "d" } }] })!;
    const g = buildGeometry(m, () => 40)!;
    expect(edgeTarget(m, g, "start", edgePosition(m, g, "a")!)).toEqual({ wordId: "a" });
    expect(edgeTarget(m, g, "start", edgePosition(m, g, "b")!)).toEqual({ wordId: "b" });
    expect(edgeTarget(m, g, "end", g.width)).toEqual({ wordId: "d" });
    expect(edgeTarget(m, g, "end", g.width + .1)).toEqual({ wordId: null });
    expect(edgePosition(m, g, null)).toBeGreaterThan(g.width);
    expect(edgeTarget(m, g, "start", g.width + 100)).toEqual({ wordId: "d" });
    expect(edgeTarget(m, g, "end", NaN)).toBeNull();
    expect(edgeTarget(validateTimeline(input), g, "end", 20)).toBeNull();
    expect(validateTimeline({ ...m, highlights: [{ ...m.highlights[0], edges: { startWordId: "d", endWordId: "a" } }] })).toBeNull();
    expect(validateTimeline({ ...m, highlights: [{ ...m.highlights[0], edges: { startWordId: "missing", endWordId: null } }] })).toBeNull();
    const single = validateTimeline({ ...input, words: [{ id: "only", text: "word",
      startSeconds: 10, endSeconds: 15, onsetSeconds: 9.8 }], holds: [], highlights: [] })!;
    const one = buildGeometry(single, () => 40)!;
    expect(edgePosition(single, one, "only")).toBe(0);
    expect(edgeTarget(single, one, "end", one.width)).toEqual({ wordId: "only" });
    expect(edgeTarget(single, one, "end", one.width + 1)).toEqual({ wordId: null });
  });

  it("requests a stop once per observed playing session, including overshoot", () => {
    const at = (sourceTimeSeconds: number, playing = true) =>
      validateTimelineState({ ...input, sourceTimeSeconds, playing, clockAvailable: true });
    expect(endStopTransition(false, at(14.599))).toEqual({ latched: false, pause: false });
    expect(endStopTransition(false, at(14.6))).toEqual({ latched: true, pause: true });
    expect(endStopTransition(true, at(15))).toEqual({ latched: true, pause: false });
    expect(endStopTransition(true, at(12))).toEqual({ latched: true, pause: false });
    expect(endStopTransition(true, null)).toEqual({ latched: true, pause: false });
    expect(endStopTransition(true, at(14.6, false))).toEqual({ latched: false, pause: false });
    expect(endStopTransition(false, at(15))).toEqual({ latched: true, pause: true });
    const empty = validateTimelineState({ ...input, words: [], sourceTimeSeconds: 15,
      playing: true, clockAvailable: true });
    expect(endStopTransition(false, empty)).toEqual({ latched: false, pause: false });
  });

  it("rejects malformed timing and lane items instead of silently repairing evidence", () => {
    const first = input.words[0]!;
    const invalid = [
      null, { ...input, footage: { startSeconds: -1, endSeconds: 15 } },
      { ...input, use: { startSeconds: 9, endSeconds: 14 } },
      { ...input, use: { startSeconds: 14, endSeconds: 14 } },
      { ...input, words: [first, { ...input.words[1]!, id: first.id }, ...input.words.slice(2)] },
      { ...input, words: [first, { ...input.words[1]!, startSeconds: 11.3 }, ...input.words.slice(2)] },
      { ...input, words: [input.words[1], first, ...input.words.slice(2)] },
      { ...input, words: [{ ...first, text: " " }, ...input.words.slice(1)] },
      { ...input, words: [{ ...first, id: "" }, ...input.words.slice(1)] },
      { ...input, words: [{ ...first, startSeconds: 9 }, ...input.words.slice(1)] },
      { ...input, holds: [{ ...input.holds[0], label: "" }] },
      { ...input, words: [{ ...first, startSeconds: NaN }, ...input.words.slice(1)] },
      { ...input, words: [{ ...first, endSeconds: first.startSeconds }, ...input.words.slice(1)] },
      { ...input, words: input.words.slice(0, -1) },
      { ...input, holds: null },
      { ...input, holds: [{ id: "bad", startSeconds: NaN, endSeconds: 14 }] },
      { ...input, holds: [input.holds[0], input.holds[0]] },
      { ...input, holds: [...input.holds, { id: "collision", startSeconds: 11.8, endSeconds: 12 }] },
      { ...input, highlights: [{ id: "bad", startSeconds: 10, endSeconds: 16 }] },
      { ...input, highlights: [input.highlights[0], input.highlights[0]] },
    ];
    for (const item of invalid) expect(validateTimeline(item)).toBeNull();
    expect(wordAction(null, "b", "camera", true)).toBe(false);
  });
});

it("arbitrates direct edges by row, four-pixel reach, selected boundary and narrow center", () => {
  const edges = [
    { id: "a", edge: "end" as const, left: 0, right: 30, x: 30, top: 0 },
    { id: "b", edge: "start" as const, left: 30, right: 42, x: 30, top: 0 },
    { id: "b", edge: "end" as const, left: 30, right: 42, x: 42, top: 0 },
    { id: "other", edge: "start" as const, left: 30, right: 50, x: 30, top: 28 },
  ];
  expect(blockEdgeHit(edges, 30, 10, "a")?.id).toBe("a");
  expect(blockEdgeHit(edges, 30, 10, "b")?.id).toBe("b");
  expect(blockEdgeHit(edges, 36, 10, "b")).toBeNull();
  expect(blockEdgeHit(edges, 46, 10)?.edge).toBe("end");
  expect(blockEdgeHit(edges, 46.1, 10)).toBeNull();
  expect(blockEdgeHit(edges, 30, 32, "a")?.id).toBe("other");
  expect(blockEdgeHit(edges, 30, 24)).toBeNull();
});
it("snaps painted fade support in nonuniform word geometry and distinguishes beyond-end", () => {
  const m = validateTimeline({ ...input, words: input.words.map(w => ({ ...w, onsetSeconds: w.startSeconds })) })!;
  const g = buildGeometry(m, w => w.id === "c" ? 110 : 28)!;
  const x = timeToX(g, 12.6)!;
  expect(highlightSupportTarget(m, g, "end", x, .6)).toEqual({ wordId: "c" });
  expect(highlightSupportTarget(m, g, "start", timeToX(g, 12)!, .6)).toEqual({ wordId: "c" });
  expect(highlightSupportTarget(m, g, "end", g.width, .6)).toEqual({ wordId: "d" });
  expect(highlightSupportTarget(m, g, "end", g.width + 1, .6)).toEqual({ wordId: null });
});
