import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { caret, savedTexts, shows, studio } from "./next-live-studio.js";

// #1181: the Prompter page beside other people's edits and across Back, on the real host.
const rows = (page: Page) => page.locator(".z77-row").allInnerTexts();
const create = (page: Page) => page.getByRole("button", { name: "Create prompter script" });
const long = (word: string) => Array.from({ length: 60 }, (_, index) => word + index).join(" ");

it("follows someone else's edit in place, and never offers the older file", async () => {
  await studio([long("alpha"), long("beta"), long("gamma"), long("delta"), "epsilon five"], async ({ h, rows: ids, open }) => {
    const [a, b] = await Promise.all([open("owner", "&float=prompter"), open("editor")]);
    await expect.poll(() => rows(a).then(all => all.length)).toBe(5);
    expect(await a.evaluate(() => document.activeElement?.textContent)).toBe("Prompter script");
    await create(a).click();
    const download = a.getByRole("button", { name: "Download prompter text" });
    await download.waitFor();
    await a.getByRole("button", { name: "Show what “Section labels” does" }).click();
    const scroller = a.locator(".z77-scroll");
    await scroller.evaluate(node => { node.scrollTop = 120; });

    // A structural edit, which redraws A's script.
    await caret(b, ids[4]!, 7);
    await b.keyboard.press("Tab");
    await expect.poll(() => rows(a).then(all => all.slice(-2).map(text => text.trim())), { timeout: 10_000 }).toEqual(["epsilon", "five"]);
    expect(await download.count()).toBe(0);
    expect(await scroller.evaluate(node => node.scrollTop)).toBe(120);
    expect(await a.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Hide what “Section labels” does");
    expect(await a.locator(".z77-popup").count()).toBe(1);
    expect((await savedTexts(h)).slice(-2)).toEqual(["epsilon", "five"]);
  });
}, 90_000);

it("shows the script again after writing in it and pressing Back", async () => {
  await studio(["alpha one", "beta two"], async ({ rows: ids, open }) => {
    const page = await open("owner", "&float=prompter");
    await expect.poll(() => rows(page).then(all => all.length)).toBe(2);
    await page.getByRole("button", { name: "← Back to script" }).click();
    await page.waitForURL(url => !url.searchParams.has("float"));
    await shows(page, ["alpha one", "beta two"]);
    // Back while a row is still being written in.
    await caret(page, ids[0]!, 5);
    await page.goBack();
    await expect.poll(() => rows(page).then(all => all.length), { timeout: 10_000 }).toBe(2);
    await expect.poll(() => create(page).getAttribute("aria-disabled")).toBe("false");
    expect(await page.locator("[data-z77-prompter]").innerText()).not.toContain("Save your script");
  });
}, 90_000);

it("keeps full exports and updates the toolbar when words change, are typed back, or are deleted", async () => {
  await studio(["Alpha one.", "Beta two."], async ({ h, rows: ids, open }) => {
    const page = await open("owner");
    const prompter = page.locator("[data-prompter-btn]");
    const badge = prompter.locator("[data-prompter-count]");
    const tooltip = prompter.getByRole("tooltip");
    const back = page.getByRole("button", { name: "← Back to script" });
    const copy = page.getByRole("button", { name: "Copy prompter text" });
    const history = async () => (await h.db.query<{
      created_at: Date; snapshot: { scope: string; text: string; lines: { rowId: string }[] };
    }>("SELECT created_at,snapshot FROM stt_prompter_exports ORDER BY sequence")).rows;
    await prompter.click();
    await expect.poll(() => rows(page).then(all => all.length), { timeout: 10_000 }).toBe(2);
    expect(await history()).toEqual([]);
    await create(page).click();
    await copy.waitFor();
    const [first] = await history();
    expect(first?.created_at).toBeInstanceOf(Date);
    expect(first?.snapshot).toMatchObject({ scope: "full", text: "[OC] Alpha one.\n\nBeta two.\n" });
    expect(first?.snapshot.lines.map(line => line.rowId)).toEqual(ids);
    await back.click();

    await caret(page, ids[0]!, 6, 9);
    await page.keyboard.insertText("six");
    await expect.poll(() => badge.textContent(), { timeout: 10_000 }).toBe("1");
    await prompter.hover();
    expect(await tooltip.innerText()).toContain("1 line has changed since the last script");
    await page.mouse.move(0, 0);
    await prompter.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    expect(await tooltip.isVisible()).toBe(true);
    expect(await prompter.getAttribute("aria-describedby")).toBe(await tooltip.getAttribute("id"));

    await caret(page, ids[0]!, 6, 9);
    await page.keyboard.insertText("one");
    await expect.poll(() => badge.count(), { timeout: 10_000 }).toBe(0);
    expect(await savedTexts(h)).toEqual(["Alpha one.", "Beta two."]);
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: saved.revision, clientMutationId: randomUUID(),
      document: { ...saved.document, activeDraft: { ...saved.document.activeDraft, blocks: saved.document.activeDraft.blocks.slice(0, 1) } },
    });
    await page.reload();
    await expect.poll(() => badge.textContent(), { timeout: 10_000 }).toBe("1");
    await prompter.click();
    await expect.poll(() => create(page).getAttribute("aria-disabled")).toBe("false");
    await create(page).click();
    await copy.waitFor();
    await back.click();
    await expect.poll(() => badge.count(), { timeout: 10_000 }).toBe(0);
    const exports = await history();
    expect(exports).toHaveLength(2);
    expect(exports[0]).toEqual(first);
    expect(exports[1]?.snapshot.lines.map(line => line.rowId)).toEqual(ids.slice(0, 1));
  });
}, 90_000);
