import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { PresenterAnalysisV1 } from "@vera/contracts/v2";
import type { PresenterImport } from "../src/presenter-import.js";
import { choose, narrationRow, takesFixture } from "./presenter-takes-fixture.js";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const python = process.env.VERA_PROOF_PYTHON ?? join(repository, ".venv", "bin", "python");
const worker = fileURLToPath(new URL("./presenter-import-worker.py", import.meta.url));
const noise = (seconds: number, seed: number) => ["-f", "lavfi", "-i",
  `anoisesrc=d=${seconds}:r=48000:a=0.3:seed=${seed},volume=0:enable='lt(t,2.5)+gt(mod(t,3),2.4)'`];
const picture = (seconds: number) => ["-f", "lavfi", "-i", `color=s=64x36:r=25:d=${seconds}`];
// The import and sync cases also cover clips without colour tags.
const encode = ["-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-shortest"];
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
const names = { paired: "Camera.mov", sound: "Sound.wav", first: "First.wav", unused: "Unused.wav", unmatched: "Unmatched.mov", bad: "Damaged.mov" };
let browser: Browser, media: string;
beforeAll(async () => {
  browser = await chromium.launch();
  media = await realpath(await mkdtemp(join(tmpdir(), "vera-pt23-media-")));
  ffmpeg(...noise(20, 5), join(media, names.sound));
  ffmpeg(...noise(21, 5), join(media, names.first));
  ffmpeg(...picture(19), "-ss", "0.5", "-i", join(media, names.sound), "-t", "19", ...encode, join(media, names.paired));
  ffmpeg(...picture(26), ...noise(26, 77), ...encode, join(media, names.unmatched));
  ffmpeg(...noise(14, 31), join(media, names.unused));
  await writeFile(join(media, names.bad), "not media");
});
afterAll(async () => {
  await browser?.close();
  if (media) await rm(media, { recursive: true, force: true });
});

async function host(withChooser = true, missingEngine = false) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "vera-pt23-host-")));
  const root = join(dir, "import");
  await mkdir(root, { mode: 0o700 });
  vi.stubEnv("VERA_TEST_ENGINES", dir);
  const missing = join(dir, "engine-not-installed");
  if (missingEngine) {
    await writeFile(missing, "#!/bin/sh\nprintf '%s\\n' '{\"event\":\"refused\",\"code\":\"engine_missing\"}'\nexit 1\n");
    await chmod(missing, 0o700);
  }
  let picked: string[] = [];
  const h = await takesFixture(false, { imports: { root, cwd: repository, python: missingEngine ? missing : python,
    worker: [worker], ...(withChooser && { chooseFiles: () => Promise.resolve(picked) }) } });
  const path = "/projects/" + h.projectId + "/presenter-import";
  return {
    ...h, path,
    setSelection: (...selection: string[]) => { picked = selection.map(name => join(media, name)); },
    hang: () => writeFile(join(dir, "hang"), ""),
    unhang: () => rm(join(dir, "hang")),
    engineWaiting: () => existsSync(join(dir, "engine.pid")),
    runs: () => readFile(join(dir, "runs"), "utf8"),
    status: async () => {
      const response = await fetch(h.origin + "/v1" + path, { headers: { authorization: h.bearers.editor! } });
      expect(response.status).toBe(200);
      return await response.json() as Awaited<ReturnType<PresenterImport["view"]>>;
    },
    async stop() {
      await h.stop();
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function open(h: Awaited<ReturnType<typeof host>>, who: "editor" | "owner" | "viewer" = "editor") {
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, reducedMotion: "reduce" });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(h.origin + "/next/?project=" + h.projectId + "&panel=closed");
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  return page;
}

