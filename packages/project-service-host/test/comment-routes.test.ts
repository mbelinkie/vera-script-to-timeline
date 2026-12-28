import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { CommentAnchorV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { CollaborationClient, connectCollaborationSocket } from "@vera/project-collaboration";
import { captureLiveCommentAnchor } from "@vera/project-collaboration/client";
import { ProjectCommentService, type CommentView } from "@vera/project-documents";
import { expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";

it("lets a Viewer comment and read bounded mention targets through the verified account boundary", async () => {
  const h = await accountFixture();
  try {
    const project = `/authoring/projects/${h.projectId}`;
    const url = project + "/comments";
    const read = () => h.request(url, "viewer");
    const submit = (input: unknown, who = "viewer", headers: Record<string, string> = {}) =>
      h.request(url + "/operations", who, { method: "POST",
        headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(input) });
    const initial = await read();
    expect(initial.status).toBe(200);
    const basis = await initial.json() as { documentRevision: number; commentRevision: number };
    const anchor = { kind: "block", blockId: h.document.activeDraft.blocks[0]!.id };
    const operation = { kind: "create", threadId: randomUUID(), messageId: randomUUID(), body: "Viewer review",
      mentionActorIds: [h.actors.editor!.principalId], anchor,
      anchorCapture: { projectId: h.projectId, documentRevision: basis.documentRevision, anchor } };
    const mutation = (operation: unknown, expectedCommentRevision: number) =>
      ({ operation, expectedCommentRevision, clientMutationId: randomUUID() });
    const input = mutation(operation, basis.commentRevision);
    expect((await submit(input, "outsider")).status).toBe(403);
    expect((await submit(input, "viewer", { "x-vera-csrf": "wrong" })).status).toBe(403);
    expect((await h.request(url, "outsider")).status).toBe(403);
    const created = await submit(input);
    expect(created.status).toBe(200);
    const receipt: unknown = await created.json();
    expect(receipt).toMatchObject({ commentRevision: 1, duplicateDelivery: false });
    expect(await (await submit(input)).json()).toMatchObject({ commentRevision: 1, duplicateDelivery: true });
    const changed = await submit({ ...input, operation: { ...operation, body: "changed" } });
    expect(changed.status).toBe(409);
    expect(await changed.json()).toEqual({ error: "idempotency_conflict" });

    const reply = { kind: "reply", threadId: operation.threadId, messageId: randomUUID(), body: "Viewer reply",
      mentionActorIds: [] };
    expect((await submit(mutation(reply, 1))).status).toBe(200);
    expect(await (await read()).json()).toMatchObject({ commentRevision: 2, threads: [{
      attachment: { status: "attached", anchor },
      messages: [{ actorId: h.actors.viewer!.principalId }, { actorId: h.actors.viewer!.principalId }],
    }] });
    const withoutDirectory = await (await read()).json() as CommentView;
    expect(withoutDirectory.threads[0]!.messages[0]).not.toHaveProperty("authorLabel");
    expect((await h.db.query("SELECT id FROM vera_project_write_sessions WHERE project_id=$1", [h.projectId])).rows)
      .toEqual([]);

    const members = url + "/mention-targets";
    expect((await h.request(members, "outsider")).status).toBe(403);
    expect((await h.request(project + "/members", "viewer")).status).toBe(403);
    for (const query of ["limit=101", "limit=1&limit=2", "afterActorId=bad", "include=roles"]) {
      expect((await h.request(members + "?" + query, "viewer")).status).toBe(400);
    }
    const ids = [h.actors.owner!, h.actors.editor!, h.actors.viewer!].map(actor => actor.principalId).sort();
    const first = await h.request(members + "?limit=1", "viewer");
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(await first.json()).toEqual({ targets: [{ actorId: ids[0] }], nextAfterActorId: ids[0] });
    expect(await (await h.request(members + "?afterActorId=" + ids[0], "viewer")).json())
      .toEqual({ targets: ids.slice(1).map(actorId => ({ actorId })), nextAfterActorId: null });
    // A disabled actor still has a project membership row.
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.outsider!.principalId, "viewer");
    await h.db.query("UPDATE vera_identity_actors SET disabled_at=now() WHERE id=$1", [h.actors.outsider!.principalId]);
    expect(await (await h.request(members, "viewer")).json()).toEqual({
      targets: ids.map(actorId => ({ actorId })), nextAfterActorId: null,
    });
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, null);
    expect(await (await h.request(members, "viewer")).json()).toEqual({
      targets: ids.filter(actorId => actorId !== h.actors.editor!.principalId).map(actorId => ({ actorId })),
      nextAfterActorId: null,
    });
    expect((await submit(mutation({ ...reply, messageId: randomUUID(),
      mentionActorIds: [h.actors.editor!.principalId] }, 2))).status).toBe(400);

    const legacy = new ProjectCommentService(h.pool, h.auth);
    const legacyThread = randomUUID();
    await legacy.applyOperation(h.projectId, h.actors.viewer!, mutation({ ...reply, kind: "create",
      threadId: legacyThread, messageId: randomUUID(), anchor }, 2));
    const view = await (await read()).json() as CommentView;
    expect(view.threads.find(thread => thread.id === legacyThread)?.attachment).toMatchObject({ status: "attached", anchor });
  } finally { await h.stop(); }
}, 45_000);

