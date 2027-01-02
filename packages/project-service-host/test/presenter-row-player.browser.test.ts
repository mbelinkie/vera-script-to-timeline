import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { applyVisualSequenceEditV2, serializeAuthoringDocumentV2 } from "@vera/contracts/authoring-v2";
import type { CatalogueRecording } from "@vera/contracts/v2";
import { choose, narrationRow, takesFixture } from "./presenter-takes-fixture.js";
import { caret, continueRecordedEdit } from "./next-live-studio.js";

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
  for (let index = 0; index < 48000 * 20; index++) {
    audio.writeInt16LE((index % 120 < 60 ? 1 : -1) * Math.floor(index / 48), 44 + index * 2);
  }
});
afterAll(async () => { await browser?.close(); });

interface AudioProbe {
  contexts: AudioContext[];
  sample: (context: AudioContext, at?: number) => number;
  picture: () => { color: string; frame: number; zoom: string } | null;
  block: boolean;
}

const player = (page: Page) => page.getByRole("dialog", { name: /^Row \d player$/u });
const exact = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const take = (page: Page, number: number, sentence: number) =>
  page.getByRole("button", { name: new RegExp(`^Take ${number}, sentence ${sentence}(?:, chosen)?$`, "u") });

async function open(h: Awaited<ReturnType<typeof takesFixture>>, recordings: Pick<CatalogueRecording, "hasPicture" | "recordingId">[],
  offline = new Set<string>(), withScriptPreview = false, shortSound?: { id: string; frame: number }) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  await page.context().addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  await page.addInitScript(() => {
    const analysers = new Map<AudioContext, AnalyserNode>();
    const canvas = document.createElement("canvas");
    const painting = canvas.getContext("2d", { willReadFrequently: true })!;
    const data = new Float32Array(8192);
    const probe: AudioProbe = { contexts: [], block: false, sample(context, at = context?.currentTime) {
      const analyser = analysers.get(context);
      if (!analyser) return 0;
      analyser.getFloatTimeDomainData(data);
      const delay = Math.max(0, Math.round((context.currentTime - at) * context.sampleRate));
      return Math.abs(data[data.length - 1 - delay] ?? 0) * 32768 / 1000;
    }, picture() {
      const visible = [...document.querySelectorAll<HTMLVideoElement>(".takes-player video")].find(node => node.style.zIndex === "1");
      if (!visible || visible.readyState < 2) return null;
      if (canvas.width !== visible.videoWidth || canvas.height !== visible.videoHeight) {
        canvas.width = visible.videoWidth;
        canvas.height = visible.videoHeight;
      }
      painting.drawImage(visible, 0, 0);
      const [red, , blue] = painting.getImageData(160, 90, 1, 1).data;
      const barcode = painting.getImageData(0, 8, 144, 1).data;
      let frame = 0;
      for (let bit = 0; bit < 9; bit++) if (barcode[(bit * 16 + 8) * 4]! > 128) frame += 2 ** bit;
      return { color: red! > blue! ? "red" : "blue", frame, zoom: getComputedStyle(visible).transform };
    } };
    Object.assign(window, { presenterProbe: probe });
    const connect = Object.getOwnPropertyDescriptor(AudioNode.prototype, "connect")?.value as typeof AudioNode.prototype.connect;
    Object.defineProperty(AudioNode.prototype, "connect", { value(this: AudioNode, target: AudioNode | AudioParam, ...args: number[]) {
      if (target instanceof AudioDestinationNode && this.context instanceof AudioContext && !analysers.has(this.context)) {
        const analyser = this.context.createAnalyser();
        if (!probe.contexts.includes(this.context)) probe.contexts.push(this.context);
        analyser.fftSize = data.length;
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
  const sampleCount = shortSound ? Math.round(seconds(shortSound.frame) * 48000) : 48000 * 20;
  const shortAudio = Buffer.from(audio.subarray(0, 44 + sampleCount * 2));
  shortAudio.writeUInt32LE(shortAudio.length - 8, 4);
  shortAudio.writeUInt32LE(shortAudio.length - 44, 40);
  await page.route(/\/presenter-recordings\/[^/]+\/preview(?:\/|$)/u, async route => {
    const [, id, file] = /presenter-recordings\/([^/]+)\/preview(?:\/([^?]+))?/u.exec(route.request().url())!;
    const recording = recordings.find(recording => recording.recordingId === id);
    if (!recording || offline.has(id!)) { await route.fulfill({ status: 409, json: { error: "offline" } }); return; }
    const short = shortSound && recording.recordingId === shortSound.id ? shortSound : null;
    if (!file) {
      const videoPath = new URL(route.request().url()).pathname + "/video";
      await route.fulfill({ headers: { "set-cookie": "synthetic_video=ready; Path=" + videoPath + "; HttpOnly; SameSite=Strict" },
        json: { frameRate: { numerator: 24000, denominator: 1001 }, frameCount: short?.frame ?? 479,
          atFrameZero: { video: recording.hasPicture ? time(0) : null, audio: time(0) },
          audioDuration: short ? time(sampleCount, 48000) : time(20) } });
      return;
    }
    if (file === "waveform") {
      await route.fulfill({ json: { windowMs: 20, peaks: Array.from({ length: 1000 }, () => [10000]) } });
      return;
    }
    if (file === "video") {
      const cookies = await page.context().cookies(route.request().url());
      if (!cookies.some(cookie => cookie.name === "synthetic_video" && cookie.value === "ready") ||
        route.request().resourceType() !== "media") {
        await route.fulfill({ status: 403 });
        return;
      }
    }
    const bytes = file === "video" ? video : short ? shortAudio : audio;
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
    return probe.picture();
  });
}

async function checkRunningCuts(page: Page) {
  const contextIndex = await page.evaluate(() => (window as Window & { presenterProbe?: AudioProbe }).presenterProbe!.contexts.length);
  const cuts = [seconds(27), seconds(27 + 55)];
  const observation = page.evaluate(async ({ index, first, end }) => {
    const probe = (window as Window & { presenterProbe?: AudioProbe }).presenterProbe!;
    const samples: { at: number; heard: number; frame: number | undefined; color: string | undefined }[] = [];
    let zero: number | undefined;
    const deadline = performance.now() + 10_000;
    while (performance.now() < deadline) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const context = probe.contexts[index];
      if (!context) continue;
      // The analyser sees samples before the device plays them. Read back to
      // the output timestamp so picture and sound refer to the same instant.
      const stamp = context.getOutputTimestamp();
      const heardAt = stamp.performanceTime && stamp.contextTime !== undefined ? Math.min(context.currentTime,
        stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000) : context.currentTime - context.outputLatency;
      const heard = probe.sample(context, heardAt);
      if (zero === undefined && heard >= first && heard < first + 0.25) zero = heardAt - (heard - first);
      if (zero === undefined) continue;
      const at = heardAt - zero;
      const picture = probe.picture();
      samples.push({ at, heard, frame: picture?.frame, color: picture?.color });
      if (at > end) break;
    }
    return samples;
  }, { index: contextIndex, first: seconds(24) - 0.001, end: cuts[1]! + 0.35 });
  await exact(page, "Play in row").click();
  const samples = await observation;
  const sources = [24, 204, 108];
  const checkSide = (cut: number, side: number, segment: number) => {
    // Use Script Preview's cut window and source-time tolerance. Check every
    // sample outside the transition window, including missing picture or sound.
    const nearby = samples.filter(sample => (sample.at - cut) * side >= 0.06 && (sample.at - cut) * side <= 0.3);
    expect(nearby.length).toBeGreaterThanOrEqual(3);
    for (const sample of nearby) {
      const source = seconds(sources[segment]!) + sample.at - (cuts[segment - 1] ?? 0);
      expect(sample.color, JSON.stringify(sample)).toBe(segment === 1 ? "blue" : "red");
      expect(Math.abs(seconds(sample.frame!) - source), JSON.stringify(sample)).toBeLessThan(0.1);
      expect(Math.abs(sample.heard - source), JSON.stringify(sample)).toBeLessThan(0.1);
    }
  };
  cuts.forEach((cut, index) => { checkSide(cut, -1, index); checkSide(cut, 1, index + 1); });
}

it("plays the saved row and auditions an alternate in step, with steppers, Cancel and one Undo at 1024 × 768", async () => {
  const h = await takesFixture(false, { choices: true });
  let page: Page | undefined;
  try {
    await h.documents.patchSetting(h.projectId, h.actors.owner!, {
      baseSettingsRevision: 0, clientMutationId: randomUUID(), setting: "allowJumpCuts", value: true,
    });
    const analysis = await h.publish(0), { document: script } = await h.saved();
    const row = narrationRow(script, 0);
    const [first, second] = analysis.takes;
    for (const reading of first!.readings) choose(row, reading.readingId, analysis.sentences[reading.sentenceIndex]!.words);
    const words = analysis.sentences[1]!.words;
    const tight = applyVisualSequenceEditV2(script, row.primaryVisualSequence!.version, {
      kind: "set_on_camera_framing_range", blockId: row.id, framing: "tight",
      startTokenId: words[0].id, endTokenId: words.at(-1)!.id,
    });
    await h.save(tight.document);
    const original = await h.saved();
    page = await open(h, analysis.recordings, new Set(), true);
    const p = page, dialog = player(p);
    await exact(p, "Play row 1").press("Enter");
    await expect.poll(async () => (await probeFrame(p))?.color).toBe("red");
    await exact(p, "Pause").click();
    const strip = dialog.locator(".takes-player-strip");
    expect(await strip.locator("span").count()).toBe(5);
    expect(await strip.locator("[data-playing]").getAttribute("title")).toBe("Sentence 1 · Take 1");
    expect(await dialog.locator(".takes-player-next").textContent()).toBe("Next: sentence 2 · Take 1");
    await exact(p, "Next sentence").click();
    await expect.poll(async () => (await probeFrame(p))?.zoom).toBe("matrix(2, 0, 0, 2, 0, 0)");
    expect(await strip.locator("[data-playing]").getAttribute("title")).toBe("Sentence 2 · Take 1");
    expect(await dialog.locator(".takes-player-next").textContent()).toBe("Next: sentence 3 · Take 1");
    const bounds = (await dialog.boundingBox())!, panel = (await p.getByRole("region", { name: "Takes panel" }).boundingBox())!;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(panel.x);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(768);
    await p.keyboard.press("Escape");
    expect(await dialog.count()).toBe(0);
    expect(await exact(p, "Play row 1").evaluate(node => node === document.activeElement)).toBe(true);

    await take(p, 2, 2).click();
    const selectionHighlight = () => p.evaluate(() => {
      const passage = CSS.highlights.get("presenter-takes-selection")?.values().next().value;
      return passage instanceof Range ? passage.toString().trim() : null;
    });
    const selectedText = await selectionHighlight();
    expect(selectedText).toBeTruthy();
    await exact(p, "Play in row").click();
    await expect.poll(() => dialog.locator(".takes-player-warning").textContent()).toBe("✓ No jump cuts");
    await dialog.getByText("Take 2 · Tight", { exact: true }).waitFor();
    expect(await exact(p, "Extend Start").isDisabled()).toBe(true);
    await exact(p, "Extend End").press("Enter");
    await expect.poll(() => dialog.locator("header strong").textContent()).toContain("sentences 2–3");
    await expect.poll(() => exact(p, "Shrink End").isEnabled()).toBe(true);
    expect(await exact(p, "Extend End").isDisabled()).toBe(true);
    expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
    await expect.poll(() => dialog.locator(".takes-player-time").textContent()).toMatch(/^0:02 /u);
    await expect.poll(() => dialog.locator(".takes-player-now").textContent()).toContain("Sentence 3 of");
    await exact(p, "Shrink Start").click();
    await expect.poll(() => dialog.locator(".takes-player-time").textContent()).toMatch(/^0:01 /u);
    await expect.poll(() => dialog.locator(".takes-player-now").textContent()).toContain("Sentence 2 of");
    await exact(p, "Cancel").click();
    expect(await take(p, 2, 2).getAttribute("aria-pressed")).toBe("true");
    expect(await take(p, 2, 3).getAttribute("aria-pressed")).toBe("false");
    expect(await selectionHighlight()).toBe(selectedText);
    await take(p, 2, 2).click();
    await take(p, 2, 3).click({ modifiers: ["Shift"] });
    await checkRunningCuts(p);
    await exact(p, "Replay").click();
    await exact(p, "Pause").click();
    await expect.poll(async () => (await probeFrame(p))?.frame).toBe(24);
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
  const h = await takesFixture(false, { choices: true, audioAlternate: true });
  let page: Page | undefined;
  try {
    const analysis = await h.publish(0), { document } = await h.saved();
    const row = narrationRow(document, 0);
    const [videoTake, audioTake] = analysis.takes;
    const first = videoTake!.readings[0]!, second = audioTake!.readings[0]!;
    choose(row, first.readingId, analysis.sentences[first.sentenceIndex]!.words);
    choose(row, second.readingId, analysis.sentences[second.sentenceIndex]!.words);
    await h.save(document);
    page = await open(h, analysis.recordings, new Set([videoTake!.recordingId]), false,
      { id: audioTake!.recordingId, frame: second.cut!.endFrame - 1 });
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
    await expect.poll(() => p.evaluate(() => {
      const probe = (window as Window & { presenterProbe?: AudioProbe }).presenterProbe!;
      return probe.sample(probe.contexts.at(-1)!);
    })).toBeGreaterThan(seconds(second.cut!.startFrame));
    await exact(p, "Done").click();
    expect(await dialog.count()).toBe(0);
  } finally { await page?.context().close(); await h.stop(); }
});

it("auditions an already chosen reading when the range shrinks and offers it from the box menu", async () => {
  const h = await takesFixture(false, { choices: true });
  let page: Page | undefined;
  try {
    const analysis = await h.publish(0), { document } = await h.saved();
    const reading = analysis.takes[1]!.readings[0]!;
    choose(narrationRow(document, 0), reading.readingId, analysis.sentences[reading.sentenceIndex]!.words);
    await h.save(document);
    const saved = await h.saved();
    page = await open(h, analysis.recordings);
    const p = page, dialog = player(p);
    await take(p, 2, 2).click();
    await take(p, 2, 3).click({ modifiers: ["Shift"] });
    await exact(p, "Play in row").click();
    await expect.poll(() => exact(p, "Use").isEnabled()).toBe(true);
    await exact(p, "Shrink End").click();
    await expect.poll(() => dialog.locator(".takes-player-now").textContent()).toContain("Sentence 2 of 5 · from Take 2");
    expect(await exact(p, "Use").isDisabled()).toBe(true);
    await exact(p, "Cancel").click();
    await take(p, 2, 2).click();
    await exact(p, "Play in row").click();
    await expect.poll(async () => (await probeFrame(p))?.color).toBe("blue");
    expect(await exact(p, "Use").isDisabled()).toBe(true);
    expect((await h.saved()).revision).toBe(saved.revision);
  } finally { await page?.context().close(); await h.stop(); }
});

it("plays and displays a suggestion published after the grid opened", async () => {
  const h = await takesFixture(false, { choices: true });
  let page: Page | undefined;
  try {
    const analysis = await h.publish(0), saved = await h.saved();
    const recordings = [...analysis.recordings];
    page = await open(h, recordings);
    const p = page;
    const suggested = p.locator(".takes-grid tbody").filter({ has: exact(p, "Play suggestion") });
    const old = suggested.getByRole("button", { name: "Take 1, sentence 1", exact: true });
    await old.waitFor();
    const published = await h.publish(0, take => take.order === 1, true);
    recordings.push(...published.recordings);
    const next = published.takes[0]!.number;
    await exact(p, "Play suggestion").press("Enter");
    await expect.poll(async () => (await probeFrame(p))?.color).toBe("red");
    expect(await player(p).locator(".takes-player-now").textContent()).toContain("Sentence 1 of 5 · from Take " + next);
    expect(await suggested.getByRole("button", { name: "Take " + next + ", sentence 1", exact: true }).count()).toBe(1);
    expect(await old.count()).toBe(0);
    await p.keyboard.press("Space");
    await expect.poll(() => player(p).getByRole("button", { name: "Play", exact: true }).isVisible()).toBe(true);
    await p.keyboard.press("Escape");
    expect(await exact(p, "Play suggestion").evaluate(node => node === document.activeElement)).toBe(true);
    expect((await h.saved()).revision).toBe(saved.revision);
  } finally { await page?.context().close(); await h.stop(); }
});

const allPlayer = (page: Page) => page.getByRole("dialog", { name: "Play all player" });
const startAll = (page: Page) => page.getByRole("button", { name: /^Play all from /u });
const currentRow = (page: Page) => allPlayer(page).locator('.takes-all-progress [aria-current="true"]');
const playhead = (page: Page) => currentRow(page).evaluate(node => Number.parseFloat((node as HTMLElement).style.getPropertyValue("--takes-row-playhead")));

async function choosePublished(h: Awaited<ReturnType<typeof takesFixture>>) {
  const analysis = await h.publish(0);
  const { document } = await h.saved();
  for (const row of document.activeDraft.blocks) {
    if (row.type !== "narration") continue;
    const take = analysis.takes.find(item => item.rowId === row.id);
    if (!take) continue;
    for (const reading of take.readings) choose(row, reading.readingId, analysis.sentences[reading.sentenceIndex]!.words);
  }
  await h.save(document);
  return { analysis, rows: document.activeDraft.blocks.map(row => row.id) };
}

it("starts at an opening missing sentence until the editor picks a row", async () => {
  const h = await takesFixture(false, { playbackRows: [
    { text: "This opening still needs a take." },
    { text: "The first camera rolled.", frames: 96 },
  ] });
  let page: Page | undefined;
  try {
    const { analysis } = await choosePublished(h);
    page = await open(h, analysis.recordings);
    const p = page, dialog = allPlayer(p);
    expect(await p.locator("[data-takes-selected] .takes-row-button").getAttribute("aria-label")).toBe("Show takes for row 2");
    await p.getByRole("button", { name: "Play all from the start to the end of the script" }).press("Enter");
    await expect.poll(() => dialog.locator(".takes-player-missing").innerText()).toContain("This opening still needs a take.");
    expect(await currentRow(p).getAttribute("title")).toBe("Row 1");
    await p.keyboard.press("Escape");
    await exact(p, "Show takes for row 2").press("Enter");
    await p.getByRole("button", { name: "Play all from row 2 to the end of the script" }).press("Enter");
    await expect.poll(() => dialog.locator(".takes-player-now").textContent()).toContain("Row 2");
  } finally { await page?.context().close(); await h.stop(); }
});

it("shows the whole script clock and sizes the highlight by playback duration", async () => {
  const h = await takesFixture(false, { playbackRows: [
    { text: "The first camera rolled.", frames: 72 },
    { text: "The second camera rolled.", frames: 144 },
  ] });
  let page: Page | undefined;
  try {
    const { analysis } = await choosePublished(h);
    page = await open(h, analysis.recordings);
    const p = page, dialog = allPlayer(p), time = dialog.locator(".takes-player-time");
    await startAll(p).press("Enter");
    await expect.poll(() => time.textContent()).toBe("0:00 / 0:09");
    await dialog.getByRole("button", { name: "Pause", exact: true }).click();
    await dialog.getByRole("button", { name: "Next row", exact: true }).press("Enter");
    await expect.poll(() => time.textContent()).toBe("0:03 / 0:09");
    const widths = await dialog.locator(".takes-all-progress span").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
    expect(widths[1]! / widths[0]!).toBeCloseTo(2, 1);
    expect(await currentRow(p).count()).toBe(1);
    expect(await currentRow(p).getAttribute("title")).toBe("Row 2");
  } finally { await page?.context().close(); await h.stop(); }
});

it.each([1, 2])("preserves a playing row after %i lost takes refresh responses", async (failures) => {
  const h = await takesFixture(false, { playbackRows: [
    { text: "The first camera rolled.", frames: 320 },
    { text: "The second camera rolled.", frames: 96 },
  ] });
  let page: Page | undefined, editor: Page | undefined;
  try {
    const { analysis, rows } = await choosePublished(h);
    const { revision } = await h.saved();
    page = await open(h, analysis.recordings);
    editor = await browser.newPage();
    await editor.context().addCookies([{ name: "qa_account", value: h.cookies.editor!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    await editor.goto(h.origin + "/next/?project=" + h.projectId + "&panel=closed");
    await editor.locator('#next-frame[data-state="ready"]').waitFor();
    const p = page, dialog = allPlayer(p);
    let dropped = 0;
    await p.route(url => url.pathname.endsWith("/presenter-recordings/takes") && !url.searchParams.has("play") &&
      Number(url.searchParams.get("expectedRevision")) > revision, route => {
      if (dropped >= failures) return route.continue();
      dropped++;
      return route.abort();
    });
    await startAll(p).press("Enter");
    await expect.poll(() => playhead(p)).toBeGreaterThan(5);
    const beforeEdit = await playhead(p);
    await caret(editor, rows[1]!, 4, 10);
    await editor.keyboard.insertText("other");
    await continueRecordedEdit(editor);
    const status = p.locator(".takes-bar-status");
    if (failures === 2) {
      await expect.poll(() => status.textContent()).toContain("Press Resume to try again.");
      expect(await currentRow(p).getAttribute("title")).toBe("Row 1");
      expect(await playhead(p)).toBeGreaterThanOrEqual(beforeEdit);
      await dialog.getByRole("button", { name: "Resume", exact: true }).press("Enter");
    }
    await expect.poll(() => status.textContent()).toContain("Presenter takes are up to date");
    expect(dropped).toBe(failures);
    await expect.poll(() => playhead(p)).toBeGreaterThan(beforeEdit);
    expect(await currentRow(p).getAttribute("title")).toBe("Row 1");
  } finally {
    await editor?.context().close();
    await page?.context().close();
    await h.stop();
  }
});

it("plays cached narration for only the unchanged neighboring sentence", async () => {
  const spoken: string[] = [];
  const h = await takesFixture(false, {
    playbackRows: [
      { text: "The gate opened. The last light faded." },
      { text: "The camera rolled.", frames: 96 },
    ],
    voice: { id: "synthetic-neighbors", async speak(words, path) {
      spoken.push(words);
      await writeFile(path, audio);
    } },
  });
  let page: Page | undefined, editor: Page | undefined;
  try {
    const { analysis, rows } = await choosePublished(h);
    const plan = "/authoring/projects/" + h.projectId + "/preview-plan";
    await expect.poll(async () => (await (await h.request(plan, "owner")).json() as { preparing: number }).preparing).toBe(0);
    expect(spoken).toHaveLength(2);
    editor = await browser.newPage();
    await editor.context().addCookies([{ name: "qa_account", value: h.cookies.editor!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    await editor.goto(h.origin + "/next/?project=" + h.projectId + "&panel=closed");
    await editor.locator('#next-frame[data-state="ready"]').waitFor();
    const { revision } = await h.saved();
    await caret(editor, rows[0]!, 4, 8);
    await editor.keyboard.insertText("door");
    await expect.poll(async () => (await h.saved()).revision).toBeGreaterThan(revision);
    page = await open(h, analysis.recordings);
    const p = page, slate = allPlayer(p).locator(".takes-player-missing");
    const routes: string[] = [];
    p.on("request", request => routes.push(new URL(request.url()).pathname));
    await startAll(p).press("Enter");
    await expect.poll(() => slate.innerText()).toMatch(/The door opened\.[\s\S]*Silent slate/u);
    await expect.poll(() => slate.innerText()).toMatch(/The last light faded\.[\s\S]*Temp narration/u);
    await expect.poll(() => routes.some(path => path.includes("/preview-plan/cached/audio/"))).toBe(true);
    expect(routes.filter(path => /provider|narration|\/preview-plan(?:\/from\/[^/]+)?$/iu.test(path))).toEqual([]);
    expect(spoken).toHaveLength(2);
  } finally {
    await editor?.context().close();
    await page?.context().close();
    await h.stop();
  }
});

it("starts in hand, holds the current row on click, and plays cached speech, an offline gap and a live rewrite in order", async () => {
  const spoken: string[] = [];
  const h = await takesFixture(false, {
    playbackRows: [
      { text: "The entrance closed.", frames: 28 },
      { text: "The gate opened. The last light faded.", frames: 96 },
      { text: "The second camera rolled.", frames: 42, otherDay: true },
      { text: "The motor stopped beside a large old gate.", frames: 48 },
      { text: "The boat arrived.", frames: 42 },
    ],
    voice: { id: "synthetic-presenter", async speak(words, path) {
      spoken.push(words);
      const bytes = Buffer.from(audio.subarray(0, 44 + words.split(" ").length * 48000 * 2));
      bytes.writeUInt32LE(bytes.length - 8, 4);
      bytes.writeUInt32LE(bytes.length - 44, 40);
      await writeFile(path, bytes);
    } },
  });
  let page: Page | undefined, editor: Page | undefined;
  try {
    const { analysis, rows } = await choosePublished(h);
    const plan = "/authoring/projects/" + h.projectId + "/preview-plan";
    await expect.poll(async () => (await (await h.request(plan, "owner")).json() as { preparing: number }).preparing).toBe(0);
    expect(spoken).toHaveLength(5);
    const offline = analysis.recordings.find(recording => recording.shotOn === "2026-12-08")!.recordingId;
    page = await open(h, analysis.recordings, new Set([offline]));
    editor = await browser.newPage();
    await editor.context().addCookies([{ name: "qa_account", value: h.cookies.editor!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    await editor.goto(h.origin + "/next/?project=" + h.projectId + "&panel=closed");
    await editor.locator('#next-frame[data-state="ready"]').waitFor();
    await caret(editor, rows[3]!, 4, 9);

    const p = page, dialog = allPlayer(p), now = dialog.locator(".takes-player-now");
    const requests: string[] = [];
    p.on("request", request => requests.push(new URL(request.url()).pathname));
    await exact(p, "Show takes for row 2").click();
    await startAll(p).click();
    await expect.poll(() => currentRow(p).getAttribute("title")).toBe("Row 2");
    await expect.poll(() => playhead(p)).toBeGreaterThan(10);
    const beforeEdit = await playhead(p);
    await editor.keyboard.insertText("engine");
    await continueRecordedEdit(editor);
    await expect.poll(() => p.locator(".takes-bar-status").textContent()).toContain("Presenter takes are up to date");
    await expect.poll(() => now.textContent()).toContain("from Take 1");
    expect(await currentRow(p).getAttribute("title")).toBe("Row 2");
    expect(await playhead(p)).toBeGreaterThanOrEqual(beforeEdit);
    await take(p, 1, 1).click();
    await dialog.getByRole("button", { name: "Resume", exact: true }).waitFor();
    expect(await dialog.locator("header strong").textContent()).toBe("Play all · paused");
    await p.getByText("❚❚ Paused here").waitFor();
    expect(await p.locator("[data-takes-held]").getAttribute("data-rowband")).toBe(rows[1]);
    const paused = await playhead(p);
    expect(paused).toBeGreaterThan(4);
    await expect.poll(() => p.locator(".takes-choice-menu").isVisible()).toBe(true);
    expect(await playhead(p)).toBe(paused);
    await p.keyboard.press("Space");
    await expect.poll(() => playhead(p)).toBeGreaterThan(paused);

    const slate = dialog.locator(".takes-player-missing");
    await expect.poll(() => slate.isVisible()).toBe(true);
    expect(await slate.innerText()).toContain("The last light faded.");
    expect(await slate.innerText()).toContain("Temp narration");
    await expect.poll(() => requests.some(path => path.includes("/preview-plan/cached/audio/"))).toBe(true);
    await expect.poll(() => now.textContent()).toContain("Recording not on this computer");
    expect(await currentRow(p).getAttribute("title")).toBe("Row 3");
    await expect.poll(() => slate.isVisible()).toBe(true);
    expect(await slate.innerText()).toContain("The engine stopped");
    expect(await slate.innerText()).toContain("Silent slate");
    expect(await currentRow(p).getAttribute("title")).toBe("Row 4");
    await expect.poll(() => currentRow(p).getAttribute("title")).toBe("Row 5");
    await expect.poll(async () => (await probeFrame(p))?.color).toBe("red");
    expect(await dialog.locator('.takes-all-progress [aria-current]').count()).toBe(1);
    expect(await p.locator("[data-takes-selected]").getAttribute("data-rowband")).toBe(rows[4]);
    await dialog.waitFor({ state: "detached" });
    expect(requests.filter(path => /provider|narration|\/preview-plan(?:\/from\/[^/]+)?$/iu.test(path))).toEqual([]);
    expect(spoken).toHaveLength(5);
  } finally {
    await editor?.context().close();
    await page?.context().close();
    await h.stop();
  }
});

it("uses the active sentence and supports keyboard retry, pause, resume and stop", async () => {
  const h = await takesFixture(false, { choices: true });
  let page: Page | undefined;
  try {
    const { analysis } = await choosePublished(h);
    page = await open(h, analysis.recordings);
    const p = page, dialog = allPlayer(p);
    let refused = false;
    await p.route("**/presenter-recordings/takes?*", route => {
      if (!refused && new URL(route.request().url()).searchParams.get("play") === "current") {
        refused = true;
        return route.fulfill({ status: 503 });
      }
      return route.continue();
    });
    await take(p, 1, 3).press("Enter");
    const start = p.getByRole("button", { name: "Play all from row 1, sentence 3 to the end of the script" });
    await start.press("Enter");
    await dialog.getByText("This reading can’t be played at these cuts.").waitFor();
    await p.keyboard.press("Space");
    await expect.poll(() => dialog.locator(".takes-player-now").textContent()).toContain("Sentence 3 of 5");
    await p.keyboard.press("Space");
    await dialog.getByRole("button", { name: "Resume", exact: true }).waitFor();
    const paused = await playhead(p);
    await p.keyboard.press("Space");
    await expect.poll(() => playhead(p)).toBeGreaterThan(paused);
    await p.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(await startAll(p).evaluate(node => node === document.activeElement)).toBe(true);
  } finally { await page?.context().close(); await h.stop(); }
});

it("retries after a failed saved-head refresh and stops when recordings open", async () => {
  const h = await takesFixture(false, { choices: true });
  let page: Page | undefined;
  try {
    const { analysis } = await choosePublished(h);
    page = await open(h, analysis.recordings);
    const p = page, dialog = allPlayer(p);
    let stale = false, refused = false;
    await p.route("**/presenter-recordings/takes?*", route => {
      if (!stale && new URL(route.request().url()).searchParams.get("play") === "current") {
        stale = true;
        return route.fulfill({ status: 409 });
      }
      return route.continue();
    });
    await p.route("**/authoring/projects/*/document", route => {
      if (stale && !refused && route.request().method() === "GET") {
        refused = true;
        return route.fulfill({ status: 503 });
      }
      return route.continue();
    });
    await startAll(p).press("Enter");
    await dialog.getByText("The script changed. Press Resume to try again.").waitFor();
    expect(refused).toBe(true);
    await dialog.getByRole("button", { name: "Resume", exact: true }).press("Enter");
    await expect.poll(() => playhead(p)).toBeGreaterThan(0);

    await exact(p, "Recordings").click();
    await p.getByRole("menuitem", { name: "Add recordings…" }).click();
    await dialog.waitFor({ state: "detached" });
    expect(await p.locator(".takes-play-all").isVisible()).toBe(false);
  } finally { await page?.context().close(); await h.stop(); }
});

it("keeps the playing row through two saves that supersede a takes refresh", async () => {
  const h = await takesFixture(false, { playbackRows: [
    { text: "The first camera rolled.", frames: 320 },
    { text: "The second camera rolled.", frames: 44 },
  ] });
  let page: Page | undefined, editor: Page | undefined;
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  try {
    const { analysis, rows } = await choosePublished(h);
    const { revision } = await h.saved();
    page = await open(h, analysis.recordings);
    editor = await browser.newPage();
    await editor.context().addCookies([{ name: "qa_account", value: h.cookies.editor!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    await editor.goto(h.origin + "/next/?project=" + h.projectId + "&panel=closed");
    await editor.locator('#next-frame[data-state="ready"]').waitFor();
    const p = page, dialog = allPlayer(p);
    const firstRefresh = (url: URL) => url.pathname.endsWith("/presenter-recordings/takes") &&
      !url.searchParams.has("play") && url.searchParams.get("expectedRevision") === String(revision + 1);
    let held = false;
    await p.route(firstRefresh, async route => {
      held = true;
      await gate;
      await route.continue();
    });
    await startAll(p).press("Enter");
    await expect.poll(() => playhead(p)).toBeGreaterThan(0);
    await caret(editor, rows[1]!, 4, 10);
    await editor.keyboard.insertText("other");
    await continueRecordedEdit(editor);
    await expect.poll(() => held).toBe(true);
    // The first save made this sentence temporary voiceover. The second
    // edit can save directly while the player's older refresh is still held.
    await caret(editor, rows[1]!, "The other".length);
    await editor.keyboard.insertText(" studio");
    await expect.poll(async () => (await h.saved()).revision).toBe(revision + 2);
    expect(await editor.getByRole("region", { name: "Recorded sentence edit" }).count()).toBe(0);
    const conflict = p.waitForResponse(response => firstRefresh(new URL(response.url())) && response.status() === 409);
    release();
    await conflict;
    await expect.poll(() => p.locator(".takes-bar-status").textContent()).toContain("Presenter takes are up to date");
    expect(await currentRow(p).getAttribute("title")).toBe("Row 1");
    const at = await playhead(p);
    await expect.poll(() => playhead(p)).toBeGreaterThan(at);
    await dialog.getByRole("button", { name: "Pause", exact: true }).waitFor();
  } finally {
    release();
    await editor?.context().close();
    await page?.context().close();
    await h.stop();
  }
});

it("plays the next surviving row when a deleted playing row ends during refresh", async () => {
  const h = await takesFixture(false, { playbackRows: [
    { text: "The first camera rolled.", frames: 120 },
    { text: "The second camera rolled.", frames: 44 },
    { text: "The last camera rolled.", frames: 44 },
  ] });
  let page: Page | undefined, editor: Page | undefined;
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  try {
    const { analysis, rows } = await choosePublished(h);
    const { revision } = await h.saved();
    page = await open(h, analysis.recordings);
    editor = await browser.newPage();
    await editor.context().addCookies([{ name: "qa_account", value: h.cookies.editor!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    await editor.goto(h.origin + "/next/?project=" + h.projectId + "&panel=closed");
    await editor.locator(`[data-prose="${rows[0]}"]`).hover();
    await editor.locator(`[data-rowmenu="${rows[0]}"]`).click();
    editor.on("dialog", dialog => { void dialog.accept(); });
    const p = page;
    let held = false;
    await p.route(url => url.pathname.endsWith("/presenter-recordings/takes") &&
      !url.searchParams.has("play") && Number(url.searchParams.get("expectedRevision")) > revision, async route => {
      held = true;
      await gate;
      await route.continue();
    });
    await startAll(p).press("Enter");
    await expect.poll(() => playhead(p)).toBeGreaterThan(0);
    await editor.locator('[data-cmt-rm-item="delete"]').click();
    await continueRecordedEdit(editor);
    await expect.poll(() => held).toBe(true);
    await expect.poll(() => playhead(p)).toBeCloseTo(100, 2);
    release();
    const selected = p.locator("[data-takes-selected]");
    await expect.poll(() => selected.getAttribute("data-rowband")).toBe(rows[1]);
    await expect.poll(() => playhead(p)).toBeGreaterThan(0);
    expect(await selected.getAttribute("data-rowband")).toBe(rows[1]);
    await expect.poll(() => selected.getAttribute("data-rowband")).toBe(rows[2]);
    await allPlayer(p).waitFor({ state: "detached" });
  } finally {
    release();
    await editor?.context().close();
    await page?.context().close();
    await h.stop();
  }
});

it("follows only the rows in the shoot-day filter", async () => {
  const h = await takesFixture(false, { playbackRows: [
    { text: "The first camera rolled.", frames: 44 },
    { text: "The second camera rolled.", frames: 44, otherDay: true },
    { text: "The last camera rolled.", frames: 44 },
  ] });
  let page: Page | undefined;
  try {
    const { analysis, rows } = await choosePublished(h);
    page = await open(h, analysis.recordings);
    const p = page;
    const requested: string[] = [];
    p.on("request", request => {
      const url = new URL(request.url());
      const row = url.searchParams.get("rowId");
      if (row && url.searchParams.get("play") === "current") requested.push(row);
    });
    await exact(p, "Recordings").click();
    await p.getByRole("menuitemradio", { name: /14 Dec/u }).click();
    await startAll(p).press("Enter");
    await expect.poll(() => currentRow(p).getAttribute("title")).toBe("Row 1");
    await expect.poll(() => currentRow(p).getAttribute("title")).toBe("Row 3");
    expect(await allPlayer(p).locator(".takes-all-progress > span").count()).toBe(2);
    await expect.poll(() => allPlayer(p).locator(".takes-player-time").textContent()).toMatch(/\/ 0:03$/u);
    await allPlayer(p).waitFor({ state: "detached" });
    expect(requested).toEqual([rows[0], rows[2]]);
  } finally { await page?.context().close(); await h.stop(); }
});

it("releases each row's video and sound across 40 rows with one audio context", async () => {
  const h = await takesFixture(false, { playbackRows: Array.from({ length: 40 }, () => ({ text: "Ready.", frames: 6 })) });
  let page: Page | undefined;
  try {
    const { analysis, rows } = await choosePublished(h);
    page = await open(h, analysis.recordings);
    const p = page;
    const requested: string[] = [];
    p.on("request", request => {
      const url = new URL(request.url());
      const row = url.searchParams.get("rowId");
      if (row && url.searchParams.get("play") === "current") requested.push(row);
    });
    const inspect = await p.evaluateHandle(() => {
      const videos = new Set<HTMLVideoElement>();
      const activeSound = new Set<AudioBufferSourceNode>();
      const start = Object.getOwnPropertyDescriptor(AudioBufferSourceNode.prototype, "start")?.value as typeof AudioBufferSourceNode.prototype.start;
      const disconnect = Object.getOwnPropertyDescriptor(AudioNode.prototype, "disconnect")?.value as typeof AudioNode.prototype.disconnect;
      AudioBufferSourceNode.prototype.start = function (...args) {
        activeSound.add(this);
        start.apply(this, args);
      };
      Object.defineProperty(AudioNode.prototype, "disconnect", { value(this: AudioNode, ...args: unknown[]) {
        if (this instanceof AudioBufferSourceNode) activeSound.delete(this);
        return Reflect.apply(disconnect, this, args) as unknown;
      } });
      let peakVideos = 0, peakSound = 0, videoLoads = 0, soundStarts = 0;
      const track = () => {
        for (const video of document.querySelectorAll<HTMLVideoElement>(".takes-player video[src]")) {
          if (!videos.has(video)) videoLoads++;
          videos.add(video);
        }
        for (const video of videos) if (!video.hasAttribute("src")) videos.delete(video);
        peakVideos = Math.max(peakVideos, videos.size);
        peakSound = Math.max(peakSound, activeSound.size);
        if (activeSound.size) soundStarts++;
      };
      const observer = new MutationObserver(track);
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
      const interval = window.setInterval(track, 40);
      return { results() {
        track();
        observer.disconnect();
        window.clearInterval(interval);
        const { contexts } = (window as Window & { presenterProbe?: AudioProbe }).presenterProbe!;
        return { peakVideos, peakSound, videoLoads, soundStarts, videos: videos.size, sound: activeSound.size, contexts: contexts.map(context => context.state) };
      } };
    });
    await startAll(p).press("Enter");
    await expect.poll(() => requested.length, { timeout: 45_000 }).toBe(40);
    await allPlayer(p).waitFor({ state: "detached" });
    expect(requested).toEqual(rows);
    const measured = await inspect.evaluate(probe => probe.results());
    expect(measured.videoLoads).toBeGreaterThanOrEqual(40);
    expect(measured.soundStarts).toBeGreaterThanOrEqual(40);
    expect(measured.peakVideos).toBe(1);
    expect(measured.peakSound).toBe(1);
    expect(measured).toMatchObject({ videos: 0, sound: 0, contexts: ["closed"] });
  } finally { await page?.context().close(); await h.stop(); }
});

it("previews the framing fix across a saved cut and applies it as hand framing in one Undo", async () => {
  const h = await takesFixture(false, { choices: true });
  let page: Page | undefined;
  try {
    const analysis = await h.publish(0);
    const { document } = await h.saved();
    const row = narrationRow(document, 0);
    for (const [index, sentence] of analysis.sentences.entries()) {
      const take = analysis.takes[index === 1 || index === 2 ? 1 : 0]!;
      const reading = take.readings.find(reading => reading.sentenceIndex === index)!;
      choose(row, reading.readingId, sentence.words);
    }
    await h.save(document);
    const before = await h.saved();
    page = await open(h, analysis.recordings);
    const p = page;
    await p.getByRole("button", { name: /^To fix \d+$/u }).click();
    await p.getByRole("menuitemradio", { name: "Jump cuts 2" }).click();
    await exact(p, "Next issue").click();
    const dock = p.getByRole("region", { name: "Jump cut after 1", exact: true });
    await dock.getByRole("button", { name: "Tight after", exact: true }).waitFor();
    await expect.poll(() => dock.locator("video").first().evaluate(video => video.style.visibility)).toBe("visible");
    await dock.getByRole("button", { name: "Preview", exact: true }).click();
    await expect.poll(() => player(p).getByRole("button", { name: "Apply", exact: true }).isEnabled()).toBe(true);
    expect(await h.saved()).toEqual(before);
    await expect.poll(async () => (await probeFrame(p))?.zoom).toBe("matrix(2, 0, 0, 2, 0, 0)");
    await dock.getByRole("button", { name: "Tight before", exact: true }).click();
    expect(await player(p).count()).toBe(0);
    await dock.getByRole("button", { name: "Preview", exact: true }).click();
    await expect.poll(() => player(p).locator("header strong").textContent()).toContain("Tight before");
    await expect.poll(() => player(p).getByRole("button", { name: "Apply", exact: true }).isEnabled()).toBe(true);
    await dock.getByRole("button", { name: "Tight after", exact: true }).click();
    await dock.getByRole("button", { name: "Apply", exact: true }).click();
    const fixed = p.getByRole("region", { name: "Join after 1", exact: true });
    await fixed.getByText("Take 2 · Tight", { exact: true }).waitFor();
    await expect.poll(() => fixed.locator("video").last().evaluate(video => video.style.scale)).toBe("2");
    expect(narrationRow((await h.saved()).document, 0).primaryVisualSequence!.slots)
      .toContainEqual(expect.objectContaining({ payload: { kind: "on_camera", presenterChoiceId: null, framing: "tight" } }));
    const reopened = await open(h, analysis.recordings);
    try {
      await exact(reopened, "Join after 1").click();
      await reopened.getByRole("region", { name: "Join after 1", exact: true })
        .getByRole("button", { name: "Play cut", exact: true }).click();
      await expect.poll(() => player(reopened).locator(".takes-player-warning").textContent()).toBe("✓ Ordinary join");
    } finally { await reopened.context().close(); }
    await fixed.getByRole("button", { name: "Undo", exact: true }).click();
    await dock.getByRole("button", { name: "Preview", exact: true }).waitFor();
    expect(serializeAuthoringDocumentV2((await h.saved()).document)).toBe(serializeAuthoringDocumentV2(before.document));
  } finally {
    await page?.context().close();
    await h.stop();
  }
});

it("auditions the alternate in Tight and saves the reading and hand framing in one Undo", async () => {
  const h = await takesFixture(false, { choices: true });
  let page: Page | undefined;
  try {
    const analysis = await h.publish(0);
    const { document } = await h.saved();
    const row = narrationRow(document, 0);
    for (const reading of analysis.takes[0]!.readings) choose(row, reading.readingId, analysis.sentences[reading.sentenceIndex]!.words);
    await h.save(document);
    await h.documents.patchSetting(h.projectId, h.actors.owner!, {
      baseSettingsRevision: 0, clientMutationId: randomUUID(), setting: "allowJumpCuts", value: true,
    });
    const before = await h.saved();
    page = await open(h, analysis.recordings);
    const p = page, dialog = player(p);
    await take(p, 2, 2).click();
    await take(p, 2, 3).click({ modifiers: ["Shift"] });
    await exact(p, "Play in row").click();
    await expect.poll(() => dialog.locator(".takes-player-warning").textContent()).toContain("Jump cut after sentence 1, after sentence 3");
    await exact(p, "Preview Tight").click();
    await expect.poll(() => dialog.locator(".takes-player-warning").textContent()).toBe("✓ No jump cuts");
    await exact(p, "Cancel").click();
    await exact(p, "Preview Tight").waitFor();
    await expect.poll(() => dialog.locator(".takes-player-warning").textContent()).toContain("Jump cut after sentence 1, after sentence 3");
    expect(await h.saved()).toEqual(before);
    await exact(p, "Preview Tight").click();
    await exact(p, "Use with Tight").click();
    await p.getByText("Presenter choice saved.", { exact: true }).waitFor();
    await expect.poll(async () => narrationRow((await h.saved()).document, 0).presenterReadings?.map(reading => reading.readingId))
      .toEqual(expect.arrayContaining(analysis.takes[1]!.readings.slice(0, 2).map(reading => reading.readingId)));
    expect(narrationRow((await h.saved()).document, 0).primaryVisualSequence!.slots)
      .toContainEqual(expect.objectContaining({ payload: { kind: "on_camera", presenterChoiceId: null, framing: "tight" } }));
    await p.keyboard.press("Control+z");
    await expect.poll(async () => serializeAuthoringDocumentV2((await h.saved()).document))
      .toBe(serializeAuthoringDocumentV2(before.document));
  } finally { await page?.context().close(); await h.stop(); }
});
