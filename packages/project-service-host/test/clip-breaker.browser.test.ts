import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { seedClipBreakerFixtures } from "./clip-breaker-fidelity-fixture.js";
import { shareChromium } from "./shared-chromium.js";

const launchShared = shareChromium();
const asset = (name: string) => readFile(new URL(`../browser/${name}`, import.meta.url), "utf8");

it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
  "Chromium: rebuilt Authoring observes builds and plays Clip Breaker at $width x $height", async viewport => {
    const h = await accountFixture();
    const browser = await chromium.launch();
    try {
      const { short } = await seedClipBreakerFixtures(h.documents, h.actors.owner!);
      const { projectId } = short!;
      const path = `/?project=${projectId}`;
      await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.viewer!.principalId, "viewer");
      const saved = await h.documents.getDocument(projectId, h.actors.owner!);
      const narration = saved.document.activeDraft.blocks.find(row => row.type === "narration")!;
      const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
      await context.addCookies([{ name: "qa_account", value: h.cookies.viewer!.slice(11), url: h.origin,
        httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const errors: string[] = [], writes: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        const { pathname } = new URL(request.url());
        if (pathname.startsWith("/authoring/") && !pathname.endsWith("/collaboration-ticket") && request.method() !== "GET") {
          writes.push(pathname);
        }
      });
      const build = { projectId, jobId: "synthetic-job", targetId: null as string | null,
        revision: saved.revision, documentDigest: saved.digest, mode: "studio", status: "running",
        stageKey: "compiling", leaseEpoch: 1, buildElapsedMs: 134_000, superseded: false };
      let noBuild = false, revoked = false, reads = 0;
      await page.route("**/builds/latest-display", async route => {
        reads += 1;
        if (revoked) await route.fulfill({ status: 403, json: { error: "action_not_allowed" } });
        else await route.fulfill({ json: { build: noBuild ? null : build } });
      });
      await page.goto(h.origin + path);
      const status = page.locator("#clip-breaker-status");
      const offer = status.getByRole("button", { name: /Play while you wait/u });
      const game = page.getByRole("dialog", { name: "Clip Breaker" });
      const progress = status.getByRole("progressbar");
      await progress.waitFor();
      expect(await progress.getAttribute("aria-valuenow")).toBe("28");
      expect(await offer.isVisible()).toBe(false);
      await offer.waitFor();
      noBuild = true;
      await status.waitFor({ state: "hidden" });
      expect(await progress.isVisible()).toBe(false);
      expect(await offer.isVisible()).toBe(false);
      expect(await game.isVisible()).toBe(false);
      noBuild = false;
      await offer.waitFor();
      expect(await game.isVisible()).toBe(false);
      await offer.press("Enter");
      await game.waitFor();
      const field = game.getByRole("group", { name: "Playfield" });
      const close = game.getByRole("button", { name: "Close Clip Breaker (Esc)" });
      const focusRing = (node: Element) => {
        const style = getComputedStyle(node);
        return { active: node === document.activeElement, width: style.outlineWidth,
          style: style.outlineStyle, color: style.outlineColor, offset: style.outlineOffset };
      };
      const classicRing = { active: true, width: "3px", style: "solid", color: "rgb(225, 180, 94)", offset: "3px" };
      expect(await field.evaluate(focusRing)).toEqual(classicRing);
      await page.keyboard.press("Shift+Tab");
      expect(await close.evaluate(focusRing)).toEqual(classicRing);
      await page.keyboard.press("Tab");
      expect(await field.evaluate(focusRing)).toEqual(classicRing);
      const paddle = game.locator(".cb-paddle");
      const ball = game.locator(".cb-ball");
      expect(await game.locator(".cb-brick").allTextContents()).toContain(narration.text.split(/\s+/u)[0]);
      expect(await game.getByRole("button", { name: "Step ball" }).isVisible()).toBe(true);
      const paddleBefore = await paddle.getAttribute("style"), ballBefore = await ball.getAttribute("style");
      const seen = reads;
      await expect.poll(() => reads).toBeGreaterThan(seen);
      expect(await ball.getAttribute("style")).toBe(ballBefore);
      await field.press("ArrowRight");
      expect(await paddle.getAttribute("style")).not.toBe(paddleBefore);
      await field.press("Space");
      expect(await ball.getAttribute("style")).not.toBe(ballBefore);
      await field.press("Escape");
      await game.waitFor({ state: "hidden" });
      expect(await offer.evaluate(node => node === document.activeElement)).toBe(true);

      await offer.click();
      await game.waitFor();
      build.status = "verified_native";
      build.targetId = "verified-target";
      await game.getByRole("heading", { name: "Timeline ready" }).waitFor();
      expect(await game.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
      await game.getByRole("button", { name: "Open timeline" }).press("Enter");
      await status.getByText(/verified-target/u).waitFor();
      expect(await offer.isVisible()).toBe(false);

      build.status = "running"; build.leaseEpoch++;
      await offer.waitFor();
      await offer.click();
      await game.waitFor();
      build.status = "failed";
      await game.waitFor({ state: "hidden" });
      expect(await status.isVisible()).toBe(false);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("next-status");

      build.status = "running"; build.leaseEpoch++;
      await offer.waitFor();
      await offer.click();
      await game.waitFor();
      await page.goto(h.origin + "/");
      expect(await game.isVisible()).toBe(false);
      const leftAt = reads;
      await page.goBack();
      await offer.waitFor();
      expect(reads).toBeGreaterThan(leftAt);
      expect(await game.isVisible()).toBe(false);
      await offer.click();
      await game.waitFor();
      build.superseded = true;
      await game.waitFor({ state: "hidden" });
      expect(await status.isVisible()).toBe(false);

      build.superseded = false; build.leaseEpoch++;
      await offer.waitFor();
      await offer.click();
      await game.waitFor();
      revoked = true;
      await game.waitFor({ state: "hidden" });
      expect(await status.isVisible()).toBe(false);
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
      expect(await h.documents.getDocument(projectId, h.actors.owner!)).toEqual(saved);
    } finally { await browser.close(); await h.stop(); }
  }, 120_000,
);

