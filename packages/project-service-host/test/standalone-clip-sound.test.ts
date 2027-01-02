import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { researchCandidate, researchId, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import { docOf } from "../../contracts/test/support/helper-examples-v2.js";
import type { RowEditResultV2 } from "@vera/contracts/authoring-v2-rows";
import { createAuthoringHandler } from "../src/authoring.js";

it.each([
  ["audible", "full", true], ["silent", "full", false], ["wrong owner", "full", false],
  ["stale head", "full", false], ["viewer", "full", false], ["no-op", "mute", false],
  ["mute", "mute", true], ["quiet history", "quiet", true], ["forged history", "quiet", false],
] as const)("prepares only an authorized exact sound change: %s", async (mode, policy, ok) => {
  const root = await mkdtemp(join(tmpdir(), "vera-sound-command-"));
  try {
    const candidate = researchCandidate(), row = researchOccurrence(920100);
    row.frameBinding!.loggedStartFrame = 0;
    if (mode === "mute") row.payload.audioPolicy = "full";
    const document = docOf(row);
    document.rowTransitions = [{ id: researchId(920600), toRowId: row.id, effect: "Cross Dissolve",
      settings: { alignment: "right", durationFrames: 12 }, state: "active" }];
    const history = structuredClone(document);
    const old = history.activeDraft.blocks[0]!;
    if (old.type !== "visual_only") throw Error("fixture");
    old.payload.audioPolicy = mode === "forged history" ? "full" : "quiet";
    const hash = "sha256:" + "a".repeat(64);
    const map = { decodedPackageFrameCount: row.frameBinding!.loggedEndFrame, probeHash: hash,
      sourceAudioStreamMappings: mode === "silent" ? [] : [{ streamIndex: 1, sampleRate: 48000, audioHash: hash, probeHash: hash }] };
    const descriptor = { owner: { kind: "visual_only_block", blockId: mode === "wrong owner" ? researchId(920500) : row.id },
      payloadId: row.payload.payloadId, mediaReferenceId: row.frameBinding!.mediaReferenceId,
      sourceSnapshot: { system: "research", snapshotId: candidate.id, version: candidate.version, probeHash: hash }, sourceFrameMap: map };
    const worker = join(root, "worker");
    await writeFile(worker, '#!' + process.execPath + '\nprocess.stdin.resume(); process.stdin.on("end", () => process.stdout.write(' +
      JSON.stringify(JSON.stringify({ binding: row.frameBinding, descriptor, sourceFrameMap: map })) + '));\n', { mode: 0o700 });
    const catalog = { projects: vi.fn(() => Promise.resolve([{ id: candidate.projectId, name: "Fixture" }])),
      clips: vi.fn(() => Promise.resolve([candidate])), clip: vi.fn(() => Promise.resolve(candidate)) };
    const authorizeTimelineProject = vi.fn(() => Promise.resolve());
    const origin = "http://127.0.0.1:38429";
    let reads = 0;
    const projects = vi.fn((request: Request) => {
      expect(request.method).toBe("GET");
      const path = new URL(request.url).pathname;
      if (path.endsWith("/access")) return Promise.resolve(Response.json({ role: mode === "viewer" ? "viewer" : "editor" }));
      if (path.endsWith("/history/3")) return Promise.resolve(Response.json({ document: history, revision: 3, digest: hash }));
      reads++;
      return Promise.resolve(Response.json({ document, revision: mode === "stale head" && reads > 1 ? 5 : 4, digest: hash }));
    });
    const host = createAuthoringHandler(origin, "Bearer synthetic", projects, { catalog, authorizeTimelineProject }, true,
      authorizeTimelineProject, { cwd: root, mediaRoot: root, exportRoot: root, projectId: document.projectId, python: worker });
    const command = { kind: "set_visual_only_clip_audio_policy", rowId: row.id, payloadId: row.payload.payloadId,
      expectedRowVersion: row.version, expectedPolicy: row.payload.audioPolicy, policy,
      ...(policy === "quiet" ? { historyRevision: 3 } : {}) };
    const result = await host.handle(new Request(origin + "/authoring/command", {
      method: "POST", headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1",
        "Sec-Fetch-Site": "same-origin", Origin: origin },
      body: JSON.stringify({ document, command, expectedRowEditRevision: 0 }),
    })) as Response;
    const value = await result.json() as RowEditResultV2;
    if (mode === "viewer") expect(result.status).toBe(403);
    else {
      expect(result.status, JSON.stringify(value)).toBe(200);
      expect(value.ok, JSON.stringify(value)).toBe(ok);
      if (ok) {
        const placed = value.document.activeDraft.blocks[0];
        expect(placed?.type).toBe("visual_only");
        if (placed?.type !== "visual_only") throw Error("Expected visual-only clip");
        expect(placed.payload.audioPolicy).toBe(policy);
        expect(value.document.rowTransitions).toEqual(document.rowTransitions);
      }
      else expect(value.document).toEqual(document);
    }
    if (["no-op", "mute", "viewer", "forged history"].includes(mode)) expect(catalog.clip).not.toHaveBeenCalled();
    expect(row.payload.audioPolicy).toBe(mode === "mute" ? "full" : "mute");
    if (["audible", "silent", "wrong owner", "stale head"].includes(mode)) {
      reads = 0;
      const evidence = await host.handle(new Request(origin + "/authoring/research-media", {
        method: "POST", headers: { "Content-Type": "application/json", "X-VERA-Authoring": "1",
          "Sec-Fetch-Site": "same-origin", Origin: origin },
        body: JSON.stringify({ timelineProjectId: document.projectId, clipRowId: row.id,
          expectedRevision: 4, expectedDigest: hash, expectedRowEditRevision: 0, action: "sound" }),
      })) as Response;
      expect(evidence.status).toBe(mode === "stale head" ? 409 : mode === "wrong owner" ? 422 : 200);
      if (evidence.ok) expect(await evidence.json()).toEqual({ audio: mode, revision: 4, digest: hash });
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
