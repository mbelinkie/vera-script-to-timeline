/* global document, getComputedStyle, URL */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { assertReceipt, holdCommentRefresh, measureReference, recordNextRequests, withViewerSession } from "./measure-seed.mjs";
import { viewerFraming } from "./z30-on-camera.measure-state.mjs";
import { fullCameraCards } from "../../packages/project-service-host/browser/next/z30-on-camera-data.js";

function canonical(saved) {
  return JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    const projection = projectPrimarySequenceV2(JSON.parse(readFileSync(0, "utf8")));
    console.log(JSON.stringify(projection.rows.map(row => ({ blockId: row.blockId,
      cards: row.cards.filter(c => c.kind === "on_camera" && !c.compact).map(c => ({
        slotId: c.slotId, framing: c.framing ?? "wide", startTokenIndex: c.startTokenIndex,
        endTokenIndexExclusive: c.endTokenIndexExclusive
      })) }))));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(saved.document), encoding: "utf8" }));
}

async function assertCards(next, expected, viewport, viewer = false) {
  const observed = await next.locator("[data-z30-card]").evaluateAll(elements => elements.map(el => ({
    blockId: el.parentElement.parentElement.getAttribute("data-z20-block"),
    right: el.parentElement.getAttribute("data-rowid"),
    mount: el.parentElement.getAttribute("data-z20-mount"),
    strip: el.parentElement.firstElementChild.getAttribute("data-rowstrip"),
    slotId: el.getAttribute("data-slot"), key: el.getAttribute("data-z30-card"),
    framing: el.getAttribute("data-z30-framing"),
    startTokenIndex: Number(el.getAttribute("data-next-card-start")),
    endTokenIndexExclusive: Number(el.getAttribute("data-z30-end")),
    variant: el.getAttribute("data-df-variant"), template: el.getAttribute("data-df-lift"),
    // #2226: the writable framing controls and the ⋯ are live. This local enrollment
    // cannot comment, and On Camera cannot be deleted, so its menu holds Change type only.
    framingActive: [...el.querySelectorAll("button[data-frame]")].every(control =>
      !control.disabled && !control.hasAttribute("aria-disabled") && !control.hasAttribute("data-z30-unwired")),
    menuActive: [...el.querySelectorAll("button[data-vmore]")].every(control =>
      !control.hidden && !control.disabled && !control.hasAttribute("aria-disabled") && !control.hasAttribute("data-z30-unwired") &&
      control.getAttribute("aria-haspopup") === "menu" && control.getAttribute("aria-expanded") === "false" &&
      control.getAttribute("aria-label") === "Visual actions: Change type"),
    rootEnabled: !el.hasAttribute("aria-disabled"),
    frames: [...el.querySelectorAll("[data-frame]")].map(control => [
      control.getAttribute("data-frame"), control.getAttribute("aria-pressed")]),
    buttons: el.querySelectorAll("button").length,
    pills: [...el.querySelectorAll("[data-r32framing]")].map(pill => pill.textContent),
    role: el.getAttribute("role"), tabIndex: el.getAttribute("tabindex"),
    expanded: el.getAttribute("aria-expanded"),
    // The lifted card shell is focusable; its descendants must have no editing
    // or other interactive controls (including hidden or programmatic targets).
    descendantControls: [...el.querySelectorAll("*")].filter(node =>
      node.matches("button, input, select, textarea, a[href], area[href], summary, [tabindex], " +
        "[role='button'], [role='link'], [role='menuitem'], [data-frame], [data-vmore], [data-z30-unwired]") ||
      node.isContentEditable || node.tabIndex >= 0).length,
    text: el.textContent, rect: el.getBoundingClientRect().toJSON(),
  })));
  assert.deepEqual(observed.map(({ blockId, slotId, framing, startTokenIndex, endTokenIndexExclusive }) =>
    ({ blockId, slotId, framing, startTokenIndex, endTokenIndexExclusive })),
  expected.flatMap(row => row.cards.map(card => ({ blockId: row.blockId, ...card }))));
  for (const card of observed) {
    assert.equal(card.right, card.blockId);
    assert.equal(card.strip, card.blockId);
    assert.equal(card.mount, "right");
    assert.equal(card.key, card.slotId + ":" + card.startTokenIndex);
    assert.equal(card.variant, viewport);
    assert.equal(card.template, "z30-oc-" + (viewer ? "viewer-" : "") + card.framing);
    assert.ok(card.framingActive, "Wide/Tight are enabled and no longer marked unavailable");
    assert.ok(card.menuActive, "the On Camera ⋯ opens Change type and no longer says it is unavailable");
    assert.ok(card.rootEnabled && card.rect.width > 0 && card.rect.height > 0);
    assert.match(card.text, /On Camera/);
    assert.equal(card.buttons, viewer ? 0 : 3);
    assert.deepEqual(card.frames, viewer ? [] : [
      [card.blockId + ":" + card.slotId + ":frame:wide", String(card.framing === "wide")],
      [card.blockId + ":" + card.slotId + ":frame:tight", String(card.framing === "tight")],
    ]);
    if (viewer) {
      assert.deepEqual(card.pills, ["Framing: " + (card.framing === "tight" ? "Tight" : "Wide")]);
      assert.equal(card.descendantControls, 0, "Viewer has no editing controls");
      assert.deepEqual([card.role, card.tabIndex, card.expanded], ["button", "0", "false"],
        "preserve the reference's focusable but closed card shell");
    } else {
      assert.match(card.text, card.framing === "tight" ? /Wide\s*✓ Tight/ : /✓ Wide\s*Tight/);
    }
  }
  assert.equal(new Set(observed.map(card => card.blockId + ":" + card.key)).size, observed.length);
}

