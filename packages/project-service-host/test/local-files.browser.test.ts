import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Browser } from "playwright";
import { expect, it } from "vitest";

import { toNarratedPlacementV2, wordlessPlacementsV2 } from "../../contracts/src/authoring-v2-wordless.js";
import { LocalFileStore } from "../src/local-file-store.js";
import { accountFixture } from "./account-fixture.js";

const RESEARCH = "22222222-2222-4222-8222-222222222222";

it("adds a checked file from this Mac to the Library, places it, undoes it, and finds it after a move", async () => {
  const temp = await mkdtemp(join(tmpdir(), "vera-local-files-browser-"));
  const root = join(temp, "private");
  await mkdir(root, { mode: 0o700 });
  const make = (...args: string[]) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", ...args]);
  const video = join(temp, "Harbor <b>dawn.mov"), still = join(temp, "lighthouse.png"), sound = join(temp, "foghorn.wav");
  make("-f", "lavfi", "-i", "testsrc=size=320x180:rate=25:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", video);
  make("-f", "lavfi", "-i", "testsrc=size=320x180", "-frames:v", "1", still);
  make("-f", "lavfi", "-i", "sine=duration=1", sound);
  const picks: (string | null)[] = [];
  let holdChooser: AbortSignal | undefined;
  const unused = () => Promise.reject(new Error("unused"));
  const h = await accountFixture(false, undefined, undefined, { catalog: {
    projects: () => Promise.resolve([{ id: RESEARCH, name: "Synthetic research" }]), clips: () => Promise.resolve([]), clip: unused,
  } }, undefined, undefined, undefined, undefined, true, undefined, undefined, undefined, undefined, {
    store: new LocalFileStore(root), tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
    // The stand-in for the Mac's own Open window.
    choose: (signal) => picks.length ? Promise.resolve(picks.shift()!) : new Promise((_resolve, reject) => {
      holdChooser = signal;
      signal.addEventListener("abort", () => { reject(new Error("closed")); }, { once: true });
    }),
    registrar: { requireWriter: () => Promise.resolve(), register: () => Promise.resolve({ sourceId: RESEARCH }) },
  });
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const evidence = process.env.VERA_DESIGN_EVIDENCE_DIR;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors: string[] = [], bodies: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.url().includes("/local-files")) void response.text().then((text) => bodies.push(text), () => undefined);
    });
    const shot = async (name: string) => { if (evidence) await page.screenshot({ path: join(evidence, name + ".png") }); };
    await page.goto(h.origin + "/#launch=" + h.host.authoringLaunchCode);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("vera.authoring.sessionProof"))).toBeTruthy();
    const open = async (panel = "") => {
      await page.goto(h.origin + "/next/?project=" + h.projectId + panel);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
    };
    await open();
    const add = page.locator("[data-z46-add]"), confirm = page.locator("[data-z46-confirm]"), message = page.locator("[data-z46-message]");
    const card = (name: string) => page.locator("[data-z46-file]", { hasText: name });
    const placedVideo = page.locator("[data-z31-footage]").filter({ hasText: "Harbor" });
    const expectPlacedVideo = async () => {
      await expect.poll(() => page.locator("[data-r34rt-sub]").textContent()).toContain("0:02 visual-only");
      await expect.poll(() => placedVideo.textContent()).toContain("2.0s selected");
      await expect.poll(() => placedVideo.locator('[data-df-node="0.1.0"]')
        .evaluate(node => getComputedStyle(node).backgroundImage)).toContain("data:image/png");
    };
    await shot("empty");

    // Cancel closes the Mac's window and leaves nothing behind.
    await add.click();
    await expect.poll(() => message.textContent()).toContain("window that opened");
    await page.keyboard.press("Escape");
    await expect.poll(() => holdChooser?.aborted).toBe(true);
    expect(await add.evaluate((node) => node === document.activeElement)).toBe(true);

    for (const [path, name] of [[video, "Harbor <b>dawn.mov"], [still, "lighthouse.png"], [sound, "foghorn.wav"]] as const) {
      picks.push(path);
      await add.click();
      await expect.poll(() => message.textContent()).toBe("Checked. VERA can use this file.");
      expect(await page.locator("[data-z46-name]").textContent()).toBe(name);
      if (path === video) await shot("checked");
      await confirm.click();
      await card(name).waitFor();
    }
    expect(await card("dawn").locator("[data-z46-text] span").first().textContent()).toContain("Video · 0:02 · 320 × 180");
    expect(await card("foghorn").locator("[data-z46-place]").count()).toBe(0);
    await expect.poll(() => card("lighthouse").locator("[data-z46-thumb]").evaluate((node) => getComputedStyle(node).backgroundImage)).toContain("data:image/png");
    await shot("library");

    const saved = async () => (await h.documents.getDocument(h.projectId, h.actors.editor!)).document;
    const before = await saved();
    for (const [name, expected] of [
      ["dawn", { payload: { pictureKind: "clip", displayName: "Harbor <b>dawn.mov" }, visualOnlyTiming: { selectedSourceRange: { startFrame: 0, durationFrames: 50 } } }],
      ["lighthouse", { payload: { pictureKind: "image" } }],
    ] as const) {
      await card(name).locator("[data-z46-place]").click();
      await page.locator("[data-placego]").waitFor();
      if (name === "dawn") {
        await shot("place");
        await page.keyboard.press("Escape");
        await expect.poll(() => page.locator("[data-placego]").count()).toBe(0);
        await card(name).locator("[data-z46-place]").click();
      }
      await page.locator("[data-placego]").click();
      await expect.poll(async () => (await saved()).activeDraft.blocks[0]).toMatchObject({ type: "visual_only", ...expected });
      await expect.poll(() => card(name).textContent()).toContain("Used once");
      if (name === "dawn") await expectPlacedVideo();
    }
    expect((await saved()).activeDraft.blocks).toHaveLength(before.activeDraft.blocks.length + 2);
    await shot("placed");
    // The placed clip keeps the exact range it needs to be dragged onto spoken words later.
    const placed = (await saved()).activeDraft.blocks.find((block) => block.type === "visual_only" && block.payload.pictureKind === "clip");
    if (placed?.type !== "visual_only") throw new Error("Expected the placed clip.");
    expect(toNarratedPlacementV2(wordlessPlacementsV2(placed)[0]!)).toMatchObject({ value: { sourceUsage: { sourceInFrame: 0 } } });
    // One Undo takes back one placement; the file stays in the Library.
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await saved()).activeDraft.blocks.length).toBe(before.activeDraft.blocks.length + 1);
    expect(await page.locator("[data-z46-file]").count()).toBe(3);

    // The Library's own search and Show choices apply.
    const search = page.locator("[data-fp-q]");
    if (await search.isVisible()) {
      await search.fill("light");
      await expect.poll(() => page.locator("[data-z46-file]").count()).toBe(1);
      await search.fill("");
    }

    const moved = join(temp, "moved.mov");
    await rename(video, moved);
    await page.setViewportSize({ width: 1024, height: 768 });
    await open("&panel=closed");
    await expectPlacedVideo();
    expect(await page.locator("[data-r34rt-main]").textContent()).toBe("Est. 0:02");
    await page.locator("[data-r34rt]").click();
    await expect.poll(() => page.locator("[data-r34pace-now]").textContent()).toContain("Visual-only rows add 0:02.");
    await open();
    await expect.poll(() => card("dawn").textContent()).toContain("Original not found on this Mac");
    await shot("missing-1024");
    picks.push(still);
    await card("dawn").locator("[data-z46-find]").click();
    await expect.poll(() => message.textContent()).toContain("Nothing changed");
    await shot("wrong-file-1024");
    picks.push(moved);
    await card("dawn").locator("[data-z46-find]").click();
    await card("moved.mov").locator("[data-z46-place]").waitFor();
    expect(await card("moved.mov").textContent()).toContain("Used once");

    // No answer named a place on the disk, and a file name is only ever text.
    expect(bodies.length).toBeGreaterThan(5);
    expect(bodies.join()).not.toContain(temp);
    expect(await page.content()).not.toContain(temp);
    expect(errors).toEqual([]);

    // A Researcher or Viewer sees no button, and the host refuses the request itself.
    const proof = await page.evaluate(() => localStorage.getItem("vera.authoring.sessionProof"));
    const choose = (headers: Record<string, string> = {}) => fetch(h.origin + "/authoring/projects/" + h.projectId + "/local-files/choose", {
      method: "POST", body: "{}", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", "X-VERA-Authoring": "1",
        "X-VERA-Session": proof!, ...headers } });
    expect((await choose({ "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await choose({ "X-VERA-Session": "0".repeat(64) })).status).toBe(401);
    for (const role of ["researcher", "viewer"] as const) {
      await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, role);
      expect((await choose()).status, role).toBe(403);
      await open();
      expect(await add.count(), role).toBe(0);
    }
  } finally {
    await browser?.close();
    await h.stop();
    await rm(temp, { recursive: true, force: true });
  }
}, 60_000);
