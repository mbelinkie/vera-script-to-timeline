import os from "node:os";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { buildPreviewPlanV2, type PreviewPlanInputV2, type PreviewPlanV2 } from "@vera/contracts/preview-plan-v2";
import type { NarrationBlockV2 } from "@vera/contracts/v2";
import type { createPreviewPlayer, PreviewPlayer, PreviewPlayerState } from "../browser/next/script-preview-player.js";
import { expectations, generateMedia, generateScript, servePreview } from "./preview-player-fixture.js";

interface SoundEvent { type: "on" | "off" | "word"; time: number }
interface Page_ { preview: { player: PreviewPlayer; log: { sound: SoundEvent[]; states: PreviewPlayerState[]; frame: number | null }; context: AudioContext; visibleName: () => string; heardAt: (at: number) => number;
  peak: () => number; barcode: () => { frame: number; clip: number }; createPreviewPlayer: typeof createPreviewPlayer } }

const script = generateScript(75), { plan } = script, expected = expectations(script);
const rate = plan.frameRate.numerator / plan.frameRate.denominator;
const seconds = (frame: number) => frame / rate;
const row = (index: number) => plan.rows[index]!;
const clipFile = (number: number) => `${script.clips[number]!.id}.mp4`;
let browser: Browser, server: Awaited<ReturnType<typeof servePreview>>, page: Page;

beforeAll(async () => {
  server = await servePreview(script, await generateMedia(script, path.join(os.tmpdir(), "vera-preview-player-media")));
  // The browser's normal rule for people: no sound before a press.
  browser = await chromium.launch({ args: ["--autoplay-policy=document-user-activation-required"] });
}, 180_000);
afterAll(async () => { await browser?.close(); await server?.close(); });
afterEach(async () => { await page?.close(); });

const errors: string[] = [];
async function open(prepare?: (page: Page) => Promise<unknown>, query = "", first: Promise<unknown> = Promise.resolve()): Promise<void> {
  errors.length = 0;
  page = await browser.newPage({ viewport: { width: 1100, height: 680 } });
  page.on("pageerror", error => { errors.push(error.message); });
  await prepare?.(page);
  await page.goto(server.url + query);
  await first;
  await page.waitForSelector("body[data-ready]");
}
const state = () => page.evaluate(() => (window as unknown as Page_).preview.player.state());
const visibleName = () => page.evaluate(() => (window as unknown as Page_).preview.visibleName());
const play = (options?: Parameters<PreviewPlayer["play"]>[0]) => page.evaluate(value => (window as unknown as Page_).preview.player.play(value), options);
const load = (next: PreviewPlanV2) => page.evaluate(value => { (window as unknown as Page_).preview.player.load(value); }, next);
const sound = () => page.evaluate(() => ({ events: (window as unknown as Page_).preview.log.sound, peak: (window as unknown as Page_).preview.peak() }));
const words = (events: SoundEvent[]) => events.filter(event => event.type === "word").map(event => event.time);
/**
 * Words as heard, against the plan: none missing, none extra, each exactly as far from the first as planned. Returns the
 * audio clock's time for script time zero, so pictures can be checked against the sound and not against the player.
 */
function expectUnbroken(all: number[], from: number): number {
  // Playback from the middle of a word is heard as a word too, but not at a planned time.
  const heard = all.slice(expected.words.some(time => time < from - 1e-6 && from < time + 0.25) ? 1 : 0);
  const planned = expected.words.filter(time => time > from - 1e-6);
  expect(heard.length).toBeGreaterThan(1);
  heard.forEach((time, index) => { expect(time - heard[0]!).toBeCloseTo(planned[index]! - planned[0]!, 3); });
  return heard[0]! - planned[0]!;
}
const rebuilt = (change: Partial<PreviewPlanInputV2>) => buildPreviewPlanV2({ ...script.input, ...change });
const blocks = script.document.activeDraft.blocks;
const withoutRow = (index: number) => rebuilt({ document: { ...script.document, activeDraft: { ...script.document.activeDraft, blocks: blocks.filter((_, at) => at !== index) } } });

it("shows the exact frame when paused, on both sides of a cut", async () => {
  await open();
  const cut = expected.shots.find(shot => shot.file === clipFile(1))!, at = Math.round(cut.start * rate);
  for (const [frame, file, source] of [[30, clipFile(0), 30], [at, clipFile(1), 60], [at + 37, clipFile(1), 97], [at - 1, expected.shots[1]!.file, null], [6, clipFile(0), 6], [8, clipFile(0), 8], [7, clipFile(0), 7]] as const) {
    await page.evaluate(to => (window as unknown as Page_).preview.player.seek(to), frame);
    await expect.poll(visibleName).toBe(file);
    if (source !== null) await expect.poll(() => page.evaluate(() => (window as unknown as Page_).preview.barcode().frame)).toBe(source);
  }
  expect(await state()).toMatchObject({ status: "paused", frame: 7, rowId: row(0).rowId, card: null });
  // A pause can land anywhere inside a frame, even its last instant. The picture is still the frame it reports.
  for (const at of [30.985, 41.5, 52.999]) {
    await page.evaluate(to => (window as unknown as Page_).preview.player.seek(to), at);
    expect((await state()).frame).toBe(Math.floor(at));
    await expect.poll(() => page.evaluate(() => (window as unknown as Page_).preview.barcode().frame)).toBe(Math.floor(at));
  }
}, 60_000);

