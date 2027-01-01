import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { PresenterAnalysisSubmissionV1, ScriptDocumentV2 } from "@vera/contracts/v2";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createProjectApiHandler } from "../src/api.js";
import { applyProjectPresenterRecordingsMigration } from "../src/migration.js";
import { type PresenterAvailabilityPort, PresenterRecordingsService } from "../src/presenter-recordings.js";
import { packVersion } from "../src/version-storage.js";
import { harness, initialProject } from "./helpers.js";

vi.setConfig({ testTimeout: 120_000 });

const example = () => JSON.parse(readFileSync(new URL(
  "../../../tests/data/presenter_recordings/example.v1.json", import.meta.url), "utf8")) as {
  script: ScriptDocumentV2; rewordedScript: ScriptDocumentV2; submissions: [PresenterAnalysisSubmissionV1, PresenterAnalysisSubmissionV1];
};
const PROJECT = example().script.projectId;
const cleaners: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleaners.splice(0)) await close(); });

/** The example's script and its first shoot: every sentence read once, the ferry line without picture. */
async function setup(availability?: PresenterAvailabilityPort) {
  const h = await harness();
  cleaners.push(async () => { await h.db.close(); });
  await applyProjectPresenterRecordingsMigration(h.db);
  const { script, rewordedScript, submissions } = example();
  await h.service.createProject(h.owner, { projectId: PROJECT, title: "Harbor gate", clientRequestId: randomUUID(), document: script });
  await h.auth.changeMembership(PROJECT, h.owner, h.viewer.principalId, "viewer");
  const recordings = new PresenterRecordingsService(h.auth, undefined, undefined, availability);
  const head = () => h.service.getDocument(PROJECT, h.owner);
  /** Saves the example with "dollars" or "euros" at the end of its second sentence, keeping every word's ID. */
  const save = async (document: ScriptDocumentV2) => {
    const { revision } = await head();
    await h.service.putDocument(PROJECT, h.owner, { expectedRevision: revision, clientMutationId: randomUUID(), document });
  };
  const euros = () => save(rewordedScript);
  const dollars = () => save(script);
  const states = async () => (await recordings.status(PROJECT, h.viewer)).sentences.map(({ state }) => state);
  return { ...h, recordings, head, save, euros, dollars, states, submission: submissions[0] };
}

async function saveEditableNarration(h: Awaited<ReturnType<typeof setup>>) {
  const { document } = await h.head();
  const row = document.activeDraft.blocks.find((block) => block.type === "narration");
  if (!row) throw new Error("missing narration");
  // Match today's narration tokenizer while retaining the IDs of the words
  // in the saved recording. The historical fixture leaves periods unbound.
  row.tokens = row.tokens.map((token) => row.text[token.endOffset] === "."
    ? { ...token, value: token.value + ".", endOffset: token.endOffset + 1 } : token);
  await h.save(document);
  return row;
}

