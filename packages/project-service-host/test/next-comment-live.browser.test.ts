import { randomUUID } from "node:crypto";
import { ProjectCommentService } from "@vera/project-documents";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { caret, prose, shows, status, studio, undoFocused, type Fixture } from "./next-live-studio.js";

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
