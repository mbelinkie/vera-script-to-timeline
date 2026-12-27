import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import type { ScriptDocumentV2, CompilerDependenciesV2 } from "../src/generated/contracts-v2.js";
import { createRowEditSessionV2, validateScriptDocumentV2 } from "../src/authoring-v2.js";
import { compileTimelineV2 } from "../src/compiler-core-v2.js";

test("an accepted clip keeps independent source and record cuts", () => {
  const input = JSON.parse(readFileSync(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
  input.dependencies.occurrenceResolutions = [];
  input.dependencies.preparedMedia = [];
  const block = input.document.activeDraft.blocks[0];
  assert.ok(block?.type === "narration");
  block.resolveCut = {
    narrationFrames: 88,
    narrationAudioHash: input.dependencies.narrationTimingMaps[0]!.audioHash,
    clips: [{
      mediaId: "editor", trackKind: "video", trackIndex: 1, offset: 7,
      durationFrames: 50, sourceStartFrame: 12, sourceEndFrame: 62,
    }],
  };
  const result = compileTimelineV2(input.document, input.dependencies);
  assert.ok(result.ok, JSON.stringify(result).slice(0, 500));
  assert.deepEqual(result.report.diagnostics, []);
  assert.equal(result.manifest.timeline.durationFrames, 88);
  const clip = result.manifest.events.find(event => event.kind === "resolve_clip");
  assert.equal(clip?.resolveClip?.mediaId, "editor");
  assert.deepEqual(clip?.recordRange, { startFrame: 7, endFrame: 57 });
  assert.deepEqual(clip?.sourceRange, { startFrame: 12, endFrame: 62 });
  assert.equal(result.manifest.events.length, 2);
});

test("an accepted narration head trim starts the narration later in its source", () => {
  const input = JSON.parse(readFileSync(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
  input.dependencies.occurrenceResolutions = [];
  input.dependencies.preparedMedia = [];
  const block = input.document.activeDraft.blocks[0];
  assert.ok(block?.type === "narration");
  block.resolveCut = { narrationFrames: 76, narrationSourceStartFrame: 12, narrationAudioHash: input.dependencies.narrationTimingMaps[0]!.audioHash, clips: [] };
  const result = compileTimelineV2(input.document, input.dependencies);
  assert.ok(result.ok, JSON.stringify(result).slice(0, 500));
  const narration = result.manifest.events.find(event => event.kind === "narration");
  assert.deepEqual(narration?.recordRange, { startFrame: 0, endFrame: 76 });
  assert.deepEqual(narration?.sourceRange, { startFrame: 12, endFrame: 88 });
});

const AUDIO_A = `sha256:${"a".repeat(64)}`;
const AUDIO_B = `sha256:${"b".repeat(64)}`;
type Inputs = { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };

/** One 96 frame row whose accepted Resolve trim starts 12 frames in and lasts 80. */
function trimmedRow(): Inputs {
  const input = JSON.parse(readFileSync(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as Inputs;
  input.dependencies.occurrenceResolutions = [];
  input.dependencies.preparedMedia = [];
  rowOf(input.document).resolveCut = {
    narrationSourceStartFrame: 12, narrationFrames: 80, clips: [], narrationAudioHash: AUDIO_A,
  };
  return bindRecording(input.document, input.dependencies, AUDIO_A, 96);
}

function rowOf(document: ScriptDocumentV2) {
  const row = document.activeDraft.blocks[0];
  assert.ok(row?.type === "narration");
  return row;
}

/** The narration service's answer for the row as it is now: this recording, this long. */
function bindRecording(document: ScriptDocumentV2, before: CompilerDependenciesV2, audioHash: string, frames: number): Inputs {
  const dependencies = structuredClone(before);
  const row = rowOf(document);
  const textHash = `sha256:${createHash("sha256").update(row.text).digest("hex")}`;
  const [map] = dependencies.narrationTimingMaps;
  assert.ok(map?.audio);
  const known = new Map(map.tokens.map(mark => [mark.tokenId, mark]));
  map.tokens = row.tokens.filter(token => token.spoken !== false).map((token, index) => ({
    ...(known.get(token.id) ?? { startTime: { numerator: index, denominator: 1 }, endBasis: "unknown" as const }),
    tokenId: token.id, quotedText: token.value, startOffset: token.startOffset, endOffset: token.endOffset,
  })) as typeof map.tokens;
  Object.assign(map, { blockRevision: row.version, textHash, audioHash });
  Object.assign(map.audio, { audioHash, durationSamples: frames * 2000, sampleRate: 48000 });
  Object.assign(dependencies.document, { textHash, contentHash: document.liveContentHash, liveHeadSequence: document.liveHeadSequence });
  return { document, dependencies };
}

function spoken({ document, dependencies }: Inputs) {
  const result = compileTimelineV2(document, dependencies);
  assert.ok(result.ok, JSON.stringify(result).slice(0, 500));
  const [narration] = result.manifest.events.filter(event => event.kind === "narration");
  assert.ok(narration);
  assert.ok(result.report.diagnostics.every(item => item.severity === "warning"));
  return {
    start: narration.sourceRange?.startFrame ?? 0,
    length: narration.recordRange.endFrame - narration.recordRange.startFrame,
    warnings: result.report.diagnostics.map(item => item.message),
  };
}

const IGNORED = ["The narration trim accepted from Resolve was made for another recording, so the new narration plays in full."];

test("a row rewritten with the product's text edit plays its new recording in full", () => {
  const input = trimmedRow();
  assert.deepEqual(spoken(input), { start: 12, length: 80, warnings: [] });
  const row = rowOf(input.document);
  const edited = createRowEditSessionV2(input.document).apply({
    kind: "edit_narration_text", rowId: row.id, startOffset: row.text.length, endOffset: row.text.length,
    insertedText: " delta", editId: "00000000-0000-4000-8000-000000000995",
  });
  assert.ok(edited.ok, JSON.stringify(edited));
  assert.equal(rowOf(edited.document).version, row.version + 1);
  assert.deepEqual(rowOf(edited.document).resolveCut, row.resolveCut);
  const after = bindRecording(edited.document, input.dependencies, AUDIO_B, 144);
  assert.deepEqual(spoken(after), { start: 0, length: 144, warnings: IGNORED });
});

test.each([
  ["the same words in another voice", AUDIO_B, 100, { start: 0, length: 100, warnings: IGNORED }],
  ["a recording shorter than the saved range", AUDIO_B, 76, { start: 0, length: 76, warnings: IGNORED }],
  ["the same recording after an unrelated edit", AUDIO_A, 96, { start: 12, length: 80, warnings: [] }],
])("an accepted narration trim meets %s", (_, audioHash, frames, expected) => {
  const input = trimmedRow();
  rowOf(input.document).version += 1;
  assert.deepEqual(spoken(bindRecording(input.document, input.dependencies, audioHash, frames)), expected);
});

test("a trim that moved only the start plays to the end of the recording", () => {
  const input = trimmedRow();
  delete rowOf(input.document).resolveCut!.narrationFrames;
  assert.deepEqual(spoken(bindRecording(input.document, input.dependencies, AUDIO_A, 96)), { start: 12, length: 84, warnings: [] });
});

test("an older trim that does not name its recording never cuts words, and says so", () => {
  const input = trimmedRow();
  delete rowOf(input.document).resolveCut!.narrationAudioHash;
  // Scripts saved before the field existed still open, and nothing rewrites them.
  assert.equal(validateScriptDocumentV2(input.document).valid, true);
  const saved = JSON.stringify(input.document);
  assert.deepEqual(spoken(bindRecording(input.document, input.dependencies, AUDIO_A, 96)), {
    start: 0, length: 96,
    warnings: ["The narration trim accepted from Resolve does not say which recording it was made for, so the narration plays in full. Trim it again in Resolve to keep the cut."],
  });
  assert.equal(JSON.stringify(input.document), saved);
});
