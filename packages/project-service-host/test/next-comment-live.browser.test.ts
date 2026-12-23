import { randomUUID } from "node:crypto";
import { ProjectCommentService } from "@vera/project-documents";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { caret, place, prose, savedTexts, shows, status, studio, undoFocused, type Fixture } from "./next-live-studio.js";

// #1278, #1075 and #1351 with #1979: the comment features while two people have the same
// script open and it is redrawn under them, by the other person's edit and by their own Undo.

type Saved = { commentRevision: number; threads: { id: string; type: string; messages: { id: string; body: string }[] }[] };
const saved = async (h: Fixture) => await (await h.request("/authoring/projects/" + h.projectId + "/comments")).json() as Saved;
/** A saved thread, by whoever `who` is: on a whole row, or on some of its words. */
async function thread(h: Fixture, rowId: string, bodies: [who: string, body: string][], words?: { quote: string; type?: string }) {
  const service = new ProjectCommentService(h.pool, h.auth), threadId = randomUUID(), messages: string[] = [];
  const row = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.find(block => block.id === rowId)!;
  if (row.type !== "narration") throw new Error("Not a spoken row");
  const start = words ? row.text.indexOf(words.quote) : 0;
  const tokens = row.tokens.filter(token => words && token.startOffset >= start && token.endOffset <= start + words.quote.length);
  for (const [index, [who, body]] of bodies.entries()) {
    const messageId = randomUUID(), common = { threadId, messageId, body, mentionActorIds: [] };
    await service.applyOperation(h.projectId, h.actors[who]!, { expectedCommentRevision: (await saved(h)).commentRevision, clientMutationId: randomUUID(),
      operation: index ? { kind: "reply", ...common } : { kind: "create", ...common, ...(words?.type && { type: words.type }),
        anchor: words ? { kind: "text", blockId: rowId, startTokenId: tokens[0]!.id, endTokenId: tokens.at(-1)!.id } : { kind: "block", blockId: rowId } } });
    messages.push(messageId);
  }
  return { threadId, messages };
}
const split = async (page: Page, rowId: string, at: number) => {
  await caret(page, rowId, at);
  await page.keyboard.press("Tab");
};
const undo = async (page: Page) => {
  await page.locator("[data-undo]").click();
  await undoFocused(page);
};
const composer = (page: Page) => page.locator("[data-cmt-composer]");
const openItem = async (page: Page, threadId: string) => {
  await page.locator(`[data-cmt-item="${threadId}"]`).click();
  await page.locator(`[data-cmt-panel="${threadId}"]`).waitFor();
};
/** Mark an element, to tell later whether it is still the same one. */
const mark = (page: Page, selector: string) => page.locator(selector).first().evaluate(node => { (node as { kept?: boolean }).kept = true; });
const kept = (page: Page, selector: string) => page.locator(selector).first().evaluate(node => (node as { kept?: boolean }).kept === true);
/** The marked words of a row, and the look they have now. */
const marked = (page: Page, rowId: string) => prose(page, rowId).locator("[data-z22-highlight]").evaluateAll(nodes =>
  [nodes.map(node => node.textContent).join(""), nodes.length ? getComputedStyle(nodes[0]!).backgroundColor : ""]);
const citation = { wash: "rgb(230, 231, 240)", open: "rgb(211, 214, 229)" };

