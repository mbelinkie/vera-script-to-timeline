import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, prose, savedTexts, shows, status, studio, type Studio } from "./next-live-studio.js";

// #2046 on the rebuilt screen: each person in their own Chromium, on the real host and database.
const named = () => accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
  { owner: "Dana Reyes", editor: "Alex Kim" });
const strip = (page: Page) => page.locator("#next-script-lock");
const box = (page: Page) => page.getByRole("checkbox", { name: "Lock script for Editors" });
const editable = (page: Page) => page.locator("#z20-script [data-prose][contenteditable]");
const says = (page: Page, words: string) => expect.poll(() => strip(page).innerText(), { timeout: 5_000 }).toBe(words);
const lockedByDana = "Locked by Dana Reyes. You can read and comment.", unlocked = "You can edit this script.";
/** Marks this page load, so a reload can't go unnoticed. */
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { sameLoad: boolean }).sameLoad = true; });
const sameLoad = (page: Page) => page.evaluate(() => (window as unknown as { sameLoad?: boolean }).sameLoad === true);
const lock = async ({ h }: Studio, locked: boolean) => {
  const response = await h.request(`/authoring/projects/${h.projectId}/script-lock`, "owner", { method: "PUT",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ locked }) });
  expect(response.status).toBe(200);
};
const cutNetwork = async (page: Page) => {
  await page.context().setOffline(true);
  await page.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
};

it("every role sees the lock go on and off without reloading, in the approved words", async () => {
  const h = await named();
  await h.addResearcher();
  await studio(["First row", "Second row"], async ({ open }) => {
    const [dana, alex, researcher, viewer] = [await open("owner"), await open("editor"), await open("researcher"), await open("viewer")];
    const everyone = [dana, alex, researcher, viewer];
    for (const page of everyone) await mark(page);
    await says(dana, "Lock script for Editors");
    expect(await box(dana).isChecked()).toBe(false);
    await says(alex, unlocked);
    for (const page of [researcher, viewer]) expect(await strip(page).count()).toBe(0);
    for (const page of [alex, researcher, viewer]) expect(await page.getByRole("checkbox", { name: "Lock script" }).count()).toBe(0);

    await box(dana).check();
    for (const page of [alex, researcher, viewer]) await says(page, lockedByDana);
    await expect.poll(() => editable(alex).count()).toBe(0);
    expect(await box(dana).isChecked()).toBe(true);
    expect(await editable(dana).count()).toBe(2);

    // The Producer goes on writing, and everyone still reads it live.
    await caret(dana, (await dana.locator("[data-prose]").first().getAttribute("data-prose"))!, 9);
    await dana.keyboard.type(" by Dana");
    for (const page of everyone) await shows(page, ["First row by Dana", "Second row"]);

    await box(dana).focus();
    await dana.keyboard.press("Space");
    await says(alex, unlocked);
    await expect.poll(() => editable(alex).count()).toBe(2);
    for (const page of [researcher, viewer]) await expect.poll(() => strip(page).count()).toBe(0);
    expect(await dana.evaluate(() => document.activeElement?.matches("#next-script-lock input"))).toBe(true);
    for (const page of everyone) expect(await sameLoad(page)).toBe(true);

    await caret(alex, (await alex.locator("[data-prose]").nth(1).getAttribute("data-prose"))!, 10);
    await alex.keyboard.type(" by Alex");
    await shows(dana, ["First row by Dana", "Second row by Alex"]);
    // The strip sits between the header, whose two rows are untouched, and the script.
    const [head, bar, body] = await dana.evaluate(() => {
      // Both header rows live in the one approved nav around row 1.
      const row1 = document.querySelector("#next-z10-header")!, nav = row1.parentElement!;
      if (!nav.contains(document.querySelector("#next-z11-row2"))) throw new Error("Expected both header rows");
      return [nav, ...document.querySelectorAll("#next-script-lock, #next-body-row")].map(node => {
        const { top, bottom } = node.getBoundingClientRect(); return { top, bottom }; });
    });
    expect([Math.round(bar!.top - head!.bottom), Math.round(body!.top - bar!.bottom)]).toEqual([0, 0]);
  }, h);
}, 90_000);

it("saves every key an Editor types while the lock is switched on", async () => {
  await studio(["Start:"], async (s) => {
    const { h, rows, open } = s;
    const alex = await open("editor");
    await caret(alex, rows[0]!, 6);
    let stop = false;
    const typing = (async () => { while (!stop) await alex.keyboard.type("abcdefghij", { delay: 4 }); })();
    await expect.poll(() => prose(alex, rows[0]!).innerText()).toContain("abcdefghijabcdefghij");
    await lock(s, true);
    const [atLock] = await savedTexts(h);
    await says(alex, "Locked by a Producer. You can read and comment.");
    stop = true;
    await typing;
    // What is on the Editor's screen is what was saved, up to the last key it took.
    await shows(alex, [atLock!]);
    expect(atLock).toMatch(/^Start:(?:abcdefghij){2,}a?b?c?d?e?f?g?h?i?j?$/u);
    expect(await savedTexts(h)).toEqual([atLock]);
    expect(await status(alex)).toBe("");
    expect(await alex.locator("[data-save-tone]").getAttribute("data-save-tone")).toBe("saved");
  });
}, 90_000);

