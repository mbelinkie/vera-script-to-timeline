import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";
import { loadFidelityInputs, VIEWPORTS } from "../visual-fidelity.mjs";
import { assertUnique, discoverStateHooks, formatMeasurement, isViewerState, measureCapturedRegion,
  measurePairs, resolveState, revealWhole, selectPairs, unreachableReason, withMeasurementState } from "./measure-region.mjs";
import { assertReceipt, createFixtureSelector, measureReference, requiredRoleAccount, requestedRoleAccounts, withRoleAccountSession } from "./measure-seed.mjs";
import { headerRoleAccount } from "./z10-header.measure-state.mjs";
import { provisionZ68EmptyFixture, provisionZ68Fixture } from "./z68-extras-fixture.mjs";

const sizes = Object.keys(VIEWPORTS);
const region = { id: "s03.dfz-future.default", status: "pending", state: "s03.default",
  viewports: sizes, design: { selector: "main" }, app: { state: "next-project", selector: "#region" } };
const alternate = { ...region, state: "s03.future-state", id: "s03.dfz-future.alternate" };

test("manifest-driven selection of a novel region, rejecting invalid and duplicate requests", () => {
  const other = { ...region, id: "s04.other.default" };
  assert.deepEqual(selectPairs([region, other], VIEWPORTS).map(p => p.viewport), sizes);
  assert.equal(selectPairs([other], VIEWPORTS, { regions: [other.id], viewports: [sizes[1]] })[0].region, other);
  assert.throws(() => selectPairs([region], VIEWPORTS, { regions: ["missing"] }), /not a pending/);
  assert.throws(() => selectPairs([region], VIEWPORTS, { viewports: ["999x999"] }), /unknown viewport/);
  assert.throws(() => selectPairs([{ ...region, status: "locked" }], VIEWPORTS, { regions: [region.id] }), /not a pending/);
  assert.throws(() => selectPairs([region, region], VIEWPORTS), /duplicate region/);
  assert.throws(() => selectPairs([region], VIEWPORTS, { regions: [region.id, region.id] }), /duplicate region/);
  assert.throws(() => selectPairs([region], VIEWPORTS, { viewports: [sizes[0], sizes[0]] }), /duplicate viewport/);
  assert.throws(() => selectPairs([{ ...region, viewports: [sizes[0]] }], VIEWPORTS), /unsupported viewport/);
  assert.throws(() => selectPairs([{ ...region, app: { state: "next-project" } }], VIEWPORTS), /missing selector/);
});

test("default selection includes every pending S03 and S17 next-project region only", () => {
  const floating = { ...region, id: "s17.dfz-z70-floating-base.fields", state: "s17.1b" };
  const future = { ...floating, id: "s17.dfz-future-panel.default" };
  const unreachable = {
    ...floating, id: "s17.dfz-future-panel.unavailable",
    app: { ...floating.app, unreachable: "this synthetic state is not available in the seed" },
  };
  const other = { ...region, id: "s04.dfz-future.default" };
  const nearMatch = { ...region, id: "s17.dfz.future" };
  const lockedS03 = { ...region, id: "s03.dfz-locked.default", status: "locked" };
  const lockedS17 = { ...floating, id: "s17.dfz-locked.default", status: "locked" };
  const wrongAppS03 = {
    ...region, id: "s03.dfz-wrong-app.default", app: { ...region.app, state: "other" },
  };
  const wrongAppS17 = {
    ...floating, id: "s17.dfz-wrong-app.default", app: { ...floating.app, state: "other" },
  };
  const noApp = { ...floating, id: "s17.dfz-no-app.default", app: undefined };
  const manifest = [
    floating, other, region, lockedS17, nearMatch, future, wrongAppS17,
    lockedS03, alternate, wrongAppS03, noApp, unreachable,
  ];
  const expected = [floating, region, future, alternate, unreachable];
  assert.deepEqual(selectPairs(manifest, VIEWPORTS),
    expected.flatMap(region => sizes.map(viewport => ({ region, viewport }))));
  const reversed = [...sizes].reverse();
  assert.deepEqual(selectPairs(manifest, VIEWPORTS, { viewports: reversed }),
    expected.flatMap(region => reversed.map(viewport => ({ region, viewport }))));
  assert.deepEqual(selectPairs(manifest, VIEWPORTS, {
    regions: [other.id, future.id], viewports: [sizes[1]],
  }), [other, future].map(region => ({ region, viewport: sizes[1] })));
});

test("owned default requires setup; unsupported and ambiguous owners never fall back", () => {
  const owned = { matches: r => r.app.selector === "#region", plan: () => ({ label: "synthetic", query: {} }) };
  assert.equal(resolveState(region, [owned]).label, "synthetic");
  assert.equal(resolveState(region, []).label, "live seeded default");
  assert.equal(resolveState(alternate, []), null);
  assert.equal(resolveState(region, [{ ...owned, plan: () => null }]), null);
  assert.throws(() => resolveState(region, [owned, owned]), /ambiguous/);
});

