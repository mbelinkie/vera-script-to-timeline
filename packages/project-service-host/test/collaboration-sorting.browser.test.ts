import { randomUUID } from "node:crypto";
import { chromium, type Browser, type Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
const TEXTS = ["Opening words", "Middle words", "Closing words"] as const;
const sync = (page: Page) => page.locator(".collaboration-panel__sync");
const saved = (page: Page) => expect.poll(() => page.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
const trialOrder = (page: Page) => page.locator("[data-sorting-row-id]").evaluateAll((rows) =>
  rows.map((row) => row.getAttribute("data-sorting-row-id")));
const draftOrder = (page: Page) => page.locator("#script-rows .script-row").evaluateAll((rows) =>
  rows.map((row) => row.getAttribute("data-row-id")));

function words(text: string) {
  return [...text.matchAll(/[^\s[\]]+/gu)].map((match) => ({
    id: randomUUID(), value: match[0], startOffset: match.index, endOffset: match.index + match[0].length,
  }));
}

/** A disposable script owned by the fixture owner and shared with its editor. */
async function seedProject(h: Fixture, title: string, extraTexts: readonly string[] = []) {
  const projectId = randomUUID();
  const document = structuredClone(h.document);
  document.projectId = projectId;
  document.id = randomUUID();
  document.title = title;
  const [first] = document.activeDraft.blocks;
  if (first?.type !== "narration") throw new Error("The account fixture has no narration row");
  const rows = [...TEXTS, ...extraTexts].map((text, index) => {
    const row = structuredClone(first);
    row.id = randomUUID();
    row.orderKey = `row-${index}`;
    row.text = text;
    row.tokens = words(text);
    if (row.primaryVisualSequence) {
      row.primaryVisualSequence.id = randomUUID();
      row.primaryVisualSequence.slots = row.primaryVisualSequence.slots.map((slot) => slot.kind !== "content"
        ? { ...slot, id: randomUUID() }
        : { ...slot, id: randomUUID(), payload: { ...slot.payload, payloadId: randomUUID() } });
    }
    return row;
  });
  document.activeDraft.blocks = rows;
  await h.documents.createProject(h.actors.owner!, { projectId, title, clientRequestId: randomUUID(), document });
  await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
  return { projectId, rowIds: rows.map((row) => row.id) as [string, string, string, ...string[]] };
}

async function actorPage(browser: Browser, h: Fixture, who: string, projectId: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin,
    httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${h.origin}/classic?project=${projectId}`);
  await expect.poll(() => sync(page).innerText(), { timeout: 15_000 }).toBe("Synced");
  await saved(page);
  await expect.poll(() => page.locator("#open-sorting").isEnabled(), { timeout: 15_000 }).toBe(true);
  return { page, errors };
}

/** Real keyboard-level insertion at the end of one narration row. */
async function appendText(page: Page, index: number, text: string) {
  await page.locator("[data-narration-editor]").nth(index).evaluate((root, added) => {
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) last = node;
    if (!last) throw new Error("The fixture row has no text");
    document.getSelection()!.setBaseAndExtent(last, last.length, last, last.length);
    if (!document.execCommand("insertText", false, added)) throw new Error("Chromium refused fixture insertion");
  }, text);
}

const savedBlocks = async (h: Fixture, projectId: string) =>
  (await h.documents.getDocument(projectId, h.actors.owner!)).document.activeDraft.blocks;

async function withActors(
  run: (h: Fixture, owner: Page, editor: Page, project: Awaited<ReturnType<typeof seedProject>>) => Promise<void>,
  title: string,
  extraTexts: readonly string[] = [],
) {
  const h = await accountFixture();
  let ownerBrowser: Browser | undefined;
  let editorBrowser: Browser | undefined;
  try {
    // Independent Chromium processes keep both real editing surfaces visible.
    ownerBrowser = await chromium.launch();
    editorBrowser = await chromium.launch();
    const project = await seedProject(h, title, extraTexts);
    const owner = await actorPage(ownerBrowser, h, "owner", project.projectId);
    const editor = await actorPage(editorBrowser, h, "editor", project.projectId);
    await run(h, owner.page, editor.page, project);
    expect([...owner.errors, ...editor.errors]).toEqual([]);
  } finally {
    await Promise.all([ownerBrowser?.close(), editorBrowser?.close()]);
    await h.stop();
  }
}

it("#829 keeps a Sorting trial usable across an unrelated collaborator edit and accepts it with the peer's text", async () => {
  await withActors(async (h, owner, editor, { projectId, rowIds: [first, middle, last] }) => {
    await owner.locator("#open-sorting").click();
    await owner.getByRole("button", { name: "Move Middle words up" }).click();
    await expect.poll(() => trialOrder(owner)).toEqual([middle, first, last]);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);

    // The peer edits a row the trial did not move, while the trial stays open.
    await appendText(editor, 2, " plus the peer's line");
    await expect.poll(async () => (await savedBlocks(h, projectId)).find((row) => row.id === last), { timeout: 15_000 })
      .toMatchObject({ text: "Closing words plus the peer's line" });

    // The trial follows the new saved head: it shows the peer's words and its own order.
    await expect.poll(() => owner.locator(`[data-sorting-row-id="${last}"]`).innerText(), { timeout: 15_000 })
      .toContain("plus the peer's line");
    expect(await trialOrder(owner)).toEqual([middle, first, last]);
    expect(await owner.locator("#sorting-view").isVisible()).toBe(true);
    expect(await owner.locator("#sorting-status").innerText()).not.toMatch(/saved script changed/iu);
    expect(await owner.locator("#sorting-conflict").isHidden()).toBe(true);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);
    expect(await owner.locator("#sorting-discard").isEnabled()).toBe(true);

    // A second peer edit, now on the row the trial moved, merges the same way.
    await appendText(editor, 1, " (peer touched it)");
    await expect.poll(() => owner.locator(`[data-sorting-row-id="${middle}"]`).innerText(), { timeout: 15_000 })
      .toContain("(peer touched it)");
    expect(await trialOrder(owner)).toEqual([middle, first, last]);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);

    // The trial remains editable after the rebase.
    await owner.getByRole("button", { name: "Move Closing words plus the peer's line up" }).click();
    await expect.poll(() => trialOrder(owner)).toEqual([middle, last, first]);
    await owner.getByRole("button", { name: "Undo trial action" }).click();
    await expect.poll(() => trialOrder(owner)).toEqual([middle, first, last]);

    await owner.locator("#sorting-accept").click();
    await expect.poll(async () => (await savedBlocks(h, projectId)).map((row) => row.id), { timeout: 15_000 })
      .toEqual([middle, first, last]);
    const blocks = await savedBlocks(h, projectId);
    expect(blocks.find((row) => row.id === last)).toMatchObject({ text: "Closing words plus the peer's line" });
    expect(blocks.find((row) => row.id === first)).toMatchObject({ text: "Opening words" });
    expect(blocks.find((row) => row.id === middle)).toMatchObject({ text: "Middle words (peer touched it)" });
    await expect.poll(() => owner.locator("#sorting-view").isVisible()).toBe(false);
    await expect.poll(() => draftOrder(owner)).toEqual([middle, first, last]);
    await expect.poll(() => draftOrder(editor), { timeout: 15_000 }).toEqual([middle, first, last]);
    await expect.poll(() => editor.locator("[data-narration-editor]").nth(2).innerText())
      .toBe("Closing words plus the peer's line");
  }, "Sorting survives a peer edit");
}, 120_000);

it("#974 retries a temporary Sorting rebase failure without another user action", async () => {
  await withActors(async (h, owner, editor, { projectId, rowIds: [first, middle, last] }) => {
    await owner.locator("#open-sorting").click();
    await owner.getByRole("button", { name: "Move Middle words up" }).click();
    await expect.poll(() => trialOrder(owner)).toEqual([middle, first, last]);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);

    let previews = 0;
    await owner.route("**/sorting-trial", async (route) => {
      const request = route.request().postDataJSON() as { action?: string } | null;
      if (request?.action === "preview" && ++previews === 1) {
        await route.fulfill({ status: 503, contentType: "application/json",
          body: '{"error":"saved_script_unavailable"}' });
      } else await route.continue();
    });
    await appendText(editor, 2, " plus peer");
    await expect.poll(async () => (await savedBlocks(h, projectId)).find((row) => row.id === last), { timeout: 15_000 })
      .toMatchObject({ text: "Closing words plus peer" });

    // No more input or head changes: the trial must retry the failed preview.
    await expect.poll(() => previews, { timeout: 15_000 }).toBe(2);
    await expect.poll(() => owner.locator(`[data-sorting-row-id="${last}"]`).innerText(), { timeout: 15_000 })
      .toContain("plus peer");
    expect(await trialOrder(owner)).toEqual([middle, first, last]);
    expect(await owner.locator("#sorting-conflict").isHidden()).toBe(true);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);

    await owner.locator("#sorting-accept").click();
    await expect.poll(async () => (await savedBlocks(h, projectId)).map((row) => row.id), { timeout: 15_000 })
      .toEqual([middle, first, last]);
    expect((await savedBlocks(h, projectId)).find((row) => row.id === last))
      .toMatchObject({ text: "Closing words plus peer" });
  }, "Sorting temporary preview failure");
}, 120_000);

it("#829 keeps the Sorting trial when a collaborator deletes a row the move depends on, and discards only on request", async () => {
  await withActors(async (h, owner, editor, { projectId, rowIds: [first, middle, last] }) => {
    await owner.locator("#open-sorting").click();
    await owner.getByRole("button", { name: "Move Middle words up" }).click();
    await expect.poll(() => trialOrder(owner)).toEqual([middle, first, last]);

    // The peer deletes the row the trial moved the middle row in front of.
    const row = editor.locator(`#script-rows .script-row[data-row-id="${first}"]`);
    await row.hover();
    await row.locator("[data-row-action-trigger]").click();
    editor.once("dialog", async (dialog) => await dialog.accept());
    await row.getByRole("menuitem", { name: "Delete row" }).click();
    await expect.poll(async () => (await savedBlocks(h, projectId)).map((item) => item.id), { timeout: 15_000 })
      .toEqual([middle, last]);

    await expect.poll(() => owner.locator("#sorting-conflict").innerText(), { timeout: 15_000 }).toMatch(/^Conflict:/u);
    // Nothing was thrown away: the trial still shows the order the user chose.
    expect(await owner.locator("#sorting-view").isVisible()).toBe(true);
    expect(await trialOrder(owner)).toEqual([middle, first, last]);
    expect(await owner.locator("#sorting-accept").isDisabled()).toBe(true);
    expect(await owner.locator("#sorting-discard").isEnabled()).toBe(true);
    // The conflicted trial must never write over the peer's deletion.
    expect((await savedBlocks(h, projectId)).map((item) => item.id)).toEqual([middle, last]);

    // Explicit discard returns to the saved script, which holds the peer's change.
    owner.once("dialog", async (dialog) => await dialog.accept());
    await owner.locator("#sorting-discard").click();
    await expect.poll(() => owner.locator("#sorting-view").isVisible()).toBe(false);
    await expect.poll(() => draftOrder(owner)).toEqual([middle, last]);
    expect((await savedBlocks(h, projectId)).map((item) => item.id)).toEqual([middle, last]);
  }, "Sorting conflict on a deleted row");
}, 120_000);

