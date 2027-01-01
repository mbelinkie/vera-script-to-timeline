import { transcriptResearchClipV2 } from "../src/research-plain-clip.js";
import { describe, expect, it } from "vitest";

import { insertResearchClipBrowserV2, type ResearchClipBrowserInsertV2 } from "../src/research-clip-browser-insert.js";
import { indexResearchClipUsageV2 } from "../src/research-clip-usage-v2.js";
import { applyRowEditV2, applyVisualSequenceEditV2, hasPendingResearchGapAudioDefaultV2 } from "../src/authoring-v2.js";
import { validateScriptDocumentV2 } from "../src/authoring-v2-validation.js";
import {
  boundPrimaryFixture, researchCandidate, researchId, researchNote, researchStashFixture,
} from "./issue-367-fixture.js";

const newIds = (from: number) => {
  let next = from;
  return () => researchId(next++);
};

function fixture() {
  const doc = researchStashFixture(false).doc;
  const first = researchNote(880100);
  const second = researchNote(880200);
  for (const row of [first, second]) {
    delete row.plainDirection;
    row.tokens.forEach((token) => { token.spoken = true; });
  }
  doc.activeDraft.blocks = [first, second];
  return { doc, first, second };
}

function request(placement: ResearchClipBrowserInsertV2["placement"], revision = 0): ResearchClipBrowserInsertV2 {
  const clip = researchCandidate();
  return {
    expectedDocumentRevision: revision, researchProjectId: clip.projectId,
    clipId: clip.id, clipVersion: clip.version, placement,
  };
}

function words(row: ReturnType<typeof fixture>["first"]): Extract<ResearchClipBrowserInsertV2["placement"], { kind: "selected_words" }> {
  return {
    kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
    expectedSequenceVersion: row.primaryVisualSequence!.version,
    startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[0]!.id,
  };
}

