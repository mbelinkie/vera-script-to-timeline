import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { chromium, type Page, type Route } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, place } from "./next-live-studio.js";
import { sharedNextHost } from "./shared-next-host.js";

const endpoint = "/api/session/youtube-comments";
type PersonState = { enabled: boolean; reserved: boolean; presented: boolean; guided?: boolean };
type Call = { actor: string; method: string; path: string; body: unknown };
function syntheticBackend() {
  const states = new Map<string, PersonState>();
  let deliverable = false;
  const calls: Call[] = [];
  const state = (actor: string) => {
    let result = states.get(actor);
    if (!result) states.set(actor, result = { enabled: true, reserved: false, presented: false });
    return result;
  };
  const card = {
    reservationId: randomUUID(), videoId: "abcdefghijk", title: "Synthetic released video",
    comment: { id: "new-comment", author: "A viewer", text: "<b>Plain text</b>", publishedAt: new Date().toISOString() },
    more: 8, faces: [{ author: "Second viewer" }], showGuidance: false,
  };
  async function handle(route: Route, actor: string) {
    const request = route.request(), method = request.method(), path = new URL(request.url()).pathname;
    const body: unknown = request.postData() === null ? null : request.postDataJSON();
    calls.push({ actor, method, path, body });
    expect(request.headers()["x-vera-csrf"]).toBe("research-" + actor);
    expect(request.headers()["x-vera-session"]).toBeUndefined();
    const person = state(actor);
    if (path === endpoint && method === "GET") return route.fulfill({ json: { enabled: person.enabled } });
    if (path === endpoint && method === "PATCH") {
      if (typeof body !== "object" || body === null || !("enabled" in body) || typeof body.enabled !== "boolean") {
        throw new Error("Expected boolean preference");
      }
      expect(body).toEqual({ enabled: body.enabled });
      person.enabled = body.enabled;
      return route.fulfill({ json: { enabled: person.enabled } });
    }
    if (path === endpoint + "/claim" && method === "POST") {
      expect(body).toEqual({});
      if (!deliverable || !person.enabled || person.reserved || person.presented) return route.fulfill({ json: { card: null } });
      person.reserved = true;
      return route.fulfill({ json: { card } });
    }
    if (path === endpoint + "/present" && method === "POST") {
      expect(body).toEqual({ reservationId: card.reservationId });
      if (!person.enabled || !person.reserved || person.presented) return route.fulfill({ json: { card: null } });
      person.presented = true;
      return route.fulfill({ json: { card } });
    }
    if (path === endpoint + "/guidance" && method === "POST") {
      expect(body).toEqual({});
      const show = person.presented && !person.guided;
      person.guided = true;
      return route.fulfill({ json: { show } });
    }
    throw new Error("Unexpected account request: " + method + " " + path);
  }
  return { card, calls, state, handle, enableDelivery() { deliverable = true; } };
}

