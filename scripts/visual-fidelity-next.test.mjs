/* global document, getComputedStyle */
// DF-13 (#1137): the gate measures the new front end (/next/) on the seeded Harbor Lights project.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { URL } from "node:url";
import { test } from "node:test";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { setImmediate as tick } from "node:timers/promises";
import { LIBRARY_BADGE_COUNTS_TIMEOUT_MS } from "../packages/project-service-host/browser/next/library-badge-read.js";
import { LAUNCH_ARGS, compareCaptures, evidenceImages, NEXT_READY_TIMEOUT_MS, appHostsFor, appHostsForWork, captureRegionApp, captureSide, needsChromeFreeReference, newAppPageContext, nextProjectUrl, nextStatePlan, pauseClock, planRenderWork, reflowChromeFreeReference, selfCheckSide, selectNextCaptureApp, startSeededApp, summaryMarkdown, writeAppEvidence, youtubeMeasurementFailures } from "./visual-fidelity-capture.mjs";
import { blockingFailures, loadFidelityInputs, VIEWPORTS } from "./visual-fidelity.mjs";

test("#2476 Z41 base raster compositing is symmetric, scoped, geometry guarded and restored", async () => {
  const browser = await chromium.launch({ args: LAUNCH_ARGS });
  try {
    const { regions } = await loadFidelityInputs();
    const footers = regions.regions.filter(({ id }) => /^s03\.dfz-z41-footer-used-(single|multiple)\.default$/.test(id));
    assert.equal(footers.length, 2);
    for (const viewport of ["1280x800", "1024x768"]) {
      const page = await browser.newPage({ viewport: VIEWPORTS[viewport] });
      try {
        await page.clock.install();
        const footer = page.locator("#footer");
        const inline = () => footer.evaluate(element => [
          element.hasAttribute("style"), element.style.getPropertyValue("will-change"),
          element.style.getPropertyPriority("will-change"),
        ]);
        const nativeScreenshot = page.screenshot.bind(page);
        let expected, paints;
        page.screenshot = async options => {
          assert.deepEqual(await inline(), expected, "capture-time inline compositing");
          paints++;
          return nativeScreenshot(options);
        };
        const render = (attribute = "", action = '<button data-fplace>Add</button>') => page.setContent(
          `<style>#footer { min-height: 40px; }</style><body><div id="footer" ${attribute}>${action}</div></body>`);
        for (const locked of footers) {
          for (const side of ["design", "app"]) {
            const region = { ...locked, alignPageY: false, design: { selector: "#footer" }, app: { selector: "#footer" } };
            const attribute = side === "design" ? "" : 'style="will-change: opacity !important; color: red"';
            await render(attribute);
            const before = await inline();
            const geometry = await footer.boundingBox();
            expected = [true, "transform", "important"];
            paints = 0;
            const result = await captureSide(page, region, side, viewport, async () => {});
            assert.ok(result.base.stable && paints >= 2);
            assert.deepEqual(await inline(), before, "restored property, priority and attribute");
            assert.deepEqual(await footer.boundingBox(), geometry);
            if (side === "app") assert.equal(await footer.evaluate(element => element.style.color), "red");
            // A missing action is a valid negative capture, not a capture error.
            await render('style=""', "");
            assert.ok((await captureSide(page, region, side, viewport, async () => {})).base.stable);
            assert.deepEqual(await inline(), [true, "", ""]);
            // Failure during settle must still restore the original inline state.
            await render(attribute);
            await assert.rejects(captureSide(page, region, side, viewport, async () => {
              throw new Error("injected settle failure");
            }), /injected settle failure/);
            assert.deepEqual(await inline(), before, "restored property and attribute after settle failure");
            // will-change: transform makes the footer a containing block for
            // fixed children. A changed action box must reject, not be hidden.
            await render(attribute, '<button data-fplace style="position:fixed;top:0;left:0">Add</button>');
            await assert.rejects(captureSide(page, region, side, viewport, async () => {}), /changed geometry/);
            assert.deepEqual(await inline(), before);
            await render(attribute);
            expected = before;
            for (const unscoped of [{ ...region, id: "s03.dfz-z41-transcript-used-single-plain.default" },
              { ...region, status: "pending" }]) {
              await captureSide(page, unscoped, side, viewport, async () => {});
              assert.deepEqual(await inline(), before);
            }
            await captureSide(page, region, side, "other", async () => {});
            assert.deepEqual(await inline(), before);
          }
        }
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});

test("YouTube requires both app captures at each CI viewport even when pixels differ", async () => {
  const { states, regions } = await loadFidelityInputs();
  for (const viewport of ["1280x800", "1024x768"]) {
    const shards = [1, 2, 3].map(index => planRenderWork(states.states, regions.regions, states,
      { onlyViewports: [viewport], shard: { index, count: 3 } }));
    const captures = shards.map(work => work.flatMap(({ groups }) => groups.flatMap(({ regions }) =>
      regions.filter(region => region.app?.state === "youtube-presentation").map(region => ({
        region: region.id, viewport, app: { measured: true, pass: false },
      })))));
    assert.deepEqual(captures.flat().map(result => result.region).sort(),
      ["s16-youtube.default", "s16-youtube.highlight-fades"]);
    for (const [index, work] of shards.entries()) {
      const results = captures[index];
      assert.deepEqual(youtubeMeasurementFailures(work, results), []);
      assert.deepEqual(youtubeMeasurementFailures(work, [], true), []);
      for (const capture of results) {
        const missing = results.filter(result => result !== capture);
        assert.deepEqual(youtubeMeasurementFailures(work, missing),
          [`${capture.region} at ${viewport}: YouTube app capture missing`]);
        assert.deepEqual(youtubeMeasurementFailures(work, [...missing,
          { ...capture, app: { measured: false, captureFailed: true, reason: "selector failed" } }]),
          [`${capture.region} at ${viewport}: selector failed`]);
      }
    }
  }
});

const PANEL = { id: "s03.dfz-z45-comments.comments", reference: { design: "s03-r36" }, state: "s03.comments", design: { selector: "[data-cmt-sidebar]" } };
const SCROLLER = { ...PANEL, id: "s03.dfz-page-scroller.default", state: "s03.default", design: { selector: "[data-scroller]" } };
const FRAME = { ...SCROLLER, id: "s03.dfz-next-frame.default", design: { selector: '[data-frame="1"]' } };

test("#1768 reference reflow is confined to the full-height r36 regions", async () => {
  assert.equal(needsChromeFreeReference(PANEL), true);
  assert.equal(needsChromeFreeReference({ ...PANEL, id: "s03.dfz-z45-comments.header" }), false);
  assert.equal(needsChromeFreeReference({ ...PANEL, reference: { design: "s03-r29" } }), false);
  const { regions } = await loadFidelityInputs();
  const chosen = regions.regions.filter(needsChromeFreeReference);
  assert.deepEqual(chosen.map(({ id }) => id).filter((id) => !id.startsWith("s03.dfz-z40-library.")).sort(),
    [FRAME.id, SCROLLER.id, PANEL.id].sort());
  assert.deepEqual(chosen.filter(({ status }) => status === "locked").map(({ id }) => id), [PANEL.id]);
  for (const region of chosen) assert.ok(!region.route?.length, `${region.id}: a routed region is captured another way`);
});

test("#1768 only a pending region proves repeatability on its original capture", () => {
  const plain = { base: "base", routes: [] }, reflowed = { ...plain, original: "original" };
  assert.deepEqual(selfCheckSide({ status: "pending" }, reflowed), { base: "original", routes: [] });
  assert.equal(selfCheckSide({ status: "locked" }, reflowed), reflowed);
  for (const status of ["pending", "locked"]) assert.equal(selfCheckSide({ status }, plain), plain);
});

test("#1768 hiding the drawn strip gives the page and panel exactly its 30 px, and the frame none", async () => {
  const browser = await chromium.launch({ args: LAUNCH_ARGS });
  try {
    for (const [name, { width, height }] of Object.entries(VIEWPORTS)) {
      const page = await browser.newPage({ viewport: { width, height } });
      const panelWidth = width === 1280 ? 340 : 300, pageWidth = width === 1280 ? 933 : 717;
      const contentHeight = height === 800 ? 610 : 580;
      const show = (strip = "height:var(--titlebar-h)", panel = "") => page.setContent(`<body style="margin:0"><div data-frame="1" style="--titlebar-h:30px;width:${width}px;height:${height}px;display:flex;flex-direction:column">
        <div style="${strip};flex:none">vera.suite / script-to-timeline / harbor-lights-explainer</div>
        <div data-product-nav="1" style="height:${height - contentHeight - 30 - 0.421875}px;flex:none"></div>
        <div style="flex:1;display:flex"><div data-scroller style="width:${pageWidth}px"></div><aside data-cmt-sidebar="1" style="width:${panelWidth}px;${panel}"></aside></div></div>`);
      const all = [FRAME, SCROLLER, PANEL];
      await show();
      assert.equal((await page.locator('[data-cmt-sidebar="1"]').boundingBox()).height, contentHeight + 0.421875);
      const size = (w) => ({ original: { width: w, height: contentHeight }, reflowed: { width: w, height: contentHeight + 30 } });
      assert.deepEqual(await reflowChromeFreeReference(page, all, name), {
        [FRAME.id]: { original: { width, height }, reflowed: { width, height } },
        [SCROLLER.id]: size(pageWidth), [PANEL.id]: size(panelWidth),
      });
      await assert.rejects(reflowChromeFreeReference(page, all, name), /unexpected mock chrome/);
      await show("height:30px");
      await assert.rejects(reflowChromeFreeReference(page, all, name), /unexpected mock chrome/);
      await show(undefined, `height:${contentHeight}px`);
      await assert.rejects(reflowChromeFreeReference(page, [PANEL], name), /did not reflow by exactly the approved 30 px/);
      await show(undefined, `width:${panelWidth - 1}px`);
      await assert.rejects(reflowChromeFreeReference(page, [PANEL], name), /unexpected original geometry/);
      await page.close();
    }
  } finally { await browser.close(); }
});

const seeded = { origin: "http://127.0.0.1:41234", projectId: "c7120289-0914-5a17-a07c-00c5e7ce3dff", saved: { revision: 119 } };
const fakePage = (state) => ({ context: () => ({ storageState: async () => state }) });

test("seeds once and keeps the seeded host open until the gate stops it", async () => {
  const account = { origin: "http://127.0.0.1:41235", storageState: { cookies: [] } };
  const viewer = { origin: "http://127.0.0.1:41236", actorId: "fixture-viewer", storageState: { cookies: [] } };
  const events = [];
  const seedRun = async (afterSeed, options) => {
    assert.deepEqual(options, { viewer: true });
    events.push("seeding");
    await afterSeed({ ...seeded, account, viewer, page: fakePage({ origins: [{ origin: seeded.origin, localStorage: [] }] }) });
    events.push("host closed");
    return { projectId: seeded.projectId };
  };
  const app = await startSeededApp(seedRun, { viewer: true });
  assert.equal(app.origin, seeded.origin);
  assert.deepEqual(app.account, account);
  assert.deepEqual(app.viewer, viewer);
  assert.deepEqual(app.saved, seeded.saved);
  assert.equal(app.projectId, seeded.projectId);
  assert.equal(app.revision, 119);
  assert.deepEqual(app.storageState, { origins: [{ origin: seeded.origin, localStorage: [] }] });
  await tick();
  assert.deepEqual(events, ["seeding"], "the host stays up while the gate measures");
  await app.stop();
  assert.deepEqual(events, ["seeding", "host closed"]);
});

test("a seed that fails, or ends without reaching the project, fails the start", async () => {
  await assert.rejects(startSeededApp(async () => { throw new Error("the fidelity host exited (1)"); }), /host exited/u);
  await assert.rejects(startSeededApp(async () => ({})), /without opening the project/u);
});

test("the gate starts only the hosts its selected regions need", () => {
  const region = (state) => ({ id: state ?? "none", app: state ? { state } : null });
  assert.deepEqual(appHostsFor([region(null)]), { classic: false, next: false });
  assert.deepEqual(appHostsFor([region("new-project"), region("home")]), { classic: true, next: false });
  assert.deepEqual(appHostsFor([region("next-project")]), { classic: false, next: true });
  assert.deepEqual(appHostsFor([region("next-project"), region("new-project")]), { classic: true, next: true });
});

test("the next-project state opens /next/ on the seeded project", () => {
  assert.equal(nextProjectUrl(seeded), "http://127.0.0.1:41234/next/?project=c7120289-0914-5a17-a07c-00c5e7ce3dff");
});

test("a /next/ state comes from the df-lift state hooks, and an unreachable one says why", async () => {
  const base = { id: "s03.dfz-frame.default", state: "s03.default", app: { state: "next-project" } };
  assert.deepEqual((await nextStatePlan(base, [])).plan.query, {});
  const hook = { matches: (region) => region.id === "s03.dfz-z45.comments", plan: () => ({ query: { "panel": "comments" } }) };
  const comments = { ...base, id: "s03.dfz-z45.comments", state: "s03.comments" };
  assert.deepEqual((await nextStatePlan(comments, [hook])).plan.query, { "panel": "comments" });
  assert.equal(nextProjectUrl(seeded, { "panel": "comments" }),
    "http://127.0.0.1:41234/next/?project=c7120289-0914-5a17-a07c-00c5e7ce3dff&panel=comments");
  const stash = await nextStatePlan({ ...base, id: "s03.dfz-z44.stash", state: "s03.stash" }, [hook]);
  assert.equal(stash.plan, null);
  assert.match(stash.reason, /cannot reach state s03.stash/u);
  const declared = await nextStatePlan({ ...base, state: "s03.stash-empty",
    app: { state: "next-project", unreachable: "The seeded project always has Stash items." } }, []);
  assert.equal(declared.reason, "The seeded project always has Stash items.");
});

test("the /next/ ready wait covers visible Library reads and hidden badge reads (#1384, #1394)", async () => {
  const appReadTimeoutMs = 12_000;
  for (const file of ["read-project.js", "z42-catalog.js"]) {
    const source = await readFile(path.join(import.meta.dirname, "../packages/project-service-host/browser/next", file), "utf8");
    if (file === "read-project.js") {
      // #1394: the shared read closure takes an optional per-call timeout; the default stays 12 s
      // and only the count-only badge read may raise it, capped at 60 s.
      assert.match(source, /options\?\.timeoutMs \?\? 12_000/u, `${file} defaults a read to 12 s`);
      assert.match(source, /AbortSignal\.timeout\(timeoutMs\)/u, `${file} still bounds every read`);
    } else {
      assert.match(source, /AbortSignal\.timeout\(12_000\)/u, `${file} still times out a read at 12 s`);
    }
  }
  assert.ok(NEXT_READY_TIMEOUT_MS > 3 * appReadTimeoutMs, "ready wait exceeds the chained read timeouts");
  // Account, parallel metadata/document, access, then the Producer-only roster.
  for (const [role, stages] of [["Editor", 3], ["Producer", 4]]) {
    const hiddenLibraryMs = stages * appReadTimeoutMs + LIBRARY_BADGE_COUNTS_TIMEOUT_MS;
    assert.ok(NEXT_READY_TIMEOUT_MS > hiddenLibraryMs, `${role} needs more than ${hiddenLibraryMs} ms for capture`);
  }
  assert.ok(Number.isFinite(NEXT_READY_TIMEOUT_MS), "a page that never becomes ready still fails");
});

test("invalid next state plans fail only their region; a later region is measured", async () => {
  const base = { id: "default", state: "s03.default", app: { state: "next-project" } };
  const reason = "The seeded project always has Stash items.";
  const hook = { matches: (region) => region.id === "conflict", plan: () => ({ query: {} }) };
  const hooks = [hook, { ...hook }];
  const cases = [
    [{ ...base, id: "short", app: { ...base.app, unreachable: "no" } }, /app.unreachable needs a specific reason/u],
    [{ ...base, id: "typed", app: { ...base.app, unreachable: true } }, /app.unreachable needs a specific reason/u],
    [{ ...base, id: "conflict" }, /ambiguous state hook/u],
    [{ ...base, id: "contradiction", app: { ...base.app, unreachable: reason } }, /declared unreachable but the seeded app reaches it/u],
  ];
  const calls = [];
  const measure = async (plan) => {
    calls.push(plan);
    return { measured: true, pass: true };
  };
  const results = [];
  for (const [region, diagnostic] of cases) {
    const app = await captureRegionApp(region, measure, hooks);
    assert.equal(app.measured, false);
    assert.equal(app.pass, false);
    assert.equal(app.captureFailed, true);
    assert.match(app.reason, diagnostic);
    assert.ok(app.reason.includes(region.id));
    results.push({ region: region.id, viewport: "1280x800", status: "pending", selfCheck: { pass: true }, app });
  }
  assert.deepEqual(calls, [], "invalid plans never open the app");
  assert.deepEqual(await captureRegionApp(base, measure, hooks), { measured: true, pass: true });
  assert.deepEqual(calls, [{ query: {}, label: "live seeded default" }]);
  assert.deepEqual(blockingFailures(results), [], "pending capture failures are report-only");
  const locked = { ...results[0], status: "locked" };
  const failures = blockingFailures([locked, ...results.slice(1)]);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /short at 1280x800: locked region: .*app.unreachable needs a specific reason/u);
});

test("the per-region capture preserves ordinary refusal, classic capture and measurement failures", async () => {
  const base = { id: "stash", state: "s03.stash", app: { state: "next-project" } };
  const reason = "The seeded project always has Stash items.";
  const neverMeasure = () => assert.fail("unreachable region must not be measured");
  assert.deepEqual(await captureRegionApp({ ...base, app: { ...base.app, unreachable: reason } }, neverMeasure, []),
    { measured: false, reason });
  assert.deepEqual(await captureRegionApp(base, neverMeasure, []),
    { measured: false, reason: "the seeded /next/ cannot reach state s03.stash yet (no df-lift state hook)" });
  assert.deepEqual(await captureRegionApp({ ...base, id: "header.role-viewer" }, neverMeasure, []),
    { measured: false, reason: "the seeded /next/ cannot reach state s03.stash yet (no df-lift state hook)" });
  const next = { ...base, state: "s03.default" };
  assert.deepEqual(await captureRegionApp(next, async () => { throw new Error("selector missing\nextra details"); }, []),
    { measured: false, pass: false, captureFailed: true, reason: "app side could not be captured: selector missing" });
  const classic = { ...base, app: { state: "home" } };
  assert.deepEqual(await captureRegionApp(classic, async (plan) => {
    assert.equal(plan, undefined);
    return { measured: true, pass: false };
  }, [{ matches: () => assert.fail("classic capture must not resolve next state") }]), { measured: true, pass: false });
});

test("app evidence writes all three pictures or rejects even a pending capture", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "fidelity-evidence-"));
  const picture = value => ({ width: 1, height: 1, data: Buffer.from([value, 0, 0, 255]) });
  const bytes = PNG.sync.write(picture(1));
  const files = ["app.png", "app-overlay.png", "app-diff.png"];
  const region = { id: "pending", status: "pending", app: { state: "home" } };
  const report = { measured: true, pass: false, summary: "1 px changed" };
  const measure = async () => ({ ...report, evidence: { bytes, overlay: picture(2), diff: picture(3) } });
  const run = dir => captureRegionApp(region, measure, [], result => writeAppEvidence(dir, result));
  try {
    assert.deepEqual(await run(folder), report);
    for (const [i, file] of files.entries()) {
      const actual = await readFile(path.join(folder, file));
      assert.deepEqual(actual, PNG.sync.write(picture(i + 1)));
      const blocked = path.join(folder, "blocked-" + i);
      await mkdir(path.join(blocked, file), { recursive: true });
      await assert.rejects(run(blocked), error => {
        assert.match(error.message, /evidence write error/iu);
        assert.ok(error.message.includes(path.join(blocked, file)));
        assert.equal(error.cause?.code, "EISDIR");
        return true;
      });
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("app evidence finalizer runs only for measured captures, outside the capture failure boundary", async () => {
  const region = { id: "default", state: "s03.default", app: { state: "next-project" } };
  const measured = { measured: true, pass: true };
  const finalize = () => { throw new Error("finalizer failure"); };
  await assert.rejects(captureRegionApp(region, async () => measured, [], finalize), /finalizer failure/u);
  const neverFinalize = () => assert.fail("unmeasured capture must not finalize");
  const failed = await captureRegionApp(region, async () => { throw new Error("selector missing"); }, [], neverFinalize);
  assert.equal(failed.captureFailed, true);
  const unreachable = await captureRegionApp({ ...region, state: "s03.stash" }, () => assert.fail("unreachable"), [], neverFinalize);
  assert.equal(unreachable.measured, false);
  assert.equal(unreachable.captureFailed, undefined);
});

test("summary warns once near the top only when all attempted app captures failed", () => {
  const failed = { measured: false, captureFailed: true, reason: "selector missing" };
  const skipped = { measured: false, reason: "app skipped (--no-app)" };
  const unreachable = { measured: false, reason: "not reachable in the app yet" };
  const measured = pass => ({ measured: true, pass, summary: pass ? "identical" : "1 px changed" });
  const warning = /all attempted app captures failed/giu;
  const render = apps => summaryMarkdown({
    pass: true, references: { pass: true, checked: [] }, font: { interAvailable: true },
    environment: { chromium: "test", chromiumRevision: "test" }, failures: [],
    states: [{ state: "s03.default", selfCheck: { pass: true } }],
    results: apps.map((app, i) => ({ region: "region-" + i, viewport: "1280x800",
      status: "pending", selfCheck: { pass: true }, app })),
  });
  for (const apps of [[failed], [failed, skipped, failed, unreachable]]) {
    const summary = render(apps);
    assert.equal([...summary.matchAll(warning)].length, 1);
    assert.ok(summary.search(warning) < summary.indexOf("### State book"));
    assert.match(summary, /gate: pass/u);
    assert.match(summary, /selector missing/u);
  }
  for (const apps of [[], [skipped, unreachable], [failed, measured(true)], [failed, measured(false)], [measured(false)]]) {
    assert.doesNotMatch(render(apps), warning);
  }
});

test("shard planning preserves empty and routed groups and selects hosts from actual viewport work", () => {
  const [wide, narrow] = Object.keys(VIEWPORTS);
  const state = (id, viewports = [wide, narrow]) => ({ id, viewports });
  const states = [state("empty"), state("classic"), state("wide-next", [wide]), state("design-only")];
  const book = { states };
  const regions = [
    { id: "classic-region", state: "classic", app: { state: "home" }, viewports: [wide, narrow] },
    { id: "next-region", state: "wide-next", app: { state: "next-project" }, viewports: [wide] },
    { id: "design-region", state: "design-only", app: null, viewports: [wide, narrow] },
    { id: "routed", state: "classic", app: { state: "next-project" }, routes: [{}], design: {}, viewports: [narrow] },
    { id: "standalone", reference: {}, design: {}, app: null, viewports: [wide] },
  ];
  const plan = (options) => planRenderWork(states, regions, book, options);
  const keys = work => work.map(({ viewportName, groups }) => [viewportName, groups.map(g => g.key)]);
  const all = plan();
  assert.deepEqual(keys(all), [
    [wide, ["empty", "classic", "wide-next", "design-only", "standalone"]],
    [narrow, ["empty", "classic", "design-only", "routed"]],
  ]);
  assert.deepEqual(all[0].groups[0].regions, []);
  assert.deepEqual(all[1].groups[1].regions.map(r => r.id), ["classic-region"]);
  assert.deepEqual(all[1].groups[3].regions.map(r => r.id), ["routed"]);
  const shards = [1, 2, 3].map(index => plan({ shard: { index, count: 3 } }));
  assert.deepEqual(keys(shards[0]), [[wide, ["empty", "design-only"]], [narrow, ["empty", "routed"]]]);
  assert.deepEqual(keys(shards[1]), [[wide, ["classic", "standalone"]], [narrow, ["classic"]]]);
  assert.deepEqual(keys(shards[2]), [[wide, ["wide-next"]], [narrow, ["design-only"]]]);
  for (const [i, { groups }] of all.entries()) {
    const combined = shards.flatMap(shard => shard[i].groups.map(group => group.key));
    assert.deepEqual(combined.sort(), groups.map(group => group.key).sort(), "every group assigned exactly once");
  }
  assert.deepEqual(appHostsForWork(shards[0]), { classic: false, next: true }, "next needed only in narrow viewport");
  assert.deepEqual(appHostsForWork(shards[1]), { classic: true, next: false }, "classic-only shard must not seed");
  assert.deepEqual(appHostsForWork(shards[2]), { classic: false, next: true });
  const wideOnly = plan({ onlyViewports: [wide], shard: { index: 1, count: 3 } });
  assert.deepEqual(keys(wideOnly), [[wide, ["empty", "design-only"]]]);
  assert.deepEqual(appHostsForWork(wideOnly), { classic: false, next: false }, "excluded narrow viewport must not seed");
  assert.deepEqual(appHostsForWork(all), { classic: true, next: true });
  assert.deepEqual(appHostsForWork(all, true), { classic: false, next: false });
  assert.deepEqual(appHostsForWork(plan({ shard: { index: 6, count: 6 } })), { classic: false, next: false });

  const aligned = { id: "aligned", state: "classic", alignPageY: true, design: { selector: "#card" },
    app: { state: "home", selector: "#card" }, viewports: [wide] };
  const [withAlignment] = planRenderWork(states, [aligned, ...regions], book, { onlyViewports: [wide] });
  assert.deepEqual(withAlignment.groups.slice(0, -1), all[0].groups);
  assert.deepEqual(withAlignment.groups.at(-1).regions, [aligned]);
  assert.equal(withAlignment.groups.at(-1).routed, true);
});

test("the actual Z10, Z20 and Z21 gate fixtures resolve under the producer seed", async () => {
  const { headerFixtureKeys, headerFixtureFor, headerRoleAccount } = await import("./df-lift/z10-header.measure-state.mjs");
  const { discoverStateHooks } = await import("./df-lift/measure-region.mjs");
  const hooks = await discoverStateHooks();
  const { regions } = await loadFidelityInputs();
  const byId = new Map(regions.regions.map(region => [region.id, region]));
  const fixtures = [
    ...headerFixtureKeys.map(suffix => ["s03.dfz-z10.header-row1." + suffix, {}]),
    ["s03.dfz-z20-section.default", {}],
    ["s03.dfz-z20-row-frame.default", {}],
    ["s03.dfz-z21-prose.default", {}],
    ["s03.dfz-z21-prose.text-small", { text: "small" }],
    ["s03.dfz-z21-prose.thumbs-off", { thumbs: "0" }],
  ];
  for (const [id, query] of fixtures) {
    const region = byId.get(id);
    assert.ok(region, id);
    assert.equal(region.app.state, "next-project", id);
    assert.deepEqual(region.viewports, Object.keys(VIEWPORTS), id);
    if (id.startsWith("s03.dfz-z10.")) assert.ok(headerFixtureFor(region), id);
    const resolved = await nextStatePlan(region, hooks);
    if (headerRoleAccount(region) || id.endsWith(".made-viewer")) {
      assert.deepEqual(resolved, { plan: null,
        reason: `the seeded /next/ cannot reach state ${region.state} yet (no df-lift state hook)` });
    } else {
      assert.ok(resolved.plan, id);
      assert.deepEqual(resolved.plan.query, query, id);
      if (id.startsWith("s03.dfz-z10.") || id.startsWith("s03.dfz-z21-")) {
        assert.equal(typeof resolved.plan.verify, "function", id);
      }
    }
  }
});

test("a setup key press scrolls at once, so a capture never lands mid-scroll (#1144 z23 spine)", async () => {
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    await page.setContent("<div style=\"height: 5000px\"></div>");
    await page.evaluate(() => globalThis.scrollTo(0, 2000));
    await page.keyboard.press("ArrowUp");
    // Read straight away: an animated scroll would still be near 2000.
    assert.equal(await page.evaluate(() => globalThis.scrollY), 1960);
  } finally {
    await browser.close();
  }
});

// PR #1410/#1416: page.clock belongs to the browser context. When app pages shared one context, a
// concurrent region's settle (runFor) moved this page's clock past the time it had just read, so
// pauseAt failed "Cannot fast-forward to the past"; its pauseAt also froze pages still loading.
test("concurrent app pages keep their own clocks", async () => {
  const server = http.createServer((request, response) => response.end("<p>app</p>"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  const fixed = new Date("2026-12-04T15:00:00.000Z");
  const open = async (context) => {
    const page = await context.newPage();
    await page.clock.install({ time: fixed });
    await page.goto(url);
    return page;
  };
  // Region A reads its time to pause at; region B settles in between.
  const interleave = async (a, b) => {
    const now = await a.evaluate(() => Date.now());
    await pauseClock(b);
    await b.clock.runFor(20_000);
    await a.clock.pauseAt(now + 1_000);
  };
  try {
    const shared = await browser.newContext();
    await assert.rejects(interleave(await open(shared), await open(shared)), /fast-forward to the past/u,
      "Playwright still shares one clock per context; this test guards the fix below");
    await shared.close();
    const [first, second] = [await newAppPageContext(browser, null), await newAppPageContext(browser, null)];
    await interleave(await open(first), await open(second));
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
});

test("a capture comparison uses the exception's approved size and masks the strip only in its evidence (#1449, #1465)", () => {
  const flat = (width, height) => ({ width, height, data: new Uint8Array(width * height * 4).fill(255) });
  const capture = (png) => ({ base: { png, structure: [], stable: true }, routes: [] });
  const pixel = (png, x, y) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x + 1) * 4)];
  const blue = [55, 114, 220, 255];
  const size = { design: { width: 4, height: 2 }, app: { width: 4, height: 3 } };
  const strip = { x: 0, y: 2, width: 4, height: 1 };
  const design = capture(flat(4, 2));
  const app = capture(flat(4, 3));

  const accepted = compareCaptures(design, app, { sizes: [size], rectangles: [strip] });
  assert.equal(accepted.pass, true);
  assert.deepEqual(accepted.pixels.acceptedSize, size);
  for (let x = 0; x < 4; x += 1) {
    assert.deepEqual(pixel(accepted.images.diff, x, 2), [246, 247, 248, 255], "an accepted size's masked strip is unchanged in the diff image");
    assert.deepEqual(pixel(accepted.images.overlay, x, 2), [242, 243, 245, 255], "and in the overlay");
  }

  const partial = compareCaptures(design, app, { sizes: [size], rectangles: [{ x: 0, y: 2, width: 2, height: 1 }] });
  assert.equal(partial.pass, false, "an uncovered strip pixel still counts as changed");
  assert.deepEqual(pixel(partial.images.diff, 1, 2), [246, 247, 248, 255], "the covered part is masked");
  assert.deepEqual(pixel(partial.images.diff, 3, 2), blue, "the uncovered part is still shown");

  const noSize = compareCaptures(design, app, { rectangles: [strip] });
  assert.equal(noSize.pixels.geometryMatch, false, "no size exception: still a size difference");
  assert.deepEqual(pixel(noSize.images.diff, 0, 2), blue, "no accepted size: the strip is shown even under a rectangle");

  const wrong = compareCaptures(design, capture(flat(4, 4)), { sizes: [size], rectangles: [strip] });
  assert.equal(wrong.pass, false, "any other size fails");
  assert.equal(wrong.pixels.acceptedSize, undefined);
  for (let y = 2; y < 4; y += 1) {
    assert.deepEqual(pixel(wrong.images.diff, 0, y), blue, "a rejected size still shows its extra rows");
    assert.deepEqual(pixel(wrong.images.overlay, 0, y), blue, "in the overlay too");
  }

  assert.deepEqual(pixel(evidenceImages(design.base.png, app.base.png).diff, 0, 2), blue,
    "the two-argument callers (self-diff, revisions) still paint every one-sided strip");
});

test("gate selects isolated saved fixture before navigation, without replacing the base app", async () => {
  const make = projectId => ({ projectId, revision: 0, digest: "sha256:" + "b".repeat(64), document: { projectId } });
  const base = make(seeded.projectId), saved = make("selected");
  const app = await startSeededApp(async afterSeed => afterSeed({ ...seeded, saved: base,
    readSaved: async () => base, page: fakePage({ cookies: [] }) }));
  try {
    const plan = { provisionFixture: async () => ({ projectId: "selected", saved, readSaved: async () => saved }) };
    const picked = await selectNextCaptureApp(app, plan);
    assert.equal(picked.projectId, "selected");
    assert.equal(picked.selected.saved, saved);
    assert.equal(new URL(nextProjectUrl(picked)).searchParams.get("project"), "selected");
    assert.equal(await selectNextCaptureApp(app, {}), app);
    assert.equal(app.projectId, seeded.projectId);
    await assert.rejects(selectNextCaptureApp(app, { provisionFixture: async () => { throw Error("403"); } }), /403/);
    await assert.rejects(selectNextCaptureApp(app, { ...plan, signedIn: true }), /enrolled seed/);
    assert.throws(() => nextProjectUrl(picked, { project: seeded.projectId }), /cannot select/);
  } finally { await app.stop(); }
});

test("Viewer gate routing requires a separate verified account and leaves other regions unchanged", async () => {
  const { captureAccount, viewerCaptureSession } = await import("./visual-fidelity-capture.mjs");
  const region = { id: "s03.dfz-z35-return.role-viewer", state: "s03.role-viewer", app: { state: "next-project" } };
  const viewer = { origin: "http://127.0.0.1:41236", actorId: "fixture-viewer", storageState: { cookies: [] } };
  const account = { origin: "http://127.0.0.1:41235", storageState: { cookies: [] } };
  const app = { ...seeded, viewer, account };
  const hook = { matches: r => r.id === region.id, plan: () => ({ query: {}, label: "viewer" }) };
  const never = () => assert.fail("must not capture");
  assert.equal((await captureRegionApp(region, never, [hook])).measured, false);
  assert.equal(await captureAccount(app, region, {}), viewer);
  assert.equal(await captureAccount(app, { ...region, id: "default" }, { signedIn: true }), account);
  assert.equal(await captureAccount(app, { ...region, id: "default" }, {}), null);
  await assert.rejects(captureAccount({ ...app, viewer: undefined }, region, {}), /separate/);
  await assert.rejects(captureAccount(app, region, { signedIn: true }), /Producer/);
  await assert.rejects(captureAccount(app, region, { provisionFixture: async () => assert.fail("must not provision") }), /enrolled seed/);
  let role = "viewer", closed = 0;
  const browser = { newContext: async ({ storageState }) => {
    assert.equal(storageState, viewer.storageState);
    return { close: async () => closed++, newPage: async () => ({
      goto: async url => assert.equal(url, viewer.origin + "/next/?project=" + seeded.projectId),
      locator: () => ({ waitFor: async () => {}, getAttribute: async key => key === "data-project-id" ? seeded.projectId : "119" }),
      evaluate: async () => ({ project: { projectId: seeded.projectId }, head: seeded.saved, headerContext: { mode: "account", role } }),
      close: async () => closed++,
    }) };
  } };
  const session = r => viewerCaptureSession(browser, app, r);
  assert.deepEqual(await captureRegionApp(region, async plan => {
    assert.equal(plan.label, "viewer");
    return { measured: true, pass: true };
  }, [hook], undefined, session), { measured: true, pass: true });
  assert.equal(closed, 2);
  role = "producer";
  const refused = await captureRegionApp(region, never, [hook], undefined, session);
  assert.equal(refused.captureFailed, true);
  assert.match(refused.reason, /actual Viewer membership/);
  assert.equal(closed, 4);
  assert.equal(await session({ ...region, id: "s03.dfz-z20-row-frame.role-viewer" }), undefined);
  assert.equal(closed, 4);
  assert.equal(blockingFailures([{ region: region.id, viewport: "1280x800", status: "locked",
    selfCheck: { pass: true }, app: refused }]).length, 1);
});


test("Z30 gate uses the exact standalone Wide and named Tight Viewer account routes", async () => {
  const { captureAccount, viewerCaptureSession } = await import("./visual-fidelity-capture.mjs");
  const { stateHook } = await import("./df-lift/z30-on-camera.measure-state.mjs");
  const { withMeasurementState } = await import("./df-lift/measure-region.mjs");
  const { regions } = await loadFidelityInputs();
  const viewer = { origin: "http://127.0.0.1:41236", actorId: "fixture-viewer", storageState: { cookies: [] } };
  const app = { ...seeded, viewer };
  let role = "viewer", mode = "account", head = seeded.saved, closed = 0;
  const browser = { newContext: async ({ storageState }) => {
    assert.equal(storageState, viewer.storageState);
    return { close: async () => closed++, newPage: async () => ({
      goto: async url => assert.equal(url, viewer.origin + "/next/?project=" + seeded.projectId),
      locator: () => ({ waitFor: async () => {}, getAttribute: async key => key === "data-project-id" ? seeded.projectId : "119" }),
      evaluate: async () => ({ project: { projectId: seeded.projectId }, head, headerContext: { mode, role } }),
      close: async () => closed++,
    }) };
  } };
  const session = r => viewerCaptureSession(browser, app, r);
  const never = () => assert.fail("must not capture");
  for (const framing of ["wide", "tight"]) {
    const region = regions.regions.find(r => r.id === "s03.dfz-z30-oc-" + framing + ".role-viewer");
    assert.equal((await captureRegionApp(region, never, [stateHook])).measured, false);
    assert.equal(await captureAccount(app, region, {}), viewer);
    await assert.rejects(captureAccount({ ...app, viewer: undefined }, region, {}), /separate/);
    await assert.rejects(captureAccount(app, region, { signedIn: true }), /Producer/);
    const wrong = { ...region, state: framing === "wide" ? "s03.role-viewer" : undefined };
    assert.equal(await session(wrong), undefined);
    assert.equal(await captureAccount(app, wrong, {}), null);
    assert.equal((await captureRegionApp(wrong, never, [stateHook], undefined, session)).measured, false);
    for (const viewport of region.viewports) {
      const measure = async (plan, afterRole = "viewer") => {
        assert.deepEqual(plan.query, {});
        let pageRole = "viewer";
        const page = {
          evaluate: async () => ({ mode: "account", role: pageRole }),
          locator(selector) {
            assert.equal(selector, region.app.selector);
            return { count: async () => 1, getAttribute: async key =>
              key === "data-df-lift" ? "z30-oc-viewer-" + framing : viewport };
          },
        };
        return withMeasurementState(plan, { page, viewport }, () => {
          pageRole = afterRole;
          return { measured: true, pass: true };
        });
      };
      const before = closed;
      assert.deepEqual(await captureRegionApp(region, measure, [stateHook], undefined, session),
        { measured: true, pass: true });
      assert.equal(closed, before + 2);
      const after = await captureRegionApp(region, plan => measure(plan, "producer"), [stateHook], undefined, session);
      assert.equal(after.captureFailed, true);
      assert.match(after.reason, /real Viewer receipt/);
      for (const change of [
        () => { role = "producer"; }, () => { mode = "local"; }, () => { head = { ...seeded.saved, revision: 120 }; },
      ]) {
        change();
        const refused = await captureRegionApp(region, never, [stateHook], undefined, session);
        assert.equal(refused.captureFailed, true);
        role = "viewer"; mode = "account"; head = seeded.saved;
      }
      assert.equal(closed, before + 10);
    }
  }
});

test("Z32 gate enrolls only the exact still Viewer and rechecks the capture receipt", async () => {
  const { captureAccount, viewerCaptureSession } = await import("./visual-fidelity-capture.mjs");
  const { stateHook } = await import("./df-lift/z32-cards.measure-state.mjs");
  const { withMeasurementState } = await import("./df-lift/measure-region.mjs");
  const { regions } = await loadFidelityInputs();
  const region = regions.regions.find(r => r.id === "s03.dfz-z32-still.role-viewer");
  const viewer = { origin: "http://127.0.0.1:41236", actorId: "fixture-viewer", storageState: { cookies: [] } };
  const app = { ...seeded, viewer };
  let role = "viewer", mode = "account", head = seeded.saved, closed = 0;
  const browser = { newContext: async ({ storageState }) => {
    assert.equal(storageState, viewer.storageState);
    return { close: async () => closed++, newPage: async () => ({
      goto: async url => assert.equal(url, viewer.origin + "/next/?project=" + seeded.projectId),
      locator: () => ({ waitFor: async () => {}, getAttribute: async key => key === "data-project-id" ? seeded.projectId : "119" }),
      evaluate: async () => ({ project: { projectId: seeded.projectId }, head, headerContext: { mode, role } }),
      close: async () => closed++,
    }) };
  } };
  const session = r => viewerCaptureSession(browser, app, r);
  const never = () => assert.fail("must not capture");
  assert.equal((await captureRegionApp(region, never, [stateHook])).measured, false);
  assert.equal(await captureAccount(app, region, {}), viewer);
  await assert.rejects(captureAccount({ ...app, viewer: undefined }, region, {}), /separate/);
  await assert.rejects(captureAccount({ ...app, viewer: { ...viewer, origin: app.origin } }, region, {}), /separate/);
  await assert.rejects(captureAccount(app, region, { signedIn: true }), /Producer/);
  for (const wrong of [{ ...region, state: undefined }, { ...region, state: "s03.default" },
    { ...region, id: "s03.dfz-z32-unpicked.role-viewer" }]) {
    assert.equal(await session(wrong), undefined);
    assert.equal(await captureAccount(app, wrong, {}), null);
    assert.equal((await captureRegionApp(wrong, never, [stateHook], undefined, session)).measured, false);
  }
  const row = /data-z20-block="([^"]+)"/u.exec(region.app.selector)[1];
  for (const viewport of region.viewports) {
    const good = { card: { kind: "still", detail: "Harbor entrance overview", occurrenceId: "s", payloadId: "p",
      rowId: row, selected: true, pending: false, placement: "content", ordinal: 0 },
      occurrence: "s", firstOccurrence: "s", payload: "p", slot: "s", row, rowId: row, block: row,
      mount: "right", blockType: "narration", rowType: "narration", placement: "content",
      kind: "still", order: "0", selected: "true", pending: "false", variant: viewport,
      template: "z32-still-viewer", expectedTemplate: "z32-still-viewer", mode: "account", role: "viewer", controls: 0 };
    const measure = async (plan, after = {}) => {
      assert.deepEqual(plan.query, {});
      let result = good;
      const page = { locator(selector) {
        assert.equal(selector, region.app.selector);
        return { count: async () => 1, evaluate: async () => result };
      } };
      return withMeasurementState(plan, { page, viewport }, () => {
        result = { ...good, ...after };
        return { measured: true, pass: true };
      });
    };
    const before = closed;
    assert.deepEqual(await captureRegionApp(region, measure, [stateHook], undefined, session), { measured: true, pass: true });
    for (const after of [{ role: "producer" }, { mode: "local" }, { controls: 1 }, { payload: "stale" }, { firstOccurrence: "other" }]) {
      const refused = await captureRegionApp(region, plan => measure(plan, after), [stateHook], undefined, session);
      assert.equal(refused.captureFailed, true);
      assert.match(refused.reason, /real Viewer receipt|expected saved occurrence/);
    }
    for (const change of [
      () => { role = "producer"; }, () => { mode = "local"; }, () => { head = { ...seeded.saved, revision: 120 }; },
    ]) {
      change();
      assert.equal((await captureRegionApp(region, never, [stateHook], undefined, session)).captureFailed, true);
      role = "viewer"; mode = "account"; head = seeded.saved;
    }
    assert.equal(closed, before + 18);
  }
});

