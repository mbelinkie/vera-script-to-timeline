import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import { REPOSITORY_ROOT, VIEWPORTS, designSideOf, nextProjectUrl, stageDesign } from "../visual-fidelity.mjs";
import { isViewerState, measureCapturedRegion, measurePairs, revealWhole, resolveState, withMeasurementState } from "./measure-region.mjs";
import { isZ11Viewer } from "./z11-row2.measure-state.mjs";
import { isZ23AudioVisualOnly } from "./z23-music-brackets.measure-state.mjs";
import { viewerFraming } from "./z30-on-camera.measure-state.mjs";
import { isZ32StillViewer } from "./z32-cards.measure-state.mjs";
import { headerRoleAccount } from "./z10-header.measure-state.mjs";
import { isZ33GraphicViewer } from "./z33-graphics.measure-state.mjs";

// /next/ sends only same-origin GETs, with one named exception (Producer, 2026-12-08,
// TL#1289): the read-only first-frame POST behind footage card pictures.
export function isNextFrameRequest(request, origin) {
  if (request.method() !== "POST" || request.url() !== origin + "/authoring/research-media") return false;
  try { return JSON.parse(request.postData())?.action === "frame"; } catch { return false; }
}

// The one off-origin read: a public clip's thumbnail, which LAUNCH_ARGS keeps off the network.
export function isThumbnailRequest(request) {
  return request.method() === "GET" &&
    /^https:\/\/i\.ytimg\.com\/vi\/[A-Za-z0-9_-]{11}\/mqdefault\.jpg$/u.test(request.url());
}

// DF-55 adds an explicitly read-only catalog media POST. Do not classify any
// other action, extra field, non-canonical identity or invalid bound as a read.
export function isNextLibraryRead(request, origin) {
  if (request.method() !== "POST" || request.url() !== origin + "/authoring/research-library-media") return false;
  try {
    const value = JSON.parse(request.postData());
    const identity = ["timelineProjectId", "researchProjectId", "clipId"];
    const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
    const frame = n => Number.isSafeInteger(n) && n >= 0;
    const keys = [...identity, "clipVersion", "action"];
    if (!value || !identity.every(key => typeof value[key] === "string" && uuid.test(value[key])) ||
        !Number.isSafeInteger(value.clipVersion) || value.clipVersion < 1) return false;
    if (value.action === "frame") {
      if (!frame(value.frame)) return false;
      keys.push("frame");
    } else if (value.action === "preview" || value.action === "segment") {
      if (!frame(value.startFrame) || !frame(value.endFrame) || value.endFrame <= value.startFrame) return false;
      keys.push("startFrame", "endFrame");
      if (value.action === "segment") {
        if (typeof value.mediaReferenceId !== "string" || !uuid.test(value.mediaReferenceId)) return false;
        keys.push("mediaReferenceId");
      }
    } else if (value.action !== "describe") return false;
    return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  } catch { return false; }
}

// A signed-in page reads new comments every 2.5 s while it is visible (#1075). That read has its
// own clock, so it can land during any click. A check that counts requests holds it, as a hidden page
// does: then every request it counts, a comment read included, was caused by what the check did.
export const holdCommentRefresh = page => page.addInitScript(() => {
  Object.defineProperty(globalThis.document, "hidden", { get: () => true });
});

const recorders = new WeakMap();

/**
 * A selected capture may only read: same-origin GETs. A screen that reads its content with a
 * POST names that one address in its own plan (`readPosts`, patterns anchored at both ends);
 * every other region keeps the rule as it was, and the saved receipt is still checked after.
 */
export function unexpectedCaptureRequests(requests, origin, plan) {
  const reads = plan?.readPosts ?? [];
  for (const read of reads) if (!/^\^.*\$$/u.test(read.source)) throw Error("readPosts needs whole addresses");
  return requests.filter(request => {
    const url = new URL(request.url);
    if (url.origin !== origin) return true;
    return request.method !== "GET" && !(request.method === "POST" && !url.search && reads.some(read => read.test(url.pathname)));
  });
}

