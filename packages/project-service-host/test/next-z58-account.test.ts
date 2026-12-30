import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type Page, type Request, type Response } from "playwright";
import { expect, it } from "vitest";
import { ProjectCommentService } from "@vera/project-documents";
import type { CommentAnchorV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2 } from "@vera/contracts/v2";
import { accountFixture, holdCommentRefresh, isPresenceTicket } from "./account-fixture.js";
import { opened } from "./next-live-studio.js";

// The reply-loop fixtures are posted within the minute. Attribution and actions are checked separately.
const lines = async (locator: { innerText(): Promise<string> }) =>
  (await locator.innerText()).split("\n").filter(line => line && !["Unknown author", "Just now", "Edit", "Delete"].includes(line));

it("shows attribution during another person's reply and status changes, then on reload at both sizes", async () => {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    { owner: "Mira Lane", editor: "Jonah Reed" });
  await opened(h, async ({ rows, open }) => {
    const comments = new ProjectCommentService(h.pool, h.auth);
    const threadId = randomUUID();
    const at = (minute: number) => new Date(2026, 11, 15, 9, minute);
    // Give real saved events distinct times without waiting between browser actions.
    const nextEventAt = (minute: number) => h.db.exec(
      `ALTER TABLE stt_comment_events ALTER COLUMN created_at SET DEFAULT '${at(minute).toISOString()}'::timestamptz`);
    await nextEventAt(2);
    await comments.applyOperation(h.projectId, h.actors.owner!, { expectedCommentRevision: 0,
      clientMutationId: randomUUID(), operation: { kind: "create", threadId, messageId: randomUUID(), body: "Question",
        mentionActorIds: [], anchor: { kind: "block", blockId: rows[0] } } });
    const [reader, writer] = await Promise.all([
      open("viewer", "&panel=comments", page => page.clock.setFixedTime(at(20))), open("editor", "&panel=comments"),
    ]);
    const openThread = async (page: Page) => await page.locator(`[data-cmt-item="${threadId}"]`).click();
    const discussion = reader.locator(`[data-cmt-panel="${threadId}"]`);
    const chip = discussion.locator('[data-cmt-status="res"]');
    const messages = discussion.locator("[data-cmt-msgs] > div");
    const labels = () => messages.all().then(items => Promise.all(items.map(item =>
      item.locator(':scope > [data-df-node="0.0"] > [data-df-node]').evaluateAll(slots => slots.map(slot => slot.textContent)))));
    const reloadResolved = async () => {
      await reader.reload();
      await reader.locator('[data-cmt-grp="res"]').click();
      await openThread(reader);
    };
    await openThread(reader);
    await openThread(writer);
    const people = [["@Mira Lane", "Tue 09:02"], ["@Jonah Reed", "Tue 09:05"]];
    await expect.poll(labels).toEqual(people.slice(0, 1));
    await nextEventAt(5);
    await writer.locator("[data-cmt-composer]").fill("Answer");
    await writer.locator("[data-cmt-post]").click();
    await expect.poll(labels, { timeout: 10_000 }).toEqual(people);
    const statusButton = writer.locator("[data-cmt-resolve]");
    const eventLabels: string[][] = [];
    for (const [action, minute, time] of [["Resolve", 10, "Tue 09:10"], ["Reopen", 15, "Tue 09:15"],
      ["Resolve", 20, "Just now"]] as const) {
      await expect.poll(() => statusButton.innerText()).toBe(action);
      await nextEventAt(minute);
      await statusButton.click();
      eventLabels.push(["@Jonah Reed", time]);
      await expect.poll(labels, { timeout: 10_000 }).toEqual([...people, ...eventLabels]);
      expect(await chip.allInnerTexts()).toEqual(action === "Resolve" ? [`Resolved by @Jonah Reed · ${time}`] : []);
    }
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await reader.setViewportSize(viewport);
      await reloadResolved();
      expect(await discussion.getAttribute("data-df-variant")).toBe(`${viewport.width}x${viewport.height}`);
      expect(await chip.innerText()).toBe("Resolved by @Jonah Reed · Just now");
      expect(await labels()).toEqual([...people, ...eventLabels]);
      expect(await messages.locator("p").allInnerTexts()).toEqual(["Question", "Answer", "Resolved.", "Reopened.", "Resolved."]);
      expect(await discussion.innerText()).not.toContain(h.actors.editor!.principalId);
    }
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, null);
    await reloadResolved();
    expect(await chip.innerText()).toBe("Resolved by Unknown author · Just now");
    expect(await labels()).toEqual([people[0], ...[people[1]!, ...eventLabels].map(([, time]) => ["Unknown author", time])]);
  });
}, 90_000);

// #1562: a request-start event alone cannot distinguish a rejected mutation,
// a failed/stale readback, or a saved reply that never reaches the discussion.
// Keep only synthetic fixture IDs, revisions and statuses; no headers or cookies.
type CommentPayload = {
  projectId?: string; clientMutationId?: string; expectedCommentRevision?: number;
  commentRevision?: number; currentCommentRevision?: number; documentRevision?: number;
  duplicateDelivery?: boolean; error?: string;
  operation?: { kind?: string; threadId?: string; messageId?: string };
  threads?: { id: string; messages: { id: string }[] }[];
};
function commentEvidence(body: CommentPayload | null, threadId: string) {
  return {
    projectId: body?.projectId, clientMutationId: body?.clientMutationId,
    expectedCommentRevision: body?.expectedCommentRevision, commentRevision: body?.commentRevision,
    currentCommentRevision: body?.currentCommentRevision, documentRevision: body?.documentRevision,
    duplicateDelivery: body?.duplicateDelivery, error: body?.error,
    operation: body?.operation && { kind: body.operation.kind, threadId: body.operation.threadId,
      messageId: body.operation.messageId },
    messageIds: body?.threads?.find(thread => thread.id === threadId)?.messages.map(message => message.id),
  };
}

// DF-58 (#1165): a saved discussion opens from the Comments list on /next/ in
// r36's discussion view, and a reply is posted through the comment operations.
// The seeded gate browser is a local enrollment and cannot read comments, so
// this account session is where the discussion is rendered.
it("opens a saved discussion, keeps a draft, and posts a real reply at both sizes", () => replyLoop(), 180_000);