test("the settings card's read-only captures need real Editor and Viewer accounts (#1170)", async () => {
  const { captureAccount } = await import("./visual-fidelity-capture.mjs");
  const { needsEditor, needsViewer, withEditorSession } = await import("./df-lift/measure-seed.mjs");
  const { stateHook } = await import("./df-lift/z10-image-background.measure-state.mjs");
  const { regions } = (await loadFidelityInputs()).regions;
  const card = regions.filter(region => region.id.startsWith("tl1106.image-background."));
  const role = name => card.find(region => region.id.endsWith(".role-" + name));
  // History's locked design is drawn for an Editor (#896).
  assert.deepEqual(regions.filter(needsEditor).map(region => region.id).sort(),
    ["s03.dfz-z62-history.history", role("editor").id]);
  assert.equal(needsViewer(role("viewer")), true);
  const editor = { origin: "http://127.0.0.1:2", actorId: "editor", storageState: {} };
  const app = { origin: "http://127.0.0.1:1", editor };
  assert.equal(await captureAccount(app, role("editor"), {}), editor);
  await assert.rejects(captureAccount({ ...app, editor: undefined }, role("editor"), {}), /separate/);
  await assert.rejects(withEditorSession({}, { ...app, editor: undefined }, () => {}), /separate seeded Editor/);
  // Every state is driven except Researcher, which this app cannot sign in as.
  for (const region of card) {
    const wanted = /\.role-(\w+)$/u.exec(region.id)?.[1] ?? "producer";
    assert.equal(stateHook.plan(region, { role: wanted }) !== null, wanted !== "researcher", region.id);
    if (wanted !== "producer") assert.equal(stateHook.plan(region, { role: "producer" }), null, region.id);
  }
});

