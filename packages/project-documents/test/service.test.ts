import { randomUUID } from "node:crypto";
import { applyRowEditV2, serializeAuthoringDocumentV2, transitionUseSnapshotsV2, findYouTubePresentationOwnerV2, youtubeNarrationCoverageV2, type TrustedYouTubePresentationV2, type YouTubePresentationCommandV2 } from "@vera/contracts/authoring-v2";
import { CROSS_DISSOLVE_MENU_ID as cross } from "@vera/contracts/transition-menu-v2";
import type { NarrationBlockV2 } from "@vera/contracts/v2";

import {
  ProjectAuthorizationService,
  type SqlClient,
  type SqlPool,
} from "@vera/project-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";

import { presentationTimeBase } from "@vera/contracts/research-presentation-timing";
import { boundPrimaryFixture, researchId, researchOccurrence, researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import { ProjectDocumentService } from "../src/service.js";
import { ProjectCommentService } from "../src/comments.js";
import { checkedDocument, ProjectDocumentError } from "../src/model.js";
import { updateResearchOccurrence } from "../src/research-choices.js";
import { applyExtrasStorageOperation } from "../src/extras-operations.js";
import { documentFor, extrasDocumentFor, harness, initialProject, settingsFor } from "./helpers.js";

/* eslint-disable @typescript-eslint/require-await -- Test pool implements the asynchronous SQL port. */
vi.setConfig({ testTimeout: 45_000 });
const close: Array<() => Promise<void>> = [];
async function setup() {
  const h = await harness();
  close.push(async () => { await h.db.close(); });
  return h;
}
afterEach(async () => {
  for (const cleanup of close.splice(0)) await cleanup();
});

describe("first open of a catalog project (Research #286)", () => {
  it("is refused, and makes nothing, unless the VERA catalog owns the projects", async () => {
    const { service, owner, db } = await setup();
    const projectId = randomUUID();
    await expect(service.openCatalogProject(projectId, owner)).rejects.toMatchObject({ code: "action_not_allowed", status: 403 });
    expect((await db.query("SELECT 1 FROM stt_projects WHERE id=$1", [projectId])).rows).toEqual([]);
  });
});

describe("durable transition menu (#1033)", () => {
  it("saves the menu and exact Cut together under a single storage revision", async () => {
    const { service, owner } = await setup();
    const projectId = randomUUID();
    const { document, rowId } = extrasDocumentFor(projectId);
    document.scriptSettings = { ...document.scriptSettings, transitionMenu: [cross] };
    const transitionId = randomUUID();
    document.rowTransitions = [{ id: transitionId, toRowId: rowId, effect: "Cross Dissolve",
      state: "active", settings: { durationFrames: 24, alignment: "right" } }];
    await service.createProject(owner, { projectId, title: "Transition menu", clientRequestId: randomUUID(), document });
    const before = await service.getDocument(projectId, owner);
    const cut = applyRowEditV2(before.document, before.document.rowEditRevision ?? 0, {
      kind: "set_transition_menu", expectedMenu: [cross], menu: [],
      removals: [{ menuId: cross, expectedUses: transitionUseSnapshotsV2(before.document, cross),
        actions: [{ kind: "cut", transitionId }] }],
    });
    expect(cut.ok, JSON.stringify(cut.diagnostics)).toBe(true);
    const receipt = await service.putDocument(projectId, owner, {
      expectedRevision: before.revision, clientMutationId: randomUUID(), document: cut.document,
    });
    expect(receipt.revision).toBe(before.revision + 1);
    const saved = await service.getDocument(projectId, owner);
    expect(saved.document).toEqual(cut.document);
    expect(saved.document.scriptSettings?.transitionMenu).toEqual([]);
    expect(saved.document.rowTransitions ?? []).toEqual([]);
    await expect(service.putDocument(projectId, owner, {
      expectedRevision: before.revision, clientMutationId: randomUUID(), document: before.document,
    })).rejects.toMatchObject({ status: 409, code: "version_conflict" });
    expect(await service.getDocument(projectId, owner)).toEqual(saved);
    expect((await service.getDocumentRevision(projectId, owner, before.revision)).document).toEqual(before.document);
  });
});

describe("saved take choices (#1965)", () => {
  it("survive a reload byte for byte, refuse a Viewer, and are readable in History", async () => {
    const { service, auth, pool, owner, editor, viewer } = await setup();
    const projectId = randomUUID();
    const { document, rowId } = extrasDocumentFor(projectId);
    await service.createProject(owner, { projectId, title: "Takes", clientRequestId: randomUUID(), document });
    await auth.changeMembership(projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(projectId, owner, viewer.principalId, "viewer");
    const row = document.activeDraft.blocks.find((block) => block.id === rowId) as NarrationBlockV2;
    const spoken = row.tokens.filter((token) => token.spoken !== false);
    const chosen = applyRowEditV2(document, document.rowEditRevision ?? 0, { kind: "edit_presenter_choices", changes: [
      { kind: "use_reading", rowId, id: randomUUID(), words: { startTokenId: spoken[0]!.id, endTokenId: spoken.at(-1)!.id },
        readingId: randomUUID(), from: 0, to: spoken.length - 1, chosenBy: "editor" },
    ] });
    expect(chosen.ok, JSON.stringify(chosen.diagnostics)).toBe(true);
    const save = { expectedRevision: 0, clientMutationId: randomUUID(), document: chosen.document };
    await expect(service.putDocument(projectId, viewer, save)).rejects.toMatchObject({ status: 403 });
    expect((await service.getDocument(projectId, viewer)).document).toEqual(document);

    await service.putDocument(projectId, editor, { ...save, writeSessionId: await auth.openWriteSession(projectId, editor) });
    const reopened = (await new ProjectDocumentService(pool, auth).getDocument(projectId, viewer)).document;
    expect(reopened).toEqual(chosen.document);
    expect(serializeAuthoringDocumentV2(reopened)).toBe(JSON.stringify(reopened));
    expect(JSON.stringify(await service.listDocumentRevisions(projectId, viewer))).toContain("Chose takes");

    // Duplicate as new leaves the choices with the original, and the answer says so, also when it is asked for again.
    const extras = async (expectedRevision: number, operation: unknown, writeSessionId: string) => {
      const input = { expectedRevision, clientMutationId: randomUUID(), writeSessionId, operation };
      return { input, receipt: await service.applyExtrasOperation(projectId, editor, input) };
    };
    const session = await auth.openWriteSession(projectId, editor);
    const parked = await extras(1, { kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID() }, session);
    expect(parked.receipt).not.toHaveProperty("warnings");
    const sectionId = document.activeDraft.blocks[0]!.id;
    const copied = await extras(2, { kind: "duplicate_stash_rows", rowIds: [rowId],
      destination: { sectionId, afterRowId: null, beforeRowId: null } }, session);
    const warnings = [{ code: "PRESENTER_CHOICES_NOT_COPIED", rowId,
      message: "The copy has no take choices. The saved original keeps them." }];
    expect(copied.receipt.warnings).toEqual(warnings);
    expect(await service.applyExtrasOperation(projectId, editor, copied.input))
      .toEqual({ ...copied.receipt, duplicateDelivery: true });
    const after = (await service.getDocument(projectId, viewer)).document;
    expect(after.activeDraft.blocks.find((block) => block.type === "narration")).not.toHaveProperty("presenterReadings");
    expect(after.stash![0]!.rows[0]).toHaveProperty("presenterReadings");
  });
});

describe("durable Extras operations", () => {
  it("parks, restores and duplicates typed saved content with immutable digests and CAS", async () => {
    const { service, auth, db, pool, owner, editor, viewer } = await setup();
    const projectId = randomUUID();
    const { document, rowId, sectionId, citationId } = extrasDocumentFor(projectId);
    const created = await service.createProject(owner, { projectId, title: "Extras", clientRequestId: randomUUID(), document });
    await auth.changeMembership(projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(projectId, owner, viewer.principalId, "viewer");
    const writeSessionId = await auth.openWriteSession(projectId, editor);
    const park = { expectedRevision: 0, clientMutationId: randomUUID(), writeSessionId,
      operation: { kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID() } };
    const before = await service.getDocument(projectId, viewer);
    expect(before.digest).toBe(created.documentDigest);
    // No session supplied: authorization alone must bar Viewer writes. A
    // foreign Editor lease would independently reject and mask this defect.
    await expect(service.applyExtrasOperation(projectId, viewer, {
      expectedRevision: park.expectedRevision,
      clientMutationId: park.clientMutationId,
      operation: park.operation,
    })).rejects.toMatchObject({ status: 403 });
    await expect(service.applyExtrasOperation(projectId, viewer, park)).rejects.toMatchObject({ status: 403 });
    await expect(service.applyExtrasOperation(randomUUID(), editor, park)).rejects.toMatchObject({ status: 403 });
    expect(await service.getDocument(projectId, viewer)).toEqual(before);

    const first = await service.applyExtrasOperation(projectId, editor, park);
    expect(first).toMatchObject({ revision: 1, duplicateDelivery: false });
    const saved = await service.getDocument(projectId, viewer);
    expect(saved.digest).toBe(checkedDocument(saved.document, projectId).digest);
    expect(saved.document.activeDraft.blocks).toHaveLength(1);
    expect(saved.document.activeDraft.supportingItems).toEqual([]);
    expect(saved.document.stash?.[0]?.rows[0]).toEqual(document.activeDraft.blocks[1]);
    expect(saved.document.stash?.[0]?.supportingItems[0]?.id).toBe(citationId);
    expect(saved.document.rowEditRevision).toBe(1);
    expect(saved.document.extras).toEqual([]);
    expect(await service.applyExtrasOperation(projectId, editor, park))
      .toEqual({ ...first, duplicateDelivery: true });
    await expect(service.applyExtrasOperation(projectId, editor, { ...park,
      operation: { ...park.operation, bundleId: randomUUID() } }))
      .rejects.toMatchObject({ status: 409, code: "idempotency_conflict" });
    await expect(service.putDocument(projectId, editor, { expectedRevision: 0,
      clientMutationId: park.clientMutationId, document, writeSessionId }))
      .rejects.toMatchObject({ status: 409, code: "idempotency_conflict" });
    await expect(service.applyExtrasOperation(projectId, editor, { ...park, clientMutationId: randomUUID() }))
      .rejects.toMatchObject({ status: 409, code: "version_conflict" });
    await expect(service.applyExtrasOperation(projectId, editor, { expectedRevision: 1,
      clientMutationId: randomUUID(), writeSessionId,
      operation: { kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID() } }))
      .rejects.toMatchObject({ status: 400, metadata: { operationCode: "ROW_SELECTION_INVALID" } });
    expect(await service.getDocument(projectId, viewer)).toEqual(saved);

    const destination = { sectionId, afterRowId: null, beforeRowId: null };
    const duplicate = await service.applyExtrasOperation(projectId, editor, { expectedRevision: 1,
      clientMutationId: randomUUID(), writeSessionId,
      operation: { kind: "duplicate_stash_rows", rowIds: [rowId], destination } });
    const cloned = await service.getDocument(projectId, viewer);
    expect(cloned.document.activeDraft.blocks).toHaveLength(2);
    expect(cloned.document.activeDraft.blocks[1]?.id).not.toBe(rowId);
    expect(cloned.document.stash?.[0]?.rows[0]?.id).toBe(rowId);
    expect(cloned.document.stash?.[0]?.supportingItems[0]?.id).toBe(citationId);
    expect(cloned.digest).toBe(duplicate.digest);
    const restored = await service.applyExtrasOperation(projectId, editor, { expectedRevision: 2,
      clientMutationId: randomUUID(), writeSessionId,
      operation: { kind: "restore_stash", bundleId: park.operation.bundleId,
        destination: { sectionId, afterRowId: cloned.document.activeDraft.blocks[1]!.id, beforeRowId: null } } });
    const final = await new ProjectDocumentService(pool, auth).getDocument(projectId, viewer);
    expect(final.revision).toBe(3);
    expect(final.document.activeDraft.blocks[2]?.id).toBe(rowId);
    expect(final.document.stash).toEqual([]);
    expect(restored.digest).toBe(final.digest);
    expect((await service.getDocumentRevision(projectId, viewer, 1)).document).toEqual(saved.document);
    expect((await db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_document_revisions WHERE project_id=$1", [projectId],
    )).rows[0]?.n).toBe(4);
  }, 180_000);

  it("replays each recorded Extras operation and refuses Undo across peer edits or checkpoint Restore", async () => {
    const { auth, service, owner, editor } = await setup();
    const projectId = randomUUID();
    const { document, rowId, sectionId } = extrasDocumentFor(projectId);
    await service.createProject(owner, { projectId, title: "Extras history", clientRequestId: randomUUID(), document });
    await auth.changeMembership(projectId, owner, editor.principalId, "editor");
    const writeSessionId = await auth.openWriteSession(projectId, editor);
    const guard = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const read = () => service.getDocument(projectId, owner);
    const apply = async (operation: unknown, recordHistory?: true) => {
      const { revision: expectedRevision } = await read();
      const clientMutationId = randomUUID();
      await service.applyExtrasOperation(projectId, editor, {
        expectedRevision, clientMutationId, writeSessionId, operation, recordHistory,
      }, guard);
      return clientMutationId;
    };
    const bundleId = randomUUID();
    const destination = { sectionId, afterRowId: null, beforeRowId: null };
    const park = { kind: "stash_rows", rowIds: [rowId], bundleId };
    const history = (direction: "undo" | "redo", originalMutationId: string, originalOperation: unknown) =>
      ({ kind: "extras_history", direction, originalMutationId, originalOperation });
    const initial = await read();
    const parkId = await apply(park, true);
    const parked = await read();
    await apply(history("undo", parkId, park));
    expect((await read()).document).toEqual({ ...initial.document, rowEditRevision: 2 });
    await apply(history("redo", parkId, park));
    expect((await read()).document).toEqual({ ...parked.document, rowEditRevision: 3 });

    for (const operation of [
      { kind: "restore_stash", bundleId, destination },
      { kind: "restore_stash_rows", rowIds: [rowId], destination },
      { kind: "place_stash_rows", rowIds: [rowId], destination },
      { kind: "duplicate_stash_rows", rowIds: [rowId], destination },
      { kind: "duplicate_within_stash", rowIds: [rowId] },
    ]) {
      const before = await read();
      const id = await apply(operation, true);
      const after = await read();
      await apply(history("undo", id, operation));
      expect((await read()).document).toEqual({ ...before.document, rowEditRevision: after.revision + 1 });
      await apply(history("redo", id, operation));
      expect((await read()).document).toEqual({ ...after.document, rowEditRevision: after.revision + 2 });
      await apply(history("undo", id, operation));
    }

    const checkpointId = randomUUID();
    const beforeEdit = await read();
    await service.createCheckpoint(projectId, owner, { checkpointId, clientMutationId: randomUUID(),
      sourceRevision: beforeEdit.revision, name: "Parked row" });
    const edited = structuredClone(beforeEdit.document);
    const stashed = edited.stash?.[0]?.rows[0];
    if (stashed?.type !== "narration") throw new Error("Expected a stashed narration row");
    stashed.notes.push("Peer edited the stashed row");
    await service.putDocument(projectId, owner, { expectedRevision: beforeEdit.revision,
      clientMutationId: randomUUID(), document: edited });
    const undoPark = history("undo", parkId, park);
    const refuseUndo = async () => {
      const head = await read();
      await expect(apply(undoPark)).rejects.toMatchObject({
        status: 409, metadata: { operationCode: "EXTRAS_HISTORY_INCOMPATIBLE" },
      });
      expect(await read()).toEqual(head);
      return head.revision;
    };
    expect((await read()).document).toEqual(edited);
    const editedRevision = await refuseUndo();
    await service.restoreCheckpoint(projectId, owner, checkpointId, { expectedRevision: editedRevision,
      clientMutationId: randomUUID() });
    expect((await read()).document).toEqual(beforeEdit.document);
    await refuseUndo();
  }, 180_000);

  it("copies within Stash once, preserves unrelated peer edits during history, and refuses forged or revoked replay", async () => {
    const { auth, service, owner, editor, viewer } = await setup();
    const projectId = randomUUID();
    const { document, rowId } = extrasDocumentFor(projectId);
    await service.createProject(owner, { projectId, title: "Stash duplication history", clientRequestId: randomUUID(), document });
    await auth.changeMembership(projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(projectId, owner, viewer.principalId, "viewer");
    const writeSessionId = await auth.openWriteSession(projectId, editor);
    const guard = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const read = () => service.getDocument(projectId, owner);
    await service.applyExtrasOperation(projectId, editor, {
      expectedRevision: 0, clientMutationId: randomUUID(), writeSessionId,
      operation: { kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID() },
    });
    const before = await read();
    const originalOperation = { kind: "duplicate_within_stash", rowIds: [rowId] };
    const copy = { expectedRevision: before.revision, clientMutationId: randomUUID(), writeSessionId,
      operation: originalOperation, recordHistory: true as const };
    await expect(service.applyExtrasOperation(projectId, viewer, {
      expectedRevision: before.revision, clientMutationId: randomUUID(), operation: originalOperation,
    })).rejects.toMatchObject({ status: 403 });
    const setLock = (locked: boolean) => auth.withAuthorizedMutation(projectId, owner, "lock_script",
      (db, actor) => auth.changeScriptLock(db, projectId, actor, locked));
    await setLock(true);
    await expect(service.applyExtrasOperation(projectId, editor, copy, guard)).rejects.toMatchObject({ status: 403, code: "script_locked" });
    expect(await read()).toEqual(before);
    await setLock(false);
    const receipt = await service.applyExtrasOperation(projectId, editor, copy, guard);
    const copied = await read();
    expect(copied.document.stash).toHaveLength(2);
    expect(copied.document.stash![0]).toEqual(before.document.stash![0]);
    expect(copied.document.activeDraft).toEqual(before.document.activeDraft);
    expect(await service.applyExtrasOperation(projectId, editor, copy, guard)).toEqual({ ...receipt, duplicateDelivery: true });
    expect(await read()).toEqual(copied);
    const peer = structuredClone(copied.document);
    const heading = peer.activeDraft.blocks[0]!;
    if (heading.type !== "section") throw new Error("Expected section");
    heading.title = "Peer's newer section";
    await service.putDocument(projectId, owner, { expectedRevision: copied.revision, clientMutationId: randomUUID(), document: peer });
    const latest = await read();
    const undo = { expectedRevision: latest.revision, clientMutationId: randomUUID(), writeSessionId,
      operation: { kind: "extras_history", direction: "undo", originalMutationId: copy.clientMutationId, originalOperation } };
    await expect(service.applyExtrasOperation(projectId, editor, { ...undo,
      operation: { ...undo.operation, originalOperation: { kind: "duplicate_within_stash", rowIds: [randomUUID()] } } }, guard))
      .rejects.toMatchObject({ status: 409, metadata: { operationCode: "EXTRAS_HISTORY_INCOMPATIBLE" } });
    expect(await read()).toEqual(latest);
    const undone = await service.applyExtrasOperation(projectId, editor, undo, guard);
    const inverse = await read();
    expect(inverse.document.stash).toEqual(before.document.stash);
    expect(inverse.document.activeDraft).toEqual(peer.activeDraft);
    expect(await service.applyExtrasOperation(projectId, editor, undo, guard)).toEqual({ ...undone, duplicateDelivery: true });
    await service.applyExtrasOperation(projectId, editor, { ...undo, expectedRevision: inverse.revision,
      clientMutationId: randomUUID(), operation: { ...undo.operation, direction: "redo" } }, guard);
    const redone = await read();
    expect(redone.document.stash).toEqual(copied.document.stash);
    expect(redone.document.activeDraft).toEqual(peer.activeDraft);
    await auth.changeMembership(projectId, owner, editor.principalId, "viewer");
    await expect(service.applyExtrasOperation(projectId, editor, undo, guard)).rejects.toMatchObject({ status: 403 });
    expect(await read()).toEqual(redone);
  }, 180_000);

  it("refuses invalid, stale, cross-operation and revoked replays without changing head or comments", async () => {
    const { auth, service, owner, editor, viewer, db } = await setup();
    const projectId = randomUUID();
    const { document, rowId } = extrasDocumentFor(projectId);
    await service.createProject(owner, { projectId, title: "Extras", clientRequestId: randomUUID(), document });
    await auth.changeMembership(projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(projectId, owner, viewer.principalId, "viewer");
    const session = await auth.openWriteSession(projectId, editor);
    const original = await service.getDocument(projectId, owner);
    const invalid: unknown[] = [
      { kind: "delete_rows", rowIds: [rowId] },
      { kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID(), actorId: owner.principalId },
      { kind: "stash_rows", rowIds: [rowId, rowId], bundleId: randomUUID() },
      { kind: "duplicate_stash_rows", rowIds: [rowId], destination: {
        sectionId: randomUUID(), afterRowId: null, beforeRowId: null } },
    ];
    for (const operation of invalid) {
      await expect(service.applyExtrasOperation(projectId, editor, {
        expectedRevision: 0, clientMutationId: randomUUID(), writeSessionId: session, operation,
      })).rejects.toMatchObject({ status: 400 });
    }
    const hostile = new Proxy({ kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID() }, {
      get(target, key, receiver) {
        if (key === "kind") throw new Error("hostile command getter");
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    await expect(service.applyExtrasOperation(projectId, editor, {
      expectedRevision: 0, clientMutationId: randomUUID(), writeSessionId: session,
      operation: hostile,
    })).rejects.toMatchObject({ status: 400, metadata: { operationCode: "EXTRAS_COMMAND_INVALID" } });
    const park = { expectedRevision: 0, clientMutationId: randomUUID(), writeSessionId: session,
      operation: { kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID() } };
    // A current Editor still cannot supply a missing/foreign write session.
    await expect(service.applyExtrasOperation(projectId, editor, {
      ...park, writeSessionId: randomUUID(), clientMutationId: randomUUID(),
    })).rejects.toMatchObject({ status: 403 });
    expect(await service.getDocument(projectId, owner)).toEqual(original);
    await service.applyExtrasOperation(projectId, editor, park);
    const committed = await service.getDocument(projectId, owner);
    await auth.changeMembership(projectId, owner, editor.principalId, null);
    await expect(service.applyExtrasOperation(projectId, editor, park)).rejects.toMatchObject({ status: 403 });
    await expect(service.applyExtrasOperation(projectId, editor, { ...park,
      clientMutationId: randomUUID() })).rejects.toMatchObject({ status: 403 });
    expect(await service.getDocument(projectId, viewer)).toEqual(committed);
    expect((await service.getDocumentRevision(projectId, owner, 0)).document).toEqual(original.document);
    expect((await db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_document_revisions WHERE project_id=$1", [projectId],
    )).rows[0]?.n).toBe(2);
  });

  it("rebases anchored comments in the same transaction and rolls back on comment storage failure", async () => {
    const { db, pool, auth, service, owner, editor } = await setup();
    const projectId = randomUUID();
    const { document, rowId } = extrasDocumentFor(projectId);
    await service.createProject(owner, { projectId, title: "Extras", clientRequestId: randomUUID(), document });
    await auth.changeMembership(projectId, owner, editor.principalId, "editor");
    const comments = new ProjectCommentService(pool, auth);
    await comments.applyOperation(projectId, editor, { expectedCommentRevision: 0,
      clientMutationId: randomUUID(), operation: { kind: "create", threadId: randomUUID(),
        messageId: randomUUID(), body: "Preserved comment", mentionActorIds: [],
        anchor: { kind: "block", blockId: rowId } } });
    const initialComments = await comments.getComments(projectId, owner);
    const original = await service.getDocument(projectId, owner);
    const writeSessionId = await auth.openWriteSession(projectId, editor);
    const operation = { expectedRevision: 0, clientMutationId: randomUUID(), writeSessionId,
      operation: { kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID() } };
    const brokenPool: SqlPool = { connect: async () => {
      const raw = await pool.connect();
      return { query: async <R>(sql: string, args?: readonly unknown[]) => {
        if (sql.startsWith("UPDATE stt_comment_heads")) throw new Error("synthetic comment failure");
        return await raw.query<R>(sql, args);
      }, release: () => { raw.release?.(); } } satisfies SqlClient;
    } };
    const broken = new ProjectDocumentService(brokenPool, new ProjectAuthorizationService(brokenPool));
    await expect(broken.applyExtrasOperation(projectId, editor, operation))
      .rejects.toMatchObject({ status: 503 });
    expect(await service.getDocument(projectId, owner)).toEqual(original);
    expect(await comments.getComments(projectId, owner)).toEqual(initialComments);
    const receipt = await service.applyExtrasOperation(projectId, editor, operation);
    expect(receipt.revision).toBe(1);
    const after = await comments.getComments(projectId, owner);
    expect(after.documentRevision).toBe(1);
    expect(after.commentRevision).toBe(2);
    expect(after.threads).toHaveLength(1);
    expect(after.threads[0]?.messages[0]?.body).toBe("Preserved comment");
    expect((await db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_document_revisions WHERE project_id=$1", [projectId],
    )).rows[0]?.n).toBe(2);
  });
});

describe("durable project creation", () => {
  it("atomically bootstraps only the first Producer and reopens the exact head", async () => {
    const { db, pool, auth, service, owner, viewer } = await setup();
    const initial = initialProject();
    const created = await service.createProject(owner, initial);
    expect(created.project.projectId).toBe(initial.projectId);
    expect(created.project.linkedResearchProjectIds).toEqual([]);
    expect(created.documentRevision).toBe(0);
    expect(created.duplicateDelivery).toBe(false);
    const reopened = new ProjectDocumentService(pool, auth);
    expect(await reopened.getDocument(initial.projectId, owner)).toEqual({
      projectId: initial.projectId, document: initial.document,
      revision: 0, digest: created.documentDigest,
    });
    expect((await service.createProject(owner, initial)).duplicateDelivery).toBe(true);
    const members = await db.query<{ role: string }>(
      "SELECT role FROM vera_project_members WHERE project_id=$1",
      [initial.projectId],
    );
    expect(members.rows.map((row) => row.role)).toEqual(["producer"]);
    const history = await db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_document_revisions WHERE project_id=$1", [initial.projectId]);
    expect(history.rows[0]?.n).toBe(1);
    await expect(service.getDocument(initial.projectId, viewer)).rejects.toMatchObject({ status: 403 });
    await expect(service.getDocument(randomUUID(), owner)).rejects.toMatchObject({ status: 403 });
    await expect(service.createProject(owner, { ...initial, title: "Changed" }))
      .rejects.toMatchObject({ status: 409, code: "idempotency_conflict" });
    await expect(service.createProject(viewer, { ...initial, clientRequestId: randomUUID() }))
      .rejects.toMatchObject({ status: 409, code: "already_exists" });
  });

  it("rechecks membership before returning the original project on replay", async () => {
    const { auth, service, owner, editor } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "producer");
    await auth.changeMembership(initial.projectId, editor, owner.principalId, null);
    await expect(service.createProject(owner, initial)).rejects.toMatchObject({ status: 403 });
    await expect(service.getDocument(initial.projectId, owner)).rejects.toMatchObject({ status: 403 });
  });

  it("refuses to bootstrap a Producer disabled after an earlier trusted authentication", async () => {
    const { db, service, owner } = await setup();
    const initial = initialProject();
    await db.query("UPDATE vera_identity_actors SET disabled_at=now() WHERE id=$1", [owner.principalId]);
    await expect(service.createProject(owner, initial))
      .rejects.toMatchObject({ status: 403, code: "action_not_allowed" });
    const projects = await db.query<{ n: number }>("SELECT count(*)::integer AS n FROM stt_projects");
    expect(projects.rows[0]?.n).toBe(0);
  });
});

describe("single-writer typed document head", () => {
  it("retries the entire SERIALIZABLE mutation and fails closed after three aborts", async () => {
    const { db, pool, service, owner } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    let aborts = 1;
    const retryPool: SqlPool = {
      connect: async () => {
        const client = await pool.connect();
        return {
          query: async <R>(sql: string, params?: readonly unknown[]) => {
            if (sql === "COMMIT" && aborts-- > 0) {
              throw Object.assign(new Error("serialization abort"), { code: "40001" });
            }
            return await client.query<R>(sql, params);
          },
          release: () => { client.release?.(); },
        } satisfies SqlClient;
      },
    };
    const retrying = new ProjectDocumentService(retryPool, new ProjectAuthorizationService(retryPool));
    const mutation = { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...initial.document, title: "Retried after abort" } };
    expect((await retrying.putDocument(initial.projectId, owner, mutation)).revision).toBe(1);
    expect(aborts).toBe(-1);
    const committed = await service.getDocument(initial.projectId, owner);
    const count = await db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_document_revisions WHERE project_id=$1",
      [initial.projectId],
    );
    expect(count.rows[0]?.n).toBe(2);

    aborts = 3;
    await expect(retrying.putDocument(initial.projectId, owner, {
      expectedRevision: 1, clientMutationId: randomUUID(),
      document: { ...initial.document, title: "Never committed" },
    })).rejects.toMatchObject({ status: 503, code: "service_unavailable" });
    expect(await service.getDocument(initial.projectId, owner)).toEqual(committed);
  });

  it("appends exactly one authorized revision and returns immutable replay receipts", async () => {
    const { db, service, owner } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    const mutation = { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...initial.document, title: "Revised", liveHeadSequence: 4 } };
    const saved = await service.putDocument(initial.projectId, owner, mutation);
    expect(saved.revision).toBe(1);
    expect(saved.duplicateDelivery).toBe(false);
    expect(await service.putDocument(initial.projectId, owner, mutation)).toEqual({
      ...saved, duplicateDelivery: true,
    });
    expect((await service.getDocument(initial.projectId, owner)).document.liveContentHash)
      .toBe(initial.document.liveContentHash);
    await expect(service.putDocument(initial.projectId, owner,
      { ...mutation, document: { ...mutation.document, title: "Changed replay" } }))
      .rejects.toMatchObject({ status: 409, code: "idempotency_conflict" });
    await expect(service.putDocument(initial.projectId, owner,
      { ...mutation, clientMutationId: randomUUID() }))
      .rejects.toMatchObject({ status: 409, metadata: {
        currentRevision: 1, currentDigest: saved.digest,
      } });
    await expect(service.putDocument(initial.projectId, owner, {
      ...mutation, clientMutationId: randomUUID(), expectedRevision: 1,
      document: documentFor(initial.projectId),
    })).rejects.toMatchObject({ status: 400 });
    const count = await db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_document_revisions WHERE project_id=$1",
      [initial.projectId]);
    expect(count.rows[0]?.n).toBe(2);
    await expect(db.query("DELETE FROM stt_document_revisions WHERE project_id=$1", [initial.projectId]))
      .rejects.toThrow();
    expect((await service.getDocument(initial.projectId, owner)).revision).toBe(1);
  });

  it("enforces Viewer/Editor permissions and revocation before idempotency", async () => {
    const { db, service, auth, owner, editor, viewer } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(initial.projectId, owner, viewer.principalId, "viewer");
    expect((await service.getDocument(initial.projectId, viewer)).revision).toBe(0);
    const mutation = { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...initial.document, title: "Editor change" } };
    await expect(service.putDocument(initial.projectId, viewer, mutation))
      .rejects.toMatchObject({ status: 403 });
    const session = await auth.openWriteSession(initial.projectId, editor);
    const accepted = await service.putDocument(initial.projectId, editor,
      { ...mutation, writeSessionId: session });
    expect(accepted.revision).toBe(1);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, null);
    await expect(service.putDocument(initial.projectId, editor,
      { ...mutation, writeSessionId: session })).rejects.toMatchObject({ status: 403 });
    await expect(service.putDocument(initial.projectId, editor,
      { ...mutation, clientMutationId: randomUUID() })).rejects.toMatchObject({ status: 403 });
    const count = await db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_document_revisions WHERE project_id=$1",
      [initial.projectId]);
    expect(count.rows[0]?.n).toBe(2);
  });

  it("rolls back an inserted revision if the head write fails", async () => {
    const { db, service, auth, owner, pool } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    const original = await service.getDocument(initial.projectId, owner);
    const raw = await pool.connect();
    const brokenPool: SqlPool = { connect: async () => ({
      query: async <T>(sql: string, params?: readonly unknown[]) => {
        if (sql.startsWith("UPDATE stt_document_heads")) throw new Error("database refused head update");
        return await raw.query<T>(sql, params);
      },
    } satisfies SqlClient) };
    const broken = new ProjectDocumentService(brokenPool, new ProjectAuthorizationService(brokenPool));
    await expect(broken.putDocument(initial.projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...initial.document, title: "Should roll back" },
    })).rejects.toMatchObject({ status: 503 });
    expect(await service.getDocument(initial.projectId, owner)).toEqual(original);
    const count = await db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_document_revisions WHERE project_id=$1",
      [initial.projectId]);
    expect(count.rows[0]?.n).toBe(1);
    await expect(new ProjectDocumentService({ connect: async () => { throw new Error("offline"); } }, auth)
      .createProject(owner, initialProject())).rejects.toMatchObject({ status: 503 });
  });
});