it("attributes saved messages and status changes for a Viewer through the account host", async () => {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    { owner: "Mira Lane", editor: "Jonah Reed", viewer: "Dana Park", outsider: "Private Name" });
  try {
    const project = `/authoring/projects/${h.projectId}`;
    const url = project + "/comments";
    const threadId = randomUUID();
    const anchor = { kind: "block", blockId: h.document.activeDraft.blocks[0]!.id };
    const post = (who: string, operation: object, expectedCommentRevision: number, lease?: string) =>
      h.request(url + "/operations", who, { method: "POST",
        headers: { "content-type": "application/json", ...(lease && { "x-vera-write-session": lease }) },
        body: JSON.stringify({ operation, expectedCommentRevision, clientMutationId: randomUUID() }) });
    const create = { kind: "create", threadId, messageId: randomUUID(), body: "Question",
      mentionActorIds: [h.actors.owner!.principalId], anchor,
      anchorCapture: { projectId: h.projectId, documentRevision: 0, anchor } };
    const forged = await post("viewer", { ...create, actorId: h.actors.owner!.principalId }, 0);
    expect(forged.status).toBe(400);
    expect((await post("viewer", create, 0)).status).toBe(200);
    expect((await post("editor", { kind: "reply", threadId, messageId: randomUUID(), body: "Answer",
      mentionActorIds: [] }, 1)).status).toBe(200);
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    for (const [index, kind] of ["resolve", "reopen", "resolve"].entries()) {
      expect((await post("editor", { kind, threadId }, index + 2, lease)).status).toBe(200);
    }
    const read = async () => {
      const response = await h.request(url, "viewer");
      expect(response.status).toBe(200);
      return (await response.json() as CommentView).threads[0]!;
    };
    const { rows } = await h.db.query<{ created_at: Date }>(
      "SELECT created_at FROM stt_comment_events WHERE project_id=$1 ORDER BY comment_revision", [h.projectId]);
    const times = rows.map(({ created_at }) => created_at.toISOString());
    const nameLookups = vi.spyOn(h.mode.identity, "displayNameFor");
    const saved = await read();
    expect(saved).toMatchObject({ resolved: true, messages: [
      { authorLabel: "Dana Park", postedAt: times[0] }, { authorLabel: "Jonah Reed", postedAt: times[1] },
    ], history: [
      { kind: "create" }, { kind: "reply" },
      ...["resolve", "reopen", "resolve"].map((kind, index) => ({ kind, authorLabel: "Jonah Reed", actedAt: times[index + 2] })),
    ] });
    expect(JSON.stringify(saved)).not.toContain("Mira Lane");
    expect(nameLookups.mock.calls.map(([, subject]) => subject).sort()).toEqual(["editor", "viewer"]);
    nameLookups.mockClear();
    const denied = await h.request(url, "outsider");
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: "action_not_allowed" });
    expect(nameLookups).not.toHaveBeenCalled();
    expect((await h.request(project + "/members", "viewer")).status).toBe(403);
    const forgedRead = await h.request(url + "?actorId=" + h.actors.owner!.principalId, "viewer");
    expect(forgedRead.status).toBe(400);
    expect(await forgedRead.text()).not.toContain("Mira Lane");
    expect(nameLookups).not.toHaveBeenCalled();
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, null);
    const after = await read();
    expect(after.messages[1]).toMatchObject({ body: "Answer", postedAt: times[1] });
    expect(after.messages[1]).not.toHaveProperty("authorLabel");
    expect(after.history.slice(2)).toMatchObject(
      ["resolve", "reopen", "resolve"].map((kind, index) => ({ kind, actedAt: times[index + 2] })));
    expect(JSON.stringify(after)).not.toContain("Jonah Reed");
  } finally { await h.stop(); }
}, 45_000);