it("Chromium: real authoring app observes the exact saved build, opens only on click and presents verified result", async () => {
  const h = await accountFixture();
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, reducedMotion: "reduce" });
    await context.addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11),
      url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    await context.addInitScript(() => localStorage.setItem("vera.clipBreaker.best", "2480"));
    const page = await context.newPage();
    const saved = await (await h.request(`/authoring/projects/${h.projectId}/document`)).json() as { revision: number; digest: string };
    const build = { projectId: h.projectId, jobId: "synthetic-job", targetId: null as string | null,
      revision: saved.revision, documentDigest: saved.digest, mode: "studio", status: "running",
      stageKey: "compiling", leaseEpoch: 1, buildElapsedMs: null as number | null };
    let responseStatus = 200, reads = 0;
    const methods: string[] = [];
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/builds/latest-display", async route => {
      reads++; methods.push(route.request().method());
      await route.fulfill({ status: responseStatus, json: { build: { ...build } } });
    });
    await page.goto(h.origin + `/classic?project=${h.projectId}`);
    const offer = page.getByRole("button", { name: /Play while you wait/ });
    const dialog = page.locator("#clip-breaker");
    const progress = dialog.getByRole("progressbar");
    await expect.poll(() => reads).toBeGreaterThan(0);
    expect(await offer.isVisible()).toBe(false);
    await offer.waitFor({ state: "visible", timeout: 15_000 });
    expect(await dialog.isVisible()).toBe(false);
    await offer.click();
    await dialog.waitFor({ state: "visible" });
    expect(await progress.getAttribute("aria-valuenow")).toBe("28");
    expect(await dialog.locator(".cb-brick").count()).toBeGreaterThan(0);
    const before = await dialog.locator(".cb-ball").getAttribute("style");
    const readCount = reads;
    await expect.poll(() => reads).toBeGreaterThan(readCount);
    expect(await dialog.locator(".cb-ball").getAttribute("style")).toBe(before);
    await dialog.getByRole("button", { name: "Step ball" }).click();
    expect(await dialog.locator(".cb-ball").getAttribute("style")).not.toBe(before);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(await dialog.locator(".cb-brick").count()).toBe(0);
    expect(await offer.evaluate(node => node === document.activeElement)).toBe(true);
    await offer.click();
    await dialog.waitFor({ state: "visible" });
    // Replacement lease is not the job the user opted into.
    build.leaseEpoch++;
    await dialog.waitFor({ state: "hidden", timeout: 10_000 });
    await offer.waitFor({ state: "visible", timeout: 15_000 });
    await offer.click();
    await dialog.waitFor({ state: "visible" });
    build.stageKey = "uploading";
    await expect.poll(() => progress.getAttribute("aria-valuenow")).toBeNull();
    const step = dialog.getByRole("button", { name: "Step ball" });
    for (let i = 0; i < 16 && await dialog.locator(".cb-gone").count() === 0; i++) await step.click();
    expect(await dialog.locator(".cb-gone").count()).toBeGreaterThan(0);
    const score = await dialog.locator("[data-cb-score]").innerText();
    expect(Number(score.replace(/[^0-9]/g, ""))).toBeGreaterThan(0);
    build.status = "verified_native"; build.targetId = "synthetic-target"; build.buildElapsedMs = 134_000;
    await dialog.getByRole("heading", { name: "Timeline ready" }).waitFor({ state: "visible" });
    expect(await progress.getAttribute("aria-valuenow")).toBe("100");
    expect(await dialog.locator("[data-cb-ready-copy]").innerText()).toBe("Ready in 2 min 14 s. 1 row.");
    expect(await dialog.locator("[data-cb-final-score]").innerText()).toBe(score);
    const best = await dialog.locator("[data-cb-final-best]").innerText();
    expect(best).toBe(await dialog.locator("[data-cb-best]").innerText());
    expect(Number(best.replace(/[^0-9]/g, ""))).toBe(2480);
    expect(await dialog.locator("[data-cb-final-best]").getAttribute("data-cb-new")).toBeNull();
    expect(await dialog.locator("[data-cb-final-level]").innerText()).toBe("Level 1");
    expect(await page.locator("#music-warning-status").isVisible()).toBe(true);
    // Click performs another exact GET and displays the verified identity, not a native URL.
    await dialog.getByRole("button", { name: "Open timeline" }).click();
    await dialog.waitFor({ state: "hidden" });
    expect(await page.locator(".cb-result").innerText()).toContain("synthetic-target");
    expect(await offer.isVisible()).toBe(false);
    build.leaseEpoch++; build.status = "running"; build.targetId = null; build.stageKey = "compiling";
    build.mode = "free"; build.buildElapsedMs = null;
    await offer.waitFor({ state: "visible", timeout: 15_000 });
    await offer.click();
    await dialog.waitFor({ state: "visible" });
    build.status = "verified_package"; build.targetId = "synthetic-free-target";
    await dialog.getByRole("button", { name: "View verified package" }).waitFor({ state: "visible" });
    expect(await dialog.locator("[data-cb-ready-copy]").innerText()).toBe("The import package has been independently verified. 1 row.");
    await dialog.getByRole("button", { name: "View verified package" }).click();
    await dialog.waitFor({ state: "hidden" });
    expect(await page.locator(".cb-result").innerText()).toContain("synthetic-free-target");
    build.leaseEpoch++; build.status = "running"; build.targetId = null; build.stageKey = "compiling";
    await offer.waitFor({ state: "visible", timeout: 15_000 });
    await offer.click();
    await dialog.waitFor({ state: "visible" });
    responseStatus = 403;
    await dialog.waitFor({ state: "hidden", timeout: 10_000 });
    expect(await dialog.locator(".cb-brick").count()).toBe(0);
    expect(await offer.isVisible()).toBe(false);
    expect(methods.every(method => method === "GET")).toBe(true);
    expect(errors).toEqual([]);
  } finally { await browser.close(); await h.stop(); }
}, 120_000);

