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
import { main, seedId } from "../seed-design-script.mjs";
import { compareRgba, compareStructure, designSideOf, loadFidelityInputs, stageDesign,
  REPOSITORY_ROOT, VIEWPORTS } from "../visual-fidelity.mjs";
import { collectStructure, LAUNCH_ARGS, openDesign, pauseClock, screenshotRegion, settle,
  startStaticServer, STAGING_ROOT } from "../visual-fidelity-capture.mjs";

const frame = "#next-frame";
const selector = '[data-frame="1"]';
const z21States = [["default", ""], ["text-small", "&text=small"], ["thumbs-off", "&thumbs=0"]];

// Canonical projection runs in Node with the same locked TS loader as the
// synthetic host, never in the browser or through a write-capable endpoint.
function canonicalCamera(saved) {
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    const projection = projectPrimarySequenceV2(JSON.parse(readFileSync(0, "utf8")));
    console.log(JSON.stringify(Object.fromEntries(projection.rows.map(row => [
      row.blockId, row.tokens.filter(token => token.hostState === "on_camera").map(token => token.tokenId)
    ]))));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(saved.document), encoding: "utf8" });
  return JSON.parse(output);
}

async function assertSavedProse(next, saved, camera, state, viewport) {
  const rows = saved.document.activeDraft.blocks.filter(block =>
    block.type === "narration" || block.type === "direction");
  const actual = await next.locator("#next-narration [data-prose]").evaluateAll(elements =>
    elements.map(el => {
      // Lifted prose has transparent wrappers. Check the actual opaque surface
      // behind each text run, rather than merely whether its DOM box is visible.
      const contrast = element => {
        const rgb = value => value.match(/[\d.]+/g).map(Number);
        const luminance = channels => channels.slice(0, 3).map(value => {
          const channel = value / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
        for (let parent = element; parent; parent = parent.parentElement) {
          const background = rgb(getComputedStyle(parent).backgroundColor);
          if (background.length === 4 && background[3] === 0) continue;
          if (background.length === 4 && background[3] !== 1) return 0;
          const fg = luminance(rgb(getComputedStyle(element).color));
          const bg = luminance(background);
          return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        }
        return 0;
      };
      return {
        id: el.getAttribute("data-prose"), text: el.textContent,
        readOnly: el.getAttribute("aria-readonly"),
        variant: el.getAttribute("data-df-variant"), template: el.getAttribute("data-df-lift"),
        editable: el.isContentEditable || !!el.querySelector("[contenteditable], button, input"),
        contrast: contrast(el),
        runContrasts: [...el.querySelectorAll("span")].filter(span =>
          [...span.childNodes].some(node => node.nodeType === 3 && node.textContent.trim()))
          .map(span => contrast(span)),
        words: [...el.querySelectorAll("[data-w]")].map(word => ({
          id: word.getAttribute("data-w"), text: word.textContent,
          weight: getComputedStyle(word).fontWeight, style: getComputedStyle(word).fontStyle,
        })),
      };
    }));
  assert.deepEqual(actual.map(row => [row.id, row.text]), rows.map(row => [row.id, row.text]));
  for (const [index, row] of rows.entries()) {
    const observed = actual[index];
    assert.equal(observed.readOnly, "true");
    assert.equal(observed.editable, false);
    if (row.text.trim()) {
      assert.ok(observed.contrast >= 4.5, "readable prose surface " + row.id);
      assert.ok(observed.runContrasts.length > 0, "actual text runs " + row.id);
      assert.ok(observed.runContrasts.every(ratio => ratio >= 4.5), "readable saved text runs " + row.id);
    }
    assert.equal(observed.variant, viewport);
    assert.equal(observed.template, "z21-prose-" + state);
    const tokens = row.type === "direction" || row.plainDirection ? [] : row.tokens;
    assert.deepEqual(observed.words.map(word => [word.id, word.text]), tokens.map(token => [token.id, token.value]));
    const expectedCamera = new Set(camera[row.id] ?? []);
    for (const [i, token] of tokens.entries()) {
      assert.equal(observed.words[i].style, token.spoken === false ? "italic" : "normal", token.id);
      assert.equal(observed.words[i].weight, token.spoken !== false && expectedCamera.has(token.id) ? "700" : "400", token.id);
    }
  }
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
        const camera = canonicalCamera(saved);
        assert.equal(report.allRows.nrq30, seedId("row", "nrq30"));
        assert.ok(camera[report.allRows.nrq30]?.length > 0, "seed has camera words");
        assert.equal(new URL(page.url()).pathname, "/");
        assert.ok(await page.locator("[data-row-id]").count() > 0, "old app renders the seeded script");
        const inputs = await loadFidelityInputs();
        const region = inputs.regions.regions.find((item) => item.id === "s03.dfz-next-frame.default");
        assert.ok(region);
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
                assert.equal(await next.locator("#next-status").innerText(), "");
                const savedText = saved.document.activeDraft.blocks
                  .filter((block) => block.type === "narration" || block.type === "direction")
                  .map((block) => block.text);
                assert.deepEqual(await next.locator("#next-narration [data-prose]").allTextContents(), savedText);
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
              } finally { await opened.context.close(); }
              // Compare complete, unedited reference prose in each named state;
              // no synthetic insertion, masking, ignored properties or resizing.
              for (const [state, query] of z21States) {
                const prose = inputs.regions.regions.find(item => item.id === "s03.dfz-z21-prose." + state);
                assert.ok(prose);
                assert.equal(prose.status, "pending");
                requests.length = 0;
                for (const reload of [false, true]) {
                  if (reload) await next.reload();
                  else await next.goto(url + query);
                  await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
                  await next.evaluate(() => document.fonts.ready);
                  await assertSavedProse(next, saved, camera, state, viewport);
                  const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
                  assert.deepEqual(receipt.head, saved);
                }
                assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
                const reference = await openDesign(browser, server, inputs.references, staged,
                  designSideOf(prose, inputs.states), viewport, prose.design.selector);
                try {
                  await pauseClock(reference.page);
                  assert.equal(await reference.page.locator(prose.design.selector).count(), 1);
                  assert.equal(await next.locator(prose.app.selector).count(), 1);
                  assert.ok((await settle(reference.page, prose.design.selector)).stable, "locked prose settles");
                  assert.ok(await next.locator(prose.app.selector).isVisible(), "saved prose renders");
                  const structure = compareStructure(
                    await collectStructure(reference.page, prose.design.selector),
                    await collectStructure(next, prose.app.selector), { limit: 10 });
                  const pixels = compareRgba(
                    PNG.sync.read(await screenshotRegion(reference.page, prose.design.selector)),
                    PNG.sync.read(await screenshotRegion(next, prose.app.selector)));
                  const result = { region: prose.id, viewport, structure, pixels };
                  await writeFile(path.join(evidence, prose.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
                  console.log("Z21 independent seeded regional measurement:", JSON.stringify(result));
                } finally { await reference.context.close(); }
              }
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