const opener = (page: Page) => page.getByRole("button", { name: /^Presenter takes/u });
const entry = (page: Page, name: string) => page.getByRole("list", { name: "Recordings", exact: true }).getByRole("listitem").filter({ hasText: name });
const recordMenu = (page: Page) => page.getByRole("button", { name: /^Recordings(?: · .*|)$/u });
async function openAddRecordings(page: Page) {
  await opener(page).click();
  await recordMenu(page).click();
  await page.getByRole("menuitem", { name: "Add recordings…" }).click();
}
async function addRecordings(page: Page) {
  await openAddRecordings(page);
  const chosen = page.waitForResponse(response => response.url().endsWith("/presenter-import/choose") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Choose files", exact: true }).click();
  const response = await chosen;
  expect(response.status(), await response.text()).toBe(200);
}
function assertFits(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector("#next-z11-row2 [data-topline2]")!.getBoundingClientRect();
    const button = document.querySelector("#next-z11-row2 [data-r32build-btn]")!.getBoundingClientRect();
    return document.documentElement.scrollWidth === innerWidth && button.right <= bar.right + 1;
  });
}

it("plays a recorded picture through the private preview route in Chromium", async () => {
  const name = "NTSC.mov";
  ffmpeg("-f", "lavfi", "-i", "color=c=black:s=64x36:r=30000/1001:d=19",
    "-ss", "0.5", "-i", join(media, names.sound), "-vf", "drawbox=c=white:t=fill:enable='gte(n,30)'", ...encode,
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
    join(media, name));
  const h = await host();
  const page = await open(h);
  try {
    h.setSelection(name, names.sound);
    await addRecordings(page);
    const files = async () => (await h.status()).files;
    await expect.poll(async () => (await files()).map(file => file.status), { timeout: 30_000 }).toEqual(["done", "done"]);
    const recording = (await files()).find(file => file.name === name)!;
    expect(recording.previewProblem).toBeNull();
    const { recordingId } = recording.published!;
    const mediaPath = `/authoring/projects/${h.projectId}/presenter-recordings/${recordingId}/preview`;
    const csrfToken = h.sessions.get(h.cookies.editor!)!.csrfToken;
    const width = await page.evaluate(async ({ mediaPath, csrfToken }) => {
      const metadata = await fetch(mediaPath, { headers: { "x-vera-csrf": csrfToken, "x-vera-authoring": "1" } });
      if (!metadata.ok) throw new Error(`Could not read presenter metadata (${metadata.status}): ${await metadata.text()}`);
      await metadata.json();
      const clip = window.document.createElement("video");
      clip.muted = true;
      window.document.body.append(clip);
      clip.src = mediaPath + "/video";
      await clip.play();
      return clip.videoWidth;
    }, { mediaPath, csrfToken });
    expect(width).toBe(64);
  } finally { await page.context().close(); await h.stop(); }
});

