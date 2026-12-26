import { randomUUID } from "node:crypto";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { expect, it } from "vitest";
import { deriveResearchClipOverlapUsageV2 } from "@vera/contracts/authoring-v2";
import type { MutationReceipt } from "@vera/project-documents";
import { accountFixture } from "./account-fixture.js";
import { failRestoreDraftReadsOnReload, restoreDraftReadAttempts, storedRestoreDrafts } from "./restore-draft-read-fixture.js";
import { researchCandidate, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
const wait = { timeout: 15_000 };
const first = (page: Page) => page.locator("[data-narration-editor]").first();
const panel = (page: Page) => page.locator("#history-panel");
const restore = (page: Page, id: string) =>
  panel(page).locator(`[data-checkpoint-id="${id}"]`).getByRole("button", { name: "Restore", exact: true });
const ready = (page: Page) => expect.poll(() => page.locator("#open-prompter").isEnabled(), wait).toBe(true);
const head = (page: Page) => page.evaluate<{ revision: number; digest: string; liveSequence: number } | null>(
  "import('/app.js').then(app => app.acknowledgedSavedHead().head)");

async function actor(browser: Browser, h: Fixture, who: string, width = 1280,
  prepare?: (context: BrowserContext) => Promise<unknown>) {
  const context = await browser.newContext({ viewport: { width, height: width === 1024 ? 768 : 800 } });
  await prepare?.(context);
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
    url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  await context.addInitScript(() => {
    const Socket = window.WebSocket;
    window.WebSocket = class extends Socket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        window.addEventListener("test-network-disconnect", () => { this.close(); }, { once: true });
      }
    };
  });
  const page = await context.newPage();
  await page.goto(h.origin + "/classic?project=" + h.projectId);
  await ready(page);
  return page;
}
// #1412: the Producer-approved wording, exactly.
const restoreNotice = "A checkpoint was restored while you were offline. Your edits were kept as a draft.";
const notice = (page: Page) => page.locator(".collaboration-panel__restore-notice");
const announced = (page: Page) => page.locator(".collaboration-panel__live").evaluate(
  (el, text) => (el.textContent ?? "").split(text).length - 1, restoreNotice);
async function goOffline(page: Page) {
  await page.context().setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("test-network-disconnect")));
  await expect.poll(() => page.locator("#save-status").innerText(), wait).toBe("offline");
}
/** The wrapped line is whole, inside the bar, and neither covers nor is covered by anything. */
const noticeLayout = (page: Page) => notice(page).evaluate(el => {
  const range = document.createRange();
  range.selectNodeContents(el);
  const lines = [...range.getClientRects()];
  const box = el.getBoundingClientRect(), bar = el.closest(".app-bar")!.getBoundingClientRect();
  const overlaps = [...document.querySelectorAll<HTMLElement>(
    "#script-title, .project-heading-actions, .collaboration-panel__sync, .collaboration-panel__presence, .toolbar-controls > *")]
    .filter(other => {
      const b = other.getBoundingClientRect();
      return b.width > 0 && b.height > 0 && b.left < box.right - 1 && b.right > box.left + 1 &&
        b.top < box.bottom - 1 && b.bottom > box.top + 1;
    }).map(other => other.id || other.className);
  return { overlaps, clipped: el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
    inBar: box.left >= 0 && box.right <= innerWidth && box.top >= bar.top && box.bottom <= bar.bottom,
    onTop: lines.length > 0 && lines.every(line =>
      el.contains(document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2))),
    rowsBelow: document.querySelector("#script-rows [data-row-id]")!.getBoundingClientRect().top >= bar.bottom };
});
async function checkpoint(h: Fixture) {
  const source = await h.documents.getDocument(h.projectId, h.actors.owner!);
  const checkpointId = randomUUID();
  await h.documents.createCheckpoint(h.projectId, h.actors.owner!, {
    checkpointId, clientMutationId: randomUUID(), sourceRevision: source.revision, name: "Frozen fixture",
  });
  return { source, checkpointId };
}
async function edit(page: Page, text: string) {
  await first(page).fill(text);
  await first(page).blur();
  await ready(page);
}
async function openHistory(page: Page, id: string) {
  await page.locator("#open-history").click();
  await expect.poll(() => restore(page, id).isEnabled(), wait).toBe(true);
}
const endpoint = (h: Fixture, id: string) => `/authoring/projects/${h.projectId}/checkpoints/${id}/restore`;