it.each([
  { ownerDirection: "up", peerDirection: "down" },
  { ownerDirection: "down", peerDirection: "up" },
])("#955 reports a persistent conflict for opposite moves ($ownerDirection vs $peerDirection)", async ({ ownerDirection, peerDirection }) => {
  await withActors(async (h, owner, editor, { projectId, rowIds: [first, middle, last] }) => {
    const orderFor = (direction: string) => direction === "up" ? [middle, first, last] : [first, last, middle];
    const trial = orderFor(ownerDirection);
    const peer = orderFor(peerDirection);
    await owner.locator("#open-sorting").click();
    await owner.getByRole("button", { name: `Move Middle words ${ownerDirection}` }).click();
    await expect.poll(() => trialOrder(owner)).toEqual(trial);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);

    // The peer sorts the same row to the other end and accepts it first.
    await editor.locator("#open-sorting").click();
    await editor.getByRole("button", { name: `Move Middle words ${peerDirection}` }).click();
    await expect.poll(() => trialOrder(editor)).toEqual(peer);
    await editor.locator("#sorting-accept").click();
    await expect.poll(async () => (await savedBlocks(h, projectId)).map((item) => item.id), { timeout: 15_000 })
      .toEqual(peer);

    await expect.poll(() => owner.locator("#sorting-conflict").innerText(), { timeout: 15_000 }).toMatch(/^Conflict:/u);
    expect(await owner.locator("#sorting-view").isVisible()).toBe(true);
    expect(await trialOrder(owner)).toEqual(trial);
    expect(await owner.locator("#sorting-conflict").innerText()).toContain("“Middle words”");
    expect(await owner.locator("#sorting-accept").isDisabled()).toBe(true);
    await expect.poll(() => owner.locator("#sorting-discard").isEnabled()).toBe(true);
    // A later peer save must not silently clear the unresolved move conflict.
    await expect.poll(() => draftOrder(editor)).toEqual(peer);
    await appendText(editor, peer.indexOf(last), " plus peer text");
    await expect.poll(async () => (await savedBlocks(h, projectId)).find((item) => item.id === last), { timeout: 15_000 })
      .toMatchObject({ text: "Closing words plus peer text" });
    await expect.poll(() => owner.evaluate<string>(`import('/app.js').then(app =>
      app.currentLiveAuthoring().read().document.activeDraft.blocks.find(row => row.id === ${JSON.stringify(last)}).text)`),
    { timeout: 15_000 }).toBe("Closing words plus peer text");
    await saved(owner);
    await expect.poll(() => owner.locator("#sorting-discard").isEnabled()).toBe(true);
    expect(await owner.locator("#sorting-conflict").isVisible()).toBe(true);
    expect(await trialOrder(owner)).toEqual(trial);
    expect(await owner.locator("#sorting-accept").isDisabled()).toBe(true);
    expect((await savedBlocks(h, projectId)).map((item) => item.id)).toEqual(peer);
    owner.once("dialog", async (dialog) => await dialog.accept());
    await owner.locator("#sorting-discard").click();
    await expect.poll(() => owner.locator("#sorting-view").isVisible()).toBe(false);
    await expect.poll(() => draftOrder(owner)).toEqual(peer);
    await expect.poll(() => owner.locator(`[data-row-id="${last}"] [data-narration-editor]`).innerText())
      .toBe("Closing words plus peer text");
    expect((await savedBlocks(h, projectId)).map((item) => item.id)).toEqual(peer);
  }, `Sorting conflict on the same row (${ownerDirection})`);
}, 120_000);