it("plays through cuts with the frame on screen matching the words being heard", async () => {
  await open();
  // Row 6 is four quick clips. Start two seconds before its second cut.
  const second = expected.shots.find(shot => shot.file === clipFile(6))!, from = Math.round((second.start - 2) * rate);
  expect(await play({ from })).toBe("playing");
  // Watch by script time, not by a number of samples, so every machine sees the same three clips and two cuts.
  const until = expected.shots.find(shot => shot.file === clipFile(7))!.end - 0.4;
  const seen = await page.evaluate(async until => {
    const { preview } = window as unknown as Page_, samples: { heard: number; name: string; clip: number; frame: number }[] = [];
    while (preview.player.state().status === "playing" && preview.player.state().seconds < until) {
      await new Promise(resolve => { requestAnimationFrame(resolve); });
      samples.push({ heard: preview.heardAt(performance.now()), name: preview.visibleName(), ...preview.barcode() });
      await new Promise(resolve => { setTimeout(resolve, 80); });
    }
    return samples;
  }, until);
  const { events, peak } = await sound(), start = seconds(from), zero = expectUnbroken(words(events), start);
  const files = new Set<string>();
  for (const sample of seen) {
    const now = sample.heard - zero, shot = expected.shots.findLast(item => item.start <= now + 0.001)!;
    // Within a frame or two of a cut either side is right.
    if (expected.shots.some(item => Math.abs(item.start - now) < 0.06) || now < start + 0.1) continue;
    files.add(sample.name);
    expect(sample.name).toBe(shot.file);
    expect(clipFile(sample.clip)).toBe(shot.file);
    expect(Math.abs(sample.frame / rate - (shot.source + now - shot.start))).toBeLessThan(0.1);
  }
  expect([...files]).toEqual([clipFile(5), clipFile(6), clipFile(7)]);
  expect(peak).toBeLessThan(0.55);
  expect(errors).toEqual([]);
}, 60_000);

it("shows the same zoom and blur at a frame whether it is played to or scrubbed to", async () => {
  await open();
  const photo = plan.pictures.find(picture => picture.name === "Photo 0")!, from = photo.startFrame + 24, to = from + 60;
  const quote: PreviewPlanV2["graphics"][number] = { id: "played-backdrop", rowId: photo.rowId, timing: "measured",
    startFrame: from, endFrame: to, name: "Quote", status: "available", card: null, kind: "quote_box", quote: "A quote",
    speaker: "", speakerTitle: "", citation: "", italicSpan: null, backgroundEffect: { enabled: true, blur: .015, darken: .4 } };
  const zoom = { start: { focusX: .5, focusY: .5, scale: 1.05 }, end: { focusX: .58, focusY: .56, scale: 1.2 } };
  await load({ ...plan, graphics: [quote], pictures: plan.pictures.map(picture => picture === photo ? { ...picture, zoom } : picture) });
  expect(await play({ from: from - 12 })).toBe("playing");
  type Look = { frame: number; name: string; filter: string; transform: string };
  const played = await page.evaluate(async until => {
    const { preview } = window as unknown as Page_, looks: Look[] = [];
    const image = () => [...document.querySelectorAll<HTMLElement>(".script-preview-stage img")].find(item => item.style.zIndex === "1");
    while (preview.player.state().status === "playing" && preview.log.frame! < until) {
      await new Promise(resolve => { requestAnimationFrame(resolve); });
      // The frame and its styles are set in one pass, so they belong together.
      looks.push({ frame: preview.log.frame!, name: preview.visibleName(), filter: getComputedStyle(document.querySelector(".script-preview-backdrop")!).backdropFilter, transform: image()?.style.transform ?? "" });
    }
    preview.player.pause();
    return looks;
  }, to + 6);
  const byFrame = new Map(played.filter(look => look.name.endsWith(".jpg")).map(look => [look.frame, look]));
  const within = (start: number, end: number) => [...byFrame.keys()].filter(frame => frame >= start && frame < end).length;
  // On its way on, held, on its way off, and clear again.
  for (const [start, end] of [[from + 3, from + 14], [from + 14, to - 9], [to - 9, to - 1], [to, to + 6]] as const) expect(within(start, end), `${start}-${end}`).toBeGreaterThan(0);
  const scrubbed: Look[] = [];
  for (const frame of byFrame.keys()) {
    scrubbed.push(await page.evaluate(async at => {
      const { preview } = window as unknown as Page_;
      await preview.player.seek(at);
      const image = [...document.querySelectorAll<HTMLElement>(".script-preview-stage img")].find(item => item.style.zIndex === "1");
      return { frame: preview.log.frame!, name: preview.visibleName(), filter: getComputedStyle(document.querySelector(".script-preview-backdrop")!).backdropFilter, transform: image?.style.transform ?? "" };
    }, frame));
  }
  expect(scrubbed).toEqual([...byFrame.values()]);
  // The zoom goes on through the effect: every later frame is larger, with no jump or restart.
  const sizes = [...byFrame.values()].map(look => Number(/scale\(([\d.]+)\)/u.exec(look.transform)?.[1]));
  sizes.forEach((size, index) => { if (index) expect(size).toBeGreaterThan(sizes[index - 1]!); });
  expect(sizes[0]).toBeGreaterThan(1.05);
  expect(sizes.at(-1)).toBeLessThan(1.2);
  // The measured Build route centers the requested source-normalized focus.
  // Check the actual rendered DOM geometry, not merely the transform string.
  const frame = photo.endFrame - 1;
  await page.evaluate(at => (window as unknown as Page_).preview.player.seek(at), frame);
  await expect.poll(visibleName).toBe(`${photo.mediaReferenceId}.jpg`);
  const projected = await page.evaluate(({ focusX, focusY }) => {
    const image = [...document.querySelectorAll<HTMLImageElement>(".script-preview-stage img")].find(item => item.style.zIndex === "1")!;
    const stage = document.querySelector(".script-preview-stage")!.getBoundingClientRect();
    const bounds = image.getBoundingClientRect();
    const fit = image.style.objectFit === "cover" ? Math.max : Math.min;
    const multiplier = fit(bounds.width / image.naturalWidth, bounds.height / image.naturalHeight);
    return {
      x: bounds.left + bounds.width / 2 + (focusX - .5) * image.naturalWidth * multiplier - stage.left - stage.width / 2,
      y: bounds.top + bounds.height / 2 + (focusY - .5) * image.naturalHeight * multiplier - stage.top - stage.height / 2,
      scale: bounds.width / image.clientWidth,
    };
  }, zoom.end);
  expect(Math.abs(projected.x)).toBeLessThan(.5);
  expect(Math.abs(projected.y)).toBeLessThan(.5);
  expect(projected.scale).toBeCloseTo(zoom.end.scale, 3);
  expect(errors).toEqual([]);
}, 60_000);

