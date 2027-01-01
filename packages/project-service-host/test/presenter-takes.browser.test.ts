import { randomUUID } from "node:crypto";
import { applyVisualSequenceEditV2, serializeAuthoringDocumentV2 } from "@vera/contracts/authoring-v2";
import { presenterEdit } from "@vera/contracts/presenter-edit";
import { ProjectCommentService } from "@vera/project-documents";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { caret, continueRecordedEdit, narration, prose, savedTexts } from "./next-live-studio.js";
import { choose, narrationRow, takesFixture } from "./presenter-takes-fixture.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
let browser: Browser, h: Awaited<ReturnType<typeof takesFixture>>;
let recorded: Promise<void> | undefined;
let editable: ReturnType<typeof addEditableRow> | undefined;
beforeAll(async () => { [browser, h] = await Promise.all([chromium.launch(), takesFixture(true)]); });
afterAll(async () => { await browser?.close(); await h?.stop(); });

async function open(width: number, height: number, who = "viewer", query = "", fixture = h) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
  await context.addCookies([{ name: "qa_account", value: fixture.cookies[who]!.slice(11), url: fixture.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(fixture.origin + "/next/?project=" + fixture.projectId + query);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  return page;
}
const opener = (page: Page) => page.getByRole("button", { name: "Presenter takes", exact: true });
const panel = (page: Page) => page.getByRole("region", { name: "Takes panel" });
const pageHasNoSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth);

async function tabTo(page: Page, label: string, role: "button" | "checkbox" = "button") {
  const target = page.getByRole(role, { name: label, exact: true });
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
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toContain("Again " + text);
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

const box = (page: Page, take: number, sentence: number) =>
  panel(page).getByRole("button", { name: new RegExp("^Take " + take + ", sentence " + sentence + "(?:, chosen)?$") });
const choice = (page: Page, name: string) => panel(page).getByRole("button", { name, exact: true });
const strip = (page: Page) => panel(page).locator(".takes-strip .takes-segment");
const fills = (page: Page) => panel(page).locator("tbody .takes-box").evaluateAll(nodes =>
  nodes.map(node => getComputedStyle(node).backgroundColor));
const actionStatus = (page: Page) => page.locator(".takes-bar-status");
const untilSaved = async (page: Page) => {
  await expect.poll(() => actionStatus(page).textContent()).toBe("Presenter choice saved.");
};

it.each([
  { width: 1024, height: 768, activation: "click", undo: "Control+z" },
  { width: 1280, height: 800, activation: "Space", undo: "Meta+z" },
] as const)("undoes a shortlist $activation with $undo while its checkbox has focus", async ({ width, height, activation, undo }) => {
  const fixture = await takesFixture(false, { choices: true });
  try {
    const analysis = await fixture.publish(0);
    const initiallyChecked = activation === "Space";
    if (initiallyChecked) {
      const { document } = await fixture.saved();
      narrationRow(document, 0).presenterShortlist = [{ id: analysis.takes.find(take => take.number === 2)!.takeId }];
      await fixture.save(document);
    }
    const before = await fixture.saved();
    const page = await open(width, height, "editor", "", fixture);
    try {
      await tabTo(page, "Presenter takes");
      await page.keyboard.press("Enter");
      const name = "Shortlist Take 2";
      const tick = panel(page).getByRole("checkbox", { name, exact: true });
      expect(await tick.isChecked()).toBe(initiallyChecked);
      if (activation === "click") {
        await tick.click();
      } else {
        await tabTo(page, name, "checkbox");
        await page.keyboard.press("Space");
      }
      await untilSaved(page);
      expect(await tick.isChecked()).toBe(!initiallyChecked);
      expect((await fixture.saved()).revision).toBe(before.revision + 1);
      await expect.poll(() => tick.evaluate(node => node === document.activeElement)).toBe(true);

      await page.keyboard.press(undo);
      await expect.poll(() => tick.isChecked()).toBe(initiallyChecked);
      const after = await fixture.saved();
      expect(after.revision).toBe(before.revision + 2);
      expect(serializeAuthoringDocumentV2(after.document)).toBe(serializeAuthoringDocumentV2(before.document));
      expect(await page.locator("[data-undo]").getAttribute("aria-disabled")).toBe("true");
    } finally { await page.context().close(); }
  } finally { await fixture.stop(); }
});

it.each([[1024, 768], [1280, 800]])("chooses, replaces, shortlists and undoes at %i × %i", async (width, height) => {
  const fixture = await takesFixture(false, { choices: true });
  try {
    await fixture.publish(0);
    const page = await open(width, height, "owner", "", fixture);
    try {
      await tabTo(page, "Presenter takes");
      await page.keyboard.press("Enter");
      await tabTo(page, "Use suggested take");
      await page.keyboard.press("Enter");
      await untilSaved(page);
      expect(await strip(page).allTextContents()).toEqual(["1"]);
      const before = await fixture.saved();
      const committed = await fills(page);
      expect(await panel(page).getByRole("checkbox", { name: /Shortlist Take 1.*In use/u }).isDisabled()).toBe(true);

      await box(page, 2, 2).click();
      await panel(page).getByText("Replaces Take 1 (sentence 2)", { exact: true }).waitFor();
      expect(await fills(page)).toEqual(committed);
      expect(await strip(page).allTextContents()).toEqual(["1"]);
      await choice(page, "Use sentence 2").click();
      await untilSaved(page);
      expect(await strip(page).allTextContents()).toEqual(["1", "2", "1"]);
      expect(await box(page, 1, 1).getAttribute("aria-label")).toContain("chosen");
      expect(await box(page, 1, 3).getAttribute("aria-label")).toContain("chosen");
      expect((await fixture.saved()).revision).toBe(before.revision + 1);
      await page.locator("[data-undo]").click();
      await expect.poll(async () => (await fixture.saved()).revision).toBe(before.revision + 2);
      expect(serializeAuthoringDocumentV2((await fixture.saved()).document)).toBe(serializeAuthoringDocumentV2(before.document));
      await expect.poll(() => strip(page).allTextContents()).toEqual(["1"]);

      const start = (await box(page, 2, 2).boundingBox())!;
      const end = (await box(page, 2, 5).boundingBox())!;
      await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
      await page.mouse.down();
      await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 });
      await page.mouse.up();
      await choice(page, "Use sentences 2–3").waitFor();
      expect(await box(page, 2, 5).getAttribute("aria-pressed")).toBe("false");
      expect(await fills(page)).toEqual(committed);
      expect(await page.evaluate(() => {
        const passage = CSS.highlights.get("presenter-takes-selection")?.values().next().value;
        return passage instanceof Range ? passage.toString().trim() : null;
      })).toBe("We crossed slowly. The bell rang.");
      await box(page, 1, 4).click({ modifiers: ["Shift"] });
      expect(await box(page, 1, 4).getAttribute("aria-pressed")).toBe("false");
      await box(page, 2, 2).click();
      await box(page, 2, 5).click({ modifiers: ["Shift"] });
      await choice(page, "Use sentences 2–3").waitFor();
      expect(await panel(page).locator('[aria-pressed="true"].takes-box').count()).toBe(2);
      await page.keyboard.press("Escape");

      const beforeKeyboard = await fixture.saved();
      await tabTo(page, "Take 3, sentence 2");
      await page.keyboard.press("Enter");
      await panel(page).getByText("This cut has no measured word time.").waitFor();
      expect(await choice(page, "Use sentence 2").isDisabled()).toBe(true);
      await page.keyboard.press("Shift+ArrowRight");
      await expect.poll(() => choice(page, "Use sentences 2–3").isEnabled()).toBe(true);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await untilSaved(page);
      expect(await strip(page).allTextContents()).toEqual(["1", "3", "1"]);
      await tabTo(page, "Take 3, sentence 2, chosen");
      await page.keyboard.press("Control+z");
      await expect.poll(() => strip(page).allTextContents()).toEqual(["1"]);
      expect(serializeAuthoringDocumentV2((await fixture.saved()).document)).toBe(serializeAuthoringDocumentV2(beforeKeyboard.document));
      await page.keyboard.press("Control+Shift+z");
      await expect.poll(() => strip(page).allTextContents()).toEqual(["1", "3", "1"]);
      await box(page, 3, 2).click();
      await choice(page, "Don’t use").click();
      await untilSaved(page);
      expect(await strip(page).allTextContents()).toEqual(["1", "–", "3", "1"]);

      const tick = panel(page).getByRole("checkbox", { name: "Shortlist Take 2", exact: true });
      await tick.click();
      await untilSaved(page);
      expect(await tick.isChecked()).toBe(true);
      await box(page, 2, 2).click();
      await choice(page, "Use whole take").click();
      await untilSaved(page);
      expect(await strip(page).allTextContents()).toEqual(["1", "2", "1", "2"]);
      expect(await panel(page).getByRole("checkbox", { name: /Shortlist Take 2.*In use/u }).isDisabled()).toBe(true);
      expect(await pageHasNoSideScroll(page)).toBe(true);
    } finally { await page.context().close(); }
  } finally { await fixture.stop(); }
});

