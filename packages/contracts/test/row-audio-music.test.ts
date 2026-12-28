import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileTimelineV2 } from "../src/compiler-core-v2.js";
import type { CompilerDependenciesV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "../src/generated/contracts-v2.js";
import { assignSoundLanes, availableMusicFrames, fitRowAudioFadeOutFrames, planAnchoredMusicFrames, planMusicSpanFrames, resolveMusicFadeOutFrames, type MusicRowBounds } from "../src/row-audio-music.js";

const rows: MusicRowBounds[] = [
  { id: "A", startFrame: 0, endFrame: 48, sectionId: "first", active: true },
  { id: "B", startFrame: 48, endFrame: 96, sectionId: "first", active: true },
  { id: "C", startFrame: 96, endFrame: 144, sectionId: "first", active: true },
];
const fps = { numerator: 24, denominator: 1 };

describe("explicit music fade-out", () => {
  it("converts physical durations and accepts the exact cue length and zero", () => {
    expect(resolveMusicFadeOutFrames(500, 96, fps)).toBe(12);
    expect(resolveMusicFadeOutFrames(3000, 72, fps)).toBe(72);
    expect(resolveMusicFadeOutFrames(0, 1, fps)).toBe(0);
    expect(resolveMusicFadeOutFrames(1, 1, fps)).toBe(1);
    const ntsc = { numerator: 24000, denominator: 1001 };
    expect(resolveMusicFadeOutFrames(1001, 24, ntsc)).toBe(24);
    expect(() => resolveMusicFadeOutFrames(1002, 24, ntsc)).toThrow(/longer than the cue/);
  });

  it("checks physical bounds exactly even with large integer products", () => {
    const max = Number.MAX_SAFE_INTEGER;
    expect(resolveMusicFadeOutFrames(max, max, { numerator: max, denominator: max })).toBe(9_007_199_254_741);
    expect(() => resolveMusicFadeOutFrames(max, 1, fps)).toThrow(/longer than the cue/);
    for (const invalid of [-1, 0.5, max + 1]) {
      expect(() => resolveMusicFadeOutFrames(invalid, 96, fps)).toThrow(/whole number/);
    }
  });
});

describe("music row-span frame placement", () => {
  it("covers three inclusive rows with an exclusive endpoint and fixed fades", () => {
    const result = planMusicSpanFrames(rows, "A", "C", 48000 * 8, 48000, fps);
    expect(result).toEqual({
      recordRange: { startFrame: 0, endFrame: 144 },
      sourceRange: { startFrame: 0, endFrame: 144 },
      requestedEndFrame: 144,
      shorterThanRows: false,
      fadeInFrames: 6,
      fadeOutFrames: 6,
    });
  });

  it("ends a short source early without extending or looping audio", () => {
    const result = planMusicSpanFrames(rows, "B", "C", 48000 * 3, 48000, fps);
    expect(result?.recordRange).toEqual({ startFrame: 48, endFrame: 120 });
    expect(result?.sourceRange).toEqual({ startFrame: 0, endFrame: 72 });
    expect(result?.requestedEndFrame).toBe(144);
    expect(result?.shorterThanRows).toBe(true);
  });

  it("floors fractional source frames rather than requesting unavailable samples", () => {
    const result = planMusicSpanFrames(rows, "A", "A", 1999, 48000, fps);
    expect(result).toBeNull();
    const fullFrame = planMusicSpanFrames(rows, "A", "A", 2000, 48000, fps);
    expect(fullFrame?.recordRange).toEqual({ startFrame: 0, endFrame: 1 });
    expect([fullFrame?.fadeInFrames, fullFrame?.fadeOutFrames]).toEqual([0, 0]);
    const twoFrames = planMusicSpanFrames(rows, "A", "A", 4000, 48000, fps);
    expect([twoFrames?.fadeInFrames, twoFrames?.fadeOutFrames]).toEqual([1, 1]);
  });

  it("rejects reversed, missing, duplicate, inactive, cross-section or broken row spans", () => {
    expect(() => planMusicSpanFrames(rows, "C", "A", 48000, 48000, fps)).toThrow(RangeError);
    expect(() => planMusicSpanFrames(rows, "absent", "C", 48000, 48000, fps)).toThrow(RangeError);
    expect(() => planMusicSpanFrames([...rows, rows[0]!], "A", "C", 48000, 48000, fps)).toThrow(RangeError);
    expect(() => planMusicSpanFrames([rows[0]!, { ...rows[1]!, active: false }], "A", "B", 48000, 48000, fps)).toThrow(RangeError);
    expect(() => planMusicSpanFrames([rows[0]!, { ...rows[1]!, sectionId: "other" }], "A", "B", 48000, 48000, fps)).toThrow(RangeError);
    expect(() => planMusicSpanFrames([rows[0]!, { ...rows[1]!, startFrame: 50 }], "A", "B", 48000, 48000, fps)).toThrow(RangeError);
  });

  it("rejects invalid clocks, sample counts and unsafe timeline bounds", () => {
    for (const bad of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => planMusicSpanFrames(rows, "A", "B", bad, 48000, fps)).toThrow(RangeError);
    }
    expect(() => planMusicSpanFrames(rows, "A", "B", 48000, 0, fps)).toThrow(RangeError);
    expect(() => planMusicSpanFrames(rows, "A", "B", 48000, 48000, { numerator: 24, denominator: 0 })).toThrow(RangeError);
    expect(() => planMusicSpanFrames(
      [{ id: "A", startFrame: Number.MAX_SAFE_INTEGER, endFrame: Number.MAX_SAFE_INTEGER + 1 }],
      "A", "A", 48000, 48000, fps,
    )).toThrow(RangeError);
  });
});

