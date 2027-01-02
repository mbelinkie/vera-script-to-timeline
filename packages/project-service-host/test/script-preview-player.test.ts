import { expect, it, vi } from "vitest";
import { buildPreviewPlanV2, type PreviewPlanV2 } from "@vera/contracts/preview-plan-v2";
import { effectiveSettings } from "@vera/project-documents";
import { paintPreviewArticleAt, pictureZoomAt, previewSegments, previewSoundEnd, previewSounds, readWavHead, readWavSamples, samePlace, soundLevels } from "../browser/next/script-preview-player.js";
import { presentationPreviewPlan } from "../src/preview-authoring.js";
import { generateScript } from "./preview-player-fixture.js";

const script = generateScript(75), { plan } = script;
const rate = plan.frameRate.numerator / plan.frameRate.denominator;
const without = (...rows: number[]): PreviewPlanV2 => buildPreviewPlanV2({ ...script.input, document: { ...script.document,
  activeDraft: { ...script.document.activeDraft, blocks: script.document.activeDraft.blocks.filter((_, index) => !rows.includes(index)) } } });

it("turns every moment of the plan into one picture, with a named card for anything missing", () => {
  const segments = previewSegments(plan);
  expect(segments[0]!.start).toBe(0);
  segments.forEach((segment, index) => { if (index) expect(segment.start).toBe(segments[index - 1]!.end); });
  expect(segments.at(-1)!.end).toBeCloseTo(plan.durationFrames / rate, 6);
  expect(new Set(segments.map(segment => segment.kind))).toEqual(new Set(["video", "image", "on_camera", "card"]));
  expect(segments.find(segment => segment.kind === "card")!.text).toBe("Need to find: Harbor at dawn 6");
  // A main clip returning from its cutaway resumes where it would have been.
  const main = plan.pictures.find(picture => picture.name === "Clip 2")!;
  const [before, after] = segments.filter(segment => segment.picture === main);
  expect(after!.inPoint! + after!.offset!).toBeCloseTo(36 / rate + after!.start - before!.start, 6);
});

it("zooms a still evenly in Resolve's own scale from its first frame to its last, and holds one without a zoom", () => {
  const still = plan.pictures.find(picture => picture.name === "Photo 0")!;
  const picture = { ...still, startFrame: 100, endFrame: 201, zoom: { start: { focusX: .5, focusY: .5, scale: 1.05 }, end: { focusX: .6, focusY: .4, scale: 1.2 } } };
  expect(pictureZoomAt(picture, 100)!.scale).toBeCloseTo(1.05, 9);
  expect(pictureZoomAt(picture, 200)).toEqual({ focusX: expect.closeTo(.6, 9) as number, focusY: expect.closeTo(.4, 9) as number, scale: expect.closeTo(1.2, 9) as number });
  expect(1 / pictureZoomAt(picture, 150)!.scale).toBeCloseTo((1 / 1.05 + 1 / 1.2) / 2, 9);
  expect(pictureZoomAt(picture, 90)!.scale).toBeCloseTo(1.05, 9);
  expect(pictureZoomAt(picture, 250)!.scale).toBeCloseTo(1.2, 9);
  expect(pictureZoomAt({ ...picture, endFrame: 101 }, 100)).toEqual(picture.zoom.start);
  expect(pictureZoomAt(still, 100)).toBeNull();
});

it("uses the saved project zoom in the presentation preview plan", async () => {
  const motion = { mode: "native_dynamic_zoom" as const, start: { focusX: .5, focusY: .5, scale: 1.05 }, end: { focusX: .58, focusY: .56, scale: 1.2 }, easing: "linear" as const };
  const photo = (result: PreviewPlanV2) => result.pictures.find(picture => picture.name === "Photo 0")!;
  const effective = effectiveSettings(null);
  expect(photo(await presentationPreviewPlan(script.document, { imageMotionDefault: motion }, effective)).zoom).toEqual({ start: motion.start, end: motion.end });
  expect(photo(await presentationPreviewPlan(script.document, { imageMotionDefault: { mode: "none" } }, effective)).zoom).toBeUndefined();
});

