import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { sha256CanonicalJson } from "@vera/contracts/compiler-core";
import { PGlite } from "@electric-sql/pglite";
import { compileTimelineV2, resolveMediaRequirementsV2 } from "@vera/contracts/compiler-core-v2";
import type { CompilerDependenciesV2, ScriptDocumentV2, SectionBlock } from "@vera/contracts/v2";
import {
  applyProjectAuthorizationMigration, ProjectAuthorizationService, type SqlPool,
} from "@vera/project-authorization";
import {
  applyProjectCommentsMigration, applyProjectDocumentsMigration, ProjectCommentService,
  applyProjectHistoryMigration, applyProjectIdeasMigration, fingerprint, ProjectDocumentError, ProjectDocumentService, readProductionNotes, sha256,
  type CommentAnchorResolver,
} from "@vera/project-documents";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as settingsModel from "../../project-documents/src/model.js";
import { ProjectAgentAuthenticationService } from "../src/agent-auth.js";
import { applyProjectBuildsMigration } from "../src/migration.js";
import { AGENT_PROTOCOL_VERSION, ProjectAgentPairingService } from "../src/pairing.js";
import { ProjectBuildRequestService, takeBackForProducerEdit } from "../src/requests.js";
import {
  loadFrozen, ProjectBuildSubmissionService, type AcceptedSourceAuthority, type SavedHeadBuildGuard,
} from "../src/submission.js";
import {
  ProjectBuildStatusService, type IndependentEvidenceInspector,
} from "../src/status.js";

import { refusedWithoutChange } from "./all-rows.js";

/* eslint-disable @typescript-eslint/require-await -- PGlite and fake inspectors implement async ports. */
vi.setConfig({ testTimeout: 120_000 });

const databases: PGlite[] = [];
const d = (value: string) => sha256(value);
const source = (sourceId = randomUUID(), revision = "v1", payload = "sample-media") =>
  ({ sourceId, revision, sha256: d(payload) });

async function buildHarness(options?: { settings?: boolean; anchoredDocument?: boolean }) {
  const db = new PGlite();
  databases.push(db);
  await db.waitReady;
  await applyProjectAuthorizationMigration(db);
  await applyProjectDocumentsMigration(db);
  // Document PUT now atomically checks the separate comment-head store, even
  // for build-only projects that have never created a comment.
  await applyProjectCommentsMigration(db);
  await applyProjectHistoryMigration(db);
  await applyProjectIdeasMigration(db);
  await applyProjectBuildsMigration(db);
  const pool: SqlPool = { connect: async () => db };
  const auth = new ProjectAuthorizationService(pool);
  const documents = new ProjectDocumentService(pool, auth, undefined, undefined, undefined, undefined,
    async (client, project, actor) => {
      const decision = await auth.authorizeInTransaction(client, project,
        { principalKind: "user", principalId: actor }, "view_document");
      if (decision.role === "producer") await takeBackForProducerEdit(client, project, actor);
    });
  const producer = await auth.resolveActor({ issuer: "fixture", subject: randomUUID() });
  const editor = await auth.resolveActor({ issuer: "fixture", subject: randomUUID() });
  const viewer = await auth.resolveActor({ issuer: "fixture", subject: randomUUID() });
  const outsider = await auth.resolveActor({ issuer: "fixture", subject: randomUUID() });
  const projectId = randomUUID();
  const documentId = randomUUID();
  const settingsId = randomUUID();
  const document: ScriptDocumentV2 = {
    schemaVersion: "script-document/v2" as const, id: documentId, projectId,
    title: "synthetic build test", activeDraft: { blocks: [], supportingItems: [] },
    ideaOutline: [], extras: [], liveHeadSequence: 1, liveStateVector: "",
    liveContentHash: d("live-head-1"),
  };
  if (options?.anchoredDocument) {
    const fixture = JSON.parse(readFileSync(new URL(
      "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
    ), "utf8")) as { document: ScriptDocumentV2 };
    document.activeDraft.blocks.push(structuredClone(fixture.document.activeDraft.blocks[0]!));
  }
  const settings = {
    schemaVersion: "authoring-project-settings/v1" as const, id: settingsId, projectId,
    version: 1, settingsHash: d("settings-v1"),
  };
  const created = await documents.createProject(producer, {
    clientRequestId: randomUUID(), projectId, title: "synthetic",
    document, ...(options?.settings === false ? {} : { settings }),
  });
  await db.query(
    "INSERT INTO vera_project_members(project_id,actor_id,role) " +
      "VALUES($1,$2,'editor'),($1,$3,'viewer')",
    [projectId, editor.principalId, viewer.principalId],
  );
  // Test-only stand-in for a real accepted-source service. Production does NOT
  // create this table; no raw client assertion is accepted by this adapter.
  await db.query("CREATE TABLE fixture_accepted_sources (" +
    "project_id uuid NOT NULL, source_id uuid NOT NULL, revision text NOT NULL," +
    "digest text NOT NULL, accepted boolean NOT NULL," +
    "PRIMARY KEY(project_id,source_id,revision))");
  const sources: AcceptedSourceAuthority = {
    verifySelected: async (client, project, pins) => {
      const records = [];
      for (const pin of pins) {
        const rows = await client.query<{ source_id: string; revision: string; digest: string }>(
          "SELECT source_id,revision,digest FROM fixture_accepted_sources " +
            "WHERE project_id=$1 AND source_id=$2 AND revision=$3 AND accepted=true",
          [project, pin.sourceId, pin.revision],
        );
        if (!rows.rows[0]) return null;
        records.push({ sourceId: rows.rows[0].source_id,
          revision: rows.rows[0].revision, sha256: rows.rows[0].digest });
      }
      return records;
    },
  };
  async function accept(pin: ReturnType<typeof source>, accepted = true, project = projectId) {
    await db.query(
      "INSERT INTO fixture_accepted_sources(project_id,source_id,revision,digest,accepted) " +
        "VALUES($1,$2,$3,$4,$5) ON CONFLICT(project_id,source_id,revision) " +
        "DO UPDATE SET digest=$4,accepted=$5",
      [project, pin.sourceId, pin.revision, pin.sha256, accepted],
    );
  }
  const clock = { ms: Date.parse("2026-11-08T16:00:00Z") };
  const now = () => new Date(clock.ms);
  // The real live-collaboration guard is exercised in project-service-host.
  const savedHead = vi.fn<SavedHeadBuildGuard>(async () => undefined);
  const submissions = new ProjectBuildSubmissionService(pool, auth, savedHead, sources, now);
  const pairing = new ProjectAgentPairingService(pool, auth, now);
  const agents = new ProjectAgentAuthenticationService(pool, auth, now);
  function status(inspector?: IndependentEvidenceInspector) {
    return new ProjectBuildStatusService(pool, auth, agents, sources, now, inspector);
  }
  async function pair(capabilities: string[] = ["free_package_v1"]) {
    const offer = await pairing.createOffer(projectId, producer,
      { agentLabel: "fake local agent", protocolVersion: AGENT_PROTOCOL_VERSION });
    const connected = await pairing.consumeOffer({
      projectId, offerToken: offer.offerToken,
      protocolVersion: AGENT_PROTOCOL_VERSION, capabilities,
    });
    return { projectId, agentToken: connected.agentToken,
      credentialVersion: connected.credentialVersion, agentId: connected.agentId };
  }
  function intent(selectedSources: ReturnType<typeof source>[] = [],
    extras: Partial<{
      buildClass: "preview" | "release"; mode: "free" | "studio";
      expectedRevision: number; expectedDigest: string; idempotencyKey: string; checkpointId: string;
    }> = {}) {
    return {
      buildClass: "preview" as const, mode: "free" as const,
      expectedRevision: created.documentRevision, expectedDigest: created.documentDigest,
      idempotencyKey: randomUUID(), selectedSources, render: false as const,
      delivery: false as const, ...extras,
    };
  }
  async function checkpoint(options: { approve?: boolean; sourceRevision?: number } = {}) {
    const checkpointId = randomUUID();
    const made = await documents.createCheckpoint(projectId, producer, { checkpointId,
      clientMutationId: randomUUID(), sourceRevision: options.sourceRevision ?? 0, name: checkpointId });
    if (options.approve !== false) {
      await documents.approveCheckpoint(projectId, producer, checkpointId, { clientMutationId: randomUUID() });
    }
    return made;
  }
  function release(made: { checkpointId: string; sourceRevision: number; sourceDigest: string },
    selectedSources: ReturnType<typeof source>[] = [], extras: Parameters<typeof intent>[1] = {}) {
    return intent(selectedSources, { buildClass: "release", checkpointId: made.checkpointId,
      expectedRevision: made.sourceRevision, expectedDigest: made.sourceDigest, ...extras });
  }
  return { db, pool, auth, documents, document, settings, producer, editor, viewer,
    outsider, projectId, clock, now, sources, accept, submissions, savedHead, checkpoint, release,
    agents, pairing, pair, status, intent };
}

afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});

describe("read-only update plans", () => {
  it("uses Studio Preview roles, frozen bytes, capability fencing, and idempotent readback", async () => {
    const h = await buildHarness();
    const intent = { ...h.intent([], { mode: "studio" }), jobKind: "update_plan" };
    for (const actor of [h.editor, h.viewer, h.outsider]) {
      await expect(h.submissions.submit(h.projectId, actor, intent)).rejects.toMatchObject({ status: 403 });
    }
    const job = await h.submissions.submit(h.projectId, h.producer, intent);
    const old = await h.pair(["studio_readback_v1"]);
    const paired = await h.pair(["studio_readback_v1", "update_plan_v1"]);
    const agent = { ...paired, supportsUpdatePlan: true as const };
    const status = h.status();
    expect(await status.latestDisplay(h.projectId, h.viewer)).toBeNull();
    expect(await status.pollQueued({ ...old, supportsUpdatePlan: true })).toEqual([]);
    expect(await status.pollQueued(paired)).toEqual([]);
    await expect(status.claim(paired, job.jobId)).rejects.toMatchObject({ status: 409 });
    await expect(status.claim(old, job.jobId)).rejects.toMatchObject({ status: 409 });
    expect(await status.pollQueued(agent)).toEqual([job.jobId]);
    await status.claim(agent, job.jobId);
    await expect(status.frozenForAgent(paired, job.jobId, 1)).rejects.toMatchObject({ status: 409 });

    h.clock.ms += 61_000;
    expect(await status.pollQueued(agent)).toEqual([job.jobId]);
    await expect(status.claim(agent, job.jobId)).resolves.toMatchObject({ leaseEpoch: 2 });
    const frozen = await status.frozenForAgent(agent, job.jobId, 2);
    expect(frozen).toMatchObject({ jobKind: "update_plan", documentDigest: intent.expectedDigest });
    await expect(status.inspectEvidence(agent, job.jobId, 2, "verifying_timeline", d("fake")))
      .rejects.toMatchObject({ code: "invalid_transition" });

    const baseline = { id: randomUUID(), timelineName: "Original timeline" };
    const timelineDigest = d("open original");
    const target = { documentId: h.document.id, baseline, timelineDigest };
    await status.observeUpdatePlanTarget(agent, target);
    const report = { baseline, timelineDigest, refusal: null,
      rows: [{ rowId: "row-1", disposition: "will_update", reason: null, moves: [] }] };
    await status.reportUpdatePlan(agent, job.jobId, 2, report);
    await h.status().reportUpdatePlan(agent, job.jobId, 2, report);
    await expect(status.reportUpdatePlan(agent, job.jobId, 2, { ...report, rows: [] }))
      .rejects.toMatchObject({ code: "idempotency_conflict" });
    const ready = await h.status().readUpdatePlan(h.projectId, h.viewer, job.jobId);
    expect(ready).toMatchObject({ status: "plan_ready", plan: { ...report, scriptDigest: intent.expectedDigest } });
    expect(ready.plan?.planDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);
    await expect(status.readUpdatePlan(h.projectId, h.outsider, job.jobId)).rejects.toMatchObject({ status: 403 });

    for (const changed of [{ timelineDigest: null }, { baseline: { ...baseline, id: randomUUID() } }]) {
      await status.observeUpdatePlanTarget(agent, { ...target, ...changed });
      await expect(status.readUpdatePlan(h.projectId, h.viewer, job.jobId)).resolves
        .toMatchObject({ status: "out_of_date" });
    }
    await status.observeUpdatePlanTarget(agent, target);
    const queued = await h.submissions.submit(h.projectId, h.producer, { ...intent, idempotencyKey: randomUUID() });
    await h.documents.putDocument(h.projectId, h.producer, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: { ...h.document, title: "edited" },
    });
    await expect(status.readUpdatePlan(h.projectId, h.viewer, job.jobId)).resolves
      .toMatchObject({ status: "out_of_date" });
    await status.claim(agent, queued.jobId);
    expect((await status.frozenForAgent(agent, queued.jobId, 1)).documentJson).toBe(frozen.documentJson);
    await expect(h.submissions.submit(h.projectId, h.producer, intent))
      .resolves.toMatchObject({ jobId: job.jobId, duplicateDelivery: true });
  });
});

describe("applying a reviewed Update", () => {
  it("pins the request to the reviewed plan and its agent and accepts a report after the script changes", async () => {
    const h = await buildHarness();
    const status = h.status();
    const preview = h.intent([], { mode: "studio" });
    const plan = await h.submissions.submit(h.projectId, h.producer, { ...preview, jobKind: "update_plan" });
    const paired = await h.pair(["studio_readback_v1", "update_plan_v1"]);
    const agent = { ...paired, supportsUpdatePlan: true as const, supportsUpdateApply: true as const };
    const other = { ...await h.pair(["studio_readback_v1", "update_plan_v1"]),
      supportsUpdatePlan: true as const, supportsUpdateApply: true as const };
    await status.claim(agent, plan.jobId);
    const baseline = { id: randomUUID(), timelineName: "Original" };
    await status.reportUpdatePlan(agent, plan.jobId, 1, {
      baseline, timelineDigest: d("original timeline"), inputDigest: d("prepared inputs"), refusal: null,
      rows: [{ rowId: "row-1", disposition: "will_update", reason: null, moves: [] }],
    });
    const ready = await status.readUpdatePlan(h.projectId, h.producer, plan.jobId);
    const update = { planJobId: plan.jobId, planDigest: ready.plan!.planDigest, rows: ["row-1"] };
    const apply = { ...preview, idempotencyKey: randomUUID(), jobKind: "update_apply", update };

    for (const actor of [h.editor, h.viewer, h.outsider]) {
      await expect(h.submissions.submit(h.projectId, actor, apply)).rejects.toMatchObject({ status: 403 });
    }
    await expect(h.submissions.submit(h.projectId, h.producer, { ...apply,
      update: { ...update, planDigest: d("other review") } })).rejects.toMatchObject({ code: "update_plan_changed" });
    await expect(h.submissions.submit(h.projectId, h.producer, { ...apply,
      update: { ...update, rows: ["unreviewed"] } })).rejects.toMatchObject({ code: "update_plan_changed" });
    const job = await h.submissions.submit(h.projectId, h.producer, apply);
    expect(await h.submissions.submit(h.projectId, h.producer, apply))
      .toMatchObject({ jobId: job.jobId, duplicateDelivery: true });
    expect(await status.pollQueued(other)).toEqual([]);
    expect(await status.pollQueued({ ...paired, supportsUpdatePlan: true })).toEqual([]);
    expect(await status.pollQueued(agent)).toEqual([job.jobId]);
    await expect(status.claim(other, job.jobId)).rejects.toMatchObject({ status: 409 });
    await status.claim(agent, job.jobId);
    expect(await status.frozenForAgent(agent, job.jobId, 1)).toMatchObject({
      jobKind: "update_apply", update: { ...update, agentId: paired.agentId },
    });

    const check = { stageKey: "update_apply", status: "running", receiptDigest: null,
      reasonCode: null, leaseEpoch: 1 } as const;
    await status.appendProgress(agent, job.jobId, check);
    await h.documents.putDocument(h.projectId, h.producer, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: { ...h.document, title: "edited after review" },
    });
    const edited = await h.documents.getDocument(h.projectId, h.producer);
    await expect(h.submissions.submit(h.projectId, h.producer, { ...apply, idempotencyKey: randomUUID(),
      expectedRevision: edited.revision, expectedDigest: edited.digest }))
      .rejects.toMatchObject({ code: "stale_snapshot" });
    await expect(status.appendProgress(agent, job.jobId, check)).rejects.toMatchObject({ code: "stale_snapshot" });

    h.clock.ms += 61_000;
    expect(await status.pollQueued(agent)).toEqual([job.jobId]);
    expect(await status.claim(agent, job.jobId)).toMatchObject({ leaseEpoch: 2 });
    expect(await status.frozenForAgent(agent, job.jobId, 2)).toMatchObject({ update });
    const stopped = { status: "stopped", reason: "write_unconfirmed", backupTimeline: "Original archive",
      backupAvailable: true, updated: [], kept: [], moved: [], outOfSync: [], refused: [], uncertain: ["row-1"] };
    await expect(status.reportUpdateApply(agent, job.jobId, 1, stopped)).rejects.toMatchObject({ status: 409 });
    await status.reportUpdateApply(agent, job.jobId, 2, stopped);
    await status.reportUpdateApply(agent, job.jobId, 2, stopped);
    await expect(status.reportUpdateApply(agent, job.jobId, 2, { ...stopped, uncertain: [] }))
      .rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(await status.readUpdateReport(h.projectId, h.viewer, job.jobId))
      .toMatchObject({ status: "waiting_reconcile", report: stopped });
    expect(await status.pollQueued(agent)).toEqual([]);
  });

  it.each(["stopped", "updated"] as const)(
    "accepts a %s report only from the cancelled attempt without renewing its write lease", async result => {
      const h = await buildHarness();
      const status = h.status();
      const preview = h.intent([], { mode: "studio" });
      const plan = await h.submissions.submit(h.projectId, h.producer, { ...preview, jobKind: "update_plan" });
      const capabilities = ["studio_readback_v1", "update_plan_v1"] as const;
      const agent = { ...await h.pair([...capabilities]), supportsUpdatePlan: true, supportsUpdateApply: true } as const;
      const other = { ...await h.pair([...capabilities]), supportsUpdateApply: true } as const;
      await status.claim(agent, plan.jobId);
      await status.reportUpdatePlan(agent, plan.jobId, 1, {
        baseline: { id: randomUUID(), timelineName: "Original" },
        timelineDigest: d("original timeline"), inputDigest: d("prepared inputs"), refusal: null,
        rows: [{ rowId: "row-1", disposition: "will_update", reason: null, moves: [] }],
      });
      const ready = await status.readUpdatePlan(h.projectId, h.producer, plan.jobId);
      const job = await h.submissions.submit(h.projectId, h.producer, {
        ...preview, idempotencyKey: randomUUID(), jobKind: "update_apply",
        update: { planJobId: plan.jobId, planDigest: ready.plan!.planDigest, rows: "all_safe" },
      });
      const { leaseEpoch } = await status.claim(agent, job.jobId);
      const check = { stageKey: "update_apply", status: "running", receiptDigest: null,
        reasonCode: null, leaseEpoch } as const;
      await status.appendProgress(agent, job.jobId, check);
      expect(await status.cancel(h.projectId, h.producer, job.jobId)).toBe("waiting_reconcile");
      const stopped = result === "stopped";
      const report = {
        status: result, reason: stopped ? "write_unconfirmed" : null, backupTimeline: "Original archive",
        backupAvailable: stopped, updated: stopped ? [] : ["row-1"], kept: [], moved: [],
        outOfSync: [], refused: [], uncertain: stopped ? ["row-1"] : [],
        notChecked: stopped ? [] : ["Resolve did not return the colour-node count for every clip."],
      };
      await expect(status.reportUpdateApply(other, job.jobId, leaseEpoch, report))
        .rejects.toMatchObject({ status: 409 });
      await expect(status.reportUpdateApply(agent, job.jobId, leaseEpoch + 1, report))
        .rejects.toMatchObject({ code: "lease_conflict" });
      await expect(status.appendProgress(agent, job.jobId, check)).rejects.toMatchObject({ code: "lease_conflict" });
      expect(await status.pollQueued(agent)).toEqual([]);
      await expect(status.claim(agent, job.jobId)).rejects.toMatchObject({ status: 409 });
      await status.reportUpdateApply(agent, job.jobId, leaseEpoch, report);
      await status.reportUpdateApply(agent, job.jobId, leaseEpoch, report);
      expect(await status.readUpdateReport(h.projectId, h.viewer, job.jobId)).toMatchObject({
        status: stopped ? "waiting_reconcile" : "update_finished", report,
      });
      await expect(status.appendProgress(agent, job.jobId, check)).rejects.toMatchObject({ code: "lease_conflict" });
    },
  );
});

