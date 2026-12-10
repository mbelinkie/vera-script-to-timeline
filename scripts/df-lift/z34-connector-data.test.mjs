import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { connectorRow, savedConnectors } from "../../packages/project-service-host/browser/next/z34-connector-data.js";

const fixture = name => JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/" + name + ".input.golden.json", import.meta.url), "utf8")).document;
const sample = () => fixture("root-child-overlay-return");
const row = () => {
  const block = sample().activeDraft.blocks[0];
  // The golden has a start plus duration (no exact closing word). Construct
  // the separate fully word-anchored variant, as in the actual graphic seed.
  const event = block.overlayEvents[0];
  delete event.timing.durationMs;
  const token = block.tokens.at(-1);
  event.timing.end = { kind: "audible_word_end", anchor: {
    ...event.timing.start.anchor, tokenId: token.id, quotedWord: token.value, affinity: "after",
  } };
  return block;
};

test("saved occurrence range aggregates interrupted appearances without confusing slots, payloads or overlays", () => {
  const block = row(), [parent, child] = block.primaryVisualSequence.slots;
  const ranges = connectorRow(block);
  const main = ranges.find(r => r.occurrenceId === parent.id);
  assert.equal(main.payloadId, parent.payload.payloadId);
  assert.equal(main.kind, "footage");
  assert.deepEqual(main.appearances.map(a => [a.start, a.end]), [[0, 1], [2, 3]]);
  assert.equal(main.startTokenId, block.tokens[0].id);
  assert.equal(main.lastTokenId, block.tokens[2].id);
  assert.ok(!ranges.some(r => r.occurrenceId === child.id), "OC has no range");
  assert.ok(ranges.some(r => r.kind === "overlay"));
  assert.equal(new Set(ranges.map(r => r.occurrenceId)).size, ranges.length);
});

test("wordless, excluded, direction, stale anchors and ambiguous identities do not invent targets", () => {
  for (const block of [{ ...row(), tokens: [], text: "" }, { ...row(), state: "excluded" },
    { ...row(), plainDirection: true }, { ...row(), type: "direction" }]) assert.deepEqual(connectorRow(block), []);
  assert.ok(!connectorRow(sample().activeDraft.blocks[0]).some(r => r.kind === "overlay"), "duration alone is not an exact closing word");
  const block = row();
  block.tokens.push(block.tokens[0]);
  assert.deepEqual(connectorRow(block), []);
  const stale = row();
  stale.primaryVisualSequence.slots[1].boundaryBefore.anchor.quotedWord = "not saved";
  assert.ok(!connectorRow(stale).some(r => r.kind !== "overlay"));
  const foreign = row();
  foreign.overlayEvents[0].timing.start.anchor.blockId = "foreign";
  assert.ok(!connectorRow(foreign).some(r => r.kind === "overlay"));
  const unresolved = row();
  unresolved.primaryVisualSequence.slots[2].inpoint = null;
  assert.deepEqual(connectorRow(unresolved).find(r => r.kind === "footage").appearances.map(a => [a.start, a.end]), [[0, 1]]);
  const document = sample();
  document.activeDraft.blocks.push(document.activeDraft.blocks[0]);
  assert.throws(() => savedConnectors(document), /duplicate/);
});

test("canonical parity for exact saved structural ranges, separate appearances and timed overlay identities", () => {
  const samples = Object.fromEntries(["root-child-overlay-return", "flat", "narrated-image-still-holds"].map(name => {
    const document = fixture(name);
    if (name === "root-child-overlay-return") document.activeDraft.blocks[0] = row();
    return [name, document];
  }));
  // The canonical projection is TypeScript, so it runs in its own tsx process (as in z35-oracle).
  const oracle = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    const samples = JSON.parse(readFileSync(0, "utf8"));
    console.log(JSON.stringify(Object.fromEntries(Object.entries(samples).map(([name, document]) =>
      [name, projectPrimarySequenceV2(document)]))));
  `], { input: JSON.stringify(samples), encoding: "utf8" }));
  for (const [name, document] of Object.entries(samples)) {
    const projected = oracle[name];
    const actual = savedConnectors(document);
    for (const projectedRow of projected.rows) {
      const observed = actual.filter(r => r.rowId === projectedRow.blockId);
      assert.deepEqual(observed.filter(r => r.kind !== "overlay").map(r => [
        r.occurrenceId, r.payloadId, r.start, r.end, r.startTokenId, r.lastTokenId,
      ]).sort(), projectedRow.brackets.map(b => [
        b.slotId, b.payloadId, b.startTokenIndex, b.endTokenIndexExclusive, b.startTokenId, b.lastTokenId,
      ]).sort(), name + " brackets");
      for (const range of observed.filter(r => r.kind !== "overlay")) {
        assert.deepEqual(range.appearances.map(a => [a.start, a.end, a.startTokenId]),
          projectedRow.appearances.filter(a => a.slotId === range.occurrenceId)
            .map(a => [a.startTokenIndex, a.endTokenIndexExclusive, a.startTokenId]));
        assert.equal(range.ordinal, projectedRow.slots.find(s => s.slotId === range.occurrenceId).humanOrdinal);
      }
      for (const range of observed.filter(r => r.kind === "overlay")) {
        const event = projectedRow.overlays.find(o => o.overlayEventId === range.occurrenceId);
        assert.deepEqual([range.payloadId, range.ordinal, range.start, range.end - 1],
          [event.payloadId, event.humanOrdinal, event.startTokenIndex, event.endTokenIndex]);
      }
    }
  }
});
