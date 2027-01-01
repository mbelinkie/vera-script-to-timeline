import { randomUUID } from "node:crypto";
import type { NarrationBlockV2 } from "@vera/contracts/v2";
import { chromium, type Page, type Route } from "playwright";
import { expect } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { shareChromium, type ContextBrowser } from "./shared-chromium.js";

// #1979: two signed-in people with the same script open on /next/, each in their
// own Chromium against the real host, its real live service and its real database.
export type Fixture = Awaited<ReturnType<typeof accountFixture>>;

export function narration(text: string): NarrationBlockV2 {
  const id = randomUUID();
  return { type: "narration", id, orderKey: "row-" + id, text,
    tokens: [...text.matchAll(/\S+/gu)].map(match => ({ id: randomUUID(), value: match[0],
      startOffset: match.index, endOffset: match.index + match[0].length })),
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{ id: randomUUID(), kind: "content",
      relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1 }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1 };
}

export interface Studio { h: Fixture; rows: string[]; open: (who: string, query?: string, beforeLoad?: (page: Page) => Promise<void>) => Promise<Page>; errors: string[] }

/** A saved script of plain rows, and one browser process for each person who opens it. */
export async function studio(texts: string[], work: (s: Studio) => Promise<void>, started?: Fixture, launch?: () => Promise<ContextBrowser>) {
  const h = started ?? await accountFixture();
  const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
  const document = structuredClone(saved.document);
  document.activeDraft.blocks = texts.map(narration);
  await h.documents.putDocument(h.projectId, h.actors.owner!, {
    expectedRevision: saved.revision, clientMutationId: randomUUID(), document });
  await opened(h, work, launch);
}

/** Opt in per case when it does not depend on a separate browser process. */
export function shareStudio() {
  const launch = shareChromium();
  return (texts: string[], work: (s: Studio) => Promise<void>) => studio(texts, work, undefined, launch);
}

/** The same for a fixture whose script is already as the test needs it. */
export async function opened(h: Fixture, work: (s: Studio) => Promise<void>, launch: () => Promise<ContextBrowser> = () => chromium.launch()) {
  const browsers: ContextBrowser[] = [], errors: string[] = [];
  try {
    const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    await work({ h, errors, rows: document.activeDraft.blocks.map(row => row.id), async open(who, query = "", beforeLoad) {
      const browser = await launch();
      browsers.push(browser);
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      await watchSockets(page);
      page.setDefaultTimeout(10_000);
      page.on("pageerror", error => errors.push(who + ": " + error.message));
      await beforeLoad?.(page);
      await page.goto(h.origin + "/next/?project=" + h.projectId + query);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      return page;
    } });
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
    await h.stop();
  }
}

export async function watchSockets(page: Page) {
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        const cut = () => { this.close(); };
      window.addEventListener("test-cut-sockets", cut);
      this.addEventListener("close", () => { window.removeEventListener("test-cut-sockets", cut); }, { once: true });
      }
    };
  });
}

export const prose = (page: Page, rowId: string) => page.locator(`[data-prose="${rowId}"]`);
export const texts = (page: Page) => page.locator("#z20-script [data-prose]").evaluateAll(nodes => nodes.map(node => node.textContent));
/** Another page shows a change well inside "a couple of seconds". */
export const shows = (page: Page, expected: string[]) => expect.poll(() => texts(page), { timeout: 5_000 }).toEqual(expected);
export const savedTexts = async (h: Fixture) => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document
  .activeDraft.blocks.map(row => row.type === "narration" ? row.text : row.type);
/** As after a local Undo or Stash, focus lands on Undo once the action is done and drawn. */
export const undoFocused = (page: Page) => expect.poll(() =>
  page.evaluate(() => document.activeElement?.hasAttribute("data-undo"))).toBe(true);
export const status = (page: Page) => page.locator("#next-status").innerText();

export async function continueRecordedEdit(page: Page) {
  const confirmation = page.getByRole("region", { name: "Recorded sentence edit" });
  await confirmation.getByRole("button", { name: "Continue editing", exact: true }).click();
}

/** Put the caret (or a selection) at saved-text offsets, as a click or drag would leave it. */
export async function caret(page: Page, rowId: string, anchor: number, focus = anchor) {
  // In one step on the row as it is now: a collaborator's change can replace it between two.
  await page.waitForFunction(({ id, anchor, focus }) => {
    const root = document.querySelector<HTMLElement>(`[data-prose="${id}"][contenteditable]`);
    if (!root) return false;
    root.focus();
    const point = (offset: number): [Node, number] => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        if (offset <= node.length) return [node, offset];
        offset -= node.length;
      }
      throw new Error("Outside the row");
    };
    document.getSelection()!.setBaseAndExtent(...point(anchor), ...point(focus));
    return true;
  }, { id: rowId, anchor, focus });
}
/** [row, anchor, focus] of the caret or selection, only while its row has focus. */
export const place = (page: Page) => page.evaluate(() => {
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

// #2108: page.route() can resolve before a busy page's requests really go through it. A route added
// just before the key that sends the request then never sees it, and its test waits for nothing.
// So these pages have their route from before they load, and a test only says which request it wants.
const wanted = new WeakMap<Page, Map<string, (route: Route) => void>>();
export async function interceptable(page: Page) {
  const next = new Map<string, (route: Route) => void>();
  wanted.set(page, next);
  await page.route(/\/(?:checkpoints|document|extras-operations|command)$/u, async route => {
    const path = new URL(route.request().url()).pathname.split("/").at(-1)!, take = next.get(path);
    if (!take) return route.continue();
    next.delete(path);
    take(route);
  });
}
/** Do `act` and hold the next request to `path` that follows. The caller lets it go on, or ends it. */
export async function actAndHold(page: Page, path: "checkpoints" | "document" | "extras-operations" | "command", what: string, act: () => Promise<unknown>, action = "acting") {
  const held = new Promise<Route>(resolve => { wanted.get(page)!.set(path, resolve); });
  await act();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(new Error(`Waited 10 s after ${action}, and the page never sent ${what} (…/${path}).`)); }, 10_000);
  });
  try { return await Promise.race([held, late]); } finally { clearTimeout(timer); }
}
export const enterAndHold = (page: Page, path: "checkpoints" | "document", what: string) =>
  actAndHold(page, path, what, () => page.keyboard.press("Enter"), "Enter");