it("enrolls exactly one Undo when both PUT replies are lost and the revision receipt arrives later", async () => {
  const fixture = await takesFixture(false, { choices: true });
  try {
    await fixture.publish(0);
    const page = await open(1024, 768, "owner", "", fixture);
    let releaseReceipt = () => {};
    const waitForReceipt = new Promise<void>(resolve => { releaseReceipt = resolve; });
    try {
      await opener(page).click();
      const before = await fixture.saved();
      const replies: { status: number; clientMutationId: string; duplicateDelivery: boolean }[] = [];
      let readingReceipt = false;
      await page.route("**/authoring/projects/*/document", async route => {
        if (route.request().method() !== "PUT" || replies.length >= 2) return route.continue();
        const response = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
        const receipt = await response.json() as { clientMutationId: string; duplicateDelivery: boolean };
        replies.push({ status: response.status(), ...receipt });
        await route.abort();
      });
      await page.route(`**/authoring/projects/*/history/${before.revision + 1}`, async route => {
        readingReceipt = true;
        await waitForReceipt;
        await route.continue();
      });
      await box(page, 2, 2).click();
      await choice(page, "Use sentence 2").click();
      await expect.poll(() => readingReceipt).toBe(true);
      expect(replies.map(reply => [reply.status, reply.duplicateDelivery])).toEqual([[200, false], [200, true]]);
      expect(new Set(replies.map(reply => reply.clientMutationId)).size).toBe(1);
      expect((await fixture.saved()).revision).toBe(before.revision + 1);
      expect(await actionStatus(page).textContent()).toBe("Saving presenter choice…");
      expect(await page.locator("[data-undo]").getAttribute("aria-disabled")).toBe("true");
      releaseReceipt();

      await untilSaved(page);
      expect(await box(page, 2, 2).getAttribute("aria-label")).toContain("chosen");
      await page.locator("[data-undo]").click();
      await expect.poll(() => strip(page).allTextContents()).toEqual(["–", "–", "–", "–", "–"]);
      expect((await fixture.saved()).revision).toBe(before.revision + 2);
      expect(serializeAuthoringDocumentV2((await fixture.saved()).document)).toBe(serializeAuthoringDocumentV2(before.document));
      expect(await page.locator("[data-undo]").getAttribute("aria-disabled")).toBe("true");
    } finally { releaseReceipt(); await page.context().close(); }
  } finally { await fixture.stop(); }
});