it.each([1024, 1280])("#792 guarded account Restore retries an interrupted receipt and advances the peer once (%i)", async width => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const editor = await actor(browser, h, "editor", width);
    const owner = await actor(browser, h, "owner");
    const { source, checkpointId } = await checkpoint(h);
    const original = await first(editor).innerText();
    const later = original + " Intervening fixture.";
    await edit(editor, later);
    await expect.poll(() => first(owner).innerText(), wait).toBe(later);
    await ready(owner);
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const basis = await head(editor);
    expect(basis).toMatchObject({ revision: before.revision, digest: before.digest });
    const frozen = await h.documents.getCheckpoint(h.projectId, h.actors.owner!, checkpointId);
    await openHistory(editor, checkpointId);
    const bodies: unknown[] = [];
    const path = endpoint(h, checkpointId);
    await editor.route("**" + path, async route => {
      bodies.push(route.request().postDataJSON() as unknown);
      if (bodies.length === 1) {
        const response = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
        expect(response.status()).toBe(200);
        await route.abort();
      } else await route.continue();
    });
    await restore(editor, checkpointId).click();
    const retry = panel(editor).getByRole("button", { name: "Retry restore" });
    await expect.poll(() => retry.isEnabled(), wait).toBe(true);
    await expect.poll(() => first(owner).innerText(), wait).toBe(original);
    const reply = editor.waitForResponse(r => r.url().endsWith(path) && r.request().method() === "POST");
    await retry.click();
    const response = await reply;
    expect(response.status()).toBe(200);
    const receipt = await response.json() as MutationReceipt;
    expect(receipt).toMatchObject({ projectId: h.projectId, revision: before.revision + 1,
      digest: source.digest, duplicateDelivery: true });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toEqual(bodies[1]);
    expect(bodies[0]).toMatchObject({ expectedRevision: before.revision, clientMutationId: receipt.clientMutationId,
      writeSessionId: expect.any(String) as unknown, liveHead: { digest: basis!.digest, liveSequence: basis!.liveSequence } });
    for (const page of [editor, owner]) {
      await expect.poll(() => first(page).innerText(), wait).toBe(original);
      await expect.poll(() => head(page), wait).toMatchObject({ revision: receipt.revision, digest: source.digest });
    }
    const restored = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(restored).toMatchObject({ revision: receipt.revision, digest: source.digest, document: source.document });
    expect(await h.documents.getCheckpoint(h.projectId, h.actors.owner!, checkpointId)).toEqual(frozen);
    expect((await h.documents.getDocumentRevision(h.projectId, h.actors.owner!, before.revision)).document).toEqual(before.document);
    expect((await h.documents.getDocumentRevision(h.projectId, h.actors.owner!, receipt.revision)).attribution.restoreOrigin)
      .toMatchObject({ checkpointId, sourceRevision: source.revision, sourceDigest: source.digest });
    await expect.poll(() => panel(editor).innerText(), wait).toContain("Checkpoint restored as revision " + receipt.revision);
    expect(await editor.locator("#history-sidebar").evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1;
    })).toBe(true);
  } finally { await browser?.close(); await h.stop(); }
}, 120_000);

it("#792 refuses a concurrent saved peer edit at the guarded account route", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const editor = await actor(browser, h, "editor");
    const owner = await actor(browser, h, "owner");
    const { checkpointId } = await checkpoint(h);
    const original = await first(owner).innerText();
    await openHistory(editor, checkpointId);
    const path = endpoint(h, checkpointId);
    const later = original + " Concurrent peer edit.";
    await editor.route("**" + path, async route => {
      await edit(owner, later);
      await route.continue();
    });
    const reply = editor.waitForResponse(r => r.url().endsWith(path));
    await restore(editor, checkpointId).click();
    expect((await reply).status()).toBe(409);
    await expect.poll(() => panel(editor).innerText(), wait).toContain("The saved script changed");
    await expect.poll(() => first(editor).innerText(), wait).toBe(later);
    const current = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(current.document.activeDraft.blocks[0]).toMatchObject({ text: later });
    const revisions = await h.documents.listDocumentRevisions(h.projectId, h.actors.owner!);
    expect(revisions.revisions.some(revision => revision.restoreOrigin !== null)).toBe(false);
  } finally { await browser?.close(); await h.stop(); }
}, 120_000);

