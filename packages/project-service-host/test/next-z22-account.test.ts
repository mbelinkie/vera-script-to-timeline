import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { ProjectCommentService } from "@vera/project-documents";
import { accountFixture, holdCommentRefresh, isPresenceTicket } from "./account-fixture.js";

it("renders persisted authorized Viewer text highlights at both sizes without writes", async () => {
  const h = await accountFixture();
  try {
    const row = h.document.activeDraft.blocks[0];
    if (row?.type !== "narration" || !row.tokens[0]) throw new Error("Expected saved narration");
    const first = row.tokens[0];
    const last = row.tokens[1] ?? first;
    const threadId = randomUUID();
    const service = new ProjectCommentService(h.pool, h.auth);
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    await service.applyOperation(h.projectId, h.actors.owner!, {
      expectedCommentRevision: 0, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId, messageId: randomUUID(), body: "Synthetic private text",
        mentionActorIds: [], anchor: { kind: "text", blockId: row.id,
          startTokenId: first.id, endTokenId: last.id } },
    });
    const commentPath = "/authoring/projects/" + h.projectId + "/comments";
    const savedComments: unknown = await (await h.request(commentPath)).json();
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await holdCommentRefresh(context);
      await context.addCookies([{ name: "qa_account", value: h.cookies.viewer!.slice(11),
        url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      const requests: { method: string; url: string }[] = [];
      const errors: string[] = [];
      const comments: number[] = [];
      page.on("request", request => { if (!isPresenceTicket(request, h, "viewer")) requests.push({ method: request.method(), url: request.url() }); });
      page.on("pageerror", error => errors.push(error.message));
      page.on("response", response => {
        if (response.url() === h.origin + commentPath) comments.push(response.status());
      });
      const url = h.origin + "/next/?project=" + h.projectId;
      await page.goto(url);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      const prose = page.locator('[data-prose="' + row.id + '"]');
      const highlight = prose.locator('[data-z22-highlight][data-cmt-hl="' + threadId + '"]');
      for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
        await page.setViewportSize(size);
        const variant = size.width + "x" + size.height;
        await highlight.first().waitFor();
        await expect.poll(() => highlight.first().getAttribute("data-df-variant")).toBe(variant);
        expect(await prose.textContent()).toBe(row.text);
        expect(await prose.evaluate((paragraph, tokens) => {
          const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
          let start = 0;
          let node = walker.nextNode();
          return tokens.map(token => {
            while (node && start + (node.textContent ?? "").length <= token.startOffset) {
              start += (node.textContent ?? "").length;
              node = walker.nextNode();
            }
            return node?.textContent?.slice(token.startOffset - start, token.endOffset - start);
          });
        }, row.tokens)).toEqual(row.tokens.map(token => token.value));
        expect((await highlight.allTextContents()).join("")).toBe(row.text.slice(first.startOffset, last.endOffset));
        expect(await highlight.evaluateAll(nodes => nodes.every(node =>
          getComputedStyle(node).backgroundColor !== "rgba(0, 0, 0, 0)" &&
          node.getBoundingClientRect().height > 0))).toBe(true);
        // r2 (#1278): marked words open their thread, as one control for the whole stretch.
        expect(await highlight.evaluateAll(nodes => nodes.map(node => [node.getAttribute("role"), node.getAttribute("tabindex")])))
          .toEqual([["button", "0"], ...Array<null[]>(await highlight.count() - 1).fill([null, null])]);
        expect(await prose.locator("button,input,[contenteditable]").count()).toBe(0);
      }
      expect(comments).toEqual([200]);
      expect(requests.every(request => request.method === "GET" && new URL(request.url).origin === h.origin)).toBe(true);
      expect(errors).toEqual([]);
      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      expect((await highlight.allTextContents()).join("")).toBe(row.text.slice(first.startOffset, last.endOffset));
      expect(comments).toEqual([200, 200]);
      expect(requests.every(request => request.method === "GET" && new URL(request.url).origin === h.origin)).toBe(true);
      const outsiderContext = await browser.newContext();
      await outsiderContext.addCookies([{ name: "qa_account", value: h.cookies.outsider!.slice(11),
        url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      const outsider = await outsiderContext.newPage();
      await outsider.goto(url);
      await outsider.locator('#next-frame[data-state="error"]').waitFor();
      expect(await outsider.locator("[data-z22-highlight], [data-z22-cap]").count()).toBe(0);
      expect((await h.request(commentPath,"outsider")).status).toBe(403);
      await outsiderContext.close();
      await context.close();
    } finally { await browser.close(); }
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
    expect(await (await h.request(commentPath)).json()).toEqual(savedComments);
    expect((await h.db.query("SELECT id FROM vera_project_write_sessions WHERE project_id=$1", [h.projectId])).rows).toEqual([]);
  } finally { await h.stop(); }
}, 120_000);