// Test-only asset host mounts the real production HTML, CSS and controller.
// It supplies saved-document fixtures, not production fixture parameters.
it("Chromium: approved wall layouts fit both sizes; reduced motion and typed wall accessibility", async () => {
  const browser = await launchShared();
  try {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const page = await context.newPage();
    const html = await asset("index.html");
    const long = Array.from({ length: 180 }, (_, i) => `passage${i} with readable words.`).join(" ");
    const cases = [
      { text: "", rows: 3, label: "Warm-up" },
      { text: "Cold open: the harbour at dawn. Fade in title.", rows: 6, label: "Repeating script" },
      { text: long, rows: 6, label: "Passage 1" },
    ];
    for (const [width, height] of [[1024, 768], [1280, 800]] as const) {
      await page.setViewportSize({ width, height });
      for (const sample of cases) {
        await page.unrouteAll();
        await page.route("http://clip-breaker.test/**", async route => {
          const pathname = new URL(route.request().url()).pathname;
          if (pathname === "/") {
            await route.fulfill({ contentType: "text/html", body: html });
          } else if (pathname === "/app.js") {
            await route.fulfill({ contentType: "text/javascript", body: `
              import { mountClipBreaker } from "/clip-breaker.js";
              document.getElementById("authoring-view").hidden = false;
              document.getElementById("home-view").hidden = true;
              const controller = mountClipBreaker({
                dialog: document.getElementById("clip-breaker"),
                status: document.getElementById("clip-breaker-status"),
                heading: document.getElementById("music-warning-heading"),
                readBuild: async () => ({ build: { projectId: "p", jobId: "j", leaseEpoch: 1,
                  revision: 1, documentDigest: "digest", mode: "studio", status: "running", stageKey: "compiling" } }),
                openResult() {},
              });
              controller.start({ projectId: "p", revision: 1, digest: "digest", document: {
                projectId: "p", activeDraft: { blocks: [{ type: "narration", state: "active", text: ${JSON.stringify(sample.text)},
                  tokens: [], overlayEvents: [] }], supportingItems: [] }
              } }, new AbortController().signal);
            ` });
          } else {
            try {
              await route.fulfill({ contentType: pathname.endsWith(".css") ? "text/css" : "text/javascript",
                body: await asset(pathname.slice(1)) });
            } catch { await route.fulfill({ status: 404 }); }
          }
        });
        await page.goto("http://clip-breaker.test/");
        const offer = page.getByRole("button", { name: /Play while you wait/ });
        await offer.waitFor({ state: "visible", timeout: 15_000 });
        await offer.click();
        const dialog = page.locator("#clip-breaker");
        await dialog.waitFor({ state: "visible" });
        expect(await dialog.locator("[data-cb-level]").innerText()).toContain(sample.label);
        expect(await dialog.locator(".cb-row").count()).toBe(sample.rows);
        const geometry = await dialog.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return { width: rect.width, fits: rect.top >= 0 && rect.bottom <= innerHeight,
            allLabelsFit: [...node.querySelectorAll(".cb-brick")].every(brick => brick.scrollWidth <= brick.clientWidth + 1) };
        });
        expect(geometry).toEqual({ width: 982, fits: true, allLabelsFit: true });
        const step = dialog.getByRole("button", { name: "Step ball" });
        for (let i = 0; i < 16 && await dialog.locator(".cb-gone").count() === 0; i++) await step.click();
        expect(await dialog.locator(".cb-gone").count()).toBeGreaterThan(0);
        expect(await dialog.locator('.cb-gone:not([aria-hidden="true"])').count()).toBe(0);
        await page.keyboard.press("Escape");
        expect(await dialog.locator(".cb-brick").count()).toBe(0);
      }
    }
  } finally { await browser.close(); }
}, 120_000);

