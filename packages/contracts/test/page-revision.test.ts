import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PAGE_REVISION_SCHEMA, PageRevisionError, activeRegionBoxes, applyPageEdit, applyRevisionToPlacement, classifyStoredPlacement,
  commitRefresh, oneBoxFromLines, pageHead, pinNewPlacement, readPageHistory, readPagePlacementPin, readPageRevision,
  resolvePinnedRevision, type PageHistory, type RefreshCommit, type RefreshReview,
} from "../src/page-revision.js";
import { buildBaseHistory, capture, digest, ids, revenueLines } from "./page-revision-scenario.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "page-revision");
const file = (name: string) => join(dir, name);
const T = "2026-12-02T09:00:00.000Z";

interface RefreshFixture {
  description: string;
  history: PageHistory;
  review: RefreshReview;
  commit: RefreshCommit;
  expect: { ok: boolean; reason?: string; revision?: number; removedRegionIds?: string[]; unresolvedRegionIds?: string[] };
}

const normalReview: RefreshReview = {
  baseHead: { revision: 8, revisionHash: "" },
  capture: capture(ids.cap2, "b"),
  regions: [
    { regionId: ids.rRevenueText, outcome: "carried_over", box: { x: 100, y: 190, width: 620, height: 80 }, lineBoxes: revenueLines.map((l) => ({ ...l, y: l.y - 10 })) },
    { regionId: ids.rRevenueBox, outcome: "remapped", box: { x: 820, y: 210, width: 300, height: 200 }, evidenceId: ids.evidence },
    { regionId: ids.rQual, outcome: "carried_over", box: { x: 90, y: 500, width: 640, height: 70 }, lineBoxes: [{ x: 100, y: 510, width: 620, height: 25 }, { x: 100, y: 538, width: 400, height: 25 }] },
    { regionId: ids.rTop, outcome: "missing" },
  ],
};

function fixtures(): Record<string, RefreshFixture> {
  const history = buildBaseHistory();
  const head = pageHead(history);
  const review = { ...normalReview, baseHead: head };
  return {
    "normal-refresh.json": {
      description: "Reviewed refresh: two groups carry over, Top comment is missing and removed; one atomic revision.",
      history, review, commit: { action: "save", expected: head, captureRasterDigest: digest("b"), decisions: [{ regionId: ids.rTop, decision: "remove" }] },
      expect: { ok: true, revision: head.revision + 1, removedRegionIds: [ids.rTop] },
    },
    "conflicting-refresh.json": {
      description: "Conflicting capture/hash: the confirmed digest differs from the reviewed capture. Previous revision stays intact.",
      history, review, commit: { action: "save", expected: head, captureRasterDigest: digest("c"), decisions: [{ regionId: ids.rTop, decision: "remove" }] },
      expect: { ok: false, reason: "capture_conflict" },
    },
  };
}

describe("conformance fixtures", () => {
  it("match the controlled scenario (regenerate with UPDATE_PAGE_FIXTURES=1)", () => {
    for (const [name, fixture] of Object.entries(fixtures())) {
      if (process.env.UPDATE_PAGE_FIXTURES === "1") {
        mkdirSync(dir, { recursive: true });
        writeFileSync(file(name), `${JSON.stringify(fixture, null, 2)}\n`);
      }
      expect(JSON.parse(readFileSync(file(name), "utf8"))).toEqual(JSON.parse(JSON.stringify(fixture)));
    }
  });

  it("normal refresh saves capture, geometry and version atomically", () => {
    const f = JSON.parse(readFileSync(file("normal-refresh.json"), "utf8")) as RefreshFixture;
    const history = readPageHistory(f.history);
    const result = commitRefresh(history, f.review, f.commit, T);
    if (!result.ok) throw new Error(result.reason);
    expect(result.revision.revision).toBe(f.expect.revision);
    expect(result.revision.capture.captureId).toBe(ids.cap2);
    expect(result.revision.groups.map((g) => g.name)).toEqual(["Revenue figures", "Qualification"]);
    expect(result.revision.removals).toEqual([
      { groupId: ids.topComment, regionId: ids.rTop, reason: "missing_on_capture" },
      { groupId: ids.topComment, reason: "missing_on_capture" },
    ]);
    const revenue = result.revision.groups[0]!;
    expect(revenue.regions.map((r) => r.id)).toEqual([ids.rRevenueText, ids.rRevenueBox]);
    expect(revenue.regions[0]!.remap).toEqual({ fromRevision: 8, fromRegionId: ids.rRevenueText, outcome: "carried_over" });
    expect(revenue.regions[1]!.remap).toMatchObject({ outcome: "remapped", evidenceId: ids.evidence });
    expect(revenue.regions[0]!.lineBoxes![0]!.y).toBe(190);
    expect(readPageHistory(JSON.parse(JSON.stringify(result.history)))).toEqual(result.history);
    expect(result.history.revisions.slice(0, 8)).toEqual(history.revisions);
  });

  it("conflicting refresh leaves the previous revision intact", () => {
    const f = JSON.parse(readFileSync(file("conflicting-refresh.json"), "utf8")) as RefreshFixture;
    const history = readPageHistory(f.history);
    const result = commitRefresh(history, f.review, f.commit, T);
    expect(result).toMatchObject({ ok: false, reason: f.expect.reason });
    expect(result.history).toBe(history);
    expect(pageHead(result.history).revision).toBe(8);
  });
});

