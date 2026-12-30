import { randomUUID } from "node:crypto";

import {
  applyRowEditV2, presenterWordChoicesV2, validateScriptDocumentV2, type PresenterChoiceChangeV2, type RowEditCommandV2,
} from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";

import { CollaborationClient } from "../src/client.js";
import { findDraftRowText, sameJson } from "../src/tree.js";
import { database, harness, link, settle, type Link } from "./helpers.js";

/** TL#1965: two people choosing takes in one row, and typing around the choices. */
const TEXT = "Ants build cities every evening. Foxes guard hills in January.";
const T1 = randomUUID();
const T2 = randomUUID();
const NAMES = new Map<string, string>([[T1, "T1"], [T2, "T2"]]);
const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const done of cleanup.splice(0)) await done(); });

const documentOf = (client: CollaborationClient) => (client.read() as unknown as { document: ScriptDocumentV2 }).document;
const rowIn = (document: ScriptDocumentV2, id: string) => document.activeDraft.blocks.find((block) => block.id === id) as NarrationBlockV2;

async function pair(texts = [TEXT]) {
  const h = await harness(texts);
  cleanup.push(() => h.hub.close());
  const id = h.rowIds[0]!;
  const join = async (who: typeof h.owner) => {
    const client = new CollaborationClient({ undoCaptureMs: 0 });
    cleanup.push(() => { client.destroy(); });
    return { client, link: await link(h.hub, h.projectId, who, client) };
  };
  const a = await join(h.owner);
  const b = await join(h.editor);
  await settle(a.link, b.link);
  a.client.change((root) => {
    const row = rowIn((root as unknown as { document: ScriptDocumentV2 }).document, id);
    row.primaryVisualSequence!.slots = [{
      id: randomUUID(), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
    }];
    row.overlayEvents = [];
  });
  await settle(a.link, b.link);
  const settled = () => settle(a.link, b.link);
  return {
    h, id, a: a.client, b: b.client, settled,
    row: (client: CollaborationClient) => rowIn(documentOf(client), id),
    /** Drop both connections, let each person edit, then bring both back. */
    async together(first: () => void, second: () => void) {
      a.link.drop(); b.link.drop();
      first(); second();
      const again: Link[] = [await link(h.hub, h.projectId, h.owner, a.client), await link(h.hub, h.projectId, h.editor, b.client)];
      [a.link, b.link] = again as [Link, Link];
      await settled();
      expect(sameJson(a.client.read(), b.client.read())).toBe(true);
    },
    /** The merged script was saved, and it still opens and validates. */
    async saved() {
      expect(a.client.status?.materialization).toBe("current");
      const { document } = await h.documents.getDocument(h.projectId, h.owner);
      expect(validateScriptDocumentV2(document).diagnostics).toEqual([]);
      return rowIn(document, id);
    },
  };
}

/** One command against this person's copy, adopted the way the app adopts it. */
function apply(client: CollaborationClient, command: RowEditCommandV2): void {
  const basis = documentOf(client);
  const result = applyRowEditV2(basis, basis.rowEditRevision ?? 0, command);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  client.change((root) => { (root as unknown as { document: ScriptDocumentV2 }).document = result.document; });
}
const choose = (client: CollaborationClient, ...changes: PresenterChoiceChangeV2[]) => { apply(client, { kind: "edit_presenter_choices", changes }); };
const use = (row: NarrationBlockV2, first: number, last: number, readingId: string, from: number): PresenterChoiceChangeV2 => ({
  kind: "use_reading", rowId: row.id, id: randomUUID(), readingId, from, to: from + last - first, chosenBy: "editor",
  words: { startTokenId: row.tokens[first]!.id, endTokenId: row.tokens[last]!.id },
});
const edit = (client: CollaborationClient, id: string, from: string, to: string) => {
  const { text } = rowIn(documentOf(client), id);
  const startOffset = text.indexOf(from);
  expect(startOffset).toBeGreaterThanOrEqual(0);
  apply(client, { kind: "edit_narration_text", rowId: id, startOffset, endOffset: startOffset + from.length, insertedText: to, editId: randomUUID() });
};
/** What each word uses: "Ants T1 0". */
const words = (row: NarrationBlockV2) => {
  const chosen = presenterWordChoicesV2(row);
  return row.tokens.flatMap((token) => {
    const found = chosen.get(token.id);
    return found ? [`${token.value} ${NAMES.get(found.choice.readingId)} ${found.position}`] : [];
  });
};

