import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { chromium, type Browser, type Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

it("real settings gear copies PNGs, preserves a refused replacement, reloads the still, and gates editing by role at both sizes", async () => {
  const temp = await mkdtemp(join(tmpdir(), "vera-countdown-browser-"));
  const root = join(temp, "private");
  const folder = join(temp, "countdown");
  const invalid = join(temp, "not-png");
  await mkdir(root, { mode: 0o700 }); await mkdir(folder); await mkdir(invalid);
  const png = new PNG({ width: 16, height: 9 });
  png.data.fill(0);
  await writeFile(join(folder, "countdown_010.png"), PNG.sync.write(png));
  png.data[3] = 255; png.data[0] = 255;
  await writeFile(join(folder, "countdown_011.png"), PNG.sync.write(png));
  await writeFile(join(invalid, "readme.txt"), "not a PNG");
  const createFolder = async (name: string, frames: [string, PNG][]) => {
    const path = join(temp, name); await mkdir(path);
    for (const [file, image] of frames) await writeFile(join(path, file), PNG.sync.write(image));
    return path;
  };
  const square = new PNG({ width: 9, height: 9 });
  const larger = new PNG({ width: 32, height: 18 });
  const opaque = new PNG({ width: 16, height: 9 }); opaque.data.fill(255);
  const refused: [string, string][] = [
    [invalid, "no PNG files"],
    [await createFolder("gap", [["frame_1.png", png], ["frame_3.png", png]]), "numbering has a gap"],
    [await createFolder("sizes", [["frame_1.png", png], ["frame_2.png", larger]]), "same size"],
    [await createFolder("opaque", [["frame_1.png", opaque]]), "no transparency"],
    [await createFolder("two", [["first_1.png", png], ["second_2.png", png]]), "more than one sequence"],
    [await createFolder("square", [["frame_1.png", square]]), "different shape"],
  ];
  const replacement = await createFolder("replacement", [["frame_9.png", larger], ["frame_10.png", larger]]);
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, root);
  let browser: Browser | undefined;
  try {
    // Mac acceptance uses installed Chrome, not the bundled Linux Chromium.
    browser = await chromium.launch({ headless: true, ...(process.platform === "darwin" ? { channel: "chrome" } : {}) });
    const evidenceDir = process.env.VERA_DESIGN_EVIDENCE_DIR;
    if (evidenceDir) await mkdir(evidenceDir, { recursive: true });
    for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      const capture = async (page: Page, state: string) => {
        if (!evidenceDir) return;
        await page.locator('[data-sub="wot"]').scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(evidenceDir, `countdown-${size.width}x${size.height}-${state}.png`) });
      };
      const owner = await browser.newContext({ viewport: size });
      await owner.addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await owner.newPage();
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(h.origin + "/next/?project=" + h.projectId);
      await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("ready");
      await page.locator("[data-gear]").click();
      await page.locator('[data-set-nav="video"]').click();
      const row = page.locator('[data-sub="wot"]');
      await row.locator("[data-wot-choose]").waitFor({ state: "visible" });
      await capture(page, "not-set");
      const picker = row.locator('input[type="file"]');
      await picker.setInputFiles(folder);
      await expect.poll(() => row.locator("[data-wot-folder]").textContent()).toBe("countdown");
      await expect.poll(() => row.locator("[data-wot-cap]").textContent()).toBe("Frame 1 of 2 · automatic");
      await expect.poll(() => row.locator("[data-wot-still] img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(16);
      await capture(page, "automatic");
      await row.locator("[data-wot-next]").click();
      await expect.poll(() => row.locator("[data-wot-cap]").textContent()).toBe("Frame 2 of 2");
      await capture(page, "manual");
      for (const [index, [path, reason]] of refused.entries()) {
        await picker.setInputFiles(path);
        await expect.poll(() => row.locator("[data-wot-ref]").innerText()).toContain(reason);
        expect(await row.locator("[data-wot-keep]").textContent()).toBe("Still using countdown.");
        expect(await row.locator("[data-wot-cap]").textContent()).toBe("Frame 2 of 2");
        await capture(page, `refusal-${index + 1}`);
      }
      // The host's size refusal, without sending it a real 1 GB folder.
      const uploads = "**/countdown/uploads";
      await page.route(uploads, route => route.fulfill({ status: 422, json: { error: "too_large", message: "too_large" } }));
      await picker.setInputFiles(replacement);
      await expect.poll(() => row.locator("[data-wot-ref]").innerText()).toContain("more than 1 GB, which is the limit");
      expect(await row.locator("[data-wot-keep]").textContent()).toBe("Still using countdown.");
      await capture(page, "refusal-too-large");
      await page.unroute(uploads);
      await page.reload();
      await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("ready");
      await page.locator("[data-gear]").click();
      await page.locator('[data-set-nav="video"]').click();
      await expect.poll(() => row.locator("[data-wot-cap]").textContent()).toBe("Frame 2 of 2");
      for (const role of ["editor", "viewer"]) {
        const readOnly = await browser.newContext({ viewport: size });
        try {
          await readOnly.addCookies([{ name: "qa_account", value: h.cookies[role]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
          const other = await readOnly.newPage();
          await other.goto(h.origin + "/next/?project=" + h.projectId);
          await expect.poll(() => other.locator("#next-frame").getAttribute("data-state")).toBe("ready");
          await other.locator("[data-gear]").click();
          await other.locator('[data-set-nav="video"]').click();
          const otherRow = other.locator('[data-sub="wot"]');
          await expect.poll(() => otherRow.locator("[data-wot-cap]").textContent()).toBe("Frame 2 of 2");
          expect(await otherRow.locator("[data-wot-thumb]").isVisible()).toBe(false);
          expect(await otherRow.locator("[data-wot-acts]").isVisible()).toBe(false);
          await expect.poll(() => otherRow.locator("[data-wot-still] img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(16);
          await capture(other, role);
        } finally { await readOnly.close(); }
      }
      await row.locator("[data-wot-auto]").click();
      await expect.poll(() => row.locator("[data-wot-cap]").textContent()).toBe("Frame 1 of 2 · automatic");
      await row.locator("[data-wot-frame]").fill("2");
      await row.locator("[data-wot-frame]").press("Enter");
      await expect.poll(() => row.locator("[data-wot-cap]").textContent()).toBe("Frame 2 of 2");
      await picker.setInputFiles(replacement);
      await expect.poll(() => row.locator("[data-wot-folder]").textContent()).toBe("replacement");
      expect(await row.locator("[data-wot-cap]").textContent()).toBe("Frame 1 of 2 · automatic");
      await expect.poll(() => row.locator("[data-wot-still] img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(32);
      await capture(page, "replacement");
      await row.locator("[data-wot-remove]").click();
      await capture(page, "confirm-remove");
      await row.locator("[data-wot-cancel]").click();
      expect(await row.locator("[data-wot-set]").isVisible()).toBe(true);
      await row.locator("[data-wot-remove]").click();
      await row.locator("[data-wot-ok]").click();
      await row.locator("[data-wot-none]").waitFor({ state: "visible" });
      expect(errors).toEqual([]);
      await owner.close();
    }
  } finally { await browser?.close(); await h.stop(); await rm(temp, { recursive: true, force: true }); }
}, 120_000);
