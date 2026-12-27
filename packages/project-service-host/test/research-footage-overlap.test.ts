import { beforeEach, describe, expect, it, vi } from "vitest";
import { ResearchReadError, type ResearchCutTranscriptClock } from "@vera/contracts/research-clip-client";
import { ProjectAuthError } from "@vera/project-authorization";
import { researchCandidate, researchId, researchOccurrence, researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import type { AuthoringResearchAccess } from "../src/authoring.js";
import {
  computeResearchFootageOverlap, handleResearchFootageOverlap, MAX_OVERLAP_CUTS, trimIntervalFromCutClock,
} from "../src/research-footage-overlap.js";
import { runResearchMediaWorker, type ResearchMediaConfig } from "../src/research-media-authoring.js";

vi.mock("../src/research-media-authoring.js", () => ({ runResearchMediaWorker: vi.fn() }));
const worker = vi.mocked(runResearchMediaWorker);
const base = researchCandidate();
const projectId = researchId(919000);
const mediaId = researchId(710008);
const config: ResearchMediaConfig = { projectId, mediaRoot: "/synthetic", python: "unused", cwd: "/synthetic" };
const binding = { clipId: base.id, clipVersion: 2, mediaReferenceId: mediaId, loggedStartFrame: 0, loggedEndFrame: 8 };
const clock: ResearchCutTranscriptClock = {
  schemaVersion: 1, mediaSha256: "1".repeat(64), transcriptVersionId: researchId(919001),
  trackId: base.selection.trackId, trackVersion: base.selection.transcriptVersion,
  trackContentSha256: "2".repeat(64), alignmentFingerprint: "3".repeat(64),
  alignmentAudioSha256: "sha256:" + "4".repeat(64),
  firstFrame: { numerator: 3, denominator: 5 }, frameDuration: { numerator: 1001, denominator: 24000 },
  frameCount: 8,
};
const offset = { numerator: 1, denominator: 5 };
function row(n: number, startFrame = 1, durationFrames = 2, version = 2) {
  const r = researchOccurrence(n);
  r.researchClip!.clipVersion = version;
  r.frameBinding = { ...binding, clipVersion: version };
  r.visualOnlyTiming.selectedSourceRange = { startFrame, durationFrames };
  return r;
}
function fixture(rows = [row(919100), row(919200, 5, 3)]) {
  const { doc } = researchStashFixture(false);
  doc.projectId = projectId;
  doc.activeDraft.blocks = rows;
  return doc;
}
function verified(version = 2) {
  const pin = row(919100, 1, 2, version).researchClip!;
  return { pin, binding: { ...binding, clipVersion: version }, transcriptClock: clock, audioStartOffset: offset };
}
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const entry = (start = 850, end = 900) => ({ kind: "transcript" as const,
  candidate: { ...base, selection: { ...base.selection, exportStartMs: start, exportEndMs: end } } });
function access() {
  const catalog = {
    projects: vi.fn(() => Promise.resolve([{ id: base.projectId, name: "Synthetic" }])),
    clips: vi.fn(() => Promise.resolve([entry().candidate])),
    clip: vi.fn(() => Promise.resolve(base)),
    matchedCutTranscript: vi.fn<NonNullable<AuthoringResearchAccess["catalog"]["matchedCutTranscript"]>>()
      .mockResolvedValue({ precision: "cue", entries: [] }),
  };
  const authorizeTimelineProject = vi.fn(() => Promise.resolve());
  const research = { catalog, authorizeTimelineProject };
  return { research, catalog, authorizeTimelineProject };
}
const calculate = (doc: ReturnType<typeof fixture>, research: AuthoringResearchAccess,
  options: ResearchMediaConfig | undefined = config, entries = [entry()], signal?: AbortSignal) =>
  computeResearchFootageOverlap(doc, entries, research, options, projectId, base.projectId, signal);

beforeEach(() => {
  worker.mockReset();
  worker.mockImplementation((_config, command) => Promise.resolve(bytes(verified((command as { clipVersion: number }).clipVersion))));
});

describe("exact pinned trim overlap evidence", () => {
  it("adds the signed rational offset without rounding and rejects unsupported intervals", () => {
    expect(trimIntervalFromCutClock(clock, offset, { startFrame: 1, durationFrames: 2 })).toEqual({
      start: { numerator: 20201, denominator: 24000 }, end: { numerator: 7401, denominator: 8000 },
    });
    expect(trimIntervalFromCutClock(clock, { numerator: -1, denominator: 5 }, { startFrame: 1, durationFrames: 2 })?.start)
      .toEqual({ numerator: 10601, denominator: 24000 });
    for (const bad of [null, { numerator: 0, denominator: 0 }, { numerator: -1, denominator: 1 },
      { numerator: Number.MAX_SAFE_INTEGER + 1, denominator: 1 }]) {
      expect(trimIntervalFromCutClock(clock, bad, { startFrame: 1, durationFrames: 2 })).toBeNull();
    }
    expect(trimIntervalFromCutClock(clock, offset, { startFrame: 7, durationFrames: 2 })).toBeNull();
  });

  it("reads the old cut and confirms the unshifted clock only once across trims and candidates", async () => {
    const { research, catalog } = access();
    const doc = fixture();
    const before = structuredClone(doc);
    const result = await calculate(doc, research, config, [entry(), entry(1200, 1300)]);
    expect(result[0]?.script).toMatchObject({ count: 1, confirmedUses: [{ rowId: doc.activeDraft.blocks[0]!.id }] });
    expect(result[1]?.script).toEqual({ count: 0, confirmedUses: [] });
    expect(worker).toHaveBeenCalledTimes(1);
    expect(worker.mock.calls[0]?.[1]).toEqual({ action: "read_cut_clock", researchProjectId: base.projectId,
      clipId: base.id, clipVersion: 2 });
    expect(catalog.matchedCutTranscript).toHaveBeenCalledTimes(1);
    expect(catalog.matchedCutTranscript.mock.calls[0]?.[1]).toEqual(clock);
    expect(catalog.matchedCutTranscript.mock.calls[0]?.[2]).toBe(worker.mock.calls[0]?.[3]);
    expect(doc).toEqual(before);
  });

  it.each([true, false])("checks each saved claim independently, invalid first=%s", async invalidFirst => {
    const { research, catalog } = access();
    const valid = row(919100);
    const invalid = row(919200);
    invalid.researchClip!.loggedSelection.exportStartMs += 1;
    const doc = fixture(invalidFirst ? [invalid, valid] : [valid, invalid]);
    const [result] = await calculate(doc, research);
    expect(result?.script).toMatchObject({ count: null, confirmedUses: [{ rowId: valid.id }] });
    expect(worker).toHaveBeenCalledTimes(1);
    expect(catalog.matchedCutTranscript).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("checks each saved media binding independently, invalid first=%s", async invalidFirst => {
    const { research, catalog } = access();
    const valid = row(919100);
    const invalid = row(919200);
    const otherMedia = researchId(929901);
    invalid.frameBinding = { ...binding, mediaReferenceId: otherMedia };
    invalid.payload.source = { kind: "media_reference", mediaReferenceId: otherMedia };
    const doc = fixture(invalidFirst ? [invalid, valid] : [valid, invalid]);
    const [result] = await calculate(doc, research);
    expect(result?.script).toMatchObject({ count: null, confirmedUses: [{ rowId: valid.id }] });
    expect(worker).toHaveBeenCalledTimes(1);
    expect(catalog.matchedCutTranscript).toHaveBeenCalledTimes(1);
  });

  it("does not reuse transcript confirmation for different segment claims", async () => {
    const { research, catalog } = access();
    const invalid = row(919200);
    invalid.researchClip!.loggedSelection.firstSegmentId = researchId(929900);
    catalog.matchedCutTranscript.mockImplementation(pin => Promise.resolve(pin.loggedSelection.firstSegmentId ===
      base.selection.firstSegmentId ? { precision: "cue", entries: [] } : null));
    const [result] = await calculate(fixture([invalid, row(919100)]), research);
    expect(result?.script).toMatchObject({ count: null, confirmedUses: [{ rowId: researchId(919100) }] });
    expect(worker).toHaveBeenCalledTimes(1);
    expect(catalog.matchedCutTranscript).toHaveBeenCalledTimes(2);
  });

  it("bounds distinct cut reads and retains confirmed uses", async () => {
    const { research } = access();
    const doc = fixture(Array.from({ length: MAX_OVERLAP_CUTS + 1 }, (_, i) => row(920000 + 10 * i, 1, 2, i + 1)));
    const [result] = await calculate(doc, research);
    expect(worker).toHaveBeenCalledTimes(MAX_OVERLAP_CUTS);
    expect(result?.script.count).toBeNull();
    expect(result?.script.confirmedUses).toHaveLength(MAX_OVERLAP_CUTS);
  });

  it("keeps unknown evidence unknown; does not read unrelated or unconfigured media", async () => {
    const { research, catalog } = access();
    const doc = fixture();
    worker.mockResolvedValueOnce(bytes({ ...verified(), audioStartOffset: null }));
    expect((await calculate(doc, research))[0]?.script.count).toBeNull();
    expect(catalog.matchedCutTranscript).not.toHaveBeenCalled();
    worker.mockResolvedValueOnce(bytes({ ...verified(), transcriptClock: { ...clock, firstFrame: null } }));
    expect((await calculate(doc, research))[0]?.script.count).toBeNull();
    worker.mockClear();
    expect((await calculate(doc, research, { ...config, projectId: researchId(999) }))[0]?.script.count).toBeNull();
    expect(worker).not.toHaveBeenCalled();
  });

  it("bounds a noncooperative confirmation under the same request budget", async () => {
    const { research, catalog } = access();
    catalog.matchedCutTranscript.mockReturnValue(new Promise(() => {}));
    const [result] = await calculate(fixture([row(919100), row(919200, 1, 2, 3)]),
      research, { ...config, overlapEvidenceBudgetMs: 30 });
    expect(result?.script).toEqual({ count: null, confirmedUses: [] });
    expect(worker).toHaveBeenCalledTimes(1);
    expect(catalog.matchedCutTranscript).toHaveBeenCalledTimes(1);
    expect(catalog.matchedCutTranscript.mock.calls[0]?.[2]?.aborted).toBe(true);
  });

  it("aborts the whole read on caller disconnect while confirmation is pending", async () => {
    const { research, catalog } = access();
    const controller = new AbortController();
    catalog.matchedCutTranscript.mockImplementation(async () => {
      controller.abort();
      return new Promise(() => {});
    });
    await expect(calculate(fixture(), research, config, [entry()], controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(worker.mock.calls[0]?.[3]?.aborted).toBe(true);
  });

  it("does not downgrade a transcript authorization refusal to an unknown count", async () => {
    const { research, catalog } = access();
    catalog.matchedCutTranscript.mockRejectedValue(new ResearchReadError(403, "denied"));
    await expect(calculate(fixture(), research)).rejects.toMatchObject({ status: 403 });
  });
});

describe("overlap read gates with bounded evidence", () => {
  it.each(["head", "permission", "research"] as const)("rechecks %s before publishing a timed-out count", async gate => {
    const { research, catalog, authorizeTimelineProject } = access();
    const doc = fixture();
    const digest = "sha256:" + "a".repeat(64);
    const head = { projectId, revision: 1, digest, document: doc };
    const projects = vi.fn(() => Promise.resolve(Response.json(head)));
    catalog.matchedCutTranscript.mockImplementation(async () => {
      if (gate === "head") head.revision += 1;
      if (gate === "permission") authorizeTimelineProject.mockRejectedValue(new ProjectAuthError("action_not_allowed", 403));
      if (gate === "research") catalog.projects.mockResolvedValue([]);
      return new Promise(() => {});
    });
    const request = new Request("http://localhost/overlap", { method: "POST", body: JSON.stringify({
      timelineProjectId: projectId, researchProjectId: base.projectId, expectedRevision: 1, expectedDigest: digest,
      expectedRowEditRevision: doc.rowEditRevision ?? 0,
    }) });
    const result = await handleResearchFootageOverlap(request, research, projects, "Bearer synthetic",
      { ...config, overlapEvidenceBudgetMs: 30 });
    expect(result.status).toBe(gate === "head" ? 409 : 403);
    expect(await result.json()).not.toHaveProperty("candidates");
    expect(catalog.matchedCutTranscript).toHaveBeenCalledTimes(1);
  });
});

it("matches a frame-by-frame oracle across random trims, millisecond revisions and source rates", async () => {
  const { deriveResearchClipOverlapUsageV2, hasTranscriptSnapshotV2, listSavedResearchClipOccurrencesV2, savedResearchTrimEvidenceKeyV2 } =
    await import("@vera/contracts/authoring-v2");
  let seed = 687;
  const random = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * limit / 2 ** 32);
  };
  for (let trial = 0; trial < 1000; trial++) {
    const fps = [24000, 30000, 60000, 1000 * (1 + random(120))][random(4)]!;
    const ticks = fps % 1000 === 0 && trial % 2 ? 1000 : 1001;
    const start = 1 + random(60), length = 1 + random(30);
    const placement = row(919100, start, length);
    placement.frameBinding!.loggedEndFrame = 100;
    const doc = fixture([placement]);
    const occurrence = listSavedResearchClipOccurrencesV2(doc).filter(hasTranscriptSnapshotV2).find(o => o.surface === "script")!;
    const interval = trimIntervalFromCutClock({
      firstFrame: { numerator: 0, denominator: 1 }, frameDuration: { numerator: ticks, denominator: fps }, frameCount: 100,
    }, { numerator: 0, denominator: 1 }, { startFrame: start, durationFrames: length })!;
    const left = random(Math.ceil(100000 * ticks / fps)), right = left + 1 + random(500);
    // Enumerate each occupied source frame in integer ticks, independently of the interval helper.
    let hit = false;
    for (let frame = start; frame < start + length; frame++) {
      if (frame * ticks * 1000 < right * fps && (frame + 1) * ticks * 1000 > left * fps) hit = true;
    }
    const evidence = new Map([[savedResearchTrimEvidenceKeyV2(doc, occurrence), interval]]);
    expect(deriveResearchClipOverlapUsageV2(doc, entry(left, right).candidate, evidence).script.count,
      JSON.stringify({ trial, fps, ticks, start, length, left, right })).toBe(Number(hit));
  }
});

it.each([24000, 30000])("counts exactly one verified frame at %i/1001 fps but not a touching edge", async fps => {
  // At 0.8 s + (fps / 1000) frames the source clock reads exactly 1.801 s.
  const start = fps / 1000;
  const placement = row(919100, start, 1);
  const cut = verified();
  placement.frameBinding!.loggedEndFrame = cut.binding.loggedEndFrame = 60;
  cut.transcriptClock = { ...clock, frameCount: 60, frameDuration: { numerator: 1001, denominator: fps } };
  worker.mockResolvedValue(bytes(cut));
  const results = await calculate(fixture([placement]), access().research, config,
    [entry(1700, 1801), entry(1801, 1900), entry(1900, 2000)]);
  expect(results.map(result => result.script.count)).toEqual([0, 1, 0]);
});