it("plays and scrubs the same article camera and highlights under the quote backdrop", async () => {
  await open();
  const photo = plan.pictures.find(picture => picture.name === "Photo 0")!;
  const start = photo.startFrame, end = photo.endFrame, duration = seconds(end - start);
  const article: NonNullable<PreviewPlanV2["pictures"][number]["article"]> = {
    pin: { captureId: "article", captureVersion: "1", rasterDigest: "sha256:" + "a".repeat(64) },
    raster: { width: 1920, height: 1080 }, recordRange: { startFrame: start, endFrame: end }, frameRate: plan.frameRate,
    input: { page: { width: 1280, height: 720 }, use: { startSeconds: 0, endSeconds: duration },
      frames: [{ id: "wide", hold: { startSeconds: 0, endSeconds: .4 }, crop: { x: 0, y: 0, width: 1280 }, outgoing: "ease" },
        { id: "tight", hold: { startSeconds: 2.5, endSeconds: duration }, crop: { x: 160, y: 100, width: 640 }, outgoing: "cut" }],
      groups: [{ id: "highlight", onSeconds: .6, offSeconds: 1.8, fadeInSeconds: .2, fadeOutSeconds: .2,
        boxes: [{ id: "line", x: 240, y: 160, width: 250, height: 80 }] }] },
  };
  const quote: PreviewPlanV2["graphics"][number] = { id: "article-backdrop", rowId: photo.rowId, timing: "measured",
    startFrame: start + 24, endFrame: start + 60, name: "Quote", status: "available", card: null, kind: "quote_box", quote: "A quote",
    speaker: "", speakerTitle: "", citation: "", italicSpan: null, backgroundEffect: { enabled: true, blur: .015, darken: .4 } };
  await load({ ...plan, graphics: [quote], pictures: plan.pictures.map(picture => picture === photo ? { ...picture, article } : picture) });
  const canvas = page.locator("canvas.script-preview-article");
  await page.evaluate(at => (window as unknown as Page_).preview.player.seek(at), start + 1);
  await expect.poll(() => canvas.isVisible()).toBe(true);
  const wide = await canvas.evaluate(node => (node as HTMLCanvasElement).toDataURL());
  expect(await play({ from: start + 2 })).toBe("playing");
  const played = await page.evaluate(async ({ start, end }) => {
    const { preview } = window as unknown as Page_;
    const canvas = document.querySelector<HTMLCanvasElement>("canvas.script-preview-article")!;
    const seen: { frame: number; pixels: number[]; filter: string }[] = [];
    while (preview.player.state().status === "playing" && preview.log.frame! < end - 2) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const frame = preview.log.frame!;
      if (frame < start || frame >= end || canvas.style.display === "none" || seen.some(sample => sample.frame === frame)) continue;
      const ctx = canvas.getContext("2d")!;
      const pixels = [100, 300, 500, 700].flatMap(x => Array.from(ctx.getImageData(x, 180, 1, 1).data));
      seen.push({ frame, pixels, filter: getComputedStyle(document.querySelector(".script-preview-backdrop")!).backdropFilter });
    }
    preview.player.pause();
    return seen;
  }, { start, end });
  // The quote envelope starts two frames after its range begins, then eases in over
  // twelve frames. Sample the fully held effect, not its intentionally clear lead-in.
  const selected = [played.find(sample => sample.frame < start + 10), played.find(sample => sample.frame >= start + 38 && sample.frame < start + 50), played.find(sample => sample.frame >= start + 64)];
  for (const sample of selected) {
    expect(sample).toBeDefined();
    await page.evaluate(at => (window as unknown as Page_).preview.player.seek(at), sample!.frame);
    await expect.poll(() => canvas.evaluate(node => {
      const ctx = (node as HTMLCanvasElement).getContext("2d")!;
      return [100, 300, 500, 700].flatMap(x => Array.from(ctx.getImageData(x, 180, 1, 1).data));
    })).toEqual(sample!.pixels);
    expect(await page.locator(".script-preview-backdrop").evaluate(node => getComputedStyle(node).backdropFilter)).toBe(sample!.filter);
  }
  expect(selected[1]!.filter).toContain("blur(");
  expect(selected[2]!.filter).toBe("none");
  expect(await canvas.evaluate(node => (node as HTMLCanvasElement).toDataURL())).not.toBe(wide);
  await page.evaluate(at => (window as unknown as Page_).preview.player.seek(at), quote.startFrame + 1);
  expect(await page.locator(".script-preview-backdrop").evaluate(node => getComputedStyle(node).backdropFilter)).toBe("none");
  await page.evaluate(at => (window as unknown as Page_).preview.player.seek(at), quote.startFrame + 14);
  expect(await page.locator(".script-preview-backdrop").evaluate(node => getComputedStyle(node).backdropFilter)).toContain("blur(");
  await load(plan);
  await expect.poll(() => canvas.isVisible()).toBe(false);
  expect(errors).toEqual([]);
}, 60_000);

