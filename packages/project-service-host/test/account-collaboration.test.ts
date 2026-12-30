import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { BROWSER_COLLABORATION_PROTOCOL, BROWSER_TICKET_PREFIX, CollaborationClient, connectCollaborationSocket, ProjectCollaborationService } from "@vera/project-collaboration";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { chromium, type Browser, type Page } from "playwright";
import { expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
type BrowserModule = typeof import("@vera/project-collaboration/client");
type BrowserClient = InstanceType<BrowserModule["CollaborationClient"]>;
type Connect = BrowserModule["connectBrowserCollaboration"];
type Access = Parameters<Connect>[1];
type Connection = Awaited<ReturnType<Connect>>;

declare global {
  interface Window {
    collaborationFixtureModule: BrowserModule;
    collaborationFixture: {
      module: BrowserModule; client: BrowserClient; access: Access; connection: Connection;
    };
  }
}

function collaborationPath(h: Fixture): string {
  return `/authoring/projects/${h.projectId}/collaboration`;
}

function upgrade(
  h: Fixture, ticket: string, headers: Record<string, string> = {}, path = collaborationPath(h),
): Promise<{ status?: number; protocol?: string }> {
  return new Promise((resolve, reject) => {
    const incoming = request(h.origin + path, { headers: {
      connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13",
      "sec-websocket-key": randomBytes(16).toString("base64"),
      "sec-fetch-site": "same-origin", origin: h.origin, cookie: h.cookies.editor!,
      "sec-websocket-protocol": `${BROWSER_COLLABORATION_PROTOCOL}, ${BROWSER_TICKET_PREFIX}${ticket}`,
      ...headers,
    } });
    incoming.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve({ status: response.statusCode!, protocol: response.headers["sec-websocket-protocol"]! });
    });
    incoming.on("response", (response) => {
      response.resume();
      resolve({ status: response.statusCode! });
    });
    incoming.on("error", reject);
    incoming.end();
  });
}