it("undoes and redoes across a collaborator's different choice, and refuses an overlapping choice", async () => {
  const fixture = await takesFixture(false, { choices: true });
  try {
    await fixture.publish(0);
    const [owner, editor] = await Promise.all([open(1280, 800, "owner", "", fixture), open(1280, 800, "editor", "", fixture)]);
    const chooseSentence = async (page: Page, take: number, sentence: number) => {
      await box(page, take, sentence).click();
      await choice(page, `Use sentence ${sentence}`).click();
      await untilSaved(page);
    };
    try {
      await opener(owner).click();
      await opener(editor).click();
      await chooseSentence(owner, 2, 2);
      await expect.poll(() => box(editor, 2, 2).getAttribute("aria-label")).toContain("chosen");
      await chooseSentence(editor, 1, 3);
      await expect.poll(() => box(owner, 1, 3).getAttribute("aria-label")).toContain("chosen");
      const both = await fixture.saved();
      const peerReading = narrationRow(both.document, 0).presenterReadings![1];
      await owner.locator("[data-undo]").click();
      await expect.poll(() => strip(owner).allTextContents()).toEqual(["–", "–", "1", "–", "–"]);
      expect(narrationRow((await fixture.saved()).document, 0).presenterReadings).toEqual([peerReading]);
      await owner.keyboard.press("Control+Shift+z");
      await expect.poll(() => strip(owner).allTextContents()).toEqual(["–", "2", "1", "–", "–"]);

      await box(owner, 2, 2).click();
      await choice(owner, "Don’t use").click();
      await untilSaved(owner);
      await expect.poll(() => box(editor, 2, 2).getAttribute("aria-label")).toBe("Take 2, sentence 2");
      await chooseSentence(editor, 1, 2);
      await expect.poll(() => box(owner, 1, 2).getAttribute("aria-label")).toContain("chosen");
      const overlapping = await fixture.saved();
      await owner.locator("[data-undo]").click();
      await owner.getByText(/Undo .*could not be applied because the affected edit changed/u).first().waitFor();
      expect(await fixture.saved()).toEqual(overlapping);
    } finally { await Promise.all([owner.context().close(), editor.context().close()]); }
  } finally { await fixture.stop(); }
});

it("undoes and redoes a reading and its automatic framing across a peer's separate reframed reading", async () => {
  const fixture = await takesFixture(false, { choices: true });
  try {
    const analysis = await fixture.publish(0);
    const { document } = await fixture.saved();
    const row = narrationRow(document, 0);
    for (const reading of analysis.takes[0]!.readings)
      choose(row, reading.readingId, analysis.sentences[reading.sentenceIndex]!.words);
    await fixture.save(document);
    const [owner, editor] = await Promise.all([open(1280, 800, "owner", "", fixture), open(1280, 800, "editor", "", fixture)]);
    const chooseSentence = async (page: Page, sentence: number) => {
      await box(page, 2, sentence).click();
      await choice(page, `Use sentence ${sentence}`).click();
      await untilSaved(page);
    };
    const tightSentences = async () => {
      const { document } = await fixture.saved();
      return presenterEdit(document, { recordings: [], analyses: [] }).rows[0]!.sentences.flatMap((sentence, index) =>
        sentence.pictures.some(picture => picture.framing === "tight" && picture.framingBy === "vera") ? [index + 1] : []);
    };
    try {
      await opener(owner).click();
      await opener(editor).click();
      await chooseSentence(owner, 2);
      expect(await tightSentences()).toEqual([2]);
      await expect.poll(() => box(editor, 2, 2).getAttribute("aria-label")).toContain("chosen");
      await chooseSentence(editor, 5);
      await expect.poll(() => box(owner, 2, 5).getAttribute("aria-label")).toContain("chosen");
      expect(await tightSentences()).toEqual([2, 5]);

      await owner.locator("[data-undo]").click();
      await expect.poll(() => box(editor, 1, 2).getAttribute("aria-label")).toContain("chosen");
      expect(await box(editor, 2, 5).getAttribute("aria-label")).toContain("chosen");
      expect(await tightSentences()).toEqual([5]);
      await owner.keyboard.press("Control+Shift+z");
      await expect.poll(() => box(editor, 2, 2).getAttribute("aria-label")).toContain("chosen");
      expect(await box(editor, 2, 5).getAttribute("aria-label")).toContain("chosen");
      expect(await tightSentences()).toEqual([2, 5]);
    } finally { await Promise.all([owner.context().close(), editor.context().close()]); }
  } finally { await fixture.stop(); }
});