it("shows import and ready in the toolbar, resumes the list on reload, and stops polling when ready", async () => {
  const h = await host();
  const page = await open(h);
  try {
    let reads = 0;
    page.on("request", request => { if (request.url().endsWith(h.path) && request.method() === "GET") reads++; });
    h.setSelection(names.paired);
    await h.hang();
    const chosen = page.waitForRequest(request => request.url().endsWith(h.path + "/choose") && request.method() === "POST");
    await addRecordings(page);
    expect((await chosen).postData()).toBeNull();
    await expect.poll(h.engineWaiting).toBe(true);
    await entry(page, names.paired).getByText("Finding takes", { exact: true }).waitFor();
    expect(await assertFits(page)).toBe(true);
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: 768 });
      await page.locator(`#next-body-row[data-df-variant="${width === 1280 ? "1280x800" : "1024x768"}"]`).waitFor();
      expect(await entry(page, names.paired).getByText("Finding takes", { exact: true }).isVisible()).toBe(true);
      expect(await entry(page, names.paired).getByRole("button", { name: "Cancel", exact: true }).isVisible()).toBe(true);
    }
    await page.route("**" + h.path, route => route.fulfill({ status: 503, json: { error: "presenter_import_failed" } }), { times: 1 });
    await page.getByText("Couldn’t read the import status.", { exact: true }).waitFor();
    expect(await entry(page, names.paired).getByText("Finding takes", { exact: true }).isVisible()).toBe(true);
    await page.getByText("Couldn’t read the import status.", { exact: true }).waitFor({ state: "detached" });
    await page.reload();
    await page.getByRole("button", { name: /Presenter takes · (\d+ min|Less than a minute|Importing)/u }).waitFor();
    await opener(page).click();
    await entry(page, names.paired).getByText("Finding takes", { exact: true }).waitFor();
    await page.getByRole("button", { name: "← Back to script" }).first().click();
    expect(await page.locator("#z20-script [data-prose]").first().isVisible()).toBe(true);
    await h.unhang();
    // This worker waits in a child process after entering recognition. Retry after cancel
    // exercises the same project, files and toolbar without restarting the host.
    await opener(page).click();
    let closeChooser!: () => void;
    const chooserWait = new Promise<void>(resolve => { closeChooser = resolve; });
    h.setSelection();
    await page.route("**" + h.path + "/choose", async route => { await chooserWait; await route.continue(); }, { times: 1 });
    try {
      await page.getByRole("button", { name: "Add more recordings…" }).click();
      await page.getByText("Waiting for the file chooser on this Mac…").waitFor();
      await entry(page, names.paired).getByRole("button", { name: "Cancel", exact: true }).click();
      await entry(page, names.paired).getByText("⚠ Cancelled", { exact: true }).waitFor();
    } finally { closeChooser(); }
    await entry(page, names.paired).getByRole("button", { name: "Try again" }).click();
    await page.getByRole("button", { name: "Presenter takes · ✓ Takes ready", exact: true }).waitFor();
    await page.getByRole("button", { name: "Review available takes" }).click();
    await page.getByRole("region", { name: "Takes panel" }).getByText("Current edit").waitFor();
    await page.getByRole("button", { name: "Presenter takes", exact: true }).waitFor();
    expect(await assertFits(page)).toBe(true);
    const finished = reads;
    await new Promise(resolve => setTimeout(resolve, 2200));
    expect(reads).toBe(finished);
    await page.reload();
    await page.locator("#next-frame[data-takes-import-badge]").waitFor();
    await page.getByRole("button", { name: "Presenter takes", exact: true }).waitFor();
  } finally { await page.context().close(); await h.stop(); }
});

