import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { CaptureRevisionView, CreateCaptureRequest, DraftOccurrenceReference, PrincipalRef,
  PublicPageCaptureProvenanceV1 } from "@vera/contracts";
import type { LocalPageCaptureIdentityV2, ResearchPageRevisionSourceV2 } from "@vera/contracts/v2";
import { readPageRevision } from "@vera/contracts/page-revision";
import { pageSource, type createResearchClient } from "@vera/contracts/research-clip-client";
import { PDF_PAGE_MAX_BYTES, readResearchPdfPagePin, verifyResearchPdfPageBytes,
  type PageRect, type ResearchPdfPagePinV1 } from "@vera/contracts/pdf-page-representation";
import { sha256, stableUuid } from "./crypto.js";
import { CaptureServiceError } from "./errors.js";
import { validateProvenance } from "./contracts.js";
import { CAPTURE_PROFILE_V1, CAPTURE_PROFILE_V2, YOUTUBE_WATCH_CAPTURE_PROFILE } from "./profile.js";
import { verifyPng } from "./raster.js";
import type { CaptureArtifactRead, CaptureService } from "./service.js";

type AcquirePort = Pick<CaptureService, "createCapture" | "requestCaptureJob">;
type ReadPort = Pick<CaptureService, "getRevision" | "readRasterArtifact" | "readRestrictedProvenance" | "verifyAuthoringUseDecision"> &
  Partial<Pick<CaptureService, "validateAuthoringReference">>;
export type ResearchPageReadPort = Pick<ReturnType<typeof createResearchClient>, "exactPageRaster">;
export type ResearchPdfPageReadPort = Pick<ReturnType<typeof createResearchClient>, "exactPagePdf">;
export type ResearchPdfPageRead = Awaited<ReturnType<ResearchPdfPageReadPort["exactPagePdf"]>>;
/** The host must supply an independently isolated PDF inspector. Neither the
 * producer's descriptor nor a PDF header is evidence of the selected box. */
export type ResearchPdfInspector = (bytes: Buffer, pageIndex: number) => Promise<{
  pageIndex: number; pageCount: number; encrypted: boolean; rotation: number; userUnit: number;
  mediaBox: PageRect; cropBox: PageRect;
}>;
const commandIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

/** Stable command key, not URL: a fresh manual command is a distinct observation.
 * Never set conditional selection for an authoring candidate. */
export async function acquireAuthoringCapture(service: AcquirePort, projectId: string, principal: PrincipalRef,
  input: { commandId: string; url: string; regionIntent: CreateCaptureRequest["regionIntent"] } |
    { commandId: string; captureId: string; expectedCaptureRowVersion: number }) {
  if (!commandIdPattern.test(input.commandId)) throw new Error("Invalid acquisition command identity.");
  const captureId = "url" in input ? (await service.createCapture({
    schemaVersion: "public-page-capture-api/v1", messageType: "create_capture", projectId,
    clientRequestId: randomUUID(), idempotencyKey: stableUuid(["authoring-create", input.commandId]),
    requestedUrl: input.url, regionIntent: input.regionIntent, acquisitionPolicy: { kind: "now" },
    captureProfileId: CAPTURE_PROFILE_V2.profileId, captureProfileVersion: CAPTURE_PROFILE_V2.profileVersion,
  }, principal)).capture.captureId : input.captureId;
  return (await service.requestCaptureJob({
    schemaVersion: "public-page-capture-api/v1", messageType: "request_capture_job", projectId, captureId,
    clientRequestId: randomUUID(), idempotencyKey: stableUuid(["authoring-job", input.commandId]),
    expectedCaptureRowVersion: "url" in input ? 1 : input.expectedCaptureRowVersion,
    trigger: { kind: "now", commandId: input.commandId, selectionIntent: { kind: "none" } },
  }, principal)).job;
}

/** The command identity commits to all server-verified basis fields. The
 * existing durable job trigger and idempotency receipt retain that association
 * across restarts; no per-process registry or URL-wide deduplication. */
export type WatchAuthoringGesture = {
  reference: DraftOccurrenceReference; videoId: string; commandId: string; basis: string;
};

function watchCommand(service: CaptureService, principal: PrincipalRef, input: WatchAuthoringGesture) {
  const { reference: ref, videoId, commandId, basis } = input;
  if (!commandIdPattern.test(commandId) || !/^[A-Za-z0-9_-]{11}$/u.test(videoId))
    throw new CaptureServiceError("request_invalid", "Invalid watch acquisition identity.");
  return service.watchAuthoringKey(["occurrence", ref.projectId, ref.resourceId, ref.resourceVersionDigest,
    ref.occurrenceId, principal.principalKind, principal.principalId, videoId, basis, commandId]);
}