describe("Page edits (Research autosave)", () => {
  it("round-trips mixed regions, ordered groups and stable ids through rename, reorder and removal", () => {
    const history = buildBaseHistory();
    expect(history.revisions).toHaveLength(8);
    let head = history.revisions[7]!;
    expect(head.groups.map((g) => [g.id, g.name])).toEqual([[ids.revenue, "Revenue figures"], [ids.qualification, "Qualification"], [ids.topComment, "Top comment"]]);
    expect(head.groups[0]!.regions.map((r) => r.kind)).toEqual(["text", "box"]);
    expect(head.groups[0]!.regions[0]!.lineBoxes).toHaveLength(2);

    const shape = applyPageEdit(history, pageHead(history), { kind: "set_region_shape", groupId: ids.revenue, regionId: ids.rRevenueText, shape: "box" }, T);
    if (!shape.ok) throw new Error(shape.reason);
    const textRegion = shape.revision.groups[0]!.regions[0]!;
    expect(activeRegionBoxes(textRegion)).toEqual([textRegion.box]);
    expect(textRegion.lineBoxes).toEqual(revenueLines); // switching back restores line geometry
    expect(textRegion.box).toEqual({ x: 90, y: 190, width: 620, height: 82 });

    const removed = applyPageEdit(shape.history, pageHead(shape.history), { kind: "remove_group", groupId: ids.topComment }, T);
    if (!removed.ok) throw new Error(removed.reason);
    expect(removed.revision.removals).toEqual([{ groupId: ids.topComment, reason: "author" }]);
    head = removed.revision;
    expect(head.groups.map((g) => g.id)).toEqual([ids.revenue, ids.qualification]);
    const reread = readPageHistory(JSON.parse(JSON.stringify(removed.history)));
    expect(reread).toEqual(removed.history);
    expect(reread.revisions.every((r) => r.sourceId === ids.source && r.pageId === ids.page)).toBe(true);
  });

  it("refuses a stale head and leaves history unchanged", () => {
    const history = buildBaseHistory();
    const stale = { revision: 7, revisionHash: history.revisions[6]!.revisionHash };
    const result = applyPageEdit(history, stale, { kind: "rename_group", groupId: ids.revenue, name: "x" }, T);
    expect(result).toMatchObject({ ok: false, reason: "stale_head" });
    expect(result.history).toBe(history);
  });

  it("rejects bad reorders, unknown targets and silent id loss", () => {
    const history = buildBaseHistory();
    const head = pageHead(history);
    expect(applyPageEdit(history, head, { kind: "reorder_groups", order: [ids.revenue] }, T)).toMatchObject({ ok: false, reason: "invalid_edit" });
    expect(applyPageEdit(history, head, { kind: "remove_region", groupId: ids.revenue, regionId: ids.rTop }, T)).toMatchObject({ ok: false, reason: "unknown_target" });
    const tampered = JSON.parse(JSON.stringify(history)) as PageHistory;
    const last = tampered.revisions[7]!;
    last.groups.pop(); // silent loss of a group, rehashed so only the removal rule can catch it
    expect(() => readPageHistory(tampered)).toThrow(PageRevisionError);
  });

  it("keeps comments and quotes out of revisions (same-source items stay separate)", () => {
    const keys = new Set<string>();
    JSON.stringify(buildBaseHistory(), (key, value: unknown) => { keys.add(key); return value; });
    expect([...keys].filter((k) => /comment|quote|thread/iu.test(k))).toEqual([]);
    expect(oneBoxFromLines([{ x: 5, y: 5, width: 10, height: 10 }], { width: 100, height: 100 })).toEqual({ x: 0, y: 0, width: 25, height: 25 });
  });
});

