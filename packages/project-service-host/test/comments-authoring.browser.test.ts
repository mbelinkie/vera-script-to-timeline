import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page, type Locator, type Response } from "playwright";
import { expect, it } from "vitest";
import { deserializeCommentStateV2, projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
import { compileTimelineV2 } from "@vera/contracts/compiler-core-v2";
import type { CompilerDependenciesV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import type { CommentView } from "../../project-documents/src/comments.js";
import { accountFixture } from "./account-fixture.js";
import { ProjectCommentService } from "@vera/project-documents";

import { shareChromium, type ContextBrowser } from "./shared-chromium.js";

const launchShared = shareChromium();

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
async function actor(browser: ContextBrowser, h: Fixture, who: string, project = h.projectId) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
    url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(h.origin + "/classic?project=" + project);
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
async function selectTextRange(root: Locator, start: number, end: number) {
  await root.evaluate((element, bounds) => {
    const editable = element.matches("[contenteditable=true]") ? element : element.querySelector("[contenteditable=true]");
    const target = editable ?? element;
    if (editable) (editable as HTMLElement).focus();
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (node.length) nodes.push(node);
    }
    const point = (offset: number, endPoint: boolean): [Text, number] => {
      let cursor = 0;
      for (const node of nodes) {
        const next = cursor + node.length;
        if (endPoint ? offset <= next : offset < next) return [node, offset - cursor];
        cursor = next;
      }
      if (offset === cursor && nodes.length) return [nodes.at(-1)!, nodes.at(-1)!.length];
      throw new Error("Selected text range is outside the rendered row");
    };
    if (bounds.start < 0 || bounds.end <= bounds.start) throw new Error("Invalid selected text range");
    const [startNode, startOffset] = point(bounds.start, false);
    const [endNode, endOffset] = point(bounds.end, true);
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }, { start, end });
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

// The body is only fetched on failure: Chromium drops it once the page navigates.
const expectOk = async (response: Response) => {
  const body = response.status() === 200 ? "" : await response.text().catch(() => "<body unavailable>");
  expect(response.status(), body).toBe(200);
};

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
    const viewerRow = viewer.page.locator('[data-row-id="' + row.id + '"]');
    const highlighted = viewerRow.locator(".narration-text");
    // The marker signals that the persisted highlight has been painted; the
    // actual click must hit the highlighted words, not the marker or list.
    await viewerRow.getByRole("button", { name: /^Discussion: /u }).waitFor(wait);
    expect(await viewer.page.locator("#comments-sidebar").isVisible()).toBe(false);
    expect(await highlighted.evaluate(el => (el as HTMLElement).isContentEditable)).toBe(false);
    await highlighted.scrollIntoViewIfNeeded();
    const hit = await highlighted.evaluate(el => {
      const range = [...(CSS.highlights.get("vera-comments") ?? [])]
        .find(item => el.contains(item.startContainer) && el.contains(item.endContainer));
      if (!(range instanceof Range)) throw new Error("Expected persisted Viewer highlight");
      const rect = [...range.getClientRects()].find(r => r.width > 0 && r.height > 0);
      if (!rect) throw new Error("Expected visible Viewer highlight geometry");
      const bounds = el.getBoundingClientRect();
      return { quote: range.toString(), x: rect.left + rect.width / 2 - bounds.left,
        y: rect.top + rect.height / 2 - bounds.top };
    });
    expect(hit.quote).toBe(row.text);
    await highlighted.click({ position: { x: hit.x, y: hit.y } });
    await expect.poll(() => viewer.page.locator("#comments-sidebar").isVisible(), wait).toBe(true);
    await expect.poll(() => panel(viewer.page).locator(".comments-panel__messages").innerText(), wait)
      .toContain("Generated Viewer reply");
    const reopened = await panel(viewer.page).locator(".comments-panel__messages").innerText();
    expect(reopened).toContain("Generated Viewer discussion");
    expect(reopened).toContain("Mentions: " + h.actors.editor!.principalId);
    expect(reopened).toContain("Generated Viewer reply");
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
    const marker = editor.page.getByRole("button", { name: /^Discussion: /u }).first();
    await marker.waitFor();
    await narration.scrollIntoViewIfNeeded();
    const word = await narration.evaluate(el => {
      const range = [...CSS.highlights.get("vera-comments")!].find(range => el.contains(range.startContainer));
      if (!(range instanceof Range)) throw new Error("Expected a live comment highlight");
      const rect = range.getClientRects()[0]!;
      const editor = el.getBoundingClientRect();
      return { x: rect.left + rect.width / 2 - editor.left, y: rect.top + rect.height / 2 - editor.top };
    });
    await narration.click({ position: word });
    expect(await narration.evaluate(el => ({
      editorFocused: el === document.activeElement,
      caretCollapsed: document.getSelection()?.isCollapsed,
    }))).toEqual({ editorFocused: true, caretCollapsed: true });
    expect(await editor.page.locator("#comments-sidebar").isVisible()).toBe(false);
    await marker.click();
    await expect.poll(() => panel(editor.page).locator(".comments-panel__messages").innerText(), wait)
      .toContain("Generated Viewer discussion");
    await openList(editor.page);
    await editor.page.locator("#close-comments").click();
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
    await panel(editor.page).locator("[data-comments-action-slot]").getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.poll(() => panel(editor.page).getByRole("button", { name: "Resolve", exact: true }).isVisible(), wait).toBe(true);
    await panel(editor.page).getByRole("button", { name: "Reattach…" }).click();
    await selectWords(narration);
    await panel(editor.page).getByRole("button", { name: "Choose selected target" }).click();
    await expect.poll(() => panel(editor.page).getByRole("button", { name: "Attach discussion here" }).isEnabled(), wait).toBe(true);
    // Deliberately let the server commit before the browser receives its
    // receipt. The panel must not expose a conflicting next action yet.
    const operationPath = url(h.projectId) + "/operations";
    let releaseReads!: () => void;
    const readGate = new Promise<void>(resolve => { releaseReads = resolve; });
    let heldReads = 0;
    await editor.page.route(/\/comments(\?.*)?$/u, async route => {
      if (route.request().method() === "GET") {
        heldReads++;
        await readGate;
      }
      await route.continue();
    });
    const releaseReceipt = () => editor.page.evaluate(() => {
      window.dispatchEvent(new Event("test-release-comment-receipt"));
    });
    await editor.page.evaluate(path => {
      const nativeFetch = window.fetch.bind(window);
      let releaseReceipt!: () => void;
      const heldReceipt = new Promise<void>(resolve => { releaseReceipt = resolve; });
      // Chromium must send the actual authorized request. Hold only the
      // response returned to application code, not the network request.
      window.fetch = async (input, init) => {
        const response = await nativeFetch(input, init);
        if (input === path && init?.method === "POST") await heldReceipt;
        return response;
      };
      window.addEventListener("test-release-comment-receipt", () => {
        window.fetch = nativeFetch;
        releaseReceipt();
      }, { once: true });
    }, operationPath);
    try {
      const [response] = await Promise.all([
        editor.page.waitForResponse(response => response.url() === h.origin + operationPath &&
          operationKind(response.request().postDataJSON()) === "reattach", wait),
        panel(editor.page).getByRole("button", { name: "Attach discussion here" }).click(),
      ]);
      // Report the real gateway response before checking the committed state.
      await expectOk(response);
      await expect.poll(async () => (await view(h)).threads[0]?.attachment.status, wait).toBe("attached");
      expect((await view(h)).threads[0]).toMatchObject({ id: thread.id, attachment: { quotedText: "second edit" } });
      expect(await panel(editor.page).getByRole("button", { name: "Resolve", exact: true }).count()).toBe(0);
      // F5/F8: receipt consumed, but every follow-up comments read is held.
      const acceptedRevision = (await view(h)).commentRevision;
      const readsBeforeReceipt = heldReads;
      await releaseReceipt();
      await expect.poll(() => heldReads, wait).toBeGreaterThan(readsBeforeReceipt);
      await expect.poll(() => panel(editor.page).locator("[data-comments-action-slot]").innerText(), wait)
        .toContain("Refreshing comments");
      expect(await panel(editor.page).getByRole("button", { name: "Attach discussion here" }).count()).toBe(0);
      expect(await panel(editor.page).getByRole("button", { name: "Resolve", exact: true }).count()).toBe(0);
      expect((await view(h)).commentRevision).toBe(acceptedRevision);
    } finally {
      try { await releaseReceipt(); }
      finally {
        releaseReads();
        await editor.page.unrouteAll({ behavior: "wait" });
      }
    }
    await panel(editor.page).getByRole("button", { name: "Resolve", exact: true }).waitFor({ state: "visible", timeout: wait.timeout });
    const transition = async (label: string, kind: string) => {
      const basis = (await view(h)).commentRevision;
      const [response] = await Promise.all([
        editor.page.waitForResponse(response => response.url() === h.origin + url(h.projectId) + "/operations" &&
          operationKind(response.request().postDataJSON()) === kind, wait),
        panel(editor.page).getByRole("button", { name: label, exact: true }).click(),
      ]);
      await expectOk(response);
      expect(response.request().postDataJSON()).toMatchObject({ expectedCommentRevision: basis, operation: { kind, threadId: thread.id } });
    };
    await transition("Resolve", "resolve");
    await expect.poll(async () => (await view(h)).threads[0]?.resolved, wait).toBe(true);
    await transition("Reopen", "reopen");
    await expect.poll(async () => (await view(h)).threads[0]?.resolved, wait).toBe(false);
    await viewer.page.reload();
    await saved(viewer.page);
    await openList(viewer.page);
    await panel(viewer.page).locator('[data-comment-thread="' + thread.id + '"]').click();
    const history = panel(viewer.page).locator("details").filter({ hasText: "Thread history" });
    await history.locator("summary").click({ timeout: wait.timeout });
    expect(await history.getByRole("listitem").allTextContents()).toEqual([
      "Posted by " + h.actors.viewer!.principalId,
      "Replied by " + h.actors.viewer!.principalId,
      "Reattached by " + h.actors.editor!.principalId,
      "Resolved by " + h.actors.editor!.principalId,
      "Reopened by " + h.actors.editor!.principalId,
    ]);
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
      await expect.poll(() => panel(page).locator("[data-discussion-heading]").innerText(), wait)
        .toBe("Whole row · “hello”");
      expect(await firstRow.getAttribute("class")).not.toContain("sorting-row--collapsed");
      expect(await secondRow.getAttribute("class")).toContain("sorting-row--collapsed");
      await targetInViewport(firstRow);
      expect(await order()).toEqual([second.id, first.id]);
      expect(await page.locator("#sorting-undo").isEnabled()).toBe(true);
      await openList(page);
      await panel(page).locator('[data-comment-thread="' + cardThread.id + '"]').click();
      await expect.poll(() => panel(page).locator("[data-discussion-heading]").innerText(), wait)
        .toBe("Visual · Footage: Footage");
      expect(await secondRow.getAttribute("class")).not.toContain("sorting-row--collapsed");
      expect(await firstRow.getAttribute("class")).toContain("sorting-row--collapsed");
      await targetInViewport(card);
      expect(await order()).toEqual([second.id, first.id]);
      expect(await page.locator("#sorting-undo").isEnabled()).toBe(true);
    }
    expect((await h.documents.getDocument(projectId, h.actors.owner!)).document.activeDraft.blocks.map(block => block.id)).toEqual([first.id, second.id]);
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 120_000);

