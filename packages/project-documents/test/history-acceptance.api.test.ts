import { randomUUID } from "node:crypto";

import type { SuiteIdentityPort } from "@vera/project-authorization";
import { expect, it } from "vitest";

import { createProjectApiHandler } from "../src/api.js";
import type {
  CheckpointApprovalReceipt, CheckpointCreateReceipt, CheckpointPage, CheckpointSummary,
  CheckpointView, DocumentHistoryPage, DocumentRevisionView, DocumentView,
  MutationReceipt,
} from "../src/service.js";
import { harness, initialProject } from "./helpers.js";

type Actor = "owner" | "editor" | "viewer";

// Test-only trusted identity adapter; never accept this header in production.
const identity: SuiteIdentityPort = {
  authenticate: (req) => {
    const subject = req.headers.get("X-Test-Suite-Identity");
    return subject
      ? Promise.resolve({ issuer: "https://trusted.suite.test", subject })
      : Promise.reject(new Error("unverified"));
  },
};

function assertIso(value: string) {
  expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/u);
  expect(new Date(value).toISOString()).toBe(value);
}

it("proves attributed history and checkpoint invariants through the public API", async () => {
  const h = await harness();
  try {
    const api = createProjectApiHandler({
      identity, authorization: h.auth, documents: h.service,
    });
    async function send<T>(path: string, method: string, actor: Actor | "nonmember" | null,
      status: number, payload?: unknown): Promise<T> {
      const response = await api(new Request("https://local.stt.test/v1/projects" + path, {
        method,
        headers: {
          ...(actor === null ? {} : { "X-Test-Suite-Identity": actor }),
          ...(payload === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      }));
      expect(response.status, method + " " + path + " as " + actor).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
      return await response.json() as T;
    }

    const initial = initialProject();
    const id = "/" + initial.projectId;
    const createdProject = await send<{ documentRevision: number; documentDigest: string }>(
      "", "POST", "owner", 201, initial);
    expect(createdProject.documentRevision).toBe(0);
    await send(id + "/members/" + h.editor.principalId, "PATCH", "owner", 200, { role: "editor" });
    await send(id + "/members/" + h.viewer.principalId, "PATCH", "owner", 200, { role: "viewer" });
    for (const [actor, principal, role] of [
      ["owner", h.owner, "producer"], ["editor", h.editor, "editor"], ["viewer", h.viewer, "viewer"],
    ] as const) {
      expect(await send(id + "/access", "GET", actor, 200))
        .toMatchObject({ actorId: principal.principalId, role });
    }

    const head = (actor: Actor = "viewer") =>
      send<DocumentView>(id + "/document", "GET", actor, 200);
    const detail = (revision: number, actor: Actor = "viewer") =>
      send<DocumentRevisionView>(id + "/history/" + revision, "GET", actor, 200);
    const history = (actor: Actor = "viewer") =>
      send<DocumentHistoryPage>(id + "/history?limit=100", "GET", actor, 200);
    const list = () => send<CheckpointPage>(id + "/checkpoints", "GET", "viewer", 200);
    const put = async (actor: Actor, expectedRevision: number, title: string) => {
      const clientMutationId = randomUUID();
      const receipt = await send<MutationReceipt>(id + "/document", "PUT", actor, 200, {
        expectedRevision, clientMutationId,
        document: { ...initial.document, title },
      });
      expect(receipt.clientMutationId).toBe(clientMutationId);
      return receipt;
    };

    const genesis = await detail(0);
    const first = await put("editor", 0, "Editor revision");
    expect(first).toMatchObject({ projectId: initial.projectId, revision: 1, duplicateDelivery: false });
    const source = await detail(1);
    expect(source.document).toEqual({ ...initial.document, title: "Editor revision" });
    expect(source.digest).toBe(first.digest);
    expect(first.digest).not.toBe(createdProject.documentDigest);
    // Select historical bytes while the saved head is already different.
    const second = await put("owner", 1, "Producer revision");
    expect(second).toMatchObject({ projectId: initial.projectId, revision: 2, duplicateDelivery: false });
    expect(second.digest).not.toBe(first.digest);
    expect(await head()).toEqual({
      projectId: initial.projectId, revision: 2, digest: second.digest,
      document: { ...initial.document, title: "Producer revision" },
    });
    const checkpointId = randomUUID();
    const path = id + "/checkpoints/" + checkpointId;
    const checkpoint = () => send<CheckpointView>(path, "GET", "viewer", 200);
    const create = { checkpointId, clientMutationId: randomUUID(), name: "Frozen editor revision", sourceRevision: 1 };
    const created = await send<CheckpointCreateReceipt>(id + "/checkpoints", "POST", "editor", 201, create);
    const frozen = await checkpoint();
    expect(frozen).toEqual({
      projectId: initial.projectId, checkpointId, name: create.name, sourceRevision: 1,
      sourceDigest: first.digest, documentId: initial.document.id, document: source.document,
      createdBy: h.editor.principalId, createdAt: created.createdAt, approval: null,
    });
    assertIso(frozen.createdAt);
    expect(created).toEqual({ ...frozen, clientMutationId: create.clientMutationId, duplicateDelivery: false });
    const summary: CheckpointSummary = {
      checkpointId, name: create.name, sourceRevision: 1, sourceDigest: first.digest,
      documentId: initial.document.id, createdBy: h.editor.principalId,
      createdAt: frozen.createdAt, approval: null,
    };
    expect(await list()).toEqual({
      projectId: initial.projectId, checkpoints: [summary], nextBeforeCheckpointId: null,
    });

    const firstPage = await send<DocumentHistoryPage>(id + "/history?limit=2", "GET", "viewer", 200);
    expect(firstPage.projectId).toBe(initial.projectId);
    expect(firstPage.revisions.map((r) => r.revision)).toEqual([2, 1]);
    expect(firstPage.nextBeforeRevision).toBe(1);
    const nextPath = id + "/history?limit=2&beforeRevision=" + firstPage.nextBeforeRevision;
    const lastPage = await send<DocumentHistoryPage>(nextPath, "GET", "viewer", 200);
    expect(lastPage.projectId).toBe(initial.projectId);
    expect(lastPage.revisions.map((r) => r.revision)).toEqual([0]);
    expect(lastPage.nextBeforeRevision).toBeNull();
    const revisions = [...firstPage.revisions, ...lastPage.revisions];
    expect(revisions.map((r) => r.actorId)).toEqual([
      h.owner.principalId, h.editor.principalId, h.owner.principalId,
    ]);
    expect(revisions.map((r) => r.expectedRevision)).toEqual([1, 0, null]);
    expect(revisions.map((r) => r.clientMutationId)).toEqual([
      second.clientMutationId, first.clientMutationId, initial.clientRequestId,
    ]);
    expect(revisions.map((r) => r.digest)).toEqual([second.digest, first.digest, createdProject.documentDigest]);
    expect(revisions.map((r) => r.restoreOrigin)).toEqual([null, null, null]);
    for (const r of revisions) assertIso(r.createdAt);
    const oldDetails = [await detail(2), await detail(1), await detail(0)];
    expect(oldDetails.map((r) => r.attribution)).toEqual(revisions);
    expect(oldDetails).toEqual([
      { projectId: initial.projectId, revision: 2, digest: second.digest,
        document: { ...initial.document, title: "Producer revision" }, attribution: revisions[0] },
      source,
      { projectId: initial.projectId, revision: 0, digest: createdProject.documentDigest,
        document: initial.document, attribution: revisions[2] },
    ]);
    expect(await detail(2, "editor")).toEqual(oldDetails[0]);
    expect(await detail(1, "owner")).toEqual(source);
    expect(oldDetails[2]).toEqual(genesis);
    expect(await detail(0, "editor")).toEqual(genesis);
    expect(await send(id + "/history?limit=2", "GET", "editor", 200)).toEqual(firstPage);
    expect(await send(nextPath, "GET", "owner", 200)).toEqual(lastPage);
    expect(await history()).toEqual({
      projectId: initial.projectId, revisions, nextBeforeRevision: null,
    });

    expect(await checkpoint()).toEqual(frozen);
    const replay = await send<CheckpointCreateReceipt>(id + "/checkpoints", "POST", "editor", 200, create);
    expect(replay).toEqual({ ...created, duplicateDelivery: true });
    expect(await list()).toEqual({
      projectId: initial.projectId, checkpoints: [summary], nextBeforeCheckpointId: null,
    });
    expect(await checkpoint()).toEqual(frozen);
    expect(await head()).toEqual({
      projectId: initial.projectId, revision: 2, digest: second.digest,
      document: { ...initial.document, title: "Producer revision" },
    });
    expect(await history()).toEqual({
      projectId: initial.projectId, revisions, nextBeforeRevision: null,
    });

    const baselineHead = await head();
    const baselineHistory = await history();
    const baselineList = await list();
    const approval = { clientMutationId: randomUUID() };
    const deniedRestore = { expectedRevision: 2, clientMutationId: randomUUID() };
    expect(await send(id + "/checkpoints", "POST", "viewer", 403, {
      ...create, checkpointId: randomUUID(), clientMutationId: randomUUID(), name: "Viewer forbidden",
    })).toEqual({ error: "action_not_allowed" });
    expect(await send(path + "/approve", "POST", "editor", 403, approval))
      .toEqual({ error: "action_not_allowed" });
    expect(await send(path + "/approve", "POST", "viewer", 403, approval))
      .toEqual({ error: "action_not_allowed" });
    expect(await send(path + "/restore", "POST", "viewer", 403, deniedRestore))
      .toEqual({ error: "action_not_allowed" });
    expect(await head()).toEqual(baselineHead);
    expect(await history()).toEqual(baselineHistory);
    expect(await list()).toEqual(baselineList);
    expect(await checkpoint()).toEqual(frozen);
    for (const before of oldDetails) expect(await detail(before.revision)).toEqual(before);

    const approved = await send<CheckpointApprovalReceipt>(path + "/approve", "POST", "owner", 201, approval);
    expect(approved).toEqual({
      projectId: initial.projectId, checkpointId, clientMutationId: approval.clientMutationId,
      approvedBy: h.owner.principalId, approvedAt: approved.approvedAt, duplicateDelivery: false,
    });
    assertIso(approved.approvedAt);
    const label = { approvedBy: h.owner.principalId, approvedAt: approved.approvedAt };
    const approvedCheckpoint = { ...frozen, approval: label };
    const approvedList = {
      ...baselineList, checkpoints: [{ ...summary, approval: label }],
    };
    expect(await checkpoint()).toEqual(approvedCheckpoint);
    expect(await list()).toEqual(approvedList);
    expect(await send(path + "/approve", "POST", "owner", 200, approval))
      .toEqual({ ...approved, duplicateDelivery: true });
    expect(await send(id + "/checkpoints", "POST", "editor", 200, create))
      .toEqual({ ...created, duplicateDelivery: true });
    await send(id + "/checkpoints", "POST", "viewer", 403, create);
    expect(await send(path + "/approve", "POST", "viewer", 403, approval))
      .toEqual({ error: "action_not_allowed" });
    expect(await checkpoint()).toEqual(approvedCheckpoint);
    expect(await list()).toEqual(approvedList);
    expect(await history()).toEqual(baselineHistory);
    expect(await head()).toEqual(baselineHead);

    const secondCheckpointId = randomUUID();
    await send(id + "/checkpoints", "POST", "editor", 201, {
      checkpointId: secondCheckpointId, clientMutationId: randomUUID(),
      name: "Saved producer revision", sourceRevision: 2,
    });
    const secondPath = id + "/checkpoints/" + secondCheckpointId;
    const secondSnapshot = await send<CheckpointView>(secondPath, "GET", "viewer", 200);
    const compare = path + "/compare";
    expect(await send(compare, "GET", "nonmember", 403)).toEqual({ error: "action_not_allowed" });
    expect(await send(compare, "GET", null, 401)).toEqual({ error: "authentication_required" });
    const comparison = await send(compare, "GET", "viewer", 200);
    expect(comparison).toMatchObject({
      from: { checkpointId, name: create.name, sourceRevision: 1, sourceDigest: first.digest },
      to: { revision: 2, digest: second.digest },
      changes: [{ surface: "document", kind: "modified", fields: ["title"],
        before: { value: { title: "Editor revision" } }, after: { value: { title: "Producer revision" } } }],
    });
    expect(await send(secondPath + "/compare", "GET", "viewer", 200)).toMatchObject({
      from: { checkpointId: secondCheckpointId, name: "Saved producer revision", sourceRevision: 2 },
      to: { revision: 2, digest: second.digest }, changes: [],
    });
    expect(await send(compare, "GET", "viewer", 200)).toEqual(comparison);
    expect(await send(id + "/checkpoints/" + randomUUID() + "/compare", "GET", "viewer", 404))
      .toEqual({ error: "not_found" });
    expect(await head()).toEqual(baselineHead);
    expect(await history()).toEqual(baselineHistory);
    expect(await checkpoint()).toEqual(approvedCheckpoint);
    expect(await send(secondPath, "GET", "viewer", 200)).toEqual(secondSnapshot);

    const secondSummary: CheckpointSummary = {
      checkpointId: secondSnapshot.checkpointId, name: secondSnapshot.name,
      sourceRevision: secondSnapshot.sourceRevision, sourceDigest: secondSnapshot.sourceDigest,
      documentId: secondSnapshot.documentId, createdBy: secondSnapshot.createdBy,
      createdAt: secondSnapshot.createdAt, approval: null,
    };
    const savedList = {
      ...approvedList,
      checkpoints: [secondSummary, ...approvedList.checkpoints]
        .sort((a, b) => b.checkpointId.localeCompare(a.checkpointId)),
    };

    async function restoreAs(actor: "owner" | "editor", actorId: string, expectedRevision: number) {
      const input = { expectedRevision, clientMutationId: randomUUID() };
      const receipt = await send<MutationReceipt>(path + "/restore", "POST", actor, 200, input);
      expect(receipt).toEqual({
        projectId: initial.projectId, revision: expectedRevision + 1,
        clientMutationId: input.clientMutationId, digest: frozen.sourceDigest, duplicateDelivery: false,
      });
      expect(await head()).toEqual({
        projectId: initial.projectId, revision: expectedRevision + 1,
        digest: frozen.sourceDigest, document: frozen.document,
      });
      const restored = await detail(receipt.revision);
      expect(restored.document).toEqual(frozen.document);
      expect(restored.digest).toBe(frozen.sourceDigest);
      expect(restored.attribution).toEqual({
        revision: expectedRevision + 1, expectedRevision, actorId,
        clientMutationId: input.clientMutationId, digest: frozen.sourceDigest,
        createdAt: restored.attribution.createdAt,
        restoreOrigin: { checkpointId, sourceRevision: 1, sourceDigest: frozen.sourceDigest },
      });
      assertIso(restored.attribution.createdAt);
      expect(await checkpoint()).toEqual(approvedCheckpoint);
      expect(await list()).toEqual(savedList);
      return { receipt, input, restored };
    }
    const restored = await restoreAs("editor", h.editor.principalId, 2);
    const afterRestore = await history();
    expect(afterRestore.revisions).toEqual([restored.restored.attribution, ...revisions]);
    for (const before of oldDetails) expect(await detail(before.revision)).toEqual(before);
    const afterHead = await head();
    expect(await send(path + "/restore", "POST", "editor", 409, {
      expectedRevision: 2, clientMutationId: randomUUID(),
    })).toEqual({ error: "version_conflict", currentRevision: 3, currentDigest: frozen.sourceDigest });
    expect(await head()).toEqual(afterHead);
    expect(await history()).toEqual(afterRestore);
    expect(await checkpoint()).toEqual(approvedCheckpoint);
    expect(await list()).toEqual(savedList);
    expect(await send(path + "/restore", "POST", "editor", 200, restored.input))
      .toEqual({ ...restored.receipt, duplicateDelivery: true });
    await send(path + "/restore", "POST", "viewer", 403, {
      expectedRevision: 3, clientMutationId: randomUUID(),
    });
    expect(await head()).toEqual(afterHead);
    expect(await history()).toEqual(afterRestore);
    expect(await checkpoint()).toEqual(approvedCheckpoint);
    expect(await list()).toEqual(savedList);
    expect(await detail(3)).toEqual(restored.restored);
    for (const before of oldDetails) expect(await detail(before.revision)).toEqual(before);

    const later = await put("owner", 3, "Another edit after restore");
    expect(later.revision).toBe(4);
    expect(await send(compare, "GET", "viewer", 200)).toMatchObject({
      to: { revision: 4, digest: later.digest },
    });
    expect(await send(secondPath + "/compare", "GET", "viewer", 200)).toMatchObject({
      from: { sourceRevision: 2, sourceDigest: second.digest },
      to: { revision: 4, digest: later.digest },
    });
    expect(comparison).toMatchObject({ to: { revision: 2, digest: second.digest } });
    const laterDetail = await detail(4);
    expect(laterDetail.document.title).toBe("Another edit after restore");
    expect(later.digest).not.toBe(frozen.sourceDigest);
    expect(laterDetail.attribution).toMatchObject({
      actorId: h.owner.principalId, expectedRevision: 3, clientMutationId: later.clientMutationId,
      digest: later.digest, restoreOrigin: null,
    });
    const laterHead = await head();
    const laterHistory = await history();
    expect(laterHead).toEqual({
      projectId: initial.projectId, revision: 4, digest: later.digest,
      document: laterDetail.document,
    });
    // A fresh stale request must not restore over a divergent saved head,
    // even if the API reports the expected conflict response.
    expect(await send(path + "/restore", "POST", "editor", 409, {
      expectedRevision: 3, clientMutationId: randomUUID(),
    })).toEqual({ error: "version_conflict", currentRevision: 4, currentDigest: later.digest });
    expect(await head()).toEqual(laterHead);
    expect(await history()).toEqual(laterHistory);
    expect(await detail(4)).toEqual(laterDetail);
    expect(await checkpoint()).toEqual(approvedCheckpoint);
    expect(await list()).toEqual(savedList);
    // An old restore receipt must not roll back an intervening edit.
    expect(await send(path + "/restore", "POST", "editor", 200, restored.input))
      .toEqual({ ...restored.receipt, duplicateDelivery: true });
    expect(await send(path + "/restore", "POST", "editor", 409, {
      ...restored.input, expectedRevision: 4,
    })).toEqual({ error: "idempotency_conflict" });
    expect(await head()).toEqual(laterHead);
    expect(await history()).toEqual(laterHistory);
    expect(await checkpoint()).toEqual(approvedCheckpoint);
    expect(await list()).toEqual(savedList);
    const ownerRestore = await restoreAs("owner", h.owner.principalId, 4);
    const finalHistory = await history();
    expect(finalHistory.revisions).toEqual([
      ownerRestore.restored.attribution, laterDetail.attribution, ...afterRestore.revisions,
    ]);
    expect(finalHistory.nextBeforeRevision).toBeNull();
    for (const before of [...oldDetails, restored.restored, laterDetail]) {
      expect(await detail(before.revision)).toEqual(before);
    }

    expect(await send(path + "/restore", "POST", "owner", 200, ownerRestore.input))
      .toEqual({ ...ownerRestore.receipt, duplicateDelivery: true });
    expect(await send(path + "/approve", "POST", "owner", 200, approval))
      .toEqual({ ...approved, duplicateDelivery: true });
    expect(await send(id + "/checkpoints", "POST", "editor", 200, create))
      .toEqual({ ...created, duplicateDelivery: true });
    expect(await detail(5)).toEqual(ownerRestore.restored);
    expect(await history()).toEqual(finalHistory);

    // Authorize the caller on the OTHER project, so this exercises scoped
    // checkpoint lookup rather than merely denying project membership.
    const other = initialProject();
    const otherId = "/" + other.projectId;
    await send("", "POST", "owner", 201, other);
    expect(await send(otherId + "/access", "GET", "owner", 200))
      .toMatchObject({ actorId: h.owner.principalId, role: "producer" });
    const otherHead = await send<DocumentView>(otherId + "/document", "GET", "owner", 200);
    const otherHistory = await send<DocumentHistoryPage>(otherId + "/history", "GET", "owner", 200);
    const otherList = await send<CheckpointPage>(otherId + "/checkpoints", "GET", "owner", 200);
    expect(otherHead.revision).toBe(0);
    expect(otherList.checkpoints).toEqual([]);
    const wrong = otherId + "/checkpoints/" + checkpointId;
    expect(await send(wrong, "GET", "owner", 404)).toEqual({ error: "not_found" });
    expect(await send(wrong + "/compare", "GET", "owner", 404)).toEqual({ error: "not_found" });
    expect(await send(wrong + "/approve", "POST", "owner", 404, { clientMutationId: randomUUID() }))
      .toEqual({ error: "not_found" });
    expect(await send(wrong + "/restore", "POST", "owner", 404, {
      expectedRevision: otherHead.revision, clientMutationId: randomUUID(),
    })).toEqual({ error: "not_found" });
    expect(await send(otherId + "/document", "GET", "owner", 200)).toEqual(otherHead);
    expect(await send(otherId + "/history", "GET", "owner", 200)).toEqual(otherHistory);
    expect(await send(otherId + "/checkpoints", "GET", "owner", 200)).toEqual(otherList);
    expect(await history()).toEqual(finalHistory);
    for (const before of [...oldDetails, restored.restored, laterDetail, ownerRestore.restored]) {
      expect(await detail(before.revision)).toEqual(before);
    }
    expect(await checkpoint()).toEqual(approvedCheckpoint);
    expect(await list()).toEqual(savedList);
    expect(await head()).toEqual({
      projectId: initial.projectId, revision: 5, digest: frozen.sourceDigest, document: frozen.document,
    });
    // A divergent head row cannot be presented as the verified saved revision.
    await h.db.query("UPDATE stt_document_heads SET document_json=$2 WHERE project_id=$1",
      [initial.projectId, JSON.stringify(initial.document)]);
    expect(await send(compare, "GET", "viewer", 503)).toEqual({ error: "service_unavailable" });
  } finally {
    await h.db.close();
  }
}, 90_000);
