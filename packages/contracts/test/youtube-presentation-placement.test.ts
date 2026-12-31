import { describe, expect, it } from "vitest";
import { applyRowEditV2, applyVisualSequenceEditV2, createRowEditSessionV2, findYouTubePresentationOwnerV2, validYouTubePresentationCommandV2, type TrustedYouTubePresentationV2, type YouTubePresentationCommandV2, adaptYouTubePresentationV2, lookupWord, resolveYouTubePresentationV2, deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2, validateScriptDocumentV2 } from "../src/authoring-v2.js";
import type { ScriptDocumentV2, YouTubePresentationV2 } from "../src/generated/contracts-v2.js";
import type { ResearchWordEvidence } from "../src/research-clip-client.js";
import { presentationTimeBase, type ResearchPresentationTiming } from "../src/research-presentation-timing.js";
import { evaluateYouTubePresentation } from "../src/youtube-presentation-evaluator.js";
import { isDefaultYouTubeMoveV2, youtubePresentationModeV2, youtubeNarrationCoverageV2,
  lookupYouTubeNarrationAnchorV2, youtubeNarrationCueProblemsV2 } from "../src/authoring-v2-youtube-presentation.js";
import { boundPrimaryFixture, plainOccurrence, researchId, researchMirroredNote, researchNestedNote, researchOccurrence, researchStashFixture } from "./issue-367-fixture.js";

const hash = `sha256:${"a".repeat(64)}`;
function word(index: number) {
  return { ref: { transcriptVersionId: "transcript-v4", trackId: researchId(710005), trackVersion: 4,
    tokenId: `token-${index}` }, text: "repeat", ordinal: index };
}
function presentation(n = 900000) {
  return {
    enabled: false,
    capture: { captureId: researchId(910001), revisionId: researchId(910002), rasterDigest: hash },
    template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash },
    frames: [{ id: researchId(n), first: word(0), last: word(1), crop: { x: 0, y: 0, width: 640 }, outgoing: "ease" as const }],
    groups: [{ id: researchId(n + 1), on: word(0), off: word(2), fadeInSeconds: 0.3, fadeOutSeconds: 0.3,
      boxes: [{ id: researchId(n + 2), x: 20, y: 50, width: 150, height: 70 }] }],
  };
}
function fixture() {
  const { doc } = researchStashFixture();
  const row = researchOccurrence(900100);
  doc.activeDraft.blocks = [row];
  const state = presentation();
  Object.assign(row.payload, { youtubePresentation: state });
  return { doc, row, state };
}

function narrationFixture() {
  const { doc, row, slot } = boundPrimaryFixture();
  if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual");
  const payload = slot.payload;
  row.text = "same same then end";
  row.tokens = ["same", "same", "then", "end"].map((value, i) => {
    const startOffset = [0, 5, 10, 15][i]!;
    return { id: researchId(879000 + i), value, startOffset, endOffset: startOffset + value.length, spoken: true };
  });
  const coverage = () => youtubeNarrationCoverageV2(doc, row.id, slot.id, payload.payloadId);
  const anchors = coverage();
  const legacy = authored();
  const state: YouTubePresentationV2 = {
    ...legacy, frames: [], groups: [], narration: {
      frames: [{ ...legacy.frames[0]!, first: anchors[1]!, last: anchors[2]! }],
      groups: [{ ...legacy.groups[0]!, on: anchors[0]!, off: anchors[3]! }],
    },
  };
  return { doc, row, slot, payload, coverage, anchors, state, cues: state.narration! };
}

