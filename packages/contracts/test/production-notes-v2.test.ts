import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applyCommentOperationV2, applyStageDirectionEditV2, commentAnchorInDocumentV2, createCommentStateV2, type CommentAnchorV2,
} from "@vera/contracts/authoring-v2";
import type {
  CompilerDependenciesV2, FrozenProductionNoteV2, NarrationBlockV2, SectionBlock, ScriptDocumentV2,
} from "@vera/contracts/v2";
import { compileTimelineV2 } from "../src/compiler-core-v2.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
/** Narration "one two three" on two pictures, at 23.976 fps. */
function load(name: string) {
  return JSON.parse(readFileSync(new URL(
    `../../../tests/data/authoring_v2/issue_173/compiler/${name}.input.golden.json`, import.meta.url), "utf8")) as
    { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
}
const golden = (name: string) => readFileSync(new URL(
  `../../../tests/data/authoring_v2/issue_173/compiler/${name}.golden.json`, import.meta.url), "utf8");
function compile(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2, productionNotes?: FrozenProductionNoteV2[]) {
  const result = compileTimelineV2(document, { ...dependencies, ...(productionNotes && { productionNotes }) });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}
const markers = (result: ReturnType<typeof compile>) => result.manifest.events.filter((event) => event.kind === "script_marker");
const omitted = (result: ReturnType<typeof compile>) => result.report.diagnostics.filter((item) => item.code === "PRODUCTION_NOTE_OMITTED");
const note = (n: number, anchor: CommentAnchorV2, text = `Note ${n}\nmore`, status: "attached" | "stale" = "attached"): FrozenProductionNoteV2 =>
  ({ threadId: id(n), note: text, anchor, status });
const words = (row: NarrationBlockV2, first: number, last = first): CommentAnchorV2 =>
  ({ kind: "text", blockId: row.id, startTokenId: row.tokens[first]!.id, endTokenId: row.tokens[last]!.id });

describe("#1280 production notes become point markers", () => {
  const spoken = load("media-end-at-word-start");
  const row = spoken.document.activeDraft.blocks[0] as NarrationBlockV2;
  const sections = load("named-section-markers");
  const blocks = sections.document.activeDraft.blocks;
  const sectionFrames = markers(compile(sections.document, sections.dependencies)).map((event) => event.recordRange.startFrame);

  it("puts two notes on words at the frames where those words start", () => {
    const plain = compile(spoken.document, spoken.dependencies);
    const built = compile(spoken.document, spoken.dependencies, [note(1, words(row, 1)), note(2, words(row, 2))]);
    // The words are timed at 10 s and 11 s, and the timeline runs at 24000/1001.
    expect(markers(built).map((event) => event.recordRange.startFrame)).toEqual([240, 264]);
    expect(markers(built)).toMatchObject([1, 2].map((n) => ({
      trackRole: "marker", marker: { supportingItemId: id(n), text: `Note ${n}\nmore` }, provenance: { blockId: null } })));
    expect(built.manifest.events.filter((event) => event.kind !== "script_marker")).toEqual(plain.manifest.events);
    expect(built.manifest.timeline).toEqual(plain.manifest.timeline);
    expect(built.report).toMatchObject({ status: plain.report.status, diagnostics: plain.report.diagnostics });
  });

  it("keeps a marker's identity when its text, place or build changes", () => {
    const first = compile(spoken.document, spoken.dependencies, [note(1, words(row, 1))]);
    expect(compile(spoken.document, spoken.dependencies, [note(1, words(row, 1))]).manifestJson).toBe(first.manifestJson);
    const later = { ...spoken.dependencies, build: { ...spoken.dependencies.build, buildId: id(900), manifestId: id(901) } };
    const edited = compile(spoken.document, later, [note(1, words(row, 2), "Other words")]);
    expect(markers(edited)[0]!.eventId).toBe(markers(first)[0]!.eventId);
    expect(markers(edited)[0]!.recordRange).not.toEqual(markers(first)[0]!.recordRange);
  });

  it("omits a stale note, or one whose words are gone, with one warning and stays ready", () => {
    const gone = { ...words(row, 1), startTokenId: id(777) } as CommentAnchorV2;
    const built = compile(spoken.document, spoken.dependencies, [
      note(1, words(row, 1), "\n  Check\u0007 the grade \nmore", "stale"), note(2, gone)]);
    expect(markers(built)).toEqual([]);
    expect(omitted(built)).toMatchObject([
      { severity: "warning", entity: { kind: "supporting_item", id: id(1) } }, { severity: "warning", entity: { id: id(2) } }]);
    expect(omitted(built)[0]!.message).toContain("“Check  the grade” has lost its place");
    expect(built.report.readiness.blockingIssueIds).toEqual(compile(spoken.document, spoken.dependencies).report.readiness.blockingIssueIds);
  });

  it("gives a stage direction's note the next spoken word, or the row's end after the last one", () => {
    const direct = (silent: number) => {
      const { document, dependencies } = load("flat");
      const line = document.activeDraft.blocks[0] as NarrationBlockV2;
      line.text = "one two three";
      line.tokens = [[0, 3], [4, 7], [8, 13]].map(([startOffset, endOffset], n) =>
        ({ id: id(700 + n), value: line.text.slice(startOffset, endOffset), startOffset: startOffset!, endOffset: endOffset! }));
      const edit = applyStageDirectionEditV2(document, line.version, { kind: "make_stage_direction", blockId: line.id,
        startOffset: line.tokens[silent]!.startOffset, endOffset: line.tokens[silent]!.endOffset });
      if (!edit.ok) throw new Error("The direction fixture must be valid.");
      const edited = edit.document.activeDraft.blocks[0] as NarrationBlockV2;
      const digest = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
      dependencies.document.textHash = digest(edited.text);
      const timing = dependencies.narrationTimingMaps[0]!;
      timing.textHash = digest(edited.text);
      timing.blockRevision = edited.version;
      // Each spoken word lasts one second at 24 fps.
      timing.tokens = edited.tokens.filter((token) => token.spoken !== false).map((token, second) => ({
        tokenId: token.id, startOffset: token.startOffset, endOffset: token.endOffset, quotedText: token.value,
        startTime: { numerator: second, denominator: 1 }, audibleEnd: { numerator: second + 1, denominator: 1 },
        endBasis: "evidenced_audible_end" })) as typeof timing.tokens;
      timing.audio!.durationSamples = 2 * 48_000;
      const [marker] = markers(compile(edit.document, dependencies, [note(1, words(edited, silent))]));
      return marker!.recordRange.startFrame;
    };
    expect(direct(1)).toBe(24);
    expect(direct(2)).toBe(47);
  });

  it("follows an accepted Resolve trim, and leaves out a note on trimmed words", () => {
    const { document, dependencies } = load("media-end-at-word-start");
    const line = document.activeDraft.blocks[0] as NarrationBlockV2;
    const audioHash = dependencies.narrationTimingMaps[0]!.audioHash;
    line.primaryVisualSequence = { id: id(103), version: 1, slots: [{ id: id(104), kind: "content", version: 1,
      relation: { kind: "base" }, boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval",
      payload: { kind: "on_camera", presenterChoiceId: null } }] };
    Object.assign(dependencies, { occurrenceResolutions: [], preparedMedia: [] });
    // The words start at 0, 240 and 264.
    line.resolveCut = { narrationAudioHash: audioHash, narrationSourceStartFrame: 250, narrationFrames: 10, clips: [] };
    const built = compile(document, dependencies, [note(1, words(line, 0)), note(2, words(line, 1)), note(3, words(line, 2)), note(4, words(line, 0, 1))]);
    expect(markers(built).map((event) => [event.marker!.supportingItemId, event.recordRange.startFrame])).toEqual([[id(2), 0], [id(4), 1]]);
    expect(omitted(built).map((item) => item.entity.id).sort()).toEqual([id(1), id(3)]);
    line.resolveCut = { narrationAudioHash: audioHash, narrationSourceStartFrame: 12, narrationFrames: 253, clips: [] };
    expect(markers(compile(document, dependencies, [note(1, words(line, 1)), note(2, words(line, 2))]))
      .map((event) => event.recordRange.startFrame)).toEqual([228, 252]);
  });

  it("takes the longest comment that can be saved", () => {
    const text = "x".repeat(20_000);
    expect(markers(compile(spoken.document, spoken.dependencies, [note(1, words(row, 1), text)]))[0]!.marker!.text).toBe(text);
  });

  it("finds cards, rows, section breaks and the gaps between rows", () => {
    const slots = row.primaryVisualSequence!.slots;
    const card = compile(spoken.document, spoken.dependencies, [note(1, { kind: "card", blockId: row.id, cardId: slots[1]!.id })]);
    const picture = card.manifest.events.find((event) => event.provenance.slotId === slots[1]!.id)!;
    expect(markers(card)[0]!.recordRange.startFrame).toBe(picture.recordRange.startFrame);

    // Section, row, row, section, row. The section marker owns the row's first frame, so the note is next to it.
    const start = (index: number) => compile(sections.document, sections.dependencies).manifest.events
      .find((event) => event.provenance.blockId === blocks[index]!.id && event.kind !== "script_marker")!.recordRange.startFrame;
    const place = (anchor: CommentAnchorV2) => markers(compile(sections.document, sections.dependencies, [note(1, anchor)]))
      .find((event) => event.marker!.supportingItemId === id(1))!.recordRange.startFrame;
    expect(place({ kind: "block", blockId: blocks[2]!.id })).toBe(start(2));
    expect(place({ kind: "between_blocks", afterBlockId: blocks[1]!.id, beforeBlockId: blocks[2]!.id })).toBe(start(2));
    expect(place({ kind: "block", blockId: blocks[3]!.id })).toBe(start(4) + 1);
    expect(place({ kind: "block", blockId: blocks[4]!.id })).toBe(start(4) + 1);
    const apart = compile(sections.document, sections.dependencies,
      [note(1, { kind: "between_blocks", afterBlockId: blocks[1]!.id, beforeBlockId: blocks[4]!.id })]);
    expect(omitted(apart)).toHaveLength(1);
  });

  it("never moves or drops another marker, and gives every note its own frame, oldest first", () => {
    const before = markers(compile(sections.document, sections.dependencies));
    const anchor: CommentAnchorV2 = { kind: "block", blockId: blocks[4]!.id };
    const built = compile(sections.document, sections.dependencies, [note(9, anchor), note(1, anchor), note(5, anchor)]);
    const notes = markers(built).filter((event) => !before.some((other) => other.eventId === event.eventId));
    expect(markers(built).filter((event) => !notes.includes(event))).toEqual(before);
    const from = sectionFrames.at(-1)!;
    expect(notes.map((event) => [event.marker!.supportingItemId, event.recordRange.startFrame]))
      .toEqual([[id(9), from + 1], [id(1), from + 2], [id(5), from + 3]]);
  });

  it("goes back from the last frame, and omits a note only when every frame is taken", () => {
    const total = compile(spoken.document, spoken.dependencies).manifest.timeline.durationFrames;
    const built = compile(spoken.document, spoken.dependencies,
      Array.from({ length: total + 2 }, (_, n) => note(n + 1, words(row, 2))));
    expect(new Set(markers(built).map((event) => event.recordRange.startFrame))).toHaveLength(total);
    expect(markers(built).every((event) => event.recordRange.endFrame <= total)).toBe(true);
    expect(omitted(built)).toHaveLength(2);
  });

  it("refuses the same thread twice", () => {
    const twice = compileTimelineV2(spoken.document, { ...spoken.dependencies, productionNotes: [note(1, words(row, 1)), note(1, words(row, 2))] });
    expect(twice).toMatchObject({ ok: false, diagnostics: [{ jsonPath: "/productionNotes" }] });
  });

  it("writes today's exact bytes when the build carries no notes", () => {
    for (const name of ["flat", "named-section-markers", "editor-note-marker"]) {
      const { document, dependencies } = load(name);
      const built = compile(document, dependencies);
      expect(built.manifestJson).toBe(golden(`${name}.manifest`));
      expect(built.reportJson).toBe(golden(`${name}.report`));
      expect(compile(document, dependencies, []).manifestJson).toBe(built.manifestJson);
    }
  });
});

describe("#1280 a note's own target in another version of the script", () => {
  const { document } = load("media-end-at-word-start");
  const row = document.activeDraft.blocks[0] as NarrationBlockV2;
  const attach = (anchor: CommentAnchorV2) => {
    const made = applyCommentOperationV2(createCommentStateV2(document), 0,
      { kind: "create", id: id(50), actorId: id(51), threadId: id(52), messageId: id(53), body: "x", mentionActorIds: [], anchor, type: "productionNote" });
    if (!made.ok) throw new Error(made.error);
    return made.state.threads[0]!.attachment;
  };
  const edited = (change: (row: NarrationBlockV2, all: ScriptDocumentV2["activeDraft"]["blocks"]) => void) => {
    const copy = structuredClone(document);
    change(copy.activeDraft.blocks[0] as NarrationBlockV2, copy.activeDraft.blocks);
    return copy;
  };

  it("counts only the same words, card, row or neighbours", () => {
    const text = attach(words(row, 1));
    expect(commentAnchorInDocumentV2(document, text)).toEqual(text.anchor);
    expect(commentAnchorInDocumentV2(edited((copy) => { copy.id = id(60); }), text)).toEqual({ ...text.anchor, blockId: id(60) });
    expect(commentAnchorInDocumentV2(edited((copy) => { copy.tokens[1]!.id = id(61); }), text)).toBeNull();
    const card = attach({ kind: "card", blockId: row.id, cardId: row.primaryVisualSequence!.slots[1]!.id });
    expect(commentAnchorInDocumentV2(edited((copy) => { copy.id = id(60); }), card)).toEqual({ ...card.anchor, blockId: id(60) });
    const block = attach({ kind: "block", blockId: row.id });
    expect(commentAnchorInDocumentV2(document, block)).toEqual(block.anchor);
    expect(commentAnchorInDocumentV2(edited((copy) => { copy.id = id(60); }), block)).toBeNull();
    const section = load("named-section-markers").document.activeDraft.blocks[0] as SectionBlock;
    const gap = { anchor: { kind: "between_blocks", afterBlockId: row.id, beforeBlockId: section.id }, tokens: [] } satisfies Parameters<typeof commentAnchorInDocumentV2>[1];
    expect(commentAnchorInDocumentV2(edited((_, all) => all.push(section)), gap)).toEqual(gap.anchor);
    expect(commentAnchorInDocumentV2(document, gap)).toBeNull();
  });
});
