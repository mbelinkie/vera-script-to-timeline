import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { Socket } from "node:net";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { ProjectCollaborationService } from "@vera/project-collaboration";
import { chromium, type Browser, type BrowserContext, type Page, type Request } from "playwright";
import { expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";

import { shareChromium, type ContextBrowser } from "./shared-chromium.js";

const launchShared = shareChromium();

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
const syncText = (page: Page) => page.locator(".collaboration-panel__sync")
  .evaluateAll(([label]) => label?.textContent);
const presence = (page: Page) => page.locator(".collaboration-panel__presence");
const narration = (page: Page) => page.locator("[data-narration-editor]").first();
const retry = (page: Page) => page.locator(".collaboration-panel__retry");
const saved = (page: Page) => expect.poll(() => page.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
const status = (page: Page, text: string) => expect.poll(() => syncText(page), { timeout: 15_000 }).toBe(text);
const peer = (page: Page, actor: string, activity: string) => expect.poll(() => presence(page).getAttribute("aria-label"),
  { timeout: 15_000 }).toContain(`${actor} ${activity}`);

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

// Use an actual insertion at a collapsed selection, as in the live authoring
// suite. Locator.fill replaces the entire contenteditable selection, which
// makes concurrent prepend/append operations competing whole-row replacements.
async function insertAt(page: Page, offset: number, text: string, row = 0) {
  await page.locator("[data-narration-editor]").nth(row).evaluate((root, edit) => {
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

async function actorContext(browser: ContextBrowser, h: Fixture, who: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin,
    httpOnly: true, sameSite: "Strict" }]);
  return context;
}

async function trackedPage(context: BrowserContext) {
  const page = await context.newPage();
  const errors: string[] = [];
  const sockets = new Set<string>();
  let peak = 0;
  let opened = 0;
  let tickets = 0;
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (request.url().endsWith("/collaboration-ticket")) tickets += 1; });
  page.on("websocket", socket => {
    if (!socket.url().endsWith("/collaboration")) return;
    const id = String(++opened);
    sockets.add(id);
    peak = Math.max(peak, sockets.size);
    socket.on("close", () => sockets.delete(id));
  });
  return { page, errors, sockets, peak: () => peak, opened: () => opened, tickets: () => tickets };
}

async function actorPage(browser: ContextBrowser, h: Fixture, who: string, projectId = h.projectId) {
  const context = await actorContext(browser, h, who);
  const tab = await trackedPage(context);
  await tab.page.goto(`${h.origin}/classic?project=${projectId}`);
  await status(tab.page, "Synced");
  await saved(tab.page);
  return { ...tab, context };
}

function actorSockets(h: Fixture, who: string) {
  const sockets = new Set<Socket>();
  h.host.server.on("upgrade", (request: IncomingMessage, socket: Duplex) => {
    if (request.headers.cookie !== h.cookies[who] || !(socket instanceof Socket)) return;
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  return sockets;
}

async function submitProject(page: Page, projectId: string) {
  await page.evaluate(id => {
    const input = document.querySelector<HTMLInputElement>("#open-script-link")!;
    input.value = id;
    input.form!.requestSubmit();
  }, projectId);
}

async function expectProject(page: Page, title: string) {
  await expect.poll(() => page.locator("#script-title").innerText(), { timeout: 10_000 }).toBe(title);
  await status(page, "Synced");
  await saved(page);
  expect(await page.locator(".collaboration-panel").count()).toBe(1);
}

async function addProject(h: Fixture, title: string, twoRows = false) {
  const projectId = randomUUID();
  const document = structuredClone(h.document);
  Object.assign(document, { id: randomUUID(), projectId, title });
  const first = document.activeDraft.blocks[0]!;
  if (twoRows && first.type === "narration") {
    const second: typeof first = { ...first, id: randomUUID(), orderKey: "a1",
      tokens: first.tokens.map(token => ({ ...token, id: randomUUID() })),
      primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{ id: randomUUID(), version: 1,
        kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
        payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval" }] } };
    document.activeDraft.blocks.push(second);
  }
  await h.documents.createProject(h.actors.owner!, { projectId, title, clientRequestId: randomUUID(), document });
  await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
  return projectId;
}

it("keeps the access-ended screen when removal aborts the first projection", async () => {
  const h = await accountFixture();
  const browser = await launchShared();
  const projectionGate = gate();
  try {
    const { page, errors, sockets } = await trackedPage(await actorContext(browser, h, "viewer"));
    await page.route("**/authoring/projection", async route => {
      await projectionGate.promise;
      await route.abort();
    });
    const projection = page.waitForRequest("**/authoring/projection");
    await page.goto(`${h.origin}/classic?project=${h.projectId}`);
    const request = await projection;
    await expect.poll(() => sockets.size).toBe(1);
    const failed = page.waitForEvent("requestfailed", candidate => candidate === request);
    expect((await h.request(`/authoring/projects/${h.projectId}/members/${h.actors.viewer!.principalId}`,
      "owner", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: null }) })).status).toBe(200);
    await page.locator("#account-access-ended").waitFor({ state: "visible" });
    projectionGate.release();
    await failed;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await page.locator("#authoring-view").isHidden()).toBe(true);
    expect(await page.locator("#script-rows [data-row-id]").count()).toBe(0);
    expect(await page.locator(".collaboration-panel").count()).toBe(0);
    await expect.poll(() => sockets.size).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    projectionGate.release();
    await browser.close();
    await h.stop();
  }
}, 90_000);