const REVIEW_ROWS = 10;
const reviewWords = (text: string) => [...text.matchAll(/[^\s[\]]+/gu)].map(match => ({
  id: randomUUID(), value: match[0], startOffset: match.index, endOffset: match.index + match[0].length,
}));
/** A ten-row project (long enough to scroll) shared by test collaborators. */
async function reviewProject(h: Fixture, sectionId?: string) {
  const projectId = randomUUID();
  const document = structuredClone(h.document);
  document.id = randomUUID(); document.projectId = projectId; document.title = "Synthetic review-round comments";
  const [seed] = document.activeDraft.blocks;
  if (seed?.type !== "narration") throw new Error("Expected narration");
  const blocks = Array.from({ length: REVIEW_ROWS }, (_, index) => {
    const row = structuredClone(seed);
    row.id = randomUUID(); row.orderKey = "row-" + String(index + 1).padStart(2, "0");
    row.text = "Row " + (index + 1) + " words"; row.tokens = reviewWords(row.text);
    if (row.primaryVisualSequence) {
      row.primaryVisualSequence.id = randomUUID();
      row.primaryVisualSequence.slots = row.primaryVisualSequence.slots.map(slot => slot.kind !== "content"
        ? { ...slot, id: randomUUID() }
        : { ...slot, id: randomUUID(), payload: { ...slot.payload, payloadId: randomUUID() } });
    }
    return row;
  });
  document.activeDraft.blocks = blocks;
  if (sectionId) document.activeDraft.blocks.splice(7, 0, { type: "section", id: sectionId,
    title: "Second act", orderKey: "row-07a", version: 1 });
  await h.documents.createProject(h.actors.owner!, { projectId, title: document.title, clientRequestId: randomUUID(), document });
  await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
  await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.viewer!.principalId, "viewer");
  return { projectId, ids: blocks.map(block => block.id) };
}
type Review = (h: Fixture, project: Awaited<ReturnType<typeof reviewProject>>, open: (who: string) => ReturnType<typeof actor>) => Promise<void>;
async function withReview(run: Review, launch: () => Promise<ContextBrowser> = () => chromium.launch()) {
  const h = await accountFixture();
  const browsers: ContextBrowser[] = [];
  try {
    const project = await reviewProject(h);
    await run(h, project, async who => {
      const browser = await launch(); browsers.push(browser);
      return actor(browser, h, who, project.projectId);
    });
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
    await h.stop();
  }
}
const withSharedReview = (run: Review) => withReview(run, launchShared);
const rowOf = (page: Page, id: string) => page.locator('[data-row-id="' + id + '"]');
async function commentOnRow(page: Page, id: string, body: string) {
  const row = rowOf(page, id);
  await row.hover();
  await row.locator("[data-row-action-trigger]").click();
  await row.getByRole("menuitem", { name: "Comment on row" }).click();
  await post(page, body);
}
async function commentOnCard(page: Page, id: string) {
  const card = rowOf(page, id).locator(".visual-card").first();
  await card.scrollIntoViewIfNeeded();
  await card.hover();
  const trigger = card.locator("[data-visual-action-trigger]");
  if (await trigger.count()) await trigger.click();
  await card.locator("[data-comment-context]").click();
}
const sortOrder = (page: Page) => page.locator("[data-sorting-row-id]").evaluateAll(rows => rows.map(row => row.getAttribute("data-sorting-row-id")));

it("#1118 Stash Undo reattaches row and card discussions for a reloaded collaborator", async () => {
  const h = await accountFixture();
  const browsers: Browser[] = [];
  try {
    const projectId = randomUUID(), rowId = randomUUID(), payloadId = randomUUID();
    const document = structuredClone(h.document);
    document.id = randomUUID(); document.projectId = projectId; document.title = "Synthetic Stash Undo comments";
    document.activeDraft.blocks[0]!.orderKey = "a";
    document.activeDraft.blocks.push({ type: "visual_only", id: rowId, version: 1, orderKey: "b",
      payload: { kind: "visual", payloadId, pictureKind: "wall_of_text",
        source: { kind: "wall_of_text", text: "Synthetic wall copy" }, audioPolicy: "mute" },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } });
    await h.documents.createProject(h.actors.owner!, { projectId, title: document.title, clientRequestId: randomUUID(), document });
    await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
    await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.viewer!.principalId, "viewer");
    browsers.push(await chromium.launch(), await chromium.launch());
    const editor = await actor(browsers[0]!, h, "editor", projectId);
    const viewer = await actor(browsers[1]!, h, "viewer", projectId);
    const { page } = editor;
    const row = rowOf(page, rowId);
    await commentOnRow(page, rowId, "Wall row discussion");
    await openList(page);
    await row.locator(`[data-payload-id="${payloadId}"] [data-comment-context]`).click();
    await post(page, "Wall card discussion");
    const before = (await view(h, projectId)).threads;
    expect(before.map(t => t.attachment.anchor)).toEqual([
      { kind: "block", blockId: rowId }, { kind: "card", blockId: rowId, cardId: payloadId },
    ]);
    const statuses = async () => (await view(h, projectId)).threads.map(t => t.attachment.status);
    expect(await statuses()).toEqual(["attached", "attached"]);
    await page.locator("#close-comments").click();
    await row.hover();
    await row.locator("[data-row-action-trigger]").click();
    await row.getByRole("menuitem", { name: "Stash row" }).click();
    await expect.poll(() => row.count(), wait).toBe(0);
    await saved(page);
    await expect.poll(statuses, wait).toEqual(["stale", "stale"]);
    const stashed = await h.documents.getDocument(projectId, h.actors.owner!);
    await expect.poll(() => page.locator("#undo").getAttribute("aria-label"), wait).toBe("Undo Stash row");
    const undoRequest = page.waitForRequest(request => {
      if (request.method() !== "POST" || !request.url().endsWith("/document/extras-operations")) return false;
      const body: unknown = JSON.parse(request.postData() ?? "{}");
      if (typeof body !== "object" || body === null || !("operation" in body)) return false;
      const operation = body.operation;
      return typeof operation === "object" && operation !== null &&
        "kind" in operation && operation.kind === "extras_history";
    });
    await page.locator("#undo").click();
    const undoBody: unknown = JSON.parse((await undoRequest).postData() ?? "{}");
    expect(undoBody).toMatchObject({ operation: { kind: "extras_history", direction: "undo" } });
    await expect.poll(() => row.locator(`[data-payload-id="${payloadId}"]`).count(), wait).toBe(1);
    await saved(page);
    const restored = await h.documents.getDocument(projectId, h.actors.owner!);
    expect(restored.document.rowEditRevision).toBe((stashed.document.rowEditRevision ?? 0) + 1);
    await expect.poll(statuses, wait).toEqual(["attached", "attached"]);
    expect((await view(h, projectId)).threads).toEqual(before);
    await viewer.page.reload();
    await saved(viewer.page);
    await openList(viewer.page);
    await expect.poll(() => panel(viewer.page).getByRole("heading", { name: "Active (2)", exact: true }).isVisible(), wait).toBe(true);
    expect(await panel(viewer.page).locator('[data-comment-group="orphaned"]').count()).toBe(0);
    for (const thread of before) {
      await panel(viewer.page).locator(`[data-comment-thread="${thread.id}"]`).click();
      await expect.poll(() => panel(viewer.page).locator(".comments-panel__messages").innerText(), wait).toContain(thread.messages[0]!.body);
      await openList(viewer.page);
    }
    expect([...editor.errors, ...viewer.errors]).toEqual([]);
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
    await h.stop();
  }
}, 120_000);

it("#1279 restores the original word discussion through Stash, not Undo or a new copy", async () => {
  const h = await accountFixture();
  const browsers: Browser[] = [];
  try {
    browsers.push(await chromium.launch(), await chromium.launch());
    const editor = await actor(browsers[0]!, h, "editor");
    const viewer = await actor(browsers[1]!, h, "viewer");
    const { page } = editor;
    const read = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const before = await read();
    const original = before.document.activeDraft.blocks[0]!;
    if (original.type !== "narration" || original.tokens.length !== 1) throw new Error("Expected single fixture word");
    const row = rowOf(page, original.id);
    await selectWords(rowOf(viewer.page, original.id).locator(".narration-text"));
    await viewer.page.locator("[data-comment-selection]:visible").click();
    await post(viewer.page, "Return this exact word discussion");
    const thread = (await view(h)).threads[0]!;
    expect(thread.attachment).toMatchObject({ status: "attached", quotedText: original.text, anchor: {
      kind: "text", blockId: original.id, startTokenId: original.tokens[0]!.id, endTokenId: original.tokens[0]!.id,
    } });
    const status = async () => (await view(h)).threads[0]?.attachment.status;
    const extras = (kind: string) => page.waitForRequest(request =>
      request.method() === "POST" && request.url().endsWith("/document/extras-operations") &&
      operationKind(JSON.parse(request.postData() ?? "{}")) === kind);
    await row.hover();
    await row.locator("[data-row-action-trigger]").click();
    const parkRequest = extras("stash_rows");
    await row.getByRole("menuitem", { name: "Stash row" }).click();
    expect((await parkRequest).postDataJSON()).toMatchObject({ operation: { rowIds: [original.id] } });
    await expect.poll(() => row.count(), wait).toBe(0);
    await saved(page);
    await expect.poll(status, wait).toBe("stale");
    const parked = await read();
    expect(parked.revision).toBeGreaterThan(before.revision);
    expect(parked.document.stash?.flatMap(bundle => bundle.rows).find(item => item.id === original.id))
      .toMatchObject({ id: original.id, tokens: original.tokens });
    expect((await view(h)).threads[0]).toMatchObject({ id: thread.id, attachment: {
      anchor: thread.attachment.anchor, quotedText: thread.attachment.quotedText,
    } });
    if (!await page.locator("#stash-panel").isVisible()) await page.locator("#open-stash").click();
    const entry = page.locator(`#stash-panel [data-stash-row-id="${original.id}"]`);
    const chooser = page.locator("#stash-saved-destination");
    await entry.getByRole("button", { name: /^Duplicate as new/u }).click();
    await chooser.selectOption("0");
    const copyRequest = extras("duplicate_stash_rows");
    await page.getByRole("button", { name: "Duplicate as new", exact: true }).click();
    expect((await copyRequest).postDataJSON()).toMatchObject({ operation: { rowIds: [original.id] } });
    await saved(page);
    await expect.poll(async () => (await read()).document.activeDraft.blocks.length, wait).toBe(1);
    const copied = await read();
    const copy = copied.document.activeDraft.blocks[0]!;
    if (copy.type !== "narration") throw new Error("Expected copied narration");
    expect(copy.id).not.toBe(original.id);
    expect(copy.text).toBe(original.text);
    expect(copy.tokens.map(token => token.id)).not.toContain(original.tokens[0]!.id);
    expect(await status()).toBe("stale");
    // Even the identical new occurrence is not the commented word. Edit it,
    // then return the untouched saved original through the actual Restore UI.
    if (await page.locator("#stash-panel").isVisible()) await page.locator("#open-stash").click();
    await selectWords(rowOf(page, copy.id).locator("[data-narration-editor]"), "edited copy");
    await saved(page);
    await expect.poll(async () => (await read()).document.activeDraft.blocks[0], wait)
      .toMatchObject({ id: copy.id, text: "edited copy" });
    expect(await status()).toBe("stale");
    if (!await page.locator("#stash-panel").isVisible()) await page.locator("#open-stash").click();
    await entry.getByRole("button", { name: /^Restore/u }).click();
    await chooser.selectOption("0");
    const restoreRequest = extras("restore_stash_rows");
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    expect((await restoreRequest).postDataJSON()).toMatchObject({ operation: { rowIds: [original.id] } });
    await row.waitFor(wait);
    await saved(page);
    await expect.poll(status, wait).toBe("attached");
    const returned = await read();
    expect(returned.revision).toBeGreaterThan(copied.revision);
    expect(returned.document.activeDraft.blocks.find(item => item.id === original.id))
      .toMatchObject({ text: original.text, tokens: original.tokens });
    expect(returned.document.stash?.flatMap(bundle => bundle.rows).some(item => item.id === original.id) ?? false).toBe(false);
    expect((await view(h)).threads).toEqual([thread]);
    await viewer.page.reload();
    await saved(viewer.page);
    await openList(viewer.page);
    await expect.poll(() => panel(viewer.page).getByRole("heading", { name: "Active (1)", exact: true }).isVisible(), wait).toBe(true);
    await panel(viewer.page).locator(`[data-comment-thread="${thread.id}"]`).click();
    await expect.poll(() => panel(viewer.page).locator(".comments-panel__messages").innerText(), wait)
      .toContain("Return this exact word discussion");
    expect([...editor.errors, ...viewer.errors]).toEqual([]);
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
    await h.stop();
  }
}, 120_000);