describe("saved Resolve handoff", () => {
  it("authorizes only the assigned Editor against the Producer-approved snapshot", async () => {
    const h = await buildHarness();
    const requests = new ProjectBuildRequestService(h.pool, h.auth, h.documents, h.savedHead);
    const draft = h.intent();
    const input = { requestId: randomUUID(), editorId: h.editor.principalId, kind: "rough_cut",
      note: "Synthetic rough cut", sourceRevision: draft.expectedRevision, sourceDigest: draft.expectedDigest };
    for (const actor of [h.editor, h.viewer, h.outsider]) {
      await expect(requests.send(h.projectId, actor, input)).rejects.toMatchObject({ status: 403 });
    }
    await expect(requests.send(h.projectId, h.producer, { ...input, editorId: h.viewer.principalId }))
      .rejects.toMatchObject({ status: 403 });
    await expect(h.submissions.submit(h.projectId, h.editor, { ...draft, mode: "studio" }))
      .rejects.toMatchObject({ status: 403 });
    await expect(h.submissions.submit(h.projectId, h.producer, { ...draft, mode: "studio" }))
      .resolves.toMatchObject({ status: "queued" });
    const sent = await requests.send(h.projectId, h.producer, input);
    expect(sent).toMatchObject({ checkpointId: input.requestId, status: "sent" });
    expect(await requests.send(h.projectId, h.producer, input)).toEqual(sent);
    expect(await h.documents.getCheckpoint(h.projectId, h.producer, input.requestId)).toMatchObject({
      sourceDigest: input.sourceDigest, approval: { approvedBy: h.producer.principalId },
    });
    await expect(requests.read(h.projectId, h.viewer)).rejects.toMatchObject({ status: 403 });
    expect(await requests.read(h.projectId, h.editor)).toMatchObject({ unread: true, note: input.note });
    await requests.change(h.projectId, h.editor, sent.id, "seen");
    await expect(requests.change(h.projectId, h.editor, sent.id, "take-back")).rejects.toMatchObject({ status: 403 });
    expect(await requests.read(h.projectId, h.editor)).toMatchObject({ unread: false });
    const wrongVersion = h.release(sent, [], { mode: "studio", expectedDigest: d("wrong version") });
    const start = { id: sent.id, buildNewTimeline: false };
    await expect(h.submissions.submit(h.projectId, h.editor, wrongVersion, start))
      .rejects.toMatchObject({ code: "checkpoint_mismatch" });
    const anotherEditor = await h.auth.resolveActor({ issuer: "fixture", subject: randomUUID() });
    await h.db.query("INSERT INTO vera_project_members(project_id,actor_id,role) VALUES($1,$2,'editor')",
      [h.projectId, anotherEditor.principalId]);
    await expect(h.submissions.submit(h.projectId, anotherEditor, h.release(sent, [], { mode: "studio" }), start))
      .rejects.toMatchObject({ status: 404 });
    expect(await requests.change(h.projectId, h.producer, sent.id, "take-back")).toMatchObject({ status: "taken_back" });
    expect(await requests.read(h.projectId, h.editor)).toBeNull();

    const next = await requests.send(h.projectId, h.producer, { ...input, requestId: randomUUID() });
    await h.documents.putDocument(h.projectId, h.producer, { expectedRevision: input.sourceRevision,
      clientMutationId: randomUUID(), document: { ...h.document, title: "Producer edit before start" } });
    expect(await requests.read(h.projectId, h.producer, next.id)).toMatchObject({ status: "taken_back" });
    await expect(h.submissions.submit(h.projectId, h.editor, h.release(next, [], { mode: "studio" }), { id: next.id, buildNewTimeline: false }))
      .rejects.toMatchObject({ status: 404 });
  });

  it("lets the assigned Editor resume a handoff and retires the job if their membership changes", async () => {
    const h = await buildHarness();
    const requests = new ProjectBuildRequestService(h.pool, h.auth, h.documents, h.savedHead);
    const draft = h.intent();
    const sent = await requests.send(h.projectId, h.producer, {
      requestId: randomUUID(), editorId: h.editor.principalId, kind: "rough_cut",
      note: "", sourceRevision: draft.expectedRevision, sourceDigest: draft.expectedDigest,
    });
    const pin = source();
    const intent = h.release(sent, [pin], { mode: "studio" });
    const start = { id: sent.id, buildNewTimeline: false };
    const job = await h.submissions.submit(h.projectId, h.editor, intent, start);
    expect(job.status).toBe("blocked");
    await h.accept(pin);
    expect(await h.submissions.resume(h.projectId, h.editor, job.jobId)).toBe("queued");

    const agent = await h.pair(["studio_readback_v1"]);
    const status = h.status();
    expect(await status.pollQueued(agent)).toEqual([job.jobId]);
    expect(await requests.listUnread(h.editor)).toEqual([
      { projectId: h.projectId, id: sent.id, kind: "rough_cut", ready: false },
    ]);
    await h.auth.changeMembership(h.projectId, h.producer, h.editor.principalId, null);
    expect(await requests.listUnread(h.editor)).toEqual([]);
    await h.auth.changeMembership(h.projectId, h.producer, h.editor.principalId, "editor");
    expect(await status.pollQueued(agent)).toEqual([]);
    const refusal = { code: "submitter_access_changed", status: 409 };
    await expect(h.submissions.submit(h.projectId, h.editor, intent, start)).rejects.toMatchObject(refusal);
    await expect(status.claim(agent, job.jobId)).rejects.toMatchObject(refusal);
  });

  it.each(["cancellation", "lease expiry", "an uncertain Resolve step"] as const)(
    "lets a Producer take back a build request after %s", async (interruption) => {
      const h = await buildHarness();
      const requests = new ProjectBuildRequestService(h.pool, h.auth, h.documents, h.savedHead);
      const draft = h.intent();
      const input = { requestId: randomUUID(), editorId: h.editor.principalId, kind: "rough_cut", note: "",
        sourceRevision: draft.expectedRevision, sourceDigest: draft.expectedDigest };
      const sent = await requests.send(h.projectId, h.producer, input);
      const job = await h.submissions.submit(h.projectId, h.editor, h.release(sent, [], { mode: "studio" }),
        { id: sent.id, buildNewTimeline: false });
      const agent = await h.pair(["studio_readback_v1"]);
      const inspect = vi.fn<IndependentEvidenceInspector["inspect"]>(async (_db, _project, _job, stageKey, receiptDigest) => ({
        kind: "native_readback", stageKey, receiptDigest,
        outputDigest: d("synthetic output"), verificationDigest: d("synthetic inspector"),
      }));
      const status = h.status({ inspect });
      const lease = await status.claim(agent, job.jobId);
      const report = { leaseEpoch: lease.leaseEpoch, stageKey: "verifying_timeline",
        receiptDigest: d("synthetic timeline readback"), status: "running" as const, reasonCode: null };
      await status.appendProgress(agent, job.jobId, report);
      await expect(requests.change(h.projectId, h.producer, sent.id, "take-back"))
        .rejects.toMatchObject({ code: "invalid_transition", status: 409 });

      if (interruption === "cancellation") {
        await status.cancel(h.projectId, h.producer, job.jobId);
      } else if (interruption === "lease expiry") {
        h.clock.ms += 60_000;
      } else {
        await status.appendProgress(agent, job.jobId, { ...report, status: "waiting_reconcile", reasonCode: "uncertain_effect" });
      }
      const readJob = () => status.get(h.projectId, h.producer, job.jobId);
      const interrupted = await readJob();
      expect(interrupted.status).toBe("waiting_reconcile");
      const closed = await requests.change(h.projectId, h.producer, sent.id, "take-back");
      expect(closed).toMatchObject({ status: "taken_back", jobStatus: "waiting_reconcile", videoUrl: null });
      expect(await readJob()).toEqual(interrupted);

      const lateResult = () => status.inspectEvidence(agent, job.jobId, lease.leaseEpoch, report.stageKey, report.receiptDigest);
      await expect(lateResult()).rejects.toMatchObject({ code: "lease_conflict", status: 409 });
      expect(await requests.read(h.projectId, h.producer)).toBeNull();

      const next = await requests.send(h.projectId, h.producer, { ...input, requestId: randomUUID() });
      expect(next).toMatchObject({ status: "sent", jobId: null, reusesTimeline: false });
      await expect(lateResult()).rejects.toMatchObject({ code: "lease_conflict", status: 409 });
      expect(await requests.read(h.projectId, h.producer)).toEqual(next);
      const newJob = await h.submissions.submit(h.projectId, h.editor, h.release(next, [], { mode: "studio" }),
        { id: next.id, buildNewTimeline: false });
      expect(newJob.jobId).not.toBe(job.jobId);
      await status.claim(agent, newJob.jobId);
      await expect(lateResult()).rejects.toMatchObject({ code: "lease_conflict", status: 409 });
      expect(inspect).not.toHaveBeenCalled();
      expect(await requests.read(h.projectId, h.producer, sent.id)).toEqual(closed);
      expect(await requests.read(h.projectId, h.producer)).toMatchObject({
        id: next.id, jobId: newJob.jobId, status: "building", videoUrl: null,
      });
    });

  it.each([["rough_cut", "exporting"], ["finished_video", "polishing"]] as const)(
    "restores the %s request and keeps a note-only follow-up on the same verified timeline", async (kind, phase) => {
      const h = await buildHarness();
      const makeService = () => new ProjectBuildRequestService(h.pool, h.auth, h.documents, h.savedHead);
      let requests = makeService();
      const draft = h.intent();
      const input = { requestId: randomUUID(), editorId: h.editor.principalId, kind, note: "First pass",
        sourceRevision: draft.expectedRevision, sourceDigest: draft.expectedDigest };
      const sent = await requests.send(h.projectId, h.producer, input);
      const intent = h.release(sent, [], { mode: "studio" });
      const start = { id: sent.id, buildNewTimeline: false };
      const job = await h.submissions.submit(h.projectId, h.editor, intent, start);
      expect(await h.submissions.submit(h.projectId, h.editor, intent, start))
        .toMatchObject({ jobId: job.jobId, duplicateDelivery: true });
      const advanced = await h.documents.putDocument(h.projectId, h.producer, { expectedRevision: input.sourceRevision,
        clientMutationId: randomUUID(), document: { ...h.document, title: "Producer edit after start" } });
      requests = makeService();
      expect(await requests.read(h.projectId, h.editor)).toMatchObject({ status: "building",
        sourceDigest: input.sourceDigest, jobId: job.jobId, jobStatus: "queued", unread: true });
      const agent = await h.pair(["studio_readback_v1"]);
      const status = h.status();
      const lease = await status.claim(agent, job.jobId);
      expect(await status.frozenForAgent(agent, job.jobId, lease.leaseEpoch))
        .toMatchObject({ documentDigest: input.sourceDigest });
      const video = "https://example.invalid/video";
      await expect(requests.change(h.projectId, h.editor, sent.id, "deliver", video)).rejects.toMatchObject({ status: 409 });
      const receipt = d("synthetic timeline readback");
      await status.appendProgress(agent, job.jobId, { leaseEpoch: lease.leaseEpoch, status: "running",
        stageKey: "verifying_timeline", receiptDigest: receipt, reasonCode: null });
      await expect(requests.change(h.projectId, h.editor, sent.id, "deliver", video)).rejects.toMatchObject({ status: 409 });
      const inspected = h.status({ inspect: async (_db, _project, _job, stageKey, receiptDigest) => ({
        kind: "native_readback", stageKey, receiptDigest,
        outputDigest: d("synthetic output"), verificationDigest: d("synthetic inspector"),
      }) });
      await inspected.inspectEvidence(agent, job.jobId, lease.leaseEpoch, "verifying_timeline", receipt);
      expect(await requests.read(h.projectId, h.editor)).toMatchObject({ status: phase, note: input.note });
      await expect(requests.change(h.projectId, h.producer, sent.id, "deliver", video)).rejects.toMatchObject({ status: 403 });
      await expect(requests.change(h.projectId, h.editor, sent.id, "review", "approved")).rejects.toMatchObject({ status: 403 });
      await requests.change(h.projectId, h.editor, sent.id, "deliver", video);
      expect(await requests.read(h.projectId, h.producer)).toMatchObject({ status: "ready_to_watch", unread: true, videoUrl: video });
      await requests.change(h.projectId, h.producer, sent.id, "seen");
      requests = makeService();
      expect(await requests.read(h.projectId, h.producer)).toMatchObject({ unread: false });
      await requests.change(h.projectId, h.producer, sent.id, "review", "needs_changes");
      // Return to the exact script bytes that the independently verified timeline used.
      const restored = await h.documents.restoreCheckpoint(h.projectId, h.producer, sent.id,
        { expectedRevision: advanced.revision, clientMutationId: randomUUID() });
      const follow = await requests.send(h.projectId, h.producer, { ...input, requestId: randomUUID(),
        sourceRevision: restored.revision, sourceDigest: restored.digest, note: "Adjust the ending" });
      expect(follow).toMatchObject({ status: "sent", reusesTimeline: true, jobId: job.jobId, note: "Adjust the ending" });
      await expect(h.submissions.submit(h.projectId, h.editor, h.release(follow, [], { mode: "studio" }), { id: follow.id, buildNewTimeline: false }))
        .rejects.toMatchObject({ status: 404 });
      expect(await requests.change(h.projectId, h.editor, follow.id, "reuse")).toMatchObject({ status: phase });
      await requests.change(h.projectId, h.editor, follow.id, "deliver", video);
      expect(await requests.change(h.projectId, h.producer, follow.id, "review", "approved"))
        .toMatchObject({ status: "approved" });
      expect((await h.db.query("SELECT id FROM stt_build_submissions")).rows).toHaveLength(1);

      const changed = await h.documents.putDocument(h.projectId, h.producer, { expectedRevision: restored.revision,
        clientMutationId: randomUUID(), document: { ...h.document, title: "Different script for the next cut" } });
      const update = await requests.send(h.projectId, h.producer, { ...input, requestId: randomUUID(),
        sourceRevision: changed.revision, sourceDigest: changed.digest });
      expect(update).toMatchObject({ updateFromJobId: job.jobId, status: "sent" });
      const updateIntent = h.release(update, [], { mode: "studio" });
      await expect(h.submissions.submit(h.projectId, h.editor, updateIntent, { id: update.id, buildNewTimeline: false }))
        .rejects.toMatchObject({ code: "timeline_update_unavailable" });
      expect((await h.db.query("SELECT id FROM stt_build_submissions")).rows).toHaveLength(1);
      const fresh = await h.submissions.submit(h.projectId, h.editor, updateIntent, { id: update.id, buildNewTimeline: true });
      expect(fresh.targetId).not.toBe(job.targetId);
    });
});

