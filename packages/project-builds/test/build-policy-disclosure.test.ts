import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { applyProjectAuthorizationMigration, ProjectAuthorizationService, type SqlPool } from "@vera/project-authorization";
import {
  applyProjectCommentsMigration, applyProjectDocumentsMigration, applyProjectHistoryMigration,
  applyProjectIdeasMigration, fingerprint, ProjectDocumentService, sha256,
} from "@vera/project-documents";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectAgentAuthenticationService } from "../src/agent-auth.js";
import { applyProjectBuildsMigration } from "../src/migration.js";
import { AGENT_PROTOCOL_VERSION, ProjectAgentPairingService } from "../src/pairing.js";
import { ProjectBuildSubmissionService, type AcceptedSourceAuthority } from "../src/submission.js";
import { ProjectBuildStatusService } from "../src/status.js";

// Same disposable database and synthetic source authority as the submission/status fixtures.
const databases: PGlite[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});
vi.setConfig({ testTimeout: 120_000 });

async function fixture() {
  const db = new PGlite();
  databases.push(db);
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
  const actor = () => auth.resolveActor({ issuer: "fixture", subject: randomUUID() });
  const producer = await actor(), editor = await actor(), viewer = await actor();
  const projectId = randomUUID();
  const document = { schemaVersion: "script-document/v2" as const, id: randomUUID(), projectId,
    title: "Synthetic original", activeDraft: { blocks: [], supportingItems: [] },
    ideaOutline: [], extras: [], liveHeadSequence: 1, liveStateVector: "", liveContentHash: sha256("head") };
  const created = await documents.createProject(producer, { clientRequestId: randomUUID(), projectId,
    title: "Synthetic", document, settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(),
      projectId, version: 1, settingsHash: sha256("settings") } });
  await auth.changeMembership(projectId, producer, editor.principalId, "editor");
  await auth.changeMembership(projectId, producer, viewer.principalId, "viewer");
  const pin = { sourceId: randomUUID(), revision: "v1", sha256: sha256("generated source") };
  const accepted: typeof pin[] = [];
  const sources: AcceptedSourceAuthority = { verifySelected: (_db, project, pins) => Promise.resolve(
    project === projectId ? pins.flatMap(p => accepted.filter(a => a.sourceId === p.sourceId && a.revision === p.revision)) : null) };
  const now = () => new Date("2026-11-08T16:00:00Z");
  const submissions = new ProjectBuildSubmissionService(pool, auth, () => Promise.resolve(), sources, now);
  const pairing = new ProjectAgentPairingService(pool, auth, now);
  const agents = new ProjectAgentAuthenticationService(pool, auth, now);
  const inspect = vi.fn((_db: unknown, _project: string, _job: string, stageKey: string, receiptDigest: string) =>
    Promise.resolve({ kind: "verified_package" as const, stageKey, receiptDigest,
      outputDigest: sha256("generated package"), verificationDigest: sha256("fixture proof") }));
  const status = () => new ProjectBuildStatusService(pool, auth, agents, sources, now, { inspect });
  async function pair() {
    const offer = await pairing.createOffer(projectId, producer, { agentLabel: "fixture", protocolVersion: AGENT_PROTOCOL_VERSION });
    const connected = await pairing.consumeOffer({ projectId, offerToken: offer.offerToken,
      protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["free_package_v1"] });
    return { projectId, agentToken: connected.agentToken, credentialVersion: connected.credentialVersion };
  }
  const preview = (selectedSources: typeof pin[] = []) => ({ buildClass: "preview" as const, mode: "free" as const,
    expectedRevision: created.documentRevision, expectedDigest: created.documentDigest,
    idempotencyKey: randomUUID(), selectedSources, render: false, delivery: false });
  const checkpoint = (sourceRevision: number) => documents.createCheckpoint(projectId, producer, {
    checkpointId: randomUUID(), clientMutationId: randomUUID(), sourceRevision, name: `Checkpoint ${sourceRevision}` });
  const approve = (checkpointId: string) => documents.approveCheckpoint(projectId, producer, checkpointId, { clientMutationId: randomUUID() });
  const edit = () => documents.putDocument(projectId, editor, { expectedRevision: created.documentRevision,
    clientMutationId: randomUUID(), document: { ...document, title: "Synthetic later head" } });
  return { db, auth, producer, editor, viewer, projectId, document, created, pin, accepted, submissions,
    status, pair, inspect, preview, checkpoint, approve, edit };
}

