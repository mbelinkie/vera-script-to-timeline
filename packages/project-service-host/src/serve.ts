import { CountdownStore } from "./countdown-store.js";
import { createCountdownAuthoringHandler } from "./countdown-authoring.js";
import { createPageAuthoringPort, type PageAuthoringInfrastructure } from "./page-authoring.js";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import type { Server } from "node:http";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { ProjectAuthError, ProjectAuthorizationService, type SuiteIdentityPort } from "@vera/project-authorization";
import type { SelectableQuoteTemplate } from "@vera/contracts/quote-template-profile";
import { createResearchClient } from "@vera/contracts/research-clip-client";
import { createProjectBuildHttpHandler, createProjectBuildPairingApiHandler,
  type AcceptedSourceAuthority, type IndependentEvidenceInspector,
  ProjectAgentAuthenticationService, ProjectAgentPairingService,
  ProjectBuildSubmissionService, ProjectBuildStatusService } from "@vera/project-builds";
import { CollaborationHub, createCollaborationUpgradeHandler,
  liveCommentAnchorResolver, ProjectCollaborationService } from "@vera/project-collaboration";
import { createProjectApiHandler, PROJECT_COMMENTS_PATH, ProjectCommentService, ProjectDocumentService, ResearchChoiceReadService,
  type FootageReplacementSave, type YouTubePresentationSave, type ProjectQuoteTemplates, type HistoryAuthorNames, type ResearchAuthorizedReadPort, PresenterRecordingsService, SubtitleCopyService,
  PageAuthoringService, type PageAuthoringPort } from "@vera/project-documents";

import type { ResearchMediaConfig } from "./research-media-authoring.js";
import { chooseFilesOnMac, createPresenterImportHandler, PresenterImport, type PresenterImportConfig } from "./presenter-import.js";
import { createResearchReaderPort, loadResearchReaders, type ResearchReaders } from "./research-readers.js";
import { createAccountAuthoringHandler, type AccountMode } from "./account-session.js";
import { createProblemReportHandler, PROBLEM_REPORT_API_PATH, problemReportsFromEnvironment,
  type ProblemReportConfig } from "./problem-reports.js";
import { listenQaHttp, presenterAnalysisProject } from "./http.js";
import { loadQaIdentity } from "./qa-identity.js";
import { parseQaConfig, type QaConfig } from "./qa-config.js";
import { applyQaMigrations } from "./migrate.js";
import { createQaPgPool, type QaPgPool } from "./pg-pool.js";
import { createAuthoringHandler, DEFAULT_AUTHORING_PORT,
  type AuthoringResearchCatalog, type YouTubePresentationHostPort } from "./authoring.js";
import { readRetainedResearchQuotePicture, retainResearchQuotePicture } from "./research-quote-picture-cache.js";

export class QaStartupRefusal extends Error {
  override readonly name = "QaStartupRefusal";
  constructor() { super("development-QA service unavailable"); }
}

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

function protectedCheckoutRoots(): readonly string[] {
  // A detached worktree can live outside the main repository. Secrets must be
  // outside BOTH trees, including paths that enter via parent symlinks.
  const commonGitDir = execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd: REPOSITORY_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  return [REPOSITORY_ROOT, dirname(realpathSync(resolve(REPOSITORY_ROOT, commonGitDir)))];
}

export interface QaRunningServer {
  readonly server: Server;
  readonly authoringLaunchCode?: string;
  stop(): Promise<void>;
}

