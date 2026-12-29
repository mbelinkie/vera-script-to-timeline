import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { EV24_QUOTE_REVISION, selectNewQuoteTemplatePin, type SelectableQuoteTemplate } from "@vera/contracts/quote-template-profile";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { placeResearchQuoteV2, applyRowEditV2, withResearchClipUseRangeV2, type TableHighlightCommandV2 } from "@vera/contracts/authoring-v2";
import type { SuiteIdentityPort } from "@vera/project-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createProjectApiHandler, MAX_PROJECT_API_BODY_BYTES, MAX_SCRIPT_SAVE_BODY_BYTES } from "../src/api.js";
import { PROJECT_SETTINGS_DEFAULTS, fingerprint, sha256 } from "../src/model.js";
import { ProjectCommentService } from "../src/comments.js";
import { documentFor, extrasDocumentFor, harness, initialProject, longDocumentFor, settingsFor } from "./helpers.js";
import { researchCandidate, researchId, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";
import { singleTable, tableDocument, tableIds, tokenId, twoGroupsTable, wordAnchor } from "../../contracts/test/table-fixtures.js";

/* eslint-disable @typescript-eslint/require-await -- Injected fake suite identity for HTTP tests only. */
vi.setConfig({ testTimeout: 90_000 });
const cleaners: Array<() => Promise<void>> = [];
const base = "https://local.stt.test/v1/projects";

async function body(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json();
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected JSON object");
  return value as Record<string, unknown>;
}

// This is a TEST DOUBLE for a trusted suite adapter, not a production header
// authentication mechanism. Production must inject a verified provider.
const identity: SuiteIdentityPort = {
  authenticate: async (req) => {
    const subject = req.headers.get("X-Test-Suite-Identity");
    if (!subject) throw new Error("unverified");
    return { issuer: "https://trusted.suite.test", subject };
  },
};

function request(path: string, method: string, subject: string, json?: unknown, headers?: Record<string, string>): Request {
  return new Request(base + path, {
    method,
    headers: {
      "X-Test-Suite-Identity": subject,
      ...(json === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(json === undefined ? {} : { body: JSON.stringify(json) }),
  });
}
async function setup(quoteTemplates?: Parameters<typeof harness>[0]) {
  const h = await harness(quoteTemplates);
  cleaners.push(async () => { await h.db.close(); });
  const comments = new ProjectCommentService(h.pool, h.auth);
  return { ...h, comments, api: createProjectApiHandler({ identity, authorization: h.auth,
    documents: h.service, comments }) };
}
afterEach(async () => { for (const cleanup of cleaners.splice(0)) await cleanup(); });

describe("authenticated and bounded project-document API", () => {
  it("persists and reloads an EV24 Table through ordinary document revisions", async () => {
    const { api, owner, service } = await setup();
    const projectId = randomUUID();
    const document = tableDocument();
    document.projectId = projectId;
    const route = `/${projectId}/document`;
    const created = await api(request("", "POST", "owner", {
      projectId, title: document.title, clientRequestId: randomUUID(), document,
    }));
    expect(created.status).toBe(201);
    expect(await body(created)).toMatchObject({ documentRevision: 0 });
    const original = await service.getDocument(projectId, owner);
    expect(original).toMatchObject({ revision: 0, document });
    const firstRevision = await service.getDocumentRevision(projectId, owner, 0);
    expect(firstRevision).toMatchObject({ revision: 0, document, digest: original.digest });

    const edited = structuredClone(original.document);
    const row = edited.activeDraft.blocks[0];
    if (row?.type !== "narration" || !row.overlayEvents[0]?.table) {
      throw new Error("Expected the fixture's Table overlay");
    }
    // Exercise more than a title edit: preserve the pin and save the full
    // two-group rectangle, blank cells, widths and fit settings.
    row.overlayEvents[0].table.values = {
      ...twoGroupsTable(), title: "Edited voting split", tableTextSize: 48,
    };
    const saved = await api(request(route, "PUT", "owner", {
      expectedRevision: 0, clientMutationId: randomUUID(), document: edited,
    }));
    expect(saved.status).toBe(200);
    const reloaded = await service.getDocument(projectId, owner);
    expect(reloaded.revision).toBe(1);
    expect(reloaded.document).toEqual(edited);
    expect(await body(saved)).toMatchObject({ revision: 1, digest: reloaded.digest });
    const read = await api(request(route, "GET", "owner"));
    expect(read.status).toBe(200);
    expect(await body(read)).toEqual(reloaded);
    expect(await service.getDocumentRevision(projectId, owner, 0)).toEqual(firstRevision);

    const malformed = structuredClone(edited);
    const malformedRow = malformed.activeDraft.blocks[0];
    if (malformedRow?.type !== "narration" || !malformedRow.overlayEvents[0]?.table) {
      throw new Error("Expected the edited Table overlay");
    }
    // Each row still satisfies the JSON schema; only rectangle semantics fail.
    malformedRow.overlayEvents[0].table.values.tableData[1] = ["ragged"];
    const refused = await api(request(route, "PUT", "owner", {
      expectedRevision: 1, clientMutationId: randomUUID(), document: malformed,
    }));
    expect(refused.status).toBe(400);
    expect(await body(refused)).toEqual({ error: "invalid_request" });
    expect(await service.getDocument(projectId, owner)).toEqual(reloaded);
    expect(await service.getDocumentRevision(projectId, owner, 0)).toEqual(firstRevision);
    expect(await service.getDocumentRevision(projectId, owner, 1))
      .toMatchObject({ revision: 1, document: edited, digest: reloaded.digest });
  });

  it("saves and reloads active, dormant and cleared Table highlight words without rewriting history", async () => {
    const { api, owner, service } = await setup();
    const projectId = randomUUID();
    const document = tableDocument({ ...singleTable(), highlightRows: [] });
    document.projectId = projectId;
    const route = `/${projectId}/document`;
    expect((await api(request("", "POST", "owner", {
      projectId, title: document.title, clientRequestId: randomUUID(), document,
    }))).status).toBe(201);
    let head = await service.getDocument(projectId, owner);
    expect(head).toMatchObject({ revision: 0, document });
    const first = await service.getDocumentRevision(projectId, owner, 0);
    const occurrence = (input: ScriptDocumentV2) => {
      const row = input.activeDraft.blocks[0];
      if (row?.type !== "narration" || !row.overlayEvents[0]?.table) throw new Error("Expected Table");
      return { row, event: row.overlayEvents[0], values: row.overlayEvents[0].table.values };
    };
    const put = (candidate: ScriptDocumentV2, expectedRevision = head.revision, subject = "owner") =>
      api(request(route, "PUT", subject, {
        expectedRevision, clientMutationId: randomUUID(), document: candidate,
      }));
    const steps: Array<{ edit: TableHighlightCommandV2["edit"]; rows: number[]; word?: number }> = [
      { edit: { kind: "set_rows", rows: [5, 2] }, rows: [2, 5] },
      { edit: { kind: "set_word", tokenId: tokenId(2) }, rows: [2, 5], word: 2 },
      { edit: { kind: "set_word", tokenId: tokenId(3) }, rows: [2, 5], word: 3 },
      { edit: { kind: "set_rows", rows: [] }, rows: [], word: 3 },
      { edit: { kind: "set_rows", rows: [2] }, rows: [2], word: 3 },
      { edit: { kind: "clear_word" }, rows: [2] },
    ];
    const history = [first];
    for (const { edit, rows, word } of steps) {
      const { row, event } = occurrence(head.document);
      const result = applyRowEditV2(head.document, head.document.rowEditRevision ?? 0, {
        kind: "edit_table_highlights", rowId: tableIds.row, overlayId: tableIds.overlay,
        expectedRowVersion: row.version, expectedOverlayVersion: event.version, edit,
      });
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      const prior = head;
      const saved = await put(result.document);
      expect(saved.status).toBe(200);
      head = await service.getDocument(projectId, owner);
      expect(head.revision).toBe(prior.revision + 1);
      expect(head.digest).not.toBe(prior.digest);
      expect(head.document).toEqual(result.document);
      expect(await body(saved)).toMatchObject({ revision: head.revision, digest: head.digest });
      const read = await api(request(route, "GET", "owner"));
      expect(read.status).toBe(200);
      expect(await body(read)).toEqual(head);
      const current = occurrence(head.document);
      expect(current.values.highlightRows).toEqual(rows);
      if (word === undefined) expect(current.values).not.toHaveProperty("highlightWord");
      else expect(current.values.highlightWord).toEqual(wordAnchor(word));
      expect(current.event.version).toBe(event.version + 1);
      expect(current.event.timing).toEqual(event.timing);
      expect(current.event.table?.templateRevision).toBe(event.table?.templateRevision);
      history.push(await service.getDocumentRevision(projectId, owner, head.revision));
    }
    // Independently exercise the untrusted PUT boundary, bypassing the command parser.
    const badWord = structuredClone(head.document);
    occurrence(badWord).values.highlightRows = [];
    occurrence(badWord).values.highlightWord = wordAnchor(4);
    const badRows = structuredClone(head.document);
    occurrence(badRows).values.highlightRows = [6];
    const beforeRefusals = await service.listDocumentRevisions(projectId, owner);
    expect(beforeRefusals.revisions.map((revision) => revision.revision)).toEqual([6, 5, 4, 3, 2, 1, 0]);
    for (const invalid of [badWord, badRows]) {
      const refused = await put(invalid);
      expect(refused.status).toBe(400);
      expect(await body(refused)).toEqual({ error: "invalid_request" });
      expect(await service.getDocument(projectId, owner)).toEqual(head);
    }
    const stale = await put(history[2]!.document, 2);
    expect(stale.status).toBe(409);
    expect(await body(stale)).toMatchObject({ error: "version_conflict", currentRevision: head.revision });
    expect((await put(history[2]!.document, head.revision, "viewer")).status).toBe(403);
    expect(await service.getDocument(projectId, owner)).toEqual(head);
    expect(await service.listDocumentRevisions(projectId, owner)).toEqual(beforeRefusals);
    expect(occurrence(history[2]!.document).values.highlightWord).toEqual(wordAnchor(2));
    expect(occurrence(history[4]!.document).values).toMatchObject({
      highlightRows: [], highlightWord: wordAnchor(3),
    });
    for (const [revision, original] of history.entries()) {
      expect(await service.getDocumentRevision(projectId, owner, revision)).toEqual(original);
    }
    const read = await api(request(route, "GET", "owner"));
    expect(read.status).toBe(200);
    expect(await body(read)).toEqual(head);
  });

  it("rejects ordinary PUT source retargets but allows insert, trim, reorder and deletion", async () => {
    const { api, owner, service } = await setup();
    const projectId = randomUUID();
    const document = documentFor(projectId);
    const bound = researchOccurrence(770100, true);
    const pending = researchOccurrence(770200, false);
    document.activeDraft.blocks = [bound, pending];
    expect((await api(request("", "POST", "owner", {
      projectId, document, title: "Frozen Research PUT", clientRequestId: randomUUID(),
    }))).status).toBe(201);
    const route = `/${projectId}/document`;
    const put = (replacement: ScriptDocumentV2, expectedRevision = 0) =>
      api(request(route, "PUT", "owner", { expectedRevision,
        clientMutationId: randomUUID(), document: replacement }));
    const original = await service.getDocument(projectId, owner);
    const checkpointId = randomUUID();
    await service.createCheckpoint(projectId, owner, {
      checkpointId, clientMutationId: randomUUID(), sourceRevision: 0, name: "Original pins",
    });
    const checkpoint = await service.getCheckpoint(projectId, owner, checkpointId);
    for (const [caseIndex, change] of [
      (row: typeof pending) => { row.researchClip!.clipVersion = 4; },
      (row: typeof pending) => { row.researchClip!.englishText = "Silent rewritten transcript"; },
      (row: typeof pending) => { row.researchClip!.clipId = researchId(900010); },
      (row: typeof pending) => { delete row.researchClip; },
      (row: typeof pending) => { row.payload.payloadId = randomUUID(); delete row.researchClip; },
    ].entries()) {
      const replacement = structuredClone(original.document);
      change(replacement.activeDraft.blocks[1] as typeof pending);
      const result = await put(replacement);
      expect(result.status, `Frozen Research guard case ${caseIndex}`).toBe(409);
      expect(await body(result)).toEqual({ error: "version_conflict" });
    }
    const malformed = structuredClone(original.document) as unknown as Record<string, unknown>;
    (malformed.activeDraft as { blocks: Array<Record<string, unknown>> }).blocks[0]!.unknownPinField =
      { researchClip: researchCandidate() };
    expect((await api(request(route, "PUT", "owner", {
      expectedRevision: 0, clientMutationId: randomUUID(), document: malformed,
    }))).status).toBe(400);
    expect(await service.getDocument(projectId, owner)).toEqual(original);

    const trimmed = withResearchClipUseRangeV2(bound, { startFrame: 30, endFrame: 52 });
    const inserted = researchOccurrence(770300, false);
    const legitimate = structuredClone(original.document);
    legitimate.activeDraft.blocks = [pending, inserted, trimmed];
    expect((await put(legitimate)).status).toBe(200);
    const after = await service.getDocument(projectId, owner);
    expect(after.document.activeDraft.blocks).toEqual(legitimate.activeDraft.blocks);
    expect((after.document.activeDraft.blocks[2] as typeof bound).researchClip)
      .toEqual(bound.researchClip);
    expect((after.document.activeDraft.blocks[2] as typeof bound).visualOnlyTiming.selectedSourceRange)
      .toEqual({ startFrame: 30, durationFrames: 22 });
    expect(await service.getDocumentRevision(projectId, owner, 0))
      .toMatchObject({ document: original.document, digest: original.digest });
    expect(await service.getCheckpoint(projectId, owner, checkpointId)).toEqual(checkpoint);
    const deleted = structuredClone(after.document);
    deleted.activeDraft.blocks = [deleted.activeDraft.blocks[1]!];
    expect((await put(deleted, 1)).status).toBe(200);
    expect((await service.getDocument(projectId, owner)).document.activeDraft.blocks)
      .toEqual([inserted]);
    expect(await service.getDocumentRevision(projectId, owner, 0))
      .toMatchObject({ document: original.document, digest: original.digest });
  });
  it("enforces strict Extras HTTP shapes, Editor lease, opaque failures, CAS and idempotent replay", async () => {
    const { api, auth, owner, editor, viewer, service } = await setup();
    const projectId = randomUUID();
    const { document, rowId, sectionId } = extrasDocumentFor(projectId);
    expect((await api(request("", "POST", "owner", {
      projectId, title: "Extras API", clientRequestId: randomUUID(), document,
    }))).status).toBe(201);
    await auth.changeMembership(projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(projectId, owner, viewer.principalId, "viewer");
    const route = `/${projectId}/document/extras-operations`;
    const writeSessionId = await auth.openWriteSession(projectId, editor);
    const operation = { kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID() };
    const mutation = { expectedRevision: 0, clientMutationId: randomUUID(), writeSessionId, operation };
    expect((await api(request(route, "GET", "editor"))).status).toBe(404);
    expect((await api(request(route + "?x=1", "POST", "editor", mutation))).status).toBe(400);
    expect((await api(request(route, "POST", "viewer", mutation))).status).toBe(403);
    expect((await api(request(`/${randomUUID()}/document/extras-operations`, "POST", "editor", mutation))).status)
      .toBe(403);
    expect((await api(request(route, "POST", "editor", {
      ...mutation, writeSessionId: randomUUID(),
    }))).status).toBe(403);
    for (const bad of [
      { ...mutation, role: "producer" },
      { ...mutation, operation: { ...operation, actorId: owner.principalId } },
      { ...mutation, operation: { kind: "delete_rows", rowIds: [rowId] } },
      { ...mutation, operation: { ...operation, rowIds: [rowId, rowId] } },
      { ...mutation, operation: null },
      { ...mutation, expectedRevision: "0" },
      { clientMutationId: randomUUID(), operation },
    ]) {
      const rejected = await api(request(route, "POST", "editor", bad));
      expect(rejected.status).toBe(400);
    }
    expect((await api(request(route, "POST", "editor", mutation, {
      "content-length": String(MAX_PROJECT_API_BODY_BYTES + 1),
    }))).status).toBe(400);
    expect((await api(new Request(base + route, { method: "POST",
      headers: { "content-type": "application/json" }, body: "{invalid" }))).status).toBe(401);
    expect((await api(new Request(base + route, { method: "POST", headers: {
      "content-type": "application/json", "X-Test-Suite-Identity": "editor",
    }, body: "{invalid" }))).status).toBe(400);
    expect((await service.getDocument(projectId, viewer)).revision).toBe(0);

    const written = await api(request(route, "POST", "editor", mutation));
    expect(written.status).toBe(200);
    const receipt = await body(written);
    expect(receipt).toMatchObject({ revision: 1, duplicateDelivery: false });
    expect(await body(await api(request(route, "POST", "editor", mutation))))
      .toMatchObject({ ...receipt, duplicateDelivery: true });
    expect((await api(request(route, "POST", "editor", { ...mutation,
      operation: { ...operation, bundleId: randomUUID() } }))).status).toBe(409);
    const stale = await body(await api(request(route, "POST", "editor", {
      ...mutation, clientMutationId: randomUUID(),
    })));
    expect(stale).toMatchObject({ error: "version_conflict", currentRevision: 1 });
    const refused = await body(await api(request(route, "POST", "editor", {
      ...mutation, expectedRevision: 1, clientMutationId: randomUUID(),
      operation: { kind: "restore_stash", bundleId: operation.bundleId,
        destination: { sectionId, afterRowId: randomUUID(), beforeRowId: null } },
    })));
    expect(refused).toMatchObject({ error: "invalid_request", operationCode: "ROW_DESTINATION_INVALID" });
    const current = await service.getDocument(projectId, viewer);
    expect(current.revision).toBe(1);
    await auth.changeMembership(projectId, owner, editor.principalId, null);
    expect((await api(request(route, "POST", "editor", mutation))).status).toBe(403);
    expect(await service.getDocument(projectId, viewer)).toEqual(current);
  });

  it("serves strict authorized Ideas GET/PUT and atomic Draft promotion with stable replay", async () => {
    const { api, auth, owner, editor, viewer, service } = await setup();
    const initial = initialProject();
    const other = initialProject();
    expect((await api(request("", "POST", "owner", initial))).status).toBe(201);
    expect((await api(request("", "POST", "owner", other))).status).toBe(201);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(initial.projectId, owner, viewer.principalId, "viewer");
    const url = `/${initial.projectId}/ideas`;
    const empty = await api(request(url, "GET", "viewer"));
    expect(empty.status).toBe(200);
    expect(empty.headers.get("cache-control")).toBe("no-store");
    expect(await body(empty)).toMatchObject({ projectId: initial.projectId, ideasRevision: 0,
      ideas: { schemaVersion: "stt-idea-outline/v1", documentId: initial.document.id, items: [] } });
    const idea = { id: randomUUID(), parentId: null, orderKey: "a", text: "  exact\nIdea  ",
      state: "open", linkedDraftBlockIds: [], collapsed: false, version: 1 };
    const put = { expectedIdeasRevision: 0, clientMutationId: randomUUID(),
      ideas: { schemaVersion: "stt-idea-outline/v1", documentId: initial.document.id, items: [idea] } };
    expect((await api(request(url, "PUT", "viewer", put))).status).toBe(403);
    const created = await api(request(url, "PUT", "editor", put));
    expect(created.status).toBe(200);
    expect(await body(created)).toMatchObject({ ideasRevision: 1, duplicateDelivery: false });
    expect(await body(await api(request(url, "PUT", "editor", put))))
      .toMatchObject({ ideasRevision: 1, duplicateDelivery: true });
    expect((await api(request(url, "PUT", "editor", { ...put, ideas: {
      ...put.ideas, items: [{ ...idea, text: "changed" }],
    } }))).status).toBe(409);
    expect((await api(request(url, "PUT", "editor", {
      ...put, clientMutationId: randomUUID(),
    }))).status).toBe(409);
    expect((await api(request(url, "GET", "viewer"))).status).toBe(200);
    expect((await body(await api(request(url, "GET", "viewer")))).ideas)
      .toEqual(put.ideas);

    const promote = { expectedIdeasRevision: 1, expectedRevision: 0,
      clientMutationId: randomUUID(), ideaId: idea.id, draftBlockId: randomUUID(),
      orderKey: "a", destination: { sectionId: null, afterRowId: null, beforeRowId: null } };
    expect((await api(request(url + "/promotions", "POST", "viewer", promote))).status).toBe(403);
    expect((await api(request(url + "/promotions", "POST", "editor", {
      ...promote, expectedRevision: 1,
    }))).status).toBe(409);
    const promoted = await api(request(url + "/promotions", "POST", "editor", promote));
    expect(promoted.status).toBe(200);
    expect(await body(promoted)).toMatchObject({ ideasRevision: 2, documentRevision: 1,
      duplicateDelivery: false });
    expect(await body(await api(request(url + "/promotions", "POST", "editor", promote))))
      .toMatchObject({ ideasRevision: 2, documentRevision: 1, duplicateDelivery: true });
    expect((await api(request(url + "/promotions", "POST", "editor", {
      ...promote, clientMutationId: randomUUID(),
    }))).status).toBe(409);
    const after = await service.getDocument(initial.projectId, owner);
    expect(after.document.activeDraft.blocks).toEqual([{
      type: "note_draft", id: promote.draftBlockId, orderKey: "a", text: idea.text,
      state: "excluded", version: 1,
    }]);
    expect(after.document.ideaOutline).toEqual([]);
    expect((await body(await api(request(url, "GET", "viewer")))).ideas)
      .toMatchObject({ items: [{ ...idea, state: "incorporated", version: 2,
        linkedDraftBlockIds: [promote.draftBlockId] }] });

    // Authentication precedes body decoding, and neither auth nor parsing can be bypassed.
    expect((await api(new Request(base + url, { method: "PUT", headers:
      { "content-type": "application/json" }, body: "{broken" }))).status).toBe(401);
    expect((await api(new Request(base + url + "/promotions", { method: "POST", headers:
      { "content-type": "application/json", "X-Test-Suite-Identity": "editor" },
    body: "{broken" }))).status).toBe(400);
    expect((await api(request(url, "PUT", "editor", { ...put, role: "producer" }))).status).toBe(400);
    expect((await api(request(url + "/promotions", "POST", "editor", {
      ...promote, actorId: editor.principalId,
    }))).status).toBe(400);
    expect((await api(request(url + "/promotions", "POST", "editor", {
      ...promote, destination: { ...promote.destination, role: "producer" },
    }))).status).toBe(400);
    expect((await api(request(url + "/promotions?actorId=x", "POST", "editor", promote))).status).toBe(400);
    expect((await api(request(url + "?includeDraft=true", "GET", "viewer"))).status).toBe(400);
    expect((await api(request(url, "POST", "owner", put))).status).toBe(404);
    expect((await api(request(url + "/promotions", "GET", "owner"))).status).toBe(404);
    expect((await api(request(`/${other.projectId}/ideas`, "GET", "editor"))).status).toBe(403);
    expect((await api(request(`/${other.projectId}/ideas/promotions`, "POST", "editor", promote))).status).toBe(403);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, null);
    expect((await api(request(url, "PUT", "editor", put))).status).toBe(403);
    expect((await api(request(url + "/promotions", "POST", "editor", promote))).status).toBe(403);
  });

  it("exposes trusted attributed history and bounded typed comparisons without relaxing other routes", async () => {
    const { api, auth, owner, editor, viewer } = await setup();
    const initial = initialProject();
    expect((await api(request("", "POST", "owner", initial))).status).toBe(201);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(initial.projectId, owner, viewer.principalId, "viewer");
    const id = "/" + initial.projectId;
    const mutation = { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...initial.document, title: "Second version" } };
    expect((await api(request(id + "/document", "PUT", "editor", mutation))).status).toBe(200);
    const page = await api(request(id + "/history?limit=1", "GET", "viewer"));
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await body(page)).toMatchObject({ nextBeforeRevision: 1,
      revisions: [{ revision: 1, actorId: editor.principalId,
        clientMutationId: mutation.clientMutationId, expectedRevision: 0 }] });
    expect(await body(await api(request(id + "/history?beforeRevision=1", "GET", "viewer"))))
      .toMatchObject({ revisions: [{ revision: 0, expectedRevision: null }],
        nextBeforeRevision: null });
    expect(await body(await api(request(id + "/history/0", "GET", "viewer"))))
      .toMatchObject({ revision: 0, document: initial.document });
    const compared = await body(await api(request(
      id + "/history/compare?fromRevision=0&toRevision=1", "GET", "viewer")));
    expect(compared).toMatchObject({ totalChanges: 1, truncated: false,
      changes: [{ surface: "document", kind: "modified", fields: ["title"] }] });
    expect((await api(request(id + "/history/99", "GET", "viewer"))).status).toBe(404);
    expect((await api(request(id + "/history?limit=101", "GET", "viewer"))).status).toBe(400);
    expect((await api(request(id + "/history?limit=1&limit=2", "GET", "viewer"))).status).toBe(400);
    expect((await api(request(id + "/history?beforeRevision=-1", "GET", "viewer"))).status).toBe(400);
    expect((await api(request(id + "/history?beforeRevision=9007199254740993", "GET", "viewer"))).status).toBe(400);
    expect((await api(request(id + "/history?actorId=" + owner.principalId, "GET", "viewer"))).status).toBe(400);
    expect((await api(request(id + "/history/compare?fromRevision=0", "GET", "viewer"))).status).toBe(400);
    expect((await api(request(id + "/history/0?limit=1", "GET", "viewer"))).status).toBe(400);
    expect((await api(request(id + "/history", "POST", "owner", {}))).status).toBe(404);
    expect((await api(request(id + "/document?limit=1", "GET", "viewer"))).status).toBe(400);
    expect((await api(request("/" + randomUUID() + "/history", "GET", "viewer"))).status).toBe(403);
  });

  it("creates/approves/restores checkpoints via strict HTTP with auth-before-body and foreign-project denial", async () => {
    const { api, auth, owner, editor, viewer } = await setup();
    const project = initialProject();
    const other = initialProject();
    await api(request("", "POST", "owner", project));
    await api(request("", "POST", "owner", other));
    await auth.changeMembership(project.projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(project.projectId, owner, viewer.principalId, "viewer");
    const path = "/" + project.projectId + "/checkpoints";
    const checkpointId = randomUUID();
    const create = { checkpointId, clientMutationId: randomUUID(), name: "First snapshot", sourceRevision: 0 };
    expect((await api(request(path, "POST", "viewer", create))).status).toBe(403);
    const created = await api(request(path, "POST", "editor", create));
    expect(created.status).toBe(201);
    expect((await body(created)).approval).toBeNull();
    expect((await body(await api(request(path, "POST", "editor", create)))).duplicateDelivery).toBe(true);
    expect((await api(request(path, "POST", "editor", {
      ...create, clientMutationId: randomUUID(), name: "FIRST SNAPSHOT",
    }))).status).toBe(409);
    const list = await api(request(path + "?limit=1", "GET", "viewer"));
    expect(await body(list)).toMatchObject({ checkpoints: [{ checkpointId, approval: null }] });
    expect(await body(await api(request(path + "/" + checkpointId, "GET", "viewer"))))
      .toMatchObject({ name: create.name, sourceRevision: 0, document: project.document });
    const approve = { clientMutationId: randomUUID() };
    expect((await api(request(path + "/" + checkpointId + "/approve", "POST", "editor", approve))).status).toBe(403);
    expect((await api(request(path + "/" + checkpointId + "/approve", "POST", "owner", approve))).status).toBe(201);
    expect((await api(request(path + "/" + checkpointId + "/approve", "POST", "owner", approve))).status).toBe(200);
    const mutation = { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...project.document, title: "Changed" } };
    expect((await api(request("/" + project.projectId + "/document", "PUT", "editor", mutation))).status).toBe(200);
    const restore = { expectedRevision: 1, clientMutationId: randomUUID() };
    expect((await api(request(path + "/" + checkpointId + "/restore", "POST", "viewer", restore))).status).toBe(403);
    const first = await api(request(path + "/" + checkpointId + "/restore", "POST", "editor", restore));
    expect(first.status).toBe(200);
    expect(await body(first)).toMatchObject({ revision: 2, duplicateDelivery: false });
    expect(await body(await api(request(path + "/" + checkpointId + "/restore", "POST", "editor", restore))))
      .toMatchObject({ revision: 2, duplicateDelivery: true });
    expect(await body(await api(request("/" + project.projectId + "/history/2", "GET", "viewer"))))
      .toMatchObject({ attribution: { restoreOrigin: { checkpointId, sourceRevision: 0 } } });
    expect((await api(request(path + "/" + checkpointId + "/restore", "POST", "editor",
      { ...restore, expectedRevision: 2, clientMutationId: randomUUID() }))).status).toBe(200);
    expect((await api(request("/" + other.projectId + "/checkpoints/" + checkpointId, "GET", "owner"))).status).toBe(404);
    expect((await api(request("/" + other.projectId + "/checkpoints/" + checkpointId +
      "/restore", "POST", "owner", restore))).status).toBe(404);
    expect((await api(request(path + "?beforeCheckpointId=bad", "GET", "viewer"))).status).toBe(400);
    expect((await api(request(path + "/bad", "GET", "viewer"))).status).toBe(400);
    expect((await api(request(path + "?limit=0", "GET", "viewer"))).status).toBe(400);
    expect((await api(request(path + "/extra/extra/extra", "GET", "viewer"))).status).toBe(404);
    expect((await api(request(path + "/" + checkpointId + "/restore", "GET", "editor"))).status).toBe(404);
    expect((await api(request(path + "/" + checkpointId + "/restore", "POST", "owner",
      { ...restore, actorId: owner.principalId }))).status).toBe(400);
    expect((await api(request(path + "/" + checkpointId + "/restore", "POST", "owner",
      { ...restore, approved: true }))).status).toBe(400);
    expect((await api(request(path + "/" + checkpointId + "/approve", "POST", "owner",
      { ...approve, role: "producer" }))).status).toBe(400);
    expect((await api(request(path, "POST", "editor", {
      ...create, approval: { approvedBy: editor.principalId },
    }))).status).toBe(400);
    expect((await api(request(path + "/" + checkpointId + "/restore?actorId=x",
      "POST", "editor", restore))).status).toBe(400);
    expect((await api(request(path + "/" + checkpointId + "/restore", "POST", "editor", restore,
      { "content-length": String(MAX_PROJECT_API_BODY_BYTES + 1) }))).status).toBe(400);
    const streamed = new Request(base + path + "/" + checkpointId + "/restore", {
      method: "POST", headers: { "content-type": "application/json",
        "X-Test-Suite-Identity": "editor", "content-length": "1" },
      body: JSON.stringify(restore) + " ".repeat(MAX_PROJECT_API_BODY_BYTES),
    });
    expect((await api(streamed)).status).toBe(400);
    const anonymous = new Request(base + path + "/" + checkpointId + "/restore", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{broken",
    });
    expect((await api(anonymous)).status).toBe(401);
    const malformed = new Request(base + path + "/" + checkpointId + "/restore", {
      method: "POST", headers: { "content-type": "application/json",
        "X-Test-Suite-Identity": "editor" }, body: "{broken",
    });
    expect((await api(malformed)).status).toBe(400);
  });
  it("creates, reads, updates and refuses other identities without leaking a head", async () => {
    const { api } = await setup();
    const initial = initialProject();
    const create = await api(request("", "POST", "owner", initial));
    expect(create.status).toBe(201);
    expect(create.headers.get("Cache-Control")).toBe("no-store");
    expect((await body(create)).documentRevision).toBe(0);
    expect((await api(request("", "POST", "owner", initial))).status).toBe(200);
    const get = await api(request(`/${initial.projectId}/document`, "GET", "owner"));
    expect(get.status).toBe(200);
    expect((await body(get)).document).toEqual(initial.document);
    expect((await api(request(`/${initial.projectId}`, "GET", "owner"))).status).toBe(200);
    expect((await api(request(`/${initial.projectId}/document`, "GET", "viewer"))).status).toBe(403);
    expect((await api(request(`/${randomUUID()}/document`, "GET", "viewer"))).status).toBe(403);
    expect((await api(request(`/${initial.projectId}/settings`, "GET", "owner"))).status).toBe(200);
    const mutation = { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...initial.document, title: "New title" } };
    expect((await api(request(`/${initial.projectId}/document`, "PUT", "owner", mutation))).status).toBe(200);
    const repeated = await api(request(`/${initial.projectId}/document`, "PUT", "owner", mutation));
    expect((await body(repeated)).duplicateDelivery).toBe(true);
    const stale = await api(request(`/${initial.projectId}/document`, "PUT", "owner",
      { ...mutation, clientMutationId: randomUUID() }));
    expect(stale.status).toBe(409);
    expect((await body(stale)).currentRevision).toBe(1);
    const wrongIdentity = await api(request(`/${initial.projectId}/document`, "PUT", "owner",
      { ...mutation, clientMutationId: randomUUID(), expectedRevision: 1,
        document: documentFor(randomUUID()) }));
    expect(wrongIdentity.status).toBe(400);
  });

  it("#647 authorizes and CAS-saves exact quote defaults without rewriting saved uses", async () => {
    const initial = initialProject();
    const projectId = initial.projectId;
    const choice: SelectableQuoteTemplate = { projectId, projectRevisionId: "revision_" + "b".repeat(24),
      displayName: "Separate quote", revisionLabel: "r2", settingSha256: "sha256:" + "c".repeat(64), attribution: "separate" };
    let choices: SelectableQuoteTemplate[] = [choice];
    const registry = vi.fn(() => ({ ok: true as const, value: choices }));
    const { api, auth, owner, editor, viewer, service } = await setup({ listSelectableQuoteTemplates: registry });
    const placed = placeResearchQuoteV2(initial.document, {
      researchQuoteId: randomUUID(), researchProjectId: randomUUID(), researchSourceId: randomUUID(),
      researchQuoteVersion: 1, spokenText: "A saved quotation", displayText: "A saved quotation",
      speakerName: "Ada", speakerTitle: "Historian", citationText: "Source", italicSpan: null,
      ...selectNewQuoteTemplatePin(projectId, undefined, []),
    }, null, { expectedDocumentRevision: 0,
      destination: { kind: "gap", sectionId: null, afterRowId: null, beforeRowId: null } });
    if (!placed.ok) throw new Error(JSON.stringify(placed.diagnostics));
    initial.document = placed.document;
    expect((await api(request("", "POST", "owner", initial))).status).toBe(201);
    const route = `/${projectId}/settings`;
    const list = `/${projectId}/quote-template-options`;
    expect((await api(request(list, "GET", "viewer"))).status).toBe(403);
    expect(registry).not.toHaveBeenCalled();
    await auth.changeMembership(projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(projectId, owner, viewer.principalId, "viewer");
    expect(await body(await api(request(list, "GET", "viewer")))).toEqual({ projectId, settings: null, choices: [choice] });
    const savedBefore = await service.getDocument(projectId, owner);
    const settings = { ...settingsFor(projectId), schemaVersion: "authoring-project-settings/v2" as const,
      quoteTemplateProjectRevisionId: choice.projectRevisionId };
    const put = (subject: string, revision: number, data: unknown = settings) => api(request(route, "PUT", subject,
      { expectedSettingsRevision: revision, clientMutationId: randomUUID(), settings: data }));
    expect((await put("editor", 0)).status).toBe(403);
    expect((await put("viewer", 0)).status).toBe(403);
    expect((await put("owner", 0, { ...settings, quoteTemplateProjectRevisionId: "revision_" + "d".repeat(24) })).status).toBe(400);
    choices = [{ ...choice, projectId: randomUUID() }];
    expect((await put("owner", 0)).status).toBe(400);
    choices = [choice];
    expect((await put("owner", 0)).status).toBe(200);
    expect((await put("owner", 0)).status).toBe(409);
    expect((await put("owner", 1, { ...settings, id: randomUUID() })).status).toBe(400);
    expect((await service.getSettings(projectId, owner)).settings).toEqual(settings);
    expect(await service.getDocument(projectId, owner)).toEqual(savedBefore);
    const row = savedBefore.document.activeDraft.blocks[0];
    if (row?.type !== "narration" || !row.overlayEvents[0]?.quoteBox) throw new Error("Missing saved quote");
    expect(row.overlayEvents[0].quoteBox.templateRevision).toBe(EV24_QUOTE_REVISION);
    const modified = structuredClone(savedBefore.document);
    const modifiedRow = modified.activeDraft.blocks[0];
    if (modifiedRow?.type !== "narration" || !modifiedRow.overlayEvents[0]?.quoteBox) throw new Error("Missing quote");
    Object.assign(modifiedRow.overlayEvents[0].quoteBox, selectNewQuoteTemplatePin(projectId, settings, choices));
    expect((await api(request(`/${projectId}/document`, "PUT", "owner", {
      expectedRevision: savedBefore.revision, clientMutationId: randomUUID(), document: modified,
    }))).status).toBe(409);
    expect(await service.getDocument(projectId, owner)).toEqual(savedBefore);
    choices = [];
    expect((await put("owner", 1)).status).toBe(400);
    const unavailable = await body(await api(request(list, "GET", "owner")));
    expect(unavailable.choices).toEqual([]);
    expect(unavailable.settings).toMatchObject({ settingsRevision: 1, settings });
    const fallback = { ...settingsFor(projectId, settings.id), schemaVersion: settings.schemaVersion };
    expect((await put("owner", 1, { ...fallback, version: 2 })).status).toBe(200);
    const patch = (subject: string, baseSettingsRevision: number, value: string | null) =>
      api(request(route, "PATCH", subject, { clientMutationId: randomUUID(), baseSettingsRevision,
        setting: "quoteTemplateProjectRevisionId", value }));
    expect((await patch("viewer", 2, choice.projectRevisionId)).status).toBe(403);
    expect((await patch("owner", 2, choice.projectRevisionId)).status).toBe(400);
    choices = [choice];
    expect(await body(await patch("owner", 2, choice.projectRevisionId))).toMatchObject({
      settingsRevision: 3, value: choice.projectRevisionId,
    });
    const legacy = { ...settingsFor(projectId, settings.id), version: 4, hideEncodedBars: true,
      quoteTemplateProjectRevisionId: choice.projectRevisionId };
    expect((await put("owner", 3, legacy)).status).toBe(200);
    expect(await body(await patch("owner", 3, null))).toMatchObject({ settingsRevision: 5, value: null });
    expect(await body(await patch("owner", 3, choice.projectRevisionId))).toMatchObject({
      error: "setting_conflict", currentSettingsRevision: 5, currentValue: null,
    });
    expect((await service.getSettings(projectId, owner)).settings?.hideEncodedBars).toBe(true);
    expect(await service.getDocument(projectId, owner)).toEqual(savedBefore);
  });

  it("keeps producer setup separate from Research access and blocks unwanted fields", async () => {
    const { api, auth, owner, editor, viewer } = await setup();
    const initial = initialProject();
    const injected = { ...initial, linkedResearchProjectIds: [randomUUID()] };
    expect((await api(request("", "POST", "owner", injected))).status).toBe(400);
    expect((await api(request("", "POST", "owner", initial))).status).toBe(201);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(initial.projectId, owner, viewer.principalId, "viewer");
    const settings = { expectedSettingsRevision: 0, clientMutationId: randomUUID(),
      settings: settingsFor(initial.projectId) };
    expect((await api(request(`/${initial.projectId}/settings`, "PUT", "editor", settings))).status).toBe(403);
    expect((await api(request(`/${initial.projectId}/settings`, "PUT", "owner", settings))).status).toBe(200);
    expect((await api(request(`/${initial.projectId}/settings`, "GET", "viewer"))).status).toBe(200);
    expect((await api(request(`/${initial.projectId}`, "PATCH", "editor",
      { expectedProjectVersion: 1, clientMutationId: randomUUID(), title: "No" }))).status).toBe(403);
    const patch = await api(request(`/${initial.projectId}`, "PATCH", "owner",
      { expectedProjectVersion: 1, clientMutationId: randomUUID(), title: "Updated" }));
    expect(patch.status).toBe(200);
    expect((await body(patch)).project).toMatchObject({ projectVersion: 2 });
    const read = await api(request(`/${initial.projectId}`, "GET", "viewer"));
    expect((await body(read)).project).toMatchObject({ linkedResearchProjectIds: [] });
    // Research IDs never become readable through STT membership.
    await expect(auth.authorizeRequest(initial.projectId, viewer, "read_research"))
      .rejects.toMatchObject({ status: 403 });
  });

  it("exposes effective defaults, per-setting merge, conflicts and historical receipts over HTTP", async () => {
    const { api, auth, owner, editor, viewer } = await setup();
    const initial = initialProject();
    const path = `/${initial.projectId}/settings`;
    expect((await api(request("", "POST", "owner", initial))).status).toBe(201);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(initial.projectId, owner, viewer.principalId, "viewer");
    const empty = { projectId: initial.projectId, settingsRevision: 0, digest: null,
      settings: null, effective: PROJECT_SETTINGS_DEFAULTS };
    for (const subject of ["owner", "editor", "viewer"]) {
      const read = await api(request(path, "GET", subject));
      expect(read.status).toBe(200);
      expect(await body(read)).toEqual(empty);
    }
    const voice = { clientMutationId: randomUUID(), baseSettingsRevision: 0, setting: "narratorVoice",
      value: PROJECT_SETTINGS_DEFAULTS.narratorVoice };
    for (const subject of ["editor", "viewer"]) {
      const denied = await api(request(path, "PATCH", subject, voice));
      expect(denied.status).toBe(403);
      expect(Object.keys(await body(denied))).toEqual(["error"]);
    }
    expect(await body(await api(request(path, "GET", "owner")))).toEqual(empty);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "producer");
    const first = await api(request(path, "PATCH", "editor", voice));
    expect(first.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    const receipt = await body(first);
    expect(receipt).toEqual({ projectId: initial.projectId, clientMutationId: voice.clientMutationId,
      settingsRevision: 1, digest: receipt.digest,
      setting: voice.setting, value: voice.value, duplicateDelivery: false });
    expect(receipt.digest).toMatch(/^sha256:[a-f0-9]{64}$/u);
    const pace = { clientMutationId: randomUUID(), baseSettingsRevision: 0, setting: "narrationPace",
      value: { source: "manual", manualWordsPerMinute: 175 } };
    const second = await api(request(path, "PATCH", "owner", pace));
    expect(second.status).toBe(200);
    expect(await body(second)).toMatchObject({ settingsRevision: 2, setting: pace.setting, value: pace.value });
    const read = await body(await api(request(path, "GET", "viewer")));
    expect(read).toMatchObject({ settingsRevision: 2, settings: { schemaVersion: "authoring-project-settings/v2",
      narrationPace: pace.value, narratorVoice: voice.value }, effective: {
      ...PROJECT_SETTINGS_DEFAULTS, narrationPace: pace.value } });
    const stored = read.settings as Record<string, unknown>;
    const { settingsHash, ...withoutHash } = stored;
    expect(settingsHash).toBe(fingerprint(withoutHash));
    expect(read.digest).toBe(sha256(JSON.stringify(stored)));
    const conflict = await api(request(path, "PATCH", "owner", { ...voice, clientMutationId: randomUUID(), value: null }));
    expect(conflict.status).toBe(409);
    expect(await body(conflict)).toEqual({ error: "setting_conflict", setting: voice.setting,
      currentValue: voice.value, currentSettingsRevision: 2, currentChangedBy: null,
      currentChangedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/u) as unknown });
    const readback = (base: number) => path + `?setting=${voice.setting}&baseSettingsRevision=${base}`;
    expect(await body(await api(request(readback(0), "GET", "viewer")))).toEqual({
      ...read, settingChange: { setting: voice.setting, currentValue: voice.value, currentSettingsRevision: 2,
        currentChangedBy: null, currentChangedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/u) as unknown },
    });
    expect(await body(await api(request(readback(1), "GET", "viewer")))).toEqual(read);
    expect((await api(request(path + "?setting=narratorVoice", "GET", "viewer"))).status).toBe(400);
    const replay = await api(request(path, "PATCH", "editor", voice));
    expect(replay.status).toBe(200);
    expect(await body(replay)).toEqual({ ...receipt, duplicateDelivery: true });
    const reused = await api(request(path, "PATCH", "editor", { ...voice, value: null }));
    expect(reused.status).toBe(409);
    expect(await body(reused)).toEqual({ error: "idempotency_conflict" });
    expect(await body(await api(request(path, "GET", "owner")))).toEqual(read);
    const reset = await api(request(path, "PATCH", "owner", { ...pace, baseSettingsRevision: 2,
      clientMutationId: randomUUID(), value: null }));
    expect(reset.status).toBe(200);
    expect(await body(reset)).toMatchObject({ settingsRevision: 3, value: null });
    const resetView = await body(await api(request(path, "GET", "viewer")));
    expect(resetView.effective).toEqual(PROJECT_SETTINGS_DEFAULTS);
    expect(resetView.settings).not.toHaveProperty("narrationPace");
  });

  it("rejects malformed setting PATCH envelopes and unqualified values without writing", async () => {
    const { api } = await setup();
    const initial = initialProject();
    expect((await api(request("", "POST", "owner", initial))).status).toBe(201);
    const path = `/${initial.projectId}/settings`;
    const patch = { clientMutationId: randomUUID(), baseSettingsRevision: 0, setting: "hideEncodedBars", value: false };
    const bad = [
      { ...patch, value: undefined }, { ...patch, extra: true }, { ...patch, setting: "unknown" },
      { ...patch, clientMutationId: "invalid" }, { ...patch, baseSettingsRevision: -1 },
      { ...patch, baseSettingsRevision: 1 }, { ...patch, baseSettingsRevision: "0" },
      { ...patch, setting: "narrationPace", value: { source: "manual", manualWordsPerMinute: 59 } },
      { ...patch, setting: "narrationPace", value: { source: "manual", manualWordsPerMinute: 261 } },
      { ...patch, setting: "narrationPace", value: { source: "measured", manualWordsPerMinute: 150,
        measured: { sampleMediaReferenceId: randomUUID(), spokenWords: 90, durationMs: 30000, wordsPerMinute: 150 } } },
      { ...patch, setting: "narratorVoice", value: { profileId: "unknown" } },
      { ...patch, setting: "videoFormat", value: { frameRate: "25", resolution: "1920x1080", audioSampleRateHz: 48000 } },
      { ...patch, setting: "imageBackground", value: { mode: "solid", color: "#zzzzzz" } },
      { ...patch, setting: "presenterImage", value: { framingProfile: PROJECT_SETTINGS_DEFAULTS.framingProfile } },
    ];
    for (const input of bad) {
      expect((await api(request(path, "PATCH", "owner", input))).status, JSON.stringify(input)).toBe(400);
    }
    expect((await api(request(path + "?x=1", "PATCH", "owner", patch))).status).toBe(400);
    expect((await api(request(path, "PATCH", "", patch))).status).toBe(401);
    expect((await api(request(path, "PATCH", "owner", patch, { "content-length": String(MAX_PROJECT_API_BODY_BYTES + 1) }))).status).toBe(400);
    expect(await body(await api(request(path, "GET", "owner")))).toMatchObject({ settingsRevision: 0, settings: null });
    const ok = await api(request(path, "PATCH", "owner", patch));
    expect(ok.status).toBe(200);
    expect(await body(ok)).toMatchObject({ settingsRevision: 1, value: false });
  });

  it("accepts legacy create and PUT and v2 whole-document PUT without rewriting the legacy read digest", async () => {
    const { api } = await setup();
    const initial = initialProject();
    const legacy = settingsFor(initial.projectId);
    const path = `/${initial.projectId}/settings`;
    expect((await api(request("", "POST", "owner", { ...initial, settings: legacy }))).status).toBe(201);
    const view = await body(await api(request(path, "GET", "owner")));
    expect(view).toEqual({ projectId: initial.projectId, settingsRevision: 1,
      digest: sha256(JSON.stringify(legacy)), settings: { ...legacy, schemaVersion: "authoring-project-settings/v2" },
      effective: PROJECT_SETTINGS_DEFAULTS });
    const second = { ...legacy, version: 2, hideEncodedBars: true };
    const put = { expectedSettingsRevision: 1, clientMutationId: randomUUID(), settings: second };
    expect(await body(await api(request(path, "PUT", "owner", put)))).toMatchObject({ revision: 2, duplicateDelivery: false });
    const stale = await api(request(path, "PUT", "owner", { ...put, clientMutationId: randomUUID() }));
    expect(stale.status).toBe(409);
    const third = { ...second, schemaVersion: "authoring-project-settings/v2", version: 3,
      imageBackground: { mode: "blurred_copy" } };
    const v2 = await api(request(path, "PUT", "owner", { ...put, expectedSettingsRevision: 2,
      clientMutationId: randomUUID(), settings: third }));
    expect(v2.status).toBe(200);
    expect(await body(await api(request(path, "GET", "owner")))).toMatchObject({
      settingsRevision: 3, settings: third, effective: { imageBackground: third.imageBackground },
    });
  });

  it("authenticates before parsing and fails closed on oversize/invalid/missing identity", async () => {
    const { api, auth, service } = await setup();
    const noAdapter = createProjectApiHandler({ authorization: auth, documents: service });
    const huge = request("", "POST", "owner", {}, {
      "content-length": String(MAX_PROJECT_API_BODY_BYTES + 1),
    });
    expect((await api(huge)).status).toBe(400);
    expect((await noAdapter(request("", "POST", "owner", {}))).status).toBe(401);
    const invalid = new Request(base, { method: "POST", body: "{not-json", headers: {
      "content-type": "application/json",
    } });
    expect((await api(invalid)).status).toBe(401);
    expect((await api(new Request(base, { method: "POST", body: "{bad", headers: {
      "X-Test-Suite-Identity": "owner", "content-type": "application/json",
    } }))).status).toBe(400);
    expect((await api(request("", "POST", "owner", { actorId: randomUUID(), role: "producer" }))).status).toBe(400);
    expect((await api(request("/not-a-valid-route/extra", "GET", "owner"))).status).toBe(404);
  });

  it("limits actual streamed bytes even if Content-Length claims the body is small", async () => {
    const { api, service, owner } = await setup();
    const initial = initialProject();
    // Deliberately valid JSON plus ignored whitespace: without the streaming
    // byte guard this would create a project, not merely fail JSON parsing.
    const payload = JSON.stringify(initial) + " ".repeat(MAX_PROJECT_API_BODY_BYTES);
    const streamed = new Request(base, {
      method: "POST",
      headers: {
        "X-Test-Suite-Identity": "owner",
        "content-type": "application/json",
        "content-length": "1",
      },
      body: payload,
    });
    const result = await api(streamed);
    expect(result.status).toBe(400);
    expect((await body(result)).error).toBe("invalid_request");
    await expect(service.getProject(initial.projectId, owner)).rejects.toMatchObject({ status: 403 });
  });

  it("persists a real long document through the larger bounded PUT", async () => {
    const { api, service, owner } = await setup();
    const document = longDocumentFor(randomUUID());
    const initial = { ...document, activeDraft: { ...document.activeDraft, blocks: document.activeDraft.blocks.slice(0, 1) } };
    expect((await api(request("", "POST", "owner", { projectId: document.projectId, title: document.title,
      clientRequestId: randomUUID(), document: initial }))).status).toBe(201);
    const path = `/${document.projectId}/document`;
    const payload = { expectedRevision: 0, clientMutationId: randomUUID(), document };
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(MAX_PROJECT_API_BODY_BYTES);
    const saved = await api(request(path, "PUT", "owner", payload));
    expect(saved.status, await saved.clone().text()).toBe(200);
    const head = await service.getDocument(document.projectId, owner);
    expect(head).toMatchObject({ revision: 1, document });
    expect(await body(saved)).toMatchObject({ revision: 1, digest: head.digest });
    expect(await body(await api(request(path, "GET", "owner")))).toEqual(head);
  });

  it("authenticates document saves first and rejects both oversized declarations and actual bytes without mutation", async () => {
    const { api, service, owner } = await setup();
    const initial = initialProject();
    expect((await api(request("", "POST", "owner", initial))).status).toBe(201);
    const path = `/${initial.projectId}/document`;
    const before = await service.getDocument(initial.projectId, owner);
    const payload = () => ({ expectedRevision: before.revision, clientMutationId: randomUUID(),
      document: { ...before.document, title: "Changed draft" } });
    const declared = { "content-length": String(MAX_SCRIPT_SAVE_BODY_BYTES + 1) };
    const anonymous = request(path, "PUT", "", payload(), declared);
    expect((await api(anonymous)).status).toBe(401);
    expect(anonymous.bodyUsed).toBe(false);
    const oversized = request(path, "PUT", "owner", payload(), declared);
    const declaredResult = await api(oversized);
    expect(declaredResult.status).toBe(400);
    expect(await body(declaredResult)).toEqual({ error: "invalid_request" });
    expect(oversized.bodyUsed).toBe(false);
    expect(await service.getDocument(initial.projectId, owner)).toEqual(before);

    // Valid JSON plus whitespace, so removing the counted-byte guard would
    // actually save the edit rather than fail parsing or schema validation.
    const json = JSON.stringify(payload());
    const padded = json + " ".repeat(MAX_SCRIPT_SAVE_BODY_BYTES + 1 - Buffer.byteLength(json));
    const streamed = new Request(base + path, { method: "PUT", body: padded, headers: {
      "X-Test-Suite-Identity": "owner", "content-type": "application/json", "content-length": "1",
    } });
    const streamResult = await api(streamed);
    expect(streamResult.status).toBe(400);
    expect(await body(streamResult)).toEqual({ error: "invalid_request" });
    expect(await service.getDocument(initial.projectId, owner)).toEqual(before);

    const boundary = new Request(base + path, { method: "PUT", body: padded.slice(0, -1), headers: {
      "X-Test-Suite-Identity": "owner", "content-type": "application/json", "content-length": String(MAX_SCRIPT_SAVE_BODY_BYTES),
    } });
    const accepted = await api(boundary);
    expect(accepted.status, await accepted.clone().text()).toBe(200);
    expect(await service.getDocument(initial.projectId, owner)).toMatchObject({
      revision: before.revision + 1, document: { title: "Changed draft" },
    });
  });

  it("exposes a bounded comment-only view and trusted create/replay/resolve routes", async () => {
    const { api, auth, owner, editor, viewer, db } = await setup();
    const initial = initialProject();
    const fixture = JSON.parse(readFileSync(new URL(
      "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
    ), "utf8")) as { document: ScriptDocumentV2 };
    const block = structuredClone(fixture.document.activeDraft.blocks[0]!);
    initial.document.activeDraft.blocks.push(block);
    expect((await api(request("", "POST", "owner", initial))).status).toBe(201);
    await auth.changeMembership(initial.projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(initial.projectId, owner, viewer.principalId, "viewer");
    const url = `/${initial.projectId}/comments`;
    const empty = await api(request(url, "GET", "viewer"));
    expect(empty.status).toBe(200);
    expect(await body(empty)).toEqual({ projectId: initial.projectId, documentRevision: 0,
      commentRevision: 0, threads: [] });
    const threadId = randomUUID();
    const payload = { expectedCommentRevision: 0, clientMutationId: randomUUID(), operation: {
      kind: "create", threadId, messageId: randomUUID(), body: "Unique comment-only secret 385",
      mentionActorIds: [owner.principalId], anchor: { kind: "block", blockId: block.id },
    } };
    expect((await api(request(`${url}/operations`, "POST", "viewer", {
      expectedCommentRevision: 0, clientMutationId: randomUUID(), operation: { kind: "resolve", threadId },
    }))).status).toBe(403);
    const created = await api(request(`${url}/operations`, "POST", "viewer", payload));
    expect(created.status).toBe(200);
    expect(await body(created)).toMatchObject({ commentRevision: 1, duplicateDelivery: false });
    expect(await body(await api(request(`${url}/operations`, "POST", "viewer", payload))))
      .toMatchObject({ commentRevision: 1, duplicateDelivery: true });
    const view = await body(await api(request(url, "GET", "viewer")));
    expect(view.commentRevision).toBe(1);
    expect(view).not.toHaveProperty("initialDocument");
    expect(view).not.toHaveProperty("history");
    expect(JSON.stringify(view)).not.toContain("operations");
    expect(JSON.stringify(view)).toContain("Unique comment-only secret 385");
    expect((await db.query<{ n: number }>("SELECT count(*)::integer AS n FROM stt_comment_events"))
      .rows[0]?.n).toBe(1);
    const resolved = await api(request(`${url}/operations`, "POST", "owner", {
      expectedCommentRevision: 1, clientMutationId: randomUUID(), operation: { kind: "resolve", threadId },
    }));
    expect((await body(resolved)).commentRevision).toBe(2);
    expect((await api(request(`${url}/operations`, "POST", "viewer", {
      expectedCommentRevision: 2, clientMutationId: randomUUID(), operation: { kind: "reopen", threadId },
    }))).status).toBe(403);
  });

  it("rejects cross-tenant comment reads/writes, spoofed actors, arbitrary fields and query strings", async () => {
    const { api, auth, owner, editor } = await setup();
    const first = initialProject();
    const other = initialProject();
    expect((await api(request("", "POST", "owner", first))).status).toBe(201);
    expect((await api(request("", "POST", "owner", other))).status).toBe(201);
    await auth.changeMembership(first.projectId, owner, editor.principalId, "editor");
    const foreign = `/${other.projectId}/comments`;
    const operation = { expectedCommentRevision: 0, clientMutationId: randomUUID(), operation: {
      kind: "resolve", threadId: randomUUID(),
    } };
    expect((await api(request(foreign, "GET", "editor"))).status).toBe(403);
    expect((await api(request(`${foreign}/operations`, "POST", "editor", operation))).status).toBe(403);
    expect((await api(request(`/${randomUUID()}/comments`, "GET", "editor"))).status).toBe(403);
    const own = `/${first.projectId}/comments`;
    expect((await api(request(`${own}?actorId=${owner.principalId}`, "GET", "editor"))).status).toBe(400);
    expect((await api(request(`${own}/operations`, "POST", "editor", {
      ...operation, actorId: editor.principalId,
    }))).status).toBe(400);
    expect((await api(request(`${own}/operations`, "POST", "editor", {
      ...operation, operation: { ...operation.operation, actorId: editor.principalId },
    }))).status).toBe(400);
    expect((await api(request(`${own}/operations`, "POST", "editor", {
      ...operation, operation: { kind: "replace_document", document: first.document },
    }))).status).toBe(400);
    expect((await api(request(`${own}/operations`, "POST", "editor", {
      ...operation, operation: { kind: "reply", threadId: randomUUID(), messageId: randomUUID(),
        body: "spoof", mentionActorIds: [randomUUID()] },
    }))).status).toBe(400);
    expect((await api(request(`${own}/operations`, "POST", "editor", operation, {
      "content-length": String(MAX_PROJECT_API_BODY_BYTES + 1),
    }))).status).toBe(400);
    expect((await api(request(`${own}/operations`, "GET", "editor"))).status).toBe(404);
    expect((await api(request(`${own}`, "POST", "editor", operation))).status).toBe(404);
    expect((await api(request(`${own}/operations/extra`, "POST", "editor", operation))).status).toBe(404);
    const anonymous = new Request(base + `${own}/operations`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{broken",
    });
    expect((await api(anonymous)).status).toBe(401);
  });
});

