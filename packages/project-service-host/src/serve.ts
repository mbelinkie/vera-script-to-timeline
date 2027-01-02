import { createResolveCheckHandler, isResolveCheckApiPath } from "./resolve-check-handler.js";
import { presentHistoryAuthors } from "./history-author-labels.js";
import { createPresenterImageHandler } from "./presenter-image-authoring.js";
import { createIntroOutroHandler } from "./intro-outro-authoring.js";
import { CountdownStore } from "./countdown-store.js";
import { createCountdownAuthoringHandler } from "./countdown-authoring.js";
import { createPageAuthoringPort, frozenPageInputPreparer, type PageAuthoringInfrastructure } from "./page-authoring.js";
import { loadPageCaptureConfig, openPageCapture, type PageCaptureConfig, type PageCaptureHost } from "./page-capture.js";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { Server } from "node:http";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { PrincipalRef } from "@vera/contracts";
import { ProjectAuthError, ProjectAuthorizationService, type SuiteIdentityPort } from "@vera/project-authorization";
import type { SelectableQuoteTemplate } from "@vera/contracts/quote-template-profile";
import { createResearchClient } from "@vera/contracts/research-clip-client";
import { createProjectBuildHttpHandler, createProjectBuildPairingApiHandler,
  BuildRequestEmailDelivery, type AcceptedSourceAuthority, type BuildRequestEmailOptions, type IndependentEvidenceInspector,
  ProjectAgentAuthenticationService, ProjectAgentPairingService,
  ProjectBuildSubmissionService, ProjectBuildStatusService, ProjectResolveInventoryService, readRenderPresetInventory,
  ProjectBuildRequestService, takeBackForProducerEdit } from "@vera/project-builds";
import { CollaborationHub, createCollaborationUpgradeHandler,
  liveCommentAnchorResolver, ProjectCollaborationService } from "@vera/project-collaboration";
import { createProjectApiHandler, ProjectDocumentError, PROJECT_COMMENTS_PATH, PROJECT_CONTRIBUTIONS_PATH, ProjectCommentService, ProjectDocumentService, ResearchChoiceReadService,
  type FootageReplacementSave, type YouTubePresentationSave, type ProjectQuoteTemplates, type HistoryAuthorNames, type ResearchAuthorizedReadPort, PresenterRecordingsService, type PresenterAvailabilityPort, SubtitleCopyService,
  PageAuthoringService, type PageAuthoringPort } from "@vera/project-documents";

import { createScriptPreviewPort, type ScriptPreviewConfig } from "./script-preview-port.js";
import { resolveResearchMedia, type ResearchMediaConfig } from "./research-media-authoring.js";
import { chooseFilesOnMac, createPresenterImportHandler, PresenterImport, type PresenterImportConfig } from "./presenter-import.js";
import { createPresenterMediaHandler } from "./presenter-media.js";
import { createResearchReaderPort, researchClientFor, loadResearchReaders, type ResearchReaders } from "./research-readers.js";
import { createAccountAuthoringHandler, type AccountAuthoring, type AccountMode, type BrowserAccountPort } from "./account-session.js";
import { createProblemReportHandler, createProblemReportsReadiness, PROBLEM_REPORT_API_PATH, problemReportsFromEnvironment,
  type ProblemReportConfig } from "./problem-reports.js";
import { HttpMaintenanceDrain, listenQaHttp, presenterAnalysisProject } from "./http.js";
import { createHistorySizeWatch, databaseDisk, readHistorySize } from "./history-size.js";
import { contributionKey, createFrontDoor, readFrontDoorSecret, type FrontDoor } from "./front-door.js";
import { createSharedResearchAccess } from "./shared-research.js";
import { catalogIdentity, loadQaIdentity, type VerifiedCatalogIdentityPort } from "./qa-identity.js";
import { parseQaConfig, type QaConfig, type SharedCatalogConfig } from "./qa-config.js";
import { applyQaMigrations, verifySharedCatalogStartup } from "./migrate.js";
import { libraryItemIsUsed } from "./library-item-use.js";
import { lastChangesFor } from "./last-changes.js";
import { createQaPgPool, createSharedCatalogPgPool, type QaPgPool } from "./pg-pool.js";
import { createLocalFileAuthoring, localFilesFromEnvironment, type LocalFilesConfig } from "./local-file-authoring.js";
import { createAuthoringHandler, resolveResearchFollowUpQuote, DEFAULT_AUTHORING_PORT, isPublicAssetRequest, isDictionaryBrowserRoute, startNextBundle,
  type AuthoringResearchCatalog, type YouTubePresentationHostPort } from "./authoring.js";
import { PreviewNarration } from "./preview-narration.js";
import { systemPreviewVoice, type PreviewVoice } from "./preview-voice.js";
import { SharedAdmissionGate, type AdmissionIdentity, type AdmissionLease } from "./shared-admission-fence.js";
import { readRetainedResearchQuotePicture, retainResearchQuotePassage, retainResearchQuotePicture } from "./research-quote-picture-cache.js";
import { createContributionApi } from "./contribution-api.js";
import { localResolveCheckFromEnvironment, type ResolveCheckPort } from "./resolve-check.js";
import { frozenWatchPagePreparer } from "./youtube-page-build.js";
import { createYouTubePresentationCapturePorts } from "./youtube-presentation-capture.js";

export class QaStartupRefusal extends Error {
  override readonly name = "QaStartupRefusal";
  constructor() { super("development-QA service unavailable"); }
}

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** A release folder holds one built commit and no Git. Its manifest is written last by the host that built it. */
export const RELEASE_MANIFEST = ".pilot-release.json";

export function protectedCheckoutRoots(root: string = REPOSITORY_ROOT): readonly string[] {
  if (existsSync(resolve(root, RELEASE_MANIFEST))) return [root];
  // A detached worktree can live outside the main repository. Secrets must be
  // outside BOTH trees, including paths that enter via parent symlinks.
  const commonGitDir = execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  return [root, dirname(realpathSync(resolve(root, commonGitDir)))];
}

export interface QaRunningServer {
  readonly server: Server;
  readonly authoringLaunchCode?: string;
  stop(): Promise<void>;
}

