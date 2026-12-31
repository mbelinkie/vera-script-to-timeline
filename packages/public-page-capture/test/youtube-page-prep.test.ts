import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  CompilerDependenciesV2, ResearchClipSnapshotV2, ScriptDocumentV2, YouTubePresentationV2,
} from "@vera/contracts/v2";
import { validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import { compileTimelineV2, planYouTubeNarrationShotsV2 } from "@vera/contracts/compiler-core-v2";
import { buildPreviewPlanV2 } from "@vera/contracts/preview-plan-v2";
import { presentationTimeBase } from "@vera/contracts/research-presentation-timing";
import { PNG } from "pngjs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { prepareYouTubePageComposites, type YouTubePagePrepOptions } from "../src/youtube-page-prep.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const sha = (value: Buffer) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const picture = (shade: number, width = 64, height = 144) => {
  const png = new PNG({ width, height });
  png.data.fill(255);
  png.data[0] = shade;
  return PNG.sync.write(png);
};
const page = picture(10);
const TOP = { x: 0, y: 0, width: 1280 };
type Input = { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };

const researchClip: ResearchClipSnapshotV2 = {
  researchProjectId: id(700), clipId: id(701), clipVersion: 1, catalogVideoId: id(702),
  video: { youtubeVideoId: "synthetic", canonicalUrl: "https://youtu.be/synthetic", title: "Synthetic source" },
  loggedSelection: { trackId: id(703), transcriptVersion: 1, firstSegmentId: id(704), lastSegmentId: id(705),
    transcriptStartMs: 0, transcriptEndMs: 9000, exportStartMs: 0, exportEndMs: 9000, text: "Words", timingPrecision: "cue" },
  englishText: "Words",
};
const state = (bytes = page, revision = 901): YouTubePresentationV2 => ({
  enabled: true, capture: { captureId: id(900), revisionId: id(revision), rasterDigest: sha(bytes) },
  template: { projectRevisionId: `revision_${"a".repeat(24)}`, packageDigest: `sha256:${"b".repeat(64)}` },
  player: { measured: { revisionId: id(revision), x: 0, y: 112, width: 1280, height: 720 } }, frames: [], groups: [],
});

async function fixture(name: "selected-clip-ntsc" | "reuse-nonzero-inpoint", presentation = state()): Promise<Input> {
  const input = JSON.parse(await readFile(new URL(
    `../../../tests/data/authoring_v2/issue_173/compiler/${name}.input.golden.json`, import.meta.url), "utf8")) as Input;
  const block = input.document.activeDraft.blocks[0]!;
  const frameBinding = { clipId: researchClip.clipId, clipVersion: 1,
    mediaReferenceId: input.dependencies.occurrenceResolutions[0]!.mediaReferenceId,
    loggedStartFrame: 0, loggedEndFrame: block.type === "visual_only" ? 400 : 240 };
  if (block.type === "visual_only") {
    Object.assign(block, { researchClip, frameBinding });
    block.payload.youtubePresentation = presentation;
  } else if (block.type === "narration") {
    const slot = block.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("fixture");
    Object.assign(slot.payload, { researchClip, frameBinding, youtubePresentation: presentation,
      selectedSourceRange: { startFrame: 30, durationFrames: 210 } });
  }
  expect(validateScriptDocumentV2(input.document).diagnostics).toEqual([]);
  return input;
}

const directories: string[] = [];
afterEach(async () => {
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});
async function options(input: Input, overrides: Partial<YouTubePagePrepOptions> = {}): Promise<YouTubePagePrepOptions> {
  const projectRoot = await mkdtemp(join(tmpdir(), "vera-165-"));
  directories.push(projectRoot);
  return {
    projectId: input.document.projectId, projectRoot, frameRate: input.dependencies.timeline.frameRate,
    readCapture: (_document, _rowId, _payloadId, pin) => Promise.resolve({ pin, png: page }),
    readClip: () => Promise.resolve({ size: { width: 640, height: 480 },
      frameRate: input.dependencies.occurrenceResolutions[0]!.logicalSourceBounds.frameRate }),
    readTiming: () => Promise.reject(new Error("a page with no holds needs no word timing")),
    ...overrides,
  };
}
function build(input: Input, document: ScriptDocumentV2, youtubePages: CompilerDependenciesV2["youtubePages"]) {
  const live = new Set(youtubePages?.map(item => item.payloadId));
  const result = compileTimelineV2(document, { ...input.dependencies, ...(youtubePages?.length ? { youtubePages } : {}),
    ...(live.size ? {} : { occurrenceResolutions: [], preparedMedia: [] }) });
  if (!result.ok || !result.manifest) throw new Error(JSON.stringify(result));
  return result.manifest;
}

describe.each(["selected-clip-ntsc", "reuse-nonzero-inpoint"] as const)("page preparation: %s", (name) => {
  it("stores the pinned picture, keeps the script unchanged and compiles the composite", async () => {
    const input = await fixture(name);
    const before = structuredClone(input.document);
    const settings = await options(input);
    const result = await prepareYouTubePageComposites(input.document, settings);
    expect(input.document).toEqual(before);
    expect(result.document).toEqual(before);
    expect(result.pages).toMatchObject([{ status: "ready", reason: null }]);
    expect(await readFile(result.pages[0]!.rasterPath!)).toEqual(page);
    expect(result.youtubePages).toMatchObject([{ raster: { width: 64, height: 144 }, clip: { width: 640, height: 480 }, framing: TOP }]);
    const event = build(input, result.document, result.youtubePages).events.find(item => item.kind === "primary_visual");
    expect(event?.youtubePageComposite?.clip).toEqual({ x: 160, y: 112, width: 960, height: 720 });
    expect((await prepareYouTubePageComposites(input.document, settings)).pages[0]!.status).toBe("reused");
  });

  it.each([
    ["missing picture", { readCapture: () => Promise.resolve(undefined) }, "page picture is unavailable"],
    ["altered picture", { readCapture: (_d: unknown, _r: unknown, _p: unknown, pin: YouTubePresentationV2["capture"]) =>
      Promise.resolve({ pin, png: picture(99) }) }, "page picture is unavailable"],
    ["denied clip", { readClip: () => Promise.resolve({ size: null, frameRate: { numerator: 25, denominator: 1 } }) }, "clip is unavailable"],
  ])("replaces a %s with a named slate of the same length", async (_label, broken, reason) => {
    const input = await fixture(name);
    const settings = await options(input, broken);
    const result = await prepareYouTubePageComposites(input.document, settings);
    expect(result.youtubePages).toEqual([]);
    expect(result.pages).toMatchObject([{ status: "failed", rasterPath: null }]);
    expect(result.pages[0]!.reason).toContain(reason);
    expect(validateScriptDocumentV2(result.document).diagnostics).toEqual([]);
    const slate = build(input, result.document, []).events.filter(item => item.kind !== "narration");
    expect(slate).toHaveLength(1);
    expect(slate[0]!.kind).toBe("placeholder");
    expect(JSON.stringify(slate[0])).toContain("Synthetic source");
    const good = await prepareYouTubePageComposites(input.document, await options(input));
    expect(slate[0]!.recordRange).toEqual(build(input, good.document, good.youtubePages).events
      .find(item => item.kind === "primary_visual")!.recordRange);
  });
});

describe("page preparation details", () => {
  it("never uses the stored copy when the picture is no longer readable", async () => {
    const input = await fixture("selected-clip-ntsc");
    const settings = await options(input);
    await prepareYouTubePageComposites(input.document, settings);
    const result = await prepareYouTubePageComposites(input.document, { ...settings, readCapture: () => Promise.resolve(undefined) });
    expect(result.pages[0]!.status).toBe("failed");
  });

  it("asks for word timing only when frames or highlights are saved, and leaves unresolved ones for the Build to refuse", async () => {
    const word = { ref: { transcriptVersionId: "v1", trackId: id(703), trackVersion: 1, tokenId: "t1" }, text: "Words", ordinal: 0 };
    const input = await fixture("selected-clip-ntsc", { ...state(),
      frames: [{ id: id(910), first: word, last: word, crop: { x: 0, y: 1300, width: 640 }, outgoing: "ease" }] });
    const readTiming = vi.fn(() => Promise.resolve({ status: "cue_only" as const }));
    const result = await prepareYouTubePageComposites(input.document, await options(input, { readTiming }));
    expect(readTiming).toHaveBeenCalledOnce();
    expect(result.youtubePages[0]).not.toHaveProperty("framing");
    expect(result.pages[0]).toMatchObject({ status: "review_required" });
  });

  it("leaves pages that are off alone and refuses another project's script", async () => {
    const input = await fixture("selected-clip-ntsc", { ...state(), enabled: false });
    const settings = await options(input, { readCapture: () => Promise.reject(new Error("must not read")) });
    expect(await prepareYouTubePageComposites(input.document, settings)).toMatchObject({ youtubePages: [], pages: [] });
    await expect(prepareYouTubePageComposites(input.document, { ...settings, projectId: id(5) })).rejects.toThrow();
  });
});

describe("frozen narration page preparation", () => {
  it("previews and builds cues already saved on the clip's words, in a narration row, exactly as before", async () => {
    const track = { transcriptVersionId: "v1", trackId: id(703), trackVersion: 1 };
    const word = { ref: { ...track, tokenId: "t1" }, text: "Words", ordinal: 0 };
    const crop = { x: 0, y: 1300, width: 640 };
    const input = await fixture("reuse-nonzero-inpoint", { ...state(),
      frames: [{ id: id(910), first: word, last: word, crop, outgoing: "cut" }] });
    const before = structuredClone(input.document);
    const seconds = (numerator: number, denominator = 1) => ({ numerator, denominator });
    const readTiming = vi.fn(() => Promise.resolve({ status: "word" as const, sourceTrackRole: "original" as const,
      sourceBasis: presentationTimeBase({ ...track, firstFrame: seconds(0), frameDuration: seconds(1, 30), frameCount: 240,
        words: [{ tokenId: "t1", segmentId: "cue-1", text: "Words", startMs: 2000, endMs: 3000 }] },
      seconds(0), { startFrame: 30, durationFrames: 210 }) }));
    const result = await prepareYouTubePageComposites(input.document, await options(input, { readTiming }));
    expect(readTiming).toHaveBeenCalledOnce();
    expect(result.document).toEqual(before);
    expect(result.youtubePages[0]).toMatchObject({ framing: crop });
    const built = build(input, result.document, result.youtubePages);
    expect(built.events.find(event => event.kind === "primary_visual")?.youtubePageComposite?.framing).toEqual(crop);
    // Nothing moved them to the narration's clock.
    const preview = buildPreviewPlanV2({ document: result.document, frameRate: input.dependencies.timeline.frameRate,
      visualOnlyStillDurationMs: 4000, wordsPerMinute: 150, sourceDescriptors: input.dependencies.occurrenceResolutions });
    expect(preview.youtubeNarration ?? []).toEqual([]);
  });

  it("uses the measured program clock, not nonzero source trim or clip timing", async () => {
    const input = await fixture("reuse-nonzero-inpoint");
    const row = input.document.activeDraft.blocks[0]!;
    if (row.type !== "narration") throw new Error("fixture");
    const slot = row.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("fixture");
    // A previous wordless shot makes the narration cue absolute rather than
    // row-relative; neither value equals the clip's 30-frame source trim.
    row.orderKey = "a1";
    input.document.activeDraft.blocks.unshift({ type: "visual_only", id: id(920), orderKey: "a0", version: 1,
      payload: { kind: "visual", payloadId: id(921), pictureKind: "intentional_placeholder",
        source: { kind: "intentional_placeholder", text: "Opening" }, framingPolicy: "contain", audioPolicy: "mute" },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 1000 } });
    row.text = "hello again";
    row.tokens.push({ id: id(922), value: "again", startOffset: 6, endOffset: 11 });
    const map = input.dependencies.narrationTimingMaps[0]!;
    map.textHash = sha(Buffer.from(row.text));
    input.dependencies.document.textHash = map.textHash;
    map.tokens.push({ tokenId: id(922), quotedText: "again", startOffset: 6, endOffset: 11,
      startTime: { numerator: 3, denominator: 2 }, audibleEnd: { numerator: 2, denominator: 1 }, endBasis: "evidenced_audible_end" });
    const token = row.tokens[1]!;
    const anchor = { blockId: row.id, tokenId: token.id, quotedWord: token.value, affinity: "before" as const, anchorVersion: row.version };
    const crop = { x: 10, y: 100, width: 640 };
    slot.payload.youtubePresentation!.narration = { frames: [{ id: id(914), first: anchor, last: anchor, crop, outgoing: "cut" }], groups: [] };
    const readTiming = vi.fn(() => Promise.reject(new Error("must not read Research clock")));
    const result = await prepareYouTubePageComposites(input.document, await options(input, { readTiming }));
    expect(readTiming).not.toHaveBeenCalled();
    expect(result.pages[0]!.status).toBe("timing_pending");
    expect(result.youtubePages[0]).not.toHaveProperty("framing");
    const deps = { ...input.dependencies, youtubePages: result.youtubePages };
    const measured = planYouTubeNarrationShotsV2(result.document, deps);
    if (!measured.ok) throw new Error(JSON.stringify(measured));
    expect(measured.entries).toMatchObject([{ plan: { status: "ready", timing: "measured", frames: [{ startFrame: 75, endFrame: 150 }] } }]);
    const preview = { document: result.document, frameRate: deps.timeline.frameRate, visualOnlyStillDurationMs: 4000,
      wordsPerMinute: 150, sourceDescriptors: deps.occurrenceResolutions };
    expect(buildPreviewPlanV2(preview).youtubeNarration).toMatchObject([{ plan: { status: "ready", timing: "estimated", frames: [{ startFrame: 42, endFrame: 54 }] } }]);
    expect(buildPreviewPlanV2({ ...preview, timing: deps.narrationTimingMaps }).youtubeNarration).toMatchObject([{ plan: { status: "ready", timing: "measured", frames: [{ startFrame: 75, endFrame: 150 }] } }]);
    const built = build(input, result.document, result.youtubePages);
    expect(built.events.find(event => event.kind === "primary_visual")?.youtubePageComposite?.framing).toEqual(crop);
    const missing = planYouTubeNarrationShotsV2(result.document, { ...deps, narrationTimingMaps: [] });
    expect(missing.ok).toBe(false);
    // An authored highlight is planned, not silently flattened even with a
    // supplied still framing matching the saved crop.
    slot.payload.youtubePresentation!.narration.groups = [{ id: id(915), on: anchor, fadeInSeconds: 0.3, fadeOutSeconds: 0.3,
      boxes: [{ id: id(916), x: 10, y: 20, width: 50, height: 50 }] }];
    const dynamicDeps = { ...deps, youtubePages: [{ ...result.youtubePages[0]!, framing: crop }] };
    expect(planYouTubeNarrationShotsV2(input.document, dynamicDeps)).toMatchObject({ ok: true, entries: [{ plan: { status: "ready", groups: [{ onFrame: 75 }] } }] });
    const blocked = compileTimelineV2(input.document, dynamicDeps);
    const diagnostics = blocked.ok ? blocked.report.diagnostics : blocked.diagnostics;
    expect(diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: "YOUTUBE_PAGE_UNAVAILABLE" })]));
  });
});