it.each(["failed", "rejected"] as const)("shows the saved third reply after a %s readback",
  fault => replyLoop(fault), 180_000);

async function replyLoop(fault?: "failed" | "rejected") {
  const h = await accountFixture();
  try {
    const row = h.document.activeDraft.blocks[0];
    if (row?.type !== "narration" || !row.tokens[0]) throw new Error("Expected saved narration");
    const token = row.tokens[0];
    const service = new ProjectCommentService(h.pool, h.auth);
    let revision = 0;
    type Operation = Parameters<ProjectCommentService["applyOperation"]>[2]["operation"];
    const apply = async (operation: Operation) => {
      await service.applyOperation(h.projectId, h.actors.owner!, {
        expectedCommentRevision: revision++, clientMutationId: randomUUID(), operation });
    };
    const [text, done] = [randomUUID(), randomUUID()];
    const initialMessageIds = [randomUUID(), randomUUID()] as const;
    await apply({ kind: "create", threadId: text, messageId: initialMessageIds[0], body: "Do we have a shot of this?",
      mentionActorIds: [], anchor: { kind: "text", blockId: row.id, startTokenId: token.id, endTokenId: token.id } });
    await apply({ kind: "reply", threadId: text, messageId: initialMessageIds[1], body: "Not yet.", mentionActorIds: [] });
    await apply({ kind: "create", threadId: done, messageId: randomUUID(), body: "Settled note",
      mentionActorIds: [], anchor: { kind: "block", blockId: row.id } });
    await apply({ kind: "resolve", threadId: done });
    const commentPath = "/authoring/projects/" + h.projectId + "/comments";
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await holdCommentRefresh(context);
      await context.addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11),
        url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      const errors: string[] = [];
      const writes: { method: string; url: string; body: unknown }[] = [];
      const trace = new Map<Request, {
        sequence: number; method: string; request?: ReturnType<typeof commentEvidence>;
        status?: number; response?: ReturnType<typeof commentEvidence>; bodyUnavailable?: boolean;
        failure?: string;
      }>();
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        if (request.method() !== "GET" && !isPresenceTicket(request, h, "owner")) writes.push({ method: request.method(), url: request.url(), body: request.postDataJSON() });
        const path = new URL(request.url()).pathname;
        if (path !== commentPath && path !== commentPath + "/operations") return;
        trace.set(request, { sequence: trace.size + 1, method: request.method(),
          ...(request.method() === "POST" && { request: commentEvidence(request.postDataJSON() as CommentPayload, text) }) });
      });
      page.on("response", response => {
        const event = trace.get(response.request());
        if (!event) return;
        event.status = response.status();
        // Observe the browser's own readback without inserting another GET
        // into the in-flight mutation or changing the tested synchronization.
        void response.json().then((body: CommentPayload | null) => {
          event.response = commentEvidence(body, text);
        }).catch(() => { event.bodyUnavailable = true; });
      });
      page.on("requestfailed", request => {
        const event = trace.get(request);
        if (event) event.failure = request.failure()?.errorText ?? "request failed";
      });
      await page.goto(h.origin + "/next/?project=" + h.projectId + "&panel=comments");
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      const panel = page.locator("[data-z45-comments-panel]");
      const item = panel.locator(`[data-cmt-item="${text}"]`);
      // A discussion this region opens is no longer "Not available yet".
      expect(await item.getAttribute("data-z45-unwired")).toBe(null);
      await item.click();
      const discussion = panel.locator(`[data-z58-discussion][data-cmt-panel="${text}"]`);
      await discussion.waitFor();
      expect(await panel.locator("[data-cmt-list]").isVisible()).toBe(false);
      const label = "Words in “" + row.text + "”";
      expect(await discussion.getAttribute("aria-label")).toBe("Discussion · " + label);
      expect(await lines(discussion)).toEqual(["‹ All comments", label.toUpperCase(), "“" + token.value + "”",
        "Do we have a shot of this?", "Not yet.", "Post", "Resolve", "⌘↵ posts · Esc closes and keeps your draft"]);
      // r36 cmOpenD: the composer takes focus.
      expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-cmt-composer"))).toBe(true);
      if (process.env.Z58_SHOTS) {
        await mkdir(process.env.Z58_SHOTS, { recursive: true });
        for (const size of [{ width: 1024, height: 768 }, { width: 1280, height: 800 }]) {
          await page.setViewportSize(size);
          await expect.poll(() => panel.locator("[data-z58-discussion]").getAttribute("data-df-variant")).toBe(size.width + "x" + size.height);
          await panel.locator("[data-z58-discussion]").screenshot({ path: `${process.env.Z58_SHOTS}/open-${size.width}x${size.height}.png` });
        }
      }
      const composer = discussion.locator("[data-cmt-composer]");
      expect(await composer.getAttribute("placeholder")).toBe("Reply…");
      expect(await discussion.locator("[data-cmt-post]").getAttribute("aria-disabled")).toBe("true");
      await composer.pressSequentially("Agreed.");
      await expect.poll(() => discussion.locator("[data-cmt-post]").getAttribute("aria-disabled")).toBe("false");
      expect(await discussion.locator("[data-cmt-discard]").innerText()).toBe("Discard draft");
      expect(await composer.inputValue()).toBe("Agreed.");
      await composer.evaluate(element => (element as HTMLTextAreaElement).setSelectionRange(1, 4, "backward"));
      const composerPlace = () => composer.evaluate(element => {
        const input = element as HTMLTextAreaElement;
        return [input === input.ownerDocument.activeElement, input.selectionStart, input.selectionEnd, input.selectionDirection];
      });
      const commentsChanged = () => page.locator("#next-frame").evaluate(frame =>
        frame.dispatchEvent(new CustomEvent("vera-comments-changed")));
      await commentsChanged();
      expect(await composerPlace()).toEqual([true, 1, 4, "backward"]);
      // Status is available to the verified owner without acquiring a lease on load.
      const resolve = discussion.locator("[data-cmt-resolve]");
      expect(await resolve.getAttribute("data-z58-unwired")).toBeNull();
      expect(await resolve.getAttribute("aria-disabled")).toBe("false");
      for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
        await composer.focus();
        await composer.evaluate(element => (element as HTMLTextAreaElement).setSelectionRange(1, 4, "backward"));
        await page.setViewportSize(size);
        const variant = size.width + "x" + size.height;
        const current = panel.locator("[data-z58-discussion]");
        await expect.poll(() => current.getAttribute("data-df-variant")).toBe(variant);
        expect(await current.locator("[data-cmt-composer]").inputValue()).toBe("Agreed.");
        expect(await composerPlace()).toEqual([true, 1, 4, "backward"]);
        if (process.env.Z58_SHOTS) {
          await mkdir(process.env.Z58_SHOTS, { recursive: true });
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await panel.locator("[data-z58-discussion]").screenshot({ path: `${process.env.Z58_SHOTS}/reply-${variant}.png` });
        }
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await panel.locator("[data-cmt-resolve]").hover();
      expect(await panel.locator("[data-cmt-resolve]").getAttribute("data-z58-unwired")).toBeNull();
      const backButton = discussion.locator("[data-cmt-close]");
      await backButton.focus();
      await commentsChanged();
      expect(await backButton.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
      // A deliberate move to the external comments toolbar is not a request to focus Reply again.
      const external = page.locator("[data-cmt-view-btn]");
      await external.focus();
      expect(await external.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
      await commentsChanged();
      expect(await external.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
      // A blank-page blur also clears the remembered control before a later refresh.
      await composer.focus();
      await composer.evaluate(element => (element as HTMLElement).blur());
      await commentsChanged();
      expect(await page.evaluate(() => !!document.activeElement?.closest("[data-z58-discussion]"))).toBe(false);
      // Esc goes back to the list and keeps the draft (r36's hint line).
      await panel.locator("[data-cmt-composer]").focus();
      await page.keyboard.press("Escape");
      await expect.poll(() => panel.locator("[data-z58-discussion]").count()).toBe(0);
      expect(await panel.locator("[data-cmt-list]").isVisible()).toBe(true);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-cmt-item"))).toBe(text);
      await page.keyboard.press("Enter");
      expect(await panel.locator("[data-cmt-composer]").inputValue()).toBe("Agreed.");
      expect(await composer.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
      expect(writes).toEqual([]);
      // ⌘↵ (Ctrl+Enter here) posts the trimmed draft as a reply.
      await panel.locator("[data-cmt-composer]").press("Control+Enter");
      await expect.poll(() => lines(panel.locator("[data-z58-discussion] [data-cmt-msgs]")))
        .toEqual(["Do we have a shot of this?", "Not yet.", "Agreed."]);
      expect(await panel.locator("[data-cmt-composer]").inputValue()).toBe("");
      expect(await panel.locator("[data-cmt-post]").getAttribute("aria-disabled")).toBe("true");
      expect(writes).toHaveLength(1);
      expect(new URL(writes[0]!.url).pathname).toBe(commentPath + "/operations");
      expect(writes[0]!.body).toMatchObject({ expectedCommentRevision: 4,
        operation: { kind: "reply", threadId: text, body: "Agreed.", mentionActorIds: [] } });
      const saved = await (await h.request(commentPath)).json() as { threads: { id: string; messages: { body: string }[] }[] };
      expect(saved.threads.find(thread => thread.id === text)!.messages.map(message => message.body))
        .toEqual(["Do we have a shot of this?", "Not yet.", "Agreed."]);
      // The list under it is the saved one again.
      await panel.locator("[data-cmt-close]").click();
      await expect.poll(() => item.innerText()).toBe(["Words in “" + row.text + "”", "“" + token.value + "”", "3 comments"].join("\n"));
      // A reply in flight must not clear a newer draft in the same discussion.
      await item.click();
      const expectedMessages = ["Do we have a shot of this?", "Not yet.", "Agreed."];
      for (const [sent, draft] of [["Second reply", "New unsent draft"], ["Third reply", "Third reply"]] as const) {
        if (fault && sent === "Third reply") {
          // Only disrupt the read after the real third POST. The service still saves the reply.
          await page.route("**/comments", async route => {
            if (fault === "failed") return await route.fulfill({ status: 503 });
            const response = await h.request(commentPath);
            expect(response.status).toBe(200);
            const view = await response.json() as CommentPayload;
            expect(view).toMatchObject({ commentRevision: 7, documentRevision: before.revision });
            // A read from before the reply cannot confirm it.
            await route.fulfill({ status: 200, json: { ...view, commentRevision: 6 } });
          }, { times: 1 });
        }
        await composer.fill(sent);
        let release!: () => void;
        const blocked = new Promise<void>(resolve => { release = resolve; });
        await page.route("**/comments/operations", async route => {
          await blocked;
          await route.continue();
        }, { times: 1 });
        try {
          await Promise.all([page.waitForRequest("**/comments/operations"), composer.press("Control+Enter")]);
          // A newly typed draft can have exactly the same text as the submitted one.
          await composer.fill("Editing the next reply");
          await composer.fill(draft);
        } finally { release(); }
        expectedMessages.push(sent);
        try {
          await expect.poll(() => lines(discussion.locator("[data-cmt-msgs]")))
            .toEqual(expectedMessages);
          expect(await composer.inputValue()).toBe(draft);
          expect(await discussion.locator("[data-cmt-post]").getAttribute("aria-disabled")).toBe("false");
        } catch (error) {
          // Only after the original assertion fails, independently ask the
          // service what was saved; do not mask the original assertion.
          const persisted = await h.request(commentPath, "owner", { signal: AbortSignal.timeout(5000) })
            .then(async response => ({ status: response.status,
              body: commentEvidence(await response.json() as CommentPayload, text) }))
            .catch(() => ({ unavailable: true }));
          const dom = await discussion.locator("[data-cmt-msgs]").innerText({ timeout: 1000 }).catch(() => null);
          console.error("Z58 reply evidence", JSON.stringify({ sent, draft, expectedMessages,
            network: [...trace.values()], persisted, dom, pageErrorCount: errors.length,
            composer: await composer.inputValue({ timeout: 1000 }).catch(() => null),
            alerts: await discussion.locator('[role="alert"]').allTextContents() }));
          throw error;
        }
      }
      if (fault) {
        const alert = discussion.locator('[role="alert"]');
        expect(await alert.isVisible()).toBe(true);
        expect(await alert.innerText()).toContain("Reply saved");
        expect(await alert.innerText()).toContain("refresh");
        await composer.press("Escape");
        await item.click();
        expect(await lines(discussion.locator("[data-cmt-msgs]"))).toEqual(expectedMessages);
        expect(await composer.inputValue()).toBe("Third reply");
      }
      // Three real mutations, not three matching strings or an implicit retry.
      expect(writes).toHaveLength(3);
      const submitted = writes.map(({ method, url, body }, index) => {
        expect(method).toBe("POST");
        expect(new URL(url).pathname).toBe(commentPath + "/operations");
        const payload = body as CommentPayload;
        expect(payload).toMatchObject({ expectedCommentRevision: 4 + index,
          operation: { kind: "reply", threadId: text, body: expectedMessages[index + 2], mentionActorIds: [] } });
        expect(payload.clientMutationId).toBeTypeOf("string");
        expect(payload.operation?.messageId).toBeTypeOf("string");
        return payload;
      });
      const postedIds = submitted.map(body => body.operation!.messageId);
      expect(new Set(submitted.map(body => body.clientMutationId)).size).toBe(3);
      expect(new Set([...initialMessageIds, ...postedIds]).size).toBe(5);
      const persistedResponse = await h.request(commentPath);
      expect(persistedResponse.status).toBe(200);
      const persisted = await persistedResponse.json() as {
        commentRevision: number;
        threads: { id: string; messages: { id: string; body: string }[] }[];
      };
      expect(persisted.commentRevision).toBe(7);
      const messages = persisted.threads.find(thread => thread.id === text)!.messages;
      expect(messages.map(message => message.id)).toEqual([...initialMessageIds, ...postedIds]);
      expect(messages.map(message => message.body)).toEqual(expectedMessages);
      await panel.locator("[data-cmt-close]").click();
      // A resolved thread shows its status and the order it was resolved in.
      await panel.locator('[data-cmt-grp="res"]').click();
      await panel.locator(`[data-cmt-item="${done}"]`).click();
      const resolved = panel.locator(`[data-z58-discussion][data-cmt-panel="${done}"]`);
      await resolved.waitFor();
      expect(await resolved.locator("[data-cmt-status]").innerText()).toMatch(/^Resolved by Unknown author · /u);
      expect(await lines(resolved.locator("[data-cmt-msgs]"))).toEqual(["Settled note", "Resolved."]);
      const reopen = resolved.locator("[data-cmt-resolve]");
      expect(await reopen.innerText()).toBe("Reopen");
      // A receipt without a verified readback blocks status changes across discussions.
      expect(await reopen.getAttribute("aria-disabled")).toBe(fault ? "true" : "false");
      const expectedFocus = fault ? resolved.locator("[data-cmt-composer]") : reopen;
      expect(await expectedFocus.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
      if (process.env.Z58_SHOTS && !fault) {
        for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
          await page.setViewportSize(size);
          await expect.poll(() => panel.locator("[data-z58-discussion]").getAttribute("data-df-variant")).toBe(size.width + "x" + size.height);
          await panel.locator("[data-z58-discussion]").screenshot({ path: `${process.env.Z58_SHOTS}/resolved-${size.width}x${size.height}.png` });
        }
      }
      expect(errors).toEqual([]);
      await context.close();
    } finally { await browser.close(); }
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  } finally { await h.stop(); }
}

async function withDiscussion(run: (page: Page,
  compete: (revision: number, body: string) => Promise<void>,
  request: Awaited<ReturnType<typeof accountFixture>>["request"]) => Promise<void>) {
  const h = await accountFixture();
  try {
    const row = h.document.activeDraft.blocks[0]!;
    const threadId = randomUUID();
    const service = new ProjectCommentService(h.pool, h.auth);
    await service.applyOperation(h.projectId, h.actors.owner!, {
      expectedCommentRevision: 0, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId, messageId: randomUUID(), body: "First",
        mentionActorIds: [], anchor: { kind: "block", blockId: row.id } },
    });
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await holdCommentRefresh(page.context());
      await page.context().addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11),
        url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      await page.goto(h.origin + "/next/?project=" + h.projectId + "&panel=comments");
      await page.locator(`[data-cmt-item="${threadId}"]`).click();
      await run(page, async (expectedCommentRevision, body) => {
        await service.applyOperation(h.projectId, h.actors.owner!, {
          expectedCommentRevision, clientMutationId: randomUUID(),
          operation: { kind: "reply", threadId, messageId: randomUUID(), body, mentionActorIds: [] },
        });
      }, h.request);
    } finally { await browser.close(); }
  } finally { await h.stop(); }
}

