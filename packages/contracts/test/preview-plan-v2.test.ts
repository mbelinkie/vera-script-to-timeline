import { plainLibraryClip, plainOccurrence, researchId, researchNestedNote } from "./issue-367-fixture.js";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { createRowEditSessionV2, validateScriptDocumentV2 } from "../src/authoring-v2.js";
import { compileTimelineV2, planWallCountdownsV2 } from "../src/compiler-core-v2.js";
import { EV24_SETTING_HASH } from "../src/ev24-identity.js";
import { readEv24AutomaticText } from "../src/ev24-lower-third.js";
import { graphicBackgroundAt } from "../browser/graphic-background-effect.js";
import type {
  CompilerDependenciesV2, ContentSlot, NarratedVisualPayloadV2, NarrationBlockV2, NarrationTokenTimingMapV2, OverlayEventV2, RowAudioSpanIntentV2,
  ScriptDocumentV2, TimelineManifestV2, VisualOnlyBlockV2,
} from "../src/generated/contracts-v2.js";
import { buildPreviewPlanV2, formatPreviewPlanV2, type PreviewPlanInputV2, type PreviewPlanV2 } from "../src/preview-plan-v2.js";
import { specimen } from "./issue-192-case.js";
import { documentOf, freshIds, generateV2, narration, visual, wordAnchor } from "./support/generate-v2.js";

