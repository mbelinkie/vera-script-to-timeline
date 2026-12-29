import assert from "node:assert/strict";

import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { expect, it } from "vitest";

import { CollaborationClient } from "../src/client.js";
import { editRow, harness, link, settle } from "./helpers.js";

function documentOf(client: CollaborationClient) {
  return client.read().document as unknown as ScriptDocumentV2;
}

function checkWords(document: ScriptDocumentV2, expected: string[][], action: string) {
  const actual = document.activeDraft.blocks.flatMap(row => row.type === "narration" ? [row.text.split(/\s+/u)] : []);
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
    const expected = ["start", "mine", "theirs"];
    checkWords(documentOf(a), [expected], "typing");
    if (fault === "peer Undo") {
      a.undo();
      expected.splice(1, 1);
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
