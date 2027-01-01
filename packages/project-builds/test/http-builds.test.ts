/* eslint-disable @typescript-eslint/require-await -- intentionally async mock ports. */
import { randomUUID } from "node:crypto";

import { ProjectAuthError, type ProjectAuthorizationService } from "@vera/project-authorization";
import { sha256 } from "@vera/project-documents";
import { describe, expect, it, vi } from "vitest";
import type { AgentCredentialInput, ProjectAgentAuthenticationService } from "../src/agent-auth.js";
import { agentResponseDelivery } from "../src/agent-delivery.js";

import { createProjectBuildHttpHandler } from "../src/http-builds.js";
import { BuildServiceError, type ProjectBuildSubmissionService } from "../src/submission.js";
import type { ProjectResolveInventoryService } from "../src/resolve-inventory.js";
import { type LatestBuildDisplay, type ProjectBuildStatusService } from "../src/status.js";

const projectId = randomUUID();
const jobId = randomUUID();
const machineToken = "sttag_" + "A".repeat(43);
const userToken = "private-user-fixture";
const principal = { principalKind: "user" as const, principalId: randomUUID() };

function harness(sharedCatalog = false) {
  const authenticateRequest = vi.fn(async (request: Request) => {
    if (request.headers.get("authorization") !== `Bearer ${userToken}`) {
      throw new ProjectAuthError("authentication_required", 401);
    }
    return principal;
  });
  const submit = vi.fn(async () => ({ jobId, status: "queued" }));
  const get = vi.fn(async () => ({ jobId, status: "queued" }));
  const latestDisplay = vi.fn(async (): Promise<LatestBuildDisplay | null> => null);
  const latestMusicWarnings = vi.fn(async () => null);
  const publishMusicWarnings = vi.fn(async () => undefined);
  const cancel = vi.fn(async () => "cancelled");
  const resume = vi.fn(async () => "queued");
  const pollQueued = vi.fn(async () => [jobId]);
  const claim = vi.fn(async () => ({ jobId, leaseEpoch: 1 }));
  const frozenForAgent = vi.fn(async () => ({ projectId, jobId, documentJson: "{}", settingsJson: "{}" }));
  const deliverFrozenToAgent = vi.fn(async (_credential: AgentCredentialInput, _job: string, _epoch: number,
    enqueue: () => void) => enqueue());
  const frozenPageForAgent = vi.fn(async () => ({ snapshotDigest: sha256("snapshot"), pageInputs: "prepared" }));
  const countdownBytes = vi.fn((_project: string, _descriptor: unknown, ordinal: number) =>
    Buffer.from(ordinal === 0 ? '{"frames":[]}' : "synthetic frame"));
  const appendProgress = vi.fn(async () => "5");
  const inspectEvidence = vi.fn(async () => "6");
  const reportBarResults = vi.fn(async () => undefined);
  const readUpdatePlan = vi.fn(async () => ({ status: "out_of_date", plan: null }));
  const reportUpdatePlan = vi.fn(async () => undefined);
  const reportUpdateApply = vi.fn(async () => undefined);
  const readUpdateReport = vi.fn(async () => ({ status: "update_finished", report: { status: "updated" } }));
  const observeUpdatePlanTarget = vi.fn(async () => undefined);
  const handler = createProjectBuildHttpHandler({
    countdownBytes,
    resolveInventory: {} as ProjectResolveInventoryService,
    identity: { authenticate: async () => ({ issuer: "test", subject: "synthetic" }) },
    authorization: { authenticateRequest, sharedCatalog } as unknown as ProjectAuthorizationService,
    agents: {} as ProjectAgentAuthenticationService,
    submissions: { submit, resume } as unknown as ProjectBuildSubmissionService,
    status: { get, cancel, pollQueued, claim, frozenForAgent, frozenPageForAgent, deliverFrozenToAgent, appendProgress,
      latestDisplay, latestMusicWarnings, publishMusicWarnings,
      inspectEvidence, reportBarResults, readUpdatePlan, reportUpdatePlan, observeUpdatePlanTarget,
      reportUpdateApply, readUpdateReport } as unknown as ProjectBuildStatusService,
  });
  function send(path: string, method = "GET", token = userToken, payload?: unknown,
    version = "1", updatePlan = false, updateApply = false): Promise<Response> {
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    return handler(new Request("http://127.0.0.1:45383" + path, {
      method, headers: { Authorization: `Bearer ${token}`, "X-Agent-Credential-Version": version,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(updatePlan ? { "X-Agent-Update-Plan": "v1" } : {}),
        ...(updateApply ? { "X-Agent-Update-Apply": "v1" } : {}) },
      ...(body ? { body } : {}),
    }));
  }
  return { send, authenticateRequest, submit, resume, get, cancel, pollQueued, claim, frozenForAgent, frozenPageForAgent,
    deliverFrozenToAgent, readUpdatePlan, reportUpdatePlan, observeUpdatePlanTarget, readUpdateReport, reportUpdateApply,
    appendProgress, inspectEvidence, reportBarResults, latestDisplay, latestMusicWarnings, publishMusicWarnings, countdownBytes };
}

