// Full synthetic seed, actual enrolled browser and whole-frame measurement.
/* global document, getComputedStyle, URL */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { seedId } from "../seed-design-script.mjs";
import { loadFidelityInputs, stageDesign,
  REPOSITORY_ROOT, VIEWPORTS } from "../visual-fidelity.mjs";
import { LAUNCH_ARGS,
  startStaticServer, STAGING_ROOT } from "../visual-fidelity-capture.mjs";

import { enrolledContext, holdCommentRefresh, measureReference, recordNextRequests, withSeed } from "./measure-seed.mjs";
import { loadSeedChecks, createSeedDispatcher, parseSeedSelection } from "./seed-dispatch.mjs";
import { parseShard } from "./shard.mjs";
import { captureComposition, loadCompositionCoverage, proveCompositionNegativeControl } from "./composition-coverage.mjs";
import { accountDiscussionSeed } from "./98-z58-discussion.seed-check.mjs";

const frame = "#next-frame";

function assertCutaway(saved, report) {
  const row = saved.document.activeDraft.blocks.find((block) => block.id === report.allRows.nrq30);
  assert.ok(row?.type === "narration");
  const slots = row.primaryVisualSequence.slots;
  const cut = slots.find((slot) => slot.kind === "content" && slot.relation.kind === "cutaway");
  assert.ok(cut, "first row has a saved cutaway");
  assert.equal(cut.boundaryBefore.anchor.tokenId, row.tokens[27].id);
  const resume = slots.find((slot) => slot.kind === "return" && slot.parentSlotId === cut.relation.parentSlotId);
  assert.ok(resume?.inpoint, "first row has a saved return");
  const offset = row.tokens.findIndex((token) => token.id === resume.inpoint.tokenId);
  // Both equivalent representations are valid: audible end of 49 or start of 50.
  assert.equal(offset + (resume.inpoint.affinity === "after" ? 1 : 0), 50,
    "cutaway includes word 49, return begins at 50");
}

