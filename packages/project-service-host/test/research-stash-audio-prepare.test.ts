import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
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
  const state = { sourceVersion: 2, prepared: 0, reads: 0 };
  const catalog: AuthoringResearchAccess["catalog"] = {
    projects: () => { state.reads++; return Promise.resolve([{ id: researchProjectId, name: "Synthetic" }]); },
    clips: () => Promise.resolve([]), clip: () => Promise.resolve(researchCandidate()),
    audioPreparationSelection: () => { state.reads++; return Promise.resolve({ role: "sound_effect", mimeType: "audio/wav",
      selection: { ...selection, sourceVersion: state.sourceVersion } }); },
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
  return { directory, document, note, row, state, send, common, capture, placement };
}

describe("#1024 Stash audio prepares apart from its commit", () => {
  it("captures from a sealed receipt, keeps unsealed and stale commits out, and places from a sealed receipt", async () => {
    const f = await fixture();
    try {
      const prepared = await f.send("research-stash-audio-prepare", f.capture);
      expect(prepared.status).toBe(200);
      const prepareReceipt = prepared.body.preparedReceipt!;
      expect(prepareReceipt).toEqual(expect.any(String));
      // A prepare receipt is not a commit receipt: catalog revalidation is a separate step.
      expect((await f.send("research-stash", { ...f.capture, preparedReceipt: prepareReceipt })).status).toBe(422);
      f.state.sourceVersion++;
      expect((await f.send("research-stash-audio-verify", { ...f.capture, preparedReceipt: prepareReceipt })).status).toBe(409);
      f.state.sourceVersion--;
      const verified = await f.send("research-stash-audio-verify", { ...f.capture, preparedReceipt: prepareReceipt });
      expect(verified.status).toBe(200);
      const receipt = verified.body.preparedReceipt!;
      // The commit never prepares or reads Research again, and never trusts an unsealed receipt.
      const preparations = f.state.prepared;
      const reads = f.state.reads;
      expect((await f.send("research-stash", { ...f.capture, preparedReceipt: "forged" })).status).toBe(422);
      expect((await f.send("research-stash", { ...f.capture, preparedReceipt: receipt, role: "ambience" })).status).toBe(422);
      expect((await f.send("research-stash", { ...f.capture, preparedReceipt: receipt,
        location: { ...f.capture.location, noteRowId: null } })).status).toBe(409);
      const captured = await f.send("research-stash", { ...f.capture, preparedReceipt: receipt });
      expect(captured.body.ok, JSON.stringify(captured.body)).toBe(true);
      expect(f.state.prepared).toBe(preparations);
      expect(f.state.reads).toBe(reads);
      const saved = captured.body.document.stashResearchItems![0]!;
      expect(saved).toMatchObject({ kind: "audio", role: "effects", source: { researchSelection: { itemId } } });

      const placeBase = { ...f.common, action: "place", document: captured.body.document,
        expectedDocumentRevision: captured.body.document.rowEditRevision, itemId: saved.id, cueId: id(940010),
        placement: f.placement, acknowledgeNarrationOverlap: true };
      const placePrepared = await f.send("research-stash-audio-prepare", placeBase);
      expect(placePrepared.status).toBe(200);
      f.state.sourceVersion++;
      expect((await f.send("research-stash-audio-verify", { ...placeBase, preparedReceipt: placePrepared.body.preparedReceipt })).status).toBe(409);
      f.state.sourceVersion--;
      const placeVerified = await f.send("research-stash-audio-verify", { ...placeBase, preparedReceipt: placePrepared.body.preparedReceipt });
      expect(placeVerified.status).toBe(200);
      const placeReceipt = placeVerified.body.preparedReceipt!;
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

  it("keeps a placement receipt bound to the saved item's Stash location", async () => {
    const f = await fixture();
    try {
      const captured = await f.send("research-stash", f.capture);
      const saved = captured.body.document.stashResearchItems![0]!;
      expect(saved.noteRowId).toBe(f.note.id);
      const base = { ...f.common, action: "place", document: captured.body.document,
        expectedDocumentRevision: captured.body.document.rowEditRevision, itemId: saved.id, cueId: id(940010),
        placement: f.placement, acknowledgeNarrationOverlap: true };
      const prepared = await f.send("research-stash-audio-prepare", base);
      const verified = await f.send("research-stash-audio-verify", { ...base, preparedReceipt: prepared.body.preparedReceipt });
      const receipt = verified.body.preparedReceipt!;
      // Detached while preparing: the late placement must not consume it from its new location.
      const detached = structuredClone(captured.body.document);
      detached.stashResearchItems![0]!.noteRowId = null;
      const late = await f.send("research-stash", { ...base, document: detached, preparedReceipt: receipt });
      expect(late.status).toBe(409);
      expect((await f.send("research-stash", { ...base, preparedReceipt: receipt })).body.ok).toBe(true);
    } finally {
      await rm(f.directory, { recursive: true, force: true });
    }
  });

  it("binds a capture receipt to the Stash note it was prepared for", async () => {
    const f = await fixture();
    try {
      const prepared = await f.send("research-stash-audio-prepare", f.capture);
      const verified = await f.send("research-stash-audio-verify", { ...f.capture, preparedReceipt: prepared.body.preparedReceipt });
      const receipt = verified.body.preparedReceipt!;
      const rewritten = structuredClone(f.document);
      const stashed = rewritten.stash!.flatMap(bundle => bundle.rows).find(row => row.id === f.note.id)!;
      expect(stashed.type).toBe("narration");
      if (stashed.type === "narration") { stashed.version++; stashed.text += " rewritten"; }
      const late = await f.send("research-stash", { ...f.capture, document: rewritten, preparedReceipt: receipt });
      expect(late.status).toBe(409);
      expect((await f.send("research-stash", { ...f.capture, preparedReceipt: receipt })).body.ok).toBe(true);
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