it("retries a stale discussion reply once and shows the draft if both writes conflict", async () => {
  await withDiscussion(async (page, compete) => {
    const composer = page.locator("[data-cmt-composer]");
    const attempts: CommentPayload[] = [];
    const statuses: number[] = [];
    page.on("response", response => {
      if (response.url().endsWith("/comments/operations")) statuses.push(response.status());
    });
    // Advance the real service revision immediately before selected browser writes.
    await page.route("**/comments/operations", async route => {
      const body = route.request().postDataJSON() as CommentPayload;
      attempts.push(body);
      if ([1, 3, 4].includes(attempts.length)) {
        await compete(body.expectedCommentRevision!, "Other reply");
      }
      if (attempts.length === 1) {
        await composer.fill("Editing the next reply");
        await composer.fill("Mine");
      }
      await route.continue();
    });
    await composer.fill("Mine");
    await composer.press("Control+Enter");
    const messages = page.locator("[data-cmt-msgs]");
    await expect.poll(() => lines(messages)).toEqual(["First", "Other reply", "Mine"]);
    expect(statuses).toEqual([409, 200]);
    expect(attempts[1]).toEqual({ ...attempts[0], expectedCommentRevision: 2 });
    expect(await composer.inputValue()).toBe("Mine");

    await composer.fill("Keep this draft");
    await composer.press("Control+Enter");
    const alert = page.locator("[data-z58-discussion] [role=alert]");
    await alert.waitFor({ state: "visible", timeout: 10_000 });
    expect(await alert.innerText()).toContain("Couldn’t post");
    expect(await composer.inputValue()).toBe("Keep this draft");
    expect(statuses).toEqual([409, 200, 409, 409]);
    expect(attempts[3]).toEqual({ ...attempts[2], expectedCommentRevision: 4 });
    await composer.press("Control+Enter");
    await expect.poll(() => lines(messages)).toEqual(["First", "Other reply", "Mine", "Other reply", "Other reply", "Keep this draft"]);
    expect(statuses).toEqual([409, 200, 409, 409, 200]);
    expect(attempts[4]).toEqual({ ...attempts[3], expectedCommentRevision: 5 });
    expect(await alert.count()).toBe(0);
    expect(await composer.inputValue()).toBe("");
  });
}, 90_000);

