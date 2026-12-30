import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { chromium } from "playwright";
import type { DraftOccurrenceReference } from "@vera/contracts";
import type { DocumentView, YouTubePresentationSave } from "@vera/project-documents";
import { sha256 } from "@vera/public-page-capture";
import { researchCandidate } from "../../contracts/test/issue-367-fixture.js";
import { requestWatchCapture, watchPage, watchService, watchTransport, watchUrl,
  watchWorker } from "../../public-page-capture/test/support/watch-service.js";
import { createPageAuthoringReferencePort } from "../src/page-authoring.js";
import type { YouTubePresentationProjection } from "../src/youtube-presentation-projection.js";
import { accountFixture } from "./account-fixture.js";
import { createPresentationSeed } from "./youtube-presentation-seed-fixture.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function watchAuthoringFixture(mode: "account" | "qa" = "account", enabled = true) {
  const root = await mkdtemp(join(tmpdir(), "vera-authoring-watch-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const candidate = researchCandidate();
  candidate.video.youtubeVideoId = new URL(watchUrl).searchParams.get("v")!;
  candidate.video.canonicalUrl = watchUrl;
  const { document, infrastructure: { researchCatalog, researchMedia } } = await createPresentationSeed(root, candidate);
  if (!researchCatalog || !researchMedia) throw new Error("The synthetic clip needs a catalog and verified media.");
  const stored = await watchService({
    youtubeWatchCaptureEnabled: enabled,
    authorization: { authorize: (...args) => h.auth.authorize(...args) },
    references: { validate: (...args) => createPageAuthoringReferencePort(h.documents).validate(...args) },
  });
  cleanup.push(() => stored.db.close());
  const { service } = stored;
  // Supply the capture infrastructure only. Authoring selects and reads the page itself.
  const h = await accountFixture(false, undefined, undefined,
    mode === "qa" ? { catalog: researchCatalog, media: () => researchMedia } : undefined,
    undefined, { capture: service }, undefined, undefined, false, undefined, undefined,
    mode === "account" ? { researchMedia, accountResearchCatalog: () => researchCatalog } : undefined, document);
  cleanup.push(h.stop);
  const principal = h.actors.editor!;
  const writeSession = await h.auth.openWriteSession(h.projectId, principal);
  const head = () => h.documents.getDocument(h.projectId, principal);
  const initial = await head();
  const row = initial.document.activeDraft.blocks.find(block => block.type === "visual_only")!;
  const { payloadId } = row.payload;
  const reference: DraftOccurrenceReference = { kind: "draft_occurrence", projectId: h.projectId,
    resourceId: initial.document.id, resourceVersionDigest: initial.document.liveContentHash, occurrenceId: payloadId };
  // The synthetic transport opens no socket. Root CI containers cannot run Chromium with its own sandbox.
  const browserType = process.getuid?.() !== 0 ? chromium : new Proxy(chromium, { get: (target, name) => name === "launch"
    ? (options: Parameters<typeof chromium.launch>[0]) => target.launch({ ...options, chromiumSandbox: false })
    : Reflect.get(target, name) as unknown });
  const runWorker = (html = watchPage({ css: "#player { left: 72px; width: 480px; height: 360px; }" })) =>
    watchWorker(service, watchTransport(html), undefined, undefined, browserType).runOnce();

  const basis = (view: DocumentView) => ({ timelineProjectId: h.projectId, expectedRevision: view.revision,
    expectedDigest: view.digest, expectedRowEditRevision: view.document.rowEditRevision ?? 0 });
  const gesture = (view: DocumentView, enabled: boolean) => ({ ...basis(view), clientMutationId: randomUUID(),
    command: { kind: "edit_youtube_presentation", rowId: row.id, payloadId,
      expectedRowVersion: view.document.activeDraft.blocks.find(block => block.id === row.id)!.version,
      expectedSequenceVersion: null, expectedSlotVersion: null, edit: { kind: "set_enabled", enabled } },
  } satisfies Omit<YouTubePresentationSave, "evidence"> & { timelineProjectId: string });
  const authoringSession = async (): Promise<Record<string, string>> => {
    if (mode === "account") return {};
    const response = await h.request("/authoring/session", "editor", {
      method: "POST", headers: { "x-vera-launch": h.host.authoringLaunchCode! },
    });
    expect(response.status).toBe(200);
    const { sessionProof } = await response.json() as { sessionProof: string };
    return { "x-vera-session": sessionProof };
  };
  let sessionHeaders = await authoringSession();
  const restart = async () => {
    await h.restart();
    sessionHeaders = await authoringSession();
  };
  const post = (route: string, input: object, actor = "editor") => h.request(`/authoring/${route}`, actor,
    { method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": writeSession, ...sessionHeaders },
      body: JSON.stringify(input) });
  const project = async (actor = "editor") => post("research-media",
    { ...basis(await head()), rowId: row.id, payloadId, action: "presentation" }, actor);
  const projection = async () => {
    const response = await project();
    const body = await response.json() as YouTubePresentationProjection;
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body;
  };
  const enable = async (enabled: boolean) => {
    const response = await post("youtube-presentation", gesture(await head(), enabled));
    expect(response.status, await response.text()).toBe(200);
  };
  return { h, initial, head, row, reference, service, principal, gesture, post, project, projection, enable, restart, runWorker };
}

async function savedWatchCapture(mode: "account" | "qa" = "account") {
  const f = await watchAuthoringFixture(mode);
  const { service, principal, reference } = f;
  const captureId = await requestWatchCapture(service, f.h.projectId, principal);
  const result = await f.runWorker();
  if (result.kind !== "committed") throw new Error(`Synthetic watch capture failed: ${result.denial.code}`);
  const { revision } = result.response;
  const capture = { captureId, revisionId: revision.revisionId, rasterDigest: revision.artifact.digest };
  const use = await service.recordRevisionUseDecision({ schemaVersion: "public-page-capture-api/v1",
    messageType: "record_revision_use_decision", projectId: f.h.projectId, revisionId: capture.revisionId,
    clientRequestId: randomUUID(), idempotencyKey: randomUUID(), context: reference, decision: "preview_acknowledged" }, principal);
  await service.selectRevision({ schemaVersion: "public-page-capture-api/v1", messageType: "select_revision",
    projectId: f.h.projectId, revisionId: capture.revisionId, clientRequestId: randomUUID(), idempotencyKey: randomUUID(),
    target: reference, expectedPreviousSelectionId: null, reason: "manual", requiredUseDecisionId: use.effectId }, principal);
  return { ...f, capture };
}

it.each(["account", "qa"] as const)("explicitly acquires and saves a watch page without an injected pin in %s Authoring", async mode => {
  const f = await watchAuthoringFixture(mode);
  expect(await f.projection()).toMatchObject({ canAcquireCapture: true, canEnable: false, saved: null });
  expect(await f.service.getAuthoringSelectionHead(f.h.projectId, f.reference, f.principal)).toBeNull();
  const gesture = f.gesture(f.initial, true);
  const action = (acquisition: object, actor = "editor", input = gesture) =>
    f.post("youtube-presentation", { ...input, acquisition }, actor);
  const begin = await action({ kind: "begin" });
  const body = await begin.json() as { status: string; jobId: string };
  expect(begin.status, JSON.stringify(body)).toBe(200);
  expect(body).toMatchObject({ status: "pending" });
  expect(await (await action({ kind: "begin" })).json()).toEqual(body);
  const poll = { kind: "status", jobId: body.jobId };
  expect((await action(poll, "editor", { ...gesture, clientMutationId: randomUUID() })).status).toBe(404);
  if (mode === "account") expect((await action(poll, "viewer")).status).toBe(403);
  expect((await action({ kind: "finalize", jobId: body.jobId, acknowledgeWarnings: true })).status).toBe(404);
  expect((await f.head()).digest).toBe(f.initial.digest);
  const result = await f.runWorker();
  expect(result.kind).toBe("committed");
  const status = await action(poll);
  const state = await status.json() as { status: string; warningCodes: string[] };
  expect(status.status, JSON.stringify(state)).toBe(200);
  expect(["ready", "review_required"]).toContain(state.status);
  expect(await f.service.getAuthoringSelectionHead(f.h.projectId, f.reference, f.principal)).toBeNull();
  if (state.status === "review_required") {
    expect((await action({ kind: "finalize", jobId: body.jobId, acknowledgeWarnings: false })).status).toBe(409);
  }
  const save = await action({ kind: "finalize", jobId: body.jobId, acknowledgeWarnings: state.status === "review_required" });
  expect(save.status, await save.text()).toBe(200);
  const saved = await f.projection();
  expect(saved).toMatchObject({ captureStatus: "ready", saved: { enabled: true }, canAcquireCapture: false });
  expect(saved.saved?.capture).toEqual(saved.capture?.pin);
  expect((await action(poll)).status).toBe(409);
  await f.enable(false);
  expect(await f.projection()).toMatchObject({ canEnable: true, canAcquireCapture: false });
  await f.enable(true);
  expect((await f.projection()).saved?.capture).toEqual(saved.saved?.capture);
}, 120_000);

it("denies disabled acquisition without enqueueing or changing the saved document", async () => {
  const f = await watchAuthoringFixture("account", false);
  expect(await f.projection()).toMatchObject({ canAcquireCapture: false, canEnable: false, saved: null });
  const response = await f.post("youtube-presentation", { ...f.gesture(f.initial, true), acquisition: { kind: "begin" } });
  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({ error: "youtube_capture_disabled" });
  expect((await f.head()).digest).toBe(f.initial.digest);
}, 120_000);

it("reports consent refusal, permits a new gesture and rejects a stale finalize", async () => {
  const f = await watchAuthoringFixture();
  const first = f.gesture(f.initial, true);
  const send = (gesture: ReturnType<typeof f.gesture>, acquisition: object) => f.post("youtube-presentation", { ...gesture, acquisition });
  const initial = await (await send(first, { kind: "begin" })).json() as { jobId: string };
  await f.runWorker(watchPage({ below: '<ytd-consent-bump-v2-lightbox>Consent required</ytd-consent-bump-v2-lightbox>' }));
  expect(await (await send(first, { kind: "status", jobId: initial.jobId })).json())
    .toEqual({ status: "failed", jobId: initial.jobId, reason: "youtube_consent_required" });
  expect((await f.head()).digest).toBe(f.initial.digest);
  const retry = f.gesture(f.initial, true);
  const next = await (await send(retry, { kind: "begin" })).json() as { jobId: string };
  expect(next.jobId).not.toBe(initial.jobId);
  expect((await f.runWorker()).kind).toBe("committed");
  const edited = await f.head();
  edited.document.title = "Changed while capture was pending";
  edited.document.liveContentHash = sha256("changed while capture was pending");
  await f.h.documents.putDocument(f.h.projectId, f.principal,
    { expectedRevision: edited.revision, document: edited.document, clientMutationId: randomUUID() });
  expect((await send(retry, { kind: "finalize", jobId: next.jobId, acknowledgeWarnings: true })).status).toBe(409);
  expect((await send(f.gesture(await f.head(), true), { kind: "status", jobId: next.jobId })).status).toBe(404);
  expect((await f.projection()).saved).toBeNull();
}, 120_000);

it.each(["account", "qa"] as const)("enables and reopens the editor from a selected synthetic worker capture in %s Authoring", async mode => {
  const f = await savedWatchCapture(mode);
  if (mode === "account") expect((await f.project("viewer")).status).toBe(403);
  expect(await f.projection()).toMatchObject({ canEnable: true, saved: null });
  const measurements = await f.service.readYouTubeWatchMeasurements(f.capture, f.reference, f.principal);
  expect(measurements?.measuredComment?.textRight).toBeGreaterThan(0);
  await f.enable(true);
  await f.restart();
  const reopened = await f.projection();
  expect(reopened).toMatchObject({ captureStatus: "ready", capture: { pin: f.capture, width: 1920, height: 4320 },
    saved: { enabled: true, capture: f.capture, player: { measured: {
      revisionId: f.capture.revisionId, x: 144, y: 200, width: 960, height: 720,
    } }, topComment: measurements!.measuredComment },
    videoCenterY: 560 });
  expect(sha256(Buffer.from(reopened.capture!.base64, "base64"))).toBe(f.capture.rasterDigest);
  expect(reopened.framings).toMatchObject([
    { key: "whole_player" }, { key: "video", crop: { x: -16, y: 200, width: 1280 } },
    { key: "details", crop: { x: 0, y: 738, width: 1280 } }, { key: "top_comment" },
  ]);
  expect(reopened.framings[3]?.crop?.y).toBeCloseTo(measurements!.measuredComment!.y - 95.143);
}, 120_000);

it("recovers measurements on re-enable after a script edit changes the selection hash", async () => {
  const f = await savedWatchCapture();
  const { timing } = await f.projection();
  const trusted = f.gesture(f.initial, true);
  const researchClip = f.row.researchClip;
  if (!researchClip || !("loggedSelection" in researchClip)) {
    throw new Error("The synthetic capture needs a transcript-backed Research clip.");
  }
  // Save the way the older host did, with timing and the exact pin but no measurements.
  await f.h.documents.saveYouTubePresentation(f.h.projectId, f.principal, { ...trusted, evidence: {
    rowId: f.row.id, payloadId: f.row.payload.payloadId,
    documentId: f.initial.document.id, rowEditRevision: trusted.expectedRowEditRevision,
    rowVersion: f.row.version, sequenceVersion: null, slotVersion: null, researchClip,
    frameBinding: f.row.frameBinding!, selectedSourceRange: f.row.visualOnlyTiming.selectedSourceRange!,
    capture: f.capture, template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: sha256("old template") }, timing,
  } });
  expect((await f.projection()).framings.find(preset => preset.key === "top_comment")?.crop).toBeNull();
  await f.enable(false);
  const off = await f.head();
  off.document.title = "An unrelated script edit";
  off.document.liveContentHash = sha256("changed script");
  await f.h.documents.putDocument(f.h.projectId, f.principal,
    { expectedRevision: off.revision, document: off.document, clientMutationId: randomUUID() });
  const currentReference = { ...f.reference, resourceVersionDigest: (await f.head()).document.liveContentHash };
  expect(currentReference.resourceVersionDigest).not.toBe(f.reference.resourceVersionDigest);
  await expect(f.service.readYouTubeWatchMeasurements(f.capture, currentReference, f.principal))
    .rejects.toMatchObject({ code: "resource_not_found" });
  await expect(f.service.readYouTubeWatchMeasurements(f.capture, f.reference, f.principal))
    .resolves.toMatchObject({ measuredPlayer: { height: 720 }, measuredComment: { revisionId: f.capture.revisionId } });
  await f.enable(true);
  const reenabled = await f.projection();
  expect(reenabled).toMatchObject({ captureStatus: "ready", capture: { pin: f.capture },
    saved: { enabled: true, capture: f.capture, player: { measured: { x: 144, width: 960 } },
      topComment: { revisionId: f.capture.revisionId } }, videoCenterY: 560 });
  expect(reenabled.framings.find(preset => preset.key === "top_comment")?.crop).toBeTruthy();
}, 120_000);

