import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ScriptDocumentV2, VisualOnlyBlockV2 } from "../src/generated/contracts-v2.js";
import {
  applyRowEditV2,
  deserializeAuthoringDocumentV2,
  serializeAuthoringDocumentV2,
  validateScriptDocumentV2,
} from "../src/authoring-v2.js";
import { NEW_VISUAL_HOLD_MS, toNarratedPlacementV2 } from "../src/authoring-v2-wordless.js";

import { applyStashRowEditV2 } from "../src/authoring-v2-stash.js";
import { researchOccurrence, researchNote, researchStashFixture } from "./issue-367-fixture.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

function wall(text: string): VisualOnlyBlockV2 {
  return {
    type: "visual_only", id: id(91001), orderKey: "a", version: 1,
    payload: {
      kind: "visual", payloadId: id(91002), pictureKind: "wall_of_text",
      source: { kind: "wall_of_text", text }, audioPolicy: "mute",
    },
    visualOnlyTiming: { kind: "visual_only", durationOverrideMs: NEW_VISUAL_HOLD_MS },
  };
}

function fixture(): ScriptDocumentV2 {
  return (JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
  ), "utf8")) as { document: ScriptDocumentV2 }).document;
}

function input(text: string): ScriptDocumentV2 {
  const document = fixture();
  document.activeDraft = { blocks: [wall(text)], supportingItems: [] };
  return document;
}

function expectSchemaRefusal(document: unknown) {
  const result = validateScriptDocumentV2(document);
  expect(result.valid).toBe(false);
  expect(result.diagnostics).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: "SCHEMA_INVALID" }),
  ]));
  expect(deserializeAuthoringDocumentV2(JSON.stringify(document)).ok).toBe(false);
}

describe("Wall of Text schema boundaries", () => {
  it.each([
    "", "  café — 世界 😀\r\n\r\n" + "Long paragraph. ".repeat(300) + "\n",
  ])("round-trips the exact copy (case %#)", (text) => {
    const document = input(text);
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const decoded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(document));
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.document.activeDraft.blocks).toEqual(document.activeDraft.blocks);
  });

  it.each([
    { source: { kind: "intentional_placeholder", text: "other" } },
    { source: { kind: "wall_of_text" } },
    { source: { kind: "wall_of_text", text: "copy", url: "https://example.com" } },
    { pictureKind: "intentional_placeholder", framingPolicy: "contain" },
    { audioPolicy: "quiet" },
    { audioPolicy: "full" },
    { framingPolicy: "contain" },
  ])("rejects incompatible standalone payload (case %#)", (override) => {
    const document = input("copy");
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const row = wall("copy");
    expectSchemaRefusal({
      ...document,
      activeDraft: { ...document.activeDraft, blocks: [{ ...row, payload: { ...row.payload, ...override } }] },
    });
  });

  it.each(["picture-and-source", "source-only"] as const)(
    "refuses wall on narrated and overlay surfaces (%s)", (variant) => {
      const document = fixture();
      const row = document.activeDraft.blocks[0];
      if (row?.type !== "narration") throw new Error("Expected narration fixture");
      const sequence = row.primaryVisualSequence!;
      const slot = sequence.slots[0]!;
      if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual slot");
      expect(validateScriptDocumentV2(document).valid).toBe(true);
      const payload = {
        ...slot.payload,
        ...(variant === "picture-and-source" ? { pictureKind: "wall_of_text" } : {}),
        source: { kind: "wall_of_text", text: "copy" },
      };
      expectSchemaRefusal({
        ...document,
        activeDraft: { ...document.activeDraft, blocks: [{
          ...row, primaryVisualSequence: { ...sequence, slots: [{ ...slot, payload }] },
        }] },
      });
      const overlay = {
        id: id(91003), version: 1,
        payload: { ...slot.payload, payloadId: id(91004) },
        timing: { kind: "timed", start: { kind: "word", anchor: {
          blockId: row.id, tokenId: row.tokens[0]!.id, affinity: "before",
          quotedWord: row.tokens[0]!.value, anchorVersion: 1,
        } }, durationMs: 20 },
      };
      const withOverlay = (visual: unknown) => ({
        ...document, activeDraft: { ...document.activeDraft, blocks: [{
          ...row, overlayEvents: [{ ...overlay, payload: visual }],
        }] },
      });
      expect(validateScriptDocumentV2(withOverlay(overlay.payload)).valid).toBe(true);
      expectSchemaRefusal(withOverlay({ ...payload, payloadId: id(91004) }));
      const withUnattached = (visual: unknown) => ({
        ...document, activeDraft: { ...document.activeDraft, blocks: [{
          ...row, unattachedVisuals: [{ slotId: id(91005), version: 1, payload: visual }],
        }] },
      });
      const unattached = { ...slot.payload, payloadId: id(91006) };
      expect(validateScriptDocumentV2(withUnattached(unattached)).valid).toBe(true);
      expectSchemaRefusal(withUnattached({ ...payload, payloadId: id(91006) }));

    },
  );

  it("refuses converting a wall placement to a narrated visual", () => {
    const { payload, visualOnlyTiming } = wall("copy");
    expect(toNarratedPlacementV2({ payload, visualOnlyTiming })).toMatchObject({
      code: "WALL_OF_TEXT_NOT_EXCLUSIVE",
    });
  });
});

