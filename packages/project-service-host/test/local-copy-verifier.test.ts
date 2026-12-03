import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import type { LocalFileRelinkV2 } from "@vera/contracts/authoring-v2-local-relink";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { applyProjectAuthorizationMigration, ProjectAuthorizationService, type SqlPool } from "@vera/project-authorization";
import {
  applyProjectCommentsMigration, applyProjectDocumentsMigration, applyProjectHistoryMigration,
  applyProjectIdeasMigration, applyProjectSubtitleCopiesMigration,
} from "@vera/project-documents";
import { expect, it } from "vitest";

import { createLocalCopyVerifier } from "../src/local-copy-verifier.js";
import { createQaDocumentService } from "../src/serve.js";

/* eslint-disable @typescript-eslint/require-await -- Test-only async SQL port. */

const bytes = Buffer.from("synthetic-945-host-copy".repeat(30));
const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

it("#945 the production construction path measures the published copy: correct accepted, wrong refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vera-945-host-"));
  try {
    const projectId = randomUUID();
    const assetId = randomUUID();
    const mediaReferenceId = randomUUID();
    const projectRoot = join(dir, "project");
    const stateRoot = join(dir, "state");
    await mkdir(join(stateRoot, "receipts"), { recursive: true });
    const locator = `Media/Local Clips/${assetId}/clip.mov`;
    await mkdir(join(projectRoot, "Media", "Local Clips", assetId), { recursive: true });
    await writeFile(join(stateRoot, "receipts", `${randomUUID()}.json`),
      JSON.stringify({ result: { projectId, mediaReferenceId, projectRelativeLocator: locator } }));
    const copy = join(projectRoot, ...locator.split("/"));

    const verifier = createLocalCopyVerifier({ projectRoot, stateRoot });
    expect(await verifier.measure(projectId, mediaReferenceId)).toBeNull(); // not published yet
    await writeFile(copy, bytes);
    expect(await verifier.measure(projectId, mediaReferenceId)).toEqual({ contentHash: hash, sizeBytes: bytes.length });
    expect(await verifier.measure(projectId, randomUUID())).toBeNull(); // unknown media reference

    // Build the service exactly as the host does and relink through it.
    const db = new PGlite(join(dir, "db"));
    await db.waitReady;
    await applyProjectAuthorizationMigration(db);
    await applyProjectDocumentsMigration(db);
    await applyProjectCommentsMigration(db);
    await applyProjectHistoryMigration(db);
    await applyProjectIdeasMigration(db);
    await applyProjectSubtitleCopiesMigration(db);
    const pool: SqlPool = { connect: async () => db };
    const auth = new ProjectAuthorizationService(pool);
    const service = createQaDocumentService(pool, auth, { localCopies: verifier });
    const owner = await auth.resolveActor({ issuer: "https://trusted.suite.test", subject: "owner" });
    const golden = JSON.parse(readFileSync(new URL(
      "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
    ), "utf8")) as { document: ScriptDocumentV2 };
    const document = { ...golden.document, id: randomUUID(), projectId };
    const row = document.activeDraft.blocks[0] as NarrationBlockV2;
    const slot = row.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a visual slot");
    slot.payload.source = { kind: "media_reference", mediaReferenceId };
    const payloadId = slot.payload.payloadId;
    await service.createProject(owner, { projectId, title: "Host", clientRequestId: randomUUID(), document });
    const head = await service.getDocument(projectId, owner);
    const input = (contentHash: string, sizeBytes: number) => {
      const relink: Omit<LocalFileRelinkV2, "candidate"> = {
        target: { rowId: row.id, rowVersion: row.version, payloadId },
        fingerprint: { mediaReferenceId, contentHash, sizeBytes },
      };
      return { expectedRevision: head.revision, expectedDigest: head.digest, clientMutationId: randomUUID(),
        edit: { kind: "relink" as const, relink } };
    };

    // A receipt fingerprint for different bytes is refused even though the copy exists.
    await expect(service.relinkLocalFile(projectId, owner, input(`sha256:${"7".repeat(64)}`, bytes.length)))
      .rejects.toMatchObject({ code: "content_mismatch" });
    expect(await service.getDocument(projectId, owner)).toEqual(head);
    // The correct published copy is accepted.
    const saved = await service.relinkLocalFile(projectId, owner, input(hash, bytes.length));
    expect(saved.revision).toBe(head.revision + 1);
    await db.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);
