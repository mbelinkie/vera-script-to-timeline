/* global document, URL */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { screenshotRegion } from "../visual-fidelity-capture.mjs";
import { measureReference } from "./measure-seed.mjs";
import { setupHeader, restoreHeader } from "./z10-header.measure-state.mjs";

const shellSelector = '#next-frame > [data-product-nav="1"]';

async function assertHeaderShell(page, viewport) {
  const shell = page.locator(shellSelector);
  assert.equal(await shell.count(), 1);
  await shell.and(page.locator('[data-df-variant="' + viewport + '"]')).waitFor();
  for (const id of ["next-z10-header", "next-z11-row2"]) {
    assert.equal(await page.locator("#" + id).count(), 1);
    assert.equal(await shell.locator(":scope > #" + id).count(), 1);
  }
  assert.deepEqual(await shell.evaluate(element => [...element.children].map(child => child.id)),
    ["next-z10-header", "next-z11-row2"]);
  const first = shell.locator("#next-z10-header > [data-topline1]");
  const second = shell.locator("#next-z11-row2 > [data-topline2]");
  assert.equal(await first.count(), 1);
  assert.equal(await second.count(), 1);
  await first.and(page.locator('[data-df-variant="' + viewport + '"]')).waitFor();
  await second.and(page.locator('[data-df-variant="' + viewport + '"]')).waitFor();
  const [nav, a, b, scroller] = await Promise.all([
    shell.boundingBox(), first.boundingBox(), second.boundingBox(),
    page.locator("#next-page-scroller").boundingBox(),
  ]);
  assert.ok(nav && a && b && scroller);
  assert.ok(a.width > 0 && b.width > 0 && a.height > 0 && b.height > 0);
  assert.ok(a.y >= nav.y && a.y + a.height <= b.y && b.y + b.height <= nav.y + nav.height);
  assert.ok(nav.y + nav.height <= scroller.y);
}

export default {
  id: "z10-header",
  async afterLoad({ next, saved, viewport, responses, origin, projectId, receipt, url }) {
    await assertHeaderShell(next, viewport);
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
  },
  async beforeResize({ next }) {
    return next.evaluateHandle(() => [
      document.getElementById("next-z10-header"),
      document.getElementById("next-z11-row2"),
    ]);
  },
  async resized({ next, viewport }, _state, anchors) {
    await assertHeaderShell(next, viewport);
    assert.equal(await anchors.evaluate(nodes => nodes.every(node =>
      node.isConnected && document.getElementById(node.id) === node)), true);
  },
  async afterResize(_context, _state, anchors) {
    await anchors.dispose();
  },
  async perViewportStates({ next, inputs, viewport, requests, url, browser, server, staged, evidence, origin }) {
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
      const expected = await setupHeader({ page: next, viewport, state });
      try {
        await assertHeaderShell(next, viewport);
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
        const result = { ...await measureReference({ browser, server, inputs, staged,
          page: next, region: headerRegion, viewport, fixture: state === "role-producer"
            ? "live seeded producer" : "synthetic state on saved seed" }), state };
        await writeFile(path.join(evidence, "z10-" + state + "-" + viewport + ".json"),
          JSON.stringify(result, null, 2) + "\n");
        console.log("Z10 seeded regional measurement:", JSON.stringify({ ...result,
          structure: { ...result.structure, differences: result.structure.differences.slice(0, 10) } }));
      } finally {
        // Restore the live receipt without another network read.
        await restoreHeader({ page: next, viewport });
      }
    }
    assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
  },
  async afterAllViewports({ next, requests, saved }) {
    const resizeHeader = next.locator("#next-z10-header [data-topline1]");
    const resizeRequests = requests.length;
    await next.setViewportSize({ width: 1280, height: 800 });
    await next.locator('#next-z10-header [data-df-variant="1280x800"]').waitFor();
    assert.equal(await resizeHeader.count(), 1);
    assert.equal(await resizeHeader.locator("[data-toptitle]").textContent(), saved.document.title);
    assert.equal(requests.length, resizeRequests, "resize uses the loaded receipt, not another request");
  },

  async denied({ denied }) {
    assert.equal(await denied.locator("[data-topline1]").count(), 0);
    assert.equal(await denied.locator(shellSelector).count(), 0);
  },
};
