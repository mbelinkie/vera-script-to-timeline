import { isResolveCheckBrowserRoute } from "./resolve-check-handler.js";
import { HISTORY_FIRST_NAMES } from "./history-author-labels.js";
import { introOutroRoute } from "./intro-outro-authoring.js";
import { presenterImageRoute } from "./presenter-image-authoring.js";
import { isCountdownBrowserRoute } from "./countdown-authoring.js";
import { isPresenterImportRoute } from "./presenter-import.js";
import { isNativePresenterVideo, isPresenterMediaRoute } from "./presenter-media.js";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { StashWordPlacementV2 } from "@vera/contracts/authoring-v2";
import { browserStructureValidator } from "@vera/contracts/authoring-v2-structure";
import type { PrincipalRef } from "@vera/contracts";
import type { ProjectBuildRequestService } from "@vera/project-builds";
import type { FootageReplacementRequest, FootageReplacementSave, ProjectDocumentService, PrompterExportStore } from "@vera/project-documents";
import type { BrowserCollaborationUpgrade } from "@vera/project-collaboration";
import { ProjectAuthError, type ProjectAuthorizationService, type SuiteIdentityPort } from "@vera/project-authorization";
import { PROJECT_COMMENTS_PATH, PROJECT_CONTRIBUTIONS_PATH, PROJECT_SCRIPT_LOCK_PATH } from "@vera/project-documents";
import { createAuthoringHandler, isHistoryBrowserRoute, isDictionaryBrowserRoute, isSettingsBrowserRead, isPresenterTakesRead, type AuthoringResearchAccess, type AuthoringResearchCatalog, type TransitionEvidenceConfig,
  type YouTubePresentationHostPort } from "./authoring.js";
import { createScriptPreviewHttp, isScriptPreviewByteRead, PREVIEW_ROUTE, type ScriptPreviewPort } from "./script-preview-http.js";
import { ScriptPreviewQueue } from "./script-preview-media.js";
import type { ScriptSpeech } from "./preview-authoring.js";
import type { ResearchMediaConfig } from "./research-media-authoring.js";
import { FRONT_DOOR_HEADER } from "./front-door.js";
import { PROBLEM_REPORT_API_PATH, PROBLEM_REPORT_BROWSER_PATH } from "./problem-reports.js";

/** Host-owned trusted login integration. Never construct this from browser JSON/headers.
 * The bearer is independently verified by SuiteIdentityPort on every request.
 * Session IDs and CSRF tokens must be random, server-owned and rotated on login.
 * Cookie adapters must use HttpOnly, SameSite cookies (Secure on HTTPS).
 */