it("discloses the original Preview source after a saved edit, including a stale retry reason", async () => {
  const h = await fixture();
  const input = h.preview([h.pin]);
  const built = await h.submissions.submit(h.projectId, h.editor, input);
  const source = { kind: "saved_head", documentId: h.document.id, revision: input.expectedRevision,
    digest: input.expectedDigest, checkpointId: null };
  const identity = { jobId: built.jobId, targetId: built.targetId, buildClass: "preview", source,
    revision: input.expectedRevision, documentDigest: input.expectedDigest, snapshotDigest: built.snapshotDigest,
    selectedSources: [h.pin] };
  expect(await h.status().get(h.projectId, h.viewer, built.jobId)).toMatchObject({ ...identity,
    status: "blocked", reasonCode: "source_unverified" });
  const changed = await h.edit();
  expect(changed.revision).not.toBe(input.expectedRevision);
  h.accepted.push(h.pin);
  expect(await h.submissions.resume(h.projectId, h.editor, built.jobId)).toBe("stale_snapshot");
  const result = await h.status().get(h.projectId, h.viewer, built.jobId);
  expect(result).toMatchObject({ ...identity, status: "stale_snapshot", reasonCode: "stale_snapshot", leaseEpoch: 0,
    events: [{ status: "blocked", reasonCode: "source_unverified" }, { status: "stale_snapshot", reasonCode: "stale_snapshot" }], evidence: [] });
  expect(await h.submissions.submit(h.projectId, h.editor, input)).toMatchObject({ jobId: built.jobId,
    snapshotDigest: built.snapshotDigest, duplicateDelivery: true, status: "stale_snapshot" });
  expect(await h.status().get(h.projectId, h.viewer, built.jobId)).toEqual(result);
  expect(await h.status().latestDisplay(h.projectId, h.viewer)).toMatchObject({ jobId: built.jobId,
    revision: input.expectedRevision, documentDigest: input.expectedDigest, status: "stale_snapshot", targetId: null });
});

it("retains the approved Release identity across later edits, a later approval and a successful retry", async () => {
  const h = await fixture();
  const original = await h.checkpoint(h.created.documentRevision);
  await h.approve(original.checkpointId);
  const input = { ...h.preview([h.pin]), buildClass: "release", checkpointId: original.checkpointId,
    expectedRevision: original.sourceRevision, expectedDigest: original.sourceDigest };
  const built = await h.submissions.submit(h.projectId, h.producer, input);
  const source = { kind: "approved_checkpoint", documentId: h.document.id, revision: original.sourceRevision,
    digest: original.sourceDigest, checkpointId: original.checkpointId };
  const identity = { jobId: built.jobId, targetId: built.targetId, buildClass: "release", source,
    snapshotDigest: built.snapshotDigest, selectedSources: [h.pin] };
  const blocked = await h.status().get(h.projectId, h.viewer, built.jobId);
  expect(blocked).toMatchObject({ ...identity, status: "blocked", reasonCode: "source_unverified" });
  const changed = await h.edit();
  const later = await h.checkpoint(changed.revision);
  await h.approve(later.checkpointId);
  expect(later.sourceDigest).not.toBe(original.sourceDigest);
  h.accepted.push(h.pin);
  await expect(h.submissions.resume(h.projectId, h.viewer, built.jobId)).rejects.toMatchObject({ status: 403 });
  expect(await h.status().get(h.projectId, h.viewer, built.jobId)).toEqual(blocked);
  expect(await h.submissions.resume(h.projectId, h.producer, built.jobId)).toBe("queued");
  const agent = await h.pair();
  const lease = await h.status().claim(agent, built.jobId);
  const manifest = await h.status().frozenForAgent(agent, built.jobId, lease.leaseEpoch);
  expect(manifest).toMatchObject({ ...identity, documentRevision: original.sourceRevision, documentDigest: original.sourceDigest });
  expect(sha256(manifest.documentJson)).toBe(original.sourceDigest);
  const stageKey = "verifying_import_package", receiptDigest = sha256("generated receipt");
  await h.status().appendProgress(agent, built.jobId, { leaseEpoch: lease.leaseEpoch, status: "running", stageKey, receiptDigest, reasonCode: null });
  await h.status().inspectEvidence(agent, built.jobId, lease.leaseEpoch, stageKey, receiptDigest);
  const result = await h.status().get(h.projectId, h.viewer, built.jobId);
  expect(result).toMatchObject({ ...identity, revision: original.sourceRevision, documentDigest: original.sourceDigest,
    status: "verified_package", reasonCode: null });
  expect(result).not.toHaveProperty("documentJson");
  expect(result).not.toHaveProperty("settingsJson");
  expect(result.evidence).toHaveLength(1);
  expect(h.inspect).toHaveBeenCalledTimes(1);
  expect(await h.status().latestDisplay(h.projectId, h.viewer)).toMatchObject({ jobId: built.jobId,
    revision: original.sourceRevision, documentDigest: original.sourceDigest, targetId: built.targetId, status: "verified_package" });
});