it("drops old presence and late projections when project opens overlap", async () => {
  const h = await accountFixture();
  const browser = await launchShared();
  const projectionGate = gate();
  try {
    const title = "Another synthetic live script";
    const nextProject = await addProject(h, title);
    const editor = await actorPage(browser, h, "editor");
    const nextProjection = (request: Request) => request.url().endsWith("/authoring/projection") &&
      (request.postDataJSON() as { document: { projectId: string } }).document.projectId === nextProject;
    await editor.page.route("**/authoring/projection", async route => {
      if (nextProjection(route.request())) await projectionGate.promise;
      await route.continue();
    });
    const initial = editor.page.waitForRequest(nextProjection);
    await submitProject(editor.page, nextProject);
    await initial;
    await expect.poll(() => editor.opened()).toBe(2);
    await submitProject(editor.page, h.projectId);
    await expect.poll(() => editor.opened()).toBe(3);
    await expectProject(editor.page, h.document.title);
    projectionGate.release();
    const owner = await actorPage(browser, h, "owner");
    await peer(owner.page, h.actors.editor!.principalId, "is present");
    expect(new URL(editor.page.url()).searchParams.get("project")).toBe(h.projectId);
    await expect.poll(() => editor.sockets.size).toBe(1);
    await submitProject(editor.page, nextProject);
    await expectProject(editor.page, title);
    await expect.poll(() => presence(owner.page).isHidden()).toBe(true);
    expect(await presence(editor.page).isHidden()).toBe(true);
    expect(editor.errors).toEqual([]);
  } finally {
    projectionGate.release();
    await browser.close();
    await h.stop();
  }
}, 90_000);

it.each(["blur", "peer redraw"])("clears selected card presence after %s", async loss => {
  const h = await accountFixture();
  const editorBrowser = await chromium.launch();
  const ownerBrowser = await chromium.launch();
  try {
    const projectId = await addProject(h, "Synthetic two-row script", true);
    const owner = await actorPage(ownerBrowser, h, "owner", projectId);
    const editor = await actorPage(editorBrowser, h, "editor", projectId);
    const editorId = h.actors.editor!.principalId;
    const card = editor.page.locator("#script-rows .visual-card[data-slot-id]").first();
    await card.focus();
    await peer(owner.page, editorId, "selected");
    if (loss === "blur") {
      await card.evaluate(root => (root as HTMLElement).blur());
    } else {
      const second = editor.page.locator("[data-narration-editor]").nth(1);
      await insertAt(owner.page, 0, "Peer changes row two. ", 1);
      await expect.poll(() => second.innerText()).toBe("Peer changes row two. hello");
      expect(await card.evaluate(root => document.activeElement === root)).toBe(false);
    }
    await peer(owner.page, editorId, "is present");
  } finally {
    await Promise.all([editorBrowser.close(), ownerBrowser.close()]);
    await h.stop();
  }
}, 90_000);

it("announces an accepted row edit from its verified actor even after they blur", async () => {
  const h = await accountFixture();
  const editorBrowser = await chromium.launch();
  const ownerBrowser = await chromium.launch();
  try {
    const owner = await actorPage(ownerBrowser, h, "owner");
    const editor = await actorPage(editorBrowser, h, "editor");
    const editorId = h.actors.editor!.principalId;
    const refuse = vi.spyOn(ProjectCollaborationService.prototype, "applyUpdate")
      .mockRejectedValueOnce(new Error("Synthetic temporary storage failure"));
    try {
      await insertAt(editor.page, 0, "Accepted edit. ");
      await status(editor.page, "Sync failed");
      await editor.page.locator("#script-title").focus();
      await peer(owner.page, editorId, "is present");
      expect(await narration(owner.page).innerText()).toBe("hello");
    } finally { refuse.mockRestore(); }
    const announcement = `${editorId} edited Accepted edit. hello · just now`;
    await retry(editor.page).click();
    await peer(owner.page, editorId, "edited Accepted edit. hello · just now");
    expect(await owner.page.locator(".collaboration-panel__live").textContent()).toContain(announcement);
    await peer(owner.page, editorId, "is present");
  } finally {
    await Promise.all([editorBrowser.close(), ownerBrowser.close()]);
    await h.stop();
  }
}, 90_000);

