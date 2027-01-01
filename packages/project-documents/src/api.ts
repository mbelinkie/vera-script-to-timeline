import { isDeepStrictEqual } from "node:util";

import { parsePageCompare, parseArticlePresentationRead, parseArticleRasterRead, parsePageOperation, parsePageCapture, parseSavedPageRead, type PageAuthoringService } from "./page-authoring.js";
import type { ResearchClipSnapshotV2, ResearchFrameBindingV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import type { PrincipalRef } from "@vera/contracts";
import {
  ProjectAuthError,
  type ProjectAuthorizationService,
  type ScriptLock,
  type SuiteIdentityPort,
} from "@vera/project-authorization";

import {
  ProjectDocumentError,
  ProjectDocumentInputError,
  type ProjectSettings,
  requireSettingKey,
  requireHistoryLimit,
  requireObject,
  requireRevision,
  requireUuid,
  videoFormatTimeline,
} from "./model.js";
import type { ProjectCommentService } from "./comments.js";
import type { ProjectDocumentService, SavedHeadBasis, SavedHeadGuard } from "./service.js";
import type { ResearchChoiceReadService } from "./research-choices.js";
import { parseResearchFollowUp, type ResearchFollowUpQuoteResolver } from "./research-follow-up.js";
import { parseSecondaryTimingOperation, parseSecondaryTimingPreview,
  type SecondaryTimingReadService } from "./secondary-timing.js";
import type { SubtitleCopyService } from "./subtitle-copy.js";
import { MAX_PRESENTER_ANALYSIS_BODY_BYTES, type PresenterRecordingsService } from "./presenter-recordings.js";

/** Default bound for non-script-save requests. */
export const MAX_PROJECT_API_BODY_BYTES = 512 * 1024;
/** Full 8 MiB stored document, room for a document-sized edit, and envelope. */
export const MAX_SCRIPT_SAVE_BODY_BYTES = 16 * 1024 * 1024 + 64 * 1024;
export const PROJECT_COMMENTS_PATH = /^\/v1\/projects\/([^/]+)\/comments(?:\/(operations|mention-targets))?$/u;
export const PROJECT_SCRIPT_LOCK_PATH = /^\/v1\/projects\/([^/]+)\/script-lock$/u;
export const PROJECT_CONTRIBUTIONS_PATH = /^\/v1\/projects\/([^/]+)\/contributions(?:\/(review))?$/u;
export const PROJECT_DICTIONARY_PATH = /^\/v1\/projects\/([^/]+)\/dictionary(?:\/(words)(?:\/([^/]+))?)?$/u;
const headers = {
  "Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
};

function response(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers });
}

function fail(error: unknown): Response {
  if (error instanceof ProjectAuthError) {
    return response(error.status, { error: error.code });
  }
  if (error instanceof ProjectDocumentError) {
    return response(error.status, { error: error.code, ...(error.metadata ?? {}) });
  }
  return response(503, { error: "service_unavailable" });
}

function fields(value: unknown, allowed: readonly string[], required: readonly string[]): Record<string, unknown> {
  const record = requireObject(value);
  if (Object.keys(record).some((key) => !allowed.includes(key)) ||
      required.some((key) => !Object.hasOwn(record, key))) {
    throw new ProjectDocumentInputError("Unexpected or missing request fields.");
  }
  return record;
}

/** Whitelist unique query keys rather than silently taking the first duplicate. */
function queryFields(url: URL, allowed: readonly string[], required: readonly string[] = []): Record<string, string> {
  const found: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, value] of url.searchParams) {
    if (!allowed.includes(key) || Object.hasOwn(found, key) || !value) {
      throw new ProjectDocumentInputError("Invalid query parameters.");
    }
    found[key] = value;
  }
  if (required.some((key) => !Object.hasOwn(found, key))) {
    throw new ProjectDocumentInputError("Missing query parameter.");
  }
  return found;
}

function numericParam(value: string): number {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(value)) throw new ProjectDocumentInputError("Invalid revision.");
  return requireRevision(Number(value));
}

async function jsonBody(request: Request, maxBytes = MAX_PROJECT_API_BODY_BYTES): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:\s*;|\s*$)/iu.test(request.headers.get("content-type") ?? "")) {
    throw new ProjectDocumentInputError("Content-Type must be application/json.");
  }
  const length = request.headers.get("content-length");
  if (length !== null && Number(length) > maxBytes) {
    throw new ProjectDocumentInputError("Request body is too large.");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ProjectDocumentInputError("Missing JSON body.");
  const parts: Uint8Array[] = [];
  let count = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      count += next.value.byteLength;
      if (count > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ProjectDocumentInputError("Request body is too large.");
      }
      parts.push(next.value);
    }
  } catch (error) {
    if (error instanceof ProjectDocumentInputError) throw error;
    throw new ProjectDocumentInputError("Could not read request body.");
  } finally {
    reader.releaseLock();
  }
  try {
    const bytes = new Uint8Array(count);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return requireObject(parsed);
  } catch {
    throw new ProjectDocumentInputError("Invalid JSON object.");
  }
}

