import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { DocumentView } from "@vera/project-documents";
import { sha256 } from "@vera/public-page-capture";
import { requestWatchCapture, watchPage } from "../../public-page-capture/test/support/watch-service.js";
import { closeWatchAuthoring, watchAuthoringFixture } from "./youtube-watch-authoring-fixture.js";

afterEach(closeWatchAuthoring);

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

it.each([
  { failure: "a page with comments turned off", reason: "youtube_top_comment_unavailable",
    html: watchPage().replace('<ytd-comments id="comments"></ytd-comments>', ""), status: 200 },
  { failure: "a request YouTube refuses", reason: "origin_capture_refused", html: watchPage(), status: 403 },
])("leaves the footage unchanged after $failure, and a retry saves the page", async ({ reason, html, status }) => {
  const f = await watchAuthoringFixture();
  const send = (gesture: ReturnType<typeof f.gesture>, acquisition: object) => f.post("youtube-presentation", { ...gesture, acquisition });
  const first = f.gesture(f.initial, true);
  const { jobId } = await (await send(first, { kind: "begin" })).json() as { jobId: string };
  expect((await f.runWorker(html, status)).kind).toBe("failed");
  expect(await (await send(first, { kind: "status", jobId })).json()).toEqual({ status: "failed", jobId, reason });
  expect((await send(first, { kind: "finalize", jobId, acknowledgeWarnings: true })).ok).toBe(false);
  expect((await f.head()).document).toEqual(f.initial.document);

  const retry = f.gesture(await f.head(), true);
  const next = await (await send(retry, { kind: "begin" })).json() as { jobId: string };
  expect(next.jobId).not.toBe(jobId);
  expect((await f.runWorker()).kind).toBe("committed");
  expect((await send(retry, { kind: "finalize", jobId: next.jobId, acknowledgeWarnings: true })).status).toBe(200);
  expect((await f.projection()).saved).toMatchObject({ enabled: true });
  // Only the page and the row's version may differ: its range, sound and every other row are as they were.
  const footage = (document: DocumentView["document"]) => document.activeDraft.blocks.map(block => {
    if (block.id !== f.row.id || block.type !== "visual_only") return block;
    const row = structuredClone(block);
    delete row.payload.youtubePresentation;
    return { ...row, version: 0 };
  });
  expect(footage((await f.head()).document)).toEqual(footage(f.initial.document));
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
