import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import type {
  AbandonAttemptResponse,
  CaptureProfileV1,
  CommitAttemptResponse,
  FailAttemptResponse,
  LeaseAssignment,
  LeaseProof,
  StagedObjectDescriptor,
  StagingGrant,
} from "@vera/contracts";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type Request,
  type Route,
} from "playwright";

import { validateCaptureObservationProvenance } from "./contracts.js";
import { canonicalJson, sha256, type JsonValue } from "./crypto.js";
import { captureFailureRecovery } from "./errors.js";
import { captureConfigurationVersionId } from "./identities.js";
import type { StagedObject } from "./object-store.js";
import {
  CaptureDenied,
  inspectPublicUrl,
  PublicEgressGuard,
  type GuardedResponse,
} from "./policy.js";
import {
  CAPTURE_PROFILE_V1_DIGEST,
  CAPTURE_PROFILE_V2_DIGEST,
  ORDINARY_PAGE_ENGINE_PROFILE,
  OUTPUT_HEIGHT,
  OUTPUT_WIDTH,
  YOUTUBE_WATCH_CAPTURE_PROFILE,
} from "./profile.js";
import { locatePassage, type PassageRect } from "./passage.js";
import { observationProfileName, observationSchemaVersion, type CaptureObservationProvenance } from "./observation-provenance.js";
import { qualifiedWatchVideoId, youTubeWatchAdapter } from "./youtube-watch.js";
import type { PdfObservation, PdfObservationQualification } from "./pdf-observation.js";
import { createOrdinaryPageEngineCapture, isOrdinaryPageEngineUrl, type OrdinaryPageEngineQualification, type OrdinaryPageGeometry } from "./ordinary-page-engine.js";
import { ordinaryPagePdfAdapter } from "./ordinary-page-pdf.js";
import type { CaptureService } from "./service.js";

export type CaptureWorkerProtocolPort = Pick<
  CaptureService,
  | "abandonAttempt"
  | "claimLease"
  | "commitAttempt"
  | "failAttempt"
  | "recordNavigationStart"
  | "renewLease"
  | "requestStagingGrants"
  | "stageObject"
  | "startAttempt"
>;

export interface CaptureWorkerRuntime {
  readonly browserBuild: string;
  readonly evidenceClass: "live" | "synthetic";
  readonly installationId: string;
  readonly os: string;
  readonly resolverName: string;
  readonly sandbox: "container" | "process" | "synthetic_fixture";
  readonly workerBuildDigest: string;
  readonly workerBuildId: string;
}

export interface LocalCaptureWorkerDependencies {
  readonly guardFactory: (profile: CaptureProfileV1) => PublicEgressGuard;
  readonly protocol: CaptureWorkerProtocolPort;
  readonly runtime: CaptureWorkerRuntime;
  readonly youtubePdfQualification?: PdfObservationQualification;
  readonly ordinaryPageQualification?: OrdinaryPageEngineQualification & { readonly chrome?: PdfObservationQualification };
  readonly browserType?: typeof chromium;
  readonly delay?: (milliseconds: number) => Promise<void>;
  readonly id?: () => string;
  readonly now?: () => Date;
}

export interface WorkerIsolationReceipt {
  readonly browserLaunched: boolean;
  readonly directNetworkFallback: false;
  readonly finalCookieCount: 0;
  readonly importedState: false;
  readonly initialCookieCount: 0;
  readonly navigationStarted: boolean;
  readonly persistedStateDiscarded: true;
  readonly realConnectionCount: number;
}

export type CaptureWorkerRunResult =
  | {
      readonly kind: "committed";
      readonly response: CommitAttemptResponse;
      readonly isolation: WorkerIsolationReceipt;
    }
  | {
      readonly kind: "failed";
      readonly response: FailAttemptResponse | AbandonAttemptResponse;
      readonly denial: {
        readonly code: string;
        readonly navigationStarted: boolean;
        readonly phase: CaptureDenied["phase"];
      };
      readonly isolation: WorkerIsolationReceipt;
    };

interface BrowserObservation {
  readonly highlightRects: readonly PassageRect[];
  readonly raster: Buffer;
  readonly pdfObservation?: PdfObservation;
  readonly engineGeometry?: OrdinaryPageGeometry;
  readonly pageEngine?: { name: string; version: string };
  readonly title: string | null;
  readonly warnings: readonly string[];
}

interface NetworkObservation {
  readonly frames: readonly JsonValue[];
  readonly responses: readonly GuardedResponse[];
  readonly subresources: readonly JsonValue[];
  readonly topLevel: GuardedResponse;
}

interface RouteCounters {
  frameRequests: number;
  subresourceRequests: number;
  topLevelRequests: number;
  totalBytes: number;
  totalRequests: number;
}

interface BrowserRouteState {
  consumedTopLevel: boolean;
  readonly counters: RouteCounters;
  readonly diagnostics: JsonValue[];
  fatal: CaptureDenied | null;
  readonly frames: JsonValue[];
  readonly responses: GuardedResponse[];
  readonly subresources: JsonValue[];
  tail: Promise<void>;
  readonly warnings: Set<string>;
}

const blockedCapabilities = [
  "downloads",
  "file_access",
  "forms",
  "local_network",
  "permissions",
  "popups",
  "printing",
  "web_rtc",
  "web_sockets",
  "write_clipboard",
] as const;

function leaseProof(
  assignment: LeaseAssignment,
  workerInstallationId: string,
  attemptId: string | null,
): LeaseProof {
  return {
    workerInstallationId,
    jobId: assignment.jobId,
    leaseId: assignment.leaseId,
    leaseEpoch: assignment.leaseEpoch,
    attemptId,
    leaseCapability: assignment.leaseCapability,
  };
}

function stagedDescriptor(staged: StagedObject, profile?: CaptureProfileV1, geometry?: OrdinaryPageGeometry): StagedObjectDescriptor {
  if (staged.purpose === "pdf") throw new Error("PDF staging requires the internal representation path.");
  if (staged.purpose === "raster") {
    return {
      stagingObjectId: staged.stagingObjectId,
      grantId: staged.grantId,
      purpose: "raster",
      digest: staged.digest,
      byteLength: staged.byteLength,
      mimeType: "image/png",
      width: geometry ? Math.round(geometry.viewport.width * geometry.deviceScaleFactor) : profile ? profile.render.viewportWidth * profile.render.deviceScaleFactor : OUTPUT_WIDTH,
      height: geometry ? Math.round(geometry.viewport.height * geometry.deviceScaleFactor) : profile ? profile.render.viewportHeight * profile.render.deviceScaleFactor : OUTPUT_HEIGHT,
      encoding: "png",
      color: "srgb",
      alpha: "opaque",
    };
  }
  return {
    stagingObjectId: staged.stagingObjectId,
    grantId: staged.grantId,
    purpose: "provenance",
    digest: staged.digest,
    byteLength: staged.byteLength,
    mimeType: "application/json",
    encoding: "json",
  };
}

