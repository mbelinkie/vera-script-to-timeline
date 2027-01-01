/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { URL } from "node:url";
import { isZ32StillViewer, stateHook } from "./z32-cards.measure-state.mjs";
import { withMeasurementState } from "./measure-region.mjs";
import { assertReceipt, holdCommentRefresh, measureReference, recordNextRequests, withViewerSession } from "./measure-seed.mjs";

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

async function assertCards(next, expected, viewport, viewer = false) {
  const actual = await next.locator(selector).evaluateAll((elements, viewer) => elements.map(el => {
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
      // Unwired controls retain r36's semantics and unavailable note. The
      // standalone Hold field may be wired when its saved timing permits.
      inert: !el.hasAttribute("aria-disabled") && el.tabIndex === 0 &&
        // DF-51 wires the card's ⋯ in a writable session (z51-visual-menus.js).
        [...el.querySelectorAll("button:not([data-vmore]):not([data-reselect]),input:not([data-holdin]):not([data-still-credit]),select")].every(node => !node.disabled && node.hasAttribute("data-z32-unwired")) &&
        [...el.querySelectorAll("input:not([data-still-credit])")].every(node => !node.disabled && node.readOnly === node.hasAttribute("data-z32-unwired")) &&
        [...el.querySelectorAll("button")].every(node => node.type === "button") &&
        !el.querySelector("[contenteditable],img,[href],[src]"),
      viewerStill: viewer && attr("kind") === "still" && attr("placement") !== "standalone"
        ? el.getAttribute("data-df-lift") === "z32-still-viewer" &&
          [...el.querySelectorAll("*")].every(node => !node.matches(
            "button,input,select,textarea,a[href],area[href],summary,[tabindex],[role='button']," +
            "[role='link'],[role='menuitem'],[data-vmore],[data-reselect],[data-z32-unwired]") &&
            !node.isContentEditable && node.tabIndex < 0)
        : null,
      visible: el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0,
    };
  }), viewer);
  assert.deepEqual(actual, expected.map(card => ({ ...card, topology: true,
    variant: viewport, slot: card.occurrence, inert: true, visible: true,
    viewerStill: viewer && card.kind === "still" && card.placement !== "standalone" ? true : null })));
}

