import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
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

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const python = process.env.VERA_PROOF_PYTHON ?? join(repository, ".venv", "bin", "python");

// Synthetic bytes: a tiny PNG-signed blob. No real media.
const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("synthetic-945-host-copy".repeat(30))]);
const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

// Drives the real #381 worker (import, then relink) with a fake decoder and synthetic files.
const WORKER = `
import hashlib, os, sys
from pathlib import Path
from vera_timeline_agent.local_media_import import import_local_media, relink_local_file
from vera_timeline_agent.local_media_import_model import DecodedMediaFacts, LocalImportApproval

class Decoder:
    def decode(self, fd, kind):
        content = os.pread(fd, 65536, 0)
        return DecodedMediaFacts(kind=kind, probe_hash="sha256:" + hashlib.sha256(content + b"probe").hexdigest(),
                                 width=64, height=64, decoded_frame_count=None)

mode, root, project_id, import_id, asset_id, ref_id = sys.argv[1:7]
root = Path(root)
data = (root / "payload.bin").read_bytes()
where = root / "src" if mode == "import" else root / "moved"
segments = ("good", "still.png") if mode == "import" else ("elsewhere", "renamed.png")
approval = LocalImportApproval(
    project_id=project_id, import_id=import_id, asset_id=asset_id, media_reference_id=ref_id,
    source_root_id="trusted_operator", source_root=where, project_root=root / "project",
    source_segments=segments, expected_content_hash="sha256:" + hashlib.sha256(data).hexdigest(),
    expected_size_bytes=len(data), max_size_bytes=100000, minimum_free_bytes=0, kind="image")
run = import_local_media if mode == "import" else relink_local_file
print(run(approval, state_root=root / "state", authorize=lambda _: True, decoder=Decoder(),
          clone=lambda _s, _d: False).status)
`;

async function workerFixture() {
  const dir = await mkdtemp(join(tmpdir(), "vera-945-host-"));
  const ids = { projectId: randomUUID(), importId: randomUUID(), assetId: randomUUID(), mediaReferenceId: randomUUID() };
  await mkdir(join(dir, "src", "good"), { recursive: true });
  await mkdir(join(dir, "moved", "elsewhere"), { recursive: true });
  await mkdir(join(dir, "project"));
  await mkdir(join(dir, "state"), { mode: 0o700 });
  await writeFile(join(dir, "payload.bin"), bytes);
  await writeFile(join(dir, "src", "good", "still.png"), bytes);
  await writeFile(join(dir, "worker.py"), WORKER);
  const run = (mode: "import" | "relink") => execFileSync(python, [join(dir, "worker.py"), mode, dir, ids.projectId,
    ids.importId, ids.assetId, ids.mediaReferenceId], { env: { ...process.env, PYTHONPATH: join(repository, "python") },
    encoding: "utf8", timeout: 60_000 }).trim();
  const copy = join(dir, "project", "Media", "Local Images", ids.assetId, "still.png");
  const roots = { projectRoot: join(dir, "project"), stateRoot: join(dir, "state") };
  return { dir, ids, run, copy, roots };
}

async function openService(path: string, localCopies: ReturnType<typeof createLocalCopyVerifier>) {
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
  const service = createQaDocumentService(pool, auth, { localCopies });
  const owner = await auth.resolveActor({ issuer: "https://trusted.suite.test", subject: "owner" });
  return { db, service, owner };
}

