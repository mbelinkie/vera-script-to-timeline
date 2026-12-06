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
const row2States = ["default", "role-producer", "role-viewer", "stash", "comments"];
const row2Selector = "#next-z11-row2 > [data-topline2]";

async function assertRow2(page, state, viewport) {
  const row = page.locator(row2Selector);
  await row.waitFor();
  assert.equal(await row.count(), 1);
  assert.equal(await row.getAttribute("data-df-variant"), viewport);
  assert.equal(await row.getAttribute("data-df-lift"), "z11-row2-" + state);
  assert.equal(await row.locator("[data-stash-btn] span").last().innerText(), "8");
  assert.match(await row.locator("[data-stash-btn]").getAttribute("aria-label"), /8 items/);
  for (const marker of ["[data-fpcount]", "[data-cxpend]", "[data-cmt-view-btn] span"]) {
    assert.equal(await row.locator(marker).last().innerText(), "—");
  }
  const selected = state === "stash" ? "data-stash-btn" : state === "comments" ? "data-cmt-view-btn" : "data-foot-btn";
  for (const marker of ["data-foot-btn", "data-stash-btn", "data-cmt-view-btn"]) {
    assert.equal(await row.locator("[" + marker + "]").getAttribute("aria-pressed"), String(marker === selected));
  }
  assert.equal(await row.locator("[data-undo]").count(), state === "role-viewer" ? 0 : 1);
  assert.equal(await row.locator("[data-otosort]").count(), state === "role-viewer" ? 0 : 1);
  assert.equal(await row.locator("[data-r32build-btn]").innerText(), state === "role-viewer" ? "Build results" : "Build");
  const controls = await row.locator("button").evaluateAll((buttons) => buttons.map((button) => ({
    type: button.type, disabled: button.getAttribute("aria-disabled"), tabIndex: button.tabIndex,
    target: button.getAttribute("aria-controls"), popup: button.getAttribute("aria-haspopup"),
  })));
  assert.ok(controls.length > 0);
  for (const control of controls) assert.deepEqual(control, { type: "button", disabled: "true", tabIndex: -1, target: null, popup: null });
  const before = await row.innerHTML();
  const url = page.url();
  await row.locator("button").evaluateAll((buttons) => buttons.forEach((button) => button.click()));
  for (const button of await row.locator("button").all()) {
    await button.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
  }
  await row.evaluate((element) => {
    const focused = element.ownerDocument.activeElement;
    if (element.contains(focused)) focused.blur();
  });
  assert.equal(await row.innerHTML(), before);
  assert.equal(page.url(), url);
  const box = await row.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, "whole row visible");
}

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

async function assertSavedBlocks(page, saved, viewport) {
  const expected = saved.document.activeDraft.blocks.map((block) => block.type === "section"
    ? { id: block.id, kind: "heading", title: block.title || "Untitled section" }
    : { id: block.id, kind: "row", type: block.type, left: block.id, right: block.id, strip: block.id });
  const actual = await page.locator("#z20-script > [data-z20-block]").evaluateAll((elements) => elements.map((element) => {
    const id = element.getAttribute("data-z20-block");
    const kind = element.getAttribute("data-z20-kind");
    if (kind === "heading") return { id, kind, title: element.querySelector("h2").textContent };
    return { id, kind, type: element.getAttribute("data-z20-row-kind"),
      left: element.querySelector(':scope > [data-z20-mount="left"]').getAttribute("data-leftcell"),
      right: element.querySelector(':scope > [data-z20-mount="right"]').getAttribute("data-rowid"),
      strip: element.querySelector("[data-rowstrip]").getAttribute("data-rowstrip") };
  }));
  assert.deepEqual(actual, expected, "all saved blocks and mounts in exact document order");
  assert.equal(new Set(actual.map((block) => block.id)).size, actual.length);
  assert.ok(actual.some((block) => block.kind === "heading") && actual.some((block) => block.kind === "row"));
  const variants = await page.locator("#z20-script [data-df-lift^='z20-']").evaluateAll(
    (elements) => elements.map((element) => element.getAttribute("data-df-variant")));
  assert.ok(variants.length > 0 && variants.every((variant) => variant === viewport));
}

