import { randomUUID } from "node:crypto";
import type { CheckpointPage, DocumentHistoryPage } from "@vera/project-documents";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

it.each([false, true])("names real host history authors without an override (local identity: %s)", async (localIdentity) => {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    { owner: "Owner Example", editor: "Editor Example", outsider: "Foreign Example" }, localIdentity);
  try {
    const path = localIdentity ? "/v1/projects/" : "/authoring/projects/";
    const get = (suffix: string, who: string, projectId = h.projectId) => localIdentity
      ? fetch(h.origin + path + projectId + suffix, { headers: { authorization: h.bearers[who]! } })
      : h.request(path + projectId + suffix, who);
    const owner = h.actors.owner!, editor = h.actors.editor!, viewer = h.actors.viewer!;
    // A formerly editing Viewer remains an immutable author but has no configured name.
    await h.auth.changeMembership(h.projectId, owner, viewer.principalId, "editor");
    await h.documents.putDocument(h.projectId, viewer, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: { ...h.document, title: "Unnamed author" },
    });
    await h.auth.changeMembership(h.projectId, owner, viewer.principalId, "viewer");
    const saved = await h.documents.putDocument(h.projectId, editor, {
      expectedRevision: 1, clientMutationId: randomUUID(), document: { ...h.document, title: "Named editor" },
    });
    const checkpointId = randomUUID();
    await h.documents.createCheckpoint(h.projectId, editor, {
      checkpointId, clientMutationId: randomUUID(), sourceRevision: 2, name: "Named checkpoint",
    });
    await h.documents.approveCheckpoint(h.projectId, owner, checkpointId, { clientMutationId: randomUUID() });
    for (const who of ["owner", "editor", "viewer"]) {
      const response = await get("/history", who);
      expect(response.status).toBe(200);
      const page = await response.json() as DocumentHistoryPage;
      expect(page.revisions.map(row => [row.actorId, row.actorDisplayName])).toEqual([
        [editor.principalId, "Editor Example"], [viewer.principalId, undefined], [owner.principalId, "Owner Example"],
      ]);
      expect(page.revisions[0]).toMatchObject({ revision: 2, digest: saved.digest });
      expect(page.revisions[1]).not.toHaveProperty("actorDisplayName");
      expect(JSON.stringify(page)).not.toMatch(/Foreign Example|https:\/\/account\.synthetic\.test|urn:vera:stt:development-qa/);
      const checkpoints = await get("/checkpoints", who);
      expect(checkpoints.status).toBe(200);
      const list = await checkpoints.json() as CheckpointPage;
      expect(list.checkpoints[0]).toMatchObject({ checkpointId, createdBy: editor.principalId,
        createdByDisplayName: "Editor Example", approvedByDisplayName: "Owner Example",
        approval: { approvedBy: owner.principalId } });
    }
    const roster = await get("/members", "owner");
    expect(roster.status).toBe(200);
    const members = (await roster.json() as { members: Array<{ actorId: string; role: string; membershipVersion: number; displayName?: string }> }).members;
    expect(members).toHaveLength(3);
    for (const expected of [
      { actorId: owner.principalId, role: "producer", membershipVersion: 1, displayName: "Owner Example" },
      { actorId: editor.principalId, role: "editor", membershipVersion: 1, displayName: "Editor Example" },
      { actorId: viewer.principalId, role: "viewer", membershipVersion: 3 },
    ]) expect(members).toContainEqual(expected);
    for (const who of ["editor", "viewer", "outsider"]) expect((await get("/members", who)).status).toBe(403);
    expect((await get("/history", "outsider")).status).toBe(403);
    expect((await get("/history", "owner", randomUUID())).status).toBe(403);
    // A named former editor retains their own attribution when demoted to Viewer,
    // but the confidential roster remains forbidden.
    await h.auth.changeMembership(h.projectId, owner, editor.principalId, "viewer");
    const demoted = await get("/history", "editor");
    expect(demoted.status).toBe(200);
    expect((await demoted.json() as DocumentHistoryPage).revisions[0]).toMatchObject({
      actorId: editor.principalId, actorDisplayName: "Editor Example", digest: saved.digest,
    });
    expect((await get("/members", "editor")).status).toBe(403);
    await h.auth.changeMembership(h.projectId, owner, editor.principalId, null);
    expect((await get("/history", "editor")).status).toBe(403);
    const after = await get("/history", "viewer");
    expect(after.status).toBe(200);
    const page = await after.json() as DocumentHistoryPage;
    expect(page.revisions[0]).toMatchObject({ actorId: editor.principalId, digest: saved.digest });
    expect(page.revisions[0]).not.toHaveProperty("actorDisplayName");
    const checkpointAfter = await (await get("/checkpoints", "viewer")).json() as CheckpointPage;
    expect(checkpointAfter.checkpoints[0]).not.toHaveProperty("createdByDisplayName");
    expect(checkpointAfter.checkpoints[0]).toMatchObject({ approvedByDisplayName: "Owner Example" });
  } finally { await h.stop(); }
}, 120_000);

it.each([false, true])("shortens only unambiguous History names across the project (local identity: %s)", async (localIdentity) => {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    { owner: "Mira Chen", editor: "Jonah Lee", viewer: "mira Park", outsider: "Jonah Hart" }, localIdentity);
  try {
    const owner = h.actors.owner!, editor = h.actors.editor!;
    await h.documents.putDocument(h.projectId, editor, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: { ...h.document, title: "Editor revision" },
    });
    const checkpointId = randomUUID();
    await h.documents.createCheckpoint(h.projectId, editor, {
      checkpointId, clientMutationId: randomUUID(), sourceRevision: 1, name: "Named checkpoint",
    });
    await h.documents.approveCheckpoint(h.projectId, owner, checkpointId, { clientMutationId: randomUUID() });
    const get = (suffix: string, who: string) => {
      const headers = { "x-vera-history-first-names": "1" };
      return localIdentity
        ? fetch(h.origin + "/v1/projects/" + h.projectId + suffix, { headers: { ...headers, authorization: h.bearers[who]! } })
        : h.request("/authoring/projects/" + h.projectId + suffix, who, { headers });
    };
    const versions = new Set<string>();
    for (const who of ["owner", "editor", "viewer"]) {
      const history = await get("/history", who);
      expect(history.status).toBe(200);
      const page = await history.json() as DocumentHistoryPage & { authorLabelsVersion: string };
      expect(page).toMatchObject({ revisions: [
        { actorDisplayName: "Jonah" }, { actorDisplayName: "Mira Chen" },
      ] });
      expect(page.authorLabelsVersion).toMatch(/^sha256:[a-f0-9]{64}$/u);
      versions.add(page.authorLabelsVersion);
      const checkpoints = await get("/checkpoints", who);
      expect(checkpoints.status).toBe(200);
      expect(await checkpoints.json()).toMatchObject({ checkpoints: [
        { createdByDisplayName: "Jonah", approvedByDisplayName: "Mira Chen" },
      ], authorLabelsVersion: page.authorLabelsVersion });
    }
    expect(versions.size).toBe(1);
    await h.auth.changeMembership(h.projectId, owner, h.actors.viewer!.principalId, null);
    const after = await (await get("/history", "editor")).json() as DocumentHistoryPage & { authorLabelsVersion: string };
    expect(after.revisions[1]?.actorDisplayName).toBe("Mira");
    expect(versions.has(after.authorLabelsVersion)).toBe(false);
    expect((await get("/history", "outsider")).status).toBe(403);
  } finally { await h.stop(); }
}, 120_000);