it("keeps one picture up across a row boundary, and names a clip that has run out", () => {
  const clip = plan.pictures.find(picture => picture.name === "Clip 0")!, row = plan.rows[0]!.rowId;
  const shots: PreviewPlanV2["shots"] = [{ pictureId: clip.id, rowId: row, startFrame: 0, endFrame: 48, pictureOffsetFrames: 0, continuesPrevious: false },
    { pictureId: "next", rowId: row, startFrame: 48, endFrame: 96, pictureOffsetFrames: 0, continuesPrevious: true }];
  const joined = previewSegments({ ...plan, pictures: [clip, { ...clip, id: "next", runsOutAtFrame: 72 }], shots });
  expect(joined.map(item => [item.kind, Math.round(item.start * rate), Math.round(item.end * rate)])).toEqual([["video", 0, 72], ["card", 72, 96]]);
  expect(joined[1]!.text).toBe("Clip ends here: Clip 0");
});

it("plays narration and clip sound only, with quiet clips turned down and nothing after a clip runs out", () => {
  const sounds = previewSounds(plan);
  expect(sounds.filter(item => item.sound.kind === "narration")).toHaveLength(plan.rows.filter(row => row.voice === "generated").length);
  expect(sounds.find(item => item.sound.name === "Clip 2")!.gain).toBeCloseTo(0.1259, 4);
  const clip = sounds.find(item => item.sound.kind === "clip" && item.gain === 1)!;
  expect(clip.inPoint).toBeCloseTo(48 / rate, 6);
  const cut = previewSounds({ ...plan, pictures: plan.pictures.map(picture => picture === clip.picture ? { ...picture, runsOutAtFrame: picture.startFrame + 24 } : picture) });
  expect(cut.find(item => item.sound === clip.sound)!.end - clip.start).toBeCloseTo(24 / rate, 6);
  const music = { ...clip.sound, kind: "music" } as unknown as PreviewPlanV2["sounds"][number];
  expect(previewSounds({ ...plan, sounds: [music, { ...clip.sound, status: "offline" }] })).toEqual([]);
});

it("finds the same place in a replaced plan", () => {
  const row = plan.rows[3]!, seconds = row.startFrame / rate + 2;
  const shorter = without(0);
  expect(samePlace(plan, shorter, seconds, row.rowId)).toEqual({ seconds: shorter.rows[2]!.startFrame / rate + 2, rowId: row.rowId });
  // The row itself is gone: the next one left. The last rows are gone: the end of the last one left.
  expect(samePlace(plan, without(3), seconds, row.rowId)).toEqual({ seconds: without(3).rows[3]!.startFrame / rate, rowId: plan.rows[4]!.rowId });
  const cut = without(...plan.rows.map((_, index) => index).filter(index => index >= 3));
  expect(samePlace(plan, cut, seconds, row.rowId)).toEqual({ seconds: cut.durationFrames / rate, rowId: plan.rows[2]!.rowId });
  expect(samePlace(plan, { ...plan, rows: [] }, seconds, row.rowId)).toEqual({ seconds: 0, rowId: null });
});

it("reads PCM WAV files and declines the rest", () => {
  const file = (bits: number, code: number, samples: number[], extra = 0): ArrayBuffer => {
    const width = bits / 8, view = new DataView(new ArrayBuffer(44 + extra + samples.length * width));
    const text = (at: number, value: string) => { [...value].forEach((letter, index) => { view.setUint8(at + index, letter.charCodeAt(0)); }); };
    text(0, "RIFF"); text(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, code, true); view.setUint16(22, 2, true); view.setUint32(24, 48000, true); view.setUint16(32, width * 2, true); view.setUint16(34, bits, true);
    if (extra) { text(36, "LIST"); view.setUint32(40, extra - 8, true); }
    text(36 + extra, "data"); view.setUint32(40 + extra, samples.length * width, true);
    samples.forEach((sample, index) => {
      const at = 44 + extra + index * width;
      if (code === 3) view.setFloat32(at, sample, true);
      else if (bits === 16) view.setInt16(at, sample * 0x8000, true);
      else if (bits === 32) view.setInt32(at, sample * 0x80000000, true);
      else if (bits === 24) { view.setUint16(at, sample * 0x800000 & 0xffff, true); view.setInt8(at + 2, sample * 0x800000 >> 16); }
    });
    return view.buffer;
  };
  for (const [bits, code] of [[16, 1], [24, 1], [32, 1], [32, 3]] as const) {
    const bytes = file(bits, code, [0.5, -0.25, -0.75, 0.125], 34), head = readWavHead(bytes)!;
    expect(head).toMatchObject({ channels: 2, sampleRate: 48000, bits, dataAt: 78 });
    expect(readWavSamples(bytes.slice(head.dataAt), head).map(channel => [...channel])).toEqual([[0.5, -0.75], [-0.25, 0.125]]);
  }
  expect(readWavHead(file(8, 1, [0]))).toBeNull();
  expect(readWavHead(new ArrayBuffer(100))).toBeNull();
});

