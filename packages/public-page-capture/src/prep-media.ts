/**
 * #394: opt-in Prep Media boundary for authored public-page stills.
 *
 * No browser or HTTP client lives here. Capture admission, egress, project
 * authorization and immutable provenance stay with #39's CaptureService.
 * The host must still qualify the returned local still as an occurrence media
 * descriptor before passing it to the existing #174/#173 compiler pipeline.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, lstat, open, rename, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join, resolve } from "node:path";

import type { DraftOccurrenceReference, PrincipalRef } from "@vera/contracts";
import type {
  LocalPageCaptureIdentityV2, ResearchPageRevisionSourceV2, ResearchSavedPageSourceV2, NarratedVisualPayloadV2,
  ScriptDocumentV2, OccurrenceMediaResolutionV2,
  StandaloneVisualPayloadV2, YouTubePresentationCapturePinV2, OrdinaryPdfDeliveryV1,
} from "@vera/contracts/v2";

import { isDeepStrictEqual } from "node:util";
import { pagePlacementProblem, selectedPageIdentity, type SelectedPageIdentity } from "@vera/contracts/authoring-v2-page";

import { resolveHighlightAppearance, type HighlightAppearance } from "@vera/contracts/highlight-appearance";
import type { PageRevision } from "@vera/contracts/page-revision";
import { readPinnedLocalCapture, readPinnedResearchPage, type ResearchPageReadPort,
  type ResearchPdfPageReadPort, type ResearchPdfInspector } from "./authoring-capture.js";
import { readResearchPdfPagePin, type ResearchPdfPagePinV1,
  type ResearchPdfPageManifestV1 } from "@vera/contracts/pdf-page-representation";
import { attachPinnedResearchPdf, type ResearchPdfAttachmentAuthority } from "./research-pdf-attachment.js";
import { attachSavedPage, type SavedPageAttachmentOptions } from "./saved-page-attachment.js";
import { savedPagePin, SavedPagePicture } from "./saved-page-picture.js";
import { canonicalJson, type JsonValue, stableUuid } from "./crypto.js";
import { CaptureDenied, inspectPublicUrl } from "./policy.js";
import { requestPublicPagePictures } from "./page-pictures.js";
import { CAPTURE_PROFILE_V1, CAPTURE_PROFILE_V2 } from "./profile.js";
import type { CaptureService } from "./service.js";
import { prepareOrdinaryPdfSpotlight, type OrdinaryPdfSpotlightPlan, type OrdinaryPdfSpotlightDelivery } from "./ordinary-pdf-spotlight.js";
import type { PdfCropAuthority } from "./pdf-crop-worker.js";
import type { PdfCropSandbox } from "./pdf-crop-sandbox.js";
import type { PdfSequenceBuildBudget } from "./pdf-spotlight-sequence.js";
import { readSuppliedPicture, type SuppliedPictureReadOptions, type PictureRect } from "./supplied-picture.js";

type CapturePort = Pick<CaptureService,
  "createCapture" | "getCapture" | "requestCaptureJob" | "getRevision" | "selectRevision" | "readRasterArtifact"
>;
type VisualPayload = NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;
type CaptureUrl = Extract<VisualPayload["source"], { kind: "url" }>;

export interface WebpageCaptureResult {
  readonly payloadId: string;
  readonly label: string;
  readonly status: "ready" | "reused" | "pending" | "failed" | "review_required";
  readonly reason: string | null;
  readonly failureRecovery?: "supplied_picture" | "retry" | "none";
  readonly rasterPath: string | null;
  readonly captureId: string | null;
  readonly revisionId: string | null;
  readonly artifactDigest: string | null;
  /** Coordinates on the unscaled PNG, measured from its top-left corner. */
  readonly highlightRects?: readonly PictureRect[];
  readonly owner?: OccurrenceMediaResolutionV2["owner"];
  readonly selectedPage?: SelectedPageIdentity;
  /** Explicitly selected and verified original; the registered raster remains
   * the unchanged Page identity, not a fallback rendering for this pin. */
  readonly ordinaryPdfDelivery?: OrdinaryPdfSpotlightDelivery;
  /** The verified geometry behind this page's saved word cues (#169). */
  readonly spotlight?: { readonly revision: PageRevision; readonly appearance: HighlightAppearance };
  readonly researchPdf?: { readonly path: string; readonly pin: ResearchPdfPagePinV1;
    readonly manifest: ResearchPdfPageManifestV1 };
  /** Digest of the saved source this was verified for. The address itself may contain a credential. */
  readonly authoredSourceDigest?: string;
}

