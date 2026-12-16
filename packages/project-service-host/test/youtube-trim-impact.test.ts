import { describe, expect, it } from "vitest";
import { classify, compareTrim, severity } from "../browser/next/youtube-trim-impact.js";
import type { TrimItem, TrimState, TrimNotice } from "../browser/next/youtube-trim-impact.js";

const active = { status: "active" } as const;
const inactive = { status: "inactive" } as const;
const inClip = { status: "clipped", side: "in" } as const;
const outClip = { status: "clipped", side: "out" } as const;
const bothClip = { status: "clipped", side: "both" } as const;
const frame = (id: string, state: TrimState = active): TrimItem => Object.freeze({ kind: "frame", id, ...state });
const highlight = (id: string, state: TrimState = active): TrimItem => Object.freeze({ kind: "highlight", id, ...state });
const transition = (a: string, b: string, state: typeof active | typeof inactive = active): TrimItem =>
  Object.freeze({ kind: "transition", id: Object.freeze([a, b] as const), ...state });
const snapshot = (...items: TrimItem[]) => Object.freeze(items);
const noChange = { preview: { status: "unchanged", warning: false }, notice: null };

function impact(before: readonly TrimItem[], after: readonly TrimItem[], warning: boolean): TrimNotice {
  const result = compareTrim(before, after);
  expect(result.preview).toEqual({ status: "changed", warning, impact: result.notice });
  expect(result.notice).not.toBeNull();
  return result.notice!;
}