describe("Producer-only project setup", () => {
  it("persists optional settings with immutable ID, CAS and audit, and title updates", async () => {
    const { db, service, auth, owner, editor } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    expect(await service.getSettings(initial.projectId, owner)).toMatchObject({ settingsRevision: 0, settings: null, digest: null });
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "editor");
    const settings = settingsFor(initial.projectId);
    const put = { expectedSettingsRevision: 0, clientMutationId: randomUUID(), settings };
    await expect(service.putSettings(initial.projectId, editor, put)).rejects.toMatchObject({ status: 403 });
    const first = await service.putSettings(initial.projectId, owner, put);
    expect(first.revision).toBe(1);
    expect((await service.putSettings(initial.projectId, owner, put)).duplicateDelivery).toBe(true);
    await expect(service.putSettings(initial.projectId, owner,
      { ...put, settings: { ...settings, version: 2 } }))
      .rejects.toMatchObject({ status: 409, code: "idempotency_conflict" });
    expect((await service.getSettings(initial.projectId, editor)).settings).toEqual({ ...settings, schemaVersion: "authoring-project-settings/v2" });
    await expect(service.putSettings(initial.projectId, owner,
      { ...put, clientMutationId: randomUUID() })).rejects.toMatchObject({ status: 409 });
    await expect(service.putSettings(initial.projectId, owner,
      { ...put, expectedSettingsRevision: 1, clientMutationId: randomUUID(),
        settings: settingsFor(initial.projectId) })).rejects.toMatchObject({ status: 400 });
    const second = await service.putSettings(initial.projectId, owner, {
      ...put, expectedSettingsRevision: 1, clientMutationId: randomUUID(),
      settings: { ...settings, version: 2 },
    });
    expect(second.revision).toBe(2);
    const title = { expectedProjectVersion: 1, clientMutationId: randomUUID(), title: "Renamed" };
    await expect(service.patchProject(initial.projectId, editor, title)).rejects.toMatchObject({ status: 403 });
    const renamed = await service.patchProject(initial.projectId, owner, title);
    expect(renamed.project.projectVersion).toBe(2);
    expect((await service.patchProject(initial.projectId, owner, title)).duplicateDelivery).toBe(true);
    await expect(service.patchProject(initial.projectId, owner, { ...title, title: "Changed replay" }))
      .rejects.toMatchObject({ status: 409, code: "idempotency_conflict" });
    await expect(service.patchProject(initial.projectId, owner,
      { ...title, clientMutationId: randomUUID() })).rejects.toMatchObject({ status: 409 });
    expect((await service.getProject(initial.projectId, editor)).title).toBe("Renamed");
    const counts = await db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_settings_revisions WHERE project_id=$1",
      [initial.projectId]);
    expect(counts.rows[0]?.n).toBe(2);
    await expect(db.query("UPDATE stt_settings_revisions SET settings_json='{}' WHERE project_id=$1",
      [initial.projectId])).rejects.toThrow();
  });
});

