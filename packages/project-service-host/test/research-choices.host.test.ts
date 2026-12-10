import { randomUUID } from "node:crypto";

import { ResearchReadDeniedError, type ResearchAuthorizedReadPort } from "@vera/project-documents";
import { afterEach, describe, expect, it, vi } from "vitest";
import { researchCandidate, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import { accountFixture } from "./account-fixture.js";

type Host = Awaited<ReturnType<typeof accountFixture>>;
type Actor = "editor" | "viewer" | "outsider";
const hosts: Host[] = [];

vi.setConfig({ testTimeout: 90_000 });
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

const headers = (host: Host, who: Actor) => ({ Authorization: host.bearers[who]! });
const get = (host: Host, path: string, who: Actor = "editor") =>
  fetch(host.origin + path, { headers: headers(host, who) });
const post = (host: Host, path: string, body: unknown, who: Actor = "editor") =>
  fetch(host.origin + path, {
    method: "POST", headers: { ...headers(host, who), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

async function expectRefusal(response: Response, status: number, error: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error });
}

describe("Research choices host mount", () => {
  it("serves Editor list, compare, Keep and Update, with per-request authorization", async () => {
    const allowed = new Set<string>();
    const reads: Array<{ principalId: string; researchProjectId: string; clipId: string }> = [];
    const latest = { ...researchCandidate(), version: 4, englishText: "Changed text in Research" };
    const port: ResearchAuthorizedReadPort = {
      readCurrentClip(principal, researchProjectId, clipId) {
        reads.push({ principalId: principal.principalId, researchProjectId, clipId });
        if (!allowed.has(principal.principalId)) return Promise.reject(new ResearchReadDeniedError());
        if (researchProjectId !== latest.projectId || clipId !== latest.id) {
          return Promise.reject(new Error("Unexpected synthetic Research target"));
        }
        return Promise.resolve(latest);
      },
    };
    const host = await accountFixture(false, undefined, port);
    hosts.push(host);
    const owner = host.actors.owner!;
    const editor = host.actors.editor!;
    allowed.add(editor.principalId);
    const occurrence = researchOccurrence(928100, true);
    const document = structuredClone(host.document);
    document.activeDraft.blocks.push(occurrence);
    await host.documents.putDocument(host.projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(), document,
    });
    const before = await host.documents.getDocument(host.projectId, owner);
    expect(before.revision).toBe(1);
    const history = await host.documents.listDocumentRevisions(host.projectId, owner);
    const base = "/v1/projects/" + host.projectId + "/research-choices";
    const comparison = base + "/compare?occurrenceId=" + occurrence.id;
    const input = (choice: "keep" | "update") => ({
      choice, occurrenceId: occurrence.id, researchProjectId: latest.projectId, clipId: latest.id,
      expectedRevision: before.revision, expectedClipVersion: 3, expectedLatestVersion: 4,
      ...(choice === "update" ? { clientMutationId: randomUUID() } : {}),
    });

    const list = await get(host, base);
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      revision: before.revision, digest: before.digest,
      occurrences: [{ occurrenceId: occurrence.id, pinnedVersion: 3,
        latestVersion: 4, state: "update_available" }],
    });
    expect(reads).toHaveLength(1);
    const compare = await get(host, comparison);
    expect(compare.status).toBe(200);
    expect(await compare.json()).toMatchObject({
      revision: before.revision, occurrenceId: occurrence.id,
      assessment: { kind: "update_available", pinned: { clipVersion: 3, englishText: "Frozen English text" },
        latest: { clipVersion: 4, englishText: latest.englishText } },
    });
    expect(reads).toHaveLength(2);

    // Viewers may view under the existing policy, but may not make choices.
    // A non-member may neither read nor choose. No refusal may reach Research.
    for (const choice of ["keep", "update"] as const) {
      await expectRefusal(await post(host, base + "/choice", input(choice), "viewer"), 403, "action_not_allowed");
      await expectRefusal(await post(host, base + "/choice", input(choice), "outsider"), 403, "action_not_allowed");
    }
    await expectRefusal(await get(host, base, "outsider"), 403, "action_not_allowed");
    await expectRefusal(await get(host, comparison, "outsider"), 403, "action_not_allowed");
    expect(reads).toHaveLength(2);

    // Research revokes the Editor after Compare but before the Update.
    allowed.delete(editor.principalId);
    await expectRefusal(await post(host, base + "/choice", input("update")), 403, "action_not_allowed");
    expect(reads).toHaveLength(3);
    expect(await host.documents.getDocument(host.projectId, owner)).toEqual(before);
    expect(await host.documents.listDocumentRevisions(host.projectId, owner)).toEqual(history);
    allowed.add(editor.principalId);

    const keep = await post(host, base + "/choice", input("keep"));
    expect(keep.status).toBe(200);
    expect(await keep.json()).toMatchObject({
      choice: "keep", revision: before.revision, digest: before.digest, unchanged: true,
    });
    expect(reads).toHaveLength(4);
    expect(await host.documents.getDocument(host.projectId, owner)).toEqual(before);
    expect(await host.documents.listDocumentRevisions(host.projectId, owner)).toEqual(history);

    const update = await post(host, base + "/choice", input("update"));
    expect(update.status).toBe(200);
    const after = await host.documents.getDocument(host.projectId, owner);
    expect(after.revision).toBe(before.revision + 1);
    expect(await update.json()).toMatchObject({ revision: after.revision, digest: after.digest });
    const updatedRow = after.document.activeDraft.blocks.find((row) => row.id === occurrence.id);
    if (updatedRow?.type !== "visual_only") throw new Error("Updated Research occurrence missing");
    expect(updatedRow.researchClip).toMatchObject({ clipVersion: 4, englishText: latest.englishText });
    expect(updatedRow.frameBinding).toBeUndefined();
    expect(updatedRow.visualOnlyTiming.selectedSourceRange).toBeUndefined();
    expect((await host.documents.listDocumentRevisions(host.projectId, owner)).revisions)
      .toHaveLength(history.revisions.length + 1);
    expect(reads).toEqual(Array.from({ length: 5 }, () => ({
      principalId: editor.principalId, researchProjectId: latest.projectId, clipId: latest.id,
    })));
  });

  it("fails closed with 503 without a port while the ordinary document route remains available", async () => {
    const host = await accountFixture();
    hosts.push(host);
    const base = "/v1/projects/" + host.projectId + "/research-choices";
    const choice = {
      choice: "update", occurrenceId: randomUUID(), researchProjectId: randomUUID(), clipId: randomUUID(),
      expectedRevision: 0, expectedClipVersion: 3, expectedLatestVersion: 4, clientMutationId: randomUUID(),
    };
    await expectRefusal(await get(host, base), 503, "service_unavailable");
    await expectRefusal(await get(host, base + "/compare?occurrenceId=" + choice.occurrenceId), 503, "service_unavailable");
    await expectRefusal(await post(host, base + "/choice", choice), 503, "service_unavailable");
    const document = await get(host, "/v1/projects/" + host.projectId + "/document");
    expect(document.status).toBe(200);
    expect(await document.json()).toMatchObject({ projectId: host.projectId, revision: 0 });
  });
});