it("refuses new unverified YouTube pins through ordinary API bootstrap and document PUT", async () => {
  const { api, owner, service, db } = await setup();
  const projectId = randomUUID();
  const document = documentFor(projectId);
  const row = researchOccurrence(990200);
  document.activeDraft.blocks = [row];
  const changed = structuredClone(document);
  const changedRow = changed.activeDraft.blocks[0];
  if (changedRow?.type !== "visual_only") throw new Error("Expected visual row");
  const hash = "sha256:" + "a".repeat(64);
  changedRow.payload.youtubePresentation = { enabled: true,
    capture: { captureId: researchId(9902010), revisionId: researchId(9902011), rasterDigest: hash },
    template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash },
    frames: [], groups: [] };
  const create = { projectId, title: document.title, clientRequestId: randomUUID() };
  expect((await api(request("", "POST", "owner", { ...create, document: changed }))).status).toBe(409);
  expect((await api(request("", "POST", "owner", { ...create, document }))).status).toBe(201);
  const head = await service.getDocument(projectId, owner);
  const denied = await api(request(`/${projectId}/document`, "PUT", "owner", {
    expectedRevision: head.revision, clientMutationId: randomUUID(), document: changed }));
  expect(denied.status).toBe(409);
  await db.exec("BEGIN");
  try {
    await expect(service.commitLiveDocument(db, projectId, owner.principalId, head.revision, changed))
      .rejects.toMatchObject({ status: 409 });
  } finally {
    await db.exec("ROLLBACK");
  }
  expect(await service.getDocument(projectId, owner)).toEqual(head);
});
