/**
 * Immutable Page revisions, stable Spotlight group identities and pinned Timeline placements (#1031).
 *
 * Pure functions only: no storage, network, browser or Resolve. Research owns Page identity and
 * revisions; Timeline owns placements and their pins. See `PAGE-REVISIONS.md` beside this package.
 * Three records stay distinct: an immutable capture (referenced by id and raster digest, owned by
 * the capture service), a complete saved Page revision, and a Timeline placement pin.
 */
import { createHash } from "node:crypto";

export const PAGE_REVISION_SCHEMA = "vera.page-revision.v1" as const;
export const PAGE_PLACEMENT_PIN_SCHEMA = "vera.page-placement-pin.v1" as const;
/** One-box text regions pad the selection by this many capture pixels, kept inside the capture. */
export const ONE_BOX_PADDING = 10;

export interface PageRect { x: number; y: number; width: number; height: number }
export interface PageCaptureRef { captureId: string; rasterDigest: string; width: number; height: number }
export interface PageRegion {
  id: string;
  kind: "text" | "box";
  /** Active geometry: `lines` uses lineBoxes (text only); `box` uses `box`. Both are kept for text. */
  shape: "lines" | "box";
  box: PageRect;
  lineBoxes?: PageRect[];
  wordRange?: { start: number; end: number };
  /** Present only when this revision carried the region over from an earlier revision. */
  remap?: { fromRevision: number; fromRegionId: string; outcome: "carried_over" | "remapped"; evidenceId?: string };
}
export interface PageGroup { id: string; name: string; regions: PageRegion[] }
export interface PageRemoval { groupId: string; regionId?: string; reason: "author" | "missing_on_capture" }
export interface PageRevision {
  schema: typeof PAGE_REVISION_SCHEMA;
  pageId: string;
  /** Source identity shared with Quotes and source comments; never changes across revisions. */
  sourceId: string;
  revision: number;
  parentRevision: number | null;
  parentHash: string | null;
  capture: PageCaptureRef;
  /** Order of the array is the group order. */
  groups: PageGroup[];
  /** Explicit removals made by this revision (ids that were present in the parent). */
  removals: PageRemoval[];
  savedAt: string;
  revisionHash: string;
}
/** Append-only history. The last entry is the latest saved revision. */
export interface PageHistory { revisions: PageRevision[] }
export interface PageHead { revision: number; revisionHash: string }

export interface PagePlacementPin {
  schema: typeof PAGE_PLACEMENT_PIN_SCHEMA;
  placementId: string;
  pageId: string;
  revision: number;
  revisionHash: string;
  captureId: string;
  cuedGroupIds: string[];
}

