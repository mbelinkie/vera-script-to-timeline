import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import type { DraftOccurrenceReference, PrincipalRef } from "@vera/contracts";
import { PNG } from "pngjs";

import type { AuthoringReferencePort, ProjectAuthorizationPort } from "../../src/authorization.js";
import { CapabilitySigner, sha256 } from "../../src/crypto.js";
import { applyPdfRepresentationMigration, applyPublicCaptureMigration, SingleClientCaptureDatabase } from "../../src/database.js";
import { RestrictedRequestCipher } from "../../src/envelope.js";
import { MemoryImmutableObjectStore, type ImmutableObjectStorePort } from "../../src/object-store.js";
import type { PdfObservationQualification } from "../../src/pdf-observation.js";
import { PublicEgressGuard, type PinnedTransport } from "../../src/policy.js";
import { YOUTUBE_WATCH_CAPTURE_PROFILE } from "../../src/profile.js";
import { CaptureService } from "../../src/service.js";
import { LocalPublicPageCaptureWorker, type LocalCaptureWorkerDependencies } from "../../src/worker.js";

export const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
export const PRINCIPAL: PrincipalRef = { principalKind: "user", principalId: "33333333-3333-4333-8333-333333333333" };
const WORKER_ID = "18181818-1818-4818-8818-181818181818";
export const watchUrl = "https://www.youtube.com/watch?v=fixture0123";

export function colorTile(color: readonly number[], size = 48): string {
  const image = new PNG({ width: size, height: size });
  for (let offset = 0; offset < image.data.length; offset += 4) image.data.set([...color, 255], offset);
  return `data:image/png;base64,${PNG.sync.write(image).toString("base64")}`;
}

/** The controlled watch page, with a player and title the plain fixture lacks. */
export function watchPage(options: { css?: string; title?: string; player?: string; below?: string; script?: string } = {}): string {
  return readFileSync(new URL("../fixtures/youtube-watch.html", import.meta.url), "utf8")
    .replace("top: 360px;", "top: 510px;")
    .replace("</style>", `
      #player { position: absolute; left: 40px; top: 100px; width: 560px; height: 315px; background: #224db0; }
      #thumbnail { position: absolute; left: 8px; top: 8px; width: 48px; height: 40px; }
      #title { position: absolute; left: 16px; top: 424px; width: 600px; font: 20px/24px Arial; }
      ytd-comment-thread-renderer { position: relative; padding-left: 28px; font: 12px/16px Arial; }
      ${options.css ?? ""}
    </style>`)
    .replace("<ytd-watch-metadata>", `<div id="player"><img id="thumbnail" src="${colorTile([65, 110, 160])}">${options.player ?? ""}</div>
      <div id="title">${options.title ?? "A longer title on a second line"}</div><ytd-watch-metadata>`)
    .replace('<ytd-comments id="comments"></ytd-comments>', `<ytd-comments id="comments"></ytd-comments>${options.below ?? ""}`)
    + (options.script ? `<script>${options.script}</script>` : "");
}

/** Serves the page and its comment data. Nothing opens a socket. */
export function watchTransport(html: string, pageStatus = 200): PinnedTransport & { readonly requested: string[] } {
  const requested: string[] = [];
  return { requested, request: (request) => {
    requested.push(request.url.pathname);
    const page = request.url.href === watchUrl && request.method === "GET";
    const comment = request.url.pathname === "/youtubei/v1/next" && request.method === "POST";
    return Promise.resolve({
      status: page ? pageStatus : comment ? 200 : 404,
      headers: { "content-type": page ? "text/html; charset=utf-8" : "application/json" },
      body: Buffer.from(page ? html : JSON.stringify({ comment: "Top public comment." })),
      remoteAddress: request.pinnedAddress,
      tls: { availability: "not_applicable", protocol: null, cipher: null,
        peerCertificateSha256: null, unavailableReason: "Synthetic transport opened no socket." },
    });
  } };
}

export interface WatchServiceOptions {
  readonly db?: PGlite;
  /** The database already holds an earlier run, with its migrations applied. */
  readonly reopened?: boolean;
  readonly objects?: ImmutableObjectStorePort;
  readonly inspect?: PdfObservationQualification["inspect"];
  /** False leaves out the opt-in representation migration. */
  readonly representation?: boolean;
  readonly youtubeWatchCaptureEnabled?: boolean;
  readonly authorization?: ProjectAuthorizationPort;
  readonly references?: AuthoringReferencePort;
}