it("#782 mounts verified presence, retries a refused edit, and recovers two tabs across transport loss and host restart", async () => {
  const h = await accountFixture();
  const evidence = process.env.VERA_915_EVIDENCE_DIR;
  const editorWires = actorSockets(h, "editor");
  let ownerBrowser: Browser | undefined;
  let editorBrowser: Browser | undefined;
  try {
    if (evidence) await mkdir(evidence, { recursive: true });
    // Independent Chromium instances keep both real editing surfaces visible.
    ownerBrowser = await chromium.launch();
    editorBrowser = await chromium.launch({ channel: "chromium" });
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
      if (evidence) await editor.page.screenshot({ path: join(evidence, `${viewport.width}x${viewport.height}.png`) });
    }
    await retry(editor.page).click();
    await status(editor.page, "Synced");
    await saved(editor.page);
    await expect.poll(() => narration(owner.page).innerText()).toBe(edit);
    expect(await retry(editor.page).isHidden()).toBe(true);
    expect(editor.opened()).toBe(1);

    const second = await trackedPage(editor.context);
    await second.page.goto(`${h.origin}/classic?project=${h.projectId}`);
    await status(second.page, "Synced");
    // Playwright normally emulates document focus on every page. Use Chromium's
    // actual window focus so both tabs cannot report a foreground selection.
    for (const page of [editor.page, second.page]) {
      const cdp = await editor.context.newCDPSession(page);
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
    }
    await editor.page.bringToFront();
    await expect.poll(() => second.page.evaluate(() => document.hasFocus())).toBe(false);
    const restoreNetwork = gate();
    await editor.context.route("**/collaboration-ticket", async route => {
      await restoreNetwork.promise;
      await route.continue();
    });
    // Blackhole traffic to both tabs below WebSocket. With no incoming ping,
    // neither Chromium connection can pong. The host must detect the timeout.
    const outage = [...editorWires];
    expect(outage).toHaveLength(2);
    try {
      outage.forEach(socket => socket.cork());
      await expect.poll(() => editorWires.size, { timeout: 27_000 }).toBe(0);
      const offlineScreen = (page: Page) => page.evaluate(() => ({
        sync: document.querySelector(".collaboration-panel__sync")?.textContent,
        notice: document.querySelector<HTMLElement>("#account-notice")?.hidden ? null :
          document.querySelector("#account-notice-title")?.textContent,
        accessEnded: document.querySelector<HTMLElement>("#account-access-ended")?.hidden === false,
      }));
      await expect.poll(() => Promise.all([editor.page, second.page].map(offlineScreen)), { timeout: 15_000 }).toEqual([
        { sync: "Offline", notice: null, accessEnded: false },
        { sync: "Offline", notice: null, accessEnded: false },
      ]);
      await expect.poll(() => [editor.tickets(), second.tickets()]).toEqual([2, 2]);
      expect(editor.sockets.size + second.sockets.size).toBe(0);
      await expect.poll(() => presence(owner.page).isHidden()).toBe(true);
      await expect.poll(() => editor.page.evaluate(() => ({
        focused: document.hasFocus(),
        editable: Boolean(document.querySelector("[data-narration-editor]")),
      }))).toEqual({ focused: true, editable: true });
      await insertAt(editor.page, edit.length, " Offline text.");
      await status(editor.page, "Offline · changes kept here");
      expect(await first.innerText()).toBe(edit + " Offline text.");
      await insertAt(owner.page, 0, "Peer text. ");
      await saved(owner.page);
      expect(await narration(owner.page).innerText()).toBe("Peer text. " + edit);

      // Switch tabs back-to-back while both reconnect tickets are still in flight.
      await second.page.bringToFront();
      await second.page.locator("#script-rows .visual-card[data-slot-id]").first().focus();
      await editor.page.bringToFront();
      await first.focus();
      await editor.page.keyboard.press("End");
    } finally {
      restoreNetwork.release();
      outage.forEach(socket => socket.destroy());
    }
    // A background tab can process the ticket response later than the foreground
    // tab. Sample both panels without waiting for a locator to appear.
    await expect.poll(() => Promise.all([editor.page, second.page].map(syncText)), { timeout: 75_000 })
      .toEqual(["Synced", "Synced"]);
    await saved(editor.page);
    const combined = "Peer text. " + edit + " Offline text.";
    await expect.poll(() => first.innerText()).toBe(combined);
    await expect.poll(() => narration(owner.page).innerText()).toBe(combined);
    await expect.poll(() => narration(second.page).innerText()).toBe(combined);
    await expect.poll(() => presence(owner.page).getAttribute("aria-label")).toContain(editorId);
    const editorMentions = async () => (await presence(owner.page).getAttribute("aria-label") ?? "")
      .split(editorId).length - 1;
    expect(await editorMentions()).toBe(1);
    expect([editor.tickets(), second.tickets()]).toEqual([2, 2]);
    expect([editor.opened(), second.opened()]).toEqual([2, 2]);
    expect([editor.peak(), second.peak()]).toEqual([1, 1]);
    expect(editorWires.size).toBe(2);
    const recovery = [editor, second].map(tab => ({ ticketRequests: tab.tickets(), sockets: tab.opened(), peak: tab.peak() }));

    // A later card selection in the background tab must not survive the switch.
    await second.page.bringToFront();
    await second.page.locator("#script-rows .visual-card[data-slot-id]").first().focus();
    await editor.page.bringToFront();
    await expect.poll(() => second.page.evaluate(() => document.hasFocus())).toBe(false);
    await first.focus();
    await editor.page.keyboard.press("End");
    await peer(owner.page, editorId, "is editing");
    expect(await editorMentions()).toBe(1);
    await editor.page.locator("#script-title").focus();
    await peer(owner.page, editorId, "is present");
    await second.page.close();
    // Closing a tab can detach Playwright before its websocket close event.
    // The host socket set also proves cleanup after the browser target is gone.
    await expect.poll(() => [editor.sockets.size, editorWires.size]).toEqual([1, 1]);
    const socketsAfterTabClose = editorWires.size;
    await peer(owner.page, editorId, "is present");

    await editor.page.locator("#undo").click();
    await expect.poll(() => narration(owner.page).innerText()).toBe("Peer text. " + edit);
    await saved(editor.page);
    const final = "Peer text. " + edit;
    const persisted = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(persisted.document.activeDraft.blocks[0]).toMatchObject({ text: final });
    expect(owner.opened()).toBe(1);
    expect([...owner.errors, ...editor.errors, ...second.errors]).toEqual([]);
    await editor.context.close();
    await expect.poll(() => editorWires.size).toBe(0);
    const socketsAfterContextClose = editorWires.size;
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
    if (evidence) {
      await writeFile(join(evidence, "service-outcome.json"), JSON.stringify({
        persisted: { revision: persisted.revision, digest: persisted.digest, narration: final },
        sameHeadAfterRestart: true, viewerRemovalStatus: response.status,
        recovery, socketsAfterTabClose, socketsAfterContextClose,
      }, null, 2) + "\n");
    }
  } finally {
    await Promise.all([ownerBrowser?.close(), editorBrowser?.close()]);
    await h.stop();
  }
}, 300_000);