it.each([1024, 1280])("#792 keeps a returning peer's pre-restore offline draft out of the restored head until explicit reconciliation (%i)", async width => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const editor = await actor(browser, h, "editor", width);
    const owner = await actor(browser, h, "owner");
    const { source, checkpointId } = await checkpoint(h);
    const original = await first(owner).innerText();
    await edit(owner, original + " Intervening saved edit.");
    await expect.poll(() => first(editor).innerText(), wait).toContain("Intervening saved edit.");
    await ready(editor);
    await goOffline(editor);
    expect(await notice(editor).isVisible()).toBe(false);
    await first(editor).fill(original + " Intervening saved edit. Retain my offline draft.");
    await first(editor).blur();
    await expect.poll(() => first(editor).innerText(), wait).toContain("Retain my offline draft.");
    await openHistory(owner, checkpointId);
    const reply = owner.waitForResponse(r => r.url().endsWith(endpoint(h, checkpointId)));
    await restore(owner, checkpointId).click();
    const response = await reply;
    expect(response.status()).toBe(200);
    const receipt = await response.json() as MutationReceipt;
    await expect.poll(() => head(owner), wait).toMatchObject({ revision: receipt.revision, digest: source.digest });
    await editor.context().setOffline(false);
    // #1095: the service refuses the pre-Restore Yjs update by restore epoch.
    // The returning peer shows the restored head and keeps its offline text
    // only as a retained draft for deliberate reconciliation.
    const drafts = () => editor.evaluate<string[]>(`import('/app.js').then(app =>
      app.currentLiveAuthoring().read().retainedRestoreDrafts.map(draft => JSON.stringify(draft.root)))`);
    await expect.poll(async () => (await drafts()).length, wait).toBe(1);
    expect((await drafts())[0]).toContain("Retain my offline draft.");
    await expect.poll(() => first(editor).innerText(), wait).toBe(original);
    await expect.poll(() => head(editor), wait).toMatchObject({ revision: receipt.revision, digest: source.digest });
    expect(await editor.evaluate<boolean>(
      "import('/app.js').then(app => app.currentLiveAuthoring().read().hasUnsyncedChanges)")).toBe(false);
    // Reconnect settles without a further saved revision from the old draft.
    await ready(editor);
    const current = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(current).toMatchObject({ revision: receipt.revision, digest: source.digest, document: source.document });
    expect(await first(owner).innerText()).toBe(original);
    const revisions = await h.documents.listDocumentRevisions(h.projectId, h.actors.owner!);
    expect(revisions.revisions[0]!.revision).toBe(receipt.revision);

    // #1412: only the returning peer is told, once, and the line hides nothing.
    await expect.poll(() => notice(editor).isVisible(), wait).toBe(true);
    expect(await notice(editor).innerText()).toBe(restoreNotice);
    expect(await announced(editor)).toBe(1);
    expect(await notice(owner).isVisible()).toBe(false);
    expect(await announced(owner)).toBe(0);
    expect(await noticeLayout(editor)).toEqual({ overlaps: [], clipped: false, inBar: true, onTop: true, rowsBelow: true });
    if (process.env.VERA_NOTICE_SHOTS) {
      await editor.screenshot({ path: `${process.env.VERA_NOTICE_SHOTS}/notice-${width}.png` });
    }
    // #1193: the same real retained draft cannot be read on reload. This
    // must not affect the acknowledged live head or start a write retry.
    const records = await storedRestoreDrafts(editor);
    expect(records).toHaveLength(1);
    await failRestoreDraftReadsOnReload(editor);
    let tickets = 0;
    editor.on("request", request => { if (request.url().endsWith("/collaboration-ticket")) tickets++; });
    await editor.reload();
    await ready(editor);
    const warning = editor.locator(".collaboration-panel__draft-read-notice");
    const tryAgain = editor.locator(".collaboration-panel__retry");
    await expect.poll(() => warning.innerText(), wait).toBe("Saved Restore drafts could not be loaded.");
    expect(await warning.isVisible()).toBe(true);
    expect(await editor.locator(".collaboration-panel__sync").innerText()).toBe("Synced");
    expect(await head(editor)).toMatchObject({ revision: receipt.revision, digest: source.digest });
    expect(await drafts()).toEqual([]);
    expect(await restoreDraftReadAttempts(editor)).toBe(1);
    const connectedTickets = tickets;
    await tryAgain.click();
    await expect.poll(() => restoreDraftReadAttempts(editor), wait).toBe(2);
    await expect.poll(() => tryAgain.isEnabled(), wait).toBe(true);
    expect(await warning.isVisible()).toBe(true);
    await tryAgain.click();
    await expect.poll(() => warning.isVisible(), wait).toBe(false);
    expect(await restoreDraftReadAttempts(editor)).toBe(3);
    expect(tickets).toBe(connectedTickets);
    expect(await storedRestoreDrafts(editor)).toEqual(records);
    expect(await head(editor)).toMatchObject({ revision: receipt.revision, digest: source.digest });
    // The saved draft is loaded, but it is no longer news.
    await expect.poll(async () => (await drafts()).length, wait).toBe(1);
    expect((await drafts())[0]).toContain("Retain my offline draft.");
    expect(await first(editor).innerText()).toBe(original);
    expect(await notice(editor).isVisible()).toBe(false);
    expect(await announced(editor)).toBe(0);
  } finally { await browser?.close(); await h.stop(); }
}, 120_000);

