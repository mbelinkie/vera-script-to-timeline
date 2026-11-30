import { describe, expect, it } from "vitest";
import {
  createRowEditSessionV2, deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2,
  validateScriptDocumentV2, type RowEditCommandV2, type VisualSequenceEditCommandV2,
} from "../src/authoring-v2.js";
import type { NarrationBlockV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import { researchId as id, researchNote, researchStashFixture } from "./issue-367-fixture.js";

const gap = (afterRowId: string | null = null) => ({ sectionId: null, afterRowId, beforeRowId: null });
function rowAt(doc: ScriptDocumentV2, rowId: string): NarrationBlockV2 {
  const row = [...doc.activeDraft.blocks, ...(doc.stash ?? []).flatMap(bundle => bundle.rows)]
    .find(candidate => candidate.id === rowId);
  if (row?.type !== "narration") throw new Error("Missing narration row");
  return row;
}
function visuals(row: NarrationBlockV2) {
  return (row.primaryVisualSequence?.slots ?? []).flatMap(slot =>
    slot.kind === "content" && slot.payload.kind === "visual" ? [slot.payload] : []);
}
function reload(doc: ScriptDocumentV2) {
  const loaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(doc));
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) throw new Error("Reload failed");
  expect(loaded.document).toEqual(doc);
  return loaded.document;
}
function harness(doc: ScriptDocumentV2) {
  const session = createRowEditSessionV2(doc);
  const history: ScriptDocumentV2[] = [];
  function check(result: ReturnType<typeof session.apply>) {
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
  }
  return {
    session,
    apply(command: RowEditCommandV2) {
      history.push(session.document);
      check(session.apply(command));
    },
    visual(command: VisualSequenceEditCommandV2) {
      history.push(session.document);
      check(session.applyVisualEdit(command));
    },
    undoAll() {
      for (const before of history.reverse()) {
        const undo = session.undo();
        expect(undo.ok).toBe(true);
        expect({ ...undo.document, rowEditRevision: 0 }).toEqual({ ...before, rowEditRevision: 0 });
      }
    },
  };
}

describe("#710 edited note copies normalize the attachment mirror on saving", () => {
  it.each(["keep", "move", "delete"] as const)("%s: re-place after reload, preserve source and exact payload, and Undo", (operation) => {
    const { doc, note, clip } = researchStashFixture();
    const target = researchNote(760100);
    delete target.plainDirection;
    target.tokens.forEach(token => { token.spoken = true; });
    doc.activeDraft.blocks = [target];
    const h = harness(doc);
    h.apply({ kind: "place_stash_rows", rowIds: [note.id], destination: gap(target.id), includeDescendants: false });
    const copy = h.session.document.activeDraft.blocks[1] as NarrationBlockV2;
    const original = rowAt(h.session.document, note.id);
    const payload = visuals(copy)[0]!;
    expect(payload.selectedSourceRange).toEqual(clip.visualOnlyTiming.selectedSourceRange);
    expect(payload.researchClip).toEqual(clip.researchClip);
    expect(payload.source).toEqual(clip.payload.source);
    expect(payload.frameBinding).toEqual(clip.frameBinding);
    const text = "Edited closer";
    h.apply({ kind: "edit_row", rowId: copy.id, row: { ...copy, text, version: copy.version + 1,
      tokens: [{ ...copy.tokens[0]!, value: "Edited", startOffset: 0, endOffset: 6 },
        { ...copy.tokens[1]!, startOffset: 7, endOffset: 13 }] } });
    const slotId = copy.primaryVisualSequence!.slots[0]!.id;
    if (operation === "move") {
      h.visual({ kind: "move_visual_to_row", blockId: copy.id, slotId, destinationBlockId: target.id });
      h.visual({ kind: "attach_visual_to_words", blockId: target.id, slotId,
        startTokenId: target.tokens[0]!.id, endTokenId: target.tokens[1]!.id });
    } else if (operation === "delete") {
      h.visual({ kind: "delete_visual", blockId: copy.id, slotId });
    }
    h.apply({ kind: "stash_rows", rowIds: [copy.id], bundleId: id(760200) });
    const saved = reload(h.session.document);
    expect(saved.stashOutline?.find(entry => entry.rowId === copy.id)?.kind).toBe("row");
    const afterReload = harness(saved);
    afterReload.apply({ kind: "place_stash_rows", rowIds: [copy.id], destination: gap(target.id), includeDescendants: false });
    const placed = afterReload.session.document;
    expect(rowAt(placed, copy.id).text).toBe(text);
    expect(rowAt(placed, copy.id).attachedFootage).toBeUndefined();
    expect(rowAt(saved, copy.id).attachedFootage).toBeUndefined();
    expect(visuals(rowAt(placed, copy.id))).toEqual(operation === "keep" ? [payload] : []);
    expect(visuals(rowAt(placed, target.id))).toEqual(operation === "move" ? [payload] : []);
    expect(rowAt(placed, note.id)).toEqual(original);
    expect(rowAt(placed, note.id).attachedFootage?.clip).toEqual(clip);
    afterReload.undoAll();
    h.undoAll();
  });

  it("returns an unedited copy to its original note without creating a saved row", () => {
    const { doc, note } = researchStashFixture();
    const h = harness(doc);
    h.apply({ kind: "place_stash_rows", rowIds: [note.id], destination: gap(), includeDescendants: false });
    const copy = h.session.document.activeDraft.blocks[0]!;
    h.apply({ kind: "stash_rows", rowIds: [copy.id], bundleId: id(760201) });
    expect(h.session.document.activeDraft.blocks).toEqual([]);
    expect(h.session.document.stashOutline).toEqual(doc.stashOutline);
    expect(rowAt(h.session.document, note.id).attachedFootage).toEqual(note.attachedFootage);
    h.undoAll();
  });
});