it("persists three independently verified YouTube gestures, refuses raw writes and restores history", async () => {
  const { service, auth, pool, owner, viewer } = await setup();
  const { doc } = researchStashFixture();
  const rows = [researchOccurrence(980100), researchOccurrence(980200), researchOccurrence(980300)];
  doc.activeDraft.blocks = rows;
  const projectId = doc.projectId;
  await service.createProject(owner, { projectId, title: "Presentation fixture", clientRequestId: randomUUID(), document: doc });
  await auth.changeMembership(projectId, owner, viewer.principalId, "viewer");
  const hash = "sha256:" + "a".repeat(64);
  const capture = { captureId: researchId(980001), revisionId: researchId(980002), rasterDigest: hash };
  const template = { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash };
  const t = (numerator: number, denominator = 1) => ({ numerator, denominator });
  const track = { transcriptVersionId: "synthetic-v4", trackId: researchId(710005), trackVersion: 4 };
  const word = { ref: { ...track, tokenId: "a" }, text: "first", ordinal: 0 };
  const evidenceFor = (head: Awaited<ReturnType<ProjectDocumentService["getDocument"]>>, command: YouTubePresentationCommandV2): TrustedYouTubePresentationV2 => {
    const placement = findYouTubePresentationOwnerV2(head.document, command.rowId, command.payloadId)!;
    return { documentId: head.document.id, rowEditRevision: head.document.rowEditRevision ?? 0,
      rowId: command.rowId, payloadId: command.payloadId, rowVersion: placement.row.version,
      sequenceVersion: null, slotVersion: null, researchClip: placement.researchClip,
      frameBinding: placement.frameBinding!, selectedSourceRange: placement.selectedSourceRange!, capture, template,
      timing: { status: "word", sourceTrackRole: "original", sourceBasis: presentationTimeBase({
        ...track, firstFrame: t(1), frameDuration: t(1, 24), frameCount: 108,
        words: [{ tokenId: "a", segmentId: "one", text: "first", startMs: 1100, endMs: 1200 }],
      }, t(0), placement.selectedSourceRange!) } };
  };
  for (const [index, row] of rows.entries()) {
    const head = await service.getDocument(projectId, owner);
    const command: YouTubePresentationCommandV2 = { kind: "edit_youtube_presentation", rowId: row.id,
      payloadId: row.payload.payloadId, expectedRowVersion: row.version,
      expectedSequenceVersion: null, expectedSlotVersion: null, edit: { kind: "set_enabled", enabled: true } };
    const input = { expectedRevision: head.revision, expectedDigest: head.digest,
      expectedRowEditRevision: head.document.rowEditRevision ?? 0, clientMutationId: randomUUID(), command,
      evidence: evidenceFor(head, command) };
    await expect(service.saveYouTubePresentation(projectId, viewer, input)).rejects.toMatchObject({ status: 403 });
    await expect(service.saveYouTubePresentation(projectId, owner, { ...input, expectedDigest: hash })).rejects.toMatchObject({ status: 409 });
    expect(await service.getDocument(projectId, owner)).toEqual(head);
    await expect(service.saveYouTubePresentation(projectId, owner, input, () => {
      throw new ProjectDocumentError("version_conflict", 409, { liveHead: "unstorable" });
    })).rejects.toMatchObject({ status: 409, metadata: { liveHead: "unstorable" } });
    expect(await service.getDocument(projectId, owner)).toEqual(head);
    const enabled = await service.saveYouTubePresentation(projectId, owner, input);
    expect(enabled.revision).toBe(head.revision + 1);
    expect(await service.saveYouTubePresentation(projectId, owner, input)).toMatchObject({ duplicateDelivery: true });
    const authoredHead = await service.getDocument(projectId, owner);
    const edit: YouTubePresentationCommandV2 = { ...command, expectedRowVersion: row.version + 1,
      edit: { kind: "set_authored", frames: [{ id: researchId(981000 + index), first: word, last: word,
        crop: { x: index * 30, y: 0, width: 640 }, outgoing: "ease" }], groups: [] } };
    const authored = { expectedRevision: authoredHead.revision, expectedDigest: authoredHead.digest,
      expectedRowEditRevision: authoredHead.document.rowEditRevision ?? 0, clientMutationId: randomUUID(),
      command: edit, evidence: evidenceFor(authoredHead, edit) };
    await expect(service.saveYouTubePresentation(projectId, owner, { ...authored,
      evidence: { ...authored.evidence, capture: { ...capture, revisionId: researchId(99999) } } }))
      .rejects.toMatchObject({ status: 409 });
    await service.saveYouTubePresentation(projectId, owner, authored);
  }
  const head = await service.getDocument(projectId, owner);
  const reopened = new ProjectDocumentService(pool, auth);
  expect(await reopened.getDocument(projectId, owner)).toEqual(head);
  expect(rows.map(row => findYouTubePresentationOwnerV2(head.document, row.id, row.payload.payloadId)!
    .payload.youtubePresentation?.frames[0]?.crop.x)).toEqual([0, 30, 60]);
  const beforeChoice = structuredClone(head.document);
  const pinned = rows[0]!.researchClip!;
  expect(() => updateResearchOccurrence(head.document, rows[0]!.id, { ...pinned, clipVersion: pinned.clipVersion + 1 }))
    .toThrow(expect.objectContaining({ status: 409, metadata: { operationCode: "YOUTUBE_PRESENTATION_REVIEW_REQUIRED" } }));
  expect(head.document).toEqual(beforeChoice);
  const tampered = structuredClone(head.document);
  const first = findYouTubePresentationOwnerV2(tampered, rows[0]!.id, rows[0]!.payload.payloadId)!;
  first.payload.youtubePresentation!.capture.revisionId = researchId(99999);
  await expect(service.putDocument(projectId, owner, { expectedRevision: head.revision, clientMutationId: randomUUID(), document: tampered }))
    .rejects.toMatchObject({ status: 409, metadata: { operationCode: "YOUTUBE_PRESENTATION_PIN_IMMUTABLE" } });
  first.payload.youtubePresentation!.capture.revisionId = capture.revisionId;
  first.payload.youtubePresentation!.frames[0]!.crop.x = 20;
  await expect(service.putDocument(projectId, owner, { expectedRevision: head.revision, clientMutationId: randomUUID(), document: tampered }))
    .rejects.toMatchObject({ status: 409, metadata: { operationCode: "YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED" } });
  expect(await service.getDocument(projectId, owner)).toEqual(head);
  const checkpointId = randomUUID();
  await service.createCheckpoint(projectId, owner, { checkpointId, clientMutationId: randomUUID(), sourceRevision: head.revision, name: "Presentation" });
  const row = rows[1]!;
  const placement = findYouTubePresentationOwnerV2(head.document, row.id, row.payload.payloadId)!;
  await service.saveYouTubePresentation(projectId, owner, { expectedRevision: head.revision, expectedDigest: head.digest,
    expectedRowEditRevision: head.document.rowEditRevision ?? 0, clientMutationId: randomUUID(),
    command: { kind: "edit_youtube_presentation", rowId: row.id, payloadId: row.payload.payloadId,
      expectedRowVersion: placement.row.version, expectedSequenceVersion: null, expectedSlotVersion: null,
      edit: { kind: "set_enabled", enabled: false } } });
  const disabled = await service.getDocument(projectId, owner);
  expect(findYouTubePresentationOwnerV2(disabled.document, row.id, row.payload.payloadId)!.payload.youtubePresentation)
    .toEqual({ ...placement.payload.youtubePresentation, enabled: false });
  await service.restoreCheckpoint(projectId, owner, checkpointId, { expectedRevision: disabled.revision, clientMutationId: randomUUID() });
  expect((await reopened.getDocument(projectId, owner)).document).toEqual(head.document);
  // Ordinary deletion/Undo is not a whole-document checkpoint restore.
  const restored = await reopened.getDocument(projectId, owner);
  const deleted = structuredClone(restored.document);
  deleted.activeDraft.blocks = deleted.activeDraft.blocks.filter(block => block.id !== rows[0]!.id);
  await service.putDocument(projectId, owner, { expectedRevision: restored.revision,
    clientMutationId: randomUUID(), document: deleted });
  const afterDelete = await service.getDocument(projectId, owner);
  const forged = structuredClone(restored.document);
  findYouTubePresentationOwnerV2(forged, rows[0]!.id, rows[0]!.payload.payloadId)!
    .payload.youtubePresentation!.frames[0]!.crop.x = 17;
  await expect(service.putDocument(projectId, owner, { expectedRevision: afterDelete.revision,
    clientMutationId: randomUUID(), document: forged })).rejects.toMatchObject({
    status: 409, metadata: { operationCode: "YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED" },
  });
  expect(await service.getDocument(projectId, owner)).toEqual(afterDelete);
  await service.putDocument(projectId, owner, { expectedRevision: afterDelete.revision,
    clientMutationId: randomUUID(), document: restored.document });
  expect((await reopened.getDocument(projectId, owner)).document).toEqual(restored.document);
});

