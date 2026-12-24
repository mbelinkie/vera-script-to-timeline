import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileTimelineV2, resolveMediaRequirementsV2 } from "../src/compiler-core-v2.js";
import type {
  CompilerDependenciesV2, ScriptDocumentV2, TimelineEventV2, YouTubePageCompositeV1, YouTubePageInputV1, YouTubePresentationV2,
} from "../src/generated/contracts-v2.js";
import {
  fitClipInPlayer, pageRectToRaster, resolveYouTubePlayer, youTubeEndFraming, youTubePageComposite,
  youTubeCommentFromRaster, youTubePlayerFromLogical, youTubeStillFraming, YOUTUBE_TEMPLATE_PLAYER,
} from "../src/youtube-page-composite.js";
import { researchOccurrence } from "./issue-367-fixture.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const digest = (c: string) => `sha256:${c.repeat(64)}`;
const rect = (revisionId: string, y = 112, height = 720) => ({ revisionId, x: 0, y, width: 1280, height });
const TOP = { x: 0, y: 0, width: 1280 };

function presentation(overrides: Partial<YouTubePresentationV2> = {}): YouTubePresentationV2 {
  return {
    enabled: true,
    capture: { captureId: id(900), revisionId: id(901), rasterDigest: digest("a") },
    template: { projectRevisionId: `revision_${"a".repeat(24)}`, packageDigest: digest("b") },
    frames: [], groups: [], ...overrides,
  };
}

describe("player rectangle", () => {
  it("converts the logical player measured on the page into page units", () => {
    expect(youTubePlayerFromLogical({ x: 0, y: 56, width: 640, height: 360 }, { width: 640, height: 1440 }))
      .toEqual({ x: 0, y: 112, width: 1280, height: 720 });
    expect(youTubePlayerFromLogical(null, { width: 640, height: 1440 })).toBeNull();
    expect(youTubePlayerFromLogical({ x: 0, y: 1400, width: 640, height: 360 }, { width: 640, height: 1440 })).toBeNull();
    expect(youTubePlayerFromLogical({ x: 0, y: 56, width: 640, height: 360 }, { width: 640, height: 900 })).toBeNull();
  });

  it("uses a correction, then the measurement, then the template, and flags what needs a look", () => {
    const now = id(901), before = id(800);
    const pick = (player?: YouTubePresentationV2["player"]) => resolveYouTubePlayer(presentation(player ? { player } : {}));
    expect(pick({ measured: rect(now), correction: rect(now, 200) }))
      .toMatchObject({ y: 200, origin: "correction", reviewRequired: false });
    expect(pick({ measured: rect(now) })).toMatchObject({ y: 112, origin: "measured", reviewRequired: false });
    // After a refresh, the old correction is kept but does not silently win over a fresh measurement.
    expect(pick({ measured: rect(now, 130), correction: rect(before, 200) }))
      .toMatchObject({ y: 130, origin: "measured", reviewRequired: true });
    expect(pick({ measured: rect(before), correction: rect(before, 200) }))
      .toMatchObject({ y: 200, origin: "correction", reviewRequired: true });
    expect(pick({ measured: rect(before, 300) })).toEqual({ ...YOUTUBE_TEMPLATE_PLAYER, origin: "template", reviewRequired: true });
    expect(pick()).toEqual({ ...YOUTUBE_TEMPLATE_PLAYER, origin: "template", reviewRequired: true });
  });
});

describe("top comment measurement", () => {
  const raster = { width: 1920, height: 4320 }, box = { x: 48, y: 2265, width: 1800, height: 405 };
  it("converts the comment and its widest line from capture pixels, keeping an unmeasured line out", () => {
    const comment = { x: 32, y: 1510, width: 1200, height: 270 };
    expect(youTubeCommentFromRaster(box, 690, raster)).toEqual({ ...comment, textRight: 460 });
    expect(youTubeCommentFromRaster(box, null, raster)).toEqual(comment);
    expect(youTubeCommentFromRaster(box, 40, raster)).toEqual(comment);
    expect(youTubeCommentFromRaster({ ...box, y: 4300 }, 690, raster)).toBeNull();
    expect(youTubeCommentFromRaster(box, 690, { width: 1920, height: 1080 })).toBeNull();
  });
});