describe("narration-clock YouTube presentation intent", () => {
  it("round trips exact canonical anchors, rejects mixed or malformed intent, and never renders it using source timing", () => {
    const { doc, row, payload, state, anchors } = narrationFixture();
    expect(anchors.map(word => word.quotedWord)).toEqual(["same", "same", "then", "end"]);
    expect(anchors[0]!.tokenId).not.toBe(anchors[1]!.tokenId);
    expect(youtubePresentationModeV2(undefined, true)).toBe("narration");
    expect(youtubePresentationModeV2(undefined, false)).toBe("source");
    expect(youtubePresentationModeV2(authored(), true)).toBe("source");
    expect(youtubePresentationModeV2(state, false)).toBe("narration");
    expect(isDefaultYouTubeMoveV2(state)).toBe(false);
    payload.youtubePresentation = state;
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(doc))).toEqual({ ok: true, document: doc });
    expect(resolveYouTubePresentationV2(state, timing()).status).toBe("review");
    for (const corrupt of [
      (next: YouTubePresentationV2) => { next.frames = presentation(920000).frames; },
      (next: YouTubePresentationV2) => { next.narration!.frames[0]!.crop.x = 1280; },
      (next: YouTubePresentationV2) => { next.narration!.groups[0]!.boxes[0].x = 1250; },
      (next: YouTubePresentationV2) => { next.narration!.groups[0]!.boxes[0].id = next.narration!.frames[0]!.id; },
      (next: YouTubePresentationV2) => { next.narration!.frames[0]!.id = row.id; },
      (next: YouTubePresentationV2) => { Object.assign(next.narration!.frames[0]!.first, { affinity: "after" }); },
    ]) {
      const next = structuredClone(state);
      corrupt(next);
      payload.youtubePresentation = next;
      expectRejected(doc);
    }
  });

  it("uses only exact current covered spoken words, including surviving words whose covered order changes", () => {
    const { doc, row, slot, payload, coverage, anchors, state, cues } = narrationFixture();
    payload.youtubePresentation = state;
    const lookup = (anchor: typeof anchors[number]) => lookupYouTubeNarrationAnchorV2(anchor, row, coverage());
    expect(lookup(anchors[1]!)).toEqual({ ok: true, index: 1 });
    expect(lookup({ ...anchors[1]!, tokenId: researchId(879999) })).toEqual({ ok: false, reason: "missing" });
    expect(lookup({ ...anchors[1]!, quotedWord: "other" })).toEqual({ ok: false, reason: "rewritten" });
    // The row it was saved in is history: the word's own ID decides, and an unknown word of another row stays outside.
    expect(lookup({ ...anchors[1]!, blockId: researchId(879999) })).toEqual({ ok: true, index: 1 });
    expect(lookup({ ...anchors[1]!, blockId: researchId(879999), tokenId: researchId(879998) })).toEqual({ ok: false, reason: "outside" });
    // A real structural change: the first word is now On Camera, the clip begins on the second.
    slot.relation = { kind: "sequential" };
    slot.boundaryBefore = { kind: "spoken_word", anchor: anchors[1]! };
    row.primaryVisualSequence!.slots.unshift({ id: researchId(879010), kind: "content", version: 1,
      relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval" });
    row.version++;
    expect(coverage().map(anchor => anchor.tokenId)).toEqual(anchors.slice(1).map(anchor => anchor.tokenId));
    expect(lookup(anchors[1]!)).toEqual({ ok: true, index: 0 });
    expect(lookup(anchors[0]!)).toEqual({ ok: false, reason: "outside" });
    expect(youtubeNarrationCueProblemsV2(cues, row, coverage())).toEqual([{ id: cues.groups[0]!.id, edge: "on", reason: "outside" }]);
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(doc))).toEqual({ ok: true, document: doc });
    const direction = structuredClone(row);
    direction.tokens[1]!.spoken = false;
    expect(lookupYouTubeNarrationAnchorV2(anchors[1]!, direction, coverage())).toEqual({ ok: false, reason: "outside" });
    const duplicated = structuredClone(row);
    duplicated.tokens[2]!.id = anchors[1]!.tokenId;
    expect(lookupYouTubeNarrationAnchorV2(anchors[1]!, duplicated, coverage())).toEqual({ ok: false, reason: "ambiguous" });
  });

  it("keeps cues on the words the page still covers when its row is split or joined, and flags the rest", () => {
    const { doc, row, slot, payload, anchors, state, cues } = narrationFixture();
    payload.youtubePresentation = state;
    // The page starts on the second word, so splitting there moves it to the new row.
    slot.relation = { kind: "sequential" };
    slot.boundaryBefore = { kind: "spoken_word", anchor: anchors[1]! };
    row.primaryVisualSequence!.slots.unshift({ id: researchId(879010), kind: "content", version: 1,
      relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval" });
    cues.groups[0]!.on = anchors[1]!;
    const problems = (document: typeof doc, rowId: string) => {
      const owner = findYouTubePresentationOwnerV2(document, rowId, payload.payloadId)!;
      expect(owner.payload.youtubePresentation).toEqual(state);
      const current = document.activeDraft.blocks.find(item => item.id === rowId);
      return youtubeNarrationCueProblemsV2(cues, current?.type === "narration" ? current : undefined,
        youtubeNarrationCoverageV2(document, rowId, owner.slot!.id, payload.payloadId));
    };
    const edit = (document: typeof doc, command: Parameters<typeof applyRowEditV2>[2]) => {
      const result = applyRowEditV2(document, document.rowEditRevision ?? 0, command);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      expect(validateScriptDocumentV2(result.document).diagnostics).toEqual([]);
      return result.document;
    };
    expect(problems(doc, row.id)).toEqual([]);
    const newRowId = researchId(879020);
    const split = edit(doc, { kind: "split_row", rowId: row.id, newRowId, at: { beforeTokenId: anchors[1]!.tokenId } });
    expect(problems(split, newRowId)).toEqual([]);
    const joined = edit(split, { kind: "join_rows", rowId: newRowId, direction: "previous", words: null });
    expect(joined.activeDraft.blocks).toHaveLength(doc.activeDraft.blocks.length);
    expect(problems(joined, row.id)).toEqual([]);
    // Splitting inside the page leaves its last word behind in another row: only that cue needs review.
    const inside = edit(doc, { kind: "split_row", rowId: row.id, newRowId, at: { beforeTokenId: anchors[3]!.tokenId } });
    expect(problems(inside, row.id)).toEqual([{ id: cues.groups[0]!.id, edge: "off", reason: "missing" }]);
  });

  it("admits untimed narration gestures with exact proof, preserves stale intent after text edits, and permits explicit repair", () => {
    const { doc, row, payload, anchors, cues } = narrationFixture();
    const session = createRowEditSessionV2(doc);
    const run = (edit: YouTubePresentationCommandV2["edit"], withProof = true) => {
      const command = gesture(session.document, row.id, payload.payloadId, edit);
      const trusted = { ...proof(session.document, command), timing: { status: "cue_only" as const } };
      expect(validYouTubePresentationCommandV2(command)).toBe(true);
      return session.apply(command, session.revision, undefined, withProof ? trusted : undefined);
    };
    const saved = () => findYouTubePresentationOwnerV2(session.document, row.id, payload.payloadId)!.payload.youtubePresentation!;
    expect(run({ kind: "set_enabled", enabled: true }).ok).toBe(true);
    expect(run({ kind: "set_authored", frames: presentation().frames, groups: [] }).ok).toBe(false);
    expect(run({ kind: "set_narration_authored", ...cues }, false).ok).toBe(false);
    const reversed = { ...cues, frames: [{ ...cues.frames[0]!, first: anchors[3]!, last: anchors[0]! }] };
    expect(run({ kind: "set_narration_authored", ...reversed }).ok).toBe(false);
    const overlap = { ...cues, frames: [...cues.frames, { ...cues.frames[0]!, id: researchId(879011) }] };
    expect(run({ kind: "set_narration_authored", ...overlap }).ok).toBe(false);
    expect(run({ kind: "set_narration_authored", ...cues }).ok).toBe(true);
    expect(saved().narration).toEqual(cues);
    expect(session.undo().ok).toBe(true);
    expect(saved().narration).toBeUndefined();
    expect(session.redo().ok).toBe(true);
    expect(saved().narration).toEqual(cues);
    const change = session.apply({ kind: "edit_narration_text", rowId: row.id, startOffset: 5, endOffset: 9,
      insertedText: "new", editId: researchId(879012) });
    expect(change.ok, JSON.stringify(change.diagnostics)).toBe(true);
    expect(saved().narration).toEqual(cues);
    const owner = findYouTubePresentationOwnerV2(session.document, row.id, payload.payloadId)!;
    if (owner.row.type !== "narration" || !owner.slot) throw new Error("Expected narrated owner");
    const current = youtubeNarrationCoverageV2(session.document, row.id, owner.slot.id, payload.payloadId);
    expect(youtubeNarrationCueProblemsV2(cues, owner.row, current)).toEqual([
      { id: cues.frames[0]!.id, edge: "first", reason: "rewritten" },
    ]);
    expect(run({ kind: "set_narration_authored", frames: cues.frames, groups: [] }).ok).toBe(true);
    expect(run({ kind: "set_narration_authored", frames: [{ ...cues.frames[0]!, first: current[1]! }], groups: [] }).ok).toBe(true);
    expect(run({ kind: "set_enabled", enabled: false }, false).ok).toBe(true);
    expect(saved().narration?.frames[0]!.first).toEqual(current[1]);
  });
});
function expectRejected(doc: unknown) {
  expect(validateScriptDocumentV2(doc).valid).toBe(false);
  expect(deserializeAuthoringDocumentV2(JSON.stringify(doc)).ok).toBe(false);
}
describe("saved YouTube presentation per placement", () => {
  it("round trips disabled and enabled independent uses without a second trim; legacy absent stays absent", () => {
    const { doc, row, state } = fixture();
    const second = researchOccurrence(900200);
    const legacy = researchOccurrence(900300);
    Object.assign(second.payload, { youtubePresentation: { ...presentation(900010), enabled: true } });
    doc.activeDraft.blocks.push(second, legacy);
    second.visualOnlyTiming.selectedSourceRange = { startFrame: 36, durationFrames: 48 };
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    const saved = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(doc));
    expect(saved).toEqual({ ok: true, document: doc });
    expect(state.enabled).toBe(false);
    expect(row.visualOnlyTiming.selectedSourceRange).toEqual({ startFrame: 24, durationFrames: 36 });
    expect(legacy.payload).not.toHaveProperty("youtubePresentation");
  });
  it("accepts narrated primary and additional wordless payload ownership", () => {
    const { doc, row, slot } = boundPrimaryFixture();
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual");
    Object.assign(slot.payload, { youtubePresentation: presentation() });
    const standalone = researchOccurrence(900400);
    const additional = researchOccurrence(900500);
    Object.assign(additional.payload, { youtubePresentation: presentation(900010) });
    standalone.additionalVisuals = [{ payload: additional.payload, visualOnlyTiming: additional.visualOnlyTiming,
      researchClip: additional.researchClip!, frameBinding: additional.frameBinding! }];
    doc.activeDraft.blocks = [row, standalone];
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(doc))).toEqual({ ok: true, document: doc });
  });
  it("saves and reopens a framing past the page, its preset and the comment it was measured from", () => {
    const { doc, state } = fixture();
    Object.assign(state, { topComment: { revisionId: state.capture.revisionId, x: 32, y: 1510, width: 1200, height: 270, textRight: 460 } });
    Object.assign(state.frames[0]!, { crop: { x: -579.047619047619, y: 0, width: 2438.095238095238 }, preset: "whole_player" });
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(doc))).toEqual({ ok: true, document: doc });
  });
  it("accepts one-word and adjacent holds, absent fade-out and empty authored state", () => {
    const { doc, state } = fixture();
    state.frames[0]!.last = word(0);
    state.frames.push({ ...state.frames[0]!, id: researchId(900090), first: word(1), last: word(2) });
    Reflect.deleteProperty(state.groups[0]!, "off");
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(doc))).toEqual({ ok: true, document: doc });
    state.frames = [];
    state.groups = [];
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
  });
  it.each([
    ["crop off the page", (s: ReturnType<typeof presentation>) => { s.frames[0]!.crop.x = 1280; }],
    ["crop too wide", (s: ReturnType<typeof presentation>) => { s.frames[0]!.crop.width = 2561; }],
    ["unknown framing", (s: ReturnType<typeof presentation>) => { Object.assign(s.frames[0]!, { preset: "close_up" }); }],
    ["comment outside the page", (s: ReturnType<typeof presentation>) => { Object.assign(s, { topComment: { revisionId: s.capture.revisionId, x: 32, y: 2700, width: 1200, height: 270 } }); }],
    ["comment text left of its comment", (s: ReturnType<typeof presentation>) => { Object.assign(s, { topComment: { revisionId: s.capture.revisionId, x: 32, y: 1510, width: 1200, height: 270, textRight: 20 } }); }],
    ["crop below the page", (s: ReturnType<typeof presentation>) => { s.frames[0]!.crop.y = 2880; }],
    ["crop min width", (s: ReturnType<typeof presentation>) => { s.frames[0]!.crop.width = 159; }],
    ["box overflow", (s: ReturnType<typeof presentation>) => { s.groups[0]!.boxes[0]!.x = 1200; }],
    ["box zero width", (s: ReturnType<typeof presentation>) => { s.groups[0]!.boxes[0]!.width = 0; }],
    ["fade too long", (s: ReturnType<typeof presentation>) => { s.groups[0]!.fadeOutSeconds = 2.1; }],
    ["duplicate ID", (s: ReturnType<typeof presentation>) => { s.groups[0]!.boxes[0]!.id = s.frames[0]!.id; }],
    ["reversed hold", (s: ReturnType<typeof presentation>) => { s.frames[0]!.first = word(3); }],
    ["overlapping holds", (s: ReturnType<typeof presentation>) => { s.frames.push({ ...s.frames[0]!, id: researchId(900090), first: word(1), last: word(3) }); }],
    ["off before on", (s: ReturnType<typeof presentation>) => { s.groups[0]!.on = word(3); }],
    ["inconsistent witness", (s: ReturnType<typeof presentation>) => { s.groups[0]!.on.text = "rewritten"; }],
    ["duplicate order witness", (s: ReturnType<typeof presentation>) => { s.groups[0]!.off.ordinal = 1; }],
    ["mixed track", (s: ReturnType<typeof presentation>) => { s.groups[0]!.on.ref.trackVersion = 5; }],
    ["empty boxes", (s: ReturnType<typeof presentation>) => { s.groups[0]!.boxes = []; }],
    ["missing capture digest", (s: ReturnType<typeof presentation>) => { Reflect.deleteProperty(s.capture, "rasterDigest"); }],
    ["missing template pin", (s: ReturnType<typeof presentation>) => { Reflect.deleteProperty(s, "template"); }],
    ["unbounded frames", (s: ReturnType<typeof presentation>) => { s.frames = Array.from({ length: 501 }, (_, i) => ({ ...s.frames[0]!, id: researchId(930000 + i) })); }],
    ["player outside the page", (s: ReturnType<typeof presentation>) => { Object.assign(s, { player: { measured: { revisionId: s.capture.revisionId, x: 0, y: 2800, width: 1280, height: 720 } } }); }],
    ["empty player", (s: ReturnType<typeof presentation>) => { Object.assign(s, { player: {} }); }],
    ["parallel trim", (s: ReturnType<typeof presentation>) => { Object.assign(s, { selectedSourceRange: { startFrame: 0, durationFrames: 30 } }); }],
  ] as const)("rejects %s even when disabled", (_label, corrupt) => {
    const { doc, state } = fixture();
    corrupt(state);
    expectRejected(doc);
  });
  it("rejects malformed parked geometry as fatal rather than a warning", () => {
    const { doc, clip } = researchStashFixture();
    const state = presentation();
    state.frames[0]!.crop.x = 1280;
    Object.assign(clip.payload, { youtubePresentation: state });
    expectRejected(doc);
  });
  it("rejects semantic corruption in waiting and overlay payloads", () => {
    const { doc, row } = boundPrimaryFixture();
    const broken = presentation();
    broken.frames[0]!.crop.x = 1280;
    Object.assign(row.unattachedVisuals![0]!.payload, { youtubePresentation: broken });
    expectRejected(doc);
    const overlayRow = researchNestedNote(900500);
    doc.activeDraft.blocks = [overlayRow];
    Object.assign(overlayRow.overlayEvents[0]!.payload, { youtubePresentation: broken });
    expectRejected(doc);
  });
  it("rejects duplicate authored IDs across placements", () => {
    const { doc } = fixture();
    const second = researchOccurrence(900600);
    Object.assign(second.payload, { youtubePresentation: presentation() });
    doc.activeDraft.blocks.push(second);
    expectRejected(doc);
  });
  it.each([false, true])("preserves the presentation across Stash and return (waiting: %s)", (waiting) => {
    const { doc, row, slot } = boundPrimaryFixture();
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual");
    const source = waiting ? row.unattachedVisuals![0]! : { slotId: slot.id, payload: slot.payload };
    const state = { ...authored(), enabled: false };
    source.payload.youtubePresentation = state;
    const result = applyRowEditV2(doc, 0, { kind: "stash_visual", rowId: row.id, slotId: source.slotId,
      bundleId: researchId(920001), stashRowId: researchId(920002), sectionId: null, parentRowId: null, afterRowId: null });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const parked = result.document.stash!.flatMap(bundle => bundle.rows).find(item => item.id === researchId(920002));
    if (parked?.type !== "visual_only") throw new Error("Expected Stash clip");
    expect(parked.payload.youtubePresentation).toEqual(state);
    expect(parked.visualOnlyTiming.selectedSourceRange).toEqual(source.payload.selectedSourceRange);
    const reloaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(result.document));
    if (!reloaded.ok) throw new Error("Expected reload");
    const returned = applyRowEditV2(reloaded.document, reloaded.document.rowEditRevision ?? 0, {
      kind: "insert_stash_visual", stashRowId: parked.id, destinationRowId: row.id, destinationSlotId: researchId(920003),
    });
    expect(returned.ok, JSON.stringify(returned.diagnostics)).toBe(true);
    const target = returned.document.activeDraft.blocks.find(item => item.id === row.id);
    if (target?.type !== "narration") throw new Error("Expected narration");
    expect(target.unattachedVisuals?.find(item => item.slotId === researchId(920003))?.payload)
      .toMatchObject({ payloadId: source.payload.payloadId, youtubePresentation: state });
  });
  it("shares identity only with an exact attached presentation mirror", () => {
    const { doc } = researchStashFixture();
    const note = researchMirroredNote(920100);
    const slot = note.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected mirror");
    const state = { ...authored(), enabled: false };
    note.attachedFootage!.clip.payload.youtubePresentation = state;
    const mirror = structuredClone(state);
    slot.payload.youtubePresentation = mirror;
    doc.activeDraft.blocks = [note];
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    mirror.frames[0]!.crop.x = 20;
    expectRejected(doc);
  });
  it("rejects a clip without transcript evidence, though an unresolved transcript clip may keep its page", () => {
    const { doc } = fixture();
    for (const [row, codes] of [[researchOccurrence(900600, false), []], [plainOccurrence(900600), ["RESEARCH_CLIP_INVALID"]]] as const) {
      Object.assign(row.payload, { youtubePresentation: presentation() });
      doc.activeDraft.blocks = [row];
      expect(validateScriptDocumentV2(doc).diagnostics.map(({ code }) => code)).toEqual(codes);
    }
  });
  it("rejects an ordinary non-Research clip owner", () => {
    const { doc, row } = fixture();
    delete row.researchClip;
    delete row.frameBinding;
    delete row.visualOnlyTiming.selectedSourceRange;
    expectRejected(doc);
  });
});

