import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import { REPOSITORY_ROOT, VIEWPORTS, designSideOf, stageDesign } from "../visual-fidelity.mjs";
import { isViewerState, measureCapturedRegion, measurePairs, revealWhole, withMeasurementState } from "./measure-region.mjs";

// /next/ sends only same-origin GETs, with one named exception (Producer, 2026-12-08,
// TL#1289): the read-only first-frame POST behind footage card pictures.
export function isNextFrameRequest(request, origin) {
  if (request.method() !== "POST" || request.url() !== origin + "/authoring/research-media") return false;
  try { return JSON.parse(request.postData())?.action === "frame"; } catch { return false; }
}

const recorders = new WeakMap();

// Records a /next/ page's traffic. Only the frame read above goes to `frames`;
// every other request stays in `requests` for the GET-only assertions.
export function recordNextRequests(page, origin) {
  const requests = [], frames = [], pending = new Set();
  page.on("request", request => {
    // A navigation drops the old document's reads.
    if (request.isNavigationRequest()) pending.clear();
    const entry = { url: request.url(), method: request.method() };
    if (!isNextFrameRequest(request, origin)) { requests.push(entry); return; }
    frames.push(entry);
    pending.add(request);
  });
  page.on("requestfinished", request => pending.delete(request));
  page.on("requestfailed", request => pending.delete(request));
  // Wait for card pictures to arrive and paint before anything is measured.
  const settled = async () => {
    const deadline = Date.now() + 60_000;
    while (pending.size) {
      assert.ok(Date.now() < deadline, "next frame reads did not finish");
      await delay(50);
    }
    await page.evaluate(() => new Promise(resolve =>
      globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
  };
  const recorder = { requests, frames, settled };
  recorders.set(page, recorder);
  return recorder;
}

// The callback must finish before main() closes the isolated synthetic host.
export async function withSeed(afterSeed, { viewer = false } = {}) {
  const { main } = await import("../seed-design-script.mjs");
  const scratch = await mkdtemp(path.join(os.tmpdir(), "vera-next-seed-"));
  try {
    const media = path.join(scratch, "media");
    execFileSync(process.execPath, ["scripts/design-seed-extract.mjs", "--check", "--media", media],
      { cwd: REPOSITORY_ROOT, stdio: "inherit" });
    return await main(["--start-host", "--research-standin", "--timed", "--media", media,
      "--standins", path.join(scratch, "standins"), "--run", "next-" + process.pid], { afterSeed, viewer });
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

export async function enrolledContext(browser, page) {
  return browser.newContext({ storageState: await page.context().storageState(),
    deviceScaleFactor: 1, locale: "en-US", timezoneId: "America/New_York", reducedMotion: "reduce" });
}

// Open a fresh locked reference for each comparison, so repeated settling
// cannot advance one region's state into a later region's measurement.
// A region with no named `state` opens its own design window and replays its
// design.setup (designSideOf, shared with the gate). Every region, on or off
// screen, is then brought whole into view on both sides by revealWhole.
export async function measureReference({ browser, server, inputs, staged, page, region, viewport, fixture, deps }) {
  const { openDesign, settle, measure = measureCapturedRegion, reveal = revealWhole, STAGING_ROOT } =
    deps ?? await import("../visual-fidelity-capture.mjs");
  const side = designSideOf(region, inputs.states);
  // A caller may stage only the design it expected; a region re-pointed to
  // another locked design (TL1104 r2 header row 1) is staged here on first use.
  if (staged && !staged.has(side.design)) {
    const design = inputs.references.designs.find(item => item.id === side.design);
    assert.ok(design, "unknown design " + side.design + " for region " + region.id);
    staged.set(side.design, await stageDesign(design, { stagingRoot: STAGING_ROOT }));
  }
  await recorders.get(page)?.settled();
  const existing = new Set(browser.contexts());
  try {
    const stateFrame = inputs.states.states.find(state => state.id === region.state)?.frame;
    const opened = await openDesign(browser, server, inputs.references, staged,
      side, viewport, stateFrame ?? region.design.selector);
    // openDesign leaves the design clock paused. Settle the state screen (or, with
    // no named state, the crop itself) before scrolling: its startup replay may create the crop or scroll the page, and
    // would otherwise move a revealed crop during the capture's own settle.
    if (stateFrame !== region.design.selector
        && !(await settle(opened.page, stateFrame ?? region.design.selector)).stable) {
      throw Error("locked design screen does not settle: " + region.id);
    }
    const stillDesign = await reveal(opened.page, region.design.selector, "design");
    // Match the standalone gate's explicit center reveal for edge-aligned cards.
    const centered = region.app.setup?.some(step => step.action === "reveal" && step.center === true &&
      (!step.viewport || step.viewport === viewport));
    const stillApp = centered ? await reveal(page, region.app.selector, "app", { center: true })
      : await reveal(page, region.app.selector, "app");
    const result = await measure({ designPage: opened.page, appPage: page, region, viewport, fixture,
      designReadySelector: stateFrame });
    await stillDesign();
    await stillApp();
    return result;
  } finally {
    // openDesign can throw before returning its context.
    for (const context of browser.contexts()) if (!existing.has(context)) await context.close();
  }
}

export async function assertReceipt(page, projectId, saved) {
  const frame = page.locator("#next-frame");
  await page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
  assert.equal(await frame.getAttribute("data-project-id"), projectId);
  assert.equal(await frame.getAttribute("data-revision"), String(saved.revision));
  const receipt = await page.evaluate(async () => (await import("/next/app.js")).currentProject());
  assert.equal(receipt.project.projectId, projectId);
  assert.deepEqual(receipt.head, saved);
  return receipt;
}

// A region may opt into a separately saved fixture on the existing enrolled seed
// page. Cache the promise (including refusal) per host, never a mutable active ID.
export function createFixtureSelector({ page, projectId, saved, readSaved }) {
  const base = { projectId, saved, readSaved };
  const fixtures = new Map();
  return async (plan, { viewer = false } = {}) => {
    if (Object.hasOwn(plan?.query ?? {}, "project")) throw Error("state query cannot select a project");
    if (plan?.provisionFixture === undefined) return base;
    if (viewer || plan.signedIn || typeof plan.provisionFixture !== "function") throw Error("invalid enrolled fixture plan");
    if (!fixtures.has(plan.provisionFixture)) {
      fixtures.set(plan.provisionFixture, Promise.resolve().then(async () => {
        const selected = await plan.provisionFixture(page, { baseProjectId: projectId });
        assert.ok(selected?.projectId && selected.projectId !== projectId, "fixture must be a separate saved project");
        assert.equal(selected.saved?.projectId, selected.projectId);
        assert.equal(selected.saved.document?.projectId, selected.projectId);
        assert.ok(Number.isSafeInteger(selected.saved.revision) && selected.saved.revision >= 0);
        assert.match(selected.saved.digest, /^sha256:[a-f0-9]{64}$/u);
        assert.equal(typeof selected.readSaved, "function");
        const verifySaved = async () => {
          assert.deepEqual(await selected.readSaved(), selected.saved, "fixture head is unchanged");
          assert.deepEqual(await readSaved(), saved, "fixture must not change the base seed");
        };
        await verifySaved();
        return { ...selected, verifySaved };
      }));
    }
    return fixtures.get(plan.provisionFixture);
  };
}

// The enrolled session's real project role, read the way the page reads it.
async function sessionRole(context, origin, projectId, saved) {
  const page = await context.newPage();
  try {
    const url = new URL("/next/", origin);
    url.searchParams.set("project", projectId);
    await page.goto(url.href);
    return (await assertReceipt(page, projectId, saved)).headerContext ?? {};
  } finally { await page.close(); }
}

// #1555 opts in only its two Viewer crops. Other pending Viewer states
// keep their existing unreachable behavior until their own fixtures are enrolled.
export function needsViewer(region) {
  return isViewerState(region) && region.state === "s03.role-viewer" &&
    ["s03.dfz-z35-return.role-viewer", "s03.dfz-z35-addzone.role-viewer"].includes(region.id);
}

export async function withViewerSession(browser, { viewer, origin, projectId, saved }, use) {
  assert.ok(viewer?.storageState && viewer.actorId && viewer.origin !== origin,
    "a separate seeded Viewer account is required");
  const context = await browser.newContext({ storageState: viewer.storageState,
    deviceScaleFactor: 1, locale: "en-US", timezoneId: "America/New_York", reducedMotion: "reduce" });
  try {
    const receipt = await sessionRole(context, viewer.origin, projectId, saved);
    assert.equal(receipt.mode, "account", "Viewer must use an account session");
    const role = receipt.role;
    assert.equal(role, "viewer", "seeded account must have actual Viewer membership");
    return await use({ context, origin: viewer.origin, role });
  } finally { await context.close(); }
}

export async function measureSeededPairs(inputs, pairs, hooks) {
  const { chromium } = await import("playwright");
  const { LAUNCH_ARGS, startStaticServer, STAGING_ROOT } = await import("../visual-fidelity-capture.mjs");
  let run;
  await withSeed(async ({ page, origin, projectId, saved, readSaved, account, viewer }) => {
    assert.equal(saved.document.title, "Harbor Lights Explainer");
    const selectFixture = createFixtureSelector({ page, projectId, saved, readSaved });
    const staged = new Map();
    for (const { region } of pairs) {
      const side = designSideOf(region, inputs.states);
      if (!staged.has(side.design)) {
        const design = inputs.references.designs.find(item => item.id === side.design);
        staged.set(side.design, await stageDesign(design, { stagingRoot: STAGING_ROOT }));
      }
    }
    const server = await startStaticServer(REPOSITORY_ROOT);
    try {
      const browser = await chromium.launch({ args: LAUNCH_ARGS });
      try {
        const context = await enrolledContext(browser, page);
        try {
          const { role } = await sessionRole(context, origin, projectId, saved);
          const capture = async ({ region, viewport }, plan, viewerSession) => {
            assert.ok(!viewerSession || !plan.signedIn, "Viewer cannot use the Producer account");
            const selected = await selectFixture(plan, { viewer: Boolean(viewerSession) });
            const captureOrigin = viewerSession?.origin ?? (plan.signedIn ? account.origin : origin);
            const next = plan.signedIn
              ? await browser.newPage({ storageState: account.storageState, deviceScaleFactor: 1,
                locale: "en-US", timezoneId: "America/New_York", reducedMotion: "reduce" })
              : await (viewerSession?.context ?? context).newPage();
            const { requests } = recordNextRequests(next, captureOrigin);
            const errors = [];
            next.on("pageerror", error => errors.push(error.message));
            try {
              await next.setViewportSize(VIEWPORTS[viewport]);
              const url = new URL("/next/", captureOrigin);
              url.searchParams.set("project", selected.projectId);
              for (const [key, value] of Object.entries(plan.query ?? {})) url.searchParams.set(key, value);
              await next.goto(url.href);
              await assertReceipt(next, selected.projectId, selected.saved);
              const result = await withMeasurementState(plan, { page: next, viewport }, () =>
                measureReference({ browser, server, inputs, staged, page: next, region, viewport, fixture: plan.label }));
              await assertReceipt(next, selected.projectId, selected.saved);
              assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === captureOrigin),
                "next loads only same-origin GETs");
              assert.deepEqual(errors, []);
              if (plan.provisionFixture) await selected.verifySaved();
              return result;
            } finally { await next.close(); }
          };
          // Resolve and capture each pair against the same enrolled context.
          // Preserve order, and contain a failed Viewer probe to its own pair.
          const results = [];
          for (const pair of pairs) {
            const measured = needsViewer(pair.region) && viewer
              ? await withViewerSession(browser, { viewer, origin, projectId, saved }, session =>
                measurePairs([pair], hooks, (p, plan) => capture(p, plan, session), session))
                .catch(error => ({ results: [{ region: pair.region.id, state: pair.region.state,
                  viewport: pair.viewport, status: "capture failed", error: String(error.message ?? error) }] }))
              : await measurePairs([pair], hooks, capture, { role });
            results.push(...measured.results);
          }
          run = { results, failed: results.some(result => result.status === "capture failed") };
          assert.deepEqual(await readSaved(), saved, "next never changes the saved document");
        } finally { await context.close(); }
      } finally { await browser.close(); }
    } finally { await server.close(); }
  }, { viewer: pairs.some(({ region }) => needsViewer(region)) });
  assert.ok(run, "seed callback did not run");
  return run;
}
