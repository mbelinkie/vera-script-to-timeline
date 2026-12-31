import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import type {
  AbandonAttemptRequest,
  AbandonAttemptResponse,
  CaptureJobView,
  CaptureRevisionView,
  ClaimLeaseResponse,
  CommitAttemptRequest,
  CommitAttemptResponse,
  FailAttemptRequest,
  FailAttemptResponse,
  LeaseAssignment,
  RecordNavigationStartRequest,
  RecordNavigationStartResponse,
  RenewLeaseRequest,
  RenewLeaseResponse,
  RequestStagingGrantsRequest,
  RequestStagingGrantsResponse,
  StartAttemptRequest,
  StartAttemptResponse,
} from "@vera/contracts";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { validateCaptureObservationProvenance, validateProvenance } from "../src/contracts.js";
import { sha256 } from "../src/crypto.js";
import type { StagedObject } from "../src/object-store.js";
import type { PdfObservation, PdfObservationQualification } from "../src/pdf-observation.js";
import {
  CaptureDenied,
  PublicEgressGuard,
  type DnsResolver,
  type PinnedTransport,
  type TransportRequest,
  type TransportResponse,
} from "../src/policy.js";
import {
  CAPTURE_PROFILE_V1,
  OUTPUT_HEIGHT,
  OUTPUT_WIDTH,
  TALL_CAPTURE_PROFILE,
  YOUTUBE_WATCH_CAPTURE_PROFILE,
} from "../src/profile.js";
import { verifyPng } from "../src/raster.js";
import {
  LocalPublicPageCaptureWorker,
  type CaptureWorkerProtocolPort,
} from "../src/worker.js";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const CAPTURE_ID = "22222222-2222-4222-8222-222222222222";
const JOB_ID = "44444444-4444-4444-8444-444444444441";
const LEASE_ID = "44444444-4444-4444-8444-444444444442";
const ATTEMPT_ID = "55555555-5555-4555-8555-555555555551";
const WORKER_ID = "18181818-1818-4818-8818-181818181818";
const NOW = new Date("2026-09-08T19:00:00.000Z");