const t = (numerator: number, denominator = 1) => ({ numerator, denominator });
const evidence: ResearchWordEvidence = {
  transcriptVersionId: word(0).ref.transcriptVersionId, trackId: word(0).ref.trackId, trackVersion: 4,
  firstFrame: t(1), frameDuration: t(1, 24), frameCount: 96,
  words: [
    { tokenId: "token-0", segmentId: "cue-1", text: "repeat", startMs: 950, endMs: 1040 },
    { tokenId: "token-1", segmentId: "cue-2", text: "repeat", startMs: 1510, endMs: 1530 },
    { tokenId: "token-2", segmentId: "cue-2", text: "repeat", startMs: 1530, endMs: 1566 },
    { tokenId: "token-3", segmentId: "cue-3", text: "repeat", startMs: 3000, endMs: 3100 },
  ],
};
function timing(startFrame = 0, durationFrames = 96, offset = t(-1, 2)): Extract<ResearchPresentationTiming, {status: "word"}> {
  return { status: "word", sourceTrackRole: "original",
    sourceBasis: presentationTimeBase(evidence, offset, { startFrame, durationFrames }) };
}
function authored(n = 900000): YouTubePresentationV2 {
  const s = presentation(n);
  return { ...s, enabled: true, groups: s.groups.map(g => ({ ...g, boxes: [g.boxes[0]!] })) };
}
function ready(state: YouTubePresentationV2, basis = timing()) {
  const result = resolveYouTubePresentationV2(state, basis);
  if (result.status !== "ready") throw new Error(JSON.stringify(result));
  return result;
}
describe("exact source presentation resolver", () => {
  it("uses full logged holds and acoustic fade onsets on the player clock", () => {
    const s = authored();
    const result = ready(s);
    expect(result.input.use).toEqual({ startSeconds: 0.5, endSeconds: 4.5 });
    expect(result.input.frames[0]!.hold).toEqual({ startSeconds: 0.5, endSeconds: 1.03 });
    expect(result.input.groups[0]).toMatchObject({ onSeconds: 0.45, offSeconds: 1.03 });
    const shifted = ready(s, timing(0, 96, t(2, 3)));
    expect(shifted.input.frames[0]!.hold.startSeconds).toBeCloseTo(5 / 3, 12);
    expect(shifted.input.groups[0]!.onSeconds).toBeCloseTo(0.95 + 2 / 3, 12);
    expect(lookupWord(word(1), timing().sourceBasis)).toMatchObject({ ok: true, word: { ref: word(1).ref, playerOnset: t(101, 100) } });
    expect(lookupWord(word(2), timing().sourceBasis)).toMatchObject({ ok: true, word: { ref: word(2).ref, playerOnset: t(103, 100) } });
  });
  it("orders full authored labels including inactive frames, and restores without changing any saved state", () => {
    const s = authored();
    const later = { ...s.frames[0]!, id: researchId(900090), first: word(2), last: word(3), crop: { x: 30, y: 20, width: 700 } };
    s.frames.unshift(later);
    const full = ready(s);
    expect(full.frames.map(({ id, label, status }) => ({ id, label, status }))).toEqual([
      { id: s.frames[1]!.id, label: "A", status: "active" },
      { id: later.id, label: "B", status: "active" },
    ]);
    expect(full.input.frames[0]!.hold.endSeconds).toBe(4.5);
    const before = structuredClone(s);
    const trimmed = ready(s, timing(36, 24));
    expect(trimmed.frames.map(({ label, status }) => ({ label, status }))).toEqual([
      { label: "A", status: "inactive" }, { label: "B", status: "clipped" },
    ]);
    expect(trimmed.input.frames).toEqual(full.input.frames);
    expect(trimmed.input.groups).toEqual(full.input.groups);
    expect(ready(s)).toEqual(full);
    expect(s).toEqual(before);
  });
  it("keeps three uses independent, including disabled review and detached results", () => {
    const a = authored(), b = authored(900010), c = authored(900020);
    b.enabled = false;
    c.frames[0]!.first = word(2);
    c.frames[0]!.last = word(3);
    c.frames[0]!.crop.x = 20;
    const before = structuredClone([a, b, c]);
    const full = ready(a), trimmed = ready(c, timing(36, 24));
    expect(trimmed.frames[0]!.status).toBe("clipped");
    expect(adaptYouTubePresentationV2(b, { status: "cue_only" })).toEqual({ status: "off" });
    expect(adaptYouTubePresentationV2(undefined, timing())).toEqual({ status: "off" });
    expect(resolveYouTubePresentationV2(b, timing()).status).toBe("ready");
    const base = timing().sourceBasis;
    const found = lookupWord(word(0), base);
    if (!found.ok) throw new Error("Expected exact word");
    found.word.ref.tokenId = "changed";
    expect(base.holds[0]!.ref.tokenId).toBe("token-0");
    Object.assign(full.input.frames[0]!.crop, { x: 99 });
    Object.assign(full.input.groups[0]!.boxes[0]!, { x: 99 });
    expect([a, b, c]).toEqual(before);
  });
  it.each([
    ["missing", (s: YouTubePresentationV2) => { s.frames[0]!.last.ref.tokenId = "no-such-word"; }],
    ["version", (s: YouTubePresentationV2) => { s.frames[0]!.last.ref.trackVersion++; }],
    ["rewritten", (s: YouTubePresentationV2) => { s.frames[0]!.last.text = "new"; }],
    ["order", (s: YouTubePresentationV2) => { s.frames[0]!.last.ordinal = 3; }],
  ] as const)("does not retarget %s anchors by repeated text or ordinal", (reason, edit) => {
    const s = authored();
    edit(s);
    const before = structuredClone(s);
    expect(lookupWord(s.frames[0]!.last, timing().sourceBasis)).toEqual({ ok: false, reason });
    const result = adaptYouTubePresentationV2(s, timing());
    expect(result.status).toBe("review");
    if (result.status !== "review") throw new Error("Expected review issues");
    expect(result.issues).toContainEqual({ id: s.frames[0]!.id, edge: "last", reason });
    expect(result).not.toHaveProperty("input");
    expect(s).toEqual(before);
  });
  it("detects duplicated identity and refuses malformed unreferenced timing too", () => {
    const s = authored(), basis = timing();
    basis.sourceBasis.holds.push(structuredClone(basis.sourceBasis.holds[1]!));
    expect(lookupWord(word(1), basis.sourceBasis)).toEqual({ ok: false, reason: "ambiguous" });
    const result = resolveYouTubePresentationV2(s, basis);
    expect(result.status).toBe("review");
    if (result.status !== "review") throw new Error("Expected review issues");
    expect(result.issues).toContainEqual({ id: s.frames[0]!.id, edge: "last", reason: "ambiguous" });
    const broken = timing();
    broken.sourceBasis.holds[3]!.loggedHold.end.denominator = 0;
    expect(resolveYouTubePresentationV2(s, broken)).toMatchObject({ status: "review" });
    const badDuration = timing();
    badDuration.sourceBasis.duration.numerator++;
    expect(resolveYouTubePresentationV2(s, badDuration)).toMatchObject({ status: "review" });
  });
  it("refuses reversed or overlapping holds, negative fades and invalid durations even while off", () => {
    for (const corrupt of [
      (s: YouTubePresentationV2) => { s.frames[0]!.first = word(2); },
      (s: YouTubePresentationV2) => { s.frames.push({ ...s.frames[0]!, id: researchId(900090), first: word(1), last: word(2) }); },
      (s: YouTubePresentationV2) => { s.groups[0]!.on = word(3); },
      (s: YouTubePresentationV2) => { s.groups[0]!.fadeInSeconds = 0; },
      (s: YouTubePresentationV2) => { s.groups[0]!.fadeOutSeconds = NaN; },
    ]) {
      const s = authored();
      s.enabled = false;
      corrupt(s);
      const before = structuredClone(s);
      expect(resolveYouTubePresentationV2(s, timing()).status).toBe("review");
      expect(s).toEqual(before);
    }
    expect(resolveYouTubePresentationV2(authored(), timing(0, 96, t(-1))).status).toBe("review");
    const broken = timing();
    broken.sourceBasis.holds[1]!.loggedHold.end = broken.sourceBasis.holds[1]!.loggedHold.start;
    expect(resolveYouTubePresentationV2(authored(), broken).status).toBe("review");
  });
  it("does not promote cue-only or needs-choice evidence to a playable shot", () => {
    const s = authored();
    for (const basis of [
      { status: "cue_only" },
      { status: "unavailable", reason: "missing_clock" },
      { ...timing(), status: "needs_choice", reason: "narrated_placement" },
    ] satisfies ResearchPresentationTiming[]) {
      expect(adaptYouTubePresentationV2(s, basis)).toEqual({ status: "unavailable", timingStatus: basis.status });
    }
  });
  it("keeps fades on source time through trim, supports same-word off and absent off", () => {
    const s = authored();
    s.groups[0]!.on = word(1);
    s.groups[0]!.off = word(2);
    const full = ready(s);
    const trim = ready(s, timing(13, 4));
    expect(trim.groups[0]!.status).toBe("clipped");
    const at = trim.input.use.startSeconds;
    expect(evaluateYouTubePresentation(trim.input, at).groups[0]!.opacity)
      .toBe(evaluateYouTubePresentation(full.input, at).groups[0]!.opacity);
    expect(evaluateYouTubePresentation(trim.input, at).groups[0]!.opacity).toBeGreaterThan(0);
    s.groups[0]!.off = word(1);
    expect(ready(s).groups[0]!.status).toBe("inactive");
    delete s.groups[0]!.off;
    expect(ready(s).input.groups[0]).not.toHaveProperty("offSeconds");
  });
});