it("schedules one full-gain standalone source sound between narration rows, without duplication", () => {
  const block = script.document.activeDraft.blocks.find(row => row.type === "visual_only")!;
  const row = plan.rows.find(item => item.rowId === block.id)!;
  const sounds = previewSounds(plan).filter(item => item.sound.kind === "clip" && item.sound.rowId === row.rowId);
  expect(sounds).toHaveLength(1);
  expect(sounds[0]).toMatchObject({ gain: 1, start: row.startFrame / rate, end: row.endFrame / rate });
  expect(sounds[0]!.inPoint).toBeCloseTo(48 / rate, 6);
  expect(previewSegments(plan).filter(item => item.picture?.rowId === row.rowId && item.kind === "video")).toHaveLength(1);
});

it("paints a saved article on the displayed programme frame, with the same easing and fades on every seek", () => {
  const still = plan.pictures.find(picture => picture.name === "Photo 0")!;
  const picture: PreviewPlanV2["pictures"][number] = { ...still, startFrame: 100, endFrame: 200,
    article: { pin: { captureId: "capture", captureVersion: "revision", rasterDigest: "sha256:" + "a".repeat(64) },
      raster: { width: 1280, height: 4800 }, recordRange: { startFrame: 100, endFrame: 200 }, frameRate: { numerator: 25, denominator: 1 },
      input: { page: { width: 1280, height: 4800 }, use: { startSeconds: 0, endSeconds: 4 },
        frames: [{ id: "wide", crop: { x: 0, y: 0, width: 1280 }, outgoing: "ease", hold: { startSeconds: 0, endSeconds: 1 } },
          { id: "tight", crop: { x: 100, y: 400, width: 640 }, outgoing: "ease", hold: { startSeconds: 3, endSeconds: 4 } }],
        groups: [{ id: "highlight", boxes: [{ id: "box", x: 100, y: 400, width: 120, height: 30 }], onSeconds: 1, offSeconds: 3, fadeInSeconds: .3, fadeOutSeconds: .3 }] } } };
  const drawImage = vi.fn(), fillRect = vi.fn(), rect = vi.fn();
  const ctx = { canvas: { width: 960, height: 540 }, drawImage, fillRect, rect, save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), clip: vi.fn() } as unknown as CanvasRenderingContext2D;
  const image = { naturalWidth: 1280, naturalHeight: 4800 } as HTMLImageElement;
  expect(paintPreviewArticleAt(ctx, image, picture, 100)).toBe(true);
  expect(drawImage).toHaveBeenLastCalledWith(image, -0, -0, 960, 3600);
  expect(rect).not.toHaveBeenCalled();
  expect(paintPreviewArticleAt(ctx, image, picture, 150)).toBe(true);
  expect(drawImage).toHaveBeenLastCalledWith(image, -50, -200, 1280, 4800);
  expect(rect).toHaveBeenCalledTimes(1);
  const midpoint = drawImage.mock.lastCall;
  expect(paintPreviewArticleAt(ctx, image, picture, 190)).toBe(true);
  expect(drawImage).toHaveBeenLastCalledWith(image, -150, -600, 1920, 7200);
  expect(rect).toHaveBeenCalledTimes(1);
  expect(paintPreviewArticleAt(ctx, image, picture, 150)).toBe(true);
  expect(drawImage.mock.lastCall).toEqual(midpoint);
  expect(paintPreviewArticleAt(ctx, image, picture, 200)).toBe(false);
  expect(paintPreviewArticleAt(ctx, { naturalWidth: 640, naturalHeight: 2400 } as HTMLImageElement, picture, 150)).toBe(false);
});

