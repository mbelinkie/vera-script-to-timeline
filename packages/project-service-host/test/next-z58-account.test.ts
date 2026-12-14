import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { ProjectCommentService } from "@vera/project-documents";
import { accountFixture } from "./account-fixture.js";

const lines = async (locator: { innerText(): Promise<string> }) => (await locator.innerText()).split("\n").filter(Boolean);

// DF-58 (#1165): a saved discussion opens from the Comments list on /next/ in
// r36's discussion view, and a reply is posted through the comment operations.
// The seeded gate browser is a local enrollment and cannot read comments, so
// this account session is where the discussion is rendered.
it("opens a saved discussion, keeps a draft, and posts a real reply at both sizes", async () => {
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
    await apply({ kind: "create", threadId: text, messageId: randomUUID(), body: "Do we have a shot of this?",
      mentionActorIds: [], anchor: { kind: "text", blockId: row.id, startTokenId: token.id, endTokenId: token.id } });
    await apply({ kind: "reply", threadId: text, messageId: randomUUID(), body: "Not yet.", mentionActorIds: [] });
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
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        if (request.method() !== "GET") writes.push({ method: request.method(), url: request.url(), body: request.postDataJSON() });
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
        await expect.poll(() => lines(discussion.locator("[data-cmt-msgs]")))
          .toEqual(expectedMessages);
        expect(await composer.inputValue()).toBe(draft);
        expect(await discussion.locator("[data-cmt-post]").getAttribute("aria-disabled")).toBe("false");
      }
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
}, 180_000);
