import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createRowEditSessionV2, deserializeAuthoringDocumentV2, projectPrimarySequenceV2,
  serializeAuthoringDocumentV2 } from "../src/authoring-v2.js";
import { compileTimelineV2, resolveMediaRequirementsV2 } from "../src/compiler-core-v2.js";
import type { VisualSequenceEditCommandV2 } from "../src/authoring-v2.js";
import type { CompilerDependenciesV2, NarrationBlockV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const digest = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../../../${name}`, import.meta.url), "utf8")) as T;
const rowOf = (doc: ScriptDocumentV2) => doc.activeDraft.blocks[0] as NarrationBlockV2;
const fixture = () => read<{ document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 }>(
  "tests/data/authoring_v2/issue_173/compiler/narrated-image-still-holds.input.golden.json");
const stills = [
  { slot: id(16), media: id(8), start: 0, end: 108 },
  { slot: id(100), media: id(101), start: 108, end: 197 },
  { slot: id(110), media: id(8), start: 197, end: 0 },
];
const footage = { slot: id(120), media: id(121), start: 12, end: 16 };
const ratio = (n: number, d: number) => {
  const gcd = (a: number, b: number): number => b === 0 ? a : gcd(b, a % b);
  const g = gcd(n, d);
  return { numerator: n / g, denominator: d / g };
};

function savedScript() {
  const { document } = fixture();
  const seed = read<{ script: { rows: { id: string; words: string }[] } }>("design/fidelity/seed/harbor-lights.json");
  const text = seed.script.rows.find(row => row.id === "s01")!.words;
  const row = rowOf(document);
  row.overlayEvents = [];
  const session = createRowEditSessionV2(document);
  const edit = session.apply({ kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: row.text.length,
    insertedText: text, editId: id(500) });
  expect(edit.ok, JSON.stringify(edit.diagnostics)).toBe(true);
  const tokens = rowOf(session.document).tokens;
  expect(tokens.length).toBeGreaterThan(197);
  expect(tokens[0]!.value).toBe("When");
  const act = (command: VisualSequenceEditCommandV2) => {
    const result = session.applyVisualEdit(command);
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  };
  const place = (slot: string, media: string, start: number, end: number, isClip = false) => {
    act({ kind: "add_visual_on_selection", blockId: row.id, slotId: slot, payloadId: id(Number.parseInt(slot.slice(-12), 16) + 2),
      startTokenId: tokens[start]!.id, endTokenId: tokens[end - 1]!.id, visualType: "need_to_find" });
    act({ kind: "change_visual_type", blockId: row.id, slotId: slot,
      to: isClip ? { type: "footage", source: { kind: "media_reference", mediaReferenceId: media }, sourceInFrame: 30 }
        : { type: "still_image", source: { kind: "media_reference", mediaReferenceId: media } } });
  };
  place(stills[1]!.slot, stills[1]!.media, 108, tokens.length);
  place(stills[2]!.slot, stills[2]!.media, 197, tokens.length);
  place(footage.slot, footage.media, 12, 16, true);
  const reload = () => {
    const result = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(session.document));
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.document).toEqual(session.document);
    return result.document;
  };
  const reselect = (start: number, end: number) => act({ kind: "set_visual_range", blockId: row.id, slotId: footage.slot,
    startTokenId: tokens[start]!.id, endTokenId: tokens[end - 1]!.id });
  return { session, reload, reselect, tokens };
}

// Independent oracle: every spoken token takes exactly 1/4 second, stills
// are one-frame prepared holds, and the footage starts at logical source frame 30.
// A root stays underneath its cutaway; only the child is visible over that span.
const defaultRate = ratio(24, 1);
const frameAt = (word: number, rate: typeof defaultRate) => Math.ceil(word * rate.numerator / (4 * rate.denominator));

function dependencies(doc: ScriptDocumentV2, clipStart: number, clipEnd: number, rate = defaultRate) {
  const clipFrames = frameAt(clipEnd, rate) - frameAt(clipStart, rate);
  const { dependencies: deps } = fixture();
  const row = rowOf(doc);
  const map = deps.narrationTimingMaps[0]!;
  map.blockRevision = row.version;
  map.textHash = deps.document.textHash = digest(row.text);
  map.timingHash = digest("Harbor Lights deterministic quarter-second word clock");
  map.audio!.timingHash = map.timingHash;
  map.audio!.durationSamples = row.tokens.length * 12_000;
  const timed = row.tokens.map((token, index) => ({
    tokenId: token.id, startOffset: token.startOffset, endOffset: token.endOffset, quotedText: token.value,
    startTime: ratio(index, 4), audibleEnd: ratio(index + 1, 4), endBasis: "evidenced_audible_end" as const,
  }));
  map.tokens = [timed[0]!, ...timed.slice(1)];
  deps.timeline.frameRate = rate;
  deps.timeline.durationFrames = frameAt(row.tokens.length, rate);
  const overlayIndex = deps.tracks.findIndex(track => track.id === "video-overlay");
  if (overlayIndex >= 0) deps.tracks.splice(overlayIndex, 1);
  deps.roles.overlayTrackIds = [];
  deps.tracks.find(track => track.id === "placeholder")!.index = 3;
  deps.tracks.find(track => track.id === "presenter")!.index = 4;
  deps.tracks.find(track => track.id === "markers")!.index = 5;
  deps.tracks.push({ id: "video-child", kind: "video", index: 2, name: "Cutaways" });
  deps.roles.childTrackIds = ["video-child"];
  const baseDescriptor = deps.occurrenceResolutions[0]!;
  const baseBinding = deps.preparedMedia[0]!;
  deps.occurrenceResolutions = [];
  deps.preparedMedia = [];
  for (const slot of row.primaryVisualSequence!.slots) {
    if (slot.kind !== "content" || slot.payload.kind !== "visual" || slot.payload.source.kind !== "media_reference") continue;
    const isClip = slot.id === footage.slot;
    const media = slot.payload.source.mediaReferenceId;
    const descriptor = structuredClone(baseDescriptor);
    descriptor.owner = { kind: "primary_slot", sequenceId: row.primaryVisualSequence!.id, slotId: slot.id };
    descriptor.payloadId = slot.payload.payloadId;
    descriptor.mediaReferenceId = media;
    descriptor.sourceSnapshot.contentHash = digest(media);
    descriptor.occurrenceSourceInFrame = isClip ? 30 : 0;
    descriptor.preparedMediaRequirementKey = `prep:${slot.id}`;
    const binding = structuredClone(baseBinding);
    binding.requirementKey = descriptor.preparedMediaRequirementKey;
    binding.originalSource.mediaReferenceId = media;
    binding.originalSource.contentHash = descriptor.sourceSnapshot.contentHash;
    binding.requestedRange.sourceInFrame = descriptor.occurrenceSourceInFrame;
    binding.requestedRange.duration = isClip ? ratio(clipFrames * rate.denominator, rate.numerator) : ratio(1, 30);
    binding.timeMapping.sourceOrigin = ratio(descriptor.occurrenceSourceInFrame, 30);
    binding.targetRate = rate;
    binding.timeMapping.deliveredRate = rate;
    binding.verification.decodedFrameRate = rate;
    binding.verification.videoTimeBase = ratio(rate.denominator, rate.numerator);
    binding.verification.decodedFrameCount = isClip ? clipFrames : 1;
    binding.verification.deliveredHash = digest(slot.id);
    binding.derivation = { ...binding.derivation!, sourceHash: binding.originalSource.contentHash,
      outputHash: binding.verification.deliveredHash, commandHash: digest(`prepare ${slot.id}`) };
    binding.artifactLocator = `prepared/${slot.id}.mov`;
    deps.occurrenceResolutions.push(descriptor);
    deps.preparedMedia.push(binding);
  }
  return deps;
}

function check(doc: ScriptDocumentV2, start: number, end: number, rate = defaultRate) {
  const frame = (word: number) => frameAt(word, rate);
  const clipFrames = frame(end) - frame(start);
  const row = rowOf(doc);
  const cards = projectPrimarySequenceV2(doc).rows[0]!.cards.filter(card => card.kind !== "unattached_visual");
  expect(cards.map(card => [card.slotId, card.startTokenIndex, card.endTokenIndexExclusive])).toEqual([
    [stills[0]!.slot, 0, start], [footage.slot, start, end], [stills[0]!.slot, end, 108],
    [stills[1]!.slot, 108, 197], [stills[2]!.slot, 197, row.tokens.length],
  ]);
  const deps = dependencies(doc, start, end, rate);
  const plan = resolveMediaRequirementsV2(doc, { timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults,
    sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate });
  if (!plan.ok) throw new Error(JSON.stringify(plan.diagnostics));
  expect(plan.durationFrames).toBe(frame(row.tokens.length));
  const expected = [
    [stills[0]!.media, 0, frame(108), 0, 1], [footage.media, frame(start), frame(end), 30, 30 + Math.ceil(clipFrames * 30 * rate.denominator / rate.numerator)],
    [stills[1]!.media, frame(108), frame(197), 0, 1], [stills[2]!.media, frame(197), frame(row.tokens.length), 0, 1],
  ];
  expect(plan.requirements.map(item => [item.mediaReferenceId, item.recordRange.startFrame, item.recordRange.endFrame,
    item.requiredSourceRange.startFrame, item.requiredSourceRange.endFrame]).sort((a, b) => Number(a[1]) - Number(b[1]))).toEqual(expected);
  const compiled = compileTimelineV2(doc, deps);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
  expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
  const events = compiled.manifest.events.filter(event => event.kind === "primary_visual");
  expect(events.map(event => [event.provenance.slotId, event.recordRange.startFrame, event.recordRange.endFrame,
    event.sourceRange?.startFrame, event.sourceRange?.endFrame]).sort((a, b) => Number(a[1]) - Number(b[1]))).toEqual([
    [stills[0]!.slot, 0, frame(108), 0, 1], [footage.slot, frame(start), frame(end), 0, clipFrames],
    [stills[1]!.slot, frame(108), frame(197), 0, 1], [stills[2]!.slot, frame(197), frame(row.tokens.length), 0, 1],
  ]);
  const root = events.find(event => event.provenance.slotId === stills[0]!.slot)!;
  const child = events.find(event => event.provenance.slotId === footage.slot)!;
  expect(root.trackId).toBe("video-root");
  expect(child.trackId).toBe("video-child");
  expect(child.sourceTimeMapping?.sourceOrigin).toEqual({ numerator: 1, denominator: 1 });
  expect(compiled.manifest.composition.returns).toEqual([
    expect.objectContaining({ rootEventId: root.eventId, recordFrame: frame(end), emitsNewSourceEvent: false }),
  ]);
  return deps;
}

describe("#1858 Harbor Lights saved visual ranges", () => {
  it("compiles the edited s01 still / footage / return / following stills and Undo from saved wire data", () => {
    const { session, reload, reselect } = savedScript();
    check(reload(), 12, 16);
    reselect(20, 24);
    check(reload(), 20, 24);
    expect(session.undo().ok).toBe(true);
    check(reload(), 12, 16);
  });

  it.each([ratio(24, 1), ratio(25, 1), ratio(30, 1), ratio(24000, 1001)])(
    "preserves one-word cutaways and rounds at $numerator/$denominator fps", rate => {
      const { reload, reselect } = savedScript();
      check(reload(), 12, 16, rate);
      reselect(20, 21);
      check(reload(), 20, 21, rate);
    },
  );

  it("refuses missing footage and stale ranges, then accepts the same saved document on retry", () => {
    const { reload, session, tokens } = savedScript();
    const doc = reload();
    const deps = check(doc, 12, 16);
    const missing = structuredClone(deps);
    missing.occurrenceResolutions = missing.occurrenceResolutions.filter(item => item.mediaReferenceId !== footage.media);
    const result = resolveMediaRequirementsV2(doc, { timing: missing.narrationTimingMaps, defaults: missing.authoringDefaults,
      sourceDescriptors: missing.occurrenceResolutions, frameRate: missing.timeline.frameRate });
    expect(result).toMatchObject({ ok: false, diagnostics: [expect.objectContaining({ code: "MISSING_OCCURRENCE_BINDING" })] });
    const before = session.document;
    const refused = session.applyVisualEdit({ kind: "set_visual_range", blockId: rowOf(doc).id, slotId: footage.slot,
      startTokenId: tokens[16]!.id, endTokenId: tokens[12]!.id });
    expect(refused.ok).toBe(false);
    expect(session.document).toEqual(before);
    check(reload(), 12, 16);
  });
});