it("reads a generated pre-source-kind Release honestly even after approval of its exact document", async () => {
  const h = await fixture();
  const head = (await h.db.query<{ document_json: string; content_digest: string }>(
    "SELECT document_json,content_digest FROM stt_document_heads WHERE project_id=$1", [h.projectId])).rows[0]!;
  const settings = (await h.db.query<{ settings_json: string; content_digest: string }>(
    "SELECT settings_json,content_digest FROM stt_project_settings WHERE project_id=$1", [h.projectId])).rows[0]!;
  // Reuse the historical migration-006 predecessor fixture shape and digest formula.
  const jobId = randomUUID(), targetId = randomUUID();
  const snapshotDigest = fingerprint({ projectId: h.projectId, targetId, submittedBy: h.producer.principalId,
    buildClass: "release", mode: "free", revision: h.created.documentRevision, documentId: h.document.id,
    documentJson: head.document_json, documentDigest: head.content_digest, settingsRevision: 1,
    settingsJson: settings.settings_json, settingsDigest: settings.content_digest, selectedSources: [] });
  await h.db.query(
    "INSERT INTO stt_build_submissions(id,project_id,target_id,submitted_by,idempotency_key,request_digest," +
    "build_class,mode,expected_revision,document_id,document_json,document_digest,settings_revision," +
    "settings_json,settings_digest,snapshot_digest) VALUES($1,$2,$3,$4,$5,$6,'release','free',$7,$8,$9,$10,1,$11,$12,$13)",
    [jobId, h.projectId, targetId, h.producer.principalId, randomUUID(), sha256(jobId), h.created.documentRevision,
      h.document.id, head.document_json, head.content_digest, settings.settings_json, settings.content_digest, snapshotDigest]);
  await h.db.query("INSERT INTO stt_build_dispatches(project_id,job_id,status) VALUES($1,$2,'blocked')", [h.projectId, jobId]);
  const before = await h.status().get(h.projectId, h.viewer, jobId);
  const approved = await h.checkpoint(h.created.documentRevision);
  await h.approve(approved.checkpointId);
  expect(approved.sourceDigest).toBe(head.content_digest);
  await expect(h.submissions.resume(h.projectId, h.producer, jobId)).rejects.toMatchObject({ code: "release_unapproved", status: 409 });
  expect(before).toMatchObject({ jobId, buildClass: "release", snapshotDigest, status: "blocked", selectedSources: [],
    source: { kind: null, documentId: h.document.id, revision: h.created.documentRevision, digest: head.content_digest, checkpointId: null },
    events: [], evidence: [] });
  expect(await h.status().get(h.projectId, h.viewer, jobId)).toEqual(before);
});

it("keeps the authorized build result unchanged when an ordinary membership change ends the submitter's role", async () => {
  const h = await fixture();
  const input = h.preview();
  const built = await h.submissions.submit(h.projectId, h.editor, input);
  const blocked = await h.submissions.submit(h.projectId, h.editor, h.preview([h.pin]));
  const queued = await h.submissions.submit(h.projectId, h.editor, h.preview());
  const agent = await h.pair();
  const lease = await h.status().claim(agent, built.jobId);
  const stageKey = "verifying_import_package", receiptDigest = sha256("generated receipt");
  await h.status().appendProgress(agent, built.jobId, { leaseEpoch: lease.leaseEpoch,
    status: "running", stageKey, receiptDigest, reasonCode: null });
  const views = () => Promise.all([built, blocked, queued].map(job => h.status().get(h.projectId, h.viewer, job.jobId)));
  const before = await views();
  await h.auth.changeMembership(h.projectId, h.producer, h.editor.principalId, "viewer");
  h.accepted.push(h.pin);
  // Status remains visible, but a Producer retry cannot substitute its authority for the original submitter.
  await expect(h.submissions.resume(h.projectId, h.producer, blocked.jobId)).rejects.toMatchObject({ status: 403 });
  await expect(h.status().claim(agent, queued.jobId)).rejects.toMatchObject({ status: 403 });
  await expect(h.status().inspectEvidence(agent, built.jobId, lease.leaseEpoch, stageKey, receiptDigest))
    .rejects.toMatchObject({ status: 403 });
  expect(h.inspect).not.toHaveBeenCalled();
  expect(await views()).toEqual(before);
  expect(await h.status().get(h.projectId, h.editor, built.jobId)).toEqual(before[0]);
});
