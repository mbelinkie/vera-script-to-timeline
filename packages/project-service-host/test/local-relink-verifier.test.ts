import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";
import type { NarrationBlockV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import { applyProjectAuthorizationMigration, ProjectAuthorizationService, type SqlPool } from "@vera/project-authorization";
import {
  applyProjectCommentsMigration, applyProjectDocumentsMigration, applyProjectHistoryMigration,
  applyProjectIdeasMigration, applyProjectSubtitleCopiesMigration, applyProjectDictionaryMigration, ProjectDocumentService, type LocalFileRelinkSave,
} from "@vera/project-documents";
import { expect, it } from "vitest";

import { createLocalRelinkVerifier } from "../src/local-relink-verifier.js";

/* eslint-disable @typescript-eslint/require-await -- Test-only async SQL port. */

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const python = process.env.VERA_PROOF_PYTHON ?? join(repository, ".venv", "bin", "python");

// Synthetic bytes: a tiny PNG-signed blob. No real media.
const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("synthetic-945-host-copy".repeat(30))]);
const content = { contentHash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, sizeBytes: bytes.length };

// Drives the real #381 worker (import, then relink) with a fake decoder and synthetic files.
const WORKER = `
import hashlib, os, sys
from pathlib import Path
from vera_timeline_agent.local_media_import import import_local_media, relink_local_file
from vera_timeline_agent.local_media_import_model import DecodedMediaFacts, ImportModelError, LocalImportApproval, LocalRelinkApproval

class Decoder:
    def decode(self, fd, kind):
        content = os.pread(fd, 65536, 0)
        return DecodedMediaFacts(kind=kind, probe_hash="sha256:" + hashlib.sha256(content + b"probe").hexdigest(),
                                 width=64, height=64, decoded_frame_count=None)

root, project_id, import_id, asset_id, ref_id, picked, relink_id = sys.argv[1:8]
root = Path(root)
data = (root / "payload.bin").read_bytes()
approval = (LocalRelinkApproval if relink_id else LocalImportApproval)(
    project_id=project_id, import_id=import_id, asset_id=asset_id, media_reference_id=ref_id,
    source_root_id="trusted_operator", source_root=root / "picked", project_root=root / "project",
    source_segments=(picked,), expected_content_hash="sha256:" + hashlib.sha256(data).hexdigest(),
    expected_size_bytes=len(data), max_size_bytes=100000, minimum_free_bytes=0, kind="image")
common = dict(state_root=root / "state", authorize=lambda _: True, decoder=Decoder(), clone=lambda _s, _d: False)
try:
    run = (relink_local_file(approval, relink_id=relink_id, **common) if relink_id
           else import_local_media(approval, **common))
    print(run.status)
except ImportModelError as error:
    print(error.code)
`;

async function workerFixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "vera-945-host-"))); // macOS: /var is a link
  const ids = { projectId: randomUUID(), importId: randomUUID(), assetId: randomUUID(), mediaReferenceId: randomUUID() };
  for (const folder of ["picked", "project", "aside"]) await mkdir(join(dir, folder));
  await mkdir(join(dir, "state"), { mode: 0o700 });
  await writeFile(join(dir, "payload.bin"), bytes);
  await writeFile(join(dir, "worker.py"), WORKER);
  await writeFile(join(dir, "picked", "still.png"), bytes);
  /** Import (no relink ID) or relink the file of this name in the picked folder. */
  const run = (picked: string, relinkId = "", { importId, assetId }: { importId: string; assetId: string } = ids) => execFileSync(python, [join(dir, "worker.py"),
    dir, ids.projectId, importId, assetId, ids.mediaReferenceId, picked, relinkId],
  { env: { ...process.env, PYTHONPATH: join(repository, "python") }, encoding: "utf8", timeout: 60_000 }).trim();
  const copy = join(dir, "project", "Media", "Local Images", ids.assetId, "still.png");
  const roots = { projectRoot: join(dir, "project"), stateRoot: join(dir, "state") };
  let losses = 0;
  /** The project copy goes missing: kept aside, never deleted. */
  const lose = () => rename(copy, join(dir, "aside", String(losses++)));
  return { dir, ids, run, copy, roots, lose, close: () => rm(dir, { recursive: true, force: true }) };
}
type Fixture = Awaited<ReturnType<typeof workerFixture>>;

