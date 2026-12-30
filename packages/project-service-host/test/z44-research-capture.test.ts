import { expect, it } from "vitest";
import { captureResearchStashItemV2, consumeResearchStashItemV2 } from "../../contracts/src/research-stash-v2.js";
import type { StashResearchQuoteV2, StashResearchStillV2 } from "@vera/contracts/v2";
import { boundPrimaryFixture, researchId, researchNote, researchStashFixture, researchStillFixture } from "../../contracts/test/issue-367-fixture.js";
import { researchCaptureIntent, matchesResearchCapture, matchesResearchStashPlacement } from "../browser/next/z44-research-capture.js";

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const project = id(1), itemId = id(2), sourceId = id(3), clipId = id(4);
const identity = { researchProjectId: project, itemId, itemVersion: 7 };
const prior = { id: id(5), projectId: id(6), rowEditRevision: 9, activeDraft: { blocks: [] },
  stashResearchItems: [{ id: id(8), sectionId: null, noteRowId: null }, { id: id(9), sectionId: id(10), noteRowId: null }] };
const location = { sectionId: null, noteRowId: null, afterItemId: id(8) };
const sources = [
  { kind: "quote" as const, ...identity, sourceId },
  { kind: "still" as const, ...identity, credit: "Credit" },
  { kind: "file" as const, ...identity, sourceVersion: 3, role: "effects" },
  { kind: "clip" as const, researchProjectId: project, clipId, clipVersion: 4 },
];
const pins = [
  { kind: "quote", quote: { researchProjectId: project, researchQuoteId: itemId, researchQuoteVersion: 7, researchSourceId: sourceId } },
  { kind: "still", still: { ...identity, credit: "Credit" } },
  { kind: "audio", role: "effects", source: { researchSelection: { ...identity, sourceVersion: 3 } } },
  { kind: "audio", role: "dialogue", source: { researchClipAudio: { snapshot: { researchProjectId: project, clipId, clipVersion: 4 } } } },
];
const actions = ["capture_quote", "capture_still", "capture_audio", "capture_clip_audio"];

it.each(actions.map((action, index) => ({ action, index })))("#2518 validates $action and precisely one new top-level item", ({ action, index }) => {
  const source = sources[index]!;
  const intent = researchCaptureIntent(prior, source, true);
  expect(intent).toMatchObject({ action, location, researchProjectId: project });
  if (!intent) throw new Error("Missing capture intent");
  if (index === 3) expect(intent).toMatchObject({ clipId, clipVersion: 4, authorizationConfirmed: true });
  else expect(intent).toMatchObject(identity);
  const added = { id: id(11), sectionId: null, noteRowId: null, ...pins[index]! };
  const next = { ...prior, rowEditRevision: 10, stashResearchItems: [prior.stashResearchItems[0], added, prior.stashResearchItems[1]] };
  expect(matchesResearchCapture(prior, next, intent, source)).toBe(true);
  expect(matchesResearchCapture(prior, { ...next, rowEditRevision: 11 }, intent, source)).toBe(false);
  expect(matchesResearchCapture(prior, { ...next, activeDraft: { blocks: ["unrelated"] } }, intent, source)).toBe(false);
  expect(matchesResearchCapture(prior, { ...next, stashResearchItems: [added, ...prior.stashResearchItems] }, intent, source)).toBe(false);
  expect(matchesResearchCapture(prior, { ...next, stashResearchItems: [prior.stashResearchItems[0], { ...added, kind: "wrong" }, prior.stashResearchItems[1]] }, intent, source)).toBe(false);
  const changed = structuredClone(source);
  if (changed.kind === "clip") changed.clipVersion = 99;
  else changed.itemVersion = 99;
  const changedIntent = researchCaptureIntent(prior, changed, true);
  if (!changedIntent) throw new Error("Missing changed capture intent");
  expect(matchesResearchCapture(prior, next, changedIntent, changed)).toBe(false);
});

it("#2518 refuses incomplete or unconfirmed source identity", () => {
  expect(researchCaptureIntent(prior, sources[3], false)).toBeNull();
  expect(researchCaptureIntent(prior, { ...sources[0]!, sourceId: "" })).toBeNull();
  expect(researchCaptureIntent(prior, { ...sources[1]!, itemVersion: 0 })).toBeNull();
  expect(researchCaptureIntent(prior, { ...sources[2]!, role: "unknown" })).toBeNull();
  expect(researchCaptureIntent(prior, { ...sources[2]!, sourceVersion: 0 })).toBeNull();
});

