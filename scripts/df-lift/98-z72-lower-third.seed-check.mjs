/* global document */
import assert from "node:assert/strict";
import { seedId } from "../seed-design-script.mjs";
import { verifyTemplate } from "./measure-region.mjs";

const selector = "[data-z72-panel]";
const missing = "[data-z72-template-missing]";

// Oracle reads the raw saved document, independently of the browser projection.
function expectedOverlay(saved, report) {
  const row = saved.document.activeDraft.blocks.find(block => block.id === report.allRows.c3);
  assert.equal(row.id, seedId("row", "c3"));
  const overlays = saved.document.activeDraft.blocks.flatMap(block => (block.overlayEvents ?? [])
    .filter(event => event.lowerThird != null));
  assert.equal(overlays.length, 1);
  const event = row.overlayEvents.find(event => event.id === seedId("lower-third", "c3", "c3ov"));
  assert.deepEqual(event, overlays[0]);
  assert.equal(event.payload.payloadId, seedId("payload", "c3", "c3ov"));
  assert.equal(event.payload.source.kind, "graphic_revision");
  assert.equal(event.lowerThird.values.country, "otis");
  assert.equal(event.lowerThird.values.year, undefined);
  assert.equal(event.lowerThird.values.topLineOverride, null);
  assert.equal(event.lowerThird.values.bottomLineOverride, null);
  assert.equal(event.lowerThird.values.badgeOverrideAssetId, null);
  const first = row.tokens.find(token => token.id === event.timing.start.anchor.tokenId);
  const last = row.tokens.find(token => token.id === event.timing.end.anchor.tokenId);
  assert.ok(first && last);
  const primary = row.primaryVisualSequence.slots.find(slot => slot.kind === "content" &&
    slot.payload?.kind === "visual" && slot.payload.pictureKind !== "graphic");
  assert.ok(primary);
  return { row: row.id, event, primary: primary.id, range: row.text.slice(first.startOffset, last.endOffset) };
}

async function assertPanel(next, viewport, expected) {
  const { event, row, primary, range } = expected;
  const root = next.locator(selector);
  assert.equal(await root.count(), 1);
  assert.equal(await next.locator(missing).count(), 0);
  await verifyTemplate({ page: next, selector, viewport, template: "z72-fields-default" });
  const actual = await root.evaluate(async element => {
    const pinned = (await import("/ev24-lower-third-schema.js")).default;
    const attr = key => element.getAttribute("data-z72-" + key);
    const get = path => element.querySelector('[data-df-node="' + path + '"]');
    const controls = [...element.querySelectorAll("input, select, button")];
    const country = get("0.1.1.0.1");
    const bounds = element.getBoundingClientRect();
    return {
      id: attr("panel"), row: attr("row"), payload: attr("payload"), graphic: attr("graphic"),
      revision: attr("revision"), templateRevision: attr("template-revision"), schemaStatus: attr("schema-status"),
      lookupStatus: attr("lookup-status"), badge: attr("badge-override"), country: country.value,
      year: get("0.1.1.1.1").value, top: get("0.1.3.1").value, bottom: get("0.1.4.1").value,
      topOverride: get("0.1.3.0.1.0").checked, bottomOverride: get("0.1.4.0.1.0").checked,
      options: [...country.options].map(option => option.value),
      text: element.textContent, count: controls.length, disabled: controls.every(control => control.disabled),
      editable: !!element.querySelector("form, [contenteditable], a[href]"),
      parent: element.parentElement.id, width: bounds.width, height: bounds.height,
      pinned: { revision: pinned.revision, options: pinned.values.properties.country.enum,
        top: pinned.automatic?.top?.otis, bottom: pinned.automatic?.bottom?.otis },
    };
  });
  assert.equal(actual.id, event.id);
  assert.equal(actual.row, row);
  assert.equal(actual.payload, event.payload.payloadId);
  assert.equal(actual.graphic, event.payload.source.graphicId);
  assert.equal(actual.revision, event.payload.source.revisionId);
  assert.equal(actual.templateRevision, event.lowerThird.templateRevision);
  assert.equal(actual.pinned.revision, actual.templateRevision);
  assert.equal(actual.schemaStatus, "matched");
  assert.equal(actual.lookupStatus, "available");
  assert.equal(actual.country, "otis");
  assert.equal(actual.year, "");
  assert.equal(actual.badge, "");
  assert.equal(actual.topOverride, false);
  assert.equal(actual.bottomOverride, false);
  assert.ok(actual.pinned.top && actual.pinned.bottom, "pinned host contains actual Otis automatic text");
  assert.equal(actual.top, actual.pinned.top);
  assert.equal(actual.bottom, actual.pinned.bottom);
  assert.deepEqual(actual.options, actual.pinned.options);
  assert.ok(actual.text.includes(range));
  assert.equal(actual.count, 7);
  assert.equal(actual.disabled, true);
  assert.equal(actual.editable, false);
  assert.equal(actual.parent, "next-frame");
  assert.ok(actual.width > 0 && actual.height > 0 && await root.isVisible());
  const card = next.locator('[data-z33-card="' + event.id + '"]');
  assert.equal(await card.count(), 1);
  assert.equal(await card.getAttribute("data-z33-payload"), event.payload.payloadId);
  assert.equal(await next.locator('[data-slot="' + primary + '"]').count(), 1);
}

export default {
  id: "z72-lower-third",
  setup({ saved, report, inputs }) {
    const expected = expectedOverlay(saved, report);
    const regions = inputs.regions.regions.filter(region => region.id.startsWith("s17.dfz-z72-"));
    assert.equal(regions.length, 3);
    return { expected };
  },
  async afterLoad({ next, viewport, saved, requests }, { expected }) {
    await assertPanel(next, viewport, expected);
    const before = requests.length, url = next.url();
    const controls = next.locator(selector + " input, " + selector + " select, " + selector + " button");
    // Use native disabled control behavior, not a forced locator action.
    await controls.evaluateAll(elements => {
      for (const element of elements) {
        element.focus();
        if (document.activeElement === element) throw Error("Disabled Z72 control acquired focus");
        element.click();
      }
    });
    assert.equal(requests.length, before);
    assert.equal(next.url(), url);
    assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
    await assertPanel(next, viewport, expected);
  },
  async beforeResize({ next }) {
    return next.locator(selector).elementHandle();
  },
  async resized({ next, viewport }, { expected }, handle) {
    await next.locator(selector + '[data-df-variant="' + viewport + '"]').waitFor();
    assert.ok(await handle.evaluate(element => element.isConnected && element.hasAttribute("data-z72-panel")));
    await assertPanel(next, viewport, expected);
  },
  async afterResize(_context, _state, handle) { await handle.dispose(); },
  async empty({ next }) { assert.equal(await next.locator(selector + ", " + missing).count(), 0); },
  async denied({ denied }) { assert.equal(await denied.locator(selector + ", " + missing).count(), 0); },
};