describe("clip fit and page mapping", () => {
  const player = { x: 0, y: 112, width: 1280, height: 720 };
  it.each([
    ["16:9", { width: 1920, height: 1080 }, player],
    ["4:3", { width: 640, height: 480 }, { x: 160, y: 112, width: 960, height: 720 }],
    ["vertical", { width: 1080, height: 1920 }, { x: 437.5, y: 112, width: 405, height: 720 }],
    ["wide", { width: 2560, height: 1080 }, { x: 0, y: 202, width: 1280, height: 540 }],
  ])("keeps the whole %s clip inside the player", (_name, clip, expected) => {
    expect(fitClipInPlayer(player, clip)).toEqual(expected);
  });

  it("maps page units onto the decoded page picture", () => {
    expect(pageRectToRaster(player, { width: 1920, height: 4320 })).toEqual({ x: 0, y: 168, width: 1920, height: 1080 });
  });
});

describe("still framing", () => {
  it("frames the end of the shot around the view count and description", () => {
    const crop = youTubeEndFraming({
      viewCount: { x: 84, y: 1956, width: 228, height: 48 }, description: { x: 84, y: 2010, width: 1752, height: 180 },
    }, { width: 1920, height: 4320 });
    expect(crop.x).toBeGreaterThanOrEqual(0);
    expect(crop.x + crop.width).toBeLessThanOrEqual(1280);
    expect(crop.y).toBeLessThanOrEqual(1956 / 1.5);
    expect(crop.y + crop.width * 9 / 16).toBeGreaterThanOrEqual(2190 / 1.5);
  });

  it("keeps the End crop on the page when the description sits at its foot", () => {
    const crop = youTubeEndFraming({
      viewCount: { x: 0, y: 4200, width: 200, height: 40 }, description: { x: 0, y: 4250, width: 1920, height: 70 },
    }, { width: 1920, height: 4320 });
    expect(crop.y + crop.width * 9 / 16).toBeLessThanOrEqual(2880);
  });

  it("holds one framing and reports moves or highlights as not still", () => {
    const use = { startSeconds: 10, endSeconds: 20 };
    const frame = (n: number, start: number, y: number) =>
      ({ id: id(n), hold: { startSeconds: start, endSeconds: start + 1 }, crop: { x: 0, y, width: 640 }, outgoing: "ease" as const });
    expect(youTubeStillFraming({ use, frames: [], groups: [] })).toEqual(TOP);
    expect(youTubeStillFraming({ use, frames: [frame(1, 12, 1300)], groups: [] })).toEqual({ x: 0, y: 1300, width: 640 });
    // A second hold trimmed out of this use never moves the camera.
    expect(youTubeStillFraming({ use, frames: [frame(1, 12, 1300), frame(2, 30, 0)], groups: [] })).toEqual({ x: 0, y: 1300, width: 640 });
    expect(youTubeStillFraming({ use, frames: [frame(1, 12, 1300), frame(2, 15, 0)], groups: [] })).toBeNull();
    expect(youTubeStillFraming({ use, frames: [], groups: [{ id: id(3), onSeconds: 12,
      boxes: [{ id: id(4), x: 0, y: 0, width: 10, height: 10 }] }] })).toBeNull();
  });
});

