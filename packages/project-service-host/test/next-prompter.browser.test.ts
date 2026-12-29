import { readFile } from "node:fs/promises";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, opened, savedTexts, shows, studio } from "./next-live-studio.js";
import { base, camera, clip, follow, narration, script } from "./review-pilot/harbor.js";

// #1181: the Prompter page beside other people's edits and across Back, on the real host.
const rows = (page: Page) => page.locator(".z77-row").allInnerTexts();
const create = (page: Page) => page.getByRole("button", { name: "Create prompter script" });
const long = (word: string) => Array.from({ length: 60 }, (_, index) => word + index).join(" ");

it.each([[1280, 800], [1024, 768]])("simplifies the preview, copied and downloaded text at %ix%i", async (width, height) => {
  const row = narration(1, "Watch the passing ferry now.", at => [
    base(11, camera("wide")), follow(12, at("the passing"), clip(12, "Ferry")), follow(13, at("now."), camera("wide")),
  ]);
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    false, undefined, undefined, undefined, script([row]));
  await opened(h, async ({ open }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const before = await saved();
    const page = await open("owner", "&float=prompter", async page => {
      await page.setViewportSize({ width, height });
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    });
    const simplify = page.getByRole("checkbox", { name: "Simplify brief camera changes" });
    const download = page.getByRole("button", { name: "Download prompter text" });
    const copy = page.getByRole("button", { name: "Copy prompter text" });
    const drawn = () => page.locator(".z77-row").evaluateAll(nodes => nodes.map(row =>
      [...row.childNodes].map(node => node.nodeType === 3 ? node.textContent : "[" + node.textContent + "]").join(""),
    ).join("\n\n") + "\n");
    const original = "[OC] Watch [VO] the passing ferry [OC] now.\n";
    const simplified = "[OC] Watch the passing ferry now.\n";
    expect(await simplify.getAttribute("aria-checked")).toBe("false");
    await expect.poll(drawn).toBe(original);
    await create(page).press("Enter");
    await download.waitFor();

    await simplify.press("Space");
    expect(await simplify.getAttribute("aria-checked")).toBe("true");
    await expect.poll(drawn).toBe(simplified);
    expect(await download.count()).toBe(0);
    expect(await copy.count()).toBe(0);
    await create(page).press("Enter");
    await copy.waitFor();
    expect(await drawn()).toBe(simplified);
    await copy.press("Enter");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(simplified);
    const [file] = await Promise.all([page.waitForEvent("download"), download.press("Enter")]);
    expect(await readFile(await file.path(), "utf8")).toBe(simplified);

    await page.getByRole("button", { name: /^Pickups only/u }).press("Enter");
    await expect.poll(() => page.locator("[data-z77-prompter]").getAttribute("data-z77-prompter")).toBe("pickups");
    expect(await simplify.count()).toBe(0);
    await page.getByRole("button", { name: "Full script" }).press("Enter");
    await expect.poll(drawn).toBe(simplified);
    await simplify.press("Space");
    await expect.poll(drawn).toBe(original);
    expect(await saved()).toEqual(before);
  });
}, 90_000);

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
