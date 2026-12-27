import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileTimelineV2, planWallCountdownsV2 } from "../src/compiler-core-v2.js";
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
    const configured = withCountdown(dependencies, 120);
    expect(readyCompile(document, configured).events.find(event => event.kind === "wall_of_text")?.wallOfText).toEqual({
      text: "Countdown test",
      countdown: {
        predecessorEventId: clip.eventId, recordRange: { startFrame: 0, endFrame: 96 },
        sourceRange: { startFrame: 24, endFrame: 120 }, trackIndex: countdownTrackIndex(dependencies),
      },
    });
    expect(JSON.stringify([document, dependencies])).toBe(before);
  });

  it("does not place a countdown when the first row is a wall", () => {
    const { document, dependencies } = fixture();
    const row = wall();
    row.orderKey = "Zz";
    document.activeDraft.blocks.unshift(row);
    expect(planWallCountdownsV2(document, dependencies, 72)).toEqual({ ok: true, entries: [] });
    expect(readyCompile(document, withCountdown(dependencies, 72)).events.find(event => event.kind === "wall_of_text")?.wallOfText)
      .toEqual({ text: "Countdown test" });
  });

  it("returns no entries for a valid program without walls", () => {
    const { document, dependencies } = fixture();
    expect(planWallCountdownsV2(document, dependencies, 72)).toEqual({ ok: true, entries: [] });
  });
});

function withCountdown(dependencies: CompilerDependenciesV2, frameCount: number): CompilerDependenciesV2 {
  return { ...dependencies, wallOfTextCountdown: {
    assetId: "00000000-0000-4000-8000-000000090001", contentHash: `sha256:${"1".repeat(64)}`, frameCount,
  } };
}

function countdownTrackIndex(dependencies: CompilerDependenciesV2): number {
  return Math.max(...dependencies.tracks.filter(track => track.kind === "video").map(track => track.index)) + 1;
}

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

function expectRefusal(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2, frames: number, code: string) {
  const result = planWallCountdownsV2(document, dependencies, frames);
  expect(result.ok, JSON.stringify(result)).toBe(false);
  if (result.ok) throw new Error("Expected countdown planning refusal");
  expect(result.diagnostics.map(diagnostic => diagnostic.code)).toContain(code);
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
    expectRefusal(document, dependencies, 72, "CUTAWAY_RETURN_MISSING");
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
    const compiledCountdowns = (current: ScriptDocumentV2) => readyCompile(current, withCountdown(dependencies, 72)).events
      .filter(event => event.kind === "wall_of_text").map(event => event.wallOfText?.countdown);
    expect(compiledCountdowns(session.document)).toEqual([expect.objectContaining({ predecessorEventId: secondEvent.eventId })]);
    const moved = session.apply({ kind: "move_rows", rowIds: [row.id],
      destination: { sectionId: null, afterRowId: original.id, beforeRowId: second.id } });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    expectPlan(moved.document, dependencies, 72, [entry(row, firstEvent.eventId, 24, 96, 72)]);
    expect(compiledCountdowns(moved.document)).toEqual([expect.objectContaining({ predecessorEventId: firstEvent.eventId })]);
    const stashed = session.apply({ kind: "stash_rows", rowIds: [row.id], bundleId: "00000000-0000-4000-8000-000000093003" });
    expect(stashed.ok, JSON.stringify(stashed.diagnostics)).toBe(true);
    expectPlan(stashed.document, dependencies, 72, []);
    expect(compiledCountdowns(stashed.document)).toEqual([]);
    const restored = session.apply({ kind: "restore_stash_rows", rowIds: [row.id],
      destination: { sectionId: null, afterRowId: second.id, beforeRowId: null } });
    expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);
    const reloaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(restored.document));
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) throw new Error(JSON.stringify(reloaded));
    expectPlan(reloaded.document, dependencies, 72, [entry(row, secondEvent.eventId, 120, 192, 72)]);
    expect(compiledCountdowns(reloaded.document)).toEqual([expect.objectContaining({ predecessorEventId: secondEvent.eventId })]);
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
    expectRefusal(document, staleTiming, 72, "STALE_TIMING_MAP");
    const missing = structuredClone(dependencies);
    missing.occurrenceResolutions.pop();
    expectRefusal(document, missing, 72, "MISSING_OCCURRENCE_BINDING");
    const invalid = structuredClone(dependencies);
    invalid.preparedMedia[0]!.verification.decodedFrameCount = 95;
    expectRefusal(document, invalid, 72, "PREPARATION_HASH_MISMATCH");
    const noTrack = structuredClone(dependencies);
    noTrack.roles.overlayTrackIds = [];
    expectRefusal(document, noTrack, 72, "TRACK_ROLE_COLLISION");
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(planWallCountdownsV2(document, dependencies, bad), String(bad)).toMatchObject({
        ok: false, diagnostics: [{ code: "INVALID_COUNTDOWN_ASSET_DURATION" }],
      });
    }
  });
});

