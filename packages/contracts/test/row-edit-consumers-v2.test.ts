import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  applyRowEditV2,
  deserializeAuthoringDocumentV2,
  serializeAuthoringDocumentV2,
  validateScriptDocumentV2,
} from "@vera/contracts/authoring-v2";
import { applyStashRowEditV2 } from "../src/authoring-v2-stash.js";
import type {
  CompilerDependenciesV2,
  NarrationBlockV2,
  NarrationTokenTimingMapV2,
  RowAudioSpanIntentV2,
  ScriptDocumentV2,
  SupportingItemV2,
} from "@vera/contracts/v2";
import { compileTimelineV2, resolveMediaRequirementsV2 } from "../src/compiler-core-v2.js";
import { exportPrompter } from "../src/prompter-export.js";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const fixturePath = `${repositoryRoot}tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json`;
const id = (value: number): string =>
  `00000000-0000-4000-8000-${value.toString(16).padStart(12, "0")}`;
const exportSettings = {
  includeSectionNavigation: true,
  includeBeatNumbers: true,
} as const;

interface CompilerInput {
  document: ScriptDocumentV2;
  dependencies: CompilerDependenciesV2;
}

function input(): CompilerInput {
  return JSON.parse(readFileSync(fixturePath, "utf8")) as CompilerInput;
}

function stashedRow(): NarrationBlockV2 {
  const rowId = id(9001);
  const tokenId = id(9002);
  const payloadId = id(9003);
  const text = "STASHED";
  return {
    type: "narration",
    id: rowId,
    orderKey: "z-stashed",
    text,
    tokens: [{ id: tokenId, value: text, startOffset: 0, endOffset: text.length }],
    primaryVisualSequence: {
      id: id(9004),
      version: 1,
      slots: [{
        id: id(9005),
        kind: "content",
        relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" },
        payload: {
          kind: "visual",
          payloadId,
          pictureKind: "clip",
          source: { kind: "media_reference", mediaReferenceId: id(9006) },
          sourceUsage: { sourceInFrame: 0 },
          audioPolicy: "mute",
          framingPolicy: "contain",
        },
        playoutPolicy: "match_structural_interval",
        version: 1,
      }],
    },
    overlayEvents: [],
    timingPolicy: "narration_spine",
    state: "active",
    notes: [],
    version: 1,
  };
}

function citation(row: NarrationBlockV2): SupportingItemV2 {
  const token = row.tokens[0]!;
  const anchor = {
    blockId: row.id,
    tokenId: token.id,
    affinity: "before" as const,
    quotedWord: token.value,
    anchorVersion: 1,
  };
  const attachment = { kind: "word" as const, anchor };
  return {
    id: id(9007),
    version: 1,
    orderKey: "stashed-citation",
    role: "citation",
    content: "Citation stored with the stashed row",
    placement: { kind: "point", anchor: attachment },
    displayAttachment: attachment,
  };
}

function payloadIds(row: NarrationBlockV2): string[] {
  return row.primaryVisualSequence?.slots.flatMap((slot) =>
    slot.kind === "content" && slot.payload.kind !== "on_camera"
      ? [slot.payload.payloadId]
      : [],
  ) ?? [];
}

function activeNarration(document: ScriptDocumentV2): NarrationBlockV2 {
  const row = document.activeDraft.blocks.find(
    (block): block is NarrationBlockV2 => block.type === "narration" && block.state === "active",
  );
  if (!row) throw new Error("Expected an active fixture narration row");
  return row;
}

function mediaNeeds(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2) {
  return resolveMediaRequirementsV2(document, {
    timing: dependencies.narrationTimingMaps,
    ...(dependencies.narrationBoundaryEvidence
      ? { boundaryEvidence: dependencies.narrationBoundaryEvidence }
      : {}),
    defaults: dependencies.authoringDefaults,
    sourceDescriptors: dependencies.occurrenceResolutions,
    frameRate: dependencies.timeline.frameRate,
  });
}

