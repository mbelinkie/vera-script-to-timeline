import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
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
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, null);
    expect(await (await h.request(members, "viewer")).json()).toEqual({
      targets: ids.filter(actorId => actorId !== h.actors.editor!.principalId).map(actorId => ({ actorId })),
      nextAfterActorId: null,
    });
    expect((await submit(mutation({ ...reply, messageId: randomUUID(),
      mentionActorIds: [h.actors.editor!.principalId] }, 2))).status).toBe(400);
  } finally { await h.stop(); }
}, 45_000);
