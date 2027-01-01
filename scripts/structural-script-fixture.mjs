/* global structuredClone */
// #1822: report-only complex-script workload, deliberately separate from DF-80.
import assert from "node:assert/strict";
import { blankNarrationRow, seedId } from "./seed-design-script.mjs";

export const STRUCTURAL_SIZES = [300, 600];
const WORDS = ["harbor", "ferry", "keeper", "archive", "bell", "boat", "channel", "ledger"];

function rowFor(key, i) {
  const row = blankNarrationRow(key);
  // Some long rows share exactly the first/last five words; the Sorting list
  // must preserve its distinguishing phrase, including matches in Stash.
  row.text = i % 8 === 0
    ? `The harbor gate opened at scene ${i} while the ferry came back home`
    : `Scene ${i} ${WORDS[i % WORDS.length]} dawn`;
  row.tokens = [...row.text.matchAll(/\S+/gu)].map(({ 0: value, index }, j) => ({
    id: seedId(key, "token", String(j)), value, startOffset: index, endOffset: index + value.length,
  }));
  const anchor = index => ({
    blockId: row.id, tokenId: row.tokens[index].id, affinity: "before",
    quotedWord: row.tokens[index].value, anchorVersion: row.version,
  });
  // A real primary sequence with two anchored cards on some rows, not
  // decorative DOM or made-up media provenance. No remote media is needed.
  if (i % 2 === 0) {
    for (const index of i % 8 === 0 ? [2, 5] : [2]) {
      const description = `Find archive view ${i}-${index}`;
      row.primaryVisualSequence.slots.push({
        id: seedId(key, "slot", String(index)), kind: "content", relation: { kind: "sequential" },
        boundaryBefore: { kind: "spoken_word", anchor: anchor(index) },
        payload: { kind: "visual", payloadId: seedId(key, "picture", String(index)),
          pictureKind: "unresolved_visual", source: { kind: "unresolved_visual", description },
          sourceUsage: null, audioPolicy: "mute" },
        playoutPolicy: "match_structural_interval", version: 1,
      });
    }
  }
  if (i % 4 === 0) {
    row.notes = [`Check scene ${i}`];
    const first = row.tokens[1], last = row.tokens[2];
    row.annotations = [{
      id: seedId(key, "note"), kind: "performance_note", value: "Pause briefly",
      includeInPrompter: true, version: 1,
      range: { blockId: row.id, startTokenId: first.id, endTokenId: last.id,
        startAffinity: "before", endAffinity: "after",
        quotedText: row.text.slice(first.startOffset, last.endOffset), anchorVersion: row.version },
    }];
  }
  return row;
}

// The isolated presentation host provides an actual prepared synthetic
// Research clip. Preserve its exact existing row/placement and project IDs.
// All remaining rows, sections, notes and Stash IDs are deterministic.
export function complexScript(base, size) {
  assert.ok(STRUCTURAL_SIZES.includes(size), "expected 300 or 600 active rows");
  assert.ok(base.activeDraft.blocks.length < size);
  assert.ok(!base.stash?.length, "the prepared basis must not contain Stash");
  const doc = structuredClone(base);
  const blocks = doc.activeDraft.blocks;
  const count = size - blocks.filter(row => row.type !== "section").length;
  const sectionSize = 25;
  for (let i = 0; i < count; i++) {
    if (i % sectionSize === 0) {
      const id = seedId("structural", String(size), "section", String(i));
      blocks.push({ type: "section", id, orderKey: "section-" + id, title: `Part ${i / sectionSize + 1}`, version: 1 });
    }
    blocks.push(rowFor(`structural-${size}-draft-${i}`, i));
  }
  const parked = Array.from({ length: size / 25 }, (_, i) => rowFor(`structural-${size}-stash-${i}`, i * 8));
  doc.stash = parked.map((row, i) => ({
    id: seedId("structural", String(size), "bundle", String(i)), rows: [row], supportingItems: [],
  }));
  doc.stashOutline = parked.map(row => ({ rowId: row.id, kind: "row", parentRowId: null, sectionId: null }));
  return doc;
}

export const activeIds = doc => doc.activeDraft.blocks.filter(row => row.type !== "section").map(row => row.id);
export const stashIds = doc => (doc.stash ?? []).flatMap(bundle => bundle.rows.map(row => row.id));
const blockOf = (doc, id) => doc.activeDraft.blocks.find(row => row.id === id);
const parkedOf = (doc, id) => (doc.stash ?? []).flatMap(bundle => bundle.rows).find(row => row.id === id);

// Exact order oracle, independent of the product's move implementation.
export function movedOrder(ids, selected, before) {
  assert.ok(selected.length && new Set(selected).size === selected.length && selected.every(id => ids.includes(id)));
  assert.ok(ids.includes(before) && !selected.includes(before));
  const rest = ids.filter(id => !selected.includes(id));
  rest.splice(rest.indexOf(before), 0, ...selected);
  return rest;
}

export function targets(doc) {
  const blocks = doc.activeDraft.blocks;
  const section = blocks.findIndex(row => row.type === "section");
  const next = blocks.findIndex((row, i) => i > section && row.type === "section");
  assert.ok(section >= 0 && next > section + 5);
  return {
    moveIds: [blocks[section + 1].id, blocks[section + 2].id],
    destination: { sectionId: blocks[next].id, beforeRowId: blocks[next + 1].id },
    stashId: blocks[section + 1].id, // an anchored, annotated row
    clipRowId: blocks[section + 4].id, // a simple row, untouched by the move
  };
}

