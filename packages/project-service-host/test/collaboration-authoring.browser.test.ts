import { randomUUID } from "node:crypto";
import { ProjectCollaborationService } from "@vera/project-collaboration";
import { chromium, type Browser, type Page } from "playwright";
import { expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
const sync = (page: Page) => page.locator(".collaboration-panel__sync");
const presence = (page: Page) => page.locator(".collaboration-panel__presence");
const narration = (page: Page) => page.locator("[data-narration-editor]").first();
const retry = (page: Page) => page.locator(".collaboration-panel__retry");
const saved = (page: Page) => expect.poll(() => page.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
const status = (page: Page, text: string) => expect.poll(() => sync(page).innerText(), { timeout: 15_000 }).toBe(text);
const peer = (page: Page, actor: string, activity: string) => expect.poll(() => presence(page).getAttribute("aria-label"),
  { timeout: 15_000 }).toContain(`${actor} ${activity}`);

// Use an actual insertion at a collapsed selection, as in the live authoring
// suite. Locator.fill replaces the entire contenteditable selection, which
// makes concurrent prepend/append operations competing whole-row replacements.
async function insertAt(page: Page, offset: number, text: string) {
  await narration(page).evaluate((root, edit) => {
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let remaining = edit.offset;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (remaining <= node.length) {
        document.getSelection()!.setBaseAndExtent(node, remaining, node, remaining);
        if (!document.execCommand("insertText", false, edit.text)) throw new Error("Chromium refused fixture insertion");
        return;
      }
      remaining -= node.length;
    }
    throw new Error("Fixture insertion is outside the narration row");
  }, { offset, text });
}

async function actorPage(browser: Browser, h: Fixture, who: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin,
    httpOnly: true, sameSite: "Strict" }]);
  await context.addInitScript(() => {
    const NativeSocket = window.WebSocket;
    window.WebSocket = class extends NativeSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        const disconnect = () => this.close();
        window.addEventListener("test-panel-disconnect", disconnect, { once: true });
        this.addEventListener("close", () => window.removeEventListener("test-panel-disconnect", disconnect));
      }
    };
  });
  const page = await context.newPage();
  const errors: string[] = [];
  const sockets = new Set<string>();
  let peak = 0;
  let opened = 0;
  page.on("pageerror", error => errors.push(error.message));
  page.on("websocket", socket => {
    if (!socket.url().endsWith("/collaboration")) return;
    const id = String(++opened);
    sockets.add(id);
    peak = Math.max(peak, sockets.size);
    socket.on("close", () => sockets.delete(id));
  });
  await page.goto(`${h.origin}/?project=${h.projectId}`);
  await status(page, "Synced");
  await saved(page);
  return { page, context, errors, sockets, peak: () => peak, opened: () => opened };
}

async function switchProject(page: Page, projectId: string, title: string) {
  await page.evaluate(id => {
    const input = document.querySelector<HTMLInputElement>("#open-script-link")!;
    input.value = id;
    input.form!.requestSubmit();
  }, projectId);
  await expect.poll(() => page.locator("#script-title").innerText(), { timeout: 15_000 }).toBe(title);
  await status(page, "Synced");
  await saved(page);
  expect(await page.locator(".collaboration-panel").count()).toBe(1);
}

