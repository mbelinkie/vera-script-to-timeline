import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { caret, prose, savedTexts, status, studio, type Fixture } from "./next-live-studio.js";

// #1888: spell check on the rebuilt script, with the real worker, word list, host and database.
/** Every underlined word, as the browser has it. */
const flagged = (page: Page) => page.evaluate(() =>
  [...CSS.highlights.get("vera-spelling") ?? []].map(range => (range as Range).toString()));
const flags = (page: Page, words: string[], timeout = 10_000) => expect.poll(() => flagged(page), { timeout }).toEqual(words);
/** Right-click the middle of a word as it is drawn, whether or not it is underlined. */
async function rightClick(page: Page, rowId: string, word: string) {
  const at = await prose(page, rowId).evaluate((root, word) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const start = node.data.indexOf(word);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + word.length);
      const box = range.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }
    throw new Error("No such word: " + word);
  }, word);
  await page.mouse.click(at.x, at.y, { button: "right" });
}
const menu = (page: Page) => page.getByRole("menu", { name: "Spelling suggestions" });
/** Whether the last right-click was left to the browser's own menu. */
const watchNative = (page: Page) => page.evaluate(() => window.addEventListener("contextmenu", event => {
  document.documentElement.dataset.nativeMenu = String(!event.defaultPrevented);
}));
const native = (page: Page) => page.evaluate(() => document.documentElement.dataset.nativeMenu);
const dictionary = async (h: Fixture, who = "editor") => ((await (await fetch(`${h.origin}/v1/projects/${h.projectId}/dictionary`,
  { headers: { authorization: h.bearers[who]! } })).json()) as { words: string[] }).words;
async function shot(page: Page, name: string) {
  const directory = process.env.VERA_SPELLCHECK_SHOTS;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: join(directory, name + ".png") });
}

const skipped = "NASA filmed b2b at https://exampel.test/wrng and mail alise@exampel.test; it doesn't matter.";

it("underlines a misspelling after typing stops, leaves the row's markup alone, and clears it once corrected", async () => {
  await studio(["The harbor was quiet", skipped], async ({ h, rows, open }) => {
    const page = await open("editor");
    const row = prose(page, rows[0]!);
    expect(await row.getAttribute("spellcheck")).toBe("false");
    expect(await page.locator('#z20-script [contenteditable="true"]:not([spellcheck="false"])').count()).toBe(0);
    await caret(page, rows[0]!, 20);
    await page.keyboard.type(" tonihgt");
    // The caret is still on the word, so it may not be underlined yet.
    await page.waitForTimeout(1_000);
    expect(await flagged(page)).toEqual([]);
    await page.keyboard.type(" again");
    await flags(page, ["tonihgt"], 1_000);
    expect(await row.locator("mark, u, [class*=spell]").count()).toBe(0);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["The harbor was quiet tonihgt again", skipped]);

    await caret(page, rows[0]!, 25, 27);
    await page.keyboard.type("gh");
    await caret(page, rows[0]!, 0);
    await flags(page, [], 1_500);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["The harbor was quiet tonight again", skipped]);
    expect(await status(page)).toBe("");
  });
}, 90_000);

