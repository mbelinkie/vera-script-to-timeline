import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import { ProjectAuthError } from "@vera/project-authorization";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { createAuthoringHandler, type AuthoringResearchAccess } from "../src/authoring.js";
import { writeLoggedClipAudioWorker } from "./research-binding-proof-media.js";

const origin = "http://127.0.0.1:42117";
const id = (value: number) => `20000000-0000-4000-8000-${value.toString(16).padStart(12, "0")}`;
const researchId = id(1);
const clipId = id(2);
const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin, "content-type": "application/json" };

describe("#800 / #961 logged clip audio intent", () => {
  it("binds preparation to the exact intent, rechecks access, and places without a second worker call", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-clip-audio-"));
    try {
      const fixture = JSON.parse(await readFile(new URL("../../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
      const document = fixture.document;
      const stash = researchStashFixture(false);
      document.stash = stash.doc.stash!;
      document.stashOutline = stash.doc.stashOutline!;
      const row = document.activeDraft.blocks[0] as NarrationBlockV2;
      const candidate = {
        id: clipId, projectId: researchId, catalogVideoId: id(3), version: 7,
        video: { youtubeVideoId: "dQw4w9WgXcQ", canonicalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", title: "Generated clip" },
        selection: { trackId: id(4), transcriptVersion: 4, firstSegmentId: id(5), lastSegmentId: id(6),
          transcriptStartMs: 12000, transcriptEndMs: 14000, exportStartMs: 12000, exportEndMs: 14000,
          text: "Synthetic excerpt", timingPrecision: "cue" as const },
        englishText: "Synthetic excerpt",
      };
      const state = { visible: true, denied: false, workerExit: 0, reads: 0, change: false, changedPin: false };
      const authorizeTimelineProject = vi.fn(() => state.denied
        ? Promise.reject(new ProjectAuthError("action_not_allowed", 403)) : Promise.resolve());
      const catalog: AuthoringResearchAccess["catalog"] = {
        projects: () => Promise.resolve(state.visible ? [{ id: researchId, name: "Generated Research" }] : []),
        clips: () => Promise.resolve([candidate]),
        clip: () => Promise.resolve({ ...candidate, version: state.change && ++state.reads > 1 ? 8 : candidate.version,
          selection: { ...candidate.selection, exportEndMs: state.changedPin ? 14001 : 14000 } }),
      };
      const config = { projectId: document.projectId, mediaRoot: directory, exportRoot: directory,
        preparedInputs: directory, cwd: directory, python: join(directory, "worker") };
      const setWorker = () => writeLoggedClipAudioWorker(config.python, state.workerExit);
      await setWorker();
      await writeFile(join(directory, "compiler-dependencies.json"), JSON.stringify({
        document: { projectId: document.projectId }, timeline: { frameRate: { numerator: 24, denominator: 1 } },
      }));
      const makeHost = () => createAuthoringHandler(origin, "Bearer editor-fixture", () => Promise.resolve(new Response(null, { status: 500 })),
        { catalog, authorizeTimelineProject }, false, authorizeTimelineProject, config);
      const host = makeHost();
      const enrolled = await host.handle(new Request(origin + "/authoring/session", {
        method: "POST", headers: { ...headers, "x-vera-launch": host.launchCode },
      }));
      const { sessionProof } = await enrolled!.json() as { sessionProof: string };
      const body = { timelineProjectId: document.projectId, document, researchProjectId: researchId, clipId, clipVersion: 7,
        expectedDocumentRevision: document.rowEditRevision ?? 0, cueId: id(12),
        authorizationConfirmed: true, acknowledgeNarrationOverlap: true,
        placement: { kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
          expectedSequenceVersion: row.primaryVisualSequence!.version, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[1]!.id } };
      const post = (path: "prepare" | "insert", patch = {}, handler = host, proof = sessionProof) =>
        handler.handle(new Request(origin + "/authoring/research-clip-audio-" + path, {
          method: "POST", headers: { ...headers, "x-vera-session": proof }, body: JSON.stringify({ ...body, ...patch }),
        }));
      expect((await post("prepare", {}, host, "invalid"))?.status).toBe(401);
      expect((await post("insert"))?.status).toBe(400); // No legacy slow path.
      const preparation = await post("prepare");
      expect(preparation?.status).toBe(200);
      const prepared = await preparation!.json() as { ok: boolean; preparedReceipt: string };
      expect(prepared).toEqual({ ok: true, preparedReceipt: prepared.preparedReceipt });
      expect(typeof prepared.preparedReceipt).toBe("string");
      expect(preparation?.headers.get("cache-control")).toContain("no-store");
      const { preparedReceipt } = prepared;
      const place = (patch = {}) => post("insert", { preparedReceipt, ...patch });
      const policy = { cueId: id(20), acknowledgeNarrationOverlap: undefined, overlapPolicy: "allow_overlap" };
      const policyPreparation = await post("prepare", policy);
      expect(policyPreparation?.status).toBe(200);
      const { preparedReceipt: policyReceipt } = await policyPreparation!.json() as { preparedReceipt: string };
      expect((await place(policy))?.status).toBe(422);
      expect((await place({ ...policy, acknowledgeNarrationOverlap: true }))?.status).toBe(400);
      // A second worker invocation would now refuse, including on the success path.
      state.workerExit = 4;
      await setWorker();
      const policyResult = await place({ ...policy, preparedReceipt: policyReceipt });
      expect(await policyResult!.json()).toMatchObject({ ok: true, document: { rowAudioSpans: [{
        role: "dialogue", id: policy.cueId, settings: { overlapPolicy: "allow_overlap", fadeInMs: 0, fadeOutMs: 0 },
        timing: { sourceInFrame: 0, timelineOut: { anchor: { tokenId: row.tokens[1]!.id } } },
      }] } });
      const unrelatedEdit = { ...document, title: document.title + " (edited)", rowEditRevision: body.expectedDocumentRevision + 1 };
      const response = await place({ document: unrelatedEdit, expectedDocumentRevision: unrelatedEdit.rowEditRevision });
      expect(response?.status).toBe(200);
      const result = await response!.json() as { ok: boolean; document: ScriptDocumentV2 };
      expect(result.ok).toBe(true);
      expect(result.document.activeDraft).toEqual(document.activeDraft);
      expect(result.document.title).toBe(unrelatedEdit.title);
      expect(result.document.rowEditRevision).toBe(unrelatedEdit.rowEditRevision + 1);
      expect(result.document.rowAudioSpans).toMatchObject([{ role: "dialogue", id: body.cueId,
        timing: { sourceInFrame: 0, sourceOutFrame: 48,
          timelineIn: { anchor: { tokenId: row.tokens[0]!.id, affinity: "before" } },
          timelineOut: { anchor: { tokenId: row.tokens[1]!.id, affinity: "after" } } },
        source: { mediaReferenceId: id(10), artifactId: id(11), artifactVersion: 1, contentHash: "sha256:" + "a".repeat(64),
          researchClipAudio: { snapshot: { clipId, clipVersion: 7 }, firstSample: 6000, endSample: 102000,
            streamIndex: 1, cutHash: "sha256:" + "a".repeat(64), probeHash: "sha256:" + "a".repeat(64),
            sourceAudioHash: "sha256:" + "a".repeat(64) } } }]);
      // Rate is taken from the current project at placement, not frozen during preparation.
      await writeFile(join(directory, "compiler-dependencies.json"), JSON.stringify({
        document: { projectId: document.projectId }, timeline: { frameRate: { numerator: 30, denominator: 1 } },
      }));
      const updatedRate = await place();
      expect(await updatedRate!.json()).toMatchObject({ ok: true, document: {
        rowAudioSpans: [{ timing: { sourceOutFrame: 60 } }],
      } });
      const duplicate = await place({ document: result.document, expectedDocumentRevision: result.document.rowEditRevision });
      expect(await duplicate!.json()).toMatchObject({ ok: false, document: result.document });
      expect((await place({ preparedReceipt: "invalid" }))?.status).toBe(422);
      expect((await place({ preparedReceipt: "x".repeat(65537) }))?.status).toBe(422);
      const [encoded, mac] = preparedReceipt.split(".");
      const changedMac = (mac![0] === "a" ? "b" : "a") + mac!.slice(1);
      expect((await place({ preparedReceipt: encoded + "." + changedMac }))?.status).toBe(422);
      const envelope = JSON.parse(Buffer.from(encoded!, "base64url").toString("utf8")) as {
        payload: { durationSamples: number };
      };
      envelope.payload.durationSamples++;
      const altered = Buffer.from(JSON.stringify(envelope)).toString("base64url") + "." + mac;
      expect((await place({ preparedReceipt: altered }))?.status).toBe(422);
      expect((await place({ cueId: id(13) }))?.status).toBe(422);
      expect((await place({ clipId: id(99) }))?.status).toBe(422);
      expect((await place({ clipVersion: 6 }))?.status).toBe(422);
      expect((await place({ researchProjectId: id(99) }))?.status).toBe(422);
      expect((await place({ document: { ...document, id: id(99) } }))?.status).toBe(422);
      expect((await place({ timelineProjectId: id(99) }))?.status).toBe(409);
      expect((await place({ source: result.document.rowAudioSpans![0]!.source }))?.status).toBe(400);
      expect((await post("prepare", { preparedReceipt }))?.status).toBe(400);
      expect((await post("insert", { preparedReceipt }, makeHost()))?.status).toBe(422);
      const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000);
      try {
        expect((await place())?.status).toBe(422);
      } finally {
        now.mockRestore();
      }
      for (const patch of [
        { expectedDocumentRevision: body.expectedDocumentRevision + 1 },
        { placement: { ...body.placement, expectedRowVersion: row.version + 1 } },
        { placement: { ...body.placement, expectedSequenceVersion: row.primaryVisualSequence!.version + 1 } },
        { placement: { ...body.placement, endTokenId: body.placement.startTokenId } },
        { placement: { ...body.placement, endTokenId: id(99) } },
      ]) {
        const refused = await place(patch);
        expect([409, 422]).toContain(refused?.status);
        expect(await refused!.json()).toMatchObject({ code: "stale-selection" });
      }
      for (const route of ["prepare", "insert"] as const) {
        const receipt = route === "insert" ? { preparedReceipt } : {};
        expect((await post(route, { ...receipt, authorizationConfirmed: false }))?.status).toBe(400);
        expect((await post(route, { ...receipt, acknowledgeNarrationOverlap: false }))?.status).toBe(400);
        state.denied = true;
        expect((await post(route, receipt))?.status).toBe(403);
        state.denied = false;
        state.visible = false;
        expect((await post(route, receipt))?.status).toBe(403);
        state.visible = true;
      }
      state.changedPin = true;
      const changed = await place();
      expect(changed?.status).toBe(409);
      expect(await changed!.json()).not.toHaveProperty("code", "stale-selection");
      state.changedPin = false;
      expect((await post("prepare", { clipVersion: 6 }))?.status).toBe(409);
      state.workerExit = 0;
      await setWorker();
      await writeFile(join(directory, "compiler-dependencies.json"), JSON.stringify({
        document: { projectId: document.projectId }, timeline: { frameRate: { numerator: 24, denominator: 1 } },
      }));
      const send = (payload: unknown) => host.handle(new Request(origin + "/authoring/research-stash", {
        method: "POST", headers: { ...headers, "x-vera-session": sessionProof }, body: JSON.stringify(payload),
      }));
      const capture = { action: "capture_clip_audio", timelineProjectId: document.projectId, document,
        expectedDocumentRevision: body.expectedDocumentRevision, researchProjectId: researchId, clipId, clipVersion: 7,
        authorizationConfirmed: true, location: { sectionId: null, noteRowId: stash.note.id, afterItemId: null } };
      expect((await send({ ...capture, authorizationConfirmed: false }))?.status).toBe(400);
      const captured = await (await send(capture))!.json() as { ok: boolean; document: ScriptDocumentV2 };
      expect(captured.ok, JSON.stringify(captured)).toBe(true);
      const saved = captured.document.stashResearchItems![0]!;
      expect(saved).toMatchObject({ kind: "audio", role: "dialogue", noteRowId: stash.note.id,
        source: result.document.rowAudioSpans![0]!.source });
      expect(captured.document.activeDraft).toEqual(document.activeDraft);
      expect(captured.document.rowAudioSpans).toBeUndefined();
      const stashPlace = { action: "place", timelineProjectId: document.projectId, document: captured.document,
        expectedDocumentRevision: captured.document.rowEditRevision, itemId: saved.id, cueId: body.cueId,
        placement: body.placement, authorizationConfirmed: true, acknowledgeNarrationOverlap: true };
      // #1194: nobody is asked to confirm the overlap, so none is claimed.
      const unasked = await (await send({ ...stashPlace, acknowledgeNarrationOverlap: false }))!.json() as { ok: boolean; document: ScriptDocumentV2 };
      expect(unasked.ok, JSON.stringify(unasked)).toBe(true);
      expect(unasked.document.rowAudioSpans![0]!.settings).toEqual({ overlapPolicy: "allow_overlap", fadeInMs: 0, fadeOutMs: 0 });
      expect((await send({ ...stashPlace, placement: { ...body.placement, expectedRowVersion: row.version + 1 } }))?.status).toBe(409);
      state.visible = false;
      expect((await send(stashPlace))?.status).toBe(403);
      state.visible = true;
      state.change = true;
      state.reads = 0;
      expect((await send(stashPlace))?.status).toBe(409);
      state.change = false;
      state.reads = 0;
      const placed = await (await send(stashPlace))!.json() as { ok: boolean; document: ScriptDocumentV2 };
      expect(placed.ok, JSON.stringify(placed)).toBe(true);
      expect(placed.document.stashResearchItems).toBeUndefined();
      expect(placed.document.rowAudioSpans).toEqual(result.document.rowAudioSpans);
      expect(placed.document.stash).toEqual(document.stash);
      expect(placed.document.rowEditRevision).toBe(captured.document.rowEditRevision! + 1);
      expect(captured.document.stashResearchItems).toEqual([saved]);
      state.change = true;
      expect((await post("prepare"))?.status).toBe(409);
      state.change = false;
      state.workerExit = 5;
      await setWorker();
      expect((await post("prepare"))?.status).toBe(403);
      state.workerExit = 7;
      await setWorker();
      const busy = await post("prepare");
      expect(busy?.status).toBe(503);
      expect(await busy!.json()).toEqual({ error: "Research is busy. Try again shortly." });
      state.workerExit = 4;
      await setWorker();
      expect((await post("prepare"))?.status).toBe(422);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
