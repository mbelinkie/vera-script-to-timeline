import { randomUUID } from "node:crypto";

import { serializeAuthoringDocumentV2, snapshotResearchCandidateV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2, StashResearchQuoteV2 } from "@vera/contracts/v2";
import { expect, it } from "vitest";

import { undoResearchFollowUp } from "../src/extras-history.js";
import { updateResearchOccurrence } from "../src/research-choices.js";
import { applyResearchFollowUp, parseResearchFollowUp, type ResearchFollowUpQuoteOperation } from "../src/research-follow-up.js";
import { researchCandidate, researchId, researchNote, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";

function fixture() {
  const row = researchNote(920100);
  delete row.plainDirection;
  row.tokens.forEach(token => { token.spoken = true; });
  const clip = researchOccurrence(920200);
  clip.payload.audioPolicy = "full";
  const item: StashResearchQuoteV2 = {
    kind: "quote", id: researchId(920300), sectionId: null, noteRowId: null,
    quote: { researchQuoteId: researchId(920301), researchProjectId: researchId(920302),
      researchSourceId: researchId(920303), researchQuoteVersion: 3, spokenText: "Saved words",
      displayText: "Saved words", speakerName: "", speakerTitle: "", citationText: "Synthetic source",
      italicSpan: null, templateRevision: "template-v1" },
    background: null,
    originalQuoteCue: { rowId: researchId(920400), sectionId: null, startTokenId: researchId(920401),
      endTokenId: researchId(920401), tokenIds: [researchId(920401)] },
  };
  const document: ScriptDocumentV2 = {
    schemaVersion: "script-document/v2", id: researchId(920500), projectId: researchId(920501), title: "Mixed Sorting",
    activeDraft: { blocks: [row], supportingItems: [] }, ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: "sha256:" + "a".repeat(64),
    stash: [{ id: researchId(920600), rows: [clip], supportingItems: [] }],
    stashOutline: [{ rowId: clip.id, kind: "clip", parentRowId: null, sectionId: null }],
    stashResearchItems: [item],
  };
  const restore: ResearchFollowUpQuoteOperation = { kind: "restore_quote", itemId: item.id, seed: randomUUID(),
    placement: { kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
      expectedSequenceVersion: row.primaryVisualSequence!.version,
      startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[1]!.id },
    review: { kind: "changed", version: 4, choice: "use_current", proof: "a".repeat(64) } };
  const place = { kind: "command", command: { kind: "place_stash_rows", rowIds: [clip.id],
    destination: { sectionId: null, afterRowId: row.id, beforeRowId: null } } };
  const reviewed = new Map([[item.id, { resolved: { ...item.quote, researchQuoteVersion: 4,
    displayText: "Reviewed wording", spokenText: "Reviewed wording" }, ids: Array.from({ length: 32 }, () => randomUUID()) }]]);
  const candidate = researchCandidate();
  const latest = snapshotResearchCandidateV2({ ...candidate, version: 4,
    selection: { ...candidate.selection, transcriptStartMs: 2000, exportStartMs: 1500 } });
  return { document, row, clip, item, restore, place, reviewed, latest };
}

it("accepts only closed quote review references, not browser-resolved content or a repeated transfer", () => {
  const { restore, place } = fixture();
  const body = (operations: unknown[]) => ({ choices: [], operations });
  expect(parseResearchFollowUp(body([restore, place])).operations[0]).toEqual(restore);
  for (const invalid of [
    [{ ...restore, resolved: {} }, place],
    [{ ...restore, review: { ...restore.review, displayText: "injected" } }, place],
    [{ ...restore, review: { kind: "changed", version: 4, proof: "a".repeat(64) } }, place],
    [{ ...restore, review: { ...restore.review, proof: "not a proof" } }, place],
    [{ ...restore, placement: { kind: "gap", destination: null } }, place],
    [restore, restore, place],
  ]) expect(() => parseResearchFollowUp(body(invalid))).toThrow("Invalid Research follow-up");
});

it("replays a protected quote with a reviewed clip update, refuses missing proof and reverses both together", () => {
  const { document, row, clip, item, restore, place, reviewed, latest } = fixture();
  const before = structuredClone(document);
  const basis = updateResearchOccurrence(document, clip.id, latest);
  expect(() => serializeAuthoringDocumentV2(document)).not.toThrow();
  expect(() => serializeAuthoringDocumentV2(basis)).not.toThrow();
  expect(basis.stash?.[0]?.rows[0]).toMatchObject({ payload: { pictureKind: "unresolved_visual", audioPolicy: "mute" } });
  // Even after a valid clip move in the private transaction, no unreviewed
  // quote may enter the draft or consume its stash occurrence.
  const refused = parseResearchFollowUp({ choices: [], operations: [place, restore] }).operations;
  expect(() => applyResearchFollowUp(basis, refused)).toThrow(expect.objectContaining({
    status: 409, metadata: { operationCode: "QUOTE_REVIEW_REQUIRED" },
  }));
  expect(document).toEqual(before);
  const operations = parseResearchFollowUp({ choices: [], operations: [restore, place] }).operations;
  const accepted = applyResearchFollowUp(basis, operations, reviewed);
  expect(() => serializeAuthoringDocumentV2(accepted)).not.toThrow();
  expect(accepted.stashResearchItems ?? []).toEqual([]);
  expect(accepted.stash ?? []).toEqual([]);
  expect(accepted.activeDraft.blocks.map(block => block.id)).toEqual([row.id, clip.id]);
  const placed = accepted.activeDraft.blocks[0];
  expect(placed?.type === "narration" && placed.overlayEvents[0]?.quoteBox).toMatchObject({
    researchQuoteId: item.quote.researchQuoteId, researchQuoteVersion: 4, displayText: "Reviewed wording",
  });
  expect(accepted.activeDraft.blocks[1]).toMatchObject({ researchClip: latest });
  const undone = undoResearchFollowUp(accepted, before, accepted);
  expect(undone).not.toBeNull();
  expect(undone?.activeDraft).toEqual(before.activeDraft);
  expect(undone?.stash).toEqual(before.stash);
  expect(undone?.stashResearchItems).toEqual(before.stashResearchItems);
  expect(document).toEqual(before);
});