// Records /next/ traffic. The two exact read-only media exceptions are tracked
// separately; every other request stays in requests for the GET-only assertions.
export function recordNextRequests(page, origin, { allowLibraryReads = false } = {}) {
  const requests = [], frames = [], libraryReads = [], thumbnails = [], pending = new Set();
  page.on("request", request => {
    // A navigation drops the old document's reads.
    if (request.isNavigationRequest()) pending.clear();
    const entry = { url: request.url(), method: request.method() };
    if (isNextFrameRequest(request, origin)) frames.push(entry);
    else if (allowLibraryReads && isNextLibraryRead(request, origin)) libraryReads.push(entry);
    else if (isThumbnailRequest(request)) thumbnails.push(entry);
    else {
      requests.push(entry);
      // A clip's picture is still a counted read, but nothing is measured while it is in flight.
      if (!/\/clips\/[0-9a-f-]{36}\/picture\?version=\d+$/u.test(request.url())) return;
    }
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
  const recorder = { requests, frames, libraryReads, thumbnails, settled };
  recorders.set(page, recorder);
  return recorder;
}

// The callback must finish before main() closes the isolated synthetic host.
export async function withSeed(afterSeed, { variant = "default", audioVisualOnly = false, viewer = false, editor = false, researcher = false } = {}) {
  const { main } = await import("../seed-design-script.mjs");
  const scratch = await mkdtemp(path.join(os.tmpdir(), "vera-next-seed-"));
  try {
    const media = path.join(scratch, "media");
    execFileSync(process.execPath, ["scripts/design-seed-extract.mjs", "--check", "--media", media],
      { cwd: REPOSITORY_ROOT, stdio: "inherit" });
    return await main(["--start-host", "--research-standin", "--timed", "--media", media,
      "--standins", path.join(scratch, "standins"), "--run", "next-" + process.pid + (audioVisualOnly ? "-z23-visual-only" : ""),
      ...(variant === "default" ? [] : ["--quote-variant", variant]),
      ...(audioVisualOnly ? ["--z23-audio-visual-only"] : [])], { afterSeed, viewer, ...(editor ? { editor } : {}), ...(researcher ? { researcher } : {}) });
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

// Only F19 uses the dedicated real-host fixture. Read its actual receipt through
// the enrolled browser before capture; the ordinary seed remains unchanged.
export async function withF19Seed(afterSeed) {
  const { startHost, AppSession } = await import("../seed-design-script.mjs");
  const { chromium } = await import("playwright");
  const host = await startHost({ VERA_FIDELITY_F19_COMPARE: "1" });
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(`${host.origin}/#launch=${host.launchCode}`);
    await page.waitForFunction(() => Boolean(globalThis.localStorage.getItem("vera.authoring.sessionProof")), null, { timeout: 30_000 });
    const session = new AppSession(page, host.origin);
    const readSaved = () => session.request(`/authoring/projects/${host.projectId}/document`);
    const saved = await readSaved();
    assert.equal(saved.projectId, host.projectId);
    await afterSeed({ page, origin: host.origin, projectId: host.projectId, saved, readSaved,
      report: { fixtureVariant: "f19" }, f19: true });
    assert.deepEqual(await readSaved(), saved, "F19 capture preserves the saved receipt");
  } finally {
    try { await browser?.close(); } finally { await host.stop(); }
  }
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
    // Match the gate's routed-region readiness: a stateless interaction may
    // create the crop itself. Do not wait for it before replaying its setup.
    const waitSelector = region.design.setup?.length ? stateFrame ?? null : stateFrame ?? region.design.selector;
    const opened = await openDesign(browser, server, inputs.references, staged,
      side, viewport, waitSelector);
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

export async function assertReceipt(page, projectId, saved, stage = "initial receipt") {
  const frame = page.locator("#next-frame");
  try {
    await page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
  } catch (error) {
    // Preserve failure and the original timeout; report only the bounded public
    // frame state, not the project's contents, requests or session details.
    const observed = await frame.getAttribute("data-state", { timeout: 1000 }).catch(() => null);
    const state = ["loading", "error", "ready"].includes(observed) ? observed : "unknown";
    throw new Error(`measurement receipt ${stage}: frame state=${state}; ${error.message}`, { cause: error });
  }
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

// Group by real fixture, not URL flags. Keep original result ordering and
// run each isolated host serially, including when only a variant is selected.
export function groupSeedPairs(pairs, hooks) {
  const groups = new Map();
  for (const [index, pair] of pairs.entries()) {
    // Viewer-only plans still resolve in the actual session below.
    // Let measurePairs report an invalid hook as a pair-level failure rather
    // than aborting unrelated pairs during grouping.
    let variant = "default";
    try { variant = resolveState(pair.region, hooks)?.seedVariant ?? "default"; } catch { /* Report in measurePairs. */ }
    if (!groups.has(variant)) groups.set(variant, []);
    groups.get(variant).push({ index, pair });
  }
  return groups;
}

// Only explicitly enrolled region/state pairs (#1555, #1561 and #1585 selection) use the separate Viewer session.
export function needsViewer(region) {
  return headerRoleAccount(region) === "viewer" || isViewerState(region) && (
    viewerFraming(region) !== null || isZ32StillViewer(region) || isZ11Viewer(region) || isZ33GraphicViewer(region) ||
    (region.state === "s03.role-viewer" &&
      ["s03.dfz-z35-return.role-viewer", "s03.dfz-z35-addzone.role-viewer",
        "s03.dfz-z21-prose.role-viewer", "s03.dfz-z60-read-only-note.role-viewer"].includes(region.id)) ||
    (region.id === "tl1106.image-background.role-viewer" && region.state === region.id) ||
    (region.id === "s03.dfz-z51-selection.role-viewer" && region.state === "s03.selected-words-role-viewer") ||
    (region.id === "s03.dfz-z51-selection.invalid.role-viewer" && region.state === "s03.selected-words-invalid")
  );
}

/**
 * The Editor captures: the seed's own Editor member, through a real account session.
 * The settings card (#1170), and History, whose locked design is drawn for an Editor.
 * The enrolled Producer rightly also has Approve there (#896).
 */
export const needsEditor = region =>
  (region.id === "tl1106.image-background.role-editor" && region.state === region.id) ||
  (region.id === "s03.dfz-z62-history.history" && region.state === "s03.history");


/** The real account a region must be captured from, or null for the enrolled Producer. */
export function requiredRoleAccount(region) {
  return needsViewer(region) ? "viewer" : needsEditor(region) ? "editor" : headerRoleAccount(region);
}
/** Which separate accounts the seed must provide for these regions. */
export function requestedRoleAccounts(regions) {
  const roles = new Set(regions.map(requiredRoleAccount));
  return { viewer: roles.has("viewer"), editor: roles.has("editor"), researcher: roles.has("researcher") };
}
/** Opens the region's required account; the role headers also prove its exact identity. */
export function withRequiredSession(browser, seed, region, use) {
  const role = requiredRoleAccount(region);
  if (headerRoleAccount(region)) return withRoleAccountSession(browser, seed, role, use);
  return (role === "viewer" ? withViewerSession : withEditorSession)(browser, seed, use);
}

// New role-header fixtures must prove the identity as well as the role on
// the same saved project. No caller-supplied role query or rendered override.
export async function withRoleAccountSession(browser, seed, role, use) {
  assert.ok(["editor", "researcher", "viewer"].includes(role), "unsupported role account");
  const { [role]: account, origin, projectId, saved } = seed;
  assert.ok(account?.storageState && account.actorId && account.origin !== origin, "a separate seeded " + role + " account is required");
  const context = await browser.newContext({ storageState: account.storageState,
    deviceScaleFactor: 1, locale: "en-US", timezoneId: "America/New_York", reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    try {
      await page.goto(new URL("/next/?project=" + projectId, account.origin).href);
      const receipt = await assertReceipt(page, projectId, saved);
      assert.equal(receipt.headerContext?.mode, "account");
      assert.equal(receipt.headerContext?.role, role);
      const access = await page.evaluate(async projectId => {
        const { readProjectSession } = await import("/next/read-project.js");
        return (await readProjectSession(projectId, "", fetch, { includeHeaderContext: true })).accountAccess;
      }, projectId);
      assert.equal(access?.actorId, account.actorId, "wrong verified fixture actor");
      assert.equal(access?.role, role, "wrong verified fixture role");
      assert.ok(Number.isSafeInteger(access?.membershipVersion) && access.membershipVersion > 0);
    } finally { await page.close(); }
    return await use({ context, origin: account.origin, role });
  } finally { await context.close(); }
}

export const withViewerSession = (browser, seed, use) => withMemberSession(browser, seed, "viewer", "Viewer", use);
export const withEditorSession = (browser, seed, use) => withMemberSession(browser, seed, "editor", "Editor", use);

async function withMemberSession(browser, seed, wanted, label, use) {
  const { [wanted]: member, origin, projectId, saved } = seed;
  assert.ok(member?.storageState && member.actorId && member.origin !== origin,
    `a separate seeded ${label} account is required`);
  const context = await browser.newContext({ storageState: member.storageState,
    deviceScaleFactor: 1, locale: "en-US", timezoneId: "America/New_York", reducedMotion: "reduce" });
  try {
    const receipt = await sessionRole(context, member.origin, projectId, saved);
    assert.equal(receipt.mode, "account", `${label} must use an account session`);
    const role = receipt.role;
    assert.equal(role, wanted, `seeded account must have actual ${label} membership`);
    return await use({ context, origin: member.origin, role });
  } finally { await context.close(); }
}

export async function measureSeededPairs(inputs, pairs, hooks) {
  const results = [];
  for (const [variant, entries] of groupSeedPairs(pairs, hooks)) {
    const run = await measureSeedGroup(inputs, entries.map(entry => entry.pair), hooks, variant);
    entries.forEach(({ index }, i) => { results[index] = run.results[i]; });
  }
  return { results, failed: results.some(result => result.status === "capture failed") };
}

async function measureSeedGroup(inputs, pairs, hooks, variant) {
  const defaults = pairs.filter(pair => !isZ23AudioVisualOnly(pair.region));
  const distinct = pairs.filter(pair => isZ23AudioVisualOnly(pair.region));
  if (!distinct.length) return measureSeededFixture(inputs, defaults, hooks, variant, false);
  const original = defaults.length ? await measureSeededFixture(inputs, defaults, hooks, variant, false) : { results: [], failed: false };
  const visualOnly = await measureSeededFixture(inputs, distinct, hooks, variant, true);
  const results = [...original.results, ...visualOnly.results];
  return { results: pairs.map(pair => results.find(result => result.region === pair.region.id && result.viewport === pair.viewport)),
    failed: original.failed || visualOnly.failed };
}

async function measureSeededFixture(inputs, pairs, hooks, variant, audioVisualOnly) {
  const { chromium } = await import("playwright");
  const { LAUNCH_ARGS, startStaticServer, STAGING_ROOT } = await import("../visual-fidelity-capture.mjs");
  let run;
  const seedRun = variant === "f19" ? withF19Seed : withSeed;
  await seedRun(async ({ page, origin, projectId, saved, readSaved, account, report, viewer, editor, researcher }) => {
    assert.equal(report.fixtureVariant ?? report.quoteVariant ?? "default", variant);
    if (variant !== "f19") assert.equal(saved.document.title, "Harbor Lights Explainer");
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
            assert.equal(plan.seedVariant ?? "default", variant, "measurement fixture mismatch");
            assert.ok(!viewerSession || !plan.signedIn, "Viewer cannot use the Producer account");
            // Fixture preparation is outside the measured page and its GET-only recorder.
            // Shared seed is never the target of fixture writes.
            assert.ok(!plan.prepare || (!plan.signedIn && !viewerSession), "isolated fixtures use the local synthetic host");
            const selected = await selectFixture(plan, { viewer: Boolean(viewerSession) });
            const prepared = plan.prepare ? await plan.prepare({ page, context, origin, saved,
              viewport: VIEWPORTS[viewport] }) : selected;
            if (plan.prepare) {
              assert.notEqual(prepared.projectId, projectId);
              assert.equal(prepared.saved.document.projectId, prepared.projectId);
              assert.deepEqual(await readSaved(), saved, "fixture preparation preserves the common seed");
            }
            const captureOrigin = viewerSession?.origin ?? (plan.signedIn ? account.origin : origin);
            const next = plan.signedIn
              ? await browser.newPage({ storageState: account.storageState, deviceScaleFactor: 1,
                locale: "en-US", timezoneId: "America/New_York", reducedMotion: "reduce" })
              : await (viewerSession?.context ?? context).newPage();
            const { requests } = recordNextRequests(next, captureOrigin, { allowLibraryReads: region.id.startsWith("s03.dfz-z55-player.") });
            const errors = [];
            next.on("pageerror", error => errors.push(error.message));
            try {
              await next.setViewportSize(VIEWPORTS[viewport]);
              await next.goto(nextProjectUrl({ origin: captureOrigin, projectId: prepared.projectId },
                plan.query, region.app.entryPath));
              await assertReceipt(next, prepared.projectId, prepared.saved, "before state setup");
              const result = await withMeasurementState(plan, { page: next, viewport, saved: prepared.saved, report }, () =>
                measureReference({ browser, server, inputs, staged, page: next, region, viewport, fixture: plan.label }));
              await assertReceipt(next, prepared.projectId, prepared.saved, "after state restore");
              assert.deepEqual(unexpectedCaptureRequests(requests, captureOrigin, plan), [], "next loads only same-origin GETs");
              assert.deepEqual(errors, []);
              if (plan.provisionFixture) await selected.verifySaved();
              return result;
            } finally {
              await next.close();
              assert.deepEqual(await prepared.readSaved(), prepared.saved, "measurement preserves its saved receipt");
              assert.deepEqual(await readSaved(), saved, "measurement preserves the common seed");
            }
          };
          // Resolve and capture each pair against the same enrolled context.
          // Preserve order, and contain a failed Viewer probe to its own pair.
          const results = [];
          for (const pair of pairs) {
            const required = requiredRoleAccount(pair.region);
            const seed = { viewer, editor, researcher, origin, projectId, saved };
            const measured = required && (seed[required] || headerRoleAccount(pair.region))
              ? await withRequiredSession(browser, seed, pair.region, session =>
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
  }, { variant, audioVisualOnly, ...requestedRoleAccounts(pairs.map(({ region }) => region)) });
  assert.ok(run, "seed callback did not run");
  return run;
}
