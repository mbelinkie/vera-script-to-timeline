import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page, type Locator } from "playwright";
import { expect, it } from "vitest";
import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
import { compileTimelineV2 } from "@vera/contracts/compiler-core-v2";
import type { CompilerDependenciesV2 } from "@vera/contracts/v2";
import type { CommentView } from "../../project-documents/src/comments.js";
import { accountFixture } from "./account-fixture.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
const wait = { timeout: 15_000 };
const panel = (page: Page) => page.locator("#comments-panel");
const saved = (page: Page) => expect.poll(() => page.locator("#save-status").innerText(), wait).toBe("Saved");
const url = (project: string) => "/authoring/projects/" + project + "/comments";
function operationKind(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("operation" in body)) return undefined;
  const operation = body.operation;
  return typeof operation === "object" && operation !== null && "kind" in operation &&
    typeof operation.kind === "string" ? operation.kind : undefined;
}
async function view(h: Fixture, project = h.projectId): Promise<CommentView> {
  const response = await h.request(url(project));
  expect(response.status).toBe(200);
  return await response.json() as CommentView;
}
async function actor(browser: Browser, h: Fixture, who: string, project = h.projectId) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
    url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(h.origin + "/?project=" + project);
  if (who === "outsider") {
    await expect.poll(() => page.locator("#account-access-ended").isVisible(), wait).toBe(true);
  } else {
    await expect.poll(() => page.locator(".collaboration-panel__sync").innerText(), wait).toBe("Synced");
    await saved(page);
    await expect.poll(() => page.locator("#open-comments").isVisible(), wait).toBe(true);
    await expect.poll(() => page.locator("[data-comment-context]").count(), wait).toBeGreaterThan(0);
  }
  return { page, errors };
}
async function selectWords(root: Locator, replace?: string, insertAt?: number) {
  await root.evaluate((element, { text, insertAt }) => {
    const active = document.activeElement as HTMLElement | null;
    active?.blur();
    if (element.matches("[contenteditable=true]")) (element as HTMLElement).focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    if (insertAt !== undefined) {
      // Match the existing live-authoring fixture: set an exact collapsed
      // caret and deliver native input in the same browser task.
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let offset = insertAt;
      let found = false;
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        if (offset <= node.length) { range.setStart(node, offset); range.collapse(true); found = true; break; }
        offset -= node.length;
      }
      if (!found) throw new Error("Insertion is outside the fixture row");
    }
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    if (text !== undefined && !document.execCommand("insertText", false, text)) throw new Error("Fixture insertion refused");
  }, { text: replace, insertAt });
}
async function post(page: Page, body: string, reply = false) {
  await panel(page).getByRole("textbox").fill(body);
  await panel(page).getByRole("button", { name: reply ? "Post reply" : "Post", exact: true }).click();
  await expect.poll(() => panel(page).locator(".comments-panel__messages").innerText(), wait).toContain(body);
}
async function openList(page: Page) {
  if (!await page.locator("#comments-sidebar").isVisible()) await page.locator("#open-comments").click();
  const back = panel(page).getByRole("button", { name: "Back to all comments" });
  if (await back.isVisible()) await back.click();
}