it("replays the exact request when Post is pressed again after losing the receipt", async () => {
  await withDiscussion(async (page, compete, request) => {
    const composer = page.locator("[data-cmt-composer]");
    const post = page.locator("[data-cmt-post]");
    const attempts: CommentPayload[] = [];
    let lostReceipt: unknown;
    await page.route("**/comments/operations", async route => {
      attempts.push(route.request().postDataJSON() as CommentPayload);
      if (attempts.length === 1) {
        // Even after an automatic retry, replay must keep the revision that actually committed.
        await compete(1, "Other");
      }
      if (attempts.length === 2) {
        const sent = route.request();
        const committed = await request(new URL(sent.url()).pathname, "owner", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: sent.postData(),
        });
        lostReceipt = await committed.json();
        return await route.abort();
      }
      await route.continue();
    });
    await composer.fill("Once");
    await post.click();
    const alert = page.locator("[data-z58-discussion] [role=alert]");
    await alert.waitFor({ state: "visible" });
    expect(lostReceipt).toMatchObject({ clientMutationId: attempts[1]!.clientMutationId,
      duplicateDelivery: false, commentRevision: 3 });
    expect(await composer.inputValue()).toBe("Once");
    const [response] = await Promise.all([page.waitForResponse("**/comments/operations"), post.click()]);
    expect(attempts[2]).toEqual(attempts[1]);
    expect(await response.json()).toMatchObject({ duplicateDelivery: true, commentRevision: 3 });
    await expect.poll(() => lines(page.locator("[data-cmt-msgs]"))).toEqual(["First", "Other", "Once"]);
    expect(attempts).toHaveLength(3);
    expect(await composer.inputValue()).toBe("");
    expect(await alert.count()).toBe(0);
  });
}, 90_000);