async function openProject(w: Fixture) {
  const db = new PGlite(join(w.dir, "db"));
  await db.waitReady;
  await applyProjectAuthorizationMigration(db);
  await applyProjectDocumentsMigration(db);
  await applyProjectCommentsMigration(db);
  await applyProjectHistoryMigration(db);
  await applyProjectIdeasMigration(db);
  await applyProjectSubtitleCopiesMigration(db);
  await applyProjectDictionaryMigration(db);
  const pool: SqlPool = { connect: async () => db };
  const auth = new ProjectAuthorizationService(pool);
  const service = new ProjectDocumentService(pool, auth, undefined, undefined, undefined, createLocalRelinkVerifier(w.roots));
  const owner = await auth.resolveActor({ issuer: "https://trusted.suite.test", subject: "owner" });
  const { projectId } = w.ids;
  const head = () => service.getDocument(projectId, owner);
  const save = async (edit: LocalFileRelinkSave["edit"], clientMutationId: string = randomUUID()) => {
    const base = await head();
    return service.relinkLocalFile(projectId, owner,
      { expectedRevision: base.revision, expectedDigest: base.digest, clientMutationId, edit });
  };
  return { db, service, owner, head, save };
}

/** The saved picture under test, in the script or in Stash, with its trim. */
function localPicture(where: "script" | "stash", w: Fixture) {
  const name = where === "script" ? "flat" : "visual-only-image-still-25fps-default";
  let document = { ...(JSON.parse(readFileSync(join(repository,
    `tests/data/authoring_v2/issue_173/compiler/${name}.input.golden.json`), "utf8")) as { document: ScriptDocumentV2 }).document,
  id: randomUUID(), projectId: w.ids.projectId };
  const source = { kind: "media_reference" as const, mediaReferenceId: w.ids.mediaReferenceId };
  const trim = { startFrame: 288, durationFrames: 192 };
  const row = document.activeDraft.blocks[0] as NarrationBlockV2 | VisualOnlyBlockV2;
  let payloadId: string;
  if (row.type === "narration") {
    const slot = row.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a picture");
    Object.assign(slot.payload, { source, sourceUsage: { sourceInFrame: trim.startFrame }, selectedSourceRange: trim });
    ({ payloadId } = slot.payload);
  } else {
    Object.assign(row.payload, { source, pictureKind: "clip" });
    row.visualOnlyTiming = { kind: "visual_only", selectedSourceRange: trim };
    ({ payloadId } = row.payload);
    const stashed = applyRowEditV2(document, document.rowEditRevision ?? 0,
      { kind: "stash_rows", rowIds: [row.id], bundleId: randomUUID() });
    if (!stashed.ok) throw new Error(JSON.stringify(stashed.diagnostics));
    document = stashed.document as typeof document;
  }
  const saved = (from: ScriptDocumentV2) => (where === "script" ? from.activeDraft.blocks : from.stash![0]!.rows)
    .find((item) => item.id === row.id) as NarrationBlockV2 | VisualOnlyBlockV2;
  return { document, saved, relink: { target: { rowId: row.id, rowVersion: saved(document).version, payloadId },
    mediaReferenceId: w.ids.mediaReferenceId } };
}

it.each(["script", "stash"] as const)("#945 the picked original restores a %s clip as one Undo and survives reopening", async (where) => {
  const w = await workerFixture();
  try {
    expect(w.run("still.png")).toBe("completed");
    await w.lose();
    const { document, saved, relink } = localPicture(where, w);
    let p = await openProject(w);
    await p.service.createProject(p.owner, { projectId: w.ids.projectId, title: "Host", clientRequestId: randomUUID(), document });
    const before = await p.head();

    // Same name as the original, different content: refused, nothing saved or restored.
    await rename(join(w.dir, "picked", "still.png"), join(w.dir, "picked", "renamed.png"));
    await writeFile(join(w.dir, "picked", "still.png"), Buffer.concat([bytes, Buffer.from("!")]));
    const wrong = randomUUID();
    expect(w.run("still.png", wrong)).toBe("content_mismatch");
    await expect(p.save({ kind: "relink", relink }, wrong)).rejects.toMatchObject({ code: "content_mismatch" });
    expect(await p.head()).toEqual(before);

    // The original under a new name: restored, identity and trim unchanged.
    const right = randomUUID();
    expect(w.run("renamed.png", right)).toBe("relinked");
    expect(await readdir(dirname(w.copy))).toEqual(["still.png"]);
    const done = await p.save({ kind: "relink", relink }, right);
    expect(done.revision).toBe(before.revision + 1);
    expect({ ...saved(done.document), version: relink.target.rowVersion }).toEqual(saved(before.document));

    // A valid copy is present now, but a wrong pick is still refused.
    const late = randomUUID();
    expect(w.run("still.png", late)).toBe("content_mismatch");
    const next = { ...relink, target: { ...relink.target, rowVersion: relink.target.rowVersion + 1 } };
    await expect(p.save({ kind: "relink", relink: next }, late)).rejects.toMatchObject({ code: "content_mismatch" });
    await p.db.close();

    // Reopen from disk with fresh services: still linked, and still one Undo.
    p = await openProject(w);
    expect((await p.head()).document).toEqual(done.document);
    expect(await createLocalRelinkVerifier(w.roots).confirm(w.ids.projectId, w.ids.mediaReferenceId, right))
      .toEqual({ expected: content, measured: content });
    expect(w.run("renamed.png", randomUUID())).toBe("relinked"); // the worker also still trusts it
    const undone = await p.save({ kind: "undo", originalRevision: before.revision, relink });
    expect(undone.document).toEqual(before.document);
    expect(await readdir(dirname(w.copy))).toEqual(["still.png"]); // Undo deletes no media
    await p.db.close();
  } finally { await w.close(); }
}, 180_000);