describe("reviewed refresh failure modes", () => {
  const history = buildBaseHistory();
  const head = pageHead(history);
  const review = { ...normalReview, baseHead: head };
  const ok: RefreshCommit = { action: "save", expected: head, captureRasterDigest: digest("b"), decisions: [{ regionId: ids.rTop, decision: "remove" }] };

  it("cancel leaves the previous revision", () => {
    const result = commitRefresh(history, review, { ...ok, action: "cancel" }, T);
    expect(result).toMatchObject({ ok: false, reason: "cancelled" });
    expect(result.history).toBe(history);
  });
  it("stale confirmation leaves the previous revision", () => {
    const moved = applyPageEdit(history, head, { kind: "rename_group", groupId: ids.revenue, name: "Renamed" }, T);
    if (!moved.ok) throw new Error(moved.reason);
    const result = commitRefresh(moved.history, review, ok, T);
    expect(result).toMatchObject({ ok: false, reason: "stale_head" });
    expect(result.history).toBe(moved.history);
  });
  it("an undecided missing region blocks the save", () => {
    const result = commitRefresh(history, review, { ...ok, decisions: [] }, T);
    expect(result).toMatchObject({ ok: false, reason: "unresolved_regions", unresolvedRegionIds: [ids.rTop] });
  });
  it("ambiguous remaps never auto-resolve and a redraw becomes a manual box with the same id", () => {
    const ambiguous = { ...review, regions: review.regions.map((o) => o.regionId === ids.rQual ? { regionId: ids.rQual, outcome: "ambiguous" as const } : o) };
    expect(commitRefresh(history, ambiguous, ok, T)).toMatchObject({ ok: false, reason: "unresolved_regions", unresolvedRegionIds: [ids.rQual] });
    const redraw = commitRefresh(history, ambiguous, { ...ok, decisions: [...ok.decisions, { regionId: ids.rQual, decision: "redraw", box: { x: 80, y: 480, width: 700, height: 100 } }] }, T);
    if (!redraw.ok) throw new Error(redraw.reason);
    const qual = redraw.revision.groups.find((g) => g.id === ids.qualification)!.regions[0]!;
    expect(qual).toEqual({ id: ids.rQual, kind: "box", shape: "box", box: { x: 80, y: 480, width: 700, height: 100 } });
  });
  it("rejects incomplete reviews, same capture and a reused capture id with a different raster", () => {
    expect(commitRefresh(history, { ...review, regions: review.regions.slice(1) }, ok, T)).toMatchObject({ reason: "invalid_review" });
    expect(commitRefresh(history, { ...review, capture: capture(ids.cap1, "a") }, { ...ok, captureRasterDigest: digest("a") }, T)).toMatchObject({ reason: "capture_unchanged" });
    expect(commitRefresh(history, { ...review, capture: capture(ids.cap1, "z") }, { ...ok, captureRasterDigest: digest("z") }, T)).toMatchObject({ reason: "capture_conflict" });
  });
});