it.each(["direct", "inline", "sorting"] as const)("#1279 reattaches a live word comment from compact Stash (%s)", async (path) => {
  const h = await accountFixture();
  const browsers: Browser[] = [];
  try {
    const projectId = randomUUID();
    const document = structuredClone(h.document);
    document.id = randomUUID(); document.projectId = projectId; document.title = "Synthetic compact Stash comment";
    const original = document.activeDraft.blocks[0]!;
    if (original.type !== "narration") throw new Error("Expected narration");
    if (!original.primaryVisualSequence) throw new Error("Expected the default camera sequence");
    original.version = 1;
    delete original.plainDirection;
    original.primaryVisualSequence.version = 1;
    original.primaryVisualSequence.slots = [{
      id: randomUUID(), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
    }];
    original.text = "hello blue world";
    original.tokens = [
      { id: randomUUID(), value: "hello", startOffset: 0, endOffset: 5 },
      { id: randomUUID(), value: "blue", startOffset: 6, endOffset: 10 },
      { id: randomUUID(), value: "world", startOffset: 11, endOffset: 16 },
    ];
    await h.documents.createProject(h.actors.owner!, { projectId, title: document.title,
      clientRequestId: randomUUID(), document });
    await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
    await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.viewer!.principalId, "viewer");
    browsers.push(await chromium.launch(), await chromium.launch());
    const editor = await actor(browsers[0]!, h, "editor", projectId);
    const viewer = await actor(browsers[1]!, h, "viewer", projectId);
    const { page } = editor;
    const read = () => h.documents.getDocument(projectId, h.actors.owner!);
    const persisted = async () => {
      const result = await h.db.query<{ state_json: string }>(
        "SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [projectId]);
      expect(result.rows).toHaveLength(1);
      return deserializeCommentStateV2(result.rows[0]!.state_json);
    };
    const stashRows = (model: Awaited<ReturnType<typeof read>>) => model.document.stash?.flatMap(bundle => bundle.rows) ?? [];
    const status = async () => (await view(h, projectId)).threads[0]?.attachment.status;
    const extras = (kind: string) => page.waitForRequest(request =>
      request.method() === "POST" && request.url().endsWith("/document/extras-operations") &&
      operationKind(request.postDataJSON()) === kind);
    const before = await read();
    await selectTextRange(rowOf(viewer.page, original.id).locator(".narration-text"), 6, 10);
    await viewer.page.locator("[data-comment-selection]:visible").click();
    await post(viewer.page, "Return this exact word discussion");
    const thread = (await view(h, projectId)).threads[0]!;
    expect(thread.attachment).toMatchObject({ status: "attached", quotedText: "blue", anchor: {
      kind: "text", blockId: original.id, startTokenId: original.tokens[1]!.id, endTokenId: original.tokens[1]!.id,
    } });

    const row = rowOf(page, original.id);
    await selectTextRange(row.locator("[data-narration-editor]"), 6, 10);
    const cutRequest = page.waitForRequest(request => request.method() === "POST" &&
      request.url().endsWith("/authoring/command") &&
      (request.postDataJSON() as { command?: { kind?: string } }).command?.kind === "stash_selected_words");
    expect(await page.getByRole("button", { name: "Stash words", exact: true }).isVisible()).toBe(true);
    await page.getByRole("button", { name: "Stash words", exact: true }).click();
    expect((await cutRequest).postDataJSON()).toMatchObject({ command: {
      kind: "stash_selected_words", rowId: original.id,
      words: { startTokenId: original.tokens[1]!.id, endTokenId: original.tokens[1]!.id },
    } });
    await saved(page);
    await expect.poll(status, wait).toBe("stale");
    const parked = await read();
    expect(parked.revision).toBeGreaterThan(before.revision);
    const noteEntry = parked.document.stashOutline?.find(entry => entry.kind === "note");
    if (!noteEntry) throw new Error("Expected compact note from the selected words");
    const originalNote = stashRows(parked).find(item => item.id === noteEntry.rowId);
    if (!originalNote || originalNote.type !== "narration") throw new Error("Expected the original narration note");
    expect(originalNote).toMatchObject({ id: noteEntry.rowId, type: "narration", text: "blue", plainDirection: true,
      tokens: [{ id: original.tokens[1]!.id, value: "blue" }] });
    expect(parked.document.activeDraft.blocks.find(item => item.id === original.id)).toMatchObject({
      text: "hello world", tokens: [{ id: original.tokens[0]!.id }, { id: original.tokens[2]!.id }],
    });

    if (!await page.locator("#stash-panel").isVisible()) await page.locator("#open-stash").click();
    if (path !== "direct") {
      if (path === "sorting") {
        await page.locator("#open-sorting").click();
        if (!await page.locator("#stash-panel").isVisible()) await page.locator("#open-stash").click();
      }
      const entry = page.locator(`#stash-panel [data-stash-row-id="${noteEntry.rowId}"]`);
      if (path === "inline") {
        await entry.getByRole("button", { name: /Place note blue in script/u }).click();
        await page.locator("#stash-destination").selectOption("0");
        await page.getByRole("button", { name: "Insert note", exact: true }).click();
      } else {
        await entry.getByRole("button", { name: /^Place in script/u }).click();
        await page.locator("#stash-saved-destination").selectOption("0");
        await page.getByRole("button", { name: "Place in script", exact: true }).click();
        await expect.poll(() => page.locator("#sorting-accept").isEnabled(), wait).toBe(true);
        expect(await status()).toBe("stale");
        await page.locator("#sorting-accept").click();
      }
      await saved(page);
      const placedRow = async () => (await read()).document.activeDraft.blocks.find(item =>
        item.type === "narration" && (path === "inline" ? item.id === original.id : item.stashOrigin?.sourceNoteRowId === noteEntry.rowId));
      await expect.poll(placedRow, wait).toMatchObject({ text: path === "inline" ? "hello blue world" : "blue" });
      const placed = await placedRow();
      if (placed?.type !== "narration") throw new Error("Expected returned narration");
      const blue = placed.tokens.find(({ value }) => value === "blue")!;
      expect(blue.id).not.toBe(original.tokens[1]!.id);
      await viewer.page.reload();
      await saved(viewer.page);
      expect((await view(h, projectId)).threads[0]).toMatchObject({ id: thread.id,
        attachment: { status: "attached", quotedText: "blue", anchor: {
          kind: "text", blockId: placed.id, startTokenId: blue.id, endTokenId: blue.id,
        } } });
      await openList(viewer.page);
      await expect.poll(() => panel(viewer.page).getByRole("heading", { name: "Active (1)", exact: true }).isVisible(), wait).toBe(true);
      await panel(viewer.page).locator(`[data-comment-thread="${thread.id}"]`).click();
      await expect.poll(() => panel(viewer.page).locator(".comments-panel__messages").innerText(), wait)
        .toContain("Return this exact word discussion");
      expect([...editor.errors, ...viewer.errors]).toEqual([]);
      return;
    }
    // A different Stash item with identical text must not steal the thread.
    await page.locator("#stash-note").fill("blue");
    await page.locator("[data-stash-form]").getByRole("button", { name: "Add note", exact: true }).click();
    await saved(page);
    const withUnrelatedNote = await read();
    const unrelatedEntry = withUnrelatedNote.document.stashOutline?.find(entry =>
      entry.kind === "note" && entry.rowId !== noteEntry.rowId);
    if (!unrelatedEntry) throw new Error("Expected a second Stash note");
    const chooser = page.locator("#stash-saved-destination");
    const placeNote = async (noteRowId: string) => {
      if (!await page.locator("#stash-panel").isVisible()) await page.locator("#open-stash").click();
      const entry = page.locator(`#stash-panel [data-stash-row-id="${noteRowId}"]`);
      await entry.getByRole("button", { name: /^Place in script/u }).click();
      await chooser.selectOption("0");
      const request = extras("place_stash_rows");
      await page.getByRole("button", { name: "Place in script", exact: true }).click();
      expect((await request).postDataJSON()).toMatchObject({ operation: { rowIds: [noteRowId] } });
      await saved(page);
    };
    await placeNote(unrelatedEntry.rowId);
    if (await page.locator("#stash-panel").isVisible()) await page.locator("#open-stash").click();
    await expect.poll(status, wait).toBe("stale");
    const afterUnrelated = await read();
    const unrelatedCopy = afterUnrelated.document.activeDraft.blocks.find(item =>
      item.type === "narration" && item.stashOrigin?.sourceNoteRowId === unrelatedEntry.rowId);
    if (!unrelatedCopy || unrelatedCopy.type !== "narration") throw new Error("Expected unrelated note copy");
    expect(unrelatedCopy.text).toBe("blue");
    await selectWords(rowOf(page, unrelatedCopy.id).locator("[data-narration-editor]"), "edited unrelated copy");
    await saved(page);
    await expect.poll(status, wait).toBe("stale");

    await placeNote(noteEntry.rowId);
    if (await page.locator("#stash-panel").isVisible()) await page.locator("#open-stash").click();
    const returned = await read();
    const placed = returned.document.activeDraft.blocks.find(item =>
      item.type === "narration" && item.stashOrigin?.sourceNoteRowId === noteEntry.rowId);
    if (!placed || placed.type !== "narration") throw new Error("Expected original Stash note placement");
    expect(placed.id).not.toBe(originalNote.id);
    expect(placed.tokens[0]!.id).not.toBe(originalNote.tokens[0]!.id);
    await expect.poll(status, wait).toBe("attached");
    const returnedThread = (await view(h, projectId)).threads[0]!;
    expect(returnedThread).toMatchObject({ id: thread.id, resolved: thread.resolved, messages: thread.messages,
      attachment: { status: "attached", quotedText: "blue", anchor: {
        kind: "text", blockId: placed.id, startTokenId: placed.tokens[0]!.id, endTokenId: placed.tokens[0]!.id,
      }, tokens: [{ id: placed.tokens[0]!.id, value: "blue" }] } });
    expect(returnedThread.attachment).not.toHaveProperty("pendingStashReturnV1");
    expect(returnedThread.attachment).not.toHaveProperty("anchorCapture");
    const stored = await persisted();
    expect(stored.threads[0]!.attachment).toMatchObject({ status: "attached", anchor: returnedThread.attachment.anchor,
      anchorCapture: { anchor: returnedThread.attachment.anchor, liveText: { quote: "blue" } } });
    expect(stored.threads[0]!.attachment.pendingStashReturnV1).toBeUndefined();

    await viewer.page.reload();
    await saved(viewer.page);
    await openList(viewer.page);
    await expect.poll(() => panel(viewer.page).getByRole("heading", { name: "Active (1)", exact: true }).isVisible(), wait).toBe(true);
    await panel(viewer.page).locator(`[data-comment-thread="${thread.id}"]`).click();
    await expect.poll(() => panel(viewer.page).locator(".comments-panel__messages").innerText(), wait)
      .toContain("Return this exact word discussion");

    // Editing the returned copy invalidates the source proof; restoring the
    // same spelling cannot silently revive a changed occurrence.
    const placedEditor = rowOf(page, placed.id).locator("[data-narration-editor]");
    await selectWords(placedEditor, "edited returned copy");
    await saved(page);
    await expect.poll(status, wait).toBe("stale");
    await selectWords(placedEditor, "blue");
    await saved(page);
    await expect.poll(status, wait).toBe("stale");
    const editedState = await persisted();
    expect(editedState.threads[0]!.attachment.anchorCapture).toEqual(stored.threads[0]!.attachment.anchorCapture);
    expect(editedState.threads[0]!.attachment.pendingStashReturnV1).toBeUndefined();
    await viewer.page.reload();
    await saved(viewer.page);
    await openList(viewer.page);
    await expect.poll(() => panel(viewer.page).getByRole("button", { name: "Orphaned comments (1)" }).isVisible(), wait)
      .toBe(true);
    expect([...editor.errors, ...viewer.errors]).toEqual([]);
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
    await h.stop();
  }
}, 180_000);

it("#786 review: a second Comment on the same card reopens the active discussion; navigation clears the sticky app bar", async () => {
  await withSharedReview(async (h, { projectId, ids }, open) => {
    const { page, errors } = await open("editor");
    const target = ids[4]!;
    await commentOnCard(page, target);
    await post(page, "Card discussion");
    await openList(page);
    await commentOnCard(page, target);
    // The existing thread opens for reply; no second create composer starts.
    await expect.poll(() => panel(page).locator("[data-discussion-heading]").count(), wait).toBe(1);
    expect(await panel(page).locator("[data-discussion-heading]").innerText()).toMatch(/^Visual · .+/u);
    expect(await panel(page).getByRole("button", { name: "Post", exact: true }).count()).toBe(0);
    expect(await panel(page).getByRole("button", { name: "Post reply" }).count()).toBe(1);
    expect((await view(h, projectId)).threads.length).toBe(1);

    await commentOnRow(page, ids[4]!, "Row discussion");
    const rowThread = (await view(h, projectId)).threads.find(thread => thread.attachment.anchor.kind === "block")!;
    const cardThread = (await view(h, projectId)).threads.find(thread => thread.attachment.anchor.kind === "card")!;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(viewport);
      for (const [thread, locate] of [[cardThread, () => rowOf(page, target).locator(".visual-card").first()],
        [rowThread, () => rowOf(page, target)]] as const) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await openList(page);
        await panel(page).locator('[data-comment-thread="' + thread.id + '"]').click();
        await expect.poll(async () => {
          const box = await locate().evaluate(el => el.getBoundingClientRect().top);
          const bar = await page.locator(".app-bar").evaluate(el => el.getBoundingClientRect().bottom);
          return box >= bar - 1;
        }, wait).toBe(true);
        await expect.poll(() => page.evaluate(() => scrollY), wait).toBeGreaterThan(0);
        // The bar is sticky: it must still be on screen, so the target has to clear it.
        expect(await page.locator(".app-bar").evaluate(el => el.getBoundingClientRect().top)).toBe(0);
      }
      expect(await panel(page).locator("[data-discussion-heading]").innerText()).toBe("Whole row · “Row 5 words”");
    }
    expect(errors).toEqual([]);
  });
}, 180_000);