export interface WebpagePrepMediaOptions {
  readonly projectId: string;
  /** Trusted project root, not a path supplied by the authored URL. */
  readonly projectRoot: string;
  readonly principal: PrincipalRef;
  /** The current authorized, versioned authored occurrence. */
  readonly reference: DraftOccurrenceReference;
  readonly service: CapturePort;
  /** Limit this run to exact occurrences; every other visual is neither read nor
   * captured. A frozen Build must never reach URL acquisition for its neighbours. */
  readonly only?: ReadonlySet<string>;
  /** Capture IDs whose origin the trusted host recorded as user supplied. */
  /** Exact pinned reads use the host's current authorized ports, never a URL fallback. */
  readonly pinnedLocal?: Parameters<typeof readPinnedLocalCapture>[0];
  readonly researchPages?: ResearchPageReadPort & Partial<ResearchPdfPageReadPort>;
  /** Trusted host selection, not a new document field. No automatic upgrade
   * of old PNG placements or fallback after a selected PDF read fails. */
  readonly researchPdf?: {
    readonly pins: ReadonlyMap<string, ResearchPdfPagePinV1>;
    readonly mode: "online" | "offline";
    readonly authorize: ResearchPdfAttachmentAuthority;
    readonly inspect: ResearchPdfInspector;
    readonly signal?: AbortSignal;
  };
  /** Current access to pages saved in Research. The script names the exact one. */
  readonly savedPages?: Pick<SavedPageAttachmentOptions, "mode" | "authorize" | "client" | "signal">;
  /** Internal ordinary capability, off by default. Previously pinned Build
   * requests replay even with new selection disabled. Never author this field. */
  readonly ordinaryPdf?: {
    readonly enabled: boolean;
    /** Absent on a Mac without the PDF renderer. Saved pages don't need it. */
    readonly sandbox?: PdfCropSandbox;
    readonly budget: PdfSequenceBuildBudget;
    readonly signal?: AbortSignal;
    readonly requests: ReadonlyMap<string, {
      readonly selection: "new" | "retained";
      readonly plan: OrdinaryPdfSpotlightPlan;
      readonly local?: { readonly saved: PdfCropAuthority["saved"]; readonly service: PdfCropAuthority["service"] };
    }>;
  };
  /** The project's current highlight look. Required once a page has word cues; never assumed. */
  readonly highlightAppearance?: HighlightAppearance;
  readonly suppliedPictures?: Pick<SuppliedPictureReadOptions, "authorization" | "references" | "store"> & {
    readonly captureIds: ReadonlySet<string>;
  };
}

export interface WebpagePrepMediaOutcome {
  /** Build-only projection; the authored document is never rewritten. */
  readonly document: ScriptDocumentV2;
  /** Pass ready rasterPaths to the existing trusted still/occurrence binder. */
  readonly captures: readonly WebpageCaptureResult[];
}

interface StoredStill {
  schemaVersion: "webpage-capture-still/v1";
  projectId: string;
  canonicalUrlDigest: string;
  captureId: string;
  revisionId: string;
  artifactId: string;
  digest: string;
  byteLength: number;
}

const digest = (value: string | Buffer): string =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

/** Read at most the admitted bytes, even if a cache file changes after stat. */
async function boundedStillFile(path: string, maxBytes: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) throw new Error("cached webpage still exceeds byte limit");
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error("cached webpage still changed during read");
    return bytes.subarray(0, offset);
  } finally { await file.close(); }
}
function validateStored(value: unknown, projectId: string, urlDigest: string): StoredStill {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid webpage still receipt");
  const record = value as Partial<StoredStill>;
  if (record.schemaVersion !== "webpage-capture-still/v1" ||
      record.projectId !== projectId || record.canonicalUrlDigest !== urlDigest ||
      typeof record.captureId !== "string" || typeof record.revisionId !== "string" ||
      typeof record.artifactId !== "string" ||
      typeof record.digest !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(record.digest) ||
      !Number.isSafeInteger(record.byteLength) || (record.byteLength ?? 0) < 1 ||
      Object.keys(record).sort().join(",") !== ["artifactId", "byteLength", "canonicalUrlDigest", "captureId", "digest", "projectId", "revisionId", "schemaVersion"].sort().join(",")) {
    throw new Error("invalid webpage still receipt");
  }
  return record as StoredStill;
}

export class ProjectWebpageStillStore {
  constructor(private readonly projectRoot: string,
    private readonly directoryName: "Webpage Captures" | "Pinned PDF Crops" | "Pinned PDF Mattes" = "Webpage Captures") {
    if (!resolve(projectRoot).startsWith("/") || !projectRoot.startsWith("/")) {
      throw new TypeError("trusted project root must be absolute");
    }
  }

  private directory(urlDigest: string): string {
    if (!/^sha256:[a-f0-9]{64}$/u.test(urlDigest)) throw new Error("invalid URL digest");
    return join(this.projectRoot, this.directoryName, urlDigest.slice(7));
  }

  async read(projectId: string, urlDigest: string): Promise<{ record: StoredStill; path: string } | null> {
    const found = await this.readInternal(projectId, urlDigest);
    return found && { record: found.record, path: found.path };
  }