it("#1412 shows no draft notice when offline edits return without a Restore", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const editor = await actor(browser, h, "editor");
    const owner = await actor(browser, h, "owner");
    const later = await first(editor).innerText() + " Ordinary offline edit.";
    await goOffline(editor);
    await first(editor).fill(later);
    await first(editor).blur();
    await editor.context().setOffline(false);
    await expect.poll(() => first(owner).innerText(), wait).toBe(later);
    await ready(editor);
    await expect.poll(() => editor.locator(".collaboration-panel__sync").innerText(), wait).toBe("Synced");
    expect(await first(editor).innerText()).toBe(later);
    expect(await notice(editor).isVisible()).toBe(false);
    expect(await announced(editor)).toBe(0);
  } finally { await browser?.close(); await h.stop(); }
}, 120_000);

it("#792 disables Restore for pending edits and retries the exact request after the service was unavailable", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    // The connected socket forwards every frame, but can hold the server's
    // acknowledgments so a narration edit stays pending while online.
    let held: Array<string | Buffer> | null = null;
    let toPage: ((message: string | Buffer) => void) | undefined;
    const owner = await actor(browser, h, "owner", 1280, context => context.routeWebSocket(/\/collaboration/u, page => {
      const server = page.connectToServer();
      page.onMessage(message => { server.send(message); });
      toPage = message => { page.send(message); };
      server.onMessage(message => { if (held) held.push(message); else page.send(message); });
    }));
    const { checkpointId, source } = await checkpoint(h);
    const original = await first(owner).innerText();
    await edit(owner, original + " Later saved edit.");
    // History is first opened while the connected edit is still pending.
    held = [];
    await first(owner).fill(original + " Later saved edit. Pending narration.");
    await first(owner).blur();
    await expect.poll(() => owner.evaluate<boolean>(
      "import('/app.js').then(app => app.currentLiveAuthoring().read().hasUnsyncedChanges)"), wait).toBe(true);
    expect(await owner.evaluate<string>("import('/app.js').then(app => app.currentLiveAuthoring().read().state)")).not.toBe("offline");
    await owner.locator("#open-history").click();
    await expect.poll(() => restore(owner, checkpointId).count(), wait).toBe(1);
    expect(await restore(owner, checkpointId).isDisabled()).toBe(true);
    expect(held.length).toBeGreaterThan(0);
    const release = held;
    held = null;
    for (const message of release) toPage!(message);
    await ready(owner);
    await expect.poll(() => restore(owner, checkpointId).isEnabled(), wait).toBe(true);
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(JSON.stringify(before.document.activeDraft)).toContain("Pending narration.");
    const title = owner.locator("#project-title");
    const savedTitle = await title.inputValue();
    await title.fill("");
    await expect.poll(() => restore(owner, checkpointId).isDisabled(), wait).toBe(true);
    expect(await title.inputValue()).toBe("");
    await title.fill(savedTitle);
    await title.blur();
    await ready(owner);
    await expect.poll(() => restore(owner, checkpointId).isEnabled(), wait).toBe(true);

    // The saved-head store fails inside the authorized route's transaction.
    await h.db.exec(`CREATE FUNCTION fixture_restore_unavailable() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'fixture restore store unavailable'; END $$;
      CREATE TRIGGER fixture_restore_unavailable BEFORE INSERT ON stt_document_restores
      FOR EACH ROW EXECUTE FUNCTION fixture_restore_unavailable();`);
    const bodies: unknown[] = [];
    const path = endpoint(h, checkpointId);
    owner.on("request", request => { if (request.url().endsWith(path)) bodies.push(request.postDataJSON() as unknown); });
    const refused = owner.waitForResponse(r => r.url().endsWith(path));
    await restore(owner, checkpointId).click();
    expect((await refused).status()).toBe(503);
    await expect.poll(() => panel(owner).innerText(), wait).toContain("Restore is unavailable");
    expect(await first(owner).innerText()).toContain("Pending narration.");
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
    await h.db.exec("DROP TRIGGER fixture_restore_unavailable ON stt_document_restores");
    const reply = owner.waitForResponse(r => r.url().endsWith(path));
    await panel(owner).getByRole("button", { name: "Retry restore" }).click();
    expect((await reply).status()).toBe(200);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toEqual(bodies[1]);
    await expect.poll(() => head(owner), wait).toMatchObject({ revision: before.revision + 1, digest: source.digest });
  } finally { await browser?.close(); await h.stop(); }
}, 120_000);

