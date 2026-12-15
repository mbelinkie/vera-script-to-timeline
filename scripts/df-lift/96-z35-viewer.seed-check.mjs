/* global document, getComputedStyle, URL */
import assert from "node:assert/strict";
import { eligibleVisualRow, projectReturnCards } from "../../packages/project-service-host/browser/next/z35-data.js";
import { assertReceipt, recordNextRequests, withViewerSession } from "./measure-seed.mjs";
import { z35RegionPrefix } from "./z35-visual-chrome.measure-state.mjs";

const owned = "[data-z35-return], [data-z35-addzone]";
const controls = "button, input, select, textarea, a[href], area[href], summary, iframe, object, embed, " +
  "audio[controls], video[controls], [tabindex], [contenteditable]:not([contenteditable='false']), " +
  "[role='button'], [role='link'], [role='menuitem'], [data-addvisual], [data-frame]";

export function expectedViewerRows(saved) {
  const blocks = saved.document.activeDraft.blocks;
  return blocks.filter(eligibleVisualRow).map(row => ({
    id: row.id,
    chips: projectReturnCards(row, blocks).cards.filter(card => card.compact).map(card => ({
      slot: card.slotId, start: card.startTokenIndex, end: card.endTokenIndexExclusive,
      kind: card.kind, framing: card.framing,
    })),
  }));
}

// The inventory covers every mounted row, plus a global ownership count to
// reject misplaced chrome and any hidden controls outside the expected cells.
export function assertViewerInventory(rows, expected, viewport, count, forbidden) {
  assert.deepEqual(rows.filter(row => row.zones.length).map(row => row.id), expected.map(row => row.id),
    "all saved eligible rows have a Viewer spacer in order");
  assert.equal(count, expected.reduce((sum, row) => sum + 1 + row.chips.length, 0));
  assert.equal(forbidden, 0, "Viewer chrome has no control, including hidden controls or programmatic focus targets");
  const byId = new Map(expected.map(row => [row.id, row]));
  for (const row of rows) {
    const wanted = byId.get(row.id);
    assert.deepEqual(row.chips.map(({ slot, start, end, kind, framing }) => ({ slot, start, end, kind, framing })),
      wanted?.chips ?? [], "saved return appearances: " + row.id);
    assert.equal(row.zones.length, wanted ? 1 : 0);
    for (const zone of row.zones) {
      assert.equal(zone.id, row.id);
      assert.equal(zone.bound, row.id);
      assert.equal(zone.last, true);
      assert.equal(zone.template, "z35-addzone-viewer");
      assert.equal(zone.variant, viewport);
      assert.ok(zone.visible);
    }
    for (const chip of row.chips) {
      assert.equal(chip.row, row.id);
      assert.equal(chip.template, "z35-return-viewer");
      assert.equal(chip.variant, viewport);
      assert.ok(chip.visible);
      if (chip.kind === "on_camera") {
        assert.equal(chip.pill, "Framing:" + (chip.framing === "tight" ? "Tight" : "Wide"));
      } else assert.equal(chip.pill, null);
    }
  }
}

