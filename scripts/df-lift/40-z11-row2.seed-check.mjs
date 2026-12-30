/* global document, getComputedStyle, URL, fetch, AbortController */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { screenshotRegion } from "../visual-fidelity-capture.mjs";
import { assertReceipt, holdCommentRefresh, measureReference, recordNextRequests, withViewerSession } from "./measure-seed.mjs";
import { withMeasurementState } from "./measure-region.mjs";
import { stateHook } from "./z11-row2.measure-state.mjs";
import { assertFocusRoute } from "./z81-focus-order.mjs";

const row2States = ["default", "role-producer", "role-viewer", "stash", "comments"];
const row2Selector = "#next-z11-row2 > [data-topline2]";

const tabs = { "data-foot-btn": "library", "data-stash-btn": "stash", "data-cmt-view-btn": "comments" };
const openTab = (state) => state === "stash" || state === "comments" ? state : "library";
const note = (button) => button.evaluate((element) => {
  const after = getComputedStyle(element, "::after");
  return { display: after.display, content: after.content };
});

export async function assertSeededViewerComments(row) {
  const button = row.locator("button[data-cmt-view-btn]");
  assert.equal(await row.locator("[data-cmt-view-btn]").count(), 1, "seeded Viewer must have one Comments marker");
  assert.equal(await button.count(), 1, "seeded Viewer must have one Comments button");
  assert.equal(await button.getAttribute("data-z11-tab"), "comments", "seeded Viewer Comments must be wired");
  assert.equal(await button.getAttribute("data-z11-unwired"), null, "seeded Viewer Comments must not be unwired");
}

