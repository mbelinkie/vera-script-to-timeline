/* global structuredClone */
import assert from "node:assert/strict";
import { test } from "node:test";
import { blankNarrationRow } from "./seed-design-script.mjs";
import { complexScript, activeIds, stashIds, targets, movedOrder, assertMoved,
  assertStashed, assertRestored, assertPlaced } from "./structural-script-fixture.mjs";
import { instrumentStructuralRequest, structuralRequestKind } from "./structural-script-server.mjs";
import { sample, summarize } from "./structural-script.mjs";

const base = { id: "fixture", activeDraft: { blocks: [blankNarrationRow("existing")], supportingItems: [] } };
const fixture = () => complexScript(base, 300);

test("300/600 row fixtures are deterministic, independently owned and densely anchored", () => {
  for (const size of [300, 600]) {
    const doc = complexScript(base, size);
    assert.deepEqual(doc, complexScript(base, size));
    assert.equal(activeIds(doc).length, size);
    assert.equal(stashIds(doc).length, size / 25);
    assert.deepEqual(doc.activeDraft.blocks[0], base.activeDraft.blocks[0]);
    assert.notEqual(doc.activeDraft.blocks[0], base.activeDraft.blocks[0]);
    const rows = [...doc.activeDraft.blocks, ...doc.stash.flatMap(b => b.rows)].filter(r => r.type === "narration");
    const ids = [];
    for (const row of rows) {
      ids.push(row.id, row.primaryVisualSequence.id, ...row.tokens.map(t => t.id));
      for (const token of row.tokens) assert.equal(row.text.slice(token.startOffset, token.endOffset), token.value);
      for (const slot of row.primaryVisualSequence.slots) {
        ids.push(slot.id);
        if (slot.payload.payloadId) ids.push(slot.payload.payloadId);
        if (slot.boundaryBefore.anchor) {
          const anchor = slot.boundaryBefore.anchor;
          assert.equal(anchor.blockId, row.id);
          assert.equal(row.tokens.find(t => t.id === anchor.tokenId)?.value, anchor.quotedWord);
        }
      }
      for (const annotation of row.annotations ?? []) {
        ids.push(annotation.id);
        const r = annotation.range;
        assert.equal(r.blockId, row.id);
        const start = row.tokens.find(t => t.id === r.startTokenId), end = row.tokens.find(t => t.id === r.endTokenId);
        assert.equal(row.text.slice(start.startOffset, end.endOffset), r.quotedText);
      }
    }
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(rows.filter(r => r.primaryVisualSequence.slots.length > 1).length >= size / 2);
    assert.ok(rows.filter(r => r.annotations?.length).length >= size / 4);
  }
  assert.throws(() => complexScript(base, 301));
});

test("move oracle requires exact identities, section and anchor content", () => {
  const before = fixture(), after = structuredClone(before), t = targets(before);
  const selected = after.activeDraft.blocks.filter(r => t.moveIds.includes(r.id));
  after.activeDraft.blocks = after.activeDraft.blocks.filter(r => !t.moveIds.includes(r.id));
  after.activeDraft.blocks.splice(after.activeDraft.blocks.findIndex(r => r.id === t.destination.beforeRowId), 0, ...selected);
  assertMoved(before, after, t.moveIds, t.destination.beforeRowId);
  assert.deepEqual(activeIds(after), movedOrder(activeIds(before), t.moveIds, t.destination.beforeRowId));
  selected[0].primaryVisualSequence.slots[1].boundaryBefore.anchor.quotedWord = "corrupt";
  assert.throws(() => assertMoved(before, after, t.moveIds, t.destination.beforeRowId));
  assert.throws(() => movedOrder(["a", "b"], ["a", "a"], "b"));
});

test("stash and restore oracles reject changed tokens and incorrect destination", () => {
  const before = fixture(), stashed = structuredClone(before), id = targets(before).stashId;
  const index = stashed.activeDraft.blocks.findIndex(r => r.id === id);
  const gap = { sectionId: stashed.activeDraft.blocks[index - 1].id, afterRowId: null, beforeRowId: stashed.activeDraft.blocks[index + 1].id };
  const [row] = stashed.activeDraft.blocks.splice(index, 1);
  stashed.stash.push({ id: "bundle", rows: [row], supportingItems: [], originalGap: gap });
  stashed.stashOutline.push({ rowId: id, kind: "row", parentRowId: null, sectionId: null });
  assertStashed(before, stashed, id);
  const restored = structuredClone(stashed);
  const returned = restored.stash.pop().rows[0];
  restored.stashOutline.pop();
  restored.activeDraft.blocks.splice(index, 0, returned);
  assertRestored(stashed, restored, id, gap);
  assert.throws(() => assertRestored(stashed, restored, id, { ...gap, sectionId: "wrong" }));
  returned.stashOrigin = { kind: "row", returnEligible: true };
  assert.throws(() => assertRestored(stashed, restored, id, gap), /added provenance/);
  delete returned.stashOrigin;
  returned.tokens[0].value = "corrupt";
  assert.throws(() => assertRestored(stashed, restored, id, gap), /changed the saved row/);
  row.tokens[0].value = "corrupt";
  assert.throws(() => assertStashed(before, stashed, id));
});