describe("transactionally frozen submission from #380 and #379", () => {
  it("freezes the legacy default and each explicit highlight appearance without rebasing earlier builds", async () => {
    const h = await buildHarness();
    const read = async (jobId: string) => loadFrozen(h.db, h.projectId, jobId);
    const appearance = (frozen: Awaited<ReturnType<typeof read>>) => {
      const raw = settingsModel.checkedStoredSettings(JSON.parse(frozen.row.settings_json), h.projectId, h.settings.id);
      return settingsModel.effectiveSettings(raw.settings).highlightAppearance;
    };
    const oldHead = (await h.db.query<{ settings_json: string; content_digest: string }>(
      "SELECT settings_json,content_digest FROM stt_project_settings WHERE project_id=$1", [h.projectId],
    )).rows[0]!;
    const first = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const original = await read(first.jobId);
    expect(original.row.settings_json).toBe(oldHead.settings_json);
    expect(original.row.settings_digest).toBe(oldHead.content_digest);
    expect(original.row.snapshot_digest).toBe(first.snapshotDigest);
    expect(JSON.parse(original.row.settings_json)).toMatchObject({ schemaVersion: "authoring-project-settings/v1" });
    expect(JSON.parse(original.row.settings_json)).not.toHaveProperty("highlightAppearance");
    expect(appearance(original)).toEqual({ dimPercent: 55, featherPageUnits: 5 });

    const custom = { dimPercent: 70, featherPageUnits: 12 };
    const changed = await h.documents.patchSetting(h.projectId, h.producer, {
      baseSettingsRevision: 1, clientMutationId: randomUUID(), setting: "highlightAppearance", value: custom,
    });
    const second = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const configured = await read(second.jobId);
    expect(Number(configured.row.settings_revision)).toBe(changed.settingsRevision);
    expect(configured.row.settings_json).not.toBe(original.row.settings_json);
    expect(configured.row.settings_digest).toBe(d(configured.row.settings_json));
    expect(configured.row.settings_digest).not.toBe(original.row.settings_digest);
    expect(configured.row.snapshot_digest).toBe(second.snapshotDigest);
    expect(configured.row.snapshot_digest).not.toBe(original.row.snapshot_digest);
    expect(appearance(configured)).toEqual(custom);

    const zero = { dimPercent: 0, featherPageUnits: 0 };
    await h.documents.patchSetting(h.projectId, h.producer, {
      baseSettingsRevision: changed.settingsRevision, clientMutationId: randomUUID(), setting: "highlightAppearance", value: zero,
    });
    const third = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const latest = await read(third.jobId);
    expect(appearance(latest)).toEqual(zero);
    expect(latest.row.settings_digest).toBe(d(latest.row.settings_json));
    expect(latest.row.snapshot_digest).toBe(third.snapshotDigest);
    expect(latest.row.snapshot_digest).not.toBe(configured.row.snapshot_digest);
    expect(latest.row.document_json).toBe(original.row.document_json);
    expect(latest.row.document_digest).toBe(original.row.document_digest);
    const oldAgain = await read(first.jobId);
    const customAgain = await read(second.jobId);
    expect(oldAgain).toEqual(original);
    expect(customAgain).toEqual(configured);
    expect(appearance(oldAgain)).toEqual({ dimPercent: 55, featherPageUnits: 5 });
    expect(appearance(customAgain)).toEqual(custom);
  });

  it("freezes parked typed footage and citation bytes intact without compiling Extras or leaking comments", async () => {
    const h = await buildHarness({ anchoredDocument: true });
    const row = h.document.activeDraft.blocks[0];
    if (!row || row.type !== "narration") throw new Error("expected typed narration fixture");
    const token = row.tokens[0]!;
    const anchor = { kind: "word" as const, anchor: { blockId: row.id, tokenId: token.id,
      affinity: "before" as const, quotedWord: token.value, anchorVersion: 1 } };
    const citation = { id: randomUUID(), version: 1, role: "citation" as const, orderKey: "source",
      content: "Saved source evidence", placement: { kind: "point" as const, anchor }, displayAttachment: anchor };
    const annotated = structuredClone(h.document);
    annotated.activeDraft.supportingItems.push(citation);
    const activeSlate = { type: "visual_only" as const, id: randomUUID(), orderKey: "z0", version: 1,
      payload: { kind: "visual" as const, payloadId: randomUUID(), pictureKind: "intentional_placeholder" as const,
        source: { kind: "intentional_placeholder" as const, text: "Keep this Draft slate" },
        audioPolicy: "mute" as const, framingPolicy: "contain" as const },
      visualOnlyTiming: { kind: "visual_only" as const, durationOverrideMs: 1000 } };
    annotated.activeDraft.blocks.push(activeSlate);
    const annotatedHead = await h.documents.putDocument(h.projectId, h.producer, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: annotated,
    });
    expect(annotatedHead.revision).toBe(1);
    const comments = new ProjectCommentService(h.pool, h.auth);
    const privateComment = `EXTRAS_COMMENT_NOT_BUILDABLE_${randomUUID()}`;
    await comments.applyOperation(h.projectId, h.producer, {
      expectedCommentRevision: 0, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId: randomUUID(), messageId: randomUUID(),
        body: privateComment, mentionActorIds: [], anchor: { kind: "block", blockId: row.id } },
    });
    const bundleId = randomUUID();
    const parked = await h.documents.applyExtrasOperation(h.projectId, h.producer, {
      expectedRevision: 1, clientMutationId: randomUUID(),
      operation: { kind: "stash_rows", rowIds: [row.id], bundleId },
    });
    expect(parked.revision).toBe(2);
    const head = await h.documents.getDocument(h.projectId, h.producer);
    expect(head.document.activeDraft.blocks).toEqual([activeSlate]);
    expect(head.document.activeDraft.supportingItems).toEqual([]);
    expect(head.document.stash?.[0]?.rows).toEqual([row]);
    expect(head.document.stash?.[0]?.supportingItems).toEqual([citation]);

    const result = await h.submissions.submit(h.projectId, h.producer, h.intent([], {
      expectedRevision: parked.revision, expectedDigest: parked.digest,
    }));
    const frozen = await loadFrozen(h.db, h.projectId, result.jobId);
    const stored = (await h.db.query<{ document_json: string; content_digest: string }>(
      "SELECT document_json, content_digest FROM stt_document_heads WHERE project_id=$1", [h.projectId],
    )).rows[0]!;
    expect(frozen.row.document_json).toBe(stored.document_json);
    expect(frozen.row.document_digest).toBe(stored.content_digest);
    expect(frozen.row.document_digest).toBe(sha256(frozen.row.document_json));
    expect(frozen.row.document_digest).toBe(parked.digest);
    const frozenDoc = JSON.parse(frozen.row.document_json) as ScriptDocumentV2;
    expect(frozenDoc.stash?.[0]?.rows).toEqual([row]);
    expect(frozenDoc.stash?.[0]?.supportingItems).toEqual([citation]);
    expect(frozenDoc.activeDraft.blocks).toEqual([activeSlate]);
    expect(JSON.stringify(frozen)).not.toContain(privateComment);

    const fixture = JSON.parse(readFileSync(new URL(
      "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
    ), "utf8")) as { dependencies: CompilerDependenciesV2 };
    const deps = fixture.dependencies;
    deps.document.documentId = frozenDoc.id;
    deps.document.projectId = h.projectId;
    deps.document.revision = parked.revision;
    deps.document.liveHeadSequence = frozenDoc.liveHeadSequence;
    deps.document.contentHash = frozenDoc.liveContentHash;
    deps.document.textHash = sha256("");
    deps.narrationTimingMaps = [];
    deps.occurrenceResolutions = [];
    deps.preparedMedia = [];
    const compilation = compileTimelineV2(frozenDoc, deps);
    expect(compilation.ok, JSON.stringify(compilation)).toBe(true);
    if (compilation.ok) {
      expect(compilation.manifest.events.length).toBeGreaterThan(0);
      expect(compilation.manifest.events.every((event) => event.kind !== "narration" &&
        event.kind !== "primary_visual")).toBe(true);
      expect(compilation.manifestJson).not.toContain(row.id);
      expect(compilation.reportJson).not.toContain(citation.content);
    }
    const needs = resolveMediaRequirementsV2(frozenDoc, { timing: [],
      defaults: deps.authoringDefaults, sourceDescriptors: [], frameRate: deps.timeline.frameRate });
    expect(needs).toMatchObject({ ok: true, requirements: [] });

    const agent = await h.pair();
    const claim = await h.status().claim(agent, result.jobId);
    const delivered = await h.status().frozenForAgent(agent, result.jobId, claim.leaseEpoch);
    expect(delivered.documentJson).toBe(frozen.row.document_json);
    expect(delivered.documentDigest).toBe(frozen.row.document_digest);
    expect(JSON.stringify(delivered)).not.toContain(privateComment);
  });

  it("never freezes unpromoted Ideas, and only a deliberate excluded Draft note changes the document head", async () => {
    const h = await buildHarness();
    const source = `UNPROMOTED_IDEA_${randomUUID().replaceAll("-", "")}  \nline two`;
    const ideaId = randomUUID();
    const idea = { id: ideaId, parentId: null, orderKey: "a", text: source,
      state: "open" as const, linkedDraftBlockIds: [], collapsed: true, version: 1 };
    const outline = { schemaVersion: "stt-idea-outline/v1" as const,
      documentId: h.document.id, items: [idea] };
    const beforeIntent = h.intent();
    const before = await h.submissions.submit(h.projectId, h.producer, beforeIntent);
    const originalFrozen = await loadFrozen(h.db, h.projectId, before.jobId);
    const saved = await h.documents.putIdeas(h.projectId, h.editor, {
      expectedIdeasRevision: 0, clientMutationId: randomUUID(), ideas: outline,
    });
    expect(saved.ideasRevision).toBe(1);
    const positiveControl = (await h.db.query<{ ideas_json: string }>(
      "SELECT ideas_json FROM stt_idea_heads WHERE project_id=$1", [h.projectId],
    )).rows[0]!;
    // Persisted JSON escapes newlines; compare the exact encoded text bytes.
    expect(positiveControl.ideas_json).toContain(JSON.stringify(source));
    const priorDocument = await h.documents.getDocument(h.projectId, h.producer);
    expect(priorDocument.revision).toBe(0);
    expect(priorDocument.document).toEqual(h.document);
    expect(await h.submissions.submit(h.projectId, h.producer, beforeIntent))
      .toEqual({ ...before, duplicateDelivery: true });
    const afterIdea = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const frozenAfterIdea = await loadFrozen(h.db, h.projectId, afterIdea.jobId);
    expect(frozenAfterIdea.row.document_json).toBe(originalFrozen.row.document_json);
    expect(frozenAfterIdea.row.document_digest).toBe(originalFrozen.row.document_digest);
    expect(JSON.stringify([originalFrozen, frozenAfterIdea])).not.toContain("UNPROMOTED_IDEA_");
    const agent = await h.pair();
    const lease = await h.status().claim(agent, afterIdea.jobId);
    const forAgent = await h.status().frozenForAgent(agent, afterIdea.jobId, lease.leaseEpoch);
    expect(forAgent.documentJson).toBe(originalFrozen.row.document_json);
    expect(JSON.stringify(forAgent)).not.toContain("UNPROMOTED_IDEA_");

    const promotedId = randomUUID();
    const promoted = await h.documents.promoteIdea(h.projectId, h.editor, {
      expectedIdeasRevision: 1, expectedRevision: 0, clientMutationId: randomUUID(),
      ideaId, draftBlockId: promotedId, orderKey: "a",
      destination: { sectionId: null, afterRowId: null, beforeRowId: null },
    });
    expect(promoted).toMatchObject({ ideasRevision: 2, documentRevision: 1 });
    const liveDocument = await h.documents.getDocument(h.projectId, h.producer);
    expect(liveDocument.document.activeDraft.blocks).toEqual([{
      type: "note_draft", id: promotedId, orderKey: "a", text: source,
      state: "excluded", version: 1,
    }]);
    expect(liveDocument.document.ideaOutline).toEqual([]);
    expect(liveDocument.document.extras).toEqual([]);
    const liveIdeas = await h.documents.getIdeas(h.projectId, h.producer);
    expect(liveIdeas.ideas.items).toMatchObject([{
      ...idea, version: 2, state: "incorporated", linkedDraftBlockIds: [promotedId],
    }]);
    const afterPromotion = await h.submissions.submit(h.projectId, h.producer, h.intent([], {
      expectedRevision: promoted.documentRevision, expectedDigest: promoted.documentDigest,
    }));
    const latest = await loadFrozen(h.db, h.projectId, afterPromotion.jobId);
    expect(latest.row.document_json).toContain(JSON.stringify(source));
    expect(latest.row.document_json).toBe(JSON.stringify(liveDocument.document));
    expect(latest.row.document_digest).toBe(promoted.documentDigest);
    expect(latest.row.document_json).not.toContain("stt-idea-outline/v1");
    // Older frozen jobs are immutable even after an explicit later promotion.
    expect((await loadFrozen(h.db, h.projectId, before.jobId)).row)
      .toEqual(originalFrozen.row);
    expect((await loadFrozen(h.db, h.projectId, afterIdea.jobId)).row)
      .toEqual(frozenAfterIdea.row);
  });

  it("never freezes persisted comment bodies, mentions, quote or history in build or agent bytes", async () => {
    const h = await buildHarness({ anchoredDocument: true });
    const sentinel = `BUILD_COMMENT_LEAK_${randomUUID().replaceAll("-", "")}`;
    const beforeIntent = h.intent();
    const before = await h.submissions.submit(h.projectId, h.producer, beforeIntent);
    const snapshotBefore = await loadFrozen(h.db, h.projectId, before.jobId);
    const comments = new ProjectCommentService(h.pool, h.auth);
    const block = h.document.activeDraft.blocks[0]!;
    const threadId = randomUUID();
    const created = await comments.applyOperation(h.projectId, h.editor, {
      expectedCommentRevision: 0, clientMutationId: randomUUID(), operation: {
        kind: "create", threadId, messageId: randomUUID(),
        body: `${sentinel} body`, mentionActorIds: [h.viewer.principalId],
        anchor: { kind: "block", blockId: block.id },
      },
    });
    expect(created.commentRevision).toBe(1);
    await comments.applyOperation(h.projectId, h.editor, {
      expectedCommentRevision: 1, clientMutationId: randomUUID(), operation: {
        kind: "reply", threadId, messageId: randomUUID(),
        body: `${sentinel} reply`, mentionActorIds: [h.producer.principalId],
      },
    });
    const stored = (await h.db.query<{ state_json: string }>(
      "SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [h.projectId],
    )).rows[0]!;
    expect(stored.state_json).toContain(sentinel); // Positive control: the comment really was persisted.
    const after = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const snapshotAfter = await loadFrozen(h.db, h.projectId, after.jobId);
    const liveHead = (await h.db.query<{ document_json: string; content_digest: string }>(
      "SELECT document_json,content_digest FROM stt_document_heads WHERE project_id=$1",
      [h.projectId],
    )).rows[0]!;
    for (const frozen of [snapshotBefore, snapshotAfter]) {
      expect(frozen.row.document_json).toBe(liveHead.document_json);
      expect(frozen.row.document_digest).toBe(liveHead.content_digest);
      expect(frozen.row.document_digest).toBe(sha256(frozen.row.document_json));
      expect(JSON.stringify(frozen)).not.toContain(sentinel);
      expect(frozen.row.snapshot_digest).not.toContain(sentinel);
    }
    expect(snapshotAfter.row.document_json).toBe(snapshotBefore.row.document_json);
    expect(snapshotAfter.row.document_digest).toBe(snapshotBefore.row.document_digest);
    // Each build has its own target ID, so its snapshot digest is intentionally different.
    // Replaying the same frozen submission across comment-only edits preserves its digest.
    expect(await h.submissions.submit(h.projectId, h.producer, beforeIntent))
      .toEqual({ ...before, duplicateDelivery: true });
    const agent = await h.pair();
    const claim = await h.status().claim(agent, after.jobId);
    const manifest = await h.status().frozenForAgent(agent, after.jobId, claim.leaseEpoch);
    expect(manifest.documentJson).toBe(liveHead.document_json);
    expect(manifest.documentDigest).toBe(liveHead.content_digest);
    expect(manifest.snapshotDigest).toBe(after.snapshotDigest);
    expect(JSON.stringify(manifest)).not.toContain(sentinel);
    expect(JSON.stringify(await h.status().get(h.projectId, h.viewer, after.jobId)))
      .not.toContain(sentinel);
  });

  it("freezes exactly selected accepted revisions, exact stored bytes and one unique target", async () => {
    const h = await buildHarness();
    const one = source(), two = source(), unselected = source();
    for (const pin of [one, two, unselected]) await h.accept(pin);
    const input = h.intent([two, one]);
    const result = await h.submissions.submit(h.projectId, h.editor, input);
    expect(result).toMatchObject({ status: "queued", reasonCode: null, duplicateDelivery: false });
    const selected = (await h.db.query<{ source_id: string; source_revision: string; source_digest: string }>(
      "SELECT source_id,source_revision,source_digest FROM stt_build_source_pins " +
        "WHERE job_id=$1 ORDER BY source_id", [result.jobId],
    )).rows;
    expect(selected).toHaveLength(2);
    expect(selected.map((p) => p.source_id).sort()).toEqual([one.sourceId, two.sourceId].sort());
    expect(selected.every((p) => p.source_revision === "v1")).toBe(true);
    const frozen = (await h.db.query<{
      document_json: string; document_digest: string; settings_json: string;
      settings_digest: string; submitted_by: string; snapshot_digest: string;
    }>("SELECT document_json,document_digest,settings_json,settings_digest," +
      "submitted_by,snapshot_digest FROM stt_build_submissions WHERE id=$1", [result.jobId])).rows[0]!;
    const head = (await h.db.query<{ document_json: string; content_digest: string }>(
      "SELECT document_json,content_digest FROM stt_document_heads WHERE project_id=$1",
      [h.projectId])).rows[0]!;
    expect(frozen.document_json).toBe(head.document_json);
    expect(frozen.document_digest).toBe(head.content_digest);
    expect(frozen.settings_digest).toBe(d(frozen.settings_json));
    expect(frozen.submitted_by).toBe(h.editor.principalId);
    expect(frozen.snapshot_digest).toBe(result.snapshotDigest);
    const readback = await h.status().get(h.projectId, h.viewer, result.jobId);
    expect(readback.selectedSources).toHaveLength(2);
    expect(readback.appliedSettings).toMatchObject({
      hideEncodedBars: false, imageMotionDefault: null, visualOnlyStillDurationMs: null,
      presenterImage: { stillContentHash: null },
    });
    expect(JSON.stringify(readback)).not.toContain("documentJson");
    expect(readback.events.map((e) => e.status)).toEqual(["queued"]);
    expect(readback.leaseEpoch).toBe(0);
  });

  it("#792 keeps an earlier build's frozen bytes and source pins unchanged through Restore", async () => {
    const h = await buildHarness();
    const pin = source();
    await h.accept(pin);
    const checkpointId = randomUUID();
    await h.documents.createCheckpoint(h.projectId, h.producer, {
      checkpointId, clientMutationId: randomUUID(), sourceRevision: 0, name: "Built baseline",
    });
    const built = await h.submissions.submit(h.projectId, h.editor, h.intent([pin]));
    await h.documents.putDocument(h.projectId, h.producer, { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, title: "Edited after the build" } });
    const rows = async () => ({
      submission: (await h.db.query("SELECT * FROM stt_build_submissions WHERE id=$1", [built.jobId])).rows,
      pins: (await h.db.query("SELECT * FROM stt_build_source_pins WHERE job_id=$1 ORDER BY source_id",
        [built.jobId])).rows,
    });
    const before = await rows();
    const status = await h.status().get(h.projectId, h.viewer, built.jobId);
    const restored = await h.documents.restoreCheckpoint(h.projectId, h.editor, checkpointId,
      { expectedRevision: 1, clientMutationId: randomUUID() });
    expect(restored.revision).toBe(2);
    expect(await rows()).toEqual(before);
    expect(before.pins).toHaveLength(1);
    expect(await h.status().get(h.projectId, h.viewer, built.jobId)).toEqual(status);
  });

  it("keeps each build's frozen video format and refuses a queued claim after a format PATCH", async () => {
    const h = await buildHarness();
    const defaultFormat = { frameRate: "23.976", resolution: "1920x1080", audioSampleRateHz: 48000 } as const;
    const alternate = { frameRate: "25", resolution: "1920x1080", audioSampleRateHz: 48000 } as const;
    const a = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const frozenA = await loadFrozen(h.db, h.projectId, a.jobId);
    expect(await h.status().get(h.projectId, h.viewer, a.jobId)).toMatchObject({
      appliedSettings: { videoFormat: defaultFormat }, settingsRevision: 1,
      settingsDigest: frozenA.row.settings_digest, status: "queued",
    });
    const patch = { baseSettingsRevision: 1, setting: "videoFormat" as const,
      value: alternate, clientMutationId: randomUUID() };
    // Production must still refuse the alternate until real native evidence exists.
    await expect(h.documents.patchSetting(h.projectId, h.producer, patch))
      .rejects.toMatchObject({ code: "invalid_request", status: 400 });
    // Emulate only future qualification at the merge boundary. The actual PATCH
    // transaction, revision history, submission, claim and status paths are real.
    const merge = settingsModel.mergedSettings;
    const qualify = vi.spyOn(settingsModel, "mergedSettings").mockImplementation((...args) => {
      const [current, projectId, settingsId, revision, key, value] = args;
      if (key !== "videoFormat" || settingsModel.fingerprint(value) !== settingsModel.fingerprint(alternate)) {
        return merge(...args);
      }
      const merged = merge(current, projectId, settingsId, revision, key, defaultFormat);
      const { settingsHash: previousHash, ...body } = { ...merged.settings, videoFormat: alternate };
      const nextHash = settingsModel.fingerprint(body);
      expect(nextHash).not.toBe(previousHash);
      const checked = settingsModel.checkedStoredSettings({ ...body,
        settingsHash: nextHash }, projectId, settingsId);
      if (checked.settings.schemaVersion !== "authoring-project-settings/v2") throw new Error("expected v2");
      return { ...checked, settings: checked.settings };
    });
    try {
      expect(await h.documents.patchSetting(h.projectId, h.producer, patch)).toMatchObject({
        settingsRevision: 2, value: alternate, duplicateDelivery: false,
      });
      expect(qualify).toHaveBeenCalledOnce();
    } finally {
      qualify.mockRestore();
    }
    const b = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const frozenB = await loadFrozen(h.db, h.projectId, b.jobId);
    expect(b.status).toBe("queued");
    expect(b.jobId).not.toBe(a.jobId);
    expect(frozenB.row.document_digest).toBe(frozenA.row.document_digest);
    expect(frozenB.row.settings_json).not.toBe(frozenA.row.settings_json);
    expect(frozenB.row.settings_digest).not.toBe(frozenA.row.settings_digest);
    expect(frozenB.row.settings_digest).toBe(d(frozenB.row.settings_json));
    expect(frozenB.row.snapshot_digest).not.toBe(frozenA.row.snapshot_digest);
    const agent = await h.pair();
    await expect(h.status().claim(agent, a.jobId)).rejects.toMatchObject({ code: "stale_snapshot", status: 409 });
    const lease = await h.status().claim(agent, b.jobId);
    const manifest = await h.status().frozenForAgent(agent, b.jobId, lease.leaseEpoch);
    expect(manifest.settingsJson).toBe(frozenB.row.settings_json);
    const restarted = new ProjectBuildStatusService(h.pool, h.auth, h.agents, h.sources, h.now);
    const old = await restarted.get(h.projectId, h.viewer, a.jobId);
    const next = await restarted.get(h.projectId, h.viewer, b.jobId);
    expect(old).toMatchObject({ appliedSettings: { videoFormat: defaultFormat }, settingsRevision: 1,
      settingsDigest: frozenA.row.settings_digest, snapshotDigest: frozenA.row.snapshot_digest,
      status: "stale_snapshot", reasonCode: "stale_snapshot", leaseEpoch: 0 });
    expect(old.events.map(event => event.status)).toEqual(["queued", "stale_snapshot"]);
    expect(next).toMatchObject({ appliedSettings: { videoFormat: alternate }, settingsRevision: 2,
      settingsDigest: frozenB.row.settings_digest, snapshotDigest: frozenB.row.snapshot_digest, status: "leased" });
    expect(await loadFrozen(h.db, h.projectId, a.jobId)).toEqual(frozenA);
    expect(await loadFrozen(h.db, h.projectId, b.jobId)).toEqual(frozenB);
    for (const result of [old, next]) {
      expect(result).not.toHaveProperty("settingsJson");
      expect(result).not.toHaveProperty("settings_json");
      expect(JSON.stringify(result)).not.toContain("settingsHash");
      await expect(restarted.get(h.projectId, h.outsider, result.jobId)).rejects.toMatchObject({ status: 403 });
    }
  });

  it("replays exact intent after live head change without duplicate job, rejects 409 reuse", async () => {
    const h = await buildHarness();
    const input = h.intent();
    const first = await h.submissions.submit(h.projectId, h.producer, input);
    await h.documents.putDocument(h.projectId, h.producer, {
      expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, title: "edited" },
    });
    expect(await h.submissions.submit(h.projectId, h.producer, input))
      .toMatchObject({ ...first, duplicateDelivery: true });
    await expect(h.submissions.submit(h.projectId, h.producer, {
      ...input, mode: "studio",
    })).rejects.toMatchObject({ code: "idempotency_conflict", status: 409 });
    await expect(h.submissions.submit(h.projectId, h.producer, {
      ...input, idempotencyKey: randomUUID(),
    })).rejects.toMatchObject({ code: "stale_snapshot", status: 409 });
    expect((await h.db.query("SELECT * FROM stt_build_submissions")).rows).toHaveLength(1);
  });

  it("rechecks role and membership on replay, disallows Viewer/release Editor and outsiders", async () => {
    const h = await buildHarness();
    const preview = h.intent();
    const result = await h.submissions.submit(h.projectId, h.editor, preview);
    await expect(h.submissions.submit(h.projectId, h.viewer, h.intent()))
      .rejects.toMatchObject({ status: 403 });
    await expect(h.submissions.submit(h.projectId, h.outsider, h.intent()))
      .rejects.toMatchObject({ status: 403 });
    const approved = await h.checkpoint();
    for (const person of [h.editor, h.viewer, h.outsider]) {
      await expect(h.submissions.submit(h.projectId, person, h.release(approved)))
        .rejects.toMatchObject({ status: 403 });
    }
    expect((await h.submissions.submit(h.projectId, h.producer, h.release(approved))).status).toBe("queued");
    await h.db.query("UPDATE vera_project_members SET active=false WHERE project_id=$1 AND actor_id=$2",
      [h.projectId, h.editor.principalId]);
    await expect(h.submissions.submit(h.projectId, h.editor, preview))
      .rejects.toMatchObject({ status: 403 });
    await expect(h.status().get(h.projectId, h.outsider, result.jobId))
      .rejects.toMatchObject({ status: 403 });
    await expect(h.submissions.resume(h.projectId, h.viewer, result.jobId))
      .rejects.toMatchObject({ status: 403 });
  });

  it("blocks unverified, stale and cross-project source claims without inventing acceptance", async () => {
    const h = await buildHarness();
    const pin = source();
    const input = h.intent([pin]);
    const blocked = await h.submissions.submit(h.projectId, h.editor, input);
    expect(blocked).toMatchObject({ status: "blocked", reasonCode: "source_unverified" });
    await h.accept(pin, true, randomUUID()); // foreign source is not accepted here
    const unverified = { code: "source_unverified", status: 409 };
    await expect(h.submissions.resume(h.projectId, h.editor, blocked.jobId)).rejects.toMatchObject(unverified);
    await h.accept({ ...pin, sha256: d("wrong-bytes") });
    await expect(h.submissions.resume(h.projectId, h.editor, blocked.jobId)).rejects.toMatchObject(unverified);
    await h.accept(pin);
    expect(await h.submissions.resume(h.projectId, h.editor, blocked.jobId)).toBe("queued");
    const history = await h.status().get(h.projectId, h.viewer, blocked.jobId);
    expect(history.events.map((event) => event.status)).toEqual(["blocked", "queued"]);
    const noAdapter = new ProjectBuildSubmissionService(h.pool, h.auth, h.savedHead);
    expect((await noAdapter.submit(h.projectId, h.editor,
      h.intent([pin]))).status).toBe("blocked");
  });

  it("refuses missing settings and tampered #380 storage, without inventing a snapshot", async () => {
    const missing = await buildHarness({ settings: false });
    const request = missing.intent();
    await expect(missing.submissions.submit(missing.projectId, missing.producer, request))
      .rejects.toMatchObject({ code: "settings_unavailable", status: 409 });
    expect((await missing.db.query("SELECT * FROM stt_build_submissions")).rows).toHaveLength(0);
    const refusal = await missing.db.query<{ request_digest: string; reason_code: string }>(
      "SELECT request_digest,reason_code FROM stt_build_preflight_refusals " +
        "WHERE project_id=$1 AND submitted_by=$2 AND idempotency_key=$3",
      [missing.projectId, missing.producer.principalId, request.idempotencyKey],
    );
    expect(refusal.rows).toHaveLength(1);
    expect(refusal.rows[0]?.reason_code).toBe("settings_unavailable");
    await missing.documents.putSettings(missing.projectId, missing.producer, {
      expectedSettingsRevision: 0, clientMutationId: randomUUID(), settings: missing.settings,
    });
    await expect(missing.submissions.submit(missing.projectId, missing.producer, request))
      .rejects.toMatchObject({ code: "settings_unavailable", status: 409 });
    await expect(missing.submissions.submit(missing.projectId, missing.producer,
      { ...request, mode: "studio" })).rejects.toMatchObject({
      code: "idempotency_conflict", status: 409,
    });
    expect((await missing.db.query("SELECT * FROM stt_build_preflight_refusals")).rows).toHaveLength(1);
    expect((await missing.submissions.submit(missing.projectId, missing.producer,
      { ...request, idempotencyKey: randomUUID() })).status).toBe("queued");
    const h = await buildHarness();
    const original = (await h.db.query<{ document_json: string }>(
      "SELECT document_json FROM stt_document_heads WHERE project_id=$1",
      [h.projectId],
    )).rows[0]!;
    const changed = { ...(JSON.parse(original.document_json) as Record<string, unknown>),
      title: "malicious alteration preserving document and project IDs" };
    await h.db.query("UPDATE stt_document_heads SET document_json=$2 WHERE project_id=$1",
      [h.projectId, JSON.stringify(changed)]);
    await expect(h.submissions.submit(h.projectId, h.editor, h.intent()))
      .rejects.toMatchObject({ code: "tampered_snapshot", status: 409 });
    expect((await h.db.query("SELECT * FROM stt_build_submissions")).rows).toHaveLength(0);
  });
});