// The actual account's receipt is checked on the capture page, not just the
// session probe. A real click and keyboard activation must neither edit nor
// open a menu, navigate, or send even a read request.
async function viewerEvidence({ browser, viewer, origin, projectId, saved, readSaved,
  viewport, size, server, inputs, staged, evidence }, { expected, regions }) {
  const viewerRegions = regions.filter(region => viewerFraming(region) !== null);
  assert.deepEqual(viewerRegions.map(viewerFraming), ["wide", "tight"]);
  await withViewerSession(browser, { viewer, origin, projectId, saved }, async session => {
    const page = await session.context.newPage();
    await holdCommentRefresh(page);
    const traffic = recordNextRequests(page, session.origin);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    let navigations = 0;
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations++; });
    const snapshot = async () => ({
      url: page.url(), navigations, requests: traffic.requests.length, frames: traffic.frames.length,
      menus: await page.locator("[data-menu-pop], [data-addmenu]").count(),
    });
    const verify = async () => {
      const receipt = await assertReceipt(page, projectId, saved);
      assert.equal(receipt.headerContext?.mode, "account");
      assert.equal(receipt.headerContext?.role, "viewer");
      await page.evaluate(() => document.fonts.ready);
      await page.locator("[data-z30-card]").first().waitFor({ timeout: 30_000 });
      await traffic.settled();
      await assertCards(page, expected, viewport, true);
      for (const region of viewerRegions) {
        const target = page.locator(region.app.selector);
        assert.equal(await target.count(), 1, region.id);
        assert.equal(await target.getAttribute("data-z30-framing"), viewerFraming(region));
        assert.ok(await target.isVisible(), region.id);
      }
      assert.ok(traffic.requests.every(req => req.method === "GET" && new URL(req.url).origin === session.origin),
        "Viewer loads only same-origin GETs and classified read-only frames");
      assert.deepEqual(errors, []);
    };
    try {
      await page.setViewportSize(size);
      await page.goto(session.origin + "/next/?project=" + projectId);
      await verify();
      await page.reload();
      await verify();
      for (const region of viewerRegions) {
        const target = page.locator(region.app.selector);
        const pill = target.locator("[data-r32framing]");
        await pill.scrollIntoViewIfNeeded();
        await traffic.settled();
        const before = await snapshot();
        assert.equal(before.menus, 0);
        await pill.click();
        await verify();
        assert.deepEqual(await snapshot(), before, "Viewer pill click is read-only");
        await target.focus();
        assert.equal(await target.evaluate(el => el === document.activeElement), true);
        for (const key of ["Enter", "Space"]) {
          await page.keyboard.press(key);
          await verify();
          assert.deepEqual(await snapshot(), before, "Viewer card activation is read-only");
        }
        await page.evaluate(() => document.activeElement?.blur());
        await page.mouse.move(0, 0);
        await verify();
        assert.deepEqual(await snapshot(), before, "Viewer interaction leaves traffic and menus unchanged");
        const result = await measureReference({ browser, server, inputs, staged, page, region, viewport });
        await verify();
        await writeFile(path.join(evidence, region.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
        console.log("Z30 Viewer seeded measurement:", JSON.stringify({ ...result, structure: {
          ...result.structure, differences: result.structure.differences.slice(0, 10),
        } }));
      }
    } finally { await page.close(); }
  });
  assert.deepEqual(await readSaved(), saved, "Viewer interaction leaves the producer's saved receipt unchanged");
}

