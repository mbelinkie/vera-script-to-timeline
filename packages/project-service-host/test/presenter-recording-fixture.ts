import { createHash, randomUUID } from "node:crypto";
import type { NarrationBlockV2, PresenterAnalysisSubmissionV1, ScriptDocumentV2 } from "@vera/contracts/v2";
import { presenterScript, spokenWords } from "@vera/contracts/presenter-sentences";
import type { PresenterAvailabilityV2 } from "@vera/contracts/presenter-recording-status";
import { accountFixture } from "./account-fixture.js";
import { bank, base, camera, clip, cutaway, follow, housing, ferry, HOUSING, narration, ORDER, rows, TEXT, two, type Row } from "./review-pilot/harbor.js";

// #1929: the script in design r6.3's pictures F1 to F5, saved and recorded for real.
// Its rows are the sample's own; only the edits the pictures show are made to them.

type Edits = [from: string, to: string][];
const rowText = (n: number) => (rows[n as keyof typeof rows]() as unknown as NarrationBlockV2).text;
const three = (edits: Edits = []) => narration(3, TEXT[3], () => [base(31, clip(31, "Harbor mouth · tide running out"))], undefined, edits);
const five = (edits: Edits = []) => narration(5, HOUSING, at => [base(51, housing()), follow(52, at("A ferry wake"), ferry())], undefined, edits);
/** r6, whose cutaway ends at the given words. */
const six = (back = "When we") => narration(6, rowText(6),
  at => [base(61, camera("wide")), ...cutaway(62, 61, at("The band"), at(back), clip(62, "Dark band below the high-water mark"))]);
const seven = (edits: Edits = []) => narration(7, rowText(7),
  at => [base(71, camera("tight")), ...cutaway(72, 71, at("A ferry"), at("Then the"), clip(72, "Channel light · wake reaches the piling"))], undefined, edits);
const nine = (edits: Edits = []) => narration(9, rowText(9), () => [base(91, clip(91, "Narrow opening at the housing"))], undefined, edits);
const thirteen = (edits: Edits = []) => narration(13, rowText(13),
  () => (rows[13]() as unknown as NarrationBlockV2).primaryVisualSequence!.slots, undefined, edits);

const EDITED = {
  6: () => six("and the buildup"),
  3: () => three([["You can", "From the end of the pier, you can"], [" if you stand at the end of the pier", ""]]),
  5: () => five([["push water past", "push water into"]]),
  9: () => nine([["enough to explain the", "enough to account for the"]]),
  13: () => thirteen([["first two months", "first three months"]]),
  7: () => seven([["second gauge", "third gauge"], ["two lines separate", "two readings drift apart"]]),
};
/** r2's Graphic names a template this host does not have, which would open its own message over the list. */
const PLAIN = { 2: () => two(false) };
const later = ORDER.filter(n => n !== 17);

/** Every save, oldest first: when, and the whole script. */
const saves = (): [at: string, document: () => ScriptDocumentV2][] => {
  const done: Record<number, () => Row> = { ...PLAIN };
  const next = (...changed: (keyof typeof EDITED)[]) => {
    for (const n of changed) done[n] = EDITED[n];
    const change = { ...done };
    return () => bank({ change });
  };
  return [
    ["2026-12-02T15:00:00Z", next()],
    ["2026-12-08T15:00:00Z", next(6)],
    ["2026-12-09T15:00:00Z", next(3)],
    ["2026-12-10T15:00:00Z", next(5)],
    ["2026-12-11T15:00:00Z", next(9)],
    ["2026-12-12T15:00:00Z", next(13)],
    ["2026-12-13T15:00:00Z", next(7)],
  ];
};

export interface Shoot { recording: "camera" | "sound" | "offline"; row: string; sentences: number[]; said?: number }
const sha = (name: string) => "sha256:" + createHash("sha256").update(name).digest("hex");