it("#955 rebases genuinely disjoint adjacent swaps and saves both orders", async () => {
  await withActors(async (h, owner, editor, { projectId, rowIds: [first, middle, last, extra] }) => {
    await owner.locator("#open-sorting").click();
    await owner.getByRole("button", { name: "Move Middle words up" }).click();
    await expect.poll(() => trialOrder(owner)).toEqual([middle, first, last, extra]);
    await editor.locator("#open-sorting").click();
    await editor.getByRole("button", { name: "Move Extra words up" }).click();
    await expect.poll(() => trialOrder(editor)).toEqual([first, middle, extra, last]);
    await editor.locator("#sorting-accept").click();
    await expect.poll(async () => (await savedBlocks(h, projectId)).map((item) => item.id), { timeout: 15_000 })
      .toEqual([first, middle, extra, last]);
    await expect.poll(() => trialOrder(owner), { timeout: 15_000 }).toEqual([middle, first, extra, last]);
    expect(await owner.locator("#sorting-conflict").isHidden()).toBe(true);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);
    await owner.locator("#sorting-accept").click();
    await expect.poll(async () => (await savedBlocks(h, projectId)).map((item) => item.id), { timeout: 15_000 })
      .toEqual([middle, first, extra, last]);
    await expect.poll(() => draftOrder(owner)).toEqual([middle, first, extra, last]);
    await expect.poll(() => draftOrder(editor)).toEqual([middle, first, extra, last]);
  }, "Sorting disjoint adjacent swaps", ["Extra words"]);
}, 120_000);

