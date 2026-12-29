import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { recordedScript } from "./presenter-recording-fixture.js";
import { caret, prose, savedTexts, studio } from "./next-live-studio.js";

// #2010: the Prompter button, and the way back to the same place, on really saved scripts.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
let h: Awaited<ReturnType<typeof recordedScript>>, browser: Browser;
beforeAll(async () => { [h, browser] = await Promise.all([recordedScript("some"), chromium.launch()]); });
afterAll(async () => { await browser?.close(); await h?.stop(); });

async function open(width: number, { who = "owner", query = "&panel=recording" } = {}) {
  const context = await browser.newContext({ viewport: { width, height: width === 1024 ? 768 : 1000 }, reducedMotion: "reduce" });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(h.origin + "/next/?project=" + h.projectId + query);
  await ready(page);
  return page;
}
const ready = (page: Page) => page.locator('#next-frame[data-state="ready"]').waitFor();
const prompter = (page: Page) => page.locator("[data-prompter-btn]");
const back = (page: Page) => page.getByRole("button", { name: "← Back to script" });
const top = (page: Page, selector = "#next-page-scroller") => page.locator(selector).evaluate(node => node.scrollTop);
const scrollTo = (page: Page, y: number, selector = "#next-page-scroller") => page.locator(selector).evaluate((node, y) => { node.scrollTop = y; }, y);
const focused = (page: Page, name: string) => page.evaluate(name => !!document.activeElement?.hasAttribute(name), name);
async function closed(page: Page) {
  await page.waitForURL(url => !url.searchParams.has("float"));
  await page.locator("[data-z77-prompter]").waitFor({ state: "detached" });
  await ready(page);
}

it.each([1400, 1024])("stands beside Build and fits, as pictures 1 and 1b draw it at %i wide", async width => {
  const page = await open(width);
  const boxes = await page.locator("#next-z11-row2 button").evaluateAll(nodes => nodes.map(node => {
    const { left, right, top, height } = node.getBoundingClientRect();
    return { text: (node as HTMLElement).innerText.replace(/\s+/gu, " ").trim(), left, right, top, height, cut: node.scrollWidth > node.clientWidth };
  }));
  expect(boxes.map(({ text }) => text)).toEqual(["↶ Undo", "▾", "Sort rows", "History", (width === 1024 ? "Contributions" : "Show contributions") + " —",
    "Presenter takes", expect.stringMatching(/^Library/u), expect.stringMatching(/^Stash/u), expect.stringMatching(/^Comments/u), "Recording 11", "Prompter", "Build"]);
  expect(boxes.some(({ cut }) => cut)).toBe(false);
  boxes.slice(1).forEach((box, i) => expect(box.left, box.text).toBeGreaterThanOrEqual(boxes[i]!.right));
  const [button, build] = boxes.slice(-2) as [typeof boxes[number], typeof boxes[number]];
  expect([button.top, button.height, Math.round(build.left - button.right)]).toEqual([build.top, build.height, 4]);
  expect(Math.round(button.right - button.left), "as wide as the picture's").toBe(78);
  if (process.env.VERA_PICTURES) await page.screenshot({ path: `${process.env.VERA_PICTURES}/rest-${width}.png` });
  const frame = (await page.locator("#next-frame").boundingBox())!;
  expect(frame.x + frame.width - build.right, "the same margin at both ends").toBe(boxes[0]!.left - frame.x);
  expect(await page.getByRole("button", { name: /^Show contributions/u }).count()).toBe(1);
  await prompter(page).hover();
  // Chrome versions write the outline shorthand in different orders, so read its parts.
  expect(await prompter(page).evaluate(node => {
    const { outlineWidth, outlineStyle, outlineColor } = getComputedStyle(node);
    return [outlineWidth, outlineStyle, outlineColor];
  })).toEqual(["2px", "solid", "rgb(196, 155, 80)"]);
  if (process.env.VERA_PICTURES) await page.screenshot({ path: `${process.env.VERA_PICTURES}/button-${width}.png` });
  await page.context().close();
});