it("#782 mounts verified presence, retries a server-refused edit, and recovers across projects and a host restart", async () => {
  const h = await accountFixture();
  let ownerBrowser: Browser | undefined;
  let editorBrowser: Browser | undefined;
  try {
    // Independent Chromium instances keep both real editing surfaces visible.
    ownerBrowser = await chromium.launch();
    editorBrowser = await chromium.launch();
    const owner = await actorPage(ownerBrowser, h, "owner");
    const editor = await actorPage(editorBrowser, h, "editor");
    const ownerId = h.actors.owner!.principalId;
    const editorId = h.actors.editor!.principalId;
    const first = narration(editor.page);
    const original = await first.innerText();
    await peer(owner.page, editorId, "is present");
    await peer(editor.page, ownerId, "is present");
    await first.focus();
    await editor.page.keyboard.press("End");
    await peer(owner.page, editorId, "is editing");
    const card = editor.page.locator("#script-rows .visual-card[data-slot-id]").first();
    const cardLabel = await card.getAttribute("aria-label");
    expect(cardLabel).toBeTruthy();
    await card.focus();
    await peer(owner.page, editorId, `selected ${cardLabel!}`);
    // Simulate an ordinary transient storage exception at the real service
    // boundary. The hub sends its real refused frame; no browser response is mocked.
    const refuse = vi.spyOn(ProjectCollaborationService.prototype, "applyUpdate")
      .mockRejectedValueOnce(new Error("Synthetic temporary storage failure"));
    const edit = original + " Retry from editor.";
    try {
      await insertAt(editor.page, original.length, " Retry from editor.");
      await status(editor.page, "Sync failed");
      expect(refuse).toHaveBeenCalledTimes(1);
      expect(await first.innerText()).toBe(edit);
      expect(await narration(owner.page).innerText()).toBe(original);
      expect(await retry(editor.page).isVisible()).toBe(true);
      expect(await editor.page.locator("#retry-save").isHidden()).toBe(true);
      expect(await editor.page.locator("#save-status").innerText()).not.toBe("Saved");
    } finally { refuse.mockRestore(); }
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await editor.page.setViewportSize(viewport);
      const button = (await retry(editor.page).boundingBox())!;
      expect(button.x).toBeGreaterThanOrEqual(0);
      expect(button.x + button.width).toBeLessThanOrEqual(viewport.width);
      expect(await editor.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      expect(await presence(editor.page).getAttribute("aria-label")).toContain(ownerId);
    }
    await retry(editor.page).click();
    await status(editor.page, "Synced");
    await saved(editor.page);
    await expect.poll(() => narration(owner.page).innerText()).toBe(edit);
    expect(await retry(editor.page).isHidden()).toBe(true);
    expect(editor.opened()).toBe(1);

    // A closed transport and actual offline browser keep local changes visible.
    await editor.context.setOffline(true);
    await editor.page.evaluate(() => window.dispatchEvent(new Event("test-panel-disconnect")));
    await status(editor.page, "Offline");
    await expect.poll(() => presence(owner.page).isHidden()).toBe(true);
    await insertAt(editor.page, edit.length, " Offline text.");
    await status(editor.page, "Offline · changes kept here");
    expect(await first.innerText()).toBe(edit + " Offline text.");
    await insertAt(owner.page, 0, "Peer text. ");
    await saved(owner.page);
    expect(await narration(owner.page).innerText()).toBe("Peer text. " + edit);
    await editor.context.setOffline(false);
    await status(editor.page, "Synced");
    await saved(editor.page);
    const combined = "Peer text. " + edit + " Offline text.";
    await expect.poll(() => narration(owner.page).innerText()).toBe(combined);
    await expect.poll(() => first.innerText()).toBe(combined);
    await expect.poll(() => presence(owner.page).getAttribute("aria-label")).toContain(editorId);
    await editor.page.locator("#undo").click();
    await expect.poll(() => narration(owner.page).innerText()).toBe("Peer text. " + edit);
    await saved(editor.page);
    const final = "Peer text. " + edit;
    const persisted = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(persisted.document.activeDraft.blocks[0]).toMatchObject({ text: final });

    const nextProject = randomUUID();
    const nextDocument = { ...h.document, id: randomUUID(), projectId: nextProject, title: "Another synthetic live script" };
    await h.documents.createProject(h.actors.editor!, { projectId: nextProject, title: nextDocument.title,
      clientRequestId: randomUUID(), document: nextDocument });
    for (let cycle = 0; cycle < 2; cycle++) {
      await switchProject(editor.page, nextProject, nextDocument.title);
      await expect.poll(() => presence(owner.page).isHidden()).toBe(true);
      expect(await presence(editor.page).isHidden()).toBe(true);
      await switchProject(editor.page, h.projectId, h.document.title);
      await peer(owner.page, editorId, "is present");
      await expect.poll(() => first.innerText()).toBe(final);
    }
    await expect.poll(() => editor.sockets.size).toBe(1);
    expect(editor.peak()).toBeLessThanOrEqual(2); // A closing socket may overlap its successor.
    expect(owner.opened()).toBe(1);

    // Two tabs of the same verified actor must not appear as two people.
    // Switch the active tab and observe real awareness from both connections.
    const secondTab = await editor.context.newPage();
    secondTab.on("pageerror", error => editor.errors.push(error.message));
    await secondTab.goto(`${h.origin}/?project=${h.projectId}`);
    await status(secondTab, "Synced");
    await saved(secondTab);
    await secondTab.bringToFront();
    await secondTab.locator("#script-rows .visual-card[data-slot-id]").first().focus();
    await peer(owner.page, editorId, "selected");
    const editorMentions = async () => (await presence(owner.page).getAttribute("aria-label") ?? "")
      .split(editorId).length - 1;
    expect(await editorMentions()).toBe(1);
    await editor.page.bringToFront();
    await first.focus();
    await editor.page.keyboard.press("End");
    await peer(owner.page, editorId, "is editing");
    expect(await editorMentions()).toBe(1);
    await secondTab.close();
    await peer(owner.page, editorId, "is editing");
    expect(await editorMentions()).toBe(1);
    await expect.poll(() => editor.sockets.size).toBe(1);
    expect(owner.opened()).toBe(1);
    expect([...owner.errors, ...editor.errors]).toEqual([]);
    await editor.context.close();
    await expect.poll(() => presence(owner.page).isHidden()).toBe(true);
    await owner.context.close();

    // Recreate the real host and collaboration service against the same
    // disposable database. A fresh browser must see the persisted head.
    await h.restart();
    const reopened = await actorPage(ownerBrowser, h, "owner");
    expect(await narration(reopened.page).innerText()).toBe(final);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(persisted);
    const viewer = await actorPage(editorBrowser, h, "viewer");
    await peer(reopened.page, h.actors.viewer!.principalId, "is present");
    expect(await viewer.page.locator('[contenteditable="true"]').count()).toBe(0);
    expect(await viewer.page.locator("#undo").isHidden()).toBe(true);
    expect(await retry(viewer.page).isHidden()).toBe(true);
    await viewer.page.locator("#script-rows .visual-card[data-slot-id]").first().focus();
    await peer(reopened.page, h.actors.viewer!.principalId, "selected");
    const response = await h.request(`/authoring/projects/${h.projectId}/members/${h.actors.viewer!.principalId}`,
      "owner", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: null }) });
    expect(response.status).toBe(200);
    await viewer.page.locator("#account-access-ended").waitFor({ state: "visible", timeout: 15_000 });
    expect(await viewer.page.locator(".collaboration-panel").count()).toBe(0);
    await expect.poll(() => presence(reopened.page).isHidden()).toBe(true);
    expect([...reopened.errors, ...viewer.errors]).toEqual([]);
  } finally {
    await Promise.all([ownerBrowser?.close(), editorBrowser?.close()]);
    await h.stop();
  }
}, 120_000);

