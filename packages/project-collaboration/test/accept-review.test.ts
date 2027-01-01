import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { acceptReviewedScript, ReviewAcceptError } from "../src/accept-review.js";
import { CollaborationClient } from "../src/client.js";
import type { JsonObject } from "../src/tree.js";
import { database, harness, link, settle, type Link } from "./helpers.js";

const BEFORE = "From the western pier, the wake disappears beneath the surface.";
const AFTER = "From the western pier, the wake disappears.";
const TEXTS = ["The tide turned.", BEFORE, "The keeper wrote it down.", "Nobody read it."];
// The step reconcile_script itself runs to take the words out (review-word-cuts-cli.ts).
const CUTTER = fileURLToPath(new URL("../../contracts/src/review-word-cuts-cli.ts", import.meta.url));

const clients: CollaborationClient[] = [];
const links: Link[] = [];
afterEach(() => { for (const item of clients.splice(0)) item.destroy(); links.splice(0); });

const documentOf = (client: CollaborationClient) => client.read().document as JsonObject & ScriptDocumentV2;
const rowsOf = (client: CollaborationClient) =>
  documentOf(client).activeDraft.blocks.filter((block): block is NarrationBlockV2 => block.type === "narration");
const textOf = (client: CollaborationClient, id: string) => rowsOf(client).find((row) => row.id === id)?.text;

function type(client: CollaborationClient, id: string, text: string): void {
  client.change((root) => {
    const { blocks } = (root.document as unknown as ScriptDocumentV2).activeDraft;
    (blocks.find((block) => block.id === id) as NarrationBlockV2).text = text;
  });
}

async function open() {
  const h = await harness(TEXTS);
  // The ordinary half-second in which typing joins one Undo step.
  const [reviewer, second] = [new CollaborationClient(), new CollaborationClient()];
  clients.push(reviewer, second);
  links.push(await link(h.hub, h.projectId, h.owner, reviewer), await link(h.hub, h.projectId, h.editor, second));
  await settle(...links);
  return { ...h, reviewer, second };
}

/** What reconcile_script returns for C02: the words gone and Footage 3 ending earlier. */
function acceptedC02(reviewed: JsonObject, rowId: string): JsonObject {
  const document = structuredClone(reviewed) as JsonObject & ScriptDocumentV2;
  const row = document.activeDraft.blocks.find((block) => block.id === rowId) as NarrationBlockV2;
  row.resolveCut = { clips: [{
    mediaId: "media-buoy", name: "buoy-current_0820", trackKind: "video", trackIndex: 1,
    offset: 100, durationFrames: 67, sourceStartFrame: 0, sourceEndFrame: 67,
  }] };
  const tokenIds = row.tokens.slice(-3).map((token) => token.id);
  const done = spawnSync(process.execPath, [CUTTER], {
    encoding: "utf8", input: JSON.stringify({ document, cuts: [{ rowId, tokenIds, editId: "00000000-0000-4000-8000-000000002067" }] }),
  });
  const result = JSON.parse(done.stdout) as { ok: boolean; document: JsonObject; message?: string };
  expect(result.message).toBeUndefined();
  return result.document;
}

