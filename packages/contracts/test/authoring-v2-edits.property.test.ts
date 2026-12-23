import { describe, expect, it } from "vitest";
import { applyVisualSequenceEditV2 } from "../src/authoring-v2-edits.js";
import { validateScriptDocumentV2 } from "../src/authoring-v2-validation.js";
import type { VisualSequenceEditCommandV2 } from "../src/authoring-v2.js";
import { documentOf, freshIds, generateV2, narration, prng, standalone, visual, wordAnchor } from "./support/generate-v2.js";
import { propertySeeds, propertyTimeout } from "./support/property-v2.js";
import { allRows, inventory, applyStep, initialState, editFamily, replay, runEdits, shrink, type ReplayResult, type RecordedStep, type EditStep } from "./support/v2-edit-steps.js";

describe("generated authoring v2 edit closure", () => {
  it("replays concrete state-dependent commands without losing authored content", () => {
    const successes = new Set<string>();
    for (const seed of propertySeeds(100)) {
      const document = generateV2(seed, 2 + prng(seed)(10));
      const trace = runEdits(document, seed, 1 + prng(seed ^ 0x4f4f)(50));
      for (const { step, outcome } of trace) {
        if (outcome === "ok") successes.add(editFamily(step));
      }
      if (seed === 1) expect(replay(document, JSON.parse(JSON.stringify(trace)) as RecordedStep[])).toEqual({ kind: "pass" });
    }
    if (!process.env.VERA_PROPERTY_SEED && !process.env.VERA_PROPERTY_RUNS) {
      console.log("successful edit families", [...successes].sort().join(", "));
      expect([...successes].sort()).toEqual(expect.arrayContaining([
        "create_row", "delete_rows", "move_rows", "sorting", "split_row", "join_rows",
        "edit_narration_text", "make_stage_direction", "make_spoken", "create_section",
        "rename_section", "delete_section_break", "stash_rows", "restore_stash", "saved",
        "add_visual_on_selection", "change_visual_type", "delete_visual", "move_visual_to_row",
        "delete_slot", "flatten_cutaway_group", "swap_payloads", "swap_ranges", "move_word_boundary",
        "stash_visual", "insert_stash_visual", "rename_visual_placement",
        "attach_visual_to_words", "set_visual_range", "set_on_camera_framing", "set_on_camera_framing_range", "insert_sequential",
        "create_draft_supporting_item", "edit_draft_supporting_item", "reattach_draft_supporting_item",
        "unplace_draft_supporting_item", "dismiss_draft_supporting_item", "create_row_audio_span",
        "delete_row_audio_span", "move_music_cue_endpoint", "music", "add_visual_to_wordless_row",
        "set_visual_only_hold", "reorder_visual_only", "set_wall_of_text_copy", "move_wordless_visual",
        "spotlight:attach", "spotlight:add_groups", "spotlight:move", "spotlight:delete",
        "comment:create", "comment:reply", "comment:resolve", "comment:reopen", "comment:reattach",
      ]));
    }
  }, propertyTimeout(45_000));

  it("requires successful specialty operations with known eligible inputs", () => {
    const id = freshIds();
    const a = narration(id, "One two three four five six.", "a", visual(id, 0));
    const b = narration(id, "Seven eight nine ten eleven.", "b", visual(id, 0));
    const c = standalone(id, "c", 1);
    const d = standalone(id, "d", 2);
    const initial = documentOf(id, [a, b, c, d]);
    const pictureId = id();
    initial.activeDraft.supportingItems.push({ id: pictureId, version: 1, orderKey: "p", content: "Synthetic picture",
      role: "picture", pictureKind: "image", source: { kind: "media_reference", mediaReferenceId: id() },
      placement: { kind: "unplaced", reason: "Choose words" } });
    let state = initialState(initial);
    const act = (step: EditStep) => {
      const result = applyStep(state, step, id());
      if ("dependency" in result) throw new Error("Unexpected dependency");
      expect(result.outcome, JSON.stringify(step)).toBe("ok");
      state = result.state;
    };
    const version = (rowId: string) => {
      const row = state.document.activeDraft.blocks.find(item => item.id === rowId);
      if (row?.type !== "narration") throw new Error("Expected narration");
      return row.primaryVisualSequence!.version;
    };
    const secondSlotId = id();
    act({ driver: "visual", version: version(a.id), command: { kind: "insert_sequential", blockId: a.id,
      slotId: secondSlotId, boundary: wordAnchor(a, 2), payload: visual(id, 0) } });
    const firstSlotId = a.primaryVisualSequence!.slots[0]!.id;
    act({ driver: "visual", version: version(a.id), command: { kind: "set_playout_policy", blockId: a.id,
      slotId: firstSlotId, policy: "complete_logged_clip" } });
    act({ driver: "visual", version: version(a.id), command: { kind: "set_playout_policy", blockId: a.id,
      slotId: firstSlotId, policy: "match_structural_interval", nextBoundary: wordAnchor(a, 2) } });
    act({ driver: "visual", version: version(a.id), command: { kind: "move_payload", sourceBlockId: a.id,
      sourceSlotId: secondSlotId, sourceRepair: "reject", destinationBlockId: b.id,
      expectedDestinationSequenceVersion: version(b.id),
      destination: { kind: "sequential", boundary: wordAnchor(b, 2), slotId: id() } } });
    act({ driver: "visual", version: version(a.id), command: { kind: "promote_supporting_picture", blockId: a.id,
      supportingItemId: pictureId, destination: { kind: "sequential", boundary: wordAnchor(a, 2), slotId: id() },
      audioPolicy: "mute", framingPolicy: "contain", sourceUsage: null } });
    act({ driver: "row", command: { kind: "move_wordless_visual", sourceRowId: c.id, destinationRowId: d.id,
      payloadId: c.payload.payloadId, replacementPayloadId: id() } });
    const source = { mediaReferenceId: id(), artifactId: id(), artifactVersion: 1, contentHash: "sha256:" + "d".repeat(64) };
    const cueId = id();
    const wordless = state.document.activeDraft.blocks.find(item => item.id === d.id)!;
    act({ driver: "row", command: { kind: "create_row_audio_span", rowId: d.id, cueId,
      expectedRowVersion: wordless.version, source } });
    act({ driver: "music", command: { cueId, timing: { sourceInFrame: 0, sourceOutFrame: 72,
      timelineIn: { kind: "row_edge", blockId: d.id, edge: "start" } } } });
    act({ driver: "row", command: { kind: "set_visual_only_audio_match", rowId: d.id, payloadId: d.payload.payloadId, cueId } });
    act({ driver: "row", command: { kind: "set_visual_only_audio_match", rowId: d.id, payloadId: d.payload.payloadId, cueId: null } });
    act({ driver: "row", command: { kind: "delete_row_audio_span", cueId } });
    // Transitions require two simple eligible pictures at the divider,
    // not the multi-slot sequences just edited above.
    const from = narration(id, "Transition from this clip.", "from", { ...visual(id, 0), audioPolicy: "mute" });
    const to = narration(id, "Transition to this clip.", "to", { ...visual(id, 0), audioPolicy: "mute" });
    state = initialState(documentOf(id, [from, to]));
    const divider = { transitionId: id(), fromRowId: from.id, toRowId: to.id, expectedFromVersion: from.version, expectedToVersion: to.version };
    act({ driver: "row", command: { kind: "add_row_transition", ...divider } });
    act({ driver: "row", command: { kind: "edit_row_transition", ...divider, settings: { durationFrames: 8, alignment: "center" } } });
    act({ driver: "row", command: { kind: "remove_row_transition", ...divider } });
  });

  it.each(["insert_cutaway", "convert_sequential_to_cutaway"] as const)(
    "repairs the explicitly incomplete %s gesture without losing a visual", kind => {
      const id = freshIds();
      const base = visual(id, 0);
      const row = narration(id, "One two three four five six.", "a", base);
      const child = visual(id, 1);
      const childSlotId = id(), returnSlotId = id();
      const parentSlotId = row.primaryVisualSequence!.slots[0]!.id;
      if (kind === "convert_sequential_to_cutaway") row.primaryVisualSequence!.slots.push({
        id: childSlotId, kind: "content", relation: { kind: "sequential" }, boundaryBefore: { kind: "spoken_word", anchor: wordAnchor(row, 1) },
        payload: child, playoutPolicy: "match_structural_interval", version: 1,
      });
      const document = documentOf(id, [row]);
      const snapshot = structuredClone(document);
      const command: VisualSequenceEditCommandV2 = kind === "insert_cutaway" ?
        { kind, blockId: row.id, parentSlotId, slotId: childSlotId, returnSlotId, boundary: wordAnchor(row, 1), payload: child } :
        { kind, blockId: row.id, slotId: childSlotId, returnSlotId };
      expect(validateScriptDocumentV2(document).valid).toBe(true);
      const intermediate = applyVisualSequenceEditV2(document, 1, command);
      expect(intermediate.ok).toBe(true);
      expect(document).toEqual(snapshot);
      const diagnostics = validateScriptDocumentV2(intermediate.document).diagnostics.filter(item => item.severity !== "warning");
      expect(diagnostics.map(item => [item.code, item.entityId])).toEqual([["RETURN_INPOINT_MISSING", returnSlotId]]);
      const intermediateSnapshot = structuredClone(intermediate.document);
      const repaired = applyVisualSequenceEditV2(intermediate.document, 2, {
        kind: "move_word_boundary", blockId: row.id, boundaryOwnerId: returnSlotId, tokenId: row.tokens[3]!.id,
      });
      expect(repaired.ok).toBe(true);
      expect(intermediate.document).toEqual(intermediateSnapshot);
      expect(validateScriptDocumentV2(repaired.document).valid).toBe(true);
      expect(inventory(allRows(repaired.document))).toEqual({
        tokens: inventory(allRows(document)).tokens,
        visuals: [base.payloadId, child.payloadId].sort(),
      });
      const stale = applyVisualSequenceEditV2(repaired.document, 1, command);
      expect(stale.ok).toBe(false);
      expect(stale.diagnostics.map(item => item.code)).toEqual(["SEQUENCE_VERSION_STALE"]);
      expect(stale.document).toBe(repaired.document);
    });

  it("shrinks only the same failure, preserving prerequisite operations", () => {
    const run = (steps: readonly string[]): ReplayResult => {
      if (!steps.includes("fail")) return { kind: "pass" };
      if (!steps.includes("create")) return { kind: "dependency" };
      if (!steps.includes("pin")) return { kind: "failure", key: "different", detail: "wrong target" };
      return { kind: "failure", key: "lost-token", detail: "missing" };
    };
    expect(shrink(["noise", "create", "pin", "noise2", "fail"], "lost-token", run)).toEqual(["create", "pin", "fail"]);
  });
});