describe("#658 exact music source/timeline mapping at the standard rates", () => {
  const rates = [
    { label: "23.976", rate: { numerator: 24000, denominator: 1001 }, samplesPerFrame: 2002 },
    { label: "24", rate: { numerator: 24, denominator: 1 }, samplesPerFrame: 2000 },
    { label: "25", rate: { numerator: 25, denominator: 1 }, samplesPerFrame: 1920 },
    { label: "30", rate: { numerator: 30, denominator: 1 }, samplesPerFrame: 1600 },
  ] as const;

  it.each(rates)("counts whole $label fps frames from the 48 kHz sample clock", ({ rate, samplesPerFrame }) => {
    expect(availableMusicFrames(samplesPerFrame * 96, 48000, rate)).toBe(96);
    expect(availableMusicFrames(samplesPerFrame * 96 - 1, 48000, rate)).toBe(95);
    expect(availableMusicFrames(samplesPerFrame * 96 + samplesPerFrame - 1, 48000, rate)).toBe(96);
    expect(availableMusicFrames(48000 * 5, 48000, rate)).toBe(Math.floor((5 * rate.numerator) / rate.denominator));
  });

  it.each(rates)("keeps a nonzero source trim exact at $label fps", ({ rate, samplesPerFrame }) => {
    const sourceLength = availableMusicFrames(samplesPerFrame * 150, 48000, rate);
    expect(sourceLength).toBe(150);
    const plan = planAnchoredMusicFrames(24, 120, 12, undefined, sourceLength, 400);
    expect(plan.sourceRange).toEqual({ startFrame: 24, endFrame: 120 });
    expect(plan.recordRange).toEqual({ startFrame: 12, endFrame: 108 });
    expect(plan.requestedEndFrame).toBe(108);
    // Ending at the final whole source frame is allowed; one frame more is not.
    expect(planAnchoredMusicFrames(24, 150, 0, undefined, sourceLength, 400).sourceRange).toEqual({ startFrame: 24, endFrame: 150 });
    expect(() => planAnchoredMusicFrames(24, 151, 0, undefined, sourceLength, 400)).toThrow(/outside the source/);
  });

  it.each(rates)("refuses invalid or out-of-bounds music windows at $label fps", ({ rate, samplesPerFrame }) => {
    const sourceLength = availableMusicFrames(samplesPerFrame * 150, 48000, rate);
    expect(() => planAnchoredMusicFrames(120, 24, 0, undefined, sourceLength, 400)).toThrow(RangeError);
    expect(() => planAnchoredMusicFrames(24, 24, 0, undefined, sourceLength, 400)).toThrow(RangeError);
    expect(() => planAnchoredMusicFrames(-1, 24, 0, undefined, sourceLength, 400)).toThrow(RangeError);
    expect(() => planAnchoredMusicFrames(24, 120, -1, undefined, sourceLength, 400)).toThrow(/outside the built timeline/);
    expect(() => planAnchoredMusicFrames(24, 120, 330, undefined, sourceLength, 400)).toThrow(/outside the built timeline/);
    expect(() => planAnchoredMusicFrames(24, 120, undefined, undefined, sourceLength, 400)).toThrow(/exactly three/);
    expect(() => availableMusicFrames(samplesPerFrame * 96, 48000, { numerator: rate.numerator, denominator: 0 })).toThrow(RangeError);
    expect(() => availableMusicFrames(0, 48000, rate)).toThrow(RangeError);
    // A short cue still ends early and never loops: the row spans more than the source.
    const short = planMusicSpanFrames(
      [{ id: "A", startFrame: 0, endFrame: 200, sectionId: "s", active: true }],
      "A", "A", samplesPerFrame * 96 + 1, 48000, rate,
    );
    expect(short?.recordRange).toEqual({ startFrame: 0, endFrame: 96 });
    expect(short?.shorterThanRows).toBe(true);
  });
});

