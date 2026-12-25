// DF-72 (#1176): placing and editing a lower third on the real page, saved by the real host.
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { caret, prose, status, studio, type Studio } from "./next-live-studio.js";

const panel = "[data-z72-panel]";
const field = (page: Page, name: string) => page.locator(`${panel} [data-f="${name}"]`);
const saved = async ({ h, rows }: Studio) => {
  const block = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.find(({ id }) => id === rows[0]);
  return block?.type === "narration" ? block.overlayEvents.map(event => event.lowerThird?.values) : [];
};
const focused = (page: Page) => page.evaluate(() => {
  const at = document.activeElement!;
  return at.getAttribute("data-f") ?? (at.hasAttribute("data-z33-card") ? "card" : at.tagName);
});
async function choose(page: Page, row: string) {
  await caret(page, row, 0, 9);
  await prose(page, row).dispatchEvent("mouseup");
  await page.locator('[data-cmt-selbtn="visual"]').click();
  await page.locator('[data-z51-selection-menu] [data-z51-action="select:graphic"]').click();
  await page.locator(panel).waitFor();
}

it("a lower third is placed on words, then each change saves by itself, and Undo follows in the open panel", async () => {
  await studio(["Nemo sang The Code"], async (s) => {
    const page = await s.open("editor");
    await choose(page, s.rows[0]!);
    expect(await page.locator(panel).innerText()).toContain("V4 over “Nemo sang”");

    // Nothing is placed until there is a Country and a Year.
    await page.locator("[data-z72-place]").click();
    expect(await page.locator("[data-z72-status]").innerText()).toBe("Choose a Country.");
    expect(await focused(page)).toBe("country");
    await field(page, "country").selectOption("switzerland");
    await page.locator("[data-z72-place]").click();
    expect(await focused(page)).toBe("year");
    expect(await saved(s)).toEqual([]);
    await field(page, "year").fill("2024");
    expect(await field(page, "top").inputValue()).toBe("“The Code”");
    await page.locator("[data-z72-place]").click();
    const first = { country: "switzerland", year: 2024, topLineOverride: null, bottomLineOverride: null, badgeOverrideAssetId: null };
    await expect.poll(() => saved(s)).toEqual([first]);
    await page.locator(panel).waitFor({ state: "detached" });
    await expect.poll(() => focused(page)).toBe("card");

    // The card opens it again. There is no Save button: a change saves as it is made.
    await page.keyboard.press("Enter");
    await page.locator(panel).waitFor();
    expect(await page.locator(`${panel} button`).count()).toBe(1);
    await field(page, "year").fill("2023");
    await page.keyboard.press("Tab");
    await expect.poll(() => saved(s)).toEqual([{ ...first, year: 2023 }]);
    await page.locator("[data-undo]").click();
    await expect.poll(() => saved(s)).toEqual([first]);
    await expect.poll(() => field(page, "year").inputValue()).toBe("2024");

    // An override starts from the automatic words. Typing goes on while the save redraws the script.
    await field(page, "ovr-top").check();
    await expect.poll(() => saved(s)).toEqual([{ ...first, topLineOverride: "“The Code”" }]);
    await field(page, "top").fill("The winner");
    await page.keyboard.press("Enter");
    await page.keyboard.type("!");
    await expect.poll(async () => (await saved(s))[0]?.topLineOverride).toBe("The winner");
    expect(await field(page, "top").inputValue()).toBe("The winner!");
    expect(await focused(page)).toBe("top");

    // Closing keeps the last words, and focus goes back to the card.
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await saved(s))[0]?.topLineOverride).toBe("The winner!");
    expect(await page.locator(panel).count()).toBe(0);
    await expect.poll(() => focused(page)).toBe("card");

    // Otis has no Year; going back to a country asks for one before saving.
    await page.locator("[data-z33-card]").click();
    await field(page, "country").selectOption("otis");
    await expect.poll(async () => (await saved(s))[0]).toMatchObject({ country: "otis" });
    expect((await saved(s))[0]).not.toHaveProperty("year");
    expect(await field(page, "year").isDisabled()).toBe(true);
    await field(page, "country").selectOption("croatia");
    expect(await page.locator("[data-z72-status]").innerText()).toBe("Enter a Year as a whole number.");
    expect((await saved(s))[0]?.country).toBe("otis");
    await field(page, "fclose").click();
    expect(await page.locator(panel).count()).toBe(0);
    expect((await saved(s))[0]?.country).toBe("otis");
    expect(await status(page)).not.toMatch(/could not|couldn’t/iu);
  });
}, 60_000);

it("the panel moves by its header and a menu opened elsewhere closes it", async () => {
  await studio(["Nemo sang The Code"], async (s) => {
    const page = await s.open("editor");
    await choose(page, s.rows[0]!);
    const before = (await page.locator(panel).boundingBox())!;
    await page.mouse.move(before.x + 60, before.y + 15);
    await page.mouse.down();
    await page.mouse.move(before.x - 140, before.y + 65, { steps: 4 });
    await page.mouse.up();
    const after = (await page.locator(panel).boundingBox())!;
    expect([after.x - before.x, after.y - before.y].map(Math.round)).toEqual([-200, 50]);
    await field(page, "fclose").click();
    expect(await page.locator(panel).count()).toBe(0);
    expect(await saved(s)).toEqual([]);
    await choose(page, s.rows[0]!);
    await page.locator(`[data-rowmenu="${s.rows[0]!}"]`).click({ force: true });
    await expect.poll(() => page.locator(panel).count()).toBe(0);
  });
}, 60_000);