export default {
  id: "z30-on-camera",
  async setup({ saved, report, inputs }) {
    const expected = canonical(saved);
    const active = saved.document.activeDraft.blocks.filter(row => row.type === "narration" && row.state === "active");
    assert.deepEqual(active.map(row => ({ blockId: row.id, cards: fullCameraCards(row) })), expected);
    assert.equal(expected.find(row => row.blockId === report.allRows.nrq30).cards.length, 1, "compact return omitted");
    assert.ok(expected.find(row => row.blockId === report.allRows.s02).cards[0].startTokenIndex > 0, "first full camera after still");
    const regions = inputs.regions.regions.filter(region => region.id.startsWith("s03.dfz-z30-"));
    assert.equal(regions.length, 4);
    assert.deepEqual(regions.filter(region => region.status === "locked").map(region => region.id),
      ["s03.dfz-z30-oc-wide.default", "s03.dfz-z30-oc-tight.default"]);
    return { expected, regions };
  },
  async afterLoad({ next, viewport, saved }, { expected }) {
    await assertCards(next, expected, viewport);
    // This shared seed must preserve its exact saved receipt. Real activation,
    // persistence, reload and Undo are tested by next-card-actions.browser.test.ts;
    // here verify native focus, enabled controls and the absence of a dead tooltip.
    const note = locator => locator.evaluate(el => {
      const after = getComputedStyle(el, "::after");
      return after.display === "none" ? null : after.content;
    });
    const card = next.locator("[data-z30-card]").first();
    const menu = card.locator("[data-vmore]");
    await card.focus();
    await next.keyboard.press("Tab");
    assert.equal(await menu.evaluate(el => el === document.activeElement), true, "focus reaches the ⋯");
    assert.notEqual(await note(menu), '"Not available yet"');
    await next.keyboard.press("Enter");
    const items = next.locator("[data-menu-pop] [role=menuitem]");
    assert.deepEqual(await items.allInnerTexts(), ["Change type…"]);
    await next.keyboard.press("Enter");
    await next.locator('[data-menu-pop][aria-label="Change type"]').waitFor();
    assert.deepEqual(await items.allInnerTexts(), ["Web Capture", "Onscreen Placeholder", "Need to Find", "Visual Undefined"]);
    await next.keyboard.press("Escape");
    assert.equal(await next.locator("[data-menu-pop]").count(), 0);
    assert.equal(await menu.evaluate(el => el === document.activeElement), true, "Escape returns to the ⋯");
    await next.keyboard.press("Tab");
    const selected = card.locator('[data-frame][aria-pressed="true"]');
    const other = card.locator('[data-frame][aria-pressed="false"]');
    assert.equal(await selected.evaluate(el => el === document.activeElement), true,
      "focus reaches the selected framing next");
    assert.equal(await selected.getAttribute("tabindex"), "0");
    assert.equal(await other.getAttribute("tabindex"), "-1");
    for (const control of [selected, other]) {
      assert.notEqual(await note(control), '"Not available yet"');
      assert.equal(await control.isEnabled(), true);
    }
    await assertCards(next, expected, viewport);
    await next.evaluate(() => document.activeElement?.blur());
    assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
  },
  async beforeResize({ next }) {
    return next.locator("[data-z30-card]").first().elementHandle();
  },
  async resized({ next, viewport }, { expected }, handle) {
    await next.locator('[data-z30-card][data-df-variant="' + viewport + '"]').first().waitFor({ state: "attached" });
    assert.ok(await handle.evaluate(el => el.isConnected));
    await assertCards(next, expected, viewport);
  },
  async afterResize(_ctx, _state, handle) { await handle.dispose(); },
  async perViewportStates(ctx, state) {
    const { next, url, frame, viewport, saved, requests, origin, browser, server, inputs, staged, evidence } = ctx;
    const { expected, regions } = state;
    // Keep the producer measurements on the existing page and account.
    {
      const viewer = false;
      requests.length = 0;
      for (const reload of [false, true]) {
        if (reload) await next.reload();
        else await next.goto(url);
        await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
        await assertCards(next, expected, viewport, viewer);
        assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
      }
      assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
      for (const region of regions.filter(item => item.id.endsWith(".default"))) {
        assert.equal(await next.locator(region.app.selector).count(), 1);
        const result = await measureReference({ browser, server, inputs, staged, page: next, region, viewport });
        await writeFile(path.join(evidence, region.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
        console.log("Z30 seeded measurement:", JSON.stringify({ ...result, structure: {
          ...result.structure, differences: result.structure.differences.slice(0, 10),
        } }));
      }
    }
    await viewerEvidence(ctx, state);
    await next.goto(url);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  },
  async empty({ next }) { assert.equal(await next.locator("[data-z30-card]").count(), 0); },
  async denied({ denied }) { assert.equal(await denied.locator("[data-z30-card]").count(), 0); },
};
