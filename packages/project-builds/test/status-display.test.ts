import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { applyProjectAuthorizationMigration, ProjectAuthorizationService, type SqlPool } from "@vera/project-authorization";
import {
  applyProjectCommentsMigration, applyProjectDocumentsMigration, applyProjectHistoryMigration, applyProjectIdeasMigration,
  ProjectDocumentService, sha256,
} from "@vera/project-documents";
import { expect, it } from "vitest";
import { ProjectAgentAuthenticationService } from "../src/agent-auth.js";
import { applyProjectBuildsMigration } from "../src/migration.js";
import { AGENT_PROTOCOL_VERSION, ProjectAgentPairingService } from "../src/pairing.js";
import { appendEvent, ProjectBuildSubmissionService } from "../src/submission.js";
import { ProjectBuildStatusService } from "../src/status.js";

it("observes only the newest project's current lease and authoritative result, without mutating build state", async () => {
  const db = new PGlite();
  try {
    await db.waitReady;
    await applyProjectAuthorizationMigration(db);
    await applyProjectDocumentsMigration(db);
    await applyProjectCommentsMigration(db);
    await applyProjectHistoryMigration(db);
    await applyProjectIdeasMigration(db);
    await applyProjectBuildsMigration(db);
    const pool: SqlPool = { connect: () => Promise.resolve(db) };
    const auth = new ProjectAuthorizationService(pool);
    const documents = new ProjectDocumentService(pool, auth);
    const owner = await auth.resolveActor({ issuer: "fixture", subject: randomUUID() });
    const viewer = await auth.resolveActor({ issuer: "fixture", subject: randomUUID() });
    const projectId = randomUUID();
    const otherProject = randomUUID();
    const create = (id: string) => documents.createProject(owner, {
      clientRequestId: randomUUID(), projectId: id, title: "Synthetic",
      document: { schemaVersion: "script-document/v2", id: randomUUID(), projectId: id,
        title: "Synthetic private script", activeDraft: { blocks: [], supportingItems: [] },
        ideaOutline: [], extras: [], liveHeadSequence: 1, liveStateVector: "", liveContentHash: sha256("head") },
      settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId: id,
        version: 1, settingsHash: sha256("settings") },
    });
    const created = await create(projectId);
    const other = await create(otherProject);
    await auth.changeMembership(projectId, owner, viewer.principalId, "viewer");
    let clock = Date.parse("2026-11-08T16:00:00Z");
    const now = () => new Date(clock);
    const submissions = new ProjectBuildSubmissionService(pool, auth, () => Promise.resolve(), undefined, now);
    const pairing = new ProjectAgentPairingService(pool, auth, now);
    const agents = new ProjectAgentAuthenticationService(pool, auth, now);
    const status = new ProjectBuildStatusService(pool, auth, agents, undefined, now, {
      inspect: (_db, _project, _job, stageKey, receiptDigest) => Promise.resolve({
        kind: stageKey === "verifying_timeline" ? "native_readback" : "verified_package", stageKey, receiptDigest,
        outputDigest: sha256("output"), verificationDigest: sha256("proof"),
      }),
    });
    const submit = (id: string, head: typeof created, mode: "free" | "studio" = "free") => submissions.submit(id, owner, {
      buildClass: "preview", mode, expectedRevision: head.documentRevision,
      expectedDigest: head.documentDigest, idempotencyKey: randomUUID(), selectedSources: [],
      render: false, delivery: false,
    });
    expect(await status.latestDisplay(projectId, viewer)).toBeNull();
    await expect(status.latestDisplay(otherProject, viewer)).rejects.toMatchObject({ status: 403 });
    const old = await submit(projectId, created);
    clock += 1;
    const submittedAt = clock;
    const job = await submit(projectId, created);
    clock += 1;
    const foreign = await submit(otherProject, other);
    expect(await status.latestDisplay(otherProject, owner)).toMatchObject({ jobId: foreign.jobId });
    const initial = await status.latestDisplay(projectId, viewer);
    expect(initial).toEqual({ projectId, jobId: job.jobId, targetId: null,
      revision: created.documentRevision, documentDigest: created.documentDigest,
      mode: "free", status: "queued", stageKey: null, leaseEpoch: 0, buildElapsedMs: null });

    const offer = await pairing.createOffer(projectId, owner,
      { agentLabel: "fixture", protocolVersion: AGENT_PROTOCOL_VERSION });
    const connected = await pairing.consumeOffer({ projectId, offerToken: offer.offerToken,
      protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["free_package_v1", "studio_readback_v1"] });
    const agent = { projectId, agentToken: connected.agentToken, credentialVersion: connected.credentialVersion };
    await status.claim(agent, old.jobId);
    await status.appendProgress(agent, old.jobId, { leaseEpoch: 1, status: "running",
      stageKey: "resolving_media", receiptDigest: null, reasonCode: null });
    await status.claim(agent, job.jobId);
    expect(await status.latestDisplay(projectId, viewer)).toMatchObject({ status: "leased", stageKey: null, leaseEpoch: 1, buildElapsedMs: null });
    const receipt = sha256("package");
    await status.appendProgress(agent, job.jobId, { leaseEpoch: 1, status: "running",
      stageKey: "verifying_import_package", receiptDigest: receipt, reasonCode: null });
    // Later persisted event from a prior epoch must not replace current stage.
    await appendEvent(db, projectId, job.jobId, "running", 0, now().toISOString(), null,
      connected.agentId, "compiling", null);
    expect(await status.latestDisplay(projectId, viewer)).toMatchObject({
      jobId: job.jobId, status: "running", stageKey: "verifying_import_package", targetId: null, buildElapsedMs: null,
    });
    // Even a matching persisted proof does not expose duration until dispatch is ready.
    await appendEvent(db, projectId, job.jobId, "verified_package", 1, now().toISOString(), null,
      connected.agentId, "verifying_import_package", receipt, "verified_package");
    expect((await status.latestDisplay(projectId, viewer))?.buildElapsedMs).toBeNull();
    // A real independent proof, not a progress claim, promotes Free to ready.
    clock = submittedAt + 8_123;
    await status.inspectEvidence(agent, job.jobId, 1, "verifying_import_package", receipt);
    clock += 1000;
    // Synthetic later events must not replace the selected terminal proof.
    await appendEvent(db, projectId, job.jobId, "verified_package", 0, now().toISOString(), null,
      connected.agentId, "verifying_import_package", receipt, "verified_package");
    await appendEvent(db, projectId, old.jobId, "verified_package", 1, now().toISOString(), null,
      connected.agentId, "verifying_import_package", receipt, "verified_package");
    await appendEvent(db, otherProject, foreign.jobId, "verified_package", 1, now().toISOString(), null,
      null, "verifying_import_package", receipt, "verified_package");
    await appendEvent(db, projectId, job.jobId, "verified_package", 1, now().toISOString(), null,
      connected.agentId, "verifying_import_package", receipt, "untrusted_report");
    await appendEvent(db, projectId, job.jobId, "running", 1, now().toISOString(), null,
      connected.agentId, "verifying_import_package", receipt, "verified_package");
    await appendEvent(db, projectId, job.jobId, "verified_native", 1, now().toISOString(), null,
      connected.agentId, "verifying_timeline", receipt, "native_readback");
    expect(await status.latestDisplay(projectId, viewer)).toMatchObject({
      jobId: job.jobId, status: "verified_package", targetId: job.targetId, stageKey: null, buildElapsedMs: 8_123,
    });

    clock += 1000;
    expect((await status.latestDisplay(projectId, viewer))?.buildElapsedMs).toBe(8_123);
    // Exercise missing and reversed timestamps using only the disposable database.
    await db.query("UPDATE stt_build_dispatches SET lease_epoch=2 WHERE project_id=$1 AND job_id=$2",
      [projectId, job.jobId]);
    expect((await status.latestDisplay(projectId, viewer))?.buildElapsedMs).toBeNull();
    await appendEvent(db, projectId, job.jobId, "verified_package", 2,
      new Date(submittedAt - 1).toISOString(), null, connected.agentId,
      "verifying_import_package", receipt, "verified_package");
    expect((await status.latestDisplay(projectId, viewer))?.buildElapsedMs).toBeNull();

    clock += 1;
    const expiring = await submit(projectId, created);
    await status.claim(agent, expiring.jobId);
    await status.appendProgress(agent, expiring.jobId, { leaseEpoch: 1, status: "running",
      stageKey: "compiling", receiptDigest: null, reasonCode: null });
    const snapshot = () => Promise.all([
      db.query("SELECT * FROM stt_build_dispatches ORDER BY job_id"),
      db.query("SELECT * FROM stt_build_events ORDER BY id"),
      db.query("SELECT * FROM stt_build_evidence ORDER BY id"),
      db.query("SELECT * FROM stt_build_submissions ORDER BY id"),
    ]).then(results => results.map(r => r.rows));
    const before = await snapshot();
    clock += 60_000;
    for (let i = 0; i < 2; i++) {
      expect(await status.latestDisplay(projectId, viewer)).toMatchObject({
        jobId: expiring.jobId, status: "waiting_reconcile", stageKey: null, targetId: null, leaseEpoch: 1, buildElapsedMs: null,
      });
    }
    expect(await snapshot()).toEqual(before);
    await auth.changeMembership(projectId, owner, viewer.principalId, null);
    await expect(status.latestDisplay(projectId, viewer)).rejects.toMatchObject({ status: 403 });
    expect(await snapshot()).toEqual(before);
    await expect(status.latestDisplay("invalid", owner)).rejects.toMatchObject({ status: 400 });

    clock += 1;
    const studioSubmitted = clock;
    const studio = await submit(projectId, created, "studio");
    await status.claim(agent, studio.jobId);
    await status.appendProgress(agent, studio.jobId, { leaseEpoch: 1, status: "running",
      stageKey: "verifying_import_package", receiptDigest: receipt, reasonCode: null });
    clock += 2_000;
    await status.inspectEvidence(agent, studio.jobId, 1, "verifying_import_package", receipt);
    expect(await status.latestDisplay(projectId, owner)).toMatchObject({
      jobId: studio.jobId, mode: "studio", status: "running", targetId: null,
      stageKey: "verifying_import_package", buildElapsedMs: null,
    });
    const nativeReceipt = sha256("native");
    await status.appendProgress(agent, studio.jobId, { leaseEpoch: 1, status: "running",
      stageKey: "verifying_timeline", receiptDigest: nativeReceipt, reasonCode: null });
    clock = studioSubmitted + 12_345;
    await status.inspectEvidence(agent, studio.jobId, 1, "verifying_timeline", nativeReceipt);
    expect(await status.latestDisplay(projectId, owner)).toMatchObject({
      jobId: studio.jobId, mode: "studio", status: "verified_native", targetId: studio.targetId,
      stageKey: null, buildElapsedMs: 12_345,
    });

    // Equal submission timestamps must not make the latest job nondeterministic.
    clock += 1;
    const tieA = await submit(projectId, created);
    const tieB = await submit(projectId, created);
    expect(await status.latestDisplay(projectId, owner)).toMatchObject({
      jobId: [tieA.jobId, tieB.jobId].sort()[1], status: "queued", targetId: null,
    });
  } finally { await db.close(); }
}, 120_000);
