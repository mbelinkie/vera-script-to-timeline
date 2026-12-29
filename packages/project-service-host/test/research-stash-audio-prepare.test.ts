import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthError } from "@vera/project-authorization";
import { researchId as id, researchNote, researchStashFixture, researchCandidate } from "../../contracts/test/issue-367-fixture.js";
import { createAuthoringHandler, type AuthoringResearchAccess } from "../src/authoring.js";

const origin = "http://127.0.0.1:42117";
const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin, "content-type": "application/json" };
const researchProjectId = id(940001);
const itemId = id(940002);
const hash = "sha256:" + "a".repeat(64);

type Body = { ok?: boolean; document: ScriptDocumentV2; preparedReceipt?: string; error?: string };

// #1024: preparation is a separate request from the commit, so the browser can
// give it the worker's budget without holding the shared edit queue.
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "vera-stash-prepare-"));
  const { doc: document, note } = researchStashFixture(false);
  const row = researchNote(940100);
  delete row.plainDirection;
  row.tokens.forEach(token => { token.spoken = true; });
  document.activeDraft.blocks = [row];
  const selection = { researchProjectId, sourceId: id(940003), sourceVersion: 2, itemId, itemVersion: 3,
    title: "Generated audio", startMs: 0, endMs: 2000, playbackHash: hash };
  const state = { sourceVersion: 2, prepared: 0 };
  const catalog: AuthoringResearchAccess["catalog"] = {
    projects: () => Promise.resolve([{ id: researchProjectId, name: "Synthetic" }]),
    clips: () => Promise.resolve([]), clip: () => Promise.resolve(researchCandidate()),
    audioPreparationSelection: () => Promise.resolve({ role: "sound_effect", mimeType: "audio/wav",
      selection: { ...selection, sourceVersion: state.sourceVersion } }),
    musicPlayback: () => { state.prepared++; return Promise.resolve(Buffer.from([1, 2, 3])); },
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
  source: { mediaReferenceId: "${id(940004)}", artifactId: "${id(940005)}", artifactVersion: 1,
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
  const send = async (path: string, payload: unknown) => {
    const response = (await host.handle(new Request(origin + "/authoring/" + path, {
      method: "POST", headers: { ...headers, "x-vera-session": sessionProof }, body: JSON.stringify(payload),
    })))!;
    return { status: response.status, body: await response.json() as Body };
  };
  const common = { timelineProjectId: document.projectId, document, expectedDocumentRevision: 0 };
  const capture = { ...common, action: "capture_audio", researchProjectId, itemId, itemVersion: 3, sourceVersion: 2,
    role: "effects", location: { sectionId: null, noteRowId: note.id, afterItemId: null } };
  const placement = { kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
    expectedSequenceVersion: row.primaryVisualSequence!.version, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[1]!.id };
  return { directory, document, note, row, state, send, common, capture, placement, authorizeTimelineProject };
}

describe("#1024 Stash audio prepares apart from its commit", () => {
  it("captures from a sealed receipt, keeps unsealed and stale commits out, and places from a sealed receipt", async () => {
    const f = await fixture();
    try {
      const prepared = await f.send("research-stash-audio-prepare", f.capture);
      expect(prepared.status).toBe(200);
      const receipt = prepared.body.preparedReceipt!;
      expect(receipt).toEqual(expect.any(String));
      // The commit never prepares again, and never trusts an unsealed receipt.
      const preparations = f.state.prepared;
      expect((await f.send("research-stash", { ...f.capture, preparedReceipt: "forged" })).status).toBe(422);
      expect((await f.send("research-stash", { ...f.capture, preparedReceipt: receipt, role: "ambience" })).status).toBe(422);
      expect((await f.send("research-stash", { ...f.capture, preparedReceipt: receipt,
        location: { ...f.capture.location, noteRowId: null } })).status).toBe(409);
      f.state.sourceVersion++;
      expect((await f.send("research-stash", { ...f.capture, preparedReceipt: receipt })).status).toBe(409);
      f.state.sourceVersion--;
      const captured = await f.send("research-stash", { ...f.capture, preparedReceipt: receipt });
      expect(captured.body.ok, JSON.stringify(captured.body)).toBe(true);
      expect(f.state.prepared).toBe(preparations);
      const saved = captured.body.document.stashResearchItems![0]!;
      expect(saved).toMatchObject({ kind: "audio", role: "effects", source: { researchSelection: { itemId } } });

      const placeBase = { ...f.common, action: "place", document: captured.body.document,
        expectedDocumentRevision: captured.body.document.rowEditRevision, itemId: saved.id, cueId: id(940010),
        placement: f.placement, acknowledgeNarrationOverlap: true };
      const placePrepared = await f.send("research-stash-audio-prepare", placeBase);
      expect(placePrepared.status).toBe(200);
      const placeReceipt = placePrepared.body.preparedReceipt!;
      // A changed destination or saved item is refused; the Stash item stays.
      const moved = { ...placeBase, preparedReceipt: placeReceipt,
        placement: { ...f.placement, endTokenId: f.row.tokens[0]!.id } };
      expect((await f.send("research-stash", moved)).status).toBe(409);
      const edited = structuredClone(captured.body.document);
      const editedRow = edited.activeDraft.blocks[0]!;
      if (editedRow.type !== "narration") throw new Error("Expected narration");
      editedRow.version++;
      expect((await f.send("research-stash", { ...placeBase, document: edited, preparedReceipt: placeReceipt,
        placement: { ...f.placement, expectedRowVersion: editedRow.version } })).status).toBe(409);
      expect((await f.send("research-stash", { ...placeBase, preparedReceipt: placeReceipt, cueId: id(940011) })).status).toBe(422);
      f.state.sourceVersion++;
      expect((await f.send("research-stash", { ...placeBase, preparedReceipt: placeReceipt })).status).toBe(409);
      f.state.sourceVersion--;
      const placed = await f.send("research-stash", { ...placeBase, preparedReceipt: placeReceipt });
      expect(placed.body.ok, JSON.stringify(placed.body)).toBe(true);
      expect(placed.body.document.stashResearchItems).toBeUndefined();
      expect(placed.body.document.rowAudioSpans).toHaveLength(1);
      // A capture receipt is not a placement receipt.
      expect((await f.send("research-stash", { ...placeBase, preparedReceipt: receipt })).status).toBe(422);
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  });

  it("refuses preparation for non-audio actions", async () => {
    const f = await fixture();
    try {
      const quote = { ...f.common, action: "capture_still", researchProjectId, itemId, itemVersion: 1, location: f.capture.location };
      expect((await f.send("research-stash-audio-prepare", quote)).status).toBe(400);
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  });
});

// #2444: the saved Library file's own preparation, sealed for one exact placement.
describe("#2444 saved Library audio prepares apart from its commit", () => {
  it("places from a sealed receipt after unrelated edits, and refuses changed words or a changed file", async () => {
    const f = await fixture();
    try {
      const place = { ...f.common, researchProjectId, itemId, itemVersion: 3, sourceVersion: 2, role: "effects",
        cueId: id(940020), placement: f.placement, acknowledgeNarrationOverlap: false };
      const prepared = await f.send("research-audio-prepare", place);
      expect(prepared.status, JSON.stringify(prepared.body)).toBe(200);
      expect(prepared.body).toEqual({ ok: true, preparedReceipt: expect.any(String) as string });
      const { preparedReceipt } = prepared.body;
      const preparations = f.state.prepared;
      const insert = (patch = {}) => f.send("research-audio-insert", { ...place, preparedReceipt, ...patch });

      const changed = structuredClone(f.document);
      const changedRow = changed.activeDraft.blocks[0]!;
      if (changedRow.type !== "narration") throw new Error("Expected narration");
      changedRow.version++;
      for (const patch of [
        { placement: { ...f.placement, endTokenId: f.row.tokens[0]!.id } },
        { document: changed },
        { document: changed, placement: { ...f.placement, expectedRowVersion: changedRow.version } },
      ]) {
        const refused = await insert(patch);
        expect(refused).toEqual({ status: 409, body: { error: "The selected narration changed. Select the words again." } });
      }
      // The receipt is for this file, use and cue only, and is never taken unsealed.
      for (const patch of [{ preparedReceipt: "forged" }, { preparedReceipt: 7 }, { cueId: id(940021) }, { itemId: id(940022) },
        { itemVersion: 4 }, { sourceVersion: 3 }, { role: "ambience" }, { acknowledgeNarrationOverlap: true }]) {
        expect((await insert(patch)).status, JSON.stringify(patch)).toBe(422);
      }
      const stashed = await f.send("research-stash-audio-prepare", f.capture);
      expect((await insert({ preparedReceipt: stashed.body.preparedReceipt })).status).toBe(422);
      expect((await f.send("research-audio-prepare", { ...place, preparedReceipt })).status).toBe(400);
      f.state.sourceVersion++;
      expect(await insert()).toEqual({ status: 409, body: { error: "The saved audio selection changed. Choose the item again." } });
      f.state.sourceVersion--;
      f.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
      expect((await insert()).status).toBe(403);

      const committedPreparations = f.state.prepared;
      const edited = { ...f.document, title: f.document.title + " (edited)", rowEditRevision: 1 };
      const placed = await insert({ document: edited, expectedDocumentRevision: 1 });
      expect(placed.body.ok, JSON.stringify(placed.body)).toBe(true);
      expect(placed.body.document).toMatchObject({ title: edited.title, rowEditRevision: 2,
        rowAudioSpans: [{ id: place.cueId, role: "effects", source: { researchSelection: { itemId, itemVersion: 3 } } }] });
      // Committing never fetches or prepares the file again.
      expect(f.state.prepared).toBe(committedPreparations);
      expect(committedPreparations).toBe(preparations + 1); // Only the Stash preparation above.
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  });

  it("refuses stale words and a changed file before preparing anything", async () => {
    const f = await fixture();
    try {
      const place = { ...f.common, researchProjectId, itemId, itemVersion: 3, sourceVersion: 2, role: "effects",
        cueId: id(940020), placement: f.placement, acknowledgeNarrationOverlap: false };
      expect(await f.send("research-audio-prepare", { ...place, placement: { ...f.placement, expectedRowVersion: f.row.version + 1 } }))
        .toEqual({ status: 409, body: { error: "The selected narration changed. Select the words again." } });
      expect(await f.send("research-audio-prepare", { ...place, sourceVersion: 1 }))
        .toEqual({ status: 409, body: { error: "The saved audio selection changed. Choose the item again." } });
      expect(await f.send("research-audio-prepare", { ...place, itemId: "not-an-id" }))
        .toEqual({ status: 400, body: { error: "Choose saved audio and current spoken words." } });
      expect(f.state.prepared).toBe(0);
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  });
});