it("resolves and reopens through a lazy owner lease, preserves a draft, and reloads the saved status; Viewer cannot lease", async () => {
  const h = await accountFixture();
  try {
    const row = h.document.activeDraft.blocks[0]!;
    const threadId = randomUUID();
    const service = new ProjectCommentService(h.pool, h.auth);
    await service.applyOperation(h.projectId, h.actors.owner!, {
      expectedCommentRevision: 0, clientMutationId: randomUUID(),
      operation: {kind: "create", threadId, messageId: randomUUID(), body: "Status thread",
        mentionActorIds: [], anchor: {kind: "block", blockId: row.id}},
    });
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const path = "/authoring/projects/" + h.projectId;
    const address = h.origin + "/next/?project=" + h.projectId + "&panel=comments";
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({viewport: {width: 1280, height: 800}});
      await page.context().addCookies([{name:"qa_account", value:h.cookies.owner!.slice(11),
        url:h.origin, httpOnly:true, sameSite:"Strict"}]);
      const writes: {path:string; payload:unknown; leased:boolean}[] = [];
      page.on("request", request => {
        if (request.method() === "POST" && !isPresenceTicket(request, h, "owner")) writes.push({path:new URL(request.url()).pathname,
          payload:request.postDataJSON(), leased:!!request.headers()["x-vera-write-session"]});
      });
      await page.goto(address);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      const item = page.locator(`[data-cmt-item="${threadId}"]`);
      await item.click();
      const status = page.locator("[data-cmt-resolve]");
      const composer = page.locator("[data-cmt-composer]");
      const badge = page.locator("[data-cmt-view-btn]");
      expect(writes).toEqual([]);
      expect(await badge.getAttribute("aria-label")).toContain("1 active");
      await composer.fill("Keep this unsent draft");
      await status.click();
      await expect.poll(() => status.innerText()).toBe("Reopen");
      expect(await composer.inputValue()).toBe("Keep this unsent draft");
      expect(await lines(page.locator("[data-cmt-msgs]"))).toEqual(["Status thread", "Resolved."]);
      expect(await badge.getAttribute("aria-label")).toContain("0 active");
      expect(writes).toHaveLength(2);
      expect(writes[0]).toEqual({path:path+"/write-session",payload:{},leased:false});
      expect(writes[1]).toMatchObject({path:path+"/comments/operations", leased:true,
        payload:{expectedCommentRevision:1,operation:{kind:"resolve",threadId}}});
      await page.setViewportSize({width:1024,height:768});
      await expect.poll(() => page.locator("[data-z58-discussion]").getAttribute("data-df-variant")).toBe("1024x768");
      expect(await composer.inputValue()).toBe("Keep this unsent draft");
      await page.locator("[data-cmt-close]").click();
      await page.locator('[data-cmt-grp="res"]').click();
      await item.click();
      expect(await composer.inputValue()).toBe("Keep this unsent draft");
      expect(await composer.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
      expect(writes).toHaveLength(2);
      // This test deliberately discards the unsent draft on reload.
      page.once("dialog", async dialog => { expect(dialog.type()).toBe("beforeunload"); await dialog.accept(); });
      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      expect(await badge.getAttribute("aria-label")).toContain("0 active");
      await page.locator('[data-cmt-grp="res"]').click();
      await item.click();
      expect(await status.innerText()).toBe("Reopen");
      const statusFocused = () => status.evaluate(element => element === element.ownerDocument.activeElement);
      expect(await statusFocused()).toBe(true);
      expect(await status.evaluate(element => getComputedStyle(element).outlineStyle)).toBe("solid");
      expect(await composer.inputValue()).toBe("");
      await page.setViewportSize({width:1280,height:800});
      await expect.poll(() => page.locator("[data-z58-discussion]").getAttribute("data-df-variant")).toBe("1280x800");
      expect(await statusFocused()).toBe(true);
      await page.locator("#next-frame").evaluate(frame => frame.dispatchEvent(new CustomEvent("vera-comments-changed")));
      expect(await statusFocused()).toBe(true);
      await page.locator("[data-cmt-close]").click();
      expect(await item.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
      await page.keyboard.press("Enter");
      expect(await statusFocused()).toBe(true);
      // Viewer can read the same resolved thread but cannot activate Reopen.
      const viewer = await browser.newPage();
      await viewer.context().addCookies([{name:"qa_account",value:h.cookies.viewer!.slice(11),
        url:h.origin,httpOnly:true,sameSite:"Strict"}]);
      const viewerWrites: string[] = [];
      viewer.on("request", request => { if(request.method() !== "GET" && !isPresenceTicket(request, h, "viewer")) viewerWrites.push(new URL(request.url()).pathname); });
      await viewer.goto(address);
      await viewer.locator('#next-frame[data-state="ready"]').waitFor();
      await viewer.locator('[data-cmt-grp="res"]').click();
      await viewer.locator(`[data-cmt-item="${threadId}"]`).click();
      // r2: Resolve, Reopen and Reattach are hidden from a Viewer, not greyed.
      expect(await viewer.locator("[data-cmt-resolve]").count()).toBe(0);
      expect(await viewer.locator("[data-cmt-composer]").evaluate(element => element === element.ownerDocument.activeElement)).toBe(true);
      expect(viewerWrites).toEqual([]);
      await viewer.context().close();
      expect(writes).toHaveLength(2);
      expect(await statusFocused()).toBe(true);
      await page.keyboard.press("Enter");
      await expect.poll(() => status.innerText()).toBe("Resolve");
      expect(await lines(page.locator("[data-cmt-msgs]"))).toEqual(["Status thread","Resolved.","Reopened."]);
      expect(await badge.getAttribute("aria-label")).toContain("1 active");
      expect(writes).toHaveLength(4);
      expect(writes[3]).toMatchObject({path:path+"/comments/operations", leased:true,
        payload:{expectedCommentRevision:2,operation:{kind:"reopen",threadId}}});
      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      await item.click();
      expect(await status.innerText()).toBe("Resolve");
      expect(await lines(page.locator("[data-cmt-msgs]"))).toEqual(["Status thread","Resolved.","Reopened."]);
      const persisted: unknown = await (await h.request(path+"/comments")).json();
      expect(persisted).toMatchObject({commentRevision:3,threads:[{id:threadId,resolved:false,
        history:[{kind:"create"},{kind:"resolve"},{kind:"reopen"}]}]});
      await page.context().close();
      expect(viewerWrites).toEqual([]);
      const denied = await h.request(path+"/comments/operations","viewer",{method:"POST",
        headers:{"content-type":"application/json"},body:JSON.stringify({expectedCommentRevision:3,
          clientMutationId:randomUUID(),operation:{kind:"resolve",threadId}})});
      expect(denied.status).toBe(403);
      const leaseDenied = await h.request(path+"/write-session","viewer",{method:"POST",
        headers:{"content-type":"application/json"},body:"{}"});
      expect(leaseDenied.status).toBe(403);
      expect(await (await h.request(path+"/comments")).json()).toEqual(persisted);
      expect(await h.documents.getDocument(h.projectId,h.actors.owner!)).toEqual(before);
    } finally { await browser.close(); }
  } finally { await h.stop(); }
}, 180_000);

// Real saved /next/ selections: exercise the browser's UTF-16 range, the
// collaboration ticket/socket, server-side relative proof, durable receipt,
// and readback; no stubbed selection or comment endpoint.
it("creates selected-word discussions as owner, Researcher and Viewer, reopens the exact active target, and refuses stale capture", async () => {
  const h = await accountFixture();
  const browser = await chromium.launch();
  try {
    // The base account fixture is intentionally a single word. Use a real saved
    // multiword document with repeated words so identity, not substring matching,
    // determines the anchor. Keep the original visual occurrence intact.
    const fixtureDocument = structuredClone(h.document);
    const row = fixtureDocument.activeDraft.blocks[0];
    if (row?.type !== "narration") throw new Error("Expected a narration fixture");
    row.text = "hello hello world again";
    row.tokens = [
      {id:randomUUID(),value:"hello",startOffset:0,endOffset:5},
      {id:randomUUID(),value:"hello",startOffset:6,endOffset:11},
      {id:randomUUID(),value:"world",startOffset:12,endOffset:17},
      {id:randomUUID(),value:"again",startOffset:18,endOffset:23},
    ];
    row.version++;
    await h.documents.putDocument(h.projectId,h.actors.owner!,{
      expectedRevision:0,clientMutationId:randomUUID(),document:fixtureDocument,
    });
    await h.addResearcher();
    const tokens = row.tokens;
    const path = "/authoring/projects/" + h.projectId;
    const address = h.origin + "/next/?project=" + h.projectId;
    const before = await h.documents.getDocument(h.projectId,h.actors.owner!);
    const view = async () => await (await h.request(path+"/comments")).json() as import("@vera/project-documents").CommentView;
    const operations: {payload: unknown; leased: boolean}[] = [];
    const otherWrites: string[] = [];
    const open = async (page: Page, token: typeof tokens[number], keyboard = false) => {
      // The narration renderer coalesces plain words into style runs; only
      // annotated words necessarily have data-w leaves. Select actual prose
      // by its saved UTF-16 offsets, including either occurrence of "hello".
      const prose = page.locator(`[data-prose="${row.id}"]`);
      await prose.scrollIntoViewIfNeeded();
      await prose.evaluate((el, {startOffset,endOffset,value,text}) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
          acceptNode: node => node.parentElement?.closest("[data-cap]")
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
        });
        const nodes: Text[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if ((node as Text).length) nodes.push(node as Text);
        }
        if (nodes.map(node=>node.data).join("") !== text) throw new Error("Rendered prose differs from saved text");
        const point = (offset: number, end: boolean): [Text,number] => {
          for (const node of nodes) {
            if (offset < node.length || (offset === node.length && (end || node === nodes.at(-1)))) return [node,offset];
            offset -= node.length;
          }
          throw new Error("Saved word offset outside rendered prose");
        };
        // Reverse native range, not an offset or anchor sent by a test port.
        const selection = document.getSelection()!;
        selection.setBaseAndExtent(...point(endOffset,true),...point(startOffset,false));
        if (selection.toString() !== value) throw new Error("Native range does not select the saved word");
        el.dispatchEvent(new MouseEvent("mouseup",{bubbles:true}));
      }, {startOffset:token.startOffset,endOffset:token.endOffset,value:token.value,text:row.text});
      const button = page.locator('[data-cmt-selbtn="comment"]');
      await button.waitFor();
      expect(await button.getAttribute("data-z51-unwired")).toBe(null);
      if (keyboard) {
        await button.focus();
        await page.keyboard.press("Enter");
      } else await button.click();
      await page.locator("[data-z58-discussion]").waitFor();
    };
    for (const [index,who] of ["owner","researcher","viewer"].entries()) {
      const token = tokens[index]!;
      const page = await browser.newPage({viewport:index===0?{width:1280,height:800}:{width:1024,height:768}});
      await page.context().addCookies([{name:"qa_account",value:h.cookies[who]!.slice(11),url:h.origin,httpOnly:true,sameSite:"Strict"}]);
      const commentStyles: string[] = [];
      page.on("request",request=>{
        const pathname = new URL(request.url()).pathname;
        if (/^\/next\/z45-[^/]*\.css$/u.test(pathname)) commentStyles.push(pathname);
        if (request.method() === "GET") return;
        if (pathname === path+"/comments/operations") operations.push({payload:request.postDataJSON(),leased:!!request.headers()["x-vera-write-session"]});
        else otherWrites.push(pathname);
      });
      const isTicket = (response: Response) =>
        response.ok() && new URL(response.url()).pathname === path + "/collaboration-ticket";
      await Promise.all([page.waitForResponse(isTicket), page.goto(address)]);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      // Capture opens one connection of its own. #1982: going from Library to Comments
      // keeps the page's, with its presence, so nothing connects a second time.
      let tickets = 0;
      page.on("response", response => { if (isTicket(response)) tickets++; });
      expect(commentStyles).toEqual([]);
      await open(page,token,who!=="owner");
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      await page.waitForTimeout(1_000);
      expect(tickets).toBe(1);
      // Library loaded no Comments CSS; opening Comments in this same page loads
      // each file once, and the panel, its header and the read-only note are painted.
      expect([...commentStyles].sort()).toEqual(["/next/z45-comments-header.generated.css",
        "/next/z45-comments-list.generated.css", "/next/z45-comments.css"]);
      expect(await page.locator("[data-z45-comments-panel]").evaluate(panel => [getComputedStyle(panel).backgroundColor,
        getComputedStyle(panel.querySelector("[data-cmt-side-close]")!).paddingLeft,
        ...[...panel.querySelectorAll("[data-r32ro-note]")].map(note => getComputedStyle(note).backgroundColor)]))
        .toEqual(["rgb(251, 251, 250)", "6px", ...(who === "owner" ? [] : ["rgb(247, 248, 249)"])]);
      expect(operations).toHaveLength(index);
      expect(await page.locator("[data-cmt-panel]").getAttribute("data-cmt-panel")).toBe("new");
      expect(await page.locator("[data-cmt-echo]").innerText()).toBe("“"+token.value+"”");
      expect(await page.locator("[data-cmt-resolve]").count()).toBe(0);
      // #1979: a signed-in Producer types here; a Researcher and a Viewer still cannot.
      expect(await page.locator("[data-prose][contenteditable]").count()).toBe(who==="owner"?1:0);
      await page.locator("[data-cmt-composer]").fill("Selected "+who);
      await page.locator("[data-cmt-post]").click();
      await expect.poll(()=>page.locator("[data-cmt-msgs]").innerText(),{timeout:20_000}).toContain("Selected "+who);
      const saved = await view();
      const thread = saved.threads.find(t=>t.messages.some(m=>m.body==="Selected "+who))!;
      const anchor = {kind:"text",blockId:row.id,startTokenId:token.id,endTokenId:token.id};
      expect(thread.attachment).toMatchObject({anchor,status:"attached",quotedText:token.value});
      expect(operations[index]).toMatchObject({leased:false,payload:{expectedCommentRevision:index,
        operation:{kind:"create",threadId:thread.id,anchor,anchorCapture:{projectId:h.projectId,documentRevision:before.revision,
          anchor,liveText:{quote:token.value,startRelative:expect.any(String) as unknown,endRelative:expect.any(String) as unknown,characterDigest:expect.stringMatching(/^[a-f0-9]{64}$/u) as unknown}}}}});
      expect(await page.locator("[data-cmt-panel]").getAttribute("data-cmt-panel")).toBe(thread.id);
      expect(thread.messages[0]?.actorId).toBe(h.actors[who]!.principalId);
      if (who!=="owner") {
        expect(await page.locator("[data-undo],[data-otosort]").count()).toBe(0);
        expect(await page.locator("[data-cmt-resolve]").count()).toBe(0);
      }
      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      await page.locator(`[data-cmt-item="${thread.id}"]`).click();
      expect(await page.locator("[data-cmt-msgs]").innerText()).toContain("Selected "+who);
      await page.locator("[data-cmt-close]").click();
      // One open thread per type (r2, decision 21): these words already have a comment, so it is
      // greyed out here and "Also on these words" opens it.
      await open(page,token);
      expect(await page.locator("[data-cmt-panel]").getAttribute("data-cmt-panel")).toBe("new");
      expect(await page.locator('[data-cmt-typeopt="ordinary"]').getAttribute("aria-disabled")).toBe("true");
      expect(await page.locator('[data-cmt-typeopt="citation"]').getAttribute("aria-checked")).toBe("true");
      await page.locator(`[data-cmt-also-go="${thread.id}"]`).click();
      expect(await page.locator("[data-cmt-panel]").getAttribute("data-cmt-panel")).toBe(thread.id);
      expect(operations).toHaveLength(index+1);
      if (who==="viewer") {
        await page.locator("[data-cmt-close]").click();
        await open(page,tokens[3]!);
        expect(await page.locator("[data-cmt-panel]").getAttribute("data-cmt-panel")).toBe("new");
        await page.locator("[data-cmt-composer]").fill("Keep stale draft");
        // Another actor changes the saved basis after the original live capture.
        await h.documents.putDocument(h.projectId,h.actors.owner!,{expectedRevision:before.revision,
          clientMutationId:randomUUID(),document:{...before.document,title:"Changed basis after capture"}});
        const refused = page.waitForResponse(response=>response.url().endsWith("/comments/operations") && response.request().method()==="POST");
        await page.locator("[data-cmt-post]").click();
        const rejected = await refused;
        expect(rejected.status()).toBe(409);
        // Replacing the saved document also advances the comment CAS. The
        // rejection occurs before the anchor check, so read the newer basis
        // without attaching it to the old page or attempting a new write.
        expect(await rejected.json()).toEqual({error:"version_conflict",currentCommentRevision:4});
        await expect.poll(()=>page.locator("[data-z58-discussion] [role=alert]").innerText()).toContain("The script changed. Copy your draft, reload and select the words again.");
        expect(await page.locator("[data-cmt-composer]").inputValue()).toBe("Keep stale draft");
        const after = await view();
        expect(after.documentRevision).toBe(before.revision+1);
        expect(after.commentRevision).toBe(4);
        expect(after.threads).toHaveLength(3);
        expect(operations).toHaveLength(4);
      }
      await page.context().close();
    }
    expect(otherWrites.every(p=>p===path+"/collaboration-ticket")).toBe(true);
    expect(operations.every(operation=>!operation.leased)).toBe(true);
  } finally { await browser.close(); await h.stop(); }
},180_000);

