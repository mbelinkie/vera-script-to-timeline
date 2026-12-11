import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { stateHook } from "./z32-cards.measure-state.mjs";
import { withMeasurementState } from "./measure-region.mjs";
import { measureReference } from "./measure-seed.mjs";

const selector = "#z20-script [data-z32-occurrence]";
function expectedCards(saved) {
  const cards = [];
  for (const block of saved.document.activeDraft.blocks) {
    const add = (id, payload, order, placement, pin = payload?.researchClip) => {
      if (payload?.researchQuotePicture || payload?.pictureKind === "unresolved_visual" &&
          pin?.researchProjectId && pin?.clipId) return;
      let kind;
      if (payload?.kind === "undefined") kind = "undefined";
      else if (payload?.kind === "visual") {
        const wanted = payload.source?.wantedPictureKind;
        if (payload.pictureKind === "unresolved_visual" && wanted !== undefined) {
          kind = { image: "still", capture: "web-capture" }[wanted];
        } else kind = { image: "still", capture: "web-capture",
          intentional_placeholder: "placeholder", unresolved_visual: "need-to-find" }[payload.pictureKind];
      }
      if (kind) cards.push({ row: block.id, occurrence: id, payload: payload.payloadId, order: String(order), placement, kind });
    };
    if (block.type === "narration") {
      const slots = block.primaryVisualSequence.slots;
      slots.forEach((slot, i) => { if (slot.kind === "content") add(slot.id, slot.payload, i, "content"); });
      (block.unattachedVisuals ?? []).forEach((item, i) => add(item.slotId, item.payload, slots.length + i, "waiting"));
    } else if (block.type === "visual_only") {
      [block, ...(block.additionalVisuals ?? [])].forEach((item, i) => add(item.payload?.payloadId, item.payload, i, "standalone", item.researchClip));
    }
  }
  return cards;
}

async function assertCards(next, expected, viewport) {
  const actual = await next.locator(selector).evaluateAll(elements => elements.map(el => {
    const attr = name => el.getAttribute("data-z32-" + name);
    const row = attr("row");
    const right = el.parentElement;
    const block = right.parentElement;
    return {
      row, occurrence: attr("occurrence"), payload: attr("payload"), order: attr("order"),
      placement: attr("placement"), kind: attr("kind"),
      topology: right.getAttribute("data-rowid") === row && right.getAttribute("data-z20-mount") === "right" &&
        block.getAttribute("data-z20-block") === row && block.parentElement.id === "z20-script" &&
        [...right.children].filter(node => node.getAttribute("data-rowstrip") === row).length === 1,
      variant: el.getAttribute("data-df-variant"), slot: el.getAttribute("data-slot"),
      // Not wired yet: r36's semantics and focus order stay; every control is marked for the
      // "Not available yet" note, and nothing is disabled, editable or linked.
      inert: !el.hasAttribute("aria-disabled") && el.tabIndex === 0 &&
        // DF-51 wires the card's ⋯ in a writable session (z51-visual-menus.js).
        [...el.querySelectorAll("button:not([data-vmore]),input,select")].every(node => !node.disabled && node.hasAttribute("data-z32-unwired")) &&
        [...el.querySelectorAll("input")].every(node => node.readOnly) &&
        [...el.querySelectorAll("button")].every(node => node.type === "button") &&
        !el.querySelector("[contenteditable],img,[href],[src]"),
      visible: el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0,
    };
  }));
  assert.deepEqual(actual, expected.map(card => ({ ...card, topology: true,
    variant: viewport, slot: card.occurrence, inert: true, visible: true })));
}

