import { describe, expect, it } from "vitest";
import type { NarrationBlockV2, ScriptDocumentV2, VisualOnlyBlockV2, OverlayEventV2, NarratedVisualPayloadV2 } from "@vera/contracts/v2";
import { formatBuildElapsed, formatScriptLength, advanceOffer, makeWall, matchingBuild, stageDisplay, scoreHit, scoreMiss, readBest, saveBest } from "../browser/clip-breaker-model.js";
import { scriptSegments } from "../browser/clip-breaker-segments.js";

const head = { projectId: "project-a", revision: 4, digest: "sha256:" + "a".repeat(64) };
const job = { projectId: head.projectId, jobId: "job-a", leaseEpoch: 1, revision: 4,
  documentDigest: head.digest, status: "running", mode: "studio", stageKey: "compiling" };

describe("Clip Breaker opt-in", () => {
  it("offers only after three seconds of the same observed running build", () => {
    const a = advanceOffer(null, job, head, 0);
    expect(a.offered).toBe(false);
    expect(advanceOffer(a, job, head, 2999).offered).toBe(false);
    expect(advanceOffer(a, job, head, 3000).offered).toBe(true);
    for (const status of ["queued", "leased", "failed", "cancelled", "needs_action",
      "waiting_reconcile", "verified_native"]) {
      expect(advanceOffer(a, { ...job, status }, head, 3000).offered).toBe(false);
    }
    expect(advanceOffer(a, { ...job, jobId: "job-b" }, head, 3000).offered).toBe(false);
    expect(advanceOffer(a, { ...job, leaseEpoch: 2 }, head, 3000).offered).toBe(false);
    expect(advanceOffer(a, job, { ...head, revision: 5 }, 3000).offered).toBe(false);
  });
});