describe("#382 private build transport boundary", () => {
  it.each([false, true])("serves countdown bytes pinned to an authorized build lease with an active wall (shared: %s)", async (shared) => {
    const h = harness(shared), assetId = randomUUID();
    const route = `/v1/agent/projects/${projectId}/jobs/${jobId}/leases/2/countdown/`;
    const descriptor = { assetId, projectRelativeLocator: "countdowns/" + assetId, folderName: "frames",
      contentHash: sha256('{"frames":[]}'), frameCount: 1, width: 16, height: 9 };
    const settingsJson = JSON.stringify({ schemaVersion: "authoring-project-settings/v2", projectId,
      id: randomUUID(), version: 1, settingsHash: sha256("settings"), wallOfTextCountdown: descriptor });
    const frozen = (blocks: unknown[]) => ({ projectId, jobId, settingsJson,
      documentJson: JSON.stringify({ activeDraft: { blocks } }) });
    const wall = { type: "visual_only", payload: { pictureKind: "wall_of_text" } };
    const send = (ordinal: number) => h.send(route + ordinal, "GET", machineToken, undefined, "3");

    h.frozenForAgent.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await send(1)).status).toBe(403);
    expect(h.countdownBytes).not.toHaveBeenCalled();
    h.frozenForAgent.mockResolvedValue(frozen([wall]));
    for (const [ordinal, contentType, bytes] of [[0, "application/json", '{"frames":[]}'],
      [1, "image/png", "synthetic frame"]] as const) {
      const response = await send(ordinal);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(contentType);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(bytes));
      expect(h.frozenForAgent).toHaveBeenLastCalledWith(
        { projectId, agentToken: machineToken, credentialVersion: 3 }, jobId, 2,
      );
      expect(h.countdownBytes).toHaveBeenLastCalledWith(projectId, descriptor, ordinal);
      const deliver = agentResponseDelivery(response);
      const enqueue = vi.fn();
      await deliver!(enqueue);
      expect(h.deliverFrozenToAgent).toHaveBeenLastCalledWith(
        { projectId, agentToken: machineToken, credentialVersion: 3 }, jobId, 2, enqueue,
      );
      expect(enqueue).toHaveBeenCalledOnce();
    }
    expect((await send(2)).status).toBe(404);
    h.frozenForAgent.mockResolvedValue(frozen([]));
    expect((await send(1)).status).toBe(404);
    expect(h.countdownBytes).toHaveBeenCalledTimes(2);
  });

  it("routes update plan reads from the app and accepts observations and results from the leased agent", async () => {
    const h = harness();
    const route = `/v1/projects/${projectId}/builds/${jobId}/update-plan`;
    expect((await h.send(route, "GET", machineToken)).status).toBe(401);
    const response = await h.send(route);
    expect(await response.json()).toEqual({ status: "out_of_date", plan: null });
    expect(h.readUpdatePlan).toHaveBeenCalledWith(projectId, principal, jobId);
    const root = `/v1/agent/projects/${projectId}`;
    const observation = { documentId: randomUUID(), baseline: null, timelineDigest: null };
    expect((await h.send(root + "/queue", "POST", machineToken, observation, "1", true)).status).toBe(200);
    const credential = { projectId, agentToken: machineToken, credentialVersion: 1, supportsUpdatePlan: true };
    expect(h.observeUpdatePlanTarget).toHaveBeenCalledWith(credential, observation);
    const report = { baseline: null, timelineDigest: null, refusal: "no_earlier_build", rows: [] };
    expect((await h.send(root + `/jobs/${jobId}/leases/2/update-plan`, "POST", machineToken, report, "1", true)).status)
      .toBe(200);
    expect(h.reportUpdatePlan).toHaveBeenCalledWith(credential, jobId, 2, report);
  });

  it("routes apply reports through the authenticated app and agent endpoints", async () => {
    const h = harness();
    const route = `/v1/projects/${projectId}/builds/${jobId}/update-report`;
    expect((await h.send(route, "GET", machineToken)).status).toBe(401);
    expect(await (await h.send(route)).json()).toEqual({ status: "update_finished", report: { status: "updated" } });
    expect(h.readUpdateReport).toHaveBeenCalledWith(projectId, principal, jobId);
    const report = { status: "updated" };
    const result = await h.send(`/v1/agent/projects/${projectId}/jobs/${jobId}/leases/2/update-report`,
      "POST", machineToken, report, "1", false, true);
    expect(result.status).toBe(200);
    expect(h.reportUpdateApply).toHaveBeenCalledWith(
      { projectId, agentToken: machineToken, credentialVersion: 1, supportsUpdateApply: true }, jobId, 2, report,
    );
  });

  it("scopes each frozen Page transfer to a lease and caps its size", async () => {
    const h = harness(), payloadId = randomUUID();
    const route = `/v1/agent/projects/${projectId}/jobs/${jobId}/leases/2/page-inputs/${payloadId}`;
    const response = await h.send(route, "GET", machineToken);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(h.frozenPageForAgent).toHaveBeenCalledWith(
      { projectId, agentToken: machineToken, credentialVersion: 1 }, jobId, 2, payloadId, expect.any(AbortSignal));
    expect(h.frozenForAgent).not.toHaveBeenCalled();
    h.frozenPageForAgent.mockResolvedValueOnce({ snapshotDigest: sha256("snapshot"), pageInputs: "x".repeat(5 * 1024 * 1024) });
    expect((await h.send(route, "GET", machineToken)).status).toBe(413);
    expect((await h.send(route, "POST", machineToken)).status).toBe(404);
  });

  it("authenticates producer/editor user before accepting JSON, with no anonymous alternate path", async () => {
    const h = harness();
    const route = `/v1/projects/${projectId}/builds`;
    const denied = await h.send(route, "POST", "wrong", { hello: "bad" });
    expect(denied.status).toBe(401);
    expect(h.submit).not.toHaveBeenCalled();
    const ok = await h.send(route, "POST", userToken, { intent: "snapshot" });
    expect(ok.status).toBe(202);
    expect(h.submit).toHaveBeenCalledWith(projectId, principal, { intent: "snapshot" });
    const bad = await h.send(route, "POST", userToken, [1, 2, 3]);
    // Parsed input is validated by ProjectBuildSubmissionService, not an unsafe handler shortcut.
    expect(bad.status).toBe(202);
    expect(h.authenticateRequest).toHaveBeenCalledTimes(3);
  });

  it("isolates user read/cancel from agent endpoints and rejects URL queries", async () => {
    const h = harness();
    expect((await h.send(`/v1/projects/${projectId}/builds/${jobId}`)).status).toBe(200);
    expect(h.get).toHaveBeenCalledWith(projectId, principal, jobId);
    expect((await h.send(`/v1/projects/${projectId}/builds/${jobId}/cancel`, "POST")).status).toBe(200);
    expect(h.cancel).toHaveBeenCalledWith(projectId, principal, jobId);
    expect((await h.send(`/v1/projects/${projectId}/builds/${jobId}?spoof=1`)).status).toBe(400);
    expect((await h.send(`/v1/projects/${projectId}/builds/${jobId}`, "GET", machineToken)).status).toBe(401);
  });

  it("retries a build only through an exact, authenticated, bodyless POST", async () => {
    const h = harness();
    const route = `/v1/projects/${projectId}/builds/${jobId}/resume`;
    expect((await h.send(route, "POST", machineToken)).status).toBe(401);
    expect((await h.send(route, "POST", "wrong")).status).toBe(401);
    expect((await h.send(route)).status).toBe(404);
    expect((await h.send(route, "POST", userToken, { force: true })).status).toBe(404);
    expect((await h.send(route + "?force=1", "POST")).status).toBe(400);
    expect(h.resume).not.toHaveBeenCalled();
    const response = await h.send(route, "POST");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "queued" });
    expect(h.resume).toHaveBeenCalledWith(projectId, principal, jobId);
    h.resume.mockRejectedValueOnce(new BuildServiceError("submitter_access_changed", 409));
    const refusal = await h.send(route, "POST");
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toEqual({ error: "submitter_access_changed" });
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it("routes only exact authorized GET to the passive display projection", async () => {
    const h = harness();
    const route = `/v1/projects/${projectId}/builds/latest-display`;
    expect((await h.send(route, "GET", "wrong")).status).toBe(401);
    expect((await h.send(route, "GET", machineToken)).status).toBe(401);
    expect(h.latestDisplay).not.toHaveBeenCalled();
    const response = await h.send(route);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ build: null });
    expect(h.latestDisplay).toHaveBeenCalledWith(projectId, principal);
    const ready: LatestBuildDisplay = { projectId, jobId, targetId: randomUUID(), revision: 1,
      documentDigest: "sha256:" + "a".repeat(64), mode: "free", status: "verified_package",
      stageKey: null, leaseEpoch: 1, buildElapsedMs: 8_123 };
    h.latestDisplay.mockResolvedValueOnce(ready);
    expect(await (await h.send(route)).json()).toEqual({ build: ready });
    h.latestDisplay.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    expect((await h.send(route)).status).toBe(403);
    expect((await h.send(route + "?jobId=" + jobId)).status).toBe(400);
    expect((await h.send(route, "POST", userToken, {})).status).toBe(404);
    expect((await h.send(route, "DELETE")).status).toBe(404);
    expect(h.latestDisplay).toHaveBeenCalledTimes(3);
    expect(h.get).not.toHaveBeenCalled();
    expect(h.submit).not.toHaveBeenCalled();
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it("authorizes the latest music-warning projection through the project user boundary", async () => {
    const h = harness();
    const route = `/v1/projects/${projectId}/music-warnings`;
    const report = { buildId: jobId, documentId: randomUUID(), documentRevision: 4,
      projectId, musicWarnings: [{ code: "MUSIC_SOURCE_SHORTER", message: "bed.wav ended early" }] };
    expect((await h.send(route, "GET", "wrong")).status).toBe(401);
    expect(h.latestMusicWarnings).not.toHaveBeenCalled();
    expect((await h.send(route, "GET", userToken)).status).toBe(200);
    expect(h.latestMusicWarnings).toHaveBeenCalledWith(projectId, principal);
    expect((await h.send(route, "POST", userToken, report)).status).toBe(201);
    expect(h.publishMusicWarnings).toHaveBeenCalledWith(projectId, principal, report);
    expect((await h.send(route + "?other=1", "GET", userToken)).status).toBe(400);
  });

  it("passes the exact scoped token and epoch only to independently authenticating agent methods", async () => {
    const h = harness();
    const root = `/v1/agent/projects/${projectId}`;
    expect((await h.send(root + "/queue", "GET", machineToken)).status).toBe(200);
    expect(h.pollQueued).toHaveBeenCalledWith({ projectId, agentToken: machineToken, credentialVersion: 1 });
    expect((await h.send(root + `/jobs/${jobId}/claim`, "POST", machineToken)).status).toBe(200);
    expect(h.claim).toHaveBeenCalledWith({ projectId, agentToken: machineToken, credentialVersion: 1 }, jobId);
    expect((await h.send(root + `/jobs/${jobId}/leases/1/frozen`, "GET", machineToken)).status).toBe(200);
    expect(h.frozenForAgent).toHaveBeenCalledWith({ projectId, agentToken: machineToken, credentialVersion: 1 }, jobId, 1);
    const progress = { status: "waiting_reconcile", stageKey: "compiling", receiptDigest: null, reasonCode: "uncertain" };
    expect((await h.send(root + `/jobs/${jobId}/leases/1/progress`, "POST", machineToken, progress)).status).toBe(202);
    expect(h.appendProgress).toHaveBeenCalledWith({ projectId, agentToken: machineToken, credentialVersion: 1 },
      jobId, { leaseEpoch: 1, ...progress });
    const partial = { ...progress, reasonCode: "stopped_partway",
      partialProjectName: `VERA Delivery ${jobId} 123456abcdef` };
    expect((await h.send(root + `/jobs/${jobId}/leases/1/progress`, "POST", machineToken, partial)).status).toBe(202);
    expect(h.appendProgress).toHaveBeenLastCalledWith({ projectId, agentToken: machineToken, credentialVersion: 1 },
      jobId, { leaseEpoch: 1, ...partial });
    expect((await h.send(root + `/jobs/${jobId}/leases/0/frozen`, "GET", machineToken)).status).toBe(404);
    const inspectRoute = root + `/jobs/${jobId}/leases/1/inspect`;
    const inspectBody = { stageKey: "verifying_timeline", receiptDigest: "sha256:" + "a".repeat(64) };
    expect((await h.send(inspectRoute, "POST", machineToken, inspectBody)).status).toBe(202);
    expect(h.inspectEvidence).toHaveBeenCalledWith(
      { projectId, agentToken: machineToken, credentialVersion: 1 }, jobId, 1,
      inspectBody.stageKey, inspectBody.receiptDigest,
    );
    expect((await h.send(inspectRoute, "POST", machineToken)).status).toBe(400);
    expect((await h.send(inspectRoute, "POST", machineToken,
      { ...inspectBody, kind: "native_readback" })).status).toBe(400);
    expect((await h.send(inspectRoute, "POST", machineToken,
      { ...inspectBody, verified: true })).status).toBe(400);
    expect((await h.send(inspectRoute, "POST", machineToken,
      { ...inspectBody, receiptDigest: null })).status).toBe(400);
    expect((await h.send(inspectRoute, "POST", machineToken, inspectBody, "0")).status).toBe(202);
    expect((await h.send(inspectRoute, "GET", machineToken)).status).toBe(404);
    h.inspectEvidence.mockRejectedValueOnce(new BuildServiceError("invalid_transition", 409));
    expect((await h.send(inspectRoute, "POST", userToken, inspectBody)).status).toBe(409);
    expect(h.inspectEvidence).toHaveBeenCalledTimes(3);
    expect(h.authenticateRequest).not.toHaveBeenCalled();
  });

  it("routes bar projections through the scoped lease service", async () => {
    const h = harness();
    const route = `/v1/agent/projects/${projectId}/jobs/${jobId}/leases/1/bar-results`;
    const report = { changed: [{ eventId: randomUUID(), sourceId: randomUUID(), zoom: 1.2 }], skipped: [] };
    expect(await (await h.send(route, "POST", machineToken, report)).json()).toEqual({ recorded: true });
    expect(h.reportBarResults).toHaveBeenCalledWith(
      { projectId, agentToken: machineToken, credentialVersion: 1 }, jobId, 1, report);
    expect((await h.send(route, "GET", machineToken)).status).toBe(404);
    h.reportBarResults.mockRejectedValueOnce(new BuildServiceError("idempotency_conflict", 409));
    expect((await h.send(route, "POST", machineToken, report)).status).toBe(409);
    expect(h.authenticateRequest).not.toHaveBeenCalled();
  });

  it("does not echo SQL/tokens, and requires strict progress body", async () => {
    const h = harness();
    const route = `/v1/agent/projects/${projectId}/jobs/${jobId}/leases/1/progress`;
    const secret = "private-do-not-leak";
    h.appendProgress.mockRejectedValueOnce(new Error(secret));
    const body = { status: "running", stageKey: "compiling", receiptDigest: null, reasonCode: null };
    const failure = await h.send(route, "POST", machineToken, body);
    expect(failure.status).toBe(503);
    expect(await failure.text()).not.toContain(secret);
    expect((await h.send(route, "POST", machineToken, { ...body, arbitrary: "role" })).status).toBe(400);
    expect((await h.send(route, "POST", machineToken, { ...body, status: "verified_native" })).status).toBe(400);
    h.appendProgress.mockRejectedValueOnce(new BuildServiceError("invalid_build_request", 400));
    expect((await h.send(route, "POST", machineToken, body)).status).toBe(400);
  });
});