it("validates live selection evidence and editing leases on new requests and replays", async () => {
  const h = await accountFixture(false, 60_000);
  const client = new CollaborationClient();
  let socket: Awaited<ReturnType<typeof connectCollaborationSocket>> | undefined;
  try {
    const project = `/authoring/projects/${h.projectId}`;
    const url = project + "/comments";
    const submit = (input: unknown, who: string, lease?: string) =>
      h.request(url + "/operations", who, { method: "POST", body: JSON.stringify(input),
        headers: { "content-type": "application/json", ...(lease && { "x-vera-write-session": lease }) } });
    const mutation = (operation: object, expectedCommentRevision: number) =>
      ({ operation, expectedCommentRevision, clientMutationId: randomUUID() });

    socket = await connectCollaborationSocket(client, h.origin.replace(/^http:/u, "ws:") +
      `/v1/projects/${h.projectId}/collaboration`, { authorization: h.bearers.editor! });
    const capture = async () => {
      await expect.poll(() => [client.state, client.status?.materialization], { timeout: 10_000 })
        .toEqual(["synced", "current"]);
      const { document } = client.read() as unknown as { document: ScriptDocumentV2 };
      const row = document.activeDraft.blocks[0];
      if (row?.type !== "narration" || !row.tokens[0]) throw new Error("Expected a narration word");
      const anchor: CommentAnchorV2 = { kind: "text", blockId: row.id,
        startTokenId: row.tokens[0].id, endTokenId: row.tokens[0].id };
      const evidence = await captureLiveCommentAnchor(client.doc, client.status!, anchor);
      if (!evidence?.liveText) throw new Error("Expected live text evidence");
      return evidence;
    };
    const captured = await capture();
    const threadId = randomUUID();
    const create = { kind: "create", threadId, messageId: randomUUID(), body: "On the original word",
      mentionActorIds: [], anchor: captured.anchor, anchorCapture: captured };
    const input = mutation(create, 0);
    const wrongQuote = { ...captured, liveText: { ...captured.liveText, quote: "another word" } };
    const mismatched = await submit({ ...input, operation: { ...create, anchorCapture: wrongQuote } }, "viewer");
    expect(mismatched.status).toBe(409);
    expect(await mismatched.json()).toEqual({ error: "version_conflict", commentAnchor: "selection_changed" });
    const created = await submit(input, "viewer");
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({ commentRevision: 1 });
    const read = async () => {
      const response = await h.request(url, "viewer");
      expect(response.status).toBe(200);
      return await response.json() as CommentView;
    };
    const attached = (await read()).threads[0]?.attachment;
    expect(attached).toMatchObject({ status: "attached", quotedText: "hello", anchor: captured.anchor });
    expect(attached).not.toHaveProperty("anchorCapture");
    client.change((root) => {
      const { document } = root as unknown as { document: ScriptDocumentV2 };
      const row = document.activeDraft.blocks[0];
      if (row?.type !== "narration") throw new Error("Expected a narration row");
      row.text = "goodbye";
    });
    await client.whenSynced();
    expect(client.status?.materialization).toBe("pending");
    const pending = await read();
    expect(pending.documentRevision).toBe(captured.documentRevision);
    expect(pending.threads[0]?.attachment)
      .toMatchObject({ status: "stale", quotedText: "hello", anchor: captured.anchor });
    const reply = mutation({ kind: "reply", threadId, messageId: randomUUID(),
      body: "Reply while the edit is pending", mentionActorIds: [] }, pending.commentRevision);
    expect((await submit(reply, "viewer")).status).toBe(200);
    expect(await (await submit(input, "viewer")).json()).toMatchObject({ commentRevision: 1, duplicateDelivery: true });
    expect((await h.documents.getDocument(h.projectId, h.actors.viewer!)).revision).toBe(captured.documentRevision);

    // A regular document request still flushes the pending live document.
    expect((await h.request(project + "/document", "viewer")).status).toBe(200);
    const updated = await capture();
    expect(updated.liveText?.quote).toBe("goodbye");

    const leaseResponse = await h.request(project + "/write-session", "editor", { method: "POST",
      headers: { "content-type": "application/json" }, body: "{}" });
    expect(leaseResponse.status).toBe(200);
    const { writeSessionId } = await leaseResponse.json() as { writeSessionId: string };
    const reattach = { kind: "reattach", threadId, anchor: updated.anchor, anchorCapture: updated };
    const { commentRevision } = await read();
    const repair = mutation(reattach, commentRevision);
    expect((await submit(repair, "viewer", writeSessionId)).status).toBe(403);
    expect((await submit(repair, "editor")).status).toBe(403);
    expect((await submit({ ...repair, writeSessionId }, "editor")).status).toBe(400);
    const staleRepair = await submit(mutation({ ...reattach, anchor: captured.anchor, anchorCapture: captured }, commentRevision),
      "editor", writeSessionId);
    expect(staleRepair.status).toBe(409);
    expect(await staleRepair.json()).toEqual({ error: "version_conflict", commentAnchor: "selection_changed" });
    expect((await submit(repair, "editor", writeSessionId)).status).toBe(200);
    expect((await read()).threads[0]?.attachment)
      .toMatchObject({ status: "attached", quotedText: "goodbye", anchor: updated.anchor });

    const resolve = mutation({ kind: "resolve", threadId }, commentRevision + 1);
    const reopen = mutation({ kind: "reopen", threadId }, commentRevision + 2);
    for (const request of [resolve, reopen]) {
      expect((await submit(request, "viewer", writeSessionId)).status).toBe(403);
      expect((await submit(request, "editor", writeSessionId)).status).toBe(200);
    }
    expect(await (await submit(repair, "editor", writeSessionId)).json())
      .toMatchObject({ commentRevision: commentRevision + 1, duplicateDelivery: true });
    const freshResolve = mutation({ kind: "resolve", threadId }, commentRevision + 3);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "viewer");
    expect((await submit(repair, "editor", writeSessionId)).status).toBe(403);
    expect((await submit(freshResolve, "editor", writeSessionId)).status).toBe(403);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
    expect((await submit(repair, "editor", writeSessionId)).status).toBe(403);
    const freshLease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const bearerResolve = await fetch(h.origin + `/v1/projects/${h.projectId}/comments/operations`, {
      method: "POST", headers: { authorization: h.bearers.editor!, "content-type": "application/json",
        "x-vera-write-session": freshLease }, body: JSON.stringify(freshResolve),
    });
    expect(bearerResolve.status).toBe(200);
  } finally { socket?.close(); if (socket) await socket.closed; client.destroy(); await h.stop(); }
}, 45_000);

