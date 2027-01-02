import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { insertResearchClipBrowserV2 } from "@vera/contracts/authoring-v2";
import { researchCandidate, researchId, researchOccurrence, researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import type { AuthoringResearchAccess } from "../src/authoring.js";
import { handleResearchMedia } from "../src/research-media-authoring.js";

it.each([
  { mode: "fresh audio", policy: "full", status: 200 },
  { mode: "fresh audio with transition", policy: "full", status: 200 },
  { mode: "verified no audio", policy: "mute", status: 200 },
  { mode: "legacy audio", policy: "mute", status: 200 },
  { mode: "unknown audio", policy: "mute", status: 422 },
  { mode: "unverified silence", policy: "mute", status: 422 },
  { mode: "wrong probe", policy: "mute", status: 422 },
  { mode: "wrong owner", policy: "mute", status: 422 },
  { mode: "stale owner", policy: "mute", status: 409 },
])("binds a gap only with scoped evidence: $mode", async ({ mode, policy, status }) => {
  const root = await mkdtemp(join(tmpdir(), "vera-gap-audio-"));
  try {
    const candidate = researchCandidate();
    const base = researchStashFixture(false).doc;
    let next = 990100;
    const inserted = insertResearchClipBrowserV2(base, candidate, {
      expectedDocumentRevision: 0, researchProjectId: candidate.projectId,
      clipId: candidate.id, clipVersion: candidate.version,
      placement: { kind: "gap", destination: { sectionId: null, afterRowId: null, beforeRowId: null } },
    }, () => researchId(next++));
    expect(inserted.ok, JSON.stringify(inserted.diagnostics)).toBe(true);
    const document = inserted.document;
    if (mode === "legacy audio") document.activeDraft.blocks = [researchOccurrence(990100, false)];
    const row = document.activeDraft.blocks[0];
    if (row?.type !== "visual_only") throw Error("Expected clip");
    if (mode === "fresh audio with transition") document.rowTransitions = [{ id: researchId(990300),
      toRowId: row.id, effect: "Cross Dissolve", settings: { alignment: "right", durationFrames: 12 }, state: "active" }];
    const savedTransitions = structuredClone(document.rowTransitions);
    const binding = { clipId: candidate.id, clipVersion: candidate.version, mediaReferenceId: researchId(990200),
      loggedStartFrame: 0, loggedEndFrame: 96 };
    const hash = "sha256:" + "a".repeat(64);
    const map = { decodedPackageFrameCount: 96, probeHash: mode === "unverified silence" ? undefined : hash,
      sourceAudioStreamMappings: (mode === "verified no audio" || mode === "unverified silence") ? [] : mode === "unknown audio" ? undefined :
        [{ streamIndex: 1, sampleRate: 48000, audioHash: hash, probeHash: hash }] };
    const descriptor = { payloadId: row.payload.payloadId,
      owner: { kind: "visual_only_block", blockId: mode === "wrong owner" ? researchId(990201) : row.id },
      mediaReferenceId: binding.mediaReferenceId,
      sourceSnapshot: { system: "research", snapshotId: candidate.id, version: candidate.version, probeHash: mode === "wrong probe" ? "sha256:" + "b".repeat(64) : map.probeHash },
      sourceFrameMap: map };
    const worker = join(root, "worker");
    await writeFile(worker, '#!/usr/bin/env node\nprocess.stdin.resume(); process.stdin.on("end", () => process.stdout.write(' +
      JSON.stringify(JSON.stringify({ binding, sourceFrameMap: map, descriptor })) + '));\n', { mode: 0o700 });
    const catalog: AuthoringResearchAccess["catalog"] = {
      projects: vi.fn(() => Promise.resolve([])), clips: vi.fn(() => Promise.resolve([])),
      clip: vi.fn(() => Promise.resolve(candidate)),
    };
    const authorizeTimelineProject = vi.fn<AuthoringResearchAccess["authorizeTimelineProject"]>(() => Promise.resolve());
    let head = { document, revision: 4, digest: hash };
    let reads = 0;
    const projects = vi.fn(async (request: Request) => {
      if (request.method === "PUT") {
        const body = await request.json() as { document: typeof document; expectedRevision: number };
        expect(body.expectedRevision).toBe(head.revision);
        head = { ...head, document: body.document, revision: head.revision + 1 };
        return Response.json(head);
      }
      reads++;
      return Response.json(mode === "stale owner" && reads > 1 ? { ...head, revision: 5 } : head);
    });
    const post = () => handleResearchMedia(new Request("http://localhost/authoring/research-media", {
      method: "POST", body: JSON.stringify({ timelineProjectId: document.projectId, clipRowId: row.id,
        action: "bind", expectedRevision: head.revision, expectedDigest: head.digest,
        expectedRowEditRevision: head.document.rowEditRevision ?? 0 }),
    }), { projectId: document.projectId, cwd: root, mediaRoot: root, python: worker },
    { catalog, authorizeTimelineProject }, projects, "synthetic");
    const result = await post();
    expect(result.status, await result.clone().text()).toBe(status);
    const writes = () => projects.mock.calls.filter(([request]) => request.method === "PUT").length;
    if (status === 200) {
      expect(writes()).toBe(1);
      expect(head.document.activeDraft.blocks[0]).toMatchObject({ frameBinding: binding, payload: { audioPolicy: policy },
        visualOnlyTiming: { selectedSourceRange: { startFrame: 0, durationFrames: 96 } } });
      expect(head.document.activeDraft.blocks[0]).not.toHaveProperty("researchGapAudioDefaultPending");
      expect(head.document.rowTransitions).toEqual(savedTransitions);
      expect((await post()).status).toBe(200);
      expect(writes()).toBe(1);
    } else {
      expect(writes()).toBe(0);
      expect(head.document.activeDraft.blocks[0]).toEqual(row);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