it("#912 gives a refused reconnect exclusively to toolbar Retry and saves buffered text after recovery", async () => {
  const h = await accountFixture();
  const editorWires = actorSockets(h, "editor");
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
    expect(editorWires.size).toBe(1);
    const [editorWire] = editorWires;
    editorWire!.destroy();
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

it("keeps toolbar Retry available after a refused reconnect with a blank project name", async () => {
  const h = await accountFixture();
  const ownerWires = actorSockets(h, "owner");
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const owner = await actorPage(browser, h, "owner");
    const toolbar = owner.page.locator("#retry-save");
    const header = owner.page.locator("#save-status");
    const title = owner.page.locator("#project-title");
    const savedTitle = (await h.documents.getProject(h.projectId, h.actors.owner!)).title;
    let refused = 0;
    let allowed = 0;
    await owner.page.evaluate(() => {
      Math.random = () => 0.99;
      let clicking = false;
      const button = document.querySelector("#retry-save")!;
      button.addEventListener("click", () => { clicking = true; }, { capture: true });
      button.addEventListener("click", () => { clicking = false; });
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        if (clicking && typeof input === "string" && input.endsWith("/collaboration-ticket")) {
          performance.mark("test-blank-name-toolbar-retry-request");
        }
        return nativeFetch(input, init);
      };
    });
    await owner.page.route("**/authoring/projects/*/collaboration-ticket", async route => {
      const clicked = await owner.page.evaluate(() =>
        performance.getEntriesByName("test-blank-name-toolbar-retry-request").length > 0);
      if (!clicked) {
        refused++;
        await route.fulfill({ status: 503, json: { error: "collaboration_unavailable" } });
      } else {
        allowed++;
        await route.continue();
      }
    });
    await title.fill("");
    await expect.poll(() => header.innerText()).toBe("Project name is required. Your change is unsaved.");
    expect(ownerWires.size).toBe(1);
    const [ownerWire] = ownerWires;
    ownerWire!.destroy();
    await status(owner.page, "Sync failed");
    expect(refused).toBeGreaterThan(0);
    expect(allowed).toBe(0);
    await expect.poll(() => header.innerText()).toBe("Project name is required. Your change is unsaved.");
    expect(await toolbar.isVisible()).toBe(true);
    expect(await retry(owner.page).isHidden()).toBe(true);
    const clicked = () => owner.page.evaluate(() =>
      performance.getEntriesByName("test-blank-name-toolbar-retry-request").length > 0);
    await expect.poll(async () => {
      if (await clicked()) return true;
      await toolbar.click();
      return clicked();
    }, { timeout: 15_000 }).toBe(true);
    await status(owner.page, "Synced");
    await expect.poll(() => header.innerText()).toBe("Project name is required. Your change is unsaved.");
    await expect.poll(() => owner.opened()).toBe(2);
    expect(allowed).toBe(1);
    expect(await title.inputValue()).toBe("");
    expect((await h.documents.getProject(h.projectId, h.actors.owner!)).title).toBe(savedTitle);
    expect(owner.errors).toEqual([]);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 60_000);

it("shows verified Script activity on /next/ and shares selections without editing", async () => {
  const h = await accountFixture();
  const browser = await chromium.launch();
  try {
    const viewer = await trackedPage(await actorContext(browser, h, "viewer"));
    const { page } = viewer;
    await page.goto(`${h.origin}/next/?project=${h.projectId}`);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    const chip = page.locator("[data-r32pres]");
    await expect.poll(() => viewer.sockets.size).toBe(1);
    expect(await chip.count()).toBe(0);
    const editor = await actorPage(browser, h, "editor");
    const name = "Member " + h.actors.editor!.principalId.slice(0, 8);
    const label = () => chip.getAttribute("aria-label", { timeout: 3000 });
    await expect.poll(label).toBe(name + " is present");
    await narration(editor.page).click();
    await expect.poll(label).toBe(name + " is editing row 1");
    await insertAt(editor.page, 0, "Accepted edit. ");
    await expect.poll(label).toBe(name + " edited row 1 · just now");
    await page.setViewportSize({ width: 1024, height: 768 });
    // Resizing replaces the header. Focus the chip in the new layout.
    await chip.and(page.locator('[data-df-variant="1024x768"] [tabindex="0"]')).focus();
    const tip = chip.getByRole("tooltip", { includeHidden: true });
    expect(await tip.textContent()).toBe(await label());
    await page.keyboard.press("Escape");
    expect(await tip.count()).toBe(0);
    expect(await chip.evaluate(node => node === document.activeElement)).toBe(true);
    await page.locator("[data-rowband]").first().click();
    await peer(editor.page, h.actors.viewer!.principalId, "selected");
    await editor.context.close();
    await expect.poll(() => chip.count()).toBe(0);
    expect(viewer.opened()).toBe(1);
    expect(viewer.errors).toEqual([]);
  } finally {
    await browser.close();
    await h.stop();
  }
}, 90_000);

it("shows three peers in /next/ presence and shrinks the additional count as they leave", async () => {
  const h = await accountFixture();
  const browser = await chromium.launch();
  try {
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.outsider!.principalId, "viewer");
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const url = `${h.origin}/next/?project=${h.projectId}`;
    const open = async (who: string) => {
      const context = await actorContext(browser, h, who);
      const tab = await trackedPage(context);
      await tab.page.goto(url);
      await tab.page.locator('#next-frame[data-state="ready"]').waitFor();
      await expect.poll(() => tab.sockets.size).toBe(1);
      return { ...tab, context };
    };
    const viewer = await open("viewer");
    const { page } = viewer;
    const chip = page.locator("[data-r32pres]");
    const more = chip.locator("[data-presence-more]");
    const avatar = chip.locator('[data-df-node="0.0.0"]');
    const label = () => chip.getAttribute("aria-label", { timeout: 3000 });
    const name = (who: string) => "Member " + h.actors[who]!.principalId.slice(0, 8);
    const peers = new Map<string, Awaited<ReturnType<typeof open>>>();
    async function expectPeers() {
      const expected = [...peers.keys()].map(who => name(who) + " is present").sort();
      await expect.poll(async () => (await label())?.split(" · ").sort()).toEqual(expected);
      const first = (await label())!.split(" · ")[0]!;
      expect(await avatar.textContent()).toBe(first.slice(7, 9).toUpperCase());
      expect(await chip.count()).toBe(1);
      if (peers.size > 1) {
        expect(await more.count()).toBe(1);
        expect(await more.textContent()).toBe("+" + (peers.size - 1));
        expect(await more.getAttribute("aria-hidden")).toBe("true");
        expect(await more.getAttribute("tabindex")).toBeNull();
      } else expect(await more.count()).toBe(0);
    }
    expect(await chip.count()).toBe(0);
    for (const who of ["owner", "editor", "outsider"]) {
      peers.set(who, await open(who));
      await expectPeers();
    }
    await page.setViewportSize({ width: 1024, height: 768 });
    // Resizing replaces the header. Focus the chip in the new layout, not the one about to go.
    await chip.and(page.locator('[data-df-variant="1024x768"] [tabindex="0"]')).focus();
    const tip = chip.getByRole("tooltip", { includeHidden: true });
    expect(await tip.textContent()).toBe(await label());
    await page.keyboard.press("Escape");
    expect(await tip.count()).toBe(0);

    // Remove the peer whose avatar is displayed first, not an arbitrary peer.
    const first = (await label())!.split(" · ")[0]!;
    const firstWho = [...peers.keys()].find(who => first === name(who) + " is present")!;
    for (const who of [firstWho, ...[...peers.keys()].filter(who => who !== firstWho)]) {
      const tab = peers.get(who)!;
      expect(tab.errors).toEqual([]);
      await tab.context.close();
      peers.delete(who);
      if (peers.size) await expectPeers();
      else await expect.poll(() => chip.count()).toBe(0);
    }
    expect(await more.count()).toBe(0);
    expect(await tip.count()).toBe(0);
    expect(viewer.opened()).toBe(1);
    expect(viewer.errors).toEqual([]);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  } finally {
    await browser.close();
    await h.stop();
  }
}, 90_000);

it("shows exact /next/ presence labels for a selected row and visual", async () => {
  const h = await accountFixture();
  const browser = await chromium.launch();
  try {
    const projectId = await addProject(h, "Synthetic selection labels", true);
    await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.viewer!.principalId, "viewer");
    const before = await h.documents.getDocument(projectId, h.actors.owner!);
    const url = `${h.origin}/next/?project=${projectId}`;
    const observer = await trackedPage(await actorContext(browser, h, "viewer"));
    const sender = await trackedPage(await actorContext(browser, h, "editor"));
    await observer.page.goto(url);
    await observer.page.locator('#next-frame[data-state="ready"]').waitFor();
    await sender.page.goto(url);
    await sender.page.locator('#next-frame[data-state="ready"]').waitFor();
    const chip = observer.page.locator("[data-r32pres]");
    const label = () => chip.getAttribute("aria-label", { timeout: 3000 });
    const name = "Member " + h.actors.editor!.principalId.slice(0, 8);
    await expect.poll(label).toBe(name + " is present");
    await sender.page.bringToFront();
    const rows = sender.page.locator("#next-page-scroller [data-rowband]");
    expect(await rows.count()).toBe(2);
    await rows.first().locator("[data-leftcell]").click();
    await expect.poll(label).toBe(name + " selected row 1");
    const second = rows.nth(1);
    await second.locator("[data-leftcell]").click();
    await expect.poll(label).toBe(name + " selected row 2");
    const visual = second.locator("[data-next-card-slot]");
    expect(await visual.count()).toBe(1);
    // Select the card by its non-editing title, not its centre (which can hit
    // Wide and deliberately save hand-set framing, #2547).
    await visual.getByText("On Camera", { exact: true }).click();
    await expect.poll(label).toBe(name + " selected visual 1 in row 2");
    await second.locator("[data-leftcell]").click();
    await expect.poll(label).toBe(name + " selected row 2");
    expect(sender.errors).toEqual([]);
    expect(observer.errors).toEqual([]);
    expect(await h.documents.getDocument(projectId, h.actors.owner!)).toEqual(before);
  } finally {
    await browser.close();
    await h.stop();
  }
}, 90_000);