it("Researcher reads and comments without a lease, cannot change thread status, and loses access on revocation", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
    const path = "/authoring/projects/" + h.projectId;
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const submit = (suffix: string, body: unknown) => h.request(path + suffix, "researcher", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const anchor = { kind: "block", blockId: h.document.activeDraft.blocks[0]!.id };
    const threadId = randomUUID();
    const input = { expectedCommentRevision: 0, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId, messageId: randomUUID(), body: "Researcher review",
        mentionActorIds: [], anchor, anchorCapture: { projectId: h.projectId, documentRevision: before.revision, anchor } } };
    expect((await h.request(path + "/comments", "researcher")).status).toBe(200);
    expect((await submit("/comments/operations", input)).status).toBe(200);
    expect(await (await submit("/comments/operations", input)).json()).toMatchObject({ duplicateDelivery: true });
    const persisted: unknown = await (await h.request(path + "/comments", "researcher")).json();
    expect(persisted).toMatchObject({ commentRevision: 1, threads: [{ id: threadId, messages: [
      { actorId: h.actors.researcher!.principalId, body: "Researcher review" },
    ] }] });
    for (const kind of ["resolve", "reopen"]) {
      expect((await submit("/comments/operations", { expectedCommentRevision: 1, clientMutationId: randomUUID(),
        operation: { kind, threadId } })).status).toBe(403);
    }
    expect((await submit("/write-session", {})).status).toBe(403);
    expect((await h.db.query("SELECT id FROM vera_project_write_sessions WHERE project_id=$1", [h.projectId])).rows).toEqual([]);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.researcher!.principalId, null);
    expect((await submit("/comments/operations", input)).status).toBe(403);
    expect((await h.request(path + "/comments", "researcher")).status).toBe(403);
    expect(await (await h.request(path + "/comments")).json()).toEqual(persisted);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  } finally { await h.stop(); }
}, 45_000);