it("#786 Viewer posts, mentions and replies without changing the script; Editor restores exact identity and explicitly reattaches stale words", async () => {
  const h = await accountFixture();
  const browsers: Browser[] = [];
  try {
    // Project creation is revision zero, but the compiler contract requires a
    // positive saved revision. Persist a real fixture revision before joining.
    const seed = { ...h.document, title: "Synthetic comments compiler fixture" };
    const receipt = await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: seed,
    });
    expect(receipt.revision).toBe(1);
    for (let i = 0; i < 3; i++) browsers.push(await chromium.launch());
    const viewer = await actor(browsers[0]!, h, "viewer");
    const editor = await actor(browsers[1]!, h, "editor");
    const outsider = await actor(browsers[2]!, h, "outsider");
    expect(await outsider.page.locator("#open-comments").isVisible()).toBe(false);
    expect((await h.request(url(h.projectId), "outsider")).status).toBe(403);
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(before.revision).toBe(receipt.revision);
    const row = before.document.activeDraft.blocks[0]!;
    if (row.type !== "narration") throw new Error("Expected narration");
    const text = viewer.page.locator(".narration-text").first();
    expect(await viewer.page.locator("[data-narration-editor]").count()).toBe(0);
    await selectWords(text);
    const add = viewer.page.locator("[data-comment-selection]:visible");
    await expect.poll(() => add.count(), wait).toBe(1);
    await viewer.page.keyboard.press("Tab");
    expect(await add.evaluate(el => el === document.activeElement)).toBe(true);
    await viewer.page.keyboard.press("Enter");
    await expect.poll(() => panel(viewer.page).getByRole("textbox").isVisible(), wait).toBe(true);
    const mention = panel(viewer.page).getByRole("checkbox", { name: h.actors.editor!.principalId, exact: true });
    await expect.poll(() => mention.isVisible(), wait).toBe(true);
    await mention.check();
    await panel(viewer.page).getByRole("textbox").fill("Generated Viewer discussion");
    await viewer.page.locator("#close-comments").click();
    await viewer.page.locator("#open-comments").click();
    expect(await panel(viewer.page).getByRole("textbox").inputValue()).toBe("Generated Viewer discussion");
    await panel(viewer.page).getByRole("button", { name: "Post", exact: true }).click();
    await expect.poll(async () => (await view(h)).threads.length, wait).toBe(1);
    await expect.poll(() => panel(viewer.page).locator(".comments-panel__messages").innerText(), wait).toContain("Generated Viewer discussion");
    const thread = (await view(h)).threads[0]!;
    expect(thread.attachment.anchor).toEqual({ kind: "text", blockId: row.id, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens.at(-1)!.id });
    expect(thread.messages[0]).toMatchObject({ actorId: h.actors.viewer!.principalId, mentionActorIds: [h.actors.editor!.principalId] });
    expect(await panel(viewer.page).getByRole("button", { name: "Resolve", exact: true }).count()).toBe(0);
    await post(viewer.page, "Generated Viewer reply", true);
    await viewer.page.reload();
    await saved(viewer.page);
    await openList(viewer.page);
    await panel(viewer.page).locator('[data-comment-thread="' + thread.id + '"]').click();
    expect(await panel(viewer.page).locator(".comments-panel__messages").innerText()).toContain("Generated Viewer reply");
    const after = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(after.document).toEqual(before.document);
    expect(after.revision).toBe(before.revision);
    expect(projectPrimarySequenceV2(after.document)).toEqual(projectPrimarySequenceV2(before.document));
    const { dependencies } = JSON.parse(readFileSync(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { dependencies: CompilerDependenciesV2 };
    Object.assign(dependencies.document, { projectId: before.document.projectId, documentId: before.document.id,
      liveHeadSequence: before.document.liveHeadSequence, contentHash: before.document.liveContentHash, revision: before.revision });
    const compiled = compileTimelineV2(before.document, dependencies);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    expect(compileTimelineV2(after.document, dependencies)).toEqual(compiled);

    const narration = editor.page.locator("[data-narration-editor]").first();
    // C74-A's evidence hashes every original CRDT character. A whole-word
    // replacement deletes those characters; Yjs Undo recreates them with new
    // identities, which must remain stale. Insert inside the original word
    // instead, so Undo removes only the inserted character and actually
    // restores the exact captured endpoints and character digest.
    expect(row.text.length).toBeGreaterThan(1);
    const persistedRow = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!))
      .document.activeDraft.blocks.find(block => block.id === row.id);
    await selectWords(narration, "x", 1);
    await saved(editor.page);
    await expect.poll(persistedRow, wait).toMatchObject({ text: row.text.slice(0, 1) + "x" + row.text.slice(1) });
    await expect.poll(async () => (await view(h)).threads[0]?.attachment.status, wait).toBe("stale");
    await editor.page.locator("#undo").click();
    await saved(editor.page);
    await expect.poll(persistedRow, wait).toMatchObject({ text: row.text, tokens: row.tokens });
    await expect.poll(async () => (await view(h)).threads[0]?.attachment.status, wait).toBe("attached");
    expect((await view(h)).threads[0]!.attachment.anchor).toEqual(thread.attachment.anchor);
    await selectWords(narration, "first edit");
    await saved(editor.page);
    await expect.poll(persistedRow, wait).toMatchObject({ text: "first edit" });
    await expect.poll(async () => (await view(h)).threads[0]?.attachment.status, wait).toBe("stale");
    await selectWords(narration, "second edit");
    await saved(editor.page);
    await expect.poll(persistedRow, wait).toMatchObject({ text: "second edit" });
    expect((await view(h)).threads[0]!.attachment.status).toBe("stale");
    await openList(editor.page);
    await panel(editor.page).getByRole("button", { name: "Orphaned comments (1)" }).click();
    await panel(editor.page).locator('[data-comment-thread="' + thread.id + '"]').click();
    await panel(editor.page).getByRole("button", { name: "Reattach…" }).click();
    await selectWords(narration);
    await panel(editor.page).getByRole("button", { name: "Choose selected target" }).click();
    await expect.poll(() => panel(editor.page).getByRole("button", { name: "Attach discussion here" }).isEnabled(), wait).toBe(true);
    // Deliberately let the server commit before the browser receives its
    // receipt. The panel must not expose a conflicting next action yet.
    let releaseReceipt!: () => void;
    const heldReceipt = new Promise<void>(resolve => { releaseReceipt = resolve; });
    let reattachDispatched = false;
    let reattachResult: { status: number; body: string } | undefined;
    await editor.page.route(h.origin + url(h.projectId) + "/operations", async route => {
      if (operationKind(route.request().postDataJSON()) !== "reattach") {
        await route.continue(); return;
      }
      // route.fetch uses Playwright's API transport, not Chromium's network
      // stack. Forward the complete original headers (including account
      // cookie and same-origin metadata) to the real account gateway.
      reattachDispatched = true;
      const response = await route.fetch({ headers: await route.request().allHeaders() });
      reattachResult = { status: response.status(), body: await response.text() };
      await heldReceipt;
      await route.fulfill({ response });
    });
    try {
      await panel(editor.page).getByRole("button", { name: "Attach discussion here" }).click();
      // Prove dispatch and the real service result before polling storage;
      // a refused POST must report its response, not an attachment timeout.
      await expect.poll(async () => ({ dispatched: reattachDispatched, responded: reattachResult !== undefined,
        feedback: (await panel(editor.page).locator("[data-comments-action-slot]").allTextContents()).join(" ") }), wait)
        .toMatchObject({ dispatched: true, responded: true });
      expect(reattachResult?.status, reattachResult?.body).toBe(200);
      await expect.poll(async () => (await view(h)).threads[0]?.attachment.status, wait).toBe("attached");
      expect((await view(h)).threads[0]).toMatchObject({ id: thread.id, attachment: { quotedText: "second edit" } });
      expect(await panel(editor.page).getByRole("button", { name: "Resolve", exact: true }).count()).toBe(0);
    } finally {
      releaseReceipt();
      await editor.page.unrouteAll({ behavior: "wait" });
    }
    const transition = async (label: string, kind: string) => {
      const basis = (await view(h)).commentRevision;
      const [response] = await Promise.all([
        editor.page.waitForResponse(response => response.url() === h.origin + url(h.projectId) + "/operations" &&
          operationKind(response.request().postDataJSON()) === kind, wait),
        panel(editor.page).getByRole("button", { name: label, exact: true }).click(),
      ]);
      expect(response.status(), await response.text()).toBe(200);
      expect(response.request().postDataJSON()).toMatchObject({ expectedCommentRevision: basis, operation: { kind, threadId: thread.id } });
    };
    await transition("Resolve", "resolve");
    await expect.poll(async () => (await view(h)).threads[0]?.resolved, wait).toBe(true);
    await transition("Reopen", "reopen");
    await expect.poll(async () => (await view(h)).threads[0]?.resolved, wait).toBe(false);
    expect([...editor.errors, ...viewer.errors, ...outsider.errors]).toEqual([]);
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
    await h.stop();
  }
}, 120_000);

