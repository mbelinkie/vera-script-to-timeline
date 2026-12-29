import { randomUUID } from "node:crypto";
import { applyVisualSequenceEditV2 } from "@vera/contracts/authoring-v2";
import { presenterEdit } from "@vera/contracts/presenter-edit";
import { ProjectCommentService } from "@vera/project-documents";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { caret, narration, prose, savedTexts } from "./next-live-studio.js";
import { choose, narrationRow, takesFixture } from "./presenter-takes-fixture.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
let browser: Browser, h: Awaited<ReturnType<typeof takesFixture>>;
let recorded: Promise<void> | undefined;
let editable: ReturnType<typeof addEditableRow> | undefined;
beforeAll(async () => { [browser, h] = await Promise.all([chromium.launch(), takesFixture(true)]); });
afterAll(async () => { await browser?.close(); await h?.stop(); });

async function open(width: number, height: number, who = "viewer", query = "") {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(h.origin + "/next/?project=" + h.projectId + query);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  return page;
}
const opener = (page: Page) => page.getByRole("button", { name: "Presenter takes", exact: true });
const panel = (page: Page) => page.getByRole("region", { name: "Takes panel" });
const pageHasNoSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth);

async function tabTo(page: Page, label: string) {
  const target = page.getByRole("button", { name: label, exact: true });
  for (let index = 0; index < 100; index++) {
    if (await target.evaluate(node => node === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Could not reach " + label + " by Tab");
}

it.each([[1024, 768], [1280, 800]])("keeps the unrecorded Authoring layout and explains the empty view at %i × %i", async (width, height) => {
  const page = await open(width, height, "owner", "&panel=library");
  try {
    const script = page.locator("#z20-script");
    const words = await script.locator("[data-prose]").allTextContents();
    const { document: savedScript } = await h.saved();
    expect(words).toEqual(savedScript.activeDraft.blocks.map(row => "text" in row ? row.text : ""));
    const toolbar = page.locator("#next-z11-row2 button");
    expect(await toolbar.evaluateAll(buttons => buttons.map(button =>
      [...button.attributes].find(attr => /^(data-(undo|undomenu|otosort|r32hist-btn|cxbtn|takesbtn|foot-btn|stash-btn|cmt-view-btn|rec-btn|prompter-btn|r32build-btn))$/u.test(attr.name))?.name,
    ))).toEqual(["data-undo", "data-undomenu", "data-otosort", "data-r32hist-btn", "data-cxbtn", "data-takesbtn",
      "data-foot-btn", "data-stash-btn", "data-cmt-view-btn", "data-rec-btn", "data-prompter-btn", "data-r32build-btn"]);
    await page.evaluate(async () => { await document.fonts.ready; });
    const toolbarBounds = await page.locator("#next-z11-row2 [data-topline2]").boundingBox();
    for (const button of await toolbar.all()) {
      const bounds = await button.boundingBox();
      expect(bounds!.x + bounds!.width, await button.innerText()).toBeLessThanOrEqual(toolbarBounds!.x + toolbarBounds!.width + 1);
    }
    expect(await opener(page).getAttribute("aria-pressed")).toBe("false");
    const rows = script.locator("[data-rowband]");
    expect(await rows.count()).toBe(3);
    for (const row of await rows.all()) {
      const prose = row.locator("[data-leftcell] [data-prose]");
      const visuals = row.locator(":scope > [data-rowid]");
      expect(await prose.getAttribute("contenteditable")).toBe("true");
      expect(await visuals.locator("[data-rowmenu]").count()).toBe(1);
      const [left, right] = await Promise.all([prose.boundingBox(), visuals.boundingBox()]);
      expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);
    }
    const sidebar = page.locator("#next-side-panel");
    expect(await sidebar.isVisible()).toBe(true);
    const bounds = await sidebar.boundingBox();
    expect((await script.boundingBox())!.x).toBeLessThan(bounds!.x);
    expect(await script.locator(".takes-row-button, .takes-framing").count()).toBe(0);
    const before = await script.boundingBox();
    await tabTo(page, "Presenter takes");
    await page.keyboard.press("Enter");
    await page.getByText("No presenter recordings yet.").waitFor();
    expect(await panel(page).count()).toBe(0);
    expect(await script.locator("[data-prose]").allTextContents()).toEqual(words);
    await page.keyboard.press("Enter");
    await page.getByText("No presenter recordings yet.").waitFor({ state: "detached" });
    expect(await script.boundingBox()).toEqual(before);
    expect(await opener(page).evaluate(node => node === document.activeElement)).toBe(true);
    expect(await pageHasNoSideScroll(page)).toBe(true);
  } finally { await page.context().close(); }
});

async function recordScript() {
  const analysis = await h.publish(0);
  const { document } = await h.saved();
  const first = narrationRow(document, 0);
  const row = narrationRow(document, 1);
  const take = analysis.takes.find(take => take.rowId === first.id && take.number === 1)!;
  choose(first, take.readings[1]!.readingId, analysis.sentences[1]!.words);
  const [video, audio] = analysis.takes.filter(take => take.rowId === row.id);
  row.presenterShortlist = [{ id: video!.takeId }, { id: audio!.takeId }];
  const { startTokenId, endTokenId } = presenterEdit(document, { recordings: [], analyses: [] }).rows[0]!.sentences[1]!;
  const framed = applyVisualSequenceEditV2(document, first.primaryVisualSequence!.version, {
    kind: "set_on_camera_framing_range", blockId: first.id, startTokenId, endTokenId, framing: "tight",
  });
  expect(framed.ok, JSON.stringify(framed.diagnostics)).toBe(true);
  await h.save(framed.document);
}

async function addEditableRow() {
  await (recorded ??= recordScript());
  const { document } = await h.saved();
  // The recorded fixture's original token boundaries differ from Authoring's
  // tokenizer. Add a row to edit while keeping the analyzed words intact.
  const row = narration("A separate line to edit");
  document.activeDraft.blocks.push(row);
  await h.save(document);
  return row.id;
}

it.each([[1024, 768], [1280, 800]])("reads the real script and resizes by keyboard at %i × %i", async (width, height) => {
  await (recorded ??= recordScript());
  const page = await open(width, height);
  try {
    const url = page.url();
    const scroller = page.locator("#next-page-scroller");
    const previousScroll = await scroller.evaluate(node => node.scrollTop);
    await tabTo(page, "Presenter takes");
    await page.keyboard.press("Space");
    await panel(page).getByText("Current edit").waitFor();
    expect(await opener(page).getAttribute("aria-pressed")).toBe("true");
    expect((await panel(page).boundingBox())!.width).toBe(340);
    expect(await page.locator("[data-takes-selected] [data-prose]").textContent()).toContain("The harbor gate opened at dawn.");
    expect(await panel(page).getByRole("columnheader", { name: "Sentence 12" }).count()).toBe(1);
    const shortlist = panel(page).locator("tbody").filter({ hasText: "Shortlist" });
    expect(await panel(page).getByText(/^Suggested/u).count()).toBe(0);
    expect(await shortlist.getByRole("rowheader", { name: /^Take 1/u }).count()).toBe(1);
    const grid = panel(page).getByRole("region", { name: "Takes for row 1" });
    expect(await grid.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    expect(await pageHasNoSideScroll(page)).toBe(true);

    await tabTo(page, "Show takes for row 2");
    await page.keyboard.press("Enter");
    await panel(page).getByText("Shortlist", { exact: true }).waitFor();
    expect(await panel(page).getByText("2 shoot days", { exact: true }).count()).toBe(1);
    expect(await shortlist.getByRole("rowheader", { name: /Take 2.*15 Dec.*audio only/u }).count()).toBe(1);
    expect(await shortlist.getByRole("rowheader", { name: /Take 1.*14 Dec/u }).count()).toBe(1);
    expect(await page.locator("[data-takes-selected] .takes-voice").textContent()).toBe("Voice-over");

    await tabTo(page, "Show takes for row 3");
    await page.keyboard.press("Enter");
    await panel(page).getByText("shot 15 Dec · audio only").waitFor();
    expect(await panel(page).getByText("Suggested", { exact: false }).count()).toBeGreaterThan(0);
    await page.keyboard.press("Tab");
    const divider = panel(page).getByRole("separator", { name: "Resize the takes panel" });
    expect(await divider.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press("ArrowLeft");
    expect((await panel(page).boundingBox())!.width).toBe(356);
    expect(await pageHasNoSideScroll(page)).toBe(true);
    await tabTo(page, "Done");
    await page.keyboard.press("Enter");
    await panel(page).waitFor({ state: "detached" });
    expect(await opener(page).evaluate(node => node === document.activeElement)).toBe(true);
    expect(await scroller.evaluate(node => node.scrollTop)).toBe(previousScroll);
    expect(page.url()).toBe(url);
  } finally { await page.context().close(); }
});

it("keeps Authoring controls inactive when another member's comment redraws the toolbar", async () => {
  await (recorded ??= recordScript());
  const page = await open(1280, 800, "owner", "&panel=closed");
  try {
    await opener(page).click();
    await panel(page).waitFor();
    const library = page.locator("[data-foot-btn]");
    const original = await library.elementHandle();
    expect(await library.evaluate((button: HTMLElement) => button.inert)).toBe(true);
    const { document } = await h.saved();
    const comments = new ProjectCommentService(h.pool, h.auth);
    await comments.applyOperation(h.projectId, h.actors.editor!, {
      expectedCommentRevision: 0, clientMutationId: randomUUID(), operation: {
        kind: "create", threadId: randomUUID(), messageId: randomUUID(), body: "Check the transition", mentionActorIds: [],
        anchor: { kind: "between_blocks", afterBlockId: narrationRow(document, 0).id, beforeBlockId: narrationRow(document, 1).id },
      },
    });
    await page.waitForFunction(button => !button.isConnected, original);
    expect(await panel(page).isVisible()).toBe(true);
    expect(await opener(page).getAttribute("aria-pressed")).toBe("true");
    expect(await opener(page).getAttribute("aria-controls")).toBe("next-presenter-takes");
    expect(await library.evaluate((button: HTMLElement) => button.inert)).toBe(true);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    expect(await library.evaluate((button: HTMLElement) => button.inert)).toBe(false);
  } finally { await page.context().close(); }
});

it("exposes the owner's narration as prose and restores editing on Done", async () => {
  await (recorded ??= recordScript());
  const page = await open(1024, 768, "owner");
  try {
    const prose = page.locator("#z20-script [data-prose]").first();
    expect(await prose.getAttribute("contenteditable")).toBe("true");
    await opener(page).click();
    await panel(page).waitFor();
    expect(await prose.evaluate((node: HTMLElement) => node.isContentEditable)).toBe(false);
    const snapshot = await prose.ariaSnapshot();
    expect(snapshot).toContain("paragraph");
    expect(snapshot).toContain("The harbor gate opened at dawn.");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    expect(await prose.getAttribute("contenteditable")).toBe("true");
    expect(await prose.getAttribute("role")).toBe("textbox");
  } finally { await page.context().close(); }
});

it("marks each change of framing before its first word and removes the labels on Done", async () => {
  await (recorded ??= recordScript());
  const page = await open(1280, 800);
  try {
    const prose = page.locator("#z20-script [data-prose]").first();
    const markup = await prose.innerHTML();
    await opener(page).click();
    await panel(page).waitFor();
    const labels = prose.locator(".takes-framing");
    expect(await labels.evaluateAll(nodes => nodes.map(node => [node.textContent, node.nextElementSibling?.textContent]))).toEqual([
      ["Wide", "The"], ["Tight", "It"], ["Wide", "Nobody"],
    ]);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    expect(await labels.count()).toBe(0);
    expect(await prose.innerHTML()).toBe(markup);
  } finally { await page.context().close(); }
});

it("resizes the panel from its left edge", async () => {
  await (recorded ??= recordScript());
  const page = await open(1024, 768);
  try {
    await opener(page).click();
    const divider = panel(page).getByRole("separator", { name: "Resize the takes panel" });
    await divider.waitFor();
    const box = (await divider.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 48, y, { steps: 3 });
    await page.mouse.up();
    expect((await panel(page).boundingBox())!.width).toBe(388);
    expect(await pageHasNoSideScroll(page)).toBe(true);
  } finally { await page.context().close(); }
});

it("opens on the first press after typing and stays open through the script redraw", async () => {
  const rowId = await (editable ??= addEditableRow());
  const page = await open(1280, 800, "editor");
  try {
    const scroller = await page.locator("#next-page-scroller").elementHandle();
    const text = await prose(page, rowId).innerText();
    await caret(page, rowId, 0);
    await page.keyboard.insertText("Again ");
    expect(await prose(page, rowId).textContent()).toBe("Again " + text);
    const box = (await opener(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect.poll(() => savedTexts(h)).toContain("Again " + text);
    // As in the Prompter check, hold the press long enough for an unprotected blur redraw.
    await page.waitForTimeout(500);
    await page.mouse.up();
    await page.waitForFunction(node => !node.isConnected, scroller);
    await panel(page).getByText("Current edit").waitFor();
    expect(await prose(page, rowId).textContent()).toContain("Again " + text);
    expect(await opener(page).getAttribute("aria-pressed")).toBe("true");
    await page.keyboard.press("Enter");
    await panel(page).waitFor({ state: "detached" });
    expect(await opener(page).evaluate(node => node === document.activeElement)).toBe(true);
  } finally { await page.context().close(); }
});

it("keeps the stale notice and Done focused after another member's script redraw", async () => {
  const rowId = await (editable ??= addEditableRow());
  const [viewer, editor] = await Promise.all([open(1280, 800), open(1280, 800, "editor")]);
  try {
    await opener(viewer).click();
    const divider = panel(viewer).getByRole("separator");
    await divider.focus();
    const scroller = await viewer.locator("#next-page-scroller").elementHandle();
    await caret(editor, rowId, 0);
    await editor.keyboard.insertText("Changed ");
    await expect.poll(() => prose(viewer, rowId).textContent()).toContain("Changed ");
    await viewer.waitForFunction(node => !node.isConnected, scroller);
    const bar = viewer.getByRole("region", { name: "Presenter takes" });
    expect(await bar.getByRole("status").textContent({ timeout: 3000 })).toMatch(/^The script has changed\./u);
    expect(await prose(viewer, rowId).textContent()).toContain("Changed ");
    expect(await panel(viewer).count()).toBe(0);
    expect(await opener(viewer).getAttribute("aria-pressed")).toBe("true");
    expect(await bar.getByRole("button", { name: "Done" }).evaluate(node => node === document.activeElement)).toBe(true);
    await viewer.keyboard.press("Enter");
    await bar.waitFor({ state: "detached" });
    expect(await opener(viewer).evaluate(node => node === document.activeElement)).toBe(true);
  } finally { await Promise.all([viewer.context().close(), editor.context().close()]); }
});
