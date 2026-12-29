import { execFileSync } from "node:child_process";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { serializeAuthoringDocumentV2 } from "@vera/contracts/authoring-v2";
import type { CatalogueRecording } from "@vera/contracts/v2";
import { choose, narrationRow, takesFixture } from "./presenter-takes-fixture.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const rate = 24000 / 1001;
const seconds = (frame: number) => frame / rate;
const time = (n: number, d = 1) => ({ numerator: String(n), denominator: String(d) });
let browser: Browser, video: Buffer, audio: Buffer;
beforeAll(async () => {
  browser = await chromium.launch({ args: ["--autoplay-policy=document-user-activation-required"] });
  // Wide and reverse angles are different colors in one recording. The cuts should land inside them.
  const bars = Array.from({ length: 9 }, (_, bit) => {
    const box = `drawbox=x=${bit * 16}:y=0:w=16:h=16:t=fill:color=`;
    return box + "black," + box + `white:enable='mod(floor(n/${2 ** bit}),2)'`;
  }).join(",");
  video = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:r=24000/1001:d=20",
    "-vf", "drawbox=color=blue:t=fill:enable='gte(t,8)*lt(t,15)'," + bars, "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-threads", "1", "-g", "12", "-bf", "0", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1"]);
  // A ramp makes a sample's level identify the part of the sound the engine is hearing.
  audio = Buffer.alloc(44 + 48000 * 20 * 2);
  audio.write("RIFF", 0); audio.writeUInt32LE(audio.length - 8, 4); audio.write("WAVEfmt ", 8);
  audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22); audio.writeUInt32LE(48000, 24);
  audio.writeUInt32LE(96000, 28); audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34);
  audio.write("data", 36); audio.writeUInt32LE(audio.length - 44, 40);
  for (let index = 0; index < 48000 * 20; index++) audio.writeInt16LE(Math.floor(index / 48), 44 + index * 2);
});
afterAll(async () => { await browser?.close(); });

interface AudioProbe {
  contexts: AudioContext[];
  sample: (context: AudioContext) => number;
  block: boolean;
}

const player = (page: Page) => page.getByRole("dialog", { name: /^Row \d player$/u });
const exact = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const take = (page: Page, number: number, sentence: number) =>
  page.getByRole("button", { name: new RegExp(`^Take ${number}, sentence ${sentence}(?:, chosen)?$`, "u") });

async function open(h: Awaited<ReturnType<typeof takesFixture>>, recordings: Pick<CatalogueRecording, "hasPicture" | "recordingId">[],
  offline = new Set<string>(), withScriptPreview = false) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  await page.context().addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  await page.addInitScript(() => {
    const analysers = new Map<AudioContext, AnalyserNode>();
    const probe: AudioProbe = { contexts: [], block: false, sample(context) {
      const analyser = analysers.get(context);
      if (!analyser) return 0;
      const data = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(data);
      return (data.at(-1) ?? 0) * 32768 / 1000;
    } };
    Object.assign(window, { presenterProbe: probe });
    const connect = Object.getOwnPropertyDescriptor(AudioNode.prototype, "connect")?.value as typeof AudioNode.prototype.connect;
    Object.defineProperty(AudioNode.prototype, "connect", { value(this: AudioNode, target: AudioNode | AudioParam, ...args: number[]) {
      if (target instanceof AudioDestinationNode && this.context instanceof AudioContext && !analysers.has(this.context)) {
        const analyser = this.context.createAnalyser();
        if (!probe.contexts.includes(this.context)) probe.contexts.push(this.context);
        analyser.fftSize = 256;
        analysers.set(this.context, analyser);
        Reflect.apply(connect, this, [analyser]);
      }
      return Reflect.apply(connect, this, [target, ...args]) as unknown;
    } });
    const resume = Object.getOwnPropertyDescriptor(AudioContext.prototype, "resume")?.value as typeof AudioContext.prototype.resume;
    AudioContext.prototype.resume = function () {
      if (!probe.contexts.includes(this)) probe.contexts.push(this);
      return probe.block ? Promise.reject(new Error("Synthetic browser sound block")) : resume.call(this);
    };
    const state = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, "state")!;
    Object.defineProperty(AudioContext.prototype, "state", { get(this: AudioContext) {
      const actual = state.get?.call(this) as AudioContextState;
      return probe.block && actual !== "closed" ? "suspended" : actual;
    } });
  });
  await page.route(/\/presenter-recordings\/[^/]+\/preview(?:\/|$)/u, async route => {
    const [, id, file] = /presenter-recordings\/([^/]+)\/preview(?:\/([^?]+))?/u.exec(route.request().url())!;
    const recording = recordings.find(recording => recording.recordingId === id);
    if (!recording || offline.has(id!)) { await route.fulfill({ status: 409, json: { error: "offline" } }); return; }
    if (!file) {
      const videoPath = new URL(route.request().url()).pathname + "/video";
      await route.fulfill({ headers: { "set-cookie": "synthetic_video=ready; Path=" + videoPath + "; HttpOnly; SameSite=Strict" },
        json: { frameRate: { numerator: 24000, denominator: 1001 }, frameCount: 479,
          atFrameZero: { video: recording.hasPicture ? time(0) : null, audio: time(0) }, audioDuration: time(20) } });
      return;
    }
    if (file === "waveform") {
      await route.fulfill({ json: { windowMs: 20, peaks: Array.from({ length: 1000 }, () => [10000]) } });
      return;
    }
    const headers = await route.request().allHeaders();
    if (file === "video") {
      const cookies = await page.context().cookies(route.request().url());
      if (!cookies.some(cookie => cookie.name === "synthetic_video" && cookie.value === "ready") ||
        route.request().resourceType() !== "media") {
        await route.fulfill({ status: 403 });
        return;
      }
    }
    const bytes = file === "video" ? video : audio;
    const range = /^bytes=(\d+)-(\d*)$/u.exec(route.request().headers().range ?? "");
    const from = Number(range?.[1] ?? 0), to = Math.min(Number(range?.[2] || bytes.length - 1), bytes.length - 1);
    await route.fulfill({ status: range ? 206 : 200, body: bytes.subarray(from, to + 1), contentType: file === "video" ? "video/mp4" : "audio/wav",
      headers: { "accept-ranges": "bytes", ...(range && { "content-range": `bytes ${from}-${to}/${bytes.length}` }) } });
  });
  await page.goto(h.origin + "/next/?project=" + h.projectId + "&panel=closed");
  if (withScriptPreview) {
    await page.route(/\/preview-plan(?:\/from\/[^/]+)?$/u, route => route.fulfill({ status: 503 }));
    await page.locator("[data-preview-toggle]").click();
    await page.locator("#next-preview .preview-box").waitFor();
  }
  await exact(page, "Presenter takes").click();
  await page.getByRole("region", { name: "Takes panel" }).waitFor();
  if (withScriptPreview) expect(await page.locator("#next-preview").count()).toBe(0);
  return page;
}