describe("YouTube trim consequences", () => {
  it("suppresses disabled, empty, unchanged, and duration-only results", () => {
    const a = snapshot(frame("a"), highlight("b", outClip), transition("a", "b", inactive));
    expect(compareTrim(a, snapshot(frame("a", inactive), highlight("b", inactive), transition("a", "b", inactive)), false))
      .toEqual({ preview: { status: "disabled", warning: false }, notice: null });
    expect(compareTrim([], [])).toEqual(noChange);
    expect(compareTrim(a, [...a].reverse())).toEqual(noChange);
    expect(compareTrim([frame("a", inactive)], [frame("a", inactive)])).toEqual(noChange);
    expect(compareTrim(
      [Object.freeze({ ...frame("a"), visibleSeconds: 8 }), Object.freeze({ ...highlight("b", outClip), visibleSeconds: 3 })],
      [Object.freeze({ ...frame("a"), visibleSeconds: 4 }), Object.freeze({ ...highlight("b", outClip), visibleSeconds: 1 })],
    )).toEqual(noChange);
    expect(severity([frame("a", inactive)], [])).toBeNull();
  });

  it("classifies every state and side pair, with no duration inference", () => {
    const states = [active, inClip, outClip, bothClip, inactive] as const;
    const matrix = [
      [null, "shortened", "shortened", "shortened", "excluded"],
      ["restored", null, "shortened", "shortened", "excluded"],
      ["restored", "shortened", null, "shortened", "excluded"],
      ["restored", "shortened", "shortened", null, "excluded"],
      ["restored", "restored", "restored", "restored", null],
    ];
    states.forEach((before, i) => states.forEach((after, j) => {
      expect(classify(frame("a", before), frame("a", after))).toBe(matrix[i]![j]);
    }));
  });

  it("retains subordinate categories and kind counts, irrespective of input order", () => {
    const before = snapshot(frame("same"), highlight("same", inactive), transition("a", "b"), frame("b", inClip), transition("b", "a"));
    const after = snapshot(frame("same", inactive), highlight("same", bothClip), transition("a", "b", inactive), frame("b", outClip), transition("b", "a"));
    const notice = impact(before, after, true);
    expect(notice.severity).toBe("excluded");
    expect(notice.counts).toEqual({ excluded: 2, restored: 1, shortened: 1 });
    expect(notice.byKind).toEqual({
      frame: { excluded: 1, restored: 0, shortened: 1 },
      highlight: { excluded: 0, restored: 1, shortened: 0 },
      transition: { excluded: 1, restored: 0, shortened: 0 },
    });
    expect(notice.changes).toEqual([
      { kind: "frame", id: "b", category: "shortened", before: inClip, after: outClip },
      { kind: "frame", id: "same", category: "excluded", before: active, after: inactive },
      { kind: "highlight", id: "same", category: "restored", before: inactive, after: bothClip },
      { kind: "transition", id: ["a", "b"], category: "excluded", before: active, after: inactive },
    ]);
    expect(compareTrim([...before].reverse(), [...after].reverse())).toEqual(compareTrim(before, after));
  });

  it("counts previously inactive items in all-inactive severity, not new exclusions", () => {
    const before = snapshot(frame("old", inactive), highlight("last", inClip), transition("old", "last", inactive));
    const after = snapshot(frame("old", inactive), highlight("last", inactive), transition("old", "last", inactive));
    const notice = impact(before, after, true);
    expect(notice.severity).toBe("all");
    expect(notice.counts).toEqual({ excluded: 1, restored: 0, shortened: 0 });
    expect(notice.changes).toHaveLength(1);
    expect(compareTrim(after, after)).toEqual(noChange);
  });

  it("ranks restoration above shortening and warns only on exclusions", () => {
    const before = snapshot(frame("a", inactive), highlight("b", inClip));
    const after = snapshot(frame("a", outClip), highlight("b", bothClip));
    const notice = impact(before, after, false);
    expect(notice.severity).toBe("restored");
    expect(notice.counts).toEqual({ excluded: 0, restored: 1, shortened: 1 });
    expect(impact([highlight("b", inClip)], [highlight("b", bothClip)], false).severity).toBe("shortened");
    expect(impact([frame("a", outClip)], [frame("a")], false).severity).toBe("restored");
    expect(impact([transition("a", "b", inactive)], [transition("a", "b")], false).severity).toBe("restored");
  });

  it("recomputes round trips and does not alias input IDs or carry old notices", () => {
    const before = snapshot(frame("a"), highlight("h"), transition("a", "b"));
    const after = snapshot(frame("a", outClip), highlight("h", inactive), transition("a", "b", inactive));
    const first = impact(before, after, true);
    const restored = impact(after, before, false);
    expect(restored.counts).toEqual({ excluded: 0, restored: 3, shortened: 0 });
    expect(restored.severity).toBe("restored");
    expect(compareTrim(before, before)).toEqual(noChange);
    const again = impact(before, after, true);
    expect(again).toEqual(first);
    expect(again).not.toBe(first);
    expect(again.changes).not.toBe(first.changes);
    expect(again.changes[2]!.id).not.toBe(after[2]!.id);
    expect(after[0]).toEqual(frame("a", outClip));
  });

  it("requires unique normalized identities rather than counting each box or fabricating missing items", () => {
    expect(() => compareTrim([highlight("h"), highlight("h")], [highlight("h")])).toThrow(/Duplicate/);
    expect(() => compareTrim([highlight("h")], [highlight("h"), highlight("h", inactive)])).toThrow(/Duplicate/);
    expect(() => compareTrim([frame("a")], [frame("b", inactive)])).toThrow(/same identities/);
    expect(() => compareTrim([transition("a", "b")], [transition("b", "a", inactive)])).toThrow(/same identities/);
    expect(() => compareTrim([], [frame("a")])).toThrow(/same identities/);
    expect(() => compareTrim([frame("a")], [])).toThrow(/same identities/);
    expect(() => compareTrim([frame("a")], [{ kind: "frame", id: "a", status: "clipped" } as TrimItem])).toThrow(/state/);
    expect(() => compareTrim([frame("a")], [{ kind: "frame", id: "a", status: "clipped", side: "middle" } as unknown as TrimItem])).toThrow(/state/);
    expect(() => compareTrim([frame("a")], [{ kind: "frame", id: "a", status: "active", side: "in" } as unknown as TrimItem])).toThrow(/state/);
    expect(() => compareTrim([frame("a")], [{ kind: "frame", id: "a", status: "unknown" } as unknown as TrimItem])).toThrow(/state/);
    expect(() => compareTrim([transition("a", "b")], [{ kind: "transition", id: ["a", "b"], status: "clipped", side: "out" } as unknown as TrimItem])).toThrow(/state/);
    expect(() => compareTrim([frame("")], [frame("")])).toThrow(/identity/);
    expect(() => compareTrim([transition("a", "b")], [{ kind: "transition", id: ["a", ""], status: "active" }])).toThrow(/identity/);
  });
});
