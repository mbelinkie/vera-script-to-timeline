import { randomUUID } from "node:crypto";

import {
  applyRowEditV2, applyVisualSequenceEditV2, projectPrimarySequenceV2, validateScriptDocumentV2,
} from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { CollaborationClient } from "../src/client.js";
import { sameJson } from "../src/tree.js";
import { database, harness, link, settle, type Link } from "./helpers.js";

/** TL#1963: Wide and Tight for a run of words, with two people in one row. */
const TEXT = "one two three four five six seven eight";
const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const done of cleanup.splice(0)) await done(); });

const documentOf = (item: CollaborationClient) => (item.read() as unknown as { document: ScriptDocumentV2 }).document;
const rowOf = (document: ScriptDocumentV2, id: string) => document.activeDraft.blocks.find((block) => block.id === id) as NarrationBlockV2;

async function pair() {
  const h = await harness([TEXT]);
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
  // Start from one On Camera passage, as the app stores a new row.
  a.client.change((root) => {
    const row = rowOf((root as unknown as { document: ScriptDocumentV2 }).document, id);
    row.primaryVisualSequence!.slots = [{
      id: randomUUID(), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
    }];
    row.overlayEvents = [];
  });
  await settle(a.link, b.link);
  return {
    id, a: a.client, b: b.client, settled: () => settle(a.link, b.link),
    /** Drop both connections, let each person edit, then bring both back. */
    async together(first: () => void, second: () => void) {
      a.link.drop(); b.link.drop();
      first(); second();
      const again: Link[] = [await link(h.hub, h.projectId, h.owner, a.client), await link(h.hub, h.projectId, h.editor, b.client)];
      [a.link, b.link] = again as [Link, Link];
      await settle(a.link, b.link);
    },
    saved: async () => (await h.documents.getDocument(h.projectId, h.owner)).document,
  };
}

/** One command against this person's copy, adopted the way the app adopts it. */
function frame(client: CollaborationClient, id: string, first: string, last: string, framing: "wide" | "tight"): void {
  const document = documentOf(client);
  const row = rowOf(document, id);
  const word = (value: string) => row.tokens.find((token) => token.value === value)!.id;
  const result = applyVisualSequenceEditV2(document, row.primaryVisualSequence!.version, {
    kind: "set_on_camera_framing_range", blockId: id, startTokenId: word(first), endTokenId: word(last), framing,
  });
  adopt(client, result);
}
function type(client: CollaborationClient, id: string, before: string, insertedText: string, removed = 0): void {
  const document = documentOf(client);
  const startOffset = rowOf(document, id).tokens.find((token) => token.value === before)!.startOffset;
  adopt(client, applyRowEditV2(document, document.rowEditRevision ?? 0, {
    kind: "edit_narration_text", rowId: id, startOffset, endOffset: startOffset + removed, insertedText, editId: randomUUID(),
  }));
}
function adopt(client: CollaborationClient, result: { ok: boolean; document: ScriptDocumentV2; diagnostics: unknown }): void {
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  client.change((root) => { (root as unknown as { document: ScriptDocumentV2 }).document = result.document; });
}

/** The page's cards by their words: "wide: one two", "tight: three four". */
function shown(document: ScriptDocumentV2, id: string): string[] {
  const row = projectPrimarySequenceV2(document).rows.find((item) => item.blockId === id)!;
  return row.cards.map((card) => `${card.framing}: ` +
    row.tokens.slice(card.startTokenIndex!, card.endTokenIndexExclusive!).map((token) => token.text).join(" "));
}