/** Injectable infrastructure for isolated host tests; production uses real Postgres. */
export interface QaHostInfrastructure {
  accountMode?: AccountMode;
  createPool?: (config: QaConfig, onError: () => void) => QaPgPool;
  migrate?: typeof applyQaMigrations;
  collaborationMaterializeDelayMs?: number;
  /** Only a trusted, independently implemented accepted-source store. */
  acceptedSources?: AcceptedSourceAuthority;
  /** No built-in native inspector: never infer Resolve success from agent HTTP. */
  evidenceInspector?: IndependentEvidenceInspector;
  /** Optional, host-owned Research interface; never exposed as a proxy. */
  researchCatalog?: AuthoringResearchCatalog;
  /** Independent per-principal Research read boundary, not the host catalog bearer. */
  researchChoiceReadPort?: ResearchAuthorizedReadPort;
  /** Each person's own Research credential; used only when no port is supplied. */
  researchReaders?: ResearchReaders;
  /** Exact capture and per-principal Research verification; absent fails closed. */
  pageAuthoringPort?: PageAuthoringPort;
  pageAuthoring?: PageAuthoringInfrastructure;
  researchMedia?: ResearchMediaConfig;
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
  /** Explicit private project asset root, outside both checkout trees. */
  countdownRoot?: string;
  /** Presenter recordings on this Mac. Left out, nothing local can be started. */
  presenterImport?: Omit<PresenterImportConfig, "root"> & { root?: string };
}

/**
 * The production routing seam: `handleApi` flushes a pending live edit into a saved revision before
 * document consumers read; `readSavedHead` is the plain authenticated read the Library count uses, so
 * counting never creates a saved revision. Exported so tests exercise this exact wiring.
 */
export function createProjectApiWiring(
  route: (request: Request) => Promise<Response>,
  collaboration: Pick<ProjectCollaborationService, "hasPending" | "flush" | "isActive">,
  live: Pick<CollaborationHub, "revalidate">,
): { handleApi: (request: Request) => Promise<Response>; readSavedHead: (request: Request) => Promise<Response> } {
  const handleApi = async (request: Request) => {
    const { pathname } = new URL(request.url);
    const projectId = /^\/v1\/projects\/([a-fA-F0-9-]{36})(?:\/|$)/u.exec(pathname)?.[1];
    // Comments use the accepted live head inside their own transaction. A
    // discussion request does not materialize or revalidate the script.
    if (!projectId || PROJECT_COMMENTS_PATH.test(pathname)) return await route(request);
    // Guarded writes must observe pending state inside their transaction.
    // Document consumers retain flush-before-read. The authorization-only
    // access probe (including the browser's per-edit check) has no saved
    // document dependency and must not force a revision on every keystroke.
    const accessProbe = request.method === "GET" &&
      /^\/v1\/projects\/[^/]+\/access$/u.test(new URL(request.url).pathname);
    // Restore must never materialize pending edits before its guard can refuse.
    const restore = request.method === "POST" && /\/checkpoints\/[^/]+\/restore$/u.test(pathname);
    if (!accessProbe && !restore && collaboration.hasPending(projectId)) {
      const scoped = request.method !== "GET" &&
        /\/document(?:\/extras-operations)?$/u.test(pathname);
      const body = scoped ? await request.clone().json().catch(() => null) as { liveHead?: unknown } | null : null;
      if (!body?.liveHead) await collaboration.flush(projectId).catch(() => undefined);
    }
    const localRestore = restore && !(await request.clone().json().catch(() => null) as { liveHead?: unknown } | null)?.liveHead;
    const response = await route(request);
    // A save or membership change made here reaches the people editing live.
    if (request.method !== "GET" && !localRestore && response.ok && collaboration.isActive(projectId)) {
      await live.revalidate(projectId).catch(() => undefined);
      await collaboration.flush(projectId).catch(() => undefined);
    }
    return response;
  };
  return { handleApi, readSavedHead: route };
}