it("replaces a word from the menu, and one Undo brings back only that word", async () => {
  await studio(["The harbr was quiet"], async ({ h, rows, open }) => {
    const page = await open("editor");
    await watchNative(page);
    await flags(page, ["harbr"]);
    await caret(page, rows[0]!, 19);
    await page.keyboard.type(" then");
    await flags(page, ["harbr"]);

    // Anywhere else keeps the browser's own menu.
    await rightClick(page, rows[0]!, "quiet");
    expect([await native(page), await menu(page).count()]).toEqual(["true", 0]);

    await rightClick(page, rows[0]!, "harbr");
    const choice = menu(page).getByRole("menuitem", { name: "harbor", exact: true });
    await choice.waitFor();
    const labels = await menu(page).getByRole("menuitem").allInnerTexts();
    expect(labels.slice(-2)).toEqual(["Add to project dictionary", "Ignore"]);
    expect(labels.length).toBeLessThanOrEqual(7);
    await shot(page, "2-menu");
    await choice.click();
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["The harbor was quiet then"]);
    await flags(page, []);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["The harbr was quiet then"]);
    await flags(page, ["harbr"]);
    expect(await status(page)).toBe("");

    // Clicking into the word, as people do before right-clicking it, keeps its underline and menu.
    await caret(page, rows[0]!, 6);
    await flags(page, ["harbr"]);

    // Escape puts the menu away and changes nothing.
    await rightClick(page, rows[0]!, "harbr");
    await menu(page).waitFor();
    await page.keyboard.press("Escape");
    expect(await menu(page).count()).toBe(0);
    expect(await savedTexts(h)).toEqual(["The harbr was quiet then"]);
  });
}, 90_000);

it("keeps the menu open while a colleague edits another row", async () => {
  await studio(["The harbr was quiet", "Another row"], async ({ h, rows, open }) => {
    const [page, other] = await Promise.all([open("editor"), open("owner")]);
    await flags(page, ["harbr"]);
    await rightClick(page, rows[0]!, "harbr");
    const choice = menu(page).getByRole("menuitem", { name: "harbor", exact: true });
    await choice.waitFor();
    await caret(other, rows[1]!, 11);
    await other.keyboard.type(" changes");
    // Longer than a waiting change is ever held back once nothing is open.
    await page.waitForTimeout(2_500);
    await choice.click({ timeout: 1_000 });
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["The harbor was quiet", "Another row changes"]);
    await expect.poll(() => prose(page, rows[1]!).textContent(), { timeout: 5_000 }).toBe("Another row changes");
  });
}, 90_000);

it("adds a name for the whole project, and ignores a word only until reload", async () => {
  await studio(["Zorvellan met the crew.", "Later, Zorvellan’s boat left the qwindle.", "The qwindle was empty."], async ({ h, rows, open }) => {
    const page = await open("editor");
    await flags(page, ["Zorvellan", "Zorvellan’s", "qwindle", "qwindle"]);
    await shot(page, "1-squiggles");
    await rightClick(page, rows[0]!, "Zorvellan");
    await menu(page).getByRole("menuitem", { name: "Add to project dictionary" }).click();
    await flags(page, ["qwindle", "qwindle"]);
    await shot(page, "3-after-adding");
    expect(await dictionary(h)).toEqual(["Zorvellan"]);

    await rightClick(page, rows[2]!, "qwindle");
    await menu(page).getByRole("menuitem", { name: "Ignore" }).click();
    await flags(page, []);
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await flags(page, ["qwindle", "qwindle"]);
    // Neither choice touched the script.
    expect(await savedTexts(h)).toEqual(["Zorvellan met the crew.", "Later, Zorvellan’s boat left the qwindle.", "The qwindle was empty."]);
  });
}, 90_000);

it("turns off and on live for this browser, and never checks a read-only script", async () => {
  await studio(["The harbr was quiet"], async ({ h, rows, open }) => {
    const [page, viewer] = await Promise.all([open("editor"), open("viewer")]);
    await watchNative(page);
    await flags(page, ["harbr"]);
    // As text, so the module loads in the page: the switch in #1889 calls exactly this.
    const set = (on: boolean) => page.evaluate(`import("/spellcheck-preference.js").then(m => m.setSpellcheckEnabled(${on}))`);
    await set(false);
    expect(await flagged(page)).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem("vera.spellcheck.enabled"))).toBe("false");
    await rightClick(page, rows[0]!, "harbr");
    expect([await native(page), await menu(page).count()]).toEqual(["true", 0]);
    await caret(page, rows[0]!, 0);
    await set(true);
    await flags(page, ["harbr"]);

    expect(await flagged(viewer)).toEqual([]);
    expect(await viewer.locator("[data-vera-spelling]").count()).toBe(0);
    expect(await dictionary(h)).toEqual([]);
  });
}, 90_000);