test("all current manifest states resolve through discovered region owners", async () => {
  const hooks = await discoverStateHooks();
  const inputs = await loadFidelityInputs();
  const regions = inputs.regions.regions.filter(r => r.id.startsWith("s03.dfz-") && r.app.state === "next-project");
  assert.ok(regions.length > 0);
  for (const r of regions) {
    const plan = resolveState(r, hooks);
    // Viewer states need a real viewer session; the seeded producer reaches none. Any other
    // state the seed cannot reach is declared in its own manifest entry (`app.unreachable`).
    if (isViewerState(r) || headerRoleAccount(r) || unreachableReason(r)) {
      assert.equal(plan, null, r.id);
      if (headerRoleAccount(r)) {
        const real = resolveState(r, hooks, { role: headerRoleAccount(r) });
        assert.ok(real, r.id);
        assert.equal(real.setup, undefined);
        assert.equal(typeof real.verify, "function");
      }
      continue;
    }
    assert.ok(plan, r.id);
    // Only the saved Comments list, discussions and the Z31 K1/K2 cards (whose `❝ N` marker reads saved
    // card threads, #1146) opt into the synthetic account.
    const signedIn = r.id.startsWith("s03.dfz-z58-discussion.") || r.id === "s03.dfz-z45-comments.comments" || /^s03\.dfz-z31-k[12]\.default$/u.test(r.id);
    assert.equal(plan.signedIn, signedIn ? true : undefined, r.id);
    assert.deepEqual(Object.keys(plan).filter(key => !["query", "label", "verify", "setup", "restore", "signedIn", "seedVariant", "prepare", "provisionFixture"].includes(key)), [], r.id);
    assert.equal(plan.seedVariant, r.id.startsWith("s03.dfz-z42-") &&
      /\.(quote-gazette|library-unavailable)$/u.test(r.id) ? r.id.split(".").at(-1) : undefined, r.id);
    assert.equal(typeof plan.provisionFixture === "function", /^s03\.dfz-z57-stash\.(saved-row-(menu|chooser|provenance)|copy-chooser)$/.test(r.id), r.id);
    // Z11 Stash and Comments are reached by clicking their tab, so the pointer rests on it.
    const z11Hover = { "s03.stash": "[data-stash-btn]", "s03.comments": "[data-cmt-view-btn]" }[r.state];
    if (r.id.startsWith("s03.dfz-z11-header-row2.") && z11Hover) {
      const hovered = [];
      await plan.setup({ page: { locator: selector => ({ hover: async () => { hovered.push(selector); } }) } });
      assert.deepEqual(hovered, [r.app.selector + " " + z11Hover], r.id);
    } else if (r.id.startsWith("s03.dfz-z40-filters.")) {
      // #2227 fills Logged by and Label, and the lock is of them offering only "Any": every filter
      // state answers the two catalogs without people and labels, reloads, and puts both back
      // (what each answer keeps is in z40-library.test.mjs). Quotes and Footage are then reached
      // by clicking the Show kind, as the state book does.
      const clicked = [], routes = new Set();
      let reloads = 0, changed = false;
      const settled = '#next-side-panel [aria-label="Quotes"][data-z42-state]:not([data-z42-state="loading"])';
      const page = { locator: selector => ({
        waitFor: async () => {},
        getAttribute: async key => {
          assert.equal(selector, settled);
          assert.equal(key, "data-z42-state");
          return "available";
        },
        count: async () => routes.size ? 2 : 12,
        click: async () => { clicked.push(selector); },
        screenshot: async () => { assert.equal(selector, r.app.selector); return Buffer.from(changed && routes.size ? "other" : "same"); },
      }),
      evaluate: async () => {},
      route: async match => { routes.add(match); },
      unroute: async match => { assert.ok(routes.delete(match), r.id); },
      reload: async () => { reloads++; } };
      await plan.setup({ page });
      assert.deepEqual([routes.size, reloads], [2, 1], r.id);
      await plan.restore({ page });
      assert.deepEqual([routes.size, reloads], [0, 2], r.id);
      const kind = { "s03.library-quotes": "quotes", "s03.library-footage": "footage" }[r.state];
      assert.deepEqual(clicked, kind ? [kind, "all", kind, "all"].map(name => '#next-side-panel [data-q30kind="' + name + '"]') : [], r.id);
      changed = true;
      await assert.rejects(plan.setup({ page }), /must not change the locked filter picture/, r.id);
    } else if (r.id.startsWith("s03.dfz-z42-") && r.id.endsWith(".library-quotes")) {
      const clicked = [];
      const page = { locator: selector => ({ waitFor: async () => {}, click: async () => clicked.push(selector) }) };
      await plan.setup({ page });
      await plan.restore({ page });
      assert.deepEqual(clicked, ['#next-side-panel [data-q30kind="quotes"]', '#next-side-panel [data-q30kind="all"]']);
    } else if (r.id === "s03.dfz-z35-addzone.add-visual") {
      // DF-35: the real + Visual click and restoration are tested in z35-measure-state.test.mjs.
      assert.equal(typeof plan.setup, "function", r.id);
      assert.equal(typeof plan.restore, "function", r.id);
      assert.equal(typeof plan.verify, "function", r.id);
      assert.deepEqual(plan.query, {}, r.id);
    } else if (/^s03\.dfz-z40-library\.(library-(quotes|footage|empty|unavailable)|research-none)$/u.test(r.id)) {
      // Whole-sidebar state setup and restoration use real catalog receipts;
      // the fake-page lifecycle is exercised in z40-library.test.mjs.
      assert.deepEqual(plan.query, {}, r.id);
      assert.equal(typeof plan.setup, "function", r.id);
      assert.equal(typeof plan.verify, "function", r.id);
      assert.equal(typeof plan.restore, "function", r.id);
      await assert.rejects(plan.verify({}), /whole-sidebar (kind|catalog) setup required/);
      continue;
    } else if (r.id === "s03.dfz-z40-header.library-empty") {
      // Z40's header over the real empty Library (an empty catalog answer; detail in z40-library.test.mjs).
      assert.equal(typeof plan.setup, "function", r.id);
      assert.equal(typeof plan.restore, "function", r.id);
    } else if (r.id.startsWith("s03.dfz-z10.report-")) {
      // DF-10: Report a problem is opened on the live header's own controller.
      const shown = [];
      await plan.setup({ page: { evaluate: async (_fn, patch) => shown.push(patch) } });
      assert.equal(shown.length, 1, r.id);
      assert.equal(shown[0].open, !r.id.endsWith(".report-tip.default"), r.id);
      assert.equal(typeof plan.restore, "function");
    } else if (r.id.startsWith("s03.dfz-z57-stash.")) {
      assert.equal(typeof plan.setup, "function");
      assert.deepEqual(plan.query, { panel: "stash" });
    } else if (r.id.startsWith("s03.dfz-z43-library.")) {
      assert.equal(typeof plan.setup, "function");
      assert.equal(typeof plan.restore, "function");
      assert.match(plan.label, /authorized seed read variant/);
    } else if (["s03.dfz-z10.gear-tip.default", "s03.dfz-z10.na-tip.authoring"].includes(r.id)) {
      // DF-10: row 1's own tooltips are reached by hovering the control, as the state book does.
      const hovered = [], moved = [];
      const page = { locator: selector => ({ hover: async () => { hovered.push(selector); } }),
        evaluate: async () => null, mouse: { move: async (...at) => moved.push(at) } };
      await plan.setup({ page });
      await plan.restore({ page });
      assert.deepEqual(hovered, ["#next-z10-header " + (r.id.endsWith(".authoring") ? '[data-mode="authoring"]' : "[data-gear]")], r.id);
      assert.equal(moved.length, 1, r.id);
    } else if (r.id === "s03.dfz-z10.account-menu.default") {
      assert.equal(typeof plan.setup, "function");
      assert.equal(typeof plan.restore, "function");
      assert.match(plan.label, /synthetic Account/);
    } else if (r.id.startsWith("s03.dfz-z51-selection.")) {
      assert.equal(typeof plan.setup, "function", r.id);
      assert.deepEqual(plan.query, {}, r.id);
    } else if (r.id.startsWith("s03.dfz-z56-") && r.state === "s03.sorting-pending") {
      assert.deepEqual(plan.query, { "z56-state": "sorting" }, r.id);
      assert.equal(typeof plan.setup, "function", r.id);
      assert.equal(typeof plan.restore, "function", r.id);
      assert.match(plan.label, /synthetic pending/u, r.id);
    } else if (r.id.startsWith("s03.dfz-z58-discussion.")) {
      assert.deepEqual(plan.query, { panel: "comments" }, r.id);
      assert.equal(typeof plan.setup, "function", r.id);
      assert.equal(typeof plan.restore, "function", r.id);
    } else if (/^s03\.dfz-z54-(dialog|target-label)\.quote-(caret|select)$/u.test(r.id)) {
      assert.deepEqual(plan.query, {}, r.id);
      assert.equal(typeof plan.setup, "function", r.id);
      assert.equal(typeof plan.verify, "function", r.id);
      assert.equal(typeof plan.restore, "function", r.id);
    } else if (r.id.startsWith("s03.dfz-z55-player.")) {
      // DF-55: the player is opened by activating the real Library clip title (detail in z55-library-trim.test.mjs).
      assert.equal(typeof plan.setup, "function", r.id);
      assert.equal(typeof plan.restore, "function", r.id);
    } else if (r.id === "s03.dfz-z53-card.cancelled") {
      // DF-53: a real drag is started and cancelled with Escape (detail in z53-fidelity.test.mjs).
      assert.equal(typeof plan.setup, "function", r.id);
      assert.deepEqual(plan.query, {}, r.id);
    } else if (r.id.startsWith("s03.dfz-z10.presence.")) {
      assert.equal(typeof plan.setup, "function");
      assert.equal(typeof plan.restore, "function");
      assert.equal(typeof plan.verify, "function");
      assert.equal(resolveState({ ...r, state: "s03.unsupported" }, hooks), null);
    } else if (r.id.startsWith("s03.dfz-z10.save-status.")) {
      assert.equal(typeof plan.setup, "function");
      assert.equal(typeof plan.restore, "function");
      assert.equal(plan.label, r.id.endsWith(".saved") ? "live acknowledged writer" : "synthetic scoped save presentation");
      assert.equal(resolveState({ ...r, state: "s03.unsupported" }, hooks), null);
    } else if (r.id === "s03.dfz-z33-graphic.default") {
      const replayed = [];
      const page = { locator: selector => ({ nth: index => Object.fromEntries(["click", "hover", "focus"].map(action =>
        [action, async () => replayed.push({ action, selector, index })])) }) };
      for (const viewport of sizes) {
        replayed.length = 0;
        await plan.setup({ page, viewport });
        assert.deepEqual(replayed, r.app.setup.filter(step => !step.viewport || step.viewport === viewport).map(step => ({
          action: step.action, selector: step.target.selector, index: step.target.nth ?? 0,
        })), r.id + " " + viewport);
      }
    } else if (r.app.selector !== "#next-z10-header [data-topline1]") assert.equal(plan.setup, undefined, r.id);
    if (r.app.selector === "#next-z10-header [data-topline1]") {
      assert.equal(typeof plan.setup, "function");
      assert.equal(typeof plan.restore, "function");
      assert.equal(plan.label, r.id.endsWith(".role-producer") ? "live seeded producer" : "synthetic state on saved seed");
      assert.equal(resolveState({ ...r, state: "s03.unsupported" }, hooks), null);
    } else if (r.id.startsWith("s03.dfz-z11-header-row2.")) {
      assert.deepEqual(plan.query, z11Hover ? { panel: r.state.slice(4) } : {});
      assert.equal(resolveState({ ...r, state: "s03.unsupported" }, hooks), null);
    } else if (r.app.selector.startsWith("#next-narration ")) {
      assert.deepEqual(plan.query, r.state === "s03.text-small" ? { text: "small" }
        : r.state === "s03.thumbs-off" ? { thumbs: "0" } : {});
      assert.equal(resolveState({ ...r, state: "s03.unsupported" }, hooks), null);
    }
    if (plan.verify) {
      const page = { evaluate: async () => r.id.startsWith("s03.dfz-z11-header-row2.") ? { role: "producer", mode: "local" } : { head: { document: { rowAudioSpans: [] } } },
        locator: selector => ({ count: async () => selector.includes("[data-fp-logger] > option") ? 2 : 1, getAttribute: async key =>
          r.id.startsWith("s03.dfz-z40-filters.") &&
          selector === '#next-side-panel [aria-label="Quotes"][data-z42-state]:not([data-z42-state="loading"])' &&
          key === "data-z42-state" ? "available" : "wrong", textContent: async () => "wrong", allTextContents: async () => ["wrong"],
          evaluate: async () => ({ card: null }), waitFor: async () => {}, locator: () => ({ innerText: async () => "wrong" }) }) };
      await assert.rejects(plan.verify({ page, viewport: sizes[0] }), r.id.startsWith("s03.dfz-z32-")
        ? /expected saved occurrence/ : /wrong seeded state/);
    }
  }
});

