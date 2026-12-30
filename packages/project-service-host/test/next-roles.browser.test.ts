import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { ProjectCommentService } from "@vera/project-documents";
import { accountFixture, isPresenceTicket } from "./account-fixture.js";

// No routing stubs, URL role injection, local proof or simulated membership.
// Each context uses the fixture's real verified session and saved SQL membership.
it("DF-60 mounts all four roles and keeps the read-only History and comments usable at both sizes", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
    const checkpointId = randomUUID();
    await h.documents.createCheckpoint(h.projectId, h.actors.owner!, {
      checkpointId, clientMutationId: randomUUID(), sourceRevision: 0, name: "Before review",
    });
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, title: "Synthetic role review" } });
    const service = new ProjectCommentService(h.pool, h.auth);
    const threadId = randomUUID();
    await service.applyOperation(h.projectId, h.actors.owner!, {
      expectedCommentRevision: (await service.getComments(h.projectId, h.actors.owner!)).commentRevision,
      clientMutationId: randomUUID(),
      operation: { kind: "create", threadId, messageId: randomUUID(), body: "Review note",
        mentionActorIds: [], anchor: { kind: "block", blockId: h.document.activeDraft.blocks[0]!.id } },
    });
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const comments = await service.getComments(h.projectId, h.actors.owner!);
    const browser = await chromium.launch();
    try {
      for (const [who, label] of [["owner", "Producer"], ["editor", "Editor"],
        ["researcher", "Researcher · read only"], ["viewer", "Viewer · read only"]] as const) {
        const readOnly = who === "researcher" || who === "viewer";
        const page = await browser.newPage();
        try {
          await page.context().addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
            url: h.origin, httpOnly: true, sameSite: "Strict" }]);
          const unexpected: string[] = [];
          const scripts = new Set<string>();
          const classicViews = new Set(["/app.js", "/authoring.css", "/view.js", "/rows-editor.js",
            "/rows-editor.css", "/comments-composer.js", "/comments-panel.js", "/comments-panel.css",
            "/history-compare.js", "/history-compare.css", "/history-panel.js"]);
          let noteStyles = 0;
          page.on("request", request => {
            const url = new URL(request.url());
            if (url.origin === h.origin && (request.resourceType() === "script" || request.resourceType() === "stylesheet")) {
              scripts.add(url.pathname);
            }
            if (request.method() !== "GET" && !isPresenceTicket(request, h, who)) unexpected.push(request.url());
            if (new URL(request.url()).pathname === "/next/z60-read-only-note.generated.css") noteStyles += 1;
          });
          // The note's CSS loads once per page that shows it, before the note does, and never for a writer.
          const noteIsStyled = async (loaded = true) => {
            expect(noteStyles).toBe(readOnly && loaded ? 1 : 0);
            noteStyles = 0;
            if (readOnly) expect(await page.locator("[data-r32ro-note]").evaluate(el => getComputedStyle(el).backgroundColor))
              .toBe("rgb(247, 248, 249)");
          };
          for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
            const address = h.origin + "/?project=" + h.projectId;
            await page.setViewportSize(size);
            await page.goto(address + (readOnly ? "&panel=stash&role=producer" : ""));
            await page.locator('#next-frame[data-state="ready"]').waitFor();
            expect(await page.locator("#next-frame").getAttribute("data-project-id")).toBe(h.projectId);
            expect(await page.locator("[data-chip]").innerText()).toBe(label);
            // #1979: a signed-in Producer or Editor types here; the read-only roles still cannot.
            expect(await page.locator("[data-prose][contenteditable]").count()).toBe(readOnly ? 0 : 1);
            const note = page.locator("#next-side-panel > :first-child[data-r32ro-note]");
            expect(await page.locator("[data-r32ro-note]").count()).toBe(readOnly ? 1 : 0);
            if (readOnly) expect(await note.innerText()).toContain("You can browse, preview and comment.");
            await noteIsStyled();
            if (readOnly) {
              // #2229: Stash opens to read, whatever role the address claims, with no control that changes the script.
              expect(await page.locator("[data-undo],[data-otosort]").count()).toBe(0);
              expect(await page.locator("[data-cmt-stash]").count()).toBe(1);
              expect(await page.locator(["more", "done", "addsec", "addsplit", "secmorest", "secnote", "secclip", "xrestore"]
                .map(name => `[data-cmt-stash] [data-${name}]`).join(",")).count()).toBe(0);
            }
            await page.locator("[data-r32hist-btn]").click();
            const history = page.locator('[data-z62-history="available"]');
            await history.waitFor();
            // #1982: History opens in this same page, which already has the note's CSS.
            await noteIsStyled(false);
            expect(await history.locator('[data-z62-revision="1"]').count()).toBe(1);
            const checkpoint = history.locator(`[data-r32cp="${checkpointId}"]`);
            expect(await checkpoint.innerText()).toContain("Before review");
            // #896: Producer and Editor name and restore, only the Producer approves, and
            // the design gives the read-only roles none of these.
            const controls = [checkpoint.locator("[data-r32cp-restore]"), history.locator("#r32-cp-name"), history.locator("[data-r32cp-save]"),
              ...(who === "owner" ? [checkpoint.locator("[data-r32cp-approve]")] : [])];
            for (const control of controls) {
              if (readOnly) expect(await control.count()).toBe(0);
              else await expect.poll(() => control.isEnabled()).toBe(true);
            }
            expect(await history.locator("[data-r32cp-approve]").count()).toBe(who === "owner" ? 1 : 0);
            await checkpoint.locator("[data-r32cp-compare]").click();
            await expect.poll(() => history.locator("[data-z62-comparison]").innerText()).toContain("Revision 0 · Not approved → Current saved revision 1");
            await history.locator("[data-r32hist-close]").click();
            await page.goto(address + "&panel=comments");
            await page.locator('#next-frame[data-state="ready"]').waitFor();
            await noteIsStyled();
            expect(await note.count()).toBe(readOnly ? 1 : 0);
            await page.locator(`[data-cmt-item="${threadId}"]`).click();
            expect(await note.count()).toBe(readOnly ? 1 : 0);
            expect(await page.locator("[data-cmt-msgs]").innerText()).toContain("Review note");
            // #1278 r2: Resolve is for Producers and Editors; the read-only roles have no such button, and can still reply.
            const resolve = page.locator("[data-cmt-resolve]");
            expect(await resolve.count()).toBe(readOnly ? 0 : 1);
            if (!readOnly) expect(await resolve.getAttribute("aria-disabled")).toBe("false");
            expect(await page.locator("[data-cmt-composer]").isEditable()).toBe(true);
          }
          await page.setViewportSize({ width: 1280, height: 800 });
          // The layout switches a frame after the resize; the sidebar shows when it has.
          await page.locator('#next-side-panel[data-df-variant="1280x800"]').waitFor();
          expect(await page.locator('#next-side-panel > :first-child[data-r32ro-note][data-df-variant="1280x800"]').count())
            .toBe(readOnly ? 1 : 0);
          expect(await page.locator("[data-r32ro-note]").count()).toBe(readOnly ? 1 : 0);
          expect(unexpected).toEqual([]);
          // Real account navigation, saved History comparisons and discussions
          // must not load a classic view. Shared modules are ordinary assets.
          expect([...scripts].filter(path => classicViews.has(path))).toEqual([]);
          for (const path of ["/row-model.js", "/comment-model.js", "/history-comparison-model.js"]) {
            expect(scripts.has(path), path).toBe(true);
          }
        } finally { await page.context().close(); }
      }
      expect(await service.getComments(h.projectId, h.actors.owner!)).toEqual(comments);
      expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
      expect((await h.db.query("SELECT id FROM vera_project_write_sessions WHERE project_id=$1", [h.projectId])).rows).toEqual([]);
    } finally { await browser.close(); }
  } finally { await h.stop(); }
}, 180_000);