/** Select the complete generated row and invoke its actual selected-word join action. */
async function joinPreviousInTrial(page: Page, rowId: string, label: string) {
  await page.getByRole("button", { name: `Expand ${label}` }).click();
  const narration = page.locator(`[data-sorting-row-id="${rowId}"] [data-narration-editor]`);
  await narration.focus();
  await narration.evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const first = walker.nextNode() as Text | null;
    if (!first) throw new Error("Missing narration text");
    let last = first;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) last = node;
    document.getSelection()!.setBaseAndExtent(first, 0, last, last.length);
  });
  await page.getByRole("button", { name: "Join to previous row", exact: true }).click();
}

it("#955 refuses a join replay when a peer inserts a new adjacent destination", async () => {
  await withActors(async (h, owner, editor, { projectId, rowIds: [first, middle, last] }) => {
    await owner.locator("#open-sorting").click();
    await joinPreviousInTrial(owner, middle, "Middle words");
    await expect.poll(() => trialOrder(owner)).toEqual([first, last]);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);

    const gap = editor.locator(`[data-row-gap][data-after-row-id="${first}"][data-before-row-id="${middle}"]`);
    await gap.getByRole("button", { name: "Add row", exact: true }).click();
    await expect.poll(async () => (await savedBlocks(h, projectId)).length, { timeout: 15_000 }).toBe(4);
    const peer = await savedBlocks(h, projectId);
    const inserted = peer[1]!;
    expect(inserted.type).toBe("narration");
    expect(peer.map((row) => row.id)).toEqual([first, inserted.id, middle, last]);
    await expect.poll(() => owner.locator("#sorting-conflict").innerText(), { timeout: 15_000 })
      .toContain("The row this join targets has changed");
    expect(await trialOrder(owner)).toEqual([first, last]);
    expect(await owner.locator(`[data-sorting-row-id="${first}"]`).innerText()).toContain("Opening words Middle words");
    expect(await owner.locator("#sorting-accept").isDisabled()).toBe(true);
    await expect.poll(() => owner.locator("#sorting-discard").isEnabled()).toBe(true);
    expect(await savedBlocks(h, projectId)).toEqual(peer);

    owner.once("dialog", async (dialog) => await dialog.accept());
    await owner.locator("#sorting-discard").click();
    await expect.poll(() => draftOrder(owner)).toEqual([first, inserted.id, middle, last]);
    expect(await savedBlocks(h, projectId)).toEqual(peer);
  }, "Sorting pinned join refuses a new neighbour");
}, 120_000);

