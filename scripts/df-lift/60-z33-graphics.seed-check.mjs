/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { seedId } from "../seed-design-script.mjs";
import { URL } from "node:url";
import { assertReceipt, holdCommentRefresh, measureReference, recordNextRequests, withViewerSession } from "./measure-seed.mjs";
import { formatMeasurement, withMeasurementState } from "./measure-region.mjs";
import { isZ33GraphicViewer, stateHook } from "./z33-graphics.measure-state.mjs";

const selector = "[data-z33-card]";
const prefix = "s03.dfz-z33-graphic.";

// Independent oracle: the real fixture contains a single c3 overlay beside
// its primary still. Check the saved receipt, not the renderer's projection.
function expectedGraphic(saved, report) {
  const row = saved.document.activeDraft.blocks.find(block => block.id === report.allRows.c3);
  assert.equal(row.id, seedId("row", "c3"));
  assert.equal(row.type, "narration");
  const graphics = saved.document.activeDraft.blocks.flatMap(block => [
    ...(block.primaryVisualSequence?.slots ?? []).map(slot => slot.payload),
    ...(block.overlayEvents ?? []).map(event => event.payload),
    ...(block.unattachedVisuals ?? []).map(item => item.payload),
    ...(block.additionalVisuals ?? []).map(item => item.payload), block.payload,
  ].filter(payload => payload?.kind === "visual" && payload.pictureKind === "graphic"));
  assert.equal(graphics.length, 1, "Harbor Lights has exactly one saved graphic");
  const event = row.overlayEvents.find(item => item.id === seedId("lower-third", "c3", "c3ov"));
  assert.ok(event?.lowerThird, "actual pinned lower-third overlay exists");
  assert.equal(event.payload.payloadId, seedId("payload", "c3", "c3ov"));
  assert.deepEqual(event.payload, graphics[0]);
  assert.equal(event.payload.source.kind, "graphic_revision");
  assert.ok(event.payload.source.graphicId && event.payload.source.revisionId);
  assert.ok(event.lowerThird.templateRevision);
  assert.ok(row.primaryVisualSequence.slots.some(slot => slot.kind === "content" &&
    slot.payload?.kind === "visual" && slot.payload.pictureKind !== "graphic"),
  "underlying primary visual remains distinct from the overlay");
  // With automatic lines, the card displays the saved country and year.
  const title = event.payload.displayName?.trim() ? event.payload.displayName : "Lower third · Switzerland 2024";
  return { row: row.id, id: event.id, payload: event.payload.payloadId,
    graphic: event.payload.source.graphicId, revision: event.payload.source.revisionId,
    templateRevision: event.lowerThird.templateRevision, title };
}