it("uses exact source seconds for a 96-frame 24fps Full clip on a 23.976 timeline", () => {
  const item = plan.sounds.find(sound => sound.kind === "clip" && sound.level === "full")!;
  if (item.kind !== "clip") throw Error("Expected clip");
  const picture = plan.pictures.find(p => p.id === item.pictureId)!;
  const next = { ...plan, frameRate: { numerator: 24000, denominator: 1001 },
    pictures: [{ ...picture, startFrame: 0, endFrame: 96, clip: { sourceInFrame: 0, sourceOutFrame: 96, frameRate: { numerator: 24, denominator: 1 } } }],
    sounds: [{ ...item, startFrame: 0, endFrame: 96 }] };
  const [sound] = previewSounds(next);
  expect(sound).toMatchObject({ start: 0, end: 4, inPoint: 0 });
  expect(previewSounds({ ...next, pictures: [{ ...next.pictures[0]!, clip: { sourceInFrame: 48, sourceOutFrame: 96, frameRate: { numerator: 24, denominator: 1 } } }] })[0])
    .toMatchObject({ start: 0, end: 2, inPoint: 2 });
});

it("uses the verified source clock rather than the rounded 4167ms receipt for 100 frames", () => {
  const sound = plan.sounds.find(item => item.kind === "clip" && item.level === "full")!;
  if (sound.kind !== "clip") throw Error("Expected clip");
  const rate = 24000 / 1001;
  const picture = { ...plan.pictures.find(item => item.id === sound.pictureId)!,
    clip: { sourceInFrame: 0, sourceOutFrame: 100, frameRate: { numerator: 100000, denominator: 4167 } } };
  const range = { ...sound, startFrame: 0, endFrame: 100 };
  expect(previewSoundEnd(range, picture, rate) * 48000).toBeCloseTo(200016, 5);
  expect(previewSoundEnd(range, picture, rate, { numerator: 24, denominator: 1 }) * 48000).toBeCloseTo(200000, 5);
  // The verified clock cannot extend beyond the planned cut, or change the picture boundary.
  expect(previewSoundEnd({ ...range, endFrame: 80 }, picture, rate, { numerator: 24, denominator: 1 })).toBe(80 / rate);
  expect(previewSoundEnd(range, { ...picture, clip: { ...picture.clip, sourceInFrame: 20 } }, rate,
    { numerator: 24, denominator: 1 }) * 48000).toBeCloseTo(160000, 5);
});

it("plays music and other sound across rows at its planned time, level and fades", () => {
  const cue = { id: "cue", rowId: plan.rows[1]!.rowId, endRowId: plan.rows[1]!.rowId, startFrame: 240, endFrame: 480, timing: "measured", name: "Music: Theme", status: "unchecked", card: null,
    kind: "music", source: { artifactId: "wav" }, sourceRange: { startFrame: 48, endFrame: 288 }, gainDb: -12, fadeInFrames: 24, fadeOutFrames: 48 } as PreviewPlanV2["sounds"][number];
  const sounds = (["music", "ambience", "effects", "dialogue"] as const).map(kind => ({ ...cue, kind, id: kind }) as typeof cue);
  const items = previewSounds({ ...plan, sounds });
  expect(items.map(item => item.sound.kind)).toEqual(["music", "ambience", "effects", "dialogue"]);
  const [music] = items;
  expect(music).toMatchObject({ start: 240 / rate, end: 480 / rate, inPoint: 48 / rate, picture: null });
  expect(music!.gain).toBeCloseTo(0.2512, 4);
  const levels = soundLevels(music!, music!.start, music!.end);
  expect(levels.map(item => Math.round(item.at * rate))).toEqual([240, 264, 432, 480]);
  [0, music!.gain, music!.gain, 0].forEach((level, index) => { expect(levels[index]!.level).toBeCloseTo(level, 6); });
  // Joining halfway through a fade starts at the level it has reached; the middle holds steady.
  expect(soundLevels(music!, 252 / rate, 300 / rate)[0]!.level).toBeCloseTo(music!.gain / 2, 6);
  expect(soundLevels(music!, 300 / rate, 400 / rate).map(item => item.level)).toEqual([music!.gain, music!.gain]);
  expect(previewSounds({ ...plan, sounds: [{ ...cue, status: "missing" }] })).toEqual([]);
});