// Exercise the same saved-project fixture and capture recipes used by the gate.
it("Chromium: real saved Clip Breaker fidelity states at both viewports", async () => {
  const h = await accountFixture();
  const browser = await chromium.launch({ headless: true });
  try {
    const { seedClipBreakerFixtures } = await import("./clip-breaker-fidelity-fixture.js");
    const { openClipBreakerState } = await import("../../../scripts/clip-breaker-fidelity-state.mjs");
    const { captureSide } = await import("../../../scripts/visual-fidelity-capture.mjs");
    const clipBreakerFixtures = await seedClipBreakerFixtures(h.documents, h.actors.owner!);
    for (const [width, height] of [[1024, 768], [1280, 800]] as const) {
      for (const state of ["offer", "long", "short", "empty", "ready"]) {
        const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
        try {
          await context.addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11),
            url: h.origin, httpOnly: true, sameSite: "Strict" }]);
          const page = await context.newPage();
          const errors: string[] = [];
          page.on("pageerror", error => errors.push(error.message));
          if (state === "long" || state === "ready") await page.clock.install({ time: new Date("2026-12-04T15:00:00.000Z") });
          const capture = await openClipBreakerState(page, { origin: h.origin, clipBreakerFixtures }, "clip-breaker-" + state);
          await capture.verify();
          if (state !== "offer") {
            const dialog = page.locator("#clip-breaker");
            expect((await dialog.boundingBox())?.width).toBe(982);
            if (state === "long" || state === "ready") {
              expect(await dialog.locator(".cb-brick.cb-gfx").count()).toBeGreaterThan(0);
              expect(await dialog.locator(".cb-brick.cb-quote").count()).toBeGreaterThan(0);
              expect(await dialog.locator(".cb-brick.cb-vo").count()).toBeGreaterThan(0);
              // Exercise the gate's actual paused-clock screenshot path, not
              // just the state before a screenshot can reset the game wall.
              const cleared = await dialog.locator(".cb-gone").count();
              const score = await dialog.locator("[data-cb-score]").innerText();
              const ball = await dialog.locator(".cb-ball").getAttribute("style");
              const selector = state === "ready" ? "#clip-breaker[open] .cb-ready-card" : "#clip-breaker[open]";
              const bounds = (await page.locator(selector).boundingBox())!;
              const shot = await captureSide(page, { app: { selector, state: "clip-breaker-" + state } },
                "app", `${width}x${height}`, ms => capture.advance(ms));
              expect(shot.base.stable).toBe(true);
              expect([shot.base.png.width, shot.base.png.height]).toEqual([Math.round(bounds.width), Math.round(bounds.height)]);
              await capture.verify();
              expect(await dialog.locator(".cb-gone").count()).toBe(cleared);
              expect(await dialog.locator("[data-cb-score]").innerText()).toBe(score);
              expect(await dialog.locator(".cb-ball").getAttribute("style")).toBe(ball);
            }
            if (state === "ready") {
              const card = dialog.getByRole("region", { name: "Timeline ready" });
              const open = card.getByRole("button", { name: "Open timeline" });
              const keep = card.getByRole("button", { name: "Keep playing" });
              expect(await open.isVisible()).toBe(true);
              expect(await open.isEnabled()).toBe(true);
              expect(await keep.isVisible()).toBe(true);
              expect(await keep.isEnabled()).toBe(true);
              expect(await open.evaluate(node => node === document.activeElement)).toBe(true);
              const geometry = await card.evaluate(node => {
                const rect = node.getBoundingClientRect();
                const children = [...node.children].map(child => child.getBoundingClientRect());
                const stats = [...node.querySelectorAll(".cb-ready-stats > div")];
                const buttons = [...node.querySelectorAll(".cb-ready-actions button")].map(button => button.getBoundingClientRect());
                const style = getComputedStyle(node);
                return {
                  width: rect.width, padding: style.padding, gap: style.gap,
                  fits: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight,
                  sectionsFit: children.every(child => child.left >= rect.left + 28 && child.right <= rect.right - 28
                    && child.top >= rect.top + 28 && child.bottom <= rect.bottom - 28),
                  sectionsSeparate: children.slice(1).every((child, i) => child.top - children[i]!.bottom >= 14),
                  statsFit: stats.length === 3 && stats.every(stat => stat.scrollWidth <= stat.clientWidth + 1),
                  actionsFit: buttons.length === 2 && buttons.every(button => button.height >= 44)
                    && buttons[0]!.top === buttons[1]!.top && buttons[1]!.left - buttons[0]!.right >= 10,
                };
              });
              expect(geometry).toEqual({ width: 456, padding: "28px", gap: "14px",
                fits: true, sectionsFit: true, sectionsSeparate: true, statsFit: true, actionsFit: true });
              expect(await card.locator("[data-cb-ready-copy]").innerText()).toBe("Ready in 2 min 14 s. 6 rows, est. 53 s runtime.");
              const score = await dialog.locator("[data-cb-score]").innerText();
              expect(Number(score.replaceAll(",", ""))).toBeGreaterThan(0);
              expect(await card.locator("[data-cb-final-score]").innerText()).toBe(score);
              expect(await card.locator("[data-cb-final-best]").innerText()).toBe(score + " new");
              expect(await card.locator("[data-cb-final-level]").innerText()).toBe("Level 1");
            }
            await page.keyboard.press("Escape");
            await expect.poll(() => dialog.isVisible()).toBe(false);
            await expect(capture.verify()).rejects.toThrow(/wrong mounted wall/);
          } else {
            const offer = page.getByRole("button", { name: "Play while you wait Break your own script, one line at a time" });
            expect(await offer.getAttribute("aria-haspopup")).toBe("dialog");
            const geometry = await offer.evaluate(node => {
              const rect = node.getBoundingClientRect();
              const icon = node.querySelector("svg")!.getBoundingClientRect();
              const title = node.querySelector(".cb-offer-title")!;
              const subtitle = node.querySelector("small")!;
              const titleRect = title.getBoundingClientRect();
              const subtitleRect = subtitle.getBoundingClientRect();
              const textRects = [title, subtitle].flatMap(element => {
                const range = document.createRange();
                range.selectNodeContents(element);
                return [...range.getClientRects()];
              });
              return {
                width: rect.width, height: rect.height, iconWidth: icon.width, iconHeight: icon.height,
                separate: titleRect.bottom <= subtitleRect.top,
                aligned: titleRect.left === subtitleRect.left && titleRect.left - icon.right === 12,
                textFits: textRects.length > 0 && textRects.every(text => text.left >= rect.left
                  && text.right <= rect.right - 12 && text.top >= rect.top && text.bottom <= rect.bottom),
              };
            });
            expect(geometry).toEqual({ width: 262, height: 70, iconWidth: 30, iconHeight: 22,
              separate: true, aligned: true, textFits: true });
            await offer.click();
            await page.locator("#clip-breaker[open]").waitFor({ state: "visible" });
            await expect(capture.verify()).rejects.toThrow(/offer not mounted/);
          }
          expect(errors).toEqual([]);
        } finally { await context.close(); }
      }
    }
  } finally { await browser.close(); await h.stop(); }
}, 120_000);