describe("#1280 production notes frozen with the build", () => {
  async function noteHarness(resolveAnchors?: CommentAnchorResolver) {
    const h = await buildHarness({ anchoredDocument: true });
    const row = h.document.activeDraft.blocks[0]!;
    if (row.type !== "narration") throw new Error("Expected a narration row");
    const word = { kind: "text" as const, blockId: row.id, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[0]!.id };
    const comments = new ProjectCommentService(h.pool, h.auth);
    let revision = 0;
    const apply = async (operation: Record<string, unknown>) => {
      await comments.applyOperation(h.projectId, h.editor,
        { expectedCommentRevision: revision++, clientMutationId: randomUUID(), operation });
    };
    const add = async (body: string, type?: string, anchor: object = word) => {
      const threadId = randomUUID();
      await apply({ kind: "create", threadId, messageId: randomUUID(), body, mentionActorIds: [], anchor, ...(type && { type }) });
      return threadId;
    };
    const submissions = new ProjectBuildSubmissionService(h.pool, h.auth, h.savedHead, h.sources, h.now, undefined, resolveAnchors);
    const submit = async (intent = h.intent()) => {
      const receipt = await submissions.submit(h.projectId, h.producer, intent);
      return { receipt, intent, ...await loadFrozen(h.db, h.projectId, receipt.jobId) };
    };
    const agentSees = async (jobId: string) => {
      const agent = await h.pair();
      const claim = await h.status().claim(agent, jobId);
      return await h.status().frozenForAgent(agent, jobId, claim.leaseEpoch);
    };
    const save = async (document: ScriptDocumentV2) => {
      const head = await h.documents.getDocument(h.projectId, h.producer);
      const saved = await h.documents.putDocument(h.projectId, h.editor,
        { expectedRevision: head.revision, clientMutationId: randomUUID(), document });
      return h.intent([], { expectedRevision: saved.revision, expectedDigest: saved.digest });
    };
    return { ...h, row, word, comments, apply, add, submit, agentSees, save };
  }
  const notes = (json: string | null) => JSON.parse(json ?? "[]") as unknown[];

  it("freezes only open production notes, oldest first, and hands them to the agent under the snapshot digest", async () => {
    const h = await noteHarness();
    await h.add("Just talking");
    await h.add("A source", "citation");
    const first = await h.add("Fix the grade\nWarmer here", "productionNote");
    const second = await h.add("\n  Add the logo", "productionNote", { kind: "block", blockId: h.row.id });
    const done = await h.add("Already handled", "productionNote");
    await h.apply({ kind: "reply", threadId: first, messageId: randomUUID(), body: "On it", mentionActorIds: [] });
    await h.apply({ kind: "resolve", threadId: done });
    const { row, receipt } = await h.submit();
    expect(notes(row.production_notes_json)).toEqual([
      { threadId: first, note: "Fix the grade\nWarmer here", anchor: h.word, status: "attached" },
      { threadId: second, note: "\n  Add the logo", anchor: { kind: "block", blockId: h.row.id }, status: "attached" },
    ]);
    const manifest = await h.agentSees(receipt.jobId);
    expect(manifest.productionNotesJson).toBe(row.production_notes_json);
    expect(manifest.productionNotesDigest).toBe(sha256(row.production_notes_json!));
    // The people's status view does not repeat the notes.
    expect(JSON.stringify(await h.status().get(h.projectId, h.viewer, receipt.jobId))).not.toContain("Fix the grade");
    await h.db.exec("ALTER TABLE stt_build_submissions DISABLE TRIGGER USER");
    await h.db.query("UPDATE stt_build_submissions SET production_notes_json=NULL WHERE id=$1", [receipt.jobId]);
    await expect(loadFrozen(h.db, h.projectId, receipt.jobId)).rejects.toMatchObject({ code: "tampered_snapshot" });
  });

  it("keeps a build without production notes exactly as it was: no field, and the saved-head digest", async () => {
    const h = await noteHarness();
    const untouched = await h.submit();
    await h.add("Just talking about \"type\":\"productionNote\"");
    await h.add("A source", "citation");
    const commented = await h.submit();
    for (const { row, receipt } of [untouched, commented]) {
      expect(row.production_notes_json).toBeNull();
      expect(receipt.snapshotDigest).toBe(fingerprint({
        projectId: row.project_id, targetId: row.target_id, submittedBy: row.submitted_by, buildClass: row.build_class,
        mode: row.mode, revision: Number(row.expected_revision), documentId: row.document_id, documentJson: row.document_json,
        documentDigest: row.document_digest, settingsRevision: Number(row.settings_revision),
        settingsJson: row.settings_json, settingsDigest: row.settings_digest, selectedSources: [],
        sourceKind: "saved_head", checkpointId: null,
      }));
    }
    expect(Object.keys(await h.agentSees(commented.receipt.jobId)).sort()).toEqual(["buildClass", "documentDigest", "documentJson",
      "documentRevision", "jobId", "mode", "projectId", "selectedSources", "settingsDigest", "settingsJson",
      "settingsRevision", "snapshotDigest", "source", "targetId"]);
  });

  it("says that no note is left once the last one is resolved, so an update can take its marker off", async () => {
    const h = await noteHarness();
    await h.apply({ kind: "resolve", threadId: await h.add("Handled", "productionNote") });
    const { row, receipt } = await h.submit();
    expect(row.production_notes_json).toBe("[]");
    expect((await h.agentSees(receipt.jobId)).productionNotesJson).toBe("[]");
  });

  it("withdraws a deleted note even when the thread still has replies", async () => {
    const h = await noteHarness();
    const threadId = await h.add("Fix the grade", "productionNote");
    const { threads } = await h.comments.getComments(h.projectId, h.editor);
    const messageId = threads[0]!.messages[0]!.id;
    await h.apply({ kind: "reply", threadId, messageId: randomUUID(), body: "On it", mentionActorIds: [] });
    await h.apply({ kind: "delete", threadId, messageId });
    const { row } = await h.submit();
    expect(row.production_notes_json).toBe("[]");
  });

  it("never changes a sent build when notes are added, moved to stale or resolved later", async () => {
    const h = await noteHarness();
    const threadId = await h.add("Fix the grade", "productionNote");
    const sent = await h.submit();
    await h.add("A later thought", "productionNote");
    await h.apply({ kind: "resolve", threadId });
    expect((await loadFrozen(h.db, h.projectId, sent.receipt.jobId)).row).toEqual(sent.row);
    expect((await h.submit(sent.intent)).receipt).toEqual({ ...sent.receipt, duplicateDelivery: true });
    // Notes do not make the job stale either: the agent still gets what was sent.
    expect((await h.agentSees(sent.receipt.jobId)).productionNotesJson).toBe(sent.row.production_notes_json);
  });

  it("freezes a note as stale once its word is gone", async () => {
    const h = await noteHarness();
    const threadId = await h.add("Fix the grade", "productionNote");
    const document = structuredClone(h.document);
    const row = document.activeDraft.blocks[0]!;
    if (row.type !== "narration") throw new Error("Expected a narration row");
    row.tokens[0]!.id = randomUUID();
    const { row: frozen } = await h.submit(await h.save(document));
    expect(notes(frozen.production_notes_json)).toMatchObject([{ threadId, status: "stale" }]);
  });

  it("uses the live check for a note with selection evidence, inside the submitting transaction", async () => {
    let seen: unknown;
    let present = true;
    const h = await noteHarness(async (db) => {
      seen = (await db.query<{ level: string }>("SELECT current_setting('transaction_isolation') AS level")).rows[0]?.level;
      return { documentRevision: 0, liveSequence: 4, materialized: true, matches: async () => present };
    });
    await h.add("Fix the grade", "productionNote");
    await h.submit();
    expect(seen).toBeUndefined(); // No evidence, so nothing asks the live script.
    const live = new ProjectCommentService(h.pool, h.auth, async () =>
      ({ documentRevision: 0, liveSequence: 4, materialized: true, matches: async () => true }));
    const threadId = randomUUID();
    await live.applyOperation(h.projectId, h.editor, { expectedCommentRevision: 1, clientMutationId: randomUUID(), operation: {
      kind: "create", threadId, messageId: randomUUID(), body: "On the live word", mentionActorIds: [], type: "productionNote",
      anchor: h.word, anchorCapture: { projectId: h.projectId, documentRevision: 0, liveSequence: 4, anchor: h.word,
        liveText: { startRelative: "AAAA", endRelative: "AAAA", quote: "hello", characterDigest: "a".repeat(64) } } } });
    const status = async () => (notes((await h.submit()).row.production_notes_json)
      .find((note) => (note as { threadId: string }).threadId === threadId) as { status: string }).status;
    expect(await status()).toBe("attached");
    expect(seen).toBe("serializable");
    present = false;
    expect(await status()).toBe("stale");
  });

  it("places notes in an older frozen script only on their own target, for a Release of a checkpoint (#785)", async () => {
    const h = await noteHarness();
    const old = { revision: 0, documentJson: (await h.submit()).row.document_json };
    const document = structuredClone(h.document);
    const added: SectionBlock = { type: "section", id: randomUUID(), orderKey: "z0", title: "New part", version: 1 };
    document.activeDraft.blocks.push(added);
    await h.save(document);
    const kept = await h.add("On the old word", "productionNote");
    const row = await h.add("On the old row", "productionNote", { kind: "block", blockId: h.row.id });
    const newer = await h.add("On the new section", "productionNote", { kind: "block", blockId: added.id });
    const placed = await readProductionNotes(h.db, h.projectId, old);
    expect(placed!.map(({ threadId, status }) => [threadId, status]))
      .toEqual([[kept, "attached"], [row, "attached"], [newer, "stale"]]);
  });

  it("refuses a submission whose notes are too large, and a damaged comment store, without storing a job", async () => {
    const h = await noteHarness();
    for (let n = 0; n < 27; n++) await h.add("x".repeat(20_000), "productionNote");
    await expect(h.submit()).rejects.toMatchObject({ code: "production_notes_too_large", status: 409 });
    await h.db.query("UPDATE stt_comment_heads SET state_digest=$1", ["sha256:" + "0".repeat(64)]);
    await expect(h.submit()).rejects.toMatchObject({ code: "service_unavailable", status: 503 });
    expect((await h.db.query("SELECT id FROM stt_build_submissions")).rows).toEqual([]);
  });
});

