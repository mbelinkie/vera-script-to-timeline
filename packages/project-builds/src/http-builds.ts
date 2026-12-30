import {
  ProjectAuthError, type ProjectAuthorizationService, type SuiteIdentityPort,
} from "@vera/project-authorization";
import { ProjectDocumentError } from "@vera/project-documents";

import { checkedStoredSettings } from "@vera/project-documents";
import type { AuthoringProjectSettingsV2 } from "@vera/contracts/v2";

import { AgentAuthenticationError, type AgentCredentialInput, type ProjectAgentAuthenticationService } from "./agent-auth.js";
import { guardedAgentResponse, guardResponseDelivery } from "./agent-delivery.js";
import { BuildInputRefusal } from "./model.js";
import type { ProjectBuildRequestService } from "./requests.js";
import { MAX_RESOLVE_INVENTORY_BYTES, ResolveInventoryError, type ProjectResolveInventoryService } from "./resolve-inventory.js";
import { BuildServiceError, type ProjectBuildSubmissionService } from "./submission.js";
import { type ProjectBuildStatusService, type StageProgress } from "./status.js";

const HEADERS = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff" };
const MAX_BODY = 64 * 1024;
// The Research revision may be up to 4 MiB. This also leaves room for the handoff.
const MAX_FROZEN_PAGE_RESPONSE = 5 * 1024 * 1024;

function reply(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers: HEADERS });
}
function invalid(): never { throw new BuildServiceError("invalid_build_request", 400); }
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  const obj = value as Record<string, unknown>;
  if (Object.keys(obj).length !== keys.length || keys.some((key) => !Object.hasOwn(obj, key))) {
    return invalid();
  }
  return obj;
}
async function body(request: Request, maxBytes = MAX_BODY): Promise<unknown> {
  if (!/^application\/json(?:\s*;|\s*$)/iu.test(request.headers.get("content-type") ?? "")) return invalid();
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/u.test(length) || Number(length) > maxBytes)) return invalid();
  if (!request.body) return invalid();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > maxBytes) { await reader.cancel().catch(() => undefined); return invalid(); }
      chunks.push(item.value);
    }
  } catch { return invalid(); }
  finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown; }
  catch { return invalid(); }
}
function machine(request: Request, projectId: string): AgentCredentialInput {
  const bearer = /^Bearer (sttag_[A-Za-z0-9_-]{43})$/u.exec(request.headers.get("authorization") ?? "");
  const rawVersion = request.headers.get("x-agent-credential-version") ?? "";
  return { projectId, agentToken: bearer?.[1],
    ...(request.headers.get("x-agent-update-plan") === "v1" && { supportsUpdatePlan: true }),
    ...(request.headers.get("x-agent-update-apply") === "v1" && { supportsUpdateApply: true }),
    credentialVersion:
    /^[1-9]\d{0,14}$/u.test(rawVersion) ? Number(rawVersion) : undefined };
}

export interface BuildHttpDependencies {
  readonly identity: SuiteIdentityPort;
  readonly authorization: ProjectAuthorizationService;
  readonly submissions: ProjectBuildSubmissionService;
  readonly requests?: ProjectBuildRequestService;
  readonly withEditorsSettled?: <T>(projectId: string, principal: Parameters<ProjectBuildRequestService["send"]>[1],
    send: () => Promise<T>) => Promise<T>;
  readonly status: ProjectBuildStatusService;
  readonly agents?: ProjectAgentAuthenticationService;
  readonly resolveInventory: ProjectResolveInventoryService;
  readonly countdownBytes?: (projectId: string,
    descriptor: NonNullable<AuthoringProjectSettingsV2["wallOfTextCountdown"]>, ordinal: number) => Uint8Array | null;
}