function gesture(doc: ScriptDocumentV2, rowId: string, payloadId: string,
  edit: YouTubePresentationCommandV2["edit"]): YouTubePresentationCommandV2 {
  const owner = findYouTubePresentationOwnerV2(doc, rowId, payloadId)!;
  return { kind: "edit_youtube_presentation", rowId, payloadId, expectedRowVersion: owner.row.version,
    expectedSequenceVersion: owner.sequence?.version ?? null, expectedSlotVersion: owner.slot?.version ?? null, edit };
}
function proof(doc: ScriptDocumentV2, cmd: YouTubePresentationCommandV2): TrustedYouTubePresentationV2 {
  const owner = findYouTubePresentationOwnerV2(doc, cmd.rowId, cmd.payloadId)!;
  const range = owner.selectedSourceRange!;
  const { capture, template } = authored();
  return { documentId: doc.id, rowEditRevision: doc.rowEditRevision ?? 0, rowId: cmd.rowId, payloadId: cmd.payloadId,
    rowVersion: cmd.expectedRowVersion, sequenceVersion: cmd.expectedSequenceVersion, slotVersion: cmd.expectedSlotVersion,
    researchClip: structuredClone(owner.researchClip), frameBinding: structuredClone(owner.frameBinding!),
    selectedSourceRange: structuredClone(range), capture, template, timing: timing(range.startFrame, range.durationFrames) };
}
const applyGesture = (doc: ScriptDocumentV2, cmd: YouTubePresentationCommandV2, trusted?: TrustedYouTubePresentationV2) =>
  applyRowEditV2(doc, doc.rowEditRevision ?? 0, cmd, undefined, undefined, [], undefined, undefined, undefined, trusted);

