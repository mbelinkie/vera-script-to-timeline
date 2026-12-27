import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AuthorizationDecisionRef, PrincipalRef } from "@vera/contracts";
import type { CompilerDependenciesV2, ScriptDocumentV2, StandaloneVisualPayloadV2 } from "@vera/contracts/v2";
import { validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PNG } from "pngjs";

/* eslint-disable @typescript-eslint/require-await -- Async fakes match the service's asynchronous authorization ports. */

import { inspectPublicUrl } from "../src/policy.js";
import { bindVerifiedOrdinaryPdfOccurrence, bindVerifiedPageOccurrence, preparePublicWebpageVisuals, ProjectWebpageStillStore, type WebpagePrepMediaOptions } from "../src/prep-media.js";
import { PAGE_CAPTURE_HANDOFF_FILE, writePageCaptureHandoff } from "../src/build-handoff.js";
import { intakeSuppliedPicture, ProjectSuppliedPictureStore } from "../src/supplied-picture.js";
import { CAPTURE_PROFILE_V2 } from "../src/profile.js";
import { PdfSequenceBuildBudget } from "../src/pdf-spotlight-sequence.js";
import type { PdfCropSandbox } from "../src/pdf-crop-sandbox.js";
import type { OrdinaryPdfSpotlightPlan } from "../src/ordinary-pdf-spotlight.js";

const PROJECT = "00000000-0000-4000-8000-000000000002";
const CAPTURE = "22222222-2222-4222-8222-222222222222";
const REVISION = "33333333-3333-4333-8333-333333333334";
const ARTIFACT = "44444444-4444-4444-8444-444444444444";
const PAGE_URL = "https://www.example.org/articles/vera?edition=1";
const ACTOR: PrincipalRef = { principalKind: "user", principalId: "55555555-5555-4555-8555-555555555555" };
const raster = PNG.sync.write(new PNG({ width: 2, height: 2 }));
const hash = (value: string | Buffer): string => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const directories: string[] = [];

async function root(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), "vera-394-"));
  directories.push(value);
  return value;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

