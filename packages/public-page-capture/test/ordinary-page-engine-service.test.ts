import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { sha256 } from "../src/crypto.js";
import { readPinnedLocalPdfCapture } from "../src/authoring-capture.js";
import { ORDINARY_PAGE_ENGINE_PROFILE } from "../src/profile.js";
import type { PdfObservationQualification } from "../src/pdf-observation.js";
import type { CaptureService } from "../src/service.js";
import { fakePageCaptureEngine } from "./fixtures/page-capture/engines/fake/index.js";
import { pageCaptureFixtures } from "./fixtures/page-capture/pages.js";
import { pinRevision, PRINCIPAL, PROJECT_ID, watchService, watchWorker } from "./support/watch-service.js";

const url = "https://fixture.example/full-height";
const inspect: PdfObservationQualification["inspect"] = ({ viewport }) => {
  const box = { x: 0, y: 0, width: viewport.width * .75, height: viewport.height * .75 };
  return Promise.resolve({ pageCount: 1, rotation: 0, userUnit: 1, encrypted: false, mediaBox: box, cropBox: box,
    scopeVerified: true, registrationVerified: true, textLayerVerified: true });
};
function create(service: CaptureService) {
  return service.createCapture({
    schemaVersion: "public-page-capture-api/v1", messageType: "create_capture", projectId: PROJECT_ID,
    clientRequestId: randomUUID(), idempotencyKey: randomUUID(), requestedUrl: url,
    regionIntent: { kind: "full_viewport" }, acquisitionPolicy: { kind: "now" },
    captureProfileId: ORDINARY_PAGE_ENGINE_PROFILE.profileId, captureProfileVersion: ORDINARY_PAGE_ENGINE_PROFILE.profileVersion,
  }, PRINCIPAL);
}

describe("ordinary engine leased worker and immutable representation", () => {
  it("keeps default admission off, and reads the opted-in registered pair without an engine", async () => {
    const { db, service, objects } = await watchService({ ordinaryEngine: true, inspect });
    try {
      const { service: disabled } = await watchService({ db, reopened: true, objects });
      await expect(create(disabled)).rejects.toMatchObject({ code: "request_invalid" });
      const { capture } = await create(service);
      await service.requestCaptureJob({
        schemaVersion: "public-page-capture-api/v1", messageType: "request_capture_job", projectId: PROJECT_ID,
        captureId: capture.captureId, clientRequestId: randomUUID(), idempotencyKey: randomUUID(),
        expectedCaptureRowVersion: capture.rowVersion,
        trigger: { kind: "now", commandId: randomUUID(), selectionIntent: { kind: "none" } },
      }, PRINCIPAL);
      const engine = fakePageCaptureEngine();
      const result = await watchWorker(service, {
        request: request => Promise.resolve({
          status: 200, headers: { "content-type": "text/html; charset=utf-8" },
          body: Buffer.from(pageCaptureFixtures["full-height"].html), remoteAddress: request.pinnedAddress,
          tls: { availability: "not_applicable", protocol: null, cipher: null,
            peerCertificateSha256: null, unavailableReason: "Synthetic fixture opened no socket." },
        }),
      }, undefined, undefined, {
        engine: { ...engine, capture: vi.fn(engine.capture.bind(engine)) },
        authorizeScope: () => Promise.resolve(true), inspect,
      }).runOnce();
      if (result.kind !== "committed") throw new Error("Capture failed: " + result.denial.code);
      expect(result.isolation.browserLaunched).toBe(false);
      const { revision } = result.response;
      const reference = await pinRevision(service, revision.revisionId);
      const saved = await disabled.readPageRepresentationManifest(PROJECT_ID, revision.revisionId, reference, PRINCIPAL);
      if (!saved || saved.manifest.outcome !== "pdf") throw new Error("Missing retained fixture PDF: " + JSON.stringify(saved));
      const { manifest, manifestDigest } = saved;
      expect(manifest.viewport.height).toBe(1600);
      expect(manifest.pdf.playerRect).toBeNull();
      const pin = { projectId: PROJECT_ID, captureId: capture.captureId, revisionId: revision.revisionId,
        rasterArtifactId: manifest.raster.artifactId, rasterDigest: manifest.raster.digest, manifestDigest,
        pdfArtifactId: manifest.pdf.artifactId, pdfDigest: manifest.pdf.digest };
      const read = await readPinnedLocalPdfCapture(disabled, { pin, selectionReferenceDigest: reference.resourceVersionDigest }, reference, PRINCIPAL);
      expect(sha256(read.bytes)).toBe(pin.pdfDigest);
    } finally { await db.close(); }
  }, 120_000);
});
