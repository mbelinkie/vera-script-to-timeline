/**
 * #540 measurement, run by hand against an EMPTY disposable database:
 *
 *   VERA_STT_QA_TEST_DATABASE_URL=postgres://…/vera_stt_qa_<unique> \
 *     npx tsx packages/project-service-host/test/history-size-simulation.ts <live|next> <words> <hours> [keys per change]
 *
 * `live` is two people typing in one script through the real collaboration hub, clients, row-edit
 * command and PostgreSQL. Simulated time replaces the two-second save timer with a save after every
 * two seconds of typing, so an hour runs in minutes and stores the same rows.
 * Every change re-checks the whole script, so long runs send several keys per change (7 is two seconds
 * of typing): full copies are unaffected, and a short run at 1 measures the per-keystroke log.
 * `next` is one person in the rebuilt /next editor, which saves the whole script after each input.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { PrincipalRef } from "@vera/contracts";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthorizationService } from "@vera/project-authorization";
import { CollaborationClient, CollaborationHub, ProjectCollaborationService,
  type CollaborationConnection, type JsonObject } from "@vera/project-collaboration";
import { ProjectDocumentService } from "@vera/project-documents";

import { applyQaMigrations } from "../src/migrate.js";
import { createQaPgPool } from "../src/pg-pool.js";
import { parseQaConfig } from "../src/qa-config.js";

const WORDS_PER_ROW = 25;
const SAVE_EVERY_MS = 2_000;
const KEYS_PER_SECOND = 3.5; // About 40 words a minute while the person is actually typing.
const [mode = "live", wordCount = "3000", hourCount = "1", perChange = "1"] = process.argv.slice(2);

// Real English prose, so compression behaves as it would on a real script.
const prose = readFileSync(new URL("../../../docs/Script-to-Timeline Product Spec - Fable Rev2.md", import.meta.url), "utf8")
  .replace(/[^A-Za-z0-9,.;:'\s-]/gu, " ").split(/\s+/u).filter((word) => /[a-z]/iu.test(word));
let nextWord = 0;
const words = (count: number): string =>
  Array.from({ length: count }, () => prose[nextWord++ % prose.length]!).join(" ");

let seed = 540;
const random = (): number => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };

function narration(text: string): NarrationBlockV2 {
  const id = randomUUID();
  return {
    type: "narration", id, orderKey: `row-${id}`, text, version: 1,
    tokens: [...text.matchAll(/\S+/gu)].map((match) => ({ id: randomUUID(), value: match[0],
      startOffset: match.index, endOffset: match.index + match[0].length })),
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{ id: randomUUID(), kind: "content",
      relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval", version: 1 }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [],
  } as unknown as NarrationBlockV2;
}

/** A person writing at the end of one row at a time, backspacing now and then, pausing to think. */
class Writer {
  private row = ""; private left = 0; private queue = ""; busyUntil = 0; keys = 0;
  constructor(private readonly offset: number) {}
  /** The next edit command, or undefined while this person is thinking. */
  step(document: ScriptDocumentV2, at: number) {
    if (at < this.busyUntil) return undefined;
    const rows = document.activeDraft.blocks.filter((block): block is NarrationBlockV2 => block.type === "narration");
    if (this.left <= 0) {
      this.row = rows[(Math.floor(random() * rows.length / 2) * 2 + this.offset) % rows.length]!.id;
      this.left = 40 + Math.floor(random() * 160);
      this.queue = ` ${words(40)}`;
      // Half of an hour is spent reading, talking and thinking rather than typing.
      this.busyUntil = at + this.left * 1000 / KEYS_PER_SECOND * 2 * random();
      return undefined;
    }
    const row = rows.find((block) => block.id === this.row)!;
    const end = row.text.length;
    const count = Number(perChange);
    this.left -= count; this.keys += count;
    this.busyUntil = at + count * 1000 / KEYS_PER_SECOND;
    const back = random() < 0.06 && end > 1;
    const typed = this.queue.slice(0, count);
    if (!back) this.queue = this.queue.slice(count);
    return { kind: "edit_narration_text" as const, rowId: this.row, startOffset: back ? end - 1 : end,
      endOffset: end, insertedText: back ? "" : typed, editId: randomUUID() };
  }
}

function edited(document: ScriptDocumentV2, command: Parameters<typeof applyRowEditV2>[2]): ScriptDocumentV2 {
  const result = applyRowEditV2(document, document.rowEditRevision ?? 0, command);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.document;
}

async function join(hub: CollaborationHub, projectId: string, principal: PrincipalRef): Promise<CollaborationClient> {
  const client = new CollaborationClient();
  const joined: { connection?: CollaborationConnection } = {};
  const early: Uint8Array[] = [];
  client.attach({ send: (bytes) => { if (joined.connection) joined.connection.receive(bytes); else early.push(bytes); },
    close: () => undefined });
  const connection = joined.connection = await hub.connect(projectId, principal, {
    send: (bytes) => { queueMicrotask(() => { client.receive(bytes); }); },
    close: (code, reason) => { throw new Error(`closed ${code} ${reason}`); } });
  for (const bytes of early) connection.receive(bytes);
  await client.whenSynced();
  return client;
}

