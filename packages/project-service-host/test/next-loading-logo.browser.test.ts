import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createAuthoringHandler } from "../src/authoring.js";

// Research #848: the real page, with its project read held so it stays loading.
const origin = "http://127.0.0.1:38429";
const page = origin + "/?project=f0703a65-5e23-578d-b195-7ba6d5643394";
const host = createAuthoringHandler(origin, "synthetic", () => Promise.reject(Error("no upstream")));

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser.close(); });

async function loading(reducedMotion: "reduce" | "no-preference") {
  const context = await browser.newContext({ reducedMotion });
  const tab = await context.newPage();
  await tab.route("**/*", async route => {
    const request = route.request();
    if (!["document", "script", "stylesheet", "font", "image"].includes(request.resourceType())) return; // Held.
    const response = await host.handle(new Request(request.url()));
    if (!response) return route.abort();
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()) });
  });
  await tab.goto(page);
  // The served page draws the message; wait for the script to have started too (its header anchor).
  await tab.locator("#next-z10-header").waitFor({ state: "attached" });
  await expect.poll(() => tab.locator("#next-status").textContent()).toBe("Loading project…");
  const read = () => tab.locator("#next-status").evaluate(status => ({
    height: status.getBoundingClientRect().height,
    sides: [...status.querySelectorAll("path")].map(side => {
      const { animationName, animationDelay } = getComputedStyle(side);
      return { fill: side.getAttribute("fill"), d: side.getAttribute("d"), animationName, animationDelay };
    }),
    logoShown: getComputedStyle(status.querySelector(".vera-logo")!).display !== "none",
  }));
  return { context, tab, read };
}
/** How far the logo and words together sit from the middle of the window, across and down, in whole pixels. */
const offCentre = (tab: Page) => tab.locator("#next-status").evaluate(status => {
  const words = document.createRange();
  words.selectNodeContents(status);
  const { left, right, top, bottom } = words.getBoundingClientRect();
  return [(left + right - innerWidth) / 2, (top + bottom - innerHeight) / 2].map(off => Math.abs(Math.round(off)));
});
const research = { fill: "#c49b50", d: "M4 8H15L27 40H16Z" };
const authoring = { fill: "#76a5dc", d: "M33 8H44L32 40H29.5L25.25 28.67Z" };

it("shows the logo while a project loads, its two sides taking turns", async () => {
  const { context, tab, read } = await loading("no-preference");
  const state = await read();
  expect(await offCentre(tab)).toEqual([0, 0]);
  expect(state.logoShown).toBe(true);
  expect(state.sides).toEqual([
    { ...research, animationName: "vera-loading", animationDelay: "0s" },
    { ...authoring, animationName: "vera-loading", animationDelay: "0.7s" },
  ]);
  // With the script on screen the message is a 32 px strip again, so nothing below it moves.
  await tab.locator("#next-frame").evaluate(frame => {
    const body = document.createElement("div");
    body.id = "next-body-row";
    frame.append(body);
    delete (frame as HTMLElement).dataset.opening;
  });
  expect(await read()).toMatchObject({ height: 32, logoShown: false });
  await context.close();
});

it("keeps the loading logo still when the computer asks for reduced motion", async () => {
  const { context, tab, read } = await loading("reduce");
  const state = await read();
  expect(state.logoShown).toBe(true);
  expect(state.sides.map(side => side.animationName)).toEqual(["none", "none"]);
  expect(await tab.evaluate(() => document.getAnimations().length)).toBe(0);
  await context.close();
});

it("serves the loading message in the project page itself, before its script runs", async () => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const tab = await context.newPage();
  await tab.route("**/*", async route => {
    const response = await host.handle(new Request(route.request().url()));
    if (!response) return route.abort();
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()) });
  });
  await tab.goto(page);
  expect(await tab.locator("#next-status").textContent()).toBe("Loading project…");
  expect(await tab.locator("#next-status .vera-logo").isVisible()).toBe(true);
  expect(await offCentre(tab)).toEqual([0, 0]);
  // The bundled Inter hides its words until it arrives; the message must not wait for it.
  expect(await tab.locator("#next-status").evaluate(status => getComputedStyle(status).fontFamily)).not.toContain("Inter");
  await context.close();
});