it("clears the picture backdrop when a replacement plan removes the effect", async () => {
  await open();
  const filters = () => page.locator(".script-preview-backdrop").evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backdropFilter));
  const seek = (frame: number) => page.evaluate(value => (window as unknown as Page_).preview.player.seek(value), frame);
  const quote: PreviewPlanV2["graphics"][number] = { id: "backdrop-test", rowId: row(0).rowId, timing: "measured",
    startFrame: 0, endFrame: 90, name: "Quote", status: "available", card: null, kind: "quote_box", quote: "A quote",
    speaker: "", speakerTitle: "", citation: "", italicSpan: null, backgroundEffect: { enabled: true, blur: .015, darken: .4 } };
  await seek(25);
  // The effect is for a picture, never a message card, so wait for the picture.
  await expect.poll(visibleName).toBe(clipFile(0));
  expect(await filters()).toEqual(["none"]);
  await load({ ...plan, graphics: [quote] });
  await expect.poll(async () => (await filters()).join()).toMatch(/^blur\([\d.]+px\) brightness\(0.6\)$/u);
  const active = await filters();
  await seek(26);
  expect(await filters()).toEqual(active);
  await load({ ...plan, graphics: [] });
  expect(await filters()).toEqual(active.map(() => "none"));
  await seek(27);
  expect(await filters()).toEqual(active.map(() => "none"));
}, 60_000);

it("pauses on the frame it reports, and keeps to it when a cutaway is removed", async () => {
  await open();
  const main = expected.shots.find(shot => shot.file === clipFile(2))!, cutaway = expected.shots[expected.shots.indexOf(main) + 1]!;
  await play({ from: Math.round(main.start * rate) + 20 });
  await page.waitForTimeout(500);
  await page.evaluate(() => { (window as unknown as Page_).preview.player.pause(); });
  const frame = () => page.evaluate(() => (window as unknown as Page_).preview.barcode().frame);
  const sourceOf = (at: number) => Math.round(main.source * rate) + at - Math.round(main.start * rate);
  await expect.poll(frame).toBe(sourceOf((await state()).frame));
  // Paused in the cutaway, with the main clip already waiting for its return.
  const at = Math.round((cutaway.start + 1) * rate);
  await page.evaluate(to => (window as unknown as Page_).preview.player.seek(to), at);
  await expect.poll(visibleName).toBe(cutaway.file);
  await page.waitForTimeout(500);
  const target = script.document.activeDraft.blocks[2] as NarrationBlockV2, sequence = target.primaryVisualSequence!;
  await load(rebuilt({ document: { ...script.document, activeDraft: { ...script.document.activeDraft,
    blocks: blocks.map(block => block === target ? { ...target, primaryVisualSequence: { ...sequence, slots: sequence.slots.slice(0, 1) } } : block) } } }));
  await expect.poll(visibleName).toBe(clipFile(2));
  await expect.poll(frame).toBe(sourceOf(at));
}, 60_000);

it("#2569 plays a nonzero standalone clip exactly once on the audio clock between narration rows", async () => {
  type Started = { when: number; offset: number; duration: number; peak: number };
  type MeasuredPage = Window & { standaloneStarts: Started[] };
  await open(async target => target.addInitScript(() => {
    const starts: Started[] = [];
    (window as unknown as MeasuredPage).standaloneStarts = starts;
    const start = Reflect.get(AudioBufferSourceNode.prototype, "start");
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, duration?: number) {
      const buffer = this.buffer!;
      const samples = buffer.getChannelData(0);
      let peak = 0;
      for (let index = 0; index < samples.length; index += 1) peak = Math.max(peak, Math.abs(samples[index]!));
      starts.push({ when, offset, duration: duration ?? buffer.duration - offset, peak });
      start.call(this, when, offset, duration);
    };
  }));
  const clip = row(4), before = row(3), after = row(5);
  expect(clip.startFrame).toBe(before.endFrame);
  expect(clip.endFrame).toBe(after.startFrame);
  const from = clip.startFrame - 48;
  expect(await play({ from })).toBe("playing");
  await expect.poll(async () => (await state()).frame, { timeout: 20_000 }).toBeGreaterThan(after.startFrame + 24);
  await page.evaluate(() => (window as unknown as Page_).preview.player.pause());
  const starts = await page.evaluate(() => (window as unknown as MeasuredPage).standaloneStarts);
  // The fixture's standalone WAV is a 0.10–0.14 tone; narration pieces
  // carry 0.50 word pulses. Real samples, not just plan metadata.
  const pieces = starts.filter(item => item.peak > 0.09 && item.peak < 0.16).sort((a, b) => a.when - b.when);
  expect(pieces.length).toBeGreaterThan(1);
  const first = pieces[0]!, last = pieces.at(-1)!;
  expect(first.offset).toBeCloseTo(seconds(48), 3);
  expect(last.when + last.duration - first.when).toBeCloseTo(seconds(clip.endFrame - clip.startFrame), 3);
  for (let index = 1; index < pieces.length; index += 1)
    expect(pieces[index]!.when).toBeCloseTo(pieces[index - 1]!.when + pieces[index - 1]!.duration, 3);
  const zero = first.when - seconds(clip.startFrame);
  const heard = words((await sound()).events).map(time => time - zero);
  const heardBefore = heard.filter(time => time < seconds(clip.startFrame));
  const heardAfter = heard.filter(time => time >= seconds(after.startFrame));
  expect(heardBefore.length).toBeGreaterThan(0);
  expect(heardAfter.length).toBeGreaterThan(0);
  expect(heard.filter(time => seconds(clip.startFrame) <= time && time < seconds(clip.endFrame))).toEqual([]);
  // Starting in an already sounding word can emit one partial word.
  for (const time of heard.filter(time => time > seconds(from) + 0.25))
    expect(Math.min(...expected.words.map(word => Math.abs(word - time)))).toBeLessThan(0.01);
  expect(await page.locator("#stage video").evaluateAll(videos => videos.every(video => (video as HTMLVideoElement).muted))).toBe(true);
  expect(errors).toEqual([]);
  // Isolate the same row to measure the actual signal at the worklet output.
  await page.close();
  await open();
  expect(await play({ from: clip.startFrame, rowOnly: true })).toBe("playing");
  await expect.poll(async () => (await sound()).peak, { timeout: 10_000 }).toBeGreaterThan(0.09);
  expect((await sound()).peak).toBeLessThan(0.16);
  expect(errors).toEqual([]);
}, 60_000);