it("keeps the chosen type of an unsent comment, and its words' look, through both people's edits", async () => {
  await studio(["hello wide world", "second row"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&panel=comments"), open("editor", "&panel=comments")]);
    await caret(a, rows[0]!, 6, 10);
    await prose(a, rows[0]!).dispatchEvent("mouseup");
    await a.locator('[data-cmt-selbtn="comment"]').click();
    await a.locator('[data-cmt-typeopt="citation"]').click();
    await composer(a).fill("Atlas, p. 4");
    const unsent = async () => {
      expect(await composer(a).inputValue()).toBe("Atlas, p. 4");
      expect(await a.locator('[data-cmt-typeopt][aria-checked="true"]').getAttribute("data-cmt-typeopt")).toBe("citation");
      await expect.poll(() => marked(a, rows[0]!)).toEqual(["wide", citation.open]);
    };
    await unsent();
    await split(b, rows[1]!, 6);
    await shows(a, ["hello wide world", "second", "row"]);
    await unsent();
    await caret(a, rows[0]!, 16);
    await a.keyboard.type(" again");
    await shows(b, ["hello wide world again", "second", "row"]);
    await undo(a);
    await shows(b, ["hello wide world", "second", "row"]);
    await unsent();

    await a.locator("[data-cmt-post]").click();
    await expect.poll(async () => (await saved(h)).threads.map(item => [item.type, item.messages[0]?.body])).toEqual([["citation", "Atlas, p. 4"]]);
    expect(await status(a)).toBe("");
  });
}, 90_000);

it("keeps an open thread's words marked as open, and its panel untouched, when the script is redrawn", async () => {
  await studio(["hello wide world", "second row"], async ({ h, rows, open }) => {
    const { threadId } = await thread(h, rows[0]!, [["owner", "Atlas, p. 4"]], { quote: "wide", type: "citation" });
    const [a, b] = await Promise.all([open("owner", "&panel=comments"), open("editor")]);
    await openItem(a, threadId);
    await expect.poll(() => marked(a, rows[0]!)).toEqual(["wide", citation.open]);
    await mark(a, "[data-z58-discussion]");
    // Later the same day: "Just now" has become a time, which is no reason to draw the thread again.
    await a.clock.setFixedTime(Date.now() + 600_000);
    await split(b, rows[1]!, 6);
    await shows(a, ["hello wide world", "second", "row"]);
    await expect.poll(() => marked(a, rows[0]!)).toEqual(["wide", citation.open]);
    expect(await kept(a, "[data-z58-discussion]")).toBe(true);
    await a.locator("[data-cmt-close]").click();
    await expect.poll(() => marked(a, rows[0]!)).toEqual(["wide", citation.wash]);
  });
}, 90_000);

/** A real mouse click between two letters of a row, at a saved-text offset. */
async function clickAt(page: Page, rowId: string, at: number, clickCount = 1) {
  const point = await prose(page, rowId).evaluate((root, at) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let offset = at;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (offset < node.length) {
        const range = document.createRange();
        range.setStart(node, offset); range.setEnd(node, offset + 1);
        const box = range.getBoundingClientRect();
        return { x: box.left + 1, y: box.top + box.height / 2 };
      }
      offset -= node.length;
    }
    throw new Error("Outside the row");
  }, at);
  await page.mouse.click(point.x, point.y, { clickCount });
}
const focusedControl = (page: Page) => page.evaluate(() => ["data-cmt-composer", "data-cmt-close", "data-cmt-item"]
  .find(name => document.activeElement?.hasAttribute(name)) ?? null);

