import { randomUUID } from "node:crypto";

import type { PrincipalRef } from "@vera/contracts";
import type { ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import type { SqlClient } from "@vera/project-authorization";
import { checkedDocument, SavedVersions, STORED_VERSION_COLUMNS, sha256, type StoredVersion } from "@vera/project-documents";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { readHistorySize } from "../src/history-size.js";
import { hasPostgres, startDisposablePostgres, type DisposablePostgres } from "./disposable-postgres.js";
import { createDatabase, openVersions, packHistory, randomEdit, saveAsBefore, script, seeded, type Versions } from "./version-storage-fixture.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

type Searches = Record<"lastSavedPageState" | "lastSavedYouTubeOwner",
  (db: SqlClient, projectId: string, documentId: string, before: number, payloadId: string) => Promise<unknown>>;

/** The same history twice: `full` as VERA stored it before #2031, `packed` with most versions as differences. */
describe.skipIf(!hasPostgres)("reading versions stored as differences", () => {
  let postgres: DisposablePostgres, full: Versions, packed: Versions, actor: PrincipalRef;
  const projectId = randomUUID(), checkpointId = randomUUID(), payloadId = randomUUID();
  const random = seeded(2031), saved: string[] = [], LAST = 70, SHOWN = 23;
  let document: ScriptDocumentV2;
  const damage = async (sql: string, values: unknown[]) => {
    await packed.operator.query("ALTER TABLE stt_document_revisions DISABLE TRIGGER USER");
    try { await packed.operator.query(sql, values); }
    finally { await packed.operator.query("ALTER TABLE stt_document_revisions ENABLE TRIGGER USER"); }
  };
  const isDamaged = { code: "service_unavailable", status: 503, metadata: { operationCode: "SAVED_VERSION_DAMAGED" } };

  beforeAll(async () => {
    postgres = await startDisposablePostgres();
    await createDatabase(postgres, "versions_full");
    full = await openVersions(postgres, "versions_full");
    await full.migrate();
    actor = await full.actor();
    document = script(projectId, random, 60);
    await full.documents.createProject(actor, { projectId, title: "Versions", clientRequestId: randomUUID(), document });
    saved.push(checkedDocument(document, projectId).documentJson);
    for (let revision = 1; revision <= LAST; revision++) {
      document = randomEdit(document, random);
      const { blocks } = document.activeDraft;
      if (revision === SHOWN) blocks.push({ type: "visual_only", id: randomUUID(), orderKey: "z", version: 1,
        payload: { kind: "visual", payloadId, pictureKind: "capture", audioPolicy: "mute", framingPolicy: "contain",
          source: { kind: "url", url: "https://example.org/page" } },
        visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } } as unknown as VisualOnlyBlockV2);
      else document.activeDraft.blocks = blocks.filter(({ type }) => type !== "visual_only");
      saved.push(await saveAsBefore(full, projectId, actor, document));
    }
    await full.documents.createCheckpoint(projectId, actor, { checkpointId, name: "Before the cut", sourceRevision: 33, clientMutationId: randomUUID() });
    await full.close();
    await createDatabase(postgres, "versions_packed", "versions_full");
    [full, packed] = [await openVersions(postgres, "versions_full"), await openVersions(postgres, "versions_packed")];
    expect(await packHistory(packed, projectId, 20)).toBeGreaterThan(50);
  });
  afterAll(async () => { await full?.close(); await packed?.close(); postgres?.stop(); });

  const both = async <T>(read: (h: Versions) => Promise<T>): Promise<T> => {
    const [before, after] = [await read(full), await read(packed)];
    expect(after).toEqual(before);
    return after;
  };

  it("opens every version byte for byte, reading at most one other", async () => {
    await packed.inTransaction(async (db) => {
      for (const [revision, text] of saved.entries()) {
        const { rows } = await db.query<StoredVersion>("SELECT " + STORED_VERSION_COLUMNS +
          " FROM stt_document_revisions r WHERE r.project_id=$1 AND r.revision=$2", [projectId, revision]);
        const query = vi.fn(db.query.bind(db)) as unknown as SqlClient["query"];
        const opened = await new SavedVersions({ query }, projectId).open(rows[0]!);
        expect(opened.document_json).toBe(text);
        expect(sha256(opened.document_json)).toBe(rows[0]!.content_digest);
        expect(vi.mocked(query).mock.calls.length).toBe(rows[0]!.document_json === null ? 1 : 0);
      }
    });
  });

  it("gives the same History, comparisons, checkpoint and merge basis", async () => {
    for (const beforeRevision of [undefined, 47, 12]) {
      await both(async (h) => await h.documents.listDocumentRevisions(projectId, actor, { limit: 30, ...(beforeRevision ? { beforeRevision } : {}) }));
    }
    for (const revision of [0, 19, 20, 21, LAST]) await both(async (h) => await h.documents.getDocumentRevision(projectId, actor, revision));
    for (const [from, to] of [[5, 6], [19, 41], [LAST, 1]] as const) {
      await both(async (h) => await h.documents.compareDocumentRevisions(projectId, actor, from, to, "structured"));
    }
    await both(async (h) => await h.documents.getCheckpoint(projectId, actor, checkpointId));
    await both(async (h) => await h.documents.listCheckpoints(projectId, actor));
    const basis = await both(async (h) => await h.inTransaction(async (db) => await h.documents.readLiveRevisions(db, projectId, 37, 0)));
    expect(basis.document).toEqual(JSON.parse(saved[37]!));
  });

  it("gives the same contribution evidence", async () => {
    await both(async (h) => {
      const boundary = await h.evidence.capture(projectId, actor);
      const pages = [];
      let pageToken: string | undefined;
      do {
        const page = await h.evidence.readPage(projectId, actor, { boundaryToken: boundary.boundaryToken,
          after: { liveSequence: null, documentRevision: 0, commentRevision: null }, ...(pageToken ? { pageToken } : {}) });
        pages.push({ records: page.records, gaps: page.gaps, coverage: page.coverage });
        pageToken = page.nextPageToken ?? undefined;
      } while (pageToken);
      expect(pages.flatMap(({ records }) => records).length).toBeGreaterThan(0);
      return pages;
    });
  });

  it("finds the same old visuals, however far back, and nothing that was never there", async () => {
    const reference = { kind: "draft_occurrence" as const, projectId, resourceId: document.id,
      resourceVersionDigest: document.liveContentHash, occurrenceId: payloadId };
    expect(await both(async (h) => await h.documents.hasSavedDraftOccurrence(projectId, reference))).toBe(true);
    expect(await both(async (h) => await h.documents.hasSavedDraftOccurrence(projectId, { ...reference, occurrenceId: randomUUID() }))).toBe(false);
    expect(await both(async (h) => await h.documents.hasSavedDraftOccurrence(projectId,
      { ...reference, resourceVersionDigest: `sha256:${"9".repeat(64)}` }))).toBe(false);
    for (const search of ["lastSavedPageState", "lastSavedYouTubeOwner"] as const) {
      for (const id of [payloadId, randomUUID()]) {
        await both(async (h) => await h.inTransaction(async (db) =>
          (await (h.documents as unknown as Searches)[search](db, projectId, document.id, LAST, id)) ?? "none"));
      }
    }
  });

  it("splits history size by project from the space each version really takes", async () => {
    const other = randomUUID();
    await packed.documents.createProject(actor, { projectId: other, title: "Small", clientRequestId: randomUUID(), document: script(other, random, 60) });
    const size = await readHistorySize(packed.pool, "/");
    const real = await packed.operator.query<{ id: string; bytes: string }>("SELECT project_id AS id," +
      "sum(200+coalesce(pg_column_size(document_json),0)+coalesce(pg_column_size(document_delta),0))::text AS bytes" +
      " FROM stt_document_revisions GROUP BY 1");
    const bytes = new Map(real.rows.map((row) => [row.id, Number(row.bytes)]));
    const projects = new Map(size.projects.map((project) => [project.projectId, project]));
    expect(projects.get(projectId)!.savedVersions).toBe(LAST + 1);
    expect(projects.get(projectId)!.bytes / projects.get(other)!.bytes).toBeCloseTo(bytes.get(projectId)! / bytes.get(other)!, 0);
  });

  it("only accepts a full copy or a difference from an earlier version", async () => {
    // Text, difference and base for version 0, whose earlier version cannot exist.
    for (const [text, delta, base] of [[null, null, null], [null, "x", null], [null, null, 0], ["{}", "x", null],
      ["{}", null, 0], [null, "x", 0], [null, "x", 5]]) {
      await expect(damage("UPDATE stt_document_revisions SET document_json=$2,document_delta=$3,base_revision=$4" +
        " WHERE project_id=$1 AND revision=0", [projectId, text, delta, base])).rejects.toThrow("stt_document_revision_form");
    }
    await packed.operator.query("BEGIN");
    try {
      await packed.operator.query("SET CONSTRAINTS ALL IMMEDIATE");
      await expect(packed.operator.query("INSERT INTO stt_document_revisions(project_id,revision,document_id,actor_id,client_mutation_id," +
        "request_digest,content_digest,document_delta,base_revision) SELECT project_id,9000,document_id,actor_id,gen_random_uuid()," +
        "request_digest,content_digest,'x',8999 FROM stt_document_revisions WHERE project_id=$1 AND revision=0", [projectId]))
        .rejects.toThrow("stt_document_revision_base");
    } finally { await packed.operator.query("ROLLBACK"); }
  });

  // Last: these damage the packed copy.
  it("refuses a damaged difference and opens everything else", async () => {
    await damage("UPDATE stt_document_revisions SET document_delta=set_byte(document_delta,length(document_delta)/2," +
      "get_byte(document_delta,length(document_delta)/2)#8) WHERE project_id=$1 AND revision=45", [projectId]);
    await expect(packed.documents.getDocumentRevision(projectId, actor, 45)).rejects.toMatchObject(isDamaged);
    for (const revision of [44, 46]) {
      expect(JSON.stringify((await packed.documents.getDocumentRevision(projectId, actor, revision)).document)).toBe(saved[revision]);
    }
  });

  it("refuses every version of a damaged full copy, never guesses, and keeps its checkpoint", async () => {
    const { rows } = await packed.operator.query<{ base: string }>(
      "SELECT base_revision::text AS base FROM stt_document_revisions WHERE project_id=$1 AND revision=33", [projectId]);
    const base = Number(rows[0]!.base);
    await damage("UPDATE stt_document_revisions SET document_json=replace(document_json,'harbor','harbour') WHERE project_id=$1 AND revision=$2", [projectId, base]);
    await expect(packed.documents.getDocumentRevision(projectId, actor, base)).rejects.toMatchObject({ code: "service_unavailable" });
    await expect(packed.documents.getDocumentRevision(projectId, actor, 33)).rejects.toMatchObject(isDamaged);
    await expect(packed.documents.compareDocumentRevisions(projectId, actor, 1, 33)).rejects.toMatchObject(isDamaged);
    await expect(packed.documents.listDocumentRevisions(projectId, actor, { limit: 5, beforeRevision: 35 })).rejects.toMatchObject(isDamaged);
    await expect(packed.inTransaction(async (db) => await packed.documents.readLiveRevisions(db, projectId, 33, 0))).rejects.toMatchObject(isDamaged);
    await expect(packed.inTransaction(async (db) => await packed.documents.readLiveRevisions(db, projectId, base, 0))).rejects.toMatchObject(isDamaged);
    await expect(packed.documents.createCheckpoint(projectId, actor,
      { checkpointId: randomUUID(), name: "Damaged", sourceRevision: 33, clientMutationId: randomUUID() })).rejects.toMatchObject(isDamaged);
    expect(JSON.stringify((await packed.documents.getCheckpoint(projectId, actor, checkpointId)).document)).toBe(saved[33]);
    expect((await packed.documents.getDocumentRevision(projectId, actor, 3)).document).toEqual(JSON.parse(saved[3]!));
    const boundary = await packed.evidence.capture(projectId, actor);
    const page = await packed.evidence.readPage(projectId, actor, { boundaryToken: boundary.boundaryToken,
      after: { liveSequence: null, documentRevision: 32, commentRevision: null } });
    expect(page.gaps[0]).toMatchObject({ stream: "document", position: 33, reason: "invalid_history" });
  });

  it("refuses a difference whose starting point is itself a difference", async () => {
    await damage("UPDATE stt_document_revisions SET base_revision=11 WHERE project_id=$1 AND revision=12", [projectId]);
    await expect(packed.documents.getDocumentRevision(projectId, actor, 12)).rejects.toMatchObject(isDamaged);
  });
});