it.each([false, true])("#2569 waits for actual clip PCM before first Play (rowOnly=%s)", async rowOnly => {
  const clip = row(4);
  const item = plan.sounds.find(sound => sound.kind === "clip" && sound.rowId === clip.rowId);
  if (!item || item.kind !== "clip") throw new Error("Missing standalone clip sound");
  const picture = plan.pictures.find(picture => picture.id === item.pictureId)!;
  let requested = false, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  type Started = { when: number; offset: number; duration: number; peak: number };
  type MeasuredPage = Window & { starts: Started[] };
  await open(async target => {
    await target.addInitScript(() => {
      const starts: Started[] = [];
      (window as unknown as MeasuredPage).starts = starts;
      const start = Reflect.get(AudioBufferSourceNode.prototype, "start");
      AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, duration?: number) {
        const buffer = this.buffer!;
        let peak = 0;
        for (const sample of buffer.getChannelData(0)) peak = Math.max(peak, Math.abs(sample));
        starts.push({ when, offset, duration: duration ?? buffer.duration - offset, peak });
        start.call(this, when, offset, duration);
      };
    });
    await target.route(`**/${picture.mediaReferenceId}.wav`, async route => {
      requested = true;
      await gate;
      await route.continue();
    });
  });
  const from = rowOnly ? clip.startFrame : clip.startFrame - 48;
  const pressed = play({ from, rowOnly });
  try {
    await expect.poll(() => requested).toBe(true);
    await page.waitForTimeout(1600);
    expect(await state()).toMatchObject({ status: "loading", frame: from });
    expect(await page.evaluate(() => (window as unknown as MeasuredPage).starts)).toEqual([]);
  } finally { release(); }
  expect(await pressed).toBe("playing");
  await expect.poll(async () => (await state()).frame, { timeout: 20_000 }).toBeGreaterThanOrEqual(clip.endFrame);
  await page.evaluate(() => (window as unknown as Page_).preview.player.pause());
  const pieces = (await page.evaluate(() => (window as unknown as MeasuredPage).starts))
    .filter(item => item.peak > 0.09 && item.peak < 0.16).sort((a, b) => a.when - b.when);
  expect(pieces.length).toBeGreaterThan(1);
  expect(pieces[0]!.offset).toBeCloseTo(seconds(48), 3);
  expect(pieces.reduce((duration, piece) => duration + piece.duration, 0)).toBeCloseTo(seconds(clip.endFrame - clip.startFrame), 3);
  for (let index = 1; index < pieces.length; index += 1)
    expect(pieces[index]!.when).toBeCloseTo(pieces[index - 1]!.when + pieces[index - 1]!.duration, 3);
  expect(errors).toEqual([]);
}, 60_000);

it.each([404, 409])("#2569 unavailable clip (%s) shows its card and continues narration", async status => {
  const clip = row(4), after = row(5), picture = plan.pictures.find(picture => picture.rowId === clip.rowId)!;
  await open(async target => {
    await target.route(`**/${picture.mediaReferenceId}.wav`, route => route.fulfill({ status }));
    await target.route(`**/${picture.mediaReferenceId}.mp4`, route => route.fulfill({ status }));
  });
  expect(await play({ from: clip.startFrame - 24 })).toBe("playing");
  await expect.poll(async () => (await state()).card, { timeout: 15_000 }).toContain("Could not load:");
  await expect.poll(async () => (await state()).soundProblem).toContain("Could not load the sound:");
  await expect.poll(async () => (await state()).frame, { timeout: 20_000 }).toBeGreaterThan(after.startFrame + 24);
  await page.evaluate(() => (window as unknown as Page_).preview.player.pause());
  expect(words((await sound()).events).length).toBeGreaterThan(2);
  expect(errors).toEqual([]);
}, 60_000);