it.each([[1024, 768], [1280, 800]])("keeps the saved edit on refusal and reloads a competing write at %i × %i", async (width, height) => {
  const fixture = await takesFixture(false, { choices: true });
  try {
    await fixture.publish(0);
    await fixture.addResearcher();
    const [owner, editor] = await Promise.all([open(width, height, "owner", "", fixture), open(width, height, "editor", "", fixture)]);
    try {
      await opener(owner).click();
      await opener(editor).click();
      const before = await fixture.saved();
      const documentRoute = "**/authoring/projects/*/document";
      const refuse = async (route: import("playwright").Route) => {
        if (route.request().method() === "PUT") await route.fulfill({ status: 422, json: { error: "fixture_refusal" } });
        else await route.continue();
      };
      await owner.route(documentRoute, refuse);
      await box(owner, 2, 2).click();
      await choice(owner, "Use sentence 2").click();
      await expect.poll(() => actionStatus(owner).textContent()).toContain("could not be saved");
      expect(await strip(owner).allTextContents()).toEqual(["–", "–", "–", "–", "–"]);
      expect(await fixture.saved()).toEqual(before);
      expect(await owner.locator("[data-undo]").getAttribute("aria-disabled")).toBe("true");
      await owner.unroute(documentRoute, refuse);

      let release = () => {};
      const wait = new Promise<void>(resolve => { release = resolve; });
      let requested = false;
      await owner.route(documentRoute, async route => {
        if (route.request().method() === "PUT") {
          requested = true;
          await wait;
        }
        await route.continue();
      });
      try {
        await choice(owner, "Use sentence 2").click();
        await expect.poll(() => requested).toBe(true);
        await box(editor, 1, 2).click();
        await choice(editor, "Use sentence 2").click();
        await untilSaved(editor);
      } finally { release(); }
      await expect.poll(() => actionStatus(owner).textContent()).toContain("changed elsewhere");
      expect(await box(owner, 1, 2).getAttribute("aria-label")).toContain("chosen");
      expect(await owner.locator("[data-undo]").getAttribute("aria-disabled")).toBe("true");
      expect((await fixture.saved()).revision).toBe(before.revision + 1);
    } finally { await Promise.all([owner.context().close(), editor.context().close()]); }

    for (const role of ["viewer", "researcher"]) {
      const reader = await open(width, height, role, "", fixture);
      try {
        await opener(reader).click();
        await panel(reader).getByText("Current edit").waitFor();
        expect(await panel(reader).locator("td .takes-box.chosen").count()).toBe(1);
        expect(await panel(reader).getByRole("button").evaluateAll(buttons =>
          buttons.map(button => button.getAttribute("aria-label")))).toEqual(["Play row 1"]);
        expect(await panel(reader).getByRole("checkbox").count()).toBe(0);
      } finally { await reader.context().close(); }
    }
  } finally { await fixture.stop(); }
});