it("#792 the real account route refuses a role change before Restore commits", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const owner = await actor(browser, h, "owner");
    const editor = await actor(browser, h, "editor");
    const { checkpointId } = await checkpoint(h);
    const original = await first(owner).innerText();
    await edit(owner, original + " Retained newer edit.");
    await expect.poll(() => first(editor).innerText(), wait).toContain("Retained newer edit.");
    await ready(editor);
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    await openHistory(editor, checkpointId);
    const path = endpoint(h, checkpointId);
    await editor.route("**" + path, async route => {
      await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "viewer");
      await route.continue();
    });
    const reply = editor.waitForResponse(r => r.url().endsWith(path));
    await restore(editor, checkpointId).click();
    expect((await reply).status()).toBe(403);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
    expect(await first(owner).innerText()).toContain("Retained newer edit.");
  } finally { await browser?.close(); await h.stop(); }
}, 120_000);

it("#792 the Library usage index and jump target follow the restored head", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    const clip = researchCandidate();
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const withClip = structuredClone(saved.document);
    const occurrence = researchOccurrence(700, false);
    withClip.activeDraft.blocks.push(occurrence);
    await h.documents.putDocument(h.projectId, h.actors.owner!,
      { expectedRevision: saved.revision, clientMutationId: randomUUID(), document: withClip });
    const { checkpointId } = await checkpoint(h);
    await h.documents.putDocument(h.projectId, h.actors.owner!,
      { expectedRevision: saved.revision + 1, clientMutationId: randomUUID(), document: saved.document });
    browser = await chromium.launch();
    // Account mode has no Research catalog. Supply the catalog and calculate
    // full-range usage from the actual saved head on each request.
    const owner = await actor(browser, h, "owner", 1280, context => context.route("**/authoring/research/**", route => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ json: path.endsWith("/projects") ? { projects: [{ id: clip.projectId, name: "Synthetic Research" }] }
        : path.endsWith("/clips") ? { clips: [clip] } : path.endsWith("/quotes") ? { quotes: [], nextOffset: null }
          : { stills: [], items: [], nextOffset: null } });
    }));
    await owner.route("**/authoring/research-footage-overlap", async route => {
      const current = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const overlap = deriveResearchClipOverlapUsageV2(current.document, clip);
      await route.fulfill({ json: {
        timelineProjectId: h.projectId, researchProjectId: clip.projectId,
        basis: { revision: current.revision, digest: current.digest, rowEditRevision: current.document.rowEditRevision ?? 0 },
        candidates: [{ clipId: clip.id, clipVersion: clip.version, ...overlap }],
      } });
    });
    const library = owner.locator("#footage-panel");
    const usage = () => library.locator(".footage-item__usage").first().textContent();
    await owner.getByRole("button", { name: "Library", exact: true }).click();
    await library.getByLabel("Show used").check();
    await expect.poll(usage, wait).toBe("Unused");
    await owner.getByRole("button", { name: "Close Library" }).click();
    await openHistory(owner, checkpointId);
    const reply = owner.waitForResponse(r => r.url().endsWith(endpoint(h, checkpointId)));
    await restore(owner, checkpointId).click();
    expect((await reply).status()).toBe(200);
    await expect.poll(() => owner.locator(`[data-row-id="${occurrence.id}"]`).count(), wait).toBe(1);
    await owner.getByRole("button", { name: "Library", exact: true }).click();
    await expect.poll(usage, wait).toBe("Used 1×");
    await library.getByRole("button", { name: "Jump to use 1" }).click();
    await expect.poll(() => owner.evaluate(() => document.activeElement?.closest("[data-row-id]")?.getAttribute("data-row-id")), wait)
      .toBe(occurrence.id);
  } finally { await browser?.close(); await h.stop(); }
}, 120_000);