it("stops at the end of the row, stays on its last picture, and plays it again from the start", async () => {
  await open();
  const end = row(0).endFrame;
  expect(await play({ from: end - 24, rowOnly: true })).toBe("playing");
  await expect.poll(async () => (await state()).status).toBe("paused");
  expect(await state()).toMatchObject({ frame: end, rowId: row(0).rowId });
  expect(await visibleName()).toBe(clipFile(0));
  await page.waitForTimeout(500);
  const first = (await sound()).events, on = first.filter(event => event.type === "on"), off = first.filter(event => event.type === "off");
  expect([on.length, off.length]).toEqual([1, 1]);
  // The sound itself ends with the row: 24 frames after it began.
  expect(off[0]!.time - on[0]!.time).toBeCloseTo(24 / rate, 1);
  expect(await page.evaluate(() => (window as unknown as Page_).preview.player.play({ rowOnly: true }))).toBe("playing");
  await page.waitForTimeout(700);
  expect(await state()).toMatchObject({ status: "playing", rowId: row(0).rowId });
  expect((await state()).seconds).toBeLessThan(1.5);
  // A frame in another row chooses that row, not the one just finished.
  await play({ from: end - 12, rowOnly: true });
  await expect.poll(async () => (await state()).status).toBe("paused");
  await play({ from: row(3).startFrame + 24, rowOnly: true });
  expect(await state()).toMatchObject({ status: "playing", rowId: row(3).rowId });
}, 60_000);

it("still stops at the end of the row after a seek inside it, and plays on after a seek outside it", async () => {
  await open();
  const { rowId, startFrame, endFrame: end } = row(0);
  const seek = (to: Parameters<PreviewPlayer["seek"]>[0]) => page.evaluate(value => (window as unknown as Page_).preview.player.seek(value), to);
  const playRow = () => page.evaluate(id => (window as unknown as Page_).preview.player.playRow(id), rowId);
  expect(await playRow()).toBe("playing");
  // Back to the row's own start, then on to its last second: two seeks, still the same row.
  expect(await seek({ rowId })).toBe("playing");
  expect((await state()).frame).toBeLessThan(startFrame + 24);
  expect(await seek(end - 24)).toBe("playing");
  await expect.poll(async () => { const { status, frame } = await state(); return status === "paused" || frame > end; }).toBe(true);
  expect(await state()).toMatchObject({ status: "paused", frame: end, rowId });
  await page.waitForTimeout(400);
  const { events } = await sound(), on = events.findLast(event => event.type === "on")!, off = events.at(-1)!;
  // The sound itself ends with the row: 24 frames after the last seek.
  expect(off.type).toBe("off");
  expect(off.time - on.time).toBeCloseTo(24 / rate, 1);
  // The row's end frame is the next row's first, so it is outside. The row is left and the script plays on past the next cut.
  await playRow();
  expect(await seek(end)).toBe("playing");
  await expect.poll(async () => (await state()).frame).toBeGreaterThan(end + 12);
  expect(await state()).toMatchObject({ status: "playing", rowId: row(1).rowId });
  await playRow();
  expect(await seek(row(1).endFrame - 12)).toBe("playing");
  await expect.poll(async () => (await state()).rowId).toBe(row(2).rowId);
  expect((await state()).status).toBe("playing");
  expect(errors).toEqual([]);
}, 60_000);

it.each(["paused", "playing"] as const)("keeps the picture on screen as it was until an earlier clip is ready, when %s", async status => {
  // Clips 5 and 6 follow each other in one row, so clip 6 stays loaded for its cut after a seek back into clip 5.
  const target = expected.shots.find(shot => shot.file === clipFile(5))!, later = expected.shots.find(shot => shot.file === clipFile(6))!;
  await open(async at => at.route(`**/${clipFile(5)}`, async route => { await new Promise(resolve => { setTimeout(resolve, 600); }); await route.continue(); }));
  const from = Math.round((later.start + 1) * rate), to = Math.round((later.start - 2) * rate);
  await (status === "playing" ? play({ from }) : page.evaluate(at => (window as unknown as Page_).preview.player.seek(at), from));
  await expect.poll(visibleName).toBe(clipFile(6));
  await page.waitForTimeout(500);
  const { before, seen } = await page.evaluate(async ([at, wanted]) => {
    const { preview } = window as unknown as Page_, samples: { name: string; frame: number; seconds: number; card: string | null }[] = [];
    void preview.player.seek(at);
    const still = preview.barcode().frame, began = performance.now();
    // While playing, carry on over the cut back into the later clip.
    while (performance.now() - began < 10_000) {
      await new Promise(resolve => { requestAnimationFrame(resolve); });
      const { seconds: now, card } = preview.player.state();
      const name = preview.visibleName();
      samples.push({ name, frame: name === "card" ? -1 : preview.barcode().frame, seconds: now, card });
      if (preview.player.state().status === "paused" ? name === wanted.name : now > wanted.until) break;
    }
    return { before: still, seen: samples };
  }, [to, { name: clipFile(5), until: later.start + 0.8 }] as const);
  const arrived = seen.findIndex(sample => sample.name === clipFile(5));
  expect(arrived).toBeGreaterThan(0);
  const waiting = seen.slice(0, arrived).filter(sample => sample.name === clipFile(6));
  expect(waiting.length).toBeGreaterThan(0);
  // One frame may still have been on its way to the screen when the clip was stopped.
  for (const { frame } of waiting) expect([before, before + 1]).toContain(frame);
  if (status === "paused") {
    await expect.poll(() => page.evaluate(() => (window as unknown as Page_).preview.barcode().frame)).toBe(Math.round((target.source + seconds(to) - target.start) * rate));
    return;
  }
  // The later clip was sent back to its start once it was off screen, so its cut is on time and in step.
  const after = seen.filter(sample => sample.seconds > later.start + 0.15);
  expect(after.length).toBeGreaterThan(5);
  for (const sample of after) {
    expect(sample).toMatchObject({ name: clipFile(6), card: null });
    expect(Math.abs(sample.frame / rate - (later.source + sample.seconds - later.start))).toBeLessThan(0.1);
  }
  expect(errors).toEqual([]);
}, 60_000);

