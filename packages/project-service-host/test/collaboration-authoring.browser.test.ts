import { randomUUID } from "node:crypto";
import { Socket } from "node:net";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { chromium, type BrowserContext, type Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

import { shareChromium, type ContextBrowser } from "./shared-chromium.js";

const launchShared = shareChromium();

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
const narration = (page: Page) => page.locator("[data-prose]").first();

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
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
  await tab.page.goto(`${h.origin}/?project=${projectId}`);
  await tab.page.locator('#next-frame[data-state="ready"]').waitFor();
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
    await expect.poll(label).toBe(name + " selected row 1");
    await editor.page.keyboard.press("Home");
    await editor.page.keyboard.type("Accepted edit. ");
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
    await expect.poll(() => editor.page.locator("[data-r32pres]").getAttribute("aria-label", { timeout: 3000 }))
      .toBe("Member " + h.actors.viewer!.principalId.slice(0, 8) + " selected row 1");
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
    await visual.click();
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