it.each(["ordinary", "one 503", "one CSS 503"] as const)("reconnects /next/ presence after a role change that retains Script access (%s)", async failure => {
  const h = await accountFixture();
  const browser = await chromium.launch();
  try {
    const actorId = h.actors.editor!.principalId;
    const serverSockets = actorSockets(h, "editor");
    const editor = await trackedPage(await actorContext(browser, h, "editor"));
    const observer = await trackedPage(await actorContext(browser, h, "viewer"));
    const ticketBodies: unknown[] = [];
    editor.page.on("request", request => {
      if (request.url().endsWith("/collaboration-ticket")) ticketBodies.push(request.postDataJSON());
    });
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const url = `${h.origin}/next/?project=${h.projectId}`;
    await editor.page.goto(url);
    await editor.page.locator('#next-frame[data-state="ready"]').waitFor();
    await observer.page.goto(url);
    await observer.page.locator('#next-frame[data-state="ready"]').waitFor();
    const chip = observer.page.locator("[data-r32pres]");
    const name = "Member " + actorId.slice(0, 8);
    const label = () => chip.getAttribute("aria-label", { timeout: 3000 });
    await expect.poll(label).toBe(name + " is present");
    await expect.poll(() => serverSockets.size).toBe(1);
    const oldSocket = [...serverSockets][0]!;
    expect(ticketBodies).toEqual([{ actorId, membershipVersion: 1 }]);
    let navigations = 0;
    editor.page.on("framenavigated", frame => { if (frame === editor.page.mainFrame()) navigations += 1; });
    const roleChip = editor.page.locator("[data-topline1] [data-chip]");
    const sync = editor.page.locator("[data-topline1] [data-sync]");
    expect(await roleChip.getAttribute("aria-label")).toBe("Your role: Editor");
    expect(await sync.textContent()).toBe("Saved");
    let refreshAttempts = 0, styleAttempts = 0;
    if (failure === "one CSS 503") await editor.page.route("**/z10-header-authoring-viewer.generated.css", async route => {
      if (++styleAttempts === 1) await route.fulfill({ status: 503, body: "" });
      else await route.continue();
    });
    if (failure === "one 503") await editor.page.route(`**/authoring/projects/${h.projectId}/access`, async route => {
      if (++refreshAttempts === 1) await route.fulfill({ status: 503, json: {} });
      else await route.continue();
    });

    expect((await h.request(`/authoring/projects/${h.projectId}/members/${actorId}`, "owner", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "viewer" }),
    })).status).toBe(200);
    const access = await h.request(`/authoring/projects/${h.projectId}/access`, "editor");
    expect(access.status).toBe(200);
    expect(await access.json()).toMatchObject({ actorId, role: "viewer", membershipVersion: 2 });
    await expect.poll(() => serverSockets.has(oldSocket)).toBe(false);
    // This is the reported regression: the old binding ends, but a fresh ticket
    // for the still-authorized member must be requested without a navigation.
    await expect.poll(() => ticketBodies).toEqual([
      { actorId, membershipVersion: 1 }, { actorId, membershipVersion: 2 },
    ]);
    await expect.poll(() => serverSockets.size).toBe(1);
    await expect.poll(label).toBe(name + " is present");
    if (failure === "one 503") expect(refreshAttempts).toBe(2);
    if (failure === "one CSS 503") expect(styleAttempts).toBe(2);
    const assertViewer = async () => {
      await expect.poll(() => roleChip.getAttribute("aria-label")).toBe("Your role: Viewer, read only");
      expect(await sync.textContent()).toBe("");
      expect(await editor.page.locator("[data-topline1]").getAttribute("data-df-lift")).toBe("z10-header-authoring-viewer");
      expect(await editor.page.evaluate("import('/next/app.js').then(app => app.currentProject().headerContext.role)")).toBe("viewer");
    };
    await assertViewer();
    for (const size of [{ width: 1024, height: 768 }, { width: 1280, height: 800 }]) {
      await editor.page.setViewportSize(size);
      await expect.poll(() => editor.page.locator("[data-topline1]").getAttribute("data-df-variant"))
        .toBe(`${size.width}x${size.height}`);
      await assertViewer();
    }
    await editor.page.bringToFront();
    await editor.page.locator("[data-rowband] [data-leftcell]").first().click();
    await expect.poll(label).toBe(name + " selected row 1");
    expect(navigations).toBe(0);
    expect(editor.opened()).toBe(2);
    expect(editor.sockets.size).toBe(1);

    // Real revocation is terminal, including across a persisted page resume.
    let refreshes = 0;
    editor.page.on("request", request => {
      if (request.url().endsWith("/authoring/account") || request.url().endsWith("/access")) refreshes += 1;
    });
    expect((await h.request(`/authoring/projects/${h.projectId}/members/${actorId}`, "owner", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: null }),
    })).status).toBe(200);
    await expect.poll(() => serverSockets.size).toBe(0);
    await expect.poll(() => editor.sockets.size).toBe(0);
    await expect.poll(() => chip.count()).toBe(0);
    await editor.page.evaluate(async () => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    expect(await editor.page.locator("[data-r32pres]").count()).toBe(0);
    expect(refreshes).toBe(0);
    expect(ticketBodies).toEqual([{ actorId, membershipVersion: 1 }, { actorId, membershipVersion: 2 }]);
    expect(editor.opened()).toBe(2);
    expect(navigations).toBe(0);
    expect(editor.errors).toEqual([]);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  } finally {
    await browser.close();
    await h.stop();
  }
}, 90_000);