it("#1070 F1: a create accepted while Comments is closed returns to the discussion list", async () => {
  await withReview(async (h, { projectId, ids }, open) => {
    const { page, errors } = await open("editor");
    const row = rowOf(page, ids[0]!);
    await row.hover();
    await row.locator("[data-row-action-trigger]").click();
    await row.getByRole("menuitem", { name: "Comment on row" }).click();
    await panel(page).getByRole("textbox").fill("Posted while closed");
    const path = url(projectId) + "/operations";
    await page.evaluate(path => {
      const nativeFetch = window.fetch.bind(window);
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      window.fetch = async (input, init) => {
        const response = await nativeFetch(input, init);
        if (input === path && init?.method === "POST") await gate;
        return response;
      };
      window.addEventListener("test-release-create", () => {
        window.fetch = nativeFetch;
        release();
      }, { once: true });
    }, path);
    let releaseReads!: () => void;
    const readGate = new Promise<void>(resolve => { releaseReads = resolve; });
    let heldReads = 0;
    await page.route(/\/comments(\?.*)?$/u, async route => {
      if (route.request().method() !== "GET") return route.continue();
      heldReads++;
      await readGate;
      await route.continue();
    });
    try {
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url() === h.origin + path &&
          operationKind(response.request().postDataJSON()) === "create", wait),
        panel(page).getByRole("button", { name: "Post", exact: true }).click(),
      ]);
      await expectOk(response);
      await expect.poll(async () => (await view(h, projectId)).threads.length, wait).toBe(1);
      const thread = (await view(h, projectId)).threads[0]!;
      await page.locator("#close-comments").click();
      expect(await page.locator("#comments-sidebar").isHidden()).toBe(true);
      const before = heldReads;
      await page.evaluate(() => { window.dispatchEvent(new Event("test-release-create")); });
      await expect.poll(() => heldReads, wait).toBeGreaterThan(before);
      releaseReads();
      await expect.poll(() => row.getByRole("button", { name: "Row discussion", exact: true }).count(), wait).toBe(1);
      expect(await page.locator("#comments-sidebar").isHidden()).toBe(true);
      expect(await page.locator("#open-comments").evaluate(el => el === document.activeElement)).toBe(true);
      await page.locator("#open-comments").click();
      const item = panel(page).locator('[data-comment-thread="' + thread.id + '"]');
      await expect.poll(() => item.isVisible(), wait).toBe(true);
      expect(await panel(page).getByRole("textbox").count()).toBe(0);
      await item.click();
      expect(await panel(page).locator(".comments-panel__messages").innerText()).toContain("Posted while closed");
      expect((await view(h, projectId)).threads).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      try { await page.evaluate(() => { window.dispatchEvent(new Event("test-release-create")); }); }
      finally {
        releaseReads();
        await page.unrouteAll({ behavior: "wait" });
      }
    }
  });
}, 180_000);

it("#1070 F2: a peer card discussion requires explicit draft transfer and a separate reply", async () => {
  await withSharedReview(async (h, { projectId, ids }, open) => {
    const editor = await open("editor");
    const peer = await open("viewer");
    const page = editor.page;
    const target = ids[4]!;
    await commentOnCard(page, target);
    const body = "Retain this exact card draft";
    await panel(page).getByRole("textbox").fill(body);
    const mention = panel(page).getByRole("checkbox", { name: h.actors.viewer!.principalId, exact: true });
    await mention.check();
    await commentOnCard(peer.page, target);
    await post(peer.page, "Peer discussion");
    const card = rowOf(page, target).locator(".visual-card").first();
    await expect.poll(() => card.getByRole("button", { name: "1 comment", exact: true }).count(), wait).toBe(1);
    const thread = (await view(h, projectId)).threads[0]!;
    const requests: (string | undefined)[] = [];
    page.on("request", request => {
      if (request.url() === h.origin + url(projectId) + "/operations" && request.method() === "POST") {
        requests.push(operationKind(request.postDataJSON()));
      }
    });
    await panel(page).getByRole("button", { name: "Post", exact: true }).click();
    const move = panel(page).getByRole("button", { name: "Move draft to reply", exact: true });
    await expect.poll(() => move.isVisible(), wait).toBe(true);
    expect(await panel(page).getByRole("textbox").inputValue()).toBe(body);
    expect(await mention.isChecked()).toBe(true);
    expect(requests).toEqual([]);
    await move.click();
    await expect.poll(() => panel(page).locator(".comments-panel__messages").innerText(), wait).toContain("Peer discussion");
    expect(await panel(page).getByRole("textbox").inputValue()).toBe(body);
    expect(await mention.isChecked()).toBe(true);
    expect(requests).toEqual([]);
    await panel(page).getByRole("button", { name: "Post reply", exact: true }).click();
    await expect.poll(() => panel(page).locator(".comments-panel__messages").innerText(), wait).toContain(body);
    expect(requests).toEqual(["reply"]);
    const after = await view(h, projectId);
    expect(after.threads).toHaveLength(1);
    expect(after.threads[0]).toMatchObject({ id: thread.id, messages: [
      { body: "Peer discussion" }, { body, mentionActorIds: [h.actors.viewer!.principalId] },
    ] });
    await openList(page);
    expect(await panel(page).locator("[data-comment-draft]").count()).toBe(0);
    expect([...editor.errors, ...peer.errors]).toEqual([]);
  });
}, 180_000);

it("#995 a peer reply refresh keeps the active composer attached and Post reply focused", async () => {
  await withReview(async (h, { projectId, ids }, open) => {
    const editor = await open("editor");
    const viewer = await open("viewer");
    await commentOnCard(editor.page, ids[0]!);
    await post(editor.page, "Initial peer-refresh discussion");
    const threadId = (await view(h, projectId)).threads[0]!.id;

    await openList(viewer.page);
    const viewerThread = panel(viewer.page).locator('[data-comment-thread="' + threadId + '"]');
    await expect.poll(() => viewerThread.count(), wait).toBe(1);
    await viewerThread.click();
    const replyBody = "Keep this reply draft during the peer refresh";
    await panel(viewer.page).getByRole("textbox").fill(replyBody);
    const postReply = panel(viewer.page).getByRole("button", { name: "Post reply", exact: true });
    await postReply.focus();
    expect(await postReply.evaluate(el => el === document.activeElement)).toBe(true);
    await viewer.page.evaluate(() => {
      const root = document.querySelector("#comments-panel")!;
      const state = window as unknown as {
        composerHost: HTMLElement;
        composerTextarea: HTMLTextAreaElement;
        composerRemoved: boolean;
        composerObserver: MutationObserver;
      };
      state.composerHost = root.querySelector(".comments-panel__composer")!;
      state.composerTextarea = state.composerHost.querySelector("textarea")!;
      state.composerRemoved = false;
      state.composerObserver = new MutationObserver(records => {
        for (const record of records) for (const removed of record.removedNodes) {
          if (removed === state.composerHost || removed.contains(state.composerHost)) state.composerRemoved = true;
        }
      });
      state.composerObserver.observe(root, { childList: true, subtree: true });
    });

    await openList(editor.page);
    await panel(editor.page).locator('[data-comment-thread="' + threadId + '"]').click();
    await post(editor.page, "Peer reply arrived", true);
    await expect.poll(() => panel(viewer.page).locator(".comments-panel__messages").innerText(), wait)
      .toContain("Peer reply arrived");

    const state = await viewer.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
      const root = document.querySelector("#comments-panel")!;
      const h = window as unknown as {
        composerHost: HTMLElement; composerTextarea: HTMLTextAreaElement;
        composerRemoved: boolean; composerObserver: MutationObserver;
      };
      const post = [...root.querySelectorAll("button")].find(button => button.textContent === "Post reply");
      h.composerObserver.disconnect();
      resolve({
        removed: h.composerRemoved,
        hostConnected: h.composerHost.isConnected,
        textareaConnected: h.composerTextarea.isConnected,
        sameTextarea: root.querySelector(".comments-panel__composer textarea") === h.composerTextarea,
        postReplyFocused: document.activeElement === post,
        draft: h.composerTextarea.value,
      });
    })));
    expect(state).toEqual({
      removed: false, hostConnected: true, textareaConnected: true, sameTextarea: true,
      postReplyFocused: true, draft: replyBody,
    });
    // #1802: a successful reply must not leave the retained composer empty
    // of controls. Keep this same discussion open for both Viewer replies.
    await postReply.click();
    await expect.poll(() => panel(viewer.page).locator(".comments-panel__messages").innerText(), wait)
      .toContain(replyBody);
    const freshReply = panel(viewer.page).getByRole("textbox", { name: "Reply", exact: true });
    await expect.poll(() => freshReply.isVisible(), wait).toBe(true);
    expect(await freshReply.inputValue()).toBe("");
    expect(await freshReply.isEnabled()).toBe(true);
    const secondBody = "Second Viewer reply without reopening";
    await post(viewer.page, secondBody, true);
    await expect.poll(() => freshReply.isVisible(), wait).toBe(true);
    expect(await freshReply.inputValue()).toBe("");
    expect(await freshReply.isEnabled()).toBe(true);
    const persisted = (await view(h, projectId)).threads.find(thread => thread.id === threadId)!;
    const replies = persisted.messages.filter(message => message.actorId === h.actors.viewer!.principalId);
    expect(replies.map(message => message.body)).toEqual([replyBody, secondBody]);
    expect(await panel(viewer.page).getByRole("button", { name: "Resolve", exact: true }).count()).toBe(0);
    expect([...editor.errors, ...viewer.errors]).toEqual([]);
  });
}, 180_000);

it("#786 review: Undo keys typed into a comment reply never undo a Sorting move", async () => {
  await withReview(async (_h, { ids }, open) => {
    const { page, errors } = await open("editor");
    await commentOnRow(page, ids[0]!, "Block discussion");
    await openList(page);
    await page.locator("#open-sorting").click();
    await page.getByRole("button", { name: "Move Row 2 words up" }).click();
    const moved = [ids[1], ids[0], ...ids.slice(2)];
    await expect.poll(() => sortOrder(page), wait).toEqual(moved);
    await openList(page);
    await panel(page).locator("[data-comment-thread]").first().click();
    const reply = panel(page).getByRole("textbox");
    await reply.pressSequentially("typing a reply");
    expect(await reply.inputValue()).toBe("typing a reply");
    await reply.press("ControlOrMeta+z");
    const undone = await reply.inputValue();
    expect(undone.length).toBeLessThan("typing a reply".length);
    expect("typing a reply".startsWith(undone)).toBe(true);
    await reply.fill("Check both Undo shortcuts");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Meta+z");
    await page.waitForTimeout(1500);
    expect(await sortOrder(page)).toEqual(moved);
    expect(await page.locator("#sorting-undo").isEnabled()).toBe(true);
    await reply.fill("Discard this reply");
    await panel(page).getByRole("button", { name: "Cancel", exact: true }).click();
    expect(await reply.inputValue()).toBe("");
    await post(page, "Replacement reply", true);
    expect(errors).toEqual([]);
  });
}, 180_000);