const without = (value, ...keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
const sameOtherBlocks = (before, after, changed) => {
  const excluded = new Set(changed);
  const unchanged = doc => doc.activeDraft.blocks.filter(row => !excluded.has(row.id));
  assert.deepEqual(unchanged(after), unchanged(before), "unrelated rows, sections, cards, tokens or anchors changed");
};

export function assertMoved(before, after, selected, beforeId) {
  assert.deepEqual(activeIds(after), movedOrder(activeIds(before), selected, beforeId), "incorrect saved order");
  const byId = new Map(before.activeDraft.blocks.map(row => [row.id, row]));
  for (const row of after.activeDraft.blocks) assert.deepEqual(row, byId.get(row.id), "a moved or unrelated block changed content");
  // Section membership is part of the exact move, not just relative row order.
  const expectedBlocks = before.activeDraft.blocks.filter(row => !selected.includes(row.id));
  expectedBlocks.splice(expectedBlocks.findIndex(row => row.id === beforeId), 0, ...selected.map(id => byId.get(id)));
  assert.deepEqual(after.activeDraft.blocks, expectedBlocks);
  assert.deepEqual(without(after, "activeDraft", "rowEditRevision"), without(before, "activeDraft", "rowEditRevision"));
  assert.deepEqual(after.activeDraft.supportingItems, before.activeDraft.supportingItems);
}

export function assertStashed(before, after, id) {
  const row = blockOf(before, id);
  assert.ok(row && !blockOf(after, id));
  assert.deepEqual(parkedOf(after, id), row, "Stash must preserve authored row, tokens, visual anchors and annotations");
  sameOtherBlocks(before, after, [id]);
  assert.deepEqual(stashIds(after).filter(item => item !== id), stashIds(before));
  assert.deepEqual(after.stash.filter(bundle => !bundle.rows.some(item => item.id === id)), before.stash);
  assert.deepEqual(after.stashOutline.filter(item => item.rowId !== id), before.stashOutline);
  assert.deepEqual(after.activeDraft.supportingItems, before.activeDraft.supportingItems);
  assert.deepEqual(without(after, "activeDraft", "rowEditRevision", "stash", "stashOutline"),
    without(before, "activeDraft", "rowEditRevision", "stash", "stashOutline"));
}

export function assertRestored(before, after, id, gap) {
  const parked = parkedOf(before, id), restored = blockOf(after, id);
  assert.ok(parked && restored && !parkedOf(after, id));
  const outline = before.stashOutline.find(entry => entry.rowId === id);
  assert.ok(outline?.kind === "row" && outline.parentRowId === null &&
    !before.stashOutline.some(entry => entry.parentRowId === id), "expected a standalone saved row");
  // Standalone rows use restore_stash_rows. That path moves the exact row;
  // placement provenance is for compact/nested items, not an ordinary restore.
  assert.deepEqual(restored, parked, "ordinary restore changed the saved row or added provenance");
  sameOtherBlocks(before, after, [id]);
  const blocks = after.activeDraft.blocks, at = blocks.findIndex(row => row.id === id);
  assert.equal(blocks.slice(0, at).findLast(row => row.type === "section")?.id ?? null, gap.sectionId);
  const adjacent = row => row && row.type !== "section" ? row.id : null;
  assert.equal(adjacent(blocks[at - 1]), gap.afterRowId);
  assert.equal(adjacent(blocks[at + 1]), gap.beforeRowId);
  assert.deepEqual(after.stash, before.stash.filter(bundle => !bundle.rows.some(item => item.id === id)));
  assert.deepEqual(after.stashOutline, before.stashOutline.filter(item => item.rowId !== id));
  assert.deepEqual(after.activeDraft.supportingItems, before.activeDraft.supportingItems);
  assert.deepEqual(without(after, "activeDraft", "rowEditRevision", "stash", "stashOutline"),
    without(before, "activeDraft", "rowEditRevision", "stash", "stashOutline"));
}

export function assertPlaced(before, after, id, pin) {
  const row = blockOf(before, id), placed = blockOf(after, id);
  assert.ok(row && placed);
  sameOtherBlocks(before, after, [id]);
  const prior = row.unattachedVisuals ?? [], next = placed.unattachedVisuals ?? [];
  assert.equal(next.length, prior.length + 1);
  assert.deepEqual(next.slice(0, prior.length), prior);
  const added = next.at(-1);
  assert.ok(added.slotId && added.payload?.payloadId);
  // This placement freezes the Research pin; verified Timeline frames are
  // bound separately. Check that the saved occurrence never invents a binding.
  assert.equal(added.payload.pictureKind, "unresolved_visual");
  assert.equal(added.payload.source?.kind, "unresolved_visual");
  assert.equal(added.payload.frameBinding, undefined);
  assert.equal(added.payload.selectedSourceRange, undefined);
  const actual = added.payload.researchClip;
  assert.ok(actual, "placed visual has no frozen Research pin");
  assert.deepEqual([actual.researchProjectId, actual.clipId, actual.clipVersion],
    [pin.researchProjectId, pin.clipId, pin.clipVersion]);
  assert.deepEqual(without(placed, "unattachedVisuals", "version", "primaryVisualSequence"),
    without(row, "unattachedVisuals", "version", "primaryVisualSequence"));
  assert.deepEqual(without(placed.primaryVisualSequence, "version"), without(row.primaryVisualSequence, "version"));
  assert.deepEqual(after.activeDraft.supportingItems, before.activeDraft.supportingItems);
  assert.deepEqual(without(after, "activeDraft", "rowEditRevision"), without(before, "activeDraft", "rowEditRevision"));
  return added.payload.payloadId;
}
