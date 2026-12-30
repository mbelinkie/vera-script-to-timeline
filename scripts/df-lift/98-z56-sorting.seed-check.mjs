/* global document, getComputedStyle -- the evaluate callbacks run in the page. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { withViewerSession, recordNextRequests } from "./measure-seed.mjs";
import { captureComposition } from "./composition-coverage.mjs";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { assertContentStress } from "./authoring-content-stress.mjs";
import { assertNamedFocus } from "./z81-focus-order.mjs";
import { setupPending, verifyPending, restorePending } from "./z56-pending-fixture.mjs";

// DF-56 (#1163): Sort rows opens the Sorting list, built from the saved script.
const body = "#next-sort-body";
const ready = (page, frame) => page.locator(frame + '[data-state="ready"]').waitFor();
const note = locator => locator.evaluate(node => {
  const after = getComputedStyle(node, "::after");
  return after.display === "none" || after.content === "none" || after.content === "normal" ? null : after.content;
});

// The saved sections and their rows, read from the page's own receipt.
const savedSections = page => page.evaluate(async () => {
  const { blocks } = (await import("/next/app.js")).currentProject().head.document.activeDraft;
  const sections = [];
  for (const block of blocks) {
    if (block.type === "section") sections.push({ title: block.title, rows: 0 });
    else if (["narration", "direction", "visual_only"].includes(block.type) && sections.length) sections.at(-1).rows++;
  }
  return sections;
});

async function assertSorting(page, viewport) {
  await page.locator('#next-sort-toolbar[data-df-variant="' + viewport + '"]').waitFor();
  const list = page.locator(body);
  // setViewportSize returns before the media-query change handler has rebuilt
  // the shell and Sorting panel. Wait for the requested variant, not the old
  // panel (whose script element can be detached before evaluate runs).
  await list.locator(`[data-ohead][data-df-variant="${viewport}"]`).first().waitFor();
  assert.equal(await list.count(), 1);
  assert.equal(await page.locator("#next-script-panel").evaluate(node => getComputedStyle(node).display), "none");
  assert.equal(await page.locator("#next-sort-toolbar").count(), 1);
  assert.equal(await page.locator("#next-sort-status").count(), 1);
  assert.equal(await page.locator("#next-footer").evaluate(node => getComputedStyle(node).display), "none");
  assert.equal(await page.locator("#next-footer").boundingBox(), null);
  assert.equal(await page.locator("#next-sort-status").evaluate(node => getComputedStyle(node).boxShadow), "none");
  assert.match(await page.locator("#next-z11-row2 [data-oback]").innerText(), /Back to script/u);
  // #1768: positions below the real header, without r36's drawn window strip.
  const top = (await page.locator("#next-frame").boundingBox()).y;
  const nav = await page.locator("[data-product-nav]").boundingBox();
  const toolbar = await page.locator("#next-sort-toolbar").boundingBox();
  assert.equal((await page.locator("#next-status").boundingBox()).height, 0, "Sorting has no empty status band");
  assert.ok(nav.y - top < 2, "no blank band above the nav");
  assert.equal(toolbar.y, nav.y + nav.height, "toolbar starts immediately below nav");
  assert.equal(toolbar.y - top, 104);
  // A message keeps its own space above the toolbar, so it never covers Sorting's controls.
  try {
    await page.locator("#next-status").evaluate(node => { node.textContent = "Loading project…"; });
    const message = await page.locator("#next-status").boundingBox();
    assert.ok(message.height > 0, "a Sorting message still shows");
    assert.ok((await page.locator("#next-sort-toolbar").boundingBox()).y >= message.y + message.height);
  } finally {
    await page.locator("#next-status").evaluate(node => { node.textContent = ""; });
  }
  assert.deepEqual(await page.locator("#next-sort-toolbar").boundingBox(), toolbar, "the message leaves no gap");
  assert.equal((await page.locator("#next-z11-row2 [data-oback]").boundingBox()).y - top,
    viewport === "1280x800" ? 64.5 : 65.5);
  assert.match(await page.locator("#next-sort-toolbar").innerText(), /No changes yet/u);
  const listButtons = list.locator("button[data-ogutter], button[data-ohandle], button[data-osechandle]");
  assert.ok(await listButtons.count() > 0);
  assert.equal(await listButtons.evaluateAll(nodes => nodes.every(node =>
    !node.disabled && !node.hasAttribute("aria-disabled"))), true,
    "enabled native list buttons keep lifted rest markup");
  const sections = await savedSections(page);
  const heads = list.locator("[data-ohead]");
  assert.equal(await heads.count(), sections.length);
  for (const [index, section] of sections.entries()) {
    const head = heads.nth(index);
    assert.equal(await head.getAttribute("data-df-variant"), viewport);
    assert.match(await head.innerText(), new RegExp(section.title + "\\s+" + section.rows + " rows?"));
    assert.equal(await list.locator(`[data-orow][data-z56-section-index="${index}"]`).count(), section.rows);
  }
  // The first saved row opens on camera: its opening words are bold, its tiles On camera.
  const first = list.locator("[data-orow]").first();
  assert.equal(await first.locator("[data-open] [data-b]").first().getAttribute("data-b"), "1");
  assert.equal(await first.locator('[data-otile="OC"]').count(), 2);
  assert.equal(await first.locator('[data-omit="visual"]').innerText(), "+1");
  // A footage row shows its chip and its saved transcript, quoted.
  const footage = list.locator("[data-orow]:has([data-oclip])").first();
  assert.equal(await footage.locator("[data-oclip]").innerText(), "FOOTAGE");
  assert.match(await footage.locator("[data-open]").innerText(), /^“/u);
}

async function assertCollapse(page) {
  const list = page.locator(body);
  const head = list.locator("[data-ohead]").first();
  const rows = await list.locator('[data-orow][data-z56-section-index="0"]').count();
  await head.locator("[data-ocollapse]").focus();
  await page.keyboard.press("Space");
  assert.equal(await list.locator('[data-orow][data-z56-section-index="0"]').count(), 0);
  const shut = list.locator("[data-ohead]").first();
  assert.equal(await shut.locator("[data-ocollapse]").getAttribute("aria-expanded"), "false");
  assert.match(await shut.innerText(), new RegExp(rows + " rows hidden"));
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-ocollapse")), true);
  await page.keyboard.press("Enter");
  assert.equal(await list.locator('[data-orow][data-z56-section-index="0"]').count(), rows);
}

// A summary is an inspection action, not a selection, move or save.
async function assertSummary(page, viewport, evidence) {
  const list = page.locator(body);
  const url = page.url();
  const first = list.locator("[data-orow]").first();
  const second = list.locator("[data-orow]").nth(1);
  const summary = first.locator("[data-obody]");
  const id = await first.getAttribute("data-orow");
  const id2 = await second.getAttribute("data-orow");
  const receipt = () => page.evaluate(async () => (await import("/next/app.js")).currentProject().head);
  const saved = await receipt();
  const block = saved.document.activeDraft.blocks.find(block => block.id === id);
  const detail = list.locator(`[data-z56-detail="${id}"]`);
  await summary.click();
  assert.equal(await first.getAttribute("aria-expanded"), "true", "click expands the real row");
  assert.equal(await summary.getAttribute("data-z56-unwired"), null);
  assert.equal(await detail.locator("[data-prose]").textContent(), block.text);
  assert.equal(await detail.locator("[data-z20-block]").getAttribute("data-z20-block"), id);
  assert.equal(await detail.locator("[data-z22-cap]").count(), 2);
  assert.equal(await detail.locator("[data-z30-card]").count(), 1);
  assert.equal(await detail.locator("[data-z31-footage]").count(), 1);
  assert.match(await detail.locator("[data-z31-footage]").innerText(), /needed[\s\S]*No sound/u);
  const returned = detail.locator('[data-z35-return][data-df-lift="z35-return-viewer"]');
  assert.equal(await returned.locator('[data-df-node="0.1.2.0"]').textContent(), "↩ OC resumes");
  // The locked return template deliberately renders the label in uppercase.
  assert.match(await returned.innerText(), /^↩ OC RESUMES\s+Framing:\s+Tight$/u);
  assert.equal(await detail.locator("[data-z34-lane]").count(), 1);
  assert.equal(await detail.locator('[contenteditable=true], [tabindex="0"], [data-vmore], [data-rowmenu]').count(), 0);
  assert.deepEqual(await first.evaluate(node => {
    const style = getComputedStyle(node);
    return [style.outlineWidth, style.outlineStyle, style.outlineColor];
  }), ["2px", "solid", "rgb(196, 155, 80)"]);
  assert.equal(await first.evaluate(el => el === document.activeElement), true);
  assert.equal(await first.locator("[data-ogutter]").getAttribute("aria-pressed"), "false");
  // Keep the expanded state separate from the locked collapsed composition.
  // The receipt records geometry only; an image-capable reviewer judges the PNG.
  const panel = await detail.boundingBox();
  const listBox = await list.boundingBox();
  const rowBox = await first.boundingBox();
  assert.ok(panel && listBox && rowBox && panel.width > 0 && panel.height > 0);
  assert.ok(panel.x >= listBox.x && panel.x + panel.width <= listBox.x + listBox.width + 1,
    "expanded content stays inside the Sorting list");
  assert.ok(panel.y >= rowBox.y + rowBox.height - 1, "expanded content follows its summary");
  await captureComposition(page, "sorting", viewport, path.join(evidence, "summary-expanded"));
  await page.keyboard.press("Space");
  assert.equal(await first.locator("[data-ogutter]").getAttribute("aria-pressed"), "true");
  assert.equal(await first.getAttribute("aria-expanded"), "true");
  await page.keyboard.press("Enter");
  assert.equal(await detail.count(), 0);
  await page.keyboard.press("Enter");
  assert.equal(await detail.count(), 1);
  await second.locator("[data-obody]").click();
  assert.equal(await detail.count(), 0);
  assert.equal(await list.locator(`[data-z56-detail="${id2}"]`).count(), 1);
  assert.equal(await first.locator("[data-ogutter]").getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Escape");
  assert.equal(await list.locator("[data-z56-detail]").count(), 0);
  assert.equal(await second.evaluate(el => el === document.activeElement), true);
  assert.equal(await first.locator("[data-ogutter]").getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Escape");
  assert.equal(await first.locator("[data-ogutter]").getAttribute("aria-pressed"), "false");
  await summary.click();
  await summary.click();
  assert.equal(await detail.count(), 0);
  const footage = list.locator("[data-orow]:has([data-oclip])").first();
  const footageId = await footage.getAttribute("data-orow");
  await footage.locator("[data-obody]").click();
  const footageDetail = list.locator(`[data-z56-detail="${footageId}"]`);
  assert.equal(await footageDetail.locator('[data-z31-kind="visual_only"]').count(), 1);
  assert.equal(await footageDetail.locator('[data-z31-kind="visual_only"]').getAttribute("data-z31-row"), footageId);
  assert.equal(await footageDetail.locator('[contenteditable=true], [tabindex="0"], [data-vmore], [data-rowmenu]').count(), 0);
  // Bring the opened Footage row into view for the full-window receipt.
  await footage.evaluate(node => {
    const scroller = node.ownerDocument.getElementById("next-page-scroller");
    scroller.scrollTop += node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12;
  });
  await captureComposition(page, "sorting", viewport, path.join(evidence, "summary-footage"));
  await page.keyboard.press("Escape");
  assert.equal(await footageDetail.count(), 0);
  assert.equal(page.url(), url);
  assert.deepEqual(await receipt(), saved);
}

// Compare like interaction states as well as the complete return to rest.
async function assertChromeInert(page, requests, frames, saved, pending = false) {
  const toolbar = page.locator("#next-sort-toolbar");
  const status = page.locator("#next-sort-status");
  const receipt = () => page.evaluate(async () => (await import("/next/app.js")).currentProject().head);
  const settle = () => page.evaluate(() => new Promise(resolve =>
    globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
  await page.waitForLoadState("networkidle");
  await settle();
  const before = await receipt();
  assert.deepEqual(before, saved);
  const address = page.url();
  const controls = toolbar.locator("[data-omoveto], [data-ostashsel], [data-oundo], [data-odiscard]");
  assert.equal(await controls.count(), 4);
  const statusUndo = status.locator("[data-ostatusundo]");
  assert.equal(await statusUndo.count(), Number(pending));
  assert.equal(await toolbar.locator("[data-oundo]").getAttribute("aria-disabled"), String(!pending));
  for (const control of pending ? [...await controls.all(), ...await statusUndo.all()] : await toolbar.locator("[data-ostashsel]").all()) {
    await page.mouse.move(0, 0);
    await control.evaluate(node => node.blur());
    assert.equal(await note(control), null);
    assert.equal(await control.getAttribute("aria-description"), null);
    const count = [requests.length, frames.length];
    const chrome = [await toolbar.innerHTML(), await status.innerHTML()];
    await control.hover();
    if (!pending) {
      assert.equal(await note(control), null);
      assert.equal(await control.getAttribute("aria-description"), null);
      assert.equal(await control.getAttribute("aria-disabled"), "true");
      assert.equal(await control.getAttribute("data-z56-unwired"), null);
      await control.click({ force: true });
      await control.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      await settle();
      assert.deepEqual([requests.length, frames.length], count);
      assert.deepEqual(await receipt(), before);
      await control.evaluate(node => node.blur());
      assert.deepEqual([await toolbar.innerHTML(), await status.innerHTML()], chrome);
      continue;
    }
    assert.equal(await note(control), '"Not available yet"');
    assert.equal(await control.getAttribute("aria-description"), "Not available yet");
    const described = [await toolbar.innerHTML(), await status.innerHTML()];
    await control.click({ force: true });
    assert.deepEqual([await toolbar.innerHTML(), await status.innerHTML()], described);
    await page.mouse.move(0, 0);
    await control.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await control.evaluate(node => document.activeElement === node), true);
    assert.equal(await note(control), '"Not available yet"');
    assert.equal(await control.getAttribute("aria-description"), "Not available yet");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await settle();
    await page.waitForTimeout(100);
    assert.deepEqual([requests.length, frames.length], count);
    assert.equal(page.url(), address);
    assert.deepEqual(await receipt(), before);
    assert.deepEqual([await toolbar.innerHTML(), await status.innerHTML()], described);
    await control.evaluate(node => node.blur());
    assert.equal(await control.getAttribute("aria-description"), null);
    assert.deepEqual([await toolbar.innerHTML(), await status.innerHTML()], chrome);
  }
}

async function assertPending(page, viewport, requests, frames, saved) {
  await page.waitForLoadState("networkidle");
  const count = [requests.length, frames.length];
  const args = { page, viewport };
  try {
    const projection = await setupPending(args);
    assert.ok(projection.changedId);
    assert.match(projection.status, /^Checked /u);
    await verifyPending(args);
    await assertChromeInert(page, requests, frames, saved, true);
    await verifyPending(args);
  } finally { await restorePending(args); }
  await assertSorting(page, viewport);
  assert.deepEqual([requests.length, frames.length], count, "pending projection, controls and restoration make no requests");
}

async function assertScript(page, url, frame, saved) {
  await page.waitForURL(url);
  await ready(page, frame);
  assert.equal(await page.locator("#next-sort-toolbar, #next-sort-status, " + body).count(), 0);
  assert.notEqual(await page.locator("#next-footer").evaluate(node => getComputedStyle(node).display), "none");
  assert.notEqual(await page.locator("#next-script-panel").evaluate(node => getComputedStyle(node).display), "none");
  assert.deepEqual(await page.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
}

export default {
  id: "z56-sorting",
  async afterLoad({ next }) {
    assert.equal(await next.locator(body).count(), 0, "the script page shows by default");
    assert.equal(await next.locator("#next-sort-toolbar, #next-sort-status").count(), 0);
    const sort = next.locator("#next-z11-row2 [data-otosort]");
    assert.equal(await sort.getAttribute("data-z11-unwired"), null);
    assert.equal(await sort.getAttribute("data-z56-sort"), "");
  },
  async afterAllViewports({ next, url, frame, requests, frames, saved, page, origin, projectId, browser, viewer, readSaved, evidence }) {
    try {
      for (const [viewport, size] of Object.entries(VIEWPORTS)) {
        await next.setViewportSize(size);
        await next.goto(url);
        await ready(next, frame);
        await next.locator("#next-z11-row2 [data-otosort]").focus();
        await next.keyboard.press("Enter");
        await next.waitForURL(/z56-state=sorting/u);
        await ready(next, frame);
        await assertNamedFocus(next, { locator: next.locator("#next-z11-row2 [data-oback]"), role: "button",
          name: "← Back to script", outline: true }, "Sorting entry");
        // #1856: r36 opens Sorting from the Library with Stash selected and showing.
        assert.equal(await next.locator("#next-z11-row2 [data-stash-btn]").getAttribute("aria-pressed"), "true");
        assert.match(await next.locator("#next-side-panel").innerText(), /^Stash\b/u);
        await assertSorting(next, viewport);
        await captureComposition(next, "sorting", viewport, evidence);
        const initialExcerpts = await next.locator(body).locator("[data-otext]").allTextContents();
        await assertCollapse(next);
        await next.waitForLoadState("networkidle");
        const beforeInert = [requests.length, frames.length];
        await assertSummary(next, viewport, evidence);
        await assertChromeInert(next, requests, frames, saved);
        assert.deepEqual([requests.length, frames.length], beforeInert, "inspection and inert controls make no requests");
        await assertPending(next, viewport, requests, frames, saved);
        const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
        await next.setViewportSize(VIEWPORTS[alternate]);
        await assertSorting(next, alternate);
        await assertPending(next, alternate, requests, frames, saved);
        // A resize with every section closed has no text column to measure.
        const list = next.locator(body);
        const excerpts = () => list.locator("[data-otext]").allTextContents();
        assert.ok(initialExcerpts.length > 0);
        const toggleAll = async () => {
          const buttons = list.locator("[data-ocollapse]");
          const count = await buttons.count();
          for (let i = 0; i < count; i++) await buttons.nth(i).click();
        };
        await toggleAll();
        assert.equal(await list.locator("[data-orow]").count(), 0);
        await next.setViewportSize(size);
        await list.locator(`[data-ohead][data-df-variant="${viewport}"]`).first().waitFor();
        assert.equal(await list.locator("[data-orow]").count(), 0);
        await toggleAll();
        await assertSorting(next, viewport);
        assert.deepEqual(await excerpts(), initialExcerpts);
        // #1982: Back never leaves the page, so a page guarded against leaving asks nothing.
        // (A cancelled full load releasing Back is z56-sort-bar.test.mjs.)
        const asked = [];
        const onDialog = dialog => { asked.push(dialog.type()); void dialog.accept(); };
        next.on("dialog", onDialog);
        await next.evaluate(() => {
          globalThis.guard = event => { event.preventDefault(); event.returnValue = ""; };
          globalThis.addEventListener("beforeunload", globalThis.guard);
        });
        await next.locator("#next-z11-row2 [data-oback]").click();
        await assertScript(next, url, frame, saved);
        await next.locator("#next-z11-row2 [data-otosort]").click();
        await next.waitForURL(/z56-state=sorting/u);
        await ready(next, frame);
        await assertSorting(next, viewport);
        await next.waitForFunction(() => !globalThis.sessionStorage.getItem("vera.next.sort-back-focus"));
        await next.evaluate(() => globalThis.removeEventListener("beforeunload", globalThis.guard));
        next.off("dialog", onDialog);
        assert.deepEqual(asked, []);
        // Explicit keyboard Back leaves Sorting, restores the footer and focus.
        await next.locator("#next-z11-row2 [data-oback]").focus();
        await next.keyboard.press("Enter");
        await assertScript(next, url, frame, saved);
        assert.equal(await next.evaluate(() => document.activeElement?.hasAttribute("data-otosort")), true);
        await next.locator("#next-z11-row2 [data-otosort]").click();
        await next.waitForURL(/z56-state=sorting/u);
        await ready(next, frame);
        // Browser Back independently returns to the script page.
        await next.goBack();
        await ready(next, frame);
        assert.equal(await next.locator(body).count(), 0);
        assert.notEqual(await next.locator("#next-script-panel").evaluate(node => getComputedStyle(node).display), "none");
        // Direct entry preserves the selected sidebar and ignores two rapid activations.
        const script = new globalThis.URL(url);
        script.searchParams.set("panel", "stash");
        const direct = new globalThis.URL(script);
        direct.searchParams.set("z56-state", "sorting");
        await next.goto(direct.href);
        await ready(next, frame);
        await assertSorting(next, viewport);
        await next.locator("#next-z11-row2 [data-oback]").evaluate(button => { button.click(); button.click(); });
        await assertScript(next, script.href, frame, saved);
        assert.equal(await next.evaluate(() => document.activeElement?.hasAttribute("data-otosort")), true);
      }
    } finally {
      await next.goto(url);
      await ready(next, frame);
    }
    // Mutating acceptance is isolated from the shared fidelity seed.
    await assertRealActions({ next, page, origin, saved, frame });
    await assertViewer({ browser, viewer, origin, projectId, saved, frame });
    await assertRowsBeforePictures({ next, origin, projectId, frame });
    await assertContentStress({ next, page, origin, projectId, saved, readSaved, evidence });
  },
  async denied({ denied }) {
    assert.equal(await denied.locator(body + ", #next-sort-toolbar, #next-sort-status, [data-otosort], [data-oback], [data-obody], [data-z56-detail]").count(), 0);
  },
  async deniedVariants({ denied, url, frame, assertDenied }) {
    const direct = new globalThis.URL(url);
    direct.searchParams.set("z56-state", "sorting");
    await denied.goto(direct.href);
    await denied.locator(frame + '[data-state="error"]').waitFor();
    await assertDenied(denied);
  },
};

// Use the enrolled synthetic fixture API, not intercepted responses or a
// product test switch. Every viewport gets its own project and receipt.
async function fixture(page, pathname, method = "GET", body) {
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

const rowOrder = document => document.activeDraft.blocks.filter(block =>
  ["narration", "direction", "visual_only"].includes(block.type)).map(block => block.id);
const rowSelector = id => `[data-orow="${id}"]`;
const waitOrder = (page, ids) => page.waitForFunction(expected => {
  const nodes = [...document.querySelectorAll("#next-sort-body [data-orow]")];
  return JSON.stringify(nodes.map(node => node.getAttribute("data-orow"))) === JSON.stringify(expected);
}, ids);
const waitEnabled = (page, marker) => page.locator('#next-sort-toolbar [' + marker + '][aria-disabled="false"]').waitFor();
const waitClean = page => page.locator('#next-sort-toolbar [data-oundo][aria-disabled="true"]').waitFor();

// Six same-section rows with valid, independent entity IDs; never assume the
// shared fidelity seed has enough consecutive rows for the anchor regression.
function appendAnchorRows(document) {
  const heading = { type: "section", id: randomUUID(), orderKey: "sorting-anchor-section", title: "Keyboard range fixture", version: 1 };
  const rows = Array.from({ length: 6 }, (_, i) => {
    const text = "Range row " + (i + 1);
    return { type: "narration", id: randomUUID(), orderKey: "sorting-anchor-" + i, text, version: 1,
      tokens: [...text.matchAll(/\S+/gu)].map(match => ({ id: randomUUID(), value: match[0],
        startOffset: match.index, endOffset: match.index + match[0].length })),
      primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
        id: randomUUID(), version: 1, kind: "content", relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
        playoutPolicy: "match_structural_interval",
      }] }, overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [] };
  });
  document.activeDraft.blocks.push(heading, ...rows);
  return rows.map(row => row.id);
}

async function assertRealActions({ next, page, origin, saved, frame }) {
  for (const [viewport, size] of Object.entries(VIEWPORTS)) {
    const copyId = randomUUID();
    const copy = JSON.parse(JSON.stringify(saved.document).replaceAll(saved.document.projectId, copyId));
    copy.id = randomUUID();
    const anchorRows = appendAnchorRows(copy);
    const path = "/authoring/projects/" + copyId;
    await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
      clientRequestId: randomUUID(), document: copy });
    const original = await fixture(page, path + "/document");
    const expected = rowOrder(original.document);
    const groups = [];
    for (const block of original.document.activeDraft.blocks) {
      if (block.type === "section") groups.push({ id: block.id, rows: [] });
      else if (groups.length && expected.includes(block.id)) groups.at(-1).rows.push(block.id);
    }
    const source = groups.find(section => section.rows.length >= 2);
    const destination = groups.find(section => section !== source && section.rows.length > 0);
    assert.ok(source && destination, "seed contains a contiguous run and a different destination");
    const moved = source.rows.slice(0, 2);
    const before = destination.rows[0];
    const projected = expected.filter(id => !moved.includes(id));
    projected.splice(projected.indexOf(before), 0, ...moved);
    const script = origin + "/next/?project=" + copyId;
    const trialPage = await next.context().newPage();
    const traffic = recordNextRequests(trialPage, origin);
    const actions = [];
    trialPage.on("request", request => {
      if (request.url() === origin + path + "/sorting-trial" && request.method() === "POST")
        actions.push(request.postDataJSON().action);
    });
    const writes = () => traffic.requests.filter(request => request.method === "PUT");
    const unchanged = async () => {
      assert.deepEqual(await fixture(page, path + "/document"), original);
      assert.deepEqual(await trialPage.evaluate(async () => (await import("/next/app.js")).currentProject().head), original);
      assert.equal(writes().length, 0);
    };
    try {
      await trialPage.setViewportSize(size);
      await trialPage.goto(script + "&z56-state=sorting");
      await ready(trialPage, frame);
      await waitOrder(trialPage, expected);
      const list = trialPage.locator(body);
      const selectedIds = () => list.locator("[data-orow]").evaluateAll(rows => rows
        .filter(row => row.querySelector("[data-ogutter]")?.getAttribute("aria-pressed") === "true")
        .map(row => row.getAttribute("data-orow")));
      const focusedId = () => trialPage.evaluate(() => document.activeElement?.getAttribute("data-orow"));
      await list.locator(rowSelector(anchorRows[1])).focus();
      await trialPage.keyboard.press("Space");
      assert.deepEqual(await selectedIds(), [anchorRows[1]]);
      for (let i = 0; i < 3; i++) await trialPage.keyboard.press("ArrowDown");
      assert.equal(await focusedId(), anchorRows[4]);
      assert.deepEqual(await selectedIds(), [anchorRows[1]]);
      await trialPage.keyboard.press("Shift+ArrowDown");
      assert.deepEqual(await selectedIds(), anchorRows.slice(4));
      assert.equal(await focusedId(), anchorRows[5]);
      assert.match(await trialPage.locator("[data-oseltext]").innerText(), /2 rows selected/u);
      await trialPage.keyboard.press("Shift+ArrowUp");
      assert.deepEqual(await selectedIds(), [anchorRows[4]]);
      await trialPage.keyboard.press("Escape");
      assert.deepEqual(await selectedIds(), []);
      // Plain arrows followed by a real text click must not leave an old
      // range origin behind, even when there was no selected run.
      await list.locator(rowSelector(anchorRows[1])).focus();
      await trialPage.keyboard.press("ArrowDown");
      assert.equal(await focusedId(), anchorRows[2]);
      await list.locator(rowSelector(anchorRows[4])).locator("[data-otext]").click();
      assert.equal(await focusedId(), anchorRows[4]);
      assert.equal(await list.locator(rowSelector(anchorRows[4])).getAttribute("aria-expanded"), "true");
      await trialPage.keyboard.press("Shift+ArrowDown");
      assert.deepEqual(await selectedIds(), anchorRows.slice(4));
      await trialPage.keyboard.press("Shift+ArrowUp");
      assert.deepEqual(await selectedIds(), [anchorRows[4]]);
      await trialPage.keyboard.press("Escape");
      assert.deepEqual(await selectedIds(), [anchorRows[4]], "Escape closes expansion before clearing selection");
      assert.equal(await list.locator("[data-z56-detail]").count(), 0);
      await trialPage.keyboard.press("Escape");
      assert.deepEqual(await selectedIds(), []);
      assert.deepEqual(actions, [], "keyboard selection and inspection never preview or save");
      await unchanged();

      const first = list.locator(rowSelector(moved[0]));
      const second = list.locator(rowSelector(moved[1]));
      await first.focus();
      await trialPage.keyboard.press("Space");
      assert.equal(await first.locator("[data-ogutter]").getAttribute("aria-pressed"), "true");
      await trialPage.keyboard.press("Shift+ArrowDown");
      assert.equal(await second.locator("[data-ogutter]").getAttribute("aria-pressed"), "true");
      assert.match(await trialPage.locator("[data-oseltext]").innerText(), /2 rows selected/u);
      await waitEnabled(trialPage, "data-omoveto");
      await first.locator("[data-ohandle]").dragTo(list.locator(rowSelector(before)), { targetPosition: { x: 8, y: 2 } });
      await waitOrder(trialPage, projected);
      await waitEnabled(trialPage, "data-oundo");
      await unchanged();
      assert.equal(actions.at(-1), "preview");
      // Selection and trial order survive the actual compact shell rebuild.
      const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
      await trialPage.setViewportSize(VIEWPORTS[alternate]);
      await trialPage.locator('#next-sort-toolbar[data-df-variant="' + alternate + '"]').waitFor();
      await waitOrder(trialPage, projected);
      assert.equal(await first.locator("[data-ogutter]").getAttribute("aria-pressed"), "true");
      await trialPage.setViewportSize(size);
      await trialPage.locator('#next-sort-toolbar[data-df-variant="' + viewport + '"]').waitFor();
      await first.focus();
      await trialPage.keyboard.press("Control+z");
      await waitOrder(trialPage, expected);
      await waitClean(trialPage);
      await unchanged();

      const move = async () => {
        await waitEnabled(trialPage, "data-omoveto");
        const trigger = trialPage.locator("[data-omoveto]");
        const dialog = trialPage.getByRole("dialog", { name: "Move to…", exact: true });
        const actionCount = actions.length;
        await trigger.focus();
        await trialPage.keyboard.press("Enter");
        await dialog.waitFor();
        const cancel = dialog.locator("[data-z56-cancel]");
        await cancel.focus();
        await trialPage.keyboard.press("Shift+Tab");
        assert.equal(await dialog.locator("[data-z56-destination]").last().evaluate(el => el === document.activeElement), true);
        await trialPage.keyboard.press("Tab");
        await assertNamedFocus(trialPage, { locator: cancel, role: "button", name: "Cancel" }, "Sorting destination cancel");
        await trialPage.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
        assert.equal(actions.length, actionCount, "keyboard cancel does not preview");
        await unchanged();
        await trigger.focus();
        await trialPage.keyboard.press("Space");
        await dialog.waitFor();
        const choice = trialPage.locator(`[data-z56-destination][data-section-id="${destination.id}"][data-before-row-id="${before}"]`);
        await choice.focus();
        await trialPage.keyboard.press("Enter");
        await waitOrder(trialPage, projected);
        await waitEnabled(trialPage, "data-oundo");
        await unchanged();
      };
      const inspectPending = async () => {
        const count = actions.length;
        const selection = await selectedIds();
        await first.locator("[data-obody]").click();
        assert.equal(await first.getAttribute("aria-expanded"), "true");
        assert.equal(await list.locator(`[data-z56-detail="${moved[0]}"]`).count(), 1);
        assert.deepEqual(await selectedIds(), selection);
        await waitOrder(trialPage, projected);
        await unchanged();
        assert.equal(actions.length, count, "inspection never previews or saves a pending move");
      };
      await move();
      await inspectPending();
      const back = trialPage.locator("[data-oback]");
      await back.focus();
      await trialPage.keyboard.press("Enter");
      const exit = trialPage.getByRole("dialog", { name: "Sorting changes", exact: true });
      await exit.waitFor();
      await assertNamedFocus(trialPage, { locator: exit.locator("[data-oreturn]"), role: "button",
        name: "Return to sorting" }, "Sorting pending exit");
      await trialPage.keyboard.press("Escape");
      await exit.waitFor({ state: "detached" });
      assert.equal(await back.evaluate(el => el === document.activeElement), true);
      await waitOrder(trialPage, projected);
      await unchanged();
      // Explicit discard restores baseline without a PUT, then returns to script.
      await trialPage.locator("[data-oback]").click();
      const confirmation = trialPage.waitForEvent("dialog").then(dialog => dialog.accept());
      await Promise.all([confirmation, trialPage.locator("[data-odiscardall]").click()]);
      await assertScript(trialPage, script, frame, original);
      assert.equal(actions.at(-1), "discard");
      assert.equal(writes().length, 0);
      await trialPage.locator("[data-otosort]").click();
      await ready(trialPage, frame);
      await waitOrder(trialPage, expected);
      await first.locator("[data-ogutter]").click();
      await second.locator("[data-ogutter]").click();
      await move();
      await inspectPending();
      await trialPage.locator("[data-oback]").click();
      await trialPage.locator("[data-oaccept]").click();
      await trialPage.waitForURL(script);
      await ready(trialPage, frame);
      assert.equal(actions.at(-1), "accept");
      assert.equal(writes().length, 1);
      assert.equal(writes()[0].url, origin + path + "/document");
      const committed = await fixture(page, path + "/document");
      assert.equal(committed.revision, original.revision + 1);
      assert.notEqual(committed.digest, original.digest);
      assert.deepEqual(rowOrder(committed.document), projected);
      await assertScript(trialPage, script, frame, committed);
      await trialPage.reload();
      await assertScript(trialPage, script, frame, committed);

      // Another authorized synthetic writer advances the exact saved head
      // after the modal is already open. The actual replay must refuse, with
      // the reason and safe choices remaining on that same native dialog.
      await trialPage.locator("[data-otosort]").click();
      await ready(trialPage, frame);
      await waitOrder(trialPage, projected);
      const staleRows = anchorRows.slice(0, 2);
      await list.locator(rowSelector(staleRows[0])).focus();
      await trialPage.keyboard.press("Space");
      await trialPage.keyboard.press("Shift+ArrowDown");
      await waitEnabled(trialPage, "data-omoveto");
      await trialPage.locator("[data-omoveto]").click();
      await trialPage.locator(`[data-z56-destination][data-section-id="${destination.id}"][data-before-row-id="${before}"]`).click();
      const staleProjection = projected.filter(id => !staleRows.includes(id));
      staleProjection.splice(staleProjection.indexOf(before), 0, ...staleRows);
      await waitOrder(trialPage, staleProjection);
      await waitEnabled(trialPage, "data-oundo");
      await trialPage.locator("[data-oback]").click();
      const modal = trialPage.locator("[data-z56-dialog]");
      await modal.waitFor();
      const opened = await modal.elementHandle();
      const changed = { ...committed.document, title: "Synthetic second writer advanced the head" };
      await fixture(page, path + "/document", "PUT", {
        expectedRevision: committed.revision, clientMutationId: randomUUID(), document: changed,
      });
      const newer = await fixture(page, path + "/document");
      assert.equal(newer.revision, committed.revision + 1);
      assert.equal(newer.document.title, changed.title);
      const beforeWrites = writes().length;
      const refusal = trialPage.waitForResponse(response => response.url() === origin + path + "/sorting-trial" &&
        response.request().method() === "POST" && response.request().postDataJSON().action === "accept");
      await modal.locator("[data-oaccept]").click();
      const response = await refusal;
      assert.equal(response.status(), 409);
      const reason = (await response.json()).diagnostics[0].message;
      assert.equal(reason, "The saved script changed. Discard this trial and reload before sorting again.");
      await trialPage.waitForFunction(text =>
        document.querySelector("[data-z56-dialog] [role=status]")?.textContent === text, reason);
      assert.equal(await modal.evaluate((node, previous) => node === previous && node.open, opened), true);
      assert.equal(await modal.locator("[data-oaccept]").count(), 0);
      assert.equal(await modal.locator("[data-odiscardall]").innerText(), "Abandon and reload");
      assert.equal(await modal.locator("[data-odiscardall]").isEnabled(), true);
      assert.equal(await modal.locator("[data-oreturn]").isEnabled(), true);
      assert.equal(await trialPage.evaluate(() => document.activeElement?.hasAttribute("data-oreturn")), true);
      assert.match(trialPage.url(), /z56-state=sorting/u);
      await waitOrder(trialPage, staleProjection);
      assert.equal(writes().length, beforeWrites, "refused replay never reaches PUT");
      assert.deepEqual(await fixture(page, path + "/document"), newer);
      await opened.dispose();
      const abandon = trialPage.waitForEvent("dialog").then(dialog => dialog.accept());
      await Promise.all([abandon, modal.locator("[data-odiscardall]").click()]);
      await assertScript(trialPage, script, frame, newer);
      assert.equal(writes().length, beforeWrites);
    } finally {
      await trialPage.close({ runBeforeUnload: false });
    }
  }
}

async function assertViewer({ browser, viewer, origin, projectId, saved, frame }) {
  await withViewerSession(browser, { viewer, origin, projectId, saved }, async session => {
    const page = await session.context.newPage();
    const traffic = recordNextRequests(page, session.origin);
    try {
      for (const size of Object.values(VIEWPORTS)) {
        const requestStart = traffic.requests.length;
        await page.setViewportSize(size);
        await page.goto(session.origin + "/next/?project=" + projectId + "&z56-state=sorting");
        await ready(page, frame);
        assert.equal(await page.locator(body + ", #next-sort-toolbar, #next-sort-status, [data-otosort], [data-oback], [data-obody], [data-z56-detail]").count(), 0);
        assert.deepEqual(await page.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
        assert.ok(traffic.requests.slice(requestStart).every(request => request.method === "GET"));
        // Direct authenticated requests with a real legal move are refused too;
        // hiding the control alone is not permission enforcement.
        const statuses = await page.evaluate(async ({ projectId, revision, digest }) => {
          const { readProjectSession } = await import("/next/read-project.js");
          const { sortingView } = await import("/next/z56-sort-model.js");
          const { moveRowGaps, moveRowsCommand } = await import("/next/z56-sort-actions.js");
          const { savedProject } = await readProjectSession(projectId, "", globalThis.fetch,
            { includePictureHeaders: true, includeHeaderContext: true });
          if (savedProject.headerContext.role !== "viewer") throw Error("Expected verified Viewer");
          const sections = sortingView(savedProject.head.document).sections;
          const source = sections.find(section => section.rows.length > 0);
          const ids = [source.rows[0].id];
          const gap = moveRowGaps(sections, ids).find(item => item.sectionId !== source.id);
          const command = moveRowsCommand(sections, ids, gap);
          if (!command) throw Error("Viewer test needs a legal cross-section move");
          const path = "/authoring/projects/" + projectId;
          const send = async (suffix, method, body) => (await globalThis.fetch(path + suffix, {
            method, credentials: "same-origin", headers: { ...savedProject.pictureHeaders, "Content-Type": "application/json" },
            body: JSON.stringify(body),
          })).status;
          const statuses = [];
          for (const action of ["preview", "accept", "discard"]) {
            statuses.push(await send("/sorting-trial", "POST", { expectedRevision: revision, expectedDigest: digest,
              operations: [{ kind: "command", command }], action, ...(action === "accept" ? { outcome: "all" } : {}) }));
          }
          const proposed = globalThis.structuredClone(savedProject.head.document);
          proposed.activeDraft.blocks = proposed.activeDraft.blocks.filter(block => block.id !== ids[0]);
          const moved = savedProject.head.document.activeDraft.blocks.find(block => block.id === ids[0]);
          const index = gap.beforeRowId ? proposed.activeDraft.blocks.findIndex(block => block.id === gap.beforeRowId) :
            proposed.activeDraft.blocks.findIndex(block => block.id === (gap.afterRowId ?? gap.sectionId)) + 1;
          proposed.activeDraft.blocks.splice(index, 0, moved);
          statuses.push(await send("/document", "PUT", { expectedRevision: revision,
            clientMutationId: globalThis.crypto.randomUUID(), document: proposed }));
          return statuses;
        }, { projectId, revision: saved.revision, digest: saved.digest });
        assert.deepEqual(statuses, [403, 403, 403, 403]);
        assert.equal(traffic.requests.slice(requestStart).filter(request => request.method !== "GET").length, 4);
        await page.reload();
        await ready(page, frame);
        assert.deepEqual(await page.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
      }
    } finally { await page.close(); }
  });
}

// #1856: slow thumbnails must not hold back the list. Rows show at once, and a late
// picture fills its own tile without rebuilding the list under the writer.
async function assertRowsBeforePictures({ next, origin, projectId, frame }) {
  const late = await next.context().newPage();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const pattern = "**/authoring/research-media";
  const hold = async route => { await held; await route.continue(); };
  try {
    await late.route(pattern, hold);
    await late.goto(origin + "/next/?project=" + projectId + "&z56-state=sorting");
    const rows = late.locator(body + " [data-orow]");
    await rows.first().waitFor({ timeout: 30_000 });
    assert.notEqual(await late.locator(frame).getAttribute("data-state"), "ready", "pictures are still pending");
    assert.equal(await late.locator(body + ' [data-otile="picture"]').count(), 0);
    const count = await rows.count(), first = await rows.first().elementHandle();
    release();
    await ready(late, frame);
    assert.ok(await late.locator(body + ' [data-otile="picture"]').count() > 0, "late pictures fill their tiles");
    assert.equal(await rows.count(), count);
    assert.equal(await first.evaluate(node => node.isConnected), true, "the list was not rebuilt");
  } finally {
    release();
    await late.close({ runBeforeUnload: false });
  }
}