it("#786 review: a discussion opened while Sorting rebases still expands its row when the rebase settles", async () => {
  await withReview(async (h, { projectId, ids }, open) => {
    const editor = await open("editor");
    const owner = await open("owner");
    const page = editor.page;
    await commentOnRow(page, ids[0]!, "Block discussion");
    await openList(page);
    await commentOnCard(page, ids[9]!);
    await post(page, "Far card discussion");
    const threads = (await view(h, projectId)).threads;
    const blockThread = threads.find(thread => thread.attachment.anchor.kind === "block")!;
    const cardThread = threads.find(thread => thread.attachment.anchor.kind === "card")!;
    await page.locator("#open-sorting").click();
    await page.getByRole("button", { name: "Move Row 2 words up" }).click();
    await expect.poll(() => sortOrder(page), wait).toEqual([ids[1], ids[0], ...ids.slice(2)]);
    await openList(page);
    await panel(page).locator('[data-comment-thread="' + blockThread.id + '"]').click();
    await expect.poll(() => rowOf(page, ids[9]!).getAttribute("class"), wait).toContain("sorting-row--collapsed");
    // Hold the rebase's preview request so the page is observably mid-rebase.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/sorting-trial", async route => { await gate; await route.continue(); });
    try {
      await owner.page.locator("[data-narration-editor]").nth(4).evaluate(el => {
        (el as HTMLElement).focus();
        const range = document.createRange(); range.selectNodeContents(el); range.collapse(false);
        document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range);
        document.execCommand("insertText", false, " peer");
      });
      await expect.poll(() => page.locator("#sorting-status").innerText(), wait).toContain("Merging a collaborator");
      await openList(page);
      await panel(page).locator('[data-comment-thread="' + cardThread.id + '"]').click();
    } finally {
      release();
      await page.unrouteAll({ behavior: "wait" });
    }
    await expect.poll(() => page.locator("#sorting-status").innerText(), wait).toContain("was merged into this trial");
    await expect.poll(() => rowOf(page, ids[9]!).getAttribute("class"), wait).not.toContain("sorting-row--collapsed");
    expect(await rowOf(page, ids[0]!).getAttribute("class")).toContain("sorting-row--collapsed");
    expect(await sortOrder(page)).toEqual([ids[1], ids[0], ...ids.slice(2)]);
    expect([...editor.errors, ...owner.errors]).toEqual([]);
  });
}, 180_000);

it("#786 review: opening a discussion never redraws refused Sorting text; it applies once the text is discarded", async () => {
  await withSharedReview(async (h, { projectId, ids }, open) => {
    const { page, errors } = await open("editor");
    await commentOnRow(page, ids[0]!, "Block discussion");
    await openList(page);
    await commentOnCard(page, ids[9]!);
    await post(page, "Far card discussion");
    const cardThread = (await view(h, projectId)).threads.find(thread => thread.attachment.anchor.kind === "card")!;
    await page.locator("#open-sorting").click();
    await openList(page);
    await panel(page).locator("[data-comment-thread]").first().click();
    const editable = rowOf(page, ids[0]!).locator("[data-narration-editor]");
    await expect.poll(() => editable.count(), wait).toBe(1);
    await page.route("**/sorting-trial", route => route.fulfill({ status: 409, contentType: "application/json",
      body: JSON.stringify({ error: "stale" }) }));
    await editable.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" refused text");
    await expect.poll(() => page.locator("#save-status").innerText(), wait).toContain("Your unsaved text is still here");
    // Every word, however many of its letters arrived after the refusal.
    const refusedText = await editable.innerText();
    expect(refusedText).toBe("Row 1 words refused text");
    await openList(page);
    await panel(page).locator('[data-comment-thread="' + cardThread.id + '"]').click();
    await page.waitForTimeout(500);
    expect(await rowOf(page, ids[0]!).locator("[data-narration-editor]").innerText()).toBe(refusedText);
    expect(await rowOf(page, ids[9]!).getAttribute("class")).toContain("sorting-row--collapsed");
    expect(await page.locator("#save-status").innerText()).toContain("Your unsaved text is still here");
    page.once("dialog", dialog => void dialog.accept());
    await page.locator("#discard-edit").click();
    const far = rowOf(page, ids[9]!);
    await expect.poll(async () => (await far.getAttribute("class")) ?? "", wait).not.toContain("sorting-row--collapsed");
    await expect.poll(() => far.locator(".visual-card").first().evaluate(el => el.getBoundingClientRect().top >=
      document.querySelector(".app-bar")!.getBoundingClientRect().bottom - 1), wait).toBe(true);
    expect(errors).toEqual([]);
  });
}, 180_000);

it("#786 round 3: a collaborator rebase never redraws refused Sorting text; it applies once the text is discarded", async () => {
  await withReview(async (_h, { ids }, open) => {
    const editor = await open("editor");
    const owner = await open("owner");
    const { page } = editor;
    await page.locator("#open-sorting").click();
    await rowOf(page, ids[0]!).getByRole("button", { name: /^Expand/u }).click();
    const editable = rowOf(page, ids[0]!).locator("[data-narration-editor]");
    await expect.poll(() => editable.count(), wait).toBe(1);
    await page.route("**/sorting-trial", route => (route.request().postDataJSON() as { operations?: unknown[] } | null)?.operations?.length === 0 ?
      route.continue() : route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "stale" }) }));
    await editable.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" refused text");
    await expect.poll(() => page.locator("#save-status").innerText(), wait).toContain("Your unsaved text is still here");
    // Every word, however many of its letters arrived after the refusal.
    const refusedText = await editable.innerText();
    expect(refusedText).toBe("Row 1 words refused text");
    await page.unroute("**/sorting-trial");
    const gone = rowOf(owner.page, ids[5]!);
    await gone.hover();
    await gone.locator("[data-row-action-trigger]").click();
    owner.page.once("dialog", dialog => void dialog.accept());
    await gone.getByRole("menuitem", { name: "Delete row" }).click();
    await expect.poll(() => page.locator("#sorting-status").innerText(), wait).toContain("collaborator's change was merged");
    await page.waitForTimeout(500);
    expect(await rowOf(page, ids[0]!).locator("[data-narration-editor]").innerText()).toBe(refusedText);
    expect(await rowOf(page, ids[5]!).count()).toBe(1);
    page.once("dialog", dialog => void dialog.accept());
    await page.locator("#discard-edit").click();
    await expect.poll(() => rowOf(page, ids[5]!).count(), wait).toBe(0);
  });
}, 180_000);

it("#786: everything typed, corrected or pasted after a refusal stays in the unsaved Sorting text", async () => {
  await withReview(async (h, { projectId, ids }, open) => {
    const { page, errors } = await open("editor");
    await page.locator("#open-sorting").click();
    await rowOf(page, ids[0]!).getByRole("button", { name: /^Expand/u }).click();
    const editable = rowOf(page, ids[0]!).locator("[data-narration-editor]");
    await expect.poll(() => editable.count(), wait).toBe(1);
    let sent = 0;
    await page.route("**/sorting-trial", route => { sent++; return route.fulfill({ status: 409,
      contentType: "application/json", body: JSON.stringify({ error: "stale" }) }); });
    await editable.click();
    await page.keyboard.press("End");
    // Force the order a busy machine produces: the first key is refused before the next one.
    await page.keyboard.type(" ");
    await expect.poll(() => page.locator("#save-status").innerText(), wait).toContain("Your unsaved text is still here");
    await page.keyboard.type("refused texx");
    expect(await editable.innerText()).toBe("Row 1 words refused texx");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("t");
    await editable.evaluate(element => {
      const data = new DataTransfer();
      data.setData("text/plain", " pasted");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.keyboard.type(" end");
    expect(await editable.innerText()).toBe("Row 1 words refused text pasted end");
    // The draft is only kept for the writer: nothing after the refusal is sent.
    expect(sent).toBe(1);
    await page.unroute("**/sorting-trial");
    page.once("dialog", dialog => void dialog.accept());
    await page.locator("#discard-edit").click();
    // Discard reopens the saved script, where typing saves again.
    await expect.poll(() => page.locator("#sorting-view").isVisible(), wait).toBe(false);
    const reopened = page.locator('#script-rows .script-row[data-row-id="' + ids[0]! + '"] [data-narration-editor]');
    await expect.poll(() => reopened.count(), wait).toBe(1);
    expect(await reopened.innerText()).toBe("Row 1 words");
    await reopened.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" again");
    await expect.poll(async () => {
      const block = (await h.documents.getDocument(projectId, h.actors.editor!)).document.activeDraft.blocks[0]!;
      return block.type === "narration" ? block.text : null;
    }, wait).toBe("Row 1 words again");
    expect(errors).toEqual([]);
  });
}, 180_000);

// Every Sorting preview is held, then refused, so the test decides what is typed before the refusal.
async function withHeldRefusal(run: (page: Page, editable: Locator, other: Locator, refuse: () => Promise<void>) => Promise<void>) {
  await withReview(async (_h, { ids }, open) => {
    const { page, errors } = await open("editor");
    await page.locator("#open-sorting").click();
    const [editable, other] = [ids[0]!, ids[1]!].map(id => rowOf(page, id).locator("[data-narration-editor]")) as [Locator, Locator];
    for (const id of [ids[0]!, ids[1]!]) await rowOf(page, id).getByRole("button", { name: /^Expand/u }).click();
    await expect.poll(async () => [await editable.count(), await other.count()], wait).toEqual([1, 1]);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/sorting-trial", async route => { await gate; await route.fulfill({ status: 409,
      contentType: "application/json", body: JSON.stringify({ error: "stale" }) }); });
    await editable.click();
    await page.keyboard.press("End");
    try {
      await run(page, editable, other, async () => {
        release();
        await expect.poll(() => page.locator("#save-status").innerText(), wait).toContain("Your unsaved text is still here");
        await expect.poll(() => page.locator("#discard-edit").isEnabled(), wait).toBe(true);
      });
    } finally { release(); }
    expect(errors).toEqual([]);
  });
}

it("#786: words typed after Tab stay in the unsaved Sorting text when the edit before Tab is refused", async () => {
  await withHeldRefusal(async (page, editable, _other, refuse) => {
    await page.keyboard.type("!");
    await page.keyboard.press("Tab");
    // Backspace takes back the Tab, never the letter before it.
    await page.keyboard.press("Backspace");
    await page.keyboard.type(" next");
    await refuse();
    expect(await editable.innerText()).toBe("Row 1 words! next");
    // The draft cannot split, but Tab must not send the following words elsewhere.
    await page.keyboard.press("Tab");
    await page.keyboard.type(" row");
    expect(await editable.innerText()).toBe("Row 1 words! next row");
  });
}, 180_000);

it("#786: a refusal that arrives while typing in another row leaves the caret and both rows' words alone", async () => {
  await withHeldRefusal(async (page, editable, other, refuse) => {
    await page.keyboard.type("!");
    await page.keyboard.press("Tab");
    await page.keyboard.type(" next");
    await other.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" other");
    await refuse();
    await page.keyboard.type(" words");
    expect(await other.innerText()).toBe("Row 2 words other words");
    expect(await editable.innerText()).toBe("Row 1 words! next");
  });
}, 180_000);

it.each(["Tab", "paste"])("#786: an IME composition begun after a pending %s stays in the unsaved Sorting text when it is refused", async (before) => {
  await withHeldRefusal(async (page, editable, _other, refuse) => {
    if (before === "Tab") {
      await page.keyboard.type("!");
      await page.keyboard.press("Tab");
    } else {
      await editable.evaluate(element => {
        const data = new DataTransfer();
        data.setData("text/plain", "!");
        element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      });
    }
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
    await refuse();
    expect(await editable.innerText()).toBe("Row 1 words!に");
    await cdp.send("Input.insertText", { text: "日本" });
    await expect.poll(() => editable.innerText(), wait).toBe("Row 1 words!日本");
    await page.keyboard.type(" more");
    expect(await editable.innerText()).toBe("Row 1 words!日本 more");
  });
}, 180_000);

it("#786 round 4: narration typed while a collaborator rebase is pending survives the rebase and a refused edit", async () => {
  await withReview(async (_h, { ids }, open) => {
    const editor = await open("editor");
    const owner = await open("owner");
    const { page, errors } = editor;
    await page.locator("#open-sorting").click();
    await rowOf(page, ids[0]!).getByRole("button", { name: /^Expand/u }).click();
    const editable = rowOf(page, ids[0]!).locator("[data-narration-editor]");
    await expect.poll(() => editable.count(), wait).toBe(1);
    // Hold the rebase preview (no trial operations yet); refuse every typed edit.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/sorting-trial", async route => {
      if ((route.request().postDataJSON() as { operations?: unknown[] } | null)?.operations?.length === 0) {
        await gate;
        await route.continue();
      } else {
        await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "stale" }) });
      }
    });
    const rebase = page.waitForRequest(request => request.url().endsWith("/sorting-trial") &&
      (request.postDataJSON() as { operations?: unknown[] } | null)?.operations?.length === 0);
    const gone = rowOf(owner.page, ids[5]!);
    await gone.hover();
    await gone.locator("[data-row-action-trigger]").click();
    owner.page.once("dialog", dialog => void dialog.accept());
    await gone.getByRole("menuitem", { name: "Delete row" }).click();
    await rebase;
    await editable.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" kept");
    const typed = await editable.innerText();
    expect(typed).toMatch(/kept$/u);
    release();
    await expect.poll(() => page.locator("#save-status").innerText(), wait).toContain("Your unsaved text is still here");
    await page.waitForTimeout(500);
    expect(await rowOf(page, ids[0]!).locator("[data-narration-editor]").innerText()).toBe(typed);
    await page.unroute("**/sorting-trial");
    page.once("dialog", dialog => void dialog.accept());
    await page.locator("#discard-edit").click();
    await expect.poll(() => rowOf(page, ids[5]!).count(), wait).toBe(0);
    expect(errors).toEqual([]);
  });
}, 180_000);