const sha = "a".repeat(40);
const config = parseQaConfig({ VERA_STT_MODE: "development-qa", VERA_STT_QA_HOST: "127.0.0.1",
  VERA_STT_QA_PORT: "38429", VERA_STT_QA_DATABASE_URL: process.env.VERA_STT_QA_TEST_DATABASE_URL,
  VERA_STT_QA_IDENTITY_FILE: "/private/vera-qa-synthetic-identity.json", VERA_STT_SOURCE_SHA: sha }, sha);
const pool = createQaPgPool(config);
await applyQaMigrations(pool, config);
const db = await pool.connect();
if ((await db.query("SELECT id FROM stt_projects LIMIT 1")).rows.length) throw new Error("Use an empty database.");
const auth = new ProjectAuthorizationService(pool);
const documents = new ProjectDocumentService(pool, auth);
const actor = (subject: string) => auth.resolveActor({ issuer: "urn:vera:stt:development-qa", subject });
const [first, second] = [await actor("synthetic-writer-1"), await actor("synthetic-writer-2")];
const projectId = randomUUID();
const initial: ScriptDocumentV2 = {
  schemaVersion: "script-document/v2", id: randomUUID(), projectId, title: "Simulated script",
  activeDraft: { blocks: [{ type: "section", id: randomUUID(), title: "Opening", orderKey: "a", version: 1 },
    ...Array.from({ length: Math.ceil(Number(wordCount) / WORDS_PER_ROW) }, () => narration(words(WORDS_PER_ROW)))],
  supportingItems: [] },
  ideaOutline: [], extras: [], liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"0".repeat(64)}`,
};
await documents.createProject(first, { projectId, title: `Simulated ${mode} script`, clientRequestId: randomUUID(), document: initial });
await auth.changeMembership(projectId, first, second.principalId, "editor");

/** How long each save took, so storing a version differently can be compared (#2031). */
const saves: number[] = [];
async function timed<T>(save: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try { return await save(); } finally { saves.push(performance.now() - started); }
}
const saveMs = (part: number): number => Math.round((saves.toSorted((a, b) => a - b)[Math.floor(saves.length * part)] ?? 0) * 10) / 10;

const TABLES = ["stt_document_revisions", "stt_live_updates", "stt_live_materializations", "stt_live_heads", "stt_document_heads"];
async function report(label: string, keys: number): Promise<void> {
  const sizes = await db.query<{ name: string; bytes: string; n: string }>(
    TABLES.map((name) => `SELECT '${name}' AS name, pg_total_relation_size('${name}')::text AS bytes,` +
      ` (SELECT count(*) FROM ${name})::text AS n`).join(" UNION ALL "));
  const total = await db.query<{ bytes: string }>("SELECT pg_database_size(current_database())::text AS bytes");
  const script = await db.query<{ raw: string; stored: string }>("SELECT octet_length(document_json)::text AS raw," +
    " pg_column_size(document_json)::text AS stored FROM stt_document_heads");
  process.stdout.write(JSON.stringify({ label, keys, saves: saves.length, saveMs: { median: saveMs(0.5), slowest5Percent: saveMs(0.95) }, databaseMB: Number(total.rows[0]!.bytes) / 1e6,
    scriptKB: Number(script.rows[0]!.raw) / 1e3, scriptStoredKB: Number(script.rows[0]!.stored) / 1e3,
    tables: Object.fromEntries(sizes.rows.map((row) => [row.name, `${row.n} rows, ${(Number(row.bytes) / 1e6).toFixed(1)} MB`])) }) + "\n");
}

const writers = [new Writer(0), new Writer(1)];
const REPORT_EVERY_MS = Number(hourCount) * 900_000;
const keys = (): number => writers.reduce((sum, writer) => sum + writer.keys, 0);
const end = Number(hourCount) * 3_600_000;
await report("start", 0);
if (mode === "live") {
  const collaboration = new ProjectCollaborationService(pool, auth, documents, { materializeDelayMs: 2 ** 30 });
  const hub = new CollaborationHub(collaboration, { revalidateIntervalMs: 0 });
  const clients = [await join(hub, projectId, first), await join(hub, projectId, second)];
  let saveAt = Infinity;
  for (let at = 0; at < end; at += 100) {
    for (const [index, client] of clients.entries()) {
      const document = (): ScriptDocumentV2 => (client.read() as unknown as { document: ScriptDocumentV2 }).document;
      if (at < writers[index]!.busyUntil) continue;
      const before = document();
      const command = writers[index]!.step(before, at);
      if (!command) continue;
      const after = edited(before, command);
      client.change((root) => { root.document = after as unknown as JsonObject; });
      await client.whenSynced();
      if (saveAt === Infinity) saveAt = at + SAVE_EVERY_MS;
    }
    if (at >= saveAt) { await timed(() => collaboration.flush(projectId)); saveAt = Infinity; }
    if ((at + 100) % REPORT_EVERY_MS === 0) await report(`${(at + 100) / 60_000} min`, keys());
  }
  await hub.close();
  for (const client of clients) client.destroy(); // Each keeps a presence timer alive.
} else {
  let document = initial, revision = 0;
  for (let at = 0; at < end; at += 100) {
    const command = writers[0]!.step(document, at);
    if (command) {
      document = edited(document, command);
      const next = document;
      revision = (await timed(() => documents.putDocument(projectId, first, { expectedRevision: revision,
        clientMutationId: randomUUID(), document: next }))).revision;
    }
    if ((at + 100) % REPORT_EVERY_MS === 0) await report(`${(at + 100) / 60_000} min`, keys());
  }
}
db.release?.();
await pool.close();
