import { randomUUID } from "node:crypto";
import { sha256CanonicalJson } from "@vera/contracts/compiler-core";
import { chromium, type Response as PlaywrightResponse } from "playwright";
import { expect, it } from "vitest";
import { accountFixture, isPresenceTicket } from "./account-fixture.js";
import { caret } from "./next-live-studio.js";

const viewports = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }];

it("#2520 keeps the confirmed local saved version when returning to a private-link page", async () => {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, true);
  const browser = await chromium.launch();
  try {
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const buildId = randomUUID();
    const path = `/projects/${h.projectId}/music-warnings`;
    const published = await fetch(h.origin + "/v1" + path, {
      method: "POST", headers: { authorization: h.bearers.owner!, "content-type": "application/json" },
      body: JSON.stringify({ projectId: h.projectId, documentId: saved.document.id,
        documentDigest: sha256CanonicalJson(saved.document), buildId, builtAt: "2025-01-01T00:00:00.000Z",
        musicWarnings: [{ code: "MUSIC_FILE_MISSING", message: "local warning" }] }),
    });
    expect(published.status).toBe(201);
    const viewport = viewports[0];
    const page = await browser.newPage(viewport ? { viewport } : {});
    page.setDefaultTimeout(10_000);
    await page.goto(h.origin + "/#launch=" + h.host.authoringLaunchCode!);
    await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
    await page.goto(h.origin + "/next/?project=" + h.projectId);
    await page.locator("#next-frame[data-state=ready]").waitFor();
    const panel = page.locator("#music-warning-panel");
    const status = panel.getByRole("status");
    const label = (version: string) => `Build ${buildId.slice(0, 8)} · ${version} · 1 sound warning.`;
    await expect.poll(() => status.textContent()).toBe(label("saved script"));
    const documentReads: string[] = [], writes: string[] = [];
    page.on("request", request => {
      const pathname = new URL(request.url()).pathname;
      if (!pathname.startsWith("/authoring/")) return;
      if (request.method() !== "GET") writes.push(pathname);
      else if (pathname.endsWith("/document")) documentReads.push(pathname);
    });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => status.textContent()).toBe(label("saved script"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(() => status.textContent()).toBe(label("saved script"));
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    await panel.waitFor({ state: "hidden" });
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await expect.poll(() => status.textContent()).toBe(label("saved script"));
    expect(documentReads).toEqual([]);
    expect(writes).toEqual([]);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(saved);

    const row = saved.document.activeDraft.blocks.find(block => block.type === "narration")!;
    await caret(page, row.id, 0);
    await page.keyboard.type("New ");
    await expect.poll(() => status.textContent(), { timeout: 15_000 }).toBe(label("earlier script version"));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => status.textContent()).toBe(label("earlier script version"));
  } finally { await browser.close(); await h.stop(); }
}, 90_000);