  async readBounded(projectId: string, urlDigest: string, maxBytes: number): Promise<{ record: StoredStill; path: string; bytes: Buffer } | null> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("invalid webpage still byte limit");
    return await this.readInternal(projectId, urlDigest, maxBytes);
  }

  private async readInternal(projectId: string, urlDigest: string, maxBytes?: number): Promise<{ record: StoredStill; path: string; bytes: Buffer } | null> {
    const directory = this.directory(urlDigest);
    let directoryStat;
    try {
      if (this.directoryName !== "Webpage Captures" && !(await lstat(join(this.projectRoot, this.directoryName))).isDirectory())
        throw new Error("unsafe webpage still store root");
      directoryStat = await lstat(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error("unsafe webpage still directory");
    const metadata = join(directory, "receipt.json");
    const raster = join(directory, "capture.png");
    const metadataStat = await lstat(metadata), rasterStat = await lstat(raster);
    if (!metadataStat.isFile() || !rasterStat.isFile()) throw new Error("unsafe webpage still file");
    if (maxBytes !== undefined && (metadataStat.size > 8192 || rasterStat.size > maxBytes))
      throw new Error("cached webpage still exceeds byte limit");
    const metadataBytes = maxBytes === undefined ? await readFile(metadata, "utf8") : (await boundedStillFile(metadata, 8192)).toString("utf8");
    const record = validateStored(JSON.parse(metadataBytes) as unknown, projectId, urlDigest);
    if (rasterStat.size !== record.byteLength) throw new Error("cached webpage still byte length mismatch");
    const bytes = maxBytes === undefined ? await readFile(raster) : await boundedStillFile(raster, maxBytes);
    if (bytes.byteLength !== record.byteLength || digest(bytes) !== record.digest) {
      throw new Error("cached webpage still failed immutable byte verification");
    }
    return { record, path: raster, bytes };
  }

  async publish(record: StoredStill, bytes: Buffer, options?: { maxBytes: number; signal?: AbortSignal }): Promise<string> {
    options?.signal?.throwIfAborted();
    if (options && bytes.length > options.maxBytes) throw new Error("webpage still exceeds byte limit");
    validateStored(record, record.projectId, record.canonicalUrlDigest);
    if (bytes.byteLength !== record.byteLength || digest(bytes) !== record.digest) {
      throw new Error("capture artifact bytes do not match verified descriptor");
    }
    const existing = await this.readInternal(record.projectId, record.canonicalUrlDigest, options?.maxBytes);
    if (existing) {
      options?.signal?.throwIfAborted();
      if (JSON.stringify(existing.record) !== JSON.stringify(record)) throw new Error("webpage still identity conflict");
      return existing.path;
    }
    const root = join(this.projectRoot, this.directoryName);
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (!(await lstat(root)).isDirectory() || (await lstat(root)).isSymbolicLink()) {
      throw new Error("unsafe webpage still store root");
    }
    const scratch = await mkdtemp(join(root, ".staging-"));
    try {
      await writeFile(join(scratch, "capture.png"), bytes, { flag: "wx", mode: 0o600 });
      await writeFile(join(scratch, "receipt.json"), JSON.stringify(record), { flag: "wx", mode: 0o600 });
      // Cancellation before this atomic commit point cannot expose a still.
      options?.signal?.throwIfAborted();
      try {
        await rename(scratch, this.directory(record.canonicalUrlDigest));
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        const winner = await this.readInternal(record.projectId, record.canonicalUrlDigest, options?.maxBytes);
        options?.signal?.throwIfAborted();
        if (!winner || JSON.stringify(winner.record) !== JSON.stringify(record)) throw new Error("webpage still identity conflict", { cause: error });
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    const published = await this.readInternal(record.projectId, record.canonicalUrlDigest, options?.maxBytes);
    if (!published) throw new Error("webpage still publication missing");
    return published.path;
  }
}

/** Revision-keyed cache, separate from the legacy first-URL observation.
 * Only called after an authorized verified read; cached bytes never confer access.
 */
export async function publishPinnedPageStill(projectRoot: string, projectId: string,
  identity: SelectedPageIdentity | YouTubePresentationCapturePinV2, bytes: Buffer) {
  if (!projectRoot.startsWith("/") || digest(bytes) !== identity.rasterDigest) throw new Error("Invalid pinned Page still.");
  // Keep the new pin cache under the existing independently authorized
  // project Media root. Legacy URL and supplied-picture storage is unchanged.
  const mediaRoot = join(projectRoot, "Media");
  const root = join(mediaRoot, "Pinned Page Captures");
  for (const directory of [mediaRoot, root]) {
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await lstat(directory)).isDirectory()) throw new Error("Unsafe pinned Page cache root.");
  }
  const key = digest(canonicalJson([projectId, identity] as unknown as JsonValue)).slice(7);
  const directory = join(root, key);
  const path = join(directory, "capture.png");
  const read = async () => {
    try {
      if (!(await lstat(directory)).isDirectory()) throw new Error("Unsafe pinned Page cache directory.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size !== bytes.length || digest(await readFile(path)) !== identity.rasterDigest) {
      throw new Error("Pinned Page cache failed immutable byte verification.");
    }
    return true;
  };
  if (await read()) return { path, reused: true };
  const scratch = await mkdtemp(join(root, ".staging-"));
  try {
    await writeFile(join(scratch, "capture.png"), bytes, { flag: "wx", mode: 0o600 });
    try { await rename(scratch, directory); }
    catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "") || !await read()) throw error;
    }
  } finally { await rm(scratch, { recursive: true, force: true }); }
  if (!await read()) throw new Error("Pinned Page still publication missing.");
  return { path, reused: false };
}