describe("snapshot and stage display", () => {
  it("formats only authoritative nonnegative integer elapsed milliseconds", () => {
    expect(formatBuildElapsed(134_000)).toBe("2 min 14 s");
    expect(formatBuildElapsed(60_000)).toBe("1 min 0 s");
    expect(formatBuildElapsed(999)).toBe("less than 1 s");
    expect(formatBuildElapsed(0)).toBe("0 s");
    for (const value of [undefined, null, -1, NaN, Infinity, "134000", 2.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(formatBuildElapsed(value)).toBeNull();
    }
  });
  it("states the saved rows and an estimated runtime, or the rows alone when nothing is timed", () => {
    expect(formatScriptLength({ rows: 47, total: 392.4, untimed: 0 })).toBe("47 rows, est. 6 min 32 s runtime.");
    expect(formatScriptLength({ rows: 1, total: 3.6, untimed: 0 })).toBe("1 row, est. 4 s runtime.");
    expect(formatScriptLength({ rows: 1200, total: 60, untimed: 1 })).toBe("1,200 rows, est. 1 min 0 s runtime, excludes 1 untimed row.");
    expect(formatScriptLength({ rows: 3, total: 60, untimed: 2 })).toBe("3 rows, est. 1 min 0 s runtime, excludes 2 untimed rows.");
    expect(formatScriptLength({ rows: 3, total: null, untimed: 0 })).toBe("3 rows.");
    expect(formatScriptLength({ rows: 3, total: 0, untimed: 3 })).toBe("3 rows.");
  });
  it("requires exact project and saved head, and resets the observed delay on interruption", () => {
    expect(matchingBuild(job, head)).toBe(true);
    for (const build of [
      { ...job, projectId: "project-b" }, { ...job, documentDigest: "other" },
      { ...job, revision: 3 }, { ...job, mode: "other" }, { ...job, jobId: "" },
      { ...job, leaseEpoch: -1 }, { ...job, superseded: true as const },
    ]) expect(matchingBuild(build, head)).toBe(false);
    const first = advanceOffer(null, job, head, 5);
    expect(advanceOffer(first, { ...job, stageKey: null }, head, 5000).offered).toBe(false);
    expect(advanceOffer(first, job, { ...head, projectId: "project-b" }, 5000).offered).toBe(false);
    const interrupted = advanceOffer(first, null, head, 2000);
    expect(advanceOffer(interrupted, job, head, 5000).offered).toBe(false);
    expect(advanceOffer(first, job, head, 0).offered).toBe(false);
    expect(advanceOffer(first, job, head, NaN).offered).toBe(false);
    const newHead = { ...head, digest: "new-digest", revision: 5 };
    expect(advanceOffer(first, { ...job, revision: 5, documentDigest: newHead.digest }, newHead, 5000).offered).toBe(false);
  });

  it("uses only current stage evidence and mode-specific verified terminal", () => {
    expect(stageDisplay(job)).toMatchObject({ ready: false, ordinal: 3, total: 7, percent: 28 });
    expect(stageDisplay({ ...job, mode: "free" })).toMatchObject({ ordinal: 3, total: 5, percent: 40 });
    expect(stageDisplay({ ...job, stageKey: "generating_speech" })?.percent).toBe(0);
    expect(stageDisplay({ ...job, stageKey: "verifying_timeline" })?.percent).toBe(85);
    expect(stageDisplay({ ...job, stageKey: "uploading" })).toEqual({ ready: false, stageKey: "uploading", percent: null });
    expect(stageDisplay({ ...job, stageKey: "unknown" })).toEqual({ ready: false, stageKey: null, percent: null });
    expect(stageDisplay({ ...job, status: "verified_package" })).toBeNull();
    expect(stageDisplay({ ...job, mode: "free", status: "verified_native" })).toBeNull();
    expect(stageDisplay({ ...job, status: "verified_native" })).toEqual({ ready: true, percent: 100 });
    expect(stageDisplay({ ...job, mode: "free", status: "verified_package" })).toEqual({ ready: true, percent: 100 });
    for (const status of ["waiting_reconcile", "import_confirmed", "ready_to_import", "failed", "cancelled"]) {
      expect(stageDisplay({ ...job, status })).toBeNull();
    }
  });
});

describe("deterministic script walls", () => {
  it("matches the locked VERA fallback and repeats the short sample without inventing colors", () => {
    const empty = makeWall([]);
    expect(empty.rows.map(row => row.map(b => [b.kind, b.text]))).toEqual([
      [["vera", "V"], ["vera", "E"], ["vera", "R"], ["vera", "A"]],
      [["gfx", "Write"], ["vo", "a"], ["vo", "script"], ["gfx", "and"], ["vo", "this"], ["vo", "wall"]],
      [["vo", "becomes"], ["quote", "your"], ["vo", "words"]],
    ]);
    expect(makeWall([{ kind: "vo", text: "one two" }]).kind).toBe("empty");
    const text = "Cold open: the harbour at dawn. Fade in title.";
    const wall = makeWall([{ kind: "vo", text }], 0, labels => labels.length <= 9);
    expect(wall.kind).toBe("short");
    expect(wall.rows).toHaveLength(6);
    for (const row of wall.rows) {
      expect(row.map(b => b.text).join(" ")).toBe(text);
      expect(row.every(b => b.kind === "vo" && b.grow === Math.max(2, b.text.length))).toBe(true);
    }
    expect(new Set(wall.rows.flat().map(b => b.id)).size).toBe(54);
    expect(makeWall([{ kind: "vo", text }], 0, labels => labels.length <= 9)).toEqual(wall);
    expect(makeWall([{ kind: "vo", text }], 1, labels => labels.length <= 9).rows[0]?.[0]?.id).toBe("1:0:0");
  });

  it("does not lose words across levels, merge distinct source segments, or mutate input", () => {
    const text = Array.from({ length: 250 }, (_, i) => "word" + i).join(" ");
    const input = Object.freeze([
      Object.freeze({ kind: "gfx" as const, text: "Carrow Point, 1961" }),
      Object.freeze({ kind: "vo" as const, text: "For forty years," }),
      Object.freeze({ kind: "vo" as const, text }),
      Object.freeze({ kind: "quote" as const, text: "“The ships didn't know it was me.”" }),
    ]);
    const fits = (labels: readonly string[]) => labels.length <= 4;
    const first = makeWall(input, 0, fits);
    expect(first.kind).toBe("long");
    expect(first.levels).toBeGreaterThan(1);
    expect(first.rows[0]?.slice(0, 3).map(b => b.text)).toEqual(["Carrow Point,", "1961", "For forty years,"]);
    const all = Array.from({ length: first.levels }, (_, level) => makeWall(input, level, fits)).flatMap(w => w.rows.flat());
    expect(all.map(b => b.text).join(" ")).toBe(input.map(s => s.text).join(" "));
    expect(all.filter(b => b.kind === "quote").map(b => b.text).join(" ")).toBe(input[3]?.text);
    expect(makeWall(input, first.levels, fits).rows.map(r => r.map(b => b.text))).toEqual(first.rows.map(r => r.map(b => b.text)));
    expect(input[2]?.text).toBe(text);
    expect(first.rows.every(row => row.length <= 4)).toBe(true);
  });

  it("splits oversized tokens at graphemes, retains punctuation and handles a too-wide short passage", () => {
    const token = "👩🏽‍🚀e\u0301漢";
    const wall = makeWall([{ kind: "quote", text: token + " سلام! café" }], 0,
      labels => labels.length <= 3 && labels.every(label => Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(label)).length <= 1));
    expect(wall.rows[0]?.map(b => b.text)).toEqual(["👩🏽‍🚀", "e\u0301", "漢"]);
    expect(wall.rows.flat().every(b => b.kind === "quote")).toBe(true);
    const wide = "X".repeat(80);
    const fit = (labels: readonly string[]) => labels.length <= 3 && labels.every(s => s.length <= 1);
    const multi = makeWall([{ kind: "gfx", text: wide + " a b" }], 0, fit);
    expect(multi.kind).toBe("long");
    expect(multi.levels).toBeGreaterThan(1);
    const joined = Array.from({ length: multi.levels }, (_, i) => makeWall([{ kind: "gfx", text: wide + " a b" }], i, fit))
      .flatMap(w => w.rows.flat()).map(b => b.text).join("");
    expect(joined).toBe(wide + "ab");
  });
});