test("real seeded Harbor Lights loads read-only in next at both locked sizes", { timeout: 1_200_000 }, async () => {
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
        const z20Regions = inputs.regions.regions.filter((item) => item.id.startsWith("s03.dfz-z20-"));
        assert.deepEqual(z20Regions.map((item) => item.id).sort(),
          ["s03.dfz-z20-row-frame.default", "s03.dfz-z20-section.default"]);
        for (const item of z20Regions) {
          assert.equal(item.status, "pending");
          assert.equal(item.state, region.state);
          assert.deepEqual(item.reference, region.reference);
          assert.deepEqual(item.viewports, Object.keys(VIEWPORTS));
        }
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
              await next.setViewportSize(size);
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
                await assertSavedBlocks(next, saved, viewport);
                assert.equal(await next.locator('#z20-script > [data-z20-kind="heading"]:first-of-type').count(), 1);
                assert.equal(await next.locator('#z20-script > [data-z20-kind="heading"]:first-of-type + [data-z20-kind="row"]').getAttribute("data-z20-block"), report.allRows.nrq30);
                // The lifted menus must not mutate or open editing UI.
                await next.locator("#z20-script [data-rowmenu]").first().dispatchEvent("click");
                await next.locator("#z20-script [data-secmore]").first().dispatchEvent("click");
                assert.equal(await next.locator('#z20-script [aria-expanded="true"]').count(), 0);
                assert.equal(await next.locator("#next-status").innerText(), "");
                await assertRow2(next, "default", viewport);
                assert.equal(next.url(), url);
                assert.deepEqual(await next.locator(frame).boundingBox().then(({ width, height }) => ({ width, height })), size);
                for (const suffix of ["", "/document"]) {
                  assert.ok(responses.some((res) => res.url === origin + "/authoring/projects/" + projectId + suffix && res.status === 200),
                    "real project read response " + suffix);
                }
                assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin),
                  "next loads only same-origin GETs");
              }
              // Resize the same page without refetching or replacing a child mount.
              const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
              const mount = await next.locator('#z20-script [data-z20-mount="left"]').first().elementHandle();
              const beforeResize = requests.length;
              await next.setViewportSize(VIEWPORTS[alternate]);
              await next.locator('#z20-script > [data-z20-block]').first().and(next.locator('[data-df-variant="' + alternate + '"]')).waitFor();
              await assertSavedBlocks(next, saved, alternate);
              assert.ok(await mount.evaluate((element) => element.isConnected));
              await next.setViewportSize(size);
              await next.locator('#z20-script > [data-z20-block]').first().and(next.locator('[data-df-variant="' + viewport + '"]')).waitFor();
              await assertSavedBlocks(next, saved, viewport);
              assert.equal(requests.length, beforeResize, "resize performs no requests");
              await mount.dispose();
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
                for (const item of z20Regions) {
                  // Same settled reference state, real saved project and full
                  // manifest selectors; no masks, ignores or geometry padding.
                  const designSelector = item.design.selector;
                  const appSelector = item.app.selector;
                  assert.equal(await opened.page.locator(designSelector).count(), 1, item.id + " design selector");
                  assert.equal(await next.locator(appSelector).count(), 1, item.id + " app selector");
                  const structure = compareStructure(await collectStructure(opened.page, designSelector),
                    await collectStructure(next, appSelector));
                  const pixels = compareRgba(PNG.sync.read(await screenshotRegion(opened.page, designSelector)),
                    PNG.sync.read(await screenshotRegion(next, appSelector)));
                  const measurement = { region: item.id, state: item.state, viewport, structure, pixels };
                  await writeFile(path.join(evidence, item.id + "-" + viewport + ".json"), JSON.stringify(measurement, null, 2) + "\n");
                  console.log("Seeded Z20 region measurement:", JSON.stringify({ ...measurement,
                    structure: { ...structure, differences: structure.differences.slice(0, 10) } }));
                }
              } finally { await opened.context.close(); }
            }
            // Every lifted state is an explicitly selected presentation, never
            // a permission. Use the same real enrolled browser and saved receipt.
            for (const state of row2States) {
              const rowRegion = inputs.regions.regions.find((item) =>
                item.id === "s03.dfz-z11-header-row2." + state);
              assert.ok(rowRegion);
              assert.equal(rowRegion.status, "pending");
              const stateUrl = url + "&z11-state=" + state;
              for (const [viewport, { width, height }] of Object.entries(VIEWPORTS)) {
                await next.setViewportSize({ width, height });
                requests.length = 0;
                await next.goto(stateUrl);
                await next.locator(frame + '[data-state="ready"]').waitFor();
                await assertRow2(next, state, viewport);
                await next.reload();
                await next.locator(frame + '[data-state="ready"]').waitFor();
                await assertRow2(next, state, viewport);
                assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
                const other = Object.keys(VIEWPORTS).find((name) => name !== viewport);
                const { width: otherWidth, height: otherHeight } = VIEWPORTS[other];
                const beforeResize = requests.filter((req) => req.url.includes("/authoring/")).length;
                await next.setViewportSize({ width: otherWidth, height: otherHeight });
                await next.locator(row2Selector + '[data-df-variant="' + other + '"]').waitFor();
                await assertRow2(next, state, other);
                await next.setViewportSize({ width, height });
                await next.locator(row2Selector + '[data-df-variant="' + viewport + '"]').waitFor();
                await assertRow2(next, state, viewport);
                assert.equal(requests.filter((req) => req.url.includes("/authoring/")).length, beforeResize);
                assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
                // Use the exact manifest crop, state setup, and existing unmasked comparators.
                const opened = await openDesign(browser, server, inputs.references, staged,
                  designSideOf(rowRegion, inputs.states), viewport, rowRegion.design.selector);
                try {
                  await pauseClock(opened.page);
                  assert.ok((await settle(opened.page, rowRegion.design.selector)).stable, "locked row settles");
                  // The enrolled application runs on its real clock, unlike the
                  // paused design. Wait for fonts and consecutive identical paints.
                  await next.evaluate(() => document.fonts.ready);
                  const appFirst = await screenshotRegion(next, rowRegion.app.selector);
                  await next.waitForTimeout(250);
                  const appShot = await screenshotRegion(next, rowRegion.app.selector);
                  assert.ok(appFirst.equals(appShot), "seeded row settles");
                  const designStructure = await collectStructure(opened.page, rowRegion.design.selector);
                  const appStructure = await collectStructure(next, rowRegion.app.selector);
                  assert.ok(designStructure.length > 0 && appStructure.length > 0);
                  const designShot = await screenshotRegion(opened.page, rowRegion.design.selector);
                  const result = { region: rowRegion.id, viewport, designSelector: rowRegion.design.selector,
                    appSelector: rowRegion.app.selector, structure: compareStructure(designStructure, appStructure),
                    pixels: compareRgba(PNG.sync.read(designShot), PNG.sync.read(appShot)) };
                  await writeFile(path.join(evidence, rowRegion.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
                  console.log("Seeded Z11 regional measurement:", JSON.stringify(result));
                } finally { await opened.context.close(); }
              }
            }
            await next.goto(url + "&z11-state=administrator");
            await next.locator(frame + '[data-state="ready"]').waitFor();
            await assertRow2(next, "default", Object.keys(VIEWPORTS).at(-1));
            assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
            assert.deepEqual(errors, []);
            await next.goto(origin + "/next/?project=" + randomUUID());
            await next.locator(frame + '[data-state="error"]').waitFor();
            assert.equal(await next.locator(frame).getAttribute("data-project-id"), null);
            assert.equal(await next.locator("#z20-script").count(), 0);
            assert.equal(await next.locator("[data-topline2]").count(), 0);
            assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
            const anonymous = await browser.newContext();
            try {
              const denied = await anonymous.newPage();
              const deniedRequests = [];
              denied.on("request", (req) => deniedRequests.push({ url: req.url(), method: req.method() }));
              for (const state of row2States) {
                await denied.goto(url + "&z11-state=" + state);
                await denied.locator(frame + '[data-state="error"]').waitFor();
                assert.equal(await denied.locator(frame).getAttribute("data-project-id"), null);
                assert.equal(await denied.locator("[data-topline2]").count(), 0);
                assert.equal(await denied.locator("#z20-script").count(), 0);
                assert.equal(await denied.evaluate(async () => (await import("/next/app.js")).currentProject()), undefined);
              }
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
