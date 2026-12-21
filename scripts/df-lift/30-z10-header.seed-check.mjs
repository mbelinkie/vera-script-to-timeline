/* global document, URL, getComputedStyle */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { screenshotRegion } from "../visual-fidelity-capture.mjs";
import { measureReference } from "./measure-seed.mjs";
import { assertFocusRoute } from "./z81-focus-order.mjs";
import { headerFixtureKeys, headerFixtureFor, setupHeader, restoreHeader, syncFixtureIds, syncFixtureFor, setupSyncFixture, verifySyncFixture, verifyLongSyncFailed } from "./z10-header.measure-state.mjs";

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

async function assertPresentation(header, viewport, expected, retryExpected = false) {
  assert.equal(await header.count(), 1);
  assert.equal(await header.getAttribute("data-df-lift"), "z10-header-" + expected.template);
  assert.equal(await header.getAttribute("data-df-variant"), viewport);
  const title = header.locator("h1[data-toptitle]");
  assert.equal(await title.count(), 1);
  assert.equal(await title.textContent(), expected.title);
  assert.equal(await title.getAttribute("title"), expected.title);
  assert.equal(await header.locator("[data-chip]").textContent(), expected.role);
  assert.equal(await header.locator("[data-chip]").getAttribute("aria-label"), expected.roleLabel);
  assert.equal(await header.locator("[data-sync]").textContent(), expected.saveStatus);
  const retry = header.locator("[data-sync-retry]");
  assert.equal(await retry.count(), retryExpected ? 1 : 0);
  if (retryExpected) {
    assert.equal(await retry.textContent(), "Try again");
    assert.equal(await retry.getAttribute("aria-disabled"), "true");
    assert.ok(await retry.isVisible());
  }
  if (expected.saveStatus === "Sync failed") {
    assert.equal(await header.locator("[data-sync]").evaluate(status =>
      getComputedStyle(status.parentElement.querySelector(':scope > [aria-hidden="true"]')).backgroundColor),
    "rgb(224, 122, 122)");
  }
  const presence = header.locator("[data-pres]");
  assert.equal(await presence.count(), expected.presence ? 1 : 0);
  if (expected.presence) {
    assert.equal(await presence.getAttribute("aria-label"), expected.presence.label);
    assert.equal(await presence.getAttribute("title"), expected.presence.label);
    assert.equal(await presence.textContent(), expected.presence.initials +
      (viewport === "1280x800" ? expected.presence.label : ""));
  }
  for (const selector of ["a[data-vera-home]", "a[data-mode=research]", "a[data-mode=authoring]",
    "button[data-report]", "button[data-gear]", "button[data-vs-btn]", "button[data-acct-btn]"]) {
    const control = header.locator(selector);
    assert.equal(await control.count(), 1, selector);
    assert.ok(await control.isVisible(), selector);
  }
  assert.equal(await header.locator("[data-vera-home]").getAttribute("aria-label"), "VERA home");
  assert.equal(await header.locator("[data-modeswitch]").getAttribute("aria-label"), "Mode");
  assert.equal(await header.locator("[data-mode=research]").textContent(), "Research");
  assert.equal(await header.locator("[data-mode=authoring]").textContent(), "Authoring");
  assert.equal(await header.locator("[data-mode=authoring]").getAttribute("aria-current"),
    expected.authoringUnavailable ? "false" : "page");
  assert.notEqual(await header.locator("[data-mode=research]").getAttribute("aria-current"), "page");
  assert.equal(await header.locator("[data-report]").getAttribute("aria-label"), "Report a problem");
  assert.equal(await header.locator("[data-report]").getAttribute("aria-disabled"), null);
  assert.equal(await header.locator("[data-gear]").getAttribute("aria-label"), "Project settings");
  assert.equal(await header.locator("[data-gear]").getAttribute("title"), "Project settings");
  const account = header.locator("[data-acct-btn]");
  assert.equal(await account.getAttribute("aria-label"), expected.account);
  assert.equal(await account.getAttribute("title"), expected.account);
  assert.equal(await account.textContent(), expected.accountInitials +
    (viewport === "1280x800" ? expected.account : "") + "▾");
  assert.equal(await header.locator("[data-r35suite-btn], [data-r35proj-btn], [data-r32pres]").count(), 0);
  assert.doesNotMatch(await header.textContent(), /Alex Rivera|alex@harborlights|Jonah edited|Timeline project|Script to Timeline|\bMembers\b|\d+ members?\b/);
}

