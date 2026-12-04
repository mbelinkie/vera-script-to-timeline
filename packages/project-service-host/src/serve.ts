import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import type { Server } from "node:http";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ProjectAuthorizationService } from "@vera/project-authorization";
import type { TransitionBuildTargetV2 } from "@vera/contracts/transition-menu-v2";
import { createResearchClient } from "@vera/contracts/research-clip-client";
import { createProjectBuildHttpHandler, createProjectBuildPairingApiHandler,
  type AcceptedSourceAuthority, type IndependentEvidenceInspector,
  ProjectAgentAuthenticationService, ProjectAgentPairingService,
  ProjectBuildSubmissionService, ProjectBuildStatusService } from "@vera/project-builds";
import { CollaborationHub, createCollaborationUpgradeHandler,
  liveCommentAnchorResolver, ProjectCollaborationService } from "@vera/project-collaboration";
import { createProjectApiHandler, PROJECT_COMMENTS_PATH, ProjectCommentService, ProjectDocumentService, type FootageReplacementSave,
  SubtitleCopyService } from "@vera/project-documents";

import type { ResearchMediaConfig } from "./research-media-authoring.js";
import { createAccountAuthoringHandler, type AccountMode } from "./account-session.js";
import { listenQaHttp } from "./http.js";
import { loadQaIdentity } from "./qa-identity.js";
import { parseQaConfig, type QaConfig } from "./qa-config.js";
import { applyQaMigrations } from "./migrate.js";
import { createQaPgPool, type QaPgPool } from "./pg-pool.js";
import { createAuthoringHandler, DEFAULT_AUTHORING_PORT,
  type AuthoringResearchCatalog, type TransitionEvidenceConfig } from "./authoring.js";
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
  researchMedia?: ResearchMediaConfig;
  transitionEvidence?: TransitionEvidenceConfig;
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
  let idleFailed = false;
  const stop = (): Promise<void> => {
    closing ??= (async () => {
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
      // Disconnect live editors and write any pending merged text before the pool closes.
      await hub?.close().catch(() => undefined);
      await pool?.close();
    })();
    return closing;
  };
  try {
    const qaIdentity = await loadQaIdentity(config.identityFile, protectedCheckoutRoots());
    const accountIdentity = infrastructure.accountMode?.identity;
    // Account cookies are consumed only by the browser gateway and its ticketed upgrade.
    // Raw API and WebSocket identity adapters receive bearer credentials only.
    const identity = accountIdentity ? { authenticate: async (request: Request) =>
      await accountIdentity.authenticate(new Request(request.url, { headers: {
        authorization: request.headers.get("authorization") ?? "",
      } })) } : qaIdentity;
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
    const auth = new ProjectAuthorizationService(pool);
    const documents = new ProjectDocumentService(pool, auth);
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
    const projects = createProjectApiHandler({ identity, authorization: auth, documents,
      comments: new ProjectCommentService(pool, auth, liveCommentAnchorResolver),
      subtitleCopies: new SubtitleCopyService(pool, auth, documents),
      savedHeadGuard: (db, basis) => collaboration.assertSavedHead(db, basis) });
    const route = (request: Request): Promise<Response> => {
      const path = new URL(request.url).pathname;
      if (path === "/v1/agent-pairing/consume" ||
          /^\/v1\/agent\/projects\/[^/]+\/(jobs|heartbeat)$/u.test(path) ||
          /^\/v1\/projects\/[^/]+\/(agent-pairing-offers|agent-readiness|agents\/)/u.test(path)) {
        return pairing(request);
      }
      if (/^\/v1\/projects\/[^/]+\/(?:builds(?:\/|$)|music-warnings$)/u.test(path) ||
          /^\/v1\/agent\/projects\/[^/]+\/(jobs\/|queue$)/u.test(path)) return builds(request);
      return projects(request);
    };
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
      if (!accessProbe && collaboration.hasPending(projectId)) {
        const scoped = request.method !== "GET" &&
          /\/(?:document(?:\/extras-operations)?|checkpoints\/[^/]+\/restore)$/u.test(new URL(request.url).pathname);
        const body = scoped ? await request.clone().json().catch(() => null) as { liveHead?: unknown } | null : null;
        if (!body?.liveHead) await collaboration.flush(projectId).catch(() => undefined);
      }
      const response = await route(request);
      // A save or membership change made here reaches the people editing live.
      if (request.method !== "GET" && response.ok && collaboration.isActive(projectId)) {
        await live.revalidate(projectId).catch(() => undefined);
        await collaboration.flush(projectId).catch(() => undefined);
      }
      return response;
    };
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
    const authoring = infrastructure.accountMode || authorization === undefined ? undefined :
      createAuthoringHandler(origin, authorization, handleApi, research, false, authorizeTimelineProject,
        infrastructure.researchMedia, saveFootageReplacement, infrastructure.transitionEvidence ?? infrastructure.researchMedia);
    const accountAuthoring = infrastructure.accountMode && createAccountAuthoringHandler(
      origin, infrastructure.accountMode, auth, handleApi, infrastructure.transitionEvidence ?? infrastructure.researchMedia,
    );
    server = await listenQaHttp(config.bindHost, config.port,
      async (request) => await accountAuthoring?.handle(request) ?? await authoring?.handle(request) ?? await handleApi(request),
      createCollaborationUpgradeHandler({ identity, authorization: auth, hub: live, expectedHost: host,
        ...(accountAuthoring?.browserUpgrade && { browser: accountAuthoring.browserUpgrade }) }));
    if (idleFailed) throw new QaStartupRefusal();
    return { server, stop, ...(authoring && { authoringLaunchCode: authoring.launchCode }) };
  } catch {
    await stop().catch(() => undefined);
    throw new QaStartupRefusal();
  }
}

