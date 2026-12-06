// Full synthetic seed, actual enrolled browser and whole-frame measurement.
/* global document, getComputedStyle, URL, location */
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
        whitespace: getComputedStyle(el).getPropertyValue("white-space-collapse"),
        whitespaceRuns: [...el.querySelectorAll("span")].flatMap(span =>
          [...span.childNodes].filter(node => node.nodeType === 3 && /[\t\n ]/u.test(node.textContent))
            .map(node => ({ text: node.textContent, collapse: getComputedStyle(span).getPropertyValue("white-space-collapse") }))),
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
    assert.ok(["preserve", "break-spaces"].includes(observed.whitespace), "saved paragraph whitespace " + row.id);
    for (const run of observed.whitespaceRuns) {
      assert.ok(["preserve", "break-spaces"].includes(run.collapse), "saved whitespace run " + row.id + ": " + JSON.stringify(run));
    }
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

// Exercise the real renderer with a transient synthetic saved-text row. The
// actual Harbor Lights receipt is never changed, and the probe is removed
// before regional measurement. DOM equality alone cannot detect collapsed CSS.
async function assertWhitespaceLayout(next, viewport) {
  const observed = await next.evaluate(async (size) => {
    const { renderNarration, narrationTemplate } = await import("/next/narration-region.js");
    const mount = document.createElement("div");
    document.querySelector("#next-narration").append(mount);
    const text = "A  B\nC";
    try {
      const tokens = ["A", "B", "C"].map((value, index) => {
        const startOffset = [0, 3, 5][index];
        return { id: "probe-" + index, value, startOffset, endOffset: startOffset + 1, spoken: true };
      });
      renderNarration(mount, { activeDraft: { blocks: [
        { type: "narration", id: "whitespace-probe", text, tokens },
        { type: "direction", id: "direction-probe", text },
      ] } }, size, narrationTemplate(new URL(location.href).searchParams));
      return [...mount.querySelectorAll("[data-prose]")].map(paragraph => {
        const characters = [];
        const leaves = [...paragraph.querySelectorAll("span")].flatMap(span =>
          [...span.childNodes].filter(node => node.nodeType === 3));
        for (const leaf of leaves) {
          for (let offset = 0; offset < leaf.length; offset++) {
            const range = document.createRange();
            range.setStart(leaf, offset);
            range.setEnd(leaf, offset + 1);
            const rect = range.getBoundingClientRect();
            characters.push({ text: leaf.data[offset], width: rect.width, top: rect.top,
              collapse: getComputedStyle(leaf.parentElement).getPropertyValue("white-space-collapse") });
          }
        }
        return { text: paragraph.textContent, characters };
      });
    } finally { mount.remove(); }
  }, viewport);
  assert.equal(observed.length, 2);
  for (const row of observed) {
    assert.equal(row.text, "A  B\nC");
    assert.equal(row.characters.map(character => character.text).join(""), row.text);
    for (const character of row.characters.filter(character => /\s/u.test(character.text))) {
      assert.ok(["preserve", "break-spaces"].includes(character.collapse), JSON.stringify(character));
    }
    assert.ok(row.characters[1].width > 0 && row.characters[2].width > 0, "both literal spaces occupy layout width");
    assert.ok(row.characters[5].top > row.characters[3].top, "literal newline moves following text onto another line");
  }
}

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
  // Rows belong to separate drafts; this shell clones no prototype rows. Only the saved-project Z20 mount lives here.
  assert.deepEqual(await scroller.locator("#next-doc-body").evaluate((el) => [...el.children].map((child) => child.id)), ["z20-script"]);
  assert.equal(await next.locator("#next-status").innerText(), "");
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
        const camera = canonicalCamera(saved);
        assert.equal(report.allRows.nrq30, seedId("row", "nrq30"));
        assert.ok(camera[report.allRows.nrq30]?.length > 0, "seed has camera words");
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
            next.on("response", (res) => responses.push({ url: res.url(), status: res.status(), response: res }));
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
                await assertSavedBlocks(next, saved, viewport);
                assert.equal(await next.locator('#z20-script > [data-z20-kind="heading"]:first-of-type').count(), 1);
                assert.equal(await next.locator('#z20-script > [data-z20-kind="heading"]:first-of-type + [data-z20-kind="row"]').getAttribute("data-z20-block"), report.allRows.nrq30);
                // The lifted menus must not mutate or open editing UI.
                await next.locator("#z20-script [data-rowmenu]").first().dispatchEvent("click");
                await next.locator("#z20-script [data-secmore]").first().dispatchEvent("click");
                assert.equal(await next.locator('#z20-script [aria-expanded="true"]').count(), 0);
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
                await assertRow2(next, "default", viewport);
                assert.equal(next.url(), url);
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
                // Full registered selectors; no masks, ignored properties or narrowed shell.
                await measureRegions(opened.page, next, draftRegions, viewport, evidence);
              } finally { await opened.context.close(); }
              // Measure the actual mounted row, not an isolated template or a
              // screenshot substituted for product content. Non-live states are
              // explicit synthetic fixtures derived from the real saved receipt.
              const states = ["default", "role-producer", "role-viewer", "sync-offline",
                "sync-hold", "presence-jonah", "long-title", "made-viewer"];
              for (const state of states) {
                const headerRegion = inputs.regions.regions.find((item) =>
                  item.id === "s03.dfz-z10.header-row1." + state);
                assert.ok(headerRegion && headerRegion.status === "pending");
                assert.equal(headerRegion.design.selector, "[data-topline1]");
                assert.equal(headerRegion.app.selector, "#next-z10-header [data-topline1]");
                const header = next.locator(headerRegion.app.selector);
                const expected = await next.evaluate(async ({ viewport, state }) => {
                  const { currentProject } = await import("/next/app.js");
                  const { headerModel, headerLabels } = await import("/next/z10-header-model.js");
                  const { renderHeader } = await import("/next/z10-header.js");
                  const host = document.getElementById("next-z10-header");
                  const actual = headerModel(currentProject());
                  const base = { ...actual, role: "editor", memberCount: null };
                  const cases = {
                    default: base,
                    "role-producer": actual,
                    "role-viewer": { ...base, role: "viewer", saveStatus: "" },
                    "sync-offline": { ...base, saveStatus: "Offline" },
                    "sync-hold": base,
                    "presence-jonah": { ...base, presence: { label: "Synthetic participant activity", initials: "SP" } },
                    "long-title": { ...base, title: base.title.repeat(8) },
                    "made-viewer": { ...base, role: "viewer", saveStatus: "" },
                  };
                  const model = cases[state];
                  // Producer is measured from the actual live mount. Other
                  // variants use the production renderer with synthetic inputs.
                  if (state !== "role-producer") host.replaceChildren(renderHeader(document, viewport, model, state));
                  return { title: model.title, role: headerLabels(model, viewport).role,
                    presence: model.presence?.label ?? null, saveStatus: model.saveStatus };
                }, { viewport, state });
                try {
                  assert.equal(await header.count(), 1);
                  assert.equal(await header.getAttribute("data-df-lift"), "z10-header-" + state);
                  assert.equal(await header.getAttribute("data-df-variant"), viewport);
                  assert.equal(await header.locator("[data-toptitle]").textContent(), expected.title);
                  assert.equal(await header.locator("[data-r35proj-btn]").getAttribute("aria-label"),
                    `Project: ${expected.title}. Switch Script to Timeline project`);
                  assert.equal(await header.locator("[data-r32chip]").textContent(), expected.role);
                  assert.equal(await header.locator("[data-r32sync]").textContent(), expected.saveStatus);
                  assert.equal(await header.locator("[data-r32pres]").count(), expected.presence ? 1 : 0);
                  if (expected.presence) assert.equal(await header.locator("[data-r32pres]").getAttribute("aria-label"), expected.presence);
                  const box = await header.boundingBox();
                  assert.ok(box && box.width > 0 && box.height > 0);
                  const controls = ["[data-r35suite-btn]", "[data-r35proj-btn]", "[data-r34ps-btn]",
                    "[data-r33view-btn]", "[data-r35acct-btn]"];
                  for (const control of controls) {
                    assert.equal(await header.locator(control).count(), 1);
                    assert.ok(await header.locator(control).isVisible());
                  }
                  const before = requests.length;
                  for (const button of await header.locator("button").all()) {
                    assert.equal(await button.getAttribute("aria-disabled"), "true");
                    await button.evaluate((element) => element.click());
                    await button.press("Enter");
                  }
                  assert.equal(next.url(), url);
                  assert.equal(requests.length, before, "synthetic state controls make no requests");
                  // Remove the test-induced focus from the inert button. The
                  // real app has no synthetic clock installed; compare two
                  // complete captures after fonts settle instead.
                  await header.evaluate((element) => {
                    if (element.contains(document.activeElement)) document.activeElement.blur();
                  });
                  await next.evaluate(() => document.fonts.ready);
                  const initialShot = await screenshotRegion(next, headerRegion.app.selector);
                  assert.ok(initialShot.equals(await screenshotRegion(next, headerRegion.app.selector)),
                    "seeded header renders identically twice");
                  const openedHeader = await openDesign(browser, server, inputs.references, staged,
                    designSideOf(headerRegion, inputs.states), viewport, headerRegion.design.selector);
                  try {
                    await pauseClock(openedHeader.page);
                    assert.ok((await settle(openedHeader.page, headerRegion.design.selector)).stable, "locked header settles");
                    const designStructure = await collectStructure(openedHeader.page, headerRegion.design.selector);
                    const appStructure = await collectStructure(next, headerRegion.app.selector);
                    const designShot = await screenshotRegion(openedHeader.page, headerRegion.design.selector);
                    const appShot = await screenshotRegion(next, headerRegion.app.selector);
                    const result = { region: headerRegion.id, state, viewport,
                      fixture: state === "role-producer" ? "live seeded producer" : "synthetic state on saved seed",
                      structure: compareStructure(designStructure, appStructure),
                      pixels: compareRgba(PNG.sync.read(designShot), PNG.sync.read(appShot)) };
                    await writeFile(path.join(evidence, "z10-" + state + "-" + viewport + ".json"),
                      JSON.stringify(result, null, 2) + "\n");
                    console.log("Z10 seeded regional measurement:", JSON.stringify({ ...result,
                      structure: { ...result.structure, differences: result.structure.differences.slice(0, 10) } }));
                  } finally { await openedHeader.context.close(); }
                } finally {
                  // Restore the live receipt without another network read.
                  await next.evaluate(async (viewport) => {
                    const { currentProject } = await import("/next/app.js");
                    const { headerModel } = await import("/next/z10-header-model.js");
                    const { renderHeader } = await import("/next/z10-header.js");
                    document.getElementById("next-z10-header").replaceChildren(
                      renderHeader(document, viewport, headerModel(currentProject())));
                  }, viewport);
                }
              }
              assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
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
                  await assertWhitespaceLayout(next, viewport);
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
              await next.goto(url);
              await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
            }
            const resizeHeader = next.locator("#next-z10-header [data-topline1]");
            const resizeRequests = requests.length;
            await next.setViewportSize({ width: 1280, height: 800 });
            await next.locator('#next-z10-header [data-df-variant="1280x800"]').waitFor();
            assert.equal(await resizeHeader.count(), 1);
            assert.equal(await resizeHeader.locator("[data-toptitle]").textContent(), saved.document.title);
            assert.equal(requests.length, resizeRequests, "resize uses the loaded receipt, not another request");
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
            assert.equal(await next.locator("#z20-script").count(), 0);
            assert.equal(await next.locator("[data-topline1]").count(), 0);
            assert.equal(await next.locator("[data-topline2]").count(), 0);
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
              for (const state of row2States) {
                await denied.goto(url + "&z11-state=" + state);
                await denied.locator(frame + '[data-state="error"]').waitFor();
                assert.equal(await denied.locator(frame).getAttribute("data-project-id"), null);
                assert.equal(await denied.locator("[data-topline2]").count(), 0);
                assert.equal(await denied.locator("#z20-script").count(), 0);
                assert.equal(await denied.locator("[data-topline1]").count(), 0);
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