it("atomically saves exact narration cues without Research word timing and rejects forged or stale anchors", async () => {
  const { service, owner, viewer, editor, auth } = await setup();
  const { doc, row, slot } = boundPrimaryFixture();
  if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual");
  const payloadId = slot.payload.payloadId;
  const hash = "sha256:" + "a".repeat(64);
  const capture = { captureId: researchId(982001), revisionId: researchId(982002), rasterDigest: hash };
  const template = { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash };
  await service.createProject(owner, { projectId: doc.projectId, title: "Narration cues", clientRequestId: randomUUID(), document: doc });
  await auth.changeMembership(doc.projectId, owner, viewer.principalId, "viewer");
  await auth.changeMembership(doc.projectId, owner, editor.principalId, "editor");
  const request = (head: Awaited<ReturnType<ProjectDocumentService["getDocument"]>>, edit: YouTubePresentationCommandV2["edit"]) => {
    const placement = findYouTubePresentationOwnerV2(head.document, row.id, payloadId)!;
    const command: YouTubePresentationCommandV2 = { kind: "edit_youtube_presentation", rowId: row.id, payloadId,
      expectedRowVersion: placement.row.version, expectedSequenceVersion: placement.sequence?.version ?? null,
      expectedSlotVersion: placement.slot?.version ?? null, edit };
    const evidence: TrustedYouTubePresentationV2 = { documentId: head.document.id, rowEditRevision: head.document.rowEditRevision ?? 0,
      rowId: row.id, payloadId, rowVersion: placement.row.version, sequenceVersion: placement.sequence?.version ?? null,
      slotVersion: placement.slot?.version ?? null, researchClip: placement.researchClip,
      frameBinding: placement.frameBinding!, selectedSourceRange: placement.selectedSourceRange!, capture, template,
      timing: { status: "unavailable", reason: "missing_clock" } };
    return { expectedRevision: head.revision, expectedDigest: head.digest, expectedRowEditRevision: head.document.rowEditRevision ?? 0,
      clientMutationId: randomUUID(), command, evidence };
  };
  const initial = await service.getDocument(doc.projectId, owner);
  await service.saveYouTubePresentation(doc.projectId, owner, request(initial, { kind: "set_enabled", enabled: true }));
  const head = await service.getDocument(doc.projectId, owner);
  const words = youtubeNarrationCoverageV2(head.document, row.id, slot.id, payloadId);
  expect(words.length).toBeGreaterThan(0);
  const first = words[0]!;
  const edit = { kind: "set_narration_authored" as const,
    frames: [{ id: researchId(982003), first, last: first, crop: { x: 0, y: 0, width: 640 }, outgoing: "ease" as const }], groups: [] };
  const forged = structuredClone(edit);
  forged.frames[0]!.first.quotedWord = "not the saved word";
  await expect(service.saveYouTubePresentation(doc.projectId, owner, request(head, forged))).rejects.toMatchObject({ status: 409 });
  const write = request(head, edit);
  await expect(service.saveYouTubePresentation(doc.projectId, viewer, write)).rejects.toMatchObject({ status: 403 });
  expect(await service.getDocument(doc.projectId, owner)).toEqual(head);
  await service.saveYouTubePresentation(doc.projectId, owner, write);
  expect(await service.saveYouTubePresentation(doc.projectId, owner, write)).toMatchObject({ duplicateDelivery: true });
  const saved = await service.getDocument(doc.projectId, owner);
  expect(saved.revision).toBe(head.revision + 1);
  expect(findYouTubePresentationOwnerV2(saved.document, row.id, payloadId)?.payload.youtubePresentation).toMatchObject({
    frames: [], groups: [], narration: { frames: edit.frames, groups: [] },
  });
  await expect(service.saveYouTubePresentation(doc.projectId, owner, request(head, { ...edit, frames: [] }))).rejects.toMatchObject({ status: 409 });
  expect(await service.getDocument(doc.projectId, owner)).toEqual(saved);
  // Rewriting the exact word retains the old authored intent in review.
  const rewritten = applyRowEditV2(saved.document, saved.document.rowEditRevision ?? 0, {
    kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: 4,
    insertedText: "See", editId: researchId(982004),
  });
  expect(rewritten.ok, JSON.stringify(rewritten.diagnostics)).toBe(true);
  await service.putDocument(doc.projectId, owner, { expectedRevision: saved.revision,
    clientMutationId: randomUUID(), document: rewritten.document });
  const review = await service.getDocument(doc.projectId, owner);
  const replacement = youtubeNarrationCoverageV2(review.document, row.id, slot.id, payloadId)[0]!;
  expect(replacement.quotedWord).toBe("See");
  const repairedEdit = { ...edit, frames: [{ ...edit.frames[0]!, first: replacement, last: replacement }] };
  const repair = request(review, repairedEdit);
  await service.saveYouTubePresentation(doc.projectId, owner, repair);
  const repaired = await service.getDocument(doc.projectId, owner);
  const history = { originalMutationId: repair.clientMutationId, originalCommand: repair.command };
  const undo = request(repaired, edit);
  await expect(service.saveYouTubePresentation(doc.projectId, owner, undo)).rejects.toMatchObject({ status: 409 });
  await expect(service.saveYouTubePresentation(doc.projectId, editor, { ...undo, history })).rejects.toMatchObject({ status: 409 });
  await expect(service.saveYouTubePresentation(doc.projectId, owner, { ...undo, history: {
    ...history, originalCommand: { ...history.originalCommand, edit: { ...repairedEdit, frames: [] } },
  } })).rejects.toMatchObject({ status: 409 });
  await expect(service.saveYouTubePresentation(doc.projectId, owner, { ...request(repaired, forged), history })).rejects.toMatchObject({ status: 409 });
  expect(await service.getDocument(doc.projectId, owner)).toEqual(repaired);
  await service.saveYouTubePresentation(doc.projectId, owner, { ...undo, history });
  const restored = await service.getDocument(doc.projectId, owner);
  expect(findYouTubePresentationOwnerV2(restored.document, row.id, payloadId)?.payload.youtubePresentation?.narration)
    .toEqual({ frames: edit.frames, groups: [] });
  await service.saveYouTubePresentation(doc.projectId, owner, { ...request(restored, repairedEdit), history });
  const redone = await service.getDocument(doc.projectId, owner);
  expect(findYouTubePresentationOwnerV2(redone.document, row.id, payloadId)?.payload.youtubePresentation?.narration)
    .toEqual({ frames: repairedEdit.frames, groups: [] });
  await service.saveYouTubePresentation(doc.projectId, owner, request(redone, { ...edit, frames: [] }));
  const undone = await service.getDocument(doc.projectId, owner);
  expect(findYouTubePresentationOwnerV2(undone.document, row.id, payloadId)?.payload.youtubePresentation?.narration).toBeUndefined();
});