it("#786 final: narration typed in Sorting survives a collaborator save that lands while its preview is in flight", async () => {
  await withReview(async (_h, { ids }, open) => {
    const editor = await open("editor");
    const owner = await open("owner");
    const { page, errors } = editor;
    await page.locator("#open-sorting").click();
    await rowOf(page, ids[0]!).getByRole("button", { name: /^Expand/u }).click();
    const editable = rowOf(page, ids[0]!).locator("[data-narration-editor]");
    await expect.poll(() => editable.count(), wait).toBe(1);
    // Hold the successful preview of the typed edit until the head has moved.
    // The page's own fetch delivers the response late, so the request is real.
    const typedEdit = (body: unknown) => (body as { operations?: unknown[] } | null)?.operations?.length === 1;
    await page.evaluate(() => {
      const hold = window as unknown as { releaseTypedPreview?: () => void };
      const gate = new Promise<void>(resolve => { hold.releaseTypedPreview = resolve; });
      const send = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const response = await send(input, init);
        const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (target.endsWith("/sorting-trial") && typeof init?.body === "string" &&
            (JSON.parse(init.body) as { operations?: unknown[] }).operations?.length === 1 && response.ok) await gate;
        return response;
      };
    });
    const preview = page.waitForRequest(request => request.url().endsWith("/sorting-trial") && typedEdit(request.postDataJSON()));
    await editable.click();
    await page.keyboard.press("End");
    // One input event, so exactly one typed edit is in flight.
    await page.keyboard.insertText(" kept");
    const typed = await editable.innerText();
    expect(typed).toMatch(/kept$/u);
    await preview;
    const gone = rowOf(owner.page, ids[5]!);
    await gone.hover();
    await gone.locator("[data-row-action-trigger]").click();
    owner.page.once("dialog", dialog => void dialog.accept());
    await gone.getByRole("menuitem", { name: "Delete row" }).click();
    await expect.poll(() => page.locator("#sorting-status").innerText(), wait).toContain("Merging a collaborator's change");
    await page.evaluate(() => (window as unknown as { releaseTypedPreview: () => void }).releaseTypedPreview());
    // Never silent: the person is told, and the merge that follows keeps the words.
    await expect.poll(() => page.locator("#save-status").innerText(), wait).toContain("Your unsaved text is still here");
    await expect.poll(() => page.locator("#sorting-status").innerText(), wait).toContain("collaborator's change was merged");
    await page.waitForTimeout(500);
    expect(await rowOf(page, ids[0]!).locator("[data-narration-editor]").innerText()).toBe(typed);
    expect(await rowOf(page, ids[5]!).count()).toBe(1);
    page.once("dialog", dialog => void dialog.accept());
    await page.locator("#discard-edit").click();
    await expect.poll(() => rowOf(page, ids[5]!).count(), wait).toBe(0);
    expect(errors).toEqual([]);
  });
}, 180_000);

it("#786 final: signing out with an unposted comment draft asks first, like other unsaved work", async () => {
  await withSharedReview(async (_h, { ids }, open) => {
    const { page, errors } = await open("editor");
    const row = rowOf(page, ids[2]!);
    await row.hover();
    await row.locator("[data-row-action-trigger]").click();
    await row.getByRole("menuitem", { name: "Comment on row" }).click();
    await panel(page).getByRole("textbox").fill("Unposted note");
    await page.locator("#close-comments").click();
    await expect.poll(() => page.locator("#comments-sidebar").isHidden(), wait).toBe(true);
    await saved(page);
    const prompts: string[] = [];
    page.on("dialog", dialog => { prompts.push(dialog.message()); void dialog.dismiss(); });
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect.poll(() => prompts, wait).toEqual(["Sign out and leave unsaved changes? They will not be sent under another account."]);
    // Declining keeps the session and the draft.
    await page.locator("#open-comments").click();
    await openList(page);
    await panel(page).locator("[data-comment-draft]").click();
    await expect.poll(() => panel(page).getByRole("textbox").inputValue(), wait).toBe("Unposted note");
    expect(errors).toEqual([]);
  });
}, 180_000);

it("#786 round 4: a confirmed receipt for comment A does not pull the panel off draft B when the follow-up read lands", async () => {
  await withReview(async (h, { projectId, ids }, open) => {
    const { page, errors } = await open("editor");
    const startOnRow = async (id: string) => {
      const row = rowOf(page, id);
      await row.hover();
      await row.locator("[data-row-action-trigger]").click();
      await row.getByRole("menuitem", { name: "Comment on row" }).click();
    };
    await startOnRow(ids[0]!);
    await panel(page).getByRole("textbox").fill("Comment A");
    // Gate 1 holds A's real operation response; gate 2 holds every comment
    // read from before the post, so neither the poll nor the composer's
    // follow-up read can show thread A until the test releases it.
    let releaseOperation!: () => void;
    const operationGate = new Promise<void>(resolve => { releaseOperation = resolve; });
    let releaseReads!: () => void;
    const readGate = new Promise<void>(resolve => { releaseReads = resolve; });
    let heldReads = 0;
    await page.route("**/comments/operations", async route => {
      // route.fetch omits Fetch Metadata, which the host requires; the browser sent it.
      const response = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
      await operationGate;
      await route.fulfill({ response });
    });
    await page.route(/\/comments(\?.*)?$/u, async route => {
      if (route.request().method() !== "GET") return route.continue();
      heldReads++;
      await readGate;
      await route.continue();
    });
    const operation = page.waitForResponse("**/comments/operations");
    await panel(page).getByRole("button", { name: "Post", exact: true }).click();
    await expect.poll(async () => (await view(h, projectId)).threads.length, wait).toBe(1);
    // A's receipt arrives while A's composer is still the open panel.
    const readsBefore = heldReads;
    releaseOperation();
    expect((await operation).status()).toBe(200);
    await expect.poll(() => heldReads, wait).toBeGreaterThan(readsBefore);
    expect(await panel(page).locator(".comments-panel__messages").count()).toBe(0);
    await openList(page);
    await startOnRow(ids[1]!);
    await panel(page).getByRole("textbox").fill("Draft B");
    const landed = page.waitForResponse(response => /\/comments(\?.*)?$/u.test(response.url()) &&
      response.request().method() === "GET");
    releaseReads();
    expect((await landed).status()).toBe(200);
    await page.waitForTimeout(1500);
    expect(await panel(page).getByRole("textbox").inputValue()).toBe("Draft B");
    expect(await panel(page).getByRole("textbox").evaluate(el => el === document.activeElement)).toBe(true);
    expect(await panel(page).locator(".comments-panel__messages").count()).toBe(0);
    expect(errors).toEqual([]);
  });
}, 180_000);

it("#786 review: an unposted discussion stays listed and reopens after a collaborator removes its row", async () => {
  await withSharedReview(async (_h, { ids }, open) => {
    const editor = await open("editor");
    const owner = await open("owner");
    const row = rowOf(editor.page, ids[2]!);
    await row.hover();
    await row.locator("[data-row-action-trigger]").click();
    await row.getByRole("menuitem", { name: "Comment on row" }).click();
    await panel(editor.page).getByRole("textbox").fill("Unposted note");
    await panel(editor.page).getByRole("button", { name: "Back to all comments" }).click();
    await expect.poll(() => panel(editor.page).locator("[data-comment-draft]").count(), wait).toBe(1);
    const gone = rowOf(owner.page, ids[2]!);
    await gone.hover();
    await gone.locator("[data-row-action-trigger]").click();
    owner.page.once("dialog", dialog => void dialog.accept());
    await gone.getByRole("menuitem", { name: "Delete row" }).click();
    await expect.poll(() => rowOf(editor.page, ids[2]!).count(), wait).toBe(0);
    await openList(editor.page);
    await expect.poll(() => panel(editor.page).locator("[data-comment-draft]").count(), wait).toBe(1);
    await panel(editor.page).locator("[data-comment-draft]").click();
    await expect.poll(() => panel(editor.page).getByRole("textbox").inputValue(), wait).toBe("Unposted note");
    expect(await panel(editor.page).innerText()).toContain("Original target unavailable");
    expect([...editor.errors, ...owner.errors]).toEqual([]);
  });
}, 180_000);

it("#786 review: a recaptured draft moves to the new target and requires confirmation", async () => {
  await withSharedReview(async (h, { projectId, ids }, open) => {
    const { page } = await open("viewer");
    const editor = await open("editor");
    await selectWords(rowOf(page, ids[0]!).locator(".narration-text"));
    await page.locator("[data-comment-selection]:visible").click();
    await panel(page).getByRole("textbox").fill("Retained note");
    await selectWords(rowOf(editor.page, ids[2]!).locator(".narration-text"), "Updated row");
    await saved(editor.page);
    await expect.poll(() => rowOf(page, ids[2]!).locator(".narration-text").innerText(), wait).toBe("Updated row");
    await panel(page).getByRole("button", { name: "Post", exact: true }).click();
    const recapture = panel(page).getByRole("button", { name: "Use current selection" });
    await recapture.waitFor();
    await selectWords(rowOf(page, ids[1]!).locator(".narration-text"));
    await recapture.click();
    await expect.poll(() => panel(page).getByRole("heading", { level: 3 }).innerText(), wait).toBe("Words in “Row 2 words”");
    expect((await view(h, projectId)).threads).toHaveLength(0);
    await openList(page);
    const drafts = panel(page).locator("[data-comment-draft]");
    expect(await drafts.count()).toBe(1);
    expect(await drafts.innerText()).toContain("Words in “Row 2 words”");
    await drafts.click();
    expect(await panel(page).getByRole("textbox").inputValue()).toBe("Retained note");
    await panel(page).getByRole("button", { name: "Confirm submission" }).click();
    await expect.poll(async () => (await view(h, projectId)).threads[0]?.attachment.anchor, wait)
      .toMatchObject({ kind: "text", blockId: ids[1] });
  });
}, 180_000);

it.each(["block", "card"] as const)("#786 review: a stale %s draft recaptures its original target", async kind => {
  await withSharedReview(async (h, { projectId, ids }, open) => {
    const { page } = await open("viewer");
    const editor = await open("editor");
    const row = rowOf(page, ids[0]!);
    const card = row.locator(".visual-card").first();
    const cardId = await card.getAttribute("data-slot-id") || await card.getAttribute("data-payload-id");
    const anchor = kind === "block" ? { kind, blockId: ids[0] } : { kind, blockId: ids[0], cardId };
    if (kind === "block") await row.getByRole("button", { name: "Comment on row" }).click();
    else await commentOnCard(page, ids[0]!);
    await panel(page).getByRole("textbox").fill("Retained anchored note");
    await selectWords(rowOf(editor.page, ids[2]!).locator(".narration-text"), "Updated row");
    await saved(editor.page);
    await expect.poll(() => rowOf(page, ids[2]!).locator(".narration-text").innerText(), wait).toBe("Updated row");
    await panel(page).getByRole("button", { name: "Post", exact: true }).click();
    await selectWords(rowOf(page, ids[1]!).locator(".narration-text"));
    await panel(page).getByRole("button", { name: kind === "block" ? "Use original row" : "Use original visual" }).click();
    expect(await panel(page).getByRole("textbox").inputValue()).toBe("Retained anchored note");
    expect((await view(h, projectId)).threads).toHaveLength(0);
    await panel(page).getByRole("button", { name: "Confirm submission" }).click();
    await expect.poll(async () => (await view(h, projectId)).threads[0]?.attachment.anchor, wait).toEqual(anchor);
  });
}, 180_000);

it("#786 review: a discussion queued during a Sorting move stays in view after move focus settles", async () => {
  await withReview(async (_h, { ids }, open) => {
    const { page } = await open("editor");
    await commentOnCard(page, ids[9]!);
    await post(page, "Far discussion");
    await openList(page);
    await page.locator("#open-sorting").click();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/sorting-trial", async route => { await gate; await route.continue(); });
    try {
      const request = page.waitForRequest("**/sorting-trial");
      await page.getByRole("button", { name: "Move Row 2 words up" }).click();
      await request;
      await panel(page).locator("[data-comment-thread]").click();
      expect(await rowOf(page, ids[9]!).getAttribute("class")).toContain("sorting-row--collapsed");
    } finally { release(); }
    await expect.poll(() => sortOrder(page), wait).toEqual([ids[1], ids[0], ...ids.slice(2)]);
    const target = rowOf(page, ids[9]!).locator(".visual-card").first();
    await expect.poll(() => target.evaluate(el => {
      const top = el.getBoundingClientRect().top;
      return top >= document.querySelector(".app-bar")!.getBoundingClientRect().bottom - 1 && top < innerHeight;
    }), wait).toBe(true);
  });
}, 180_000);