/** Injectable infrastructure for isolated host tests; production uses real Postgres. */
export interface QaHostInfrastructure {
  /** Explicit opt-in by the trusted host. Without a key no contribution API is mounted. */
  contributionSigningKey?: Uint8Array;
  accountMode?: AccountMode;
  /** Optional trusted transport. The host has no default email sender. */
  buildRequestEmail?: BuildRequestEmailOptions;
  createPool?: (config: QaConfig, onError: () => void) => QaPgPool;
  migrate?: typeof applyQaMigrations;
  collaborationMaterializeDelayMs?: number;
  /** Only a trusted, independently implemented accepted-source store. */
  acceptedSources?: AcceptedSourceAuthority;
  /** No built-in native inspector: never infer Resolve success from agent HTTP. */
  evidenceInspector?: IndependentEvidenceInspector;
  /** Which presenter recordings' files are on this computer. Without it, that is unknown. */
  presenterAvailability?: PresenterAvailabilityPort;
  /** Optional, host-owned Research interface; never exposed as a proxy. */
  researchCatalog?: AuthoringResearchCatalog;
  /** Independent per-principal Research read boundary, not the host catalog bearer. */
  researchChoiceReadPort?: ResearchAuthorizedReadPort;
  /** Each person's own Research credential; used only when no port is supplied. */
  researchReaders?: ResearchReaders;
  /** Exact capture and per-principal Research verification; absent fails closed. */
  pageAuthoringPort?: PageAuthoringPort;
  pageAuthoring?: PageAuthoringInfrastructure;
  /** The host's own capture service and worker. Absent, pages can't be captured here. */
  pageCapture?: PageCaptureConfig;
  researchMedia?: ResearchMediaConfig;
  accountResearchMedia?: (projectId: string) => ResearchMediaConfig;
  scriptPreview?: ScriptPreviewConfig;
  /** Shared source-local Research preview, independently authorized for every account/project. */
  accountScriptPreview?: ScriptPreviewConfig;
  /**
   * #1979: a signed-in person's own Research catalog, read with that person's own
   * credential, for quotes, trim, binding and presentation. Never the host catalog.
   * Absent, or undefined for a person, those routes refuse as they always have. Asked
   * on every request: return the same object for as long as the person's access is the same.
   */
  accountResearchCatalog?: (principal: PrincipalRef) => AuthoringResearchCatalog | undefined | Promise<AuthoringResearchCatalog | undefined>;
  /** Optional trusted capture/template selection port; no client-supplied pins. */
  youtubePresentationSelection?: NonNullable<YouTubePresentationHostPort["selectedPins"]>;
  /** Optional authorized reader of an immutable pinned capture. No acquisition here. */
  youtubePresentationCapture?: NonNullable<YouTubePresentationHostPort["readCapture"]>;
  /** Without a token, Report a problem answers that it is not set up. */
  problemReports?: ProblemReportConfig;
  /** Trusted, already-validated quote registry; absent means legacy EV24 only. */
  quoteTemplates?: ProjectQuoteTemplates;
  /** Explicit trusted fixture override; ordinary hosts use the identity/member directory. */
  historyAuthorNames?: HistoryAuthorNames;
  /** Where the size of saved history is reported. The shared server and the command line always have
   * one; absent in an isolated ordinary host means it is not checked. */
  historySize?: { diskPath: string; write: (line: string) => void };
  /** Explicit private project asset root, outside both checkout trees. */
  countdownRoot?: string;
  /** Presenter recordings on this Mac. Left out, nothing local can be started. */
  presenterImport?: Omit<PresenterImportConfig, "root"> & { root?: string };
  /** The computer voice for rows without current narration; absent keeps those rows silent in the preview. */
  previewVoice?: PreviewVoice | null;
  /** Add a file from this Mac (#85). Absent everywhere but the Mac install. */
  localFiles?: LocalFilesConfig;
  /** Explicit builder-local native diagnostic, scoped to one authorized project and user. */
  resolveCheck?: ResolveCheckPort;
}

/** Routes whose answer never comes from the current saved script: builds freeze their own
 * source and save for themselves, and numbered revisions and checkpoints never change. What is
 * recorded (`presenter-recordings/status`) is worked out from the current script, so it is not one. */
const NEEDS_NO_SAVE = new RegExp("^/v1/projects/[^/]+(?:/(?:builds|build-requests|agent-pairing-offers|agent-readiness|agents|members|" +
  "write-session|quote-template-options|countdown|presenter-image|intro-outro|intro-picture|presenter-recordings(?!/status$))(?:/.*)?|/history/[^/]+|/checkpoints/.+)?$", "u");
const READS_NEEDING_NO_SAVE = /^\/v1\/projects\/[^/]+\/(?:access|checkpoints|music-warnings|resolve-inventory|settings)$/u;

/**
 * The production routing seam: `handleApi` flushes a pending live edit into a saved revision before
 * document consumers read; `readSavedHead` is the plain authenticated read the Library count uses, so
 * counting never creates a saved revision. Exported so tests exercise this exact wiring.
 */
export function createProjectApiWiring(
  route: (request: Request) => Promise<Response>,
  collaboration: Pick<ProjectCollaborationService, "hasPending" | "flush" | "isActive">,
  live: Pick<CollaborationHub, "revalidate">,
  /** False when this person may not read (GET) or write the project, so the route will refuse. */
  mayAsk: (request: Request, projectId: string) => Promise<boolean> = () => Promise.resolve(true),
): { handleApi: (request: Request) => Promise<Response>; readSavedHead: (request: Request) => Promise<Response> } {
  const handleApi = async (request: Request) => {
    const { pathname } = new URL(request.url);
    const projectId = /^\/v1\/projects\/([a-fA-F0-9-]{36})(?:\/|$)/u.exec(pathname)?.[1];
    // Comments use the accepted live head inside their own transaction. A
    // discussion request does not materialize or revalidate the script. The
    // article raster and recording edit preview read pinned saved heads
    // without materializing pending edits.
    if (!projectId || isResolveCheckApiPath(pathname) || PROJECT_COMMENTS_PATH.test(pathname) || PROJECT_CONTRIBUTIONS_PATH.test(pathname) ||
        isDictionaryBrowserRoute(pathname.slice("/v1".length), request.method) ||
        (request.method === "POST" && /^\/v1\/projects\/[^/]+\/(?:document\/page-authoring\/article-raster|presenter-recordings\/edit-preview)$/u.test(pathname))) return await route(request);
    // Guarded writes must observe pending state inside their transaction.
    // Document consumers retain flush-before-read. A route with no saved
    // document dependency (the browser's per-edit access check, its build poll)
    // must not force a revision, nor may a request that will be refused.
    const needsNoSave = NEEDS_NO_SAVE.test(pathname) ||
      request.method === "GET" && READS_NEEDING_NO_SAVE.test(pathname) ||
      request.method === "PATCH" && /^\/v1\/projects\/[^/]+\/settings$/u.test(pathname);
    const build = /^\/v1\/projects\/[^/]+\/(?:builds|build-requests)(?:\/|$)/u.test(pathname);
    // Restore must never materialize pending edits before its guard can refuse.
    const restore = request.method === "POST" && /\/checkpoints\/[^/]+\/restore$/u.test(pathname);
    if (!needsNoSave && collaboration.hasPending(projectId) && await mayAsk(request, projectId)) {
      const scoped = request.method !== "GET" &&
        /\/document(?:\/extras-operations)?$/u.test(pathname);
      const body = scoped ? await request.clone().json().catch(() => null) as { liveHead?: unknown } | null : null;
      if (!body?.liveHead) await collaboration.flush(projectId).catch(() => undefined);
    }
    const localRestore = restore && !(await request.clone().json().catch(() => null) as { liveHead?: unknown } | null)?.liveHead;
    const response = await route(request);
    // A save or membership change made here reaches the people editing live.
    if (request.method !== "GET" && !build && !localRestore && response.ok && collaboration.isActive(projectId)) {
      await live.revalidate(projectId).catch(() => undefined);
      await collaboration.flush(projectId).catch(() => undefined);
    }
    return response;
  };
  return { handleApi, readSavedHead: route };
}

/** The service's own window, where whoever runs it will see a warning. */
const historySizeOutput = (env: NodeJS.ProcessEnv): NonNullable<QaHostInfrastructure["historySize"]> =>
  ({ diskPath: databaseDisk(env), write: (line) => { process.stderr.write(`${line}\n`); } });

