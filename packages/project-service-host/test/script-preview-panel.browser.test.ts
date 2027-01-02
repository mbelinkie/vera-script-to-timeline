import { expect, it } from "vitest";
import { currentRow, named, openPanel, openScript, panel, rowText, saved, shot, sizes, toggle, toneVoice, type Opened } from "./script-preview-panel-fixture.js";

// #1921: the script preview's panel in the running rebuilt editor, against the real host and its saved script.
const box = async (page: Opened["page"], selector: string) => {
  const { x, y, width, height } = (await page.locator(selector).boundingBox())!;
  return { x, y, width, height, right: x + width, bottom: y + height };
};
const seconds = async (page: Opened["page"]) => {
  const [minutes, rest] = (await panel(page).locator(".preview-time").innerText()).split(" / ")[0]!.split(":").map(Number);
  return minutes! * 60 + rest!;
};
const playing = (page: Opened["page"]) => named(page, "Pause").count();
/** Everything on the page except the preview itself, as a person would see it. */
const layout = (page: Opened["page"]) => page.evaluate(() => {
  const at = (selector: string) => { const node = document.querySelector(selector)!, box = node.getBoundingClientRect(); return [selector, box.x, box.y, box.width, box.height, node.scrollTop]; };
  return ["#next-body-row", "#next-page-scroller", "#next-side-panel", "#next-footer", "#next-z10-header"].map(at);
});

