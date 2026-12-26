import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { PrincipalRef } from "@vera/contracts";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2";
import type { ContentSlot, NarratedVisualPayloadV2, NarrationBlockV2, PresenterAnalysisSubmissionV1, ScriptDocumentV2,
  VisualOnlyBlockV2 } from "@vera/contracts/v2";
import { applyProjectAuthorizationMigration, type SqlClient } from "@vera/project-authorization";
import { checkedDocument, PageAuthoringService, PresenterRecordingsService, PROJECT_DOCUMENTS_MIGRATION,
  PROJECT_DOCUMENTS_MIGRATION_DIGEST, SavedVersions, STORED_VERSION_COLUMNS, sha256, type PageOperation,
  type StoredVersion } from "@vera/project-documents";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildBaseHistory, ids as pageIds } from "../../contracts/test/page-revision-scenario.js";

import { readHistorySize } from "../src/history-size.js";
import { hasPostgres, postgresTools, startDisposablePostgres, type DisposablePostgres } from "./disposable-postgres.js";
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

  it("makes and restores a checkpoint of a packed version exactly", async () => {
    // 27 is a difference in the packed history; the script has changed a great deal since.
    const { rows } = await packed.operator.query<{ packed: boolean }>(
      "SELECT document_json IS NULL AS packed FROM stt_document_revisions WHERE project_id=$1 AND revision=27", [projectId]);
    expect(rows[0]!.packed).toBe(true);
    const id = randomUUID(), made = randomUUID(), clientMutationId = randomUUID();
    const restored = await both(async (h) => {
      await h.documents.createCheckpoint(projectId, actor, { checkpointId: id, name: "From a packed version", sourceRevision: 27, clientMutationId: made });
      return await h.documents.restoreCheckpoint(projectId, actor, id, { expectedRevision: LAST, clientMutationId });
    });
    expect(restored).toMatchObject({ revision: LAST + 1, digest: sha256(saved[27]!) });
    for (const table of ["stt_document_heads", "stt_document_revisions"]) {
      const { rows: [head] } = await packed.operator.query<{ text: string }>(
        `SELECT document_json AS text FROM ${table} WHERE project_id=$1 AND revision=$2`, [projectId, LAST + 1]);
      expect(head!.text).toBe(saved[27]);
    }
    await both(async (h) => (await h.documents.getDocumentRevision(projectId, actor, LAST + 1)).document);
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

/** Work that looks back at saved versions, on a history that is one full copy and then only differences. */
describe.skipIf(!hasPostgres)("everyday work on a mostly packed history", () => {
  let postgres: DisposablePostgres, h: Versions, actor: PrincipalRef;
  beforeAll(async () => {
    postgres = await startDisposablePostgres();
    await createDatabase(postgres, "versions_work");
    h = await openVersions(postgres, "versions_work");
    await h.migrate();
    actor = await h.actor();
  });
  afterAll(async () => { await h?.close(); postgres?.stop(); });

  const create = async (document: ScriptDocumentV2) => await h.documents.createProject(actor,
    { projectId: document.projectId, title: document.title, clientRequestId: randomUUID(), document });
  const save = async (document: ScriptDocumentV2) => await h.documents.putDocument(document.projectId, actor, {
    expectedRevision: (await h.documents.getDocument(document.projectId, actor)).revision, clientMutationId: randomUUID(), document });
  /** Everything after the first version becomes a difference. */
  const packAll = async (projectId: string) => {
    const packed = await packHistory(h, projectId, 1000);
    const { rows } = await h.operator.query<{ full: string }>("SELECT count(document_json)::text AS full" +
      " FROM stt_document_revisions WHERE project_id=$1", [projectId]);
    expect(rows[0]!.full).toBe("1");
    return packed;
  };

  /** A script with one Research page on its first words, saved through the real page commands. */
  const pageScript = async () => {
    const projectId = randomUUID(), payloadId = randomUUID(), revision = buildBaseHistory().revisions.at(-1)!;
    const document = script(projectId, seeded(7), 40), words = document.activeDraft.blocks[0] as NarrationBlockV2;
    Object.assign(words.primaryVisualSequence!.slots[0]!, { payload: { kind: "visual", payloadId, pictureKind: "capture",
      audioPolicy: "mute", sourceUsage: null, framingPolicy: "contain", source: { kind: "url", url: "https://example.org/article" } } });
    await create(document);
    const pages = new PageAuthoringService(h.documents, { stageLocal: vi.fn(), latestResearch: vi.fn().mockResolvedValue(revision),
      readResearch: vi.fn().mockResolvedValue(revision) });
    const head = async () => (await h.documents.getDocument(projectId, actor)).document;
    const payloadOf = (from: ScriptDocumentV2) => ((from.activeDraft.blocks[0] as NarrationBlockV2)
      .primaryVisualSequence!.slots[0] as ContentSlot).payload as NarratedVisualPayloadV2;
    const command = async (next: PageOperation["command"]) => {
      const saved = await h.documents.getDocument(projectId, actor);
      await pages.apply(projectId, actor, { occurrenceId: payloadId, expectedRevision: saved.revision, expectedDigest: saved.digest,
        clientMutationId: randomUUID(), command: next });
    };
    await command({ kind: "insert_research", target: { researchProjectId: randomUUID(), sourceId: revision.sourceId, pageId: revision.pageId,
      revision: revision.revision, revisionHash: revision.revisionHash }, framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } } });
    const pin = payloadOf(await head()).pagePin!, token = words.tokens[0]!;
    await command({ kind: "cues", cues: [{ id: randomUUID(), changes: [{ groupId: pageIds.revenue, direction: "on" }],
      anchor: { blockId: words.id, tokenId: token.id, affinity: "before", quotedWord: token.value, anchorVersion: words.version } }],
      expectedPin: { revision: pin.revision, revisionHash: pin.revisionHash, placementVersion: pin.placementVersion, cuedGroupIds: pin.cuedGroupIds } });
    return { projectId, head, payloadOf, cued: await head() };
  };
  const refused = { metadata: { operationCode: "PAGE_COMMAND_REQUIRED" } };

  it("undoes a page cue lost to a text edit, and refuses one that was never saved", async () => {
    const { projectId, head, payloadOf, cued } = await pageScript();
    const words = cued.activeDraft.blocks[0] as NarrationBlockV2;
    const edited = applyRowEditV2(cued, cued.rowEditRevision ?? 0, { kind: "edit_narration_text", rowId: words.id,
      startOffset: 0, endOffset: words.tokens[0]!.endOffset, insertedText: "new", editId: randomUUID() });
    expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);
    await save(edited.document);
    expect(payloadOf(await head()).pageCues).toEqual([]);
    // Other saves in between, so the cue is found by walking back through several differences.
    for (const title of ["One", "Two", "Three"]) await save({ ...await head(), title });
    expect(await packAll(projectId)).toBe(6);
    const undone = { ...cued, title: "Three" }, forged = structuredClone(undone);
    payloadOf(forged).pageCues![0]!.id = randomUUID();
    await expect(save(forged)).rejects.toMatchObject(refused);
    await save(undone);
    expect(payloadOf(await head())).toEqual(payloadOf(cued));
  });

  it("puts a deleted page back as it was last saved, and refuses any other", async () => {
    const { projectId, head, cued } = await pageScript();
    await save({ ...cued, activeDraft: { ...cued.activeDraft, blocks: cued.activeDraft.blocks.slice(1) } });
    await save({ ...await head(), title: "Without the page" });
    expect(await packAll(projectId)).toBe(4);
    const forged = structuredClone(cued);
    (((forged.activeDraft.blocks[0] as NarrationBlockV2).primaryVisualSequence!.slots[0] as ContentSlot)
      .payload as NarratedVisualPayloadV2).pageFraming = { startPercent: 0, endPercent: 10, target: { kind: "auto" } };
    await expect(save(forged)).rejects.toMatchObject(refused);
    await save(cued);
    expect(await head()).toEqual(cued);
  });

  it("takes a presenter analysis of a packed version, and refuses words it does not hold", async () => {
    const example = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../tests/data/presenter_recordings/example.v1.json"), "utf8")) as
      { script: ScriptDocumentV2; rewordedScript: ScriptDocumentV2; submissions: PresenterAnalysisSubmissionV1[] };
    const { projectId } = example.script, submission = example.submissions[1]!;
    expect(submission.script.revision).toBe(1);
    await create(example.script);
    await save(example.rewordedScript);
    expect(await packAll(projectId)).toBe(1);
    const recordings = new PresenterRecordingsService(h.auth);
    const other = structuredClone(submission);
    other.sentences = structuredClone(example.submissions[0]!.sentences);
    await expect(recordings.publish(projectId, actor, other)).rejects.toMatchObject({ status: 409 });
    const { analysis } = await recordings.publish(projectId, actor, submission);
    expect(analysis.takes).toHaveLength(submission.takes.length);
    expect((await recordings.list(projectId, actor)).recordings.length).toBeGreaterThan(0);
  });
});