function digest(value: string): string {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function updateSpokenTiming(
  document: ScriptDocumentV2,
  row: NarrationBlockV2,
  dependencies: CompilerDependenciesV2,
): void {
  const spokenTokens = row.tokens.filter((token) => token.spoken !== false);
  const timing = dependencies.narrationTimingMaps[0]!;
  timing.blockId = row.id;
  timing.blockRevision = row.version;
  timing.textHash = digest(row.text);
  timing.timingHash = digest(`${row.text}:${spokenTokens.map((token) => token.id).join(",")}`);
  timing.audio!.timingHash = timing.timingHash;
  timing.tokens = spokenTokens.map((token, index) => ({
    tokenId: token.id,
    startOffset: token.startOffset,
    endOffset: token.endOffset,
    quotedText: token.value,
    startTime: { numerator: index, denominator: 1 },
    audibleEnd: { numerator: index + 1, denominator: 1 },
    endBasis: "evidenced_audible_end",
  })) as NarrationTokenTimingMapV2["tokens"];
  timing.audio!.durationSamples = spokenTokens.length * 48_000;
  dependencies.document.textHash = digest(
    document.activeDraft.blocks
      .filter((block): block is NarrationBlockV2 => block.type === "narration")
      .map((block) => block.text)
      .join("\n"),
  );
}

describe("row-edit consumers", () => {
  it("excludes grouped SAVED rows and their citations from every consumer; flattened placement is ordinary Draft material", () => {
    const { document, dependencies } = input();
    const original = structuredClone(document);
    const first = stashedRow();
    const second = structuredClone(first);
    second.id = id(9201);
    second.orderKey = "z-group-second";
    second.text = "SECOND GROUP ROW";
    second.tokens = [{ id: id(9202), value: second.text, startOffset: 0, endOffset: second.text.length }];
    second.primaryVisualSequence!.id = id(9203);
    const secondSlot = second.primaryVisualSequence!.slots[0]!;
    secondSlot.id = id(9204);
    if (secondSlot.kind !== "content" || secondSlot.payload.kind !== "visual") throw new Error("Expected visual row");
    secondSlot.payload.payloadId = id(9205);
    secondSlot.payload.source = { kind: "media_reference", mediaReferenceId: id(9206) };
    const source = citation(first);
    document.activeDraft.blocks.push(first, second);
    document.activeDraft.supportingItems.push(source);
    const groupId = id(9207);
    const saved = applyRowEditV2(document, 0, {
      kind: "stash_group_rows", rowIds: [first.id, second.id], bundleId: id(9208), groupId,
      sectionId: null, parentRowId: null, afterRowId: null,
    });
    expect(saved.ok, JSON.stringify(saved.diagnostics)).toBe(true);
    if (!saved.ok) return;
    expect(saved.document.stashGroups).toEqual([{ id: groupId, rowIds: [first.id, second.id] }]);
    expect(saved.document.stash?.[0]?.supportingItems).toEqual([source]);
    expect(saved.document.activeDraft.supportingItems).toEqual([]);
    const reloaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(saved.document));
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    const originalExport = exportPrompter(original, exportSettings);
    const savedExport = exportPrompter(reloaded.document, exportSettings);
    expect(savedExport).toEqual(originalExport);
    const originalCompile = compileTimelineV2(original, dependencies);
    const groupedCompile = compileTimelineV2(reloaded.document, dependencies);
    expect(groupedCompile).toEqual(originalCompile);
    expect(mediaNeeds(reloaded.document, dependencies)).toEqual(mediaNeeds(original, dependencies));

    const afterRowId = original.activeDraft.blocks.at(-1)!.id;
    const destination = { sectionId: null, afterRowId, beforeRowId: null };
    const flattened = applyRowEditV2(reloaded.document, reloaded.document.rowEditRevision ?? 0,
      { kind: "place_stash_group", groupId, destination });
    expect(flattened.ok, JSON.stringify(flattened.diagnostics)).toBe(true);
    if (!flattened.ok) return;
    expect(flattened.document.stashGroups).toBeUndefined();
    expect(flattened.document.activeDraft.blocks.slice(-2).map((block) => block.id)).toEqual([first.id, second.id]);
    expect(flattened.document.activeDraft.supportingItems).toEqual([source]);
    const ungrouped = applyRowEditV2(reloaded.document, reloaded.document.rowEditRevision ?? 0,
      { kind: "ungroup_stash_group", groupId });
    expect(ungrouped.ok, JSON.stringify(ungrouped.diagnostics)).toBe(true);
    if (!ungrouped.ok) return;
    const ordinary = applyRowEditV2(ungrouped.document, ungrouped.document.rowEditRevision ?? 0,
      { kind: "place_stash_rows", rowIds: [first.id, second.id], destination });
    expect(ordinary.ok, JSON.stringify(ordinary.diagnostics)).toBe(true);
    if (!ordinary.ok) return;
    expect(exportPrompter(flattened.document, exportSettings)).toEqual(exportPrompter(ordinary.document, exportSettings));
    expect(compileTimelineV2(flattened.document, dependencies)).toEqual(compileTimelineV2(ordinary.document, dependencies));
    expect(mediaNeeds(flattened.document, dependencies)).toEqual(mediaNeeds(ordinary.document, dependencies));
  });
  it.each(["", "[nested [literal]] 🌍", "orphan ] [\n'quoted'"])(
    "excludes a compact saved note but includes its independently spoken Draft copy: %j",
    (text) => {
      const { document, dependencies } = input();
      const baseline = exportPrompter(document, exportSettings);
      expect(baseline.ok).toBe(true);
      if (!baseline.ok) return;
      const row = stashedRow();
      row.text = text;
      row.tokens = text === "" ? [] : [{ id: id(9002), value: text, startOffset: 0, endOffset: text.length }];
      const created = applyRowEditV2(document, 0, {
        kind: "create_stash_note", bundleId: id(9080), row,
        sectionId: null, parentRowId: null, afterRowId: null,
      });
      expect(created.ok, JSON.stringify(created.diagnostics)).toBe(true);
      if (!created.ok) return;
      const saved = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(created.document));
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      const stored = saved.document.stash?.[0]?.rows[0];
      expect(stored).toMatchObject({ type: "narration", id: row.id, text, plainDirection: true });
      if (stored?.type !== "narration") return;
      expect(stored.tokens.every((token) => token.spoken === false)).toBe(true);
      const savedExport = exportPrompter(saved.document, exportSettings);
      expect(savedExport.ok).toBe(true);
      if (savedExport.ok) expect(savedExport.sidecarJson).toBe(baseline.sidecarJson);
      expect(compileTimelineV2(saved.document, dependencies).ok).toBe(true);
      expect(mediaNeeds(saved.document, dependencies).ok).toBe(true);

      const placed = applyRowEditV2(saved.document, saved.document.rowEditRevision ?? 0, {
        kind: "place_stash_rows", rowIds: [row.id],
        destination: { sectionId: null, afterRowId: activeNarration(document).id, beforeRowId: null },
      });
      expect(placed.ok, JSON.stringify(placed.diagnostics)).toBe(true);
      if (!placed.ok) return;
      dependencies.document.textHash = digest(
        placed.document.activeDraft.blocks.filter((block): block is NarrationBlockV2 => block.type === "narration")
          .map((block) => block.text).join("\n"),
      );
      const savedSource = placed.document.stash?.flatMap((bundle) => bundle.rows).find((block) => block.id === row.id);
      expect(savedSource).toMatchObject({ ...stored, stashChecklist: { completed: true, manualRevision: 0 } });
      const automaticCopyId = (savedSource as NarrationBlockV2 | undefined)?.stashChecklist?.automaticCopyId;
      expect(typeof automaticCopyId).toBe("string");
      expect(automaticCopyId?.length).toBeGreaterThan(0);
      const activeNote = placed.document.activeDraft.blocks.find((block): block is NarrationBlockV2 =>
        block.type === "narration" && block.stashOrigin?.sourceNoteRowId === row.id);
      expect(activeNote).toMatchObject({ type: "narration", text, stashOrigin: { kind: "note", returnEligible: true } });
      expect(activeNote?.id).not.toBe(row.id);
      expect(activeNote?.plainDirection).toBe(text === "" ? true : undefined);
      if (text === "") expect(activeNote?.tokens).toEqual([]);
      else expect(activeNote?.tokens.every((token) => token.spoken !== false)).toBe(true);
      const exported = exportPrompter(placed.document, exportSettings);
      expect(exported.ok).toBe(true);
      if (exported.ok) {
        if (text) {
          expect(exported.sidecarJson).not.toBe(baseline.sidecarJson);
          expect(exported.text).not.toBe(baseline.text);
        } else expect(exported.sidecarJson).toBe(baseline.sidecarJson);
      }
      const compiled = compileTimelineV2(placed.document, dependencies);
      expect(compiled.ok).toBe(false);
      if (!compiled.ok) expect(compiled.diagnostics.map((item) => item.code)).toContain("NARRATION_DURATION_UNKNOWN");
      const needs = mediaNeeds(placed.document, dependencies);
      expect(needs.ok).toBe(false);
      if (!needs.ok) expect(needs.diagnostics.map((item) => item.code)).toContain("STALE_TIMING_MAP");
    },
  );

  it("keeps stashed rows and their support out of prompter, timeline, and media needs", () => {
    const { document, dependencies } = input();
    const activeRow = activeNarration(document);
    const row = stashedRow();
    const supportingItem = citation(row);
    document.activeDraft.blocks.push(row);
    document.activeDraft.supportingItems.push(supportingItem);

    const edit = applyRowEditV2(document, 0, {
      kind: "stash_rows",
      rowIds: [row.id],
      bundleId: id(9008),
    });

    expect(edit.ok).toBe(true);
    expect(edit.document.activeDraft.blocks.map((block) => block.id)).toEqual(
      document.activeDraft.blocks.filter((block) => block.id !== row.id).map((block) => block.id),
    );
    expect(edit.document.stash?.[0]?.rows).toEqual([row]);
    expect(edit.document.stash?.[0]?.supportingItems).toEqual([supportingItem]);
    expect(edit.document.activeDraft.supportingItems).toEqual([]);
    expect(edit.document.stashSections).toBeUndefined();

    const sectioned = applyRowEditV2(edit.document, 1, {
      kind: "create_stash_section",
      sectionId: id(9011),
      title: "Research",
    });
    expect(sectioned.ok).toBe(true);
    const organized = applyRowEditV2(sectioned.document, 2, {
      kind: "move_stash_rows",
      rowIds: [row.id],
      sectionId: id(9011),
    });
    expect(organized.ok).toBe(true);

    const editedRow = structuredClone(row);
    editedRow.text = "EDITED STASHED";
    editedRow.tokens = [{
      ...editedRow.tokens[0]!,
      value: editedRow.text,
      startOffset: 0,
      endOffset: editedRow.text.length,
    }];
    const slot = editedRow.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a visual content slot");
    slot.payload.sourceUsage = { sourceInFrame: 24 };
    slot.payload.framingPolicy = "cover";
    const stashEdit = applyStashRowEditV2(organized.document, organized.document.rowEditRevision ?? 0, {
      bundleId: id(9008),
      rowId: row.id,
      row: editedRow,
    });
    expect(stashEdit.ok).toBe(true);
    if (!stashEdit.ok) return;
    expect(stashEdit.document.stash?.[0]?.rows).toEqual([editedRow]);
    expect(stashEdit.document.stash?.[0]?.supportingItems).toEqual([supportingItem]);

    const exported = exportPrompter(stashEdit.document, exportSettings);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.sidecar.beats.map((beat) => beat.expectedText)).toEqual([activeRow.text]);
    expect(exported.text).not.toContain(row.text);
    expect(exported.text).not.toContain(editedRow.text);
    expect(exported.text).not.toContain(supportingItem.content);
    expect(exported.text).not.toContain("Research");

    const compiled = compileTimelineV2(stashEdit.document, dependencies);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.manifest.timeline.durationFrames).toBe(96);
    expect(compiled.manifest.events.some((event) =>
      event.provenance.blockId === row.id ||
      (event.provenance.payloadId !== null && payloadIds(row).includes(event.provenance.payloadId)),
    )).toBe(false);

    const needs = mediaNeeds(stashEdit.document, dependencies);
    expect(needs.ok).toBe(true);
    if (!needs.ok) return;
    expect(needs.durationFrames).toBe(96);
    expect(needs.requirements.map((requirement) => requirement.payloadId)).toEqual(payloadIds(activeRow));
    expect(needs.requirements.some((requirement) => payloadIds(row).includes(requirement.payloadId))).toBe(false);
  });

  it("restores the fixture row through serialization and returns its original consumer outputs", () => {
    const { document, dependencies } = input();
    const originalExport = exportPrompter(document, exportSettings);
    const originalCompile = compileTimelineV2(document, dependencies);
    const originalNeeds = mediaNeeds(document, dependencies);
    expect(originalExport.ok).toBe(true);
    expect(originalCompile.ok).toBe(true);
    expect(originalNeeds.ok).toBe(true);
    if (!originalExport.ok || !originalCompile.ok || !originalNeeds.ok) return;

    const row = activeNarration(document);
    const bundleId = id(9010);
    const stashedRows = applyRowEditV2(document, 0, {
      kind: "stash_rows",
      rowIds: [row.id],
      bundleId,
    });
    expect(stashedRows.ok).toBe(true);
    if (!stashedRows.ok) return;
    const sectioned = applyRowEditV2(stashedRows.document, 1, {
      kind: "create_stash_section",
      sectionId: id(9012),
      title: "Saved clips",
    });
    expect(sectioned.ok).toBe(true);
    const stashed = applyRowEditV2(sectioned.document, 2, {
      kind: "move_stash_rows",
      rowIds: [row.id],
      sectionId: id(9012),
    });
    expect(stashed.ok).toBe(true);
    if (!stashed.ok) return;
    expect(stashed.document.activeDraft.blocks).toEqual([]);

    const loaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(stashed.document));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const restored = applyRowEditV2(loaded.document, loaded.document.rowEditRevision ?? 0, {
      kind: "restore_stash_rows",
      rowIds: [row.id],
      destination: { sectionId: null, afterRowId: null, beforeRowId: null },
    });
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.document.activeDraft.blocks).toEqual([row]);

    const restoredExport = exportPrompter(restored.document, exportSettings);
    const restoredCompile = compileTimelineV2(restored.document, dependencies);
    const restoredNeeds = mediaNeeds(restored.document, dependencies);
    expect(restoredExport.ok).toBe(true);
    expect(restoredCompile.ok).toBe(true);
    expect(restoredNeeds.ok).toBe(true);
    if (!restoredExport.ok || !restoredCompile.ok || !restoredNeeds.ok) return;

    expect(restoredExport.text).toBe(originalExport.text);
    expect(restoredExport.sidecarJson).toBe(originalExport.sidecarJson);
    expect(restoredCompile.manifest.events).toEqual(originalCompile.manifest.events);
    expect(restoredCompile.manifest.timeline.durationFrames).toBe(originalCompile.manifest.timeline.durationFrames);
    expect(restoredNeeds.requirements).toEqual(originalNeeds.requirements);
    expect(restoredNeeds.durationFrames).toBe(originalNeeds.durationFrames);
  });

  it("restores only the selected row to consumers while its saved neighbor remains excluded", () => {
    const { document, dependencies } = input();
    const active = activeNarration(document);
    active.text = "She [softly] waits";
    active.tokens = [
      { id: id(9401), value: "She", startOffset: 0, endOffset: 3 },
      { id: id(9402), value: "softly", startOffset: 5, endOffset: 11, spoken: false },
      { id: id(9403), value: "waits", startOffset: 13, endOffset: 18 },
    ];
    updateSpokenTiming(document, active, dependencies);
    const originalExport = exportPrompter(document, exportSettings);
    const originalCompile = compileTimelineV2(document, dependencies);
    const originalNeeds = mediaNeeds(document, dependencies);
    expect(originalExport.ok && originalCompile.ok && originalNeeds.ok).toBe(true);
    if (!originalExport.ok || !originalCompile.ok || !originalNeeds.ok) return;
    const parked = stashedRow();
    const parkedCitation = citation(parked);
    document.activeDraft.blocks.push(parked);
    document.activeDraft.supportingItems.push(parkedCitation);
    const saved = applyRowEditV2(document, 0, {
      kind: "stash_rows", rowIds: [active.id, parked.id], bundleId: id(9040),
    });
    expect(saved.ok).toBe(true);
    const loaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(saved.document));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const restored = applyRowEditV2(loaded.document, 1, {
      kind: "restore_stash_rows", rowIds: [active.id],
      destination: { sectionId: null, afterRowId: null, beforeRowId: null },
    });
    expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);
    if (!restored.ok) return;
    expect(restored.document.stash?.[0]?.rows).toEqual([parked]);
    expect(restored.document.stash?.[0]?.supportingItems).toEqual([parkedCitation]);
    const restoredRow = activeNarration(restored.document);
    expect(restoredRow.tokens[1]).toMatchObject({ value: "softly", spoken: false });
    const exported = exportPrompter(restored.document, exportSettings);
    const compiled = compileTimelineV2(restored.document, dependencies);
    const needs = mediaNeeds(restored.document, dependencies);
    expect(exported.ok && compiled.ok && needs.ok).toBe(true);
    if (!exported.ok || !compiled.ok || !needs.ok) return;
    expect(exported.sidecar.beats.map((beat) => beat.expectedText)).toEqual(["She waits"]);
    expect(exported.text).toContain("She [softly] waits");
    expect(dependencies.narrationTimingMaps[0]?.tokens.map((token) => token.tokenId)).toEqual([
      id(9401), id(9403),
    ]);
    expect(exported.text).toBe(originalExport.text);
    expect(exported.sidecarJson).toBe(originalExport.sidecarJson);
    expect(compiled.manifest.events).toEqual(originalCompile.manifest.events);
    expect(needs.requirements).toEqual(originalNeeds.requirements);
    expect(needs.requirements.some((item) => payloadIds(parked).includes(item.payloadId))).toBe(false);
  });

  it("makes restored edited text eligible again, requiring fresh narration timing rather than reusing stale audio", () => {
    const { document, dependencies } = input();
    const row = activeNarration(document);
    const bundleId = id(9011);
    const stashed = applyRowEditV2(document, 0, { kind: "stash_rows", rowIds: [row.id], bundleId });
    expect(stashed.ok).toBe(true);
    const editedRow = structuredClone(row);
    editedRow.text = "goodbye";
    editedRow.tokens[0] = { ...editedRow.tokens[0]!, value: "goodbye", endOffset: 7 };
    editedRow.version++;
    const edited = applyStashRowEditV2(stashed.document, 1, { bundleId, rowId: row.id, row: editedRow });
    expect(edited.ok).toBe(true);
    const loaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(edited.document));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const restored = applyRowEditV2(loaded.document, 2, { kind: "restore_stash", bundleId, destination: { sectionId: null, afterRowId: null, beforeRowId: null } });
    expect(restored.ok).toBe(true);
    expect(restored.document.activeDraft.blocks).toEqual([editedRow]);
    const exported = exportPrompter(restored.document, exportSettings);
    expect(exported.ok).toBe(true);
    if (exported.ok) expect(exported.text).toContain("goodbye");
    const compiled = compileTimelineV2(restored.document, dependencies);
    const needs = mediaNeeds(restored.document, dependencies);
    expect(compiled.ok).toBe(false);
    expect(needs.ok).toBe(false);
    if (!compiled.ok) expect(compiled.diagnostics.some((item) => item.code === "DOCUMENT_BINDING_MISMATCH"), JSON.stringify(compiled.diagnostics)).toBe(true);
    if (!needs.ok) expect(needs.diagnostics.some((item) => item.code === "STALE_TIMING_MAP"), JSON.stringify(needs.diagnostics)).toBe(true);
  });

  it("keeps a missing music file visible without inventing audio or changing media needs", () => {
    const { document, dependencies } = input();
    const baseline = compileTimelineV2(document, dependencies);
    const baselineNeeds = mediaNeeds(document, dependencies);
    expect(baseline.ok).toBe(true);
    expect(baselineNeeds.ok).toBe(true);
    const row = activeNarration(document);
    const span: RowAudioSpanIntentV2 = {
      id: id(9020),
      startRowId: row.id,
      endRowId: row.id,
      source: {
        mediaReferenceId: id(9021),
        artifactId: id(9022),
        artifactVersion: 1,
        contentHash: `sha256:${"b".repeat(64)}`,
      },
      settings: {},
    };
    document.rowAudioSpans = [span];

    const compiled = compileTimelineV2(document, dependencies);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok || !baseline.ok) return;
    expect(compiled.report.status).toBe("ready");
    expect(compiled.report.diagnostics.some((diagnostic) => diagnostic.code === "MUSIC_FILE_MISSING" && diagnostic.severity === "warning")).toBe(true);
    expect(compiled.manifest.events.filter((event) => event.kind === "music")).toEqual([]);
    expect(compiled.manifest.events.filter((event) => event.kind !== "script_marker")).toEqual(baseline.manifest.events);
    expect(compiled.manifest.events.filter((event) => event.kind === "script_marker")).toHaveLength(1);
    expect(compiled.manifest.sources).toEqual(baseline.manifest.sources);
    expect(document.rowAudioSpans).toEqual([span]);

    const needs = mediaNeeds(document, dependencies);
    expect(needs).toEqual(baselineNeeds);
  });

  it("uses only surviving words after a Stash word cut in prompter, compiler and media readiness", () => {
    const { document, dependencies } = input();
    const source = activeNarration(document);
    source.text = "Alpha beta gamma delta";
    source.tokens = [...source.text.matchAll(/\S+/gu)].map((match, index) => ({
      id: id(9900 + index), value: match[0], startOffset: match.index,
      endOffset: match.index + match[0].length,
    }));
    updateSpokenTiming(document, source, dependencies);
    const before = compileTimelineV2(document, dependencies);
    expect(before.ok, JSON.stringify(before.ok ? [] : before.diagnostics)).toBe(true);
    const parked = applyRowEditV2(document, document.rowEditRevision ?? 0, {
      kind: "stash_selected_words", rowId: source.id, stashRowId: id(9961), bundleId: id(9962),
      words: { startTokenId: source.tokens[1]!.id, endTokenId: source.tokens[2]!.id },
    });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    if (!parked.ok) return;
    const persisted = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(parked.document));
    expect(persisted.ok).toBe(true);
    if (!persisted.ok) return;
    expect(validateScriptDocumentV2(persisted.document).valid).toBe(true);
    const remaining = activeNarration(persisted.document);
    const saved = persisted.document.stash?.[0]?.rows[0] as NarrationBlockV2;
    expect(remaining.text).toBe("Alpha delta");
    expect(saved.text).toBe("beta gamma");
    const exported = exportPrompter(persisted.document, exportSettings);
    expect(exported.ok).toBe(true);
    if (exported.ok) {
      // Presenter/voiceover partitions can insert beat markers inside a row.
      expect(exported.text).toContain("Alpha");
      expect(exported.text).toContain("delta");
      expect(exported.text).not.toContain("beta gamma");
    }
    // Word editing changes the narration timing contract; consumers must not
    // silently reuse the pre-cut speech alignment.
    const stale = mediaNeeds(persisted.document, dependencies);
    expect(stale.ok).toBe(false);
    updateSpokenTiming(persisted.document, remaining, dependencies);
    const compiled = compileTimelineV2(persisted.document, dependencies);
    const needs = mediaNeeds(persisted.document, dependencies);
    expect(compiled.ok, JSON.stringify(compiled.ok ? [] : compiled.diagnostics)).toBe(true);
    expect(needs.ok, JSON.stringify(needs.ok ? [] : needs.diagnostics)).toBe(true);
    if (compiled.ok) expect(compiled.manifest.events.some((event) => event.provenance.blockId === saved.id)).toBe(false);
  });

  it("treats inserted Stash brackets as literal speech in persisted prompter and timeline consumers", () => {
    const { document, dependencies } = input();
    const target = activeNarration(document);
    target.text = "Alpha beta";
    target.tokens = [
      { id: id(9970), value: "Alpha", startOffset: 0, endOffset: 5 },
      { id: id(9971), value: "beta", startOffset: 6, endOffset: 10 },
    ];
    updateSpokenTiming(document, target, dependencies);
    const note = structuredClone(target);
    note.id = id(9972);
    note.orderKey = "note-literal";
    note.text = "[literal] words";
    note.plainDirection = true;
    note.tokens = [
      { id: id(9973), value: "[literal]", startOffset: 0, endOffset: 9, spoken: false },
      { id: id(9974), value: "words", startOffset: 10, endOffset: 15, spoken: false },
    ];
    note.primaryVisualSequence = { id: id(9975), version: 1, slots: [{
      id: id(9976), kind: "content", relation: { kind: "base" }, version: 1,
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval",
    }] };
    document.stash = [{ id: id(9977), rows: [note], supportingItems: [] }];
    document.stashOutline = [{ rowId: note.id, kind: "note", parentRowId: null, sectionId: null }];
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const inserted = applyRowEditV2(document, document.rowEditRevision ?? 0, {
      kind: "insert_stash_note_words", noteRowId: note.id, rowId: target.id,
      beforeTokenId: target.tokens[1]!.id,
    });
    expect(inserted.ok, JSON.stringify(inserted.diagnostics)).toBe(true);
    if (!inserted.ok) return;
    const loaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(inserted.document));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const spoken = activeNarration(loaded.document);
    expect(spoken.text).toBe("Alpha [literal] words beta");
    expect(spoken.tokens.slice(1, 3).map((token) => [token.value, token.spoken]))
      .toEqual([["[literal]", true], ["words", true]]);
    const exported = exportPrompter(loaded.document, exportSettings);
    expect(exported.ok).toBe(true);
    if (exported.ok) {
      expect(exported.text).toContain("[literal]");
      expect(exported.text).toContain("words");
    }
    const savedNote = loaded.document.stash![0]!.rows[0] as NarrationBlockV2;
    expect(savedNote.text).toBe(note.text);
    expect(savedNote.stashChecklist).toEqual({ completed: true, manualRevision: 0 });
    expect(mediaNeeds(loaded.document, dependencies).ok).toBe(false);
    updateSpokenTiming(loaded.document, spoken, dependencies);
    const compiled = compileTimelineV2(loaded.document, dependencies);
    const needs = mediaNeeds(loaded.document, dependencies);
    expect(compiled.ok, JSON.stringify(compiled.ok ? [] : compiled.diagnostics)).toBe(true);
    expect(needs.ok, JSON.stringify(needs.ok ? [] : needs.diagnostics)).toBe(true);
    if (compiled.ok) expect(compiled.manifest.events.some((event) => event.provenance.blockId === note.id)).toBe(false);
  });
});