test("Z33 gate enrolls only the exact standalone graphic Viewer", async () => {
  const { captureAccount, viewerCaptureSession } = await import("./visual-fidelity-capture.mjs");
  const { needsViewer } = await import("./df-lift/measure-seed.mjs");
  const { stateHook } = await import("./df-lift/z33-graphics.measure-state.mjs");
  const { regions } = await loadFidelityInputs();
  const region = regions.regions.find(r => r.id === "s03.dfz-z33-graphic.role-viewer");
  const normal = regions.regions.find(r => r.id === "s03.dfz-z33-graphic.default");
  const viewer = { origin: "http://127.0.0.1:41236", actorId: "fixture-viewer", storageState: { cookies: [] } };
  const app = { ...seeded, viewer };
  let mode = "account", role = "viewer", head = seeded.saved, closed = 0;
  const browser = { newContext: async ({ storageState }) => {
    assert.equal(storageState, viewer.storageState);
    return { close: async () => closed++, newPage: async () => ({
      goto: async url => assert.equal(url, viewer.origin + "/next/?project=" + seeded.projectId),
      locator: () => ({ waitFor: async () => {}, getAttribute: async key => key === "data-project-id" ? seeded.projectId : "119" }),
      evaluate: async () => ({ project: { projectId: seeded.projectId }, head, headerContext: { mode, role } }),
      close: async () => closed++,
    }) };
  } };
  const session = r => viewerCaptureSession(browser, app, r);
  const never = () => assert.fail("must not capture");
  assert.equal(region.state, undefined);
  assert.equal(needsViewer(region), true);
  assert.equal(await captureAccount(app, region, {}), viewer);
  await assert.rejects(captureAccount({ ...app, viewer: undefined }, region, {}), /separate/);
  await assert.rejects(captureAccount({ ...app, viewer: { ...viewer, origin: app.origin } }, region, {}), /separate/);
  await assert.rejects(captureAccount(app, region, { signedIn: true }), /Producer/);
  assert.deepEqual(await session(region), { role: "viewer" });
  assert.equal((await captureRegionApp(region, never, [stateHook])).measured, false);
  for (const wrong of [{ ...region, state: "s03.role-viewer" }, { ...region, state: "s03.default" },
    { ...region, state: null }, { ...region, id: "s03.dfz-z33-graphic.other.role-viewer" }]) {
    assert.equal(needsViewer(wrong), false);
    assert.equal(await session(wrong), undefined);
    assert.equal(await captureAccount(app, wrong, {}), null);
    assert.equal((await captureRegionApp(wrong, never, [stateHook], undefined, session)).measured, false);
  }
  assert.equal(needsViewer(normal), false);
  assert.equal((await nextStatePlan(normal, [stateHook], { role: "viewer" })).plan, null);
  assert.equal((await nextStatePlan({ ...normal, state: "s03.default" }, [stateHook])).plan, null);
  for (const change of [
    () => { role = "producer"; }, () => { mode = "local"; },
    () => { head = { ...seeded.saved, revision: 120 }; },
  ]) {
    change();
    assert.equal((await captureRegionApp(region, never, [stateHook], undefined, session)).captureFailed, true);
    mode = "account"; role = "viewer"; head = seeded.saved;
  }
  assert.equal(closed, 8);
});

