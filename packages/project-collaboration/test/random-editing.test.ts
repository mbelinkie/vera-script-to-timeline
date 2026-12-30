import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { applyRowEditV2, type RowEditCommandV2 } from "@vera/contracts/authoring-v2-rows";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { expect, it, vi } from "vitest";

import { CollaborationClient } from "../src/client.js";
import { decodeMessage } from "../src/protocol.js";
import type { JsonObject } from "../src/tree.js";
import { editRow, harness, link, server, settle } from "./helpers.js";

function documentOf(client: CollaborationClient) {
  return client.read().document as unknown as ScriptDocumentV2;
}

type Sentence = { id: string; text: string };

function checkWords(document: ScriptDocumentV2, expected: Sentence[], action: string, parked: Sentence[] = []) {
  const actual = document.activeDraft.blocks.flatMap(row => row.type === "narration" ? [{ id: row.id, text: row.text }] : []);
  const stash = (document.stash ?? []).flatMap(bundle => bundle.rows.map(row => {
    assert.ok(row.type === "narration");
    return { id: row.id, text: row.text };
  }));
  assert.deepEqual(stash, parked, `${action} Stash: expected ${JSON.stringify(parked)}, got ${JSON.stringify(stash)}`);
  assert.deepEqual(actual, expected, `${action}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// Corrupt real edits deliberately. Convergence alone would accept all three mistakes.
it.each(["drop", "double", "peer Undo", "reorder"])("detects %s", async fault => {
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
    if (fault === "peer Undo") {
      a.undo();
      expected.text = "start theirs";
      checkWords(documentOf(a), [expected], "Undo");
      editRow(a, row, () => "start");
    } else {
      editRow(a, row, () => fault === "drop" ? "start mine" :
        fault === "double" ? "start mine theirs theirs" : "start theirs mine");
    }
    await settle(left, right);
    expect(() => checkWords(documentOf(b), [expected], fault)).toThrow(`${fault}: expected`);
  } finally {
    a.destroy();
    b.destroy();
    await h.hub.close();
  }
});

// Each choice is an editing gesture or an interleaving of two gestures.
// Row and word offsets refer to the current script, never random database IDs.
type Step = {
  kind: "type" | "same" | "different" | "delete" | "split" | "join" | "move" | "stash" | "unstash" |
    "undo" | "redo" | "offline" | "reload" | "duplicate" | "restart" | "checkpoint";
  by: 0 | 1;
  row: number;
  at: number;
  id: number;
};

function available(rowCount: number, count: number, hasStash: boolean) {
  const choices: Step["kind"][] = ["type", "same", "undo", "redo", "offline", "reload", "duplicate", "restart", "checkpoint"];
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
  return (draft: Sentence[], parked: Sentence[], id: number): Step => {
    const row = pick(draft.length);
    const count = draft[row]!.text.split(/\s+/u).length;
    const choices = available(draft.length, count, parked.length > 0);
    const kind = choices[pick(choices.length)]!;
    const at = kind === "split" ? 1 + pick(count - 1) : kind === "delete" ? pick(count) : pick(count + 1);
    return { kind, by: pick(2) === 0 ? 0 : 1, row, at, id };
  };
}

const initial = ["one two three", "four five six", "seven eight nine"];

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
  client.change(root => {
    const document = root.document as unknown as ScriptDocumentV2;
    const block = document.activeDraft.blocks.find(item => item.id === id)!;
    assert.ok(block.type === "narration");
    block.text = text.slice(0, start) + insertedText + text.slice(end);
    block.version++;
  }, { rowId: id, startOffset: start, endOffset: end, insertedText });
}

function structural(client: CollaborationClient, command: RowEditCommandV2) {
  const doc = documentOf(client);
  const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0, command);
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  client.change(root => { root.document = result.document as unknown as JsonObject; });
}

function content(doc: ScriptDocumentV2) {
  const copy = { ...doc } as unknown as JsonObject;
  for (const field of ["liveHeadSequence", "liveStateVector", "liveContentHash"]) delete copy[field];
  return copy;
}

async function session(seed: number, trace: Step[], replay?: Step[]) {
  const options = { materializeDelayMs: 60_000 };
  const h = await harness(initial, options);
  const { projectId, owner, editor } = h;
  let running = h as ReturnType<typeof server>;
  const create = () => new CollaborationClient({ undoCaptureMs: 0 });
  const actors = [owner, editor] as const;
  const clients: [CollaborationClient, CollaborationClient] = [create(), create()];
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
    await sync();
    const start = await saved();
    await running.documents.createCheckpoint(projectId, owner, {
      checkpointId, clientMutationId: randomUUID(), name: "Opening", sourceRevision: start.revision,
    });
    const verify = (action: string) => {
      for (const client of clients) {
        assert.equal(client.state, "synced", `${action}: ${client.failure ?? client.state}`);
        assert.equal(client.updateRefusals, 0);
        checkWords(documentOf(client), draft, action, parked);
      }
      assert.deepEqual(documentOf(clients[0]), documentOf(clients[1]), "clients disagree");
    };

    for (let i = 0; i < (replay?.length ?? 14); i++) {
      const step = replay ? replay[i]! : next(draft, parked, i);
      trace.push(step);
      const { kind, by, row, at, id } = step;
      const other = by === 0 ? 1 : 0;
      const client = clients[by], peer = clients[other];
      const word = (who: number) => (who === 0 ? "alice" : "bob") + id;
      // Removing a step can also remove a later gesture's target. Never
      // report an invalid replay (e.g. appending past the end) as a witness.
      const sentence = draft[row];
      assert.ok(sentence, "invalid replay row");
      const words = sentence.text.split(/\s+/u);
      assert.ok(available(draft.length, words.length, parked.length > 0).includes(kind), "invalid replay target");
      if (kind === "delete" || kind === "split") assert.ok(at < words.length, "invalid replay range");
      else if (!["move", "join", "stash", "unstash", "checkpoint", "restart"].includes(kind)) {
        assert.ok(at <= words.length, "invalid replay gap");
      }
      const blocks = rows(client);
      const rowId = sentence.id;
      const sectionId = h.document.activeDraft.blocks[0]!.id;
      switch (kind) {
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
          structural(client, { kind: "split_row", rowId, newRowId, at: { beforeTokenId: blocks[row]!.tokens[at]!.id } });
          const parts = sentence.text.split(/(\s+)/u);
          draft.splice(row + 1, 0, { id: newRowId, text: parts.slice(at * 2).join("") });
          sentence.text = parts.slice(0, at * 2 - 1).join("");
          break;
        }
        case "join": {
          const source = Math.max(row, 1);
          structural(client, { kind: "join_rows", rowId: blocks[source]!.id, direction: "previous", words: null });
          draft[source - 1]!.text += "\n" + draft.splice(source, 1)[0]!.text;
          break;
        }
        case "move": {
          const first = row !== 0;
          structural(client, { kind: "move_rows", rowIds: [rowId], destination: { sectionId,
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
          await running.hub.close(true);
          running = server(h.db, options);
          links[0] = await connect(0);
          links[1] = await connect(1);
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
          const before = sentence.text;
          replace(client, row, at, word(by));
          insert(sentence, at, word(by));
          const target = kind === "different" ? (row + 1) % blocks.length : row;
          const front = at !== 0;
          replace(peer, target, front ? 0 : blocks[target]!.tokens.length, word(other));
          const theirs = draft[target]!;
          theirs.text = front ? word(other) + " " + theirs.text : theirs.text + " " + word(other);
          if (away) {
            await sync();
            const kept = client.unsentUpdate();
            assert.ok(kept);
            if (kind === "reload") {
              client.destroy();
              clients[by] = create();
            }
            links[by] = await connect(by);
            await sync();
            if (kind === "reload") assert.ok(clients[by].adopt(kept));
          }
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
      verify(kind);
    }

    const head = await saved();
    await sync();
    verify("save");
    checkWords(head.document, draft, "stored", parked);
    assert.deepEqual(content(head.document), content(documentOf(clients[0])), "saved script differs");
    clients[0].destroy();
    clients[0] = create();
    links[0] = await connect(0);
    await sync();
    verify("reload");
    assert.deepEqual(content(head.document), content(documentOf(clients[0])), "reloaded script differs");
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

function signature(error: unknown) {
  if (!(error instanceof Error)) return String(error);
  return error.message.split(/: expected |\n/u)[0]?.replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/giu, "id");
}

// From packages/project-collaboration, e.g.
// VERA_EDIT_SEED=100 VERA_EDIT_RUNS=100 npm test -- test/random-editing.test.ts
const first = Number(process.env.VERA_EDIT_SEED ?? 1);
const runs = Number(process.env.VERA_EDIT_RUNS ?? (process.env.VERA_EDIT_SEED ? 1 : 5));
it("preserves both writers' words through seeded live editing", async () => {
  assert.ok(Number.isSafeInteger(first) && first > 0 && first + runs <= 2 ** 32);
  assert.ok(Number.isSafeInteger(runs) && runs > 0);
  const counts = new Map<string, number>();
  for (let seed = first; seed < first + runs; seed++) {
    const trace: Step[] = [];
    try {
      await session(seed, trace);
    } catch (error) {
      console.error(`VERA_EDIT_SEED=${seed} ${JSON.stringify(trace)}`, error);
      const steps = await shortest(trace, async candidate => {
        try { await session(seed, [], candidate); }
        catch (other) { return signature(other) === signature(error); }
        return false;
      });
      throw new Error(`VERA_EDIT_SEED=${seed} shortest steps=${JSON.stringify(steps)}`, { cause: error });
    }
    for (const { kind } of trace) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  console.log(`Seeds ${first}..${first + runs - 1}`, Object.fromEntries(counts));
}, process.env.VERA_EDIT_RUNS || process.env.VERA_EDIT_SEED ? 2_000_000_000 : 55_000);
