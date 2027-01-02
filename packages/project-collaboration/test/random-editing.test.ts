import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { applyRowEditV2, type RowEditCommandV2 } from "@vera/contracts/authoring-v2-rows";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";

import { CollaborationClient, type RetainedRestoreDraft } from "../src/client.js";
import { decodeMessage } from "../src/protocol.js";
import { characterKey, findDraftRowText, readRoot, type JsonObject } from "../src/tree.js";
import { editRow, harness, link, server, settle } from "./helpers.js";

function documentOf(client: CollaborationClient) {
  return client.read().document as unknown as ScriptDocumentV2;
}

type Sentence = { id: string; text: string };

class WordMismatch extends Error {
  constructor(readonly check: string, readonly difference: string, expected: Sentence[], actual: Sentence[]) {
    super(`${check}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function compareRows(actual: Sentence[], expected: Sentence[], check: string) {
  if (actual.length === expected.length && actual.every((row, i) =>
    row.id === expected[i]!.id && row.text === expected[i]!.text)) return;

  const balance = new Map<string, number>();
  const count = (rows: Sentence[], sign: number) => {
    for (const row of rows) for (const word of row.text.split(/\s+/u)) {
      balance.set(word, (balance.get(word) ?? 0) + sign);
    }
  };
  count(expected, 1);
  count(actual, -1);
  const missing = [...balance.values()].some(n => n > 0);
  const extra = [...balance.values()].some(n => n < 0);
  const words = (rows: Sentence[]) => rows.map(row => row.text).join(" ").replace(/\s+/gu, " ");
  const difference = missing ? extra ? "replaced" : "missing" : extra ? "extra" :
    words(expected) !== words(actual) ? "reordered" : "placement";
  throw new WordMismatch(check, difference, expected, actual);
}

function checkWords(document: ScriptDocumentV2, expected: Sentence[], action: string, parked: Sentence[] = []) {
  const actual = document.activeDraft.blocks.flatMap(row => row.type === "narration" ? [{ id: row.id, text: row.text }] : []);
  const stash = (document.stash ?? []).flatMap(bundle => bundle.rows.map(row => {
    assert.ok(row.type === "narration");
    return { id: row.id, text: row.text };
  }));
  compareRows(stash, parked, `${action} Stash`);
  assert.deepEqual((document.stashOutline ?? []).map(entry => entry.rowId), parked.map(row => row.id),
    `${action}: Stash outline differs from the intended rows`);
  compareRows(actual, expected, action);
}

// Corrupt real edits deliberately. Convergence alone would accept these mistakes.
it.each(["drop", "double", "reorder"])("detects %s", async fault => {
  const h = await harness(["start"]);
  const a = new CollaborationClient(), b = new CollaborationClient();
  try {
    const left = await link(h.hub, h.projectId, h.owner, a);
    const right = await link(h.hub, h.projectId, h.editor, b);
    await settle(left, right);
    const row = h.rowIds[0]!;
    editRow(a, row, text => text + " mine");
    await settle(left, right);
    editRow(b, row, text => text + " theirs");
    await settle(left, right);
    const expected = { id: row, text: "start mine theirs" };
    checkWords(documentOf(a), [expected], "typing");
    editRow(a, row, () => fault === "drop" ? "start mine" :
      fault === "double" ? "start mine theirs theirs" : "start theirs mine");
    await settle(left, right);
    expect(() => checkWords(documentOf(b), [expected], fault)).toThrow(`${fault}: expected`);
  } finally {
    a.destroy();
    b.destroy();
    await h.hub.close();
  }
});

it("detects the right sentences in the wrong rows even when their reading order is unchanged", async () => {
  const h = await harness(["first sentence", "second sentence"]);
  const client = new CollaborationClient();
  try {
    const connection = await link(h.hub, h.projectId, h.owner, client);
    await settle(connection);
    const [first, second] = h.rowIds as [string, string];
    const expected = [{ id: first, text: "first sentence" }, { id: second, text: "second sentence" }];
    checkWords(documentOf(client), expected, "before");
    editRow(client, first, () => "second sentence");
    editRow(client, second, () => "first sentence");
    applyCommand(client, { kind: "move_rows", rowIds: [second], destination: {
      sectionId: h.document.activeDraft.blocks[0]!.id, afterRowId: null, beforeRowId: first,
    } });
    await settle(connection);
    expect(rows(client).map(row => row.text)).toEqual(expected.map(row => row.text));
    expect(() => checkWords(documentOf(client), expected, "wrong rows")).toThrow("wrong rows: expected");
  } finally {
    client.destroy();
    await h.hub.close();
  }
});

// Each choice is an editing gesture or an interleaving of two gestures.
// Row and word offsets refer to the current script, never random database IDs.
type Gesture = {
  kind: "type" | "same" | "different" | "delete" | "split" | "join" | "move" | "stash" | "unstash" |
    "undo" | "redo" | "offline" | "reload" | "duplicate" | "restart" | "checkpoint" | "refused" | "lostAck";
  by: 0 | 1;
  row: number;
  at: number;
  id: number;
};

function available(rowCount: number, count: number, hasStash: boolean) {
  const choices: Gesture["kind"][] = ["type", "same", "undo", "redo", "offline", "reload", "duplicate", "restart", "checkpoint"];
  if (rowCount > 1) choices.push("different", "join", "move");
  if (rowCount > 1 && !hasStash) choices.push("stash");
  if (hasStash) choices.push("unstash");
  if (count > 1) choices.push("delete", "split");
  return choices;
}

function generator(seed: number) {
  let state = seed;
  function pick(bound: number) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % bound;
  }
  return (draft: Sentence[], parked: Sentence[], id: number): Gesture => {
    const row = pick(draft.length);
    const count = draft[row]!.text.split(/\s+/u).length;
    const choices = available(draft.length, count, parked.length > 0);
    const kind = choices[pick(choices.length)]!;
    const at = kind === "split" ? 1 + pick(count - 1) : kind === "delete" ? pick(count) : pick(count + 1);
    return { kind, by: pick(2) === 0 ? 0 : 1, row, at, id };
  };
}

// These starts also work as individual VERA_EDIT_SEED replays. Keep the
// peer's sentence literal so the expected placement is independent of Yjs.
type Step = Gesture | "Bob adds a sentence" | "Alice undoes split" | "Alice goes offline and appends LIGHT-75" |
  "Alice reconnects" | "Alice reloads and reconnects" | "Bob appends BELL-76" | "Alice undoes join";
const offlineSplit: Step[] = [
  "Alice goes offline and appends LIGHT-75",
  { kind: "split", by: 1, row: 0, at: 2, id: 1 },
];
const openings = new Map<number, Step[]>([
  [250101, [
    { kind: "split", by: 0, row: 0, at: 2, id: 0 },
    "Bob adds a sentence",
    { kind: "stash", by: 1, row: 1, at: 0, id: 2 },
    "Alice undoes split",
    // Both must still be able to write and save after the Undo.
    { kind: "different", by: 0, row: 0, at: 1, id: 4 },
  ]],
  [250103, [...offlineSplit, "Alice reconnects"]],
  [2501031, [...offlineSplit, "Alice reloads and reconnects"]],
  [250105, [
    { kind: "join", by: 0, row: 1, at: 0, id: 0 },
    "Bob appends BELL-76",
    "Alice undoes join",
  ]],
]);

// Independent of the editor's tokens and offsets. Keep paragraph breaks on
// joins and compare the entire sentence, including its row ID and separators.
function insert(sentence: Sentence, at: number, word: string) {
  const parts = sentence.text.split(/(\s+)/u);
  if (at * 2 > parts.length) parts.push(" ", word);
  else parts.splice(at * 2, 0, word, " ");
  sentence.text = parts.join("");
}

function rows(client: CollaborationClient) {
  return documentOf(client).activeDraft.blocks.filter(row => row.type === "narration");
}

// Give the client the exact edit range like the writer does, including the
// separating space. The independent account below deals only in whole words.
function replace(client: CollaborationClient, row: number, at: number, word: string | null) {
  const { tokens, text, id } = rows(client)[row]!;
  const last = at === tokens.length - 1;
  const start = word === null && last ? tokens[at - 1]!.endOffset : tokens[at]?.startOffset ?? text.length;
  const end = word === null ? tokens[at + 1]?.startOffset ?? text.length : start;
  const insertedText = word === null ? "" : at === tokens.length ? " " + word : word + " ";
  applyCommand(client, { kind: "edit_narration_text", rowId: id, startOffset: start, endOffset: end, insertedText, editId: randomUUID() });
}

function append(client: CollaborationClient, row: number, insertedText: string) {
  const { id, text } = rows(client)[row]!;
  applyCommand(client, { kind: "edit_narration_text", rowId: id, startOffset: text.length, endOffset: text.length,
    insertedText, editId: randomUUID() });
}

function applyCommand(client: CollaborationClient, command: RowEditCommandV2) {
  const doc = documentOf(client);
  const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0, command);
  // A whole-row join into the previous row would remove this return point.
  if (command.kind === "join_rows" && command.direction === "previous" && command.words === null) {
    const bundle = doc.stash?.find(item => item.originalGap?.beforeRowId === command.rowId);
    if (bundle) {
      assert.equal(result.ok, false, "joined across a Stash return point");
      assert.equal(result.diagnostics[0]?.code, "ROW_REFERENCE_REVIEW_REQUIRED");
      assert.equal(result.diagnostics[0]?.entityId, bundle.id);
      return false;
    }
  }
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  // The writer reconciles word-anchored visuals with the text edit before
  // committing the precise splice to Yjs. Raw text assignment skips that.
  client.change(root => { root.document = result.document as unknown as JsonObject; },
    command.kind === "edit_narration_text" ? command : undefined);
  return true;
}

// Both writers make the move from the same two-row snapshot. Vary the
// delivery order separately from the CRDT's ordering of the inserted copies.
const joinOverlaps = ([false, true] as const).flatMap(online =>
  ([false, true] as const).flatMap(editedFirst =>
    ([false, true] as const).flatMap(reversed =>
      (["backspace", "append"] as const).map(gesture => [online, editedFirst, reversed, gesture] as const))));
it.each(joinOverlaps)("#2524 repeated Join: online=%s, edited writer first=%s, reversed IDs=%s, %s", async (online, editedFirst, reversed, gesture) => {
  const h = await harness(["red blue green", "gray gold"], { materializeDelayMs: 60_000 });
  const a = new CollaborationClient({ undoCaptureMs: 0 }), b = new CollaborationClient({ undoCaptureMs: 0 });
  a.doc.clientID = reversed ? 200 : 100;
  b.doc.clientID = reversed ? 100 : 200;
  const target = h.rowIds[0]!;
  try {
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    const late = editedFirst ? lb : la;
    const early = editedFirst ? la : lb;
    const held: Uint8Array[] = [];
    const send = late.connection.receive.bind(late.connection);
    const hold = online ? vi.spyOn(late.connection, "receive").mockImplementation(bytes => {
      if (decodeMessage(bytes)?.type === "clientUpdate") held.push(bytes);
      else send(bytes);
    }) : undefined;
    if (!online) late.drop();
    for (const writer of [a, b]) {
      assert.equal(applyCommand(writer, {
        kind: "join_rows", rowId: h.rowIds[1]!, direction: "previous", words: null,
      }), true);
      writer.undoManager.stopCapturing();
    }
    if (gesture === "backspace") {
      const row = rows(a)[0]!;
      applyCommand(a, { kind: "edit_narration_text", rowId: row.id, startOffset: row.text.length - 1,
        endOffset: row.text.length, insertedText: "", editId: randomUUID() });
      checkWords(documentOf(a), [{ id: target, text: "red blue green\ngray gol" }], "local backspace");
    } else {
      append(a, 0, " FIRST");
      append(b, 0, " SECOND");
    }
    const suffixKeys = (writer: CollaborationClient, suffix: string) => {
      const shared = findDraftRowText(writer.doc, target)!;
      const start = shared.toJSON().indexOf(suffix);
      assert.ok(start >= 0);
      return Array.from({ length: suffix.length }, (_, i) => characterKey(shared, start + i));
    };
    const firstKeys = gesture === "append" ? suffixKeys(a, " FIRST") : [];
    const secondKeys = gesture === "append" ? suffixKeys(b, " SECOND") : [];
    await settle(early);
    if (hold) {
      expect(held.length).toBeGreaterThan(0);
      hold.mockRestore();
      held.forEach(send);
    }
    const again = online ? late : editedFirst
      ? await link(h.hub, h.projectId, h.editor, b)
      : await link(h.hub, h.projectId, h.owner, a);
    await settle(early, again);
    assert.equal((await h.collaboration.flush(h.projectId))?.materialization, "current");
    await settle(early, again);
    // An unexpected refusal can reset the local document before reconnect.
    // Report that as an explicit failed integrity assertion, not a missing-row crash.
    for (const writer of [a, b]) {
      expect(writer.updateRefusals).toBe(0);
      expect(writer.isDocumentReady).toBe(true);
    }
    const text = rows(a)[0]!.text;
    if (gesture === "append") expect([
      "red blue green\ngray gold FIRST SECOND", "red blue green\ngray gold SECOND FIRST",
    ]).toContain(text);
    const expected = [{ id: target, text: gesture === "backspace" ? "red blue green\ngray gol" : text }];
    for (const writer of [a, b]) {
      checkWords(documentOf(writer), expected, "writer");
      expect(writer.state).toBe("synced");
    }
    checkWords((await h.documents.getDocument(h.projectId, h.viewer)).document, expected, "stored");
    if (gesture === "append") {
      for (const writer of [a, b]) {
        expect(suffixKeys(writer, " FIRST")).toEqual(firstKeys);
        expect(suffixKeys(writer, " SECOND")).toEqual(secondKeys);
      }
      a.undo();
      await settle(early, again);
      for (const writer of [a, b]) {
        checkWords(documentOf(writer), [{ id: target, text: "red blue green\ngray gold SECOND" }], "local suffix Undo");
        expect(suffixKeys(writer, " SECOND")).toEqual(secondKeys);
      }
      // Redo is a new local insertion; the peer's existing item IDs stay.
      a.redo();
      await settle(early, again);
      const redone = rows(a)[0]!.text;
      expect(["red blue green\ngray gold FIRST SECOND", "red blue green\ngray gold SECOND FIRST"]).toContain(redone);
      expected[0]!.text = redone;
      for (const writer of [a, b]) {
        checkWords(documentOf(writer), expected, "local suffix Redo");
        expect(suffixKeys(writer, " SECOND")).toEqual(secondKeys);
      }
      assert.equal((await h.collaboration.flush(h.projectId))?.materialization, "current");
      checkWords((await h.documents.getDocument(h.projectId, h.viewer)).document, expected, "stored after Redo");
    }
    await h.hub.close(true);
    const restarted = server(h.db), reader = new CollaborationClient();
    try {
      await settle(await link(restarted.hub, h.projectId, h.viewer, reader));
      checkWords(documentOf(reader), expected, "reopened");
    } finally { reader.destroy(); await restarted.hub.close(); }
  } finally { a.destroy(); b.destroy(); await h.hub.close(); }
}, 20_000);

// A saved peer continuation changes the last origin before the split.
it.each([[false, false], [true, false], [false, true], [true, true]] as const)(
  "#2524 split: earlier split=%s, append accepted first=%s", async (earlier, appendFirst) => {
    const h = await harness(["red blue green", "untouched row"]);
    const drafts: RetainedRestoreDraft[][] = [[], []];
    const store = (index: number) => ({
      load: () => drafts[index]!, save: (draft: RetainedRestoreDraft) => { drafts[index]!.push(structuredClone(draft)); },
    });
    const a = new CollaborationClient({ restoreDraftStore: store(0) });
    const b = new CollaborationClient({ restoreDraftStore: store(1) });
    a.doc.clientID = 100; b.doc.clientID = 200;
    const [first, untouched] = h.rowIds as [string, string];
    const source = earlier ? randomUUID() : first;
    const tail = randomUUID();
    const prefix = earlier ? [{ id: first, text: "red" }] : [];
    const original = earlier ? "blue green" : "red blue green";
    const rest = [{ id: untouched, text: "untouched row" }];
    try {
      const la = await link(h.hub, h.projectId, h.owner, a);
      const lb = await link(h.hub, h.projectId, h.editor, b);
      await settle(la, lb);
      if (earlier) {
        applyCommand(b, { kind: "split_row", rowId: first, newRowId: source,
          at: { beforeTokenId: rows(b)[0]!.tokens[1]!.id } });
        await settle(la, lb);
      }
      la.drop();
      editRow(a, source, text => text + " ALICE");
      checkWords(documentOf(a), [...prefix, { id: source, text: original + " ALICE" }, ...rest], "offline");
      editRow(b, source, text => text + " BOB");
      await settle(lb);
      const held: Uint8Array[] = [];
      const send = lb.connection.receive.bind(lb.connection);
      const hold = appendFirst ? vi.spyOn(lb.connection, "receive").mockImplementation(bytes => {
        if (decodeMessage(bytes)?.type === "clientUpdate") held.push(bytes);
        else send(bytes);
      }) : undefined;
      applyCommand(b, { kind: "split_row", rowId: source, newRowId: tail,
        at: { beforeTokenId: rows(b).find(row => row.id === source)!.tokens[1]!.id } });
      const split = [...prefix, { id: source, text: earlier ? "blue" : "red" },
        { id: tail, text: earlier ? "green BOB" : "blue green BOB" }, ...rest];
      checkWords(documentOf(b), split, "local split");
      await settle(lb);
      const again = await link(h.hub, h.projectId, h.owner, a);
      await settle(again, lb);
      if (hold) {
        expect(held.length).toBeGreaterThan(0);
        hold.mockRestore();
        held.forEach(send);
        await settle(again, lb);
      }
      // Refusal deliberately closes the old connection and reloads accepted
      // state, as the browser reconnect loop does.
      const refusedWriter = appendFirst ? b : a;
      expect(refusedWriter.updateRefusals).toBe(1);
      await settle(await link(h.hub, h.projectId, appendFirst ? h.editor : h.owner, refusedWriter));
      const acceptedText = rows(a).find(row => row.id === source)!.text;
      if (appendFirst) expect([original + " ALICE BOB", original + " BOB ALICE"]).toContain(acceptedText);
      const accepted = appendFirst ? [...prefix, { id: source, text: acceptedText }, ...rest] : split;
      const refused = appendFirst ? 1 : 0;
      const local = appendFirst ? split : [...prefix, { id: source, text: original + " ALICE" }, ...rest];
      for (const writer of [a, b]) {
        checkWords(documentOf(writer), accepted, "accepted writer");
        expect(writer.state).toBe("synced");
      }
      expect(drafts[refused]).toHaveLength(1);
      expect(drafts[1 - refused]).toHaveLength(0);
      expect(drafts[refused]![0]!.reason).toBe("update_refused");
      checkWords(drafts[refused]![0]!.root.document as unknown as ScriptDocumentV2, local, "complete refused draft");
      expect((await h.collaboration.flush(h.projectId))?.materialization).toBe("current");
      checkWords((await h.documents.getDocument(h.projectId, h.viewer)).document, accepted, "stored");
      await h.hub.close(true);
      const restarted = server(h.db);
      const reader = new CollaborationClient({ restoreDraftStore: store(refused) });
      try {
        await settle(await link(restarted.hub, h.projectId, h.viewer, reader));
        checkWords(documentOf(reader), accepted, "restarted reader");
        expect(reader.retainedRestoreDrafts).toHaveLength(1);
        checkWords(reader.retainedRestoreDrafts[0]!.root.document as unknown as ScriptDocumentV2, local, "reloaded copy");
      } finally { reader.destroy(); await restarted.hub.close(); }
    } finally { a.destroy(); b.destroy(); await h.hub.close(); }
  }, 20_000);

it("#2524 retains a pending split before a peer insertion inside the moved tail", async () => {
  const h = await harness(["red blue green", "untouched row"]);
  const drafts: RetainedRestoreDraft[] = [];
  const a = new CollaborationClient(), b = new CollaborationClient({ restoreDraftStore: {
    load: () => drafts, save: draft => { drafts.push(structuredClone(draft)); },
  } });
  const [source, untouched] = h.rowIds as [string, string];
  const tail = randomUUID();
  try {
    const la = await link(h.hub, h.projectId, h.owner, a);
    const lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    editRow(b, source, text => text + " BOB");
    await settle(la, lb);
    const held: Uint8Array[] = [];
    const send = lb.connection.receive.bind(lb.connection);
    const hold = vi.spyOn(lb.connection, "receive").mockImplementation(bytes => {
      if (decodeMessage(bytes)?.type === "clientUpdate") held.push(bytes);
      else send(bytes);
    });
    applyCommand(b, { kind: "split_row", rowId: source, newRowId: tail,
      at: { beforeTokenId: rows(b)[0]!.tokens[1]!.id } });
    const local = [{ id: source, text: "red" }, { id: tail, text: "blue green BOB" }, { id: untouched, text: "untouched row" }];
    checkWords(documentOf(b), local, "local split");
    await settle(lb);
    editRow(a, source, text => text.replace("green", "ALICE green"));
    await settle(la, lb);
    expect(held.length).toBeGreaterThan(0);
    hold.mockRestore();
    held.forEach(send);
    await settle(la, lb);
    expect(b.updateRefusals).toBe(1);
    await settle(await link(h.hub, h.projectId, h.editor, b), la);
    const accepted = [{ id: source, text: "red blue ALICE green BOB" }, { id: untouched, text: "untouched row" }];
    for (const writer of [a, b]) checkWords(documentOf(writer), accepted, "accepted writer");
    expect(drafts).toHaveLength(1);
    checkWords(drafts[0]!.root.document as unknown as ScriptDocumentV2, local, "complete refused split draft");
    expect((await h.collaboration.flush(h.projectId))?.materialization).toBe("current");
    checkWords((await h.documents.getDocument(h.projectId, h.viewer)).document, accepted, "stored");
  } finally { a.destroy(); b.destroy(); await h.hub.close(); }
}, 20_000);

it("#2524 preserves a backspace accepted in a separate frame before the other Join", async () => {
  const h = await harness(["red blue green", "gray gold"]);
  const a = new CollaborationClient({ undoCaptureMs: 0 }), b = new CollaborationClient({ undoCaptureMs: 0 });
  const [target, source] = h.rowIds as [string, string];
  try {
    const la = await link(h.hub, h.projectId, h.owner, a), lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    lb.drop();
    for (const writer of [a, b]) applyCommand(writer, { kind: "join_rows", rowId: source, direction: "previous", words: null });
    await settle(la);
    expect(a.state).toBe("synced");
    const row = rows(a)[0]!;
    applyCommand(a, { kind: "edit_narration_text", rowId: target, startOffset: row.text.length - 1,
      endOffset: row.text.length, insertedText: "", editId: randomUUID() });
    await settle(la);
    expect(a.state).toBe("synced");
    const again = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, again);
    const expected = [{ id: target, text: "red blue green\ngray gol" }];
    for (const writer of [a, b]) {
      checkWords(documentOf(writer), expected, "writer");
      expect(writer.updateRefusals).toBe(0);
    }
    assert.equal((await h.collaboration.flush(h.projectId))?.materialization, "current");
    checkWords((await h.documents.getDocument(h.projectId, h.viewer)).document, expected, "stored");
  } finally { a.destroy(); b.destroy(); await h.hub.close(); }
}, 20_000);

it("#2524 keeps later keys on a discarded copy in the exact refused draft", async () => {
  const h = await harness(["red blue green", "gray gold"]);
  const drafts: RetainedRestoreDraft[] = [];
  const a = new CollaborationClient({ undoCaptureMs: 0 });
  const b = new CollaborationClient({ undoCaptureMs: 0, restoreDraftStore: {
    load: () => drafts, save: draft => { drafts.push(structuredClone(draft)); },
  } });
  a.doc.clientID = 100; b.doc.clientID = 200;
  const [target, source] = h.rowIds as [string, string];
  try {
    const la = await link(h.hub, h.projectId, h.owner, a), lb = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, lb);
    const receive = b.receive.bind(b), held: Uint8Array[] = [];
    const hold = vi.spyOn(b, "receive").mockImplementation(bytes => { held.push(bytes); });
    for (const writer of [a, b]) applyCommand(writer, { kind: "join_rows", rowId: source, direction: "previous", words: null });
    await settle(la, lb);
    // The host discarded B's later copy. B has not yet seen that correction.
    const original = [{ id: target, text: "red blue green\ngray gold" }];
    checkWords(documentOf(a), original, "accepted Join");
    const row = rows(b)[0]!;
    applyCommand(b, { kind: "edit_narration_text", rowId: target, startOffset: row.text.length - 1,
      endOffset: row.text.length, insertedText: "", editId: randomUUID() });
    append(b, 0, " later keys");
    const local = [{ id: target, text: "red blue green\ngray gol later keys" }];
    checkWords(documentOf(b), local, "unaccepted local version");
    await settle(la, lb);
    expect(held.some(bytes => decodeMessage(bytes)?.type === "refused")).toBe(true);
    hold.mockRestore();
    held.forEach(receive);
    await settle(la, lb);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.reason).toBe("update_refused");
    checkWords(drafts[0]!.root.document as unknown as ScriptDocumentV2, local, "complete refused draft");
    const again = await link(h.hub, h.projectId, h.editor, b);
    await settle(la, again);
    checkWords(documentOf(b), original, "reloaded accepted head");
    assert.equal((await h.collaboration.flush(h.projectId))?.materialization, "current");
    checkWords((await h.documents.getDocument(h.projectId, h.viewer)).document, original, "stored");
    await h.hub.close(true);
    const restarted = server(h.db), reader = new CollaborationClient({ restoreDraftStore: { load: () => drafts, save: () => {} } });
    try {
      await settle(await link(restarted.hub, h.projectId, h.editor, reader));
      checkWords(documentOf(reader), original, "reopened");
      checkWords(reader.retainedRestoreDrafts[0]!.root.document as unknown as ScriptDocumentV2, local, "reopened copy");
    } finally { reader.destroy(); await restarted.hub.close(); }
  } finally { a.destroy(); b.destroy(); await h.hub.close(); }
}, 20_000);

function content(doc: ScriptDocumentV2) {
  const copy = { ...doc } as unknown as JsonObject;
  for (const field of ["liveHeadSequence", "liveStateVector", "liveContentHash"]) delete copy[field];
  return copy;
}

it("detects an Undo that captures the peer's insertion too", async () => {
  const undo: Gesture = { kind: "undo", by: 0, row: 0, at: 1, id: 7 };
  await expect(session(1, [], [undo], { capturePeer: true })).rejects.toThrow(/undo: expected .*bob7.*got .*one two three"/u);
}, 15_000);

it("keeps the earlier word when two scripted gestures fall in one capture window", async () => {
  // Reduced from 361704645. A wide window forces the same overlap as a clock
  // moving backwards, without changing the clock used by the hub or test runner.
  await session(361704645, [], [
    { kind: "different", by: 1, row: 1, at: 0, id: 0 },
    { kind: "undo", by: 0, row: 2, at: 1, id: 2 },
  ], { undoCaptureMs: 60_000 });
}, 15_000);

async function session(seed: number, trace: Step[], replay?: Step[],
  { capturePeer = false, undoCaptureMs = 0 }: { capturePeer?: boolean; undoCaptureMs?: number } = {}) {
  const options = { materializeDelayMs: 60_000 };
  const opening = openings.get(seed) ?? [];
  const initial = [opening.length ? "could explain and the caretaker wrote every answer" : "one two three",
    "four five six", "seven eight nine"];
  const h = await harness(initial, options);
  const { projectId, owner, editor } = h;
  let running = h as ReturnType<typeof server>;
  const keptDrafts: RetainedRestoreDraft[] = [];
  const create = (by: 0 | 1) => new CollaborationClient({ undoCaptureMs,
    ...(by === 1 && { restoreDraftStore: {
      load: () => keptDrafts, save: draft => { keptDrafts.push(structuredClone(draft)); },
    } }),
  });
  const actors = [owner, editor] as const;
  const clients: [CollaborationClient, CollaborationClient] = [create(0), create(1)];
  const startingWords = () => initial.map((text, i) => ({ id: h.rowIds[i]!, text }));
  let draft = startingWords();
  const parked: Sentence[] = [];
  const checkpointId = randomUUID();
  const next = generator(seed);
  const connect = (by: 0 | 1) => link(running.hub, projectId, actors[by], clients[by]);
  const saved = async () => {
    const status = await running.collaboration.flush(projectId);
    assert.equal(status?.materialization, "current", JSON.stringify(status?.diagnostics));
    return running.documents.getDocument(projectId, owner);
  };
  try {
    const links = [await connect(0), await connect(1)];
    const sync = () => settle(...links);
    const restart = async (reload: boolean) => {
      await running.hub.close(true);
      running = server(h.db, options);
      for (const by of [0, 1] as const) {
        if (reload) {
          clients[by].destroy();
          clients[by] = create(by);
        }
        links[by] = await connect(by);
      }
    };
    await sync();
    const start = await saved();
    await running.documents.createCheckpoint(projectId, owner, {
      checkpointId, clientMutationId: randomUUID(), name: "Opening", sourceRevision: start.revision,
    });
    let refusedSplit: CollaborationClient | undefined;
    const verify = (action: string, stored?: ScriptDocumentV2) => {
      // Read the current clients, including any replacement after a reload.
      // Establish agreement first so a wrong-row failure shows that even
      // the saved, converged script can be wrong.
      const left = documentOf(clients[0]), right = documentOf(clients[1]);
      assert.deepEqual(left, right, `${action}: clients disagree`);
      if (stored) assert.deepEqual(content(stored), content(left), `${action}: saved script differs`);
      checkWords(left, draft, action, parked);
      checkWords(right, draft, action, parked);
      if (stored) checkWords(stored, draft, `${action} stored`, parked);
      for (const client of clients) {
        assert.equal(client.state, "synced", `${action}: ${client.failure ?? client.state}`);
        assert.equal(client.updateRefusals, client === refusedSplit ? 1 : 0);
      }
    };

    const reconnect = async (by: 0 | 1, reload: boolean) => {
      await sync();
      const kept = clients[by].unsentUpdate();
      assert.ok(kept);
      if (reload) {
        clients[by].destroy();
        clients[by] = create(by);
      }
      links[by] = await connect(by);
      await sync();
      if (reload) assert.ok(clients[by].adopt(kept));
    };

    // An extra random recovery gesture leaves all earlier seed choices intact.
    const generate = (i: number): Gesture => {
      const step = next(draft, parked, i);
      return i === opening.length + 14 ? { ...step, kind: step.by === 1 ? "refused" : "lostAck" } : step;
    };
    let offline = false;
    let beforeAppend: Uint8Array | undefined;
    let splitRow: string | undefined;
    const peerRows = new Set<string>();
    for (let i = 0; i < (replay?.length ?? opening.length + 15); i++) {
      const step = replay ? replay[i]! : opening[i] ?? generate(i);
      trace.push(step);
      // Each step is a separate user gesture for either writer. A zero Yjs
      // timeout alone can still group edits if the wall clock moves backwards.
      for (const writer of clients) writer.undoManager.stopCapturing();
      if (typeof step === "string") {
        const [alice, bob] = clients;
        switch (step) {
          case "Bob adds a sentence":
            peerRows.add(rows(bob)[1]!.id);
            append(bob, 1, ". Bob was here.");
            draft[1]!.text += ". Bob was here.";
            break;
          case "Alice undoes split": {
            assert.ok(splitRow && parked[0]?.id === splitRow && alice.undoManager.canUndo(), "invalid split Undo");
            // Use the same guarded replay as /next/. Only the history adapter
            // is headless: the action and Undo stack belong to the real client.
            const writer = new URL("../../project-service-host/browser/next/live-script.js", import.meta.url).href;
            const { replayWriterStep } = await import(writer) as {
              replayWriterStep(this: void, binding: { readDocument(): ScriptDocumentV2; undo(): unknown;
                dropHistory(direction: string, action: unknown): void }, direction: "undo",
                action: unknown, entry: { created: string[] }, peers: Set<string>): boolean;
            };
            const stack = alice.undoManager.undoStack;
            const applied = replayWriterStep({
              readDocument: () => documentOf(alice),
              undo: () => alice.undoManager.undo(),
              dropHistory: (direction: string, action: unknown) => {
                assert.equal(direction, "undo");
                assert.equal(stack.pop(), action);
              },
            }, "undo", stack.at(-1), { created: [splitRow] }, peerRows);
            assert.equal(applied, false, "Undo must refuse to remove a stashed sentence");
            assert.equal(alice.undoManager.canUndo(), false);
            break;
          }
          case "Alice goes offline and appends LIGHT-75":
            links[0]!.drop();
            offline = true;
            beforeAppend = Y.encodeStateAsUpdate(alice.doc);
            append(alice, 0, ". LIGHT-75.");
            checkWords(documentOf(alice), [{ id: draft[0]!.id, text: initial[0] + ". LIGHT-75." }, ...draft.slice(1)], step);
            continue;
          case "Alice reconnects":
          case "Alice reloads and reconnects": {
            assert.ok(offline && beforeAppend && draft.length === 4, "invalid offline split");
            // The editor offers the original sentence for copying. Neither
            // half of Bob's saved split should acquire the offline suffix.
            const original = startingWords();
            original[0]!.text += ". LIGHT-75.";
            if (step === "Alice reconnects") {
              await reconnect(0, false);
              assert.equal(alice.retainedRestoreDrafts.length, 1);
              const copy = alice.retainedRestoreDrafts[0]!;
              assert.equal(copy.reason, "update_refused");
              checkWords(copy.root.document as unknown as ScriptDocumentV2, original, "refused split copy");
              refusedSplit = alice;
              links[0] = await connect(0);
            } else {
              const kept = alice.unsentUpdate();
              assert.ok(kept);
              alice.destroy();
              clients[0] = create(0);
              links[0] = await connect(0);
              await sync();
              assert.equal(clients[0].adopt(kept), false);
              // Verify the actual saved bytes against their original base.
              const copy = new Y.Doc();
              try {
                Y.applyUpdate(copy, beforeAppend);
                Y.applyUpdate(copy, kept.update);
                checkWords(readRoot(copy).document as unknown as ScriptDocumentV2, original, "offline split copy");
              } finally { copy.destroy(); }
            }
            offline = false;
            break;
          }
          case "Bob appends BELL-76":
            append(bob, 0, ". BELL-76.");
            draft[0]!.text += ". BELL-76.";
            break;
          case "Alice undoes join": {
            assert.ok(draft.length === 2 && alice.undoManager.canUndo(), "invalid join Undo");
            const appended = trace.includes("Bob appends BELL-76");
            alice.undo();
            // Refuse the Undo and leave Bob's sentence in the joined row.
            if (appended) assert.equal(alice.undoManager.canUndo(), false);
            else draft = startingWords();
            break;
          }
        }
        await sync();
        const status = await running.collaboration.flush(projectId);
        await sync();
        const head = status?.materialization === "current" ? await running.documents.getDocument(projectId, owner) : undefined;
        if (!head && !replay) console.error(step, status?.diagnostics);
        verify(step, head?.document);
        assert.equal(status?.materialization, "current", JSON.stringify(status?.diagnostics));
        continue;
      }
      const { kind, by, row, at, id } = step;
      const other = by === 0 ? 1 : 0;
      const client = clients[by], peer = clients[other];
      const word = (who: number) => (who === 0 ? "alice" : "bob") + id;
      // Removing a step can also remove a later gesture's target. Never
      // report an invalid replay (e.g. appending past the end) as a witness.
      const sentence = draft[row];
      assert.ok(sentence, "invalid replay row");
      const words = sentence.text.split(/\s+/u);
      assert.ok(kind === "refused" || kind === "lostAck" || available(draft.length, words.length, parked.length > 0).includes(kind), "invalid replay target");
      if (kind === "delete" || kind === "split") assert.ok(at < words.length, "invalid replay range");
      else if (!["move", "join", "stash", "unstash", "checkpoint", "restart"].includes(kind)) {
        assert.ok(at <= words.length, "invalid replay gap");
      }
      const blocks = rows(client);
      const rowId = sentence.id;
      const sectionId = h.document.activeDraft.blocks[0]!.id;
      switch (kind) {
        case "refused": {
          assert.equal(by, 1);
          links[by]!.drop();
          replace(client, row, at, word(by));
          const refused = structuredClone(draft);
          insert(refused[row]!, at, word(by));
          await running.hub.setScriptLock(projectId, owner, true);
          links[by] = await connect(by);
          await sync();
          assert.equal(client.lockRefusals, 1);
          assert.equal(keptDrafts.length, 1);
          assert.equal(keptDrafts[0]!.reason, "script_locked");
          checkWords(keptDrafts[0]!.root.document as unknown as ScriptDocumentV2, refused, "copy", parked);
          await running.hub.setScriptLock(projectId, owner, false);
          links[by] = await connect(by);
          break;
        }
        case "lostAck": {
          const stored = client.storedChangeCount;
          const receive = client.receive.bind(client);
          const wire = vi.spyOn(client, "receive").mockImplementation(bytes => {
            const frame = decodeMessage(bytes);
            if (frame?.type === "status" && frame.body.ackedSeq > stored) links[by]!.drop();
            else receive(bytes);
          });
          try {
            replace(client, row, at, word(by));
            insert(sentence, at, word(by));
            await sync();
            assert.equal(client.state, "offline");
            assert.ok(client.hasUnsyncedChanges);
            checkWords((await saved()).document, draft, "stored before reconnect", parked);
          } finally { wire.mockRestore(); }
          await reconnect(by, false);
          break;
        }
        case "type":
          replace(client, row, at, word(by));
          insert(sentence, at, word(by));
          break;
        case "delete": {
          replace(client, row, at, null);
          const parts = sentence.text.split(/(\s+)/u);
          parts.splice(Math.min(at * 2, parts.length - 2), 2);
          sentence.text = parts.join("");
          break;
        }
        case "split": {
          const newRowId = randomUUID();
          if (by === 0) splitRow = newRowId;
          applyCommand(client, { kind: "split_row", rowId, newRowId, at: { beforeTokenId: blocks[row]!.tokens[at]!.id } });
          const parts = sentence.text.split(/(\s+)/u);
          draft.splice(row + 1, 0, { id: newRowId, text: parts.slice(at * 2).join("") });
          sentence.text = parts.slice(0, at * 2 - 1).join("");
          break;
        }
        case "join": {
          const source = Math.max(row, 1);
          if (applyCommand(client, { kind: "join_rows", rowId: blocks[source]!.id, direction: "previous", words: null })) {
            draft[source - 1]!.text += "\n" + draft.splice(source, 1)[0]!.text;
          }
          break;
        }
        case "move": {
          const first = row !== 0;
          applyCommand(client, { kind: "move_rows", rowIds: [rowId], destination: { sectionId,
            afterRowId: first ? null : blocks.at(-1)!.id, beforeRowId: first ? blocks[0]!.id : null } });
          draft.splice(row, 1);
          draft.splice(first ? 0 : draft.length, 0, sentence);
          break;
        }
        case "stash":
        case "unstash": {
          const before = await saved();
          await running.documents.applyExtrasOperation(projectId, actors[by], {
            expectedRevision: before.revision, clientMutationId: randomUUID(),
            operation: kind === "stash" ? { kind: "stash_rows", rowIds: [rowId], bundleId: randomUUID() } :
              { kind: "restore_stash", bundleId: before.document.stash![0]!.id,
                destination: { sectionId, afterRowId: blocks.at(-1)!.id, beforeRowId: null } },
          });
          if (kind === "stash") parked.push(...draft.splice(row, 1));
          else draft.push(parked.pop()!);
          await running.collaboration.flush(projectId);
          break;
        }
        case "checkpoint": {
          const before = await saved();
          await running.documents.restoreCheckpoint(projectId, owner, checkpointId, {
            expectedRevision: before.revision, clientMutationId: randomUUID(),
          });
          draft = startingWords();
          parked.length = 0;
          await running.collaboration.flush(projectId);
          break;
        }
        case "restart":
          await restart(false);
          break;
        case "same":
        case "different":
        case "offline":
        case "reload":
        case "duplicate":
        case "undo":
        case "redo": {
          // Both writers start from the same revision. Use different gaps so
          // either delivery order must give the same sequence of words.
          const away = kind === "offline" || kind === "reload";
          const connection = links[by]!.connection;
          const capture = kind === "duplicate" ? vi.spyOn(connection, "receive") : undefined;
          if (away) links[by]!.drop();
          if (capturePeer) {
            // Deliberately break Yjs ownership for this Undo. The remote
            // insertion joins our own stack item, so Undo itself deletes both.
            client.undoManager.addTrackedOrigin("remote");
            client.undoManager.captureTimeout = 60_000;
          }
          const before = sentence.text;
          replace(client, row, at, word(by));
          insert(sentence, at, word(by));
          const target = kind === "different" ? (row + 1) % blocks.length : row;
          const front = at !== 0;
          replace(peer, target, front ? 0 : blocks[target]!.tokens.length, word(other));
          const theirs = draft[target]!;
          theirs.text = front ? word(other) + " " + theirs.text : theirs.text + " " + word(other);
          if (away) await reconnect(by, kind === "reload");
          if (capture) {
            await sync();
            const frame = capture.mock.calls.find(([bytes]) => decodeMessage(bytes)?.type === "clientUpdate");
            capture.mockRestore();
            assert.ok(frame);
            connection.receive(frame[0]);
          }
          if (kind === "undo" || kind === "redo") {
            await sync();
            verify("before Undo");
            const both = sentence.text;
            client.undo();
            sentence.text = front ? word(other) + " " + before : before + " " + word(other);
            if (kind === "redo") {
              await sync();
              verify("Undo");
              client.redo();
              sentence.text = both;
            }
          }
          break;
        }
      }
      await sync();
      if (offline) checkWords(documentOf(client), draft, kind, parked);
      else if (i < opening.length) verify(kind, (await saved()).document);
      else verify(kind);
    }

    const head = await saved();
    await sync();
    verify("save", head.document);
    // Neither a warm room nor a surviving client's Yjs state can repair
    // a missing word before we check what comes back from storage.
    await restart(true);
    await sync();
    verify("reload", (await saved()).document);
    assert.deepEqual(clients[1].retainedRestoreDrafts, keptDrafts, "refused words available after reload");
  } finally {
    for (const client of clients) client.destroy();
    await running.hub.close();
  }
}

// Try subsequences in increasing length, in their original order. A smaller
// script that fails a different check (e.g. has no row to join) doesn't count.
async function shortest<T>(steps: T[], fails: (candidate: T[]) => Promise<boolean>): Promise<T[]> {
  async function search(prefix: T[], start: number, left: number): Promise<T[] | undefined> {
    if (!left) return await fails(prefix) ? prefix : undefined;
    for (let i = start; i <= steps.length - left; i++) {
      const match = await search([...prefix, steps[i]!], i + 1, left - 1);
      if (match) return match;
    }
  }
  for (let length = 0; length < steps.length; length++) {
    const match = await search([], 0, length);
    if (match) return match;
  }
  return steps;
}

it("finds the shortest replay even when dropping one step at a time gets stuck", async () => {
  const result = await shortest([1, 2, 3, 4], steps => Promise.resolve(
    steps.length === 4 || steps.join() === "1,4" || steps.join() === "2,3,4"));
  expect(result).toEqual([1, 4]);
});

function signature(error: unknown, trace: Step[]) {
  const step = trace.at(-1);
  const gesture = typeof step === "object" ? [step.kind, step.id] : step;
  return JSON.stringify([gesture, error instanceof WordMismatch
    ? [error.check, error.difference] : failureMessage(error)]);
}

function failureMessage(error: unknown) {
  if (!(error instanceof Error)) return String(error);
  return error.message.split(/: expected |\n/u)[0]?.replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/giu, "id");
}

it("rejects a shorter replay that doubles a word or fails on another typing gesture", async () => {
  const steps: Gesture[] = [1, 2, 3].map(id => ({ kind: "type", by: 0, row: 0, at: 0, id }));
  const expected = [{ id: "row", text: "one two" }];
  const failure = (trace: Gesture[]) => {
    const text = trace.length === 1 && trace[0]!.id === 3 ? "one two two" : "one";
    try { compareRows([{ id: "row", text }], expected, "type"); }
    catch (error) { return signature(error, trace); }
    throw new Error("expected a word mismatch");
  };
  const result = await shortest(steps, candidate => Promise.resolve(failure(candidate) === failure(steps)));
  expect(result).toEqual([steps[0], steps[2]]);
});

// From packages/project-collaboration, VERA_EDIT_SEED alone replays one
// session. VERA_EDIT_RUNS also exercises all four #2501 starts separately.
// VERA_EDIT_SEED=100 VERA_EDIT_RUNS=100 npm test -- test/random-editing.test.ts
const first = Number(process.env.VERA_EDIT_SEED ?? 1);
const runs = Number(process.env.VERA_EDIT_RUNS ?? (process.env.VERA_EDIT_SEED ? 1 : 5));
async function runSeed(seed: number) {
  const trace: Step[] = [];
  try {
    await session(seed, trace);
  } catch (error) {
    console.error(`VERA_EDIT_SEED=${seed} ${JSON.stringify(trace)}`, error);
    const steps = await shortest(trace, async candidate => {
      const attempted: Step[] = [];
      try { await session(seed, attempted, candidate); }
      catch (other) { return signature(other, attempted) === signature(error, trace); }
      return false;
    });
    throw new Error(`VERA_EDIT_SEED=${seed} shortest steps=${JSON.stringify(steps)}`, { cause: error });
  }
  return trace;
}

// The manual sweep starts each known #2501 sequence independently, so a
// failed opening cannot prevent the other starts or the random run.
if (process.env.VERA_EDIT_RUNS) {
  it.each([...openings.keys()])("#2501 starting seed %i", async seed => {
    await runSeed(seed);
  }, 55_000);
}

it("refuses split Undo after Bob stashes the new row and saves both writers' next edits", async () => {
  const steps = openings.get(250101)!;
  await session(250101, [], steps.filter(step => step !== "Bob adds a sentence"));
  await session(250101, [], steps);
}, 15_000);

it("keeps refused words to copy and stores an unacknowledged edit exactly once", async () => {
  await session(1, [], [
    { kind: "refused", by: 1, row: 0, at: 1, id: 0 },
    { kind: "lostAck", by: 1, row: 0, at: 1, id: 1 },
  ]);
}, 15_000);

it("keeps both sides of a refused join at a Stash return point", async () => {
  await runSeed(42);
}, 15_000);

it("can join again after deleting the first word of a joined paragraph", async () => {
  await runSeed(252);
}, 15_000);

it("preserves both writers' words through seeded live editing", async () => {
  assert.ok(Number.isSafeInteger(first) && first > 0 && first + runs <= 2 ** 32);
  assert.ok(Number.isSafeInteger(runs) && runs > 0);
  const counts = new Map<string, number>();
  for (let seed = first; seed < first + runs; seed++) {
    for (const step of await runSeed(seed)) {
      const kind = typeof step === "string" ? step : step.kind;
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    if ((seed - first + 1) % 100 === 0 && seed + 1 < first + runs) {
      process.stdout.write(`Seeds ${first}..${seed} passed. Resume at VERA_EDIT_SEED=${seed + 1}\n`);
    }
  }
  process.stdout.write(`Seeds ${first}..${first + runs - 1} ${JSON.stringify(Object.fromEntries(counts))}\n`);
}, process.env.VERA_EDIT_RUNS || process.env.VERA_EDIT_SEED ? 2_000_000_000 : 55_000);
