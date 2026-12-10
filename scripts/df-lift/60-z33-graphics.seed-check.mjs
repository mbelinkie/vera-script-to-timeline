/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { seedId } from "../seed-design-script.mjs";
import { measureReference } from "./measure-seed.mjs";
import { formatMeasurement } from "./measure-region.mjs";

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
  const title = event.payload.displayName?.trim() ? event.payload.displayName : "Lower third";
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
  assert.ok(card.displayed && card.width > 0 && card.height > 0);
  assert.ok(await cards.isVisible());
  assert.equal(await next.locator('[data-z20-mount="left"] ' + selector).count(), 0);
}

// Viewer graphics follow only the real role; the seeded session is a producer.
const graphicStates = [{ name: "default", query: {}, template: "z33-graphic-default" }];
const defaultState = graphicStates[0];
export default {
  id: "z33-graphics",
  setup({ saved, report, inputs }) {
    const expected = expectedGraphic(saved, report);
    const regions = graphicStates.map(state => {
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
    // "Not available yet" shows only on hover or keyboard focus, and the controls do nothing.
    const note = locator => locator.evaluate(el => {
      const after = getComputedStyle(el, "::after");
      return after.display === "none" ? null : after.content;
    });
    const shown = locator => locator.evaluate(el => getComputedStyle(el).opacity);
    const card = next.locator(selector);
    const menu = card.locator("[data-vmore]");
    assert.equal(await note(card), null);
    assert.equal(await note(menu), null);
    assert.equal(await shown(menu), "0");
    await card.hover();
    assert.equal(await note(card), '"Not available yet"');
    assert.equal(await shown(menu), "1");
    await menu.hover();
    assert.equal(await note(menu), '"Not available yet"');
    assert.equal(await note(card), null, "one note at a time");
    await next.mouse.move(0, 0);
    assert.equal(await note(menu), null);
    assert.equal(await shown(menu), "0");
    // r36's hoverRow: focusing another card in the row shows this card's ⋯ (the capture state).
    await card.evaluate(el => el.parentElement.querySelector('[data-next-card-order="0"]').focus());
    assert.equal(await shown(menu), "1");
    assert.equal(await note(card), null);
    // Real Tabs from the still, past any control of its own, reach this card.
    for (let step = 0; step < 6 && !await card.evaluate(el => el === document.activeElement); step++) {
      await next.keyboard.press("Tab");
    }
    assert.equal(await card.evaluate(el => el === document.activeElement), true);
    assert.equal(await note(card), '"Not available yet"');
    for (const key of ["Enter", " "]) await next.keyboard.press(key);
    await next.keyboard.press("Tab");
    assert.equal(await menu.evaluate(el => el === document.activeElement), true);
    assert.equal(await note(menu), '"Not available yet"');
    for (const key of ["Enter", " "]) await next.keyboard.press(key);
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
  async perViewportStates({ next, saved, requests, url, frame, viewport, origin, browser, server, inputs, staged, evidence }, { expected, regions }) {
    for (const [index, state] of graphicStates.entries()) {
      const target = new URL(url);
      for (const [key, value] of Object.entries(state.query)) target.searchParams.set(key, value);
      requests.length = 0;
      for (const reload of [false, true]) {
        if (reload) await next.reload();
        else await next.goto(target.href);
        await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
        await next.evaluate(() => document.fonts.ready);
        await assertGraphic(next, expected, viewport, state);
        const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
        assert.deepEqual(receipt.head, saved);
      }
      // Both templates retain the same owned node during a responsive round trip.
      const handle = await next.locator(selector).elementHandle();
      const beforeResize = requests.length;
      try {
        const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
        for (const size of [alternate, viewport]) {
          const [width, height] = size.split("x").map(Number);
          await next.setViewportSize({ width, height });
          await next.locator(selector + '[data-df-variant="' + size + '"]').waitFor();
          assert.ok(await handle.evaluate(el => el.isConnected));
          await assertGraphic(next, expected, size, state);
        }
        assert.equal(requests.length, beforeResize);
      } finally { await handle.dispose(); }
      const beforeClick = requests.length;
      // Real inert control click, never a forced click or a synthetic write.
      if (state.name === "default") await next.locator(selector + " [data-vmore]").click();
      else await next.locator(selector).click();
      assert.equal(next.url(), target.href);
      assert.equal(requests.length, beforeClick);
      await assertGraphic(next, expected, viewport, state);
      assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
      // Fresh reload prevents focus/hover from the inert click affecting capture.
      await next.reload();
      await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
      const measurement = await measureReference({ browser, server, inputs, staged,
        page: next, region: regions[index], viewport, fixture: "s03." + state.name });
      const result = { ...measurement, structure: { ...measurement.structure,
        differences: measurement.structure.differences.slice(0, 10) } };
      await writeFile(path.join(evidence, regions[index].id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
      console.log(formatMeasurement(result));
    }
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
