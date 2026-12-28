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

async function savedWatchCapture(mode: "account" | "qa" = "account") {
  const root = await mkdtemp(join(tmpdir(), "vera-authoring-watch-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const candidate = researchCandidate();
  candidate.video.youtubeVideoId = new URL(watchUrl).searchParams.get("v")!;
  candidate.video.canonicalUrl = watchUrl;
  const { document, infrastructure: { researchCatalog, researchMedia } } = await createPresentationSeed(root, candidate);
  if (!researchCatalog || !researchMedia) throw new Error("The synthetic clip needs a catalog and verified media.");
  const stored = await watchService({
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
  const captureId = await requestWatchCapture(service, h.projectId, principal);
  // The synthetic transport opens no socket. Root CI containers cannot run Chromium with its own sandbox.
  const browserType = process.getuid?.() !== 0 ? chromium : new Proxy(chromium, { get: (target, name) => name === "launch"
    ? (options: Parameters<typeof chromium.launch>[0]) => target.launch({ ...options, chromiumSandbox: false })
    : Reflect.get(target, name) as unknown });
  const transport = watchTransport(watchPage({ css: "#player { left: 72px; width: 480px; height: 360px; }" }));
  const result = await watchWorker(service, transport, undefined, undefined, browserType).runOnce();
  if (result.kind !== "committed") throw new Error(`Synthetic watch capture failed: ${result.denial.code}`);
  const { revision } = result.response;
  const capture = { captureId, revisionId: revision.revisionId, rasterDigest: revision.artifact.digest };
  const use = await service.recordRevisionUseDecision({ schemaVersion: "public-page-capture-api/v1",
    messageType: "record_revision_use_decision", projectId: h.projectId, revisionId: capture.revisionId,
    clientRequestId: randomUUID(), idempotencyKey: randomUUID(), context: reference, decision: "preview_acknowledged" }, principal);
  await service.selectRevision({ schemaVersion: "public-page-capture-api/v1", messageType: "select_revision",
    projectId: h.projectId, revisionId: capture.revisionId, clientRequestId: randomUUID(), idempotencyKey: randomUUID(),
    target: reference, expectedPreviousSelectionId: null, reason: "manual", requiredUseDecisionId: use.effectId }, principal);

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
  return { h, initial, head, row, capture, reference, service, principal, gesture, project, projection, enable, restart };
}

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