describe("#2067 accepting a Resolve review in the shared script", () => {
  beforeAll(async () => { await database(); }, 30_000);

  it("C02 is one Undo, and a second person's edits are kept through it", async () => {
    const { reviewer, second, rowIds } = await open();
    const [first, cut, third, last] = rowIds as [string, string, string, string];
    const reviewed = structuredClone(documentOf(reviewer));
    const accepted = acceptedC02(reviewed, cut);

    // While the review is open, a second person edits one row; the reviewer types in another.
    type(second, third, "The keeper wrote it all down.");
    await settle(...links);
    type(reviewer, first, "The tide had turned.");
    const beforeAccept = structuredClone(rowsOf(reviewer).find((row) => row.id === cut));
    const steps = reviewer.undoManager.undoStack.length;

    acceptReviewedScript(reviewer, reviewed, accepted);
    // One step of its own, though it came within half a second of the typing on both sides.
    expect(reviewer.undoManager.undoStack.length).toBe(steps + 1);
    await settle(...links);
    for (const client of [reviewer, second]) {
      expect(textOf(client, cut)).toBe(AFTER);
      expect(rowsOf(client).find((row) => row.id === cut)!.resolveCut!.clips[0]!.durationFrames).toBe(67);
      expect(textOf(client, first)).toBe("The tide had turned.");
      expect(textOf(client, third)).toBe("The keeper wrote it all down.");
    }

    // The second person goes on editing after the accept, then it is undone.
    type(second, last, "Nobody ever read it.");
    await settle(...links);
    reviewer.undo();
    await settle(...links);
    for (const client of [reviewer, second]) {
      expect(rowsOf(client).find((row) => row.id === cut)).toEqual(beforeAccept);
      expect(textOf(client, first)).toBe("The tide had turned.");
      expect(textOf(client, third)).toBe("The keeper wrote it all down.");
      expect(textOf(client, last)).toBe("Nobody ever read it.");
    }
    reviewer.redo();
    await settle(...links);
    expect(textOf(second, cut)).toBe(AFTER);
    expect(textOf(second, last)).toBe("Nobody ever read it.");
  });

  it("the second person's own Undo never takes back the accept", async () => {
    const { reviewer, second, rowIds } = await open();
    const reviewed = structuredClone(documentOf(reviewer));
    const accepted = acceptedC02(reviewed, rowIds[1]!);
    type(second, rowIds[2]!, "Changed.");
    await settle(...links);
    acceptReviewedScript(reviewer, reviewed, accepted);
    await settle(...links);
    second.undo();
    await settle(...links);
    expect(textOf(reviewer, rowIds[1]!)).toBe(AFTER);
    expect(textOf(reviewer, rowIds[2]!)).toBe(TEXTS[2]);
  });

  it("writes nothing when the second person changed the same row, and names it", async () => {
    const { reviewer, second, rowIds } = await open();
    const cut = rowIds[1]!;
    const reviewed = structuredClone(documentOf(reviewer));
    const accepted = acceptedC02(reviewed, cut);
    type(second, cut, BEFORE.replace("western", "eastern"));
    await settle(...links);
    const before = documentOf(reviewer);
    let refused: unknown;
    try { acceptReviewedScript(reviewer, reviewed, accepted); } catch (error) { refused = error; }
    expect(refused).toBeInstanceOf(ReviewAcceptError);
    expect((refused as ReviewAcceptError).rowIds).toEqual([cut]);
    expect(documentOf(reviewer)).toEqual(before);
    expect(reviewer.undoManager.undoStack).toEqual([]);
  });

  it("keeps a row the second person added while a removed and a moved row are accepted", async () => {
    const { reviewer, second, rowIds } = await open();
    const [first, cut, third, last] = rowIds as [string, string, string, string];
    const reviewed = structuredClone(documentOf(reviewer));
    const accepted = structuredClone(reviewed);
    const draft = accepted.activeDraft.blocks;
    draft.splice(draft.findIndex(({ id }) => id === cut), 1);
    const [moved] = draft.splice(draft.findIndex(({ id }) => id === last), 1);
    draft.splice(1, 0, moved!);
    draft.forEach((row, index) => { row.orderKey = `a${String(index).padStart(8, "0")}`; });
    const added = { ...structuredClone(rowsOf(second)[0]!), id: "00000000-0000-4000-8000-00000000beef", text: "Added.", tokens: [] };
    second.change((root) => {
      const { blocks } = (root.document as unknown as ScriptDocumentV2).activeDraft;
      blocks.splice(blocks.findIndex(({ id }) => id === third) + 1, 0, added);
    });
    await settle(...links);
    acceptReviewedScript(reviewer, reviewed, accepted);
    await settle(...links);
    expect(rowsOf(second).map(({ id }) => id)).toEqual([last, first, third, added.id]);
    reviewer.undo();
    await settle(...links);
    expect(rowsOf(second).map(({ id }) => id)).toEqual([first, cut, third, added.id, last]);
  });

  const dissolve = (id: string, fromRowId: string, toRowId: string) => ({
    id, fromRowId, toRowId, effect: "Cross Dissolve", settings: { durationFrames: 12, alignment: "center" }, state: "active",
  });
  const refusal = (work: () => void): readonly string[] => {
    try { work(); } catch (error) { if (error instanceof ReviewAcceptError) return error.rowIds; throw error; }
    throw new Error("Nothing was refused");
  };

  it("refuses a transition whose rows a second person has since parted", async () => {
    const { reviewer, second, rowIds } = await open();
    const [first, cut] = rowIds as [string, string];
    const reviewed = structuredClone(documentOf(reviewer)) as JsonObject;
    const accepted = { ...reviewed, rowTransitions: [dissolve("00000000-0000-4000-8000-0000000000a1", first, cut)] } as JsonObject;
    const added = { ...structuredClone(rowsOf(second)[0]!), id: "00000000-0000-4000-8000-00000000beef", text: "Added.", tokens: [] };
    second.change((root) => {
      const { blocks } = (root.document as unknown as ScriptDocumentV2).activeDraft;
      blocks.splice(blocks.findIndex(({ id }) => id === cut), 0, added);
    });
    await settle(...links);
    const before = documentOf(reviewer);
    expect(refusal(() => { acceptReviewedScript(reviewer, reviewed, accepted); })).toEqual([first, cut]);
    expect(documentOf(reviewer)).toEqual(before);
  });

  it("refuses a second transition on one divider, and a removed row somebody now points at", async () => {
    const { reviewer, second, rowIds } = await open();
    const [first, cut] = rowIds as [string, string];
    const reviewed = structuredClone(documentOf(reviewer)) as JsonObject;
    const transition = { ...reviewed, rowTransitions: [dissolve("00000000-0000-4000-8000-0000000000a1", first, cut)] } as JsonObject;
    const removed = structuredClone(reviewed) as JsonObject & ScriptDocumentV2;
    removed.activeDraft.blocks = removed.activeDraft.blocks.filter(({ id }) => id !== cut);
    second.change((root) => {
      (root.document as JsonObject).rowTransitions = [dissolve("00000000-0000-4000-8000-0000000000b2", first, cut)];
    });
    await settle(...links);
    expect(refusal(() => { acceptReviewedScript(reviewer, reviewed, transition); })).toEqual([first, cut]);
    expect(refusal(() => { acceptReviewedScript(reviewer, reviewed, removed); })).toEqual([first, cut]);
    expect(reviewer.undoManager.undoStack).toEqual([]);
  });

  it("refuses another script's review", async () => {
    const { reviewer } = await open();
    const reviewed = structuredClone(documentOf(reviewer));
    expect(() => acceptReviewedScript(reviewer, { ...(reviewed as JsonObject), id: "other" }, reviewed)).toThrow(/another script/);
  });
});
