import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { compileTimelineV2, editMusicCueSettingsV2, planWallCountdownsV2, projectMusicCueSettingsV2, projectVerifiedRowAudioGeometryV2, verifiedRowAudioCandidateProblemV2, resolveAuthoringTransitionSettingsV2, validateTransitionMenuCandidateV2, resolveMediaRequirementsV2 } from "../src/compiler-core-v2.js";
import { CROSS_DISSOLVE_MENU_ID as cross, EDGE_WIPE_MENU_ID as wipe, SWISH_MENU_ID as swish, projectTransitionsV2, rowTransitionDefaultV2, transitionPrefillV2, type TransitionBuildTargetV2 } from "../src/transition-menu-v2.js";
import { deserializeAuthoringDocumentV2, editMusicCueV2, serializeAuthoringDocumentV2, validateScriptDocumentV2 } from "../src/authoring-v2.js";
import { applyRowEditV2, createRowEditSessionV2, type PlaceRowAudioV2, type TrustedTransitionSettingsV2 } from "../src/authoring-v2-rows.js";

import { withResearchClipUseRangeV2 } from "../src/authoring-v2-research-snapshot.js";
import { editResearchQuoteUseCitation, refreshResearchQuoteCitations, researchQuoteCitation } from "../src/research-quote-citations.js";
import { snapshotResearchCandidateV2 } from "../src/authoring-v2-research-snapshot.js";
import { planDirectClipAudioV2, rowAudioLevelGainDbV2, rowAudioOverlapProvenanceV2, validateRowAudioCueV2 } from "../src/row-audio-cue.js";
import { exportPrompter } from "../src/prompter-export.js";
import { compareSecondaryTimingV2 } from "../src/secondary-timing-v2.js";
import { previewSecondaryTimingReconcileV2 } from "../src/secondary-timing-reconcile-v2.js";
import { TABLE_REVISION, singleTable, tableDocument } from "./table-fixtures.js";
import type { CompilerDependenciesV2, LowerThirdValuesV2, MusicCueTimingV2, NarrationBlockV2, RowAudioSpanIntentV2, ScriptDocumentV2, SectionBlock, SupportingItemV2, VisualOnlyBlockV2 } from "../src/generated/contracts-v2.js";
import { validateGraphicContentsV2 } from "../src/graphic-provenance-compiler.js";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const fixture = (name: string): string => `${repo}tests/data/authoring_v2/${name}`;
const digest = (value: string): string => `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
const id = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

function dependencies(): CompilerDependenciesV2 {
  const value = JSON.parse(readFileSync(fixture("compiler-dependencies-v2.json"), "utf8")) as CompilerDependenciesV2;
  const map = value.narrationTimingMaps[0]!;
  map.textHash = digest("hello");
  map.tokenizationVersion = "script-document/v2-frozen-tokens";
  map.audio = { narrationAssetId: map.narrationAssetId, audioHash: map.audioHash, timingHash: map.timingHash, cacheAssetId: "a".repeat(64), locator: "Builds/narration/hello.wav", durationSamples: 192_000, sampleRate: 48_000, channels: 1 };
  value.document.textHash = map.textHash;
  const prepared = value.preparedMedia[0]!;
  prepared.mode = "derived_cfr";
  prepared.derivation = {
    method: "cfr_sample/v1",
    sourceHash: prepared.originalSource.contentHash,
    outputHash: prepared.verification.deliveredHash,
    toolHash: prepared.profile.toolHash,
    profileHash: prepared.profile.profileHash,
    commandHash: digest("synthetic preparation command"),
  };
  value.tracks.push(
    { id: "placeholder", kind: "video", index: 2, name: "Placeholder" },
    { id: "presenter", kind: "video", index: 3, name: "Presenter" },
    { id: "markers", kind: "video", index: 4, name: "Markers" },
  );
  value.roles.presenterTrackId = "presenter";
  value.roles.placeholderTrackId = "placeholder";
  value.roles.markerTrackId = "markers";
  return value;
}

function document(): ScriptDocumentV2 {
  const row: NarrationBlockV2 = {
    type: "narration", id: id(6), orderKey: "a0", text: "hello",
    tokens: [{ id: id(7), value: "hello", startOffset: 0, endOffset: 5 }],
    primaryVisualSequence: {
      id: id(9), version: 1,
      slots: [{ id: id(16), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" }, payload: {
        kind: "visual", payloadId: id(17), pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: id(8) },
        sourceUsage: { sourceInFrame: 0 }, audioPolicy: "mute", framingPolicy: "contain",
      }, playoutPolicy: "match_structural_interval", version: 1 }],
    },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  };
  return {
    schemaVersion: "script-document/v2", id: id(1), projectId: id(2), title: "Compiler v2 synthetic",
    activeDraft: { blocks: [row], supportingItems: [] }, ideaOutline: [], extras: [], liveHeadSequence: 0,
    liveStateVector: "", liveContentHash: `sha256:${"a".repeat(64)}`,
  };
}

const quoteBoxRevision = "sha256:b089282e6ccab68426eb5f0b39168cb11c051e6798cbe08230b41bf640ff3754";

function quoteBoxFixture(): { doc: ScriptDocumentV2; deps: CompilerDependenciesV2; overlayId: string; backgroundPayloadId: string } {
  const doc = document();
  const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
  const overlayId = id(30);
  const backgroundPayloadId = id(17);
  row.overlayEvents.push({
    id: overlayId,
    payload: {
      kind: "visual",
      payloadId: id(31),
      pictureKind: "graphic",
      source: { kind: "graphic_revision", graphicId: id(32), revisionId: id(33) },
      sourceUsage: null,
      audioPolicy: "mute",
      framingPolicy: "contain",
    },
    timing: {
      kind: "timed",
      start: { kind: "word", anchor: { blockId: row.id, tokenId: id(7), affinity: "before", quotedWord: "hello", anchorVersion: row.version } },
      end: { kind: "audible_word_end", anchor: { blockId: row.id, tokenId: id(7), affinity: "after", quotedWord: "hello", anchorVersion: row.version } },
    },
    quoteBox: {
      researchQuoteId: id(34),
      displayText: "A quote",
      speakerName: "Ada Lovelace",
      speakerTitle: "Mathematician",
      citationText: "Source, p. 1",
      italicSpan: { start: 0, end: 6 },
      templateRevision: quoteBoxRevision,
      backgroundPayloadId,
    },
    version: 1,
  });
  const deps = dependencies();
  deps.tracks.find((track) => track.id === "markers")!.index = 5;
  deps.tracks.push({ id: "quote-graphics", kind: "video", index: 4, name: "Quote Graphics" });
  deps.roles.overlayTrackIds = ["quote-graphics"];
  deps.quoteBoxTemplateRevision = quoteBoxRevision;
  return { doc, deps, overlayId, backgroundPayloadId };
}

const lowerThirdRevision = "sha256:7abb4e07a3c6472fd93e6b752a8623855f2fa03a8591fff10e6e33746e7ff2df";

function lowerThirdFixture(values: LowerThirdValuesV2) {
  const { doc, deps } = quoteBoxFixture();
  const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
  const overlay = row.overlayEvents[0]!;
  delete overlay.quoteBox;
  overlay.lowerThird = { templateRevision: lowerThirdRevision, values };
  delete deps.quoteBoxTemplateRevision;
  deps.lowerThirdTemplateRevision = lowerThirdRevision;
  deps.narrationTimingMaps[0]!.tokens[0].audibleEnd = { numerator: 3, denominator: 1 };
  return { doc, deps, overlay };
}

describe("#1117 word-timed graphics after a narration edit", () => {
  it.each(["quote_box", "lower_third"] as const)("retains the older-version %s word onset", (kind) => {
    const { doc, deps } = kind === "quote_box" ? quoteBoxFixture() : lowerThirdFixture({
      country: "switzerland", year: 2024, topLineOverride: null, bottomLineOverride: "Nemo", badgeOverrideAssetId: null,
    });
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const map = deps.narrationTimingMaps[0]!;
    map.tokens[0].startTime = { numerator: 1, denominator: 4 };
    if (kind === "lower_third") map.tokens[0].audibleEnd = { numerator: 13, denominator: 4 };
    const expectedRange = { startFrame: 6, endFrame: kind === "quote_box" ? 12 : 78 };
    const before = compileTimelineV2(doc, deps);
    if (!before.ok) throw new Error(JSON.stringify(before.diagnostics));
    expect(before.report.status, JSON.stringify(before.report.diagnostics)).toBe("ready");
    expect(before.manifest.events.find((event) => event.kind === kind)?.recordRange).toEqual(expectedRange);

    const edited = applyRowEditV2(doc, 0, { kind: "edit_narration_text", rowId: row.id,
      startOffset: 5, endOffset: 5, insertedText: " world", editId: id(303) });
    expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);
    const changed = edited.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(changed.version).toBe(2);
    expect(changed.tokens[0]).toEqual(row.tokens[0]);
    expect(changed.overlayEvents[0]!.timing).toEqual(row.overlayEvents[0]!.timing);
    expect(validateScriptDocumentV2(edited.document).valid).toBe(true);
    map.blockRevision = changed.version;
    deps.document.textHash = map.textHash = digest(changed.text);
    map.timingHash = digest("#1117 refreshed timing");
    map.audio!.timingHash = map.timingHash;
    map.tokens.push({ tokenId: changed.tokens[1]!.id, startOffset: 6, endOffset: 11, quotedText: "world",
      startTime: { numerator: 7, denominator: 2 }, audibleEnd: { numerator: 4, denominator: 1 }, endBasis: "evidenced_audible_end" });

    const compiled = compileTimelineV2(edited.document, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
    expect(compiled.manifest.events.find((event) => event.kind === kind)?.recordRange).toEqual(expectedRange);
  });

  it.each(["changed", "deleted"] as const)("stale word control: %s", (edit) => {
    const { doc, deps, overlayId } = quoteBoxFixture();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const tokenId = edit === "changed" ? id(7) : id(40);
    const text = edit === "changed" ? "hullo" : "world";
    row.version++;
    row.text = text;
    row.tokens = [{ id: tokenId, value: text, startOffset: 0, endOffset: 5 }];
    const map = deps.narrationTimingMaps[0]!;
    map.blockRevision = row.version;
    deps.document.textHash = map.textHash = digest(text);
    Object.assign(map.tokens[0], { tokenId, quotedText: text });
    // The frozen-input validator refuses a genuinely stale word before overlay planning.
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(false);
    if (compiled.ok) throw new Error("Expected stale word refusal");
    expect(compiled.diagnostics.some((diagnostic) => diagnostic.code === "STALE_PLACEMENT_ANCHOR" &&
      diagnostic.entityId === overlayId && /\/timing\/start$/.test(diagnostic.jsonPath ?? "")),
    JSON.stringify(compiled.diagnostics)).toBe(true);
  });
});

describe("EV24 Lower Third", () => {
  const withoutYear: LowerThirdValuesV2 = { country: "switzerland", topLineOverride: null,
    bottomLineOverride: "Nemo", badgeOverrideAssetId: null };
  const builtIn: LowerThirdValuesV2 = { ...withoutYear, year: 2024 };
  const otis: LowerThirdValuesV2 = { ...withoutYear, country: "otis" };

  it.each([builtIn, otis])(
    "round-trips semantic values and compiles a deterministic editable V4 occurrence", (values) => {
      const { doc, deps } = lowerThirdFixture(values);
      const wire: unknown = JSON.parse(JSON.stringify(doc));
      expect(validateScriptDocumentV2(wire).valid).toBe(true);
      const compiled = compileTimelineV2(wire, deps);
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
      expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
      const title = compiled.manifest.events.find((event) => event.kind === "lower_third");
      expect(title).toMatchObject({
        trackId: "quote-graphics", recordRange: { startFrame: 0, endFrame: 72 },
        lowerThird: { templateRevision: lowerThirdRevision, values },
        sourceRange: null, provenance: { payloadId: null, sourceId: null },
      });
      expect(compileTimelineV2(wire, deps)).toEqual(compiled);
    },
  );

  it("blocks an overlapping V4 visual placed after the title in the row", () => {
    const { doc, deps } = lowerThirdFixture(builtIn);
    const other = sharedPreparationFixture();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    row.overlayEvents.push((other.doc.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents[0]!);
    deps.occurrenceResolutions.push(other.deps.occurrenceResolutions[1]!);
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status).toBe("blocked");
    expect(compiled.report.diagnostics.find((item) => item.code === "SOURCE_MAPPING_MISMATCH")?.message)
      .toContain("overlaps another graphic on V4");
  });

  it("rejects missing Year and machine paths in badge references", () => {
    expect(validateScriptDocumentV2(lowerThirdFixture(withoutYear).doc).valid).toBe(false);
    expect(validateScriptDocumentV2(lowerThirdFixture({
      ...builtIn, badgeOverrideAssetId: "/Users/example/badge.png",
    }).doc).valid).toBe(false);
  });

  it.each(["LOWER_THIRD_TEMPLATE_MISSING", "LOWER_THIRD_TOO_SHORT", "LOWER_THIRD_CUSTOM_BADGE_UNAVAILABLE"])(
    "blocks %s with a remediation diagnostic", (code) => {
      const { doc, deps } = lowerThirdFixture({
        ...builtIn, badgeOverrideAssetId: code.includes("BADGE") ? "asset_custom" : null,
      });
      if (code.includes("MISSING")) deps.lowerThirdTemplateRevision = null;
      if (code.includes("SHORT")) deps.narrationTimingMaps[0]!.tokens[0].audibleEnd = { numerator: 1, denominator: 2 };
      const compiled = compileTimelineV2(doc, deps);
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
      expect(compiled.report.status).toBe("blocked");
      expect(compiled.report.diagnostics).toContainEqual(expect.objectContaining({ code }));
      if (code.includes("BADGE")) expect(compiled.manifest.events.some((event) => String(event.kind) === "lower_third")).toBe(false);
    },
  );

  it.each([
    ["saved", "repair_document"],
    ["installed", "manual_review"],
  ] as const)("blocks a mismatched %s template revision", (revision, remedy) => {
    const { doc, deps, overlay } = lowerThirdFixture(builtIn);
    const wrongRevision = digest("wrong Lower Third revision");
    if (revision === "saved") {
      overlay.lowerThird!.templateRevision = wrongRevision;
    } else {
      deps.lowerThirdTemplateRevision = wrongRevision;
    }

    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status).toBe("blocked");
    expect(compiled.report.diagnostics).toContainEqual(expect.objectContaining({
      code: "LOWER_THIRD_TEMPLATE_MISMATCH",
      severity: "blocking",
      entity: { kind: "overlay_event", id: overlay.id, path: "lowerThird/templateRevision" },
      recoveryActionKinds: [remedy],
    }));
    expect(compiled.manifest.events.some((event) => event.kind === "lower_third")).toBe(false);
  });
});

describe("EV24 Table compilation", () => {
  function tableFixture() {
    const { doc, deps } = quoteBoxFixture();
    const overlay = (doc.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents[0]!;
    delete overlay.quoteBox;
    overlay.table = { templateRevision: TABLE_REVISION, values: singleTable() };
    delete deps.quoteBoxTemplateRevision;
    deps.tableTemplateRevision = TABLE_REVISION;
    deps.narrationTimingMaps[0]!.tokens[0].startTime = { numerator: 1, denominator: 4 };
    deps.narrationTimingMaps[0]!.tokens[0].audibleEnd = { numerator: 13, denominator: 4 };
    return { doc, deps, overlay };
  }

  it("compiles an exact, deterministic source-free V4 Table and preserves the saved values", () => {
    const { doc, deps, overlay } = tableFixture();
    overlay.table!.values.tableData[1] = ['Café "A"', "", ""];
    overlay.table!.values.columnWidths = [2, 1, 3];
    expect(validateScriptDocumentV2(doc).valid).toBe(true);
    const compiled = compileTimelineV2(JSON.parse(JSON.stringify(doc)), deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
    expect(compiled.report.diagnostics).toEqual([]);
    const titles = compiled.manifest.events.filter((event) => event.kind === "table");
    expect(titles).toHaveLength(1);
    expect(titles[0]).toMatchObject({
      trackId: "quote-graphics", trackRole: "overlay", recordRange: { startFrame: 6, endFrame: 78 },
      table: overlay.table, sourceRange: null, sourceTimeMapping: null, preparationBindingHash: null,
      audio: null, pictureTreatment: null,
      provenance: { overlayEventId: overlay.id, payloadId: null, sourceId: null, originalSourceHash: null, deliveredSourceHash: null },
    });
    expect(compiled.report.eventResults).toContainEqual(expect.objectContaining({
      eventId: titles[0]!.eventId, kind: "table", disposition: "placed", sourceId: null,
      trackId: "quote-graphics", recordRange: { startFrame: 6, endFrame: 78 },
    }));
    expect(compiled.manifest.events.filter((event) => event.kind === "primary_visual").map(event => event.recordRange)).toEqual([{ startFrame: 0, endFrame: 96 }]);
    expect(compiled.manifest.events.some((event) => event.provenance.payloadId === overlay.payload.payloadId)).toBe(false);
    expect(compileTimelineV2(doc, deps)).toEqual(compiled);
  });

  it.each([true, false])("reports a Table background as unavailable in Resolve only when it is on (%s)", (enabled) => {
    const { doc, deps, overlay } = tableFixture();
    overlay.backgroundEffect = { enabled, blur: .015, darken: .4 };
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.diagnostics).toEqual(enabled ? [expect.objectContaining({
      code: "GRAPHIC_BACKGROUND_RESOLVE_UNAVAILABLE",
      severity: "warning",
    })] : []);
  });

  it.each([undefined, null, digest("wrong Table setting")])("refuses a missing or wrong installed pin (%s)", (pin) => {
    const { doc, deps, overlay } = tableFixture();
    if (pin === undefined) delete deps.tableTemplateRevision;
    else deps.tableTemplateRevision = pin;
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status).toBe("blocked");
    expect(compiled.report.diagnostics).toEqual([expect.objectContaining({
      code: pin == null ? "TABLE_TEMPLATE_MISSING" : "TABLE_TEMPLATE_MISMATCH",
      severity: "blocking", entity: { kind: "overlay_event", id: overlay.id, path: "table/templateRevision" },
    })]);
    expect(compiled.manifest.events.some((event) => event.kind === "table")).toBe(false);
  });

  it("refuses a wrong saved pin at document validation", () => {
    const { doc, deps, overlay } = tableFixture();
    (overlay.table as { templateRevision: string }).templateRevision = digest("wrong saved Table");
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(false);
    expect(validateScriptDocumentV2(doc).valid).toBe(false);
  });

  it.each([47, 48])("enforces the shortest qualified Table duration (%i frames)", (frames) => {
    const { doc, deps } = tableFixture();
    deps.narrationTimingMaps[0]!.tokens[0].audibleEnd = frames === 48 ? { numerator: 9, denominator: 4 } : { numerator: 53, denominator: 24 };
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe(frames === 48 ? "ready" : "blocked");
    expect(compiled.manifest.events.filter((event) => event.kind === "table")).toHaveLength(frames === 48 ? 1 : 0);
    if (frames === 47) expect(compiled.report.diagnostics).toContainEqual(expect.objectContaining({ code: "TABLE_TOO_SHORT", severity: "blocking" }));
    else expect(compiled.manifest.events.find(event => event.kind === "table")?.recordRange).toEqual({ startFrame: 6, endFrame: 54 });
  });

  it("warns about an unapplied highlight word without blocking or changing the snapshot or range", () => {
    const { doc, deps, overlay } = tableFixture();
    const start = overlay.timing.start!;
    if (start.kind !== "word") throw new Error("Expected a word anchor");
    overlay.table!.values.highlightWord = structuredClone(start.anchor);
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
    expect(compiled.report.diagnostics).toEqual([expect.objectContaining({
      code: "TABLE_HIGHLIGHT_WORD_UNAPPLIED", severity: "warning",
      entity: { kind: "overlay_event", id: overlay.id, path: "table/values/highlightWord" },
    })]);
    expect(compiled.report.diagnostics[0]!.message).toContain("not applied yet");
    expect(compiled.manifest.events.filter(event => event.trackId === "quote-graphics")).toEqual([
      expect.objectContaining({ kind: "table", table: overlay.table, recordRange: { startFrame: 6, endFrame: 78 } }),
    ]);
  });

  it.each(["quote_box", "lower_third"] as const)("blocks mixed %s/Table overlaps in both authored orders", (kind) => {
    for (const reverse of [false, true]) {
      const { doc, deps } = tableFixture();
      const other = kind === "quote_box" ? quoteBoxFixture() : lowerThirdFixture({
        country: "switzerland", year: 2024, topLineOverride: null, bottomLineOverride: "Nemo", badgeOverrideAssetId: null,
      });
      const title = (other.doc.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents[0]!;
      title.id = id(300);
      title.payload.payloadId = id(301);
      if (other.deps.quoteBoxTemplateRevision !== undefined) deps.quoteBoxTemplateRevision = other.deps.quoteBoxTemplateRevision;
      if (other.deps.lowerThirdTemplateRevision !== undefined) deps.lowerThirdTemplateRevision = other.deps.lowerThirdTemplateRevision;
      const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
      row.overlayEvents.push(title);
      if (reverse) row.overlayEvents.reverse();
      const compiled = compileTimelineV2(doc, deps);
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
      expect(compiled.report.status).toBe("blocked");
      expect(compiled.report.diagnostics.find(item => item.code === "SOURCE_MAPPING_MISMATCH")?.message).toContain("overlaps another graphic on V4");
      // A blocking row diagnostic removes the entire row's picture events, not just the second title.
      expect(compiled.manifest.events.filter(event => event.trackId === "quote-graphics")).toHaveLength(0);
    }
  });

  it("allows two Tables meeting at an exact half-open boundary", () => {
    const { doc, deps, overlay } = tableFixture();
    const map = deps.narrationTimingMaps[0]!;
    map.tokens[0].startTime = { numerator: 0, denominator: 1 };
    map.tokens[0].audibleEnd = { numerator: 4, denominator: 1 };
    const second = structuredClone(overlay);
    second.id = id(300); second.payload.payloadId = id(301);
    overlay.timing = { kind: "timed", start: overlay.timing.start!, durationMs: 2000 };
    second.timing = { kind: "timed", end: second.timing.end!, durationMs: 2000 };
    (doc.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents.push(second);
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
    expect(compiled.manifest.events.filter(event => event.kind === "table").map(event => event.recordRange)).toEqual([
      { startFrame: 0, endFrame: 48 }, { startFrame: 48, endFrame: 96 },
    ]);
  });

  it("blocks a picture on V4 even when the picture is authored after the Table", () => {
    const { doc, deps } = tableFixture();
    const other = sharedPreparationFixture();
    (doc.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents.push((other.doc.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents[0]!);
    deps.occurrenceResolutions.push(other.deps.occurrenceResolutions[1]!);
    // The 4-second picture starts at the word; keep its exact interval inside the row.
    deps.narrationTimingMaps[0]!.tokens[0].startTime = { numerator: 0, denominator: 1 };
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status).toBe("blocked");
    expect(compiled.report.diagnostics.find(item => item.code === "SOURCE_MAPPING_MISMATCH")?.message).toContain("overlaps another graphic on V4");
    expect(compiled.manifest.events.some(event => event.kind === "table")).toBe(false);
  });

  it("preserves the transition planning refusal for a row with a Table", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    const first = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const token = first.tokens[0]!;
    const anchor = { blockId: first.id, tokenId: token.id, affinity: "before" as const, quotedWord: token.value, anchorVersion: first.version };
    // A historical saved opening can be invalidated by a later overlay.
    // This compiler diagnostic fixture must not require a new qualified Add.
    doc.rowTransitions!.push({ id: id(201), toRowId: first.id,
      effect: "Cross Dissolve", settings: { durationFrames: 24, alignment: "right" }, state: "active" });
    first.overlayEvents.push({
      id: id(330),
      payload: { kind: "visual", payloadId: id(331), pictureKind: "graphic",
        source: { kind: "graphic_revision", graphicId: id(332), revisionId: id(333) }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" },
      timing: { kind: "timed", start: { kind: "word", anchor }, end: { kind: "audible_word_end", anchor: { ...anchor, affinity: "after" as const } } },
      table: { templateRevision: TABLE_REVISION, values: singleTable() },
      version: 1,
    });
    const compiled = compileTimelineV2(JSON.parse(JSON.stringify(doc)), deps);
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) expect(compiled.diagnostics.find(item => item.code === "COMPILATION_PRECONDITION_FAILED")?.message).toContain("has overlays");
  });

  it("preserves a missing narration audio binding refusal", () => {
    const { doc, deps } = tableFixture();
    deps.narrationTimingMaps[0]!.audio = undefined as never;
    const compiled = compileTimelineV2(JSON.parse(JSON.stringify(doc)), deps);
    expect(compiled.ok).toBe(false);
    if (compiled.ok) return;
    expect(compiled.diagnostics.map((item) => item.code)).toEqual(expect.arrayContaining(["NARRATION_DURATION_UNKNOWN"]));
    expect(compiled.diagnostics.map((item) => item.code)).not.toContain("TABLE_BUILD_UNAVAILABLE");
  });

  it("preserves a track-role failure", () => {
    const { doc, deps } = tableFixture();
    const narration = deps.tracks.find((track) => track.id === deps.roles.narrationTrackId)!;
    (narration as { kind: string }).kind = "video";
    const compiled = compileTimelineV2(JSON.parse(JSON.stringify(doc)), deps);
    expect(compiled.ok).toBe(false);
    if (compiled.ok) return;
    expect(compiled.diagnostics.map((item) => item.code)).toEqual(expect.arrayContaining(["TRACK_ROLE_COLLISION"]));
    expect(compiled.diagnostics.map((item) => item.code)).not.toContain("TABLE_BUILD_UNAVAILABLE");
  });

  it.each([
    ["an unplaced note whose reason is too long for the manifest", "MANIFEST_SCHEMA_INVALID", (doc: ScriptDocumentV2) => {
      doc.activeDraft.supportingItems.push({ id: id(9931), orderKey: "a2", version: 1, role: "editor_note", content: "Check this",
        placement: { kind: "unplaced", reason: "r".repeat(4097) } });
    }],
    ["a section title too long for the report", "REPORT_SCHEMA_INVALID", (doc: ScriptDocumentV2) => {
      doc.activeDraft.blocks.unshift({ type: "section", id: id(9932), orderKey: "a", title: "t".repeat(4097), version: 1 });
    }],
  ] as const)("preserves %s", (_name, code, change) => {
    const { doc, deps } = tableFixture();
    change(doc);
    expect(validateScriptDocumentV2(doc).valid, JSON.stringify(validateScriptDocumentV2(doc).diagnostics)).toBe(true);
    const compiled = compileTimelineV2(JSON.parse(JSON.stringify(doc)), deps);
    expect(compiled.ok).toBe(false);
    if (compiled.ok) return;
    expect(compiled.diagnostics.map((item) => item.code)).toEqual(expect.arrayContaining([code]));
    expect(compiled.diagnostics.map((item) => item.code)).not.toContain("TABLE_BUILD_UNAVAILABLE");
  });

  it("does not treat a Table payload as a graphic revision for provenance", () => {
    const { doc, deps, overlay } = tableFixture();
    deps.occurrenceResolutions.push({ ...structuredClone(deps.occurrenceResolutions[0]!), payloadId: overlay.payload.payloadId, graphicContentClass: "manual" } as never);
    const found = validateGraphicContentsV2(doc, deps);
    expect(found.map((item) => item.code)).toContain("GRAPHIC_PROVENANCE_UNEXPECTED");
    expect(found.map((item) => item.code)).not.toContain("GRAPHIC_PROVENANCE_INCOMPLETE");
  });

  it("does not require a pin or place a title for a Table on an excluded row", () => {
    const doc = document();
    const deps = dependencies();
    const excluded = tableDocument().activeDraft.blocks[0] as NarrationBlockV2;
    excluded.state = "excluded";
    excluded.orderKey = "z0";
    doc.activeDraft.blocks.push(excluded);
    deps.document.textHash = digest("hello\n" + excluded.text);
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
    expect(compiled.report.diagnostics.filter(item => item.code.startsWith("TABLE_"))).toEqual([]);
    expect(compiled.manifest.events.some(event => event.kind === "table")).toBe(false);
  });

  it("leaves a document without a Table unchanged", () => {
    const { doc, deps } = quoteBoxFixture();
    const compiled = compileTimelineV2(JSON.parse(JSON.stringify(doc)), deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status).toBe("ready");
    expect(compiled.report.diagnostics.map((item) => item.code).filter((code) => code.startsWith("TABLE_"))).toEqual([]);
    expect(compiled.manifest.events.some((event) => event.kind === "table")).toBe(false);
  });
});

function sequentialSpeechCutFixture(previousEnd?: { numerator: number; denominator: number }): {
  doc: ScriptDocumentV2;
  deps: CompilerDependenciesV2;
  incomingSlotId: string;
  presenterSlotId: string;
} {
  const doc = document();
  const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
  const text = "alpha beta gamma";
  const tokens = [
    { id: id(40), value: "alpha", startOffset: 0, endOffset: 5 },
    { id: id(41), value: "beta", startOffset: 6, endOffset: 10 },
    { id: id(42), value: "gamma", startOffset: 11, endOffset: 16 },
  ];
  row.text = text;
  row.tokens = tokens;
  const sequence = row.primaryVisualSequence!;
  const outgoing = sequence.slots[0]!;
  if (outgoing.kind !== "content") throw new Error("fixture requires an outgoing root slot");
  outgoing.payload = {
    kind: "visual", payloadId: id(17), pictureKind: "intentional_placeholder",
    source: { kind: "intentional_placeholder", text: "Outgoing picture" }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
  };
  const incomingSlotId = id(18);
  const presenterSlotId = id(20);
  sequence.slots.push(
    {
      id: incomingSlotId, kind: "content", relation: { kind: "sequential" },
      boundaryBefore: { kind: "spoken_word", anchor: { blockId: row.id, tokenId: id(41), affinity: "before", quotedWord: "beta", anchorVersion: row.version } },
      payload: {
        kind: "visual", payloadId: id(19), pictureKind: "intentional_placeholder",
        source: { kind: "intentional_placeholder", text: "Incoming picture" }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
      },
      playoutPolicy: "match_structural_interval", version: 1,
    },
    {
      id: presenterSlotId, kind: "content", relation: { kind: "sequential" },
      boundaryBefore: { kind: "spoken_word", anchor: { blockId: row.id, tokenId: id(42), affinity: "before", quotedWord: "gamma", anchorVersion: row.version } },
      payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval", version: 1,
    },
  );

  const deps = dependencies();
  deps.compiler.version = "compiler/v2-speech-cuts";
  const map = deps.narrationTimingMaps[0]!;
  map.textHash = digest(text);
  map.precision = previousEnd ? "audible_word_marks" : "next_word_derived";
  map.timingHash = digest("issue 601 sequential speech cut timing");
  map.audio!.timingHash = map.timingHash;
  map.tokens = [
    {
      tokenId: id(40), startOffset: 0, endOffset: 5, quotedText: "alpha", startTime: { numerator: 0, denominator: 1 },
      ...(previousEnd ? { audibleEnd: previousEnd, endBasis: "evidenced_audible_end" as const } : { endBasis: "next_word_derived" as const }),
    },
    {
      tokenId: id(41), startOffset: 6, endOffset: 10, quotedText: "beta", startTime: { numerator: 2, denominator: 1 },
      ...(previousEnd ? { audibleEnd: { numerator: 5, denominator: 2 }, endBasis: "evidenced_audible_end" as const } : { endBasis: "next_word_derived" as const }),
    },
    { tokenId: id(42), startOffset: 11, endOffset: 16, quotedText: "gamma", startTime: { numerator: 3, denominator: 1 }, endBasis: "unknown" },
  ];
  deps.document.textHash = map.textHash;
  deps.timeline.frameRate = { numerator: 24, denominator: 1 };
  deps.occurrenceResolutions = [];
  deps.preparedMedia = [];
  return { doc, deps, incomingSlotId, presenterSlotId };
}

function visualOnlyDocument(block: VisualOnlyBlockV2): ScriptDocumentV2 {
  const value = document();
  value.activeDraft.blocks = [block];
  return value;
}

function visualOnlyDependencies(): CompilerDependenciesV2 {
  const value = dependencies();
  value.narrationTimingMaps = [];
  value.occurrenceResolutions = [];
  value.preparedMedia = [];
  value.document.textHash = digest("");
  return value;
}

/** A bound, two-use Research cut at 24 fps; each placement has its own source interval. */
function researchTrimBuildFixture(): { document: ScriptDocumentV2; dependenciesFor: (doc: ScriptDocumentV2) => CompilerDependenciesV2 } {
  const first = withResearchClipUseRangeV2(researchOccurrence(730100), { startFrame: 12, endFrame: 108 });
  const second = researchOccurrence(730200);
  const doc = visualOnlyDocument(first);
  doc.activeDraft.blocks.push(second);
  const dependenciesFor = (current: ScriptDocumentV2): CompilerDependenciesV2 => {
    const deps = dependencies();
    deps.narrationTimingMaps = [];
    deps.document.textHash = digest("");
    const rows = current.activeDraft.blocks.filter((row): row is VisualOnlyBlockV2 => row.type === "visual_only");
    const prototype = deps.occurrenceResolutions[0]!;
    const preparedPrototype = deps.preparedMedia[0]!;
    deps.occurrenceResolutions = rows.map((row, index) => {
      const selected = row.visualOnlyTiming.selectedSourceRange!;
      const descriptor = structuredClone(prototype);
      descriptor.payloadId = row.payload.payloadId;
      descriptor.owner = { kind: "visual_only_block", blockId: row.id };
      descriptor.mediaReferenceId = row.frameBinding!.mediaReferenceId;
      descriptor.sourceSnapshot = {
        ...descriptor.sourceSnapshot, system: "research", snapshotId: row.researchClip!.clipId,
        version: row.researchClip!.clipVersion, packageId: row.frameBinding!.mediaReferenceId,
      };
      descriptor.logicalSourceBounds = { startFrame: 12, endFrame: 108, frameRate: { numerator: 24, denominator: 1 } };
      descriptor.sourceFrameMap.packageFrameZeroLogicalFrame = 0;
      descriptor.sourceFrameMap.decodedPackageFrameRate = { numerator: 24, denominator: 1 };
      descriptor.sourceFrameMap.decodedPackageFrameCount = 120;
      descriptor.sourceFrameMap.packageVideoTimeBase = { numerator: 1, denominator: 24 };
      descriptor.occurrenceSourceInFrame = selected.startFrame;
      descriptor.selectedSourceRange = { startFrame: selected.startFrame, endFrame: selected.startFrame + selected.durationFrames };
      descriptor.preparedMediaRequirementKey = `prep:research-${index}`;
      return descriptor;
    });
    deps.preparedMedia = rows.map((row, index) => {
      const selected = row.visualOnlyTiming.selectedSourceRange!;
      const descriptor = deps.occurrenceResolutions[index]!;
      const binding = structuredClone(preparedPrototype);
      binding.requirementKey = descriptor.preparedMediaRequirementKey!;
      binding.mode = "verified_reuse";
      delete binding.derivation;
      binding.originalSource = {
        mediaReferenceId: descriptor.mediaReferenceId, contentHash: descriptor.sourceSnapshot.contentHash,
        probeHash: descriptor.sourceSnapshot.probeHash,
      };
      binding.requestedRange.sourceInFrame = selected.startFrame;
      binding.requestedRange.duration = selected.durationFrames % 24 === 0
        ? { numerator: selected.durationFrames / 24, denominator: 1 }
        : { numerator: selected.durationFrames / 12, denominator: 2 };
      binding.timeMapping.sourceRate = { numerator: 24, denominator: 1 };
      binding.timeMapping.deliveredRate = { numerator: 24, denominator: 1 };
      binding.timeMapping.sourceFrameMap = structuredClone(descriptor.sourceFrameMap);
      binding.verification = {
        ...binding.verification, deliveredHash: descriptor.sourceSnapshot.contentHash,
        probeHash: descriptor.sourceSnapshot.probeHash, decodedFrameCount: 120,
        decodedFrameRate: { numerator: 24, denominator: 1 }, videoTimeBase: { numerator: 1, denominator: 24 },
      };
      return binding;
    });
    return deps;
  };
  return { document: doc, dependenciesFor };
}

describe("#389 bounded Research clip occurrence survives media requirements and timeline compilation", () => {
  const verify = (
    doc: ScriptDocumentV2, dependenciesFor: (doc: ScriptDocumentV2) => CompilerDependenciesV2,
    ranges: [number, number][],
  ) => {
    const deps = dependenciesFor(doc);
    const before = JSON.stringify([doc, deps]);
    expect(validateScriptDocumentV2(doc)).toMatchObject({ valid: true });
    const needs = resolveMediaRequirementsV2(doc, {
      timing: [], defaults: deps.authoringDefaults, sourceDescriptors: deps.occurrenceResolutions,
      frameRate: deps.timeline.frameRate,
    });
    expect(needs.ok, JSON.stringify(needs)).toBe(true);
    if (!needs.ok) throw new Error(JSON.stringify(needs));
    expect(needs.requirements.map((item) => item.requiredSourceRange)).toEqual(ranges.map(([startFrame, endFrame]) => ({ startFrame, endFrame })));
    expect(needs.requirements.map((item) => item.requestedRange.sourceInFrame)).toEqual(ranges.map(([start]) => start));
    expect(needs.durationFrames).toBe(ranges.reduce((sum, [start, end]) => sum + end - start, 0));
    const built = compileTimelineV2(doc, deps);
    expect(built.ok, JSON.stringify(built)).toBe(true);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.report.status).toBe("ready");
    const pictures = built.manifest.events.filter((event) => event.kind === "primary_visual");
    expect(pictures.map((event) => event.sourceRange)).toEqual(ranges.map(([startFrame, endFrame]) => ({ startFrame, endFrame })));
    let recordStart = 0;
    for (const [index, [start, end]] of ranges.entries()) {
      expect(pictures[index]?.recordRange).toEqual({ startFrame: recordStart, endFrame: recordStart + end - start });
      recordStart += end - start;
    }
    expect(JSON.stringify([doc, deps])).toBe(before);
  };

  it("compiles the exact atomic range and reset, with one Undo restoring the selected source interval", () => {
    const { document, dependenciesFor } = researchTrimBuildFixture();
    const clip = document.activeDraft.blocks[0] as VisualOnlyBlockV2;
    const command = { kind: "trim_research_clip", clipRowId: clip.id } as const;
    const session = createRowEditSessionV2(document);
    const refined = session.apply({ ...command, edge: "range", startFrame: 66, endFrame: 90 });
    expect(refined.ok, JSON.stringify(refined.diagnostics)).toBe(true);
    expect(refined.document.rowEditRevision).toBe(1);
    verify(refined.document, dependenciesFor, [[66, 90], [24, 60]]);
    const reset = session.apply({ ...command, edge: "reset" });
    expect(reset.ok, JSON.stringify(reset.diagnostics)).toBe(true);
    expect(reset.document.rowEditRevision).toBe(2);
    verify(reset.document, dependenciesFor, [[12, 108], [24, 60]]);
    expect(reset.document.activeDraft.blocks[0]).toMatchObject({ researchClip: clip.researchClip, frameBinding: clip.frameBinding, payload: clip.payload });
    expect(reset.document.activeDraft.blocks[1]).toEqual(document.activeDraft.blocks[1]);
    expect(session.undo().document).toEqual({ ...refined.document, rowEditRevision: 3 });
    verify(session.document, dependenciesFor, [[66, 90], [24, 60]]);
  });

  it("builds an inward trim without touching the Research snapshot or another use; clearing restores the full clip", () => {
    const { document: original, dependenciesFor } = researchTrimBuildFixture();
    const clip = original.activeDraft.blocks[0] as VisualOnlyBlockV2;
    const other = original.activeDraft.blocks[1];
    const frozen = structuredClone(original);
    verify(original, dependenciesFor, [[12, 108], [24, 60]]);

    const trimmedIn = applyRowEditV2(original, 0, { kind: "trim_research_clip", clipRowId: clip.id, edge: "in", frame: 36 });
    expect(trimmedIn.ok, JSON.stringify(trimmedIn.diagnostics)).toBe(true);
    const trimmedOut = applyRowEditV2(trimmedIn.document, trimmedIn.document.rowEditRevision ?? 0, { kind: "trim_research_clip", clipRowId: clip.id, edge: "out", frame: 72 });
    expect(trimmedOut.ok, JSON.stringify(trimmedOut.diagnostics)).toBe(true);
    verify(trimmedOut.document, dependenciesFor, [[36, 72], [24, 60]]);
    const first = trimmedOut.document.activeDraft.blocks[0] as VisualOnlyBlockV2;
    expect(first.researchClip).toEqual(clip.researchClip);
    expect(first.frameBinding).toEqual(clip.frameBinding);
    expect(trimmedOut.document.activeDraft.blocks[1]).toEqual(other);
    expect(original).toEqual(frozen);

    const invalid = [
      { edge: "in", frame: 11 }, { edge: "out", frame: 109 },
      { edge: "out", frame: 36 }, { edge: "in", frame: 72 },
    ] as const;
    for (const attempt of invalid) {
      const refused = applyRowEditV2(trimmedOut.document, trimmedOut.document.rowEditRevision ?? 0, {
        kind: "trim_research_clip", clipRowId: clip.id, ...attempt,
      });
      expect(refused.ok).toBe(false);
      expect(refused.diagnostics).toMatchObject([{ code: "RESEARCH_CLIP_TRIM_INVALID" }]);
      expect(refused.document).toEqual(trimmedOut.document);
    }

    const resetIn = applyRowEditV2(trimmedOut.document, trimmedOut.document.rowEditRevision ?? 0, { kind: "trim_research_clip", clipRowId: clip.id, edge: "in", frame: 12 });
    expect(resetIn.ok).toBe(true);
    const cleared = applyRowEditV2(resetIn.document, resetIn.document.rowEditRevision ?? 0, { kind: "trim_research_clip", clipRowId: clip.id, edge: "clear_out" });
    expect(cleared.ok).toBe(true);
    verify(cleared.document, dependenciesFor, [[12, 108], [24, 60]]);
    expect((cleared.document.activeDraft.blocks[0] as VisualOnlyBlockV2).visualOnlyTiming).toEqual(clip.visualOnlyTiming);

    const session = createRowEditSessionV2(original);
    expect(session.apply({ kind: "trim_research_clip", clipRowId: clip.id, edge: "in", frame: 36 }).ok).toBe(true);
    expect(session.apply({ kind: "trim_research_clip", clipRowId: clip.id, edge: "out", frame: 72 }).ok).toBe(true);
    expect(session.undo().ok).toBe(true);
    const undone = session.undo();
    expect(undone.ok).toBe(true);
    verify(undone.document, dependenciesFor, [[12, 108], [24, 60]]);
    expect((undone.document.activeDraft.blocks[0] as VisualOnlyBlockV2).researchClip).toEqual(clip.researchClip);
  });
});

function threeRowMusicFixture(samples = 48000 * 16, lengths = [4000, 4000, 4000]): { doc: ScriptDocumentV2; deps: CompilerDependenciesV2 } {
  const first = intentionalSlateBlock(lengths[0]);
  const second = { ...intentionalSlateBlock(lengths[1]), id: id(180), orderKey: "a1", payload: { ...intentionalSlateBlock().payload, payloadId: id(181) } } as VisualOnlyBlockV2;
  const third = { ...intentionalSlateBlock(lengths[2]), id: id(182), orderKey: "a2", payload: { ...intentionalSlateBlock().payload, payloadId: id(183) } } as VisualOnlyBlockV2;
  const doc = visualOnlyDocument(first);
  doc.activeDraft.blocks.push(second, third);
  const deps = visualOnlyDependencies();
  deps.timeline.frameRate = { numerator: 24, denominator: 1 };
  const source = { mediaReferenceId: id(184), artifactId: id(185), artifactVersion: 1, contentHash: digest("synthetic music") };
  doc.rowAudioSpans = [{ id: id(186), startRowId: first.id, endRowId: third.id, source, settings: { gainDb: -12 } }];
  deps.musicBindings = [{ spanId: id(186), source: structuredClone(source), displayFilename: "synthetic.wav", status: "ready", sampleRate: 48000, channels: 1, durationSamples: samples }];
  deps.roles.musicTrackId = "music-a5";
  deps.tracks.push({ id: "music-a5", kind: "audio", index: 5, name: "A5 Music" });
  return { doc, deps };
}

function wordMusicFixture() {
  const { doc, deps } = threeRowMusicFixture();
  const template = dependencies().narrationTimingMaps[0]!;
  const [first, second] = [
    ["one", "two", "three", "four", "echo", "echo"],
    ["five", "six", "seven", "eight"],
  ].map((words, rowIndex): NarrationBlockV2 => {
    const row = document().activeDraft.blocks[0] as NarrationBlockV2;
    row.id = doc.activeDraft.blocks[rowIndex]!.id;
    row.orderKey = `a${rowIndex}`;
    row.text = words.join(" ");
    let offset = 0;
    row.tokens = words.map((value, wordIndex) => {
      const token = { id: id(210 + rowIndex * 10 + wordIndex), value, startOffset: offset, endOffset: offset + value.length };
      offset = token.endOffset + 1;
      return token;
    });
    const seq = row.primaryVisualSequence!;
    seq.id = id(230 + rowIndex);
    const slot = seq.slots[0]!;
    if (slot.kind !== "content") throw new Error("fixture requires a picture");
    slot.id = id(232 + rowIndex);
    slot.payload = {
      kind: "visual", payloadId: id(234 + rowIndex), pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: "Synthetic music test picture" },
      sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
    };
    const marks = row.tokens.map((token, index) => ({
      tokenId: token.id, quotedText: token.value, startOffset: token.startOffset, endOffset: token.endOffset,
      startTime: index % 2 === 0 ? { numerator: index / 2, denominator: 1 } : { numerator: index, denominator: 2 },
      audibleEnd: { numerator: 2 * index + 1, denominator: 4 }, endBasis: "evidenced_audible_end" as const,
    }));
    const timingHash = digest(`music-word-timing:${row.id}`);
    const narrationAssetId = id(236 + rowIndex);
    const audioHash = digest(`music-word-audio:${row.id}`);
    deps.narrationTimingMaps.push({
      ...template, blockId: row.id, blockRevision: row.version, textHash: digest(row.text), timingHash, narrationAssetId, audioHash,
      precision: "audible_word_marks", tokens: [marks[0]!, ...marks.slice(1)],
      audio: { ...template.audio!, timingHash, narrationAssetId, audioHash, locator: `Builds/narration/row-${rowIndex}.wav` },
    });
    doc.activeDraft.blocks[rowIndex] = row;
    return row;
  });
  const [fifth, third] = [first!.tokens[4]!, second!.tokens[2]!];
  deps.document.textHash = digest(`${first!.text}\n${second!.text}`);
  const timing = {
    sourceInFrame: 12,
    timelineIn: { kind: "word", anchor: { blockId: first!.id, tokenId: fifth.id, affinity: "before", quotedWord: fifth.value, anchorVersion: first!.version } },
    timelineOut: { kind: "word", anchor: { blockId: second!.id, tokenId: third.id, affinity: "after", quotedWord: third.value, anchorVersion: second!.version } },
  } satisfies MusicCueTimingV2;
  const span = doc.rowAudioSpans![0]!;
  span.endRowId = second!.id;
  return { doc, deps, row: first!, timing, span };
}

describe("#676 exact section markers", () => {
  const section = (n: number, title: string, orderKey: string): SectionBlock => ({ type: "section", id: id(n), orderKey, title, version: 1 });
  const compile = (doc: ScriptDocumentV2, deps: CompilerDependenciesV2) => {
    const result = compileTimelineV2(doc, deps);
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result;
  };
  const markers = (result: ReturnType<typeof compile>) => result.manifest.events.filter((event) => event.kind === "script_marker");

  it("emits stable section IDs, exact titles and one-frame ranges without changing programme events", () => {
    const { doc, deps } = threeRowMusicFixture(48000 * 16, [4000, 2000, 1000]);
    delete doc.rowAudioSpans;
    delete deps.musicBindings;
    const baseline = compile(doc, deps);
    const [first, second, third] = doc.activeDraft.blocks;
    const opening = section(9903, "Opening — 第一章", "Zz");
    const closing = section(9904, "Closing", "a1z");
    doc.activeDraft.blocks = [opening, first!, second!, closing, third!];
    const frozen = structuredClone(doc);
    const initial = compile(doc, deps);
    expect(initial.report.status).toBe("ready");
    expect(initial.manifest.timeline).toEqual(baseline.manifest.timeline);
    expect(initial.manifest.events.filter((event) => event.kind !== "script_marker")).toEqual(baseline.manifest.events);
    expect(initial.report.itemResults).toEqual(baseline.report.itemResults);
    expect(markers(initial)).toMatchObject([
      { trackId: deps.roles.markerTrackId, trackRole: "marker", recordRange: { startFrame: 0, endFrame: 1 }, provenance: { blockId: opening.id }, marker: { supportingItemId: opening.id, text: opening.title } },
      { trackId: deps.roles.markerTrackId, trackRole: "marker", recordRange: { startFrame: 144, endFrame: 145 }, provenance: { blockId: closing.id }, marker: { supportingItemId: closing.id, text: closing.title } },
    ]);
    for (const marker of markers(initial)) expect(initial.report.eventResults.find((event) => event.eventId === marker.eventId)).toMatchObject({ kind: "script_marker", disposition: "placed", recordRange: marker.recordRange, message: marker.marker!.text });
    expect(compile(doc, deps).manifestJson).toBe(initial.manifestJson);
    expect(compile(doc, deps).reportJson).toBe(initial.reportJson);
    expect(doc).toEqual(frozen);
    readFrozenInput("named-section-markers", doc, deps);
    readGolden("named-section-markers.manifest", initial.manifestJson);
    readGolden("named-section-markers.report", initial.reportJson);

    opening.title = "Renamed opening";
    opening.version++;
    const renamed = compile(doc, deps);
    expect(markers(renamed)).toEqual([{ ...markers(initial)[0]!, marker: { supportingItemId: opening.id, text: opening.title } }, markers(initial)[1]]);

    doc.activeDraft.blocks = [closing, third!, opening, first!, second!];
    doc.activeDraft.blocks.forEach((block, index) => { block.orderKey = `a${index}`; });
    const reordered = compile(doc, deps);
    expect(markers(reordered)).toMatchObject([
      { eventId: markers(initial)[1]!.eventId, marker: { supportingItemId: closing.id }, recordRange: { startFrame: 0, endFrame: 1 } },
      { eventId: markers(initial)[0]!.eventId, marker: { supportingItemId: opening.id, text: opening.title }, recordRange: { startFrame: 24, endFrame: 25 } },
    ]);
    expect(reordered.manifest.timeline.durationFrames).toBe(initial.manifest.timeline.durationFrames);
  });

  it("reports empty sections separately and does not borrow the next section's row or extend the programme", () => {
    const doc = visualOnlyDocument(intentionalSlateBlock(2000));
    const deps = visualOnlyDependencies();
    const empty = section(9905, "Empty", "Zx");
    const timed = section(9906, "Timed", "Zy");
    const tail = section(9907, "Tail", "a1");
    doc.activeDraft.blocks = [empty, timed, ...doc.activeDraft.blocks, tail];
    const result = compile(doc, deps);
    expect(markers(result)).toMatchObject([{ recordRange: { startFrame: 0, endFrame: 1 }, marker: { supportingItemId: timed.id, text: timed.title } }]);
    for (const heading of [empty, tail]) {
      const diagnostic = result.report.diagnostics.find((item) => item.entity.id === heading.id);
      expect(diagnostic).toMatchObject({ code: "STALE_ANCHOR", severity: "warning", entity: { kind: "block", id: heading.id } });
      expect(diagnostic?.message).toContain("no duration-bearing Draft row");
    }
    expect(result.manifest.timeline.durationFrames).toBe(48);
  });

  it("keeps the existing compiler refusal when narration duration is unknown", () => {
    const doc = document();
    doc.activeDraft.blocks.unshift(section(9908, "Untimed", "Zz"));
    const deps = dependencies();
    deps.narrationTimingMaps = [];
    const result = compileTimelineV2(doc, deps);
    expect(result).toMatchObject({ ok: false, diagnostics: [{ code: "NARRATION_DURATION_UNKNOWN", entityId: id(6) }] });
  });

  it("does not shift a section past a duration-bearing row with unresolved timing, or guess later starts", () => {
    const { doc, deps } = threeRowMusicFixture();
    delete doc.rowAudioSpans;
    delete deps.musicBindings;
    const [first, second, third] = doc.activeDraft.blocks as VisualOnlyBlockV2[];
    first!.payload = {
      kind: "visual", payloadId: first!.payload.payloadId, pictureKind: "clip",
      source: { kind: "media_reference", mediaReferenceId: id(9912) }, audioPolicy: "mute", framingPolicy: "contain",
    };
    first!.visualOnlyTiming = { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 24 } };
    const missing = section(9913, "Missing source rate", "Zz");
    const later = section(9914, "Later section", "a1z");
    doc.activeDraft.blocks = [missing, first!, second!, later, third!];
    const result = compile(doc, deps);
    expect(markers(result)).toHaveLength(0);
    expect(result.report.status).toBe("blocked");
    for (const heading of [missing, later]) {
      const diagnostic = result.report.diagnostics.find((item) => item.entity.id === heading.id);
      expect(diagnostic).toMatchObject({ code: "STALE_ANCHOR", severity: "blocking", entity: { id: heading.id } });
      expect(diagnostic?.message).toContain("no exact timed Draft row start");
    }
  });

  it("preserves an exact editor note on a section's frame and blocks readiness with a section diagnostic", () => {
    const doc = document();
    const heading = section(9909, "Opening", "Zz");
    doc.activeDraft.blocks.unshift(heading);
    doc.activeDraft.supportingItems.push({
      id: id(9910), orderKey: "a1", version: 1, role: "editor_note", content: "Existing note",
      placement: { kind: "point", anchor: { kind: "word", anchor: { blockId: id(6), tokenId: id(7), affinity: "before", quotedWord: "hello", anchorVersion: 1 } } },
    });
    const result = compile(doc, dependencies());
    expect(markers(result)).toMatchObject([{ recordRange: { startFrame: 0, endFrame: 1 }, marker: { supportingItemId: id(9910), text: "Existing note" } }]);
    expect(result.report.itemResults).toMatchObject([{ itemId: id(9910), disposition: "placed" }]);
    expect(result.report.status).toBe("blocked");
    const diagnostic = result.report.diagnostics.find((item) => item.entity.id === heading.id);
    expect(diagnostic).toMatchObject({ code: "COLLAPSED_BOUNDARY", severity: "blocking", entity: { id: heading.id } });
    expect(diagnostic?.message).toContain("exact frame 0");
  });

  it("preserves the existing music warning marker and reports a section collision at its exact frame", () => {
    const { doc, deps } = threeRowMusicFixture();
    deps.musicBindings = [];
    const baseline = compile(doc, deps);
    const heading = section(9911, "Opening", "Zz");
    doc.activeDraft.blocks.unshift(heading);
    const result = compile(doc, deps);
    expect(markers(result)).toEqual(markers(baseline));
    expect(result.report.status).toBe("blocked");
    expect(result.report.diagnostics.find((item) => item.code === "MUSIC_FILE_MISSING")).toMatchObject({ severity: "warning" });
    const diagnostic = result.report.diagnostics.find((item) => item.entity.id === heading.id);
    expect(diagnostic).toMatchObject({ code: "COLLAPSED_BOUNDARY", severity: "blocking", entity: { id: heading.id } });
    expect(diagnostic?.message).toContain("exact frame 0");
  });
});

describe("#923 authored marker frame conflicts", () => {
  it("blocks both notes at one exact frame and preserves distinct-frame notes without changing runtime", () => {
    const { doc, deps } = threeRowMusicFixture();
    delete doc.rowAudioSpans;
    delete deps.musicBindings;
    const compile = () => {
      const result = compileTimelineV2(doc, deps);
      if (!result.ok) throw new Error(JSON.stringify(result));
      return result;
    };
    const baseline = compile();
    expect(baseline.report.status).toBe("ready");
    const [first, second, third] = doc.activeDraft.blocks;
    const firstPoint = { kind: "point", anchor: { kind: "between_blocks", beforeBlockId: first!.id, afterBlockId: second!.id } } as const;
    const secondPoint = { kind: "point", anchor: { kind: "between_blocks", beforeBlockId: second!.id, afterBlockId: third!.id } } as const;
    const firstNote = { id: id(9912), orderKey: "a1", version: 2, role: "editor_note", content: "Check this cut.\nFull note.", placement: firstPoint } satisfies SupportingItemV2;
    const secondNote = { id: id(9911), orderKey: "a2", version: 1, role: "editor_note", content: "Check the next cut.", placement: secondPoint } satisfies SupportingItemV2;
    doc.activeDraft.supportingItems.push(firstNote, secondNote);

    const distinct = compile();
    expect(distinct.report.status).toBe("ready");
    const markers = distinct.manifest.events.filter((event) => event.kind === "script_marker");
    expect(markers).toMatchObject([
      { recordRange: { startFrame: 96, endFrame: 97 }, marker: { supportingItemId: firstNote.id, text: firstNote.content } },
      { recordRange: { startFrame: 192, endFrame: 193 }, marker: { supportingItemId: secondNote.id, text: secondNote.content } },
    ]);
    expect(distinct.report.itemResults).toEqual([
      { itemId: firstNote.id, version: 2, role: "editor_note", disposition: "placed", recordRange: { startFrame: 96, endFrame: 97 }, reason: null },
      { itemId: secondNote.id, version: 1, role: "editor_note", disposition: "placed", recordRange: { startFrame: 192, endFrame: 193 }, reason: null },
    ]);

    doc.activeDraft.supportingItems[1] = { ...secondNote, placement: firstPoint };
    const conflict = compile();
    expect(conflict.report.status).toBe("blocked");
    const diagnostics = conflict.report.diagnostics.filter((item) => item.code === "COLLAPSED_BOUNDARY");
    expect(diagnostics).toHaveLength(1);
    const diagnostic = diagnostics[0]!;
    expect(diagnostic).toMatchObject({ severity: "blocking", entity: { kind: "supporting_item", id: secondNote.id } });
    expect(diagnostic.message).toContain("exact frame 96");
    expect(diagnostic.message).toContain(firstNote.id);
    expect(diagnostic.message).toContain(secondNote.id);
    expect(conflict.report.readiness).toMatchObject({ preview: "blocked", release: "blocked", blockingIssueIds: [diagnostic.id] });
    expect(conflict.report.itemResults).toEqual(distinct.report.itemResults.map((item) => ({ ...item, disposition: "blocked", recordRange: { startFrame: 96, endFrame: 97 }, reason: diagnostic.message })));
    expect(conflict.manifest.supportingItemResults).toEqual(conflict.report.itemResults);
    const conflictingMarkers = conflict.manifest.events.filter((event) => event.kind === "script_marker");
    expect(conflictingMarkers).toHaveLength(2);
    for (const marker of markers) {
      expect(conflictingMarkers.find((event) => event.eventId === marker.eventId)).toMatchObject({
        marker: marker.marker, recordRange: { startFrame: 96, endFrame: 97 },
      });
      expect(conflict.report.eventResults.find((event) => event.eventId === marker.eventId)).toMatchObject({ disposition: "blocked", recordRange: { startFrame: 96, endFrame: 97 }, message: marker.marker!.text });
    }
    for (const result of [distinct, conflict]) {
      expect(result.manifest.timeline).toEqual(baseline.manifest.timeline);
      expect(result.manifest.events.filter((event) => event.kind !== "script_marker")).toEqual(baseline.manifest.events);
    }
    expect(compile().reportJson).toBe(conflict.reportJson);
  });

  it("preserves music diagnostics and citation dispositions alongside conflicting authored notes", () => {
    const { doc, deps } = threeRowMusicFixture(48000 * 4);
    deps.compiler.reportCitationText = "report-citation-text/v1";
    const [first, second] = doc.activeDraft.blocks;
    const point = { kind: "point", anchor: { kind: "between_blocks", beforeBlockId: first!.id, afterBlockId: second!.id } } as const;
    const compile = () => {
      const result = compileTimelineV2(doc, deps);
      if (!result.ok) throw new Error(JSON.stringify(result));
      return result;
    };
    const baseline = compile();
    expect(baseline.report.status).toBe("ready");
    expect(baseline.manifest.events.filter((event) => event.kind === "script_marker").map((event) => event.recordRange.startFrame)).toEqual([96]);
    const baselineNeeds = resolveMediaRequirementsV2(doc, { timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults, sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate });
    const baselinePrompter = exportPrompter(doc, { includeSectionNavigation: true, includeBeatNumbers: true });
    expect(baselineNeeds.ok).toBe(true);
    expect(baselinePrompter.ok).toBe(true);
    const placedCitation = { id: id(9915), orderKey: "a1", version: 3, role: "citation", content: "Research evidence", placement: point } satisfies SupportingItemV2;
    const unplacedCitation = { id: id(9916), orderKey: "a2", version: 2, role: "citation", content: "Detached evidence", placement: { kind: "unplaced", reason: "Original text removed" } } satisfies SupportingItemV2;
    doc.activeDraft.supportingItems.push(placedCitation, unplacedCitation);
    const cited = compile();
    const citationResults = [
      { itemId: placedCitation.id, version: 3, role: "citation", disposition: "omitted", recordRange: null, reason: null, content: "Research evidence" },
      { itemId: unplacedCitation.id, version: 2, role: "citation", disposition: "unplaced", recordRange: null, reason: "Original text removed", content: "Detached evidence" },
    ];
    expect(cited.report.itemResults).toEqual(citationResults);
    // The readable row lives in the report only; the manifest keeps its original shape.
    expect(cited.manifest.supportingItemResults).toEqual(citationResults.map((item) => ({ itemId: item.itemId, version: item.version, role: item.role, disposition: item.disposition, recordRange: item.recordRange, reason: item.reason })));
    // Citations are evidence only: no event, source preparation, runtime or prompter speech.
    const mediaInput = { timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults, sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate };
    const prompter = (value: ScriptDocumentV2) => exportPrompter(value, { includeSectionNavigation: true, includeBeatNumbers: true });
    expect(cited.manifest.events).toEqual(baseline.manifest.events);
    expect(cited.manifest.timeline).toEqual(baseline.manifest.timeline);
    expect(cited.manifest.sources).toEqual(baseline.manifest.sources);
    expect(cited.report.mediaPreparation).toEqual(baseline.report.mediaPreparation);
    const citedNeeds = resolveMediaRequirementsV2(doc, mediaInput);
    expect(citedNeeds.ok).toBe(true);
    expect(citedNeeds).toEqual(baselineNeeds);
    expect(prompter(doc)).toEqual(baselinePrompter);
    expect(JSON.stringify(prompter(doc))).not.toContain("Research evidence");

    // Freeze revision A, then edit the live citation: the frozen job still reports A, and only a new freeze reports B.
    const frozenDoc = structuredClone(doc);
    placedCitation.content = "Edited after the freeze";
    placedCitation.version = 4;
    const frozenBuild = compileTimelineV2(frozenDoc, deps);
    if (!frozenBuild.ok) throw new Error(JSON.stringify(frozenBuild));
    expect(frozenBuild.reportJson).toBe(cited.reportJson);
    expect(frozenBuild.report.itemResults[0]).toMatchObject({ itemId: placedCitation.id, version: 3, content: "Research evidence" });
    expect(frozenBuild.reportJson).not.toContain("Edited after the freeze");
    const refrozen = compile();
    expect(refrozen.report.itemResults[0]).toMatchObject({ itemId: placedCitation.id, version: 4, content: "Edited after the freeze" });
    expect(refrozen.manifest.events).toEqual(baseline.manifest.events);
    placedCitation.content = "Research evidence";
    placedCitation.version = 3;

    doc.activeDraft.supportingItems.push(
      { id: id(9917), orderKey: "a3", version: 1, role: "editor_note", content: "First note", placement: point },
      { id: id(9918), orderKey: "a4", version: 1, role: "editor_note", content: "Second note", placement: point },
    );
    const conflict = compile();
    expect(conflict.report.status).toBe("blocked");
    expect(conflict.report.itemResults.filter((item) => item.role === "citation")).toEqual(citationResults);
    expect(conflict.manifest.supportingItemResults.filter((item) => item.role === "citation")).toEqual(citationResults.map((item) => ({ itemId: item.itemId, version: item.version, role: item.role, disposition: item.disposition, recordRange: item.recordRange, reason: item.reason })));
    expect(conflict.report.diagnostics.filter((item) => item.code === "MUSIC_SOURCE_SHORTER")).toEqual(
      baseline.report.diagnostics.filter((item) => item.code === "MUSIC_SOURCE_SHORTER"),
    );
    expect(conflict.report.diagnostics.some((item) => item.code === "MUSIC_SOURCE_SHORTER")).toBe(true);
    expect(conflict.manifest.events.filter((event) => event.kind === "script_marker").map((event) => [event.recordRange.startFrame, event.marker?.supportingItemId]).sort()).toEqual(
      [[96, id(9917)], [96, id(9918)]],
    );
    expect(conflict.manifest.events.filter((event) => event.kind !== "script_marker")).toEqual(baseline.manifest.events.filter((event) => event.kind !== "script_marker"));
    expect(conflict.manifest.timeline).toEqual(baseline.manifest.timeline);
  });

  it("keeps citation text out of reports built under frozen dependencies that predate it", () => {
    const { doc, deps } = threeRowMusicFixture(48000 * 4);
    const [first, second] = doc.activeDraft.blocks;
    const point = { kind: "point", anchor: { kind: "between_blocks", beforeBlockId: first!.id, afterBlockId: second!.id } } as const;
    doc.activeDraft.supportingItems.push(
      { id: id(9921), orderKey: "a1", version: 3, role: "citation", content: "Research evidence", placement: point },
      { id: id(9922), orderKey: "a2", version: 2, role: "citation", content: "Detached evidence", placement: { kind: "unplaced", reason: "Original text removed" } },
    );
    const historical = compileTimelineV2(doc, deps);
    if (!historical.ok) throw new Error(JSON.stringify(historical.diagnostics.map((item) => item.code)));
    expect(historical.report.itemResults).toEqual([
      { itemId: id(9921), version: 3, role: "citation", disposition: "omitted", recordRange: null, reason: null },
      { itemId: id(9922), version: 2, role: "citation", disposition: "unplaced", recordRange: null, reason: "Original text removed" },
    ]);
    expect(historical.reportJson).not.toContain("Research evidence");
    // Only the frozen marker changes the report: the manifest is unchanged either way.
    const current = structuredClone(deps);
    current.compiler.reportCitationText = "report-citation-text/v1";
    const retained = compileTimelineV2(doc, current);
    if (!retained.ok) throw new Error(JSON.stringify(retained.diagnostics.map((item) => item.code)));
    expect(retained.report.itemResults.map((item) => ("content" in item ? item.content : undefined))).toEqual(["Research evidence", "Detached evidence"]);
    expect(retained.manifest.supportingItemResults).toEqual(historical.manifest.supportingItemResults);
  });

  it("keeps a citation longer than the generic report string limit exactly, as the saved script allows", () => {
    const { doc, deps } = threeRowMusicFixture(48000 * 4);
    deps.compiler.reportCitationText = "report-citation-text/v1";
    const [first, second] = doc.activeDraft.blocks;
    const point = { kind: "point", anchor: { kind: "between_blocks", beforeBlockId: first!.id, afterBlockId: second!.id } } as const;
    for (const length of [4096, 4097, 20000]) {
      const content = `${"Long evidence. ".repeat(Math.ceil(length / 15))}`.slice(0, length);
      doc.activeDraft.supportingItems = [{ id: id(9930), orderKey: "a1", version: 1, role: "citation", content, placement: point }];
      const compiled = compileTimelineV2(doc, deps);
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics.map((item) => item.code)));
      expect(compiled.report.status).toBe("ready");
      expect(compiled.report.itemResults).toEqual([
        { itemId: id(9930), version: 1, role: "citation", disposition: "omitted", recordRange: null, reason: null, content },
      ]);
    }
  });
});

describe("#100 verified A5 music compilation", () => {
  const compile = (doc: ScriptDocumentV2, deps: CompilerDependenciesV2) => {
    const result = compileTimelineV2(doc, deps);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result;
  };

  it("#617 composes a command-created cue, exact word pins, trim and fade across saved round trips", () => {
    const { doc, deps, row, span, timing } = wordMusicFixture();
    delete doc.rowAudioSpans;
    const save = (candidate: ScriptDocumentV2) => {
      const reloaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(candidate));
      if (!reloaded.ok) throw new Error(JSON.stringify(reloaded.diagnostics));
      expect(reloaded.document).toEqual(candidate);
      return reloaded.document;
    };
    const session = createRowEditSessionV2(doc, undefined, [span.source]);
    const add = { kind: "create_row_audio_span", cueId: span.id, rowId: row.id,
      expectedRowVersion: row.version, source: span.source } as const;
    const created = session.apply(add);
    expect(created.ok).toBe(true);
    expect(session.apply(add).ok).toBe(false);
    expect(session.undoDepth).toBe(1);
    const added = save(created.document);
    const move = { kind: "move_music_cue_endpoint", cueId: span.id,
      endpoint: "timelineOut", point: timing.timelineOut, expectedRevision: session.revision } as const;
    expect(session.apply(move).ok).toBe(true);
    const moved = session.apply({ ...move, endpoint: "timelineIn", point: timing.timelineIn,
      expectedRevision: session.revision });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    const pinned = save(moved.document);
    expect(pinned.rowAudioSpans![0]!.timing).toEqual({ ...timing, sourceInFrame: 0 });
    const depth = session.undoDepth;
    for (const [invalid, code] of [
      [{ ...move, expectedRevision: session.revision, point: timing.timelineIn }, "MUSIC_CUE_SPAN_REVERSED"],
      [{ ...move, expectedRevision: session.revision, point: { ...timing.timelineOut,
        anchor: { ...timing.timelineOut.anchor, tokenId: id(99999) } } }, "MUSIC_CUE_ANCHOR_INVALID"],
      [move, "ROW_REVISION_STALE"],
    ] as const) {
      expect(session.apply(invalid)).toMatchObject({ ok: false, diagnostics: [{ code }] });
      expect(session.document).toEqual(pinned);
      expect(session.undoDepth).toBe(depth);
    }
    expect(session.undo().document.rowAudioSpans![0]!.timing?.timelineIn).not.toEqual(timing.timelineIn);
    expect(session.redo().document.rowAudioSpans).toEqual(pinned.rowAudioSpans);
    const revision = pinned.rowEditRevision!;
    const trimCommand = { kind: "set_music_cue_source_trim", cueId: span.id, expectedRevision: revision, sourceInFrame: 24 } as const;
    const trim = editMusicCueSettingsV2(pinned, revision, trimCommand, deps);
    expect(trim.ok, JSON.stringify(trim.diagnostics)).toBe(true);
    const trimmed = save(trim.document);
    const fadeCommand = { kind: "set_music_cue_fade_out", cueId: span.id,
      expectedRevision: trimmed.rowEditRevision!, fadeOutMs: 500 } as const;
    const fade = editMusicCueSettingsV2(trimmed, trimmed.rowEditRevision!, fadeCommand, deps);
    expect(fade.ok, JSON.stringify(fade.diagnostics)).toBe(true);
    const saved = save(fade.document);
    expect(saved.activeDraft).toEqual(doc.activeDraft);
    expect(saved.rowAudioSpans![0]).toMatchObject({ source: span.source,
      timing: { ...timing, sourceInFrame: 24 }, settings: { gainDb: -12, fadeOutMs: 500 } });
    expect(added.rowAudioSpans![0]!.source).toEqual(saved.rowAudioSpans![0]!.source);
    const built = compile(saved, deps);
    expect(built.report.status).toBe("ready");
    expect(built.manifest.events.find(event => event.kind === "music")).toMatchObject({
      trackId: "music-a5", recordRange: { startFrame: 48, endFrame: 126 },
      sourceRange: { startFrame: 24, endFrame: 102 }, music: { spanId: span.id, fadeOutFrames: 12 },
    });
    expect(built.manifest.events.filter(event => event.kind !== "music")).toEqual(
      compile(pinned, deps).manifest.events.filter(event => event.kind !== "music"));
    const before = structuredClone(saved);
    const stale = structuredClone(deps);
    stale.narrationTimingMaps[0]!.blockRevision++;
    const wrongSource = structuredClone(deps);
    wrongSource.musicBindings![0]!.source.contentHash = digest("different kept audio");
    for (const evidence of [undefined, stale, wrongSource]) {
      const refusal = editMusicCueSettingsV2(saved, saved.rowEditRevision!, {
        ...fadeCommand, expectedRevision: saved.rowEditRevision!, fadeOutMs: 1000,
      }, evidence);
      expect(refusal.ok).toBe(false);
      expect(refusal.document).toBe(saved);
    }
    expect(saved).toEqual(before);
  });

  it("#617 matches a saved fixed-source cue, restores its former hold on removal and undoes exactly", () => {
    const { doc, deps } = threeRowMusicFixture();
    const row = doc.activeDraft.blocks[1] as VisualOnlyBlockV2;
    row.visualOnlyTiming.durationOverrideMs = 3000;
    const span = doc.rowAudioSpans![0]!;
    delete doc.rowAudioSpans;
    const session = createRowEditSessionV2(doc, undefined, [span.source]);
    const save = () => {
      const loaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(session.document));
      if (!loaded.ok) throw new Error(JSON.stringify(loaded.diagnostics));
      expect(loaded.document).toEqual(session.document);
      return loaded.document;
    };
    expect(session.apply({ kind: "create_row_audio_span", cueId: span.id, rowId: row.id,
      expectedRowVersion: row.version, source: span.source }).ok).toBe(true);
    const match = { kind: "set_visual_only_audio_match", rowId: row.id, payloadId: row.payload.payloadId, cueId: span.id } as const;
    const added = save();
    expect(session.apply(match).ok).toBe(false);
    expect(session.document).toEqual(added);
    expect(session.undoDepth).toBe(1);
    const timing = { sourceInFrame: 24, sourceOutFrame: 144,
      timelineIn: { kind: "row_edge", blockId: row.id, edge: "start" } } satisfies MusicCueTimingV2;
    expect(session.applyMusicCueEdit({ cueId: span.id, timing, fadeOutMs: 500 }).ok).toBe(true);
    const pinned = save();
    const matched = session.apply(match);
    expect(matched.ok, JSON.stringify(matched.diagnostics)).toBe(true);
    const saved = save();
    expect(saved.rowAudioSpans).toEqual(pinned.rowAudioSpans);
    expect((saved.activeDraft.blocks[1] as VisualOnlyBlockV2).visualOnlyTiming).toMatchObject({
      durationOverrideMs: 3000, matchAudioDuration: { cueId: span.id },
    });
    const built = compile(saved, deps);
    expect(built.report.status).toBe("ready");
    expect(built.manifest.events.find(event => event.kind === "music")).toMatchObject({
      sourceRange: { startFrame: 24, endFrame: 144 }, recordRange: { startFrame: 96, endFrame: 216 },
      music: { fadeOutFrames: 12 },
    });
    expect(built.manifest.events.find(event => event.kind === "placeholder" && event.provenance.blockId === row.id)?.recordRange)
      .toEqual({ startFrame: 96, endFrame: 216 });
    const denied = session.apply({ kind: "move_music_cue_endpoint", cueId: span.id, endpoint: "timelineOut",
      expectedRevision: session.revision, point: { kind: "row_edge", blockId: row.id, edge: "end" } });
    expect(denied.ok).toBe(false);
    expect(session.document).toEqual(saved);
    expect(session.undoDepth).toBe(3);
    const removed = session.apply({ kind: "delete_row_audio_span", cueId: span.id });
    expect(removed.ok).toBe(true);
    expect(removed.diagnostics.map(item => item.code)).toContain("VISUAL_AUDIO_MATCH_CLEARED");
    const deleted = save();
    expect(deleted.rowAudioSpans).toBeUndefined();
    expect((deleted.activeDraft.blocks[1] as VisualOnlyBlockV2).visualOnlyTiming)
      .toEqual({ kind: "visual_only", durationOverrideMs: 3000 });
    const withoutMusic = structuredClone(deps);
    withoutMusic.musicBindings = [];
    const restored = compile(deleted, withoutMusic);
    expect(restored.manifest.events.some(event => event.kind === "music")).toBe(false);
    expect(restored.manifest.events.find(event => event.kind === "placeholder" && event.provenance.blockId === row.id)?.recordRange)
      .toEqual({ startFrame: 96, endFrame: 168 });
    expect(session.undoDepth).toBe(4);
    expect(session.undo().ok).toBe(true);
    const undone = save();
    expect(undone).toEqual({ ...saved, rowEditRevision: undone.rowEditRevision });
    expect(compile(undone, deps).manifest.events).toEqual(built.manifest.events);
  });

  it("creates one bounded cue from an eligible source on a visuals-only row and preserves its identity on undo/redo", () => {
    const { doc, deps } = threeRowMusicFixture();
    const source = doc.rowAudioSpans![0]!.source;
    delete doc.rowAudioSpans;
    const row = doc.activeDraft.blocks[1]!;
    const command = { kind: "create_row_audio_span", cueId: id(242), rowId: row.id, expectedRowVersion: row.version, source } as const;
    const session = createRowEditSessionV2(doc, undefined, [source]);
    const added = session.apply(command);
    expect(added.ok).toBe(true);
    const span = { id: command.cueId, startRowId: row.id, endRowId: row.id, source, settings: { gainDb: -12 } };
    expect(added.document.rowAudioSpans).toEqual([span]);
    expect(added.document.activeDraft).toEqual(doc.activeDraft);
    expect(session.undoDepth).toBe(1);
    expect(session.apply(command).ok).toBe(false);
    expect(session.undoDepth).toBe(1);
    expect(session.undo().document.rowAudioSpans).toBeUndefined();
    expect(session.redo().document.rowAudioSpans).toEqual([span]);
    const saved = JSON.parse(JSON.stringify(session.document)) as ScriptDocumentV2;
    expect(validateScriptDocumentV2(saved).valid).toBe(true);
    deps.musicBindings![0]!.spanId = span.id;
    const first = compile(saved, deps);
    expect(first.report.status).toBe("ready");
    const cue = first.manifest.events.find((event) => event.kind === "music")!;
    expect(cue).toMatchObject({
      recordRange: { startFrame: 96, endFrame: 192 }, sourceRange: { startFrame: 0, endFrame: 96 },
      music: { spanId: span.id, audioHash: source.contentHash },
    });
    expect(compile(saved, deps).manifest.events.find((event) => event.kind === "music")!.eventId).toBe(cue.eventId);
    expect(session.apply({ kind: "delete_row_audio_span", cueId: span.id }).document.rowAudioSpans).toBeUndefined();
    expect(session.undo().document.rowAudioSpans).toEqual([span]);
    expect(session.document.activeDraft).toEqual(doc.activeDraft);
  });

  it.each([false, true])("#972 creates adjacent cues with explicit next-row start pin: %s", (explicitPin) => {
    const { doc, deps } = threeRowMusicFixture();
    const [first, second] = doc.activeDraft.blocks;
    doc.activeDraft.blocks = [first!, second!];
    const { id: firstCueId, source } = doc.rowAudioSpans![0]!;
    delete doc.rowAudioSpans;
    const session = createRowEditSessionV2(doc, undefined, [source]);
    const command = { kind: "create_row_audio_span", cueId: firstCueId, rowId: first!.id,
      expectedRowVersion: first!.version, source } as const;
    expect(session.apply(command).ok).toBe(true);
    if (explicitPin) {
      const moved = session.apply({ kind: "move_music_cue_endpoint", cueId: firstCueId,
        endpoint: "timelineOut", expectedRevision: session.revision,
        point: { kind: "row_edge", blockId: second!.id, edge: "start" } });
      expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    }
    const previous = structuredClone(session.document.rowAudioSpans);
    const undoDepth = session.undoDepth;
    const added = session.apply({ ...command, cueId: id(242), rowId: second!.id, expectedRowVersion: second!.version });
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    expect(added.document.rowAudioSpans).toEqual([...previous!, {
      id: id(242), startRowId: second!.id, endRowId: second!.id, source, settings: { gainDb: -12 },
    }]);
    deps.musicBindings!.push({ ...deps.musicBindings![0]!, spanId: id(242) });
    const { manifest, report } = compile(added.document, deps);
    expect(report.status).toBe("ready");
    expect(manifest.events.filter((event) => event.kind === "music").map((event) => event.recordRange))
      .toEqual([{ startFrame: 0, endFrame: 96 }, { startFrame: 96, endFrame: 192 }]);
    expect(session.undoDepth).toBe(undoDepth + 1);
    expect(session.undo().document.rowAudioSpans).toEqual(previous);
    expect(session.undoDepth).toBe(undoDepth);
  });

  it("#1194 places a sound on a row that other sounds reference or cover", () => {
    const assertPlaced = (doc: ScriptDocumentV2) => {
      const row = doc.activeDraft.blocks[1]!;
      const source = doc.rowAudioSpans![0]!.source;
      const session = createRowEditSessionV2(doc, undefined, [source]);
      const result = session.apply({ kind: "create_row_audio_span", cueId: id(242),
        rowId: row.id, expectedRowVersion: row.version, source });
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      expect(session.document.rowAudioSpans).toEqual([...doc.rowAudioSpans!, expect.objectContaining({ id: id(242) })]);
      expect(session.undoDepth).toBe(1);
    };
    const { doc } = threeRowMusicFixture();
    const [first, second, third] = doc.activeDraft.blocks;
    const span = doc.rowAudioSpans![0]!;
    assertPlaced(doc); // Legacy A-C range covers B.
    span.endRowId = first!.id;
    span.timing = {
      sourceInFrame: 0,
      timelineIn: { kind: "row_edge", blockId: first!.id, edge: "start" },
      timelineOut: { kind: "row_edge", blockId: second!.id, edge: "end" },
    };
    assertPlaced(doc);
    span.timing.timelineIn = { kind: "row_edge", blockId: second!.id, edge: "start" };
    span.timing.timelineOut = { kind: "row_edge", blockId: third!.id, edge: "end" };
    assertPlaced(doc);
    const words = wordMusicFixture();
    words.span.endRowId = words.row.id;
    words.span.timing = words.timing;
    assertPlaced(words.doc);
  });

  it("creates a narration cue with the same bounded legacy intent, including a short source without looping", () => {
    const { doc, deps, row, span } = wordMusicFixture();
    const source = span.source;
    delete doc.rowAudioSpans;
    const command = { kind: "create_row_audio_span", cueId: id(244), rowId: row.id, expectedRowVersion: row.version, source } as const;
    const added = applyRowEditV2(doc, 0, command, undefined, undefined, [source]);
    expect(added.ok).toBe(true);
    expect(added.document.activeDraft).toEqual(doc.activeDraft);
    expect(added.document.rowAudioSpans).toEqual([{ id: command.cueId, startRowId: row.id, endRowId: row.id, source, settings: { gainDb: -12 } }]);
    deps.musicBindings![0] = { spanId: command.cueId, source, status: "ready", displayFilename: "short.wav", sampleRate: 48000, channels: 1, durationSamples: 48000 };
    const { manifest, report } = compile(added.document, deps);
    expect(manifest.events.find((event) => event.kind === "music")).toMatchObject({
      recordRange: { startFrame: 0, endFrame: 24 }, sourceRange: { startFrame: 0, endFrame: 24 },
    });
    expect(report.diagnostics.map((item) => item.code)).toContain("MUSIC_SOURCE_SHORTER");
  });

  it("refuses unavailable or changed sources, stale rows, occupied identities and invalid create payloads without changing history", () => {
    const { doc } = threeRowMusicFixture();
    const source = doc.rowAudioSpans![0]!.source;
    delete doc.rowAudioSpans;
    const row = doc.activeDraft.blocks[1]!;
    const command = { kind: "create_row_audio_span", cueId: id(245), rowId: row.id, expectedRowVersion: row.version, source } as const;
    expect(applyRowEditV2(doc, 0, command)).toMatchObject({ ok: false, document: doc, diagnostics: [{ code: "MUSIC_CUE_SOURCE_UNAVAILABLE" }] });
    const session = createRowEditSessionV2(doc, undefined, [source]);
    for (const invalid of [
      { ...command, source: { ...source, artifactVersion: source.artifactVersion + 1 } },
      { ...command, source: { ...source, contentHash: digest("changed") } },
      { ...command, rowId: id(246) },
      { ...command, expectedRowVersion: row.version + 1 },
      { ...command, cueId: row.id },
      { ...command, cueId: source.artifactId },
      { ...command, source: { ...source, contentHash: "invalid" } },
      { ...command, timing: { sourceInFrame: -1 } },
    ]) {
      expect(session.apply(invalid).ok).toBe(false);
      expect(session.document).toEqual(doc);
      expect(session.undoDepth).toBe(0);
    }
    expect(session.apply(command, 1).ok).toBe(false);
  });

  it("places a 12-frame fade on the cue between exact fifth and third words", () => {
    const { doc, deps, span, timing } = wordMusicFixture();
    span.timing = timing;
    span.settings.fadeOutMs = 500;
    const { manifest, report } = compile(doc, deps);
    expect(report.status).toBe("ready");
    expect(manifest.events.find((event) => event.kind === "music")).toMatchObject({
      recordRange: { startFrame: 48, endFrame: 126 },
      sourceRange: { startFrame: 12, endFrame: 90 },
      music: { fadeInFrames: 6, fadeOutFrames: 12, requestedEndFrame: 126, audioHash: span.source.contentHash },
    });
    span.timing = { sourceOutFrame: 192, timelineIn: timing.timelineIn, timelineOut: timing.timelineOut };
    expect(compile(doc, deps).manifest.events.find((event) => event.kind === "music")?.sourceRange)
      .toEqual({ startFrame: 114, endFrame: 192 });
  });

  it("covers exactly one 4-second visuals-only row with a 72-frame fade", () => {
    const { doc, deps } = threeRowMusicFixture();
    const blockId = doc.activeDraft.blocks[1]!.id;
    const span = doc.rowAudioSpans![0]!;
    span.timing = {
      sourceInFrame: 24,
      timelineIn: { kind: "row_edge", blockId, edge: "start" },
      timelineOut: { kind: "row_edge", blockId, edge: "end" },
    };
    span.settings.fadeOutMs = 3000;
    const { manifest, report } = compile(doc, deps);
    const cue = manifest.events.find((event) => event.kind === "music")!;
    expect(report.status).toBe("ready");
    expect(cue).toMatchObject({
      recordRange: { startFrame: 96, endFrame: 192 },
      sourceRange: { startFrame: 24, endFrame: 120 },
      music: { fadeInFrames: 6, fadeOutFrames: 72 },
    });
    expect(manifest.events.filter((event) => event.kind === "placeholder").map((event) => event.recordRange))
      .toEqual([{ startFrame: 0, endFrame: 96 }, cue.recordRange, { startFrame: 192, endFrame: 288 }]);
  });

  it("checks fades against the delivered length and refuses ambiguous legacy settings", () => {
    const { doc, deps } = threeRowMusicFixture(48000);
    const span = doc.rowAudioSpans![0]!;
    for (const [settings, message] of [
      [{ fadeOutMs: 1001 }, "longer than the cue"],
      [{ fadeOutMs: 500, fadeOutFrames: 6 }, "legacy fade-out"],
    ] as const) {
      span.settings = settings;
      const { manifest, report } = compile(doc, deps);
      expect(manifest.events.some((event) => event.kind === "music")).toBe(false);
      expect(report.status).toBe("blocked");
      const diagnostic = report.diagnostics.find((item) => item.code === "MUSIC_SPAN_INVALID");
      expect(diagnostic?.severity).toBe("blocking");
      expect(diagnostic?.message).toContain(message);
    }
    for (const [settings, fadeOutFrames] of [[{ fadeOutMs: 0 }, 0], [{ fadeOutFrames: 6 }, 6]] as const) {
      span.settings = settings;
      const { manifest, report } = compile(doc, deps);
      expect(manifest.events.find((event) => event.kind === "music")).toMatchObject({
        recordRange: { startFrame: 0, endFrame: 24 },
        music: { fadeInFrames: 6, fadeOutFrames },
      });
      expect(report.diagnostics.map((item) => item.code)).toContain("MUSIC_SOURCE_SHORTER");
    }
  });

  it.each(["music", "effects"] as const)("preserves the deleted %s word pin and blocks it even when the same word survives", (role) => {
    const { doc, deps, row, span, timing } = wordMusicFixture();
    span.timing = timing;
    if (role === "effects") {
      span.role = role;
      span.endRowId = row.id;
      span.timing = { sourceInFrame: 12, sourceOutFrame: 18, timelineIn: timing.timelineIn };
      deps.tracks.push({ id: "effects-a7", kind: "audio", index: 7, name: "A7 Effects" });
      deps.roles.effectsTrackId = "effects-a7";
    }
    const fifth = row.tokens[4]!;
    const repeated = row.tokens[5]!;
    const edit = applyRowEditV2(doc, 0, {
      kind: "edit_narration_text", rowId: row.id, startOffset: fifth.startOffset,
      endOffset: repeated.startOffset, insertedText: "", editId: id(240),
    });
    expect(edit.ok).toBe(true);
    const saved = JSON.parse(JSON.stringify(edit.document)) as ScriptDocumentV2;
    expect(saved.rowAudioSpans![0]).toEqual(span);
    const validation = validateScriptDocumentV2(saved);
    expect(validation.valid).toBe(true);
    expect(validation.diagnostics).toContainEqual(expect.objectContaining({
      code: "MUSIC_CUE_ANCHOR_REVIEW", severity: "warning", jsonPath: "/rowAudioSpans/0/timing/timelineIn",
    }));
    const [current, second] = saved.activeDraft.blocks as NarrationBlockV2[];
    expect(current!.tokens[4]).toMatchObject({ id: repeated.id, value: fifth.value });
    const map = deps.narrationTimingMaps[0]!;
    map.blockRevision = current!.version;
    map.textHash = digest(current!.text);
    const marks = current!.tokens.map((token) => ({
      ...map.tokens.find((mark) => mark.tokenId === token.id)!,
      startOffset: token.startOffset, endOffset: token.endOffset,
    }));
    map.tokens = [marks[0]!, ...marks.slice(1)];
    deps.document.textHash = digest(`${current!.text}\n${second!.text}`);
    const { manifest, report } = compile(saved, deps);
    const diagnostic = report.diagnostics.find((item) => item.code === "MUSIC_SPAN_INVALID");
    expect(diagnostic?.severity).toBe("blocking");
    expect(diagnostic?.message).toContain("no longer current");
    expect(manifest.events.some((event) => event.kind === "music" || event.kind === "row_audio")).toBe(false);
    expect(report.status).toBe("blocked");
  });

  it("edits pins and fades in one undo entry while preserving the source and legacy row IDs", () => {
    const { doc, span, timing } = wordMusicFixture();
    span.settings.fadeOutFrames = 6;
    const session = createRowEditSessionV2(doc);
    const result = session.applyMusicCueEdit({ cueId: span.id, timing, fadeOutMs: 500 });
    expect(result).toMatchObject({ ok: true, undoLabel: "Edit music cue" });
    expect(result.document.rowAudioSpans![0]).toEqual({ ...span, timing, settings: { gainDb: -12, fadeOutMs: 500 } });
    expect(session.undoDepth).toBe(1);
    expect(session.applyMusicCueEdit({ cueId: span.id, fadeOutMs: 0 }, 0).ok).toBe(false);
    expect(session.undoDepth).toBe(1);
    expect(session.undo().document.rowAudioSpans).toEqual(doc.rowAudioSpans);
    expect(session.redo().document.rowAudioSpans).toEqual(result.document.rowAudioSpans);

    const cleared = session.applyMusicCueEdit({ cueId: span.id, fadeOutMs: null });
    expect(cleared.document.rowAudioSpans![0]!.settings).toEqual({ gainDb: -12 });
    for (const invalid of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      const refusal = editMusicCueV2(doc, 0, { cueId: span.id, fadeOutMs: invalid });
      expect(refusal.ok).toBe(false);
      expect(refusal.document).toBe(doc);
    }
    const invalidPin = editMusicCueV2(doc, 0, { cueId: span.id, timing: {
      ...timing, timelineIn: { kind: "row_edge", blockId: id(241), edge: "start" },
    } });
    expect(invalidPin.ok).toBe(false);
    expect(invalidPin.diagnostics).toMatchObject([{ code: "MUSIC_CUE_ANCHOR_INVALID", jsonPath: "/rowAudioSpans/0/timing/timelineIn" }]);
    expect(invalidPin.document).toBe(doc);
  });

  it("#766 adjusts source trim and fade separately while retaining the exact word pins", () => {
    const { doc, deps, span, timing } = wordMusicFixture();
    span.timing = timing;
    span.settings.fadeOutFrames = 6;
    const trim = editMusicCueSettingsV2(doc, 0, { kind: "set_music_cue_source_trim", cueId: span.id,
      expectedRevision: 0, sourceInFrame: 24 }, deps);
    expect(trim).toMatchObject({ ok: true, undoLabel: "Change source trim" });
    expect(trim.document).toEqual({ ...doc, rowEditRevision: 1, rowAudioSpans: [{ ...span, timing: { ...timing, sourceInFrame: 24 } }] });
    for (const [fadeOutMs, fadeOutFrames] of [[500, 12], [3000, 71]] as const) {
      const fade = editMusicCueSettingsV2(trim.document, 1, { kind: "set_music_cue_fade_out", cueId: span.id,
        expectedRevision: 1, fadeOutMs }, deps);
      expect(fade).toMatchObject({ ok: true, undoLabel: "Change fade" });
      expect(fade.document.rowAudioSpans![0]).toEqual({ ...span, timing: { ...timing, sourceInFrame: 24 }, settings: { gainDb: -12, fadeOutMs } });
      const saved = JSON.parse(JSON.stringify(fade.document)) as ScriptDocumentV2;
      expect(projectMusicCueSettingsV2(saved, span.id, deps)).toMatchObject({
        sourceInFrame: 24, trimDerived: false, fadeOutMs,
      });
      const { manifest, report } = compile(saved, deps);
      expect(report.status).toBe("ready");
      expect(manifest.events.find((event) => event.music?.spanId === span.id)).toMatchObject({
        sourceRange: { startFrame: 24, endFrame: 102 }, recordRange: { startFrame: 48, endFrame: 126 },
        music: { fadeOutFrames },
      });
    }
    expect(doc.rowAudioSpans![0]).toEqual(span);
  });

  it("#766 refuses invalid, stale, unverified or derived settings without changing the document", () => {
    const { doc, deps, span, timing } = wordMusicFixture();
    span.timing = timing;
    const original = structuredClone(doc);
    const trim = { kind: "set_music_cue_source_trim", cueId: span.id, expectedRevision: 0, sourceInFrame: 24 } as const;
    const fade = { kind: "set_music_cue_fade_out", cueId: span.id, expectedRevision: 0, fadeOutMs: 500 } as const;
    for (const command of [{ ...trim, sourceInFrame: -1 }, { ...trim, sourceInFrame: 1.5 },
      { ...trim, sourceInFrame: 384 }, { ...trim, sourceInFrame: 12 }, { ...trim, expectedRevision: 1 },
      { ...fade, fadeOutMs: 3251 }, { ...fade, fadeOutMs: -1 }, { ...fade, fadeOutMs: 0.5 },
      { ...fade, timing }, { ...fade, cueId: id(241) }]) {
      const result = editMusicCueSettingsV2(doc, 0, command, deps);
      expect(result.ok, JSON.stringify(command)).toBe(false);
      expect(result.document).toBe(doc);
    }
    const overlong = editMusicCueSettingsV2(doc, 0, { ...fade, fadeOutMs: 3251 }, deps);
    expect(overlong.diagnostics[0]?.message).toContain("longer than the cue");
    const outside = editMusicCueSettingsV2(doc, 0, { ...trim, sourceInFrame: 384 }, deps);
    expect(outside.diagnostics[0]?.message).toContain("outside the source");
    expect(editMusicCueSettingsV2(doc, 0, fade, undefined).ok).toBe(false);
    const stale = structuredClone(deps);
    stale.narrationTimingMaps[0]!.blockRevision++;
    expect(editMusicCueSettingsV2(doc, 0, fade, stale).ok).toBe(false);
    const wrongSource = structuredClone(deps);
    wrongSource.musicBindings![0]!.source.contentHash = digest("different source");
    expect(editMusicCueSettingsV2(doc, 0, fade, wrongSource).ok).toBe(false);
    expect(editMusicCueSettingsV2(doc, 0, null as unknown as typeof fade, deps).ok).toBe(false);
    expect(doc).toEqual(original);
    span.timing = { sourceOutFrame: 192, timelineIn: timing.timelineIn, timelineOut: timing.timelineOut };
    expect(editMusicCueSettingsV2(doc, 0, trim, deps)).toMatchObject({ ok: false,
      diagnostics: [{ code: "MUSIC_CUE_DERIVED_ENDPOINT" }] });
    expect(editMusicCueSettingsV2(doc, 0, fade, deps).document.rowAudioSpans![0]!.timing).toEqual(span.timing);
  });

  it("#766 keeps a fixed source end and timeline end, and refuses trim that invalidates the saved fade", () => {
    const { doc, deps, span, timing } = wordMusicFixture();
    span.timing = { sourceInFrame: 12, sourceOutFrame: 90, timelineOut: timing.timelineOut };
    span.settings.fadeOutMs = 3000;
    const command = { kind: "set_music_cue_source_trim", cueId: span.id, expectedRevision: 0, sourceInFrame: 18 } as const;
    const valid = editMusicCueSettingsV2(doc, 0, command, deps);
    expect(valid.ok).toBe(true);
    expect(valid.document.rowAudioSpans![0]!.timing).toEqual({ ...span.timing, sourceInFrame: 18 });
    expect(compile(valid.document, deps).manifest.events.find((event) => event.music?.spanId === span.id)).toMatchObject({
      sourceRange: { startFrame: 18, endFrame: 90 }, recordRange: { startFrame: 54, endFrame: 126 },
      music: { fadeOutFrames: 65 },
    });
    const invalid = editMusicCueSettingsV2(doc, 0, { ...command, sourceInFrame: 24 }, deps);
    expect(invalid.ok).toBe(false);
    expect(invalid.diagnostics).toHaveLength(1);
    expect(invalid.diagnostics[0]?.message).toContain("longer than the cue");
    expect(invalid.document).toBe(doc);
  });

  it("#766 preserves legacy row pins and validates fades against the delivered short cue", () => {
    const { doc, deps } = threeRowMusicFixture();
    const span = doc.rowAudioSpans![0]!;
    const trim = editMusicCueSettingsV2(doc, 0, { kind: "set_music_cue_source_trim", cueId: span.id,
      expectedRevision: 0, sourceInFrame: 24 }, deps);
    expect(trim.ok).toBe(true);
    expect(trim.document.rowAudioSpans![0]!.timing).toEqual({ sourceInFrame: 24,
      timelineIn: { kind: "row_edge", blockId: span.startRowId, edge: "start" },
      timelineOut: { kind: "row_edge", blockId: span.endRowId, edge: "end" } });
    expect(compile(trim.document, deps).manifest.events.find((event) => event.music?.spanId === span.id)).toMatchObject({
      sourceRange: { startFrame: 24, endFrame: 312 }, recordRange: { startFrame: 0, endFrame: 288 },
    });
    const short = threeRowMusicFixture(48000);
    const fade = { kind: "set_music_cue_fade_out", cueId: short.doc.rowAudioSpans![0]!.id,
      expectedRevision: 0, fadeOutMs: 500 } as const;
    const accepted = editMusicCueSettingsV2(short.doc, 0, fade, short.deps);
    expect(accepted.ok).toBe(true);
    expect(accepted.document.rowAudioSpans![0]!.timing).toBeUndefined();
    const invalid = editMusicCueSettingsV2(short.doc, 0, { ...fade, fadeOutMs: 1001 }, short.deps);
    expect(invalid.ok).toBe(false);
    expect(invalid.diagnostics).toHaveLength(1);
    expect(invalid.diagnostics[0]?.message).toContain("longer than the cue");
  });

  it("#765 moves exactly one saved word pin and keeps the other pin, source and settings", () => {
    const { doc, deps, span, row, timing } = wordMusicFixture();
    span.timing = timing;
    span.settings.fadeOutMs = 500;
    const session = createRowEditSessionV2(doc);
    const fourth = row.tokens[3]!;
    const point = { kind: "word", anchor: { blockId: row.id, tokenId: fourth.id,
      quotedWord: fourth.value, affinity: "before", anchorVersion: row.version } } as const;
    const command = { kind: "move_music_cue_endpoint", cueId: span.id, endpoint: "timelineIn", point, expectedRevision: 0 } as const;
    const moved = session.apply(command);
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    const saved = JSON.parse(JSON.stringify(moved.document)) as ScriptDocumentV2;
    expect(saved.rowAudioSpans![0]).toEqual({ ...span, timing: { ...timing, timelineIn: point } });
    expect(saved.activeDraft).toEqual(doc.activeDraft);
    expect(compile(saved, deps).manifest.events.find((event) => event.kind === "music")).toMatchObject({
      recordRange: { startFrame: 36, endFrame: 126 }, sourceRange: { startFrame: 12, endFrame: 102 },
    });
    expect(session.undoDepth).toBe(1);
    expect(session.apply(command).diagnostics[0]?.code).toBe("ROW_REVISION_STALE");
    expect(session.apply({ ...command, expectedRevision: 1 }).diagnostics[0]?.code).toBe("MUSIC_CUE_NO_CHANGE");
    expect(session.undoDepth).toBe(1);
    expect(session.undo().document.rowAudioSpans).toEqual(doc.rowAudioSpans);
    expect(session.redo().document.rowAudioSpans).toEqual(saved.rowAudioSpans);
    const second = doc.activeDraft.blocks[1] as NarrationBlockV2;
    const last = second.tokens[3]!;
    const out = { kind: "word", anchor: { blockId: second.id, tokenId: last.id, quotedWord: last.value,
      affinity: "after", anchorVersion: second.version } } as const;
    const endMoved = session.apply({ ...command, endpoint: "timelineOut", point: out, expectedRevision: session.revision });
    expect(endMoved.ok).toBe(true);
    expect(compile(endMoved.document, deps).manifest.events.find((event) => event.kind === "music")).toMatchObject({
      recordRange: { startFrame: 36, endFrame: 138 }, sourceRange: { startFrame: 12, endFrame: 114 },
    });
  });

  it("#765 puts both brackets on a single visuals-only row without changing its hold", () => {
    const { doc, deps } = threeRowMusicFixture();
    const span = doc.rowAudioSpans![0]!;
    const row = doc.activeDraft.blocks[1]!;
    const session = createRowEditSessionV2(doc);
    const command = { kind: "move_music_cue_endpoint", cueId: span.id, endpoint: "timelineIn", expectedRevision: 0,
      point: { kind: "row_edge", blockId: row.id, edge: "start" } } as const;
    expect(session.apply(command).ok).toBe(true);
    const moved = session.apply({ ...command, endpoint: "timelineOut", expectedRevision: 1,
      point: { ...command.point, edge: "end" } });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    expect(moved.document.activeDraft).toEqual(doc.activeDraft);
    expect(moved.document.rowAudioSpans![0]).toEqual({ ...span, timing: { sourceInFrame: 0,
      timelineIn: command.point, timelineOut: { ...command.point, edge: "end" } } });
    expect(compile(moved.document, deps).manifest.events.find((event) => event.kind === "music")).toMatchObject({
      recordRange: { startFrame: 96, endFrame: 192 }, sourceRange: { startFrame: 0, endFrame: 96 },
    });
    const rejected = session.apply({ ...command, endpoint: "timelineOut", expectedRevision: 2,
      point: { ...command.point, edge: "start" } });
    expect(rejected.diagnostics[0]?.code).toBe("MUSIC_CUE_SPAN_REVERSED");
    expect(rejected.document).toEqual(moved.document);
    expect(session.undoDepth).toBe(2);
    const adjacent = session.apply({ ...command, endpoint: "timelineIn", expectedRevision: 2,
      point: { kind: "row_edge", blockId: doc.activeDraft.blocks[2]!.id, edge: "start" } });
    expect(adjacent.diagnostics[0]?.code).toBe("MUSIC_CUE_SPAN_REVERSED");
  });

  it("#765 refuses stale words, reversed words and unpinned endpoints without history", () => {
    const { doc, row, span, timing } = wordMusicFixture();
    span.timing = timing;
    const session = createRowEditSessionV2(doc);
    const command = { kind: "move_music_cue_endpoint", cueId: span.id, endpoint: "timelineOut", expectedRevision: 0,
      point: timing.timelineIn } as const;
    expect(session.apply(command).diagnostics[0]?.code).toBe("MUSIC_CUE_SPAN_REVERSED");
    const stale = { ...timing.timelineIn, anchor: { ...timing.timelineIn.anchor, tokenId: id(99999) } };
    expect(session.apply({ ...command, point: stale }).diagnostics[0]?.code).toBe("MUSIC_CUE_ANCHOR_INVALID");
    expect(session.undoDepth).toBe(0);
    expect(session.document).toEqual(doc);
    span.timing = { sourceInFrame: 12, sourceOutFrame: 192, timelineIn: timing.timelineIn };
    const derived = applyRowEditV2(doc, 0, { ...command, point: timing.timelineOut });
    expect(derived.diagnostics[0]?.code).toBe("MUSIC_CUE_DERIVED_ENDPOINT");
    expect(derived.document).toBe(doc);
    // A frozen source out pin is retained when moving the other explicit edge.
    span.timing = { sourceOutFrame: 192, timelineIn: timing.timelineIn, timelineOut: timing.timelineOut };
    const changed = applyRowEditV2(doc, 0, { ...command, point: { kind: "row_edge", blockId: row.id, edge: "end" } });
    expect(changed.ok).toBe(true);
    expect(changed.document.rowAudioSpans![0]!.timing).toEqual({ ...span.timing, timelineOut: { kind: "row_edge", blockId: row.id, edge: "end" } });
  });

  it("plans A-B-C at 24fps, signs one hash-bound music source/event, and keeps needs independent", () => {
    const { doc, deps } = threeRowMusicFixture();
    const frozen = JSON.stringify([doc, deps]);
    const needs = resolveMediaRequirementsV2(doc, { timing: [], defaults: deps.authoringDefaults, sourceDescriptors: [], frameRate: deps.timeline.frameRate });
    expect(needs).toMatchObject({ ok: true, requirements: [], durationFrames: 288 });
    const compiled = compile(doc, deps);
    const event = compiled.manifest.events.find((item) => item.kind === "music")!;
    expect(event).toMatchObject({ trackRole: "music", trackId: "music-a5", recordRange: { startFrame: 0, endFrame: 288 },
      sourceRange: { startFrame: 0, endFrame: 288 }, music: { gainDb: -12, fadeInFrames: 6, fadeOutFrames: 6, requestedEndFrame: 288 } });
    expect(event.provenance.deliveredSourceHash).toBe(doc.rowAudioSpans![0]!.source.contentHash);
    expect(compiled.manifest.sources.filter((source) => "musicAudio" in source)).toEqual([{ id: event.provenance.sourceId, musicAudio: deps.musicBindings![0] }]);
    expect(compiled.report.eventResults.find((item) => item.eventId === event.eventId)).toMatchObject({ disposition: "placed", kind: "music" });
    expect(compiled.report.status).toBe("ready");
    expect(compiled.manifest.events.some((item) => item.kind === "script_marker")).toBe(false);
    expect(JSON.stringify([doc, deps])).toBe(frozen);
  });

  it("omits a named missing file without blocking other rows, or requiring an A5 track", () => {
    const { doc, deps } = threeRowMusicFixture();
    deps.musicBindings = [{ spanId: doc.rowAudioSpans![0]!.id, source: doc.rowAudioSpans![0]!.source, displayFilename: "missing-bed.wav", status: "missing" }];
    deps.tracks.pop(); delete deps.roles.musicTrackId;
    const result = compile(doc, deps);
    expect(result.manifest.events.some((item) => item.kind === "music")).toBe(false);
    expect(result.manifest.sources.some((item) => "musicAudio" in item)).toBe(false);
    expect(result.report.diagnostics.some((item) => item.code === "MUSIC_FILE_MISSING" && item.severity === "warning" && item.message.includes("missing-bed.wav"))).toBe(true);
    expect(result.report.status).toBe("ready");
  });

  it("keeps all music diagnostics when warning markers share a frame", () => {
    const { doc, deps } = threeRowMusicFixture();
    const span = doc.rowAudioSpans![0]!;
    doc.rowAudioSpans!.push({ ...span, id: id(9900), source: { ...span.source, artifactId: id(9901) } });
    deps.musicBindings = [];
    const result = compile(doc, deps);
    expect(result.report.status).toBe("ready");
    expect(result.report.diagnostics.filter((item) => item.code === "MUSIC_FILE_MISSING")).toHaveLength(2);
    expect(result.manifest.events.filter((item) => item.kind === "script_marker").map((item) => item.recordRange.startFrame)).toEqual([0]);
  });

  it("preserves the authored note when a short cue ends on the same frame", () => {
    const { doc, deps } = threeRowMusicFixture(48000 * 4);
    const [first, second] = doc.activeDraft.blocks;
    doc.activeDraft.supportingItems.push({
      id: id(9902), version: 1, orderKey: "a0", role: "editor_note", content: "Check this cut.",
      placement: { kind: "point", anchor: { kind: "between_blocks", beforeBlockId: first!.id, afterBlockId: second!.id } },
    });
    const result = compile(doc, deps);
    expect(result.report.status).toBe("ready");
    expect(result.report.diagnostics.map((item) => item.code)).toContain("MUSIC_SOURCE_SHORTER");
    const markers = result.manifest.events.filter((item) => item.kind === "script_marker");
    expect(markers.map((marker) => [marker.recordRange.startFrame, marker.marker?.text])).toEqual([[96, "Check this cut."]]);
  });

  it("clips short files, warns with requested/delivered frames, never loops, and omits subframe audio", () => {
    const { doc, deps } = threeRowMusicFixture(48000 * 7);
    const result = compile(doc, deps);
    const event = result.manifest.events.find((item) => item.kind === "music")!;
    expect(event.recordRange).toEqual({ startFrame: 0, endFrame: 168 });
    expect(event.sourceRange).toEqual({ startFrame: 0, endFrame: 168 });
    expect(result.report.diagnostics.map((item) => item.code)).toContain("MUSIC_SOURCE_SHORTER");
    const warningMarker = result.manifest.events.find((item) => item.kind === "script_marker");
    expect(warningMarker?.recordRange).toEqual({ startFrame: 168, endFrame: 169 });
    expect(warningMarker?.marker?.text).toContain("120 frames are uncovered");
    deps.musicBindings![0] = { ...deps.musicBindings![0]!, durationSamples: 1 } as never;
    const tooShort = compile(doc, deps);
    expect(tooShort.manifest.events.some((item) => item.kind === "music")).toBe(false);
    expect(tooShort.report.diagnostics.map((item) => item.code)).toContain("MUSIC_SOURCE_SHORTER");
  });

  it.each([1999, 383999, 384000, 384001])("reports the uncovered offset music span for %i samples (#867)", (samples) => {
    const { doc, deps } = threeRowMusicFixture(samples);
    const span = doc.rowAudioSpans![0]!;
    span.startRowId = doc.activeDraft.blocks[1]!.id;
    const { manifest, report } = compile(doc, deps);
    expect(report.status).toBe("ready");
    const cue = manifest.events.find((event) => event.kind === "music");
    const warnings = report.diagnostics.filter((item) => item.code === "MUSIC_SOURCE_SHORTER");
    const markers = manifest.events.filter((event) => event.kind === "script_marker");
    if (samples === 1999) {
      expect(cue).toBeUndefined();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]!.message).toContain("timeline frame 96");
      expect(warnings[0]!.message).toContain("192 frames are uncovered");
      expect(markers).toHaveLength(1);
      expect(markers[0]).toMatchObject({
        recordRange: { startFrame: 96, endFrame: 97 },
        marker: { text: warnings[0]!.message },
      });
    } else {
      const frames = samples === 383999 ? 191 : 192;
      expect(cue).toMatchObject({
        recordRange: { startFrame: 96, endFrame: 96 + frames },
        sourceRange: { startFrame: 0, endFrame: frames },
        music: { requestedEndFrame: 288 },
      });
      if (frames === 191) {
        expect(warnings).toHaveLength(1);
        expect(warnings[0]!.message).toContain("timeline frame 287; 1 frames are uncovered");
        expect(markers).toHaveLength(1);
        expect(markers[0]).toMatchObject({
          recordRange: { startFrame: 287, endFrame: 288 },
          marker: { text: warnings[0]!.message },
        });
      } else {
        expect(warnings).toHaveLength(0);
        expect(markers).toHaveLength(0);
      }
    }
  });

  it("omits reversed, cross-section, and unsupported-settings spans rather than guessing", () => {
    const { doc, deps } = threeRowMusicFixture();
    doc.rowAudioSpans![0]!.startRowId = id(182);
    doc.rowAudioSpans![0]!.endRowId = id(30);
    expect(compile(doc, deps).report.diagnostics.map((item) => item.code)).toContain("MUSIC_SPAN_INVALID");
    doc.rowAudioSpans![0]!.startRowId = id(30);
    doc.rowAudioSpans![0]!.endRowId = id(182);
    doc.activeDraft.blocks.splice(2, 0, { type: "section", id: id(187), orderKey: "a1z", title: "Next", version: 1 });
    expect(compile(doc, deps).report.diagnostics.map((item) => item.code)).toContain("MUSIC_SPAN_INVALID");
    doc.activeDraft.blocks.splice(2, 1);
    doc.rowAudioSpans![0]!.settings = { gainDb: -12, trimStartFrames: 18 };
    expect(compile(doc, deps).report.diagnostics.map((item) => item.code)).toContain("MUSIC_SETTINGS_UNSUPPORTED");
  });

  it("refuses binding substitution/duplicates and unrelated occupation of A5", () => {
    const { doc, deps } = threeRowMusicFixture();
    deps.musicBindings![0]!.source.contentHash = digest("substitution");
    const tampered = compileTimelineV2(doc, deps);
    expect(tampered.ok).toBe(false);
    if (!tampered.ok) expect(tampered.diagnostics.map((item) => item.code)).toContain("MUSIC_BINDING_MISMATCH");
    deps.musicBindings![0]!.source.contentHash = doc.rowAudioSpans![0]!.source.contentHash;
    deps.musicBindings!.push(structuredClone(deps.musicBindings![0]!));
    const duplicate = compileTimelineV2(doc, deps);
    expect(duplicate.ok).toBe(false);
    deps.musicBindings!.pop();
    deps.tracks.find((item) => item.id === "music-a5")!.id = "unrelated";
    expect(compileTimelineV2(doc, deps).ok).toBe(false);
  });

  it("plans a music span to the end of a multi-visual row", () => {
    const { doc, deps } = threeRowMusicFixture();
    const middle = doc.activeDraft.blocks[1] as VisualOnlyBlockV2;
    middle.additionalVisuals = [{
      payload: { ...middle.payload, payloadId: id(189) },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    }];
    const result = compile(doc, deps);
    const event = result.manifest.events.find((item) => item.kind === "music")!;
    expect(event.recordRange).toEqual({ startFrame: 0, endFrame: 384 });
    expect(event.sourceRange).toEqual({ startFrame: 0, endFrame: 384 });
  });

  it("does not guess a matched still duration from its fixed hold", () => {
    const { doc, deps } = threeRowMusicFixture();
    const row = doc.activeDraft.blocks[1] as VisualOnlyBlockV2;
    row.visualOnlyTiming.matchAudioDuration = { cueId: doc.rowAudioSpans![0]!.id };
    const result = compile(doc, deps);
    expect(result.report.status).toBe("blocked");
    expect(JSON.stringify(result.report.diagnostics)).toContain("independently resolved source duration");
  });

  it("uses fixed source endpoints for a matched still before planning its cue", () => {
    const { doc, deps } = threeRowMusicFixture();
    const row = doc.activeDraft.blocks[1] as VisualOnlyBlockV2;
    const span = doc.rowAudioSpans![0]!;
    span.timing = {
      sourceInFrame: 48,
      sourceOutFrame: 192,
      timelineIn: { kind: "frame", frame: 0 },
    };
    row.visualOnlyTiming.matchAudioDuration = { cueId: span.id };
    const result = compile(doc, deps);
    const still = result.manifest.events.find((event) => event.kind === "placeholder" && event.provenance.blockId === row.id)!;
    const music = result.manifest.events.find((event) => event.kind === "music")!;
    expect(still.recordRange).toEqual({ startFrame: 96, endFrame: 240 });
    expect(music.recordRange).toEqual(still.recordRange);
    expect(music.provenance.blockId).toBe(row.id);
    expect(music.sourceRange).toEqual({ startFrame: 48, endFrame: 192 });
  });

  it.each([
    { label: "23.976", rate: { numerator: 24000, denominator: 1001 } },
    { label: "24", rate: { numerator: 24, denominator: 1 } },
    { label: "25", rate: { numerator: 25, denominator: 1 } },
    { label: "30", rate: { numerator: 30, denominator: 1 } },
  ])("shares one exact still and trimmed music range at $label fps", ({ rate }) => {
    const { doc, deps } = threeRowMusicFixture();
    deps.timeline.frameRate = rate;
    const row = doc.activeDraft.blocks[1] as VisualOnlyBlockV2;
    const span = doc.rowAudioSpans![0]!;
    span.timing = {
      sourceInFrame: 24,
      sourceOutFrame: 120,
      timelineIn: { kind: "frame", frame: 12 },
    };
    row.visualOnlyTiming.matchAudioDuration = { cueId: span.id };
    const { manifest } = compile(doc, deps);
    const first = manifest.events.find((event) => event.provenance.blockId === doc.activeDraft.blocks[0]!.id)!;
    const still = manifest.events.find((event) => event.kind === "placeholder" && event.provenance.blockId === row.id)!;
    const music = manifest.events.find((event) => event.kind === "music")!;
    expect(still.recordRange).toEqual({ startFrame: first.recordRange.endFrame, endFrame: first.recordRange.endFrame + 96 });
    expect(music.recordRange).toEqual(still.recordRange);
    expect(music.sourceRange).toEqual({ startFrame: 24, endFrame: 120 });
    expect(manifest.timeline.frameRate).toEqual(rate);
  });

  it("refuses a matched still whose trimmed source passes the exact available frames at 23.976", () => {
    // 5 s of 48 kHz audio is 119 whole 23.976 fps frames (2002 samples each).
    const { doc, deps } = threeRowMusicFixture(48000 * 5);
    deps.timeline.frameRate = { numerator: 24000, denominator: 1001 };
    const row = doc.activeDraft.blocks[1] as VisualOnlyBlockV2;
    const span = doc.rowAudioSpans![0]!;
    row.visualOnlyTiming.matchAudioDuration = { cueId: span.id };
    span.timing = { sourceInFrame: 24, sourceOutFrame: 119, timelineIn: { kind: "frame", frame: 0 } };
    const exact = compile(doc, deps).manifest.events.find((event) => event.kind === "music")!;
    expect(exact.sourceRange).toEqual({ startFrame: 24, endFrame: 119 });
    span.timing = { sourceInFrame: 24, sourceOutFrame: 120, timelineIn: { kind: "frame", frame: 0 } };
    const result = compile(doc, deps);
    expect(result.report.status).toBe("blocked");
    expect(result.report.diagnostics.map((item) => item.code)).toContain("MUSIC_SPAN_INVALID");
  });

  it("attaches the cue to the specific visual, then restores its saved placement when cleared", () => {
    const { doc, deps } = threeRowMusicFixture();
    const row = doc.activeDraft.blocks[1] as VisualOnlyBlockV2;
    const span = doc.rowAudioSpans![0]!;
    const visual = {
      payload: { ...row.payload, payloadId: id(189) },
      visualOnlyTiming: { kind: "visual_only" as const, durationOverrideMs: 4000, matchAudioDuration: { cueId: span.id } },
    };
    row.additionalVisuals = [visual];
    span.timing = { sourceInFrame: 24, sourceOutFrame: 72, timelineOut: { kind: "frame", frame: 48 } };
    for (const [hold, expectedStart] of [[4000, 192], [2000, 144]] as const) {
      row.visualOnlyTiming.durationOverrideMs = hold;
      const { manifest } = compile(doc, deps);
      const still = manifest.events.find((event) => event.provenance.payloadId === visual.payload.payloadId)!;
      expect(still.recordRange).toEqual({ startFrame: expectedStart, endFrame: expectedStart + 48 });
      expect(manifest.events.find((event) => event.kind === "music")).toMatchObject({
        recordRange: still.recordRange,
        sourceRange: { startFrame: 24, endFrame: 72 },
      });
    }
    Reflect.deleteProperty(visual.visualOnlyTiming, "matchAudioDuration");
    const { manifest } = compile(doc, deps);
    expect(manifest.events.find((event) => event.kind === "music")?.recordRange).toEqual({ startFrame: 0, endFrame: 48 });
    expect(manifest.events.find((event) => event.provenance.payloadId === visual.payload.payloadId)?.recordRange)
      .toEqual({ startFrame: 144, endFrame: 240 });
  });

  it("moves an overlapping cue off a matched cue's track and allows different cues on adjacent visuals", () => {
    const { doc, deps } = threeRowMusicFixture();
    const firstRow = doc.activeDraft.blocks[0] as VisualOnlyBlockV2;
    const secondRow = doc.activeDraft.blocks[1] as VisualOnlyBlockV2;
    const firstCue = doc.rowAudioSpans![0]!;
    firstCue.timing = { sourceInFrame: 24, sourceOutFrame: 72, timelineIn: { kind: "frame", frame: 80 } };
    const secondCue = { ...firstCue, id: id(190) };
    doc.rowAudioSpans!.push(secondCue);
    deps.musicBindings!.push({ ...deps.musicBindings![0]!, spanId: secondCue.id });

    secondRow.visualOnlyTiming.matchAudioDuration = { cueId: secondCue.id };
    const overlapping = compile(doc, deps);
    expect(overlapping.report.status).toBe("ready");
    expect(new Set(overlapping.manifest.events.filter((event) => event.kind === "music").map((event) => event.trackId)))
      .toEqual(new Set(["music-a5", "sound-a6"]));

    firstRow.visualOnlyTiming.matchAudioDuration = { cueId: firstCue.id };
    const { manifest, report } = compile(doc, deps);
    expect(report.status).toBe("ready");
    expect(manifest.events.filter((event) => event.kind === "music").map((event) => event.recordRange))
      .toEqual([{ startFrame: 0, endFrame: 48 }, { startFrame: 48, endFrame: 96 }]);
  });

  it("blocks a matched still when its cue cannot provide verified audio", () => {
    const { doc, deps } = threeRowMusicFixture();
    const row = doc.activeDraft.blocks[1] as VisualOnlyBlockV2;
    const span = doc.rowAudioSpans![0]!;
    span.timing = {
      sourceInFrame: 48,
      sourceOutFrame: 192,
      timelineIn: { kind: "row_edge", blockId: row.id, edge: "start" },
    };
    row.visualOnlyTiming.matchAudioDuration = { cueId: span.id };
    deps.musicBindings = [];
    const missingBinding = compile(doc, deps);
    expect(missingBinding.report.status).toBe("blocked");
    expect(JSON.stringify(missingBinding.report.diagnostics)).toContain("verified audio binding");
    deps.musicBindings = [{ spanId: span.id, source: structuredClone(span.source), displayFilename: "synthetic.wav", status: "ready", sampleRate: 48000, channels: 1, durationSamples: 48000 * 16 }];
    span.settings = { gainDb: -12, trimStartFrames: 1 };
    const unsupportedSettings = compile(doc, deps);
    expect(unsupportedSettings.report.status).toBe("blocked");
    expect(JSON.stringify(unsupportedSettings.report.diagnostics)).toContain("unsupported settings");
  });

  it("rejects a matched cue with reversed fixed source endpoints", () => {
    const { doc, deps } = threeRowMusicFixture();
    const row = doc.activeDraft.blocks[1] as VisualOnlyBlockV2;
    const span = doc.rowAudioSpans![0]!;
    span.timing = {
      sourceInFrame: 192,
      sourceOutFrame: 48,
      timelineIn: { kind: "row_edge", blockId: row.id, edge: "start" },
    };
    row.visualOnlyTiming.matchAudioDuration = { cueId: span.id };
    const result = compile(doc, deps);
    expect(result.report.status).toBe("blocked");
    expect(JSON.stringify(result.report.diagnostics)).toContain("sourceOutFrame must be greater than sourceInFrame");
  });

  it("plays a 25-second source selection through the 10-second picture cut", () => {
    const { doc, deps } = threeRowMusicFixture(48000 * 120, [10000, 30000, 10000]);
    doc.rowAudioSpans![0]!.timing = {
      sourceInFrame: 120, sourceOutFrame: 720,
      timelineIn: { kind: "row_edge", blockId: doc.activeDraft.blocks[0]!.id, edge: "start" },
    };
    const { manifest } = compile(doc, deps);
    expect(manifest.events.some((event) => event.kind === "placeholder" && event.recordRange.startFrame === 240)).toBe(true);
    expect(manifest.events.find((event) => event.kind === "music")).toMatchObject({
      sourceRange: { startFrame: 120, endFrame: 720 },
      recordRange: { startFrame: 0, endFrame: 600 },
      music: { gainDb: -12, fadeInFrames: 6, fadeOutFrames: 6, requestedEndFrame: 600 },
    });
  });

  it("moves the start under the voiceover while preserving the music ending and outro sync", () => {
    const { doc, deps } = threeRowMusicFixture(48000 * 120, [10000, 30000, 10000]);
    const span = doc.rowAudioSpans![0]!;
    const timelineOut = { kind: "row_edge", blockId: span.endRowId, edge: "end" } as const;
    for (const [startSeconds, sourceSeconds] of [[10, 80], [25, 95]] as const) {
      span.timing = { sourceOutFrame: 2880, timelineIn: { kind: "frame", frame: startSeconds * 24 }, timelineOut };
      const saved = structuredClone(span.timing);
      const result = compile(doc, deps);
      const event = result.manifest.events.find((item) => item.kind === "music")!;
      expect(event).toMatchObject({
        sourceRange: { startFrame: sourceSeconds * 24, endFrame: 2880 },
        recordRange: { startFrame: startSeconds * 24, endFrame: 1200 },
      });
      expect(event.recordRange.startFrame + 110 * 24 - event.sourceRange!.startFrame).toBe(40 * 24);
      expect(span.timing).toEqual(saved);
    }
    span.timing = { sourceInFrame: 2280, sourceOutFrame: 2880, timelineOut };
    expect(compile(doc, deps).manifest.events.find((event) => event.kind === "music")?.recordRange)
      .toEqual({ startFrame: 600, endFrame: 1200 });
    span.timing = { sourceInFrame: 2280, timelineIn: { kind: "frame", frame: 600 }, timelineOut };
    expect(compile(doc, deps).manifest.events.find((event) => event.kind === "music")?.sourceRange)
      .toEqual({ startFrame: 2280, endFrame: 2880 });
  });

  it("blocks impossible source windows and unresolved timeline pins without changing the cue", () => {
    const { doc, deps } = threeRowMusicFixture();
    const span = doc.rowAudioSpans![0]!;
    for (const [timelineOut, message] of [
      [{ kind: "frame", frame: 289 }, "outside the program"],
      [{ kind: "row_edge", blockId: id(189), edge: "end" }, "end row edge is no longer current"],
    ] as const) {
      span.timing = { sourceOutFrame: 24, timelineIn: { kind: "frame", frame: 0 }, timelineOut };
      const saved = structuredClone(span.timing);
      const result = compile(doc, deps);
      expect(result.manifest.events.some((item) => item.kind === "music")).toBe(false);
      expect(result.report.status).toBe("blocked");
      const diagnostic = result.report.diagnostics.find((item) => item.code === "MUSIC_SPAN_INVALID");
      expect(diagnostic?.severity).toBe("blocking");
      expect(diagnostic?.message).toContain(message);
      expect(span.timing).toEqual(saved);
    }
  });

  it("pins a row end to the last picture in a multi-picture row", () => {
    const { doc, deps } = threeRowMusicFixture();
    const span = doc.rowAudioSpans![0]!;
    const last = doc.activeDraft.blocks.at(-1) as VisualOnlyBlockV2;
    last.additionalVisuals = [{
      payload: { ...last.payload, payloadId: id(189) },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    }];
    span.timing = {
      sourceInFrame: 48,
      timelineIn: { kind: "frame", frame: 240 },
      timelineOut: { kind: "row_edge", blockId: last.id, edge: "end" },
    };
    expect(compile(doc, deps).manifest.events.find((item) => item.kind === "music")).toMatchObject({
      recordRange: { startFrame: 240, endFrame: 384 },
      sourceRange: { startFrame: 48, endFrame: 192 },
    });
  });

  it("recalculates from the current timing of a pinned word and refuses an unevidenced end", () => {
    const { doc, deps } = sequentialSpeechCutFixture({ numerator: 1, denominator: 1 });
    const { doc: music, deps: musicDeps } = threeRowMusicFixture();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const span = music.rowAudioSpans![0]!;
    doc.rowAudioSpans = [{ ...span, startRowId: row.id, endRowId: row.id, timing: {
      sourceInFrame: 10,
      timelineIn: { kind: "word", anchor: { blockId: row.id, tokenId: id(40), affinity: "after", quotedWord: "alpha", anchorVersion: row.version } },
      timelineOut: { kind: "row_edge", blockId: row.id, edge: "end" },
    } }];
    deps.musicBindings = musicDeps.musicBindings!;
    deps.roles.musicTrackId = "music-a5";
    deps.tracks.push(musicDeps.tracks.at(-1)!);
    deps.timeline.frameRate = { numerator: 24, denominator: 1 };
    const pin = deps.narrationTimingMaps[0]!.tokens[0];
    const saved = structuredClone(doc.rowAudioSpans[0]!.timing);
    for (const [numerator, denominator] of [[1, 1], [3, 2]] as const) {
      const seconds = numerator / denominator;
      pin.audibleEnd = { numerator, denominator };
      const event = compile(doc, deps).manifest.events.find((item) => item.kind === "music")!;
      expect(event.recordRange.startFrame).toBe(seconds * 24);
      expect(event.sourceRange!.endFrame).toBe(10 + event.recordRange.endFrame - seconds * 24);
      expect(doc.rowAudioSpans[0]!.timing).toEqual(saved);
    }
    delete pin.audibleEnd;
    pin.endBasis = "next_word_derived";
    const diagnostic = compile(doc, deps).report.diagnostics.find((item) => item.code === "MUSIC_SPAN_INVALID");
    expect(diagnostic?.severity).toBe("blocking");
    expect(diagnostic?.message).toContain("timeline in pin");
  });
});

function sharedPreparationFixture(): { doc: ScriptDocumentV2; deps: CompilerDependenciesV2 } {
  const doc = document();
  const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
  const overlayId = id(18);
  const overlayPayloadId = id(19);
  row.overlayEvents.push({
    id: overlayId,
    version: 1,
    payload: { kind: "visual", payloadId: overlayPayloadId, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: id(8) }, sourceUsage: { sourceInFrame: 0 }, audioPolicy: "mute", framingPolicy: "contain" },
    timing: { kind: "timed", durationMs: 4000, start: { kind: "word", anchor: { blockId: row.id, tokenId: id(7), affinity: "before", quotedWord: "hello", anchorVersion: row.version } } },
  });
  const deps = dependencies();
  deps.tracks.push({ id: "overlay", kind: "video", index: 5, name: "Overlay" });
  deps.roles.overlayTrackIds = ["overlay"];
  const secondOccurrence = structuredClone(deps.occurrenceResolutions[0]!);
  secondOccurrence.owner = { kind: "overlay_event", blockId: row.id, overlayEventId: overlayId };
  secondOccurrence.payloadId = overlayPayloadId;
  deps.occurrenceResolutions.push(secondOccurrence);
  return { doc, deps };
}

function intentionalSlateBlock(durationOverrideMs?: number): VisualOnlyBlockV2 {
  return {
    type: "visual_only", id: id(30), orderKey: "a0", version: 1,
    payload: { kind: "visual", payloadId: id(31), pictureKind: "intentional_placeholder", source: { kind: "intentional_placeholder", text: "Intentional slate" }, audioPolicy: "mute", framingPolicy: "contain" },
    visualOnlyTiming: { kind: "visual_only", ...(durationOverrideMs === undefined ? {} : { durationOverrideMs }) },
  };
}

describe("Wall of Text compilation", () => {
  const wall = (text: string): VisualOnlyBlockV2 => ({
    type: "visual_only", id: id(91001), orderKey: "z0", version: 1,
    payload: {
      kind: "visual", payloadId: id(91002), pictureKind: "wall_of_text",
      source: { kind: "wall_of_text", text }, audioPolicy: "mute",
    },
    visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
  });
  const media = (doc: ScriptDocumentV2, deps: CompilerDependenciesV2) => resolveMediaRequirementsV2(doc, {
    timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults,
    sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate,
  });

  it.each([false, true])("compiles the full saved title and reading hold (mixed: %s)", (mixed) => {
    const text = "First paragraph.\n\n" + "Second paragraph. ".repeat(150);
    const row = wall(text);
    const doc = mixed ? document() : visualOnlyDocument(row);
    const deps = mixed ? dependencies() : visualOnlyDependencies();
    if (mixed) doc.activeDraft.blocks.push(row);
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (!compiled.ok) throw new Error("Expected a compiled wall");
    const startFrame = mixed ? 96 : 0;
    expect(compiled.manifest.events.filter(event => event.kind === "wall_of_text")).toEqual([
      expect.objectContaining({
        trackId: deps.roles.primaryRootTrackId,
        recordRange: { startFrame, endFrame: startFrame + 96 },
        wallOfText: { text },
        sourceRange: null,
        audio: null,
      }),
    ]);
    expect(compiled.report.diagnostics).toContainEqual(expect.objectContaining({
      code: "WALL_COUNTDOWN_NOT_SET", severity: "warning",
    }));
    const needs = media(doc, deps);
    expect(needs.ok, JSON.stringify(needs)).toBe(true);
    if (!needs.ok) throw new Error("Expected media requirements");
    expect(needs.requirements.some(requirement => requirement.payloadId === row.payload.payloadId)).toBe(false);
  });

  it("keeps a stashed wall out of the otherwise unchanged build and media requirements", () => {
    const baseline = document();
    const deps = dependencies();
    const authored = structuredClone(baseline);
    const row = wall("Parked copy");
    authored.activeDraft.blocks.push(row);
    const parked = applyRowEditV2(authored, 0, {
      kind: "stash_rows", rowIds: [row.id], bundleId: id(91003),
    });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    if (!parked.ok) throw new Error("Invalid wall Stash fixture");
    expect(parked.document.stash?.[0]?.rows).toEqual([row]);
    expect(validateScriptDocumentV2(parked.document).valid).toBe(true);
    const expected = compileTimelineV2(baseline, deps);
    const expectedNeeds = media(baseline, deps);
    expect(expected.ok, JSON.stringify(expected)).toBe(true);
    expect(expectedNeeds.ok, JSON.stringify(expectedNeeds)).toBe(true);
    expect(compileTimelineV2(parked.document, deps)).toEqual(expected);
    expect(media(parked.document, deps)).toEqual(expectedNeeds);
  });
});

function completeClipBoundaryFixture(words: readonly { value: string; start: { numerator: number; denominator: number }; audibleEnd?: { numerator: number; denominator: number } }[], audioDurationSamples = 576000): { doc: ScriptDocumentV2; deps: CompilerDependenciesV2; tokenIds: string[] } {
  const doc = document();
  const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
  const root = row.primaryVisualSequence!.slots[0]!;
  if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("fixture must have a visual root");
  root.playoutPolicy = "complete_logged_clip";
  root.payload.sourceUsage = { sourceInFrame: 0 };
  const placeholderId = id(19);
  row.primaryVisualSequence!.slots.push({
    id: placeholderId, kind: "content", relation: { kind: "sequential" },
    boundaryBefore: { kind: "previous_media_end", controllingSlotId: root.id },
    payload: { kind: "visual", payloadId: id(18), pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: id(8) }, sourceUsage: { sourceInFrame: 0 }, audioPolicy: "mute", framingPolicy: "contain" },
    playoutPolicy: "match_structural_interval", version: 1,
  });
  const text = words.map((word) => word.value).join(" ");
  let offset = 0;
  const rowTokens = words.map((word, index) => {
    const startOffset = offset;
    const endOffset = startOffset + word.value.length;
    offset = endOffset + 1;
    return { id: id(40 + index), value: word.value, startOffset, endOffset };
  });
  const [first, ...rest] = rowTokens;
  row.text = text;
  row.tokens = [first!, ...rest];
  const deps = dependencies();
  const map = deps.narrationTimingMaps[0]!;
  map.textHash = digest(text);
  map.precision = "audible_word_marks";
  map.timingHash = digest("complete clip boundary timing");
  map.audio!.timingHash = map.timingHash;
  map.audio!.durationSamples = audioDurationSamples;
  const tokenTimingRows = words.map((word, index) => ({
    tokenId: id(40 + index), startOffset: rowTokens[index]!.startOffset, endOffset: rowTokens[index]!.endOffset,
    quotedText: word.value, startTime: word.start,
    ...(word.audibleEnd ? { audibleEnd: word.audibleEnd } : {}),
    endBasis: word.audibleEnd ? "evidenced_audible_end" as const : index + 1 < words.length ? "next_word_derived" as const : "unknown" as const,
  }));
  const [firstTiming, ...remainingTimings] = tokenTimingRows;
  map.tokens = [firstTiming!, ...remainingTimings];
  deps.document.textHash = digest(text);
  deps.timeline.frameRate = { numerator: 24000, denominator: 1001 };
  const descriptor = deps.occurrenceResolutions[0]!;
  descriptor.occurrenceSourceInFrame = 0;
  descriptor.selectedSourceRange = null;
  descriptor.logicalSourceBounds = { startFrame: 0, endFrame: 250, frameRate: { numerator: 25, denominator: 1 } };
  descriptor.sourceFrameMap.packageFrameZeroLogicalFrame = 0;
  descriptor.sourceFrameMap.decodedPackageFrameRate = { numerator: 25, denominator: 1 };
  descriptor.sourceFrameMap.decodedPackageFrameCount = 250;
  const binding = deps.preparedMedia[0]!;
  binding.requestedRange = { sourceInFrame: 0, duration: { numerator: 10, denominator: 1 }, preHandle: { numerator: 0, denominator: 1 }, postHandle: { numerator: 0, denominator: 1 } };
  binding.targetRate = { numerator: 24000, denominator: 1001 };
  binding.timeMapping.sourceOrigin = { numerator: 0, denominator: 1 };
  binding.timeMapping.sourceRate = { numerator: 25, denominator: 1 };
  binding.timeMapping.deliveredRate = { numerator: 24000, denominator: 1001 };
  binding.timeMapping.sourceFrameMap = structuredClone(descriptor.sourceFrameMap);
  binding.verification.decodedFrameCount = 240;
  binding.verification.decodedFrameRate = { numerator: 24000, denominator: 1001 };
  binding.verification.videoTimeBase = { numerator: 1001, denominator: 24000 };
  binding.derivation = { ...binding.derivation!, commandHash: digest("complete clip boundary preparation"), outputHash: binding.verification.deliveredHash };
  const secondDescriptor = structuredClone(descriptor);
  secondDescriptor.owner = { kind: "primary_slot", sequenceId: row.primaryVisualSequence!.id, slotId: placeholderId };
  secondDescriptor.payloadId = id(18);
  secondDescriptor.preparedMediaRequirementKey = "prep:after-complete";
  const secondBinding = structuredClone(binding);
  secondBinding.requirementKey = "prep:after-complete";
  secondBinding.requestedRange.duration = { numerator: 1001, denominator: 500 };
  secondBinding.verification.decodedFrameCount = 48;
  secondBinding.derivation = { ...secondBinding.derivation!, commandHash: digest("following root preparation") };
  secondBinding.artifactLocator = "prepared/after-complete.mov";
  deps.occurrenceResolutions.push(secondDescriptor);
  deps.preparedMedia.push(secondBinding);
  return { doc, deps, tokenIds: rowTokens.map((item) => item.id) };
}

function presenterDocument(): ScriptDocumentV2 {
  const value = document();
  const row = value.activeDraft.blocks[0] as NarrationBlockV2;
  const root = row.primaryVisualSequence!.slots[0]!;
  if (root.kind !== "content") throw new Error("fixture must have a root slot");
  root.payload = { kind: "on_camera", presenterChoiceId: null };
  return value;
}

function stillReference(mediaReferenceId: string, artifactId: string, filename: string, locator: string) {
  return {
    mediaReferenceId, artifactId, artifactVersion: 1, contentHash: digest(filename), projectRelativeLocator: locator,
    width: 1920, height: 1080, provenance: { origin: "local_import" as const, originalFilename: filename },
  };
}

function readGolden(name: string, actual: string): void {
  const path = fixture(`issue_173/compiler/${name}.golden.json`);
  if (process.env.UPDATE_COMPILER_V2_GOLDENS === "1") {
    mkdirSync(fixture("issue_173/compiler"), { recursive: true });
    writeFileSync(path, actual, "utf8");
  }
  expect(actual).toBe(readFileSync(path, "utf8"));
}

function readFrozenInput(name: string, doc: ScriptDocumentV2, deps: CompilerDependenciesV2): void {
  const path = fixture(`issue_173/compiler/${name}.input.golden.json`);
  const actual = `${JSON.stringify({ document: doc, dependencies: deps }, null, 2)}\n`;
  if (process.env.UPDATE_COMPILER_V2_GOLDENS === "1") {
    mkdirSync(fixture("issue_173/compiler"), { recursive: true });
    writeFileSync(path, actual, "utf8");
  }
  expect(actual).toBe(readFileSync(path, "utf8"));
  const beforeCompile = JSON.stringify([doc, deps]);
  const first = compileTimelineV2(doc, deps);
  const second = compileTimelineV2(doc, deps);
  expect(first.ok, JSON.stringify(first)).toBe(true);
  expect(second.ok, JSON.stringify(second)).toBe(true);
  if (first.ok && second.ok) {
    expect(first.manifestJson).toBe(second.manifestJson);
    expect(first.reportJson).toBe(second.reportJson);
    const manifestSourceIds = new Set(first.manifest.sources.map((source) => source.id));
    for (const event of first.manifest.events) {
      if (event.provenance.sourceId !== null) expect(manifestSourceIds.has(event.provenance.sourceId)).toBe(true);
    }
  }
  expect(JSON.stringify([doc, deps])).toBe(beforeCompile);
}

/** Two full-row picture clips with distinct preparations and untouched narration tracks. */
function transitionRowsFixture(mode: "apply" | "short" | "cut"): { doc: ScriptDocumentV2; deps: CompilerDependenciesV2 } {
  const doc = document();
  const deps = dependencies();
  const first = doc.activeDraft.blocks[0] as NarrationBlockV2;
  const second = structuredClone(first);
  second.id = id(60);
  second.orderKey = "a1";
  second.tokens[0]!.id = id(61);
  second.primaryVisualSequence!.id = id(62);
  const slot = second.primaryVisualSequence!.slots[0]!;
  if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("fixture expects one video root");
  slot.id = id(63);
  slot.payload.payloadId = id(64);
  const incomingInFrame = mode === "short" ? 2 : 15;
  slot.payload.sourceUsage = { sourceInFrame: incomingInFrame };
  doc.activeDraft.blocks.push(second);
  deps.document.textHash = digest("hello\nhello");

  const map = structuredClone(deps.narrationTimingMaps[0]!);
  map.blockId = second.id;
  map.tokens[0].tokenId = second.tokens[0]!.id;
  map.narrationAssetId = id(65);
  map.audio!.narrationAssetId = id(65);
  deps.narrationTimingMaps.push(map);

  const outgoing = deps.occurrenceResolutions[0]!;
  outgoing.selectedSourceRange = null;
  outgoing.logicalSourceBounds.endFrame = mode === "short" ? 122 : 240;
  const incoming = structuredClone(outgoing);
  incoming.payloadId = slot.payload.payloadId;
  incoming.owner = { kind: "primary_slot", sequenceId: second.primaryVisualSequence!.id, slotId: slot.id };
  incoming.preparedMediaRequirementKey = "prep:second-row";
  incoming.occurrenceSourceInFrame = incomingInFrame;
  incoming.logicalSourceBounds.endFrame = 240;
  deps.occurrenceResolutions.push(incoming);

  const outgoingBinding = deps.preparedMedia[0]!;
  outgoingBinding.requestedRange.postHandle = { numerator: mode === "apply" ? 1 : 0, denominator: mode === "apply" ? 2 : 1 };
  outgoingBinding.verification.decodedFrameCount = mode === "apply" ? 108 : 96;
  const incomingBinding = structuredClone(outgoingBinding);
  incomingBinding.requirementKey = "prep:second-row";
  incomingBinding.artifactLocator = "prepared/second-row.mov";
  incomingBinding.requestedRange.sourceInFrame = incomingInFrame;
  incomingBinding.requestedRange.preHandle = { numerator: mode === "apply" ? 1 : 0, denominator: mode === "apply" ? 2 : 1 };
  incomingBinding.requestedRange.postHandle = { numerator: 0, denominator: 1 };
  incomingBinding.timeMapping.sourceOrigin = mode === "apply" ? { numerator: 0, denominator: 1 } : mode === "short" ? { numerator: 1, denominator: 15 } : { numerator: 1, denominator: 2 };
  incomingBinding.derivation!.commandHash = digest("second-row derivation");
  deps.preparedMedia.push(incomingBinding);
  if (mode === "apply") outgoingBinding.requestedRange.postHandle = { numerator: 1, denominator: 2 };
  if (mode !== "cut") doc.rowTransitions = [{ id: id(200), fromRowId: first.id, toRowId: second.id, effect: "Cross Dissolve", settings: { durationFrames: 24 }, state: "active" }];
  return { doc, deps };
}

/** Two real standalone intervals at 24 fps; preparation includes only picture handles. */
function standaloneTransitionFixture(effect: "Cross Dissolve" | "Edge Wipe" | "Swish",
  sound: "outgoing" | "incoming" | "both" | "neither", mode: "apply" | "cut" | "short") {
  const { doc, deps } = transitionRowsFixture("cut");
  const half = effect === "Swish" ? 8 : 12;
  const settings = { durationFrames: half * 2, alignment: "center" as const,
    ...(effect === "Edge Wipe" ? { angle: 180 } : {}) };
  const rational = (frames: number) => {
    const gcd = (a: number, b: number): number => b === 0 ? a : gcd(b, a % b);
    const factor = gcd(frames, 24);
    return { numerator: frames / factor, denominator: 24 / factor };
  };
  doc.activeDraft.blocks = doc.activeDraft.blocks.map((row, index): VisualOnlyBlockV2 => {
    const descriptor = deps.occurrenceResolutions[index]!;
    const binding = deps.preparedMedia[index]!;
    const start = index === 0 ? 24 : 48;
    const full = sound === "both" || sound === (index === 0 ? "outgoing" : "incoming");
    const pre = mode === "apply" && index === 1 ? half : 0;
    const post = mode === "apply" && index === 0 ? half : 0;
    descriptor.owner = { kind: "visual_only_block", blockId: row.id };
    descriptor.occurrenceSourceInFrame = start;
    descriptor.selectedSourceRange = { startFrame: start, endFrame: start + 96 };
    descriptor.logicalSourceBounds = { startFrame: 0, endFrame: mode === "short" && index === 0 ? 122 : 240,
      frameRate: deps.timeline.frameRate };
    Object.assign(descriptor.sourceFrameMap, {
      decodedPackageFrameRate: deps.timeline.frameRate,
      packageVideoTimeBase: { numerator: 1, denominator: 24 },
      sourceAudioStreamMappings: [{
        streamIndex: 1, sampleRate: 48000,
        packagePtsOrigin: { numerator: 0, denominator: 1 },
        loggedTimeAtPackageOrigin: { numerator: 0, denominator: 1 },
        audioHash: digest("signed standalone audio " + index), probeHash: descriptor.sourceSnapshot.probeHash,
      }],
    });
    binding.requestedRange = { sourceInFrame: start, duration: rational(96), preHandle: rational(pre), postHandle: rational(post) };
    binding.timeMapping.sourceOrigin = rational(start - pre);
    binding.timeMapping.sourceRate = deps.timeline.frameRate;
    binding.timeMapping.sourceFrameMap = structuredClone(descriptor.sourceFrameMap);
    binding.verification.decodedFrameCount = 96 + pre + post;
    binding.verification.sourceAudio = { status: "aligned", offset: rational(0), maxDrift: rational(0), sampleRate: 48000 };
    return { type: "visual_only", id: row.id, orderKey: row.orderKey, version: 1,
      payload: { kind: "visual", payloadId: descriptor.payloadId, pictureKind: "clip",
        source: { kind: "media_reference", mediaReferenceId: descriptor.mediaReferenceId },
        audioPolicy: full ? "full" : "mute", framingPolicy: "contain" },
      visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: start, durationFrames: 96 } } };
  });
  deps.narrationTimingMaps = [];
  deps.document.textHash = digest("");
  deps.tracks.push({ id: "source-audio", kind: "audio", index: 5, name: "Source audio" });
  deps.roles.sourceAudioTrackIds = ["source-audio"];
  const divider = { transitionId: id(200), fromRowId: doc.activeDraft.blocks[0]!.id, toRowId: doc.activeDraft.blocks[1]!.id };
  if (mode !== "cut") doc.rowTransitions = [{ id: divider.transitionId, fromRowId: divider.fromRowId,
    toRowId: divider.toRowId, effect, settings, state: "active" }];
  return { doc, deps, divider, settings, half };
}

describe("#2572 picture-only transitions beside standalone sound", () => {
  const effects = ["Cross Dissolve", "Edge Wipe", "Swish"] as const;
  const sides = ["outgoing", "incoming", "both"] as const;
  const compile = (fixture: ReturnType<typeof standaloneTransitionFixture>) => {
    const result = compileTimelineV2(fixture.doc, fixture.deps);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    return result;
  };
  it.each(effects.flatMap(effect => sides.map(side => [effect, side] as const)))(
    "%s with Full on %s preserves exactly the Cut's signed samples and record interval", (effect, side) => {
      const fixture = standaloneTransitionFixture(effect, side, "apply");
      const cut = compile(standaloneTransitionFixture(effect, side, "cut"));
      const applied = compile(fixture);
      const audio = (result: typeof applied) => result.manifest.events.filter(event => event.kind === "source_audio");
      const picture = applied.manifest.events.filter(event => event.kind === "primary_visual");
      expect(applied.manifest.transitions).toMatchObject([{ disposition: "apply", boundaryFrame: 96,
        startFrame: 96 - fixture.half, endFrame: 96 + fixture.half }]);
      expect(picture).toHaveLength(2);
      expect(audio(applied)).toHaveLength(side === "both" ? 2 : 1);
      expect(audio(applied).map(event => ({ id: event.eventId, record: event.recordRange, audio: event.audio })))
        .toEqual(audio(cut).map(event => ({ id: event.eventId, record: event.recordRange, audio: event.audio })));
      for (const event of audio(applied)) {
        const index = event.provenance.blockId === fixture.divider.fromRowId ? 0 : 1;
        const start = index === 0 ? 48000 : 96000;
        expect(event).toMatchObject({ recordRange: { startFrame: index * 96, endFrame: (index + 1) * 96 },
          sourceRange: null, audio: { audioPolicy: "full", gainDb: 0, streamIndex: 1,
            audioHash: digest("signed standalone audio " + index), sampleRange: { startFrame: start, endFrame: start + 192000 } } });
        expect(event.provenance.originalSourceHash).toBe(event.audio!.audioHash);
        const video = picture.find(item => item.provenance.payloadId === event.provenance.payloadId)!;
        expect(event.recordRange).toEqual(video.recordRange);
        expect(event.preparationBindingHash).toBe(video.preparationBindingHash);
        expect(video.sourceRange).toEqual({ startFrame: index * fixture.half, endFrame: index * fixture.half + 96 });
      }
      const original = structuredClone(fixture.doc);
      delete original.rowTransitions;
      const target: TransitionBuildTargetV2 = {
        edition: "studio", build: "21.2.1.7", selectedIdentityVerified: true,
        scripting: "Local", route: "qualified_external_cli", freshProject: true,
        frameRate: { numerator: 24, denominator: 1 },
        directCompositionQualified: true, edgeWipeCompositionQualified: true,
      };
      const choice = { menuId: effect === "Swish" ? swish : effect === "Edge Wipe" ? wipe : cross, settings: fixture.settings };
      expect(validateTransitionMenuCandidateV2(original, fixture.doc, fixture.deps, target,
        [{ transitionId: fixture.divider.transitionId, choice }])).toEqual({ ok: true });
      if (effect !== "Edge Wipe") {
        expect(resolveAuthoringTransitionSettingsV2(fixture.doc, fixture.deps, fixture.divider, fixture.settings))
          .toMatchObject({ ok: true, mediaQualification: "verified_delivered" });
        const missing = structuredClone(fixture.deps);
        missing.preparedMedia = [];
        expect(resolveAuthoringTransitionSettingsV2(fixture.doc, missing, fixture.divider, fixture.settings))
          .toMatchObject({ ok: true, mediaQualification: "requires_preparation" });
      }
      const needs = resolveMediaRequirementsV2(fixture.doc, { timing: [], defaults: fixture.deps.authoringDefaults,
        sourceDescriptors: fixture.deps.occurrenceResolutions, frameRate: fixture.deps.timeline.frameRate });
      if (!needs.ok) throw new Error(JSON.stringify(needs.diagnostics));
      expect(needs.requirements.map(item => item.requestedRange)).toEqual(fixture.deps.preparedMedia.map(item => item.requestedRange));
    });
  it.each(effects)("%s keeps the named short-handle Cut reason and base audio", effect => {
    const full = compile(standaloneTransitionFixture(effect, "both", "short"));
    const silent = compile(standaloneTransitionFixture(effect, "neither", "short"));
    const cut = compile(standaloneTransitionFixture(effect, "both", "cut"));
    expect(full.manifest.transitions).toMatchObject([{ disposition: "cut_insufficient_handles" }]);
    expect(full.manifest.transitions).toEqual(silent.manifest.transitions);
    expect(full.report.diagnostics.filter(item => item.code === "ROW_TRANSITION_CUT_SHORT_HANDLES"))
      .toEqual(silent.report.diagnostics.filter(item => item.code === "ROW_TRANSITION_CUT_SHORT_HANDLES"));
    expect(full.report.diagnostics.some(item => item.code === "ROW_TRANSITION_CUT_SHORT_HANDLES")).toBe(true);
    expect(full.manifest.events.filter(event => event.kind === "source_audio").map(event => event.audio))
      .toEqual(cut.manifest.events.filter(event => event.kind === "source_audio").map(event => event.audio));
  });
  it("does not attest delivered Full sound with missing stream, stale binding or bad sync", () => {
    for (const alter of [
      (deps: CompilerDependenciesV2) => { deps.occurrenceResolutions[0]!.sourceFrameMap.sourceAudioStreamMappings = []; },
      (deps: CompilerDependenciesV2) => { deps.preparedMedia[0]!.timeMapping.sourceFrameMap.sourceAudioStreamMappings[0]!.audioHash = digest("wrong audio"); },
      (deps: CompilerDependenciesV2) => { deps.preparedMedia[0]!.verification.sourceAudio.offset = { numerator: 1, denominator: 10 }; },
      (deps: CompilerDependenciesV2) => { deps.roles.sourceAudioTrackIds = []; },
    ]) {
      const { doc, deps, divider, settings } = standaloneTransitionFixture("Cross Dissolve", "both", "apply");
      alter(deps);
      expect(compileTimelineV2(doc, deps).ok).toBe(false);
      expect(resolveAuthoringTransitionSettingsV2(doc, deps, divider, settings)).not.toMatchObject({ mediaQualification: "verified_delivered" });
    }
  });
});

function readTransitionGolden(name: string, compiled: Extract<ReturnType<typeof compileTimelineV2>, { ok: true }>): void {
  const path = fixture(`issue_88/${name}.golden.json`);
  const actual = `${JSON.stringify({ transitions: compiled.manifest.transitions ?? [],
    shortHandleWarnings: compiled.report.diagnostics.filter((item) => item.code === "ROW_TRANSITION_CUT_SHORT_HANDLES") }, null, 2)}\n`;
  if (process.env.UPDATE_COMPILER_V2_GOLDENS === "1") {
    mkdirSync(fixture("issue_88"), { recursive: true });
    writeFileSync(path, actual, "utf8");
  }
  expect(actual).toBe(readFileSync(path, "utf8"));
}

/** Bind the real phase-1 resolver to generated current compiler evidence. */
const transitionSettingsFor = (deps: CompilerDependenciesV2): TrustedTransitionSettingsV2 =>
  (document, divider, settings) => resolveAuthoringTransitionSettingsV2(document, deps, divider, settings);

describe("#617 mixed saved Music and picture transitions", () => {
  it("keeps exact music, picture and narration ranges independent across a section divider, occurrence edit and Cut", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    delete doc.rowTransitions;
    const [from, to] = doc.activeDraft.blocks;
    doc.activeDraft.blocks.splice(1, 0, { type: "section", id: id(201), title: "Act two", orderKey: "a05", version: 1 });
    const music = threeRowMusicFixture();
    const span = music.doc.rowAudioSpans![0]!;
    deps.musicBindings = music.deps.musicBindings!;
    deps.roles.musicTrackId = "music-a5";
    deps.tracks.push({ id: "music-a5", kind: "audio", index: 5, name: "A5 Music" });
    const session = createRowEditSessionV2(doc, undefined, [span.source], transitionSettingsFor(deps));
    const applied = session.apply({ kind: "create_row_audio_span", cueId: span.id, rowId: from!.id,
      expectedRowVersion: from!.version, source: span.source });
    expect(applied.ok, JSON.stringify(applied.diagnostics)).toBe(true);
    const moved = session.apply({ kind: "move_music_cue_endpoint", cueId: span.id, endpoint: "timelineOut",
      expectedRevision: session.revision, point: { kind: "row_edge", blockId: to!.id, edge: "end" } });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    const pair = { transitionId: id(200), fromRowId: from!.id, toRowId: to!.id,
      expectedFromVersion: from!.version, expectedToVersion: to!.version };
    const add = session.apply({ kind: "add_row_transition", ...pair });
    expect(add.ok, JSON.stringify(add.diagnostics)).toBe(true);
    expect(add.document.rowTransitions?.[0]?.settings).toEqual({ durationFrames: 12, alignment: "center" });
    expect(add.document.rowAudioSpans).toEqual(moved.document.rowAudioSpans);
    const edit = { kind: "edit_row_transition" as const, ...pair, settings: { durationFrames: 24, alignment: "center" as const } };
    const depth = session.undoDepth;
    expect(session.apply({ ...edit, settings: { ...edit.settings, durationFrames: 11 } }).ok).toBe(false);
    expect(session.apply({ ...edit, expectedToVersion: to!.version + 1 }).ok).toBe(false);
    expect(session.undoDepth).toBe(depth);
    expect(session.document).toEqual(add.document);
    const edited = session.apply(edit);
    expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);
    const roundTrip = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(edited.document));
    if (!roundTrip.ok) throw new Error(JSON.stringify(roundTrip.diagnostics));
    const built = compileTimelineV2(roundTrip.document, deps);
    if (!built.ok) throw new Error(JSON.stringify(built.diagnostics));
    expect(built.report.status).toBe("ready");
    expect(built.manifest.transitions).toMatchObject([{ id: pair.transitionId, boundaryFrame: 96,
      startFrame: 84, endFrame: 108, disposition: "apply" }]);
    const ranges = [{ startFrame: 0, endFrame: 96 }, { startFrame: 96, endFrame: 192 }];
    for (const kind of ["primary_visual", "narration"]) {
      expect(built.manifest.events.filter(event => event.kind === kind).map(event => event.recordRange)).toEqual(ranges);
    }
    expect(built.manifest.events.find(event => event.kind === "script_marker")?.recordRange).toEqual({ startFrame: 96, endFrame: 97 });
    expect(built.manifest.events.filter(event => event.kind === "music")).toMatchObject([{
      trackId: "music-a5", recordRange: { startFrame: 0, endFrame: 192 },
      sourceRange: { startFrame: 0, endFrame: 192 }, music: { spanId: span.id },
    }]);
    const musicFree = structuredClone(roundTrip.document);
    delete musicFree.rowAudioSpans;
    const withoutMusicDeps = structuredClone(deps);
    delete withoutMusicDeps.musicBindings;
    const withoutMusic = compileTimelineV2(musicFree, withoutMusicDeps);
    if (!withoutMusic.ok) throw new Error(JSON.stringify(withoutMusic.diagnostics));
    expect(withoutMusic.manifest.transitions).toEqual(built.manifest.transitions);
    expect(withoutMusic.manifest.events).toEqual(built.manifest.events.filter(event => event.kind !== "music"));
    const removed = session.apply({ kind: "remove_row_transition", ...pair });
    expect(removed.ok, JSON.stringify(removed.diagnostics)).toBe(true);
    expect(removed.document.rowAudioSpans).toEqual(edited.document.rowAudioSpans);
    expect(removed.document.activeDraft).toEqual(edited.document.activeDraft);
    expect(removed.document.rowTransitions).toBeUndefined();
    expect(session.undo().document.rowTransitions).toEqual(edited.document.rowTransitions);
  });
});

describe("#1029 trusted transition authoring geometry", () => {
  const divider = { transitionId: id(200), fromRowId: id(6), toRowId: id(60) };
  it("chooses twelve or a proven shorter even default without mutating saved inputs", () => {
    for (const [mode, expected] of [["apply", 12], ["short", 2]] as const) {
      const { doc, deps } = transitionRowsFixture(mode);
      delete doc.rowTransitions;
      const before = JSON.stringify([doc, deps]);
      expect(resolveAuthoringTransitionSettingsV2(doc, deps, divider)).toMatchObject({
        ok: true, settings: { durationFrames: expected, alignment: "center" }, mediaQualification: "requires_preparation",
      });
      expect(JSON.stringify([doc, deps])).toBe(before);
    }
    const { doc, deps } = transitionRowsFixture("short");
    delete doc.rowTransitions;
    deps.occurrenceResolutions[0]!.logicalSourceBounds.endFrame = 121;
    const unavailable = resolveAuthoringTransitionSettingsV2(doc, deps, divider);
    if (unavailable.ok) throw new Error("Expected no legal transition duration");
    expect(unavailable.reason).toMatch(/No legal/);
  });

  it("refuses stale, foreign, missing and ambiguous source or timing evidence", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    delete doc.rowTransitions;
    for (const alter of [
      (d: CompilerDependenciesV2) => { d.document.liveHeadSequence++; },
      (d: CompilerDependenciesV2) => { d.document.projectId = id(99); },
      (d: CompilerDependenciesV2) => { d.narrationTimingMaps[0]!.blockRevision++; },
      (d: CompilerDependenciesV2) => { d.occurrenceResolutions.pop(); },
      (d: CompilerDependenciesV2) => { d.occurrenceResolutions.push(structuredClone(d.occurrenceResolutions[0]!)); },
      (d: CompilerDependenciesV2) => { d.occurrenceResolutions[1]!.occurrenceSourceInFrame++; },
    ]) {
      const stale = structuredClone(deps);
      alter(stale);
      expect(resolveAuthoringTransitionSettingsV2(doc, stale, divider).ok).toBe(false);
    }
    expect(resolveAuthoringTransitionSettingsV2(doc, undefined, divider).ok).toBe(false);
  });

  it("validates the exact existing occurrence without clamping explicit duration", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    expect(resolveAuthoringTransitionSettingsV2(doc, deps, divider, { durationFrames: 12, alignment: "left" }))
      .toMatchObject({ ok: true, settings: { durationFrames: 12, alignment: "left" } });
    expect(resolveAuthoringTransitionSettingsV2(doc, deps, divider, { durationFrames: 14, alignment: "left" }).ok).toBe(false);
    expect(resolveAuthoringTransitionSettingsV2(doc, deps, divider, { durationFrames: 11, alignment: "center" }).ok).toBe(false);
    expect(resolveAuthoringTransitionSettingsV2(doc, deps, { ...divider, transitionId: id(211) }, { durationFrames: 12, alignment: "center" }).ok).toBe(false);
    expect(resolveAuthoringTransitionSettingsV2(doc, deps, divider, { durationFrames: 24, alignment: "center" }))
      .toMatchObject({ ok: true, mediaQualification: "verified_delivered" });
  });
});

describe("#1033 qualified menu candidate geometry", () => {
  const target: TransitionBuildTargetV2 = {
    edition: "studio", build: "21.2.0.6", selectedIdentityVerified: true,
    scripting: "Local", route: "qualified_external_cli", freshProject: true,
    frameRate: { numerator: 24, denominator: 1 }, directCompositionQualified: true, edgeWipeCompositionQualified: true,
  };
  const choice = { menuId: wipe, settings: { durationFrames: 24, alignment: "center" as const, angle: 180 } };
  const candidateFor = (original: ScriptDocumentV2) => {
    const candidate = structuredClone(original);
    candidate.rowTransitions![0]!.effect = "Edge Wipe";
    candidate.rowTransitions![0]!.settings = { ...choice.settings };
    return candidate;
  };
  it("validates exact Edge Wipe against current frozen geometry and leaves picture and narration unchanged", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    const candidate = candidateFor(doc);
    const choices = [{ transitionId: doc.rowTransitions![0]!.id, choice }];
    const snapshot = structuredClone([doc, candidate, deps]);
    expect(validateTransitionMenuCandidateV2(doc, candidate, deps, target, choices)).toEqual({ ok: true });
    expect([doc, candidate, deps]).toEqual(snapshot);
    expect(candidate.activeDraft).toEqual(doc.activeDraft);
    for (const invalid of [undefined, { ...target, build: "21.1.1.10" }, { ...target, selectedIdentityVerified: false },
      { ...target, edgeWipeCompositionQualified: false }]) {
      expect(validateTransitionMenuCandidateV2(doc, candidate, deps, invalid, choices).ok).toBe(false);
    }
    expect(validateTransitionMenuCandidateV2(doc, candidate, deps, target,
      [{ transitionId: choices[0]!.transitionId, choice: { ...choice, menuId: "resolve/native/simple/unknown" } }]).ok).toBe(false);
    const stale = structuredClone(deps);
    stale.document.liveHeadSequence++;
    expect(validateTransitionMenuCandidateV2(doc, candidate, stale, target, choices).ok).toBe(false);
  });

  it("qualifies every applied occurrence, including a disjoint saved dissolve", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    doc.rowTransitions![0]!.settings = { durationFrames: 12, alignment: "center" };
    const slot = (doc.activeDraft.blocks[0] as NarrationBlockV2).primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("fixture requires video");
    slot.payload.sourceUsage = { sourceInFrame: 24 };
    const descriptor = deps.occurrenceResolutions[0]!;
    descriptor.occurrenceSourceInFrame = 24;
    descriptor.logicalSourceBounds.frameRate = deps.timeline.frameRate;
    descriptor.sourceFrameMap.decodedPackageFrameRate = deps.timeline.frameRate;
    const candidate = structuredClone(doc);
    const opening = { id: id(201), toRowId: doc.activeDraft.blocks[0]!.id,
      effect: "Cross Dissolve", state: "active" as const, settings: { durationFrames: 24, alignment: "right" as const } };
    candidate.rowTransitions!.push(opening);
    const choices = [{ transitionId: opening.id, choice: { menuId: cross, settings: opening.settings } }];
    expect(validateTransitionMenuCandidateV2(doc, candidate, deps, { ...target, build: "21.1.1.10" }, choices)).toEqual({ ok: true });
    const denied = validateTransitionMenuCandidateV2(doc, candidate, deps, target, choices);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.reason).toMatch(/24-frame/);
    expect(doc.rowTransitions![0]!.settings.durationFrames).toBe(12);
  });

  it("checks Build runtime for a retained Edge Wipe that falls back to Cut", () => {
    const { doc, deps } = transitionRowsFixture("short");
    const wipePair = doc.rowTransitions![0]!;
    wipePair.effect = "Edge Wipe";
    wipePair.settings = { durationFrames: 24, alignment: "center", angle: 180 };
    const slot = (doc.activeDraft.blocks[0] as NarrationBlockV2).primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("fixture requires video");
    slot.payload.sourceUsage = { sourceInFrame: 24 };
    const descriptor = deps.occurrenceResolutions[0]!;
    descriptor.occurrenceSourceInFrame = 24;
    descriptor.logicalSourceBounds.frameRate = deps.timeline.frameRate;
    descriptor.sourceFrameMap.decodedPackageFrameRate = deps.timeline.frameRate;
    const candidate = structuredClone(doc);
    const opening = { id: id(201), toRowId: doc.activeDraft.blocks[0]!.id,
      effect: "Cross Dissolve", state: "active" as const, settings: { durationFrames: 24, alignment: "right" as const } };
    candidate.rowTransitions!.push(opening);
    const choices = [{ transitionId: opening.id, choice: { menuId: cross, settings: opening.settings } }];
    // Native Build checks every emitted Edge Wipe plan, including a Cut fallback.
    const denied = validateTransitionMenuCandidateV2(doc, candidate, deps, { ...target, build: "21.1.1.10" }, choices);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.reason).toMatch(/Edge Wipe/);
    // Only applied plans participate in mixing; a Cut-fallback wipe does not mix with the dissolve.
    expect(validateTransitionMenuCandidateV2(doc, candidate, deps, target, choices)).toEqual({ ok: true });
  });

  it("refuses short handles, mixed applied effects, and unqualified 12-frame 21.2 selection", () => {
    const short = transitionRowsFixture("short");
    const selected = [{ transitionId: short.doc.rowTransitions![0]!.id, choice }];
    expect(validateTransitionMenuCandidateV2(short.doc, candidateFor(short.doc), short.deps, target, selected).ok).toBe(false);
    const { doc, deps } = transitionRowsFixture("apply");
    const candidate = candidateFor(doc);
    candidate.rowTransitions!.push({ id: id(201), toRowId: doc.activeDraft.blocks[0]!.id,
      effect: "Cross Dissolve", state: "active", settings: { durationFrames: 24, alignment: "right" } });
    const mixed = validateTransitionMenuCandidateV2(doc, candidate, deps, target, selected);
    expect(mixed.ok).toBe(false);
    if (!mixed.ok) expect(mixed.reason).toMatch(/Mixed/);
    const crossCandidate = structuredClone(doc);
    const settings = { durationFrames: 12, alignment: "center" as const };
    crossCandidate.rowTransitions![0]!.settings = settings;
    const crossChoices = [{ transitionId: selected[0]!.transitionId, choice: { menuId: cross, settings } }];
    expect(validateTransitionMenuCandidateV2(doc, crossCandidate, deps, target, crossChoices).ok).toBe(false);
    expect(validateTransitionMenuCandidateV2(doc, crossCandidate, deps, { ...target, build: "21.1.1.10" }, crossChoices)).toEqual({ ok: true });
  });
});

describe("#1034 native Edge Wipe compilation", () => {
  it.each([90, 180])("signs the exact requested Angle %i for a centered 24-frame wipe", (angle) => {
    const { doc, deps } = transitionRowsFixture("apply");
    const pair = doc.rowTransitions![0]!;
    pair.effect = "Edge Wipe";
    pair.settings = { durationFrames: 24, alignment: "center", angle };
    const result = compileTimelineV2(doc, deps);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.transitions).toMatchObject([{
      angle, requestedDurationFrames: 24, alignment: "center", boundaryFrame: 96,
      startFrame: 84, endFrame: 108, disposition: "apply",
      effectIdentity: { name: "Edge Wipe", category: "simple", route: "seeded_native_otio", resolveBuild: "21.2.0.6" },
    }]);
    expect(result.manifest.events.filter((item) => item.kind === "narration").map((item) => item.recordRange))
      .toEqual([{ startFrame: 0, endFrame: 96 }, { startFrame: 96, endFrame: 192 }]);
  });

  it("retains a named Edge Wipe cut when the verified handles are short", () => {
    const { doc, deps } = transitionRowsFixture("short");
    const pair = doc.rowTransitions![0]!;
    pair.effect = "Edge Wipe";
    pair.settings = { durationFrames: 24, alignment: "center", angle: 180 };
    const result = compileTimelineV2(doc, deps);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.transitions).toMatchObject([{
      angle: 180, disposition: "cut_insufficient_handles", effectIdentity: { name: "Edge Wipe" },
    }]);
    expect(result.report.diagnostics.find((item) => item.code === "ROW_TRANSITION_CUT_SHORT_HANDLES")?.message)
      .toContain("Edge Wipe");
  });

  it("names the unavailable Edge Wipe setting instead of substituting a transition", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    const pair = doc.rowTransitions![0]!;
    pair.effect = "Edge Wipe";
    pair.settings = { durationFrames: 24, alignment: "center", angle: 45 };
    const result = compileTimelineV2(doc, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.diagnostics[0]?.message).toMatch(/Edge Wipe.*unavailable/i);
  });
});

describe("#88 frozen row-to-row transition compilation", () => {
  it("refuses to plan a wall countdown over a clip whose opening fade has no delivered lead-in", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    // Historical saved intent can lack current qualification; authoring now refuses it.
    doc.rowTransitions!.push({ id: id(201), toRowId: doc.activeDraft.blocks[0]!.id,
      effect: "Cross Dissolve", settings: { durationFrames: 24, alignment: "right" }, state: "active" });
    expect(compileTimelineV2(doc, deps).ok).toBe(false);
    doc.activeDraft.blocks.push({
      type: "visual_only", id: id(320), orderKey: "z0", version: 1,
      payload: { kind: "visual", payloadId: id(321), pictureKind: "wall_of_text", source: { kind: "wall_of_text", text: "Countdown" }, audioPolicy: "mute" },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    });
    const plan = planWallCountdownsV2(doc, deps, 72);
    expect(plan.ok, JSON.stringify(plan)).toBe(false);
  });

  it("plans a wall countdown after a delivered transition using the frozen handles", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    doc.activeDraft.blocks.push({
      type: "visual_only", id: id(300), orderKey: "z0", version: 1,
      payload: { kind: "visual", payloadId: id(301), pictureKind: "wall_of_text", source: { kind: "wall_of_text", text: "Countdown" }, audioPolicy: "mute" },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    });
    const plan = planWallCountdownsV2(doc, deps, 72);
    expect(plan.ok, JSON.stringify(plan)).toBe(true);
    if (!plan.ok) return;
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({ wallRowId: id(300) });
  });

  it("compiles the authored twelve-frame default, edits to the historical 24-frame plan, and restores Cut", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    delete doc.rowTransitions;
    const [from, to] = doc.activeDraft.blocks;
    const pair = { transitionId: id(200), fromRowId: from!.id, toRowId: to!.id,
      expectedFromVersion: from!.version, expectedToVersion: to!.version };
    const session = createRowEditSessionV2(doc, undefined, [], transitionSettingsFor(deps));
    const added = session.apply({ kind: "add_row_transition", ...pair });
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    expect(added.document.rowTransitions).toEqual([{ id: id(200), fromRowId: from!.id, toRowId: to!.id,
      effect: "Cross Dissolve", settings: { durationFrames: 12, alignment: "center" }, state: "active" }]);
    expect(added.document.activeDraft).toEqual(doc.activeDraft);
    const twelve = structuredClone(deps);
    twelve.preparedMedia[0]!.requestedRange.postHandle = { numerator: 1, denominator: 4 };
    twelve.preparedMedia[1]!.requestedRange.preHandle = { numerator: 1, denominator: 4 };
    twelve.preparedMedia[1]!.timeMapping.sourceOrigin = { numerator: 1, denominator: 4 };
    for (const binding of twelve.preparedMedia) binding.verification.decodedFrameCount = 102;
    const compiledDefault = compileTimelineV2(added.document, twelve);
    expect(compiledDefault.ok, JSON.stringify(compiledDefault)).toBe(true);
    if (!compiledDefault.ok) return;
    expect(compiledDefault.manifest.transitions).toMatchObject([{ id: id(200), boundaryFrame: 96,
      startFrame: 90, endFrame: 102, requestedDurationFrames: 12, alignment: "center", disposition: "apply" }]);
    const edit = { kind: "edit_row_transition" as const, ...pair, settings: { durationFrames: 24, alignment: "center" as const } };
    const edited = session.apply(edit);
    expect(edited.ok, JSON.stringify(edited.diagnostics)).toBe(true);
    const compiled = compileTimelineV2(edited.document, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (!compiled.ok) return;
    readTransitionGolden("two-row-24-frame", compiled);
    expect(compiled.manifest.events.map((event) => [event.id, event.recordRange]))
      .toEqual(compiledDefault.manifest.events.map((event) => [event.id, event.recordRange]));
    expect(session.undo().document.rowTransitions).toEqual(added.document.rowTransitions);
    expect(session.redo().document.rowTransitions).toEqual(edited.document.rowTransitions);

    const removed = session.apply({ kind: "remove_row_transition", ...pair });
    expect(removed.ok, JSON.stringify(removed.diagnostics)).toBe(true);
    expect(removed.document.rowTransitions).toBeUndefined();
    expect(removed.document.activeDraft).toEqual(doc.activeDraft);
    const cut = transitionRowsFixture("cut");
    cut.deps.preparedMedia[1]!.verification.decodedFrameCount = 96;
    const plain = compileTimelineV2(removed.document, cut.deps);
    expect(plain.ok, JSON.stringify(plain)).toBe(true);
    if (plain.ok) readTransitionGolden("two-row-cut", plain);
  });

  it("saves a proven short default and refuses explicit overlong or unavailable geometry atomically", () => {
    const { doc, deps } = transitionRowsFixture("short");
    delete doc.rowTransitions;
    const pair = { transitionId: id(200), fromRowId: id(6), toRowId: id(60), expectedFromVersion: 1, expectedToVersion: 1 };
    const add = { kind: "add_row_transition" as const, ...pair };
    const resolver = transitionSettingsFor(deps);
    const added = applyRowEditV2(doc, 0, add, undefined, undefined, [], undefined, resolver);
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    expect(added.document.rowTransitions?.[0]?.settings).toEqual({ durationFrames: 2, alignment: "center" });
    const session = createRowEditSessionV2(added.document, undefined, [], resolver);
    const edit = { kind: "edit_row_transition" as const, ...pair, settings: { durationFrames: 12, alignment: "center" as const } };
    expect(session.apply(edit).ok).toBe(false);
    expect(session.document).toEqual(added.document);
    expect(session.undoDepth).toBe(0);
    deps.occurrenceResolutions[0]!.logicalSourceBounds.endFrame = 121;
    const noFit = applyRowEditV2(doc, 0, add, undefined, undefined, [], undefined, resolver);
    expect(noFit.ok).toBe(false);
    expect(noFit.document).toBe(doc);
    expect(noFit.diagnostics[0]?.message).toContain("No legal");
    deps.document.liveHeadSequence++;
    const stale = applyRowEditV2(doc, 0, add, undefined, undefined, [], undefined, resolver);
    expect(stale.ok).toBe(false);
    expect(stale.document).toBe(doc);
  });

  it("requests real source handles, signs a 24-frame exact native plan and leaves narration unchanged", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    const before = JSON.stringify([doc, deps]);
    const input = { timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults, sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate };
    const needs = resolveMediaRequirementsV2(doc, input);
    expect(needs.ok, JSON.stringify(needs)).toBe(true);
    if (!needs.ok) return;
    expect(needs.requirements.map((item) => [item.requestedRange.preHandle, item.requestedRange.postHandle])).toEqual([
      [{ numerator: 0, denominator: 1 }, { numerator: 1, denominator: 2 }],
      [{ numerator: 1, denominator: 2 }, { numerator: 0, denominator: 1 }],
    ]);
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.report.status).toBe("ready");
    readTransitionGolden("two-row-24-frame", compiled);
    expect(compiled.manifest.transitions).toMatchObject([{ id: id(200), fromRowId: id(6), toRowId: id(60), trackId: "video-root",
      boundaryFrame: 96, requestedDurationFrames: 24, alignment: "center", startFrame: 84, endFrame: 108, disposition: "apply",
      effectIdentity: { category: "simple", name: "Cross Dissolve", resolveBuild: "21.1.1.10" } }]);
    const picture = compiled.manifest.events.filter((event) => event.kind === "primary_visual");
    expect(picture.map((event) => event.recordRange)).toEqual([{ startFrame: 0, endFrame: 96 }, { startFrame: 96, endFrame: 192 }]);
    expect(compiled.manifest.events.filter((event) => event.kind === "narration").map((event) => event.recordRange)).toEqual(picture.map((event) => event.recordRange));
    const again = compileTimelineV2(doc, deps);
    expect(again.ok && again.manifestJson).toBe(compiled.manifestJson);
    expect(again.ok && again.reportJson).toBe(compiled.reportJson);
    expect(JSON.stringify([doc, deps])).toBe(before);

    const missingHandles = structuredClone(deps);
    missingHandles.preparedMedia[0]!.requestedRange.postHandle = { numerator: 0, denominator: 1 };
    missingHandles.preparedMedia[0]!.verification.decodedFrameCount = 96;
    const refused = compileTimelineV2(doc, missingHandles);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.diagnostics[0]?.message).toMatch(/no single delivered video event|handles/i);
  });

  it("publishes a named cut warning only for proven short media and preserves no-pair cuts", () => {
    const short = transitionRowsFixture("short");
    const shortNeeds = resolveMediaRequirementsV2(short.doc, { timing: short.deps.narrationTimingMaps, defaults: short.deps.authoringDefaults,
      sourceDescriptors: short.deps.occurrenceResolutions, frameRate: short.deps.timeline.frameRate });
    expect(shortNeeds.ok, JSON.stringify(shortNeeds)).toBe(true);
    if (shortNeeds.ok) expect(shortNeeds.requirements.every((item) => item.requestedRange.preHandle.numerator === 0 && item.requestedRange.postHandle.numerator === 0)).toBe(true);
    const result = compileTimelineV2(short.doc, short.deps);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.report.status).toBe("ready");
    readTransitionGolden("two-row-short-handles", result);
    expect(result.manifest.transitions).toMatchObject([{ id: id(200), disposition: "cut_insufficient_handles", boundaryFrame: 96, requestedDurationFrames: 24 }]);
    expect(result.report.diagnostics.filter((item) => item.code === "ROW_TRANSITION_CUT_SHORT_HANDLES")).toMatchObject([
      { severity: "warning", entity: { kind: "row_transition", id: id(200) } },
    ]);
    expect(result.report.diagnostics.find((item) => item.code === "ROW_TRANSITION_CUT_SHORT_HANDLES")?.message).toContain(`${id(6)} -> ${id(60)}`);

    const cut = transitionRowsFixture("cut");
    cut.deps.preparedMedia[0]!.requestedRange.postHandle = { numerator: 0, denominator: 1 };
    cut.deps.preparedMedia[0]!.verification.decodedFrameCount = 96;
    cut.deps.preparedMedia[1]!.requestedRange.preHandle = { numerator: 0, denominator: 1 };
    cut.deps.preparedMedia[1]!.verification.decodedFrameCount = 96;
    const plain = compileTimelineV2(cut.doc, cut.deps);
    expect(plain.ok, JSON.stringify(plain)).toBe(true);
    if (!plain.ok) return;
    readTransitionGolden("two-row-cut", plain);
    expect(plain.manifest.transitions).toBeUndefined();
    expect(plain.report.diagnostics.some((item) => item.code === "ROW_TRANSITION_CUT_SHORT_HANDLES")).toBe(false);
  });

  it("prefills each explicit Apply action from its boundary type while leaving a new cut plain", () => {
    const { doc } = transitionRowsFixture("cut");
    const [first, second] = doc.activeDraft.blocks as NarrationBlockV2[];
    const project = projectTransitionsV2({
      entries: [{ id: cross, startingDurationFrames: 12 }, { id: wipe, startingDurationFrames: 24 }],
      defaults: { presenterToBroll: cross, brollToPresenter: wipe, brollToBroll: cross },
    });
    const prefill = () => transitionPrefillV2(project, rowTransitionDefaultV2(doc, first!.id, second!.id));
    expect(prefill()).toEqual(project.entries[0]);
    const outgoing = first!.primaryVisualSequence!.slots[0]!;
    const incoming = second!.primaryVisualSequence!.slots[0]!;
    if (outgoing.kind !== "content" || incoming.kind !== "content") throw new Error("Expected two picture slots.");
    const original = outgoing.payload;
    outgoing.payload = { kind: "on_camera", presenterChoiceId: null };
    expect(rowTransitionDefaultV2(doc, first!.id, second!.id)).toBe("presenterToBroll");
    expect(prefill()).toEqual(project.entries[0]);
    outgoing.payload = original;
    incoming.payload = { kind: "on_camera", presenterChoiceId: null };
    expect(prefill()).toEqual(project.entries[1]);
    expect(doc.rowTransitions).toBeUndefined();
    expect(transitionPrefillV2(projectTransitionsV2(undefined), "brollToBroll")).toBeNull();
  });

  it("builds a clean cut and reports the authored boundary when Resolve inventory confirms an effect is missing", () => {
    const { doc, deps } = transitionRowsFixture("short");
    deps.missingResolveTransitions = ["Cross Dissolve"];
    const original = structuredClone(doc);
    const result = compileTimelineV2(doc, deps);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(doc).toEqual(original);
    expect(result.manifest.transitions).toBeUndefined();
    expect(result.report.status).toBe("ready");
    expect(result.report.diagnostics).toContainEqual(expect.objectContaining({
      code: "ROW_TRANSITION_CUT_MISSING_EFFECT", severity: "warning",
      entity: { kind: "row_transition", id: id(200), path: `rowTransitions/${id(200)}` },
      message: `Cross Dissolve (${id(6)} -> ${id(60)}): missing from this computer's last Resolve check. Built as Cut.`,
    }));
    expect(result.report.diagnostics.some(item => item.code === "ROW_TRANSITION_CUT_SHORT_HANDLES")).toBe(false);
  });

  it("keeps the named overlong cut at the first boundary without changing event ranges", () => {
    const { doc, deps } = transitionRowsFixture("short");
    const ordinary = compileTimelineV2(doc, deps);
    doc.rowTransitions![0]!.settings = { durationFrames: 200 };
    const overlong = compileTimelineV2(doc, deps);
    expect(ordinary.ok && overlong.ok, JSON.stringify(overlong)).toBe(true);
    if (!ordinary.ok || !overlong.ok) return;
    expect(overlong.report.status).toBe("ready");
    expect(overlong.manifest.events).toEqual(ordinary.manifest.events);
    expect(overlong.manifest.transitions).toMatchObject([{ id: id(200), disposition: "cut_insufficient_handles",
      boundaryFrame: 96, startFrame: 0, endFrame: 196, requestedDurationFrames: 200, alignment: "center" }]);
    readTransitionGolden("two-row-overlong-cut", overlong);
  });

  it("refuses ambiguous effect identity and unknown boundary geometry, warns for missing music", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    doc.rowTransitions![0]!.effect = "Fusion Cross Dissolve";
    expect(compileTimelineV2(doc, deps).ok).toBe(false);
    doc.rowTransitions![0]!.effect = "Cross Dissolve";
    doc.rowAudioSpans = [{ id: id(201), startRowId: id(6), endRowId: id(60), source: { mediaReferenceId: id(8), artifactId: id(204), artifactVersion: 1, contentHash: digest("audio") }, settings: {} }];
    const audio = compileTimelineV2(doc, deps);
    expect(audio.ok, JSON.stringify(audio)).toBe(true);
    if (audio.ok) expect(audio.report.diagnostics.map((item) => item.code)).toContain("MUSIC_FILE_MISSING");
    delete doc.rowAudioSpans;
    deps.occurrenceResolutions[1]!.sourceFrameMap.packageFrameZeroLogicalFrame = 5;
    expect(resolveMediaRequirementsV2(doc, { timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults, sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate }).ok).toBe(false);
  });
});

describe("#817 parked transition pairs", () => {
  it("keeps an intact saved pair out of Draft requirements and restores its original plan", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    const slate = intentionalSlateBlock(1000);
    slate.orderKey = "z0";
    doc.activeDraft.blocks.push(slate);
    const [from, to] = doc.activeDraft.blocks;
    const original = compileTimelineV2(doc, deps);
    expect(original.ok, JSON.stringify(original)).toBe(true);
    const parked = applyRowEditV2(doc, 0, {
      kind: "stash_rows", rowIds: [from!.id, to!.id], bundleId: id(2032),
    });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    if (!parked.ok || !original.ok) throw new Error("Invalid fixture");
    const saved = JSON.parse(JSON.stringify(parked.document)) as ScriptDocumentV2;
    expect(validateScriptDocumentV2(saved).valid).toBe(true);
    expect(saved.rowTransitions).toEqual(doc.rowTransitions);
    expect(saved.stash?.[0]?.rows.map((row) => row.id)).toEqual([from!.id, to!.id]);

    const baseline = visualOnlyDocument(structuredClone(slate));
    const draftDeps = visualOnlyDependencies();
    const media = (value: ScriptDocumentV2) => resolveMediaRequirementsV2(value, {
      timing: draftDeps.narrationTimingMaps, defaults: draftDeps.authoringDefaults,
      sourceDescriptors: draftDeps.occurrenceResolutions, frameRate: draftDeps.timeline.frameRate,
    });
    const expectedNeeds = media(baseline);
    expect(expectedNeeds.ok).toBe(true);
    expect(media(saved)).toEqual(expectedNeeds);
    const expected = compileTimelineV2(baseline, draftDeps);
    const compiled = compileTimelineV2(saved, draftDeps);
    expect(expected.ok, JSON.stringify(expected)).toBe(true);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (!expected.ok || !compiled.ok) throw new Error("Draft failed to compile");
    expect(compiled.manifestJson).toBe(expected.manifestJson);
    expect(compiled.reportJson).toBe(expected.reportJson);
    expect(compiled.manifest.transitions).toBeUndefined();

    const restored = applyRowEditV2(saved, saved.rowEditRevision ?? 0, {
      kind: "restore_stash", bundleId: id(2032),
      destination: { sectionId: null, afterRowId: null, beforeRowId: slate.id },
    });
    expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);
    expect(restored.document.rowTransitions).toEqual(doc.rowTransitions);
    const rebuilt = compileTimelineV2(restored.document, deps);
    expect(rebuilt.ok, JSON.stringify(rebuilt)).toBe(true);
    if (rebuilt.ok) expect(rebuilt.manifest.transitions).toEqual(original.manifest.transitions);
  });

  it("keeps a split pair in review and refuses an invalid active pair", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    const [from] = doc.activeDraft.blocks;
    const split = applyRowEditV2(doc, 0, {
      kind: "stash_rows", rowIds: [from!.id], bundleId: id(2033),
    });
    expect(split.ok, JSON.stringify(split.diagnostics)).toBe(true);
    expect(split.document.rowTransitions?.[0]?.state).toBe("needs_review");
    const invalid = structuredClone(split.document);
    invalid.rowTransitions![0]!.state = "active";
    expect(validateScriptDocumentV2(invalid).valid).toBe(false);
    const rejected = compileTimelineV2(invalid, deps);
    expect(rejected.ok).toBe(false);
    if (rejected.ok) throw new Error("Invalid active pair compiled");
    expect(rejected.diagnostics.some((diagnostic) => diagnostic.code === "ROW_REFERENCE_INVALID")).toBe(true);
  });
});

describe("#590 transition dividers", () => {
  it("emits the ordinary exact picture transition and a marker at the section cut", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    const ordinary = compileTimelineV2(doc, deps);
    expect(ordinary.ok, JSON.stringify(ordinary)).toBe(true);
    if (!ordinary.ok) return;

    const heading = { type: "section" as const, id: id(201), title: "Act two", orderKey: "section-2", version: 1 };
    doc.activeDraft.blocks.splice(1, 0, heading);
    const [from, , to] = doc.activeDraft.blocks;
    delete doc.rowTransitions;
    const pair = { transitionId: id(200), fromRowId: from!.id, toRowId: to!.id,
      expectedFromVersion: from!.version, expectedToVersion: to!.version };
    const session = createRowEditSessionV2(doc, undefined, [], transitionSettingsFor(deps));
    const added = session.apply({ kind: "add_row_transition", ...pair });
    expect(added.ok, JSON.stringify(added.diagnostics)).toBe(true);
    expect(added.document.rowTransitions?.[0]?.settings).toEqual({ durationFrames: 12, alignment: "center" });
    const authored = session.apply({ kind: "edit_row_transition", ...pair, settings: { durationFrames: 24, alignment: "center" } });
    expect(authored.ok, JSON.stringify(authored.diagnostics)).toBe(true);
    if (!authored.ok) return;
    const needs = { timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults,
      sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate };
    const section = compileTimelineV2(authored.document, deps);
    expect(resolveMediaRequirementsV2(authored.document, needs).ok).toBe(true);
    expect(section.ok, JSON.stringify(section)).toBe(true);
    if (!section.ok) return;

    expect(section.report.status).toBe("ready");
    expect(section.manifest.transitions).toEqual(ordinary.manifest.transitions);
    expect(section.manifest.events.filter((event) => event.kind !== "script_marker")).toEqual(ordinary.manifest.events);
    expect(section.manifest.events.filter((event) => event.kind === "script_marker")).toMatchObject([
      { recordRange: { startFrame: 96, endFrame: 97 }, marker: { supportingItemId: heading.id, text: heading.title } },
    ]);
    readTransitionGolden("two-row-24-frame", section);
  });

  it("signs a qualified frame-zero fade and refuses unsupported opening placements", () => {
    const { doc, deps } = transitionRowsFixture("apply");
    const fade = { id: id(201), toRowId: doc.activeDraft.blocks[0]!.id, effect: "Cross Dissolve",
      settings: { durationFrames: 24, alignment: "right" }, state: "active" as const };
    const ordinary = compileTimelineV2(doc, deps);
    expect(ordinary.ok).toBe(true);
    if (!ordinary.ok) return;

    const first = doc.activeDraft.blocks[0]!;
    const add = { kind: "add_row_transition" as const, transitionId: fade.id, toRowId: first.id, expectedToVersion: first.version };
    const unavailable = applyRowEditV2(doc, doc.rowEditRevision ?? 0, add, undefined, undefined, [], undefined, transitionSettingsFor(deps));
    expect(unavailable.ok).toBe(false);
    expect(unavailable.document).toBe(doc);
    // Exercise historical opening intent separately from the now-qualified authoring route.
    const transitions = doc.rowTransitions;
    if (!transitions) throw new Error("fixture requires the historical two-row transition");
    transitions.push(fade);
    const needs = { timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults,
      sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate };
    expect(resolveMediaRequirementsV2(doc, needs).ok).toBe(true);
    const noHandle = compileTimelineV2(doc, deps);
    expect(noHandle.ok).toBe(false);
    if (!noHandle.ok) expect(noHandle.diagnostics[0]?.message).toContain("delivered source handle");

    for (const [settings, message] of [
      [{ durationFrames: 23 }, /supported even frame count/],
      [{ durationFrames: 24, alignment: "center" }, /must extend right from frame zero/],
      [{ durationFrames: 98 }, /cover the full opening fade/],
      [{ durationFrames: 12 }, /support 24 frames at 24 fps/],
    ] as const) {
      transitions[1] = { ...fade, settings };
      const result = compileTimelineV2(doc, deps);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.diagnostics[0]?.message).toMatch(message);
    }

    for (const intent of [{ ...fade, state: "needs_review" as const }, { ...fade, effect: "cut" }]) {
      transitions[1] = intent;
      const result = compileTimelineV2(doc, deps);
      expect(result.ok && result.manifest.transitions).toEqual(ordinary.manifest.transitions);
    }

    transitions[1] = fade;
    const slot = (doc.activeDraft.blocks[0] as NarrationBlockV2).primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("fixture requires video");
    slot.payload.sourceUsage = { sourceInFrame: 24 };
    const descriptor = deps.occurrenceResolutions[0]!;
    const binding = deps.preparedMedia[0]!;
    const rate = deps.timeline.frameRate;
    descriptor.occurrenceSourceInFrame = 24;
    descriptor.logicalSourceBounds.frameRate = rate;
    descriptor.sourceFrameMap.decodedPackageFrameRate = rate;
    binding.mode = "verified_reuse";
    delete binding.derivation;
    binding.requestedRange.sourceInFrame = 24;
    binding.timeMapping.sourceRate = rate;
    binding.timeMapping.sourceFrameMap = descriptor.sourceFrameMap;
    Object.assign(binding.verification, {
      decodedFrameCount: descriptor.sourceFrameMap.decodedPackageFrameCount,
      videoTimeBase: descriptor.sourceFrameMap.packageVideoTimeBase,
      deliveredHash: descriptor.sourceSnapshot.contentHash,
      probeHash: descriptor.sourceSnapshot.probeHash,
    });
    transitions.pop();
    const authored = applyRowEditV2(doc, doc.rowEditRevision ?? 0, add, undefined, undefined, [], undefined, transitionSettingsFor(deps));
    expect(authored.ok, JSON.stringify(authored.diagnostics)).toBe(true);
    expect(authored.document.rowTransitions?.at(-1)).toEqual(fade);
    doc.rowTransitions = authored.document.rowTransitions!;
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (!compiled.ok) return;
    const opening = compiled.manifest.transitions?.find((plan) => plan.id === fade.id);
    expect(opening).toMatchObject({ boundaryFrame: 0, startFrame: 0, endFrame: 24, disposition: "apply", alignment: "right" });
    expect(opening).not.toHaveProperty("fromRowId");
    expect(opening).not.toHaveProperty("outgoingEventId");

    deps.narrationTimingMaps[0]!.audio!.durationSamples = 60_000;
    const overlapping = resolveMediaRequirementsV2(doc, needs);
    expect(overlapping.ok).toBe(false);
    if (!overlapping.ok) expect(overlapping.diagnostics[0]?.message).toContain("too close to the next transition");
  });
});

describe("pure v2 compiler", () => {
  it("reports one preparation per shared binding and keeps both occurrences", () => {
    const { doc, deps } = sharedPreparationFixture();
    readFrozenInput("issue531-shared-preparation", doc, deps);
    const result = compileTimelineV2(doc, deps);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;

    expect(result.manifest.preparationBindings).toHaveLength(1);
    expect(result.manifest.events.filter((event) => event.kind === "primary_visual" || event.kind === "overlay_visual")).toHaveLength(2);
    expect(result.manifest.sources.filter((source) => "mediaReferenceId" in source)).toHaveLength(1);
    expect(result.report.mediaPreparation.requirements).toHaveLength(1);
    expect(result.report.sourceSufficiency).toHaveLength(2);
    expect(result.report.eventResults).toHaveLength(3);
    readGolden("issue531-shared-preparation.manifest", result.manifestJson);
    readGolden("issue531-shared-preparation.report", result.reportJson);
  });

  it("blocks shared preparation requirements when an occurrence conflicts with the source identity", () => {
    const { doc, deps } = sharedPreparationFixture();
    deps.occurrenceResolutions[1]!.sourceSnapshot.snapshotId = id(200);

    const result = compileTimelineV2(doc, deps);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;

    expect(result.report.status).toBe("blocked");
    expect(result.report.readiness.preview).toBe("blocked");
    expect(result.report.diagnostics.map((item) => item.code)).toContain("PREPARATION_HASH_MISMATCH");
    expect(result.report.mediaPreparation.requirements).toHaveLength(1);
    expect(result.report.mediaPreparation.requirements[0]?.status).toBe("blocked");
    expect(result.report.sourceSufficiency).toHaveLength(2);
  });

  it("excludes a real parked narration, footage and word citation from output and requirements until restored", () => {
    const authored = document();
    const row = authored.activeDraft.blocks[0] as NarrationBlockV2;
    const slate = intentionalSlateBlock(1000);
    slate.orderKey = "z0";
    authored.activeDraft.blocks.push(slate);
    const word = row.tokens[0]!;
    const attachment = { kind: "word" as const, anchor: { blockId: row.id,
      tokenId: word.id, quotedWord: word.value, affinity: "before" as const, anchorVersion: 1 } };
    const citation: SupportingItemV2 = { id: id(2030), version: 1, orderKey: "citation",
      role: "citation", content: "Keep original Research evidence", placement: { kind: "point", anchor: attachment },
      displayAttachment: attachment };
    authored.activeDraft.supportingItems.push(citation);
    const parkedResult = applyRowEditV2(authored, 0, {
      kind: "stash_rows", rowIds: [row.id], bundleId: id(2031),
    });
    expect(parkedResult.ok, JSON.stringify(parkedResult.diagnostics)).toBe(true);
    if (!parkedResult.ok) return;
    const parked = parkedResult.document;
    expect(parked.stash?.[0]?.rows).toEqual([row]);
    expect(parked.stash?.[0]?.supportingItems).toEqual([citation]);
    expect(parked.activeDraft.blocks).toEqual([slate]);

    const baseline = visualOnlyDocument(structuredClone(slate));
    const deps = visualOnlyDependencies();
    deps.compiler.reportCitationText = "report-citation-text/v1";
    const media = (doc: ScriptDocumentV2, input: CompilerDependenciesV2) => resolveMediaRequirementsV2(doc, {
      timing: input.narrationTimingMaps, defaults: input.authoringDefaults,
      sourceDescriptors: input.occurrenceResolutions, frameRate: input.timeline.frameRate,
    });
    const expected = compileTimelineV2(baseline, deps);
    const expectedNeeds = media(baseline, deps);
    const compiled = compileTimelineV2(parked, deps);
    const needs = media(parked, deps);
    expect(expected.ok, JSON.stringify(expected)).toBe(true);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    expect(needs).toEqual(expectedNeeds);
    if (!expected.ok || !compiled.ok || !needs.ok) return;
    expect(needs.requirements).toEqual([]);
    expect(compiled.manifestJson).toBe(expected.manifestJson);
    expect(compiled.reportJson).toBe(expected.reportJson);
    expect(JSON.stringify(compiled)).not.toContain(row.id);
    expect(JSON.stringify(compiled)).not.toContain(citation.content);

    // Change only saved typed contents and footage; even source needs stay byte-identical.
    const revised = structuredClone(parked);
    const saved = revised.stash?.[0]?.rows[0];
    if (!saved || saved.type !== "narration") throw new Error("Missing parked typed row");
    saved.text = "world";
    saved.tokens[0]!.value = "world";
    const slot = saved.primaryVisualSequence?.slots[0];
    if (!slot || slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing saved footage");
    slot.payload.source = { kind: "media_reference", mediaReferenceId: id(2032) };
    slot.payload.framingPolicy = "cover";
    revised.stash![0]!.supportingItems[0]!.content = "Different saved evidence";
    expect(validateScriptDocumentV2(revised).valid).toBe(true);
    const afterSavedEdit = compileTimelineV2(revised, deps);
    expect(afterSavedEdit.ok, JSON.stringify(afterSavedEdit)).toBe(true);
    if (afterSavedEdit.ok) {
      expect(afterSavedEdit.manifestJson).toBe(expected.manifestJson);
      expect(afterSavedEdit.reportJson).toBe(expected.reportJson);
    }
    expect(media(revised, deps)).toEqual(expectedNeeds);

    // Restore the original typed row to a *new* gap, after the active slate.
    const restoredResult = applyRowEditV2(parked, parked.rowEditRevision ?? 0, {
      kind: "restore_stash", bundleId: id(2031),
      destination: { sectionId: null, afterRowId: slate.id, beforeRowId: null },
    });
    expect(restoredResult.ok, JSON.stringify(restoredResult.diagnostics)).toBe(true);
    if (!restoredResult.ok) return;
    expect(restoredResult.document.activeDraft.supportingItems).toEqual([citation]);
    expect(restoredResult.document.activeDraft.blocks.map((item) => item.id)).toEqual([slate.id, row.id]);
    const restoredDeps = dependencies();
    restoredDeps.compiler.reportCitationText = "report-citation-text/v1";
    const restored = compileTimelineV2(restoredResult.document, restoredDeps);
    const restoredNeeds = media(restoredResult.document, restoredDeps);
    expect(restored.ok, JSON.stringify(restored)).toBe(true);
    expect(restoredNeeds.ok, JSON.stringify(restoredNeeds)).toBe(true);
    if (restored.ok && restoredNeeds.ok) {
      expect(restored.manifestJson).not.toBe(expected.manifestJson);
      // With citation text retained, the restored citation appears only once it is back in the active draft.
      expect(restored.reportJson).toContain(citation.content);
      expect(restored.report.itemResults.map((item) => ("content" in item ? item.content : undefined)))
        .toEqual([citation.content]);
      expect(restored.manifest.events.some((event) => event.kind === "narration")).toBe(true);
      expect(restored.manifest.events.some((event) => event.kind === "primary_visual")).toBe(true);
      expect(restoredNeeds.requirements.some((item) => item.payloadId === id(17))).toBe(true);
    }
  });

  it("refuses Ideas in the frozen contract and emits only active Draft content, never an excluded promoted note", () => {
    const original = document();
    const deps = dependencies();
    const baseline = compileTimelineV2(original, deps);
    expect(baseline.ok, JSON.stringify(baseline)).toBe(true);
    const mediaInput = { timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults,
      sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate };
    const baselineNeeds = resolveMediaRequirementsV2(original, mediaInput);
    expect(baselineNeeds.ok, JSON.stringify(baselineNeeds)).toBe(true);
    if (!baseline.ok || !baselineNeeds.ok) return;

    const ideaText = "UNPROMOTED_IDEA_NEVER_COMPILED";
    const sidecar = { schemaVersion: "stt-idea-outline/v1", documentId: original.id,
      items: [{ id: id(200), parentId: null, orderKey: "a", text: ideaText,
        state: "open", linkedDraftBlockIds: [], collapsed: false, version: 1 }] };
    const invalid = { ...original, ideaOutline: sidecar.items };
    expect(validateScriptDocumentV2(invalid).valid).toBe(false);
    expect(compileTimelineV2(invalid, deps).ok).toBe(false);
    expect(resolveMediaRequirementsV2(invalid, mediaInput).ok).toBe(false);

    // A deliberately promoted Idea becomes a Draft note, not a narration/media row.
    const promoted = structuredClone(original);
    const noteId = id(201);
    promoted.activeDraft.blocks.push({ type: "note_draft", id: noteId, orderKey: "a1",
      text: sidecar.items[0]!.text, state: "excluded", version: 1 });
    expect(validateScriptDocumentV2(promoted).valid).toBe(true);
    expect(promoted.ideaOutline).toEqual([]);
    const compiled = compileTimelineV2(promoted, deps);
    const needs = resolveMediaRequirementsV2(promoted, mediaInput);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    expect(needs.ok, JSON.stringify(needs)).toBe(true);
    if (compiled.ok && needs.ok) {
      expect(compiled.manifestJson).toBe(baseline.manifestJson);
      expect(compiled.reportJson).toBe(baseline.reportJson);
      expect(needs).toEqual(baselineNeeds);
      expect(compiled.manifestJson).not.toContain(ideaText);
      expect(compiled.manifestJson).not.toContain(noteId);
    }
    expect(JSON.stringify(original)).not.toContain(ideaText);
  });

  it("ignores parked saved rows, section order and historical origins when compiling active Draft", () => {
    const original = document();
    const deps = dependencies();
    const baseline = compileTimelineV2(original, deps);
    expect(baseline.ok, JSON.stringify(baseline)).toBe(true);
    if (!baseline.ok) return;
    const parked = structuredClone(original);
    parked.stash = [{ id: id(2010), rows: [
      { type: "note_draft", id: id(2011), orderKey: "parked", text: "Do not build this saved narration", state: "excluded", version: 1 },
      { type: "note_draft", id: id(2012), orderKey: "parked-2", text: "Nor this later saved row", state: "excluded", version: 1 },
    ], supportingItems: [] }];
    parked.stashSections = [{ id: id(2013), title: "Saved planning", rowIds: [] }];
    parked.stashOutline = [
      { rowId: id(2012), kind: "row", parentRowId: null, sectionId: null },
      { rowId: id(2011), kind: "row", parentRowId: null, sectionId: id(2013) },
    ];
    const activeRow = parked.activeDraft.blocks[0];
    if (activeRow?.type !== "narration") throw new Error("Expected a narrated active row");
    activeRow.stashOrigin = {
      kind: "note", parentRowId: null, sectionId: null, afterSiblingRowId: id(2012), beforeSiblingRowId: null,
      precedingSiblingRowIds: [id(2012)], followingSiblingRowIds: [], returnEligible: true,
    };
    expect(validateScriptDocumentV2(parked).valid).toBe(true);
    const compiled = compileTimelineV2(parked, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.manifestJson).toBe(baseline.manifestJson);
    expect(compiled.reportJson).toBe(baseline.reportJson);

    parked.stashOutline.reverse();
    const firstSaved = parked.stash[0]!.rows[0];
    if (firstSaved?.type !== "note_draft") throw new Error("Expected a saved note draft");
    firstSaved.text = "Entirely different parked text";
    const reshuffled = compileTimelineV2(parked, deps);
    expect(reshuffled.ok, JSON.stringify(reshuffled)).toBe(true);
    if (reshuffled.ok) {
      expect(reshuffled.manifestJson).toBe(baseline.manifestJson);
      expect(reshuffled.reportJson).toBe(baseline.reportJson);
    }
  });

  it("compiles a synthetic derived source to byte-stable canonical artifacts", () => {
    const doc = document();
    const deps = dependencies();
    const before = JSON.stringify([doc, deps]);
    readFrozenInput("flat", doc, deps);
    const first = compileTimelineV2(doc, deps);
    const second = compileTimelineV2(doc, deps);
    expect(first.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.manifestJson).toBe(second.manifestJson);
    expect(first.reportJson).toBe(second.reportJson);
    expect(JSON.stringify([doc, deps])).toBe(before);
    readGolden("flat.manifest", first.manifestJson);
    readGolden("flat.report", first.reportJson);
    expect(first.manifest.events.map((event) => event.kind)).toEqual(["primary_visual", "narration"]);
    expect(first.manifest.timeline.durationFrames).toBe(96);
    expect(first.report.status).toBe("ready");
  });

  for (const scenario of [
    { name: "long pause", previousEnd: { numerator: 3, denominator: 2 }, cutFrame: 45 },
    { name: "short pause", previousEnd: { numerator: 47, denominator: 24 }, cutFrame: 47 },
    { name: "sub-frame pause", previousEnd: { numerator: 199, denominator: 100 }, cutFrame: 48 },
    { name: "connected speech", previousEnd: { numerator: 2, denominator: 1 }, cutFrame: 48 },
    { name: "missing previous audible end", previousEnd: undefined, cutFrame: 48 },
  ] as const) {
    it(`places a sequential visual cut correctly for a ${scenario.name}`, () => {
      const { doc, deps, incomingSlotId, presenterSlotId } = sequentialSpeechCutFixture(scenario.previousEnd);
      const compiled = compileTimelineV2(doc, deps);
      expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
      if (!compiled.ok) return;

      const outgoing = compiled.manifest.events.find((event) => event.provenance.slotId === id(16));
      const incoming = compiled.manifest.events.find((event) => event.provenance.slotId === incomingSlotId);
      const presenter = compiled.manifest.events.find((event) => event.provenance.slotId === presenterSlotId);
      expect(outgoing?.recordRange).toEqual({ startFrame: 0, endFrame: scenario.cutFrame });
      expect(incoming?.recordRange.startFrame).toBe(scenario.cutFrame);
      expect(presenter?.recordRange).toEqual({ startFrame: 72, endFrame: 96 });

      const wordTimingWarnings = compiled.report.diagnostics.filter((item) => item.code === "WORD_TIMING_REQUIRED");
      if (scenario.cutFrame === 48) {
        expect(wordTimingWarnings).toHaveLength(1);
        expect(wordTimingWarnings[0]).toMatchObject({ severity: "warning", entity: { id: incomingSlotId } });
      } else {
        expect(wordTimingWarnings).toHaveLength(0);
      }
    });
  }

  it.each([
    { startSample: 72_000, audioMatches: true, frame: 45 },
    { startSample: 94_400, audioMatches: true, frame: 48 },
    { startSample: 72_000, audioMatches: false, frame: 48 },
  ])("uses only a bound and frame-aligned quiet window ($frame)", ({ startSample, audioMatches, frame }) => {
    const { doc, deps, incomingSlotId } = sequentialSpeechCutFixture();
    const map = deps.narrationTimingMaps[0]!;
    const { sampleRate, channels, durationSamples } = map.audio!;
    deps.narrationQuietGapEvidence = [{
      schemaVersion: "vera-speech-gaps/v1", method: "pcm_quiet_windows_between_onsets/v1",
      blockId: map.blockId, timingHash: map.timingHash, audioHash: audioMatches ? map.audioHash : digest("wrong audio"),
      audio: { sampleRate, channels, durationSamples },
      parameters: { analysisWindowMs: 5, analysisHopMs: 1, quietThresholdDbfs: -42, minimumQuietDurationMs: 30 },
      tokenPairs: [{
        beforeTokenId: map.tokens[0].tokenId, afterTokenId: map.tokens[1]!.tokenId,
        onsetWindow: { startSample: 0, endSample: 96_000 },
        quietWindow: { startSample, endSample: 96_000, durationSamples: 96_000 - startSample },
        gapDurationSamples: 96_000 - startSample, status: "detected", reason: "unique_terminal_quiet_run",
      }],
    }];
    const result = compileTimelineV2(doc, deps);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.report.status).toBe("ready");
    expect(result.manifest.events.find((event) => event.provenance.slotId === incomingSlotId)?.recordRange.startFrame).toBe(frame);
    expect(result.report.diagnostics.some((item) => item.code === "WORD_TIMING_REQUIRED")).toBe(frame === 48);
  });

  it("keeps a measured cut after the previous end plus its uncertainty", () => {
    const { doc, deps, incomingSlotId } = sequentialSpeechCutFixture({ numerator: 47, denominator: 24 });
    const map = deps.narrationTimingMaps[0]!;
    deps.narrationBoundaryEvidence = [{
      schemaVersion: "narration-boundary-evidence/v1", blockId: map.blockId, blockRevision: map.blockRevision,
      textHash: map.textHash, tokenizationVersion: "script-document/v2-frozen-tokens", narrationAssetId: map.narrationAssetId,
      audioHash: map.audioHash, timingHash: map.timingHash, alignmentVersion: map.alignmentVersion, audio: map.audio!,
      tokens: map.tokens.map((token) => ({ tokenId: token.tokenId, startOffset: token.startOffset, endOffset: token.endOffset,
        quotedText: token.quotedText, onset: token.startTime, ...(token.audibleEnd ? { audibleEnd: token.audibleEnd } : {}) })),
      verification: { method: "measured_audio_boundaries/v1", algorithm: { id: "vera-polly-marks-energy-ends", version: "3", parametersHash: digest("{}\n"), parameters: {} },
        measurementArtifactLocator: "Measurements/test.json", measurementArtifactHash: digest("artifact"), onsetBasis: "provider_word_marks_lag_verified",
        onsetUncertainty: { numerator: 0, denominator: 1 }, audibleEndUncertainty: { numerator: 1, denominator: 48 } },
    }];
    deps.narrationTimingMaps = [];
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (compiled.ok) {
      expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
      expect(compiled.manifest.events.find((event) => event.provenance.slotId === incomingSlotId)?.recordRange.startFrame).toBe(48);
    }
  });

  it("cuts a visual root after a cutaway return without moving the presenter span", () => {
    const { doc, deps, incomingSlotId } = sequentialSpeechCutFixture({ numerator: 3, denominator: 2 });
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const sequence = row.primaryVisualSequence!;
    const root = sequence.slots[0]!;
    const incoming = sequence.slots.find((slot) => slot.id === incomingSlotId)!;
    if (root.kind !== "content" || incoming.kind !== "content") throw new Error("fixture requires visual roots");

    const text = "alpha beta gamma delta";
    const tokens = [
      { id: id(40), value: "alpha", startOffset: 0, endOffset: 5 },
      { id: id(41), value: "beta", startOffset: 6, endOffset: 10 },
      { id: id(42), value: "gamma", startOffset: 11, endOffset: 16 },
      { id: id(43), value: "delta", startOffset: 17, endOffset: 22 },
    ];
    row.text = text;
    row.tokens = tokens;
    const timing = deps.narrationTimingMaps[0]!;
    timing.textHash = digest(text);
    timing.timingHash = digest("issue 601 cutaway return timing");
    timing.audio!.timingHash = timing.timingHash;
    timing.audio!.durationSamples = 240_000;
    timing.tokens = [
      { tokenId: id(40), startOffset: 0, endOffset: 5, quotedText: "alpha", startTime: { numerator: 0, denominator: 1 }, endBasis: "next_word_derived" },
      { tokenId: id(41), startOffset: 6, endOffset: 10, quotedText: "beta", startTime: { numerator: 2, denominator: 1 }, endBasis: "next_word_derived" },
      { tokenId: id(42), startOffset: 11, endOffset: 16, quotedText: "gamma", startTime: { numerator: 3, denominator: 1 }, audibleEnd: { numerator: 7, denominator: 2 }, endBasis: "evidenced_audible_end" },
      { tokenId: id(43), startOffset: 17, endOffset: 22, quotedText: "delta", startTime: { numerator: 9, denominator: 2 }, endBasis: "unknown" },
    ];
    deps.document.textHash = timing.textHash;
    const childSlotId = id(21);
    const returnSlotId = id(22);
    sequence.slots = [
      root,
      {
        id: childSlotId, kind: "content", relation: { kind: "cutaway", parentSlotId: root.id },
        boundaryBefore: { kind: "spoken_word", anchor: { blockId: row.id, tokenId: id(41), affinity: "before", quotedWord: "beta", anchorVersion: row.version } },
        payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
      },
      { id: returnSlotId, kind: "return", parentSlotId: root.id,
        inpoint: { blockId: row.id, tokenId: id(42), affinity: "before", quotedWord: "gamma", anchorVersion: row.version }, version: 1 },
      { ...incoming, boundaryBefore: { kind: "spoken_word", anchor: { blockId: row.id, tokenId: id(43), affinity: "before", quotedWord: "delta", anchorVersion: row.version } } },
    ];
    deps.tracks.find((track) => track.id === "placeholder")!.index = 3;
    deps.tracks.find((track) => track.id === "presenter")!.index = 4;
    deps.tracks.find((track) => track.id === "markers")!.index = 5;
    deps.tracks.push({ id: "video-child", kind: "video", index: 2, name: "Child" });
    deps.roles.childTrackIds = ["video-child"];

    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (compiled.ok) {
      const rootEvent = compiled.manifest.events.find((event) => event.provenance.slotId === root.id)!;
      const presenter = compiled.manifest.events.find((event) => event.provenance.slotId === childSlotId)!;
      const incomingEvent = compiled.manifest.events.find((event) => event.provenance.slotId === incomingSlotId)!;
      expect(rootEvent.recordRange).toEqual({ startFrame: 0, endFrame: 105 });
      expect(presenter.recordRange).toEqual({ startFrame: 48, endFrame: 72 });
      expect(incomingEvent.recordRange).toEqual({ startFrame: 105, endFrame: 120 });
      expect(compiled.manifest.composition.returns).toEqual([{ returnSlotId, rootEventId: rootEvent.eventId, recordFrame: 72, emitsNewSourceEvent: false }]);
      expect(compiled.manifest.visualSequenceResolutions.find((item) => item.slotId === incomingSlotId)?.boundaryDelta).toEqual({ numerator: -1, denominator: 8 });
    }
  });

  it("keeps the incoming onset with a warning when word-end uncertainty reaches it", () => {
    const { doc, deps, incomingSlotId } = sequentialSpeechCutFixture({ numerator: 47, denominator: 24 });
    const map = deps.narrationTimingMaps[0]!;
    deps.narrationBoundaryEvidence = [{
      schemaVersion: "narration-boundary-evidence/v1", blockId: map.blockId, blockRevision: map.blockRevision,
      textHash: map.textHash, tokenizationVersion: "script-document/v2-frozen-tokens", narrationAssetId: map.narrationAssetId,
      audioHash: map.audioHash, timingHash: map.timingHash, alignmentVersion: map.alignmentVersion, audio: map.audio!,
      tokens: map.tokens.map((token) => ({ tokenId: token.tokenId, startOffset: token.startOffset, endOffset: token.endOffset,
        quotedText: token.quotedText, onset: token.startTime, ...(token.audibleEnd ? { audibleEnd: token.audibleEnd } : {}) })),
      verification: { method: "measured_audio_boundaries/v1", algorithm: { id: "vera-polly-marks-energy-ends", version: "3", parametersHash: digest("{}\n"), parameters: {} },
        measurementArtifactLocator: "Measurements/test.json", measurementArtifactHash: digest("artifact"), onsetBasis: "provider_word_marks_lag_verified",
        onsetUncertainty: { numerator: 0, denominator: 1 }, audibleEndUncertainty: { numerator: 1, denominator: 24 } },
    }];
    deps.narrationTimingMaps = [];

    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (compiled.ok) {
      const incoming = compiled.manifest.events.find((event) => event.provenance.slotId === incomingSlotId);
      expect(incoming?.recordRange.startFrame).toBe(48);
      expect(compiled.report.diagnostics.find((item) => item.code === "WORD_TIMING_REQUIRED")).toMatchObject({ severity: "warning" });
    }
  });

  it("keeps previous_media_end as its independent incoming boundary under speech cuts", () => {
    const { doc, deps } = completeClipBoundaryFixture([
      { value: "alpha", start: { numerator: 0, denominator: 1 } },
      { value: "beta", start: { numerator: 10, denominator: 1 } },
      { value: "gamma", start: { numerator: 11, denominator: 1 } },
    ]);
    deps.compiler.version = "compiler/v2-speech-cuts";
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (compiled.ok) {
      expect(compiled.manifest.events.find((event) => event.provenance.slotId === id(16))?.recordRange.endFrame).toBe(240);
      expect(compiled.manifest.events.find((event) => event.provenance.slotId === id(19))?.recordRange.startFrame).toBe(240);
    }
  });

  it("includes the speech cut lead in source sufficiency for the incoming clip", () => {
    const requirementsFor = (sourceEndFrame: number, compilerVersion = "compiler/v2-speech-cuts") => {
      const { doc, deps, tokenIds } = completeClipBoundaryFixture([
        { value: "alpha", start: { numerator: 0, denominator: 1 }, audibleEnd: { numerator: 19, denominator: 2 } },
        { value: "beta", start: { numerator: 10, denominator: 1 }, audibleEnd: { numerator: 21, denominator: 2 } },
        { value: "gamma", start: { numerator: 11, denominator: 1 } },
      ]);
      deps.compiler.version = compilerVersion;
      const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
      const [outgoing, incoming] = row.primaryVisualSequence!.slots;
      if (outgoing?.kind !== "content" || incoming?.kind !== "content" || incoming.payload.kind !== "visual") {
        throw new Error("fixture requires two sequential visual clips");
      }
      outgoing.playoutPolicy = "match_structural_interval";
      incoming.boundaryBefore = {
        kind: "spoken_word",
        anchor: { blockId: row.id, tokenId: tokenIds[1]!, affinity: "before", quotedWord: "beta", anchorVersion: row.version },
      };
      const descriptor = deps.occurrenceResolutions.find((item) => item.owner.kind === "primary_slot" && item.owner.slotId === incoming.id);
      if (!descriptor) throw new Error("fixture requires a source descriptor for the incoming clip");
      descriptor.logicalSourceBounds.endFrame = sourceEndFrame;
      const outgoingDescriptor = deps.occurrenceResolutions.find((item) => item.owner.kind === "primary_slot" && item.owner.slotId === outgoing.id);
      if (!outgoingDescriptor) throw new Error("fixture requires a source descriptor for the outgoing clip");
      outgoingDescriptor.logicalSourceBounds.endFrame = 251;
      outgoingDescriptor.sourceFrameMap.decodedPackageFrameCount = 251;
      return resolveMediaRequirementsV2(doc, {
        timing: deps.narrationTimingMaps,
        compilerVersion,
        defaults: deps.authoringDefaults,
        sourceDescriptors: deps.occurrenceResolutions,
        frameRate: deps.timeline.frameRate,
      });
    };

    const sufficient = requirementsFor(54);
    expect(sufficient.ok).toBe(true);
    if (sufficient.ok) {
      expect(sufficient.requirements.find((item) => item.payloadId === id(18))).toMatchObject({
        recordRange: { startFrame: 237, endFrame: 288 },
        requiredSourceRange: { startFrame: 0, endFrame: 54 },
        sourceSufficiency: "sufficient",
      });
    }

    const legacy = requirementsFor(53, "compiler/v2");
    expect(legacy.ok, JSON.stringify(legacy)).toBe(true);
    if (legacy.ok) {
      expect(legacy.requirements.find((item) => item.payloadId === id(18))).toMatchObject({
        recordRange: { startFrame: 240, endFrame: 288 },
        requiredSourceRange: { startFrame: 0, endFrame: 51 },
        sourceSufficiency: "sufficient",
      });
    }

    const shortened = requirementsFor(53);
    expect(shortened.ok, JSON.stringify(shortened)).toBe(true);
    if (shortened.ok) {
      expect(shortened.requirements.find((item) => item.payloadId === id(18))).toMatchObject({
        recordRange: { startFrame: 238, endFrame: 288 },
        requiredSourceRange: { startFrame: 0, endFrame: 53 },
        sourceSufficiency: "sufficient",
      });
    }
    const insufficient = requirementsFor(50);
    expect(insufficient.ok).toBe(false);
    if (!insufficient.ok) expect(insufficient.diagnostics.map((item) => item.code)).toContain("SOURCE_INSUFFICIENT");
  });

  it("preserves the frozen compiler/v2 speech boundary", () => {
    const { doc, deps, incomingSlotId } = sequentialSpeechCutFixture({ numerator: 3, denominator: 2 });
    deps.compiler.version = "compiler/v2";
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (!compiled.ok) return;

    expect(compiled.manifest.events.find((event) => event.provenance.slotId === incomingSlotId)?.recordRange.startFrame).toBe(48);
    expect(compiled.report.diagnostics.some((item) => item.code === "WORD_TIMING_REQUIRED")).toBe(false);
    expect(compiled.manifest.visualSequenceResolutions.find((item) => item.slotId === incomingSlotId)?.boundaryDelta).toEqual({ numerator: 0, denominator: 1 });
  });

  it("reuses same-rate source bytes with a nonzero authored inpoint", () => {
    const doc = document();
    const deps = dependencies();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const root = row.primaryVisualSequence!.slots[0]!;
    if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("fixture requires a visual root");
    root.payload.sourceUsage = { sourceInFrame: 30 };
    deps.timeline.frameRate = { numerator: 30, denominator: 1 };

    const descriptor = deps.occurrenceResolutions[0]!;
    descriptor.occurrenceSourceInFrame = 30;
    descriptor.selectedSourceRange = null;
    const binding = deps.preparedMedia[0]!;
    binding.mode = "verified_reuse";
    delete binding.derivation;
    binding.requestedRange.sourceInFrame = 30;
    binding.targetRate = { numerator: 30, denominator: 1 };
    binding.timeMapping.sourceOrigin = { numerator: 0, denominator: 1 };
    binding.timeMapping.deliveredOrigin = { numerator: 0, denominator: 1 };
    binding.timeMapping.sourceRate = { numerator: 30, denominator: 1 };
    binding.timeMapping.deliveredRate = { numerator: 30, denominator: 1 };
    binding.timeMapping.sourceFrameMap = structuredClone(descriptor.sourceFrameMap);
    binding.verification.deliveredHash = descriptor.sourceSnapshot.contentHash;
    binding.verification.probeHash = descriptor.sourceSnapshot.probeHash;
    binding.verification.decodedFrameCount = descriptor.sourceFrameMap.decodedPackageFrameCount;
    binding.verification.decodedFrameRate = { numerator: 30, denominator: 1 };
    binding.verification.videoTimeBase = structuredClone(descriptor.sourceFrameMap.packageVideoTimeBase);

    readFrozenInput("reuse-nonzero-inpoint", doc, deps);
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.report.status).toBe("ready");
    expect(compiled.report.mediaPreparation.requirements[0]?.status).toBe("reused");
    expect(compiled.manifest.events.find((event) => event.kind === "primary_visual")?.sourceRange).toEqual({ startFrame: 30, endFrame: 150 });
    readGolden("reuse-nonzero-inpoint.manifest", compiled.manifestJson);
    readGolden("reuse-nonzero-inpoint.report", compiled.reportJson);

    for (const mutate of [
      (copy: CompilerDependenciesV2) => { copy.preparedMedia[0]!.verification.deliveredHash = digest("not original bytes"); },
      (copy: CompilerDependenciesV2) => { copy.preparedMedia[0]!.verification.decodedFrameCount = 120; },
    ]) {
      const invalid = structuredClone(deps);
      mutate(invalid);
      const refused = compileTimelineV2(doc, invalid);
      expect(refused.ok).toBe(true);
      if (refused.ok) {
        expect(refused.report.status).toBe("blocked");
        expect(refused.manifest.events.filter((event) => event.kind === "primary_visual")).toHaveLength(0);
      }
    }
  });

  it("refuses unknown narration duration and blocks stale token timing without partial picture rows", () => {
    const doc = document();
    const noAudio = dependencies();
    delete noAudio.narrationTimingMaps[0]!.audio;
    const refused = compileTimelineV2(doc, noAudio);
    expect(refused.ok).toBe(false);

    const stale = dependencies();
    stale.narrationTimingMaps[0]!.tokens[0].quotedText = "hullo";
    const blocked = compileTimelineV2(doc, stale);
    expect(blocked.ok).toBe(true);
    if (blocked.ok) {
      expect(blocked.report.diagnostics.map((item) => item.code)).toContain("STALE_TIMING_MAP");
      expect(blocked.manifest.events.filter((event) => event.kind === "primary_visual")).toHaveLength(0);
      expect(blocked.manifest.timeline.durationFrames).toBe(96);
    }

    const missingMedia = dependencies();
    missingMedia.occurrenceResolutions = [];
    missingMedia.preparedMedia = [];
    const unbound = compileTimelineV2(doc, missingMedia);
    expect(unbound.ok).toBe(true);
    if (unbound.ok) {
      expect(unbound.report.diagnostics.map((item) => item.code)).toContain("MISSING_OCCURRENCE_BINDING");
      expect(unbound.manifest.events.filter((event) => event.kind === "primary_visual")).toHaveLength(0);
      expect(unbound.manifest.timeline.durationFrames).toBe(96);
    }

    const staleHash = dependencies();
    staleHash.narrationTimingMaps[0]!.audio!.timingHash = digest("stale immutable timing pin");
    const stalePin = compileTimelineV2(doc, staleHash);
    expect(stalePin.ok).toBe(true);
    if (stalePin.ok) {
      expect(stalePin.report.diagnostics.map((item) => item.code)).toContain("TIMING_HASH_MISMATCH");
      expect(stalePin.manifest.events.filter((event) => event.kind === "primary_visual")).toHaveLength(0);
      expect(stalePin.manifest.timeline.durationFrames).toBe(96);
    }
  });

  it("refuses an empty duration-bearing program instead of fabricating a one-frame timeline", () => {
    const doc = document();
    doc.activeDraft.blocks = [];
    const deps = dependencies();
    deps.narrationTimingMaps = [];
    deps.document.textHash = digest("");
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) expect(compiled.diagnostics.map((item) => item.code)).toContain("EMPTY_PROGRAM");
  });

  it("fails closed on document, text, settings, and prepared-source hash mismatches", () => {
    const doc = document();
    const cases = [
      { change: (deps: CompilerDependenciesV2) => { deps.document.contentHash = digest("wrong document head"); }, code: "DOCUMENT_BINDING_MISMATCH" },
      { change: (deps: CompilerDependenciesV2) => { deps.document.textHash = digest("wrong document text"); }, code: "DOCUMENT_BINDING_MISMATCH" },
      { change: (deps: CompilerDependenciesV2) => { deps.document.settingsHash = digest("wrong project settings"); }, code: "SETTINGS_BINDING_MISMATCH" },
    ];
    for (const item of cases) {
      const result = compileTimelineV2(doc, (() => { const deps = dependencies(); item.change(deps); return deps; })());
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.diagnostics.map((entry) => entry.code)).toContain(item.code);
    }

    const staleSource = dependencies();
    staleSource.preparedMedia[0]!.originalSource.contentHash = digest("unbound source bytes");
    const blocked = compileTimelineV2(doc, staleSource);
    expect(blocked.ok).toBe(true);
    if (blocked.ok) {
      expect(blocked.report.status).toBe("blocked");
      expect(blocked.report.diagnostics.map((item) => item.code)).toContain("PREPARATION_HASH_MISMATCH");
      expect(blocked.manifest.events.filter((event) => event.kind === "primary_visual")).toHaveLength(0);
    }
  });

  it("reports preparation blocked without fabricating a source hash or delivered artifact", () => {
    const doc = document();
    const descriptor = dependencies().occurrenceResolutions[0]!;
    for (const mutate of [
      (deps: CompilerDependenciesV2) => { deps.preparedMedia = []; },
      (deps: CompilerDependenciesV2) => { deps.preparedMedia[0]!.timeMapping.deliveredOrigin = { numerator: 4, denominator: 1 }; },
    ]) {
      const deps = dependencies();
      mutate(deps);
      const compiled = compileTimelineV2(doc, deps);
      expect(compiled.ok).toBe(true);
      if (compiled.ok) {
        expect(compiled.report.status).toBe("blocked");
        expect(compiled.report.mediaPreparation.status).toBe("blocked");
        expect(compiled.report.mediaPreparation.requirements[0]).toMatchObject({
          status: "blocked",
          originalHash: descriptor.sourceSnapshot.contentHash,
          deliveredHash: null,
          bindingHash: null,
        });
        expect(compiled.manifest.events.filter((event) => event.kind === "primary_visual")).toHaveLength(0);
      }
    }
  });

  it("refuses inconsistent source maps, duplicate prepared keys, tracks, and narration audio identities", () => {
    const doc = document();
    const invalidMap = dependencies();
    invalidMap.occurrenceResolutions[0]!.sourceFrameMap.packageFrameZeroLogicalFrame = 1;
    const compileMap = compileTimelineV2(doc, invalidMap);
    expect(compileMap.ok).toBe(false);
    if (!compileMap.ok) expect(compileMap.diagnostics.map((item) => item.code)).toContain("SOURCE_MAPPING_MISMATCH");
    const needsMap = resolveMediaRequirementsV2(doc, {
      timing: dependencies().narrationTimingMaps,
      defaults: invalidMap.authoringDefaults,
      sourceDescriptors: invalidMap.occurrenceResolutions,
      frameRate: invalidMap.timeline.frameRate,
    });
    expect(needsMap.ok).toBe(false);

    const negativeOrigin = dependencies();
    negativeOrigin.occurrenceResolutions[0]!.sourceFrameMap.packageVideoPtsOrigin = { numerator: -1, denominator: 2 };
    const negativeNeeds = resolveMediaRequirementsV2(doc, {
      timing: negativeOrigin.narrationTimingMaps,
      defaults: negativeOrigin.authoringDefaults,
      sourceDescriptors: negativeOrigin.occurrenceResolutions,
      frameRate: negativeOrigin.timeline.frameRate,
    });
    expect(negativeNeeds.ok).toBe(false);

    const invalidDefaults = dependencies();
    Object.assign(invalidDefaults.authoringDefaults.sourceAudioLevelPolicy, { quietGainDb: 1 });
    const defaultsNeeds = resolveMediaRequirementsV2(doc, {
      timing: invalidDefaults.narrationTimingMaps,
      defaults: invalidDefaults.authoringDefaults,
      sourceDescriptors: invalidDefaults.occurrenceResolutions,
      frameRate: invalidDefaults.timeline.frameRate,
    });
    expect(defaultsNeeds.ok).toBe(false);
    if (!defaultsNeeds.ok) expect(defaultsNeeds.diagnostics.map((item) => item.code)).toContain("DEPENDENCIES_SCHEMA_INVALID");

    const duplicateTrack = dependencies();
    duplicateTrack.tracks.push({ ...duplicateTrack.tracks[0] });
    const duplicateTrackResult = compileTimelineV2(doc, duplicateTrack);
    expect(duplicateTrackResult.ok).toBe(false);
    if (!duplicateTrackResult.ok) expect(duplicateTrackResult.diagnostics.map((item) => item.code)).toContain("TRACK_ROLE_COLLISION");

    const wrongNarrationKind = dependencies();
    wrongNarrationKind.tracks.find((track) => track.id === wrongNarrationKind.roles.narrationTrackId)!.kind = "video";
    const wrongNarrationKindResult = compileTimelineV2(doc, wrongNarrationKind);
    expect(wrongNarrationKindResult.ok).toBe(false);
    if (!wrongNarrationKindResult.ok) expect(wrongNarrationKindResult.diagnostics.map((item) => item.code)).toContain("TRACK_ROLE_COLLISION");

    const aliasedSourceAudio = dependencies();
    aliasedSourceAudio.roles.sourceAudioTrackIds = [aliasedSourceAudio.roles.narrationTrackId];
    const aliasedSourceAudioResult = compileTimelineV2(doc, aliasedSourceAudio);
    expect(aliasedSourceAudioResult.ok).toBe(false);
    if (!aliasedSourceAudioResult.ok) expect(aliasedSourceAudioResult.diagnostics.map((item) => item.code)).toContain("TRACK_ROLE_COLLISION");

    const duplicateRequirement = dependencies();
    duplicateRequirement.preparedMedia.push(structuredClone(duplicateRequirement.preparedMedia[0]!));
    const duplicateRequirementResult = compileTimelineV2(doc, duplicateRequirement);
    expect(duplicateRequirementResult.ok).toBe(false);
    if (!duplicateRequirementResult.ok) expect(duplicateRequirementResult.diagnostics.map((item) => item.code)).toContain("PREPARATION_HASH_MISMATCH");

    const conflictingAsset = dependencies();
    const secondMap = structuredClone(conflictingAsset.narrationTimingMaps[0]!);
    secondMap.blockId = id(90);
    secondMap.audio!.durationSamples += 1;
    conflictingAsset.narrationTimingMaps.push(secondMap);
    const conflictingResult = compileTimelineV2(doc, conflictingAsset);
    expect(conflictingResult.ok).toBe(false);
    if (!conflictingResult.ok) expect(conflictingResult.diagnostics.map((item) => item.code)).toContain("NARRATION_AUDIO_BINDING_MISMATCH");

    const visualOnly = visualOnlyDocument(intentionalSlateBlock());
    const extraMap = visualOnlyDependencies();
    extraMap.narrationTimingMaps = [dependencies().narrationTimingMaps[0]!];
    extraMap.narrationTimingMaps[0]!.blockId = (visualOnly.activeDraft.blocks[0] as VisualOnlyBlockV2).id;
    const extraMapResult = compileTimelineV2(visualOnly, extraMap);
    expect(extraMapResult.ok).toBe(true);
    if (extraMapResult.ok) expect(extraMapResult.report.diagnostics.map((item) => item.code)).toContain("STALE_TIMING_MAP");
  });

  it("rejects unpaired surrogates and UTF-16 token offsets that split a valid pair", () => {
    const malformedRow = document();
    const malformed = malformedRow.activeDraft.blocks[0] as NarrationBlockV2;
    malformed.text = "hello\ud800";
    malformed.tokens[0] = { ...malformed.tokens[0]!, value: "hello\ud800", endOffset: 6 };
    const invalidText = compileTimelineV2(malformedRow, dependencies());
    expect(invalidText.ok).toBe(false);
    if (!invalidText.ok) expect(invalidText.diagnostics.map((item) => item.code)).toContain("DOCUMENT_TEXT_INVALID");

    const splitPairRow = document();
    const splitPair = splitPairRow.activeDraft.blocks[0] as NarrationBlockV2;
    splitPair.text = "🌍";
    splitPair.tokens[0] = { ...splitPair.tokens[0]!, value: "\ud83c", startOffset: 0, endOffset: 1 };
    const invalidToken = compileTimelineV2(splitPairRow, dependencies());
    expect(invalidToken.ok).toBe(false);
    if (!invalidToken.ok) expect(invalidToken.diagnostics.map((item) => item.code)).toContain("DOCUMENT_TOKEN_TEXT_INVALID");
  });

  it("refuses exact boundary evidence that cannot be represented safely on the wire", () => {
    const doc = document();
    const deps = dependencies();
    deps.timeline.frameRate = { numerator: 24000, denominator: 1001 };
    deps.preparedMedia[0]!.targetRate = { numerator: 24000, denominator: 1001 };
    deps.preparedMedia[0]!.timeMapping.deliveredRate = { numerator: 24000, denominator: 1001 };
    deps.preparedMedia[0]!.verification.decodedFrameRate = { numerator: 24000, denominator: 1001 };
    deps.preparedMedia[0]!.verification.videoTimeBase = { numerator: 1001, denominator: 24000 };
    deps.preparedMedia[0]!.verification.decodedFrameCount = 96;
    deps.narrationTimingMaps[0]!.tokens[0].startTime = { numerator: 1, denominator: 9007199254740881 };
    const result = compileTimelineV2(doc, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.diagnostics.map((item) => item.code)).toContain("COMPILATION_PRECONDITION_FAILED");
  });

  it("shares exact source requirements with P5 and reports original-bound insufficiency", () => {
    const doc = document();
    const deps = dependencies();
    const needs = resolveMediaRequirementsV2(doc, { timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults, sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate });
    expect(needs.ok).toBe(true);
    if (needs.ok) expect(needs.requirements[0]?.requiredSourceRange).toEqual({ startFrame: 0, endFrame: 120 });

    deps.occurrenceResolutions[0]!.logicalSourceBounds.endFrame = 100;
    const blocked = compileTimelineV2(doc, deps);
    expect(blocked.ok).toBe(true);
    if (blocked.ok) {
      expect(blocked.report.diagnostics.map((item) => item.code)).toContain("SOURCE_INSUFFICIENT");
      expect(blocked.manifest.events.filter((event) => event.kind === "primary_visual")).toHaveLength(0);
    }
  });

  it.each(["in", "out"] as const)("#2476 derives the opposite point from the exact narration duration with %s pinned", (edge) => {
    const doc = document(), deps = dependencies();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const slot = row.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected footage");
    const candidate = researchCandidate(), descriptor = deps.occurrenceResolutions[0]!;
    const snapshot = snapshotResearchCandidateV2(candidate);
    slot.payload.researchClip = snapshot;
    slot.payload.frameBinding = { clipId: candidate.id, clipVersion: candidate.version,
      mediaReferenceId: descriptor.mediaReferenceId, loggedStartFrame: 0, loggedEndFrame: 240 };
    const sourceIn = edge === "in" ? 60 : 0, sourceEnd = 180;
    const pinned = edge === "in" ? { sourceInFrame: sourceIn } : { sourceOutFrame: sourceEnd };
    slot.payload.sourceUsage = pinned;
    slot.payload.selectedSourceRange = { startFrame: sourceIn, durationFrames: sourceEnd - sourceIn };
    descriptor.sourceSnapshot.system = "research";
    descriptor.sourceSnapshot.snapshotId = candidate.id;
    descriptor.sourceSnapshot.version = candidate.version;
    descriptor.sourceSnapshot.packageId = descriptor.mediaReferenceId;
    descriptor.occurrenceSourceInFrame = sourceIn;
    descriptor.selectedSourceRange = { startFrame: sourceIn, endFrame: sourceEnd };
    const needs = () => resolveMediaRequirementsV2(doc, { timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults,
      sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate });
    const first = needs();
    expect(first.ok, JSON.stringify(first)).toBe(true);
    if (!first.ok) return;
    expect(first.requirements[0]?.requiredSourceRange).toEqual({ startFrame: 60, endFrame: 180 });
    deps.narrationTimingMaps[0]!.audio!.durationSamples = 144_000;
    const shorter = needs();
    expect(shorter.ok, JSON.stringify(shorter)).toBe(true);
    if (!shorter.ok) return;
    expect(shorter.requirements[0]?.requiredSourceRange).toEqual(
      edge === "in" ? { startFrame: 60, endFrame: 150 } : { startFrame: 90, endFrame: 180 });
    expect(shorter.requirements[0]?.requestedRange.sourceInFrame).toBe(edge === "in" ? 60 : 90);
    deps.narrationTimingMaps[0]!.audio!.durationSamples = 336_000;
    const insufficient = needs();
    expect(insufficient.ok).toBe(false);
    if (!insufficient.ok) expect(insufficient.diagnostics.map(item => item.code)).toContain("SOURCE_INSUFFICIENT");
    expect(slot.payload.sourceUsage).toEqual(pinned);
  });

  it("keys two trims of the same media reference to their own prepared source identity", () => {
    const doc = document();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const overlayId = id(20);
    const overlayPayloadId = id(21);
    row.overlayEvents.push({
      id: overlayId,
      version: 1,
      payload: {
        kind: "visual", payloadId: overlayPayloadId, pictureKind: "clip",
        source: { kind: "media_reference", mediaReferenceId: id(8) },
        sourceUsage: { sourceInFrame: 30 }, audioPolicy: "mute", framingPolicy: "contain",
      },
      timing: {
        kind: "timed", durationMs: 1000,
        start: { kind: "word", anchor: { blockId: row.id, tokenId: id(7), affinity: "before", quotedWord: "hello", anchorVersion: row.version } },
      },
    });

    const deps = dependencies();
    const descriptor = structuredClone(deps.occurrenceResolutions[0]!);
    descriptor.owner = { kind: "overlay_event", blockId: row.id, overlayEventId: overlayId };
    descriptor.payloadId = overlayPayloadId;
    descriptor.occurrenceSourceInFrame = 30;
    descriptor.selectedSourceRange = { startFrame: 30, endFrame: 90 };
    descriptor.preparedMediaRequirementKey = "prep:occurrence-2";
    const binding = structuredClone(deps.preparedMedia[0]!);
    binding.requirementKey = "prep:occurrence-2";
    binding.requestedRange.sourceInFrame = 30;
    binding.requestedRange.duration = { numerator: 1, denominator: 1 };
    binding.timeMapping.sourceOrigin = { numerator: 1, denominator: 1 };
    binding.timeMapping.mappingHash = digest("overlay preparation mapping");
    binding.verification.deliveredHash = digest("overlay prepared media");
    binding.verification.decodedFrameCount = 24;
    binding.derivation = { ...binding.derivation!, outputHash: binding.verification.deliveredHash };
    binding.artifactLocator = "prepared/overlay-trim.mov";
    deps.occurrenceResolutions.push(descriptor);
    deps.preparedMedia.push(binding);

    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      const visuals = compiled.manifest.events.filter((event) => event.kind === "primary_visual" || event.kind === "overlay_visual");
      const byPayload = new Map(visuals.map((event) => [event.provenance.payloadId, event.provenance.sourceId]));
      expect(byPayload.get(id(17))).toBeDefined();
      expect(byPayload.get(overlayPayloadId)).toBeDefined();
      expect(byPayload.get(id(17))).not.toBe(byPayload.get(overlayPayloadId));
      expect(compiled.manifest.sources.filter((source) => "mediaReferenceId" in source)).toHaveLength(2);
    }
  });

  it("blocks overlapping Quiet source-audio occurrences rather than mixing them", () => {
    const doc = document();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const root = row.primaryVisualSequence!.slots[0]!;
    if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("fixture must have a visual root");
    root.payload.audioPolicy = "quiet";
    row.text = "hello later";
    row.tokens.push({ id: id(26), value: "later", startOffset: 6, endOffset: 11 });
    const overlayId = id(20);
    const overlayPayloadId = id(21);
    row.overlayEvents.push({
      id: overlayId, version: 1,
      payload: { kind: "visual", payloadId: overlayPayloadId, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: id(8) }, sourceUsage: { sourceInFrame: 30 }, audioPolicy: "quiet", framingPolicy: "contain" },
      timing: { kind: "timed", durationMs: 1000, start: { kind: "word", anchor: { blockId: row.id, tokenId: id(7), affinity: "before", quotedWord: "hello", anchorVersion: row.version } } },
    });
    const nestedOverlayId = id(28);
    const nestedOverlayPayloadId = id(29);
    row.overlayEvents.push({
      id: nestedOverlayId, version: 1,
      payload: { kind: "visual", payloadId: nestedOverlayPayloadId, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: id(27) }, sourceUsage: { sourceInFrame: 90 }, audioPolicy: "quiet", framingPolicy: "contain" },
      timing: { kind: "timed", durationMs: 1000, start: { kind: "word", anchor: { blockId: row.id, tokenId: id(26), affinity: "before", quotedWord: "later", anchorVersion: row.version } } },
    });
    const deps = dependencies();
    deps.document.textHash = digest(row.text);
    deps.narrationTimingMaps[0]!.textHash = digest(row.text);
    deps.narrationTimingMaps[0]!.timingHash = digest("nested audio overlap timing");
    deps.narrationTimingMaps[0]!.audio!.timingHash = deps.narrationTimingMaps[0]!.timingHash;
    deps.narrationTimingMaps[0]!.tokens.push({ tokenId: id(26), startOffset: 6, endOffset: 11, quotedText: "later", startTime: { numerator: 2, denominator: 1 }, audibleEnd: { numerator: 5, denominator: 2 }, endBasis: "evidenced_audible_end" });
    const sourceHash = digest("source audio bytes");
    const rootDescriptor = deps.occurrenceResolutions[0]!;
    const stream = { streamIndex: 0, sampleRate: 48000, packagePtsOrigin: { numerator: 0, denominator: 1 }, loggedTimeAtPackageOrigin: { numerator: 0, denominator: 1 }, audioHash: sourceHash, probeHash: rootDescriptor.sourceSnapshot.probeHash };
    rootDescriptor.sourceFrameMap.sourceAudioStreamMappings = [stream];
    deps.preparedMedia[0]!.timeMapping.sourceFrameMap = structuredClone(rootDescriptor.sourceFrameMap);
    deps.preparedMedia[0]!.verification.sourceAudio = { status: "aligned", offset: { numerator: 0, denominator: 1 }, maxDrift: { numerator: 0, denominator: 1 }, sampleRate: 48000 };

    const overlayDescriptor = structuredClone(rootDescriptor);
    overlayDescriptor.owner = { kind: "overlay_event", blockId: row.id, overlayEventId: overlayId };
    overlayDescriptor.payloadId = overlayPayloadId;
    overlayDescriptor.occurrenceSourceInFrame = 30;
    overlayDescriptor.selectedSourceRange = { startFrame: 30, endFrame: 90 };
    overlayDescriptor.preparedMediaRequirementKey = "prep:quiet-overlay";
    const overlayBinding = structuredClone(deps.preparedMedia[0]!);
    overlayBinding.requirementKey = "prep:quiet-overlay";
    overlayBinding.requestedRange = { sourceInFrame: 30, duration: { numerator: 1, denominator: 1 }, preHandle: { numerator: 0, denominator: 1 }, postHandle: { numerator: 0, denominator: 1 } };
    overlayBinding.timeMapping.sourceOrigin = { numerator: 1, denominator: 1 };
    overlayBinding.timeMapping.sourceFrameMap = structuredClone(overlayDescriptor.sourceFrameMap);
    overlayBinding.verification.decodedFrameCount = 24;
    overlayBinding.verification.sourceAudio = { status: "aligned", offset: { numerator: 0, denominator: 1 }, maxDrift: { numerator: 0, denominator: 1 }, sampleRate: 48000 };
    overlayBinding.verification.deliveredHash = digest("quiet overlay prepared media");
    overlayBinding.derivation = { ...overlayBinding.derivation!, commandHash: digest("quiet overlay command"), outputHash: overlayBinding.verification.deliveredHash };
    deps.occurrenceResolutions.push(overlayDescriptor);
    deps.preparedMedia.push(overlayBinding);

    const nestedOverlayDescriptor = structuredClone(rootDescriptor);
    nestedOverlayDescriptor.owner = { kind: "overlay_event", blockId: row.id, overlayEventId: nestedOverlayId };
    nestedOverlayDescriptor.payloadId = nestedOverlayPayloadId;
    nestedOverlayDescriptor.mediaReferenceId = id(27);
    nestedOverlayDescriptor.occurrenceSourceInFrame = 90;
    nestedOverlayDescriptor.selectedSourceRange = null;
    nestedOverlayDescriptor.preparedMediaRequirementKey = "prep:quiet-overlay-nested";
    const nestedOverlayBinding = structuredClone(deps.preparedMedia[0]!);
    nestedOverlayBinding.requirementKey = "prep:quiet-overlay-nested";
    nestedOverlayBinding.originalSource.mediaReferenceId = id(27);
    nestedOverlayBinding.requestedRange = { sourceInFrame: 90, duration: { numerator: 1, denominator: 1 }, preHandle: { numerator: 0, denominator: 1 }, postHandle: { numerator: 0, denominator: 1 } };
    nestedOverlayBinding.timeMapping.sourceOrigin = { numerator: 3, denominator: 1 };
    nestedOverlayBinding.timeMapping.sourceFrameMap = structuredClone(nestedOverlayDescriptor.sourceFrameMap);
    nestedOverlayBinding.verification.decodedFrameCount = 24;
    nestedOverlayBinding.verification.sourceAudio = { status: "aligned", offset: { numerator: 0, denominator: 1 }, maxDrift: { numerator: 0, denominator: 1 }, sampleRate: 48000 };
    nestedOverlayBinding.verification.deliveredHash = digest("nested quiet overlay prepared media");
    nestedOverlayBinding.artifactLocator = "prepared/quiet-overlay-nested.mov";
    nestedOverlayBinding.derivation = { ...nestedOverlayBinding.derivation!, commandHash: digest("nested quiet overlay command"), outputHash: nestedOverlayBinding.verification.deliveredHash };
    deps.occurrenceResolutions.push(nestedOverlayDescriptor);
    deps.preparedMedia.push(nestedOverlayBinding);
    deps.tracks.push({ id: "source-audio", kind: "audio", index: 5, name: "Source audio" });
    deps.roles.sourceAudioTrackIds = ["source-audio"];

    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.report.status).toBe("blocked");
      expect(compiled.report.diagnostics.map((item) => item.code)).toContain("SOURCE_AUDIO_OVERLAP");
      expect(compiled.manifest.events.filter((event) => event.kind === "source_audio").map((event) => event.audio?.gainDb)).toEqual([-18, -18, -18]);
      expect(compiled.manifest.events.filter((event) => event.kind === "source_audio")).toHaveLength(3);
      const nestedAudioId = compiled.manifest.events.find((event) => event.kind === "source_audio" && event.provenance.overlayEventId === nestedOverlayId)?.eventId;
      expect(compiled.report.diagnostics.some((item) => item.code === "SOURCE_AUDIO_OVERLAP" && item.entity.id === nestedAudioId)).toBe(true);
    }
  });

  it("keeps mixed-rate source-read coverage separate from delivered frames and audio samples", () => {
    const doc = document();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const slot = row.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("fixture must have a visual root");
    slot.payload.sourceUsage = { sourceInFrame: 3010 };
    slot.payload.audioPolicy = "quiet";

    const deps = dependencies();
    deps.timeline.frameRate = { numerator: 24000, denominator: 1001 };
    const timing = deps.narrationTimingMaps[0]!;
    timing.audio!.durationSamples = 480480;
    const descriptor = deps.occurrenceResolutions[0]!;
    descriptor.logicalSourceBounds = { startFrame: 3000, endFrame: 4000, frameRate: { numerator: 25, denominator: 1 } };
    descriptor.occurrenceSourceInFrame = 3010;
    descriptor.selectedSourceRange = null;
    descriptor.sourceFrameMap.packageFrameZeroLogicalFrame = 3000;
    descriptor.sourceFrameMap.decodedPackageFrameRate = { numerator: 25, denominator: 1 };
    descriptor.sourceFrameMap.decodedPackageFrameCount = 1000;
    descriptor.sourceFrameMap.loggedTimeAtPackageFrameZero = { numerator: 0, denominator: 1 };
    descriptor.sourceFrameMap.sourceAudioStreamMappings = [{
      streamIndex: 0, sampleRate: 48000,
      packagePtsOrigin: { numerator: 0, denominator: 1 },
      loggedTimeAtPackageOrigin: { numerator: 0, denominator: 1 },
      audioHash: digest("source audio bytes"), probeHash: descriptor.sourceSnapshot.probeHash,
    }];
    const binding = deps.preparedMedia[0]!;
    binding.requestedRange = { sourceInFrame: 3010, duration: { numerator: 1001, denominator: 100 }, preHandle: { numerator: 0, denominator: 1 }, postHandle: { numerator: 0, denominator: 1 } };
    binding.targetRate = { numerator: 24000, denominator: 1001 };
    binding.timeMapping.sourceOrigin = { numerator: 2, denominator: 5 };
    binding.timeMapping.sourceRate = { numerator: 25, denominator: 1 };
    binding.timeMapping.deliveredRate = { numerator: 24000, denominator: 1001 };
    binding.timeMapping.sourceFrameMap = structuredClone(descriptor.sourceFrameMap);
    binding.verification.decodedFrameCount = 240;
    binding.verification.decodedFrameRate = { numerator: 24000, denominator: 1001 };
    binding.verification.videoTimeBase = { numerator: 1001, denominator: 24000 };
    binding.verification.sourceAudio = { status: "aligned", offset: { numerator: 0, denominator: 1 }, maxDrift: { numerator: 0, denominator: 1 }, sampleRate: 48000 };
    binding.derivation = { ...binding.derivation!, commandHash: digest("mixed-rate prepare"), outputHash: binding.verification.deliveredHash };
    deps.tracks.push({ id: "source-audio", kind: "audio", index: 5, name: "Source audio" });
    deps.roles.sourceAudioTrackIds = ["source-audio"];

    const needs = resolveMediaRequirementsV2(doc, { timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults, sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate });
    expect(needs.ok).toBe(true);
    if (needs.ok) {
      expect(needs.requirements[0]?.requiredSourceRange).toEqual({ startFrame: 3010, endFrame: 3261 });
      expect(needs.requirements[0]?.requestedRange).toMatchObject({ sourceInFrame: 3010, duration: { numerator: 1001, denominator: 100 } });
    }
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.manifest.timeline.durationFrames).toBe(240);
      expect(compiled.manifest.events.find((event) => event.kind === "primary_visual")?.sourceRange).toEqual({ startFrame: 0, endFrame: 240 });
      expect(compiled.manifest.events.find((event) => event.kind === "source_audio")?.audio?.sampleRange).toEqual({ startFrame: 19200, endFrame: 499680 });
    }
  });

  it("quantizes visual-only default and override durations once at NTSC and alternate rates", () => {
    const cases = [
      { name: "visual-only-default-ntsc", rate: { numerator: 24000, denominator: 1001 }, override: undefined, expectedFrames: 72 },
      { name: "visual-only-default-25fps", rate: { numerator: 25, denominator: 1 }, override: undefined, expectedFrames: 75 },
      { name: "visual-only-override-ntsc", rate: { numerator: 24000, denominator: 1001 }, override: 2500, expectedFrames: 60 },
    ];
    for (const item of cases) {
      const doc = visualOnlyDocument(intentionalSlateBlock(item.override));
      const deps = visualOnlyDependencies();
      deps.timeline.frameRate = item.rate;
      readFrozenInput(item.name, doc, deps);
      const compiled = compileTimelineV2(doc, deps);
      expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
      if (compiled.ok) {
        expect(compiled.manifest.timeline.durationFrames).toBe(item.expectedFrames);
        expect(compiled.manifest.events[0]?.recordRange).toEqual({ startFrame: 0, endFrame: item.expectedFrames });
        readGolden(`${item.name}.manifest`, compiled.manifestJson);
        readGolden(`${item.name}.report`, compiled.reportJson);
      }
    }
  });

  it("holds one verified still frame for each media-backed visual-only kind", () => {
    const mediaKinds = [
      { name: "visual-only-image-still", pictureKind: "image", source: { kind: "media_reference", mediaReferenceId: id(60) }, system: "local_import", mediaReferenceId: id(60) },
      { name: "visual-only-capture-still", pictureKind: "capture", source: { kind: "capture_revision", captureId: id(61), revisionId: id(62) }, system: "captured_frame", mediaReferenceId: id(63) },
      { name: "visual-only-graphic-still", pictureKind: "graphic", source: { kind: "graphic_revision", graphicId: id(64), revisionId: id(65) }, system: "graphic_asset", mediaReferenceId: id(66) },
    ] as const;
    const timingCases = [
      { name: "ntsc-default", rate: { numerator: 24000, denominator: 1001 }, durationOverrideMs: undefined, expectedFrames: 72 },
      { name: "25fps-default", rate: { numerator: 25, denominator: 1 }, durationOverrideMs: undefined, expectedFrames: 75 },
      { name: "ntsc-override", rate: { numerator: 24000, denominator: 1001 }, durationOverrideMs: 2500, expectedFrames: 60 },
    ] as const;
    for (const item of mediaKinds) {
      for (const timingCase of timingCases) {
      const scenarioName = `${item.name}-${timingCase.name}`;
      const block: VisualOnlyBlockV2 = {
        type: "visual_only", id: id(30), orderKey: "a0", version: 1,
        payload: { kind: "visual", payloadId: id(31), pictureKind: item.pictureKind, source: item.source, audioPolicy: "mute", framingPolicy: "contain" },
        visualOnlyTiming: { kind: "visual_only", ...(timingCase.durationOverrideMs === undefined ? {} : { durationOverrideMs: timingCase.durationOverrideMs }) },
      };
      const doc = visualOnlyDocument(block);
      const deps = dependencies();
      deps.narrationTimingMaps = [];
      deps.document.textHash = digest("");
      deps.timeline.frameRate = timingCase.rate;
      const descriptor = deps.occurrenceResolutions[0]!;
      descriptor.owner = { kind: "visual_only_block", blockId: block.id };
      descriptor.payloadId = block.payload.payloadId;
      descriptor.mediaReferenceId = item.mediaReferenceId;
      descriptor.sourceSnapshot.system = item.system;
      descriptor.occurrenceSourceInFrame = 0;
      descriptor.selectedSourceRange = null;
      descriptor.logicalSourceBounds = { startFrame: 0, endFrame: 1, frameRate: { numerator: 25, denominator: 1 } };
      descriptor.sourceFrameMap.packageFrameZeroLogicalFrame = 0;
      descriptor.sourceFrameMap.decodedPackageFrameRate = { numerator: 25, denominator: 1 };
      descriptor.sourceFrameMap.decodedPackageFrameCount = 1;

      const binding = deps.preparedMedia[0]!;
      binding.originalSource.mediaReferenceId = item.mediaReferenceId;
      binding.requestedRange = { sourceInFrame: 0, duration: { numerator: 1, denominator: 25 }, preHandle: { numerator: 0, denominator: 1 }, postHandle: { numerator: 0, denominator: 1 } };
      binding.targetRate = timingCase.rate;
      binding.timeMapping.sourceOrigin = { numerator: 0, denominator: 1 };
      binding.timeMapping.deliveredOrigin = { numerator: 0, denominator: 1 };
      binding.timeMapping.sourceRate = { numerator: 25, denominator: 1 };
      binding.timeMapping.deliveredRate = timingCase.rate;
      binding.timeMapping.sourceFrameMap = structuredClone(descriptor.sourceFrameMap);
      binding.verification.decodedFrameCount = 1;
      binding.verification.decodedFrameRate = timingCase.rate;
      binding.verification.videoTimeBase = { numerator: timingCase.rate.denominator, denominator: timingCase.rate.numerator };
      binding.verification.deliveredHash = digest(`${scenarioName} delivered still`);
      binding.derivation = { ...binding.derivation!, outputHash: binding.verification.deliveredHash, commandHash: digest(`${scenarioName} command`) };

      if (item.pictureKind === "graphic") {
        // CN-166-P1: retain the original, require explicit legacy classification.
        expect(`${JSON.stringify({ document: doc, dependencies: deps }, null, 2)}\n`).toBe(readFileSync(fixture(`issue_173/compiler/${scenarioName}.input.golden.json`), "utf8"));
        const unmigrated = compileTimelineV2(doc, deps);
        expect(unmigrated.ok).toBe(false);
        if (!unmigrated.ok) expect(unmigrated.diagnostics.map((entry) => entry.code)).toContain("GRAPHIC_PROVENANCE_INCOMPLETE");
        descriptor.graphicContentClass = "legacy_unclassified";
        readFrozenInput(`${scenarioName}.issue-218-migrated`, doc, deps);
      } else readFrozenInput(scenarioName, doc, deps);
      const compiled = compileTimelineV2(doc, deps);
      expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
      if (compiled.ok) {
        expect(compiled.manifest.durationBasis.kind).toBe("visual_only_duration");
        expect(compiled.manifest.timeline.durationFrames).toBe(timingCase.expectedFrames);
        expect(compiled.manifest.events[0]?.recordRange).toEqual({ startFrame: 0, endFrame: timingCase.expectedFrames });
        expect(compiled.manifest.events[0]?.sourceRange).toEqual({ startFrame: 0, endFrame: 1 });
        expect(compiled.manifest.events[0]?.pictureTreatment).toEqual({ kind: "still_frame", pictureKind: item.pictureKind, framingPolicy: "contain" });
        expect(compiled.report.mediaPreparation.requirements[0]?.status).toBe("prepared");
        readGolden(`${scenarioName}.manifest`, compiled.manifestJson);
        readGolden(`${scenarioName}${item.pictureKind === "graphic" ? ".issue-218-migrated" : ""}.report`, compiled.reportJson);
      }
      }
    }
  });

  it("serializes one-frame holds for narrated primary and overlay images", () => {
    const doc = document();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const root = row.primaryVisualSequence!.slots[0]!;
    if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("fixture requires a visual root");
    root.payload.pictureKind = "image";
    root.payload.sourceUsage = null;
    root.payload.framingPolicy = "contain";

    const overlayId = id(83);
    const overlayPayloadId = id(84);
    row.overlayEvents.push({
      id: overlayId, version: 1,
      payload: { kind: "visual", payloadId: overlayPayloadId, pictureKind: "image", source: { kind: "media_reference", mediaReferenceId: id(8) }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "cover" },
      timing: { kind: "timed", durationMs: 1000, start: { kind: "word", anchor: { blockId: row.id, tokenId: id(7), affinity: "before", quotedWord: "hello", anchorVersion: row.version } } },
    });

    const deps = dependencies();
    const rootDescriptor = deps.occurrenceResolutions[0]!;
    rootDescriptor.selectedSourceRange = null;
    const rootBinding = deps.preparedMedia[0]!;
    rootBinding.requestedRange = { sourceInFrame: 0, duration: { numerator: 1, denominator: 30 }, preHandle: { numerator: 0, denominator: 1 }, postHandle: { numerator: 0, denominator: 1 } };
    rootBinding.targetRate = { numerator: 24, denominator: 1 };
    rootBinding.timeMapping.sourceOrigin = { numerator: 0, denominator: 1 };
    rootBinding.timeMapping.sourceRate = { numerator: 30, denominator: 1 };
    rootBinding.timeMapping.deliveredRate = { numerator: 24, denominator: 1 };
    rootBinding.timeMapping.sourceFrameMap = structuredClone(rootDescriptor.sourceFrameMap);
    rootBinding.verification.decodedFrameCount = 1;
    rootBinding.verification.decodedFrameRate = { numerator: 24, denominator: 1 };
    rootBinding.verification.videoTimeBase = { numerator: 1, denominator: 24 };
    rootBinding.verification.deliveredHash = digest("narrated primary still frame");
    rootBinding.derivation = { ...rootBinding.derivation!, commandHash: digest("narrated primary still command"), outputHash: rootBinding.verification.deliveredHash };

    const overlayDescriptor = structuredClone(rootDescriptor);
    overlayDescriptor.owner = { kind: "overlay_event", blockId: row.id, overlayEventId: overlayId };
    overlayDescriptor.payloadId = overlayPayloadId;
    overlayDescriptor.occurrenceSourceInFrame = 30;
    overlayDescriptor.preparedMediaRequirementKey = "prep:narrated-image-overlay";
    const overlayBinding = structuredClone(rootBinding);
    overlayBinding.requirementKey = "prep:narrated-image-overlay";
    overlayBinding.requestedRange.sourceInFrame = 30;
    overlayBinding.timeMapping.sourceOrigin = { numerator: 1, denominator: 1 };
    overlayBinding.timeMapping.sourceFrameMap = structuredClone(overlayDescriptor.sourceFrameMap);
    overlayBinding.verification.deliveredHash = digest("narrated overlay still frame");
    overlayBinding.derivation = { ...overlayBinding.derivation!, commandHash: digest("narrated overlay still command"), outputHash: overlayBinding.verification.deliveredHash };
    overlayBinding.artifactLocator = "prepared/narrated-overlay-still.mov";
    deps.occurrenceResolutions.push(overlayDescriptor);
    deps.preparedMedia.push(overlayBinding);
    deps.tracks.push({ id: "video-overlay", kind: "video", index: 5, name: "Overlay" });
    deps.roles.overlayTrackIds = ["video-overlay"];

    readFrozenInput("narrated-image-still-holds", doc, deps);
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (compiled.ok) {
      const rootEvent = compiled.manifest.events.find((event) => event.kind === "primary_visual");
      const overlayEvent = compiled.manifest.events.find((event) => event.kind === "overlay_visual");
      expect(rootEvent?.recordRange).toEqual({ startFrame: 0, endFrame: 96 });
      expect(rootEvent?.sourceRange).toEqual({ startFrame: 0, endFrame: 1 });
      expect(rootEvent?.pictureTreatment).toEqual({ kind: "still_frame", pictureKind: "image", framingPolicy: "contain" });
      expect(overlayEvent?.recordRange).toEqual({ startFrame: 0, endFrame: 24 });
      expect(overlayEvent?.sourceRange).toEqual({ startFrame: 0, endFrame: 1 });
      expect(overlayEvent?.pictureTreatment).toEqual({ kind: "still_frame", pictureKind: "image", framingPolicy: "cover" });
      readGolden("narrated-image-still-holds.manifest", compiled.manifestJson);
      readGolden("narrated-image-still-holds.report", compiled.reportJson);
    }
    const pin = {
      researchProjectId: id(900), itemId: id(901), itemVersion: 1, sourceId: id(902),
      title: "Kept still", credit: "  Example Credit  ",
      provenance: { kind: "still_crop" as const, sourceUrl: "https://example.com/a.jpg",
        resolvedUrl: "https://example.com/a.jpg", pageUrl: "https://example.com/",
        altText: "Fixture", parentItemId: id(903), crop: { x: 0, y: 0, width: 1, height: 1 }, inputSha256: "a".repeat(64) },
      original: { versionId: "v1", sha256: "a".repeat(64), byteCount: 100, mimeType: "image/jpeg" as const, width: 1920, height: 1080 },
    };
    root.payload.researchStill = structuredClone(pin);
    const overlay = row.overlayEvents[0]!;
    overlay.payload.researchStill = structuredClone(pin);
    const credits = () => {
      const result = compileTimelineV2(doc, deps);
      if (!result.ok) throw new Error(JSON.stringify(result));
      return result.manifest.events.filter(event => event.kind === "still_credit");
    };
    expect(credits()).toEqual([]);
    root.payload.showResearchStillCredit = false;
    expect(credits()).toEqual([]);
    root.payload.showResearchStillCredit = true;
    deps.tracks.push({ id: "still-credit", kind: "video", index: 6, name: "Still Credits" });
    deps.roles.overlayTrackIds.push("still-credit");
    expect(credits()).toMatchObject([{ recordRange: { startFrame: 24, endFrame: 96 }, stillCredit: { text: "Example Credit" } }]);
    root.payload.showResearchStillCredit = false;
    overlay.payload.showResearchStillCredit = true;
    expect(credits()).toMatchObject([{ recordRange: { startFrame: 0, endFrame: 24 }, stillCredit: { text: "Example Credit" } }]);
    root.payload.showResearchStillCredit = true;
    delete overlay.payload.researchStill.credit;
    if (overlay.timing.kind !== "timed") throw new Error("Expected timed overlay");
    overlay.timing.durationMs = 500;
    expect(credits()).toMatchObject([{ recordRange: { startFrame: 12, endFrame: 96 }, stillCredit: { text: "Example Credit" } }]);

    const before = compileTimelineV2(doc, deps);
    if (!before.ok) throw new Error(JSON.stringify(before.diagnostics));
    const coveringPicture = before.manifest.events.find((event) => event.kind === "overlay_visual")!;
    const preview = previewSecondaryTimingReconcileV2(doc, deps, before.manifest, {
      kind: "overlay_duration", blockId: row.id, overlayEventId: overlay.id,
      expectedEventVersion: overlay.version, expectedRange: coveringPicture.recordRange, durationMs: 1000,
    });
    expect(preview).toMatchObject({ ok: true, disposition: "proposed_not_applied" });
    if (!preview.ok) return;
    const after = compileTimelineV2(preview.candidateDocument, deps);
    expect(after.ok && after.manifest.events.filter((event) => event.kind === "still_credit"))
      .toMatchObject([{ recordRange: { startFrame: 24, endFrame: 96 } }]);
  });

  it("projects only the selected temporary presenter crop bound to the effective still", () => {
    const project = stillReference(id(50), id(51), "project.svg", "assets/project/presenter.svg");
    const override = stillReference(id(54), id(55), "override.svg", "assets/script/override.svg");
    const wide = { zoomPercent: 100, centerX: 0.5, centerY: 0.5 };
    const tight = { zoomPercent: 240, centerX: 0.48, centerY: 0.27 };
    for (const framing of [undefined, "wide", "tight"] as const) {
      for (const binding of ["absent", "default", "match", "mismatch", "override-match"] as const) {
        const doc = presenterDocument();
        const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
        const slot = row.primaryVisualSequence!.slots[0]!;
        if (slot.kind !== "content" || slot.payload.kind !== "on_camera") throw new Error("expected presenter");
        if (framing) slot.payload.framing = framing;
        const deps = dependencies();
        deps.occurrenceResolutions = [];
        deps.preparedMedia = [];
        deps.authoringDefaults.presenterStill = project;
        if (binding === "mismatch" || binding === "override-match") {
          doc.scriptSettings = { presenterStillOverride: override };
        }
        if (binding !== "absent") {
          deps.authoringDefaults.presenterFraming = {
            wide, tight,
            ...(binding === "default" ? {} : { stillContentHash: binding === "override-match" ? override.contentHash : project.contentHash }),
          };
        }
        const compiled = compileTimelineV2(doc, deps);
        if (!compiled.ok) throw new Error(JSON.stringify(compiled));
        const treatment = compiled.manifest.events.find(event => event.kind === "placeholder")?.pictureTreatment;
        if (treatment?.kind !== "still") throw new Error("expected temporary still");
        if (binding === "absent" || binding === "mismatch") {
          expect(treatment.composition).not.toHaveProperty("presenterCrop");
        } else {
          expect(treatment.composition.presenterCrop).toEqual({
            framing: framing ?? "wide", ...(framing === "tight" ? tight : wide),
          });
        }
      }
    }
  });

  it("freezes presenter-still fallback, project default, and a distinct script override", () => {
    const cases = [
      { name: "presenter-still-fallback", project: null, override: null, locator: "assets/vera/generic-torso-v1.svg" },
      { name: "presenter-still-project-default", project: stillReference(id(50), id(51), "project-presenter.svg", "assets/project/presenter.svg"), override: null, locator: "assets/project/presenter.svg" },
      { name: "presenter-still-script-override", project: stillReference(id(52), id(53), "project-default.svg", "assets/project/default.svg"), override: stillReference(id(54), id(55), "script-override.svg", "assets/script/override.svg"), locator: "assets/script/override.svg" },
    ];
    for (const item of cases) {
      const doc = presenterDocument();
      if (item.override) doc.scriptSettings = { presenterStillOverride: item.override };
      const deps = dependencies();
      deps.occurrenceResolutions = [];
      deps.preparedMedia = [];
      deps.authoringDefaults.presenterStill = item.project;
      readFrozenInput(item.name, doc, deps);
      const compiled = compileTimelineV2(doc, deps);
      expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
      if (compiled.ok) {
        const event = compiled.manifest.events.find((candidate) => candidate.kind === "placeholder");
        expect(event?.pictureTreatment).toMatchObject({ kind: "still", reference: { projectRelativeLocator: item.locator }, composition: { framingPolicy: "contain", horizontalAlignment: "center", verticalAlignment: "center", backgroundColor: "#000000", motionPreset: "none" } });
        expect(compiled.report.manualCompletionItems).toHaveLength(1);
        expect(compiled.report.eventResults.find((result) => result.eventId === event?.eventId)?.disposition).toBe("manual_completion");
        if (item.override) expect(compiled.manifest.authoringDefaults.presenterStill).toEqual(item.override);
        readGolden(`${item.name}.manifest`, compiled.manifestJson);
        readGolden(`${item.name}.report`, compiled.reportJson);
      }
    }

    const recordedDocument = presenterDocument();
    const recordedRow = recordedDocument.activeDraft.blocks[0] as NarrationBlockV2;
    const recordedSlot = recordedRow.primaryVisualSequence!.slots[0]!;
    if (recordedSlot.kind !== "content" || recordedSlot.payload.kind !== "on_camera") throw new Error("fixture requires an On Camera slot");
    recordedSlot.payload.presenterChoiceId = id(81);
    const recordedDeps = dependencies();
    recordedDeps.occurrenceResolutions = [];
    recordedDeps.preparedMedia = [];
    recordedDeps.presenterAlignmentResolutions = [{
      schemaVersion: "presenter-alignment/v1", slotId: recordedSlot.id, takeId: id(81),
      masterIdentity: { masterId: id(82), contentHash: digest("presenter master"), probeHash: digest("presenter probe"), frameRate: { numerator: 30, denominator: 1 } },
      sourceStartFrame: 0, alignmentVersion: "alignment/v1", precision: "audible_word",
      expectedWord: { tokenId: id(7), text: "hello" }, recognizedWord: { text: "hello" },
    }];
    readFrozenInput("recorded-presenter-without-provider", recordedDocument, recordedDeps);
    const recorded = compileTimelineV2(recordedDocument, recordedDeps);
    expect(recorded.ok).toBe(true);
    if (recorded.ok) {
      expect(recorded.report.status).toBe("blocked");
      expect(recorded.manifest.visualSequenceResolutions[0]?.presenterChoice).toBe("recorded");
      expect(recorded.manifest.events.filter((event) => event.kind === "placeholder")).toHaveLength(0);
      expect(recorded.report.diagnostics.map((item) => item.code)).toContain("MIGRATION_REVIEW_REQUIRED");
      expect(recorded.report.manualCompletionItems).toHaveLength(0);
      readGolden("recorded-presenter-without-provider.manifest", recorded.manifestJson);
      readGolden("recorded-presenter-without-provider.report", recorded.reportJson);
    }
  });

  it("forces undefined request slates only in Preview and rejects them for Release", () => {
    const makeUndefined = (): ScriptDocumentV2 => {
      const value = document();
      const row = value.activeDraft.blocks[0] as NarrationBlockV2;
      const root = row.primaryVisualSequence!.slots[0]!;
      if (root.kind !== "content") throw new Error("fixture must have a root slot");
      root.payload = { kind: "undefined", payloadId: id(17), description: "Choose a picture" };
      return value;
    };
    const previewDoc = makeUndefined();
    const previewDeps = dependencies();
    previewDeps.occurrenceResolutions = [];
    previewDeps.preparedMedia = [];
    readFrozenInput("undefined-preview-not-forced", previewDoc, previewDeps);
    const ordinary = compileTimelineV2(previewDoc, previewDeps);
    expect(ordinary.ok).toBe(true);
    if (ordinary.ok) {
      expect(ordinary.report.status).toBe("blocked");
      expect(ordinary.report.diagnostics.map((item) => item.code)).toContain("VISUAL_UNDEFINED");
      expect(ordinary.manifest.events.filter((event) => event.kind === "placeholder")).toHaveLength(0);
      expect(ordinary.report.summary.placeholderCount).toBe(0);
      readGolden("undefined-preview-not-forced.manifest", ordinary.manifestJson);
      readGolden("undefined-preview-not-forced.report", ordinary.reportJson);
    }

    previewDeps.build.forcePreviewVisuals = true;
    readFrozenInput("undefined-preview-forced", previewDoc, previewDeps);
    const forced = compileTimelineV2(previewDoc, previewDeps);
    expect(forced.ok).toBe(true);
    if (forced.ok) {
      expect(forced.report.status).toBe("blocked");
      const slate = forced.manifest.events.find((event) => event.kind === "placeholder");
      expect(slate?.pictureTreatment).toEqual({ kind: "slate", purpose: "undefined", text: "Choose a picture" });
      const slateResult = forced.report.eventResults.find((result) => result.eventId === slate?.eventId);
      expect(slateResult?.disposition).toBe("blocked");
      expect(slateResult?.message).toContain("Blocked undefined visual");
      expect(forced.report.summary).toMatchObject({ blockedCount: 1, placeholderCount: 0 });
      readGolden("undefined-preview-forced.manifest", forced.manifestJson);
      readGolden("undefined-preview-forced.report", forced.reportJson);
    }

    // #971: a forced-preview slate is a non-clip predecessor, not a planner refusal.
    const walled = structuredClone(previewDoc);
    walled.activeDraft.blocks.push({
      type: "visual_only", id: id(310), orderKey: "z0", version: 1,
      payload: { kind: "visual", payloadId: id(311), pictureKind: "wall_of_text", source: { kind: "wall_of_text", text: "Countdown" }, audioPolicy: "mute" },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    });
    expect(planWallCountdownsV2(walled, previewDeps, 72)).toEqual({ ok: true, entries: [] });

    const releaseDeps = structuredClone(previewDeps);
    releaseDeps.build.buildClass = "release";
    const release = compileTimelineV2(previewDoc, releaseDeps);
    expect(release.ok).toBe(false);
    if (!release.ok) expect(release.diagnostics.map((item) => item.code)).toContain("DEPENDENCIES_SCHEMA_INVALID");

    const unresolvedDoc = document();
    const unresolvedRow = unresolvedDoc.activeDraft.blocks[0] as NarrationBlockV2;
    const unresolvedRoot = unresolvedRow.primaryVisualSequence!.slots[0]!;
    if (unresolvedRoot.kind !== "content") throw new Error("fixture must have a root slot");
    unresolvedRoot.payload = { kind: "visual", payloadId: id(17), pictureKind: "unresolved_visual", source: { kind: "unresolved_visual", description: "Find a safe image" }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" };
    const unresolvedDeps = dependencies();
    unresolvedDeps.occurrenceResolutions = [];
    unresolvedDeps.preparedMedia = [];
    unresolvedDeps.build.forcePreviewVisuals = true;
    readFrozenInput("unresolved-preview-forced", unresolvedDoc, unresolvedDeps);
    const unresolved = compileTimelineV2(unresolvedDoc, unresolvedDeps);
    expect(unresolved.ok).toBe(true);
    if (unresolved.ok) {
      const slate = unresolved.manifest.events.find((event) => event.kind === "placeholder");
      expect(slate?.pictureTreatment).toEqual({ kind: "slate", purpose: "unresolved", text: "Find a safe image" });
      const slateResult = unresolved.report.eventResults.find((result) => result.eventId === slate?.eventId);
      expect(slateResult?.disposition).toBe("blocked");
      expect(slateResult?.message).toContain("Blocked unresolved visual request");
      expect(unresolved.report.summary).toMatchObject({ blockedCount: 1, placeholderCount: 0 });
      readGolden("unresolved-preview-forced.manifest", unresolved.manifestJson);
      readGolden("unresolved-preview-forced.report", unresolved.reportJson);
    }
  });

  it("places exact editor-note markers and retains explicit blocking for unavailable supporting media", () => {
    const noteDocument = document();
    const narration = noteDocument.activeDraft.blocks[0] as NarrationBlockV2;
    noteDocument.activeDraft.supportingItems.push({
      id: id(70), version: 1, orderKey: "a1", role: "editor_note", content: "Check the opening pronunciation.",
      placement: { kind: "point", anchor: { kind: "word", anchor: { blockId: narration.id, tokenId: id(7), affinity: "before", quotedWord: "hello", anchorVersion: narration.version } } },
    });
    const noteDeps = dependencies();
    readFrozenInput("editor-note-marker", noteDocument, noteDeps);
    const noteBuild = compileTimelineV2(noteDocument, noteDeps);
    expect(noteBuild.ok).toBe(true);
    if (noteBuild.ok) {
      const marker = noteBuild.manifest.events.find((event) => event.kind === "script_marker");
      expect(marker).toMatchObject({ recordRange: { startFrame: 0, endFrame: 1 }, marker: { supportingItemId: id(70), text: "Check the opening pronunciation." } });
      expect(noteBuild.report.itemResults.find((item) => item.itemId === id(70))).toMatchObject({ disposition: "placed", recordRange: { startFrame: 0, endFrame: 1 } });
      readGolden("editor-note-marker.manifest", noteBuild.manifestJson);
      readGolden("editor-note-marker.report", noteBuild.reportJson);
    }

    const unavailableDocument = document();
    const unavailableRow = unavailableDocument.activeDraft.blocks[0] as NarrationBlockV2;
    unavailableDocument.activeDraft.supportingItems.push(
      { id: id(71), version: 1, orderKey: "a1", role: "picture", content: "Image suggestion", pictureKind: "image", source: { kind: "media_reference", mediaReferenceId: id(72) }, placement: { kind: "point", anchor: { kind: "word", anchor: { blockId: unavailableRow.id, tokenId: id(7), affinity: "before", quotedWord: "hello", anchorVersion: unavailableRow.version } } } },
      { id: id(73), version: 1, orderKey: "a2", role: "audio_cue", content: "Add a soft chime", placement: { kind: "unplaced", reason: "Needs an approved cue asset" } },
    );
    const unavailableDeps = dependencies();
    readFrozenInput("unavailable-supporting-media", unavailableDocument, unavailableDeps);
    const unavailable = compileTimelineV2(unavailableDocument, unavailableDeps);
    expect(unavailable.ok).toBe(true);
    if (unavailable.ok) {
      expect(unavailable.report.status).toBe("blocked");
      expect(unavailable.report.diagnostics.map((item) => item.code)).toContain("MIGRATION_REVIEW_REQUIRED");
      expect(unavailable.report.itemResults.find((item) => item.itemId === id(71))?.disposition).toBe("blocked");
      const cueResult = unavailable.report.itemResults.find((item) => item.itemId === id(73));
      expect(cueResult?.disposition).toBe("blocked");
      expect(cueResult?.reason).toContain("Audio-cue execution is unavailable");
      expect(unavailable.manifest.events.some((event) => event.kind === "source_audio" && event.provenance.payloadId === id(73))).toBe(false);
      readGolden("unavailable-supporting-media.manifest", unavailable.manifestJson);
      readGolden("unavailable-supporting-media.report", unavailable.reportJson);
    }
  });

  it("leaves terminal and between-block editor notes visibly unplaced", () => {
    const terminalDocument = document();
    const terminalRow = terminalDocument.activeDraft.blocks[0] as NarrationBlockV2;
    const terminalOverlayId = id(77);
    const terminalOverlayPayloadId = id(78);
    terminalRow.overlayEvents.push({
      id: terminalOverlayId, version: 1,
      payload: { kind: "visual", payloadId: terminalOverlayPayloadId, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: id(8) }, sourceUsage: { sourceInFrame: 0 }, audioPolicy: "mute", framingPolicy: "contain" },
      timing: { kind: "timed", durationMs: 4000, start: { kind: "word", anchor: { blockId: terminalRow.id, tokenId: id(7), affinity: "before", quotedWord: "hello", anchorVersion: terminalRow.version } } },
    });
    terminalDocument.activeDraft.supportingItems.push({
      id: id(74), version: 1, orderKey: "a1", role: "editor_note", content: "This note lands after the final audio sample.",
      placement: { kind: "point", anchor: { kind: "event_edge", eventId: terminalOverlayId, edge: "end" } },
    });
    const terminalDeps = dependencies();
    const terminalMap = terminalDeps.narrationTimingMaps[0]!;
    terminalMap.precision = "audible_word_marks";
    terminalMap.timingHash = digest("terminal note timing");
    terminalMap.audio!.timingHash = terminalMap.timingHash;
    terminalMap.tokens[0].audibleEnd = { numerator: 4, denominator: 1 };
    terminalMap.tokens[0].endBasis = "evidenced_audible_end";
    const terminalDescriptor = structuredClone(terminalDeps.occurrenceResolutions[0]!);
    terminalDescriptor.owner = { kind: "overlay_event", blockId: terminalRow.id, overlayEventId: terminalOverlayId };
    terminalDescriptor.payloadId = terminalOverlayPayloadId;
    terminalDescriptor.selectedSourceRange = null;
    terminalDescriptor.preparedMediaRequirementKey = "prep:terminal-overlay";
    const terminalBinding = structuredClone(terminalDeps.preparedMedia[0]!);
    terminalBinding.requirementKey = "prep:terminal-overlay";
    terminalBinding.requestedRange = { sourceInFrame: 0, duration: { numerator: 4, denominator: 1 }, preHandle: { numerator: 0, denominator: 1 }, postHandle: { numerator: 0, denominator: 1 } };
    terminalBinding.timeMapping.sourceFrameMap = structuredClone(terminalDescriptor.sourceFrameMap);
    terminalBinding.verification.deliveredHash = digest("terminal overlay bytes");
    terminalBinding.verification.decodedFrameCount = 96;
    terminalBinding.derivation = { ...terminalBinding.derivation!, commandHash: digest("terminal overlay command"), outputHash: terminalBinding.verification.deliveredHash };
    terminalBinding.artifactLocator = "prepared/terminal-overlay.mov";
    terminalDeps.occurrenceResolutions.push(terminalDescriptor);
    terminalDeps.preparedMedia.push(terminalBinding);
    terminalDeps.tracks.push({ id: "video-overlay", kind: "video", index: 5, name: "Overlay" });
    terminalDeps.roles.overlayTrackIds = ["video-overlay"];
    readFrozenInput("editor-note-terminal", terminalDocument, terminalDeps);
    const terminal = compileTimelineV2(terminalDocument, terminalDeps);
    expect(terminal.ok).toBe(true);
    if (terminal.ok) {
      expect(terminal.manifest.timeline.durationFrames).toBe(96);
      expect(terminal.manifest.events.filter((event) => event.kind === "script_marker")).toHaveLength(0);
      const noteResult = terminal.report.itemResults.find((item) => item.itemId === id(74));
      expect(noteResult?.disposition).toBe("unplaced");
      expect(noteResult?.reason).toContain("exclusive programme end");
      readGolden("editor-note-terminal.manifest", terminal.manifestJson);
      readGolden("editor-note-terminal.report", terminal.reportJson);
    }

    const betweenDocument = document();
    const laterVisual = intentionalSlateBlock();
    laterVisual.orderKey = "a2";
    betweenDocument.activeDraft.blocks.push({ type: "section", id: id(75), orderKey: "a1", title: "Undurationed spacer", version: 1 }, laterVisual);
    betweenDocument.activeDraft.supportingItems.push({
      id: id(76), version: 1, orderKey: "a1", role: "editor_note", content: "Position is not inferable across the section.",
      placement: { kind: "point", anchor: { kind: "between_blocks", beforeBlockId: id(75), afterBlockId: laterVisual.id } },
    });
    const betweenDeps = dependencies();
    readFrozenInput("editor-note-between-unknown-duration", betweenDocument, betweenDeps);
    const between = compileTimelineV2(betweenDocument, betweenDeps);
    expect(between.ok).toBe(true);
    if (between.ok) {
      expect(between.manifest.events.filter((event) => event.kind === "script_marker")).toMatchObject([{ recordRange: { startFrame: 96, endFrame: 97 }, marker: { supportingItemId: id(75), text: "Undurationed spacer" } }]);
      const noteResult = between.report.itemResults.find((item) => item.itemId === id(76));
      expect(noteResult?.disposition).toBe("unplaced");
      expect(noteResult?.reason).toContain("no exact timeline time");
      readGolden("editor-note-between-unknown-duration.manifest", between.manifestJson);
      readGolden("editor-note-between-unknown-duration.report", between.reportJson);
    }
  });

  it("compiles an exact selected clip range with Full source audio ending at source duration", () => {
    const block: VisualOnlyBlockV2 = {
      type: "visual_only", id: id(30), orderKey: "a0", version: 1,
      payload: { kind: "visual", payloadId: id(31), pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: id(8) }, audioPolicy: "full", framingPolicy: "contain" },
      visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 250 } },
    };
    const doc = visualOnlyDocument(block);
    const deps = dependencies();
    deps.narrationTimingMaps = [];
    deps.document.textHash = digest("");
    deps.timeline.frameRate = { numerator: 24000, denominator: 1001 };
    const descriptor = deps.occurrenceResolutions[0]!;
    descriptor.owner = { kind: "visual_only_block", blockId: block.id };
    descriptor.payloadId = block.payload.payloadId;
    descriptor.occurrenceSourceInFrame = 0;
    descriptor.logicalSourceBounds = { startFrame: 0, endFrame: 400, frameRate: { numerator: 25, denominator: 1 } };
    descriptor.selectedSourceRange = { startFrame: 0, endFrame: 250 };
    descriptor.sourceFrameMap.packageFrameZeroLogicalFrame = 0;
    descriptor.sourceFrameMap.decodedPackageFrameRate = { numerator: 25, denominator: 1 };
    descriptor.sourceFrameMap.decodedPackageFrameCount = 400;
    descriptor.sourceFrameMap.sourceAudioStreamMappings = [{
      streamIndex: 0, sampleRate: 48000,
      packagePtsOrigin: { numerator: 0, denominator: 1 }, loggedTimeAtPackageOrigin: { numerator: 0, denominator: 1 },
      audioHash: digest("standalone audio bytes"), probeHash: descriptor.sourceSnapshot.probeHash,
    }];
    const binding = deps.preparedMedia[0]!;
    binding.requestedRange = { sourceInFrame: 0, duration: { numerator: 10, denominator: 1 }, preHandle: { numerator: 0, denominator: 1 }, postHandle: { numerator: 0, denominator: 1 } };
    binding.targetRate = { numerator: 24000, denominator: 1001 };
    binding.timeMapping.sourceOrigin = { numerator: 0, denominator: 1 };
    binding.timeMapping.sourceRate = { numerator: 25, denominator: 1 };
    binding.timeMapping.deliveredRate = { numerator: 24000, denominator: 1001 };
    binding.timeMapping.sourceFrameMap = structuredClone(descriptor.sourceFrameMap);
    binding.verification.decodedFrameCount = 240;
    binding.verification.decodedFrameRate = { numerator: 24000, denominator: 1001 };
    binding.verification.videoTimeBase = { numerator: 1001, denominator: 24000 };
    binding.verification.sourceAudio = { status: "aligned", offset: { numerator: 0, denominator: 1 }, maxDrift: { numerator: 0, denominator: 1 }, sampleRate: 48000 };
    binding.derivation = { ...binding.derivation!, commandHash: digest("standalone full audio preparation"), outputHash: binding.verification.deliveredHash };
    deps.tracks.push({ id: "source-audio", kind: "audio", index: 5, name: "Source audio" });
    deps.roles.sourceAudioTrackIds = ["source-audio"];

    readFrozenInput("selected-clip-ntsc", doc, deps);
    const needs = resolveMediaRequirementsV2(doc, { timing: [], defaults: deps.authoringDefaults, sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate });
    expect(needs.ok).toBe(true);
    if (needs.ok) {
      expect(needs.durationFrames).toBe(240);
      expect(needs.requirements[0]?.requiredSourceRange).toEqual({ startFrame: 0, endFrame: 250 });
      expect(needs.requirements[0]?.requestedRange.duration).toEqual({ numerator: 10, denominator: 1 });
    }
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.manifest.timeline.durationFrames).toBe(240);
      expect(compiled.manifest.durationBasis).toMatchObject({ kind: "standalone_clip", sourceRange: { startFrame: 0, endFrame: 250 }, recordFrames: 240 });
      expect(compiled.manifest.events.find((event) => event.kind === "primary_visual")?.sourceRange).toEqual({ startFrame: 0, endFrame: 240 });
      const sourceAudio = compiled.manifest.events.find((event) => event.kind === "source_audio");
      expect(sourceAudio?.recordRange).toEqual({ startFrame: 0, endFrame: 240 });
      expect(sourceAudio?.audio).toMatchObject({ audioPolicy: "full", gainDb: 0, sampleRange: { startFrame: 0, endFrame: 480000 } });
      readGolden("selected-clip-ntsc.manifest", compiled.manifestJson);
      readGolden("selected-clip-ntsc.report", compiled.reportJson);
    }

    deps.authoringDefaults.sourceAudioLevelPolicy.fullGainDb = -0.1;
    const headroomCompiled = compileTimelineV2(doc, deps);
    expect(headroomCompiled.ok).toBe(true);
    if (headroomCompiled.ok) {
      expect(
        headroomCompiled.manifest.events.find((event) => event.kind === "source_audio")?.audio,
      ).toMatchObject({ audioPolicy: "full", gainDb: -0.1 });
    }

    const unsupportedHeadroom = dependencies();
    Object.assign(unsupportedHeadroom.authoringDefaults.sourceAudioLevelPolicy, {
      fullGainDb: -0.2,
    });
    const refusedHeadroom = resolveMediaRequirementsV2(doc, {
      timing: [],
      defaults: unsupportedHeadroom.authoringDefaults,
      sourceDescriptors: unsupportedHeadroom.occurrenceResolutions,
      frameRate: unsupportedHeadroom.timeline.frameRate,
    });
    expect(refusedHeadroom.ok).toBe(false);
    if (!refusedHeadroom.ok) {
      expect(refusedHeadroom.diagnostics.map((item) => item.code)).toContain(
        "DEPENDENCIES_SCHEMA_INVALID",
      );
    }
  });

  it("trims sound that starts up to one source frame before the picture (#1962)", () => {
    const frozen = JSON.parse(readFileSync(new URL("../../../tests/data/authoring_v2/issue_173/compiler/selected-clip-ntsc.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
    const compileWithLead = (numerator: number, denominator: number) => {
      const { document, dependencies: deps } = structuredClone(frozen);
      const map = deps.occurrenceResolutions[0]!.sourceFrameMap;
      map.packageVideoPtsOrigin = { numerator, denominator };
      map.sourceAudioStreamMappings[0]!.loggedTimeAtPackageOrigin = { numerator: -numerator, denominator };
      deps.preparedMedia[0]!.timeMapping.sourceFrameMap = structuredClone(map);
      return compileTimelineV2(document, deps);
    };
    // 1/25 s is one frame at this clip's 25 fps, and 1920 samples at 48 kHz.
    const early = compileWithLead(1, 25);
    expect(early.ok).toBe(true);
    if (early.ok) {
      const event = (kind: string) => early.manifest.events.find((item) => item.kind === kind)!;
      expect(event("source_audio").audio?.sampleRange).toEqual({ startFrame: 1920, endFrame: 481920 });
      expect(event("source_audio").recordRange).toEqual(event("primary_visual").recordRange);
    }
    const tooEarly = compileWithLead(1921, 48000);
    expect(tooEarly.ok).toBe(false);
    if (!tooEarly.ok) expect(JSON.stringify(tooEarly)).toContain("sound starts more than one source frame before the first picture");
  });

  it("refuses a visual-only selected range that disagrees with its bound descriptor", () => {
    const block: VisualOnlyBlockV2 = {
      type: "visual_only", id: id(30), orderKey: "a0", version: 1,
      payload: { kind: "visual", payloadId: id(31), pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: id(8) }, audioPolicy: "mute", framingPolicy: "contain" },
      visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 1, durationFrames: 249 } },
    };
    const doc = visualOnlyDocument(block);
    const deps = dependencies();
    deps.narrationTimingMaps = [];
    deps.document.textHash = digest("");
    const descriptor = deps.occurrenceResolutions[0]!;
    descriptor.owner = { kind: "visual_only_block", blockId: block.id };
    descriptor.payloadId = block.payload.payloadId;
    descriptor.selectedSourceRange = { startFrame: 0, endFrame: 250 };
    const needs = resolveMediaRequirementsV2(doc, { timing: [], defaults: deps.authoringDefaults, sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate });
    expect(needs.ok).toBe(false);
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.report.status).toBe("blocked");
      expect(compiled.report.diagnostics.map((item) => item.code)).toContain("MISSING_OCCURRENCE_BINDING");
      expect(compiled.manifest.events.filter((event) => event.kind === "primary_visual")).toHaveLength(0);
    }
  });

  it("classifies exact media-end cuts without inferring silence from derived word ends", () => {
    const cases = [
      { relation: "at_word_start", name: "media-end-at-word-start", words: [{ value: "alpha", start: { numerator: 0, denominator: 1 } }, { value: "beta", start: { numerator: 10, denominator: 1 } }, { value: "gamma", start: { numerator: 11, denominator: 1 } }], related: id(41) },
      { relation: "inside_word", name: "media-end-inside-word", words: [{ value: "alpha", start: { numerator: 0, denominator: 1 } }, { value: "beta", start: { numerator: 19, denominator: 2 }, audibleEnd: { numerator: 21, denominator: 2 } }, { value: "gamma", start: { numerator: 11, denominator: 1 } }], related: id(41) },
      { relation: "between_words", name: "media-end-between-words", words: [{ value: "alpha", start: { numerator: 0, denominator: 1 } }, { value: "beta", start: { numerator: 9, denominator: 1 }, audibleEnd: { numerator: 19, denominator: 2 } }, { value: "gamma", start: { numerator: 21, denominator: 2 } }], related: null },
      { relation: "derived_or_unknown", name: "media-end-unknown-word-relation", words: [{ value: "alpha", start: { numerator: 0, denominator: 1 } }, { value: "beta", start: { numerator: 19, denominator: 2 } }, { value: "gamma", start: { numerator: 11, denominator: 1 } }], related: null },
    ] as const;
    for (const item of cases) {
      const { doc, deps, tokenIds } = completeClipBoundaryFixture(item.words);
      readFrozenInput(item.name, doc, deps);
      const compiled = compileTimelineV2(doc, deps);
      expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
      if (compiled.ok) {
        const boundary = compiled.manifest.boundaryEvidence.find((evidence) => evidence.kind === "media_end");
        expect(boundary).toMatchObject({
          wordRelation: item.relation,
          relatedTokenId: item.related,
          inputTime: { numerator: 10, denominator: 1 },
          resolvedRecordFrame: 240,
          delta: { numerator: 1, denominator: 100 },
        });
        expect(compiled.manifest.boundaryEvidence.filter((evidence) => evidence.kind === "word_start").map((evidence) => evidence.entityId)).toEqual(tokenIds);
        expect(compiled.manifest.timeline.durationFrames).toBe(288);
        expect(compiled.manifest.events.find((event) => event.kind === "primary_visual")?.recordRange).toEqual({ startFrame: 0, endFrame: 240 });
        expect(compiled.manifest.events.find((event) => event.provenance.slotId === id(19))?.recordRange.startFrame).toBe(240);
        readGolden(`${item.name}.manifest`, compiled.manifestJson);
        readGolden(`${item.name}.report`, compiled.reportJson);
      }
    }
  });

  it("blocks a complete-media end that reverses the next root boundary without emitting partial visuals", () => {
    const { doc, deps } = completeClipBoundaryFixture([
      { value: "alpha", start: { numerator: 0, denominator: 1 } },
      { value: "beta", start: { numerator: 2, denominator: 1 } },
      { value: "gamma", start: { numerator: 4, denominator: 1 } },
    ], 384000);
    readFrozenInput("reversed-media-end-blocked", doc, deps);
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.report.status).toBe("blocked");
      expect(compiled.report.diagnostics.map((item) => item.code)).toContain("COLLAPSED_BOUNDARY");
      expect(compiled.manifest.events.filter((event) => event.kind === "primary_visual" || event.kind === "overlay_visual")).toHaveLength(0);
      readGolden("reversed-media-end-blocked.manifest", compiled.manifestJson);
      readGolden("reversed-media-end-blocked.report", compiled.reportJson);
    }
  });

  it("keeps a B-roll root advancing below an On Camera child and cross-boundary overlay", () => {
    const doc = document();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const root = row.primaryVisualSequence!.slots[0]!;
    if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("fixture must have a visual root");
    const text = "alpha beta gamma";
    const wordRows = [
      { id: id(40), value: "alpha", startOffset: 0, endOffset: 5, time: { numerator: 0, denominator: 1 } },
      { id: id(41), value: "beta", startOffset: 6, endOffset: 10, time: { numerator: 1, denominator: 1 } },
      { id: id(42), value: "gamma", startOffset: 11, endOffset: 16, time: { numerator: 2, denominator: 1 } },
    ];
    row.text = text;
    const authoredTokens = wordRows.map(({ id: tokenId, value, startOffset, endOffset }) => ({ id: tokenId, value, startOffset, endOffset }));
    const [firstAuthoredToken, ...remainingAuthoredTokens] = authoredTokens;
    row.tokens = [firstAuthoredToken!, ...remainingAuthoredTokens];
    const childSlotId = id(19);
    row.primaryVisualSequence!.slots.push({
      id: childSlotId, kind: "content", relation: { kind: "cutaway", parentSlotId: root.id },
      boundaryBefore: { kind: "spoken_word", anchor: { blockId: row.id, tokenId: id(41), affinity: "before", quotedWord: "beta", anchorVersion: row.version } },
      payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval", version: 1,
    });
    row.primaryVisualSequence!.slots.push({ id: id(22), kind: "return", parentSlotId: root.id, inpoint: { blockId: row.id, tokenId: id(42), affinity: "before", quotedWord: "gamma", anchorVersion: row.version }, version: 1 });
    const overlayId = id(23);
    const overlayPayloadId = id(24);
    row.overlayEvents.push({
      id: overlayId, version: 1,
      payload: { kind: "visual", payloadId: overlayPayloadId, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: id(25) }, sourceUsage: { sourceInFrame: 60 }, audioPolicy: "mute", framingPolicy: "contain" },
      timing: { kind: "timed", durationMs: 2500, start: { kind: "word", anchor: { blockId: row.id, tokenId: id(41), affinity: "before", quotedWord: "beta", anchorVersion: row.version } } },
    });

    const deps = dependencies();
    deps.timeline.frameRate = { numerator: 24, denominator: 1 };
    deps.document.textHash = digest(text);
    deps.tracks.find((track) => track.id === "placeholder")!.index = 4;
    deps.tracks.find((track) => track.id === "presenter")!.index = 5;
    deps.tracks.find((track) => track.id === "markers")!.index = 6;
    deps.tracks.push({ id: "video-child", kind: "video", index: 2, name: "Child" }, { id: "video-overlay", kind: "video", index: 3, name: "Overlay" });
    deps.roles.childTrackIds = ["video-child"];
    deps.roles.overlayTrackIds = ["video-overlay"];
    const timing = deps.narrationTimingMaps[0]!;
    timing.textHash = digest(text);
    const timingRows = wordRows.map((word, index) => ({ tokenId: word.id, quotedText: word.value, startOffset: word.startOffset, endOffset: word.endOffset, startTime: word.time, ...(index < 2 ? { audibleEnd: { numerator: index + 1, denominator: 1 } } : {}), endBasis: index < 2 ? "evidenced_audible_end" as const : "unknown" as const }));
    const [firstTiming, ...remainingTiming] = timingRows;
    timing.tokens = [firstTiming!, ...remainingTiming];
    const rootDescriptor = deps.occurrenceResolutions[0]!;
    rootDescriptor.selectedSourceRange = null;
    const makeOccurrence = (payloadId: string, owner: { kind: "primary_slot"; sequenceId: string; slotId: string } | { kind: "overlay_event"; blockId: string; overlayEventId: string }, mediaReferenceId: string, sourceIn: number, duration: { numerator: number; denominator: number }, deliveredFrames: number, sourceOrigin: { numerator: number; denominator: number }, key: string, label: string) => {
      const descriptor = structuredClone(rootDescriptor);
      descriptor.owner = owner;
      descriptor.payloadId = payloadId;
      descriptor.mediaReferenceId = mediaReferenceId;
      descriptor.occurrenceSourceInFrame = sourceIn;
      descriptor.preparedMediaRequirementKey = key;
      descriptor.sourceFrameMap.packageFrameZeroLogicalFrame = 0;
      descriptor.sourceFrameMap.sourceAudioStreamMappings = [];
      const binding = structuredClone(deps.preparedMedia[0]!);
      binding.requirementKey = key;
      binding.originalSource.mediaReferenceId = mediaReferenceId;
      binding.requestedRange = { sourceInFrame: sourceIn, duration, preHandle: { numerator: 0, denominator: 1 }, postHandle: { numerator: 0, denominator: 1 } };
      binding.timeMapping.sourceOrigin = sourceOrigin;
      binding.timeMapping.sourceFrameMap = structuredClone(descriptor.sourceFrameMap);
      binding.verification.decodedFrameCount = deliveredFrames;
      binding.verification.deliveredHash = digest(`${label} delivered bytes`);
      binding.derivation = { ...binding.derivation!, commandHash: digest(`${label} command`), outputHash: binding.verification.deliveredHash };
      binding.artifactLocator = `prepared/${label}.mov`;
      return { descriptor, binding };
    };
    const overlay = makeOccurrence(overlayPayloadId, { kind: "overlay_event", blockId: row.id, overlayEventId: overlayId }, id(25), 60, { numerator: 5, denominator: 2 }, 60, { numerator: 2, denominator: 1 }, "prep:overlay", "overlay");
    deps.occurrenceResolutions.push(overlay.descriptor);
    deps.preparedMedia.push(overlay.binding);

    readFrozenInput("root-child-overlay-return", doc, deps);
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (compiled.ok) {
      const rootEvent = compiled.manifest.events.find((event) => event.kind === "primary_visual" && event.provenance.slotId === root.id)!;
      const childEvent = compiled.manifest.events.find((event) => event.kind === "placeholder" && event.provenance.slotId === childSlotId)!;
      const overlayEvent = compiled.manifest.events.find((event) => event.kind === "overlay_visual")!;
      expect(rootEvent.trackId).toBe("video-root");
      expect(rootEvent.recordRange).toEqual({ startFrame: 0, endFrame: 96 });
      expect(childEvent.trackId).toBe("video-child");
      expect(childEvent.recordRange).toEqual({ startFrame: 24, endFrame: 48 });
      expect(childEvent.pictureTreatment?.kind).toBe("still");
      expect(overlayEvent.trackId).toBe("video-overlay");
      expect(overlayEvent.recordRange).toEqual({ startFrame: 24, endFrame: 84 });
      expect(compiled.manifest.composition.returns).toEqual([{ returnSlotId: id(22), rootEventId: rootEvent.eventId, recordFrame: 48, emitsNewSourceEvent: false }]);
      expect(compiled.manifest.events.filter((event) => event.kind === "primary_visual" || event.kind === "overlay_visual")).toHaveLength(2);
      readGolden("root-child-overlay-return.manifest", compiled.manifestJson);
      readGolden("root-child-overlay-return.report", compiled.reportJson);
    }

    for (const mutate of [
      (copy: ScriptDocumentV2) => { const ret = (copy.activeDraft.blocks[0] as NarrationBlockV2).primaryVisualSequence!.slots.find((slot) => slot.kind === "return"); if (ret?.kind === "return") ret.inpoint = null; },
      (copy: ScriptDocumentV2) => { const ret = (copy.activeDraft.blocks[0] as NarrationBlockV2).primaryVisualSequence!.slots.find((slot) => slot.kind === "return"); if (ret?.kind === "return" && ret.inpoint) ret.inpoint.tokenId = id(99); },
    ]) {
      const invalidReturn = structuredClone(doc);
      mutate(invalidReturn);
      const blockedReturn = compileTimelineV2(invalidReturn, deps);
      expect(blockedReturn.ok).toBe(false);
      if (!blockedReturn.ok) expect(blockedReturn.diagnostics.map((item) => item.code)).toMatchObject([expect.stringMatching(/RETURN_INPOINT_MISSING|STALE_WORD_ANCHOR/)]);
    }
  });

  it("compiles the Python golden's repeated, punctuated, combining, and surrogate-pair token map", () => {
    const map = JSON.parse(readFileSync(fixture("issue_173/python/narration-timing-map-v2.json"), "utf8")) as CompilerDependenciesV2["narrationTimingMaps"][number];
    expect(map.tokenizationVersion).toBe("script-document/v2-frozen-tokens");
    const text = "go, can't élan 🌍 go?";
    expect(map.textHash).toBe(digest(text));
    expect(map.tokens.map((item) => text.slice(item.startOffset, item.endOffset))).toEqual(map.tokens.map((item) => item.quotedText));
    expect(map.tokens.at(-1)?.endOffset).toBe(21);

    const doc = document();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    row.id = map.blockId;
    row.version = map.blockRevision;
    row.text = text;
    const [firstToken, ...remainingTokens] = map.tokens.map((item) => ({ id: item.tokenId, value: item.quotedText, startOffset: item.startOffset, endOffset: item.endOffset }));
    row.tokens = [firstToken!, ...remainingTokens];
    const deps = dependencies();
    deps.narrationTimingMaps = [map];
    deps.document.textHash = map.textHash;
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.manifest.events.filter((event) => event.kind === "narration")).toHaveLength(1);
      expect(compiled.manifest.boundaryEvidence.map((item) => item.entityId)).toEqual(map.tokens.map((item) => item.tokenId));
    }
  });
});

import { plainLibraryClip, plainOccurrence, plainPlayerClip, researchCandidate, researchMirroredNote, researchNestedNote,
  researchOccurrence, researchId } from "./issue-367-fixture.js";
import { insertLoggedResearchClipV2 } from "../src/research-clip-commands.js";

describe("Research snapshot readiness (issue 367 phase 3)", () => {
  const needs = (doc: ScriptDocumentV2, deps: CompilerDependenciesV2) => resolveMediaRequirementsV2(doc, {
    timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults,
    sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate,
  });

  it("refuses an insertion-fed unresolved clip with its exact new row identity", () => {
    const intro = intentionalSlateBlock();
    const doc = visualOnlyDocument(intro);
    const candidate = researchCandidate();
    const before = structuredClone(candidate);
    const fresh = [researchId(860001), researchId(860002), researchId(860003)];
    const inserted = insertLoggedResearchClipV2(doc, candidate, intro.id, () => fresh.shift()!);
    expect(validateScriptDocumentV2(inserted).valid).toBe(true);
    const deps = visualOnlyDependencies();
    deps.build.forcePreviewVisuals = true;
    const compiled = compileTimelineV2(inserted, deps);
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) {
      expect(compiled.diagnostics).toContainEqual(expect.objectContaining({
        code: "RESEARCH_MEDIA_UNRESOLVED", entityId: researchId(860001),
      }));
    }
    expect(candidate).toEqual(before);
    expect(doc.activeDraft.blocks).toHaveLength(1);
  });

  it("refuses unresolved Research footage instead of timing it as a still, even with preview overrides", () => {
    const doc = visualOnlyDocument(researchOccurrence(730100, false));
    const deps = visualOnlyDependencies();
    deps.build.forcePreviewVisuals = true;
    const original = structuredClone(doc);
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) expect(compiled.diagnostics.map((d) => d.code)).toContain("RESEARCH_MEDIA_UNRESOLVED");
    const ready = needs(doc, deps);
    expect(ready.ok).toBe(false);
    if (!ready.ok) expect(ready.diagnostics.map((d) => d.code)).toContain("RESEARCH_MEDIA_UNRESOLVED");
    expect(doc).toEqual(original);
  });

  it("refuses a clip without transcript evidence in plain words wherever a build would show it", () => {
    const nested = (part: "slot" | "overlay") => {
      const note = researchNestedNote(731000);
      const slot = note.primaryVisualSequence!.slots[0]!;
      if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a base visual");
      if (part === "slot") {
        slot.payload.researchClip = plainLibraryClip();
        note.overlayEvents = [];
      } else {
        slot.payload = { kind: "on_camera", presenterChoiceId: null };
        note.overlayEvents[0]!.payload.researchClip = plainLibraryClip();
      }
      return note;
    };
    const attached = researchMirroredNote(731200, false);
    attached.attachedFootage!.clip.researchClip = plainLibraryClip();
    const mirror = attached.primaryVisualSequence!.slots[0]!;
    if (mirror.kind !== "content" || mirror.payload.kind !== "visual") throw new Error("Expected the mirror");
    mirror.payload.researchClip = plainLibraryClip();
    const { payload, visualOnlyTiming, researchClip } = plainOccurrence(731300);
    const stacked: VisualOnlyBlockV2 = { ...intentionalSlateBlock(), additionalVisuals: [{ payload, visualOnlyTiming, researchClip: researchClip! }] };
    const deps = visualOnlyDependencies();
    deps.build.forcePreviewVisuals = true;
    for (const row of [plainOccurrence(731400), nested("slot"), nested("overlay"), attached, stacked]) {
      const doc = visualOnlyDocument(plainOccurrence(731500));
      doc.activeDraft.blocks = [row];
      expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
      for (const result of [compileTimelineV2(doc, deps), needs(doc, deps)]) {
        expect(result).toMatchObject({ ok: false, diagnostics: [{ code: "RESEARCH_MEDIA_UNRESOLVED", entityId: row.id,
          message: 'The clip "Boats leave" can\'t be built yet. Its original is a file on someone\'s Mac, and builds can\'t ' +
            "use those files yet. Move it to the Stash to build the rest of the script." }] });
      }
    }
    expect(compileTimelineV2(visualOnlyDocument(plainOccurrence(731600, plainPlayerClip())), deps)).toMatchObject({
      ok: false, diagnostics: [{ message: expect.stringContaining('"Untitled clip" can\'t be built yet. It was placed without a transcript') as string }] });
  });

  it("continues to refuse active unresolved Research footage even when a separate clip is parked in Stash", () => {
    const doc = visualOnlyDocument(researchOccurrence(730300, false));
    const saved = researchOccurrence(730400, false);
    doc.stash = [{ id: id(730500), rows: [saved], supportingItems: [] }];
    doc.stashOutline = [{ rowId: saved.id, kind: "clip", parentRowId: null, sectionId: null }];
    const deps = visualOnlyDependencies();
    deps.build.forcePreviewVisuals = true;
    const before = structuredClone(doc);
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) expect(compiled.diagnostics.map((item) => item.code)).toContain("RESEARCH_MEDIA_UNRESOLVED");
    expect(doc).toEqual(before);
  });

  it("does not invent a source rate or substitute an unrelated media descriptor for a bound Research occurrence", () => {
    const clip = researchOccurrence(730200);
    const doc = visualOnlyDocument(clip);
    const deps = visualOnlyDependencies();
    const needsResult = needs(doc, deps);
    expect(needsResult.ok).toBe(false);
    if (!needsResult.ok) expect(needsResult.diagnostics.map((d) => d.code)).toContain("SOURCE_MAPPING_MISMATCH");
    const compiled = compileTimelineV2(doc, deps);
    // Compilation may generate a blocked report, but cannot produce a verified visual event.
    if (compiled.ok) {
      expect(compiled.report.diagnostics.some((d) => d.code === "SOURCE_MAPPING_MISMATCH" || d.code === "MISSING_OCCURRENCE_BINDING")).toBe(true);
      expect(compiled.manifest.events.some((event) => event.kind === "primary_visual")).toBe(false);
    } else expect(compiled.diagnostics.length).toBeGreaterThan(0);
  });
});

describe("Quote box compiler bindings", () => {
  it("emits one held image across adjacent quote rows with the same source and picture revision", () => {
    const { doc, deps } = quoteBoxFixture();
    const first = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const firstSlot = first.primaryVisualSequence!.slots[0];
    if (firstSlot?.kind !== "content" || firstSlot.payload.kind !== "visual") throw new Error("Missing pictured row.");
    firstSlot.payload.pictureKind = "image";
    firstSlot.payload.sourceUsage = null;
    firstSlot.payload.researchQuotePicture = { researchProjectId: id(80), ownerKind: "web_capture",
      ownerId: id(81), revisionId: id(82), original: {
        versionId: "retained-v1", sha256: "a".repeat(64), byteCount: 100, mimeType: "image/png", width: 10, height: 10,
      } };
    Object.assign(first.overlayEvents[0]!.quoteBox!, {
      researchProjectId: id(80), researchSourceId: id(83), researchQuoteUseId: id(84), researchQuoteVersion: 1,
    });

    const second = structuredClone(first);
    second.id = id(60);
    second.orderKey = "a1";
    second.tokens[0]!.id = id(61);
    second.primaryVisualSequence!.id = id(62);
    const secondSlot = second.primaryVisualSequence!.slots[0];
    if (secondSlot?.kind !== "content" || secondSlot.payload.kind !== "visual") throw new Error("Missing pictured row.");
    secondSlot.id = id(63);
    secondSlot.payload.payloadId = id(64);
    secondSlot.payload.source = { kind: "media_reference", mediaReferenceId: id(66) };
    const secondBox = second.overlayEvents[0]!;
    secondBox.id = id(67);
    secondBox.payload.payloadId = id(68);
    Object.assign(secondBox.quoteBox!, { researchQuoteId: id(69), researchQuoteUseId: id(85), backgroundPayloadId: id(64) });
    for (const point of [secondBox.timing.start, secondBox.timing.end]) {
      if (point?.kind !== "word" && point?.kind !== "audible_word_end") throw new Error("Missing quote range.");
      Object.assign(point.anchor, { blockId: second.id, tokenId: second.tokens[0]!.id });
    }
    doc.activeDraft.blocks.push(second);
    deps.document.textHash = digest("hello\nhello");

    const map = structuredClone(deps.narrationTimingMaps[0]!);
    map.blockId = second.id;
    map.tokens[0].tokenId = second.tokens[0]!.id;
    map.narrationAssetId = id(65);
    map.audio!.narrationAssetId = id(65);
    deps.narrationTimingMaps.push(map);
    const outgoing = deps.occurrenceResolutions[0]!;
    outgoing.selectedSourceRange = null;
    deps.occurrenceResolutions.push({ ...structuredClone(outgoing), payloadId: secondSlot.payload.payloadId,
      mediaReferenceId: id(66), owner: { kind: "primary_slot", sequenceId: second.primaryVisualSequence!.id, slotId: secondSlot.id },
      preparedMediaRequirementKey: "prep:second-quote" });
    const outgoingBinding = deps.preparedMedia[0]!;
    outgoingBinding.requestedRange = { sourceInFrame: 0, duration: { numerator: 1, denominator: 30 },
      preHandle: { numerator: 0, denominator: 1 }, postHandle: { numerator: 0, denominator: 1 } };
    outgoingBinding.verification.decodedFrameCount = 1;
    const incomingBinding = structuredClone(outgoingBinding);
    incomingBinding.requirementKey = "prep:second-quote";
    incomingBinding.originalSource.mediaReferenceId = id(66);
    deps.preparedMedia.push(incomingBinding);

    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
    expect(compiled.manifest.events.filter(({ kind }) => kind === "primary_visual")).toEqual([
      expect.objectContaining({ recordRange: { startFrame: 0, endFrame: 192 }, quoteBackgroundParts: [
        expect.objectContaining({ blockId: first.id, payloadId: firstSlot.payload.payloadId,
          recordRange: { startFrame: 0, endFrame: 96 } }),
        expect.objectContaining({ blockId: second.id, payloadId: secondSlot.payload.payloadId,
          recordRange: { startFrame: 96, endFrame: 192 } }),
      ] }),
    ]);
    expect(compiled.manifest.events.filter(({ kind }) => kind === "quote_box")).toHaveLength(2);
    expect(compiled.manifest.sources).toHaveLength(3); // One held image and two narration assets.
    expect(() => compareSecondaryTimingV2(compiled.manifest, compiled.manifest)).not.toThrow();

    secondSlot.payload.researchQuotePicture!.revisionId = id(86);
    const changedPicture = compileTimelineV2(doc, deps);
    if (!changedPicture.ok) throw new Error(JSON.stringify(changedPicture.diagnostics));
    expect(changedPicture.manifest.events.filter(({ kind }) => kind === "primary_visual")).toHaveLength(2);
  });

  it("compiles a quote graphic over its linked prepared background and keeps media-only needs pure", () => {
    const { doc, deps, backgroundPayloadId } = quoteBoxFixture();
    const needs = resolveMediaRequirementsV2(doc, {
      timing: deps.narrationTimingMaps,
      defaults: deps.authoringDefaults,
      sourceDescriptors: deps.occurrenceResolutions,
      frameRate: deps.timeline.frameRate,
    });
    expect(needs.ok, JSON.stringify(needs)).toBe(true);

    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.report.status).toBe("ready");
    const quote = compiled.manifest.events.find((event) => event.kind === "quote_box");
    const background = compiled.manifest.events.find((event) => event.provenance.payloadId === backgroundPayloadId);
    expect(quote).toMatchObject({
      trackId: "quote-graphics",
      trackRole: "overlay",
      provenance: { payloadId: null, sourceId: null },
      sourceRange: null,
      sourceTimeMapping: null,
      preparationBindingHash: null,
      audio: null,
    });
    expect(background).toBeDefined();
    expect(background!.recordRange.startFrame).toBeLessThanOrEqual(quote!.recordRange.startFrame);
    expect(background!.recordRange.endFrame).toBeGreaterThanOrEqual(quote!.recordRange.endFrame);
    expect(compiled.manifest.sources.some((source) => source.id === quote!.provenance.sourceId)).toBe(false);
  });

  it("carries enabled quote backgrounds to Resolve without changing placement", () => {
    const { doc, deps } = quoteBoxFixture();
    const plain = compileTimelineV2(doc, deps);
    if (!plain.ok) throw new Error("Expected the plain quote box to build");
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const box = row.overlayEvents[0]!;
    box.backgroundEffect = { enabled: true, blur: .015, darken: .4 };
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error("Expected the quote background to build");
    expect(compiled.report.readiness.release).toBe("ready");
    expect(compiled.report.diagnostics.some(item => item.code === "GRAPHIC_BACKGROUND_RESOLVE_UNAVAILABLE")).toBe(false);
    expect(compiled.manifest.events.find(event => event.kind === "quote_box")?.backgroundEffect).toEqual(box.backgroundEffect);
    expect(compiled.manifest.events.map(event => event.recordRange)).toEqual(plain.manifest.events.map(event => event.recordRange));
    box.backgroundEffect.enabled = false;
    const off = compileTimelineV2(doc, deps);
    expect(off.ok && off.manifest.events.find(event => event.kind === "quote_box")?.backgroundEffect).toBeUndefined();
  });

  it("carries the edited publication span from Research through compilation", () => {
    const { doc, deps, overlayId } = quoteBoxFixture();
    const citation = researchQuoteCitation({
      kind: "web_page", details: {},
      bibliography: { title: { value: "🔎 First account" }, publication: { value: "Café Nord" } },
    }, {});
    const refreshed = refreshResearchQuoteCitations(doc, new Map([[id(34), citation]]));
    const edited = editResearchQuoteUseCitation(refreshed, overlayId, { text: "🗞️ Edited lead. Café Nord." });
    const compiled = compileTimelineV2(edited, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
    const event = compiled.manifest.events.find((candidate) => candidate.kind === "quote_box");
    expect(event?.quoteBox).toMatchObject({
      citationText: "🗞️ Edited lead. Café Nord.", italicSpan: { start: 16, end: 25 },
      speakerName: "Ada Lovelace", speakerTitle: "Mathematician",
    });
  });

  it("blocks a quote whose linked background occurrence is missing without emitting fake media", () => {
    const { doc, deps, overlayId } = quoteBoxFixture();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    row.overlayEvents[0]!.quoteBox!.backgroundPayloadId = id(99);
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.report.status).toBe("blocked");
    const missingBackground = compiled.report.diagnostics.find((item) => item.code === "MISSING_OCCURRENCE_BINDING");
    expect(missingBackground?.entity.id).toBe(overlayId);
    expect(compiled.manifest.events.some((event) => event.kind === "quote_box")).toBe(false);
    expect(compiled.manifest.events.some((event) => event.provenance.overlayEventId === overlayId)).toBe(false);
  });

  it("keeps the independently authored Library quote box after its background card is removed", () => {
    const { doc, deps, overlayId } = quoteBoxFixture();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    Object.assign(row.overlayEvents[0]!.quoteBox!, {
      researchQuoteUseId: id(95), researchProjectId: id(96), researchSourceId: id(97), researchQuoteVersion: 1,
      backgroundPayloadId: id(99),
    });
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
    expect(compiled.manifest.events.some((event) => event.kind === "quote_box" &&
      event.provenance.overlayEventId === overlayId)).toBe(true);
  });

  it("builds a missing Library quote picture as a slate behind the independent quote box", () => {
    const { doc, deps, overlayId, backgroundPayloadId } = quoteBoxFixture();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    Object.assign(row.overlayEvents[0]!.quoteBox!, {
      researchQuoteUseId: id(95), researchProjectId: id(96), researchSourceId: id(97), researchQuoteVersion: 1,
    });
    const slot = row.primaryVisualSequence!.slots.find((item) =>
      item.kind === "content" && item.payload.kind === "visual" && item.payload.payloadId === backgroundPayloadId);
    if (slot?.kind !== "content") throw new Error("Missing quote background fixture.");
    slot.payload = { kind: "visual", payloadId: backgroundPayloadId, pictureKind: "unresolved_visual",
      source: { kind: "unresolved_visual", description: "Find a picture for this Research quote." },
      sourceUsage: null, audioPolicy: "mute" };
    deps.occurrenceResolutions = deps.occurrenceResolutions.filter((item) => item.payloadId !== backgroundPayloadId);
    deps.preparedMedia = [];
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status, JSON.stringify(compiled.report.diagnostics)).toBe("ready");
    expect(compiled.manifest.events.some((event) => event.kind === "quote_box" &&
      event.provenance.overlayEventId === overlayId)).toBe(true);
    expect(compiled.manifest.events.find((event) => event.kind === "placeholder")?.pictureTreatment).toEqual({
      kind: "slate", purpose: "unresolved", text: "Find a picture for this Research quote.",
    });
  });

  it("reports a timing repair when two quote boxes overlap on V4", () => {
    const { doc, deps } = quoteBoxFixture();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const second = structuredClone(row.overlayEvents[0]!);
    second.id = id(35);
    second.payload.payloadId = id(36);
    row.overlayEvents.push(second);
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status).toBe("blocked");
    const problem = compiled.report.diagnostics.find((item) => item.entity.id === second.id);
    expect(problem?.message).toContain("overlaps another graphic on V4");
    expect(problem?.recoveryActionKinds).toEqual(["repair_document"]);
  });

  it("reports a quote linked to a background above V4", () => {
    const { doc, deps, overlayId } = quoteBoxFixture();
    const { doc: withOverlay, deps: withOverlayDeps } = sharedPreparationFixture();
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const background = (withOverlay.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents[0]!;
    row.overlayEvents.push(background);
    row.overlayEvents[0]!.quoteBox!.backgroundPayloadId = background.payload.payloadId;
    deps.tracks.find((track) => track.id === "markers")!.index = 6;
    deps.tracks.push({ id: "overlay", kind: "video", index: 5, name: "Overlay" });
    deps.roles.overlayTrackIds.unshift("overlay");
    deps.occurrenceResolutions.push(withOverlayDeps.occurrenceResolutions[1]!);
    const compiled = compileTimelineV2(doc, deps);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    expect(compiled.report.status).toBe("blocked");
    const problem = compiled.report.diagnostics.find((item) => item.entity.id === overlayId);
    expect(problem?.message).toContain("must stay on a video track below");
  });

  it.each(["ready", "missing", "wrong-project", "wrong-sha", "duplicate", "legacy-only"] as const)(
    "requires the exact registered quote binding: %s", (mode) => {
      const { doc, deps, overlayId } = quoteBoxFixture();
      const quote = (doc.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents[0]!.quoteBox!;
      const revision = "revision_" + "a".repeat(24);
      const setting = digest("separate attribution template");
      Object.assign(quote, { templateProjectRevisionId: revision, templateRevision: setting });
      const binding = { projectId: doc.projectId, projectRevisionId: revision, settingSha256: setting,
        packageDigest: digest("package"), profileDigest: digest("profile"), receiptDigest: digest("receipt") };
      if (mode !== "legacy-only") deps.quoteBoxTemplateBindings = mode === "missing" ? [] : [binding];
      if (mode === "wrong-project") binding.projectId = id(99);
      if (mode === "wrong-sha") binding.settingSha256 = quoteBoxRevision;
      if (mode === "duplicate") deps.quoteBoxTemplateBindings!.push({ ...binding, receiptDigest: digest("other receipt") });
      const compiled = compileTimelineV2(doc, deps);
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
      expect(compiled.report.status).toBe(mode === "ready" ? "ready" : "blocked");
      const event = compiled.manifest.events.find((item) => item.kind === "quote_box");
      expect(event).toMatchObject({ quoteBox: quote, trackId: "quote-graphics" });
      if (mode !== "ready") {
        const code = ["missing", "legacy-only"].includes(mode) ? "QUOTE_BOX_TEMPLATE_MISSING" : "QUOTE_BOX_TEMPLATE_MISMATCH";
        expect(compiled.report.diagnostics.some(({ code: actual, entity }) => actual === code && entity?.id === overlayId)).toBe(true);
      }
    },
  );

  it("keeps the quote event visible in the report while blocking a missing installed template", () => {
    const { doc, deps } = quoteBoxFixture();
    deps.quoteBoxTemplateRevision = null;
    const compiled = compileTimelineV2(doc, deps);
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.report.status).toBe("blocked");
    expect(compiled.report.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "QUOTE_BOX_TEMPLATE_MISSING" }),
    ]));
    expect(compiled.manifest.events.some((event) => event.kind === "quote_box")).toBe(true);
  });
});

it("checkpoint B preserves the fixed interval and refuses insufficient selected frames", () => {
  const {document: clips, dependenciesFor} = researchTrimBuildFixture();
  const clip = clips.activeDraft.blocks[0] as VisualOnlyBlockV2;
  const doc = document();
  const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
  const sequence = row.primaryVisualSequence!;
  const slot = sequence.slots[0]!;
  if (slot.kind !== "content") throw new Error("Expected root content");
  const deps = dependencies();
  const rate = {numerator: 24000, denominator: 1001};
  deps.timeline.frameRate = rate;
  const descriptor = dependenciesFor(clips).occurrenceResolutions[0]!;
  descriptor.owner = {kind:"primary_slot", sequenceId:sequence.id, slotId:slot.id};
  descriptor.logicalSourceBounds.frameRate = rate;
  descriptor.sourceFrameMap.decodedPackageFrameRate = rate;
  descriptor.sourceFrameMap.packageVideoTimeBase = {numerator:1001, denominator:24000};
  const { pictureKind, source } = clip.payload;
  if (pictureKind !== "clip" || source.kind !== "media_reference") throw new Error("Expected resolved clip fixture");
  const run = (startFrame: number, endFrame: number) => {
    slot.payload = {
      ...structuredClone(clip.payload),
      pictureKind,
      source: structuredClone(source),
      audioPolicy: "mute",
      researchClip: structuredClone(clip.researchClip!),
      frameBinding: structuredClone(clip.frameBinding!),
      selectedSourceRange: {startFrame, durationFrames:endFrame-startFrame},
      sourceUsage: {sourceInFrame:startFrame},
    };
    descriptor.occurrenceSourceInFrame = startFrame;
    descriptor.selectedSourceRange = {startFrame,endFrame};
    return resolveMediaRequirementsV2(doc, {
      timing:deps.narrationTimingMaps, defaults:deps.authoringDefaults,
      sourceDescriptors:[descriptor], frameRate:rate,
    });
  };
  const baseline = run(12,108);
  const trimmed = run(24,60);
  expect(baseline.ok, JSON.stringify(baseline)).toBe(true);
  expect(trimmed).toMatchObject({ok:false,diagnostics:[{code:"SOURCE_INSUFFICIENT"}]});
});


it("checkpoint B complete clip media-end follows the selected exclusive out at fractional rate", () => {
  const { doc, deps } = completeClipBoundaryFixture([
    { value: "alpha", start: { numerator: 0, denominator: 1 } },
    { value: "beta", start: { numerator: 10, denominator: 1 } },
  ]);
  const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
  const root = row.primaryVisualSequence!.slots[0]!;
  if (root.kind !== "content" || root.payload.kind !== "visual") throw new Error("Expected clip");
  const descriptor = deps.occurrenceResolutions[0]!;
  root.payload.sourceUsage = { sourceInFrame: 50 };
  root.payload.selectedSourceRange = { startFrame: 50, durationFrames: 100 };
  descriptor.occurrenceSourceInFrame = 50;
  descriptor.selectedSourceRange = { startFrame: 50, endFrame: 150 };
  const frozen = JSON.stringify([doc, deps]);
  const needs = resolveMediaRequirementsV2(doc, {
    timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults,
    sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate,
  });
  expect(needs.ok, JSON.stringify(needs)).toBe(true);
  if (!needs.ok) throw new Error(JSON.stringify(needs));
  expect(needs.requirements[0]).toMatchObject({
    requiredSourceRange: { startFrame: 50, endFrame: 150 },
    recordRange: { startFrame: 0, endFrame: 96 },
    requestedRange: { sourceInFrame: 50, duration: { numerator: 4, denominator: 1 } },
  });
  expect(needs.requirements[1]?.recordRange.startFrame).toBe(96);
  expect(JSON.stringify([doc, deps])).toBe(frozen);
});

describe("#799 measured Speech placement", () => {
  function speechFixture() {
    const { doc, deps, span, timing } = wordMusicFixture();
    const binding = deps.musicBindings![0]!;
    delete doc.rowAudioSpans;
    deps.musicBindings = [];
    deps.roles.dialogueTrackId = "dialogue-a8";
    deps.tracks.push({ id: "dialogue-a8", kind: "audio", index: 8, name: "A8 Dialogue" });
    const source = { ...span.source, researchSelection: {
      researchProjectId: id(8001), sourceId: id(8002), sourceVersion: 2,
      itemId: id(8003), itemVersion: 3, title: "Named speech excerpt",
      startMs: 1000, endMs: 5000, playbackHash: digest("research playback"),
    } };
    const command: PlaceRowAudioV2 = { kind: "place_row_audio", role: "dialogue", cueId: span.id,
      expectedRevision: 0, point: timing.timelineIn, endPoint: timing.timelineOut,
      sourceInFrame: 12, sourceOutFrame: 90, acknowledgeNarrationOverlap: true };
    const bind = (cueId: string) => deps.musicBindings!.push({ ...binding, spanId: cueId, source });
    const compile = (document: ScriptDocumentV2) => {
      const result = compileTimelineV2(document, deps);
      if (!result.ok) throw new Error(JSON.stringify(result));
      return result;
    };
    return { doc, deps, source, command, bind, compile };
  }

  it("requires explicit confirmation, saves both measured pins, and restores the exact occurrence through Undo and reload", () => {
    const { doc, source, command, bind, compile } = speechFixture();
    const baseline = compile(doc);
    const session = createRowEditSessionV2(doc);
    const refused = session.apply({ ...command, acknowledgeNarrationOverlap: false }, 0, source);
    expect(refused.ok).toBe(false);
    expect(refused.diagnostics).toMatchObject([{ code: "SPEECH_NARRATION_OVERLAP" }]);
    expect(refused.document).toEqual(doc);
    expect(session.undoDepth).toBe(0);
    const result = session.apply(command, 0, source);
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.document.activeDraft).toEqual(doc.activeDraft);
    expect(result.document.rowAudioSpans![0]).toMatchObject({
      role: "dialogue", source, settings: { gainDb: -6, narrationOverlapAcknowledged: true },
      timing: { sourceInFrame: 12, sourceOutFrame: 90, timelineIn: command.point, timelineOut: command.endPoint },
    });
    expect(session.undoDepth).toBe(1);
    expect(session.apply(command, 0, source).ok).toBe(false);
    expect(session.undo().document.rowAudioSpans ?? []).toEqual([]);
    const restored = session.redo().document;
    const reloaded = JSON.parse(JSON.stringify(restored)) as ScriptDocumentV2;
    expect(reloaded.rowAudioSpans).toEqual(result.document.rowAudioSpans);
    bind(command.cueId);
    const built = compile(reloaded);
    expect(built.report.status).toBe("ready");
    expect(built.manifest.events.find((event) => event.kind === "row_audio")).toMatchObject({
      trackId: "dialogue-a8", trackRole: "dialogue",
      recordRange: { startFrame: 48, endFrame: 126 }, sourceRange: { startFrame: 12, endFrame: 90 },
      music: { gainDb: -6, fadeInFrames: 2, fadeOutFrames: 2, requestedEndFrame: 126 },
    });
    expect(built.manifest.events.filter((event) => event.kind !== "row_audio")).toEqual(baseline.manifest.events);
  });

  it("#800 uses logged clip audio without picture and moves a second overlapping use to a free track", () => {
    const { doc, deps, source, command, bind, compile } = speechFixture();
    const baseline = compile(doc);
    bind(command.cueId);
    const artifact = { mediaReferenceId: source.mediaReferenceId, artifactId: id(8107),
      artifactVersion: source.artifactVersion, contentHash: digest("logged clip WAV") };
    const logged = { ...artifact, researchClipAudio: {
      snapshot: { researchProjectId: id(8101), clipId: id(8102), clipVersion: 3, catalogVideoId: id(8103),
        video: { youtubeVideoId: "dQw4w9WgXcQ", canonicalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", title: "Synthetic logged clip" },
        loggedSelection: { trackId: id(8104), transcriptVersion: 2, firstSegmentId: id(8105), lastSegmentId: id(8106),
          transcriptStartMs: 12000, transcriptEndMs: 14000, exportStartMs: 12000, exportEndMs: 14000,
          text: "Generated excerpt", timingPrecision: "cue" as const }, englishText: "Generated excerpt" },
      cutHash: digest("cut"), probeHash: digest("probe"), sourceAudioHash: digest("stream"),
      streamIndex: 1, firstSample: 6000, endSample: 102000,
    } };
    const result = applyRowEditV2(doc, 0, { ...command, sourceInFrame: 0, sourceOutFrame: 48 }, undefined, logged);
    expect(result.ok).toBe(true);
    expect(result.document.activeDraft).toEqual(doc.activeDraft);
    const binding = deps.musicBindings![0]!;
    binding.source = logged;
    if (binding.status !== "ready") throw new Error("Expected ready audio fixture");
    binding.durationSamples = 96000;
    const built = compile(result.document);
    expect(built.report.status).toBe("ready");
    const audio = built.manifest.events.filter(event => event.kind === "row_audio");
    expect(audio).toHaveLength(1);
    expect(audio[0]).toMatchObject({ trackId: "dialogue-a8", trackRole: "dialogue",
      sourceRange: { startFrame: 0, endFrame: 48 }, recordRange: { startFrame: 48, endFrame: 96 },
      music: { requestedEndFrame: 126, audioHash: logged.contentHash } });
    // The two-second clip ends 30 frames before the selected word span.
    // Preserve the existing Speech warning rather than mistaking it for picture use.
    const warnings = built.manifest.events.filter(event => event.kind === "script_marker" &&
      event.marker?.supportingItemId === command.cueId);
    const message = "Speech selection synthetic.wav ends early at timeline frame 96; 30 frames are uncovered. Choose a longer source or shorten the word range if needed.";
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ trackRole: "marker", recordRange: { startFrame: 96, endFrame: 97 },
      marker: { supportingItemId: command.cueId, text: message }, sourceRange: null });
    expect(built.report.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({
      code: "MUSIC_SOURCE_SHORTER", message,
    })]));
    expect(built.manifest.events.filter(event => event.kind !== "row_audio" && event.eventId !== warnings[0]!.eventId)).toEqual(baseline.manifest.events);
    const second = { ...command, cueId: id(8110), expectedRevision: 1 };
    const collision = applyRowEditV2(result.document, 1, second, undefined, source);
    expect(collision.ok).toBe(true);
    bind(second.cueId);
    const both = compile(collision.document);
    expect(both.report.status).toBe("ready");
    expect(both.manifest.events.filter(event => event.kind === "row_audio").map(event => event.trackId).sort())
      .toEqual(["dialogue-a8", "music-a5"]);
  });

  it("#802 trims both Speech source bounds and retains acknowledgement, safety fades and Undo", () => {
    const { doc, source, command, bind, compile } = speechFixture();
    const session = createRowEditSessionV2(doc);
    const placed = session.apply(command, 0, source);
    expect(placed.ok).toBe(true);
    bind(command.cueId);
    const edit = { kind: "edit_saved_row_audio" as const, cueId: command.cueId, expectedRevision: session.revision };
    const invalid = session.apply({ ...edit, edit: { kind: "trim", sourceInFrame: 90, sourceOutFrame: 90 } });
    expect(invalid.ok).toBe(false);
    expect(session.document).toEqual(placed.document);
    const trimmed = session.apply({ ...edit, edit: { kind: "trim", sourceInFrame: 18, sourceOutFrame: 70 } });
    expect(trimmed.ok).toBe(true);
    expect(trimmed.document.rowAudioSpans![0]).toMatchObject({ source, settings: { narrationOverlapAcknowledged: true },
      timing: { sourceInFrame: 18, sourceOutFrame: 70, timelineIn: command.point, timelineOut: command.endPoint } });
    const gained = session.apply({ ...edit, expectedRevision: session.revision, edit: { kind: "gain", gainDb: -15 } });
    expect(gained.ok).toBe(true);
    const built = compile(gained.document);
    expect(built.report.status).toBe("ready");
    expect(built.manifest.events.find(event => event.kind === "row_audio")).toMatchObject({
      trackRole: "dialogue", recordRange: { startFrame: 48, endFrame: 100 }, sourceRange: { startFrame: 18, endFrame: 70 },
      music: { gainDb: -15, fadeInFrames: 2, fadeOutFrames: 2, requestedEndFrame: 126 },
    });
    expect(session.undo().document.rowAudioSpans).toEqual(trimmed.document.rowAudioSpans);
    expect(session.undo().document.rowAudioSpans).toEqual(placed.document.rowAudioSpans);
  });

  it("warns for short Speech, refuses an overlong window and builds overlapping Speech", () => {
    const { doc, source, command, bind, compile } = speechFixture();
    const short = applyRowEditV2(doc, 0, { ...command, sourceOutFrame: 42 }, undefined, source);
    expect(short.ok).toBe(true);
    bind(command.cueId);
    const compiled = compile(short.document);
    expect(compiled.report.status).toBe("ready");
    expect(compiled.manifest.events.find((event) => event.kind === "row_audio")).toMatchObject({
      sourceRange: { startFrame: 12, endFrame: 42 }, recordRange: { startFrame: 48, endFrame: 78 },
      music: { requestedEndFrame: 126 },
    });
    expect(compiled.report.diagnostics.some((item) => item.code === "MUSIC_SOURCE_SHORTER" && item.message.includes("48 frames are uncovered"))).toBe(true);
    const tooLong = applyRowEditV2(doc, 0, { ...command, sourceOutFrame: 91 }, undefined, source);
    expect(tooLong.ok).toBe(true);
    const blocked = compile(tooLong.document);
    expect(blocked.report.status).toBe("blocked");
    expect(blocked.manifest.events.some((event) => event.kind === "row_audio")).toBe(false);
    const second = { ...command, cueId: id(8010), expectedRevision: 1 };
    const collision = applyRowEditV2(short.document, 1, second, undefined, source);
    expect(collision.ok).toBe(true);
    bind(second.cueId);
    expect(compile(collision.document).report.status).toBe("ready");
  });
});

describe("#798 trusted Ambience word spans", () => {
  function fixture() {
    const { doc, deps } = transitionRowsFixture("cut");
    const [first, last] = doc.activeDraft.blocks as NarrationBlockV2[];
    const source = { mediaReferenceId: id(101), artifactId: id(102), artifactVersion: 1, contentHash: digest("generated ambience"),
      researchSelection: { researchProjectId: id(120), sourceId: id(121), sourceVersion: 1, itemId: id(122),
        itemVersion: 1, title: "Synthetic Ambience excerpt", startMs: 2000, endMs: 8250, playbackHash: digest("kept source") } };
    deps.tracks.push({ id: "ambience-a6", kind: "audio", index: 6, name: "A6 Ambience" },
      { id: "music-a5", kind: "audio", index: 5, name: "A5 Music" });
    deps.roles.ambienceTrackId = "ambience-a6";
    deps.roles.musicTrackId = "music-a5";
    const musicSource = { mediaReferenceId: id(109), artifactId: id(110), artifactVersion: 1, contentHash: digest("generated music") };
    doc.rowAudioSpans = [{ id: id(111), startRowId: first!.id, endRowId: last!.id, source: musicSource, settings: {} }];
    deps.musicBindings = [{ spanId: id(111), source: musicSource, status: "ready", displayFilename: "music.wav",
      sampleRate: 48000, channels: 1, durationSamples: 48000 * 10 }];
    function command(n = 103, revision = 0, exactEnd = false): Extract<PlaceRowAudioV2, { role: "ambience" }> {
      return { kind: "place_row_audio", role: "ambience", cueId: id(n), expectedRevision: revision, sourceInFrame: 5,
        point: { kind: "word", anchor: { blockId: first!.id, tokenId: first!.tokens[0]!.id, quotedWord: "hello", anchorVersion: 1, affinity: "before" } },
        endPoint: { kind: "word", anchor: { blockId: last!.id, tokenId: last!.tokens[0]!.id, quotedWord: "hello", anchorVersion: 1, affinity: "after" } },
        ...(exactEnd ? { exactEnd: true } : {}) };
    }
    function add(input: ScriptDocumentV2, cmd = command(), frames = 150) {
      const pin = { ...source, researchSelection: { ...source.researchSelection, endMs: 2000 + Math.floor(frames * 1000 / 24) } };
      const result = applyRowEditV2(input, input.rowEditRevision ?? 0, cmd, undefined, pin);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      deps.musicBindings!.push({ spanId: cmd.cueId, source: pin, status: "ready", displayFilename: "ambience.wav",
        sampleRate: 48000, channels: 1, durationSamples: frames * 2000 });
      return result.document;
    }
    function compile(input: ScriptDocumentV2) {
      const result = compileTimelineV2(input, deps);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      return result;
    }
    return { doc, deps, command, source, add, compile };
  }
  it("saves one independent two-row occurrence on A6, preserving overlapping A5 and narration", () => {
    const { doc, command, source, add, compile } = fixture();
    const baseline = compile(doc);
    const changed = add(doc);
    expect(changed.activeDraft).toEqual(doc.activeDraft);
    expect(changed.rowAudioSpans!.at(-1)).toMatchObject({ id: command().cueId, role: "ambience", source, settings: { gainDb: -18 } });
    const result = compile(changed);
    expect(result.report.status).toBe("ready");
    const event = result.manifest.events.find((item) => item.trackRole === "ambience");
    expect(event).toMatchObject({ kind: "row_audio", trackId: "ambience-a6",
      recordRange: { startFrame: 0, endFrame: 108 }, sourceRange: { startFrame: 5, endFrame: 113 },
      music: { gainDb: -18, fadeInFrames: 6, fadeOutFrames: 6, requestedEndFrame: 108 } });
    expect(result.manifest.events.filter((item) => item.trackRole !== "ambience")).toEqual(baseline.manifest.events);
  });
  it("#802 compiles an edited Ambience source offset and gain without changing its source or other tracks", () => {
    const { doc, command, add, compile } = fixture();
    const placed = add(doc);
    const original = compile(placed);
    const cueId = command().cueId;
    const gain = applyRowEditV2(placed, 1, { kind: "edit_saved_row_audio", cueId, expectedRevision: 1,
      edit: { kind: "gain", gainDb: -24 } });
    expect(gain.ok).toBe(true);
    const trim = applyRowEditV2(gain.document, 2, { kind: "edit_saved_row_audio", cueId, expectedRevision: 2,
      edit: { kind: "trim", sourceInFrame: 2 } });
    expect(trim.ok).toBe(true);
    expect(trim.document.rowAudioSpans!.at(-1)!.source).toEqual(placed.rowAudioSpans!.at(-1)!.source);
    const result = compile(trim.document);
    expect(result.report.status).toBe("ready");
    expect(result.manifest.events.find(item => item.trackRole === "ambience")).toMatchObject({
      recordRange: { startFrame: 0, endFrame: 108 }, sourceRange: { startFrame: 2, endFrame: 110 },
      music: { gainDb: -24, fadeInFrames: 6, fadeOutFrames: 6 },
    });
    expect(result.manifest.events.filter(item => item.trackRole !== "ambience"))
      .toEqual(original.manifest.events.filter(item => item.trackRole !== "ambience"));
  });
  it("trims to the real available frames, but refuses an unmet exact end pin", () => {
    const { doc, command, add, compile } = fixture();
    const changed = add(doc, command(), 10);
    const result = compile(changed);
    expect(result.report.status).toBe("ready");
    expect(result.manifest.events.find((item) => item.trackRole === "ambience")).toMatchObject({
      recordRange: { startFrame: 0, endFrame: 5 }, sourceRange: { startFrame: 5, endFrame: 10 },
      music: { fadeInFrames: 2, fadeOutFrames: 2, requestedEndFrame: 108 },
    });
    expect(result.report.diagnostics.some((item) => item.code === "MUSIC_SOURCE_SHORTER" && item.message.includes("Choose a longer source"))).toBe(true);
    const strict = fixture();
    const exact = strict.compile(strict.add(strict.doc, strict.command(103, 0, true), 10));
    expect(exact.report.status).toBe("blocked");
    expect(exact.manifest.events.some((item) => item.trackRole === "ambience")).toBe(false);
    expect(exact.report.diagnostics.some((item) => item.message.includes("exact Ambience end pin"))).toBe(true);
  });
  it("rejects untrusted and stale selections, and blocks a saved stale end but builds an overlapping cue", () => {
    const { doc, source, command, add, compile } = fixture();
    expect(applyRowEditV2(doc, 0, command()).ok).toBe(false);
    const stale = command();
    stale.endPoint.anchor.quotedWord = "gone";
    expect(applyRowEditV2(doc, 0, stale, undefined, source).ok).toBe(false);
    const changed = add(doc);
    const end = changed.rowAudioSpans!.at(-1)!.timing!.timelineOut!;
    if (end.kind !== "word") throw new Error("word pin");
    end.anchor.quotedWord = "gone";
    expect(compile(changed).report.status).toBe("blocked");
    end.anchor.quotedWord = "hello";
    const overlap = add(changed, command(104, 1));
    expect(compile(overlap).report.status).toBe("ready");
  });
});

describe("#1035 saved audio compatibility", () => {
  const word = (row: NarrationBlockV2, index: number, affinity: "before" | "after") => ({ kind: "word" as const,
    anchor: { blockId: row.id, tokenId: row.tokens[index]!.id, quotedWord: row.tokens[index]!.value, anchorVersion: row.version, affinity } });
  /** Saved records written by the shipped commands, one per role, plus a logged-clip Dialogue. */
  function legacyAudioFixture() {
    const { doc, deps, row, span: music } = wordMusicFixture();
    const second = doc.activeDraft.blocks[1] as NarrationBlockV2;
    const src = (name: string, n: number) => ({ mediaReferenceId: id(n), artifactId: id(n + 1), artifactVersion: 1, contentHash: digest(name) });
    const spans: RowAudioSpanIntentV2[] = [
      { ...music, settings: { gainDb: -12, fadeOutMs: 500 } },
      { id: id(1100), role: "effects", startRowId: row.id, endRowId: row.id, source: src("effect", 1101), settings: { gainDb: -24 },
        timing: { sourceInFrame: 0, sourceOutFrame: 24, timelineIn: word(row, 0, "before") } },
      { id: id(1102), role: "ambience", startRowId: row.id, endRowId: second.id, source: src("ambience", 1103), settings: { gainDb: -21, exactEnd: true },
        timing: { sourceInFrame: 0, timelineIn: word(row, 0, "before"), timelineOut: word(second, 3, "after") } },
      { id: id(1104), role: "dialogue", startRowId: row.id, endRowId: row.id, source: src("speech", 1105),
        settings: { gainDb: -6, narrationOverlapAcknowledged: true },
        timing: { sourceInFrame: 0, sourceOutFrame: 30, timelineIn: word(row, 1, "before"), timelineOut: word(row, 3, "after") } },
    ];
    doc.rowAudioSpans = spans;
    const bind = (span: RowAudioSpanIntentV2, samples: number) => ({ spanId: span.id, source: structuredClone(span.source), displayFilename: `${span.role}.wav`,
      status: "ready" as const, sampleRate: 48000 as const, channels: 1 as const, durationSamples: samples });
    deps.musicBindings = [deps.musicBindings![0]!, ...spans.slice(1).map((span) => bind(span, 48000 * 12))];
    deps.musicBindings[0]!.source = structuredClone(spans[0]!.source);
    for (const [role, index] of [["ambience", 6], ["effects", 7], ["dialogue", 8]] as const) {
      deps.roles[`${role}TrackId`] = `${role}-a${index}`;
      deps.tracks.push({ id: `${role}-a${index}`, kind: "audio", index, name: `A${index}` });
    }
    return { doc, deps, spans };
  }
  const audioEvents = (result: ReturnType<typeof compileTimelineV2>) => {
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    return result.manifest.events.filter((event) => event.kind === "row_audio" || event.kind === "music");
  };

  it("#1124 projects verified delivered timing for every saved cue role", () => {
    const { doc, deps, spans } = legacyAudioFixture();
    const events = audioEvents(compileTimelineV2(doc, deps));
    for (const span of spans) {
      const event = events.find(item => item.music?.spanId === span.id)!;
      const geometry = projectVerifiedRowAudioGeometryV2(doc, span.id, deps);
      expect(geometry).toMatchObject({ recordRange: event.recordRange, sourceRange: event.sourceRange,
        frameRate: deps.timeline.frameRate, fadeInFrames: event.music?.fadeInFrames, fadeOutFrames: event.music?.fadeOutFrames,
        gainDb: event.music?.gainDb });
      expect(geometry?.maxFadeMs).toBe(Math.min(8000, Math.floor((event.recordRange.endFrame - event.recordRange.startFrame) * 1000 / 48)));
      expect(verifiedRowAudioCandidateProblemV2(doc, span.id, deps)).toBeNull();
    }
    const stale = structuredClone(deps);
    stale.narrationTimingMaps[0]!.blockRevision++;
    expect(projectVerifiedRowAudioGeometryV2(doc, spans[1]!.id, stale)).toBeNull();
    const wrongSource = structuredClone(deps);
    wrongSource.musicBindings![1]!.source.contentHash = digest("wrong source");
    expect(projectVerifiedRowAudioGeometryV2(doc, spans[1]!.id, wrongSource)).toBeNull();
  });

  it("#1124 projects current word pins for explicit legacy and fixed-length conversion", () => {
    const { doc, deps, spans } = legacyAudioFixture();
    const first = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const speech = spans[3]!;
    const legacy = projectVerifiedRowAudioGeometryV2(doc, speech.id, deps);
    expect(legacy?.modeTimelineIn).toEqual(speech.timing!.timelineIn);
    expect(legacy?.modeTimelineOut).toEqual(speech.timing!.timelineOut);
    const effect = spans[1]!;
    const fixed = projectVerifiedRowAudioGeometryV2(doc, effect.id, deps);
    expect(fixed?.modeTimelineIn).toEqual(word(first, 0, "before"));
    // A calculated boundary in the gap is not assigned an invented spoken word.
    expect(fixed?.modeTimelineOut).toBeNull();
    const music = spans[0]!;
    deps.rowAudioLowAttenuationDb = -21.5;
    music.settings = { gainDb: -12, level: "low" };
    expect(projectVerifiedRowAudioGeometryV2(doc, music.id, deps)?.gainDb).toBe(-33.5);
  });

  it("#1124 refuses a paired fade beyond half the source-shortened or program-clipped cue", () => {
    const { doc, deps, spans } = legacyAudioFixture();
    const music = spans[0]!;
    const binding = deps.musicBindings![0]!;
    if (binding.status !== "ready") throw new Error("Expected a verified source");
    binding.durationSamples = 48000;
    music.settings = { gainDb: -12 };
    const short = projectVerifiedRowAudioGeometryV2(doc, music.id, deps);
    expect(short).toMatchObject({ sourceFrames: 24, sourceDurationMs: 1000, maxFadeMs: 500 });
    expect(short?.warnings.length).toBeGreaterThan(0);
    const candidate = (fadeOutMs: number) => applyRowEditV2(doc, 0, { kind: "edit_saved_row_audio", cueId: music.id,
      expectedRevision: 0, edit: { kind: "fades", fadeInMs: 0, fadeOutMs } });
    const valid = candidate(500);
    expect(valid.ok).toBe(true);
    expect(verifiedRowAudioCandidateProblemV2(valid.document, music.id, deps)).toBeNull();
    const invalid = candidate(501);
    expect(invalid.ok).toBe(true); // the row command alone cannot see clipping
    expect(verifiedRowAudioCandidateProblemV2(invalid.document, music.id, deps)).not.toBeNull();
    music.settings = { gainDb: -12, fadeOutMs: 750 };
    expect(projectMusicCueSettingsV2(doc, music.id, deps)).not.toBeNull(); // preserve classic single-fade behavior
    expect(verifiedRowAudioCandidateProblemV2(doc, music.id, deps)).toContain("half the playable cue");
    // The writer can still open the cue, see what was saved and the limit, and fix it.
    music.settings = { gainDb: -12, fadeInMs: 750, fadeOutMs: 0 };
    expect(JSON.stringify(compileTimelineV2(doc, deps))).toContain("Each audio fade can be at most half");
    expect(projectVerifiedRowAudioGeometryV2(doc, music.id, deps)).toMatchObject({ fadesTooLong: true, maxFadeMs: 500,
      fadeInFrames: 18, fadeOutFrames: 0, sourceRange: short!.sourceRange });
    expect(short?.fadesTooLong).toBe(false);

    binding.durationSamples = 48000 * 30;
    music.settings = { gainDb: -12 };
    const first = doc.activeDraft.blocks[0] as NarrationBlockV2;
    music.timing = { sourceInFrame: 0, sourceOutFrame: 600, timelineIn: word(first, 0, "before") };
    music.startRowId = first.id; music.endRowId = first.id;
    const clipped = projectVerifiedRowAudioGeometryV2(doc, music.id, deps);
    expect(clipped?.recordRange.endFrame).toBeLessThan(600);
    expect(clipped?.warnings.length).toBeGreaterThan(0);
    expect(clipped?.maxFadeMs).toBeLessThan(8000);
    const tooLong = candidate(clipped!.maxFadeMs + 1);
    expect(tooLong.ok).toBe(true);
    expect(verifiedRowAudioCandidateProblemV2(tooLong.document, music.id, deps)).not.toBeNull();
  });

  it("round-trips a saved Low choice while preserving a legacy Music cue's Full gain", () => {
    const { doc, span } = wordMusicFixture();
    const legacy = { ...span, settings: { gainDb: -9 } };
    const saved = { ...legacy, settings: { ...legacy.settings, level: "low" as const } };
    const loaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2({ ...doc, rowAudioSpans: [saved] }));
    if (!loaded.ok) throw new Error(JSON.stringify(loaded.diagnostics));
    const low = loaded.document.rowAudioSpans![0]!;
    expect(low).toEqual(saved);
    expect(rowAudioLevelGainDbV2(low)).toEqual({ ok: true, offsetDb: -24 });
    const repeatedLow = { ...low, settings: { ...low.settings, level: "low" as const } };
    expect(repeatedLow).toEqual(low);
    expect(rowAudioLevelGainDbV2(repeatedLow)).toEqual({ ok: true, offsetDb: -24 });
    expect(rowAudioLevelGainDbV2(low, undefined, -10)).toEqual({ ok: true, offsetDb: -19 });
    expect(low.settings).toEqual({ gainDb: -9, level: "low" });

    const full = structuredClone(low);
    delete full.settings.level;
    expect(full).toEqual(legacy);
    expect(rowAudioLevelGainDbV2(full)).toEqual({ ok: true, offsetDb: -9 });
  });

  it("rejects Off as a saved audio cue level", () => {
    const { doc, span } = wordMusicFixture();
    const off = { ...span, settings: { ...span.settings, level: "off" } };
    const loaded = deserializeAuthoringDocumentV2(JSON.stringify({ ...doc, rowAudioSpans: [off] }));
    if (loaded.ok) throw new Error("Off unexpectedly loaded as a cue level");
    expect(loaded.diagnostics.map(({ code }) => code)).toContain("SCHEMA_INVALID");
  });

  const MUSIC_RANGE = { startFrame: 0, endFrame: 192 }, MUSIC_SOURCE = { startFrame: 0, endFrame: 192 };
  const AMBIENCE_RANGE = { startFrame: 0, endFrame: 138 }, AMBIENCE_SOURCE = { startFrame: 0, endFrame: 138 };
  it("loads and compiles every role with saved gain, timing, route and acknowledgment unchanged", () => {
    const { doc, deps, spans } = legacyAudioFixture();
    const saved = JSON.stringify(doc);
    const reloaded = JSON.parse(saved) as ScriptDocumentV2;
    expect(validateScriptDocumentV2(reloaded).valid).toBe(true);
    const built = compileTimelineV2(reloaded, deps);
    expect(built.ok && built.report.status, JSON.stringify(built.ok ? built.report.diagnostics : built)).toBe("ready");
    const events = audioEvents(built);
    const byRole = (role: string) => events.find((event) => event.trackRole === role);
    expect(events.map((event) => event.trackRole).sort()).toEqual(["ambience", "dialogue", "effects", "music"]);
    expect(byRole("music")).toMatchObject({ trackId: "music-a5", music: { gainDb: -12, fadeOutFrames: 12 },
      recordRange: MUSIC_RANGE, sourceRange: MUSIC_SOURCE });
    expect(byRole("ambience")).toMatchObject({ trackId: "ambience-a6", music: { gainDb: -21, fadeInFrames: 6, fadeOutFrames: 6 },
      recordRange: AMBIENCE_RANGE, sourceRange: AMBIENCE_SOURCE });
    expect(byRole("effects")).toMatchObject({ trackId: "effects-a7", music: { gainDb: -24, fadeInFrames: 1, fadeOutFrames: 1 },
      recordRange: { startFrame: 0, endFrame: 24 }, sourceRange: { startFrame: 0, endFrame: 24 } });
    expect(byRole("dialogue")).toMatchObject({ trackId: "dialogue-a8", music: { gainDb: -6, fadeInFrames: 2, fadeOutFrames: 2 },
      recordRange: { startFrame: 12, endFrame: 42 }, sourceRange: { startFrame: 0, endFrame: 30 } });
    // Compiling never rewrites the saved document or its acknowledgment.
    expect(JSON.stringify(reloaded)).toBe(saved);
    expect(reloaded.rowAudioSpans).toEqual(spans);
    expect(rowAudioOverlapProvenanceV2(reloaded.rowAudioSpans![3]!)).toEqual({ kind: "writer_acknowledged" });
    for (const span of reloaded.rowAudioSpans!) expect(validateRowAudioCueV2(span)).toEqual([]);
  });

  it("accepts signed logged-clip overlap without fabricating a writer acknowledgment", () => {
    const { doc, deps } = legacyAudioFixture();
    const speech = doc.rowAudioSpans![3]!;
    speech.settings = { gainDb: -6 };
    const missing = compileTimelineV2(doc, deps);
    expect(missing.ok && missing.report.status).toBe("blocked");
    expect(audioEvents(missing).map((event) => event.trackRole)).not.toContain("dialogue");
    // The exact span the planner emits for a logged clip, with a matching ready binding.
    const clip = { ...speech.source, researchClipAudio: { snapshot: snapshotResearchCandidateV2(researchCandidate()),
      cutHash: digest("cut"), probeHash: digest("probe"), sourceAudioHash: digest("stream"), streamIndex: 1, firstSample: 6000, endSample: 198000 } };
    const first = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const plan = planDirectClipAudioV2(clip, { kind: "place_direct_clip_audio", cueId: speech.id, expectedRevision: 0,
      point: word(first, 1, "before"), endPoint: word(first, 3, "after"), sourceInFrame: 0, overlap: { kind: "allow_overlap" } });
    if (!plan.ok) throw new Error(plan.message);
    doc.rowAudioSpans![3] = plan.span;
    deps.musicBindings![3] = { ...deps.musicBindings![3]!, source: structuredClone(clip) };
    const policy = compileTimelineV2(doc, deps);
    expect(policy.ok && policy.report.status).toBe("ready");
    expect(audioEvents(policy).find((event) => event.trackRole === "dialogue")).toMatchObject({
      recordRange: { startFrame: 12, endFrame: 42 }, sourceRange: { startFrame: 0, endFrame: 30 },
      music: { gainDb: -6, fadeInFrames: 0, fadeOutFrames: 0 },
    });
    expect(doc.rowAudioSpans![3].settings).not.toHaveProperty("narrationOverlapAcknowledged");
  });

  it("blocks a four-pin Dialogue cue that carries both overlapPolicy and a true acknowledgment, on the settings allowlist alone", () => {
    const { doc, deps } = legacyAudioFixture();
    const speech = doc.rowAudioSpans![3]!;
    expect(speech.settings.narrationOverlapAcknowledged).toBe(true);
    (speech.settings as Record<string, unknown>).overlapPolicy = "allow_overlap";
    const result = compileTimelineV2(doc, deps);
    expect(result.ok && result.report.status).toBe("blocked");
    expect(result.ok && result.report.diagnostics.some((item) => item.message.includes("narration overlap acknowledgement"))).toBe(true);
    expect(audioEvents(result).map((event) => event.trackRole)).not.toContain("dialogue");
  });

  it("builds each three-pin combination for every role and keeps the legacy four-pin Dialogue window", () => {
    const base = legacyAudioFixture();
    const ready = compileTimelineV2(base.doc, base.deps);
    expect(ready.ok && ready.report.status).toBe("ready");
    const first = base.doc.activeDraft.blocks[0] as NarrationBlockV2, second = base.doc.activeDraft.blocks[1] as NarrationBlockV2;
    type Pin = "sourceIn" | "sourceOut" | "scriptIn" | "scriptOut";
    const pins = (sourceOut: number, scriptIn: ReturnType<typeof word>, scriptOut: ReturnType<typeof word>): Record<Pin, MusicCueTimingV2> => ({
      sourceIn: { sourceInFrame: 0 }, sourceOut: { sourceOutFrame: sourceOut }, scriptIn: { timelineIn: scriptIn }, scriptOut: { timelineOut: scriptOut } });
    const roles = [
      { role: "music", index: 0, pins: pins(42, word(first, 0, "before"), word(first, 3, "after")) },
      { role: "effects", index: 1, pins: pins(42, word(first, 0, "before"), word(first, 3, "after")) },
      { role: "ambience", index: 2, pins: pins(138, word(first, 0, "before"), word(second, 3, "after")) },
      { role: "dialogue", index: 3, pins: pins(30, word(first, 1, "before"), word(first, 3, "after")) },
    ] as const;
    const order: Pin[] = ["sourceIn", "sourceOut", "scriptIn", "scriptOut"];
    const allRoles = ["ambience", "dialogue", "effects", "music"];
    const outcome = (index: number, role: string, chosen: Pin[], pinSet: Record<Pin, MusicCueTimingV2>) => {
      const copy = structuredClone(base.doc);
      const cue = copy.rowAudioSpans![index]!;
      const timing = Object.assign({}, ...chosen.map((pin) => pinSet[pin])) as MusicCueTimingV2;
      cue.timing = timing;
      if (timing.timelineIn?.kind === "word" && !timing.timelineOut) cue.endRowId = timing.timelineIn.anchor.blockId;
      if (timing.timelineOut?.kind === "word" && !timing.timelineIn) cue.startRowId = timing.timelineOut.anchor.blockId;
      const result = compileTimelineV2(copy, base.deps);
      const emitted: string[] = result.ok ? audioEvents(result).map((event) => event.trackRole).sort() : [];
      const codes = (result.ok ? result.report.diagnostics : result.diagnostics).map((item) => item.code);
      const status = result.ok ? result.report.status : "invalid";
      const layer = !result.ok ? "schema" : emitted.includes(role) ? "builds" : codes.includes("MUSIC_SPAN_INVALID") ? "compiler" : "other";
      return { layer, status, emitted, codes };
    };
    // The reported status, the edited cue's diagnostic and the cues that still emit, per layer.
    const detail = (layer: string) => layer === "schema" ? { layer, status: "invalid", emitted: [], codes: ["SCHEMA_INVALID", "SCHEMA_INVALID"] }
      : { layer, status: "ready", emitted: allRoles, codes: [] };
    // Every role, every three-pin combination, and all four pins. The doc table lists exactly this.
    const expected: Record<string, Record<string, string>> = {
      music: { "": "schema", sourceIn: "builds", sourceOut: "builds", scriptIn: "builds", scriptOut: "builds" },
      effects: { "": "schema", sourceIn: "builds", sourceOut: "builds", scriptIn: "builds", scriptOut: "builds" },
      ambience: { "": "schema", sourceIn: "builds", sourceOut: "builds", scriptIn: "builds", scriptOut: "builds" },
      dialogue: { "": "builds", sourceIn: "builds", sourceOut: "builds", scriptIn: "builds", scriptOut: "builds" },
    };
    // Key = the pin left out ("" = all four are saved). Effects builds without Script Out; Ambience without Source Out.
    const left = (pin: Pin) => order.filter((item) => item !== pin);
    // The doc table says the same thing: its row for each role and pin set starts with the layer that decides it.
    const doc = readFileSync(new URL("../docs/row-audio-single-cue.md", import.meta.url), "utf8");
    const label: Record<Pin, string> = { sourceIn: "Source In", sourceOut: "Source Out", scriptIn: "Script In", scriptOut: "Script Out" };
    const docResult = (role: string, chosen: Pin[]) => {
      const pinText = chosen.length === 4 ? "all four" : chosen.map((pin) => label[pin]).join(" + ");
      const line = doc.split("\n").find((item) => item.startsWith(`| ${role[0]!.toUpperCase()}${role.slice(1)} | ${pinText} |`));
      return line?.split("|")[3]?.trim().match(/^(builds|schema|compiler)/)?.[1];
    };
    for (const { role, index, pins: pinSet } of roles) {
      expect(outcome(index, role, order, pinSet), `${role}, all four pins`).toEqual(detail(expected[role]![""]!));
      expect(docResult(role, order), `doc: ${role}, all four pins`).toBe(expected[role]![""]);
      for (const omitted of order) {
        expect(outcome(index, role, left(omitted), pinSet), `${role} without ${omitted}`).toEqual(detail(expected[role]![omitted]!));
        expect(docResult(role, left(omitted)), `doc: ${role} without ${omitted}`).toBe(expected[role]![omitted]);
      }
    }
  });

  it("delivers independent fades and signed Low gain for every cue role", () => {
    const { doc, deps, spans } = legacyAudioFixture();
    deps.rowAudioLowAttenuationDb = -10;
    for (const span of spans) Object.assign(span.settings, { level: "low", fadeInMs: 375, fadeOutMs: 0 });
    const result = compileTimelineV2(doc, deps);
    expect(result.ok && result.report.status).toBe("ready");
    expect(audioEvents(result).map((event) => [event.trackRole, event.music?.gainDb, event.music?.fadeInFrames, event.music?.fadeOutFrames]).sort())
      .toEqual([["ambience", -31, 9, 0], ["dialogue", -16, 9, 0], ["effects", -34, 9, 0], ["music", -22, 9, 0]]);
    const defaults = { ...deps };
    delete defaults.rowAudioLowAttenuationDb;
    const defaultBuild = compileTimelineV2(doc, defaults);
    expect(audioEvents(defaultBuild).find(event => event.trackRole === "effects")?.music?.gainDb).toBe(-39);
    expect(spans[1]!.settings.gainDb).toBe(-24);
    expect(result.ok && result.report.dependenciesHash).not.toEqual(defaultBuild.ok && defaultBuild.report.dependenciesHash);

    deps.rowAudioLowAttenuationDb = -60;
    const floor = compileTimelineV2(doc, deps);
    expect(audioEvents(floor)).toEqual([]);
    expect(floor.ok && floor.report.diagnostics.some(item => item.message.includes("below the -60 dB floor"))).toBe(true);
    deps.rowAudioLowAttenuationDb = -10;
    spans[1]!.settings.fadeOutMs = 501;
    const long = compileTimelineV2(doc, deps);
    expect(audioEvents(long).some(event => event.trackRole === "effects")).toBe(false);
    expect(long.ok && long.report.diagnostics.some(item => item.message.includes("half the playable cue"))).toBe(true);
  });

  const treatment = { defaultFadeMs: { music: 1000, ambience: 500, effects: 0, dialogue: 0 }, speechOverNarration: "warn" as const };
  it("#646 only adds level points with the frozen ducking input", () => {
    const { doc, deps, spans } = legacyAudioFixture();
    const before = compileTimelineV2(doc, deps);
    const after = compileTimelineV2(doc, { ...deps, rowAudioDucking: "speech-v1" });
    if (!before.ok || !after.ok) throw new Error(JSON.stringify({ before, after }));
    expect(after.report.status).toBe("ready");
    expect(before.manifest.events.every((event) => event.music?.levelPoints === undefined)).toBe(true);
    expect(after.manifest.events.find((event) => event.trackRole === "music")?.music?.levelPoints).toEqual([
      { frameOffset: 0, gainMilliDb: -18_000 }, { frameOffset: 192, gainMilliDb: -18_000 },
    ]);
    expect(after.manifest.events.find((event) => event.trackRole === "ambience")?.music?.levelPoints).toEqual([
      { frameOffset: 0, gainMilliDb: -24_000 }, { frameOffset: 138, gainMilliDb: -24_000 },
    ]);
    expect(after.manifest.events.filter((event) => event.trackRole !== "music" && event.trackRole !== "ambience"))
      .toEqual(before.manifest.events.filter((event) => event.trackRole !== "music" && event.trackRole !== "ambience"));

    spans[0]!.settings.level = "low";
    const low = audioEvents(compileTimelineV2(doc, { ...deps, rowAudioDucking: "speech-v1" })).find((event) => event.trackRole === "music")?.music;
    expect(low).toMatchObject({ gainDb: -27 });
    expect(low).not.toHaveProperty("levelPoints");
  });

  const fades = (result: ReturnType<typeof compileTimelineV2>, role: string) => {
    const music = audioEvents(result).find((event) => event.trackRole === role)?.music;
    return music && [music.fadeInFrames, music.fadeOutFrames];
  };

  it("#646 fills unsaved fades from the frozen treatment and keeps the old ones without it", () => {
    const { doc, deps, spans } = legacyAudioFixture();
    spans[0]!.settings = { gainDb: -12 };
    const before = compileTimelineV2(doc, deps);
    expect(["music", "ambience", "effects", "dialogue"].map((role) => fades(before, role))).toEqual([[6, 6], [6, 6], [1, 1], [2, 2]]);
    const after = compileTimelineV2(doc, { ...deps, rowAudioTreatment: treatment });
    expect(["music", "ambience", "effects", "dialogue"].map((role) => fades(after, role))).toEqual([[24, 24], [12, 12], [0, 0], [0, 0]]);
    // Everything but fades, the speech warning and the input hash stays put.
    const strip = (result: typeof after) => audioEvents(result).map((event) => ({ ...event, music: { ...event.music, fadeInFrames: 0, fadeOutFrames: 0 } }));
    expect(strip(after)).toEqual(strip(before));
  });

  it("#646 keeps every saved fade and shortens only the default to fit", () => {
    const { doc, deps, spans } = legacyAudioFixture();
    const build = (settings: RowAudioSpanIntentV2["settings"], frames = 48) => {
      spans[0]!.settings = settings;
      spans[0]!.timing = { sourceInFrame: 0, sourceOutFrame: frames, timelineIn: { kind: "frame", frame: 0 } };
      const result = compileTimelineV2(doc, { ...deps, rowAudioTreatment: treatment });
      expect(result.ok && result.report.status).toBe("ready");
      return fades(result, "music");
    };
    expect(build({ fadeInMs: 0, fadeOutMs: 0 })).toEqual([0, 0]);
    expect(build({ fadeInMs: 0 })).toEqual([0, 24]);
    expect(build({ fadeOutMs: 500 })).toEqual([24, 12]);
    expect(build({ fadeInFrames: 6 })).toEqual([6, 24]);
    // An earlier Music record may save a fade-out as long as the whole cue; Resolve holds one frame less.
    expect(build({ fadeOutMs: 2000 })).toEqual([0, 47]);
    expect(build({}, 15)).toEqual([7, 7]);
    expect(build({}, 1)).toEqual([0, 0]);
  });

  it("#646 warns once about speech over narration instead of refusing it", () => {
    const { doc, deps, spans } = legacyAudioFixture();
    const speech = spans[3]!;
    speech.settings = { gainDb: -6 };
    const refused = compileTimelineV2(doc, deps);
    expect(fades(refused, "dialogue")).toBeUndefined();
    expect(refused.ok && refused.report.status).toBe("blocked");
    const treated = { ...deps, rowAudioTreatment: treatment };
    const warnings = (result: ReturnType<typeof compileTimelineV2>) => {
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      expect(result.report.status).toBe("ready");
      return result.report.diagnostics.filter((item) => item.code === "SPEECH_OVER_NARRATION");
    };
    const warned = compileTimelineV2(doc, treated);
    expect(warnings(warned)).toMatchObject([{ severity: "warning", entity: { id: speech.id }, recoveryActionKinds: ["none"] }]);
    expect(audioEvents(warned).find((event) => event.trackRole === "dialogue")?.music?.gainDb).toBe(-6);
    if (!warned.ok) throw new Error("unreachable");
    const start = audioEvents(warned).find((event) => event.trackRole === "dialogue")!.recordRange.startFrame;
    expect(warned.manifest.events.find((event) => event.marker?.supportingItemId === speech.id)?.recordRange.startFrame).toBe(start);
    // An earlier acknowledgment still builds, and the overlap is still reported.
    speech.settings = { gainDb: -6, narrationOverlapAcknowledged: true };
    expect(warnings(compileTimelineV2(doc, treated))).toHaveLength(1);
    expect(warnings(compileTimelineV2(doc, deps))).toHaveLength(0);
    speech.settings = { gainDb: -6, narrationOverlapAcknowledged: false };
    const contradictory = compileTimelineV2(doc, treated);
    expect(contradictory.ok && contradictory.report.status).toBe("blocked");
  });

  it("#646 lets a section marker win the frame where overlapping speech starts", () => {
    const { doc, deps, spans } = legacyAudioFixture();
    const speech = spans[3]!;
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    speech.timing = { sourceInFrame: 0, timelineIn: word(row, 0, "before"), timelineOut: word(row, 3, "after") };
    speech.settings = {};
    doc.activeDraft.blocks.unshift({ type: "section", id: id(1190), title: "Act one", orderKey: "Zz", version: 1 });
    const result = compileTimelineV2(doc, { ...deps, rowAudioTreatment: treatment });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.report.status, JSON.stringify(result.report.diagnostics)).toBe("ready");
    const speechStart = audioEvents(result).find((event) => event.trackRole === "dialogue")!.recordRange.startFrame;
    const markers = result.manifest.events.filter((event) => event.kind === "script_marker" && event.recordRange.startFrame === speechStart);
    expect(markers.map((event) => event.marker?.supportingItemId)).toEqual([id(1190)]);
    expect(result.report.diagnostics.filter((item) => item.code === "SPEECH_OVER_NARRATION")).toHaveLength(1);
  });

  it("keeps the range end pinned when a source runs short at the start", () => {
    const { doc, deps, spans } = legacyAudioFixture();
    spans[0]!.timing = { sourceOutFrame: 12, timelineIn: { kind: "frame", frame: 10 }, timelineOut: { kind: "frame", frame: 40 } };
    delete spans[0]!.settings.fadeOutMs;
    const build = compileTimelineV2(doc, deps);
    if (!build.ok) throw new Error(JSON.stringify(build.diagnostics));
    const { manifest, report } = build;
    expect(manifest.events.find((event) => event.trackRole === "music")).toMatchObject({
      recordRange: { startFrame: 28, endFrame: 40 }, sourceRange: { startFrame: 0, endFrame: 12 },
    });
    expect(report.diagnostics.find(item => item.code === "MUSIC_SOURCE_SHORTER")?.message).toContain("18 frames uncovered at the start");
    expect(manifest.events.find(event => event.marker?.supportingItemId === spans[0]!.id)).toMatchObject({
      kind: "script_marker", recordRange: { startFrame: 10, endFrame: 11 },
    });
  });
});

describe("#943 compiler encodedBars intent", () => {
  type Framing = "contain" | "cover" | "native";
  type ExpectedBars =
    | { mode: "detect_and_fill" }
    | { mode: "keep"; reason: "explicit_framing" | "framing_ambiguous" |
        "motion_route_unproven" | "still_route_unproven" };
  type Input = { doc: ScriptDocumentV2; deps: CompilerDependenciesV2 };
  type Motion = NonNullable<CompilerDependenciesV2["authoringDefaults"]["imageMotionDefault"]>;
  const nativeMotion: Motion = {
    mode: "native_dynamic_zoom",
    start: { focusX: 0.5, focusY: 0.5, scale: 1.05 },
    end: { focusX: 0.5, focusY: 0.5, scale: 1.2 },
    easing: "linear",
  };
  const none: Motion = { mode: "none" };
  const keep = (reason: Extract<ExpectedBars, { mode: "keep" }>["reason"]): ExpectedBars =>
    ({ mode: "keep", reason });
  const explicit = keep("explicit_framing");

  function frozen(name: string): Input {
    const input = JSON.parse(readFileSync(
      fixture(`issue_173/compiler/${name}.input.golden.json`), "utf8"
    )) as { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
    return { doc: input.document, deps: input.dependencies };
  }

  function narratedPayloads(doc: ScriptDocumentV2) {
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const slot = row.primaryVisualSequence!.slots[0]!;
    const overlay = row.overlayEvents[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual" ||
        overlay.payload.kind !== "visual") throw new Error("Expected two media-backed visuals");
    return [slot.payload, overlay.payload] as const;
  }

  function visualOnlyPayload(doc: ScriptDocumentV2) {
    const block = doc.activeDraft.blocks[0] as VisualOnlyBlockV2;
    if (block.type !== "visual_only" || block.payload.kind !== "visual") {
      throw new Error("Expected a visual-only media payload");
    }
    return block.payload;
  }

  function compileReady({ doc, deps }: Input) {
    const result = compileTimelineV2(doc, deps);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.report.status, JSON.stringify(result.report.diagnostics)).toBe("ready");
    return result;
  }

  type Target = {
    kind: "primary_visual" | "overlay_visual";
    payloadId: string;
    bars: ExpectedBars;
    motion?: Motion["mode"];
  };

  function assertMatrix(input: Input, targets: readonly Target[]) {
    for (const enabled of [undefined, false, true] as const) {
      const candidate = structuredClone(input);
      if (enabled === undefined) delete candidate.deps.authoringDefaults.hideEncodedBars;
      else candidate.deps.authoringDefaults.hideEncodedBars = enabled;
      const result = compileReady(candidate);
      // Actual emitted occurrences are required even when disabled.
      const wire = JSON.parse(result.manifestJson) as typeof result.manifest;
      for (const events of [result.manifest.events, wire.events]) {
        const pictures = events.filter(e => e.kind === "primary_visual" || e.kind === "overlay_visual");
        expect(pictures).toHaveLength(targets.length);
        for (const target of targets) {
          const matches = pictures.filter(e =>
            e.kind === target.kind && e.provenance.payloadId === target.payloadId);
          expect(matches).toHaveLength(1);
          const event = matches[0]!;
          if (enabled === true) {
            expect(event.encodedBars).toEqual(target.bars);
          } else {
            expect(Object.hasOwn(event, "encodedBars")).toBe(false);
          }
          if (target.motion !== undefined) {
            expect(event.pictureTreatment).toMatchObject({
              kind: "still_frame", pictureKind: "image", framingPolicy: "cover",
              imageMotion: { mode: target.motion },
            });
          }
        }
        if (enabled !== true) {
          for (const event of events) expect(Object.hasOwn(event, "encodedBars")).toBe(false);
        }
      }
    }
  }

  const clipCases: { framing: Framing | undefined; bars: ExpectedBars }[] = [
    { framing: undefined, bars: { mode: "detect_and_fill" } },
    { framing: "cover", bars: explicit },
    { framing: "native", bars: explicit },
    { framing: "contain", bars: keep("framing_ambiguous") },
  ];
  it.each(clipCases)("root and overlay clip framing=$framing", ({ framing, bars }) => {
    const input = sharedPreparationFixture();
    const [root, overlay] = narratedPayloads(input.doc);
    for (const payload of [root, overlay]) {
      expect(payload.pictureKind).toBe("clip");
      if (framing === undefined) delete payload.framingPolicy;
      else payload.framingPolicy = framing;
    }
    assertMatrix(input, [
      { kind: "primary_visual", payloadId: root.payloadId, bars },
      { kind: "overlay_visual", payloadId: overlay.payloadId, bars },
    ]);
  });

  it("keeps independent intent for clips sharing preparation", () => {
    const input = sharedPreparationFixture();
    const [root, overlay] = narratedPayloads(input.doc);
    expect(root.pictureKind).toBe("clip");
    expect(overlay.pictureKind).toBe("clip");
    delete root.framingPolicy;
    overlay.framingPolicy = "cover";
    assertMatrix(input, [
      { kind: "primary_visual", payloadId: root.payloadId, bars: { mode: "detect_and_fill" } },
      { kind: "overlay_visual", payloadId: overlay.payloadId, bars: explicit },
    ]);
  });

  const imageCases: {
    name: string; framing?: Framing; motion?: Motion;
    resolvedMotion?: Motion["mode"]; bars: ExpectedBars;
  }[] = [
    { name: "contain", framing: "contain", bars: explicit },
    { name: "cover", framing: "cover", bars: explicit },
    { name: "native", framing: "native", bars: explicit },
    { name: "explicit motion", motion: nativeMotion,
      resolvedMotion: "native_dynamic_zoom", bars: keep("motion_route_unproven") },
    { name: "plain (None)", motion: none,
      resolvedMotion: "none", bars: keep("still_route_unproven") },
    { name: "omitted defaults to native motion",
      resolvedMotion: "native_dynamic_zoom", bars: keep("motion_route_unproven") },
  ];
  it.each(imageCases)("root, overlay and visual-only image $name",
    ({ framing, motion, resolvedMotion, bars }) => {
      const narrated = frozen("narrated-image-still-holds");
      const visualOnly = frozen("visual-only-image-still-25fps-default");
      const [root, overlay] = narratedPayloads(narrated.doc);
      const still = visualOnlyPayload(visualOnly.doc);
      for (const input of [narrated, visualOnly]) {
        delete input.deps.authoringDefaults.imageMotionDefault;
      }
      for (const payload of [root, overlay, still]) {
        expect(payload.pictureKind).toBe("image");
        if (framing === undefined) delete payload.framingPolicy;
        else payload.framingPolicy = framing;
        if (motion === undefined) delete payload.imageMotion;
        else payload.imageMotion = structuredClone(motion);
      }
      assertMatrix(narrated, [
        { kind: "primary_visual", payloadId: root.payloadId, bars, ...(resolvedMotion ? { motion: resolvedMotion } : {}) },
        { kind: "overlay_visual", payloadId: overlay.payloadId, bars, ...(resolvedMotion ? { motion: resolvedMotion } : {}) },
      ]);
      assertMatrix(visualOnly, [
        { kind: "primary_visual", payloadId: still.payloadId, bars, ...(resolvedMotion ? { motion: resolvedMotion } : {}) },
      ]);
    });

  const bakedBackgrounds = [{ mode: "solid", color: "#336699" }, { mode: "blurred_copy" }] as const;
  it.each(bakedBackgrounds.flatMap(background => (["contain", "cover", "native", undefined] as const).map(framing => ({ background, framing }))))(
    "#1378 #1380 freezes $background.mode preparation intent and treatment in all three occurrence paths ($framing)",
    ({ background, framing }) => {
      for (const input of [frozen("narrated-image-still-holds"), frozen("visual-only-image-still-25fps-default")]) {
        const payloads = input.doc.activeDraft.blocks[0]!.type === "narration"
          ? narratedPayloads(input.doc) : [visualOnlyPayload(input.doc)];
        for (const payload of payloads) {
          if (framing === undefined) delete payload.framingPolicy;
          else payload.framingPolicy = framing;
        }
        const resolved = framing ?? "cover";
        const needs = () => resolveMediaRequirementsV2(input.doc, {
          timing: input.deps.narrationTimingMaps,
          defaults: input.deps.authoringDefaults,
          sourceDescriptors: input.deps.occurrenceResolutions,
          frameRate: input.deps.timeline.frameRate,
        });
        const legacy = needs();
        input.deps.authoringDefaults.imageBackground = { mode: "black" };
        expect(needs()).toEqual(legacy);
        input.deps.authoringDefaults.imageBackground = background;
        const planned = needs();
        expect(planned.ok, JSON.stringify(planned)).toBe(true);
        if (!planned.ok) throw new Error("expected media needs");
        expect(planned.requirements).toHaveLength(payloads.length);
        for (const item of planned.requirements) {
          expect(item).toMatchObject({ stillIntent: { framingPolicy: resolved,
            ...(resolved === "contain" ? { background } : {}) } });
          if (resolved !== "contain") expect(item).not.toHaveProperty("stillIntent.background");
        }
        if (resolved === "contain") {
          const missing = compileTimelineV2(input.doc, input.deps);
          expect(missing.ok && missing.report.status).toBe("blocked");
          for (const binding of input.deps.preparedMedia) {
            binding.stillBackground = { ...background, width: input.deps.timeline.width, height: input.deps.timeline.height };
          }
        }
        const result = compileReady(input);
        for (const payload of payloads) {
          const treatment = result.manifest.events.find(e => e.provenance.payloadId === payload.payloadId)?.pictureTreatment;
          expect(treatment).toMatchObject({ kind: "still_frame", framingPolicy: resolved });
          if (resolved === "contain") expect(treatment).toMatchObject({ background });
          else expect(treatment).not.toHaveProperty("background");
        }
        if (resolved === "contain") {
          for (const [index] of input.deps.preparedMedia.entries()) {
            for (const patch of [{ mode: "solid", color: "#112233" }, { width: input.deps.timeline.width + 1 }, { height: input.deps.timeline.height + 1 }]) {
              const mismatch = structuredClone(input);
              const binding = mismatch.deps.preparedMedia[index]!;
              binding.stillBackground = { ...background, width: input.deps.timeline.width, height: input.deps.timeline.height, ...patch } as NonNullable<typeof binding.stillBackground>;
              const rejected = compileTimelineV2(mismatch.doc, mismatch.deps);
              expect(rejected.ok && rejected.report.status).toBe("blocked");
              if (rejected.ok) {
                expect(rejected.report.mediaPreparation.status).toBe("blocked");
                expect(rejected.report.diagnostics.map(d => d.code)).toContain("PREPARATION_HASH_MISMATCH");
              }
            }
          }
          const black = structuredClone(input);
          black.deps.authoringDefaults.imageBackground = { mode: "black" };
          const rejected = compileTimelineV2(black.doc, black.deps);
          expect(rejected.ok && rejected.report.status).toBe("blocked");
        } else {
          input.deps.preparedMedia[0]!.stillBackground = { ...background, width: input.deps.timeline.width, height: input.deps.timeline.height };
          const rejected = compileTimelineV2(input.doc, input.deps);
          expect(rejected.ok && rejected.report.status).toBe("blocked");
        }
      }
    });

  it.each(["visual-only-capture-still-25fps-default", "visual-only-graphic-still-25fps-default.issue-218-migrated"])(
    "#1378 applies the same solid treatment to contained captures and graphics (%s)", (name) => {
      const input = frozen(name);
      const payload = visualOnlyPayload(input.doc);
      payload.framingPolicy = "contain";
      const background = { mode: "solid", color: "#336699" } as const;
      input.deps.authoringDefaults.imageBackground = background;
      const planned = resolveMediaRequirementsV2(input.doc, {
        timing: input.deps.narrationTimingMaps, defaults: input.deps.authoringDefaults,
        sourceDescriptors: input.deps.occurrenceResolutions, frameRate: input.deps.timeline.frameRate,
      });
      expect(planned.ok && planned.requirements[0]).toMatchObject({ stillIntent: { framingPolicy: "contain", background } });
      input.deps.preparedMedia[0]!.stillBackground = { ...background, width: input.deps.timeline.width, height: input.deps.timeline.height };
      const result = compileReady(input);
      expect(result.manifest.events.find(e => e.provenance.payloadId === payload.payloadId)?.pictureTreatment)
        .toMatchObject({ kind: "still_frame", pictureKind: payload.pictureKind, framingPolicy: "contain", background });
    });

  const otherStillCases = (["contain", "cover", "native"] as const).flatMap(framing => [
    { pictureKind: "capture", name: "visual-only-capture-still-25fps-default", framing },
    { pictureKind: "graphic", name: "visual-only-graphic-still-25fps-default.issue-218-migrated", framing },
  ]);
  it.each(otherStillCases)("$pictureKind $framing respects explicit framing", ({ pictureKind, name, framing }) => {
    const input = frozen(name);
    const payload = visualOnlyPayload(input.doc);
    expect(payload.pictureKind).toBe(pictureKind);
    payload.framingPolicy = framing;
    assertMatrix(input, [
      { kind: "primary_visual", payloadId: payload.payloadId, bars: explicit },
    ]);
  });
});

it("places a production note at the exact graphic overlay, not the picture underneath or payload alias", () => {
  const { doc, deps, overlay } = lowerThirdFixture({
    country: "switzerland", year: 2024, topLineOverride: null, bottomLineOverride: "Nemo", badgeOverrideAssetId: null,
  });
  const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
  deps.narrationTimingMaps[0]!.tokens[0].startTime = { numerator: 1, denominator: 4 };
  if (overlay.payload.kind !== "visual") throw new Error("Expected graphic");
  const result = compileTimelineV2(doc, { ...deps, productionNotes: [
    { threadId: id(900), note: "Review lower third", status: "attached",
      anchor: { kind: "card", blockId: row.id, cardId: overlay.id } },
    { threadId: id(901), note: "Wrong alias", status: "attached",
      anchor: { kind: "card", blockId: row.id, cardId: overlay.payload.payloadId } },
  ] });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const graphic = result.manifest.events.find(event => event.provenance.overlayEventId === overlay.id)!;
  const marker = result.manifest.events.find(event => event.marker?.supportingItemId === id(900));
  expect(graphic.recordRange.startFrame).toBe(6);
  expect(marker?.recordRange.startFrame).toBe(graphic.recordRange.startFrame);
  expect(result.manifest.events.some(event => event.marker?.supportingItemId === id(901))).toBe(false);
  expect(result.report.diagnostics.some(item => item.code === "PRODUCTION_NOTE_OMITTED" && item.entity.id === id(901))).toBe(true);
});

describe("#2557 Swish", () => {
  const swishRows = (mode: "apply" | "short", settings: Record<string, unknown> = { durationFrames: 16, alignment: "center" }) => {
    const { doc, deps } = transitionRowsFixture(mode);
    Object.assign(doc.rowTransitions![0]!, { effect: "Swish", settings });
    // Eight frames on each side is all a 16-frame Swish asks for.
    if (mode === "apply") {
      deps.preparedMedia[0]!.requestedRange.postHandle = { numerator: 1, denominator: 3 };
      deps.preparedMedia[1]!.requestedRange.preHandle = { numerator: 1, denominator: 3 };
      deps.preparedMedia[1]!.timeMapping.sourceOrigin = { numerator: 1, denominator: 6 };
      for (const item of deps.preparedMedia) item.verification.decodedFrameCount = 104;
    }
    return { doc, deps };
  };
  /** Make one of the two rows On Camera from start to end, with the temporary presenter still. */
  const onCamera = (fixture: ReturnType<typeof swishRows>, index: 0 | 1) => {
    const row = fixture.doc.activeDraft.blocks[index] as NarrationBlockV2;
    const slot = row.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content") throw new Error("fixture requires content");
    slot.payload = { kind: "on_camera", presenterChoiceId: null };
    fixture.deps.occurrenceResolutions.splice(index, 1);
    fixture.deps.preparedMedia.splice(index, 1);
    return row;
  };
  const divider = { transitionId: id(200), fromRowId: id(6), toRowId: id(60) };

  it("signs Pan Left at the exact length between two clips", () => {
    const { doc, deps } = swishRows("apply");
    const result = compileTimelineV2(doc, deps);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.manifest.transitions).toMatchObject([{ requestedDurationFrames: 16, alignment: "center",
      boundaryFrame: 96, startFrame: 88, endFrame: 104, disposition: "apply",
      effectIdentity: { name: "Pan Left", category: "fusion", route: "direct_add_transition", resolveBuild: "21.2.1.7" } }]);
    expect(resolveAuthoringTransitionSettingsV2(doc, deps, divider, { durationFrames: 16, alignment: "center" })).toMatchObject({ ok: true });
  });

  it.each([0, 1] as const)("joins an On Camera row on side %i, which Cross Dissolve still refuses", (index) => {
    const fixture = swishRows("apply");
    onCamera(fixture, index);
    const { doc, deps } = fixture;
    const result = compileTimelineV2(doc, deps);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const plan = result.manifest.transitions![0]!;
    expect(plan).toMatchObject({ startFrame: 88, endFrame: 104, disposition: "apply" });
    const presenter = result.manifest.events.find(event => event.eventId === (index ? plan.incomingEventId : plan.outgoingEventId));
    expect(presenter).toMatchObject({ kind: "placeholder", pictureTreatment: { kind: "still" } });
    expect(resolveAuthoringTransitionSettingsV2(doc, deps, divider, { durationFrames: 16, alignment: "center" })).toMatchObject({ ok: true });
    doc.rowTransitions![0]!.effect = "Cross Dissolve";
    expect(compileTimelineV2(doc, deps).ok).toBe(false);
    expect(resolveAuthoringTransitionSettingsV2(doc, deps, divider, { durationFrames: 16, alignment: "center" }).ok).toBe(false);
  });

  it("names a Cut when the spare frames are too few or this Resolve is untested", () => {
    const { doc, deps } = swishRows("short");
    const short = compileTimelineV2(doc, deps);
    if (!short.ok) throw new Error(JSON.stringify(short.diagnostics));
    expect(short.manifest.transitions).toMatchObject([{ disposition: "cut_insufficient_handles" }]);
    expect(short.report.diagnostics.find(item => item.code === "ROW_TRANSITION_CUT_SHORT_HANDLES")?.message).toMatch(/^Swish /);
    deps.missingResolveTransitions = ["Swish"];
    const untested = compileTimelineV2(doc, deps);
    if (!untested.ok) throw new Error(JSON.stringify(untested.diagnostics));
    expect(untested.manifest.transitions).toBeUndefined();
    expect(untested.report.diagnostics.find(item => item.code === "ROW_TRANSITION_CUT_MISSING_EFFECT")?.message)
      .toMatch(/^Swish .*21\.2\.1 build 7.*Built as Cut\.$/);
  });

  it("cuts on an untested Resolve with clips already prepared for the swish", () => {
    const { doc, deps } = swishRows("apply");
    deps.missingResolveTransitions = ["Swish"];
    // It asks for the same spare frames, or these prepared clips would be refused.
    const cut = compileTimelineV2(doc, deps);
    if (!cut.ok) throw new Error(JSON.stringify(cut.diagnostics));
    expect(cut.manifest.transitions).toBeUndefined();
    expect(cut.report.diagnostics.map(item => item.code)).toContain("ROW_TRANSITION_CUT_MISSING_EFFECT");
  });

  it.each([{ durationFrames: 24 }, { durationFrames: 16, alignment: "left" }, { durationFrames: 16, angle: 180 }])(
    "refuses settings Resolve was never measured with: %o", (settings) => {
      const { doc, deps } = swishRows("apply", settings);
      const result = compileTimelineV2(doc, deps);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.diagnostics[0]?.message).toMatch(/^Swish on .* is unavailable/);
    });

  it("keeps a lower third clear of the swish", () => {
    const lower = lowerThirdFixture({
      country: "switzerland", year: 2024, topLineOverride: null, bottomLineOverride: "Nemo", badgeOverrideAssetId: null,
    });
    const fixture = swishRows("apply");
    const row = onCamera(fixture, 1);
    const { doc, deps } = fixture;
    const placed = structuredClone(lower.overlay);
    placed.timing = JSON.parse(JSON.stringify(placed.timing).replaceAll(id(6), row.id).replaceAll(id(7), row.tokens[0]!.id)) as typeof placed.timing;
    row.overlayEvents = [placed];
    deps.lowerThirdTemplateRevision = lowerThirdRevision;
    deps.roles.overlayTrackIds = lower.deps.roles.overlayTrackIds;
    deps.tracks = lower.deps.tracks;
    deps.narrationTimingMaps[1]!.tokens[0].audibleEnd = { numerator: 3, denominator: 1 };
    const result = compileTimelineV2(doc, deps);
    expect(result.ok, JSON.stringify(result)).toBe(false);
    if (!result.ok) expect(result.diagnostics[0]?.message).toMatch(/overlaps a lower third/);
  });
});

describe("#2559 Intro and Outro", () => {
  const version = { id: "made-up-show-1", name: "Made-up Show" };
  const intro = { id: id(900), kind: "intro" as const, rowId: id(6), version, placement: { size: 100, x: 0, y: 0, rotation: 0, photoBoost: 100 } };
  const bubble = { blockId: id(6), title: "Made-up Title", animationHash: digest("animation"), animationRate: { numerator: 30, denominator: 1 },
    animationFrames: 161, pictureHash: digest("picture"), size: 1, centerX: 0.5, centerY: 0.5, angle: 0, photoBoost: 1 };

  it("refuses a Build whose show files were not prepared, by name", () => {
    const { doc, deps } = transitionRowsFixture("cut");
    expect(compileTimelineV2(doc, deps)).toMatchObject({ ok: true, report: { diagnostics: [] } });
    doc.introOutro = [structuredClone(intro)];
    const message = "The show's files for the Intro (Made-up Show) are not in this Build. Run Prep Media with the show's files, or remove it to build this script.";
    // Files prepared for another version are not this script's files.
    for (const ready of [undefined, { ...version, id: "made-up-show-2" }]) {
      if (ready) deps.introOutro = { items: [{ kind: "intro", rowId: id(6), version: ready }], musicSpanIds: [] };
      const result = compileTimelineV2(doc, deps);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      expect(result.report.status).toBe("blocked");
      expect(result.report.diagnostics.map(item => [item.code, item.message])).toEqual([["INTRO_OUTRO_BUILD_UNAVAILABLE", message]]);
    }
    delete deps.introOutro;
    doc.introOutro[0]!.rowId = id(999);
    expect(compileTimelineV2(doc, deps)).toMatchObject({ ok: true, report: { diagnostics: [] } });
  });

  it("puts the bubble on the first shot only, and refuses a Build without that shot", () => {
    const { doc, deps } = transitionRowsFixture("cut");
    doc.introOutro = [structuredClone(intro)];
    deps.introOutro = { items: [{ kind: "intro", rowId: id(6), version }], musicSpanIds: [], bubble };
    const result = compileTimelineV2(doc, deps);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.report.status).toBe("ready");
    expect(result.manifest.events.filter(event => event.introBubble).map(event => [event.kind, event.provenance.blockId, event.introBubble]))
      .toEqual([["primary_visual", id(6), bubble]]);
    deps.introOutro.bubble = { ...bubble, blockId: id(999) };
    expect(compileTimelineV2(doc, deps)).toMatchObject({ ok: false, diagnostics: [{ message: "The Intro's first shot is not in this Build." }] });
  });

  it("keeps the complete Outro picture after a one-second narration ends", () => {
    const { doc, deps } = transitionRowsFixture("cut");
    const rowId = id(60);
    doc.introOutro = [{ id: id(900), kind: "outro", rowId, version,
      musicStart: { blockId: id(6), tokenId: id(7), quotedWord: "hello", wordsBefore: 0, followingTokenIds: [], nextBlockId: null } }];
    deps.introOutro = { items: [{ kind: "outro", rowId, version }], musicSpanIds: [], outroMinimumFrames: 96 };
    deps.narrationTimingMaps[1]!.audio!.durationSamples = 48_000;

    const needs = resolveMediaRequirementsV2(doc, {
      timing: deps.narrationTimingMaps, defaults: deps.authoringDefaults,
      sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate,
      introOutro: deps.introOutro,
    });
    if (!needs.ok) throw new Error(JSON.stringify(needs.diagnostics));
    expect(needs.requirements.find(item => item.payloadId === id(64))?.recordRange).toEqual({ startFrame: 96, endFrame: 192 });

    const result = compileTimelineV2(doc, deps);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.report.status).toBe("ready");
    const events = result.manifest.events.filter(event => event.provenance.blockId === rowId);
    expect(events.find(event => event.kind === "primary_visual")?.recordRange).toEqual({ startFrame: 96, endFrame: 192 });
    expect(events.find(event => event.kind === "narration")?.recordRange).toEqual({ startFrame: 96, endFrame: 120 });
  });

  it("feeds one clip a Swish at each end, in either saved order, but not two that overlap", () => {
    const { doc, deps } = transitionRowsFixture("cut");
    const last = structuredClone(doc.activeDraft.blocks[1] as NarrationBlockV2);
    Object.assign(last, { id: id(70), orderKey: "a2" });
    last.tokens[0]!.id = id(71);
    last.primaryVisualSequence!.id = id(72);
    const slot = last.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content") throw new Error("fixture requires content");
    slot.id = id(73);
    slot.payload = { kind: "on_camera", presenterChoiceId: null };
    doc.activeDraft.blocks.push(last);
    const map = structuredClone(deps.narrationTimingMaps[1]!);
    map.blockId = last.id;
    map.tokens[0].tokenId = last.tokens[0]!.id;
    map.narrationAssetId = map.audio!.narrationAssetId = id(75);
    const swish = (key: number, fromRowId: string, toRowId: string, durationFrames: number) =>
      ({ id: id(key), fromRowId, toRowId, effect: "Swish", settings: { durationFrames, alignment: "center" }, state: "active" as const });
    const pairs = [swish(200, id(6), id(60), 6), swish(201, id(60), id(70), 16)];
    const needs = (order: typeof pairs) => {
      const result = resolveMediaRequirementsV2({ ...doc, rowTransitions: order }, { timing: [...deps.narrationTimingMaps, map],
        defaults: deps.authoringDefaults, sourceDescriptors: deps.occurrenceResolutions, frameRate: deps.timeline.frameRate });
      if (!result.ok) throw new Error(result.diagnostics[0]!.message);
      return result.requirements.find(item => item.payloadId === id(64))!.requestedRange;
    };
    for (const order of [pairs, [...pairs].reverse()]) {
      expect(needs(order)).toMatchObject({ preHandle: { numerator: 1, denominator: 8 }, postHandle: { numerator: 1, denominator: 3 } });
    }
    const dissolve = { ...pairs[1]!, effect: "Cross Dissolve" };
    expect(() => needs([pairs[0]!, dissolve])).toThrow(/overlaps another|full-row primary-root video clip/);
  });
});