async function probeFrame(page: Page) {
  return await page.evaluate(() => {
    const probe = (window as Window & { presenterProbe?: AudioProbe }).presenterProbe!;
    const visible = [...document.querySelectorAll<HTMLVideoElement>(".takes-player video")].find(node => node.style.zIndex === "1");
    if (!visible || visible.readyState < 2) return null;
    const canvas = document.createElement("canvas");
    canvas.width = visible.videoWidth;
    canvas.height = visible.videoHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(visible, 0, 0);
    const [red, , blue] = context.getImageData(160, 90, 1, 1).data;
    let frame = 0;
    for (let bit = 0; bit < 9; bit++) if (context.getImageData(bit * 16 + 8, 8, 1, 1).data[0]! > 128) frame += 2 ** bit;
    return { color: red! > blue! ? "red" : "blue", frame, video: visible.currentTime,
      audio: probe.sample(probe.contexts.at(-1)!), zoom: getComputedStyle(visible).transform };
  });
}

it("plays the saved row and auditions an alternate in step, with steppers, Cancel and one Undo at 1024 × 768", async () => {
  const h = await takesFixture(false, true);
  let page: Page | undefined;
  try {
    const analysis = await h.publish(0), { document: script } = await h.saved();
    const row = narrationRow(script, 0);
    const [first, second] = analysis.takes;
    const slot = row.primaryVisualSequence?.slots[0];
    if (slot?.kind === "content" && slot.payload.kind === "on_camera") slot.payload.framing = "tight";
    for (const reading of first!.readings) choose(row, reading.readingId, analysis.sentences[reading.sentenceIndex]!.words);
    await h.save(script);
    const original = await h.saved();
    page = await open(h, analysis.recordings, new Set(), true);
    const p = page, dialog = player(p);
    await exact(p, "Play row 1").press("Enter");
    await expect.poll(async () => (await probeFrame(p))?.color).toBe("red");
    expect((await probeFrame(p))?.zoom).toBe("matrix(2, 0, 0, 2, 0, 0)");
    const bounds = (await dialog.boundingBox())!, panel = (await p.getByRole("region", { name: "Takes panel" }).boundingBox())!;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(panel.x);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(768);
    await p.keyboard.press("Escape");
    expect(await dialog.count()).toBe(0);
    expect(await exact(p, "Play row 1").evaluate(node => node === document.activeElement)).toBe(true);

    await take(p, 2, 2).click();
    await exact(p, "Play in row").click();
    await expect.poll(() => dialog.locator(".takes-player-warning").textContent()).toContain("Jump cut");
    expect(await exact(p, "Extend Start").isDisabled()).toBe(true);
    await exact(p, "Extend End").click();
    await expect.poll(() => dialog.locator("header strong").textContent()).toContain("sentences 2–3");
    await expect.poll(() => exact(p, "Shrink End").isEnabled()).toBe(true);
    expect(await exact(p, "Extend End").isDisabled()).toBe(true);

    // Let the audition cross both edits. Observe the decoded picture and the PCM tap together.
    const seen = new Set<string>();
    await expect.poll(async () => {
      const sample = await probeFrame(p);
      const line = await dialog.locator(".takes-player-now").textContent();
      if (sample && sample.audio > 0 && Math.abs(sample.video - sample.audio) < 0.1) {
        if (line?.includes("Sentence 1 of") && sample.color === "red" && sample.video >= seconds(24)) seen.add("before");
        if (line?.includes("from Take 2") && sample.color === "blue" && sample.video >= seconds(204)) seen.add("alternate");
        if (line?.includes("Sentence 4 of") && sample.color === "red" && sample.video >= seconds(108)) seen.add("after");
      }
      return [...seen].sort();
    }, { timeout: 12_000, interval: 35 }).toEqual(["after", "alternate", "before"]);
    await exact(p, "Replay").click();
    await exact(p, "Pause").click();
    for (const frame of [204, 232, 108]) {
      await exact(p, "Next sentence").click();
      await expect.poll(async () => (await probeFrame(p))?.frame).toBe(frame);
    }
    await exact(p, "Cancel").click();
    expect((await h.saved()).revision).toBe(original.revision);

    // A new take can replace the audition while the old answer is still in flight.
    await p.route("**/presenter-recordings/takes?*play=proposed*", async route => {
      if (new URL(route.request().url()).searchParams.get("takeId") === second!.takeId) {
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      await route.continue().catch(() => {});
    });
    await take(p, 2, 2).click();
    await exact(p, "Play in row").click();
    await take(p, 3, 2).click();
    await take(p, 3, 3).click({ modifiers: ["Shift"] });
    await exact(p, "Play in row").click();
    await expect.poll(() => dialog.locator("header strong").textContent()).toContain("Take 3");
    await expect.poll(() => exact(p, "Use").isEnabled()).toBe(true);
    await exact(p, "Use").click();
    await expect.poll(() => p.getByText("Presenter choice saved.").count()).toBe(1);
    expect((await h.saved()).revision).toBeGreaterThan(original.revision);
    await p.keyboard.press("Control+z");
    await expect.poll(async () => serializeAuthoringDocumentV2((await h.saved()).document)).toBe(serializeAuthoringDocumentV2(original.document));
    expect(await p.locator(".takes-player video[src]").count()).toBe(0);
    await expect.poll(() => p.evaluate(() =>
      (window as Window & { presenterProbe?: AudioProbe }).presenterProbe!.contexts.every(context => context.state === "closed"))).toBe(true);
  } finally { await page?.context().close(); await h.stop(); }
});

it("keeps playing from an offline video into an audio-only reading and recovers blocked sound", async () => {
  const h = await takesFixture(false, true, true);
  let page: Page | undefined;
  try {
    const analysis = await h.publish(0), { document } = await h.saved();
    const row = narrationRow(document, 0);
    const [videoTake, audioTake] = analysis.takes;
    const first = videoTake!.readings[0]!, second = audioTake!.readings[0]!;
    choose(row, first.readingId, analysis.sentences[first.sentenceIndex]!.words);
    choose(row, second.readingId, analysis.sentences[second.sentenceIndex]!.words);
    await h.save(document);
    page = await open(h, analysis.recordings, new Set([videoTake!.recordingId]));
    const p = page;
    await p.evaluate(() => {
      (window as Window & { presenterProbe?: AudioProbe }).presenterProbe!.block = true;
    });
    await exact(p, "Play row 1").click();
    const dialog = player(p);
    await dialog.getByText("Recording not on this computer").waitFor();
    await dialog.getByText("The browser stopped the sound. Press Play again.").waitFor();
    await p.evaluate(() => {
      (window as Window & { presenterProbe?: AudioProbe }).presenterProbe!.block = false;
    });
    await exact(p, "Play").press("Enter");
    await dialog.getByRole("img", { name: "Audio only waveform" }).waitFor();
    expect(await dialog.locator(".takes-player-now").textContent()).toContain("Sentence 2 of 5");
    await exact(p, "Done").click();
    expect(await dialog.count()).toBe(0);
  } finally { await page?.context().close(); await h.stop(); }
});

it("plays the suggested row without using any suggested readings", async () => {
  const h = await takesFixture(false, true);
  let page: Page | undefined;
  try {
    const analysis = await h.publish(0), saved = await h.saved();
    page = await open(h, analysis.recordings);
    const p = page;
    await exact(p, "Play suggestion").press("Enter");
    await expect.poll(async () => (await probeFrame(p))?.color).toBe("red");
    expect(await player(p).locator(".takes-player-now").textContent()).toMatch(/Sentence 1 of 5 · from Take 1/u);
    await p.keyboard.press("Space");
    await expect.poll(() => player(p).getByRole("button", { name: "Play", exact: true }).isVisible()).toBe(true);
    await p.keyboard.press("Escape");
    expect(await exact(p, "Play suggestion").evaluate(node => node === document.activeElement)).toBe(true);
    expect((await h.saved()).revision).toBe(saved.revision);
  } finally { await page?.context().close(); await h.stop(); }
});