export async function acquireWatchAuthoringCapture(service: CaptureService, principal: PrincipalRef, input: WatchAuthoringGesture) {
  await service.authorizeWatchAuthoring(input.reference, principal);
  const commandId = watchCommand(service, principal, input);
  const projectId = input.reference.projectId;
  const { capture } = await service.createCapture({
    schemaVersion: "public-page-capture-api/v1", messageType: "create_capture", projectId,
    clientRequestId: randomUUID(), idempotencyKey: service.watchAuthoringKey(["create", principal.principalKind, principal.principalId, input.reference.projectId, input.commandId]),
    requestedUrl: `https://www.youtube.com/watch?v=${input.videoId}`, regionIntent: { kind: "full_viewport" },
    acquisitionPolicy: { kind: "now" }, captureProfileId: YOUTUBE_WATCH_CAPTURE_PROFILE.profileId,
    captureProfileVersion: YOUTUBE_WATCH_CAPTURE_PROFILE.profileVersion,
  }, principal);
  return (await service.requestCaptureJob({
    schemaVersion: "public-page-capture-api/v1", messageType: "request_capture_job", projectId,
    captureId: capture.captureId, clientRequestId: randomUUID(), idempotencyKey: service.watchAuthoringKey(["job", principal.principalKind, principal.principalId, input.reference.projectId, input.commandId]),
    expectedCaptureRowVersion: 1, trigger: { kind: "now", commandId, selectionIntent: { kind: "none" } },
  }, principal)).job;
}

export async function watchAuthoringStatus(service: CaptureService, principal: PrincipalRef,
  input: WatchAuthoringGesture, jobId: string) {
  const commandId = watchCommand(service, principal, input);
  const { job, terminalCode } = await service.getWatchAuthoringJob(input.reference, principal, jobId,
    commandId, service.watchAuthoringKey(["job", principal.principalKind, principal.principalId, input.reference.projectId, input.commandId]));
  if (job.state === "failed" || job.state === "cancelled" || job.state === "rejected") {
    const named = ["youtube_consent_required", "youtube_sign_in_required", "youtube_required_content_unavailable",
      "youtube_description_unavailable", "youtube_top_comment_unavailable", "youtube_profile_violation", "origin_capture_refused"];
    return { status: "failed" as const, jobId, reason: terminalCode && named.includes(terminalCode) ?
      terminalCode : "youtube_capture_failed" };
  }
  if (job.state !== "committed_ready" && job.state !== "committed_review_required") {
    return { status: "pending" as const, jobId };
  }
  const candidate = await service.readWatchAuthoringCandidate(input.reference, principal, jobId, input.videoId);
  return { status: candidate.revision.status === "review_required" ? "review_required" as const : "ready" as const,
    jobId, warningCodes: candidate.revision.warningCodes,
    ...(candidate.revision.status === "review_required" ? { preview: {
      mimeType: "image/png" as const, base64: candidate.raster.bytes.toString("base64"),
    } } : {}) };
}

export async function finalizeWatchAuthoringCapture(service: CaptureService, principal: PrincipalRef,
  input: WatchAuthoringGesture, jobId: string, acknowledgeWarnings: boolean) {
  const commandId = watchCommand(service, principal, input);
  const { reference } = input;
  await service.getWatchAuthoringJob(reference, principal, jobId, commandId, service.watchAuthoringKey(["job", principal.principalKind, principal.principalId, input.reference.projectId, input.commandId]));
  const { revision, measurements } = await service.readWatchAuthoringCandidate(reference, principal, jobId, input.videoId);
  let useDecisionId: string | null = null;
  if (revision.status === "review_required") {
    if (!acknowledgeWarnings) throw new CaptureServiceError("revision_requires_review", "Capture warnings must be acknowledged.");
    useDecisionId = (await service.recordRevisionUseDecision({
      schemaVersion: "public-page-capture-api/v1", messageType: "record_revision_use_decision",
      projectId: reference.projectId, revisionId: revision.revisionId, clientRequestId: randomUUID(),
      idempotencyKey: stableUuid(["watch-review", commandId]), context: reference, decision: "preview_acknowledged",
    }, principal)).effectId;
  }
  // A new acquisition cannot replace a competing selection. Replaying the
  // same finalize is handled by the existing selection idempotency receipt.
  await service.selectRevision({
    schemaVersion: "public-page-capture-api/v1", messageType: "select_revision",
    projectId: reference.projectId, revisionId: revision.revisionId, clientRequestId: randomUUID(),
    idempotencyKey: stableUuid(["watch-select", commandId]), target: reference, expectedPreviousSelectionId: null,
    reason: "manual", requiredUseDecisionId: useDecisionId,
  }, principal);
  return { capture: { captureId: revision.captureId, revisionId: revision.revisionId, rasterDigest: revision.artifact.digest },
    ...measurements };
}