describe("#785 frozen Preview and Release source", () => {
  const submissionCount = async (h: Awaited<ReturnType<typeof buildHarness>>) =>
    (await h.db.query("SELECT id FROM stt_build_submissions")).rows.length;

  it("refuses a Preview the host guard refuses, inside the transaction and without a record", async () => {
    const h = await buildHarness();
    const refusals = [
      [new ProjectDocumentError("version_conflict", 409, { liveHead: "pending" }), "saved_head_pending", 409],
      [new ProjectDocumentError("version_conflict", 409, { liveHead: "unstorable" }), "saved_head_unstorable", 409],
      [new ProjectDocumentError("version_conflict", 409, { liveHead: "conflict" }), "stale_snapshot", 409],
      [new ProjectDocumentError("service_unavailable", 503), "service_unavailable", 503],
    ] as const;
    const input = { ...h.intent(), expectedLiveSequence: 7 };
    for (const [error, code, status] of refusals) {
      h.savedHead.mockRejectedValueOnce(error);
      await expect(h.submissions.submit(h.projectId, h.editor, input)).rejects.toMatchObject({ code, status });
    }
    expect(await submissionCount(h)).toBe(0);
    let transaction: string | undefined;
    h.savedHead.mockImplementationOnce(async (db) => {
      transaction = (await db.query<{ transaction_isolation: string }>("SHOW transaction_isolation"))
        .rows[0]?.transaction_isolation;
    });
    // The same request succeeds once the live edit is saved.
    const built = await h.submissions.submit(h.projectId, h.editor, input);
    expect(transaction).toBe("serializable");
    expect(h.savedHead).toHaveBeenLastCalledWith(expect.anything(), h.projectId, 7);
    // A request that names no live edit says so to the guard, rather than naming a wrong one.
    await h.submissions.submit(h.projectId, h.editor, h.intent());
    expect(h.savedHead).toHaveBeenLastCalledWith(expect.anything(), h.projectId, undefined);
    expect((await h.status().get(h.projectId, h.viewer, built.jobId)).source).toEqual({
      kind: "saved_head", documentId: h.document.id, revision: 0,
      digest: input.expectedDigest, checkpointId: null,
    });
    // A replay returns the frozen build and never consults today's live text.
    h.savedHead.mockClear();
    h.savedHead.mockRejectedValue(refusals[0][0]);
    expect(await h.submissions.submit(h.projectId, h.editor, input)).toEqual({ ...built, duplicateDelivery: true });
    expect(h.savedHead).not.toHaveBeenCalled();
  });

  it("freezes, claims and delivers an older approved checkpoint after the script moves on", async () => {
    const h = await buildHarness();
    const pin = source();
    await h.accept(pin);
    const approved = await h.checkpoint();
    const original = (await h.db.query<{ document_json: string }>(
      "SELECT document_json FROM stt_document_heads WHERE project_id=$1", [h.projectId])).rows[0]!.document_json;
    const edit = async (expectedRevision: number) => await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision, clientMutationId: randomUUID(),
      document: { ...h.document, title: `Later version ${expectedRevision}` },
    });
    await edit(0);
    // A Release does not depend on the live script, so unsaved typing cannot hold it up.
    h.savedHead.mockRejectedValue(new ProjectDocumentError("version_conflict", 409, { liveHead: "pending" }));
    const input = h.release(approved, [pin]);
    const built = await h.submissions.submit(h.projectId, h.producer, input);
    expect(built.status).toBe("queued");
    await edit(1);
    expect(await h.submissions.submit(h.projectId, h.producer, input)).toEqual({ ...built, duplicateDelivery: true });
    const agent = await h.pair();
    expect(await h.status().pollQueued(agent)).toEqual([built.jobId]);
    const lease = await h.status().claim(agent, built.jobId);
    await edit(2);
    const frozen = await h.status().frozenForAgent(agent, built.jobId, lease.leaseEpoch);
    const tuple = { kind: "approved_checkpoint", documentId: h.document.id, revision: 0,
      digest: approved.sourceDigest, checkpointId: approved.checkpointId };
    expect(frozen).toMatchObject({ documentJson: original, documentRevision: 0, buildClass: "release",
      documentDigest: approved.sourceDigest, selectedSources: [pin], snapshotDigest: built.snapshotDigest, source: tuple });
    await h.status().appendProgress(agent, built.jobId, { leaseEpoch: 1, status: "running",
      stageKey: "compiling", receiptDigest: null, reasonCode: null });
    expect(await h.status().get(h.projectId, h.viewer, built.jobId)).toMatchObject({
      status: "running", source: tuple, settingsRevision: 1, snapshotDigest: built.snapshotDigest });
    // The same script under another checkpoint is another request, not a replay.
    const second = await h.checkpoint();
    await expect(h.submissions.submit(h.projectId, h.producer, { ...input, checkpointId: second.checkpointId }))
      .rejects.toMatchObject({ code: "idempotency_conflict", status: 409 });
    expect(await submissionCount(h)).toBe(1);
  });

  it("refuses missing, unapproved, other-project, mismatched and corrupted checkpoints", async () => {
    const h = await buildHarness();
    const approved = await h.checkpoint();
    const unapproved = await h.checkpoint({ approve: false });
    const foreignProject = randomUUID();
    await h.documents.createProject(h.producer, { clientRequestId: randomUUID(), projectId: foreignProject,
      title: "Other", document: { ...h.document, projectId: foreignProject, id: randomUUID() } });
    const foreign = await h.documents.createCheckpoint(foreignProject, h.producer, { checkpointId: randomUUID(),
      clientMutationId: randomUUID(), sourceRevision: 0, name: "Other project" });
    await h.documents.approveCheckpoint(foreignProject, h.producer, foreign.checkpointId, { clientMutationId: randomUUID() });
    const cases = [
      [h.release({ ...approved, checkpointId: randomUUID() }), "checkpoint_not_found", 404],
      [h.release(foreign), "checkpoint_not_found", 404],
      [h.release({ ...approved, checkpointId: foreign.checkpointId }), "checkpoint_not_found", 404],
      [h.release(unapproved), "checkpoint_unapproved", 409],
      [h.release(approved, [], { expectedDigest: d("forged") }), "checkpoint_mismatch", 409],
      [h.release(approved, [], { expectedRevision: 1 }), "checkpoint_mismatch", 409],
    ] as const;
    for (const [input, code, status] of cases) {
      await expect(h.submissions.submit(h.projectId, h.producer, input), code).rejects.toMatchObject({ code, status });
    }
    expect(await submissionCount(h)).toBe(0);
    // Approving later is a new fact; the same request may then succeed.
    await h.documents.approveCheckpoint(h.projectId, h.producer, unapproved.checkpointId, { clientMutationId: randomUUID() });
    expect((await h.submissions.submit(h.projectId, h.producer, h.release(unapproved))).status).toBe("queued");

    const queued = await h.submissions.submit(h.projectId, h.producer, h.release(approved));
    const agent = await h.pair();
    await h.db.exec("ALTER TABLE stt_document_checkpoints DISABLE TRIGGER USER");
    await h.db.query("UPDATE stt_document_checkpoints SET document_json=document_json||' ' WHERE checkpoint_id=$1",
      [approved.checkpointId]);
    await expect(h.submissions.submit(h.projectId, h.producer, h.release(approved)))
      .rejects.toMatchObject({ code: "tampered_snapshot", status: 409 });
    await expect(h.status().claim(agent, queued.jobId)).rejects.toMatchObject({ code: "tampered_snapshot", status: 409 });
    expect((await h.status().get(h.projectId, h.viewer, queued.jobId)).status).toBe("queued");
  });

  it("stops a Release when its Producer loses the role, or the project settings change", async () => {
    const h = await buildHarness();
    const approved = await h.checkpoint();
    const agent = await h.pair();
    const second = await h.auth.resolveActor({ issuer: "fixture", subject: randomUUID() });
    await h.auth.changeMembership(h.projectId, h.producer, second.principalId, "producer");
    const demoted = await h.submissions.submit(h.projectId, second, h.release(approved));
    await h.auth.changeMembership(h.projectId, h.producer, second.principalId, "editor");
    await expect(h.status().claim(agent, demoted.jobId)).rejects.toMatchObject({ status: 403 });
    const older = await h.submissions.submit(h.projectId, h.producer, h.release(approved));
    await h.documents.patchSetting(h.projectId, h.producer, { baseSettingsRevision: 1, clientMutationId: randomUUID(),
      setting: "highlightAppearance", value: { dimPercent: 70, featherPageUnits: 12 } });
    await expect(h.status().claim(agent, older.jobId)).rejects.toMatchObject({ code: "stale_snapshot", status: 409 });
  });

  it("resumes a blocked Release from its checkpoint after the script moves on", async () => {
    const h = await buildHarness();
    const pin = source();
    const blocked = await h.submissions.submit(h.projectId, h.producer, h.release(await h.checkpoint(), [pin]));
    expect(blocked.status).toBe("blocked");
    await h.documents.putDocument(h.projectId, h.editor, { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, title: "Moved on" } });
    await h.accept(pin);
    await expect(h.submissions.resume(h.projectId, h.editor, blocked.jobId)).rejects.toMatchObject({ status: 403 });
    expect(await h.submissions.resume(h.projectId, h.producer, blocked.jobId)).toBe("queued");
  });

  it("keeps builds from before the record readable, runs old Previews and refuses old Releases", async () => {
    const h = await buildHarness();
    const head = (await h.db.query<{ document_json: string; content_digest: string }>(
      "SELECT document_json,content_digest FROM stt_document_heads WHERE project_id=$1", [h.projectId])).rows[0]!;
    const settings = (await h.db.query<{ settings_json: string; content_digest: string }>(
      "SELECT settings_json,content_digest FROM stt_project_settings WHERE project_id=$1", [h.projectId])).rows[0]!;
    // The exact columns and digest formula used before migration 006.
    const old = async (buildClass: "preview" | "release", status: string) => {
      const jobId = randomUUID(), targetId = randomUUID();
      const snapshotDigest = fingerprint({ projectId: h.projectId, targetId, submittedBy: h.producer.principalId,
        buildClass, mode: "free", revision: 0, documentId: h.document.id, documentJson: head.document_json,
        documentDigest: head.content_digest, settingsRevision: 1, settingsJson: settings.settings_json,
        settingsDigest: settings.content_digest, selectedSources: [] });
      await h.db.query(
        "INSERT INTO stt_build_submissions(id,project_id,target_id,submitted_by,idempotency_key,request_digest," +
          "build_class,mode,expected_revision,document_id,document_json,document_digest,settings_revision," +
          "settings_json,settings_digest,snapshot_digest) VALUES($1,$2,$3,$4,$5,$6,$7,'free',0,$8,$9,$10,1,$11,$12,$13)",
        [jobId, h.projectId, targetId, h.producer.principalId, randomUUID(), d(jobId), buildClass, h.document.id,
          head.document_json, head.content_digest, settings.settings_json, settings.content_digest, snapshotDigest]);
      await h.db.query("INSERT INTO stt_build_dispatches(project_id,job_id,status) VALUES($1,$2,$3)",
        [h.projectId, jobId, status]);
      return { jobId, snapshotDigest };
    };
    const agent = await h.pair();
    const preview = await old("preview", "queued");
    const release = await old("release", "queued");
    const blocked = await old("release", "blocked");
    const leased = await old("release", "running");
    await h.db.query("UPDATE stt_build_dispatches SET assigned_agent_id=$2,lease_epoch=1,lease_expires_at=$3 WHERE job_id=$1",
      [leased.jobId, agent.agentId, new Date(h.clock.ms + 60_000).toISOString()]);
    // An approved checkpoint of the very same script does not vouch for an old row.
    await h.checkpoint();

    const refusal = { code: "release_unapproved", status: 409 };
    expect(await h.status().pollQueued(agent)).toEqual([preview.jobId]);
    await expect(h.status().claim(agent, release.jobId)).rejects.toMatchObject(refusal);
    await expect(h.submissions.resume(h.projectId, h.producer, blocked.jobId)).rejects.toMatchObject(refusal);
    await expect(h.status().frozenForAgent(agent, leased.jobId, 1)).rejects.toMatchObject(refusal);
    const report = { leaseEpoch: 1, stageKey: "verifying_import_package", receiptDigest: d("package"), reasonCode: null };
    await expect(h.status().appendProgress(agent, leased.jobId, { ...report, status: "running" }))
      .rejects.toMatchObject(refusal);
    await expect(h.status().reportBarResults(agent, leased.jobId, 1, { changed: [], skipped: [] }))
      .rejects.toMatchObject(refusal);
    await expect(h.status({ inspect: async () => null }).inspectEvidence(agent, leased.jobId, 1,
      "verifying_import_package", d("package"))).rejects.toMatchObject(refusal);
    for (const [row, status] of [[release, "queued"], [blocked, "blocked"], [leased, "running"]] as const) {
      expect(await h.status().get(h.projectId, h.viewer, row.jobId)).toMatchObject({ status, buildClass: "release",
        snapshotDigest: row.snapshotDigest, events: [],
        source: { kind: null, documentId: h.document.id, revision: 0, digest: head.content_digest, checkpointId: null } });
    }
    // Work already under way may still say that it stopped, and old rows can be cancelled.
    await h.status().appendProgress(agent, leased.jobId, { ...report, status: "waiting_reconcile" });
    expect(await h.status().cancel(h.projectId, h.producer, release.jobId)).toBe("cancelled");

    const lease = await h.status().claim(agent, preview.jobId);
    expect(await h.status().frozenForAgent(agent, preview.jobId, lease.leaseEpoch))
      .toMatchObject({ documentJson: head.document_json, snapshotDigest: preview.snapshotDigest });
  });
});