it.each(["quote", "still"] as const)("#2518 checks actual %s placement and preserves other Stash occurrences", kind => {
  const { doc } = researchStashFixture(false);
  const row = researchNote(931000);
  delete row.plainDirection;
  row.tokens.forEach(token => { token.spoken = true; });
  doc.activeDraft.blocks = [row];
  const q: StashResearchQuoteV2 = { id: id(70), sectionId: null, noteRowId: null, kind: "quote",
    quote: { researchProjectId: project, researchQuoteId: itemId, researchQuoteVersion: 7,
      researchSourceId: sourceId, spokenText: "Original words", displayText: "Edited words", speakerName: "Speaker",
      speakerTitle: "Title", citationText: "Synthetic citation", italicSpan: null, templateRevision: "template-v1" },
    background: null };
  const still: StashResearchStillV2 = { id: id(71), sectionId: null, noteRowId: null, kind: "still",
    still: { ...identity, sourceId, title: "Synthetic still", credit: "Credit",
      provenance: { kind: "still_crop", inputSha256: "b".repeat(64), crop: { x: 0.2, y: 0.1, width: 0.5, height: 0.7 } },
      original: { versionId: "original-v1", sha256: "a".repeat(64), byteCount: 4096, mimeType: "image/png", width: 640, height: 480 } } };
  const first = captureResearchStashItemV2(doc, doc.rowEditRevision ?? 0, q);
  expect(first.ok, JSON.stringify(first.diagnostics)).toBe(true);
  const captured = captureResearchStashItemV2(first.document, first.document.rowEditRevision!, still);
  expect(captured.ok, JSON.stringify(captured.diagnostics)).toBe(true);
  const before = captured.document;
  const item = kind === "quote" ? q : still;
  const placement = { kind: "selected_words" as const, rowId: row.id, expectedRowVersion: row.version,
    expectedSequenceVersion: row.primaryVisualSequence!.version, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[0]!.id };
  const result = consumeResearchStashItemV2(before, item.id, kind === "quote" ? { kind: "quote", request: {
    expectedDocumentRevision: before.rowEditRevision!, rowId: row.id, expectedRowVersion: row.version,
    expectedSequenceVersion: row.primaryVisualSequence!.version, destination: { kind: "selected_words",
      startTokenId: placement.startTokenId, endTokenId: placement.endTokenId } } } : {
    kind: "still", placement, expectedDocumentRevision: before.rowEditRevision! });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  expect(matchesResearchStashPlacement(before, result.document, item, placement)).toBe(true);
  expect(matchesResearchStashPlacement(before, result.document, item, { ...placement, endTokenId: row.tokens[1]!.id })).toBe(false);
  expect(matchesResearchStashPlacement(before, { ...result.document, title: "unrelated" }, item, placement)).toBe(false);
  expect(matchesResearchStashPlacement(before, { ...result.document, stashResearchItems: [] }, item, placement)).toBe(false);
  const wrong = structuredClone(result.document);
  const edited = wrong.activeDraft.blocks[0]!;
  if (edited.type !== "narration") throw new Error("Missing narration");
  if (kind === "quote") edited.overlayEvents[0]!.quoteBox!.researchQuoteVersion = 99;
  else {
    const slot = edited.primaryVisualSequence!.slots.find(slot => slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.researchStill);
    if (slot?.kind !== "content" || slot.payload.kind !== "visual" || !slot.payload.researchStill) throw new Error("Missing still");
    slot.payload.researchStill.credit = "Changed credit";
  }
  expect(matchesResearchStashPlacement(before, wrong, item, placement)).toBe(false);
});

it("#2518 keeps the saved still when canonical placement refuses a media-led sequence", () => {
  const { doc, row, slot } = boundPrimaryFixture();
  slot.playoutPolicy = "complete_logged_clip";
  row.primaryVisualSequence!.slots.push({
    id: researchId(931100), kind: "content", version: 1, relation: { kind: "sequential" },
    boundaryBefore: { kind: "previous_media_end", controllingSlotId: slot.id },
    payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval",
  });
  const { still } = researchStillFixture(932000);
  const item: StashResearchStillV2 = { id: id(72), sectionId: null, noteRowId: null, kind: "still", still };
  const captured = captureResearchStashItemV2(doc, doc.rowEditRevision ?? 0, item);
  expect(captured.ok, JSON.stringify(captured.diagnostics)).toBe(true);
  const before = captured.document;
  const result = consumeResearchStashItemV2(before, item.id, { kind: "still",
    expectedDocumentRevision: before.rowEditRevision!,
    placement: { kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
      expectedSequenceVersion: row.primaryVisualSequence!.version, startTokenId: row.tokens[1]!.id,
      endTokenId: row.tokens[1]!.id } });
  expect(result.ok).toBe(false);
  expect(result.diagnostics[0]?.code).toBe("RANGE_SEQUENCE_UNRESOLVED");
  expect(result.document).toEqual(before);
});
