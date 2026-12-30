import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { PrepareFrozenPageInputs } from "@vera/project-builds";
import type { DocumentView } from "@vera/project-documents";
import type { PrincipalRef, CaptureJobView } from "@vera/contracts";
import { pageSource, ResearchReadError, type createResearchClient } from "@vera/contracts/research-clip-client";
import { SavedPageMismatchError } from "@vera/contracts/saved-page";
import { ProjectDocumentError, ResearchReadDeniedError, type PageAuthoringPort, type ProjectDocumentService } from "@vera/project-documents";
import type { HighlightAppearance } from "@vera/contracts/highlight-appearance";
import { ProjectAuthError } from "@vera/project-authorization";
import { type FrozenWatchPagePreparer } from "./youtube-page-build.js";
import { readPinnedResearchPage, readPinnedLocalCapture, stageAuthoringCapture, CaptureServiceError,
  acquireAuthoringCapture, previewAuthoringCapture, retryPublicPagePicture, SavedPagePicture, savedPageSource,
  PAGE_CAPTURE_HANDOFF_FILE, withdrawPageCaptureHandoff, writePageCaptureHandoff,
  type AuthoringReferencePort, type CaptureService } from "@vera/public-page-capture";

type ResearchClient = Pick<ReturnType<typeof createResearchClient>, "latestPage" | "exactPageRaster"> &
  Partial<Pick<ReturnType<typeof createResearchClient>, "exactSavedPage" | "exactSavedPageWords" | "exactSavedPageStrip">>;
export interface PageAuthoringInfrastructure {
  /** Must resolve a fresh credential for the supplied authenticated actor, never a shared host bearer. */
  researchFor?: (principal: PrincipalRef) => Promise<ResearchClient>;
  capture?: CaptureService;
}
/** Compose the capture service with the saved document authority. Other reference
 * kinds belong to their own trusted authority, never to draft lookup. */
export function createPageAuthoringReferencePort(
  documents: Pick<ProjectDocumentService, "hasSavedDraftOccurrence">,
  otherReferences?: AuthoringReferencePort,
): AuthoringReferencePort {
  return {
    async validate(projectId, reference, action) {
      if (reference.projectId === projectId) {
        if (reference.kind === "draft_occurrence") {
          if (await documents.hasSavedDraftOccurrence(projectId, reference)) return;
        } else if (otherReferences) {
          return await otherReferences.validate(projectId, reference, action);
        }
      }
      throw new CaptureServiceError("resource_not_found", "Unknown saved authoring reference.");
    },
  };
}