it.each([["Enter", 1400], ["Space", 1024], [undefined, 1400]] as const)("comes back to the same place, panel and filters (%s, %i wide)", async (key, width) => {
  const page = await open(width);
  const loads: string[] = [];
  page.on("request", request => { if (request.isNavigationRequest()) loads.push(request.url()); });
  await page.locator('[data-z75-filter="needs"]').click();
  await page.locator('[data-z75-option="changed"]').click();
  await scrollTo(page, 2000);
  const list = ".z75-list";
  await scrollTo(page, 90, list);
  const before = [await top(page), await top(page, list)];
  expect(before[0]).toBe(2000);
  if (key) { await prompter(page).focus(); await page.keyboard.press(key); } else await prompter(page).click();
  await page.getByRole("heading", { name: "Prompter script" }).waitFor();
  await ready(page);
  await page.locator(".z77-row").first().waitFor();
  expect(new URL(page.url()).searchParams.get("panel")).toBe("recording");
  // Only this page can be seen, reached or read out.
  expect(await page.locator("#next-body-row").getByRole("button").count()).toBe(0);
  expect(await page.locator("#z20-script [data-prose]").first().isVisible()).toBe(false);
  if (key) { await page.keyboard.press("Shift+Tab"); await page.keyboard.press(key); } else await back(page).click();
  await closed(page);
  expect([await top(page), await top(page, list)]).toEqual(before);
  expect(await page.locator(".z75-count").innerText()).toBe("6 of 11");
  expect(await focused(page, "data-prompter-btn")).toBe(true);
  expect(await prompter(page).evaluate(node => getComputedStyle(node).outlineOffset)).toBe(key ? "2px" : "0px");
  // The browser's own Forward and Back do the same.
  await page.goForward().catch(() => {});
  await page.goBack();
  await page.locator("[data-z77-prompter]").waitFor();
  await ready(page);
  await page.goBack();
  await closed(page);
  expect([await top(page), await top(page, list)]).toEqual(before);
  expect(loads).toEqual([]);
  await page.context().close();
});

it("reopens History, keeps the end of a script in a wide window, and closes a running preview", async () => {
  const page = await open(1920);
  await page.locator("[data-r32hist-btn]").click();
  await page.locator("[data-z62-history]").waitFor();
  await ready(page);
  await scrollTo(page, 1e6);
  const end = await top(page);
  await prompter(page).click();
  await page.locator(".z77-row").first().waitFor();
  expect(await page.locator("[data-z62-history]").count()).toBe(0);
  expect(await top(page)).toBe(end);
  await back(page).click();
  await page.locator("[data-z77-prompter]").waitFor({ state: "detached" });
  await page.locator("[data-z62-history]").waitFor();
  await ready(page);
  expect(await top(page)).toBe(end);
  await page.locator("[data-preview-toggle]").click();
  await page.locator("#next-preview").waitFor({ state: "attached" });
  await prompter(page).click();
  await page.locator(".z77-row").first().waitFor();
  expect(await page.locator("#next-preview").count()).toBe(0);
  await page.context().close();
});

it.each([["table", "[data-z73-panel]"], ["lower-third", "[data-z72-panel]"]] as const)(
  "hides the %s panel while Prompter is open", async (graphic, selector) => {
    await studio(["The jury and the public disagreed"], async ({ rows, open: openAs }) => {
      const page = await openAs("owner");
      await caret(page, rows[0]!, 0, 17);
      await prose(page, rows[0]!).dispatchEvent("mouseup");
      await page.locator('[data-cmt-selbtn="visual"]').click();
      await page.locator('[data-z51-selection-menu] [data-z51-action="select:graphic"]').click();
      await page.locator(`[data-z73-graphic-menu] [data-z51-action="select:${graphic}"]`).click();
      const panel = page.locator(selector);
      await panel.waitFor();
      await prompter(page).click();
      await page.locator(".z77-row").first().waitFor();
      expect(await panel.isVisible()).toBe(false);
      await back(page).click();
      await closed(page);
      expect(await panel.isVisible()).toBe(true);
    });
  },
);