const code = "WALL_OF_TEXT_NOT_EXCLUSIVE";
const bundleId = id(91010);

function ordinary(): VisualOnlyBlockV2 {
  return {
    type: "visual_only", id: id(91011), orderKey: "b", version: 1,
    payload: {
      kind: "visual", payloadId: id(91012), pictureKind: "clip",
      source: { kind: "media_reference", mediaReferenceId: id(91013) },
      audioPolicy: "mute", framingPolicy: "contain",
    },
    visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 96 } },
  };
}

function parked(document: ScriptDocumentV2): ScriptDocumentV2 {
  const result = applyRowEditV2(document, document.rowEditRevision ?? 0, {
    kind: "stash_rows", rowIds: [document.activeDraft.blocks[0]!.id], bundleId,
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  expect(validateScriptDocumentV2(result.document).valid).toBe(true);
  return result.document;
}

function expectHardRefusal(document: ScriptDocumentV2, path: string) {
  const validation = validateScriptDocumentV2(document);
  expect(validation.valid).toBe(false);
  const diagnostics = validation.diagnostics.filter(item => item.code === code);
  expect(diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ jsonPath: path })]));
  expect(diagnostics.every(item => item.severity !== "warning")).toBe(true);
  expect(() => serializeAuthoringDocumentV2(document)).toThrow(/Wall of Text/);
  const decoded = deserializeAuthoringDocumentV2(JSON.stringify(document));
  if (decoded.ok) throw new Error("Expected Wall of Text reload refusal");
  expect(decoded.diagnostics).toContainEqual(expect.objectContaining({ code }));
}

function expectUnchanged(result: ReturnType<typeof applyRowEditV2>, document: ScriptDocumentV2, original: ScriptDocumentV2, expectedCode = code) {
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(false);
  expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: expectedCode })]));
  expect(result.document).toBe(document);
  expect(document).toEqual(original);
}

function addOrdinary(row: VisualOnlyBlockV2) {
  const { payload, visualOnlyTiming } = ordinary();
  row.additionalVisuals = [{ payload, visualOnlyTiming }];
}

const invalidRows: [string, (row: VisualOnlyBlockV2) => void][] = [
  ["ordinary extra", addOrdinary],
  ["second wall", row => {
    const { payload, visualOnlyTiming } = wall("another");
    row.additionalVisuals = [{ payload: { ...payload, payloadId: id(91014) }, visualOnlyTiming }];
  }],
  ["wall as extra", row => {
    const root = ordinary();
    row.additionalVisuals = [{ payload: row.payload, visualOnlyTiming: row.visualOnlyTiming }];
    row.payload = root.payload;
    row.visualOnlyTiming = root.visualOnlyTiming;
  }],
  ["cleared narration", row => {
    addOrdinary(row);
    row.clearedNarration = {
      id: id(91015), version: 1, slots: [
        { id: id(91016), version: 1, visualId: row.payload.payloadId },
        { id: id(91017), version: 1, visualId: row.additionalVisuals![0].payload.payloadId },
      ],
    };
  }],
  ["missing explicit hold", row => { delete row.visualOnlyTiming.durationOverrideMs; }],
  ["music match", row => { row.visualOnlyTiming.matchAudioDuration = { cueId: id(91018) }; }],
  ["research snapshot", row => { row.researchClip = researchOccurrence(92000).researchClip!; }],
  ["research frame binding", row => { row.frameBinding = researchOccurrence(92000).frameBinding!; }],
];