it.each([[1024, 768], [1280, 800]])("reviews issues and keeps sentence pickups at %i × %i", async (width, height) => {
  const fixture = await takesFixture(false, { choices: true, review: true });
  try {
    const analysis = await fixture.publish(0);
    const { document: savedDocument } = await fixture.saved();
    const row = narrationRow(savedDocument, 0);
    for (const [sentence, number] of [[0, 1], [1, 2], [2, 1], [4, 1]] as const) {
      const reading = analysis.takes.find(take => take.number === number)!.readings.find(item => item.sentenceIndex === sentence)!;
      choose(row, reading.readingId, analysis.sentences[sentence]!.words);
    }
    await fixture.save(savedDocument);
    const page = await open(width, height, "owner", "", fixture);
    const clickKey = async (name: string) => {
      await tabTo(page, name);
      await page.keyboard.press("Enter");
    };
    const issueGroup = page.getByRole("group", { name: "Issues to fix" });
    const fixCount = () => issueGroup.getByRole("button", { name: /^(To fix|Missing|Jump cuts|Timing) \d+$/u });
    const selectionText = () => page.evaluate(() => {
      const passage = CSS.highlights.get("presenter-takes-selection")?.values().next().value;
      return passage instanceof Range ? passage.toString().trim() : null;
    });
    const note = () => panel(page).getByRole("textbox", { name: "Pickup note · optional" });
    const savedPickups = async () => narrationRow((await fixture.saved()).document, 0).presenterPickups ?? [];
    const long = "🙂" + "x".repeat(498) + "P";
    async function category(name: string) {
      await fixCount().click();
      await page.getByRole("menuitemradio", { name: new RegExp("^" + name + " \\d+$", "u") }).click();
    }
    try {
      await clickKey("Presenter takes");
      await fixCount().waitFor();
      await tabTo(page, await fixCount().getAttribute("aria-label") ?? "");
      await page.keyboard.press("ArrowDown");
      const menu = page.getByRole("menu", { name: "Step through issues" });
      expect(await menu.getByRole("menuitemradio").allTextContents()).toEqual([
        expect.stringMatching(/All issues[1-9]/u), "Missing or unchosen readings2",
        expect.stringMatching(/Jump cuts[1-9]/u), expect.stringMatching(/Uncertain timing[1-9]/u),
      ]);
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      expect(await fixCount().getAttribute("aria-label")).toMatch(/^Timing [1-9]/u);
      await clickKey("Next issue");
      expect(await actionStatus(page).textContent()).toContain("Uncertain timing in sentence 1");
      expect(await selectionText()).toBe("The gate opened.");
      await category("Jump cuts");
      await clickKey("Next issue");
      expect(await actionStatus(page).textContent()).toContain("Jump cut into sentence");
      await category("Missing or unchosen readings");
      await clickKey("Previous issue");
      expect(await actionStatus(page).textContent()).toContain("Issue 2 of 2 · Row 2");
      await clickKey("Next issue");
      await panel(page).getByRole("region", { name: "Sentence 4 needs a take" }).waitFor();
      expect(await selectionText()).toBe("The ferry waited.");
      await clickKey("Next issue");
      expect(await actionStatus(page).textContent()).toContain("Issue 2 of 2 · Row 2");

      await page.getByRole("button", { name: "Recordings", exact: true }).click();
      await page.getByRole("menuitemradio", { name: /^14 Dec/u }).click();
      expect(await fixCount().getAttribute("aria-label")).toBe("Missing 1");
      await clickKey("Next issue");
      expect(await selectionText()).toBe("The ferry waited.");
      await page.getByRole("button", { name: "Show all shoot days ✕" }).click();
      expect(await fixCount().getAttribute("aria-label")).toBe("Missing 2");
      await clickKey("Next issue");
      expect(await actionStatus(page).textContent()).toContain("Issue 2 of 2 · Row 2");

      await clickKey("Show takes for row 1");
      await box(page, 1, 3).click();
      await choice(page, "Don’t use").click();
      await untilSaved(page);
      expect(await fixCount().getAttribute("aria-label")).toBe("Missing 2");
      expect(await panel(page).locator(".takes-segment.undecided").count()).toBe(1);
      await clickKey("Next issue");
      await panel(page).getByRole("region", { name: "Sentence 4 needs a take" }).waitFor();
      expect(await fixCount().getAttribute("aria-label")).toBe("Missing 2");
      await clickKey("Show takes for row 2");
      expect(await fixCount().getAttribute("aria-label")).toBe("Missing 3");
      await clickKey("Previous issue");
      await panel(page).getByRole("region", { name: "Sentence 3 has no take chosen" }).waitFor();
      await panel(page).getByRole("checkbox", { name: "Mark for pickup" }).click();
      await note().waitFor();
      expect(await fixCount().getAttribute("aria-label")).toBe("Missing 3");
      expect(await panel(page).getByRole("checkbox", { name: "Mark for pickup" }).getAttribute("aria-checked")).toBe("true");

      await category("All issues");
      const beforePickup = await fixCount().getAttribute("aria-label");
      await clickKey("Take 2, sentence 2, chosen");
      await choice(page, "Don’t use").waitFor();
      await clickKey("Mark for pickup");
      const secondWord = analysis.sentences[1]!.words[0].id;
      const toast = page.locator("[data-cmt-toast]").filter({ hasText: "Marked for pickup · row 1, sentence 2" });
      await expect.poll(async () => (await savedPickups()).some(item => item.words.startTokenId === secondWord)).toBe(true);
      await note().waitFor();
      expect(await box(page, 2, 2).getAttribute("aria-label")).toContain("chosen");
      expect(await fixCount().getAttribute("aria-label")).toBe(beforePickup);
      await toast.getByRole("button", { name: "Undo", exact: true }).press("Enter");
      await expect.poll(async () => (await savedPickups()).map(item => item.words.startTokenId))
        .toEqual([analysis.sentences[2]!.words[0].id]);
      await note().waitFor({ state: "detached" });
      expect(await box(page, 2, 2).getAttribute("aria-label")).toContain("chosen");
      expect(await fixCount().getAttribute("aria-label")).toBe(beforePickup);

      await prose(page, row.id).locator(`[data-w="${analysis.sentences[1]!.words[0].id}"]`).click();
      expect(await selectionText()).toBe("We crossed slowly.");
      await page.keyboard.press("p");
      await expect.poll(async () => (await savedPickups()).length).toBe(2);
      await note().waitFor();
      expect(await box(page, 2, 2).getAttribute("aria-label")).toContain("chosen");
      expect(await fixCount().getAttribute("aria-label")).toBe(beforePickup);
      await toast.getByRole("button", { name: "Add note" }).click();
      await expect.poll(() => note().evaluate(field => field === document.activeElement)).toBe(true);
      await note().fill(long.slice(0, -1));
      await page.keyboard.press("P"); // P is ordinary input in the note.
      await page.keyboard.press("Control+Home");
      await page.keyboard.press("x"); // One past the 500-code-point limit.
      await expect.poll(async () => (await savedPickups()).find(item => item.words.startTokenId === analysis.sentences[1]!.words[0].id)?.note)
        .toBe(long);
      expect(await note().inputValue()).toBe(long);
      expect(await savedPickups()).toHaveLength(2);

      await box(page, 1, 2).click();
      await choice(page, "Use sentence 2").click();
      await untilSaved(page);
      expect(await box(page, 1, 2).getAttribute("aria-label")).toContain("chosen");
      await clickKey("Next pickup");
      await expect.poll(() => note().inputValue()).toBe(long);
      await clickKey("Previous pickup");
      expect(await note().inputValue()).toBe("");
      await clickKey("Previous pickup");
      expect(await note().inputValue()).toBe(long);
      await panel(page).getByRole("checkbox", { name: "Mark for pickup" }).click();
      await expect.poll(async () => (await savedPickups()).length).toBe(1);
      await page.locator("[data-cmt-toast]").filter({ hasText: "Pickup removed · row 1, sentence 2" })
        .getByRole("button", { name: "Undo", exact: true }).click();
      await expect.poll(async () => (await savedPickups()).some(item => item.note === long)).toBe(true);

      await clickKey("Done");
      const rewrite = row.text.indexOf("slowly");
      await caret(page, row.id, rewrite, rewrite + "slowly".length);
      await page.keyboard.insertText("quickly");
      await continueRecordedEdit(page);
      await expect.poll(() => savedTexts(fixture)).toContain(row.text.replace("slowly", "quickly"));
      await opener(page).click();
      await clickKey("Next pickup");
      expect(await note().inputValue()).toBe(long);
      await clickKey("Done");
      await page.locator("[data-rec-btn]").click();
      await page.locator('[data-z75-kind="changed"]').getByText(long, { exact: false }).waitFor();
      await page.locator("[data-prompter-btn]").click();
      await page.getByRole("button", { name: /^Pickups only/u }).waitFor();
      await page.locator(".z77-passage").filter({ hasText: "We crossed quickly." }).getByText(long, { exact: false }).waitFor();
      expect(await pageHasNoSideScroll(page)).toBe(true);
    } finally { await page.context().close(); }

    const viewer = await open(width, height, "viewer", "", fixture);
    try {
      const before = (await fixture.saved()).revision;
      await opener(viewer).click();
      await viewer.getByRole("button", { name: "Next pickup" }).click();
      await panel(viewer).getByText(long, { exact: true }).waitFor();
      expect(await panel(viewer).getByRole("textbox").count()).toBe(0);
      await viewer.keyboard.press("p");
      expect((await fixture.saved()).revision).toBe(before);
      expect(await viewer.getByRole("group", { name: "Issues to fix" }).isVisible()).toBe(true);
    } finally { await viewer.context().close(); }
  } finally { await fixture.stop(); }
});