test("a region declares an unreachable seeded state only with a reason, and never over a hook that reaches it", () => {
  const declared = { ...alternate, app: { ...alternate.app, unreachable: "empty stash cannot exist in the populated seed" } };
  assert.equal(unreachableReason(declared), "empty stash cannot exist in the populated seed");
  assert.equal(resolveState(declared, []), null);
  // The seeded default is always reachable, so declaring it unreachable is an error.
  assert.throws(() => resolveState({ ...region, app: { ...region.app, unreachable: "the seeded default is a populated project" } }, []), /declared unreachable but the seeded app reaches it/);
  // A viewer region still needs a valid reason, though it is skipped outside a viewer session.
  const viewer = { ...alternate, id: "s03.dfz-future.role-viewer" };
  assert.equal(resolveState({ ...viewer, app: { ...viewer.app, unreachable: "viewer sessions are not in the seed" } }, []), null);
  assert.throws(() => resolveState({ ...viewer, app: { ...viewer.app, unreachable: "short" } }, []), /specific reason/);
  assert.equal(unreachableReason(region), null);
  assert.throws(() => resolveState({ ...alternate, app: { ...alternate.app, unreachable: "empty" } }, []), /specific reason/);
  assert.throws(() => resolveState({ ...alternate, app: { ...alternate.app, unreachable: 7 } }, []), /specific reason/);
  const reaches = { matches: () => true, plan: () => ({ label: "reached", query: {} }) };
  assert.throws(() => resolveState(declared, [reaches]), /declared unreachable but the seeded app reaches it/);
  assert.equal(resolveState(declared, [{ ...reaches, plan: () => null }]), null);
});

test("capture rejects missing or multiple elements", async () => {
  for (const n of [0, 2]) await assert.rejects(
    assertUnique({ locator: () => ({ count: async () => n }) }, "#region", "app"), /matched/);
  await assertUnique({ locator: () => ({ count: async () => 1 }) }, "#region", "app");
});

function fixture({ width = 2, unstable = false, designStable = true, count = 1, empty = false,
  changedDuringCapture = false } = {}) {
  const page = (side, matches) => ({ side, locator: () => ({ count: async () => matches }),
    evaluate: async () => {}, waitForTimeout: async () => {} });
  const designPage = page("design", 1), appPage = page("app", count);
  const designShot = Buffer.from([1]), appShot = Buffer.from([2]);
  let shots = 0;
  const operations = {
    pauseClock: async p => assert.equal(p, designPage),
    settle: async p => { assert.equal(p, designPage); return { stable: designStable, bytes: designShot }; },
    screenshotRegion: async (p, selector) => {
      assert.equal(selector, p === designPage ? "main" : "#region");
      if (p === designPage) return designShot;
      shots++;
      return unstable || (changedDuringCapture && shots > 2) ? Buffer.from([shots + 10]) : appShot;
    },
    collectStructure: async p => p === designPage
      ? [{ path: "main", tag: "main", style: Object.fromEntries(Array.from({ length: 50 }, (_, i) => ["p" + i, "design"])) }]
      : empty ? [] : [{ path: "div", tag: "div", style: {} }, { tag: "span" }],
    decode: bytes => bytes.equals(designShot)
      ? { width: 2, height: 1, data: Uint8Array.from([0,0,0,255,0,0,0,255]) }
      : { width, height: 1, data: Uint8Array.from([1,0,0,255,0,0,0,255]) },
  };
  return { args: { designPage, appPage, region, viewport: sizes[0] }, operations };
}

test("real comparators preserve full count and pixel or geometry semantics", async () => {
  for (const width of [2, 1]) {
    const { args, operations } = fixture({ width });
    const result = await measureCapturedRegion(args, operations);
    assert.equal(result.structure.differenceCount, 52);
    assert.equal(result.structure.differences.length, 40);
    const report = formatMeasurement(result);
    assert.match(report, /Structure differences: 52/);
    assert.match(report, /index -1.*element count.*design 1.*app 2/);
    assert.match(report, /app \(undefined\)/);
    assert.equal(report.split("\n").length, 13);
    if (width === 2) {
      assert.equal(result.pixels.changedPixels, 1);
      assert.match(report, /Differing pixels: 1/);
    } else {
      assert.equal(Object.hasOwn(result.pixels, "changedPixels"), false);
      assert.match(report, /Geometry differs: design 2x1; app 1x1/);
      assert.doesNotMatch(report, /Differing pixels:/);
    }
  }
});

