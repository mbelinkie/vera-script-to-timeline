import { randomUUID } from "node:crypto";

import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { AGENT_PROTOCOL_VERSION } from "@vera/project-builds";
import { CollaborationClient, CollaborationHub, ProjectCollaborationService } from "@vera/project-collaboration";
import { sha256 } from "@vera/project-documents";
import { expect, it, vi } from "vitest";

import { editRow, link, settle } from "../../project-collaboration/test/helpers.js";
import { allRows } from "../../project-builds/test/all-rows.js";
import { accountFixture } from "./account-fixture.js";

vi.setConfig({ testTimeout: 60_000 });

/** The started server, plus a second live writer whose typing this server has not saved. */
async function fixture() {
  const h = await accountFixture();
  const { projectId } = h;
  await h.documents.putSettings(projectId, h.actors.owner!, { expectedSettingsRevision: 0, clientMutationId: randomUUID(),
    settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId, version: 1,
      settingsHash: sha256("settings") } });
  const send = async (who: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
    const response = await fetch(`${h.origin}/v1/projects/${projectId}${path}`, { method,
      headers: { authorization: h.bearers[who]!, "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const intent = (head: { revision: number; digest: string }, checkpointId?: string) => ({
    buildClass: checkpointId ? "release" : "preview", mode: "free", expectedRevision: head.revision,
    expectedDigest: head.digest, idempotencyKey: randomUUID(), selectedSources: [], render: false, delivery: false,
    ...(checkpointId && { checkpointId }),
  });
  /** As the live editor asks: also naming the live edit its page last heard was saved. */
  const pageIntent = (head: { revision: number; digest: string }) =>
    ({ ...intent(head), expectedLiveSequence: client.status!.liveSequence });
  const head = () => h.documents.getDocument(projectId, h.actors.owner!);
  const jobs = async () => (await h.db.query("SELECT id FROM stt_build_submissions")).rows.length;
  const collaboration = new ProjectCollaborationService(h.pool, h.auth, h.documents, { materializeDelayMs: 3_600_000 });
  const hub = new CollaborationHub(collaboration, { revalidateIntervalMs: 0 });
  const client = new CollaborationClient();
  const connection = await link(hub, projectId, h.actors.editor!, client);
  await settle(connection);
  const change = async (edit: (document: ScriptDocumentV2) => void) => {
    client.change((root) => { edit((root as unknown as { document: ScriptDocumentV2 }).document); });
    await settle(connection);
  };
  const rowId = h.document.activeDraft.blocks.find(block => block.type === "narration")!.id;
  const type = async (text: string) => { editRow(client, rowId, () => text); await settle(connection); };
  return { ...h, send, intent, pageIntent, head, jobs, collaboration, change, type, rowId,
    close: () => connection.drop(),
    stop: async () => { connection.drop(); await hub.close(); await h.stop(); } };
}

it("previews only a script that holds every accepted live edit, and at once after typing is saved", async () => {
  const h = await fixture();
  try {
    const opened = await h.head();
    await h.type("Typed but not saved yet");
    const refused = await h.send("editor", "/builds", h.intent(opened));
    expect(refused).toEqual({ status: 409, body: { error: "saved_head_pending" } });
    expect(await h.jobs()).toBe(0);

    await h.collaboration.flush(h.projectId);
    const saved = await h.head();
    expect(saved.revision).toBe(opened.revision + 1);
    // The person's old view of the script is not silently swapped for the new one.
    expect(await h.send("editor", "/builds", h.intent(opened)))
      .toEqual({ status: 409, body: { error: "stale_snapshot" } });
    expect((await h.send("viewer", "/builds", h.intent(saved))).status).toBe(403);
    const input = h.intent(saved);
    const built = await h.send("editor", "/builds", input);
    expect(built).toMatchObject({ status: 202, body: { status: "queued", duplicateDelivery: false } });
    const read = await h.send("viewer", `/builds/${built.body.jobId as string}`);
    expect(read.body).toMatchObject({ buildClass: "preview", snapshotDigest: built.body.snapshotDigest, source: {
      kind: "saved_head", documentId: h.document.id, revision: saved.revision, digest: saved.digest, checkpointId: null } });

    await h.type("Typed after the build");
    expect(await h.send("editor", "/builds", input)).toEqual({ status: 202, body: { ...built.body, duplicateDelivery: true } });
    expect(await h.jobs()).toBe(1);
  } finally { await h.stop(); }
});

it("refuses a Preview whose live acknowledgment is older than a colleague's typed and undone edit", async () => {
  const h = await fixture();
  try {
    const stale = h.pageIntent(await h.head());
    const words = h.document.activeDraft.blocks.find((block): block is NarrationBlockV2 => block.id === h.rowId)!.text;
    await h.type(words + " typed");
    await h.type(words);
    await h.collaboration.flush(h.projectId);
    // Nothing about the saved script gives the older acknowledgment away.
    const saved = await h.head();
    expect(saved).toMatchObject({ revision: stale.expectedRevision, digest: stale.expectedDigest });
    const current = h.pageIntent(saved);
    expect(current.expectedLiveSequence).toBeGreaterThan(stale.expectedLiveSequence);

    const refusal = { status: 409, body: { error: "stale_snapshot" } };
    expect(await h.send("editor", "/builds", stale)).toEqual(refusal);
    expect(await h.jobs()).toBe(0);
    // The refusal used nothing up: the same request goes through on the newer basis.
    expect(await h.send("editor", "/builds", { ...current, idempotencyKey: stale.idempotencyKey }))
      .toMatchObject({ status: 202, body: { status: "queued", duplicateDelivery: false } });
    // A client that names no live edit is judged by the saved words, which are the ones it saw.
    expect(await h.send("editor", "/builds", h.intent({ revision: stale.expectedRevision, digest: stale.expectedDigest })))
      .toMatchObject({ status: 202, body: { status: "queued", duplicateDelivery: false } });
  } finally { await h.stop(); }
});

it("previews by saved revision and digest alone after the script was opened live and closed unedited", async () => {
  const h = await fixture();
  try {
    h.close();
    expect((await h.db.query("SELECT 1 FROM stt_live_heads WHERE project_id=$1 AND materialization='current'",
      [h.projectId])).rows).toHaveLength(1);
    expect(await h.send("editor", "/builds", h.intent(await h.head())))
      .toMatchObject({ status: 202, body: { status: "queued", duplicateDelivery: false } });
  } finally { await h.stop(); }
});

it("previews a script saved while nobody has it open live", async () => {
  const h = await fixture();
  try {
    // The stored live room still names the older revision, but holds nothing unsaved.
    const before = await h.head();
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: before.revision,
      clientMutationId: randomUUID(), document: { ...before.document, title: "Saved elsewhere" } });
    expect((await h.send("editor", "/builds", h.intent(await h.head()))).status).toBe(202);
  } finally { await h.stop(); }
});