it("warns on a reload before the pickup note autosaves and keeps the draft when staying", async () => {
  const fixture = await takesFixture(false, { choices: true });
  try {
    await fixture.publish(0);
    const page = await open(1024, 768, "owner", "", fixture);
    try {
      await opener(page).click();
      await tabTo(page, "Select sentence 1");
      await page.keyboard.press("p");
      const note = panel(page).getByRole("textbox", { name: "Pickup note · optional" });
      await note.waitFor();
      const savedNote = async () => narrationRow((await fixture.saved()).document, 0).presenterPickups?.[0]?.note;
      await page.clock.install();
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
      await note.fill("Keep this draft");
      expect(await savedNote()).toBe("");

      const stay = page.waitForEvent("dialog", { timeout: 5_000 }).then(async dialog => {
        expect(dialog.type()).toBe("beforeunload");
        await dialog.dismiss();
      });
      await Promise.all([stay, page.evaluate(() => { location.reload(); })]);
      expect(await note.inputValue()).toBe("Keep this draft");

      await page.clock.resume();
      await expect.poll(savedNote).toBe("Keep this draft");
      await expect.poll(() => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);
      await page.reload();
      await opener(page).click();
      await page.getByRole("button", { name: "Next pickup" }).click();
      expect(await note.inputValue()).toBe("Keep this draft");
    } finally { await page.context().close(); }
  } finally { await fixture.stop(); }
});