it("accepts one exact browser upgrade per current, same-session ticket", async () => {
  const h = await accountFixture();
  try {
    const path = collaborationPath(h);
    const editorAccess = await h.request(`/authoring/projects/${h.projectId}/access`, "editor");
    const access = await editorAccess.json() as Access;
    const mint = async (headers: Record<string, string> = {}, snapshot = access) => await h.request(path + "-ticket", "editor", {
      method: "POST", headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ actorId: snapshot.actorId, membershipVersion: snapshot.membershipVersion }),
    });
    expect((await mint({ origin: "https://other.invalid" })).status).toBe(403);
    expect((await mint({ "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await mint({ "x-vera-authoring": "" })).status).toBe(403);
    expect((await mint({ "x-vera-csrf": "" })).status).toBe(403);
    expect((await mint({}, { ...access, actorId: h.actors.viewer!.principalId })).status).toBe(409);
    const ticketFrom = async () => {
      const response = await mint();
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const text = await response.text();
      const ticketBody = JSON.parse(text) as { ticket: string; bindingId: string };
      expect(Object.keys(ticketBody).sort()).toEqual(["bindingId", "ticket"]);
      for (const secret of [h.cookies.editor!.slice(11), h.bearers.editor!.slice(7)]) {
        expect(text.includes(secret)).toBe(false);
      }
      return ticketBody.ticket;
    };
    const ticket = await ticketFrom();
    expect((await upgrade(h, ticket, { origin: "https://other.invalid" })).status).toBe(403);
    expect((await upgrade(h, ticket, { "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await upgrade(h, ticket, { host: "localhost:" + new URL(h.origin).port })).status).toBe(404);
    expect((await upgrade(h, ticket, { cookie: h.cookies.viewer! })).status).toBe(401);
    expect((await upgrade(h, ticket, { cookie: "" })).status).toBe(401);
    const secondEditorCookie = "qa_account=" + randomBytes(32).toString("hex");
    h.sessions.set(secondEditorCookie, { ...h.sessions.get(h.cookies.editor!)!, sessionId: randomUUID() });
    expect((await upgrade(h, ticket, { cookie: secondEditorCookie })).status).toBe(401);
    expect((await upgrade(h, ticket, {}, path.replace(h.projectId, randomUUID()))).status).toBe(403);
    expect((await upgrade(h, ticket, {}, path + "?unexpected=1")).status).toBe(404);

    const parallel = await Promise.all([upgrade(h, ticket), upgrade(h, ticket)]);
    expect(parallel.sort((a, b) => a.status! - b.status!)).toEqual([
      { status: 101, protocol: BROWSER_COLLABORATION_PROTOCOL }, { status: 403 },
    ]);
    expect((await upgrade(h, ticket)).status).toBe(403);

    const expired = await ticketFrom();
    const later = Date.now() + 16_000;
    const time = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      expect((await upgrade(h, expired)).status).toBe(403);
    } finally { time.mockRestore(); }

    const stale = await ticketFrom();
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "viewer");
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
    expect((await upgrade(h, stale)).status).toBe(409);
    expect((await mint()).status).toBe(409);
  } finally { await h.stop(); }
}, 45_000);

async function openPage(browser: Browser, h: Fixture, who: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: h.origin });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
    url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  return page;
}

async function startClient(page: Page, projectId: string) {
  const html = await page.goto("/");
  // A real authoring page applies its normal CSP to the module and socket.
  expect(html?.headers()["content-security-policy"]).toContain("connect-src 'self'");
  // Keep the native import in Chromium instead of Vitest's SSR transform.
  await page.evaluate("import('/collaboration-client.js').then(module => { window.collaborationFixtureModule = module; })");
  return await page.evaluate(async (id) => {
    const module = window.collaborationFixtureModule;
    const accountHeaders = { "X-Vera-Authoring": "1" };
    const account = await (await fetch("/authoring/account", { headers: accountHeaders })).json() as { csrfToken: string };
    const access = await (await fetch(`/authoring/projects/${id}/access`, {
      headers: { ...accountHeaders, "X-Vera-CSRF": account.csrfToken },
    })).json() as Access;
    const binding = { ...access, projectId: id, csrfToken: account.csrfToken };
    const client = new module.CollaborationClient();
    const connection = await module.connectBrowserCollaboration(client, binding);
    window.collaborationFixture = { module, client, access: binding, connection };
    await client.whenSynced();
    return { actorId: client.actorId, canEdit: client.canEdit };
  }, projectId);
}

async function edit(page: Page, suffix: string): Promise<void> {
  await page.evaluate((text) => {
    window.collaborationFixture.client.change((root) => {
      const { document } = root as unknown as { document: ScriptDocumentV2 };
      const row = document.activeDraft.blocks.find((block) => block.type === "narration")!;
      row.text += text;
    });
  }, suffix);
}

it("loads the browser client under authoring CSP and enforces account revocation on a real binary connection", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const [editor, viewer] = await Promise.all(["editor", "viewer"].map((who) => openPage(browser!, h, who)));
    const urls: string[] = [];
    for (const page of [editor!, viewer!]) {
      page.on("request", (request) => urls.push(request.url()));
      page.on("websocket", (socket) => urls.push(socket.url()));
    }

    const identities = await Promise.all([editor!, viewer!].map((page) => startClient(page, h.projectId)));
    expect(identities).toEqual([
      { actorId: h.actors.editor!.principalId, canEdit: true },
      { actorId: h.actors.viewer!.principalId, canEdit: false },
    ]);
    await expect.poll(async () => await viewer!.evaluate(() => window.collaborationFixture.client.roster.map(({ actorId }) => actorId).sort()))
      .toEqual(identities.map(({ actorId }) => actorId).sort());
    const socketUrl = h.origin.replace(/^http/u, "ws") + collaborationPath(h);
    expect(urls.filter((url) => url.startsWith("ws"))).toEqual([socketUrl, socketUrl]);
    expect(urls.filter((url) => url.startsWith("http")).every((url) => new URL(url).origin === h.origin)).toBe(true);

    // A transient close preserves pending work under the same session and membership.
    await editor!.evaluate(async () => {
      const { connection } = window.collaborationFixture;
      connection.close();
      await connection.closed;
    });
    await edit(editor!, " Authorized offline change.");
    await editor!.evaluate(async () => {
      const live = window.collaborationFixture;
      live.connection = await live.module.connectBrowserCollaboration(live.client, live.access);
      await live.client.whenSynced();
    });
    await expect.poll(async () => await viewer!.evaluate(() => JSON.stringify(window.collaborationFixture.client.read())))
      .toContain("Authorized offline change.");

    await edit(viewer!, " Refused Viewer change.");
    await expect.poll(async () => await viewer!.evaluate(() => window.collaborationFixture.client.failure))
      .toBe("action_not_allowed");

    const sessions = h.mode.sessions!;
    const lookup = sessions.session.bind(sessions);
    let arrived!: () => void;
    let release!: () => void;
    const frameArrived = new Promise<void>((resolve) => { arrived = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    sessions.session = async (request) => {
      if (new URL(request.url).pathname === collaborationPath(h) &&
          request.headers.get("cookie") === h.cookies.editor) {
        arrived();
        await held;
      }
      return await lookup(request);
    };
    try {
      await edit(editor!, " Refused original lease change.");
      await frameArrived;
      // Both changes commit while the old socket's update is queued, without an
      // HTTP membership callback or any intermediate client access observation.
      await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "viewer");
      await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
    } finally {
      sessions.session = lookup;
      release();
    }
    expect(await editor!.evaluate(async () => await window.collaborationFixture.connection.closed))
      .toEqual({ code: 4409, reason: "membership_changed" });
    expect(await editor!.evaluate(() => window.collaborationFixture.client.hasUnsyncedChanges)).toBe(true);
    expect(await editor!.evaluate(async () => {
      const live = window.collaborationFixture;
      const access = await (await fetch(`/authoring/projects/${live.access.projectId}/access`, {
        headers: { "X-Vera-Authoring": "1", "X-Vera-CSRF": live.access.csrfToken },
      })).json() as Access;
      const fresh = { ...live.access, membershipVersion: access.membershipVersion };
      const staleError = await live.module.connectBrowserCollaboration(live.client, fresh)
        .then(() => "connected", (error: Error) => error.message);
      live.client.destroy();
      live.client = new live.module.CollaborationClient();
      live.connection = await live.module.connectBrowserCollaboration(live.client, fresh);
      await live.client.whenSynced();
      return staleError;
    })).toBe("collaboration_access_changed");
    const saved = JSON.stringify(await (await h.request(`/authoring/projects/${h.projectId}/document`)).json());
    expect(saved).toContain("Authorized offline change.");
    expect(saved).not.toContain("Refused Viewer change.");
    expect(saved).not.toContain("Refused original lease change.");

    expect((await h.request("/authoring/account/sign-out", "editor", { method: "POST" })).status).toBe(200);
    expect(await editor!.evaluate(async () => await window.collaborationFixture.connection.closed))
      .toEqual({ code: 4401, reason: "account_session_ended" });
    const viewerMember = `/authoring/projects/${h.projectId}/members/${h.actors.viewer!.principalId}`;
    expect((await h.request(viewerMember, "owner", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: null }),
    })).status).toBe(200);
    expect(await viewer!.evaluate(async () => await window.collaborationFixture.connection.closed))
      .toEqual({ code: 4403, reason: "access_removed" });
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 90_000);