it("refreshes /next/ presence and Producer-only settings authority on promotion and demotion", async () => {
  const h = await accountFixture();
  const browser = await chromium.launch();
  try {
    const actorId = h.actors.editor!.principalId;
    const serverSockets = actorSockets(h, "editor");
    const editor = await trackedPage(await actorContext(browser, h, "editor"));
    const observer = await trackedPage(await actorContext(browser, h, "viewer"));
    const { page } = editor;
    const url = `${h.origin}/next/?project=${h.projectId}`;
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const ticketBodies: unknown[] = [];
    let settingsWrites = 0, navigations = 0;
    page.on("request", request => {
      if (request.url().endsWith("/collaboration-ticket")) ticketBodies.push(request.postDataJSON());
      if (request.url().endsWith("/settings") && request.method() === "PATCH") settingsWrites += 1;
    });
    await page.goto(url);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await observer.page.goto(url);
    await observer.page.locator('#next-frame[data-state="ready"]').waitFor();
    await expect.poll(() => observer.page.locator("[data-r32pres]").getAttribute("aria-label"))
      .toBe("Member " + actorId.slice(0, 8) + " is present");
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations += 1; });
    const roleChip = page.locator("[data-topline1] [data-chip]");
    const gear = page.locator("[data-topline1] [data-gear]");
    const panel = page.locator("#highlight-appearance-dialog");
    const dim = panel.getByLabel("Dim (%)");
    const background = panel.locator('[data-sub="bg"]');
    const blur = background.getByRole("radio", { name: "Blurred copy of the image", exact: true });
    const openVideo = async () => { await gear.click(); await panel.locator('[data-set-nav="video"]').click(); };
    // A role change redraws the open panel where the reader is, rather than closing it (#1170).
    const stillOpen = async () => { expect(await panel.locator('[data-set-nav="video"]').getAttribute("aria-current")).toBe("true"); };
    const change = (role: "producer" | "viewer") => h.request(`/authoring/projects/${h.projectId}/members/${actorId}`, "owner", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role }),
    });
    await page.bringToFront();
    await openVideo();
    await expect.poll(() => panel.textContent()).toContain("Only a Producer can change project settings.");
    await expect.poll(() => dim.inputValue()).not.toBe("");
    expect(await dim.isDisabled()).toBe(true);
    await expect.poll(() => background.getAttribute("data-phase")).toBe("ready");
    expect(await blur.isDisabled()).toBe(true);
    expect((await change("producer")).status).toBe(200);
    await expect.poll(() => ticketBodies).toEqual([{ actorId, membershipVersion: 1 }, { actorId, membershipVersion: 2 }]);
    await expect.poll(() => roleChip.getAttribute("aria-label")).toBe("Your role: Producer");
    await expect.poll(() => serverSockets.size).toBe(1);
    await stillOpen();
    await expect.poll(() => dim.isEnabled()).toBe(true);
    await expect.poll(() => background.getAttribute("data-phase")).toBe("ready");
    expect(await blur.isEnabled()).toBe(true);
    // The producer panel is still open: demotion must make its controls read-only.
    expect((await change("viewer")).status).toBe(200);
    await expect.poll(() => ticketBodies).toEqual([
      { actorId, membershipVersion: 1 }, { actorId, membershipVersion: 2 }, { actorId, membershipVersion: 3 },
    ]);
    await expect.poll(() => roleChip.getAttribute("aria-label")).toBe("Your role: Viewer, read only");
    await expect.poll(() => serverSockets.size).toBe(1);
    await stillOpen();
    await expect.poll(() => panel.textContent()).toContain("Only a Producer can change project settings.");
    await expect.poll(() => dim.inputValue()).not.toBe("");
    expect(await dim.isDisabled()).toBe(true);
    await expect.poll(() => background.getAttribute("data-phase")).toBe("ready");
    expect(await blur.isDisabled()).toBe(true);
    expect(await panel.getByRole("button", { name: "Save", exact: true }).count()).toBe(0);
    expect(await page.evaluate("import('/next/app.js').then(app => app.currentProject().headerContext)")).toMatchObject({ role: "viewer", memberCount: null });
    expect(editor.opened()).toBe(3);
    expect(editor.sockets.size).toBe(1);
    expect(settingsWrites).toBe(0);
    expect(navigations).toBe(0);
    expect(editor.errors).toEqual([]);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  } finally {
    await browser.close();
    await h.stop();
  }
}, 90_000);

