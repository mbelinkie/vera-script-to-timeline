import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { LocalPageCaptureIdentityV2, StandaloneVisualPayloadV2, VisualOnlyBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { pinNewPlacement } from "@vera/contracts/page-revision";
import { buildBaseHistory, ids } from "../../contracts/test/page-revision-scenario.js";
import { documentFor, harness } from "./helpers.js";

const hash = (digit: string) => "sha256:" + digit.repeat(64);

it("round trips exact local capture identity and framing through the saved document service", async () => {
  const { service, owner, db } = await harness();
  try {
    const projectId = randomUUID();
    const document = documentFor(projectId);
    await service.createProject(owner, { projectId, title: document.title, clientRequestId: randomUUID(), document });
    const payloadId = randomUUID();
    const captureId = randomUUID();
    const revisionId = randomUUID();
    const page = {
      schema: "vera.local-page-capture.v1",
      projectId, captureId, revisionId,
      artifactId: randomUUID(), rasterDigest: hash("b"), byteLength: 1000,
      provenanceId: randomUUID(), provenanceDigest: hash("c"),
      profileId: "33333333-3333-4333-8333-333333333333", profileVersion: 2, profileDigest: hash("d"),
      settingsDigest: hash("e"), width: 3840, height: 2160,
      viewportWidth: 1920, viewportHeight: 1080, deviceScaleFactor: 2,
      region: { x: 0, y: 0, width: 3840, height: 2160 },
      committedAt: "2026-12-14T00:00:00.000Z",
      warningCodes: [], status: "ready",
    } satisfies LocalPageCaptureIdentityV2;
    const payload = {
      kind: "visual", payloadId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
      source: { kind: "capture_revision", captureId, revisionId, identity: page },
      pageFraming: { startPercent: 0, endPercent: 75, target: { kind: "auto" } },
    } satisfies StandaloneVisualPayloadV2;
    const edited = { ...document, activeDraft: { ...document.activeDraft, blocks: [{
      type: "visual_only", id: randomUUID(), orderKey: "1", version: 1, payload,
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    }] } } satisfies ScriptDocumentV2;
    // The real explicit selection command arrives in phase 3; this proves
    // the current PUT serialization/storage roundtrip before that guard exists.
    expect(validateScriptDocumentV2(edited)).toEqual({ valid: true, diagnostics: [] });
    const receipt = await service.putDocument(projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: edited,
    });
    expect(receipt.revision).toBe(1);
    expect((await service.getDocument(projectId, owner)).document).toEqual(edited);
    expect((await service.getDocumentRevision(projectId, owner, 0)).document).toEqual(document);
    const foreign = { ...edited, activeDraft: { ...edited.activeDraft, blocks: [{
      ...edited.activeDraft.blocks[0]!, payload: { ...payload, source: { ...payload.source,
        identity: { ...page, projectId: randomUUID() } } },
    }] } };
    await expect(service.putDocument(projectId, owner, { expectedRevision: 1, clientMutationId: randomUUID(), document: foreign }))
      .rejects.toThrow("Invalid typed authoring document");
    expect((await service.getDocument(projectId, owner)).document).toEqual(edited);
  } finally {
    await db.close();
  }
});

it("persists Research identity independently of local capture identity and refuses copied pins", async () => {
  const { service, owner, db } = await harness();
  try {
    const projectId = randomUUID();
    const document = documentFor(projectId);
    await service.createProject(owner, { projectId, title: document.title, clientRequestId: randomUUID(), document });
    const payloadId = randomUUID();
    const history = buildBaseHistory();
    const revision = history.revisions.at(-1)!;
    const payload = {
      kind: "visual", payloadId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
      source: { kind: "research_page_revision", researchProjectId: randomUUID(), sourceId: revision.sourceId,
        pageId: revision.pageId, revision: revision.revision, revisionHash: revision.revisionHash,
        captureId: revision.capture.captureId, rasterDigest: revision.capture.rasterDigest,
        width: revision.capture.width, height: revision.capture.height },
      pagePin: pinNewPlacement(history, { placementId: payloadId }),
      pageFraming: { startPercent: 20, endPercent: 90, target: { kind: "group", groupId: ids.revenue } },
    } satisfies StandaloneVisualPayloadV2;
    const block = { type: "visual_only", id: randomUUID(), orderKey: "1", version: 1, payload,
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } } satisfies VisualOnlyBlockV2;
    const legacy = { ...block, id: randomUUID(), orderKey: "2", payload: {
      kind: "visual", payloadId: randomUUID(), pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
      source: { kind: "capture_revision", captureId: randomUUID(), revisionId: randomUUID() },
    } } satisfies VisualOnlyBlockV2;
    const edited = { ...document, activeDraft: { ...document.activeDraft, blocks: [block, legacy] } };
    expect(validateScriptDocumentV2(edited)).toEqual({ valid: true, diagnostics: [] });
    await service.putDocument(projectId, owner, { expectedRevision: 0, clientMutationId: randomUUID(), document: edited });
    expect((await service.getDocument(projectId, owner)).document).toEqual(edited);
    const copied = { ...edited, activeDraft: { ...edited.activeDraft, blocks: [
      { ...block, payload: { ...payload, payloadId: randomUUID() } }, legacy,
    ] } };
    await expect(service.putDocument(projectId, owner, { expectedRevision: 1, clientMutationId: randomUUID(), document: copied }))
      .rejects.toThrow("Invalid typed authoring document");
    expect((await service.getDocument(projectId, owner)).document).toEqual(edited);
  } finally {
    await db.close();
  }
});
