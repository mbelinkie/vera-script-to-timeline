import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parkAttachedFootageForSortingV2, presentAttachedFootageForSortingV2,
  snapshotResearchCandidateV2, validateScriptDocumentV2,
} from "@vera/contracts/authoring-v2";
import type { PrincipalRef } from "@vera/contracts";
import { ResearchReadError } from "@vera/contracts/research-clip-client";
import { ResearchReadDeniedError, type ResearchAuthorizedReadPort } from "@vera/project-documents";
import { researchCandidate, researchNote, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import type { AuthoringResearchCatalog } from "../src/authoring.js";
import { resolveResearchMedia, type ResearchMediaConfig } from "../src/research-media-authoring.js";
import { accountFixture } from "./account-fixture.js";
import { makeResearchBindingProofMedia } from "./research-binding-proof-media.js";

const old = researchCandidate();
const revised = {
  ...old, version: 4,
  selection: {
    ...old.selection, exportStartMs: 1000, exportEndMs: 1334,
    transcriptStartMs: 1050, transcriptEndMs: 1250, text: "Revised synthetic cut",
  },
  englishText: "Revised synthetic cut",
};

type Actor = "editor" | "viewer" | "outsider";
const supported = { status: "supported" } as const;
const refused = "refused_as_expected" as const;

/** One disposable mounted host from reviewed choice to verified media binding. */
export async function runResearchRangeRuntimeCheck() {
  let current = revised;
  let editor: PrincipalRef | undefined;
  let allowed = false;
  const reads: Array<{ principal: PrincipalRef; project: string; clip: string }> = [];
  const assertIdentity = (project: string, clip: string) => {
    assert.equal(project, old.projectId);
    assert.equal(clip, old.id);
  };
  const port: ResearchAuthorizedReadPort = {
    readCurrentClip(principal, project, clip) {
      reads.push({ principal, project, clip });
      assertIdentity(project, clip);
      if (!allowed || principal.principalKind !== "user" || principal.principalId !== editor?.principalId) {
        return Promise.reject(new ResearchReadDeniedError());
      }
      assert.deepEqual(principal, editor);
      return Promise.resolve(structuredClone(current));
    },
  };
  const catalogRead = () => allowed && editor
    ? Promise.resolve(structuredClone(current))
    : Promise.reject(new ResearchReadError(403, "Synthetic refusal"));
  const catalog: AuthoringResearchCatalog = {
    projects: () => Promise.resolve(allowed && editor ? [{ id: old.projectId, name: "Synthetic Research" }] : []),
    clips: (project) => {
      assert.equal(project, old.projectId);
      return catalogRead().then((clip) => [clip]);
    },
    clip: (project, clip) => {
      assertIdentity(project, clip);
      return catalogRead();
    },
  };
  const root = await realpath(await mkdtemp(join(tmpdir(), "vera-research-range-")));
  let running: Awaited<ReturnType<typeof accountFixture>> | undefined;
  try {
    const exportRoot = join(root, "exports");
    const mediaRoot = join(root, "media");
    await mkdir(exportRoot);
    await mkdir(mediaRoot);
    const cwd = fileURLToPath(new URL("../../../", import.meta.url));
    const config: ResearchMediaConfig = {
      projectId: "", mediaRoot, exportRoot, cwd,
      python: process.env.VERA_PROOF_PYTHON ?? join(cwd, ".venv", "bin", "python"),
    };
    const host = await accountFixture(false, undefined, port, {
      catalog, media: (projectId) => {
        config.projectId = projectId;
        return config;
      },
    });
    running = host;
    assert(host.host.authoringLaunchCode, "QA authoring route must be mounted");
    const owner = host.actors.owner!;
    editor = host.actors.editor!;
    allowed = true;
    const note = researchNote(730100);
    note.attachedFootage = { clip: researchOccurrence(730120, true) };
    note.stashOrigin = {
      kind: "note", returnEligible: true, parentRowId: null,
      sectionId: null, afterSiblingRowId: null, beforeSiblingRowId: null,
    };
    assert.equal(presentAttachedFootageForSortingV2(note), true);
    assert.equal(parkAttachedFootageForSortingV2(structuredClone(note)), true);
    const occurrence = note.attachedFootage.clip;
    const other = researchOccurrence(730200, true);
    other.visualOnlyTiming.selectedSourceRange = { startFrame: 36, durationFrames: 48 };
    assert.deepEqual(occurrence.visualOnlyTiming.selectedSourceRange, { startFrame: 24, durationFrames: 36 });
    assert.deepEqual(other.researchClip, occurrence.researchClip);
    const document = structuredClone(host.document);
    document.activeDraft.blocks = [note, other];
    const validation = validateScriptDocumentV2(document);
    assert.equal(validation.valid, true, JSON.stringify(validation));
    await host.documents.putDocument(host.projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(), document,
    });

    const head = () => host.documents.getDocument(host.projectId, owner);
    const history = () => host.documents.listDocumentRevisions(host.projectId, owner);
    const before = await head();
    const beforeHistory = await history();
    const originalRevision = await host.documents.getDocumentRevision(host.projectId, owner, before.revision);
    assert.equal(before.revision, 1);
    assert.deepEqual(before.document.activeDraft.blocks, [note, other]);
    const unchanged = async () => {
      assert.deepEqual(await head(), before);
      assert.deepEqual(await history(), beforeHistory);
    };

    const base = "/v1/projects/" + host.projectId + "/research-choices";
    const comparison = base + "/compare?occurrenceId=" + occurrence.id;
    const get = (path: string, who: Actor = "editor") =>
      fetch(host.origin + path, { headers: { authorization: host.bearers[who]! } });
    const input = (choice: "keep" | "update") => ({
      choice, occurrenceId: occurrence.id, researchProjectId: old.projectId, clipId: old.id,
      expectedRevision: before.revision, expectedClipVersion: 3, expectedLatestVersion: 4,
      ...(choice === "update" ? { clientMutationId: randomUUID() } : {}),
    });
    const post = (body: ReturnType<typeof input>, who: Actor = "editor") =>
      fetch(host.origin + base + "/choice", {
        method: "POST", headers: { authorization: host.bearers[who]!, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const expectRefusal = async (response: Response, status: number, error: string) => {
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), { error });
      await unchanged();
      return error;
    };
    const pin = snapshotResearchCandidateV2(revised);
    const compare = async () => {
      const response = await get(comparison);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        projectId: host.projectId, revision: before.revision, digest: before.digest,
        occurrenceId: occurrence.id, location: { kind: "active_attachment", rowId: note.id },
        assessment: { kind: "update_available", pinned: occurrence.researchClip,
          latest: pin, changedFields: ["loggedSelection", "englishText"] },
      });
      await unchanged();
    };
    const list = await get(base);
    assert.equal(list.status, 200);
    const summary = (occurrenceId: string, kind: string, rowId: string) => ({
      occurrenceId, location: { kind, rowId }, pinnedVersion: 3, latestVersion: 4,
      state: "update_available", changedFields: ["loggedSelection", "englishText"],
    });
    assert.deepEqual(await list.json(), {
      projectId: host.projectId, revision: before.revision, digest: before.digest,
      occurrences: [summary(occurrence.id, "active_attachment", note.id),
        summary(other.id, "active_visual", other.id)],
    });
    assert.equal(reads.length, 1);
    await compare();
    assert.equal(reads.length, 2);
    const compareUntouched = supported;

    const keep = await post(input("keep"));
    assert.equal(keep.status, 200);
    assert.deepEqual(await keep.json(), { projectId: host.projectId, choice: "keep",
      revision: before.revision, digest: before.digest, unchanged: true });
    await unchanged();
    const keepPreserved = supported;

    const unauthorizedStart = reads.length;
    const unauthorized = new Set<string>();
    for (const choice of ["keep", "update"] as const) {
      for (const who of ["viewer", "outsider"] as const) {
        unauthorized.add(await expectRefusal(await post(input(choice), who), 403, "action_not_allowed"));
      }
    }
    unauthorized.add(await expectRefusal(await get(base, "outsider"), 403, "action_not_allowed"));
    unauthorized.add(await expectRefusal(await get(comparison, "outsider"), 403, "action_not_allowed"));
    const researchReads = reads.length - unauthorizedStart;
    assert.equal(researchReads, 0);

    current = { ...revised, version: 5 };
    const stale = await expectRefusal(await post(input("update")), 409, "version_conflict");
    current = revised;
    allowed = false;
    const revoked = await expectRefusal(await post(input("update")), 403, "action_not_allowed");
    allowed = true;
    await compare();

    const updateInput = input("update");
    const update = await post(updateInput);
    assert.equal(update.status, 200);
    const updated = await head();
    const savedHistory = await history();
    const revisions = updated.revision - before.revision;
    assert.equal(revisions, 1);
    assert.notEqual(updated.digest, before.digest);
    assert.deepEqual(await update.json(), { projectId: host.projectId, revision: updated.revision,
      digest: updated.digest, clientMutationId: updateInput.clientMutationId, duplicateDelivery: false });

    // Independently describe the exact allowed changes; the implementation is not the oracle.
    const expected = structuredClone(before.document);
    const row = expected.activeDraft.blocks[0];
    assert(row?.type === "narration" && row.attachedFootage && row.primaryVisualSequence);
    const clip = row.attachedFootage.clip;
    clip.researchClip = structuredClone(pin);
    delete clip.frameBinding;
    clip.payload.pictureKind = "unresolved_visual";
    clip.payload.source = { kind: "unresolved_visual",
      description: "Research clip lacks verified Timeline media/frame binding" };
    delete clip.visualOnlyTiming.selectedSourceRange;
    clip.version += 1;
    const sequence = row.primaryVisualSequence;
    const slot = sequence.slots[0];
    assert(slot?.kind === "content" && slot.payload.kind === "visual");
    slot.payload.researchClip = structuredClone(pin);
    delete slot.payload.frameBinding;
    delete slot.payload.selectedSourceRange;
    slot.payload.pictureKind = "unresolved_visual";
    slot.payload.source = structuredClone(clip.payload.source);
    slot.payload.sourceUsage = null;
    slot.version += 1;
    sequence.version += 1;
    row.version += 1;
    assert.deepEqual(updated.document, expected);
    assert.deepEqual(updated.document.activeDraft.blocks[1], other);
    const updatedNote = updated.document.activeDraft.blocks[0];
    assert(updatedNote?.type === "narration");
    assert.equal(parkAttachedFootageForSortingV2(structuredClone(updatedNote)), true);
    assert.equal(savedHistory.revisions.length, beforeHistory.revisions.length + 1);
    assert.deepEqual(savedHistory.revisions.slice(1), beforeHistory.revisions);
    assert.deepEqual(await host.documents.getDocumentRevision(host.projectId, owner, before.revision), originalRevision);
    assert.deepEqual(reads, Array.from({ length: 7 }, () => ({ principal: editor,
      project: old.projectId, clip: old.id })));

    // Enroll through the real authoring route on the SAME host (fixed QA Editor).
    const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin",
      origin: host.origin, "content-type": "application/json" };
    const enrolled = await fetch(host.origin + "/authoring/session", {
      method: "POST", headers: { ...headers, "x-vera-launch": host.host.authoringLaunchCode },
    });
    assert.equal(enrolled.status, 200);
    const { sessionProof } = await enrolled.json() as { sessionProof: string };
    assert(typeof sessionProof === "string" && sessionProof.length > 0);
    const bind = (basis: typeof updated = updated) => fetch(host.origin + "/authoring/research-media", {
      method: "POST", headers: { ...headers, "x-vera-session": sessionProof },
      body: JSON.stringify({
        timelineProjectId: host.projectId, clipRowId: occurrence.id, action: "bind",
        expectedRevision: basis.revision, expectedDigest: basis.digest,
        expectedRowEditRevision: basis.document.rowEditRevision ?? 0,
      }),
    });
    const prepRefusals: string[] = [];
    const expectPrepRefusal = async (response: Response, status: number,
      body: { error: string; bindable?: boolean }) => {
      assert.equal(response.status, status, body.error);
      assert.deepEqual(await response.json(), body);
      assert.deepEqual(await head(), updated);
      assert.deepEqual(await history(), savedHistory);
      prepRefusals.push(body.error);
    };
    await expectPrepRefusal(await bind(), 404, { error: "research_media_missing", bindable: true });
    await expectPrepRefusal(await bind(before), 409, { error: "research_media_stale" });

    // Publish the versioned package exactly as #930 does, using only generated media.
    const proofRoot = join(root, "proof");
    await mkdir(proofRoot);
    const proof = await makeResearchBindingProofMedia(proofRoot, pin, occurrence.id, occurrence.payload.payloadId);
    const folder = join(proofRoot, "verified-cut");
    const manifestPath = join(folder, pin.clipId + ".json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
    await writeFile(manifestPath, JSON.stringify({ ...manifest, clipVersion: pin.clipVersion }));
    const published = join(exportRoot, pin.clipId + "-v" + pin.clipVersion);
    await rename(folder, published);

    // A damaged synthetic artifact exercises the real worker's refusal, not a mocked success.
    const subtitles = join(published, pin.clipId + ".en.srt");
    const originalSubtitles = await readFile(subtitles);
    await writeFile(subtitles, "Damaged synthetic subtitles");
    try {
      await expectPrepRefusal(await bind(), 422, { error: "research_media_unavailable" });
    } finally {
      await writeFile(subtitles, originalSubtitles);
    }
    current = old;
    try {
      await expectPrepRefusal(await bind(), 409, { error: "research_pin_changed" });
    } finally {
      current = revised;
    }
    const retryBasis = await head();
    const failedPrepRevisions = retryBasis.revision - updated.revision;
    const additionalUpdateRevisions = retryBasis.revision - before.revision - revisions;
    assert.equal(failedPrepRevisions, 0);
    assert.equal(additionalUpdateRevisions, 0);
    assert.deepEqual(retryBasis, updated);

    // Inspect the decoded descriptor independently before the successful HTTP retry.
    const verified = await resolveResearchMedia(config, pin, occurrence.id, occurrence.payload.payloadId, false);
    const { binding, sourceFrameMap, descriptor } = verified;
    assert.equal(descriptor.sourceSnapshot.version, pin.clipVersion);
    assert.equal(descriptor.sourceSnapshot.contentHash, proof.digest);
    assert.equal(binding.clipId, pin.clipId);
    assert.equal(binding.clipVersion, 4);
    assert.equal(binding.loggedStartFrame, 0);
    assert.equal(binding.loggedEndFrame, 8);
    assert.equal(sourceFrameMap.decodedPackageFrameCount, 8);
    assert.deepEqual(sourceFrameMap.decodedPackageFrameRate, { numerator: 24000, denominator: 1001 });
    assert.deepEqual(descriptor.selectedSourceRange, { startFrame: 0, endFrame: 8 });
    assert(occurrence.frameBinding);
    assert.notEqual(binding.mediaReferenceId, occurrence.frameBinding.mediaReferenceId);

    // Retry the original saved Update clocks; there is no second choice mutation.
    const bound = await bind();
    assert.equal(bound.status, 200);
    const after = await head();
    const bindingRevisions = after.revision - updated.revision;
    assert.equal(bindingRevisions, 1);
    assert.notEqual(after.digest, updated.digest);
    const receipt = await bound.json() as { clientMutationId: string };
    assert(typeof receipt.clientMutationId === "string" && receipt.clientMutationId.length > 0);
    assert.deepEqual(receipt, { projectId: host.projectId, revision: after.revision, digest: after.digest,
      clientMutationId: receipt.clientMutationId, duplicateDelivery: false });

    // Independent expected projection, with explicit version, range and source changes.
    const expectedBound = structuredClone(updated.document);
    const expectedNote = expectedBound.activeDraft.blocks[0];
    assert(expectedNote?.type === "narration" && expectedNote.attachedFootage && expectedNote.primaryVisualSequence);
    const boundClip = expectedNote.attachedFootage.clip;
    const boundSequence = expectedNote.primaryVisualSequence;
    const boundSlot = boundSequence.slots[0];
    assert(boundSlot?.kind === "content" && boundSlot.payload.kind === "visual");
    boundClip.frameBinding = binding;
    boundClip.payload.pictureKind = "clip";
    boundClip.payload.source = { kind: "media_reference", mediaReferenceId: binding.mediaReferenceId };
    boundClip.visualOnlyTiming.selectedSourceRange = { startFrame: 0, durationFrames: 8 };
    boundClip.version++;
    boundSlot.payload.frameBinding = binding;
    boundSlot.payload.pictureKind = "clip";
    boundSlot.payload.source = structuredClone(boundClip.payload.source);
    boundSlot.payload.sourceUsage = { sourceInFrame: 0 };
    boundSlot.payload.selectedSourceRange = { startFrame: 0, durationFrames: 8 };
    boundSlot.version++;
    boundSequence.version++;
    expectedNote.version++;
    expectedBound.rowEditRevision = (expectedBound.rowEditRevision ?? 0) + 1;
    assert.deepEqual(after.document, expectedBound);
    assert.deepEqual(after.document.activeDraft.blocks[1], other);
    const boundNote = after.document.activeDraft.blocks[0];
    assert(boundNote?.type === "narration");
    assert.equal(parkAttachedFootageForSortingV2(structuredClone(boundNote)), true);
    const boundHistory = await history();
    assert.equal(boundHistory.revisions.length, savedHistory.revisions.length + 1);
    assert.equal(boundHistory.revisions[0]?.revision, after.revision);
    assert.equal(boundHistory.revisions[0]?.digest, after.digest);
    assert.deepEqual(boundHistory.revisions.slice(1), savedHistory.revisions);
    const savedUpdateRevision = await host.documents.getDocumentRevision(host.projectId, owner, updated.revision);
    assert.deepEqual(savedUpdateRevision.document, updated.document);
    assert.equal(savedUpdateRevision.digest, updated.digest);
    assert.deepEqual(await host.documents.getDocumentRevision(host.projectId, owner, before.revision), originalRevision);

    const alreadyBound = await bind(after);
    assert.equal(alreadyBound.status, 200);
    assert.deepEqual(await alreadyBound.json(), {
      binding, sourceFrameMap, bound: true, bindable: true,
      savedRange: { startFrame: 0, durationFrames: 8 }, transcriptTiming: null,
      revision: after.revision, digest: after.digest,
    });
    const final = await head();
    const alreadyBoundRetryRevisions = final.revision - after.revision;
    assert.equal(alreadyBoundRetryRevisions, 0);
    assert.deepEqual(final, after);
    assert.deepEqual(await history(), boundHistory);

    return {
      compareUntouched, keepPreserved, updateApplied: { ...supported, revisions },
      staleOrRevokedRefusal: { status: refused, refusals: [stale, revoked] },
      unauthorizedActor: { status: refused, refusals: [...unauthorized], researchReads },
      prepBoundInterval: { ...supported, clipVersion: binding.clipVersion,
        startFrame: binding.loggedStartFrame, endFrame: binding.loggedEndFrame,
        decodedFrames: sourceFrameMap.decodedPackageFrameCount,
        frameRate: sourceFrameMap.decodedPackageFrameRate },
      prepFailureSafe: { status: refused, refusals: prepRefusals, revisions: failedPrepRevisions },
      retryReusesSavedUpdate: { ...supported, additionalUpdateRevisions,
        failedPrepRevisions, bindingRevisions, alreadyBoundRetryRevisions },
    };
  } finally {
    try { await running?.stop(); }
    finally { await rm(root, { recursive: true, force: true }); }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  void runResearchRangeRuntimeCheck().then(result => {
    process.stdout.write(JSON.stringify(result) + "\n");
  }).catch(() => {
    process.stderr.write("Research range runtime check unverified/refused\n");
    process.exitCode = 1;
  });
}