it("#955 pins a join against an earlier trial move and accepts after unrelated peer text", async () => {
  await withActors(async (h, owner, editor, { projectId, rowIds: [first, middle, last] }) => {
    await owner.locator("#open-sorting").click();
    await owner.getByRole("button", { name: "Move Middle words down" }).click();
    await expect.poll(() => trialOrder(owner)).toEqual([first, last, middle]);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);
    // The destination is now Closing words, not the original Opening words.
    await joinPreviousInTrial(owner, middle, "Middle words");
    await expect.poll(() => trialOrder(owner)).toEqual([first, last]);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);
    await appendText(editor, 0, " plus peer text");
    await expect.poll(async () => (await savedBlocks(h, projectId))[0], { timeout: 15_000 })
      .toMatchObject({ text: "Opening words plus peer text" });
    await expect.poll(() => owner.locator(`[data-sorting-row-id="${first}"]`).innerText(), { timeout: 15_000 })
      .toContain("plus peer text");
    expect(await owner.locator("#sorting-conflict").isHidden()).toBe(true);
    expect(await trialOrder(owner)).toEqual([first, last]);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);
    await owner.locator("#sorting-accept").click();
    await expect.poll(async () => (await savedBlocks(h, projectId)).map((row) => row.id), { timeout: 15_000 })
      .toEqual([first, last]);
    const blocks = await savedBlocks(h, projectId);
    expect(blocks[0]).toMatchObject({ text: "Opening words plus peer text" });
    expect(blocks[1]).toMatchObject({ text: "Closing words Middle words" });
    await expect.poll(() => draftOrder(editor), { timeout: 15_000 }).toEqual([first, last]);
  }, "Sorting pinned join after a trial move");
}, 120_000);