it("refuses Preview while the live script cannot be saved, but still releases an approved checkpoint", async () => {
  const h = await fixture();
  try {
    const opened = await h.head();
    const checkpointId = randomUUID();
    expect((await h.send("owner", "/checkpoints", { checkpointId, clientMutationId: randomUUID(),
      name: "Approved cut", sourceRevision: opened.revision })).status).toBeLessThan(300);
    const release = h.intent(opened, checkpointId);
    expect(await h.send("owner", "/builds", release)).toEqual({ status: 409, body: { error: "checkpoint_unapproved" } });
    expect((await h.send("owner", `/checkpoints/${checkpointId}/approve`, { clientMutationId: randomUUID() })).status)
      .toBeLessThan(300);

    // A wordless row that still holds a waiting picture cannot be saved.
    await h.change((document) => {
      const pictured = document.activeDraft.blocks.find((block): block is NarrationBlockV2 =>
        block.type === "narration" && block.primaryVisualSequence?.slots[0]?.kind === "content" &&
        block.primaryVisualSequence.slots[0].payload.kind === "visual");
      const slot = pictured?.primaryVisualSequence?.slots[0];
      if (!pictured || slot?.kind !== "content") throw new Error("a pictured row is required");
      pictured.unattachedVisuals = [{ slotId: randomUUID(), payload: { ...slot.payload, payloadId: randomUUID() },
        version: 1 } as never];
      pictured.text = "";
    });
    await h.collaboration.flush(h.projectId);
    expect(await h.send("editor", "/builds", h.intent(await h.head())))
      .toEqual({ status: 409, body: { error: "saved_head_unstorable" } });

    // Move the saved script on as well: neither state may reach the Release.
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: opened.revision,
      clientMutationId: randomUUID(), document: { ...opened.document, title: "Later" } });
    expect((await h.send("editor", "/builds", { ...release, idempotencyKey: randomUUID() })).status).toBe(403);
    expect(await h.send("owner", "/builds", { ...release, checkpointId: undefined }))
      .toEqual({ status: 400, body: { error: "invalid_build_intent" } });
    expect(await h.send("owner", "/builds", { ...release, checkpointId: randomUUID() }))
      .toEqual({ status: 404, body: { error: "checkpoint_not_found" } });
    const built = await h.send("owner", "/builds", release);
    expect(built).toMatchObject({ status: 202, body: { status: "queued" } });
    const jobId = built.body.jobId as string;

    const offer = await h.send("owner", "/agent-pairing-offers",
      { agentLabel: "Synthetic Mac", protocolVersion: AGENT_PROTOCOL_VERSION });
    const paired = await (await fetch(h.origin + "/v1/agent-pairing/consume", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId: h.projectId,
        offerToken: offer.body.offerToken, protocolVersion: AGENT_PROTOCOL_VERSION,
        capabilities: ["free_package_v1"] }) })).json() as { agentToken: string };
    const agent = async (path: string, method = "GET") => {
      const response = await fetch(`${h.origin}/v1/agent/projects/${h.projectId}${path}`, { method,
        headers: { authorization: "Bearer " + paired.agentToken, "x-agent-credential-version": "1" } });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
    expect(await agent("/queue")).toEqual({ status: 200, body: { jobIds: [jobId] } });
    expect(await agent(`/jobs/${jobId}/claim`, "POST")).toMatchObject({ status: 200, body: { leaseEpoch: 1 } });
    const frozen = await agent(`/jobs/${jobId}/leases/1/frozen`);
    expect(frozen).toMatchObject({ status: 200, body: { buildClass: "release", documentDigest: opened.digest,
      snapshotDigest: built.body.snapshotDigest, source: { kind: "approved_checkpoint", checkpointId,
        documentId: h.document.id, revision: opened.revision, digest: opened.digest } } });
    expect(JSON.parse(frozen.body.documentJson as string)).toEqual(opened.document);
  } finally { await h.stop(); }
});

