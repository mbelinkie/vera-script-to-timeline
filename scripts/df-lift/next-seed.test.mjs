// Full synthetic seed, actual enrolled browser and whole-frame measurement.
/* global document, getComputedStyle, URL */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { main } from "../seed-design-script.mjs";
import { compareRgba, compareStructure, designSideOf, loadFidelityInputs, stageDesign,
  REPOSITORY_ROOT, VIEWPORTS } from "../visual-fidelity.mjs";
import { collectStructure, LAUNCH_ARGS, openDesign, pauseClock, screenshotRegion, settle,
  startStaticServer, STAGING_ROOT } from "../visual-fidelity-capture.mjs";

const frame = "#next-frame";
const selector = '[data-frame="1"]';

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

async function assertRegions(next, saved, viewport, projectId) {
  const footer = next.locator("#next-footer");
  const scroller = next.locator("#next-page-scroller");
  const count = saved.document.activeDraft.blocks
    .filter((block) => block.type === "narration" && block.state === "active" && block.plainDirection !== true)
    .flatMap((block) => block.tokens).filter((token) => token.spoken !== false).length;
  assert.equal(await footer.getAttribute("data-df-variant"), viewport);
  assert.equal(await scroller.getAttribute("data-df-variant"), viewport);
  assert.ok(await footer.isVisible());
  assert.ok(await scroller.isVisible());
  assert.equal(await footer.locator("[data-zone]").count(), 5);
  assert.equal(await footer.locator("#next-picture-count").innerText(), "Picture changes and transitions unavailable");
  assert.equal(await footer.locator("[data-r34rt-main]").innerText(), "Runtime not estimated · no narration pace set");
  assert.equal(await footer.locator("[data-r34rt-sub]").innerText(),
    count.toLocaleString("en-US") + " spoken words · no pace set");
  assert.equal(await footer.locator("button").count(), 1);
  assert.equal(await scroller.locator("#next-script-change").getAttribute("data-change"), projectId);
  assert.equal(await scroller.locator("#next-script-change").getAttribute("aria-label"), saved.document.title + " — Draft");
  assert.equal(await scroller.locator("#next-script-panel").getAttribute("aria-labelledby"), "next-script-change");
  assert.equal(await scroller.locator("#next-doc-body").count(), 1);
  // Rows belong to separate drafts. This shell must not clone prototype rows.
  assert.equal(await scroller.locator("#next-doc-body").evaluate((el) => el.childNodes.length), 0);
  assert.equal(await next.locator("#next-status").count(), 0);
  const [outer, middle, bottom] = await Promise.all([next.locator(frame).boundingBox(), scroller.boundingBox(), footer.boundingBox()]);
  assert.ok(outer && middle && bottom);
  assert.ok(middle.width > 0 && middle.height > 0 && bottom.height > 0);
  assert.ok(middle.y + middle.height <= bottom.y + 1, "scroller and fixed footer do not overlap");
  assert.ok(bottom.y + bottom.height <= outer.y + outer.height + 1, "footer remains inside frame");
}