export class PageRevisionError extends Error {
  constructor(readonly code: "invalid" | "unsupported_schema", message: string) { super(message); }
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const DIGEST = /^sha256:[0-9a-f]{64}$/u;
const MAX_REGIONS = 500;

const fail = (message: string): never => { throw new PageRevisionError("invalid", message); };
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const posInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (record(value)) {
    return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Hash of every field except `revisionHash`, over key-sorted JSON. */
export function pageRevisionHash(revision: Omit<PageRevision, "revisionHash"> | PageRevision): string {
  const rest: Record<string, unknown> = { ...revision };
  delete rest.revisionHash;
  return `sha256:${createHash("sha256").update(canonical(rest), "utf8").digest("hex")}`;
}

function seal(revision: Omit<PageRevision, "revisionHash">): PageRevision {
  return { ...revision, revisionHash: pageRevisionHash(revision) };
}

const clone = <T>(value: T): T => structuredClone(value);

/** Union of line boxes plus padding, clamped to the capture: the "One box" geometry. */
export function oneBoxFromLines(lineBoxes: readonly PageRect[], capture: Pick<PageCaptureRef, "width" | "height">): PageRect {
  if (lineBoxes.length === 0) fail("A text region needs at least one line box.");
  const x0 = Math.max(0, Math.min(...lineBoxes.map((r) => r.x)) - ONE_BOX_PADDING);
  const y0 = Math.max(0, Math.min(...lineBoxes.map((r) => r.y)) - ONE_BOX_PADDING);
  const x1 = Math.min(capture.width, Math.max(...lineBoxes.map((r) => r.x + r.width)) + ONE_BOX_PADDING);
  const y1 = Math.min(capture.height, Math.max(...lineBoxes.map((r) => r.y + r.height)) + ONE_BOX_PADDING);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** The rectangles Spotlight should reveal for a region, honouring its chosen shape. */
export function activeRegionBoxes(region: PageRegion): PageRect[] {
  return region.shape === "lines" && region.lineBoxes ? region.lineBoxes.map((r) => ({ ...r })) : [{ ...region.box }];
}

// ---------------------------------------------------------------- validation

function readRect(value: unknown, capture: PageCaptureRef, what: string): PageRect {
  if (!record(value)) return fail(`${what} must be a rectangle.`);
  const { x, y, width, height } = value;
  if (![x, y, width, height].every((n) => typeof n === "number" && Number.isSafeInteger(n)) ||
      (x as number) < 0 || (y as number) < 0 || (width as number) < 1 || (height as number) < 1 ||
      (x as number) + (width as number) > capture.width || (y as number) + (height as number) > capture.height) {
    return fail(`${what} must be integer pixels inside the capture.`);
  }
  return { x: x as number, y: y as number, width: width as number, height: height as number };
}

function contains(outer: PageRect, inner: PageRect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

function readRegion(value: unknown, capture: PageCaptureRef): PageRegion {
  if (!record(value) || !isId(value.id) || (value.kind !== "text" && value.kind !== "box") ||
      (value.shape !== "lines" && value.shape !== "box")) return fail("A region needs an id, kind and shape.");
  const box = readRect(value.box, capture, "Region box");
  const region: PageRegion = { id: value.id, kind: value.kind, shape: value.shape, box };
  if (value.kind === "box") {
    if (value.shape !== "box" || value.lineBoxes !== undefined || value.wordRange !== undefined) {
      return fail("A drawn box region has one box and no line boxes or word range.");
    }
  } else {
    const lines = value.lineBoxes;
    if (!Array.isArray(lines) || lines.length < 1 || lines.length > 200) return fail("A text region keeps 1–200 line boxes.");
    region.lineBoxes = lines.map((r) => readRect(r, capture, "Line box"));
    if (!region.lineBoxes.every((r) => contains(box, r))) return fail("A text region's one box must enclose its line boxes.");
    if (value.wordRange !== undefined) {
      const w = value.wordRange;
      if (!record(w) || !Number.isSafeInteger(w.start) || !Number.isSafeInteger(w.end) ||
          (w.start as number) < 0 || (w.end as number) < (w.start as number)) return fail("Invalid word range.");
      region.wordRange = { start: w.start as number, end: w.end as number };
    }
  }
  if (value.remap !== undefined) {
    const m = value.remap;
    if (!record(m) || !posInt(m.fromRevision) || !isId(m.fromRegionId) ||
        (m.outcome !== "carried_over" && m.outcome !== "remapped") ||
        (m.evidenceId !== undefined && !isId(m.evidenceId))) return fail("Invalid carried-over marker.");
    region.remap = { fromRevision: m.fromRevision, fromRegionId: m.fromRegionId, outcome: m.outcome,
      ...(m.evidenceId === undefined ? {} : { evidenceId: m.evidenceId }) };
  }
  return region;
}

/**
 * Validate one stored revision. An unknown `schema` is refused rather than guessed at, so a future
 * version never loads as this one. The stored hash must match the content.
 */
export function readPageRevision(value: unknown): PageRevision {
  if (!record(value)) return fail("A Page revision must be an object.");
  if (value.schema !== PAGE_REVISION_SCHEMA) {
    throw new PageRevisionError("unsupported_schema", `Unsupported Page revision schema: ${String(value.schema)}.`);
  }
  const cap = value.capture;
  if (!isId(value.pageId) || !isId(value.sourceId) || !posInt(value.revision) || !record(cap) ||
      !isId(cap.captureId) || typeof cap.rasterDigest !== "string" || !DIGEST.test(cap.rasterDigest) ||
      !posInt(cap.width) || !posInt(cap.height) || typeof value.savedAt !== "string" ||
      !Number.isFinite(Date.parse(value.savedAt)) || !Array.isArray(value.groups) || !Array.isArray(value.removals) ||
      typeof value.revisionHash !== "string" || !DIGEST.test(value.revisionHash)) {
    return fail("A Page revision has missing or invalid fields.");
  }
  const parentOk = value.revision === 1
    ? value.parentRevision === null && value.parentHash === null
    : value.parentRevision === value.revision - 1 && typeof value.parentHash === "string" && DIGEST.test(value.parentHash);
  if (!parentOk) return fail("A revision's parent must be the previous revision (none for revision 1).");
  const capture: PageCaptureRef = { captureId: cap.captureId, rasterDigest: cap.rasterDigest,
    width: cap.width, height: cap.height };
  const seen = new Set<string>();
  let regionCount = 0;
  const groups = value.groups.map((g): PageGroup => {
    if (!record(g) || !isId(g.id) || typeof g.name !== "string" || !g.name.trim() || [...g.name].length > 200 ||
        /[\0\p{Surrogate}]/u.test(g.name) || !Array.isArray(g.regions) || seen.has(g.id)) return fail("Invalid group.");
    seen.add(g.id);
    const regions = g.regions.map((r) => {
      const region = readRegion(r, capture);
      if (seen.has(region.id)) fail("Group and region ids must be unique within a Page.");
      seen.add(region.id);
      return region;
    });
    regionCount += regions.length;
    return { id: g.id, name: g.name, regions };
  });
  if (regionCount > MAX_REGIONS) return fail("Too many regions.");
  const removals = value.removals.map((r): PageRemoval => {
    if (!record(r) || !isId(r.groupId) || (r.regionId !== undefined && !isId(r.regionId)) ||
        (r.reason !== "author" && r.reason !== "missing_on_capture")) return fail("Invalid removal.");
    if (seen.has(r.groupId) && r.regionId === undefined || r.regionId !== undefined && seen.has(r.regionId)) {
      return fail("A removal cannot name an id that is still present.");
    }
    return { groupId: r.groupId, ...(r.regionId === undefined ? {} : { regionId: r.regionId }), reason: r.reason };
  });
  const revision: PageRevision = { schema: PAGE_REVISION_SCHEMA, pageId: value.pageId, sourceId: value.sourceId,
    revision: value.revision, parentRevision: value.parentRevision as number | null,
    parentHash: value.parentHash as string | null, capture, groups, removals, savedAt: value.savedAt,
    revisionHash: value.revisionHash };
  if (pageRevisionHash(revision) !== value.revisionHash) return fail("The revision hash does not match its content.");
  return revision;
}

/** Validate a whole history: contiguous, hash-chained, one capture identity per capture id, stable ids. */
export function readPageHistory(value: unknown): PageHistory {
  if (!record(value) || !Array.isArray(value.revisions) || value.revisions.length === 0) return fail("A Page history needs revisions.");
  const revisions = value.revisions.map(readPageRevision);
  const captureDigests = new Map<string, string>();
  revisions.forEach((rev, i) => {
    const prev = revisions[i - 1];
    if (rev.revision !== i + 1) fail("Revisions must be numbered 1..n without gaps.");
    if (prev) {
      if (rev.parentHash !== prev.revisionHash) fail("A revision's parent hash must match the previous revision.");
      if (rev.pageId !== prev.pageId || rev.sourceId !== prev.sourceId) fail("Page and source identity never change.");
      const now = new Set(rev.groups.flatMap((g) => [g.id, ...g.regions.map((r) => r.id)]));
      for (const g of prev.groups) {
        const groupGone = !now.has(g.id);
        const groupRemoved = rev.removals.some((r) => r.groupId === g.id && r.regionId === undefined);
        if (groupGone && !groupRemoved) fail("A group may disappear only through an explicit removal.");
        for (const r of g.regions) {
          if (!now.has(r.id) && !groupRemoved && !rev.removals.some((x) => x.regionId === r.id)) {
            fail("A region may disappear only through an explicit removal.");
          }
        }
      }
    }
    const known = captureDigests.get(rev.capture.captureId);
    if (known !== undefined && known !== rev.capture.rasterDigest) fail("A capture id cannot name two different rasters.");
    captureDigests.set(rev.capture.captureId, rev.capture.rasterDigest);
  });
  return { revisions };
}

export function pageHead(history: PageHistory): PageHead {
  const last = history.revisions[history.revisions.length - 1]!;
  return { revision: last.revision, revisionHash: last.revisionHash };
}

const latest = (history: PageHistory): PageRevision => history.revisions[history.revisions.length - 1]!;

// ---------------------------------------------------------------- Research edits (autosave)

export function createPage(input: { pageId: string; sourceId: string; capture: PageCaptureRef; savedAt: string }): PageHistory {
  const first = seal({ schema: PAGE_REVISION_SCHEMA, pageId: input.pageId, sourceId: input.sourceId, revision: 1,
    parentRevision: null, parentHash: null, capture: clone(input.capture), groups: [], removals: [], savedAt: input.savedAt });
  return readPageHistory({ revisions: [first] });
}

export type PageEdit =
  | { kind: "add_group"; groupId: string; name: string; region?: PageRegion }
  | { kind: "rename_group"; groupId: string; name: string }
  | { kind: "reorder_groups"; order: string[] }
  | { kind: "add_region"; groupId: string; region: PageRegion }
  | { kind: "set_region_shape"; groupId: string; regionId: string; shape: "lines" | "box" }
  | { kind: "remove_region"; groupId: string; regionId: string }
  | { kind: "remove_group"; groupId: string };

export type PageSaveFailure = "stale_head" | "invalid_edit" | "unknown_target" | "cancelled" | "capture_conflict"
  | "capture_unchanged" | "invalid_review" | "unresolved_regions";
export type PageSaveResult =
  | { ok: true; history: PageHistory; revision: PageRevision }
  | { ok: false; reason: PageSaveFailure; history: PageHistory; unresolvedRegionIds?: string[] };

const refuse = (history: PageHistory, reason: PageSaveFailure, extra: { unresolvedRegionIds?: string[] } = {}): PageSaveResult =>
  ({ ok: false, reason, history, ...extra });

function appendRevision(history: PageHistory, base: PageRevision, change: Partial<Pick<PageRevision, "groups" | "removals" | "capture">>,
  savedAt: string): PageSaveResult {
  const next = seal({ schema: PAGE_REVISION_SCHEMA, pageId: base.pageId, sourceId: base.sourceId, revision: base.revision + 1,
    parentRevision: base.revision, parentHash: base.revisionHash, capture: change.capture ?? clone(base.capture),
    groups: change.groups ?? clone(base.groups), removals: change.removals ?? [], savedAt });
  try {
    const nextHistory = readPageHistory({ revisions: [...history.revisions, next] });
    return { ok: true, history: nextHistory, revision: next };
  } catch (error) {
    if (error instanceof PageRevisionError) return refuse(history, "invalid_edit");
    throw error;
  }
}

/**
 * One committed Research edit saves one complete revision. `expected` is the head the editor saw;
 * if Research moved on, nothing is written (the previous history is returned unchanged).
 */
export function applyPageEdit(history: PageHistory, expected: PageHead, edit: PageEdit, savedAt: string): PageSaveResult {
  const base = latest(history);
  if (expected.revision !== base.revision || expected.revisionHash !== base.revisionHash) return refuse(history, "stale_head");
  const groups = clone(base.groups);
  const removals: PageRemoval[] = [];
  const group = "groupId" in edit ? groups.find((g) => g.id === edit.groupId) : undefined;
  switch (edit.kind) {
    case "add_group":
      groups.push({ id: edit.groupId, name: edit.name, regions: edit.region ? [clone(edit.region)] : [] });
      break;
    case "rename_group":
      if (!group) return refuse(history, "unknown_target");
      group.name = edit.name;
      break;
    case "reorder_groups": {
      const byId = new Map(groups.map((g) => [g.id, g]));
      if (edit.order.length !== groups.length || new Set(edit.order).size !== groups.length || !edit.order.every((id) => byId.has(id))) {
        return refuse(history, "invalid_edit");
      }
      groups.splice(0, groups.length, ...edit.order.map((id) => byId.get(id)!));
      break;
    }
    case "add_region":
      if (!group) return refuse(history, "unknown_target");
      group.regions.push(clone(edit.region));
      break;
    case "set_region_shape": {
      const region = group?.regions.find((r) => r.id === edit.regionId);
      if (!region) return refuse(history, "unknown_target");
      if (region.kind === "box" && edit.shape !== "box") return refuse(history, "invalid_edit");
      region.shape = edit.shape;
      break;
    }
    case "remove_region": {
      const index = group?.regions.findIndex((r) => r.id === edit.regionId) ?? -1;
      if (!group || index < 0) return refuse(history, "unknown_target");
      group.regions.splice(index, 1);
      removals.push({ groupId: group.id, regionId: edit.regionId, reason: "author" });
      break;
    }
    case "remove_group":
      if (!group) return refuse(history, "unknown_target");
      groups.splice(groups.indexOf(group), 1);
      removals.push({ groupId: group.id, reason: "author" });
      break;
  }
  return appendRevision(history, base, { groups, removals }, savedAt);
}

// ---------------------------------------------------------------- reviewed refresh

export type RegionOutcome =
  | { regionId: string; outcome: "carried_over" | "remapped"; box: PageRect; lineBoxes?: PageRect[]; evidenceId?: string }
  | { regionId: string; outcome: "missing" | "ambiguous" };
/** What the review pane showed: a new capture and how every saved region fared on it. */
export interface RefreshReview { baseHead: PageHead; capture: PageCaptureRef; regions: RegionOutcome[] }
export type RefreshDecision = { regionId: string; decision: "remove" } | { regionId: string; decision: "redraw"; box: PageRect };
export interface RefreshCommit {
  action: "save" | "cancel";
  /** Head the author confirmed against. */
  expected: PageHead;
  /** Raster digest the author confirmed; must equal the reviewed capture's digest. */
  captureRasterDigest: string;
  decisions: RefreshDecision[];
}

/**
 * Commit a reviewed refresh atomically: new capture reference, remapped geometry and decisions land
 * in one new revision or not at all. Cancel, a moved head, a conflicting capture/hash or an undecided
 * missing region returns the previous history untouched. Ambiguous remaps never auto-resolve.
 */
export function commitRefresh(history: PageHistory, review: RefreshReview, commit: RefreshCommit, savedAt: string): PageSaveResult {
  const base = latest(history);
  if (commit.action === "cancel") return refuse(history, "cancelled");
  if (commit.expected.revision !== base.revision || commit.expected.revisionHash !== base.revisionHash ||
      review.baseHead.revision !== base.revision || review.baseHead.revisionHash !== base.revisionHash) {
    return refuse(history, "stale_head");
  }
  const priorDigest = history.revisions.find((r) => r.capture.captureId === review.capture.captureId)?.capture.rasterDigest;
  if (commit.captureRasterDigest !== review.capture.rasterDigest ||
      (priorDigest !== undefined && priorDigest !== review.capture.rasterDigest)) return refuse(history, "capture_conflict");
  if (review.capture.captureId === base.capture.captureId) return refuse(history, "capture_unchanged");

  const saved = base.groups.flatMap((g) => g.regions.map((r) => r.id));
  const outcomes = new Map(review.regions.map((o) => [o.regionId, o]));
  if (outcomes.size !== review.regions.length || outcomes.size !== saved.length || !saved.every((id) => outcomes.has(id))) {
    return refuse(history, "invalid_review");
  }
  const decisions = new Map(commit.decisions.map((d) => [d.regionId, d]));
  const unresolved = saved.filter((id) => {
    const o = outcomes.get(id)!;
    return (o.outcome === "missing" || o.outcome === "ambiguous") && !decisions.has(id);
  });
  if (unresolved.length > 0) return refuse(history, "unresolved_regions", { unresolvedRegionIds: unresolved });
  if (commit.decisions.some((d) => !decisions.has(d.regionId) || decisions.size !== commit.decisions.length ||
      !["missing", "ambiguous"].includes(outcomes.get(d.regionId)?.outcome ?? ""))) return refuse(history, "invalid_review");

  const removals: PageRemoval[] = [];
  try {
    const groups: PageGroup[] = [];
    for (const g of base.groups) {
      const regions: PageRegion[] = [];
      for (const r of g.regions) {
        const o = outcomes.get(r.id)!;
        if (o.outcome === "carried_over" || o.outcome === "remapped") {
          const next: PageRegion = { ...clone(r), box: { ...o.box },
            remap: { fromRevision: base.revision, fromRegionId: r.id, outcome: o.outcome,
              ...(o.evidenceId === undefined ? {} : { evidenceId: o.evidenceId }) } };
          if (r.kind === "text") {
            const lines = o.lineBoxes ?? r.lineBoxes;
            if (lines) next.lineBoxes = lines.map((b) => ({ ...b }));
          }
          regions.push(next);
          continue;
        }
        const d = decisions.get(r.id)!;
        if (d.decision === "redraw") {
          // A redrawn region is a manual box with the same stable id, no longer tied to words.
          regions.push({ id: r.id, kind: "box", shape: "box", box: { ...d.box } });
        } else {
          removals.push({ groupId: g.id, regionId: r.id, reason: "missing_on_capture" });
        }
      }
      if (regions.length === 0 && g.regions.length > 0) removals.push({ groupId: g.id, reason: "missing_on_capture" });
      else groups.push({ id: g.id, name: g.name, regions });
    }
    return appendRevision(history, base, { groups, removals, capture: clone(review.capture) }, savedAt);
  } catch (error) {
    if (error instanceof PageRevisionError) return refuse(history, "invalid_review");
    throw error;
  }
}

// ---------------------------------------------------------------- Timeline placement pins

export function resolvePinnedRevision(history: PageHistory, pin: PagePlacementPin): PageRevision | undefined {
  const rev = history.revisions[pin.revision - 1];
  return rev && rev.pageId === pin.pageId && rev.revisionHash === pin.revisionHash ? rev : undefined;
}

/** A new placement pins the latest saved revision. Cued groups must exist in it. */
export function pinNewPlacement(history: PageHistory, input: { placementId: string; cuedGroupIds?: string[] }): PagePlacementPin {
  const rev = latest(history);
  const cued = input.cuedGroupIds ?? [];
  if (!isId(input.placementId) || !cued.every((id) => rev.groups.some((g) => g.id === id))) {
    return fail("A new placement can cue only groups present in the latest revision.");
  }
  return { schema: PAGE_PLACEMENT_PIN_SCHEMA, placementId: input.placementId, pageId: rev.pageId,
    revision: rev.revision, revisionHash: rev.revisionHash, captureId: rev.capture.captureId, cuedGroupIds: [...cued] };
}

export interface ExplicitApply {
  kind: "explicit_apply";
  /** Must name exactly the placement being changed. */
  placementId: string;
  toRevision: number;
  authorized: boolean;
  /** Required when the target revision belongs to a different capture. */
  comparedCapture?: boolean;
}
export type ApplyFailure = "not_authorized" | "placement_mismatch" | "unknown_revision" | "pinned_revision_missing"
  | "already_pinned" | "comparison_required" | "cued_group_missing";
export type ApplyResult = { ok: true; pin: PagePlacementPin } | { ok: false; reason: ApplyFailure; missingGroupIds?: string[] };

/**
 * Change one existing placement. Nothing else changes a pin: saving revisions, refreshing or adding
 * new placements never touches existing pins, so untouched placements and old Builds keep theirs.
 */
export function applyRevisionToPlacement(history: PageHistory, pin: PagePlacementPin, apply: ExplicitApply): ApplyResult {
  if (apply.kind !== "explicit_apply" || apply.authorized !== true) return { ok: false, reason: "not_authorized" };
  if (apply.placementId !== pin.placementId) return { ok: false, reason: "placement_mismatch" };
  const current = resolvePinnedRevision(history, pin);
  if (!current) return { ok: false, reason: "pinned_revision_missing" };
  const target = history.revisions[apply.toRevision - 1];
  if (!target) return { ok: false, reason: "unknown_revision" };
  if (target.revision === pin.revision) return { ok: false, reason: "already_pinned" };
  if (target.capture.captureId !== current.capture.captureId && apply.comparedCapture !== true) {
    return { ok: false, reason: "comparison_required" };
  }
  const missingGroupIds = pin.cuedGroupIds.filter((id) => !target.groups.some((g) => g.id === id));
  if (missingGroupIds.length > 0) return { ok: false, reason: "cued_group_missing", missingGroupIds };
  return { ok: true, pin: { ...pin, revision: target.revision, revisionHash: target.revisionHash,
    captureId: target.capture.captureId, cuedGroupIds: [...pin.cuedGroupIds] } };
}

export function readPagePlacementPin(value: unknown): PagePlacementPin {
  if (!record(value)) return fail("A placement pin must be an object.");
  if (value.schema !== PAGE_PLACEMENT_PIN_SCHEMA) {
    throw new PageRevisionError("unsupported_schema", `Unsupported placement pin schema: ${String(value.schema)}.`);
  }
  if (!isId(value.placementId) || !isId(value.pageId) || !posInt(value.revision) || typeof value.revisionHash !== "string" ||
      !DIGEST.test(value.revisionHash) || !isId(value.captureId) || !Array.isArray(value.cuedGroupIds) ||
      !value.cuedGroupIds.every(isId) || new Set(value.cuedGroupIds).size !== value.cuedGroupIds.length) {
    return fail("A placement pin has missing or invalid fields.");
  }
  return { schema: PAGE_PLACEMENT_PIN_SCHEMA, placementId: value.placementId, pageId: value.pageId, revision: value.revision,
    revisionHash: value.revisionHash, captureId: value.captureId, cuedGroupIds: [...value.cuedGroupIds] };
}

export type StoredPlacementPage =
  | { kind: "legacy"; placement: unknown }
  | { kind: "pinned"; pin: PagePlacementPin };

/**
 * Old placements carry no `pagePin`. They load unchanged as `legacy` (the same object, never
 * rewritten or migrated here). A present pin must be valid; an unknown pin schema is refused.
 */
export function classifyStoredPlacement(placement: unknown): StoredPlacementPage {
  if (!record(placement) || placement.pagePin === undefined) return { kind: "legacy", placement };
  return { kind: "pinned", pin: readPagePlacementPin(placement.pagePin) };
}
