import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { ProjectAuthError } from "@vera/project-authorization";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { createAuthoringHandler, type AuthoringResearchAccess } from "../src/authoring.js";

const origin = "http://127.0.0.1:42117";
const id = (value: number) => `20000000-0000-4000-8000-${value.toString(16).padStart(12, "0")}`;
const researchId = id(1);
const clipId = id(2);
const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin, "content-type": "application/json" };

describe("#800 logged clip audio intent", () => {
  it("authorizes the exact revision, prepares only audio, and preserves narration and pictures", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-clip-audio-"));
    try {
      const fixture = JSON.parse(await readFile(new URL("../../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
      const document = fixture.document;
      const row = document.activeDraft.blocks[0] as NarrationBlockV2;
      const candidate = {
        id: clipId, projectId: researchId, catalogVideoId: id(3), version: 7,
        video: { youtubeVideoId: "dQw4w9WgXcQ", canonicalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", title: "Generated clip" },
        selection: { trackId: id(4), transcriptVersion: 4, firstSegmentId: id(5), lastSegmentId: id(6),
          transcriptStartMs: 12000, transcriptEndMs: 14000, exportStartMs: 12000, exportEndMs: 14000,
          text: "Synthetic excerpt", timingPrecision: "cue" as const },
        englishText: "Synthetic excerpt",
      };
      const state = { visible: true, denied: false, workerExit: 0, reads: 0, change: false };
      const authorizeTimelineProject = vi.fn(() => state.denied
        ? Promise.reject(new ProjectAuthError("action_not_allowed", 403)) : Promise.resolve());
      const catalog: AuthoringResearchAccess["catalog"] = {
        projects: () => Promise.resolve(state.visible ? [{ id: researchId, name: "Generated Research" }] : []),
        clips: () => Promise.resolve([candidate]),
        clip: () => Promise.resolve({ ...candidate, version: state.change && ++state.reads > 1 ? 8 : candidate.version }),
      };
      const config = { projectId: document.projectId, mediaRoot: directory, exportRoot: directory,
        preparedInputs: directory, cwd: directory, python: join(directory, "worker") };
      const hash = "sha256:" + "a".repeat(64);
      const setWorker = async () => writeFile(config.python, `#!/usr/bin/env node
const fs = require("node:fs");
const request = JSON.parse(fs.readFileSync(0, "utf8"));
if (request.action !== "prepare_clip_audio") process.exit(4);
if (${state.workerExit}) process.exit(${state.workerExit});
console.log(JSON.stringify({durationSamples:96000,source:{mediaReferenceId:${JSON.stringify(id(10))},artifactId:${JSON.stringify(id(11))},artifactVersion:1,contentHash:${JSON.stringify(hash)},researchClipAudio:{snapshot:request.pin,cutHash:${JSON.stringify(hash)},probeHash:${JSON.stringify(hash)},sourceAudioHash:${JSON.stringify(hash)},streamIndex:1,firstSample:6000,endSample:102000}}}));
`, { mode: 0o700 });
      await setWorker();
      await writeFile(join(directory, "compiler-dependencies.json"), JSON.stringify({
        document: { projectId: document.projectId }, timeline: { frameRate: { numerator: 24, denominator: 1 } },
      }));
      const host = createAuthoringHandler(origin, "Bearer editor-fixture", () => Promise.resolve(new Response(null, { status: 500 })),
        { catalog, authorizeTimelineProject }, false, authorizeTimelineProject, config);
      const enrolled = await host.handle(new Request(origin + "/authoring/session", {
        method: "POST", headers: { ...headers, "x-vera-launch": host.launchCode },
      }));
      const { sessionProof } = await enrolled!.json() as { sessionProof: string };
      const body = { timelineProjectId: document.projectId, document, researchProjectId: researchId, clipId, clipVersion: 7,
        expectedDocumentRevision: document.rowEditRevision ?? 0, cueId: id(12),
        authorizationConfirmed: true, acknowledgeNarrationOverlap: true,
        placement: { kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
          expectedSequenceVersion: row.primaryVisualSequence!.version, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[1]!.id } };
      const post = (patch = {}) => host.handle(new Request(origin + "/authoring/research-clip-audio-insert", {
        method: "POST", headers: { ...headers, "x-vera-session": sessionProof }, body: JSON.stringify({ ...body, ...patch }),
      }));
      const response = await post();
      expect(response?.status).toBe(200);
      const result = await response!.json() as { ok: boolean; document: ScriptDocumentV2 };
      expect(result.ok).toBe(true);
      expect(result.document.activeDraft).toEqual(document.activeDraft);
      expect(result.document.rowAudioSpans).toMatchObject([{ role: "dialogue", id: body.cueId,
        timing: { sourceInFrame: 0, sourceOutFrame: 48,
          timelineIn: { anchor: { tokenId: row.tokens[0]!.id, affinity: "before" } },
          timelineOut: { anchor: { tokenId: row.tokens[1]!.id, affinity: "after" } } },
        source: { researchClipAudio: { snapshot: { clipId, clipVersion: 7 }, firstSample: 6000, endSample: 102000 } } }]);
      expect((await post({ clipVersion: 6 }))?.status).toBe(409);
      expect((await post({ authorizationConfirmed: false }))?.status).toBe(400);
      expect((await post({ acknowledgeNarrationOverlap: false }))?.status).toBe(400);
      state.denied = true;
      expect((await post())?.status).toBe(403);
      state.denied = false;
      state.visible = false;
      expect((await post())?.status).toBe(403);
      state.visible = true;
      state.change = true;
      expect((await post())?.status).toBe(409);
      state.change = false;
      state.workerExit = 5;
      await setWorker();
      expect((await post())?.status).toBe(403);
      state.workerExit = 4;
      await setWorker();
      expect((await post())?.status).toBe(422);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