export default {
  id: "z32-cards",
  setup({ saved, report, inputs }) {
    const expected = expectedCards(saved);
    const repeated = expected.filter(card => card.row === report.allRows.s01 && card.kind === "still");
    assert.equal(repeated.length, 3, "all three saved s01 still occurrences");
    assert.equal(new Set(repeated.map(c => c.occurrence)).size, 3);
    // s10's Blank slate sign is a Still Image with no picture chosen (#1131), beside its picked still.
    assert.equal(expected.filter(c => c.row === report.allRows.s10 && c.kind === "still").length, 2, "s10's two Still Image cards");
    const regions = inputs.regions.regions.filter(region => stateHook.matches(region));
    assert.equal(regions.length, 4);
    console.log("Z32 real saved inventory:", JSON.stringify(expected));
    return { expected, regions };
  },
  async afterLoad({ next, viewport, requests, saved }, { expected }) {
    await assertCards(next, expected, viewport);
    const before = requests.length;
    await next.locator(selector).evaluateAll(elements => {
      // The ⋯ opens DF-51's menu in a writable session (z51-visual-menus.js), so it is not clicked here.
      for (const el of elements) for (const button of el.querySelectorAll("button:not([data-vmore])")) button.click();
    });
    await assertCards(next, expected, viewport);
    assert.equal(requests.length, before, "inert card actions make no requests");
    // "Not available yet" only on hover or keyboard focus; r36's Reselect range on the focused
    // narrated still; keys change nothing.
    const note = locator => locator.evaluate(el => {
      const after = getComputedStyle(el, "::after");
      return after.display === "none" ? null : after.content;
    });
    const card = next.locator(selector + '[data-z32-kind="still"][data-z32-placement="content"]').first();
    const reselect = next.locator(selector + " [data-reselect]");
    assert.equal(await note(card), null);
    assert.equal(await reselect.count(), 0);
    await card.hover();
    assert.equal(await note(card), '"Not available yet"');
    assert.equal(await reselect.count(), 1);
    await next.mouse.move(0, 0);
    assert.equal(await note(card), null);
    await card.focus();
    assert.equal(await note(card), '"Not available yet"');
    assert.equal(await reselect.getAttribute("data-reselect"), await card.getAttribute("data-z32-occurrence"));
    for (const key of ["Enter", " ", "Tab", "Enter", " ", "Tab", "Enter"]) await next.keyboard.press(key);
    await next.evaluate(() => document.activeElement?.blur());
    await next.mouse.move(0, 0);
    await assertCards(next, expected, viewport);
    assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
    assert.equal(requests.length, before, "unwired keys make no requests");
  },
  async beforeResize({ next }) {
    return next.locator(selector).elementHandles();
  },
  async resized({ next, viewport }, { expected }, handles) {
    await next.locator(selector + '[data-df-variant="' + viewport + '"]').first().waitFor();
    await assertCards(next, expected, viewport);
    for (const handle of handles) assert.ok(await handle.evaluate(el => el.isConnected));
  },
  async afterResize(_context, _state, handles) {
    for (const handle of handles) await handle.dispose();
  },
  async measureDefault({ next, viewport, browser, server, inputs, staged, evidence }, { regions }) {
    for (const region of regions) {
      const plan = stateHook.plan(region);
      if (!plan) {
        console.log(region.id + " " + viewport + ": state not reachable (no authorized viewer fixture)");
        continue;
      }
      const measurement = await withMeasurementState(plan, { page: next, viewport }, () =>
        measureReference({ browser, server, inputs, staged, page: next, region, viewport,
          fixture: plan.label }));
      const result = { ...measurement, structure: { ...measurement.structure,
        differences: measurement.structure.differences.slice(0, 10) } };
      await writeFile(path.join(evidence, region.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
      console.log("Z32 seeded whole-card measurement:", JSON.stringify(result));
    }
    console.log("Z32 " + viewport + ": synthetic Web Capture, Placeholder, Need to Find and Undefined reference type changes are not named live measurement states; no synthetic data inserted.");
  },
  async empty({ next }) { assert.equal(await next.locator(selector).count(), 0); },
  async denied({ denied }) { assert.equal(await denied.locator("[data-z32-occurrence]").count(), 0); },
};