describe("#76 who may start or continue a build", () => {
  const refused = (code: string, status = 409) => ({ code, status });
  const forbidden = refused("action_not_allowed", 403);

  it("refuses every unauthorized or wrong-source submission without changing any table", async () => {
    const h = await buildHarness();
    const approved = await h.checkpoint();
    const unapproved = await h.checkpoint({ approve: false });
    const foreignProject = randomUUID();
    await h.documents.createProject(h.producer, { clientRequestId: randomUUID(), projectId: foreignProject,
      title: "Other", document: { ...h.document, projectId: foreignProject, id: randomUUID() } });
    const foreign = await h.documents.createCheckpoint(foreignProject, h.producer, { checkpointId: randomUUID(),
      clientMutationId: randomUUID(), sourceRevision: 0, name: "Other project" });
    await h.documents.approveCheckpoint(foreignProject, h.producer, foreign.checkpointId, { clientMutationId: randomUUID() });
    const accepted = h.intent();
    await h.submissions.submit(h.projectId, h.editor, accepted);
    for (const [label, person, input, refusal] of [
      ["Viewer previews", h.viewer, h.intent(), forbidden],
      ["outsider previews", h.outsider, h.intent(), forbidden],
      ["Editor releases", h.editor, h.release(approved), forbidden],
      ["Viewer releases", h.viewer, h.release(approved), forbidden],
      ["outsider releases", h.outsider, h.release(approved), forbidden],
      ["Preview of another revision", h.editor, h.intent([], { expectedRevision: 1 }), refused("stale_snapshot")],
      ["Preview of another script", h.editor, h.intent([], { expectedDigest: d("forged") }), refused("stale_snapshot")],
      ["Release of no checkpoint", h.producer, h.release({ ...approved, checkpointId: randomUUID() }),
        refused("checkpoint_not_found", 404)],
      ["Release of an unapproved checkpoint", h.producer, h.release(unapproved), refused("checkpoint_unapproved")],
      ["Release of another project's checkpoint", h.producer, h.release(foreign), refused("checkpoint_not_found", 404)],
      ["Release of a forged digest", h.producer, h.release(approved, [], { expectedDigest: d("forged") }),
        refused("checkpoint_mismatch")],
      ["Preview requests delivery", h.producer, { ...h.intent(), delivery: true }, { status: 400 }],
      ["Release requests delivery", h.producer, { ...h.release(approved), delivery: true }, { status: 400 }],
      ["Preview requests rendering", h.producer, { ...h.intent(), render: true }, { status: 400 }],
      ["Release requests rendering", h.producer, { ...h.release(approved), render: true }, { status: 400 }],
      ["same key, different request", h.editor, { ...accepted, mode: "studio" }, refused("idempotency_conflict")],
      ["Preview naming a checkpoint", h.editor, { ...h.intent(), checkpointId: approved.checkpointId }, { status: 400 }],
      ["Release naming none", h.producer, { ...h.intent(), buildClass: "release" }, { status: 400 }],
    ] as const) {
      await refusedWithoutChange(h.db, label, () => h.submissions.submit(h.projectId, person, input), refusal);
    }
    for (const [liveHead, code] of [["pending", "saved_head_pending"], ["unstorable", "saved_head_unstorable"]] as const) {
      h.savedHead.mockRejectedValueOnce(new ProjectDocumentError("version_conflict", 409, { liveHead }));
      await refusedWithoutChange(h.db, code, () => h.submissions.submit(h.projectId, h.editor, h.intent()), refused(code));
    }
  });

  it("refuses a retry that may not or cannot run without changing any table", async () => {
    const h = await buildHarness();
    const pin = source();
    const blocked = await h.submissions.submit(h.projectId, h.editor, h.intent([pin]));
    const release = await h.submissions.submit(h.projectId, h.producer, h.release(await h.checkpoint(), [pin]));
    const queued = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const retry = (jobId: string, person = h.producer) => () => h.submissions.resume(h.projectId, person, jobId);
    const unverified = refused("source_unverified");
    await refusedWithoutChange(h.db, "source not accepted", retry(blocked.jobId), unverified);
    await h.accept({ ...pin, sha256: d("wrong-bytes") });
    await refusedWithoutChange(h.db, "other bytes accepted", retry(blocked.jobId), unverified);
    await refusedWithoutChange(h.db, "Release source not accepted", retry(release.jobId), unverified);
    await h.accept(pin);
    for (const [label, person, jobId] of [["Viewer", h.viewer, blocked.jobId], ["outsider", h.outsider, blocked.jobId],
      ["Editor retries a Release", h.editor, release.jobId]] as const) {
      await refusedWithoutChange(h.db, label, retry(jobId, person), forbidden);
    }
    await refusedWithoutChange(h.db, "already queued", retry(queued.jobId), refused("invalid_transition"));
    await refusedWithoutChange(h.db, "unknown build", retry(randomUUID()), refused("not_found", 404));

    // Another member with the same permission may retry, once.
    const again = await h.submissions.submit(h.projectId, h.editor, h.intent([source()]));
    expect(await retry(blocked.jobId)()).toBe("queued");
    await refusedWithoutChange(h.db, "second retry", retry(blocked.jobId), refused("invalid_transition"));
    await h.documents.putDocument(h.projectId, h.producer, { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, title: "Moved on" } });
    await refusedWithoutChange(h.db, "script moved on", retry(again.jobId), refused("stale_snapshot"));
    expect(await retry(release.jobId)()).toBe("queued");
  });

  it.each([
    ["removed, then invited back", "preview", "editor", null],
    ["removed, then invited back", "release", "producer", null],
    ["made a Viewer, then an Editor again", "preview", "editor", "viewer"],
    ["made an Editor, then a Producer again", "release", "producer", "editor"],
  ] as const)("never revives the builds of someone %s (%s)", async (_label, buildClass, role, between) => {
    const h = await buildHarness();
    const person = await h.auth.resolveActor({ issuer: "fixture", subject: randomUUID() });
    const member = (next: "producer" | "editor" | "viewer" | null) =>
      h.auth.changeMembership(h.projectId, h.producer, person.principalId, next);
    await member(role);
    const approved = await h.checkpoint();
    const input = (pins: ReturnType<typeof source>[] = []) => buildClass === "preview" ? h.intent(pins) : h.release(approved, pins);
    const submit = (request: ReturnType<typeof input>) => h.submissions.submit(h.projectId, person, request);
    const pin = source();
    const blocked = await submit(input([pin]));
    await h.accept(pin);
    const original = input();
    const queued = await submit(original);
    const running = await submit(input());
    const agent = await h.pair();
    const inspect = vi.fn(async () => null);
    const status = h.status({ inspect });
    await status.claim(agent, running.jobId);
    const report = { leaseEpoch: 1, status: "running" as const, stageKey: "verifying_import_package",
      receiptDigest: d("package"), reasonCode: null };
    await status.appendProgress(agent, running.jobId, report);

    const attempts = [
      ["same-key retry", () => submit(original)],
      ["retry", () => h.submissions.resume(h.projectId, h.producer, blocked.jobId)],
      ["claim", () => status.claim(agent, queued.jobId)],
      ["frozen script", () => status.frozenForAgent(agent, running.jobId, 1)],
      ["progress", () => status.appendProgress(agent, running.jobId, report)],
      ["bar results", () => status.reportBarResults(agent, running.jobId, 1, { changed: [], skipped: [] })],
      ["inspection", () => status.inspectEvidence(agent, running.jobId, 1, report.stageKey, report.receiptDigest)],
    ] as const;
    expect(await status.pollQueued(agent)).toEqual([queued.jobId]);
    await member(between);
    expect(await status.pollQueued(agent)).toEqual([]);
    for (const [label, attempt] of attempts) await refusedWithoutChange(h.db, label, attempt, forbidden);
    await member(role);
    // A dead build must not sit in the queue ahead of newer work.
    expect(await status.pollQueued(agent)).toEqual([]);
    for (const [label, attempt] of attempts) {
      await refusedWithoutChange(h.db, label, attempt, refused("submitter_access_changed"));
    }
    expect(inspect).not.toHaveBeenCalled();

    // Stopping is still possible, the record stays readable, and new work is new.
    await status.appendProgress(agent, running.jobId, { ...report, status: "waiting_reconcile" });
    expect(await status.cancel(h.projectId, h.producer, queued.jobId)).toBe("cancelled");
    expect(await status.get(h.projectId, h.viewer, blocked.jobId)).toMatchObject({ status: "blocked", buildClass });
    const fresh = await submit(input());
    expect(await status.pollQueued(agent)).toEqual([fresh.jobId]);
    expect(await status.claim(agent, fresh.jobId)).toMatchObject({ leaseEpoch: 1 });
  });
});

describe("latest local music-warning projection", () => {
  it("keeps only the newest authorized report and lets project viewers read it", async () => {
    const h = await buildHarness();
    const service = h.status();
    const first = { projectId: h.projectId, documentId: h.document.id, documentDigest: sha256CanonicalJson(h.document),
      builtAt: "2025-01-01T00:00:00.000Z", buildId: randomUUID(), musicWarnings: [
        { code: "MUSIC_SOURCE_SHORTER", message: "bed.wav ended before the selected rows" },
      ] };
    await expect(service.publishMusicWarnings(h.projectId, h.viewer, first))
      .rejects.toMatchObject({ status: 403 });
    await service.publishMusicWarnings(h.projectId, h.editor, first);
    expect(await service.latestMusicWarnings(h.projectId, h.viewer)).toMatchObject({
      buildId: first.buildId, documentId: h.document.id, documentRevision: 0,
      musicWarnings: first.musicWarnings,
    });

    const latest = { ...first, builtAt: "2025-01-01T00:00:01.000Z", buildId: randomUUID(), musicWarnings: [] };
    await service.publishMusicWarnings(h.projectId, h.producer, latest);
    await service.publishMusicWarnings(h.projectId, h.editor, first);
    expect(await service.latestMusicWarnings(h.projectId, h.viewer)).toMatchObject({
      buildId: latest.buildId, documentRevision: 0, musicWarnings: [],
    });
    await expect(service.latestMusicWarnings(h.projectId, h.outsider)).rejects.toMatchObject({ status: 403 });
  });

  it("keeps the speech-over-narration warning", async () => {
    const h = await buildHarness();
    const service = h.status();
    const musicWarnings = [{ code: "SPEECH_OVER_NARRATION", message: "Speech clip.wav plays over narration." }];
    await service.publishMusicWarnings(h.projectId, h.editor, { projectId: h.projectId, documentId: h.document.id,
      documentDigest: sha256CanonicalJson(h.document), builtAt: "2025-01-01T00:00:00.000Z", buildId: randomUUID(), musicWarnings });
    expect(await service.latestMusicWarnings(h.projectId, h.viewer)).toMatchObject({ musicWarnings });
  });

  it("rejects warnings for another project, unsupported codes, and mismatched script contents", async () => {
    const h = await buildHarness();
    const service = h.status();
    const valid = { projectId: h.projectId, documentId: h.document.id, documentDigest: sha256CanonicalJson(h.document),
      builtAt: "2025-01-01T00:00:00.000Z", buildId: randomUUID(), musicWarnings: [] };
    await expect(service.publishMusicWarnings(h.projectId, h.editor, { ...valid, projectId: randomUUID() }))
      .rejects.toMatchObject({ status: 400 });
    await expect(service.publishMusicWarnings(h.projectId, h.editor, { ...valid,
      musicWarnings: [{ code: "UNTRUSTED", message: "no" }] }))
      .rejects.toMatchObject({ status: 400 });
    await expect(service.publishMusicWarnings(h.projectId, h.editor, { ...valid, documentDigest: "sha256:" + "f".repeat(64) }))
      .rejects.toMatchObject({ status: 400 });
  });
});

