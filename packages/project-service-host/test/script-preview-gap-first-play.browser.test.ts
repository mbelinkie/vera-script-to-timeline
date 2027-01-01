import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import type { PreviewPlanV2 } from "@vera/contracts/preview-plan-v2";
import { readWavHead } from "../browser/next/script-preview-player.js";
import { snapshotResearchCandidateV2 } from "@vera/contracts/authoring-v2";
import { researchCandidate, researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import { accountFixture } from "./account-fixture.js";
import { caret, narration } from "./next-live-studio.js";
import { toneVoice } from "./script-preview-panel-fixture.js";
import type { AuthoringResearchCatalog } from "../src/authoring.js";

const execute = promisify(execFile);
const cwd = fileURLToPath(new URL("../../../", import.meta.url));
const manifest = `
import hashlib,json,sys
from pathlib import Path
from vera_timeline_agent.research_cut_binding import cut_identity
pin=json.loads(sys.argv[1]); directory=Path(sys.argv[2]); artifacts=[]
for file in sorted(directory.iterdir()):
    data=file.read_bytes()
    artifacts.append({"name":file.name,"sha256":hashlib.sha256(data).hexdigest(),"byteSize":len(data)})
record={**cut_identity(pin),"clipVersion":pin["clipVersion"],"artifacts":artifacts}
(directory/(pin["clipId"]+".json")).write_text(json.dumps(record))
`;
type Scheduled = { when: number; offset: number; duration: number; peak: number };

it.each([["account", 96, false], ["enrolled", 96, false], ["account", 100, false], ["enrolled", 100, false],
  ["account", 96, true], ["enrolled", 96, true]] as const)(
  "#2569/#2570 first Play through real %s requests (%i source frames, reopened saved row=%s)", async (mode, sourceFrames, freshSaved) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "vera-preview-gap-")));
  let h: Awaited<ReturnType<typeof accountFixture>> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let release!: () => void;
  const bindingGate = new Promise<void>(resolve => { release = resolve; });
  let releaseAudio!: () => void;
  const audioGate = new Promise<void>(resolve => { releaseAudio = resolve; });
  let releasePrepare!: () => void;
  const prepareGate = new Promise<void>(resolve => { releasePrepare = resolve; });
  try {
    const candidate = researchCandidate(), sourceSeconds = sourceFrames / 24;
    // Research logs integer milliseconds; the decoded source clock is exactly 24 fps.
    candidate.selection.exportEndMs = candidate.selection.exportStartMs + Math.round(sourceSeconds * 1000);
    const pin = snapshotResearchCandidateV2(candidate);
    const seed = researchStashFixture(false).doc;
    seed.projectId = randomUUID(); seed.id = randomUUID();
    const rows = [narration("Start with the shoreline."), narration("Now the narration continues.")];
    rows.forEach((row, index) => { row.orderKey = `row-${index}`; row.tokens.forEach(token => { token.spoken = true; }); });
    seed.activeDraft.blocks = rows;
    const exportRoot = join(root, "exports"), folder = join(exportRoot, `${candidate.id}-v${candidate.version}`);
    const mediaRoot = join(root, "project-media"), cacheRoot = join(root, "preview-cache");
    await mkdir(folder, { recursive: true }); await mkdir(mediaRoot);
    await execute("ffmpeg", ["-v", "error", "-nostdin", "-f", "lavfi", "-i", `color=c=0x2362ac:s=320x180:r=24:d=${sourceSeconds}`,
      "-f", "lavfi", "-i", `sine=frequency=780:sample_rate=48000:duration=${sourceSeconds}`, "-t", String(sourceSeconds), "-c:v", "libx264", "-pix_fmt", "yuv420p",
      "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
      "-c:a", "aac", "-movflags", "+faststart", join(folder, candidate.id + ".mp4")]);
    await writeFile(join(folder, candidate.id + ".en.srt"), "1\n00:00:00,500 --> 00:00:03,500\nSynthetic narration gap\n");
    const python = process.env.VERA_PROOF_PYTHON ?? join(cwd, ".venv/bin/python");
    await execute(python, ["-c", manifest, JSON.stringify(pin), folder], { cwd, env: { ...process.env, PYTHONPATH: join(cwd, "python") } });
    const catalog: AuthoringResearchCatalog = {
      projects: () => Promise.resolve([{ id: candidate.projectId, name: "Synthetic Research" }]),
      clips: () => Promise.resolve([candidate]), placementCatalog: () => Promise.resolve({ clips: [candidate], plainClips: [] }),
      clip: (project, id) => {
        if (project !== candidate.projectId || id !== candidate.id) return Promise.reject(Error("Outside synthetic fixture"));
        return Promise.resolve(structuredClone(candidate));
      },
    };
    const researchMedia = { projectId: seed.projectId, mediaRoot, exportRoot, cwd, python };
    h = await accountFixture(false, undefined, undefined, mode === "enrolled" ? { catalog, media: () => researchMedia } : undefined,
      undefined, undefined, undefined, undefined, mode === "enrolled", undefined, undefined,
      { accountResearchCatalog: () => catalog, researchMedia, scriptPreview: { ...researchMedia, cacheRoot } }, seed, undefined, toneVoice());
    browser = await chromium.launch({ args: ["--autoplay-policy=document-user-activation-required"] });
    const errors: string[] = [];
    let reopened = false, prepareRequested = false;
    let binds = 0, bindStatus: number | undefined, mediaStatus: number | undefined, audioRequested = false;
    let latestPlan: PreviewPlanV2 | undefined;
    let verifiedRate: unknown, pcmSamples: number | undefined;
    const openPage = async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 800 } });
      if (mode === "account") await context.addCookies([{ name: "qa_account", value: h!.cookies.owner!.split("=")[1]!, url: h!.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(() => {
        const starts: Scheduled[] = [];
        Object.assign(window, { gapAudioStarts: starts });
        const start = Object.getOwnPropertyDescriptor(AudioBufferSourceNode.prototype, "start")!.value as AudioBufferSourceNode["start"];
        AudioBufferSourceNode.prototype.start = function(when = 0, offset = 0, duration?: number) {
          const buffer = this.buffer!;
          let peak = 0;
          for (const sample of buffer.getChannelData(0)) peak = Math.max(peak, Math.abs(sample));
          starts.push({ when, offset, duration: duration ?? buffer.duration - offset, peak });
          return start.call(this, when, offset, duration);
        };
      });
      page.on("response", response => {
        const request = response.request();
        if (response.url().includes("/preview-plan") && response.ok()) {
          void response.json().then((answer: { plan?: PreviewPlanV2 }) => { if (answer.plan) latestPlan = answer.plan; }).catch(() => {});
        }
        if (response.url().endsWith("/authoring/research-media") && request.method() === "POST" && (request.postDataJSON() as { action?: string } | null)?.action === "bind") bindStatus = response.status();
        if (response.url().endsWith("/authoring/script-preview-media") && request.method() === "POST") {
          if ((request.postDataJSON() as { action?: string } | null)?.action === "prepare") mediaStatus = response.status();
          if (response.ok()) void response.json().then((answer: { sourceFrameRate?: unknown }) => {
            if (answer.sourceFrameRate) verifiedRate = answer.sourceFrameRate;
          }).catch(() => {});
        }
        if (response.status() === 206 && response.url().endsWith("/sound") && request.headers()["range"]?.startsWith("bytes=0-")) {
          void response.body().then(bytes => {
            const wav = readWavHead(Uint8Array.from(bytes).buffer);
            const total = Number(/\/(\d+)$/u.exec(response.headers()["content-range"] ?? "")?.[1]);
            if (wav && wav.sampleRate === 48000 && Number.isFinite(total))
              pcmSamples = Math.floor(Math.min(wav.dataBytes || Infinity, total - wav.dataAt) / wav.frameBytes);
          }).catch(() => {});
        }
      });
      // No API-context replay and no rewriting cookie, origin, auth or CSRF headers.
      await page.route("**/authoring/research-media", async route => {
        if (route.request().method() === "POST" && (route.request().postDataJSON() as { action?: string } | null)?.action === "bind") { binds++; await bindingGate; }
        await route.continue();
      });
      await page.route("**/authoring/script-preview-media/bytes/**/sound", async route => {
        audioRequested = true;
        await audioGate;
        await route.continue();
      });
      if (reopened) await page.route("**/authoring/script-preview-media", async route => {
        if (route.request().method() === "POST" && (route.request().postDataJSON() as { action?: string } | null)?.action === "prepare") {
          prepareRequested = true;
          await prepareGate;
        }
        await route.continue();
      });
      if (mode === "enrolled") {
        await page.goto(`${h!.origin}/#launch=${h!.host.authoringLaunchCode!}`);
        await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
      }
      await page.goto(`${h!.origin}/next/?project=${h!.projectId}&panel=library`);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      return { context, page };
    };
    let { context, page } = await openPage();
    await caret(page, rows[0]!.id, 0);
    await page.locator(`[data-z41-card="${candidate.id}"] [data-fplace]`).click();
    const dialog = page.getByRole("dialog", { name: "Place in script" });
    await dialog.getByRole("radio", { name: /After/ }).first().check();
    await dialog.locator("[data-placego]").click();
    await expect.poll(() => binds, { timeout: 30_000 }).toBe(1);
    const saved = async () => (await h!.documents.getDocument(h!.projectId, h!.actors.owner!)).document;
    const placed = async () => (await saved()).activeDraft.blocks.find(row => row.type === "visual_only");
    expect(await placed()).toMatchObject({ researchGapAudioDefaultPending: true, payload: { audioPolicy: "mute" } });
    if (freshSaved) {
      // Finish the placement without opening Preview, then start with a fresh browser profile.
      release();
      await expect.poll(() => bindStatus, { timeout: 60_000 }).toBe(200);
      await expect.poll(placed, { timeout: 30_000 }).toMatchObject({ payload: { audioPolicy: "full" }, frameBinding: { loggedStartFrame: 0, loggedEndFrame: sourceFrames } });
      await context.close();
      reopened = true;
      ({ context, page } = await openPage());
    }
    await page.locator("[data-preview-toggle]").click();
    const preview = page.getByRole("region", { name: "Script preview" }), play = preview.getByRole("button", { name: "Play", exact: true });
    const frame = async () => Number(await preview.getByRole("slider").inputValue());
    const starts = () => page.evaluate(() => (window as unknown as { gapAudioStarts: Scheduled[] }).gapAudioStarts);
    const savedRowId = freshSaved ? (await placed())!.id : null;
    const savedRowStart = () => latestPlan?.rows.find(row => row.rowId === savedRowId)?.startFrame;
    if (freshSaved) {
      await expect.poll(savedRowStart).toBeDefined();
      const start = savedRowStart()!;
      await preview.getByRole("slider").fill(String(start));
      await expect.poll(frame).toBe(start);
      await expect.poll(() => prepareRequested).toBe(true);
    } else {
      await expect.poll(() => preview.getByRole("status").innerText()).toContain("Getting this clip ready");
    }
    await play.click();
    const before = await frame();
    // Measured narration may replace the estimated plan while media is held.
    // The playhead must remain at the same row's start, not an obsolete frame number.
    const heldFrame = () => freshSaved ? savedRowStart()! : before;
    await page.waitForTimeout(1400);
    await expect.poll(async () => (await frame()) - heldFrame()).toBe(0);
    expect(await starts()).toEqual([]);
    if (freshSaved) releasePrepare();
    else {
      release();
      await expect.poll(() => bindStatus, { timeout: 60_000 }).toBe(200);
      await expect.poll(placed, { timeout: 30_000 }).toMatchObject({ payload: { audioPolicy: "full" }, frameBinding: { loggedStartFrame: 0, loggedEndFrame: sourceFrames } });
    }
    await expect.poll(() => mediaStatus, { timeout: 60_000 }).toBe(200);
    await expect.poll(() => audioRequested, { timeout: 60_000 }).toBe(true);
    await page.waitForTimeout(1600);
    await expect.poll(async () => (await frame()) - heldFrame()).toBe(0);
    expect(await starts()).toEqual([]);
    releaseAudio();
    await expect.poll(async () => (await frame()) - heldFrame(), { timeout: 30_000 }).toBeGreaterThan(0);
    await expect.poll(() => play.isVisible(), { timeout: 30_000 }).toBe(true);
    const clip = (await starts()).filter(item => item.peak > 0.05 && item.peak < 0.20).sort((a,b) => a.when - b.when);
    expect(clip.length).toBeGreaterThan(0);
    expect(clip[0]!.offset).toBeCloseTo(0, 3);
    await expect.poll(() => verifiedRate).toEqual({ numerator: 24, denominator: 1 });
    await expect.poll(() => pcmSamples).toBe(sourceFrames * 2000);
    expect(clip.reduce((total, item) => total + item.duration, 0)).toBeCloseTo(sourceSeconds, 4);
    for (let i = 1; i < clip.length; i++) expect(clip[i]!.when).toBeCloseTo(clip[i-1]!.when + clip[i-1]!.duration, 3);
    // Exercise the same real whole-file clip in row-only playback, then seek into its tail.
    // 100 frames at 24 fps have 200000 samples, not the 200016 implied by the 4167 ms log.
    const rowId = (await placed())!.id;
    await expect.poll(() => latestPlan?.rows.find(row => row.rowId === rowId)?.endFrame).toBeDefined();
    const clipRow = latestPlan!.rows.find(row => row.rowId === rowId)!;
    expect(clipRow.endFrame - clipRow.startFrame).toBe(sourceFrames);
    const slider = preview.getByRole("slider");
    await slider.fill(String(clipRow.startFrame));
    await expect.poll(frame).toBe(clipRow.startFrame);
    const prior = (await starts()).length;
    await preview.getByRole("button", { name: "Play this row only" }).click();
    await expect.poll(frame, { timeout: 30_000 }).toBeGreaterThan(clipRow.startFrame);
    await expect.poll(() => play.isVisible(), { timeout: 30_000 }).toBe(true);
    expect(await frame()).toBe(clipRow.endFrame);
    const rowOnly = (await starts()).slice(prior).filter(item => item.peak > 0.05 && item.peak < 0.20);
    expect(rowOnly.length).toBeGreaterThan(0);
    expect(rowOnly[0]!.offset).toBeCloseTo(0, 3);
    expect(rowOnly.reduce((total, item) => total + item.duration, 0)).toBeCloseTo(sourceSeconds, 4);
    await slider.fill(String(clipRow.startFrame + 48));
    const beforeSeek = (await starts()).length;
    await play.click();
    await expect.poll(frame, { timeout: 30_000 }).toBeGreaterThan(clipRow.endFrame);
    await expect.poll(() => play.isVisible(), { timeout: 30_000 }).toBe(true);
    const tail = (await starts()).slice(beforeSeek).filter(item => item.peak > 0.05 && item.peak < 0.20);
    expect(tail.length).toBeGreaterThan(0);
    expect(tail[0]!.offset).toBeCloseTo(2.002, 3);
    expect(tail.reduce((total, item) => total + item.duration, 0)).toBeCloseTo(sourceSeconds - 2.002, 3);
    expect(binds).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    release(); releaseAudio(); releasePrepare();
    try { await browser?.close(); } finally { try { await h?.stop(); } finally { await rm(root, { recursive: true, force: true }); } }
  }
}, 240_000);