it.each(["primary", "graphic overlay"] as const)("card discussion uses the acknowledged %s and allows Viewer creation without a lease", async kind => {
  const { document: seed } = JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
  const seedRow = seed.activeDraft.blocks[0];
  if (seedRow?.type !== "narration") throw new Error("Expected fixture narration");
  const eventId = randomUUID(), payloadId = randomUUID();
  if (kind === "graphic overlay") seedRow.overlayEvents.push({
    id: eventId, version: 1,
    payload: { kind: "visual", pictureKind: "graphic", payloadId, displayName: "Synthetic title",
      source: { kind: "graphic_revision", graphicId: randomUUID(), revisionId: randomUUID() },
      sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" },
    timing: { kind: "timed", durationMs: 1000, start: { kind: "word", anchor: {
      blockId: seedRow.id, tokenId: seedRow.tokens[0]!.id, affinity: "before",
      quotedWord: seedRow.tokens[0]!.value, anchorVersion: seedRow.version } } },
  });
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, seed);
  const client = new CollaborationClient();
  let socket: Awaited<ReturnType<typeof connectCollaborationSocket>> | undefined;
  try {
    const url = `/authoring/projects/${h.projectId}/comments`;
    const submit = (input: unknown, who = "viewer") => h.request(url + "/operations", who, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
    });
    socket = await connectCollaborationSocket(client, h.origin.replace(/^http:/u, "ws:") +
      `/v1/projects/${h.projectId}/collaboration`, { authorization: h.bearers.editor! });
    await expect.poll(() => [client.state, client.status?.materialization], { timeout: 10_000 })
      .toEqual(["synced", "current"]);
    // The Editor collaboration socket holds a legitimate write session. Capture
    // that baseline so creating a comment must not create or alter any session.
    const readLeases = async () => (await h.db.query<{ id: string; actor_id: string }>(
      "SELECT id,actor_id FROM vera_project_write_sessions WHERE project_id=$1 ORDER BY id", [h.projectId])).rows;
    const leases = await readLeases();
    expect(leases).toHaveLength(1);
    expect(leases[0]?.id).toEqual(expect.any(String));
    expect(leases[0]?.actor_id).toBe(h.actors.editor!.principalId);
    const { document } = client.read() as unknown as { document: ScriptDocumentV2 };
    const row = document.activeDraft.blocks[0];
    if (row?.type !== "narration") throw new Error("Expected a narration row");
    const slot = row.primaryVisualSequence?.slots.find(s => s.kind === "content");
    if (slot?.kind !== "content") throw new Error("Expected a content slot");
    const anchor: CommentAnchorV2 = { kind: "card", blockId: row.id, cardId: kind === "graphic overlay" ? eventId : slot.id };
    const capture = await captureLiveCommentAnchor(client.doc, client.status!, anchor);
    if (!capture) throw new Error("Missing acknowledged capture");
    expect(capture).not.toHaveProperty("liveText");
    const threadId = randomUUID();
    const operation = { kind: "create", threadId, messageId: randomUUID(), body: "Review this visual",
      mentionActorIds: [], anchor, anchorCapture: capture };
    const input = { expectedCommentRevision: 0, clientMutationId: randomUUID(), operation };
    expect((await submit(input, "outsider")).status).toBe(403);
    const missing: CommentAnchorV2 = { ...anchor, cardId: kind === "graphic overlay" ? payloadId : randomUUID() };
    expect((await submit({ ...input, operation: { ...operation, anchor: missing,
      anchorCapture: { ...capture, anchor: missing } } })).status).toBe(400);
    const stale = await submit({ ...input, operation: { ...operation,
      anchorCapture: { ...capture, liveSequence: client.status!.liveSequence + 1 } } });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ commentAnchor: "selection_changed" });
    const accepted = await submit(input);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ commentRevision: 1, duplicateDelivery: false });
    expect(await (await submit(input)).json()).toMatchObject({ commentRevision: 1, duplicateDelivery: true });
    expect(await (await h.request(url, "viewer")).json()).toMatchObject({ commentRevision: 1, threads: [
      { id: threadId, attachment: { status: "attached", anchor, quotedText: null },
        messages: [{ actorId: h.actors.viewer!.principalId, body: "Review this visual" }] },
    ] });
    expect(await readLeases()).toEqual(leases);
  } finally { socket?.close(); if (socket) await socket.closed; client.destroy(); await h.stop(); }
}, 45_000);

