import { randomUUID } from "node:crypto";

import { applyRowEditV2, type RowEditCommandV2 } from "@vera/contracts/authoring-v2-rows";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import type { SuiteIdentityPort } from "@vera/project-authorization";
import { expect, it } from "vitest";

import { createProjectApiHandler } from "../src/api.js";
import { compareDocuments } from "../src/semantic-diff.js";
import type { DocumentComparisonView } from "../src/service.js";
import { harness, initialProject } from "./helpers.js";

const identity: SuiteIdentityPort = {
  authenticate: (request) => {
    const subject = request.headers.get("X-Test-Suite-Identity");
    return subject
      ? Promise.resolve({ issuer: "https://trusted.suite.test", subject })
      : Promise.reject(new Error("unverified"));
  },
};

function row(index: number): NarrationBlockV2 {
  return {
    type: "narration", id: randomUUID(), orderKey: String(index), text: "Hello world",
    tokens: [
      { id: randomUUID(), value: "Hello", startOffset: 0, endOffset: 5 },
      { id: randomUUID(), value: "world", startOffset: 6, endOffset: 11 },
    ],
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
      id: randomUUID(), kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval", version: 1,
    }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  };
}

function apply(before: ScriptDocumentV2, command: RowEditCommandV2): ScriptDocumentV2 {
  const result = applyRowEditV2(before, before.rowEditRevision ?? 0, command);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  return result.document;
}

function comparePath(projectId: string, from: number, to: number, detail = "&detail=structured") {
  return `/${projectId}/history/compare?fromRevision=${from}&toRevision=${to}${detail}`;
}

function request(path: string, actor = "viewer") {
  return new Request("https://local.stt.test/v1/projects" + path, {
    headers: { "X-Test-Suite-Identity": actor },
  });
}

async function comparison(response: Response): Promise<DocumentComparisonView> {
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return await response.json() as DocumentComparisonView;
}

