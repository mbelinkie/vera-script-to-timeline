import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";
import type { NarrationBlockV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import { ProjectCommentService } from "@vera/project-documents";
import { chromium, type Page } from "playwright";
import { longScript } from "../../../../scripts/long-script.mjs";
import { extrasDocumentFor } from "../../../project-documents/test/helpers.js";
import { accountFixture } from "../account-fixture.js";
import { THREADS } from "../comment-design.js";
import { narration, watchSockets } from "../next-live-studio.js";
import { sharedNextHost } from "../shared-next-host.js";
import type { Person } from "./model.js";
import { scriptOf } from "./projection.js";
import type { Mode, Resource } from "./report.js";

const compilerFixture = async (name: string) => (JSON.parse(await readFile(new URL(
  `../../../../tests/data/authoring_v2/issue_173/compiler/${name}.input.golden.json`, import.meta.url,
), "utf8")) as { document: ScriptDocumentV2 }).document;

async function seed(projectId: string, documentId: string) {
  const full = longScript(300, 17);
  const medium = longScript(300, 24);
  const long = longScript(300, 32);
  const rows = full.activeDraft.blocks.map((row, index) =>
    (index % 3 === 1 ? medium.activeDraft.blocks[index] : index % 3 === 2 ? long.activeDraft.blocks[index] : row) as NarrationBlockV2);
  const [bracket, note, visual] = await Promise.all([
    compilerFixture("root-child-overlay-return"),
    compilerFixture("editor-note-marker"),
    compilerFixture("selected-clip-ntsc"),
  ]);
  const rich = bracket.activeDraft.blocks[0] as NarrationBlockV2;
  const clip = (extrasDocumentFor(projectId).document.activeDraft.blocks[1] as NarrationBlockV2).primaryVisualSequence!.slots[0]!;
  if (clip.kind !== "content" || clip.payload.kind !== "visual") throw new Error("Missing synthetic clip payload");
  const selectedSourceRange = { startFrame: 0, durationFrames: 24 };
  const noteItem = note.activeDraft.supportingItems[0]!;
  if (noteItem.placement.kind !== "point" || noteItem.placement.anchor.kind !== "word") throw new Error("Missing editor note anchor");

  for (const [index, row] of rows.entries()) {
    if (index % 20 !== 9) continue;
    const sequence = structuredClone(rich.primaryVisualSequence!);
    const [base, cutaway, back] = sequence.slots;
    if (base?.kind !== "content" || cutaway?.kind !== "content" || cutaway.boundaryBefore.kind !== "spoken_word" ||
        back?.kind !== "return") throw new Error("Missing bracket fixture");
    const anchor = (at: number) => ({ affinity: "before" as const, anchorVersion: 1, blockId: row.id, tokenId: row.tokens[at]!.id, quotedWord: row.tokens[at]!.value });
    sequence.id = row.primaryVisualSequence!.id;
    base.id = row.primaryVisualSequence!.slots[0]!.id;
    base.payload = { ...clip.payload, payloadId: randomUUID(), selectedSourceRange };
    cutaway.id = randomUUID();
    cutaway.relation = { kind: "cutaway", parentSlotId: base.id };
    cutaway.boundaryBefore.anchor = anchor(3);
    back.id = randomUUID();
    back.parentSlotId = base.id;
    back.inpoint = anchor(8);
    row.primaryVisualSequence = sequence;
    full.activeDraft.supportingItems.push({ ...noteItem, id: randomUUID(), orderKey: `note-${index}`,
      placement: { kind: "point", anchor: { kind: "word", anchor: anchor(2) } } });
  }
  const clipRow = (visual.activeDraft.blocks[0] as VisualOnlyBlockV2);
  clipRow.payload.audioPolicy = "mute";
  const extra = narration("The deck log records a second crossing as the fog begins to lift.");
  const noteRow = narration("Check whether the bell can be heard from the far side of the harbor.");
  full.projectId = projectId;
  full.id = documentId;
  full.activeDraft.blocks = [...rows, extra];
  const top = { sectionId: null, parentRowId: null, bundleId: randomUUID() };
  // Authoring stores Extras as Stash rows with an original Draft position.
  const commands: Parameters<typeof applyRowEditV2>[2][] = [
    { kind: "stash_rows", rowIds: [extra.id], bundleId: randomUUID() },
    { kind: "create_stash_note", ...top, row: noteRow, afterRowId: null },
    { kind: "create_stash_clip", ...top, bundleId: randomUUID(), row: clipRow, afterRowId: noteRow.id },
  ];
  let document = full;
  for (const command of commands) {
    const result = applyRowEditV2(document, document.rowEditRevision ?? 0, command);
    if (!result.ok) throw new Error(`Invalid heavy-use fixture: ${JSON.stringify(result.diagnostics)}`);
    document = result.document;
  }
  return { document, clipRow, rows };
}

const appName = "vera-authoring-heavy-use";

function catalogStats(h: Awaited<ReturnType<typeof sharedNextHost>>) {
  return async (): Promise<NonNullable<Resource["postgres"]>> => {
    const result = await h.admin.query<NonNullable<Resource["postgres"]>>(`
      WITH runtime AS (
        SELECT pid, state FROM pg_stat_activity WHERE datname = current_database() AND usename = $1 AND application_name = $2
      )
      SELECT (SELECT count(*)::int FROM runtime) AS connections,
        (SELECT count(*)::int FROM runtime WHERE state = 'active') AS active,
        (SELECT count(*)::int FROM runtime WHERE state = 'idle') AS idle,
        (SELECT count(*)::int FROM runtime WHERE state LIKE 'idle in transaction%') AS "idleInTransaction",
        (SELECT count(*)::int FROM pg_locks JOIN runtime USING (pid)) AS locks,
        (SELECT count(*)::int FROM pg_locks JOIN runtime USING (pid) WHERE NOT granted) AS "waitingLocks",
        (SELECT deadlocks::int FROM pg_stat_database WHERE datname = current_database()) AS deadlocks
    `, [h.config.databaseUser, appName]);
    return result.rows[0]!;
  };
}

export async function heavyUseFixture(mode: Mode) {
  const pg = mode === "postgres" ? await sharedNextHost(undefined, false, appName) : undefined;
  const memory = pg ? undefined : await accountFixture(false, 50);
  const projectId = pg?.projectId ?? memory!.projectId;
  const service = pg?.documents ?? memory!.documents;
  const principal = (who: Person) => pg?.as(who) ?? memory!.actors[who]!;
  const comments = pg?.comments ?? new ProjectCommentService(memory!.pool, memory!.auth);
  const saved = () => service.getDocument(projectId, principal("owner"));
  const readComments = () => comments.getComments(projectId, principal("owner"));
  const browsers: Awaited<ReturnType<typeof chromium.launch>>[] = [];
  const stop = async () => {
    try { await Promise.all(browsers.map(browser => browser.close())); }
    finally { await (pg?.stop() ?? memory!.stop()); }
  };
  try {
    const { revision, document: original } = await saved();
    const { document, clipRow, rows } = await seed(projectId, original.id);
    await service.putDocument(projectId, principal("owner"), { expectedRevision: revision, clientMutationId: randomUUID(), document });
    let commentRevision = 0;
    for (const [index, thread] of THREADS.entries()) {
      const row = rows[index * 17]!;
      const threadId = randomUUID();
      for (const [i, message] of thread.messages.entries()) {
        const common = { threadId, messageId: randomUUID(), body: message.body, mentionActorIds: [] };
        const receipt = await comments.applyOperation(projectId, principal(i % 2 ? "editor" : "owner"), {
          expectedCommentRevision: commentRevision, clientMutationId: randomUUID(),
          operation: i ? { kind: "reply", ...common } : { kind: "create", ...common,
            ...(thread.type && { type: thread.type }), anchor: { kind: "block", blockId: row.id } },
        });
        commentRevision = receipt.commentRevision;
      }
    }
    const open = async (who: Person, prepare: (page: Page) => Promise<void>) => {
      const query = "&panel=stash" + (who === "owner" ? "&stash-view=script" : "");
      if (pg) return await pg.open(who, query, undefined, async page => { await prepare(page); await watchSockets(page); });
      const browser = await chromium.launch();
      browsers.push(browser);
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await context.addCookies([{ name: "qa_account", value: memory!.cookies[who]!.slice("qa_account=".length),
        url: memory!.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await prepare(page);
      await watchSockets(page);
      await page.goto(`${memory!.origin}/next/?project=${projectId}${query}`);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      return page;
    };
    const liveStateLength = async () => {
      const sql = "SELECT length(state_base64) AS length FROM " +
        (pg ? "stt_authoring." : "") + "stt_live_heads WHERE project_id=$1";
      if (pg) return (await pg.admin.query<{ length: number }>(sql, [projectId])).rows[0]?.length ?? null;
      const client = await memory!.pool.connect();
      try { return (await client.query<{ length: number }>(sql, [projectId])).rows[0]?.length ?? null; }
      finally { client.release?.(); }
    };
    return { saved, readComments, open, stop, clipRow, initial: scriptOf(document), liveStateLength, pgStats: pg && catalogStats(pg) };
  } catch (error) {
    await stop();
    throw error;
  }
}