it("steps through both jump cuts after their sentences are joined", async () => {
  const fixture = await takesFixture(false, { choices: true });
  try {
    const analysis = await fixture.publish(0);
    const { document } = await fixture.saved();
    const row = narrationRow(document, 0);
    for (const [sentence, number] of [[0, 1], [1, 2], [2, 1]] as const) {
      const reading = analysis.takes.find(take => take.number === number)!.readings.find(item => item.sentenceIndex === sentence)!;
      choose(row, reading.readingId, analysis.sentences[sentence]!.words);
    }
    await fixture.save(document);
    const page = await open(1024, 768, "owner", "", fixture);
    try {
      const end = row.text.indexOf(". The ferry");
      const joined = row.text.slice(0, end).replaceAll(".", ",") + row.text.slice(end);
      await caret(page, row.id, 0, end);
      await page.keyboard.insertText(joined.slice(0, end));
      await expect.poll(() => savedTexts(fixture)).toEqual([joined]);
      await opener(page).click();
      const issues = page.getByRole("group", { name: "Issues to fix" });
      await issues.getByRole("button", { name: /^To fix \d+$/u }).click();
      await page.getByRole("menuitemradio", { name: "Jump cuts 2" }).click();
      const next = issues.getByRole("button", { name: "Next issue" });
      const previous = issues.getByRole("button", { name: "Previous issue" });
      for (const [step, position] of [[next, 1], [next, 2], [next, 1], [previous, 2]] as const) {
        await step.click();
        expect(await actionStatus(page).textContent()).toBe(`Issue ${position} of 2 · Row 1 · Jump cut into sentence 1`);
      }
      await issues.getByRole("button", { name: "Jump cuts 2" }).click();
      await page.getByText("Issue 2 of 2 · Jump cuts, in script order", { exact: true }).waitFor();
    } finally { await page.context().close(); }
  } finally { await fixture.stop(); }
});

it("opens, edits and removes the exact pickup after two marked sentences are joined", async () => {
  const fixture = await takesFixture(false, { choices: true });
  try {
    await fixture.publish(0);
    const row = narrationRow((await fixture.saved()).document, 0);
    const page = await open(1024, 768, "owner", "", fixture);
    try {
      const note = panel(page).getByRole("textbox", { name: "Pickup note · optional" });
      const savedPickups = async () => narrationRow((await fixture.saved()).document, 0).presenterPickups ?? [];
      await opener(page).click();
      for (const [sentence, text] of [[1, "First note"], [2, "Second note"]] as const) {
        await tabTo(page, `Select sentence ${sentence}`);
        await page.keyboard.press("p");
        await expect.poll(async () => (await savedPickups()).length).toBe(sentence);
        await note.waitFor();
        await note.fill(text);
        await expect.poll(async () => (await savedPickups()).at(-1)?.note).toBe(text);
      }
      const [first, second] = await savedPickups();
      await page.getByRole("button", { name: "Done", exact: true }).click();
      const period = row.text.indexOf(".");
      await caret(page, row.id, period, period + 1);
      await page.keyboard.insertText(",");
      await expect.poll(() => savedTexts(fixture)).toEqual([row.text.replace(".", ",")]);
      await opener(page).click();
      const next = page.getByRole("button", { name: "Next pickup" });
      await next.click();
      expect(await note.inputValue()).toBe("First note");
      await next.click();
      expect(await actionStatus(page).textContent()).toBe("Pickup 2 of 2 · Row 1 · Sentence 1");
      expect(await note.inputValue()).toBe("Second note");
      await note.fill("Second note, revised");
      await expect.poll(async () => (await savedPickups()).map(({ id, note }) => [id, note]))
        .toEqual([[first!.id, "First note"], [second!.id, "Second note, revised"]]);
      await panel(page).getByRole("checkbox", { name: "Mark for pickup" }).click();
      await expect.poll(async () => (await savedPickups()).map(({ id, note }) => [id, note])).toEqual([[first!.id, "First note"]]);
    } finally { await page.context().close(); }
  } finally { await fixture.stop(); }
});

it("undoes a pickup across a peer's separate mark and keeps the peer's pickup", async () => {
  const fixture = await takesFixture(false, { choices: true });
  try {
    const analysis = await fixture.publish(0);
    const [owner, editor] = await Promise.all([open(1024, 768, "owner", "", fixture), open(1024, 768, "editor", "", fixture)]);
    const mark = async (page: Page, sentence: number) => {
      await opener(page).click();
      await tabTo(page, "Select sentence " + sentence);
      await page.keyboard.press("p");
      await panel(page).getByRole("textbox", { name: "Pickup note · optional" }).waitFor();
    };
    const words = async () => (narrationRow((await fixture.saved()).document, 0).presenterPickups ?? [])
      .map(pickup => pickup.words.startTokenId);
    try {
      await mark(owner, 1);
      await mark(editor, 2);
      const first = analysis.sentences[0]!.words[0].id, second = analysis.sentences[1]!.words[0].id;
      await expect.poll(words).toEqual([first, second]);
      await owner.getByRole("group", { name: "Pickups" }).getByText("Pickups 2").waitFor();
      await owner.locator("[data-undo]").click();
      await expect.poll(words).toEqual([second]);
      await owner.keyboard.press("Control+Shift+z");
      await expect.poll(words).toEqual([second, first]);
    } finally { await Promise.all([owner.context().close(), editor.context().close()]); }
  } finally { await fixture.stop(); }
});

