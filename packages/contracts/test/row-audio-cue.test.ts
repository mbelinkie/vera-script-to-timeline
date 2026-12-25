import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MusicCueTimingV2, RowAudioSourceV2, VisualOnlyBlockV2 } from "../src/generated/contracts-v2.js";
import { applyRowEditV2, roleLessRowAudioRoleV2, createRowEditSessionV2, deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2 } from "../src/authoring-v2-rows.js";
import {
  nominalRowAudioGainDb, planDirectClipAudioV2, rowAudioLevelGainDbV2, rowAudioLevelOffsetV2, validateRowAudioLowAttenuationDb,
  ROW_AUDIO_LOW_ATTENUATION_DB_DEFAULT, rowAudioOverlapProvenanceV2, rowAudioRoleV2, rowAudioSourceKindV2, validateRowAudioCueV2,
  type PlaceDirectClipAudioV2,
} from "../src/row-audio-cue.js";
import { researchCandidate, researchId as id, researchNote, researchStashFixture } from "./issue-367-fixture.js";
import { snapshotResearchCandidateV2 } from "../src/authoring-v2-research-snapshot.js";
import { resolveMusicFadeOutFrames, resolveRowAudioFadeFrames } from "../src/row-audio-music.js";

const hash = "sha256:" + "b".repeat(64);
const file: RowAudioSourceV2 = { mediaReferenceId: id(1), artifactId: id(2), artifactVersion: 1, contentHash: hash };
const clip: RowAudioSourceV2 = { ...file, researchClipAudio: { snapshot: snapshotResearchCandidateV2(researchCandidate()),
  cutHash: hash, probeHash: hash, sourceAudioHash: hash, streamIndex: 1, firstSample: 6000, endSample: 198000 } };

function setup() {
  const { doc } = researchStashFixture(false);
  const row = researchNote(920500);
  delete row.plainDirection;
  row.tokens.forEach((token) => { token.spoken = true; });
  doc.activeDraft.blocks = [row];
  const word = (index: number, affinity: "before" | "after") => ({ kind: "word" as const,
    anchor: { blockId: row.id, tokenId: row.tokens[index]!.id, quotedWord: row.tokens[index]!.value, anchorVersion: row.version, affinity } });
  const request = (overlap: PlaceDirectClipAudioV2["overlap"]): PlaceDirectClipAudioV2 => ({ kind: "place_direct_clip_audio",
    cueId: id(920900), expectedRevision: doc.rowEditRevision ?? 0, point: word(0, "before"), endPoint: word(1, "after"),
    sourceInFrame: 0, ...(overlap.kind === "writer_acknowledged" ? { sourceOutFrame: 24 } : {}), overlap });
  return { doc, request };
}

