import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";
import type { NarrationBlockV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ProjectDocumentService, type LocalFileRelinkSave, type LocalFileRelinkVerifier } from "../src/service.js";
import { harness } from "./helpers.js";

const expectedContent = { contentHash: `sha256:${"4".repeat(64)}`, sizeBytes: 48_213 };

/** The Python worker's side is covered by the host test; here its verdict is set per relink ID. */
class Proofs implements LocalFileRelinkVerifier {
  readonly measured = new Map<string, typeof expectedContent>();
  readonly calls: string[] = [];
  confirm(_projectId: string, _mediaReferenceId: string, relinkId: string) {
    this.calls.push(relinkId);
    const measured = this.measured.get(relinkId);
    return Promise.resolve(measured ? { expected: expectedContent, measured } : null);
  }
}

describe("#945 relink a local file in the saved document", () => {
  let h: Awaited<ReturnType<typeof harness>>;
  let service: ProjectDocumentService;
  let proofs: Proofs;
  let projectId: string;
  let relink: Extract<LocalFileRelinkSave["edit"], { kind: "relink" }>["relink"];

  beforeEach(async () => {
    h = await harness();
    proofs = new Proofs();
    service = new ProjectDocumentService(h.pool, h.auth, undefined, undefined, undefined, proofs);
    projectId = randomUUID();
    const golden = JSON.parse(readFileSync(new URL(
      "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
    ), "utf8")) as { document: ScriptDocumentV2 };
    const document = { ...golden.document, id: randomUUID(), projectId };
    const row = document.activeDraft.blocks[0] as NarrationBlockV2;
    const slot = row.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual" || slot.payload.source.kind !== "media_reference") {
      throw new Error("Expected a local clip");
    }
    relink = { target: { rowId: row.id, rowVersion: row.version, payloadId: slot.payload.payloadId },
      mediaReferenceId: slot.payload.source.mediaReferenceId };
    await service.createProject(h.owner, { projectId, title: "Relink", clientRequestId: randomUUID(), document });
  });
  afterEach(async () => { await h.db.close(); });

  const head = () => service.getDocument(projectId, h.owner);
  const save = async (edit: LocalFileRelinkSave["edit"], mutation = randomUUID(), basis?: { revision: number; digest: string }) => {
    const base = basis ?? await head();
    return await service.relinkLocalFile(projectId, h.owner,
      { expectedRevision: base.revision, expectedDigest: base.digest, clientMutationId: mutation, edit });
  };
  const picked = (measured = expectedContent) => {
    const id = randomUUID();
    proofs.measured.set(id, measured);
    return id;
  };

  it("saves nothing unless this very pick restored the original", async () => {
    const before = await head();
    picked(); // another pick succeeded: no evidence for this one
    await expect(save({ kind: "relink", relink })).rejects.toMatchObject({ code: "content_mismatch", status: 409,
      metadata: { message: expect.stringContaining("Nothing changed") as string } });
    const wrong = picked({ ...expectedContent, contentHash: `sha256:${"5".repeat(64)}` });
    await expect(save({ kind: "relink", relink }, wrong)).rejects.toMatchObject({ code: "content_mismatch", status: 409,
      metadata: { message: expect.stringContaining("isn't the original") as string } });
    const other = { ...relink, mediaReferenceId: randomUUID() };
    await expect(save({ kind: "relink", relink: other }, picked())).rejects.toMatchObject({ code: "version_conflict",
      metadata: { reason: "not_a_local_file" } });
    await expect(h.service.relinkLocalFile(projectId, h.owner, { expectedRevision: before.revision,
      expectedDigest: before.digest, clientMutationId: picked(), edit: { kind: "relink", relink } }))
      .rejects.toMatchObject({ code: "service_unavailable" });
    expect(await head()).toEqual(before);
  });

  it("does not read any file for someone who cannot edit", async () => {
    const base = await head();
    await expect(service.relinkLocalFile(projectId, h.viewer, { expectedRevision: base.revision,
      expectedDigest: base.digest, clientMutationId: picked(), edit: { kind: "relink", relink } })).rejects.toThrow();
    expect(proofs.calls).toEqual([]);
  });

  it("is one revision and one Undo, and a repeated delivery is the same step", async () => {
    const before = await head();
    const mutation = picked();
    const saved = await save({ kind: "relink", relink }, mutation);
    expect(saved.revision).toBe(before.revision + 1);
    expect(await save({ kind: "relink", relink }, mutation, before))
      .toMatchObject({ revision: saved.revision, duplicateDelivery: true });
    await expect(save({ kind: "relink", relink: { ...relink, mediaReferenceId: randomUUID() } }, mutation, before))
      .rejects.toMatchObject({ code: "idempotency_conflict" });
    const undone = await save({ kind: "undo", originalRevision: before.revision, relink });
    expect(undone.document).toEqual(before.document);
  });

  it("#1016 saves, reopens and undoes a trimmed Stash clip", async () => {
    const golden = JSON.parse(readFileSync(new URL(
      "../../../tests/data/authoring_v2/issue_173/compiler/visual-only-image-still-25fps-default.input.golden.json", import.meta.url,
    ), "utf8")) as { document: ScriptDocumentV2 };
    projectId = randomUUID(); // head() and save() now use this project
    const draft = { ...golden.document, id: randomUUID(), projectId };
    const row = draft.activeDraft.blocks[0] as VisualOnlyBlockV2;
    const trim = { startFrame: 288, durationFrames: 192 };
    row.payload.pictureKind = "clip";
    row.visualOnlyTiming = { kind: "visual_only", selectedSourceRange: trim };
    const stashed = applyRowEditV2(draft, draft.rowEditRevision ?? 0,
      { kind: "stash_rows", rowIds: [row.id], bundleId: randomUUID() });
    if (!stashed.ok) throw new Error(JSON.stringify(stashed.diagnostics));
    await service.createProject(h.owner,
      { projectId, title: "Stash relink", clientRequestId: randomUUID(), document: stashed.document });
    const before = await head();
    const clip = (document: ScriptDocumentV2) => document.stash![0]!.rows[0] as VisualOnlyBlockV2;
    const original = clip(before.document);
    if (original.payload.source.kind !== "media_reference") throw new Error("Expected a local clip");
    expect(original.visualOnlyTiming.selectedSourceRange).toEqual(trim);
    const stashRelink = { target: { rowId: original.id, rowVersion: original.version, payloadId: original.payload.payloadId },
      mediaReferenceId: original.payload.source.mediaReferenceId };

    const saved = await save({ kind: "relink", relink: stashRelink }, picked());
    expect(saved.revision).toBe(before.revision + 1);
    expect(clip(saved.document)).toEqual({ ...original, version: original.version + 1 });
    // Reopen: a fresh service reads the saved revision back, and can still undo it.
    service = new ProjectDocumentService(h.pool, h.auth, undefined, undefined, undefined, proofs);
    expect((await head()).document).toEqual(saved.document);
    await save({ kind: "undo", originalRevision: before.revision, relink: stashRelink });
    expect((await head()).document).toEqual(before.document);
  });

  it("undoes successive relinks in order", async () => {
    const start = await head();
    await save({ kind: "relink", relink }, picked());
    const afterA = await head();
    const second = { ...relink, target: { ...relink.target, rowVersion: relink.target.rowVersion + 1 } };
    await save({ kind: "relink", relink: second }, picked());
    await expect(save({ kind: "undo", originalRevision: start.revision, relink })).rejects.toMatchObject({ code: "version_conflict" });
    await save({ kind: "undo", originalRevision: afterA.revision, relink: second });
    expect((await save({ kind: "undo", originalRevision: start.revision, relink })).document).toEqual(start.document);
  });

  it("refuses a stale basis, and refuses to undo an edit that was not this relink", async () => {
    const before = await head();
    await expect(save({ kind: "relink", relink }, picked(), { ...before, digest: `sha256:${"9".repeat(64)}` }))
      .rejects.toMatchObject({ code: "version_conflict" });
    // Byte-for-byte what a relink would save, but written by an ordinary save.
    const bumped = structuredClone(before.document);
    (bumped.activeDraft.blocks[0] as NarrationBlockV2).version++;
    await service.putDocument(projectId, h.owner,
      { expectedRevision: before.revision, clientMutationId: randomUUID(), document: bumped });
    await expect(save({ kind: "undo", originalRevision: before.revision, relink }))
      .rejects.toMatchObject({ code: "version_conflict" });
  });
});