it("durably duplicates narrated YouTube cues only through server-generated Extras copies", async () => {
  const { service, owner } = await setup();
  const { doc, row, slot } = boundPrimaryFixture();
  if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual");
  const payloadId = slot.payload.payloadId;
  const sectionId = researchId(983000);
  doc.activeDraft.blocks.unshift({ type: "section", id: sectionId, orderKey: "1", title: "Draft", version: 1 });
  const hash = "sha256:" + "a".repeat(64);
  const capture = { captureId: researchId(983001), revisionId: researchId(983002), rasterDigest: hash };
  const template = { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash };
  await service.createProject(owner, { projectId: doc.projectId, title: "Narration copy", clientRequestId: randomUUID(), document: doc });
  const save = async (edit: YouTubePresentationCommandV2["edit"]) => {
    const head = await service.getDocument(doc.projectId, owner);
    const placement = findYouTubePresentationOwnerV2(head.document, row.id, payloadId)!;
    const command: YouTubePresentationCommandV2 = { kind: "edit_youtube_presentation", rowId: row.id, payloadId,
      expectedRowVersion: placement.row.version, expectedSequenceVersion: placement.sequence?.version ?? null,
      expectedSlotVersion: placement.slot?.version ?? null, edit };
    const evidence: TrustedYouTubePresentationV2 = { documentId: head.document.id, rowEditRevision: head.document.rowEditRevision ?? 0,
      rowId: row.id, payloadId, rowVersion: placement.row.version, sequenceVersion: placement.sequence?.version ?? null,
      slotVersion: placement.slot?.version ?? null, researchClip: placement.researchClip,
      frameBinding: placement.frameBinding!, selectedSourceRange: placement.selectedSourceRange!, capture, template,
      timing: { status: "unavailable", reason: "missing_clock" } };
    return await service.saveYouTubePresentation(doc.projectId, owner, { expectedRevision: head.revision,
      expectedDigest: head.digest, expectedRowEditRevision: head.document.rowEditRevision ?? 0,
      clientMutationId: randomUUID(), command, evidence });
  };
  await save({ kind: "set_enabled", enabled: true });
  const enabled = await service.getDocument(doc.projectId, owner);
  const first = youtubeNarrationCoverageV2(enabled.document, row.id, slot.id, payloadId)[0]!;
  expect(first).toBeDefined();
  await save({ kind: "set_narration_authored",
    frames: [{ id: researchId(983003), first, last: first, crop: { x: 0, y: 0, width: 640 }, outgoing: "ease" }],
    groups: [{ id: researchId(983004), on: first, fadeInSeconds: 0.3, fadeOutSeconds: 0.3,
      boxes: [{ id: researchId(983005), x: 1, y: 2, width: 20, height: 40 }] }] });
  const saved = await service.getDocument(doc.projectId, owner);
  const original = findYouTubePresentationOwnerV2(saved.document, row.id, payloadId)!.payload.youtubePresentation!;
  await service.applyExtrasOperation(doc.projectId, owner, { expectedRevision: saved.revision, clientMutationId: randomUUID(),
    operation: { kind: "stash_rows", rowIds: [row.id], bundleId: randomUUID() } });
  const parked = await service.getDocument(doc.projectId, owner);
  const operation = { kind: "duplicate_stash_rows" as const, rowIds: [row.id],
    destination: { sectionId, afterRowId: null, beforeRowId: null } };
  const proposed = applyExtrasStorageOperation(parked.document, operation, randomUUID);
  expect(proposed.ok, JSON.stringify(proposed.diagnostics)).toBe(true);
  // Even an otherwise valid client-produced rekeyed copy cannot mint proof.
  await expect(service.putDocument(doc.projectId, owner, { expectedRevision: parked.revision,
    clientMutationId: randomUUID(), document: proposed.document })).rejects.toMatchObject({
    status: 409, metadata: { operationCode: "YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED" },
  });
  expect(await service.getDocument(doc.projectId, owner)).toEqual(parked);
  const receipt = await service.applyExtrasOperation(doc.projectId, owner, { expectedRevision: parked.revision,
    clientMutationId: randomUUID(), operation });
  const copied = await service.getDocument(doc.projectId, owner);
  expect(receipt.revision).toBe(parked.revision + 1);
  expect(copied.document.stash).toEqual(parked.document.stash);
  const fresh = copied.document.activeDraft.blocks.find((block): block is NarrationBlockV2 => block.type === "narration")!;
  const freshSlot = fresh.primaryVisualSequence!.slots[0]!;
  if (freshSlot.kind !== "content" || freshSlot.payload.kind !== "visual") throw new Error("Expected copied visual");
  const state = freshSlot.payload.youtubePresentation!;
  const cues = state.narration!;
  const anchor = { ...first, blockId: fresh.id, tokenId: fresh.tokens[0]!.id };
  expect(fresh.id).not.toBe(row.id);
  expect(freshSlot.payload.payloadId).not.toBe(payloadId);
  expect(state.capture).toEqual(original.capture);
  expect(state.template).toEqual(original.template);
  expect(cues.frames[0]).toEqual({ ...original.narration!.frames[0], id: cues.frames[0]!.id, first: anchor, last: anchor });
  expect(cues.frames[0]!.id).not.toBe(original.narration!.frames[0]!.id);
  expect(cues.groups[0]!.on).toEqual(anchor);
  expect(cues.groups[0]!.id).not.toBe(original.narration!.groups[0]!.id);
  expect(cues.groups[0]!.boxes[0]!.id).not.toBe(original.narration!.groups[0]!.boxes[0]!.id);
});