async function assertInertControls(header, live = false, retryExpected = false) {
  assert.equal(await header.locator("a").count(), 3);
  assert.equal(await header.locator("button").count(), retryExpected ? 5 : 4);
  // Report stays live in fixtures; the mounted row also enables gear, View settings and account.
  if (live) {
    const gear = header.locator("[data-gear]");
    assert.equal(await gear.getAttribute("aria-disabled"), null);
    assert.equal(await gear.getAttribute("aria-expanded"), "false");
    assert.equal(await gear.getAttribute("aria-controls"), "highlight-appearance-dialog");
  }
  if (live) {
    const view = header.locator("[data-vs-btn]");
    assert.equal(await view.getAttribute("aria-disabled"), null);
    assert.equal(await view.getAttribute("aria-controls"), "r33-view");
    const account = header.locator("[data-acct-btn]");
    assert.equal(await account.getAttribute("aria-disabled"), null);
    assert.equal(await account.getAttribute("aria-controls"), "tl-account");
  }
  const selector = "a,button:not([data-report])" + (live ? ":not([data-gear]):not([data-vs-btn]):not([data-acct-btn])" : "");
  for (const control of await header.locator(selector).all()) {
    assert.equal(await control.getAttribute("aria-disabled"), "true");
    for (const attr of ["href", "aria-controls", "aria-describedby", "onclick"]) {
      if (attr !== "aria-describedby") assert.equal(await control.getAttribute(attr), null);
    }
    if (await control.evaluate(element => element.tagName) === "BUTTON") {
      assert.equal(await control.getAttribute("type"), "button");
    } else {
      assert.equal(await control.getAttribute("role"), "link");
      assert.equal(await control.getAttribute("tabindex"), "0");
    }
    await control.evaluate(element => element.click());
    await control.press("Enter");
    await control.press("Escape");
    assert.equal(await control.getAttribute("aria-describedby"), null);
  }
}