test("capture cannot succeed with unstable, absent, ambiguous or empty sides", async () => {
  for (const [options, message] of [
    [{ count: 0 }, /matched 0/], [{ count: 2 }, /matched 2/],
    [{ designStable: false }, /design does not settle/], [{ unstable: true }, /app does not settle/],
    [{ empty: true }, /empty structure/], [{ changedDuringCapture: true }, /changed during capture/],
  ]) {
    const { args, operations } = fixture(options);
    await assert.rejects(measureCapturedRegion(args, operations), message);
  }
});

test("paused startup may create a crop only after the state screen settles", async () => {
  for (const [afterSettle, screenStable] of [[1, true], [0, true], [2, true], [1, false]]) {
    const { args, operations } = fixture();
    let count = 0;
    const settled = [];
    args.designReadySelector = "[data-frame]";
    args.designPage.locator = () => ({ count: async () => count });
    const originalSettle = operations.settle;
    operations.settle = async (page, selector) => {
      settled.push(selector);
      if (selector === args.designReadySelector) {
        count = afterSettle;
        return { stable: screenStable };
      }
      return originalSettle(page, selector);
    };
    if (afterSettle === 1 && screenStable) {
      const result = await measureCapturedRegion(args, operations);
      assert.equal(result.designSelector, region.design.selector);
      assert.equal(result.pixels.changedPixels, 1);
      assert.deepEqual(settled, [args.designReadySelector, region.design.selector]);
    } else {
      await assert.rejects(measureCapturedRegion(args, operations), screenStable
        ? /design selector .* matched [02] elements/ : /screen does not settle/);
      assert.deepEqual(settled, [args.designReadySelector]);
    }
  }
});

test("unreachable pairs never capture; failures do not stop subsequent real comparisons", async () => {
  const calls = [];
  const pairs = [alternate, region, { ...region, id: "later" }].map(region => ({ region, viewport: sizes[0] }));
  const { args, operations } = fixture();
  const run = await measurePairs(pairs, [], async pair => {
    calls.push(pair.region.id);
    if (pair.region === region) throw new Error("capture unavailable");
    return measureCapturedRegion({ ...args, region: pair.region }, operations);
  });
  assert.deepEqual(calls, [region.id, "later"]);
  assert.deepEqual(run.results.map(r => r.status), ["state not reachable", "capture failed", "measured"]);
  assert.equal(run.failed, true);
  assert.equal(Object.hasOwn(run.results[0], "pixels"), false);
  assert.equal(Object.hasOwn(run.results[1], "pixels"), false);
  assert.equal(run.results[2].pixels.changedPixels, 1);
  assert.equal((await measurePairs(pairs.slice(2), [], pair =>
    measureCapturedRegion({ ...args, region: pair.region }, operations))).failed, false);
  for (const capture of [async () => undefined, () => measureCapturedRegion(args, operations)]) {
    const invalid = await measurePairs(pairs.slice(2), [], capture);
    assert.equal(invalid.failed, true);
    assert.equal(invalid.results[0].status, "capture failed");
    assert.equal(Object.hasOwn(invalid.results[0], "pixels"), false);
  }
});

test("state lifecycle verifies before and after capture and restores on failure", async () => {
  for (const failure of ["setup", "verify", "capture", "verify-after", "restore", null]) {
    const events = [];
    let verifies = 0;
    const step = name => { events.push(name); if (failure === name) throw new Error(name); };
    const plan = { setup: () => step("setup"), verify: () => step(verifies++ ? "verify-after" : "verify"),
      restore: () => step("restore") };
    const promise = withMeasurementState(plan, {}, () => { step("capture"); return "result"; });
    if (failure) await assert.rejects(promise, new RegExp(failure));
    else assert.equal(await promise, "result");
    assert.equal(events.at(-1), "restore");
    if (failure === "setup" || failure === "verify") assert.ok(!events.includes("capture"));
    if (!failure) assert.deepEqual(events, ["setup", "verify", "capture", "verify-after", "restore"]);
  }
});

test("CLI validates arguments before seeding and prints only actual pair results", async () => {
  const { main, parseArgs } = await import("./measure.mjs");
  assert.deepEqual(parseArgs([]), {});
  assert.deepEqual(parseArgs(["--region", "a,b", "--viewport", sizes.join(",")]),
    { regions: ["a", "b"], viewports: sizes });
  for (const argv of [["--bad"], ["--region"], ["--region", "a,"],
    ["--region", "a", "--region", "b"], ["--viewport", "--region"]]) {
    assert.throws(() => parseArgs(argv));
  }
  const lines = [], calls = [];
  const { args, operations } = fixture();
  const options = {
    loadInputs: async () => ({ regions: { regions: [region, alternate] } }), discover: async () => [],
    capture: async (_inputs, pairs, hooks) => measurePairs(pairs, hooks, pair => {
      calls.push(pair.region.id);
      return measureCapturedRegion({ ...args, region: pair.region, viewport: pair.viewport }, operations);
    }), print: line => lines.push(line),
  };
  await assert.rejects(main(["--region", "missing"], options), /not a pending/);
  await assert.rejects(main(["--viewport", "800x600"], options), /unknown viewport/);
  assert.deepEqual(calls, []);
  assert.equal(await main(["--viewport", sizes[0]], options), 0);
  assert.deepEqual(calls, [region.id]);
  assert.match(lines[0], /Differing pixels: 1/);
  assert.match(lines[1], /state not reachable$/);
  assert.doesNotMatch(lines[1], /pixels|Structure differences/);
  lines.length = 0;
  const failed = { ...options, capture: async (_inputs, pairs, hooks) => measurePairs(pairs, hooks, () => {
    throw new Error("test capture failure");
  }) };
  assert.equal(await main(["--region", region.id, "--viewport", sizes[0]], failed), 1);
  assert.match(lines[0], /capture failed: test capture failure/);
  assert.doesNotMatch(lines[0], /pixels|Structure differences/);
});

test("viewer states resolve only for a real viewer session, through every owner", () => {
  const owned = { matches: () => true, plan: () => ({ label: "owned", query: {} }) };
  for (const id of ["s03.dfz-any.role-viewer", "s03.dfz-z10.header-row1.made-viewer"]) {
    const viewer = { ...region, id, state: "s03.role-viewer" };
    assert.ok(isViewerState(viewer));
    assert.equal(resolveState(viewer, [owned]), null);
    assert.equal(resolveState(viewer, [owned], { role: "producer" }), null);
    assert.equal(resolveState(viewer, [owned], { role: "viewer" }).label, "owned");
  }
  assert.equal(isViewerState(region), false);
  assert.equal(resolveState(region, [owned], { role: "producer" }).label, "owned");
});

test("measurePairs reports viewer pairs not reachable without opening a page", async () => {
  const viewer = { ...region, id: "s03.dfz-future.role-viewer" };
  const calls = [];
  const run = await measurePairs([{ region: viewer, viewport: sizes[0] }], [], pair => { calls.push(pair); },
    { role: "producer" });
  assert.deepEqual(run.results.map(r => r.status), ["state not reachable"]);
  assert.deepEqual(calls, []);
});

const referenceRun = async ({ frame = "#frame", stable = true, state = region.state, reveal, app = region.app, setup = [] } = {}) => {
  const calls = [];
  const deps = {
    openDesign: async (_b, _s, _r, _st, side, _v, wait) => { calls.push(["open", side.key, wait]);
      return { page: "design" }; },
    settle: async () => { calls.push(["settle"]); return { stable }; },
    reveal: reveal ?? (async (_page, selector, side, options) => { calls.push(["reveal", side, selector, ...(options ? [options] : [])]);
      return async () => { calls.push(["still", side]); }; }),
    measure: async () => { calls.push(["measure"]); return "result"; },
  };
  const result = await measureReference({ browser: { contexts: () => [] }, viewport: sizes[0], page: "app", deps,
    inputs: { states: { states: [{ id: region.state, frame, design: "d" }] } },
    region: { ...region, state, app, reference: { design: "d", entry: "e" }, design: { selector: "main", setup } },
  }).then(value => value, error => error.message);
  return { calls, result };
};