it("#786 a collaborator's synced edit does not rebuild the panel or drop keyboard focus", async () => {
  const h = await accountFixture();
  const browsers: Browser[] = [];
  try {
    const seed = { ...h.document, title: "Synthetic comments focus fixture" };
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document: seed });
    for (let i = 0; i < 2; i++) browsers.push(await chromium.launch());
    const viewer = await actor(browsers[0]!, h, "viewer");
    const editor = await actor(browsers[1]!, h, "editor");
    await selectWords(viewer.page.locator(".narration-text").first());
    const add = viewer.page.locator("[data-comment-selection]:visible");
    await expect.poll(() => add.count(), wait).toBe(1);
    await viewer.page.keyboard.press("Tab");
    await viewer.page.keyboard.press("Enter");
    const mention = panel(viewer.page).getByRole("checkbox", { name: h.actors.editor!.principalId, exact: true });
    await expect.poll(() => mention.isVisible(), wait).toBe(true);
    await mention.focus();
    await mention.evaluate(el => { (el as HTMLElement & { __kept?: boolean }).__kept = true; });
    const narration = editor.page.locator("[data-narration-editor]").first();
    const before = await viewer.page.locator(".narration-text").first().innerText();
    await selectWords(narration, "x", 1);
    await saved(editor.page);
    await expect.poll(async () => (await viewer.page.locator(".narration-text").first().innerText()) !== before, wait).toBe(true);
    // Give the sync-triggered publish time to run.
    await viewer.page.waitForTimeout(500);
    expect(await viewer.page.evaluate(() => {
      const el = document.activeElement as (HTMLElement & { __kept?: boolean }) | null;
      return { kept: el?.__kept === true, inPanel: !!el?.closest("#comments-panel") };
    })).toEqual({ kept: true, inPanel: true });
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
    await h.stop();
  }
}, 120_000);

it("#786 opening Comments keeps an unsaved Stash note edit", async () => {
  const h = await accountFixture();
  let browser: ContextBrowser | undefined;
  try {
    browser = await launchShared();
    const { page, errors } = await actor(browser, h, "editor");
    await page.getByRole("button", { name: "Stash", exact: true }).click();
    await page.locator("#stash-note").fill("Saved Stash note");
    await page.locator("[data-stash-form]").getByRole("button", { name: "Add note", exact: true }).click();
    const entry = page.locator("#stash-panel [data-stash-row-id]").filter({ hasText: "Saved Stash note" });
    await entry.waitFor(wait);
    await saved(page);
    await entry.getByRole("button", { name: "Edit note", exact: true }).click();
    await entry.getByRole("textbox", { name: /^Edit note:/u }).fill("Unsaved edit survives");
    await page.locator("#open-comments").click();
    await expect.poll(() => page.locator("#stash-panel").isHidden(), wait).toBe(true);
    await page.getByRole("button", { name: "Stash", exact: true }).click();
    const reopened = page.locator("#stash-panel [data-stash-row-id]").filter({ hasText: "Saved Stash note" });
    await expect.poll(() => reopened.getByRole("textbox", { name: /^Edit note:/u }).inputValue(), wait)
      .toBe("Unsaved edit survives");
    expect(errors).toEqual([]);
  } finally {
    try { await browser?.close(); } finally { await h.stop(); }
  }
}, 60_000);

it.each([1280, 1024])("#1047 Sorting drops deferred text navigation after evidence changes and restores it on trial Undo at %i px", async width => {
  await withReview(async (h, { projectId, ids }, open) => {
    const viewer = await open("viewer");
    const targetId = ids[0]!;
    await selectWords(rowOf(viewer.page, targetId).locator(".narration-text"));
    await expect.poll(() => viewer.page.locator("[data-comment-selection]:visible").count(), wait).toBe(1);
    await viewer.page.keyboard.press("Tab");
    await viewer.page.keyboard.press("Enter");
    await post(viewer.page, "Original words discussion");
    const before = await h.documents.getDocument(projectId, h.actors.owner!);
    const accepted = await view(h, projectId);
    const thread = accepted.threads[0]!;
    const anchor = thread.attachment.anchor;
    if (anchor.kind !== "text") throw new Error("Expected text anchor");
    expect(thread.attachment.status).toBe("attached");
    const { page, errors } = await open("editor");
    await page.setViewportSize({ width, height: width === 1280 ? 800 : 768 });
    await page.locator("#open-sorting").click();
    await openList(page);
    await panel(page).locator('[data-comment-thread="' + thread.id + '"]').click();
    const go = panel(page).getByRole("button", { name: "Go to target" });
    expect(await go.count()).toBe(1);
    const editable = rowOf(page, targetId).locator("[data-narration-editor]");
    await expect.poll(() => editable.count(), wait).toBe(1);
    // Only the application's explicit target scroll counts, not Playwright's
    // automatic visibility operations on the discussion button.
    await page.evaluate(id => {
      const state = window as unknown as { targetScrolls: number };
      state.targetScrolls = 0;
      const scroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView")?.value as
        (this: Element, options?: boolean | ScrollIntoViewOptions) => void;
      Element.prototype.scrollIntoView = function (this: Element, options) {
        if ((this as HTMLElement).dataset.rowId === id && (this as HTMLElement).style.scrollMarginTop) state.targetScrolls++;
        return scroll.call(this, options);
      };
    }, targetId);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/sorting-trial", async route => { await gate; await route.continue(); });
    const request = page.waitForRequest("**/sorting-trial");
    const response = page.waitForResponse("**/sorting-trial");
    try {
      // Insert a new token between stable endpoints in the real preview.
      await selectWords(editable, "extra ", 6);
      await request;
      await go.click();
      expect(await page.evaluate(() => (window as unknown as { targetScrolls: number }).targetScrolls)).toBe(0);
    } finally { release(); }
    const result = await response;
    await expectOk(result);
    const preview = await result.json() as { document: ScriptDocumentV2 };
    const changed = preview.document.activeDraft.blocks.find(row => row.id === targetId);
    if (changed?.type !== "narration") throw new Error("Expected preview narration");
    expect(changed.tokens[0]!.id).toBe(anchor.startTokenId);
    expect(changed.tokens.at(-1)!.id).toBe(anchor.endTokenId);
    expect(changed.tokens.map(({ id, value }) => ({ id, value }))).not.toEqual(thread.attachment.tokens);
    await expect.poll(() => page.locator("#sorting-undo").isEnabled(), wait).toBe(true);
    await expect.poll(() => go.count(), wait).toBe(0);
    await expect.poll(() => rowOf(page, targetId).getByRole("button", { name: /^Discussion: /u }).count(), wait).toBe(0);
    expect(await panel(page).locator("[data-discussion-heading]").innerText()).toBe("Original words");
    expect(await panel(page).locator("blockquote").innerText()).toBe(thread.attachment.quotedText);
    expect(await page.evaluate(() => (window as unknown as { targetScrolls: number }).targetScrolls),
      "invalid deferred discussion must not scroll").toBe(0);
    expect(await view(h, projectId)).toEqual(accepted);
    await page.unroute("**/sorting-trial");
    await page.locator("#sorting-undo").click();
    await expect.poll(() => go.count(), wait).toBe(1);
    await go.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { targetScrolls: number }).targetScrolls), wait).toBeGreaterThan(0);
    expect(await sortOrder(page)).toEqual(ids);
    expect(await h.documents.getDocument(projectId, h.actors.owner!)).toEqual(before);
    expect(await view(h, projectId)).toEqual(accepted);
    expect([...viewer.errors, ...errors]).toEqual([]);
  });
}, 180_000);

async function targetInViewport(target: Locator) {
  await expect.poll(() => target.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const bar = document.querySelector(".app-bar")!.getBoundingClientRect();
    return rect.top >= bar.bottom - 1 && rect.top < innerHeight && rect.bottom > bar.bottom;
  }), wait).toBe(true);
}

it("#1070 F6: provisional middle-token selection cannot start a discussion until restored", async () => {
  await withReview(async (h, { projectId, ids }, open) => {
    const { page, errors } = await open("editor");
    const before = await h.documents.getDocument(projectId, h.actors.owner!);
    const commentsBefore = await view(h, projectId);
    const original = before.document.activeDraft.blocks[0];
    if (original?.type !== "narration") throw new Error("Expected narration");
    const writes: string[] = [];
    page.on("request", request => {
      if (request.method() === "POST" && request.url().endsWith(url(projectId) + "/operations")) writes.push(request.url());
    });
    await page.locator("#open-sorting").click();
    const editable = (id: string) => rowOf(page, id).locator("[data-narration-editor]");
    const expand = async (id: string) => {
      const button = rowOf(page, id).getByRole("button", { name: /^Expand /u });
      if (await button.count()) await button.click();
      await editable(id).waitFor({ state: "visible", timeout: wait.timeout });
    };
    await expand(ids[0]!);
    const [result] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/sorting-trial") && response.request().method() === "POST", wait),
      selectWords(editable(ids[0]!), "extra ", 6),
    ]);
    await expectOk(result);
    const preview = await result.json() as { document: ScriptDocumentV2 };
    const changed = preview.document.activeDraft.blocks.find(row => row.id === original.id);
    if (changed?.type !== "narration") throw new Error("Expected preview narration");
    expect(changed.tokens[0]!.id).toBe(original.tokens[0]!.id);
    expect(changed.tokens.at(-1)!.id).toBe(original.tokens.at(-1)!.id);
    expect(changed.text).not.toBe(original.text);
    await expect.poll(() => page.locator("#sorting-undo").isEnabled(), wait).toBe(true);
    await expect.poll(() => editable(ids[0]!).innerText(), wait).toBe(changed.text);
    const addSelection = async (id: string) => {
      await selectWords(editable(id));
      await rowOf(page, id).locator("[data-comment-selection]:visible").click({ timeout: wait.timeout });
    };
    await addSelection(ids[0]!);
    await expect.poll(() => page.locator("#comments-feedback").innerText(), wait)
      .toContain("Select the target again after the script is synced.");
    expect(await panel(page).getByRole("textbox").count()).toBe(0);
    expect(await panel(page).locator("[data-comment-draft]").count()).toBe(0);
    expect(writes).toEqual([]);
    // Positive controls: an unchanged row in the same trial, then Undo of
    // the provisional edit. Both must permit the ordinary selection action.
    const unchanged = before.document.activeDraft.blocks.find(row => row.id === ids[1]);
    const trialUnchanged = preview.document.activeDraft.blocks.find(row => row.id === ids[1]);
    if (unchanged?.type !== "narration" || trialUnchanged?.type !== "narration") throw new Error("Expected unchanged narration");
    expect(trialUnchanged, "The positive control must be identical in value to its saved row").toEqual(unchanged);
    await expand(ids[1]!);
    expect(await editable(ids[1]!).innerText()).toBe(unchanged.text);
    const expectCreate = async (id: string) => {
      // Read only the synthetic fixture through the existing live/Sorting
      // inspection surface. Distinguish a value mismatch from serialization
      // order and a UI failure, without changing any capture behavior.
      const basis = await page.evaluate<{ saved: unknown; trial: unknown; sameEncoding: boolean }>(
        `import('/app.js').then(app => {
          const id = ${JSON.stringify(id)};
          const saved = app.currentLiveAuthoring().read().document.activeDraft.blocks.find(row => row.id === id);
          const trial = app.currentSortingTrial().document.activeDraft.blocks.find(row => row.id === id);
          return { saved, trial, sameEncoding: JSON.stringify(saved) === JSON.stringify(trial) };
        })`,
      );
      expect(basis.saved).toBeDefined();
      expect(basis.trial, "Positive control: live and trial row values").toEqual(basis.saved);
      await addSelection(id);
      await expect.poll(async () => ({
        post: await panel(page).getByRole("button", { name: "Post", exact: true }).isVisible(),
        feedback: await page.locator("#comments-feedback").innerText(),
      }), { ...wait, message: `Positive capture of unchanged/restored row (identical JSON encoding: ${basis.sameEncoding})` })
        .toEqual({ post: true, feedback: "" });
      expect(await panel(page).getByRole("textbox").count()).toBe(1);
    };
    await expectCreate(ids[1]!);
    await panel(page).getByRole("button", { name: "Cancel", exact: true }).click();
    await page.locator("#sorting-undo").click();
    await expand(ids[0]!);
    await expect.poll(() => editable(ids[0]!).innerText(), wait).toBe(original.text);
    await expectCreate(ids[0]!);
    expect(await panel(page).getByRole("button", { name: "Post", exact: true }).isEnabled()).toBe(true);
    expect(writes).toEqual([]);
    expect(await view(h, projectId)).toEqual(commentsBefore);
    expect(await h.documents.getDocument(projectId, h.actors.owner!)).toEqual(before);
    expect(errors).toEqual([]);
  });
}, 180_000);