describe("recording status of the saved script", () => {
  it("names the script it read, and follows edits both ways", async () => {
    const h = await setup();
    await h.recordings.publish(PROJECT, h.owner, h.submission);
    const before = await h.recordings.status(PROJECT, h.viewer);
    const { revision, digest, document } = await h.head();
    expect(before).toMatchObject({ projectId: PROJECT, script: { documentId: document.id, revision, digest }, nothingRecorded: false });
    expect(before.sentences.map(({ state, availability }) => `${state} ${availability}`))
      .toEqual(["recorded unknown", "recorded unknown", "recorded unknown", "recorded unknown"]);
    expect(before.sentences[0]).toMatchObject({ shotOn: "2026-12-14", readings: [{ hasPicture: true }] });
    await h.euros();
    const after = await h.recordings.status(PROJECT, h.viewer);
    expect(after.sentences[1]).toMatchObject({ state: "changed", text: "It cost 3.5 million euros.",
      readings: [{ scriptText: "It cost 3.5 million dollars." }] });
    expect(after.entries).toMatchObject([{ kind: "changed" }]);
    expect(after.script.revision).toBe(revision + 1);
    await h.dollars();
    expect(await h.states()).toEqual(["recorded", "recorded", "recorded", "recorded"]);
  });

  it("previews the exact saved row edit, retaining unchosen removal evidence without writing", async () => {
    const h = await setup();
    await h.recordings.publish(PROJECT, h.owner, h.submission);
    const row = await saveEditableNarration(h);
    const before = await h.head();
    const status = await h.recordings.status(PROJECT, h.owner);
    const at = row.text.indexOf("dollars");
    expect(at).toBeGreaterThanOrEqual(0);
    const command = { kind: "edit_narration_text", rowId: row.id, startOffset: at,
      endOffset: at + "dollars".length, insertedText: "euros", editId: randomUUID() };
    const request = { script: status.script, commands: [command] };
    const preview = await h.recordings.previewEdit(PROJECT, h.owner, request);
    expect(preview).toMatchObject({ script: status.script, touched: [{ effect: "changed" }], retainedRemovals: [] });
    expect(preview.proposalDigest).toBe(preview.retainedDigest);
    const punct = await h.recordings.previewEdit(PROJECT, h.owner, { ...request, commands: [{ ...command,
      startOffset: row.text.length - 1, endOffset: row.text.length, insertedText: "!" }] });
    expect(punct.touched).toEqual([]);
    const removal = await h.recordings.previewEdit(PROJECT, h.owner, { ...request, commands: [{ ...command,
      startOffset: 0, endOffset: row.text.indexOf("It cost"), insertedText: "" }] });
    expect(removal.touched).toMatchObject([{ effect: "removed", sentence: { choice: "none" } }]);
    expect(removal.retainedRemovals).toMatchObject([{ rowId: row.id, entry: { readings: [],
      recordedEvidence: { readings: [{ readingId: status.sentences[0]!.readings[0]!.readingId }] } } }]);
    expect(removal.retainedDigest).not.toBe(removal.proposalDigest);
    await expect(h.recordings.previewEdit(PROJECT, h.viewer, request)).rejects.toMatchObject({ status: 403 });
    for (const script of [{ ...status.script, revision: status.script.revision + 1 },
      { ...status.script, documentId: randomUUID() }, { ...status.script, digest: `sha256:${"0".repeat(64)}` }]) {
      await expect(h.recordings.previewEdit(PROJECT, h.owner, { ...request, script })).rejects.toMatchObject({ status: 409 });
    }
    for (const invalid of [{ ...request, document: before.document }, { ...request, commands: [] },
      { ...request, commands: [{ ...command, availability: "available" }] },
      { ...request, commands: [{ ...command, insertedText: "a".repeat(65537) }] }]) {
      await expect(h.recordings.previewEdit(PROJECT, h.owner, invalid)).rejects.toMatchObject({ status: 400 });
    }
    expect(await h.head()).toEqual(before);
    expect(await h.recordings.status(PROJECT, h.owner)).toEqual(status);
  });

  it.each(["saved head", "edit permission"] as const)("rechecks %s after suspended availability", async (change) => {
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const suspended = new Promise<void>((resolve) => { release = resolve; });
    const availability = vi.fn<PresenterAvailabilityPort>(async (_project, ids) => {
      entered();
      await suspended;
      return new Map(ids.map((id) => [id, "available"]));
    });
    const h = await setup(availability);
    await h.auth.changeMembership(PROJECT, h.owner, h.editor.principalId, "editor");
    await h.recordings.publish(PROJECT, h.owner, h.submission);
    const row = await saveEditableNarration(h);
    const before = await h.head();
    const at = row.text.indexOf("dollars");
    expect(at).toBeGreaterThanOrEqual(0);
    const preview = h.recordings.previewEdit(PROJECT, h.editor, {
      script: { documentId: before.document.id, revision: before.revision, digest: before.digest },
      commands: [{ kind: "edit_narration_text", rowId: row.id, startOffset: at,
        endOffset: at + "dollars".length, insertedText: "euros", editId: randomUUID() }],
    });
    // Observe early completion as a failure rather than hanging at the barrier.
    const outcome = preview.then((value) => ({ value }), (error: unknown) => ({ error }));
    const saved = async () => ({
      head: await h.head(),
      revisions: (await h.db.query("SELECT * FROM stt_document_revisions ORDER BY revision")).rows,
    });
    try {
      await Promise.race([started, outcome.then(() => { throw new Error("preview completed before availability"); })]);
      expect(availability).toHaveBeenCalledTimes(1);
      expect(await h.head()).toEqual(before);
      if (change === "saved head") {
        await h.save({ ...before.document, title: "Concurrent owner save" });
        expect((await h.head()).revision).toBe(before.revision + 1);
      } else {
        await h.auth.changeMembership(PROJECT, h.owner, h.editor.principalId, "viewer");
        expect(await h.head()).toEqual(before);
      }
      const afterConcurrentChange = await saved();
      release();
      expect(await outcome).toMatchObject({ error: { status: change === "saved head" ? 409 : 403 } });
      expect(await saved()).toEqual(afterConcurrentChange);
    } finally {
      release();
      await outcome;
    }
  });

  it("asks for the files by recording ID, and an offline recording does not come back when its words are typed back", async () => {
    let state: "available" | "offline" = "offline";
    const asked = vi.fn<PresenterAvailabilityPort>((_project, ids) => Promise.resolve(new Map(ids.map((id) => [id, state]))));
    const h = await setup(asked);
    await h.recordings.publish(PROJECT, h.owner, h.submission);
    // Its drive is away, but nobody has touched the script.
    expect((await h.recordings.status(PROJECT, h.viewer)).sentences[1]).toMatchObject({ state: "recorded", availability: "offline" });
    expect(asked).toHaveBeenCalledWith(PROJECT, (await h.recordings.list(PROJECT, h.owner)).recordings.map(({ recordingId }) => recordingId));
    await h.euros();
    await h.dollars();
    expect((await h.recordings.status(PROJECT, h.viewer)).sentences[1]).toMatchObject({ state: "changed", waitingForRecording: true });
    expect(await h.states()).toEqual(["recorded", "changed", "recorded", "recorded"]);
    // More saves than one page of history do not make it forget.
    const { document } = await h.head();
    for (let save = 0; save < 55; save += 1) await h.save({ ...document, title: `Harbor gate ${save}` });
    expect(await h.states()).toEqual(["recorded", "changed", "recorded", "recorded"]);
    state = "available";
    expect(await h.states()).toEqual(["recorded", "recorded", "recorded", "recorded"]);
  });

  it("reads scripts stored as differences, both the recorded one and those saved since", async () => {
    let state: "available" | "offline" = "available";
    const h = await setup((_project, ids) => Promise.resolve(new Map(ids.map((id) => [id, state]))));
    await h.save({ ...example().script, title: "Harbor gate, shoot day" });
    const { document, revision, digest } = await h.head();
    await h.recordings.publish(PROJECT, h.owner, { ...h.submission, script: { documentId: document.id, revision, digest } });
    /** Stores every version but the first as its difference from the first. */
    const pack = async () => {
      const { rows: [base, ...later] } = await h.db.query<{ revision: number; document_json: string | null; content_digest: string }>(
        "SELECT revision,document_json,content_digest FROM stt_document_revisions ORDER BY revision");
      await h.db.query("ALTER TABLE stt_document_revisions DISABLE TRIGGER USER");
      for (const row of later) {
        if (row.document_json === null) continue;
        const delta = packVersion(row.document_json, base!.document_json!, row.content_digest);
        expect(delta).toBeDefined();
        await h.db.query("UPDATE stt_document_revisions SET document_json=NULL,document_delta=$2,base_revision=$3 WHERE revision=$1",
          [row.revision, delta, base!.revision]);
      }
      await h.db.query("ALTER TABLE stt_document_revisions ENABLE TRIGGER USER");
    };
    await pack();
    expect(await h.states()).toEqual(["recorded", "recorded", "recorded", "recorded"]);
    state = "offline";
    await h.euros();
    await h.dollars();
    await pack();
    expect(await h.states()).toEqual(["recorded", "changed", "recorded", "recorded"]);
    // A damaged difference is never read as something else.
    await h.db.query("ALTER TABLE stt_document_revisions DISABLE TRIGGER USER");
    await h.db.query("UPDATE stt_document_revisions SET document_delta='\\x00' WHERE revision=$1", [revision]);
    await expect(h.recordings.status(PROJECT, h.viewer)).rejects.toMatchObject({ status: 503, metadata: { operationCode: "SAVED_VERSION_DAMAGED" } });
  });

  it("dates a changed sentence by the save that gave it its words, reading only a few of many saves", async () => {
    const h = await setup();
    await h.recordings.publish(PROJECT, h.owner, h.submission);
    const other = (n: number) => h.save({ ...example().script, title: `Harbor gate ${n}` });
    for (let n = 0; n < 20; n += 1) await other(n);
    await h.euros();
    const { revision } = await h.head();
    for (let n = 0; n < 40; n += 1) await h.save({ ...example().rewordedScript, title: `Harbor gate, in euros ${n}` });
    await h.db.exec("ALTER TABLE stt_document_revisions DISABLE TRIGGER USER;" +
      "UPDATE stt_document_revisions SET created_at='2026-12-01T00:00:00Z'::timestamptz + revision * interval '1 hour';" +
      "ALTER TABLE stt_document_revisions ENABLE TRIGGER USER;");
    const query = vi.spyOn(h.db, "query");
    const { entries } = await h.recordings.status(PROJECT, h.viewer);
    expect(entries.map(({ kind, changedAt, addedAt }) => [kind, changedAt, addedAt]))
      .toEqual([["changed", new Date(Date.parse("2026-12-01T00:00:00Z") + revision * 3_600_000).toISOString(), null]]);
    expect(entries[0]!.changed.map(([from, to]) => entries[0]!.quote.slice(from, to))).toEqual(["euros"]);
    const opened = query.mock.calls.filter(([sql]) => sql.includes("document_delta") && sql.includes("r.revision=$2"));
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.length).toBeLessThanOrEqual(8);
  });

  it("a damaged version in History costs only the date, never the list", async () => {
    const h = await setup();
    await h.recordings.publish(PROJECT, h.owner, h.submission);
    await h.euros();
    for (let n = 0; n < 6; n += 1) await h.save({ ...example().rewordedScript, title: `Harbor gate ${n}` });
    const { revision } = await h.head();
    const intact = await h.recordings.status(PROJECT, h.viewer);
    expect(intact.entries).toMatchObject([{ kind: "changed", changedAt: expect.any(String) as string }]);
    await h.db.query("ALTER TABLE stt_document_revisions DISABLE TRIGGER USER");
    await h.db.query("UPDATE stt_document_revisions SET content_digest=$2 WHERE revision>1 AND revision<$1", [revision, `sha256:${"0".repeat(64)}`]);
    expect(await h.recordings.status(PROJECT, h.viewer)).toEqual({ ...intact, entries: [{ ...intact.entries[0], changedAt: null }] });
  });

  it("answers 'unknown' when asking for the files fails", async () => {
    const h = await setup(() => Promise.reject(new Error("no Mac")));
    await h.recordings.publish(PROJECT, h.owner, h.submission);
    expect((await h.recordings.status(PROJECT, h.viewer)).sentences[0]).toMatchObject({ state: "recorded", availability: "unknown" });
  });

  it("changes nothing: a script never recorded keeps its saved bytes", async () => {
    const h = await setup();
    const saved = async () => (await h.db.query("SELECT * FROM stt_document_heads")).rows;
    const revisions = async () => (await h.db.query("SELECT count(*) FROM stt_document_revisions")).rows;
    const before = [await saved(), await revisions()];
    const status = await h.recordings.status(PROJECT, h.viewer);
    expect(status).toMatchObject({ nothingRecorded: true, removed: [] });
    expect(new Set(status.sentences.map(({ state }) => state))).toEqual(new Set(["never_recorded"]));
    expect(status.entries).toHaveLength(3);
    expect([await saved(), await revisions()]).toEqual(before);
  });

  it("keeps projects apart, and is a read only", async () => {
    const h = await setup();
    await h.recordings.publish(PROJECT, h.owner, h.submission);
    const other = initialProject();
    await h.service.createProject(h.owner, other);
    expect(await h.recordings.status(other.projectId, h.owner)).toMatchObject({ nothingRecorded: true, sentences: [] });
    await expect(h.recordings.status(other.projectId, h.viewer)).rejects.toMatchObject({ status: 403 });
    await expect(h.recordings.status(randomUUID(), h.owner)).rejects.toMatchObject({ status: 403 });

    const api = createProjectApiHandler({ authorization: h.auth, documents: h.service, presenterRecordings: h.recordings,
      identity: { authenticate: (request) => Promise.resolve({ issuer: "https://trusted.suite.test", subject: request.headers.get("x-who")! }) } });
    const send = async (path: string, method = "GET", who = "viewer") => {
      const reply = await api(new Request(`https://offline.test/v1/projects/${PROJECT}/presenter-recordings/status${path}`, { method, headers: { "x-who": who } }));
      return { status: reply.status, body: await reply.json() as unknown };
    };
    expect(await send("")).toEqual({ status: 200, body: await h.recordings.status(PROJECT, h.owner) });
    expect((await send("", "GET", "stranger")).status).toBe(403);
    expect((await send("?availability=offline")).status).toBe(400);
    expect((await send(`/${randomUUID()}`)).status).toBe(404);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect((await send("", method, "owner")).status).toBe(404);
  });
});