it("compares saved checkpoints against the same head, with structured changes and unchanged legacy reads", async () => {
  const { db, auth, service, owner, editor, viewer } = await harness();
  try {
    const api = createProjectApiHandler({ identity, authorization: auth, documents: service });
    const initial = initialProject();
    const projectId = initial.projectId;
    const a = row(1), b = row(2), c = row(3), d = row(4);
    initial.document.activeDraft.blocks = [a, b, c, d];
    await service.createProject(owner, initial);
    await auth.changeMembership(projectId, owner, viewer.principalId, "viewer");
    const checkpoint = (sourceRevision: number) => service.createCheckpoint(projectId, owner, {
      sourceRevision, checkpointId: randomUUID(), clientMutationId: randomUUID(), name: `Saved ${sourceRevision}`,
    });
    const save = (expectedRevision: number, document: ScriptDocumentV2) =>
      service.putDocument(projectId, owner, { expectedRevision, clientMutationId: randomUUID(), document });
    const first = await checkpoint(0);
    const bundleId = randomUUID(), addedId = randomUUID();
    let mixed = apply(initial.document, { kind: "edit_narration_text", rowId: a.id,
      startOffset: 6, endOffset: 11, insertedText: "reader", editId: randomUUID() });
    // Finish Draft edits before capturing the Stash bundle's restore gap.
    // Deleting c after stashing b would invalidate that saved boundary.
    mixed = apply(mixed, { kind: "delete_rows", rowIds: [c.id] });
    mixed = apply(mixed, { kind: "split_row", rowId: d.id, newRowId: addedId,
      at: { beforeTokenId: d.tokens[1]!.id } });
    mixed = apply(mixed, { kind: "stash_rows", rowIds: [b.id], bundleId });
    await save(0, mixed);
    const second = await checkpoint(1);
    const restored = apply(mixed, { kind: "restore_stash", bundleId,
      destination: { sectionId: null, afterRowId: addedId, beforeRowId: null } });
    const saved = await save(1, restored);
    const head = await service.getDocument(projectId, viewer);
    const history = await service.listDocumentRevisions(projectId, viewer);
    const checkpoints = await service.listCheckpoints(projectId, viewer);
    const snapshots = [await service.getDocumentRevision(projectId, viewer, 0),
      await service.getDocumentRevision(projectId, viewer, 1),
      await service.getDocumentRevision(projectId, viewer, 2)];
    const compare = async (from: number, to: number) =>
      await comparison(await api(request(comparePath(projectId, from, to))));

    const mixedResult = await compare(first.sourceRevision, second.sourceRevision);
    const changes = mixedResult.structured!;
    expect(changes.truncated).toBe(false);
    expect(changes.totalChanges).toBe(changes.changes.length);
    const find = (id: string) => changes.changes.find(change => change.entityId === id);
    expect(find(a.id)).toMatchObject({ surface: "row", kinds: ["edited"], fields: ["text", "tokens"],
      before: { content: { text: "Hello world" } }, after: { content: { text: "Hello reader" } } });
    expect(find(b.id)?.kinds).toContain("moved");
    expect(find(b.id)?.kinds).not.toContain("removed");
    expect(find(b.id)?.kinds).not.toContain("added");
    expect(find(b.id)).toMatchObject({ before: { area: "draft", parentId: null },
      after: { area: "stash", parentId: null } });
    expect(find(c.id)).toMatchObject({ surface: "row", kinds: ["removed"], after: null });
    expect(find(addedId)).toMatchObject({ surface: "row", kinds: ["added"], before: null });

    const firstToHead = await compare(first.sourceRevision, head.revision);
    const secondToHead = await compare(second.sourceRevision, head.revision);
    expect(firstToHead.from).toEqual(snapshots[0]!.attribution);
    expect(secondToHead.from).toEqual(snapshots[1]!.attribution);
    expect(firstToHead.from.digest).toBe(first.sourceDigest);
    expect(secondToHead.from.digest).toBe(second.sourceDigest);
    expect(firstToHead.to).toEqual(snapshots[2]!.attribution);
    expect(secondToHead.to).toEqual(firstToHead.to);
    expect(secondToHead.to.digest).toBe(saved.digest);
    expect(firstToHead.structured).not.toEqual(secondToHead.structured);
    const returned = secondToHead.structured!.changes.find(change => change.entityId === b.id);
    expect(returned?.kinds).toContain("moved");
    expect(returned?.kinds).not.toContain("removed");
    expect(returned?.kinds).not.toContain("added");
    expect(returned).toMatchObject({ before: { area: "stash", parentId: null },
      after: { area: "draft", parentId: null } });
    expect(await service.compareDocumentRevisions(projectId, viewer, 1, 2, "structured")).toEqual(secondToHead);
    expect(await compare(1, 2)).toEqual(secondToHead);
    const same = await compare(2, 2);
    expect(same.from).toEqual(snapshots[2]!.attribution);
    expect(same.from).toEqual(same.to);
    expect(same.changes).toEqual([]);
    expect(same.totalChanges).toBe(0);
    expect(same.truncated).toBe(false);
    expect(same.structured).toEqual({ changes: [], totalChanges: 0, truncated: false });

    // Reconstruct the complete legacy response from the unchanged legacy comparator
    // and independently retrieved saved revision attribution (no optional key).
    const legacyChanges = compareDocuments(snapshots[0]!.document, snapshots[1]!.document);
    const legacy = { projectId, from: snapshots[0]!.attribution, to: snapshots[1]!.attribution,
      changes: legacyChanges, totalChanges: legacyChanges.length, truncated: false };
    const plain = await comparison(await api(request(comparePath(projectId, 0, 1, ""))));
    expect(plain).toEqual(legacy);
    expect(Object.hasOwn(plain, "structured")).toBe(false);
    expect(mixedResult).toEqual({ ...legacy, structured: changes });
    expect(await service.compareDocumentRevisions(projectId, viewer, 0, 1)).toEqual(legacy);

    for (const [from, to] of [[0, 99], [99, 2]] as const) {
      const denied = await api(request(comparePath(projectId, from, to)));
      expect(denied.status).toBe(404);
      expect(await denied.json()).toEqual({ error: "not_found" });
      await expect(service.compareDocumentRevisions(projectId, viewer, from, to, "structured"))
        .rejects.toMatchObject({ status: 404, code: "not_found" });
    }
    const unauthorized = await api(request(comparePath(projectId, 0, 2), "editor"));
    expect(unauthorized.status).toBe(403);
    expect(await unauthorized.json()).toEqual({ error: "action_not_allowed" });
    await expect(service.compareDocumentRevisions(projectId, editor, 0, 2, "structured"))
      .rejects.toMatchObject({ status: 403, code: "action_not_allowed" });
    for (const query of ["&detail=summary", "&detail=", "&detail=structured&detail=structured"]) {
      const refused = await api(request(comparePath(projectId, 0, 2, query)));
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({ error: "invalid_request" });
    }

    expect(await service.getDocument(projectId, viewer)).toEqual(head);
    expect(await service.listDocumentRevisions(projectId, viewer)).toEqual(history);
    expect(await service.listCheckpoints(projectId, viewer)).toEqual(checkpoints);
    for (const snapshot of snapshots) {
      expect(await service.getDocumentRevision(projectId, viewer, snapshot.revision)).toEqual(snapshot);
    }
  } finally {
    await db.close();
  }
}, 90_000);