describe.skipIf(!hasPostgres)("the upgrade and a backup", () => {
  const LAST = 24;
  let postgres: DisposablePostgres;
  beforeAll(async () => { postgres = await startDisposablePostgres(); });
  afterAll(() => { postgres?.stop(); });
  /** Every row as PostgreSQL holds it: its place on disk, the transaction that wrote it, and its columns. */
  const stored = async (h: Versions, columns: string) => (await h.operator.query<Record<string, unknown>>(
    `SELECT ctid::text AS place,xmin::text AS written,${columns} FROM stt_document_revisions ORDER BY project_id,revision`)).rows;
  const openedTexts = async (h: Versions, projectId: string) => await h.inTransaction(async (db) => {
    const { rows } = await db.query<StoredVersion>("SELECT " + STORED_VERSION_COLUMNS +
      " FROM stt_document_revisions r WHERE r.project_id=$1 ORDER BY r.revision", [projectId]);
    const versions = new SavedVersions(db, projectId), texts = [];
    for (const row of rows) texts.push((await versions.open(row)).document_json);
    return texts;
  });
  const write = async (h: Versions, projectId: string, actor: PrincipalRef) => {
    const random = seeded(8), saved: string[] = [];
    let document = script(projectId, random, 40);
    await h.documents.createProject(actor, { projectId, title: "Before", clientRequestId: randomUUID(), document });
    saved.push(checkedDocument(document, projectId).documentJson);
    while (saved.length <= LAST) saved.push(await saveAsBefore(h, projectId, actor, document = randomEdit(document, random)));
    return saved;
  };

  it("leaves versions saved before the upgrade untouched, and opens them byte for byte", async () => {
    await createDatabase(postgres, "versions_upgrade");
    const h = await openVersions(postgres, "versions_upgrade");
    try {
      // The tables as the release before this one made them: migration 001 and nothing from 009.
      const db = await h.pool.connect();
      try {
        await applyProjectAuthorizationMigration(db);
        await db.query(readFileSync(resolve(import.meta.dirname, "../../project-documents/migrations/001_stt_projects_documents.sql"), "utf8"));
        await db.query("INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,1,decode($2,'hex'))",
          [PROJECT_DOCUMENTS_MIGRATION, PROJECT_DOCUMENTS_MIGRATION_DIGEST]);
      } finally { db.release?.(); }
      const columns = (await h.operator.query<{ name: string }>("SELECT column_name AS name FROM information_schema.columns" +
        " WHERE table_name='stt_document_revisions' ORDER BY ordinal_position")).rows.map(({ name }) => name).join(",");
      expect(columns).not.toContain("document_delta");
      const actor = await h.actor(), projectId = randomUUID(), saved = await write(h, projectId, actor);
      const before = await stored(h, columns);
      expect(before.map(({ document_json: text }) => text)).toEqual(saved);
      await h.migrate();
      expect(await stored(h, columns)).toEqual(before);
      expect((await stored(h, "document_delta,base_revision")).every((row) => row.document_delta === null && row.base_revision === null)).toBe(true);
      expect(await openedTexts(h, projectId)).toEqual(saved);
      for (const revision of [0, 11, LAST]) {
        expect((await h.documents.getDocumentRevision(projectId, actor, revision)).document).toEqual(JSON.parse(saved[revision]!));
      }
    } finally { await h.close(); }
  });

  it("backs up and restores full and packed versions with the real command", async () => {
    const source = "vera_stt_qa_versions", target = "vera_stt_qa_restore_versions";
    await createDatabase(postgres, source);
    await createDatabase(postgres, target);
    const h = await openVersions(postgres, source), projectId = randomUUID();
    let saved: string[], rows: unknown;
    const form = "revision,document_json,document_delta,base_revision,content_digest";
    try {
      await h.migrate();
      saved = await write(h, projectId, await h.actor());
      expect(await packHistory(h, projectId, 10)).toBeGreaterThan(15);
      rows = (await h.operator.query(`SELECT ${form} FROM stt_document_revisions ORDER BY revision`)).rows;
    } finally { await h.close(); }
    const scratch = mkdtempSync(join(realpathSync(tmpdir()), "vera-2031-backup-")), root = resolve(import.meta.dirname, "../../..");
    try {
      const run = (operation: "backup" | "restore") => {
        const result = spawnSync("bash", [join(root, "scripts", `stt-qa-${operation}.sh`)], { cwd: root, encoding: "utf8", timeout: 60_000,
          env: { ...process.env, PATH: `${postgresTools}:${process.env.PATH}`, VERA_STT_MODE: "development-qa",
            VERA_STT_SOURCE_SHA: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
            VERA_STT_QA_ARCHIVE_DIR: join(scratch, "archive"), VERA_STT_QA_DATABASE_URL: h.config.databaseUrl,
            VERA_STT_QA_RESTORE_DATABASE_URL: h.config.databaseUrl.replace(source, target) } });
        return { status: result.status, stderr: result.stderr, stdout: result.stdout };
      };
      // The command refuses while anyone is connected, and closed connections take a moment to go.
      const admin = await openVersions(postgres, "postgres");
      try {
        await expect.poll(async () => (await admin.operator.query("SELECT 1 FROM pg_stat_activity WHERE datname=$1", [source])).rows.length).toBe(0);
      } finally { await admin.close(); }
      expect(run("backup")).toMatchObject({ status: 0, stderr: "" });
      expect(run("restore")).toMatchObject({ status: 0, stderr: "", stdout: expect.stringContaining("restore verified") as string });
    } finally { rmSync(scratch, { recursive: true, force: true }); }
    const restored = await openVersions(postgres, target);
    try {
      expect((await restored.operator.query(`SELECT ${form} FROM stt_document_revisions ORDER BY revision`)).rows).toEqual(rows);
      expect(await openedTexts(restored, projectId)).toEqual(saved);
      const actor = await restored.actor();
      expect((await restored.documents.getDocumentRevision(projectId, actor, 15)).document).toEqual(JSON.parse(saved[15]!));
    } finally { await restored.close(); }
  });
});