it("shares account preference and admission across modes, preserves focus and refuses stale or unsupported identities without document writes", async () => {
  const h = await accountFixture();
  const fake = syntheticBackend();
  const actor = h.actors.viewer!.principalId, other = h.actors.editor!.principalId;
  const browser = await chromium.launch();
  try {
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const evidence = async () => Promise.all([
      h.db.query("SELECT * FROM stt_document_revisions WHERE project_id=$1 ORDER BY revision", [h.projectId]),
      h.db.query("SELECT * FROM stt_document_checkpoints WHERE project_id=$1", [h.projectId]),
      h.db.query("SELECT * FROM stt_build_submissions WHERE project_id=$1", [h.projectId]),
      h.db.query("SELECT * FROM vera_project_write_sessions WHERE project_id=$1", [h.projectId]),
    ]).then(results => results.map(result => result.rows));
    const beforeEvidence = await evidence();
    const writes: string[] = [];
    const errors: string[] = [];
    const path = "/authoring/projects/" + h.projectId;
    async function open(who: "viewer" | "editor", supported: boolean) {
      const expected = h.actors[who]!.principalId;
      let sessionActor = expected;
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
      await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
        url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      // Keep the real Authoring host, saved project and authorization. The
      // disposable fixture lacks a Research front door; attach only a synthetic
      // catalog capability/admission projection and matching Research routes.
      await context.route(h.origin + "/authoring/account", async route => {
        const response = await h.request("/authoring/account", who);
        const data = await response.json() as object;
        await route.fulfill({ status: response.status, json: { ...data, membershipManagedByCatalog: true, scriptPresence: false } });
      });
      await context.route(h.origin + path + "/access", async route => {
        const response = await h.request(path + "/access", who);
        const data = await response.json() as object;
        await route.fulfill({ status: response.status, json: { ...data, admissionGeneration: "1" } });
      });
      await context.route(h.origin + "/api/session", route => route.fulfill({ json: {
        authenticated: true, registered: true, youtubeComments: supported,
        user: { id: sessionActor, displayName: "Synthetic account" }, csrfToken: "research-" + sessionActor,
      } }));
      await context.route(url => url.origin === h.origin && (url.pathname === endpoint || url.pathname.startsWith(endpoint + "/")),
        route => fake.handle(route, sessionActor));
      await context.route(h.origin + "/synthetic-research", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Synthetic Research</title>" }));
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      page.on("request", request => {
        if (request.method() !== "GET" && new URL(request.url()).pathname.startsWith("/authoring/")) writes.push(request.method() + " " + request.url());
      });
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(h.origin + "/next/?project=" + h.projectId);
      try {
        await page.locator('#next-frame[data-state="ready"], #next-frame[data-state="error"]').waitFor();
        expect(await page.locator("#next-frame").getAttribute("data-state"), await page.locator("#next-status").textContent() ?? "").toBe("ready");
      } catch (error) {
        throw new Error(`Authoring startup: ${await page.locator("#next-frame").getAttribute("data-state")}; ${await page.locator("#next-status").textContent()}; ${errors.join("; ")}`, { cause: error });
      }
      return { page, context, changeSession: (next: string) => { sessionActor = next; } };
    }
    async function openSettings(page: Page) {
      const trigger = page.locator("[data-acct-btn]");
      await trigger.focus();
      await trigger.press("Enter");
      const item = page.getByRole("menuitem", { name: "Your settings" });
      expect(await item.evaluate(element => element === document.activeElement)).toBe(true);
      await item.press("End");
      expect(await page.getByRole("menuitem", { name: /Sign out/ }).evaluate(element => element === document.activeElement)).toBe(true);
      await page.keyboard.press("Home");
      expect(await item.evaluate(element => element === document.activeElement)).toBe(true);
      await item.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Your settings" });
      await dialog.waitFor();
      return { trigger, dialog, toggle: dialog.getByRole("switch", { name: "YouTube comments" }) };
    }

    const authoring = await open("viewer", true);
    const page = authoring.page;
    expect(fake.calls.filter(call => call.path === endpoint)).toEqual([]); // No eager preference read.
    const settings = await openSettings(page);
    await expect.poll(() => settings.toggle.isEnabled()).toBe(true);
    expect(await settings.toggle.isChecked()).toBe(true);
    await settings.toggle.focus();
    await page.keyboard.press("Space");
    await expect.poll(() => fake.state(actor).enabled).toBe(false);
    await expect.poll(() => settings.toggle.isEnabled()).toBe(true);
    expect(await settings.toggle.isChecked()).toBe(false);
    expect(fake.state(other).enabled).toBe(true);
    await page.setViewportSize({ width: 1024, height: 768 });
    expect(await settings.dialog.isVisible()).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => settings.dialog.count()).toBe(0);
    expect(await settings.trigger.evaluate(element => element === document.activeElement)).toBe(true);

    // A separate mode uses the same backend state and exact account routes.
    const research = await authoring.context.newPage();
    await research.goto(h.origin + "/synthetic-research");
    const researchRequest = (suffix: string, method: string, body?: object) =>
      research.evaluate(async ({ url, method, body, actor }) => {
        const response = await fetch(url, { method, headers: { "X-VERA-CSRF": "research-" + actor, "Content-Type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return response.json() as Promise<unknown>;
      }, { url: endpoint + suffix, method, body, actor });
    expect(await researchRequest("", "GET")).toEqual({ enabled: false });
    expect(await researchRequest("/claim", "POST", {})).toEqual({ card: null });
    expect(await researchRequest("", "PATCH", { enabled: true })).toEqual({ enabled: true });
    fake.enableDelivery();
    expect(await researchRequest("/claim", "POST", {})).toEqual({ card: fake.card });
    expect(await researchRequest("/present", "POST", { reservationId: fake.card.reservationId })).toEqual({ card: fake.card });
    await research.close();
    await page.bringToFront();
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    const claimCount = () => fake.calls.filter(call => call.actor === actor && call.path.endsWith("/claim")).length;
    const prior = claimCount();
    await expect.poll(claimCount, { timeout: 30_000 }).toBe(prior + 1);
    expect(await page.locator(".yt-comment-card").count()).toBe(0);
    const reopened = await openSettings(page);
    await expect.poll(() => reopened.toggle.isEnabled()).toBe(true);
    expect(await reopened.toggle.isChecked()).toBe(true);
    authoring.changeSession(other);
    const count = fake.calls.length;
    await reopened.toggle.focus();
    await page.keyboard.press("Space");
    await expect.poll(() => reopened.dialog.getByRole("status").textContent()).toContain("Couldn’t confirm");
    expect(fake.calls.length).toBe(count); // Refused before any preference call.
    expect(await reopened.toggle.isDisabled()).toBe(true);
    expect(fake.state(other).enabled).toBe(true);
    await authoring.context.close();

    const unsupported = await open("viewer", false);
    await unsupported.page.locator("[data-acct-btn]").click();
    expect(await unsupported.page.getByRole("menuitem", { name: "Your settings" }).count()).toBe(0);
    expect(await unsupported.page.locator('link[href="/next/youtube-comments.css"]').count()).toBe(0);
    expect(fake.calls.length).toBe(count);
    await unsupported.context.close();

    // The other person has their own hourly admission. The actual Authoring
    // overlay opens without stealing focus or interpreting comment HTML.
    fake.card.showGuidance = true;
    const eligible = await open("editor", true);
    const eligibleTrigger = eligible.page.locator("[data-acct-btn]");
    await eligibleTrigger.focus();
    const card = eligible.page.locator(".yt-comment-card");
    await card.waitFor({ timeout: 30_000 });
    expect(await eligibleTrigger.evaluate(element => element === document.activeElement)).toBe(true);
    expect(await card.locator(".yt-comment-title").textContent()).toBe(fake.card.title);
    expect(await card.locator(".yt-comment-text").textContent()).toBe(fake.card.comment.text);
    expect(await card.locator(".yt-comment-text b").count()).toBe(0);
    expect(await card.getByRole("link").getAttribute("href")).toBe("https://www.youtube.com/watch?v=abcdefghijk");
    expect(await card.getByRole("link").getAttribute("target")).toBe("_blank");
    expect(await card.locator(".yt-comment-more").textContent()).toContain("+8 more");
    expect(await card.evaluate(element => element.getBoundingClientRect().bottom <= document.getElementById("next-footer")!.getBoundingClientRect().top)).toBe(true);
    expect(await card.evaluate(element => getComputedStyle(element).animationName)).toBe("none");
    // Closed from the keyboard, focus goes back to where it was just before the card, not to where it was when the card appeared.
    const elsewhere = eligible.page.getByRole("button", { name: "History", exact: true });
    await eligible.page.keyboard.press("Tab");
    await elsewhere.focus();
    await card.getByRole("link").focus();
    await card.getByRole("button", { name: "Close YouTube notification" }).focus();
    await eligible.page.keyboard.press("Enter");
    await expect.poll(() => card.count()).toBe(0);
    expect(await elsewhere.evaluate(element => element === document.activeElement)).toBe(true);
    // The keys that reached and closed it were not typing, so the note follows without the 30-second wait.
    await card.getByText("You can turn these off in Your settings").waitFor({ timeout: 12_000 });
    await eligible.page.keyboard.press("Escape");
    await expect.poll(() => card.count()).toBe(0);
    expect(fake.state(other).presented).toBe(true);
    await eligible.context.close();
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
    expect(await evidence()).toEqual(beforeEvidence);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);

  } finally { await browser.close(); await h.stop(); }
}, 180_000);

// The read-only account fixture above deliberately projects scriptPresence:false.
// Use the real shared-catalog host for an editable script: membership, admission
// generation, collaboration ticket and persistence must agree at the actual host.
// Only the Research session and comment endpoints are synthetic here.
it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
  "keeps live typing, caret and saved history intact at $width x $height",
  async viewport => {
    const h = await sharedNextHost();
    try {
      const liveFake = syntheticBackend();
      liveFake.enableDelivery();
      liveFake.card.showGuidance = true;
      const actor = h.ids.editor;
      const origin = "http://127.0.0.1:" + h.port;
      const { document: savedDocument, revision } = await h.documents.getDocument(h.projectId, h.as("owner"));
      const other = narration("Another row");
      savedDocument.activeDraft.blocks.push(other);
      await h.documents.putDocument(h.projectId, h.as("owner"), { expectedRevision: revision, clientMutationId: randomUUID(), document: savedDocument });
      const row = savedDocument.activeDraft.blocks.find(block => block.type === "narration");
      if (!row || row.type !== "narration") throw new Error("Missing synthetic narration");
      let startingPage: Page | undefined;
      const page = await h.open("editor", "", h.projectId, async page => {
        startingPage = page;
        // Match the 30s startup allowance used by live footage/saved tests.
        // The shared host's default 10s is too short to distinguish slow
        // startup from a notification failure under managed runner load.
        page.setDefaultTimeout(30_000);
        await page.setViewportSize(viewport);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.route(origin + "/api/session", route => route.fulfill({ json: {
          authenticated: true, registered: true, youtubeComments: true,
          user: { id: actor, displayName: "Synthetic account" }, csrfToken: "research-" + actor,
        } }));
        await page.route(url => url.origin === origin && (url.pathname === endpoint || url.pathname.startsWith(endpoint + "/")),
          route => liveFake.handle(route, actor));
      }).catch(async (cause: unknown) => {
        const startup = await startingPage?.evaluate(() => ({
          state: document.getElementById("next-frame")?.dataset.state,
          status: document.getElementById("next-status")?.textContent,
        })).catch(() => undefined);
        throw new Error(`Shared Authoring startup at ${viewport.width}x${viewport.height}: ${JSON.stringify(startup)}; ${h.errors.join("; ")}`, { cause });
      });
      page.setDefaultTimeout(10_000);
      const evidence = async () => Promise.all([
        h.admin.query<Record<string, unknown>>("SELECT * FROM stt_authoring.stt_document_revisions WHERE project_id=$1 ORDER BY revision", [h.projectId]),
        h.admin.query<Record<string, unknown>>("SELECT * FROM stt_authoring.stt_document_checkpoints WHERE project_id=$1", [h.projectId]),
        h.admin.query<Record<string, unknown>>("SELECT * FROM stt_authoring.stt_build_submissions WHERE project_id=$1", [h.projectId]),
        h.admin.query<Record<string, unknown>>("SELECT * FROM stt_authoring.vera_project_write_sessions WHERE project_id=$1", [h.projectId]),
      ]).then(results => results.map(result => result.rows));
      const suffix = " there is more";
      const expected = row.text + suffix;
      // Bound the actual writable-row wait independently of the whole test;
      // a lost collaboration connection must fail here, not time out at teardown.
      await page.locator(`[data-prose="${row.id}"][contenteditable="true"]`).waitFor({ timeout: 12_000 });
      await caret(page, row.id, row.text.length);
      // Actual keys span the first due time. Keep every character and caret,
      // then wait for the real 30-second idle guard.
      await page.keyboard.type(suffix, { delay: 850 });
      expect(liveFake.calls.filter(call => call.path.endsWith("/claim"))).toEqual([]);
      const savedRow = async () => (await h.documents.getDocument(h.projectId, h.as("owner"))).document.activeDraft.blocks.find(block => block.id === row.id);
      await expect.poll(savedRow, { timeout: 10_000 }).toMatchObject({ text: expected });
      await expect.poll(() => place(page)).toEqual([row.id, expected.length, expected.length]);
      const liveBefore = await h.documents.getDocument(h.projectId, h.as("owner"));
      const liveEvidence = await evidence();
      const scrollTop = () => page.locator("#next-page-scroller").evaluate(element => element.scrollTop);
      const beforeScroll = await scrollTop();
      const smallCard = page.locator(".yt-comment-card");
      expect(await smallCard.count()).toBe(0);
      await smallCard.waitFor({ timeout: 40_000 });
      expect(await place(page)).toEqual([row.id, expected.length, expected.length]);
      expect(await scrollTop()).toBe(beforeScroll);
      expect(await smallCard.evaluate(element => {
        const rect = element.getBoundingClientRect(), footer = document.getElementById("next-footer")!.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.top >= 0 &&
          rect.right <= innerWidth && rect.bottom <= footer.top && getComputedStyle(element).animationName === "none";
      })).toBe(true);
      if (process.env.VERA_DESIGN_EVIDENCE_DIR) await page.screenshot({
        path: join(process.env.VERA_DESIGN_EVIDENCE_DIR, `2000-card-${viewport.width}x${viewport.height}.png`) });
      expect(await h.documents.getDocument(h.projectId, h.as("owner"))).toEqual(liveBefore);
      expect(await evidence()).toEqual(liveEvidence);
      // The person goes on in another row while the card is up. Closing it with the mouse leaves the cursor there.
      const close = page.getByRole("button", { name: "Close YouTube notification" });
      await caret(page, other.id, other.text.length);
      await page.keyboard.type(" too");
      await page.keyboard.press("ArrowLeft");
      const at = other.text.length + 3;
      await expect.poll(() => place(page)).toEqual([other.id, at, at]);
      await close.click();
      await expect.poll(() => smallCard.count()).toBe(0);
      expect(await place(page)).toEqual([other.id, at, at]);

      // The same for the note that follows it, which appears while the cursor is in that row.
      await smallCard.getByText("You can turn these off in Your settings").waitFor({ timeout: 40_000 });
      expect(await place(page)).toEqual([other.id, at, at]);
      if (process.env.VERA_DESIGN_EVIDENCE_DIR) await page.screenshot({
        path: join(process.env.VERA_DESIGN_EVIDENCE_DIR, `2000-note-${viewport.width}x${viewport.height}.png`) });
      await caret(page, row.id, 3);
      if (viewport.width === 1280) {
        await close.click();
        await expect.poll(() => smallCard.count()).toBe(0);
        expect(await place(page)).toEqual([row.id, 3, 3]);
      } else {
        // From the text, Escape closes it and goes on to the row's visual, as Escape always does.
        await page.keyboard.press("Escape");
        await expect.poll(() => smallCard.count()).toBe(0);
        await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-z20-block]")?.getAttribute("data-z20-block"))).toBe(row.id);
      }
      await expect.poll(async () => (await h.documents.getDocument(h.projectId, h.as("owner"))).document.activeDraft.blocks
        .flatMap(block => block.type === "narration" ? [block.text] : [])).toEqual([expected, other.text + " too"]);
      expect(liveFake.state(actor).presented).toBe(true);
      expect(h.errors).toEqual([]);
      await page.context().close();
    } finally { await h.stop(); }
  }, 180_000);
