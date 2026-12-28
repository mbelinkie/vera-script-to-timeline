import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { choose, narrationRow, takesFixture } from "./presenter-takes-fixture.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
let browser: Browser, h: Awaited<ReturnType<typeof takesFixture>>;
let recorded: Promise<void> | undefined;
beforeAll(async () => { [browser, h] = await Promise.all([chromium.launch(), takesFixture(true)]); });
afterAll(async () => { await browser?.close(); await h?.stop(); });

async function open(width: number, height: number, who = "viewer") {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(h.origin + "/next/?project=" + h.projectId);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  return page;
}
const opener = (page: Page) => page.getByRole("button", { name: "Presenter takes", exact: true });
const panel = (page: Page) => page.getByRole("region", { name: "Takes panel" });
const pageHasNoSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth);

async function tabTo(page: Page, label: string) {
  const target = page.getByRole("button", { name: label, exact: true });
  for (let index = 0; index < 100; index++) {
    if (await target.evaluate(node => node === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Could not reach " + label + " by Tab");
}

it("adds only the button to unrecorded Authoring and explains the empty view", async () => {
  const page = await open(1024, 768, "owner");
  try {
    const script = page.locator("#z20-script");
    const words = await script.locator("[data-prose]").allTextContents();
    const before = await script.boundingBox();
    await tabTo(page, "Presenter takes");
    await page.keyboard.press("Enter");
    await page.getByText("No presenter recordings yet.").waitFor();
    expect(await panel(page).count()).toBe(0);
    expect(await script.locator("[data-prose]").allTextContents()).toEqual(words);
    await page.keyboard.press("Enter");
    await page.getByText("No presenter recordings yet.").waitFor({ state: "detached" });
    expect(await script.boundingBox()).toEqual(before);
    expect(await opener(page).evaluate(node => node === document.activeElement)).toBe(true);
    expect(await pageHasNoSideScroll(page)).toBe(true);
  } finally { await page.context().close(); }
});

async function recordScript() {
  const analysis = await h.publish(0);
  const { document } = await h.saved();
  const row = narrationRow(document, 1);
  const preferred = analysis.takes.find(take => take.rowId === row.id && take.number === 1)!.readings[0]!;
  choose(row, preferred.readingId, analysis.sentences[preferred.sentenceIndex]!.words);
  await h.save(document);
}

it.each([[1024, 768], [1280, 800]])("reads the real script and resizes by keyboard at %i × %i", async (width, height) => {
  await (recorded ??= recordScript());
  const page = await open(width, height);
  try {
    const url = page.url();
    const scroller = page.locator("#next-page-scroller");
    const previousScroll = await scroller.evaluate(node => node.scrollTop);
    await tabTo(page, "Presenter takes");
    await page.keyboard.press("Space");
    await panel(page).getByText("Current edit").waitFor();
    expect(await opener(page).getAttribute("aria-pressed")).toBe("true");
    expect((await panel(page).boundingBox())!.width).toBe(340);
    expect(await page.locator("[data-takes-selected] [data-prose]").textContent()).toContain("The harbor gate opened at dawn.");
    expect(await panel(page).getByRole("columnheader", { name: "Sentence 12" }).count()).toBe(1);
    expect(await panel(page).getByText("Suggested", { exact: false }).count()).toBeGreaterThan(0);
    const grid = panel(page).getByRole("region", { name: "Takes for row 1" });
    expect(await grid.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    expect(await pageHasNoSideScroll(page)).toBe(true);

    await tabTo(page, "Show takes for row 2");
    await page.keyboard.press("Enter");
    await panel(page).getByText("Shortlist", { exact: true }).waitFor();
    expect(await panel(page).getByText("2 shoot days", { exact: true }).count()).toBe(1);
    expect(await panel(page).getByText(/pickups\.wav/u).count()).toBe(1);
    expect(await page.locator("[data-takes-selected] .takes-voice").textContent()).toBe("Voice-over");

    await tabTo(page, "Show takes for row 3");
    await page.keyboard.press("Enter");
    await panel(page).getByText("shot 15 Dec · audio only").waitFor();
    await page.keyboard.press("Tab");
    const divider = panel(page).getByRole("separator", { name: "Resize the takes panel" });
    expect(await divider.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press("ArrowLeft");
    expect((await panel(page).boundingBox())!.width).toBe(356);
    expect(await pageHasNoSideScroll(page)).toBe(true);
    await tabTo(page, "Done");
    await page.keyboard.press("Enter");
    await panel(page).waitFor({ state: "detached" });
    expect(await opener(page).evaluate(node => node === document.activeElement)).toBe(true);
    expect(await scroller.evaluate(node => node.scrollTop)).toBe(previousScroll);
    expect(page.url()).toBe(url);
  } finally { await page.context().close(); }
});

it("resizes the panel from its left edge", async () => {
  await (recorded ??= recordScript());
  const page = await open(1024, 768);
  try {
    await opener(page).click();
    const divider = panel(page).getByRole("separator", { name: "Resize the takes panel" });
    await divider.waitFor();
    const box = (await divider.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 48, y, { steps: 3 });
    await page.mouse.up();
    expect((await panel(page).boundingBox())!.width).toBe(388);
    expect(await pageHasNoSideScroll(page)).toBe(true);
  } finally { await page.context().close(); }
});