test("stateless interaction-created crop waits only after design setup", async () => {
  const setup = [{ action: "click", target: { selector: "#open" } }];
  const stateless = await referenceRun({ state: null, setup });
  assert.deepEqual(stateless.calls, [["open", region.id, null], ["settle"],
    ["reveal", "design", "main"], ["reveal", "app", "#region"], ["measure"], ["still", "design"], ["still", "app"]]);
  assert.equal(stateless.result, "result");
  const named = await referenceRun({ setup });
  assert.deepEqual(named.calls[0], ["open", region.state, "#frame"]);
  const unstable = await referenceRun({ state: null, setup, stable: false });
  assert.match(unstable.result, /does not settle/);
  assert.deepEqual(unstable.calls, [["open", region.id, null], ["settle"]]);
});

test("every region is revealed whole on both sides around one shared capture", async () => {
  assert.deepEqual(await referenceRun(), { result: "result", calls: [["open", region.state, "#frame"], ["settle"],
    ["reveal", "design", "main"], ["reveal", "app", "#region"], ["measure"], ["still", "design"], ["still", "app"]] });
  // A region with no named state opens its own design window and setup, never throws.
  const centered = await referenceRun({ app: { ...region.app, setup: [{ action: "reveal", center: true }] } });
  assert.deepEqual(centered.calls[3], ["reveal", "app", "#region", { center: true }]);
  const skipped = await referenceRun({ app: { ...region.app, setup: [{ action: "reveal", center: true, viewport: sizes[1] }] } });
  assert.deepEqual(skipped.calls[3], ["reveal", "app", "#region"]);
  const stateless = await referenceRun({ state: null });
  assert.equal(stateless.result, "result");
  assert.deepEqual(stateless.calls[0], ["open", region.id, "main"]);
  // With no state screen the crop itself settles first: a card on the window's bottom
  // edge counts as visible, then moves out as the design's startup finishes (TL#1226).
  assert.deepEqual(stateless.calls.slice(1, 3), [["settle"], ["reveal", "design", "main"]]);
  // The state screen settles before any scroll, so its startup replay cannot move the crop.
  const unstable = await referenceRun({ stable: false });
  assert.match(unstable.result, /does not settle/);
  assert.deepEqual(unstable.calls, [["open", region.state, "#frame"], ["settle"]]);
  const moved = await referenceRun({ reveal: async () => async () => { throw Error("crop moved"); } });
  assert.equal(moved.result, "crop moved");
  const unreachable = await referenceRun({ reveal: async () => { throw Error("not inside"); } });
  assert.equal(unreachable.result, "not inside");
});

