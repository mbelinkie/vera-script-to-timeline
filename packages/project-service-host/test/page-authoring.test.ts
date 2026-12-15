import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createPage } from "@vera/contracts/page-revision";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { accountFixture } from "./account-fixture.js";

it("routes strict Page commands through authenticated account host and verifies actual Research raster bytes", async () => {
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC", "base64");
  const researchProjectId = randomUUID(), sourceId = randomUUID(), pageId = randomUUID();
  const revision = createPage({ pageId, sourceId, capture: { captureId: randomUUID(), width: 1, height: 1,
    rasterDigest: "sha256:" + createHash("sha256").update(bytes).digest("hex") }, savedAt: "2026-12-15T01:00:00.000Z" }).revisions[0]!;
  const read = vi.fn().mockResolvedValue({ revision, bytes });
  const researchFor = vi.fn().mockResolvedValue({ latestPage: vi.fn().mockResolvedValue(revision), exactPageRaster: read });
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, { researchFor });
  try {
    const occurrenceId = randomUUID();
    const document = structuredClone(h.document);
    document.activeDraft.blocks.push({ type: "visual_only", id: randomUUID(), orderKey: "zzzz", version: 1,
      payload: { kind: "visual", payloadId: occurrenceId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
        source: { kind: "url", url: "https://example.com/article" } }, visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } });
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document });
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const writeSessionId = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const route = `/authoring/projects/${h.projectId}/document/page-authoring/operations`;
    const input = { occurrenceId, expectedRevision: before.revision, expectedDigest: before.digest, clientMutationId: randomUUID(),
      command: { kind: "insert_research", target: { researchProjectId, sourceId, pageId, revision: revision.revision, revisionHash: revision.revisionHash },
        framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } } } };
    const post = (who: string, body: unknown) => h.request(route, who, { method: "POST",
      headers: { "content-type": "application/json", "x-vera-write-session": writeSessionId }, body: JSON.stringify(body) });
    expect((await post("viewer", input)).status).toBe(403);
    expect((await post("outsider", input)).status).toBe(403);
    expect((await post("editor", { ...input, authorized: true })).status).toBe(400);
    expect(researchFor).not.toHaveBeenCalled();
    read.mockResolvedValueOnce({ revision, bytes: Buffer.from("forged") });
    expect((await post("editor", input)).status).toBe(503);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
    const response = await post("editor", input);
    expect(response.status).toBe(200);
    const receipt: unknown = await response.json();
    expect(receipt).toMatchObject({ revision: before.revision + 1 });
    expect(researchFor).toHaveBeenLastCalledWith(h.actors.editor);
    expect((await post("editor", input)).status).toBe(200);
    expect(read).toHaveBeenCalledTimes(2);
    await h.restart();
    const reloaded = await h.request(`/authoring/projects/${h.projectId}/document`, "editor");
    expect(reloaded.status).toBe(200);
    const saved = await reloaded.json() as { revision: number; document: ScriptDocumentV2 };
    expect(saved.revision).toBe(before.revision + 1);
    const block = saved.document.activeDraft.blocks.find(b => b.type === "visual_only" && b.payload.payloadId === occurrenceId);
    expect(block).toMatchObject({ payload: {
      payloadId: occurrenceId, source: { kind: "research_page_revision", researchProjectId, sourceId, pageId,
        revision: revision.revision, revisionHash: revision.revisionHash, captureId: revision.capture.captureId,
        rasterDigest: revision.capture.rasterDigest, width: 1, height: 1 },
      pageFraming: input.command.framing,
    } });
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "viewer");
    expect((await post("editor", input)).status).toBe(403);
  } finally { await h.stop(); }
}, 90_000);
