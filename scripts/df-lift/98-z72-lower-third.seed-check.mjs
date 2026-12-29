/* global document */
import assert from "node:assert/strict";
import { URL } from "node:url";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { seedId } from "../seed-design-script.mjs";
import { verifyTemplate } from "./measure-region.mjs";

const selector = "[data-z72-panel]";
const missing = "[data-z72-template-missing]";
const floating = '[data-f="float"], [data-z70-dark-panel], [data-z72-panel]';
const bodySelector = '[data-df-family="z72-fields"]';

async function assertClear(next) {
  assert.equal(await next.locator(floating).count(), 0, "no floating root may be mounted");
  assert.equal(await next.locator(missing).count(), 0, "seed has a matched template");
}

async function ready(next, frame, saved) {
  await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
}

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
  assert.equal(event.lowerThird.values.country, "switzerland");
  assert.equal(event.lowerThird.values.year, 2024);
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
  assert.equal(await next.locator(floating).count(), 1);
  assert.equal(await next.locator("[data-z70-dark-panel]").count(), 0);
  assert.equal(await root.getAttribute("data-f"), "float");
  assert.equal(await root.getAttribute("role"), "dialog");
  await verifyTemplate({ page: next, selector, viewport, template: "z70-floating-shell" });
  await verifyTemplate({ page: next, selector: selector + " > " + bodySelector, viewport, template: "z72-fields-default" });
  assert.equal(await root.locator("h3").count(), 1);
  assert.equal(await root.locator("h3").innerText(), "EV24 Lower third · fields");
  assert.equal(await root.getAttribute("aria-labelledby"), await root.locator("h3").getAttribute("id"));
  const close = root.locator('button[data-f="fclose"]');
  assert.equal(await close.count(), 1);
  assert.equal(await close.getAttribute("aria-disabled"), "true");
  assert.equal(await close.getAttribute("tabindex"), "-1");
  assert.equal(await close.isDisabled(), true);
  const actual = await root.evaluate(async element => {
    const pinned = (await import("/ev24-lower-third-schema.js")).default;
    const attr = key => element.getAttribute("data-z72-" + key);
    const body = element.querySelector(':scope > [data-df-family="z72-fields"]');
    const get = path => body.querySelector('[data-df-node="' + path + '"]');
    const controls = [...element.querySelectorAll("input, select, button")];
    const country = get("0.1.0.1");
    const bounds = element.getBoundingClientRect();
    return {
      id: attr("panel"), row: attr("row"), payload: attr("payload"), graphic: attr("graphic"),
      revision: attr("revision"), templateRevision: attr("template-revision"), schemaStatus: attr("schema-status"),
      lookupStatus: attr("lookup-status"), badge: attr("badge-override"), country: country.value,
      year: get("0.1.1.1").value, top: get("0.3.1").value, bottom: get("0.4.1").value,
      topOverride: get("0.3.0.1.0").checked, bottomOverride: get("0.4.0.1.0").checked,
      options: [...country.options].map(option => option.value),
      text: element.textContent, count: controls.length, disabled: controls.every(control => control.disabled),
      editable: !!element.querySelector("form, [contenteditable], a[href]"),
      parent: element.parentElement.id, width: bounds.width, height: bounds.height,
      pinned: { revision: pinned.revision, options: pinned.values.properties.country.enum,
        top: pinned.automatic?.top?.entries["2024|Switzerland"],
        bottom: pinned.automatic?.bottom?.entries["2024|Switzerland"] },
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
  assert.equal(actual.country, "switzerland");
  assert.equal(actual.year, "2024");
  assert.equal(actual.badge, "");
  assert.equal(actual.topOverride, false);
  assert.equal(actual.bottomOverride, false);
  assert.ok(actual.pinned.top && actual.pinned.bottom, "pinned host contains Switzerland 2024 automatic text");
  assert.equal(actual.top, "“" + actual.pinned.top + "”");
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
    const regions = inputs.regions.regions.filter(region => /^s17\.dfz-z72-[^.]+$/u.test(region.id));
    assert.equal(regions.length, 3);
    return { expected };
  },
  async afterLoad({ next }) { await assertClear(next); },
  async resized({ next }) { await assertClear(next); },
  async perViewportStates({ next, url, frame, viewport, size, saved, requests, frames, origin }, { expected }) {
    const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
    try {
      await next.goto(url + "&float=lower-third");
      await ready(next, frame, saved);
      await assertPanel(next, viewport, expected);
      const before = requests.length, beforeFrames = frames.length, panelUrl = next.url();
      const controls = next.locator(selector + " input, " + selector + " select, " + selector + " button");
      // Use native disabled control behavior, not a forced locator action.
      await controls.evaluateAll(elements => {
        for (const element of elements) {
          element.focus();
          if (document.activeElement === element) throw Error("Disabled Z72 control acquired focus");
          element.click();
        }
      });
      assert.equal(next.url(), panelUrl);
      assert.equal(requests.length, before, "lower-third controls send no requests");
      assert.equal(frames.length, beforeFrames, "lower-third controls read no frames");
      await ready(next, frame, saved);
      await assertPanel(next, viewport, expected);
      const handle = await next.locator(selector).elementHandle();
      try {
        const body = await next.locator(selector + " > " + bodySelector).elementHandle();
        try {
          for (const target of [alternate, viewport]) {
            const { width, height } = VIEWPORTS[target];
            await next.setViewportSize({ width, height });
            await next.locator(selector + '[data-df-variant="' + target + '"] > ' +
              bodySelector + '[data-df-variant="' + target + '"]').waitFor();
            assert.ok(await handle.evaluate(element => element.isConnected && element.hasAttribute("data-z72-panel")));
            assert.ok(await body.evaluate(element => element.isConnected && element.parentElement.hasAttribute("data-z72-panel")));
            await assertPanel(next, target, expected);
          }
        } finally { await body.dispose(); }
      } finally { await handle.dispose(); }
      await ready(next, frame, saved);
      assert.equal(requests.length, before, "lower-third controls and resize send no requests");
      assert.equal(frames.length, beforeFrames, "lower-third controls and resize read no frames");
      assert.equal(next.url(), panelUrl);
    } finally {
      await next.setViewportSize(size);
      await next.goto(url);
      await ready(next, frame, saved);
      await assertClear(next);
    }
    assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
  },
  async empty({ next }) { await assertClear(next); },
  async denied({ denied }) { await assertClear(denied); },
};