async function prepareUrl(
  payload: VisualPayload & { source: CaptureUrl },
  options: WebpagePrepMediaOptions,
  store: ProjectWebpageStillStore,
): Promise<WebpageCaptureResult> {
  const base = { payloadId: payload.payloadId };
  const occurrenceReference: DraftOccurrenceReference = {
    ...options.reference,
    occurrenceId: payload.payloadId,
  };
  let inspected;
  try { inspected = inspectPublicUrl(payload.source.url); } catch (error) {
    if (!(error instanceof CaptureDenied)) throw error;
    return { ...base, label: "Blocked webpage", status: "failed", reason: error.safeMessage,
      rasterPath: null, captureId: null, revisionId: null, artifactDigest: null };
  }
  const label = inspected.redactedUrl;
  const urlDigest = digest(inspected.canonicalUrl);
  const cached = await store.read(options.projectId, urlDigest);
  const job = cached ? null : (await requestPublicPagePictures(
    options.service, options.projectId, options.principal, inspected.canonicalUrl,
  )).top;
  const captureId = cached?.record.captureId ?? job?.captureId;
  if (!captureId) throw new Error("webpage capture is missing its source");
  let revisionId = cached?.record.revisionId ?? null;
  // Always reauthorize reads, including cache hits; a local receipt is not a
  // substitute for current membership or the selected occurrence authority.
  const capture = await options.service.getCapture(options.projectId, captureId, options.principal);
  if (capture.capture.projectId !== options.projectId ||
      capture.capture.lifecycle !== "active" ||
      capture.capture.configuration.requestedUrl.canonicalDigest !== urlDigest ||
      capture.capture.configuration.captureProfileId !== CAPTURE_PROFILE_V1.profileId ||
      !(capture.capture.configuration.captureProfileVersion === CAPTURE_PROFILE_V2.profileVersion ||
        (cached && capture.capture.configuration.captureProfileVersion === CAPTURE_PROFILE_V1.profileVersion))) {
    throw new Error("webpage capture is not the authorized source/profile");
  }
  if (job) {
    if (job.state === "failed" || job.state === "rejected" || job.state === "cancelled") {
      return { ...base, label, status: "failed", reason: `Webpage capture ${job.state}`,
        ...(job.failureRecovery === undefined ? {} : { failureRecovery: job.failureRecovery }),
        rasterPath: null, captureId, revisionId: null, artifactDigest: null };
    }
    if (job.state === "committed_review_required") {
      return { ...base, label, status: "review_required", reason: "Webpage capture requires review",
        rasterPath: null, captureId, revisionId: job.outputRevisionId, artifactDigest: null };
    }
    if (job.state !== "committed_ready" || !job.outputRevisionId) {
      return { ...base, label, status: "pending", reason: "Webpage capture has not completed",
        rasterPath: null, captureId, revisionId: null, artifactDigest: null };
    }
    revisionId = job.outputRevisionId;
  }
  if (!revisionId) throw new Error("webpage capture is missing its revision");
  const revision = (await options.service.getRevision(options.projectId, revisionId, options.principal)).revision;
  if (revision.status !== "ready") {
    return { ...base, label, status: "review_required", reason: "Webpage capture requires review",
      rasterPath: null, captureId, revisionId, artifactDigest: null };
  }
  const descriptor = revision.artifact;
  if (revision.projectId !== options.projectId || revision.captureId !== captureId ||
      descriptor.projectId !== options.projectId || descriptor.kind !== "capture_raster" ||
      descriptor.mimeType !== "image/png" || descriptor.accessClass !== "project_visual" ||
      !/^sha256:[0-9a-f]{64}$/u.test(descriptor.digest) || !Number.isSafeInteger(descriptor.byteLength) ||
      descriptor.byteLength <= 0 || !descriptor.width || !descriptor.height ||
      (cached && (cached.record.revisionId !== revisionId || cached.record.artifactId !== descriptor.artifactId ||
        cached.record.digest !== descriptor.digest || cached.record.byteLength !== descriptor.byteLength))) {
    throw new Error("webpage capture revision/provenance mismatch");
  }
  // A successful job is NOT itself a grant to read its raster. #39 requires
  // an actual selection, protection or use decision for this visible source.
  // A ready revision may be auto-selected for the explicitly authored URL;
  // warning-bearing revisions cannot bypass their separate review decision.
  try {
    await options.service.selectRevision({
      schemaVersion: "public-page-capture-api/v1", messageType: "select_revision",
      projectId: options.projectId, revisionId, clientRequestId: randomUUID(),
      idempotencyKey: stableUuid(["webpage-prep/select", occurrenceReference.projectId,
        occurrenceReference.resourceId, occurrenceReference.resourceVersionDigest,
        occurrenceReference.occurrenceId, revisionId]),
      target: occurrenceReference, expectedPreviousSelectionId: null,
      reason: "capture_and_use", requiredUseDecisionId: null,
    }, options.principal);
  } catch (error) {
    // Another authorized invocation may already have selected the *same*
    // revision for this target. The raster read below independently proves
    // that fact; it refuses if the competing selection names another revision.
    if (!(error instanceof Error) || !("code" in error) || error.code !== "selection_conflict") throw error;
  }
  // The service re-checks the source's current project and visible authored
  // reference on every reuse, even when the bytes are safely cached on disk.
  const raster = await options.service.readRasterArtifact(
    options.projectId, revisionId, occurrenceReference, options.principal,
  );
  if (raster.descriptor.artifactId !== descriptor.artifactId ||
      raster.descriptor.digest !== descriptor.digest || raster.descriptor.byteLength !== descriptor.byteLength ||
      raster.bytes.byteLength !== descriptor.byteLength || digest(raster.bytes) !== descriptor.digest) {
    throw new Error("webpage raster does not match immutable capture revision");
  }
  const record: StoredStill = { schemaVersion: "webpage-capture-still/v1", projectId: options.projectId,
    canonicalUrlDigest: urlDigest, captureId, revisionId,
    artifactId: descriptor.artifactId, digest: descriptor.digest, byteLength: descriptor.byteLength };
  const rasterPath = cached?.path ?? await store.publish(record, raster.bytes);
  return { ...base, label, status: cached ? "reused" : "ready", reason: null,
    rasterPath, captureId, revisionId, artifactDigest: descriptor.digest };
}