import { projectPrimarySequenceV2 } from "../src/authoring-v2-projection.js";
import { researchStashFixture } from "./issue-367-fixture.js";

describe("Stash Research footage consumer honesty (issue 367 phase 3)", () => {
  it("keeps unresolved saved footage out of builds, then blocks readiness when its note is placed", () => {
    const { document, dependencies } = input();
    const original = compileTimelineV2(document, dependencies);
    expect(original.ok).toBe(true);
    const { doc: research, note, clip } = researchStashFixture(false);
    document.stash = research.stash!;
    document.stashOutline = research.stashOutline!;
    const untouched = compileTimelineV2(document, dependencies);
    expect(untouched.ok).toBe(true);
    expect(mediaNeeds(document, dependencies).ok).toBe(true);
    const placed = applyRowEditV2(document, 0, {
      kind: "place_stash_rows", rowIds: [note.id],
      destination: { sectionId: null, afterRowId: activeNarration(document).id, beforeRowId: null }, includeDescendants: false,
    });
    expect(placed.ok, JSON.stringify(placed.diagnostics)).toBe(true);
    expect(placed.document.activeDraft.blocks.some((block) => block.id === clip.id)).toBe(false);
    const view = projectPrimarySequenceV2(placed.document);
    const copied = placed.document.activeDraft.blocks.find((block) =>
      block.type === "narration" && block.stashOrigin?.sourceNoteRowId === note.id);
    expect(copied?.id).not.toBe(note.id);
    const row = view.rows.find((item) => item.blockId === copied?.id);
    expect(row?.renderable).toBe(false);
    expect(row?.diagnostics.some((item) => item.code === "RESEARCH_MEDIA_UNRESOLVED")).toBe(true);
    const build = compileTimelineV2(placed.document, dependencies);
    expect(build.ok).toBe(false);
    if (!build.ok) expect(build.diagnostics.map((d) => d.code)).toContain("RESEARCH_MEDIA_UNRESOLVED");
    const readiness = mediaNeeds(placed.document, dependencies);
    expect(readiness.ok).toBe(false);
    if (!readiness.ok) expect(readiness.diagnostics.map((d) => d.code)).toContain("RESEARCH_MEDIA_UNRESOLVED");
  });

  it("refuses a stale or substituted active clip mirror even after an explicit authored visual edit", () => {
    const { doc, note } = researchStashFixture();
    const placed = applyRowEditV2(doc, 0, {
      kind: "place_stash_rows", rowIds: [note.id],
      destination: { sectionId: null, afterRowId: null, beforeRowId: null }, includeDescendants: false,
    });
    expect(placed.ok, JSON.stringify(placed.diagnostics)).toBe(true);
    const active = structuredClone(placed.document.activeDraft.blocks[0]) as NarrationBlockV2;
    const slot = active.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual" || slot.payload.source.kind !== "media_reference") {
      throw new Error("Expected a mirrored saved Research clip");
    }
    slot.payload.source.mediaReferenceId = id(920001);
    active.version++;
    const substituted = applyRowEditV2(placed.document, 1, { kind: "edit_row", rowId: active.id, row: active });
    expect(substituted.ok).toBe(false);
    expect(substituted.document).toEqual(placed.document);
    expect(substituted.diagnostics.map((d) => d.code)).toContain("RESEARCH_CLIP_INVALID");
    slot.payload.source.mediaReferenceId = active.attachedFootage!.clip.frameBinding!.mediaReferenceId;
    slot.payload.framingPolicy = "cover";
    const edited = applyRowEditV2(placed.document, 1, { kind: "edit_row", rowId: active.id, row: active });
    expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);
    const view = projectPrimarySequenceV2(edited.document);
    expect(view.rows[0]?.renderable).toBe(false);
    expect(view.rows[0]?.diagnostics.map((d) => d.code)).toContain("ATTACHED_FOOTAGE_VISUAL_STALE");
    const deps = input().dependencies;
    const build = compileTimelineV2(edited.document, deps);
    expect(build.ok).toBe(false);
    if (!build.ok) expect(build.diagnostics.map((d) => d.code)).toContain("ATTACHED_FOOTAGE_VISUAL_STALE");
    const ready = mediaNeeds(edited.document, deps);
    expect(ready.ok).toBe(false);
    if (!ready.ok) expect(ready.diagnostics.map((d) => d.code)).toContain("ATTACHED_FOOTAGE_VISUAL_STALE");
  });
});
