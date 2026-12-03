import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CompilerDependenciesV2, ScriptDocumentV2, StashResearchAudioV2 } from "../src/generated/contracts-v2.js";
import { applyRowEditV2, createRowEditSessionV2, deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2 } from "../src/authoring-v2-rows.js";
import { captureResearchStashItemV2, consumePlacedResearchStashAudioV2 } from "../src/research-stash-v2.js";
import { snapshotResearchCandidateV2 } from "../src/authoring-v2-research-snapshot.js";
import { compileTimelineV2 } from "../src/compiler-core-v2.js";
import { researchCandidate, researchId as id, researchNote, researchStashFixture } from "./issue-367-fixture.js";

const hash = "sha256:" + "a".repeat(64);
const sectionId = id(920600);
const cases = [
  ["music", false], ["effects", false], ["ambience", false], ["dialogue", false], ["dialogue", true],
] as const;
function item(role: StashResearchAudioV2["role"], clip: boolean, n = 920100): StashResearchAudioV2 {
  return {
    id: id(n), kind: "audio", role, sectionId: null, noteRowId: null,
    source: {
      mediaReferenceId: id(920001), artifactId: id(920002), artifactVersion: 1, contentHash: hash,
      ...(clip ? { researchClipAudio: { snapshot: snapshotResearchCandidateV2(researchCandidate()),
        cutHash: hash, probeHash: hash, sourceAudioHash: hash, streamIndex: 1, firstSample: 6000, endSample: 198000 } }
        : { researchSelection: { researchProjectId: id(920003), sourceId: id(920004), sourceVersion: 2,
          itemId: id(920005), itemVersion: 3, title: "Synthetic audio", startMs: 0, endMs: 2000, playbackHash: hash } }),
    },
  };
}

describe("compact Research audio Stash", () => {
  it.each(cases)("retains %s (logged clip: %s), attaches/detaches and consumes only a verified new cue", (role, clip) => {
    const { doc, note } = researchStashFixture(false);
    const row = researchNote(920500);
    delete row.plainDirection;
    row.tokens.forEach(token => { token.spoken = true; });
    doc.activeDraft.blocks = [row];
    const section = applyRowEditV2(doc, 0, { kind: "create_stash_section", sectionId, title: "Audio" });
    expect(section.ok).toBe(true);
    const audio = item(role, clip);
    const captured = captureResearchStashItemV2(section.document, section.document.rowEditRevision!, audio);
    expect(captured.ok, JSON.stringify(captured.diagnostics)).toBe(true);
    expect(captured.document.stashResearchItems).toEqual([audio]);
    expect(captured.document.rowAudioSpans).toBeUndefined();
    expect(captured.document.activeDraft).toEqual(doc.activeDraft);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(captured.document))).toEqual({ ok: true, document: captured.document });
    const session = createRowEditSessionV2(captured.document);
    expect(session.apply({ kind: "move_stash_research_item", itemId: audio.id, sectionId: null, noteRowId: note.id, afterItemId: null }).ok).toBe(true);
    const attached = session.document;
    expect(attached.stashResearchItems).toEqual([{ ...audio, noteRowId: note.id }]);
    expect(session.apply({ kind: "move_stash_research_item", itemId: audio.id, sectionId, noteRowId: note.id, afterItemId: null }).ok).toBe(false);
    expect(session.document).toEqual(attached);
    expect(session.apply({ kind: "move_stash_research_item", itemId: audio.id, sectionId, noteRowId: null, afterItemId: null }).ok).toBe(true);
    expect(session.document.stashResearchItems).toEqual([{ ...audio, sectionId }]);
    const saved = attached;
    const rev = saved.rowEditRevision!;
    const cueId = id(920900);
    const anchor = (index: number, affinity: "before" | "after") => ({ kind: "word" as const,
      anchor: { blockId: row.id, tokenId: row.tokens[index]!.id, quotedWord: row.tokens[index]!.value, anchorVersion: row.version, affinity } });
    const base = { kind: "place_row_audio" as const, cueId, expectedRevision: rev, point: anchor(0, "before"), sourceInFrame: 0 };
    const placement = role === "music" ? applyRowEditV2(saved, rev, { kind: "create_row_audio_span", cueId,
      rowId: row.id, expectedRowVersion: row.version, source: audio.source }, undefined, undefined, [audio.source])
      : applyRowEditV2(saved, rev, role === "effects" ? { ...base, role, sourceOutFrame: 48 }
        : role === "ambience" ? { ...base, role, endPoint: anchor(1, "after") }
        : { ...base, role, endPoint: anchor(1, "after"), sourceOutFrame: clip ? 96 : 48, acknowledgeNarrationOverlap: true },
      undefined, audio.source);
    expect(placement.ok, JSON.stringify(placement.diagnostics)).toBe(true);
    const refused = consumePlacedResearchStashAudioV2(saved, audio.id, id(920901), placement);
    expect(refused.ok).toBe(false);
    expect(refused.document).toBe(saved);
    const altered = structuredClone(placement);
    altered.document.rowAudioSpans![0]!.source.contentHash = "sha256:" + "b".repeat(64);
    expect(consumePlacedResearchStashAudioV2(saved, audio.id, cueId, altered).document).toBe(saved);
    const placed = consumePlacedResearchStashAudioV2(saved, audio.id, cueId, placement);
    expect(placed.ok, JSON.stringify(placed.diagnostics)).toBe(true);
    expect(placed.document.rowEditRevision).toBe(rev + 1);
    expect(placed.document.stashResearchItems ?? []).toEqual([]);
    expect(placed.document.rowAudioSpans).toEqual(placement.document.rowAudioSpans);
    expect(placed.document.stash).toEqual(saved.stash);
    expect(saved.stashResearchItems).toEqual([{ ...audio, noteRowId: note.id }]);
  });

  it("refuses ambiguous pins, backwards selections and incorrectly typed logged cuts", () => {
    const { doc } = researchStashFixture(false);
    const noPin = item("music", false);
    delete noPin.source.researchSelection;
    const backwards = item("effects", false);
    backwards.source.researchSelection!.endMs = 0;
    const both = item("dialogue", true);
    both.source.researchSelection = item("dialogue", false).source.researchSelection!;
    const badWindow = item("dialogue", true);
    badWindow.source.researchClipAudio!.endSample--;
    for (const invalid of [noPin, backwards, both, badWindow, item("music", true)]) {
      const result = captureResearchStashItemV2(doc, 0, invalid);
      expect(result.ok).toBe(false);
      expect(result.document).toBe(doc);
    }
  });

  it("does not add any compiled events from stashed audio", () => {
    const fixture = JSON.parse(readFileSync(new URL("../../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
    const baseline = compileTimelineV2(fixture.document, fixture.dependencies);
    expect(baseline.ok).toBe(true);
    let doc = fixture.document;
    for (const [index, [role, clip]] of cases.entries()) {
      const captured = captureResearchStashItemV2(doc, doc.rowEditRevision ?? 0, item(role, clip, 920100 + index));
      expect(captured.ok, JSON.stringify(captured.diagnostics)).toBe(true);
      doc = captured.document;
    }
    const result = compileTimelineV2(doc, fixture.dependencies);
    if (!result.ok || !baseline.ok) throw new Error("Compilation refused");
    expect(result.manifest.events).toEqual(baseline.manifest.events);
    expect(result.report.status).toBe(baseline.report.status);
  });
});
