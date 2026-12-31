import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { TransitionBuildTargetV2 } from "@vera/contracts/transition-menu-v2";
import type { CompilerDependenciesV2, ScriptDocumentV2 } from "@vera/contracts/v2";

const digest = (text: string) => "sha256:" + createHash("sha256").update(text).digest("hex");

/** Generated full-row clips have 30 frames of source lead-in at 24 fps. */
export function prepareTransitionFixture(document: ScriptDocumentV2): void {
  for (const row of document.activeDraft.blocks) {
    if (row.type !== "narration" || row.state !== "active") continue;
    const slot = row.primaryVisualSequence?.slots[0];
    if (slot?.kind !== "content" || slot.payload.kind !== "visual" ||
        slot.payload.source.kind !== "media_reference") throw new Error("Expected a synthetic clip root.");
    slot.payload.sourceUsage = { sourceInFrame: 30 };
    delete slot.payload.selectedSourceRange;
  }
}

/** Construct generated, exact source/timing observations for the saved synthetic head.
 * No prepared rendition is claimed: this tests authoring geometry, not delivery.
 */
export function transitionEvidenceFixture(document: ScriptDocumentV2, revision = 1): CompilerDependenciesV2 {
  const { dependencies } = JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
  ), "utf8")) as { dependencies: CompilerDependenciesV2 };
  const rows = document.activeDraft.blocks.filter(row => row.type === "narration");
  const timingTemplate = dependencies.narrationTimingMaps[0]!;
  const occurrenceTemplate = dependencies.occurrenceResolutions[0]!;
  dependencies.document = {
    ...dependencies.document, projectId: document.projectId, documentId: document.id, revision,
    liveHeadSequence: document.liveHeadSequence, contentHash: document.liveContentHash,
    textHash: digest(rows.map(row => row.text).join("\n")),
  };
  dependencies.narrationTimingMaps = [];
  dependencies.occurrenceResolutions = [];
  dependencies.preparedMedia = [];
  for (const row of rows) {
    if (row.state !== "active") continue;
    const sequence = row.primaryVisualSequence;
    const slot = sequence?.slots[0];
    // An On Camera row has words to time and no clip.
    const presenter = slot?.kind === "content" && slot.payload.kind === "on_camera";
    if (!presenter && (!sequence || slot?.kind !== "content" || slot.payload.kind !== "visual" ||
        slot.payload.source.kind !== "media_reference")) throw new Error("Expected a synthetic clip root.");
    const map = structuredClone(timingTemplate);
    const tokens = row.tokens.map((token, index) => ({
      tokenId: token.id, quotedText: token.value, startOffset: token.startOffset, endOffset: token.endOffset,
      startTime: { numerator: index, denominator: 1 },
      audibleEnd: { numerator: index + 1, denominator: 1 }, endBasis: "evidenced_audible_end" as const,
    }));
    const [first, ...rest] = tokens;
    if (!first || !map.audio) throw new Error("Expected generated narration timing.");
    map.blockId = row.id;
    map.blockRevision = row.version;
    map.textHash = digest(row.text);
    map.tokens = [first, ...rest];
    map.narrationAssetId = randomUUID();
    map.audio.narrationAssetId = map.narrationAssetId;
    map.audio.durationSamples = 48_000 * Math.max(4, tokens.length + 1);
    dependencies.narrationTimingMaps.push(map);
    if (!sequence || slot?.kind !== "content" || slot.payload.kind !== "visual" ||
        slot.payload.source.kind !== "media_reference") continue;
    const occurrence = structuredClone(occurrenceTemplate);
    occurrence.payloadId = slot.payload.payloadId;
    occurrence.owner = { kind: "primary_slot", sequenceId: sequence.id, slotId: slot.id };
    occurrence.mediaReferenceId = slot.payload.source.mediaReferenceId;
    occurrence.occurrenceSourceInFrame = slot.payload.sourceUsage?.sourceInFrame ?? 30;
    occurrence.logicalSourceBounds = { startFrame: 0, endFrame: 240, frameRate: { numerator: 24, denominator: 1 } };
    occurrence.sourceFrameMap.decodedPackageFrameRate = { numerator: 24, denominator: 1 };
    occurrence.selectedSourceRange = null;
    occurrence.preparedMediaRequirementKey = `prep:${slot.payload.payloadId}`;
    dependencies.occurrenceResolutions.push(occurrence);
  }
  for (const row of document.activeDraft.blocks) {
    if (row.type !== "visual_only") continue;
    for (const visual of [row, ...row.additionalVisuals ?? []]) {
      const selection = visual.visualOnlyTiming.selectedSourceRange;
      if (!selection || visual.payload.source.kind !== "media_reference") continue;
      const occurrence = structuredClone(occurrenceTemplate);
      occurrence.payloadId = visual.payload.payloadId;
      occurrence.owner = { kind: "visual_only_block", blockId: row.id };
      occurrence.mediaReferenceId = visual.payload.source.mediaReferenceId;
      occurrence.occurrenceSourceInFrame = selection.startFrame;
      occurrence.logicalSourceBounds = { startFrame: 0, endFrame: 240, frameRate: { numerator: 24, denominator: 1 } };
      occurrence.sourceFrameMap.decodedPackageFrameRate = { numerator: 24, denominator: 1 };
      occurrence.selectedSourceRange = { startFrame: selection.startFrame, endFrame: selection.startFrame + selection.durationFrames };
      occurrence.preparedMediaRequirementKey = `prep:${visual.payload.payloadId}`;
      dependencies.occurrenceResolutions.push(occurrence);
    }
  }
  return dependencies;
}

/** Synthetic attestation for the exact proven fresh Build route, never native discovery. */
export function transitionTargetFixture(): TransitionBuildTargetV2 {
  return {
    edition: "studio", build: "21.2.0.6", selectedIdentityVerified: true,
    scripting: "Local", route: "qualified_external_cli", freshProject: true,
    frameRate: { numerator: 24, denominator: 1 },
    directCompositionQualified: true, edgeWipeCompositionQualified: true,
  };
}
