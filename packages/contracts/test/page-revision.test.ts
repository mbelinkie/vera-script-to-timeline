import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PAGE_REVISION_SCHEMA, PageRevisionError, activeRegionBoxes, applyPageEdit, applyRevisionToPlacement, classifyStoredPlacement,
  commitRefresh, oneBoxFromLines, pageHead, pageRevisionHash, pinNewPlacement, readPageHistory, readPagePlacementPin,
  pageLinesFromSpotlightConfirmation, readPageRevision, refreshConfirmationDigest, resolvePinnedRevision, type ExplicitApply, type PageHistory,
  type SpotlightConfirmation, type SpotlightOcrGeometry, type RefreshRemapEvidence,
  type PageEdit, type PagePlacementPin, type PageRegion, type PageRevision, type RefreshCommit, type RefreshDecision, type RefreshReview, type RegionOutcome,
} from "../src/page-revision.js";
import { buildBaseHistory, capture, digest, ids, revenueLines } from "./page-revision-scenario.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "page-revision");
const file = (name: string) => join(dir, name);
const T = "2026-12-02T09:00:00.000Z";
const json = <V>(v: V): V => JSON.parse(JSON.stringify(v)) as V;

const movedLines = revenueLines.map((l) => ({ ...l, y: l.y - 10 }));
/** Real #41 author confirmations on capture B, generated once by packages/spotlight-evidence (see the fixture's description). */
const conf41 = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", "page-revision", "spotlight-confirmations.json"), "utf8")) as
  { revenue: SpotlightConfirmation & { geometry: SpotlightOcrGeometry }; qualification: SpotlightConfirmation & { geometry: SpotlightOcrGeometry }; evidence: RefreshRemapEvidence[] };
