import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { NarrationBlockV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "../src/generated/contracts-v2.js";
import { applyRowEditV2, createRowEditSessionV2, type RowEditCommandV2 } from "../src/authoring-v2-rows.js";
import { applyVisualSequenceEditV2, createSortingTrialV2, deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2, type VisualSequenceEditCommandV2 } from "../src/authoring-v2.js";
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

describe("#969 exclusive movement and history", () => {
  it("refuses card moves in both directions, narrated Add and Change type, and audio matching", () => {
    const { document, blank, other } = fixture();
    const spoken = structuredClone(blank);
    spoken.id = id(97001);
    spoken.orderKey = "c";
    spoken.text = "word";
    spoken.tokens = [{ id: id(97002), value: "word", startOffset: 0, endOffset: 4 }];
    const sequence = spoken.primaryVisualSequence!;
    sequence.id = id(97003);
    const slot = sequence.slots[0]!;
    if (slot.kind !== "content") throw new Error("Expected content");
    slot.id = id(97004);
    slot.payload = { ...other.payload, pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: "Narrated" }, audioPolicy: "mute", sourceUsage: null, payloadId: id(97005) };
    const empty = structuredClone(blank);
    empty.id = id(97006);
    empty.orderKey = "d";
    empty.primaryVisualSequence!.id = id(97007);
    empty.primaryVisualSequence!.slots[0]!.id = id(97008);
    document.activeDraft.blocks.push(spoken, empty);
    expectValid(document);
    const session = createRowEditSessionV2(document);
    expect(session.apply(add).ok).toBe(true);
    for (const target of [other, spoken, empty]) {
      refuse(session, { kind: "move_wordless_visual", sourceRowId: blank.id, payloadId: add.payloadId,
        destinationRowId: target.id, replacementPayloadId: id(97009),
        ...(target.type === "narration" ? { destinationSlotId: id(97010), expectedDestinationSequenceVersion: 1 } : {}),
      }, "WALL_OF_TEXT_NOT_EXCLUSIVE");
    }
    refuse(session, { kind: "move_wordless_visual", sourceRowId: other.id, payloadId: other.payload.payloadId,
      destinationRowId: blank.id, replacementPayloadId: id(97009) }, "WALL_OF_TEXT_NOT_EXCLUSIVE");
    const before = session.document;
    const commands: Array<{ command: unknown; code: string }> = [
      { command: { kind: "move_visual_to_row", blockId: spoken.id, slotId: slot.id,
        destinationBlockId: blank.id, expectedDestinationRowVersion: before.activeDraft.blocks[0]!.version }, code: "WALL_OF_TEXT_NOT_EXCLUSIVE" },
      { command: { kind: "add_visual_on_selection", blockId: spoken.id, slotId: id(97011), payloadId: id(97012),
        startTokenId: spoken.tokens[0]!.id, endTokenId: spoken.tokens[0]!.id, visualType: "wall_of_text" }, code: "ADD_VISUAL_TYPE_INVALID" },
      { command: { kind: "change_visual_type", blockId: spoken.id, slotId: slot.id, to: { type: "wall_of_text" } }, code: "CHANGE_TYPE_INVALID" },
    ];
    for (const { command, code } of commands) {
      const result = applyVisualSequenceEditV2(before, 1, command as VisualSequenceEditCommandV2);
      expect(result.ok).toBe(false);
      expect(result.diagnostics.map(item => item.code)).toContain(code);
      expect(result.document).toEqual(before);
      expect(session.applyVisualEdit(command as VisualSequenceEditCommandV2).ok).toBe(false);
      expect(session.document).toEqual(before);
      expect(session.undoDepth).toBe(1);
    }
    const withCue = session.document;
    withCue.rowAudioSpans = [{
      id: id(97013), startRowId: blank.id, endRowId: blank.id,
      source: { mediaReferenceId: id(97015), artifactId: id(97016), artifactVersion: 1, contentHash: `sha256:${"b".repeat(64)}` },
      settings: { gainDb: -12 },
      timing: { sourceInFrame: 24, sourceOutFrame: 96, timelineIn: { kind: "row_edge", blockId: blank.id, edge: "start" } },
    }];
    expectValid(withCue);
    refuse(createRowEditSessionV2(withCue), { kind: "set_visual_only_audio_match", rowId: blank.id, payloadId: add.payloadId, cueId: id(97013) }, "VISUAL_AUDIO_MATCH_UNSUPPORTED");
    refuse(session, { kind: "add_row_transition", transitionId: id(97014), toRowId: blank.id,
      expectedToVersion: before.activeDraft.blocks[0]!.version }, "ROW_TRANSITION_INELIGIBLE");
    expect(session.apply({ kind: "set_visual_only_hold", rowId: blank.id, payloadId: add.payloadId, holdSeconds: 5.125 }).ok).toBe(true);
    expect(session.document.activeDraft.blocks[0]).toMatchObject({ visualOnlyTiming: { durationOverrideMs: 5125 } });
  });

  it("keeps five separate history entries and roundtrips the saved wall", () => {
    const { document, other } = fixture();
    const session = createRowEditSessionV2(document);
    const snapshots = [session.document];
    const apply = (command: RowEditCommandV2) => {
      const result = session.apply(command);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      snapshots.push(result.document);
    };
    apply(add);
    apply(copy);
    apply({ kind: "move_rows", rowIds: [add.rowId], destination: { sectionId: null, afterRowId: other.id, beforeRowId: null } });
    const bundleId = id(97020);
    apply({ kind: "stash_rows", rowIds: [add.rowId], bundleId });
    const decoded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(session.document));
    if (!decoded.ok) throw new Error(JSON.stringify(decoded.diagnostics));
    const bundle = decoded.document.stash!.find(item => item.id === bundleId)!;
    const expected = { id: add.rowId, payload: { payloadId: add.payloadId, source: { kind: "wall_of_text", text: copy.text } },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } };
    expect(bundle.rows[0]).toMatchObject(expected);
    const restore = { kind: "restore_stash", bundleId, destination: bundle.originalGap! } as const;
    const restored = createRowEditSessionV2(decoded.document).apply(restore);
    expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);
    apply(restore);
    expect(session.document).toEqual(restored.document);
    expect(session.document.activeDraft.blocks[1]).toMatchObject(expected);
    expect(session.undoDepth).toBe(5);
    const content = (doc: ScriptDocumentV2) => ({ ...doc, rowEditRevision: 0 });
    for (let i = 4; i >= 0; i--) {
      const result = session.undo();
      expect(result.ok).toBe(true);
      expect(content(result.document)).toEqual(content(snapshots[i]!));
    }
    expect(session.redoDepth).toBe(5);
    for (let i = 1; i <= 5; i++) {
      const result = session.redo();
      expect(result.ok).toBe(true);
      expect(content(result.document)).toEqual(content(snapshots[i]!));
    }
  });

  it.each(["all", "edits_only", "sorting_only"] as const)("keeps copy as content during %s Sorting acceptance", outcome => {
    const { document, other } = fixture();
    const session = createRowEditSessionV2(document);
    expect(session.apply(add).ok).toBe(true);
    const baseline = session.document;
    const trial = createSortingTrialV2(baseline);
    expect(trial.apply({ ...copy, extra: true } as RowEditCommandV2).ok).toBe(false);
    expect(trial.undoDepth).toBe(0);
    const edited = trial.apply(copy);
    expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);
    expect(trial.movedRowIds).toEqual([]);
    expect(trial.undo().ok).toBe(true);
    expect(trial.document.activeDraft).toEqual(baseline.activeDraft);
    expect(trial.apply(copy).ok).toBe(true);
    expect(trial.apply({ kind: "move_rows", rowIds: [add.rowId], destination: { sectionId: null, afterRowId: other.id, beforeRowId: null } }).ok).toBe(true);
    expect(trial.undoDepth).toBe(2);
    expect(trial.preview().activeDraft.blocks.map(row => row.id)).toEqual([other.id, add.rowId]);
    const accepted = trial.accept(baseline, outcome);
    expect(accepted.ok, JSON.stringify(accepted.diagnostics)).toBe(true);
    expect(accepted.document.activeDraft.blocks.map(row => row.id)).toEqual(outcome === "edits_only" ? [add.rowId, other.id] : [other.id, add.rowId]);
    expect(accepted.document.activeDraft.blocks.find(row => row.id === add.rowId)).toMatchObject({
      payload: { payloadId: add.payloadId, source: { kind: "wall_of_text", text: outcome === "sorting_only" ? "" : copy.text } },
    });
  });
});