describe("TL#1965 live take choices", () => {
  beforeAll(async () => { await database(); }, 30_000);

  it("keeps one person's reading and the other's shortlist, made in one row at the same moment", async () => {
    const h = await pair();
    const take = randomUUID();
    await h.together(
      () => { choose(h.a, use(h.row(h.a), 0, 4, T1, 0)); },
      () => { choose(h.b, { kind: "set_shortlist", rowId: h.id, takeId: take, shortlisted: true }); },
    );
    const row = await h.saved();
    expect(row.presenterReadings).toHaveLength(1);
    expect(row.presenterShortlist).toEqual([{ id: take }]);
  });

  it("keeps the first two choices of a row, made at the same moment", async () => {
    const h = await pair();
    const takes = [randomUUID(), randomUUID()].sort();
    await h.together(
      () => { choose(h.a, use(h.row(h.a), 0, 4, T1, 0), { kind: "set_shortlist", rowId: h.id, takeId: takes[0]!, shortlisted: true }); },
      () => { choose(h.b, use(h.row(h.b), 5, 9, T2, 0), { kind: "set_shortlist", rowId: h.id, takeId: takes[1]!, shortlisted: true }); },
    );
    const row = await h.saved();
    expect(words(row)).toEqual(["Ants T1 0", "build T1 1", "cities T1 2", "every T1 3", "evening. T1 4",
      "Foxes T2 0", "guard T2 1", "hills T2 2", "in T2 3", "January. T2 4"]);
    expect(row.presenterShortlist!.map((item) => item.id).sort()).toEqual(takes);
  });

  it("clearing the last choice of a row keeps the one a neighbour adds", async () => {
    const h = await pair();
    choose(h.a, use(h.row(h.a), 0, 4, T1, 0));
    await h.settled();
    const { startTokenId, endTokenId } = h.row(h.a).presenterReadings![0].words;
    await h.together(
      () => { choose(h.a, { kind: "clear_readings", rowId: h.id, words: { startTokenId, endTokenId } }); },
      () => { choose(h.b, use(h.row(h.b), 5, 9, T2, 0)); },
    );
    expect(words(await h.saved())).toEqual(["Foxes T2 0", "guard T2 1", "hills T2 2", "in T2 3", "January. T2 4"]);
  });

  it("two choices on the same words agree on one everywhere, and the next choice settles it", async () => {
    const h = await pair();
    await h.together(
      () => { choose(h.a, use(h.row(h.a), 0, 4, T1, 0)); },
      () => { choose(h.b, use(h.row(h.b), 0, 4, T2, 0)); },
    );
    const merged = await h.saved();
    expect(merged.presenterReadings).toHaveLength(2);
    expect(words(h.row(h.a))).toEqual(words(h.row(h.b)));
    choose(h.b, use(h.row(h.b), 0, 4, T1, 0));
    await h.settled();
    expect((await h.saved()).presenterReadings).toHaveLength(1);
  });

  it("keeps both halves when two people replace different parts of one item", async () => {
    const h = await pair();
    choose(h.a, use(h.row(h.a), 0, 9, T1, 0));
    await h.settled();
    const T3 = randomUUID();
    await h.together(
      () => { choose(h.a, use(h.row(h.a), 0, 1, T2, 0)); },
      () => { choose(h.b, use(h.row(h.b), 8, 9, T3, 0)); },
    );
    const chosen = [...presenterWordChoicesV2(await h.saved()).values()].map((word) => word.choice.readingId);
    expect(chosen).toEqual(expect.arrayContaining([T1, T2, T3]));
    expect(chosen).toHaveLength(10);
  });

  it("a chosen word removed by a merge leaves a script that opens and takes the next edit", async () => {
    const h = await pair();
    await h.together(
      () => { choose(h.a, use(h.row(h.a), 0, 4, T1, 0), use(h.row(h.a), 5, 9, T2, 0)); },
      () => { edit(h.b, h.id, "Ants ", ""); edit(h.b, h.id, " January.", ""); },
    );
    const merged = await h.saved();
    expect(merged.text).toBe("build cities every evening. Foxes guard hills in");
    expect(words(merged)).toEqual(["build T1 1", "cities T1 2", "every T1 3", "evening. T1 4", "Foxes T2 0", "guard T2 1", "hills T2 2", "in T2 3"]);
    edit(h.a, h.id, "hills", "dunes");
    await h.settled();
    apply(h.b, { kind: "split_row", rowId: h.id, newRowId: randomUUID(), at: { beforeTokenId: h.row(h.b).tokens[4]!.id } });
    await h.settled();
    expect(words(await h.saved())).toEqual(["build T1 1", "cities T1 2", "every T1 3", "evening. T1 4"]);
  });

  it("a whole sentence removed by a merge as it is chosen stays valid", async () => {
    const h = await pair();
    await h.together(
      () => { choose(h.a, use(h.row(h.a), 5, 9, T2, 0)); },
      () => { edit(h.b, h.id, " Foxes guard hills in January.", ""); },
    );
    const merged = await h.saved();
    expect(merged.presenterReadings).toHaveLength(1);
    expect(words(merged)).toEqual([]);
    edit(h.a, h.id, "Ants", "Bees");
    await h.settled();
    expect((await h.saved()).presenterReadings).toHaveLength(1);
  });

  it("replacing a whole sentence keeps its link, even while a neighbour types in the row", async () => {
    const h = await pair();
    choose(h.a, use(h.row(h.a), 0, 4, T1, 0), use(h.row(h.a), 5, 9, T2, 0));
    await h.settled();
    await h.together(
      () => { edit(h.a, h.id, "Foxes guard hills in January.", "Owls sleep late."); },
      () => { edit(h.b, h.id, "build", "often build"); },
    );
    const merged = await h.saved();
    expect(merged.text).toBe("Ants often build cities every evening. Owls sleep late.");
    // The words changed, so the take is suspended, but the sentence still knows it.
    expect(words(merged)).toEqual(["Ants T1 0", "build T1 1", "cities T1 2", "every T1 3", "evening. T1 4", "Owls T2 0", "sleep T2 1", "late. T2 2"]);
    expect(merged.presenterRemoved).toBeUndefined();
  });

  it("text replaced without a command loses the word IDs but not the choice", async () => {
    const h = await pair();
    choose(h.a, use(h.row(h.a), 5, 9, T2, 0));
    await h.settled();
    const text = findDraftRowText(h.a.doc, h.id)!;
    h.a.doc.transact(() => { text.delete(33, 29); text.insert(33, "Owls sleep late."); });
    await h.settled();
    const merged = await h.saved();
    expect(merged.text).toBe("Ants build cities every evening. Owls sleep late.");
    expect(merged.presenterReadings).toMatchObject([{ readingId: T2, words: { from: 0, to: 4 } }]);
    expect(words(merged)).toEqual([]);
  });

  it("undoes and redoes one press as one step, for the person who made it", async () => {
    const h = await pair();
    choose(h.b, { kind: "set_shortlist", rowId: h.id, takeId: T1, shortlisted: true });
    await h.settled();
    choose(h.a, use(h.row(h.a), 0, 4, T1, 0), use(h.row(h.a), 5, 9, T2, 0));
    await h.settled();
    const chosen = h.row(h.b).presenterReadings;
    h.a.undo();
    await h.settled();
    expect(h.row(h.b).presenterReadings).toBeUndefined();
    expect(h.row(h.b).presenterShortlist).toEqual([{ id: T1 }]);
    h.a.redo();
    await h.settled();
    expect((await h.saved()).presenterReadings).toEqual(chosen);
  });

  it("Undo of a deleted sentence brings its take back, also after it was typed again", async () => {
    const h = await pair();
    choose(h.a, use(h.row(h.a), 0, 4, T1, 0), use(h.row(h.a), 5, 9, T2, 0),
      { kind: "set_pickup", rowId: h.id, id: randomUUID(), words: { startTokenId: h.row(h.a).tokens[5]!.id, endTokenId: h.row(h.a).tokens[6]!.id }, note: "louder" });
    await h.settled();
    const chosen = await h.saved();
    const sentence = " Foxes guard hills in January.";

    edit(h.a, h.id, sentence, "");
    await h.settled();
    const deleted = await h.saved();
    expect(words(deleted)).toEqual(words(chosen).slice(0, 5));
    expect(deleted.presenterRemoved).toMatchObject([{ text: sentence.trim(), readings: [{ readingId: T2 }], pickups: [{ note: "louder" }] }]);

    // Undo straight away, seen by both people and saved.
    h.a.undo();
    await h.settled();
    expect(await h.saved()).toEqual(chosen);
    expect(h.row(h.b)).toEqual(chosen);

    // Typed again instead: no take. Undoing the typing and then the deletion still brings it back.
    h.a.redo();
    edit(h.a, h.id, "evening.", `evening.${sentence}`);
    await h.settled();
    const typed = await h.saved();
    expect(typed.text).toBe(TEXT);
    expect(words(typed)).toEqual(words(chosen).slice(0, 5));
    expect(typed.presenterRemoved).toHaveLength(1);
    h.a.undo(); h.a.undo();
    await h.settled();
    expect(await h.saved()).toEqual(chosen);
  });

  it("Undo of a deleted sentence brings its take back beside a neighbour's typing", async () => {
    const h = await pair();
    choose(h.a, use(h.row(h.a), 0, 4, T1, 0), use(h.row(h.a), 5, 9, T2, 0));
    await h.settled();
    const chosen = words(h.row(h.a));
    edit(h.a, h.id, " Foxes guard hills in January.", "");
    await h.settled();
    edit(h.b, h.id, "build", "often build");
    await h.settled();
    h.a.undo();
    await h.settled();
    const back = await h.saved();
    expect(back.text).toBe("Ants often build cities every evening. Foxes guard hills in January.");
    expect(words(back)).toEqual(chosen);
    expect(back.presenterRemoved).toBeUndefined();
  });

  it("Undo of clearing a row down to its two pictures brings its takes back", async () => {
    const h = await pair([TEXT, "Whales sing."]);
    const still = (text: string) => ({ kind: "visual" as const, payloadId: randomUUID(), pictureKind: "intentional_placeholder" as const,
      source: { kind: "intentional_placeholder" as const, text }, audioPolicy: "mute" as const, framingPolicy: "contain" as const, sourceUsage: null });
    h.a.change((root) => {
      const { document } = root as unknown as { document: ScriptDocumentV2 };
      const row = rowIn(document, h.id);
      const word = row.tokens[5]!;
      row.primaryVisualSequence!.slots = [
        { id: randomUUID(), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
          payload: still("Ants"), playoutPolicy: "match_structural_interval", version: 1 },
        { id: randomUUID(), kind: "content", relation: { kind: "sequential" }, boundaryBefore: { kind: "spoken_word", anchor: {
          blockId: row.id, tokenId: word.id, affinity: "before", quotedWord: word.value, anchorVersion: 1 } },
          payload: still("Foxes"), playoutPolicy: "match_structural_interval", version: 1 },
      ];
    });
    choose(h.a, use(h.row(h.a), 0, 4, T1, 0), use(h.row(h.a), 5, 9, T2, 0));
    await h.settled();
    const chosen = h.row(h.b);
    edit(h.a, h.id, TEXT, "");
    await h.settled();
    expect(h.row(h.b).type).toBe("visual_only");
    const other = documentOf(h.b).activeDraft.blocks.find((block) => block.type === "narration") as NarrationBlockV2;
    expect(other.presenterRemoved!.flatMap((entry) => entry.readings.map((item) => item.readingId))).toEqual([T1, T2]);
    expect((await h.saved()).type).toBe("visual_only");
    h.a.undo();
    await h.settled();
    expect(await h.saved()).toEqual(chosen);
    expect(h.row(h.b)).toEqual(chosen);
    expect(rowIn(documentOf(h.b), other.id).presenterRemoved).toBeUndefined();
  });

  it("choices wait unseen if a neighbour turns the row into a picture at the same moment", async () => {
    const h = await pair();
    await h.together(
      () => { choose(h.a, use(h.row(h.a), 0, 4, T1, 0)); },
      () => {
        h.b.change((root) => {
          const { blocks } = (root as unknown as { document: ScriptDocumentV2 }).document.activeDraft;
          blocks[blocks.findIndex((block) => block.id === h.id)] = {
            type: "visual_only", id: h.id, orderKey: "b", version: 2, visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
            payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "intentional_placeholder",
              source: { kind: "intentional_placeholder", text: "Map" }, audioPolicy: "mute", framingPolicy: "contain" },
          };
        });
      },
    );
    expect(await h.saved()).not.toHaveProperty("presenterReadings");
  });

  it("refuses a Viewer's choice and stores nothing", async () => {
    const h = await pair();
    const viewer = new CollaborationClient();
    cleanup.push(() => { viewer.destroy(); });
    const connection = await link(h.h.hub, h.h.projectId, h.h.viewer, viewer);
    await settle(connection);
    expect(viewer.canEdit).toBe(false);
    choose(viewer, use(h.row(viewer), 0, 4, T1, 0));
    await settle(connection);
    await h.settled();
    expect(viewer.state).toBe("sync failed");
    expect(h.row(h.a)).not.toHaveProperty("presenterReadings");
    expect(await h.saved()).not.toHaveProperty("presenterReadings");
  });

  it("adds nothing to the shared document of a script without choices", async () => {
    const h = await pair();
    expect(Buffer.from(Y.encodeStateAsUpdate(h.a.doc)).includes("presenterR")).toBe(false);
  });
});