function grantFor(
  grants: readonly StagingGrant[],
  purpose: "provenance" | "raster",
): StagingGrant {
  const grant = grants.find((candidate) => candidate.purpose === purpose);
  if (!grant) throw new Error(`Missing ${purpose} staging grant.`);
  return grant;
}

function safeTitle(value: string): string | null {
  const normalized = value
    // eslint-disable-next-line no-control-regex -- Strip C0 and DEL from untrusted titles.
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 512);
  return normalized || null;
}

function safeResponseHeaders(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  const blocked = new Set([
    "connection",
    "content-length",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "set-cookie",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
  ]);
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !blocked.has(name.toLowerCase())),
  );
}

function routeKind(route: Route): "frame" | "subresource" | "top_level" {
  const request = route.request();
  if (!request.isNavigationRequest()) return "subresource";
  try {
    return request.frame().parentFrame() === null ? "top_level" : "frame";
  } catch {
    return "subresource";
  }
}

function routeFrameDepth(route: Route): number {
  let depth = 0;
  try {
    let frame = route.request().frame().parentFrame();
    while (frame) {
      depth += 1;
      frame = frame.parentFrame();
    }
    return depth;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

function workerAuthorization(
  runtime: CaptureWorkerRuntime,
  decisionId: string,
  at: Date,
): CaptureObservationProvenance["authorization"] {
  return {
    principal: {
      principalKind: "service",
      principalId: runtime.installationId,
    },
    role: "service",
    action: "capture.commit",
    decisionId,
    decision: "allowed",
    decidedAt: at.toISOString(),
    commitRecheck: true,
    originReference: null,
  };
}

function workerRequest(
  assignment: LeaseAssignment,
  at: Date,
): CaptureObservationProvenance["request"] {
  const inspected = inspectPublicUrl(assignment.exactRequestedUrl);
  const regionIntent = assignment.regionIntent ?? { kind: "full_viewport" };
  const profileName = observationProfileName(assignment.profile.profileVersion);
  return {
    triggerKind: "now",
    requestedUrl: inspected.canonicalUrl,
    redactedRequestedUrl: inspected.redactedUrl,
    requestedUrlDigest: sha256(inspected.canonicalUrl),
    requestedUrlFingerprint: sha256(inspected.canonicalUrl).replace(
      "sha256:",
      "hmac-sha256:",
    ),
    queryKeyNames: [...inspected.queryKeys],
    settingsDigest: assignment.settingsDigest,
    captureProfileId: profileName,
    captureProfileDigest: assignment.profile.profileDigest,
    regionIntent,
    idempotencyScopeDigest: sha256(assignment.jobId),
    idempotencyKeyDigest: sha256(assignment.leaseId),
    requestedAt: assignment.issuedAt,
    enqueuedAt: at.toISOString(),
  };
}

function runtimeRecord(
  runtime: CaptureWorkerRuntime,
  profile: CaptureProfileV1,
  cleanProfileId: string,
): CaptureObservationProvenance["runtime"] {
  const profileName = observationProfileName(profile.profileVersion);
  return {
    workerBuildId: runtime.workerBuildId,
    workerBuildDigest: runtime.workerBuildDigest,
    installationId: runtime.installationId,
    os: runtime.os,
    sandbox: runtime.sandbox,
    browser: "chromium",
    browserVersion: runtime.browserBuild,
    adapterVersion: profile.adapterVersion,
    policyDigest: profile.profileDigest,
    cleanProfileId,
    importedState: false,
    initialCookieCount: 0,
    finalCookieCount: 0,
    persistedStateDiscarded: true,
    javascriptMode: profile.render.javaScript,
    locale: "en-US",
    timezone: "UTC",
    userAgentProfile: profileName,
    viewport: { width: profile.render.viewportWidth, height: profile.render.viewportHeight },
    deviceScaleFactor: profile.render.deviceScaleFactor,
    colorProfile: "srgb",
    outputFormat: "png",
    blockedCapabilities: [...blockedCapabilities],
  };
}

interface RevisionProvenanceInput {
  readonly assignment: LeaseAssignment;
  readonly attemptId: string;
  readonly cleanProfileId: string;
  readonly decisionId: string;
  readonly finishedAt: Date;
  readonly network: NetworkObservation;
  readonly observation: BrowserObservation;
  readonly revisionId: string;
  readonly runtime: CaptureWorkerRuntime;
  readonly startedMonotonic: number;
}

interface TerminalProvenanceInput {
  readonly assignment: LeaseAssignment;
  readonly attemptId: string;
  readonly cleanProfileId: string;
  readonly decisionId: string;
  readonly denial: CaptureDenied;
  readonly finishedAt: Date;
  readonly runtime: CaptureWorkerRuntime;
  readonly startedMonotonic: number;
}

function elapsedMilliseconds(startedMonotonic: number): number {
  return Math.max(0, Math.round(performance.now() - startedMonotonic));
}

function revisionNetwork(
  input: RevisionProvenanceInput,
): CaptureObservationProvenance["network"] {
  const { finishedAt, network, observation, runtime } = input;
  const top = network.topLevel;
  const dnsAdmissions = network.responses
    .flatMap((response) => response.trace.dnsAdmissions)
    .slice(0, 128)
    .map((admission) => ({
      host: admission.host,
      resolver: runtime.resolverName,
      resolvedAt: finishedAt.toISOString(),
      answers: admission.answers.map((answer) => ({ ...answer })),
      admitted: admission.admitted,
    }));
  const peerConnections =
    runtime.evidenceClass === "synthetic"
      ? []
      : network.responses
          .flatMap((response) => response.trace.peerConnections)
          .slice(0, 512)
          .map((peer) => ({
            ...peer,
            addressClass: "public" as const,
            connectedAt: finishedAt.toISOString(),
          }));
  return {
    evidenceClass: runtime.evidenceClass,
    dnsAdmissions,
    peerConnections,
    tls: top.trace.tls,
    redirectChain: top.trace.redirectChain.map((hop) => ({
      sequence: hop.sequence,
      url: hop.canonicalUrl,
      redactedUrl: hop.redactedUrl,
      urlDigest: sha256(hop.canonicalUrl),
      status: hop.status,
      locationDigest: null,
      admitted: hop.admitted,
    })) as CaptureObservationProvenance["network"]["redirectChain"],
    finalUrl: top.finalUrl,
    redactedFinalUrl: top.redactedFinalUrl,
    response: {
      status: top.status,
      contentType: top.headers["content-type"] ?? null,
      contentLength: top.body.byteLength,
      title: observation.title,
      headerDigest: sha256(top.headers),
    },
    frameManifestDigest: sha256(network.frames),
    subresourceManifestDigest: sha256(network.subresources),
    actualConnectionCount: peerConnections.length,
    denial: null,
  } as unknown as CaptureObservationProvenance["network"];
}

function provenanceTiming(
  assignment: LeaseAssignment,
  runtime: CaptureWorkerRuntime,
  finishedAt: Date,
  durationMilliseconds: number,
  terminal: boolean,
): CaptureObservationProvenance["timing"] {
  return {
    serverStartedAt: assignment.issuedAt,
    workerStartedAt: assignment.issuedAt,
    workerFinishedAt: finishedAt.toISOString(),
    durationMilliseconds,
    settleOutcome: terminal ? "not_reached" : "quiet_window",
    settleMilliseconds: terminal
      ? 0
      : assignment.profile.stability.settleMilliseconds,
    navigationDeadlineMilliseconds:
      assignment.profile.limits.navigationMilliseconds,
    jobDeadlineMilliseconds:
      assignment.profile.stability.hardDeadlineMilliseconds,
    retryNumber: assignment.leaseEpoch - 1,
    retryBudget: assignment.profile.limits.retries,
    leaseHistory: [
      {
        event: "claimed",
        leaseEpoch: assignment.leaseEpoch,
        at: assignment.issuedAt,
        deadline: assignment.expiresAt,
        workerInstallationId: runtime.installationId,
      },
      {
        event: terminal ? "failed" : "started",
        leaseEpoch: assignment.leaseEpoch,
        at: finishedAt.toISOString(),
        deadline: assignment.expiresAt,
        workerInstallationId: runtime.installationId,
      },
    ],
    milestones: [
      {
        name: "lease_claimed",
        wallAt: assignment.issuedAt,
        monotonicMilliseconds: 0,
      },
      {
        name: terminal ? "terminal" : "rasterized",
        wallAt: finishedAt.toISOString(),
        monotonicMilliseconds: durationMilliseconds,
      },
    ],
    captureInstant: terminal ? null : finishedAt.toISOString(),
  };
}

function buildRevisionProvenance(
  input: RevisionProvenanceInput,
): CaptureObservationProvenance {
  const {
    assignment,
    attemptId,
    cleanProfileId,
    decisionId,
    finishedAt,
    observation,
    revisionId,
    runtime,
    startedMonotonic,
  } = input;
  const duration = elapsedMilliseconds(startedMonotonic);
  const geometry = observation.engineGeometry ?? {
    viewport: { width: assignment.profile.render.viewportWidth, height: assignment.profile.render.viewportHeight },
    deviceScaleFactor: assignment.profile.render.deviceScaleFactor,
  };
  const width = Math.round(geometry.viewport.width * geometry.deviceScaleFactor);
  const height = Math.round(geometry.viewport.height * geometry.deviceScaleFactor);

  const warnings = observation.warnings.map((code) => ({
    code,
    message: "The capture policy blocked or bounded a page behavior.",
  }));
  const value = {
    schemaVersion: observationSchemaVersion(assignment.profile.profileVersion),
    recordType: "revision_observation",
    identity: {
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
    },
    authorization: workerAuthorization(runtime, decisionId, finishedAt),
    request: workerRequest(assignment, finishedAt),
    network: revisionNetwork(input),
    runtime: { ...runtimeRecord(runtime, assignment.profile, cleanProfileId), ...(observation.pageEngine ? { browser: "synthetic_fixture", browserVersion: observation.pageEngine.version, pageEngine: observation.pageEngine, ...geometry } : {}) },
    timing: provenanceTiming(
      assignment,
      runtime,
      finishedAt,
      duration,
      false,
    ),
    output: {
      raster: {
        artifactId: randomUUID(),
        digest: sha256(observation.raster),
        byteLength: observation.raster.byteLength,
        mediaType: "image/png",
      },
      encoding: "png",
      width,
      height,
      capturedRegion: {
        x: 0,
        y: 0,
        width,
        height,
      },
      highlightRects: observation.highlightRects,
      decoder: "pngjs-7",
      byteIdentity: "new_raster",
      baselineRevisionId: null,
      reusedRasterArtifactId: null,
      stagedAt: finishedAt.toISOString(),
      committedAt: finishedAt.toISOString(),
    },
    change: {
      classification: "first_observation",
      baselineRevisionId: null,
      pixelChanged: null,
      byteChanged: null,
      reviewRequired: warnings.length > 0,
      signals: [],
    },
    honesty: {
      statement:
        "Observed facts and unavailable facts are explicitly distinguished.",
      classification: warnings.length === 0 ? "complete" : "partial",
      partialReason:
        warnings.length === 0
          ? null
          : "One or more public page resources or capabilities were blocked.",
      warnings,
      unavailableObservations:
        runtime.evidenceClass === "synthetic"
          ? [
              {
                field: "network.tls",
                reason: "Synthetic transport does not create a real connection.",
              },
            ]
          : [],
      redactionPolicyVersion: "vera-url-redaction-v1",
    },
    terminal: null,
  } as unknown as CaptureObservationProvenance;
  validateCaptureObservationProvenance(value);
  return value;
}

function buildTerminalProvenance(
  input: TerminalProvenanceInput,
): CaptureObservationProvenance {
  const {
    assignment,
    attemptId,
    cleanProfileId,
    decisionId,
    denial,
    finishedAt,
    runtime,
    startedMonotonic,
  } = input;
  const inspected = inspectPublicUrl(assignment.exactRequestedUrl);
  const outcome = denial.phase === "response" || captureFailureRecovery(denial.code) === "retry"
    ? "failed" : "denied";
  const terminalPhase =
    denial.phase === "url_parse"
      ? "policy"
      : denial.phase === "redirect"
        ? "navigation"
        : denial.phase === "frame" ||
            denial.phase === "subresource" ||
            denial.phase === "response"
          ? "render"
          : denial.phase;
  const value = {
    schemaVersion: observationSchemaVersion(assignment.profile.profileVersion),
    recordType: "terminal_attempt_evidence",
    identity: {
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
    },
    authorization: workerAuthorization(runtime, decisionId, finishedAt),
    request: workerRequest(assignment, finishedAt),
    network: {
      evidenceClass: runtime.evidenceClass,
      dnsAdmissions: [],
      peerConnections: [],
      tls: {
        availability: "unavailable",
        protocol: null,
        cipher: null,
        peerCertificateSha256: null,
        unavailableReason:
          "The attempt ended before a verified TLS observation was retained.",
      },
      redirectChain: [
        {
          sequence: 0,
          url: inspected.canonicalUrl,
          redactedUrl: inspected.redactedUrl,
          urlDigest: sha256(inspected.canonicalUrl),
          status: null,
          locationDigest: null,
          admitted: false,
        },
      ],
      finalUrl: null,
      redactedFinalUrl: null,
      response: null,
      frameManifestDigest: null,
      subresourceManifestDigest: null,
      actualConnectionCount: 0,
      denial: {
        phase: denial.phase,
        code: denial.code,
        sanitizedMessage: denial.safeMessage,
        navigationStarted: denial.navigationStarted,
      },
    },
    runtime: runtimeRecord(runtime, assignment.profile, cleanProfileId),
    timing: provenanceTiming(
      assignment,
      runtime,
      finishedAt,
      elapsedMilliseconds(startedMonotonic),
      true,
    ),
    output: null,
    change: null,
    honesty: {
      statement:
        "Observed facts and unavailable facts are explicitly distinguished.",
      classification: outcome === "denied" ? "terminal_denial" : "terminal_failure",
      partialReason: denial.safeMessage,
      warnings: [],
      unavailableObservations: [
        {
          field: "network.response",
          reason: "The attempt ended before a committable response was observed.",
        },
      ],
      redactionPolicyVersion: "vera-url-redaction-v1",
    },
    terminal: {
      outcome,
      code: denial.code,
      sanitizedMessage: denial.safeMessage,
      phase: terminalPhase,
      retryable: captureFailureRecovery(denial.code) === "retry",
      navigationStarted: denial.navigationStarted,
      leaseDisposition: "consumed",
    },
  } as unknown as CaptureObservationProvenance;
  validateCaptureObservationProvenance(value);
  return value;
}

export class LocalPublicPageCaptureWorker {
  private readonly browserType: typeof chromium;
  private readonly delay: (milliseconds: number) => Promise<void>;
  private readonly id: () => string;
  private readonly now: () => Date;
  private active = 0;
  private readonly ordinaryCapture: ReturnType<typeof createOrdinaryPageEngineCapture> | undefined;

  constructor(private readonly dependencies: LocalCaptureWorkerDependencies) {
    this.browserType = dependencies.browserType ?? chromium;
    this.ordinaryCapture = dependencies.ordinaryPageQualification ? createOrdinaryPageEngineCapture(dependencies.ordinaryPageQualification) : undefined;
    this.delay =
      dependencies.delay ??
      (async (milliseconds) =>
        await new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
    this.id = dependencies.id ?? randomUUID;
    this.now = dependencies.now ?? (() => new Date());
  }

  async runOnce(): Promise<CaptureWorkerRunResult> {
    if (this.active >= (this.dependencies.youtubePdfQualification || this.ordinaryCapture ? 1 : 2)) {
      throw new Error("The worker concurrency limit is already reached.");
    }
    this.active += 1;
    try {
      return await this.executeOnce();
    } finally {
      this.active -= 1;
    }
  }

  private async executeOnce(): Promise<CaptureWorkerRunResult> {
    const { protocol, runtime } = this.dependencies;
    // Watch provenance v2 is synthetic only, so a live worker never offers the
    // profile. The PDF is a further opt-in; without it the capture keeps its PNG.
    const watchAdmitted = runtime.evidenceClass === "synthetic" && runtime.sandbox === "synthetic_fixture";
    const ordinaryAdmitted = watchAdmitted && this.ordinaryCapture !== undefined;
    const qualification = watchAdmitted ? this.dependencies.youtubePdfQualification : undefined;
    const claimed = await protocol.claimLease({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "claim_lease",
      clientRequestId: this.id(),
      workerInstallationId: runtime.installationId,
      supportedProfileDigests: [
        CAPTURE_PROFILE_V1_DIGEST,
        CAPTURE_PROFILE_V2_DIGEST,
        ...(watchAdmitted ? [YOUTUBE_WATCH_CAPTURE_PROFILE.profileDigest] : []),
        ...(ordinaryAdmitted ? [ORDINARY_PAGE_ENGINE_PROFILE.profileDigest] : []),
      ],
    });
    const assignment = claimed.assignment;
    if (
      assignment.profile.profileDigest !== CAPTURE_PROFILE_V1_DIGEST &&
      assignment.profile.profileDigest !== CAPTURE_PROFILE_V2_DIGEST &&
      !(watchAdmitted && assignment.profile.profileDigest === YOUTUBE_WATCH_CAPTURE_PROFILE.profileDigest) &&
      !(ordinaryAdmitted && assignment.profile.profileDigest === ORDINARY_PAGE_ENGINE_PROFILE.profileDigest)
    ) {
      throw new Error("The claimed capture profile is not supported.");
    }
    const cleanProfileId = this.id();
    const started = await protocol.startAttempt({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "start_attempt",
      clientRequestId: this.id(),
      lease: leaseProof(assignment, runtime.installationId, null),
      cleanProfileId,
      browserBuild: runtime.browserBuild,
      adapterVersion: assignment.profile.adapterVersion,
      securityPolicyVersion: assignment.profile.securityPolicyVersion,
    });
    const proof = leaseProof(
      assignment,
      runtime.installationId,
      started.attemptId,
    );
    const startedMonotonic = performance.now();
    let browser: Browser | null = null;
    let context: BrowserContext | null = null;
    let browserLaunched = false;
    let navigationStarted = false;
    let realConnectionCount = 0;
    let heartbeatFailure: unknown;
    const heartbeat = setInterval(() => {
      void protocol
        .renewLease({
          schemaVersion: "public-page-capture-worker/v1",
          messageType: "renew_lease",
          clientRequestId: this.id(),
          lease: proof,
        })
        .catch((error: unknown) => {
          heartbeatFailure = error;
        });
    }, assignment.profile.limits.heartbeatMilliseconds);
    heartbeat.unref();

    try {
      const watch = assignment.profile.profileDigest === YOUTUBE_WATCH_CAPTURE_PROFILE.profileDigest;
      const ordinary = assignment.profile.profileDigest === ORDINARY_PAGE_ENGINE_PROFILE.profileDigest;
      const videoId = watch ? qualifiedWatchVideoId(assignment.exactRequestedUrl) : null;
      if (watch && !videoId) throw new CaptureDenied("invalid_url", "The watch qualification URL is not admitted.", "url_parse");
      const chromeQualification = ordinary ? this.dependencies.ordinaryPageQualification?.chrome : undefined;
      const adapter = videoId ? youTubeWatchAdapter(videoId, () => undefined, qualification) : chromeQualification ? ordinaryPagePdfAdapter(chromeQualification) : undefined;
      const guard = this.dependencies.guardFactory(assignment.profile);
      // Fetch and validate every redirect before untrusted bytes reach Chromium.
      const topLevel = await guard.fetch(assignment.exactRequestedUrl);
      if (ordinary && (!isOrdinaryPageEngineUrl(assignment.exactRequestedUrl) || !isOrdinaryPageEngineUrl(topLevel.finalUrl) || inspectPublicUrl(assignment.exactRequestedUrl).canonicalUrl !== inspectPublicUrl(topLevel.finalUrl).canonicalUrl)) throw new CaptureDenied("invalid_url", "The fixture engine requires an unchanged ordinary page URL.", "url_parse");
      if (runtime.evidenceClass === "live") {
        realConnectionCount += topLevel.trace.actualConnectionCount;
      }
      // A verified top-level authentication/access refusal is not a rendered
      // page or a transport timeout. Do not launch Chromium or publish a raster.
      if (topLevel.status === 401 || topLevel.status === 403) {
        throw new CaptureDenied(
          "origin_capture_refused",
          "The public page refused capture. A supplied picture may be used instead.",
          "response",
        );
      }
      this.assertWithinDeadline(startedMonotonic, assignment.profile);
      if (heartbeatFailure) {
        throw heartbeatFailure instanceof Error
          ? heartbeatFailure
          : new Error("Lease heartbeat failed.");
      }

      const recordNavigation = async () => {
        if (navigationStarted) return;
        await protocol.recordNavigationStart({
          schemaVersion: "public-page-capture-worker/v1",
          messageType: "record_navigation_start",
          clientRequestId: this.id(),
          lease: proof,
          navigationStartedAt: this.now().toISOString(),
          initialUrlDigest: sha256(
            inspectPublicUrl(assignment.exactRequestedUrl).canonicalUrl,
          ),
        });
        navigationStarted = true;
      };
      const region = assignment.regionIntent;
      const engineResult = ordinary && this.ordinaryCapture ? await this.ordinaryCapture({
        url: assignment.exactRequestedUrl, widthPoints: assignment.profile.render.viewportWidth * 0.75,
        ...(region?.kind === "passage" ? { quote: { text: region.exact,
          surroundingWords: { ...(region.prefix === undefined ? {} : { before: region.prefix }),
            ...(region.suffix === undefined ? {} : { after: region.suffix }) } } } : {}),
      }, assignment.profile.stability.hardDeadlineMilliseconds - (performance.now() - startedMonotonic), recordNavigation) : undefined;
      if (engineResult?.kind === "refused") {
        const code = engineResult.reason === "blocked_address" ? "blocked_destination" :
          engineResult.reason === "timed_out" ? "attempt_deadline" : "page_engine_refused";
        throw new CaptureDenied(code, "The ordinary page engine did not retain an observation.", "response", navigationStarted);
      }
      let captured: { observation: BrowserObservation; network: NetworkObservation };
      if (engineResult?.kind === "engine") {
        captured = { observation: { raster: engineResult.raster, title: safeTitle(engineResult.title),
          warnings: engineResult.warnings, highlightRects: engineResult.highlightRects,
          pdfObservation: engineResult.pdfObservation, engineGeometry: engineResult.geometry, pageEngine: engineResult.engine },
          network: { frames: [], responses: [topLevel], subresources: [], topLevel } };
      } else {
        browser = await launchCaptureBrowser(this.browserType);
        browserLaunched = true;
        context = await newCaptureContext(browser, assignment.profile);
        captured = await new PublicPageBrowserCapture(
          assignment.profile, this.delay, undefined, adapter,
          startedMonotonic + assignment.profile.stability.hardDeadlineMilliseconds,
        ).capture(context, guard, topLevel, assignment.regionIntent, recordNavigation);
        if (engineResult?.kind === "chrome" && !captured.observation.pdfObservation)
          captured = { ...captured, observation: { ...captured.observation, pdfObservation: { outcome: "raster_only", reason: engineResult.reason } } };
      }
      if (runtime.evidenceClass === "live") {
        realConnectionCount += captured.network.responses
          .slice(1)
          .reduce(
            (total, response) =>
              total + response.trace.actualConnectionCount,
            0,
          );
      }
      if (heartbeatFailure) {
        throw heartbeatFailure instanceof Error
          ? heartbeatFailure
          : new Error("Lease heartbeat failed.");
      }
      this.assertWithinDeadline(startedMonotonic, assignment.profile);
      await context?.close();
      context = null;
      await browser?.close();
      browser = null;

      const finishedAt = this.now();
      const provenance = this.revisionProvenance(
        assignment,
        started.attemptId,
        cleanProfileId,
        captured.observation,
        captured.network,
        startedMonotonic,
        finishedAt,
      );
      const grants = await protocol.requestStagingGrants({
        schemaVersion: "public-page-capture-worker/v1",
        messageType: "request_staging_grants",
        clientRequestId: this.id(),
        lease: proof,
        purposes: ["raster", "provenance"],
      });
      const rasterStaged = await protocol.stageObject(
        grantFor(grants.grants, "raster").rawGrant,
        runtime.installationId,
        captured.observation.raster,
      );
      const provenanceStaged = await protocol.stageObject(
        grantFor(grants.grants, "provenance").rawGrant,
        runtime.installationId,
        Buffer.from(canonicalJson(provenance as unknown as JsonValue), "utf8"),
      );
      const response = await protocol.commitAttempt({
        schemaVersion: "public-page-capture-worker/v1",
        messageType: "commit_attempt",
        clientRequestId: this.id(),
        lease: proof,
        commitNonce: assignment.commitNonce,
        raster: stagedDescriptor(rasterStaged, assignment.profile, captured.observation.engineGeometry),
        provenanceObject: stagedDescriptor(provenanceStaged),
        warningCodes: [...captured.observation.warnings],
        reviewClassification:
          captured.observation.warnings.length === 0
            ? "ready"
            : "review_required",
      }, watch || ordinary ? captured.observation.pdfObservation ?? { outcome: "raster_only", reason: "not_qualified" } : undefined);
      return {
        kind: "committed",
        response,
        isolation: this.isolationReceipt(
          browserLaunched,
          navigationStarted,
          realConnectionCount,
        ),
      };
    } catch (error) {
      const denial =
        error instanceof CaptureDenied
          ? error
          : new CaptureDenied(
              "browser_failure",
              "The isolated browser could not complete the capture.",
              "response",
              navigationStarted,
            );
      const response = await this.reportFailure(
        assignment,
        proof,
        cleanProfileId,
        denial,
        startedMonotonic,
      );
      return {
        kind: "failed",
        response,
        denial: {
          code: denial.code,
          navigationStarted: denial.navigationStarted,
          phase: denial.phase,
        },
        isolation: this.isolationReceipt(
          browserLaunched,
          navigationStarted,
          realConnectionCount,
        ),
      };
    } finally {
      clearInterval(heartbeat);
      await context?.close().catch(() => undefined);
      await browser?.close().catch(() => undefined);
    }
  }

  private revisionProvenance(
    assignment: LeaseAssignment,
    attemptId: string,
    cleanProfileId: string,
    observation: BrowserObservation,
    network: NetworkObservation,
    startedMonotonic: number,
    finishedAt: Date,
  ): CaptureObservationProvenance {
    return buildRevisionProvenance({
      assignment,
      attemptId,
      cleanProfileId,
      decisionId: this.id(),
      finishedAt,
      network,
      observation,
      runtime: this.dependencies.runtime,
      startedMonotonic,
      revisionId: this.id(),
    });
  }

  private async reportFailure(
    assignment: LeaseAssignment,
    proof: LeaseProof,
    cleanProfileId: string,
    denial: CaptureDenied,
    startedMonotonic: number,
  ): Promise<FailAttemptResponse | AbandonAttemptResponse> {
    const provenance = buildTerminalProvenance({
      assignment,
      attemptId: proof.attemptId!,
      cleanProfileId,
      decisionId: this.id(),
      denial,
      finishedAt: this.now(),
      runtime: this.dependencies.runtime,
      startedMonotonic,
    });
    const grants = await this.dependencies.protocol.requestStagingGrants({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "request_staging_grants",
      clientRequestId: this.id(),
      lease: proof,
      purposes: ["raster", "provenance"],
    });
    const staged = await this.dependencies.protocol.stageObject(
      grantFor(grants.grants, "provenance").rawGrant,
      this.dependencies.runtime.installationId,
      Buffer.from(canonicalJson(provenance as unknown as JsonValue), "utf8"),
    );
    return await this.dependencies.protocol.failAttempt({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "fail_attempt",
      clientRequestId: this.id(),
      lease: proof,
      terminalCode: denial.code,
      navigationStarted: denial.navigationStarted,
      retryable: captureFailureRecovery(denial.code) === "retry",
      terminalEvidenceObject: stagedDescriptor(staged),
    });
  }

  private assertWithinDeadline(
    startedMonotonic: number,
    profile: CaptureProfileV1,
  ): void {
    if (
      performance.now() - startedMonotonic >=
      profile.stability.hardDeadlineMilliseconds
    ) {
      throw new CaptureDenied(
        "attempt_deadline",
        "The capture exceeded its hard deadline.",
        "response",
      );
    }
  }

  private isolationReceipt(
    browserLaunched: boolean,
    navigationStarted: boolean,
    realConnectionCount: number,
  ): WorkerIsolationReceipt {
    return {
      browserLaunched,
      directNetworkFallback: false,
      finalCookieCount: 0,
      importedState: false,
      initialCookieCount: 0,
      navigationStarted,
      persistedStateDiscarded: true,
      realConnectionCount,
    };
  }
}

export async function launchCaptureBrowser(
  browserType = chromium,
  timeout?: number,
): Promise<Browser> {
  return await browserType.launch({
    chromiumSandbox: true,
    ...(timeout === undefined ? {} : { timeout }),
    env: { LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", TZ: "UTC" },
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-features=MediaRouter",
      "--disable-sync",
      "--force-color-profile=srgb",
      "--no-default-browser-check",
      "--no-first-run",
      "--renderer-process-limit=6",
    ],
  });
}

export async function newCaptureContext(
  browser: Browser,
  profile: CaptureProfileV1,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    acceptDownloads: false,
    bypassCSP: false,
    colorScheme: "light",
    deviceScaleFactor: profile.render.deviceScaleFactor,
    javaScriptEnabled:
      profile.render.javaScript === "sandboxed_bounded",
    locale: "en-US",
    permissions: [],
    reducedMotion: "reduce",
    serviceWorkers: "block",
    timezoneId: "UTC",
    userAgent: profile.render.userAgent,
    viewport: {
      width: profile.render.viewportWidth,
      height: profile.render.viewportHeight,
    },
  });
  if ((await context.cookies()).length !== 0) {
    throw new CaptureDenied(
      "ambient_state_detected",
      "The disposable browser did not start empty.",
      "response",
    );
  }
  return context;
}

/** One browser request and what the guard did with it. No query, headers or body. */
export interface CaptureRequestLogEntry {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly resourceType: string;
  outcome: "pending" | "allowed" | "blocked";
  reason: string | null;
  status: number | null;
  bytes: number | null;
}

/**
 * Provider-specific steps for one capture. The leased worker never supplies one,
 * so its captures keep the fixed GET/HEAD behavior.
 */
export interface CapturePageAdapter {
  readonly prepareViewport: (page: Page) => Promise<void>;
  /** Internal opt-in, called only after the guarded PNG from this same Page. */
  readonly capturePdf?: (page: Page, raster: Buffer) => Promise<PdfObservation>;
  /** Separate opt-in for the settled passage viewport; watch adapters never use it. */
  readonly capturePassagePdf?: (page: Page, raster: Buffer) => Promise<PdfObservation>;
  /** Absent means every POST is blocked. The returned URL and body are what is sent. */
  readonly admitPost?: (
    request: Request,
  ) => { readonly url: string; readonly body: Buffer } | { readonly refused: string };
  /** Another size limit for this response. Absent or undefined keeps the profile's. */
  readonly maxResponseBytes?: (request: Request, url: URL) => number | undefined;
  /** Another download limit for the whole capture. Absent keeps the profile's. */
  readonly maxTotalBytes?: number;
  /** Other request-count limits for the whole capture. Absent keeps the profile's. */
  readonly maxSubresourceRequests?: number;
  readonly maxTotalRequests?: number;
  /** Another attempt deadline, applied by whoever times the capture. */
  readonly attemptMilliseconds?: number;
  readonly onRequest?: (entry: CaptureRequestLogEntry) => void;
  readonly onFailure?: (page: Page) => Promise<void>;
}

function requestLogEntry(request: Request): CaptureRequestLogEntry {
  const url = new URL(request.url());
  const web = url.protocol === "https:" || url.protocol === "http:";
  return {
    method: request.method(),
    host: web ? url.hostname : url.protocol,
    path: web ? url.pathname : "",
    resourceType: request.resourceType(),
    outcome: "pending",
    reason: null,
    status: null,
    bytes: null,
  };
}

/** The PNG is already taken. A print or inspection that hangs must not cost it. */
const PDF_MILLISECONDS = 12_000;
/** Kept back from the PDF step to finish the attempt with the PNG. */
const PDF_RESERVE_MILLISECONDS = 2_000;
const PDF_TIME_LIMIT: PdfObservation = { outcome: "raster_only", reason: "resource_limit", failureCode: "pdf_time_limit" };
/** After a PDF step that ran out of time, the page itself may never answer. */
const STUCK_PAGE_MILLISECONDS = 500;

async function atMost<T, U>(milliseconds: number, work: Promise<T>, otherwise: U): Promise<T | U> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<U>((resolve) => {
      timer = setTimeout(() => resolve(otherwise), milliseconds);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Shared renderer. Only the leased worker can publish to the capture service. */
export class PublicPageBrowserCapture {
  constructor(
    private readonly profile: CaptureProfileV1,
    private readonly delay: (milliseconds: number) => Promise<void>,
    private readonly signal?: AbortSignal,
    private readonly adapter?: CapturePageAdapter,
    /** When the attempt ends, on the `performance.now()` clock. */
    private readonly attemptEndsAt = Number.POSITIVE_INFINITY,
  ) {}

  async capture(
    context: BrowserContext,
    guard: PublicEgressGuard,
    topLevel: GuardedResponse,
    regionIntent: LeaseAssignment["regionIntent"],
    beforeNavigation: () => Promise<void>,
  ): Promise<{
    readonly network: NetworkObservation;
    readonly observation: BrowserObservation;
  }> {
    const { profile } = this;
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(profile.limits.navigationMilliseconds);
    page.setDefaultTimeout(profile.limits.scriptCpuMilliseconds);
    await page.addInitScript(() => {
      const blocked = (): never => {
        throw new DOMException("Blocked by capture policy", "SecurityError");
      };
      Object.defineProperty(window, "open", { value: () => null });
      Object.defineProperty(window, "print", { value: blocked });
      Object.defineProperty(window, "WebSocket", { value: blocked });
      Object.defineProperty(window, "RTCPeerConnection", { value: blocked });
      Object.defineProperty(window, "webkitRTCPeerConnection", {
        value: blocked,
      });
      document.addEventListener("submit", (event) => event.preventDefault(), true);
    });

    const state: BrowserRouteState = {
      consumedTopLevel: false,
      counters: {
        frameRequests: 0,
        subresourceRequests: 0,
        topLevelRequests: 1,
        totalBytes: topLevel.body.byteLength,
        totalRequests: 1,
      },
      diagnostics: [],
      fatal: null,
      frames: [],
      responses: [topLevel],
      subresources: [],
      tail: Promise.resolve(),
      warnings: new Set<string>(),
    };

    await context.routeWebSocket("**/*", async (socket) => {
      state.warnings.add("blocked_web_socket");
      await socket.close({ code: 1008, reason: "Blocked by capture policy" });
    });
    context.on("page", (popup) => {
      if (popup !== page) {
        state.warnings.add("blocked_popup");
        void popup.close();
      }
    });
    context.on("requestfailed", (request) => {
      if (state.diagnostics.length >= profile.limits.diagnostics) return;
      state.diagnostics.push({
        failure:
          request
            .failure()
            ?.errorText.slice(0, profile.limits.diagnosticFieldBytes) ??
          "request_failed",
        resourceType: request.resourceType(),
      });
    });

    await this.installRoutes(context, guard, topLevel, state);

    try {
      return await this.finishBrowserCapture(
        context,
        page,
        regionIntent,
        state,
        beforeNavigation,
      );
    } catch (error) {
      await this.adapter?.onFailure?.(page).catch(() => undefined);
      throw error;
    }
  }

  private async installRoutes(
    context: BrowserContext,
    guard: PublicEgressGuard,
    topLevel: GuardedResponse,
    state: BrowserRouteState,
  ): Promise<void> {
    await context.route("**/*", async (route) => {
      let log: CaptureRequestLogEntry | undefined;
      if (this.adapter?.onRequest) {
        log = requestLogEntry(route.request());
        this.adapter.onRequest(log);
      }
      state.tail = state.tail.then(
        async () => await this.handleRoute(route, guard, topLevel, state, log),
      );
      await state.tail;
    });
  }

  private async handleRoute(
    route: Route,
    guard: PublicEgressGuard,
    topLevel: GuardedResponse,
    state: BrowserRouteState,
    log?: CaptureRequestLogEntry,
  ): Promise<void> {
    const request = route.request();
    const kind = routeKind(route);
    const resourceType = request.resourceType();
    const blocked = async (reason: string): Promise<void> => {
      if (log) Object.assign(log, { outcome: "blocked", reason });
      await route.abort("blockedbyclient");
    };
    try {
      if (state.fatal) {
        await blocked(state.fatal.code);
        return;
      }
      let post: { readonly url: string; readonly body: Buffer } | undefined;
      if (request.method() !== "GET" && request.method() !== "HEAD") {
        const admission =
          request.method() === "POST" && kind === "subresource"
            ? this.adapter?.admitPost?.(request)
            : undefined;
        if (!admission || "refused" in admission) {
          state.warnings.add("blocked_mutation_method");
          await blocked(admission?.refused ?? "blocked_mutation_method");
          return;
        }
        post = admission;
      }
      if (resourceType === "font" || resourceType === "media") {
        const reason =
          resourceType === "font" ? "blocked_web_font" : "blocked_media";
        state.warnings.add(reason);
        await blocked(reason);
        return;
      }
      if (
        kind === "frame" &&
        routeFrameDepth(route) > this.profile.limits.frameDepth
      ) {
        throw new CaptureDenied(
          "resource_limit",
          "The page exceeded the permitted frame depth.",
          "frame",
          true,
        );
      }
      const initialTopLevel =
        kind === "top_level" &&
        !state.consumedTopLevel &&
        inspectPublicUrl(request.url()).canonicalUrl ===
          inspectPublicUrl(topLevel.finalUrl).canonicalUrl;
      if (initialTopLevel) {
        state.consumedTopLevel = true;
        if (log) {
          Object.assign(log, {
            outcome: "allowed",
            status: topLevel.status,
            bytes: topLevel.body.byteLength,
          });
        }
        await route.fulfill({
          status: topLevel.status,
          headers: safeResponseHeaders(topLevel.headers),
          body: topLevel.body,
        });
        return;
      }
      state.counters.totalRequests += 1;
      if (kind === "top_level") state.counters.topLevelRequests += 1;
      else if (kind === "frame") state.counters.frameRequests += 1;
      else state.counters.subresourceRequests += 1;
      this.assertRouteCounters(state.counters, this.profile);
      if (post) state.warnings.add("allowed_provider_read_post");
      const responseLimit = this.adapter?.maxResponseBytes;
      const response = await guard.fetch(
        post?.url ?? request.url(),
        request.method() as "GET" | "HEAD" | "POST",
        {
          ...(this.signal ? { signal: this.signal } : {}),
          ...(post ? { jsonBody: post.body, accept: "application/json" } : {}),
          ...(responseLimit
            ? { maxResponseBytes: (url: URL) => responseLimit(request, url) }
            : {}),
        },
      );
      state.counters.totalBytes += response.body.byteLength;
      this.assertRouteCounters(state.counters, this.profile);
      state.responses.push(response);
      const record = {
        digest: sha256(request.url()),
        kind,
        resourceType,
        status: response.status,
      } as unknown as JsonValue;
      if (kind === "frame") state.frames.push(record);
      else if (kind === "subresource") state.subresources.push(record);
      if (log) {
        Object.assign(log, {
          outcome: "allowed",
          status: response.status,
          bytes: response.body.byteLength,
        });
      }
      await route.fulfill({
        status: response.status,
        headers: safeResponseHeaders(response.headers),
        body: response.body,
      });
    } catch (error) {
      const denial =
        error instanceof CaptureDenied
          ? error
          : new CaptureDenied(
              "guard_failure",
              "The browser request could not be verified safely.",
              kind === "frame" ? "frame" : "subresource",
              true,
            );
      if (
        kind === "top_level" ||
        this.profile.warningPolicy.hardFailureCodes.includes(denial.code)
      ) {
        state.fatal = denial;
      } else {
        state.warnings.add(
          kind === "frame" ? "blocked_frame" : "blocked_subresource",
        );
      }
      await blocked(denial.code);
    }
  }

  private async finishBrowserCapture(
    context: BrowserContext,
    page: Page,
    regionIntent: LeaseAssignment["regionIntent"],
    state: BrowserRouteState,
    beforeNavigation: () => Promise<void>,
  ): Promise<{
    readonly network: NetworkObservation;
    readonly observation: BrowserObservation;
  }> {
    const { profile } = this;
    const topLevel = state.responses[0];
    if (!topLevel) {
      throw new Error("The admitted top-level response is unavailable.");
    }
    await beforeNavigation();
    try {
      await page.goto(topLevel.finalUrl, {
        waitUntil: "domcontentloaded",
        timeout: profile.limits.navigationMilliseconds,
      });
    } catch (error) {
      if (state.fatal !== null) throw state.fatal;
      throw error;
    }
    await this.drainRoutes(state);
    await page.addStyleTag({
      content:
        "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}",
    });
    await this.delay(profile.stability.settleMilliseconds);
    const region = regionIntent ?? { kind: "full_viewport" };
    const highlightRects =
      region.kind === "passage" ? await locatePassage(page, region) : [];
    if (region.kind === "full_viewport") {
      if (this.adapter) {
        await this.adapter.prepareViewport(page);
      } else {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
      }
    }
    const title = safeTitle(await page.title());
    const screenshot = await page.screenshot({
      animations: "disabled",
      caret: "hide",
      fullPage: false,
      omitBackground: false,
      scale: "device",
      type: "png",
    });
    const capturePdf = region.kind === "full_viewport" ? this.adapter?.capturePdf
      : region.kind === "passage" ? this.adapter?.capturePassagePdf
      : undefined;
    if (this.signal || capturePdf) {
      // A request started during rasterization can still invalidate the proof.
      await this.drainRoutes(state);
      this.signal?.throwIfAborted();
    }
    let pdfObservation: PdfObservation | undefined;
    let pdfTimedOut = false;
    if (capturePdf) {
      const beforePrint = state.counters.totalRequests;
      try {
        const milliseconds = Math.min(PDF_MILLISECONDS,
          this.attemptEndsAt - PDF_RESERVE_MILLISECONDS - performance.now());
        pdfObservation = milliseconds > 0
          ? await atMost(milliseconds, capturePdf.call(this.adapter, page, Buffer.from(screenshot)), PDF_TIME_LIMIT)
          : PDF_TIME_LIMIT;
        pdfTimedOut = pdfObservation === PDF_TIME_LIMIT;
      } catch {
        pdfObservation = { outcome: "raster_only", reason: "print_failed" };
      }
      // Do not publish PDF from a changed network observation. A fatal guard
      // refusal still fails the whole attempt, never hides behind PNG fallback.
      await this.drainRoutes(state);
      this.signal?.throwIfAborted();
      if (state.counters.totalRequests !== beforePrint) {
        const printed = pdfObservation.outcome === "pdf" ? pdfObservation : pdfObservation.printed;
        pdfObservation = { outcome: "raster_only", reason: "layout_changed", failureCode: "network_changed",
          ...(printed && { printed: { byteLength: printed.byteLength, printMilliseconds: printed.printMilliseconds } }) };
      }
    }
    await context.clearCookies();
    const storageCleared = page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    // The disposable context drops its storage when it closes in any case.
    if (pdfTimedOut) await atMost(STUCK_PAGE_MILLISECONDS, storageCleared.catch(() => undefined), undefined);
    else await storageCleared;
    if ((await context.cookies()).length !== 0) {
      throw new CaptureDenied(
        "ambient_state_detected",
        "The disposable browser state could not be discarded.",
        "response",
        true,
      );
    }
    return {
      network: {
        frames: state.frames,
        responses: state.responses,
        subresources: state.subresources,
        topLevel,
      },
      observation: {
        highlightRects,
        raster: Buffer.from(screenshot),
        ...(pdfObservation && { pdfObservation }),
        title,
        warnings: [...state.warnings].sort(),
      },
    };
  }

  private async drainRoutes(state: BrowserRouteState): Promise<void> {
    await state.tail;
    if (state.fatal !== null) throw state.fatal;
  }

  private assertRouteCounters(
    counters: RouteCounters,
    profile: CaptureProfileV1,
  ): void {
    const { limits } = profile;
    if (
      counters.topLevelRequests > limits.topLevelRequests ||
      counters.frameRequests > limits.frameRequests ||
      counters.subresourceRequests >
        (this.adapter?.maxSubresourceRequests ?? limits.subresourceRequests) ||
      counters.totalRequests >
        (this.adapter?.maxTotalRequests ?? limits.totalRequests) ||
      counters.totalBytes > (this.adapter?.maxTotalBytes ?? limits.totalBytes)
    ) {
      throw new CaptureDenied(
        "resource_limit",
        "The page exceeded the frozen capture resource profile.",
        "response",
        true,
      );
    }
  }
}
