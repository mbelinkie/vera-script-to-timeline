import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import type { ImageBackground } from "../browser/next/image-background-settings.js";

it("real project gear saves and reads back only the background key, recovers conflicts and preserves other controls", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  const path = "/authoring/projects/" + h.projectId + "/settings";
  const read = async () => {
    const response = await h.request(path);
    expect(response.ok).toBe(true);
    return await response.json() as { settingsRevision: number; settings: { imageBackground?: ImageBackground; highlightAppearance?: { dimPercent: number; featherPageUnits: number } } | null; effective: { imageBackground: ImageBackground } };
  };
  const patch = async (value: ImageBackground | null, who = "owner") => h.request(path, who, {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientMutationId: randomUUID(), baseSettingsRevision: (await read()).settingsRevision, setting: "imageBackground", value }),
  });
  const open = async (page: Page) => {
    await page.goto(h.origin + "/next/?project=" + h.projectId);
    await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("ready");
    await page.locator("[data-gear]").click();
    await page.locator('[data-set-nav="video"]').click();
    const card = page.locator('[data-sub="bg"]');
    await expect.poll(() => card.getAttribute("data-phase")).toBe("ready");
    return card;
  };
  try {
    await h.db.exec("ALTER TABLE stt_settings_revisions ALTER COLUMN created_at SET DEFAULT TIMESTAMPTZ '2026-12-27T15:04:00Z'");
    browser = await chromium.launch({ headless: true, ...(process.platform === "darwin" ? { channel: "chrome" } : {}) });
    const evidence = process.env.VERA_DESIGN_EVIDENCE_DIR;
    if (evidence) await mkdir(evidence, { recursive: true });
    for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      const owner = await browser.newContext({ viewport: size, timezoneId: "UTC" });
      try {
        await owner.addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
        const page = await owner.newPage();
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        const card = await open(page);
        const initialScriptRevision = await page.locator("#next-frame").getAttribute("data-revision");
        const radio = (name: string) => card.getByRole("radio", { name, exact: true });
        const black = radio("Black (default)");
        const blur = radio("Blurred copy of the image");
        const solid = radio("Solid color");
        const swatch = card.getByLabel("Solid background color");
        const saved = async () => {
          await card.locator('[data-ps-saved="bg"]').waitFor({ state: "visible" });
          expect(await card.getAttribute("data-phase")).toBe("ready");
        };
        const capture = async (name: string, target = card) => {
          await target.scrollIntoViewIfNeeded();
          expect(await target.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
          const bounds = await target.boundingBox();
          expect(bounds).not.toBeNull();
          expect(bounds!.x).toBeGreaterThanOrEqual(0);
          expect(bounds!.y).toBeGreaterThanOrEqual(0);
          expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(size.width);
          expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(size.height);
          console.log("background card", size.width, size.height, name, JSON.stringify(bounds));
          if (evidence) await target.screenshot({ path: join(evidence, `background-${size.width}x${size.height}-${name}.png`) });
        };
        expect(await black.isChecked()).toBe(true);
        expect(await swatch.isDisabled()).toBe(true);
        expect(await page.locator('[data-sub="wot"]').count()).toBe(1);
        await capture("default");
        // Hold the actual write request to demonstrate that the pending state cannot say Saved.
        let releaseWrite!: () => void;
        const heldWrite = new Promise<void>(resolve => { releaseWrite = resolve; });
        await page.route(h.origin + path, async route => {
          if (route.request().method() === "PATCH") await heldWrite;
          await route.continue();
        });
        try {
          await blur.check();
          await expect.poll(() => card.getAttribute("data-phase")).toBe("saving");
          expect(await card.locator('[data-ps-saved="bg"]').count()).toBe(0);
          expect(await black.isDisabled()).toBe(true);
          expect((await read()).effective.imageBackground).toEqual({ mode: "black" });
          await capture("saving");
        } finally { releaseWrite(); }
        await saved();
        await page.unroute(h.origin + path);
        expect((await read()).effective.imageBackground).toEqual({ mode: "blurred_copy" });
        await capture("blurred");
        await solid.check(); await saved();
        expect(await swatch.inputValue()).toBe("#2f353e");
        await capture("saved");
        await swatch.fill("#123abc"); await saved();
        expect((await read()).settings?.imageBackground).toEqual({ mode: "solid", color: "#123abc" });
        await capture("solid");
        // The chosen color comes back after another choice, including when the panel was closed in between.
        await blur.click(); await saved();
        expect(await swatch.isDisabled()).toBe(true);
        expect(await swatch.inputValue()).toBe("#123abc");
        await black.click(); await saved();
        await page.keyboard.press("Escape");
        await card.waitFor({ state: "detached" });
        await page.locator("[data-gear]").click();
        await page.locator('[data-set-nav="video"]').click();
        await expect.poll(() => card.getAttribute("data-phase")).toBe("ready");
        await solid.click(); await saved();
        expect((await read()).settings?.imageBackground).toEqual({ mode: "solid", color: "#123abc" });
        // Reset to default clears it, as in r7.
        await card.locator('[data-ps-reset="bg"]').click(); await saved();
        expect(await swatch.inputValue()).toBe("#2f353e");
        await solid.click(); await saved();
        expect((await read()).settings?.imageBackground).toEqual({ mode: "solid", color: "#2f353e" });
        await swatch.fill("#123abc"); await saved();
        await open(page);
        expect(await solid.isChecked()).toBe(true);
        expect(await swatch.inputValue()).toBe("#123abc");

        // An Enter event in the new input must not submit an unsaved appearance draft.
        const appearance = page.getByLabel("Dim (%)");
        const dim = size.width === 1280 ? 62 : 63;
        await appearance.fill(String(dim));
        const before = await read();
        await swatch.dispatchEvent("keydown", { key: "Enter", bubbles: true });
        expect((await read()).settingsRevision).toBe(before.settingsRevision);
        await appearance.press("Enter");
        await expect.poll(async () => (await read()).settings?.highlightAppearance?.dimPercent).toBe(dim);
        const preserved = (await read()).settings?.highlightAppearance;

        // Actual other-session same-key change; stale background CAS must surface conflict.
        expect((await patch({ mode: "black" })).ok).toBe(true);
        await blur.click();
        await card.locator('[data-ps-conflict="bg"]').waitFor({ state: "visible" });
        expect(await card.locator('[data-ps-conflict="bg"]').innerText()).toContain(
          "Now in effect: Black, saved at 3:04 pm. Your change, Blurred copy, wasn’t saved.");
        expect((await read()).effective.imageBackground).toEqual({ mode: "black" });
        await capture("conflict");
        const conflictRevision = (await read()).settingsRevision;
        await card.locator('[data-ps-keep="bg"]').click();
        await expect.poll(() => card.getAttribute("data-phase")).toBe("ready");
        expect(await black.isChecked()).toBe(true);
        expect((await read()).settingsRevision).toBe(conflictRevision);
        expect((await patch({ mode: "solid", color: "#123abc" })).ok).toBe(true);
        await blur.click();
        await card.locator('[data-ps-conflict="bg"]').waitFor({ state: "visible" });
        await card.locator('[data-ps-reapply="bg"]').click(); await saved();
        expect((await read()).effective.imageBackground).toEqual({ mode: "blurred_copy" });

        // Synthetic refusal from the real card's request: no false confirmation or speculative selection.
        await page.route(h.origin + path, async route => {
          if (route.request().method() === "PATCH") await route.fulfill({ status: 503, json: {} });
          else await route.continue();
        });
        await solid.click();
        await card.locator('[data-ps-failed="bg"]').waitFor({ state: "visible" });
        expect(await solid.isChecked()).toBe(true);
        expect(await swatch.inputValue()).toBe("#123abc");
        expect(await card.locator('[data-ps-failed="bg"]').innerText()).toContain("Still in effect: Blurred copy.");
        expect(await card.locator('[data-ps-saved="bg"]').count()).toBe(0);
        await capture("failed");
        await page.unroute(h.origin + path);
        await card.locator('[data-ps-retry="bg"]').click(); await saved();
        expect((await read()).effective.imageBackground).toEqual({ mode: "solid", color: "#123abc" });
        // Removing the button in use must leave keyboard focus in the card.
        expect(await card.evaluate(el => el.contains(el.ownerDocument.activeElement))).toBe(true);
        await blur.click(); await saved();

        for (const role of ["editor", "viewer"]) {
          const other = await browser.newContext({ viewport: size });
          try {
            await other.addCookies([{ name: "qa_account", value: h.cookies[role]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
            const otherCard = await open(await other.newPage());
            expect(await otherCard.getByRole("radio", { name: "Blurred copy of the image" }).isChecked()).toBe(true);
            for (const input of await otherCard.locator("input").all()) expect(await input.isDisabled()).toBe(true);
            expect(await otherCard.locator('[data-ps-reset="bg"]').count()).toBe(0);
            expect((await patch({ mode: "black" }, role)).ok).toBe(false);
            await capture(role, otherCard);
          } finally { await other.close(); }
        }
        await card.locator('[data-ps-reset="bg"]').click(); await saved();
        expect((await read()).settings?.imageBackground).toBeUndefined();
        expect((await read()).effective.imageBackground).toEqual({ mode: "black" });
        expect((await read()).settings?.highlightAppearance).toEqual(preserved);
        expect(await page.locator("#next-frame").getAttribute("data-revision")).toBe(initialScriptRevision);
        await capture("reset");
        await black.focus(); await black.press("Escape");
        expect(await card.count()).toBe(0);
        expect(await page.locator("[data-gear]").evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
        expect(errors).toEqual([]);
      } finally { await owner.close(); }
    }
  } finally { await browser?.close(); await h.stop(); }
}, 120_000);
