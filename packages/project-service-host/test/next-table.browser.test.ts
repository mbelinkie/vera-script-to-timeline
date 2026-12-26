// DF-73 (#1177): placing and editing a Table on the real page, saved by the real host.
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { actAndHold, caret, interceptable, prose, savedTexts, status, studio, type Studio } from "./next-live-studio.js";

const panel = "[data-z73-panel]";
const at = (page: Page, key: string) => page.locator(`${panel} [data-z73-key="${key}"]`);
const saved = async ({ h, rows }: Studio) => {
  const block = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.find(({ id }) => id === rows[0]);
  return block?.type === "narration" ? block.overlayEvents.flatMap(event => event.table ? [event.table.values] : []) : [];
};
const sheet = [["PLACE", "COUNTRY", "TOTAL"], ["1", "Switzerland", "591"], ["2", "Croatia", "547"], ["3", "Ukraine", "453"]];
const paste = (page: Page, rows: string[][]) => at(page, "paste-here").evaluate((zone, text) => {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  zone.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
}, rows.map(row => row.join("\t")).join("\n"));
async function open(page: Page, row: string) {
  await caret(page, row, 0, 17);
  await prose(page, row).dispatchEvent("mouseup");
  await page.locator('[data-cmt-selbtn="visual"]').click();
  await page.locator('[data-z51-selection-menu] [data-z51-action="select:graphic"]').click();
  await page.locator('[data-z73-graphic-menu] [data-z51-action="select:table"]').click();
  await page.locator(panel).waitFor();
}

it("a Table is pasted, placed, edited and undone, and quick changes are not lost while one saves", async () => {
  await studio(["The jury and the public disagreed"], async (s) => {
    const page = await s.open("editor");
    await open(page, s.rows[0]!);
    expect(await at(page, "place").isDisabled()).toBe(true);
    await at(page, "title").fill("Top three");

    // A paste that is too big changes nothing and says what fits.
    await paste(page, Array.from({ length: 31 }, () => Array<string>(7).fill("x")));
    expect(await page.locator(`${panel} [role=alert]`).innerText()).toContain("It has 7 columns and 30 rows.");
    expect(await at(page, "title").inputValue()).toBe("Top three");
    await paste(page, sheet);
    await at(page, "row-2").check({ force: true });
    await at(page, "place").click();
    await expect.poll(() => saved(s)).toMatchObject([{ title: "Top three", tableData: sheet, highlightRows: [2], layout: "auto" }]);
    await page.locator(panel).waitFor({ state: "detached" });
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe("Edit table");
    expect(await page.locator("[data-z73-row]").innerText()).toContain("3 rows × 3 columns · row 2 highlighted");

    // Three changes in a row: each is its own Undo step, and none is dropped while the first saves.
    await page.keyboard.press("Enter");
    await page.locator(panel).waitFor();
    await at(page, "title").fill("The top three");
    await at(page, "row-1").check({ force: true });
    await at(page, "layout-two_groups").click();
    await expect.poll(() => saved(s)).toMatchObject([{ title: "The top three", highlightRows: [1, 2], layout: "two_groups" }]);
    await page.locator("[data-undo]").click();
    await expect.poll(() => saved(s)).toMatchObject([{ title: "The top three", highlightRows: [1, 2], layout: "auto" }]);
    await expect.poll(() => at(page, "layout-auto").getAttribute("aria-pressed")).toBe("true");

    // The highlight word: from the script with the mouse, or from the panel with the keyboard.
    await at(page, "pick").click();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await saved(s))[0]?.highlightWord?.quotedWord).toBe("jury");
    await at(page, "pick").click();
    await page.locator('[data-z73-pickable]').filter({ hasText: "The" }).first().click();
    await expect.poll(async () => (await saved(s))[0]?.highlightWord?.quotedWord).toBe("The");
    expect(await prose(page, s.rows[0]!).textContent()).toBe("The jury and the public disagreed");

    // Expand, then Escape back to the fields, then Escape to the card; the last typing is kept.
    await at(page, "expand").click();
    expect(await page.locator(panel).getAttribute("aria-label")).toBe("Table preview, full size");
    await page.keyboard.press("Escape");
    await at(page, "title").fill("Final top three");
    await page.keyboard.press("Escape");
    expect(await page.locator(panel).count()).toBe(0);
    await expect.poll(async () => (await saved(s))[0]?.title).toBe("Final top three");

    await page.locator("[data-z73-edit]").click();
    await at(page, "delete").click();
    await expect.poll(() => saved(s)).toEqual([]);
    await page.locator(panel).waitFor({ state: "detached" });
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await saved(s)).length).toBe(1);
    expect(await status(page)).not.toMatch(/could not|couldn’t|invalid/iu);
  });
}, 60_000);

it("words typed in the script while a Table saves are kept, and a refused save brings the panel back", async () => {
  await studio(["The jury and the public disagreed", "Second row"], async (s) => {
    const page = await s.open("editor", "", interceptable);
    await open(page, s.rows[0]!);
    await paste(page, sheet);
    await at(page, "place").click();
    await expect.poll(async () => (await saved(s)).length).toBe(1);
    await page.locator(panel).waitFor({ state: "detached" });
    await page.locator("[data-z73-edit]").click();
    await at(page, "title").fill("First title");
    const save = await actAndHold(page, "command", "the title", () => caret(page, s.rows[1]!, 10));
    await page.keyboard.type(" keeps every");
    await save.continue();
    await page.keyboard.type(" word typed here", { delay: 25 });
    await expect.poll(() => savedTexts(s.h)).toEqual(["The jury and the public disagreed", "Second row keeps every word typed here"]);
    await expect.poll(async () => (await saved(s))[0]?.title).toBe("First title");

    // Typing in the Table's own row doesn't stop its next change.
    await caret(page, s.rows[0]!, 33);
    await page.keyboard.type(" live");
    await expect.poll(async () => (await savedTexts(s.h))[0]).toBe("The jury and the public disagreed live");
    if (!await page.locator(panel).count()) await page.locator("[data-z73-edit]").click();
    await at(page, "row-3").check({ force: true });
    await expect.poll(async () => (await saved(s))[0]?.highlightRows).toEqual([3]);

    await at(page, "title").fill("Second title");
    const refused = await actAndHold(page, "command", "the title", () => page.keyboard.press("Escape"));
    await refused.fulfill({ status: 500, json: { error: "test" } });
    await page.locator(panel).waitFor();
    expect(await at(page, "title").inputValue()).toBe("Second title");
    await page.keyboard.press("Escape");
    expect(await page.locator(panel).count()).toBe(0);
    await expect.poll(() => page.locator("body").innerText()).toContain("Second title");
    expect((await saved(s))[0]?.title).toBe("First title");
  });
}, 60_000);
