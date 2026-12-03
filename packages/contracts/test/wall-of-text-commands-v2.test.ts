import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { NarrationBlockV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "../src/generated/contracts-v2.js";
import { applyRowEditV2, createRowEditSessionV2, type RowEditCommandV2 } from "../src/authoring-v2-rows.js";
import { liftWordlessV2 } from "../src/authoring-v2-wordless.js";
import { validateScriptDocumentV2 } from "../src/authoring-v2-validation.js";

const id = (n: number) => "00000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");

function expectValid(document: ScriptDocumentV2): void {
  const result = validateScriptDocumentV2(document);
  expect(result.valid, JSON.stringify(result.diagnostics)).toBe(true);
}

function fixture() {
  const { document } = JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
  ), "utf8")) as { document: ScriptDocumentV2 };
  const blank: NarrationBlockV2 = {
    type: "narration", id: id(96901), orderKey: "a", version: 1,
    state: "active", timingPolicy: "narration_spine", text: "", tokens: [],
    notes: [], overlayEvents: [],
    primaryVisualSequence: { id: id(96902), version: 1, slots: [{
      id: id(96903), version: 1, kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval",
      payload: { kind: "on_camera", presenterChoiceId: null },
    }] },
  };
  const other: VisualOnlyBlockV2 = {
    type: "visual_only", id: id(96904), orderKey: "b", version: 1,
    payload: { kind: "visual", payloadId: id(96905), pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: "Other" }, audioPolicy: "mute", framingPolicy: "contain" },
    visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 3000 },
  };
  document.activeDraft = { blocks: [blank, other], supportingItems: [] };
  expectValid(document);
  return { document, blank, other };
}

const add = { kind: "add_visual_to_wordless_row", rowId: id(96901),
  payloadId: id(96906), slotId: id(96907), visualType: "wall_of_text" } as const;
const copy = { kind: "set_wall_of_text_copy", rowId: add.rowId, payloadId: add.payloadId,
  text: "  First paragraph\r\n\r\n" + "世界 — emoji 📝 ".repeat(300) + "\n  " } as const;

function refuse(session: ReturnType<typeof createRowEditSessionV2>, command: unknown, code: string, revision = session.revision) {
  const before = session.document;
  const undoDepth = session.undoDepth;
  const redoDepth = session.redoDepth;
  const originalRevision = session.revision;
  const result = session.apply(command as RowEditCommandV2, revision);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(false);
  expect(result.diagnostics.some((item) => item.code === code && typeof item.message === "string"),
    JSON.stringify(result.diagnostics)).toBe(true);
  expect(result.document).toEqual(before);
  expect(session.document).toEqual(before);
  expect(session.revision).toBe(originalRevision);
  expect(session.undoDepth).toBe(undoDepth);
  expect(session.redoDepth).toBe(redoDepth);
}