function verifiedLocal(projectId: string, revision: CaptureRevisionView, raster: CaptureArtifactRead,
  provenance: CaptureArtifactRead): LocalPageCaptureIdentityV2 {
  const profile = [CAPTURE_PROFILE_V1, CAPTURE_PROFILE_V2].find(p => p.profileDigest === revision.profileDigest);
  const a = revision.artifact, p = revision.provenance;
  if (!profile || revision.projectId !== projectId || a.projectId !== projectId || p.projectId !== projectId ||
      a.kind !== "capture_raster" || a.accessClass !== "project_visual" || a.mimeType !== "image/png" ||
      p.kind !== "capture_provenance" || p.accessClass !== "restricted_provenance" || p.mimeType !== "application/json" ||
      !a.width || !a.height || a.width !== profile.render.viewportWidth * profile.render.deviceScaleFactor ||
      a.height !== profile.render.viewportHeight * profile.render.deviceScaleFactor ||
      !isDeepStrictEqual(a, raster.descriptor) || !isDeepStrictEqual(p, provenance.descriptor) ||
      raster.bytes.length !== a.byteLength || provenance.bytes.length !== p.byteLength ||
      sha256(raster.bytes) !== a.digest || sha256(provenance.bytes) !== p.digest ||
      provenance.bytes.length > 4 * 1024 * 1024) throw new Error("Pinned local capture descriptor mismatch.");
  const decoded = verifyPng(raster.bytes, { expectedWidth: a.width, expectedHeight: a.height,
    maxBytes: profile.limits.rasterBytes, maxPixels: profile.limits.outputPixels });
  const value: unknown = JSON.parse(provenance.bytes.toString("utf8"));
  validateProvenance(value);
  const record = value as PublicPageCaptureProvenanceV1;
  if (record.recordType !== "revision_observation" || record.identity.projectId !== projectId ||
      record.identity.captureId !== revision.captureId || record.identity.revisionId !== revision.revisionId ||
      record.identity.jobId !== revision.jobId || record.request.settingsDigest !== revision.settingsDigest ||
      record.request.captureProfileDigest !== revision.profileDigest || !record.output ||
      record.output.raster.artifactId !== a.artifactId || record.output.raster.digest !== decoded.digest ||
      record.output.raster.byteLength !== a.byteLength ||
      record.output.width !== a.width || record.output.height !== a.height ||
      record.output.committedAt !== revision.committedAt ||
      !isDeepStrictEqual(record.honesty.warnings.map(w => w.code).sort(), [...revision.warningCodes].sort()) ||
      (revision.status === "ready") !== (revision.warningCodes.length === 0)) {
    throw new Error("Pinned local capture provenance mismatch.");
  }
  return { schema: "vera.local-page-capture.v1", projectId, captureId: revision.captureId,
    revisionId: revision.revisionId, artifactId: a.artifactId, rasterDigest: a.digest, byteLength: a.byteLength,
    provenanceId: p.artifactId, provenanceDigest: p.digest, profileId: profile.profileId,
    profileVersion: profile.profileVersion as 1 | 2, profileDigest: revision.profileDigest,
    settingsDigest: revision.settingsDigest, width: decoded.width, height: decoded.height,
    viewportWidth: profile.render.viewportWidth, viewportHeight: profile.render.viewportHeight,
    deviceScaleFactor: profile.render.deviceScaleFactor, region: record.output.capturedRegion,
    committedAt: revision.committedAt, warningCodes: revision.warningCodes, status: revision.status };
}

/** Candidate preview returns warnings honestly; no use decision is fabricated. */
export async function previewAuthoringCapture(service: Pick<CaptureService, "readAuthoringCandidate">,
  projectId: string, jobId: string, reference: DraftOccurrenceReference, principal: PrincipalRef) {
  const { revision, raster, provenance } = await service.readAuthoringCandidate(projectId, jobId, reference, principal);
  return { identity: verifiedLocal(projectId, revision, raster, provenance), bytes: raster.bytes };
}