export interface BrowserAccountPort {
  session(request: Request): Promise<{
    sessionId: string; authorization: string; csrfToken: string;
  } | null>;
  signIn(request: Request): Promise<Response>;
  signOut(request: Request): Promise<Response>;
}
export interface AccountMode {
  identity: SuiteIdentityPort;
  sessions?: BrowserAccountPort;
  /** Host-only: Research verifies the browser and strips cookies in both directions. */
  previewUsesVerifiedFrontDoorSession?: boolean;
  /** Isolated snapshot gateways have no shared Script room. */
  scriptPresence?: boolean;
  /** #793: the host's contribution routes are on. The page asks for nothing until its account says so. */
  contributions?: boolean;
}
function reply(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: {
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
  } });
}
function matches(a: string | null, b: string): boolean {
  return a !== null && Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

const TICKET_PATH = /^\/authoring\/projects\/([a-f0-9-]{36})\/collaboration-ticket$/u;
const TICKET_LIFETIME_MS = 15_000;
const MAX_TICKETS = 1_000;
const MAX_ACCOUNT_TICKETS = 16;
const MAX_SESSION_CONNECTIONS = 16;

interface TicketAccess {
  sessionId: string;
  actorId: string;
  projectId: string;
  membershipVersion: number;
  admissionGeneration?: string;
}
interface Ticket extends TicketAccess {
  expiresAt: number;
}

async function verifiedSession(
  request: Request, origin: string, mode: AccountMode, auth: ProjectAuthorizationService,
) {
  const session = await mode.sessions?.session(request);
  if (!session) throw new ProjectAuthError("authentication_required", 401);
  if (!session.sessionId || !/^Bearer \S+$/u.test(session.authorization) ||
      !/^[a-zA-Z0-9_-]{32,256}$/u.test(session.csrfToken)) {
    throw new ProjectAuthError("authorization_unavailable", 503);
  }
  const principal = await auth.authenticateRequest(new Request(origin, {
    headers: { authorization: session.authorization },
  }), mode.identity);
  return { session, principal };
}

function createBrowserCollaboration(origin: string, mode: AccountMode, auth: ProjectAuthorizationService) {
  const tickets = new Map<string, Ticket>();
  const connections = new Map<string, Set<AbortController>>();
  const assertMembership = async (access: TicketAccess, principal: PrincipalRef): Promise<void> => {
    const current = await auth.authorizeRequest(access.projectId, principal, "view_document");
    if (current.membershipVersion !== access.membershipVersion ||
        current.admissionGeneration !== access.admissionGeneration) throw new ProjectAuthError("version_conflict", 409);
  };
  const issue = async (request: Request, sessionId: string, principal: PrincipalRef, projectId: string) => {
    const input = await request.json().catch(() => null) as { actorId?: unknown; membershipVersion?: unknown; admissionGeneration?: unknown } | null;
    const version = input?.membershipVersion;
    if (typeof input?.actorId !== "string" || typeof version !== "number" ||
        !Number.isSafeInteger(version) || version < 1) return reply(400, { error: "invalid_access_snapshot" });
    if (input.actorId !== principal.principalId) throw new ProjectAuthError("version_conflict", 409);
    const admission = input.admissionGeneration;
    if (auth.sharedCatalog && (typeof admission !== "string" ||
        !/^(0|[1-9][0-9]{0,18})$/u.test(admission) || BigInt(admission) > 9223372036854775807n)) {
      return reply(400, { error: "invalid_access_snapshot" });
    }
    const access: TicketAccess = { sessionId, actorId: principal.principalId, projectId, membershipVersion: version,
      ...(auth.sharedCatalog && typeof admission === "string" && { admissionGeneration: admission }) };
    await assertMembership(access, principal);

    const now = Date.now();
    let outstanding = 0;
    for (const [key, ticket] of tickets) {
      if (ticket.expiresAt <= now) tickets.delete(key);
      else if (ticket.actorId === access.actorId) outstanding += 1;
    }
    if (tickets.size >= MAX_TICKETS || outstanding >= MAX_ACCOUNT_TICKETS) {
      return reply(503, { error: "collaboration_unavailable" });
    }
    const ticket = randomBytes(32).toString("base64url");
    tickets.set(ticket, { ...access, expiresAt: now + TICKET_LIFETIME_MS });
    // This identifier only lets the browser recognize the same binding on
    // reconnect. It is independent of the one-use upgrade credential.
    const bindingId = createHmac("sha256", sessionId)
      .update(JSON.stringify(["vera-collaboration-v1", access.actorId, projectId, version, access.admissionGeneration ?? null])).digest("base64url");
    return reply(200, { ticket, bindingId });
  };
  const upgrade: BrowserCollaborationUpgrade = {
    origin,
    sessionHeader: FRONT_DOOR_HEADER,
    async redeem(request, projectId, proof) {
      const ticket = tickets.get(proof);
      if (!ticket || ticket.projectId !== projectId || ticket.expiresAt <= Date.now()) {
        throw new ProjectAuthError("action_not_allowed", 403);
      }
      const verify = async () => {
        const { session, principal } = await verifiedSession(request, origin, mode, auth);
        if (session.sessionId !== ticket.sessionId || principal.principalId !== ticket.actorId) {
          throw new ProjectAuthError("authentication_required", 401);
        }
        await assertMembership(ticket, principal);
        return principal;
      };
      const principal = await verify();
      // Verify can suspend. A parallel upgrade or sign-out may have removed
      // the ticket in the meantime, so consume and register synchronously.
      if (tickets.get(proof) !== ticket || ticket.expiresAt <= Date.now()) {
        throw new ProjectAuthError("action_not_allowed", 403);
      }
      tickets.delete(proof);
      const active = connections.get(ticket.sessionId) ?? new Set<AbortController>();
      if (active.size >= MAX_SESSION_CONNECTIONS) throw new ProjectAuthError("authorization_unavailable", 503);
      const controller = new AbortController();
      active.add(controller);
      connections.set(ticket.sessionId, active);
      return {
        principal,
        signedOut: controller.signal,
        assertCurrent: async () => { await verify(); },
        release: () => {
          active.delete(controller);
          if (active.size === 0 && connections.get(ticket.sessionId) === active) connections.delete(ticket.sessionId);
        },
      };
    },
  };
  const endSession = (sessionId: string) => {
    for (const [key, ticket] of tickets) if (ticket.sessionId === sessionId) tickets.delete(key);
    for (const controller of connections.get(sessionId) ?? []) controller.abort();
    connections.delete(sessionId);
  };
  return { issue, upgrade, endSession };
}

/** What one signed-in person may reach beyond the script itself. Nothing here is taken from the browser. */
export interface AccountAuthoring {
  authorizeTimelineProject: AuthoringResearchAccess["authorizeTimelineProject"];
  /** This person's own Research reads. Absent, every Research route refuses as before. */
  research?: AuthoringResearchAccess;
  researchMedia?: ResearchMediaConfig;
  researchMediaFor?: (projectId: string) => ResearchMediaConfig;
  /** Explicitly configured source-local port, bound to this verified account. */
  scriptPreview?: (authorization: string) => ScriptPreviewPort;
  youtubePresentation?: YouTubePresentationHostPort;
  /** #84: put back the script from before this person's own changed-range choice. */
  readReplacementReceipt?: (request: FootageReplacementRequest) => ReturnType<ProjectDocumentService["readFootageReplacementReceipt"]>;
  prepareStashWordPlacements?: (projectId: string, writeSessionId: string | undefined,
    placements: StashWordPlacementV2[]) => Promise<void>;
  saveRangeUndo?: (projectId: string, input: FootageReplacementSave) => ReturnType<ProjectDocumentService["saveFootageReplacement"]>;
  prompterExports?: PrompterExportStore;
}

/** Separate opt-in boundary; never enrolls a browser into the shared local identity. */
export function createAccountAuthoringHandler(
  origin: string, mode: AccountMode, auth: ProjectAuthorizationService,
  projects: (request: Request) => Promise<Response>,
  transitionEvidence?: TransitionEvidenceConfig,
  authoringFor?: (principal: PrincipalRef) => AccountAuthoring | Promise<AccountAuthoring>,
  /** Only for the page's own headers: verified footage plays from the browser's memory. */
  playsMedia?: boolean,
  speech?: ScriptSpeech,
  readSavedHead?: (request: Request) => Promise<Response>,
  unreadBuildRequests?: ProjectBuildRequestService["listUnread"],
) {
  const handlers = new Map<string, { authorization: string; catalog: AuthoringResearchCatalog | undefined; handler: ReturnType<typeof createAuthoringHandler> }>();
  // One encoder for the configured host; handles and authority remain per account session.
  let previewQueue: ScriptPreviewQueue | undefined;
  const previews = new Map<string, { authorization: string; actor: string; catalog: AuthoringResearchCatalog | undefined;
    expires: number; http: ReturnType<typeof createScriptPreviewHttp> }>();
  const dropPreview = (id: string) => { previews.get(id)?.http.close(); previews.delete(id); };
  const closePreview = () => { for (const id of previews.keys()) dropPreview(id); previewQueue?.close(); };
  const assets = createAuthoringHandler(origin, "unused-account-assets", projects, undefined, false, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, playsMedia);
  const collaboration = mode.sessions && (!auth.sharedCatalog || mode.scriptPresence !== false) ?
    createBrowserCollaboration(origin, mode, auth) : undefined;
  let collaborationBundle: Promise<string> | undefined;
  const sameOriginBrowser = (request: Request) => {
    const suppliedOrigin = request.headers.get("origin");
    return new URL(request.url).origin === origin &&
      request.headers.get("sec-fetch-site") === "same-origin" &&
      request.headers.get("x-vera-authoring") === "1" &&
      (suppliedOrigin === null || suppliedOrigin === origin) &&
      (request.method === "GET" || suppliedOrigin === origin);
  };
  // Header-only admission to the larger transport budget. Do not replace
  // the gateway's independent session, CSRF, lease and live-head checks.
  const canReadLargeBody = async (request: Request) => {
    if (!sameOriginBrowser(request)) return false;
    try {
      const { session } = await verifiedSession(request, origin, mode, auth);
      return matches(request.headers.get("x-vera-csrf"), session.csrfToken);
    } catch {
      return false;
    }
  };
  const handle = async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    const account = url.pathname === "/authoring/account";
    const buildMessages = account && url.search === "?build-requests=unread";
    const signIn = url.pathname === "/authoring/account/sign-in";
    const signOut = url.pathname === "/authoring/account/sign-out";
    const ticket = TICKET_PATH.exec(url.pathname);
    if (request.method === "GET" && url.pathname === "/collaboration-client.js" && !url.search && collaboration) {
      collaborationBundle ??= build({
        entryPoints: [fileURLToPath(new URL("./collaboration-browser.ts", import.meta.url))],
        bundle: true, platform: "browser", format: "esm", write: false, logLevel: "silent",
        alias: { "node:crypto": fileURLToPath(new URL("./collaboration-browser-crypto.ts", import.meta.url)) },
        plugins: [{
          name: "authoring-structure-validator",
          setup(builder) {
            builder.onResolve({ filter: new RegExp("authoring-v2-structure\\.js$") }, () =>
              ({ path: "script-document-v2", namespace: "authoring-schema" }));
            builder.onLoad({ filter: new RegExp("."), namespace: "authoring-schema" }, () => ({
              contents: browserStructureValidator(),
              resolveDir: fileURLToPath(new URL(".", import.meta.url)),
            }));
          },
        }],
      }).then((result) => result.outputFiles[0]!.text).catch((error: unknown) => {
        collaborationBundle = undefined;
        throw error;
      });
      return new Response(await collaborationBundle, { headers: {
        "Content-Type": "text/javascript; charset=utf-8", "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
      } });
    }
    const reportsProblem = url.pathname === PROBLEM_REPORT_BROWSER_PATH;
    if (!reportsProblem && !url.pathname.startsWith("/authoring/")) return await assets.handle(request);
    const apiPath = reportsProblem ? PROBLEM_REPORT_API_PATH : "/v1" + url.pathname.slice("/authoring".length);
    const comments = PROJECT_COMMENTS_PATH.test(apiPath);
    const contributions = mode.contributions === true && PROJECT_CONTRIBUTIONS_PATH.test(apiPath);
    const authoringPath = url.pathname.slice("/authoring".length);
    const history = isHistoryBrowserRoute(authoringPath, request.method);
    const settingsRead = isSettingsBrowserRead(authoringPath, request.method);
    const presenterMedia = isPresenterMediaRoute(authoringPath, request.method);
    const presenterVideo = isNativePresenterVideo(request, authoringPath, origin);
    const previewCommand = url.pathname === PREVIEW_ROUTE && request.method === "POST" && !url.search;
    const previewBytes = isScriptPreviewByteRead(request, origin);
    // A Research read names its page or version; its own route checks exactly that.
    const researchRead = request.method === "GET" && url.pathname.startsWith("/authoring/research/");
    const presenterTakes = isPresenterTakesRead(authoringPath, request.method);
    if ((url.search && !buildMessages && !comments && !contributions && !history && !researchRead && !settingsRead && !presenterTakes && !presenterMedia) ||
        (!presenterVideo && !previewBytes && !sameOriginBrowser(request))) {
      return reply(403, { error: "same_origin_required" });
    }
    if ((account && request.method !== "GET") ||
        ((signIn || signOut || ticket || reportsProblem) && request.method !== "POST")) {
      return reply(404, { error: "not_found" });
    }
    if (!mode.sessions) return reply(503, { mode: "account", error: "account_provider_unavailable" });
    try {
      // Sign-in is unauthenticated but still requires exact origin and a custom header.
      if (signIn) return auth.sharedCatalog ? reply(403, { error: "action_not_allowed" }) : await mode.sessions.signIn(request);
      const { session, principal } = await verifiedSession(request, origin, mode, auth);
      if (buildMessages) return unreadBuildRequests
        ? reply(200, { requests: await unreadBuildRequests(principal), sharedCatalog: auth.sharedCatalog })
        : reply(404, { error: "not_found" });
      if (account) return reply(200, { mode: "account", actorId: principal.principalId, csrfToken: session.csrfToken,
        ...(mode.scriptPresence === false && { scriptPresence: false }),
        ...(mode.contributions === true && { contributions: true }),
        ...(auth.sharedCatalog && { membershipManagedByCatalog: true }) });
      if (!presenterVideo && !previewBytes && !matches(request.headers.get("x-vera-csrf"), session.csrfToken)) {
        return reply(403, { error: "csrf_required" });
      }
      if (signOut) {
        handlers.delete(session.sessionId);
        dropPreview(session.sessionId);
        const response = await mode.sessions.signOut(request);
        if (response.ok || (response.status >= 300 && response.status < 400)) {
          collaboration?.endSession(session.sessionId);
        }
        return response;
      }
      // These two exact read routes cannot edit a script. The port reauthorizes the saved
      // occurrence and its source. The signed front door owns shared session
      // identity; directly enrolled account browsers still need the private preview cookie.
      if (previewCommand || previewBytes) {
        const own = await authoringFor?.(principal);
        if (!own?.scriptPreview) { dropPreview(session.sessionId); return reply(404, { error: "preview_unconfigured" }); }
        const frontDoorSessionId = mode.previewUsesVerifiedFrontDoorSession ? session.sessionId : undefined;
        const now = Date.now();
        for (const [id, entry] of previews) if (entry.expires <= now) dropPreview(id);
        let cached = previews.get(session.sessionId);
        if (cached && (cached.authorization !== session.authorization || cached.actor !== principal.principalId || cached.catalog !== own.research?.catalog)) {
          dropPreview(session.sessionId); cached = undefined;
        }
        if (!cached) {
          if (previewBytes) return reply(404, { error: "preview_not_found" });
          if (previews.size >= 128) return reply(503, { error: "preview_capacity" });
          const port = own.scriptPreview(session.authorization);
          previewQueue ??= new ScriptPreviewQueue(port);
          cached = { authorization: session.authorization, actor: principal.principalId, catalog: own.research?.catalog,
            expires: now + 10 * 60 * 1000, http: createScriptPreviewHttp(port, origin, previewQueue, frontDoorSessionId) };
          previews.set(session.sessionId, cached);
        }
        cached.expires = now + 10 * 60 * 1000;
        return await (previewCommand ? cached.http.command(request, frontDoorSessionId) : cached.http.media(request, frontDoorSessionId));
      }
      // Any member may report a problem, so like discussion it needs no write lease.
      const buildRoute = auth.sharedCatalog &&
        /^\/v1\/projects\/[^/]+\/(?:agent-pairing-offers|agent-readiness|agents|builds|music-warnings)(?:\/|$)/u.test(apiPath) ||
        /^\/v1\/projects\/[^/]+\/build-requests(?:\/|$)/u.test(apiPath) ||
        request.method === "POST" && /^\/v1\/projects\/[^/]+\/builds(?:\/[^/]+\/resume)?$/u.test(apiPath);
      // The lock is a Producer's setting, not an edit: its own transaction checks the role.
      const scriptLock = PROJECT_SCRIPT_LOCK_PATH.test(apiPath) && request.method === "PUT";
      if (comments || contributions || history || reportsProblem || buildRoute || scriptLock) {
        // The comments service checks the operation's current role and lease in
        // the transaction, including on replay. Viewer discussion needs no lease.
        // Checkpoint creation/approval also have their own transactional role checks;
        // unlike Restore they never mutate the live document or require a write lease.
        // Contributions read, or move one person's own reviewed position (#793).
        const headers = new Headers({ authorization: session.authorization });
        for (const key of ["content-type", "x-vera-write-session", ...(history ? [HISTORY_FIRST_NAMES] : [])]) {
          const value = request.headers.get(key);
          if (value) headers.set(key, value);
        }
        const response = await projects(new Request(origin + apiPath + url.search, {
          method: request.method, headers, body: request.body ? await request.arrayBuffer() : null,
        }));
        const commentRead = /^\/v1\/projects\/[^/]+\/comments$/u.test(apiPath);
        if (commentRead && request.method === "GET" && response.ok && request.headers.get("x-vera-include-build-request") === "1") {
          // Authorize the build read independently, even though it travels with the comments.
          const build = await projects(new Request(origin + apiPath.replace(/\/comments$/u, "/build-requests"), { headers }))
            .catch(() => new Response(null, { status: 503 }));
          return reply(200, { ...await response.json() as Record<string, unknown>,
            buildHandoff: build.ok ? await build.json() as unknown : { status: build.status } });
        }
        return response;
      }
      if (ticket) return collaboration ? await collaboration.issue(request, session.sessionId, principal, ticket[1]!) :
        reply(503, { error: "collaboration_unavailable" });
      if (url.pathname === "/authoring/session") return reply(404, { error: "not_found" });
      let authorizedRequest = request;
      let projectId = /^\/authoring\/(?:projects|research)\/([^/]+)/u.exec(url.pathname)?.[1]?.toLowerCase();
      // A per-setting PATCH, or a new project name, is not a script edit. The downstream transaction
      // checks manage_settings (including replays); never grant a document lease here.
      const settingsPatch = request.method === "PATCH" &&
        /^\/authoring\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\/settings)?$/u.test(url.pathname);
      // The first open edits no script and any member may do it, so it needs no document lease.
      const firstOpen = request.method === "POST" &&
        /^\/authoring\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/open$/u.test(url.pathname);
      const imageRoute = presenterImageRoute(url.pathname.slice("/authoring".length), request.method) ??
        introOutroRoute(url.pathname.slice("/authoring".length), request.method);
      const countdownRoute = isCountdownBrowserRoute(url.pathname.slice("/authoring".length), request.method);
      // The dictionary service checks the current role in its own transaction;
      // it does not acquire or require a script write session.
      const dictionaryRoute = isDictionaryBrowserRoute(url.pathname.slice("/authoring".length), request.method);
      const resolveCheckRoute = isResolveCheckBrowserRoute(authoringPath, request.method);
      // Import edits the recording catalogue under its own role checks, without editing the script.
      const presenterImportRoute = isPresenterImportRoute(url.pathname.slice("/authoring".length), request.method);
      // The exact saved article raster is a read; the downstream service rechecks view access,
      // capture authorization and the pinned document before and after the read.
      const articleRasterRead = request.method === "POST" &&
        /^\/authoring\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/document\/page-authoring\/article-raster$/u.test(url.pathname);
      if (request.method !== "GET" && !settingsPatch && !firstOpen && !countdownRoute && !imageRoute && !dictionaryRoute && !presenterImportRoute && !resolveCheckRoute && !articleRasterRead && url.pathname !== "/authoring/projects" &&
          !/\/(?:members(?:\/[^/]+)?|write-session)$/u.test(url.pathname) &&
          !/\/(?:projection|visual-preview|prompter-export)$/u.test(url.pathname)) {
        const body = await request.clone().json().catch(() => null) as {
          document?: { projectId?: string }; timelineProjectId?: string; liveHead?: unknown; action?: unknown;
        } | null;
        projectId ??= body?.document?.projectId ?? body?.timelineProjectId;
        const writeSessionId = request.headers.get("x-vera-write-session");
        const readWithoutLease = !writeSessionId && request.method === "POST" &&
          (url.pathname === "/authoring/research-media" && body?.action === "frame" ||
            // #793: the Library's clip player only ever reads, so watching a clip needs no turn at editing.
            url.pathname === "/authoring/research-library-media");
        if (!projectId || (!writeSessionId && !readWithoutLease)) return reply(403, { error: "write_session_required" });
        // Pictures, playback and timings are POSTs too. They are reading, which a lock allows.
        const reads = /\/research-(?:library-media|footage-overlap|clip-prior-use|trim-timing)$/u.test(url.pathname) ||
          url.pathname.endsWith("/research-media") && body?.action !== "bind";
        const action = readWithoutLease ? "view_document" : reads ? "work_beside_script" : "edit_document";
        await auth.authorizeRequest(projectId, principal, action, writeSessionId || undefined);
        if (/\/(?:document(?:\/extras-operations)?|checkpoints\/[^/]+\/restore)$/u.test(url.pathname)) {
          if (!body?.liveHead) return reply(409, { error: "live_head_required" });
          // The committing transaction must use the lease that passed this
          // gateway, even if the original JSON omitted or supplied its own.
          const headers = new Headers(request.headers);
          headers.delete("content-length");
          authorizedRequest = new Request(request, {
            headers, body: JSON.stringify({ ...body, writeSessionId }),
          });
        }
      }
      let cached = handlers.get(session.sessionId);
      // Asked on every request, so Research given or taken away counts at once.
      const own = await authoringFor?.(principal);
      if (!cached || cached.authorization !== session.authorization || cached.catalog !== own?.research?.catalog) {
        // Bound transient per-session editor state; an eviction only loses Undo/split proof.
        if (handlers.size >= 1000) handlers.delete(handlers.keys().next().value!);
        cached = { authorization: session.authorization, catalog: own?.research?.catalog,
          handler: createAuthoringHandler(origin, session.authorization, projects, own?.research, true,
            own?.authorizeTimelineProject, own?.researchMedia, own?.saveRangeUndo, transitionEvidence, readSavedHead, own?.youtubePresentation,
            undefined, undefined, speech, undefined, own?.readReplacementReceipt, undefined,
            own?.prepareStashWordPlacements, own?.prompterExports) };
        handlers.set(session.sessionId, cached);
      }
      const media = projectId && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(projectId)
        ? own?.researchMediaFor?.(projectId) : undefined;
      return await cached.handler.handle(authorizedRequest, media);
    } catch (error) {
      if (error instanceof ProjectAuthError) return reply(error.status, { error: error.code });
      return reply(503, { error: "account_provider_unavailable" });
    }
  };
  const handleNoStore = async (request: Request): Promise<Response | undefined> => {
    const response = await handle(request);
    if (response && new URL(request.url).pathname.startsWith("/authoring/")) {
      response.headers.set("Cache-Control", "no-store");
      response.headers.set("Referrer-Policy", "no-referrer");
    }
    return response;
  };
  /** The front door ended this session: forget its editor state, tickets and connections now. */
  const endSession = (sessionId: string) => { handlers.delete(sessionId); dropPreview(sessionId); collaboration?.endSession(sessionId); };
  return { handle: handleNoStore, browserUpgrade: collaboration?.upgrade, canReadLargeBody, endSession, closePreview };
}