async function assertRow2(page, state, viewport, viewerCounts = null) {
  const row = page.locator(row2Selector);
  await row.waitFor();
  assert.equal(await row.count(), 1);
  assert.equal(await row.getAttribute("data-df-variant"), viewport);
  const role = await page.evaluate(async () => (await import("/next/app.js")).currentProject()?.headerContext?.role);
  assert.equal(role, state === "role-viewer" ? "viewer" : "producer", "real enrolled role");
  assert.equal(await row.getAttribute("data-df-lift"), "z11-row2-" + (state === "default" ? "role-producer" : state));
  // The Viewer inventory comes from its own authorized receipt/catalog, not the Producer fixture totals.
  if (state === "role-viewer") {
    assert.ok(viewerCounts, "Viewer must supply its authorized counts");
    // This state is checked only with the enrolled seed's active Viewer account.
    await assertSeededViewerComments(row);
  }
  const counts = viewerCounts ?? { stash: 8, library: { quotes: 4, clips: 10 }, comments: null };
  const stash = counts.stash;
  assert.equal(await row.locator("[data-stash-btn] span").last().innerText(), stash === null ? "—" : String(stash));
  const stashLabel = stash === null ? "Stash, count unavailable." : "Stash, " + stash + (stash === 1 ? " item." : " items.");
  assert.ok((await row.locator("[data-stash-btn]").getAttribute("aria-label")).startsWith(stashLabel + " "));
  const badge = row.locator("[data-fpcount]");
  const library = counts.library;
  if (library === null) {
    assert.equal(await badge.count(), 0);
    assert.match(await row.locator("[data-foot-btn]").getAttribute("aria-label"), /^Library, count unavailable\. /);
  } else {
    const total = library.quotes + library.clips;
    assert.equal(await badge.innerText(), String(total));
    const label = total === 0 ? "Library, empty." : "Library, " + library.quotes + " quotes and " + library.clips + " clips.";
    assert.ok((await row.locator("[data-foot-btn]").getAttribute("aria-label")).startsWith(label + " "));
  }
  assert.equal(await row.locator("[data-cxpend]").innerText(), "—");
  assert.equal(await row.locator("[data-cmt-view-btn] span").last().innerText(),
    counts.comments === null ? "—" : String(counts.comments));
  const commentsLabel = counts.comments === null ? "Comments, count unavailable." : "Comments, " + counts.comments + " active.";
  assert.ok((await row.locator("[data-cmt-view-btn]").getAttribute("aria-label")).startsWith(commentsLabel + " "));
  // The enrolled Viewer can open Comments and read-only Stash.
  for (const [marker, tab] of Object.entries(tabs)) {
    const button = row.locator("[" + marker + "]");
    assert.equal(await button.getAttribute("aria-pressed"), String(tab === openTab(state)));
    const wired = state === "role-viewer" ? ["comments", "stash"].includes(tab) : tab !== openTab(state);
    assert.equal(await button.getAttribute("data-z11-tab"), wired ? tab : null);
  }
  assert.equal(await row.locator("[data-undo]").count(), state === "role-viewer" ? 0 : 1);
  assert.equal(await row.locator("[data-otosort]").count(), state === "role-viewer" ? 0 : 1);
  assert.equal(await row.locator("[data-r32build-btn]").innerText(), state === "role-viewer" ? "Build results" : "Build");
  const controls = await row.locator("button").evaluateAll((buttons) => buttons.map((button) => ({
    type: button.type, tabIndex: button.tabIndex, tab: button.hasAttribute("data-z11-tab"),
    unwired: button.hasAttribute("data-z11-unwired"),
    disabled: button.getAttribute("aria-disabled"), undo: button.hasAttribute("data-undo"),
    menu: button.hasAttribute("data-undomenu"), history: button.hasAttribute("data-r32hist-btn"),
    prompter: button.hasAttribute("data-prompter-btn"), takes: button.hasAttribute("data-takesbtn"), sort: button.hasAttribute("data-z56-sort"),
  })));
  assert.ok(controls.length > 0);
  for (const control of controls) {
    assert.equal(control.type, "button");
    assert.equal(control.tabIndex, 0);
    // DF-50: a writable session's Undo and its ▾ menu are wired (neither a tab nor unwired); z50-typing checks them.
    // DF-56: Sort rows is wired too; z56-sorting checks it.
    assert.notEqual(control.tab, control.unwired || control.undo || control.menu || control.sort || control.history || control.prompter || control.takes);
    if (control.history || control.prompter || control.takes) assert.equal(control.unwired, false);
    assert.equal(control.disabled, control.undo ? "true" : null);
  }
  const history = row.locator("button[data-r32hist-btn]");
  assert.equal(await history.count(), 1);
  assert.equal(await history.getAttribute("data-z11-unwired"), null);
  // Unwired controls do nothing, and their note shows only on hover or focus.
  const unwired = row.locator("button[data-z11-unwired]");
  const before = await row.innerHTML();
  const url = page.url();
  await unwired.evaluateAll((buttons) => buttons.forEach((button) => button.click()));
  for (const button of await unwired.all()) {
    assert.equal((await note(button)).display, "none");
    await button.hover();
    assert.deepEqual(await note(button), { display: "block", content: '"Not available yet"' });
    await page.mouse.move(1, 1);
    assert.equal((await note(button)).display, "none");
    await button.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
  }
  await row.evaluate((element) => {
    const focused = element.ownerDocument.activeElement;
    if (element.contains(focused)) focused.blur();
  });
  assert.equal(await row.innerHTML(), before);
  assert.equal(page.url(), url);
  const box = await row.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, "whole row visible");
}

// Keyboard focus shows the note too (focus-visible needs a real Tab press).
async function assertKeyboardNote(page) {
  // The first unwired control (a writable session's Undo is wired, DF-50).
  const first = page.locator(row2Selector + " button[data-z11-unwired]").first();
  await first.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  assert.equal(await first.evaluate((element) => element === element.ownerDocument.activeElement), true);
  assert.deepEqual(await note(first), { display: "block", content: '"Not available yet"' });
  await first.evaluate((element) => element.blur());
}