describe("Research clip browser insertion: one atomic script edit", () => {

  it("#2476 pins a verified in point to the selected narration, refusing changed media or out-of-range frames", () => {
    const { doc, first } = fixture();
    const candidate = researchCandidate();
    const binding = { clipId: candidate.id, clipVersion: candidate.version,
      mediaReferenceId: researchId(999888), loggedStartFrame: 0, loggedEndFrame: 96 };
    const req = { ...request(words(first)), trim: { mediaReferenceId: binding.mediaReferenceId, startFrame: 12, endFrame: 96 } };
    const result = insertResearchClipBrowserV2(doc, candidate, req, newIds(999000), binding);
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const row = result.document.activeDraft.blocks.find(item => item.id === first.id);
    const slot = row?.type === "narration" && row.primaryVisualSequence?.slots.find(item =>
      item.kind === "content" && item.payload.kind === "visual" && item.payload.researchClip?.clipId === candidate.id);
    expect(slot && slot.kind === "content" && slot.payload).toMatchObject({
      sourceUsage: { sourceInFrame: 12 }, selectedSourceRange: { startFrame: 12, durationFrames: 84 }, frameBinding: binding,
    });
    for (const [trim, proof] of [
      [req.trim, undefined],
      [req.trim, { ...binding, mediaReferenceId: researchId(999889) }],
      [{ ...req.trim, startFrame: 96 }, binding],
      [{ ...req.trim, endFrame: 97 }, binding],
    ] as const) {
      const refused = insertResearchClipBrowserV2(doc, candidate, { ...req, trim }, newIds(999100), proof);
      expect(refused.ok).toBe(false);
      expect(refused.document).toBe(doc);
    }
  });


  it("#2476 saves exactly the verified exclusive out pin and rejects alternate bindings", () => {
    const { doc, first } = fixture();
    const candidate = researchCandidate();
    const binding = { clipId: candidate.id, clipVersion: candidate.version,
      mediaReferenceId: researchId(999888), loggedStartFrame: 0, loggedEndFrame: 96 };
    const req = { ...request(words(first)), trim: { mediaReferenceId: binding.mediaReferenceId, startFrame: 0, endFrame: 72, anchor: "out" as const } };
    const before = structuredClone(doc);
    const result = insertResearchClipBrowserV2(doc, candidate, req, newIds(999000), binding);
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const saved = JSON.parse(JSON.stringify(result.document)) as typeof doc;
    expect(validateScriptDocumentV2(saved).valid).toBe(true);
    const row = saved.activeDraft.blocks.find(item => item.id === first.id);
    const slot = row?.type === "narration" && row.primaryVisualSequence?.slots.find(item =>
      item.kind === "content" && item.payload.kind === "visual" && item.payload.researchClip?.clipId === candidate.id);
    if (!slot || slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected inserted clip");
    expect(slot.payload.sourceUsage).toEqual({ sourceOutFrame: 72 });
    expect(slot.payload.selectedSourceRange).toEqual({ startFrame: 0, durationFrames: 72 });
    Object.assign(slot.payload, { sourceUsage: { sourceInFrame: 0, sourceOutFrame: 72 } });
    expect(validateScriptDocumentV2(saved).valid).toBe(false);
    for (const [trim, proof] of [
      [req.trim, undefined],
      [req.trim, { ...binding, mediaReferenceId: researchId(999889) }],
      [req.trim, { ...binding, clipVersion: binding.clipVersion + 1 }],
      [{ ...req.trim, startFrame: 1 }, binding],
      [{ ...req.trim, endFrame: 97 }, binding],
    ] as const) {
      const refused = insertResearchClipBrowserV2(doc, candidate, { ...req, trim }, newIds(999100), proof);
      expect(refused.ok).toBe(false);
      expect(refused.diagnostics[0]?.code).toBe("RESEARCH_TRIM_STALE");
      expect(refused.document).toBe(doc);
    }
    expect(doc).toEqual(before);
  });

  it("#2476/#2569 keeps verified gap audio while using an existing Library trim", () => {
    const { doc, first, second } = fixture();
    const candidate = researchCandidate();
    const binding = { clipId: candidate.id, clipVersion: candidate.version,
      mediaReferenceId: researchId(999888), loggedStartFrame: 0, loggedEndFrame: 96 };
    const req = { ...request({ kind: "gap", destination: { sectionId: null, afterRowId: first.id, beforeRowId: second.id } }),
      trim: { mediaReferenceId: binding.mediaReferenceId, startFrame: 12, endFrame: 72 } };
    for (const policy of ["full", "mute"] as const) {
      const result = insertResearchClipBrowserV2(doc, candidate, req, newIds(999000), binding, policy);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      const row = result.document.activeDraft.blocks[1];
      expect(row).toMatchObject({ type: "visual_only", frameBinding: binding,
        payload: { audioPolicy: policy }, visualOnlyTiming: { selectedSourceRange: { startFrame: 12, durationFrames: 60 } } });
      expect(row).not.toHaveProperty("researchGapAudioDefaultPending");
      expect(validateScriptDocumentV2(result.document).valid).toBe(true);
    }
    const refused = insertResearchClipBrowserV2(doc, candidate, req, newIds(999000), binding);
    expect(refused.ok).toBe(false);
    expect(refused.document).toBe(doc);
  });

  it("#2271 replaces only the exact standalone missing-source row, with new Research provenance and no old trim", () => {
    const { doc, anchor, note, clip } = researchStashFixture();
    delete note.attachedFootage;
    delete clip.researchClip;
    delete clip.frameBinding;
    const original = structuredClone(clip);
    const missingFileId = researchId(990010);
    clip.payload.source = { kind: "media_reference", mediaReferenceId: missingFileId };
    const bundleId = researchId(990011);
    doc.stash!.push({ id: bundleId, rows: [clip], supportingItems: [] });
    doc.stashOutline!.push({ rowId: clip.id, kind: "clip", parentRowId: null, sectionId: null });
    const before = structuredClone(doc);
    const placement = { kind: "stash_replacement" as const, rowId: clip.id, expectedRowVersion: clip.version, missingFileId };
    const candidate = researchCandidate();
    const result = insertResearchClipBrowserV2(doc, candidate, request(placement), newIds(990100));
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const row = result.document.stash!.find(bundle => bundle.id === bundleId)!.rows[0];
    expect(row).toMatchObject({ id: clip.id, version: clip.version + 1, orderKey: clip.orderKey,
      researchClip: { clipId: candidate.id, clipVersion: candidate.version, loggedSelection: candidate.selection },
      payload: { payloadId: researchId(990101), pictureKind: "unresolved_visual" }, visualOnlyTiming: { kind: "visual_only" } });
    if (row.type !== "visual_only") throw Error("Expected clip");
    expect(row.visualOnlyTiming.selectedSourceRange).toBeUndefined();
    expect(row.frameBinding).toBeUndefined();
    expect(row.payload.payloadId).not.toBe(original.payload.payloadId);
    expect(result.document.stash!.slice(0, 2)).toEqual(before.stash!.slice(0, 2));
    expect(result.document.stashOutline).toEqual(before.stashOutline);
    expect(doc).toEqual(before);
    for (const bad of [{ ...placement, rowId: anchor.id }, { ...placement, expectedRowVersion: clip.version + 1 },
      { ...placement, missingFileId: researchId(990012) }]) {
      const refused = insertResearchClipBrowserV2(doc, candidate, request(bad), newIds(990200));
      expect(refused.ok).toBe(false);
      expect(refused.document).toEqual(before);
    }
    const binding = { clipId: candidate.id, clipVersion: candidate.version,
      mediaReferenceId: researchId(990013), loggedStartFrame: 0, loggedEndFrame: 96 };
    const refused = insertResearchClipBrowserV2(doc, candidate, { ...request(placement),
      trim: { mediaReferenceId: binding.mediaReferenceId, startFrame: 12, endFrame: 48 },
    }, newIds(990300), binding);
    expect(refused.ok).toBe(false);
    expect(refused.diagnostics[0]?.code).toBe("RESEARCH_TRIM_STALE");
    expect(refused.document).toBe(doc);
  });

  it("#2267 inserts new top notes and clips first, but appends in the named section", () => {
    const { doc, anchor, note } = researchStashFixture(false);
    const sectionId = researchId(910000);
    doc.stashSections = [{ id: sectionId, title: "Later", rowIds: [] }];
    doc.stashOutline![1]!.sectionId = sectionId;
    const before = structuredClone(doc);
    const top = researchNote(910100), later = researchNote(910200);
    const create = (row: typeof top, section: string | null, atStart = false) => ({
      kind: "create_stash_note" as const, row, bundleId: researchId(section === null ? 910300 : 910400),
      sectionId: section, parentRowId: null, afterRowId: null, ...(atStart ? { atStart: true as const } : {}),
    });
    const a = applyRowEditV2(doc, 0, create(top, null, true));
    expect(a.ok, JSON.stringify(a.diagnostics)).toBe(true);
    expect(a.document.stashOutline!.map(e => e.rowId)).toEqual([top.id, anchor.id, note.id]);
    const b = applyRowEditV2(a.document, 1, create(later, sectionId));
    expect(b.ok, JSON.stringify(b.diagnostics)).toBe(true);
    expect(b.document.stashOutline!.map(e => e.rowId)).toEqual([top.id, anchor.id, note.id, later.id]);
    const candidate = researchCandidate();
    const c = insertResearchClipBrowserV2(b.document, candidate,
      request({ kind: "stash", sectionId, noteRowId: null, replace: false }, 2), newIds(910500));
    expect(c.ok, JSON.stringify(c.diagnostics)).toBe(true);
    expect(c.document.stashOutline!.map(e => [e.rowId, e.sectionId])).toEqual([
      [top.id, null], [anchor.id, null], [note.id, sectionId], [later.id, sectionId], [researchId(910500), sectionId],
    ]);
    const d = insertResearchClipBrowserV2(c.document, candidate,
      request({ kind: "stash", sectionId: null, noteRowId: null, replace: false }, 3), newIds(910600));
    expect(d.ok, JSON.stringify(d.diagnostics)).toBe(true);
    expect(d.document.stashOutline![0]).toMatchObject({ rowId: researchId(910600), sectionId: null, kind: "clip" });
    expect(d.document.activeDraft).toEqual(before.activeDraft);
    expect(doc).toEqual(before);
    const invalid = applyRowEditV2(doc, 0, { ...create(top, null, true), afterRowId: anchor.id });
    expect(invalid.ok).toBe(false);
    expect(invalid.document).toEqual(before);
  });

  it("creates an independent source-unresolved footage row in an exact section gap", () => {
    const { doc, first, second } = fixture();
    const before = structuredClone(doc);
    const candidate = researchCandidate();
    const savedCandidate = structuredClone(candidate);
    const inserted = insertResearchClipBrowserV2(doc, candidate,
      request({ kind: "gap", destination: { sectionId: null, afterRowId: first.id, beforeRowId: second.id } }),
      newIds(900100));
    expect(inserted.ok, JSON.stringify(inserted.diagnostics)).toBe(true);
    expect(inserted.document.activeDraft.blocks.map((item) => item.id)).toEqual([
      first.id, researchId(900100), second.id,
    ]);
    const row = inserted.document.activeDraft.blocks[1];
    expect(row?.type).toBe("visual_only");
    if (row?.type !== "visual_only") return;
    expect(row.payload.payloadId).toBe(researchId(900101));
    expect(row.researchClip).toMatchObject({
      clipId: candidate.id, researchProjectId: candidate.projectId, clipVersion: candidate.version,
      englishText: candidate.englishText, video: candidate.video,
      loggedSelection: { text: candidate.selection.text, timingPrecision: "cue", exportStartMs: 500, exportEndMs: 4500 },
    });
    expect(row.researchGapAudioDefaultPending).toBe(true);
    expect(hasPendingResearchGapAudioDefaultV2(row)).toBe(true);
    expect(row.payload.audioPolicy).toBe("mute");
    expect(row.frameBinding).toBeUndefined();
    expect(row.visualOnlyTiming.selectedSourceRange).toBeUndefined();
    expect(inserted.document.rowEditRevision).toBe(1);
    expect(validateScriptDocumentV2(inserted.document).valid).toBe(true);
    expect(indexResearchClipUsageV2(inserted.document)[0]).toMatchObject({
      clipId: candidate.id, scriptCount: 1, stashCount: 1,
      scriptUses: [{ rowId: row.id, placementId: row.id, kind: "visual_only" }],
    });
    expect(doc).toEqual(before);
    expect(candidate).toEqual(savedCandidate);
    candidate.video.title = "updated upstream";
    expect(transcriptResearchClipV2(row.researchClip)?.video.title).toBe(savedCandidate.video.title);
  });

  it("retains the pending Full default when the exact Draft row moves to another gap", () => {
    const { doc, first, second } = fixture();
    const result = insertResearchClipBrowserV2(doc, researchCandidate(),
      request({ kind: "gap", destination: { sectionId: null, afterRowId: first.id, beforeRowId: second.id } }),
      newIds(900100));
    expect(result.ok).toBe(true);
    const row = result.document.activeDraft.blocks[1]!;
    const moved = applyRowEditV2(result.document, 1, {
      kind: "move_rows", rowIds: [row.id],
      destination: { sectionId: null, afterRowId: second.id, beforeRowId: null },
    });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    expect(moved.document.activeDraft.blocks.map(block => block.id)).toEqual([first.id, second.id, row.id]);
    const pending = moved.document.activeDraft.blocks[2];
    expect(pending).toEqual(row);
    expect(pending?.type === "visual_only" && hasPendingResearchGapAudioDefaultV2(pending)).toBe(true);
    const stashed = applyRowEditV2(moved.document, 2, {
      kind: "stash_rows", rowIds: [row.id], bundleId: researchId(900900),
    });
    expect(stashed.ok, JSON.stringify(stashed.diagnostics)).toBe(true);
    const saved = stashed.document.stash?.flatMap(bundle => bundle.rows).find(block => block.id === row.id);
    expect(saved?.type === "visual_only" && saved.researchGapAudioDefaultPending).toBeUndefined();
  });

  it("creates an authorized Stash clip and replaces an attached clip without changing Draft", () => {
    const { doc, note } = researchStashFixture();
    const candidate = researchCandidate();
    const source = structuredClone(doc);
    const placement = { kind: "stash" as const, sectionId: null, noteRowId: note.id, replace: true };
    const result = insertResearchClipBrowserV2(doc, candidate, request(placement), newIds(900500));
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.document.activeDraft).toEqual(doc.activeDraft);
    const rows = result.document.stash!.flatMap((bundle) => bundle.rows);
    const updated = rows.find((row) => row.id === note.id);
    expect(updated?.type === "narration" && updated.attachedFootage?.clip.researchClip?.clipId).toBe(candidate.id);
    expect(updated?.type === "narration" && updated.attachedFootage?.clip.researchGapAudioDefaultPending).toBeUndefined();
    expect(result.document.stashOutline).toContainEqual({
      rowId: note.attachedFootage!.clip.id, kind: "clip", sectionId: null, parentRowId: note.id,
    });
    expect(result.rowCommands?.map(({ kind }) => kind)).toEqual(["create_stash_clip", "replace_stash_footage"]);
    const stale = insertResearchClipBrowserV2(doc, candidate, request({ ...placement, replace: false }), newIds(900600));
    expect(stale).toMatchObject({ ok: false, document: source, diagnostics: [{ code: "STASH_ATTACHMENT_CHANGED" }] });
    expect(doc).toEqual(source);
  });

  it("places a Research visual on chosen spoken words and preserves On Camera coverage", () => {
    const { doc, first } = fixture();
    const before = structuredClone(doc);
    const result = insertResearchClipBrowserV2(doc, researchCandidate(), request(words(first)), newIds(900200));
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const row = result.document.activeDraft.blocks[0];
    expect(row?.type).toBe("narration");
    if (row?.type !== "narration") return;
    expect(result.document.rowEditRevision).toBe(1);
    expect(row.version).toBe(first.version + 1);
    expect(row.primaryVisualSequence?.version).toBe(first.primaryVisualSequence!.version + 1);
    expect(row.unattachedVisuals).toBeUndefined();
    const clipSlots = row.primaryVisualSequence!.slots.filter((slot) =>
      slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.researchClip);
    expect(clipSlots).toHaveLength(1);
    const clipSlot = clipSlots[0]!;
    if (clipSlot.kind !== "content" || clipSlot.payload.kind !== "visual") return;
    expect(clipSlot.id).toBe(researchId(900203));
    expect(transcriptResearchClipV2(clipSlot.payload.researchClip)?.loggedSelection.text).toBe("Research transcript");
    expect(clipSlot.payload.sourceUsage).toBeNull();
    expect(clipSlot.payload.selectedSourceRange).toBeUndefined();
    expect(clipSlot.payload.frameBinding).toBeUndefined();
    expect(row.primaryVisualSequence!.slots.some((slot) =>
      slot.kind === "content" && slot.payload.kind === "on_camera")).toBe(true);
    expect(indexResearchClipUsageV2(result.document)[0]?.scriptUses).toEqual([
      { rowId: first.id, placementId: clipSlot.id, kind: "primary", rowExcerpt: first.text },
    ]);
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
    expect(doc).toEqual(before);
  });

  it("creates a waiting visual without altering narration words, and independent repeated uses", () => {
    const { doc, first, second } = fixture();
    const before = structuredClone(doc);
    const incoming = request({
      kind: "unattached", rowId: first.id, expectedRowVersion: first.version,
      expectedSequenceVersion: first.primaryVisualSequence!.version,
    });
    const one = insertResearchClipBrowserV2(doc, researchCandidate(), incoming, newIds(900300));
    expect(one.ok, JSON.stringify(one.diagnostics)).toBe(true);
    const row = one.document.activeDraft.blocks[0];
    expect(row?.type).toBe("narration");
    if (row?.type !== "narration") return;
    expect(one.document.rowEditRevision).toBe(1);
    expect(row.version).toBe(first.version + 1);
    expect(row.primaryVisualSequence?.version).toBe(first.primaryVisualSequence!.version + 1);
    expect(row.primaryVisualSequence?.slots).toEqual(first.primaryVisualSequence?.slots);
    expect(row.tokens).toEqual(first.tokens);
    expect(row.unattachedVisuals).toHaveLength(1);
    expect(row.unattachedVisuals?.[0]).toMatchObject({
      slotId: researchId(900303), version: 1,
      payload: { payloadId: researchId(900301), pictureKind: "unresolved_visual", sourceUsage: null },
    });
    const two = insertResearchClipBrowserV2(one.document, researchCandidate(), request({
      kind: "unattached", rowId: second.id, expectedRowVersion: second.version,
      expectedSequenceVersion: second.primaryVisualSequence!.version,
    }, 1), newIds(900400));
    expect(two.ok, JSON.stringify(two.diagnostics)).toBe(true);
    expect(two.document.rowEditRevision).toBe(2);
    expect(indexResearchClipUsageV2(two.document)[0]).toMatchObject({
      scriptCount: 2, stashCount: 1,
      scriptUses: [
        { placementId: researchId(900303), kind: "unattached", rowId: first.id },
        { placementId: researchId(900403), kind: "unattached", rowId: second.id },
      ],
    });
    expect(validateScriptDocumentV2(two.document).valid).toBe(true);
    expect(doc).toEqual(before);
  });

  it("refuses stale clip/project, document/row/sequence, gap and token identities atomically", () => {
    const { doc, first, second } = fixture();
    const before = structuredClone(doc);
    const candidate = researchCandidate();
    const selected = words(first);
    const invalid = [
      { ...request(selected), clipId: researchId(990001) },
      { ...request(selected), researchProjectId: researchId(990002) },
      { ...request(selected), clipVersion: candidate.version + 1 },
      request(selected, 1),
      request({ ...selected, expectedRowVersion: first.version + 1 }),
      request({ ...selected, expectedSequenceVersion: first.primaryVisualSequence!.version + 1 }),
      request({ ...selected, rowId: second.id, startTokenId: first.tokens[0]!.id }),
      request({ ...selected, startTokenId: researchId(990003) }),
      request({ ...selected, startTokenId: first.tokens[1]!.id, endTokenId: first.tokens[0]!.id }),
      request({ kind: "unattached", rowId: researchId(720100), expectedRowVersion: 1, expectedSequenceVersion: 1 }),
      request({ kind: "gap", destination: { sectionId: null, afterRowId: first.id, beforeRowId: researchId(990004) } }),
    ];
    for (const bad of invalid) {
      const result = insertResearchClipBrowserV2(doc, candidate, bad, newIds(900500));
      expect(result.ok, JSON.stringify(bad)).toBe(false);
      expect(result.document, JSON.stringify(bad)).toBe(doc);
      expect(result.diagnostics.length).toBeGreaterThan(0);
      expect(doc).toEqual(before);
    }
    // Reject collisions at the Research insertion boundary, rather than only
    // relying on the downstream document validator to catch them later.
    for (const duplicate of [first.id, doc.stash![0]!.rows[0].id, candidate.id, researchId(990005)]) {
      const result = insertResearchClipBrowserV2(doc, candidate, request(selected), () => duplicate);
      expect(result.ok).toBe(false);
      expect(result.document).toBe(doc);
      expect(result.diagnostics[0]?.code).toBe("RESEARCH_INSERT_INVALID");
      expect(result.diagnostics[0]?.message).toContain("unused UUID");
    }
  });
});