it("#1070 F10: retained reply and mention survive Editor to Viewer discard", async () => {
  await withReview(async (h, { projectId, ids }, open) => {
    const { page, errors } = await open("editor");
    await commentOnRow(page, ids[0]!, "Existing discussion");
    const commentsBefore = await view(h, projectId);
    const thread = commentsBefore.threads[0]!;
    const before = await h.documents.getDocument(projectId, h.actors.owner!);
    const body = "Retained synthetic reply";
    const mention = () => panel(page).getByRole("checkbox", { name: h.actors.viewer!.principalId, exact: true });
    await panel(page).getByRole("textbox").fill(body);
    await mention().check();
    expect(await view(h, projectId)).toEqual(commentsBefore);
    const sessions = h.mode.sessions!;
    const originalLookup = sessions.session.bind(sessions);
    let arrived = false;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    sessions.session = async request => {
      if (new URL(request.url).pathname === "/authoring/projects/" + projectId + "/collaboration" &&
          request.headers.get("cookie") === h.cookies.editor) {
        arrived = true;
        await held;
      }
      return await originalLookup(request);
    };
    try {
      await rowOf(page, ids[1]!).locator("[data-narration-editor]").fill("Refused synthetic script edit");
      await expect.poll(() => arrived, wait).toBe(true);
      await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.editor!.principalId, "viewer");
    } finally {
      sessions.session = originalLookup;
      release();
    }
    await page.locator("#account-notice").waitFor({ state: "visible", timeout: wait.timeout });
    await expect.poll(() => page.locator("#account-panel").innerText(), wait).toContain("Viewer · read only");
    await expect.poll(() => page.locator("#open-comments").isVisible(), wait).toBe(false);
    expect(await page.locator("#comments-sidebar").isVisible()).toBe(false);
    expect(await view(h, projectId)).toEqual(commentsBefore);
    expect(await h.documents.getDocument(projectId, h.actors.owner!)).toEqual(before);
    await page.getByRole("button", { name: "Discard unsaved edits" }).click();
    await page.locator("#account-notice").waitFor({ state: "hidden", timeout: wait.timeout });
    expect(await page.locator('[contenteditable="true"]').count()).toBe(0);
    expect(await page.locator("#script-rows").innerText()).not.toContain("Refused synthetic script edit");
    await expect.poll(() => page.locator("#open-comments").isVisible(), wait).toBe(true);
    await openList(page);
    await panel(page).locator('[data-comment-thread="' + thread.id + '"]').click();
    await expect.poll(() => panel(page).getByRole("textbox").inputValue(), wait).toBe(body);
    await expect.poll(() => mention().isChecked(), wait).toBe(true);
    expect(await view(h, projectId)).toEqual(commentsBefore);
    const submit = panel(page).getByRole("button", { name: /^(Post reply|Confirm submission)$/u });
    await submit.click();
    await expect.poll(async () => (await view(h, projectId)).threads[0]?.messages.length, wait).toBe(2);
    expect((await view(h, projectId)).threads[0]!.messages[1]).toMatchObject({
      actorId: h.actors.editor!.principalId, body, mentionActorIds: [h.actors.viewer!.principalId],
    });
    expect(await h.documents.getDocument(projectId, h.actors.owner!)).toEqual(before);
    expect(errors).toEqual([]);
  });
}, 180_000);

it("#1070 F3/F11: saved row and section gaps navigate and remain readable when orphaned", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    const sectionId = randomUUID();
    const { projectId, ids } = await reviewProject(h, sectionId);
    const service = new ProjectCommentService(h.pool, h.auth);
    const rowThread = randomUUID(), sectionThread = randomUUID();
    for (const [index, threadId, afterBlockId, beforeBlockId, body] of [
      [0, rowThread, ids[5]!, ids[6]!, "Saved row gap"],
      [1, sectionThread, ids[6]!, sectionId, "Saved section gap"],
    ] as const) {
      await service.applyOperation(projectId, h.actors.owner!, {
        expectedCommentRevision: index, clientMutationId: randomUUID(), operation: {
          kind: "create", threadId, messageId: randomUUID(), body, mentionActorIds: [],
          anchor: { kind: "between_blocks", afterBlockId, beforeBlockId },
        },
      });
    }
    expect((await view(h, projectId)).threads.map(t => t.attachment.status)).toEqual(["attached", "attached"]);
    browser = await chromium.launch();
    const { page, errors } = await actor(browser, h, "editor", projectId);
    const heading = page.locator('.script-section-heading[data-section-id="' + sectionId + '"]');
    const row = rowOf(page, ids[6]!);
    const gap = (target: Locator) => target.getByRole("button", { name: "Gap discussion", exact: true });
    expect(await page.locator("#comments-sidebar").isVisible()).toBe(false);
    await expect.poll(() => gap(row).count(), wait).toBe(1);
    await expect.poll(() => gap(heading).count(), wait).toBe(1);
    await expect.poll(() => gap(row).isVisible(), wait).toBe(true);
    await expect.poll(() => gap(heading).isVisible(), wait).toBe(true);
    await gap(row).click();
    await expect.poll(() => page.locator("#comments-sidebar").isVisible(), wait).toBe(true);
    await expect.poll(() => panel(page).locator(".comments-panel__messages").isVisible(), wait).toBe(true);
    await expect.poll(() => panel(page).locator(".comments-panel__messages").innerText(), wait).toContain("Saved row gap");
    expect(await panel(page).locator("[data-discussion-heading]").innerText()).toBe("Gap before “Row 7 words”");
    await gap(heading).click();
    await expect.poll(() => page.locator("#comments-sidebar").isVisible(), wait).toBe(true);
    await expect.poll(() => panel(page).locator(".comments-panel__messages").isVisible(), wait).toBe(true);
    await expect.poll(() => panel(page).locator(".comments-panel__messages").innerText(), wait).toContain("Saved section gap");
    expect(await panel(page).locator("[data-discussion-heading]").innerText()).toBe("Gap before “Second act”");
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: width === 1280 ? 800 : 768 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await panel(page).getByRole("button", { name: "Go to target" }).click();
      await targetInViewport(heading);
    }
    await page.locator("#open-sorting").click();
    const previous = rowOf(page, ids[0]!);
    await previous.getByRole("button", { name: /^Expand/u }).click();
    const before = await sortOrder(page);
    await panel(page).getByRole("button", { name: "Go to target" }).click();
    await targetInViewport(heading);
    expect(await previous.getAttribute("class")).not.toContain("sorting-row--collapsed");
    expect(await sortOrder(page)).toEqual(before);
    expect(await page.locator("#sorting-undo").isEnabled()).toBe(false);
    await page.locator("#sorting-discard").click();
    await page.locator("#close-comments").click();
    await row.hover();
    await row.locator("[data-row-action-trigger]").click();
    await Promise.all([
      page.waitForEvent("dialog", wait).then(dialog => dialog.accept()),
      row.getByRole("menuitem", { name: "Delete row" }).click(),
    ]);
    await saved(page);
    await expect.poll(async () => (await view(h, projectId)).threads.map(t => t.attachment.status), wait).toEqual(["stale", "stale"]);
    await expect.poll(() => gap(heading).count(), wait).toBe(0);
    await openList(page);
    const orphaned = panel(page).locator('[data-comment-group="orphaned"]');
    await expect.poll(() => orphaned.count(), wait).toBe(1);
    if (await orphaned.getAttribute("aria-expanded") === "false") await orphaned.click();
    await panel(page).locator('[data-comment-thread="' + sectionThread + '"]').click();
    expect(await panel(page).locator(".comments-panel__messages").innerText()).toContain("Saved section gap");
    expect(await panel(page).getByRole("button", { name: "Go to target" }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 180_000);

it("#1070 F9: Sorting scrolls offscreen row and card discussions at both widths", async () => {
  await withSharedReview(async (h, { projectId, ids }, open) => {
    const { page, errors } = await open("editor");
    await commentOnRow(page, ids[8]!, "Far row");
    await openList(page);
    await commentOnCard(page, ids[9]!);
    await post(page, "Far card");
    const before = await h.documents.getDocument(projectId, h.actors.owner!);
    const threads = (await view(h, projectId)).threads;
    await openList(page);
    await page.locator("#open-sorting").click();
    await page.getByRole("button", { name: "Move Row 2 words up" }).click();
    const order = [ids[1], ids[0], ...ids.slice(2)];
    await expect.poll(() => sortOrder(page), wait).toEqual(order);
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: width === 1280 ? 800 : 768 });
      for (const thread of threads) {
        const anchor = thread.attachment.anchor;
        if (anchor.kind !== "block" && anchor.kind !== "card") throw new Error("Expected row or card");
        const row = rowOf(page, anchor.blockId);
        const target = anchor.kind === "card" ? row.locator(".visual-card").first() : row;
        await openList(page);
        await page.evaluate(() => window.scrollTo(0, 0));
        await panel(page).locator('[data-comment-thread="' + thread.id + '"]').click();
        await targetInViewport(target);
        expect(await row.evaluate(el => {
          const rect = el.getBoundingClientRect();
          return rect.top < innerHeight && rect.bottom > document.querySelector(".app-bar")!.getBoundingClientRect().bottom;
        })).toBe(true);
        expect(await row.getAttribute("class")).not.toContain("sorting-row--collapsed");
        expect(await sortOrder(page)).toEqual(order);
        expect(await page.locator("#sorting-undo").isEnabled()).toBe(true);
      }
    }
    expect(await h.documents.getDocument(projectId, h.actors.owner!)).toEqual(before);
    expect(errors).toEqual([]);
  });
}, 180_000);

it("#1070 F7: deleted deferred Sorting destination preserves the previously expanded row", async () => {
  await withSharedReview(async (h, { projectId, ids }, open) => {
    const { page, errors } = await open("editor");
    const owner = await open("owner");
    const target = ids[9]!, previous = ids[0]!;
    await commentOnRow(page, target, "Deleted target");
    const thread = (await view(h, projectId)).threads[0]!;
    await openList(page);
    await page.locator("#open-sorting").click();
    await page.getByRole("button", { name: "Move Row 2 words up" }).click();
    await expect.poll(() => sortOrder(page), wait).toEqual([ids[1], ids[0], ...ids.slice(2)]);
    const expand = rowOf(page, previous).getByRole("button", { name: /^Expand/u });
    if (await expand.count()) await expand.click();
    // Preserve the old attached view until the real rebase is released.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/sorting-trial", async route => { await gate; await route.continue(); });
    await page.route("**/comments*", async route => { await gate; await route.continue(); });
    try {
      const gone = rowOf(owner.page, target);
      await gone.hover();
      await gone.locator("[data-row-action-trigger]").click();
      await Promise.all([
        page.waitForRequest("**/sorting-trial", wait),
        owner.page.waitForEvent("dialog", wait).then(dialog => dialog.accept()),
        gone.getByRole("menuitem", { name: "Delete row" }).click(),
      ]);
      await expect.poll(() => page.locator("#sorting-status").innerText(), wait).toContain("Merging a collaborator");
      await panel(page).locator('[data-comment-thread="' + thread.id + '"]').click();
      expect(await panel(page).getByRole("button", { name: "Go to target" }).count()).toBe(1);
      expect(await rowOf(page, previous).getAttribute("class")).not.toContain("sorting-row--collapsed");
      expect(await rowOf(page, target).getAttribute("class")).toContain("sorting-row--collapsed");
    } finally {
      release();
      await page.unrouteAll({ behavior: "wait" });
    }
    await expect.poll(() => page.locator("#sorting-status").innerText(), wait).toContain("was merged into this trial");
    await expect.poll(() => rowOf(page, target).count(), wait).toBe(0);
    expect(await rowOf(page, previous).getAttribute("class")).not.toContain("sorting-row--collapsed");
    expect(await sortOrder(page)).toEqual([ids[1], ids[0], ...ids.slice(2, -1)]);
    await expect.poll(() => panel(page).getByRole("button", { name: "Go to target" }).count(), wait).toBe(0);
    expect(await panel(page).locator(".comments-panel__messages").innerText()).toContain("Deleted target");
    expect(await page.locator("#sorting-undo").isEnabled()).toBe(true);
    expect([...errors, ...owner.errors]).toEqual([]);
  });
}, 180_000);