/** An analysis of the saved script in which each take reads the named sentences of a row, or only the first `said` words of them. */
export function analysis(document: ScriptDocumentV2, saved: { revision: number; digest: string }, takes: Shoot[]): PresenterAnalysisSubmissionV1 {
  const narrated = document.activeDraft.blocks.filter((block): block is NarrationBlockV2 => block.type === "narration");
  const tokens = new Map(narrated.flatMap(row => row.tokens).map(token => [token.id, token.value]));
  const sentences = presenterScript(narrated).sentences.filter(sentence => sentence.spoken.length > 0);
  const names = [...new Set(takes.map(({ recording }) => recording))];
  const clocks = new Map(names.map(name => [name, { ms: 0, heard: 0, order: 0 }]));
  const published = takes.map(({ recording, row, sentences: read, said: limit }) => {
    const clock = clocks.get(recording)!, from = clock.ms;
    const inRow = sentences.filter(sentence => sentence.rowId === row);
    const readings = read.map(index => {
      const sentence = inRow[index]!, firstHeard = clock.heard, count = Math.min(limit ?? Infinity, sentence.words.length);
      const words = sentence.words.map(({ wordId }, at) => {
        const word = { scriptWordId: wordId, camera: recording === "sound" ? "off" : "on" };
        if (at >= count) return { ...word, heard: null, timing: "missing", startMs: null, endMs: null };
        const startMs = clock.ms, heard = clock.heard++;
        clock.ms += 200;
        return { ...word, heard: { first: heard, last: heard }, timing: "measured", startMs, endMs: startMs + 160 };
      });
      return { sentenceIndex: sentences.indexOf(sentence), cut: null, noCutReason: "not_worked_out",
        said: { firstHeard, words: sentence.words.slice(0, count).map(word => spokenWords(word.text).join("") || word.text) }, words,
        differences: count < words.length ? [{ kind: "omitted", scriptFrom: count, scriptTo: words.length, saidFrom: count, saidTo: count }] : [],
        reachesStart: true, reachesEnd: count === words.length, quietGaps: [] };
    });
    clock.ms += 2000;
    return { rowId: row, recordingSha256: sha(recording), order: ++clock.order, span: { startFrame: from / 40, endFrame: clock.ms / 40 }, readings };
  });
  return { schemaVersion: "presenter-analysis-submission/v1", projectId: document.projectId,
    script: { documentId: document.id, revision: saved.revision, digest: saved.digest },
    recordings: names.map(name => ({ file: { name: `${name}.mov`, sha256: sha(name), byteSize: 1000 }, separateSound: null,
      hasPicture: name !== "sound", pictureSize: name === "sound" ? null : { width: 1920, height: 1080 }, frameRate: "25/1",
      durationMs: clocks.get(name)!.ms, shotOn: "2026-11-14", shotAt: null, sync: { state: "not_needed", offsetMs: null } })),
    sentences: sentences.map(({ rowId, words }) => ({ rowId, words: words.map(({ wordId }) => ({ id: wordId, text: tokens.get(wordId)! })) })),
    takes: published } as unknown as PresenterAnalysisSubmissionV1;
}

/** Every sentence of these rows, read once by the camera. */
export const readAll = (document: ScriptDocumentV2, except: string[] = []): Shoot[] => {
  const narrated = document.activeDraft.blocks.filter((block): block is NarrationBlockV2 => block.type === "narration" && !except.includes(block.id));
  const { sentences } = presenterScript(narrated);
  return narrated.flatMap(({ id }) => {
    const count = sentences.filter(sentence => sentence.rowId === id && sentence.spoken.length > 0).length;
    return count ? [{ recording: "camera" as const, row: id, sentences: Array.from({ length: count }, (_, index) => index) }] : [];
  });
};

export type RecordedState = "unshot" | "some" | "done";

/** A host whose History is dated, holding the pictures' script in one of their three states. */
export async function recordedScript(state: RecordedState) {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false, undefined, undefined,
    { presenterAvailability: (_project, ids) => offline(ids) }, bank({ change: PLAIN, ...(state === "some" && { order: later }) }));
  async function offline(ids: readonly string[]) {
    const { rows: found } = await h.db.query<{ recording_id: string }>(
      "SELECT recording_id FROM stt_presenter_recordings WHERE source_sha256=$1", [sha("offline")]);
    return new Map<string, PresenterAvailabilityV2>(ids.map(id => [id, found.some(row => row.recording_id === id) ? "offline" : "available"]));
  }
  try {
    // Only new saves in this disposable database get the pictures' dates. No saved row is rewritten.
    await h.db.exec("CREATE TABLE test_clock (at timestamptz); INSERT INTO test_clock VALUES (NULL);" +
      "CREATE FUNCTION test_now() RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT coalesce((SELECT at FROM test_clock), now())';" +
      "ALTER TABLE stt_document_revisions ALTER COLUMN created_at SET DEFAULT test_now();" +
      "ALTER TABLE stt_prompter_exports ALTER COLUMN created_at SET DEFAULT test_now();");
    const publish = async (takes: (document: ScriptDocumentV2) => Shoot[]) => {
      const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const response = await fetch(`${h.origin}/v1/projects/${h.projectId}/presenter-recordings/analyses`, { method: "POST",
        headers: { authorization: h.bearers.editor!, "content-type": "application/json" },
        body: JSON.stringify(analysis(saved.document, saved, takes(saved.document))) });
      if (response.status !== 201) throw new Error("Not published: " + await response.text());
    };
    const save = async (document: ScriptDocumentV2, at?: string) => {
      await h.db.query("UPDATE test_clock SET at=$1", [at ?? null]);
      const { revision, document: { id, projectId, title } } = await h.documents.getDocument(h.projectId, h.actors.owner!);
      await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: revision, clientMutationId: randomUUID(),
        document: { ...document, id, projectId, title } });
    };
    const rowId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    if (state === "done") await publish(document => readAll(document));
    if (state === "some") {
      const only = (n: number, ...sentences: number[]): Shoot => ({ recording: "camera", row: rowId(n), sentences });
      await publish(document => [
        ...readAll(document, [5, 6, 10, 19, 21].map(rowId)),
        only(5, 0, 1, 2, 4), { recording: "offline", row: rowId(5), sentences: [3] },
        only(6, 0, 1, 3, 4), { recording: "sound", row: rowId(6), sentences: [2] },
        only(19, 0, 1, 2, 4), { recording: "camera", row: rowId(19), sentences: [3], said: 4 },
      ]);
      for (const [at, document] of saves()) await save(document(), at);
    }
    return { ...h, publish, save };
  } catch (error) {
    await h.stop();
    throw error;
  }
}