/**
 * This does not synthesize compiler source snapshots, P5 receipts or still
 * cadence. The trusted Prep Media host must probe/qualify the returned PNG and
 * bind it to the exact occurrence before the normal build; it may not treat
 * this projection as a ready compiler dependency on its own.
 */
export async function preparePublicWebpageVisuals(
  authored: ScriptDocumentV2,
  options: WebpagePrepMediaOptions,
  scope: "all" | "capture_handoff" = "all",
): Promise<WebpagePrepMediaOutcome> {
  if (authored.projectId !== options.projectId || options.reference.projectId !== options.projectId ||
      options.reference.resourceId !== authored.id ||
      options.reference.resourceVersionDigest !== authored.liveContentHash ||
      options.reference.kind !== "draft_occurrence") {
    throw new Error("webpage preparation requires the frozen project and authored reference");
  }
  const document = structuredClone(authored);
  const store = new ProjectWebpageStillStore(options.projectRoot);
  const captures: WebpageCaptureResult[] = [];
  const usedPdfPins = new Set<string>();
  const usedOrdinaryPdf = new Set<string>();
  const prepareSavedPage = async (payload: VisualPayload, source: ResearchSavedPageSourceV2,
    plan: OrdinaryPdfSpotlightPlan | undefined): Promise<WebpageCaptureResult> => {
    const problem = pagePlacementProblem(payload, options.projectId);
    if (problem) throw new Error(problem);
    if (!options.savedPages) throw new Error("Saved page access is unavailable.");
    const { signal, ...access } = options.savedPages;
    const reference = { ...options.reference, occurrenceId: payload.payloadId }, { principal, projectRoot, projectId } = options;
    const savedPage = { ...access, projectId, pin: savedPagePin(source) };
    const authority = { projectRoot, reference, principal, ...(signal && { signal }) };
    const attached = await attachSavedPage({ ...authority, ...savedPage });
    const overview = await new SavedPagePicture(attached.page, attached.readStrip).overview();
    const { raster } = attached.page;
    if (raster.width !== source.pictureWidth || raster.height !== source.pictureHeight || overview.digest !== source.rasterDigest ||
        overview.width !== source.width || overview.height !== source.height)
      throw new Error("The saved page differs from the one this script names.");
    const still = await publishPinnedPageStill(projectRoot, projectId, source, overview.bytes);
    const delivery = plan && options.ordinaryPdf
      ? await prepareOrdinaryPdfSpotlight({ ...authority, savedPage }, plan, options.ordinaryPdf.budget) : undefined;
    return { payloadId: payload.payloadId, label: "Saved page", status: attached.reused ? "reused" : "ready", reason: null,
      rasterPath: still.path, captureId: source.savedPageId, revisionId: null, artifactDigest: source.rasterDigest,
      selectedPage: source, ...(delivery && { ordinaryPdfDelivery: delivery }) };
  };
  const preparePayload = async (payload: VisualPayload, owner: OccurrenceMediaResolutionV2["owner"]): Promise<void> => {
    if (options.only && !options.only.has(payload.payloadId)) return;
    const selectedPdf = options.researchPdf?.pins.get(payload.payloadId);
    const ordinary = options.ordinaryPdf?.requests.get(payload.payloadId);
    if (ordinary && (payload.pictureKind !== "capture" ||
        (payload.source.kind !== "research_page_revision" && payload.source.kind !== "research_saved_page" && !(payload.source.kind === "capture_revision" && payload.source.identity))))
      throw new Error("Ordinary PDF Build requires an exact selected Page occurrence.");
    if (ordinary && ordinary.selection !== "retained" && !options.ordinaryPdf?.enabled)
      throw new Error("New ordinary PDF Build selection is disabled.");
    const kind = payload.source.kind;
    if (ordinary && (kind === "research_saved_page" ? selectedPdf || ordinary.local :
      kind === "research_page_revision" ? !selectedPdf || ordinary.local : !ordinary.local))
      throw new Error("Ordinary PDF Build pin does not match its selected Page kind.");
    if (selectedPdf && (payload.pictureKind !== "capture" || payload.source.kind !== "research_page_revision"))
      throw new Error("Research PDF pin does not identify a Research Page occurrence.");
    if (payload.pictureKind !== "capture") return;
    const source = payload.source;
    if (source.kind === "research_saved_page") {
      if (scope === "capture_handoff") return; // Saved Research pages use the ordinary PDF delivery path.
      captures.push({ ...await prepareSavedPage(payload, source, ordinary?.plan), owner });
      if (ordinary) usedOrdinaryPdf.add(payload.payloadId);
      return;
    }
    const sourceDigest = digest(canonicalJson(source as unknown as JsonValue));
    if (source.kind === "research_page_revision" || (source.kind === "capture_revision" && source.identity)) {
      const problem = pagePlacementProblem(payload, options.projectId);
      if (problem) throw new Error(problem);
      const reference = { ...options.reference, occurrenceId: payload.payloadId };
      let identity: LocalPageCaptureIdentityV2 | ResearchPageRevisionSourceV2;
      let bytes: Buffer;
      let spotlight: WebpageCaptureResult["spotlight"];
      if (source.kind === "research_page_revision") {
        const validateGroups = (revision: Awaited<ReturnType<typeof readPinnedResearchPage>>["revision"]) => {
          const groups = new Set(revision.groups.map(group => group.id));
          if (payload.pagePin?.cuedGroupIds.some(id => !groups.has(id)) ||
              (payload.pageFraming?.target.kind === "group" && !groups.has(payload.pageFraming.target.groupId))) {
            throw new Error("Pinned Research Page group is unavailable.");
          }
        };
        if (selectedPdf && options.researchPdf) {
          const pin = readResearchPdfPagePin(selectedPdf);
          if (!isDeepStrictEqual(pin.source, source)) throw new Error("Research PDF pin does not match the saved Page identity.");
          const client = options.researchPages;
          const attachment = { projectRoot: options.projectRoot,
            projectId: options.projectId, principal: options.principal, reference, pin,
            mode: options.researchPdf.mode, authorize: options.researchPdf.authorize, inspect: options.researchPdf.inspect,
            ...(client?.exactPagePdf && { client: { exactPagePdf: client.exactPagePdf.bind(client) } }),
            ...(options.researchPdf.signal && { signal: options.researchPdf.signal }), validateRevision: validateGroups };
          const attached = await attachPinnedResearchPdf(attachment);
          const delivery = ordinary && options.ordinaryPdf ? await prepareOrdinaryPdfSpotlight({
            projectRoot: options.projectRoot, reference, principal: options.principal,
            ...(options.ordinaryPdf.sandbox && { sandbox: options.ordinaryPdf.sandbox }),
            ...(options.researchPdf.signal && { signal: options.researchPdf.signal }),
            research: attachment,
          }, ordinary.plan, options.ordinaryPdf.budget) : undefined;
          if (delivery) usedOrdinaryPdf.add(payload.payloadId);
          usedPdfPins.add(payload.payloadId);
          captures.push({ payloadId: payload.payloadId, label: "Pinned Research PDF Page",
            status: attached.reused ? "reused" : "ready", reason: null, rasterPath: attached.rasterPath,
            captureId: source.captureId, revisionId: null, artifactDigest: source.rasterDigest,
            selectedPage: source, owner, researchPdf: { path: attached.pdfPath, pin: attached.pin, manifest: attached.manifest },
            ...(delivery && { ordinaryPdfDelivery: delivery }) });
          return;
        }
        if (!options.researchPages) throw new Error("Exact Research Page read is unavailable.");
        identity = source;
        const verified = await readPinnedResearchPage(options.researchPages, source);
        bytes = verified.bytes;
        validateGroups(verified.revision);
        if (payload.pageCues?.length) {
          if (!options.highlightAppearance) throw new Error("The project's highlight settings are unavailable.");
          spotlight = { revision: verified.revision, appearance: resolveHighlightAppearance(options.highlightAppearance) };
        }
      } else {
        if (!options.pinnedLocal || !source.identity) throw new Error("Exact local Page read is unavailable.");
        identity = source.identity;
        if (identity.captureId !== source.captureId || identity.revisionId !== source.revisionId) {
          throw new Error("Pinned local Page identity mismatch.");
        }
        bytes = await readPinnedLocalCapture(options.pinnedLocal, identity, reference, options.principal);
      }
      const still = await publishPinnedPageStill(options.projectRoot, options.projectId, identity, bytes);
      let delivery: OrdinaryPdfSpotlightDelivery | undefined;
      if (ordinary?.local && options.ordinaryPdf) {
        const { saved, service } = ordinary.local;
        const pin = saved.pin;
        if (!("revisionId" in identity) || pin.projectId !== options.projectId ||
            pin.captureId !== identity.captureId || pin.revisionId !== identity.revisionId ||
            pin.rasterDigest !== identity.rasterDigest || pin.rasterArtifactId !== identity.artifactId ||
            saved.useDecisionId !== identity.useDecisionId ||
            (identity.selectionReferenceDigest && saved.selectionReferenceDigest !== identity.selectionReferenceDigest))
          throw new Error("Ordinary local PDF pin does not match the registered Page.");
        delivery = await prepareOrdinaryPdfSpotlight({ projectRoot: options.projectRoot, reference,
          principal: options.principal, service, saved, ...(options.ordinaryPdf.sandbox && { sandbox: options.ordinaryPdf.sandbox }),
          ...(options.ordinaryPdf.signal && { signal: options.ordinaryPdf.signal }) },
        ordinary.plan, options.ordinaryPdf.budget);
        usedOrdinaryPdf.add(payload.payloadId);
      }
      captures.push({ payloadId: payload.payloadId, label: "Pinned Page", status: still.reused ? "reused" : "ready",
        reason: null, rasterPath: still.path, captureId: identity.captureId,
        revisionId: "revisionId" in identity ? identity.revisionId : null, artifactDigest: identity.rasterDigest,
        selectedPage: identity, owner, authoredSourceDigest: sourceDigest, ...(delivery && { ordinaryPdfDelivery: delivery }),
        ...(spotlight && { spotlight }) });
      return;
    }
    if (source.kind === "capture_revision" && options.suppliedPictures?.captureIds.has(source.captureId)) {
      const picture = await readSuppliedPicture({
        ...options.suppliedPictures, captureId: source.captureId, revisionId: source.revisionId,
        projectId: options.projectId, principal: options.principal,
        reference: { ...options.reference, occurrenceId: payload.payloadId },
      });
      captures.push({
        payloadId: payload.payloadId, label: "Supplied page picture", status: "reused", reason: null,
        captureId: source.captureId, revisionId: source.revisionId, rasterPath: picture.rasterPath,
        artifactDigest: picture.digest, highlightRects: picture.metadata.highlightRects,
      });
      return;
    }
    if (source.kind !== "url") return;
    // Every occurrence needs its own authorized selection, even if another
    // occurrence already requested this URL. #39 deduplicates capture jobs;
    // the verified disk cache deduplicates bytes.
    const result = await prepareUrl(payload as VisualPayload & { source: CaptureUrl }, options, store);
    captures.push({ ...result, owner, authoredSourceDigest: sourceDigest });
    if ((result.status === "ready" || result.status === "reused") && result.captureId && result.revisionId) {
      payload.source = { kind: "capture_revision", captureId: result.captureId, revisionId: result.revisionId };
    } else {
      payload.pictureKind = "intentional_placeholder";
      payload.source = { kind: "intentional_placeholder", text: `Webpage ${result.label}: ${result.reason ?? "Unavailable"}` };
      payload.audioPolicy = "mute";
      if ("sourceUsage" in payload) payload.sourceUsage = null;
      if ("selectedSourceRange" in payload) delete payload.selectedSourceRange;
      if ("imageMotion" in payload) delete payload.imageMotion;
    }
  };
  for (const block of document.activeDraft.blocks) {
    // The compiler uses the accepted Resolve cut, not this row's visuals.
    if (scope === "capture_handoff" && "resolveCut" in block && block.resolveCut) continue;
    if (block.type === "visual_only") {
      const owner = { kind: "visual_only_block", blockId: block.id } as const;
      await preparePayload(block.payload, owner);
      for (const visual of block.additionalVisuals ?? []) {
        if (selectedPageIdentity(visual.payload) || (scope === "capture_handoff" && visual.payload.source.kind === "url")) await preparePayload(visual.payload, owner);
      }
    }
    if (block.type === "narration" && block.state === "active") {
      for (const slot of block.primaryVisualSequence?.slots ?? []) {
        if (slot.kind === "content" && slot.payload.kind === "visual") await preparePayload(slot.payload, { kind: "primary_slot", sequenceId: block.primaryVisualSequence!.id, slotId: slot.id });
      }
      for (const overlay of block.overlayEvents) {
        if (scope === "capture_handoff" && (overlay.quoteBox || overlay.lowerThird || overlay.table)) continue;
        await preparePayload(overlay.payload, { kind: "overlay_event", blockId: block.id, overlayEventId: overlay.id });
      }
    }
  }
  if (options.researchPdf && [...options.researchPdf.pins.keys()].some(id => !usedPdfPins.has(id)))
    throw new Error("Research PDF pin does not identify a saved Page occurrence.");
  if (options.ordinaryPdf && [...options.ordinaryPdf.requests.keys()].some(id => !usedOrdinaryPdf.has(id)))
    throw new Error("Ordinary PDF Build request does not identify a saved Page occurrence.");
  return { document, captures };
}