describe("epoch-CAS durable status and independently classified evidence", () => {
  it("keeps two frozen Studio revisions on distinct targets and retains independently recorded A", async () => {
    const h = await buildHarness();
    const sourceId = randomUUID();
    const pinA = source(sourceId, "v1", "public-synthetic-revision-A");
    await h.accept(pinA);
    const a = await h.submissions.submit(h.projectId, h.producer,
      h.intent([pinA], { mode: "studio" }));
    const aFrozen = await loadFrozen(h.db, h.projectId, a.jobId);
    const agent = await h.pair(["studio_readback_v1"]);
    const inspectedTargets = new Map<string, { receipt: string; output: string }>();
    const inspect = vi.fn(async (_db, projectId: string, jobId: string,
      stageKey: string, receiptDigest: string) => {
      // Fixture stand-in ONLY: production has no installed native readback.
      const fixture = inspectedTargets.get(jobId);
      if (projectId !== h.projectId || stageKey !== "verifying_timeline" ||
          !fixture || fixture.receipt !== receiptDigest) return null;
      return { kind: "native_readback" as const, stageKey, receiptDigest,
        outputDigest: fixture.output, verificationDigest: d(`reopened-${jobId}`) };
    });
    const inspected = h.status({ inspect });
    await inspected.claim(agent, a.jobId);
    const aReceipt = d("synthetic-stage-A");
    await inspected.appendProgress(agent, a.jobId, { leaseEpoch: 1, status: "running",
      stageKey: "verifying_timeline", receiptDigest: aReceipt, reasonCode: null });
    const pending = await h.status().get(h.projectId, h.viewer, a.jobId);
    expect(pending.status).toBe("running");
    expect(pending.evidence).toHaveLength(0);
    await expect(h.status().inspectEvidence(agent, a.jobId, 1,
      "verifying_timeline", aReceipt)).rejects.toMatchObject({ status: 409 });
    inspectedTargets.set(a.jobId, { receipt: aReceipt, output: d("saved-reopened-target-A") });
    await inspected.inspectEvidence(agent, a.jobId, 1, "verifying_timeline", aReceipt);
    const aResult = await inspected.get(h.projectId, h.viewer, a.jobId);
    expect(aResult).toMatchObject({ status: "verified_native", targetId: a.targetId,
      revision: aFrozen.row.expected_revision, snapshotDigest: a.snapshotDigest });
    expect(aResult.evidence).toHaveLength(1);

    const edited = await h.documents.putDocument(h.projectId, h.producer, {
      expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, title: "public synthetic revision B" },
    });
    const pinB = source(sourceId, "v2", "public-synthetic-revision-B");
    await h.accept(pinB);
    const b = await h.submissions.submit(h.projectId, h.producer,
      h.intent([pinB], { mode: "studio", expectedRevision: edited.revision,
        expectedDigest: edited.digest }));
    const bFrozen = await loadFrozen(h.db, h.projectId, b.jobId);
    expect(b.jobId).not.toBe(a.jobId);
    expect(b.targetId).not.toBe(a.targetId);
    expect(b.snapshotDigest).not.toBe(a.snapshotDigest);
    expect(bFrozen.row.expected_revision).not.toBe(aFrozen.row.expected_revision);
    expect(bFrozen.pins).toEqual([pinB]);
    expect(aFrozen.pins).toEqual([pinA]);
    await inspected.claim(agent, b.jobId);
    const bReceipt = d("synthetic-stage-B");
    await inspected.appendProgress(agent, b.jobId, { leaseEpoch: 1, status: "running",
      stageKey: "verifying_timeline", receiptDigest: bReceipt, reasonCode: null });
    inspectedTargets.set(b.jobId, { receipt: bReceipt, output: d("saved-reopened-target-B") });
    await inspected.inspectEvidence(agent, b.jobId, 1, "verifying_timeline", bReceipt);
    expect((await inspected.get(h.projectId, h.viewer, b.jobId)).status).toBe("verified_native");
    expect(await inspected.get(h.projectId, h.viewer, a.jobId)).toEqual(aResult);
    expect(await loadFrozen(h.db, h.projectId, a.jobId)).toEqual(aFrozen);
    await expect(inspected.inspectEvidence(agent, a.jobId, 1,
      "verifying_timeline", aReceipt)).rejects.toMatchObject({ status: 409 });
    expect(inspect).toHaveBeenCalledTimes(2);
  });

  it("refuses source, head and revoked submitter drift before an inspector can promote status", async () => {
    const h = await buildHarness();
    const pin = source();
    await h.accept(pin);
    await h.db.query("UPDATE vera_project_members SET role='producer' WHERE project_id=$1 AND actor_id=$2",
      [h.projectId, h.editor.principalId]);
    const job = await h.submissions.submit(h.projectId, h.editor,
      h.intent([pin], { mode: "studio" }));
    const agent = await h.pair(["studio_readback_v1"]);
    const inspectorCall = vi.fn(async () => ({
      kind: "native_readback" as const, stageKey: "verifying_timeline",
      receiptDigest: d("fixture"), outputDigest: d("fixture-result"),
      verificationDigest: d("fixture-verified"),
    }));
    const inspector: IndependentEvidenceInspector = { inspect: inspectorCall };
    const status = h.status(inspector);
    await status.claim(agent, job.jobId);
    await h.accept(pin, false);
    await expect(status.inspectEvidence(agent, job.jobId, 1,
      "verifying_timeline", d("fixture")))
      .rejects.toMatchObject({ code: "source_unverified", status: 409 });
    await h.accept(pin);
    await h.db.query("UPDATE vera_project_members SET active=false WHERE project_id=$1 AND actor_id=$2",
      [h.projectId, h.editor.principalId]);
    await expect(status.inspectEvidence(agent, job.jobId, 1,
      "verifying_timeline", d("fixture"))).rejects.toMatchObject({ status: 403 });
    await h.db.query("UPDATE vera_project_members SET active=true WHERE project_id=$1 AND actor_id=$2",
      [h.projectId, h.editor.principalId]);
    await h.documents.putDocument(h.projectId, h.producer, {
      expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, title: "advanced head" },
    });
    await expect(status.inspectEvidence(agent, job.jobId, 1,
      "verifying_timeline", d("fixture")))
      .rejects.toMatchObject({ code: "stale_snapshot", status: 409 });
    expect(inspectorCall).not.toHaveBeenCalled();
    const result = await status.get(h.projectId, h.viewer, job.jobId);
    expect(result.status).toBe("leased");
    expect(result.evidence).toHaveLength(0);
  });

  it("rejects an inspector that promotes the wrong stage or a free build to native", async () => {
    const h = await buildHarness();
    const job = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const agent = await h.pair();
    const status = h.status({ inspect: async (_db, _project, _job, stageKey, receiptDigest) => ({
      kind: "native_readback", stageKey, receiptDigest,
      outputDigest: d("output"), verificationDigest: d("verified"),
    }) });
    await status.claim(agent, job.jobId);
    await status.appendProgress(agent, job.jobId, { leaseEpoch: 1, status: "running",
      stageKey: "compiling", receiptDigest: d("agent-only"), reasonCode: null });
    await status.appendProgress(agent, job.jobId, { leaseEpoch: 1, status: "running",
      stageKey: "verifying_timeline", receiptDigest: d("agent-only"), reasonCode: null });
    await expect(status.inspectEvidence(agent, job.jobId, 1,
      "compiling", d("agent-only"))).rejects.toMatchObject({ status: 409 });
    await expect(status.inspectEvidence(agent, job.jobId, 1,
      "verifying_timeline", d("agent-only"))).rejects.toMatchObject({ status: 409 });
    expect((await status.get(h.projectId, h.viewer, job.jobId)).evidence).toHaveLength(0);
  });

  it("requires an agent-reported receipt and keeps Studio package proof nonterminal", async () => {
    const h = await buildHarness();
    const job = await h.submissions.submit(h.projectId, h.producer, h.intent([], { mode: "studio" }));
    const agent = await h.pair(["studio_readback_v1"]);
    const stageKey = "verifying_import_package";
    const receipt = d("verified-studio-intermediate-package");
    const inspected = h.status({ inspect: async (_db, _project, _job, stage, digest) => ({
      kind: "verified_package", stageKey: stage, receiptDigest: digest,
      outputDigest: d("verified-package"), verificationDigest: d("independent-package-check"),
    }) });
    await inspected.claim(agent, job.jobId);
    await expect(inspected.inspectEvidence(agent, job.jobId, 1, stageKey, receipt))
      .rejects.toMatchObject({ code: "invalid_transition", status: 409 });
    await inspected.appendProgress(agent, job.jobId, {
      leaseEpoch: 1, status: "running", stageKey, receiptDigest: receipt, reasonCode: null,
    });
    await inspected.inspectEvidence(agent, job.jobId, 1, stageKey, receipt);
    const view = await inspected.get(h.projectId, h.viewer, job.jobId);
    expect(view.status).toBe("running");
    expect(view.evidence).toHaveLength(1);
    expect(view.evidence[0]).toMatchObject({ evidence_kind: "verified_package" });
    expect((await inspected.frozenForAgent(agent, job.jobId, 1)).mode).toBe("studio");
  });

  it("stages bounded bar results only for enabled builds and reads them after exact package proof", async () => {
    const h = await buildHarness();
    const off = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const agent = await h.pair();
    const stageKey = "verifying_import_package";
    const receiptDigest = d("bar-package");
    const status = h.status({ inspect: async (_db, _project, _job, stage, digest) => ({
      kind: "verified_package", stageKey: stage, receiptDigest: digest,
      outputDigest: d("verified-package"), verificationDigest: d("independent-package-check"),
    }) });
    const progress = { leaseEpoch: 1, status: "running" as const, stageKey, receiptDigest, reasonCode: null };
    const report = {
      changed: [{ eventId: randomUUID(), sourceId: randomUUID(), zoom: 1.2 }],
      skipped: [{ eventId: randomUUID(), sourceId: randomUUID(), reason: "insufficient_evidence" }],
    };
    await status.claim(agent, off.jobId);
    await status.appendProgress(agent, off.jobId, progress);
    await expect(status.reportBarResults(agent, off.jobId, 1, report)).rejects.toMatchObject({ status: 409 });
    expect((await status.get(h.projectId, h.viewer, off.jobId)).barHiding).toBeNull();
    await h.documents.putSettings(h.projectId, h.producer, {
      expectedSettingsRevision: 1, clientMutationId: randomUUID(),
      settings: { ...h.settings, hideEncodedBars: true },
    });
    const job = await h.submissions.submit(h.projectId, h.editor, h.intent());
    await status.claim(agent, job.jobId);
    await expect(status.reportBarResults(agent, job.jobId, 1, report)).rejects.toMatchObject({ status: 409 });
    await status.appendProgress(agent, job.jobId, progress);
    await expect(status.reportBarResults(agent, job.jobId, 2, report)).rejects.toMatchObject({ status: 409 });
    for (const malformed of [
      { ...report, extra: true },
      { ...report, changed: [{ ...report.changed[0], zoom: 1 }] },
      { ...report, changed: [{ ...report.changed[0], zoom: 1.401 }] },
      { ...report, skipped: [{ ...report.skipped[0], reason: "not a code" }] },
      { ...report, skipped: [{ ...report.skipped[0], eventId: report.changed[0]!.eventId }] },
      { ...report, skipped: [{ ...report.skipped[0], sourceId: "not-an-id" }] },
      { ...report, changed: Array.from({ length: 1001 }, () => ({ ...report.changed[0], eventId: randomUUID() })) },
    ]) await expect(status.reportBarResults(agent, job.jobId, 1, malformed)).rejects.toMatchObject({ status: 400 });
    await h.db.query("UPDATE vera_project_members SET role='viewer' WHERE project_id=$1 AND actor_id=$2",
      [h.projectId, h.editor.principalId]);
    await expect(status.reportBarResults(agent, job.jobId, 1, report)).rejects.toMatchObject({ status: 403 });
    await h.db.query("UPDATE vera_project_members SET role='editor' WHERE project_id=$1 AND actor_id=$2",
      [h.projectId, h.editor.principalId]);
    await status.reportBarResults(agent, job.jobId, 1, report);
    await status.reportBarResults(agent, job.jobId, 1, report);
    await expect(status.reportBarResults(agent, job.jobId, 1, { ...report, skipped: [] }))
      .rejects.toMatchObject({ status: 409 });
    expect((await status.get(h.projectId, h.viewer, job.jobId)).barHiding).toBeNull();
    // An unrelated proof cannot reveal staged results.
    const unrelated = d("unrelated-package");
    await status.appendProgress(agent, job.jobId, { ...progress, receiptDigest: unrelated });
    const synthetic = h.status({ inspect: async (_db, _project, _job, stage, digest) => ({
      kind: "synthetic", stageKey: stage, receiptDigest: digest,
      outputDigest: d("unrelated"), verificationDigest: d("synthetic-proof"),
    }) });
    await synthetic.inspectEvidence(agent, job.jobId, 1, stageKey, unrelated);
    expect((await status.get(h.projectId, h.viewer, job.jobId)).barHiding).toBeNull();
    await status.inspectEvidence(agent, job.jobId, 1, stageKey, receiptDigest);
    const view = await status.get(h.projectId, h.viewer, job.jobId);
    expect(view.status).toBe("verified_package");
    expect(view.barHiding).toEqual(report);
    await expect(status.get(h.projectId, h.outsider, job.jobId)).rejects.toMatchObject({ status: 403 });
    await expect(status.reportBarResults(agent, job.jobId, 1, report)).rejects.toMatchObject({ status: 409 });
  });

  it("polls only project-scoped queued builds and refuses revoked agent identity", async () => {
    const h = await buildHarness();
    const ready = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const blocked = await h.submissions.submit(h.projectId, h.producer, h.intent([source()]));
    expect(blocked.status).toBe("blocked");
    const agent = await h.pair();
    expect(await h.status().pollQueued(agent)).toEqual([ready.jobId]);
    await expect(h.status().pollQueued({ ...agent, projectId: randomUUID() }))
      .rejects.toMatchObject({ status: 401 });
    await h.pairing.revokeAgent(h.projectId, h.producer, agent.agentId);
    await expect(h.status().pollQueued(agent)).rejects.toMatchObject({ status: 401 });
  });

  it("projects each build's frozen settings and refuses a queued old settings snapshot", async () => {
    const h = await buildHarness();
    const still = {
      mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1,
      contentHash: d("presenter"), projectRelativeLocator: "media/still.png",
      width: 1920, height: 1080,
      provenance: { origin: "local_import" as const, originalFilename: "still.png" },
    };
    // Keep the actual v1 row, including a still but no stored crop.
    await h.documents.putSettings(h.projectId, h.producer, {
      expectedSettingsRevision: 1, clientMutationId: randomUUID(),
      settings: { ...h.settings, presenterStill: still, visualOnlyStillDurationMs: 3000,
        imageMotionDefault: { mode: "none" }, hideEncodedBars: true },
    });
    const first = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const agent = await h.pair();
    const defaults = {
      videoFormat: { frameRate: "23.976", resolution: "1920x1080", audioSampleRateHz: 48000 },
      imageBackground: { mode: "black" },
      presenterImage: {
        stillContentHash: null,
        wide: { zoomPercent: 100, centerX: 0.5, centerY: 0.5 },
        tight: { zoomPercent: 240, centerX: 0.48, centerY: 0.27 },
      },
      hideEncodedBars: true, imageMotionDefault: { mode: "none" }, visualOnlyStillDurationMs: 3000,
    };
    const original = await h.status().get(h.projectId, h.viewer, first.jobId);
    expect(original.appliedSettings).toEqual(defaults);
    const background = { mode: "solid" as const, color: "#336699" };
    const edited = await h.documents.patchSetting(h.projectId, h.producer, {
      baseSettingsRevision: original.settingsRevision, clientMutationId: randomUUID(),
      setting: "imageBackground", value: background,
    });
    const framingProfile = {
      stillContentHash: still.contentHash,
      wide: { zoomPercent: 125, centerX: 0.3, centerY: 0.4 },
      tight: { zoomPercent: 250, centerX: 0.7, centerY: 0.6 },
    };
    await h.documents.patchSetting(h.projectId, h.producer, {
      baseSettingsRevision: edited.settingsRevision, clientMutationId: randomUUID(),
      setting: "presenterImage", value: { presenterStill: still, framingProfile },
    });
    const second = await h.submissions.submit(h.projectId, h.producer, h.intent());
    expect((await h.status().get(h.projectId, h.viewer, second.jobId)).appliedSettings).toEqual({
      ...defaults, imageBackground: background, presenterImage: framingProfile,
    });
    await expect(h.status().claim(agent, first.jobId))
      .rejects.toMatchObject({ code: "stale_snapshot", status: 409 });
    const old = await h.status().get(h.projectId, h.viewer, first.jobId);
    expect(old.appliedSettings).toEqual(defaults);
    expect(old.settingsDigest).toBe(original.settingsDigest);
    expect(old.status).toBe("stale_snapshot");
    await h.status().claim(agent, second.jobId);
  });

  it("rejects stale head before claim and retains the refusal after service restart", async () => {
    const h = await buildHarness();
    const intent = h.intent();
    const job = await h.submissions.submit(h.projectId, h.producer, intent);
    const agent = await h.pair();
    await h.documents.putDocument(h.projectId, h.producer, {
      expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, title: "updated before worker" },
    });
    await expect(h.status().claim(agent, job.jobId))
      .rejects.toMatchObject({ code: "stale_snapshot", status: 409 });
    const restarted = new ProjectBuildStatusService(h.pool, h.auth, h.agents, h.sources, h.now);
    const result = await restarted.get(h.projectId, h.viewer, job.jobId);
    expect(result.status).toBe("stale_snapshot");
    expect(result.events.map((e) => e.status)).toEqual(["queued", "stale_snapshot"]);
    expect(result.leaseEpoch).toBe(0);
    await expect(restarted.claim(agent, job.jobId))
      .rejects.toMatchObject({ code: "invalid_transition", status: 409 });
  });

  it("rejects accepted-source revocation before claim, preserving a durable blocked event", async () => {
    const h = await buildHarness();
    const pin = source();
    await h.accept(pin);
    const job = await h.submissions.submit(h.projectId, h.producer, h.intent([pin]));
    const agent = await h.pair();
    await h.accept(pin, false);
    await expect(h.status().claim(agent, job.jobId))
      .rejects.toMatchObject({ code: "source_unverified", status: 409 });
    const state = await h.status().get(h.projectId, h.viewer, job.jobId);
    expect(state.status).toBe("blocked");
    expect(state.events.map((e) => e.status)).toEqual(["queued", "blocked"]);
    expect(state.leaseEpoch).toBe(0);
    await h.accept(pin);
    expect(await h.submissions.resume(h.projectId, h.producer, job.jobId)).toBe("queued");
  });

  it("retains frozen bytes, claims and partial evidence through database export/reload", async () => {
    const h = await buildHarness();
    const job = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const agent = await h.pair();
    await h.status().claim(agent, job.jobId);
    await h.status().appendProgress(agent, job.jobId, {
      leaseEpoch: 1, status: "running", stageKey: "compile",
      receiptDigest: d("partial-before-crash"), reasonCode: null,
    });
    const dump = await h.db.dumpDataDir();
    const recovered = new PGlite({ loadDataDir: dump });
    databases.push(recovered);
    await recovered.waitReady;
    const recoveredPool: SqlPool = { connect: async () => recovered };
    const recoveredAuth = new ProjectAuthorizationService(recoveredPool);
    const recoveredAgents = new ProjectAgentAuthenticationService(recoveredPool, recoveredAuth, h.now);
    const recoveredStatus = new ProjectBuildStatusService(recoveredPool, recoveredAuth,
      recoveredAgents, h.sources, h.now);
    const state = await recoveredStatus.get(h.projectId, h.viewer, job.jobId);
    expect(state.status).toBe("running");
    expect(state.snapshotDigest).toBe(job.snapshotDigest);
    expect(state.events.map((e) => e.status)).toEqual(["queued", "leased", "running"]);
    expect((await recoveredStatus.frozenForAgent(agent, job.jobId, 1)).documentDigest)
      .toBe(state.documentDigest);
    await expect(recoveredStatus.claim(agent, job.jobId))
      .rejects.toMatchObject({ status: 409 });
  });

  it("scopes claims, verifies capability/epoch/expiry, and refuses forged native progress", async () => {
    const h = await buildHarness();
    const job = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const weak = await h.pair(["studio_readback_v1"]);
    await expect(h.status().claim(weak, job.jobId)).rejects.toMatchObject({ status: 409 });
    const agent = await h.pair();
    await expect(h.status().claim({ ...agent, projectId: randomUUID() }, job.jobId))
      .rejects.toMatchObject({ status: 401 });
    const claim = await h.status().claim(agent, job.jobId);
    expect(claim).toMatchObject({ jobId: job.jobId, leaseEpoch: 1 });
    expect((await h.status().frozenForAgent(agent, job.jobId, 1)).documentDigest)
      .toBe((await h.status().get(h.projectId, h.viewer, job.jobId)).documentDigest);
    await expect(h.status().claim(agent, job.jobId)).rejects.toMatchObject({ status: 409 });
    await expect(h.status().frozenForAgent(agent, job.jobId, 2))
      .rejects.toMatchObject({ code: "lease_conflict", status: 409 });
    const report = { leaseEpoch: 1, stageKey: "compile", receiptDigest: d("receipt"),
      reasonCode: null, status: "running" as const };
    await expect(h.status().appendProgress(agent, job.jobId, { ...report, leaseEpoch: 2 }))
      .rejects.toMatchObject({ status: 409 });
    await expect(h.status().appendProgress(agent, job.jobId, {
      ...report, stageKey: "../unsafe",
    })).rejects.toMatchObject({ status: 400 });
    await expect(h.status().appendProgress(agent, job.jobId, {
      ...report, status: "verified_native" as "running",
    })).rejects.toMatchObject({ status: 400 });
    await h.status().appendProgress(agent, job.jobId, report);
    await expect(h.status().inspectEvidence(agent, job.jobId, 1, "compile", d("receipt")))
      .rejects.toMatchObject({ status: 409 });
    let view = await h.status().get(h.projectId, h.viewer, job.jobId);
    expect(view.events.at(-1)?.evidenceKind).toBe("untrusted_report");
    expect(view.status).toBe("running");
    expect(view.evidence).toHaveLength(0);
    h.clock.ms += 60_000;
    await expect(h.status().appendProgress(agent, job.jobId, report))
      .rejects.toMatchObject({ code: "lease_conflict", status: 409 });
    view = await h.status().get(h.projectId, h.viewer, job.jobId);
    expect(view.status).toBe("waiting_reconcile");
    expect(view.reasonCode).toBe("lease_expired");
    expect(view.events.map((e) => e.status))
      .toEqual(["queued", "leased", "running", "waiting_reconcile"]);
    // Readback is idempotent: never erase a prior receipt or append a second expiry.
    const again = await h.status().get(h.projectId, h.viewer, job.jobId);
    expect(again.events).toHaveLength(4);
    expect(again.events[2]?.receiptDigest).toBe(report.receiptDigest);
    await expect(h.status().claim(agent, job.jobId))
      .rejects.toMatchObject({ status: 409 });
  });

  it("retains all eight local build problems with producer-only recovery guidance", async () => {
    const h = await buildHarness();
    const agent = await h.pair(["studio_readback_v1"]);
    const status = h.status();
    for (const [reasonCode, requiresNewProjectName, inspectResolveFirst] of [
      ["package_changed", false, false],
      ["package_mismatch", false, false],
      ["unsupported_resolve", false, false],
      ["finished_with_differences", true, true],
      ["stopped_before_resolve", false, false],
      ["stopped_partway", true, true],
      ["build_interrupted", false, true],
      ["request_already_used", false, false],
    ] as const) {
      h.clock.ms += 1000;
      const job = await h.submissions.submit(h.projectId, h.producer, h.intent([], { mode: "studio" }));
      const { leaseEpoch } = await status.claim(agent, job.jobId);
      const partialProjectName = `VERA Delivery ${job.jobId} 123456abcdef`;
      const report = { leaseEpoch, status: "waiting_reconcile" as const,
        stageKey: "building_resolve_timeline", reasonCode, receiptDigest: null };
      await expect(status.appendProgress(agent, job.jobId, {
        ...report, partialProjectName: "/private/Project",
      })).rejects.toMatchObject({ code: "invalid_build_request", status: 400 });
      if (reasonCode === "stopped_partway") {
        await expect(status.appendProgress(agent, job.jobId, {
          ...report, partialProjectName: `VERA Delivery ${randomUUID()} 123456abcdef`,
        })).rejects.toMatchObject({ code: "invalid_build_request", status: 400 });
        await status.appendProgress(agent, job.jobId, { ...report, partialProjectName });
      } else await status.appendProgress(agent, job.jobId, report);
      const reopened = h.status();
      const producer = await reopened.get(h.projectId, h.producer, job.jobId);
      const recovery = { canRetrySameRequest: false, requiresNewProjectName, inspectResolveFirst };
      expect(producer).toMatchObject({
        status: report.status, reasonCode, evidence: [], recovery,
      });
      const display = await reopened.latestDisplay(h.projectId, h.producer);
      expect(display).toMatchObject({ jobId: job.jobId, status: report.status, reasonCode, recovery });
      expect(display?.partialProjectName).toBe(reasonCode === "stopped_partway" ? partialProjectName : undefined);
      expect("partialProjectName" in producer ? producer.partialProjectName : undefined)
        .toBe(reasonCode === "stopped_partway" ? partialProjectName : undefined);
      expect(producer.events.at(-1)).toMatchObject({ reasonCode, evidenceKind: "untrusted_report" });
      await expect(h.submissions.resume(h.projectId, h.producer, job.jobId))
        .rejects.toMatchObject({ code: "invalid_transition", status: 409 });
      for (const reader of [h.editor, h.viewer]) {
        const view = await reopened.get(h.projectId, reader, job.jobId);
        expect(view).toMatchObject({ status: report.status, reasonCode: "local_stage_unverified", evidence: [] });
        expect(view).not.toHaveProperty("recovery");
        expect(view).not.toHaveProperty("partialProjectName");
        expect(view.events.at(-1)?.reasonCode).toBe("local_stage_unverified");
        const readerDisplay = await reopened.latestDisplay(h.projectId, reader);
        expect(readerDisplay).toMatchObject({ jobId: job.jobId, status: report.status });
        expect(readerDisplay).not.toHaveProperty("reasonCode");
        expect(readerDisplay).not.toHaveProperty("recovery");
        expect(readerDisplay).not.toHaveProperty("partialProjectName");
      }
    }
  });

  it.each([false, true])("reconciles a lost terminal report after expiry (expiry persisted: %s)", async (readExpiry) => {
    const h = await buildHarness();
    const agent = await h.pair(["studio_readback_v1"]);
    const otherAgent = await h.pair(["studio_readback_v1"]);
    const status = h.status();
    const job = await h.submissions.submit(h.projectId, h.producer, h.intent([], { mode: "studio" }));
    const { leaseEpoch } = await status.claim(agent, job.jobId);
    const stage = { leaseEpoch, stageKey: "building_resolve_timeline", receiptDigest: null };
    await status.appendProgress(agent, job.jobId, { ...stage, status: "running", reasonCode: null });
    const partialProjectName = `VERA Delivery ${job.jobId} 123456abcdef`;
    const report = { ...stage, status: "waiting_reconcile" as const, reasonCode: "stopped_partway", partialProjectName };
    h.clock.ms += 60_000;
    const restarted = h.status();
    if (readExpiry) {
      const expired = await restarted.get(h.projectId, h.producer, job.jobId);
      expect(expired).toMatchObject({ status: "waiting_reconcile", reasonCode: "lease_expired" });
      expect(expired).not.toHaveProperty("recovery");
    }
    await expect(restarted.appendProgress(otherAgent, job.jobId, report))
      .rejects.toMatchObject({ code: "lease_conflict" });
    await expect(restarted.appendProgress(agent, job.jobId, { ...report, leaseEpoch: leaseEpoch + 1 }))
      .rejects.toMatchObject({ code: "lease_conflict" });
    await expect(restarted.appendProgress(agent, job.jobId, {
      ...stage, status: "waiting_reconcile", reasonCode: "local_stage_unverified",
    })).rejects.toMatchObject({ code: "lease_conflict" });
    await restarted.appendProgress(agent, job.jobId, report);
    const jobView = await restarted.get(h.projectId, h.producer, job.jobId);
    expect(jobView).toMatchObject({
      status: "waiting_reconcile", reasonCode: "stopped_partway", partialProjectName, evidence: [],
      recovery: { canRetrySameRequest: false, requiresNewProjectName: true, inspectResolveFirst: true },
    });
    expect(jobView.events.at(-1)).toMatchObject({ reasonCode: "stopped_partway", evidenceKind: "untrusted_report" });
    await expect(restarted.frozenForAgent(agent, job.jobId, leaseEpoch))
      .rejects.toMatchObject({ code: "lease_conflict" });
    await expect(restarted.appendProgress(agent, job.jobId, { ...stage, status: "running", reasonCode: null }))
      .rejects.toMatchObject({ code: "lease_conflict" });
    await expect(restarted.inspectEvidence(agent, job.jobId, leaseEpoch, stage.stageKey, d("proof")))
      .rejects.toMatchObject({ code: "lease_conflict" });
    await expect(restarted.claim(agent, job.jobId)).rejects.toMatchObject({ code: "invalid_transition" });
  });

  it("appends inspected synthetic evidence without elevating it to native proof", async () => {
    const h = await buildHarness();
    const job = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const agent = await h.pair();
    await h.status().claim(agent, job.jobId);
    const inspector: IndependentEvidenceInspector = {
      inspect: async (_db, projectId, jobId, stageKey, receiptDigest) => {
        if (projectId !== h.projectId || jobId !== job.jobId) return null;
        return { kind: "synthetic", stageKey, receiptDigest,
          outputDigest: d("output"), verificationDigest: d("independently inspected synthetic fixture") };
      },
    };
    const inspected = h.status(inspector);
    await inspected.appendProgress(agent, job.jobId, { leaseEpoch: 1, status: "running",
      stageKey: "compile", receiptDigest: d("receipt"), reasonCode: null });
    await inspected.inspectEvidence(agent, job.jobId, 1, "compile", d("receipt"));
    const restarted = new ProjectBuildStatusService(h.pool, h.auth, h.agents, h.sources, h.now);
    const result = await restarted.get(h.projectId, h.viewer, job.jobId);
    expect(result.status).toBe("running");
    expect(result.events.at(-1)?.evidenceKind).toBe("synthetic");
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0]).toMatchObject({
      stage_key: "compile", evidence_kind: "synthetic", output_digest: d("output"),
    });
    await expect(h.db.query("UPDATE stt_build_evidence SET evidence_kind='native_readback'"))
      .rejects.toThrow("append-only");
    await expect(h.db.query("DELETE FROM stt_build_events")).rejects.toThrow("append-only");
  });

  it("holds agent work after submitter role revocation, expires lease and preserves partials", async () => {
    const h = await buildHarness();
    const job = await h.submissions.submit(h.projectId, h.editor, h.intent());
    const agent = await h.pair();
    await h.status().claim(agent, job.jobId);
    await h.status().appendProgress(agent, job.jobId, {
      leaseEpoch: 1, status: "running", stageKey: "compile",
      receiptDigest: d("partial"), reasonCode: null,
    });
    await h.db.query("UPDATE vera_project_members SET active=false WHERE project_id=$1 AND actor_id=$2",
      [h.projectId, h.editor.principalId]);
    await expect(h.status().frozenForAgent(agent, job.jobId, 1))
      .rejects.toMatchObject({ status: 403 });
    await expect(h.status().appendProgress(agent, job.jobId, {
      leaseEpoch: 1, status: "failed", stageKey: "compile",
      receiptDigest: null, reasonCode: "aborted",
    })).rejects.toMatchObject({ status: 403 });
    const view = await h.status().get(h.projectId, h.viewer, job.jobId);
    expect(view.events.map((e) => e.status)).toEqual(["queued", "leased", "running"]);
    expect(view.status).toBe("running");
    await expect(h.status().cancel(h.projectId, h.viewer, job.jobId))
      .rejects.toMatchObject({ status: 403 });
  });

  it("allows authorized cancellation but never automatically replays an in-flight effect", async () => {
    const h = await buildHarness();
    const queued = await h.submissions.submit(h.projectId, h.producer, h.intent());
    expect(await h.status().cancel(h.projectId, h.producer, queued.jobId)).toBe("cancelled");
    const running = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const agent = await h.pair();
    await h.status().claim(agent, running.jobId);
    expect(await h.status().cancel(h.projectId, h.producer, running.jobId)).toBe("waiting_reconcile");
    const view = await h.status().get(h.projectId, h.viewer, running.jobId);
    expect(view.events.map((e) => e.status)).toEqual(["queued", "leased", "waiting_reconcile"]);
    await expect(h.status().frozenForAgent(agent, running.jobId, 1))
      .rejects.toMatchObject({ status: 409 });
    await expect(h.submissions.resume(h.projectId, h.producer, running.jobId))
      .rejects.toMatchObject({ status: 409 });
    const uncertain = await h.submissions.submit(h.projectId, h.producer, h.intent());
    await h.status().claim(agent, uncertain.jobId);
    await h.status().appendProgress(agent, uncertain.jobId, {
      leaseEpoch: 1, status: "needs_action", stageKey: "compile",
      receiptDigest: d("partial-native-effect"), reasonCode: "uncertain_effect",
    });
    await expect(h.submissions.resume(h.projectId, h.producer, uncertain.jobId))
      .rejects.toMatchObject({ code: "invalid_transition", status: 409 });
    expect((await h.status().get(h.projectId, h.viewer, uncertain.jobId)).status)
      .toBe("needs_action");
  });

  it("does not make a missing countdown retryable after a build stage has started", async () => {
    const h = await buildHarness();
    const job = await h.submissions.submit(h.projectId, h.producer, h.intent());
    const agent = await h.pair();
    const status = h.status();
    const { leaseEpoch } = await status.claim(agent, job.jobId);
    await status.appendProgress(agent, job.jobId, { leaseEpoch, status: "running",
      stageKey: "compiling", receiptDigest: null, reasonCode: null });
    await status.appendProgress(agent, job.jobId, { leaseEpoch, status: "needs_action",
      stageKey: "transport", receiptDigest: null, reasonCode: "countdown_unavailable" });
    expect(await status.get(h.projectId, h.viewer, job.jobId)).toMatchObject({
      status: "needs_action", reasonCode: "countdown_unavailable",
    });
    await expect(h.submissions.resume(h.projectId, h.producer, job.jobId))
      .rejects.toMatchObject({ code: "invalid_transition", status: 409 });
  });
});

