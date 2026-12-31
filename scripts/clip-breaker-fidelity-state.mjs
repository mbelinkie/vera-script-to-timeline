/* global localStorage, URL, fetch */
import { stageDisplay, STUDIO } from "../packages/project-service-host/browser/clip-breaker-model.js";
// Test-only capture recipes. No production build, auth or controller hooks.
const recipes = Object.freeze({
  "clip-breaker-offer": { variant: "long", label: "Passage 1", rows: 6, screen: "offer", stage: "compiling" },
  "clip-breaker-long": { variant: "long", label: "Passage 1", rows: 6, screen: "play", stage: "building_resolve_timeline" },
  "clip-breaker-short": { variant: "short", label: "Repeating script", rows: 6, screen: "play", stage: "compiling" },
  "clip-breaker-empty": { variant: "empty", label: "Warm-up", rows: 3, screen: "play", stage: "resolving_media" },
  "clip-breaker-ready": { variant: "long", label: "Passage 1", rows: 6, screen: "ready", stage: "building_resolve_timeline" },
});
export const isClipBreakerState = state => Object.hasOwn(recipes, state);
export function assertApprovedRevisionFrame(design, viewport, count, box) {
  if (design !== "clip-breaker-r2" && design !== "table-card-r3") return;
  requireState(count === 1 && box?.width === viewport.width && box?.height === viewport.height,
    "approved revision must render exactly one primary frame at the selected viewport");
}
// #1830 requires actual evidence, not a green report containing capture refusals.
// Pixel/structure differences on a successfully measured pending region remain
// report-only. The ordinary pending/locked comparison policy is unchanged.
export function clipBreakerMeasurementFailures(work, results, skipApp = false) {
  if (skipApp) return [];
  return work.flatMap(({ viewportName, groups }) => groups.flatMap(({ regions }) =>
    regions.filter(region => isClipBreakerState(region.app?.state)).flatMap(region => {
      const matches = results.filter(result => result.region === region.id && result.viewport === viewportName);
      const app = matches[0]?.app;
      return matches.length === 1 && app?.measured === true && app.stable === true
        ? [] : [`${viewportName} ${region.id}: Clip Breaker measurement incomplete: ${app?.reason ?? "missing, duplicate or unstable capture"}`];
    })));
}
const EDITOR = '#next-frame[data-state="ready"]';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
function requireState(condition, message) {
  if (!condition) throw new Error("Clip Breaker fixture: " + message);
}

export function makeSyntheticDisplay(expected, saved, ready = false, stageKey = "compiling") {
  requireState(STUDIO.includes(stageKey), "invalid studio stage");
  requireState(UUID.test(expected?.projectId ?? "") && saved?.document?.projectId === expected.projectId &&
    Number.isSafeInteger(saved.revision) && saved.revision >= 0 && saved.revision === expected.revision &&
    typeof saved.digest === "string" && !!saved.digest.trim() && saved.digest === expected.digest, "wrong saved project receipt");
  return { projectId: expected.projectId, revision: saved.revision, documentDigest: saved.digest,
    jobId: "fidelity-clip-breaker-job", leaseEpoch: 1, mode: "studio",
    status: ready ? "verified_native" : "running", stageKey,
    targetId: ready ? "fidelity-clip-breaker-target" : null, buildElapsedMs: ready ? 134_000 : null };
}

export function isFixtureBuildRead(request, origin, projectId) {
  const url = new URL(request.url());
  return request.method() === "GET" && url.origin === origin &&
    url.pathname === "/authoring/projects/" + projectId + "/builds/latest-display" && !url.search && !url.hash;
}

// Check actual mounted state, not merely a nonzero crop from a hidden element.
export function assertMountedClipBreaker(state, mounted, opening = false) {
  requireState(isClipBreakerState(state), "unknown recipe " + state);
  const recipe = recipes[state];
  requireState(mounted.authoring && mounted.projectId === mounted.expectedProjectId, "wrong authoring project");
  const progress = String(stageDisplay({ mode: "studio", status: "running", stageKey: recipe.stage }).percent);
  if (opening || recipe.screen === "offer") {
    requireState(mounted.offer && !mounted.open && !mounted.ready && mounted.offerProgress === progress, "offer not mounted");
    return;
  }
  requireState(mounted.open && mounted.dialog && mounted.label.includes(recipe.label) &&
    mounted.rows === recipe.rows, "wrong mounted wall");
  if (recipe.screen === "ready") {
    requireState(mounted.ready && mounted.heading === "Timeline ready" && mounted.inert &&
      mounted.progress === "100" && mounted.actionEnabled, "verified ready not mounted");
  } else {
    requireState(!mounted.ready && !mounted.inert && mounted.progress === progress, "wrong playing state");
  }
  if (recipe.variant !== "empty") {
    requireState(mounted.cleared > 0 && mounted.score > 0, "sample play has not cleared a brick");
  }
}

// Use the actual reduced-motion play control. Stop on a real collision rather
// than inserting sample scores, hiding bricks or moving the ball in the DOM.
export async function playClipBreakerSample(step, countCleared, warmup = false) {
  if (warmup) {
    await step();
    return;
  }
  for (let i = 0; i < 16; i++) {
    await step();
    if (await countCleared() > 0) return;
  }
  requireState(false, "sample play did not clear a brick");
}