it("does not spend the structured change budget on rows below a new divider", async () => {
  const { db, auth, service, owner } = await harness();
  try {
    const api = createProjectApiHandler({ identity, authorization: auth, documents: service });
    const initial = initialProject();
    const projectId = initial.projectId;
    const sectionId = randomUUID(), dividerId = randomUUID();
    const rows = Array.from({ length: 250 }, (_, i) => row(i));
    const [a, b] = rows;
    const last = rows.at(-1)!;
    initial.document.activeDraft.blocks = [
      { type: "section", id: sectionId, title: "Original", orderKey: "section", version: 1 },
      ...rows,
    ];
    await service.createProject(owner, initial);
    const split = apply(initial.document, { kind: "create_section", sectionId: dividerId,
      title: "New section", destination: {
        sectionId, afterRowId: a!.id, beforeRowId: b!.id,
      } });
    await service.putDocument(projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: split,
    });
    const edited = apply(split, { kind: "edit_narration_text", rowId: last.id,
      startOffset: 6, endOffset: 11, insertedText: "reader", editId: randomUUID() });
    await service.putDocument(projectId, owner, {
      expectedRevision: 1, clientMutationId: randomUUID(), document: edited,
    });
    const merged = apply(edited, { kind: "delete_section_break", sectionId: dividerId });
    await service.putDocument(projectId, owner, {
      expectedRevision: 2, clientMutationId: randomUUID(), document: merged,
    });
    const compare = async (from: number, to: number) =>
      await comparison(await api(request(comparePath(projectId, from, to), "owner")));
    const forward = await compare(0, 1);
    expect(forward.structured).toMatchObject({
      totalChanges: 1, truncated: false,
      changes: [{ surface: "section", entityId: dividerId, kinds: ["added"] }],
    });
    expect(forward.structured?.changes).toHaveLength(1);
    const backward = await compare(1, 0);
    expect(backward.structured).toMatchObject({
      totalChanges: 1, truncated: false,
      changes: [{ surface: "section", entityId: dividerId, kinds: ["removed"] }],
    });
    expect(backward.structured?.changes).toHaveLength(1);
    const mixed = await compare(0, 2);
    expect(mixed.structured).toMatchObject({
      totalChanges: 2, truncated: false,
      changes: [
        { surface: "section", entityId: dividerId, kinds: ["added"] },
        { surface: "row", entityId: last.id, kinds: ["edited"], fields: ["text", "tokens"],
          before: { parentId: sectionId, content: { text: "Hello world" } },
          after: { parentId: dividerId, content: { text: "Hello reader" } } },
      ],
    });
    expect(mixed.structured?.changes).toHaveLength(2);
    const deleted = await compare(2, 3);
    expect(deleted.structured).toMatchObject({
      totalChanges: 1, truncated: false,
      changes: [{ surface: "section", entityId: dividerId, kinds: ["removed"], after: null }],
    });
    expect(deleted.structured?.changes).toHaveLength(1);
    const old = await service.getDocumentRevision(projectId, owner, 0);
    const head = await service.getDocumentRevision(projectId, owner, 2);
    expect(mixed.from).toEqual(old.attribution);
    expect(mixed.to).toEqual(head.attribution);
    const legacy = compareDocuments(old.document, head.document);
    const plain = await comparison(await api(request(comparePath(projectId, 0, 2, ""), "owner")));
    expect(plain).toEqual({ projectId, from: old.attribution, to: head.attribution,
      changes: legacy.slice(0, 200), totalChanges: legacy.length, truncated: legacy.length > 200 });
    expect(mixed).toEqual({ ...plain, structured: mixed.structured });
  } finally {
    await db.close();
  }
}, 90_000);

it("caps the structured result at 200 while counting every change in a 300-row saved document", async () => {
  const { db, auth, service, owner } = await harness();
  try {
    const api = createProjectApiHandler({ identity, authorization: auth, documents: service });
    const initial = initialProject();
    const rows = Array.from({ length: 300 }, (_, i) => row(i));
    initial.document.activeDraft.blocks = rows;
    await service.createProject(owner, initial);
    const edited: ScriptDocumentV2 = { ...initial.document, activeDraft: {
      ...initial.document.activeDraft, blocks: rows.map(original => ({
        ...original, text: "Hello reader", version: 2, tokens: [
          original.tokens[0]!, { ...original.tokens[1]!, value: "reader", endOffset: 12 },
        ],
      })),
    } };
    await service.putDocument(initial.projectId, owner, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: edited,
    });
    const start = performance.now();
    const result = await comparison(await api(request(comparePath(initial.projectId, 0, 1), "owner")));
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(2000);
    expect(result.structured?.totalChanges).toBe(300);
    expect(result.structured?.truncated).toBe(true);
    expect(result.structured?.changes).toHaveLength(200);
    expect(result.structured?.changes.map(change => change.entityId)).toEqual(rows.slice(0, 200).map(r => r.id));
    expect(result.structured?.changes.every(change =>
      change.surface === "row" && change.kinds.length === 1 && change.kinds[0] === "edited")).toBe(true);
    expect(result.totalChanges).toBe(300);
    expect(result.changes).toHaveLength(200);
    expect(result.truncated).toBe(true);
  } finally {
    await db.close();
  }
}, 90_000);
