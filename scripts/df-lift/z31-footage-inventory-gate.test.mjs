// Standalone seeded diagnostic: node --import tsx --test scripts/df-lift/z31-footage-inventory-gate.test.mjs
// The contracts source exports TypeScript with .js specifiers; use the pinned tsx loader.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { withSeed } from "./measure-seed.mjs";
import { listSavedResearchClipOccurrencesV2, projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
import { footageOccurrences } from "../../packages/project-service-host/browser/next/z31-footage-model.js";

test("Z31 actual saved footage occurrence and range inventory", async () => {
  await withSeed(async ({ projectId, saved, report, readSaved }) => {
    const expected = { nrq30: "blink", k1: "k1", k2: "k2", fpr1: "harbor", fpr2: "harbor", fpr3: "harbor" };
    const occurrences = listSavedResearchClipOccurrencesV2(saved.document).filter(o => o.surface === "script");
    const projected = projectPrimarySequenceV2(saved.document);
    const rows = [];
    for (const [key, clipKey] of Object.entries(expected)) {
      const rowId = report.allRows[key];
      const clip = report.research.clips[clipKey];
      assert.ok(rowId && clip, key + " seed receipt");
      const matches = occurrences.filter(o => o.location.rowId === rowId);
      assert.equal(matches.length, 1, key + " unique saved occurrence");
      const [o] = matches;
      const { snapshot: s, frameBinding: b, selectedSourceRange: r, mediaReferenceId } = o;
      assert.equal(o.location.kind, key === "nrq30" ? "primary" : "visual_only");
      assert.equal(s.clipId, clip.id);
      assert.equal(s.clipVersion, clip.version);
      assert.equal(s.researchProjectId, report.research.projectId);
      assert.ok(o.payloadId && o.location.placementId);
      assert.equal(o.pictureKind, "clip");
      assert.ok(b && r && mediaReferenceId, key + " verified saved media binding");
      assert.equal(b.mediaReferenceId, mediaReferenceId);
      assert.equal(b.clipId, s.clipId);
      assert.equal(b.clipVersion, s.clipVersion);
      assert.ok(Number.isSafeInteger(r.startFrame) && Number.isSafeInteger(r.durationFrames));
      assert.ok(r.durationFrames > 0 && r.startFrame >= b.loggedStartFrame &&
        r.startFrame + r.durationFrames <= b.loggedEndFrame, key + " selected range in binding");
      if (key === "nrq30") {
        const row = projected.rows.find(row => row.blockId === rowId);
        assert.ok(row?.cards.some(card => card.kind === "visual" && !card.compact &&
          card.slotId === o.location.placementId && card.payloadId === o.payloadId));
      } else {
        assert.equal(o.location.placementId, rowId);
      }
      rows.push({ key, rowId, placementId: o.location.placementId, payloadId: o.payloadId,
        clipId: s.clipId, clipVersion: s.clipVersion, range: r,
        loggedStartFrame: b.loggedStartFrame, loggedEndFrame: b.loggedEndFrame, mediaReferenceId });
    }
    const model = footageOccurrences(saved.document);
    // Report the design inputs alongside the actual saved occurrence. Do not
    // overwrite the saved title, snapshot transcript or selected range to match
    // the reference: the seven approved size pairs depend on those differences.
    const seed = JSON.parse(await readFile(new URL("../../design/fidelity/seed/harbor-lights.json", import.meta.url), "utf8"));
    const alignment = rows.map(row => {
      const visual = seed.script.rows.find(r => r.id === row.key).visuals.find(v => v.kind === "clip");
      const card = model.find(c => c.rowId === row.rowId && c.payloadId === row.payloadId);
      assert.ok(visual && card, row.key + " design and saved occurrence");
      return { key: row.key, design: { title: visual.title, excerpt: visual.excerpt,
        selectedSeconds: visual.media.out - visual.media.in }, saved: {
        title: card.title, transcript: card.transcript, selectedSeconds: card.selectedSeconds,
        range: row.range, loggedStartFrame: row.loggedStartFrame, loggedEndFrame: row.loggedEndFrame,
      } };
    });
    console.log("Z31 design vs saved alignment: " + JSON.stringify(alignment));
    const canonical = occurrences.filter(o => o.location.kind !== "attached" && o.pictureKind === "clip");
    assert.deepEqual(model.map(c => ({
      rowId: c.rowId, placementId: c.placementId, payloadId: c.payloadId, kind: c.kind,
      clipId: c.clipId, clipVersion: c.clipVersion, startFrame: c.selected?.startFrame,
      durationFrames: c.selected?.durationFrames,
    })), canonical.map(o => ({
      rowId: o.location.rowId, placementId: o.location.placementId, payloadId: o.payloadId,
      kind: o.location.kind, clipId: o.snapshot.clipId, clipVersion: o.snapshot.clipVersion,
      startFrame: o.selectedSourceRange.startFrame, durationFrames: o.selectedSourceRange.durationFrames,
    })), "browser model matches all saved script footage owners and selected ranges");
    for (const c of model) {
      assert.equal(c.repeatCount, canonical.filter(o => JSON.stringify([o.snapshot.researchProjectId,
        o.snapshot.clipId]) === c.clipKey).length);
      if (c.kind === "primary") {
        const row = projected.rows.find(r => r.blockId === c.rowId);
        const card = row.cards.find(p => !p.compact && p.slotId === c.placementId);
        assert.ok(card, "canonical full primary card");
        assert.equal(c.cue, card.startTokenIndex);
        assert.equal(c.ordinal, card.humanOrdinal);
      }
    }
    assert.equal(new Set(rows.map(row => row.rowId)).size, rows.length);
    assert.equal(new Set(rows.map(row => row.payloadId)).size, rows.length);
    console.log("Z31 saved footprint: " + JSON.stringify({ projectId, revision: saved.revision, rows,
      otherScriptOccurrences: occurrences.filter(o => !rows.some(row => row.payloadId === o.payloadId))
        .map(o => ({ location: o.location, payloadId: o.payloadId, clipId: o.snapshot.clipId, range: o.selectedSourceRange })),
      repeatedHarborDistinctRanges: new Set(rows.filter(row => row.key.startsWith("fpr"))
        .map(row => JSON.stringify(row.range))).size }));
    assert.deepEqual(await readSaved(), saved, "inventory is read-only");
  });
});