describe("atomic presentation gestures", () => {
  it("enables three independent placements, edits one gesture each and preserves disabled state on reload", () => {
    const { doc } = researchStashFixture();
    const rows = [researchOccurrence(950100), researchOccurrence(950200), researchOccurrence(950300)];
    doc.activeDraft.blocks = rows;
    const session = createRowEditSessionV2(doc);
    for (const [index, row] of rows.entries()) {
      const enable = gesture(session.document, row.id, row.payload.payloadId, { kind: "set_enabled", enabled: true });
      expect(session.apply(enable, session.revision, undefined, proof(session.document, enable)).ok).toBe(true);
      const { frames, groups } = authored(960000 + index * 10);
      frames[0]!.crop.x = index * 30;
      const edit = gesture(session.document, row.id, row.payload.payloadId, { kind: "set_authored", frames, groups });
      const prior = session.document;
      expect(session.apply(edit, session.revision, undefined, proof(prior, edit)).ok).toBe(true);
      expect(session.undoDepth).toBe(index * 2 + 2);
      const after = session.document;
      expect(session.undo().ok).toBe(true);
      expect(session.document.activeDraft).toEqual(prior.activeDraft);
      expect(session.redo().ok).toBe(true);
      expect(session.document.activeDraft).toEqual(after.activeDraft);
    }
    const second = rows[1]!;
    const before = session.document;
    const disable = gesture(before, second.id, second.payload.payloadId, { kind: "set_enabled", enabled: false });
    expect(session.apply(disable).ok).toBe(true);
    const owner = findYouTubePresentationOwnerV2(session.document, second.id, second.payload.payloadId)!;
    expect(owner.payload.youtubePresentation).toEqual({
      ...findYouTubePresentationOwnerV2(before, second.id, second.payload.payloadId)!.payload.youtubePresentation, enabled: false });
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(session.document))).toEqual({ ok: true, document: session.document });
  });
  it("enables an untimed default camera but rejects authored word cues without timing", () => {
    const { doc } = researchStashFixture();
    const row = researchOccurrence(950100);
    doc.activeDraft.blocks = [row];
    const session = createRowEditSessionV2(doc);
    const enable = gesture(session.document, row.id, row.payload.payloadId, { kind: "set_enabled", enabled: true });
    for (const reason of ["unbound_range", "invalid_range"] as const) {
      expect(session.apply(enable, session.revision, undefined, {
        ...proof(session.document, enable), timing: { status: "unavailable", reason },
      }).ok).toBe(false);
    }
    const timing = { status: "cue_only" } as const;
    expect(session.apply(enable, session.revision, undefined, { ...proof(session.document, enable), timing }).ok).toBe(true);
    const saved = findYouTubePresentationOwnerV2(session.document, row.id, row.payload.payloadId)!;
    expect(saved.payload.youtubePresentation).toMatchObject({ enabled: true, frames: [], groups: [] });
    const { frames, groups } = authored();
    const edit = gesture(session.document, row.id, row.payload.payloadId, { kind: "set_authored", frames, groups });
    expect(session.apply(edit, session.revision, undefined, { ...proof(session.document, edit), timing }).ok).toBe(false);
  });
  it("records the measured player on enable, and corrects or resets it as one Undo entry each", () => {
    const { doc } = researchStashFixture();
    const row = researchOccurrence(950100);
    doc.activeDraft.blocks = [row];
    const session = createRowEditSessionV2(doc);
    const payloadId = row.payload.payloadId;
    const saved = () => findYouTubePresentationOwnerV2(session.document, row.id, payloadId)!.payload.youtubePresentation!;
    const revisionId = authored().capture.revisionId;
    const measured = { revisionId, x: 0, y: 112, width: 1280, height: 960 };
    const run = (edit: YouTubePresentationCommandV2["edit"], extra: Partial<TrustedYouTubePresentationV2> = {}) => {
      const command = gesture(session.document, row.id, payloadId, edit);
      expect(validYouTubePresentationCommandV2(command)).toBe(true);
      return session.apply(command, session.revision, undefined, { ...proof(session.document, command), ...extra });
    };
    expect(run({ kind: "set_enabled", enabled: true }, { measuredPlayer: { ...measured, revisionId: researchId(999999) } }).ok).toBe(false);
    const measuredComment = { revisionId, x: 32, y: 1750, width: 1200, height: 324, textRight: 968 };
    expect(run({ kind: "set_enabled", enabled: true }, { measuredComment: { ...measuredComment, revisionId: researchId(999999) } }).ok).toBe(false);
    expect(run({ kind: "set_enabled", enabled: true }, { measuredPlayer: measured, measuredComment }).ok).toBe(true);
    expect(saved().player).toEqual({ measured });
    expect(saved().topComment).toEqual(measuredComment);
    const rect = { x: 0, y: 200, width: 1280, height: 720 };
    expect(run({ kind: "set_player", rect }).ok).toBe(true);
    expect(saved().player).toEqual({ measured, correction: { revisionId, ...rect } });
    expect(session.undoDepth).toBe(2);
    expect(session.undo().ok).toBe(true);
    expect(saved().player).toEqual({ measured });
    expect(session.redo().ok).toBe(true);
    expect(run({ kind: "set_player", rect: { ...rect, y: 2500 } }).ok).toBe(false);
    expect(run({ kind: "set_player", rect: null }).ok).toBe(true);
    expect(saved().player).toEqual({ measured });
    expect(run({ kind: "set_player", rect: null }).ok).toBe(false);
    expect(session.undoDepth).toBe(3);
  });
  it("keeps the page and its player when the row's framing and overlay words are edited", () => {
    const { doc, row, slot } = boundPrimaryFixture();
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual");
    const { revisionId } = authored().capture;
    const rect = { revisionId, x: 0, y: 112, width: 1280, height: 720 };
    const page = { ...presentation(), enabled: true, player: { measured: rect, correction: { ...rect, y: 200 } } };
    Object.assign(slot.payload, { youtubePresentation: page });
    // On Camera for "Look closer", then the clip and a lower picture over "here now".
    row.text = "Look closer here now";
    row.tokens = ["Look", "closer", "here", "now"].map((value, index) => {
      const startOffset = [0, 5, 12, 17][index]!;
      return { id: researchId(850101 + index * 1000), value, startOffset, endOffset: startOffset + value.length, spoken: true };
    });
    const anchor = <A extends "before" | "after">(index: number, affinity: A) => ({ blockId: row.id, tokenId: row.tokens[index]!.id,
      affinity, quotedWord: row.tokens[index]!.value, anchorVersion: row.version });
    row.primaryVisualSequence!.slots = [{ id: researchId(851000), kind: "content", version: 1, relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval" },
    { ...slot, relation: { kind: "sequential" }, boundaryBefore: { kind: "spoken_word", anchor: anchor(2, "before") } }];
    row.overlayEvents = [{ id: researchId(852000), version: 1, payload: { kind: "visual", payloadId: researchId(852001),
      pictureKind: "intentional_placeholder", source: { kind: "intentional_placeholder", text: "Map" }, sourceUsage: null,
      audioPolicy: "mute", framingPolicy: "contain" }, timing: { kind: "timed", start: { kind: "word", anchor: anchor(2, "before") },
      end: { kind: "audible_word_end", anchor: anchor(3, "after") } } }];
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);

    const framed = applyVisualSequenceEditV2(doc, row.primaryVisualSequence!.version, { kind: "set_on_camera_framing_range",
      blockId: row.id, startTokenId: row.tokens[1]!.id, endTokenId: row.tokens[3]!.id, framing: "tight" });
    expect(framed.ok, JSON.stringify(framed.diagnostics)).toBe(true);
    const typed = applyRowEditV2(framed.document, framed.document.rowEditRevision ?? 0, { kind: "edit_narration_text",
      rowId: row.id, startOffset: 12, endOffset: 16, insertedText: "there", editId: researchId(853000) });
    expect(typed.ok, JSON.stringify(typed.diagnostics)).toBe(true);

    const saved = typed.document.activeDraft.blocks[0]!;
    if (saved.type !== "narration") throw new Error("Expected narration");
    const slots = saved.primaryVisualSequence!.slots;
    expect(slots.map((item) => item.kind === "content" && item.payload.kind === "on_camera" ? item.payload.framing : "clip"))
      .toEqual(["wide", "tight", "clip"]);
    expect(slots.at(-1)).toMatchObject({ boundaryBefore: { anchor: { quotedWord: "there" } } });
    expect(saved.overlayEvents[0]!.timing).toMatchObject({ start: { anchor: { quotedWord: "there" } }, end: { anchor: { quotedWord: "now" } } });
    expect(findYouTubePresentationOwnerV2(typed.document, row.id, slot.payload.payloadId)?.payload)
      .toEqual({ ...slot.payload, youtubePresentation: page });
    expect(validateScriptDocumentV2(typed.document).diagnostics).toEqual([]);
  });
  it("keeps the measurement and capture revision out of client player edits", () => {
    const { doc, row } = fixture();
    const base = gesture(doc, row.id, row.payload.payloadId, { kind: "set_player", rect: { x: 0, y: 0, width: 640, height: 360 } });
    expect(validYouTubePresentationCommandV2(base)).toBe(true);
    for (const edit of [
      { kind: "set_player" }, { kind: "set_player", rect: { x: 0, y: 0, width: 640 } },
      { kind: "set_player", rect: { x: 0, y: 0, width: 640, height: 360, revisionId: researchId(1) } },
      { kind: "set_player", rect: { x: "0", y: 0, width: 640, height: 360 } },
      { kind: "set_player", rect: null, measured: null },
    ]) expect(validYouTubePresentationCommandV2({ ...base, edit })).toBe(false);
  });
  it("refuses stale occurrence, wrong evidence, wrong pin and malformed or unresolved candidates without history", () => {
    const { doc, row } = fixture();
    const { frames, groups } = authored();
    frames[0]!.crop.x = 10;
    const cmd = gesture(doc, row.id, row.payload.payloadId, { kind: "set_authored", frames, groups });
    const trusted = proof(doc, cmd);
    const before = structuredClone(doc);
    for (const [command, evidence] of [
      [cmd, undefined],
      [{ ...cmd, expectedRowVersion: cmd.expectedRowVersion + 1 }, trusted],
      [cmd, { ...trusted, rowEditRevision: 1 }],
      [cmd, { ...trusted, selectedSourceRange: { startFrame: 25, durationFrames: 35 } }],
      [cmd, { ...trusted, capture: { ...trusted.capture, revisionId: researchId(999999) } }],
      [cmd, { ...trusted, timing: { status: "cue_only" } }],
      [{ ...cmd, edit: { kind: "set_authored", frames: [{ ...frames[0]!, crop: { x: 1280, y: 0, width: 640 } }], groups } }, trusted],
      [{ ...cmd, edit: { kind: "set_authored", frames: [{ ...frames[0]!, last: { ...word(1), ref: { ...word(1).ref, tokenId: "missing" } } }], groups } }, trusted],
    ] as [YouTubePresentationCommandV2, TrustedYouTubePresentationV2 | undefined][]) {
      const result = applyGesture(doc, command, evidence);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(false);
      expect(result.document).toBe(doc);
      expect(doc).toEqual(before);
    }
    expect(validYouTubePresentationCommandV2({ ...cmd, timing: trusted.timing })).toBe(false);
    const session = createRowEditSessionV2(doc);
    expect(session.apply(cmd).ok).toBe(false);
    expect(session.undoDepth).toBe(0);
  });
  it.each<ResearchPresentationTiming>([{ status: "unavailable", reason: "missing_clock" }, { status: "cue_only" }])(
    "saves the default camera without word timing, but nothing anchored to a word: %o", untimed => {
      const { doc } = researchStashFixture();
      const row = researchOccurrence(950100);
      doc.activeDraft.blocks = [row];
      const session = createRowEditSessionV2(doc);
      const payloadId = row.payload.payloadId;
      const run = (edit: YouTubePresentationCommandV2["edit"], evidence: ResearchPresentationTiming) => {
        const command = gesture(session.document, row.id, payloadId, edit);
        return session.apply(command, session.revision, undefined, { ...proof(session.document, command), timing: evidence });
      };
      const saved = () => findYouTubePresentationOwnerV2(session.document, row.id, payloadId)!.payload.youtubePresentation;
      expect(run({ kind: "set_enabled", enabled: true }, untimed).ok).toBe(true);
      expect(saved()).toMatchObject({ enabled: true, frames: [], groups: [] });
      expect(run({ kind: "set_player", rect: { x: 0, y: 200, width: 1280, height: 720 } }, untimed).ok).toBe(true);
      const { frames, groups } = authored();
      for (const edit of [{ frames, groups: [] }, { frames: [], groups }]) {
        expect(run({ kind: "set_authored", ...edit }, untimed).ok).toBe(false);
      }
      expect(saved()).toMatchObject({ frames: [], groups: [] });
      expect(run({ kind: "set_authored", frames, groups }, timing(24, 36)).ok).toBe(true);
      expect(run({ kind: "set_enabled", enabled: false }, untimed).ok).toBe(true);
      expect(run({ kind: "set_enabled", enabled: true }, untimed).ok).toBe(false);
    });
  it("retains presentation through trim and restore, without changing the authored IDs or anchors", () => {
    const { doc, row, state } = fixture();
    const trimmed = applyRowEditV2(doc, 0, { kind: "trim_research_clip", clipRowId: row.id, edge: "range", startFrame: 36, endFrame: 60 });
    expect(trimmed.ok).toBe(true);
    const restored = applyRowEditV2(trimmed.document, 1, { kind: "trim_research_clip", clipRowId: row.id, edge: "range", startFrame: 24, endFrame: 60 });
    expect(restored.ok).toBe(true);
    const owner = findYouTubePresentationOwnerV2(restored.document, row.id, row.payload.payloadId)!;
    expect(owner.payload.youtubePresentation).toEqual(state);
    expect(owner.selectedSourceRange).toEqual(row.visualOnlyTiming.selectedSourceRange);
  });
});
