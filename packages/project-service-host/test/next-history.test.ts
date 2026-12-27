import { randomUUID } from "node:crypto";
import { applyProjectCollaborationMigration, ProjectCollaborationService } from "@vera/project-collaboration";
import { createProjectApiHandler, type MutationReceipt } from "@vera/project-documents";
import { expect, it, vi } from "vitest";
import { harness, initialProject } from "../../project-documents/test/helpers.js";
import { createAuthoringHandler } from "../src/authoring.js";
import { createProjectApiWiring } from "../src/serve.js";
import { accountFixture } from "./account-fixture.js";

const origin = "http://127.0.0.1:38429";
const authorization = "Bearer synthetic-local";
async function browser(projects: (request: Request) => Promise<Response>, trustedAccount = false) {
  const host = createAuthoringHandler(origin, authorization, projects, undefined, trustedAccount);
  const headers = { "X-VERA-Authoring": "1", "Sec-Fetch-Site": "same-origin",
    Origin: origin, "Content-Type": "application/json" };
  const proof = await host.handle(new Request(origin + "/authoring/session", {
    method: "POST", headers: { ...headers, "X-VERA-Launch": host.launchCode }, body: "{}",
  }));
  const session = trustedAccount ? "" : (await proof!.json() as { sessionProof: string }).sessionProof;
  const request = (path: string, body?: unknown, overrides: Record<string, string> = {}, method = "POST") =>
    host.handle(new Request(origin + "/authoring" + path, { method,
      headers: { ...headers, "X-VERA-Session": session, ...overrides },
      ...(method !== "GET" && body !== undefined ? { body: JSON.stringify(body) } : {}),
    }));
  return request;
}

it("admits only the exact proofed local restore route and exact local body; account forwarding retains live basis", async () => {
  const calls: Request[] = [];
  const route = (request: Request) => {
    calls.push(request);
    return Promise.resolve(Response.json({ accepted: true }));
  };
  const send = await browser(route);
  const path = "/projects/" + randomUUID() + "/checkpoints/" + randomUUID() + "/restore";
  const body = { expectedRevision: 2, clientMutationId: randomUUID() };
  for (const [suffix, method] of [["?anything=1", "POST"], ["/extra", "POST"], ["", "GET"]]) {
    expect((await send(path + suffix, body, {}, method))?.status).toBe(404);
  }
  expect((await send(path, body, { "X-VERA-Session": "a".repeat(64) }))?.status, "local restore requires enrolled proof").toBe(401);
  expect((await send(path, body, { "Sec-Fetch-Site": "cross-site" }))?.status, "local restore requires same origin").toBe(403);
  expect((await send(path, body, { Origin: "http://other.test" }))?.status).toBe(403);
  for (const invalid of [{ ...body, liveHead: {} }, { ...body, writeSessionId: randomUUID() },
    { ...body, expectedRevision: -1 }, { ...body, clientMutationId: "wrong" }, {}])
    expect((await send(path, invalid))?.status, "local restore rejects a browser supplied live basis or session and invalid shape").toBe(400);
  expect((await send(path, body, { "Content-Type": "text/plain" }))?.status).toBe(400);
  expect(calls).toHaveLength(0);
  expect((await send(path, body))?.status).toBe(200);
  expect(calls[0]?.url).toBe(origin + "/v1" + path);
  expect(calls[0]?.headers.get("authorization")).toBe(authorization);
  expect(await calls[0]?.json()).toEqual(body);

  const account = await browser(route, true);
  const liveBody = { ...body, writeSessionId: randomUUID(),
    liveHead: { digest: "sha256:" + "a".repeat(64), liveSequence: 8 } };
  expect((await account(path, liveBody))?.status).toBe(200);
  expect(await calls[1]?.json()).toEqual(liveBody);
});