it("#828 reconnects and saves buffered edits after the service cannot complete a handshake", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  let restoreRead: (() => void) | undefined;
  try {
    browser = await chromium.launch();
    const owner = await openPage(browser, h, "owner");
    await startClient(owner, h.projectId);
    const roster = () => owner.evaluate(() => window.collaborationFixture.client.roster.map(({ actorId }) => actorId));
    const editor = await openPage(browser, h, "editor");
    await editor.addInitScript(() => {
      const NativeSocket = window.WebSocket;
      window.WebSocket = class extends NativeSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          window.addEventListener("test-disconnect", () => { this.close(); }, { once: true });
        }
      };
    });
    await editor.goto(h.origin + `/classic?project=${h.projectId}`);
    const status = () => editor.locator("#save-status").innerText();
    const row = editor.locator("[data-narration-editor]").first();
    const leaseCount = async () => {
      const db = await h.pool.connect();
      try {
        const result = await db.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM vera_project_write_sessions WHERE project_id=$1 AND actor_id=$2",
          [h.projectId, h.actors.editor!.principalId],
        );
        return result.rows[0]!.count;
      } finally { db.release?.(); }
    };
    await expect.poll(status, { timeout: 15_000 }).toBe("Saved");
    await expect.poll(roster).toContain(h.actors.editor!.principalId);
    const openLeases = await leaseCount();

    const read = vi.spyOn(ProjectCollaborationService.prototype, "encodeSyncState")
      .mockRejectedValueOnce(new Error("Transient state read failure"));
    restoreRead = () => { read.mockRestore(); };
    const sessions = h.mode.sessions!;
    const session = sessions.session.bind(sessions);
    let failedAccess = 0;
    let failedTickets = 0;
    let ticketServiceAvailable = false;
    sessions.session = async (request) => {
      const { pathname } = new URL(request.url);
      if (request.headers.get("cookie") === h.cookies.editor) {
        if (pathname === `/authoring/projects/${h.projectId}/access`) {
          failedAccess += 1;
          throw new Error("Transient access lookup failure");
        }
        if (pathname === collaborationPath(h) + "-ticket" && !ticketServiceAvailable) {
          failedTickets += 1;
          throw new Error("Transient ticket lookup failure");
        }
      }
      return await session(request);
    };
    // Close the live socket while ticket renewal is unavailable. Other HTTP
    // requests can still run, as can the peer's independently authorized edit.
    await editor.evaluate(() => {
      // Bound this fixture's jitter even at the 30-second backoff cap: it
      // exercises a failed ticket and a failed handshake, not random timing.
      Math.random = () => 0.1;
      window.dispatchEvent(new Event("test-disconnect"));
    });
    await expect.poll(status).toBe("offline");
    await expect.poll(roster).toEqual([h.actors.owner!.principalId]);
    await expect.poll(leaseCount).toBe(openLeases - 1);
    await row.fill((await row.innerText()) + " Buffered during interruption.");
    await edit(owner, " Saved by the other editor.");
    await owner.evaluate(async () => await window.collaborationFixture.client.whenSynced());
    await expect.poll(() => failedAccess > 0 && failedTickets > 0, { timeout: 5_000 }).toBe(true);
    expect(await row.innerText()).toContain("Buffered during interruption.");
    expect(await editor.locator("#account-notice").isHidden()).toBe(true);
    ticketServiceAvailable = true;
    await expect.poll(status, { timeout: 8_000 }).toBe("Saved");
    sessions.session = session;
    expect(read).toHaveBeenCalledTimes(2);
    expect(await row.innerText()).toContain("Saved by the other editor.");
    await expect.poll(() => owner.evaluate(() => JSON.stringify(window.collaborationFixture.client.read())))
      .toContain("Buffered during interruption.");
    await expect.poll(roster).toContain(h.actors.editor!.principalId);
    await expect.poll(leaseCount).toBe(openLeases);
    await editor.context().close();
    await expect.poll(roster).toEqual([h.actors.owner!.principalId]);
    await expect.poll(leaseCount).toBe(openLeases - 1);
    const saved = JSON.stringify(await (await h.request(`/authoring/projects/${h.projectId}/document`)).json());
    expect(saved).toContain("Saved by the other editor.");
    expect(saved).toContain("Buffered during interruption.");
  } finally {
    restoreRead?.();
    await browser?.close();
    await h.stop();
  }
}, 45_000);