// Fixture creation/readback happens on the enrolled seed page, never in /next/.
async function fixtureRequest(page, pathname, method = "GET", body) {
  const result = await page.evaluate(async ({ pathname, method, body }) => {
    const headers = { "X-VERA-Authoring": "1",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method, headers,
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status);
  return result.body;
}

// Every weight the lifted S03 styles use, and the bundled face that must supply it.
const PROOF_FACES = { 400: "Inter-Regular", 500: "Inter-Medium", 600: "Inter-SemiBold", 700: "Inter-Bold", 800: "Inter-ExtraBold" };
const PROOF_WEIGHTS = Object.keys(PROOF_FACES).map(Number);

async function actualFonts(page) {
  // Use transient test-only text to ask
  // Chromium which platform fonts actually supplied glyphs, not fonts.check().
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  try {
    await page.evaluate(async (weights) => {
      for (const weight of weights) {
        const el = document.createElement("span");
        el.id = "font-proof-" + weight;
        el.style.fontWeight = String(weight);
        el.textContent = "Harbor Lights 0123456789 Wwmm";
        document.querySelector("#next-frame").append(el);
      }
      await document.fonts.ready;
    }, PROOF_WEIGHTS);
    const widths = await page.evaluate((weights) => {
      const ctx = document.createElement("canvas").getContext("2d");
      return weights.map((weight) => {
        const sample = "Harbor Lights 0123456789 Wwmm";
        const family = getComputedStyle(document.getElementById("font-proof-" + weight)).fontFamily;
        ctx.font = weight + " 40px " + family;
        const inter = ctx.measureText(sample).width;
        ctx.font = weight + " 40px monospace";
        return { weight, inter, fallback: ctx.measureText(sample).width };
      });
    }, PROOF_WEIGHTS);
    for (const width of widths) assert.notEqual(width.inter, width.fallback, "Inter metrics differ from fallback");
    const { root } = await cdp.send("DOM.getDocument");
    const result = [];
    for (const weight of PROOF_WEIGHTS) {
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#font-proof-" + weight });
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
      assert.ok(fonts.some((font) => /Inter/i.test(font.familyName) && font.glyphCount > 0), JSON.stringify(fonts));
      assert.ok(fonts.every((font) => /Inter/i.test(font.familyName)), "no fallback glyphs");
      // DF-13 (#1137): the glyphs come from the bundled face /next/ serves, never an installed Inter.
      assert.ok(fonts.every((font) => font.isCustomFont), "bundled Inter, not an installed one: " + JSON.stringify(fonts));
      if (fonts[0].postScriptName) assert.equal(fonts[0].postScriptName, PROOF_FACES[weight]);
      result.push({ weight, fonts });
    }
    return { platformFonts: result, widths };
  } finally {
    await page.evaluate((weights) => {
      for (const weight of weights) document.getElementById("font-proof-" + weight)?.remove();
    }, PROOF_WEIGHTS);
    await cdp.detach();
  }
}

test("real seeded Harbor Lights loads read-only in next at both locked sizes", { timeout: 3_600_000 }, async () => {
  const evidence = path.join(REPOSITORY_ROOT, "out", "df-lift", "next-seeded");
  await mkdir(evidence, { recursive: true });
  const loadedChecks = await loadSeedChecks(new URL(".", import.meta.url),
    new URL("../../packages/project-service-host/browser/next/", import.meta.url),
    { only: parseSeedSelection(process.env.DF_NEXT_ACCEPTANCE_ONLY), shard: parseShard(process.env.DF_NEXT_SEED_SHARD) });
  const report = await withSeed(async ({ page, origin, projectId, saved, report, readSaved, account, viewer, editor, people }) => {
    assert.equal(saved.document.title, "Harbor Lights Explainer");
    assertCutaway(saved, report);
    assert.equal(report.allRows.nrq30, seedId("row", "nrq30"));
    // DF-65 (#1174): the seed's inventory reads the old editor, which stays at /classic.
    assert.equal(new URL(page.url()).pathname, "/classic");
    assert.ok(await page.locator("[data-row-id]").count() > 0, "old app renders the seeded script at /classic");
    const inputs = await loadFidelityInputs();
    await loadCompositionCoverage(inputs.regions.regions);
    const region = inputs.regions.regions.find((item) => item.id === "s03.dfz-next-frame.default");
    assert.ok(region);

    const checks = createSeedDispatcher(loadedChecks);
    await checks.setup({ saved, report, inputs, region });
    const design = inputs.references.designs.find((item) => item.id === region.reference.design);
    const staged = new Map([[design.id, await stageDesign(design, { stagingRoot: STAGING_ROOT })]]);
    const server = await startStaticServer(REPOSITORY_ROOT);
    const browser = await chromium.launch({ args: LAUNCH_ARGS });
    try {
      assert.ok(account, "the seed supplies a synthetic account for signed-in captures");
      const signedIn = await browser.newContext({ storageState: account.storageState });
      try {
        const comments = await signedIn.newPage();
        await comments.goto(account.origin + "/next/?project=" + projectId + "&panel=comments");
        await comments.locator('#next-frame[data-state="ready"]').waitFor();
        assert.ok(await comments.locator("[data-z45-comments-panel] [data-cmt-item]").count() > 0);
        const items = comments.locator("[data-z45-comments-panel] [data-cmt-item]");
        for (const title of ["Harbor caretaker", "Workshop recording"]) {
          assert.equal(await items.filter({ hasText: "Visual · " + title }).count(), 1);
        }
        const anonymous = await browser.newPage();
        try {
          await anonymous.goto(account.origin + "/next/?project=" + projectId);
          const status = await anonymous.evaluate(async id => {
            const response = await globalThis.fetch("/authoring/projects/" + id + "/comments",
              { headers: { "X-VERA-Authoring": "1" } });
            return response.status;
          }, projectId);
          assert.equal(status, 401);
        } finally { await anonymous.close(); }
      } finally { await signedIn.close(); }
      // Transfer only this test browser's synthetic local enrollment, never a real credential.
      const context = await enrolledContext(browser, page);
      try {
        // The normal address opens the same saved script in the rebuilt editor.
        const entry = await context.newPage();
        try {
          await entry.goto(origin + "/?project=" + projectId);
          await entry.locator(frame + '[data-state="ready"]').waitFor();
          assert.equal(new URL(entry.url()).pathname, "/");
          assert.equal(await entry.locator(frame).getAttribute("data-project-id"), projectId);
          assert.ok(await entry.locator("#z20-script [data-z20-block]").count() > 0, "rebuilt editor renders the seeded script at /");
          assert.equal(await entry.locator("#home-view, #script-rows").count(), 0, "the old editor is not at /");
        } finally { await entry.close(); }
        const next = await context.newPage();
        // Use the existing hidden-page fixture to pause background reads, including
        // Clip Breaker polling. The recorder still counts every interaction request.
        await holdCommentRefresh(next);
        const { requests, frames, settled } = recordNextRequests(next, origin);
        const responses = [];
        next.on("response", (res) => responses.push({ url: res.url(), status: res.status(), response: res }));
        const errors = [];
        next.on("pageerror", (error) => errors.push(error.message));
        // Keep diagnostics for only the current navigation. A ready-locator
        // timeout otherwise cannot distinguish a failed mount from slow reads.
        // Never record headers, bodies, query strings, or enrollment proof.
        const pendingReads = new Map();
        const failedReads = [];
        const httpErrors = [];
        next.on("request", request => {
          if (request.isNavigationRequest()) {
            pendingReads.clear();
            failedReads.length = 0;
            httpErrors.length = 0;
          }
          pendingReads.set(request, {
            method: request.method(), path: new URL(request.url()).pathname,
            started: Date.now(),
          });
        });
        next.on("requestfinished", request => pendingReads.delete(request));
        next.on("requestfailed", request => {
          const entry = pendingReads.get(request);
          if (entry) failedReads.push({ method: entry.method, path: entry.path, failure: request.failure()?.errorText });
          pendingReads.delete(request);
        });
        next.on("response", response => {
          const entry = pendingReads.get(response.request());
          if (entry && response.status() >= 400) httpErrors.push({ path: entry.path, status: response.status() });
        });
        const url = origin + "/next/?project=" + projectId;

        const ctx = { next, page, origin, url, projectId, saved, report, inputs,
          browser, server, staged, evidence, requests, frames, responses, frame, account, viewer, editor, people, readSaved };
        for (const [viewport, { width, height }] of Object.entries(VIEWPORTS)) {
          const size = { width, height };
          await next.setViewportSize({ width, height });
          for (const reload of [false, true]) {
            requests.length = 0;
            frames.length = 0;
            responses.length = 0;
            if (reload) await next.reload();
            else await next.goto(url);
            await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
            await settled();
            const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
            assert.equal(receipt.project.projectId, projectId);
            assert.equal(receipt.project.title, saved.document.title);
            assert.deepEqual(receipt.head, saved);
            assert.equal(await next.locator(frame).getAttribute("data-revision"), String(saved.revision));
            assert.equal(await next.locator(frame).getAttribute("data-project-id"), projectId);

            await checks.run("afterLoad", { ...ctx, viewport, receipt, reload, size });
            assert.deepEqual(await next.locator(frame).boundingBox().then(({ width, height }) => ({ width, height })), size);
            if (!reload) {
              // #1768: the empty live status takes no space, without removing the
              // announcement target. The real nav ends where the body begins.
              const status = next.locator("#next-status");
              assert.equal(await status.innerText(), "");
              assert.equal(await status.getAttribute("role"), "status");
              assert.equal((await status.boundingBox()).height, 0, "empty status reserves no band");
              const nav = await next.locator("[data-product-nav]").boundingBox();
              const body = await next.locator("#next-body-row").boundingBox();
              assert.equal(body.y, nav.y + nav.height, "body starts immediately below nav");
              const scrollerHeight = (await next.locator("#next-page-scroller").boundingBox()).height;
              assert.equal(Math.round(scrollerHeight), viewport === "1280x800" ? 640 : 610, "scroller gains the removed 30 px");
              try {
                await status.evaluate(el => { el.textContent = "Loading project…"; });
                assert.ok(await status.isVisible(), "text-bearing status remains visible");
                assert.ok((await status.boundingBox()).height > 0);
              } finally {
                await status.evaluate(el => { el.textContent = ""; });
              }
              assert.equal((await status.boundingBox()).height, 0, "clearing status removes the band again");
            }
            for (const suffix of ["", "/document"]) {
              assert.ok(responses.some((res) => res.url === origin + "/authoring/projects/" + projectId + suffix && res.status === 200),
                "real project read response " + suffix);
            }
            assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin),
              "next loads only same-origin GETs");
          }

          // Resize the same page without refetching or replacing a child mount.
          const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
          const beforeResize = requests.length;
          const framesBeforeResize = frames.length;
          await checks.aroundResize({ ...ctx, viewport, size }, async (resized) => {
            await next.setViewportSize(VIEWPORTS[alternate]);
            await resized({ ...ctx, viewport: alternate, size: VIEWPORTS[alternate] });
            await next.setViewportSize(size);
            await resized({ ...ctx, viewport, size });
            assert.equal(requests.length, beforeResize, "resize performs no requests");
            assert.equal(frames.length, framesBeforeResize, "resize performs no frame reads");
          });
          await captureComposition(next, "script", viewport, evidence);
          if (viewport === "1280x800") await proveCompositionNegativeControl(next);
          const fonts = await actualFonts(next);
          assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
          const capture = (region, fixture) => measureReference({ browser, server, inputs, staged,
            page: next, region, viewport, fixture });
          const result = { ...await capture(region), fonts };
          assert.equal(result.pixels.geometryMatch, true);
          await writeFile(path.join(evidence, viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
          console.log("Seeded next whole-frame measurement:", JSON.stringify(result));
          await checks.run("measureDefault", { ...ctx, capture, viewport, size });

          try {
            await checks.run("perViewportStates", { ...ctx, viewport, size });
          } catch (error) {
            const state = await next.locator(frame).getAttribute("data-state", { timeout: 1000 }).catch(() => null);
            console.error("Seed state failure:", JSON.stringify({
              viewport, state,
              pending: [...pendingReads.values()].slice(0, 30).map(({ method, path, started }) =>
                ({ method, path, elapsedMs: Date.now() - started })),
              failed: failedReads.slice(-30),
              httpErrors: httpErrors.slice(-30),
            }));
            throw error;
          }
          // Every state owner must return the browser to the default saved page.
          assert.equal(next.url(), url);
          console.log("Seeded viewport verified:", viewport);
        }

        await checks.run("afterAllViewports", ctx);
        await checks.run("afterStates", ctx);
        // Create a genuinely empty saved project through the same enrolled fixture API
        // as the seed, with a distinct ID. No synthetic /next response or changed seed.
        const emptyId = randomUUID();
        const emptyPath = "/authoring/projects/" + emptyId;
        const title = "DFZ Z12 empty project";
        await fixtureRequest(page, "/authoring/projects", "POST", {
          projectId: emptyId, title, clientRequestId: randomUUID(),
          document: { schemaVersion: "script-document/v2", id: randomUUID(), projectId: emptyId, title,
            activeDraft: { blocks: [], supportingItems: [] }, ideaOutline: [], extras: [],
            liveHeadSequence: 0, liveStateVector: "", liveContentHash: "sha256:" + "0".repeat(64) },
        });
        const emptySaved = await fixtureRequest(page, emptyPath + "/document");
        assert.deepEqual(emptySaved.document.activeDraft.blocks, []);
        assert.deepEqual(emptySaved.document.activeDraft.supportingItems, []);
        for (const [viewport, { width, height }] of Object.entries(VIEWPORTS)) {
          await next.setViewportSize({ width, height });
          requests.length = 0;
          frames.length = 0;
          await next.goto(origin + "/next/?project=" + emptyId);
          await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
          const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
          assert.deepEqual(receipt.head, emptySaved);

          await checks.run("empty", { ...ctx, emptySaved, viewport, emptyId });
          assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
          assert.equal(frames.length, 0, "empty project reads no frames");
          assert.deepEqual(await fixtureRequest(page, emptyPath + "/document"), emptySaved);
          console.log("Seeded empty saved project verified:", viewport);
        }
        assert.deepEqual(errors, []);
        await next.goto(origin + "/next/?project=" + randomUUID());
        await next.locator(frame + '[data-state="error"]').waitFor();
        const assertDenied = async (denied) => {
          assert.equal(await denied.locator(frame).getAttribute("data-project-id"), null);
          assert.equal(await denied.locator(frame).getAttribute("data-revision"), null);
          assert.equal(await denied.evaluate(async () => (await import("/next/app.js")).currentProject()), undefined);
          await checks.run("denied", { ...ctx, denied });
        };
        await assertDenied(next);
        assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
        const anonymous = await browser.newContext();
        try {
          const denied = await anonymous.newPage();
          const deniedRequests = [];
          denied.on("request", (req) => deniedRequests.push({ url: req.url(), method: req.method() }));
          await denied.goto(url);
          await denied.locator(frame + '[data-state="error"]').waitFor();
          await assertDenied(denied);
          await checks.run("deniedVariants", { ...ctx, denied, assertDenied });
          assert.ok(deniedRequests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
          assert.ok(!deniedRequests.some((req) => req.url.includes("/authoring/projects/")), "unenrolled browser requests no project data");
        } finally { await anonymous.close(); }
        assert.deepEqual(await readSaved(), saved, "next never changes the saved document");
        if (loadedChecks.some(check=>check.id==="z58-discussion")) {
          await checks.timed("z58-discussion", "account journey", () => accountDiscussionSeed({ browser, account, projectId, viewports: VIEWPORTS,
            async orphanSeedThread({ anchor, quotedText }) {
              assert.deepEqual(await readSaved(), saved, "account discussion actions never change the saved document");
              // After all measurements, make an independent fixture edit so the
              // signed-in journey can open a genuinely stale saved discussion.
              assert.equal(anchor.kind, "text");
              const row = saved.document.activeDraft.blocks.find(block => block.id === anchor.blockId);
              const startOffset = row.tokens.find(token => token.id === anchor.startTokenId).startOffset;
              const endOffset = row.tokens.find(token => token.id === anchor.endTokenId).endOffset;
              assert.equal(row.text.slice(startOffset, endOffset), quotedText);
              const edited = await fixtureRequest(page, "/authoring/command", "POST", { document: saved.document,
                command: { kind: "edit_narration_text", rowId: row.id, startOffset, endOffset,
                  insertedText: "A chair faced the window,", editId: randomUUID() } });
              assert.equal(edited.ok, true);
              await fixtureRequest(page, "/authoring/projects/" + projectId + "/document", "PUT",
                { expectedRevision: saved.revision, clientMutationId: randomUUID(), document: edited.document });
            },
          }));
        }
        // Copy these into seed-durations.json when the CI shards drift out of balance.
        console.log("Seed check seconds:", JSON.stringify(checks.seconds()));
      } finally { await context.close(); }
    } finally { await browser.close(); await server.close(); }
  }, { editor: loadedChecks.some(check => check.id === "unavailable-controls"), viewer: loadedChecks.some(check => ["unavailable-controls", "z35-viewer", "z30-on-camera", "z21-narration", "z32-cards", "z33-graphics", "z56-sorting", "z11-row2", "z57-stash-actions"].includes(check.id)) });
  console.log("Seeded next inventory:", JSON.stringify(report.inventory));
});
