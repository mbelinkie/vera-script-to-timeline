import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type Request } from "playwright";
import { expect, it } from "vitest";
import { ProjectCommentService } from "@vera/project-documents";
import { accountFixture } from "./account-fixture.js";

const lines = async (locator: { innerText(): Promise<string> }) => (await locator.innerText()).split("\n").filter(Boolean);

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
        if (request.method() !== "GET") writes.push({ method: request.method(), url: request.url(), body: request.postDataJSON() });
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
      await page.goto(h.origin + "/next/?project=" + h.projectId + "&z11-state=comments");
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
      // Resolve is not wired yet: as designed, with the note on hover only.
      const resolve = discussion.locator("[data-cmt-resolve]");
      const note = () => resolve.evaluate(node => getComputedStyle(node, "::after").display);
      expect(await note()).toBe("none");
      for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
        await page.setViewportSize(size);
        const variant = size.width + "x" + size.height;
        const current = panel.locator("[data-z58-discussion]");
        await expect.poll(() => current.getAttribute("data-df-variant")).toBe(variant);
        expect(await current.locator("[data-cmt-composer]").inputValue()).toBe("Agreed.");
        if (process.env.Z58_SHOTS) {
          await mkdir(process.env.Z58_SHOTS, { recursive: true });
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await panel.locator("[data-z58-discussion]").screenshot({ path: `${process.env.Z58_SHOTS}/reply-${variant}.png` });
        }
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await panel.locator("[data-cmt-resolve]").hover();
      expect(await panel.locator("[data-cmt-resolve]").evaluate(node => getComputedStyle(node, "::after").content)).toBe('"Not available yet"');
      // Esc goes back to the list and keeps the draft (r36's hint line).
      await panel.locator("[data-cmt-composer]").focus();
      await page.keyboard.press("Escape");
      await expect.poll(() => panel.locator("[data-z58-discussion]").count()).toBe(0);
      expect(await panel.locator("[data-cmt-list]").isVisible()).toBe(true);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-cmt-item"))).toBe(text);
      await item.click();
      expect(await panel.locator("[data-cmt-composer]").inputValue()).toBe("Agreed.");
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
            const response = await route.fetch();
            const view = await response.json() as CommentPayload;
            await route.fulfill({ response, json: { ...view, documentRevision: view.documentRevision! + 1 } });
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
      expect(await resolved.locator("[data-cmt-status]").innerText()).toBe("Resolved");
      expect(await lines(resolved.locator("[data-cmt-msgs]"))).toEqual(["Settled note", "Resolved."]);
      expect(await resolved.locator("[data-cmt-resolve]").innerText()).toBe("Reopen");
      if (process.env.Z58_SHOTS) {
        for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
          await page.setViewportSize(size);
          await expect.poll(() => panel.locator("[data-z58-discussion]").getAttribute("data-df-variant")).toBe(size.width + "x" + size.height);
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await panel.locator("[data-z58-discussion]").screenshot({ path: `${process.env.Z58_SHOTS}/resolved-${size.width}x${size.height}.png` });
        }
      }
      expect(errors).toEqual([]);
      await context.close();
    } finally { await browser.close(); }
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  } finally { await h.stop(); }
}

it("retries a stale discussion reply once and shows the draft if both writes conflict", async () => {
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
      await page.context().addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11),
        url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      await page.goto(h.origin + "/next/?project=" + h.projectId + "&z11-state=comments");
      await page.locator(`[data-cmt-item="${threadId}"]`).click();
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
          await service.applyOperation(h.projectId, h.actors.owner!, {
            expectedCommentRevision: body.expectedCommentRevision!, clientMutationId: randomUUID(),
            operation: { kind: "reply", threadId, messageId: randomUUID(), body: "Other reply", mentionActorIds: [] },
          });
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
    } finally { await browser.close(); }
  } finally { await h.stop(); }
}, 90_000);

it("replays the exact request when Post is pressed again after losing the receipt", async () => {
  const h = await accountFixture();
  try {
    const threadId = randomUUID();
    const service = new ProjectCommentService(h.pool, h.auth);
    await service.applyOperation(h.projectId, h.actors.owner!, {
      expectedCommentRevision: 0, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId, messageId: randomUUID(), body: "First",
        mentionActorIds: [], anchor: { kind: "block", blockId: h.document.activeDraft.blocks[0]!.id } },
    });
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.context().addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11),
        url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      await page.goto(h.origin + "/next/?project=" + h.projectId + "&z11-state=comments");
      await page.locator(`[data-cmt-item="${threadId}"]`).click();
      const composer = page.locator("[data-cmt-composer]");
      const post = page.locator("[data-cmt-post]");
      const attempts: CommentPayload[] = [];
      await page.route("**/comments/operations", async route => {
        attempts.push(route.request().postDataJSON() as CommentPayload);
        if (attempts.length === 1) {
          // Even after an automatic retry, replay must keep the revision that actually committed.
          await service.applyOperation(h.projectId, h.actors.owner!, {
            expectedCommentRevision: 1, clientMutationId: randomUUID(),
            operation: { kind: "reply", threadId, messageId: randomUUID(), body: "Other", mentionActorIds: [] },
          });
        }
        if (attempts.length === 2) {
          await route.fetch();
          return await route.abort();
        }
        await route.continue();
      });
      await composer.fill("Once");
      await post.click();
      const alert = page.locator("[data-z58-discussion] [role=alert]");
      await alert.waitFor({ state: "visible" });
      expect(await composer.inputValue()).toBe("Once");
      const [response] = await Promise.all([page.waitForResponse("**/comments/operations"), post.click()]);
      expect(attempts[2]).toEqual(attempts[1]);
      expect(await response.json()).toMatchObject({ duplicateDelivery: true, commentRevision: 3 });
      await expect.poll(() => lines(page.locator("[data-cmt-msgs]"))).toEqual(["First", "Other", "Once"]);
      expect(attempts).toHaveLength(3);
      expect(await composer.inputValue()).toBe("");
      expect(await alert.count()).toBe(0);
    } finally { await browser.close(); }
  } finally { await h.stop(); }
}, 90_000);
