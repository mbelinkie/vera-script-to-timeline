import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { describe, expect, it } from "vitest";

import { applyExtrasHistory } from "../src/extras-history.js";
import { direction, duplicateFixture, id, parkedFixture, valid } from "./extras-direct-fixture.js";

function apply(from: ScriptDocumentV2, to: ScriptDocumentV2, current: ScriptDocumentV2) {
  const inputs = JSON.stringify([from, to, current]);
  const result = applyExtrasHistory(from, to, current);
  expect(JSON.stringify([from, to, current])).toBe(inputs);
  return result;
}

function replay(from: ScriptDocumentV2, to: ScriptDocumentV2, current: ScriptDocumentV2) {
  const result = apply(from, to, current);
  expect(result).not.toBeNull();
  valid(result!);
  expect(result!.rowEditRevision).toBe((current.rowEditRevision ?? 0) + 1);
  return result!;
}

function roundTrip(before: ScriptDocumentV2, after: ScriptDocumentV2) {
  const forward = replay(before, after, before);
  expect(forward).toEqual({ ...after, rowEditRevision: (before.rowEditRevision ?? 0) + 1 });
  const inverse = replay(after, before, forward);
  expect(inverse).toEqual({ ...before, rowEditRevision: forward.rowEditRevision! + 1 });
  const redo = replay(before, after, inverse);
  expect(redo).toEqual({ ...after, rowEditRevision: inverse.rowEditRevision! + 1 });
}

describe("direct Extras history three-way replay", () => {
  it("round-trips actual stash and duplicate snapshots with exact content and monotonic revisions", () => {
    const { original, before } = parkedFixture();
    roundTrip(original, before);
    const duplicate = duplicateFixture();
    roundTrip(duplicate.before, duplicate.after);
  });

  it("preserves peer title, retained-row edit and insertion during undo and redo", () => {
    const { before, after, left } = duplicateFixture();
    const peer = structuredClone(after);
    peer.title = "Peer title";
    const edited = { ...left, text: "Peer revised direction", version: 2 };
    const added = direction(703);
    peer.activeDraft.blocks[1] = edited;
    peer.activeDraft.blocks.push(added);
    peer.rowEditRevision = 10;
    valid(peer);
    const inverse = replay(after, before, peer);
    const expected = structuredClone(before);
    expected.title = peer.title;
    expected.activeDraft.blocks[1] = edited;
    expected.activeDraft.blocks.push(added);
    expect(inverse).toEqual({ ...expected, rowEditRevision: 11 });
    expect(replay(before, after, inverse)).toEqual({ ...peer, rowEditRevision: 12 });
  });

  it("refuses edited removal targets and existing inserted IDs", () => {
    const { before, after, clone } = duplicateFixture();
    const edited = structuredClone(after);
    edited.activeDraft.blocks[2] = { ...clone, notes: ["peer changed the copy"] };
    valid(edited);
    expect(apply(after, before, edited)).toBeNull();
    const collision = structuredClone(before);
    collision.activeDraft.blocks.push({ ...direction(704), id: clone.id });
    valid(collision);
    expect(apply(before, after, collision)).toBeNull();
  });

  it("refuses reversed retained neighbors and a gap moved into another section", () => {
    const { before, after, left, right } = duplicateFixture();
    const reversed = structuredClone(before);
    reversed.activeDraft.blocks.splice(1, 2, right, left);
    valid(reversed);
    expect(apply(before, after, reversed)).toBeNull();
    const moved = structuredClone(before);
    moved.activeDraft.blocks.splice(1, 0, { type: "section", id: id(705), title: "Peer section", orderKey: "2", version: 1 });
    valid(moved);
    expect(apply(before, after, moved)).toBeNull();
  });

  it("refuses a new validator error caused by an otherwise valid peer's nested-ID collision", () => {
    const { before, after, clone } = duplicateFixture();
    const peer = structuredClone(before);
    peer.activeDraft.blocks.push({ ...direction(706), id: clone.tokens[0]!.id });
    valid(peer);
    // The inserted row ID is absent, but its token would alias the peer row ID.
    expect(apply(before, after, peer)).toBeNull();
  });

  it("refuses revision overflow without changing any snapshot", () => {
    const { before, after } = duplicateFixture();
    expect(apply(before, after, { ...before, rowEditRevision: Number.MAX_SAFE_INTEGER })).toBeNull();
  });
});