async function inspectViewer(page, expected, viewport) {
  const rows = await page.locator('#z20-script > [data-z20-kind="row"] > [data-z20-mount="right"]').evaluateAll(cells =>
    cells.map(cell => {
      const attr = (node, key) => node.getAttribute(key);
      const shape = node => {
        const rect = node.getBoundingClientRect();
        return { template: attr(node, "data-df-lift"), variant: attr(node, "data-df-variant"),
          visible: rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility === "visible" };
      };
      const children = [...cell.children];
      return {
        id: attr(cell, "data-rowid"),
        zones: children.filter(node => node.hasAttribute("data-z35-addzone")).map(node => ({
          ...shape(node), id: attr(node, "data-z35-addzone"), bound: attr(node, "data-addzone"),
          last: children.at(-1) === node,
        })),
        chips: children.filter(node => node.hasAttribute("data-z35-return")).map(node => ({
          ...shape(node), row: attr(node, "data-z35-row"), slot: attr(node, "data-z35-slot"),
          start: Number(attr(node, "data-z35-start")), end: Number(attr(node, "data-z35-end")),
          kind: attr(node, "data-z35-kind"), framing: attr(node, "data-z35-framing"),
          pill: node.querySelector("[data-r32framing]")?.textContent.replace(/\s+/gu, "") ?? null,
        })),
      };
    }));
  const chrome = page.locator(owned);
  const forbidden = await chrome.evaluateAll((roots, selector) => roots.reduce((sum, root) =>
    sum + [root, ...root.querySelectorAll("*")].filter(node =>
      node.matches(selector) || node.tabIndex >= 0 || node.isContentEditable).length, 0), controls);
  assertViewerInventory(rows, expected, viewport, await chrome.count(), forbidden);
}

export function assertInertSnapshot(before, after) {
  assert.deepEqual(after, before, "Viewer interaction must not request, navigate or open a menu");
}

async function exerciseChips(page, traffic, verify) {
  const { requests, frames, settled } = traffic;
  let navigations = 0;
  const onNavigation = frame => { if (frame === page.mainFrame()) navigations++; };
  page.on("framenavigated", onNavigation);
  const snapshot = async () => ({
    url: page.url(), requests: requests.length, frames: frames.length, navigations,
    menus: await page.locator("[data-menu-pop], [data-addmenu]").count(),
  });
  const settle = settled;
  let phase = "scroll";
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent", event => {
    const { type, stack } = event.initiator;
    const caller = stack?.callFrames.slice(0, 5).map(f => [f.functionName, f.lineNumber]);
    console.log("[DEBUG-1555] read", phase, event.type, new URL(event.request.url).pathname, type, caller);
  });
  try {
    const chips = page.locator("[data-z35-return]");
    assert.ok(await chips.count() > 0, "the real seed contains a return chip");
    const count = await chips.count();
    for (let i = 0; i < count; i++) {
      const chip = chips.nth(i);
      const label = chip.getByText(/^↩ .* resumes$/u);
      assert.equal(await label.count(), 1, "click real visible chip text, not its insertion gap");
      phase = "scroll";
      await label.scrollIntoViewIfNeeded();
      await settle();
      const before = await snapshot();
      assert.equal(before.menus, 0);
      phase = "click";
      await label.click();
      await settle();
      assertInertSnapshot(before, await snapshot());
      assert.equal(await chip.evaluate(node => node.contains(document.activeElement)), false,
        "pointer does not focus the read-only chip");
      phase = "enter";
      await page.keyboard.press("Enter");
      await settle();
      assertInertSnapshot(before, await snapshot());
      assert.equal(await chip.evaluate(node => node.contains(document.activeElement)), false,
        "Enter does not focus the read-only chip");
      // Recheck the actual saved receipt and DOM before ending the interaction
      // window, so late traffic during the verification also fails the check.
      phase = "verify";
      await verify();
      assertInertSnapshot(before, await snapshot());
    }
  } finally { page.off("framenavigated", onNavigation); }
}