it.each(["stale version", "wrong actor", "denied access"] as const)(
  "does not restart /next/ presence with a %s receipt", async invalid => {
    const h = await accountFixture();
    const browser = await chromium.launch();
    try {
      const actorId = h.actors.editor!.principalId;
      const serverSockets = actorSockets(h, "editor");
      const editor = await trackedPage(await actorContext(browser, h, "editor"));
      const observer = await trackedPage(await actorContext(browser, h, "viewer"));
      const { page } = editor;
      const url = `${h.origin}/next/?project=${h.projectId}`;
      await page.goto(url);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      await observer.page.goto(url);
      await observer.page.locator('#next-frame[data-state="ready"]').waitFor();
      const chip = observer.page.locator("[data-r32pres]");
      // A raw upgrade is not proof that the old binding is established.
      await expect.poll(() => chip.getAttribute("aria-label", { timeout: 3000 }))
        .toBe("Member " + actorId.slice(0, 8) + " is present");
      await expect.poll(() => serverSockets.size).toBe(1);
      await page.bringToFront();
      const accessPath = `/authoring/projects/${h.projectId}/access`;
      const path = `**${accessPath}`;
      let refreshes = 0;
      let accountRefreshes = 0;
      page.on("request", request => {
        if (request.url().endsWith("/authoring/account")) accountRefreshes += 1;
      });
      if (invalid === "denied access") {
        // A non-OK fetch is rejected by the access adapter at headers, without
        // reading its body. Observe the real refresh signal being cancelled
        // when the mount stops, rather than requiring that body to finish.
        await page.evaluate(accessPath => {
          const originalFetch = window.fetch.bind(window);
          window.fetch = (input, init) => {
            if (input === accessPath) init?.signal?.addEventListener("abort", () => {
              document.documentElement.dataset.deniedRefreshStopped = "true";
            }, { once: true });
            return originalFetch(input, init);
          };
        }, accessPath);
      }
      await page.route(path, async route => {
        refreshes += 1;
        // Only the browser's refresh receives the forged receipt. Do not replay
        // the intercepted request via Playwright's API client or inherit its
        // response headers (including the original body's content length).
        if (invalid === "denied access") await route.fulfill({ status: 403, json: {} });
        else await route.fulfill({ status: 200, json: {
          role: "viewer",
          actorId: invalid === "wrong actor" ? h.actors.viewer!.principalId : actorId,
          membershipVersion: invalid === "stale version" ? 1 : 2,
        } });
      });
      // A 200 receipt must finish its body. For a 403, headers plus prompt
      // cancellation of the actual refresh prove delivery and fail-closed
      // handling even if Chromium reports the unread body as aborted.
      const refreshed = invalid === "denied access"
        ? page.waitForResponse(response => response.url() === h.origin + accessPath &&
          response.request().method() === "GET", { timeout: 15_000 })
        : page.waitForEvent("requestfinished", {
          predicate: request => request.url() === h.origin + accessPath && request.method() === "GET",
          timeout: 15_000,
        }).then(request => request.response());
      expect((await h.request(`/authoring/projects/${h.projectId}/members/${actorId}`, "owner", {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "viewer" }),
      })).status).toBe(200);
      const delivered = await refreshed;
      expect(delivered?.status()).toBe(invalid === "denied access" ? 403 : 200);
      if (invalid === "denied access") {
        await expect.poll(() => page.locator("html").getAttribute("data-denied-refresh-stopped"),
          { timeout: 3000 }).toBe("true");
      }
      const authoritative = await h.request(accessPath, "editor");
      expect(authoritative.status).toBe(200);
      expect(await authoritative.json()).toMatchObject({ actorId, role: "viewer", membershipVersion: 2 });
      await expect.poll(() => serverSockets.size).toBe(0);
      await expect.poll(() => chip.count()).toBe(0);
      await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      expect(refreshes).toBe(1);
      expect(accountRefreshes).toBe(1);
      expect(await page.locator("[data-topline1] [data-chip]").getAttribute("aria-label")).toBe("Your role: Editor");
      expect(await page.evaluate("import('/next/app.js').then(app => app.currentProject().headerContext.role)")).toBe("editor");
      expect(editor.tickets()).toBe(1);
      expect(editor.opened()).toBe(1);
      expect(editor.sockets.size).toBe(0);
      expect(await page.locator("[data-r32pres]").count()).toBe(0);
      expect(editor.errors).toEqual([]);
      expect(observer.errors).toEqual([]);
    } finally {
      await browser.close();
      await h.stop();
    }
  }, 90_000);