describe("placement pins", () => {
  const base = buildBaseHistory();
  const refreshed = (() => {
    const head = pageHead(base);
    const r = commitRefresh(base, { ...normalReview, baseHead: head }, { action: "save", expected: head, captureRasterDigest: digest("b"), decisions: [{ regionId: ids.rTop, decision: "remove" }] }, T);
    if (!r.ok) throw new Error(r.reason);
    return r.history;
  })();

  it("new placements pin the latest revision; existing pins and old Builds are untouched by a refresh", () => {
    const oldPin = pinNewPlacement(base, { placementId: ids.placementA, cuedGroupIds: [ids.topComment] });
    expect(oldPin.revision).toBe(8);
    const frozen = JSON.stringify(oldPin);
    const newPin = pinNewPlacement(refreshed, { placementId: ids.placementB, cuedGroupIds: [ids.revenue] });
    expect(newPin.revision).toBe(9);
    expect(newPin.captureId).toBe(ids.cap2);
    expect(JSON.stringify(oldPin)).toBe(frozen);
    expect(resolvePinnedRevision(refreshed, oldPin)?.capture.captureId).toBe(ids.cap1);
    expect(() => pinNewPlacement(refreshed, { placementId: ids.placementC, cuedGroupIds: [ids.topComment] })).toThrow(PageRevisionError);
  });

  it("an existing placement changes only through an authorized explicit apply", () => {
    const pin = pinNewPlacement(base, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
    const apply = { kind: "explicit_apply" as const, placementId: ids.placementA, toRevision: 9, authorized: true };
    expect(applyRevisionToPlacement(refreshed, pin, { ...apply, authorized: false })).toEqual({ ok: false, reason: "not_authorized" });
    expect(applyRevisionToPlacement(refreshed, pin, { ...apply, placementId: ids.placementB })).toEqual({ ok: false, reason: "placement_mismatch" });
    expect(applyRevisionToPlacement(refreshed, pin, apply)).toEqual({ ok: false, reason: "comparison_required" });
    expect(applyRevisionToPlacement(refreshed, pin, { ...apply, toRevision: 8 })).toEqual({ ok: false, reason: "already_pinned" });
    expect(applyRevisionToPlacement(refreshed, pin, { ...apply, toRevision: 99 })).toEqual({ ok: false, reason: "unknown_revision" });
    const done = applyRevisionToPlacement(refreshed, pin, { ...apply, comparedCapture: true });
    if (!done.ok) throw new Error(done.reason);
    expect(done.pin).toMatchObject({ revision: 9, captureId: ids.cap2, cuedGroupIds: [ids.revenue] });
    expect(pin.revision).toBe(8);
  });

  it("a missing cued group blocks the apply until the cue is removed", () => {
    const pin = pinNewPlacement(base, { placementId: ids.placementA, cuedGroupIds: [ids.topComment] });
    const apply = { kind: "explicit_apply" as const, placementId: ids.placementA, toRevision: 9, authorized: true, comparedCapture: true };
    expect(applyRevisionToPlacement(refreshed, pin, apply)).toEqual({ ok: false, reason: "cued_group_missing", missingGroupIds: [ids.topComment] });
    expect(applyRevisionToPlacement(refreshed, { ...pin, cuedGroupIds: [] }, apply).ok).toBe(true);
  });

  it("a tampered or unknown pinned revision is not silently resolved", () => {
    const pin = pinNewPlacement(base, { placementId: ids.placementA });
    expect(resolvePinnedRevision(base, { ...pin, revisionHash: digest("e") })).toBeUndefined();
    expect(applyRevisionToPlacement(base, { ...pin, revisionHash: digest("e") }, { kind: "explicit_apply", placementId: ids.placementA, toRevision: 7, authorized: true }))
      .toEqual({ ok: false, reason: "pinned_revision_missing" });
  });
});

describe("old records and versioning", () => {
  it("placements without a pin load unchanged as legacy (same object)", () => {
    const legacy = JSON.parse(readFileSync(join(dir, "legacy-placement.json"), "utf8")) as unknown;
    const before = JSON.stringify(legacy);
    const result = classifyStoredPlacement(legacy);
    expect(result).toEqual({ kind: "legacy", placement: legacy });
    expect(JSON.stringify(legacy)).toBe(before);
  });
  it("reads a stored pin and refuses unknown schema versions instead of guessing", () => {
    const pin = pinNewPlacement(buildBaseHistory(), { placementId: ids.placementA });
    expect(classifyStoredPlacement({ id: "x", pagePin: pin })).toEqual({ kind: "pinned", pin });
    expect(() => readPagePlacementPin({ ...pin, schema: "vera.page-placement-pin.v2" })).toThrow(/Unsupported/u);
    const rev = buildBaseHistory().revisions[0]!;
    expect(() => readPageRevision({ ...rev, schema: "vera.page-revision.v2" })).toThrow(/Unsupported/u);
    expect(() => readPageRevision({ ...rev, groups: [{ id: ids.revenue, name: "x", regions: [] }] })).toThrow(/hash/u);
    expect(rev.schema).toBe(PAGE_REVISION_SCHEMA);
  });
});