const sortingNarration = (page: Page, rowId: string) => page.locator(`[data-sorting-row-id="${rowId}"] [data-narration-editor]`);

async function startComposition(page: Page, rowId: string, label: string) {
  await page.getByRole("button", { name: `Expand ${label}` }).click();
  const editor = sortingNarration(page, rowId);
  await editor.evaluate((root) => {
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) last = node;
    document.getSelection()!.setBaseAndExtent(last!, last!.length, last!, last!.length);
  });
  const mounted = await editor.elementHandle();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
  await expect.poll(() => editor.innerText()).toMatch(/に$/u);
  return { cdp, mounted: mounted };
}

it("#955 keeps an IME composition alive when an unrelated peer edit is merged into a Sorting trial", async () => {
  await withActors(async (h, owner, editor, { projectId, rowIds: [first, middle, last] }) => {
    await owner.locator("#open-sorting").click();
    await owner.getByRole("button", { name: "Move Middle words up" }).click();
    await expect.poll(() => trialOrder(owner)).toEqual([middle, first, last]);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);
    const { cdp, mounted } = await startComposition(owner, last, "Closing words");

    await appendText(editor, 0, " plus the peer's line");
    await expect.poll(async () => (await savedBlocks(h, projectId))[0], { timeout: 15_000 })
      .toMatchObject({ text: "Opening words plus the peer's line" });
    await expect.poll(() => owner.locator("#sorting-status").innerText(), { timeout: 15_000 }).toMatch(/merged/iu);
    expect(await mounted.evaluate((node) => node.isConnected && document.activeElement === node)).toBe(true);
    expect(await sortingNarration(owner, last).innerText()).toMatch(/に$/u);

    await cdp.send("Input.insertText", { text: "日本" });
    // After the composition ends, the merged peer text and the trial order are shown.
    await expect.poll(() => owner.locator(`[data-sorting-row-id="${first}"]`).innerText(), { timeout: 15_000 })
      .toContain("plus the peer's line");
    expect(await trialOrder(owner)).toEqual([middle, first, last]);
    expect(await sortingNarration(owner, last).innerText()).toContain("日本");
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled(), { timeout: 15_000 }).toBe(true);
  }, "Sorting composition survives an unrelated peer");
}, 120_000);

