import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import type { ScriptDocumentV2, CompilerDependenciesV2 } from "../src/generated/contracts-v2.js";
import { compileTimelineV2 } from "../src/compiler-core-v2.js";

test("an accepted clip keeps independent source and record cuts", () => {
  const input = JSON.parse(readFileSync(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
  input.dependencies.occurrenceResolutions = [];
  input.dependencies.preparedMedia = [];
  const block = input.document.activeDraft.blocks[0];
  assert.ok(block?.type === "narration");
  block.resolveCut = {
    narrationFrames: 88,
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
  block.resolveCut = { narrationFrames: 76, narrationSourceStartFrame: 12, clips: [] };
  const result = compileTimelineV2(input.document, input.dependencies);
  assert.ok(result.ok, JSON.stringify(result).slice(0, 500));
  const narration = result.manifest.events.find(event => event.kind === "narration");
  assert.deepEqual(narration?.recordRange, { startFrame: 0, endFrame: 76 });
  assert.deepEqual(narration?.sourceRange, { startFrame: 12, endFrame: 88 });
});