/** Fail before binding if credentials, migrations or database checks fail. */
export async function startQaServer(
  config: QaConfig,
  infrastructure: QaHostInfrastructure = {},
): Promise<QaRunningServer> {
  if (config.deploymentMode !== "development-qa") throw new QaStartupRefusal();
  return await startServer(config, infrastructure);
}

/** Only an explicitly integrated front door can start shared mode. No CLI,
 * local token or automatic migration path exposes this seam. */
export interface SharedCatalogHostInfrastructure extends Omit<QaHostInfrastructure, "accountMode" | "createPool" | "migrate" | "countdownRoot" | "presenterImport"> {
  /** #287: the private file with the secret Research signs each request with. */
  readonly frontDoorSecretFile?: string;
  /** #2605: join the page's files at start and serve them under content names. The shared start
   * command sets it; a host that tests or review tools build serves the separate files. */
  readonly pageBundle?: boolean;
  /** Explicit opt-in once Research serves the private credential and catalog contract. */
  readonly privateResearchOrigin?: string;
  /** The active shared release's retained quote pictures, including after recovery. */
  readonly retainedPicturesRoot?: string;
  /** Isolated tests only: synthetic ports instead of the front door. Never with a secret file. */
  readonly verifiedIdentity?: VerifiedCatalogIdentityPort;
  readonly sessions?: BrowserAccountPort;
  readonly countdownRoot: string;
  /** #793: turn on Show contributions, signed with a key made from the front-door secret.
   * The shared start command leaves it off until the screen it needs is there (#1186). */
  readonly contributions?: boolean;
  /** #287: while this file exists the release is not committed yet. Research closes its
   * own doors on the same file; here it closes the build agent's, which do not pass Research. */
  readonly pendingFile?: string;
  /** Independently provisioned host-private fence, never derived from a request. */
  readonly admission: { readonly root: string; readonly identity: AdmissionIdentity };
}

export async function startSharedCatalogServer(config: SharedCatalogConfig,
  infrastructure: SharedCatalogHostInfrastructure): Promise<QaRunningServer> {
  if (config.deploymentMode !== "shared-catalog" ||
      config.databaseUser !== "vera_authoring_runtime" ||
      !isAbsolute(infrastructure.countdownRoot) || !infrastructure.admission ||
      !isAbsolute(infrastructure.admission.root) ||
      infrastructure.admission.identity.database.databaseName !== config.databaseName ||
      infrastructure.admission.identity.database.databaseOid !== config.databaseOid ||
      infrastructure.admission.identity.database.systemIdentifier !== config.systemIdentifier) throw new QaStartupRefusal();
  const { frontDoorSecretFile, verifiedIdentity, sessions, pendingFile, contributions, privateResearchOrigin, retainedPicturesRoot,
    pageBundle, ...rest } = infrastructure;
  if (pendingFile !== undefined && !isAbsolute(pendingFile)) throw new QaStartupRefusal();
  let frontDoor: FrontDoor | undefined;
  let researchSecret: string | undefined;
  let contributionSigningKey = infrastructure.contributionSigningKey;
  if (frontDoorSecretFile !== undefined) {
    if (verifiedIdentity || sessions || !isAbsolute(frontDoorSecretFile)) throw new QaStartupRefusal();
    try {
      researchSecret = await readFrontDoorSecret(frontDoorSecretFile, protectedCheckoutRoots());
      frontDoor = createFrontDoor(researchSecret);
      if (contributions) contributionSigningKey ??= contributionKey(researchSecret);
    } catch { throw new QaStartupRefusal(); }
  }
  if (contributions && !contributionSigningKey) throw new QaStartupRefusal();
  const ports = frontDoor ?? (verifiedIdentity && sessions ? { verifiedIdentity, sessions } : undefined);
  if (!ports || (privateResearchOrigin !== undefined && !researchSecret)) throw new QaStartupRefusal();
  if (pageBundle) startNextBundle();
  // The existing browser gateway consumes a trusted session and forwards only
  // independently verified bearer credentials. Sign-in is front-door-owned.
  return await startServer(config, { ...rest, ...(contributionSigningKey && { contributionSigningKey }),
    historySize: infrastructure.historySize ?? historySizeOutput(process.env),
    accountMode: { identity: catalogIdentity(ports.verifiedIdentity), sessions: ports.sessions,
      previewUsesVerifiedFrontDoorSession: frontDoor !== undefined } }, infrastructure.admission, frontDoor, pendingFile,
    privateResearchOrigin !== undefined && researchSecret ? { url: privateResearchOrigin, secret: researchSecret,
      ...(retainedPicturesRoot !== undefined && { picturesRoot: retainedPicturesRoot }) } : undefined);
}

/** A header only a proxy adds. Nothing that came through one may use this port. */
const PROXY_HEADER = /^(?:cf-|cloudflare-|x-forwarded(?:-|$)|x-real-ip$|forwarded(?:-|$)|via$|cdn-loop$|true-client-ip$)/u;
/** The build agent's own calls: machine credentials only, never a person. */
const isMachineRoute = (path: string) => path === "/v1/agent-pairing/consume" ||
  /^\/v1\/agent\/projects\/[^/]+\/(?:jobs(?:\/|$)|heartbeat$|queue$|resolve-inventory$)/u.test(path);