it("never plays two sounds at once, however the controls are pressed", async () => {
  await open();
  const { players, last } = await page.evaluate(async rows => {
    const { player } = (window as unknown as Page_).preview;
    const pressed: Promise<unknown>[] = [];
    for (let index = 0; index < 45; index += 1) {
      const rowId = rows[index % rows.length]!;
      if (index % 5 === 3) player.pause();
      else if (index % 5 === 4) pressed.push(player.seek({ rowId }));
      else pressed.push(index % 2 ? player.play({ from: { rowId } }) : player.playRow(rowId));
      await new Promise(resolve => { setTimeout(resolve, index % 7 * 45); });
    }
    pressed.push(player.play({ from: { rowId: rows[0]! } }), player.play({ from: { rowId: rows[0]! } }));
    const results = await Promise.all(pressed), started = (window as unknown as Page_).preview.context.currentTime;
    await new Promise(resolve => { setTimeout(resolve, 2000); });
    return { players: results, last: started };
  }, [row(0).rowId, row(1).rowId, row(5).rowId]);
  expect(players.slice(-2)).toEqual(["replaced", "playing"]);
  const { events, peak } = await sound();
  // Two voices together would reach twice the level of one.
  expect(peak).toBeGreaterThan(0.45);
  expect(peak).toBeLessThan(0.55);
  const heard = words(events).filter(time => time > last);
  expect(heard.length).toBeGreaterThan(3);
  expectUnbroken(heard, 0);
  await page.evaluate(() => { (window as unknown as Page_).preview.player.pause(); });
  await page.waitForTimeout(400);
  const quiet = (await sound()).events.at(-1)!;
  expect(quiet.type).toBe("off");
  expect(errors).toEqual([]);
}, 60_000);

it("shows a card for a late clip while the words go on, then brings the clip in on time", async () => {
  await open(async target => target.route(`**/${clipFile(0)}`, async route => { await new Promise(resolve => { setTimeout(resolve, 3000); }); await route.continue(); }));
  expect(await play({ from: 0 })).toBe("playing");
  expect(await state()).toMatchObject({ status: "playing", card: "Loading: Clip 0" });
  await expect.poll(visibleName).toBe(clipFile(0));
  await page.waitForTimeout(600);
  const { heard, frame } = await page.evaluate(() => ({ heard: (window as unknown as Page_).preview.heardAt(performance.now()), frame: (window as unknown as Page_).preview.barcode().frame }));
  expect(Math.abs(frame / rate - (heard - expectUnbroken(words((await sound()).events), 0)))).toBeLessThan(0.1);
  expect((await state()).card).toBeNull();
}, 60_000);

it("starts without a late narration, then brings it in at the right word", async () => {
  await open(async target => target.route(`**/${script.narrations[0]!.id}.wav`, async route => { await new Promise(resolve => { setTimeout(resolve, 2500); }); await route.continue(); }));
  expect(await play({ from: 0 })).toBe("playing");
  await expect.poll(async () => words((await sound()).events).length).toBeGreaterThan(3);
  const { heard, frame } = await page.evaluate(() => ({ heard: (window as unknown as Page_).preview.heardAt(performance.now()), frame: (window as unknown as Page_).preview.barcode().frame }));
  // The clip starts at its own frame zero, so the frame on screen gives the script time.
  const spoken = words((await sound()).events).slice(1), first = spoken[0]! - (heard - frame / rate);
  expect(first).toBeGreaterThan(1);
  expect(Math.min(...expected.words.map(time => Math.abs(time - first)))).toBeLessThan(0.1);
  spoken.forEach((time, index) => { expect(time - spoken[0]!).toBeCloseTo(index * 0.4, 3); });
}, 60_000);

it("names a clip that cannot load and keeps going; a lost sound leaves the picture running", async () => {
  const narration = plan.sounds.find(item => item.rowId === row(1).rowId && item.kind === "narration") as { audioId: string };
  await open(async target => { await target.route(`**/${clipFile(0)}`, route => route.fulfill({ status: 404 })); await target.route(`**/${narration.audioId}.wav`, route => route.abort()); });
  await play({ from: row(0).endFrame - 36 });
  // Playback can start while the browser is still reporting the failed video request.
  await expect.poll(state).toMatchObject({ status: "playing", rowId: row(0).rowId, card: "Could not load: Clip 0", soundProblem: null });
  await expect.poll(async () => (await state()).rowId).toBe(row(1).rowId);
  await expect.poll(state).toMatchObject({ status: "playing", card: null, soundProblem: "Could not load the sound: Narration" });
  expect(await visibleName()).toBe(expected.shots[1]!.file);
  expect(words((await sound()).events).length).toBeGreaterThan(1);
  expect(errors).toEqual([]);
}, 60_000);