it("#1095 reloads a retained offline draft in the browser while showing the restored live head", async () => {
  const h = await accountFixture();
  let releaseRestoredHead!: () => void;
  const restoredHeadTicket = { promise: new Promise<void>((resolve) => { releaseRestoredHead = resolve; }) };
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const owner = await openPage(browser, h, "owner");
    await startClient(owner, h.projectId);
    const editor = await openPage(browser, h, "editor");
    await editor.clock.install();
    await editor.addInitScript(() => {
      const NativeSocket = window.WebSocket;
      window.WebSocket = class extends NativeSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          window.addEventListener("test-disconnect", () => { this.close(); }, { once: true });
        }
      };
    });
    let offline = false;
    let returningAfterRestore = false;
    let reconnectTickets = 0;
    let holdAttempt = false;
    let attemptHeld = false;
    let failHeldAttempt!: () => void;
    const heldAttempt = new Promise<void>((resolve) => { failHeldAttempt = resolve; });
    await editor.route(`**${collaborationPath(h)}-ticket`, async (route) => {
      if (offline && holdAttempt) {
        attemptHeld = true;
        await heldAttempt;
        return await route.abort();
      }
      if (offline) return await route.abort();
      if (returningAfterRestore && ++reconnectTickets === 2) await restoredHeadTicket.promise;
      await route.continue();
    });
    await editor.goto(`/classic?project=${h.projectId}`);
    const sync = () => editor.locator(".collaboration-panel__sync").innerText();
    const row = editor.locator("[data-narration-editor]").first();
    const drafts = () => editor.evaluate("import('/app.js').then(app => app.currentLiveAuthoring().read().retainedRestoreDrafts)");
    const live = () => editor.evaluate("import('/app.js').then(app => app.currentLiveAuthoring().read())");
    await expect.poll(sync).toBe("Synced");
    const original = await row.innerText();
    const initial = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const checkpointId = randomUUID();
    await h.documents.createCheckpoint(h.projectId, h.actors.owner!, {
      checkpointId, clientMutationId: randomUUID(), name: "Before later edits", sourceRevision: initial.revision,
    });
    const laterText = original + " Saved after the checkpoint.";
    await edit(owner, " Saved after the checkpoint.");
    await owner.evaluate(() => window.collaborationFixture.client.whenSynced());
    await expect.poll(() => row.innerText()).toBe(laterText);
    offline = true;
    await editor.evaluate(() => window.dispatchEvent(new Event("test-disconnect")));
    await expect.poll(sync).toBe("Offline");
    const offlineText = laterText + " Written offline.";
    await row.fill(offlineText);
    await expect.poll(() => editor.evaluate(
      "import('/app.js').then(app => app.currentLiveAuthoring().read().hasUnsyncedChanges)",
    )).toBe(true);

    const ownerStatus = () => owner.evaluate(() => window.collaborationFixture.client.status);
    await expect.poll(ownerStatus, { timeout: 10_000 }).toMatchObject({
      documentRevision: initial.revision + 1, materialization: "current",
    });
    const beforeRestore = (await ownerStatus())!;
    const writeSessionId = await h.auth.openWriteSession(h.projectId, h.actors.owner!);
    const restore = await h.request(`/authoring/projects/${h.projectId}/checkpoints/${checkpointId}/restore`, "owner", {
      method: "POST",
      headers: { "content-type": "application/json", "x-vera-write-session": writeSessionId },
      body: JSON.stringify({ expectedRevision: beforeRestore.documentRevision, clientMutationId: randomUUID(),
        liveHead: { digest: beforeRestore.documentDigest, liveSequence: beforeRestore.liveSequence } }),
    });
    expect(restore.status).toBe(200);
    const restored = await restore.json() as { revision: number; digest: string };
    // The replacement connection must start even when backoff timers cannot run.
    await editor.clock.pauseAt(await editor.evaluate(() => Date.now() + 1000));
    // Retry must also work while an earlier attempt is still under way and about to fail.
    const retry = () => editor.evaluate("import('/app.js').then(app => app.currentLiveAuthoring().retry())");
    holdAttempt = true;
    await retry();
    await expect.poll(() => attemptHeld).toBe(true);
    returningAfterRestore = true;
    offline = false;
    await retry();
    failHeldAttempt();
    await expect.poll(() => reconnectTickets, { timeout: 10_000 }).toBe(2);
    const visibleNarration = editor.locator('.script-row[data-row-kind="narration"] .narration-text').first();
    expect(await visibleNarration.innerText()).toBe(offlineText);
    expect(await visibleNarration.evaluate((element: HTMLElement) => element.isContentEditable)).toBe(false);

    releaseRestoredHead();
    await editor.clock.resume();
    await expect.poll(live, { timeout: 10_000 }).toMatchObject({
      acknowledged: true, status: { documentRevision: restored.revision, restoreRevision: restored.revision },
    });
    await expect.poll(() => row.innerText()).toBe(original);
    expect(await row.isEditable()).toBe(true);
    const retained = await drafts();
    expect(retained).toHaveLength(1);
    expect(JSON.stringify(retained)).toContain(offlineText);

    await editor.reload();
    await expect.poll(sync).toBe("Synced");
    expect(await row.innerText()).toBe(original);
    await expect.poll(drafts).toEqual(retained);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toMatchObject({
      revision: restored.revision, digest: restored.digest,
    });
    // The same browser storage is scoped by verified account and project.
    expect(await editor.evaluate(`import('/collaboration-client.js').then(module => Promise.all([
      module.browserRestoreDraftStore({ actorId: ${JSON.stringify(h.actors.viewer!.principalId)}, projectId: ${JSON.stringify(h.projectId)} }).load(),
      module.browserRestoreDraftStore({ actorId: ${JSON.stringify(h.actors.editor!.principalId)}, projectId: ${JSON.stringify(randomUUID())} }).load()
    ]))`)).toEqual([[], []]);
  } finally {
    releaseRestoredHead();
    await browser?.close();
    await h.stop();
  }
}, 45_000);