test("Z33 capture rejects wrong receipt and saved occurrence before and after capture", async () => {
  const { stateHook } = await import("./df-lift/z33-graphics.measure-state.mjs");
  const { withMeasurementState } = await import("./df-lift/measure-region.mjs");
  const { regions } = await loadFidelityInputs();
  for (const viewer of [true, false]) {
    const region = regions.regions.find(r => r.id === "s03.dfz-z33-graphic." + (viewer ? "role-viewer" : "default"));
    const rowId = /data-z20-block="([^"]+)"/u.exec(region.app.selector)[1];
    const occurrenceId = /data-z33-card="([^"]+)"/u.exec(region.app.selector)[1];
    const session = viewer ? { role: "viewer" } : undefined;
    for (const viewport of region.viewports) {
      const event = { id: occurrenceId, payload: { kind: "visual", pictureKind: "graphic", payloadId: "p",
        source: { kind: "graphic_revision", graphicId: "g", revisionId: "r" } }, lowerThird: { templateRevision: "t" } };
      const good = { mode: viewer ? "account" : "local", role: viewer ? "viewer" : "producer",
        rowId, rowType: "narration", rightId: rowId, mount: "right", occurrenceId, slot: occurrenceId,
        kind: "overlay", event, payload: "p", graphic: "g", revision: "r", templateRevision: "t",
        controls: viewer ? 0 : 1, editable: false };
      const template = viewer ? "z33-graphic-viewer" : "z33-graphic-default";
      const check = async (before = {}, after = {}) => {
        let result = { ...good, ...before }, captured = false;
        const page = { locator(selector) {
          const steps = viewer ? [] : region.app.setup.filter(step => step.target.selector === selector);
          const nth = index => {
            assert.equal(index, 0);
            return Object.fromEntries(steps.map(step => [step.action, async () => {}]));
          };
          if (steps.length && selector !== region.app.selector) return { nth };
          assert.equal(selector, region.app.selector);
          return { nth, count: async () => result.count ?? 1,
            getAttribute: async key => key === "data-df-lift" ? result.template ?? template : result.viewport ?? viewport,
            evaluate: async () => result };
        } };
        const outcome = await captureRegionApp(region, plan => withMeasurementState(plan, { page, viewport }, () => {
          captured = true;
          result = { ...good, ...after };
          return { measured: true, pass: true };
        }), [stateHook], undefined, () => session);
        return { outcome, captured };
      };
      assert.deepEqual(await check(), { outcome: { measured: true, pass: true }, captured: true });
      const invalid = [{ rowId: "other" }, { rowType: "visual_only" }, { rightId: "other" },
        { mount: "left" }, { occurrenceId: "other" }, { slot: "other" }, { kind: "primary" },
        { event: null }, { event: { ...event, id: "other" } }, { payload: "stale" },
        { graphic: "stale" }, { revision: "stale" }, { templateRevision: "stale" },
        { event: { ...event, lowerThird: undefined } }, { count: 2 }, { template: "wrong" }, { viewport: "wrong" },
        ...(viewer ? [{ mode: "local" }, { role: "producer" }, { controls: 1 }, { editable: true }] : [{ role: "viewer" }])];
      for (const bad of invalid) {
        const before = await check(bad);
        assert.equal(before.outcome.captureFailed, true, JSON.stringify(bad));
        assert.equal(before.captured, false, JSON.stringify(bad));
        const after = await check({}, bad);
        assert.equal(after.outcome.captureFailed, true, JSON.stringify(bad));
        assert.equal(after.captured, true, JSON.stringify(bad));
      }
    }
  }
});

