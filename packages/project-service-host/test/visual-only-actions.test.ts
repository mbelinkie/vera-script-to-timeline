import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createRowEditSessionV2 } from "@vera/contracts/authoring-v2-rows";
import type { ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";

import { parseHoldSeconds, planVisualOnlyReorder, visualOnlyIds } from "../browser/visual-only-actions.js";

const row = {
  type: "visual_only", id: "row",
  payload: { payloadId: "still-a" },
  additionalVisuals: [
    { payload: { payloadId: "clip-b" } },
    { payload: { payloadId: "still-c" } },
  ],
};

describe("wordless picture controls use the exact model command shape", () => {
  it("moves a whole placement to an exact permutation without changing the saved row", () => {
    expect(visualOnlyIds(row)).toEqual(["still-a", "clip-b", "still-c"]);
    expect(planVisualOnlyReorder(row, "still-c", "clip-b")).toEqual({
      kind: "reorder_visual_only", rowId: "row", payloadIds: ["still-a", "still-c", "clip-b"],
    });
    expect(planVisualOnlyReorder(row, "still-a", null)).toEqual({
      kind: "reorder_visual_only", rowId: "row", payloadIds: ["clip-b", "still-c", "still-a"],
    });
    expect(row.additionalVisuals.map((item) => item.payload.payloadId)).toEqual(["clip-b", "still-c"]);
  });

  it("refuses no-op, missing/self target, duplicate and invalid row shapes", () => {
    expect(planVisualOnlyReorder(row, "still-a", "clip-b")).toBeNull();
    expect(planVisualOnlyReorder(row, "still-a", "still-a")).toBeNull();
    expect(planVisualOnlyReorder(row, "missing", "clip-b")).toBeNull();
    expect(planVisualOnlyReorder(row, "still-a", "missing")).toBeNull();
    expect(planVisualOnlyReorder({ ...row, additionalVisuals: [] }, "still-a")).toBeNull();
    expect(visualOnlyIds({ ...row, additionalVisuals: [{ payload: { payloadId: "still-a" } }] })).toBeNull();
    expect(visualOnlyIds({ ...row, additionalVisuals: {} })).toBeNull();
    expect(visualOnlyIds({ ...row, type: "narration" })).toBeNull();
  });

  it("parses positive holds to integral milliseconds without exponent or overflow", () => {
    for (const [raw, seconds] of [["6.0", 6], [" 2.500 ", 2.5], ["1.001", 1.001], [".001", 0.001], ["4", 4]] as const) {
      expect(parseHoldSeconds(raw)).toBe(seconds);
    }
    for (const raw of ["", "-2", "0", "0.000", "NaN", "Infinity", "4e2", "1.0009", "abc", "1.", "9007199254740992", 6]) {
      expect(parseHoldSeconds(raw)).toBeNull();
    }
  });

  it("#845 saves exact parsed milliseconds and leaves the previous hold intact on refusal", () => {
    const { document } = JSON.parse(readFileSync(new URL(
      "../../../tests/data/authoring_v2/issue_173/compiler/visual-only-image-still-25fps-default.input.golden.json",
      import.meta.url,
    ), "utf8")) as { document: ScriptDocumentV2 };
    const still = document.activeDraft.blocks[0] as VisualOnlyBlockV2;
    still.visualOnlyTiming = { kind: "visual_only", durationOverrideMs: 4000 };
    const session = createRowEditSessionV2(document);
    const apply = (holdSeconds: number) => session.apply({
      kind: "set_visual_only_hold", rowId: still.id, payloadId: still.payload.payloadId, holdSeconds,
    });
    const savedHold = () => (session.document.activeDraft.blocks[0] as VisualOnlyBlockV2).visualOnlyTiming.durationOverrideMs;
    for (const [raw, milliseconds] of [["1.001", 1001], ["16.1", 16100], ["32.2", 32200],
      [".001", 1], [" 2.500 ", 2500], ["6", 6000]] as const) {
      const seconds = parseHoldSeconds(raw);
      expect(seconds, raw).not.toBeNull();
      const result = apply(seconds!);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      expect(savedHold()).toBe(milliseconds);
    }
    for (const raw of ["1.0009", "0", "-2", "NaN", "Infinity", "9007199254740.991", "9007199254740.992"]) {
      expect(parseHoldSeconds(raw), raw).toBeNull();
    }
    // The binary product at this magnitude can itself be a wrong integer.
    const large = parseHoldSeconds("9007199254740.03");
    expect(large).toBe(9007199254740.03);
    expect(apply(large!).ok).toBe(true);
    expect(savedHold()).toBe(9007199254740030);
    expect(session.undo().ok).toBe(true);
    expect(savedHold()).toBe(6000);
    const before = structuredClone(session.document);
    const undoDepth = session.undoDepth;
    for (const seconds of [0, -2, NaN, Infinity, 0.0001, 1.0009, 1.0000000000000002, 9007199254740.992]) {
      const result = apply(seconds);
      expect(result.ok, String(seconds)).toBe(false);
      expect(result.diagnostics.map((item) => item.code)).toContain(
        Number.isFinite(seconds) ? "VISUAL_HOLD_INVALID" : "ROW_COMMAND_INVALID",
      );
      expect(session.document).toEqual(before);
      expect(savedHold()).toBe(6000);
      expect(session.undoDepth).toBe(undoDepth);
    }
  });
});
