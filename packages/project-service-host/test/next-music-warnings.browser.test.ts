import { randomUUID } from "node:crypto";
import { sha256CanonicalJson } from "@vera/contracts/compiler-core";
import { chromium, type Response } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

it("#2520 shows the real latest completed build's sound warnings in rebuilt Authoring", async () => {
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
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    await context.addCookies([{ name: "qa_account", value: h.cookies.viewer!.slice(11), url: h.origin,
      httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    let receipt: Response | undefined;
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

it("#2520 distinguishes no report, overflow, an empty report and a failed optional read", async () => {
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
    const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, reducedMotion: "reduce" });
    await context.addCookies([{ name: "qa_account", value: h.cookies.viewer!.slice(11), url: h.origin,
      httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const panel = page.getByRole("region", { name: "Latest build" });
    const status = panel.getByRole("status");
    const items = panel.getByRole("listitem");
    await page.goto(h.origin + "/next/?project=" + h.projectId);
    await panel.waitFor();
    expect(await status.textContent()).toBe("No completed build report is available for this project yet.");
    expect(await items.count()).toBe(0);

    const overflow = await publish([
      { code: "MUSIC_FILE_MISSING", message: "bed.wav is missing." },
      { code: "MORE_MUSIC_WARNINGS", message: "More warnings were omitted." },
    ], "2025-01-01T00:00:00.000Z");
    await page.reload();
    await panel.waitFor();
    expect(await status.textContent()).toBe(`Build ${overflow} · saved script · sound warnings.`);
    expect(await items.allTextContents()).toEqual([
      "Sound file missing: bed.wav is missing.", "Additional warnings: More warnings were omitted.",
    ]);

    const empty = await publish([], "2025-01-01T00:00:01.000Z");
    await page.reload();
    await panel.waitFor();
    expect(await status.textContent()).toBe(`Build ${empty} · saved script · no sound warnings.`);
    expect(await items.count()).toBe(0);

    await page.route(h.origin + "/authoring" + path, route => route.fulfill({ status: 503, json: { error: "unavailable" } }));
    await page.reload();
    await panel.waitFor();
    expect(await status.textContent()).toBe("Latest build warnings could not be loaded.");
    expect(await items.count()).toBe(0);
    expect(await page.locator("#next-frame[data-project-id='" + h.projectId + "']").count()).toBe(1);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(saved);
  } finally { await browser.close(); await h.stop(); }
}, 90_000);