/** Host-owned optional services for local Authoring, derived only from the launch environment. */
export function authoringInfrastructureFromEnvironment(
  env: NodeJS.ProcessEnv,
): Pick<QaHostInfrastructure, "researchCatalog" | "researchMedia" | "transitionEvidence"> {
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
        quoteThumbnail: (projectId, quote) => client.readQuotePicture(projectId, quote, true),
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
  const attestationPath = env.VERA_AUTHORING_TRANSITION_TARGET;
  if (attestationPath !== undefined && (!isAbsolute(attestationPath) || !researchMedia)) throw new QaStartupRefusal();
  // Host-attested Build facts for the exact project; never discovered from or started in Resolve here.
  const transitionEvidence: TransitionEvidenceConfig | undefined = researchMedia && {
    projectId: researchMedia.projectId,
    ...(researchMedia.preparedInputs ? { preparedInputs: researchMedia.preparedInputs } : {}),
    ...(attestationPath === undefined ? {} : { resolveTarget: (document) => readTransitionTarget(attestationPath, document.projectId) }),
  };
  return {
    ...(researchCatalog ? { researchCatalog } : {}),
    ...(researchMedia ? { researchMedia } : {}),
    ...(transitionEvidence ? { transitionEvidence } : {}),
  };
}

const TARGET_KEYS = ["edition", "build", "selectedIdentityVerified", "scripting", "route", "freshProject",
  "frameRate", "directCompositionQualified", "edgeWipeCompositionQualified"];

/** Strict, project-scoped reader for the host-owned target attestation. Unknown shapes supply nothing. */
function readTransitionTarget(path: string, projectId: string): TransitionBuildTargetV2 | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const { projectId: attested, target, ...rest } = parsed as Record<string, unknown>;
    if (Object.keys(rest).length > 0 || attested !== projectId || typeof target !== "object" || target === null) return undefined;
    const fields = target as Record<string, unknown>;
    const rate = fields.frameRate as Record<string, unknown> | undefined;
    if (Object.keys(fields).length !== TARGET_KEYS.length || !TARGET_KEYS.every(key => Object.hasOwn(fields, key)) ||
        (fields.edition !== "studio" && fields.edition !== "free") || typeof fields.build !== "string" ||
        typeof fields.selectedIdentityVerified !== "boolean" ||
        (fields.scripting !== "Local" && fields.scripting !== "Network" && fields.scripting !== "unavailable") ||
        (fields.route !== "qualified_external_cli" && fields.route !== "other") ||
        typeof fields.freshProject !== "boolean" || typeof fields.directCompositionQualified !== "boolean" ||
        typeof fields.edgeWipeCompositionQualified !== "boolean" || typeof rate !== "object" || rate === null ||
        Object.keys(rate).length !== 2 || !Number.isSafeInteger(rate.numerator) || !Number.isSafeInteger(rate.denominator)) return undefined;
    return target as TransitionBuildTargetV2;
  } catch {
    return undefined;
  }
}

/** Only the trusted checkout's own HEAD is used for source pin verification. */
export async function serveQaFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  authoring = false,
): Promise<QaRunningServer> {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: REPOSITORY_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=normal"], {
      cwd: REPOSITORY_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    });
    if (dirty.trim() !== "") throw new QaStartupRefusal();
    if (!authoring) return await startQaServer(parseQaConfig(env, sha, REPOSITORY_ROOT));
    const authoringToken = env.VERA_STT_QA_AUTHORING_TOKEN;
    if (!authoringToken) throw new QaStartupRefusal();
    const config = parseQaConfig({
      ...env,
      VERA_STT_MODE: "development-qa",
      VERA_STT_QA_HOST: "127.0.0.1",
      VERA_STT_QA_PORT: env.VERA_STT_QA_PORT ?? DEFAULT_AUTHORING_PORT,
      VERA_STT_SOURCE_SHA: sha,
    }, sha, REPOSITORY_ROOT);
    return await startQaServer({ ...config, authoringToken }, authoringInfrastructureFromEnvironment(env));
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