it("reattaches an unresolved orphan to one exact materialized card, not a payload alias or resolved thread", async () => {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    { editor: "Jonah Reed" });
  const client = new CollaborationClient();
  let socket: Awaited<ReturnType<typeof connectCollaborationSocket>> | undefined;
  try {
    const row = h.document.activeDraft.blocks[0];
    if (row?.type !== "narration" || !row.tokens[0] || !row.primaryVisualSequence?.slots[0]) throw new Error("Expected fixture row and card");
    const first = row.tokens[0], slot = row.primaryVisualSequence.slots[0];
    const service = new ProjectCommentService(h.pool,h.auth);
    const threadId = randomUUID(), resolvedId = randomUUID();
    const anchor: CommentAnchorV2 = {kind:"text",blockId:row.id,startTokenId:first.id,endTokenId:first.id};
    for (const [revision,id] of [threadId,resolvedId].entries()) {
      await service.applyOperation(h.projectId,h.actors.owner!,{expectedCommentRevision:revision,clientMutationId:randomUUID(),
        operation:{kind:"create",threadId:id,messageId:randomUUID(),body:"Keep this discussion",mentionActorIds:[],anchor}});
    }
    await service.applyOperation(h.projectId,h.actors.owner!,{expectedCommentRevision:2,clientMutationId:randomUUID(),
      operation:{kind:"resolve",threadId:resolvedId}});
    const edited = structuredClone(h.document);
    const next = edited.activeDraft.blocks[0];
    if (next?.type !== "narration" || !next.tokens[0]) throw new Error("Expected editable fixture row");
    const token = next.tokens[0], replacement = (token.value[0] === "j" ? "k" : "j") + token.value.slice(1);
    next.text = next.text.slice(0,token.startOffset) + replacement + next.text.slice(token.endOffset);
    token.value = replacement;
    next.version++;
    await h.documents.putDocument(h.projectId,h.actors.owner!,{expectedRevision:0,clientMutationId:randomUUID(),document:edited});
    const project = "/authoring/projects/" + h.projectId;
    const read = async () => await (await h.request(project+"/comments","editor")).json() as CommentView;
    socket = await connectCollaborationSocket(client,h.origin.replace(/^http:/u,"ws:")+
      "/v1/projects/"+h.projectId+"/collaboration",{authorization:h.bearers.editor!});
    await expect.poll(()=>[client.state,client.status?.materialization],{timeout:10_000}).toEqual(["synced","current"]);
    const card: CommentAnchorV2 = {kind:"card",blockId:row.id,cardId:slot.id};
    const capture = await captureLiveCommentAnchor(client.doc,client.status!,card);
    expect(capture).toBeTruthy();
    const before = await read();
    expect(before.threads.find(t=>t.id===threadId)?.attachment.status).toBe("stale");
    const lease = await h.auth.openWriteSession(h.projectId,h.actors.editor!);
    const submit = (input:object,who="editor")=>h.request(project+"/comments/operations",who,{method:"POST",
      headers:{"content-type":"application/json","x-vera-write-session":lease},body:JSON.stringify(input)});
    const body = {expectedCommentRevision:before.commentRevision,clientMutationId:randomUUID(),
      operation:{kind:"reattach",threadId,anchor:card,anchorCapture:capture}};
    expect((await submit(body,"viewer")).status).toBe(403);
    expect((await submit({...body,expectedCommentRevision:before.commentRevision-1})).status).toBe(409);
    const bogus = {...card,cardId:randomUUID()};
    expect((await submit({...body,operation:{...body.operation,anchor:bogus,anchorCapture:{...capture,anchor:bogus}}})).status).toBe(409);
    expect((await submit({...body,operation:{...body.operation,anchorCapture:{...capture,liveSequence:undefined}}})).status).toBe(409);
    expect((await submit({...body,operation:{...body.operation,threadId:resolvedId}})).status).toBe(400);
    expect(await read()).toEqual(before);
    const saved = await submit(body);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({commentRevision:before.commentRevision+1,duplicateDelivery:false});
    expect(await (await submit(body)).json()).toMatchObject({commentRevision:before.commentRevision+1,duplicateDelivery:true});
    const after = await read(), old = before.threads.find(t=>t.id===threadId), attached = after.threads.find(t=>t.id===threadId);
    expect(attached?.attachment).toMatchObject({status:"attached",anchor:card,quotedText:null});
    expect(attached?.messages).toEqual(old?.messages);
    expect(attached?.history.at(-1)).toMatchObject({kind:"reattach",actorId:h.actors.editor!.principalId,
      authorLabel:"Jonah Reed",actedAt:expect.stringMatching(/^\d{4}-\d\d-\d\dT/u) as unknown});
    expect(after.threads.find(t=>t.id===resolvedId)).toEqual(before.threads.find(t=>t.id===resolvedId));
    const undo = {expectedCommentRevision:after.commentRevision,clientMutationId:randomUUID(),
      operation:{kind:"reattach_history",threadId,originalOperationId:body.clientMutationId,direction:"undo"}};
    expect((await submit(undo,"viewer")).status).toBe(403);
    expect((await submit({...undo,operation:{...undo.operation,reattachHistory:{}}})).status).toBe(400);
    expect((await submit({...undo,expectedCommentRevision:after.commentRevision-1})).status).toBe(409);
    expect((await submit(undo)).status).toBe(200);
    expect(await (await submit(undo)).json()).toMatchObject({commentRevision:after.commentRevision+1,duplicateDelivery:true});
    const undone = await read();
    expect(undone.threads.find(t=>t.id===threadId)?.attachment).toEqual(old?.attachment);
    expect(undone.threads.find(t=>t.id===threadId)?.messages).toEqual(old?.messages);
    const redo = {expectedCommentRevision:undone.commentRevision,clientMutationId:randomUUID(),operation:{...undo.operation,direction:"redo"}};
    expect((await submit(redo)).status).toBe(200);
    expect(await (await submit(redo)).json()).toMatchObject({commentRevision:undone.commentRevision+1,duplicateDelivery:true});
    const redone = await read();
    expect(redone.threads.find(t=>t.id===threadId)?.attachment).toEqual(attached?.attachment);
    expect(redone.threads.find(t=>t.id===resolvedId)).toEqual(before.threads.find(t=>t.id===resolvedId));
    expect(redone.documentRevision).toBe(before.documentRevision);

  } finally { socket?.close(); if (socket) await socket.closed; client.destroy(); await h.stop(); }
}, 90_000);