export default {
  id: "z10-header",
  async afterLoad({ next, saved, viewport, responses, origin, projectId, receipt, url, requests, reload }) {
    await assertHeaderShell(next, viewport);
    const header = next.locator("#next-z10-header [data-topline1]");
    assert.equal(await header.count(), 1);
    assert.equal(await next.locator("#next-status").innerText(), "");
    const expected = await setupHeader({ page: next, viewport, state: "role-producer" });
    assert.equal(expected.title, saved.document.title);
    assert.equal(expected.role, "Producer");
    assert.equal(expected.saveStatus, "Saved");
    assert.equal(expected.presence, null);
    await assertPresentation(header, viewport, expected);
    const rosterResponse = responses.find((res) =>
      res.url === origin + "/authoring/projects/" + projectId + "/members" && res.status === 200);
    assert.ok(rosterResponse, "actual authorized roster response");
    const roster = await rosterResponse.response.json();
    assert.equal(roster.projectId, projectId);
    assert.ok(roster.members.length > 0);
    assert.equal(receipt.headerContext.memberCount, roster.members.length);
    const before = requests.length;
    await assertInertControls(header, true);
    await next.mouse.move(1, 1);
    const headerStop = (selector, role, name, disabled) =>
      ({ locator: header.locator(selector), role, name, disabled, outline: true });
    await assertFocusRoute(next, [
      headerStop("[data-vera-home]", "link", "VERA home", true),
      headerStop("[data-mode=research]", "link", "Research", true),
      headerStop("[data-mode=authoring]", "link", "Authoring", true),
      headerStop("[data-report]", "button", "Report a problem", false),
      headerStop("[data-gear]", "button", "Project settings", false),
      headerStop("[data-vs-btn]", "button", "View settings", false),
      headerStop("[data-acct-btn]", "button", expected.account, false),
    ], "Z10 saved Producer header " + viewport + (reload ? " reload" : " initial"));
    await header.locator("[data-vera-home]").evaluate(element => element.blur());
    assert.equal(requests.length, before, "inert controls make no requests");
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
  async perViewportStates({ next, inputs, viewport, requests, url, browser, server, staged, evidence, origin, saved }) {
    // Measure the actual mounted row, not an isolated template or a
    // screenshot substituted for product content. Non-live states are
    // explicit synthetic fixtures derived from the real saved receipt.
    for (const state of headerFixtureKeys) {
      const headerRegion = inputs.regions.regions.find((item) =>
        item.id === "s03.dfz-z10.header-row1." + state);
      assert.ok(headerRegion && (headerRegion.status === "pending" ||
        (state === "long-sync-failed" && headerRegion.status === "locked")));
      assert.equal(headerRegion.design.selector, "[data-topline1]");
      assert.equal(headerRegion.app.selector, "#next-z10-header [data-topline1]");
      const entry = headerFixtureFor(headerRegion);
      assert.ok(entry, "exact r3 region/state mapping");
      const header = next.locator(headerRegion.app.selector);
      const expected = await setupHeader({ page: next, viewport, state });
      try {
        await assertHeaderShell(next, viewport);
        assert.equal(expected.template, entry.template);
        assert.equal(expected.title, ["long-title", "long-sync-failed", "researcher-long-sync"].includes(state) ? saved.document.title.repeat(8) : saved.document.title);
        assert.equal(expected.role, ["role-producer", "presence-jonah"].includes(state) ? "Producer"
          : ["role-viewer", "made-viewer"].includes(state) ? "Viewer · read only"
            : ["role-researcher", "researcher-long-sync"].includes(state) ? "Researcher · read only" : "Editor");
        const statuses = { "sync-offline": "Offline · changes kept here", "sync-hold": "Checking before saving",
          "role-viewer": "", "made-viewer": "", "role-researcher": "", "authoring-gated": "",
          "long-sync-failed": "Sync failed", "researcher-long-sync": "Sync failed" };
        assert.equal(expected.saveStatus, statuses[state] ?? "Saved");
        assert.deepEqual(expected.presence, ["presence-jonah", "long-sync-failed"].includes(state)
          ? { label: "Synthetic participant activity", initials: "SP" } : null);
        const retryExpected = state === "long-sync-failed";
        await assertPresentation(header, viewport, expected, retryExpected);
        if (retryExpected) await verifyLongSyncFailed({ page: next, viewport, selector: headerRegion.app.selector });
        const box = await header.boundingBox();
        assert.ok(box && box.width > 0 && box.height > 0);
        const before = requests.length;
        await assertInertControls(header, state === "role-producer", retryExpected);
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
            ? "live seeded producer" : "synthetic state on saved seed" }), state,
          designState: headerRegion.state, template: expected.template, presence: expected.presence };
        await writeFile(path.join(evidence, "z10-" + state + "-" + viewport + ".json"),
          JSON.stringify(result, null, 2) + "\n");
        console.log("Z10 seeded regional measurement:", JSON.stringify({ ...result,
          structure: { ...result.structure, differences: result.structure.differences.slice(0, 10) } }));
      } finally {
        // Restore the live receipt without another network read.
        await restoreHeader({ page: next, viewport });
        const live = await setupHeader({ page: next, viewport, state: "role-producer" });
        await assertPresentation(header, viewport, live);
      }
    }
    for (const id of syncFixtureIds) {
      const region = inputs.regions.regions.find(item => item.id === id);
      const entry = syncFixtureFor(region);
      assert.ok(entry && region.status === "pending", id);
      const before = requests.length;
      try {
        await setupSyncFixture({ page: next, viewport, entry });
        await verifySyncFixture({ page: next, viewport, entry });
        if (entry.key === "retry") {
          const button = next.locator(region.app.selector);
          await button.evaluate(element => element.click());
          await button.press("Enter");
          await button.evaluate(element => element.blur());
        }
        const result = await measureReference({ browser, server, inputs, staged,
          page: next, region, viewport, fixture: entry.key === "saved"
            ? "live acknowledged writer" : "synthetic scoped save presentation" });
        await verifySyncFixture({ page: next, viewport, entry });
        assert.equal(requests.length, before, "status comparison cannot write the seed");
        await writeFile(path.join(evidence, "z10-save-" + entry.key + "-" + viewport + ".json"),
          JSON.stringify(result, null, 2) + "\n");
      } finally {
        await restoreHeader({ page: next, viewport });
        const live = await setupHeader({ page: next, viewport, state: "role-producer" });
        await assertPresentation(next.locator("#next-z10-header [data-topline1]"), viewport, live);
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