describe("TL#1963 live passage framing", () => {
  beforeAll(async () => { await database(); }, 30_000);

  it("keeps both people's framing on neighbouring words, on both screens and in the saved script", async () => {
    const h = await pair();
    frame(h.a, h.id, "three", "four", "tight");
    await h.settled();
    frame(h.b, h.id, "five", "five", "tight");
    await h.settled();
    frame(h.a, h.id, "eight", "eight", "tight");
    await h.settled();
    const expected = ["wide: one two", "tight: three four five", "wide: six seven", "tight: eight"];
    expect(shown(documentOf(h.a), h.id)).toEqual(expected);
    expect(sameJson(h.a.read(), h.b.read())).toBe(true);
    expect(shown(await h.saved(), h.id)).toEqual(expected);
    expect(h.a.status?.materialization).toBe("current");
  });

  it("undoes and redoes a split as one step for the person who made it", async () => {
    const h = await pair();
    const before = rowOf(documentOf(h.b), h.id).primaryVisualSequence;
    frame(h.a, h.id, "three", "four", "tight");
    await h.settled();
    h.a.undo();
    await h.settled();
    expect(rowOf(documentOf(h.b), h.id).primaryVisualSequence).toEqual(before);
    h.a.redo();
    await h.settled();
    expect(shown(documentOf(h.b), h.id)).toEqual(["wide: one two", "tight: three four", "wide: five six seven eight"]);
    expect(validateScriptDocumentV2(await h.saved()).valid).toBe(true);
  });

  it("merges framing with a neighbour's typing made at the same moment", async () => {
    const h = await pair();
    await h.together(
      () => { frame(h.a, h.id, "three", "four", "tight"); },
      () => { type(h.b, h.id, "five", "and "); },
    );
    expect(shown(documentOf(h.a), h.id)).toEqual(["wide: one two", "tight: three four and", "wide: five six seven eight"]);
    expect(sameJson(h.a.read(), h.b.read())).toBe(true);
    expect(validateScriptDocumentV2(await h.saved()).valid).toBe(true);
  });

  // A row's picture sequence is one value in the shared document, so two picture
  // edits in one row at the same instant keep one person's row. They must never blend.
  it("keeps one whole framing, never a mixture, when both frame the same row at the same moment", async () => {
    const h = await pair();
    await h.together(
      () => { frame(h.a, h.id, "three", "four", "tight"); },
      () => { frame(h.b, h.id, "five", "six", "tight"); },
    );
    expect([
      ["wide: one two", "tight: three four", "wide: five six seven eight"],
      ["wide: one two three four", "tight: five six", "wide: seven eight"],
    ]).toContainEqual(shown(documentOf(h.a), h.id));
    expect(sameJson(h.a.read(), h.b.read())).toBe(true);
    expect(validateScriptDocumentV2(await h.saved()).valid).toBe(true);
    // The other person sees the result and can simply set theirs again.
    frame(h.a, h.id, "three", "six", "tight");
    await h.settled();
    expect(shown(documentOf(h.b), h.id)).toEqual(["wide: one two", "tight: three four five six", "wide: seven eight"]);
  });

  it.each(["framing", "visual"])("reports a %s whose first word a peer deleted at the same moment, and Undo repairs it", async (kind) => {
    const h = await pair();
    await h.together(
      () => {
        if (kind === "framing") { frame(h.a, h.id, "three", "four", "tight"); return; }
        const document = documentOf(h.a);
        const row = rowOf(document, h.id);
        adopt(h.a, applyVisualSequenceEditV2(document, row.primaryVisualSequence!.version, {
          kind: "add_visual_on_selection", blockId: h.id, slotId: randomUUID(), payloadId: randomUUID(),
          startTokenId: row.tokens[2]!.id, endTokenId: row.tokens[3]!.id, visualType: "need_to_find",
        }));
      },
      () => { type(h.b, h.id, "three", "", 6); },
    );
    expect(rowOf(documentOf(h.a), h.id).text).toBe("one two four five six seven eight");
    expect(sameJson(h.a.read(), h.b.read())).toBe(true);
    expect(h.a.status).toMatchObject({ buildable: false, diagnostics: [{ code: "STALE_WORD_ANCHOR" }] });
    h.a.undo();
    await h.settled();
    expect(validateScriptDocumentV2(await h.saved()).valid).toBe(true);
    expect(rowOf(documentOf(h.b), h.id).text).toBe("one two four five six seven eight");
  });
});