async function assertGraphic(next, expected, viewport, state) {
  const cards = next.locator(selector);
  assert.equal(await cards.count(), 1);
  const actual = await cards.evaluateAll(elements => elements.map(el => {
    const right = el.parentElement;
    const row = right.parentElement;
    const rect = el.getBoundingClientRect();
    return {
      id: el.getAttribute("data-z33-card"), slot: el.getAttribute("data-slot"),
      payload: el.getAttribute("data-z33-payload"), graphic: el.getAttribute("data-z33-graphic"),
      revision: el.getAttribute("data-z33-revision"),
      templateRevision: el.getAttribute("data-z33-template-revision"),
      kind: el.getAttribute("data-z33-kind"), row: row.getAttribute("data-z20-block"),
      right: right.getAttribute("data-rowid"), mount: right.getAttribute("data-z20-mount"),
      strip: right.querySelector(":scope > [data-rowstrip]")?.getAttribute("data-rowstrip"),
      strips: right.querySelectorAll(":scope > [data-rowstrip]").length,
      left: row.querySelector(':scope > [data-z20-mount="left"]')?.getAttribute("data-leftcell"),
      template: el.getAttribute("data-df-lift"), variant: el.getAttribute("data-df-variant"),
      title: el.querySelector('[role="img"]')?.getAttribute("aria-label"),
      text: el.textContent, label: el.getAttribute("aria-label"),
      role: el.getAttribute("role"), tabIndex: el.tabIndex,
      editDescendants: [...el.querySelectorAll("*")].filter(node =>
        node.matches("button,input,select,textarea,a[href],area[href],summary,[tabindex],[role=button],[role=link],[role=menuitem],[data-vmore],[data-reselect]") ||
        node.isContentEditable || node.tabIndex >= 0).length,
      menu: [...el.querySelectorAll("[data-vmore]")].map(button => button.getAttribute("data-vmore")),
      editable: el.isContentEditable || !!el.querySelector("input, textarea, select, [contenteditable]"),
      displayed: getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility === "visible",
      width: rect.width, height: rect.height,
    };
  }));
  const card = actual[0];
  for (const key of ["id", "payload", "graphic", "revision", "templateRevision", "row", "title"]) {
    assert.equal(card[key], expected[key], key);
  }
  assert.equal(card.slot, expected.id);
  assert.equal(card.kind, "overlay");
  assert.equal(card.right, expected.row);
  assert.equal(card.left, expected.row);
  assert.equal(card.mount, "right");
  assert.equal(card.strip, expected.row);
  assert.equal(card.strips, 1);
  assert.equal(card.variant, viewport);
  assert.equal(card.template, state.template);
  assert.ok(card.label.includes(", Graphic, " + expected.title + ". Transparent Graphic layer.") && card.label.endsWith(" — activate for details."));
  assert.ok(card.text.includes(expected.title) && card.text.includes("Graphic"));
  assert.deepEqual(card.menu, state.name === "default" ? [expected.id] : []);
  assert.equal(card.editable, false);
  assert.equal(card.role, "button");
  assert.equal(card.tabIndex, 0);
  if (state.name === "role-viewer") assert.equal(card.editDescendants, 0);
  assert.ok(card.displayed && card.width > 0 && card.height > 0);
  assert.ok(await cards.isVisible());
  assert.equal(await next.locator('[data-z20-mount="left"] ' + selector).count(), 0);
}

// The default is the local producer seed; Viewer uses a separate real account.
const defaultState = { name: "default", template: "z33-graphic-default" };
const viewerState = { name: "role-viewer", template: "z33-graphic-viewer" };
const note = locator => locator.evaluate(el => {
  const after = getComputedStyle(el, "::after");
  return after.display === "none" || after.content === "none" ? null : after.content;
});

// The local Producer seed has no signed-in comment capability. Its transparent
// graphic can be deleted, but cannot be converted, trimmed, stashed or commented on.
// Opening and dismissing the real menu must not activate the lower-third editor
// or change even the unsaved writer state/Undo history.
async function assertMenuRoundTrip(next, menu, activate, keyboard = false) {
  const popup = next.locator("[data-menu-pop]");
  const fields = next.locator("[data-z72-panel]");
  const writer = () => next.evaluate(async () => {
    const { document, undo, revision, save } = (await import("/next/app.js")).currentEdits();
    return { document, undo, revision, save };
  });
  const before = await writer();
  assert.equal(before.save, "saved");
  assert.equal(await popup.count(), 0);
  assert.equal(await fields.count(), 0);
  assert.equal(await menu.getAttribute("data-z33-unwired"), null);
  assert.equal(await menu.getAttribute("aria-haspopup"), "menu");
  assert.equal(await menu.getAttribute("aria-label"), "Visual actions: Delete");
  assert.equal(await menu.getAttribute("aria-expanded"), "false");
  await activate();
  assert.equal(await popup.count(), 1);
  assert.equal(await popup.getAttribute("aria-label"), "Graphic actions");
  assert.equal(await menu.getAttribute("aria-expanded"), "true");
  const items = popup.locator("[role=menuitem]");
  assert.deepEqual(await items.allInnerTexts(), ["Delete"]);
  assert.equal(await items.getAttribute("data-z51-action"), "delete");
  assert.equal(await items.getAttribute("aria-disabled"), null);
  assert.equal(await items.getAttribute("data-z51-unwired"), null);
  if (keyboard) assert.equal(await items.evaluate(el => el === document.activeElement), true);
  assert.equal(await fields.count(), 0);
  assert.deepEqual(await writer(), before);
  await next.keyboard.press("Escape");
  assert.equal(await popup.count(), 0);
  assert.equal(await menu.getAttribute("aria-expanded"), "false");
  assert.equal(await menu.evaluate(el => el === document.activeElement), true);
  assert.equal(await fields.count(), 0);
  assert.deepEqual(await writer(), before);
}