// A busy runner answers the poll slowly. The capture's clock must not expire that healthy read.
it("Chromium: a slow build read does not withdraw the offer or close the game while the capture settles", async () => {
  const h = await accountFixture();
  const browser = await launchShared().catch(async error => { await h.stop(); throw error; });
  try {
    const { seedClipBreakerFixtures } = await import("./clip-breaker-fidelity-fixture.js");
    const { openClipBreakerState } = await import("../../../scripts/clip-breaker-fidelity-state.mjs");
    const clipBreakerFixtures = await seedClipBreakerFixtures(h.documents, h.actors.owner!);
    for (const state of ["offer", "empty"]) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
      try {
        await context.addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11),
          url: h.origin, httpOnly: true, sameSite: "Strict" }]);
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        await page.clock.install({ time: new Date("2026-12-04T15:00:00.000Z") });
        const capture = await openClipBreakerState(page, { origin: h.origin, clipBreakerFixtures }, "clip-breaker-" + state);
        let slowReads = 0;
        await page.route("**/builds/latest-display", async route => {
          slowReads++;
          await new Promise(resolve => setTimeout(resolve, 200));
          await route.fallback();
        });
        await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1_000);
        await capture.advance(20_000); // How far the gate's settle() runs the paused clock.
        expect(slowReads).toBeGreaterThan(0);
        await capture.verify();
      } finally { await context.close(); }
    }
  } finally { await browser.close(); await h.stop(); }
}, 120_000);
