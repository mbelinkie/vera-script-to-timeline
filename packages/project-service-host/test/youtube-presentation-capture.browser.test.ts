import { chromium } from "playwright";
import { afterEach, expect, it } from "vitest";
import { watchPage } from "../../public-page-capture/test/support/watch-service.js";
import { addCleanup, closeWatchAuthoring, watchAuthoringFixture } from "./youtube-watch-authoring-fixture.js";

afterEach(closeWatchAuthoring);

it("captures from the mounted checkbox: progress, a named refusal, then a reviewed and saved page", async () => {
  const f = await watchAuthoringFixture();
  // This Chromium opens Authoring. The captured page still comes from the synthetic transport.
  const browser = await chromium.launch();
  addCleanup(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addCookies([{ name: "qa_account", value: f.h.cookies.editor!.slice(11), url: f.h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${f.h.origin}/next/?project=${f.h.projectId}`);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  await page.locator("[data-z31-footage]").first().click();
  const entry = page.locator("[data-youtube-presentation-entry]");
  const toggle = entry.getByLabel("Present on YouTube page");
  await expect.poll(() => entry.innerText(), { timeout: 20_000 }).toContain("Check to capture page");
  const capture = async (html?: string) => {
    await toggle.click();
    await expect.poll(() => entry.innerText(), { timeout: 20_000 }).toContain("Capturing YouTube page…");
    // The checkbox says so before its request is saved, and a worker with nothing to do refuses.
    return expect.poll(() => f.runWorker(html).then(({ kind }) => kind, (error: { code?: string }) => error.code), { timeout: 20_000 });
  };

  const consent = watchPage({ below: "<ytd-consent-bump-v2-lightbox>Consent required</ytd-consent-bump-v2-lightbox>" });
  await (await capture(consent)).toBe("failed");
  await expect.poll(() => entry.innerText(), { timeout: 20_000 })
    .toContain("YouTube requires consent. Footage is unchanged. Check the box to try again.");
  expect(await toggle.isChecked()).toBe(false);
  expect((await f.head()).digest).toBe(f.initial.digest);

  await (await capture()).toBe("committed");
  const picture = entry.getByAltText("Captured YouTube page for review");
  await picture.waitFor();
  await expect.poll(() => picture.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(1920);
  expect(await entry.innerText()).toContain("its own data, such as the top comment");
  expect(await entry.innerText()).not.toMatch(/_|provider read/u);
  expect((await f.head()).digest).toBe(f.initial.digest);
  await entry.getByRole("button", { name: "Use this page" }).click();
  await expect.poll(async () => (await f.projection()).saved?.enabled, { timeout: 20_000 }).toBe(true);
  await expect.poll(() => toggle.isEnabled(), { timeout: 20_000 }).toBe(true);
  expect(await toggle.isChecked()).toBe(true);
  expect(await entry.innerText()).not.toContain("Capture unavailable");
  expect(errors).toEqual([]);
}, 120_000);