it("#912 gives a refused reconnect exclusively to toolbar Retry and saves buffered text after recovery", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const owner = await actorPage(browser, h, "owner");
    const editor = await actorPage(browser, h, "editor");
    const first = narration(editor.page);
    const original = await first.innerText();
    const expected = original + " Buffered before reconnect.";
    const toolbar = editor.page.locator("#retry-save");
    const header = editor.page.locator("#save-status");
    let refused = 0;
    let allowed = 0;
    // Release the outage only when the actual toolbar click starts a ticket
    // request. An automatic retry after an inert click must not pass.
    await editor.page.evaluate(() => {
      Math.random = () => 0.99;
      let clicking = false;
      const button = document.querySelector("#retry-save")!;
      button.addEventListener("click", () => { clicking = true; }, { capture: true });
      button.addEventListener("click", () => { clicking = false; });
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        if (clicking && typeof input === "string" && input.endsWith("/collaboration-ticket")) {
          performance.mark("test-toolbar-retry-request");
        }
        return nativeFetch(input, init);
      };
    });
    await editor.page.route("**/authoring/projects/*/collaboration-ticket", async route => {
      const clicked = await editor.page.evaluate(() =>
        performance.getEntriesByName("test-toolbar-retry-request").length > 0);
      if (!clicked) {
        refused++;
        await route.fulfill({ status: 503, json: { error: "collaboration_unavailable" } });
      } else {
        allowed++;
        await route.continue();
      }
    });
    await editor.page.evaluate(() => window.dispatchEvent(new Event("test-panel-disconnect")));
    await status(editor.page, "Sync failed");
    expect(refused).toBeGreaterThan(0);
    expect(allowed).toBe(0);
    expect(await header.innerText()).toBe("sync failed");
    expect(await toolbar.isVisible()).toBe(true);
    expect(await retry(editor.page).isHidden()).toBe(true);
    await insertAt(editor.page, original.length, " Buffered before reconnect.");
    await expect.poll(() => first.innerText()).toBe(expected);
    await status(editor.page, "Sync failed");
    expect(await header.innerText()).toBe("sync failed");
    expect(await toolbar.isVisible()).toBe(true);
    expect(await retry(editor.page).isHidden()).toBe(true);
    expect(await narration(owner.page).innerText()).toBe(original);
    expect((await h.documents.getDocument(h.projectId, h.actors.owner!))
      .document.activeDraft.blocks[0]).toMatchObject({ text: original });
    expect(editor.opened()).toBe(1);
    const clicked = () => editor.page.evaluate(() =>
      performance.getEntriesByName("test-toolbar-retry-request").length > 0);
    // An automatic attempt may already be in flight. Keep the outage closed
    // until a real toolbar click starts a request, rather than racing its completion.
    await expect.poll(async () => {
      if (await clicked()) return true;
      await toolbar.click();
      return clicked();
    }, { timeout: 15_000 }).toBe(true);
    await status(editor.page, "Synced");
    await saved(editor.page);
    expect(allowed).toBe(1);
    expect(editor.opened()).toBe(2);
    expect(await toolbar.isHidden()).toBe(true);
    expect(await retry(editor.page).isHidden()).toBe(true);
    await expect.poll(() => narration(owner.page).innerText()).toBe(expected);
    expect((await h.documents.getDocument(h.projectId, h.actors.owner!))
      .document.activeDraft.blocks[0]).toMatchObject({ text: expected });
    expect(await first.innerText()).toBe(expected);
    expect([...owner.errors, ...editor.errors]).toEqual([]);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 60_000);