describe("bound waiting clip checkpoint", () => {
  it("leaves an ordinary unbound insertion unresolved instead of inventing a trim", () => {
    const { doc, first } = fixture();
    const inserted = insertResearchClipBrowserV2(doc, researchCandidate(), request(words(first)), newIds(900600));
    expect(inserted.ok, JSON.stringify(inserted.diagnostics)).toBe(true);
    const result = applyRowEditV2(inserted.document, 1, {
      kind: "trim_research_clip", payloadId: researchId(900601), edge: "reset",
    });
    expect(result.diagnostics[0]?.code).toBe("RESEARCH_CLIP_TRIM_INVALID");
    expect(result.document).toEqual(inserted.document);
  });

  it("retains the bound selection when attaching a trimmed waiting use to words", () => {
    const { doc, row, second } = boundPrimaryFixture();
    const result = applyRowEditV2(doc, 0, { kind: "trim_research_clip", payloadId: second.payload.payloadId,
      edge: "range", startFrame: 34, endFrame: 48 });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const waitingRow = result.document.activeDraft.blocks[0];
    if (waitingRow?.type !== "narration") throw new Error("Missing waiting row");
    const waiting = waitingRow.unattachedVisuals![0]!;
    const attached = applyVisualSequenceEditV2(result.document, waitingRow.primaryVisualSequence!.version, {
      kind: "attach_visual_to_words", blockId: row.id, slotId: waiting.slotId,
      startTokenId: row.tokens[1]!.id, endTokenId: row.tokens[1]!.id,
    });
    expect(attached.ok, JSON.stringify(attached.diagnostics)).toBe(true);
    const placed = attached.document.activeDraft.blocks[0];
    if (placed?.type !== "narration") throw new Error("Missing placed row");
    const slot = placed.primaryVisualSequence!.slots.find(item => item.id === waiting.slotId);
    expect(slot).toMatchObject({ payload: waiting.payload });
    expect(placed.unattachedVisuals?.some(item => item.slotId === waiting.slotId) ?? false).toBe(false);
    expect(placed.tokens).toEqual(row.tokens);
    const trimmedAgain = applyRowEditV2(attached.document, attached.document.rowEditRevision ?? 0, {
      kind: "trim_research_clip", payloadId: second.payload.payloadId, edge: "range", startFrame: 36, endFrame: 45,
    });
    expect(trimmedAgain.ok, JSON.stringify(trimmedAgain.diagnostics)).toBe(true);
    const edited = trimmedAgain.document.activeDraft.blocks[0];
    if (edited?.type !== "narration") throw new Error("Missing edited row");
    expect(edited.primaryVisualSequence!.slots.find(item => item.id === waiting.slotId)).toEqual({
      ...slot, version: slot!.version + 1, payload: { ...waiting.payload,
        sourceUsage: { sourceInFrame: 36 }, selectedSourceRange: { startFrame: 36, durationFrames: 9 },
      },
    });
  });
});