describe("#1194 overlapping sounds at compile time", () => {
  const id = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
  const digest = (value: string): string => `sha256:${createHash("sha256").update(value).digest("hex")}`;
  function fixture() {
    const blocks: VisualOnlyBlockV2[] = [30, 32, 34].map((n, i) => ({
      type: "visual_only", id: id(n), orderKey: `a${i}`, version: 1,
      payload: { kind: "visual", payloadId: id(n + 1), pictureKind: "intentional_placeholder",
        source: { kind: "intentional_placeholder", text: "Synthetic slate" }, audioPolicy: "mute", framingPolicy: "contain" },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    }));
    const doc: ScriptDocumentV2 = {
      schemaVersion: "script-document/v2", id: id(1), projectId: id(2), title: "Ordinary music beds",
      activeDraft: { blocks, supportingItems: [] }, ideaOutline: [], extras: [], liveHeadSequence: 0,
      liveStateVector: "", liveContentHash: `sha256:${"a".repeat(64)}`,
      rowAudioSpans: [0, 1].map((i) => ({ id: id(40 + i), startRowId: blocks[i]!.id, endRowId: blocks[i + 1]!.id,
        source: { mediaReferenceId: id(50 + i), artifactId: id(60 + i), artifactVersion: 1, contentHash: digest(`music ${i}`) },
        settings: { gainDb: -12 } })),
    };
    const deps = JSON.parse(readFileSync(new URL("../../../tests/data/authoring_v2/compiler-dependencies-v2.json", import.meta.url), "utf8")) as CompilerDependenciesV2;
    deps.narrationTimingMaps = [];
    deps.occurrenceResolutions = [];
    deps.preparedMedia = [];
    deps.document.textHash = digest("");
    deps.timeline.frameRate = fps;
    deps.tracks.push({ id: "placeholder", kind: "video", index: 2, name: "Placeholder" },
      { id: "presenter", kind: "video", index: 3, name: "Presenter" },
      { id: "markers", kind: "video", index: 4, name: "Markers" },
      { id: "music-a5", kind: "audio", index: 5, name: "A5 Music" });
    deps.roles.musicTrackId = "music-a5";
    deps.musicBindings = doc.rowAudioSpans!.map((span, i) => ({ spanId: span.id, source: structuredClone(span.source),
      displayFilename: `bed-${i}.wav`, status: "ready", sampleRate: 48000, channels: 1, durationSamples: 48000 * 16 }));
    return { doc, deps };
  }
  function compile(doc: ScriptDocumentV2, deps: CompilerDependenciesV2) {
    const result = compileTimelineV2(doc, deps);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    return result;
  }

  it("keeps the first of two overlapping sounds on its own track and adds one for the second", () => {
    const { doc, deps } = fixture();
    const result = compile(doc, deps);
    expect(result.manifest.events.filter((event) => event.kind === "music").map((event) => event.recordRange))
      .toEqual([{ startFrame: 0, endFrame: 192 }, { startFrame: 96, endFrame: 288 }]);
    expect(result.report.status).toBe("ready");
    expect(result.report.diagnostics).toEqual([]);
    expect(result.manifest.events.filter((event) => event.kind === "music").map((event) => event.trackId))
      .toEqual(["music-a5", "sound-a6"]);
    expect(result.manifest.tracks).toEqual([...deps.tracks, { id: "sound-a6", kind: "audio", index: 6, name: "A6 Sound" }]);
    expect(result.manifest.roles).toEqual(deps.roles);
    doc.rowAudioSpans!.reverse();
    deps.musicBindings!.reverse();
    expect(compile(doc, deps).manifest.events).toEqual(result.manifest.events);
  });

  function crowd(count: number) {
    const { doc, deps } = fixture();
    const [span] = doc.rowAudioSpans!;
    const [binding] = deps.musicBindings!;
    doc.rowAudioSpans = Array.from({ length: count }, (_, i) => ({ ...structuredClone(span!), id: id(140 + i) }));
    deps.musicBindings = doc.rowAudioSpans.map(({ id: spanId }, i) => ({ ...structuredClone(binding!), spanId, displayFilename: `sound-${i}.wav` }));
    return { doc, deps };
  }

  it("builds four sounds at once and refuses only the fifth, without naming a type", () => {
    const four = crowd(4);
    const built = compile(four.doc, four.deps);
    expect(built.report.status).toBe("ready");
    expect(built.manifest.events.filter((event) => event.kind === "music").map((event) => event.trackId).sort())
      .toEqual(["music-a5", "sound-a6", "sound-a7", "sound-a8"]);
    const five = crowd(5);
    const refused = compile(five.doc, five.deps);
    expect(refused.report.status).toBe("blocked");
    expect(refused.manifest.events.filter((event) => event.kind === "music")).toHaveLength(4);
    const problems = refused.report.diagnostics.filter((item) => item.severity === "blocking");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ code: "MUSIC_SPAN_INVALID", entity: { id: id(144) } });
    expect(problems[0]!.message).toBe("More than 4 sounds play at once at timeline frame 0, so sound-4.wav has no free track. Move, trim or remove one of the sounds there.");
    expect(problems[0]!.message).not.toMatch(/music|ambience|effect|speech|dialogue/i);
  });

  it("never uses a track that another part of the build already holds", () => {
    const { doc, deps } = fixture();
    deps.tracks.push({ id: "guide", kind: "audio", index: 6, name: "Guide" });
    expect(compile(doc, deps).manifest.events.filter((event) => event.kind === "music").map((event) => event.trackId))
      .toEqual(["music-a5", "sound-a7"]);
  });

  it("keeps every sound on its own track when that track is free, and touching ranges share one", () => {
    const lanes = [5, 6, 7, 8];
    const sound = (home: number, startFrame: number, endFrame: number) => ({ home, startFrame, endFrame });
    expect(assignSoundLanes([sound(8, 0, 10), sound(5, 0, 10), sound(7, 5, 9), sound(5, 10, 20), sound(8, 10, 12)], lanes)).toEqual([8, 5, 7, 5, 8]);
    expect(assignSoundLanes([sound(5, 0, 10), sound(5, 2, 4), sound(6, 3, 8), sound(5, 4, 6)], lanes)).toEqual([5, 6, 7, 6]);
    expect(assignSoundLanes(Array.from({ length: 5 }, () => sound(7, 0, 10)), lanes)).toEqual([7, 5, 6, 8, null]);
  });

  it("keeps touching A and B–C beds ready", () => {
    const { doc, deps } = fixture();
    doc.rowAudioSpans![0]!.endRowId = doc.activeDraft.blocks[0]!.id;
    const result = compile(doc, deps);
    expect(result.report.status).toBe("ready");
    expect(result.manifest.events.filter((event) => event.kind === "music").map((event) => event.recordRange))
      .toEqual([{ startFrame: 0, endFrame: 96 }, { startFrame: 96, endFrame: 288 }]);
    expect(result.report.diagnostics).toEqual([]);
  });

  it("uses actual emitted intervals when a short source ends before the next bed", () => {
    const { doc, deps } = fixture();
    const binding = deps.musicBindings![0]!;
    if (binding.status !== "ready") throw new Error("Fixture requires a ready binding");
    binding.durationSamples = 48000 * 3;
    const result = compile(doc, deps);
    expect(result.report.status).toBe("ready");
    expect(result.manifest.events.filter((event) => event.kind === "music").map((event) => event.recordRange))
      .toEqual([{ startFrame: 0, endFrame: 72 }, { startFrame: 96, endFrame: 288 }]);
    expect(result.report.diagnostics.map((item) => item.code)).toEqual(["MUSIC_SOURCE_SHORTER"]);
  });
});

describe("fades Resolve can hold", () => {
  it("leaves one frame between the two fades of a short cue", () => {
    expect(fitRowAudioFadeOutFrames(12, 12, 24)).toBe(11);
    expect(fitRowAudioFadeOutFrames(18, 18, 36)).toBe(17);
    expect(fitRowAudioFadeOutFrames(0, 24, 24)).toBe(23);
    expect(fitRowAudioFadeOutFrames(0, 0, 1)).toBe(0);
    expect(fitRowAudioFadeOutFrames(1, 0, 2)).toBe(0);
  });

  it("changes nothing when the fades already fit", () => {
    expect(fitRowAudioFadeOutFrames(12, 12, 168)).toBe(12);
    expect(fitRowAudioFadeOutFrames(12, 11, 24)).toBe(11);
  });
});
