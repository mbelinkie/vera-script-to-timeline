import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  deserializeAuthoringDocumentV2, hasPresenterChoicesV2, presenterWordMarkV2, serializeAuthoringDocumentV2, validateScriptDocumentV2,
} from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2, SupportingItemV2, VisualOnlyBlockV2, YouTubePresentationV2 } from "@vera/contracts/v2";
import { describe, expect, it } from "vitest";

import { applyExtrasStorageOperation, parseExtrasOperationCommand } from "../src/extras-operations.js";
import { documentFor, extrasDocumentFor } from "./helpers.js";
import { boundPrimaryFixture, researchId, researchMirroredNote } from "../../contracts/test/issue-367-fixture.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const fixturePath = fileURLToPath(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url));
const gap = { sectionId: id(500), afterRowId: null, beforeRowId: null };
const command = (rowIds: string[]) => ({ kind: "duplicate_stash_rows", rowIds, destination: gap });
const allocator = (initial = 100000) => {
  let next = initial;
  return () => id(next++);
};

function fixture() {
  const row = (JSON.parse(readFileSync(fixturePath, "utf8")) as { document: ScriptDocumentV2 })
    .document.activeDraft.blocks[0] as NarrationBlockV2;
  const document = documentFor(id(2));
  document.id = id(1);
  document.activeDraft.blocks = [{ type: "section", id: gap.sectionId, orderKey: "1", title: "Draft", version: 1 }, row];
  const token = row.tokens[0]!;
  const range = { blockId: row.id, startTokenId: token.id, endTokenId: token.id,
    startAffinity: "before" as const, endAffinity: "after" as const, quotedText: token.value, anchorVersion: 1 };
  row.annotations = [{ id: id(600), kind: "performance_note", range: structuredClone(range), value: "context", includeInPrompter: false, version: 1 }];
  row.performanceBeats = [{ id: id(601), range: structuredClone(range), version: 1 }];
  const anchor = { kind: "word" as const, anchor: { blockId: row.id, tokenId: token.id,
    affinity: "before" as const, quotedWord: token.value, anchorVersion: 1 } };
  const citation: SupportingItemV2 = { id: id(602), role: "citation", version: 1, orderKey: "c",
    content: "Archive citation", placement: { kind: "point", anchor }, displayAttachment: anchor };
  document.activeDraft.supportingItems = [citation];
  const parked = applyExtrasStorageOperation(document, { kind: "stash_rows", rowIds: [row.id], bundleId: id(603) });
  expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
  return { document: parked.document, row, citation, range };
}

function copied(document: ScriptDocumentV2) {
  const row = document.activeDraft.blocks.find((block): block is NarrationBlockV2 => block.type === "narration");
  expect(row).toBeDefined();
  return row!;
}

function refuseWithoutMutation(document: ScriptDocumentV2, raw: unknown, code: string, next = allocator()) {
  const before = JSON.stringify(document);
  const result = applyExtrasStorageOperation(document, raw, next);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(false);
  expect(result.diagnostics[0]?.code).toBe(code);
  expect(result.document).toBe(document);
  expect(JSON.stringify(document)).toBe(before);
}