// The manifest's own app setup must reach the design's state on the real page: the whole
// card on screen, with no unavailable note or open panel (either would be drawn over the capture).
async function assertCaptureState(page, region, viewport) {
  const { runStep } = await import("../visual-fidelity-capture.mjs");
  for (const step of region.app.setup) assert.equal(await runStep(page, step, "app", viewport), "done");
  const state = await page.locator(region.app.selector).evaluate(el => {
    const box = el.getBoundingClientRect();
    const pane = document.querySelector("#next-page-scroller").getBoundingClientRect();
    return {
      whole: box.top >= pane.top && box.bottom <= pane.bottom,
      panels: document.querySelectorAll('[data-f="float"]').length,
      notes: [...document.querySelectorAll("#z20-script *")].filter(node => {
        const after = getComputedStyle(node, "::after");
        return (after.content === '"Not available yet"' || node.hasAttribute("data-z33-note")) && after.display !== "none";
      }).length,
    };
  });
  assert.deepEqual(state, { whole: true, panels: 0, notes: 0 }, region.id + " capture state");
}

async function writeMeasurement(evidence, region, viewport, measurement) {
  await writeFile(path.join(evidence, region.id + "-" + viewport + ".json"), JSON.stringify(measurement, null, 2) + "\n");
  console.log(formatMeasurement(measurement));
}

async function viewerEvidence({ browser, viewer, origin, projectId, saved, readSaved,
  viewport, size, server, inputs, staged, evidence }, { expected, regions }) {
  const region = regions.find(isZ33GraphicViewer);
  assert.ok(region, "exact standalone Z33 Viewer region");
  await withViewerSession(browser, { viewer, origin, projectId, saved }, async session => {
    const plan = stateHook.plan(region, { role: session.role });
    assert.ok(plan, "actual Viewer session has an enrolled measurement plan");
    const page = await session.context.newPage();
    await holdCommentRefresh(page);
    const traffic = recordNextRequests(page, session.origin);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    let navigations = 0;
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations++; });
    const card = page.locator(region.app.selector);
    const verify = async (vp = viewport) => {
      const receipt = await assertReceipt(page, projectId, saved);
      assert.equal(receipt.headerContext?.mode, "account");
      assert.equal(receipt.headerContext?.role, "viewer");
      await page.evaluate(() => document.fonts.ready);
      await traffic.settled();
      await assertGraphic(page, expected, vp, viewerState);
      await plan.verify({ page, viewport: vp });
      assert.ok(traffic.requests.every(req => req.method === "GET" && new URL(req.url).origin === session.origin),
        "Viewer loads only same-origin GETs and classified read-only frames");
      assert.deepEqual(errors, []);
      assert.deepEqual(await readSaved(), saved, "Viewer preserves the producer's full saved receipt");
    };
    const snapshot = async () => ({
      url: page.url(), navigations, requests: traffic.requests.length, frames: traffic.frames.length,
      menus: await page.locator("[data-menu-pop], [data-addmenu]").count(),
    });
    try {
      await page.setViewportSize(size);
      await page.goto(session.origin + "/next/?project=" + projectId);
      await verify();
      await page.reload();
      await verify();
      const handle = await card.elementHandle();
      const beforeResize = await snapshot();
      try {
        const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
        for (const vp of [alternate, viewport]) {
          const [width, height] = vp.split("x").map(Number);
          await page.setViewportSize({ width, height });
          await page.locator(region.app.selector + '[data-df-variant="' + vp + '"]').waitFor();
          assert.ok(await handle.evaluate(el => el.isConnected));
          await verify(vp);
          assert.deepEqual(await snapshot(), beforeResize, "Viewer resize retains the node and makes no requests");
        }
      } finally { await handle.dispose(); }
      await card.scrollIntoViewIfNeeded();
      await traffic.settled();
      const before = await snapshot();
      assert.equal(before.menus, 0);
      assert.equal(await note(card), null);
      await card.hover();
      assert.equal(await note(card), '"You can view this graphic but not edit it."');
      await verify();
      assert.deepEqual(await snapshot(), before, "Viewer hover is inert");
      await card.click();
      await verify();
      assert.deepEqual(await snapshot(), before, "Viewer pointer activation is inert");
      await card.focus();
      assert.equal(await card.evaluate(el => el === document.activeElement), true);
      for (const key of ["Enter", "Space"]) {
        await page.keyboard.press(key);
        await verify();
        assert.deepEqual(await snapshot(), before, "Viewer keyboard activation is inert");
      }
      await page.evaluate(() => document.activeElement?.blur());
      await page.mouse.move(0, 0);
      await verify();
      assert.equal(await note(card), null);
      assert.deepEqual(await snapshot(), before, "Viewer interactions leave traffic and menus unchanged");
      await page.reload();
      await verify();
      await assertCaptureState(page, region, viewport);
      const measurement = await withMeasurementState(plan, { page, viewport }, () =>
        measureReference({ browser, server, inputs, staged, page, region, viewport, fixture: plan.label }));
      await verify();
      await writeMeasurement(evidence, region, viewport, measurement);
    } finally { await page.close(); }
  });
  assert.deepEqual(await readSaved(), saved, "Viewer evidence leaves the base seed unchanged");
}

