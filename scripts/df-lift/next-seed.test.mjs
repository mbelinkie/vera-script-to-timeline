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
            next.on("response", (res) => responses.push({ url: res.url(), status: res.status(), response: res }));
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
                const header = next.locator("#next-z10-header [data-topline1]");
                assert.equal(await header.count(), 1);
                assert.equal(await next.locator("#next-status").innerText(), "");
                assert.equal(await header.locator("[data-toptitle]").textContent(), saved.document.title);
                assert.equal(await header.locator("[data-r35proj-btn]").getAttribute("aria-label"),
                  `Project: ${saved.document.title}. Switch Script to Timeline project`);
                assert.equal(await header.getAttribute("data-df-variant"), viewport);
                assert.equal(await header.locator("[data-r32chip]").innerText(), "Producer");
                assert.equal(await header.locator("[data-r32sync]").innerText(), "Saved");
                assert.equal(await header.locator("[data-r32pres]").count(), 0);
                assert.doesNotMatch(await header.textContent(), /Alex Rivera|alex@harborlights|Jonah edited/);
                const rosterResponse = responses.find((res) =>
                  res.url === origin + "/authoring/projects/" + projectId + "/members" && res.status === 200);
                assert.ok(rosterResponse, "actual authorized roster response");
                const roster = await rosterResponse.response.json();
                assert.equal(roster.projectId, projectId);
                assert.ok(roster.members.length > 0);
                assert.equal(receipt.headerContext.memberCount, roster.members.length);
                assert.equal(await header.locator("[data-r35proj-btn]").textContent().then((value) => value.includes(
                  `Timeline project · ${roster.members.length} ${roster.members.length === 1 ? "member" : "members"}`)),
                  viewport === "1280x800");
                for (const button of await header.locator("button").all()) {
                  assert.equal(await button.getAttribute("type"), "button");
                  assert.equal(await button.getAttribute("aria-disabled"), "true");
                  await button.evaluate((element) => element.click());
                  await button.press("Enter");
                }
                assert.equal(next.url(), url);
                assert.equal(await header.count(), 1);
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
              // Explicit synthetic states are exercised only here, not via a live URL
              // or a simulated role/presence switch in the production mount.
              const fixtures = await next.evaluate(async (viewport) => {
                const { currentProject } = await import("/next/app.js");
                const { headerModel } = await import("/next/z10-header-model.js");
                const { renderHeader } = await import("/next/z10-header.js");
                const host = document.getElementById("next-z10-header");
                const live = host.firstElementChild;
                const base = { ...headerModel(currentProject()), role: "editor", memberCount: null };
                const cases = {
                  default: base,
                  "role-producer": headerModel(currentProject()),
                  "role-viewer": { ...base, role: "viewer", saveStatus: "" },
                  "sync-offline": { ...base, saveStatus: "Offline" },
                  "sync-hold": base,
                  "presence-jonah": { ...base, presence: { label: "Synthetic participant activity", initials: "SP" } },
                  "long-title": { ...base, title: base.title.repeat(8) },
                  "made-viewer": { ...base, role: "viewer", saveStatus: "" },
                };
                try {
                  return Object.entries(cases).map(([state, model]) => {
                    const row = renderHeader(document, viewport, model, state);
                    host.replaceChildren(row);
                    return {
                      state, template: row.getAttribute("data-df-lift"),
                      title: row.querySelector("[data-toptitle]").textContent,
                      expectedTitle: model.title,
                      height: row.getBoundingClientRect().height,
                    };
                  });
                } finally { host.replaceChildren(live); }
              }, viewport);
              assert.equal(fixtures.length, 8);
              for (const fixture of fixtures) {
                assert.equal(fixture.template, "z10-header-" + fixture.state);
                assert.equal(fixture.title, fixture.expectedTitle);
                assert.ok(fixture.height > 0, "synthetic fixture renders a visible row");
              }
              assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
            }
            const resizeHeader = next.locator("#next-z10-header [data-topline1]");
            const resizeRequests = requests.length;
            await next.setViewportSize({ width: 1280, height: 800 });
            await next.locator('#next-z10-header [data-df-variant="1280x800"]').waitFor();
            assert.equal(await resizeHeader.count(), 1);
            assert.equal(await resizeHeader.locator("[data-toptitle]").textContent(), saved.document.title);
            assert.equal(requests.length, resizeRequests, "resize uses the loaded receipt, not another request");
            assert.deepEqual(errors, []);
            await next.goto(origin + "/next/?project=" + randomUUID());
            await next.locator(frame + '[data-state="error"]').waitFor();
            assert.equal(await next.locator(frame).getAttribute("data-project-id"), null);
            assert.equal(await next.locator("[data-topline1]").count(), 0);
            assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
            const anonymous = await browser.newContext();
            try {
              const denied = await anonymous.newPage();
              const deniedRequests = [];
              denied.on("request", (req) => deniedRequests.push({ url: req.url(), method: req.method() }));
              await denied.goto(url);
              await denied.locator(frame + '[data-state="error"]').waitFor();
              assert.equal(await denied.locator(frame).getAttribute("data-project-id"), null);
              assert.equal(await denied.locator("[data-topline1]").count(), 0);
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