/** Attach a verified Page observation to an independently qualified source
 * descriptor. The trusted host must supply the descriptor from its real still
 * probe; this adapter does not invent a source snapshot, frame map or receipt.
 * The ordinary preparation stage independently rechecks the file and probe.
 */
export async function bindVerifiedPageOccurrence(
  capture: WebpageCaptureResult, descriptor: OccurrenceMediaResolutionV2,
): Promise<OccurrenceMediaResolutionV2> {
  if (capture.researchPdf) throw new Error("A pinned Research PDF requires the PDF Spotlight media preparation path.");
  if (capture.ordinaryPdfDelivery) throw new Error("A pinned local PDF requires the PDF Spotlight media preparation path.");
  return bindQualifiedPage(capture, descriptor);
}

async function bindQualifiedPage(capture: WebpageCaptureResult, descriptor: OccurrenceMediaResolutionV2): Promise<OccurrenceMediaResolutionV2> {
  const page = capture.selectedPage;
  if (!page || !capture.owner || !capture.rasterPath ||
      (capture.status !== "ready" && capture.status !== "reused") ||
      capture.payloadId !== descriptor.payloadId || !isDeepStrictEqual(capture.owner, descriptor.owner) ||
      capture.artifactDigest !== page.rasterDigest || descriptor.sourceSnapshot.contentHash !== page.rasterDigest ||
      (descriptor.sourceSnapshot.system !== "local_import" && descriptor.sourceSnapshot.system !== "captured_frame") ||
      (descriptor.selectedPage && !isDeepStrictEqual(descriptor.selectedPage, page))) {
    throw new Error("Verified Page occurrence or qualified source identity mismatch.");
  }
  const bytes = await readFile(capture.rasterPath);
  if (`sha256:${createHash("sha256").update(bytes).digest("hex")}` !== page.rasterDigest) {
    throw new Error("Verified Page raster changed before binding.");
  }
  return { ...descriptor, selectedPage: structuredClone(page) };
}