const types = ["ordinary", "citation", "productionNote"] as const;
it.each(types)("leaves the caret where an Editor clicks in commented words (%s), and typing goes into the script", async type => {
  const text = "hello wide world", at = text.indexOf("wide") + 2;
  await studio(Array.from({ length: 4 }, () => text), async ({ h, rows, open }) => {
    const threads: string[] = [];
    for (const row of rows) threads.push((await thread(h, row, [["owner", "Atlas, p. 4"]], { quote: "wide", type })).threadId);
    const panel = (index: number) => page.locator(`[data-cmt-panel="${threads[index]!}"]`);
    const page = await open("editor", "&panel=comments");
    const expected = rows.map(() => text), typed = "hello wiXYde world";
    const typeHere = async (index: number) => {
      await page.keyboard.type("XY");
      expected[index] = typed;
      await shows(page, expected);
      await expect.poll(() => savedTexts(h)).toEqual(expected);
      expect(await place(page)).toEqual([rows[index], at + 2, at + 2]);
    };
    // One click opens the thread and leaves the caret there.
    await clickAt(page, rows[0]!, at);
    await panel(0).waitFor();
    expect(await place(page)).toEqual([rows[0], at, at]);
    await typeHere(0);

    // A second click only moves the caret: the thread stays open.
    await clickAt(page, rows[1]!, at - 1);
    await panel(1).waitFor();
    await page.waitForTimeout(600); // Not a double click.
    await clickAt(page, rows[1]!, at);
    expect(await place(page)).toEqual([rows[1], at, at]);
    expect(await panel(1).count()).toBe(1);
    await typeHere(1);

    // A double click still selects the word to type over.
    await clickAt(page, rows[2]!, at, 2);
    await panel(2).waitFor();
    expect(await page.evaluate(() => getSelection()!.toString().trim())).toBe("wide");
    await page.keyboard.type("XY");
    expected[2] = "hello XY world";
    await shows(page, expected);
    await expect.poll(() => savedTexts(h)).toEqual(expected);

    // The keyboard opens a thread to work in it, and closes it, as before.
    await page.locator(`[data-cmt-hl="${threads[3]!}"][role="button"]`).focus();
    await page.keyboard.press("Enter");
    await panel(3).waitFor();
    expect(await focusedControl(page)).toBe(type === "citation" ? "data-cmt-close" : "data-cmt-composer");
    await page.locator(`[data-cmt-hl="${threads[3]!}"][role="button"]`).focus();
    await page.keyboard.press("Enter");
    await page.locator("[data-cmt-panel]").waitFor({ state: "detached" });
    expect(await focusedControl(page)).toBe("data-cmt-item");
    // So does the list.
    await openItem(page, threads[3]!);
    expect(await focusedControl(page)).toBe(type === "citation" ? "data-cmt-close" : "data-cmt-composer");
    expect(await status(page)).toBe("");
  });
}, 90_000);

it.each(types)("with another panel showing, a click in commented words (%s) only places the caret", async type => {
  const text = "hello wide world", at = text.indexOf("wide") + 2;
  await studio([text], async ({ h, rows, open }) => {
    const { threadId } = await thread(h, rows[0]!, [["owner", "Atlas, p. 4"]], { quote: "wide", type });
    const page = await open("editor"), address = page.url();
    await page.locator(`[data-cmt-hl="${threadId}"]`).first().waitFor();
    await mark(page, "#next-side-panel");
    await mark(page, `[data-prose="${rows[0]!}"]`);
    for (const offset of [at - 1, at]) {
      await clickAt(page, rows[0]!, offset);
      // Long enough for the page to have been rebuilt.
      await page.waitForTimeout(600);
      expect(await place(page)).toEqual([rows[0], offset, offset]);
    }
    expect(await kept(page, "#next-side-panel")).toBe(true);
    expect(await kept(page, `[data-prose="${rows[0]!}"]`)).toBe(true);
    expect(page.url()).toBe(address);
    await page.keyboard.type("XY");
    await shows(page, ["hello wiXYde world"]);
    await expect.poll(() => savedTexts(h)).toEqual(["hello wiXYde world"]);
    expect(await status(page)).toBe("");
  });
}, 60_000);

it("still opens and closes a thread by clicking its words for someone who can only read the script", async () => {
  await studio(["hello wide world"], async ({ h, rows, open }) => {
    const { threadId } = await thread(h, rows[0]!, [["owner", "Is this right?"]], { quote: "wide" });
    const page = await open("viewer");
    // From another panel, this switches to Comments.
    await clickAt(page, rows[0]!, 8);
    await page.locator(`[data-cmt-panel="${threadId}"]`).waitFor();
    expect(await focusedControl(page)).toBe("data-cmt-composer");
    await clickAt(page, rows[0]!, 8);
    await page.locator("[data-cmt-panel]").waitFor({ state: "detached" });
    expect(await focusedControl(page)).toBe("data-cmt-item");
  });
}, 60_000);
