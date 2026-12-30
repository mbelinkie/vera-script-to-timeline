import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

import { PGlite } from "@electric-sql/pglite";
import type {
  AuthorizationDecisionRef,
  CommitAttemptResponse,
  DraftOccurrenceReference,
  LeaseAssignment,
  LeaseProof,
  PrincipalRef,
  PublicPageCaptureProvenanceV1,
  StagedObjectDescriptor,
} from "@vera/contracts";
import { PDF_PAGE_MAX_BYTES } from "@vera/contracts/pdf-page-representation";
import { PNG } from "pngjs";
import { afterEach, describe, expect, it } from "vitest";

import type {
  AuthoringReferencePort,
  ProjectAuthorizationPort,
} from "../src/authorization.js";
import { validateApiMessage, validateCaptureObservationProvenance, validateProvenance, validateWorkerMessage } from "../src/contracts.js";
import {
  canonicalJson,
  CapabilitySigner,
  sha256,
  type JsonValue,
} from "../src/crypto.js";
import {
  applyPublicCaptureMigration,
  applyPdfRepresentationMigration,
  SingleClientCaptureDatabase,
} from "../src/database.js";
import { RestrictedRequestCipher } from "../src/envelope.js";
import { CaptureServiceError } from "../src/errors.js";
import { captureConfigurationVersionId } from "../src/identities.js";
import { MemoryImmutableObjectStore } from "../src/object-store.js";
import {
  CAPTURE_PROFILE_V1,
  OUTPUT_HEIGHT,
  OUTPUT_WIDTH,
  YOUTUBE_WATCH_CAPTURE_PROFILE,
} from "../src/profile.js";
import { CaptureService } from "../src/service.js";
import { previewAuthoringCapture, readPinnedLocalCapture, readPinnedLocalPdfCapture, stageAuthoringCapture } from "../src/authoring-capture.js";
import type { PdfObservation, PdfObservationQualification } from "../src/pdf-observation.js";
import type { CaptureObservationProvenance } from "../src/observation-provenance.js";
import type { YouTubeWatchMeasurements } from "../src/youtube-watch.js";
import { retryPublicPagePicture } from "../src/page-pictures.js";
import { pinRevision } from "./support/watch-service.js";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WORKER_ID = "18181818-1818-4818-8818-181818181818";
const PRINCIPAL: PrincipalRef = {
  principalKind: "user",
  principalId: "dddddddd-dddd-4ddd-8ddd-ddddddddddd2",
};
const FIXTURE = JSON.parse(
  readFileSync(
    new URL(
      "../../../tests/data/issue_39_public_page_capture/provenance-revision-observation.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as PublicPageCaptureProvenanceV1;
const TERMINAL_FIXTURE = JSON.parse(
  readFileSync(
    new URL(
      "../../../tests/data/issue_39_public_page_capture/provenance-terminal-denial.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as PublicPageCaptureProvenanceV1;
const databases: PGlite[] = [];

/* eslint-disable @typescript-eslint/require-await -- Test doubles implement async ports. */

const authorization: ProjectAuthorizationPort = {
  async authorize(projectId, principal, action): Promise<AuthorizationDecisionRef> {
    return {
      decisionId: randomUUID(),
      action,
      principal,
      projectId,
      role: "producer",
      membershipVersion: 1,
      decidedAt: "2026-09-08T16:00:05.000Z",
      recheckMode: action === "capture_commit" ? "commit_time" : "every_request",
    };
  },
};

const references: AuthoringReferencePort = {
  validate: async () => undefined,
};

interface Harness {
  readonly db: PGlite;
  readonly objects: MemoryImmutableObjectStore;
  readonly service: CaptureService;
}

async function harness(
  now: () => Date = () => new Date("2026-09-08T16:00:05.000Z"),
  projectAuthorization: ProjectAuthorizationPort = authorization,
  inspectQualifiedPdf?: PdfObservationQualification["inspect"],
  youtubeWatchCaptureEnabled = Boolean(inspectQualifiedPdf),
): Promise<Harness> {
  const db = new PGlite();
  databases.push(db);
  await db.waitReady;
  await applyPublicCaptureMigration(db);
  if (youtubeWatchCaptureEnabled || inspectQualifiedPdf) await applyPdfRepresentationMigration(db);
  await db.query(
    `UPDATE public_page_capture_settings SET enabled = true
      WHERE setting_name = 'public_page_capture_execution'`,
  );
  const objects = new MemoryImmutableObjectStore();
  const service = new CaptureService({
    authorization: projectAuthorization,
    youtubeWatchCaptureEnabled,
    ...(inspectQualifiedPdf ? { inspectQualifiedPdf } : {}),
    capabilities: new CapabilitySigner(Buffer.alloc(32, 2)),
    cipher: new RestrictedRequestCipher(Buffer.alloc(32, 1)),
    database: new SingleClientCaptureDatabase(db),
    denialFingerprintKey: Buffer.alloc(32, 3),
    objects,
    references,
    workerAuthorization: {
      authorize: async (workerInstallationId) => {
        if (workerInstallationId !== WORKER_ID) throw new Error("unknown worker");
      },
    },
    now,
  });
  return { db, objects, service };
}

function raster(red = 255, width = OUTPUT_WIDTH, height = OUTPUT_HEIGHT): Buffer {
  const png = new PNG({ width, height, colorType: 6 });
  png.data.fill(255);
  png.data[0] = red;
  return PNG.sync.write(png, { colorType: 6 });
}

function proof(assignment: LeaseAssignment, attemptId: string | null): LeaseProof {
  return {
    workerInstallationId: WORKER_ID,
    jobId: assignment.jobId,
    leaseId: assignment.leaseId,
    leaseEpoch: assignment.leaseEpoch,
    attemptId,
    leaseCapability: assignment.leaseCapability,
  };
}

async function createCapture(service: CaptureService, qualified = false): Promise<string> {
  const profile = qualified ? YOUTUBE_WATCH_CAPTURE_PROFILE : CAPTURE_PROFILE_V1;
  const result = await service.createCapture(
    {
      schemaVersion: "public-page-capture-api/v1",
      messageType: "create_capture",
      projectId: PROJECT_ID,
      clientRequestId: randomUUID(),
      idempotencyKey: randomUUID(),
      requestedUrl: qualified ? "https://www.youtube.com/watch?v=abcdefghijk" : "https://capture.example.org/story?edition=public",
      regionIntent: { kind: "full_viewport" },
      acquisitionPolicy: { kind: "now" },
      captureProfileId: profile.profileId,
      captureProfileVersion: profile.profileVersion,
    },
    PRINCIPAL,
  );
  return result.capture.captureId;
}

async function queue(
  service: CaptureService,
  captureId: string,
  expectedCaptureRowVersion: number,
): Promise<void> {
  await service.requestCaptureJob(
    {
      schemaVersion: "public-page-capture-api/v1",
      messageType: "request_capture_job",
      projectId: PROJECT_ID,
      captureId,
      clientRequestId: randomUUID(),
      idempotencyKey: randomUUID(),
      expectedCaptureRowVersion,
      trigger: {
        kind: "now",
        commandId: randomUUID(),
        selectionIntent: { kind: "none" },
      },
    },
    PRINCIPAL,
  );
}

function provenanceBytes(
  assignment: LeaseAssignment,
  attemptId: string,
  revisionId: string,
  rasterBytes: Buffer,
  warningCodes: readonly string[] = [],
  watchMeasurements?: YouTubeWatchMeasurements,
  alter?: (value: CaptureObservationProvenance) => void,
): Buffer {
  const value: CaptureObservationProvenance = structuredClone(FIXTURE);
  value.identity = {
    projectId: assignment.projectId,
    captureId: assignment.captureId,
    configurationVersionId: captureConfigurationVersionId(
      assignment.projectId,
      assignment.captureId,
      assignment.configurationVersion,
    ),
    jobId: assignment.jobId,
    leaseEpoch: assignment.leaseEpoch,
    attemptId,
    revisionId,
  };
  value.request.settingsDigest = assignment.settingsDigest;
  value.request.captureProfileDigest = assignment.profile.profileDigest;
  value.runtime.installationId = WORKER_ID;
  value.output!.raster = {
    artifactId: randomUUID(),
    digest: sha256(rasterBytes),
    byteLength: rasterBytes.byteLength,
    mediaType: "image/png",
  };
  const width = assignment.profile.render.viewportWidth * assignment.profile.render.deviceScaleFactor;
  const height = assignment.profile.render.viewportHeight * assignment.profile.render.deviceScaleFactor;
  value.output!.width = width;
  value.output!.height = height;
  if (watchMeasurements) Object.assign(value.output!, { watchMeasurements });
  if (assignment.profile.profileVersion === 4) {
    value.schemaVersion = "public-page-capture-provenance/v2";
    value.request.captureProfileId = "vera-public-page-capture-v4";
    value.runtime.userAgentProfile = "vera-public-page-capture-v4";
    value.runtime.viewport = { width: 640, height: 1440 };
    value.runtime.deviceScaleFactor = 3;
    value.runtime.sandbox = "synthetic_fixture";
    value.network.evidenceClass = "synthetic";
    value.timing.retryBudget = 0;
  }
  value.output!.capturedRegion = {
    x: 0,
    y: 0,
    width, height,
  };
  value.honesty.warnings = warningCodes.map((code) => ({
    code,
    message: "A bounded browser capability or resource was blocked.",
  }));
  value.honesty.classification = warningCodes.length === 0 ? "complete" : "partial";
  value.honesty.partialReason =
    warningCodes.length === 0 ? null : "Capture warnings require explicit review.";
  if (value.change) value.change.reviewRequired = warningCodes.length > 0;
  alter?.(value);
  return Buffer.from(canonicalJson(value as unknown as JsonValue), "utf8");
}

function terminalBytes(
  assignment: LeaseAssignment,
  attemptId: string,
  terminalCode: string,
  retryable = false,
): Buffer {
  const value = structuredClone(TERMINAL_FIXTURE);
  value.identity = {
    projectId: assignment.projectId,
    captureId: assignment.captureId,
    configurationVersionId: captureConfigurationVersionId(
      assignment.projectId,
      assignment.captureId,
      assignment.configurationVersion,
    ),
    jobId: assignment.jobId,
    leaseEpoch: assignment.leaseEpoch,
    attemptId,
    revisionId: null,
  };
  value.request.triggerKind = "now";
  value.request.settingsDigest = assignment.settingsDigest;
  value.request.captureProfileDigest = assignment.profile.profileDigest;
  value.runtime.installationId = WORKER_ID;
  const outcome = retryable || terminalCode === "origin_capture_refused" ? "failed" : "denied";
  value.honesty.classification = outcome === "failed" ? "terminal_failure" : "terminal_denial";
  value.terminal = {
    outcome,
    code: terminalCode,
    sanitizedMessage: "The capture attempt was denied by public-only policy.",
    phase: terminalCode === "origin_capture_refused" ? "render" : retryable ? "connect" : "dns",
    retryable,
    navigationStarted: false,
    leaseDisposition: "consumed",
  };
  return Buffer.from(
    canonicalJson(value as unknown as JsonValue),
    "utf8",
  );
}

async function stageForCommit(
  service: CaptureService,
  rasterBytes: Buffer,
  warningCodes: readonly string[] = [],
  qualified = false,
  watchMeasurements?: YouTubeWatchMeasurements,
  alter?: (value: CaptureObservationProvenance) => void,
): Promise<{
  readonly assignment: LeaseAssignment;
  readonly proof: LeaseProof;
  readonly request: Parameters<CaptureService["commitAttempt"]>[0];
}> {
  const claimed = await service.claimLease({
    schemaVersion: "public-page-capture-worker/v1",
    messageType: "claim_lease",
    clientRequestId: randomUUID(),
    workerInstallationId: WORKER_ID,
    supportedProfileDigests: [qualified ? YOUTUBE_WATCH_CAPTURE_PROFILE.profileDigest : CAPTURE_PROFILE_V1.profileDigest],
  });
  const started = await service.startAttempt({
    schemaVersion: "public-page-capture-worker/v1",
    messageType: "start_attempt",
    clientRequestId: randomUUID(),
    lease: proof(claimed.assignment, null),
    cleanProfileId: randomUUID(),
    browserBuild: "chromium-test-1",
    adapterVersion: CAPTURE_PROFILE_V1.adapterVersion,
    securityPolicyVersion: CAPTURE_PROFILE_V1.securityPolicyVersion,
  });
  const lease = proof(claimed.assignment, started.attemptId);
  const grants = await service.requestStagingGrants({
    schemaVersion: "public-page-capture-worker/v1",
    messageType: "request_staging_grants",
    clientRequestId: randomUUID(),
    lease,
    purposes: ["raster", "provenance"],
  });
  const stagedRaster = await service.stageObject(
    grants.grants[0].rawGrant,
    WORKER_ID,
    rasterBytes,
  );
  const revisionId = randomUUID();
  const stagedProvenance = await service.stageObject(
    grants.grants[1].rawGrant,
    WORKER_ID,
    provenanceBytes(
      claimed.assignment,
      started.attemptId,
      revisionId,
      rasterBytes,
      warningCodes,
      watchMeasurements,
      alter,
    ),
  );
  const rasterDescriptor: StagedObjectDescriptor = {
    stagingObjectId: stagedRaster.stagingObjectId,
    grantId: stagedRaster.grantId,
    purpose: "raster",
    digest: stagedRaster.digest,
    byteLength: stagedRaster.byteLength,
    mimeType: "image/png",
    width: claimed.assignment.profile.render.viewportWidth * claimed.assignment.profile.render.deviceScaleFactor,
    height: claimed.assignment.profile.render.viewportHeight * claimed.assignment.profile.render.deviceScaleFactor,
    encoding: "png",
    color: "srgb",
    alpha: "opaque",
  };
  const provenanceDescriptor: StagedObjectDescriptor = {
    stagingObjectId: stagedProvenance.stagingObjectId,
    grantId: stagedProvenance.grantId,
    purpose: "provenance",
    digest: stagedProvenance.digest,
    byteLength: stagedProvenance.byteLength,
    mimeType: "application/json",
    encoding: "json",
  };
  const request: Parameters<CaptureService["commitAttempt"]>[0] = {
    schemaVersion: "public-page-capture-worker/v1",
    messageType: "commit_attempt",
    clientRequestId: randomUUID(),
    lease,
    commitNonce: claimed.assignment.commitNonce,
    raster: rasterDescriptor,
    provenanceObject: provenanceDescriptor,
    warningCodes: [...warningCodes],
    reviewClassification: warningCodes.length === 0 ? "ready" : "review_required",
  };
  return { assignment: claimed.assignment, proof: lease, request };
}

async function runAndCommit(
  service: CaptureService,
  rasterBytes: Buffer,
  warningCodes: readonly string[] = [],
): Promise<{
  readonly assignment: LeaseAssignment;
  readonly proof: LeaseProof;
  readonly response: CommitAttemptResponse;
  readonly request: Parameters<CaptureService["commitAttempt"]>[0];
}> {
  const staged = await stageForCommit(service, rasterBytes, warningCodes);
  const response = await service.commitAttempt(staged.request);
  return { ...staged, response };
}

async function stageTerminalAttempt(service: CaptureService, code: string, retryable: boolean) {
  const claimed = await service.claimLease({
    schemaVersion: "public-page-capture-worker/v1",
    messageType: "claim_lease",
    clientRequestId: randomUUID(),
    workerInstallationId: WORKER_ID,
    supportedProfileDigests: [CAPTURE_PROFILE_V1.profileDigest],
  });
  const started = await service.startAttempt({
    schemaVersion: "public-page-capture-worker/v1",
    messageType: "start_attempt",
    clientRequestId: randomUUID(),
    lease: proof(claimed.assignment, null),
    cleanProfileId: randomUUID(),
    browserBuild: "chromium-test-1",
    adapterVersion: CAPTURE_PROFILE_V1.adapterVersion,
    securityPolicyVersion: CAPTURE_PROFILE_V1.securityPolicyVersion,
  });
  const lease = proof(claimed.assignment, started.attemptId);
  const grants = await service.requestStagingGrants({
    schemaVersion: "public-page-capture-worker/v1",
    messageType: "request_staging_grants",
    clientRequestId: randomUUID(),
    lease,
    purposes: ["raster", "provenance"],
  });
  const staged = await service.stageObject(
    grants.grants[1].rawGrant,
    WORKER_ID,
    terminalBytes(claimed.assignment, started.attemptId, code, retryable),
  );
  const request: Parameters<CaptureService["failAttempt"]>[0] = {
    schemaVersion: "public-page-capture-worker/v1",
    messageType: "fail_attempt",
    clientRequestId: randomUUID(),
    lease,
    terminalCode: code,
    navigationStarted: false,
    retryable,
    terminalEvidenceObject: {
      stagingObjectId: staged.stagingObjectId,
      grantId: staged.grantId,
      purpose: "provenance",
      digest: staged.digest,
      byteLength: staged.byteLength,
      mimeType: "application/json",
      encoding: "json",
    },
  };

  return request;
}

async function failNextAttempt(service: CaptureService, code: string, retryable: boolean) {
  const request = await stageTerminalAttempt(service, code, retryable);
  return { request, response: await service.failAttempt(request) };
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map(async (db) => await db.close()));
});

describe("atomic capture commit", () => {
  it("accepts a live-class watch observation but refuses mismatched provenance", async () => {
    const { service, db, objects } = await harness(undefined, authorization, undefined, true);
    const captureId = await createCapture(service, true);
    const png = raster(255, 1920, 4320);
    const live = (value: CaptureObservationProvenance) => {
      value.runtime.sandbox = "process";
      value.runtime.browser = "chromium";
      value.network.evidenceClass = "live";
      value.network.actualConnectionCount = 1;
      // The generated V1 IP union is an intersection type; the strict runtime schema
      // verifies this fixture's actual string address.
      Object.assign(value.network, { peerConnections: [{ host: "www.youtube.com", address: "93.184.216.34", port: 443,
        addressClass: "public", matchedAdmission: true, connectedAt: "2026-09-08T16:00:01Z" }] });
    };
    await queue(service, captureId, 1);
    const staged = await stageForCommit(service, png, [], true, undefined, live);
    const record = JSON.parse((await objects.readStaged(staged.request.provenanceObject.stagingObjectId)).toString("utf8")) as CaptureObservationProvenance;
    expect(() => validateCaptureObservationProvenance(record)).not.toThrow();
    for (const mutate of [
      (v: CaptureObservationProvenance) => { v.runtime.sandbox = "synthetic_fixture"; },
      (v: CaptureObservationProvenance) => { v.runtime.browser = "synthetic_fixture"; },
      (v: CaptureObservationProvenance) => { v.network.actualConnectionCount = 2; },
      (v: CaptureObservationProvenance) => { Object.assign(v.network.peerConnections[0]!, { address: "127.0.0.1" }); },
      (v: CaptureObservationProvenance) => { v.network.evidenceClass = "synthetic"; },
      (v: CaptureObservationProvenance) => { v.network.actualConnectionCount = 0; v.network.peerConnections = []; },
    ]) {
      const changed = structuredClone(record);
      mutate(changed);
      expect(() => validateCaptureObservationProvenance(changed)).toThrow();
    }
    const committed = await service.commitAttempt(staged.request);
    expect(committed.revision.artifact.digest).toBe(sha256(png));
    expect((await db.query("SELECT count(*)::int AS count FROM capture_revisions")).rows).toEqual([{ count: 1 }]);
    const { revisionId } = committed.revision;
    const saved = await service.readRestrictedProvenance(PROJECT_ID, revisionId, await pinRevision(service, revisionId), PRINCIPAL);
    const readBack = JSON.parse(saved.bytes.toString("utf8")) as CaptureObservationProvenance;
    validateCaptureObservationProvenance(readBack);
    expect(readBack).toMatchObject({ runtime: { sandbox: "process", browser: "chromium" }, network: {
      evidenceClass: "live", actualConnectionCount: 1, peerConnections: record.network.peerConnections } });
    await queue(service, captureId, 2);
    const bad = await stageForCommit(service, png, [], true, undefined, value => {
      live(value);
      value.runtime.sandbox = "synthetic_fixture";
    });
    await expect(service.commitAttempt(bad.request)).rejects.toMatchObject({ code: "object_verification_unavailable" });
    expect((await db.query("SELECT count(*)::int AS count FROM capture_revisions")).rows).toEqual([{ count: 1 }]);
  }, 60_000);

  it("keeps watch framing measurements on the saved revision even when the PNG is reused", async () => {
    const { service } = await harness(undefined, authorization, async () => { throw new Error("PNG only"); });
    const captureId = await createCapture(service, true);
    const png = raster(255, 1920, 4320);
    const target: DraftOccurrenceReference = { projectId: PROJECT_ID, kind: "draft_occurrence",
      resourceId: randomUUID(), resourceVersionDigest: sha256("saved"), occurrenceId: randomUUID() };
    const commit = async (sequence: number, bounds?: YouTubeWatchMeasurements) => {
      await queue(service, captureId, sequence);
      const { request } = await stageForCommit(service, png, [], true, bounds);
      const { revision } = await service.commitAttempt(request);
      const pin = { captureId, revisionId: revision.revisionId, rasterDigest: revision.artifact.digest };
      await service.addExplicitPin({ schemaVersion: "public-page-capture-api/v1", messageType: "add_explicit_pin",
        projectId: PROJECT_ID, revisionId: pin.revisionId, clientRequestId: randomUUID(), idempotencyKey: randomUUID(), source: target }, PRINCIPAL);
      return pin;
    };
    const legacy = await commit(1);
    const measured = await commit(2, { playerRect: { x: 72, y: 100, width: 480, height: 360 },
      topComment: { x: 48, y: 3600, width: 1800, height: 144 }, topCommentTextRight: 690 });
    expect(measured.rasterDigest).toBe(legacy.rasterDigest);
    await expect(service.readYouTubeWatchMeasurements(legacy, target, PRINCIPAL)).resolves.toBeUndefined();
    await expect(service.readYouTubeWatchMeasurements(measured, target, PRINCIPAL)).resolves.toEqual({
      measuredPlayer: { revisionId: measured.revisionId, x: 144, y: 200, width: 960, height: 720 },
      measuredComment: { revisionId: measured.revisionId, x: 32, y: 2400, width: 1200, height: 96, textRight: 460 },
    });
    await expect(service.readYouTubeWatchMeasurements({ ...measured, captureId: randomUUID() }, target, PRINCIPAL)).resolves.toBeUndefined();
    await expect(service.readYouTubeWatchMeasurements({ ...measured, rasterDigest: sha256("different PNG") }, target, PRINCIPAL)).resolves.toBeUndefined();
    await expect(service.readYouTubeWatchMeasurements(measured, { ...target, occurrenceId: randomUUID() }, PRINCIPAL))
      .rejects.toMatchObject({ code: "resource_not_found" });
  }, 60_000);

  it("qualifies a watch PDF atomically, reads only its exact protected pin, and retains PNG fallback", async () => {
    const box = { x: 0, y: 0, width: 480, height: 1080 };
    const inspect: PdfObservationQualification["inspect"] = async () => ({
      pageCount: 1, encrypted: false, rotation: 0, userUnit: 1,
      mediaBox: box, cropBox: box, scopeVerified: true, registrationVerified: true, textLayerVerified: true,
    });
    const { db, service } = await harness(undefined, authorization, inspect);
    const captureId = await createCapture(service, true);
    await queue(service, captureId, 1);
    const png = raster(255, 1920, 4320);
    const pdf = Buffer.from("%PDF-1.7\nsynthetic storage fixture");
    const candidate: Extract<PdfObservation, { outcome: "pdf" }> = { outcome: "pdf", bytes: pdf, digest: sha256(pdf), byteLength: pdf.length,
      rasterDigest: sha256(png), pageBox: box, playerRect: { x: 10, y: 50, width: 600, height: 338 },
      viewport: { width: 640, height: 1440 }, deviceScaleFactor: 3, printMilliseconds: 42, words: [] };
    const staged = await stageForCommit(service, png, [], true);
    const { revision } = await service.commitAttempt(staged.request, candidate);
    expect(revision.artifact).toMatchObject({ width: 1920, height: 4320, digest: sha256(png) });
    expect(await db.query("SELECT count(*)::int AS count FROM capture_revision_pdf_representations")).toMatchObject({ rows: [{ count: 1 }] });
    const target: DraftOccurrenceReference = { projectId: PROJECT_ID, kind: "draft_occurrence",
      resourceId: randomUUID(), resourceVersionDigest: sha256("saved"), occurrenceId: randomUUID() };
    const watchPin = { captureId, revisionId: revision.revisionId, rasterDigest: sha256(png) };
    await expect(service.readSavedWatchPage(target, PRINCIPAL, watchPin, "abcdefghijk"))
      .rejects.toMatchObject({ code: "resource_not_found" });
    const use = await service.recordRevisionUseDecision({
      schemaVersion: "public-page-capture-api/v1", messageType: "record_revision_use_decision", projectId: PROJECT_ID,
      revisionId: revision.revisionId, context: target, decision: "preview_acknowledged",
      clientRequestId: randomUUID(), idempotencyKey: randomUUID(),
    }, PRINCIPAL);
    await service.selectRevision({
      schemaVersion: "public-page-capture-api/v1", messageType: "select_revision", projectId: PROJECT_ID,
      revisionId: revision.revisionId, target, expectedPreviousSelectionId: null, reason: "manual",
      requiredUseDecisionId: use.effectId, clientRequestId: randomUUID(), idempotencyKey: randomUUID(),
    }, PRINCIPAL);
    const later = { ...target, resourceVersionDigest: sha256("later save") };
    expect(await service.readSavedWatchPage(later, PRINCIPAL, watchPin, "abcdefghijk")).toEqual(png);
    await expect(service.readSavedWatchPage(later, PRINCIPAL, watchPin, "otherVideo1"))
      .rejects.toMatchObject({ code: "resource_not_found" });
    await expect(service.readSavedWatchPage({ ...later, occurrenceId: randomUUID() }, PRINCIPAL, watchPin, "abcdefghijk"))
      .rejects.toMatchObject({ code: "resource_not_found" });
    const unselected = { ...target, occurrenceId: randomUUID() };
    await expect(service.readPageRepresentationManifest(PROJECT_ID, revision.revisionId, unselected, PRINCIPAL)).rejects.toMatchObject({ code: "resource_not_found" });
    await service.addExplicitPin({ schemaVersion: "public-page-capture-api/v1", messageType: "add_explicit_pin",
      projectId: PROJECT_ID, revisionId: revision.revisionId, clientRequestId: randomUUID(),
      idempotencyKey: randomUUID(), source: target }, PRINCIPAL);
    const retained = await service.readPageRepresentationManifest(PROJECT_ID, revision.revisionId, target, PRINCIPAL);
    expect(retained?.manifest.outcome).toBe("pdf");
    if (!retained || retained.manifest.outcome !== "pdf") throw new Error("Missing qualified PDF.");
    const pin = { projectId: PROJECT_ID, captureId, revisionId: revision.revisionId,
      rasterArtifactId: revision.artifact.artifactId, rasterDigest: sha256(png),
      manifestDigest: retained.manifestDigest, pdfArtifactId: retained.manifest.pdf.artifactId, pdfDigest: sha256(pdf) };
    expect((await readPinnedLocalPdfCapture(service, { pin, selectionReferenceDigest: target.resourceVersionDigest }, target, PRINCIPAL)).bytes).toEqual(pdf);
    const pdfReads = async () => (await service.getAuditEvents(PROJECT_ID, captureId, PRINCIPAL)).events
      .filter(({ eventType, safeDetails }) => eventType === "artifact_read" && safeDetails.kind === "capture_pdf");
    expect(await pdfReads()).toMatchObject([{ primaryObjectKind: "capture_revision", primaryObjectId: revision.revisionId,
      principal: PRINCIPAL, resultCode: "served", safeDetails: { artifactId: pin.pdfArtifactId,
        accessClass: "project_visual", authorizationDecisionId: expect.any(String) as string, referenceKind: "draft_occurrence" } }]);
    await expect(service.readPinnedPdfArtifact({ ...pin, pdfDigest: sha256("changed") }, target, PRINCIPAL)).rejects.toMatchObject({ code: "object_verification_unavailable" });
    // A refused PDF was not served.
    expect(await pdfReads()).toHaveLength(1);
    await expect(db.query("UPDATE capture_revision_pdf_representations SET manifest=manifest")).rejects.toThrow();
    expect((await service.readRasterArtifact(PROJECT_ID, revision.revisionId, target, PRINCIPAL)).bytes).toEqual(png);
    await queue(service, captureId, 2);
    const next = await stageForCommit(service, png, [], true);
    const fallback = await service.commitAttempt(next.request, { ...candidate, rasterDigest: sha256("wrong") });
    expect(fallback.revision.artifact.digest).toBe(sha256(png));
    expect(await db.query("SELECT manifest->>'outcome' AS outcome FROM capture_revision_pdf_representations WHERE revision_id=$1", [fallback.revision.revisionId])).toMatchObject({ rows: [{ outcome: "raster_only" }] });
  }, 60_000);

  it("records the size and print time of a PDF the commit refuses", async () => {
    const box = { x: 0, y: 0, width: 480, height: 1080 };
    const { db, service } = await harness(undefined, authorization, async () => ({
      pageCount: 2, encrypted: false, rotation: 0, userUnit: 1,
      mediaBox: box, cropBox: box, scopeVerified: true, registrationVerified: true, textLayerVerified: true,
    }));
    const captureId = await createCapture(service, true);
    const png = raster(255, 1920, 4320);
    const tooLarge = Buffer.alloc(PDF_PAGE_MAX_BYTES + 1, "%PDF-");
    let sequence = 0;
    for (const { bytes, reason } of [
      { bytes: Buffer.from("%PDF-1.7\nrefused by the inspector"), reason: "unsupported_geometry" },
      { bytes: tooLarge, reason: "resource_limit" },
    ]) {
      await queue(service, captureId, sequence += 1);
      const { request } = await stageForCommit(service, png, [], true);
      const { revision } = await service.commitAttempt(request, { outcome: "pdf", bytes, digest: sha256(bytes),
        byteLength: bytes.length, rasterDigest: sha256(png), pageBox: box,
        playerRect: { x: 10, y: 50, width: 600, height: 338 }, viewport: { width: 640, height: 1440 },
        deviceScaleFactor: 3, printMilliseconds: 42, words: [] });
      expect(revision.artifact.digest).toBe(sha256(png));
      expect((await db.query(`SELECT manifest->>'reason' AS reason, resource_envelope
        FROM capture_revision_pdf_representations WHERE revision_id=$1`, [revision.revisionId])).rows).toEqual([{ reason,
        resource_envelope: { rasterByteLength: png.length, pdfByteLength: bytes.length, printMilliseconds: 42, failureCode: reason } }]);
    }
  }, 60_000);

  it("keeps a capture made before the PDF expansion readable, with no PDF added", async () => {
    const { db, service } = await harness();
    const captureId = await createCapture(service);
    await queue(service, captureId, 1);
    const png = raster();
    const { response } = await runAndCommit(service, png);
    const { revisionId } = response.revision;
    const target: DraftOccurrenceReference = { projectId: PROJECT_ID, kind: "draft_occurrence",
      resourceId: randomUUID(), resourceVersionDigest: sha256("saved"), occurrenceId: randomUUID() };
    await service.addExplicitPin({ schemaVersion: "public-page-capture-api/v1", messageType: "add_explicit_pin",
      projectId: PROJECT_ID, revisionId, clientRequestId: randomUUID(), idempotencyKey: randomUUID(), source: target }, PRINCIPAL);
    // As for any migration, execution is off while it runs.
    await db.query("UPDATE public_page_capture_settings SET enabled = false WHERE setting_name = 'public_page_capture_execution'");
    await applyPdfRepresentationMigration(db);
    expect((await service.readRasterArtifact(PROJECT_ID, revisionId, target, PRINCIPAL)).bytes).toEqual(png);
    expect(await service.readPageRepresentationManifest(PROJECT_ID, revisionId, target, PRINCIPAL)).toBeNull();
  }, 60_000);

  it("publishes one complete 4K revision and recovers a lost response", async () => {
    const { db, service } = await harness();
    const captureId = await createCapture(service);
    await queue(service, captureId, 1);

    const committed = await runAndCommit(service, raster());
    validateWorkerMessage(committed.response);
    expect(committed.response).toMatchObject({
      recoveredExistingOutcome: false,
      job: { state: "committed_ready" },
      revision: {
        captureId,
        revisionNumber: 1,
        status: "ready",
        artifact: { width: 3840, height: 2160, mimeType: "image/png" },
        changeSignal: { signal: "initial_observation" },
      },
    });
    expect(
      await db.query(
        `SELECT
           (SELECT count(*)::int FROM capture_revisions) AS revisions,
           (SELECT count(*)::int FROM capture_change_signals) AS changes,
           (SELECT count(*)::int FROM capture_provenance_manifests) AS provenance`,
      ),
    ).toMatchObject({ rows: [{ revisions: 1, changes: 1, provenance: 1 }] });

    const recovered = await service.commitAttempt({
      ...committed.request,
      clientRequestId: randomUUID(),
    });
    expect(recovered).toMatchObject({
      recoveredExistingOutcome: true,
      revision: { revisionId: committed.response.revision.revisionId },
    });
    expect(
      await db.query("SELECT count(*)::int AS count FROM capture_revisions"),
    ).toMatchObject({ rows: [{ count: 1 }] });
  }, 60_000);

  it("rechecks the initiating principal at commit and publishes nothing after role removal", async () => {
    let denyCommit = false;
    const revocable: ProjectAuthorizationPort = {
      async authorize(projectId, principal, action): Promise<AuthorizationDecisionRef> {
        if (denyCommit && action === "capture_commit") {
          throw new CaptureServiceError(
            "action_not_allowed",
            "The initiating principal no longer has capture commit authority.",
          );
        }
        return {
          decisionId: randomUUID(),
          action,
          principal,
          projectId,
          role: "producer",
          membershipVersion: denyCommit ? 2 : 1,
          decidedAt: "2026-09-08T16:00:05.000Z",
          recheckMode:
            action === "capture_commit" ? "commit_time" : "every_request",
        };
      },
    };
    const { db, service } = await harness(undefined, revocable);
    const captureId = await createCapture(service);
    await queue(service, captureId, 1);
    const staged = await stageForCommit(service, raster());

    denyCommit = true;
    await expect(service.commitAttempt(staged.request)).rejects.toMatchObject({
      code: "action_not_allowed",
    });
    const counts = await db.query<{
      artifacts: number;
      changes: number;
      provenance: number;
      revisions: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM capture_artifacts) AS artifacts,
         (SELECT count(*)::int FROM capture_change_signals) AS changes,
         (SELECT count(*)::int FROM capture_provenance_manifests) AS provenance,
         (SELECT count(*)::int FROM capture_revisions) AS revisions`,
    );
    expect(counts.rows).toEqual([
      { artifacts: 0, changes: 0, provenance: 0, revisions: 0 },
    ]);
  }, 60_000);

  it("rejects a late epoch after a replacement attempt wins the job", async () => {
    let currentTime = new Date("2026-09-08T16:00:05.000Z");
    const { db, service } = await harness(() => new Date(currentTime));
    const captureId = await createCapture(service);
    await queue(service, captureId, 1);
    const stale = await stageForCommit(service, raster());

    currentTime = new Date(
      currentTime.getTime() + CAPTURE_PROFILE_V1.limits.leaseMilliseconds,
    );
    const winner = await runAndCommit(service, raster(0));

    expect(winner.assignment.leaseEpoch).toBe(2);
    await expect(service.commitAttempt(stale.request)).rejects.toMatchObject({
      code: "job_not_committable",
    });
    expect(
      await db.query(
        `SELECT
           (SELECT count(*)::int FROM capture_revisions) AS revisions,
           (SELECT count(*)::int FROM capture_attempts
             WHERE state = 'committed') AS committed_attempts,
           (SELECT count(*)::int FROM capture_attempts
             WHERE state = 'abandoned' AND terminal_code = 'lease_expired')
             AS abandoned_attempts`,
      ),
    ).toMatchObject({
      rows: [
        { revisions: 1, committed_attempts: 1, abandoned_attempts: 1 },
      ],
    });
  }, 90_000);

  it("creates a new observation while reusing exact raster bytes", async () => {
    const { db, service } = await harness();
    const captureId = await createCapture(service);
    const bytes = raster();
    await queue(service, captureId, 1);
    const first = await runAndCommit(service, bytes);
    await queue(service, captureId, 2);

    const second = await runAndCommit(service, bytes);

    expect(second.response.revision).toMatchObject({
      revisionNumber: 2,
      changeSignal: {
        signal: "same_exact_bytes",
        baselineRevisionId: first.response.revision.revisionId,
      },
      artifact: { artifactId: first.response.revision.artifact.artifactId },
    });
    expect(
      await db.query(
        `SELECT
           (SELECT count(*)::int FROM capture_revisions) AS revisions,
           (SELECT count(*)::int FROM capture_artifacts
             WHERE kind = 'capture_raster') AS rasters,
           (SELECT count(*)::int FROM capture_provenance_manifests) AS provenance`,
      ),
    ).toMatchObject({ rows: [{ revisions: 2, rasters: 1, provenance: 2 }] });
  }, 90_000);

  it("serializes simultaneous same-byte commits into two observations and one artifact", async () => {
    const { db, service } = await harness();
    const captureId = await createCapture(service);
    const bytes = raster();
    await queue(service, captureId, 1);
    await queue(service, captureId, 1);
    const first = await stageForCommit(service, bytes);
    const second = await stageForCommit(service, bytes);

    const committed = await Promise.all([
      service.commitAttempt(first.request),
      service.commitAttempt(second.request),
    ]);

    expect(committed.map(({ revision }) => revision.revisionNumber).sort()).toEqual([
      1, 2,
    ]);
    expect(committed[0].revision.artifact.artifactId).toBe(
      committed[1].revision.artifact.artifactId,
    );
    expect(
      await db.query(
        `SELECT
           (SELECT count(*)::int FROM capture_revisions) AS revisions,
           (SELECT count(*)::int FROM capture_artifacts
             WHERE kind = 'capture_raster') AS rasters,
           (SELECT count(*)::int FROM capture_attempts
             WHERE state = 'committed') AS committed_attempts`,
      ),
    ).toMatchObject({
      rows: [{ revisions: 2, rasters: 1, committed_attempts: 2 }],
    });
  }, 120_000);

  it("keeps selection and protection history append-only while gating reads", async () => {
    const { db, service } = await harness();
    const captureId = await createCapture(service);
    const rasterBytes = raster();
    await queue(service, captureId, 1);
    const committed = await runAndCommit(service, rasterBytes);
    const revisionId = committed.response.revision.revisionId;
    const target: DraftOccurrenceReference = {
      projectId: PROJECT_ID,
      kind: "draft_occurrence",
      resourceId: "cccccccc-cccc-4ccc-8ccc-ccccccccccc2",
      resourceVersionDigest: `sha256:${"cd".repeat(32)}`,
      occurrenceId: "cccccccc-cccc-4ccc-8ccc-ccccccccccc3",
    };

    await expect(
      service.readRasterArtifact(PROJECT_ID, revisionId, target, PRINCIPAL),
    ).rejects.toMatchObject({ code: "resource_not_found" });

    const candidate = await previewAuthoringCapture(service, PROJECT_ID, committed.response.revision.jobId, target, PRINCIPAL);
    expect(candidate.identity).toMatchObject({ captureId, revisionId, status: "ready",
      rasterDigest: sha256(rasterBytes), provenanceId: committed.response.revision.provenance.artifactId });
    expect(candidate.bytes).toEqual(rasterBytes);
    await expect(previewAuthoringCapture(service, PROJECT_ID, committed.response.revision.jobId, target,
      { ...PRINCIPAL, principalId: randomUUID() })).rejects.toMatchObject({ code: "resource_not_found" });
    await expect(readPinnedLocalCapture(service, candidate.identity, target, PRINCIPAL)).rejects.toMatchObject({ code: "resource_not_found" });

    const pinRequest = {
      schemaVersion: "public-page-capture-api/v1",
      messageType: "add_explicit_pin",
      projectId: PROJECT_ID,
      revisionId,
      clientRequestId: randomUUID(),
      idempotencyKey: "explicit-pin-0001",
      source: target,
    } as const;
    const pin = await service.addExplicitPin(pinRequest, PRINCIPAL);
    expect(pin.duplicateDelivery).toBe(false);
    expect(
      await service.addExplicitPin(pinRequest, PRINCIPAL),
    ).toMatchObject({ effectId: pin.effectId, duplicateDelivery: true });

    const rasterRead = await service.readRasterArtifact(
      PROJECT_ID,
      revisionId,
      target,
      PRINCIPAL,
    );
    expect(rasterRead.bytes).toEqual(rasterBytes);
    expect(rasterRead.descriptor).toMatchObject({
      artifactId: committed.response.revision.artifact.artifactId,
      accessClass: "project_visual",
      width: 3840,
      height: 2160,
    });
    expect(JSON.stringify(rasterRead.descriptor)).not.toContain("objectStore");
    const provenanceRead = await service.readRestrictedProvenance(
      PROJECT_ID,
      revisionId,
      target,
      PRINCIPAL,
    );
    const provenance: unknown = JSON.parse(provenanceRead.bytes.toString("utf8"));
    validateProvenance(provenance);
    expect(provenance).toMatchObject({
      identity: { projectId: PROJECT_ID, revisionId },
      recordType: "revision_observation",
    });

    expect(await readPinnedLocalCapture(service, candidate.identity, target, PRINCIPAL)).toEqual(rasterBytes);
    await expect(readPinnedLocalCapture(service, { ...candidate.identity, rasterDigest: sha256("wrong") },
      target, PRINCIPAL)).rejects.toThrow("identity changed");

    const selection = await service.selectRevision(
      {
        schemaVersion: "public-page-capture-api/v1",
        messageType: "select_revision",
        projectId: PROJECT_ID,
        revisionId,
        clientRequestId: randomUUID(),
        idempotencyKey: "selection-0001",
        target,
        expectedPreviousSelectionId: null,
        reason: "manual",
        requiredUseDecisionId: null,
      },
      PRINCIPAL,
    );
    await expect(
      service.selectRevision(
        {
          schemaVersion: "public-page-capture-api/v1",
          messageType: "select_revision",
          projectId: PROJECT_ID,
          revisionId,
          clientRequestId: randomUUID(),
          idempotencyKey: "selection-0002",
          target,
          expectedPreviousSelectionId: null,
          reason: "manual",
          requiredUseDecisionId: null,
        },
        PRINCIPAL,
      ),
    ).rejects.toMatchObject({ code: "selection_conflict" });

    const releaseRequest = {
      schemaVersion: "public-page-capture-api/v1",
      messageType: "release_explicit_pin",
      projectId: PROJECT_ID,
      pinId: pin.effectId,
      clientRequestId: randomUUID(),
      idempotencyKey: "explicit-pin-release-0001",
      reason: "Producer no longer needs the explicit pin.",
    } as const;
    const release = await service.releaseExplicitPin(releaseRequest, PRINCIPAL);
    expect(
      await service.releaseExplicitPin(releaseRequest, PRINCIPAL),
    ).toMatchObject({ effectId: release.effectId, duplicateDelivery: true });
    expect(
      await service.readRasterArtifact(
        PROJECT_ID,
        revisionId,
        target,
        PRINCIPAL,
      ),
    ).toMatchObject({ bytes: rasterBytes });
    expect(
      await db.query(
        `SELECT p.reason,
                EXISTS (
                  SELECT 1 FROM capture_protection_releases r
                   WHERE r.project_id = p.project_id
                     AND r.protection_id = p.protection_id
                ) AS released
           FROM capture_revision_protections p
          WHERE p.project_id = $1 AND p.revision_id = $2
          ORDER BY p.reason`,
        [PROJECT_ID, revisionId],
      ),
    ).toMatchObject({
      rows: [
        { reason: "draft_selection", released: false },
        { reason: "explicit_pin", released: true },
      ],
    });
    expect(selection.effectId).not.toBe(pin.effectId);
  }, 90_000);

  it("requires a target-matched use decision before selecting review output", async () => {
    const { db, service } = await harness();
    const captureId = await createCapture(service);
    await queue(service, captureId, 1);
    const committed = await runAndCommit(service, raster(), ["blocked_web_font"]);
    const revisionId = committed.response.revision.revisionId;
    const target = {
      projectId: PROJECT_ID,
      kind: "preview_build",
      resourceId: "cccccccc-cccc-4ccc-8ccc-ccccccccccc4",
      resourceVersionDigest: `sha256:${"ce".repeat(32)}`,
    } as const;
    const selection = {
      schemaVersion: "public-page-capture-api/v1",
      messageType: "select_revision",
      projectId: PROJECT_ID,
      revisionId,
      clientRequestId: randomUUID(),
      idempotencyKey: "review-selection-0001",
      target,
      expectedPreviousSelectionId: null,
      reason: "manual",
      requiredUseDecisionId: null,
    } as const;

    const occurrence: DraftOccurrenceReference = { projectId: PROJECT_ID, kind: "draft_occurrence",
      resourceId: target.resourceId, resourceVersionDigest: target.resourceVersionDigest, occurrenceId: randomUUID() };
    await expect(previewAuthoringCapture(service, PROJECT_ID, committed.response.revision.jobId, occurrence,
      { ...PRINCIPAL, principalId: randomUUID() })).rejects.toMatchObject({ code: "resource_not_found" });
    await expect(previewAuthoringCapture(service, PROJECT_ID, committed.response.revision.jobId,
      { ...occurrence, projectId: randomUUID() }, PRINCIPAL)).rejects.toMatchObject({ code: "resource_not_found" });
    const preview = await previewAuthoringCapture(service, PROJECT_ID, committed.response.revision.jobId, occurrence, PRINCIPAL);
    expect(preview.identity).toMatchObject({ status: "review_required", warningCodes: ["blocked_web_font"] });
    await expect(readPinnedLocalCapture(service, preview.identity, occurrence, PRINCIPAL)).rejects.toThrow("requires review");
    await expect(readPinnedLocalCapture(service, { ...preview.identity, useDecisionId: randomUUID() },
      occurrence, PRINCIPAL)).rejects.toMatchObject({ code: "revision_requires_review" });
    expect(committed.response.revision.status).toBe("review_required");
    await expect(service.selectRevision(selection, PRINCIPAL)).rejects.toMatchObject({
      code: "revision_requires_review",
    });
    const decisionRequest = {
      schemaVersion: "public-page-capture-api/v1",
      messageType: "record_revision_use_decision",
      projectId: PROJECT_ID,
      revisionId,
      clientRequestId: randomUUID(),
      idempotencyKey: "review-decision-0001",
      context: target,
      decision: "preview_acknowledged",
    } as const;
    const decision = await service.recordRevisionUseDecision(
      decisionRequest,
      PRINCIPAL,
    );
    expect(
      await service.recordRevisionUseDecision(decisionRequest, PRINCIPAL),
    ).toMatchObject({ effectId: decision.effectId, duplicateDelivery: true });
    const freshDecisionRequest = { ...decisionRequest, clientRequestId: randomUUID(),
      idempotencyKey: "review-decision-0002" };
    expect(await service.recordRevisionUseDecision(freshDecisionRequest, PRINCIPAL))
      .toMatchObject({ effectId: decision.effectId, duplicateDelivery: false });
    expect(await service.recordRevisionUseDecision(freshDecisionRequest, PRINCIPAL))
      .toMatchObject({ effectId: decision.effectId, duplicateDelivery: true });
    await expect(service.recordRevisionUseDecision({ ...freshDecisionRequest,
      context: { ...target, resourceId: randomUUID() } }, PRINCIPAL))
      .rejects.toMatchObject({ code: "idempotency_key_reused" });
    const selected = await service.selectRevision(
      { ...selection, requiredUseDecisionId: decision.effectId },
      PRINCIPAL,
    );

    expect(selected.duplicateDelivery).toBe(false);
    expect(
      await db.query(
        `SELECT
           (SELECT count(*)::int FROM capture_revision_use_decisions) AS decisions,
           (SELECT count(*)::int FROM capture_revision_selections) AS selections,
           (SELECT count(*)::int FROM capture_revision_protections
             WHERE reason = 'preview_build') AS protections`,
      ),
    ).toMatchObject({
      rows: [{ decisions: 1, selections: 1, protections: 1 }],
    });
    const input = { commandId: randomUUID(), jobId: committed.response.revision.jobId,
      revisionId, rasterDigest: preview.identity.rasterDigest, expectedPreviousSelectionId: null,
      acknowledgeWarnings: true };
    await expect(stageAuthoringCapture(service, PRINCIPAL, occurrence, { ...input, acknowledgeWarnings: false }))
      .rejects.toMatchObject({ code: "revision_requires_review" });
    expect(await service.getAuthoringSelectionHead(PROJECT_ID, occurrence, PRINCIPAL)).toBeNull();
    const saved = await stageAuthoringCapture(service, PRINCIPAL, occurrence, input);
    expect(saved).toMatchObject({ revisionId, selectionReferenceDigest: occurrence.resourceVersionDigest,
      status: "review_required" });
    expect(saved.useDecisionId).toBeDefined();
    const selectedHead = await service.getAuthoringSelectionHead(PROJECT_ID, occurrence, PRINCIPAL);
    expect(selectedHead).not.toBeNull();
    expect(await stageAuthoringCapture(service, PRINCIPAL, occurrence, input)).toEqual(saved);
    expect(await service.getAuthoringSelectionHead(PROJECT_ID, occurrence, PRINCIPAL)).toBe(selectedHead);
    await expect(stageAuthoringCapture(service, PRINCIPAL, occurrence, { ...input, commandId: randomUUID() }))
      .rejects.toMatchObject({ code: "selection_conflict" });
    expect(await service.getAuthoringSelectionHead(PROJECT_ID, occurrence, PRINCIPAL)).toBe(selectedHead);
    expect(await db.query(`SELECT count(*)::int AS decisions FROM capture_revision_use_decisions`))
      .toMatchObject({ rows: [{ decisions: 2 }] });
    const reloaded = { ...occurrence, resourceVersionDigest: sha256("later saved document") };
    expect(await readPinnedLocalCapture(service, saved, reloaded, PRINCIPAL)).toEqual(preview.bytes);
    await expect(readPinnedLocalCapture(service, saved, { ...reloaded, occurrenceId: randomUUID() }, PRINCIPAL))
      .rejects.toMatchObject({ code: "revision_requires_review" });
  }, 90_000);

  it("publishes terminal evidence without creating a revision", async () => {
    const { db, service } = await harness();
    const captureId = await createCapture(service);
    await queue(service, captureId, 1);
    const claimed = await service.claimLease({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "claim_lease",
      clientRequestId: randomUUID(),
      workerInstallationId: WORKER_ID,
      supportedProfileDigests: [CAPTURE_PROFILE_V1.profileDigest],
    });
    const started = await service.startAttempt({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "start_attempt",
      clientRequestId: randomUUID(),
      lease: proof(claimed.assignment, null),
      cleanProfileId: randomUUID(),
      browserBuild: "chromium-test-1",
      adapterVersion: CAPTURE_PROFILE_V1.adapterVersion,
      securityPolicyVersion: CAPTURE_PROFILE_V1.securityPolicyVersion,
    });
    const lease = proof(claimed.assignment, started.attemptId);
    const grants = await service.requestStagingGrants({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "request_staging_grants",
      clientRequestId: randomUUID(),
      lease,
      purposes: ["raster", "provenance"],
    });
    const staged = await service.stageObject(
      grants.grants[1].rawGrant,
      WORKER_ID,
      terminalBytes(claimed.assignment, started.attemptId, "blocked_destination"),
    );
    const request: Parameters<CaptureService["failAttempt"]>[0] = {
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "fail_attempt",
      clientRequestId: randomUUID(),
      lease,
      terminalCode: "blocked_destination",
      navigationStarted: false,
      retryable: false,
      terminalEvidenceObject: {
        stagingObjectId: staged.stagingObjectId,
        grantId: staged.grantId,
        purpose: "provenance",
        digest: staged.digest,
        byteLength: staged.byteLength,
        mimeType: "application/json",
        encoding: "json",
      },
    };

    const failed = await service.failAttempt(request);
    validateWorkerMessage(failed);
    expect(failed).toMatchObject({
      attemptId: started.attemptId,
      jobId: claimed.assignment.jobId,
      jobState: "failed",
    });
    expect(
      await db.query(
        `SELECT
           (SELECT count(*)::int FROM capture_revisions) AS revisions,
           (SELECT count(*)::int FROM capture_provenance_manifests
             WHERE evidence_type = 'terminal_attempt_evidence') AS terminal_evidence`,
      ),
    ).toMatchObject({ rows: [{ revisions: 0, terminal_evidence: 1 }] });
    const duplicate = await service.failAttempt({
      ...request,
      clientRequestId: randomUUID(),
    });
    expect(duplicate).toMatchObject({
      attemptId: started.attemptId,
      jobState: "failed",
    });
  }, 60_000);
  it("#1028 refuses inconsistent retry evidence without recording a terminal outcome", async () => {
    const { db, service } = await harness();
    const captureId = await createCapture(service);
    await queue(service, captureId, 1);
    const request = await stageTerminalAttempt(service, "connection_timeout", true);
    await expect(service.failAttempt({ ...request, retryable: false }))
      .rejects.toMatchObject({ code: "object_verification_unavailable" });
    expect(await db.query("SELECT count(*)::int AS evidence FROM capture_provenance_manifests"))
      .toMatchObject({ rows: [{ evidence: 0 }] });
    expect(await service.failAttempt(request)).toMatchObject({ jobState: "queued" });
    await failNextAttempt(service, "blocked_destination", false);
    const latest = (await service.getJob(PROJECT_ID, request.lease.jobId, PRINCIPAL)).job;
    expect(latest).toMatchObject({ state: "failed", failureRecovery: "none", outputRevisionId: null });
    await expect(retryPublicPagePicture(service, PROJECT_ID, PRINCIPAL, latest.jobId, 1))
      .rejects.toMatchObject({ code: "job_not_committable" });
  }, 60_000);

  it("#1028 refuses a retryable origin refusal even when its staged evidence agrees", async () => {
    const { db, service } = await harness();
    const captureId = await createCapture(service);
    await queue(service, captureId, 1);
    const request = await stageTerminalAttempt(service, "origin_capture_refused", true);
    await expect(service.failAttempt(request))
      .rejects.toMatchObject({ code: "object_verification_unavailable" });
    expect(await db.query("SELECT count(*)::int AS evidence FROM capture_provenance_manifests"))
      .toMatchObject({ rows: [{ evidence: 0 }] });
  }, 60_000);

  it("#1028 keeps the saved capture after refusal and through timeout retry, preserving frozen bytes", async () => {
    const { db, service } = await harness();
    const captureId = await createCapture(service);
    const originalBytes = raster();
    await queue(service, captureId, 1);
    const original = (await runAndCommit(service, originalBytes)).response.revision;
    const target: DraftOccurrenceReference = {
      projectId: PROJECT_ID, kind: "draft_occurrence",
      resourceId: randomUUID(), resourceVersionDigest: sha256("draft"), occurrenceId: randomUUID(),
    };
    const build = { projectId: PROJECT_ID, kind: "preview_build",
      resourceId: randomUUID(), resourceVersionDigest: sha256("build") } as const;
    const select = async (selectionTarget: typeof target | typeof build) => await service.selectRevision({
      schemaVersion: "public-page-capture-api/v1", messageType: "select_revision",
      projectId: PROJECT_ID, revisionId: original.revisionId, clientRequestId: randomUUID(),
      idempotencyKey: randomUUID(), target: selectionTarget, expectedPreviousSelectionId: null,
      reason: "manual", requiredUseDecisionId: null,
    }, PRINCIPAL);
    const selected = await select(target);
    await select(build);
    const refresh = async () => (await service.requestCaptureJob({
      schemaVersion: "public-page-capture-api/v1", messageType: "request_capture_job",
      projectId: PROJECT_ID, captureId, clientRequestId: randomUUID(),
      idempotencyKey: randomUUID(), expectedCaptureRowVersion: 2,
      trigger: { kind: "now", commandId: randomUUID(), selectionIntent: {
        kind: "conditional", target, expectedPreviousSelectionId: selected.effectId,
      } },
    }, PRINCIPAL)).job;
    const refused = await refresh();
    await failNextAttempt(service, "origin_capture_refused", false);
    const refusalView = await service.getJob(PROJECT_ID, refused.jobId, PRINCIPAL);
    validateApiMessage(refusalView);
    expect(refusalView.job).toMatchObject({ state: "failed", failureRecovery: "supplied_picture", outputRevisionId: null });
    await expect(retryPublicPagePicture(service, PROJECT_ID, PRINCIPAL, refused.jobId, 2))
      .rejects.toMatchObject({ code: "job_not_committable" });
    const refreshing = await refresh();
    for (let index = 0; index <= CAPTURE_PROFILE_V1.limits.retries; index++) {
      const failure = await failNextAttempt(service, "connection_timeout", true);
      expect(failure.response.jobState).toBe(index < CAPTURE_PROFILE_V1.limits.retries ? "queued" : "failed");
      expect((await service.readRasterArtifact(PROJECT_ID, original.revisionId, target, PRINCIPAL)).bytes).toEqual(originalBytes);
    }
    const timeoutView = await service.getJob(PROJECT_ID, refreshing.jobId, PRINCIPAL);
    validateApiMessage(timeoutView);
    expect(timeoutView.job).toMatchObject({ state: "failed", failureRecovery: "retry", outputRevisionId: null });
    const retry = await retryPublicPagePicture(service, PROJECT_ID, PRINCIPAL, refreshing.jobId, 2);
    expect((await retryPublicPagePicture(service, PROJECT_ID, PRINCIPAL, refreshing.jobId, 2)).jobId).toBe(retry.jobId);
    const newBytes = raster(0);
    const winner = await runAndCommit(service, newBytes);
    expect(winner.response.job).toMatchObject({ jobId: retry.jobId, conditionalSelectionResult: "applied" });
    expect(winner.response.revision.revisionNumber).toBe(2);
    expect((await service.readRasterArtifact(PROJECT_ID, winner.response.revision.revisionId, target, PRINCIPAL)).bytes).toEqual(newBytes);
    expect((await service.readRasterArtifact(PROJECT_ID, original.revisionId, build, PRINCIPAL)).bytes).toEqual(originalBytes);
    await service.commitAttempt(winner.request);
    expect((await retryPublicPagePicture(service, PROJECT_ID, PRINCIPAL, refreshing.jobId, 2)).jobId).toBe(retry.jobId);
    expect(await db.query("SELECT count(*)::int AS revisions FROM capture_revisions")).toMatchObject({ rows: [{ revisions: 2 }] });
    // A later explicit refresh carrying the old predecessor may create an
    // observation, but it must not replace the current selection.
    await service.requestCaptureJob({
      schemaVersion: "public-page-capture-api/v1", messageType: "request_capture_job",
      projectId: PROJECT_ID, captureId, clientRequestId: randomUUID(),
      idempotencyKey: randomUUID(), expectedCaptureRowVersion: 3,
      trigger: { kind: "now", commandId: randomUUID(), selectionIntent: {
        kind: "conditional", target, expectedPreviousSelectionId: selected.effectId,
      } },
    }, PRINCIPAL);
    const stale = await runAndCommit(service, raster(42));
    expect(stale.response.job.conditionalSelectionResult).toBe("conflict");
    expect((await service.readRasterArtifact(PROJECT_ID, winner.response.revision.revisionId, target, PRINCIPAL)).bytes).toEqual(newBytes);
    expect((await service.readRasterArtifact(PROJECT_ID, original.revisionId, build, PRINCIPAL)).bytes).toEqual(originalBytes);
    const current = (await service.getCapture(PROJECT_ID, captureId, PRINCIPAL)).capture;
    const changed = await service.createConfigurationVersion({
      schemaVersion: "public-page-capture-api/v1", messageType: "create_configuration_version",
      projectId: PROJECT_ID, captureId, clientRequestId: randomUUID(), idempotencyKey: randomUUID(),
      expectedCaptureRowVersion: current.rowVersion,
      requestedUrl: "https://capture.example.org/story?edition=changed",
      regionIntent: { kind: "full_viewport" }, acquisitionPolicy: { kind: "now" },
      captureProfileId: CAPTURE_PROFILE_V1.profileId, captureProfileVersion: CAPTURE_PROFILE_V1.profileVersion,
    }, PRINCIPAL);
    await expect(retryPublicPagePicture(service, PROJECT_ID, PRINCIPAL, refreshing.jobId, changed.capture.rowVersion))
      .rejects.toMatchObject({ code: "version_conflict" });
  }, 120_000);

});