describe("Wall countdown ambiguity and covered-cutaway regressions", () => {
  const withoutOverlay = () => {
    const value = fixture("root-child-overlay-return");
    narration(value.document).overlayEvents = [];
    value.dependencies.occurrenceResolutions = value.dependencies.occurrenceResolutions.filter(item => item.owner.kind !== "overlay_event");
    value.dependencies.preparedMedia = value.dependencies.preparedMedia.filter(item => item.requirementKey !== "prep:overlay");
    return value;
  };

  it("keeps a visible presenter cutaway slate in the visible-suffix calculation", () => {
    const { document, dependencies } = withoutOverlay();
    const manifest = readyCompile(document, dependencies);
    const root = manifest.events.find(event => event.trackRole === "primary_root")!;
    const slate = manifest.events.find(event => event.kind === "placeholder")!;
    expect(slate.recordRange).toEqual({ startFrame: 24, endFrame: 48 });
    const row = wall();
    document.activeDraft.blocks.push(row);
    expectPlan(document, dependencies, 72, [entry(row, root.eventId, 48, 96, 72)]);
  });

  it("refuses an unresolved cutaway in an ordinary Preview instead of bridging over it", () => {
    const { document, dependencies } = withoutOverlay();
    const slot = narration(document).primaryVisualSequence!.slots[1]!;
    if (slot.kind !== "content") throw new Error("fixture expects a cutaway slot");
    slot.payload = { kind: "undefined", payloadId: "00000000-0000-4000-8000-0000000093f1", description: "Pick" };
    document.activeDraft.blocks.push(wall());
    expectRefusal(document, dependencies, 72, "VISUAL_UNDEFINED");
    const ordinary = compileTimelineV2(document, dependencies);
    const configured = compileTimelineV2(document, withCountdown(dependencies, 72));
    if (!ordinary.ok) throw new Error(JSON.stringify(ordinary));
    expect(ordinary.report.status).toBe("blocked");
    expect(ordinary.report.diagnostics.map(item => item.code)).toContain("VISUAL_UNDEFINED");
    expect(configured).toMatchObject({ ok: true, report: { status: "blocked",
      diagnostics: ordinary.report.diagnostics.filter(item => item.code !== "WALL_COUNTDOWN_NOT_SET") } });
  });

  it("refuses a missing overlay role even when the compiler falls back to a named track", () => {
    const { document, dependencies } = fixture("root-child-overlay-return");
    dependencies.tracks.push({ id: "media-needs", kind: "video", index: 7, name: "Needs" });
    dependencies.roles.overlayTrackIds = [];
    document.activeDraft.blocks.push(wall());
    expectRefusal(document, dependencies, 72, "TRACK_ROLE_COLLISION");
  });

  function twoOverlays(firstMs: number, secondStart: "same" | "gamma", secondMs: number) {
    const { document, dependencies } = fixture("root-child-overlay-return");
    const first = narration(document).overlayEvents[0]!;
    first.timing.durationMs = firstMs;
    const second = structuredClone(first);
    second.id = "00000000-0000-4000-8000-0000000094a1";
    second.payload.payloadId = "00000000-0000-4000-8000-0000000094a2";
    if (second.payload.source.kind !== "media_reference") throw new Error("fixture overlay needs media");
    second.payload.source.mediaReferenceId = "00000000-0000-4000-8000-0000000094a3";
    second.timing.durationMs = secondMs;
    if (secondStart === "gamma") {
      const start = second.timing.kind === "timed" ? second.timing.start : undefined;
      if (start?.kind !== "word") throw new Error("fixture overlay needs a word start");
      start.anchor = { ...start.anchor, tokenId: "00000000-0000-4000-8000-00000000002a", quotedWord: "gamma" };
    }
    narration(document).overlayEvents.push(second);
    const occurrence = structuredClone(dependencies.occurrenceResolutions.find(item => item.owner.kind === "overlay_event")!);
    occurrence.payloadId = second.payload.payloadId;
    occurrence.mediaReferenceId = second.payload.source.mediaReferenceId;
    if (occurrence.owner.kind !== "overlay_event") throw new Error("overlay owner expected");
    occurrence.owner.overlayEventId = second.id;
    occurrence.preparedMediaRequirementKey = "prep:overlay-2";
    dependencies.occurrenceResolutions.push(occurrence);
    const firstBinding = dependencies.preparedMedia.find(item => item.requirementKey === "prep:overlay")!;
    const binding = structuredClone(firstBinding);
    const gcd = (a: number, b: number): number => b === 0 ? a : gcd(b, a % b);
    const frames = (ms: number) => ({ numerator: ms / gcd(ms, 1000), denominator: 1000 / gcd(ms, 1000) });
    firstBinding.requestedRange.duration = frames(firstMs);
    firstBinding.verification.decodedFrameCount = Math.round(firstMs * 24 / 1000);
    binding.requirementKey = "prep:overlay-2";
    binding.originalSource.mediaReferenceId = second.payload.source.mediaReferenceId;
    binding.requestedRange.duration = frames(secondMs);
    binding.verification.decodedFrameCount = Math.round(secondMs * 24 / 1000);
    dependencies.preparedMedia.push(binding);
    document.activeDraft.blocks.push(wall());
    return { document, dependencies };
  }

  it("refuses two top-track pictures ending at the wall cut", () => {
    const { document, dependencies } = twoOverlays(3000, "same", 3000);
    expectRefusal(document, dependencies, 72, "TRACK_ROLE_COLLISION");
    const configured = compileTimelineV2(document, withCountdown(dependencies, 72));
    if (!configured.ok) throw new Error(JSON.stringify(configured));
    expect(configured.report.status).toBe("blocked");
    const diagnostic = configured.report.diagnostics.find(item =>
      item.code === "TRACK_ROLE_COLLISION" && item.entity.path === "wallOfTextCountdown");
    expect(diagnostic?.entity).toEqual({ kind: "block", id: wall().id, path: "wallOfTextCountdown" });
    expect(diagnostic?.message).toMatch(/countdown.*ambiguous/iu);
  });

  it("refuses staggered same-track overlays that overlap inside the countdown range", () => {
    const { document, dependencies } = twoOverlays(2500, "gamma", 2000);
    expectRefusal(document, dependencies, 72, "TRACK_ROLE_COLLISION");
  });

  it("returns an empty plan, not an error, when stashing the only active row", () => {
    const { document, dependencies } = fixture();
    document.activeDraft.blocks = [];
    const row = wall();
    document.activeDraft.blocks.push(row);
    const session = createRowEditSessionV2(document);
    const stashed = session.apply({ kind: "stash_rows", rowIds: [row.id], bundleId: "00000000-0000-4000-8000-000000093004" });
    expect(stashed.ok, JSON.stringify(stashed.diagnostics)).toBe(true);
    expect(stashed.document.activeDraft.blocks).toHaveLength(0);
    // The frozen text hash binds to narration text only; the sole-wall document has none.
    dependencies.document.textHash = `sha256:${createHash("sha256").update("", "utf8").digest("hex")}`;
    dependencies.narrationTimingMaps = [];
    dependencies.occurrenceResolutions = [];
    dependencies.preparedMedia = [];
    expect(planWallCountdownsV2(stashed.document, dependencies, 72)).toEqual({ ok: true, entries: [] });
  });
});
