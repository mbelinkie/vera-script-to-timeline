import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { ProjectCommentService } from "@vera/project-documents";
import { accountFixture, isPresenceTicket } from "./account-fixture.js";

// DF-45 (#1156): the Comments panel on /next/ lists an authorized reader's saved
// threads in r36's words. The seeded gate browser is a local enrollment and
// cannot read comments, so this is where real threads are rendered.
it("lists saved threads as r36 does at both sizes, without writes", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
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
    const [text, whole, done] = [randomUUID(), randomUUID(), randomUUID()];
    await apply({ kind: "create", threadId: whole, messageId: randomUUID(), body: "Whole row note",
      mentionActorIds: [], anchor: { kind: "block", blockId: row.id } });
    await apply({ kind: "create", threadId: text, messageId: randomUUID(), body: "First private message",
      mentionActorIds: [], anchor: { kind: "text", blockId: row.id, startTokenId: token.id, endTokenId: token.id } });
    await apply({ kind: "reply", threadId: text, messageId: randomUUID(), body: "A reply", mentionActorIds: [] });
    await apply({ kind: "create", threadId: done, messageId: randomUUID(), body: "Settled note",
      mentionActorIds: [], anchor: { kind: "block", blockId: row.id } });
    await apply({ kind: "resolve", threadId: done });
    const commentPath = "/authoring/projects/" + h.projectId + "/comments";
    const savedComments: unknown = await (await h.request(commentPath)).json();
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await context.addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11),
        url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      const requests: { method: string; url: string }[] = [];
      const errors: string[] = [];
      page.on("request", request => { if (!isPresenceTicket(request, h, "owner")) requests.push({ method: request.method(), url: request.url() }); });
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(h.origin + "/next/?project=" + h.projectId + "&panel=comments");
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      const panel = page.locator("[data-z45-comments-panel]");
      const ids = () => panel.locator("[data-cmt-item]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-cmt-item")));
      const label = "“" + row.text + "”";
      // Opening the panel focuses the first thread, as r36's cmToggleView does.
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-cmt-item"))).toBe(text);
      for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
        await page.setViewportSize(size);
        const variant = size.width + "x" + size.height;
        await expect.poll(() => panel.locator("[data-cmt-list]").getAttribute("data-df-variant")).toBe(variant);
        expect(await panel.evaluate(node => getComputedStyle(node).backgroundColor)).toBe("rgb(251, 251, 250)");
        expect(await ids()).toEqual([text, whole]);
        const first = panel.locator(`[data-cmt-item="${text}"]`);
        expect(await first.innerText()).toBe(["Words in " + label, "“" + token.value + "”", "2 comments"].join("\n"));
        expect(await first.getAttribute("aria-label")).toBe("Words in " + label + ". 2 comments.");
        expect(await panel.locator(`[data-cmt-item="${whole}"]`).innerText())
          .toBe(["Whole row · " + label, "Whole row note", "1 comment"].join("\n"));
        expect(await panel.locator('[data-cmt-group="active"]').getAttribute("aria-label")).toBe("Active, 2");
        expect(await page.evaluate(() => document.activeElement?.getAttribute("data-cmt-item"))).toBe(text);
        // Only the focused thread has r36's focus ring; the others are as the design draws them.
        const outline = (selector: string) => panel.locator(selector).evaluate(node => getComputedStyle(node).outlineStyle);
        expect(await outline(`[data-cmt-item="${text}"]`)).toBe("solid");
        expect(await outline(`[data-cmt-item="${whole}"]`)).toBe("none");
        const note = (selector: string) => panel.locator(selector).evaluate(node => {
          const style = getComputedStyle(node, "::after");
          return style.content === '"Not available yet"' ? style.display : "none";
        });
        expect(await note(`[data-cmt-item="${whole}"]`)).toBe("none");
        // Opening the panel focuses the first thread without a "Not available yet" note:
        // the note is for hover and the reader's own keyboard focus.
        expect(await note(`[data-cmt-item="${text}"]`)).toBe("none");
        // A thread on words or a whole row opens its discussion (DF-58), so it has no note;
        // Close now performs view-only navigation (#2227).
        await panel.locator(`[data-cmt-item="${whole}"]`).hover();
        expect(await note(`[data-cmt-item="${whole}"]`)).toBe("none");
        await panel.locator("[data-cmt-side-close]").hover();
        expect(await note("[data-cmt-side-close]")).toBe("none");
        await page.mouse.move(0, 0);
        if (process.env.Z45_SHOTS) {
          await mkdir(process.env.Z45_SHOTS, { recursive: true });
          await panel.screenshot({ path: `${process.env.Z45_SHOTS}/account-${variant}.png` });
        }
      }
      // Keyboard focus on the now-wired Close must not show the unavailable note.
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-cmt-item"))).toBe(whole);
      const noteOn = (selector: string) => panel.locator(selector).evaluate(node => getComputedStyle(node, "::after").content);
      expect(await noteOn(`[data-cmt-item="${whole}"]`)).not.toBe('"Not available yet"');
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-cmt-side-close"))).toBe(true);
      expect(await noteOn("[data-cmt-side-close]")).not.toBe('"Not available yet"');
      // Clicking a blank part of the page leaves the panel; a resize does not pull focus back.
      await page.mouse.click(5, 790);
      await page.setViewportSize({ width: 1024, height: 768 });
      await expect.poll(() => panel.locator("[data-cmt-list]").getAttribute("data-df-variant")).toBe("1024x768");
      expect(await page.evaluate(() => document.activeElement?.closest("[data-z45-comments-panel]") ?? null)).toBe(null);
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect.poll(() => panel.locator("[data-cmt-list]").getAttribute("data-df-variant")).toBe("1280x800");
      // Resolved starts collapsed; opening it is view state only.
      const resolved = panel.locator('[data-cmt-grp="res"]');
      expect(await resolved.getAttribute("aria-expanded")).toBe("false");
      expect(await resolved.innerText()).toBe("▸\nResolved\n1");
      await resolved.click();
      await expect.poll(() => panel.locator('[data-cmt-grp="res"]').getAttribute("aria-expanded")).toBe("true");
      expect(await panel.locator('[data-cmt-grp="res"]').innerText()).toBe("▾\nResolved\n1");
      expect(await ids()).toEqual([text, whole, done]);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-cmt-grp"))).toBe("res");
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect.poll(() => panel.locator("[data-cmt-list]").getAttribute("data-df-variant")).toBe("1280x800");
      expect(await ids()).toEqual([text, whole, done]);
      await panel.locator("[data-cmt-side-close]").click();
      await expect.poll(() => new URL(page.url()).searchParams.get("panel")).toBe("closed");
      await expect.poll(() => panel.count()).toBe(0);
      expect(errors).toEqual([]);
      expect(requests.every(request => request.method === "GET" && new URL(request.url).origin === h.origin)).toBe(true);
      await context.close();
      for (const who of ["researcher", "viewer"] as const) {
        const reader = await browser.newContext();
        try {
          await reader.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
            url: h.origin, httpOnly: true, sameSite: "Strict" }]);
          const readPage = await reader.newPage();
          const writes: string[] = [];
          readPage.on("request", request => {
            if (request.method() !== "GET" && !isPresenceTicket(request, h, who)) writes.push(request.url());
          });
          for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
            await readPage.setViewportSize(size);
            await readPage.goto(h.origin + "/next/?project=" + h.projectId + "&panel=comments");
            await readPage.locator('#next-frame[data-state="ready"]').waitFor();
            const list = readPage.locator("[data-z45-comments-panel]");
            expect(await list.locator("[data-cmt-item]").evaluateAll(nodes =>
              nodes.map(node => node.getAttribute("data-cmt-item")))).toEqual([text, whole]);
            await list.locator('[data-cmt-grp="res"]').click();
            expect(await list.locator("[data-cmt-item]").evaluateAll(nodes =>
              nodes.map(node => node.getAttribute("data-cmt-item")))).toEqual([text, whole, done]);
          }
          expect(writes).toEqual([]);
        } finally { await reader.close(); }
      }
    } finally { await browser.close(); }
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
    expect(await (await h.request(commentPath)).json()).toEqual(savedComments);
  } finally { await h.stop(); }
}, 120_000);
