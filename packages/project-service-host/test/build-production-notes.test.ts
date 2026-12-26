import { randomUUID } from "node:crypto";

import type { CommentAnchorV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { AGENT_PROTOCOL_VERSION } from "@vera/project-builds";
import { CollaborationClient, connectCollaborationSocket } from "@vera/project-collaboration";
import { captureLiveCommentAnchor } from "@vera/project-collaboration/client";
import { type CommentView, sha256 } from "@vera/project-documents";
import { expect, it } from "vitest";

import { accountFixture } from "./account-fixture.js";

it("#1280 sends a live production note with the build, and as stale after its word is typed over", async () => {
  const h = await accountFixture();
  const client = new CollaborationClient();
  let socket: Awaited<ReturnType<typeof connectCollaborationSocket>> | undefined;
  try {
    const { projectId } = h;
    await h.documents.putSettings(projectId, h.actors.owner!, { expectedSettingsRevision: 0, clientMutationId: randomUUID(),
      settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId, version: 1, settingsHash: sha256("settings") } });
    const send = async (path: string, authorization: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
      const response = await fetch(h.origin + path, { method, headers: { authorization, "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }) });
      const value = await response.json() as Record<string, unknown>;
      expect(response.ok, JSON.stringify(value)).toBe(true);
      return value;
    };
    const project = `/v1/projects/${projectId}`, editor = h.bearers.editor!, owner = h.bearers.owner!;
    socket = await connectCollaborationSocket(client, h.origin.replace(/^http:/u, "ws:") + `${project}/collaboration`, { authorization: editor });
    await expect.poll(() => [client.state, client.status?.materialization], { timeout: 10_000 }).toEqual(["synced", "current"]);
    const { document } = client.read() as unknown as { document: ScriptDocumentV2 };
    const row = document.activeDraft.blocks[0];
    if (row?.type !== "narration") throw new Error("Expected a narration row");
    const anchor: CommentAnchorV2 = { kind: "text", blockId: row.id, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[0]!.id };
    const anchorCapture = await captureLiveCommentAnchor(client.doc, client.status!, anchor);
    const threadId = randomUUID();
    await send(`${project}/comments/operations`, editor, { expectedCommentRevision: 0, clientMutationId: randomUUID(),
      operation: { kind: "create", type: "productionNote", threadId, messageId: randomUUID(), body: "Warmer grade", mentionActorIds: [], anchor, anchorCapture } });

    const offer = await send(`${project}/agent-pairing-offers`, owner, { agentLabel: "Synthetic agent", protocolVersion: AGENT_PROTOCOL_VERSION });
    const paired = await send("/v1/agent-pairing/consume", owner, { projectId, offerToken: offer.offerToken,
      protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["free_package_v1"] });
    const build = async () => {
      const head = await h.documents.getDocument(projectId, h.actors.owner!);
      const job = await send(`${project}/builds`, owner, { buildClass: "preview", mode: "free", expectedRevision: head.revision,
        expectedDigest: head.digest, idempotencyKey: randomUUID(), selectedSources: [], render: false, delivery: false });
      const stored = (await h.db.query<{ production_notes_json: string }>(
        "SELECT production_notes_json FROM stt_build_submissions WHERE id=$1", [job.jobId])).rows[0]!.production_notes_json;
      return { job, stored };
    };
    const first = await build();
    expect(JSON.parse(first.stored)).toEqual([{ threadId, note: "Warmer grade", anchor, status: "attached" }]);
    const agent = async (jobId: unknown) => {
      const headers = { authorization: `Bearer ${String(paired.agentToken)}`, "x-agent-credential-version": String(paired.credentialVersion) };
      const base = `${h.origin}/v1/agent/projects/${projectId}/jobs/${String(jobId)}`;
      const claim = await (await fetch(`${base}/claim`, { method: "POST", headers })).json() as { leaseEpoch: number };
      return await (await fetch(`${base}/leases/${claim.leaseEpoch}/frozen`, { headers })).json() as Record<string, unknown>;
    };
    expect(await agent(first.job.jobId)).toMatchObject({ productionNotesJson: first.stored, productionNotesDigest: sha256(first.stored) });

    client.change((root) => {
      const line = (root as unknown as { document: ScriptDocumentV2 }).document.activeDraft.blocks[0];
      if (line?.type === "narration") line.text = "goodbye";
    });
    await client.whenSynced();
    await send(`${project}/document`, owner); // Saves the typing.
    const panel = await send(`${project}/comments`, owner) as unknown as CommentView;
    expect(panel.threads[0]?.attachment.status).toBe("stale");
    expect(JSON.parse((await build()).stored)).toMatchObject([{ threadId, status: "stale" }]);
  } finally { socket?.close(); if (socket) await socket.closed; client.destroy(); await h.stop(); }
}, 45_000);