it("#955 keeps an IME composition alive when a conflicting peer change is reported", async () => {
  await withActors(async (h, owner, editor, { projectId, rowIds: [first, middle, last] }) => {
    await owner.locator("#open-sorting").click();
    await owner.getByRole("button", { name: "Move Middle words up" }).click();
    await expect.poll(() => trialOrder(owner)).toEqual([middle, first, last]);
    const { cdp, mounted } = await startComposition(owner, last, "Closing words");

    const row = editor.locator(`#script-rows .script-row[data-row-id="${first}"]`);
    await row.hover();
    await row.locator("[data-row-action-trigger]").click();
    editor.once("dialog", async (dialog) => await dialog.accept());
    await row.getByRole("menuitem", { name: "Delete row" }).click();
    await expect.poll(async () => (await savedBlocks(h, projectId)).map((item) => item.id), { timeout: 15_000 })
      .toEqual([middle, last]);
    await expect.poll(() => owner.locator("#sorting-conflict").innerText(), { timeout: 15_000 }).toMatch(/^Conflict:/u);
    expect(await mounted.evaluate((node) => node.isConnected && document.activeElement === node)).toBe(true);
    expect(await sortingNarration(owner, last).innerText()).toMatch(/に$/u);
    await cdp.send("Input.insertText", { text: "日本" });
    expect(await sortingNarration(owner, last).innerText()).toContain("日本");
    await expect.poll(() => owner.locator("#discard-edit").isVisible()).toBe(true);
    expect(await trialOrder(owner)).toEqual([middle, first, last]);
    expect(await owner.locator("#sorting-accept").isDisabled()).toBe(true);

    // The peer's Undo resolves the conflict, but does not authorize losing the refused text.
    const refusedText = await sortingNarration(owner, last).innerText();
    expect(refusedText).toContain("日本");
    await expect.poll(() => editor.locator("#undo").isEnabled(), { timeout: 15_000 }).toBe(true);
    await editor.locator("#undo").click();
    await expect.poll(async () => (await savedBlocks(h, projectId)).map((item) => item.id), { timeout: 15_000 })
      .toEqual([first, middle, last]);
    await expect.poll(() => owner.locator("#sorting-conflict").isHidden(), { timeout: 15_000 }).toBe(true);
    expect(await mounted.evaluate((node) => node.isConnected)).toBe(true);
    expect(await sortingNarration(owner, last).innerText()).toBe(refusedText);
    expect(await owner.locator("#discard-edit").isVisible()).toBe(true);
    expect(await owner.locator("#sorting-accept").isDisabled()).toBe(true);

    // Only explicit discard may replace the refused draft with the saved script.
    await expect.poll(() => owner.locator("#sorting-discard").isEnabled()).toBe(true);
    owner.once("dialog", async (dialog) => await dialog.accept());
    await owner.locator("#discard-edit").click();
    await expect.poll(() => owner.locator("#sorting-view").isVisible()).toBe(false);
    await expect.poll(() => draftOrder(owner), { timeout: 15_000 }).toEqual([first, middle, last]);
    // The rows are drawn before the live script is ready, and only then get their editors.
    await expect.poll(() => owner.locator("#script-rows [data-narration-editor]").allInnerTexts(), { timeout: 15_000 })
      .toEqual([...TEXTS]);
    expect(await owner.locator("#discard-edit").isHidden()).toBe(true);
    await saved(owner);
    await expect.poll(() => owner.locator("#open-sorting").isEnabled(), { timeout: 15_000 }).toBe(true);
    expect((await savedBlocks(h, projectId)).map((item) => item.id)).toEqual([first, middle, last]);
    expect((await savedBlocks(h, projectId))[2]).toMatchObject({ text: "Closing words" });
  }, "Sorting composition survives a conflicting peer");
}, 120_000);

it("#955 merges a peer change that arrived while an Undo request was held, once the Undo is released", async () => {
  await withActors(async (h, owner, editor, { projectId, rowIds: [first, middle, last] }) => {
    await owner.locator("#open-sorting").click();
    await owner.getByRole("button", { name: "Move Middle words up" }).click();
    await expect.poll(() => trialOrder(owner)).toEqual([middle, first, last]);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled()).toBe(true);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let held = false;
    await owner.route("**/sorting-trial", async (route) => {
      if (held) { await route.continue(); return; }
      held = true;
      await gate;
      // The host refuses the held request because the saved head moved under it.
      await route.fulfill({ status: 409, contentType: "application/json",
        body: JSON.stringify({ error: "stale", diagnostics: [{ message: "The saved script changed." }] }) });
    });
    await owner.getByRole("button", { name: "Undo trial action" }).click();
    await expect.poll(() => held).toBe(true);
    await appendText(editor, 2, " plus the peer's line");
    await expect.poll(async () => (await savedBlocks(h, projectId)).find((row) => row.id === last), { timeout: 15_000 })
      .toMatchObject({ text: "Closing words plus the peer's line" });
    release();

    // No further click: the trial must settle on the new head with the peer's text.
    await expect.poll(() => owner.locator(`[data-sorting-row-id="${last}"]`).innerText(), { timeout: 20_000 })
      .toContain("plus the peer's line");
    expect(await trialOrder(owner)).toEqual([middle, first, last]);
    await expect.poll(() => owner.locator("#sorting-accept").isEnabled(), { timeout: 15_000 }).toBe(true);
  }, "Sorting held Undo releases");
}, 120_000);