// DF-33 (#1148): the capture put the still's keyboard note over the graphic card, and never
// scrolled the Viewer's card into view. Real card styles and the manifest's own setup steps.
test("Z33 capture setup shows the row's \u22ef without another card's note, and brings the Viewer card on screen", async () => {
  const { runStep, screenshotRegion } = await import("./visual-fidelity-capture.mjs");
  const { regions } = await loadFidelityInputs();
  const next = path.join(import.meta.dirname, "../packages/project-service-host/browser/next");
  const css = (await Promise.all(["z32-cards.css", "z33-graphics.css"].map(file => readFile(path.join(next, file), "utf8")))).join("\n");
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  try {
    for (const state of ["default", "role-viewer"]) for (const viewport of ["1280x800", "1024x768"]) {
      const region = regions.regions.find(r => r.id === "s03.dfz-z33-graphic." + state);
      const rowId = /data-z20-block="([^"]+)"/u.exec(region.app.selector)[1];
      const cardId = /data-z33-card="([^"]+)"/u.exec(region.app.selector)[1];
      const [width, height] = viewport.split("x").map(Number);
      const page = await browser.newPage({ viewport: { width, height } });
      const card = "position:relative;width:200px;height:90px;margin:16px 0";
      await page.setContent(`<style>${css}\nbody{margin:0}#z20-script{height:600px;overflow:auto}[data-vmore]{opacity:0}</style>
        <div id="z20-script"><div style="height:3000px"></div>
        <div data-z20-block="${rowId}" data-rowband="${rowId}" style="display:flex">
          <div data-z20-mount="left" style="width:300px">Rain gathers along the window</div>
          <div data-z20-mount="right">
            <div data-z32-kind="still" data-slot="still" data-next-card-order="0" role="button" tabindex="0" style="${card}">Still</div>
            <div data-z33-card="${cardId}" data-z33-kind="overlay" data-z33-note="You can view this graphic but not edit it." data-slot="${cardId}" data-next-card-order="1" role="button" tabindex="0" onclick="document.body.dataset.opened = 'lower third'" style="${card}">Graphic${
              state === "default" ? '<button data-vmore="x" data-z33-unwired tabindex="0">more</button>' : ""}</div>
          </div></div><div style="height:3000px"></div></div>`);
      const notes = () => page.evaluate(() => [...document.querySelectorAll("[data-z32-kind], [data-z33-note], [data-z33-unwired]")]
        .filter(el => getComputedStyle(el, "::after").display !== "none").map(el => el.getAttribute("data-slot") ?? "more"));
      // The seeded state plan and the gate each replay the setup once.
      for (let replay = 0; replay < 2; replay += 1) {
        for (const step of region.app.setup ?? []) assert.equal(await runStep(page, step, "app", viewport), "done");
      }
      assert.deepEqual(await notes(), [], `${region.id} ${viewport}: no unavailable note in the capture`);
      // Clicking the graphic opens its Lower Third panel, whose shadow falls on the card (#1176).
      assert.equal(await page.evaluate(() => document.body.dataset.opened), undefined, `${region.id} ${viewport}: no panel opened`);
      const shot = PNG.sync.read(await screenshotRegion(page, region.app.selector));
      assert.deepEqual([shot.width, shot.height], await page.locator(region.app.selector).evaluate(el => [el.offsetWidth, el.offsetHeight]));
      assert.ok(await page.locator(region.app.selector).evaluate(el => {
        const box = el.getBoundingClientRect(), pane = document.querySelector("#z20-script").getBoundingClientRect();
        return box.top >= pane.top && box.bottom <= pane.bottom;
      }), `${region.id} ${viewport}: the whole card is on screen`);
      if (state === "default") {
        assert.equal(await page.locator("[data-vmore]").evaluate(el => getComputedStyle(el).opacity), "1", "r36 hoverRow shows the \u22ef");
        assert.equal(await page.evaluate(() => document.activeElement.getAttribute("data-slot")), "still", "the design focuses the still");
        // The explanation itself stays: hover and real keyboard focus still show it.
        await page.locator("[data-z32-kind]").hover();
        assert.deepEqual(await notes(), ["still"]);
        await page.locator(region.app.selector).hover({ position: { x: 150, y: 80 } });
        assert.deepEqual(await notes(), [cardId]);
        await page.mouse.move(0, 0);
        assert.deepEqual(await notes(), []);
        await page.keyboard.press("Tab");
        assert.deepEqual(await notes(), [cardId]);
        await page.keyboard.press("Shift+Tab");
        assert.deepEqual(await notes(), ["still"]);
      }
      await page.close();
    }
  } finally { await browser.close(); }
});

