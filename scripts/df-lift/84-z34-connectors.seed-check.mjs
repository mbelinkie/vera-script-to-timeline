/* global document */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { savedConnectors } from "../../packages/project-service-host/browser/next/z34-connector-data.js";

function canonical(saved) {
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    console.log(JSON.stringify(projectPrimarySequenceV2(JSON.parse(readFileSync(0, "utf8"))).rows));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(saved.document), encoding: "utf8" });
  return JSON.parse(output);
}

function assertOracle(saved, projected, ranges) {
  const observed = ranges.filter(r => r.kind !== "overlay");
  const expected = projected.flatMap(row => row.brackets.map(b => [
    row.blockId, b.slotId, b.payloadId, b.startTokenIndex, b.endTokenIndexExclusive, b.startTokenId, b.lastTokenId,
  ]));
  assert.deepEqual(observed.map(r => [
    r.rowId, r.occurrenceId, r.payloadId, r.start, r.end, r.startTokenId, r.lastTokenId,
  ]).sort(), expected.sort(), "all saved primary brackets match canonical");
  for (const range of observed) {
    const row = projected.find(r => r.blockId === range.rowId);
    assert.equal(range.ordinal, row.slots.find(slot => slot.slotId === range.occurrenceId).humanOrdinal);
    assert.deepEqual(range.appearances.map(a => [a.start, a.end, a.startTokenId]),
      row.appearances.filter(a => a.slotId === range.occurrenceId).map(a =>
        [a.startTokenIndex, a.endTokenIndexExclusive, a.startTokenId]));
  }
  const overlays = projected.flatMap(row => row.overlays.flatMap(event => {
    if (event.startTokenIndex === null || event.endTokenIndex === null || event.humanOrdinal === null) return [];
    const start = event.timing.start.anchor, end = event.timing.end.anchor;
    const startOffset = event.startTokenIndex + Number(start.affinity === "after");
    const endOffset = event.endTokenIndex + Number(end.affinity === "after");
    if (endOffset <= startOffset) return [];
    return [[row.blockId, event.overlayEventId, event.payloadId, event.humanOrdinal, start.tokenId, end.tokenId]];
  }));
  assert.deepEqual(ranges.filter(r => r.kind === "overlay").map(r => [
    r.rowId, r.occurrenceId, r.payloadId, r.ordinal, r.startTokenId, r.lastTokenId,
  ]).sort(), overlays.sort(), "all exact saved overlay word ranges match canonical");
  for (const range of ranges) {
    const row = saved.document.activeDraft.blocks.find(row => row.id === range.rowId);
    assert.equal(row.type, "narration");
    assert.ok(row.tokens.some(token => token.id === range.startTokenId && token.spoken !== false));
    assert.ok(row.tokens.some(token => token.id === range.lastTokenId && token.spoken !== false));
  }
}

async function assertLive({ next, saved, viewport }, ranges) {
  await next.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const actual = await next.evaluate(async ({ savedDocument, ranges }) => {
    const { savedConnectors } = await import("/next/z34-connector-data.js");
    const root = document.getElementById("z20-script");
    const row = id => [...root.children].find(el => el.getAttribute("data-z20-block") === id);
    const cap = [...root.querySelectorAll("[data-z34-cap]")].map(el => ({
      id: el.getAttribute("data-z34-cap"), token: el.getAttribute("data-z34-token"),
      edge: el.getAttribute("data-overlay-cap"), row: el.parentElement.getAttribute("data-leftcell"),
      size: el.getAttribute("data-df-variant"), inert: el.getAttribute("aria-disabled"),
      text: el.textContent, visible: el.getBoundingClientRect().width > 0,
    }));
    const expectedLanes = ranges.flatMap(range => {
      const block = row(range.rowId);
      const right = [...block.children].find(el => el.getAttribute("data-z20-mount") === "right");
      const cards = [...right.children].filter(el => el.getAttribute("data-slot") === range.occurrenceId);
      if (cards.length !== 1) return [];
      const cell = right.getBoundingClientRect(), card = cards[0].getBoundingClientRect();
      const scale = cell.height / right.offsetHeight;
      return card.height > 0 && card.width > 0 && Math.round((card.left - cell.left) / scale) >= 25
        ? [range.occurrenceId] : [];
    });
    const lane = [...root.querySelectorAll("[data-z34-lane]")].map(el => ({
      id: el.getAttribute("data-z34-lane"), row: el.parentElement.getAttribute("data-rowid"),
      start: el.getAttribute("data-z34-start"), last: el.getAttribute("data-z34-last"),
      payload: el.getAttribute("data-z34-payload"), size: el.getAttribute("data-df-variant"),
      appearance: el.getAttribute("data-z34-appearance"),
      text: el.textContent, children: el.children.length, width: el.getBoundingClientRect().width,
    }));
    return { projection: savedConnectors(savedDocument), cap, lane, expectedLanes };
  }, { savedDocument: saved.document, ranges });
  assert.deepEqual(actual.projection, ranges, "real browser projection from all saved rows");
  const expectedCaps = ranges.filter(r => r.kind === "overlay").flatMap(r => [
    { id: r.occurrenceId, token: r.startTokenId, edge: "open", row: r.rowId, size: viewport,
      inert: "true", text: "│" + r.ordinal, visible: true },
    { id: r.occurrenceId, token: r.lastTokenId, edge: "close", row: r.rowId, size: viewport,
      inert: "true", text: r.ordinal + "│", visible: true },
  ]);
  const sortCaps = items => items.sort((a, b) => (a.id + a.edge).localeCompare(b.id + b.edge));
  assert.deepEqual(sortCaps(actual.cap), sortCaps(expectedCaps), "actual saved overlay caps at " + viewport);
  assert.deepEqual(actual.lane.map(l => l.id).sort(), actual.expectedLanes.sort(),
    "lanes only for real uniquely mounted card targets");
  for (const lane of actual.lane) {
    const range = ranges.find(r => r.occurrenceId === lane.id);
    assert.deepEqual([lane.row, lane.start, lane.last, lane.payload, lane.appearance, lane.size, lane.text, lane.children],
      [range.rowId, range.startTokenId, range.lastTokenId, range.payloadId, String(range.start), viewport, String(range.ordinal), 6]);
    assert.ok(lane.width > 0);
  }
}

export default {
  id: "z34-connectors",
  async setup({ saved, report }) {
    const ranges = savedConnectors(saved.document);
    assertOracle(saved, canonical(saved), ranges);
    assert.ok(ranges.some(r => r.rowId === report.allRows.c3 && r.kind === "overlay"), "seed has C3 overlay range");
    assert.ok(ranges.some(r => r.rowId === report.allRows.nrq30 && r.kind === "footage"), "seed has real cutaway range");
    return { ranges };
  },
  async afterLoad(context, { ranges }) { await assertLive(context, ranges); },
  async beforeResize() {},
  async resized(context, { ranges }) { await assertLive(context, ranges); },
  async afterResize() {},
  async empty({ next }) { assert.equal(await next.locator("[data-z34-cap], [data-z34-lane]").count(), 0); },
  async denied({ denied }) { assert.equal(await denied.locator("[data-z34-cap], [data-z34-lane]").count(), 0); },
};