/** Fail before binding if credentials, migrations or database checks fail. */
export async function startQaServer(
  config: QaConfig,
  infrastructure: QaHostInfrastructure = {},
): Promise<QaRunningServer> {
  if (config.deploymentMode !== "development-qa" || config.bindHost !== "127.0.0.1" ||
      !Number.isSafeInteger(config.port) || config.port < 1024 || config.port > 65535) {
    throw new QaStartupRefusal();
  }
  let pool: QaPgPool | undefined;
  let server: Server | undefined;
  let closing: Promise<void> | undefined;
  let hub: CollaborationHub | undefined;
  let imports: PresenterImport | undefined;
  let idleFailed = false;
  const stop = (): Promise<void> => {
    closing ??= (async () => {
      // First, so nothing new starts here while open connections are waited for.
      // The current step runs again on the next start.
      const importsClosed = imports?.close().catch(() => undefined);
      if (server?.listening) {
        await new Promise<void>((resolve) => {
          // Bound shutdown even if a client stops reading an active response.
          const timeout = setTimeout(() => { server?.closeAllConnections(); }, 5_000);
          timeout.unref();
          try {
            server!.close(() => { clearTimeout(timeout); resolve(); });
          } catch {
            clearTimeout(timeout);
            resolve();
          }
        });
      }
      await importsClosed;
      // Disconnect live editors and write any pending merged text before the pool closes.
      await hub?.close().catch(() => undefined);
      await pool?.close();
    })();
    return closing;
  };
  try {
    const checkoutRoots = protectedCheckoutRoots();
    const qaIdentity = await loadQaIdentity(config.identityFile, checkoutRoots);
    const accountIdentity = infrastructure.accountMode?.identity;
    // Account cookies are consumed only by the browser gateway and its ticketed upgrade.
    // Raw API and WebSocket identity adapters receive bearer credentials only.
    const identity: SuiteIdentityPort = accountIdentity ? { authenticate: async (request: Request) =>
      await accountIdentity.authenticate(new Request(request.url, { headers: {
        authorization: request.headers.get("authorization") ?? "",
      } })),
      ...(accountIdentity.displayNameFor && {
        displayNameFor: (issuer: string, subject: string) => accountIdentity.displayNameFor!(issuer, subject),
      }),
    } : qaIdentity;
    const host = `127.0.0.1:${config.port}`;
    const origin = `http://${host}`;
    const authorization = config.authoringToken === undefined ? undefined :
      `Bearer ${config.authoringToken}`;
    if (authorization !== undefined) {
      await qaIdentity.authenticate(new Request(origin, { headers: { authorization } }));
    }
    pool = (infrastructure.createPool ?? createQaPgPool)(config, () => {
      idleFailed = true;
      void stop().catch(() => undefined);
    });
    await (infrastructure.migrate ?? applyQaMigrations)(pool, config);
    if (idleFailed) throw new QaStartupRefusal();
    const auth = new ProjectAuthorizationService(pool, identity);
    // Keep the default beside the verified private identity, not in the
    // checkout or a temporary directory. Distinct databases use distinct roots.
    let countdownRoot = infrastructure.countdownRoot;
    if (countdownRoot === undefined) {
      if (!/^vera_stt_qa_[a-z0-9_]+$/u.test(config.databaseName)) throw new QaStartupRefusal();
      countdownRoot = resolve(dirname(realpathSync(config.identityFile)), "countdowns-" + config.databaseName);
      try { mkdirSync(countdownRoot, { mode: 0o700 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    const countdownStore = new CountdownStore(countdownRoot, checkoutRoots);
    const documents = new ProjectDocumentService(pool, auth, infrastructure.quoteTemplates, countdownStore, infrastructure.historyAuthorNames);
    const countdown = createCountdownAuthoringHandler(auth, identity, documents, countdownStore);
    const agents = new ProjectAgentAuthenticationService(pool, auth);
    const pairing = createProjectBuildPairingApiHandler({ identity, authorization: auth,
      pairing: new ProjectAgentPairingService(pool, auth), agents });
    const builds = createProjectBuildHttpHandler({ identity, authorization: auth,
      submissions: new ProjectBuildSubmissionService(pool, auth, infrastructure.acceptedSources),
      status: new ProjectBuildStatusService(pool, auth, agents, infrastructure.acceptedSources,
        undefined, infrastructure.evidenceInspector) });
    // Live collaboration (#384). Saved revisions are written at most every two
    // seconds while people type, and immediately whenever a request below
    // needs the saved script to be current.
    const collaboration = new ProjectCollaborationService(pool, auth, documents, {
      materializeDelayMs: infrastructure.collaborationMaterializeDelayMs ?? 2_000,
    });
    const live = hub = new CollaborationHub(collaboration);
    await collaboration.recover();
    const researchChoicePort = infrastructure.researchChoiceReadPort ??
      (infrastructure.researchReaders && createResearchReaderPort(infrastructure.researchReaders, pool));
    const researchChoices = researchChoicePort
      ? new ResearchChoiceReadService(documents, researchChoicePort) : undefined;
    const pagePort = infrastructure.pageAuthoringPort ?? (infrastructure.pageAuthoring ? createPageAuthoringPort(infrastructure.pageAuthoring) : undefined);
    const recordings = new PresenterRecordingsService(auth);
    if (infrastructure.presenterImport) {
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
    const projects = createProjectApiHandler({ identity, authorization: auth, documents,
      ...(researchChoices && { researchChoices }),
      ...(pagePort && { pageAuthoring: new PageAuthoringService(documents, pagePort, (db, projectId) => collaboration.assertNoPendingPageWrite(db, projectId)) }),
      comments: new ProjectCommentService(pool, auth, liveCommentAnchorResolver),
      subtitleCopies: new SubtitleCopyService(pool, auth, documents),
      presenterRecordings: recordings,
      savedHeadGuard: (db, basis) => collaboration.assertSavedHead(db, basis),
      noLiveRestoreGuard: (db, projectId) => collaboration.assertNoLiveRoom(db, projectId) });
    const problemReports = createProblemReportHandler({ identity, authorization: auth }, infrastructure.problemReports);
    const route = async (request: Request): Promise<Response> => {
      const path = new URL(request.url).pathname;
      const countdownResponse = await countdown(request);
      if (countdownResponse) return countdownResponse;
      const presenterImportResponse = await presenterImport(request);
      if (presenterImportResponse) return presenterImportResponse;
      if (path === PROBLEM_REPORT_API_PATH) return problemReports(request);
      if (path === "/v1/agent-pairing/consume" ||
          /^\/v1\/agent\/projects\/[^/]+\/(jobs|heartbeat)$/u.test(path) ||
          /^\/v1\/projects\/[^/]+\/(agent-pairing-offers|agent-readiness|agents\/)/u.test(path)) {
        return pairing(request);
      }
      if (/^\/v1\/projects\/[^/]+\/(?:builds(?:\/|$)|music-warnings$)/u.test(path) ||
          /^\/v1\/agent\/projects\/[^/]+\/(jobs\/|queue$)/u.test(path)) return builds(request);
      return projects(request);
    };
    const { handleApi, readSavedHead } = createProjectApiWiring(route, collaboration, live);
    const authorizeTimelineProject = async (projectId: string, action: "view_document" | "edit_document" = "view_document"): Promise<void> => {
      const request = new Request(origin, { headers: { authorization: authorization! } });
      const principal = await auth.authenticateRequest(request, identity);
      await auth.authorizeRequest(projectId, principal, action);
    };
    const research = authorization && infrastructure.researchCatalog ? {
      catalog: infrastructure.researchCatalog, authorizeTimelineProject,
    } : undefined;
    const saveFootageReplacement = async (projectId: string, input: FootageReplacementSave) => {
      const principal = await auth.authenticateRequest(new Request(origin, { headers: { authorization: authorization! } }), identity);
      if (collaboration.hasPending(projectId)) await collaboration.flush(projectId);
      const saved = await documents.saveFootageReplacement(projectId, principal, input);
      if (collaboration.isActive(projectId)) await live.revalidate(projectId).catch(() => undefined);
      return saved;
    };
    const saveYouTubePresentation = async (projectId: string, input: YouTubePresentationSave) => {
      const principal = await auth.authenticateRequest(new Request(origin, { headers: { authorization: authorization! } }), identity);
      const status = await collaboration.flush(projectId);
      const saved = await documents.saveYouTubePresentation(projectId, principal, input,
        status ? (db) => collaboration.assertSavedHead(db, { projectId, revision: input.expectedRevision,
          digest: input.expectedDigest, liveSequence: status.liveSequence }) : undefined);
      if (collaboration.isActive(projectId)) await live.revalidate(projectId).catch(() => undefined);
      return saved;
    };
    const authoring = infrastructure.accountMode || authorization === undefined ? undefined :
      createAuthoringHandler(origin, authorization, handleApi, research, false, authorizeTimelineProject,
        infrastructure.researchMedia, saveFootageReplacement, undefined, readSavedHead, { save: saveYouTubePresentation,
          ...(infrastructure.youtubePresentationSelection ? { selectedPins: infrastructure.youtubePresentationSelection } : {}),
          ...(infrastructure.youtubePresentationCapture ? { readCapture: infrastructure.youtubePresentationCapture } : {}) });
    const accountAuthoring = infrastructure.accountMode && createAccountAuthoringHandler(
      origin, infrastructure.accountMode, auth, handleApi, infrastructure.researchMedia,
    );
    const browserCanReadLargeBody = accountAuthoring?.canReadLargeBody ?? authoring?.canReadLargeBody;
    // Presenter analyses come from the Mac with a bearer, not from the page. The
    // publish itself checks the same permission again in its own transaction.
    const canReadLargeBody = async (request: Request): Promise<boolean> => {
      const projectId = presenterAnalysisProject(request.method, new URL(request.url).pathname);
      if (projectId === undefined) return await browserCanReadLargeBody?.(request) ?? false;
      try {
        await auth.authorizeRequest(projectId, await auth.authenticateRequest(request, identity), "edit_document");
        return true;
      } catch (error) {
        // A refusal is a no; a database failure must not read as "too large".
        if (error instanceof ProjectAuthError && error.status < 500) return false;
        throw error;
      }
    };
    server = await listenQaHttp(config.bindHost, config.port,
      async (request) => await accountAuthoring?.handle(request) ?? await authoring?.handle(request) ?? await handleApi(request),
      createCollaborationUpgradeHandler({ identity, authorization: auth, hub: live, expectedHost: host,
        ...(accountAuthoring?.browserUpgrade && { browser: accountAuthoring.browserUpgrade }) }),
      canReadLargeBody);
    if (idleFailed) throw new QaStartupRefusal();
    imports?.resume();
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
): Promise<QaRunningServer> {
  const problemReports = problemReportsFromEnvironment(env);
  const countdownRoot = env.VERA_STT_COUNTDOWN_ROOT;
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
    if (!authoring) return await startQaServer(parseQaConfig(env, sha, REPOSITORY_ROOT), { problemReports,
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
    return await startQaServer({ ...config, authoringToken }, {
      problemReports,
      presenterImport: { python: resolve(REPOSITORY_ROOT, ".venv/bin/python"), cwd: REPOSITORY_ROOT,
        ...(presenterRoot !== undefined && { root: presenterRoot }),
        ...(process.platform === "darwin" && { chooseFiles: chooseFilesOnMac }) },
      ...(countdownRoot !== undefined ? { countdownRoot } : {}),
      quoteTemplates: localQuoteTemplates(env),
      ...(researchCatalog ? { researchCatalog } : {}),
      ...(researchReaders ? { researchReaders } : {}),
      ...(researchMedia ? { researchMedia } : {}),
    });
  } catch {
    throw new QaStartupRefusal();
  }
}

async function main(): Promise<void> {
  const authoring = process.argv[2] === "--authoring";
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
