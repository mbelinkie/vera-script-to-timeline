import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { applyRowEditV2, compareSecondaryTimingV2, previewSecondaryTimingReconcileV2, SecondaryTimingComparisonErrorV2, type PlaceRowAudioV2 } from "../src/authoring-v2.js";
import { compileTimelineV2 } from "../src/compiler-core-v2.js";
import * as secondaryTiming from "../src/secondary-timing-v2.js";
import type {
  CompilerDependenciesV2, NarrationBlockV2, ScriptDocumentV2,
  TimelineManifestV2, VisualOnlyBlockV2,
} from "../src/generated/contracts-v2.js";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const fixture = (name: string): string => `${repo}tests/data/authoring_v2/${name}`;
const digest = (value: string): string => `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
const id = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

function dependencies(): CompilerDependenciesV2 {
  const value = JSON.parse(readFileSync(fixture("compiler-dependencies-v2.json"), "utf8")) as CompilerDependenciesV2;
  const map = value.narrationTimingMaps[0]!;
  map.textHash = digest("hello");
  map.tokenizationVersion = "script-document/v2-frozen-tokens";
  map.audio = {
    narrationAssetId: map.narrationAssetId, audioHash: map.audioHash, timingHash: map.timingHash,
    cacheAssetId: "a".repeat(64), locator: "Builds/narration/hello.wav",
    durationSamples: 192_000, sampleRate: 48_000, channels: 1,
  };
  value.document.textHash = map.textHash;
  const prepared = value.preparedMedia[0]!;
  prepared.mode = "derived_cfr";
  prepared.derivation = {
    method: "cfr_sample/v1", sourceHash: prepared.originalSource.contentHash,
    outputHash: prepared.verification.deliveredHash,
    toolHash: prepared.profile.toolHash, profileHash: prepared.profile.profileHash,
    commandHash: digest("synthetic preparation command"),
  };
  value.tracks.push(
    { id: "placeholder", kind: "video", index: 2, name: "Placeholder" },
    { id: "presenter", kind: "video", index: 3, name: "Presenter" },
    { id: "markers", kind: "video", index: 4, name: "Markers" },
  );
  value.roles.presenterTrackId = "presenter";
  value.roles.placeholderTrackId = "placeholder";
  value.roles.markerTrackId = "markers";
  return value;
}

function document(): ScriptDocumentV2 {
  const row: NarrationBlockV2 = {
    type: "narration", id: id(6), orderKey: "a0", text: "hello",
    tokens: [{ id: id(7), value: "hello", startOffset: 0, endOffset: 5 }],
    primaryVisualSequence: {
      id: id(9), version: 1,
      slots: [{
        id: id(16), kind: "content", relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" },
        payload: {
          kind: "visual", payloadId: id(17), pictureKind: "clip",
          source: { kind: "media_reference", mediaReferenceId: id(8) },
          sourceUsage: { sourceInFrame: 0 }, audioPolicy: "mute", framingPolicy: "contain",
        },
        playoutPolicy: "match_structural_interval", version: 1,
      }],
    },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  };
  return {
    schemaVersion: "script-document/v2", id: id(1), projectId: id(2), title: "Secondary timing synthetic",
    activeDraft: { blocks: [row], supportingItems: [] }, ideaOutline: [], extras: [], liveHeadSequence: 0,
    liveStateVector: "", liveContentHash: `sha256:${"a".repeat(64)}`,
  };
}

function compiled(doc: ScriptDocumentV2, deps: CompilerDependenciesV2): TimelineManifestV2 {
  const result = compileTimelineV2(doc, deps);
  expect(result.ok, JSON.stringify(result.ok ? result.report.diagnostics : result.diagnostics)).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.manifest;
}

function root(): TimelineManifestV2 {
  return compiled(document(), dependencies());
}

function twoVisualOnlyRows(ms: number): { doc: ScriptDocumentV2; deps: CompilerDependenciesV2 } {
  const doc = document();
  const slate = (n: number, orderKey: string, durationOverrideMs: number): VisualOnlyBlockV2 => ({
    type: "visual_only", id: id(n), orderKey, version: 1,
    payload: { kind: "visual", payloadId: id(n + 1), pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: "Synthetic slate" },
      audioPolicy: "mute", framingPolicy: "contain" },
    visualOnlyTiming: { kind: "visual_only", durationOverrideMs },
  });
  doc.activeDraft.blocks = [slate(30, "a0", ms), slate(32, "a1", 1000)];
  const deps = dependencies();
  deps.timeline.frameRate = { numerator: 24000, denominator: 1001 };
  deps.narrationTimingMaps = [];
  deps.occurrenceResolutions = [];
  deps.preparedMedia = [];
  deps.document.textHash = digest("");
  return { doc, deps };
}

function matchedVisualOnlyRow(): { doc: ScriptDocumentV2; deps: CompilerDependenciesV2 } {
  const result = twoVisualOnlyRows(1000);
  const row = result.doc.activeDraft.blocks[0] as VisualOnlyBlockV2;
  const cueId = id(34);
  const source = {
    mediaReferenceId: id(35), artifactId: id(36), artifactVersion: 1,
    contentHash: digest("matched music"),
  };
  result.doc.rowAudioSpans = [{
    id: cueId, startRowId: row.id, endRowId: row.id, source, settings: { gainDb: -12 },
    timing: { sourceInFrame: 0, sourceOutFrame: 72, timelineIn: { kind: "frame", frame: 0 } },
  }];
  result.deps.musicBindings = [{
    spanId: cueId, source: structuredClone(source), displayFilename: "matched.wav", status: "ready",
    sampleRate: 48000, channels: 1, durationSamples: 192000,
  }];
  result.deps.roles.musicTrackId = "music-a5";
  result.deps.tracks.push({ id: "music-a5", kind: "audio", index: 5, name: "A5 Music" });
  row.visualOnlyTiming.matchAudioDuration = { cueId };
  return result;
}

function refusal(code: SecondaryTimingComparisonErrorV2["code"], before: TimelineManifestV2, after: TimelineManifestV2): void {
  expect(() => compareSecondaryTimingV2(before, after)).toThrow(SecondaryTimingComparisonErrorV2);
  try {
    compareSecondaryTimingV2(before, after);
    throw new Error("Expected refusal");
  } catch (error) {
    expect(error).toBeInstanceOf(SecondaryTimingComparisonErrorV2);
    expect((error as SecondaryTimingComparisonErrorV2).code).toBe(code);
  }
}

describe("#391 read-only exact secondary timing differences", () => {
  it("returns deterministic unchanged structural/event intervals without modifying signed inputs", () => {
    const before = root();
    const after = structuredClone(before);
    const frozen = JSON.stringify([before, after]);
    const result = compareSecondaryTimingV2(before, after);
    expect(result.disposition).toBe("proposed_not_applied");
    expect(result.boundaries).toHaveLength(1);
    expect(result.boundaries[0]).toMatchObject({
      blockId: id(6), ownerId: id(16), relation: "root", beforeFrame: 0, afterFrame: 0,
      deltaFrames: 0, durationDeltaFrames: 0,
    });
    expect(result.visualEvents.filter((item) => item.kind === "primary_visual")).toHaveLength(1);
    expect(result.visualEvents.every((item) => item.startDeltaFrames === 0 && item.endDeltaFrames === 0)).toBe(true);
    expect(compareSecondaryTimingV2(before, after)).toEqual(result);
    result.boundaries[0]!.beforeRange!.endFrame += 1;
    expect(JSON.stringify([before, after])).toBe(frozen);
  });

  it("compares two REAL compiler outputs: 24000/1001 fps, exact +2 frames and the adjacent visual row", () => {
    const a = twoVisualOnlyRows(1000);
    const b = twoVisualOnlyRows(1084);
    const beforeInputs = JSON.stringify([a.doc, a.deps, b.doc, b.deps]);
    const before = compiled(a.doc, a.deps);
    const after = compiled(b.doc, b.deps);
    const changes = compareSecondaryTimingV2(before, after);
    expect(changes.frameRate).toEqual({ numerator: 24000, denominator: 1001 });
    expect(changes.boundaries).toEqual([]);
    expect([...changes.visualEvents].sort((left, right) => left.ownerId.localeCompare(right.ownerId)).map((item) => ({ owner: item.ownerId, from: item.beforeRange, to: item.afterRange,
      start: item.startDeltaFrames, end: item.endDeltaFrames, duration: item.durationDeltaFrames }))).toEqual([
      { owner: id(31), from: { startFrame: 0, endFrame: 24 }, to: { startFrame: 0, endFrame: 26 }, start: 0, end: 2, duration: 2 },
      { owner: id(33), from: { startFrame: 24, endFrame: 48 }, to: { startFrame: 26, endFrame: 50 }, start: 2, end: 2, duration: 0 },
    ]);
    expect(JSON.stringify([a.doc, a.deps, b.doc, b.deps])).toBe(beforeInputs);
  });

  it("accepts mathematically identical rational rates, but never converts via floating milliseconds", () => {
    const before = root();
    before.timeline.frameRate = { numerator: 24000, denominator: 1001 };
    const after = structuredClone(before);
    after.timeline.frameRate = { numerator: 48000, denominator: 2002 };
    expect(compareSecondaryTimingV2(before, after).frameRate).toEqual({ numerator: 24000, denominator: 1001 });
    after.timeline.frameRate.denominator = 2001;
    refusal("RATE_MISMATCH", before, after);
    after.timeline.frameRate = { numerator: Number.MAX_SAFE_INTEGER + 1, denominator: 1 };
    refusal("RATE_MISMATCH", before, after);
  });

  it("refuses missing, duplicate and changed structural owners or sequence grammar", () => {
    const before = root();
    const after = structuredClone(before);
    after.visualSequenceResolutions.push(structuredClone(after.visualSequenceResolutions[0]!));
    refusal("DUPLICATE_OWNER", before, after);
    after.visualSequenceResolutions.pop();
    after.visualSequenceResolutions[0]!.slotId = null;
    refusal("STRUCTURE_CHANGED", before, after);
    after.visualSequenceResolutions[0]!.slotId = id(16);
    after.visualSequenceResolutions[0]!.sequenceVersion += 1;
    // A legitimate version bump is allowed when the immutable slot and boundary grammar stay the same.
    expect(compareSecondaryTimingV2(before, after).boundaries).toHaveLength(1);
    after.visualSequenceResolutions[0]!.sequenceId = id(300);
    refusal("STRUCTURE_CHANGED", before, after);
    after.visualSequenceResolutions = [];
    refusal("STRUCTURE_CHANGED", before, after);
  });

  it("preserves a continuous parent under a cutaway and treats a return as a boundary, never a fresh source event", () => {
    // Synthetic structural shape, NOT a signed build or proof of a native edit.
    // The separate 23.976 test above supplies the compiler-produced timing change.
    const before = root();
    const rootOwner = before.visualSequenceResolutions[0]!;
    const rootEvent = before.events.find((event) => event.provenance.slotId === rootOwner.slotId)!;
    const rootRange = rootOwner.rootRanges[0]!;
    const childRange = { startFrame: rootRange.startFrame + 24, endFrame: rootRange.startFrame + 48 };
    expect(rootRange.endFrame).toBeGreaterThan(childRange.endFrame);
    const childEvent = structuredClone(rootEvent);
    childEvent.eventId = id(50);
    childEvent.trackId = "video-child";
    childEvent.trackRole = "child";
    childEvent.recordRange = childRange;
    childEvent.provenance.slotId = id(18);
    childEvent.provenance.payloadId = id(19);
    before.events.push(childEvent);
    before.tracks.push({ id: "video-child", kind: "video", name: "Child", index: 5 });
    before.roles.childTrackIds.push("video-child");
    before.composition.childTrackIds.push("video-child");
    const childOwner = structuredClone(rootOwner);
    Object.assign(childOwner, {
      relation: "child", slotId: id(18), payloadId: id(19), structuralSlotIndex: 1,
      resolvedRecordFrame: childRange.startFrame, rootRanges: [], childRanges: [childRange],
      eventIds: [childEvent.eventId], topmostAppearances: [{ eventId: childEvent.eventId, recordRange: childRange }],
    });
    const returnOwner = structuredClone(rootOwner);
    Object.assign(returnOwner, {
      relation: "return", slotId: null, payloadId: null, returnSlotId: id(20), structuralSlotIndex: 2,
      resolvedRecordFrame: childRange.endFrame, rootRanges: [], childRanges: [], eventIds: [],
      topmostAppearances: [], sourceRange: null, sourceTimeMapping: null,
      preparationRequirementKey: null, presenterChoice: "not_applicable",
    });
    before.visualSequenceResolutions.push(childOwner, returnOwner);
    before.composition.returns.push({ returnSlotId: id(20), rootEventId: rootEvent.eventId,
      recordFrame: childRange.endFrame, emitsNewSourceEvent: false });
    const after = structuredClone(before);
    after.visualSequenceResolutions[2]!.resolvedRecordFrame -= 2;
    after.composition.returns[0]!.recordFrame -= 2;
    const diff = compareSecondaryTimingV2(before, after);
    expect(diff.boundaries.find((item) => item.relation === "root")?.durationDeltaFrames).toBe(0);
    expect(diff.boundaries.find((item) => item.relation === "child")?.durationDeltaFrames).toBe(0);
    expect(diff.boundaries.find((item) => item.relation === "return")).toMatchObject({
      deltaFrames: -2, beforeRange: null, afterRange: null, durationDeltaFrames: null,
    });
    expect(diff.visualEvents.every((item) => item.durationDeltaFrames === 0)).toBe(true);
    after.composition.returns[0]!.recordFrame += 1;
    refusal("INCONSISTENT_RANGE", before, after);
    after.composition.returns[0]!.recordFrame -= 1;
    after.visualSequenceResolutions[2]!.sourceRange = { startFrame: 0, endFrame: 1 };
    refusal("INCONSISTENT_RANGE", before, after);
  });

  it("rejects shifted source/timing identity even when owner names and record frames match", () => {
    const before = root();
    const after = structuredClone(before);
    after.document.textHash = digest("different words");
    refusal("DOCUMENT_MISMATCH", before, after);
    after.document = structuredClone(before.document);
    after.sources[0] = { ...after.sources[0]!, id: id(400) };
    refusal("EVIDENCE_MISMATCH", before, after);
    after.sources = structuredClone(before.sources);
    after.durationBasis.narrationTimingMapHash = digest("different timing");
    refusal("EVIDENCE_MISMATCH", before, after);
    after.durationBasis = structuredClone(before.durationBasis);
    after.events[0]!.provenance.timingMapHash = digest("different audio");
    refusal("EVIDENCE_MISMATCH", before, after);
    after.events = structuredClone(before.events);
    after.visualSequenceResolutions[0]!.boundaryEvidenceHash = digest("unrelated measured source");
    refusal("STRUCTURE_CHANGED", before, after);
    after.visualSequenceResolutions = structuredClone(before.visualSequenceResolutions);
    after.visualSequenceResolutions[0]!.sourceRange!.startFrame += 1;
    refusal("EVIDENCE_MISMATCH", before, after);
    after.visualSequenceResolutions = structuredClone(before.visualSequenceResolutions);
    const visual = after.events.find((item) => item.kind === "primary_visual")!;
    visual.sourceRange!.startFrame += 1;
    refusal("EVIDENCE_MISMATCH", before, after);
    after.events = structuredClone(before.events);
    after.boundaryEvidence[0]!.resolvedRecordFrame += 1;
    refusal("EVIDENCE_MISMATCH", before, after);
  });

  it("refuses unsupported reordered/forged intervals, duplicate events, non-visual drift and unsafe integers", () => {
    const before = root();
    const after = structuredClone(before);
    after.events.push(structuredClone(after.events[0]!));
    refusal("DUPLICATE_OWNER", before, after);
    after.events.pop();
    after.visualSequenceResolutions[0]!.rootRanges[0]!.startFrame = 1;
    refusal("INCONSISTENT_RANGE", before, after);
    after.visualSequenceResolutions[0]!.rootRanges[0]!.startFrame = 0;
    after.visualSequenceResolutions[0]!.rootRanges[0]!.endFrame = 0;
    refusal("INCONSISTENT_RANGE", before, after);
    after.visualSequenceResolutions = structuredClone(before.visualSequenceResolutions);
    after.events[0]!.recordRange.endFrame = Number.MAX_SAFE_INTEGER + 1;
    refusal("UNSAFE_FRAME", before, after);
    after.events = structuredClone(before.events);
    const narration = after.events.find((item) => item.kind === "narration")!;
    narration.recordRange.startFrame += 1;
    refusal("EVIDENCE_MISMATCH", before, after);
  });

  it("keeps frozen fixture files and baseline goldens byte-unchanged", () => {
    const paths = [fixture("timeline-manifest-v2.json"), fixture("compiler-dependencies-v2.json")];
    const original = paths.map((path) => digest(readFileSync(path, "utf8")));
    expect(root()).toMatchObject({ schemaVersion: "timeline-manifest/v2" });
    expect(paths.map((path) => digest(readFileSync(path, "utf8")))).toEqual(original);
  });
});

function overlayFixture(pictureKind: "image" | "clip", logicalFrames = 240): { doc: ScriptDocumentV2; deps: CompilerDependenciesV2 } {
  const doc = document();
  const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
  row.overlayEvents.push({
    id: id(40), version: 1,
    payload: { kind: "visual", payloadId: id(41), pictureKind,
      source: { kind: "media_reference", mediaReferenceId: id(8) },
      sourceUsage: pictureKind === "clip" ? { sourceInFrame: 0 } : null,
      audioPolicy: "mute", framingPolicy: "contain" },
    timing: { kind: "timed", start: { kind: "word", anchor: {
      blockId: row.id, tokenId: id(7), affinity: "before", quotedWord: "hello", anchorVersion: row.version,
    } }, durationMs: 1000 },
  });
  const deps = dependencies();
  deps.tracks.push({ id: "overlay", kind: "video", index: 5, name: "Overlay" });
  deps.roles.overlayTrackIds = ["overlay"];
  const descriptor = structuredClone(deps.occurrenceResolutions[0]!);
  descriptor.owner = { kind: "overlay_event", blockId: row.id, overlayEventId: id(40) };
  descriptor.payloadId = id(41);
  descriptor.selectedSourceRange = null;
  descriptor.logicalSourceBounds.endFrame = logicalFrames;
  descriptor.preparedMediaRequirementKey = "prep:overlay";
  deps.occurrenceResolutions.push(descriptor);
  const prepared = structuredClone(deps.preparedMedia[0]!);
  prepared.requirementKey = "prep:overlay";
  prepared.requestedRange.duration = pictureKind === "clip" ? { numerator: 1, denominator: 1 } : { numerator: 1, denominator: 30 };
  prepared.verification.decodedFrameCount = pictureKind === "clip" ? 24 : 1;
  prepared.verification.deliveredHash = digest(`overlay-${pictureKind}`);
  prepared.derivation = { ...prepared.derivation!, outputHash: prepared.verification.deliveredHash };
  prepared.artifactLocator = `prepared/overlay-${pictureKind}.mov`;
  deps.preparedMedia.push(prepared);
  return { doc, deps };
}

function cutawayOverlayFixture(): { doc: ScriptDocumentV2; deps: CompilerDependenciesV2 } {
  const { doc, deps } = overlayFixture("image");
  const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
  row.text = "hello again now";
  row.tokens.push(
    { id: id(51), value: "again", startOffset: 6, endOffset: 11 },
    { id: id(52), value: "now", startOffset: 12, endOffset: 15 },
  );
  const map = deps.narrationTimingMaps[0]!;
  map.textHash = digest(row.text);
  deps.document.textHash = map.textHash;
  map.tokens[0].endBasis = "next_word_derived";
  delete map.tokens[0].audibleEnd;
  map.tokens.push(
    { tokenId: id(51), startOffset: 6, endOffset: 11, quotedText: "again", startTime: { numerator: 3, denominator: 2 }, endBasis: "next_word_derived" },
    { tokenId: id(52), startOffset: 12, endOffset: 15, quotedText: "now", startTime: { numerator: 5, denominator: 2 }, endBasis: "unknown" },
  );
  row.primaryVisualSequence!.slots.push({
    id: id(53), kind: "content", relation: { kind: "cutaway", parentSlotId: id(16) },
    boundaryBefore: { kind: "spoken_word", anchor: { blockId: row.id, tokenId: id(51), affinity: "before", quotedWord: "again", anchorVersion: row.version } },
    payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
  }, {
    id: id(55), kind: "return", parentSlotId: id(16),
    inpoint: { blockId: row.id, tokenId: id(52), affinity: "before", quotedWord: "now", anchorVersion: row.version }, version: 1,
  });
  deps.tracks.find((track) => track.id === "overlay")!.index = 6;
  deps.tracks.push({ id: "child", kind: "video", index: 5, name: "Child" });
  deps.roles.childTrackIds = ["child"];
  return { doc, deps };
}

describe("#391 fail-closed secondary timing reconciliation", () => {
  it("#728 accepts a still overlay duration edit with an unchanged durationless return", () => {
    const { doc, deps } = cutawayOverlayFixture();
    const before = compiled(doc, deps);
    const frozen = JSON.stringify([doc, deps, before]);
    const overlay = before.events.find((item) => item.provenance.overlayEventId === id(40))!;
    const result = previewSecondaryTimingReconcileV2(doc, deps, before, {
      kind: "overlay_duration", blockId: id(6), overlayEventId: id(40), expectedEventVersion: 1,
      expectedRange: overlay.recordRange, durationMs: 1250,
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.comparison.boundaries.map((item) => [item.relation, item.deltaFrames, item.durationDeltaFrames]))
      .toEqual([["root", 0, 0], ["child", 0, 0], ["return", 0, null]]);
    expect(result.comparison.visualEvents.find((item) => item.eventId === overlay.eventId)).toMatchObject({
      startDeltaFrames: 0, endDeltaFrames: 6, durationDeltaFrames: 6,
    });
    expect(result.comparison.visualEvents.filter((item) => item.eventId !== overlay.eventId)
      .every((item) => item.startDeltaFrames === 0 && item.endDeltaFrames === 0 && item.durationDeltaFrames === 0)).toBe(true);
    expect(result.candidateDocument.activeDraft.blocks[0]).toMatchObject({ overlayEvents: [{ version: 2, timing: { durationMs: 1250 } }] });
    expect(JSON.stringify([doc, deps, before])).toBe(frozen);
  });


  it.each(["return movement", "boundary duration", "other visual duration"] as const)(
    "#728 still refuses %s after comparison",
    (movement) => {
      const { doc, deps } = cutawayOverlayFixture();
      const before = compiled(doc, deps);
      const overlay = before.events.find((item) => item.provenance.overlayEventId === id(40))!;
      // Inject only the comparison delta after both real compilations, so the
      // reconciliation guard itself (not an earlier compiler refusal) is exercised.
      const compare = secondaryTiming.compareSecondaryTimingV2;
      const spy = vi.spyOn(secondaryTiming, "compareSecondaryTimingV2").mockImplementation((a, b) => {
        const diff = compare(a, b);
        if (movement === "return movement") {
          const boundary = diff.boundaries.find((item) => item.relation === "return")!;
          boundary.afterFrame += 1;
          boundary.deltaFrames = 1;
        } else if (movement === "boundary duration") {
          const boundary = diff.boundaries.find((item) => item.relation === "child")!;
          boundary.afterRange!.endFrame += 1;
          boundary.durationDeltaFrames = 1;
        } else {
          const event = diff.visualEvents.find((item) => item.eventId !== overlay.eventId)!;
          event.afterRange.endFrame += 1;
          event.endDeltaFrames = 1;
          event.durationDeltaFrames = 1;
        }
        return diff;
      });
      try {
        const result = previewSecondaryTimingReconcileV2(doc, deps, before, {
          kind: "overlay_duration", blockId: id(6), overlayEventId: id(40), expectedEventVersion: 1,
          expectedRange: overlay.recordRange, durationMs: 1250,
        });
        expect(spy).toHaveBeenCalledOnce();
        expect(result).toMatchObject({ ok: false, code: "RECONCILIATION_UNSAFE",
          diagnostics: [{ code: "RECONCILIATION_UNSAFE", message: "A secondary edit would move a different visual owner or a structural anchor." }] });
      } finally {
        spy.mockRestore();
      }
    },
  );

  it("previews a frame-exact +2 still duration change at 24000/1001 without touching signed inputs", () => {
    const { doc, deps } = twoVisualOnlyRows(1000);
    const row = doc.activeDraft.blocks[0];
    if (row?.type !== "visual_only") throw new Error("missing still");
    row.visualOnlyTiming.systemPreservedDefaultHold = true;
    const before = compiled(doc, deps);
    const frozen = JSON.stringify([doc, deps, before]);
    const event = before.events.find((item) => item.provenance.blockId === id(30))!;
    const op = { kind: "visual_only_duration" as const, blockId: id(30), expectedBlockVersion: 1,
      expectedRange: event.recordRange, durationOverrideMs: 1084 };
    const result = previewSecondaryTimingReconcileV2(doc, deps, before, op);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.disposition).toBe("proposed_not_applied");
    expect(result.candidateDocument.activeDraft.blocks[0]).toMatchObject({ version: 2, visualOnlyTiming: { durationOverrideMs: 1084 } });
    expect(result.candidateDocument.activeDraft.blocks[0]).toMatchObject({
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 1084 },
    });
    const changed = result.candidateDocument.activeDraft.blocks[0];
    if (changed?.type !== "visual_only") throw new Error("missing candidate still");
    expect(changed.visualOnlyTiming.systemPreservedDefaultHold).toBeUndefined();
    expect(result.comparison.visualEvents.map((item) => [item.ownerId, item.startDeltaFrames, item.endDeltaFrames])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])))).toEqual([
      [id(31), 0, 2], [id(33), 2, 2],
    ]);
    expect(result.comparison.frameRate).toEqual({ numerator: 24000, denominator: 1001 });
    expect(previewSecondaryTimingReconcileV2(doc, deps, before, op)).toEqual(result);
    expect(JSON.stringify([doc, deps, before])).toBe(frozen);
  });

  it("refuses a fixed-hold edit for a visual matched to a music cue", () => {
    const { doc, deps } = matchedVisualOnlyRow();
    const before = compiled(doc, deps);
    const frozen = JSON.stringify([doc, deps, before]);
    const event = before.events.find((item) => item.provenance.blockId === id(30))!;
    const result = previewSecondaryTimingReconcileV2(doc, deps, before, {
      kind: "visual_only_duration", blockId: id(30), expectedBlockVersion: 1,
      expectedRange: event.recordRange, durationOverrideMs: 1084,
    });
    expect(result).toMatchObject({ ok: false, disposition: "refused", code: "UNSUPPORTED_TIMING_EDIT" });
    expect(JSON.stringify([doc, deps, before])).toBe(frozen);
  });

  it("preserves frozen narration text, word anchor, primary range and source inpoint when a still overlay changes", () => {
    const { doc, deps } = overlayFixture("image");
    const before = compiled(doc, deps);
    const frozen = JSON.stringify([doc, deps, before]);
    const overlay = before.events.find((item) => item.provenance.overlayEventId === id(40))!;
    const result = previewSecondaryTimingReconcileV2(doc, deps, before, {
      kind: "overlay_duration", blockId: id(6), overlayEventId: id(40), expectedEventVersion: 1,
      expectedRange: overlay.recordRange, durationMs: 1250,
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.comparison.boundaries.every((item) => item.deltaFrames === 0)).toBe(true);
    expect(result.comparison.visualEvents.find((item) => item.eventId === overlay.eventId)).toMatchObject({
      startDeltaFrames: 0, endDeltaFrames: 6, durationDeltaFrames: 6,
      beforeSourceRange: overlay.sourceRange, afterSourceRange: overlay.sourceRange,
    });
    expect(result.candidateDocument.activeDraft.blocks[0]).toMatchObject({ text: "hello", tokens: (doc.activeDraft.blocks[0] as NarrationBlockV2).tokens });
    expect(result.candidateDocument.activeDraft.blocks[0]).toMatchObject({ overlayEvents: [{
      version: 2,
      timing: { start: (doc.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents[0]!.timing.start },
    }] });
    expect(JSON.stringify([doc, deps, before])).toBe(frozen);
  });

  it("refuses source exhaustion using original logical frames (not record-frame counts)", () => {
    const { doc, deps } = overlayFixture("clip", 50);
    const before = compiled(doc, deps);
    const overlay = before.events.find((item) => item.provenance.overlayEventId === id(40))!;
    const result = previewSecondaryTimingReconcileV2(doc, deps, before, {
      kind: "overlay_duration", blockId: id(6), overlayEventId: id(40), expectedEventVersion: 1,
      expectedRange: overlay.recordRange, durationMs: 3000,
    });
    expect(result).toMatchObject({ ok: false, code: "SOURCE_INSUFFICIENT", disposition: "refused" });
    if (!result.ok) expect(result.diagnostics.map((item) => item.code)).toContain("SOURCE_INSUFFICIENT");
  });

  it("rejects collapsed, stale and semantically overconstrained changes", () => {
    const { doc, deps } = twoVisualOnlyRows(1000);
    const before = compiled(doc, deps);
    const event = before.events.find((item) => item.provenance.blockId === id(30))!;
    const operation = { kind: "visual_only_duration" as const, blockId: id(30), expectedBlockVersion: 1,
      expectedRange: event.recordRange, durationOverrideMs: 0 };
    expect(previewSecondaryTimingReconcileV2(doc, deps, before, operation)).toMatchObject({ ok: false, code: "INVALID_DURATION" });
    expect(previewSecondaryTimingReconcileV2(doc, deps, before, { ...operation, durationOverrideMs: 1001 })).toMatchObject({ ok: false, code: "NO_FRAME_CHANGE" });
    expect(previewSecondaryTimingReconcileV2(doc, deps, before, { ...operation, durationOverrideMs: 1084, expectedBlockVersion: 2 })).toMatchObject({ ok: false, code: "STALE_TARGET" });
    const forged = structuredClone(before);
    forged.events[0]!.recordRange.endFrame += 1;
    expect(previewSecondaryTimingReconcileV2(doc, deps, forged, { ...operation, durationOverrideMs: 1084 })).toMatchObject({ ok: false, code: "BASELINE_UNVERIFIED" });
    const anchored = overlayFixture("image");
    const row = anchored.doc.activeDraft.blocks[0] as NarrationBlockV2;
    anchored.deps.narrationTimingMaps[0]!.tokens[0].audibleEnd = { numerator: 1, denominator: 1 };
    anchored.deps.narrationTimingMaps[0]!.tokens[0].endBasis = "evidenced_audible_end";
    anchored.deps.narrationTimingMaps[0]!.precision = "audible_word_marks";
    row.overlayEvents[0]!.timing = { kind: "timed", durationMs: 1000,
      end: { kind: "audible_word_end", anchor: {
        blockId: id(6), tokenId: id(7), affinity: "after", quotedWord: "hello", anchorVersion: 1,
      } } };
    const initial = compiled(anchored.doc, anchored.deps);
    const range = initial.events.find((item) => item.provenance.overlayEventId === id(40))!.recordRange;
    const collapsed = previewSecondaryTimingReconcileV2(anchored.doc, anchored.deps, initial, {
      kind: "overlay_duration", blockId: id(6), overlayEventId: id(40), expectedEventVersion: 1,
      expectedRange: range, durationMs: 1,
    });
    expect(collapsed).toMatchObject({ ok: false, code: "RECONCILIATION_UNSAFE" });
    if (!collapsed.ok) expect(collapsed.diagnostics.map((item) => item.code)).toContain("COLLAPSED_BOUNDARY");

    row.overlayEvents[0]!.timing.start = { kind: "word", anchor: {
      blockId: id(6), tokenId: id(7), affinity: "before", quotedWord: "hello", anchorVersion: 1,
    } };
    const dualAnchored = compiled(anchored.doc, anchored.deps);
    const dualRange = dualAnchored.events.find((item) => item.provenance.overlayEventId === id(40))!.recordRange;
    expect(previewSecondaryTimingReconcileV2(anchored.doc, anchored.deps, dualAnchored, {
      kind: "overlay_duration", blockId: id(6), overlayEventId: id(40), expectedEventVersion: 1,
      expectedRange: dualRange, durationMs: 1250,
    })).toMatchObject({ ok: false, code: "UNSUPPORTED_TIMING_EDIT" });
  });

  it("refuses stale narration hashes and primary frame offsets without changing media-ended or word anchors", () => {
    const doc = document(), deps = dependencies();
    const before = compiled(doc, deps);
    const owner = before.visualSequenceResolutions[0]!;
    const op = { kind: "primary_frame_offset" as const, blockId: id(6), slotId: id(16),
      expectedSequenceVersion: 1, expectedBaselineFrame: owner.resolvedRecordFrame, deltaFrames: 2 };
    expect(previewSecondaryTimingReconcileV2(doc, deps, before, op)).toMatchObject({
      ok: false, code: "PRIMARY_FRAME_OVERRIDE_UNREPRESENTABLE", proposedFrame: owner.resolvedRecordFrame + 2,
    });
    expect(previewSecondaryTimingReconcileV2(doc, deps, before, { ...op, expectedBaselineFrame: 5 })).toMatchObject({ ok: false, code: "STALE_TARGET" });
    const stale = structuredClone(deps);
    stale.narrationTimingMaps[0]!.audio!.timingHash = digest("stale cached map");
    expect(previewSecondaryTimingReconcileV2(doc, stale, before, op)).toMatchObject({ ok: false, code: "BASELINE_UNVERIFIED" });
    const clip: VisualOnlyBlockV2 = {
      type: "visual_only", id: id(30), orderKey: "a0", version: 1,
      payload: { kind: "visual", payloadId: id(31), pictureKind: "clip", source: {
        kind: "media_reference", mediaReferenceId: id(8),
      }, audioPolicy: "mute", framingPolicy: "contain" },
      visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 120 } },
    };
    const clipDoc = document();
    clipDoc.activeDraft.blocks = [clip];
    const clipDeps = dependencies();
    clipDeps.narrationTimingMaps = [];
    clipDeps.document.textHash = digest("");
    clipDeps.occurrenceResolutions[0]!.payloadId = id(31);
    clipDeps.occurrenceResolutions[0]!.owner = { kind: "visual_only_block", blockId: id(30) };
    const clipManifest = compiled(clipDoc, clipDeps);
    expect(previewSecondaryTimingReconcileV2(clipDoc, clipDeps, clipManifest, {
      kind: "visual_only_duration", blockId: id(30), expectedBlockVersion: 1,
      expectedRange: clipManifest.events[0]!.recordRange, durationOverrideMs: 1084,
    })).toMatchObject({ ok: false, code: "UNSUPPORTED_TIMING_EDIT" });
  });
});

describe("#797 trusted Effects point occurrences", () => {
  function fixture() {
    const { doc, deps } = cutawayOverlayFixture();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const source = { mediaReferenceId: id(101), artifactId: id(102), artifactVersion: 1, contentHash: digest("generated effect") };
    const command = (n: number, tokenIndex: number, start: number, end: number, revision = 0): PlaceRowAudioV2 => ({
      kind: "place_row_audio", role: "effects", cueId: id(n), expectedRevision: revision,
      point: { kind: "word", anchor: { blockId: row.id, tokenId: row.tokens[tokenIndex]!.id, quotedWord: row.tokens[tokenIndex]!.value,
        anchorVersion: row.version, affinity: "before" } }, sourceInFrame: start, sourceOutFrame: end,
    });
    deps.tracks.push({ id: "effects-a7", kind: "audio", index: 7, name: "A7 Effects" });
    deps.roles.effectsTrackId = "effects-a7";
    function add(input: ScriptDocumentV2, cmd: PlaceRowAudioV2) {
      const result = applyRowEditV2(input, input.rowEditRevision ?? 0, cmd, undefined, source);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      (deps.musicBindings ??= []).push({ spanId: cmd.cueId, source, status: "ready", displayFilename: "effect.wav", sampleRate: 48000, channels: 1, durationSamples: 48000 * 3 });
      return result.document;
    }
    return { doc, deps, command, source, add };
  }
  it("places a trimmed occurrence at the measured second word without changing the program", () => {
    const { doc, deps, command, add } = fixture();
    const baseline = compiled(doc, deps);
    const changed = add(doc, command(103, 1, 2, 8));
    expect(changed.activeDraft).toEqual(doc.activeDraft);
    const result = compileTimelineV2(changed, deps);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.report.status).toBe("ready");
    const event = result.manifest.events.find((item) => item.kind === "row_audio");
    expect(event).toMatchObject({ trackId: "effects-a7", trackRole: "effects",
      recordRange: { startFrame: 36, endFrame: 42 }, sourceRange: { startFrame: 2, endFrame: 8 },
      music: { gainDb: -12, fadeInFrames: 1, fadeOutFrames: 1, requestedEndFrame: 42 } });
    expect(result.manifest.events.filter((item) => item.kind !== "row_audio")).toEqual(baseline.events);
  });
  it("refuses untrusted, stale revision, and stale word requests without changing the document", () => {
    const { doc, command, source } = fixture();
    const cmd = command(103, 1, 2, 8);
    for (const [request, pin] of [
      [cmd, undefined], [{ ...cmd, expectedRevision: 1 }, source],
      [{ ...cmd, point: { ...cmd.point, anchor: { ...cmd.point.anchor, quotedWord: "deleted" } } }, source],
      [{ ...cmd, point: { ...cmd.point, anchor: { ...cmd.point.anchor, anchorVersion: 2 } } }, source],
    ] as const) {
      const result = applyRowEditV2(doc, 0, request, undefined, pin);
      expect(result.ok).toBe(false);
      expect(result.document).toBe(doc);
    }
  });
  it("uses actual half-open ranges, accepts adjacency, and moves an overlap to a free track", () => {
    const { doc, deps, command, add } = fixture();
    const first = add(doc, command(103, 1, 0, 24));
    const adjacent = add(first, command(104, 2, 2, 4, 1));
    const result = compileTimelineV2(adjacent, deps);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.report.status).toBe("ready");
    const events = result.manifest.events.filter((item) => item.kind === "row_audio");
    expect(events).toHaveLength(2);
    expect(events[0]!.recordRange.endFrame).toBe(events[1]!.recordRange.startFrame);
    expect(events[0]!.eventId).not.toBe(events[1]!.eventId);
    adjacent.rowAudioSpans![0]!.timing!.sourceOutFrame = 25;
    const overlap = compileTimelineV2(adjacent, deps);
    if (!overlap.ok) throw new Error(JSON.stringify(overlap.diagnostics));
    expect(overlap.report.status).toBe("ready");
    const tracks = overlap.manifest.events.filter((item) => item.kind === "row_audio").map((item) => item.trackId);
    expect(new Set(tracks).size).toBe(2);
  });
  it("refuses to stash the row containing an Effects word pin", () => {
    const { doc, command, add } = fixture();
    const place = command(103, 1, 2, 8);
    const changed = add(doc, place);
    const result = applyRowEditV2(changed, 1, {
      kind: "stash_rows", rowIds: [place.point.anchor.blockId], bundleId: id(104),
    });
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((item) => item.code)).toEqual(["AUDIO_REVIEW_REQUIRED"]);
    expect(result.document).toBe(changed);
  });
  it("blocks a fixed window with no full source frame and reports a calculated end cut off by the program", () => {
    const { doc, deps, command, add } = fixture();
    const changed = add(doc, command(103, 1, 0, 1));
    const binding = deps.musicBindings![0]!;
    if (binding.status !== "ready") throw new Error("ready fixture");
    binding.durationSamples = 1999;
    const short = compileTimelineV2(changed, deps);
    if (!short.ok) throw new Error(JSON.stringify(short.diagnostics));
    expect(short.report.status).toBe("blocked");
    expect(short.manifest.events.some((item) => item.kind === "row_audio")).toBe(false);
    binding.durationSamples = 48000 * 10;
    const single = compileTimelineV2(changed, deps);
    if (!single.ok) throw new Error(JSON.stringify(single.diagnostics));
    expect(single.manifest.events.find((item) => item.kind === "row_audio")?.music).toMatchObject({ fadeInFrames: 0, fadeOutFrames: 0 });
    changed.rowAudioSpans![0]!.timing!.sourceOutFrame = 200;
    const overlong = compileTimelineV2(changed, deps);
    if (!overlong.ok) throw new Error(JSON.stringify(overlong.diagnostics));
    expect(overlong.report.status).toBe("ready");
    expect(overlong.manifest.events.find((item) => item.kind === "row_audio")).toMatchObject({
      recordRange: { startFrame: 36, endFrame: overlong.manifest.timeline.durationFrames },
      sourceRange: { startFrame: 0, endFrame: overlong.manifest.timeline.durationFrames - 36 },
    });
    expect(overlong.report.diagnostics.find(item => item.code === "MUSIC_SOURCE_SHORTER")?.message)
      .toContain("at the end of the program range");
  });
});