const readyRevision = JSON.parse(
  readFileSync(
    new URL(
      "../../../tests/data/issue_39_public_page_capture/api-ready-revision.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { readonly revision: CaptureRevisionView };
const readyJob = JSON.parse(
  readFileSync(
    new URL(
      "../../../tests/data/issue_39_public_page_capture/api-duplicate-recovery.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { readonly job: CaptureJobView };

function sanitizedLaunchDiagnostics(error: unknown): {
  readonly message: string;
  readonly name: string;
  readonly stderr: readonly string[];
} {
  const message = error instanceof Error ? error.message : "Unknown launch error.";
  const sanitize = (value: string): string =>
    value
      .replace(/\b[a-z][a-z\d+.-]*:\/\/\S+/gi, "<URL>")
      .replace(/\/(?:Users|home|tmp|var\/folders)\/\S+/g, "<PATH>");
  const stderr = message
    .split("\n")
    .filter((line) => /\[pid=\d+\]\[err\]/.test(line))
    .map((line) =>
      sanitize(line.replace(/^.*?\[err\]\s*/, "")),
    )
    .filter((line) =>
      /\b(?:ERROR|FATAL|sandbox|namespace|setuid|permission|not permitted|error while loading|cannot open shared object|no such file)\b/i.test(line),
    )
    .slice(-8);
  return {
    message: sanitize(message.split("\n", 1)[0] ?? "Unknown launch error.").slice(
      0,
      240,
    ),
    name: error instanceof Error ? error.name : "UnknownError",
    stderr,
  };
}

it("redacts paths and URLs from launch diagnostics", () => {
  const diagnostic = sanitizedLaunchDiagnostics(
    new Error(
      "https://capture.example.org/page /home/runner/cache\n" +
        "[pid=1][err] ERROR: sandbox denied access to /tmp/profile",
    ),
  );

  expect(diagnostic.message).not.toContain("https://");
  expect(diagnostic.message).not.toContain("/home/");
  expect(diagnostic.stderr).toEqual(["ERROR: sandbox denied access to <PATH>"]);
});

function assignment(url = "https://capture.example.org/story"): LeaseAssignment {
  return {
    projectId: PROJECT_ID,
    captureId: CAPTURE_ID,
    configurationVersion: 1,
    jobId: JOB_ID,
    leaseId: LEASE_ID,
    leaseEpoch: 1,
    attemptId: null,
    leaseCapability: "signed-test-lease-capability",
    capabilityJtiDigest: `sha256:${"11".repeat(32)}`,
    capabilityScopeDigest: `sha256:${"12".repeat(32)}`,
    commitNonce: "commit-nonce-test",
    issuedAt: NOW.toISOString(),
    expiresAt: new Date(NOW.getTime() + 30_000).toISOString(),
    exactRequestedUrl: url,
    settingsDigest: `sha256:${"33".repeat(32)}`,
    regionIntent: { kind: "full_viewport" },
    profile: CAPTURE_PROFILE_V1,
  };
}

class FixtureProtocol implements CaptureWorkerProtocolPort {
  readonly events: string[] = [];
  readonly staged = new Map<string, Buffer>();
  readonly cleanProfileIds: string[] = [];
  committedProvenance: unknown;
  committedRaster: Buffer | null = null;
  committedPdf: PdfObservation | undefined;
  failedProvenance: unknown;

  constructor(private readonly claimedAssignment: LeaseAssignment) {}

  claimLease(): Promise<ClaimLeaseResponse> {
    this.events.push("claim");
    return Promise.resolve({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "lease_claimed",
      requestId: randomUUID(),
      assignment: this.claimedAssignment,
    });
  }

  startAttempt(request: StartAttemptRequest): Promise<StartAttemptResponse> {
    this.events.push("start");
    this.cleanProfileIds.push(request.cleanProfileId);
    return Promise.resolve({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "attempt_started",
      requestId: request.clientRequestId,
      attemptId: ATTEMPT_ID,
      jobId: JOB_ID,
      leaseId: LEASE_ID,
      leaseEpoch: 1,
      startedAt: NOW.toISOString(),
      browserLaunchAuthorized: true,
    });
  }

  recordNavigationStart(
    request: RecordNavigationStartRequest,
  ): Promise<RecordNavigationStartResponse> {
    this.events.push("navigate");
    return Promise.resolve({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "navigation_start_recorded",
      requestId: request.clientRequestId,
      attemptId: ATTEMPT_ID,
      recordedAt: NOW.toISOString(),
    });
  }

  renewLease(request: RenewLeaseRequest): Promise<RenewLeaseResponse> {
    return Promise.resolve({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "lease_renewed",
      requestId: request.clientRequestId,
      leaseId: LEASE_ID,
      leaseEpoch: 1,
      expiresAt: new Date(NOW.getTime() + 30_000).toISOString(),
      renewedAt: NOW.toISOString(),
    });
  }

  requestStagingGrants(
    request: RequestStagingGrantsRequest,
  ): Promise<RequestStagingGrantsResponse> {
    const issuedAt = NOW.toISOString();
    const expiresAt = new Date(NOW.getTime() + 10_000).toISOString();
    return Promise.resolve({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "staging_grants_issued",
      requestId: request.clientRequestId,
      grants: [
        {
          grantId: randomUUID(),
          purpose: "raster",
          rawGrant: "fixture-raster-grant",
          grantDigest: `sha256:${"41".repeat(32)}`,
          attemptId: ATTEMPT_ID,
          leaseEpoch: 1,
          maxBytes: CAPTURE_PROFILE_V1.limits.rasterBytes,
          mimeType: "image/png",
          issuedAt,
          expiresAt,
        },
        {
          grantId: randomUUID(),
          purpose: "provenance",
          rawGrant: "fixture-provenance-grant",
          grantDigest: `sha256:${"42".repeat(32)}`,
          attemptId: ATTEMPT_ID,
          leaseEpoch: 1,
          maxBytes: CAPTURE_PROFILE_V1.limits.rasterBytes,
          mimeType: "application/json",
          issuedAt,
          expiresAt,
        },
      ],
    });
  }

  stageObject(
    rawGrant: string,
    _workerInstallationId: string,
    bytes: Buffer,
  ): Promise<StagedObject> {
    const purpose = rawGrant.includes("raster") ? "raster" : "provenance";
    const stagingObjectId = randomUUID();
    this.staged.set(stagingObjectId, Buffer.from(bytes));
    return Promise.resolve({
      stagingObjectId,
      grantId: randomUUID(),
      projectId: PROJECT_ID,
      jobId: JOB_ID,
      attemptId: ATTEMPT_ID,
      leaseEpoch: 1,
      purpose,
      mimeType: purpose === "raster" ? "image/png" : "application/json",
      byteLength: bytes.byteLength,
      digest: sha256(bytes),
    });
  }

  commitAttempt(request: CommitAttemptRequest, pdf?: PdfObservation): Promise<CommitAttemptResponse> {
    this.events.push("commit");
    this.committedPdf = pdf;
    this.committedRaster = this.staged.get(request.raster.stagingObjectId) ?? null;
    const provenance = this.staged.get(
      request.provenanceObject.stagingObjectId,
    );
    this.committedProvenance = provenance
      ? JSON.parse(provenance.toString("utf8"))
      : null;
    return Promise.resolve({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "attempt_committed",
      requestId: request.clientRequestId,
      job: { ...readyJob.job, jobId: JOB_ID, captureId: CAPTURE_ID },
      revision: {
        ...readyRevision.revision,
        jobId: JOB_ID,
        captureId: CAPTURE_ID,
      },
      recoveredExistingOutcome: false,
    });
  }

  failAttempt(request: FailAttemptRequest): Promise<FailAttemptResponse> {
    this.events.push("fail");
    const provenance = this.staged.get(
      request.terminalEvidenceObject.stagingObjectId,
    );
    this.failedProvenance = provenance
      ? JSON.parse(provenance.toString("utf8"))
      : null;
    return Promise.resolve({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "attempt_failed",
      requestId: request.clientRequestId,
      jobId: JOB_ID,
      attemptId: ATTEMPT_ID,
      jobState: "failed",
      recordedAt: NOW.toISOString(),
    });
  }

  abandonAttempt(
    request: AbandonAttemptRequest,
  ): Promise<AbandonAttemptResponse> {
    return Promise.resolve({
      schemaVersion: "public-page-capture-worker/v1",
      messageType: "attempt_abandoned",
      requestId: request.clientRequestId,
      jobId: JOB_ID,
      attemptId: ATTEMPT_ID,
      recordedAt: NOW.toISOString(),
    });
  }
}

class FixtureResolver implements DnsResolver {
  constructor(private readonly blocked = false) {}

  resolve(host: string): Promise<readonly { address: string; family: 4 }[]> {
    return Promise.resolve([
      {
        address:
          this.blocked && host === "blocked.example.org"
            ? "127.0.0.1"
            : "93.184.216.34",
        family: 4,
      },
    ]);
  }
}

class FixtureTransport implements PinnedTransport {
  readonly requests: TransportRequest[] = [];

  constructor(private readonly redirectToPrivate = false, private readonly status = 200) {}

  request(request: TransportRequest): Promise<TransportResponse> {
    this.requests.push(request);
    const path = request.url.pathname;
    const html =
      path === "/frame"
        ? "<!doctype html><html><body>Guarded frame</body></html>"
        : `<!doctype html><html><head><title>Synthetic public story</title></head>
           <body style="margin:0;background:#fff;color:#111">
             <h1>VERA synthetic capture</h1>
             <iframe src="/frame"></iframe><img src="/asset.txt">
             <script>document.cookie='attempt=ephemeral'; localStorage.setItem('x','1');</script>
           </body></html>`;
    const redirect = this.redirectToPrivate && path === "/story";
    return Promise.resolve({
      status: redirect ? 302 : this.status,
      headers: redirect
        ? { location: "https://blocked.example.org/internal" }
        : {
            "content-type": path === "/asset.txt" ? "text/plain" : "text/html",
          },
      body: Buffer.from(path === "/asset.txt" ? "asset" : html, "utf8"),
      remoteAddress: request.pinnedAddress,
      tls: {
        availability: "not_applicable",
        protocol: null,
        cipher: null,
        peerCertificateSha256: null,
        unavailableReason: "Synthetic transport opened no socket.",
      },
    });
  }
}

function worker(
  protocol: FixtureProtocol,
  resolver: DnsResolver,
  transport: PinnedTransport,
  youtubePdfQualification?: PdfObservationQualification,
): LocalPublicPageCaptureWorker {
  return new LocalPublicPageCaptureWorker({
    protocol,
    ...(youtubePdfQualification && { youtubePdfQualification }),
    guardFactory: (profile) => {
      expect(protocol.events).toEqual(["claim", "start"]);
      return new PublicEgressGuard(resolver, transport, {
        maxDnsAnswers: profile.limits.dnsAnswers,
        maxRedirects: profile.limits.redirects,
        maxResponseBytes: profile.limits.responseBytes,
        timeoutMilliseconds: profile.limits.navigationMilliseconds,
      });
    },
    runtime: {
      browserBuild: "chromium-fixture",
      evidenceClass: "synthetic",
      installationId: WORKER_ID,
      os: "test",
      resolverName: "synthetic-fixture-v1",
      sandbox: youtubePdfQualification ? "synthetic_fixture" : "process",
      workerBuildDigest: `sha256:${"17".repeat(32)}`,
      workerBuildId: "capture-worker-test",
    },
    delay: () => Promise.resolve(),
    now: () => new Date(NOW),
  });
}

describe("LocalPublicPageCaptureWorker browser boundary", () => {
  it("refuses the qualification profile on the production lease path", async () => {
    const protocol = new FixtureProtocol({ ...assignment(), profile: TALL_CAPTURE_PROFILE });
    const transport = new FixtureTransport();
    await expect(worker(protocol, new FixtureResolver(), transport).runOnce())
      .rejects.toThrow("The claimed capture profile is not supported.");
    expect(protocol.events).toEqual(["claim"]);
    expect(transport.requests).toHaveLength(0);
  });

  it("renders a guarded isolated synthetic page as a 3840x2160 PNG", async () => {
    const protocol = new FixtureProtocol(assignment());
    const transport = new FixtureTransport();
    let launchFailure: unknown;
    const originalLaunch = chromium.launch.bind(chromium);
    const launchSpy = vi.spyOn(chromium, "launch").mockImplementation(async (options) => {
      try {
        return await originalLaunch(options);
      } catch (error) {
        launchFailure = error;
        throw error;
      }
    });
    let result: Awaited<ReturnType<LocalPublicPageCaptureWorker["runOnce"]>>;
    try {
      result = await worker(
        protocol,
        new FixtureResolver(),
        transport,
      ).runOnce();
    } finally {
      launchSpy.mockRestore();
    }

    expect(
      result.kind,
      result.kind === "failed"
        ? JSON.stringify({
            denial: result.denial,
            isolation: result.isolation,
            launch: launchFailure
              ? sanitizedLaunchDiagnostics(launchFailure)
              : null,
          })
        : undefined,
    ).toBe("committed");
    expect(result.isolation).toEqual({
      browserLaunched: true,
      directNetworkFallback: false,
      finalCookieCount: 0,
      importedState: false,
      initialCookieCount: 0,
      navigationStarted: true,
      persistedStateDiscarded: true,
      realConnectionCount: 0,
    });
    const committedRaster = protocol.committedRaster;
    expect(committedRaster).not.toBeNull();
    if (!committedRaster) throw new Error("Expected a committed raster.");
    expect(
      verifyPng(committedRaster, {
        expectedWidth: OUTPUT_WIDTH,
        expectedHeight: OUTPUT_HEIGHT,
        maxBytes: CAPTURE_PROFILE_V1.limits.rasterBytes,
        maxPixels: CAPTURE_PROFILE_V1.limits.outputPixels,
      }),
    ).toMatchObject({ width: 3840, height: 2160 });
    validateProvenance(protocol.committedProvenance);
    expect(protocol.committedProvenance).toMatchObject({
      network: {
        actualConnectionCount: 0,
        evidenceClass: "synthetic",
      },
      runtime: {
        browser: "chromium",
        finalCookieCount: 0,
        importedState: false,
        initialCookieCount: 0,
        viewport: { width: 1920, height: 1080 },
        deviceScaleFactor: 2,
      },
      output: { width: 3840, height: 2160 },
    });
    expect(transport.requests.map(({ url }) => url.pathname)).toEqual(
      expect.arrayContaining(["/story", "/frame", "/asset.txt"]),
    );
  }, 30_000);

  it("denies a redirect to a private peer before Chromium launches", async () => {
    const protocol = new FixtureProtocol(assignment());
    const transport = new FixtureTransport(true);

    const result = await worker(
      protocol,
      new FixtureResolver(true),
      transport,
    ).runOnce();

    expect(result).toMatchObject({
      kind: "failed",
      denial: { code: "dns_not_public", navigationStarted: false, phase: "dns" },
      isolation: {
        browserLaunched: false,
        navigationStarted: false,
        realConnectionCount: 0,
      },
    });
    expect(transport.requests).toHaveLength(1);
    validateProvenance(protocol.failedProvenance);
    expect(protocol.events).toEqual(["claim", "start", "fail"]);
  }, 20_000);
  it.each([401, 403])("#1028 offers a supplied picture for an admitted HTTP %i refusal", async (status) => {
    const protocol = new FixtureProtocol(assignment());
    const result = await worker(protocol, new FixtureResolver(), new FixtureTransport(false, status)).runOnce();
    expect(result).toMatchObject({
      kind: "failed", denial: { code: "origin_capture_refused" },
      isolation: { browserLaunched: false, navigationStarted: false },
    });
    validateProvenance(protocol.failedProvenance);
    expect(protocol.failedProvenance).toMatchObject({
      terminal: { code: "origin_capture_refused", retryable: false },
    });
    expect(protocol.events).toEqual(["claim", "start", "fail"]);
  });

  it.each(["connection_timeout", "connection_failed"])("#1028 distinguishes %s from origin refusal", async (code) => {
    const protocol = new FixtureProtocol(assignment());
    const result = await worker(protocol, new FixtureResolver(), {
      request: () => Promise.reject(code === "connection_timeout"
        ? new CaptureDenied(code, "Synthetic timeout", "connect")
        : new Error("Synthetic transport error")),
    }).runOnce();
    expect(result).toMatchObject({
      kind: "failed", denial: { code },
      isolation: { browserLaunched: false, navigationStarted: false },
    });
    validateProvenance(protocol.failedProvenance);
    expect(protocol.failedProvenance).toMatchObject({ terminal: { code, retryable: true } });
  });

});

// This is deliberately a real browser/Poppler check, not a mocked PDF result.
// All content and transport are synthetic, including the two raster assets.
const watchUrl = "https://www.youtube.com/watch?v=fixture0123";

/** The operator's live worker, or the synthetic one, on the checked-in watch page. No socket is opened. */
function watchWorker(protocol: FixtureProtocol, evidenceClass: "live" | "synthetic",
  settle: () => Promise<void>, page?: () => Promise<TransportResponse>): LocalPublicPageCaptureWorker {
  const html = readFileSync(new URL("./fixtures/youtube-watch.html", import.meta.url), "utf8");
  const transport: PinnedTransport = {
    request: (request) => {
      const isPage = request.method === "GET" && !request.url.pathname.includes(".");
      if (isPage && page) return page();
      const isComment = request.url.pathname === "/youtubei/v1/next" && request.method === "POST";
      return Promise.resolve({
        status: isPage || isComment ? 200 : 404,
        headers: { "content-type": isPage ? "text/html; charset=utf-8" : "application/json" },
        body: Buffer.from(isPage ? html : JSON.stringify({ comment: "Top public comment." })),
        remoteAddress: request.pinnedAddress,
        tls: { availability: "not_applicable", protocol: null, cipher: null,
          peerCertificateSha256: null, unavailableReason: "Synthetic transport opened no socket." },
      });
    },
  };
  return new LocalPublicPageCaptureWorker({
    protocol,
    ...(evidenceClass === "live" && { youtubeWatchCaptureEnabled: true }),
    guardFactory: (profile) => new PublicEgressGuard(new FixtureResolver(), transport, {
      maxDnsAnswers: profile.limits.dnsAnswers,
      maxRedirects: profile.limits.redirects,
      maxResponseBytes: profile.limits.responseBytes,
      timeoutMilliseconds: profile.limits.navigationMilliseconds,
    }),
    runtime: {
      browserBuild: "chromium-fixture", evidenceClass, installationId: WORKER_ID,
      os: "test", resolverName: "synthetic-fixture-v1", sandbox: evidenceClass === "live" ? "process" : "synthetic_fixture",
      workerBuildDigest: `sha256:${"17".repeat(32)}`, workerBuildId: "capture-worker-test",
    },
    delay: settle,
    now: () => new Date(NOW),
  });
}

it("commits a watch PNG through the leased worker after more than 30 seconds", async () => {
  const protocol = new FixtureProtocol({ ...assignment(watchUrl), profile: YOUTUBE_WATCH_CAPTURE_PROFILE });
  // Exercise the actual worker's post-render deadline, not the viewport helper.
  const result = await watchWorker(protocol, "synthetic", () => delay(31_000)).runOnce();
  expect(result).toMatchObject({ kind: "committed", isolation: { realConnectionCount: 0 } });
  expect(protocol.events).toEqual(["claim", "start", "navigate", "commit"]);
  expect(protocol.committedRaster).not.toBeNull();
  expect(protocol.committedPdf).toEqual({ outcome: "raster_only", reason: "not_qualified" });
  const provenance = protocol.committedProvenance as { timing: { durationMilliseconds: number } };
  expect(typeof provenance.timing.durationMilliseconds).toBe("number");
  expect(provenance.timing.durationMilliseconds).toBeGreaterThan(30_000);
  expect(provenance.timing.durationMilliseconds).toBeLessThan(60_000);
}, 75_000);

describe("the live worker's time limit", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  /** The attempt clock jumps while the page settles, as if the page had been slow. */
  const slowPage = (milliseconds: number) => () => {
    const clock = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => clock() + milliseconds);
    return Promise.resolve();
  };
  it.each([
    { page: "a watch page", url: watchUrl, profile: YOUTUBE_WATCH_CAPTURE_PROFILE, seconds: 31, kept: true },
    { page: "a watch page", url: watchUrl, profile: YOUTUBE_WATCH_CAPTURE_PROFILE, seconds: 50, kept: true },
    { page: "a watch page", url: watchUrl, profile: YOUTUBE_WATCH_CAPTURE_PROFILE, seconds: 60, kept: false },
    { page: "an article", url: "https://capture.example.org/story", profile: CAPTURE_PROFILE_V1, seconds: 30, kept: false },
  ])("$page that takes $seconds seconds: kept is $kept", async ({ url, profile, seconds, kept }) => {
    const protocol = new FixtureProtocol({ ...assignment(url), profile });
    const result = await watchWorker(protocol, "live", slowPage(seconds * 1000)).runOnce();
    if (kept) {
      expect(result).toMatchObject({ kind: "committed" });
      expect(protocol.committedRaster).not.toBeNull();
      validateCaptureObservationProvenance(protocol.committedProvenance);
      expect(protocol.committedProvenance).toMatchObject({ network: { evidenceClass: "live" }, runtime: { sandbox: "process" },
        timing: { jobDeadlineMilliseconds: 60_000 } });
    } else {
      expect(result).toMatchObject({ kind: "failed", denial: { code: "attempt_deadline" } });
      expect(protocol.committedRaster).toBeNull();
      // The saved record names the limit that was applied.
      expect(protocol.failedProvenance).toMatchObject({ timing: { jobDeadlineMilliseconds: seconds * 1000 } });
    }
  }, 30_000);

  it.each([
    { stuck: "its first response", page: () => new Promise<TransportResponse>(() => {}), events: ["claim", "start", "fail"] },
    { stuck: "drawing the page", settle: () => new Promise<void>(() => {}), events: ["claim", "start", "navigate", "fail"] },
  ])("stops a watch page that never finishes $stuck when its 60 seconds end", async ({ page, settle, events }) => {
    // Only the attempt's own 60-second timer runs early. Everything else keeps its time.
    const timer = globalThis.setTimeout;
    const early = vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, milliseconds?: number, ...rest: []) =>
      timer(run, milliseconds && milliseconds > 59_000 && milliseconds <= 60_000 ? 3_000 : milliseconds, ...rest)));
    const protocol = new FixtureProtocol({ ...assignment(watchUrl), profile: YOUTUBE_WATCH_CAPTURE_PROFILE });
    const result = await watchWorker(protocol, "live", settle ?? (() => Promise.resolve()), page).runOnce();
    expect(early).toHaveBeenCalled();
    const navigationStarted = events.includes("navigate");
    expect(result).toMatchObject({ kind: "failed", denial: { code: "attempt_deadline", navigationStarted } });
    expect(protocol.events).toEqual(events);
    expect(protocol.committedRaster).toBeNull();
    validateCaptureObservationProvenance(protocol.failedProvenance);
  }, 20_000);
});

function colorTile(color: readonly number[]): string {
  const image = new PNG({ width: 48, height: 48 });
  for (let offset = 0; offset < image.data.length; offset += 4) {
    image.data.set([...color, 255], offset);
  }
  return PNG.sync.write(image).toString("base64");
}

function pixelAt(image: PNG, x: number, y: number, scale: number): number[] {
  const offset = (y * scale * image.width + x * scale) * 4;
  return [...image.data.subarray(offset, offset + 3)];
}

function inspectPdf(command: string, args: string[], bytes: Buffer): Buffer {
  return execFileSync(command, args, {
    input: bytes, timeout: 10_000, maxBuffer: 12 * 1024 * 1024,
  });
}

it.each([
  { name: "original", playerX: 40, playerWidth: 560, commentY: 1200, titleWidth: 600 },
  { name: "inset", playerX: 72, playerWidth: 480, commentY: 1104, titleWidth: 180 },
  { name: "compact", playerX: 12, playerWidth: 560, commentY: 1224, titleWidth: 600 },
])("qualifies an actual single-page watch PDF and its paired raster ($name)", async ({
  playerX, playerWidth, commentY, titleWidth,
}) => {
  const title = "A longer title on a second line";
  const thumbnail = [65, 110, 160];
  const avatar = [100, 55, 90];
  const html = readFileSync(new URL("./fixtures/youtube-watch.html", import.meta.url), "utf8")
    .replace("top: 360px;", "top: 510px;")
    .replace("top: 1200px;", `top: ${commentY}px;`)
    .replace("</style>", `
      #player { position:absolute; left:${playerX}px; top:100px; width:${playerWidth}px;
        aspect-ratio:16/9; background:#224db0; }
      #thumbnail { position:absolute; left:8px; top:8px; width:48px; height:40px; }
      #title { position:absolute; left:16px; top:424px; width:${titleWidth}px;
        font:20px/24px Arial; }
      ytd-comment-thread-renderer { position:relative; padding-left:28px; }
      #avatar { position:absolute; left:0; top:0; width:24px; height:24px; }
      #content-text { font:12px/16px Arial; }
    </style>`)
    .replace("<ytd-watch-metadata>", `<div id="player"><img id="thumbnail"
      src="data:image/png;base64,${colorTile(thumbnail)}"></div>
      <div id="title">${title}</div><ytd-watch-metadata>`)
    .replace('id="content-text" style="margin:0"></p>',
      `id="content-text" style="margin:0"></p><img id="avatar" src="data:image/png;base64,${colorTile(avatar)}">`);
  const transport: PinnedTransport = {
    request: (request) => {
      const isPage = request.url.href === watchUrl && request.method === "GET";
      const isComment = request.url.pathname === "/youtubei/v1/next" && request.method === "POST";
      return Promise.resolve({
        status: isPage || isComment ? 200 : 404,
        headers: { "content-type": isPage ? "text/html; charset=utf-8" : "application/json" },
        body: Buffer.from(isPage ? html : JSON.stringify({ comment: "Top public comment." })),
        remoteAddress: request.pinnedAddress,
        tls: { availability: "not_applicable", protocol: null, cipher: null,
          peerCertificateSha256: null, unavailableReason: "Synthetic transport opened no socket." },
      });
    },
  };
  const protocol = new FixtureProtocol({ ...assignment(watchUrl), profile: YOUTUBE_WATCH_CAPTURE_PROFILE });
  const playerRect = { x: playerX, y: 100, width: playerWidth, height: playerWidth * 9 / 16 };
  const pageBox = { x: 0, y: 0, width: 480, height: 1080 };
  let inspected = false;
  let inspectionError: Error | undefined;
  const qualification: PdfObservationQualification = {
    authorizeScope: (page) => Promise.resolve(page.url() === watchUrl),
    inspect: (input) => {
      try {
        expect(input.viewport).toEqual({ width: 640, height: 1440 });
        expect(input.deviceScaleFactor).toBe(3);
        expect(input.playerRect).toEqual(playerRect);
        const info = inspectPdf("pdfinfo", ["-box", "-"], input.bytes).toString();
        expect(info).toMatch(/^Pages:\s+1\s*$/m);
        expect(info).toMatch(/^Encrypted:\s+no\s*$/m);
        expect(info).toMatch(/^Page rot:\s+0\s*$/m);
        for (const box of ["MediaBox", "CropBox"]) {
          const line = info.split("\n").find((entry) => entry.startsWith(`${box}:`));
          expect(line?.split(":")[1]?.trim().split(/\s+/u).map(Number)).toEqual([0, 0, 480, 1080]);
        }
        const text = inspectPdf("pdftotext", ["-layout", "-", "-"], input.bytes).toString();
        expect(text.replace(/\s+/gu, " ")).toContain(title);
        expect(text).toContain("1,234 views");
        expect(text).toContain("First paragraph.");
        expect(text).toContain("Top public comment.");
        expect(text).not.toContain("Suggested video");
        if (titleWidth === 180) expect(text).not.toContain(title);
        const fonts = inspectPdf("pdffonts", ["-"], input.bytes).toString();
        expect(fonts).toMatch(/LiberationSans|Arial/u);
        const rendered = PNG.sync.read(inspectPdf("pdftoppm",
          ["-r", "96", "-singlefile", "-png", "-"], input.bytes));
        const paired = PNG.sync.read(input.raster);
        expect([rendered.width, rendered.height]).toEqual([640, 1440]);
        expect([paired.width, paired.height]).toEqual([1920, 4320]);
        const anchors = [
          { x: playerX + 2, y: 102, color: [34, 77, 176] },
          { x: playerX - 1, y: 102, color: [255, 255, 255] },
          { x: playerX + playerWidth - 2, y: 102, color: [34, 77, 176] },
          { x: playerX + playerWidth + 1, y: 102, color: [255, 255, 255] },
          { x: playerX + 20, y: 120, color: thumbnail },
          { x: 28, y: commentY + 12, color: avatar },
        ];
        for (const { x, y, color } of anchors) {
          expect(pixelAt(paired, x, y, 3)).toEqual(color);
          const actual = pixelAt(rendered, x, y, 1);
          for (const [index, component] of actual.entries()) {
            expect(Math.abs(component - color[index]!)).toBeLessThanOrEqual(3);
          }
        }
        inspected = true;
        return Promise.resolve({ pageCount: 1, encrypted: false, rotation: 0, userUnit: 1,
          mediaBox: pageBox, cropBox: pageBox, scopeVerified: true,
          registrationVerified: true, textLayerVerified: true });
      } catch (error) {
        inspectionError = error instanceof Error ? error : new Error(String(error));
        return Promise.reject(inspectionError);
      }
    },
  };
  const result = await worker(protocol, new FixtureResolver(), transport, qualification).runOnce();
  if (inspectionError) throw inspectionError;
  expect(result.kind).toBe("committed");
  expect(inspected).toBe(true);
  const pdf = protocol.committedPdf;
  const raster = protocol.committedRaster;
  expect(pdf?.outcome).toBe("pdf");
  if (pdf?.outcome !== "pdf" || !raster) throw new Error("Expected actual qualified PDF and PNG.");
  expect(pdf.digest).toBe(sha256(pdf.bytes));
  expect(pdf.byteLength).toBe(pdf.bytes.byteLength);
  expect(pdf.rasterDigest).toBe(sha256(raster));
  expect(pdf.playerRect).toEqual(playerRect);
  expect(pdf.pageBox).toEqual(pageBox);
}, 60_000);