test("Z11 Viewer gate uses the exact header row2 account route and verifies the capture page", async () => {
  const { captureAccount, viewerCaptureSession } = await import("./visual-fidelity-capture.mjs");
  const { stateHook } = await import("./df-lift/z11-row2.measure-state.mjs");
  const { withMeasurementState } = await import("./df-lift/measure-region.mjs");
  const { regions } = await loadFidelityInputs();
  const region = regions.regions.find(r => r.id === "s03.dfz-z11-header-row2.role-viewer");
  const viewer = { origin: "http://127.0.0.1:41236", actorId: "fixture-viewer", storageState: { cookies: [] } };
  const account = { origin: "http://127.0.0.1:41235", storageState: { cookies: [] } };
  const app = { ...seeded, viewer, account };
  let role = "viewer", mode = "account", head = seeded.saved, closed = 0;
  const browser = { newContext: async ({ storageState }) => {
    assert.equal(storageState, viewer.storageState);
    return { close: async () => closed++, newPage: async () => ({
      goto: async url => assert.equal(url, viewer.origin + "/next/?project=" + seeded.projectId),
      locator: () => ({ waitFor: async () => {}, getAttribute: async key => key === "data-project-id" ? seeded.projectId : "119" }),
      evaluate: async () => ({ project: { projectId: seeded.projectId }, head, headerContext: { mode, role } }),
      close: async () => closed++,
    }) };
  } };
  const session = r => viewerCaptureSession(browser, app, r);
  const never = () => assert.fail("must not capture");
  assert.equal((await captureRegionApp(region, never, [stateHook])).measured, false);
  assert.equal(await captureAccount(app, region, {}), viewer);
  await assert.rejects(captureAccount({ ...app, viewer: undefined }, region, {}), /separate/);
  await assert.rejects(captureAccount({ ...app, viewer: { ...viewer, origin: app.origin } }, region, {}), /separate/);
  await assert.rejects(captureAccount(app, region, { signedIn: true }), /Producer/);
  await assert.rejects(captureAccount(app, region, { provisionFixture: never }), /enrolled seed/);
  for (const wrong of [{ ...region, state: "s03.default" }, { ...region, id: region.id + ".extra.role-viewer" }]) {
    assert.equal(await session(wrong), undefined);
    assert.equal(await captureAccount(app, wrong, {}), null);
    const result = await captureRegionApp(wrong, never, [stateHook], undefined, session);
    assert.equal(result.measured, false);
    assert.notEqual(result.captureFailed, true);
  }
  const ordinary = regions.regions.find(r => r.id === "s03.dfz-z11-header-row2.default");
  assert.equal(await captureAccount(app, ordinary, {}), null);
  assert.equal(await captureAccount(app, ordinary, { signedIn: true }), account);
  assert.equal(await session(ordinary), undefined);
  assert.equal(closed, 0);
  const missingSession = r => viewerCaptureSession(browser, { ...app, viewer: undefined }, r);
  assert.equal((await captureRegionApp(region, never, [stateHook], undefined, missingSession)).measured, false);
  for (const viewport of region.viewports) {
    const measure = async (plan, after = { mode: "account", role: "viewer" }) => {
      assert.deepEqual(plan.query, {});
      let receipt = { mode: "account", role: "viewer" };
      const page = {
        evaluate: async () => receipt,
        viewportSize: () => VIEWPORTS[viewport],
        url: () => viewer.origin + "/next/?project=" + seeded.projectId,
        locator(selector) {
          if (selector === "#next-side-panel > [data-fpanel]") return { count: async () => 1 };
          assert.equal(selector, region.app.selector);
          return { count: async () => 1, getAttribute: async key =>
            key === "data-df-lift" ? "z11-row2-role-viewer" : viewport,
            locator: marker => ({ count: async () => 1,
              getAttribute: async () => String(marker === "[data-foot-btn]") }) };
        },
      };
      return withMeasurementState(plan, { page, viewport }, () => {
        receipt = after;
        return { measured: true, pass: true };
      });
    };
    const before = closed;
    assert.deepEqual(await captureRegionApp(region, measure, [stateHook], undefined, session),
      { measured: true, pass: true });
    for (const [receipt, reason] of [
      [{ mode: "account", role: "producer" }, /real Viewer receipt/],
      [{ mode: "local", role: "viewer" }, /account receipt/],
    ]) {
      const refused = await captureRegionApp(region, plan => measure(plan, receipt), [stateHook], undefined, session);
      assert.equal(refused.captureFailed, true);
      assert.match(refused.reason, reason);
    }
    for (const change of [
      () => { role = "producer"; }, () => { mode = "local"; }, () => { head = { ...seeded.saved, revision: 120 }; },
    ]) {
      change();
      const refused = await captureRegionApp(region, never, [stateHook], undefined, session);
      assert.equal(refused.captureFailed, true);
      role = "viewer"; mode = "account"; head = seeded.saved;
    }
    assert.equal(closed, before + 12);
  }
});