async function measureRegions(designPage, next, regions, viewport, evidence) {
  for (const region of regions) {
    const designSelector = region.design.selector;
    const appSelector = region.app.selector;
    assert.equal(await designPage.locator(designSelector).count(), 1);
    assert.equal(await next.locator(appSelector).count(), 1);
    const designStructure = await collectStructure(designPage, designSelector);
    const appStructure = await collectStructure(next, appSelector);
    assert.ok(designStructure?.length && appStructure?.length);
    const designShot = await screenshotRegion(designPage, designSelector);
    const appShot = await screenshotRegion(next, appSelector);
    const result = { region: region.id, viewport,
      structure: compareStructure(designStructure, appStructure),
      pixels: compareRgba(PNG.sync.read(designShot), PNG.sync.read(appShot)) };
    await writeFile(path.join(evidence, region.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
    // Keep actual evidence in the managed checkout's durable log even after cleanup.
    // Geometry mismatch deliberately has no invented differing-pixel count.
    console.log("DFZ Z12 independent region measurement:", JSON.stringify({
      region: result.region, viewport, pixels: result.pixels,
      differenceCount: result.structure.differenceCount,
      firstTenDifferences: result.structure.differences.slice(0, 10),
    }));
  }
}

async function actualFonts(page) {
  // Use transient test-only text to ask
  // Chromium which platform fonts actually supplied glyphs, not fonts.check().
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  try {
    await page.evaluate(async () => {
      for (const weight of [400, 700]) {
        const el = document.createElement("span");
        el.id = "font-proof-" + weight;
        el.style.fontWeight = String(weight);
        el.textContent = "Harbor Lights 0123456789 Wwmm";
        document.querySelector("#next-frame").append(el);
      }
      await document.fonts.ready;
    });
    const widths = await page.evaluate(() => {
      const ctx = document.createElement("canvas").getContext("2d");
      return [400, 700].map((weight) => {
        const sample = "Harbor Lights 0123456789 Wwmm";
        const family = getComputedStyle(document.getElementById("font-proof-" + weight)).fontFamily;
        ctx.font = weight + " 40px " + family;
        const inter = ctx.measureText(sample).width;
        ctx.font = weight + " 40px monospace";
        return { weight, inter, fallback: ctx.measureText(sample).width };
      });
    });
    for (const width of widths) assert.notEqual(width.inter, width.fallback, "Inter metrics differ from fallback");
    const { root } = await cdp.send("DOM.getDocument");
    const result = [];
    for (const weight of [400, 700]) {
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#font-proof-" + weight });
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
      assert.ok(fonts.some((font) => /Inter/i.test(font.familyName) && font.glyphCount > 0), JSON.stringify(fonts));
      assert.ok(fonts.every((font) => /Inter/i.test(font.familyName)), "no fallback glyphs");
      result.push({ weight, fonts });
    }
    return { platformFonts: result, widths };
  } finally {
    await page.evaluate(() => {
      for (const weight of [400, 700]) document.getElementById("font-proof-" + weight)?.remove();
    });
    await cdp.detach();
  }
}

test("real seeded Harbor Lights loads read-only in next at both locked sizes", { timeout: 900_000 }, async () => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), "vera-next-seed-"));
  const evidence = path.join(REPOSITORY_ROOT, "out", "df-lift", "next-seeded");
  await mkdir(evidence, { recursive: true });
  try {
    const media = path.join(scratch, "media");
    execFileSync(process.execPath, ["scripts/design-seed-extract.mjs", "--check", "--media", media],
      { cwd: REPOSITORY_ROOT, stdio: "inherit" });
    const report = await main(["--start-host", "--research-standin", "--timed", "--media", media,
      "--standins", path.join(scratch, "standins"), "--run", "next-" + process.pid], {
      afterSeed: async ({ page, origin, projectId, saved, report, readSaved }) => {
        assert.equal(saved.document.title, "Harbor Lights Explainer");
        assertCutaway(saved, report);
        assert.equal(new URL(page.url()).pathname, "/");
        assert.ok(await page.locator("[data-row-id]").count() > 0, "old app renders the seeded script");
        const inputs = await loadFidelityInputs();
        const region = inputs.regions.regions.find((item) => item.id === "s03.dfz-next-frame.default");
        assert.ok(region);
        const draftRegions = ["s03.dfz-footer.default", "s03.dfz-page-scroller.default"].map((id) => {
          const entry = inputs.regions.regions.find((item) => item.id === id);
          assert.ok(entry && entry.status === "pending");
          assert.equal(entry.state, region.state);
          assert.deepEqual(entry.reference, region.reference);
          return entry;
        });
        const design = inputs.references.designs.find((item) => item.id === region.reference.design);
        const staged = new Map([[design.id, await stageDesign(design, { stagingRoot: STAGING_ROOT })]]);
        const server = await startStaticServer(REPOSITORY_ROOT);
        const browser = await chromium.launch({ args: LAUNCH_ARGS });
        try {
          // Transfer only this test browser's synthetic local enrollment, never a real credential.
          const context = await browser.newContext({ storageState: await page.context().storageState(),
            deviceScaleFactor: 1, locale: "en-US", timezoneId: "America/New_York", reducedMotion: "reduce" });
          try {
            const next = await context.newPage();
            const requests = [];
            const responses = [];
            next.on("request", (req) => requests.push({ url: req.url(), method: req.method() }));
            next.on("response", (res) => responses.push({ url: res.url(), status: res.status() }));
            const errors = [];
            next.on("pageerror", (error) => errors.push(error.message));
            const url = origin + "/next/?project=" + projectId;
            for (const [viewport, { width, height }] of Object.entries(VIEWPORTS)) {
              const size = { width, height };
              await next.setViewportSize({ width, height });
              for (const reload of [false, true]) {
                requests.length = 0;
                responses.length = 0;
                if (reload) await next.reload();
                else await next.goto(url);
                await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
                const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
                assert.equal(receipt.project.projectId, projectId);
                assert.equal(receipt.project.title, saved.document.title);
                assert.deepEqual(receipt.head, saved);
                assert.equal(await next.locator(frame).getAttribute("data-revision"), String(saved.revision));
                assert.equal(await next.locator(frame).getAttribute("data-project-id"), projectId);
                await assertRegions(next, saved, viewport, projectId);
                const footer = next.locator("#next-footer");
                const beforeClick = requests.length;
                await footer.locator("button[data-r34rt]").click();
                assert.equal(next.url(), url);
                assert.equal(requests.length, beforeClick, "runtime draft control makes no requests");
                assert.deepEqual(await next.locator(frame).boundingBox().then(({ width, height }) => ({ width, height })), size);
                for (const suffix of ["", "/document"]) {
                  assert.ok(responses.some((res) => res.url === origin + "/authoring/projects/" + projectId + suffix && res.status === 200),
                    "real project read response " + suffix);
                }
                assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin),
                  "next loads only same-origin GETs");
              }
              const fonts = await actualFonts(next);
              assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
              const opened = await openDesign(browser, server, inputs.references, staged,
                designSideOf(region, inputs.states), viewport, selector);
              try {
                await pauseClock(opened.page);
                assert.ok((await settle(opened.page, selector)).stable, "locked design settles");
                const designStructure = await collectStructure(opened.page, selector);
                const appStructure = await collectStructure(next, frame);
                const designShot = await screenshotRegion(opened.page, selector);
                const appShot = await screenshotRegion(next, frame);
                const result = { viewport, fonts, structure: compareStructure(designStructure, appStructure),
                  pixels: compareRgba(PNG.sync.read(designShot), PNG.sync.read(appShot)) };
                assert.equal(result.pixels.geometryMatch, true);
                await writeFile(path.join(evidence, viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
                console.log("Seeded next whole-frame measurement:", JSON.stringify(result));
                // Full registered selectors; no masks, ignored properties or narrowed shell.
                await measureRegions(opened.page, next, draftRegions, viewport, evidence);
              } finally { await opened.context.close(); }
            }
            // Resize the existing ready page without reloading or making another request.
            const requestCount = requests.length;
            await next.setViewportSize({ width: 1280, height: 800 });
            await next.locator('#next-footer[data-df-variant="1280x800"]').waitFor();
            await assertRegions(next, saved, "1280x800", projectId);
            assert.equal(requests.length, requestCount, "resize does not reread or write the project");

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
              await next.goto(origin + "/next/?project=" + emptyId);
              await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
              const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
              assert.deepEqual(receipt.head, emptySaved);
              await assertRegions(next, emptySaved, viewport, emptyId);
              assert.equal(await next.locator("[data-r34rt-sub]").innerText(), "0 spoken words · no pace set");
              assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
              assert.deepEqual(await fixtureRequest(page, emptyPath + "/document"), emptySaved);
              console.log("DFZ Z12 empty saved project verified:", viewport);
            }
            assert.deepEqual(errors, []);
            await next.goto(origin + "/next/?project=" + randomUUID());
            await next.locator(frame + '[data-state="error"]').waitFor();
            assert.equal(await next.locator(frame).getAttribute("data-project-id"), null);
            assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
            const anonymous = await browser.newContext();
            try {
              const denied = await anonymous.newPage();
              const deniedRequests = [];
              denied.on("request", (req) => deniedRequests.push({ url: req.url(), method: req.method() }));
              await denied.goto(url);
              await denied.locator(frame + '[data-state="error"]').waitFor();
              assert.equal(await denied.locator(frame).getAttribute("data-project-id"), null);
              assert.ok(deniedRequests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
              assert.ok(!deniedRequests.some((req) => req.url.includes("/authoring/projects/")), "unenrolled browser requests no project data");
            } finally { await anonymous.close(); }
            assert.deepEqual(await readSaved(), saved, "next never changes the saved document");
          } finally { await context.close(); }
        } finally { await browser.close(); await server.close(); }
      },
    });
    console.log("Seeded next inventory:", JSON.stringify(report.inventory));
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