it.each(viewports)("#2520 shows the real latest completed build's sound warnings at $width x $height", async viewport => {
  const h = await accountFixture();
  const browser = await chromium.launch();
  try {
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const buildId = randomUUID();
    const warnings = [
      { code: "MUSIC_SOURCE_SHORTER", message: "<bed.wav> ends before the selected rows." },
      { code: "SPEECH_OVER_NARRATION", message: "Speech clip.wav plays over narration." },
    ];
    const path = `/projects/${h.projectId}/music-warnings`;
    const published = await fetch(h.origin + "/v1" + path, {
      method: "POST", headers: { authorization: h.bearers.owner!, "content-type": "application/json" },
      body: JSON.stringify({ projectId: h.projectId, documentId: saved.document.id,
        documentDigest: sha256CanonicalJson(saved.document), buildId, builtAt: "2025-01-01T00:00:00.000Z", musicWarnings: warnings }),
    });
    expect(published.status).toBe(201);
    const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
    await context.addCookies([{ name: "qa_account", value: h.cookies.viewer!.slice(11), url: h.origin,
      httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    let receipt: PlaywrightResponse | undefined;
    page.on("response", response => {
      if (response.url() === h.origin + "/authoring" + path && response.request().method() === "GET") receipt = response;
    });
    await page.goto(h.origin + "/?project=" + h.projectId);
    await page.locator("#next-frame[data-project-id='" + h.projectId + "']").waitFor();
    const panel = page.getByRole("region", { name: "Latest build" });
    await panel.waitFor();
    await expect.poll(() => panel.getByRole("status").textContent())
      .toBe(`Build ${buildId.slice(0, 8)} · saved script · 2 sound warnings.`);
    expect(await panel.getByRole("listitem").allTextContents()).toEqual([
      "Sound ends early: <bed.wav> ends before the selected rows.",
      "Speech over narration: Speech clip.wav plays over narration.",
    ]);
    expect(await panel.locator("bed").count()).toBe(0);
    expect(receipt?.status()).toBe(200);
    expect(await receipt?.json()).toMatchObject({ report: { buildId, documentId: saved.document.id,
      documentRevision: saved.revision, musicWarnings: warnings } });
  } finally { await browser.close(); await h.stop(); }
}, 90_000);

it.each(viewports)("#2520 refreshes reports on return, save and access failure at $width x $height", async viewport => {
  const h = await accountFixture();
  const browser = await chromium.launch();
  try {
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const path = `/projects/${h.projectId}/music-warnings`;
    async function publish(musicWarnings: { code: string; message: string }[], builtAt: string) {
      const buildId = randomUUID();
      const response = await fetch(h.origin + "/v1" + path, {
        method: "POST", headers: { authorization: h.bearers.owner!, "content-type": "application/json" },
        body: JSON.stringify({ projectId: h.projectId, documentId: saved.document.id,
          documentDigest: sha256CanonicalJson(saved.document), buildId, builtAt, musicWarnings }),
      });
      expect(response.status).toBe(201);
      return buildId.slice(0, 8);
    }
    const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
    await context.addCookies([{ name: "qa_account", value: h.cookies.editor!.slice(11), url: h.origin,
      httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const writes: string[] = [], errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      if (new URL(request.url()).pathname.startsWith("/authoring/") &&
          request.method() !== "GET" && !isPresenceTicket(request, h, "editor")) writes.push(request.url());
    });
    // Install before app.js captures fetch; hold only an explicitly armed read.
    await page.addInitScript(path => {
      const original = window.fetch.bind(window);
      let heldReport: unknown;
      window.addEventListener("test-hold-warning", event => { heldReport = (event as CustomEvent).detail; });
      window.fetch = (input, init) => {
        if (heldReport && input === path) {
          const report = heldReport;
          heldReport = undefined;
          document.documentElement.dataset.testWarningHeld = "yes";
          return new Promise<Response>(resolve => window.addEventListener("test-release-warning", () => {
            const response = new Response();
            response.json = () => Promise.resolve({ report });
            resolve(response);
          }, { once: true }));
        }
        return original(input, init);
      };
    }, "/authoring" + path);
    const refresh = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const panel = page.locator("#music-warning-panel");
    const status = panel.locator("#music-warning-status");
    const items = panel.locator("li");
    const warningUrl = h.origin + "/authoring" + path;
    const bodyTop = () => page.locator("#next-body-row").evaluate(body => body.getBoundingClientRect().top);
    const precedingBottom = () => page.evaluate(() =>
      (document.querySelector("#next-script-lock") ?? document.querySelector("#next-z10-header")!.parentElement!)
        .getBoundingClientRect().bottom);
    let releaseInitial!: () => void;
    const initialGate = new Promise<void>(resolve => { releaseInitial = resolve; });
    await page.route(warningUrl, async route => { await initialGate; await route.continue(); });
    await page.goto(h.origin + "/next/?project=" + h.projectId);
    try {
      await page.locator("#next-frame[data-state=ready]").waitFor();
      expect(await panel.isVisible()).toBe(false);
      expect(await bodyTop()).toBe(await precedingBottom());
    } finally { releaseInitial(); }
    await expect.poll(() => status.textContent()).toBe("No completed build report is available for this project yet.");
    await page.unroute(warningUrl);
    expect(await panel.isVisible()).toBe(false);
    const initialBodyTop = await bodyTop();
    expect(initialBodyTop).toBe(await precedingBottom());
    expect(await items.count()).toBe(0);

    const overflow = await publish([
      { code: "MUSIC_FILE_MISSING", message: "bed.wav is missing." },
      { code: "MORE_MUSIC_WARNINGS", message: "More warnings were omitted." },
    ], "2025-01-01T00:00:00.000Z");
    await refresh();
    await expect.poll(() => status.textContent()).toBe(`Build ${overflow} · saved script · sound warnings.`);
    expect(await panel.isVisible()).toBe(true);
    expect(await items.allTextContents()).toEqual([
      "Sound file missing: bed.wav is missing.", "Additional warnings: More warnings were omitted.",
    ]);

    const empty = await publish([], "2025-01-01T00:00:01.000Z");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(() => status.textContent()).toBe(`Build ${empty} · saved script · no sound warnings.`);
    expect(await panel.isVisible()).toBe(false);
    expect(await bodyTop()).toBe(initialBodyTop);
    expect(await items.count()).toBe(0);

    // Same-page view return, no reload and no build submission.
    const returning = await publish([{ code: "MUSIC_FILE_MISSING", message: "return warning" }], "2025-01-01T00:00:02.000Z");
    await page.locator("#next-frame[data-state=ready]").waitFor();
    await page.locator("#next-z11-row2 [data-stash-btn]").click();
    await page.locator('#next-z11-row2 [data-stash-btn][aria-pressed="true"]').waitFor();
    await expect.poll(() => status.textContent()).toBe(`Build ${returning} · saved script · 1 sound warning.`);
    await page.locator("#next-z11-row2 [data-foot-btn]").click();
    await page.locator('#next-z11-row2 [data-foot-btn][aria-pressed="true"]').waitFor();
    expect(writes).toEqual([]);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(saved);

    // An actual accepted saved revision changes the existing report's label,
    // without publishing another build or reading an unsaved draft as saved.
    const row = saved.document.activeDraft.blocks.find(block => block.type === "narration")!;
    await caret(page, row.id, 0);
    await page.keyboard.type("New ");
    await expect.poll(async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).revision,
      { timeout: 15_000 }).toBeGreaterThan(saved.revision);
    await expect.poll(() => status.textContent(), { timeout: 15_000 })
      .toBe(`Build ${returning} · earlier script version · 1 sound warning.`);
    const afterSave = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const newer = { buildId: randomUUID(), documentId: saved.document.id, documentRevision: afterSave.revision + 1,
      musicWarnings: [{ code: "MUSIC_FILE_MISSING", message: "newer report" }] };
    let mode = "newer";
    await page.route(warningUrl, route => route.fulfill(mode === "denied" ? { status: 403, json: { error: "action_not_allowed" } } :
      mode === "malformed" ? { json: { report: { ...newer, musicWarnings: null } } } :
      mode === "failed" ? { status: 503, json: {} } : { json: { report: newer } }));
    await refresh();
    await expect.poll(() => status.textContent()).toBe(`Build ${newer.buildId.slice(0, 8)} · saved script version could not be confirmed · 1 sound warning.`);
    expect(await items.allTextContents()).toEqual(["Sound file missing: newer report"]);

    // Hold the first fetch in the browser itself so abort cannot prevent its
    // late success. A newer denied result must remain authoritative.
    const confirmedBodyTop = await bodyTop();
    const confirmedStatus = await status.textContent();
    await page.evaluate(report => window.dispatchEvent(new CustomEvent("test-hold-warning", { detail: report })),
      { ...newer, buildId: randomUUID(),
        musicWarnings: [{ code: "MUSIC_FILE_MISSING", message: "obsolete private warning" }] });
    await refresh();
    await page.locator('html[data-test-warning-held="yes"]').waitFor();
    expect(await panel.isVisible()).toBe(true);
    expect(await status.textContent()).toBe(confirmedStatus);
    expect(await items.allTextContents()).toEqual(["Sound file missing: newer report"]);
    expect(await bodyTop()).toBe(confirmedBodyTop);
    mode = "denied";
    await refresh();
    await expect.poll(() => status.textContent()).toBe("Latest build warnings could not be loaded.");
    expect(await panel.isVisible()).toBe(true);
    expect(await items.count()).toBe(0);
    await page.evaluate(async () => {
      window.dispatchEvent(new Event("test-release-warning"));
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    });
    expect(await status.textContent()).toBe("Latest build warnings could not be loaded.");
    expect(await items.count()).toBe(0);

    mode = "newer";
    await refresh();
    await expect.poll(() => items.allTextContents()).toEqual(["Sound file missing: newer report"]);
    mode = "malformed";
    await refresh();
    await expect.poll(() => status.textContent()).toBe("Latest build warnings could not be loaded.");
    expect(await panel.isVisible()).toBe(true);
    expect(await items.count()).toBe(0);
    mode = "newer";
    await refresh();
    await expect.poll(() => items.allTextContents()).toEqual(["Sound file missing: newer report"]);
    mode = "failed";
    await refresh();
    await expect.poll(() => status.textContent()).toBe("Latest build warnings could not be loaded.");
    expect(await panel.isVisible()).toBe(true);
    expect(await items.count()).toBe(0);

    // Back-forward-cache lifecycle: a persisted leave clears the panel, and a
    // restored page re-reads it from the current credentials.
    await page.unroute(warningUrl);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    await panel.waitFor({ state: "hidden" });
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await expect.poll(() => status.textContent()).toBe(`Build ${returning} · earlier script version · 1 sound warning.`);
    expect(await items.allTextContents()).toEqual(["Sound file missing: return warning"]);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(afterSave);
    expect(writes.filter(url => url.endsWith("/music-warnings"))).toEqual([]);
    expect(errors).toEqual([]);
    // Real membership denial, not just an injected error.
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, null);
    expect((await h.request("/authoring" + path, "editor")).status).toBe(403);
    await refresh();
    await expect.poll(async () => !await panel.isVisible() || await status.textContent() === "Latest build warnings could not be loaded.")
      .toBe(true);
    expect(await page.locator("#music-warning-list li").count()).toBe(0);
  } finally { await browser.close(); await h.stop(); }
}, 120_000);