async function startServer(config: QaConfig | SharedCatalogConfig,
  infrastructure: QaHostInfrastructure,
  admission?: SharedCatalogHostInfrastructure["admission"], frontDoor?: FrontDoor, pendingFile?: string,
  privateResearch?: { url: string; secret: string; picturesRoot?: string }): Promise<QaRunningServer> {
  const shared = config.deploymentMode === "shared-catalog";
  if (config.bindHost !== "127.0.0.1" ||
      !Number.isSafeInteger(config.port) || config.port < 1024 || config.port > 65535) {
    throw new QaStartupRefusal();
  }
  let pool: QaPgPool | undefined;
  let server: Server | undefined;
  let closing: Promise<void> | undefined;
  let hub: CollaborationHub | undefined;
  let imports: PresenterImport | undefined;
  let buildRequests: ProjectBuildRequestService | undefined;
  let previewNarration: PreviewNarration | undefined;
  let sharedPreviewVoiceRoot: string | undefined;
  let pageCapture: PageCaptureHost | undefined;
  let historyWatch: ReturnType<typeof createHistorySizeWatch> | undefined;
  let idleFailed = false;
  let started = false;
  if (shared && !admission) throw new QaStartupRefusal();
  const gate = admission && new SharedAdmissionGate(admission.root);
  let startupLease: AdmissionLease | undefined;
  const drain = gate && admission ? new HttpMaintenanceDrain((incoming) => {
    const path = (incoming.url ?? "").split("?", 1)[0] ?? "";
    // One page load reads hundreds of files; none of them can touch shared data.
    if (isPublicAssetRequest(incoming.method, path)) return Promise.resolve(undefined);
    const agent = path === "/v1/agent-pairing/consume" ||
      /^\/v1\/agent\/projects\//u.test(path);
    return gate.admit(admission.identity, "authoring", agent ? "agent" : "http");
  }) : undefined;
  let pageBuildRoot: Promise<string> | undefined;
  let closePreview: (() => void) | undefined;
  const stop = (): Promise<void> => {
    closing ??= (async () => {
      // First, so nothing new starts here while open connections are waited for.
      // The current step runs again on the next start.
      const importsClosed = imports?.close().catch(() => undefined);
      const capturesClosed = pageCapture?.close().catch(() => undefined);
      const buildEmailsClosed = buildRequests?.close();
      drain?.stopAccepting();
      closePreview?.();
      // The listener closes only once every open page's live connection has ended, so they end first.
      if (shared) hub?.beginDrain();
      else hub?.disconnectAll();
      let listenerClosed = true;
      if (server?.listening) {
        await new Promise<void>((resolve) => {
          // Bound shutdown even if a client stops reading an active response.
          const timeout = setTimeout(() => { server?.closeAllConnections(); }, 5_000);
          timeout.unref();
          try {
            server!.close((error) => { listenerClosed = !error; clearTimeout(timeout); resolve(); });
          } catch {
            listenerClosed = false;
            clearTimeout(timeout);
            resolve();
          }
        });
      }
      await importsClosed;
      await capturesClosed;
      await buildEmailsClosed;
      // Disconnect live editors and write any pending merged text before the pool closes.
      try {
        try { await drain?.settled(); }
        finally {
          if (shared) await hub?.close(true);
          else await hub?.close().catch(() => undefined);
        }
      } finally {
        await previewNarration?.close();
        if (sharedPreviewVoiceRoot) await rm(sharedPreviewVoiceRoot, { recursive: true, force: true });
        await historyWatch?.settled();
        await pool?.close();
        const root = await pageBuildRoot?.catch(() => undefined);
        if (root) await rm(root, { recursive: true, force: true });
      }
      if (shared && !listenerClosed) throw new QaStartupRefusal();
      // Failed drain or pool close must leave the durable startup lease.
      await startupLease?.release();
    })();
    return closing;
  };
  try {
    if (gate && admission) startupLease = await gate.admit(admission.identity, "authoring", "startup");
    const checkoutRoots = protectedCheckoutRoots();
    const qaIdentity = config.deploymentMode === "development-qa" ?
      await loadQaIdentity(config.identityFile, checkoutRoots) : undefined;
    const accountIdentity = infrastructure.accountMode?.identity;
    // Account cookies are consumed only by the browser gateway and its ticketed upgrade.
    // Raw API and WebSocket identity adapters receive bearer credentials only.
    const identity: SuiteIdentityPort | undefined = accountIdentity ? { authenticate: async (request: Request) =>
      await accountIdentity.authenticate(new Request(request.url, { headers: {
        authorization: request.headers.get("authorization") ?? "",
      } })),
      ...(accountIdentity.displayNameFor && {
        displayNameFor: (issuer: string, subject: string) => accountIdentity.displayNameFor!(issuer, subject),
      }),
    } : qaIdentity;
    if (!identity) throw new QaStartupRefusal();
    const host = `127.0.0.1:${config.port}`;
    const origin = `http://${host}`;
    const authorization = config.deploymentMode !== "development-qa" || config.authoringToken === undefined ? undefined :
      `Bearer ${config.authoringToken}`;
    if (authorization !== undefined && qaIdentity) {
      await qaIdentity.authenticate(new Request(origin, { headers: { authorization } }));
    }
    const onIdleError = () => {
      idleFailed = true;
      // During startup the catch path owns teardown; an early idle error
      // must not release the startup lease before listen/pool setup settles.
      if (started) void stop().catch(() => undefined);
    };
    if (config.deploymentMode === "shared-catalog") {
      pool = createSharedCatalogPgPool(config, onIdleError);
      await verifySharedCatalogStartup(pool, config);
    } else {
      pool = (infrastructure.createPool ?? createQaPgPool)(config, onIdleError);
      await (infrastructure.migrate ?? applyQaMigrations)(pool, config);
    }
    if (idleFailed) throw new QaStartupRefusal();
    const accountResearch = privateResearch && createSharedResearchAccess(pool, privateResearch.url, privateResearch.secret, privateResearch.picturesRoot);
    const auth = new ProjectAuthorizationService(pool, identity, config.deploymentMode, accountResearch?.readRoleChangedBy);
    const { researchMedia } = infrastructure;
    // Local narration may read the enrolled project's prepared inputs. Shared
    // narration uses a fresh host-private cache, never the enrolled build's paths.
    // Both modes use the authenticated saved document and settings for their plan.
    if (config.deploymentMode === "development-qa") previewNarration = new PreviewNarration({
      voiceRoot: resolve(dirname(realpathSync(config.identityFile)), "preview-voice-" + config.databaseName),
      voice: infrastructure.previewVoice ?? null,
      ...(researchMedia?.preparedInputs ? { prepared: { projectId: researchMedia.projectId, directory: researchMedia.preparedInputs } } : {}),
      buildRoots: [...checkoutRoots, ...researchMedia ? [researchMedia.mediaRoot, ...researchMedia.exportRoot ? [researchMedia.exportRoot] : []] : []],
    });
    if (shared) {
      // A fresh 0700 directory also prevents audio from another database or a
      // previous restored catalog being served under a reused project ID.
      sharedPreviewVoiceRoot = await mkdtemp(resolve(await realpath(tmpdir()), "vera-shared-preview-voice-"));
      previewNarration = new PreviewNarration({
        voiceRoot: sharedPreviewVoiceRoot,
        voice: infrastructure.previewVoice === undefined ? systemPreviewVoice() : infrastructure.previewVoice,
        buildRoots: [...checkoutRoots, ...(infrastructure.accountScriptPreview ?
          [infrastructure.accountScriptPreview.mediaRoot, ...infrastructure.accountScriptPreview.exportRoot ?
            [infrastructure.accountScriptPreview.exportRoot] : []] : [])],
      });
    }
    // Keep the default beside the verified private identity, not in the
    // checkout or a temporary directory. Distinct databases use distinct roots.
    let countdownRoot = infrastructure.countdownRoot;
    if (countdownRoot === undefined) {
      if (config.deploymentMode !== "development-qa" || !/^vera_stt_qa_[a-z0-9_]+$/u.test(config.databaseName)) throw new QaStartupRefusal();
      countdownRoot = resolve(dirname(realpathSync(config.identityFile)), "countdowns-" + config.databaseName);
      try { mkdirSync(countdownRoot, { mode: 0o700 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    const countdownStore = new CountdownStore(countdownRoot, checkoutRoots);
    const documents = new ProjectDocumentService(pool, auth, infrastructure.quoteTemplates, countdownStore,
      infrastructure.historyAuthorNames, undefined, async (db, projectId, actor) => {
        const { role } = await auth.authorizeInTransaction(db, projectId,
          { principalKind: "user", principalId: actor }, "view_document");
        if (role === "producer") await takeBackForProducerEdit(db, projectId, actor);
      }, (db, projectId) => readRenderPresetInventory(db, projectId, auth), liveCommentAnchorResolver);
    const countdown = createCountdownAuthoringHandler(auth, identity, documents, countdownStore);
    const presenterImage = createPresenterImageHandler(auth, identity, documents, countdownStore.projectMediaRoot);
    const introOutro = createIntroOutroHandler(auth, identity, countdownStore.projectMediaRoot);
    const agents = new ProjectAgentAuthenticationService(pool, auth);
    const pairing = createProjectBuildPairingApiHandler({ identity, authorization: auth,
      pairing: new ProjectAgentPairingService(pool, auth), agents });
    // Live collaboration (#384). Saved revisions are written at most every two
    // seconds while people type, and immediately whenever a request below
    // needs the saved script to be current.
    const collaboration = new ProjectCollaborationService(pool, auth, documents, {
      materializeDelayMs: infrastructure.collaborationMaterializeDelayMs ?? 2_000,
      onProducerScriptEdit: takeBackForProducerEdit,
      ...(gate && admission && drain && {
        materializerAdmission: () => gate.admit(admission.identity, "authoring", "materializer"),
        onMaterializerUncertain: () => drain.stopAccepting(),
      }),
    });
    const live = hub = new CollaborationHub(collaboration);
    const emailOptions = infrastructure.accountMode?.sessions && infrastructure.buildRequestEmail;
    const requestService = buildRequests = new ProjectBuildRequestService(pool, auth, documents,
      (db, projectId) => collaboration.assertNoPendingPageWrite(db, projectId),
      emailOptions ? new BuildRequestEmailDelivery(pool, auth, emailOptions) : undefined);
    if (shared) await collaboration.resumePending();
    else await collaboration.recover();
    const accountResearchCatalog = accountResearch?.accountResearchCatalog ?? infrastructure.accountResearchCatalog;
    const researchChoicePort = accountResearch?.researchChoiceReadPort ?? infrastructure.researchChoiceReadPort ??
      (infrastructure.researchReaders && createResearchReaderPort(infrastructure.researchReaders, pool));
    const researchChoices = researchChoicePort
      ? new ResearchChoiceReadService(documents, researchChoicePort) : undefined;
    if (infrastructure.pageCapture) {
      try {
        pageCapture = await openPageCapture(infrastructure.pageCapture, { auth, documents, sourceSha: config.sourceSha,
          ...(gate && admission && { admit: () => gate.admit(admission.identity, "authoring", "materializer") }) });
      } catch {
        // Writing goes on without it; the card says page capture is not set up or not running.
        process.stderr.write("Page capture is unavailable: check its database, its folder and that it was set up\n");
      }
    }
    const pageAuthoring = infrastructure.pageAuthoring ?? (pageCapture || infrastructure.researchReaders ? {
      ...(pageCapture && { capture: pageCapture.service }),
      ...(infrastructure.researchReaders && { researchFor: researchClientFor(infrastructure.researchReaders, pool) }),
    } : undefined);
    const pageInfrastructure = accountResearch
      ? { ...pageAuthoring, researchFor: accountResearch.researchFor } : pageAuthoring;
    const personalResearch = infrastructure.researchReaders && researchClientFor(infrastructure.researchReaders, pool);
    const watchPages = frozenWatchPagePreparer({
      ...(pageInfrastructure?.capture && { capture: pageInfrastructure.capture }),
      ...(infrastructure.youtubePresentationCapture && { readCapture: infrastructure.youtubePresentationCapture }),
      mediaFor: projectId => infrastructure.accountResearchMedia?.(projectId) ?? infrastructure.researchMedia,
      researchFor: async principal => {
        const catalog = await accountResearchCatalog?.(principal) ?? await personalResearch?.(principal) ??
          (authorization && infrastructure.researchCatalog &&
            (await auth.authenticateRequest(new Request(origin, { headers: { authorization } }), identity)).principalId ===
              principal.principalId ? infrastructure.researchCatalog : undefined);
        return catalog && { catalog, authorizeTimelineProject: async (projectId, action = "view_document") => {
          await auth.authorizeRequest(projectId, principal, action);
        } };
      },
    });
    // Preview refuses typed changes that are accepted but not yet saved and, when the
    // request names a live edit, any other live edit, inside the transaction that freezes the saved script.
    const builds = createProjectBuildHttpHandler({ identity, authorization: auth, agents,
      countdownBytes: (projectId, descriptor, ordinal) => countdownStore.buildBytes(projectId, descriptor, ordinal),
      requests: buildRequests,
      withEditorsSettled: (projectId, principal, send) => live.withEditorsSettled(projectId, principal, send),
      submissions: new ProjectBuildSubmissionService(pool, auth,
        (db, projectId, liveSequence) => collaboration.assertNoPendingPageWrite(db, projectId, liveSequence),
        infrastructure.acceptedSources, undefined,
        async (projectId, intent) => {
          // Words another server process holds are that process's to save.
          const result = collaboration.hasPending(projectId) ? await collaboration.flushIf(projectId, (head) =>
            head.materialization === "current" && head.documentRevision === intent.expectedRevision &&
            head.documentDigest === intent.expectedDigest &&
            (intent.expectedLiveSequence === undefined || head.liveSequence === intent.expectedLiveSequence),
          ).catch(() => undefined) : undefined;
          if (!result) return "saved_head_pending";
          if (result.saved) return "saved";
          return result.status.materialization === "unstorable" ? "saved_head_unstorable" : "stale_snapshot";
        }, liveCommentAnchorResolver),
      status: new ProjectBuildStatusService(pool, auth, agents, infrastructure.acceptedSources,
        undefined, infrastructure.evidenceInspector,
        frozenPageInputPreparer(pageInfrastructure ?? {}, () =>
          pageBuildRoot ??= realpath(tmpdir()).then(root => mkdtemp(resolve(root, "vera-page-build-"))), watchPages),
        (db, projectId) => collaboration.assertNoPendingPageWrite(db, projectId)),
      resolveInventory: new ProjectResolveInventoryService(auth, agents) });
    const pagePort = infrastructure.pageAuthoringPort ?? (pageInfrastructure && createPageAuthoringPort(pageInfrastructure));
    const recordings = new PresenterRecordingsService(auth, undefined, undefined, infrastructure.presenterAvailability,
      projectId => imports?.coverage(projectId));
    // It publishes from its own background job, which holds no maintenance lease.
    if (infrastructure.presenterImport && config.deploymentMode === "development-qa") {
      try {
        const root = infrastructure.presenterImport.root ??
          resolve(dirname(realpathSync(config.identityFile)), "presenter-imports-" + config.databaseName);
        if (infrastructure.presenterImport.root === undefined) mkdirSync(root, { recursive: true, mode: 0o700 });
        imports = new PresenterImport({ ...infrastructure.presenterImport, root }, { auth, documents, recordings,
          readScript: async (projectId, principal) => {
            if (collaboration.hasPending(projectId)) await collaboration.flush(projectId);
            return await documents.getDocument(projectId, principal);
          } }, checkoutRoots);
      } catch {
        // An unplugged import disk must not prevent writing; the routes say it is unavailable.
      }
    }
    const presenterImport = createPresenterImportHandler(auth, identity, imports);
    const presenterMedia = createPresenterMediaHandler(auth, identity, recordings, imports);
    const projects = createProjectApiHandler({ identity, authorization: auth, documents,
      ...(infrastructure.contributionSigningKey && { contributions: createContributionApi(auth, infrastructure.contributionSigningKey) }),
      ...(researchChoices && { researchChoices }),
      resolveResearchFollowUpQuote: async (principal, proof, projectId, document, operation) => {
        const catalog = infrastructure.accountMode ? await accountResearchCatalog?.(principal) :
          authorization && proof === authorization ? infrastructure.researchCatalog : undefined;
        if (!catalog) throw new ProjectDocumentError("service_unavailable", 503);
        return resolveResearchFollowUpQuote(catalog, proof, projectId, document, operation);
      },
      resolveStashTrimBinding: async (projectId, pin, rowId, payloadId, signal) => {
        const media = researchMedia?.projectId === projectId ? researchMedia : infrastructure.accountResearchMedia?.(projectId);
        if (!media || media.projectId !== projectId) return undefined;
        const verified = await resolveResearchMedia(media, pin, rowId, payloadId, true, false, signal).catch(() => undefined);
        return verified?.binding;
      },
      ...(pagePort && { pageAuthoring: new PageAuthoringService(documents, pagePort, (db, projectId) => collaboration.assertNoPendingPageWrite(db, projectId)) }),
      comments: new ProjectCommentService(pool, auth, liveCommentAnchorResolver),
      subtitleCopies: new SubtitleCopyService(pool, auth, documents),
      presenterRecordings: recordings,
      scriptLock: live,
      savedHeadGuard: (db, basis) => collaboration.assertSavedHead(db, basis),
      liveRestoreGuard: (db, basis, principal) => collaboration.assertSavedHead(db, basis, principal),
      noLiveRestoreGuard: (db, projectId) => collaboration.assertNoLiveRoom(db, projectId) });
    const problemReports = createProblemReportHandler({ identity, authorization: auth }, infrastructure.problemReports);
    const problemReportsReady = createProblemReportsReadiness(infrastructure.problemReports);
    const resolveCheck = createResolveCheckHandler(auth, identity, infrastructure.resolveCheck);
    const route = async (request: Request): Promise<Response> => {
      const path = new URL(request.url).pathname;
      if (isResolveCheckApiPath(path)) return await resolveCheck(request);
      const countdownResponse = await countdown(request);
      if (countdownResponse) return countdownResponse;
      const imageResponse = await presenterImage(request);
      if (imageResponse) return imageResponse;
      const introOutroResponse = await introOutro(request);
      if (introOutroResponse) return introOutroResponse;
      const presenterImportResponse = await presenterImport(request);
      if (presenterImportResponse) return presenterImportResponse;
      const presenterMediaResponse = await presenterMedia(request);
      if (presenterMediaResponse) return presenterMediaResponse;
      if (path === PROBLEM_REPORT_API_PATH) return problemReports(request);
      if (path === "/v1/agent-pairing/consume" ||
          /^\/v1\/agent\/projects\/[^/]+\/(jobs|heartbeat)$/u.test(path) ||
          /^\/v1\/projects\/[^/]+\/(agent-pairing-offers|agent-readiness|agents\/)/u.test(path)) {
        return pairing(request);
      }
      if (/^\/v1\/projects\/[^/]+\/(?:builds(?:\/|$)|build-requests(?:\/|$)|music-warnings$|resolve-inventory$)/u.test(path) ||
          /^\/v1\/agent\/projects\/[^/]+\/(jobs\/|queue$|resolve-inventory$)/u.test(path)) {
        const response = await builds(request);
        const project = /^\/v1\/projects\/([^/]+)\/build-requests(?:$|\/[^/]+\/(?:edit|review|take-back)$)/u.exec(path);
        if (project && request.method === "POST" && response.ok) {
          await collaboration.refreshScriptLock(project[1]!).catch(() => undefined);
        }
        return response;
      }
      return await presentHistoryAuthors(request, await projects(request), auth, identity, infrastructure.historyAuthorNames);
    };
    const { handleApi, readSavedHead } = createProjectApiWiring(route, collaboration, live, async (request, projectId) => {
      try {
        await auth.authorizeRequest(projectId, await auth.authenticateRequest(request, identity),
          request.method === "GET" ? "view_document" : "edit_document");
        return true;
      } catch (error) {
        // Only a real refusal skips the save; a database failure must not turn into an older script.
        return !(error instanceof ProjectAuthError && error.status < 500);
      }
    });
    const authorizeTimelineProject = async (projectId: string, action = "view_document"): Promise<void> => {
      const request = new Request(origin, { headers: { authorization: authorization! } });
      const principal = await auth.authenticateRequest(request, identity);
      await auth.authorizeRequest(projectId, principal, action);
    };
    const research = authorization && infrastructure.researchCatalog ? {
      catalog: infrastructure.researchCatalog, authorizeTimelineProject,
    } : undefined;
    const saveFootageReplacementAs = async (principal: PrincipalRef, projectId: string, input: FootageReplacementSave) => {
      await auth.authorizeRequest(projectId, principal, "edit_document");
      if (collaboration.hasPending(projectId)) await collaboration.flush(projectId);
      const saved = await documents.saveFootageReplacement(projectId, principal, input,
        shared ? (db) => collaboration.assertNoPendingPageWrite(db, projectId) : undefined);
      if (collaboration.isActive(projectId)) {
        await live.revalidate(projectId).catch(() => undefined);
        // As after any other save made here: it reaches the people editing live now.
        await collaboration.flush(projectId).catch(() => undefined);
      }
      return saved;
    };
    const enrolledPrincipal = () => auth.authenticateRequest(
      new Request(origin, { headers: { authorization: authorization! } }), identity);
    const saveFootageReplacement = async (projectId: string, input: FootageReplacementSave) =>
      saveFootageReplacementAs(await enrolledPrincipal(), projectId, input);
    const savePresentationAs = async (principal: PrincipalRef, projectId: string, input: YouTubePresentationSave) => {
      const status = await collaboration.flush(projectId);
      const saved = await documents.saveYouTubePresentation(projectId, principal, input,
        status ? (db) => collaboration.assertSavedHead(db, { projectId, revision: input.expectedRevision,
          digest: input.expectedDigest, liveSequence: status.liveSequence }) : undefined);
      if (collaboration.isActive(projectId)) {
        await live.revalidate(projectId).catch(() => undefined);
        // As after any other save made here: it reaches the people editing live now.
        await collaboration.flush(projectId).catch(() => undefined);
      }
      return saved;
    };
    const saveYouTubePresentation = async (projectId: string, input: YouTubePresentationSave) =>
      savePresentationAs(await enrolledPrincipal(), projectId, input);
    const captureService = pageInfrastructure?.capture;
    const presentationPortsFor = (principal: () => Promise<PrincipalRef>) => ({
      ...(captureService && createYouTubePresentationCapturePorts(captureService, principal)),
      ...(infrastructure.youtubePresentationSelection ? { selectedPins: infrastructure.youtubePresentationSelection } : {}),
      ...(infrastructure.youtubePresentationCapture ? { readCapture: infrastructure.youtubePresentationCapture } : {}),
    });
    const accountAuthoringFor = async (principal: PrincipalRef): Promise<AccountAuthoring> => {
      const authorizeTimelineProject = async (projectId: string, action = "view_document") => {
        await auth.authorizeRequest(projectId, principal, action);
      };
      const catalog = await accountResearchCatalog?.(principal);
      const previewConfig = infrastructure.accountScriptPreview ?? infrastructure.scriptPreview;
      return { authorizeTimelineProject,
        prepareStashWordPlacements: (projectId, writeSessionId, placements) =>
          documents.prepareStashWordPlacements(projectId, principal, writeSessionId, placements),
        readReplacementReceipt: request => documents.readFootageReplacementReceipt(principal, request),
        prompterExports: recordings.prompterExports(() => principal),
        saveRangeUndo: (projectId, input) => saveFootageReplacementAs(principal, projectId, input),
        ...(catalog && { research: { catalog, authorizeTimelineProject } }),
        ...(catalog && infrastructure.researchMedia && { researchMedia: infrastructure.researchMedia }),
        ...(catalog && previewConfig && { scriptPreview: (bearer: string) =>
          createScriptPreviewPort(previewConfig, { catalog, authorizeTimelineProject }, authorizeTimelineProject,
            readSavedHead, origin, bearer) }),
        ...(catalog && infrastructure.accountResearchMedia && { researchMediaFor: infrastructure.accountResearchMedia }),
        youtubePresentation: { save: (projectId, input) => savePresentationAs(principal, projectId, input),
          ...presentationPortsFor(() => Promise.resolve(principal)) } };
    };
    const speech = previewNarration && { narration: previewNarration, readSaved: readSavedHead };
    const authoring = infrastructure.accountMode || authorization === undefined ? undefined :
      createAuthoringHandler(origin, authorization, handleApi, research, false, authorizeTimelineProject,
        infrastructure.researchMedia, saveFootageReplacement, undefined, readSavedHead,
        { save: saveYouTubePresentation, ...presentationPortsFor(enrolledPrincipal) },
        infrastructure.scriptPreview ? createScriptPreviewPort(infrastructure.scriptPreview, research, authorizeTimelineProject,
          readSavedHead, origin, authorization) : undefined,
        createLocalFileAuthoring(infrastructure.localFiles, research && { authorize: authorizeTimelineProject,
          researchProjects: () => research.catalog.projects() }), speech, undefined,
        async request => documents.readFootageReplacementReceipt(await enrolledPrincipal(), request),
        async () => (await enrolledPrincipal()).principalId,
        async (projectId, writeSessionId, placements) =>
          documents.prepareStashWordPlacements(projectId, await enrolledPrincipal(), writeSessionId, placements),
        recordings.prompterExports(enrolledPrincipal));
    const accountAuthoring = infrastructure.accountMode && createAccountAuthoringHandler(
      origin, { ...infrastructure.accountMode, contributions: infrastructure.contributionSigningKey !== undefined },
      auth, handleApi, infrastructure.researchMedia, accountAuthoringFor,
      Boolean(accountResearchCatalog), speech, readSavedHead,
      principal => requestService.listUnread(principal),
    );
    closePreview = () => { authoring?.closePreview(); accountAuthoring?.closePreview(); };
    const browserCanReadLargeBody = accountAuthoring?.canReadLargeBody ?? authoring?.canReadLargeBody;
    // Presenter analyses come from the Mac with a bearer, not from the page. The
    // publish itself checks the same permission again in its own transaction.
    const canReadLargeBody = async (request: Request): Promise<boolean> => {
      const projectId = presenterAnalysisProject(request.method, new URL(request.url).pathname);
      if (projectId === undefined) return await browserCanReadLargeBody?.(request) ?? false;
      try {
        await auth.authorizeRequest(projectId, await auth.authenticateRequest(request, identity), "work_beside_script");
        return true;
      } catch (error) {
        // A refusal is a no; a database failure must not read as "too large".
        if (error instanceof ProjectAuthError && error.status < 500) return false;
        throw error;
      }
    };
    const historySize = infrastructure.historySize;
    const sizePool = pool;
    historyWatch = historySize && createHistorySizeWatch(
      () => readHistorySize(sizePool, historySize.diskPath), historySize.write);
    server = await listenQaHttp(config.bindHost, config.port,
      async (request) => {
        historyWatch?.check();
        // Shared machine endpoints accept only scoped agent/offer credentials;
        // other raw user API routes stay behind the front-door browser adapter.
        const path = new URL(request.url).pathname;
        if (shared && isMachineRoute(path)) return await handleApi(request);
        const ended = frontDoor?.endedSession(request);
        if (ended !== undefined) {
          accountAuthoring?.endSession(ended);
          return new Response(null, { status: 204 });
        }
        const item = frontDoor?.askedItem(request);
        if (item !== undefined) return Response.json({ used: await libraryItemIsUsed(sizePool, item) });
        const person = frontDoor?.askedLastChanges(request);
        if (person !== undefined) return Response.json({ projects: await lastChangesFor(sizePool, person) });
        const response = await accountAuthoring?.handle(request) ?? await authoring?.handle(request) ??
          (shared ? Response.json({ error: "not_found" }, { status: 404 }) : await handleApi(request));
        // Research already probes this signed asset request. Older versions ignore the extra header.
        if (frontDoor && request.method === "GET" && path === "/next/app.js" && response.ok) {
          response.headers.set("x-vera-problem-reports-configured", String(await problemReportsReady()));
        }
        return response;
      },
      createCollaborationUpgradeHandler({ identity, authorization: auth, hub: live, expectedHost: host,
        onMessage: () => { historyWatch?.check(); }, // Live editing can go on for days without a request.
        ...(accountAuthoring?.browserUpgrade && { browser: accountAuthoring.browserUpgrade }),
        ...(frontDoor && { answer: (incoming) => frontDoor.answer(incoming) }),
        ...(drain && gate && admission && { trackUpgrade: (work) => drain.track(work), isAccepting: () => drain.isAccepting,
          withSocketAdmission: (work) => drain.socket(() => gate.admit(admission.identity, "authoring", "socket"), work) }) }),
      canReadLargeBody, drain, frontDoor && ((incoming, kind) => {
        // The front door copies no proxy header, so one here means a tunnel or proxy reached this port itself.
        if (Object.keys(incoming.headers).some(name => PROXY_HEADER.test(name))) return undefined;
        const path = (incoming.url ?? "").split("?", 1)[0]!;
        if (kind === "http" && isMachineRoute(path)) return pendingFile !== undefined && existsSync(pendingFile) ? undefined : {};
        return frontDoor.admits(incoming, kind, isPublicAssetRequest(incoming.method, path)) ? frontDoor.answer(incoming) : undefined;
      }));
    if (idleFailed) throw new QaStartupRefusal();
    imports?.resume();
    buildRequests.resumeEmails();
    historyWatch?.check();
    started = true;
    return { server, stop, ...(authoring && { authoringLaunchCode: authoring.launchCode }) };
  } catch {
    await stop().catch(() => undefined);
    throw new QaStartupRefusal();
  }
}

const runRegistry = promisify(execFile);

function localQuoteTemplates(env: NodeJS.ProcessEnv): ProjectQuoteTemplates {
  const python = resolve(REPOSITORY_ROOT, ".venv/bin/python");
  return {
    async listSelectableQuoteTemplates(_actor, projectId) {
      try {
        const { stdout } = await runRegistry(python, ["-I", "-m", "vera_timeline_agent.quote_template_cli", "list", projectId], {
          cwd: REPOSITORY_ROOT, env, encoding: "utf8", timeout: 10_000, maxBuffer: 1024 * 1024,
        });
        return { ok: true, value: JSON.parse(stdout) as SelectableQuoteTemplate[] };
      } catch {
        return { ok: false, report: { operation: "list_templates", status: "failed",
          issues: [{ code: "QUOTE_REGISTRY_UNAVAILABLE", status: "unavailable", message: "The local quote template registry is unavailable." }] } };
      }
    },
  };
}

/** Only the trusted checkout's own HEAD is used for source pin verification. */
export async function serveQaFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  authoring = false,
  // Trusted host integration; never selected by an HTTP request or environment flag.
  // The pool/migration overrides are for disposable launcher acceptance only.
  pageInfrastructure: Pick<QaHostInfrastructure, "pageAuthoring" | "pageAuthoringPort" | "createPool" | "migrate"> = {},
): Promise<QaRunningServer> {
  if (env.VERA_STT_MODE === "shared-catalog") throw new QaStartupRefusal();
  const problemReports = problemReportsFromEnvironment(env);
  const countdownRoot = env.VERA_STT_COUNTDOWN_ROOT;
  const historySize = historySizeOutput(env);
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: REPOSITORY_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=normal"], {
      cwd: REPOSITORY_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    });
    if (dirty.trim() !== "") throw new QaStartupRefusal();
    // Without this file Compare, Keep and Update stay unavailable. A shared
    // bearer such as VERA_RESEARCH_BEARER is never used for them instead.
    const readersFile = env.VERA_RESEARCH_READERS_FILE;
    const researchReaders: ResearchReaders | undefined = readersFile === undefined ? undefined : {
      readers: await loadResearchReaders(readersFile, protectedCheckoutRoots()),
      ...(env.VERA_RESEARCH_URL === undefined ? {} : { url: env.VERA_RESEARCH_URL }),
    };
    // Without this file a page can't be captured. Named but unusable is a refusal.
    const captureFile = env.VERA_PAGE_CAPTURE_FILE;
    const page = { ...(captureFile === undefined ? {} : { pageCapture: await loadPageCaptureConfig(captureFile, protectedCheckoutRoots()) }),
      ...pageInfrastructure };
    if (!authoring) return await startQaServer(parseQaConfig(env, sha, REPOSITORY_ROOT), { ...page, problemReports, historySize,
      ...(countdownRoot !== undefined ? { countdownRoot } : {}), ...(researchReaders ? { researchReaders } : {}) });
    const authoringToken = env.VERA_STT_QA_AUTHORING_TOKEN;
    if (!authoringToken) throw new QaStartupRefusal();
    const config = parseQaConfig({
      ...env,
      VERA_STT_MODE: "development-qa",
      VERA_STT_QA_HOST: "127.0.0.1",
      VERA_STT_QA_PORT: env.VERA_STT_QA_PORT ?? DEFAULT_AUTHORING_PORT,
      VERA_STT_SOURCE_SHA: sha,
    }, sha, REPOSITORY_ROOT);
    // Research is optional: missing/invalid credentials disable Footage, not writing.
    // The existing Research client constrains outbound requests to loopback,
    // sends a server-owned bearer and refuses redirects.
    let researchCatalog: AuthoringResearchCatalog | undefined;
    if (env.VERA_RESEARCH_BEARER) {
      try {
        const client = createResearchClient({ bearer: env.VERA_RESEARCH_BEARER,
          ...(env.VERA_RESEARCH_URL === undefined ? {} : { url: env.VERA_RESEARCH_URL }) });
        researchCatalog = {
          ...client,
          async quotePicture(projectId, quote) {
            const retained = await client.readQuotePicture(projectId, quote);
            if (!retained) return null;
            await retainResearchQuotePicture(retained.picture, retained.bytes);
            return retained.picture;
          },
          quoteThumbnail: (projectId, quote, signal) => client.readQuotePicture(projectId, quote, true, signal),
          async quotePassage(projectId: string, quote: Parameters<typeof client.readQuotePassage>[1]) {
            return retainResearchQuotePassage(await client.readQuotePassage(projectId, quote));
          },
          retainedQuotePicture: readRetainedResearchQuotePicture,
        };
      } catch {
        // An unavailable Research service must not prevent local authoring.
      }
    }
    const projectId = env.VERA_RESEARCH_MEDIA_PROJECT;
    const mediaRoot = env.VERA_RESEARCH_MEDIA_ROOT;
    const python = env.VERA_RESEARCH_MEDIA_PYTHON;
    const exportRoot = env.VERA_RESEARCH_EXPORT_ROOT;
    const preparedInputs = env.VERA_AUTHORING_PREPARED_INPUTS;
    let researchMedia: ResearchMediaConfig | undefined;
    if (projectId || mediaRoot || python || preparedInputs) {
      if (!projectId || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(projectId) ||
          !mediaRoot || !isAbsolute(mediaRoot) || !python || !isAbsolute(python) ||
          (exportRoot !== undefined && !isAbsolute(exportRoot)) ||
          (preparedInputs !== undefined && !isAbsolute(preparedInputs))) {
        throw new QaStartupRefusal();
      }
      researchMedia = { projectId, mediaRoot, python, cwd: REPOSITORY_ROOT,
        ...(exportRoot ? { exportRoot } : {}), ...(preparedInputs ? { preparedInputs } : {}) };
    }
    const presenterRoot = env.VERA_PRESENTER_IMPORT_ROOT;
    if (presenterRoot !== undefined && !isAbsolute(presenterRoot)) throw new QaStartupRefusal();
    const cacheRoot = env.VERA_SCRIPT_PREVIEW_CACHE_ROOT;
    if (cacheRoot !== undefined && (!researchMedia || !isAbsolute(cacheRoot))) throw new QaStartupRefusal();
    // Kept beside the private identity file, like the preview's computer voice, unless a folder is named.
    const previewCache = cacheRoot ?? resolve(dirname(realpathSync(config.identityFile)), "preview-media-" + config.databaseName);
    const localFiles = researchCatalog &&
      localFilesFromEnvironment(env, config.identityFile, config.databaseName, protectedCheckoutRoots());
    const resolveCheck = await localResolveCheckFromEnvironment(env, REPOSITORY_ROOT, protectedCheckoutRoots());
    return await startQaServer({ ...config, authoringToken }, {
      ...(resolveCheck && { resolveCheck }),
      ...page,
      ...(localFiles ? { localFiles } : {}),
      problemReports,
      presenterImport: { python: resolve(REPOSITORY_ROOT, ".venv/bin/python"), cwd: REPOSITORY_ROOT,
        ...(presenterRoot !== undefined && { root: presenterRoot }),
        ...(process.platform === "darwin" && { chooseFiles: chooseFilesOnMac }) },
      previewVoice: systemPreviewVoice(),
      ...(countdownRoot !== undefined ? { countdownRoot } : {}),
      historySize,
      quoteTemplates: localQuoteTemplates(env),
      ...(researchCatalog ? { researchCatalog } : {}),
      ...(researchReaders ? { researchReaders } : {}),
      ...(researchMedia ? { researchMedia } : {}),
      ...(researchMedia ? { scriptPreview: { ...researchMedia, cacheRoot: previewCache } } : {}),
    });
  } catch {
    throw new QaStartupRefusal();
  }
}

async function main(): Promise<void> {
  const authoring = process.argv[2] === "--authoring";
  if (authoring) startNextBundle();
  const running = await serveQaFromEnvironment(process.env, authoring);
  const addr = running.server.address();
  if (typeof addr !== "object" || addr === null) throw new QaStartupRefusal();
  // The local link carries a per-launch browser code. Keep the API token private.
  process.stdout.write(running.authoringLaunchCode ?
    `Open VERA Authoring at http://127.0.0.1:${addr.port}/#launch=${running.authoringLaunchCode}\n` :
    `STT development-QA listening on 127.0.0.1:${addr.port}\n`);
  const shutdown = () => { void running.stop().catch(() => { process.exitCode = 1; }); };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main().catch(() => {
    process.stderr.write("STT development-QA host unavailable\n");
    process.exitCode = 1;
  });
}
