import { randomUUID } from "node:crypto";

import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import type { SqlPool } from "@vera/project-authorization";
import { CollaborationClient, connectCollaborationSocket, ProjectCollaborationService } from "@vera/project-collaboration";
import { sha256 } from "@vera/project-documents";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { editRow, rowText } from "../../project-collaboration/test/helpers.js";
import { accountFixture } from "./account-fixture.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** The started server with someone typing over its own socket. Its scheduled save
 * is an hour away, so a typed word is saved only when a request saves it. */
async function fixture() {
  const h = await accountFixture(false, 3_600_000);
  const { projectId } = h;
  await h.documents.putSettings(projectId, h.actors.owner!, { expectedSettingsRevision: 0, clientMutationId: randomUUID(),
    settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId, version: 1,
      settingsHash: sha256("settings") } });
  const send = async (who: string | null, path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
    const response = await fetch(`${h.origin}/v1/projects/${projectId}${path}`, { method,
      headers: { ...(who && { authorization: h.bearers[who]! }), "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const preview = (head: { revision: number; digest: string }) => ({ buildClass: "preview", mode: "free",
    expectedRevision: head.revision, expectedDigest: head.digest, idempotencyKey: randomUUID(),
    selectedSources: [], render: false, delivery: false });
  const head = async () => {
    const row = (await h.db.query<{ revision: string; content_digest: string }>(
      "SELECT revision::text,content_digest FROM stt_document_heads WHERE project_id=$1", [projectId])).rows[0]!;
    return { revision: Number(row.revision), digest: row.content_digest };
  };
  /** Everything a save would change: the saved script, and what is still waiting. */
  const saved = async () => ({ ...await head(), live: (await h.db.query(
    "SELECT live_sequence::text,materialized_sequence::text,materialization FROM stt_live_heads WHERE project_id=$1",
    [projectId])).rows[0] as { live_sequence: string; materialized_sequence: string; materialization: string } });
  const client = new CollaborationClient();
  const socket = await connectCollaborationSocket(client, `${h.origin.replace("http", "ws")}/v1/projects/${projectId}/collaboration`,
    { Authorization: h.bearers.editor! });
  await client.whenSynced();
  const rowId = h.document.activeDraft.blocks.find(block => block.type === "narration")!.id;
  const type = async (text: string) => {
    editRow(client, rowId, () => text);
    await client.whenSynced();
    await expect.poll(async () => (await saved()).live.materialization).toBe("pending");
  };
  /** The state with words waiting, typing some if the last request saved them. */
  const waiting = async () => {
    if ((await saved()).live.materialization === "current") await type("Waiting " + randomUUID());
    return await saved();
  };
  const frozenText = async (jobId: unknown) => {
    const row = (await h.db.query<{ document_json: string }>(
      "SELECT document_json FROM stt_build_submissions WHERE id=$1", [jobId])).rows[0]!;
    const block = (JSON.parse(row.document_json) as ScriptDocumentV2).activeDraft.blocks.find(({ id }) => id === rowId);
    return block?.type === "narration" ? block.text : undefined;
  };
  const disconnect = async () => { socket.close(); await socket.closed; };
  return { ...h, send, preview, head, saved, type, waiting, frozenText, text: () => rowText(client, rowId),
    restart: async () => { await disconnect(); await h.restart(); },
    stop: async () => { await disconnect(); await h.stop(); } };
}

let h: Awaited<ReturnType<typeof fixture>>;
beforeAll(async () => { h = await fixture(); });
afterAll(async () => { await h?.stop(); });

it("#2027 leaves typed words alone when a build request is refused or only repeats an earlier one", async () => {
  const opened = await h.head();
  const earlier = h.preview(opened);
  const built = await h.send("editor", "/builds", earlier);
  expect(built.status).toBe(202);
  await h.type("Typed before a refused or repeated build");
  expect((await h.head()).revision).toBe(opened.revision);
  const release = { ...h.preview(opened), buildClass: "release", checkpointId: randomUUID() };

  const cases: [string, string | null, unknown, unknown][] = [
    ["someone outside the project", "outsider", h.preview(opened), { status: 403 }],
    ["a Viewer", "viewer", h.preview(opened), { status: 403 }],
    ["an Editor repeating a request", "editor", earlier,
      { status: 202, body: { ...built.body, duplicateDelivery: true } }],
    ["nobody signed in", null, h.preview(opened), { status: 401 }],
    ["a Viewer repeating an Editor's request", "viewer", earlier, { status: 403 }],
    ["an Editor asking for a Release", "editor", release, { status: 403 }],
    ["a Release of a missing checkpoint", "owner", release, { status: 404 }],
    ["an Editor starting Studio without a handoff", "editor", { ...h.preview(opened), mode: "studio" }, { status: 403 }],
    ["one key used for two requests", "editor", { ...earlier, selectedSources: [
      { sourceId: randomUUID(), revision: "v1", sha256: earlier.expectedDigest },
    ] }, { status: 409, body: { error: "idempotency_conflict" } }],
    ["a malformed request", "editor", { ...earlier, idempotencyKey: "x" }, { status: 400 }],
    ["the script before the typed words", "editor", h.preview(opened), { status: 409, body: { error: "stale_snapshot" } }],
    ["another live edit", "editor", { ...h.preview(opened), expectedLiveSequence: 1 }, { status: 409, body: { error: "stale_snapshot" } }],
  ];
  for (const [who, actor, body, answer] of cases) {
    const before = await h.waiting();
    expect.soft(await h.send(actor, "/builds", body), who).toMatchObject(answer as object);
    expect.soft(await h.saved(), who).toEqual(before);
  }
  // The words were only left waiting. Reading the script still saves them first.
  const read = await h.send("editor", "/document");
  expect(read.body.revision).toBe(opened.revision + 1);
  expect(JSON.stringify(read.body.document)).toContain("Typed before a refused or repeated build");
});

it("#2027 saves waiting words for a build that is made, and the build holds them", async () => {
  // Work out the save this server is about to make, then roll it back, so a
  // request can name it while the words are still waiting.
  const dryRun: SqlPool = { connect: async () => {
    const db = await h.pool.connect();
    return { ...db, query: <R>(sql: string, parameters?: readonly unknown[]) =>
      db.query<R>(sql === "COMMIT" ? "ROLLBACK" : sql, parameters) };
  } };
  const typed = "Typed and not saved when Preview was asked for";
  await h.type(typed);
  const before = await h.saved();
  const next = (await new ProjectCollaborationService(dryRun, h.auth, h.documents).flush(h.projectId))!;
  expect(await h.saved()).toEqual(before);
  expect(next.documentRevision).toBe(before.revision + 1);

  const asked = h.preview({ revision: next.documentRevision, digest: next.documentDigest! });
  const built = await h.send("editor", "/builds", asked);
  expect(built).toMatchObject({ status: 202, body: { status: "queued", duplicateDelivery: false } });
  expect(await h.frozenText(built.body.jobId)).toBe(typed);
  expect(await h.saved()).toMatchObject({ revision: next.documentRevision, digest: next.documentDigest,
    live: { materialization: "current" } });

  // Typed and undone: nothing new to save, so the build goes ahead without a new revision.
  await h.type(typed + " again");
  await h.type(typed);
  const undone = await h.send("editor", "/builds", h.preview(await h.head()));
  expect(undone).toMatchObject({ status: 202, body: { status: "queued", duplicateDelivery: false } });
  expect((await h.head()).revision).toBe(next.documentRevision);
  expect(await h.frozenText(undone.body.jobId)).toBe(typed);
});

it("#2027 leaves typed words alone for reads that do not show the script and for people who are refused", async () => {
  const checkpointId = randomUUID();
  const current = await h.head();
  expect((await h.send("owner", "/checkpoints", { checkpointId, clientMutationId: randomUUID(), name: "Cut",
    sourceRevision: current.revision })).status).toBe(201);
  const built = await h.send("editor", "/builds", h.preview(current));
  const put = { expectedRevision: current.revision, clientMutationId: randomUUID(), document: h.document };

  const cases: [string | null, string, number, unknown?, string?][] = [
    ["viewer", "/builds/latest-display", 200],
    ["viewer", `/builds/${built.body.jobId as string}`, 200],
    ["viewer", "/music-warnings", 200],
    ["viewer", "/resolve-inventory", 200],
    ["viewer", "", 200],
    ["viewer", "/settings", 200],
    ["owner", "/members", 200],
    ["viewer", "/agent-readiness", 200],
    ["viewer", "/presenter-recordings", 200],
    ["viewer", "/checkpoints", 200],
    ["viewer", `/checkpoints/${checkpointId}`, 200],
    ["viewer", `/history/${current.revision}`, 200],
    ["viewer", `/history/compare?fromRevision=0&toRevision=${current.revision}`, 200],
    // Refused, though the same request from someone allowed would need the save.
    ["outsider", "/document", 403],
    [null, "/document", 401],
    ["outsider", "/history", 403],
    ["viewer", "/document", 403, put, "PUT"],
    ["viewer", "/checkpoints", 403, { checkpointId: randomUUID(), clientMutationId: randomUUID(), name: "No",
      sourceRevision: current.revision }],
    // An Editor may write the script, but not these.
    ["editor", `/checkpoints/${checkpointId}/approve`, 403, { clientMutationId: randomUUID() }],
    ["editor", `/members/${h.actors.viewer!.principalId}`, 403, { role: "editor" }, "PATCH"],
    ["editor", "", 403, { expectedProjectVersion: 1, clientMutationId: randomUUID(), title: "No" }, "PATCH"],
    ["editor", "/settings", 403, { baseSettingsRevision: 1, clientMutationId: randomUUID(),
      setting: "visualOnlyStillDurationMs", value: 3000 }, "PATCH"],
  ];
  for (const [who, path, status, body, method] of cases) {
    const before = await h.waiting();
    const label = `${who ?? "nobody"} ${method ?? (body ? "POST" : "GET")} ${path || "/"}`;
    expect.soft((await h.send(who, path, body, method)).status, label).toBe(status);
    expect.soft(await h.saved(), label).toEqual(before);
  }
  // A Viewer may read the script, and History lists its saves: both show the typed words.
  const last = await h.waiting();
  expect((await h.send("viewer", "/history")).status).toBe(200);
  expect((await h.head()).revision).toBe(last.revision + 1);
  await h.type("Typed before a Viewer reads");
  expect(JSON.stringify((await h.send("viewer", "/document")).body)).toContain("Typed before a Viewer reads");
  // What is recorded is worked out from the script as it is now.
  await h.type("Typed before asking what is recorded");
  const typed = await h.head();
  expect(await h.send("viewer", "/presenter-recordings/status")).toMatchObject({ status: 200, body: { script: { revision: typed.revision + 1 } } });
});

it("takes back a handoff at the Producer's accepted live edit and persists requests and seen state across restart", async () => {
  const client = new CollaborationClient();
  const socket = await connectCollaborationSocket(client,
    `${h.origin.replace("http", "ws")}/v1/projects/${h.projectId}/collaboration`, { Authorization: h.bearers.owner! });
  const requestId = randomUUID();
  const requests = "/build-requests";
  const path = requests + "/" + requestId;
  const input = { requestId, editorId: h.actors.editor!.principalId, kind: "finished_video", note: "Synthetic handoff" };
  let withdrawn: Awaited<ReturnType<typeof h.send>>;
  try {
    await client.whenSynced();
    const head = await h.head();
    expect(await h.send("owner", requests, { ...input, sourceRevision: head.revision, sourceDigest: head.digest }))
      .toMatchObject({ status: 201, body: { status: "sent" } });

    await h.type("Editor can still make changes at this point");
    expect(await h.send("editor", requests)).toMatchObject({ status: 200, body: { request: { status: "sent" } } });
    const row = h.document.activeDraft.blocks.find(block => block.type === "narration")!;
    editRow(client, row.id, () => "Producer change takes back the request");
    await client.whenSynced();
    withdrawn = await h.send("owner", path);
    expect(withdrawn).toMatchObject({ status: 200, body: { request: { id: requestId, status: "taken_back" } } });
    expect(await h.head()).toEqual(head);
  } finally {
    socket.close();
    await socket.closed;
  }
  expect(await h.send("owner", requests)).toMatchObject({ status: 200, body: { request: null } });

  expect((await h.send("owner", "/document")).status).toBe(200);
  const nextHead = await h.head();
  const nextId = randomUUID();
  const sent = await h.send("owner", requests, { ...input, requestId: nextId,
    sourceRevision: nextHead.revision, sourceDigest: nextHead.digest });
  expect(sent).toMatchObject({ status: 201, body: { id: nextId, status: "sent" } });
  expect(await h.send("editor", requests)).toMatchObject({ status: 200, body: { request: { id: nextId, unread: true } } });
  expect(await h.send("editor", requests + "/" + nextId + "/seen", undefined, "POST"))
    .toMatchObject({ status: 200, body: { unread: false } });

  await h.restart();
  expect(await h.send("editor", requests)).toEqual({ status: 200, body: { request: sent.body } });
  expect(await h.send("owner", path)).toEqual(withdrawn);
});