/** Private backend transport. No request path can grant native write permission. */
export function createProjectBuildHttpHandler(deps: BuildHttpDependencies):
  (request: Request) => Promise<Response> {
  if (deps.authorization.sharedCatalog && !deps.agents) throw new Error("shared_agent_delivery_required");
  const machineReply = (credential: AgentCredentialInput, status: number, body: unknown): Response => {
    const result = reply(status, body);
    return deps.authorization.sharedCatalog ? guardedAgentResponse(result, deps.agents!, credential) : result;
  };
  return async (request) => {
    try {
      const url = new URL(request.url);
      if (url.search) return invalid();
      const path = url.pathname;
      const musicWarnings = /^\/v1\/projects\/([^/]+)\/music-warnings$/u.exec(path);
      const userList = /^\/v1\/projects\/([^/]+)\/builds$/u.exec(path);
      const latestDisplay = /^\/v1\/projects\/([^/]+)\/builds\/latest-display$/u.exec(path);
      const userJob = /^\/v1\/projects\/([^/]+)\/builds\/([^/]+)(\/cancel|\/resume|\/update-plan|\/update-report)?$/u.exec(path);
      const requests = /^\/v1\/projects\/([^/]+)\/build-requests(?:\/([^/]+)(?:\/(start|start-new|take-back|seen|reuse|deliver|review|edit))?)?$/u.exec(path);
      const agentClaim = /^\/v1\/agent\/projects\/([^/]+)\/jobs\/([^/]+)\/claim$/u.exec(path);
      const agentQueue = /^\/v1\/agent\/projects\/([^/]+)\/queue$/u.exec(path);
      const agentLease = /^\/v1\/agent\/projects\/([^/]+)\/jobs\/([^/]+)\/leases\/([1-9]\d*)\/(frozen|progress|inspect|bar-results|update-plan|update-report|countdown\/(0|[1-9]\d*)|page-inputs\/([^/]+))$/u.exec(path);
      const agentInventory = /^\/v1\/agent\/projects\/([^/]+)\/resolve-inventory$/u.exec(path);
      const inventory = /^\/v1\/projects\/([^/]+)\/resolve-inventory$/u.exec(path);
      if (requests && deps.requests) {
        const principal = await deps.authorization.authenticateRequest(request, deps.identity);
        const [, projectId, id, command] = requests;
        if (request.method === "GET" && !command && request.body === null) {
          return reply(200, { request: await deps.requests.read(projectId!, principal, id) });
        }
        if (request.method === "POST") {
          if (!id) {
            const raw = await body(request);
            const input = object(raw, ["requestId", "editorId", "kind", "note", "sourceRevision", "sourceDigest",
              ...(raw && typeof raw === "object" && Object.hasOwn(raw, "lockScript") ? ["lockScript"] : [])]);
            const send = () => deps.requests!.send(projectId!, principal, input);
            const saved = input.lockScript === true && deps.withEditorsSettled ?
              await deps.withEditorsSettled(projectId!, principal, send) : await send();
            deps.requests.notify(projectId!, saved, "request_sent");
            return reply(201, saved);
          }
          if (command === "start" || command === "start-new") {
            return reply(202, await deps.submissions.submit(projectId!, principal, await body(request),
              { id, buildNewTimeline: command === "start-new" }));
          }
          if (command === "deliver" || command === "review" || command === "edit") {
            const field = command === "deliver" ? "videoUrl" : command === "review" ? "outcome" : "stage";
            const saved = await deps.requests.change(projectId!, principal, id, command,
              object(await body(request), [field])[field]);
            if (command === "deliver") deps.requests.notify(projectId!, saved, "video_ready");
            return reply(200, saved);
          }
          if ((command === "take-back" || command === "seen" || command === "reuse") && request.body === null) {
            return reply(200, await deps.requests.change(projectId!, principal, id, command));
          }
        }
        return reply(404, { error: "not_found" });
      }
      if (inventory) {
        if (request.method !== "GET" || request.body !== null) return reply(404, { error: "not_found" });
        const principal = await deps.authorization.authenticateRequest(request, deps.identity);
        return reply(200, await deps.resolveInventory.view(inventory[1]!, principal));
      }
      if (agentInventory && request.method === "POST") {
        const credential = machine(request, agentInventory[1]!);
        return machineReply(credential, 200, await deps.resolveInventory.record(credential,
          await body(request, MAX_RESOLVE_INVENTORY_BYTES)));
      }
      if (latestDisplay) {
        if (request.method !== "GET" || request.body !== null) return reply(404, { error: "not_found" });
        const principal = await deps.authorization.authenticateRequest(request, deps.identity);
        return reply(200, { build: await deps.status.latestDisplay(latestDisplay[1]!, principal) });
      }
      if (musicWarnings || userList || userJob) {
        const principal = await deps.authorization.authenticateRequest(request, deps.identity);
        if (musicWarnings && request.method === "GET" && request.body === null) {
          return reply(200, { report: await deps.status.latestMusicWarnings(musicWarnings[1]!, principal) });
        }
        if (musicWarnings && request.method === "POST") {
          await deps.status.publishMusicWarnings(musicWarnings[1]!, principal, await body(request));
          return reply(201, { published: true });
        }
        if (userList && request.method === "POST") {
          return reply(202, await deps.submissions.submit(userList[1]!, principal, await body(request)));
        }
        if (userJob && request.method === "GET" && userJob[3] === "/update-plan" && request.body === null) {
          return reply(200, await deps.status.readUpdatePlan(userJob[1]!, principal, userJob[2]!));
        }
        if (userJob && request.method === "GET" && userJob[3] === "/update-report" && request.body === null) {
          return reply(200, await deps.status.readUpdateReport(userJob[1]!, principal, userJob[2]!));
        }
        if (userJob && request.method === "GET" && !userJob[3] && request.body === null) {
          return reply(200, await deps.status.get(userJob[1]!, principal, userJob[2]!));
        }
        if (userJob && request.method === "POST" && userJob[3] === "/cancel" && request.body === null) {
          return reply(200, { status: await deps.status.cancel(userJob[1]!, principal, userJob[2]!) });
        }
        if (userJob && request.method === "POST" && userJob[3] === "/resume" && request.body === null) {
          return reply(200, { status: await deps.submissions.resume(userJob[1]!, principal, userJob[2]!) });
        }
      }
      if (agentClaim && request.method === "POST" && request.body === null) {
        const credential = machine(request, agentClaim[1]!);
        return machineReply(credential, 200, await deps.status.claim(credential, agentClaim[2]!));
      }
      if (agentQueue && request.method === "GET" && request.body === null) {
        const credential = machine(request, agentQueue[1]!);
        return machineReply(credential, 200, { jobIds: await deps.status.pollQueued(credential) });
      }
      if (agentQueue && request.method === "POST") {
        const credential = machine(request, agentQueue[1]!);
        await deps.status.observeUpdatePlanTarget(credential, await body(request));
        return machineReply(credential, 200, { recorded: true });
      }
      if (agentLease) {
        const epoch = Number(agentLease[3]);
        if (!Number.isSafeInteger(epoch)) return invalid();
        const credential = machine(request, agentLease[1]!);
        const jobId = agentLease[2]!;
        const frozenReply = (response: Response) =>
          guardResponseDelivery(response, enqueue => deps.status.deliverFrozenToAgent(credential, jobId, epoch, enqueue));
        if (agentLease[5] !== undefined && request.method === "GET" && request.body === null) {
          const ordinal = Number(agentLease[5]);
          if (!Number.isSafeInteger(ordinal)) return invalid();
          const frozen = await deps.status.frozenForAgent(credential, jobId, epoch);
          const settings = checkedStoredSettings(JSON.parse(frozen.settingsJson), frozen.projectId).settings;
          const descriptor = settings.schemaVersion === "authoring-project-settings/v2" ? settings.wallOfTextCountdown : undefined;
          const document = JSON.parse(frozen.documentJson) as { activeDraft: { blocks: { type: string; payload?: { pictureKind: string } }[] } };
          const activeWall = document.activeDraft.blocks.some(row => row.type === "visual_only" && row.payload?.pictureKind === "wall_of_text");
          const bytes = activeWall && descriptor && ordinal <= descriptor.frameCount
            ? deps.countdownBytes?.(frozen.projectId, descriptor, ordinal) : null;
          if (!bytes) return frozenReply(reply(404, { error: "countdown_unavailable" }));
          return frozenReply(new Response(new Uint8Array(bytes), { headers: {
            ...HEADERS, "Content-Type": ordinal === 0 ? "application/json" : "image/png",
          } }));
        }
        if (agentLease[4] === "frozen" && request.method === "GET" && request.body === null) {
          return frozenReply(reply(200, await deps.status.frozenForAgent(credential, jobId, epoch)));
        }
        if (agentLease[6] !== undefined && request.method === "GET" && request.body === null) {
          const result = await deps.status.frozenPageForAgent(credential, jobId, epoch, agentLease[6], request.signal);
          const json = JSON.stringify(result);
          if (Buffer.byteLength(json) > MAX_FROZEN_PAGE_RESPONSE)
            return machineReply(credential, 413, { error: "page_inputs_too_large" });
          return frozenReply(new Response(json, { headers: HEADERS }));
        }
        if (agentLease[4] === "progress" && request.method === "POST") {
          const raw = await body(request);
          const keys = ["status", "stageKey", "receiptDigest", "reasonCode"];
          if (raw && typeof raw === "object" && Object.hasOwn(raw, "partialProjectName")) keys.push("partialProjectName");
          const fields = object(raw, keys);
          if (Object.hasOwn(fields, "partialProjectName") && typeof fields.partialProjectName !== "string") return invalid();
          if (!["running", "needs_action", "waiting_reconcile", "failed"].includes(fields.status as string)) {
            return invalid();
          }
          const report: StageProgress = { leaseEpoch: epoch,
            status: fields.status as StageProgress["status"],
            stageKey: fields.stageKey as string, receiptDigest: fields.receiptDigest as string | null,
            reasonCode: fields.reasonCode as string | null,
            ...(typeof fields.partialProjectName === "string" && { partialProjectName: fields.partialProjectName }) };
          return machineReply(credential, 202, { eventId: await deps.status.appendProgress(credential, agentLease[2]!, report) });
        }
        if (agentLease[4] === "update-plan" && request.method === "POST") {
          await deps.status.reportUpdatePlan(credential, jobId, epoch, await body(request, 512 * 1024));
          return machineReply(credential, 200, { recorded: true });
        }
        if (agentLease[4] === "update-report" && request.method === "POST") {
          await deps.status.reportUpdateApply(credential, jobId, epoch, await body(request, 512 * 1024));
          return machineReply(credential, 200, { recorded: true });
        }
        if (agentLease[4] === "bar-results" && request.method === "POST") {
          await deps.status.reportBarResults(credential, agentLease[2]!, epoch, await body(request, 512 * 1024));
          return machineReply(credential, 200, { recorded: true });
        }
        if (agentLease[4] === "inspect" && request.method === "POST") {
          // Agent may request inspection, but cannot choose an evidence kind or
          // assert success. Only a host-installed independent inspector can.
          const fields = object(await body(request), ["stageKey", "receiptDigest"]);
          if (typeof fields.stageKey !== "string" || typeof fields.receiptDigest !== "string") {
            return invalid();
          }
          return machineReply(credential, 202, { eventId: await deps.status.inspectEvidence(
            credential, agentLease[2]!, epoch, fields.stageKey, fields.receiptDigest,
          ) });
        }
      }
      return reply(404, { error: "not_found" });
    } catch (error) {
      if (error instanceof ProjectAuthError || error instanceof AgentAuthenticationError ||
          error instanceof BuildServiceError || error instanceof ResolveInventoryError ||
          error instanceof BuildInputRefusal || error instanceof ProjectDocumentError) {
        return reply(error.status, { error: error instanceof BuildInputRefusal ? "invalid_build_intent" :
          error instanceof ProjectAuthError ? error.code : error instanceof BuildServiceError ? error.code :
            error.code });
      }
      return reply(503, { error: "service_unavailable" });
    }
  };
}