it("opens on the first click after typing, and other views still open from inside a panel", async () => {
  await studio(["alpha one", "beta two"], async ({ h: host, rows, open: openAs }) => {
    const page = await openAs("owner");
    await caret(page, rows[0]!, 9);
    await page.keyboard.type(" more");
    const box = (await prompter(page).boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 10);
    await page.mouse.down();
    await expect.poll(() => savedTexts(host), { timeout: 10_000 }).toEqual(["alpha one more", "beta two"]);
    await page.waitForTimeout(500);
    await page.mouse.up();
    await expect.poll(() => page.locator(".z77-row").allInnerTexts(), { timeout: 10_000 }).toEqual([expect.stringContaining("alpha one more"), expect.stringContaining("beta two")]);
    await back(page).click();
    await closed(page);
    // The control that asked for a view can be gone once it is shown: focus then goes to that view's tab.
    await page.locator("[data-stash-btn]").click();
    await page.locator('[data-stash-btn][aria-pressed="true"]').waitFor();
    await ready(page);
    await page.goto(page.url() + "&stash-view=script");
    await ready(page);
    await page.locator("[data-xshow-opt]").filter({ hasText: "Notes" }).click();
    await page.waitForURL(url => !url.searchParams.has("stash-view"));
    await ready(page);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  });
});

it("a Viewer can open it too, and Sorting leaves it out", async () => {
  const viewer = await open(1024, { who: "viewer", query: "" });
  await prompter(viewer).click();
  await viewer.locator(".z77-row").first().waitFor();
  await back(viewer).click();
  await closed(viewer);
  if (process.env.VERA_PICTURES) {
    const page = await open(1400);
    await prompter(page).click();
    await page.locator(".z77-row").first().waitFor();
    await page.screenshot({ path: `${process.env.VERA_PICTURES}/page.png` });
    await page.context().close();
  }
  const owner = await open(1024, { query: "&z56-state=sorting" });
  await owner.locator("[data-oback]").waitFor();
  expect(await prompter(owner).count()).toBe(0);
  await Promise.all([viewer.context().close(), owner.context().close()]);
});

it("keeps the place in a long script through someone else's edits, a new window size and a reload", async () => {
  await studio(Array.from({ length: 60 }, (_, i) => `row ${i} with a few words in it`), async ({ h: host, rows, open: openAs }) => {
    const [a, b] = await Promise.all([openAs("owner"), openAs("editor")]);
    await scrollTo(a, 1500);
    /** The first row in view, and how far down it is. */
    const place = () => a.evaluate(() => {
      const view = document.querySelector("#next-page-scroller")!.getBoundingClientRect();
      const row = [...document.querySelectorAll("#z20-script [data-prose]")].find(node => node.getBoundingClientRect().top >= view.top)!;
      return [row.textContent, Math.round(row.getBoundingClientRect().top - view.top)];
    });
    const at = await place();
    await prompter(a).click();
    await expect.poll(() => a.locator(".z77-row").count()).toBe(60);
    // A new row below the reader's place: the script is redrawn under this page.
    await caret(b, rows[55]!, 7);
    await b.keyboard.press("Enter");
    await b.keyboard.type("more");
    await b.keyboard.press("Tab");
    await expect.poll(async () => (await savedTexts(host)).length, { timeout: 10_000 }).toBeGreaterThan(60);
    const count = (await savedTexts(host)).length;
    await expect.poll(() => a.locator(".z77-row").count(), { timeout: 10_000 }).toBe(count);
    await back(a).click();
    await closed(a);
    expect(await place()).toEqual(at);
    await prompter(a).click();
    await a.locator(".z77-row").first().waitFor();
    await a.setViewportSize({ width: 1280, height: 700 });
    await back(a).click();
    await closed(a);
    expect(await place()).toEqual(at);
    await prompter(a).click();
    await a.locator(".z77-row").first().waitFor();
    await a.reload();
    await a.locator(".z77-row").first().waitFor();
    await ready(a);
    await back(a).click();
    await closed(a);
    expect(await place()).toEqual(at);
  });
});
