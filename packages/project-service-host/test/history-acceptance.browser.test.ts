import { randomUUID } from "node:crypto";
import type {
  CheckpointApprovalReceipt, CheckpointCreateReceipt, CheckpointPage, CheckpointView,
  DocumentHistoryPage, DocumentRevisionView, DocumentView,
} from "@vera/project-documents";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
type Actor = "owner" | "editor" | "viewer";
const roles = ["owner", "editor", "viewer"] as const;
const projectPath = (h: Fixture) => "/authoring/projects/" + h.projectId;

async function send<T>(h: Fixture, who: Actor | "outsider", suffix: string, status = 200, body?: object): Promise<T> {
  const response = await h.request(projectPath(h) + suffix, who, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  expect(response.status, who + " " + suffix).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return await response.json() as T;
}

function assertIso(value: string) {
  expect(new Date(value).toISOString()).toBe(value);
}

// Real saved revisions, before any browser presence creates a live room.
// These are fixture edits via the document service, not account UI edits.
async function seedHistory(h: Fixture) {
  const head = () => send<DocumentView>(h, "viewer", "/document");
  const initial = await head();
  expect(initial.revision).toBe(0);
  expect(initial.document).toEqual(h.document);
  const genesis = await send<DocumentRevisionView>(h, "viewer", "/history/0");
  expect(genesis.attribution).toMatchObject({
    revision: 0, expectedRevision: null, actorId: h.actors.owner!.principalId,
    digest: initial.digest, restoreOrigin: null,
  });
  assertIso(genesis.attribution.createdAt);
  const details = [genesis];
  let saved = initial;
  async function edit(who: "owner" | "editor", title: string) {
    const document = { ...saved.document, title };
    const clientMutationId = randomUUID();
    const receipt = await h.documents.putDocument(h.projectId, h.actors[who]!, {
      expectedRevision: saved.revision, clientMutationId, document,
    });
    expect(receipt).toMatchObject({
      projectId: h.projectId, revision: saved.revision + 1, clientMutationId, duplicateDelivery: false,
    });
    expect(receipt.digest).not.toBe(saved.digest);
    const detail = await send<DocumentRevisionView>(h, who, "/history/" + receipt.revision);
    expect(detail).toEqual({
      projectId: h.projectId, revision: receipt.revision, digest: receipt.digest, document,
      attribution: {
        revision: receipt.revision, expectedRevision: saved.revision, actorId: h.actors[who]!.principalId,
        clientMutationId, digest: receipt.digest, createdAt: detail.attribution.createdAt, restoreOrigin: null,
      },
    });
    assertIso(detail.attribution.createdAt);
    saved = { projectId: h.projectId, revision: receipt.revision, digest: receipt.digest, document };
    details.push(detail);
  }
  for (let i = 1; i <= 20; i++) {
    await edit(i % 2 ? "editor" : "owner", "Integrated history revision " + i);
  }
  const source = await send<DocumentView>(h, "editor", "/document");
  expect(source).toEqual(saved);
  const body = {
    checkpointId: randomUUID(), clientMutationId: randomUUID(),
    name: "Integrated saved cut", sourceRevision: source.revision,
  };
  const denied = { ...body, checkpointId: randomUUID(), clientMutationId: randomUUID() };
  expect(await send(h, "viewer", "/checkpoints", 403, denied)).toEqual({ error: "action_not_allowed" });
  expect(await send<CheckpointPage>(h, "viewer", "/checkpoints")).toEqual({
    projectId: h.projectId, checkpoints: [], nextBeforeCheckpointId: null,
  });
  const created = await send<CheckpointCreateReceipt>(h, "editor", "/checkpoints", 201, body);
  const frozen: CheckpointView = {
    projectId: h.projectId, checkpointId: body.checkpointId, name: body.name,
    sourceRevision: source.revision, sourceDigest: source.digest, documentId: source.document.id,
    document: source.document, createdBy: h.actors.editor!.principalId, createdAt: created.createdAt, approval: null,
  };
  assertIso(frozen.createdAt);
  expect(created).toEqual({ ...frozen, clientMutationId: body.clientMutationId, duplicateDelivery: false });
  const path = "/checkpoints/" + body.checkpointId;
  expect(await send(h, "viewer", path)).toEqual(frozen);

  await edit("editor", "Integrated history revision 21 after checkpoint");
  const latest = await head();
  expect(latest).toEqual(saved);
  expect(latest.revision).toBe(source.revision + 1);
  expect(latest.digest).not.toBe(source.digest);
  expect(await send(h, "viewer", path)).toEqual(frozen);
  for (const who of ["editor", "viewer"] as const) {
    expect(await send(h, who, path + "/approve", 403, { clientMutationId: randomUUID() }))
      .toEqual({ error: "action_not_allowed" });
    expect(await send(h, "viewer", path)).toEqual(frozen);
  }
  const approvalIntent = { clientMutationId: randomUUID() };
  const approved = await send<CheckpointApprovalReceipt>(h, "owner", path + "/approve", 201, approvalIntent);
  const approval = { approvedBy: h.actors.owner!.principalId, approvedAt: approved.approvedAt };
  assertIso(approval.approvedAt);
  expect(approved).toEqual({
    projectId: h.projectId, checkpointId: body.checkpointId, ...approvalIntent, ...approval, duplicateDelivery: false,
  });
  const checkpoint = { ...frozen, approval };
  expect(await send(h, "editor", "/checkpoints", 200, body)).toEqual({ ...created, duplicateDelivery: true });
  expect(await head()).toEqual(latest);
  return { head: latest, details, checkpoint };
}

async function assertAccountHistory(h: Fixture, evidence: Awaited<ReturnType<typeof seedHistory>>) {
  const { head, details, checkpoint } = evidence;
  const descending = [...details].reverse();
  const { document, projectId, ...summary } = checkpoint;
  expect(document).toEqual(details[checkpoint.sourceRevision]!.document);
  for (const who of roles) {
    const first = await send<DocumentHistoryPage>(h, who, "/history?limit=20");
    expect(first.projectId).toBe(h.projectId);
    expect(first.revisions.map(r => r.revision)).toEqual(descending.slice(0, 20).map(r => r.revision));
    expect(first.nextBeforeRevision).toBe(2);
    const last = await send<DocumentHistoryPage>(h, who, "/history?limit=20&beforeRevision=" + first.nextBeforeRevision);
    expect(last.projectId).toBe(h.projectId);
    expect(last.nextBeforeRevision).toBeNull();
    expect(last.revisions.map(r => r.revision)).toEqual([1, 0]);
    const rows = [...first.revisions, ...last.revisions];
    expect(rows).toHaveLength(22);
    for (const [index, row] of rows.entries()) {
      expect(row).toMatchObject(descending[index]!.attribution);
      expect(row.changeSummary).toBe(row.revision === 0 ? "Created script" : "Updated script title");
    }
    expect(await send(h, who, "/document")).toEqual(head);
    expect(await send(h, who, "/checkpoints/" + checkpoint.checkpointId)).toEqual(checkpoint);
    const list = await send<CheckpointPage>(h, who, "/checkpoints?limit=20");
    expect(list).toMatchObject({ projectId, checkpoints: [summary], nextBeforeCheckpointId: null });
    expect(list.checkpoints).toHaveLength(1);
    for (const detail of details) {
      expect(await send(h, who, "/history/" + detail.revision)).toEqual(detail);
    }
  }
  expect(await send(h, "outsider", "/history?limit=20", 403)).toEqual({ error: "action_not_allowed" });
}

// Phase 1 exercises authenticated host routes only. The rebuilt account
// writer/Approve control and Researcher role do not exist on the pinned main.
// Do not mistake these successful HTTP mutations for a mounted walkthrough.
it("#896 authenticated saved History seam: three real roles, exclusive paging and immutable approved checkpoint", async () => {
  const h = await accountFixture();
  try {
    for (const [who, role] of [["owner", "producer"], ["editor", "editor"], ["viewer", "viewer"]] as const) {
      expect(await send(h, who, "/access")).toMatchObject({ actorId: h.actors[who]!.principalId, role });
    }
    const evidence = await seedHistory(h);
    await assertAccountHistory(h, evidence);
  } finally {
    await h.stop();
  }
}, 120_000);