it("reports sound the browser refuses to start, and plays on a real press", async () => {
  // Reading the page through Playwright counts as a press, even while the player is still waiting for sound to be allowed.
  // So the page tries by itself and tells the console, and nothing reads it before then.
  let told!: (text: string) => void;
  const answer = new Promise<string>(resolve => { told = resolve; });
  await open(target => { target.on("console", message => { if (message.text().startsWith("autoplay:")) told(message.text()); }); return Promise.resolve(); }, "?autoplay", answer);
  expect(await answer).toBe("autoplay: blocked blocked");
  await page.click("#play");
  await expect.poll(async () => (await state()).status).toBe("playing");
  await expect.poll(async () => words((await sound()).events).length).toBeGreaterThan(1);
}, 60_000);

it("takes a new plan mid-play without a break, at the same place in the same row", async () => {
  const requests: string[] = [];
  await open(target => { target.on("request", request => { requests.push(request.url()); }); return Promise.resolve(); });
  await play({ from: row(1).startFrame + 130 });
  await page.waitForTimeout(700);
  const before = requests.filter(url => url.endsWith(".mp4")).length;
  await load(withoutRow(0));
  const moved = await state();
  expect(moved).toMatchObject({ status: "playing", rowId: row(1).rowId, card: null });
  expect(moved.frame).toBeLessThan(row(0).endFrame);
  expect(await visibleName()).toBe(clipFile(1));
  await page.waitForTimeout(1500);
  expectUnbroken(words((await sound()).events), seconds(row(1).startFrame + 130));
  expect(requests.filter(url => url.endsWith(".mp4")).length).toBe(before);
  // Its words change: the old narration must stop at once, and the row plays on in silence.
  await load(rebuilt({ timing: script.input.timing!.slice(0, 1) }));
  const cut = await page.evaluate(() => (window as unknown as Page_).preview.context.currentTime);
  await page.waitForTimeout(700);
  expect(await state()).toMatchObject({ status: "playing", rowId: row(1).rowId });
  expect(words((await sound()).events).filter(time => time > cut + 0.1)).toEqual([]);
  // The row itself is deleted: on to the start of the next.
  await load(withoutRow(1));
  expect(await state()).toMatchObject({ status: "playing", rowId: row(2).rowId });
  await expect.poll(visibleName).toBe(clipFile(2));
  await load({ ...plan, durationFrames: 0, rows: [], pictures: [], shots: [], graphics: [], sounds: [] });
  expect(await state()).toMatchObject({ status: "paused", rowId: null, frame: 0 });
  expect(await play()).toBe("nothing_to_play");
  expect(errors).toEqual([]);
}, 60_000);

it("asks again when an edit needs more of a trimmed copy", async () => {
  await open();
  const short = (frames: number): PreviewPlanV2 => ({ ...plan, durationFrames: frames, rows: [{ ...row(0), endFrame: frames }], graphics: [], shots: [{ ...plan.shots[0]!, endFrame: frames }],
    pictures: plan.pictures.filter(item => item.id === plan.shots[0]!.pictureId).map(item => ({ ...item, endFrame: frames })), sounds: [] });
  const asked = await page.evaluate(async ([first, longer]) => {
    const { preview } = window as unknown as Page_, lengths: number[] = [], released: string[] = [];
    preview.player.destroy();
    const player = preview.createPreviewPlayer({ host: document.querySelector<HTMLElement>("#stage")!, media: { sound: () => null,
      picture: request => { lengths.push(Math.round(request.durationSeconds * 10) / 10); const name = String(lengths.length);
        return { url: `/media/${request.picture.mediaReferenceId}.mp4`, startSeconds: 0, release: () => { released.push(name); } }; } } });
    const settle = () => new Promise(resolve => { setTimeout(resolve, 600); });
    for (const next of [first!, longer!, first!]) { player.load(next); await settle(); }
    const before = [...released];
    player.destroy();
    return { lengths, before, released };
  }, [short(48), short(96)]);
  expect(asked).toEqual({ lengths: [2, 4], before: ["1"], released: ["1", "2"] });
}, 60_000);

it("loads only a few seconds ahead, and reads long sounds in pieces", async () => {
  const requests: { name: string; range: string | null }[] = [];
  await open(target => { target.on("request", request => { requests.push({ name: request.url().split("/").at(-1)!, range: request.headers().range ?? null }); }); return Promise.resolve(); });
  await page.waitForTimeout(800);
  const media = new Set(requests.map(item => item.name).filter(name => /\.(?:mp4|jpg|wav)$/u.test(name)));
  expect(media).toEqual(new Set([clipFile(0), `${script.narrations[0]!.id}.wav`]));
  const pieces = requests.filter(item => item.name.endsWith(".wav")).map(item => item.range);
  // The file's head, then seconds 0-4 and 4-8 of a nine-second narration.
  expect(pieces).toEqual(["bytes=0-65535", "bytes=44-384043", "bytes=384044-768043"]);
}, 60_000);

it("goes silent and lets go of everything when the script is left", async () => {
  await open();
  await play({ from: 0 });
  await page.waitForTimeout(600);
  const left = await page.evaluate(async () => {
    const { preview } = window as unknown as Page_, videos = [...document.querySelectorAll("video")];
    preview.player.destroy();
    await new Promise(resolve => { setTimeout(resolve, 300); });
    return { context: preview.context.state, stage: document.querySelector("#stage")!.childElementCount, held: videos.filter(video => video.hasAttribute("src") || !video.paused || video.readyState > 0).length,
      again: await preview.player.play(), status: preview.player.state().status };
  });
  expect(left).toEqual({ context: "closed", stage: 0, held: 0, again: "nothing_to_play", status: "paused" });
  expect(errors).toEqual([]);
}, 60_000);