it("#945 a worker-written receipt: published copy measures, a restored copy relinks and reopens, an unjournaled same-byte replacement is refused", async () => {
  const w = await workerFixture();
  try {
    const { projectId, mediaReferenceId } = w.ids;
    const verifier = createLocalCopyVerifier(w.roots);
    expect(await verifier.measure(projectId, mediaReferenceId)).toBeNull(); // nothing imported yet
    expect(w.run("import")).toBe("completed");
    const expected = { contentHash: hash, sizeBytes: bytes.length };
    // Expected hash and size come from the worker's receipt; the published copy is the worker's own.
    expect(await verifier.measure(projectId, mediaReferenceId)).toEqual({ expected, measured: expected });
    expect(await verifier.measure(projectId, randomUUID())).toBeNull(); // unknown media reference
    expect(await verifier.measure(randomUUID(), mediaReferenceId)).toBeNull(); // other project

    // The project copy goes missing (kept aside, never deleted).
    await mkdir(join(w.dir, "aside"));
    await rename(w.copy, join(w.dir, "aside", "copy"));
    expect(await verifier.measure(projectId, mediaReferenceId)).toBeNull();

    // The document binds the import, then relinks against the host-backed service.
    const { db, service, owner } = await openService(join(w.dir, "db"), verifier);
    const golden = JSON.parse(readFileSync(join(repository, "tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json"),
      "utf8")) as { document: ScriptDocumentV2 };
    const document = { ...golden.document, id: randomUUID(), projectId };
    const row = document.activeDraft.blocks[0] as NarrationBlockV2;
    const slot = row.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a visual slot");
    slot.payload.pictureKind = "unresolved_visual";
    slot.payload.sourceUsage = null;
    delete slot.payload.selectedSourceRange;
    slot.payload.source = { kind: "unresolved_visual", description: "Waiting for the imported file" };
    const payloadId = slot.payload.payloadId;
    await service.createProject(owner, { projectId, title: "Host", clientRequestId: randomUUID(), document });
    const draft = await service.getDocument(projectId, owner);
    await service.placeLocalImport(projectId, owner, { expectedRevision: draft.revision, expectedDigest: draft.digest,
      clientMutationId: randomUUID(), placement: { target: { rowId: row.id, rowVersion: row.version, payloadId },
        receipt: { mediaReferenceId, kind: "image" } } });
    const placed = await service.getDocument(projectId, owner);
    const request = { target: { rowId: row.id, rowVersion: (placed.document.activeDraft.blocks[0] as NarrationBlockV2).version,
      payloadId }, mediaReferenceId };
    const relink = (base: typeof placed) => service.relinkLocalFile(projectId, owner, { expectedRevision: base.revision,
      expectedDigest: base.digest, clientMutationId: randomUUID(), edit: { kind: "relink", relink: request } });

    // Not restored yet: refused, nothing saved.
    await expect(relink(placed)).rejects.toMatchObject({ code: "content_mismatch" });

    // The worker restores the copy from the moved original; the same service now accepts it.
    await writeFile(join(w.dir, "moved", "elsewhere", "renamed.png"), bytes);
    expect(w.run("relink")).toBe("relinked");
    expect(await readdir(join(w.dir, "project", "Media", "Local Images", w.ids.assetId))).toEqual(["still.png"]);
    expect(await verifier.measure(projectId, mediaReferenceId)).toEqual({ expected, measured: expected });
    const saved = await relink(placed);
    expect(saved.revision).toBe(placed.revision + 1);
    await db.close();

    // Reopen from disk with a fresh service: still linked, still verifiable.
    const reopened = await openService(join(w.dir, "db"), createLocalCopyVerifier(w.roots));
    const head = await reopened.service.getDocument(projectId, reopened.owner);
    expect(head.revision).toBe(saved.revision);
    const reopenedSlot = (head.document.activeDraft.blocks[0] as NarrationBlockV2).primaryVisualSequence!.slots[0]!;
    expect(reopenedSlot.kind === "content" && reopenedSlot.payload).toMatchObject({
      payloadId, source: { kind: "media_reference", mediaReferenceId } });
    expect(await createLocalCopyVerifier(w.roots).measure(projectId, mediaReferenceId)).toEqual({ expected, measured: expected });

    // A same-bytes replacement the worker never journaled is not the copy: refused, nothing saved.
    await rename(w.copy, join(w.dir, "aside", "relinked-copy"));
    await writeFile(w.copy, bytes);
    expect(await verifier.measure(projectId, mediaReferenceId)).toBeNull();
    await expect(reopened.service.relinkLocalFile(projectId, reopened.owner, { expectedRevision: head.revision,
      expectedDigest: head.digest, clientMutationId: randomUUID(),
      edit: { kind: "relink", relink: { ...request, target: { ...request.target,
        rowVersion: (head.document.activeDraft.blocks[0] as NarrationBlockV2).version } } } }))
      .rejects.toMatchObject({ code: "content_mismatch" });
    expect(await reopened.service.getDocument(projectId, reopened.owner)).toEqual(head);
    await reopened.db.close();
  } finally {
    await rm(w.dir, { recursive: true, force: true });
  }
}, 180_000);

it("#945 the locator must still name the file that was hashed", async () => {
  const w = await workerFixture();
  try {
    w.run("import");
    const { projectId, mediaReferenceId } = w.ids;
    // While the large copy is being read, it is renamed aside and a different file takes its path.
    const raced = createLocalCopyVerifier(w.roots, { afterHash: async () => {
      // Renaming the folder leaves the hashed file's own metadata untouched.
      const folder = dirname(w.copy);
      await rename(folder, `${folder}.old`);
      await mkdir(folder);
      await writeFile(w.copy, Buffer.from("replacement put in place during hashing"));
    } });
    expect(await raced.measure(projectId, mediaReferenceId)).toBeNull();
    // A link planted at the locator is never followed.
    await rm(w.copy);
    await symlink(join(w.dir, "payload.bin"), w.copy);
    expect(await createLocalCopyVerifier(w.roots).measure(projectId, mediaReferenceId)).toBeNull();
  } finally {
    await rm(w.dir, { recursive: true, force: true });
  }
}, 120_000);