export async function verifyClipBreakerState(page, state, expectedProjectId, opening = false) {
  const dialog = page.locator("#clip-breaker");
  const ready = dialog.locator(".cb-ready-card");
  const offer = page.locator(".clip-breaker-offer");
  const mounted = {
    expectedProjectId, projectId: new URL(page.url()).searchParams.get("project"),
    authoring: await page.locator(EDITOR).isVisible(),
    offer: await offer.isVisible(), open: await dialog.evaluate(node => node.open),
    dialog: await dialog.isVisible(), ready: await ready.isVisible(),
    offerProgress: await page.locator("#clip-breaker-status [role=progressbar]").getAttribute("aria-valuenow"),
    label: await dialog.locator("[data-cb-level]").textContent() ?? "",
    rows: await dialog.locator(".cb-row").count(),
    cleared: await dialog.locator(".cb-gone").count(),
    score: Number((await dialog.locator("[data-cb-score]").textContent() ?? "").replaceAll(",", "")),
    inert: await dialog.locator(".cb-wall").evaluate(node => node.inert),
    progress: await dialog.getByRole("progressbar", { includeHidden: true }).getAttribute("aria-valuenow"),
    heading: await dialog.locator("#cb-ready-heading").textContent(),
    actionEnabled: await dialog.locator("[data-cb-open-result]").isEnabled(),
  };
  assertMountedClipBreaker(state, mounted, opening);
}

// Runs inside the actual browser origin. Account-backed hosts require the
// session's CSRF token even for reads; the enrolled local host instead
// returns 404 from /authoring/account and requires its local browser proof.
export async function readSavedClipBreakerDocument(projectId, request = fetch, storage = localStorage) {
  const headers = { "X-VERA-Authoring": "1" };
  const account = await request("/authoring/account", { headers: { ...headers } });
  if (account.status === 404) {
    headers["X-VERA-Session"] = storage.getItem("vera.authoring.sessionProof") ?? "";
  } else {
    if (!account.ok) throw new Error("Account session read refused: " + account.status);
    const session = await account.json();
    if (session.mode !== "account" || typeof session.csrfToken !== "string" || !session.csrfToken.trim()) {
      throw new Error("Account session proof missing");
    }
    headers["X-VERA-CSRF"] = session.csrfToken;
  }
  const response = await request("/authoring/projects/" + projectId + "/document", { headers });
  if (!response.ok) throw new Error("Saved document read refused: " + response.status);
  return response.json();
}

// The page clock also runs AbortSignal.timeout. One 20 s jump expires the app's 12 s request
// limit on a build read that has really been in flight for milliseconds; the app then withdraws
// the offer and closes the game, as it must for a failed read. Advance less than one request
// limit at a time and let the reads each step started finish before the next.
const CLOCK_STEP_MS = 1_000;
function createClockAdvance(page, url) {
  const reads = new Set();
  page.on("request", request => {
    if (request.url() !== url) return;
    const read = request.response().then(response => response?.finished()).catch(() => undefined)
      .finally(() => reads.delete(read));
    reads.add(read);
  });
  return async ms => {
    for (let left = ms; left > 0; left -= CLOCK_STEP_MS) {
      await Promise.all(reads);
      await page.clock.runFor(Math.min(left, CLOCK_STEP_MS));
    }
    await Promise.all(reads);
  };
}

export async function openClipBreakerState(page, app, state) {
  requireState(isClipBreakerState(state), "unknown recipe " + state);
  const recipe = recipes[state];
  const expected = app.clipBreakerFixtures?.[recipe.variant];
  requireState(UUID.test(expected?.projectId ?? ""), "missing seeded project");
  // Real enrolled owner GET; compare against the creation receipt, never trust a
  // fabricated document or a head from another project.
  await page.goto(app.origin, { waitUntil: "load" });
  const saved = await page.evaluate(readSavedClipBreakerDocument, expected.projectId);
  const running = makeSyntheticDisplay(expected, saved, false, recipe.stage);
  const verified = makeSyntheticDisplay(expected, saved, true, recipe.stage);
  let ready = false, reads = 0, readyReads = 0;
  const url = app.origin + "/authoring/projects/" + expected.projectId + "/builds/latest-display";
  const advance = createClockAdvance(page, url);
  await page.route(url, async route => {
    if (!isFixtureBuildRead(route.request(), app.origin, expected.projectId)) return route.fallback();
    reads++;
    if (ready) readyReads++;
    await route.fulfill({ status: 200, json: { build: ready ? verified : running } });
  });
  await page.goto(app.origin + "/?project=" + expected.projectId, { waitUntil: "load" });
  await page.locator(EDITOR).waitFor({ state: "visible", timeout: 30_000 });
  const offer = page.getByRole("button", { name: /Play while you wait/ });
  await offer.waitFor({ state: "visible", timeout: 30_000 });
  requireState(reads >= 2, "no fresh running observation");
  await verifyClipBreakerState(page, state, expected.projectId, true);
  if (recipe.screen !== "offer") {
    await offer.click();
    await page.locator("#clip-breaker[open]").waitFor({ state: "visible" });
    const dialog = page.locator("#clip-breaker");
    const step = dialog.getByRole("button", { name: "Step ball" });
    const ball = dialog.locator(".cb-ball");
    const start = await ball.getAttribute("style");
    await playClipBreakerSample(() => step.click(), () => dialog.locator(".cb-gone").count(), recipe.variant === "empty");
    requireState(await ball.getAttribute("style") !== start, "sample ball did not move");
    const playing = recipe.screen === "ready" ? "clip-breaker-long" : state;
    await verifyClipBreakerState(page, playing, expected.projectId);
    if (recipe.screen === "ready") {
      ready = true;
      await page.getByRole("heading", { name: "Timeline ready" }).waitFor({ state: "visible", timeout: 30_000 });
      requireState(readyReads > 0, "no fresh verified observation");
    }
  }
  await verifyClipBreakerState(page, state, expected.projectId);
  return { advance, verify: () => verifyClipBreakerState(page, state, expected.projectId) };
}