// A tab opens its panel at the same project; the panels read the same address.
async function assertTabs(page, url, frame) {
  await page.goto(url);
  await page.locator(frame + '[data-state="ready"]').waitFor();
  for (const [marker, tab] of [["data-stash-btn", "stash"], ["data-cmt-view-btn", "comments"], ["data-foot-btn", "library"]]) {
    await Promise.all([page.waitForURL((next) => tab === "library" ? !next.searchParams.has("panel") :
      next.searchParams.get("panel") === tab), page.locator(row2Selector + " [" + marker + "]").click()]);
    await page.locator(frame + '[data-state="ready"]').waitFor();
    assert.equal(new URL(page.url()).searchParams.get("project"), new URL(url).searchParams.get("project"));
    assert.equal(await page.locator(row2Selector + " [" + marker + "]").getAttribute("aria-pressed"), "true");
  }
  // From the keyboard, focus stays on the tab that was opened, as on r36's single page.
  for (const [marker, tab] of [["data-stash-btn", "stash"], ["data-foot-btn", "library"]]) {
    const button = page.locator(row2Selector + " [" + marker + "]");
    await button.focus();
    await Promise.all([page.waitForURL((next) => tab === "library" ? !next.searchParams.has("panel") :
      next.searchParams.get("panel") === tab), page.keyboard.press("Enter")]);
    await page.locator(frame + '[data-state="ready"]').waitFor();
    assert.equal(await button.evaluate((element) => element === document.activeElement &&
      getComputedStyle(element).outlineStyle), "solid", tab + " keeps keyboard focus and its ring");
  }
}

// #1982: opening another view never loads the page, and the script stays where the writer left it.
async function assertInPlace(page, url, frame) {
  await page.goto(url);
  await page.locator(frame + '[data-state="ready"]').waitFor();
  const navigations = [];
  const onRequest = request => { if (request.isNavigationRequest()) navigations.push(request.url()); };
  const scroller = page.locator("#next-page-scroller");
  const top = () => scroller.evaluate(node => node.scrollTop);
  await scroller.evaluate(node => { node.scrollTop = 3000; });
  const at = await top();
  assert.equal(at, 3000, "the seeded script is long enough to scroll");
  page.on("request", onRequest);
  try {
    for (const key of [null, "Enter"]) {
      const press = async (marker, arrived) => {
        const button = page.locator(row2Selector + " [" + marker + "]");
        await (key === null ? button.click() : button.press(key));
        await page.locator(row2Selector + " " + arrived).waitFor();
        await page.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
        assert.deepEqual(navigations, [], marker + " made no navigation request");
      };
      for (const marker of ["data-stash-btn", "data-cmt-view-btn", "data-foot-btn"]) {
        await press(marker, "[" + marker + '][aria-pressed="true"]');
        assert.equal(await top(), at, marker + " keeps the place in the script");
      }
      await press("data-otosort", "[data-oback]");
      await press("data-oback", "[data-otosort]");
      assert.equal(await top(), at, "Back to script returns to the same place");
      assert.equal(page.url(), url);
    }
  } finally { page.off("request", onRequest); }
}

async function assertViewerReceipt(page, { projectId, saved }) {
  const receipt = await assertReceipt(page, projectId, saved);
  assert.equal(receipt.headerContext?.role, "viewer");
  assert.equal(receipt.headerContext?.mode, "account");
  assert.equal(await page.locator("#next-side-panel > [data-fpanel]").count(), 1);
  assert.equal(await page.locator("#next-side-panel > [data-cmt-stash], #next-side-panel[data-z45-comments-panel]").count(), 0);
}

async function viewerCounts(page) {
  return page.evaluate(async () => {
    const { currentProject } = await import("/next/app.js");
    const { authorizedQuoteCatalog } = await import("/next/z42-catalog.js");
    const { row2Counts } = await import("/next/z11-row2-data.js");
    const receipt = currentProject();
    const controller = new AbortController();
    const quotes = await authorizedQuoteCatalog(receipt, (url, options) => fetch(url, options), "", controller.signal, () => currentProject() === receipt);
    return row2Counts(receipt, quotes);
  });
}