it("keeps stopped files actionable while other recordings are ready", async () => {
  const h = await host();
  const page = await open(h, "owner");
  try {
    let reads = 0;
    page.on("request", request => { if (request.url().endsWith(h.path) && request.method() === "GET") reads++; });
    h.setSelection(names.bad, names.paired, names.sound, names.unmatched, names.unused);
    await addRecordings(page);
    await entry(page, names.bad).getByText("⚠ Couldn’t read", { exact: true }).waitFor();
    expect(await entry(page, names.bad).getByRole("button", { name: "Try again" }).isVisible()).toBe(true);
    await entry(page, names.paired).getByText("✓ In sync", { exact: true }).waitFor();
    await entry(page, names.unmatched).getByText("⚠ Check sync", { exact: true }).waitFor();
    await entry(page, names.unused).getByText("Waiting for its clip to be paired.", { exact: true }).waitFor();
    const waiting = reads;
    await new Promise(resolve => setTimeout(resolve, 2200));
    expect(reads).toBe(waiting);
    await entry(page, names.unmatched).getByRole("button", { name: "Set the sync" }).click();
    const pairing = page.waitForResponse(response => response.url().endsWith("/pair") && response.request().method() === "POST");
    await entry(page, names.unmatched).getByRole("button", { name: "Pair again" }).click();
    expect((await pairing).status()).toBe(200);
    await entry(page, names.unmatched).getByRole("button", { name: "Set the sync" }).click();
    await entry(page, names.unmatched).getByRole("button", { name: "Use camera sound" }).click();
    await entry(page, names.unmatched).getByText("⚠ Not matched", { exact: true }).waitFor();
    expect(await entry(page, names.unmatched).getByRole("button", { name: "Try again" }).isVisible()).toBe(true);
    await entry(page, names.unused).getByText("⚠ Unused sound", { exact: true }).waitFor();
    await entry(page, names.unused).getByRole("button", { name: "Use as a recording" }).click();
    await entry(page, names.unused).getByText("✓ Ready", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Review available takes" }).click();
    await page.getByRole("button", { name: "Recordings, 2 need attention" }).click();
    expect(await entry(page, names.bad).isVisible()).toBe(true);
    await entry(page, names.bad).getByRole("button", { name: "Remove", exact: true }).click();
    await entry(page, names.bad).waitFor({ state: "detached" });
    await entry(page, names.unmatched).getByRole("button", { name: "Keep recording without takes" }).click();
    await entry(page, names.unmatched).getByText("Kept without takes", { exact: true }).waitFor();
    expect((await h.status()).files.find(file => file.name === names.unmatched)).toMatchObject({ status: "kept", published: null });
    expect(await readFile(join(media, names.bad), "utf8")).toBe("not media");
    expect(existsSync(join(media, names.unmatched))).toBe(true);
    await page.getByRole("button", { name: "Review available takes" }).click();
    expect(await page.getByRole("button", { name: /Recordings, .*attention/u }).count()).toBe(0);
  } finally { await page.context().close(); await h.stop(); }
});

it("shows a worker failure and offers a retry", async () => {
  const h = await host(true, true);
  const page = await open(h);
  try {
    h.setSelection(names.paired);
    await addRecordings(page);
    await entry(page, names.paired).getByText("⚠ Import stopped", { exact: true }).waitFor();
    expect(await entry(page, names.paired).getByText("The engine for finding takes isn’t installed on this computer.").isVisible()).toBe(true);
    const retry = page.waitForResponse(response => response.url().endsWith("/retry") && response.request().method() === "POST");
    await entry(page, names.paired).getByRole("button", { name: "Try again" }).click();
    expect((await retry).status()).toBe(200);
  } finally { await page.context().close(); await h.stop(); }
});

it.each([false, true])("keeps discovering a running import after a failed status read (lost action response: %s)", async lostResponse => {
  const h = await host();
  const page = await open(h);
  try {
    await h.hang();
    h.setSelection(names.paired);
    await openAddRecordings(page);
    let failStatus = false;
    await page.route("**" + h.path, async route => {
      if (!failStatus) { await route.continue(); return; }
      failStatus = false;
      await route.fulfill({ status: 503, json: { error: "presenter_import_failed" } });
    });
    let chooseStatus: number | undefined;
    await page.route("**" + h.path + "/choose", async route => {
      failStatus = true;
      if (lostResponse) {
        // Let the real host apply the request, then simulate the browser losing its reply.
        const applied = await h.request("/authoring" + h.path + "/choose", "editor", { method: "POST" });
        chooseStatus = applied.status;
        await route.abort();
      } else await route.continue();
    }, { times: 1 });
    await page.getByRole("button", { name: "Choose files", exact: true }).click();
    await page.getByText("Couldn’t read the import status.", { exact: true }).waitFor();
    if (lostResponse) expect(chooseStatus).toBe(200);
    else expect(await entry(page, names.paired).isVisible()).toBe(true);
    await entry(page, names.paired).getByText("Finding takes", { exact: true }).waitFor();
    await page.getByText("Couldn’t read the import status.", { exact: true }).waitFor({ state: "detached" });
    await entry(page, names.paired).getByRole("button", { name: "Cancel", exact: true }).click();
    await entry(page, names.paired).getByText("⚠ Cancelled", { exact: true }).waitFor();
  } finally { await page.context().close(); await h.stop(); }
});

it("pairs only the chosen sound when an automatic search is ambiguous", async () => {
  const h = await host();
  const page = await open(h);
  try {
    h.setSelection(names.paired, names.first, names.sound);
    await addRecordings(page);
    const clip = entry(page, names.paired);
    await clip.getByRole("button", { name: "Set the sync" }).click();
    await clip.getByText("No separate sound matched", { exact: true }).waitFor();
    await clip.getByRole("button", { name: "Pair again" }).click();
    await clip.getByRole("button", { name: "Set the sync" }).click();
    await clip.getByText("No separate sound matched", { exact: true }).waitFor();
    h.setSelection(names.sound);
    await clip.getByRole("button", { name: "Different sound file…" }).click();
    await clip.getByText("✓ In sync", { exact: true }).waitFor();
    expect(await clip.getByText("+ " + names.sound, { exact: true }).isVisible()).toBe(true);
    const files = (await h.status()).files;
    expect(files.find(file => file.name === names.paired)?.sync?.soundFileId).toBe(files.find(file => file.name === names.sound)!.fileId);
  } finally { await page.context().close(); await h.stop(); }
});

it("rejects a sync confirmation after another editor changes the sound and refreshes the controls", async () => {
  const h = await host();
  const editor = await open(h);
  try {
    h.setSelection(names.paired, names.first);
    await addRecordings(editor);
    const clip = entry(editor, names.paired);
    await clip.getByRole("button", { name: "Check sync again" }).click();
    const controls = clip.getByRole("group", { name: "Sync for " + names.paired });
    await controls.getByText(names.first, { exact: true }).waitFor();
    await controls.getByRole("button", { name: "Move the sound one frame later" }).click();
    await controls.getByText("1 frame later", { exact: true }).waitFor();

    const producer = await open(h, "owner");
    try {
      await opener(producer).click();
      await recordMenu(producer).click();
      await producer.getByRole("menuitem", { name: "Review recordings and sync…" }).click();
      const producerClip = entry(producer, names.paired);
      await producerClip.getByRole("button", { name: "Check sync again" }).click();
      h.setSelection(names.sound);
      await producerClip.getByRole("button", { name: "Different sound file…" }).click();
      await producerClip.getByText("+ " + names.sound, { exact: true }).waitFor();
      await producerClip.getByRole("button", { name: "Check sync again" }).waitFor();

      expect(await controls.getByText(names.first, { exact: true }).isVisible()).toBe(true);
      const rejected = editor.waitForResponse(response => response.url().endsWith("/sync") && response.request().method() === "POST");
      await controls.getByRole("button", { name: "Looks in sync" }).click();
      expect((await rejected).status()).toBe(409);
      await editor.getByText(/Someone changed this sync/u).waitFor();
      await controls.getByText(names.sound, { exact: true }).waitFor();
      await controls.getByText("0 frames", { exact: true }).waitFor();
      expect((await h.status()).files.find(file => file.name === names.paired)?.sync).toMatchObject({ soundName: names.sound, nudgeFrames: 0 });
    } finally { await producer.context().close(); }
  } finally { await editor.context().close(); await h.stop(); }
});

it("reopens finished sync by keyboard and shifts by whole frames with no choice write", async () => {
  const h = await host();
  const page = await open(h);
  try {
    h.setSelection(names.paired, names.sound);
    await addRecordings(page);
    const file = entry(page, names.paired);
    await file.getByText("✓ In sync", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Review available takes" }).click();
    await page.getByRole("region", { name: "Takes panel" }).waitFor();
    const initial = (await h.status()).files.find(item => item.name === names.paired)!;
    const answer = await fetch(h.origin + `/v1/projects/${h.projectId}/presenter-recordings/analyses/${initial.published!.analysisId}`,
      { headers: { authorization: h.bearers.editor! } });
    expect(answer.status).toBe(200);
    const analysis = await answer.json() as PresenterAnalysisV1;
    const { document: script } = await h.saved();
    const row = narrationRow(script, 0);
    const reading = analysis.takes[0]!.readings[0]!;
    choose(row, reading.readingId, analysis.sentences[0]!.words);
    await h.save(script);
    const before = await h.saved(), runs = await h.runs();
    await page.reload();
    await opener(page).click();
    await recordMenu(page).press("ArrowDown");
    await page.getByRole("menuitem", { name: "Review recordings and sync…" }).press("Enter");
    await file.getByRole("button", { name: "Check sync again" }).press("Enter");
    const sync = file.getByRole("group", { name: "Sync for " + names.paired });
    await page.keyboard.press("Tab");
    expect(await sync.getByRole("button", { name: "Move the sound one frame later" }).evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press("Space");
    expect(await sync.getByText("1 frame later").isVisible()).toBe(true);
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: 768 });
      await page.locator(`#next-body-row[data-df-variant="${width === 1280 ? "1280x800" : "1024x768"}"]`).waitFor();
      expect(await sync.getByText("1 frame later", { exact: true }).isVisible()).toBe(true);
      expect(await sync.getByRole("button", { name: "Move the sound one frame later" }).evaluate(node => node === document.activeElement)).toBe(true);
    }
    const saved = page.waitForRequest(request => request.url().endsWith("/sync") && request.method() === "POST");
    await page.keyboard.press("Tab");
    expect(await sync.getByRole("button", { name: "Looks in sync" }).evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    expect((await saved).postDataJSON()).toEqual({ sound: "separate", nudgeFrames: 1, syncVersion: initial.sync!.version });
    await file.getByRole("button", { name: "Check sync again" }).waitFor();
    const updated = (await h.status()).files.find(item => item.name === names.paired)!;
    expect(updated.sync!.nudgeFrames).toBe(1);
    expect(updated.published!.analysisId).not.toBe(initial.published!.analysisId);
    expect(await h.runs()).toBe(runs);
    expect((await h.saved()).digest).toBe(before.digest);
    await page.getByRole("button", { name: "Review available takes" }).click();
    await page.getByRole("region", { name: "Takes panel" }).getByText("Current edit").waitFor();
    expect(await page.getByText("Some chosen readings are missing.").count()).toBe(0);
  } finally { await page.context().close(); await h.stop(); }
});

it("filters rows across two shoot days and keeps both days' takes in a matching row where the chooser is unavailable", async () => {
  const h = await host(false);
  await h.publish(0);
  const page = await open(h);
  try {
    await opener(page).click();
    const panel = page.getByRole("region", { name: "Takes panel" });
    await panel.waitFor();
    await recordMenu(page).click();
    await page.getByRole("menuitemradio", { name: /15 Dec.*2 rows/u }).click();
    expect(await page.getByRole("button", { name: "Show takes for row 1" }).isVisible()).toBe(false);
    await page.getByRole("button", { name: "Show takes for row 2" }).click();
    expect(await panel.getByText("2 shoot days", { exact: true }).isVisible()).toBe(true);
    await panel.getByRole("rowheader", { name: /Take 1.*14 Dec/u }).waitFor();
    await panel.getByRole("rowheader", { name: /Take 2.*15 Dec/u }).waitFor();
    expect(await page.getByText("Showing 2 rows with takes from 15 Dec", { exact: true }).isVisible()).toBe(true);
    expect(await page.getByText("⋯ 1 row without takes from 15 Dec", { exact: true }).isVisible()).toBe(true);
    await page.getByRole("button", { name: "Show all shoot days" }).click();
    expect(await page.getByRole("button", { name: "Show takes for row 1" }).isVisible()).toBe(true);
    await recordMenu(page).click();
    await page.getByRole("menuitem", { name: "Add recordings…" }).click();
    await page.getByText("This computer can’t import recordings.", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "Choose files" }).count()).toBe(0);
    await page.getByRole("button", { name: "Review available takes" }).click();
    await panel.getByText("Current edit").waitFor();
    expect(await assertFits(page)).toBe(true);
  } finally { await page.context().close(); await h.stop(); }
});

it("lets a Viewer see the takes without fetching the import list", async () => {
  const h = await host();
  await h.publish(0);
  const page = await open(h, "viewer");
  try {
    const calls: string[] = [];
    page.on("request", request => { if (request.url().includes(h.path)) calls.push(request.url()); });
    await page.reload();
    await opener(page).click();
    await page.getByRole("region", { name: "Takes panel" }).getByText("Current edit").waitFor();
    expect(await recordMenu(page).count()).toBe(0);
    expect(calls).toEqual([]);
    expect((await h.request("/authoring" + h.path, "viewer")).status).toBe(403);
    expect((await h.request("/authoring" + h.path + "/choose", "viewer", { method: "POST" })).status).toBe(403);
  } finally { await page.context().close(); await h.stop(); }
});