describe("Swish on the Resolve version a computer last reported (#2557)", () => {
  it("asks for a named Cut unless this computer was checked in the tested version", async () => {
    const h = await buildHarness({ anchoredDocument: true });
    const agent = await h.pair(["studio_readback_v1"]);
    const status = h.status();
    const start = async (extras: Parameters<typeof h.intent>[1] = {}) => {
      const job = await h.submissions.submit(h.projectId, h.producer, h.intent([], { mode: "studio", ...extras }));
      const lease = await status.claim(agent, job.jobId);
      return async () => (await status.frozenForAgent(agent, job.jobId, lease.leaseEpoch)).missingResolveTransitions;
    };
    // A script with no Swish says nothing about it.
    expect(await (await start())()).toBeUndefined();

    const first = h.document.activeDraft.blocks[0]!;
    if (first.type !== "narration") throw new Error("fixture requires a narration row");
    // The same row again, with every identity of its own.
    const ids = new Map<string, string>();
    const second = JSON.parse(JSON.stringify(first).replace(/"(id|payloadId)":"([^"]+)"/gu, (_, key: string, old: string) => {
      if (!ids.has(old)) ids.set(old, randomUUID());
      return `"${key}":"${ids.get(old)!}"`;
    })) as typeof first;
    second.orderKey = "b0";
    const saved = await h.documents.putDocument(h.projectId, h.producer, { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, activeDraft: { ...h.document.activeDraft, blocks: [first, second] },
        rowTransitions: [{ id: randomUUID(), fromRowId: first.id, toRowId: second.id, effect: "Swish", state: "active",
          settings: { durationFrames: 16, alignment: "center" } }] } });
    const missing = await start({ expectedRevision: saved.revision, expectedDigest: saved.digest });
    expect(await missing()).toEqual(["Swish"]);
    await h.db.query("INSERT INTO stt_resolve_computers(project_id,agent_id,last_attempt_at,last_attempt_outcome,last_check_at,edition,resolve_version) " +
      "SELECT project_id,id,now(),'checked',now(),'studio','21.2.0.6' FROM stt_project_build_agents WHERE project_id=$1", [h.projectId]);
    expect(await missing()).toEqual(["Swish"]);
    await h.db.query("UPDATE stt_resolve_computers SET resolve_version='21.2.1.7' WHERE project_id=$1", [h.projectId]);
    expect(await missing()).toBeUndefined();
  });
});