it("shares the cover with an Editor, keeps the Viewer read-only, and undoes the card and link together", async () => {
  const fixture = await takesFixture(false, { choices: true });
  try {
    const analysis = await fixture.publish(0);
    const { document } = await fixture.saved();
    for (const [index, sentence] of analysis.sentences.entries()) {
      const take = analysis.takes[index === 1 || index === 2 ? 1 : 0]!;
      choose(narrationRow(document, 0), take.readings.find(reading => reading.sentenceIndex === index)!.readingId, sentence.words);
    }
    await fixture.save(document);
    const [owner, editor, viewer] = await Promise.all([
      open(1024, 768, "owner", "", fixture), open(1280, 800, "editor", "", fixture),
      open(1024, 768, "viewer", "", fixture),
    ]);
    const nextCut = (page: Page) => page.getByRole("button", { name: "Next issue", exact: true });
    const dock = (page: Page) => page.getByRole("region", { name: "Jump cut after 1", exact: true });
    try {
      for (const page of [owner, editor, viewer]) {
        await opener(page).click();
        await page.getByRole("button", { name: /^To fix \d+$/u }).click();
        await page.getByRole("menuitemradio", { name: "Jump cuts 2" }).click();
        await nextCut(page).click();
      }
      await dock(viewer).getByRole("button", { name: "Play cut", exact: true }).waitFor();
      expect(await dock(viewer).getByRole("button", { name: "Cover with footage later", exact: true }).count()).toBe(0);
      await dock(owner).getByRole("button", { name: "Cover with footage later", exact: true }).click();
      const fixed = (page: Page) => page.getByRole("region", { name: "Join after 1", exact: true });
      for (const page of [owner, editor]) {
        expect(await fixed(page).getByRole("status").textContent()).toContain("Cover card added");
        await fixed(page).getByText("Need to Find", { exact: true }).waitFor();
        await fixed(page).getByText("Cover the jump cut", { exact: true }).waitFor();
      }
      const linked = narrationRow((await fixture.saved()).document, 0).presenterCuts![0].coverPayloadId;
      expect(linked).toBeTruthy();
      // A second editor's independent write must survive the first editor's Undo.
      await editor.getByRole("checkbox", { name: "Shortlist Take 3", exact: true }).click();
      await untilSaved(editor);
      await panel(editor).locator(".takes-strip").getByRole("button", { name: "Jump cut after 3", exact: true }).click();
      const second = editor.getByRole("region", { name: "Jump cut after 3", exact: true });
      await second.getByRole("button", { name: "Cover with footage later", exact: true }).click();
      const secondFixed = editor.getByRole("region", { name: "Join after 3", exact: true });
      await secondFixed.getByText(/Cover card added/u).waitFor();
      const peerLink = narrationRow((await fixture.saved()).document, 0).presenterCuts!.find(cut => cut.coverPayloadId !== linked);
      expect(peerLink?.coverPayloadId).toBeTruthy();
      await fixed(owner).getByRole("button", { name: "Undo", exact: true }).click();
      await dock(owner).getByRole("button", { name: "Cover with footage later", exact: true }).waitFor();
      const undone = narrationRow((await fixture.saved()).document, 0);
      expect(undone.presenterShortlist).toContainEqual({ id: analysis.takes[2]!.takeId });
      expect(undone.presenterCuts).toEqual([peerLink]);
      expect(undone.primaryVisualSequence!.slots.some(slot => slot.kind === "content" && "payloadId" in slot.payload &&
        slot.payload.payloadId === linked)).toBe(false);
      expect(undone.primaryVisualSequence!.slots.some(slot => slot.kind === "content" && "payloadId" in slot.payload &&
        slot.payload.payloadId === peerLink?.coverPayloadId)).toBe(true);
      await secondFixed.getByRole("button", { name: "Undo", exact: true }).click();
      await second.getByRole("button", { name: "Cover with footage later", exact: true }).waitFor();
      await dock(owner).getByRole("button", { name: "Cover with footage later", exact: true }).waitFor();

      await dock(owner).getByRole("button", { name: "Cover with footage later", exact: true }).click();
      await fixed(owner).getByText(/Cover card added/u).waitFor();
      await owner.getByRole("button", { name: "Done", exact: true }).click();
      await owner.getByText("1 card to fill", { exact: true }).waitFor();
      await owner.getByRole("button", { name: "Show", exact: true }).click();
      await owner.getByText("Cover the jump cut", { exact: true }).first().waitFor();
      expect(await pageHasNoSideScroll(owner)).toBe(true);
    } finally { await Promise.all([owner.context().close(), editor.context().close(), viewer.context().close()]); }
  } finally { await fixture.stop(); }
});