async function checked<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    if (error instanceof ProjectDocumentError || error instanceof ProjectAuthError) throw error;
    // Someone with no Research access of their own is refused, not told that Research is down.
    if (error instanceof ResearchReadDeniedError) throw new ProjectAuthError("action_not_allowed", 403);
    if (error instanceof SavedPageMismatchError)
      throw new ProjectDocumentError("version_conflict", 409, { operationCode: "saved_page_mismatch" });
    if (error instanceof ResearchReadError || error instanceof CaptureServiceError) {
      const code = error instanceof CaptureServiceError ? error.code : "research_read_refused";
      if (error.status === 401 || error.status === 403) throw new ProjectAuthError("action_not_allowed", 403);
      if (error.status === 404) throw new ProjectDocumentError("not_found", 404, { operationCode: code });
      if (error.status === 409) throw new ProjectDocumentError("version_conflict", 409, { operationCode: code });
      if (error instanceof CaptureServiceError && error.code === "capture_worker_unavailable")
        throw new ProjectDocumentError("service_unavailable", 503, { operationCode: code });
      if (error.status === 400 || error.status === 422 || error.status === 413)
        throw new ProjectDocumentError("invalid_request", 400, { operationCode: code });
    }
    throw new ProjectDocumentError("service_unavailable", 503);
  }
}
export function createPageAuthoringPort(infra: PageAuthoringInfrastructure): PageAuthoringPort {
  return {
    capture: (principal, reference, command) => checked(async () => {
      const service = infra.capture;
      if (!service) throw new Error("No capture authority.");
      const projectId = reference.projectId;
      await service.validateAuthoringReference(projectId, reference, principal);
      const ownedJob = async (jobId: string) => {
        const { job } = await service.getJob(projectId, jobId, principal);
        if (job.initiatingAuthorization.principal.principalId !== principal.principalId ||
            job.initiatingAuthorization.principal.principalKind !== principal.principalKind ||
            job.trigger.kind !== "now" || job.trigger.selectionIntent.kind !== "none")
          throw new ProjectDocumentError("not_found", 404);
        return job;
      };
      const status = async (job: CaptureJobView) => {
        const { capture } = await service.getCapture(projectId, job.captureId, principal);
        return { jobId: job.jobId, captureId: job.captureId, state: job.state, revisionId: job.outputRevisionId,
          captureRowVersion: capture.rowVersion, sourceUrl: capture.configuration.requestedUrl.display,
          ...(job.terminalAt && { finishedAt: job.terminalAt }), ...(job.failureRecovery && { failureRecovery: job.failureRecovery }) };
      };
      if (command.kind === "acquire" || command.kind === "refresh")
        return status(await acquireAuthoringCapture(service, projectId, principal, command));
      if (command.kind === "retry") {
        await ownedJob(command.jobId);
        return status(await retryPublicPagePicture(service, projectId, principal, command.jobId, command.expectedCaptureRowVersion));
      }
      const job = await ownedJob(command.jobId);
      if (command.kind === "job") return status(job);
      const candidate = await previewAuthoringCapture(service, projectId, command.jobId, reference, principal);
      const { revision } = await service.getRevision(projectId, candidate.identity.revisionId, principal);
      return { ...await status(job), revisionNumber: revision.revisionNumber, identity: candidate.identity, rasterBase64: candidate.bytes.toString("base64"),
        expectedPreviousSelectionId: await service.getAuthoringSelectionHead(projectId, reference, principal) };
    }),
    readResearch: (principal, key) => checked(async () => {
      if (!infra.researchFor) throw new Error("No Research Page authority.");
      const client = await infra.researchFor(principal);
      const result = await client.exactPageRaster(key);
      return (await readPinnedResearchPage({ exactPageRaster: () => Promise.resolve(result) },
        pageSource(key.researchProjectId, result.revision))).revision;
    }),
    readResearchPicture: (principal, source) => checked(async () => {
      if (!infra.researchFor) throw new Error("No Research Page authority.");
      const client = await infra.researchFor(principal);
      const { revision, bytes } = await readPinnedResearchPage(client, source);
      return { revision, rasterBase64: bytes.toString("base64") };
    }),
    latestResearch: (principal, key) => checked(async () => {
      if (!infra.researchFor) throw new Error("No Research Page authority.");
      const client = await infra.researchFor(principal);
      const latest = await client.latestPage(key.researchProjectId, key.sourceId);
      if (!latest || latest.pageId !== key.pageId || latest.sourceId !== key.sourceId ||
          latest.revision !== key.revision || latest.revisionHash !== key.revisionHash)
        throw new ProjectDocumentError("version_conflict", 409);
      return (await readPinnedResearchPage(client, pageSource(key.researchProjectId, latest))).revision;
    }),
    readLocal: (principal, reference, identity) => checked(async () => {
      if (!infra.capture) throw new Error("No capture authority.");
      const bytes = await readPinnedLocalCapture(infra.capture, identity, reference, principal);
      const { capture } = await infra.capture.getCapture(reference.projectId, identity.captureId, principal);
      const { revision } = await infra.capture.getRevision(reference.projectId, identity.revisionId, principal);
      return { identity, rasterBase64: bytes.toString("base64"), captureRowVersion: capture.rowVersion,
        revisionNumber: revision.revisionNumber, sourceUrl: capture.configuration.requestedUrl.display };
    }),
    readSavedPage: (principal, pin, strip) => checked(async () => {
      const client = await infra.researchFor?.(principal);
      if (!client?.exactSavedPageWords || !client.exactSavedPageStrip) throw new Error("No saved page authority.");
      if (strip === undefined) {
        const { page, text } = await client.exactSavedPageWords(pin);
        return { page, text };
      }
      const picture = await client.exactSavedPageStrip(pin, strip);
      return { mimeType: picture.strip.mimeType, base64: picture.bytes.toString("base64") };
    }),
    savedPageSource: (principal, pin) => checked(async () => {
      const client = await infra.researchFor?.(principal);
      if (!client?.exactSavedPage || !client.exactSavedPageStrip) throw new Error("No saved page authority.");
      const { exactSavedPage, exactSavedPageStrip } = client;
      return savedPageSource(pin, new SavedPagePicture(await exactSavedPage(pin),
        async index => (await exactSavedPageStrip(pin, index)).bytes));
    }),
    verifyLocal: (principal, reference, identity) => checked(async () => {
      if (!infra.capture) throw new Error("No capture authority.");
      await readPinnedLocalCapture(infra.capture, identity, reference, principal);
    }),
    stageLocal: (principal, reference, operation) => checked(async () => {
      if (!infra.capture) throw new Error("No capture authority.");
      return stageAuthoringCapture(infra.capture, principal, reference, { commandId: operation.clientMutationId, ...operation.command });
    }),
  };
}

const noCapture = (): Promise<never> => Promise.reject(
  new CaptureServiceError("capture_worker_unavailable", "Page capture is not set up."));
const NO_CAPTURE = { createCapture: noCapture, getCapture: noCapture, requestCaptureJob: noCapture,
  getRevision: noCapture, selectRevision: noCapture, readRasterArtifact: noCapture };

