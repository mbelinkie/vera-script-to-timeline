import type { ContentSlot, NarratedVisualPayloadV2, NarrationBlockV2, ScriptDocumentV2, StandaloneVisualPayloadV2, SupportingItemV2, VisualOnlyBlockV2, VisualOnlyTimingV2, WordInpointAnchor } from "../../src/generated/contracts-v2.js";

export type IdFactory = () => string;
export function prng(seed: number): (max: number) => number {
  let state = (seed >>> 0) || 0x5eeda109;
  return (max) => {
    if (!Number.isSafeInteger(max) || max < 1) throw new Error("invalid PRNG bound");
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % max;
  };
}
export function freshIds(start = 0): IdFactory {
  let next = start;
  return () => `00000000-0000-4000-8000-${(++next).toString(16).padStart(12, "0")}`;
}
export function documentSize(seed: number, pick: ReturnType<typeof prng>): number {
  if (seed % 97 === 0) return 600;
  if (seed % 17 === 0) return 1;
  if (seed % 19 === 0) return 2;
  if (seed % 101 === 0) return 1 + pick(600);
  return 1 + pick(12);
}

/** Adapted from rowOf in row-split-join-v2.test.ts: exact UTF-16 text slices. */
export function narration(id: IdFactory, text: string, orderKey: string,
  payload: ContentSlot["payload"] = { kind: "on_camera", presenterChoiceId: null }): NarrationBlockV2 {
  const rowId = id();
  const tokens: NarrationBlockV2["tokens"] = [];
  let inDirection = false;
  for (const match of text.matchAll(/\[|\]|[^\s[\]]+/gu)) {
    if (match[0] === "[") inDirection = true;
    else if (match[0] === "]") inDirection = false;
    else tokens.push({ id: id(), value: match[0], startOffset: match.index, endOffset: match.index + match[0].length,
      ...(inDirection ? { spoken: false } : {}) });
  }
  return {
    type: "narration", id: rowId, orderKey, text, tokens,
    primaryVisualSequence: { id: id(), version: 1, slots: [{
      id: id(), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload, playoutPolicy: "match_structural_interval", version: 1,
    }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  };
}

/** Adapted from documentOf in row-split-join-v2.test.ts. */
export function documentOf(id: IdFactory, blocks: ScriptDocumentV2["activeDraft"]["blocks"]): ScriptDocumentV2 {
  return {
    schemaVersion: "script-document/v2", id: id(), projectId: id(), title: "Generated script",
    activeDraft: { blocks, supportingItems: [] }, ideaOutline: [], extras: [], liveHeadSequence: 0,
    liveStateVector: "", liveContentHash: `sha256:${"a".repeat(64)}`,
  };
}
/** The seven valid picture/source pairs for narrated visuals (capture has two). */
export function visual(id: IdFactory, variant: number): NarratedVisualPayloadV2 {
  const base = { kind: "visual" as const, payloadId: id(), audioPolicy: "mute" as const,
    sourceUsage: null, framingPolicy: "contain" as const };
  switch (variant % 7) {
    case 0: return { ...base, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: id() },
      sourceUsage: { sourceInFrame: variant }, selectedSourceRange: { startFrame: variant, durationFrames: 48 },
      displayName: "Footage — synthetic", audioPolicy: "quiet", framingPolicy: "cover" };
    case 1: return { ...base, pictureKind: "image", source: { kind: "media_reference", mediaReferenceId: id() },
      imageMotion: { mode: "none" }, displayName: "Still 🖼️" };
    case 2: return { ...base, pictureKind: "capture", source: { kind: "capture_revision", captureId: id(), revisionId: id() } };
    case 3: return { ...base, pictureKind: "capture", source: { kind: "url", url: "https://example.invalid/page?q=one%20two" } };
    case 4: return { ...base, pictureKind: "graphic", source: { kind: "graphic_revision", graphicId: id(), revisionId: id() } };
    case 5: return { ...base, pictureKind: "unresolved_visual", source: { kind: "unresolved_visual", description: "Find footage", wantedPictureKind: "clip" } };
    default: return { ...base, pictureKind: "intentional_placeholder", source: { kind: "intentional_placeholder", text: "Placeholder\nwith detail" } };
  }
}

export function wordAnchor(row: NarrationBlockV2, index: number): WordInpointAnchor {
  const token = row.tokens.filter((candidate) => candidate.spoken !== false)[index];
  if (!token) throw new Error(`Missing spoken word ${index} in ${row.id}`);
  return { blockId: row.id, tokenId: token.id, affinity: "before", quotedWord: token.value, anchorVersion: row.version };
}

function anchoredSlot(id: IdFactory, row: NarrationBlockV2, at: number, payload: ContentSlot["payload"],
  relation: ContentSlot["relation"] = { kind: "sequential" }): ContentSlot {
  return { id: id(), kind: "content", relation, boundaryBefore: { kind: "spoken_word", anchor: wordAnchor(row, at) },
    payload, playoutPolicy: "match_structural_interval", version: 1 };
}

function standalonePicture(id: IdFactory, variant: number): { payload: StandaloneVisualPayloadV2; visualOnlyTiming: VisualOnlyTimingV2 } {
  if (variant % 8 === 7) return {
    payload: { kind: "visual", payloadId: id(), pictureKind: "wall_of_text",
      source: { kind: "wall_of_text", text: "  First paragraph\r\n\r\n世界 📝\n  " }, audioPolicy: "mute" },
    visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
  };
  const picture = visual(id, variant % 8);
  return {
    payload: { kind: "visual", payloadId: picture.payloadId, pictureKind: picture.pictureKind, source: picture.source,
      audioPolicy: picture.pictureKind === "clip" ? "full" : "mute", framingPolicy: "contain" },
    visualOnlyTiming: picture.pictureKind === "clip"
      ? { kind: "visual_only", selectedSourceRange: { startFrame: variant, durationFrames: 48 } }
      : { kind: "visual_only", durationOverrideMs: 1000 + variant * 10 },
  };
}

export function standalone(id: IdFactory, orderKey: string, variant: number): VisualOnlyBlockV2 {
  return { type: "visual_only", id: id(), orderKey, version: 1, ...standalonePicture(id, variant) };
}

/** A real word-bound supporting item, adapted from stash-edits-v2.test.ts. */
export function citation(id: IdFactory, row: NarrationBlockV2): SupportingItemV2 {
  const anchor = { kind: "word" as const, anchor: wordAnchor(row, 0) };
  return { id: id(), version: 1, orderKey: "citation", role: "citation", content: "Keep this citation\nexactly.",
    placement: { kind: "point", anchor }, displayAttachment: anchor };
}

function generatedRow(id: IdFactory, pick: ReturnType<typeof prng>, seed: number, index: number): ScriptDocumentV2["activeDraft"]["blocks"][number] {
  // Stratify rare shapes instead of hoping independent random choices hit
  // every union arm. Text, row count, variants and authored details still vary.
  const variant = (seed + index) % 26;
  const orderKey = `row-${index.toString().padStart(4, "0")}`;
  if (variant === 15) return { type: "section", id: id(), orderKey, title: `Section ${seed}`, version: 1 };
  if (variant === 16) return { type: "direction", id: id(), orderKey, text: "Legacy direction", buildBehavior: pick(2) ? "timeline_marker" : "none", version: 1 };
  if (variant === 17) return { type: "note_draft", id: id(), orderKey, text: "Excluded note", state: "excluded", version: 1 };
  if (variant >= 18) {
    const row = standalone(id, orderKey, variant - 18);
    if (variant === 19) row.additionalVisuals = [standalonePicture(id, 4)];
    return row;
  }
  const payload: ContentSlot["payload"] = variant < 7 ? visual(id, variant)
    : variant === 8 ? { kind: "undefined", payloadId: id(), description: "Choose picture" }
    : { kind: "on_camera", presenterChoiceId: null, framing: pick(2) ? "wide" : "tight" };
  const text = variant === 13 ? "" : variant === 12 ? "Literal [brackets] and 📝"
    : `Seed ${seed} row ${index} — café 📝 ${pick(1000)}.\n${variant === 11 ? "[look left] " : ""}Next words.`;
  const row = narration(id, text, orderKey, payload);
  if (variant === 12) {
    row.plainDirection = true;
    // Whole-row direction brackets are literal, not paired delimiters.
    row.tokens = [...text.matchAll(/\S+/gu)].map(match => ({
      id: id(), value: match[0], startOffset: match.index, endOffset: match.index + match[0].length, spoken: false,
    }));
  } else if (variant === 9 || variant === 10) {
    const slots = row.primaryVisualSequence!.slots;
    if (variant === 9) {
      slots.push(anchoredSlot(id, row, 2, visual(id, 1), { kind: "cutaway", parentSlotId: slots[0]!.id }),
        { id: id(), kind: "return", parentSlotId: slots[0]!.id, inpoint: wordAnchor(row, 4), version: 1 });
    }
    slots.push(anchoredSlot(id, row, 6, visual(id, 6)));
    row.unattachedVisuals = [{ slotId: id(), payload: visual(id, 5), version: 1 }];
    row.overlayEvents = [{ id: id(), payload: visual(id, 4), version: 1,
      timing: { kind: "timed", start: { kind: "word", anchor: wordAnchor(row, 1) }, durationMs: 2000 } }];
  } else if (variant === 14) {
    row.state = "excluded";
    delete row.primaryVisualSequence;
  }
  if (variant === 0) row.notes.push("Note with \t tabs and \"quotes\".");
  return row;
}

export function generateV2(seed: number, sizeOverride?: number): ScriptDocumentV2 {
  const pick = prng(seed);
  const id = freshIds();
  const size = sizeOverride ?? documentSize(seed, pick);
  if (!Number.isSafeInteger(size) || size < 1 || size > 600) throw new Error("Document size must be 1..600");
  const blocks = Array.from({ length: size }, (_, index) => generatedRow(id, pick, seed, index));
  const document = documentOf(id, blocks);
  document.title = `Generated seed ${seed} — 世界`;
  if (seed % 3 === 0) document.rowEditRevision = seed % 11;
  const row = blocks.find((candidate): candidate is NarrationBlockV2 =>
    candidate.type === "narration" && candidate.state === "active" &&
    candidate.tokens.some(token => token.spoken !== false));
  if (row && seed % 3 === 0) document.activeDraft.supportingItems.push(citation(id, row));
  if (row && seed % 5 === 0) {
    const picture = visual(id, 1);
    document.activeDraft.supportingItems.push({ id: id(), version: 1, orderKey: "picture", role: "picture",
      content: "Synthetic supporting picture", pictureKind: picture.pictureKind, source: picture.source,
      placement: { kind: "timed", start: { kind: "word", anchor: wordAnchor(row, 0) }, durationMs: 1000 } });
  }
  if (row && seed % 7 === 0) document.rowAudioSpans = [{
    id: id(), startRowId: row.id, endRowId: row.id, role: "music",
    source: { mediaReferenceId: id(), artifactId: id(), artifactVersion: 1, contentHash: `sha256:${"b".repeat(64)}` },
    settings: { gainDb: -12, fadeInMs: 0, fadeOutMs: 250 },
    timing: { sourceInFrame: 0, timelineIn: { kind: "row_edge", blockId: row.id, edge: "start" },
      timelineOut: { kind: "row_edge", blockId: row.id, edge: "end" } },
  }];
  if (seed % 5 === 0) {
    const saved = narration(id, "Parked words remain intact.", "stash-0", visual(id, seed % 7));
    document.stash = [{ id: id(), rows: [saved], supportingItems: [citation(id, saved)] }];
  }
  return document;
}
