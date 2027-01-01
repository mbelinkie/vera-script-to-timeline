import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  applyCommentOperationV2,
  applyStageDirectionEditV2,
  createCommentStateV2,
  deserializeAuthoringDocumentV2,
  commentQuoteV2,
  inspectStageDirectionsV2,
  maskStageDirectionsV2,
  projectPrimarySequenceV2,
  serializeAuthoringDocumentV2,
  spokenNarrationViewV2,
  undoStageDirectionEditV2,
  validateScriptDocumentV2,
} from "../src/authoring-v2.js";
import { applyVisualSequenceEditV2 } from "../src/authoring-v2-edits.js";
import { isWordAnchorCurrentV2, wordAnchorForTokenV2 } from "../src/authoring-v2-validation.js";
import { compileTimelineV2, resolveMediaRequirementsV2 } from "../src/compiler-core-v2.js";
import { exportPrompter } from "../src/prompter-export.js";
import type { CompilerDependenciesV2, NarrationBlockV2, NarrationTokenTimingMapV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const digest = (text: string) => `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const compilerFixture = new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url);

function compilerDependencies(document: ScriptDocumentV2, row: NarrationBlockV2): CompilerDependenciesV2 {
  const parsed = JSON.parse(readFileSync(compilerFixture, "utf8")) as { dependencies: CompilerDependenciesV2 };
  const dependencies = structuredClone(parsed.dependencies);
  const text = document.activeDraft.blocks.filter((block) => block.type === "narration").map((block) => block.text).join("\n");
  dependencies.document.textHash = digest(text);
  dependencies.narrationBoundaryEvidence = [];
  dependencies.occurrenceResolutions = [];
  dependencies.preparedMedia = [];
  const timing = dependencies.narrationTimingMaps[0]!;
  timing.blockId = row.id;
  timing.blockRevision = row.version;
  timing.textHash = digest(row.text);
  timing.timingHash = digest(`${row.text}:${row.tokens.filter((token) => token.spoken !== false).map((token) => token.id).join(",")}`);
  timing.audio!.timingHash = timing.timingHash;
  const spoken = row.tokens.filter((token) => token.spoken !== false);
  timing.tokens = spoken.map((token, index) => ({
    tokenId: token.id,
    startOffset: token.startOffset,
    endOffset: token.endOffset,
    quotedText: token.value,
    startTime: { numerator: index, denominator: 1 },
    audibleEnd: { numerator: index + 1, denominator: 1 },
    endBasis: "evidenced_audible_end",
  })) as NarrationTokenTimingMapV2["tokens"];
  timing.audio!.durationSamples = spoken.length * 48_000;
  return dependencies;
}

function mediaNeeds(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2) {
  return resolveMediaRequirementsV2(document, {
    timing: dependencies.narrationTimingMaps,
    defaults: dependencies.authoringDefaults,
    sourceDescriptors: [],
    frameRate: dependencies.timeline.frameRate,
  });
}

function documentWithText(text: string, words: string[]): { document: ScriptDocumentV2; row: NarrationBlockV2 } {
  const parsed = JSON.parse(readFileSync(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
  const document = parsed.document;
  const row = document.activeDraft.blocks.find((block): block is NarrationBlockV2 => block.type === "narration")!;
  row.text = text;
  let cursor = 0;
  const tokens = words.map((value, index) => {
    const startOffset = text.indexOf(value, cursor);
    if (startOffset < 0) throw new Error(`Missing token ${value} in fixture text.`);
    const endOffset = startOffset + value.length;
    cursor = endOffset;
    return { id: id(101 + index), value, startOffset, endOffset };
  });
  row.tokens = [tokens[0]!, ...tokens.slice(1)];
  row.version = 1;
  row.state = "active";
  row.primaryVisualSequence = {
    id: id(900), version: 1, slots: [{
      id: id(901), kind: "content", version: 1, relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval",
    }],
  };
  row.overlayEvents = [];
  row.annotations = [];
  row.performanceBeats = [];
  row.notes = [];
  document.activeDraft.blocks = [row];
  document.activeDraft.supportingItems = [];
  document.stash = [];
  document.rowReferences = [];
  document.rowTransitions = [];
  const validation = validateScriptDocumentV2(document);
  if (!validation.valid) throw new Error(JSON.stringify(validation.diagnostics));
  return { document, row };
}

function requireSuccess<T extends { ok: boolean }>(result: T): asserts result is T & { ok: true } {
  if (!result.ok) throw new Error(JSON.stringify("diagnostics" in result ? result.diagnostics : result));
}

describe("paragraph layout in frozen narration rows", () => {
  it("compiles fresh LF-frozen timing exactly like equal-width spoken spaces, without trusting stale evidence", () => {
    const baseline = documentWithText("😀 hello world ", ["😀", "hello", "world"]);
    const paragraph = documentWithText("😀 hello\nworld\n", ["😀", "hello", "world"]);
    expect(paragraph.row.text.replace(/[\r\n]/gu, " ")).toBe(baseline.row.text);
    expect(paragraph.row.tokens).toEqual(baseline.row.tokens);

    const singleDeps = compilerDependencies(baseline.document, baseline.row);
    const lfDeps = compilerDependencies(paragraph.document, paragraph.row);
    const singleMap = singleDeps.narrationTimingMaps[0]!;
    const lfMap = lfDeps.narrationTimingMaps[0]!;
    expect(lfMap.textHash).toBe(digest(paragraph.row.text));
    expect(lfMap.textHash).not.toBe(singleMap.textHash);
    expect(lfMap.timingHash).not.toBe(singleMap.timingHash);
    expect(lfMap.tokens).toEqual(singleMap.tokens);
    expect(lfMap.audio!.durationSamples).toBe(singleMap.audio!.durationSamples);

    const singleNeeds = mediaNeeds(baseline.document, singleDeps);
    const lfNeeds = mediaNeeds(paragraph.document, lfDeps);
    requireSuccess(singleNeeds);
    requireSuccess(lfNeeds);
    expect(lfNeeds.durationFrames).toBe(singleNeeds.durationFrames);
    expect(lfNeeds.durationFrames).toBe(72);

    const singleBuild = compileTimelineV2(baseline.document, singleDeps);
    const lfBuild = compileTimelineV2(paragraph.document, lfDeps);
    requireSuccess(singleBuild);
    requireSuccess(lfBuild);
    expect(lfBuild.manifest.timeline.durationFrames).toBe(singleBuild.manifest.timeline.durationFrames);
    expect(lfBuild.manifest.timeline.durationFrames).toBe(72);
    const eventGeometry = (events: typeof lfBuild.manifest.events) => events.map((event) => ({
      kind: event.kind, trackId: event.trackId, recordRange: event.recordRange,
    }));
    expect(eventGeometry(lfBuild.manifest.events)).toEqual(eventGeometry(singleBuild.manifest.events));
    expect(lfBuild.manifest.events.length).toBeGreaterThan(0);
    // Timeline events are byte-identical apart from intentional timing provenance.
    const withoutTimingHash = (events: typeof lfBuild.manifest.events) => events.map((event) => ({
      ...event, provenance: { ...event.provenance, timingMapHash: null },
    }));
    expect(withoutTimingHash(lfBuild.manifest.events)).toEqual(withoutTimingHash(singleBuild.manifest.events));

    // Even with the document-level digest forged current, old row evidence is invalid.
    const staleText = structuredClone(singleDeps);
    staleText.document.textHash = digest(paragraph.row.text);
    const staleTextNeeds = mediaNeeds(paragraph.document, staleText);
    expect(staleTextNeeds.ok).toBe(false);
    if (!staleTextNeeds.ok) {
      expect(staleTextNeeds.diagnostics.map((item) => item.code)).toContain("TEXT_HASH_MISMATCH");
    }

    const staleRevision = structuredClone(lfDeps);
    staleRevision.narrationTimingMaps[0]!.blockRevision += 1;
    const staleRevisionNeeds = mediaNeeds(paragraph.document, staleRevision);
    expect(staleRevisionNeeds.ok).toBe(false);
    if (!staleRevisionNeeds.ok) {
      expect(staleRevisionNeeds.diagnostics.map((item) => item.code)).toContain("STALE_TIMING_MAP");
    }

    // An offset into the LF or a substituted token identity cannot reuse the fresh map.
    for (const mutate of [
      (map: NarrationTokenTimingMapV2) => { map.tokens[2]!.startOffset -= 1; },
      (map: NarrationTokenTimingMapV2) => { map.tokens[2]!.tokenId = id(999); },
    ]) {
      const staleToken = structuredClone(lfDeps);
      mutate(staleToken.narrationTimingMaps[0]!);
      const refused = mediaNeeds(paragraph.document, staleToken);
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.diagnostics.map((item) => item.code)).toContain("STALE_TIMING_MAP");
    }

    const staleTiming = structuredClone(lfDeps);
    staleTiming.narrationTimingMaps[0]!.audio!.timingHash = digest("different timing evidence");
    const refusedTiming = mediaNeeds(paragraph.document, staleTiming);
    expect(refusedTiming.ok).toBe(false);
    if (!refusedTiming.ok) {
      expect(refusedTiming.diagnostics.map((item) => item.code)).toContain("TIMING_HASH_MISMATCH");
    }
  });

  it.each([
    { text: "hello\nworld\n", words: ["hello", "world"], offsets: [[0, 5], [6, 11]] },
    { text: "😀 hello\nworld\n", words: ["😀", "hello", "world"], offsets: [[0, 2], [3, 8], [9, 14]] },
  ])("saves $text with terminal LF and UTF-16 anchors intact", ({ text, words, offsets }) => {
    const { document, row } = documentWithText(text, words);
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    expect(row.tokens.map(({ startOffset, endOffset }) => [startOffset, endOffset])).toEqual(offsets);
    const anchors = row.tokens.map((token) => wordAnchorForTokenV2(row, token.id, row.version));
    expect(anchors.every((anchor) => anchor !== null && isWordAnchorCurrentV2(anchor, row))).toBe(true);

    const serialized = serializeAuthoringDocumentV2(document);
    expect(serialized).toContain(JSON.stringify(text));
    const restored = deserializeAuthoringDocumentV2(serialized);
    requireSuccess(restored);
    const loaded = restored.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(loaded.text).toBe(text);
    expect(loaded.tokens).toEqual(row.tokens);
    expect(anchors.every((anchor) => anchor !== null && isWordAnchorCurrentV2(anchor, loaded))).toBe(true);
    expect(serializeAuthoringDocumentV2(restored.document)).toBe(serialized);

    const exported = exportPrompter(restored.document, { includeSectionNavigation: false, includeBeatNumbers: false });
    requireSuccess(exported);
    expect(exported.text).toBe(`[OC] ${text}\n`);
    expect(exported.sidecar.textSha256).toBe(digest(exported.text));
    expect(exportPrompter(restored.document, { includeSectionNavigation: false, includeBeatNumbers: false })).toEqual(exported);
  });

  it("distinguishes a terminal paragraph break from the separator between adjacent rows", () => {
    const { document, row } = documentWithText("first\nline\n", ["first", "line"]);
    const { row: secondSource } = documentWithText("second line", ["second", "line"]);
    const second = structuredClone(secondSource);
    second.id = id(950);
    second.orderKey = "b0";
    second.tokens = second.tokens.map((token, index) => ({ ...token, id: id(951 + index) }));
    second.primaryVisualSequence = {
      id: id(960), version: 1, slots: [{
        id: id(961), kind: "content", version: 1, relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" },
        payload: { kind: "on_camera", presenterChoiceId: null },
        playoutPolicy: "match_structural_interval",
      }],
    };
    document.activeDraft.blocks.push(second);
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const exported = exportPrompter(document, { includeSectionNavigation: false, includeBeatNumbers: false });
    requireSuccess(exported);
    expect(exported.text).toBe("[OC] first\nline\n\n\nsecond line\n");

    row.text = "first\nline";
    const withoutTerminal = exportPrompter(document, { includeSectionNavigation: false, includeBeatNumbers: false });
    requireSuccess(withoutTerminal);
    expect(withoutTerminal.text).toBe("[OC] first\nline\n\nsecond line\n");
  });

  it("keeps a visible annotation cue anchored to a word after a paragraph break", () => {
    const { document, row } = documentWithText("hello\nworld\n", ["hello", "world"]);
    const world = row.tokens[1]!;
    row.annotations = [{
      id: id(970), kind: "performance_note", version: 1, value: "Emphasize",
      includeInPrompter: true,
      range: { blockId: row.id, startTokenId: world.id, endTokenId: world.id,
        startAffinity: "before", endAffinity: "after", quotedText: world.value, anchorVersion: row.version },
    }];
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const exported = exportPrompter(document, { includeSectionNavigation: false, includeBeatNumbers: false });
    requireSuccess(exported);
    expect(exported.text).toBe("[OC] hello\n[PERFORMANCE: Emphasize]\nworld\n\n");
    expect(exported.sidecar.textSha256).toBe(digest(exported.text));
    expect(exported.sidecar.beats.flatMap((beat) => beat.annotations).some((entry) => entry.id === id(970))).toBe(true);
  });
});

describe("paired stage-direction operations", () => {
  it("treats whole-row plain direction brackets as literal, even when nested or unmatched", () => {
    const raw = " [outer [inner]] unmatched] 😀\n'yes' ";
    const { document, row } = documentWithText(raw, ["[outer", "[inner]]", "unmatched]", "😀", "'yes'"]);
    row.plainDirection = true;
    row.tokens.forEach((token) => { token.spoken = false; });
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    expect(inspectStageDirectionsV2(row)).toEqual({ runs: [], issues: [] });
    expect(spokenNarrationViewV2(row)).toEqual({ text: "", tokens: [] });
    expect(maskStageDirectionsV2(row)).toBe(" ".repeat(raw.length));
    expect(commentQuoteV2(row, 0, raw.length)).toBe(raw);

    const partial = applyStageDirectionEditV2(document, row.version, {
      kind: "make_spoken", blockId: row.id, startOffset: row.tokens[1]!.startOffset, endOffset: row.tokens.at(-1)!.endOffset,
    });
    expect(partial.diagnostics[0]?.code).toBe("STAGE_DIRECTION_SELECTION_INVALID");
    expect(partial.document).toBe(document);
    const malformed = applyStageDirectionEditV2(document, row.version, {
      kind: "make_spoken", blockId: row.id, startOffset: 0, endOffset: raw.length, accidental: true,
    } as unknown as Parameters<typeof applyStageDirectionEditV2>[2]);
    expect(malformed.diagnostics[0]?.code).toBe("STAGE_DIRECTION_COMMAND_INVALID");
    expect(malformed.document).toBe(document);
    const deleteLiteral = applyStageDirectionEditV2(document, row.version, {
      kind: "delete_direction_delimiter", blockId: row.id, offset: 1,
    });
    expect(deleteLiteral.diagnostics[0]?.code).toBe("STAGE_DIRECTION_PAIR_NOT_FOUND");
    expect(deleteLiteral.document).toBe(document);

    const spoken = applyStageDirectionEditV2(document, row.version, {
      kind: "make_spoken", blockId: row.id, startOffset: 0, endOffset: raw.length,
    });
    requireSuccess(spoken);
    const next = spoken.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(next.text).toBe(raw);
    expect(next.plainDirection).toBeUndefined();
    expect(next.tokens.map((token) => token.id)).toEqual(row.tokens.map((token) => token.id));
    expect(next.tokens.every((token) => token.spoken === undefined)).toBe(true);
    expect(spokenNarrationViewV2(next).text).toBe(raw);
    const stale = undoStageDirectionEditV2(spoken.document, { ...spoken.undo!, expectedBlockVersion: next.version - 1 });
    expect(stale.diagnostics[0]?.code).toBe("STAGE_DIRECTION_VERSION_STALE");
    expect(stale.document).toBe(spoken.document);
    const undone = undoStageDirectionEditV2(spoken.document, spoken.undo!);
    requireSuccess(undone);
    expect({ ...(undone.document.activeDraft.blocks[0] as NarrationBlockV2), version: row.version }).toEqual(row);
  });

  it("keeps quotes, parentheses, and literal brackets spoken until explicitly classified", () => {
    const { row } = documentWithText('She said "go" (slowly) [literally] today.', ["She", "said", '"go"', "(slowly)", "[literally]", "today."]);
    expect(row.tokens.every((token) => token.spoken === undefined)).toBe(true);
    expect(inspectStageDirectionsV2(row)).toEqual({ runs: [], issues: [] });
    expect(spokenNarrationViewV2(row).text).toBe(row.text);
    expect(spokenNarrationViewV2(row).tokens.map((token) => token.value)).toEqual(row.tokens.map((token) => token.value));
  });

  it("wraps only selected words, keeps stable references, exports spoken text, and snapshot-undoes", () => {
    const { document } = documentWithText("hello blue world", ["hello", "blue", "world"]);
    const row = document.activeDraft.blocks[0] as NarrationBlockV2;
    const blueId = row.tokens[1]!.id;
    const worldId = row.tokens[2]!.id;
    const annotationId = id(800);
    row.annotations = [{
      id: annotationId,
      kind: "performance_note",
      range: { blockId: row.id, startTokenId: worldId, endTokenId: worldId, startAffinity: "before", endAffinity: "after", quotedText: "world", anchorVersion: 1 },
      value: "Emphasize",
      includeInPrompter: true,
      version: 1,
    }];
    const annotationValidation = validateScriptDocumentV2(document);
    expect(annotationValidation.valid, JSON.stringify(annotationValidation.diagnostics)).toBe(true);

    let comments = createCommentStateV2(document);
    const created = applyCommentOperationV2(comments, 0, {
      id: "comment-create", actorId: "actor", kind: "create", threadId: "thread", messageId: "message",
      body: "Keep this wording", mentionActorIds: [],
      anchor: { kind: "text", blockId: row.id, startTokenId: blueId, endTokenId: blueId },
    });
    if (!created.ok) throw new Error(created.error);
    comments = created.state;

    const edit = applyStageDirectionEditV2(comments.document, row.version, {
      kind: "make_stage_direction", blockId: row.id, startOffset: 6, endOffset: 10,
    });
    requireSuccess(edit);
    const editedRow = edit.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(editedRow.text).toBe("hello [blue] world");
    expect(editedRow.tokens.map((token) => token.id)).toEqual(row.tokens.map((token) => token.id));
    expect(editedRow.tokens.map((token) => token.spoken)).toEqual([undefined, false, undefined]);
    expect(spokenNarrationViewV2(editedRow)).toMatchObject({ text: "hello world", tokens: [{ value: "hello" }, { value: "world", startOffset: 6 }] });

    const saved = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(edit.document));
    expect(saved.ok).toBe(true);
    if (!saved.ok) throw new Error("Stage-direction classification did not survive save/reload.");
    expect(saved.document.activeDraft.blocks[0]).toEqual(editedRow);
    const exported = exportPrompter(saved.document, { includeSectionNavigation: true, includeBeatNumbers: false });
    if (!exported.ok) throw new Error(JSON.stringify(exported.diagnostics));
    expect(exported.text).toContain("hello");
    expect(exported.text).toContain("[blue]");
    expect(exported.sidecar.beats.map((beat) => beat.expectedText)).toEqual(["hello world"]);
    expect(exported.sidecar.beats.flatMap((beat) => beat.annotations).some((annotation) => annotation.id === annotationId && annotation.visibleInPrompter)).toBe(true);

    const commentUpdate = applyCommentOperationV2(comments, 1, {
      id: "comment-update-stage", actorId: "actor", kind: "replace_document", document: edit.document,
    });
    if (!commentUpdate.ok) throw new Error(commentUpdate.error);
    comments = commentUpdate.state;
    expect(comments.threads[0]!.attachment).toMatchObject({ status: "attached", quotedText: "blue", tokens: [{ id: blueId, value: "blue" }] });

    const undone = undoStageDirectionEditV2(edit.document, edit.undo!);
    requireSuccess(undone);
    const restoredRow = undone.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(restoredRow.text).toBe("hello blue world");
    expect(restoredRow.tokens.map((token) => token.spoken)).toEqual([undefined, undefined, undefined]);
    expect(restoredRow.tokens.map((token) => token.id)).toEqual(row.tokens.map((token) => token.id));
    expect(restoredRow.annotations).toEqual(row.annotations);
    const restoredComments = applyCommentOperationV2(comments, 2, {
      id: "comment-update-undo", actorId: "actor", kind: "replace_document", document: undone.document,
    });
    if (!restoredComments.ok) throw new Error(restoredComments.error);
    expect(restoredComments.state.threads[0]!.attachment).toMatchObject({ status: "attached", quotedText: "blue" });
  });

  it("keeps a full-span comment attached through pasted-pair classification and Undo", () => {
    const { document, row } = documentWithText("wait [pause] here", ["wait", "pause", "here"]);
    let comments = createCommentStateV2(document);
    const created = applyCommentOperationV2(comments, 0, {
      id: "comment-create-pair", actorId: "actor", kind: "create", threadId: "thread-pair", messageId: "message-pair",
      body: "Keep the exact line", mentionActorIds: [],
      anchor: { kind: "text", blockId: row.id, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[2]!.id },
    });
    if (!created.ok) throw new Error(created.error);
    comments = created.state;

    const edit = applyStageDirectionEditV2(comments.document, row.version, {
      kind: "make_stage_direction", blockId: row.id, startOffset: 5, endOffset: 12,
    });
    requireSuccess(edit);
    const updated = applyCommentOperationV2(comments, 1, {
      id: "comment-update-pair", actorId: "actor", kind: "replace_document", document: edit.document,
    });
    if (!updated.ok) throw new Error(updated.error);
    comments = updated.state;
    expect(comments.threads[0]!.attachment).toMatchObject({ status: "attached", quotedText: "wait pause here" });

    const undone = undoStageDirectionEditV2(edit.document, edit.undo!);
    requireSuccess(undone);
    const restored = applyCommentOperationV2(comments, 2, {
      id: "comment-update-pair-undo", actorId: "actor", kind: "replace_document", document: undone.document,
    });
    if (!restored.ok) throw new Error(restored.error);
    expect(restored.state.threads[0]!.attachment).toMatchObject({ status: "attached", quotedText: "wait [pause] here" });
  });

  it("deletes either marker of a recognized pair together and restores the marked state on Undo", () => {
    for (const offset of [6, 11]) {
      const { document, row } = documentWithText("hello [blue] world", ["hello", "blue", "world"]);
      row.tokens[1]!.spoken = false;
      expect(validateScriptDocumentV2(document).valid).toBe(true);
      const deleted = applyStageDirectionEditV2(document, row.version, { kind: "delete_direction_delimiter", blockId: row.id, offset });
      requireSuccess(deleted);
      const deletedRow = deleted.document.activeDraft.blocks[0] as NarrationBlockV2;
      expect(deletedRow.text).toBe("hello blue world");
      expect(deletedRow.tokens[1]!.spoken).toBeUndefined();
      const undone = undoStageDirectionEditV2(deleted.document, deleted.undo!);
      requireSuccess(undone);
      const restoredRow = undone.document.activeDraft.blocks[0] as NarrationBlockV2;
      expect(restoredRow.text).toBe("hello [blue] world");
      expect(restoredRow.tokens.map((token) => token.spoken)).toEqual([undefined, false, undefined]);
    }
  });

  it("supports a direction-only row, keeps it out of narration, and makes it spoken again", () => {
    const { document, row } = documentWithText("quietly now", ["quietly", "now"]);
    const edit = applyStageDirectionEditV2(document, row.version, {
      kind: "make_stage_direction", blockId: row.id, startOffset: 0, endOffset: row.text.length,
    });
    requireSuccess(edit);
    const directionRow = edit.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(directionRow.text).toBe("[quietly now]");
    expect(directionRow.tokens.every((token) => token.spoken === false)).toBe(true);
    expect(projectPrimarySequenceV2(edit.document).rows[0]!.tokens).toEqual([]);
    const exported = exportPrompter(edit.document, { includeSectionNavigation: true, includeBeatNumbers: false });
    if (!exported.ok) throw new Error(JSON.stringify(exported.diagnostics));
    expect(exported.text).toBe("[quietly now]\n");
    expect(exported.sidecar.beats).toEqual([]);

    const madeSpoken = applyStageDirectionEditV2(edit.document, directionRow.version, {
      kind: "make_spoken", blockId: row.id,
      startOffset: directionRow.tokens[0]!.startOffset,
      endOffset: directionRow.tokens.at(-1)!.endOffset,
    });
    requireSuccess(madeSpoken);
    const spokenRow = madeSpoken.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(spokenRow.text).toBe("quietly now");
    expect(spokenRow.tokens.map((token) => token.spoken)).toEqual([undefined, undefined]);
  });

  it("moves visual boundaries on spoken-token order across directions", () => {
    const { document, row } = documentWithText("hello blue world", ["hello", "blue", "world"]);
    const edit = applyStageDirectionEditV2(document, row.version, {
      kind: "make_stage_direction", blockId: row.id, startOffset: 6, endOffset: 10,
    });
    requireSuccess(edit);
    const editedRow = edit.document.activeDraft.blocks[0] as NarrationBlockV2;
    const sequence = editedRow.primaryVisualSequence!;
    const base = sequence.slots[0]!;
    if (base.kind !== "content") throw new Error("Expected the fixture's base content slot.");
    const next = structuredClone(base);
    next.id = id(902);
    next.version = 1;
    next.relation = { kind: "sequential" };
    next.boundaryBefore = {
      kind: "spoken_word",
      anchor: {
        blockId: row.id,
        tokenId: editedRow.tokens[2]!.id,
        quotedWord: editedRow.tokens[2]!.value,
        affinity: "before",
        anchorVersion: 1,
      },
    };
    sequence.slots.push(next);
    sequence.version += 1;

    const directionMove = applyVisualSequenceEditV2(edit.document, sequence.version, {
      kind: "move_word_boundary", blockId: row.id, boundaryOwnerId: next.id,
      tokenId: editedRow.tokens[1]!.id, affinity: "before",
    });
    expect(directionMove.ok).toBe(false);
    expect(directionMove.diagnostics.map((item) => item.code)).toContain("BOUNDARY_TOKEN_MISSING");

    const spokenMove = applyVisualSequenceEditV2(edit.document, sequence.version, {
      kind: "move_word_boundary", blockId: row.id, boundaryOwnerId: next.id,
      tokenId: editedRow.tokens[2]!.id, affinity: "before",
    });
    requireSuccess(spokenMove);
    expect((spokenMove.document.activeDraft.blocks[0] as NarrationBlockV2).primaryVisualSequence!.slots[1]).toMatchObject({
      boundaryBefore: { kind: "spoken_word", anchor: { tokenId: editedRow.tokens[2]!.id, quotedWord: "world" } },
    });
  });

  it("refuses Undo after a later visual-boundary edit and preserves that edit", () => {
    const { document, row } = documentWithText("hello blue world now", ["hello", "blue", "world", "now"]);
    const sequence = row.primaryVisualSequence!;
    const inserted = applyVisualSequenceEditV2(document, sequence.version, {
      kind: "insert_sequential",
      blockId: row.id,
      boundary: { blockId: row.id, tokenId: row.tokens[2]!.id, affinity: "before", quotedWord: "world", anchorVersion: 1 },
      slotId: id(910),
      payload: { kind: "on_camera", presenterChoiceId: null },
    });
    requireSuccess(inserted);
    const beforeDirection = inserted.document.activeDraft.blocks[0] as NarrationBlockV2;
    const edit = applyStageDirectionEditV2(inserted.document, beforeDirection.version, {
      kind: "make_stage_direction", blockId: row.id, startOffset: 6, endOffset: 10,
    });
    requireSuccess(edit);
    const editedRow = edit.document.activeDraft.blocks[0] as NarrationBlockV2;
    const boundaryMove = applyVisualSequenceEditV2(edit.document, editedRow.primaryVisualSequence!.version, {
      kind: "move_word_boundary", blockId: row.id, boundaryOwnerId: id(910), tokenId: editedRow.tokens[3]!.id, affinity: "before",
    });
    requireSuccess(boundaryMove);

    const beforeUndo = structuredClone(boundaryMove.document);
    const undone = undoStageDirectionEditV2(boundaryMove.document, edit.undo!);
    expect(undone.ok).toBe(false);
    expect(undone.diagnostics.map((item) => item.code)).toContain("STAGE_DIRECTION_UNDO_STALE");
    expect(undone.document).toEqual(beforeUndo);
    expect((undone.document.activeDraft.blocks[0] as NarrationBlockV2).tokens[1]!.spoken).toBe(false);
    expect((undone.document.activeDraft.blocks[0] as NarrationBlockV2).primaryVisualSequence!.slots[1]).toMatchObject({
      boundaryBefore: { kind: "spoken_word", anchor: { tokenId: editedRow.tokens[3]!.id, quotedWord: "now" } },
    });
  });

  it("allows text editing and Undo with an unrelated missing cutaway return point", () => {
    const { document, row } = documentWithText("hello blue world now", ["hello", "blue", "world", "now"]);
    const sequence = row.primaryVisualSequence!;
    const base = sequence.slots[0]!;
    if (base.kind !== "content") throw new Error("Expected the fixture's base content slot.");
    const cutaway = applyVisualSequenceEditV2(document, sequence.version, {
      kind: "insert_cutaway",
      blockId: row.id,
      boundary: { blockId: row.id, tokenId: row.tokens[1]!.id, affinity: "before", quotedWord: "blue", anchorVersion: 1 },
      parentSlotId: base.id,
      slotId: id(920),
      returnSlotId: id(921),
      payload: { kind: "on_camera", presenterChoiceId: null },
    });
    requireSuccess(cutaway);
    expect(validateScriptDocumentV2(cutaway.document).diagnostics.map((item) => item.code)).toContain("RETURN_INPOINT_MISSING");

    const cutawayRow = cutaway.document.activeDraft.blocks[0] as NarrationBlockV2;
    const edit = applyStageDirectionEditV2(cutaway.document, cutawayRow.version, {
      kind: "make_stage_direction", blockId: row.id,
      startOffset: cutawayRow.tokens[2]!.startOffset, endOffset: cutawayRow.tokens[2]!.endOffset,
    });
    requireSuccess(edit);
    expect(validateScriptDocumentV2(edit.document).diagnostics.map((item) => item.code)).toContain("RETURN_INPOINT_MISSING");

    const undone = undoStageDirectionEditV2(edit.document, edit.undo!);
    requireSuccess(undone);
    expect(validateScriptDocumentV2(undone.document).diagnostics.map((item) => item.code)).toContain("RETURN_INPOINT_MISSING");
    expect((undone.document.activeDraft.blocks[0] as NarrationBlockV2).text).toBe(row.text);
  });

  it("refuses classification when a text anchor ends at a direction token excluded by affinity", () => {
    for (const kind of ["annotation", "performanceBeat"] as const) {
      const { document, row } = documentWithText("hello blue world", ["hello", "blue", "world"]);
      const range = {
        blockId: row.id,
        startTokenId: row.tokens[0]!.id,
        endTokenId: row.tokens[1]!.id,
        startAffinity: "before" as const,
        endAffinity: "before" as const,
        quotedText: "hello ",
        anchorVersion: 1,
      };
      const referenceId = id(kind === "annotation" ? 930 : 931);
      if (kind === "annotation") {
        row.annotations = [{
          id: referenceId, kind: "performance_note", range, value: "Emphasize", includeInPrompter: true, version: 1,
        }];
      } else {
        row.performanceBeats = [{ id: referenceId, range, version: 1 }];
      }
      expect(validateScriptDocumentV2(document).valid).toBe(true);
      const before = structuredClone(document);

      const edit = applyStageDirectionEditV2(document, row.version, {
        kind: "make_stage_direction", blockId: row.id, startOffset: 6, endOffset: 10,
      });
      expect(edit.ok).toBe(false);
      expect(edit.diagnostics.some((item) => item.code === "STAGE_DIRECTION_REFERENCE_INVALID" && item.entityId === referenceId)).toBe(true);
      expect(edit.document).toEqual(before);
    }
  });

  it("rejects old timings after classification and uses only newly measured spoken tokens and duration", () => {
    const { document, row } = documentWithText("hello blue world", ["hello", "blue", "world"]);
    const oldDependencies = compilerDependencies(document, row);
    const oldNeeds = mediaNeeds(document, oldDependencies);
    requireSuccess(oldNeeds);
    expect(oldNeeds.durationFrames).toBe(72);

    const edit = applyStageDirectionEditV2(document, row.version, {
      kind: "make_stage_direction", blockId: row.id, startOffset: 6, endOffset: 10,
    });
    requireSuccess(edit);
    const editedRow = edit.document.activeDraft.blocks[0] as NarrationBlockV2;
    const staleDependencies = structuredClone(oldDependencies);
    staleDependencies.document.textHash = digest(editedRow.text);
    const staleNeeds = mediaNeeds(edit.document, staleDependencies);
    expect(staleNeeds.ok).toBe(false);
    if (staleNeeds.ok) throw new Error("Old timing unexpectedly survived stage-direction classification.");
    expect(staleNeeds.diagnostics.some((item) => item.code === "STALE_TIMING_MAP" || item.code === "TEXT_HASH_MISMATCH")).toBe(true);

    const freshDependencies = compilerDependencies(edit.document, editedRow);
    expect(freshDependencies.narrationTimingMaps[0]!.tokens.map((token) => token.tokenId)).toEqual([row.tokens[0]!.id, row.tokens[2]!.id]);
    const freshNeeds = mediaNeeds(edit.document, freshDependencies);
    requireSuccess(freshNeeds);
    expect(freshNeeds.durationFrames).toBe(48);
    const compiled = compileTimelineV2(edit.document, freshDependencies);
    expect(compiled.ok, compiled.ok ? undefined : JSON.stringify(compiled.diagnostics)).toBe(true);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.manifest.timeline.durationFrames).toBe(48);
  });

  it("refuses timeline duration for a direction-only row with no narration audio", () => {
    const { document, row } = documentWithText("quietly now", ["quietly", "now"]);
    const dependencies = compilerDependencies(document, row);
    const edit = applyStageDirectionEditV2(document, row.version, {
      kind: "make_stage_direction", blockId: row.id, startOffset: 0, endOffset: row.text.length,
    });
    requireSuccess(edit);
    const directionRow = edit.document.activeDraft.blocks[0] as NarrationBlockV2;
    dependencies.document.textHash = digest(directionRow.text);
    dependencies.narrationTimingMaps = [];
    const needs = mediaNeeds(edit.document, dependencies);
    expect(needs.ok).toBe(false);
    const compiled = compileTimelineV2(edit.document, dependencies);
    expect(compiled.ok).toBe(false);
    if (compiled.ok) throw new Error("Direction-only row compiled without narration audio.");
    expect(compiled.diagnostics.some((item) => item.code === "NARRATION_DURATION_UNKNOWN")).toBe(true);
  });

  it("restores the exact literal pair on Undo and refuses malformed nested direction brackets", () => {
    const { document, row } = documentWithText("hello [blue] world", ["hello", "blue", "world"]);
    const classified = applyStageDirectionEditV2(document, row.version, {
      kind: "make_stage_direction", blockId: row.id, startOffset: 6, endOffset: 12,
    });
    requireSuccess(classified);
    expect((classified.document.activeDraft.blocks[0] as NarrationBlockV2).text).toBe("hello [blue] world");
    const undone = undoStageDirectionEditV2(classified.document, classified.undo!);
    requireSuccess(undone);
    const restoredRow = undone.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(restoredRow.text).toBe("hello [blue] world");
    expect(restoredRow.tokens.map((token) => token.spoken)).toEqual([undefined, undefined, undefined]);

    const malformed = documentWithText("hello [[blue]] world", ["hello", "blue", "world"]);
    malformed.row.tokens[1]!.spoken = false;
    expect(inspectStageDirectionsV2(malformed.row).issues).toHaveLength(1);
    expect(validateScriptDocumentV2(malformed.document).valid).toBe(false);
    const refused = applyStageDirectionEditV2(malformed.document, malformed.row.version, {
      kind: "make_spoken", blockId: malformed.row.id, startOffset: 8, endOffset: 12,
    });
    expect(refused.ok).toBe(false);
    expect(refused.document).toEqual(malformed.document);
  });
});
