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
      block.type === "narration" && !block.plainDirection && block.text.length > 20);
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
            const response = await route.fetch({ timeout: 20_000 });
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

          released = true;
          release.resolve();
          await ready.waitFor({ timeout: 30_000 });
          assert.equal(await badge.innerText(), "14");
          assert.match(await library.getAttribute("aria-label"), /^Library, 4 quotes and 10 clips\. /u);
          assert.equal(await prose.textContent(), expected);
          assert.equal(await prose.evaluate(el => document.activeElement === el), true, "badge must not steal narration focus");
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
      } finally { await context.close(); }
    } finally { await browser.close(); }
  });
});
