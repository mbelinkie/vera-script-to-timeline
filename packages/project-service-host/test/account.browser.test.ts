import { chromium } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

it("Chromium: unconfigured account provider shows an honest unavailable state", async () => {
  const h = await accountFixture(true);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(h.origin);
    await page.waitForFunction(() => document.querySelector("#account-panel")?.textContent?.includes("Account sign-in unavailable"));
    expect(await page.getByRole("button", { name: "Sign in", exact: true }).count()).toBe(0);
  } finally { await browser.close(); await h.stop(); }
}, 90_000);
