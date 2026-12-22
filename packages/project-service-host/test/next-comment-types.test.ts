import { mkdir } from "node:fs/promises";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { approvedDesign, commentDesignFixture, differences, look, MARK_PROPERTIES, openGroups, openThread, ready, selectWords, SIZES,
  type DesignFixture, type Size } from "./comment-design.js";

// #1278: citations and production notes on /next/, against the approved TL1278 r2.
let f: DesignFixture, browser: Browser;
beforeAll(async () => { [f, browser] = await Promise.all([commentDesignFixture(), chromium.launch()]); }, 60_000);
afterAll(async () => { await browser?.close(); await f?.h.stop(); });

const shot = async (page: Page, name: string) => {
  if (!process.env.TL1278_SHOTS) return;
  await mkdir(process.env.TL1278_SHOTS, { recursive: true });
  await page.screenshot({ path: `${process.env.TL1278_SHOTS}/${name}.png` });
};

it.each(Object.keys(SIZES) as Size[])("matches the approved rail, threads, composer and marked words at %s", async size => {
  const design = await approvedDesign(browser);
  const page = await f.open(browser, "editor", size);
  try {
    const found: Record<string, string[]> = {};
    const same = async (name: string, reference: string, app: string, options?: { text?: boolean; box?: boolean }, properties?: string[]) => {
      const result = differences(await look(design.page, reference, properties), await look(page, app, properties), options);
      if (result.length) found[name] = result;
    };
    const id = f.threads;
    await design.scene("Rail · all types", size);
    await openGroups(page);
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await shot(page, "rail-" + size);
    for (const key of ["t2", "t3", "t5", "t6", "t8", "t11", "t12"]) {
      await same("rail pill " + key, `[data-cmt-item="${key}"] [data-cmt-pill]`, `[data-cmt-item="${id[key]!}"] [data-cmt-pill]`);
      // The row label shortens as S03 r36 does (three first words, five last), so only its look is compared.
      await same("rail item " + key, `[data-cmt-item="${key}"]`, `[data-cmt-item="${id[key]!}"]`, { text: false });
    }
    // The design's rail order within a row follows the words.
    expect(await page.locator('[data-cmt-group="active"] [data-cmt-item]').evaluateAll(nodes => nodes.map(node => node.getAttribute("data-cmt-item"))))
      .toEqual(["t1", "t3", "t2", "t4", "t5", "t6"].map(key => id[key]));
    const marked = (...keys: string[]) => `[data-cmt-hl="${keys.map(key => id[key]).join(" ")}"]`;
    const marks = async (when: string, ...keys: string[]) => await same(`${when}: words of ${keys.join("+")}`, `[data-cmt-hl="${keys.join(" ")}"]`, marked(...keys),
      { text: false, box: false }, MARK_PROPERTIES);
    await marks("closed", "t1"); await marks("closed", "t2"); await marks("closed", "t3");
    await marks("closed", "t2", "t3"); await marks("closed", "t4", "t5"); await marks("closed", "t6");
    // Resolved and stale threads are not marked.
    for (const key of ["t8", "t10", "t11", "t12"]) expect(await page.locator(`[data-cmt-hl~="${id[key]!}"]`).count()).toBe(0);

    await design.scene("Citation · open", size);
    await openThread(page, id.t5!);
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await shot(page, "citation-" + size);
    const part = async (state: string, selector: string, options?: { text?: boolean; box?: boolean }) =>
      await same(`${state}: ${selector}`, `[data-cmt-panel] ${selector}`, `[data-cmt-panel] ${selector}`, options);
    await part("citation", "[data-cmt-pill]");
    await part("citation", "[data-cmt-noreply]");
    await part("citation", "[data-cmt-noreply] > span");
    await part("citation", "[data-cmt-resolve]");
    await part("citation", "[data-cmt-echo]");
    await part("citation", "[data-cmt-also] > span");
    // Authors' names are not in the comment data, so "· @wren" is missing from the link.
    await part("citation", "[data-cmt-also-go]", { text: false, box: false });
    await marks("citation open", "t4", "t5");
    expect(await page.locator("[data-cmt-composer]").count()).toBe(0);
    expect(await page.locator("[data-cmt-panel]").getAttribute("aria-label")).toMatch(/^Citation · Words in /u);

    await design.scene("Production note · open", size);
    await page.locator("[data-cmt-close]").click();
    await openThread(page, id.t6!);
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await part("note", "[data-cmt-pill]"); await part("note", "[data-cmt-composer]"); await marks("note open", "t6");

    await design.scene("Stale · citation", size);
    await page.locator("[data-cmt-close]").click();
    await openThread(page, id.t11!);
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await shot(page, "stale-" + size);
    await part("stale", "[data-cmt-pill]"); await part("stale", "[data-cmt-status]");
    // Only the width is left out: the page's bundled Inter sets "Reattach" 0.28px wider than the installed one.
    await part("stale", "[data-cmt-act=reattach]", { box: false });
    expect((await look(page, "[data-cmt-act=reattach]"))!.box[1]).toBe((await look(design.page, "[data-cmt-act=reattach]"))!.box[1]);

    await design.scene("Composer · type already used", size);
    await page.locator("[data-cmt-close]").click();
    await selectWords(page, f.rows.s03!.id, "copied each route by hand,");
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await shot(page, "compose-taken-" + size);
    const option = (index: number) => `[data-cmt-types-pick] > button:nth-child(${index})`;
    for (const index of [1, 2, 3]) {
      await part("taken", option(index)); await part("taken", option(index) + " > span:first-child", { text: false });
    }
    await part("taken", "[data-cmt-types-pick]", { text: false }); await part("taken", "[data-cmt-typehelp]");
    await part("taken", "[data-cmt-composer]"); await part("taken", "[data-cmt-post]");
    expect(await page.locator("[data-cmt-composer]").getAttribute("placeholder"))
      .toBe(await design.page.locator("[data-cmt-composer]").getAttribute("placeholder"));
    expect(await page.locator("[data-cmt-panel]").getAttribute("aria-label")).toMatch(/^New thread · Words in /u);
    await same("drafting: words", '[data-cmt-hl="t4 t5 n1"]', `[data-cmt-hl="${id.t4!} ${id.t5!} new"]`, { text: false, box: false }, MARK_PROPERTIES);

    await design.scene("Composer · choose type", size);
    await page.locator("[data-cmt-close]").click();
    await selectWords(page, f.rows.s05!.id, "the lights were on");
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    for (const index of [1, 2, 3]) await part("choose", option(index));
    await part("choose", "[data-cmt-typehelp]");
    await same("choosing: words", '[data-cmt-hl="n1"]', '[data-cmt-hl="new"]', { text: false, box: false }, MARK_PROPERTIES);
    expect(found).toEqual({});
  } finally { await page.context().close(); await design.close(); }
}, 110_000);