export default {
  id: "z33-graphics",
  setup({ saved, report, inputs }) {
    const expected = expectedGraphic(saved, report);
    const regions = [defaultState, viewerState].map(state => {
      const region = inputs.regions.regions.find(item => item.id === prefix + state.name);
      assert.ok(region && region.status === "pending");
      assert.ok(region.app.selector.includes(expected.row) && region.app.selector.includes(expected.id));
      assert.deepEqual(region.viewports, ["1280x800", "1024x768"]);
      return region;
    });
    return { expected, regions };
  },
  async afterLoad({ next, viewport, saved }, { expected }) {
    await assertGraphic(next, expected, viewport, defaultState);
    // Writers open the lower third's fields from its card (#1176). Its ⋯ now
    // opens the independent graphic-actions menu (#2428).
    const shown = locator => locator.evaluate(el => getComputedStyle(el).opacity);
    const card = next.locator(selector);
    const menu = card.locator("[data-vmore]");
    assert.equal(await note(card), null);
    assert.equal(await note(menu), null);
    assert.equal(await shown(menu), "0");
    await card.hover();
    assert.equal(await note(card), null);
    assert.equal(await shown(menu), "1");
    await menu.hover();
    assert.equal(await note(menu), null);
    assert.equal(await menu.getAttribute("data-z33-unwired"), null);
    assert.equal(await note(card), null);
    await next.mouse.move(0, 0);
    assert.equal(await note(menu), null);
    assert.equal(await shown(menu), "0");
    // r36's hoverRow: focusing another card in the row shows this card's ⋯ (the capture state).
    await card.evaluate(el => el.parentElement.querySelector('[data-next-card-order="0"]').focus());
    assert.equal(await shown(menu), "1");
    assert.equal(await note(next.locator('[data-z20-block="' + expected.row + '"] [data-next-card-order="0"]')), '"Not available yet"',
      "the still keeps its own explanation while focused without a mouse");
    assert.equal(await note(card), null);
    // Real Tabs from the still, past any control of its own, reach this card.
    for (let step = 0; step < 6 && !await card.evaluate(el => el === document.activeElement); step++) {
      await next.keyboard.press("Tab");
    }
    assert.equal(await card.evaluate(el => el === document.activeElement), true);
    assert.equal(await note(card), null);
    for (const key of ["Enter", " "]) {
      await next.keyboard.press(key);
      await next.locator("[data-z72-panel]").waitFor();
      await next.keyboard.press("Escape");
      assert.equal(await next.locator("[data-z72-panel]").count(), 0);
      assert.equal(await card.evaluate(el => el === document.activeElement), true, "closing the fields returns to the card");
    }
    await next.keyboard.press("Tab");
    assert.equal(await menu.evaluate(el => el === document.activeElement), true);
    assert.equal(await note(menu), null);
    assert.equal(await menu.getAttribute("data-z33-unwired"), null);
    for (const key of ["Enter", "Space"]) {
      await assertMenuRoundTrip(next, menu, () => next.keyboard.press(key), true);
    }
    await next.evaluate(() => document.activeElement?.blur());
    await assertGraphic(next, expected, viewport, defaultState);
    assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
  },
  async beforeResize({ next }) {
    return next.locator(selector).elementHandle();
  },
  async resized({ next, viewport }, { expected }, handle) {
    await next.locator(selector + '[data-df-variant="' + viewport + '"]').waitFor();
    assert.ok(await handle.evaluate(el => el.isConnected && el.hasAttribute("data-z33-card")));
    await assertGraphic(next, expected, viewport, defaultState);
  },
  async afterResize(_context, _state, handle) {
    await handle.dispose();
  },
  async perViewportStates(ctx, state) {
    const { next, saved, requests, url, frame, viewport, origin, browser, server,
      inputs, staged, evidence, projectId, readSaved } = ctx;
    const { expected, regions } = state;
    const region = regions.find(item => item.id === prefix + "default");
    const plan = stateHook.plan(region);
    assert.ok(plan, "default has an enrolled measurement plan");
    requests.length = 0;
    for (const reload of [false, true]) {
      if (reload) await next.reload();
      else await next.goto(url);
      await assertReceipt(next, projectId, saved);
      await next.evaluate(() => document.fonts.ready);
      await assertGraphic(next, expected, viewport, defaultState);
    }
    const handle = await next.locator(selector).elementHandle();
    const beforeResize = requests.length;
    try {
      const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
      for (const vp of [alternate, viewport]) {
        const [width, height] = vp.split("x").map(Number);
        await next.setViewportSize({ width, height });
        await next.locator(selector + '[data-df-variant="' + vp + '"]').waitFor();
        assert.ok(await handle.evaluate(el => el.isConnected));
        await assertGraphic(next, expected, vp, defaultState);
      }
      assert.equal(requests.length, beforeResize);
    } finally { await handle.dispose(); }
    const beforeClick = requests.length;
    const menu = next.locator(selector + " [data-vmore]");
    // Native pointer activation opens the same menu without saving anything.
    await assertMenuRoundTrip(next, menu, () => menu.click());
    assert.equal(requests.length, beforeClick);
    assert.equal(next.url(), url);
    await assertGraphic(next, expected, viewport, defaultState);
    await assertReceipt(next, projectId, saved);
    assert.deepEqual(await readSaved(), saved);
    assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
    // Fresh reload and the shared Z33 plan replay the manifest focus before capture.
    await next.reload();
    await assertReceipt(next, projectId, saved);
    await assertCaptureState(next, region, viewport);
    const measurement = await withMeasurementState(plan, { page: next, viewport }, () =>
      measureReference({ browser, server, inputs, staged, page: next, region, viewport, fixture: plan.label }));
    await assertReceipt(next, projectId, saved);
    assert.deepEqual(await readSaved(), saved);
    await writeMeasurement(evidence, region, viewport, measurement);
    await viewerEvidence(ctx, state);
    await next.goto(url);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  },
  async empty({ next }) {
    assert.equal(await next.locator(selector).count(), 0);
  },
  async denied({ denied }) {
    assert.equal(await denied.locator(selector).count(), 0);
  },
};