it("saves a section name still being typed when the lock is switched on", async () => {
  await studio(["One", "Two"], async (s) => {
    const { h, open } = s;
    const alex = await open("editor");
    await alex.locator("[data-z20-gap-more]").first().dispatchEvent("click");
    await alex.getByRole("menuitem", { name: /Add section/u }).click();
    await alex.keyboard.type("Harbor at dawn");
    await lock(s, true);
    const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(document.activeDraft.blocks.flatMap(block => block.type === "section" ? [block.title] : [])).toEqual(["Harbor at dawn"]);
    await expect.poll(() => alex.locator("[data-secedit]").count()).toBe(0);
  });
}, 90_000);

it("keeps what an Editor typed offline to copy when it was locked meanwhile, and never says it was saved", async () => {
  await studio(["Kept words", "Untouched"], async (s) => {
    const { h, rows, open } = s;
    const dana = await open("owner"), alex = await open("editor");
    await cutNetwork(alex);
    await caret(alex, rows[0]!, 10);
    await alex.keyboard.type(" typed on the train");
    await expect.poll(() => alex.locator("[data-save-tone]").getAttribute("data-save-tone")).toBe("failed");
    await box(dana).check();
    await expect.poll(() => box(dana).isChecked()).toBe(true);
    await caret(dana, rows[1]!, 9);
    await dana.keyboard.type(" by Dana");
    // Every save label from the moment the connection returns.
    await alex.evaluate(() => {
      const seen: string[] = (window as unknown as { tones: string[] }).tones = [];
      const node = document.querySelector("[data-save-tone]")!;
      new MutationObserver(() => { seen.push(node.getAttribute("data-save-tone")!); }).observe(node, { attributes: true });
    });
    await alex.context().setOffline(false);
    await alex.evaluate(() => { window.dispatchEvent(new Event("online")); });
    await expect.poll(() => status(alex), { timeout: 40_000 }).toContain("Kept words typed on the train");
    expect(await status(alex)).toBe("The script was locked before this was saved. Copy it here: Kept words typed on the train");
    await says(alex, "Locked by a Producer. You can read and comment.");
    await shows(alex, ["Kept words", "Untouched by Dana"]);
    expect(await alex.evaluate(() => (window as unknown as { tones: string[] }).tones)).not.toContain("saved");
    expect(await alex.locator("[data-save-tone]").innerText()).not.toContain("Saved");

    // Unlocking sends nothing by itself; the words are still there to copy.
    await box(dana).uncheck();
    await says(alex, unlocked);
    await expect.poll(() => editable(alex).count()).toBe(2);
    expect(await status(alex)).toContain("Kept words typed on the train");
    expect(await savedTexts(h)).toEqual(["Kept words", "Untouched by Dana"]);
    await caret(alex, rows[1]!, 17);
    await alex.keyboard.type(", then Alex");
    await shows(dana, ["Kept words", "Untouched by Dana, then Alex"]);
  });
}, 120_000);

it("an Editor can read, open the panels and comment while it is locked, and edits nothing", async () => {
  const h = await named();
  const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
  const rows = [narration("Locked words here"), narration("And more")];
  await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: saved.revision, clientMutationId: randomUUID(),
    document: { ...saved.document, activeDraft: { ...saved.document.activeDraft, blocks: rows } } });
  await studio(["Locked words here", "And more"], async (s) => {
    await lock(s, true);
    const alex = await s.open("editor");
    await says(alex, lockedByDana);
    // Drawn locked from the start, with no editing controls to press.
    expect(await editable(alex).count()).toBe(0);
    for (const control of ["[data-rowmenu]", "[data-z20-gap-action]", "[data-addvis]"]) expect(await alex.locator("#z20-script " + control).count(), control).toBe(0);
    // Their own role is unchanged: they are an Editor of a locked script, not a Viewer.
    expect(await alex.locator("#next-z10-header [data-role-chip], #next-z10-header").first().innerText()).not.toContain("read only");
    // Undo and Sort rows stay where they are, say why, and do nothing.
    for (const button of ["[data-undo]", "[data-undomenu]", "[data-otosort]"]) {
      const control = alex.locator("#next-z11-row2 " + button);
      expect([await control.getAttribute("aria-disabled"), await control.getAttribute("title"),
        await control.getAttribute("data-z11-unwired")], button).toEqual(["true", "The script is locked", null]);
      await control.dispatchEvent("click");
    }
    expect(alex.url()).not.toContain("sorting");
    expect(await alex.locator("[data-undolist]").count()).toBe(0);
    await alex.evaluate((id) => {
      const node = document.querySelector(`[data-prose="${id}"]`)!;
      const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode()!;
      document.getSelection()!.setBaseAndExtent(text, 0, text, 6);
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    }, s.rows[0]!);
    await alex.locator("[data-cmt-selbtn='comment']").click();
    await alex.locator("#next-side-panel textarea").first().fill("Should this say harbor?");
    await alex.locator("#next-side-panel").getByRole("button", { name: /^(?:Comment|Post|Add comment|Save)$/u }).first().click();
    await expect.poll(async () => JSON.stringify(await (await s.h.request(`/authoring/projects/${s.h.projectId}/comments`, "owner")).json()),
      { timeout: 10_000 }).toContain("Should this say harbor?");
    expect(await savedTexts(s.h)).toEqual(["Locked words here", "And more"]);
  }, h);
}, 90_000);