type Input = { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
const FIXTURES = ["selected-clip-ntsc", "reuse-nonzero-inpoint"] as const;
/** The retained compiler fixture, with its clip bound to a synthetic logged Research clip. */
function read(name: string): Input {
  const input = JSON.parse(readFileSync(
    new URL(`../../../tests/data/authoring_v2/issue_173/compiler/${name}.input.golden.json`, import.meta.url), "utf8")) as Input;
  const { researchClip } = researchOccurrence(900100);
  if (!researchClip) throw new Error("fixture has no Research clip");
  const block = input.document.activeDraft.blocks[0]!;
  const mediaReferenceId = input.dependencies.occurrenceResolutions[0]!.mediaReferenceId;
  const binding = { clipId: researchClip.clipId, clipVersion: researchClip.clipVersion, mediaReferenceId,
    loggedStartFrame: 0, loggedEndFrame: block.type === "visual_only" ? 400 : 240 };
  if (block.type === "visual_only") Object.assign(block, { researchClip, frameBinding: binding });
  else Object.assign(clipPayload(input), { researchClip, frameBinding: binding,
    selectedSourceRange: { startFrame: 30, durationFrames: 210 } });
  return input;
}

function clipPayload(input: Input) {
  for (const block of input.document.activeDraft.blocks) {
    if (block.type === "visual_only" && block.payload.pictureKind === "clip") return block.payload;
    if (block.type !== "narration") continue;
    for (const slot of block.primaryVisualSequence?.slots ?? []) {
      if (slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.pictureKind === "clip") return slot.payload;
    }
  }
  throw new Error("fixture has no clip");
}
function pageInput(payloadId: string, state: YouTubePresentationV2, overrides: Partial<YouTubePageInputV1> = {}): YouTubePageInputV1 {
  return { payloadId, capture: { ...state.capture }, raster: { width: 1920, height: 4320 },
    clip: { width: 640, height: 480 }, framing: TOP, ...overrides };
}
function withPage(input: Input, state = presentation({ player: { measured: rect(id(901)) } }), page: Partial<YouTubePageInputV1> = {}) {
  const composed = structuredClone(input);
  const payload = clipPayload(composed);
  payload.youtubePresentation = state;
  composed.dependencies.youtubePages = [pageInput(payload.payloadId, state, page)];
  return { composed, payloadId: payload.payloadId };
}
function manifestOf(input: Input) {
  const result = compileTimelineV2(input.document, input.dependencies);
  if (!result.ok || !result.manifest) throw new Error(JSON.stringify(result.ok ? result.report.diagnostics : result.diagnostics));
  return result.manifest;
}
const withoutPage = (events: TimelineEventV2[]) => events.map(event => {
  const copy = { ...event };
  delete copy.youtubePageComposite;
  return copy;
});
const problems = (input: Input) => {
  const result = compileTimelineV2(input.document, input.dependencies);
  return result.ok ? result.report.diagnostics.filter(d => d.severity === "blocking") : result.diagnostics;
};

describe.each(FIXTURES)("compiled composite: %s", (name) => {
  it("annotates the clip and leaves its trim, timing and sound exactly as plain Footage", () => {
    const plain = manifestOf(read(name));
    const { composed, payloadId } = withPage(read(name));
    const built = manifestOf(composed);
    const event = built.events.find(e => e.kind === "primary_visual" && e.provenance.payloadId === payloadId)!;
    expect(event.youtubePageComposite).toEqual({
      version: 1,
      page: { capture: presentation().capture, raster: { width: 1920, height: 4320 } },
      template: presentation().template,
      player: { x: 0, y: 112, width: 1280, height: 720, origin: "measured", reviewRequired: false },
      clip: { x: 160, y: 112, width: 960, height: 720 },
      fill: "#000000",
      framing: TOP,
    } satisfies YouTubePageCompositeV1);
    expect(withoutPage(built.events)).toEqual(plain.events);
  });

  it("compiles off and absent presentations byte for byte like plain Footage", () => {
    const plain = read(name);
    const off = structuredClone(plain);
    clipPayload(off).youtubePresentation = presentation({ enabled: false });
    expect(manifestOf(off).events).toEqual(manifestOf(plain).events);
  });

  it("never falls back to plain Footage when the page part is missing, wrong or moving", () => {
    const { composed } = withPage(read(name));
    delete composed.dependencies.youtubePages;
    expect(problems(composed)[0]?.message).toMatch(/page picture/);
    for (const change of [
      { capture: { ...presentation().capture, revisionId: id(777) } },
      { capture: { ...presentation().capture, rasterDigest: digest("f") } },
      { raster: { width: 1920, height: 1080 } },
      { framing: { x: 0, y: 500, width: 640 } },
    ]) expect(problems(withPage(read(name), undefined, change).composed).length).toBeGreaterThan(0);
    const { composed: moving } = withPage(read(name));
    delete moving.dependencies.youtubePages![0]!.framing;
    expect(problems(moving)[0]?.message).toMatch(/camera moves|highlights/);
  });

  it("changes only the page part after a refresh, and the earlier inputs still build the earlier result", () => {
    const { composed: before } = withPage(read(name));
    const frozen = JSON.stringify(before);
    const first = manifestOf(before);
    const { composed: after } = withPage(read(name), presentation({
      capture: { captureId: id(900), revisionId: id(902), rasterDigest: digest("c") }, player: { measured: rect(id(902), 120) },
    }));
    const second = manifestOf(after);
    expect(withoutPage(second.events)).toEqual(withoutPage(first.events));
    expect(second.events).not.toEqual(first.events);
    expect(manifestOf(JSON.parse(frozen) as Input)).toEqual(first);
  });
});

describe("compiled composite details", () => {
  it("builds a framing past the page exactly as saved, over white, and says so only then", () => {
    const crop = { x: -579.047619047619, y: 0, width: 2438.095238095238 };
    const state = presentation({ player: { measured: rect(id(901)) }, frames: [{ id: id(1), crop, preset: "whole_player", outgoing: "ease",
      ...Object.fromEntries(["first", "last"].map(edge => [edge, { ref: { transcriptVersionId: "t", trackId: id(5), trackVersion: 1, tokenId: id(6) },
        text: "word", ordinal: 0 }])) as Pick<YouTubePresentationV2["frames"][number], "first" | "last"> }] });
    const { composed, payloadId } = withPage(read(FIXTURES[0]), state, { framing: crop });
    const composite = manifestOf(composed).events.find(e => e.kind === "primary_visual" && e.provenance.payloadId === payloadId)!.youtubePageComposite!;
    expect([composite.framing, composite.beyondPage]).toEqual([crop, "#FFFFFF"]);
    expect(youTubePageComposite(state, pageInput(payloadId, state))).not.toHaveProperty("beyondPage");
  });

  it("keeps encoded bars in a composite even when the project hides them", () => {
    const input = read(FIXTURES[0]);
    input.dependencies.authoringDefaults.hideEncodedBars = true;
    const { composed, payloadId } = withPage(input);
    expect(manifestOf(composed).events.find(e => e.kind === "primary_visual" && e.provenance.payloadId === payloadId)?.encodedBars)
      .toEqual({ mode: "keep", reason: "explicit_framing" });
  });

  it("refuses page input that no enabled placement uses", () => {
    const input = read(FIXTURES[0]);
    input.dependencies.youtubePages = [pageInput(clipPayload(input).payloadId, presentation())];
    expect(problems(input).length).toBeGreaterThan(0);
  });

  it("still plans the clip's media while the page picture is not ready", () => {
    const { composed } = withPage(read(FIXTURES[0]));
    const planned = resolveMediaRequirementsV2(composed.document, {
      timing: composed.dependencies.narrationTimingMaps, defaults: composed.dependencies.authoringDefaults,
      sourceDescriptors: composed.dependencies.occurrenceResolutions, frameRate: composed.dependencies.timeline.frameRate,
    });
    expect(planned.ok, JSON.stringify(planned)).toBe(true);
  });

  it("uses a writer's correction instead of the measurement", () => {
    const state = presentation({ player: { measured: rect(id(901)), correction: rect(id(901), 200, 600) } });
    const composite = youTubePageComposite(state, pageInput(id(1), state, { clip: { width: 1920, height: 1080 } }));
    expect(composite).toMatchObject({ player: { y: 200, height: 600, origin: "correction" } });
  });
});