describe("Extras atomic duplicate-as-new", () => {
  it("rekeys narration presentation entities and exact copied word anchors without repairing stale ones", () => {
    const { row, slot } = boundPrimaryFixture();
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual");
    const document = documentFor(id(2));
    document.id = id(1);
    document.activeDraft.blocks = [{ type: "section", id: gap.sectionId, orderKey: "1", title: "Draft", version: 1 }, row];
    const hash = `sha256:${"a".repeat(64)}`;
    const anchor = { blockId: row.id, tokenId: row.tokens[0]!.id, quotedWord: row.tokens[0]!.value,
      affinity: "before" as const, anchorVersion: row.version };
    const stale = { ...anchor, tokenId: researchId(992099), quotedWord: "deleted" };
    const state: YouTubePresentationV2 = { enabled: true, capture: { captureId: researchId(992001), revisionId: researchId(992002), rasterDigest: hash },
      template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash }, frames: [], groups: [], narration: {
        frames: [{ id: researchId(992003), first: anchor, last: anchor, crop: { x: 0, y: 0, width: 640 }, outgoing: "ease" as const }],
        groups: [{ id: researchId(992004), on: stale, fadeInSeconds: 0.3, fadeOutSeconds: 0.3,
          boxes: [{ id: researchId(992005), x: 1, y: 2, width: 20, height: 40 }] }],
      } };
    slot.payload.youtubePresentation = structuredClone(state);
    const parked = applyExtrasStorageOperation(document, { kind: "stash_rows", rowIds: [row.id], bundleId: researchId(992006) });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    const before = structuredClone(parked.document);
    const result = applyExtrasStorageOperation(parked.document, command([row.id]), allocator());
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const fresh = copied(result.document);
    const freshSlot = fresh.primaryVisualSequence!.slots[0]!;
    if (freshSlot.kind !== "content" || freshSlot.payload.kind !== "visual") throw new Error("Expected visual");
    const cues = freshSlot.payload.youtubePresentation!.narration!;
    expect(cues.frames[0]!.first).toEqual({ ...anchor, blockId: fresh.id, tokenId: fresh.tokens[0]!.id });
    expect(cues.frames[0]!.last).toEqual(cues.frames[0]!.first);
    expect(cues.groups[0]!.on).toEqual({ ...stale, blockId: fresh.id });
    expect(cues.frames[0]!.id).not.toBe(state.narration!.frames[0]!.id);
    expect(cues.groups[0]!.id).not.toBe(state.narration!.groups[0]!.id);
    expect(cues.groups[0]!.boxes[0]!.id).not.toBe(state.narration!.groups[0]!.boxes[0]!.id);
    expect(freshSlot.payload.youtubePresentation!.capture).toEqual(state.capture);
    expect(result.document.stash).toEqual(before.stash);
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
  });

  it("copies a row without its take choices, says so, and leaves the original's alone", () => {
    const { document, row } = fixture();
    const source = document.stash![0]!.rows[0] as NarrationBlockV2;
    const token = row.tokens[0]!.id;
    const words = { startTokenId: token, endTokenId: token, wordMarks: presenterWordMarkV2(token) };
    source.presenterReadings = [{ id: id(700), readingId: id(701), words: { ...words, from: 0, to: 0 }, chosenBy: "editor" }];
    source.presenterPickups = [{ id: id(702), words, note: "slower" }];
    source.presenterShortlist = [{ id: id(703) }];
    const before = structuredClone(document);
    const result = applyExtrasStorageOperation(document, command([row.id]), allocator());
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.diagnostics).toMatchObject([{ code: "PRESENTER_CHOICES_NOT_COPIED", severity: "warning", blockId: row.id }]);
    expect(hasPresenterChoicesV2(copied(result.document))).toBe(false);
    expect(result.document.stash).toEqual(before.stash);
  });

  it("duplicates an attached presentation once and reprojects its mirror", () => {
    const document = documentFor(id(2));
    document.id = id(1);
    document.activeDraft.blocks = [{ type: "section", id: gap.sectionId, orderKey: "1", title: "Draft", version: 1 }];
    const note = researchMirroredNote(990200);
    delete note.stashOrigin;
    const clip = note.attachedFootage!.clip;
    clip.payload.audioPolicy = "mute";
    const slot = note.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected mirror");
    const hash = "sha256:" + "a".repeat(64);
    const word = { ref: { transcriptVersionId: "synthetic-v4", trackId: researchId(710005), trackVersion: 4,
      tokenId: "a" }, text: "first", ordinal: 0 };
    clip.payload.youtubePresentation = { enabled: false,
      capture: { captureId: researchId(990001), revisionId: researchId(990002), rasterDigest: hash },
      template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash },
      frames: [{ id: researchId(990003), first: word, last: word, crop: { x: 0, y: 0, width: 640 }, outgoing: "ease" }], groups: [] };
    slot.payload.youtubePresentation = structuredClone(clip.payload.youtubePresentation);
    document.stash = [{ id: researchId(990004), rows: [note], supportingItems: [] }];
    document.stashOutline = [{ rowId: note.id, kind: "note", parentRowId: null, sectionId: null }];
    const before = structuredClone(document);
    const result = applyExtrasStorageOperation(document, command([note.id]), allocator());
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const fresh = copied(result.document);
    const freshSlot = fresh.primaryVisualSequence!.slots[0]!;
    if (freshSlot.kind !== "content" || freshSlot.payload.kind !== "visual") throw new Error("Expected copied mirror");
    const state = fresh.attachedFootage!.clip.payload.youtubePresentation!;
    expect(state).toEqual(freshSlot.payload.youtubePresentation);
    expect(state.frames[0]!.id).not.toBe(clip.payload.youtubePresentation.frames[0]!.id);
    expect(state.frames[0]!.first).toEqual(word);
    expect(state.capture).toEqual(clip.payload.youtubePresentation.capture);
    expect(document).toEqual(before);
  });

  it.each([false, true])("duplicates all saved wordless cards and former slots (cleared narration: %s)", (cleared) => {
    const document = documentFor(id(810));
    document.id = id(811);
    const row: VisualOnlyBlockV2 = {
      type: "visual_only", id: id(812), orderKey: "pictures", version: 2,
      payload: {
        kind: "visual", payloadId: id(813), pictureKind: "image",
        source: { kind: "media_reference", mediaReferenceId: id(814) }, audioPolicy: "mute",
      },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 3000 },
      additionalVisuals: [{
        payload: {
          kind: "visual", payloadId: id(815), pictureKind: "image",
          source: { kind: "media_reference", mediaReferenceId: id(814) }, audioPolicy: "mute",
        },
        visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 5000 },
      }, {
        payload: {
          kind: "visual", payloadId: id(816), pictureKind: "clip",
          source: { kind: "media_reference", mediaReferenceId: id(817) }, audioPolicy: "quiet",
        },
        visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 48, durationFrames: 96 } },
      }],
    };
    if (cleared) {
      row.visualOnlyTiming.durationOverrideMs = 4000;
      row.additionalVisuals![0].visualOnlyTiming.durationOverrideMs = 4000;
      row.clearedNarration = { id: id(818), version: 3, slots: [
        { id: id(819), version: 1, visualId: id(813) },
        { id: id(820), version: 2, visualId: id(815) },
        { id: id(821), version: 1, visualId: id(816) },
      ] };
    }
    document.activeDraft.blocks = [
      { type: "section", id: gap.sectionId, orderKey: "1", title: "Draft", version: 1 }, row,
    ];
    expect(validateScriptDocumentV2(document).diagnostics.filter((d) => d.severity !== "warning")).toEqual([]);
    const parked = applyExtrasStorageOperation(document, { kind: "stash_rows", rowIds: [row.id], bundleId: id(822) });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    const reloaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(parked.document));
    if (!reloaded.ok) throw new Error("Expected saved pictures to reload");
    const stored = reloaded.document;
    const before = JSON.stringify(stored);
    const saved = stored.stash![0]!.rows[0] as VisualOnlyBlockV2;
    const result = applyExtrasStorageOperation(stored, command([row.id]), allocator());
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const fresh = result.document.activeDraft.blocks[1] as VisualOnlyBlockV2;
    const expected = structuredClone(saved);
    delete expected.stashOrigin;
    expected.id = fresh.id;
    expected.payload.payloadId = fresh.payload.payloadId;
    expected.additionalVisuals!.forEach((card, index) => {
      card.payload.payloadId = fresh.additionalVisuals![index]!.payload.payloadId;
    });
    const originalIds = [saved.id, saved.payload.payloadId, ...saved.additionalVisuals!.map((card) => card.payload.payloadId)];
    const newIds = [fresh.id, fresh.payload.payloadId, ...fresh.additionalVisuals!.map((card) => card.payload.payloadId)];
    if (cleared) {
      const oldSequence = saved.clearedNarration!;
      const newSequence = fresh.clearedNarration!;
      expected.clearedNarration!.id = newSequence.id;
      expected.clearedNarration!.slots.forEach((slot, index) => {
        slot.id = newSequence.slots[index]!.id;
        slot.visualId = newIds[originalIds.indexOf(slot.visualId)]!;
      });
      originalIds.push(oldSequence.id, ...oldSequence.slots.map((slot) => slot.id));
      newIds.push(newSequence.id, ...newSequence.slots.map((slot) => slot.id));
    }
    expect(new Set(newIds).size).toBe(originalIds.length);
    expect(newIds.every((value) => !originalIds.includes(value))).toBe(true);
    expect(fresh).toEqual(expected);
    expect(result.document.stash).toEqual(stored.stash);
    expect(result.document.stashOutline).toEqual(stored.stashOutline);
    expect(JSON.stringify(stored)).toBe(before);
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
  });

  it("duplicates a saved waiting-for-words visual with fresh identities and unchanged source and trim", () => {
    const { document, rowId, sectionId } = extrasDocumentFor(id(800));
    const row = copied(document);
    const waiting: NonNullable<NarrationBlockV2["unattachedVisuals"]>[number] = {
      slotId: id(801), version: 1,
      payload: {
        kind: "visual", payloadId: id(802), pictureKind: "clip",
        source: { kind: "media_reference", mediaReferenceId: id(803) },
        sourceUsage: { sourceInFrame: 48 }, selectedSourceRange: { startFrame: 48, durationFrames: 96 },
        audioPolicy: "quiet", framingPolicy: "cover",
      },
    };
    row.unattachedVisuals = [waiting];
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const parked = applyExtrasStorageOperation(document, { kind: "stash_rows", rowIds: [rowId], bundleId: id(804) });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    const stored = JSON.parse(JSON.stringify(parked.document)) as ScriptDocumentV2;
    const before = JSON.stringify(stored);
    const saved = stored.stash![0]!.rows[0] as NarrationBlockV2;
    expect(saved.unattachedVisuals).toEqual([waiting]);
    const destination = { sectionId, afterRowId: null, beforeRowId: null };
    const restored = applyExtrasStorageOperation(stored, { kind: "restore_stash_rows", rowIds: [rowId], destination });
    expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);
    expect(copied(restored.document).unattachedVisuals).toEqual([waiting]);

    const result = applyExtrasStorageOperation(stored, { kind: "duplicate_stash_rows", rowIds: [rowId], destination }, allocator());
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const fresh = copied(result.document);
    expect(fresh.id).not.toBe(rowId);
    expect(fresh.unattachedVisuals).toHaveLength(1);
    const visual = fresh.unattachedVisuals![0]!;
    expect(visual.slotId).not.toBe(waiting.slotId);
    expect(visual.payload.payloadId).not.toBe(waiting.payload.payloadId);
    expect(visual).toEqual({ ...waiting, slotId: visual.slotId, payload: { ...waiting.payload, payloadId: visual.payload.payloadId } });
    expect(fresh.primaryVisualSequence?.slots).toHaveLength(saved.primaryVisualSequence!.slots.length);
    expect(fresh.primaryVisualSequence?.slots.map((slot) => slot.id)).not.toContain(visual.slotId);
    expect(fresh.overlayEvents).toEqual(saved.overlayEvents);
    expect(result.document.stash).toEqual(stored.stash);
    expect(result.document.stashOutline).toEqual(stored.stashOutline);
    expect(JSON.stringify(stored)).toBe(before);
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
  });

  it("rejects extra keys, forged actor/IDs, missing roots and invalid destinations", () => {
    const { document, row } = fixture();
    for (const raw of [
      { ...command([row.id]), actorId: id(999) },
      { ...command([row.id]), bundleId: id(700) },
      { ...command([row.id]), rowIds: [row.id, row.id] },
      { ...command([row.id]), includeDescendants: false },
      { ...command([row.id]), destination: { ...gap, parentRowId: null } },
      { ...command([row.id]), destination: { ...gap, afterRowId: id(999) } },
    ]) {
      const parsed = parseExtrasOperationCommand(raw);
      if ("destination" in raw && "afterRowId" in raw.destination && raw.destination.afterRowId === id(999)) {
        expect(parsed).toEqual(raw);
        refuseWithoutMutation(document, raw, "ROW_DESTINATION_INVALID");
      } else {
        expect(parsed).toBeNull();
        refuseWithoutMutation(document, raw, "EXTRAS_COMMAND_INVALID");
      }
    }
    refuseWithoutMutation(document, command([id(999)]), "ROW_SELECTION_INVALID");
  });

  it("duplicates tokens, annotations, beats, visual slots, payload and citation into one new Draft row", () => {
    const { document, row, citation, range } = fixture();
    const originalBytes = JSON.stringify(document.stash);
    const original = JSON.stringify(document);
    const result = applyExtrasStorageOperation(document, command([row.id]), allocator());
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(JSON.stringify(document)).toBe(original);
    expect(JSON.stringify(result.document.stash)).toBe(originalBytes);
    expect(result.document.extras).toEqual([]);
    expect(result.document.rowEditRevision).toBe(2);
    const clone = copied(result.document);
    const old = document.stash![0]!.rows[0] as NarrationBlockV2;
    expect(clone.id).not.toBe(old.id);
    expect(clone.tokens[0]!.id).not.toBe(old.tokens[0]!.id);
    expect(clone.primaryVisualSequence!.id).not.toBe(old.primaryVisualSequence!.id);
    expect(clone.primaryVisualSequence!.slots[0]!.id).not.toBe(old.primaryVisualSequence!.slots[0]!.id);
    const slot = clone.primaryVisualSequence!.slots[0]!;
    const oldSlot = old.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual" ||
        oldSlot.kind !== "content" || oldSlot.payload.kind !== "visual") throw new Error("Expected visual payload");
    expect(slot.payload.payloadId).not.toBe(oldSlot.payload.payloadId);
    expect(slot.payload.source).toEqual(oldSlot.payload.source); // external media evidence stays immutable
    expect(clone.annotations![0]!.id).not.toBe(old.annotations![0]!.id);
    expect(clone.performanceBeats![0]!.id).not.toBe(old.performanceBeats![0]!.id);
    for (const current of [clone.annotations![0]!.range, clone.performanceBeats![0]!.range]) {
      expect(current).toMatchObject({ ...range, blockId: clone.id, startTokenId: clone.tokens[0]!.id, endTokenId: clone.tokens[0]!.id });
    }
    const newItem = result.document.activeDraft.supportingItems[0]!;
    expect(newItem.id).not.toBe(citation.id);
    expect(newItem.content).toBe(citation.content);
    expect(newItem.placement).toMatchObject({ kind: "point", anchor: { anchor: {
      blockId: clone.id, tokenId: clone.tokens[0]!.id, quotedWord: row.tokens[0]!.value,
    } } });
    expect(newItem.displayAttachment).toEqual((newItem.placement as { anchor: unknown }).anchor);
    expect(clone.stashOrigin).toBeUndefined();
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
  });

  it("preserves attached footage and Research/media external IDs while remapping both owned occurrences", () => {
    const { document, row } = fixture();
    const saved = document.stash![0]!.rows[0] as NarrationBlockV2;
    const slot = saved.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected clip");
    const clip: VisualOnlyBlockV2 = {
      type: "visual_only", id: id(605), orderKey: "clip", version: 1,
      payload: { kind: "visual", payloadId: id(606), pictureKind: "clip", source: structuredClone(slot.payload.source), audioPolicy: "mute", framingPolicy: "contain" },
      visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 20 } },
    };
    saved.attachedFootage = { clip };
    slot.payload.selectedSourceRange = { startFrame: 0, durationFrames: 20 };
    document.stashOutline![0]!.kind = "note";
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const before = JSON.stringify(document.stash);
    const result = applyExtrasStorageOperation(document, command([row.id]), allocator());
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const fresh = copied(result.document);
    expect(fresh.attachedFootage?.clip.id).not.toBe(clip.id);
    expect(fresh.attachedFootage?.clip.payload.payloadId).not.toBe(clip.payload.payloadId);
    expect(fresh.attachedFootage?.clip.payload.source).toEqual(clip.payload.source);
    expect(fresh.attachedFootage?.clip.visualOnlyTiming).toEqual(clip.visualOnlyTiming);
    expect(JSON.stringify(result.document.stash)).toBe(before);
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);

    // A note's exact one-slot mirror cannot account for an additional picture.
    clip.additionalVisuals = [{
      payload: { ...structuredClone(clip.payload), payloadId: id(607) },
      visualOnlyTiming: structuredClone(clip.visualOnlyTiming),
    }];
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_REVIEW_REQUIRED");
  });

  it("refuses an attached clip without an exact one-slot visual mirror", () => {
    const { document, row } = fixture();
    const saved = document.stash![0]!.rows[0] as NarrationBlockV2;
    saved.attachedFootage = { clip: {
      type: "visual_only", id: id(651), orderKey: "clip", version: 1,
      payload: { kind: "visual", payloadId: id(652), pictureKind: "clip",
        source: { kind: "media_reference", mediaReferenceId: id(653) }, audioPolicy: "mute", framingPolicy: "contain" },
      visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 20 } },
    } };
    // Canonical saved notes may have an on-camera placeholder; it cannot become a second, implicit clip owner.
    document.stashOutline![0]!.kind = "note";
    expect(validateScriptDocumentV2(document).diagnostics.filter((d) => d.severity !== "warning")).toEqual([]);
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_REVIEW_REQUIRED");
    expect(applyExtrasStorageOperation(document, command([row.id]), allocator()).diagnostics[0]?.message)
      .toContain("Attached footage must have one exact");
  });

  it("remaps previous-media slot edges and event timing anchors while retaining their literal timing", () => {
    const { document, row } = fixture();
    const saved = document.stash![0]!.rows[0] as NarrationBlockV2;
    const root = saved.primaryVisualSequence!.slots[0]!;
    if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("Expected clip root");
    root.playoutPolicy = "complete_logged_clip";
    saved.primaryVisualSequence!.slots.push({
      id: id(608), kind: "content", relation: { kind: "sequential" },
      boundaryBefore: { kind: "previous_media_end", controllingSlotId: root.id },
      payload: { ...structuredClone(root.payload), payloadId: id(609) },
      playoutPolicy: "match_structural_interval", version: 1,
    });
    saved.overlayEvents.push({
      id: id(610), version: 1,
      payload: { kind: "visual", payloadId: id(611), pictureKind: "unresolved_visual",
        source: { kind: "unresolved_visual", description: "Reference shot" },
        sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" },
      timing: { kind: "timed", start: { kind: "word", anchor: {
        blockId: row.id, tokenId: row.tokens[0]!.id, affinity: "before",
        quotedWord: row.tokens[0]!.value, anchorVersion: 1,
      } }, durationMs: 700 },
    });
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const result = applyExtrasStorageOperation(document, command([row.id]), allocator());
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const fresh = copied(result.document);
    const second = fresh.primaryVisualSequence!.slots[1]!;
    if (second.kind !== "content" || second.boundaryBefore.kind !== "previous_media_end" || second.payload.kind !== "visual") throw new Error("Expected sequential slot");
    expect(second.boundaryBefore.controllingSlotId).toBe(fresh.primaryVisualSequence!.slots[0]!.id);
    expect(second.payload.payloadId).not.toBe(id(609));
    expect(fresh.overlayEvents[0]!.id).not.toBe(id(610));
    expect(fresh.overlayEvents[0]!.payload.payloadId).not.toBe(id(611));
    const start = fresh.overlayEvents[0]!.timing.start;
    expect(start).toMatchObject({ kind: "word", anchor: { blockId: fresh.id, tokenId: fresh.tokens[0]!.id } });
    expect(fresh.overlayEvents[0]!.timing.durationMs).toBe(700);
  });

  it("duplicates a closed saved parent/child branch in outline preorder, preserving the originals", () => {
    const { document, row } = fixture();
    const child = { type: "direction" as const, id: id(700), orderKey: "child", text: "B roll idea", buildBehavior: "none" as const, version: 1 };
    document.stash!.push({ id: id(701), rows: [child], supportingItems: [] });
    document.stashOutline = [
      { rowId: row.id, kind: "note", parentRowId: null, sectionId: null },
      { rowId: child.id, kind: "row", parentRowId: row.id, sectionId: null },
    ];
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const oldStash = JSON.stringify(document.stash);
    const result = applyExtrasStorageOperation(document, command([row.id]), allocator());
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.document.activeDraft.blocks.slice(1).map((r) => r.type)).toEqual(["narration", "direction"]);
    expect(result.document.activeDraft.blocks[2]!.id).not.toBe(child.id);
    expect(JSON.stringify(result.document.stash)).toBe(oldStash);
    expect(result.document.stashOutline).toEqual(document.stashOutline);
    expect(result.document.rowEditRevision).toBe(2);
  });

  it("refuses cross-boundary citation anchors and unknown/orphan token edges rather than copying a guessed reference", () => {
    const { document, row } = fixture();
    const outside = { type: "direction" as const, id: id(700), orderKey: "outside", text: "Outside", buildBehavior: "none" as const, version: 1 };
    document.stash![0]!.rows.push(outside);
    document.stashOutline!.push({ rowId: outside.id, kind: "row", parentRowId: null, sectionId: null });
    document.stash![0]!.supportingItems.push({
      id: id(701), role: "reference", content: "Both rows", version: 1, orderKey: "cross",
      placement: { kind: "point", anchor: { kind: "between_blocks", beforeBlockId: row.id, afterBlockId: outside.id } },
    });
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_REVIEW_REQUIRED");
    document.stash![0]!.supportingItems.pop();
    const first = document.stash![0]!.supportingItems[0]!;
    if (first.placement.kind !== "point" || first.placement.anchor.kind !== "word") throw new Error("Expected word anchor");
    first.placement.anchor.anchor.tokenId = id(999999);
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_REVIEW_REQUIRED");
  });

  it("refuses orphaned saved supporting references and a citation wrongly attached to a different bundle", () => {
    const { document, row } = fixture();
    const item = document.stash![0]!.supportingItems[0]!;
    if (item.placement.kind !== "point" || item.placement.anchor.kind !== "word") throw new Error("Expected word");
    item.placement.anchor.anchor.blockId = id(999);
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_REVIEW_REQUIRED");
    item.placement.anchor.anchor.blockId = row.id;
    document.stash!.push({ id: id(750), rows: [{ type: "direction", id: id(751), orderKey: "unrelated", text: "Other", buildBehavior: "none", version: 1 }], supportingItems: [item] });
    document.stash![0]!.supportingItems = [];
    document.stashOutline!.push({ rowId: id(751), kind: "row", parentRowId: null, sectionId: null });
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_REVIEW_REQUIRED");
  });

  it("refuses half of an atomic saved group, opaque refs, audio, transitions, and unknown owned nested identities", () => {
    const { document, row } = fixture();
    const second = { type: "direction" as const, id: id(702), orderKey: "next", text: "Other", buildBehavior: "none" as const, version: 1 };
    document.stash!.push({ id: id(703), rows: [second], supportingItems: [] });
    document.stashOutline!.push({ rowId: second.id, kind: "row", parentRowId: null, sectionId: null });
    document.stashGroups = [{ id: id(704), rowIds: [row.id, second.id] }];
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_REVIEW_REQUIRED");
    delete document.stashGroups;
    document.rowReferences = [{ id: id(705), rowId: row.id, kind: "comment", anchor: { untrusted: true } }];
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_REVIEW_REQUIRED");
    expect(applyExtrasStorageOperation(document, command([row.id]), allocator()).diagnostics[0]?.message)
      .toContain("Review external row references");
    delete document.rowReferences;
    document.rowAudioSpans = [{ id: id(706), startRowId: row.id, endRowId: second.id,
      source: { mediaReferenceId: id(707), artifactId: id(708), artifactVersion: 1, contentHash: `sha256:${"a".repeat(64)}` }, settings: {} }];
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_REVIEW_REQUIRED");
    delete document.rowAudioSpans;
    document.rowTransitions = [{ id: id(709), fromRowId: row.id, toRowId: second.id, effect: "dissolve", settings: {}, state: "needs_review" }];
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_REVIEW_REQUIRED");
    delete document.rowTransitions;
    const saved = document.stash![0]!.rows[0] as NarrationBlockV2;
    Object.assign(saved, { undocumented: { id: id(710) } });
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_INVALID");
  });

  it("refuses allocator collisions, reused IDs, bogus UUIDs and exceptions atomically", () => {
    const { document, row } = fixture();
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_ID_COLLISION", () => row.id);
    const slot = row.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual" || slot.payload.source.kind !== "media_reference") throw new Error("Expected media source");
    const sourceId = slot.payload.source.mediaReferenceId;
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_ID_COLLISION", () => sourceId);
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_ID_COLLISION", () => "not-uuid");
    let call = 0;
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_ID_COLLISION", () => id(100000 + Math.min(call++, 1)));
    refuseWithoutMutation(document, command([row.id]), "EXTRAS_DUPLICATE_REVIEW_REQUIRED", () => { throw new Error("allocator unavailable"); });
  });
});