it.each(sizes)("docks under the sidebar's open tab, enlarges and closes at $width", async size => {
  const { h, page, errors, stop } = await openScript(size);
  try {
    const wide = size.width === 1280, before = await layout(page), start = await saved(h);
    expect(await toggle(page).getAttribute("aria-expanded")).toBe("false");
    expect(await panel(page).count(), "hidden by default").toBe(0);
    const button = await box(page, "[data-preview-toggle]"), runtime = await box(page, "[data-r34rt]");
    expect([Math.round(button.width), Math.round(button.height)]).toEqual([89, 38]);
    expect(button.x, "right of the runtime estimate").toBeGreaterThan(runtime.right);
    expect(button.height).toBeCloseTo(runtime.height, 0);
    await shot(page, "1-closed", size);

    await openPanel(page);
    expect(await named(page, "Play this row only").count()).toBe(0);
    const side = await box(page, "#next-side-panel"), docked = await box(page, ".preview-box"), picture = await box(page, ".preview-picture"), footer = await box(page, "#next-footer");
    expect([Math.round(docked.width), Math.round(docked.height)]).toEqual(wide ? [340, 252] : [300, 229]);
    expect(docked.x).toBeCloseTo(side.x, 1);
    expect(docked.bottom).toBeCloseTo(footer.y, 1);
    expect(side.bottom, "the open tab ends where the panel begins").toBeCloseTo(docked.y, 1);
    expect(picture.width / picture.height).toBeCloseTo(16 / 9, 2);
    expect(await toggle(page).evaluate(node => getComputedStyle(node).backgroundColor)).toBe("rgb(196, 155, 80)");
    await shot(page, "2-docked", size);
    // Room for a long script's times beside the buttons.
    expect(await page.locator(".preview-time").evaluate(node => { node.textContent = "12:34 / 25:00"; return node.scrollWidth <= node.clientWidth; })).toBe(true);

    await named(page, "Enlarge preview").click();
    const large = await box(page, ".preview-box"), body = await box(page, "#next-body-row");
    for (const edge of ["x", "y", "right", "bottom"] as const) expect(large[edge]).toBeCloseTo(body[edge], 0);
    expect((await box(page, ".preview-lower")).width).toBeLessThanOrEqual(960);
    const big = await box(page, ".preview-picture");
    expect(big.width / big.height).toBeCloseTo(16 / 9, 2);
    expect(big.height + (await box(page, ".preview-lower")).height, "as large as fits").toBeGreaterThan(Math.min(large.height, large.width * 9 / 16) - 2);
    await shot(page, "3-large", size);
    await page.keyboard.press("Escape");
    expect(await panel(page).count(), "Escape leaves the panel open").toBe(1);
    expect(await box(page, ".preview-box")).toEqual(docked);
    await named(page, "Close preview").click();
    expect(await panel(page).count()).toBe(0);
    expect(await layout(page), "closing restores the screen exactly").toEqual(before);
    expect(await saved(h)).toEqual(start);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 60_000);

it.each(sizes)("floats in the corner while the sidebar is closed at $width", async size => {
  const { page, errors, stop } = await openScript(size, { query: "&panel=closed" });
  try {
    await openPanel(page);
    const floating = await box(page, ".preview-box"), body = await box(page, "#next-body-row");
    expect([Math.round(floating.width), Math.round(floating.height)]).toEqual(size.width === 1280 ? [340, 252] : [300, 229]);
    expect(body.right - floating.right).toBeCloseTo(14, 1);
    expect(body.bottom - floating.bottom).toBeCloseTo(14, 1);
    expect(await page.locator(".preview-box").evaluate(node => getComputedStyle(node).borderRadius)).toBe("8px");
    await shot(page, "4-floating", size);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 60_000);

it.each(sizes)("shrinks with Escape after clicking the enlarged picture at $width", async size => {
  const { page, stop } = await openScript(size);
  try {
    await openPanel(page);
    await named(page, "Enlarge preview").click();
    await panel(page).locator(".preview-picture").click();
    await page.keyboard.press("Escape");
    expect(await named(page, "Enlarge preview").isVisible()).toBe(true);
  } finally { await stop(); }
}, 60_000);

it("plays from the writer's row, follows the script, and gives back the place it scrolled away from", async () => {
  const { page, rows, errors, stop } = await openScript(sizes[1], { voice: toneVoice() });
  try {
    await rowText(page, rows[1]!).click();
    const place = () => page.locator("#next-page-scroller").evaluate(node => node.scrollTop);
    const before = await place();
    await openPanel(page);
    expect(await currentRow(page)).toEqual([rows[1]!.id]);
    const look = await page.locator("[data-preview-row]").evaluate(node => { const style = getComputedStyle(node); return [style.backgroundColor, style.boxShadow]; });
    expect(look).toEqual(["rgb(255, 250, 240)", "rgb(196, 155, 80) 4px 0px 0px 0px inset"]);
    await named(page, "Play").click();
    await expect.poll(() => playing(page)).toBe(1);
    expect(await rowText(page, rows[1]!).evaluate(node => node === document.activeElement), "the caret stays in the script").toBe(true);
    await expect.poll(() => currentRow(page)).toEqual([rows[2]!.id]);
    await shot(page, "5-playing", sizes[1]);
    // Clicking a row moves the start there, and what is playing carries on from it.
    await page.locator(`[data-z20-block="${rows[4]!.id}"]`).scrollIntoViewIfNeeded();
    await page.locator("#next-page-scroller").evaluate((node, top) => { node.scrollTop = top; }, before);
    await panel(page).getByRole("slider").press("End");
    await expect.poll(() => playing(page)).toBe(0);
    await named(page, "Play").click();
    await expect.poll(() => currentRow(page), { message: "after the end, from the writer's row again" }).toEqual([rows[1]!.id]);
    await expect.poll(place, { message: "the script scrolls to follow" }).not.toBe(before);
    // Moving the caret by keyboard does not interrupt it, but the next Play starts there.
    await rowText(page, rows[0]!).evaluate(node => (node as HTMLElement).focus({ preventScroll: true }));
    expect(await playing(page)).toBe(1);
    await panel(page).getByRole("slider").press("End");
    await expect.poll(() => playing(page)).toBe(0);
    await named(page, "Play").click();
    await expect.poll(() => currentRow(page)).toEqual([rows[0]!.id]);
    await named(page, "Close preview").click();
    expect(await place()).toBe(before);
    expect(await rowText(page, rows[0]!).evaluate(node => node === document.activeElement)).toBe(true);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 90_000);

it("plays through the end, moves the start to a clicked row, and pauses for typing without losing a key", async () => {
  const { h, page, rows, errors, stop } = await openScript(sizes[0], { voice: toneVoice() });
  try {
    const start = await saved(h);
    await openPanel(page);
    await rowText(page, rows[3]!).click();
    await expect.poll(() => currentRow(page)).toEqual([rows[3]!.id]);
    await named(page, "Play").click();
    await expect.poll(() => playing(page)).toBe(1);
    await expect.poll(() => currentRow(page)).toEqual([rows[4]!.id]);
    await expect.poll(() => playing(page), { message: "stops at the script's end", timeout: 30_000 }).toBe(0);
    expect(await currentRow(page)).toEqual([rows.at(-1)!.id]);
    expect(await saved(h), "playing saves nothing").toEqual(start);
    expect(await page.locator("[data-undo]").first().getAttribute("aria-disabled"), "and adds nothing to Undo").toBe("true");

    await named(page, "Play").click();
    await expect.poll(() => playing(page)).toBe(1);
    await rowText(page, rows[0]!).click();
    await expect.poll(() => currentRow(page)).toEqual([rows[0]!.id]);
    expect(await playing(page)).toBe(1);
    await page.keyboard.press("End");
    await page.keyboard.type(" Quietly.");
    expect(await playing(page), "typing pauses").toBe(0);
    await expect.poll(async () => (await saved(h)).document.activeDraft.blocks[0]).toMatchObject({ text: rows[0]!.text + " Quietly." });
    // The next Play uses the new words: the row is longer than it was.
    const planned = page.waitForResponse(response => /preview-plan/u.test(response.url()) && response.ok());
    await named(page, "Play").click();
    const { plan } = await (await planned).json() as { plan: { rows: { words: { text: string }[] }[] } };
    expect(plan.rows[0]!.words.at(-1)!.text).toMatch(/^Quietly/u);
    await expect.poll(() => playing(page)).toBe(1);
    expect(await currentRow(page)).toEqual([rows[0]!.id]);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 90_000);

it("starts from the last edited row when no script row is active", async () => {
  const { h, page, rows, stop } = await openScript(sizes[0], { voice: toneVoice() });
  try {
    await rowText(page, rows[2]!).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Quietly.");
    await expect.poll(async () => (await saved(h)).document.activeDraft.blocks[2]).toMatchObject({ text: rows[2]!.text + " Quietly." });
    await rowText(page, rows[0]!).click();
    await toggle(page).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => currentRow(page)).toEqual([rows[2]!.id]);
    await named(page, "Play").click();
    await expect.poll(() => currentRow(page)).toEqual([rows[3]!.id]);
  } finally { await stop(); }
}, 60_000);

it("works by keyboard, and closing gives the focus back", async () => {
  const { page, errors, stop } = await openScript(sizes[0], { voice: toneVoice() });
  try {
    const focus = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.replace(/^[▶❚]+/u, ""));
    await toggle(page).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => named(page, "Play").isEnabled()).toBe(true);
    expect(await toggle(page).evaluate(node => node === document.activeElement), "opening moves nothing").toBe(true);
    // Shift+Tab walks back past the runtime button into the panel.
    const order: (string | null | undefined)[] = [];
    for (let i = 0; i < 5; i += 1) { await page.keyboard.press("Shift+Tab"); order.push(await focus()); }
    expect(order.slice(1)).toEqual(["Close preview", "Enlarge preview", "Play", "Preview position"]);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    expect(await seconds(page)).toBe(2);
    expect(await panel(page).getByRole("slider").getAttribute("aria-valuetext")).toMatch(/^0:02 of 0:\d\d$/u);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await expect.poll(() => playing(page)).toBe(1);
    await page.keyboard.press("Space");
    await expect.poll(() => playing(page)).toBe(0);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    expect(await focus()).toBe("Shrink preview");
    expect(await page.locator("#next-body-row").evaluate(node => (node as HTMLElement).inert), "what it covers is out of reach").toBe(true);
    await page.keyboard.press("Escape");
    expect(await focus()).toBe("Enlarge preview");
    expect(await page.locator("#next-body-row").evaluate(node => (node as HTMLElement).inert)).toBe(false);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    expect(await panel(page).count()).toBe(0);
    expect(await toggle(page).evaluate(node => node === document.activeElement)).toBe(true);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 60_000);

it("says why there is nothing to play, and shows trouble without blocking the script", async () => {
  const { h, page, rows, errors, stop } = await openScript(sizes[0], { texts: [""] });
  try {
    await toggle(page).click();
    await expect.poll(() => panel(page).getByRole("status").innerText()).toBe("Nothing to play yet. Write some narration or add a picture first.");
    expect(await named(page, "Play").isDisabled()).toBe(true);
    // The host stops answering: the panel says so, and typing still saves.
    await page.route("**/preview-plan**", route => route.fulfill({ status: 503, json: { error: "preview_unavailable" } }));
    await rowText(page, rows[0]!).click();
    await page.keyboard.type("A bell.");
    await expect.poll(async () => (await saved(h)).document.activeDraft.blocks[0]).toMatchObject({ text: "A bell." });
    await expect.poll(() => panel(page).getByRole("status").innerText()).toBe("Couldn’t get the preview ready. Press Play to try again.");
    await page.unroute("**/preview-plan**");
    await named(page, "Play").click();
    await expect.poll(() => playing(page)).toBe(1);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 60_000);

it("works for a Viewer, who can't edit", async () => {
  const { h, page, rows, errors, stop } = await openScript(sizes[0], { as: "viewer", voice: toneVoice() });
  try {
    const start = await saved(h);
    await openPanel(page);
    await rowText(page, rows[2]!).click();
    await expect.poll(() => currentRow(page)).toEqual([rows[2]!.id]);
    await named(page, "Play").click();
    await expect.poll(() => playing(page)).toBe(1);
    await expect.poll(() => currentRow(page)).toEqual([rows[3]!.id]);
    await named(page, "Close preview").click();
    expect(await currentRow(page)).toEqual([]);
    expect(await saved(h)).toEqual(start);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 60_000);

it("keeps its place through typing, a resize, another tab and Sorting", async () => {
  const { h, page, rows, prepared, errors, stop } = await openScript(sizes[0]);
  try {
    let plans = 0;
    page.on("request", request => { if (/preview-plan/u.test(request.url())) plans += 1; });
    await openPanel(page);
    await expect.poll(() => prepared.length, { message: "copies are made before they are needed" }).toBe(1);
    // The photo is really on screen in its own row.
    await rowText(page, rows[1]!).click();
    await expect.poll(() => page.locator(".script-preview-stage img").evaluateAll(images => (images as HTMLImageElement[]).some(image => image.naturalWidth === 960 && image.style.zIndex === "1"))).toBe(true);
    await shot(page, "6-photo", sizes[0]);
    await page.keyboard.press("End");
    const asked = plans;
    await page.keyboard.type(" It leaves again at noon, and again at six.", { delay: 25 });
    expect(plans - asked, "a key never asks for a plan of its own").toBeLessThanOrEqual(1);
    await expect.poll(async () => (await saved(h)).document.activeDraft.blocks[1]).toMatchObject({ text: rows[1]!.text + " It leaves again at noon, and again at six." });
    expect(await currentRow(page)).toEqual([rows[1]!.id]);

    await page.setViewportSize(sizes[1]);
    await expect.poll(async () => Math.round((await box(page, ".preview-box")).width)).toBe(300);
    expect((await box(page, ".preview-box")).bottom).toBeCloseTo((await box(page, "#next-footer")).y, 1);
    expect(await toggle(page).getAttribute("aria-expanded"), "the redrawn footer still shows it open").toBe("true");
    await page.getByRole("button", { name: /^Stash/u }).first().click();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    expect(await panel(page).count()).toBe(1);
    expect((await box(page, "#next-side-panel")).bottom).toBeCloseTo((await box(page, ".preview-box")).y, 1);
    expect(await currentRow(page)).toEqual([rows[1]!.id]);
    await page.locator("[data-otosort]").click();
    await page.locator("#next-sort-toolbar").waitFor();
    expect(await panel(page).count(), "Sorting hides the script and the footer, so the preview closes").toBe(0);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 60_000);
