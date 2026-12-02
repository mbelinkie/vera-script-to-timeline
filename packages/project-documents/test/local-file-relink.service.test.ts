import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import type { LocalFileRelinkV2 } from "@vera/contracts/authoring-v2-local-relink";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { applyProjectAuthorizationMigration, ProjectAuthorizationService, type SqlPool } from "@vera/project-authorization";
import { expect, it } from "vitest";

import {
  applyProjectCommentsMigration, applyProjectDocumentsMigration, applyProjectHistoryMigration,
  applyProjectIdeasMigration, applyProjectSubtitleCopiesMigration,
} from "../src/migration.js";
import { ProjectDocumentError } from "../src/model.js";
import { ProjectDocumentService } from "../src/service.js";

/* eslint-disable @typescript-eslint/require-await -- Test-only async SQL port. */

// Synthetic fingerprint from a #381 receipt: hash and size only, never a file location.
const contentHash = `sha256:${"4".repeat(64)}`;
const sizeBytes = 48_213;
const trim = { startFrame: 288, durationFrames: 192 };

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
  slot.payload.sourceUsage = { sourceInFrame: trim.startFrame };
  slot.payload.selectedSourceRange = trim;
  return { document, row, payload: slot.payload, mediaReferenceId: slot.payload.source.mediaReferenceId };
}

async function open(path: string) {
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
  const service = new ProjectDocumentService(pool, auth);
  const owner = await auth.resolveActor({ issuer: "https://trusted.suite.test", subject: "owner" });
  return { db, auth, service, owner };
}

it("#945 relinks a moved local file as one Undo step, refuses a different file and survives reopening", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vera-945-relink-"));
  const path = join(dir, "database");
  const projectId = randomUUID();
  const { document, row, payload, mediaReferenceId } = localClipDocument(projectId);
  const relink = (candidate: { contentHash: string; sizeBytes: number }): LocalFileRelinkV2 => ({
    target: { rowId: row.id, rowVersion: row.version, payloadId: payload.payloadId },
    fingerprint: { mediaReferenceId, contentHash, sizeBytes }, candidate,
  });
  try {
    let relinkedRevision = 0;
    {
      const { db, service, owner } = await open(path);
      await service.createProject(owner, { projectId, title: "Relink", clientRequestId: randomUUID(), document });
      const original = await service.getDocument(projectId, owner);

      // Same name, different content: refused with a message, nothing saved.
      const refused = await service.relinkLocalFile(projectId, owner, {
        expectedRevision: original.revision, expectedDigest: original.digest, clientMutationId: randomUUID(),
        edit: { kind: "relink", relink: relink({ contentHash: `sha256:${"5".repeat(64)}`, sizeBytes }) },
      }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ProjectDocumentError);
      expect(refused).toMatchObject({ code: "content_mismatch", status: 409,
        metadata: { message: expect.stringContaining("Nothing changed") as unknown } });
      expect(await service.getDocument(projectId, owner)).toEqual(original);

      // The original file found again: one revision, identity and trim unchanged.
      const mutation = randomUUID();
      const input = { expectedRevision: original.revision, expectedDigest: original.digest,
        clientMutationId: mutation, edit: { kind: "relink" as const, relink: relink({ contentHash, sizeBytes }) } };
      const saved = await service.relinkLocalFile(projectId, owner, input);
      expect(saved.revision).toBe(original.revision + 1);
      relinkedRevision = saved.revision;
      // A retried delivery is the same single step, not a second one.
      expect(await service.relinkLocalFile(projectId, owner, input))
        .toMatchObject({ revision: saved.revision, digest: saved.digest, duplicateDelivery: true });
      const history = await service.listDocumentRevisions(projectId, owner);
      expect(history.revisions.map((item) => item.revision)).toEqual([saved.revision, original.revision]);

      const relinkedRow = saved.document.activeDraft.blocks[0] as NarrationBlockV2;
      const slot = relinkedRow.primaryVisualSequence!.slots[0]!;
      expect(slot.kind === "content" && slot.payload).toEqual(payload);

      // Undo is one step back to the saved original.
      const undone = await service.relinkLocalFile(projectId, owner, {
        expectedRevision: saved.revision, expectedDigest: saved.digest, clientMutationId: randomUUID(),
        edit: { kind: "undo", originalRevision: original.revision },
      });
      expect(undone.document).toEqual(original.document);
      expect(undone.digest).toBe(original.digest);

      // Undo cannot be used to revert an edit that was not a relink.
      const unrelated = structuredClone(undone.document);
      unrelated.title = "Retitled";
      const put = await service.putDocument(projectId, owner, { expectedRevision: undone.revision,
        clientMutationId: randomUUID(), document: unrelated });
      await expect(service.relinkLocalFile(projectId, owner, {
        expectedRevision: put.revision, expectedDigest: put.digest, clientMutationId: randomUUID(),
        edit: { kind: "undo", originalRevision: undone.revision },
      })).rejects.toMatchObject({ code: "version_conflict" });

      // Relink again and close the project.
      const head = await service.getDocument(projectId, owner);
      const again = await service.relinkLocalFile(projectId, owner, {
        expectedRevision: head.revision, expectedDigest: head.digest, clientMutationId: randomUUID(),
        edit: { kind: "relink", relink: relink({ contentHash, sizeBytes }) },
      });
      relinkedRevision = again.revision;
      await db.close();
    }
    {
      // Reopen from disk with a fresh service: still linked, same identity and trim.
      const { db, service, owner } = await open(path);
      const reopened = await service.getDocument(projectId, owner);
      expect(reopened.revision).toBe(relinkedRevision);
      const reopenedRow = reopened.document.activeDraft.blocks[0] as NarrationBlockV2;
      expect(reopenedRow.version).toBe(row.version + 1);
      const slot = reopenedRow.primaryVisualSequence!.slots[0]!;
      expect(slot.kind === "content" && slot.payload).toEqual(payload);
      await db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