it("#945 confirms only the file the worker published for this request, resolved without links", async () => {
  const w = await workerFixture();
  try {
    const { projectId, mediaReferenceId } = w.ids;
    const id = randomUUID();
    const confirm = (project = projectId, reference = mediaReferenceId, relinkId: string = id) =>
      createLocalRelinkVerifier(w.roots).confirm(project, reference, relinkId);
    expect(await confirm()).toBeNull(); // nothing imported
    w.run("still.png");
    expect(await confirm()).toBeNull(); // imported, never relinked
    await w.lose();
    w.run("still.png", id);
    // A FIFO beside the receipts must not hang the host.
    execFileSync("mkfifo", [join(w.dir, "state", "receipts", `00000000${randomUUID().slice(8)}.json`)]);
    expect(await confirm()).toEqual({ expected: content, measured: content });
    expect(await confirm(randomUUID())).toBeNull();
    expect(await confirm(projectId, randomUUID())).toBeNull();
    expect(await confirm(projectId, mediaReferenceId, randomUUID())).toBeNull();

    // The same bytes from anyone else, then a link to them.
    await w.lose();
    await writeFile(w.copy, bytes, { mode: 0o600 });
    expect(await confirm()).toBeNull();
    await w.lose();
    await symlink(join(w.dir, "aside", "1"), w.copy); // the worker's own copy, through a link
    expect(await confirm()).toBeNull();
    // The worker's own copy, but its folder is reached through a link.
    await w.lose();
    await rename(join(w.dir, "aside", "1"), w.copy);
    expect(await confirm()).not.toBeNull();
    const folder = dirname(w.copy);
    await rename(folder, join(w.dir, "aside", "folder"));
    await symlink(join(w.dir, "aside", "folder"), folder);
    expect(await confirm()).toBeNull();
  } finally { await w.close(); }
}, 120_000);

it("#1016 confirms the import this pick restored when two imports share a media reference", async () => {
  const w = await workerFixture();
  try {
    const { projectId, mediaReferenceId } = w.ids;
    // Receipts are read in name order: the missing copy's import sorts first.
    const first = { importId: `00000000${randomUUID().slice(8)}`, assetId: randomUUID() };
    const second = { importId: `ffffffff${randomUUID().slice(8)}`, assetId: randomUUID() };
    const copyOf = (ids: typeof first) => join(w.dir, "project", "Media", "Local Images", ids.assetId, "still.png");
    const lose = (ids: typeof first) => rename(copyOf(ids), join(w.dir, "aside", randomUUID()));
    const confirm = (relinkId: string) => createLocalRelinkVerifier(w.roots).confirm(projectId, mediaReferenceId, relinkId);
    for (const ids of [first, second]) {
      expect(w.run("still.png", "", ids)).toBe("completed");
      await lose(ids);
    }
    const id = randomUUID();
    expect(w.run("still.png", id, second)).toBe("relinked");
    expect(await confirm(id)).toEqual({ expected: content, measured: content });
    expect(await confirm(randomUUID())).toBeNull();
    // The other import's copy is no evidence once the restored one is gone.
    const other = randomUUID();
    expect(w.run("still.png", other, first)).toBe("relinked");
    await lose(second);
    expect(await confirm(id)).toBeNull();
    expect(await confirm(other)).toEqual({ expected: content, measured: content });
  } finally { await w.close(); }
}, 120_000);

it("#1016 refuses a media reference whose imports hold different content", async () => {
  const w = await workerFixture();
  try {
    const { projectId, mediaReferenceId } = w.ids;
    const first = { importId: `00000000${randomUUID().slice(8)}`, assetId: randomUUID() };
    const second = { importId: `ffffffff${randomUUID().slice(8)}`, assetId: randomUUID() };
    expect(w.run("still.png", "", first)).toBe("completed");
    const different = Buffer.concat([bytes, Buffer.from("another synthetic picture")]);
    await writeFile(join(w.dir, "payload.bin"), different); // what the operator grant expects
    await writeFile(join(w.dir, "picked", "other.png"), different);
    expect(w.run("other.png", "", second)).toBe("completed");
    await rename(join(w.dir, "project", "Media", "Local Images", second.assetId, "other.png"), join(w.dir, "aside", "other"));
    const id = randomUUID();
    expect(w.run("other.png", id, second)).toBe("relinked");
    // The clip names only the shared reference, so nothing says which picture it used.
    expect(await createLocalRelinkVerifier(w.roots).confirm(projectId, mediaReferenceId, id)).toBeNull();
  } finally { await w.close(); }
}, 120_000);
