import { createHash, randomUUID } from "node:crypto";

import type { NarrationBlockV2 } from "@vera/contracts/v2";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2";
import { ProjectAuthorizationService, type SqlClient, type SqlPool } from "@vera/project-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProjectDocumentService } from "../src/service.js";
import { documentFor, harness, initialProject } from "./helpers.js";

vi.setConfig({ testTimeout: 45_000 });
const cleanups: Array<() => Promise<void>> = [];
async function setup() {
  const h = await harness();
  cleanups.push(async () => { await h.db.close(); });
  return h;
}
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function narration(): NarrationBlockV2 {
  return {
    type: "narration", id: randomUUID(), orderKey: "a0", text: "Hello",
    tokens: [{ id: randomUUID(), value: "Hello", startOffset: 0, endOffset: 5 }],
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
      id: randomUUID(), kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval", version: 1,
    }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  };
}

describe("project-scoped attributed revision history", () => {
  it("lists genesis through multiple attributed writers with stable descending cursor pages and restart", async () => {
    const { service, auth, pool, owner, editor, viewer } = await setup();
    const initial = initialProject();
    const genesis = await service.createProject(owner, initial);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(initial.projectId, owner, viewer.principalId, "viewer");
    const firstId = randomUUID();
    const secondId = randomUUID();
    const first = await service.putDocument(initial.projectId, editor, {
      expectedRevision: 0, clientMutationId: firstId,
      document: { ...initial.document, title: "Editor update" },
    });
    const second = await service.putDocument(initial.projectId, owner, {
      expectedRevision: 1, clientMutationId: secondId,
      document: { ...initial.document, title: "Producer update" },
    });
    const reopened = new ProjectDocumentService(pool, new ProjectAuthorizationService(pool));
    const all = await reopened.listDocumentRevisions(initial.projectId, viewer);
    expect(all.nextBeforeRevision).toBeNull();
    expect(all.revisions.map((row) => row.revision)).toEqual([2, 1, 0]);
    expect(all.revisions.map((row) => row.expectedRevision)).toEqual([1, 0, null]);
    expect(all.revisions.map((row) => row.actorId)).toEqual([
      owner.principalId, editor.principalId, owner.principalId,
    ]);
    expect(all.revisions.map((row) => row.clientMutationId)).toEqual([
      secondId, firstId, initial.clientRequestId,
    ]);
    expect(all.revisions.map((row) => row.digest)).toEqual([
      second.digest, first.digest, genesis.documentDigest,
    ]);
    for (const entry of all.revisions) {
      expect(entry.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/u);
      expect(entry.restoreOrigin).toBeNull();
    }
    const pages = [];
    let beforeRevision: number | undefined;
    for (let i = 0; i < 3; i++) {
      const page = await service.listDocumentRevisions(initial.projectId, viewer,
        { limit: 1, ...(beforeRevision === undefined ? {} : { beforeRevision }) });
      pages.push(page);
      beforeRevision = page.nextBeforeRevision ?? undefined;
    }
    expect(pages.map((page) => page.revisions[0]?.revision)).toEqual([2, 1, 0]);
    expect(pages.map((page) => page.nextBeforeRevision)).toEqual([2, 1, null]);
    expect(pages.flatMap(page => page.revisions)).toEqual(all.revisions);
    expect((await service.listDocumentRevisions(initial.projectId, viewer,
      { beforeRevision: 0 })).revisions).toEqual([]);
    const historic = await reopened.getDocumentRevision(initial.projectId, viewer, 1);
    expect(historic.document.title).toBe("Editor update");
    expect(all.revisions[1]).toEqual({ ...historic.attribution, changeSummary: "Updated script title" });
    expect(historic.attribution).not.toHaveProperty("changeSummary");
    expect((await reopened.getDocumentRevision(initial.projectId, viewer, 0)).document)
      .toEqual(initial.document);
    expect((await reopened.getDocument(initial.projectId, viewer)).revision).toBe(2);
  });

  it("summarizes adjacent verified revisions across a one-row page boundary", async () => {
    const { service, owner } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    await service.putDocument(initial.projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...initial.document, title: "Changed title" },
    });
    const page = await service.listDocumentRevisions(initial.projectId, owner, { limit: 1 });
    expect(page.revisions[0]).toMatchObject({ changeSummary: "Updated script title" });
    expect(page.nextBeforeRevision).toBe(1);
    const genesis = await service.listDocumentRevisions(initial.projectId, owner, { beforeRevision: 1 });
    expect(genesis.revisions[0]).toMatchObject({ changeSummary: "Created script" });
    const detail = await service.getDocumentRevision(initial.projectId, owner, 1);
    expect(detail.attribution).not.toHaveProperty("changeSummary");
  });

  it("refuses a missing, nonadjacent or foreign-document lookahead predecessor", async () => {
    const { service, pool, owner } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    for (let expectedRevision = 0; expectedRevision < 2; expectedRevision++) {
      await service.putDocument(initial.projectId, owner, {
        expectedRevision, clientMutationId: randomUUID(),
        document: { ...initial.document, title: "Title " + expectedRevision },
      });
    }
    const foreignId = randomUUID();
    const foreignJson = JSON.stringify({ ...initial.document, id: foreignId });
    const foreignDigest = "sha256:" + createHash("sha256").update(foreignJson).digest("hex");
    const alterations: Array<(rows: Record<string, unknown>[]) => Record<string, unknown>[]> = [
      rows => rows.slice(0, 1),
      rows => [rows[0]!, { ...rows[1]!, revision: "0", expected_revision: null }],
      rows => [rows[0]!, { ...rows[1]!, document_id: foreignId, document_json: foreignJson, content_digest: foreignDigest }],
      rows => [rows[0]!, { ...rows[1]!, content_digest: "sha256:" + "0".repeat(64) }],
    ];
    for (const alter of alterations) {
      const forgedPool: SqlPool = { connect: async () => {
        const real = await pool.connect();
        return {
          query: async <T>(sql: string, args?: readonly unknown[]) => {
            const result = await real.query<T>(sql, args);
            if (!sql.includes("FROM stt_document_revisions r")) return result;
            return { rows: alter(result.rows as Record<string, unknown>[]) as T[] };
          },
          release: () => { real.release?.(); },
        } satisfies SqlClient;
      } };
      const corrupt = new ProjectDocumentService(forgedPool, new ProjectAuthorizationService(forgedPool));
      await expect(corrupt.listDocumentRevisions(initial.projectId, owner, { limit: 1 }))
        .rejects.toMatchObject({ status: 503 });
    }
    expect((await service.listDocumentRevisions(initial.projectId, owner, { limit: 1 })).revisions[0])
      .toMatchObject({ changeSummary: "Updated script title" });
  });

  it("enriches only requested project actors and tolerates absent or invalid names", async () => {
    const { service, owner, editor, viewer, pool, auth } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(initial.projectId, owner, viewer.principalId, "viewer");
    await service.putDocument(initial.projectId, editor, {
      expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...initial.document, title: "Changed title" },
    });
    const lookup = vi.fn((projectId: string, actors: readonly string[]) => {
      expect(projectId).toBe(initial.projectId);
      expect(actors).toEqual([editor.principalId, owner.principalId]);
      return new Map([[editor.principalId, "Mira"], [owner.principalId, owner.principalId],
        [viewer.principalId, "Not a writer"]]);
    });
    const enriched = new ProjectDocumentService(pool, auth, undefined, undefined, lookup);
    const page = await enriched.listDocumentRevisions(initial.projectId, viewer);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(page.revisions.map(row => row.actorDisplayName)).toEqual(["Mira", undefined]);
    expect((await enriched.getDocumentRevision(initial.projectId, viewer, 1)).attribution)
      .not.toHaveProperty("actorDisplayName");
    const foreign = initialProject();
    await service.createProject(owner, foreign);
    await expect(enriched.listDocumentRevisions(foreign.projectId, viewer)).rejects.toMatchObject({ status: 403 });
    expect(lookup).toHaveBeenCalledTimes(1);
    const failing = new ProjectDocumentService(pool, auth, undefined, undefined, () => { throw new Error("Unavailable"); });
    expect(await failing.listDocumentRevisions(initial.projectId, viewer))
      .toEqual(await service.listDocumentRevisions(initial.projectId, viewer));
  });

  it("looks up only displayed verified actors, tolerates directory failures and preserves authorization", async () => {
    const { service, owner, editor, viewer, pool, auth } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(initial.projectId, owner, viewer.principalId, "viewer");
    const saved = await service.putDocument(initial.projectId, editor, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: { ...initial.document, title: "Peer update" },
    });
    const lookup = vi.fn((issuer: string, subject: string) => {
      if (issuer !== "https://trusted.suite.test") return undefined;
      if (subject === "owner") throw new Error("directory unavailable");
      return subject === "editor" ? "Editor Example" : "Unrelated Viewer";
    });
    const namedAuth = new ProjectAuthorizationService(pool, {
      authenticate: () => Promise.resolve({ issuer: "https://trusted.suite.test", subject: "viewer" }),
      displayNameFor: lookup,
    });
    const named = new ProjectDocumentService(pool, namedAuth);
    const page = await named.listDocumentRevisions(initial.projectId, viewer, { limit: 1 });
    expect(page.revisions[0]).toMatchObject({ actorId: editor.principalId, actorDisplayName: "Editor Example", digest: saved.digest });
    expect(lookup.mock.calls).toEqual([["https://trusted.suite.test", "editor"]]);
    const genesis = await named.listDocumentRevisions(initial.projectId, viewer, { beforeRevision: 1 });
    expect(genesis.revisions[0]).not.toHaveProperty("actorDisplayName");
    expect(genesis.revisions[0]?.actorId).toBe(owner.principalId);
    const calls = lookup.mock.calls.length;
    await expect(named.listDocumentRevisions(randomUUID(), viewer)).rejects.toMatchObject({ status: 403 });
    expect(lookup).toHaveBeenCalledTimes(calls);
    const overridden = new ProjectDocumentService(pool, namedAuth, undefined, undefined,
      () => new Map([[editor.principalId, "Synthetic Override"]]));
    expect((await overridden.listDocumentRevisions(initial.projectId, viewer)).revisions[0]?.actorDisplayName)
      .toBe("Synthetic Override");
    expect(lookup).toHaveBeenCalledTimes(calls);
  });

  it("compares two authorized, checked saved snapshots, not caller-supplied JSON", async () => {
    const { service, owner } = await setup();
    const projectId = randomUUID();
    const initial = { projectId, clientRequestId: randomUUID(), title: "Demo",
      document: { ...documentFor(projectId), activeDraft: { blocks: [narration()], supportingItems: [] } } };
    await service.createProject(owner, initial);
    const original = initial.document.activeDraft.blocks[0]!;
    if (original.type !== "narration") throw new Error("Expected narration fixture");
    const updated = { ...original, text: "Hi", tokens: [
      { ...original.tokens[0]!, value: "Hi", endOffset: 2 },
    ], version: 2 };
    await service.putDocument(projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...initial.document, title: "Changed", activeDraft: {
        blocks: [updated], supportingItems: [],
      } },
    });
    const diff = await service.compareDocumentRevisions(projectId, owner, 0, 1);
    expect(diff.from.revision).toBe(0);
    expect(diff.to.revision).toBe(1);
    expect(diff.totalChanges).toBe(2);
    expect(diff.truncated).toBe(false);
    expect(diff.changes).toEqual([
      { surface: "document", entityId: initial.document.id, kind: "modified", fields: ["title"] },
      { surface: "draft_block", entityId: original.id, kind: "modified", fields: ["text", "tokens", "version"] },
    ]);
    expect((await service.compareDocumentRevisions(projectId, owner, 1, 1)).changes).toEqual([]);
    expect((await service.compareDocumentRevisions(projectId, owner, 1, 0)).changes)
      .toEqual(diff.changes);
    await expect(service.compareDocumentRevisions(projectId, owner, 0, 100))
      .rejects.toMatchObject({ status: 404 });
  });

  it("summarizes an actual row text edit using the old bounded excerpt", async () => {
    const { service, owner } = await setup();
    const initial = initialProject();
    const original = narration();
    initial.document.activeDraft.blocks = [original];
    await service.createProject(owner, initial);
    await service.putDocument(initial.projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...initial.document, activeDraft: { supportingItems: [], blocks: [
        { ...original, text: "Hi", tokens: [{ ...original.tokens[0]!, value: "Hi", endOffset: 2 }], version: 2 },
      ] } },
    });
    expect((await service.listDocumentRevisions(initial.projectId, owner, { limit: 1 })).revisions[0])
      .toMatchObject({ changeSummary: "Edited “Hello”" });
  });

  it("lists the full family emoji in a persisted narration edit summary", async () => {
    const { service, owner } = await setup();
    const initial = initialProject();
    const original = narration();
    initial.document.activeDraft.blocks = [original];
    await service.createProject(owner, initial);
    const text = "Meet the family 👨‍👩‍👧‍👦 today";
    const first = applyRowEditV2(initial.document, 0, {
      kind: "edit_narration_text", rowId: original.id, startOffset: 0,
      endOffset: original.text.length, insertedText: text, editId: randomUUID(),
    });
    expect(first.ok).toBe(true);
    await service.putDocument(initial.projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: first.document,
    });
    const second = applyRowEditV2(first.document, first.document.rowEditRevision ?? 0, {
      kind: "edit_narration_text", rowId: original.id, startOffset: text.length - 5,
      endOffset: text.length, insertedText: "tomorrow", editId: randomUUID(),
    });
    expect(second.ok).toBe(true);
    const saved = await service.putDocument(initial.projectId, owner, {
      expectedRevision: 1, clientMutationId: randomUUID(), document: second.document,
    });
    const listed = await service.listDocumentRevisions(initial.projectId, owner, { limit: 1 });
    expect(listed.revisions[0]).toMatchObject({
      revision: 2, digest: saved.digest, changeSummary: "Edited “" + text + "”",
    });
  });

  it("reports a saved move_rows edit even when the persisted order keys do not change", async () => {
    const { service, owner } = await setup();
    const initial = initialProject();
    const a = { ...narration(), orderKey: "a" };
    const b = { ...narration(), orderKey: "b" };
    const c = { ...narration(), orderKey: "c" };
    initial.document.activeDraft.blocks = [a, b, c];
    await service.createProject(owner, initial);
    const moved = applyRowEditV2(initial.document, 0, {
      kind: "move_rows", rowIds: [a.id],
      destination: { sectionId: null, afterRowId: b.id, beforeRowId: c.id },
    });
    expect(moved.ok).toBe(true);
    expect(moved.document.activeDraft.blocks.map(({ id, orderKey }) => [id, orderKey]))
      .toEqual([[b.id, "b"], [a.id, "a"], [c.id, "c"]]);
    await service.putDocument(initial.projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: moved.document,
    });
    const diff = await service.compareDocumentRevisions(initial.projectId, owner, 0, 1);
    const expected = [a.id, b.id].sort().map((entityId) => ({
      surface: "draft_block", entityId, kind: "reordered", fields: ["order"],
    }));
    expect(diff.totalChanges).toBe(2);
    expect(diff.changes).toEqual(expected);
    expect((await service.listDocumentRevisions(initial.projectId, owner, { limit: 1 })).revisions[0])
      .toMatchObject({ changeSummary: "Reordered rows" });
    expect((await service.compareDocumentRevisions(initial.projectId, owner, 1, 0)).changes)
      .toEqual(expected);
  });

  it("reports exact total and stable first 200 changes when the semantic response is bounded", async () => {
    const { service, owner } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    const items = Array.from({ length: 205 }, (_, index) => ({
      id: randomUUID(), version: 1, orderKey: String(index), role: "citation" as const,
      content: `Source ${index}`, placement: { kind: "unplaced" as const, reason: "Not anchored" },
    }));
    await service.putDocument(initial.projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...initial.document, activeDraft: { blocks: [], supportingItems: items } },
    });
    const result = await service.compareDocumentRevisions(initial.projectId, owner, 0, 1);
    expect(result.totalChanges).toBe(205);
    expect(result.truncated).toBe(true);
    expect(result.changes).toHaveLength(200);
    expect(result.changes.map((change) => change.entityId))
      .toEqual(items.map((item) => item.id).sort().slice(0, 200));
  });

  it("fails closed on foreign or revoked membership and validates all revision selectors", async () => {
    const { auth, service, owner, editor, viewer, db } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(initial.projectId, owner, viewer.principalId, "viewer");
    expect((await service.listDocumentRevisions(initial.projectId, viewer)).revisions).toHaveLength(1);
    const foreign = initialProject();
    await service.createProject(editor, foreign);
    await expect(service.listDocumentRevisions(foreign.projectId, owner)).rejects.toMatchObject({ status: 403 });
    await expect(service.getDocumentRevision(foreign.projectId, owner, 0))
      .rejects.toMatchObject({ status: 403 });
    await expect(service.compareDocumentRevisions(foreign.projectId, owner, 0, 0))
      .rejects.toMatchObject({ status: 403 });
    await expect(service.listDocumentRevisions(randomUUID(), owner)).rejects.toMatchObject({ status: 403 });
    await expect(service.getDocumentRevision(initial.projectId, owner, 50))
      .rejects.toMatchObject({ status: 404 });
    for (const limit of [0, -1, 1.5, 101, NaN, "20"] as unknown[]) {
      await expect(service.listDocumentRevisions(initial.projectId, owner, { limit: limit as number }))
        .rejects.toMatchObject({ status: 400 });
    }
    await expect(service.listDocumentRevisions(initial.projectId, owner, { beforeRevision: -1 }))
      .rejects.toMatchObject({ status: 400 });
    await expect(service.getDocumentRevision(initial.projectId, owner, Number.MAX_SAFE_INTEGER + 1))
      .rejects.toMatchObject({ status: 400 });
    await expect(service.compareDocumentRevisions(initial.projectId, owner, -1, 0))
      .rejects.toMatchObject({ status: 400 });
    await auth.changeMembership(initial.projectId, owner, viewer.principalId, null);
    await expect(service.listDocumentRevisions(initial.projectId, viewer)).rejects.toMatchObject({ status: 403 });
    await expect(service.getDocumentRevision(initial.projectId, viewer, 0))
      .rejects.toMatchObject({ status: 403 });
    await expect(service.compareDocumentRevisions(initial.projectId, viewer, 0, 0))
      .rejects.toMatchObject({ status: 403 });
    await db.query("UPDATE vera_identity_actors SET disabled_at=now() WHERE id=$1", [editor.principalId]);
    await expect(service.listDocumentRevisions(initial.projectId, editor)).rejects.toMatchObject({ status: 403 });
  });

  it("detects digest, typed-body and identity corruption without returning historical bytes", async () => {
    const { service, auth, pool, owner } = await setup();
    const initial = initialProject();
    await service.createProject(owner, initial);
    const forged = (change: Record<string, unknown>): ProjectDocumentService => {
      const forgedPool: SqlPool = { connect: async () => {
        const real = await pool.connect();
        return {
          query: async <T>(sql: string, args?: readonly unknown[]) => {
            const result = await real.query<T>(sql, args);
            if (!sql.includes("FROM stt_document_revisions r")) return result;
            return { rows: result.rows.map((row) => ({ ...(row as object), ...change }) as T) };
          },
          release: () => { real.release?.(); },
        } satisfies SqlClient;
      } };
      return new ProjectDocumentService(forgedPool, new ProjectAuthorizationService(forgedPool));
    };
    for (const change of [
      { content_digest: `sha256:${"0".repeat(64)}` },
      { document_json: "{}" },
      { document_json: JSON.stringify({ ...initial.document, id: randomUUID() }) },
      { expected_revision: "100" },
    ]) {
      const corrupt = forged(change);
      await expect(corrupt.getDocumentRevision(initial.projectId, owner, 0))
        .rejects.toMatchObject({ status: 503 });
      await expect(corrupt.listDocumentRevisions(initial.projectId, owner))
        .rejects.toMatchObject({ status: 503 });
      await expect(corrupt.compareDocumentRevisions(initial.projectId, owner, 0, 0))
        .rejects.toMatchObject({ status: 503 });
    }
    expect((await service.listDocumentRevisions(initial.projectId, owner)).revisions).toHaveLength(1);
    expect((await new ProjectDocumentService(pool, auth)
      .getDocumentRevision(initial.projectId, owner, 0)).document).toEqual(initial.document);
  });
});