async function checkViewer({ browser, viewer, origin, projectId, saved, readSaved, inputs, server, staged, evidence }) {
  const region = inputs.regions.regions.find(item => item.id === "s03.dfz-z11-header-row2.role-viewer");
  assert.ok(region && ["pending", "locked"].includes(region.status));
  await withViewerSession(browser, { viewer, origin, projectId, saved }, async session => {
    const page = await session.context.newPage();
    await holdCommentRefresh(page);
    const traffic = recordNextRequests(page, session.origin);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const address = new URL("/next/", session.origin);
    address.searchParams.set("project", projectId);
    const plan = stateHook.plan(region, { role: session.role });
    assert.ok(plan);
    assert.deepEqual(plan.query, {});
    const verifyTraffic = () => {
      assert.ok(traffic.requests.every(req => req.method === "GET" && new URL(req.url).origin === session.origin));
      assert.deepEqual(errors, []);
    };
    const verify = async (viewport, counts) => {
      await assertViewerReceipt(page, { projectId, saved });
      assert.equal(counts.stash, 8, "same saved Stash as Producer");
      const before = traffic.requests.length;
      await assertRow2(page, "role-viewer", viewport, counts);
      assert.equal(traffic.requests.length, before, "inert Viewer controls make no requests");
      await assertViewerReceipt(page, { projectId, saved });
      verifyTraffic();
    };
    try {
      for (const [viewport, { width, height }] of Object.entries(VIEWPORTS)) {
        await page.setViewportSize({ width, height });
        await page.goto(address.href);
        await assertViewerReceipt(page, { projectId, saved });
        await traffic.settled();
        const counts = await viewerCounts(page);
        await verify(viewport, counts);
        await page.reload();
        await assertViewerReceipt(page, { projectId, saved });
        await traffic.settled();
        assert.deepEqual(await viewerCounts(page), counts, "Viewer count projection survives reload");
        await verify(viewport, counts);
        await assertKeyboardNote(page);
        const beforeResize = traffic.requests.filter(req => req.url.includes("/authoring/")).length;
        const other = Object.keys(VIEWPORTS).find(name => name !== viewport);
        for (const size of [other, viewport]) {
          const { width, height } = VIEWPORTS[size];
          await page.setViewportSize({ width, height });
          await page.locator(row2Selector + '[data-df-variant="' + size + '"]').waitFor();
          await verify(size, counts);
        }
        assert.equal(traffic.requests.filter(req => req.url.includes("/authoring/")).length, beforeResize);
        const result = await withMeasurementState(plan, { page, viewport }, () => measureReference({
          browser, server, inputs, staged, page, region, viewport, fixture: plan.label,
        }));
        await page.evaluate(() => document.fonts.ready);
        const first = await screenshotRegion(page, region.app.selector);
        await page.waitForTimeout(250);
        assert.ok(first.equals(await screenshotRegion(page, region.app.selector)), "seeded Viewer row settles");
        await assertViewerReceipt(page, { projectId, saved });
        verifyTraffic();
        assert.deepEqual(await readSaved(), saved);
        await writeFile(path.join(evidence, region.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
        console.log("Seeded Z11 regional measurement:", JSON.stringify(result));
        // Active account Viewers may navigate Comments, then return to Library.
        const row = page.locator(row2Selector);
        const comments = row.locator("[data-cmt-view-btn]");
        const library = row.locator("[data-foot-btn]");
        const commentsUrl = new URL(address);
        commentsUrl.searchParams.set("panel", "comments");
        for (const key of [null, "Enter", "Space"]) {
          await Promise.all([page.waitForURL(commentsUrl.href), key === null ? comments.click() : comments.press(key)]);
          const receipt = await assertReceipt(page, projectId, saved);
          assert.equal(receipt.headerContext?.mode, "account");
          assert.equal(receipt.headerContext?.role, "viewer");
          assert.equal(await row.getAttribute("data-df-variant"), viewport);
          assert.equal(await row.getAttribute("data-z11-viewer-comments"), "");
          assert.equal(await comments.getAttribute("aria-pressed"), "true");
          assert.equal(await library.getAttribute("aria-pressed"), "false");
          assert.equal(await library.getAttribute("data-z11-tab"), "library");
          assert.equal(await row.locator("[data-stash-btn]").getAttribute("data-z11-tab"), "stash");
          assert.equal(await row.locator("[data-undo], [data-undomenu], [data-otosort], [data-z56-sort]").count(), 0);
          assert.ok(await page.locator("#next-side-panel[data-z45-comments-panel]").isVisible());
          await Promise.all([page.waitForURL(address.href), key === null ? library.click() : library.press(key)]);
          await verify(viewport, counts);
          assert.deepEqual(await readSaved(), saved);
        }
        // Stash is readable; a forged editing role must never restore write controls.
        for (const query of ["panel=stash", "role=producer&panel=stash", "panel=stash&stash-view=script"]) {
          await page.goto(address.href + "&" + query);
          const receipt = await assertReceipt(page, projectId, saved);
          assert.equal(receipt.headerContext?.role, "viewer");
          assert.equal(receipt.headerContext?.mode, "account");
          assert.equal(await page.locator("#next-side-panel > [data-fpanel]").count(), 0);
          assert.equal(await page.locator("#next-side-panel [data-more], #next-side-panel [data-xrestore], #next-side-panel [data-addsec], [data-undo], [data-otosort]").count(), 0);
          assert.equal(await row.getAttribute("data-z11-viewer-stash"), "");
          assert.ok(await page.locator(query.includes("stash-view") ? '[data-df-family="z68-extras"]' : '[data-cmt-stash]').isVisible());
          await traffic.settled();
          assert.deepEqual(await readSaved(), saved);
        }
        await page.goto(address.href);
        await verify(viewport, counts);
      }
    } finally { await page.close(); }
  });
  assert.deepEqual(await readSaved(), saved, "Viewer never changes the saved head");
}

export default {
  id: "z11-row2",
  async afterLoad({ next, viewport, url, reload }) {
    await assertRow2(next, "default", viewport);
    await next.mouse.move(1, 1);
    const stop = (marker, name, disabled) => ({
      locator: next.locator(row2Selector + " [" + marker + "]"), role: "button", name, disabled, outline: true,
    });
    // The seeded Producer's counts are independently checked in assertRow2.
    // Build's hover/focus-only unavailable hint is exercised there as well.
    await assertFocusRoute(next, [
      stop("data-undo", "Nothing to undo in this session", true),
      stop("data-undomenu", "Show recent actions", false),
      stop("data-otosort", "Sort rows", false),
      stop("data-r32hist-btn", "History", false),
      stop("data-cxbtn", "Show contributions, count unavailable. Shows the contributions bar."),
      stop("data-takesbtn", "Presenter takes", false),
      stop("data-foot-btn", "Library, 4 quotes and 10 clips. Closes the library panel."),
      stop("data-stash-btn", "Stash, 8 items. Opens Stash in the sidebar."),
      stop("data-cmt-view-btn", "Comments, count unavailable. Opens the sidebar."),
    ], "Z11 Producer Library toolbar " + viewport + (reload ? " reload" : " initial"));
    await next.locator(row2Selector + " [data-undo]").evaluate(element => element.blur());
    await assertKeyboardNote(next);
    assert.equal(next.url(), url);
  },
  async afterAllViewports({ next, inputs, url, requests, saved, origin, browser, server, staged, evidence, frame, viewer, projectId, readSaved }) {
    // Use the same real enrolled Producer and saved receipt. Default and
    // role-producer are both the normal Library landing; no role override.
    // Viewer chrome is verified separately against its own account and traffic recorder.
    for (const state of row2States.filter((name) => name !== "role-viewer")) {
      const rowRegion = inputs.regions.regions.find((item) =>
        item.id === "s03.dfz-z11-header-row2." + state);
      assert.ok(rowRegion);
      assert.ok(["pending", "locked"].includes(rowRegion.status));
      const plan = stateHook.plan(rowRegion, { role: "producer" });
      assert.ok(plan, state);
      const address = new URL(url);
      for (const [key, value] of Object.entries(plan.query)) address.searchParams.set(key, value);
      const stateUrl = address.href;
      for (const [viewport, { width, height }] of Object.entries(VIEWPORTS)) {
        await next.setViewportSize({ width, height });
        requests.length = 0;
        await next.goto(stateUrl);
        await next.locator(frame + '[data-state="ready"]').waitFor();
        await assertRow2(next, state, viewport);
        await next.reload();
        await next.locator(frame + '[data-state="ready"]').waitFor();
        await assertRow2(next, state, viewport);
        assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
        const other = Object.keys(VIEWPORTS).find((name) => name !== viewport);
        const { width: otherWidth, height: otherHeight } = VIEWPORTS[other];
        const beforeResize = requests.filter((req) => req.url.includes("/authoring/")).length;
        await next.setViewportSize({ width: otherWidth, height: otherHeight });
        await next.locator(row2Selector + '[data-df-variant="' + other + '"]').waitFor();
        await assertRow2(next, state, other);
        await next.setViewportSize({ width, height });
        await next.locator(row2Selector + '[data-df-variant="' + viewport + '"]').waitFor();
        await assertRow2(next, state, viewport);
        assert.equal(requests.filter((req) => req.url.includes("/authoring/")).length, beforeResize);
        assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
        assert.equal(await next.locator(rowRegion.app.selector).count(), 1);
        // Use the exact manifest crop, state setup, and existing unmasked comparators.
        const result = await withMeasurementState(plan, { page: next, viewport }, () => measureReference({ browser, server, inputs, staged,
          page: next, region: rowRegion, viewport, fixture: plan.label }));
        // Retain the strict consecutive-paint assertion in addition to shared settling.
        await next.evaluate(() => document.fonts.ready);
        const appFirst = await screenshotRegion(next, rowRegion.app.selector);
        await next.waitForTimeout(250);
        assert.ok(appFirst.equals(await screenshotRegion(next, rowRegion.app.selector)), "seeded row settles");
        await writeFile(path.join(evidence, rowRegion.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
        console.log("Seeded Z11 regional measurement:", JSON.stringify(result));
      }
    }
    for (const [query, state, panelSelector] of [
      ["panel=administrator", "default", "#next-side-panel > [data-fpanel]"],
      ["panel=role-viewer", "default", "#next-side-panel > [data-fpanel]"],
      ["panel=role-producer", "default", "#next-side-panel > [data-fpanel]"],
      ["role=viewer", "default", "#next-side-panel > [data-fpanel]"],
      ["role=viewer&panel=comments", "comments", "#next-side-panel[data-z45-comments-panel]"],
      ["role=administrator&panel=stash", "stash", "#next-side-panel > [data-cmt-stash]"],
    ]) {
      await next.goto(url + "&" + query);
      await next.locator(frame + '[data-state="ready"]').waitFor();
      await assertRow2(next, state, Object.keys(VIEWPORTS).at(-1));
      assert.equal(await next.locator(panelSelector).count(), 1, query);
      assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
    }
    assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
    await assertTabs(next, url, frame);
    await assertInPlace(next, url, frame);
    assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
    await checkViewer({ browser, viewer, origin, projectId, saved, readSaved, inputs, server, staged, evidence });
  },

  async denied({ denied }) {
    assert.equal(await denied.locator("[data-topline2]").count(), 0);
  },
  async deniedVariants({ denied, url, frame, assertDenied }) {
    for (const query of ["panel=stash", "panel=comments", "panel=role-producer", "panel=role-viewer",
      "role=producer", "role=producer&panel=stash", "role=producer&panel=comments"]) {
      await denied.goto(url + "&" + query);
      await denied.locator(frame + '[data-state="error"]').waitFor();
      await assertDenied(denied);
      assert.equal(await denied.locator(row2Selector).count(), 0, query);
    }
  },
};
