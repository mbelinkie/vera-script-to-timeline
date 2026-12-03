import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileTimelineV2, planWallCountdownsV2, resolveMediaRequirementsV2 } from "../src/compiler-core-v2.js";
import type { CompilerDependenciesV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "../src/generated/contracts-v2.js";

function fixture(): { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 } {
  return JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
  ), "utf8")) as { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
}

function wall(): VisualOnlyBlockV2 {
  return {
    type: "visual_only", id: "00000000-0000-4000-8000-000000091001", orderKey: "z0", version: 1,
    payload: {
      kind: "visual", payloadId: "00000000-0000-4000-8000-000000091002",
      pictureKind: "wall_of_text", source: { kind: "wall_of_text", text: "Countdown test" }, audioPolicy: "mute",
    },
    visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
  };
}

describe("Wall of Text countdown planning", () => {
  it("uses the compiled root's exact cut and trims the countdown asset tail", () => {
    const { document, dependencies } = fixture();
    const compiled = compileTimelineV2(document, dependencies);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (!compiled.ok) throw new Error("fixture is not compilable");
    const clip = compiled.manifest.events.find(event => event.kind === "primary_visual")!;
    expect(clip.recordRange).toEqual({ startFrame: 0, endFrame: 96 });
    const row = wall();
    document.activeDraft.blocks.push(row);
    const before = JSON.stringify([document, dependencies]);
    expect(planWallCountdownsV2(document, dependencies, 72)).toEqual({
      ok: true, entries: [{ wallRowId: row.id, wallPayloadId: row.payload.payloadId,
        predecessorEventId: clip.eventId, recordRange: { startFrame: 24, endFrame: 96 },
        sourceRange: { startFrame: 0, endFrame: 72 } }],
    });
    expect(planWallCountdownsV2(document, dependencies, 120)).toEqual({
      ok: true, entries: [{ wallRowId: row.id, wallPayloadId: row.payload.payloadId,
        predecessorEventId: clip.eventId, recordRange: { startFrame: 0, endFrame: 96 },
        sourceRange: { startFrame: 24, endFrame: 120 } }],
    });
    const refusal = {
      ok: false, diagnostics: [{
        code: "WALL_OF_TEXT_BUILD_UNSUPPORTED",
        message: "Wall of Text rows cannot be built yet. Move the row to Stash before building.",
        jsonPath: "/activeDraft/blocks/1/payload", entityId: row.payload.payloadId,
      }],
    };
    expect(compileTimelineV2(document, dependencies)).toEqual(refusal);
    expect(resolveMediaRequirementsV2(document, {
      timing: dependencies.narrationTimingMaps, defaults: dependencies.authoringDefaults,
      sourceDescriptors: dependencies.occurrenceResolutions, frameRate: dependencies.timeline.frameRate,
    })).toEqual(refusal);
    expect(JSON.stringify([document, dependencies])).toBe(before);
  });

  it("does not place a countdown when the first row is a wall", () => {
    const { document, dependencies } = fixture();
    const row = wall();
    row.orderKey = "Zz";
    document.activeDraft.blocks.unshift(row);
    expect(planWallCountdownsV2(document, dependencies, 72)).toEqual({ ok: true, entries: [] });
  });

  it("returns no entries for a valid program without walls", () => {
    const { document, dependencies } = fixture();
    expect(planWallCountdownsV2(document, dependencies, 72)).toEqual({ ok: true, entries: [] });
  });
});
