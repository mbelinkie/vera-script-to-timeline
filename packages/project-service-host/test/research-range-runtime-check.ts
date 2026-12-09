import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  parkAttachedFootageForSortingV2, presentAttachedFootageForSortingV2,
  snapshotResearchCandidateV2, validateScriptDocumentV2,
} from "@vera/contracts/authoring-v2";
import type { PrincipalRef } from "@vera/contracts";
import { ResearchReadError } from "@vera/contracts/research-clip-client";
import { ResearchReadDeniedError, type ResearchAuthorizedReadPort } from "@vera/project-documents";
import { researchCandidate, researchNote, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import type { AuthoringResearchCatalog } from "../src/authoring.js";
import { accountFixture } from "./account-fixture.js";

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

/** Phase 1: same mounted host and saved occurrence will continue into media preparation. */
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
  const host = await accountFixture(false, undefined, port, { catalog });
  try {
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

    return {
      compareUntouched, keepPreserved, updateApplied: { ...supported, revisions },
      staleOrRevokedRefusal: { status: refused, refusals: [stale, revoked] },
      unauthorizedActor: { status: refused, refusals: [...unauthorized], researchReads },
    };
  } finally {
    await host.stop();
  }
}