it("an Editor sorting rows when it is locked is told, keeps the order, and can accept it after the unlock", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async (s) => {
    const { h, rows, open } = s;
    const alex = await open("editor", "&z56-state=sorting");
    const order = () => alex.locator("[data-orow]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-orow")));
    await expect.poll(order).toEqual(rows);
    await says(alex, unlocked);
    await alex.locator(`[data-ohandle="${rows[2]!}"]`).click();
    await alex.locator(`[data-z56-dialog] [data-before-row-id="${rows[0]!}"]`).click();
    const sorted = [rows[2], rows[0], rows[1]];
    await expect.poll(order, { timeout: 15_000 }).toEqual(sorted);
    await lock(s, true);
    await says(alex, "Locked by a Producer. You can read and comment.");
    const accept = async () => {
      if (await alex.locator("[data-z56-dialog]").count() === 0) await alex.locator("[data-oback]").click();
      await alex.locator("[data-z56-dialog] [data-oaccept]").click();
    };
    await accept();
    await expect.poll(() => alex.locator("#next-frame").innerText()).toContain("The script is locked, so that change was not made.");
    expect(await order()).toEqual(sorted);
    expect(await savedTexts(h)).toEqual(["alpha one", "beta two", "gamma three"]);
    await lock(s, false);
    await says(alex, unlocked);
    await accept();
    await expect.poll(() => savedTexts(h), { timeout: 15_000 }).toEqual(["gamma three", "alpha one", "beta two"]);
  });
}, 90_000);

it("the classic editor follows the lock too, and keeps refused words to copy", async () => {
  await studio(["Classic row"], async (s) => {
    const { h, open } = s;
    const alex = await open("editor");
    await alex.goto(`${h.origin}/?project=${h.projectId}`);
    const row = alex.locator("[data-narration-editor]").first(), notice = alex.locator(".collaboration-panel__lock-notice");
    const synced = () => expect.poll(() => alex.locator(".collaboration-panel__sync").innerText(), { timeout: 40_000 }).toBe("Synced");
    await synced();
    await row.click();
    await alex.keyboard.press("End");
    await alex.keyboard.type(" typed");
    await lock(s, true);
    expect(await savedTexts(h)).toEqual(["Classic row typed"]);
    await expect.poll(() => notice.innerText()).toBe("Locked by a Producer. You can read and comment.");
    await expect.poll(() => row.count()).toBe(0);
    // Naming a saved version changes no words, so it still works here too.
    const history = alex.locator("#history-sidebar"), named = history.locator('[data-history-focus="name"]');
    await alex.locator("#open-history").click();
    await named.fill("Before the build");
    await named.press("Enter");
    await expect.poll(() => history.innerText()).toContain("Before the build");
    expect((await h.documents.listCheckpoints(h.projectId, h.actors.owner!)).checkpoints.map(({ name }) => name)).toEqual(["Before the build"]);
    // A write refused by the lock is not lost access: the page stays connected and goes on reading.
    await alex.route("**/checkpoints", (route) => route.request().method() === "POST"
      ? route.fulfill({ status: 403, json: { error: "script_locked" } }) : route.fallback());
    await named.fill("Refused");
    const refused = alex.waitForResponse((response) => response.status() === 403);
    await named.press("Enter");
    await refused;
    await alex.unroute("**/checkpoints");
    expect(await alex.locator("#account-notice").isVisible()).toBe(false);
    await alex.locator("#close-history").click();
    await lock(s, false);
    await expect.poll(() => row.count()).toBe(1);
    await synced();
    await cutNetwork(alex);
    await expect.poll(() => alex.locator(".collaboration-panel__sync").innerText()).toBe("Offline");
    await row.click();
    await alex.keyboard.press("End");
    await alex.keyboard.type(" offline");
    await expect.poll(() => alex.locator(".collaboration-panel__sync").innerText()).toBe("Offline · changes kept here");
    await lock(s, true);
    await alex.context().setOffline(false);
    await expect.poll(() => notice.innerText(), { timeout: 45_000 }).toBe("Locked by a Producer. You can read and comment. " +
      "The script was locked before this was saved. Copy it here: Classic row typed offline");
    expect(await savedTexts(h)).toEqual(["Classic row typed"]);
  });
}, 120_000);