/** Verify the saved script's page captures for Prep Media (#319). The caller names
 * the exact saved revision it is building; a newer save refuses. */
export async function preparePageBuildInputs(
  documents: { getDocument(projectId: string, principal: PrincipalRef): Promise<Pick<DocumentView, "document" | "digest" | "revision">> },
  infra: PageAuthoringInfrastructure,
  input: { projectId: string; principal: PrincipalRef; expectedRevision: number; expectedDigest: string;
    /** From the project's settings. A page with word cues can't be prepared without it. */
    highlightAppearance?: HighlightAppearance;
    only?: ReadonlySet<string>;
    signal?: AbortSignal;
    /** Trusted host paths, never request fields. */ projectRoot: string; inputDirectory: string },
) {
  return await checked(async () => {
    const { projectId, principal } = input;
    // Before any check, so a refusal can't leave an earlier authorization usable.
    await withdrawPageCaptureHandoff(input.inputDirectory);
    const head = await documents.getDocument(projectId, principal);
    if (head.revision !== input.expectedRevision || head.digest !== input.expectedDigest)
      throw new ProjectDocumentError("version_conflict", 409);
    const { document } = head;
    const researchPages = await infra.researchFor?.(principal);
    input.signal?.throwIfAborted();
    return await writePageCaptureHandoff(document, {
      projectId, principal, projectRoot: input.projectRoot,
      // Each occurrence replaces occurrenceId with its own payload ID.
      reference: { kind: "draft_occurrence", projectId, resourceId: document.id,
        resourceVersionDigest: document.liveContentHash, occurrenceId: document.id },
      service: infra.capture ?? NO_CAPTURE,
      ...(input.only && { only: input.only }),
      ...(input.highlightAppearance && { highlightAppearance: input.highlightAppearance }),
      ...(infra.capture && { pinnedLocal: infra.capture }),
      ...(researchPages && { researchPages: {
        exactPageRaster: (key, signal) => researchPages.exactPageRaster(key, input.signal ?? signal),
      } }),
    }, input.inputDirectory);
  });
}

/** Materialize the raster Spotlight inputs for the authorized, immutable build.
 * The loopback worker copies the verified cache bytes into its own snapshot. */
export function frozenPageInputPreparer(infra: PageAuthoringInfrastructure, root: () => Promise<string>,
  watchPage?: FrozenWatchPagePreparer): PrepareFrozenPageInputs {
  return async (input) => {
    const { projectId, payloadId, principal, document, revision, digest, settings, signal } = input;
    const payload = document.activeDraft.blocks.flatMap(block => {
      if ("resolveCut" in block && block.resolveCut) return [];
      const payloads = block.type === "visual_only" ? [block.payload, ...(block.additionalVisuals ?? []).map(item => item.payload)]
        : block.type === "narration" && block.state === "active" ? [
          ...(block.primaryVisualSequence?.slots ?? []).flatMap(slot => slot.kind === "content" && slot.payload.kind === "visual" ? [slot.payload] : []),
          ...block.overlayEvents.filter(item => !item.quoteBox && !item.lowerThird && !item.table).map(item => item.payload),
        ] : [];
      return payloads;
    }).find(payload => payload.payloadId === payloadId && payload.pictureKind === "capture");
    if (!payload) return await watchPage?.(input, root);
    const legacyCues = payload.source.kind === "research_page_revision" && !!payload.pageCues?.length;
    const article = !!payload.articlePresentation && (payload.source.kind === "research_page_revision" ||
      (payload.source.kind === "capture_revision" && !!payload.source.identity));
    if (!legacyCues && !article) return await watchPage?.(input, root);
    const appearance = "highlightAppearance" in settings ? settings.highlightAppearance : undefined;
    if (legacyCues && !appearance) throw new ProjectDocumentError("version_conflict", 409, { operationCode: "highlight_settings_unavailable" });
    const projectRoot = await root();
    const inputDirectory = await mkdtemp(join(projectRoot, "handoff-"));
    try {
      await preparePageBuildInputs({ getDocument: () => Promise.resolve({ document, revision, digest }) }, infra, {
        projectId, principal, expectedRevision: revision, expectedDigest: digest, projectRoot, inputDirectory,
        ...(appearance && { highlightAppearance: appearance }), only: new Set([payloadId]), signal,
      });
      const handoff = JSON.parse(await readFile(join(inputDirectory, PAGE_CAPTURE_HANDOFF_FILE), "utf8")) as {
        captures: { status: string }[];
      };
      // Cache reuse does not change the frozen inputs.
      for (const capture of handoff.captures) if (capture.status === "reused") capture.status = "ready";
      return { projectRoot, handoff };
    } finally {
      await rm(inputDirectory, { recursive: true, force: true });
    }
  };
}
