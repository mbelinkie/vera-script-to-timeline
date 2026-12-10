import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import {
  parkAttachedFootageForSortingV2, presentAttachedFootageForSortingV2,
  snapshotResearchCandidateV2, validateScriptDocumentV2,
} from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ResearchClipSnapshotV2 } from "@vera/contracts/v2";
import { ProjectAuthError, type SuiteIdentityPort } from "@vera/project-authorization";
import { ResearchReadError } from "@vera/contracts/research-clip-client";
import { researchCandidate, researchNote, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import { documentFor, harness } from "../../project-documents/test/helpers.js";
import { createProjectApiHandler } from "../../project-documents/src/api.js";
import { createAuthoringHandler, type AuthoringResearchAccess } from "../src/authoring.js";
import { resolveResearchMedia, type ResearchMediaConfig } from "../src/research-media-authoring.js";
import { makeResearchBindingProofMedia } from "./research-binding-proof-media.js";

const origin = "https://local.stt.test";
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const old = researchCandidate();
const revised = {
  ...old, version: 4,
  selection: {
    ...old.selection, exportStartMs: 1000, exportEndMs: 1334,
    transcriptStartMs: 1050, transcriptEndMs: 1250, text: "Revised synthetic cut",
  },
  englishText: "Revised synthetic cut",
};
const latest = snapshotResearchCandidateV2(revised);

function canonicalNote(): NarrationBlockV2 {
  const note = researchNote(730100);
  note.attachedFootage = { clip: researchOccurrence(730120, true) };
  note.stashOrigin = {
    kind: "note", returnEligible: true, parentRowId: null,
    sectionId: null, afterSiblingRowId: null, beforeSiblingRowId: null,
  };
  expect(presentAttachedFootageForSortingV2(note)).toBe(true);
  expect(parkAttachedFootageForSortingV2(structuredClone(note))).toBe(true);
  return note;
}

function attached(row: unknown): NarrationBlockV2 {
  const note = row as NarrationBlockV2;
  if (note.type !== "narration" || !note.attachedFootage || !note.primaryVisualSequence) {
    throw new Error("Expected canonical narration attachment");
  }
  return note;
}

async function publishRevisedCut(root: string, exportRoot: string, pin: ResearchClipSnapshotV2,
  rowId: string, payloadId: string) {
  const proofRoot = join(root, "proof");
  await mkdir(proofRoot);
  const proof = await makeResearchBindingProofMedia(proofRoot, pin, rowId, payloadId);
  const folder = join(proofRoot, "verified-cut");
  const manifestPath = join(folder, pin.clipId + ".json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
  // The existing fixture builds a legacy manifest; versioned export requires exact clipVersion.
  await writeFile(manifestPath, JSON.stringify({ ...manifest, clipVersion: pin.clipVersion }));
  const dest = join(exportRoot, pin.clipId + "-v" + pin.clipVersion);
  await rename(folder, dest);
  return { digest: proof.digest, folder: dest };
}

it.each(["retry", "concurrent edit"] as const)("prepares the saved narrated Update safely: %s", async scenario => {
  const h = await harness();
  const root = await realpath(await mkdtemp(join(tmpdir(), "vera-narrated-update-")));
  try {
    const projectId = randomUUID();
    const document = documentFor(projectId);
    const note = canonicalNote();
    const other = researchOccurrence(730200, true);
    other.visualOnlyTiming.selectedSourceRange = { startFrame: 36, durationFrames: 48 };
    document.activeDraft.blocks = [note, other];
    const occurrence = note.attachedFootage!.clip;
    expect(occurrence.visualOnlyTiming.selectedSourceRange).toEqual({ startFrame: 24, durationFrames: 36 });
    expect(other.researchClip).toEqual(occurrence.researchClip);
    const validation = validateScriptDocumentV2(document);
    expect(validation, JSON.stringify(validation)).toMatchObject({ valid: true });
    await h.service.createProject(h.owner, {
      projectId, title: "Synthetic narrated Prep Media", document, clientRequestId: randomUUID(),
    });
    const head = () => h.service.getDocument(projectId, h.owner);
    const history = () => h.service.listDocumentRevisions(projectId, h.owner);
    const initial = await head();
    await h.service.applyResearchChoice(projectId, h.owner, {
      choice: "update", occurrenceId: occurrence.id,
      researchProjectId: latest.researchProjectId, clipId: latest.clipId,
      expectedRevision: initial.revision, expectedClipVersion: old.version,
      expectedLatestVersion: latest.clipVersion, clientMutationId: randomUUID(),
    }, latest);
    const updated = await head();
    expect(updated.document.rowEditRevision).toBe(initial.document.rowEditRevision);
    expect(updated.revision).toBe(initial.revision + 1);
    const updatedNote = attached(updated.document.activeDraft.blocks[0]);
    const updatedClip = updatedNote.attachedFootage!.clip;
    expect(updatedClip.researchClip).toEqual(latest);
    expect(updatedClip.payload.pictureKind).toBe("unresolved_visual");
    expect(updatedClip.frameBinding).toBeUndefined();
    expect(updatedClip.visualOnlyTiming.selectedSourceRange).toBeUndefined();
    expect(parkAttachedFootageForSortingV2(structuredClone(updatedNote))).toBe(true);
    expect(updated.document.activeDraft.blocks[1]).toEqual(other);
    const savedHistory = await history();

    // The handler's trusted projects port invokes real persistence. No fake PUT.
    const identity: SuiteIdentityPort = {
      authenticate: () => Promise.resolve({ issuer: "https://trusted.suite.test", subject: "owner" }),
    };
    const api = createProjectApiHandler({ identity, authorization: h.auth, documents: h.service });
    const projects = vi.fn((request: Request) => api(request));
    const authorizeTimelineProject = vi.fn(() => Promise.resolve());
    const clipRead = vi.fn<AuthoringResearchAccess["catalog"]["clip"]>((project, clip) => {
      expect(project).toBe(latest.researchProjectId);
      expect(clip).toBe(latest.clipId);
      return Promise.resolve(revised);
    });
    const catalog: AuthoringResearchAccess["catalog"] = {
      projects: () => Promise.resolve([{ id: latest.researchProjectId, name: "Synthetic Research" }]),
      clips: () => Promise.resolve([revised]),
      clip: clipRead,
    };
    const research = { catalog, authorizeTimelineProject };
    const exportRoot = join(root, "exports");
    const mediaRoot = join(root, "media");
    await mkdir(exportRoot);
    await mkdir(mediaRoot);
    const config: ResearchMediaConfig = {
      projectId, mediaRoot, exportRoot, cwd: repo,
      python: process.env.VERA_PROOF_PYTHON ?? join(repo, ".venv", "bin", "python"),
    };
    const host = createAuthoringHandler(origin, "Bearer synthetic", projects,
      research, false, authorizeTimelineProject, config);
    const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin,
      "content-type": "application/json" };
    const enrolled = await host.handle(new Request(origin + "/authoring/session", {
      method: "POST", headers: { ...headers, "x-vera-launch": host.launchCode },
    }));
    expect(enrolled?.status).toBe(200);
    const { sessionProof } = await enrolled!.json() as { sessionProof: string };
    const bind = async (saved = updated, action: "bind" | "describe" = "bind") => {
      const result = await host.handle(new Request(origin + "/authoring/research-media", {
        method: "POST", headers: { ...headers, "x-vera-session": sessionProof },
        body: JSON.stringify({
          timelineProjectId: projectId, clipRowId: occurrence.id, action,
          expectedRevision: saved.revision, expectedDigest: saved.digest,
          expectedRowEditRevision: saved.document.rowEditRevision ?? 0,
        }),
      }));
      if (!result) throw new Error("Expected Research media response");
      return result;
    };
    const puts = () => projects.mock.calls.filter(([req]) => req.method === "PUT").length;

    const expectUnchanged = async (result: Response, status: number, body: object) => {
      expect(result.status, await result.clone().text()).toBe(status);
      expect(await result.json()).toEqual(body);
      // Exact head includes digest, document (both owner and mirror), and saved revision.
      expect(await head()).toEqual(updated);
      expect(await history()).toEqual(savedHistory);
      expect(puts()).toBe(0);
    };

    if (scenario === "retry") {
      await expectUnchanged(await bind(), 404, { error: "research_media_missing", bindable: true });
      await expectUnchanged(await bind(initial), 409, { error: "research_media_stale" });
    }

    const proof = await publishRevisedCut(root, exportRoot, latest, occurrence.id, occurrence.payload.payloadId);
    if (scenario === "concurrent edit") {
      // An ordinary unrelated saved edit occurs after the worker resolves the revised cut.
      // Keep its write outside the binding port so any Prep Media PUT is still counted.
      let concurrentHead: Awaited<ReturnType<typeof head>> | undefined;
      let concurrentHistory: Awaited<ReturnType<typeof history>> | undefined;
      clipRead.mockClear();
      clipRead.mockResolvedValueOnce(revised).mockImplementationOnce(async () => {
        const edited = structuredClone(updated.document);
        edited.title += " (concurrent edit)";
        await h.service.putDocument(projectId, h.owner, {
          expectedRevision: updated.revision, clientMutationId: randomUUID(), document: edited,
        });
        concurrentHead = await head();
        concurrentHistory = await history();
        expect(concurrentHead.document).toEqual(edited);
        return revised;
      });
      const result = await bind();
      expect(result.status, await result.clone().text()).toBe(409);
      expect(await result.json()).toEqual({ error: "research_media_stale" });
      expect(clipRead).toHaveBeenCalledTimes(2);
      expect(concurrentHead?.revision).toBe(updated.revision + 1);
      expect(concurrentHistory?.revisions.slice(1)).toEqual(savedHistory.revisions);
      expect(await head()).toEqual(concurrentHead);
      expect(await history()).toEqual(concurrentHistory);
      expect(puts()).toBe(0);
      expect(attached((await head()).document.activeDraft.blocks[0])).toEqual(updatedNote);
      return;
    }

    // A legacy export claiming the old revision/selection is deliberately not valid
    // for the saved v4 pin. The real worker must refuse rather than reuse the old trim.
    const legacy = join(exportRoot, latest.clipId);
    const manifestName = latest.clipId + ".json";
    const manifestPath = join(proof.folder, manifestName);
    const manifest = await readFile(manifestPath, "utf8");
    await rename(proof.folder, legacy);
    await writeFile(join(legacy, manifestName), JSON.stringify({
      ...JSON.parse(manifest), clipVersion: old.version,
      exportStartMs: old.selection.exportStartMs, exportEndMs: old.selection.exportEndMs,
    }));
    await expectUnchanged(await bind(), 422, { error: "research_media_unavailable" });
    await rename(legacy, proof.folder);
    await writeFile(manifestPath, manifest);

    // A revised package with damaged artifact bytes is also refused by the real worker.
    const subtitles = join(proof.folder, latest.clipId + ".en.srt");
    const originalSubtitles = await readFile(subtitles);
    await writeFile(subtitles, "Damaged synthetic subtitles");
    await expectUnchanged(await bind(), 422, { error: "research_media_unavailable" });
    await writeFile(subtitles, originalSubtitles);

    // A failing disposable worker exercises the ordinary subprocess error path.
    const worker = join(root, "failed-worker");
    await writeFile(worker, "#!/bin/sh\ncat >/dev/null\nexit 4\n", { mode: 0o700 });
    const realPython = config.python;
    config.python = worker;
    try {
      await expectUnchanged(await bind(), 422, { error: "research_media_unavailable" });
    } finally {
      config.python = realPython;
    }

    // Catalog drift is refused even with a good package present.
    for (const changed of [old, {
      ...revised, selection: { ...revised.selection, exportEndMs: revised.selection.exportEndMs + 1 },
    }]) {
      clipRead.mockClear();
      clipRead.mockResolvedValueOnce(changed);
      await expectUnchanged(await bind(), 409, { error: "research_pin_changed" });
      expect(clipRead).toHaveBeenCalledTimes(1);
    }
    authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    await expectUnchanged(await bind(), 403, { error: "action_not_allowed" });
    clipRead.mockRejectedValueOnce(new ResearchReadError(403, "Private synthetic catalog details"));
    await expectUnchanged(await bind(), 403, { error: "research_project_forbidden" });

    clipRead.mockClear();
    clipRead.mockResolvedValueOnce(revised).mockResolvedValueOnce(old);
    await expectUnchanged(await bind(), 409, { error: "research_pin_changed" });
    expect(clipRead).toHaveBeenCalledTimes(2);

    // Independently inspect the worker's verified descriptor, not a guessed ms -> frame conversion.
    const verified = await resolveResearchMedia(config, latest, occurrence.id, occurrence.payload.payloadId, false);
    expect(verified.descriptor.sourceSnapshot).toMatchObject({
      version: latest.clipVersion, contentHash: proof.digest,
    });
    expect(verified.binding).toMatchObject({
      clipId: latest.clipId, clipVersion: latest.clipVersion, loggedStartFrame: 0, loggedEndFrame: 8,
    });
    expect(verified.sourceFrameMap).toMatchObject({
      decodedPackageFrameCount: 8, decodedPackageFrameRate: { numerator: 24000, denominator: 1001 },
    });
    expect(verified.descriptor.selectedSourceRange).toEqual({ startFrame: 0, endFrame: 8 });
    expect(verified.binding.mediaReferenceId).not.toBe(occurrence.frameBinding!.mediaReferenceId);

    // Retry uses the very same saved Update clocks after every refusal, not another
    // Update or a fabricated unresolved row.
    const result = await bind();
    expect(result.status, await result.clone().text()).toBe(200);
    const after = await head();
    expect(after.revision).toBe(updated.revision + 1);
    expect(after.document.rowEditRevision).toBe((updated.document.rowEditRevision ?? 0) + 1);
    const boundNote = attached(after.document.activeDraft.blocks[0]);
    const clip = boundNote.attachedFootage!.clip;
    expect(clip.researchClip).toEqual(latest);
    expect(clip.frameBinding).toEqual(verified.binding);
    expect(clip.payload).toMatchObject({
      pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: verified.binding.mediaReferenceId },
    });
    expect(clip.visualOnlyTiming.selectedSourceRange).toEqual({ startFrame: 0, durationFrames: 8 });
    expect(boundNote.orderKey).toBe(updatedNote.orderKey);
    expect(boundNote.tokens).toEqual(updatedNote.tokens);
    expect(after.document.activeDraft.blocks.map(row => row.id)).toEqual(updated.document.activeDraft.blocks.map(row => row.id));
    expect(after.document.activeDraft.blocks[1]).toEqual(other);
    expect(parkAttachedFootageForSortingV2(structuredClone(boundNote))).toBe(true);
    const expected = structuredClone(updated.document);
    const expectedNote = attached(expected.activeDraft.blocks[0]);
    const expectedSequence = expectedNote.primaryVisualSequence!;
    const expectedSlot = expectedSequence.slots[0]!;
    if (expectedSlot.kind !== "content" || expectedSlot.payload.kind !== "visual") {
      throw new Error("Expected projected visual slot");
    }
    const mirrorId = expectedSlot.payload.payloadId;
    expect(parkAttachedFootageForSortingV2(expectedNote)).toBe(true);
    const expectedClip = expectedNote.attachedFootage!.clip;
    expectedClip.frameBinding = verified.binding;
    expectedClip.payload.pictureKind = "clip";
    expectedClip.payload.source = { kind: "media_reference", mediaReferenceId: verified.binding.mediaReferenceId };
    expectedClip.visualOnlyTiming.selectedSourceRange = { startFrame: 0, durationFrames: 8 };
    expectedClip.version++;
    expect(presentAttachedFootageForSortingV2(expectedNote)).toBe(true);
    expectedNote.version++;
    expectedSequence.version++;
    expectedSlot.version++;
    expected.rowEditRevision = (expected.rowEditRevision ?? 0) + 1;
    expect(after.document).toEqual(expected);
    expect(boundNote.primaryVisualSequence!.slots[0]).toMatchObject({
      id: expectedSlot.id,
      payload: {
        kind: "visual", payloadId: mirrorId, researchClip: latest,
        frameBinding: verified.binding,
        sourceUsage: { sourceInFrame: 0 },
        selectedSourceRange: { startFrame: 0, durationFrames: 8 },
      },
    });
    expect((await h.service.getDocumentRevision(projectId, h.owner, updated.revision)).document).toEqual(updated.document);
    expect((await h.service.getDocumentRevision(projectId, h.owner, initial.revision)).document).toEqual(initial.document);
    expect(puts()).toBe(1);
    const boundHistory = await history();
    expect(boundHistory.revisions).toHaveLength(savedHistory.revisions.length + 1);
    expect(boundHistory.revisions[0]).toMatchObject({ revision: after.revision, digest: after.digest });
    expect(boundHistory.revisions.slice(1)).toEqual(savedHistory.revisions);
    expect(authorizeTimelineProject).toHaveBeenCalledWith(projectId, "edit_document");
    const alreadyBound = await bind(after);
    expect(alreadyBound.status).toBe(200);
    expect(await alreadyBound.json()).toMatchObject({ bound: true, binding: verified.binding });
    expect(await head()).toEqual(after);
    expect(await history()).toEqual(boundHistory);
    expect(puts()).toBe(1);
  } finally {
    await h.db.close();
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