it("captures from the mounted checkbox: progress, a named refusal, then a reviewed and saved page", async () => {
  const f = await watchAuthoringFixture();
  // This Chromium opens Authoring. The captured page still comes from the synthetic transport.
  const browser = await chromium.launch();
  cleanup.push(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addCookies([{ name: "qa_account", value: f.h.cookies.editor!.slice(11), url: f.h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${f.h.origin}/next/?project=${f.h.projectId}`);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  await page.locator("[data-z31-footage]").first().click();
  const entry = page.locator("[data-youtube-presentation-entry]");
  const toggle = entry.getByLabel("Present on YouTube page");
  await expect.poll(() => entry.innerText(), { timeout: 20_000 }).toContain("Check to capture page");
  const capture = async (html?: string) => {
    await toggle.click();
    await expect.poll(() => entry.innerText(), { timeout: 20_000 }).toContain("Capturing YouTube page…");
    // The checkbox says so before its request is saved, and a worker with nothing to do refuses.
    return expect.poll(() => f.runWorker(html).then(({ kind }) => kind, (error: { code?: string }) => error.code), { timeout: 20_000 });
  };

  const consent = watchPage({ below: "<ytd-consent-bump-v2-lightbox>Consent required</ytd-consent-bump-v2-lightbox>" });
  await (await capture(consent)).toBe("failed");
  await expect.poll(() => entry.innerText(), { timeout: 20_000 })
    .toContain("YouTube requires consent. Footage is unchanged. Check the box to try again.");
  expect(await toggle.isChecked()).toBe(false);
  expect((await f.head()).digest).toBe(f.initial.digest);

  await (await capture()).toBe("committed");
  const picture = entry.getByAltText("Captured YouTube page for review");
  await picture.waitFor();
  await expect.poll(() => picture.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(1920);
  expect(await entry.innerText()).toContain("its own data, such as the top comment");
  expect(await entry.innerText()).not.toMatch(/_|provider read/u);
  expect((await f.head()).digest).toBe(f.initial.digest);
  await entry.getByRole("button", { name: "Use this page" }).click();
  await expect.poll(async () => (await f.projection()).saved?.enabled, { timeout: 20_000 }).toBe(true);
  await expect.poll(() => toggle.isEnabled(), { timeout: 20_000 }).toBe(true);
  expect(await toggle.isChecked()).toBe(true);
  expect(await entry.innerText()).not.toContain("Capture unavailable");
  expect(errors).toEqual([]);
}, 120_000);
