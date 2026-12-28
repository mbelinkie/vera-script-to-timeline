import { randomUUID } from "node:crypto";

import type { SqlClient, SqlPool } from "@vera/project-authorization";
import {
  AGENT_PROTOCOL_VERSION, applyProjectBuildsMigration, createProjectBuildHttpHandler,
  ProjectAgentAuthenticationService, ProjectAgentPairingService, ProjectBuildStatusService,
  ProjectBuildSubmissionService, ProjectResolveInventoryService,
} from "@vera/project-builds";
import { expect, it, onTestFinished, vi } from "vitest";

import { allRows } from "../../project-builds/test/all-rows.js";
import { harness, initialProject, settingsFor } from "../../project-documents/test/helpers.js";
import { listenQaHttp } from "../src/http.js";
import { unusedLoopbackPort } from "./loopback-port.js";

vi.setConfig({ testTimeout: 120_000 });

async function fixture(buildClass: "preview" | "release" = "preview") {
  const { db, auth, service: documents, owner, editor } = await harness();
  onTestFinished(() => db.close());
  await applyProjectBuildsMigration(db);
  const project = initialProject();
  const { projectId } = project;
  const saved = await documents.createProject(owner, { ...project, settings: settingsFor(projectId) });
  await auth.changeMembership(projectId, owner, editor.principalId, "editor");
  const clock: { ms: number; onDispatchLocked?: () => void } = { ms: Date.parse("2026-11-08T16:00:00Z") };
  const now = () => new Date(clock.ms);
  const client: SqlClient = {
    async query<R>(sql: string, params?: readonly unknown[]) {
      const result = await db.query<R>(sql, params && [...params]);
      if (sql.includes("FROM stt_build_dispatches") && sql.endsWith("FOR UPDATE")) clock.onDispatchLocked?.();
      return result;
    },
  };
  const pool: SqlPool = { connect: () => Promise.resolve(client) };
  const agents = new ProjectAgentAuthenticationService(pool, auth, now);
  const submissions = new ProjectBuildSubmissionService(pool, auth, () => Promise.resolve(), undefined, now);
  const status = new ProjectBuildStatusService(pool, auth, agents, undefined, now, undefined,
    () => Promise.resolve({ projectRoot: "/synthetic-project", handoff: { synthetic: true } }));
  const pairing = new ProjectAgentPairingService(pool, auth, now);
  const offer = await pairing.createOffer(projectId, owner, {
    agentLabel: "Synthetic Mac", protocolVersion: AGENT_PROTOCOL_VERSION,
  });
  const agent = await pairing.consumeOffer({ projectId, offerToken: offer.offerToken,
    protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["free_package_v1"] });
  const checkpointId = randomUUID();
  if (buildClass === "release") {
    await documents.createCheckpoint(projectId, owner, { checkpointId, clientMutationId: randomUUID(),
      sourceRevision: saved.documentRevision, name: "Approved snapshot" });
    await documents.approveCheckpoint(projectId, owner, checkpointId, { clientMutationId: randomUUID() });
  }
  const build = await submissions.submit(projectId, buildClass === "release" ? owner : editor, {
    buildClass, ...(buildClass === "release" && { checkpointId }), mode: "free",
    expectedRevision: saved.documentRevision, expectedDigest: saved.documentDigest,
    idempotencyKey: randomUUID(), selectedSources: [], render: false, delivery: false,
  });
  const lease = await status.claim(agent, build.jobId);
  const api = createProjectBuildHttpHandler({ authorization: auth, agents, submissions, status,
    identity: { authenticate: () => Promise.reject(new Error("agent requests have no suite identity")) },
    resolveInventory: new ProjectResolveInventoryService(auth, agents) });
  async function read(afterPrepared: () => Promise<void>, resource = "frozen") {
    const port = await unusedLoopbackPort();
    const server = await listenQaHttp("127.0.0.1", port, async request => {
      const prepared = await api(request);
      expect(prepared.status).toBe(200);
      await afterPrepared();
      return prepared;
    });
    onTestFinished(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    return fetch(`http://127.0.0.1:${port}/v1/agent/projects/${projectId}/jobs/${build.jobId}/leases/${lease.leaseEpoch}/${resource}`, {
      headers: { authorization: `Bearer ${agent.agentToken}`, "x-agent-credential-version": String(agent.credentialVersion) },
    });
  }
  const save = () => documents.putDocument(projectId, editor, { expectedRevision: saved.documentRevision,
    clientMutationId: randomUUID(), document: { ...project.document, title: "Later saved revision" } });
  const replaceMembership = async () => {
    await auth.changeMembership(projectId, owner, editor.principalId, null);
    await auth.changeMembership(projectId, owner, editor.principalId, "editor");
  };
  return { db, read, save, replaceMembership, clock, lease, build, saved, checkpointId };
}

it("withholds a prepared Preview when a colleague saves a newer revision before send", async () => {
  const h = await fixture();
  let afterSave: Awaited<ReturnType<typeof allRows>> | undefined;
  const response = await h.read(async () => {
    await h.save();
    afterSave = await allRows(h.db);
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "stale_snapshot" });
  expect(await allRows(h.db)).toEqual(afterSave);
});

it("still sends a Release of its approved checkpoint when the saved head advances before send", async () => {
  const h = await fixture("release");
  const response = await h.read(async () => { await h.save(); });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ jobId: h.build.jobId, snapshotDigest: h.build.snapshotDigest,
    documentDigest: h.saved.documentDigest, source: { kind: "approved_checkpoint", checkpointId: h.checkpointId } });
});

it("withholds a prepared response when the lease expires during the send transaction", async () => {
  const h = await fixture();
  const beforeSend = await allRows(h.db);
  const response = await h.read(() => {
    h.clock.ms = Date.parse(h.lease.leaseExpiresAt) - 2;
    h.clock.onDispatchLocked = () => { h.clock.ms += 5; };
    return Promise.resolve();
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "lease_conflict" });
  expect(await allRows(h.db)).toEqual(beforeSend);
});

it.each(["frozen", "page-inputs"])(
  "withholds prepared %s after the submitter is removed and re-invited in development QA", async resource => {
    const h = await fixture();
    let afterMembershipChange: Awaited<ReturnType<typeof allRows>> | undefined;
    const response = await h.read(async () => {
      await h.replaceMembership();
      afterMembershipChange = await allRows(h.db);
    }, resource === "frozen" ? resource : `page-inputs/${randomUUID()}`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "submitter_access_changed" });
    expect(await allRows(h.db)).toEqual(afterMembershipChange);
  });