/** Stage the selected immutable raster against an existing authorized
 * reference before the document CAS. Failed document writes can leave a
 * protected observation, never a changed saved placement. */
export async function stageAuthoringCapture(service: Pick<CaptureService,
  "readAuthoringCandidate" | "recordRevisionUseDecision" | "selectRevision"> & ReadPort,
  principal: PrincipalRef, reference: DraftOccurrenceReference, input: {
    commandId: string; jobId: string; revisionId: string; rasterDigest: string;
    acknowledgeWarnings: boolean; expectedPreviousSelectionId: string | null;
  }): Promise<LocalPageCaptureIdentityV2> {
  const { projectId } = reference;
  const candidate = await previewAuthoringCapture(service, projectId, input.jobId, reference, principal);
  const identity = candidate.identity;
  if (identity.revisionId !== input.revisionId || identity.rasterDigest !== input.rasterDigest)
    throw new CaptureServiceError("version_conflict", "The reviewed capture identity changed.");
  let useDecisionId: string | undefined;
  if (identity.status === "review_required") {
    if (!input.acknowledgeWarnings) throw new CaptureServiceError("revision_requires_review", "Capture warnings must be acknowledged.");
    const receipt = await service.recordRevisionUseDecision({
      schemaVersion: "public-page-capture-api/v1", messageType: "record_revision_use_decision",
      projectId, revisionId: identity.revisionId, clientRequestId: randomUUID(),
      idempotencyKey: stableUuid(["page-authoring-review", input.commandId]),
      context: reference, decision: "preview_acknowledged",
    }, principal);
    useDecisionId = receipt.effectId;
  }
  await service.selectRevision({
    schemaVersion: "public-page-capture-api/v1", messageType: "select_revision",
    projectId, revisionId: identity.revisionId, clientRequestId: randomUUID(),
    idempotencyKey: stableUuid(["page-authoring-select", input.commandId]),
    target: reference, expectedPreviousSelectionId: input.expectedPreviousSelectionId,
    reason: "manual", requiredUseDecisionId: useDecisionId ?? null,
  }, principal);
  const saved = { ...identity, selectionReferenceDigest: reference.resourceVersionDigest,
    ...(useDecisionId && { useDecisionId }) };
  await readPinnedLocalCapture(service, saved, reference, principal);
  return saved;
}

export async function readPinnedLocalCapture(service: ReadPort, identity: LocalPageCaptureIdentityV2,
  reference: DraftOccurrenceReference, principal: PrincipalRef) {
  if (identity.projectId !== reference.projectId) throw new Error("Foreign pinned capture.");
  const { revision } = await service.getRevision(identity.projectId, identity.revisionId, principal);
  if (revision.status === "review_required") {
    if (!identity.useDecisionId) throw new Error("Pinned capture requires review.");
    await service.verifyAuthoringUseDecision(identity.projectId, identity.revisionId, identity.useDecisionId, reference, principal);
  } else if (identity.useDecisionId) throw new Error("Unexpected capture use decision.");
  // A selection belongs to the immutable pre-save draft version. A later
  // document save is not a new capture selection; reauthorize the new visible
  // occurrence AND read through the exact original protected reference.
  let selectedReference = reference;
  if (identity.selectionReferenceDigest && identity.selectionReferenceDigest !== reference.resourceVersionDigest) {
    if (!service.validateAuthoringReference) throw new Error("Current Page reference verification unavailable.");
    await service.validateAuthoringReference(identity.projectId, reference, principal);
    selectedReference = { ...reference, resourceVersionDigest: identity.selectionReferenceDigest };
  }
  const raster = await service.readRasterArtifact(identity.projectId, identity.revisionId, selectedReference, principal);
  const provenance = await service.readRestrictedProvenance(identity.projectId, identity.revisionId, selectedReference, principal);
  const observed = verifiedLocal(identity.projectId, revision, raster, provenance);
  const { useDecisionId, selectionReferenceDigest, ...saved } = identity;
  void useDecisionId; void selectionReferenceDigest;
  if (!isDeepStrictEqual(observed, saved)) throw new Error("Pinned local capture identity changed.");
  return raster.bytes;
}