it("uses the authorized append-only restore, rejects CAS and durable room/pending state, replays the immutable receipt", async () => {
  const h = await harness();
  await applyProjectCollaborationMigration(h.db);
  const collaboration = new ProjectCollaborationService(h.pool, h.auth, h.service);
  try {
    const project = initialProject();
    const foreign = initialProject();
    const initial = await h.service.createProject(h.owner, project);
    await h.service.createProject(h.owner, foreign);
    await h.auth.changeMembership(project.projectId, h.owner, h.viewer.principalId, "viewer");
    const checkpointId = randomUUID(), foreignCheckpoint = randomUUID();
    await h.service.createCheckpoint(project.projectId, h.owner, {
      checkpointId, clientMutationId: randomUUID(), sourceRevision: 0, name: "Original",
    });
    await h.service.createCheckpoint(foreign.projectId, h.owner, {
      checkpointId: foreignCheckpoint, clientMutationId: randomUUID(), sourceRevision: 0, name: "Foreign",
    });
    await h.service.putDocument(project.projectId, h.owner, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: { ...project.document, title: "Later" },
    });

    let subject = "owner";
    const route = createProjectApiHandler({ authorization: h.auth, documents: h.service,
      identity: { authenticate: () => Promise.resolve({ issuer: "https://trusted.suite.test", subject }) },
      savedHeadGuard: (db, basis) => collaboration.assertSavedHead(db, basis),
      noLiveRestoreGuard: (db, id) => collaboration.assertNoLiveRoom(db, id),
    });
    // Exercise the exact production routing seam. A pending in-memory flag
    // must not flush before the transaction can inspect the durable room.
    const flush = vi.fn(() => Promise.resolve(null));
    const revalidate = vi.fn(() => Promise.resolve());
    const { handleApi } = createProjectApiWiring(route, {
      hasPending: () => true, isActive: () => true, flush,
    }, { revalidate });
    const send = await browser(handleApi);
    const path = "/projects/" + project.projectId + "/checkpoints/" + checkpointId + "/restore";
    const body = { expectedRevision: 1, clientMutationId: randomUUID() };
    subject = "viewer";
    expect((await send(path, body))?.status, "viewer cannot restore").toBe(403);
    subject = "owner";
    expect((await send(path.replace(checkpointId, foreignCheckpoint), body))?.status, "foreign checkpoint cannot restore").toBe(404);
    expect((await send(path, { ...body, expectedRevision: 0 }))?.status, "stale expected revision cannot restore").toBe(409);
    expect((await h.service.getDocument(project.projectId, h.owner)).revision).toBe(1);
    const missingGuard = await browser(createProjectApiHandler({
      authorization: h.auth, documents: h.service,
      identity: { authenticate: () => Promise.resolve({ issuer: "https://trusted.suite.test", subject }) },
      savedHeadGuard: (db, basis) => collaboration.assertSavedHead(db, basis),
    }));
    expect((await missingGuard(path, body))?.status, "collaboration host without durable local guard fails closed").toBe(503);
    expect((await h.service.getDocument(project.projectId, h.owner)).revision).toBe(1);
    const reply = await send(path, body);
    expect(reply?.status).toBe(200);
    const receipt = await reply!.json() as MutationReceipt;
    expect(receipt).toEqual({ projectId: project.projectId, clientMutationId: body.clientMutationId,
      revision: 2, digest: initial.documentDigest, duplicateDelivery: false });
    expect(await h.service.getDocument(project.projectId, h.owner)).toMatchObject({
      revision: 2, digest: initial.documentDigest, document: project.document,
    });
    expect((await h.service.getDocumentRevision(project.projectId, h.owner, 2)).attribution)
      .toMatchObject({ actorId: h.owner.principalId, clientMutationId: body.clientMutationId,
        expectedRevision: 1, restoreOrigin: { checkpointId, sourceRevision: 0, sourceDigest: initial.documentDigest } });
    expect((await h.service.getDocumentRevision(project.projectId, h.owner, 1)).document.title).toBe("Later");

    await collaboration.open(project.projectId, h.owner);
    // Durable room exists even with no pending timer or in-memory flag.
    const second = { expectedRevision: 2, clientMutationId: randomUUID() };
    expect((await send(path, second))?.status, "durable room must refuse local restore").toBe(409);
    await h.db.query("UPDATE stt_live_heads SET materialization='pending' WHERE project_id=$1", [project.projectId]);
    expect((await send(path, second))?.status, "pending durable room must refuse local restore").toBe(409);
    const replay = await send(path, body);
    expect(replay?.status).toBe(200);
    expect(await replay!.json()).toEqual({ ...receipt, duplicateDelivery: true });
    expect((await h.service.getDocument(project.projectId, h.owner)).revision).toBe(2);
    expect((await h.service.listDocumentRevisions(project.projectId, h.owner)).revisions
      .filter(revision => revision.restoreOrigin !== null)).toHaveLength(1);
    expect(revalidate, "local restore cannot revalidate a live room").not.toHaveBeenCalled();
    expect(flush, "restore cannot flush pending collaboration edits").not.toHaveBeenCalled();
    subject = "viewer";
    expect((await send(path, body))?.status).toBe(403);
  } finally { await collaboration.close(); await h.db.close(); }
}, 90_000);

it("Researcher and Viewer read actual saved History and compare, but cannot checkpoint, approve, restore or lease", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
    const checkpointId = randomUUID();
    await h.documents.createCheckpoint(h.projectId, h.actors.owner!, {
      checkpointId, clientMutationId: randomUUID(), sourceRevision: 0, name: "Original",
    });
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, title: "Updated synthetic script" } });
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const path = "/authoring/projects/" + h.projectId;
    const checkpoint = "/checkpoints/" + checkpointId;
    for (const role of ["researcher", "viewer"] as const) {
      for (const suffix of ["/history?limit=1", "/history/0", "/history/compare?fromRevision=0&toRevision=1",
        "/checkpoints", checkpoint]) {
        const response = await h.request(path + suffix, role);
        expect(response.status, role + suffix).toBe(200);
        expect(await response.json()).toEqual(await (await h.request(path + suffix)).json());
      }
      const submit = (suffix: string, body: object) => h.request(path + suffix, role, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      expect((await submit("/checkpoints", { checkpointId: randomUUID(), clientMutationId: randomUUID(),
        sourceRevision: 1, name: "Forbidden" })).status).toBe(403);
      expect((await submit(checkpoint + "/approve", { clientMutationId: randomUUID() })).status).toBe(403);
      expect((await submit(checkpoint + "/restore", { expectedRevision: 1, clientMutationId: randomUUID() })).status).toBe(403);
      expect((await submit("/write-session", {})).status).toBe(403);
      expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
    }
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.researcher!.principalId, null);
    expect((await h.request(path + "/history", "researcher")).status).toBe(403);
    expect((await h.db.query("SELECT id FROM vera_project_write_sessions WHERE project_id=$1", [h.projectId])).rows).toEqual([]);
  } finally { await h.stop(); }
}, 90_000);