const data = new URL("../../../tests/data/authoring_v2/", import.meta.url);
const digest = (text: string): string => `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const RATE = { numerator: 24000, denominator: 1001 };
const lowerThirdText = readEv24AutomaticText();

/** Uneven, speech-like word times: long words take longer, and a full stop leaves a pause. */
function narrate(row: NarrationBlockV2, audioId: string): NarrationTokenTimingMapV2 {
  let at = 4800;
  const reduced = (samples: number) => { let [a, b] = [samples, 48000]; while (b) [a, b] = [b, a % b]; return { numerator: samples / a, denominator: 48000 / a }; };
  const tokens = row.tokens.filter((token) => token.spoken !== false).map((token) => {
    const start = at; const end = start + 5200 + token.value.length * 1733;
    at = end + (/[.!?]$/u.test(token.value) ? 16001 : 907);
    return { tokenId: token.id, startOffset: token.startOffset, endOffset: token.endOffset, quotedText: token.value,
      startTime: reduced(start), audibleEnd: reduced(end), endBasis: "evidenced_audible_end" as const };
  });
  const audioHash = digest(`${row.id}:pcm`); const timingHash = digest(`${row.id}:timing`);
  return { blockId: row.id, blockRevision: row.version, textHash: digest(row.text), tokenizationVersion: "script-document/v2-frozen-tokens", narrationAssetId: audioId, audioHash,
    timingHash, alignmentVersion: "synthetic/v1", precision: "audible_word_marks", tokens: tokens as unknown as NarrationTokenTimingMapV2["tokens"],
    audio: { narrationAssetId: audioId, audioHash, timingHash, cacheAssetId: "a".repeat(64), locator: `Builds/narration/${row.id}.wav`, durationSamples: at + 7001, sampleRate: 48000, channels: 1 } };
}

function placeholder(id: () => string, text: string): NarratedVisualPayloadV2 {
  return { kind: "visual", payloadId: id(), pictureKind: "intentional_placeholder", source: { kind: "intentional_placeholder", text }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" };
}
function slotAt(id: () => string, row: NarrationBlockV2, word: number, payload: ContentSlot["payload"], parentSlotId?: string): ContentSlot {
  return { id: id(), kind: "content", relation: parentSlotId ? { kind: "cutaway", parentSlotId } : { kind: "sequential" },
    boundaryBefore: { kind: "spoken_word", anchor: wordAnchor(row, word) }, payload, playoutPolicy: "match_structural_interval", version: 1 };
}
const baseId = (row: NarrationBlockV2): string => row.primaryVisualSequence!.slots[0]!.id;
function returnAt(id: () => string, row: NarrationBlockV2, word: number) {
  return { id: id(), kind: "return" as const, parentSlotId: baseId(row), inpoint: wordAnchor(row, word), version: 1 };
}
function overlay(id: () => string, row: NarrationBlockV2, from: number, to: number, payload = visual(id, 4)): OverlayEventV2 {
  return { id: id(), version: 1, payload, timing: { kind: "timed", start: { kind: "word", anchor: wordAnchor(row, from) },
    end: { kind: "audible_word_end", anchor: { ...wordAnchor(row, to), affinity: "after" } } } };
}
function lowerThird(id: () => string, row: NarrationBlockV2, from: number, to: number): OverlayEventV2 {
  return { ...overlay(id, row, from, to), lowerThird: { templateRevision: EV24_SETTING_HASH,
    values: { country: "switzerland", year: 2024, topLineOverride: null, bottomLineOverride: null, badgeOverrideAssetId: null } } };
}
function wordless(id: () => string, key: string, payload: VisualOnlyBlockV2["payload"], visualOnlyTiming: Partial<VisualOnlyBlockV2["visualOnlyTiming"]> = {}): VisualOnlyBlockV2 {
  return { type: "visual_only", id: id(), orderKey: key, version: 1, payload, visualOnlyTiming: { kind: "visual_only", ...visualOnlyTiming } };
}
function music(id: () => string, from: string, to: string): RowAudioSpanIntentV2 {
  return { id: id(), startRowId: from, endRowId: to, role: "music", settings: { gainDb: -12 },
    source: { mediaReferenceId: id(), artifactId: id(), artifactVersion: 1, contentHash: digest("music") } };
}
const narrationRows = (document: ScriptDocumentV2): NarrationBlockV2[] => document.activeDraft.blocks.filter((block): block is NarrationBlockV2 => block.type === "narration" && block.state === "active");

/** The project's sample script, "Harbor Lights Explainer": its real words, sections and picture order. */
function harborLights(): ScriptDocumentV2 {
  const seed = JSON.parse(readFileSync(new URL("../../../design/fidelity/seed/harbor-lights.json", import.meta.url), "utf8")) as { script: { title: string; rows: {
    id: string; section?: string; words: string; visualOnly?: boolean; visuals: { kind: string; title?: string; cue: number | null; overlay?: boolean; frame?: "wide" | "tight"; media?: { in: number; out: number } }[] }[] } };
  const id = freshIds(5000);
  const blocks: ScriptDocumentV2["activeDraft"]["blocks"] = [];
  for (const [index, source] of seed.script.rows.entries()) {
    const key = `row-${String(index).padStart(3, "0")}`;
    if (source.section) blocks.push({ type: "section", id: id(), orderKey: `${key}-section`, title: source.section, version: 1 });
    if (source.visualOnly) {
      const seconds = source.visuals[0]!.media ? source.visuals[0]!.media.out - source.visuals[0]!.media.in : 4;
      const { payloadId, pictureKind, source: wanted } = placeholder(id, source.visuals[0]!.title ?? "Picture");
      blocks.push(wordless(id, key, { kind: "visual", payloadId, pictureKind, source: wanted, audioPolicy: "mute", framingPolicy: "contain" }, { durationOverrideMs: seconds * 1000 }));
      continue;
    }
    const row = narration(id, source.words.replaceAll("**", ""), key);
    const words = row.tokens.length;
    let last = 0;
    for (const picture of source.visuals) {
      // The design's own lower third is on a five-word row, too short for the build; it is added to a longer row below.
      if (picture.overlay) continue;
      const payload: ContentSlot["payload"] = picture.kind === "oc" ? { kind: "on_camera", presenterChoiceId: null, framing: picture.frame ?? "wide" } : placeholder(id, picture.title ?? "Picture");
      const cue = picture.cue ?? 0;
      if (cue === 0) (row.primaryVisualSequence!.slots[0] as ContentSlot).payload = payload;
      else if (cue > last && cue < words) { row.primaryVisualSequence!.slots.push(slotAt(id, row, cue, payload)); last = cue; }
    }
    // One cutaway with its return, on the first picture of the longer rows.
    if (row.primaryVisualSequence!.slots.length === 1 && words > 30) row.primaryVisualSequence!.slots.push(slotAt(id, row, 12, placeholder(id, "Close-up"), baseId(row)), returnAt(id, row, 21));
    if (index === 1) row.overlayEvents.push(lowerThird(id, row, 2, 24));
    blocks.push(row);
  }
  const document = { ...documentOf(id, blocks), title: seed.script.title };
  const inSection = blocks.findLastIndex((block) => block.type === "section");
  document.rowAudioSpans = [music(id, blocks[1]!.id, blocks[3]!.id), music(id, blocks[inSection + 1]!.id, blocks.at(-1)!.id)];
  return document;
}

function buildInputs(document: ScriptDocumentV2, version = "compiler/v2"): CompilerDependenciesV2 {
  const { dependencies } = JSON.parse(readFileSync(new URL("issue_173/compiler/presenter-still-fallback.input.golden.json", data), "utf8")) as { dependencies: CompilerDependenciesV2 };
  const id = freshIds(900000);
  const rows = narrationRows(document);
  dependencies.compiler.version = version;
  dependencies.timeline.frameRate = RATE;
  dependencies.document = { ...dependencies.document, documentId: document.id, projectId: document.projectId, liveHeadSequence: 0, contentHash: document.liveContentHash,
    textHash: digest(rows.map((row) => row.text).join("\n")) };
  dependencies.narrationTimingMaps = rows.map((row) => narrate(row, id()));
  dependencies.occurrenceResolutions = []; dependencies.preparedMedia = [];
  dependencies.tracks = [{ id: "main", kind: "video", index: 1, name: "Main" }, { id: "cutaway", kind: "video", index: 2, name: "Cutaway" }, { id: "overlay", kind: "video", index: 3, name: "Overlay" },
    { id: "graphics", kind: "video", index: 4, name: "Graphics" }, { id: "markers", kind: "video", index: 5, name: "Markers" }, { id: "narration", kind: "audio", index: 1, name: "Narration" },
    { id: "source", kind: "audio", index: 2, name: "Source" }, { id: "music", kind: "audio", index: 5, name: "Music" }];
  dependencies.roles = { primaryRootTrackId: "main", childTrackIds: ["cutaway"], overlayTrackIds: ["overlay", "graphics"], presenterTrackId: "main", placeholderTrackId: "main",
    narrationTrackId: "narration", sourceAudioTrackIds: ["source"], markerTrackId: "markers", musicTrackId: "music" };
  dependencies.lowerThirdTemplateRevision = EV24_SETTING_HASH;
  dependencies.musicBindings = (document.rowAudioSpans ?? []).map((span, index) => ({ spanId: span.id, source: span.source, displayFilename: `music-${index}.wav`, status: "ready", sampleRate: 48000, channels: 1,
    // The second file is shorter than its rows, as real files are.
    durationSamples: index ? 480_123 : 48_000_000 }));
  return dependencies;
}

function inputFor(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2): PreviewPlanInputV2 {
  return { document, frameRate: dependencies.timeline.frameRate, wordsPerMinute: 150, visualOnlyStillDurationMs: dependencies.authoringDefaults.visualOnlyStillDurationMs,
    timing: dependencies.narrationTimingMaps, boundaryEvidence: dependencies.narrationBoundaryEvidence ?? [], ...(dependencies.narrationQuietGapEvidence ? { quietGapEvidence: dependencies.narrationQuietGapEvidence } : {}),
    compilerVersion: dependencies.compiler.version, sourceDescriptors: dependencies.occurrenceResolutions, ...(dependencies.musicBindings ? { musicBindings: dependencies.musicBindings } : {}), lowerThirdText };
}

function compiled(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2): TimelineManifestV2 {
  const result = compileTimelineV2(document, dependencies);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  expect(result.report.diagnostics.filter((item) => item.severity === "blocking" || item.severity === "error")).toEqual([]);
  return result.manifest;
}

/** Every picture, graphic, word, narration and music event in the build has the same frames in the plan. Returns how many were compared. */
function expectSameTimes(plan: PreviewPlanV2, manifest: TimelineManifestV2, complete = true): number {
  expect(plan.durationFrames).toBe(manifest.timeline.durationFrames);
  const range = (item: { startFrame: number; endFrame: number } | undefined) => item && { startFrame: item.startFrame, endFrame: item.endFrame };
  const all = new Map([...plan.pictures, ...plan.graphics, ...plan.sounds].map((item) => [item.id, item]));
  let compared = 0; let pictures = 0;
  for (const event of manifest.events) {
    const { slotId, overlayEventId, payloadId, blockId } = event.provenance;
    const key = event.kind === "narration" ? `narration:${blockId}` : event.kind === "music" ? event.music!.spanId
      : ["primary_visual", "placeholder", "overlay_visual", "lower_third", "quote_box"].includes(event.kind) ? slotId ?? overlayEventId ?? payloadId : null;
    if (!key) continue;
    expect(range(all.get(key)), `${event.kind} ${key}`).toEqual(event.recordRange);
    expect(all.get(key)!.timing).toBe("measured");
    if (["primary_visual", "placeholder", "overlay_visual"].includes(event.kind)) pictures += 1;
    compared += 1;
  }
  if (complete) expect(plan.pictures).toHaveLength(pictures);
  const words = new Map(plan.rows.flatMap((row) => row.words.map((word) => [word.tokenId, word])));
  for (const evidence of manifest.boundaryEvidence) if (evidence.kind === "word_start" && words.has(evidence.entityId)) {
    expect(words.get(evidence.entityId)!.startFrame).toBe(evidence.resolvedRecordFrame);
    compared += 1;
  }
  return compared;
}

/** Whatever the script, the plan is gapless, stays inside the programme, and accounts for every picture and graphic. */
function expectSound(plan: PreviewPlanV2, document: ScriptDocumentV2): void {
  let at = 0;
  for (const row of plan.rows) { expect(row.startFrame).toBe(at); expect(row.endFrame).toBeGreaterThanOrEqual(at); at = row.endFrame; }
  expect(plan.durationFrames).toBe(at);
  let shown = 0;
  for (const shot of plan.shots) { expect(shot.startFrame).toBe(shown); expect(shot.endFrame).toBeGreaterThan(shown); shown = shot.endFrame; }
  expect(shown).toBe(plan.durationFrames);
  for (const item of [...plan.pictures, ...plan.graphics, ...plan.sounds]) {
    expect(item.startFrame).toBeGreaterThanOrEqual(0); expect(item.endFrame).toBeGreaterThan(item.startFrame); expect(item.endFrame).toBeLessThanOrEqual(plan.durationFrames);
    if (!["available", "unchecked"].includes(item.status)) expect(item.card).toBeTruthy();
  }
  const known = new Set([...plan.pictures, ...plan.graphics, ...plan.unplaced].map((item) => item.id));
  for (const row of narrationRows(document)) {
    for (const event of row.overlayEvents) expect(known).toContain(event.id);
    for (const slot of row.primaryVisualSequence?.slots ?? []) if (slot.kind === "content" && slot.payload.kind === "visual") expect(known).toContain(slot.id);
  }
}

describe("preview plan against the build compiler", () => {
  const cases = ["issue_173/compiler", "issue_180", "issue_336/compiler"].flatMap((folder) =>
    readdirSync(new URL(`${folder}/`, data)).filter((name) => name.endsWith(".input.golden.json")).map((name) => `${folder}/${name}`));

  it.each(cases)("matches %s", (name) => {
    const { document, dependencies } = JSON.parse(readFileSync(new URL(name, data), "utf8")) as { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
    const plan = buildPreviewPlanV2(inputFor(document, dependencies));
    expectSound(plan, document);
    const result = compileTimelineV2(document, dependencies);
    // Some goldens record a refusal or a blocked picture; those still get a plan, and any time the build does give must agree.
    if (result.ok) expectSameTimes(plan, result.manifest, result.report.status === "ready");
  });

  it.each(["compiler/v2", "compiler/v2-speech-cuts"])("matches the fully narrated sample script to the frame under %s", (version) => {
    const document = harborLights();
    expect(validateScriptDocumentV2(document).diagnostics.filter((item) => item.severity !== "warning")).toEqual([]);
    const dependencies = buildInputs(document, version);
    const plan = buildPreviewPlanV2(inputFor(document, dependencies));
    expectSound(plan, document);
    expect(plan.rows.every((row) => row.timing === "measured" && !row.notices.length)).toBe(true);
    const manifest = compiled(document, dependencies);
    expect(manifest.events.filter((event) => event.kind === "music")).toHaveLength(2);
    expect(expectSameTimes(plan, manifest)).toBeGreaterThan(1500);
  });

  it("matches a mixed script with partial word evidence, clip trims and clip sound", () => {
    const { document, dependencies } = specimen();
    const manifest = compiled(document, dependencies);
    const plan = buildPreviewPlanV2(inputFor(document, dependencies));
    expect(expectSameTimes(plan, manifest)).toBeGreaterThan(6);
    const heard = manifest.events.filter((event) => event.kind === "source_audio").map((event) => event.recordRange);
    expect(plan.sounds.filter((sound) => sound.kind === "clip").map(({ startFrame, endFrame }) => ({ startFrame, endFrame }))).toEqual(heard);
  });

  it("matches a row whose pictures and length came back from Resolve, and still shows it once its narration is stale", () => {
    const document = harborLights();
    const dependencies = buildInputs(document);
    const [, row] = narrationRows(document);
    // The build pins row audio to a trimmed row's words without subtracting the trim; the plan must agree with it.
    const cue = document.rowAudioSpans![0]!;
    Object.assign(cue, { startRowId: row!.id, endRowId: row!.id, timing: { sourceInFrame: 0, timelineIn: { kind: "word", anchor: wordAnchor(row!, 4) },
      timelineOut: { kind: "word", anchor: { ...wordAnchor(row!, 8), affinity: "after" } } } });
    const recording = [...dependencies.narrationTimingMaps, ...dependencies.narrationBoundaryEvidence ?? []].find((map) => map.blockId === row!.id)!;
    row!.resolveCut = { narrationFrames: 200, narrationSourceStartFrame: 10, narrationAudioHash: recording.audioHash, clips: [
      { trackKind: "video", trackIndex: 1, offset: 0, durationFrames: 120, mediaId: "m1", name: "Alternate take" }, { trackKind: "video", trackIndex: 1, offset: 5000, durationFrames: 80, mediaId: "m2" }] };
    const result = compileTimelineV2(document, dependencies);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const plan = buildPreviewPlanV2(inputFor(document, dependencies));
    expect(result.manifest.events.some((event) => event.music?.spanId === cue.id)).toBe(true);
    expectSameTimes(plan, { ...result.manifest, boundaryEvidence: [] }, false);
    const cut = result.manifest.events.filter((event) => event.kind === "resolve_clip").map((event) => event.recordRange);
    expect(plan.pictures.filter((picture) => picture.kind === "resolve_clip").map(({ startFrame, endFrame }) => ({ startFrame, endFrame }))).toEqual(cut);
    // Trims made for another recording, or for one the script does not name, are left out here as in the build.
    for (const madeFor of [`sha256:${"9".repeat(64)}`, undefined]) {
      const other = structuredClone(document);
      const cut = narrationRows(other)[1]!.resolveCut!;
      if (madeFor) cut.narrationAudioHash = madeFor; else delete cut.narrationAudioHash;
      const rebuilt = compileTimelineV2(other, dependencies);
      if (!rebuilt.ok) throw new Error(JSON.stringify(rebuilt.diagnostics));
      const full = buildPreviewPlanV2(inputFor(other, dependencies));
      expectSameTimes(full, { ...rebuilt.manifest, boundaryEvidence: [] }, false);
      const heard = full.sounds.find((sound) => sound.kind === "narration" && sound.rowId === row!.id);
      expect(heard).toMatchObject({ sourceStartFrame: 0 });
      expect(full.rows.find((item) => item.rowId === row!.id)!.notices).toEqual(rebuilt.report.diagnostics.filter((item) => item.entity.id === row!.id).map((item) => item.message));
    }
    const stale = buildPreviewPlanV2({ ...inputFor(document, dependencies), timing: [] });
    expectSound(stale, { ...document, activeDraft: { ...document.activeDraft, blocks: document.activeDraft.blocks.filter((block) => block !== row) } });
    expect(stale.pictures.find((picture) => picture.kind === "resolve_clip")).toMatchObject({ status: "unsupported", card: "Only in Resolve: Alternate take" });
    expect(stale.unplaced.map((item) => item.name)).toEqual(["Clip from Resolve"]);
  });

  it("places the countdown where the build's countdown planner does", () => {
    const { document, dependencies } = JSON.parse(readFileSync(new URL("issue_173/compiler/flat.input.golden.json", data), "utf8")) as { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
    const id = freshIds(77000);
    const wall = wordless(id, "z0", { kind: "visual", payloadId: id(), pictureKind: "wall_of_text", source: { kind: "wall_of_text", text: "Read this" }, audioPolicy: "mute" }, { durationOverrideMs: 4000 });
    document.activeDraft.blocks.push(wall);
    for (const countdownAssetFrames of [72, 120]) {
      const expected = planWallCountdownsV2(document, dependencies, countdownAssetFrames);
      if (!expected.ok) throw new Error(JSON.stringify(expected));
      const plan = buildPreviewPlanV2({ ...inputFor(document, dependencies), countdownAssetFrames });
      expect(plan.graphics.map((item) => item.kind === "countdown" && { recordRange: { startFrame: item.startFrame, endFrame: item.endFrame }, sourceRange: item.assetRange }))
        .toEqual(expected.entries.map(({ recordRange, sourceRange }) => ({ recordRange, sourceRange })));
      expect(plan.pictures.at(-1)).toMatchObject({ kind: "wall_of_text", status: "available", source: { text: "Read this" } });
    }
  });

  it("does not schedule a countdown over a known offline preceding clip", () => {
    const { document, dependencies } = JSON.parse(readFileSync(new URL("issue_173/compiler/flat.input.golden.json", data), "utf8")) as { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
    const id = freshIds(77100);
    const wall = wordless(id, "z0", { kind: "visual", payloadId: id(), pictureKind: "wall_of_text", source: { kind: "wall_of_text", text: "Read this" }, audioPolicy: "mute" }, { durationOverrideMs: 4000 });
    document.activeDraft.blocks.push(wall);
    const base = { ...inputFor(document, dependencies), countdownAssetFrames: 72 };
    const unchecked = buildPreviewPlanV2(base);
    const countdown = unchecked.graphics.find(item => item.id === `countdown:${wall.payload.payloadId}`);
    if (countdown?.kind !== "countdown") throw new Error("Expected preceding clip countdown in fixture");
    const clip = unchecked.pictures.find(item => item.id === countdown.pictureId);
    if (!clip?.mediaReferenceId) throw new Error("Expected a media reference on preceding clip");
    const mediaReferenceId = clip.mediaReferenceId;
    expect(clip.status).toBe("unchecked");

    const available = buildPreviewPlanV2({ ...base, media: [{ mediaReferenceId, status: "available" }] });
    expect(available.pictures.find(item => item.id === clip.id)?.status).toBe("available");
    expect(available.graphics.find(item => item.id === countdown.id)).toEqual(countdown);

    const offline = buildPreviewPlanV2({ ...base, media: [{ mediaReferenceId, status: "offline" }] });
    expect(offline.graphics).toEqual(unchecked.graphics.filter(item => item.id !== countdown.id));
    expect(offline.pictures.find(item => item.id === clip.id)).toMatchObject({
      status: "offline", card: `Media offline: ${clip.name}`, startFrame: clip.startFrame, endFrame: clip.endFrame,
    });
    expect(offline.pictures.find(item => item.id === wall.payload.payloadId)).toEqual(unchecked.pictures.find(item => item.id === wall.payload.payloadId));
    expect(offline.shots).toEqual(unchecked.shots);
    expect(offline.rows).toEqual(unchecked.rows);
    expect(offline.durationFrames).toBe(unchecked.durationFrames);
    expectSound(offline, document);
  });
});

/** A short script as it looks half way through writing: every gap the player must survive. */
function unfinished() {
  const id = freshIds();
  const clip = (over: Partial<NarratedVisualPayloadV2> = {}): NarratedVisualPayloadV2 => ({ ...visual(id, 0), displayName: "Ferry leaving", ...over });
  const measured = narration(id, "The harbor light is green tonight, and the ferry is late.", "a");
  measured.primaryVisualSequence!.slots.push(slotAt(id, measured, 5, { ...visual(id, 1), displayName: "Green lamp" }, baseId(measured)), returnAt(id, measured, 8));
  const unread = narration(id, "Nobody has recorded this line yet, but its pictures are ready to watch.", "b", clip());
  const mapPicture = overlay(id, unread, 2, 9, { ...visual(id, 1), displayName: "Map" });
  const label = lowerThird(id, unread, 3, 7);
  unread.overlayEvents.push(mapPicture, label);
  const stale = narration(id, "The keeper changed these words after reading them.", "c", placeholder(id, "harbor at dawn"));
  const empty = narration(id, "", "d");
  const still = wordless(id, "e", { kind: "visual", payloadId: id(), pictureKind: "image", source: { kind: "media_reference", mediaReferenceId: id() }, audioPolicy: "mute", framingPolicy: "contain", displayName: "Harbor door" }, { durationOverrideMs: 2000 });
  const last = narration(id, "Then the harbor calms.", "f", placeholder(id, "calm water"));
  last.primaryVisualSequence!.slots.push(slotAt(id, last, 2, { kind: "undefined", payloadId: id(), description: "gulls" }));
  const document = documentOf(id, [{ type: "section", id: id(), orderKey: "0", title: "Night", version: 1 }, measured, unread, stale, empty, still, last]);
  // A picture laid over the end of one row and the start of the next.
  const spanning = id();
  document.activeDraft.supportingItems.push({ id: spanning, version: 1, orderKey: "s", role: "picture", content: "Rain on the window", pictureKind: "image", source: { kind: "media_reference", mediaReferenceId: id() },
    placement: { kind: "timed", start: { kind: "word", anchor: wordAnchor(measured, 9) }, end: { kind: "audible_word_end", anchor: { ...wordAnchor(unread, 1), affinity: "after" } } } });
  document.rowAudioSpans = [music(id, unread.id, empty.id)];
  const old = { ...narrate(stale, id()), textHash: digest("The keeper said these words.") };
  const offline = (still.payload.source as { mediaReferenceId: string }).mediaReferenceId;
  const input: PreviewPlanInputV2 = { document, frameRate: RATE, wordsPerMinute: 150, visualOnlyStillDurationMs: 3000, timing: [narrate(measured, id()), old], media: [{ mediaReferenceId: offline, status: "offline" }], lowerThirdText };
  return { id, input, document, rows: { measured, unread, stale, empty, still, last }, mapPicture, label, spanning };
}

describe("preview plan for an unfinished script", () => {
  it("prints a plan a person can read, with an honest marker at every gap", () => {
    const { input, document } = unfinished();
    expect(validateScriptDocumentV2(document).diagnostics.filter((item) => item.severity !== "warning")).toEqual([]);
    const before = JSON.stringify(input);
    const plan = buildPreviewPlanV2(input);
    expect(JSON.stringify(input)).toBe(before);
    expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
    expectSound(plan, document);
    const text = formatPreviewPlanV2(plan);
    console.log(text);
    for (const part of ["[On Camera: no footage yet]", "No narration yet; the row is silent", "The words changed after the narration was made", "[Need to find: harbor at dawn]", "[Need to find: gulls]",
      "[Media offline: Harbor door]", "Nothing to see or hear in this row yet", "Lower third: ", "Rain on the window (file not checked) (runs into a later row)"]) expect(text).toContain(part);
  });

  it("names a Research clip that has no transcript evidence", () => {
    const { input, document } = unfinished();
    const note = researchNestedNote(790000);
    const slot = note.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a base visual");
    slot.payload.researchClip = plainLibraryClip();
    note.overlayEvents = [];
    document.activeDraft.blocks = [note, plainOccurrence(790100)];
    const plan = buildPreviewPlanV2(input);
    expect(plan.pictures.map(({ rowId, status }) => [rowId, status])).toEqual([[note.id, "missing"], [researchId(790100), "missing"]]);
    expect(plan.pictures[0]!.name).toBe("Boats leave");
    expect(formatPreviewPlanV2(plan)).not.toContain("could not be previewed");
  });

  it("marks each row by how it was timed", () => {
    const { input } = unfinished();
    const plan = buildPreviewPlanV2(input);
    expect(plan.rows.map((row) => [row.timing, row.narration, row.voice, row.wordTiming])).toEqual([
      ["measured", "current", "generated", "measured"], ["estimated", "missing", "silent", "estimated"], ["estimated", "stale", "silent", "estimated"],
      ["measured", "none", "silent", null], ["measured", "none", "silent", null], ["estimated", "missing", "silent", "estimated"]]);
    // 13 words at 150 a minute is 5.2 s, the footer's own sum.
    expect(plan.rows[1]!.endFrame - plan.rows[1]!.startFrame).toBe(Math.ceil(13 * 60 / 150 * 24000 / 1001));
    expect(plan.sounds.filter((sound) => sound.kind === "narration").map((sound) => sound.rowId)).toEqual([plan.rows[0]!.rowId]);
  });

  it.each(["", "[Show harbor]"])("marks a default picture hold estimated in a no-spoken-words row (%j)", text => {
    const id = freshIds(77200);
    const empty = narration(id, "", "a");
    const held = narration(id, text, "b", visual(id, 1));
    const next = narration(id, "Then the harbor calms.", "c");
    const document = documentOf(id, [empty, held, next]);
    const holdMs = 3000;
    const frames = Math.ceil(holdMs / 1000 * RATE.numerator / RATE.denominator);
    const plan = buildPreviewPlanV2({ document, frameRate: RATE, wordsPerMinute: 150, visualOnlyStillDurationMs: holdMs });
    expect(plan.rows[0]).toMatchObject({
      rowId: empty.id, startFrame: 0, endFrame: 0, timing: "measured",
      wordTiming: null, narration: "none", voice: "silent", words: [],
    });
    expect(plan.rows[1]).toMatchObject({
      rowId: held.id, startFrame: 0, endFrame: frames, timing: "estimated",
      wordTiming: null, narration: "none", voice: "silent", words: [],
    });
    expect(plan.pictures.find(item => item.id === baseId(held))).toMatchObject({
      rowId: held.id, startFrame: 0, endFrame: frames, timing: "estimated",
    });
    expect(plan.rows[1]!.notices).toContain("Nothing is spoken here; the picture is held for the default time.");
    expect(plan.sounds.some(sound => sound.rowId === held.id)).toBe(false);
    expect(plan.rows[2]).toMatchObject({ rowId: next.id, startFrame: frames,
      endFrame: frames + Math.ceil(4 * 60 / 150 * RATE.numerator / RATE.denominator),
      timing: "estimated", narration: "missing", voice: "silent", wordTiming: "estimated" });
    expectSound(plan, document);
  });

  it("stacks pictures, returns from a cutaway, and carries one picture over a row boundary", () => {
    const { input, rows, mapPicture, spanning } = unfinished();
    const plan = buildPreviewPlanV2(input);
    const name = new Map(plan.pictures.map((picture) => [picture.id, picture.name]));
    expect(plan.shots.slice(0, 7).map((shot) => name.get(shot.pictureId!))).toEqual(["On Camera", "Green lamp", "On Camera", "Rain on the window", "Ferry leaving", "Map", "Ferry leaving"]);
    expect(plan.shots[2]!.pictureOffsetFrames).toBe(plan.shots[2]!.startFrame);
    expect(plan.pictures.find((picture) => picture.id === spanning)).toMatchObject({ rowId: rows.measured.id, endRowId: rows.unread.id, layer: "supporting", timing: "estimated" });
    expect(plan.pictures.find((picture) => picture.id === mapPicture.id)).toMatchObject({ layer: "overlay", rowId: rows.unread.id });
    // The logged clip is 48 frames long but its row is not.
    expect(plan.pictures.find((picture) => picture.name === "Ferry leaving")!.clip).toMatchObject({ sourceInFrame: 0, sourceOutFrame: 48, frameRate: null });
  });

  it("shows a lower third's automatic text and names one that has none", () => {
    const { input, label } = unfinished();
    const graphic = buildPreviewPlanV2(input).graphics.find((item) => item.id === label.id)!;
    expect(graphic).toMatchObject({ kind: "lower_third", status: "available", lines: [lowerThirdText.top.entries["2024|Switzerland"], lowerThirdText.bottom.entries["2024|Switzerland"]] });
    expect((graphic as { lines: string[] }).lines.every(Boolean)).toBe(true);
    label.lowerThird!.values.year = 1901;
    expect(buildPreviewPlanV2(input).graphics.find((item) => item.id === label.id)).toMatchObject({ status: "missing", card: "Lower third: no text yet" });
  });

  it("carries the real words of a quote box, a table and a photo credit", () => {
    const { id, input, rows } = unfinished();
    const slot = rows.last.primaryVisualSequence!.slots[0] as ContentSlot;
    slot.payload = { ...visual(id, 1), displayName: "Calm", showResearchStillCredit: true, researchStill: { title: "Calm", credit: " Photo: A. Keeper " } } as NarratedVisualPayloadV2;
    const quote = { ...overlay(id, rows.last, 0, 1), backgroundEffect: { enabled: true, blur: .015, darken: .4 }, quoteBox: { researchQuoteId: id(), displayText: "It rang twice.", speakerName: "Ada", speakerTitle: "Keeper", citationText: "Log, p. 4", italicSpan: null, templateRevision: digest("t"), backgroundPayloadId: id() } };
    const table = { ...overlay(id, rows.last, 2, 3), backgroundEffect: { enabled: false, blur: .02, darken: .5 }, table: { templateRevision: "sha256:1fc770b580cb205824a693dee592d7e044764b25e1d58a407fc8d2eb294cb274" as const,
      values: { title: "Tides", tableData: [["Day", "High"], ["Mon", "4.1"]] as [[string, string], [string, string]], layout: "auto" as const, highlightRows: [1], tableTextSize: 60, shrinkToFit: false, highlightWord: wordAnchor(rows.last, 3) } } };
    // Overlapping graphics are kept too, although the build would ask for a change.
    rows.last.overlayEvents.push(quote, table, overlay(id, rows.last, 1, 2, { ...visual(id, 1), displayName: "Over the photo" }));
    const plan = buildPreviewPlanV2(input);
    const last = plan.rows.at(-1)!;
    expect(plan.graphics.find((item) => item.kind === "quote_box")).toMatchObject({ quote: "It rang twice.", speaker: "Ada", speakerTitle: "Keeper", citation: "Log, p. 4", startFrame: last.startFrame });
    expect(plan.graphics.find((item) => item.kind === "quote_box")?.backgroundEffect).toEqual(quote.backgroundEffect);
    expect(plan.graphics.find((item) => item.kind === "quote_box")).not.toHaveProperty("templateProjectRevisionId");
    const templateProjectRevisionId = id();
    Object.assign(quote.quoteBox, { templateProjectRevisionId });
    expect(buildPreviewPlanV2(input).graphics.find((item) => item.kind === "quote_box")).toMatchObject({ templateProjectRevisionId });
    expect(plan.graphics.find((item) => item.kind === "table")).toMatchObject({ table: { title: "Tides" }, backgroundEffect: table.backgroundEffect, highlightFrame: last.words[3]!.startFrame });
    // The credit leaves when another picture covers the photo.
    expect(plan.graphics.filter((item) => item.kind === "photo_credit")).toEqual([expect.objectContaining({ text: "Photo: A. Keeper", startFrame: last.startFrame, endFrame: last.words[1]!.startFrame })]);
  });

  it("moves the background effect when the graphic's first or last word changes, and Undo puts both back", () => {
    const id = freshIds(2549_000);
    const row = narration(id, "One ferry leaves at dawn and nine more follow it before the harbor bell rings twice at noon.", "r0");
    const quoteBox = { researchQuoteId: id(), displayText: "It rang twice.", speakerName: "Ada", speakerTitle: "Keeper", citationText: "Log, p. 4",
      italicSpan: null, templateRevision: digest("quote"), backgroundPayloadId: id() };
    row.overlayEvents.push({ ...overlay(id, row, 2, 14), quoteBox, backgroundEffect: { enabled: true, blur: .015, darken: .4 } });
    const session = createRowEditSessionV2(documentOf(id, [row]));
    const look = () => {
      const plan = buildPreviewPlanV2({ document: session.document, frameRate: RATE, wordsPerMinute: 150, visualOnlyStillDurationMs: 4000 });
      const { startFrame, endFrame } = plan.graphics.find((item) => item.kind === "quote_box")!;
      return { startFrame, endFrame, words: plan.rows[0]!.words, darken: Array.from({ length: plan.durationFrames }, (_, frame) => graphicBackgroundAt(frame, plan.graphics, RATE).darken) };
    };
    const move = (from: number, to: number) => {
      const now = narrationRows(session.document)[0]!, event = now.overlayEvents[0]!;
      const result = session.apply({ kind: "edit_row", rowId: now.id, row: { ...now, overlayEvents: [{ ...event, version: event.version + 1, timing: overlay(id, now, from, to).timing }] } });
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    };
    const expectOn = ({ startFrame, endFrame, words, darken }: ReturnType<typeof look>, first: number) => {
      expect(startFrame).toBe(words[first]!.startFrame);
      expect(darken.findIndex(Boolean)).toBe(startFrame + 3);
      expect(darken[startFrame + 14]).toBeCloseTo(.4, 9);
      expect(darken[endFrame - 10]).toBeCloseTo(.4, 9);
      expect(darken.slice(endFrame - 1).every((value) => value === 0)).toBe(true);
    };
    const before = look();
    expectOn(before, 2);
    move(6, 14);
    const later = look();
    expectOn(later, 6);
    expect(later.endFrame).toBe(before.endFrame);
    move(6, 10);
    const shorter = look();
    expectOn(shorter, 6);
    expect(shorter.endFrame).toBeLessThan(later.endFrame);
    expect(session.undo().ok).toBe(true);
    expect(look()).toEqual(later);
    expect(session.undo().ok).toBe(true);
    expect(look()).toEqual(before);
  });

  it("gives a still the build's slow zoom, and none where the build holds it", () => {
    const id = freshIds(2549_500), row = narration(id, "One ferry leaves at dawn.", "r0"), slot = row.primaryVisualSequence!.slots[0] as ContentSlot;
    const automatic = { start: { focusX: .5, focusY: .5, scale: 1.05 }, end: { focusX: .5, focusY: .5, scale: 1.2 } };
    const picture = (change: object, more: Partial<PreviewPlanInputV2> = {}) => {
      const payload = { ...visual(id, 1), imageMotion: undefined, ...change } as unknown as NarratedVisualPayloadV2;
      for (const key of ["framingPolicy", "imageMotion"] as const) if (payload[key] === undefined) delete payload[key];
      slot.payload = payload;
      const { framingPolicy, zoom } = buildPreviewPlanV2({ document: documentOf(freshIds(2549_800), [row]), frameRate: RATE, wordsPerMinute: 150, visualOnlyStillDurationMs: 4000, ...more }).pictures[0]!;
      return { framingPolicy, zoom };
    };
    const own = { mode: "native_dynamic_zoom" as const, start: { focusX: .5, focusY: .5, scale: 1 }, end: { focusX: .5, focusY: .5, scale: 1.1 }, easing: "linear" as const };
    expect(picture({ framingPolicy: undefined })).toEqual({ framingPolicy: "cover", zoom: automatic });
    expect(picture({ framingPolicy: "contain" })).toEqual({ framingPolicy: "contain", zoom: undefined });
    expect(picture({ framingPolicy: "contain", imageMotion: own }).zoom).toEqual({ start: own.start, end: own.end });
    expect(picture({ framingPolicy: "contain" }, { imageMotionDefault: own }).zoom).toEqual({ start: own.start, end: own.end });
    expect(picture({ framingPolicy: undefined }, { imageMotionDefault: { mode: "none" } })).toEqual({ framingPolicy: "cover", zoom: undefined });
    expect(picture({ framingPolicy: undefined, imageMotion: own }, { imageMotionDefault: { mode: "none" } })).toEqual({ framingPolicy: "cover", zoom: { start: own.start, end: own.end } });
    expect(picture({ framingPolicy: "contain", imageMotion: { mode: "none" } }, { imageMotionDefault: own })).toEqual({ framingPolicy: "contain", zoom: undefined });
    expect(picture({ pictureKind: "graphic", framingPolicy: "contain" }, { imageMotionDefault: own })).toEqual({ framingPolicy: "contain", zoom: { start: own.start, end: own.end } });
    expect(picture({ pictureKind: "graphic", framingPolicy: "contain" })).toEqual({ framingPolicy: "contain", zoom: undefined });
    // A page fills the frame to zoom, unless its zoom is off or it is held.
    const page = { pictureKind: "capture", framingPolicy: "contain" };
    expect(picture(page)).toEqual({ framingPolicy: "cover", zoom: automatic });
    expect(picture({ ...page, imageMotion: { mode: "none" } })).toEqual({ framingPolicy: "contain", zoom: undefined });
    expect(picture({ ...page, pageFraming: { target: { kind: "auto" }, startPercent: 0, endPercent: 0 } }, { imageMotionDefault: own }).zoom).toBeUndefined();
    expect(picture({ ...page, articlePresentation: {} }).zoom).toBeUndefined();
    const { input } = unfinished();
    const unchangedKinds = new Set(["clip", "on_camera"]);
    const unchanged = (plan: PreviewPlanV2) => plan.pictures.filter(item => unchangedKinds.has(item.kind));
    expect(unchanged(buildPreviewPlanV2({ ...input, imageMotionDefault: own }))).toEqual(unchanged(buildPreviewPlanV2(input)));
  });

  it("plays music across rows, past an empty one, and says when the file is missing", () => {
    const { input, document, rows } = unfinished();
    const span = document.rowAudioSpans![0]!;
    const find = (more: Partial<PreviewPlanInputV2>) => { const plan = buildPreviewPlanV2({ ...input, ...more }); return { plan, cue: plan.sounds.find((sound) => sound.id === span.id)! }; };
    const { plan, cue } = find({});
    expect(cue).toMatchObject({ kind: "music", rowId: rows.unread.id, endRowId: rows.stale.id, startFrame: plan.rows[1]!.startFrame, endFrame: plan.rows[2]!.endFrame, status: "unchecked", timing: "estimated", sourceRange: null, gainDb: -12 });
    const ready = { spanId: span.id, source: span.source, displayFilename: "tide.wav", status: "ready" as const, sampleRate: 48000 as const, channels: 1 as const, durationSamples: 96_000 };
    expect(find({ musicBindings: [ready] }).cue).toMatchObject({ status: "available", startFrame: cue.startFrame, endFrame: cue.startFrame + 47, sourceRange: { startFrame: 0, endFrame: 47 } });
    expect(find({ musicBindings: [{ spanId: span.id, source: span.source, displayFilename: "tide.wav", status: "missing" }] }).cue).toMatchObject({ status: "missing", card: "File missing: Music: tide.wav", endFrame: cue.endFrame });
  });

  it("knows a Research cue's length, title and fades from the script alone, as the build delivers them", () => {
    const { input, document } = unfinished();
    const span = document.rowAudioSpans![0]!;
    const project = document.projectId;
    span.source.researchSelection = { researchProjectId: project, sourceId: project, sourceVersion: 1, itemId: project, itemVersion: 1, title: "Harbor theme", startMs: 1000, endMs: 3000, playbackHash: `sha256:${"a".repeat(64)}` };
    const find = (more: Partial<PreviewPlanInputV2> = {}) => buildPreviewPlanV2({ ...input, ...more }).sounds.find((sound) => sound.id === span.id)!;
    const cue = find();
    expect(cue).toMatchObject({ name: "Music: Harbor theme", status: "unchecked", gainDb: -12, endFrame: cue.startFrame + 47, sourceRange: { startFrame: 0, endFrame: 47 }, fadeInFrames: 23, fadeOutFrames: 23 });
    // The script's own fades and level win, and a fade too long for the cue is shortened to fit.
    Object.assign(span.settings, { fadeInMs: 0, fadeOutMs: 500, level: "low" });
    expect(find({ rowAudioLowAttenuationDb: -10 })).toMatchObject({ gainDb: -22, fadeInFrames: 0, fadeOutFrames: 12 });
    Object.assign(span.settings, { fadeInMs: 8000, fadeOutMs: 8000 });
    expect(find()).toMatchObject({ fadeInFrames: 23, fadeOutFrames: 23 });
  });

  it("gives every cue the fades the build gives it", () => {
    for (const settings of [{}, { fadeInMs: 250 }, { fadeOutMs: 2500 }, { fadeInMs: 0, fadeOutMs: 0 }]) {
      const document = harborLights();
      Object.assign(document.rowAudioSpans![0]!.settings, settings);
      const dependencies = buildInputs(document);
      dependencies.rowAudioTreatment = { defaultFadeMs: { music: 1000, ambience: 500, effects: 0, dialogue: 0 }, speechOverNarration: "warn" };
      const plan = buildPreviewPlanV2(inputFor(document, dependencies));
      const built = compiled(document, dependencies).events.filter((event) => event.kind === "music");
      expect(built).toHaveLength(2);
      for (const { music } of built) expect(plan.sounds.find((sound) => sound.id === music!.spanId)).toMatchObject({ gainDb: music!.gainDb, fadeInFrames: music!.fadeInFrames, fadeOutFrames: music!.fadeOutFrames });
    }
  });

  it("times every row when nothing has been narrated, and keeps it estimated with a computer voice", () => {
    const { input, rows } = unfinished();
    const silent = buildPreviewPlanV2({ ...input, timing: [], wordsPerMinute: null });
    expect(silent.pace).toEqual({ wordsPerMinute: 150, source: "default" });
    expect(silent.rows.filter((row) => row.words.length).every((row) => row.timing === "estimated" && row.endFrame > row.startFrame)).toBe(true);
    const voice = { blockId: rows.last.id, textHash: digest(rows.last.text), audioId: "voice-1", durationSamples: 66_150, sampleRate: 22_050 };
    const spoken = buildPreviewPlanV2({ ...input, computerVoice: [voice] });
    expect(spoken.rows.at(-1)).toMatchObject({ timing: "estimated", voice: "computer", endFrame: spoken.rows.at(-1)!.startFrame + 72 });
    expect(spoken.sounds.find((sound) => sound.rowId === rows.last.id)).toMatchObject({ kind: "narration", voice: "computer", audioId: "voice-1" });
    expect(buildPreviewPlanV2({ ...input, computerVoice: [{ ...voice, textHash: digest("older words") }] }).rows.at(-1)!.voice).toBe("silent");
  });

  it("keeps measured timing after a picture-only edit and places cues by position when only sentence timing exists", () => {
    const { input, rows } = unfinished();
    const first = buildPreviewPlanV2(input);
    rows.measured.version = 9;
    expect(buildPreviewPlanV2(input)).toEqual(first);
    const sentence = { ...input.timing![0]!, precision: "sentence_only" as const };
    const plan = buildPreviewPlanV2({ ...input, timing: [sentence] });
    expect(plan.rows[0]).toMatchObject({ timing: "measured", wordTiming: "estimated", voice: "generated", endFrame: first.rows[0]!.endFrame });
    expect(plan.pictures.filter((picture) => picture.name === "Green lamp" || picture.id === baseId(rows.measured)).map((picture) => picture.timing).sort()).toEqual(["estimated", "measured"]);
  });
});

describe("preview plan isolation", () => {
  it("changes only the edited row and the start times after it", () => {
    const document = harborLights();
    const input = inputFor(document, buildInputs(document));
    const before = buildPreviewPlanV2(input);
    const edited = structuredClone(document);
    const row = narrationRows(edited)[4]!;
    row.text = `${row.text} Again.`;
    row.tokens.push({ id: "00000000-0000-4000-8000-0000000fffff", value: "Again.", startOffset: row.text.length - 6, endOffset: row.text.length });
    row.version += 1;
    const after = buildPreviewPlanV2({ ...input, document: edited });
    const at = after.rows.findIndex((item) => item.rowId === row.id);
    expect(after.rows.filter((item) => item.timing === "estimated").map((item) => [item.rowId, item.narration])).toEqual([[row.id, "stale"]]);
    const shift = after.rows[at]!.endFrame - before.rows[at]!.endFrame;
    expect(shift).not.toBe(0);
    const place = new Map(before.rows.map((item, index) => [item.rowId, index]));
    const moved = <T extends { rowId: string; startFrame: number; endFrame: number }>(items: readonly T[], by: number): T[] => items.filter((item) => place.get(item.rowId) !== at)
      .map((item) => { const d = place.get(item.rowId)! > at ? by : 0; return { ...item, startFrame: item.startFrame + d, endFrame: item.endFrame + d,
        ...("words" in item ? { words: (item.words as { startFrame: number; endFrame: number }[]).map((word) => ({ ...word, startFrame: word.startFrame + d, endFrame: word.endFrame + d })) } : {}) }; });
    const steady = <T extends { kind: string }>(items: readonly T[]): T[] => items.filter((item) => item.kind !== "music");
    expect(moved(after.rows, 0)).toEqual(moved(before.rows, shift));
    expect(moved(after.pictures, 0)).toEqual(moved(before.pictures, shift));
    expect(moved(after.graphics, 0)).toEqual(moved(before.graphics, shift));
    expect(moved(steady(after.sounds), 0)).toEqual(moved(steady(before.sounds), shift));
  });

  it("keeps what it can of a row whose anchors broke, and leaves its neighbours alone", () => {
    const { input, rows, id } = unfinished();
    const before = buildPreviewPlanV2(input);
    const slots = rows.measured.primaryVisualSequence!.slots;
    const back = slots[2] as Extract<(typeof slots)[number], { kind: "return" }>;
    back.inpoint = null;
    const later = slotAt(id, rows.measured, 9, placeholder(id, "lost picture"));
    (later.boundaryBefore as { anchor: { tokenId: string } }).anchor.tokenId = id();
    slots.push(later);
    const after = buildPreviewPlanV2(input);
    expect(after.rows[0]!.notices.join()).toContain("lost the word it returns on");
    expect(after.unplaced).toContainEqual(expect.objectContaining({ id: later.id, name: "lost picture" }));
    expect(after.pictures.find((picture) => picture.name === "Green lamp")).toMatchObject({ startFrame: before.pictures.find((picture) => picture.name === "Green lamp")!.startFrame, endFrame: after.rows[0]!.endFrame });
    expect(after.rows.slice(1)).toEqual(before.rows.slice(1));
    // Damage the validator would never save must still cost only its own row.
    (rows.measured as { tokens: unknown }).tokens = null;
    const damaged = buildPreviewPlanV2(input);
    expect(damaged.pictures[0]).toMatchObject({ rowId: rows.measured.id, card: "This row could not be previewed" });
    expect(damaged.rows.slice(1).map((row) => row.endFrame - row.startFrame)).toEqual(before.rows.slice(1).map((row) => row.endFrame - row.startFrame));
  });

  it("joins two halves of one clip and does not cut its last frame short", () => {
    const id = freshIds();
    const mediaReferenceId = id();
    const half = (startFrame: number) => {
      const row = wordless(id, `h${startFrame}`, { kind: "visual", payloadId: id(), pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId }, audioPolicy: "mute" }, { selectedSourceRange: { startFrame, durationFrames: 48 } });
      row.researchClip = { video: { title: "Ferry" }, loggedSelection: { exportStartMs: 0, exportEndMs: 4000 } } as unknown as NonNullable<VisualOnlyBlockV2["researchClip"]>;
      row.frameBinding = { clipId: id(), clipVersion: 1, mediaReferenceId, loggedStartFrame: 0, loggedEndFrame: 120 };
      return row;
    };
    const plan = buildPreviewPlanV2({ document: documentOf(id, [half(0), half(48), half(10)]), frameRate: RATE, wordsPerMinute: 150, visualOnlyStillDurationMs: 3000 });
    expect(plan.rows.map((row) => row.endFrame)).toEqual([39, 78, 117]);
    expect(plan.pictures.some((picture) => "runsOutAtFrame" in picture)).toBe(false);
    expect(plan.shots.map((shot) => shot.continuesPrevious)).toEqual([false, true, false]);
  });

  it("flags sounds that would cross a section, as the build does", () => {
    const { input, document, rows, id } = unfinished();
    const span = document.rowAudioSpans![0]!;
    document.activeDraft.blocks.splice(3, 0, { type: "section", id: id(), orderKey: "bb", title: "Morning", version: 1 });
    Object.assign(span, { role: "ambience", settings: {}, endRowId: rows.stale.id, timing: { sourceInFrame: 0, timelineIn: { kind: "word", anchor: wordAnchor(rows.unread, 1) },
      timelineOut: { kind: "word", anchor: { ...wordAnchor(rows.stale, 2), affinity: "after" } } } });
    const cue = () => buildPreviewPlanV2(input).sounds.find((sound) => sound.id === span.id)!;
    expect(cue()).toMatchObject({ kind: "ambience", status: "missing", card: "Ambience: The cue crosses a section boundary." });
    Object.assign(span, { role: "effects", endRowId: rows.unread.id, timing: { sourceInFrame: 0, sourceOutFrame: 400, timelineIn: { kind: "word", anchor: wordAnchor(rows.unread, 10) } } });
    expect(cue().card).toContain("cross a section boundary");
    (span.timing as { sourceOutFrame: number }).sourceOutFrame = 12;
    expect(cue()).toMatchObject({ card: null, status: "unchecked" });
  });

  it("follows a complete clip whose media is not ready, using its own receipt", () => {
    const id = freshIds();
    const row = narration(id, "One two three four five six seven eight nine ten.", "a", visual(id, 0));
    const [first] = row.primaryVisualSequence!.slots as [ContentSlot];
    const payload = first.payload as NarratedVisualPayloadV2;
    first.playoutPolicy = "complete_logged_clip";
    payload.researchClip = { video: { title: "Ferry" }, loggedSelection: { exportStartMs: 0, exportEndMs: 2000 } } as unknown as NonNullable<NarratedVisualPayloadV2["researchClip"]>;
    payload.frameBinding = { clipId: id(), clipVersion: 1, mediaReferenceId: id(), loggedStartFrame: 0, loggedEndFrame: 60 };
    row.primaryVisualSequence!.slots.push({ ...slotAt(id, row, 1, { kind: "on_camera", presenterChoiceId: null }), boundaryBefore: { kind: "previous_media_end", controllingSlotId: first.id } });
    const plan = buildPreviewPlanV2({ document: documentOf(id, [row]), frameRate: RATE, wordsPerMinute: 150, visualOnlyStillDurationMs: 3000 });
    // 48 frames at the receipt's 30 a second is 1.6 s.
    expect(plan.pictures[1]!.startFrame).toBe(Math.ceil(1.6 * 24000 / 1001));
  });

  it("plans every generated script completely", () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const document = generateV2(seed, 26);
      const plan = buildPreviewPlanV2({ document, frameRate: RATE, wordsPerMinute: 60 + seed * 3, visualOnlyStillDurationMs: 3000 });
      expectSound(plan, document);
      expect(plan.rows.flatMap((row) => row.notices).filter((notice) => notice.includes("could not be planned"))).toEqual([]);
    }
  });
});

it("#2569 standalone Full produces one source sound over the gap, and unresolved preparation stays silent", () => {
  const { document, dependencies } = specimen();
  const block = document.activeDraft.blocks.find((row): row is VisualOnlyBlockV2 => row.type === "visual_only")!;
  const plan = buildPreviewPlanV2(inputFor(document, dependencies));
  const row = plan.rows.find(item => item.rowId === block.id)!;
  const i = plan.rows.indexOf(row);
  expect(row.startFrame).toBe(plan.rows[i - 1]!.endFrame);
  expect(row.endFrame).toBe(plan.rows[i + 1]!.startFrame);
  expect(row.endFrame - row.startFrame).toBe(111);
  const sounds = plan.sounds.filter(item => item.kind === "clip" && item.rowId === block.id);
  expect(sounds).toHaveLength(1);
  expect(sounds[0]).toMatchObject({ startFrame: row.startFrame, endFrame: row.endFrame });
  expect(compiled(document, dependencies).events.filter(event => event.kind === "source_audio" && event.provenance.blockId === block.id)).toHaveLength(1);
  block.payload.audioPolicy = "mute";
  expect(buildPreviewPlanV2(inputFor(document, dependencies)).sounds.filter(item => item.rowId === block.id)).toEqual([]);
  block.researchGapAudioDefaultPending = true;
  block.payload = { ...block.payload, pictureKind: "unresolved_visual", source: { kind: "unresolved_visual", description: "Research clip" } };
  delete block.visualOnlyTiming.selectedSourceRange;
  const unresolved = buildPreviewPlanV2(inputFor(document, dependencies));
  expect(unresolved.sounds.filter(item => item.rowId === block.id)).toEqual([]);
  expect(unresolved.pictures.find(item => item.rowId === block.id)).toMatchObject({
    status: "missing", card: "Couldn’t get this clip ready. Open Footage to try again.",
  });
});

describe("saved article moves in script preview", () => {
  const setup = () => {
    const id = freshIds(9500), row = narration(id, "The news is here again today", "row-1");
    const hash = digest("article");
    const source = { kind: "research_page_revision" as const, researchProjectId: id(), sourceId: id(),
      pageId: id(), revision: 1, revisionHash: hash, captureId: id(), rasterDigest: hash, width: 1280, height: 4800 };
    const payload: NarratedVisualPayloadV2 = {
      kind: "visual", payloadId: id(), pictureKind: "capture", audioPolicy: "mute", sourceUsage: null, source,
      articlePresentation: { captureId: source.captureId, captureVersion: hash, rasterDigest: hash,
        frames: [
          { id: id(), first: wordAnchor(row, 0), last: wordAnchor(row, 0), crop: { x: -100, y: 0, width: 1480 }, outgoing: "ease" },
          { id: id(), first: wordAnchor(row, 3), last: wordAnchor(row, 5), crop: { x: 0, y: 4000, width: 960 }, outgoing: "ease" },
        ], groups: [{ id: id(), on: wordAnchor(row, 1), off: wordAnchor(row, 3), fadeInSeconds: .3, fadeOutSeconds: .3,
          boxes: [{ id: id(), x: 100, y: 4200, width: 150, height: 60 }] }] },
    };
    (row.primaryVisualSequence!.slots[0] as ContentSlot).payload = payload;
    const document = documentOf(id, [row]);
    const input: PreviewPlanInputV2 = { document, frameRate: { numerator: 25, denominator: 1 }, wordsPerMinute: 150, visualOnlyStillDurationMs: 4000 };
    return { id, row, payload, input };
  };
  it("uses estimated and measured preview word onsets for the saved holds and fades", () => {
    const { id, row, input } = setup();
    for (const timing of [undefined, [narrate(row, id())]]) {
      const plan = buildPreviewPlanV2({ ...input, ...(timing && { timing }) });
      const picture = plan.pictures[0]!, words = plan.rows[0]!.words;
      expect(picture.articleNotice).toBeUndefined();
      expect(picture.zoom).toBeUndefined();
      const article = picture.article!;
      expect(article.recordRange).toEqual({ startFrame: picture.startFrame, endFrame: picture.endFrame });
      expect(article.input.frames[0]!.hold.endSeconds).toBe((words[1]!.startFrame - picture.startFrame) / 25);
      expect(article.input.frames[1]!.hold.startSeconds).toBe((words[3]!.startFrame - picture.startFrame) / 25);
      expect(article.input.groups[0]!.onSeconds).toBe((words[1]!.startFrame - picture.startFrame) / 25);
      expect(article.input.groups[0]!.offSeconds).toBe((words[3]!.startFrame - picture.startFrame) / 25);
      expect(plan.rows[0]!.wordTiming).toBe(timing ? "measured" : "estimated");
    }
  });
  it("keeps the article clock behind a quote graphic, but refuses a genuinely interrupted shot", () => {
    const { id, row, input } = setup();
    const before = buildPreviewPlanV2(input).pictures[0]!.article;
    expect(before).toBeDefined();
    const quoteBox = { researchQuoteId: id(), displayText: "The news is here", speakerName: "Ada", speakerTitle: "Reporter", citationText: "Log, p. 4",
      italicSpan: null, templateRevision: digest("quote"), backgroundPayloadId: id() };
    row.overlayEvents.push({ ...overlay(id, row, 1, 4), quoteBox, backgroundEffect: { enabled: true, blur: .015, darken: .4 } });
    const withQuote = buildPreviewPlanV2(input);
    expect(withQuote.pictures[0]!.article).toEqual(before);
    expect(withQuote.graphics.find(graphic => graphic.kind === "quote_box")?.backgroundEffect?.enabled).toBe(true);
    row.primaryVisualSequence!.slots.push(slotAt(id, row, 2, placeholder(id, "Cutaway"), baseId(row)), returnAt(id, row, 3));
    const interrupted = buildPreviewPlanV2(input);
    expect(interrupted.pictures[0]!.article).toBeUndefined();
    expect(interrupted.pictures[0]!.articleNotice).toMatch(/uninterrupted/);
  });
  it("retains the still with a reason when a saved word is lost, and does not animate ordinary captures", () => {
    const { id, payload, input } = setup();
    payload.articlePresentation!.groups[0]!.on.tokenId = id();
    const plan = buildPreviewPlanV2(input), picture = plan.pictures[0]!;
    expect(picture.article).toBeUndefined();
    expect(picture.articleNotice).toMatch(/word/i);
    expect(plan.rows[0]!.notices).toContain(picture.articleNotice);
    expect(picture.source).toEqual(payload.source);
    expect(picture.status).toBe("unchecked");
    delete payload.articlePresentation;
    const ordinary = buildPreviewPlanV2(input).pictures[0]!;
    expect(ordinary.article).toBeUndefined();
    expect(ordinary.articleNotice).toBeUndefined();
  });
});
