import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileTimelineV2, planWallCountdownsV2, resolveMediaRequirementsV2 } from "../src/compiler-core-v2.js";
import { createRowEditSessionV2, deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2 } from "../src/authoring-v2-rows.js";
import type { CompilerDependenciesV2, NarrationBlockV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "../src/generated/contracts-v2.js";

function fixture(name = "flat"): { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 } {
  return JSON.parse(readFileSync(new URL(
    `../../../tests/data/authoring_v2/issue_173/compiler/${name}.input.golden.json`, import.meta.url,
  ), "utf8")) as { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
}

function wall(suffix = "1", orderKey = "z0"): VisualOnlyBlockV2 {
  return {
    type: "visual_only", id: `00000000-0000-4000-8000-00000009100${suffix}`, orderKey, version: 1,
    payload: {
      kind: "visual", payloadId: `00000000-0000-4000-8000-00000009200${suffix}`,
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

function readyCompile(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2) {
  const result = compileTimelineV2(document, dependencies);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result));
  expect(result.report.status, JSON.stringify(result.report.diagnostics)).toBe("ready");
  return result.manifest;
}

function narration(document: ScriptDocumentV2): NarrationBlockV2 {
  const row = document.activeDraft.blocks[0]!;
  if (row.type !== "narration") throw new Error("Expected a narrated fixture");
  return row;
}

function expectPlan(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2, frames: number,
  entries: Extract<ReturnType<typeof planWallCountdownsV2>, { ok: true }>["entries"]) {
  const before = JSON.stringify([document, dependencies]);
  expect(planWallCountdownsV2(document, dependencies, frames)).toEqual({ ok: true, entries });
  expect(JSON.stringify([document, dependencies])).toBe(before);
}

function entry(row: VisualOnlyBlockV2, predecessorEventId: string, startFrame: number, endFrame: number, assetFrames: number) {
  return {
    wallRowId: row.id, wallPayloadId: row.payload.payloadId, predecessorEventId,
    recordRange: { startFrame, endFrame },
    sourceRange: { startFrame: assetFrames - (endFrame - startFrame), endFrame: assetFrames },
  };
}

describe("Wall countdown visible composition and lifecycle", () => {
  it("uses a later higher-track clip ending at the wall cut rather than the covered root", () => {
    const { document, dependencies } = fixture("root-child-overlay-return");
    const overlay = narration(document).overlayEvents[0]!;
    overlay.timing.durationMs = 3000;
    const binding = dependencies.preparedMedia[1]!;
    binding.requestedRange.duration = { numerator: 3, denominator: 1 };
    binding.verification.decodedFrameCount = 72;
    const manifest = readyCompile(document, dependencies);
    const root = manifest.events.find(event => event.trackRole === "primary_root")!;
    const higher = manifest.events.find(event => event.kind === "overlay_visual")!;
    expect(root.recordRange).toEqual({ startFrame: 0, endFrame: 96 });
    expect(higher.recordRange).toEqual({ startFrame: 24, endFrame: 96 });
    expect(higher.eventId).not.toBe(root.eventId);
    const row = wall();
    document.activeDraft.blocks.push(row);
    expectPlan(document, dependencies, 96, [entry(row, higher.eventId, 24, 96, 96)]);
  });

  it("uses only the continuously visible suffix after a return to the same root", () => {
    const { document, dependencies } = fixture("root-child-overlay-return");
    const manifest = readyCompile(document, dependencies);
    const root = manifest.events.find(event => event.trackRole === "primary_root")!;
    const child = manifest.events.find(event => event.trackRole === "child")!;
    const overlay = manifest.events.find(event => event.kind === "overlay_visual")!;
    expect(root.recordRange).toEqual({ startFrame: 0, endFrame: 96 });
    expect(child.recordRange).toEqual({ startFrame: 24, endFrame: 48 });
    expect(overlay.recordRange).toEqual({ startFrame: 24, endFrame: 84 });
    expect(manifest.composition.returns[0]).toMatchObject({ rootEventId: root.eventId, recordFrame: 48, emitsNewSourceEvent: false });
    const row = wall();
    document.activeDraft.blocks.push(row);
    expectPlan(document, dependencies, 72, [entry(row, root.eventId, 84, 96, 72)]);
  });

  it("does not place a countdown over a higher held image even when a clip ends underneath", () => {
    const { document, dependencies } = fixture();
    const still = fixture("narrated-image-still-holds");
    const overlay = narration(still.document).overlayEvents[0]!;
    overlay.timing.durationMs = 4000;
    narration(document).overlayEvents.push(overlay);
    dependencies.occurrenceResolutions.push(still.dependencies.occurrenceResolutions[1]!);
    dependencies.preparedMedia.push(still.dependencies.preparedMedia[1]!);
    dependencies.tracks.push({ id: "video-overlay", kind: "video", index: 5, name: "Overlay" });
    dependencies.roles.overlayTrackIds = ["video-overlay"];
    const manifest = readyCompile(document, dependencies);
    const root = manifest.events.find(event => event.kind === "primary_visual")!;
    const higher = manifest.events.find(event => event.kind === "overlay_visual")!;
    expect(root.recordRange).toEqual({ startFrame: 0, endFrame: 96 });
    expect(higher.recordRange).toEqual(root.recordRange);
    expect(higher.sourceRange).toEqual({ startFrame: 0, endFrame: 1 });
    expect(higher.pictureTreatment).toMatchObject({ kind: "still_frame", pictureKind: "image" });
    document.activeDraft.blocks.push(wall());
    expectPlan(document, dependencies, 72, []);
  });

  it("requires a real cutaway return rather than allowing a child to silently reach row end", () => {
    const { document, dependencies } = fixture("root-child-overlay-return");
    narration(document).primaryVisualSequence!.slots.pop();
    document.activeDraft.blocks.push(wall());
    expect(planWallCountdownsV2(document, dependencies, 72)).toMatchObject({
      ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "CUTAWAY_RETURN_MISSING" })]),
    });
  });

  it("does not bridge consecutive walls or an intentional nonclip row", () => {
    const { document, dependencies } = fixture();
    const root = readyCompile(document, dependencies).events.find(event => event.kind === "primary_visual")!;
    const first = wall();
    const second = wall("2", "z1");
    const slate: VisualOnlyBlockV2 = {
      ...wall("3", "z2"),
      payload: { kind: "visual", payloadId: wall("3").payload.payloadId,
        pictureKind: "intentional_placeholder", source: { kind: "intentional_placeholder", text: "Slate" },
        audioPolicy: "mute", framingPolicy: "contain" },
    };
    const third = wall("4", "z3");
    document.activeDraft.blocks.push(first, second, slate, third);
    expectPlan(document, dependencies, 72, [entry(first, root.eventId, 24, 96, 72)]);
  });

  it("recalculates across real move, Stash, restore and saved-document reload", () => {
    const { document, dependencies } = fixture();
    const original = narration(document);
    const descriptor = structuredClone(dependencies.occurrenceResolutions[0]!);
    const second: VisualOnlyBlockV2 = {
      type: "visual_only", id: "00000000-0000-4000-8000-000000093001", orderKey: "b0", version: 1,
      payload: { kind: "visual", payloadId: "00000000-0000-4000-8000-000000093002",
        pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: descriptor.mediaReferenceId },
        audioPolicy: "mute", framingPolicy: "contain" },
      visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 120 } },
    };
    descriptor.owner = { kind: "visual_only_block", blockId: second.id };
    descriptor.payloadId = second.payload.payloadId;
    dependencies.occurrenceResolutions.push(descriptor);
    document.activeDraft.blocks.push(second);
    const manifest = readyCompile(document, dependencies);
    const firstEvent = manifest.events.find(event => event.kind === "primary_visual" && event.provenance.blockId === original.id)!;
    const secondEvent = manifest.events.find(event => event.kind === "primary_visual" && event.provenance.blockId === second.id)!;
    expect(secondEvent.recordRange).toEqual({ startFrame: 96, endFrame: 192 });
    const row = wall();
    document.activeDraft.blocks.push(row);
    const session = createRowEditSessionV2(document);
    expectPlan(session.document, dependencies, 72, [entry(row, secondEvent.eventId, 120, 192, 72)]);
    const moved = session.apply({ kind: "move_rows", rowIds: [row.id],
      destination: { sectionId: null, afterRowId: original.id, beforeRowId: second.id } });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    expectPlan(moved.document, dependencies, 72, [entry(row, firstEvent.eventId, 24, 96, 72)]);
    const stashed = session.apply({ kind: "stash_rows", rowIds: [row.id], bundleId: "00000000-0000-4000-8000-000000093003" });
    expect(stashed.ok, JSON.stringify(stashed.diagnostics)).toBe(true);
    expectPlan(stashed.document, dependencies, 72, []);
    const restored = session.apply({ kind: "restore_stash_rows", rowIds: [row.id],
      destination: { sectionId: null, afterRowId: second.id, beforeRowId: null } });
    expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);
    const reloaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(restored.document));
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) throw new Error(JSON.stringify(reloaded));
    expectPlan(reloaded.document, dependencies, 72, [entry(row, secondEvent.eventId, 120, 192, 72)]);
  });

  it("refuses stale bindings and invalid geometry rather than guessing a predecessor", () => {
    const { document, dependencies } = fixture("issue531-shared-preparation");
    document.activeDraft.blocks.push(wall());
    const stale = structuredClone(dependencies);
    stale.document.liveHeadSequence += 1;
    expect(planWallCountdownsV2(document, stale, 72)).toMatchObject({
      ok: false, diagnostics: [{ code: "DOCUMENT_BINDING_MISMATCH" }],
    });
    const staleTiming = structuredClone(dependencies);
    staleTiming.narrationTimingMaps[0]!.blockRevision += 1;
    expect(planWallCountdownsV2(document, staleTiming, 72)).toMatchObject({
      ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "STALE_TIMING_MAP" })]),
    });
    const missing = structuredClone(dependencies);
    missing.occurrenceResolutions.pop();
    expect(planWallCountdownsV2(document, missing, 72)).toMatchObject({
      ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "MISSING_OCCURRENCE_BINDING" })]),
    });
    const invalid = structuredClone(dependencies);
    invalid.preparedMedia[0]!.verification.decodedFrameCount = 95;
    expect(planWallCountdownsV2(document, invalid, 72)).toMatchObject({
      ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "PREPARATION_HASH_MISMATCH" })]),
    });
    const noTrack = structuredClone(dependencies);
    noTrack.roles.overlayTrackIds = [];
    expect(planWallCountdownsV2(document, noTrack, 72)).toMatchObject({
      ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code: "TRACK_ROLE_COLLISION" })]),
    });
    expect(planWallCountdownsV2(document, dependencies, 0)).toMatchObject({
      ok: false, diagnostics: [{ code: "INVALID_COUNTDOWN_ASSET_DURATION" }],
    });
  });
});