it.each([false, true])("#1804 open Library follows a peer's saved deletion (late old response: %s)", async late => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  let releaseOld!: () => void;
  let releaseNew!: () => void;
  const oldDelay = new Promise<void>(resolve => { releaseOld = resolve; });
  const newDelay = new Promise<void>(resolve => { releaseNew = resolve; });
  try {
    const clip = researchCandidate();
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const document = structuredClone(saved.document);
    const occurrence = researchOccurrence(700, false);
    document.activeDraft.blocks.push(occurrence);
    await h.documents.putDocument(h.projectId, h.actors.owner!,
      { expectedRevision: saved.revision, clientMutationId: randomUUID(), document });
    const initial = await h.documents.getDocument(h.projectId, h.actors.owner!);
    browser = await chromium.launch();
    const owner = await actor(browser, h, "owner", 1280, context => context.route("**/authoring/research/**", route => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ json: path.endsWith("/projects") ? { projects: [{ id: clip.projectId, name: "Synthetic Research" }] }
        : path.endsWith("/clips") ? { clips: [clip] } : path.endsWith("/quotes") ? { quotes: [], nextOffset: null }
          : { stills: [], items: [], nextOffset: null } });
    }));
    const editor = await actor(browser, h, "editor");
    const requests: number[] = [];
    await owner.route("**/authoring/research-footage-overlap", async route => {
      const current = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const overlap = deriveResearchClipOverlapUsageV2(current.document, clip);
      const input = route.request().postDataJSON() as { expectedRevision: number; expectedDigest: string };
      expect(input).toMatchObject({ expectedRevision: current.revision, expectedDigest: current.digest });
      requests.push(current.revision);
      if (current.revision === initial.revision && late) await oldDelay;
      if (current.revision > initial.revision) await newDelay;
      await route.fulfill({ json: {
        timelineProjectId: h.projectId, researchProjectId: clip.projectId,
        basis: { revision: current.revision, digest: current.digest, rowEditRevision: current.document.rowEditRevision ?? 0 },
        candidates: [{ clipId: clip.id, clipVersion: clip.version, ...overlap }],
      } });
    });
    const library = owner.locator("#footage-panel");
    const usage = () => library.locator(".footage-item__usage").first().textContent();
    const jumps = library.getByRole("button", { name: "Jump to use 1" });
    await owner.getByRole("button", { name: "Library", exact: true }).click();
    await library.getByLabel("Show used").check();
    await expect.poll(() => requests, wait).toEqual([initial.revision]);
    await expect.poll(usage, wait).toBe(late ? "Usage unknown" : "Used 1×");
    expect(await jumps.count()).toBe(late ? 0 : 1);

    const row = editor.locator(`[data-row-id="${occurrence.id}"]`);
    await row.hover();
    await row.locator("[data-row-action-trigger]").click();
    editor.once("dialog", async dialog => await dialog.accept());
    await row.getByRole("menuitem", { name: "Delete row" }).click();
    await expect.poll(async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks
      .some(block => block.id === occurrence.id), wait).toBe(false);
    const deleted = await h.documents.getDocument(h.projectId, h.actors.owner!);
    await expect.poll(() => head(owner), wait).toMatchObject({ revision: deleted.revision, digest: deleted.digest });
    await expect.poll(usage, wait).toBe("Usage unknown");
    expect(await jumps.count()).toBe(0);
    await expect.poll(() => requests, wait).toEqual([initial.revision, deleted.revision]);
    releaseNew();
    await expect.poll(usage, wait).toBe("Unused");
    if (late) {
      const response = owner.waitForResponse(r => r.url().endsWith("/research-footage-overlap") &&
        (r.request().postDataJSON() as { expectedRevision: number }).expectedRevision === initial.revision);
      releaseOld();
      await (await response).finished();
      await owner.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(await usage()).toBe("Unused");
    }
    expect(await jumps.count()).toBe(0);
    expect(await library.isVisible()).toBe(true);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(deleted);
  } finally {
    releaseOld(); releaseNew();
    await browser?.close(); await h.stop();
  }
}, 120_000);