describe("saved script projection", () => {
  const graphic: NarratedVisualPayloadV2 = {
    kind: "visual", payloadId: "payload", pictureKind: "graphic",
    source: { kind: "graphic_revision", graphicId: "not-copy", revisionId: "not-copy" },
    sourceUsage: null, audioPolicy: "mute", displayName: "MAP: northern coast",
  };
  const row: NarrationBlockV2 = {
    type: "narration", id: "row", orderKey: "1", version: 1, state: "active",
    text: "At dawn [quietly now] she spoke.\nLiteral [words].",
    tokens: [
      { id: "t1", value: "At", startOffset: 0, endOffset: 2 },
      { id: "t2", value: "dawn", startOffset: 3, endOffset: 7 },
      { id: "t3", value: "quietly", spoken: false, startOffset: 9, endOffset: 16 },
      { id: "t4", value: "now", spoken: false, startOffset: 17, endOffset: 20 },
      { id: "t5", value: "she", startOffset: 22, endOffset: 25 },
      { id: "t6", value: "spoke.", startOffset: 26, endOffset: 32 },
      { id: "t7", value: "Literal", startOffset: 33, endOffset: 40 },
      { id: "t8", value: "words", startOffset: 42, endOffset: 47 },
    ],
    notes: ["not copy"], timingPolicy: "narration_spine", overlayEvents: [],
    primaryVisualSequence: { id: "sequence", version: 1, slots: [
      { id: "slot", kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
        payload: graphic, playoutPolicy: "match_structural_interval", version: 1 },
      { id: "return", kind: "return", parentSlotId: "slot", inpoint: null, version: 1 },
    ] },
    unattachedVisuals: [{ slotId: "unplaced", payload: { ...graphic, displayName: "unplaced" }, version: 1 }],
  };
  const quote: OverlayEventV2 = {
    id: "quote", version: 1, payload: { ...graphic, displayName: "background not copy" },
    timing: { kind: "timed", start: { kind: "word", anchor: {
      blockId: "row", tokenId: "t5", affinity: "before", quotedWord: "she", anchorVersion: 1,
    } }, durationMs: 1000 },
    quoteBox: { researchQuoteId: "quote-id", displayText: "“Bonjour, 世界!”", speakerName: "not copy",
      speakerTitle: "not copy", citationText: "not copy", italicSpan: null, templateRevision: "template",
      backgroundPayloadId: "payload" },
  };
  const visual: VisualOnlyBlockV2 = {
    type: "visual_only", id: "visual", orderKey: "2", version: 1,
    payload: { kind: "visual", payloadId: "wall", pictureKind: "wall_of_text", source: { kind: "wall_of_text", text: "Carrow Point,\n1961" }, audioPolicy: "mute" },
    visualOnlyTiming: { kind: "visual_only" },
    additionalVisuals: [{
      payload: { kind: "visual", payloadId: "graphic", pictureKind: "graphic",
        source: { kind: "graphic_revision", graphicId: "invisible ID", revisionId: "invisible ID" }, audioPolicy: "mute" },
      visualOnlyTiming: { kind: "visual_only" },
    }],
  };

  it("reads only saved active narration, actual quote and graphic copy in row and cue order", () => {
    const doc: ScriptDocumentV2 = {
      schemaVersion: "script-document/v2", id: "doc", projectId: "project-a", title: "not copy",
      activeDraft: { blocks: [visual, { ...row, overlayEvents: [quote] },
        { ...row, id: "excluded", state: "excluded" },
        { ...row, id: "plain", plainDirection: true, primaryVisualSequence: { id: "plain-sequence", slots: [], version: 1 } },
        { type: "note_draft", id: "note", orderKey: "3", text: "not copy", state: "excluded", version: 1 }],
      supportingItems: [] },
      ideaOutline: [], extras: [], liveHeadSequence: 0, liveStateVector: "", liveContentHash: head.digest,
      stash: [{ id: "stash", rows: [{ ...row, text: "stash not copy" }], supportingItems: [] }],
    };
    const original = structuredClone(doc);
    expect(scriptSegments(doc)).toEqual([
      { kind: "gfx", text: "Carrow Point, 1961" },
      { kind: "vo", text: "At dawn she spoke. Literal [words]." },
      { kind: "gfx", text: "MAP: northern coast" },
      { kind: "quote", text: "“Bonjour, 世界!”" },
    ]);
    expect(doc).toEqual(original);
  });
});

describe("local scoring", () => {
  it("counts one hit, resets streak on miss and safely retains only a nonnegative best score", () => {
    const state = Object.freeze({ score: 20, streak: 2 });
    expect(scoreHit(state)).toEqual({ score: 30, streak: 3 });
    expect(scoreMiss(state)).toEqual({ score: 20, streak: 0 });
    expect(state).toEqual({ score: 20, streak: 2 });
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
    expect(readBest(storage)).toBe(0);
    expect(saveBest(storage, 30)).toBe(30);
    expect(saveBest(storage, 10)).toBe(30);
    expect([...data.values()]).toEqual(["30"]);
    for (const invalid of ["-1", "1.5", "Infinity", "0x1", "9007199254740992"]) {
      storage.setItem("vera.clipBreaker.best", invalid);
      expect(readBest(storage)).toBe(0);
    }
    expect(saveBest(null, 20, 30)).toBe(30);
    expect(saveBest(null, NaN, Infinity)).toBe(0);
  });
});