describe("#969 Wall of Text creation and copy", () => {
  it.each(["on_camera", "undefined"] as const)("promotes a blank %s row with exact 4s timing and edits verbatim", (base) => {
    const { document, blank, other } = fixture();
    const slot = blank.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content") throw new Error("Expected a content slot");
    if (base === "undefined") slot.payload = { kind: "undefined", payloadId: id(96908), description: "Not chosen" };
    expectValid(document);
    const session = createRowEditSessionV2(document, 9000);
    const revision = session.revision;
    const added = session.apply(add);
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    const expected = {
      type: "visual_only", id: blank.id, orderKey: blank.orderKey, version: blank.version + 1,
      payload: { kind: "visual", payloadId: add.payloadId, pictureKind: "wall_of_text",
        source: { kind: "wall_of_text", text: "" }, audioPolicy: "mute" },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    };
    expect(added.document.activeDraft.blocks).toEqual([expected, other]);
    expect(session.undoDepth).toBe(1);
    refuse(session, { ...copy, text: "" }, "ROW_EDIT_NO_CHANGE");
    const edited = session.apply(copy);
    expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);
    expect(edited.document.activeDraft.blocks).toEqual([{
      ...expected, version: blank.version + 2, payload: {
        ...expected.payload, source: { kind: "wall_of_text", text: copy.text },
      },
    }, other]);
    expect(session.revision).toBe(revision + 2);
    expect(session.undoDepth).toBe(2);
    refuse(session, copy, "ROW_EDIT_NO_CHANGE");
    const cleared = session.apply({ ...copy, text: "" });
    expect(cleared.ok, JSON.stringify(cleared.diagnostics)).toBe(true);
    expect(cleared.document.activeDraft.blocks).toEqual([{ ...expected, version: blank.version + 3 }, other]);
    expect(session.undoDepth).toBe(3);
    expect(session.undo().document.activeDraft).toEqual(edited.document.activeDraft);
    expect(session.redo().document.activeDraft).toEqual(cleared.document.activeDraft);
  });

  it("refuses nonempty rows, repeated walls, ordinary additions onto walls and invalid identities", () => {
    const { document, blank, other } = fixture();
    const slot = blank.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content") throw new Error("Expected a content slot");
    slot.payload = { ...other.payload, pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: "Authored" }, audioPolicy: "mute", sourceUsage: null, payloadId: id(96910) };
    expectValid(document);
    refuse(createRowEditSessionV2(document), add, "WALL_OF_TEXT_NOT_EXCLUSIVE");
    slot.payload = { kind: "on_camera", presenterChoiceId: null };
    blank.text = "word";
    blank.tokens = [{ id: id(96911), value: "word", startOffset: 0, endOffset: 4 }];
    expectValid(document);
    refuse(createRowEditSessionV2(document), add, "WORDLESS_PROMOTION_UNSAFE");
    blank.text = "";
    blank.tokens = [];
    const session = createRowEditSessionV2(document);
    refuse(session, { ...add, rowId: other.id }, "WALL_OF_TEXT_NOT_EXCLUSIVE");
    refuse(session, { ...add, payloadId: blank.id.toUpperCase() }, "VISUAL_ID_DUPLICATE");
    refuse(session, { ...add, slotId: add.payloadId }, "VISUAL_ID_DUPLICATE");
    refuse(session, { ...add, visualType: "image" }, "ROW_COMMAND_INVALID");
    refuse(session, { ...add, text: "extra" }, "ROW_COMMAND_INVALID");
    expect(session.apply(add).ok).toBe(true);
    for (const visualType of ["wall_of_text", "onscreen_placeholder", "need_to_find"]) {
      refuse(session, { ...add, visualType, payloadId: id(96912), slotId: id(96913) }, "WALL_OF_TEXT_NOT_EXCLUSIVE");
    }
  });

  it.each(["opening", "incoming", "outgoing"] as const)("refuses a blank row with a parked %s transition", (edge) => {
    const { document, blank, other } = fixture();
    document.rowTransitions = [{
      id: id(96914), ...(edge === "opening" ? {} : { fromRowId: edge === "incoming" ? other.id : blank.id }),
      toRowId: edge === "outgoing" ? other.id : blank.id,
      effect: "Cross Dissolve", settings: { durationFrames: 12, alignment: edge === "opening" ? "right" : "center" }, state: "needs_review",
    }];
    expectValid(document);
    refuse(createRowEditSessionV2(document), add, "WALL_OF_TEXT_NOT_EXCLUSIVE");
  });

  it("refuses invalid copy shape, targets, stale revisions and exhausted row version", () => {
    const { document, other } = fixture();
    const session = createRowEditSessionV2(document);
    refuse(session, copy, "WALL_OF_TEXT_NOT_EXCLUSIVE");
    refuse(session, { ...copy, rowId: other.id, payloadId: other.payload.payloadId }, "WALL_OF_TEXT_NOT_EXCLUSIVE");
    expect(session.apply(add).ok).toBe(true);
    for (const command of [
      { ...copy, text: null }, { ...copy, text: 123 }, { ...copy, extra: true },
      { kind: copy.kind, rowId: copy.rowId, payloadId: copy.payloadId },
      { ...copy, rowId: "bad" }, { ...copy, payloadId: "bad" },
    ]) refuse(session, command, "ROW_COMMAND_INVALID");
    refuse(session, { ...copy, payloadId: id(96915) }, "WALL_OF_TEXT_NOT_EXCLUSIVE");
    refuse(session, { ...copy, rowId: id(96916) }, "WALL_OF_TEXT_NOT_EXCLUSIVE");
    refuse(session, copy, "ROW_REVISION_STALE", session.revision - 1);
    const stale = applyRowEditV2(session.document, session.revision - 1, copy);
    expect(stale.diagnostics).toContainEqual(expect.objectContaining({ code: "ROW_REVISION_STALE" }));
    expect(stale.document).toEqual(session.document);
    const exhausted = session.document;
    exhausted.activeDraft.blocks[0]!.version = Number.MAX_SAFE_INTEGER;
    refuse(createRowEditSessionV2(exhausted), copy, "ROW_CONTENT_INVALID");
  });

  it("refuses lifting the wall at the shared placement boundary", () => {
    const { document } = fixture();
    const session = createRowEditSessionV2(document);
    const added = session.apply(add);
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    const row = added.document.activeDraft.blocks[0];
    if (row?.type !== "visual_only") throw new Error("Expected a Wall of Text row");
    const before = structuredClone(row);
    expect(liftWordlessV2(row, add.payloadId, id(96919))).toMatchObject({
      code: "WALL_OF_TEXT_NOT_EXCLUSIVE",
    });
    expect(row).toEqual(before);
  });

  it("keeps ordinary placeholder addition unchanged", () => {
    const { document, other } = fixture();
    const session = createRowEditSessionV2(document);
    expect(session.apply({ ...add, visualType: "onscreen_placeholder" }).ok).toBe(true);
    const appended = session.apply({ ...add, rowId: other.id, visualType: "need_to_find",
      payloadId: id(96917), slotId: id(96918) });
    expect(appended.ok, JSON.stringify(appended.diagnostics)).toBe(true);
    expect(appended.document.activeDraft.blocks[1]).toMatchObject({ additionalVisuals: [{
      payload: { pictureKind: "unresolved_visual" }, visualOnlyTiming: { durationOverrideMs: 4000 },
    }] });
  });
});
