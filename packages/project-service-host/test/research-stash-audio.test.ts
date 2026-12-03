import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { researchId as id, researchNote, researchStashFixture, researchCandidate } from "../../contracts/test/issue-367-fixture.js";
import { createAuthoringHandler, type AuthoringResearchAccess } from "../src/authoring.js";

const origin = "http://127.0.0.1:42117";
const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin, "content-type": "application/json" };
const researchProjectId = id(930001);
const itemId = id(930002);
const hash = "sha256:" + "a".repeat(64);

describe("authorized kept audio Stash", () => {
  it.each([["effects", "sound_effect"], ["ambience", "ambience"], ["music", "music"], ["dialogue", "speech"]] as const)(
    "reuses Library placement for %s and preserves the exact saved pin on refusal", async (role, catalogRole) => {
      const directory = await mkdtemp(join(tmpdir(), "vera-stash-audio-"));
      try {
        const { doc: document, note } = researchStashFixture(false);
        const row = researchNote(930100);
        delete row.plainDirection;
        row.tokens.forEach(token => { token.spoken = true; });
        document.activeDraft.blocks = [row];
        const selection = { researchProjectId, sourceId: id(930003), sourceVersion: 2, itemId, itemVersion: 3,
          title: "Generated audio", startMs: 0, endMs: 2000, playbackHash: hash };
        const state = { visible: true, sourceVersion: 2 };
        const catalog: AuthoringResearchAccess["catalog"] = {
          projects: () => Promise.resolve(state.visible ? [{ id: researchProjectId, name: "Synthetic" }] : []),
          clips: () => Promise.resolve([]), clip: () => Promise.resolve(researchCandidate()),
          audioPreparationSelection: () => Promise.resolve({ role: catalogRole, mimeType: "audio/wav",
            selection: { ...selection, sourceVersion: state.sourceVersion } }),
          musicPlayback: () => Promise.resolve(Buffer.from([1, 2, 3])),
        };
        const authorizeTimelineProject = vi.fn(() => Promise.resolve());
        const config = { projectId: document.projectId, mediaRoot: directory, exportRoot: directory,
          preparedInputs: directory, cwd: directory, python: join(directory, "worker") };
        await writeFile(config.python, `#!/usr/bin/env node
const input = require("node:fs").readFileSync(0);
const request = JSON.parse(input.subarray(0, input.indexOf(10)).toString());
if (request.action !== "prepare_music") process.exit(4);
const { selection } = request;
console.log(JSON.stringify({ durationSamples: (selection.endMs - selection.startMs) * 48,
  source: { mediaReferenceId: "${id(930004)}", artifactId: "${id(930005)}", artifactVersion: 1,
    contentHash: "${hash}", researchSelection: selection } }));
`, { mode: 0o700 });
        await writeFile(join(directory, "compiler-dependencies.json"), JSON.stringify({
          document: { projectId: document.projectId }, timeline: { frameRate: { numerator: 24, denominator: 1 } },
        }));
        const host = createAuthoringHandler(origin, "Bearer editor-fixture", () => Promise.resolve(new Response(null, { status: 500 })),
          { catalog, authorizeTimelineProject }, false, authorizeTimelineProject, config);
        const enrolled = await host.handle(new Request(origin + "/authoring/session", {
          method: "POST", headers: { ...headers, "x-vera-launch": host.launchCode },
        }));
        const { sessionProof } = await enrolled!.json() as { sessionProof: string };
        const send = (path: string, payload: unknown) => host.handle(new Request(origin + "/authoring/" + path, {
          method: "POST", headers: { ...headers, "x-vera-session": sessionProof }, body: JSON.stringify(payload),
        }));
        const common = { timelineProjectId: document.projectId, document, expectedDocumentRevision: 0 };
        const capture = { ...common, action: "capture_audio", researchProjectId, itemId, itemVersion: 3, sourceVersion: 2, role,
          location: { sectionId: null, noteRowId: note.id, afterItemId: null } };
        expect((await send("research-stash", { ...capture, sourceVersion: 1 }))?.status).toBe(409);
        const captured = await (await send("research-stash", capture))!.json() as { ok: boolean; document: ScriptDocumentV2 };
        expect(captured.ok, JSON.stringify(captured)).toBe(true);
        const saved = captured.document.stashResearchItems![0]!;
        expect(saved).toMatchObject({ kind: "audio", role, noteRowId: note.id, source: { researchSelection: selection } });
        expect(captured.document.rowAudioSpans).toBeUndefined();
        expect(captured.document.activeDraft).toEqual(document.activeDraft);
        const placement = { kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
          expectedSequenceVersion: row.primaryVisualSequence!.version, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[1]!.id };
        const cueId = id(930010);
        const place = { ...common, action: "place", document: captured.document, expectedDocumentRevision: captured.document.rowEditRevision,
          itemId: saved.id, cueId, placement, acknowledgeNarrationOverlap: true };
        expect((await send("research-stash", { ...place, placement: { ...placement, expectedRowVersion: row.version + 1 } }))?.status).toBe(409);
        state.visible = false;
        expect((await send("research-stash", place))?.status).toBe(403);
        state.visible = true;
        state.sourceVersion++;
        expect((await send("research-stash", place))?.status).toBe(409);
        state.sourceVersion--;
        const forged = structuredClone(captured.document);
        const forgedItem = forged.stashResearchItems![0]!;
        if (forgedItem.kind !== "audio") throw new Error("Missing audio");
        forgedItem.source.contentHash = "sha256:" + "b".repeat(64);
        expect((await send("research-stash", { ...place, document: forged }))?.status).toBe(409);
        const direct = await (await send("research-audio-insert", { ...common, researchProjectId, itemId, itemVersion: 3, sourceVersion: 2, role,
          cueId, placement, acknowledgeNarrationOverlap: true }))!.json() as { ok: boolean; document: ScriptDocumentV2 };
        expect(direct.ok, JSON.stringify(direct)).toBe(true);
        const placed = await (await send("research-stash", place))!.json() as { ok: boolean; document: ScriptDocumentV2 };
        expect(placed.ok, JSON.stringify(placed)).toBe(true);
        expect(placed.document.stashResearchItems).toBeUndefined();
        expect(placed.document.rowAudioSpans).toEqual(direct.document.rowAudioSpans);
        expect(placed.document.stash).toEqual(document.stash);
        expect(placed.document.rowEditRevision).toBe(captured.document.rowEditRevision! + 1);
        expect(captured.document.stashResearchItems).toEqual([saved]);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
});
