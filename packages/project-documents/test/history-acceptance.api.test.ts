import { randomUUID } from "node:crypto";

import type { SuiteIdentityPort } from "@vera/project-authorization";
import { expect, it } from "vitest";

import { createProjectApiHandler } from "../src/api.js";
import type {
  CheckpointCreateReceipt, CheckpointPage, CheckpointSummary,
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
    async function send<T>(path: string, method: string, actor: Actor,
      status: number, payload?: unknown): Promise<T> {
      const response = await api(new Request("https://local.stt.test/v1/projects" + path, {
        method,
        headers: {
          "X-Test-Suite-Identity": actor,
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

    const second = await put("owner", 1, "Producer revision");
    expect(second).toMatchObject({ projectId: initial.projectId, revision: 2, duplicateDelivery: false });
    expect(second.digest).not.toBe(first.digest);
    expect(await head()).toEqual({
      projectId: initial.projectId, revision: 2, digest: second.digest,
      document: { ...initial.document, title: "Producer revision" },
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
  } finally {
    await h.db.close();
  }
}, 90_000);
