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

// #1889: the actual settings panel, real server, and independent browser stores.
const spellCard = (page: Page) => page.locator('[data-set-body] [data-sub="spellcheck"]');
const switchFor = (page: Page) => spellCard(page).getByRole("switch", { name: "Spell check" });
const wordsIn = (page: Page) => spellCard(page).locator(".ps-dictionary-word > span").allTextContents();
const removeWord = (page: Page, word: string) => spellCard(page).getByRole("button", { name: "Remove " + word, exact: true });
async function openSpellSettings(page: Page) {
  await page.locator("[data-gear]").click();
  await page.locator('[data-set-nav="script"]').click();
  await page.locator('[data-set-sub="spellcheck"]').click();
  await switchFor(page).waitFor();
}
const closeSettings = (page: Page) => page.locator("[data-set-close]").click();

it("reflags a removed word when Retry confirms a deletion whose reply was lost", async () => {
  await studio(["Zorvellan met the crew at the harbr."], async ({ h, open }) => {
    const path = `/authoring/projects/${h.projectId}/dictionary/words`;
    const added = await h.request(path, "editor", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ word: "Zorvellan" }) });
    expect(added.status).toBe(200);
    let deletionStatus: number | undefined;
    const page = await open("owner", "", async page => {
      await page.route(h.origin + path + "/Zorvellan", async route => {
        const committed = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
        deletionStatus = committed.status();
        await route.abort();
      });
    });
    await flags(page, ["harbr"]);
    await openSpellSettings(page);
    await removeWord(page, "Zorvellan").click();
    const retry = spellCard(page).getByRole("button", { name: "Retry", exact: true });
    await retry.waitFor();
    expect(deletionStatus).toBe(200);
    expect(await dictionary(h)).toEqual([]);
    expect(await wordsIn(page)).toEqual(["Zorvellan"]);
    expect(await flagged(page)).toEqual(["harbr"]);
    await retry.click();
    await spellCard(page).getByText(/^No words yet\./u).waitFor();
    await flags(page, ["Zorvellan", "harbr"]);
  });
}, 45_000);

it("personal settings isolate browsers and Producer removal reflags the saved script", async () => {
  const script = ["Zorvellan met the crew at the harbr."];
  await studio(script, async ({ h, open }) => {
    const path = "/authoring/projects/" + h.projectId + "/dictionary/words";
    const add = async (word: string) => {
      const response = await h.request(path, "editor", { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ word }) });
      expect(response.status).toBe(200);
    };
    for (const word of ["Zorvellan", "José", "Alba"]) await add(word);
    const before = await Promise.all([h.documents.getDocument(h.projectId, h.actors.owner!),
      h.documents.getSettings(h.projectId, h.actors.owner!)]);
    const [producer, writer] = await Promise.all([open("owner"), open("editor")]);
    const writerWrites: string[] = [];
    writer.on("request", request => {
      if (["PATCH", "PUT", "DELETE", "POST"].includes(request.method()) &&
          /\/(?:settings|dictionary)(?:\/|$)/u.test(new URL(request.url()).pathname))
        writerWrites.push(request.method() + " " + request.url());
    });
    await Promise.all([flags(producer, ["harbr"]), flags(writer, ["harbr"])]);
    for (const page of [producer, writer]) {
      await openSpellSettings(page);
      await expect.poll(() => wordsIn(page)).toEqual(["Alba", "José", "Zorvellan"]);
      expect(await switchFor(page).isChecked()).toBe(true);
      expect(await spellCard(page).innerText()).toContain("3 words");
    }
    expect(await spellCard(producer).getByRole("button", { name: /^Remove / }).count()).toBe(3);
    expect(await spellCard(writer).getByRole("button", { name: /^Remove / }).count()).toBe(0);
    expect(await writer.locator('[data-sub="pace"] [data-r34pace-wpm]').isDisabled()).toBe(true);
    await shot(producer, "1889-producer-with-words");
    await shot(writer, "1889-writer-with-words");

    await switchFor(writer).click();
    expect(await flagged(writer)).toEqual([]);
    expect(await writer.evaluate(() => localStorage.getItem("vera.spellcheck.enabled"))).toBe("false");
    expect(await switchFor(producer).isChecked()).toBe(true);
    await flags(producer, ["harbr"]);
    await closeSettings(writer);
    await writer.reload();
    await writer.locator('#next-frame[data-state="ready"]').waitFor();
    await openSpellSettings(writer);
    expect(await switchFor(writer).isChecked()).toBe(false);
    expect(await flagged(writer)).toEqual([]);
    await switchFor(writer).press("Space");
    expect(await switchFor(writer).isChecked()).toBe(true);
    await closeSettings(writer);
    await flags(writer, ["harbr"]);
    expect(writerWrites).toEqual([]);

    const deleted = producer.waitForResponse(response =>
      response.request().method() === "DELETE" && new URL(response.url()).pathname === path + "/Zorvellan");
    await removeWord(producer, "Zorvellan").click();
    expect((await deleted).status()).toBe(200);
    await expect.poll(() => wordsIn(producer)).toEqual(["Alba", "José"]);
    await flags(producer, ["Zorvellan", "harbr"]);
    await expect.poll(() => producer.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Remove José");
    await closeSettings(producer);
    await producer.reload();
    await producer.locator('#next-frame[data-state="ready"]').waitFor();
    await flags(producer, ["Zorvellan", "harbr"]);
    await openSpellSettings(producer);
    await expect.poll(() => wordsIn(producer)).toEqual(["Alba", "José"]);
    for (const word of ["Alba", "José"]) {
      const response = producer.waitForResponse(r => r.request().method() === "DELETE" &&
        new URL(r.url()).pathname === path + "/" + encodeURIComponent(word));
      await removeWord(producer, word).click();
      expect((await response).status()).toBe(200);
      await expect.poll(async () => (await wordsIn(producer)).includes(word)).toBe(false);
    }
    const empty = "No words yet. Right-click a flagged word in the script to add it.";
    await expect.poll(() => spellCard(producer).getByRole("status").innerText()).toBe(empty);
    await openSpellSettings(writer);
    await expect.poll(() => spellCard(writer).getByRole("status").innerText()).toBe(empty);
    await shot(producer, "1889-producer-empty");
    await shot(writer, "1889-writer-empty");
    expect(await dictionary(h)).toEqual([]);
    expect(await Promise.all([h.documents.getDocument(h.projectId, h.actors.owner!),
      h.documents.getSettings(h.projectId, h.actors.owner!)])).toEqual(before);

    await closeSettings(producer);
    const longWords = Array.from({ length: 24 }, (_, i) => "Z".repeat(62) + String.fromCharCode(65 + i) + "a");
    for (const word of longWords) await add(word);
    await producer.setViewportSize({ width: 1024, height: 768 });
    await openSpellSettings(producer);
    await expect.poll(() => wordsIn(producer)).toEqual(longWords);
    expect(await spellCard(producer).innerText()).toContain("24 words");
    const list = spellCard(producer).getByRole("list", { name: "Project dictionary" });
    expect(await list.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await removeWord(producer, longWords.at(-1)!).scrollIntoViewIfNeeded();
    await switchFor(producer).focus();
    await switchFor(producer).press("Space");
    expect(await switchFor(producer).isChecked()).toBe(false);
    await producer.keyboard.press("Escape");
    await expect.poll(() => producer.locator("[data-gear]").evaluate(el => el === document.activeElement)).toBe(true);
  });
}, 120_000);