it("refuses retries, removed members and unauthorized requests over HTTP without changing any table", async () => {
  const h = await fixture();
  try {
    const opened = await h.head();
    const checkpointId = randomUUID();
    await h.send("owner", "/checkpoints", { checkpointId, clientMutationId: randomUUID(), name: "Approved cut",
      sourceRevision: opened.revision });
    await h.send("owner", `/checkpoints/${checkpointId}/approve`, { clientMutationId: randomUUID() });
    // No accepted-source adapter is installed on this server, so a build naming a source waits.
    const waiting = { ...h.intent(opened), selectedSources: [{ sourceId: randomUUID(), revision: "v1", sha256: sha256("clip") }] };
    const blocked = await h.send("editor", "/builds", waiting);
    expect(blocked).toMatchObject({ status: 202, body: { status: "blocked", reasonCode: "source_unverified" } });
    const retry = `/builds/${blocked.body.jobId as string}/resume`;
    const refused = async (label: string, who: string, path: string, body: unknown, status: number, error: string) => {
      const before = await allRows(h.db);
      expect(before["public.stt_build_submissions"], label).toHaveLength(1);
      expect(await h.send(who, path, body, "POST"), label).toEqual({ status, body: { error } });
      expect(await allRows(h.db), label).toEqual(before);
    };
    for (const who of ["viewer", "outsider"]) {
      await refused(`${who} previews`, who, "/builds", h.intent(opened), 403, "action_not_allowed");
      await refused(`${who} retries`, who, retry, undefined, 403, "action_not_allowed");
    }
    await refused("Editor releases", "editor", "/builds", h.intent(opened, checkpointId), 403, "action_not_allowed");
    await refused("retry that still cannot run", "editor", retry, undefined, 409, "source_unverified");
    await refused("retry with a body", "editor", retry, {}, 404, "not_found");

    const editor = h.actors.editor!.principalId;
    await h.auth.changeMembership(h.projectId, h.actors.owner!, editor, null);
    await refused("removed member previews", "editor", "/builds", h.intent(opened), 403, "action_not_allowed");
    await refused("removed member repeats", "editor", "/builds", waiting, 403, "action_not_allowed");
    await refused("retry for a removed member", "owner", retry, undefined, 403, "action_not_allowed");
    await h.auth.changeMembership(h.projectId, h.actors.owner!, editor, "editor");
    await refused("repeat after returning", "editor", "/builds", waiting, 409, "submitter_access_changed");
    await refused("retry after returning", "owner", retry, undefined, 409, "submitter_access_changed");
    expect((await h.send("editor", "/builds", h.intent(opened))).status).toBe(202);
  } finally { await h.stop(); }
});