test("clip oracle requires new placement and matching exact clip pin, not just row count", () => {
  const before = fixture(), after = structuredClone(before), id = targets(before).clipRowId;
  const row = after.activeDraft.blocks.find(r => r.id === id);
  const pin = { researchProjectId: "research", clipId: "clip", clipVersion: 2 };
  const payload = { payloadId: "payload", pictureKind: "unresolved_visual",
    source: { kind: "unresolved_visual" }, researchClip: { ...pin } };
  row.unattachedVisuals = [{ slotId: "slot", payload }];
  assert.equal(assertPlaced(before, after, id, pin), "payload");
  payload.frameBinding = { mediaReferenceId: "invented" };
  assert.throws(() => assertPlaced(before, after, id, pin));
  delete payload.frameBinding;
  payload.researchClip.clipVersion = 3;
  assert.throws(() => assertPlaced(before, after, id, pin));
});

test("server instrumentation is scoped and keeps CPU and handler time separate", () => {
  const headers = {}, times = [100, 110], start = { user: 100, system: 50 };
  const response = { setHeader(k, v) { headers[k] = v; }, writeHead(status) { return status; } };
  instrumentStructuralRequest({ request: { url: "/authoring/command", method: "POST" }, response },
    () => times.shift(), previous => previous ? (assert.equal(previous, start), { user: 2000, system: 500 }) : start);
  assert.equal(response.writeHead(200), 200);
  assert.deepEqual(headers, { "x-vera-structural-process-cpu-ms": "2.500", "x-vera-structural-handler-ms": "10.000" });
  for (const [path, method, kind] of [
    ["/authoring/research-insert", "POST", "clip"], ["/authoring/projects/p/sorting-trial", "POST", "sorting"],
    ["/authoring/projects/p/document/extras-operations", "POST", "restore"], ["/authoring/projects/p/document", "PUT", "save"],
    ["/authoring/projects/p/document", "GET", null], ["/authoring/command-other", "POST", null],
  ]) assert.equal(structuralRequestKind(path, method), kind);
});

test("samples reject failed/missing receipts and distinguish missing paint from zero", () => {
  const head = { revision: 2, digest: "digest" };
  const record = { id: "x", start: 100, visible: 120, frameOpportunity: 130, drained: 150,
    requests: [
      { kind: "command", path: "/authoring/command", method: "POST", startedAt: 101, ackAt: 110, cpuMs: 2, handlerMs: 4, status: 200, ok: true },
      { kind: "save", path: "/authoring/projects/p/document", method: "PUT", startedAt: 111, ackAt: 140, cpuMs: 5, handlerMs: 8, status: 200, ok: true, ...head },
    ] };
  const noPaint = sample(record, head);
  assert.equal(noPaint.paintAfterCorrectMs, null);
  assert.equal(noPaint.savedReceiptMs, 40);
  assert.equal(noPaint.queueDrainMs, 50);
  assert.equal(noPaint.commandCpuMs, 2);
  const painted = sample(record, head, [
    { name: "structural:x:visible", ts: 1000, pid: 1, tid: 2 },
    { name: "Paint", ts: 2000, pid: 2, tid: 2 },
    { name: "Paint", ts: 4000, pid: 1, tid: 2 },
  ]);
  assert.equal(painted.paintAfterCorrectMs, 3);
  assert.deepEqual(summarize([noPaint, painted]).paintAfterCorrectMs, { missing: 1, count: 1, p50: 3, p95: 3, max: 3 });
  assert.throws(() => sample(record, { ...head, digest: "wrong" }));
  const refused = structuredClone(record); refused.requests[0].status = 413;
  assert.throws(() => sample(refused, head));
  const missing = structuredClone(record); missing.requests[0].cpuMs = null;
  assert.throws(() => sample(missing, head));
});
