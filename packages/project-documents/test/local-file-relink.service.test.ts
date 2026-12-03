import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { applyProjectAuthorizationMigration, ProjectAuthorizationService, type SqlPool } from "@vera/project-authorization";
import { expect, it } from "vitest";

import {
  applyProjectCommentsMigration, applyProjectDocumentsMigration, applyProjectHistoryMigration,
  applyProjectIdeasMigration, applyProjectSubtitleCopiesMigration,
} from "../src/migration.js";
import { ProjectDocumentError } from "../src/model.js";
import { ProjectDocumentService, type LocalCopyVerifier } from "../src/service.js";

/* eslint-disable @typescript-eslint/require-await -- Test-only async SQL port. */

// Synthetic bytes standing in for the project-owned copy of an imported clip.
const copyBytes = Buffer.from("synthetic-945-clip-bytes".repeat(40));
const contentHash = `sha256:${createHash("sha256").update(copyBytes).digest("hex")}`;
const sizeBytes = copyBytes.length;

function localClipDocument(projectId: string) {
  const golden = JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
  ), "utf8")) as { document: ScriptDocumentV2 };
  const document = { ...golden.document, id: randomUUID(), projectId };
  const row = document.activeDraft.blocks[0] as NarrationBlockV2;
  const slot = row.primaryVisualSequence!.slots[0]!;
  if (slot.kind !== "content" || slot.payload.kind !== "visual" || slot.payload.source.kind !== "media_reference") {
    throw new Error("Expected a local clip slot");
  }
  // The clip starts as a placeholder; the #381 import is bound by placeLocalImport.
  slot.payload.sourceUsage = null;
  delete slot.payload.selectedSourceRange;
  slot.payload.pictureKind = "unresolved_visual";
  slot.payload.source = { kind: "unresolved_visual", description: "Waiting for the imported file" };
  return { document, row, payload: slot.payload, mediaReferenceId: randomUUID() };
}

async function open(path: string, localCopies?: LocalCopyVerifier) {
  const db = new PGlite(path);
  await db.waitReady;
  await applyProjectAuthorizationMigration(db);
  await applyProjectDocumentsMigration(db);
  await applyProjectCommentsMigration(db);
  await applyProjectHistoryMigration(db);
  await applyProjectIdeasMigration(db);
  await applyProjectSubtitleCopiesMigration(db);
  const pool: SqlPool = { connect: async () => db };
  const auth = new ProjectAuthorizationService(pool);
  const service = new ProjectDocumentService(pool, auth, localCopies);
  const owner = await auth.resolveActor({ issuer: "https://trusted.suite.test", subject: "owner" });
  return { db, auth, service, owner };
}

/** Measures the real bytes published in a synthetic project media folder; null when absent. */
function copyVerifier(file: string): LocalCopyVerifier {
  return {
    async measure() {
      const bytes = await readFile(file).catch(() => null);
      return bytes && { contentHash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, sizeBytes: bytes.length };
    },
  };
}