async function viewerEvidence({ browser, viewer, origin, projectId, saved, readSaved,
  viewport, size, server, inputs, staged, evidence }, { expected, regions, firstStill }) {
  const region = regions.find(isZ32StillViewer);
  assert.ok(region, "exact named Z32 Viewer state");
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
    const target = page.locator(region.app.selector);
    const snapshot = async () => ({
      url: page.url(), navigations, requests: traffic.requests.length, frames: traffic.frames.length,
      menus: await page.locator("[data-menu-pop], [data-addmenu]").count(),
      reselect: await page.locator(selector + " [data-reselect]").count(),
    });
    const verify = async () => {
      const receipt = await assertReceipt(page, projectId, saved);
      assert.equal(receipt.headerContext?.mode, "account");
      assert.equal(receipt.headerContext?.role, "viewer");
      await page.evaluate(() => document.fonts.ready);
      await page.locator(selector).first().waitFor({ timeout: 30_000 });
      await traffic.settled();
      await assertCards(page, expected, viewport, true);
      await plan.verify({ page, viewport });
      assert.deepEqual(await target.evaluate(el => ({
        row: el.getAttribute("data-z32-row"), occurrence: el.getAttribute("data-z32-occurrence"),
        payload: el.getAttribute("data-z32-payload"), order: el.getAttribute("data-z32-order"),
        placement: el.getAttribute("data-z32-placement"), kind: el.getAttribute("data-z32-kind"),
      })), firstStill, "Viewer selector resolves the exact first saved s01 occurrence");
      assert.ok(await target.isVisible());
      assert.ok(traffic.requests.every(req => req.method === "GET" && new URL(req.url).origin === session.origin),
        "Viewer loads only same-origin GETs and classified read-only frames");
      assert.deepEqual(errors, []);
      assert.deepEqual(await readSaved(), saved, "Viewer preserves the producer's full saved receipt");
    };
    try {
      await page.setViewportSize(size);
      await page.goto(session.origin + "/next/?project=" + projectId);
      await verify();
      await page.reload();
      await verify();
      await target.scrollIntoViewIfNeeded();
      await traffic.settled();
      const before = await snapshot();
      assert.equal(before.menus, 0);
      assert.equal(before.reselect, 0);
      await target.hover();
      await verify();
      assert.deepEqual(await snapshot(), before, "Viewer hover is inert");
      await target.click();
      await verify();
      assert.deepEqual(await snapshot(), before, "Viewer pointer activation is inert");
      await target.focus();
      assert.equal(await target.evaluate(el => el === document.activeElement), true);
      for (const key of ["Enter", "Space"]) {
        await page.keyboard.press(key);
        await verify();
        assert.deepEqual(await snapshot(), before, "Viewer keyboard activation is inert");
      }
      await page.evaluate(() => document.activeElement?.blur());
      await page.mouse.move(0, 0);
      await verify();
      assert.deepEqual(await snapshot(), before, "Viewer interactions leave traffic and menus unchanged");
      const measurement = await withMeasurementState(plan, { page, viewport }, () =>
        measureReference({ browser, server, inputs, staged, page, region, viewport, fixture: plan.label }));
      await verify();
      await writeFile(path.join(evidence, region.id + "-" + viewport + ".json"),
        JSON.stringify(measurement, null, 2) + "\n");
      console.log("Z32 Viewer seeded measurement:", JSON.stringify({ ...measurement, structure: {
        ...measurement.structure, differences: measurement.structure.differences.slice(0, 10),
      } }));
    } finally { await page.close(); }
  });
  assert.deepEqual(await readSaved(), saved, "Viewer evidence leaves the base seed unchanged");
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
    // The kept Research still cannot be converted to a standalone placement without
    // losing its provenance (WORDLESS_RESEARCH_STILL_UNSUPPORTED). Keep the real
    // blank narration seed and report it as a different state, never as Hold.
    const c2 = saved.document.activeDraft.blocks.find(block => block.id === report.allRows.c2);
    assert.equal(c2?.type, "narration", "c2 has no authorized standalone Research still route");
    assert.equal(c2.text, "");
    assert.equal(c2.tokens.length, 0);
    const c2Cards = expected.filter(card => card.row === c2.id);
    assert.equal(c2Cards.length, 1);
    assert.equal(c2Cards[0].kind, "still");
    assert.equal(c2Cards[0].placement, "content");
    const c2Slot = c2.primaryVisualSequence.slots.find(slot => slot.id === c2Cards[0].occurrence);
    assert.equal(c2Slot?.payload?.researchStill?.title, "Harbor door");
    console.log("Z32 c2: real blank narration with kept Harbor door Research still; no authorized standalone Hold route.");
    return { expected, regions, firstStill: repeated[0] };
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
    const reselect = card.locator("[data-reselect]");
    const menu = card.locator("[data-vmore]");
    await card.scrollIntoViewIfNeeded();
    const header = await menu.boundingBox();
    assert.equal(await note(card), null);
    assert.equal(await reselect.count(), 0);
    // Reselect is inserted in-flow immediately below the header on hover.
    // At the compact viewport, a centre hover can end up over that newly
    // inserted working control, where the unavailable note must be hidden.
    // Target the stable header's left edge, away from the menu and Reselect.
    await card.locator(':scope > [data-df-node="0.0"]').hover({ position: { x: 4, y: 4 } });
    assert.equal(await card.evaluate(el => el.matches(":hover") &&
      !el.querySelector('[data-vmore]:hover, [data-reselect]:hover')), true,
    "hover targets the card, not a working control");
    assert.equal(await note(card), '"Not available yet"');
    assert.equal(await reselect.count(), 1);
    // r36 hoverSlot and hoverRow (#1529): the hovered or focused card lights its own connector and its row.
    const lit = () => card.evaluate(el => {
      const lane = document.querySelector('[data-z34-lane="' + el.getAttribute("data-next-card-slot") + '"]');
      return { dot: getComputedStyle(lane.lastElementChild).opacity,
        others: document.querySelectorAll("[data-z34-lit]").length - Number(lane.hasAttribute("data-z34-lit")),
        row: getComputedStyle(el.closest("[data-rowband]")).backgroundColor };
    });
    const lightUp = { dot: "1", others: 0, row: "rgb(253, 253, 252)" };
    assert.deepEqual(await lit(), lightUp, "hovered card");
    await next.mouse.move(0, 0);
    assert.equal(await note(card), null);
    assert.deepEqual(await lit(), { dot: "0.85", others: 0, row: "rgba(0, 0, 0, 0)" }, "resting card");
    await card.focus();
    assert.equal(await note(card), '"Not available yet"');
    assert.deepEqual(await lit(), lightUp, "focused card");
    assert.deepEqual(await reselect.locator("span").first().evaluate(el => {
      const { fontSize, lineHeight } = getComputedStyle(el);
      return [fontSize, lineHeight];
    }), ["11.5px", "11.5px"], "Reselect range keeps r36's text size");
    assert.equal(await reselect.getAttribute("data-reselect"), await card.getAttribute("data-z32-occurrence"));
    assert.deepEqual(await menu.boundingBox(), header, "hover/focus leaves header in place");
    assert.equal(await reselect.getAttribute("data-z32-unwired"), null);
    await reselect.hover();
    assert.equal(await note(card), null, "no unavailable note over working Reselect");
    await reselect.press("Enter");
    const panel = next.locator("[data-z51-reselect-panel]");
    await next.waitForFunction(() => document.activeElement?.hasAttribute("data-prose") &&
      !!document.querySelector('[data-reselect][aria-pressed="true"]'));
    assert.equal(await reselect.getAttribute("aria-pressed"), "true");
    assert.equal(await reselect.innerText(), "Select new words · Enter to review · Esc keeps the current range");
    assert.equal(await panel.count(), 1, "review owner is mounted");
    assert.equal(await panel.isVisible(), false, "no confirmation before selecting a range");
    await next.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    assert.equal(await reselect.getAttribute("aria-pressed"), "false");
    assert.equal(await reselect.evaluate(el => document.activeElement === el), true);
    await next.evaluate(() => document.activeElement?.blur());
    await next.mouse.move(0, 0);
    await assertCards(next, expected, viewport);
    assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
    assert.equal(requests.length, before, "opening and cancelling Reselect makes no requests");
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
      if (isZ32StillViewer(region)) continue; // Separate enrolled account below.
      const plan = stateHook.plan(region);
      assert.ok(plan, region.id + " requires an exact seeded plan");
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
  async perViewportStates(ctx, state) { await viewerEvidence(ctx, state); },
  async empty({ next }) { assert.equal(await next.locator(selector).count(), 0); },
  async denied({ denied }) { assert.equal(await denied.locator("[data-z32-occurrence]").count(), 0); },
};