it("opens saved card, gap, orphan and resolved orphan discussions at both sizes", async () => {
  const h = await accountFixture();
  try {
    const document = structuredClone(h.document);
    const first = document.activeDraft.blocks[0];
    if (first?.type !== "narration" || !first.primaryVisualSequence?.slots[0] || !first.tokens[0])
      throw new Error("Expected the saved word and visual fixture");
    const second: NarrationBlockV2 = {
      ...structuredClone(first),id:randomUUID(),orderKey:"b0",text:"Other row",
      tokens:[{id:randomUUID(),value:"Other",startOffset:0,endOffset:5},
        {id:randomUUID(),value:"row",startOffset:6,endOffset:9}],
      primaryVisualSequence:{id:randomUUID(),version:1,slots:[{
        id:randomUUID(),kind:"content",version:1,relation:{kind:"base"},
        boundaryBefore:{kind:"row_start"},payload:{kind:"on_camera",presenterChoiceId:null},
        playoutPolicy:"match_structural_interval",
      }]},
    };
    document.activeDraft.blocks.push(second);
    await h.documents.putDocument(h.projectId,h.actors.owner!,{
      expectedRevision:0,clientMutationId:randomUUID(),document,
    });
    const service = new ProjectCommentService(h.pool,h.auth);
    let revision = 0;
    const create = async (anchor: CommentAnchorV2, body: string) => {
      const threadId = randomUUID();
      await service.applyOperation(h.projectId,h.actors.owner!,{
        expectedCommentRevision:revision++,clientMutationId:randomUUID(),
        operation:{kind:"create",threadId,messageId:randomUUID(),body,mentionActorIds:[],anchor},
      });
      return threadId;
    };
    const card = await create({kind:"card",blockId:first.id,cardId:first.primaryVisualSequence.slots[0].id},"Card note");
    const gap = await create({kind:"between_blocks",afterBlockId:first.id,beforeBlockId:second.id},"Gap note");
    const word = {kind:"text",blockId:first.id,startTokenId:first.tokens[0].id,endTokenId:first.tokens[0].id} as const;
    const orphan = await create(word,"Original word note");
    const resolved = await create(word,"Resolved original note");
    await service.applyOperation(h.projectId,h.actors.owner!,{
      expectedCommentRevision:revision++,clientMutationId:randomUUID(),operation:{kind:"resolve",threadId:resolved},
    });
    first.text = "changed";
    first.tokens = [{id:randomUUID(),value:"changed",startOffset:0,endOffset:7}];
    first.version++;
    await h.documents.putDocument(h.projectId,h.actors.owner!,{
      expectedRevision:1,clientMutationId:randomUUID(),document,
    });
    const view = await service.getComments(h.projectId,h.actors.owner!);
    expect(view.threads.find(t=>t.id===orphan)?.attachment).toMatchObject({status:"stale",quotedText:"hello"});
    expect(view.threads.find(t=>t.id===resolved)?.attachment).toMatchObject({status:"stale",quotedText:"hello"});
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.context().addCookies([{name:"qa_account",value:h.cookies.owner!.slice(11),url:h.origin,httpOnly:true,sameSite:"Strict"}]);
      const address = h.origin+"/next/?project="+h.projectId+"&panel=comments";
      for (const size of [{width:1280,height:800},{width:1024,height:768}]) {
        await page.setViewportSize(size);
        await page.goto(address);
        await page.locator('#next-frame[data-state="ready"]').waitFor();
        for (const [id,body,context,group] of [
          [card,"Card note","Footage",""],
          [gap,"Gap note","Other row",""],
          [orphan,"Original word note","hello","orph"],
          [resolved,"Resolved original note","hello","res"],
        ] as const) {
          if (group) await page.locator(`[data-cmt-grp="${group}"]`).click();
          const item = page.locator(`[data-cmt-item="${id}"]`);
          expect(await item.getAttribute("data-z45-unwired")).toBeNull();
          await item.click();
          const panel = page.locator(`[data-cmt-panel="${id}"]`);
          await panel.waitFor();
          expect(await panel.locator("[data-cmt-echo]").innerText()).toContain(context);
          expect(await panel.locator("[data-cmt-msgs]").innerText()).toContain(body);
          if (group) expect(await panel.locator("[data-cmt-loc]").innerText()).toContain("edited");
          if (group === "res") expect(await panel.locator("[data-cmt-status]").innerText()).toContain("Resolved");
          await panel.locator("[data-cmt-close]").click();
        }
      }
      expect(await service.getComments(h.projectId,h.actors.owner!)).toEqual(view);
    } finally { await browser.close(); }
  } finally { await h.stop(); }
},180_000);