/** Path-free compiler data plus exact project-local locators for the trusted
 * frozen Build snapshot. The raster remains the independent source descriptor. */
export async function bindVerifiedOrdinaryPdfOccurrence(
  capture: WebpageCaptureResult, descriptor: OccurrenceMediaResolutionV2,
): Promise<{ descriptor: OccurrenceMediaResolutionV2; delivery: OrdinaryPdfDeliveryV1; mediaPaths: Record<string, string> }> {
  const prepared = capture.ordinaryPdfDelivery;
  if (!prepared) throw new Error("Missing verified ordinary PDF delivery.");
  const bound = await bindQualifiedPage(capture, descriptor);
  const selectedPage = bound.selectedPage!;
  const pin = prepared.pin;
  const research = "researchPin" in pin ? pin.researchPin : undefined;
  if ("savedPagePin" in pin ? !("savedPageId" in selectedPage) || !isDeepStrictEqual(pin.savedPagePin, savedPagePin(selectedPage)) :
    research ? !isDeepStrictEqual(research.source, selectedPage) || !capture.researchPdf ||
      !isDeepStrictEqual(research, capture.researchPdf.pin) :
      !("revisionId" in selectedPage) || !("revisionId" in pin) ||
      pin.captureId !== selectedPage.captureId || pin.revisionId !== selectedPage.revisionId ||
      pin.rasterArtifactId !== selectedPage.artifactId || pin.rasterDigest !== selectedPage.rasterDigest ||
      pin.projectId !== selectedPage.projectId) throw new Error("Ordinary PDF and registered Page pin differ.");
  const mediaPaths: Record<string, string> = {};
  const artifact = (key: string, path: string, picture: { digest: string; width: number; height: number }) => {
    mediaPaths[key] = path;
    return { digest: picture.digest, width: picture.width, height: picture.height };
  };
  const segments: OrdinaryPdfDeliveryV1["segments"] = prepared.segments.map(segment => {
    const { firstFrame, endFrame } = segment;
    const prefix = `ordinary-pdf:${capture.payloadId}:${firstFrame}`;
    const frames = prepared.cameraFrames.slice(firstFrame, endFrame).map(sample => structuredClone(sample));
    if (segment.kind === "fill") return { kind: "fill", firstFrame, endFrame, frames };
    const mattes = segment.mattes.map(matte => ({
      firstFrame: matte.firstFrame, endFrame: matte.endFrame,
      pictureDigest: matte.receipt.picture.hash,
      receiptDigest: digest(canonicalJson(matte.receipt as unknown as JsonValue)),
      artifact: artifact(`${prefix}:matte:${matte.firstFrame}`, matte.path, matte),
    }));
    if (segment.kind === "still") return { kind: "still", firstFrame, endFrame, frames, mattes, cameraBaked: true,
      picture: artifact(`${prefix}:picture`, segment.picture.path, segment.picture.verified) };
    mediaPaths[`${prefix}:manifest`] = segment.picture.manifestPath;
    return { kind: "sequence", firstFrame, endFrame, cameraBaked: true, manifestDigest: segment.picture.manifestDigest, mattes,
      frames: segment.picture.manifest.frames.map(frame => ({
        frame: frame.frame, geometry: structuredClone(frame.geometry),
        picture: artifact(`${prefix}:frame:${frame.frame}`, join(segment.picture.path, frame.name), frame),
      })) };
  });
  const { projectId } = pin;
  let frozen: OrdinaryPdfDeliveryV1["pin"];
  if ("savedPagePin" in pin) {
    if (!("savedPageId" in selectedPage)) throw new Error("Saved page and registered Page pin differ.");
    frozen = { projectId, selectedPage };
  } else {
    const { rasterArtifactId, pdfArtifactId, pdfDigest, manifestDigest } = "researchPin" in pin ? pin.researchPin : pin;
    frozen = { projectId, selectedPage, rasterArtifactId, pdfArtifactId, pdfDigest, manifestDigest, pageIndex: research?.pageIndex ?? 1 };
  }
  return { descriptor: bound, mediaPaths, delivery: { payloadId: bound.payloadId, pin: frozen,
    clock: prepared.clock, output: prepared.output, boundaryFill: prepared.boundaryFill, segments } };
}
