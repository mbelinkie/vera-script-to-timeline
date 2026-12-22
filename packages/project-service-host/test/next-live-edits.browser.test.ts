import { randomUUID } from "node:crypto";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { chromium, type Browser, type Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

// #1979: two signed-in people with the same script open on /next/, each in their
// own Chromium against the real host, its real live service and its real database.
type Fixture = Awaited<ReturnType<typeof accountFixture>>;

function narration(text: string): NarrationBlockV2 {
  const id = randomUUID();
  return { type: "narration", id, orderKey: "row-" + id, text,
    tokens: [...text.matchAll(/\S+/gu)].map(match => ({ id: randomUUID(), value: match[0],
      startOffset: match.index, endOffset: match.index + match[0].length })),
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{ id: randomUUID(), kind: "content",
      relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1 }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1 };
}

interface Studio { h: Fixture; rows: string[]; open: (who: string, size?: { width: number; height: number }) => Promise<Page>; errors: string[] }

/** A saved script of plain rows, and one browser process for each person who opens it. */
async function studio(texts: string[], work: (s: Studio) => Promise<void>) {
  const h = await accountFixture();
  const browsers: Browser[] = [], errors: string[] = [];
  try {
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const document = structuredClone(saved.document);
    const blocks = texts.map(narration);
    document.activeDraft.blocks = blocks;
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: saved.revision, clientMutationId: randomUUID(), document });
    await work({ h, errors, rows: blocks.map(row => row.id), async open(who, size = { width: 1280, height: 800 }) {
      const browser = await chromium.launch();
      browsers.push(browser);
      const context = await browser.newContext({ viewport: size });
      await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(who + ": " + error.message));
      await page.goto(h.origin + "/next/?project=" + h.projectId);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      return page;
    } });
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
    await h.stop();
  }
}

const prose = (page: Page, rowId: string) => page.locator(`[data-prose="${rowId}"]`);
const texts = (page: Page) => page.locator("#z20-script [data-prose]").evaluateAll(nodes => nodes.map(node => node.textContent));
/** Another page shows a change well inside "a couple of seconds". */
const shows = (page: Page, expected: string[]) => expect.poll(() => texts(page), { timeout: 5_000 }).toEqual(expected);
const savedTexts = async (h: Fixture) => ((await h.documents.getDocument(h.projectId, h.actors.owner!)).document as ScriptDocumentV2)
  .activeDraft.blocks.map(row => row.type === "narration" ? row.text : row.type);
const status = (page: Page) => page.locator("#next-status").innerText();

/** Put the caret (or a selection) at saved-text offsets, as a click or drag would leave it. */
async function caret(page: Page, rowId: string, anchor: number, focus = anchor) {
  await prose(page, rowId).evaluate((root: HTMLElement, at) => {
    root.focus();
    const point = (offset: number): [Node, number] => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        if (offset <= node.length) return [node, offset];
        offset -= node.length;
      }
      throw new Error("Outside the row");
    };
    document.getSelection()!.setBaseAndExtent(...point(at.anchor), ...point(at.focus));
  }, { anchor, focus });
}
/** [row, anchor, focus] of the caret or selection, only while its row has focus. */
const place = (page: Page) => page.evaluate(() => {
  const selection = document.getSelection()!, root = document.activeElement?.closest("[data-prose]");
  if (!root?.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return null;
  const offset = (node: Node, at: number) => {
    const range = document.createRange();
    range.selectNodeContents(root);
    range.setEnd(node, at);
    return range.toString().length;
  };
  return [root.getAttribute("data-prose"), offset(selection.anchorNode!, selection.anchorOffset), offset(selection.focusNode!, selection.focusOffset)];
});

it("shows typing in another row, and in the same row keeps both people's words and carets", async () => {
  await studio(["one two three", "four five six"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(a, rows[0]!, 13);
    await a.keyboard.type(" from A");
    await shows(b, ["one two three from A", "four five six"]);

    // The same row, both at once, key by key.
    await caret(b, rows[0]!, 0);
    await Promise.all([a.keyboard.type(" and more", { delay: 25 }), b.keyboard.type("B says ", { delay: 30 })]);
    const both = "B says one two three from A and more";
    await shows(a, [both, "four five six"]);
    await shows(b, [both, "four five six"]);
    expect(await place(a)).toEqual([rows[0], both.length, both.length]);
    expect(await place(b)).toEqual([rows[0], 7, 7]);

    // A selection keeps the same words, in the direction it was made.
    await caret(a, rows[0]!, both.length, both.length - 4);
    await b.keyboard.type("now ");
    const later = "B says now one two three from A and more";
    await shows(a, [later, "four five six"]);
    expect(await place(a)).toEqual([rows[0], later.length, later.length - 4]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual([later, "four five six"]);
    expect([await status(a), await status(b)]).toEqual(["", ""]);
  });
}, 90_000);