it("restores the final legacy source cue on a narrated placement only through verified gesture history", async () => {
  const { service, owner } = await setup();
  const { doc, row, first, slot } = boundPrimaryFixture();
  if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual");
  const payloadId = first.payload.payloadId;
  expect(slot.payload.payloadId).toBe(payloadId);
  doc.activeDraft.blocks = [first];
  const projectId = doc.projectId;
  await service.createProject(owner, { projectId, title: "Legacy cue history", clientRequestId: randomUUID(), document: doc });
  const hash = "sha256:" + "a".repeat(64);
  const capture = { captureId: researchId(982101), revisionId: researchId(982102), rasterDigest: hash };
  const template = { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash };
  const track = { transcriptVersionId: "synthetic-v4", trackId: researchId(710005), trackVersion: 4 };
  const word = { ref: { ...track, tokenId: "a" }, text: "first", ordinal: 0 };
  const t = (numerator: number, denominator = 1) => ({ numerator, denominator });
  const request = (head: Awaited<ReturnType<ProjectDocumentService["getDocument"]>>, rowId: string,
    edit: YouTubePresentationCommandV2["edit"], sourceTiming = true) => {
    const placement = findYouTubePresentationOwnerV2(head.document, rowId, payloadId)!;
    const command: YouTubePresentationCommandV2 = { kind: "edit_youtube_presentation", rowId, payloadId,
      expectedRowVersion: placement.row.version, expectedSequenceVersion: placement.sequence?.version ?? null,
      expectedSlotVersion: placement.slot?.version ?? null, edit };
    const evidence: TrustedYouTubePresentationV2 = { documentId: head.document.id, rowEditRevision: head.document.rowEditRevision ?? 0,
      rowId, payloadId, rowVersion: placement.row.version, sequenceVersion: placement.sequence?.version ?? null,
      slotVersion: placement.slot?.version ?? null, researchClip: placement.researchClip,
      frameBinding: placement.frameBinding!, selectedSourceRange: placement.selectedSourceRange!, capture, template,
      timing: sourceTiming ? { status: "word", sourceTrackRole: "original", sourceBasis: presentationTimeBase({
        ...track, firstFrame: t(1), frameDuration: t(1, 24), frameCount: 108,
        words: [{ tokenId: "a", segmentId: "one", text: "first", startMs: 1100, endMs: 1200 }],
      }, t(0), placement.selectedSourceRange!) } : { status: "unavailable", reason: "missing_clock" } };
    return { expectedRevision: head.revision, expectedDigest: head.digest,
      expectedRowEditRevision: head.document.rowEditRevision ?? 0, clientMutationId: randomUUID(), command, evidence };
  };
  const initial = await service.getDocument(projectId, owner);
  await service.saveYouTubePresentation(projectId, owner, request(initial, first.id, { kind: "set_enabled", enabled: true }));
  const enabled = await service.getDocument(projectId, owner);
  const legacy: YouTubePresentationCommandV2["edit"] = { kind: "set_authored", frames: [{
    id: researchId(982103), first: word, last: word, crop: { x: 0, y: 0, width: 640 }, outgoing: "ease",
  }], groups: [] };
  await service.saveYouTubePresentation(projectId, owner, request(enabled, first.id, legacy));
  const authored = await service.getDocument(projectId, owner);
  // Existing move keeps the same exact source, payload, capture and authored intent.
  const moved = structuredClone(authored.document);
  const state = findYouTubePresentationOwnerV2(authored.document, first.id, payloadId)!.payload.youtubePresentation!;
  slot.payload.youtubePresentation = state;
  moved.activeDraft.blocks = [row];
  await service.putDocument(projectId, owner, { expectedRevision: authored.revision, clientMutationId: randomUUID(), document: moved });
  const onNarration = await service.getDocument(projectId, owner);
  const clear = request(onNarration, row.id, { kind: "set_authored", frames: [], groups: [] });
  await service.saveYouTubePresentation(projectId, owner, clear);
  const cleared = await service.getDocument(projectId, owner);
  const undo = request(cleared, row.id, legacy, false);
  await expect(service.saveYouTubePresentation(projectId, owner, undo)).rejects.toMatchObject({ status: 409 });
  const history = { originalMutationId: clear.clientMutationId, originalCommand: clear.command };
  await service.saveYouTubePresentation(projectId, owner, { ...undo, history });
  const restored = await service.getDocument(projectId, owner);
  expect(findYouTubePresentationOwnerV2(restored.document, row.id, payloadId)?.payload.youtubePresentation).toEqual(state);
  await service.saveYouTubePresentation(projectId, owner, { ...request(restored, row.id, clear.command.edit), history });
  expect(findYouTubePresentationOwnerV2((await service.getDocument(projectId, owner)).document, row.id, payloadId)
    ?.payload.youtubePresentation).toEqual({ ...state, frames: [], groups: [] });
});