describe("#1035 single audio cue contract", () => {
  it("classifies the source and keeps nominal levels", () => {
    expect(rowAudioSourceKindV2(file)).toBe("audio_file");
    expect(rowAudioSourceKindV2(clip)).toBe("footage_audio");
    expect([nominalRowAudioGainDb("music", "audio_file"), nominalRowAudioGainDb("ambience", "audio_file"),
      nominalRowAudioGainDb("effects", "audio_file"), nominalRowAudioGainDb("dialogue", "audio_file")]).toEqual([-12, -18, -12, -6]);
    // Footage has no target of its own: it reads its routed role's normal level.
    expect(nominalRowAudioGainDb("dialogue", "footage_audio")).toBe(nominalRowAudioGainDb("dialogue", "audio_file"));
  });

  it("Low defaults to -15 dB below Full for audio cues and footage audio alike", () => {
    expect(ROW_AUDIO_LOW_ATTENUATION_DB_DEFAULT).toBe(-15);
    expect(rowAudioLevelOffsetV2("full")).toEqual({ ok: true, offsetDb: 0 });
    expect(rowAudioLevelOffsetV2("low")).toEqual({ ok: true, offsetDb: -15 });
    expect(rowAudioLevelOffsetV2("off", undefined, "footage")).toEqual({ ok: true, offsetDb: null });
    expect(rowAudioLevelOffsetV2("off")).toMatchObject({ ok: false });
    expect(rowAudioLevelOffsetV2("low", -20)).toEqual({ ok: true, offsetDb: -20 });
    const base = { id: id(5), startRowId: id(6), endRowId: id(6) };
    expect(rowAudioLevelGainDbV2({ ...base, role: "music", source: file, settings: {} }, "low")).toEqual({ ok: true, offsetDb: -27 });
    expect(rowAudioLevelGainDbV2({ ...base, role: "dialogue", source: clip, settings: {} }, "low")).toEqual({ ok: true, offsetDb: -21 });
    // A ♪ cue is never Off, whatever its source.
    for (const source of [file, clip]) expect(rowAudioLevelGainDbV2({ ...base, role: "dialogue", source, settings: {} }, "off")).toMatchObject({ ok: false });
    // Low may not push a cue below the saved -60 dB floor.
    expect(rowAudioLevelGainDbV2({ ...base, role: "music", source: file, settings: {} }, "low", -60)).toMatchObject({ ok: false });
    expect(rowAudioLevelGainDbV2({ ...base, role: "music", source: file, settings: { gainDb: -45 } }, "low", -15)).toEqual({ ok: true, offsetDb: -60 });
    // A saved gain is Full for that record and loads unchanged.
    expect(rowAudioLevelGainDbV2({ ...base, role: "music", source: file, settings: { gainDb: -9 } }, "full")).toEqual({ ok: true, offsetDb: -9 });
    expect(rowAudioLevelGainDbV2({ ...base, role: "music", source: file, settings: { gainDb: -9 } }, "low", -10)).toEqual({ ok: true, offsetDb: -19 });
  });

  it("plans the r10 three-pin default without a Source Out, and keeps the four-pin path", () => {
    const { request } = setup();
    const { sourceOutFrame: _out, ...three } = request({ kind: "writer_acknowledged" });
    void _out;
    const plan = planDirectClipAudioV2(clip, three);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.span.timing).not.toHaveProperty("sourceOutFrame");
    expect(plan.command.kind).toBe("place_direct_clip_audio");
    const four = planDirectClipAudioV2(clip, request({ kind: "writer_acknowledged" }));
    expect(four.ok && four.command).not.toBeNull();
  });

  it("plans the default three-pin allow_overlap use with exact timing, source and policy-only settings", () => {
    const { request } = setup();
    const { sourceOutFrame: _out, ...three } = request({ kind: "allow_overlap" });
    void _out;
    const plan = planDirectClipAudioV2(clip, three);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.command.kind).toBe("place_direct_clip_audio");
    expect(plan.span).toEqual({ id: three.cueId, role: "dialogue", startRowId: three.point.anchor.blockId, endRowId: three.endPoint.anchor.blockId,
      source: clip, settings: { overlapPolicy: "allow_overlap", fadeInMs: 0, fadeOutMs: 0 },
      timing: { sourceInFrame: 0, timelineIn: three.point, timelineOut: three.endPoint } });
  });

  it("saves direct clip audio and makes each timing, fade and level edit independently undoable", () => {
    const { doc, request } = setup();
    const command = request({ kind: "allow_overlap" });
    const session = createRowEditSessionV2(doc);
    expect(session.apply(command).ok).toBe(false);
    expect(session.undoDepth).toBe(0);
    const placed = session.apply(command, 0, clip);
    if (!placed.ok) throw new Error(JSON.stringify(placed.diagnostics));
    const cue = placed.document.rowAudioSpans![0]!;
    expect(cue.settings).toEqual({ overlapPolicy: "allow_overlap", fadeInMs: 0, fadeOutMs: 0 });
    expect(cue.timing).not.toHaveProperty("sourceOutFrame");
    const pinSourceOut = { kind: "edit_saved_row_audio", cueId: cue.id, expectedRevision: session.revision,
      edit: { kind: "timing", timing: { sourceOutFrame: 12, timelineIn: command.point, timelineOut: command.endPoint } } } as const;
    expect(session.apply(pinSourceOut).diagnostics[0]?.code).toBe("ROW_AUDIO_TRIM_UNVERIFIED");
    expect(applyRowEditV2(placed.document, session.revision, pinSourceOut, undefined, undefined, [], 48).ok).toBe(true);
    const edits = [
      { kind: "timing", timing: { sourceInFrame: 0, timelineIn: { kind: "word", anchor: { ...command.endPoint.anchor, affinity: "before" } },
        timelineOut: command.endPoint } },
      { kind: "level", level: "low" },
      { kind: "fades", fadeInMs: 250, fadeOutMs: 0 },
    ] as const;
    const beforeEach = [];
    for (const edit of edits) {
      beforeEach.push(session.document.rowAudioSpans);
      const result = session.apply({ kind: "edit_saved_row_audio", cueId: cue.id, expectedRevision: session.revision, edit });
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    }
    const loaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(session.document));
    expect(loaded).toEqual({ ok: true, document: session.document });
    expect(session.document.rowAudioSpans![0]!.settings).toEqual({ overlapPolicy: "allow_overlap", level: "low", fadeInMs: 250, fadeOutMs: 0 });
    for (const previous of beforeEach.reverse()) {
      expect(session.undo().ok).toBe(true);
      expect(session.document.rowAudioSpans).toEqual(previous);
    }
    expect(session.undo().ok).toBe(true);
    expect(session.document.rowAudioSpans).toEqual(doc.rowAudioSpans);
  });

  it("refuses dragging an unpinned endpoint and a direct trim past verified audio", () => {
    const { doc, request } = setup();
    const clipCommand = request({ kind: "writer_acknowledged" });
    const outOfBounds = applyRowEditV2(doc, 0, clipCommand, undefined, clip, [], 12);
    expect(outOfBounds.diagnostics[0]?.code).toBe("ROW_AUDIO_TRIM_INVALID");
    expect(outOfBounds.document).toBe(doc);

    const three = request({ kind: "allow_overlap" });
    const placed = applyRowEditV2(doc, 0, three, undefined, clip);
    if (!placed.ok) throw new Error(JSON.stringify(placed.diagnostics));
    const now = placed.document;
    now.rowAudioSpans![0]!.timing = { sourceInFrame: 0, sourceOutFrame: 12, timelineIn: three.point };
    const refused = applyRowEditV2(now, 1, { kind: "edit_saved_row_audio", cueId: three.cueId, expectedRevision: 1,
      edit: { kind: "move_endpoint", endpoint: "timelineOut", point: three.endPoint } });
    expect(refused.diagnostics[0]?.code).toBe("ROW_AUDIO_ANCHOR_INVALID");
    expect(refused.document).toBe(now);
  });

  it("reports a record with both overlap fields as a conflict, not an acknowledgment", () => {
    const span = { id: id(5), role: "dialogue" as const, startRowId: id(6), endRowId: id(6), source: clip,
      settings: { overlapPolicy: "allow_overlap", narrationOverlapAcknowledged: true } };
    expect(rowAudioOverlapProvenanceV2(span)).toEqual({ kind: "conflict",
      problems: ["An overlap policy cannot carry a writer acknowledgment it did not receive."] });
    expect(validateRowAudioCueV2(span)).not.toEqual([]);
  });

  it("never reports provenance on a record the validator rejects, read directly", () => {
    const good = { id: id(5), role: "dialogue" as const, startRowId: id(6), endRowId: id(6), source: clip, settings: {} };
    const rejected: [string, Parameters<typeof rowAudioOverlapProvenanceV2>[0], string][] = [
      ["both fields", { ...good, settings: { overlapPolicy: "allow_overlap", narrationOverlapAcknowledged: true } },
        "An overlap policy cannot carry a writer acknowledgment it did not receive."],
      ["acknowledgment on Music", { ...good, role: "music", source: file, settings: { narrationOverlapAcknowledged: true } },
        "Only Dialogue routing carries narration overlap."],
      ["policy on Ambience", { ...good, role: "ambience", settings: { overlapPolicy: "allow_overlap" } }, "Only Dialogue routing carries narration overlap."],
      ["policy on a plain file", { ...good, source: file, settings: { overlapPolicy: "allow_overlap" } },
        "An overlap policy is only defined for logged clip audio."],
      ["false acknowledgment beside a policy", { ...good, settings: { overlapPolicy: "allow_overlap", narrationOverlapAcknowledged: false } },
        "narrationOverlapAcknowledged is only ever saved as true."],
      ["unknown policy", { ...good, settings: { overlapPolicy: "ignore" } }, "overlapPolicy must be allow_overlap."],
    ];
    for (const [name, span, problem] of rejected) {
      expect(rowAudioOverlapProvenanceV2(span), name).toEqual({ kind: "conflict", problems: [problem] });
      expect(validateRowAudioCueV2(span as Parameters<typeof validateRowAudioCueV2>[0]), name).toEqual([problem]);
    }
    expect(rowAudioOverlapProvenanceV2({ ...good, settings: { narrationOverlapAcknowledged: true } })).toEqual({ kind: "writer_acknowledged" });
    expect(rowAudioOverlapProvenanceV2({ ...good, settings: { overlapPolicy: "allow_overlap" } })).toEqual({ kind: "policy_allow_overlap" });
    expect(rowAudioOverlapProvenanceV2(good)).toEqual({ kind: "none" });
  });

  it("rejects each otherwise-valid saved record with one bad field", () => {
    const good = { id: id(5), role: "dialogue" as const, startRowId: id(6), endRowId: id(6), source: clip, settings: { gainDb: -6 } };
    expect(validateRowAudioCueV2(good)).toEqual([]);
    const gain = "gainDb must be between -60 and 0.";
    const bad: [string, Parameters<typeof validateRowAudioCueV2>[0], string][] = [
      ["policy on a plain file", { ...good, source: file, settings: { overlapPolicy: "allow_overlap" } }, "An overlap policy is only defined for logged clip audio."],
      ["policy on Music", { ...good, role: "music", settings: { overlapPolicy: "allow_overlap" } }, "Only Dialogue routing carries narration overlap."],
      ["unknown policy", { ...good, settings: { overlapPolicy: "ignore" } }, "overlapPolicy must be allow_overlap."],
      ["false acknowledgment", { ...good, settings: { narrationOverlapAcknowledged: false } }, "narrationOverlapAcknowledged is only ever saved as true."],
      ["gain above 0", { ...good, settings: { gainDb: 3 } }, gain],
      ["gain below -60", { ...good, settings: { gainDb: -61 } }, gain],
      ["non-finite gain", { ...good, settings: { gainDb: Number.NaN } }, gain],
    ];
    // Exactly one problem each, so no other guard can hide a removed one.
    for (const [name, span, problem] of bad) expect(validateRowAudioCueV2(span), name).toEqual([problem]);
  });

  it("the provenance reader reports a conflict for every cue the validator rejects, not only bad overlap fields", () => {
    const good = { id: id(5), role: "dialogue" as const, startRowId: id(6), endRowId: id(6), source: clip, settings: { gainDb: -6 } };
    const cases: [string, Parameters<typeof validateRowAudioCueV2>[0]][] = [
      ["acknowledgment with gain above 0", { ...good, settings: { gainDb: 3, narrationOverlapAcknowledged: true } }],
      ["policy with gain below -60", { ...good, settings: { gainDb: -61, overlapPolicy: "allow_overlap" } }],
      ["acknowledgment with non-finite gain", { ...good, settings: { gainDb: Number.NaN, narrationOverlapAcknowledged: true } }],
      ["acknowledgment with a fade-in", { ...good, settings: { narrationOverlapAcknowledged: true, fadeInMs: -1 } }],
      ["acknowledgment with a Dialogue fade-out", { ...good, settings: { narrationOverlapAcknowledged: true, fadeOutMs: 0.5 } }],
    ];
    for (const [name, span] of cases) {
      const problems = validateRowAudioCueV2(span);
      expect(problems.length, name).toBeGreaterThan(0);
      expect(rowAudioOverlapProvenanceV2(span), name).toEqual({ kind: "conflict", problems });
    }
    expect(rowAudioOverlapProvenanceV2({ ...good, settings: { gainDb: -6, narrationOverlapAcknowledged: true } })).toEqual({ kind: "writer_acknowledged" });
  });

  it("the doc's provenance section says a field is read only after cue validation succeeds, as the reader does", () => {
    const acknowledgedLoud = { id: id(7), role: "dialogue" as const, startRowId: id(6), endRowId: id(6), source: clip,
      settings: { gainDb: 3, narrationOverlapAcknowledged: true } };
    expect(rowAudioOverlapProvenanceV2(acknowledgedLoud)).toMatchObject({ kind: "conflict" });
    const text = readFileSync(new URL("../docs/row-audio-single-cue.md", import.meta.url), "utf8");
    const section = text.slice(text.indexOf("## Overlap and acknowledgment"), text.indexOf("## Not supported yet"));
    expect(section).toMatch(/only\s+after\s+cue\s+validation\s+succeeds/i);
    expect(section).toMatch(/otherwise the reader returns `conflict`/i);
    expect(section).toMatch(/gainDb: 3/);
    // The acknowledgment alone is never described as sufficient.
    expect(section).not.toMatch(/`narrationOverlapAcknowledged: true` means the writer confirmed it/);
  });

  it("keeps pictured Footage Full/Low delivery separate from saved cues", () => {
    const text = readFileSync(new URL("../docs/row-audio-single-cue.md", import.meta.url), "utf8").replace(/\s+/g, " ");
    // The saved pictured-Footage policy has no Full: only mute (Off) and quiet (fixed -18 dB).
    const schema = readFileSync(new URL("../src/generated/contracts-v2.ts", import.meta.url), "utf8");
    const narrated = schema.slice(schema.indexOf("export type NarratedVisualPayloadV2"), schema.indexOf("export type", schema.indexOf("export type NarratedVisualPayloadV2") + 1));
    expect(narrated).toMatch(/audioPolicy: "mute" \| "quiet";/);
    expect(text).toMatch(/saved narrated-Footage `audioPolicy` has only `mute` \(Off\) and `quiet` \(the fixed -18 dB Quiet\)/);
    expect(text).toMatch(/Full under narration[^.]*package 2b/);
    const pkg2b = text.slice(text.indexOf("2b. **Footage"), text.indexOf("5. **Resolve proof"));
    expect(pkg2b).toMatch(/Full/);
  });

  it("refuses an unsafe-integer source bound, each bound on its own", () => {
    const { request } = setup();
    const { sourceOutFrame: _out, ...base } = request({ kind: "writer_acknowledged" });
    void _out;
    const unsafe = Number.MAX_SAFE_INTEGER + 1;
    expect(Number.isInteger(unsafe)).toBe(true);
    for (const change of [{ sourceInFrame: unsafe } as Partial<PlaceDirectClipAudioV2>, { sourceInFrame: 0, sourceOutFrame: unsafe }, { sourceInFrame: Number.MAX_SAFE_INTEGER, sourceOutFrame: unsafe }]) {
      expect(planDirectClipAudioV2(clip, { ...base, ...change }), JSON.stringify(change)).toMatchObject({ ok: false, code: "ROW_COMMAND_INVALID" });
    }
    expect(planDirectClipAudioV2(clip, { ...base, sourceInFrame: 0, sourceOutFrame: Number.MAX_SAFE_INTEGER }).ok).toBe(true);
  });

  // The command shape only. The real Place entry point (browser app.js, no
  // role chooser for a role-less file) is pinned by authoring.browser.test.ts.
  it("create_row_audio_span saves a role-less file as a Music cue", () => {
    const { doc } = setup();
    const row = doc.activeDraft.blocks[0]!;
    const placed = applyRowEditV2(doc, 0, { kind: "create_row_audio_span", cueId: id(920901), rowId: row.id, expectedRowVersion: row.version, source: file }, undefined, undefined, [file]);
    expect(placed.ok, JSON.stringify(placed.diagnostics)).toBe(true);
    const [cue] = placed.document.rowAudioSpans!;
    expect(Object.hasOwn(cue!, "role")).toBe(false);
    expect(rowAudioRoleV2(cue!)).toBe("music");
    expect(validateRowAudioCueV2(cue!)).toEqual([]);
  });

  // #1100: a role-less sound on a row that already has a Music bed is placed as
  // an Effects cue on that row; the source (the Library file) stays role-less.
  it("routes a role-less sound onto an occupied Music row as an Effects cue, and keeps Music on a free row", () => {
    const { doc } = setup();
    const row = doc.activeDraft.blocks[0]! as never as { id: string; version: number; tokens: { id: string; value: string }[] };
    expect(roleLessRowAudioRoleV2(doc, row.id)).toBe("music");
    const bed = applyRowEditV2(doc, 0, { kind: "create_row_audio_span", cueId: id(920911), rowId: row.id, expectedRowVersion: row.version, source: file }, undefined, undefined, [file]);
    expect(bed.ok, JSON.stringify(bed.diagnostics)).toBe(true);
    const again = applyRowEditV2(bed.document, bed.document.rowEditRevision ?? 0, { kind: "create_row_audio_span", cueId: id(920912), rowId: row.id, expectedRowVersion: row.version, source: file }, undefined, undefined, [file]);
    expect(again.diagnostics.map((item) => item.code)).toContain("MUSIC_CUE_ROW_OCCUPIED");
    expect(roleLessRowAudioRoleV2(bed.document, row.id)).toBe("effects");
    const point = { kind: "word" as const, anchor: { blockId: row.id, tokenId: row.tokens[0]!.id, quotedWord: row.tokens[0]!.value, anchorVersion: row.version, affinity: "before" as const } };
    const revision = bed.document.rowEditRevision ?? 0;
    const effects = applyRowEditV2(bed.document, revision, { kind: "place_row_audio", role: "effects", cueId: id(920913), expectedRevision: revision, point, sourceInFrame: 0, sourceOutFrame: 24 } as never, undefined, file, [file]);
    expect(effects.ok, JSON.stringify(effects.diagnostics)).toBe(true);
    const cues = effects.document.rowAudioSpans!;
    expect(cues.map((cue) => rowAudioRoleV2(cue))).toEqual(["music", "effects"]);
    expect(cues[1]!.startRowId).toBe(row.id);
    expect(cues[1]!.source).toEqual(file);
    expect(Object.hasOwn(file, "role")).toBe(false);
  });

  function extendedBed(endKind: "word" | "visual-edge") {
    const { doc } = setup();
    const spoken = (n: number) => {
      const row = researchNote(n);
      delete row.plainDirection;
      row.tokens.forEach((token) => { token.spoken = true; });
      return row;
    };
    const first = spoken(921000), middle = spoken(921100), direction = researchNote(921200);
    const last = spoken(921300), outside = spoken(921400);
    const hold: VisualOnlyBlockV2 = {
      type: "visual_only", id: id(921500), orderKey: "hold-921500", version: 1,
      payload: { kind: "visual", payloadId: id(921501), pictureKind: "intentional_placeholder",
        source: { kind: "intentional_placeholder", text: "Synthetic hold" }, audioPolicy: "mute", framingPolicy: "contain" },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    };
    const endpoint = endKind === "word" ? last : hold;
    doc.activeDraft.blocks = [first, middle, direction, endpoint, outside];
    const cueId = id(921900);
    const bed = applyRowEditV2(doc, doc.rowEditRevision ?? 0, {
      kind: "create_row_audio_span", cueId, rowId: first.id, expectedRowVersion: first.version, source: file,
    }, undefined, undefined, [file]);
    expect(bed.ok, JSON.stringify(bed.diagnostics)).toBe(true);
    const revision = bed.document.rowEditRevision ?? 0;
    const token = last.tokens[1]!;
    const point = endKind === "word"
      ? { kind: "word" as const, anchor: { blockId: last.id, tokenId: token.id, quotedWord: token.value,
        anchorVersion: last.version, affinity: "after" as const } }
      : { kind: "row_edge" as const, blockId: hold.id, edge: "start" as const };
    const moved = applyRowEditV2(bed.document, revision, {
      kind: "move_music_cue_endpoint", cueId, endpoint: "timelineOut", expectedRevision: revision, point,
    });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    const saved = moved.document.rowAudioSpans![0]!;
    expect(saved).toMatchObject({ id: cueId, startRowId: first.id, endRowId: first.id, source: file,
      timing: { sourceInFrame: 0, timelineIn: { kind: "row_edge", blockId: first.id, edge: "start" }, timelineOut: point } });
    return { document: moved.document, saved, first, middle, direction, endpoint, outside };
  }

  it.each(["word", "visual-edge"] as const)("#1188 routes the middle row of a Music bed extended to a %s endpoint as Effects", (kind) => {
    const { document, saved, first, middle, direction, endpoint, outside } = extendedBed(kind);
    const before = structuredClone(document);
    expect(roleLessRowAudioRoleV2(document, first.id)).toBe("effects");
    expect(roleLessRowAudioRoleV2(document, endpoint.id)).toBe(kind === "word" ? "effects" : "music");
    expect(roleLessRowAudioRoleV2(document, outside.id)).toBe("music");
    expect(roleLessRowAudioRoleV2(document, direction.id)).toBe("music");
    expect(roleLessRowAudioRoleV2(document, middle.id)).toBe("effects");
    expect(document).toEqual(before);

    const revision = document.rowEditRevision ?? 0;
    // The interval is for role-less Place only, not the explicit Music guard.
    const explicit = applyRowEditV2(document, revision, { kind: "create_row_audio_span", cueId: id(921901),
      rowId: middle.id, expectedRowVersion: middle.version, source: file }, undefined, undefined, [file]);
    expect(explicit.ok, JSON.stringify(explicit.diagnostics)).toBe(true);
    const refused = applyRowEditV2(document, revision, { kind: "delete_rows", rowIds: [endpoint.id] });
    expect(refused.ok).toBe(false);
    expect(refused.diagnostics.map((item) => item.code)).toContain("AUDIO_REVIEW_REQUIRED");
    expect(refused.document).toEqual(before);
    const deleted = applyRowEditV2(document, revision, { kind: "delete_rows", rowIds: [direction.id] });
    expect(deleted.ok, JSON.stringify(deleted.diagnostics)).toBe(true);
    expect(deleted.document.activeDraft.blocks.map((row) => row.id)).not.toContain(direction.id);
    expect(deleted.document.rowAudioSpans).toEqual([saved]);
  });

  it("#1188 supplements only Music with two ordered, current authored pins", () => {
    const { document, saved, first, middle, endpoint } = extendedBed("word");
    const timing = saved.timing!;
    // These are isolated lookup fixtures, not assertions that invalid or
    // incompatible cue variants can be persisted through the edit commands.
    for (const role of ["effects", "ambience", "dialogue"] as const) {
      expect(roleLessRowAudioRoleV2({ ...document, rowAudioSpans: [{ ...saved, role }] }, middle.id), role).toBe("music");
    }
    expect(roleLessRowAudioRoleV2({ ...document, rowAudioSpans: [{ ...saved, role: "music" }] }, middle.id)).toBe("effects");
    const unknown: (MusicCueTimingV2 | undefined)[] = [
      undefined,
      { sourceInFrame: 0, sourceOutFrame: 24, timelineIn: timing.timelineIn! },
      { ...timing, timelineOut: { kind: "frame", frame: 120 } },
      { ...timing, timelineIn: timing.timelineOut!, timelineOut: timing.timelineIn! },
      { ...timing, timelineIn: timing.timelineOut! },
      { ...timing, timelineOut: { kind: "word", anchor: { blockId: endpoint.id,
        tokenId: id(999999), quotedWord: "missing", anchorVersion: endpoint.version, affinity: "after" } } },
      { ...timing, timelineOut: { kind: "row_edge", blockId: middle.id, edge: "start" } },
    ];
    for (const candidate of unknown) {
      const span = { ...saved };
      if (candidate) span.timing = candidate;
      else delete span.timing;
      const variant = { ...document, rowAudioSpans: [span] };
      expect(roleLessRowAudioRoleV2(variant, middle.id), JSON.stringify(candidate)).toBe("music");
      expect(roleLessRowAudioRoleV2(variant, first.id), "saved-row fallback").toBe("effects");
    }
  });

  // #1100: Delete row on a stage direction between a bed's extended end bracket stays allowed.
  it("deletes a standalone stage direction between a Music bed and its extended end bracket", () => {
    const { doc } = setup();
    const rows = [doc.activeDraft.blocks[0]! as never, researchNote(920600), researchNote(920700)] as never as { id: string; version: number }[];
    doc.activeDraft.blocks = rows as never;
    const bed = applyRowEditV2(doc, 0, { kind: "create_row_audio_span", cueId: id(920921), rowId: rows[0]!.id, expectedRowVersion: rows[0]!.version, source: file }, undefined, undefined, [file]);
    expect(bed.ok, JSON.stringify(bed.diagnostics)).toBe(true);
    const span = bed.document.rowAudioSpans![0]!;
    span.timing = { sourceInFrame: 0, timelineIn: { kind: "row_edge", blockId: rows[0]!.id, edge: "start" }, timelineOut: { kind: "row_edge", blockId: rows[2]!.id, edge: "end" } };
    const deleted = applyRowEditV2(bed.document, bed.document.rowEditRevision ?? 0, { kind: "delete_rows", rowIds: [rows[1]!.id] });
    expect(deleted.diagnostics.map((item) => item.code)).not.toContain("AUDIO_REVIEW_REQUIRED");
    expect(deleted.ok, JSON.stringify(deleted.diagnostics)).toBe(true);
  });

  it("place_row_audio refuses Music, so the host must route Music and unassigned files through create_row_audio_span (doc package 1)", () => {
    const { doc } = setup();
    const row = doc.activeDraft.blocks[0]! as never as { id: string; version: number; tokens: { id: string; value: string }[] };
    const point = { kind: "word" as const, anchor: { blockId: row.id, tokenId: row.tokens[0]!.id, quotedWord: row.tokens[0]!.value, anchorVersion: row.version, affinity: "before" as const } };
    const music = { kind: "place_row_audio", role: "music", cueId: id(920902), expectedRevision: 0, point, sourceInFrame: 0, sourceOutFrame: 24 } as never;
    const refused = applyRowEditV2(doc, 0, music, undefined, file, [file]);
    expect(refused.ok).toBe(false);
    expect(refused.diagnostics.map((item) => item.code)).toContain("ROW_COMMAND_INVALID");
    expect(refused.document.rowAudioSpans ?? []).toEqual([]);
    const text = readFileSync(new URL("../docs/row-audio-single-cue.md", import.meta.url), "utf8");
    const pkg1 = text.slice(text.indexOf("1. **Browser: one"), text.indexOf("2. **Browser: level"));
    expect(pkg1).toMatch(/Music[^.]*create_row_audio_span/);
    expect(pkg1).toMatch(/unassigned[^.]*create_row_audio_span/i);
    expect(pkg1).toMatch(/Effects, Ambience[^.]*place_row_audio/);
    expect(pkg1).toMatch(/never[^.]*place_row_audio[^.]*Music|place_row_audio[^.]*refuses Music/i);
    // The unassigned-file claim is backed by the real Place entry point, and
    // the doc names the one chooser that remains (Add to Stash).
    expect(pkg1).toMatch(/unassigned Library file opens no role chooser[^.]*one Music cue/);
    expect(pkg1).toMatch(/#804 places named and per-use audio/);
    expect(pkg1).toMatch(/Add to Stash still asks\s+for a role/);
    const browser = readFileSync(new URL("../../project-service-host/browser/app.js", import.meta.url), "utf8");
    const place = browser.slice(browser.indexOf("async function queueResearchAudioInsert"), browser.indexOf("export function queueResearchStillInsert"));
    expect(place).not.toMatch(/chooseAudioRole/);
  });

  it("the contract doc matches the accepted S17 workflow and the shipped timing table", () => {
    const text = readFileSync(new URL("../docs/row-audio-single-cue.md", import.meta.url), "utf8");
    expect(text).not.toMatch(/role chooser only/i);
    expect(text).toMatch(/no role chooser/i);
    // Footage is source-only: Source In and Source Out, zero Script pins, in the timing section and in package 5.
    const timing = text.slice(text.indexOf("**Source-only**"), text.indexOf("The compiler and signed verifier accept"));
    const pkg5 = text.slice(text.indexOf("5. **Resolve proof"));
    for (const [name, part] of [["timing section", timing], ["package 5", pkg5]] as const) {
      expect(part, name).toMatch(/source-only/i);
      expect(part, name).toMatch(/Source In/);
      expect(part, name).toMatch(/Source Out/);
      expect(part, name).toMatch(/no Script pin|never\s+needs a Script pin/i);
      expect(part, name).not.toMatch(/requires? (a )?Script In/i);
    }
    expect(timing).toMatch(/only Source In and Source Out/);
    // Both Footage modes are named in the timing section: the script-lane mode
    // uses the three-of-four rule, the source-only mode does not.
    const modes = text.slice(text.indexOf("Footage has two modes"), text.indexOf("The compiler and signed verifier accept"));
    expect(modes).toMatch(/- \*\*With a script lane\*\*[^\n]*\n?[^-]*three-of-four rule/);
    expect(modes).toMatch(/- \*\*Source-only\*\*/);
    expect(modes.match(/^- \*\*/gm)).toHaveLength(2);
    const rows = Object.fromEntries(["Music", "Effects", "Ambience", "Dialogue"].map((role) => [role, text.split("\n").filter((line) => line.startsWith(`| ${role} |`))]));
    // One table row per three-pin combination and one for all four pins, per role.
    for (const [role, lines] of Object.entries(rows)) expect(lines.length, role).toBe(5);
    for (const line of Object.values(rows).flat()) expect(line).toMatch(/\| (builds|schema|compiler)/);
  });

  it("refuses malformed endpoints and trims instead of throwing", () => {
    const { request } = setup();
    const base = request({ kind: "allow_overlap" });
    const bad: Partial<PlaceDirectClipAudioV2>[] = [
      { endPoint: { kind: "frame", frame: 0 } as never }, { point: { kind: "frame", frame: 0 } as never },
      { point: { ...base.point, anchor: { ...base.point.anchor, affinity: "after" } } },
      { endPoint: { ...base.endPoint, anchor: { ...base.endPoint.anchor, affinity: "before" } } },
      { sourceInFrame: -1 }, { sourceInFrame: 1.5 }, { sourceOutFrame: 0 }, { sourceOutFrame: 24.5 },
    ];
    for (const change of bad) expect(planDirectClipAudioV2(clip, { ...base, ...change }), JSON.stringify(change)).toMatchObject({ ok: false, code: "ROW_COMMAND_INVALID" });
  });

  it("validates the Low setting to -60..0 dB and refuses rather than clamps", () => {
    for (const ok of [-60, -15, -0.5, 0]) expect(validateRowAudioLowAttenuationDb(ok)).toBeNull();
    for (const bad of [-60.1, 0.1, 6, Number.NaN, Number.POSITIVE_INFINITY, "-15", null, undefined]) expect(validateRowAudioLowAttenuationDb(bad)).not.toBeNull();
    expect(rowAudioLevelOffsetV2("low", -61)).toMatchObject({ ok: false });
    expect(rowAudioLevelOffsetV2("low", 3)).toMatchObject({ ok: false });
    expect(rowAudioLevelOffsetV2("full", 3)).toEqual({ ok: true, offsetDb: 0 });
  });

  it("plans a direct logged-clip use with the trusted source, placement and nominal level", () => {
    const { request } = setup();
    const plan = planDirectClipAudioV2(clip, request({ kind: "writer_acknowledged" }));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.span).toMatchObject({ role: "dialogue", source: clip, settings: { gainDb: -6, narrationOverlapAcknowledged: true },
      timing: { sourceInFrame: 0, sourceOutFrame: 24 } });
    expect(plan.span.source).not.toBe(clip);
    expect(validateRowAudioCueV2(plan.span)).toEqual([]);
  });

  it("saves the planned writer-acknowledged use through the unchanged command, identically", () => {
    const { doc, request } = setup();
    const plan = planDirectClipAudioV2(clip, request({ kind: "writer_acknowledged" }));
    if (!plan.ok || !plan.command) throw new Error("expected a command");
    const saved = applyRowEditV2(doc, 0, plan.command, undefined, clip);
    expect(saved.ok, JSON.stringify(saved.diagnostics)).toBe(true);
    expect(saved.document.rowAudioSpans).toEqual([plan.span]);
    expect(rowAudioOverlapProvenanceV2(saved.document.rowAudioSpans![0]!)).toEqual({ kind: "writer_acknowledged" });
  });

  it("an allow_overlap policy is explicit and never writes an acknowledgment", () => {
    const { request } = setup();
    const plan = planDirectClipAudioV2(clip, request({ kind: "allow_overlap" }));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.command.kind).toBe("place_direct_clip_audio");
    // Footage alone plays at Full: no saved gain, so the normal level applies.
    expect(plan.span.settings).toEqual({ overlapPolicy: "allow_overlap", fadeInMs: 0, fadeOutMs: 0 });
    expect(rowAudioLevelGainDbV2(plan.span, "full")).toEqual({ ok: true, offsetDb: nominalRowAudioGainDb("dialogue", "footage_audio") });
    expect(Object.hasOwn(plan.span.settings, "narrationOverlapAcknowledged")).toBe(false);
    expect(rowAudioOverlapProvenanceV2(plan.span)).toEqual({ kind: "policy_allow_overlap" });
    expect(validateRowAudioCueV2(plan.span)).toEqual([]);
    expect(validateRowAudioCueV2({ ...plan.span, settings: { ...plan.span.settings, narrationOverlapAcknowledged: true } })).not.toEqual([]);
  });

  it("refuses an unchosen overlap, a non-clip source and a bad window", () => {
    const { request } = setup();
    expect(planDirectClipAudioV2(clip, request({ kind: "refuse" }))).toMatchObject({ ok: false, code: "SPEECH_NARRATION_OVERLAP" });
    expect(planDirectClipAudioV2(clip, { ...request({ kind: "refuse" }), overlap: undefined as never })).toMatchObject({ ok: false, code: "ROW_COMMAND_INVALID" });
    expect(planDirectClipAudioV2(file, request({ kind: "allow_overlap" }))).toMatchObject({ ok: false, code: "ROW_COMMAND_INVALID" });
    expect(planDirectClipAudioV2(clip, { ...request({ kind: "allow_overlap" }), sourceOutFrame: 0 })).toMatchObject({ ok: false });
  });

  it("caps new fades at half the playable cue or eight seconds and preserves legacy Music fades", () => {
    const rate = { numerator: 24, denominator: 1 };
    expect(resolveMusicFadeOutFrames(5000, 144, rate)).toBe(120);
    expect(() => resolveRowAudioFadeFrames(5000, 144, rate)).toThrow("half the playable cue");
    expect(() => resolveRowAudioFadeFrames(8001, 480, rate)).toThrow("eight seconds");
    expect(resolveRowAudioFadeFrames(8000, 480, rate)).toBe(192);
    expect(resolveRowAudioFadeFrames(0, 1, rate)).toBe(0);
  });

  it("flags a fabricated acknowledgment or unsupported fade, never rewrites legacy records", () => {
    const base = { id: id(5), startRowId: id(6), endRowId: id(6), source: file };
    expect(validateRowAudioCueV2({ ...base, settings: { gainDb: -12 } })).toEqual([]);
    expect(validateRowAudioCueV2({ ...base, role: "music", settings: { fadeOutMs: 500 } })).toEqual([]);
    expect(validateRowAudioCueV2({ ...base, role: "effects", settings: { fadeOutMs: 500 } })).toEqual([]);
    expect(validateRowAudioCueV2({ ...base, role: "music", settings: { fadeInMs: 100 } })).toEqual([]);
    expect(validateRowAudioCueV2({ ...base, role: "dialogue", settings: { narrationOverlapAcknowledged: true } })).toEqual([]);
    expect(validateRowAudioCueV2({ ...base, role: "music", settings: { narrationOverlapAcknowledged: true } })).not.toEqual([]);
  });
});
