import type { Page } from "playwright";
import { expect, it } from "vitest";
import { caret, prose, savedTexts, shows, status, studio, texts } from "./next-live-studio.js";

// #1979: edits the host saves itself (Stash placement, Restore) and Sorting, with
// two signed-in people on /next/. Each arrives on the other page without a reload.

const undoFocused = (page: Page) => expect.poll(() =>
  page.evaluate(() => document.activeElement?.hasAttribute("data-undo"))).toBe(true);
async function stashRow(page: Page, rowId: string) {
  await prose(page, rowId).hover();
  await page.locator(`[data-rowmenu="${rowId}"]`).click();
  await page.locator('[data-cmt-rm-item="stash"]').click();
  await undoFocused(page);
}
/** Place or copy a Stash item at the first place offered whose label has `where`. */
async function fromStash(page: Page, rowId: string, act: "place" | "copy", where: RegExp) {
  await page.locator(`[data-more="${rowId}"]`).click();
  await page.locator(`[data-sact="${act}"]`).click();
  await page.locator("[data-place] [data-gap]").filter({ hasText: where }).first().click();
  await page.locator("[data-placego]").click();
  await page.locator("[data-place]").first().waitFor({ state: "detached" });
}

it("returns and copies Stash material while the other person types, and undoes only that", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&panel=stash"), open("editor", "&panel=stash")]);
    await stashRow(a, rows[1]!);
    await shows(b, ["alpha one", "gamma three"]);
    await b.locator(`[data-more="${rows[1]!}"]`).waitFor();

    // B types all the way through A's Return.
    await caret(b, rows[0]!, 9);
    const typing = b.keyboard.type(" and B keeps typing here", { delay: 60 });
    await fromStash(a, rows[1]!, "place", /^After .alpha/u);
    await typing;
    expect(await status(a)).toBe("");
    const returned = ["alpha one and B keeps typing here", "beta two", "gamma three"];
    await shows(b, returned);
    await shows(a, returned);
    expect(await status(a)).toBe("");
    expect(await b.locator(`[data-more="${rows[1]!}"]`).count()).toBe(0);

    // Undo puts back only the Return; B's words stay. Redo returns it again.
    await a.locator("[data-undo]").click();
    await shows(b, ["alpha one and B keeps typing here", "gamma three"]);
    await shows(a, ["alpha one and B keeps typing here", "gamma three"]);
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await shows(b, returned);
    await shows(a, returned);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(returned);

    // A copy leaves the Stash item where it is.
    await stashRow(a, rows[2]!);
    await b.locator(`[data-more="${rows[2]!}"]`).waitFor();
    await fromStash(b, rows[2]!, "copy", /^After .alpha/u);
    await expect.poll(async () => (await texts(a)).filter(text => text === "gamma three").length).toBe(1);
    expect(await a.locator(`[data-more="${rows[2]!}"]`).count()).toBe(1);
    await expect.poll(() => texts(a)).toEqual(await texts(b));
  });
}, 90_000);

it("refuses to undo a Return once the other person has written in the row", async () => {
  await studio(["alpha one", "beta two"], async ({ rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&panel=stash"), open("editor")]);
    await caret(a, rows[0]!, 9);
    await a.keyboard.type(" mine");
    await stashRow(a, rows[1]!);
    await fromStash(a, rows[1]!, "place", /^After .alpha/u);
    await expect.poll(async () => (await texts(b)).length).toBe(2);
    await caret(b, rows[1]!, 8);
    await b.keyboard.type(" kept");
    await expect.poll(async () => (await texts(a)).includes("beta two kept")).toBe(true);
    await a.locator("[data-undo]").click();
    await expect.poll(() => status(a)).toContain("could not be applied because the affected edit changed.");
    expect((await texts(b)).includes("beta two kept")).toBe(true);
  });
}, 90_000);