export interface ProjectApiDependencies {
  /** Existing trusted suite identity adapter; no user/role values come from JSON or headers. */
  identity?: SuiteIdentityPort;
  authorization: ProjectAuthorizationService;
  documents: ProjectDocumentService;
  comments?: ProjectCommentService;
  /** Trusted host adapter. No configured adapter means these routes are absent. */
  contributions?: {
    read(projectId: string, principal: PrincipalRef, query: Readonly<Record<string, string>>): Promise<unknown>;
    review(projectId: string, principal: PrincipalRef, input: { boundaryToken: string; clientMutationId: string }): Promise<unknown>;
  };
  /** Independent, per-principal Research authorization; absent on unmounted hosts. */
  researchChoices?: ResearchChoiceReadService;
  /** In-process, independently authorized quote review. Never a client-supplied resolution. */
  resolveResearchFollowUpQuote?: (principal: PrincipalRef, authorization: string, projectId: string,
    ...args: Parameters<ResearchFollowUpQuoteResolver>) => ReturnType<ResearchFollowUpQuoteResolver>;
  resolveStashTrimBinding?: (projectId: string, pin: ResearchClipSnapshotV2, rowId: string, payloadId: string,
    signal: AbortSignal) => Promise<ResearchFrameBindingV2 | undefined>;
  pageAuthoring?: PageAuthoringService;
  /** Unmounted unless host injects a verified artifact/time-evidence reader. */
  secondaryTiming?: SecondaryTimingReadService;
  /** Source-pinned, occurrence-owned copy service; absent hosts cannot derive. */
  subtitleCopies?: SubtitleCopyService;
  /** Presenter recordings, takes and readings; absent hosts have no catalogue. */
  presenterRecordings?: PresenterRecordingsService;
  savedHeadGuard?: SavedHeadGuard;
  /** Only checkpoint Restore may replace an unstorable script. */
  liveRestoreGuard?: (db: Parameters<SavedHeadGuard>[0], basis: SavedHeadBasis, principal: PrincipalRef) => Promise<void>;
  /** #2046: owned by the live host, which also tells everyone who has the script open. */
  scriptLock?: { setScriptLock(projectId: string, principal: PrincipalRef, locked: boolean): Promise<ScriptLock | undefined> };
  /** Hosts with collaboration must protect unscoped restores in the same transaction. */
  noLiveRestoreGuard?: (db: Parameters<SavedHeadGuard>[0], projectId: string) => Promise<void>;
}

function savedHeadCheck(
  guard: SavedHeadGuard | undefined, projectId: string, revision: number, value: unknown,
) {
  if (value === undefined) return undefined;
  if (!guard) throw new ProjectDocumentError("service_unavailable", 503, { liveHead: "unavailable" });
  const { digest, liveSequence } = fields(value, ["digest", "liveSequence"], ["digest", "liveSequence"]);
  if (typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/u.test(digest)) {
    throw new ProjectDocumentInputError("Invalid saved head digest.");
  }
  const basis = { projectId, revision, digest, liveSequence: requireRevision(liveSequence) };
  return (db: Parameters<SavedHeadGuard>[0]) => guard(db, basis);
}