it("#786 block and card discussions navigate Sorting at both widths without discarding its trial", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    const projectId = randomUUID();
    const document = structuredClone(h.document);
    document.id = randomUUID();
    document.projectId = projectId;
    document.title = "Synthetic Sorting comments";
    const first = document.activeDraft.blocks[0]!;
    if (first.type !== "narration") throw new Error("Expected narration");
    const second = structuredClone(first);
    second.id = randomUUID(); second.orderKey = "row-2"; second.text = "world";
    second.tokens = [{ id: randomUUID(), value: "world", startOffset: 0, endOffset: 5 }];
    if (second.primaryVisualSequence) {
      second.primaryVisualSequence.id = randomUUID();
      second.primaryVisualSequence.slots = second.primaryVisualSequence.slots.map(slot => slot.kind !== "content"
        ? { ...slot, id: randomUUID() }
        : { ...slot, id: randomUUID(), payload: { ...slot.payload, payloadId: randomUUID() } });
    }
    first.orderKey = "row-1";
    document.activeDraft.blocks.push(second);
    await h.documents.createProject(h.actors.owner!, { projectId, title: document.title, clientRequestId: randomUUID(), document });
    await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
    browser = await chromium.launch();
    const { page, errors } = await actor(browser, h, "editor", projectId);
    const firstRow = page.locator('[data-row-id="' + first.id + '"]');
    const secondRow = page.locator('[data-row-id="' + second.id + '"]');
    await firstRow.hover();
    await firstRow.locator("[data-row-action-trigger]").click();
    await firstRow.getByRole("menuitem", { name: "Comment on row" }).click();
    await post(page, "Block discussion");
    await openList(page);
    const card = secondRow.locator(".visual-card").first();
    await card.hover();
    const trigger = card.locator("[data-visual-action-trigger]");
    if (await trigger.count()) await trigger.click();
    await card.locator("[data-comment-context]").click();
    await post(page, "Card discussion");
    const threads = (await view(h, projectId)).threads;
    const blockThread = threads.find(t => t.attachment.anchor.kind === "block")!;
    const cardThread = threads.find(t => t.attachment.anchor.kind === "card")!;
    expect(blockThread.attachment.anchor).toEqual({ kind: "block", blockId: first.id });
    expect(cardThread.attachment.anchor).toMatchObject({ kind: "card", blockId: second.id });
    await openList(page);
    await page.locator("#open-sorting").click();
    await page.getByRole("button", { name: "Move world up" }).click();
    const order = () => page.locator("[data-sorting-row-id]").evaluateAll(rows => rows.map(row => row.getAttribute("data-sorting-row-id")));
    await expect.poll(order, wait).toEqual([second.id, first.id]);
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: width === 1280 ? 800 : 768 });
      await openList(page);
      await panel(page).locator('[data-comment-thread="' + blockThread.id + '"]').click();
      expect(await panel(page).locator("[data-discussion-heading]").innerText()).toContain("Whole row");
      expect(await firstRow.getAttribute("class")).not.toContain("sorting-row--collapsed");
      expect(await secondRow.getAttribute("class")).toContain("sorting-row--collapsed");
      await openList(page);
      await panel(page).locator('[data-comment-thread="' + cardThread.id + '"]').click();
      expect(await panel(page).locator("[data-discussion-heading]").innerText()).toContain("Visual ·");
      expect(await secondRow.getAttribute("class")).not.toContain("sorting-row--collapsed");
      expect(await firstRow.getAttribute("class")).toContain("sorting-row--collapsed");
      expect(await order()).toEqual([second.id, first.id]);
    }
    expect((await h.documents.getDocument(projectId, h.actors.owner!)).document.activeDraft.blocks.map(block => block.id)).toEqual([first.id, second.id]);
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 120_000);