it("posts from an acknowledged browser capture through the composer and verified comment route", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const viewer = await openPage(browser, h, "viewer");
    for (const module of ["comments-client.js", "comments-composer.js"]) {
      const body = await readFile(new URL(`../browser/${module}`, import.meta.url), "utf8");
      await viewer.route(`**/${module}`, async route => {
        await route.fulfill({ contentType: "text/javascript", body });
      });
    }
    await viewer.goto("/");
    const result: unknown = await viewer.evaluate(`(async () => {
      const { openLiveAuthoring } = await import("/live-authoring.js");
      const { createCommentsClient } = await import("/comments-client.js");
      const { createCommentComposer } = await import("/comments-composer.js");
      const projectId = ${JSON.stringify(h.projectId)};
      const headers = { "X-Vera-Authoring": "1" };
      const { csrfToken } = await (await fetch("/authoring/account", { headers })).json();
      const access = await (await fetch("/authoring/projects/" + projectId + "/access", {
        headers: { ...headers, "X-Vera-CSRF": csrfToken },
      })).json();
      const lifetime = new AbortController();
      const binding = await openLiveAuthoring({ ...access, projectId, csrfToken }, 1, {
        signal: lifetime.signal, onAccessEnded: () => {},
      });
      try {
        await new Promise((resolve) => {
          const ready = () => {
            const { status, state } = binding.read();
            if (state === "synced" && status?.materialization === "current") { stop(); resolve(); }
          };
          const stop = binding.subscribe(ready);
          ready();
        });
        const { document } = binding.read();
        const row = document.activeDraft.blocks[0];
        const anchor = { kind: "text", blockId: row.id, startTokenId: row.tokens[0].id, endTokenId: row.tokens[0].id };
        const capture = await binding.captureCommentAnchor(document, anchor);
        const wrongBasis = await binding.captureCommentAnchor({ ...document, title: "stale view" }, anchor);
        const client = createCommentsClient((path, init) => fetch("/authoring" + path.slice(3), {
          ...init, headers: { ...init.headers, ...headers, "X-Vera-CSRF": csrfToken },
        }));
        const composer = createCommentComposer({ client, selection: () => capture, directory: () => [] });
        composer.setContext({ projectId, canComment: true, canEdit: false,
          liveSequence: capture.liveSequence, view: await client.read(projectId) });
        const began = composer.begin({ kind: "create", anchor, body: "Captured Viewer comment" });
        await composer.submit();
        const view = await client.read(projectId);
        lifetime.abort();
        const closed = await binding.captureCommentAnchor(document, anchor);
        return { capture, wrongBasis, closed, began, view };
      } finally { lifetime.abort(); }
    })()`);
    const characterDigest: unknown = expect.stringMatching(/^[0-9a-f]{64}$/u);
    expect(result).toMatchObject({ began: true, wrongBasis: null, closed: null, capture: {
      projectId: h.projectId, documentRevision: 0, liveSequence: 1,
      liveText: { quote: "hello", characterDigest },
    }, view: { commentRevision: 1, threads: [{
      attachment: { status: "attached", quotedText: "hello" },
      messages: [{ actorId: h.actors.viewer!.principalId, body: "Captured Viewer comment" }],
    }] } });
  } finally { await browser?.close(); await h.stop(); }
}, 45_000);

// #2322: the listener waited for the open pages, which were only disconnected after it, so stopping never ended.
it("stops while someone has the script open, and saves what they had just typed", async () => {
  const h = await accountFixture(false, 60_000), client = new CollaborationClient();
  try {
    const { closed } = await connectCollaborationSocket(client, `${h.origin.replace("http", "ws")}/v1/projects/${h.projectId}/collaboration`,
      { authorization: h.bearers.editor! });
    await client.whenSynced();
    client.change(root => { (root as unknown as { document: ScriptDocumentV2 }).document.title = "Typed just before stopping"; });
    await expect.poll(() => client.unsentUpdate()).toBeUndefined();
    expect((await h.documents.getDocument(h.projectId, h.actors.owner!)).document.title).toBe("Synthetic account script");
    const stopped = h.host.stop().then(() => "stopped");
    expect(await Promise.race([stopped, new Promise(resolve => { setTimeout(resolve, 10_000, "still waiting"); })])).toBe("stopped");
    expect(await closed).toBe(1001);
    expect((await h.documents.getDocument(h.projectId, h.actors.owner!)).document.title).toBe("Typed just before stopping");
  } finally { client.destroy(); await h.stop(); }
}, 30_000);
