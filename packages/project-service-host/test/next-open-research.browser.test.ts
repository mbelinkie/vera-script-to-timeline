import type { Page } from "playwright";
import { expect, it } from "vitest";
import { caret, savedTexts, studio, type Fixture } from "./next-live-studio.js";

// #2460: the header's Research switch and "Open in VERA Research" in the Add visual picker.
const switchTo = '#next-z10-header [data-mode="research"]';
const picker = "[data-z51-library-picker]", inPicker = picker + " [data-z51-picker-research]";
const ready = (page: Page) => page.locator('#next-frame[data-state="ready"]').waitFor();

/** VERA's own addresses, as the front door serves them: this page for Authoring, and Research beside it. */
async function atOwnAddress(h: Fixture, page: Page) {
  const base = `${h.origin}/p/${h.projectId}`, dialogs: string[] = [];
  // A page answered by the test has no network address of its own, so Chromium would
  // block its live editing socket to this computer unless the page may use it.
  await page.context().grantPermissions(["local-network-access"], { origin: h.origin });
  await page.route(url => url.pathname === `/p/${h.projectId}/authoring`, async route =>
    route.fulfill({ response: await route.fetch({ url: h.origin + "/next/" }) }));
  await page.route(url => url.pathname === `/p/${h.projectId}/research`, route =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><h1>Research</h1>" }));
  page.on("dialog", dialog => { dialogs.push(dialog.type()); void dialog.accept(); });
  await page.goto(base + "/authoring");
  await ready(page);
  return { authoring: base + "/authoring", research: base + "/research", dialogs };
}
async function openPicker(page: Page, rowId: string, media: "clip" | "still") {
  await page.locator(`[data-addvisual="${rowId}"]`).click();
  await page.locator(`[data-menu-pop] [data-z51-action="pick:${media}"]`).click();
  await page.locator(picker).waitFor();
}

it.each(["mouse", "keyboard"])("opens Research on this script's project from the header by %s, after saving what was just typed", async by => {
  await studio(["hello world"], async ({ h, rows, open, errors }) => {
    const page = await open("owner"), { research, dialogs } = await atOwnAddress(h, page);
    expect(await page.locator(switchTo).getAttribute("href")).toBe(research);
    await caret(page, rows[0]!, 5);
    await page.keyboard.type(" there");
    if (by === "mouse") await page.locator(switchTo).click(); else await page.locator(switchTo).press("Enter");
    await page.waitForURL(research);
    expect(await savedTexts(h)).toEqual(["hello there world"]);
    expect([dialogs, errors]).toEqual([[], []]);
  });
}, 60_000);

it.each([["mouse", "clip"], ["keyboard", "still"]] as const)("opens Research from the Add visual picker by %s (%s)", async (by, media) => {
  await studio(["hello world"], async ({ h, rows, open }) => {
    const page = await open("owner"), { research } = await atOwnAddress(h, page);
    await openPicker(page, rows[0]!, media);
    const link = page.locator(inPicker);
    expect(await link.innerText()).toBe(`Open in VERA Research\nif the ${media === "clip" ? "clip" : "still image"} you need is not logged yet`);
    if (by === "mouse") await link.click(); else await link.press("Enter");
    await page.waitForURL(research);
    expect(await savedTexts(h)).toEqual(["hello world"]);
  });
}, 60_000);

it("lets a Researcher, who only reads the script, open Research too", async () => {
  await studio(["hello world"], async ({ h, open }) => {
    await h.addResearcher();
    const page = await open("researcher"), { research } = await atOwnAddress(h, page);
    await page.locator(switchTo).click();
    await page.waitForURL(research);
  });
}, 60_000);

it("says why, and goes nowhere, where the page doesn't know Research's address", async () => {
  await studio(["hello world"], async ({ rows, open }) => {
    const page = await open("owner"), before = page.url(), link = page.locator(switchTo);
    expect(await link.getAttribute("href")).toBeNull();
    await link.focus();
    expect(await page.locator("#na-tip").innerText()).toBe("Research isn’t connected to this page");
    await page.keyboard.press("Enter");
    await link.click({ force: true });
    await openPicker(page, rows[0]!, "clip");
    expect(await page.locator(inPicker).innerText()).toBe("Open in VERA Research\nResearch isn’t connected to this page");
    expect(await page.locator("a" + inPicker.split(" ")[1]!).count()).toBe(0);
    await page.locator(inPicker).click();
    expect(page.url().split("&")[0]).toBe(before.split("&")[0]);
    expect(await page.locator(picker).count()).toBe(1);
  });
}, 60_000);