it("posts a citation chosen by keyboard, keeps it after a reload and opens it from its words", async () => {
  const page = await f.open(browser, "viewer", "1280x800", "");
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await selectWords(page, f.rows.s05!.id, "the first ferry");
    const type = (name: string) => page.locator(`[data-cmt-typeopt="${name}"]`);
    // The group is one tab stop, straight before the composer.
    await page.locator("[data-cmt-composer]").press("Shift+Tab");
    expect(await type("ordinary").evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press("ArrowRight");
    expect(await type("citation").getAttribute("aria-checked")).toBe("true");
    expect(await type("citation").evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowLeft"); await page.keyboard.press("ArrowLeft");
    expect(await type("citation").getAttribute("aria-checked")).toBe("true");
    expect(await page.locator("[data-cmt-composer]").getAttribute("placeholder")).toBe("Cite the source for these words…");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Ferry timetable, 1931");
    await page.keyboard.press("Control+Enter");
    await page.locator("[data-cmt-noreply]").waitFor();
    const saved = (await f.read()).threads.at(-1)!;
    expect(saved).toMatchObject({ type: "citation", messages: [{ body: "Ferry timetable, 1931", postedAt: expect.any(String) as string }] });
    expect(await page.locator("[data-cmt-composer], [data-cmt-resolve], [data-cmt-choice]").count()).toBe(0);
    // The server refuses a reply too, whoever sends it.
    expect((await f.post("owner", { kind: "reply", threadId: saved.id, messageId: crypto.randomUUID(), body: "No", mentionActorIds: [] })).status).toBe(400);
    await page.goto(page.url().replace("&panel=comments", ""));
    await ready(page);
    const words = page.locator(`[data-cmt-hl="${saved.id}"][role="button"]`);
    expect(await words.count()).toBe(1);
    expect(await words.getAttribute("aria-label")).toBe("“the first ferry”, Citation (1). Opens the citation in the Comments sidebar.");
    await words.focus();
    await page.keyboard.press("Enter");
    await page.locator(`[data-cmt-panel="${saved.id}"]`).waitFor();
    expect(new URL(page.url()).searchParams.get("panel")).toBe("comments");
    // The same words again close it.
    await page.locator(`[data-cmt-hl="${saved.id}"]`).first().click();
    await page.locator("[data-cmt-list]").waitFor();
    // Two types on the same words: a click opens the older, which links to the other.
    await page.locator(`[data-cmt-hl="${f.threads.t4!} ${f.threads.t5!}"]`).first().click();
    await page.locator(`[data-cmt-panel="${f.threads.t4!}"] [data-cmt-also-go="${f.threads.t5!}"]`).click();
    await page.locator(`[data-cmt-panel="${f.threads.t5!}"]`).waitFor();
    expect(errors).toEqual([]);
  } finally { await page.context().close(); }
}, 90_000);

it("keeps Reattach on stale citations and notes for an Editor, and hides it and Resolve from a Researcher and a Viewer", async () => {
  for (const [who, count] of [["editor", 1], ["researcher", 0], ["viewer", 0]] as const) {
    const page = await f.open(browser, who);
    try {
      for (const key of ["t10", "t11", "t12"]) {
        const panel = await openThread(page, f.threads[key]!);
        expect(await panel.locator('[data-cmt-act="reattach"]').count()).toBe(count);
        expect(await panel.locator("[data-cmt-resolve]").count()).toBe(count);
        expect(await panel.locator("[data-cmt-status]").innerText()).toBe("Orphaned");
        await page.locator("[data-cmt-close]").click();
      }
    } finally { await page.context().close(); }
  }
}, 60_000);

it("selects marked words with a real mouse drag, and still opens them with a click", async () => {
  const { selectText } = await import(new URL("../../../scripts/df-lift/select-text.mjs", import.meta.url).href) as {
    selectText: (page: Page, locator: Locator, start: number, end: number) => Promise<void>;
  };
  const page = await f.open(browser, "owner");
  try {
    const row = f.rows.s01!, quote = "Its painted doors", start = row.text.indexOf(quote);
    const mark = page.locator(`[data-cmt-hl="${f.threads.t1!}"][role="button"]`);
    await selectText(page, page.locator(`[data-prose="${row.id}"]`), start, start + quote.length);
    expect(await page.evaluate(() => getSelection()!.toString())).toBe(quote);
    await page.locator('[data-cmt-selbtn="comment"]').waitFor();
    // Dragging selects; it does not open the thread.
    expect(await page.locator("[data-cmt-panel]").count()).toBe(0);
    expect(await mark.getAttribute("tabindex")).toBe("0");
    await page.keyboard.press("Escape");
    await mark.click();
    await page.locator(`[data-cmt-panel="${f.threads.t1!}"]`).waitFor();
  } finally { await page.context().close(); }
}, 60_000);

it("repaints the marks without dropping a selection, and leaves words that are not saved yet alone", async () => {
  const page = await f.open(browser, "owner");
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const row = f.rows.s01!, prose = page.locator(`[data-prose="${row.id}"]`), marks = page.locator(`[data-cmt-hl="${f.threads.t1!}"]`);
    const repaint = () => page.evaluate(() => { document.getElementById("next-frame")!.dispatchEvent(new CustomEvent("vera-comments-changed")); });
    const count = await marks.count();
    expect(count).toBeGreaterThan(0);
    // From an unmarked word into the marked ones, made backwards.
    const start = row.text.indexOf("anyone"), end = row.text.indexOf("doors had");
    const selected = () => page.evaluate(() => { const selection = getSelection()!, range = document.createRange();
      range.setStart(selection.focusNode!, selection.focusOffset); range.setEnd(selection.anchorNode!, selection.anchorOffset);
      return [selection.toString(), range.toString()]; });
    await prose.evaluate((node, [from, to]) => {
      const point = (offset: number): [Node, number] => {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        for (let text = walker.nextNode() as Text; text; text = walker.nextNode() as Text) {
          if (offset <= text.length) return [text, offset];
          offset -= text.length;
        }
        throw new Error("offset");
      };
      getSelection()!.setBaseAndExtent(...point(to!), ...point(from!));
    }, [start, end]);
    const words = row.text.slice(start, end);
    expect(await selected()).toEqual([words, words]);
    await repaint();
    expect(await selected()).toEqual([words, words]);
    expect(await marks.count()).toBe(count);
    // As live typing does (#1979): the page is ahead of the saved script.
    await prose.evaluate(node => { const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); (walker.nextNode() as Text).insertData(0, "Typed "); });
    await repaint();
    expect(await marks.count()).toBe(count);
    expect(await prose.textContent()).toBe("Typed " + row.text);
    expect(errors).toEqual([]);
  } finally { await page.context().close(); }
}, 60_000);
