import assert from "node:assert/strict";
import { it } from "vitest";
import { deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2 } from "../src/authoring-v2-rows.js";
import { validateScriptDocumentV2 } from "../src/authoring-v2-validation.js";
import { generateV2 } from "./support/generate-v2.js";
import { propertyCase, propertySeeds, propertyTimeout } from "./support/property-v2.js";

it("strict seeded JSON round trips preserve authored values and bytes", () => {
  for (const seed of propertySeeds(100)) {
    const document = generateV2(seed);
    propertyCase("JSON", seed, document.activeDraft.blocks.length, () => {
      const validation = validateScriptDocumentV2(document);
      assert.equal(validation.valid, true, JSON.stringify(validation.diagnostics));
      const original = structuredClone(document);
      const bytes = serializeAuthoringDocumentV2(document);
      const loaded = deserializeAuthoringDocumentV2(bytes);
      assert.ok(loaded.ok, loaded.ok ? "" : JSON.stringify(loaded.diagnostics));
      const after = validateScriptDocumentV2(loaded.document);
      assert.equal(after.valid, true, JSON.stringify(after.diagnostics));
      assert.deepStrictEqual(loaded.document, original);
      assert.deepStrictEqual(document, original);
      assert.equal(serializeAuthoringDocumentV2(document), bytes);
      assert.equal(serializeAuthoringDocumentV2(loaded.document), bytes);
    });
  }
}, propertyTimeout());

it("default corpus is deterministic and covers every row, picture/source pair and boundary size", () => {
  const rows = new Set<string>();
  const narrated = new Set<string>();
  const standalone = new Set<string>();
  const features = new Set<string>();
  const sizes = new Set<number>();
  const pairs = ["clip/media_reference", "image/media_reference", "capture/capture_revision", "capture/url",
    "graphic/graphic_revision", "unresolved_visual/unresolved_visual", "intentional_placeholder/intentional_placeholder"];
  // Keep corpus coverage independent of the user's optional single-seed reproduction.
  for (let seed = 1; seed <= 100; seed++) {
    const doc = generateV2(seed);
    assert.deepStrictEqual(generateV2(seed), doc, `nondeterministic seed ${seed}`);
    sizes.add(doc.activeDraft.blocks.length);
    if (doc.stash?.length) features.add("stash");
    if (doc.rowAudioSpans?.length) features.add("music");
    for (const item of doc.activeDraft.supportingItems) features.add(`supporting/${item.role}`);
    for (const row of doc.activeDraft.blocks) {
      rows.add(row.type);
      if (row.type === "visual_only") {
        standalone.add(`${row.payload.pictureKind}/${row.payload.source.kind}`);
        if (row.additionalVisuals?.length) features.add("additional");
      } else if (row.type === "narration") {
        if (row.state === "excluded") features.add("excluded");
        if (row.plainDirection) features.add("plainDirection");
        if (row.text === "") features.add("emptyNarration");
        if (row.tokens.some(token => token.spoken === false) && !row.plainDirection) features.add("stageDirection");
        if (row.overlayEvents.length) features.add("overlay");
        if (row.unattachedVisuals?.length) features.add("unattached");
        for (const slot of row.primaryVisualSequence?.slots ?? []) {
          if (slot.kind === "return") features.add("return");
          else {
            features.add(slot.relation.kind);
            if (slot.payload.kind === "visual") narrated.add(`${slot.payload.pictureKind}/${slot.payload.source.kind}`);
            else features.add(slot.payload.kind);
          }
        }
      }
    }
  }
  assert.deepStrictEqual([...rows].sort(), ["direction", "narration", "note_draft", "section", "visual_only"]);
  assert.deepStrictEqual([...narrated].sort(), [...pairs].sort());
  assert.deepStrictEqual([...standalone].sort(), [...pairs, "wall_of_text/wall_of_text"].sort());
  for (const feature of ["stash", "music", "supporting/citation", "supporting/picture", "additional", "excluded",
    "plainDirection", "emptyNarration", "stageDirection", "overlay", "unattached", "return", "base",
    "cutaway", "sequential", "on_camera", "undefined"]) assert.ok(features.has(feature), `missing ${feature}`);
  for (const size of [1, 2, 600]) assert.ok(sizes.has(size), `missing size ${size}`);
  assert.notDeepStrictEqual(generateV2(1), generateV2(2));
});