it("#945 places an import, relinks only a verified published copy as one Undo step and survives reopening", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vera-945-relink-"));
  const path = join(dir, "database");
  const copy = join(dir, "project-copy.bin");
  const projectId = randomUUID();
  const { document, row, payload, mediaReferenceId } = localClipDocument(projectId);
  const fingerprint = { mediaReferenceId, contentHash, sizeBytes };
  const target = (rowVersion: number) => ({ rowId: row.id, rowVersion, payloadId: payload.payloadId });
  try {
    let relinkedRevision = 0;
    {
      const { db, service, owner } = await open(path, copyVerifier(copy));
      await service.createProject(owner, { projectId, title: "Relink", clientRequestId: randomUUID(), document });
      const draft = await service.getDocument(projectId, owner);

      // The import is bound when it is placed (the only way a clip becomes relinkable).
      const placed = await service.placeLocalImport(projectId, owner, {
        expectedRevision: draft.revision, expectedDigest: draft.digest, clientMutationId: randomUUID(),
        placement: { target: target(row.version), receipt: { mediaReferenceId, kind: "clip" } },
      });
      const original = await service.getDocument(projectId, owner);
      expect(original.revision).toBe(placed.revision);
      const placedRow = original.document.activeDraft.blocks[0] as NarrationBlockV2;
      const placedSlot = placedRow.primaryVisualSequence!.slots[0]!;
      expect(placedSlot.kind === "content" && placedSlot.payload).toMatchObject({
        payloadId: payload.payloadId, source: { kind: "media_reference", mediaReferenceId }, pictureKind: "clip",
      });
      const relink = { target: target(placedRow.version), fingerprint };
      const attempt = (edit: Parameters<typeof service.relinkLocalFile>[2]["edit"], base = original, mutation = randomUUID()) =>
        service.relinkLocalFile(projectId, owner, { expectedRevision: base.revision, expectedDigest: base.digest,
          clientMutationId: mutation, edit });

      // The project copy is absent: matching fingerprints alone commit nothing.
      const absent = await attempt({ kind: "relink", relink }).catch((error: unknown) => error);
      expect(absent).toMatchObject({ code: "content_mismatch", status: 409 });
      expect(await service.getDocument(projectId, owner)).toEqual(original);

      // A same-name copy with different bytes is refused with a message, nothing saved.
      await writeFile(copy, Buffer.from("different bytes, same name".repeat(40)));
      const refused = await attempt({ kind: "relink", relink }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ProjectDocumentError);
      expect(refused).toMatchObject({ code: "content_mismatch", status: 409,
        metadata: { message: expect.stringContaining("Nothing changed") as unknown } });
      expect(await service.getDocument(projectId, owner)).toEqual(original);

      // The verified published copy: one revision, identity and trim unchanged.
      await writeFile(copy, copyBytes);
      const mutation = randomUUID();
      const saved = await attempt({ kind: "relink", relink }, original, mutation);
      expect(saved.revision).toBe(original.revision + 1);
      // A retried delivery is the same single step, not a second one.
      expect(await attempt({ kind: "relink", relink }, original, mutation))
        .toMatchObject({ revision: saved.revision, digest: saved.digest, duplicateDelivery: true });
      const history = await service.listDocumentRevisions(projectId, owner);
      expect(history.revisions.map((item) => item.revision)).toEqual([saved.revision, original.revision, draft.revision]);
      const relinkedRow = saved.document.activeDraft.blocks[0] as NarrationBlockV2;
      const slot = relinkedRow.primaryVisualSequence!.slots[0]!;
      expect(slot.kind === "content" && slot.payload).toEqual(placedSlot.kind === "content" && placedSlot.payload);

      // Undo needs the original relink request; a different one is not this relink's provenance.
      const wrong = { ...relink, fingerprint: { ...fingerprint, sizeBytes: sizeBytes + 1 } };
      const savedView = await service.getDocument(projectId, owner);
      await expect(attempt({ kind: "undo", originalRevision: original.revision, relink: wrong }, savedView))
        .rejects.toMatchObject({ code: "version_conflict" });
      const undone = await attempt({ kind: "undo", originalRevision: original.revision, relink }, savedView);
      expect(undone.document).toEqual(original.document);
      expect(undone.digest).toBe(original.digest);

      // An ordinary save that only bumps one row version is not a relink and cannot be undone as one.
      const afterUndo = await service.getDocument(projectId, owner);
      const bumped = structuredClone(afterUndo.document);
      (bumped.activeDraft.blocks[0] as NarrationBlockV2).version++;
      const put = await service.putDocument(projectId, owner, { expectedRevision: undone.revision,
        clientMutationId: randomUUID(), document: bumped });
      await expect(attempt({ kind: "undo", originalRevision: undone.revision, relink },
        await service.getDocument(projectId, owner)))
        .rejects.toMatchObject({ code: "version_conflict" });

      // Unrelated edits are not relinks either (the original negative case).
      const unrelated = structuredClone(bumped);
      unrelated.title = "Retitled";
      await service.putDocument(projectId, owner, { expectedRevision: put.revision,
        clientMutationId: randomUUID(), document: unrelated });
      await expect(attempt({ kind: "undo", originalRevision: put.revision, relink },
        await service.getDocument(projectId, owner)))
        .rejects.toMatchObject({ code: "version_conflict" });

      // Relink again against the current head and close the project.
      const head = await service.getDocument(projectId, owner);
      const headRow = head.document.activeDraft.blocks[0] as NarrationBlockV2;
      const again = await attempt({ kind: "relink", relink: { ...relink, target: target(headRow.version) } }, head);
      relinkedRevision = again.revision;
      await db.close();
    }
    {
      // Reopen from disk with a fresh service: still linked, same identity and trim.
      const { db, service, owner } = await open(path);
      const reopened = await service.getDocument(projectId, owner);
      expect(reopened.revision).toBe(relinkedRevision);
      const reopenedRow = reopened.document.activeDraft.blocks[0] as NarrationBlockV2;
      const slot = reopenedRow.primaryVisualSequence!.slots[0]!;
      expect(slot.kind === "content" && slot.payload).toMatchObject({
        payloadId: payload.payloadId, source: { kind: "media_reference", mediaReferenceId },
      });
      await db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);