/** The #41 geometry digest: SHA-256 of key-sorted JSON plus a newline (packages/spotlight-evidence `digest`). */
const geometryDigest41 = (geometry: unknown) => {
  const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(",")}]`
    : v !== null && typeof v === "object" ? `{${Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, c]) => `${JSON.stringify(k)}:${canon(c)}`).join(",")}}` : JSON.stringify(v);
  return `sha256:${createHash("sha256").update(`${canon(geometry)}\n`, "utf8").digest("hex")}`;
};
/** A #41 confirmation re-issued (with a matching geometry digest) for other line rectangles on the same raster. */
const withGeometry = (c: SpotlightConfirmation, rects: { x: number; y: number; width: number; height: number }[]): SpotlightConfirmation & { geometry: SpotlightOcrGeometry } => {
  const geometry = rects.map((r, i) => ({ id: `sha256:${String(i).repeat(64)}`, granularity: "line" as const, ...r }));
  return { ...c, geometry, geometryDigest: geometryDigest41(geometry) };
};
const qualLines = [{ x: 100, y: 510, width: 620, height: 25 }, { x: 100, y: 538, width: 400, height: 25 }];
const redrawBox = { x: 820, y: 210, width: 300, height: 200 };

function reviewFor(history: PageHistory): RefreshReview {
  return {
    baseHead: pageHead(history),
    capture: capture(ids.cap2, "b"),
    evidence: conf41.evidence,
    regions: [
      { regionId: ids.rRevenueText, outcome: "remapped", confirmation: conf41.revenue, wordRange: { start: 40, end: 59 } },
      { regionId: ids.rRevenueBox, outcome: "missing" },
      { regionId: ids.rQual, outcome: "carried_over", confirmation: conf41.qualification },
      { regionId: ids.rTop, outcome: "missing" },
    ],
  };
}
const goodDecisions: RefreshDecision[] = [
  { regionId: ids.rRevenueText, decision: "accept" },
  { regionId: ids.rRevenueBox, decision: "redraw", box: redrawBox },
  { regionId: ids.rQual, decision: "accept" },
  { regionId: ids.rTop, decision: "remove" },
];
function commitFor(review: RefreshReview, decisions: RefreshDecision[] = goodDecisions, over: Partial<RefreshCommit> = {}): RefreshCommit {
  return { action: "save", expected: review.baseHead, capture: review.capture,
    confirmationDigest: refreshConfirmationDigest(review, decisions), decisions, ...over };
}

interface RefreshFixture {
  description: string; history: PageHistory; review: RefreshReview; commit: RefreshCommit;
  expect: { ok: boolean; reason?: string; revision?: number };
}
function fixtures(): Record<string, unknown> {
  const history = buildBaseHistory();
  const review = reviewFor(history);
  const refreshed = commitFor(review);
  const conflicting = { ...review, capture: capture(ids.cap2, "b") };
  const bad = commitFor(conflicting, goodDecisions, { capture: capture(ids.cap2, "c") });
  const done = commitRefresh(history, review, refreshed, T);
  if (!done.ok) throw new Error(done.reason);
  return {
    "normal-refresh.json": { description: "Reviewed refresh: found text accepted, drawn box redrawn, Top comment's only region removed (the empty group keeps its id); one atomic revision.",
      history, review, commit: refreshed, expect: { ok: true, revision: 9 } },
    "conflicting-refresh.json": { description: "Conflicting capture/hash: the confirmed capture differs from the reviewed one. Previous revision stays intact.",
      history, review: conflicting, commit: bad, expect: { ok: false, reason: "capture_conflict" } },
    "saved-build.json": { description: "Consumer records beside a Page: a Build pinned to revision 8, a separate Quote and a shared source thread. Refresh never touches them.",
      sourceId: ids.source, history,
      build: { buildId: "00000000-0000-4000-8000-0000000009b1", pagePin: pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.topComment] }) },
      quotes: [{ id: "00000000-0000-4000-8000-0000000007a1", sourceId: ids.source, text: "A separate quote logged in Text view." }],
      threads: [{ sourceId: ids.source, comments: [{ id: "c1", author: "Maya", text: "Check the revenue figure." }] }],
      afterRefresh: done.history.revisions.length },
  };
}

function tamper(mutate: (last: PageRevision) => void, index = 7): PageHistory {
  const h = json(buildBaseHistory());
  const rev = h.revisions[index]!;
  mutate(rev);
  rev.revisionHash = pageRevisionHash(rev); // rehashed so only the structural guard can catch it
  for (let i = index + 1; i < h.revisions.length; i++) {
    const next = h.revisions[i]!;
    next.parentHash = h.revisions[i - 1]!.revisionHash;
    next.revisionHash = pageRevisionHash(next);
  }
  return h;
}

function refreshedHistory() {
  const base = buildBaseHistory();
  const review = reviewFor(base);
  const r = commitRefresh(base, review, commitFor(review), T);
  if (!r.ok) throw new Error(r.reason);
  return { base, refreshed: r.history };
}

describe("conformance fixtures", () => {
  it("match the controlled scenario (regenerate with UPDATE_PAGE_FIXTURES=1)", () => {
    for (const [name, fixture] of Object.entries(fixtures())) {
      if (process.env.UPDATE_PAGE_FIXTURES === "1") {
        mkdirSync(dir, { recursive: true });
        writeFileSync(file(name), `${JSON.stringify(fixture, null, 2)}\n`);
      }
      expect(JSON.parse(readFileSync(file(name), "utf8"))).toEqual(json(fixture));
    }
  });

  it("normal refresh saves capture, geometry and version atomically", () => {
    const f = JSON.parse(readFileSync(file("normal-refresh.json"), "utf8")) as RefreshFixture;
    const history = readPageHistory(f.history);
    const result = commitRefresh(history, f.review, f.commit, T);
    if (!result.ok) throw new Error(result.reason);
    expect(result.revision.revision).toBe(f.expect.revision);
    expect(result.revision.capture.captureId).toBe(ids.cap2);
    expect(result.revision.groups.map((g) => g.name)).toEqual(["Revenue figures", "Qualification", "Top comment"]);
    expect(result.revision.removals).toEqual([{ groupId: ids.topComment, regionId: ids.rTop, reason: "missing_on_capture" }]);
    const [text, box] = result.revision.groups[0]!.regions;
    expect(text!.remap).toEqual({ fromRevision: 8, fromRegionId: ids.rRevenueText, outcome: "remapped", evidenceId: conf41.revenue.recordId });
    expect(text!.lineBoxes).toEqual(movedLines);
    expect(text!.wordRange).toEqual({ start: 40, end: 59 });
    expect(text!.box).toEqual(oneBoxFromLines(movedLines, result.revision.capture));
    expect(box).toEqual({ id: ids.rRevenueBox, kind: "box", shape: "box", box: redrawBox });
    const qual = result.revision.groups[1]!.regions[0]!;
    expect(qual.wordRange).toBeUndefined(); // the old offsets (70–88) belong to capture A
    expect(qual.remap).toEqual({ fromRevision: 8, fromRegionId: ids.rQual, outcome: "carried_over", evidenceId: conf41.qualification.recordId });
    expect(qual.lineBoxes).toEqual(qualLines);
    expect(readPageHistory(json(result.history))).toEqual(result.history);
    expect(result.history.revisions.slice(0, 8)).toEqual(history.revisions);
  });

  it("conflicting refresh leaves the previous revision intact", () => {
    const f = JSON.parse(readFileSync(file("conflicting-refresh.json"), "utf8")) as RefreshFixture;
    const history = readPageHistory(f.history);
    const result = commitRefresh(history, f.review, f.commit, T);
    expect(result).toMatchObject({ ok: false, reason: f.expect.reason });
    expect(result.history).toBe(history);
  });

  it("a saved Build keeps its revision; same-source Quote and comments are untouched by refresh and edits", () => {
    const f = JSON.parse(readFileSync(file("saved-build.json"), "utf8")) as {
      history: PageHistory; build: { pagePin: PagePlacementPin };
      quotes: { sourceId: string }[]; threads: { sourceId: string }[];
    };
    const before = JSON.stringify({ q: f.quotes, t: f.threads, b: f.build });
    let history = readPageHistory(f.history);
    const review = reviewFor(history);
    const refreshed = commitRefresh(history, review, commitFor(review), T);
    if (!refreshed.ok) throw new Error(refreshed.reason);
    const edited = applyPageEdit(refreshed.history, pageHead(refreshed.history), { kind: "rename_group", groupId: ids.revenue, name: "Renamed" }, T);
    if (!edited.ok) throw new Error(edited.reason);
    history = edited.history;
    const pin = readPagePlacementPin(f.build.pagePin);
    expect(resolvePinnedRevision(history, pin)).toEqual(readPageRevision(f.history.revisions[7]));
    expect(resolvePinnedRevision(history, pin)?.capture.captureId).toBe(ids.cap1);
    expect(JSON.stringify({ q: f.quotes, t: f.threads, b: f.build })).toBe(before);
    expect([...f.quotes, ...f.threads].every((x) => x.sourceId === history.revisions[0]!.sourceId)).toBe(true);
  });
});

describe("Page edits (Research autosave)", () => {
  it("round-trips mixed regions, ordered groups and stable ids through rename, reorder and removal", () => {
    const history = buildBaseHistory();
    expect(history.revisions).toHaveLength(8);
    const head = history.revisions[7]!;
    expect(head.groups.map((g) => [g.id, g.name])).toEqual([[ids.revenue, "Revenue figures"], [ids.qualification, "Qualification"], [ids.topComment, "Top comment"]]);
    expect(head.groups[0]!.regions.map((r) => r.kind)).toEqual(["text", "box"]);
    const shape = applyPageEdit(history, pageHead(history), { kind: "set_region_shape", groupId: ids.revenue, regionId: ids.rRevenueText, shape: "box" }, T);
    if (!shape.ok) throw new Error(shape.reason);
    const textRegion = shape.revision.groups[0]!.regions[0]!;
    expect(activeRegionBoxes(textRegion)).toEqual([textRegion.box]);
    expect(textRegion.lineBoxes).toEqual(revenueLines);
    expect(textRegion.box).toEqual({ x: 90, y: 190, width: 620, height: 82 });
    const removed = applyPageEdit(shape.history, pageHead(shape.history), { kind: "remove_group", groupId: ids.topComment }, T);
    if (!removed.ok) throw new Error(removed.reason);
    expect(removed.revision.removals).toEqual([{ groupId: ids.topComment, reason: "author" }]);
    const reread = readPageHistory(json(removed.history));
    expect(reread).toEqual(removed.history);
    expect(reread.revisions.every((r) => r.sourceId === ids.source && r.pageId === ids.page)).toBe(true);
  });

  it("edits a region's geometry or moves it atomically, keeping its id", () => {
    const history = buildBaseHistory();
    const lines = [{ x: 100, y: 300, width: 500, height: 30 }];
    const geo = applyPageEdit(history, pageHead(history), { kind: "set_region_geometry", groupId: ids.revenue, regionId: ids.rRevenueText, lineBoxes: lines }, T);
    if (!geo.ok) throw new Error(geo.reason);
    const region = geo.revision.groups[0]!.regions[0]!;
    expect(region).toMatchObject({ id: ids.rRevenueText, lineBoxes: lines, box: oneBoxFromLines(lines, geo.revision.capture) });
    expect(region.wordRange).toBeUndefined();
    const drawn = applyPageEdit(geo.history, pageHead(geo.history), { kind: "set_region_geometry", groupId: ids.revenue, regionId: ids.rRevenueBox, box: { x: 1, y: 1, width: 5, height: 5 } }, T);
    expect(drawn.ok).toBe(true);
    expect(applyPageEdit(history, pageHead(history), { kind: "set_region_geometry", groupId: ids.revenue, regionId: ids.rRevenueBox, lineBoxes: lines }, T)).toMatchObject({ reason: "invalid_edit" });
    const moved = applyPageEdit(history, pageHead(history), { kind: "move_region", groupId: ids.revenue, regionId: ids.rRevenueBox, toGroupId: ids.qualification, index: 0 }, T);
    if (!moved.ok) throw new Error(moved.reason);
    expect(moved.revision.groups[1]!.regions.map((r) => r.id)).toEqual([ids.rRevenueBox, ids.rQual]);
    expect(moved.revision.removals).toEqual([]);
  });

  it("restores a stored revision in one Undo step, with no partial states", () => {
    const history = buildBaseHistory();
    const top = history.revisions[7]!;
    const removed = applyPageEdit(history, pageHead(history), { kind: "remove_group", groupId: ids.revenue }, T);
    if (!removed.ok) throw new Error(removed.reason);
    const undone = applyPageEdit(removed.history, pageHead(removed.history), { kind: "restore_revision", revision: 8, revisionHash: top.revisionHash }, T);
    if (!undone.ok) throw new Error(undone.reason);
    expect(undone.revision.revision).toBe(10);
    expect(undone.revision.groups).toEqual(top.groups);
    expect([...undone.revision.restores].sort()).toEqual([ids.revenue, ids.rRevenueText, ids.rRevenueBox].sort());
    expect(readPageHistory(json(undone.history))).toEqual(undone.history);
    expect(applyPageEdit(removed.history, pageHead(removed.history), { kind: "restore_revision", revision: 8, revisionHash: digest("1") }, T)).toMatchObject({ reason: "unknown_target" });
  });

  it("Undo never carries geometry across captures", () => {
    const { refreshed } = refreshedHistory();
    const result = applyPageEdit(refreshed, pageHead(refreshed), { kind: "restore_revision", revision: 8, revisionHash: refreshed.revisions[7]!.revisionHash }, T);
    expect(result).toMatchObject({ ok: false, reason: "invalid_edit" });
  });

  it("repairs a removed cued group under its original id on the current capture", () => {
    const { base, refreshed: kept } = refreshedHistory();
    const dropped = applyPageEdit(kept, pageHead(kept), { kind: "remove_group", groupId: ids.topComment }, T);
    if (!dropped.ok) throw new Error(dropped.reason);
    const refreshed = dropped.history;
    const pin = pinNewPlacement(base, { placementId: ids.placementA, cuedGroupIds: [ids.topComment] });
    const apply = (toRevision: number): ExplicitApply => ({ kind: "explicit_apply", placementId: ids.placementA, authorized: true,
      expectedPin: { revision: pin.revision, revisionHash: pin.revisionHash, placementVersion: pin.placementVersion, cuedGroupIds: [...pin.cuedGroupIds] }, toRevision,
      comparison: { fromCaptureId: ids.cap1, toCaptureId: ids.cap2 } });
    expect(applyRevisionToPlacement(refreshed, pin, apply(10))).toMatchObject({ reason: "cued_group_missing" });
    const group = { id: ids.topComment, name: "Top comment", regions: [{ id: ids.rTop, kind: "box" as const, shape: "box" as const, box: { x: 100, y: 800, width: 700, height: 120 } }] };
    const repaired = applyPageEdit(refreshed, pageHead(refreshed), { kind: "restore_group", group }, T);
    if (!repaired.ok) throw new Error(repaired.reason);
    expect([...repaired.revision.restores].sort()).toEqual([ids.topComment, ids.rTop].sort());
    const done = applyRevisionToPlacement(repaired.history, pin, apply(11));
    expect(done).toMatchObject({ ok: true, pin: { revision: 11, cuedGroupIds: [ids.topComment] } });
    // Only a removed group can be repaired, and only inside the current capture.
    expect(applyPageEdit(refreshed, pageHead(refreshed), { kind: "restore_group", group: { ...group, id: ids.cap3 } }, T)).toMatchObject({ reason: "invalid_edit" });
    expect(applyPageEdit(refreshed, pageHead(refreshed), { kind: "restore_group", group: { ...group, regions: [{ ...group.regions[0]!, box: { x: 1900, y: 0, width: 100, height: 10 } }] } }, T)).toMatchObject({ reason: "invalid_edit" });
    expect(applyPageEdit(base, pageHead(base), { kind: "restore_group", group: { ...group, id: ids.revenue } }, T)).toMatchObject({ reason: "invalid_edit" });
  });

  it("moves a region into a new group in one edit and one Undo step", () => {
    const history = buildBaseHistory();
    const newGroup = { groupId: ids.cap3, name: "Split out" };
    const moved = applyPageEdit(history, pageHead(history), { kind: "move_region", groupId: ids.revenue, regionId: ids.rRevenueBox, newGroup }, T);
    if (!moved.ok) throw new Error(moved.reason);
    expect(moved.revision.revision).toBe(9);
    expect(moved.revision.groups.map((g) => g.id)).toEqual([ids.revenue, ids.qualification, ids.topComment, ids.cap3]);
    expect(moved.revision.groups[3]!.regions.map((r) => r.id)).toEqual([ids.rRevenueBox]);
    expect(moved.revision.removals).toEqual([]);
    expect(applyPageEdit(history, pageHead(history), { kind: "move_region", groupId: ids.revenue, regionId: ids.rRevenueBox, newGroup, toGroupId: ids.qualification }, T)).toMatchObject({ reason: "invalid_edit" });
    const undo = applyPageEdit(moved.history, pageHead(moved.history), { kind: "restore_revision", revision: 8, revisionHash: history.revisions[7]!.revisionHash }, T);
    if (!undo.ok) throw new Error(undo.reason);
    expect(undo.revision.groups).toEqual(history.revisions[7]!.groups);
  });

  it("enforces the One box padding exactly and switches shape without changing geometry", () => {
    const history = buildBaseHistory();
    const head = pageHead(history);
    const toBox = applyPageEdit(history, head, { kind: "set_region_shape", groupId: ids.qualification, regionId: ids.rQual, shape: "box" }, T);
    if (!toBox.ok) throw new Error(toBox.reason);
    const q = toBox.revision.groups[1]!.regions[0]!;
    expect(q.box).toEqual({ x: 90, y: 500, width: 640, height: 73 });
    expect(activeRegionBoxes(q)).toEqual([q.box]);
    const lines = applyPageEdit(toBox.history, pageHead(toBox.history), { kind: "set_region_shape", groupId: ids.qualification, regionId: ids.rQual, shape: "lines" }, T);
    if (!lines.ok) throw new Error(lines.reason);
    expect(activeRegionBoxes(lines.revision.groups[1]!.regions[0]!)).toEqual(q.lineBoxes);
    expect(() => readPageHistory(tamper((r) => { r.groups[1]!.regions[0]!.box = { x: 90, y: 500, width: 640, height: 70 }; }))).toThrow(/padding/u);
    expect(() => readPageHistory(tamper((r) => { r.groups[1]!.regions[0]!.box = { x: 0, y: 0, width: 1920, height: 1200 }; }))).toThrow(/padding/u);
  });

  it("refuses a stale head field-by-field and leaves history unchanged", () => {
    const history = buildBaseHistory();
    const edit = { kind: "rename_group" as const, groupId: ids.revenue, name: "x" };
    const head = pageHead(history);
    for (const stale of [{ ...head, revision: 7 }, { ...head, revisionHash: history.revisions[6]!.revisionHash }]) {
      const result = applyPageEdit(history, stale, edit, T);
      expect(result).toMatchObject({ ok: false, reason: "stale_head" });
      expect(result.history).toBe(history);
    }
  });

  it("rejects bad reorders, unknown targets and id reuse", () => {
    const history = buildBaseHistory();
    const head = pageHead(history);
    expect(applyPageEdit(history, head, { kind: "reorder_groups", order: [ids.revenue] }, T)).toMatchObject({ reason: "invalid_edit" });
    expect(applyPageEdit(history, head, { kind: "remove_region", groupId: ids.revenue, regionId: ids.rTop }, T)).toMatchObject({ reason: "unknown_target" });
    const removed = applyPageEdit(history, head, { kind: "remove_group", groupId: ids.topComment }, T);
    if (!removed.ok) throw new Error(removed.reason);
    const reuse = applyPageEdit(removed.history, pageHead(removed.history), { kind: "add_group", groupId: ids.topComment, name: "Unrelated" }, T);
    expect(reuse).toMatchObject({ ok: false, reason: "invalid_edit" });
  });

  it("refuses malformed autosave envelopes and non-numeric restore identities", () => {
    const history = buildBaseHistory();
    const head = pageHead(history);
    const malformed = JSON.parse("null") as PageEdit;
    const restore = JSON.parse(JSON.stringify({ kind: "restore_revision", revision: String(head.revision),
      revisionHash: head.revisionHash })) as PageEdit;
    for (const [edit, reason] of [[malformed, "invalid_edit"], [restore, "unknown_target"]] as const) {
      const result = applyPageEdit(history, head, edit, T);
      expect(result).toMatchObject({ ok: false, reason });
      expect(result.history).toBe(history);
    }
  });

  it("allows an omitted add_group region but refuses other supplied non-record values", () => {
    const history = buildBaseHistory();
    const head = pageHead(history);
    const edit = { kind: "add_group" as const, groupId: ids.cap3, name: "Empty group" };
    const empty = applyPageEdit(history, head, edit, T);
    if (!empty.ok) throw new Error(empty.reason);
    expect(empty.revision.groups.at(-1)?.regions).toEqual([]);
    for (const region of [false, 0, "", []]) {
      const malformed = JSON.parse(JSON.stringify({ ...edit, region })) as PageEdit;
      const result = applyPageEdit(history, head, malformed, T);
      expect(result).toMatchObject({ ok: false, reason: "invalid_edit" });
      expect(result.history).toBe(history);
    }
  });

  it("keeps comments and quotes out of revisions", () => {
    const keys = new Set<string>();
    JSON.stringify(buildBaseHistory(), (key, value: unknown) => { keys.add(key); return value; });
    expect([...keys].filter((k) => /comment|quote|thread/iu.test(k))).toEqual([]);
    expect(oneBoxFromLines([{ x: 5, y: 5, width: 10, height: 10 }], { width: 100, height: 100 })).toEqual({ x: 0, y: 0, width: 25, height: 25 });
  });

  it("saved revisions are immutable at runtime", () => {
    const history = buildBaseHistory();
    const pin = pinNewPlacement(history, { placementId: ids.placementA });
    const rev = resolvePinnedRevision(history, pin)!;
    expect(() => { rev.groups[0]!.regions[0]!.box.x = 0; }).toThrow(TypeError);
    expect(() => { history.revisions.pop(); }).toThrow(TypeError);
    expect(Object.isFrozen(rev.capture)).toBe(true);
  });
});

describe("history validation guards (each rehashed so only the guard can fail it)", () => {
  const cases: [string, (r: PageRevision) => void, RegExp][] = [
    ["chain continuity", (r) => { r.parentHash = digest("9"); }, /parent hash/u],
    ["page identity", (r) => { r.pageId = ids.placementA; }, /identity never change/u],
    ["source identity", (r) => { r.sourceId = ids.placementA; }, /identity never change/u],
    ["raster identity per capture id", (r) => { r.capture.rasterDigest = digest("f"); }, /two different rasters/u],
    ["geometry bounds", (r) => { r.groups[0]!.regions[1]!.box = { x: 1900, y: 0, width: 100, height: 10 }; }, /inside the capture/u],
    ["one box encloses its lines", (r) => { r.groups[0]!.regions[0]!.box = { x: 100, y: 200, width: 10, height: 10 }; }, /padding/u],
    ["explicit group removal", (r) => { r.groups.pop(); }, /explicit removal/u],
    ["explicit region removal", (r) => { r.groups[0]!.regions.pop(); }, /explicit removal/u],
    ["removal names the exact parent group", (r) => { r.groups[0]!.regions.pop(); r.removals = [{ groupId: ids.qualification, regionId: ids.rRevenueBox, reason: "author" }]; }, /exact parent group/u],
    ["removal of something still present", (r) => { r.removals = [{ groupId: ids.revenue, reason: "author" }]; }, /still present/u],
    ["unrelated id reuse without restore", (r) => { r.groups[0]!.id = ids.cap3; }, /explicit removal|restore/u],
    ["restore of an id never removed", (r) => { r.restores = [ids.revenue]; }, /previously removed|removal/u],
    ["numbering gap", (r) => { r.revision = 12; r.parentRevision = 11; }, /parent|numbered/u],
  ];
  it.each(cases)("rejects %s", (_name, mutate, message) => {
    expect(() => readPageHistory(tamper(mutate))).toThrow(message);
  });

  it("rejects an id changing between group and region, and a restore of the wrong kind", () => {
    expect(() => readPageHistory(tamper((r) => { r.groups[0]!.regions[1]!.id = ids.qualification; r.groups[1]!.id = ids.cap3; }))).toThrow(/group and region/u);
    const history = buildBaseHistory();
    const removed = applyPageEdit(history, pageHead(history), { kind: "remove_group", groupId: ids.topComment }, T);
    if (!removed.ok) throw new Error(removed.reason);
    const h = json(removed.history);
    const next = json(h.revisions[8]!);
    next.revision = 10; next.parentRevision = 9; next.parentHash = h.revisions[8]!.revisionHash; next.removals = [];
    next.groups[0]!.regions.push({ id: ids.topComment, kind: "box", shape: "box", box: { x: 1, y: 1, width: 5, height: 5 } });
    next.restores = [ids.topComment];
    next.revisionHash = pageRevisionHash(next);
    h.revisions.push(next);
    expect(() => readPageHistory(h)).toThrow(/same kind/u);
  });

  it("a capture id must keep its full reference, including dimensions", () => {
    const { refreshed } = refreshedHistory();
    const h = json(refreshed);
    const back = json(h.revisions[8]!);
    back.revision = 10; back.parentRevision = 9; back.parentHash = h.revisions[8]!.revisionHash; back.removals = []; back.groups = json(back.groups);
    back.capture = { ...capture(ids.cap1, "a"), width: 3000 };
    back.revisionHash = pageRevisionHash(back);
    h.revisions.push(back);
    expect(() => readPageHistory(h)).toThrow(/two different rasters/u);
    const review = { ...reviewFor(refreshed), capture: { ...capture(ids.cap1, "a"), width: 3000 } };
    expect(commitRefresh(refreshed, review, commitFor(review), T)).toMatchObject({ ok: false, reason: "capture_conflict" });
  });

  it("rejects a tombstoned id reused by a later revision without restore", () => {
    const history = buildBaseHistory();
    const removed = applyPageEdit(history, pageHead(history), { kind: "remove_group", groupId: ids.topComment }, T);
    if (!removed.ok) throw new Error(removed.reason);
    const h = json(removed.history);
    const next = json(h.revisions[8]!);
    next.revision = 10; next.parentRevision = 9; next.parentHash = h.revisions[8]!.revisionHash; next.removals = [];
    next.groups.push({ id: ids.topComment, name: "Unrelated", regions: [] });
    next.revisionHash = pageRevisionHash(next);
    h.revisions.push(next);
    expect(() => readPageHistory(h)).toThrow(/explicit restore/u);
    next.restores = [ids.topComment];
    next.revisionHash = pageRevisionHash(next);
    expect(readPageHistory(h).revisions).toHaveLength(10);
  });

  it("rejects hash, schema and field tampering", () => {
    const rev = json(buildBaseHistory().revisions[0]!);
    expect(() => readPageRevision({ ...rev, schema: "vera.page-revision.v2" })).toThrow(/Unsupported/u);
    expect(() => readPageRevision({ ...rev, groups: [{ id: ids.revenue, name: "x", regions: [] }] })).toThrow(/hash/u);
    expect(() => readPageRevision({ ...rev, savedAt: "nope" })).toThrow(PageRevisionError);
    expect(rev.schema).toBe(PAGE_REVISION_SCHEMA);
  });

  it("refuses unknown stored fields even when rehashed, but accepts reordered JSON keys", () => {
    const rev = json(buildBaseHistory().revisions[7]!);
    const reordered = { ...rev, capture: { height: rev.capture.height, width: rev.capture.width,
      rasterDigest: rev.capture.rasterDigest, captureId: rev.capture.captureId } };
    expect(readPageRevision(reordered)).toEqual(rev);
    for (const changed of [
      { ...rev, unexpected: true },
      { ...rev, capture: { ...rev.capture, unexpected: true } },
      { ...rev, groups: rev.groups.map((g) => ({ ...g, unexpected: true })) },
    ]) {
      expect(() => readPageRevision(changed)).toThrow(PageRevisionError);
      expect(() => readPageRevision({ ...changed, revisionHash: pageRevisionHash(changed) })).toThrow(PageRevisionError);
    }
  });
});

describe("reviewed refresh failure modes", () => {
  const history = buildBaseHistory();
  const review = reviewFor(history);
  const ok = commitFor(review);

  it("cancel leaves the previous revision", () => {
    const result = commitRefresh(history, review, { ...ok, action: "cancel" }, T);
    expect(result).toMatchObject({ ok: false, reason: "cancelled" });
    expect(result.history).toBe(history);
  });
  it("stale confirmation (either field, on the commit or the review) leaves the previous revision", () => {
    const head = pageHead(history);
    for (const expected of [{ ...head, revision: 7 }, { ...head, revisionHash: digest("1") }]) {
      expect(commitRefresh(history, review, { ...ok, expected }, T)).toMatchObject({ reason: "stale_head" });
    }
    const moved = applyPageEdit(history, head, { kind: "rename_group", groupId: ids.revenue, name: "Renamed" }, T);
    if (!moved.ok) throw new Error(moved.reason);
    const result = commitRefresh(moved.history, review, ok, T);
    expect(result).toMatchObject({ ok: false, reason: "stale_head" });
    expect(result.history).toBe(moved.history);
    expect(commitRefresh(history, { ...review, baseHead: { ...head, revision: 7 } }, ok, T)).toMatchObject({ reason: "stale_head" });
  });
  it("a second review on the same raster cannot reuse the first confirmation", () => {
    const other = { ...review, regions: review.regions.map((o) => o.regionId === ids.rQual ? { ...o, confirmation: conf41.revenue } as typeof o : o) };
    expect(commitRefresh(history, other, ok, T)).toMatchObject({ ok: false, reason: "review_changed" });
    const newCaptureId = { ...review, capture: { ...review.capture, captureId: ids.cap3 } };
    expect(commitRefresh(history, newCaptureId, ok, T)).toMatchObject({ ok: false, reason: "capture_conflict" });
    // Decision order is not significant: the digest sorts by region.
    expect(commitRefresh(history, review, commitFor(review, [...goodDecisions].reverse()), T).ok).toBe(true);
    expect(commitRefresh(history, review, { ...ok, decisions: goodDecisions.slice(1) }, T)).toMatchObject({ reason: "review_changed" });
  });
  it("capture conflicts: differing exact capture, reused id with another raster, unchanged capture", () => {
    expect(commitRefresh(history, review, { ...ok, capture: capture(ids.cap2, "c") }, T)).toMatchObject({ reason: "capture_conflict" });
    const sameIdOtherRaster = { ...review, capture: capture(ids.cap1, "z") };
    expect(commitRefresh(history, sameIdOtherRaster, commitFor(sameIdOtherRaster), T)).toMatchObject({ reason: "capture_conflict" });
    const same = { ...review, capture: capture(ids.cap1, "a") };
    expect(commitRefresh(history, same, commitFor(same), T)).toMatchObject({ reason: "capture_unchanged" });
  });
  it("every region needs an explicit decision, including found text", () => {
    const none = goodDecisions.filter((d) => d.regionId !== ids.rQual);
    expect(commitRefresh(history, review, commitFor(review, none), T)).toMatchObject({ reason: "unresolved_regions", unresolvedRegionIds: [ids.rQual] });
    const none2 = goodDecisions.filter((d) => d.regionId !== ids.rTop);
    expect(commitRefresh(history, review, commitFor(review, none2), T)).toMatchObject({ reason: "unresolved_regions", unresolvedRegionIds: [ids.rTop] });
  });
  it("a found text region can be explicitly removed or redrawn", () => {
    const decisions = goodDecisions.map((d): RefreshDecision => d.regionId === ids.rQual ? { regionId: ids.rQual, decision: "remove" } : d);
    const removed = commitRefresh(history, review, commitFor(review, decisions), T);
    if (!removed.ok) throw new Error(removed.reason);
    expect(removed.revision.groups.map((g) => g.id)).toEqual([ids.revenue, ids.qualification, ids.topComment]);
    expect(removed.revision.groups[1]!.regions).toEqual([]);
    expect(removed.revision.removals).toContainEqual({ groupId: ids.qualification, regionId: ids.rQual, reason: "author" });
    const redrawn = goodDecisions.map((d): RefreshDecision => d.regionId === ids.rQual ? { regionId: ids.rQual, decision: "redraw", box: redrawBox } : d);
    const result = commitRefresh(history, review, commitFor(review, redrawn), T);
    if (!result.ok) throw new Error(result.reason);
    expect(result.revision.groups[1]!.regions[0]).toEqual({ id: ids.rQual, kind: "box", shape: "box", box: redrawBox });
  });
  it("decision integrity: accept on missing, unknown region, duplicates, off-capture redraw", () => {
    const bad = (decisions: RefreshDecision[]) => commitRefresh(history, review, commitFor(review, decisions), T);
    expect(bad(goodDecisions.map((d) => d.regionId === ids.rTop ? { regionId: ids.rTop, decision: "accept" } : d))).toMatchObject({ reason: "invalid_decision" });
    expect(bad([...goodDecisions, { regionId: ids.cap3, decision: "remove" }])).toMatchObject({ reason: "invalid_decision" });
    expect(bad([...goodDecisions, { regionId: ids.rTop, decision: "remove" }])).toMatchObject({ reason: "invalid_decision" });
    expect(bad(goodDecisions.map((d) => d.regionId === ids.rTop ? { regionId: ids.rTop, decision: "redraw", box: { x: 1900, y: 0, width: 100, height: 10 } } : d))).toMatchObject({ reason: "invalid_review" });
  });
  it("an unknown decision value never deletes a region", () => {
    const keepOld = goodDecisions.map((d) => d.regionId === ids.rQual ? { regionId: ids.rQual, decision: "keep_old" } : d) as unknown as RefreshDecision[];
    expect(commitRefresh(history, review, commitFor(review, keepOld), T)).toMatchObject({ ok: false, reason: "invalid_decision" });
  });
  it("capture dimensions in the confirmation are part of the exact reference", () => {
    expect(commitRefresh(history, review, { ...ok, capture: { ...review.capture, width: 3000 } }, T)).toMatchObject({ reason: "capture_conflict" });
    expect(commitRefresh(history, review, { ...ok, capture: { ...review.capture, height: 1000 } }, T)).toMatchObject({ reason: "capture_conflict" });
  });
  it("review integrity: incomplete, duplicate, auto-remapped drawn box, line geometry off the new capture", () => {
    const run = (r: RefreshReview) => commitRefresh(history, r, commitFor(r), T);
    expect(run({ ...review, regions: review.regions.slice(1) })).toMatchObject({ reason: "invalid_review" });
    expect(run({ ...review, regions: [...review.regions.slice(1), review.regions[1]!] })).toMatchObject({ reason: "invalid_review" });
    const autoBox = { ...review, regions: review.regions.map((o) => o.regionId === ids.rRevenueBox ? { regionId: ids.rRevenueBox, outcome: "remapped" as const, confirmation: conf41.revenue } : o) };
    expect(run(autoBox)).toMatchObject({ reason: "invalid_review" });
    const off = { ...review, regions: review.regions.map((o) => o.regionId === ids.rQual ? { regionId: ids.rQual, outcome: "carried_over" as const, confirmation: withGeometry(conf41.qualification, [{ x: 1900, y: 0, width: 100, height: 10 }]) } : o) };
    expect(run(off)).toMatchObject({ reason: "invalid_review" });
  });
  it("ambiguous remaps never auto-resolve", () => {
    const ambiguous = { ...review, regions: review.regions.map((o) => o.regionId === ids.rQual ? { regionId: ids.rQual, outcome: "ambiguous" as const } : o) };
    expect(commitRefresh(history, ambiguous, commitFor(ambiguous), T)).toMatchObject({ reason: "invalid_decision" });
    const decided = goodDecisions.map((d): RefreshDecision => d.regionId === ids.rQual ? { regionId: ids.rQual, decision: "remove" } : d);
    expect(commitRefresh(history, ambiguous, commitFor(ambiguous, decided), T).ok).toBe(true);
  });
});

describe("placement pins", () => {
  const base = buildBaseHistory();
  const refreshed = (() => {
    const review = reviewFor(base);
    const r = commitRefresh(base, review, commitFor(review), T);
    if (!r.ok) throw new Error(r.reason);
    return r.history;
  })();
  const pinA = (cued: string[] = []) => pinNewPlacement(base, { placementId: ids.placementA, cuedGroupIds: cued });
  const apply = (pin: PagePlacementPin, over: Partial<ExplicitApply> = {}): ExplicitApply => ({
    kind: "explicit_apply", placementId: pin.placementId, expectedPin: { revision: pin.revision, revisionHash: pin.revisionHash, placementVersion: pin.placementVersion, cuedGroupIds: [...pin.cuedGroupIds] },
    toRevision: 9, authorized: true, comparison: { fromCaptureId: ids.cap1, toCaptureId: ids.cap2 }, ...over });

  it("new placements pin the latest revision; existing pins and old Builds are untouched by a refresh", () => {
    const oldPin = pinA([ids.topComment]);
    const frozen = JSON.stringify(oldPin);
    const newPin = pinNewPlacement(refreshed, { placementId: ids.placementB, cuedGroupIds: [ids.revenue] });
    expect(newPin).toMatchObject({ revision: 9, captureId: ids.cap2 });
    expect(JSON.stringify(oldPin)).toBe(frozen);
    expect(resolvePinnedRevision(refreshed, oldPin)?.capture.captureId).toBe(ids.cap1);
    expect(() => pinNewPlacement(refreshed, { placementId: ids.placementC, cuedGroupIds: [ids.cap3] })).toThrow(PageRevisionError);
    expect(() => pinNewPlacement(base, { placementId: ids.placementC, cuedGroupIds: [ids.revenue, ids.revenue] })).toThrow(PageRevisionError);
  });

  it("refuses malformed new placement cue lists rather than defaulting or coercing them", () => {
    for (const cuedGroupIds of [null, ids.revenue, {}, 0, false, [null], [ids.revenue, null]]) {
      const malformed = JSON.parse(JSON.stringify({ placementId: ids.placementA, cuedGroupIds })) as Parameters<typeof pinNewPlacement>[1];
      expect(() => pinNewPlacement(base, malformed)).toThrow(PageRevisionError);
    }
    expect(pinNewPlacement(base, { placementId: ids.placementA }).cuedGroupIds).toEqual([]);
    expect(pinNewPlacement(base, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] }).cuedGroupIds).toEqual([ids.revenue]);
  });

  it("an existing placement changes only through an authorized explicit apply", () => {
    const pin = pinA([ids.revenue]);
    expect(applyRevisionToPlacement(refreshed, pin, apply(pin, { authorized: false }))).toEqual({ ok: false, reason: "not_authorized" });
    expect(applyRevisionToPlacement(refreshed, pin, { ...apply(pin), kind: "other" } as unknown as ExplicitApply)).toEqual({ ok: false, reason: "not_authorized" });
    expect(applyRevisionToPlacement(refreshed, pin, apply(pin, { placementId: ids.placementB }))).toEqual({ ok: false, reason: "placement_mismatch" });
    expect(applyRevisionToPlacement(refreshed, pin, apply(pin, { toRevision: 8 }))).toEqual({ ok: false, reason: "already_pinned" });
    expect(applyRevisionToPlacement(refreshed, pin, apply(pin, { toRevision: 99 }))).toEqual({ ok: false, reason: "unknown_revision" });
    const done = applyRevisionToPlacement(refreshed, pin, apply(pin));
    if (!done.ok) throw new Error(done.reason);
    expect(done.pin).toMatchObject({ revision: 9, captureId: ids.cap2, cuedGroupIds: [ids.revenue] });
    expect(pin.revision).toBe(8);
  });

  it("a different capture needs the exact reviewed pair, bound to the current pin", () => {
    const pin = pinA([ids.revenue]);
    expect(applyRevisionToPlacement(refreshed, pin, apply(pin, { comparison: undefined }))).toEqual({ ok: false, reason: "comparison_required" });
    for (const comparison of [{ fromCaptureId: ids.cap3, toCaptureId: ids.cap2 }, { fromCaptureId: ids.cap1, toCaptureId: ids.cap3 }]) {
      expect(applyRevisionToPlacement(refreshed, pin, apply(pin, { comparison }))).toEqual({ ok: false, reason: "comparison_required" });
    }
    // Each field of the expected pin is independent.
    expect(applyRevisionToPlacement(refreshed, pin, apply(pin, { expectedPin: { revision: 7, revisionHash: pin.revisionHash, placementVersion: 1, cuedGroupIds: [...pin.cuedGroupIds] } }))).toEqual({ ok: false, reason: "stale_pin" });
    expect(applyRevisionToPlacement(refreshed, pin, apply(pin, { expectedPin: { revision: 8, revisionHash: digest("1"), placementVersion: 1, cuedGroupIds: [...pin.cuedGroupIds] } }))).toEqual({ ok: false, reason: "stale_pin" });
    const moved = applyRevisionToPlacement(refreshed, pin, apply(pin));
    if (!moved.ok) throw new Error(moved.reason);
    // An outstanding approval for the old pin cannot apply to the placement after it moved on.
    expect(applyRevisionToPlacement(refreshed, moved.pin, apply(pin, { toRevision: 8 }))).toEqual({ ok: false, reason: "stale_pin" });
    expect(applyRevisionToPlacement(refreshed, pin, apply(pin, { expectedPin: { revision: 8, revisionHash: digest("1"), placementVersion: 1, cuedGroupIds: [...pin.cuedGroupIds] } }))).toEqual({ ok: false, reason: "stale_pin" });
  });

  it("a same-capture apply needs no comparison", () => {
    const edited = applyPageEdit(base, pageHead(base), { kind: "rename_group", groupId: ids.revenue, name: "Renamed" }, T);
    if (!edited.ok) throw new Error(edited.reason);
    const pin = pinA([ids.revenue]);
    const done = applyRevisionToPlacement(edited.history, pin, apply(pin, { comparison: undefined }));
    expect(done).toMatchObject({ ok: true, pin: { revision: 9, captureId: ids.cap1 } });
  });

  it("a pin whose capture id disagrees with its revision does not resolve", () => {
    const pin = pinA();
    expect(resolvePinnedRevision(base, { ...pin, captureId: ids.cap2 })).toBeUndefined();
    expect(resolvePinnedRevision(base, pin)?.capture.captureId).toBe(ids.cap1);
  });

  it("a missing cued group blocks the apply until the cue is removed", () => {
    const dropped = applyPageEdit(refreshed, pageHead(refreshed), { kind: "remove_group", groupId: ids.topComment }, T);
    if (!dropped.ok) throw new Error(dropped.reason);
    const pin = pinA([ids.topComment]);
    const approval = apply(pin, { toRevision: 10 });
    expect(applyRevisionToPlacement(dropped.history, pin, approval)).toEqual({ ok: false, reason: "cued_group_missing", missingGroupIds: [ids.topComment] });
    const uncued = { ...pin, cuedGroupIds: [] };
    expect(applyRevisionToPlacement(dropped.history, uncued, approval)).toEqual({ ok: false, reason: "stale_pin" });
    expect(applyRevisionToPlacement(dropped.history, uncued, apply(uncued, { toRevision: 10 })).ok).toBe(true);
  });

  it("a tampered, foreign-page or unknown pinned revision is not silently resolved", () => {
    const pin = pinA();
    expect(resolvePinnedRevision(base, { ...pin, revisionHash: digest("e") })).toBeUndefined();
    expect(resolvePinnedRevision(base, { ...pin, pageId: ids.placementC })).toBeUndefined();
    expect(applyRevisionToPlacement(base, { ...pin, revisionHash: digest("e") }, apply(pin, { toRevision: 7 }))).toEqual({ ok: false, reason: "pinned_revision_missing" });
  });
});

describe("old records and versioning", () => {
  it("placements without a pin load unchanged as legacy (same object)", () => {
    const legacy = JSON.parse(readFileSync(join(dir, "legacy-placement.json"), "utf8")) as { placementId: string };
    const before = JSON.stringify(legacy);
    const result = classifyStoredPlacement(legacy, legacy.placementId);
    expect(result).toEqual({ kind: "legacy", placement: legacy });
    expect(result.kind === "legacy" && result.placement === legacy).toBe(true);
    expect(JSON.stringify(legacy)).toBe(before);
  });
  it("reads a stored pin and refuses unknown or malformed pins instead of guessing", () => {
    const pin = pinNewPlacement(buildBaseHistory(), { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
    expect(classifyStoredPlacement({ placementId: ids.placementA, pagePin: pin }, ids.placementA)).toEqual({ kind: "pinned", pin });
    expect(() => readPagePlacementPin({ ...pin, schema: "vera.page-placement-pin.v2" })).toThrow(/Unsupported/u);
    expect(() => readPagePlacementPin({ ...pin, cuedGroupIds: [ids.revenue, ids.revenue] })).toThrow(PageRevisionError);
    expect(() => readPagePlacementPin({ ...pin, pageId: "nope" })).toThrow(PageRevisionError);
  });
});

describe("guards proven by mutation (round 4)", () => {
  const history = buildBaseHistory();
  const head = pageHead(history);
  const edit = (e: Parameters<typeof applyPageEdit>[2], h: PageHistory = history) => applyPageEdit(h, pageHead(h), e, T);
  const rehash = (rev: PageRevision): PageRevision => ({ ...rev, revisionHash: pageRevisionHash(rev) });

  it("the review's own base hash is checked independently of the commit's", () => {
    const review = { ...reviewFor(history), baseHead: { ...head, revisionHash: digest("1") } };
    expect(commitRefresh(history, review, commitFor(review, goodDecisions, { expected: head }), T)).toMatchObject({ reason: "stale_head" });
  });

  it("a review with an extra or duplicated outcome is refused", () => {
    const review = reviewFor(history);
    const extra = { ...review, regions: [...review.regions, { regionId: ids.cap3, outcome: "missing" as const }] };
    expect(commitRefresh(history, extra, commitFor(extra), T)).toMatchObject({ ok: false, reason: "invalid_review" });
    const dup = { ...review, regions: [...review.regions, review.regions[3]!] };
    expect(commitRefresh(history, dup, commitFor(dup), T)).toMatchObject({ ok: false, reason: "invalid_review" });
  });

  it("region edits refuse geometry that does not fit the region's kind", () => {
    expect(edit({ kind: "set_region_shape", groupId: ids.revenue, regionId: ids.rRevenueBox, shape: "lines" })).toMatchObject({ reason: "invalid_edit" });
    const box = { x: 1, y: 1, width: 5, height: 5 };
    const lines = [{ x: 100, y: 300, width: 500, height: 30 }];
    expect(edit({ kind: "set_region_geometry", groupId: ids.revenue, regionId: ids.rRevenueBox, box, lineBoxes: lines })).toMatchObject({ reason: "invalid_edit" });
    expect(edit({ kind: "set_region_geometry", groupId: ids.revenue, regionId: ids.rRevenueBox, box, wordRange: { start: 0, end: 1 } })).toMatchObject({ reason: "invalid_edit" });
    expect(edit({ kind: "set_region_geometry", groupId: ids.revenue, regionId: ids.rRevenueText, box, lineBoxes: lines })).toMatchObject({ reason: "invalid_edit" });
  });

  it("a geometry edit drops the carried-over marker (the geometry is no longer the remap's)", () => {
    const { refreshed } = refreshedHistory();
    expect(refreshed.revisions[8]!.groups[1]!.regions[0]!.remap).toBeDefined();
    const result = edit({ kind: "set_region_geometry", groupId: ids.qualification, regionId: ids.rQual, lineBoxes: qualLines.map((r) => ({ ...r, y: r.y + 1 })) }, refreshed);
    if (!result.ok) throw new Error(result.reason);
    expect(result.revision.groups[1]!.regions[0]!.remap).toBeUndefined();
  });

  it("move_region refuses an index outside the target group", () => {
    for (const index of [99, -1, 0.5]) {
      expect(edit({ kind: "move_region", groupId: ids.revenue, regionId: ids.rRevenueBox, toGroupId: ids.qualification, index })).toMatchObject({ ok: false, reason: "invalid_edit" });
    }
  });

  it("distinguishes omitted optional edit fields from supplied invalid values", () => {
    const textEdit = { kind: "set_region_geometry" as const, groupId: ids.revenue,
      regionId: ids.rRevenueText, lineBoxes: revenueLines };
    const boxEdit = { kind: "set_region_geometry" as const, groupId: ids.revenue,
      regionId: ids.rRevenueBox, box: { x: 1, y: 1, width: 5, height: 5 } };
    const move = { kind: "move_region" as const, groupId: ids.revenue,
      regionId: ids.rRevenueBox, toGroupId: ids.qualification };
    for (const malformed of [{ ...textEdit, box: null }, { ...textEdit, wordRange: false },
      { ...boxEdit, lineBoxes: null }, { ...boxEdit, wordRange: null }, { ...move, index: false }]) {
      const result = edit(JSON.parse(JSON.stringify(malformed)) as PageEdit);
      expect(result).toMatchObject({ ok: false, reason: "invalid_edit" });
      expect(result.history).toBe(history);
    }
    const updated = edit(textEdit);
    if (!updated.ok) throw new Error(updated.reason);
    expect(updated.revision.groups[0]!.regions[0]!.wordRange).toBeUndefined();
    const moved = edit(move);
    if (!moved.ok) throw new Error(moved.reason);
    expect(moved.revision.groups[1]!.regions.at(-1)!.id).toBe(ids.rRevenueBox);
  });

  it("reorder refuses duplicates and unknown ids even at the right length", () => {
    expect(edit({ kind: "reorder_groups", order: [ids.revenue, ids.revenue, ids.qualification] })).toMatchObject({ reason: "invalid_edit" });
    expect(edit({ kind: "reorder_groups", order: [ids.revenue, ids.qualification, ids.cap3] })).toMatchObject({ reason: "invalid_edit" });
  });

  it("history refuses a restore of a brand-new id and a removal of an id the parent never held", () => {
    expect(() => readPageHistory(tamper((r) => { r.restores = [ids.qualification]; }, 3))).toThrow(/previously removed/u);
    expect(() => readPageHistory(tamper((r) => { r.removals = [{ groupId: ids.cap3, reason: "author" }]; }))).toThrow(/exact parent group/u);
  });

  it("a single revision refuses absent restores, a wrong parent, duplicate ids and a drawn box with lines", () => {
    const rev = json(history.revisions[7]!);
    expect(() => readPageRevision(rehash({ ...rev, restores: [ids.cap3] }))).toThrow(/restored id must be present/u);
    expect(() => readPageRevision(rehash({ ...rev, parentRevision: 5 }))).toThrow(/parent must be the previous/u);
    const first = json(history.revisions[0]!);
    expect(() => readPageRevision(rehash({ ...first, parentRevision: 0 }))).toThrow(/parent must be the previous/u);
    const dupId = json(rev);
    dupId.groups[1]!.regions[0]!.id = ids.rRevenueText;
    expect(() => readPageRevision(rehash(dupId))).toThrow(/unique/u);
    const boxLines = json(rev);
    boxLines.groups[0]!.regions[1]!.lineBoxes = [{ x: 800, y: 200, width: 10, height: 10 }];
    expect(() => readPageRevision(rehash(boxLines))).toThrow(/drawn box/u);
  });
});

describe("own adversarial pass (round 4): unvalidated enums and caller-trusted provenance", () => {
  const history = buildBaseHistory();
  const review = reviewFor(history);

  it("a refresh commit saves only on action 'save'; any other action writes nothing", () => {
    const result = commitRefresh(history, review, { ...commitFor(review), action: "discard" as "save" }, T);
    expect(result).toMatchObject({ ok: false, reason: "invalid_decision" });
    expect(result.history).toBe(history);
  });

  it("an unknown or malformed review outcome is refused, never read as a removal or a crash", () => {
    const run = (o: unknown) => {
      const r = { ...review, regions: review.regions.map((x) => x.regionId === ids.rQual ? o : x) } as RefreshReview;
      const decisions = goodDecisions.map((d): RefreshDecision => d.regionId === ids.rQual ? { regionId: ids.rQual, decision: "remove" } : d);
      return commitRefresh(history, r, commitFor(r, decisions), T);
    };
    expect(run({ regionId: ids.rQual, outcome: "deleted" })).toMatchObject({ ok: false, reason: "invalid_review" });
    expect(run({ regionId: ids.rQual, outcome: "remapped" })).toMatchObject({ ok: false, reason: "invalid_review" });
    expect(run({ regionId: ids.rQual, outcome: "remapped", lineBoxes: [] })).toMatchObject({ ok: false, reason: "invalid_review" });
    expect(run({ regionId: ids.rQual, outcome: "missing", lineBoxes: qualLines })).toMatchObject({ ok: false, reason: "invalid_review" });
    expect(run({ regionId: ids.rQual, outcome: "missing", confirmation: conf41.qualification })).toMatchObject({ ok: false, reason: "invalid_review" });
  });

  it("a redraw decision without a box is an invalid decision", () => {
    const decisions = goodDecisions.map((d) => d.regionId === ids.rRevenueBox ? { regionId: ids.rRevenueBox, decision: "redraw" } : d) as RefreshDecision[];
    expect(commitRefresh(history, review, commitFor(review, decisions), T)).toMatchObject({ ok: false, reason: "invalid_decision" });
  });

  it("an unknown edit kind writes nothing", () => {
    const result = applyPageEdit(history, pageHead(history), { kind: "remove_groups", groupId: ids.revenue } as unknown as PageEdit, T);
    expect(result).toMatchObject({ ok: false, reason: "invalid_edit" });
    expect(result.history).toBe(history);
  });

  it("a carried-over marker cannot be supplied by the caller", () => {
    const forged: PageRegion = { id: ids.cap3, kind: "text", shape: "lines", lineBoxes: qualLines, box: oneBoxFromLines(qualLines, capture(ids.cap1, "a")),
      remap: { fromRevision: 3, fromRegionId: ids.rQual, outcome: "carried_over", evidenceId: ids.evidence } };
    expect(applyPageEdit(history, pageHead(history), { kind: "add_region", groupId: ids.revenue, region: forged }, T)).toMatchObject({ ok: false, reason: "invalid_edit" });
    const { refreshed } = refreshedHistory();
    const group = { id: ids.topComment, name: "Top comment", regions: [{ ...forged, id: ids.rTop, remap: { fromRevision: 8, fromRegionId: ids.rTop, outcome: "remapped" as const, evidenceId: ids.evidence } }] };
    expect(applyPageEdit(refreshed, pageHead(refreshed), { kind: "restore_group", group: { ...group, regions: group.regions.map((r) => ({ ...r, box: oneBoxFromLines(qualLines, capture(ids.cap2, "b")) })) } }, T))
      .toMatchObject({ ok: false, reason: "invalid_edit" });
  });

  it("a marker survives ordinary edits and comes back with a same-capture Undo", () => {
    const { refreshed } = refreshedHistory();
    const renamed = applyPageEdit(refreshed, pageHead(refreshed), { kind: "rename_group", groupId: ids.qualification, name: "Q" }, T);
    if (!renamed.ok) throw new Error(renamed.reason);
    const marker = refreshed.revisions[8]!.groups[1]!.regions[0]!.remap;
    expect(renamed.revision.groups[1]!.regions[0]!.remap).toEqual(marker);
    const geo = applyPageEdit(renamed.history, pageHead(renamed.history), { kind: "set_region_geometry", groupId: ids.qualification, regionId: ids.rQual, lineBoxes: qualLines.map((r) => ({ ...r, y: r.y + 1 })) }, T);
    if (!geo.ok) throw new Error(geo.reason);
    expect(geo.revision.groups[1]!.regions[0]!.remap).toBeUndefined();
    const undo = applyPageEdit(geo.history, pageHead(geo.history), { kind: "restore_revision", revision: 9, revisionHash: refreshed.revisions[8]!.revisionHash }, T);
    if (!undo.ok) throw new Error(undo.reason);
    expect(undo.revision.groups[1]!.regions[0]!.remap).toEqual(marker);
  });

  it("a stored capture change must be a reviewed refresh: no old-capture text geometry, no new ids, fresh markers", () => {
    const { refreshed } = refreshedHistory();
    const forge = (mutate: (r: PageRevision) => void) => {
      const h = json(refreshed);
      const rev = h.revisions[8]!;
      mutate(rev);
      rev.revisionHash = pageRevisionHash(rev);
      return h;
    };
    expect(readPageHistory(forge(() => undefined)).revisions).toHaveLength(9);
    // Text geometry carried onto capture B without a reviewed remap (A's coordinates on B).
    expect(() => readPageHistory(forge((r) => { delete r.groups[1]!.regions[0]!.remap; }))).toThrow(/reviewed remap/u);
    expect(() => readPageHistory(forge((r) => { r.groups[1]!.regions[0]!.remap!.fromRevision = 3; }))).toThrow(/reviewed remap/u);
    expect(() => readPageHistory(forge((r) => { r.groups[1]!.regions[0]!.remap!.fromRegionId = ids.rRevenueText; }))).toThrow(/reviewed remap/u);
    // A drawn box has no text on a new capture, and a box never carries a marker.
    const asText = (r: PageRevision) => {
      const lines = [{ x: 820, y: 220, width: 200, height: 30 }];
      r.groups[0]!.regions[1] = { id: ids.rRevenueBox, kind: "text", shape: "lines", lineBoxes: lines, box: oneBoxFromLines(lines, r.capture),
        remap: { fromRevision: 8, fromRegionId: ids.rRevenueBox, outcome: "remapped", evidenceId: ids.evidence } };
    };
    expect(() => readPageHistory(forge(asText))).toThrow(/reviewed remap/u);
    expect(() => readPageHistory(forge((r) => { r.groups[0]!.regions[1]!.remap = { fromRevision: 8, fromRegionId: ids.rRevenueBox, outcome: "remapped", evidenceId: ids.evidence }; }))).toThrow(/reviewed remap/u);
    // A refresh revision cannot add or restore ids.
    expect(() => readPageHistory(forge((r) => { r.groups.push({ id: ids.cap3, name: "New", regions: [] }); }))).toThrow(/refresh/u);
    // On the same capture a marker can only be one this region already carried.
    const base = json(buildBaseHistory());
    const last = base.revisions[7]!;
    last.groups[1]!.regions[0]!.remap = { fromRevision: 7, fromRegionId: ids.rQual, outcome: "carried_over", evidenceId: ids.evidence };
    last.revisionHash = pageRevisionHash(last);
    expect(() => readPageHistory(base)).toThrow(/reviewed remap/u);
  });

  it("refresh preserves the last authored region order, including after removals", () => {
    const base = buildBaseHistory();
    const moved = applyPageEdit(base, pageHead(base), { kind: "move_region", groupId: ids.revenue,
      regionId: ids.rRevenueBox, toGroupId: ids.revenue, index: 0 }, T);
    if (!moved.ok) throw new Error(moved.reason);
    const review = reviewFor(moved.history);
    const refreshed = commitRefresh(moved.history, review, commitFor(review), T);
    if (!refreshed.ok) throw new Error(refreshed.reason);
    expect(readPageHistory(refreshed.history).revisions.at(-1)!.groups[0]!.regions.map((r) => r.id))
      .toEqual([ids.rRevenueBox, ids.rRevenueText]);
    const decisions: RefreshDecision[] = goodDecisions.map((d) => d.regionId === ids.rRevenueBox
      ? { regionId: d.regionId, decision: "remove" } : d);
    const removed = commitRefresh(moved.history, review, commitFor(review, decisions), T);
    if (!removed.ok) throw new Error(removed.reason);
    expect(readPageHistory(removed.history).revisions.at(-1)!.groups[0]!.regions.map((r) => r.id))
      .toEqual([ids.rRevenueText]);
    const reordered = applyPageEdit(refreshed.history, pageHead(refreshed.history), { kind: "move_region", groupId: ids.revenue,
      regionId: ids.rRevenueText, toGroupId: ids.revenue, index: 0 }, T);
    if (!reordered.ok) throw new Error(reordered.reason);
    expect(readPageHistory(reordered.history).revisions.at(-1)!.groups[0]!.regions.map((r) => r.id))
      .toEqual([ids.rRevenueText, ids.rRevenueBox]);
  });

  it("keeps accepted text shape through refresh and allows a subsequent explicit shape edit", () => {
    const base = buildBaseHistory();
    const shaped = applyPageEdit(base, pageHead(base), { kind: "set_region_shape", groupId: ids.revenue,
      regionId: ids.rRevenueText, shape: "box" }, T);
    if (!shaped.ok) throw new Error(shaped.reason);
    const review = reviewFor(shaped.history);
    const refreshed = commitRefresh(shaped.history, review, commitFor(review), T);
    if (!refreshed.ok) throw new Error(refreshed.reason);
    expect(refreshed.revision.groups[0]!.regions[0]!.shape).toBe("box");
    const switched = applyPageEdit(refreshed.history, pageHead(refreshed.history), { kind: "set_region_shape",
      groupId: ids.revenue, regionId: ids.rRevenueText, shape: "lines" }, T);
    if (!switched.ok) throw new Error(switched.reason);
    expect(switched.revision.groups[0]!.regions[0]!.shape).toBe("lines");
  });

  it("rejects reuse of an earlier capture's confirmation id even after refresh and a geometry edit", () => {
    const { refreshed } = refreshedHistory();
    const oldId = refreshed.revisions[7]!.groups[0]!.regions[0]!.confirmationId!;
    const region = refreshed.revisions[8]!.groups[0]!.regions[0]!;
    const result = applyPageEdit(refreshed, pageHead(refreshed), { kind: "set_region_geometry", groupId: ids.revenue,
      regionId: region.id, lineBoxes: region.lineBoxes!, confirmationId: oldId }, T);
    expect(result).toMatchObject({ ok: false, reason: "invalid_edit" });
    expect(result.history).toBe(refreshed);
  });

  it("preserves confirmation geometry bindings after removal, while allowing identical geometry and fresh confirmations", () => {
    const history = buildBaseHistory();
    const old = history.revisions.at(-1)!.groups[0]!.regions[0]!;
    const edit = { kind: "set_region_geometry" as const, groupId: ids.revenue, regionId: old.id,
      lineBoxes: old.lineBoxes!, wordRange: old.wordRange!, confirmationId: old.confirmationId! };
    expect(applyPageEdit(history, pageHead(history), edit, T).ok).toBe(true);
    const changed = old.lineBoxes!.map((line) => ({ ...line, y: line.y + 10 }));
    expect(applyPageEdit(history, pageHead(history), { ...edit, lineBoxes: changed, confirmationId: ids.evidence }, T).ok).toBe(true);
    const removed = applyPageEdit(history, pageHead(history), { kind: "remove_region", groupId: ids.revenue, regionId: old.id }, T);
    if (!removed.ok) throw new Error(removed.reason);
    const replacement = { ...old, id: ids.cap3, lineBoxes: changed,
      box: oneBoxFromLines(changed, removed.revision.capture) };
    const reused = applyPageEdit(removed.history, pageHead(removed.history), { kind: "add_region", groupId: ids.revenue,
      region: replacement }, T);
    expect(reused).toMatchObject({ ok: false, reason: "invalid_edit" });
    expect(reused.history).toBe(removed.history);
    const forged = json(history);
    const last = forged.revisions.at(-1)!;
    last.groups[0]!.regions[0]!.lineBoxes = changed;
    last.groups[0]!.regions[0]!.box = oneBoxFromLines(changed, last.capture);
    last.revisionHash = pageRevisionHash(last);
    expect(() => readPageHistory(forged)).toThrow(/line geometry/u);
  });

  it("allows regions to share a reviewed confirmation when they share its exact parent binding", () => {
    const { refreshed } = refreshedHistory();
    const shared = json(refreshed);
    const parent = shared.revisions[7]!;
    const oldRevenue = parent.groups[0]!.regions[0]!;
    const oldQual = parent.groups[1]!.regions[0]!;
    oldQual.confirmationId = oldRevenue.confirmationId!;
    oldQual.lineBoxes = oldRevenue.lineBoxes!;
    oldQual.box = oldRevenue.box;
    parent.revisionHash = pageRevisionHash(parent);
    const next = shared.revisions[8]!;
    const revenue = next.groups[0]!.regions[0]!;
    const qual = next.groups[1]!.regions[0]!;
    qual.remap!.evidenceId = revenue.remap!.evidenceId;
    qual.lineBoxes = revenue.lineBoxes!;
    qual.box = revenue.box;
    next.parentHash = parent.revisionHash;
    next.revisionHash = pageRevisionHash(next);
    expect(readPageHistory(shared).revisions).toHaveLength(9);
  });
});

describe("round 5 (Codex review of 6d24dcf)", () => {
  const history = buildBaseHistory();
  const review = reviewFor(history);

  it("F1: refresh removing a group's only region keeps the empty group, so a placement cueing it can still adopt", () => {
    const result = commitRefresh(history, review, commitFor(review), T);
    if (!result.ok) throw new Error(result.reason);
    expect(result.revision.groups.map((g) => g.id)).toEqual([ids.revenue, ids.qualification, ids.topComment]);
    expect(result.revision.groups[2]).toEqual({ id: ids.topComment, name: "Top comment", regions: [] });
    expect(result.revision.removals).toEqual([{ groupId: ids.topComment, regionId: ids.rTop, reason: "missing_on_capture" }]);
    const pin = pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.topComment] });
    const adopted = applyRevisionToPlacement(result.history, pin, { kind: "explicit_apply", placementId: ids.placementA, authorized: true,
      expectedPin: { revision: pin.revision, revisionHash: pin.revisionHash, placementVersion: pin.placementVersion, cuedGroupIds: [...pin.cuedGroupIds] }, toRevision: 9, comparison: { fromCaptureId: ids.cap1, toCaptureId: ids.cap2 } });
    expect(adopted).toMatchObject({ ok: true, pin: { revision: 9, cuedGroupIds: [ids.topComment] } });
  });
});

describe("round 5: #41 confirmation binding (F2) and malformed geometry (F3)", () => {
  const history = buildBaseHistory();
  const review = reviewFor(history);
  const capB = capture(ids.cap2, "b");
  const swap = (regionId: string, o: unknown): RefreshReview =>
    ({ ...review, regions: review.regions.map((x) => x.regionId === regionId ? o : x) }) as RefreshReview;
  const run = (r: RefreshReview) => commitRefresh(history, r, commitFor(r), T);

  it("F2: the adapter projects real #41 confirmed rectangles (with id and granularity) onto the exact raster", () => {
    expect(geometryDigest41(conf41.revenue.geometry)).toBe(conf41.revenue.geometryDigest);
    expect(pageLinesFromSpotlightConfirmation(conf41.revenue, capB)).toEqual({ evidenceId: conf41.revenue.recordId, lineBoxes: movedLines });
    expect(pageLinesFromSpotlightConfirmation(conf41.qualification, capB)).toEqual({ evidenceId: conf41.qualification.recordId, lineBoxes: qualLines });
    expect(pageLinesFromSpotlightConfirmation(conf41.revenue, capture(ids.cap1, "a"))).toBeUndefined();
    // Rectangles are validated as integer capture pixels even when the digest matches them.
    for (const rect of [{ x: 1900, y: 0, width: 100, height: 10 }, { x: 0.5, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 0, height: 10 }]) {
      expect(pageLinesFromSpotlightConfirmation(withGeometry(conf41.revenue, [rect]), capB)).toBeUndefined();
    }
    const result = run(review);
    if (!result.ok) throw new Error(result.reason);
    expect(result.revision.groups[0]!.regions[0]!.remap?.evidenceId).toBe(conf41.revenue.recordId);
  });

  it("F2: accepted geometry without a #41 confirmation of the exact new raster is refused", () => {
    const rev = review.regions[0]! as Extract<RegionOutcome, { confirmation: unknown }>;
    const lines = withGeometry(conf41.revenue, movedLines).geometry;
    const mixedGeometry = [{ ...lines[0]!, granularity: "word" as const }, lines[1]!];
    const mixed = { ...conf41.revenue, geometry: mixedGeometry, geometryDigest: geometryDigest41(mixedGeometry) };
    const bare = { regionId: ids.rRevenueText, outcome: "remapped", lineBoxes: movedLines, wordRange: { start: 40, end: 59 } };
    const bad: [string, unknown][] = [
      ["no confirmation (evidence id removed)", bare],
      ["confirmation removed, lines kept", { ...rev, confirmation: undefined, lineBoxes: movedLines }],
      ["confirmation plus caller lines that contradict it", { ...rev, lineBoxes: qualLines }],
      ["confirmation of another raster digest", { ...rev, confirmation: { ...conf41.revenue, raster: { ...conf41.revenue.raster, rasterDigest: digest("a") } } }],
      ["confirmation of another size", { ...rev, confirmation: { ...conf41.revenue, raster: { ...conf41.revenue.raster, width: 3000 } } }],
      ["confirmation of another capture id", { ...rev, confirmation: { ...conf41.revenue, raster: { ...conf41.revenue.raster, captureRevisionId: ids.cap3 } } }],
      ["moved rectangles under the old digest", { ...rev, confirmation: { ...conf41.revenue, geometry: conf41.revenue.geometry.map((g) => ({ ...g, y: g.y + 1 })) } }],
      ["manual geometry", { ...rev, confirmation: { ...conf41.revenue, source: "manual_geometry" } }],
      ["not an author confirmation", { ...rev, confirmation: { ...conf41.revenue, recordType: "remap_proposal" } }],
      ["remapped without a remap decision", { ...rev, confirmation: { ...conf41.revenue, remapDecisionId: null } }],
      ["mixed granularity", { ...rev, confirmation: mixed }],
    ];
    for (const [name, outcome] of bad) {
      const result = run(swap(ids.rRevenueText, outcome));
      expect({ name, result }).toMatchObject({ name, result: { ok: false, reason: "invalid_review" } });
      expect(result.history).toBe(history);
    }
  });

  it("requires the old region's evidence and the trusted accept-remap chain even when the reviewed digest is recomputed", () => {
    const revenue = conf41.evidence.find((e) => e.regionId === ids.rRevenueText)!;
    const qualification = conf41.evidence.find((e) => e.regionId === ids.rQual)!;
    const changed = (evidence: RefreshRemapEvidence[]): RefreshReview => ({ ...review, evidence });
    const otherRegion = swap(ids.rRevenueText, { ...review.regions[0], confirmation: conf41.qualification });
    const swapped = { ...otherRegion, evidence: [{ ...qualification, regionId: ids.rRevenueText }, qualification] };
    const wrongOld = { ...revenue, proposal: { ...revenue.proposal, oldConfirmationId: qualification.oldConfirmation.recordId } };
    const wrongDecision = { ...revenue, decision: { ...revenue.decision, newConfirmationId: qualification.confirmation.recordId } };
    const refused = [swapped, changed([wrongOld, qualification]), changed([wrongDecision, qualification]), changed([qualification])];
    for (const candidate of refused) {
      expect(run(candidate)).toEqual({ ok: false, reason: "invalid_review", history });
    }
    expect(run(review).ok).toBe(true);
  });

  it("F2: a stored refresh marker must name its evidence", () => {
    const { refreshed } = refreshedHistory();
    const h = json(refreshed);
    delete (h.revisions[8]!.groups[0]!.regions[0]!.remap as { evidenceId?: string }).evidenceId;
    h.revisions[8]!.revisionHash = pageRevisionHash(h.revisions[8]!);
    expect(() => readPageHistory(h)).toThrow(PageRevisionError);
  });

  it("F3: malformed confirmed geometry returns the prior history instead of throwing", () => {
    const rev = review.regions[0]! as Extract<RegionOutcome, { confirmation: unknown }>;
    const nullGeometry = [conf41.revenue.geometry[0], null];
    for (const outcome of [
      { ...rev, confirmation: { ...conf41.revenue, geometry: nullGeometry, geometryDigest: geometryDigest41(nullGeometry) } },
      { ...rev, confirmation: { ...conf41.revenue, geometry: [{ id: "x", granularity: "line", x: "1", y: 0, width: 5, height: 5 }] } },
      { ...rev, confirmation: null },
      { ...rev, wordRange: null },
      null,
    ]) {
      let result: ReturnType<typeof commitRefresh> | undefined;
      expect(() => { result = run(swap(ids.rRevenueText, outcome)); }).not.toThrow();
      expect(result).toMatchObject({ ok: false });
      expect(result!.history).toBe(history);
    }
  });
});

describe("round 5: remap markers (F4)", () => {
  const removedQual = () => {
    const { refreshed } = refreshedHistory();
    const removed = applyPageEdit(refreshed, pageHead(refreshed), { kind: "remove_group", groupId: ids.qualification }, T);
    if (!removed.ok) throw new Error(removed.reason);
    return { stored: refreshed.revisions[8]!.groups[1]!, history: removed.history };
  };
  const changed = [{ x: 100, y: 600, width: 300, height: 25 }];

  it("F4: restore_group refuses any caller-supplied marker, even the region's own one on unchanged geometry", () => {
    const { stored, history } = removedQual();
    expect(stored.regions[0]!.remap).toBeDefined();
    const same = applyPageEdit(history, pageHead(history), { kind: "restore_group", group: json(stored) }, T);
    expect(same).toMatchObject({ ok: false, reason: "invalid_edit" });
    expect(same.history).toBe(history);
    const moved = { ...json(stored), regions: [{ ...json(stored.regions[0]!), lineBoxes: changed, box: oneBoxFromLines(changed, capture(ids.cap2, "b")) }] };
    expect(applyPageEdit(history, pageHead(history), { kind: "restore_group", group: moved }, T)).toMatchObject({ ok: false, reason: "invalid_edit" });
    const plain = json(stored.regions[0]!);
    delete plain.remap;
    const ok = applyPageEdit(history, pageHead(history), { kind: "restore_group", group: { ...json(stored), regions: [plain] } }, T);
    expect(ok.ok).toBe(true);
  });

  it("F4: a stored marker is bound to the geometry it was reviewed with", () => {
    const { stored, history } = removedQual();
    const { remap, ...plain } = json(stored.regions[0]!);
    const restored = applyPageEdit(history, pageHead(history), { kind: "restore_group", group: { ...json(stored),
      regions: [{ ...plain, lineBoxes: changed, box: oneBoxFromLines(changed, capture(ids.cap2, "b")) }] } }, T);
    if (!restored.ok) throw new Error(restored.reason);
    const forged = json(restored.history);
    const last = forged.revisions[10]!;
    last.groups[2]!.regions[0]!.remap = remap!;
    last.revisionHash = pageRevisionHash(last);
    expect(() => readPageHistory(forged)).toThrow(/reviewed remap/u);
    // The same marker on the geometry it was reviewed with still reads (same-capture Undo keeps it).
    const back = json(history);
    const undo = applyPageEdit(readPageHistory(back), pageHead(history), { kind: "restore_revision", revision: 9, revisionHash: history.revisions[8]!.revisionHash }, T);
    expect(undo.ok).toBe(true);
  });
});

describe("round 5: stored placements (F5)", () => {
  it("F5: a stored pin must belong to the placement that contains it; a swapped pin is refused", () => {
    const history = buildBaseHistory();
    const pinOfA = pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
    expect(classifyStoredPlacement({ placementId: ids.placementA, pagePin: pinOfA }, ids.placementA)).toEqual({ kind: "pinned", pin: pinOfA });
    expect(() => classifyStoredPlacement({ placementId: ids.placementB, pagePin: pinOfA }, ids.placementB)).toThrow(/belongs to placement/u);
    const legacy = { placementId: ids.placementB };
    expect(classifyStoredPlacement(legacy, ids.placementB)).toEqual({ kind: "legacy", placement: legacy });
  });
});

describe("round 5: apply approvals (F6)", () => {
  it("F6: an approval cannot be replayed after the placement switches back to the pin it saw", () => {
    const { base, refreshed } = refreshedHistory();
    const pin = pinNewPlacement(base, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
    const approve = (p: PagePlacementPin, toRevision: number): ExplicitApply => ({ kind: "explicit_apply", placementId: p.placementId, authorized: true,
      expectedPin: { revision: p.revision, revisionHash: p.revisionHash, placementVersion: p.placementVersion, cuedGroupIds: [...p.cuedGroupIds] }, toRevision,
      comparison: { fromCaptureId: p.captureId, toCaptureId: refreshed.revisions[toRevision - 1]!.capture.captureId } });
    const first = approve(pin, 9);
    const to9 = applyRevisionToPlacement(refreshed, pin, first);
    if (!to9.ok) throw new Error(to9.reason);
    const back = applyRevisionToPlacement(refreshed, to9.pin, approve(to9.pin, 8));
    if (!back.ok) throw new Error(back.reason);
    expect(back.pin).toMatchObject({ revision: 8, revisionHash: pin.revisionHash });
    expect(back.pin.placementVersion).toBeGreaterThan(to9.pin.placementVersion);
    expect(to9.pin.placementVersion).toBeGreaterThan(pin.placementVersion);
    expect(applyRevisionToPlacement(refreshed, back.pin, first)).toEqual({ ok: false, reason: "stale_pin" });
    expect(() => readPagePlacementPin({ ...pin, placementVersion: 0 })).toThrow(PageRevisionError);
  });
});

describe("round 5: missing guard coverage (F7, F8)", () => {
  const history = buildBaseHistory();
  const review = reviewFor(history);

  it("F7: a review whose outcome set names a foreign region instead of a saved one is invalid_review", () => {
    const foreign = { ...review, regions: review.regions.map((o) => o.regionId === ids.rTop ? { regionId: ids.cap3, outcome: "missing" as const } : o) };
    const decisions = goodDecisions.map((d) => d.regionId === ids.rTop ? { ...d, regionId: ids.cap3 } : d);
    const result = commitRefresh(history, foreign, commitFor(foreign, decisions), T);
    expect(result).toEqual({ ok: false, reason: "invalid_review", history });
  });

  it("F7: a retry that reorders the decisions still matches the digest the author confirmed", () => {
    const retry = commitFor(review, goodDecisions, { decisions: [...goodDecisions].reverse() });
    expect(retry.confirmationDigest).toBe(refreshConfirmationDigest(review, goodDecisions));
    expect(commitRefresh(history, review, retry, T).ok).toBe(true);
  });

  it("F8: a pin naming an absent revision number resolves to nothing and cannot be applied", () => {
    const pin = pinNewPlacement(history, { placementId: ids.placementA });
    const absent = { ...pin, revision: 99 };
    expect(resolvePinnedRevision(history, absent)).toBeUndefined();
    expect(applyRevisionToPlacement(history, absent, { kind: "explicit_apply", placementId: ids.placementA, authorized: true,
      expectedPin: { revision: 99, revisionHash: pin.revisionHash, placementVersion: 1, cuedGroupIds: [...pin.cuedGroupIds] }, toRevision: 7 })).toEqual({ ok: false, reason: "pinned_revision_missing" });
  });
});

describe("PR #1094 independent review regressions", () => {
  it("does not use the legacy read exception to authorize a new unbound refresh", () => {
    const fixture = JSON.parse(readFileSync(file("legacy-pinned-refresh.json"), "utf8")) as { history: PageHistory };
    const history = readPageHistory({ revisions: fixture.history.revisions.slice(0, 8) });
    const review = reviewFor(history);
    expect(commitRefresh(history, review, commitFor(review), T)).toEqual({ ok: false, reason: "invalid_review", history });
  });

  it("retains an original confirmation on identical text geometry resave and accepts its linked refresh", () => {
    const base = buildBaseHistory();
    const original = base.revisions.at(-1)!.groups[0]!.regions[0]!;
    const edit = applyPageEdit(base, pageHead(base), { kind: "set_region_geometry", groupId: ids.revenue,
      regionId: original.id, lineBoxes: original.lineBoxes!, ...(original.wordRange ? { wordRange: original.wordRange } : {}) }, T);
    if (!edit.ok) throw new Error(edit.reason);
    expect(edit.revision.groups[0]!.regions[0]!.confirmationId).toBe(original.confirmationId);
    const review = reviewFor(edit.history);
    expect(commitRefresh(edit.history, review, commitFor(review), T).ok).toBe(true);
  });

  it("retains a remap marker on identical geometry resave", () => {
    const { refreshed } = refreshedHistory();
    const original = refreshed.revisions.at(-1)!.groups[1]!.regions[0]!;
    const edit = applyPageEdit(refreshed, pageHead(refreshed), { kind: "set_region_geometry", groupId: ids.qualification,
      regionId: original.id, lineBoxes: original.lineBoxes!, ...(original.wordRange ? { wordRange: original.wordRange } : {}) }, T);
    if (!edit.ok) throw new Error(edit.reason);
    expect(edit.revision.groups[1]!.regions[0]!.remap).toEqual(original.remap);
  });

  it("requires an atomic conditional placement write against the approved cue snapshot", () => {
    const history = buildBaseHistory();
    const pin = pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
    const approval: ExplicitApply = { kind: "explicit_apply", placementId: pin.placementId, authorized: true,
      expectedPin: { ...pin, cuedGroupIds: [...pin.cuedGroupIds] }, toRevision: 7 };
    const candidate = applyRevisionToPlacement(history, pin, approval);
    if (!candidate.ok) throw new Error(candidate.reason);
    const stored = { ...pin, cuedGroupIds: [] };
    expect(applyRevisionToPlacement(history, stored, approval)).toEqual({ ok: false, reason: "stale_pin" });
    const conditionalWrite = (current: PagePlacementPin) => {
      const fresh = applyRevisionToPlacement(history, current, approval);
      return fresh.ok ? fresh.pin : current;
    };
    expect(conditionalWrite(stored)).toBe(stored);
    expect(conditionalWrite(pin)).toEqual(candidate.pin);
    const contract = readFileSync(new URL("../PAGE-REVISIONS.md", import.meta.url), "utf8");
    expect(contract).toMatch(/Timeline must atomically compare and conditionally write[\s\S]{0,220}placementVersion and exact cue snapshot/u);
  });

  it("refuses a non-string stored schema without coercion", () => {
    const history = buildBaseHistory();
    const pin = pinNewPlacement(history, { placementId: ids.placementA });
    const invalid = { ...pin, schema: { toString: null } } as unknown as PagePlacementPin;
    expect(resolvePinnedRevision(history, invalid)).toBeUndefined();
    expect(() => readPagePlacementPin(invalid)).toThrow(PageRevisionError);
    expect(() => readPageRevision({ ...history.revisions[0], schema: { toString: null } })).toThrow(PageRevisionError);
  });

  it("refuses deeply nested decision extras and uncanonicalizable reviewed values without changing history", () => {
    const history = buildBaseHistory();
    const review = reviewFor(history);
    const commit = commitFor(review);
    let deep: unknown = null;
    for (let i = 0; i < 6000; i++) deep = [deep];
    const decisions = commit.decisions.map((d) => ({ ...d, extra: deep }));
    expect(commitRefresh(history, review, { ...commit, decisions }, T)).toEqual({ ok: false, reason: "invalid_decision", history });
    const malformed = { ...review, extra: deep };
    expect(commitRefresh(history, malformed, commit, T)).toEqual({ ok: false, reason: "invalid_review", history });
  });

  it("checks the geometry digest independently of trusted evidence record equality", () => {
    const capB = capture(ids.cap2, "b");
    const moved = { ...conf41.revenue, geometry: conf41.revenue.geometry.map((g) => ({ ...g, y: g.y + 1 })) };
    expect(pageLinesFromSpotlightConfirmation(conf41.revenue, capB)).toBeDefined();
    expect(pageLinesFromSpotlightConfirmation(moved, capB)).toBeUndefined();
    expect(pageLinesFromSpotlightConfirmation({ ...moved, geometryDigest: geometryDigest41(moved.geometry) }, capB)).toBeDefined();
  });

  it("refuses swapped confirmation linkage even when the source region is removed in the same refresh", () => {
    const history = buildBaseHistory();
    const review = reviewFor(history);
    const decisions = goodDecisions.map((d): RefreshDecision => d.regionId === ids.rQual ? { regionId: ids.rQual, decision: "remove" } : d);
    expect(commitRefresh(history, review, commitFor(review, decisions), T).ok).toBe(true);
    for (const blank of [false, true]) {
      const swapped: RefreshReview = { ...review, regions: review.regions.map((o) =>
        o.regionId === ids.rRevenueText && "confirmation" in o ? { ...o, confirmation: { ...conf41.qualification,
          remapDecisionId: blank ? "" : conf41.qualification.remapDecisionId } } : o) };
      expect(commitRefresh(history, swapped, commitFor(swapped, decisions), T)).toEqual({ ok: false, reason: "invalid_review", history });
    }
  });
});