// A minimal page whose element sits in a scroller, for the shared reveal check.
function scrollPage({ count = 1, top = 900, height = 100, scrollerHeight = 400 } = {}) {
  const scroller = { scrollTop: 0, clientTop: 0, clientLeft: 0, clientWidth: 800, clientHeight: scrollerHeight,
    parentElement: null, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const element = {
    parentElement: scroller,
    getBoundingClientRect: () => { const y = top - scroller.scrollTop;
      return { left: 10, right: 210, top: y, bottom: y + height, width: 200, height }; },
    scrollIntoView() { scroller.scrollTop = Math.max(0, top + height / 2 - scrollerHeight / 2); },
  };
  const view = { innerWidth: 1280, innerHeight: 800, getComputedStyle: el =>
    el === scroller ? { overflowX: "hidden", overflowY: "auto" } : { overflowX: "visible", overflowY: "visible" } };
  element.ownerDocument = { defaultView: view };
  const scrolls = [];
  const page = { locator: () => ({ count: async () => count,
    evaluate: async fn => { const before = scroller.scrollTop; const value = fn(element);
      if (scroller.scrollTop !== before) scrolls.push(scroller.scrollTop); return value; } }) };
  return { page, scroller, scrolls };
}

test("revealWhole scrolls an off-screen element whole into view and leaves visible ones alone", async () => {
  const below = scrollPage();
  const still = await revealWhole(below.page, "#card", "app");
  assert.deepEqual(below.scrolls, [750]);
  await still();
  below.scroller.scrollTop = 0;
  await assert.rejects(still(), /whole region is not inside/);
  const visible = scrollPage({ top: 50 });
  await revealWhole(visible.page, "#card", "app");
  assert.deepEqual(visible.scrolls, []);
  await assert.rejects(revealWhole(scrollPage({ height: 500 }).page, "#card", "design"), /design whole region is not inside/);
  await assert.rejects(revealWhole(scrollPage({ count: 2 }).page, "#card", "app"), /matched 2/);
});

test("selected Extras fixture is isolated, cached and fails closed", async () => {
  const make = projectId => ({ projectId, revision: 0, digest: "sha256:" + "a".repeat(64), document: { projectId } });
  const base = make("base"), selected = make("selected");
  const page = {};
  const select = createFixtureSelector({ page, projectId: "base", saved: base, readSaved: async () => base });
  let calls = 0;
  const provisionFixture = async (enrolled, options) => {
    assert.equal(enrolled, page);
    assert.deepEqual(options, { baseProjectId: "base" });
    calls++;
    return { projectId: "selected", saved: selected, readSaved: async () => selected };
  };
  assert.equal((await select({})).saved, base);
  const [a, b] = await Promise.all([select({ provisionFixture }), select({ provisionFixture })]);
  assert.equal(a, b);
  assert.equal(a.saved, selected);
  assert.equal(calls, 1);
  assert.equal((await select({})).saved, base);
  await assert.rejects(select({ query: { project: "selected" } }), /cannot select/);
  await assert.rejects(select({ provisionFixture, signedIn: true }), /invalid enrolled/);
  await assert.rejects(select({ provisionFixture }, { viewer: true }), /invalid enrolled/);
  assert.equal((await select({}, { viewer: true })).saved, base);
  assert.equal(calls, 1, "account paths cannot provision the enrolled fixture");
  for (const value of [undefined, { projectId: "base", saved: base },
    { projectId: "selected", saved: base }, { projectId: "selected", saved: { ...selected, digest: "bad" } },
    { projectId: "selected", saved: selected, readSaved: async () => ({ ...selected, revision: 1 }) }]) {
    await assert.rejects(select({ provisionFixture: async () => value }));
  }
  let denied = 0;
  const refused = { provisionFixture: async () => { denied++; throw Error("403"); } };
  await assert.rejects(select(refused), /403/);
  await assert.rejects(select(refused), /403/);
  assert.equal(denied, 1, "no retry or fallback after refusal");
  const fake = (head, id = "selected") => ({
    locator: () => ({ waitFor: async () => {}, getAttribute: async key => key === "data-project-id" ? id : "0" }),
    evaluate: async () => ({ project: { projectId: id }, head }),
  });
  await assertReceipt(fake(selected), "selected", selected);
  await assert.rejects(assertReceipt(fake(base), "selected", selected));
  await assert.rejects(assertReceipt(fake(selected, "base"), "selected", selected));
  await assert.rejects(assertReceipt(fake({ ...selected, digest: "wrong" }), "selected", selected));
});

test("measurement readiness timeout identifies receipt stage and frame state without accepting it", async () => {
  const failure = Error("locator.waitFor: Timeout 30000ms exceeded");
  for (const stage of ["before state setup", "after state restore"]) {
    for (const state of ["loading", "error", null, "unexpected"]) {
      const page = { locator: selector => selector === "#next-frame" ? {
        getAttribute: async (key, options) => {
          assert.equal(key, "data-state");
          assert.equal(options.timeout, 1000);
          return state;
        },
      } : { waitFor: async () => { throw failure; } } };
      await assert.rejects(assertReceipt(page, "seed", {}, stage), error => {
        assert.match(error.message, new RegExp(stage));
        assert.match(error.message, new RegExp("frame state=" + (state === "loading" || state === "error" ? state : "unknown")));
        assert.equal(error.cause, failure);
        return true;
      });
    }
  }
});

test("Stash menu capture owns a single replay and uses the shared saved fixture selector", async () => {
  const { regions } = (await loadFidelityInputs()).regions;
  const hooks = await discoverStateHooks();
  const { selectNextCaptureApp } = await import("../visual-fidelity-capture.mjs");
  for (const name of ["saved-row-menu", "note-menu", "note-with-footage-menu", "clip-menu"]) {
    const region = regions.find(item => item.id === "s03.dfz-z57-stash." + name);
    const plan = resolveState(region, hooks);
    assert.equal(region.app.setup, undefined, name + " must not replay a toggle after hook setup");
    assert.equal(typeof plan.provisionFixture, name === "saved-row-menu" ? "function" : "undefined");
    const app = { projectId: "base", selectFixture: async selectedPlan => {
      assert.equal(selectedPlan, plan);
      return { projectId: "saved-copy", saved: { revision: 2 } };
    } };
    assert.equal((await selectNextCaptureApp(app, plan)).projectId, name === "saved-row-menu" ? "saved-copy" : "base");
    const actions = [];
    await plan.setup({ page: { locator: selector => ({ first: () => ({ focus: async () => actions.push(selector) }) }),
      keyboard: { press: async key => actions.push(key) } } });
    assert.equal(actions.length, 2);
    assert.match(actions[0], /data-more/);
    assert.equal(actions[1], "Enter");
  }
});

test("saved-row fixture provisions in a new enrolled context and closes it on failure", async () => {
  const { provisionSavedRow } = await import("./z57-stash-actions.measure-state.mjs");
  const seed = { document: { projectId: "base", title: "Seed", activeDraft: { blocks: [
    { id: "section", type: "section", title: "First" },
    { id: "6935a008-6127-5892-81f6-f49e614efb86", type: "narration" },
  ] } } };
  let copy, closed = false, opened = false;
  const storageState = { cookies: [], origins: [] };
  const expected = new Error("fixture page failed");
  const browser = { async newContext(options) {
    assert.deepEqual(options.storageState, storageState);
    return { async newPage() { opened = true; throw expected; }, async close() { closed = true; } };
  } };
  const page = {
    url: () => "http://localhost:1234/",
    context: () => ({ browser: () => browser, storageState: async () => storageState,
      async newPage() { throw new Error("Please use browser.newContext()"); } }),
    async evaluate(_fn, { pathname, method, body }) {
      if (method === "POST") { copy = body.document; return { status: 201, body: {} }; }
      return { status: 200, body: pathname.endsWith("/base/document") ? seed : { document: copy } };
    },
  };
  await assert.rejects(provisionSavedRow(page, { baseProjectId: "base" }), error => error === expected);
  assert.equal(opened, true);
  assert.equal(closed, true);
});

test("locked empty and pending few Extras regions select their own saved fixtures at both sizes", async () => {
  const { regions } = (await loadFidelityInputs()).regions;
  const hooks = await discoverStateHooks();
  const cases = [
    ["empty", "locked", provisionZ68EmptyFixture],
    ["few", "pending", provisionZ68Fixture],
  ];
  for (const [name, status, provisionFixture] of cases) {
    const id = "tl1107.dfz-z68-extras." + name;
    const region = regions.find(item => item.id === id);
    assert.ok(region, id);
    assert.equal(region.status, status, id);
    assert.deepEqual(region.viewports, sizes);
    const plan = resolveState(region, hooks);
    assert.ok(plan, id);
    assert.equal(plan.provisionFixture, provisionFixture, id);
  }
});

test("selection measurement routes Viewer and invalid states only through a real Viewer role", async () => {
  const hooks = await discoverStateHooks();
  const inputs = await loadFidelityInputs();
  const regions = inputs.regions.regions.filter(r => r.id.startsWith("s03.dfz-z51-selection."));
  assert.equal(regions.length, 8);
  for (const r of regions) {
    const viewer = r.id.endsWith(".role-viewer");
    assert.equal(!!resolveState(r, hooks, { role: "producer" }), !viewer);
    const plan = resolveState(r, hooks, { role: "viewer" });
    assert.equal(typeof plan.setup, "function");
    assert.deepEqual(plan.query, {});
    assert.equal(typeof plan.verify, "function");
  }
});

test("capture setup reveal uses the native whole-card scroll on either side, with no focus or pointer action", async () => {
  const { runStep } = await import("../visual-fidelity-capture.mjs");
  const step = { action: "reveal", target: { selector: "#card" } };
  for (const side of ["design", "app"]) {
    // scrollPage exposes no click, focus, keyboard or mouse methods.
    const below = scrollPage();
    assert.equal(await runStep(below.page, step, side, sizes[0]), "done");
    assert.deepEqual(below.scrolls, [750]);
    const visible = scrollPage({ top: 50 });
    assert.equal(await runStep(visible.page, step, side, sizes[1]), "done");
    assert.deepEqual(visible.scrolls, []);
    const edge = scrollPage({ top: 290 });
    assert.equal(await runStep(edge.page, { ...step, center: true }, side, sizes[0]), "done");
    assert.deepEqual(edge.scrolls, [140]);
    await assert.rejects(runStep(scrollPage({ count: 2 }).page, step, side, sizes[0]), /matched 2/);
    await assert.rejects(runStep(scrollPage({ height: 500 }).page, step, side, sizes[0]), /whole region is not inside/);
    const skipped = scrollPage();
    assert.equal(await runStep(skipped.page, { ...step, viewport: sizes[1] }, side, sizes[0]), "skipped");
    assert.deepEqual(skipped.scrolls, []);
  }
});

test("explicit center reveal moves an already visible card away from the scroller edge", async () => {
  const edge = scrollPage({ top: 290 });
  const still = await revealWhole(edge.page, "#card", "app", { center: true });
  assert.deepEqual(edge.scrolls, [140]);
  await still();
});

test("Viewer fixture routes only opted-in exact states and authenticates the saved account receipt", async () => {
  const { needsViewer, withViewerSession } = await import("./measure-seed.mjs");
  const { accountStorage } = await import("../seed-design-script.mjs");
  const projectId = "synthetic-project", saved = { revision: 5, document: { title: "fixture" } };
  const origin = "http://127.0.0.1:1234";
  const viewer = { origin: "http://127.0.0.1:1235", actorId: "synthetic-viewer", storageState: { cookies: [] } };
  const fixture = { origin, viewer, projectId, saved };
  const region = { id: "s03.dfz-z35-return.role-viewer", state: "s03.role-viewer" };
  assert.equal(needsViewer(region), true);
  assert.equal(needsViewer({ ...region, id: "s03.dfz-z35-addzone.role-viewer" }), true);
  assert.equal(needsViewer({ ...region, id: "s03.dfz-z21-prose.role-viewer" }), true);
  assert.equal(needsViewer({ ...region, id: "s03.dfz-z20-row-frame.role-viewer" }), false);
  assert.equal(needsViewer({ ...region, state: "s03.default" }), false);
  const still = { id: "s03.dfz-z32-still.role-viewer", state: "s03.role-viewer" };
  assert.equal(needsViewer(still), true);
  for (const state of [undefined, null, "s03.default", "s03.selected-words-role-viewer"]) {
    assert.equal(needsViewer({ ...still, state }), false);
  }
  for (const id of ["s03.dfz-z32-still.default", "s03.dfz-z32-still.extra.role-viewer",
    "s03.dfz-z32-unpicked.role-viewer", "s03.dfz-z32-hold.role-viewer"]) {
    assert.equal(needsViewer({ ...still, id }), false);
  }
  const selectionViewer = { id: "s03.dfz-z51-selection.role-viewer", state: "s03.selected-words-role-viewer" };
  const selectionInvalid = { id: "s03.dfz-z51-selection.invalid.role-viewer", state: "s03.selected-words-invalid" };
  assert.equal(needsViewer(selectionViewer), true);
  assert.equal(needsViewer(selectionInvalid), true);
  assert.equal(needsViewer({ ...selectionViewer, state: "s03.default" }), false);
  assert.equal(needsViewer({ ...selectionInvalid, id: selectionViewer.id }), false);
  const cameras = [
    { id: "s03.dfz-z30-oc-wide.role-viewer" },
    { id: "s03.dfz-z30-oc-tight.role-viewer", state: "s03.role-viewer" },
  ];
  for (const camera of cameras) {
    assert.equal(needsViewer(camera), true);
    for (const state of [undefined, null, "s03.default", "s03.role-viewer", "s03.selected-words-role-viewer"]) {
      if (state !== camera.state) assert.equal(needsViewer({ ...camera, state }), false);
    }
    assert.equal(needsViewer({ ...camera, id: camera.id.replace(".role-viewer", ".default") }), false);
    assert.equal(needsViewer({ ...camera, id: camera.id.replace(".role-viewer", ".extra.role-viewer") }), false);
  }
  const events = [];
  let role = "viewer", mode = "account", head = saved;
  const probe = {
    goto: async url => events.push(url),
    locator: () => ({ waitFor: async () => {}, getAttribute: async key => key === "data-project-id" ? projectId : "5" }),
    evaluate: async () => ({ project: { projectId }, head, headerContext: { role, mode } }),
    close: async () => events.push("page closed"),
  };
  const context = { newPage: async () => probe, close: async () => events.push("context closed") };
  const browser = { newContext: async options => {
    assert.equal(options.storageState, viewer.storageState);
    return context;
  } };
  const use = async session => {
    assert.equal(session.role, "viewer");
    assert.equal(session.origin, viewer.origin);
    assert.equal(session.context, context);
    return "captured";
  };
  assert.equal(await withViewerSession(browser, fixture, use), "captured");
  assert.deepEqual(events, [viewer.origin + "/next/?project=" + projectId, "page closed", "context closed"]);
  for (role of ["producer", "editor", null, undefined]) {
    await assert.rejects(withViewerSession(browser, fixture, () => assert.fail("wrong role")), /actual Viewer membership/);
    assert.deepEqual(events.slice(-2), ["page closed", "context closed"]);
  }
  role = "viewer"; mode = "local";
  await assert.rejects(withViewerSession(browser, fixture, use), /account session/);
  mode = "account"; head = { ...saved, revision: 6 };
  await assert.rejects(withViewerSession(browser, fixture, use));
  await assert.rejects(withViewerSession(browser, { ...fixture, viewer: { ...viewer, origin } }, use), /separate/);
  await assert.rejects(withViewerSession(browser, { ...fixture, viewer: undefined }, use), /separate/);
  const cookieEvents = [];
  const storage = await accountStorage({ newContext: async () => ({
    addCookies: async cookies => cookieEvents.push(cookies),
    storageState: async () => viewer.storageState,
    close: async () => cookieEvents.push("closed"),
  }) }, { ...viewer, cookie: "synthetic" });
  assert.deepEqual(storage, viewer);
  assert.deepEqual(cookieEvents, [[{ name: "qa_account", value: "synthetic", url: viewer.origin,
    httpOnly: true, sameSite: "Strict" }], "closed"]);

});

test("Z11 Viewer enrollment is exact and the capture page proves the real account at both sizes", async () => {
  const { needsViewer } = await import("./measure-seed.mjs");
  const { stateHook } = await import("./z11-row2.measure-state.mjs");
  const { regions } = await loadFidelityInputs();
  const region = regions.regions.find(r => r.id === "s03.dfz-z11-header-row2.role-viewer");
  assert.ok(region);
  assert.equal(needsViewer(region), true);
  for (const state of [undefined, null, "s03.default", "s03.stash", "s03.role-producer"]) {
    const wrong = { ...region, state };
    assert.equal(needsViewer(wrong), false);
    assert.equal(stateHook.plan(wrong, { role: "viewer" }), null);
  }
  for (const id of ["s03.dfz-z20-row-frame.role-viewer", region.id + ".extra.role-viewer",
    "s03.dfz-z11-header-row2.default"]) {
    const wrong = { ...region, id };
    assert.equal(needsViewer(wrong), false);
    assert.equal(stateHook.plan(wrong, { role: "viewer" }), null);
  }
  for (const role of [undefined, "producer", "editor"]) {
    assert.equal(resolveState(region, [stateHook], { role }), null);
    assert.equal(stateHook.plan(region, { role }), null);
  }
  const plan = resolveState(region, [stateHook], { role: "viewer" });
  assert.deepEqual(plan.query, {});
  assert.equal(plan.signedIn, undefined);
  assert.equal(plan.provisionFixture, undefined);
  assert.deepEqual(region.viewports, sizes);
  for (const viewport of sizes) {
    let receipt = { mode: "account", role: "viewer" };
    let count = 1, template = "z11-row2-role-viewer", variant = viewport;
    const page = {
      evaluate: async () => receipt,
      viewportSize: () => VIEWPORTS[viewport],
      url: () => "http://localhost/next/?project=seed",
      locator(selector) {
        if (selector === "#next-side-panel > [data-fpanel]") return { count: async () => 1 };
        assert.equal(selector, region.app.selector);
        return { count: async () => count, getAttribute: async key => {
          assert.ok(["data-df-lift", "data-df-variant"].includes(key));
          return key === "data-df-lift" ? template : variant;
        }, locator: marker => ({ count: async () => 1,
          getAttribute: async () => String(marker === "[data-foot-btn]") }) };
      },
    };
    const verify = () => plan.verify({ page, viewport });
    await verify();
    for (receipt of [null, { mode: "local", role: "viewer" }, { role: "viewer" }]) {
      await assert.rejects(verify(), /account receipt/);
    }
    for (const role of ["producer", "editor", undefined]) {
      receipt = { mode: "account", role };
      await assert.rejects(verify(), /real Viewer receipt/);
    }
    receipt = { mode: "account", role: "viewer" };
    for (count of [0, 2]) await assert.rejects(verify(), /matched/);
    count = 1;
    template = "z11-row2-default";
    await assert.rejects(verify(), /wrong seeded state/);
    template = "z11-row2-role-viewer";
    variant = sizes.find(size => size !== viewport);
    await assert.rejects(verify(), /wrong seeded state/);
    variant = viewport;
    await verify();
  }
});

test("held-pointer preview and cancel use real mouse and keyboard, not page scripts", async () => {
  const { runStep } = await import("../visual-fidelity-capture.mjs");
  const calls = [];
  const locator = { nth: () => locator, scrollIntoViewIfNeeded: async () => calls.push("scroll"),
    boundingBox: async () => ({ x: 10, y: 20, width: 100, height: 80 }) };
  const page = { locator: selector => { assert.equal(selector, "#card"); return locator; },
    mouse: { move: async (...args) => calls.push(["move", ...args]), down: async () => calls.push("down"), up: async () => calls.push("up") },
    keyboard: { press: async key => calls.push(key) } };
  assert.equal(await runStep(page, { action: "pointer-preview", target: { selector: "#card" }, x: .1, y: .5, dx: 24, dy: 24 }, "design", "1280x800"), "done");
  assert.equal(await runStep(page, { action: "pointer-cancel" }, "design", "1280x800"), "done");
  assert.deepEqual(calls, ["scroll", ["move", 20, 60], "down", ["move", 44, 84, { steps: 4 }], "Escape", "up"]);
});

test("Z11 plans prove exact tuple, actual receipt role, selected panel and both viewport dimensions", async () => {
  const { stateHook } = await import("./z11-row2.measure-state.mjs");
  const { regions } = await loadFidelityInputs();
  const prefix = "s03.dfz-z11-header-row2.";
  const regionFor = state => regions.regions.find(r => r.id === prefix + state);
  const fakePage = ({ role = "producer", mode = role === "viewer" ? "account" : "local", state = "role-producer", viewport = sizes[0],
    query = "", selected = "library", width = VIEWPORTS[viewport].width, count = 1, mounted = selected } = {}) => ({
    evaluate: async () => ({ role, mode }),
    viewportSize: () => ({ width, height: VIEWPORTS[viewport].height }),
    url: () => "http://localhost/next/?project=seed" + query,
    locator: selector => ({
      count: async () => selector.startsWith("#next-side-panel") ? Number(selector === ({ library: "#next-side-panel > [data-fpanel]", stash: "#next-side-panel > [data-cmt-stash]", comments: "#next-side-panel[data-z45-comments-panel]" })[mounted]) : count,
      getAttribute: async name => name === "data-df-lift" ? "z11-row2-" + state : viewport,
      locator: marker => ({
        count: async () => 1,
        getAttribute: async () => String(marker === ({ library: "[data-foot-btn]", stash: "[data-stash-btn]", comments: "[data-cmt-view-btn]" })[selected]),
      }),
    }),
  });
  for (const viewport of sizes) {
    for (const state of ["default", "role-producer", "stash", "comments", "role-viewer"]) {
      const r = regionFor(state);
      const role = state === "role-viewer" ? "viewer" : "producer";
      const panel = ["stash", "comments"].includes(state) ? state : "library";
      const plan = resolveState(r, [stateHook], { role });
      assert.ok(plan, r.id);
      const params = { role, mode: role === "viewer" ? "account" : "local", state: state === "default" ? "role-producer" : state, viewport,
        selected: panel, query: panel === "library" ? "" : "&panel=" + panel };
      await plan.verify({ page: fakePage(params), viewport });
      for (const wrong of [{ role: "researcher" }, { state: "wrong" }, { width: 1 },
        { selected: panel === "library" ? "stash" : "library" }, { mounted: panel === "library" ? "comments" : "library" }, { query: "&panel=invalid" }, { count: 2 }]) {
        await assert.rejects(plan.verify({ page: fakePage({ ...params, ...wrong }), viewport }), /wrong seeded state|matched 2 elements/);
      }
      assert.equal(resolveState({ ...r, state: "s03.invalid" }, [stateHook], { role }), null);
      assert.equal(resolveState({ ...r, app: { ...r.app, selector: "#wrong" } }, [stateHook], { role }), null);
      assert.equal(resolveState({ ...r, design: { selector: "#wrong" } }, [stateHook], { role }), null);
    }
    const editor = resolveState(regionFor("default"), [stateHook], { role: "editor" });
    await editor.verify({ page: fakePage({ role: "editor", state: "default", viewport }), viewport });
    assert.equal(resolveState(regionFor("role-producer"), [stateHook], { role: "editor" }), null);
    assert.equal(resolveState(regionFor("stash"), [stateHook], { role: "viewer" }), null);
    assert.equal(resolveState(regionFor("role-viewer"), [stateHook], { role: "producer" }), null);
  }
});

test("basic role header fixtures route exact states and reject foreign or stale account evidence", async () => {
  const { regions } = (await loadFidelityInputs()).regions;
  const roles = ["editor", "researcher", "viewer"];
  const selected = ["default", "role-researcher", "role-viewer"].map(suffix =>
    regions.find(r => r.id === "s03.dfz-z10.header-row1." + suffix));
  assert.deepEqual(selected.map(requiredRoleAccount), roles);
  assert.deepEqual(requestedRoleAccounts([...selected, ...selected]), { viewer: true, editor: true, researcher: true });
  assert.deepEqual(requestedRoleAccounts([selected[1]]), { viewer: false, editor: false, researcher: true });
  for (const r of selected) {
    assert.equal(requiredRoleAccount({ ...r, state: "tl1104.invalid" }), null);
    assert.equal(requiredRoleAccount({ ...r, app: { ...r.app, selector: "#foreign" } }), null);
  }
  const projectId = "synthetic-project", origin = "http://127.0.0.1:1234";
  const saved = { revision: 5, document: { title: "fixture" } };
  for (const role of roles) {
    const account = { actorId: "synthetic-" + role, origin: "http://127.0.0.1:1235", storageState: { cookies: [] } };
    const fixture = { origin, projectId, saved, [role]: account };
    let receipt = { project: { projectId }, head: saved, headerContext: { role, mode: "account" } };
    let access = { actorId: account.actorId, role, membershipVersion: 1 };
    const events = [];
    const probe = {
      goto: async url => events.push(url),
      locator: () => ({ waitFor: async () => {}, getAttribute: async key => key === "data-project-id" ? projectId : "5" }),
      evaluate: async (_fn, argument) => argument === projectId ? access : receipt,
      close: async () => events.push("page closed"),
    };
    const context = { newPage: async () => probe, close: async () => events.push("context closed") };
    const browser = { newContext: async options => {
      assert.equal(options.storageState, account.storageState);
      return context;
    } };
    assert.equal(await withRoleAccountSession(browser, fixture, role, async session => {
      assert.equal(session.context, context);
      assert.equal(session.origin, account.origin);
      assert.equal(session.role, role);
      return "captured";
    }), "captured");
    assert.deepEqual(events, [account.origin + "/next/?project=" + projectId, "page closed", "context closed"]);
    const neverCapture = () => assert.fail("unverified role reached capture");
    for (const wrong of [{ actorId: "foreign" }, { role: "producer" }, { membershipVersion: 0 }, { membershipVersion: 1.5 }]) {
      access = { actorId: account.actorId, role, membershipVersion: 1, ...wrong };
      await assert.rejects(withRoleAccountSession(browser, fixture, role, neverCapture));
      assert.deepEqual(events.slice(-2), ["page closed", "context closed"]);
    }
    access = { actorId: account.actorId, role, membershipVersion: 1 };
    receipt = { ...receipt, headerContext: { role, mode: "local" } };
    await assert.rejects(withRoleAccountSession(browser, fixture, role, neverCapture));
    receipt = { ...receipt, headerContext: { role, mode: "account" }, head: { ...saved, revision: 6 } };
    await assert.rejects(withRoleAccountSession(browser, fixture, role, neverCapture));
    await assert.rejects(withRoleAccountSession(browser, { ...fixture, origin: account.origin }, role, neverCapture), /separate seeded/);
  }
});