export default {
  id: "z35-viewer",
  setup({ saved, report, inputs }) {
    const expected = expectedViewerRows(saved);
    const first = expected.find(row => row.id === report.allRows.nrq30);
    assert.equal(first?.chips.length, 1);
    assert.equal(first.chips[0].kind, "on_camera");
    assert.equal(first.chips[0].framing, "tight");
    assert.equal(first.chips[0].start, 50);
    const regions = ["return", "addzone"].map(kind => {
      const region = inputs.regions.regions.find(item => item.id === z35RegionPrefix + kind + ".role-viewer");
      assert.equal(region?.state, "s03.role-viewer");
      return region;
    });
    return { expected, regions };
  },
  async afterLoad({ browser, viewer, origin, projectId, saved, readSaved, viewport, size, reload }, { expected, regions }) {
    await withViewerSession(browser, { viewer, origin, projectId, saved }, async session => {
      const page = await session.context.newPage();
      const start = Date.now();
      const elapsed = () => Date.now() - start;
      const traffic = recordNextRequests(page, session.origin);
      page.on("request", request => {
        if (["fetch", "font", "image"].includes(request.resourceType()))
          console.log("[DEBUG-1555] begin", elapsed(), request.resourceType(), new URL(request.url()).pathname);
      });
      for (const event of ["requestfailed", "requestfinished"]) page.on(event, request => {
        if (["fetch", "font", "image"].includes(request.resourceType()))
          console.log("[DEBUG-1555]", event, elapsed(), new URL(request.url()).pathname, request.failure()?.errorText);
      });
      page.on("response", response => {
        if (response.status() >= 400) console.log("[DEBUG-1555] response", elapsed(), response.status(), new URL(response.url()).pathname);
      });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      // Keep only path/method/status; never log cookies, headers, bodies or query strings.
      const pending = new Map(), failed = [], httpErrors = [];
      page.on("request", request => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
          pending.clear();
          failed.length = 0;
          httpErrors.length = 0;
        }
        pending.set(request, { method: request.method(), path: new URL(request.url()).pathname });
      });
      page.on("requestfinished", request => pending.delete(request));
      page.on("requestfailed", request => {
        const entry = pending.get(request);
        if (entry) failed.push(entry);
        pending.delete(request);
      });
      page.on("response", response => {
        const entry = pending.get(response.request());
        if (entry && response.status() >= 400) httpErrors.push({ ...entry, status: response.status() });
      });
      const diagnostics = () => JSON.stringify({ pending: [...pending.values()], failed, httpErrors });
      try {
        await page.setViewportSize(size);
        await page.goto(session.origin + "/next/?project=" + projectId);
        const verify = async () => {
          const receipt = await assertReceipt(page, projectId, saved);
          assert.equal(receipt.headerContext.mode, "account");
          assert.equal(receipt.headerContext.role, "viewer");
          await page.evaluate(() => document.fonts.ready);
          await page.locator("[data-z35-return]").first().waitFor({ timeout: 30_000 });
          await page.locator("[data-z35-addzone]").first().waitFor({ timeout: 30_000 });
          console.log("[DEBUG-1555] ready", elapsed(), diagnostics());
          await traffic.settled();
          await inspectViewer(page, expected, viewport);
          for (const region of regions) {
            const target = page.locator(region.app.selector);
            assert.equal(await target.count(), 1, region.id);
            assert.ok(await target.isVisible(), region.id);
          }
          const target = page.locator(regions[0].app.selector);
          assert.equal(await target.getAttribute("data-z35-framing"), "tight");
          assert.equal(await target.getByText("↩ OC resumes", { exact: true }).count(), 1);
        };
        await verify();
        if (reload) { await page.reload(); await verify(); }
        assert.ok(traffic.requests.every(req => req.method === "GET" && new URL(req.url).origin === session.origin));
        // Initial mount traffic is not an interaction; do not reset the recorder during a gesture.
        console.log("Z35 Viewer initial traffic diagnostics:", diagnostics());
        traffic.requests.length = 0;
        traffic.frames.length = 0;
        await exerciseChips(page, traffic, verify);
        assert.deepEqual(errors, []);
      } catch (error) {
        console.log("[DEBUG-1555] traffic", traffic.requests.map(r => [r.method, new URL(r.url).pathname]));
        console.error("Z35 Viewer failure diagnostics:", viewport, reload ? "reload" : "fresh", diagnostics());
        throw error;
      } finally { await page.close(); }
    });
    assert.deepEqual(await readSaved(), saved, "Viewer interaction leaves the producer's saved receipt unchanged");
    console.log("Z35 real Viewer inertness verified:", viewport, reload ? "reload" : "fresh");
  },
};