const everyone: ProjectAuthorizationPort = {
  authorize: (projectId, principal, action) => Promise.resolve({
    decisionId: randomUUID(), action, principal, projectId, role: "producer", membershipVersion: 1,
    decidedAt: new Date().toISOString(), recheckMode: action === "capture_commit" ? "commit_time" : "every_request",
  }),
};

export async function watchService(options: WatchServiceOptions = {}) {
  const db = options.db ?? new PGlite();
  await db.waitReady;
  if (!options.reopened) {
    await (options.representation === false ? applyPublicCaptureMigration : applyPdfRepresentationMigration)(db);
  }
  await db.query("UPDATE public_page_capture_settings SET enabled = true WHERE setting_name = 'public_page_capture_execution'");
  const objects = options.objects ?? new MemoryImmutableObjectStore();
  const service = new CaptureService({
    authorization: options.authorization ?? everyone,
    youtubeWatchCaptureEnabled: options.youtubeWatchCaptureEnabled ?? true,
    ...(options.inspect && { inspectQualifiedPdf: options.inspect }),
    capabilities: new CapabilitySigner(Buffer.alloc(32, 2)),
    cipher: new RestrictedRequestCipher(Buffer.alloc(32, 1)),
    database: new SingleClientCaptureDatabase(db),
    denialFingerprintKey: Buffer.alloc(32, 3),
    objects,
    references: options.references ?? { validate: () => Promise.resolve() },
    workerAuthorization: { authorize: () => Promise.resolve() },
  });
  return { db, objects, service };
}

export async function requestWatchCapture(service: CaptureService, projectId = PROJECT_ID, principal = PRINCIPAL): Promise<string> {
  const { capture } = await service.createCapture({
    schemaVersion: "public-page-capture-api/v1", messageType: "create_capture", projectId,
    clientRequestId: randomUUID(), idempotencyKey: randomUUID(), requestedUrl: watchUrl,
    regionIntent: { kind: "full_viewport" }, acquisitionPolicy: { kind: "now" },
    captureProfileId: YOUTUBE_WATCH_CAPTURE_PROFILE.profileId,
    captureProfileVersion: YOUTUBE_WATCH_CAPTURE_PROFILE.profileVersion,
  }, principal);
  await service.requestCaptureJob({
    schemaVersion: "public-page-capture-api/v1", messageType: "request_capture_job", projectId,
    captureId: capture.captureId, clientRequestId: randomUUID(), idempotencyKey: randomUUID(),
    expectedCaptureRowVersion: capture.rowVersion,
    trigger: { kind: "now", commandId: randomUUID(), selectionIntent: { kind: "none" } },
  }, principal);
  return capture.captureId;
}

/** The real leased worker, in Chromium, with the synthetic transport. */
export function watchWorker(service: CaptureService, transport: PinnedTransport,
  youtubePdfQualification?: PdfObservationQualification,
  settle: () => Promise<void> = () => Promise.resolve(),
  browserType?: LocalCaptureWorkerDependencies["browserType"]): LocalPublicPageCaptureWorker {
  return new LocalPublicPageCaptureWorker({
    protocol: service,
    ...(youtubePdfQualification && { youtubePdfQualification }),
    ...(browserType && { browserType }),
    guardFactory: (profile) => new PublicEgressGuard(
      { resolve: () => Promise.resolve([{ address: "8.8.8.8", family: 4 }]) }, transport, {
        maxDnsAnswers: profile.limits.dnsAnswers, maxRedirects: profile.limits.redirects,
        maxResponseBytes: profile.limits.responseBytes, timeoutMilliseconds: profile.limits.navigationMilliseconds,
      }),
    runtime: { browserBuild: "chromium-playwright-1.63", evidenceClass: "synthetic", installationId: WORKER_ID,
      os: "test", resolverName: "synthetic-fixture-v1", sandbox: "synthetic_fixture",
      workerBuildDigest: sha256("watch-pdf-test-worker"), workerBuildId: "watch-pdf-test-worker" },
    delay: settle,
  });
}

/** Pins a revision to a saved occurrence, which is what authorizes reading it. */
export async function pinRevision(service: CaptureService, revisionId: string): Promise<DraftOccurrenceReference> {
  const reference: DraftOccurrenceReference = { projectId: PROJECT_ID, kind: "draft_occurrence",
    resourceId: randomUUID(), resourceVersionDigest: sha256("saved"), occurrenceId: randomUUID() };
  await service.addExplicitPin({ schemaVersion: "public-page-capture-api/v1", messageType: "add_explicit_pin",
    projectId: PROJECT_ID, revisionId, clientRequestId: randomUUID(), idempotencyKey: randomUUID(), source: reference }, PRINCIPAL);
  return reference;
}
