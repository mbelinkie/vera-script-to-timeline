import { describe, expect, it } from "vitest";
import { generateV2, prng } from "./support/generate-v2.js";
import { propertySeeds, propertyTimeout } from "./support/property-v2.js";
import { replay, runEdits, shrink, type ReplayResult, type RecordedStep } from "./support/v2-edit-steps.js";

describe("generated authoring v2 edit closure", () => {
  it("replays concrete state-dependent commands without losing authored content", () => {
    const successes = new Set<string>();
    for (const seed of propertySeeds(100)) {
      const document = generateV2(seed, 2 + prng(seed)(10));
      const trace = runEdits(document, seed, 1 + prng(seed ^ 0x4f4f)(50));
      for (const { step, outcome } of trace) {
        if (outcome === "ok") successes.add(step.driver === "saved" ? "saved" : step.driver === "sorting" ? "sorting" : step.command.kind);
      }
      if (seed === 1) expect(replay(document, JSON.parse(JSON.stringify(trace)) as RecordedStep[])).toEqual({ kind: "pass" });
    }
    if (!process.env.VERA_PROPERTY_SEED && !process.env.VERA_PROPERTY_RUNS) {
      expect([...successes].sort()).toEqual(expect.arrayContaining([
        "create_row", "delete_rows", "move_rows", "sorting", "split_row", "join_rows",
        "edit_narration_text", "make_stage_direction", "make_spoken", "create_section",
        "rename_section", "delete_section_break", "stash_rows", "restore_stash", "saved",
      ]));
    }
  }, propertyTimeout(45_000));

  it("shrinks only the same failure, preserving prerequisite operations", () => {
    const run = (steps: readonly string[]): ReplayResult => {
      if (!steps.includes("fail")) return { kind: "pass" };
      if (!steps.includes("create")) return { kind: "dependency" };
      if (!steps.includes("pin")) return { kind: "failure", key: "different", detail: "wrong target" };
      return { kind: "failure", key: "lost-token", detail: "missing" };
    };
    expect(shrink(["noise", "create", "pin", "noise2", "fail"], "lost-token", run)).toEqual(["create", "pin", "fail"]);
  });
});