async function authored(url = PAGE_URL): Promise<ScriptDocumentV2> {
  const source = JSON.parse(await readFile(new URL("../../../tests/data/authoring_v2/issue_173/compiler/visual-only-capture-still-25fps-default.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
  const block = source.document.activeDraft.blocks[0];
  if (!block || block.type !== "visual_only") throw new Error("expected visual-only fixture");
  block.payload.source = { kind: "url", url };
  block.visualOnlyTiming.durationOverrideMs = 6250;
  expect(validateScriptDocumentV2(source.document).valid).toBe(true);
  return source.document;
}

class FakeCaptureService {
  jobState: "queued" | "committed_ready" | "committed_review_required" | "failed" = "committed_ready";
  failureRecovery: "supplied_picture" | "retry" | "none" | undefined;
  readAllowed = true;
  revisionStatus: "ready" | "review_required" = "ready";
  revisionProjectId = PROJECT;
  profileVersion: number = CAPTURE_PROFILE_V2.profileVersion;
  rasterBytes = raster;
  artifactDigest = hash(raster);
  readonly selected = new Set<string>();
  readonly create = vi.fn(async (request: { requestedUrl: string; projectId: string; idempotencyKey: string }) => {
    expect(request.projectId).toBe(PROJECT);
    expect(request.requestedUrl).toBe(inspectPublicUrl(PAGE_URL).canonicalUrl);
    return { capture: { captureId: CAPTURE } };
  });
  readonly capture = vi.fn(async () => ({ capture: {
    captureId: CAPTURE, projectId: PROJECT, lifecycle: "active", rowVersion: 1,
    configuration: { requestedUrl: { canonicalDigest: hash(inspectPublicUrl(PAGE_URL).canonicalUrl) },
      captureProfileId: CAPTURE_PROFILE_V2.profileId, captureProfileVersion: this.profileVersion },
  } }));
  readonly job = vi.fn(async () => ({ job: {
    captureId: CAPTURE, state: this.jobState, failureRecovery: this.failureRecovery, outputRevisionId: this.jobState.startsWith("committed") ? REVISION : null,
  } }));
  readonly revision = vi.fn(async () => ({ revision: {
    projectId: this.revisionProjectId, captureId: CAPTURE, revisionId: REVISION, status: this.revisionStatus,
    artifact: { projectId: PROJECT, artifactId: ARTIFACT, kind: "capture_raster", mimeType: "image/png",
      accessClass: "project_visual", width: 2, height: 2, digest: this.artifactDigest, byteLength: raster.byteLength },
  } }));
  readonly select = vi.fn(async (request: { target: { occurrenceId: string; resourceVersionDigest: string }; revisionId: string }) => {
    if (request.revisionId !== REVISION || this.revisionStatus !== "ready") throw new Error("not selectable");
    this.selected.add(`${request.target.occurrenceId}:${request.target.resourceVersionDigest}`);
    return { effectId: "selected", duplicateDelivery: false, recordedAt: "2026-11-16T00:00:00Z" };
  });
  readonly readRaster = vi.fn(async (_projectId: string, _revisionId: string, reference: { projectId: string; occurrenceId: string; resourceVersionDigest: string }) => {
    if (!this.readAllowed) throw new Error("authorization denied");
    expect(reference.projectId).toBe(PROJECT);
    expect(this.selected.has(`${reference.occurrenceId}:${reference.resourceVersionDigest}`)).toBe(true);
    return { bytes: this.rasterBytes, descriptor: {
      artifactId: ARTIFACT, digest: this.artifactDigest, byteLength: raster.byteLength,
    } };
  });

  get port(): WebpagePrepMediaOptions["service"] {
    return { createCapture: this.create, getCapture: this.capture, requestCaptureJob: this.job,
      getRevision: this.revision, selectRevision: this.select,
      readRasterArtifact: this.readRaster } as unknown as WebpagePrepMediaOptions["service"];
  }
}

function options(projectRoot: string, service: FakeCaptureService, document: ScriptDocumentV2): WebpagePrepMediaOptions {
  const block = document.activeDraft.blocks[0];
  if (!block || block.type !== "visual_only") throw new Error("expected visual-only fixture");
  return { projectId: PROJECT, projectRoot, principal: ACTOR, service: service.port,
    reference: { kind: "draft_occurrence", projectId: PROJECT, resourceId: document.id,
      resourceVersionDigest: document.liveContentHash, occurrenceId: block.payload.payloadId } };
}

describe("#394 public webpage capture for Prep Media", () => {
  it("projects an authorized, verified still with the original row length and preserves the authored URL", async () => {
    const document = await authored();
    const service = new FakeCaptureService();
    const result = await preparePublicWebpageVisuals(document, options(await root(), service, document));
    expect(result.captures).toHaveLength(1);
    expect(result.captures[0]).toMatchObject({ status: "ready", captureId: CAPTURE, revisionId: REVISION, artifactDigest: hash(raster) });
    expect(await readFile(result.captures[0]!.rasterPath!)).toEqual(raster);
    expect(result.document.activeDraft.blocks[0]).toMatchObject({
      type: "visual_only", visualOnlyTiming: { durationOverrideMs: 6250 },
      payload: { pictureKind: "capture", source: { kind: "capture_revision", captureId: CAPTURE, revisionId: REVISION } },
    });
    expect(document.activeDraft.blocks[0]).toMatchObject({ payload: { source: { kind: "url", url: PAGE_URL } } });
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
    expect(service.create).toHaveBeenCalledTimes(1);
    expect(service.job).toHaveBeenCalledTimes(1);
    expect(service.readRaster).toHaveBeenCalledTimes(1);
    expect(service.select).toHaveBeenCalledTimes(1);
  });

  it("rebuilds from a disk-stored pinned revision without a new capture/job, and reauthorizes use", async () => {
    const document = await authored();
    const service = new FakeCaptureService();
    const projectRoot = await root();
    const first = await preparePublicWebpageVisuals(document, options(projectRoot, service, document));
    // The receipt format predates profile v2. Old project pins remain readable.
    service.profileVersion = 1;
    const second = await preparePublicWebpageVisuals(document, options(projectRoot, service, document));
    expect(second.captures[0]).toMatchObject({ status: "reused", revisionId: REVISION,
      rasterPath: first.captures[0]!.rasterPath });
    expect(service.create).toHaveBeenCalledTimes(1);
    expect(service.job).toHaveBeenCalledTimes(1);
    expect(service.revision).toHaveBeenCalledTimes(2);
    expect(service.readRaster).toHaveBeenCalledTimes(2);
    expect(service.select).toHaveBeenCalledTimes(2);
    service.readAllowed = false;
    await expect(preparePublicWebpageVisuals(document, options(projectRoot, service, document)))
      .rejects.toThrow("authorization denied");
  });

  it("selects a shared cached capture separately for each authored occurrence", async () => {
    const document = await authored();
    const first = document.activeDraft.blocks[0];
    if (!first || first.type !== "visual_only") throw new Error("expected visual-only fixture");
    const second = structuredClone(first);
    second.id = "66666666-6666-4666-8666-666666666666";
    second.payload.payloadId = "77777777-7777-4777-8777-777777777777";
    second.orderKey = "b0";
    document.activeDraft.blocks.push(second);
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const service = new FakeCaptureService();
    const output = await preparePublicWebpageVisuals(document, options(await root(), service, document));
    expect(output.captures.map((row) => row.status)).toEqual(["ready", "reused"]);
    expect(service.create).toHaveBeenCalledTimes(1);
    expect(service.job).toHaveBeenCalledTimes(1);
    expect(service.select).toHaveBeenCalledTimes(2);
    expect(service.readRaster).toHaveBeenCalledTimes(2);
    expect(service.selected.size).toBe(2);
    expect(output.document.activeDraft.blocks[1]).toMatchObject({
      visualOnlyTiming: { durationOverrideMs: 6250 },
      payload: { source: { kind: "capture_revision", captureId: CAPTURE, revisionId: REVISION } },
    });
  });

  it("reports capture failures by redacted page name and builds a visible placeholder without changing timing", async () => {
    const document = await authored();
    const service = new FakeCaptureService();
    service.jobState = "failed";
    const result = await preparePublicWebpageVisuals(document, options(await root(), service, document));
    expect(result.captures[0]).toMatchObject({ status: "failed", label: "https://www.example.org/articles/vera?edition=%5BREDACTED%5D",
      reason: "Webpage capture failed", rasterPath: null });
    expect(result.document.activeDraft.blocks[0]).toMatchObject({
      visualOnlyTiming: { durationOverrideMs: 6250 },
      payload: { pictureKind: "intentional_placeholder", source: { kind: "intentional_placeholder" } },
    });
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
  });

  it.each(["supplied_picture", "retry"] as const)("#1028 surfaces %s without changing the authored source", async (recovery) => {
    const document = await authored();
    const service = new FakeCaptureService();
    service.jobState = "failed";
    service.failureRecovery = recovery;
    const result = await preparePublicWebpageVisuals(document, options(await root(), service, document));
    expect(result.captures[0]).toMatchObject({ status: "failed", failureRecovery: recovery, revisionId: null });
    expect(document.activeDraft.blocks[0]).toMatchObject({ payload: { source: { kind: "url", url: PAGE_URL } } });
    expect(service.select).not.toHaveBeenCalled();
  });

  it.each(["queued", "committed_review_required"] as const)("does not treat %s as a verified capture", async (status) => {
    const document = await authored();
    const service = new FakeCaptureService();
    service.jobState = status;
    const result = await preparePublicWebpageVisuals(document, options(await root(), service, document));
    expect(result.captures[0]?.status).toBe(status === "queued" ? "pending" : "review_required");
    expect(result.captures[0]?.rasterPath).toBeNull();
    expect(result.document.activeDraft.blocks[0]).toMatchObject({ payload: { pictureKind: "intentional_placeholder" } });
  });

  it("refuses forbidden URLs before contacting the capture service, without exposing credential text", async () => {
    const document = await authored("http://localhost/admin?token=veryprivate");
    const service = new FakeCaptureService();
    const result = await preparePublicWebpageVisuals(document, options(await root(), service, document));
    expect(result.captures[0]).toMatchObject({ status: "failed", label: "Blocked webpage" });
    expect(JSON.stringify(result)).not.toContain("veryprivate");
    expect(service.create).not.toHaveBeenCalled();
    expect(service.job).not.toHaveBeenCalled();
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
  });

  it("refuses wrong-project references, inconsistent revisions, and mismatched raster bytes", async () => {
    const document = await authored();
    const projectRoot = await root();
    const service = new FakeCaptureService();
    await expect(preparePublicWebpageVisuals(document, { ...options(projectRoot, service, document), projectId: "other" }))
      .rejects.toThrow("frozen project");
    service.revisionProjectId = "different";
    await expect(preparePublicWebpageVisuals(document, options(projectRoot, service, document)))
      .rejects.toThrow("provenance mismatch");
    service.revisionProjectId = PROJECT;
    service.rasterBytes = Buffer.from("forged image");
    await expect(preparePublicWebpageVisuals(document, options(projectRoot, service, document)))
      .rejects.toThrow("raster does not match");
  });

  it("refuses a reference to a different frozen document version before contacting the service", async () => {
    const document = await authored();
    const service = new FakeCaptureService();
    const valid = options(await root(), service, document);
    await expect(preparePublicWebpageVisuals(document, {
      ...valid,
      reference: { ...valid.reference, resourceVersionDigest: hash("stale content") },
    })).rejects.toThrow("frozen project");
    expect(service.create).not.toHaveBeenCalled();
  });

  it("detects tampering with cached bytes and never silently recaptures", async () => {
    const document = await authored();
    const projectRoot = await root();
    const service = new FakeCaptureService();
    const result = await preparePublicWebpageVisuals(document, options(projectRoot, service, document));
    // Mutate bytes without changing length so this specifically protects
    // the digest check, not merely the file-size check.
    await writeFile(result.captures[0]!.rasterPath!, Buffer.alloc(raster.byteLength, 0x41));
    await expect(preparePublicWebpageVisuals(document, options(projectRoot, service, document)))
      .rejects.toThrow("immutable byte verification");
    expect(service.job).toHaveBeenCalledTimes(1);
  });

  it("does not reuse a different project's receipt", async () => {
    const projectRoot = await root();
    const store = new ProjectWebpageStillStore(projectRoot);
    const document = await authored();
    const service = new FakeCaptureService();
    await preparePublicWebpageVisuals(document, options(projectRoot, service, document));
    await expect(store.read("another-project", hash(inspectPublicUrl(PAGE_URL).canonicalUrl)))
      .rejects.toThrow("invalid webpage still receipt");
  });
});

it("prepares a pinned extension passage after recapture without requesting a public job", async () => {
  const projectRoot = await root();
  const document = await authored();
  const block = document.activeDraft.blocks[0];
  if (block?.type !== "visual_only") throw new Error("expected visual fixture");
  const service = new FakeCaptureService();
  const prep = options(projectRoot, service, document);
  const store = new ProjectSuppliedPictureStore(projectRoot);
  const authorization = { authorize: async (projectId: string, principal: PrincipalRef, action: string): Promise<AuthorizationDecisionRef> => ({
    projectId, principal, action, role: "editor", decisionId: "55555555-5555-4555-8555-555555555556",
    membershipVersion: 1, decidedAt: "2026-11-18T12:00:00Z", recheckMode: "every_request",
  }) };
  const references = { validate: vi.fn(async () => undefined), validatePicturePin: vi.fn(async () => undefined) };
  const upload = { projectId: PROJECT, principal: ACTOR, store, authorization, references,
    reference: { ...prep.reference, resourceVersionDigest: hash("before placement") },
    pictureKind: "passage" as const, bytes: raster, highlightRects: [{ x: 0, y: 1, width: 2, height: 1 }] };
  const first = await intakeSuppliedPicture(upload);
  const { captureId, revisionId } = first.metadata;
  const recapture = await intakeSuppliedPicture({ ...upload, captureId });
  expect(recapture.metadata.revisionId).not.toBe(revisionId);
  block.payload.source = { kind: "capture_revision", captureId, revisionId };
  const result = await preparePublicWebpageVisuals(document, { ...prep,
    suppliedPictures: { store, authorization, references, captureIds: new Set([captureId]) } });
  expect(result.captures).toHaveLength(1);
  expect(result.captures[0]).toMatchObject({ status: "reused", captureId, revisionId,
    highlightRects: upload.highlightRects, artifactDigest: hash(raster) });
  expect(await readFile(result.captures[0]!.rasterPath!)).toEqual(raster);
  expect(service.job).not.toHaveBeenCalled();
  expect(references.validatePicturePin).toHaveBeenCalledWith(PROJECT, prep.reference, { captureId, revisionId });
});

it("keeps same-byte Research observations in separate verified cache paths and rejects tampering", async () => {
  const { publishPinnedPageStill } = await import("../src/prep-media.js");
  const { readPinnedResearchPage } = await import("../src/authoring-capture.js");
  const { createPage } = await import("@vera/contracts/page-revision");
  const { pageSource } = await import("@vera/contracts/research-clip-client");
  const pageId = ARTIFACT;
  const sourceId = REVISION;
  const page = (captureId: string, bytes: Buffer) => createPage({
    pageId, sourceId, capture: { captureId, rasterDigest: hash(bytes), width: 2, height: 2 },
    savedAt: "2026-12-01T00:00:00.000Z",
  }).revisions[0]!;
  const a = page(CAPTURE, raster);
  const b = page(ACTOR.principalId, raster);
  const one = pageSource(PROJECT, a), two = pageSource(PROJECT, b);
  const projectRoot = await root();
  const first = await publishPinnedPageStill(projectRoot, PROJECT, one, raster);
  const second = await publishPinnedPageStill(projectRoot, PROJECT, two, raster);
  expect(first.path).not.toBe(second.path);
  expect(first.path.startsWith(join(projectRoot, "Media", "Pinned Page Captures") + "/")).toBe(true);
  expect(await publishPinnedPageStill(projectRoot, PROJECT, one, raster)).toEqual({ path: first.path, reused: true });
  expect(await readPinnedResearchPage({ exactPageRaster: async () => ({ revision: a, bytes: raster }) }, one)).toEqual({ revision: a, bytes: raster });
  await expect(readPinnedResearchPage({ exactPageRaster: async () => ({ revision: b, bytes: raster }) }, one)).rejects.toThrow("identity changed");
  const changedImage = new PNG({ width: 2, height: 2 });
  changedImage.data.fill(255);
  const changedBytes = PNG.sync.write(changedImage);
  await expect(readPinnedResearchPage({ exactPageRaster: async () => ({ revision: a, bytes: changedBytes }) }, one)).rejects.toThrow("raster changed");
  const smaller = PNG.sync.write(new PNG({ width: 1, height: 1 }));
  const wrongDimensions = page(CAPTURE, smaller);
  await expect(readPinnedResearchPage({ exactPageRaster: async () => ({ revision: wrongDimensions, bytes: smaller }) },
    pageSource(PROJECT, wrongDimensions))).rejects.toMatchObject({ code: "dimension_mismatch" });
  const truncated = raster.subarray(0, raster.length - 1);
  const bad = page(CAPTURE, truncated);
  await expect(readPinnedResearchPage({ exactPageRaster: async () => ({ revision: bad, bytes: truncated }) },
    pageSource(PROJECT, bad))).rejects.toThrow("strict verification");
  await writeFile(first.path, Buffer.alloc(raster.length));
  await expect(publishPinnedPageStill(projectRoot, PROJECT, one, raster)).rejects.toThrow("immutable byte verification");
  expect(await readFile(second.path)).toEqual(raster);
});

it("hands Prep Media the verified page version and highlight look behind saved word cues (#169)", async () => {
  const { applyPageEdit, createPage, pageHead, pinNewPlacement } = await import("@vera/contracts/page-revision");
  const { pageSource } = await import("@vera/contracts/research-clip-client");
  const document = await authored();
  const payload = (document.activeDraft.blocks[0] as { payload: StandaloneVisualPayloadV2 }).payload;
  const group = ACTOR.principalId;
  const edited = applyPageEdit(...(() => { const base = createPage({ pageId: ARTIFACT, sourceId: REVISION, capture: {
    captureId: CAPTURE, rasterDigest: hash(raster), width: 2, height: 2 }, savedAt: "2026-12-01T00:00:00.000Z" });
    return [base, pageHead(base)] as const; })(), { kind: "add_group", groupId: group, name: "Sales",
    region: { id: PROJECT, kind: "box", shape: "box", box: { x: 0, y: 0, width: 1, height: 1 } } }, "2026-12-01T00:01:00.000Z");
  if (!edited.ok) throw new Error("fixture");
  const { history, revision } = edited;
  payload.source = pageSource(PROJECT, revision);
  payload.pageFraming = { startPercent: 0, endPercent: 100, target: { kind: "auto" } };
  payload.pagePin = pinNewPlacement(history, { placementId: payload.payloadId, cuedGroupIds: [group] });
  payload.pageCues = [{ id: CAPTURE, anchor: { blockId: PROJECT, tokenId: REVISION, affinity: "before", quotedWord: "sales",
    anchorVersion: 1 }, changes: [{ groupId: group, direction: "on" }] }];
  const directory = await root();
  const opts = { ...options(directory, new FakeCaptureService(), document),
    researchPages: { exactPageRaster: async () => ({ revision, bytes: raster }) } };
  // The project's look is never guessed, and a refusal leaves no handoff behind.
  await expect(writePageCaptureHandoff(document, opts, directory)).rejects.toThrow("highlight settings");
  await expect(readFile(join(directory, "page-captures.json"))).rejects.toThrow();
  const highlightAppearance = { dimPercent: 40, featherPageUnits: 3 };
  await writePageCaptureHandoff(document, { ...opts, highlightAppearance }, directory);
  const { captures } = JSON.parse(await readFile(join(directory, "page-captures.json"), "utf8")) as { captures: { spotlight?: unknown }[] };
  expect(captures[0]!.spotlight).toEqual({ revision, appearance: highlightAppearance });
});

it("prepares a saved Research Page through the actual occurrence path without acquisition or latest fallback", async () => {
  const { createPage, pinNewPlacement } = await import("@vera/contracts/page-revision");
  const { pageSource } = await import("@vera/contracts/research-clip-client");
  const document = await authored();
  const block = document.activeDraft.blocks[0];
  if (!block || block.type !== "visual_only") throw new Error("fixture");
  const history = createPage({ pageId: ARTIFACT, sourceId: REVISION, capture: {
    captureId: CAPTURE, rasterDigest: hash(raster), width: 2, height: 2 }, savedAt: "2026-12-01T00:00:00.000Z" });
  const revision = history.revisions[0]!;
  const source = pageSource(PROJECT, revision);
  block.payload.source = source;
  block.payload.pagePin = pinNewPlacement(history, { placementId: block.payload.payloadId });
  block.payload.pageFraming = { startPercent: 0, endPercent: 100, target: { kind: "auto" } };
  const service = new FakeCaptureService();
  const exactPageRaster = vi.fn(async () => ({ revision, bytes: raster }));
  const opts = { ...options(await root(), service, document), researchPages: { exactPageRaster } };
  const first = await preparePublicWebpageVisuals(document, opts);
  expect(first.captures[0]).toMatchObject({ status: "ready", selectedPage: source, artifactDigest: hash(raster) });
  expect(first.document).toEqual(document);
  const fixture = JSON.parse(await readFile(new URL("../../../tests/data/authoring_v2/issue_173/compiler/visual-only-capture-still-25fps-default.input.golden.json", import.meta.url), "utf8")) as { dependencies: CompilerDependenciesV2 };
  const descriptor = fixture.dependencies.occurrenceResolutions[0]!;
  descriptor.sourceSnapshot.contentHash = hash(raster);
  const bound = await bindVerifiedPageOccurrence(first.captures[0]!, descriptor);
  expect(bound).toEqual({ ...descriptor, selectedPage: source });
  await expect(bindVerifiedPageOccurrence(first.captures[0]!, { ...descriptor, payloadId: ACTOR.principalId })).rejects.toThrow("identity mismatch");
  await expect(bindVerifiedPageOccurrence(first.captures[0]!, { ...descriptor, selectedPage: { ...source, revision: 2 } })).rejects.toThrow("identity mismatch");
  await writeFile(first.captures[0]!.rasterPath!, Buffer.alloc(raster.length));
  await expect(bindVerifiedPageOccurrence(first.captures[0]!, descriptor)).rejects.toThrow("raster changed");
  await writeFile(first.captures[0]!.rasterPath!, raster);

  expect((await preparePublicWebpageVisuals(document, opts)).captures[0]).toMatchObject({ status: "reused" });
  expect(exactPageRaster).toHaveBeenCalledTimes(2);
  expect(service.create).not.toHaveBeenCalled();
  expect(service.job).not.toHaveBeenCalled();
  exactPageRaster.mockRejectedValueOnce(new Error("403"));
  await expect(preparePublicWebpageVisuals(document, opts)).rejects.toThrow("403");
  block.payload.pagePin = { ...block.payload.pagePin, placementId: ACTOR.principalId };
  await expect(preparePublicWebpageVisuals(document, opts)).rejects.toThrow("this placement");
});

describe("#319 page capture handoff for Prep Media", () => {
  const readHandoff = async (inputs: string) =>
    JSON.parse(await readFile(join(inputs, PAGE_CAPTURE_HANDOFF_FILE), "utf8")) as { captures: Record<string, unknown>[] };

  it("records the verified capture beside the saved source and script identity", async () => {
    const document = await authored();
    const inputs = await root();
    const service = new FakeCaptureService();
    const [capture] = await writePageCaptureHandoff(document, options(await root(), service, document), inputs);
    const block = document.activeDraft.blocks[0]!;
    if (block.type !== "visual_only") throw new Error("fixture");
    expect(await readHandoff(inputs)).toEqual({
      schemaVersion: "page-capture-handoff/v1", projectId: PROJECT, documentId: document.id,
      contentHash: document.liveContentHash,
      captures: [{ payloadId: block.payload.payloadId, label: capture!.label, status: "ready", reason: null,
        captureId: CAPTURE, revisionId: REVISION, rasterPath: capture!.rasterPath, rasterDigest: hash(raster),
        // The same literal is checked against Prep Media's hash in tests/test_issue319_page_delivery.py.
        authoredSourceDigest: "sha256:4c27542a2b2582289ad58d45823603d5ea10198c5a85b8cf90be58ee6c315b91" }],
    });
  });

  it("includes page addresses among a row's additional visuals", async () => {
    const document = await authored();
    const block = document.activeDraft.blocks[0]!;
    if (block.type !== "visual_only") throw new Error("fixture");
    const extra = "77777777-7777-4777-8777-777777777778";
    block.additionalVisuals = [{ payload: { ...structuredClone(block.payload), payloadId: extra },
      visualOnlyTiming: structuredClone(block.visualOnlyTiming) }];
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const inputs = await root();
    await writePageCaptureHandoff(document, options(await root(), new FakeCaptureService(), document), inputs);
    expect((await readHandoff(inputs)).captures.map(capture => capture.payloadId)).toEqual([block.payload.payloadId, extra]);
  });

  it("skips a row that was recut in Resolve, as the compiler does", async () => {
    const document = await authored();
    Object.assign(document.activeDraft.blocks[0]!, { resolveCut: { clips: [] } });
    const inputs = await root();
    const service = new FakeCaptureService();
    await writePageCaptureHandoff(document, options(await root(), service, document), inputs);
    expect((await readHandoff(inputs)).captures).toEqual([]);
    expect(service.create).not.toHaveBeenCalled();
  });

  it("withdraws the earlier handoff when access is revoked", async () => {
    const document = await authored();
    const inputs = await root();
    const service = new FakeCaptureService();
    const prep = options(await root(), service, document);
    await writePageCaptureHandoff(document, prep, inputs);
    service.readAllowed = false;
    await expect(writePageCaptureHandoff(document, prep, inputs)).rejects.toThrow("authorization denied");
    expect(await readdir(inputs)).toEqual([]);
  });
});

/** Synthetic original, not a live provider or a real user's PDF. Each page
 * has different dimensions so a wrong-page transfer cannot pass geometry. */
function researchPdfFixture() {
  const objects = ["<</Type /Catalog /Pages 2 0 R>>", "<</Type /Pages /Count 2 /Kids [3 0 R 4 0 R]>>",
    "<</Type /Page /Parent 2 0 R /MediaBox [0 0 6 6]>>", "<</Type /Page /Parent 2 0 R /MediaBox [0 0 1.5 1.5]>>"];
  let file = "%PDF-1.6\n";
  const offsets = objects.map((body, n) => { const at = file.length; file += `${n + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const start = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  return Buffer.from(`${file}trailer\n<</Size ${objects.length + 1} /Root 1 0 R>>\nstartxref\n${start}\n%%EOF\n`);
}

async function researchPdfPreparation() {
  const { createPage, pinNewPlacement } = await import("@vera/contracts/page-revision");
  const { createResearchClient, pageSource } = await import("@vera/contracts/research-clip-client");
  const { researchPdfPageManifestDigest, RESEARCH_PDF_PAGE_MANIFEST_SCHEMA } = await import("@vera/contracts/pdf-page-representation");
  const document = await authored();
  const block = document.activeDraft.blocks[0];
  if (!block || block.type !== "visual_only") throw new Error("fixture");
  const history = createPage({ pageId: ARTIFACT, sourceId: REVISION, capture: {
    captureId: CAPTURE, rasterDigest: hash(raster), width: 2, height: 2 }, savedAt: "2026-12-01T00:00:00.000Z" });
  const revision = history.revisions[0]!, source = pageSource(ACTOR.principalId, revision);
  block.payload.source = source;
  block.payload.pagePin = pinNewPlacement(history, { placementId: block.payload.payloadId });
  block.payload.pageFraming = { startPercent: 0, endPercent: 100, target: { kind: "auto" } };
  const pdf = researchPdfFixture();
  const manifest = { schema: RESEARCH_PDF_PAGE_MANIFEST_SCHEMA, source,
    raster: { artifactId: ARTIFACT, digest: hash(raster), byteLength: raster.length, width: 2, height: 2 },
    profile: { id: CAPTURE, version: 1, digest: hash("profile") },
    logicalRegion: { x: 0, y: 0, width: 2, height: 2 }, viewport: { width: 2, height: 2 },
    scrollOrigin: { x: 0, y: 0 }, deviceScaleFactor: 1,
    pdf: { version: 1 as const, mimeType: "application/pdf" as const, artifactId: REVISION,
      digest: hash(pdf), byteLength: pdf.length, pageIndex: 2, rotation: 0 as const, userUnit: 1 as const,
      pageBox: { x: 0, y: 0, width: 1.5, height: 1.5 }, playerRect: null,
      logicalToRaster: { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0 },
      logicalToPdf: { scaleX: 0.75, scaleY: 0.75, translateX: 0, translateY: 0 } },
  };
  const pin = { source, manifestDigest: researchPdfPageManifestDigest(manifest), rasterArtifactId: ARTIFACT,
    pdfArtifactId: REVISION, pdfDigest: hash(pdf), pageIndex: 2 };
  const base = `/api/projects/${source.researchProjectId}/pages/${source.pageId}/revisions/${source.revision}`;
  const state = { manifest: structuredClone(manifest), pdf: Buffer.from(pdf), denied: false, raster: Buffer.from(raster) };
  const request = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    expect(init?.redirect).toBe("manual");
    expect(url.searchParams.get("revisionHash")).toBe(source.revisionHash);
    if (state.denied) return new Response(null, { status: 403 });
    if (url.pathname === base) return Response.json(revision);
    if (url.pathname === base + "/raster") return new Response(new Uint8Array(state.raster), { headers: { "content-type": "image/png" } });
    expect(url.searchParams.get("manifestDigest")).toBe(pin.manifestDigest);
    if (url.pathname === base + "/pdf-representation") return Response.json(state.manifest);
    if (url.pathname === base + "/pdf-representation/artifacts/" + pin.pdfArtifactId)
      return new Response(new Uint8Array(state.pdf), { headers: { "content-type": "application/pdf" } });
    throw new Error("Unexpected synthetic bridge route");
  });
  const service = new FakeCaptureService();
  const projectRoot = await root();
  const prep = options(projectRoot, service, document);
  const authorize = vi.fn(async (principal: PrincipalRef, reference: WebpagePrepMediaOptions["reference"],
    selected: typeof pin, mode: "online" | "offline") => {
    expect(principal).toEqual(ACTOR);
    expect(reference).toEqual({ ...prep.reference, occurrenceId: block.payload.payloadId });
    expect(selected).toEqual(pin);
    expect(mode).toMatch(/^(online|offline)$/u);
  });
  // Independent synthetic geometry oracle. This is deliberately only a fixture
  // for the isolated-inspector port, never a parser for arbitrary PDFs.
  const inspect = vi.fn(async (bytes: Buffer, pageIndex: number) => {
    expect(bytes).toEqual(pdf);
    const width = pageIndex === 1 ? 6 : 1.5;
    const box = { x: 0, y: 0, width, height: width };
    return { pageIndex, pageCount: 2, encrypted: false, rotation: 0, userUnit: 1, mediaBox: box, cropBox: box };
  });
  const opts: WebpagePrepMediaOptions = { ...prep, researchPages: createResearchClient({ bearer: "synthetic", request }),
    researchPdf: { pins: new Map([[block.payload.payloadId, pin]]), mode: "online", authorize, inspect } };
  const retained = async () => readdir(join(projectRoot, "Media", "Pinned Research PDF Pages")).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return { document, block, source, pdf, pin, manifest, state, opts, request, service, authorize, inspect, retained, base };
}

describe("exact Research PDF attachment through Prep Media", () => {
  it("keeps raster-only placements unchanged, gates new PDF selection and replays the exact Research PDF delivery offline", async () => {
    const h = await researchPdfPreparation();
    const { researchPdf, ...rasterOnly } = h.opts;
    const original = await preparePublicWebpageVisuals(h.document, rasterOnly);
    expect(original.document).toEqual(h.document);
    expect(original.captures[0]?.ordinaryPdfDelivery).toBeUndefined();
    expect(await readFile(original.captures[0]!.rasterPath!)).toEqual(raster);
    const clock = { in: { numerator: 0, denominator: 1 }, out: { numerator: 1, denominator: 25 },
      fps: { numerator: 25, denominator: 1 } };
    const source = { x: 0, y: 0, width: 2, height: 2 };
    const output = { width: 32, height: 32 };
    const compositor = { x: 0, y: 0, ...output };
    const geometry = { source, compositor, footprint: compositor };
    const plan: OrdinaryPdfSpotlightPlan = { plannerInput: { clock, output, authorizedSource: source,
      sampling: "nearest", boundaryFill: "black", intervals: [{ kind: "native", proof: "monotone-axis-aligned",
        start: clock.in, end: clock.out, knots: [{ at: clock.in, geometry }, { at: clock.out, geometry }] }] },
      evaluateFrame: () => geometry, mattes: [{ firstFrame: 0, endFrame: 1, pdfDigest: h.pin.pdfDigest,
        pageIndex: 2, words: [{ id: "page-two-word", x: 0.375, y: 0.375, width: 0.375, height: 0.375 }] }] };
    const renderedPages: string[][] = [];
    const sandbox: PdfCropSandbox = { runtimeDigest: hash("synthetic renderer fixture"), async run(operation) {
      const result = await operation({ async execute(command) {
        if (command.args[0] === "-v") return { stdout: Buffer.alloc(0), stderr: Buffer.from(`${command.tool} version 26.05.0\n`) };
        expect(command.input).toEqual(h.pdf);
        expect(command.args.slice(0, 4)).toEqual(["-f", "2", "-l", "2"]);
        if (command.tool === "pdfinfo") return { stdout: Buffer.from("Pages: 2\nEncrypted: no\nPage 2 rot: 0\nPage 2 MediaBox: 0 0 1.5 1.5\nPage 2 CropBox: 0 0 1.5 1.5\n"), stderr: Buffer.alloc(0) };
        renderedPages.push([...command.args]);
        const png = new PNG({ width: Number(command.args[command.args.indexOf("-W") + 1]),
          height: Number(command.args[command.args.indexOf("-H") + 1]) });
        png.data.fill(255);
        return { stdout: PNG.sync.write(png), stderr: Buffer.alloc(0) };
      } });
      return { result, usage: { wallMs: 1, cpuMs: 1, peakBytes: 1 } };
    } };
    const ordinaryPdf = (enabled: boolean, selection: "new" | "retained") => ({ enabled, sandbox,
      budget: new PdfSequenceBuildBudget(), requests: new Map([[h.block.payload.payloadId, { selection, plan }]]) });
    await expect(preparePublicWebpageVisuals(h.document, { ...h.opts, ordinaryPdf: ordinaryPdf(false, "new") })).rejects.toThrow("disabled");
    expect(renderedPages).toHaveLength(0);
    const result = await preparePublicWebpageVisuals(h.document, { ...h.opts, ordinaryPdf: ordinaryPdf(true, "new") });
    const delivery = result.captures[0]!.ordinaryPdfDelivery!;
    expect(result.document).toEqual(h.document);
    expect(delivery.pin).toEqual({ projectId: h.opts.projectId, researchPin: h.pin });
    const segment = delivery.segments[0]!;
    if (segment.kind !== "still") throw new Error("expected static Research PDF delivery");
    expect(segment.picture.verified).toMatchObject(output);
    const matte = segment.mattes[0]!;
    expect(matte.receipt).toMatchObject({ pageIndex: 2, pdfDigest: h.pin.pdfDigest,
      picture: { hash: segment.picture.verified.digest, ...output } });
    const mask = PNG.sync.read(await readFile(matte.path));
    expect(mask.data[(12 * mask.width + 12) * 4 + 3]).toBe(0);
    expect(mask.data[3]).toBe(191);
    expect(renderedPages).toHaveLength(1);
    const fixture = JSON.parse(await readFile(new URL("../../../tests/data/authoring_v2/issue_173/compiler/visual-only-capture-still-25fps-default.input.golden.json", import.meta.url), "utf8")) as { dependencies: CompilerDependenciesV2 };
    const descriptor = fixture.dependencies.occurrenceResolutions[0]!;
    descriptor.sourceSnapshot.contentHash = hash(raster);
    const frozen = await bindVerifiedOrdinaryPdfOccurrence(result.captures[0]!, descriptor);
    expect(frozen.descriptor.selectedPage).toEqual(h.source);
    expect(frozen.delivery.pin).toMatchObject({ selectedPage: h.source, pageIndex: 2,
      manifestDigest: h.pin.manifestDigest, pdfDigest: h.pin.pdfDigest });
    expect(frozen.delivery.segments[0]).toMatchObject({ kind: "still",
      picture: { digest: segment.picture.verified.digest, ...output },
      frames: [{ frame: 0, geometry }], mattes: [{ pictureDigest: segment.picture.verified.digest,
        artifact: { digest: matte.digest, ...output } }] });
    expect(Object.values(frozen.mediaPaths).sort()).toEqual([segment.picture.path, matte.path].sort());
    await expect(bindVerifiedOrdinaryPdfOccurrence(result.captures[0]!, {
      ...descriptor, selectedPage: { ...h.source, revision: 2 },
    })).rejects.toThrow("identity mismatch");
    const networkCalls = h.request.mock.calls.length;
    const { researchPages, ...offline } = h.opts;
    void researchPages;
    const replay = await preparePublicWebpageVisuals(h.document, { ...offline, researchPdf: { ...researchPdf!, mode: "offline" },
      ordinaryPdf: ordinaryPdf(false, "retained") });
    expect(replay.captures[0]?.ordinaryPdfDelivery?.segments[0]).toMatchObject({ kind: "still",
      picture: { path: segment.picture.path, reused: true }, mattes: [{ path: matte.path, digest: matte.digest }] });
    expect(await bindVerifiedOrdinaryPdfOccurrence(replay.captures[0]!, descriptor)).toEqual(frozen);
    expect(renderedPages).toHaveLength(1);
    expect(h.request).toHaveBeenCalledTimes(networkCalls);
    expect(h.service.create).not.toHaveBeenCalled();
    expect(h.service.job).not.toHaveBeenCalled();
  });

  it("reads the scoped page and original, atomically retains all three files, and replays only with explicit offline authority", async () => {
    const h = await researchPdfPreparation();
    const first = await preparePublicWebpageVisuals(h.document, h.opts);
    const capture = first.captures[0]!;
    expect(first.document).toEqual(h.document);
    expect(capture).toMatchObject({ status: "ready", selectedPage: h.source,
      researchPdf: { pin: h.pin, manifest: h.manifest } });
    expect(await readFile(capture.rasterPath!)).toEqual(raster);
    expect(await readFile(capture.researchPdf!.path)).toEqual(h.pdf);
    expect((await readdir(join(capture.researchPdf!.path, ".."))).sort()).toEqual(["capture.png", "original.pdf", "receipt.json"]);
    expect(await h.retained()).toHaveLength(1);
    expect(h.authorize).toHaveBeenCalledTimes(2);
    expect(h.inspect).toHaveBeenCalledWith(h.pdf, 2);
    expect(h.request.mock.calls.map(([url]) => new URL(url instanceof Request ? url.url : url).pathname)).toEqual([
      h.base, h.base + "/raster", h.base + "/pdf-representation", h.base + "/pdf-representation/artifacts/" + h.pin.pdfArtifactId]);
    expect((await preparePublicWebpageVisuals(h.document, h.opts)).captures[0]).toMatchObject({ status: "reused" });
    const calls = h.request.mock.calls.length;
    h.state.denied = true;
    const { researchPages, ...withoutNetwork } = h.opts;
    void researchPages;
    const offline: WebpagePrepMediaOptions = { ...withoutNetwork, researchPdf: { ...h.opts.researchPdf!, mode: "offline" } };
    expect((await preparePublicWebpageVisuals(h.document, offline)).captures[0]).toMatchObject({ status: "reused", researchPdf: { path: capture.researchPdf!.path } });
    expect(h.request).toHaveBeenCalledTimes(calls);
    expect(h.authorize).toHaveBeenLastCalledWith(ACTOR, expect.anything(), h.pin, "offline");
    await expect(preparePublicWebpageVisuals(h.document, h.opts)).rejects.toThrow("refused");
    h.authorize.mockRejectedValueOnce(new Error("Offline authority revoked"));
    await expect(preparePublicWebpageVisuals(h.document, offline)).rejects.toThrow("revoked");
    await writeFile(capture.researchPdf!.path, Buffer.alloc(h.pdf.length));
    await expect(preparePublicWebpageVisuals(h.document, offline)).rejects.toThrow("Invalid PDF page representation");
    expect(h.service.create).not.toHaveBeenCalled();
    expect(h.service.job).not.toHaveBeenCalled();
  });

  it.each(["wrong project", "wrong page", "wrong registered PNG", "wrong PDF page index", "tampered PDF", "tampered PNG", "geometry mismatch"])(
    "refuses %s without publishing a selectable package", async (failure) => {
      const h = await researchPdfPreparation();
      switch (failure) {
        case "wrong project": h.state.manifest.source.researchProjectId = PROJECT; break;
        case "wrong page": h.state.manifest.source.pageId = CAPTURE; break;
        case "wrong registered PNG": h.state.manifest.raster.artifactId = CAPTURE; break;
        case "wrong PDF page index": h.state.manifest.pdf.pageIndex = 1; break;
        case "tampered PDF": h.state.pdf[h.state.pdf.length - 2] = 0; break;
        case "tampered PNG": h.state.raster[h.state.raster.length - 2] = 0; break;
        case "geometry mismatch": h.inspect.mockResolvedValueOnce({ pageIndex: 2, pageCount: 2, encrypted: false,
          rotation: 0, userUnit: 1, mediaBox: { x: 0, y: 0, width: 6, height: 6 }, cropBox: { x: 0, y: 0, width: 6, height: 6 } }); break;
      }
      await expect(preparePublicWebpageVisuals(h.document, h.opts)).rejects.toThrow();
      expect(await h.retained()).toEqual([]);
      expect(h.service.create).not.toHaveBeenCalled();
      if (failure.startsWith("wrong")) expect(h.request).toHaveBeenCalledTimes(3);
    });

  it("refuses wrong destination, stale access during staging, and offline misses with no fallback", async () => {
    const h = await researchPdfPreparation();
    await expect(preparePublicWebpageVisuals(h.document, { ...h.opts, projectId: ACTOR.principalId })).rejects.toThrow("frozen project");
    expect(h.request).not.toHaveBeenCalled();
    h.authorize.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Access expired during transfer"));
    await expect(preparePublicWebpageVisuals(h.document, h.opts)).rejects.toThrow("expired");
    expect(await h.retained()).toEqual([]);
    const calls = h.request.mock.calls.length;
    await expect(preparePublicWebpageVisuals(h.document, { ...h.opts,
      researchPdf: { ...h.opts.researchPdf!, mode: "offline" } })).rejects.toThrow("offline attachment is missing");
    expect(h.request).toHaveBeenCalledTimes(calls);
    expect(await h.retained()).toEqual([]);
  });

  it("preserves old PNG exchange without requesting the new representation", async () => {
    const h = await researchPdfPreparation();
    const { researchPdf, ...legacy } = h.opts;
    void researchPdf;
    const first = await preparePublicWebpageVisuals(h.document, legacy);
    expect(first.captures[0]).toMatchObject({ status: "ready", selectedPage: h.source, artifactDigest: hash(raster) });
    expect(first.captures[0]!.researchPdf).toBeUndefined();
    expect(await readFile(first.captures[0]!.rasterPath!)).toEqual(raster);
    expect(h.request).toHaveBeenCalledTimes(2);
    expect(h.authorize).not.toHaveBeenCalled();
    expect(await h.retained()).toEqual([]);
  });
});