describe("Wall of Text exclusivity and persistence", () => {
  it.each(invalidRows)("refuses %s in both active and parked rows", (_name, mutate) => {
    const active = input("copy");
    const saved = parked(active);
    expect(validateScriptDocumentV2(active).valid).toBe(true);
    mutate(active.activeDraft.blocks[0] as VisualOnlyBlockV2);
    expectHardRefusal(active, "/activeDraft/blocks/0");

    const bundle = saved.stash!.find(item => item.id === bundleId)!;
    mutate(bundle.rows[0] as VisualOnlyBlockV2);
    expectHardRefusal(saved, `/stash/${saved.stash!.indexOf(bundle)}/rows/0`);
    const original = structuredClone(saved);
    expectUnchanged(applyRowEditV2(saved, saved.rowEditRevision ?? 0, {
      kind: "restore_stash", bundleId, destination: bundle.originalGap!,
    }), saved, original);
  });

  it("refuses raw narration text and clip source trim on a wall", () => {
    const document = input("copy");
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const row = wall("copy");
    expectSchemaRefusal({ ...document, activeDraft: { ...document.activeDraft, blocks: [{ ...row, text: "narration" }] } });
    row.visualOnlyTiming.placementDuration = { numerator: 4, denominator: 1 };
    expectSchemaRefusal({ ...document, activeDraft: { ...document.activeDraft, blocks: [row] } });
    row.visualOnlyTiming.selectedSourceRange = { startFrame: 0, durationFrames: 5 };
    expectSchemaRefusal({ ...document, activeDraft: { ...document.activeDraft, blocks: [row] } });
  });

  it.each(["active", "parked"] as const)("refuses embedded footage wall (%s)", surface => {
    const document = input("copy");
    const note = researchNote(92010);
    note.attachedFootage = { clip: ordinary() };
    document.activeDraft.blocks = [note];
    const target = surface === "parked" ? researchStashFixture().doc : document;
    expect(validateScriptDocumentV2(target).valid).toBe(true);
    const row = (surface === "parked" ? target.stash![1]!.rows[0] : target.activeDraft.blocks[0]) as typeof note;
    row.attachedFootage!.clip = wall("embedded");
    expectHardRefusal(target, surface === "parked" ? "/stash/1/rows/0/attachedFootage/clip" : "/activeDraft/blocks/0/attachedFootage/clip");
  });

  it("rejects an invalid saved replacement and an invalid active replacement atomically", () => {
    const active = input("copy");
    const saved = parked(active);
    const activeRow = structuredClone(active.activeDraft.blocks[0]) as VisualOnlyBlockV2;
    const savedRow = structuredClone(saved.stash![0]!.rows[0]) as VisualOnlyBlockV2;
    addOrdinary(activeRow);
    addOrdinary(savedRow);
    const initial = structuredClone(active);
    expectUnchanged(applyRowEditV2(active, active.rowEditRevision ?? 0, {
      kind: "edit_row", rowId: activeRow.id, row: activeRow,
    }), active, initial);
    const original = structuredClone(saved);
    expectUnchanged(applyStashRowEditV2(saved, saved.rowEditRevision ?? 0, {
      bundleId, rowId: savedRow.id, row: savedRow,
    }), saved, original);
    expectUnchanged(applyRowEditV2(saved, saved.rowEditRevision ?? 0, {
      kind: "edit_row", rowId: savedRow.id, row: savedRow,
    }), saved, original);
  });

  it("does not consume a saved wall when inserting a visual onto narration", () => {
    const saved = parked(input("copy"));
    const spoken = fixture().activeDraft.blocks.find(block => block.type === "narration");
    if (!spoken) throw new Error("Expected active narration");
    saved.activeDraft.blocks = [spoken];
    expect(validateScriptDocumentV2(saved).valid).toBe(true);
    const original = structuredClone(saved);
    expectUnchanged(applyRowEditV2(saved, saved.rowEditRevision ?? 0, {
      kind: "insert_stash_visual", stashRowId: wall("").id,
      destinationRowId: spoken.id, destinationSlotId: id(91021),
    }), saved, original);
  });

  it("keeps the exact wall copy and hold through reorder, stash, reload and restore", () => {
    const text = "  first\n\nsecond — 世界  ";
    const document = input(text);
    const row = wall(text);
    const other = ordinary();
    document.activeDraft.blocks.push(other);
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const moved = applyRowEditV2(document, document.rowEditRevision ?? 0, {
      kind: "move_rows", rowIds: [row.id],
      destination: { sectionId: null, afterRowId: other.id, beforeRowId: null },
    });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    expect(moved.document.activeDraft.blocks.map(block => block.id)).toEqual([other.id, row.id]);
    expect(validateScriptDocumentV2(moved.document).valid).toBe(true);
    const stash = applyRowEditV2(moved.document, moved.document.rowEditRevision ?? 0, {
      kind: "stash_rows", rowIds: [row.id], bundleId,
    });
    expect(stash.ok, JSON.stringify(stash.diagnostics)).toBe(true);
    expect(validateScriptDocumentV2(stash.document).valid).toBe(true);
    const decoded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(stash.document));
    if (!decoded.ok) throw new Error(JSON.stringify(decoded.diagnostics));
    const bundle = decoded.document.stash!.find(item => item.id === bundleId)!;
    expect(bundle.rows[0]).toMatchObject({ id: row.id, payload: row.payload, visualOnlyTiming: row.visualOnlyTiming });
    const restored = applyRowEditV2(decoded.document, decoded.document.rowEditRevision ?? 0, {
      kind: "restore_stash", bundleId, destination: bundle.originalGap!,
    });
    expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);
    expect(validateScriptDocumentV2(restored.document).valid).toBe(true);
    expect(restored.document.activeDraft.blocks[1]).toMatchObject({ id: row.id, payload: row.payload, visualOnlyTiming: row.visualOnlyTiming });
  });

  it.each(["incoming", "outgoing"] as const)("rejects a structurally adjacent parked %s transition", edge => {
    const document = input("copy");
    const row = wall("copy");
    const other = ordinary();
    const rows = edge === "incoming" ? [other, row] as const : [row, other] as const;
    document.activeDraft.blocks = [...rows];
    const result = applyRowEditV2(document, document.rowEditRevision ?? 0, {
      kind: "stash_rows", rowIds: rows.map(item => item.id), bundleId,
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
    result.document.rowTransitions = [{
      id: id(91020), fromRowId: rows[0].id, toRowId: rows[1].id,
      effect: "Cross Dissolve", settings: { durationFrames: 24, alignment: "center" }, state: "active",
    }];
    expect(validateScriptDocumentV2(result.document).diagnostics).not.toContainEqual(
      expect.objectContaining({ code: "ROW_REFERENCE_INVALID" }),
    );
    expectHardRefusal(result.document, "/rowTransitions/0");
  });

  it.each(["incoming", "outgoing", "opening"] as const)("refuses raw and commanded %s transitions", edge => {
    const document = input("copy");
    const row = wall("copy");
    const other = ordinary();
    const heading = { type: "section" as const, id: id(91019), title: "Next", orderKey: "heading", version: 1 };
    document.activeDraft.blocks = edge === "incoming" ? [other, heading, row] : [row, heading, other];
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const from = edge === "opening" ? undefined : edge === "incoming" ? other : row;
    const to = edge === "outgoing" ? other : row;
    const command = {
      kind: "add_row_transition" as const, transitionId: id(91020),
      ...(from ? { fromRowId: from.id, expectedFromVersion: from.version } : {}),
      toRowId: to.id, expectedToVersion: to.version,
    };
    const original = structuredClone(document);
    expectUnchanged(applyRowEditV2(document, document.rowEditRevision ?? 0, command),
      document, original, "ROW_TRANSITION_INELIGIBLE");

    for (const state of ["active", "needs_review"] as const) {
      const forged = structuredClone(document);
      forged.rowTransitions = [{
        id: command.transitionId, ...(from ? { fromRowId: from.id } : {}), toRowId: to.id,
        effect: "Cross Dissolve", settings: { durationFrames: 24, alignment: from ? "center" : "right" }, state,
      }];
      expectHardRefusal(forged, "/rowTransitions/0");
      const stash = parked(input("copy"));
      stash.activeDraft.blocks = [other];
      expect(validateScriptDocumentV2(stash).valid).toBe(true);
      stash.rowTransitions = [{ ...forged.rowTransitions[0]! }];
      expectHardRefusal(stash, "/rowTransitions/0");
    }
  });
});
