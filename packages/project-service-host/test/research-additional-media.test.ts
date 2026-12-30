import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ProjectAuthError } from "@vera/project-authorization";
import { plainLibraryClip, researchCandidate, researchId, researchOccurrence, researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import type { AuthoringResearchAccess } from "../src/authoring.js";
import { handleResearchMedia } from "../src/research-media-authoring.js";

it("resolves only the exact additional placement and refuses ambiguous, stale, unauthorized or writable requests (#2246)", async () => {
  const root = await mkdtemp(join(tmpdir(), "vera-additional-media-"));
  try {
    const row = researchOccurrence(900100);
    const first = { payload: { ...row.payload, payloadId: researchId(900102) }, researchClip: row.researchClip!,
      frameBinding: row.frameBinding!, visualOnlyTiming: { kind: "visual_only" as const,
        selectedSourceRange: { startFrame: 30, durationFrames: 5 } } };
    const second = { ...structuredClone(first), payload: { ...first.payload, payloadId: researchId(900103) },
      visualOnlyTiming: { kind: "visual_only" as const, selectedSourceRange: { startFrame: 50, durationFrames: 7 } } };
    row.additionalVisuals = [first, second];
    const document = researchStashFixture().doc;
    document.activeDraft.blocks = [row];
    const head = { document, revision: 4, digest: "sha256:" + "a".repeat(64) };
    const worker = join(root, "worker"), trace = join(root, "trace.jsonl");
    // A test double for the media subprocess records the real handler's input.
    // The mounted browser regression separately exercises actual media bytes.
    await writeFile(worker, `#!/usr/bin/env node
const fs = require("node:fs");
let input = "";
process.stdin.on("data", chunk => { input += chunk; });
process.stdin.on("end", () => {
  const command = JSON.parse(input);
  fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify(command) + "\\n");
  process.stdout.write(command.action === "resolve" ? ${JSON.stringify(JSON.stringify({ binding: row.frameBinding }))} : "synthetic-preview");
});
`, { mode: 0o700 });
    const catalog: AuthoringResearchAccess["catalog"] = {
      projects: vi.fn(() => Promise.resolve([{ id: researchCandidate().projectId, name: "synthetic" }])),
      clips: vi.fn(() => Promise.resolve([])), clip: vi.fn(() => Promise.resolve(researchCandidate())),
    };
    const authorizeTimelineProject = vi.fn<AuthoringResearchAccess["authorizeTimelineProject"]>(() => Promise.resolve());
    const projects = vi.fn<(request: Request) => Promise<Response>>(() => Promise.resolve(Response.json(head)));
    const config = { projectId: document.projectId, cwd: root, mediaRoot: root, python: worker };
    const body = { timelineProjectId: document.projectId, expectedRevision: head.revision, expectedDigest: head.digest,
      expectedRowEditRevision: document.rowEditRevision ?? 0, additionalPayloadId: first.payload.payloadId, action: "describe" };
    const post = (override: object = {}) => handleResearchMedia(new Request("http://localhost/authoring/research-media", {
      method: "POST", body: JSON.stringify({ ...body, ...override }),
    }), config, { catalog, authorizeTimelineProject }, projects, "synthetic");
    const refusal = async (override: object, status: number, error: string) => {
      const response = await post(override);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error });
    };
    authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    await expect(post()).rejects.toMatchObject({ status: 403 });
    expect(projects).not.toHaveBeenCalled();
    await refusal({ clipRowId: row.id }, 400, "invalid_request");
    await refusal({ expectedRevision: 3 }, 409, "research_media_stale");
    await refusal({ additionalPayloadId: row.payload.payloadId }, 404, "research_occurrence_unavailable");
    await refusal({ additionalPayloadId: researchId(999999) }, 404, "research_occurrence_unavailable");
    row.additionalVisuals.push(structuredClone(first));
    await refusal({}, 404, "research_occurrence_unavailable");
    row.additionalVisuals.pop();
    row.additionalVisuals[0].researchClip = plainLibraryClip();
    await refusal({}, 404, "research_occurrence_unavailable");
    row.additionalVisuals[0].researchClip = row.researchClip!;
    vi.mocked(catalog.clip).mockResolvedValueOnce({ ...researchCandidate(), version: 4 });
    await refusal({}, 409, "research_pin_changed");
    await refusal({ action: "bind" }, 422, "research_binding_unsupported");
    // Only its words were timed (#2465): the saved footage keeps playing until the new cut is taken up.
    const timed = { ...researchCandidate(), version: 4 };
    timed.selection = { ...timed.selection, trackId: researchId(900110), transcriptVersion: 5, timingPrecision: "word" };
    expect(authorizeTimelineProject).toHaveBeenLastCalledWith(document.projectId, "edit_document");
    await expect(readFile(trace)).rejects.toMatchObject({ code: "ENOENT" });
    for (const visual of [first, second]) {
      const selector = { additionalPayloadId: visual.payload.payloadId };
      const descriptor = await post(selector);
      expect(descriptor.status).toBe(200);
      expect(await descriptor.json()).toMatchObject({ binding: visual.frameBinding, bound: true, bindable: false,
        savedRange: visual.visualOnlyTiming.selectedSourceRange });
      vi.mocked(catalog.clip).mockResolvedValueOnce(timed);
      const playback = await post({ ...selector, action: "saved" });
      expect(playback.status).toBe(200);
      expect(await playback.text()).toBe("synthetic-preview");
    }
    const commands = (await readFile(trace, "utf8")).trim().split("\n").map(line => JSON.parse(line) as { action: string; rowId: string; payloadId: string; startFrame?: number; endFrame?: number; pin: unknown });
    expect(commands.map(({ action, rowId, payloadId, startFrame, endFrame }) => [action, rowId, payloadId, startFrame, endFrame])).toEqual([
      ["resolve", row.id, first.payload.payloadId, undefined, undefined],
      ["resolve", row.id, first.payload.payloadId, undefined, undefined],
      ["preview", row.id, first.payload.payloadId, 30, 35],
      ["resolve", row.id, second.payload.payloadId, undefined, undefined],
      ["resolve", row.id, second.payload.payloadId, undefined, undefined],
      ["preview", row.id, second.payload.payloadId, 50, 57],
    ]);
    expect(commands.every(command => JSON.stringify(command.pin) === JSON.stringify(row.researchClip))).toBe(true);
    expect(projects.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
});