/** Research supplies the approved revision; verify PNG bytes, not header dimensions. */
export async function readPinnedResearchPage(client: ResearchPageReadPort, source: ResearchPageRevisionSourceV2,
  signal?: AbortSignal) {
  const result = await client.exactPageRaster(source, signal);
  const revision = readPageRevision(result.revision);
  const bytes = result.bytes;
  if (!isDeepStrictEqual(pageSource(source.researchProjectId, revision), source)) throw new Error("Pinned Research Page identity changed.");
  const decoded = verifyPng(bytes, { expectedWidth: source.width, expectedHeight: source.height,
    maxBytes: 32 * 1024 * 1024, maxPixels: 3840 * 4320 });
  if (decoded.digest !== source.rasterDigest) throw new Error("Pinned Research Page raster changed.");
  return { revision, bytes };
}

/** Same validation for a freshly authorized transfer and a private retained
 * package. A PDF pin never degrades to the legacy PNG-only exchange. */
export async function verifyPinnedResearchPdfPage(result: ResearchPdfPageRead, expected: ResearchPdfPagePinV1,
  inspect: ResearchPdfInspector): Promise<ResearchPdfPageRead> {
  const pin = readResearchPdfPagePin(expected);
  if (!Buffer.isBuffer(result.bytes) || result.bytes.length > 32 * 1024 * 1024 ||
      !Buffer.isBuffer(result.pdfBytes) || result.pdfBytes.length > PDF_PAGE_MAX_BYTES)
    throw new Error("Invalid pinned Research PDF byte envelope.");
  const bytes = Buffer.from(result.bytes), pdfBytes = Buffer.from(result.pdfBytes);
  const manifest = verifyResearchPdfPageBytes(result.manifest, pin, bytes, pdfBytes);
  const { revision } = await readPinnedResearchPage({ exactPageRaster: () => Promise.resolve({
    revision: result.revision, bytes,
  }) }, pin.source);
  const measured = await inspect(Buffer.from(pdfBytes), pin.pageIndex);
  if (measured.pageIndex !== pin.pageIndex || !Number.isSafeInteger(measured.pageCount) ||
      measured.pageCount < pin.pageIndex || measured.pageCount > 100 || measured.encrypted !== false ||
      measured.rotation !== 0 || measured.userUnit !== 1 ||
      !isDeepStrictEqual(measured.mediaBox, manifest.pdf.pageBox) ||
      !isDeepStrictEqual(measured.cropBox, manifest.pdf.pageBox)) {
    throw new Error("Pinned Research PDF geometry changed or is unsupported.");
  }
  return { revision, bytes, manifest, pdfBytes };
}

export async function readPinnedResearchPdfPage(client: ResearchPdfPageReadPort, expected: ResearchPdfPagePinV1,
  inspect: ResearchPdfInspector, signal?: AbortSignal): Promise<ResearchPdfPageRead> {
  const pin = readResearchPdfPagePin(expected);
  signal?.throwIfAborted();
  const verified = await verifyPinnedResearchPdfPage(await client.exactPagePdf(pin, signal), pin, inspect);
  signal?.throwIfAborted();
  return verified;
}

/** A qualified PDF pin stays separate from the legacy raster-only document identity.
 * Reauthorize the current occurrence, then read the original protected selection.
 * The existing raster-only document contract deliberately remains unchanged. */
export async function readPinnedLocalPdfCapture(
  service: ReadPort & Pick<CaptureService, "readPinnedPdfArtifact">,
  saved: { pin: import("@vera/contracts/pdf-page-representation").PdfPagePinV1;
    selectionReferenceDigest: string; useDecisionId?: string },
  reference: DraftOccurrenceReference, principal: PrincipalRef,
) {
  const { pin } = saved;
  if (pin.projectId !== reference.projectId) throw new Error("Foreign pinned PDF representation.");
  const { revision } = await service.getRevision(pin.projectId, pin.revisionId, principal);
  if (revision.captureId !== pin.captureId || revision.artifact.artifactId !== pin.rasterArtifactId ||
      revision.artifact.digest !== pin.rasterDigest) throw new Error("Pinned PDF preview identity changed.");
  if (revision.status === "review_required") {
    if (!saved.useDecisionId) throw new Error("Pinned capture requires review.");
    await service.verifyAuthoringUseDecision(pin.projectId, pin.revisionId, saved.useDecisionId, reference, principal);
  } else if (saved.useDecisionId) throw new Error("Unexpected capture use decision.");
  if (saved.selectionReferenceDigest !== reference.resourceVersionDigest) {
    if (!service.validateAuthoringReference) throw new Error("Current Page reference verification unavailable.");
    await service.validateAuthoringReference(pin.projectId, reference, principal);
  }
  return await service.readPinnedPdfArtifact(pin,
    { ...reference, resourceVersionDigest: saved.selectionReferenceDigest }, principal);
}
