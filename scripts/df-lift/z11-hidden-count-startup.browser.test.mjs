// Standalone real-browser regression; run on pinned baseline and candidate.
// node --test scripts/df-lift/z11-hidden-count-startup.browser.test.mjs
/* global document */
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { LAUNCH_ARGS } from "../visual-fidelity-capture.mjs";
import { enrolledContext, withSeed } from "./measure-seed.mjs";
import { waitForAsync } from "./wait-async.mjs";

async function within(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(message)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

test("Z11 hidden count does not block saved narration editing but gates full-data readiness", { timeout: 300_000 }, async () => {
  await withSeed(async ({ page, origin, projectId, saved, readSaved }) => {
    const row = saved.document.activeDraft.blocks.find(block =>
      block.type === "narration" && block.state === "active" && !block.plainDirection && block.text.length > 20);
    assert.ok(row, "generated saved narration");
    const expected = row.text + " countstartup";
    const browser = await chromium.launch({ args: LAUNCH_ARGS });
    try {
      const context = await enrolledContext(browser, page);
      try {
        const next = await context.newPage();
        await next.setViewportSize({ width: 1280, height: 800 });
        const countPath = "/authoring/research/" + projectId + "/library-counts";
        const pattern = "**" + countPath;
        const observed = Promise.withResolvers(), release = Promise.withResolvers();
        let released = false, delivered = false, requests = 0;
        const catalogs = [], handlers = [];
        next.on("request", request => {
          const url = new URL(request.url());
          if (request.method() === "GET" && url.origin === origin &&
              /^\/authoring\/research\/[^/]+\/projects\/[^/]+\/(?:clips|quotes)$/u.test(url.pathname)) catalogs.push(url.pathname);
        });
        const hold = route => {
          const task = (async () => {
            requests++;
            assert.equal(route.request().method(), "GET");
            // Fetch the actual authorized count response; withhold delivery to
            // the application until the saved edit has independent readback.
            // Playwright route.fetch is not itself a browser request. Preserve the
            // intercepted session headers and restore the browser's same-origin marker.
            const response = await route.fetch({ timeout: 20_000,
              headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
            assert.equal(response.status(), 200);
            const counts = await response.json();
            assert.deepEqual(counts, { quotes: 4, clips: 10 });
            observed.resolve();
            await release.promise;
            await route.fulfill({ response });
            delivered = true;
          })().catch(async error => {
            observed.reject(error);
            await route.abort().catch(() => {});
            throw error;
          });
          // Keep failure observable even if the first assertion exits the test.
          void task.catch(() => {});
          handlers.push(task);
          return task;
        };
        void observed.promise.catch(() => {});
        await next.route(pattern, hold);
        try {
          await next.goto(origin + "/next/?project=" + projectId + "&panel=stash", { waitUntil: "commit" });
          await within(observed.promise, 30_000, "authorized count response never entered barrier");
          const prose = next.locator(`[data-prose="${row.id}"]`);
          const ready = next.locator('#next-frame[data-state="ready"]');
          const row2 = next.locator("#next-z11-row2 > [data-topline2]");
          const badge = next.locator("#next-z11-row2 [data-fpcount]");
          const library = next.locator("#next-z11-row2 [data-foot-btn]");
          await prose.waitFor({ state: "visible", timeout: 15_000 });
          assert.equal(await prose.textContent(), row.text);
          assert.equal(await prose.evaluate(el => el.isContentEditable), true);
          assert.equal(await ready.count(), 0, "full readiness cannot precede counts");
          assert.equal(await badge.count(), 0, "pending is not zero");
          assert.match(await library.getAttribute("aria-label"), /^Library, count unavailable\. /u);
          assert.equal(released, false);
          assert.equal(delivered, false);
          await prose.evaluate(async (el, offset) => {
            el.focus();
            (await import("/next/z50-typing.js")).placeCaret(el, offset);
          }, row.text.length);
          await next.keyboard.insertText(" countstartup");
          await waitForAsync(next, async ({ id, text, revision }) => {
            const state = (await import("/next/app.js")).currentEdits();
            return state?.save === "saved" && state.revision > revision &&
              state.document.activeDraft.blocks.find(block => block.id === id)?.text === text;
          }, { id: row.id, text: expected, revision: saved.revision }, { timeout: 15_000 });
          const written = await readSaved();
          assert.ok(written.revision > saved.revision, "independent saved-head revision advanced before release");
          assert.equal(written.document.activeDraft.blocks.find(block => block.id === row.id).text, expected);
          assert.equal(await ready.count(), 0);
          assert.equal(await badge.count(), 0);
          assert.equal(delivered, false);
          assert.equal(requests, 1);
          assert.deepEqual(catalogs, []);
          assert.equal(await prose.evaluate(el => document.activeElement === el), true);
          console.log("Z11 held count: saved revision " + saved.revision + " -> " + written.revision + " before release");

          // A blur-driven script redraw must also finish with the count held.
          await prose.evaluate(el => el.blur());
          await waitForAsync(next, async revision => {
            const { currentProject } = await import("/next/app.js");
            return currentProject()?.head.revision === revision;
          }, written.revision, { timeout: 15_000 });
          await next.setViewportSize({ width: 1024, height: 768 });
          await row2.and(next.locator('[data-df-variant="1024x768"]')).waitFor();
          assert.equal(await badge.count(), 0);
          assert.equal(await ready.count(), 0);
          assert.equal(await prose.textContent(), expected);
          await prose.focus();
          assert.equal(requests, 1);

          released = true;
          release.resolve();
          await ready.waitFor({ timeout: 30_000 });
          assert.equal(await badge.innerText(), "14");
          assert.match(await library.getAttribute("aria-label"), /^Library, 4 quotes and 10 clips\. /u);
          assert.equal(await prose.textContent(), expected);
          assert.equal(await prose.evaluate(el => document.activeElement === el), true, "badge must not steal narration focus");
          await next.setViewportSize({ width: 1280, height: 800 });
          await row2.and(next.locator('[data-df-variant="1280x800"]')).waitFor();
          assert.equal(await badge.innerText(), "14", "resize retains the authorized badge");
          assert.deepEqual(await readSaved(), written, "badge settlement cannot save or replace the script");
          assert.equal(requests, 1);
          assert.deepEqual(catalogs, []);
        } finally {
          release.resolve();
          // Drain our intercepted request even on the expected baseline failure.
          const results = await Promise.allSettled(handlers);
          await next.unroute(pattern, hold);
          const failed = results.find(result => result.status === "rejected");
          if (failed) throw failed.reason;
        }
        await next.close();
        // Both denied and stale HTTP responses must settle without exposing a
        // count, even if their payload happens to have the shape of a count.
        for (const status of [403, 409]) {
          const probe = await context.newPage();
          const entered = Promise.withResolvers(), unblock = Promise.withResolvers();
          const requests = [];
          const refused = async route => {
            requests.push(route.request().method());
            entered.resolve();
            await unblock.promise;
            await route.fulfill({ status, json: { quotes: 7, clips: 9 } });
          };
          await probe.route(pattern, refused);
          try {
            await probe.goto(origin + "/next/?project=" + projectId + "&panel=stash", { waitUntil: "commit" });
            await within(entered.promise, 30_000, "refused count did not enter barrier");
            const prose = probe.locator(`[data-prose="${row.id}"]`);
            const ready = probe.locator('#next-frame[data-state="ready"]');
            await prose.waitFor({ state: "visible", timeout: 15_000 });
            assert.equal(await prose.evaluate(el => el.isContentEditable), true);
            assert.equal(await ready.count(), 0);
            unblock.resolve();
            await ready.waitFor({ timeout: 30_000 });
            assert.equal(await probe.locator("#next-z11-row2 [data-fpcount]").count(), 0);
            assert.match(await probe.locator("#next-z11-row2 [data-foot-btn]").getAttribute("aria-label"), /^Library, count unavailable\. /u);
            assert.equal(await prose.textContent(), expected);
            assert.deepEqual(requests, ["GET"]);
          } finally {
            unblock.resolve();
            await probe.unrouteAll({ behavior: "wait" });
            await probe.close();
          }
        }
      } finally { await context.close(); }
    } finally { await browser.close(); }
  });
});