it.each(["access", "role CSS"] as const)("cancels a deferred /next/ presence refresh on pagehide and resumes with only the current epoch (%s)", async stage => {
  const h = await accountFixture();
  const browser = await launchShared();
  const held = gate();
  const released = gate();
  const settled = gate();
  try {
    const actorId = h.actors.editor!.principalId;
    const serverSockets = actorSockets(h, "editor");
    const editor = await trackedPage(await actorContext(browser, h, "editor"));
    const { page } = editor;
    const ticketBodies: unknown[] = [];
    page.on("request", request => {
      if (request.url().endsWith("/collaboration-ticket")) ticketBodies.push(request.postDataJSON());
    });
    await page.goto(`${h.origin}/next/?project=${h.projectId}`);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await expect.poll(() => serverSockets.size).toBe(1);
    const path = stage === "access" ? `**/authoring/projects/${h.projectId}/access`
      : "**/z10-header-authoring-viewer.generated.css";
    let refreshes = 0;
    await page.route(path, async route => {
      if (++refreshes !== 1) { await route.continue(); return; }
      const response = await route.fetch(); // Hold either version 2 access or its role stylesheet.
      held.release();
      try {
        await released.promise;
        await route.fulfill({ response });
      } catch { /* The browser has already cancelled this request. */ }
      finally { settled.release(); }
    });
    const firstRefresh = page.waitForRequest(path);
    const change = (role: "viewer" | "editor") => h.request(`/authoring/projects/${h.projectId}/members/${actorId}`, "owner", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role }),
    });
    expect((await change("viewer")).status).toBe(200);
    const request = await firstRefresh;
    await held.promise;
    const cancelled = stage === "access"
      ? page.waitForEvent("requestfailed", candidate => candidate === request) : undefined;
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    if (cancelled) await cancelled;
    await expect.poll(() => serverSockets.size).toBe(0);
    expect(editor.tickets()).toBe(1);
    expect((await change("editor")).status).toBe(200);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await expect.poll(() => ticketBodies).toEqual([{ actorId, membershipVersion: 1 }, { actorId, membershipVersion: 3 }]);
    await expect.poll(() => serverSockets.size).toBe(1);
    released.release();
    await settled.promise;
    await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    expect(refreshes).toBe(stage === "access" ? 2 : 1);
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect.poll(() => page.locator("[data-topline1]").getAttribute("data-df-variant")).toBe("1024x768");
    expect(await page.locator("[data-topline1] [data-chip]").getAttribute("aria-label")).toBe("Your role: Editor");
    expect(await page.locator("[data-topline1] [data-sync]").textContent()).toBe("Saved");
    expect(await page.evaluate("import('/next/app.js').then(app => app.currentProject().headerContext.role)")).toBe("editor");
    expect(ticketBodies).toEqual([{ actorId, membershipVersion: 1 }, { actorId, membershipVersion: 3 }]);
    expect(editor.opened()).toBe(2);
    expect(editor.sockets.size).toBe(1);
    expect(editor.errors).toEqual([]);
  } finally {
    released.release();
    await browser.close();
    await h.stop();
  }
}, 90_000);