/** Unmounted Request -> Response handler. Hosting and identity implementation are outside #380. */
export function createProjectApiHandler(deps: ProjectApiDependencies): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url);
      const path = url.pathname;
      const contributionPath = PROJECT_CONTRIBUTIONS_PATH.exec(path);
      if (contributionPath && !deps.contributions) return response(404, { error: "not_found" });
      if (!deps.identity) throw new ProjectAuthError("authentication_required", 401);
      // Authenticate even for malformed or oversize bodies: no anonymous bypass.
      const principal = await deps.authorization.authenticateRequest(request, deps.identity);
      if (contributionPath) {
        if (!deps.contributions) return response(404, { error: "not_found" });
        const projectId = requireUuid(contributionPath[1]);
        if (request.method === "GET" && !contributionPath[2]) {
          const query = queryFields(url, ["visit", "viewToken", "refresh", "range", "actorId", "showRemoved", "from", "to", "afterReferenceId", "limit"]);
          return response(200, await deps.contributions.read(projectId, principal, query));
        }
        if (request.method === "POST" && contributionPath[2] === "review") {
          queryFields(url, []);
          const body = fields(await jsonBody(request), ["boundaryToken", "clientMutationId"], ["boundaryToken", "clientMutationId"]);
          if (typeof body.boundaryToken !== "string" || body.boundaryToken.length > 8192) throw new ProjectDocumentInputError("Invalid contribution boundary.");
          return response(200, await deps.contributions.review(projectId, principal, {
            boundaryToken: body.boundaryToken, clientMutationId: requireUuid(body.clientMutationId),
          }));
        }
        return response(404, { error: "not_found" });
      }
      const writeSession = /^\/v1\/projects\/([^/]+)\/write-session$/u.exec(path);
      if (writeSession) {
        if (request.method !== "POST") return response(404, { error: "not_found" });
        queryFields(url, []);
        fields(await jsonBody(request), [], []);
        return response(200, { writeSessionId: await deps.authorization.openWriteSession(requireUuid(writeSession[1]), principal) });
      }
      const firstOpen = /^\/v1\/projects\/([^/]+)\/open$/u.exec(path);
      if (firstOpen) {
        if (request.method !== "POST") return response(404, { error: "not_found" });
        queryFields(url, []);
        fields(await jsonBody(request), [], []);
        const opened = await deps.documents.openCatalogProject(requireUuid(firstOpen[1]), principal);
        return response(opened.created ? 201 : 200, opened);
      }
      const access = /^\/v1\/projects\/([^/]+)\/access$/u.exec(path);
      if (access) {
        if (request.method !== "GET") return response(404, { error: "not_found" });
        queryFields(url, []);
        const projectId = requireUuid(access[1]);
        const decision = await deps.authorization.authorizeRequest(projectId, principal, "view_document");
        // Names only word the page's notices (#1184): without them the answer still stands.
        const names = await deps.authorization.memberNames(projectId, principal, decision.membershipVersion ?? 0).catch(() => ({}));
        // What this person may do now: in an archived project everybody only looks (Research #286).
        return response(200, { actorId: principal.principalId, role: decision.archived ? "viewer" : decision.role,
          membershipVersion: decision.membershipVersion, ...names,
          ...(decision.admissionGeneration !== undefined && { admissionGeneration: decision.admissionGeneration }),
          ...(decision.archived && { archived: true }) });
      }
      const lockPath = PROJECT_SCRIPT_LOCK_PATH.exec(path);
      if (lockPath) {
        if (request.method !== "PUT") return response(404, { error: "not_found" });
        queryFields(url, []);
        const projectId = requireUuid(lockPath[1]);
        const { locked } = fields(await jsonBody(request), ["locked"], ["locked"]);
        if (typeof locked !== "boolean") throw new ProjectDocumentInputError("Invalid script lock.");
        if (!deps.scriptLock) throw new ProjectDocumentError("service_unavailable", 503);
        const lock = await deps.scriptLock.setScriptLock(projectId, principal, locked);
        return response(200, { projectId, scriptLock: lock ?? null });
      }
      const members = /^\/v1\/projects\/([^/]+)\/members(?:\/([^/]+))?$/u.exec(path);
      if (members) {
        queryFields(url, []);
        const projectId = requireUuid(members[1]);
        if (request.method === "GET" && members[2] === undefined) {
          return response(200, { projectId,
            members: await deps.authorization.listActiveProjectMembers(projectId, principal) });
        }
        if (request.method === "PATCH" && members[2] !== undefined) {
          if (deps.authorization.sharedCatalog) throw new ProjectAuthError("action_not_allowed", 403);
          const actorId = requireUuid(members[2]);
          const body = fields(await jsonBody(request), ["role"], ["role"]);
          const role = body.role;
          if (role !== null && role !== "producer" && role !== "editor" && role !== "researcher" && role !== "viewer") {
            throw new ProjectDocumentInputError("Invalid project role.");
          }
          const membershipVersion = await deps.authorization.changeMembership(
            projectId, principal, actorId, role,
          );
          return response(200, { actorId, role, membershipVersion });
        }
        return response(404, { error: "not_found" });
      }
      const page = /^\/v1\/projects\/([^/]+)\/document\/page-authoring\/(compare|operations|acquire|job|preview|current|saved-page|article-presentation|article-raster)$/u.exec(path);
      if (page) {
        if (request.method !== "POST") return response(404, { error: "not_found" });
        queryFields(url, []);
        if (!deps.pageAuthoring) throw new ProjectDocumentError("service_unavailable", 503);
        const projectId = requireUuid(page[1]);
        const body = await jsonBody(request);
        if (page[2] === "article-raster") return response(200, await deps.pageAuthoring.articleRaster(projectId, principal, parseArticleRasterRead(body)));
        const lease = request.headers.get("x-vera-write-session");
        if (lease) body.writeSessionId = requireUuid(lease);
        if (page[2] === "article-presentation") return response(200, await deps.pageAuthoring.presentation(projectId, principal, parseArticlePresentationRead(body)));
        if (page[2] === "compare") return response(200, await deps.pageAuthoring.compare(projectId, principal, parsePageCompare(body)));
        if (page[2] === "saved-page") return response(200, await deps.pageAuthoring.savedPage(projectId, principal, parseSavedPageRead(body)));
        if (page[2] === "operations") return response(200, await deps.pageAuthoring.apply(projectId, principal, parsePageOperation(body)));
        return response(200, await deps.pageAuthoring.capture(projectId, principal, parsePageCapture(body, page[2]!)));
      }
      const secondaryTiming = /^\/v1\/projects\/([^/]+)\/document\/secondary-timing(?:\/(preview|operations))?$/u.exec(path);
      if (secondaryTiming) {
        if ((secondaryTiming[2] === "preview" || secondaryTiming[2] === "operations") ?
          request.method !== "POST" : request.method !== "GET") {
          return response(404, { error: "not_found" });
        }
        queryFields(url, []);
        if (!deps.secondaryTiming) throw new ProjectDocumentError("service_unavailable", 503,
          { reason: "timing_evidence_unavailable" });
        const projectId = secondaryTiming[1]!;
        if (secondaryTiming[2] === "operations") {
          const input = parseSecondaryTimingOperation(await jsonBody(request));
          return response(200, await deps.secondaryTiming.apply(projectId, principal, input));
        }
        if (secondaryTiming[2] === "preview") {
          const input = parseSecondaryTimingPreview(await jsonBody(request));
          return response(200, await deps.secondaryTiming.preview(projectId, principal, input));
        }
        return response(200, await deps.secondaryTiming.read(projectId, principal));
      }
      const subtitle = /^\/v1\/projects\/([^/]+)\/subtitle-copies\/([^/]+)(?:\/(derive|rederive|revisions))?$/u.exec(path);
      if (subtitle) {
        if (!deps.subtitleCopies) throw new ProjectDocumentError("service_unavailable", 503);
        const projectId = subtitle[1]!, occurrenceId = subtitle[2]!, resource = subtitle[3];
        if (request.method === "GET" && !resource) {
          queryFields(url, []);
          return response(200, await deps.subtitleCopies.get(projectId, principal, occurrenceId));
        }
        if (request.method === "GET" && resource === "revisions") {
          const query = queryFields(url, ["limit", "beforeVersion"]);
          return response(200, await deps.subtitleCopies.history(projectId, principal, occurrenceId,
            query.limit === undefined ? undefined : requireHistoryLimit(numericParam(query.limit)),
            query.beforeVersion === undefined ? undefined : numericParam(query.beforeVersion)));
        }
        if (request.method === "POST" && resource === "derive") {
          queryFields(url, []);
          const body = fields(await jsonBody(request),
            ["expectedSourceDigest", "expectedDocumentRevision", "expectedDocumentDigest",
              "clientMutationId", "writeSessionId"],
            ["expectedSourceDigest", "expectedDocumentRevision", "expectedDocumentDigest", "clientMutationId"]);
          const created = await deps.subtitleCopies.derive(projectId, principal, {
            occurrenceId, expectedSourceDigest: body.expectedSourceDigest as string,
            expectedDocumentRevision: body.expectedDocumentRevision as number,
            expectedDocumentDigest: body.expectedDocumentDigest as string,
            clientMutationId: body.clientMutationId as string,
            ...(Object.hasOwn(body, "writeSessionId") ? { writeSessionId: body.writeSessionId as string } : {}),
          });
          return response(created.duplicateDelivery ? 200 : 201, created);
        }
        if (request.method === "POST" && resource === "rederive") {
          queryFields(url, []);
          const body = fields(await jsonBody(request),
            ["expectedSourceDigest", "expectedVersion", "clientMutationId", "writeSessionId"],
            ["expectedSourceDigest", "expectedVersion", "clientMutationId"]);
          return response(200, await deps.subtitleCopies.rederive(projectId, principal, {
            occurrenceId, expectedSourceDigest: body.expectedSourceDigest as string,
            expectedVersion: body.expectedVersion as number,
            clientMutationId: body.clientMutationId as string,
            ...(Object.hasOwn(body, "writeSessionId") ? { writeSessionId: body.writeSessionId as string } : {}),
          }));
        }
        if (request.method === "PATCH" && !resource) {
          queryFields(url, []);
          const body = fields(await jsonBody(request),
            ["operation", "expectedSourceDigest", "expectedVersion", "clientMutationId",
              "writeSessionId", "englishText"],
            ["operation", "expectedSourceDigest", "expectedVersion", "clientMutationId"]);
          if (body.operation !== "edit" && body.operation !== "approve") {
            throw new ProjectDocumentInputError("Invalid subtitle operation.");
          }
          if ((body.operation === "edit") !== Object.hasOwn(body, "englishText")) {
            throw new ProjectDocumentInputError("Invalid subtitle operation fields.");
          }
          const base = {
            occurrenceId, expectedSourceDigest: body.expectedSourceDigest as string,
            expectedVersion: body.expectedVersion as number,
            clientMutationId: body.clientMutationId as string,
            ...(Object.hasOwn(body, "writeSessionId") ? { writeSessionId: body.writeSessionId as string } : {}),
          };
          return response(200, body.operation === "edit" ?
            await deps.subtitleCopies.edit(projectId, principal,
              { ...base, englishText: body.englishText as string }) :
            await deps.subtitleCopies.approve(projectId, principal, base));
        }
        return response(404, { error: "not_found" });
      }
      const presenter = /^\/v1\/projects\/([^/]+)\/presenter-recordings(?:\/(status|edit-preview|takes|pace-samples|export-sequence|analyses|readings)(?:\/([^/]+))?)?$/u.exec(path);
      if (presenter) {
        const projectId = presenter[1]!, resource = presenter[2], id = presenter[3];
        const publishes = request.method === "POST" && resource === "analyses" && !id;
        const previews = request.method === "POST" && resource === "edit-preview" && !id;
        if (!publishes && !previews && (request.method !== "GET" || resource === "edit-preview" ||
            (resource === "analyses" || resource === "readings") !== (id !== undefined))) {
          return response(404, { error: "not_found" });
        }
        const query = queryFields(url, resource === "takes" ? ["expectedRevision", "rowId", "takeId", "from", "to", "play", "cut", "repair"] : []);
        if (!deps.presenterRecordings) throw new ProjectDocumentError("service_unavailable", 503);
        if (publishes) {
          const lease = request.headers.get("x-vera-write-session");
          const published = await deps.presenterRecordings.publish(projectId, principal,
            await jsonBody(request, MAX_PRESENTER_ANALYSIS_BODY_BYTES), lease ?? undefined);
          return response(published.duplicateDelivery ? 200 : 201, published);
        }
        if (previews) return response(200, await deps.presenterRecordings.previewEdit(projectId, principal, await jsonBody(request),
          request.headers.get("x-vera-write-session") ?? undefined));
        if (resource === "status") return response(200, await deps.presenterRecordings.status(projectId, principal));
        if (resource === "takes") {
          const expected = query.expectedRevision === undefined ? undefined : numericParam(query.expectedRevision);
          const range = [query.takeId, query.from, query.to];
          const { play, cut, repair } = query;
          if (cut !== undefined && (!query.rowId || play !== undefined || range.some(Boolean)) ||
            repair !== undefined && (cut === undefined || repair !== "current" && repair !== "reading" &&
              repair !== "before" && repair !== "after" && repair !== "release")) {
            throw new ProjectDocumentInputError("Choose a saved cut and a repair to preview.");
          }
          if (play !== undefined && (!query.rowId || (play !== "current" && play !== "proposed") ||
            play === "current" && range.some(Boolean))) throw new ProjectDocumentInputError("Choose what to play.");
          if (range.some(Boolean) && (!query.rowId || !range.every(Boolean)) || query.rowId && expected === undefined) {
            throw new ProjectDocumentInputError("Choose a row and name its saved revision. A take needs both sentence numbers.");
          }
          if (!query.rowId || expected === undefined) {
            return response(200, await deps.presenterRecordings.takes(projectId, principal, expected));
          }
          const rowId = requireUuid(query.rowId);
          const { effective } = await deps.documents.getSettings(projectId, principal);
          const { width, height } = videoFormatTimeline(effective.videoFormat);
          const settings = { width, height, allowJumpCuts: effective.allowJumpCuts };
          if (cut !== undefined) {
            return response(200, await deps.presenterRecordings.cutRepairOptions(projectId, principal, expected, rowId,
              requireUuid(cut), repair, settings));
          }
          const scope = query.takeId ? { rowId, takeId: requireUuid(query.takeId),
            from: numericParam(query.from!), to: numericParam(query.to!) } : { rowId };
          return response(200, await deps.presenterRecordings.takeChoiceOptions(projectId, principal, expected, scope, play, settings));
        }
        if (resource === "pace-samples") return response(200, await deps.presenterRecordings.paceSamples(projectId, principal));
        if (resource === "export-sequence") {
          return response(200, { sequence: await deps.presenterRecordings.prompterExportSequence(projectId, principal) });
        }
        if (resource === "analyses") {
          return response(200, await deps.presenterRecordings.getAnalysis(projectId, principal, id!));
        }
        if (resource === "readings") {
          const [reading] = await deps.presenterRecordings.getReadings(projectId, principal, [id!]);
          if (!reading) throw new ProjectDocumentError("not_found", 404);
          return response(200, reading);
        }
        return response(200, await deps.presenterRecordings.list(projectId, principal));
      }
      const researchChoices = /^\/v1\/projects\/([^/]+)\/research-choices(?:\/(compare|choice))?$/u.exec(path);
      if (researchChoices) {
        if (researchChoices[2] === "choice" && request.method !== "POST" ||
            researchChoices[2] !== "choice" && request.method !== "GET") {
          return response(404, { error: "not_found" });
        }
        if (!deps.researchChoices) throw new ProjectDocumentError("service_unavailable", 503);
        const projectId = researchChoices[1]!;
        if (researchChoices[2] === "choice") {
          queryFields(url, []);
          const data = fields(await jsonBody(request),
            ["choice", "occurrenceId", "researchProjectId", "clipId", "expectedRevision",
              "expectedClipVersion", "expectedLatestVersion", "clientMutationId", "writeSessionId", "followUp"],
            ["choice", "occurrenceId", "researchProjectId", "clipId", "expectedRevision",
              "expectedClipVersion", "expectedLatestVersion"]);
          return response(200, await deps.researchChoices.choose(projectId, principal, {
            choice: data.choice as "keep" | "update",
            occurrenceId: data.occurrenceId as string,
            researchProjectId: data.researchProjectId as string,
            clipId: data.clipId as string,
            expectedRevision: data.expectedRevision as number,
            expectedClipVersion: data.expectedClipVersion as number,
            expectedLatestVersion: data.expectedLatestVersion as number,
            ...(Object.hasOwn(data, "clientMutationId") ?
              { clientMutationId: data.clientMutationId as string } : {}),
            ...(Object.hasOwn(data, "writeSessionId") ?
              { writeSessionId: data.writeSessionId as string } : {}),
            ...(Object.hasOwn(data, "followUp") ? { followUp: parseResearchFollowUp(data.followUp) } : {}),
          }, deps.resolveResearchFollowUpQuote && ((document, operation) =>
            deps.resolveResearchFollowUpQuote!(principal, request.headers.get("authorization") ?? "", projectId, document, operation))));
        }
        if (researchChoices[2] === "compare") {
          const query = queryFields(url, ["occurrenceId"], ["occurrenceId"]);
          return response(200, await deps.researchChoices.compare(projectId, principal, query.occurrenceId!));
        }
        queryFields(url, []);
        return response(200, await deps.researchChoices.list(projectId, principal));
      }
      const history = /^\/v1\/projects\/([^/]+)\/history(?:\/(compare|[^/]+))?$/u.exec(path);
      if (history && request.method === "GET") {
        const id = history[1]!;
        if (!history[2]) {
          const query = queryFields(url, ["limit", "beforeRevision"]);
          return response(200, await deps.documents.listDocumentRevisions(id, principal, {
            ...(query.limit === undefined ? {} : { limit: requireHistoryLimit(numericParam(query.limit)) }),
            ...(query.beforeRevision === undefined ? {} : { beforeRevision: numericParam(query.beforeRevision) }),
          }));
        }
        if (history[2] === "compare") {
          const query = queryFields(url, ["fromRevision", "toRevision", "detail"], ["fromRevision", "toRevision"]);
          const detail = query.detail;
          if (detail !== undefined && detail !== "structured") {
            throw new ProjectDocumentInputError("Invalid query parameters.");
          }
          return response(200, await deps.documents.compareDocumentRevisions(id, principal,
            numericParam(query.fromRevision!), numericParam(query.toRevision!), detail));
        }
        queryFields(url, []);
        return response(200, await deps.documents.getDocumentRevision(id, principal, numericParam(history[2])));
      }
      const checkpoint = /^\/v1\/projects\/([^/]+)\/checkpoints(?:\/([^/]+)(?:\/(approve|restore))?)?$/u.exec(path);
      if (checkpoint) {
        const id = checkpoint[1]!;
        const checkpointId = checkpoint[2];
        const operation = checkpoint[3];
        if (request.method === "GET" && !operation) {
          if (checkpointId) {
            queryFields(url, []);
            return response(200, await deps.documents.getCheckpoint(id, principal, checkpointId));
          }
          const query = queryFields(url, ["limit", "beforeCheckpointId"]);
          return response(200, await deps.documents.listCheckpoints(id, principal, {
            ...(query.limit === undefined ? {} : { limit: requireHistoryLimit(numericParam(query.limit)) }),
            ...(query.beforeCheckpointId === undefined ? {} : { beforeCheckpointId: query.beforeCheckpointId }),
          }));
        }
        if (request.method === "POST") {
          queryFields(url, []);
          if (!checkpointId) {
            const data = fields(await jsonBody(request),
              ["checkpointId", "clientMutationId", "name", "sourceRevision"],
              ["checkpointId", "clientMutationId", "name", "sourceRevision"]);
            const created = await deps.documents.createCheckpoint(id, principal, {
              checkpointId: data.checkpointId as string,
              clientMutationId: data.clientMutationId as string,
              name: data.name as string,
              sourceRevision: data.sourceRevision as number,
            });
            return response(created.duplicateDelivery ? 200 : 201, created);
          }
          if (operation === "approve") {
            const data = fields(await jsonBody(request), ["clientMutationId"], ["clientMutationId"]);
            const approved = await deps.documents.approveCheckpoint(id, principal, checkpointId,
              { clientMutationId: data.clientMutationId as string });
            return response(approved.duplicateDelivery ? 200 : 201, approved);
          }
          if (operation === "restore") {
            const guard = deps.liveRestoreGuard;
            const data = fields(await jsonBody(request),
              ["expectedRevision", "clientMutationId", "writeSessionId", "liveHead"],
              ["expectedRevision", "clientMutationId"]);
            return response(200, await deps.documents.restoreCheckpoint(id, principal, checkpointId, {
              expectedRevision: data.expectedRevision as number,
              clientMutationId: data.clientMutationId as string,
              ...(Object.hasOwn(data, "writeSessionId") ? { writeSessionId: data.writeSessionId as string } : {}),
            }, data.liveHead === undefined && (deps.noLiveRestoreGuard || deps.savedHeadGuard || guard)
              ? async (db) => {
                if (!deps.noLiveRestoreGuard) throw new ProjectDocumentError("service_unavailable", 503, { liveHead: "unavailable" });
                await deps.noLiveRestoreGuard(db, id);
              }
              : savedHeadCheck(guard ? (db, basis) => guard(db, basis, principal) : deps.savedHeadGuard,
                id, data.expectedRevision as number, data.liveHead)));
          }
        }
        return response(404, { error: "not_found" });
      }
      const commentPath = PROJECT_COMMENTS_PATH.exec(path);
      if (commentPath) {
        if (!deps.comments) throw new ProjectDocumentError("service_unavailable", 503);
        const projectId = commentPath[1]!;
        if (request.method === "GET" && !commentPath[2]) {
          queryFields(url, []);
          return response(200, await deps.comments.getComments(projectId, principal));
        }
        if (request.method === "GET" && commentPath[2] === "mention-targets") {
          const { limit, afterActorId } = queryFields(url, ["limit", "afterActorId"]);
          return response(200, await deps.comments.getMentionTargets(projectId, principal, {
            ...(limit !== undefined && { limit: numericParam(limit) }),
            ...(afterActorId !== undefined && { afterActorId }),
          }));
        }
        if (request.method === "POST" && commentPath[2] === "operations") {
          queryFields(url, []);
          const input = fields(await jsonBody(request),
            ["expectedCommentRevision", "clientMutationId", "operation"],
            ["expectedCommentRevision", "clientMutationId", "operation"]);
          const writeSessionId = request.headers.get("x-vera-write-session");
          return response(200, await deps.comments.applyOperation(projectId, principal, {
            expectedCommentRevision: input.expectedCommentRevision as number,
            clientMutationId: input.clientMutationId as string,
            operation: input.operation,
            ...(writeSessionId && { writeSessionId }),
          }));
        }
        return response(404, { error: "not_found" });
      }
      const project = /^\/v1\/projects\/([^/]+)(?:\/(document|settings|quote-template-options))?$/u.exec(path);
      if (url.search && (request.method !== "GET" || project?.[2] !== "settings")) {
        throw new ProjectDocumentInputError("Query parameters are not supported.");
      }
      if (path === "/v1/projects" && request.method === "POST") {
        const body = fields(await jsonBody(request),
          ["clientRequestId", "projectId", "title", "document", "settings"],
          ["clientRequestId", "projectId", "title", "document"]);
        const result = await deps.documents.createProject(principal, {
          clientRequestId: body.clientRequestId as string,
          projectId: body.projectId as string,
          title: body.title as string,
          document: body.document as ScriptDocumentV2,
          ...(Object.hasOwn(body, "settings") ? { settings: body.settings as ProjectSettings } : {}),
        });
        return response(result.duplicateDelivery ? 200 : 201, result);
      }
      const ideasPath = /^\/v1\/projects\/([^/]+)\/ideas(?:\/(promotions))?$/u.exec(path);
      if (ideasPath) {
        const projectId = ideasPath[1]!;
        if (request.method === "GET" && !ideasPath[2]) {
          return response(200, await deps.documents.getIdeas(projectId, principal));
        }
        if (request.method === "PUT" && !ideasPath[2]) {
          const input = fields(await jsonBody(request),
            ["expectedIdeasRevision", "clientMutationId", "ideas", "writeSessionId"],
            ["expectedIdeasRevision", "clientMutationId", "ideas"]);
          return response(200, await deps.documents.putIdeas(projectId, principal, {
            expectedIdeasRevision: input.expectedIdeasRevision as number,
            clientMutationId: input.clientMutationId as string,
            ideas: input.ideas as Parameters<ProjectDocumentService["putIdeas"]>[2]["ideas"],
            ...(Object.hasOwn(input, "writeSessionId") ? { writeSessionId: input.writeSessionId as string } : {}),
          }));
        }
        if (request.method === "POST" && ideasPath[2] === "promotions") {
          const input = fields(await jsonBody(request),
            ["expectedIdeasRevision", "expectedRevision", "clientMutationId", "ideaId",
              "draftBlockId", "orderKey", "destination", "writeSessionId"],
            ["expectedIdeasRevision", "expectedRevision", "clientMutationId", "ideaId",
              "draftBlockId", "orderKey", "destination"]);
          return response(200, await deps.documents.promoteIdea(projectId, principal, {
            expectedIdeasRevision: input.expectedIdeasRevision as number,
            expectedRevision: input.expectedRevision as number,
            clientMutationId: input.clientMutationId as string,
            ideaId: input.ideaId as string,
            draftBlockId: input.draftBlockId as string,
            orderKey: input.orderKey as string,
            destination: input.destination as Parameters<ProjectDocumentService["promoteIdea"]>[2]["destination"],
            ...(Object.hasOwn(input, "writeSessionId") ? { writeSessionId: input.writeSessionId as string } : {}),
          }));
        }
        return response(404, { error: "not_found" });
      }
      const extras = /^\/v1\/projects\/([^/]+)\/document\/extras-operations$/u.exec(path);
      if (extras) {
        if (request.method !== "POST") return response(404, { error: "not_found" });
        queryFields(url, []);
        const data = fields(await jsonBody(request),
          ["expectedRevision", "clientMutationId", "operation", "writeSessionId", "liveHead", "recordHistory"],
          ["expectedRevision", "clientMutationId", "operation"]);
        return response(200, await deps.documents.applyExtrasOperation(extras[1]!, principal, {
          expectedRevision: data.expectedRevision as number,
          clientMutationId: data.clientMutationId as string,
          operation: data.operation,
          recordHistory: data.recordHistory,
          ...(Object.hasOwn(data, "writeSessionId") ? { writeSessionId: data.writeSessionId as string } : {}),
        }, savedHeadCheck(deps.savedHeadGuard, extras[1]!, data.expectedRevision as number, data.liveHead),
        deps.researchChoices && (async (pin, row, binding) => {
          await deps.researchChoices!.verifyCurrentTrimPin(principal, pin);
          if (!binding) return;
          const verified = await deps.resolveStashTrimBinding?.(extras[1]!, pin, row.id, row.payload.payloadId, request.signal);
          if (!verified || !isDeepStrictEqual(verified, binding)) {
            throw new ProjectDocumentError("invalid_request", 400, { operationCode: "STASH_CLIP_BINDING_UNVERIFIED" });
          }
          await deps.researchChoices!.verifyCurrentTrimPin(principal, pin);
        })));
      }
      const dictionary = PROJECT_DICTIONARY_PATH.exec(path);
      if (dictionary) {
        queryFields(url, []);
        const projectId = requireUuid(dictionary[1]);
        if (request.method === "GET" && dictionary[2] === undefined) {
          return response(200, await deps.documents.getDictionary(projectId, principal));
        }
        if (request.method === "POST" && dictionary[2] === "words" && dictionary[3] === undefined) {
          const data = fields(await jsonBody(request), ["word"], ["word"]);
          return response(200, await deps.documents.addDictionaryWord(projectId, principal, data.word));
        }
        if (request.method === "DELETE" && dictionary[3] !== undefined) {
          if (request.body !== null) throw new ProjectDocumentInputError("Unexpected request body.");
          let word: string;
          try { word = decodeURIComponent(dictionary[3]); }
          catch { throw new ProjectDocumentInputError("Invalid dictionary word encoding."); }
          return response(200, await deps.documents.removeDictionaryWord(projectId, principal, word));
        }
        return response(404, { error: "not_found" });
      }
      if (!project) return response(404, { error: "not_found" });
      const id = project[1]!;
      const resource = project[2];
      if (request.method === "GET") {
        if (resource === "document") return response(200, await deps.documents.getDocument(id, principal));
        if (resource === "settings") {
          if (url.search) {
            const keys = ["setting", "baseSettingsRevision"];
            const params = queryFields(url, keys, keys);
            return response(200, await deps.documents.getSettings(id, principal, {
              setting: requireSettingKey(params.setting),
              baseSettingsRevision: numericParam(params.baseSettingsRevision!),
            }));
          }
          return response(200, await deps.documents.getSettings(id, principal));
        }
        if (resource === "quote-template-options") {
          queryFields(url, []);
          return response(200, await deps.documents.getQuoteTemplateOptions(id, principal));
        }
        if (!resource) return response(200, { project: await deps.documents.getProject(id, principal) });
      }
      if (request.method === "PATCH" && !resource) {
        const body = fields(await jsonBody(request),
          ["expectedProjectVersion", "clientMutationId", "title", "writeSessionId"],
          ["expectedProjectVersion", "clientMutationId", "title"]);
        return response(200, await deps.documents.patchProject(id, principal, {
          expectedProjectVersion: body.expectedProjectVersion as number,
          clientMutationId: body.clientMutationId as string,
          title: body.title as string,
          ...(Object.hasOwn(body, "writeSessionId") ? { writeSessionId: body.writeSessionId as string } : {}),
        }));
      }
      if (request.method === "PUT" && resource === "document") {
        const body = fields(await jsonBody(request, MAX_SCRIPT_SAVE_BODY_BYTES),
          ["expectedRevision", "clientMutationId", "document", "writeSessionId", "liveHead", "shotReplacement"],
          ["expectedRevision", "clientMutationId", "document"]);
        return response(200, await deps.documents.putDocument(id, principal, {
          expectedRevision: body.expectedRevision as number,
          clientMutationId: body.clientMutationId as string,
          document: body.document as ScriptDocumentV2,
          shotReplacement: body.shotReplacement,
          ...(Object.hasOwn(body, "writeSessionId") ? { writeSessionId: body.writeSessionId as string } : {}),
        }, savedHeadCheck(deps.savedHeadGuard, id, body.expectedRevision as number, body.liveHead)));
      }
      if (request.method === "PATCH" && resource === "settings") {
        const keys = ["clientMutationId", "baseSettingsRevision", "setting", "value"];
        const body = fields(await jsonBody(request), keys, keys);
        return response(200, await deps.documents.patchSetting(id, principal, {
          clientMutationId: requireUuid(body.clientMutationId),
          baseSettingsRevision: requireRevision(body.baseSettingsRevision),
          setting: requireSettingKey(body.setting),
          value: body.value,
        }));
      }
      if (request.method === "PUT" && resource === "settings") {
        queryFields(url, []);
        const body = fields(await jsonBody(request),
          ["expectedSettingsRevision", "clientMutationId", "settings"],
          ["expectedSettingsRevision", "clientMutationId", "settings"]);
        return response(200, await deps.documents.putSettings(id, principal, {
          expectedSettingsRevision: body.expectedSettingsRevision as number,
          clientMutationId: body.clientMutationId as string,
          settings: body.settings as ProjectSettings,
        }));
      }
      return response(404, { error: "not_found" });
    } catch (error) {
      return fail(error);
    }
  };
}
