import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";
import {
  applyPageEdit, applyRevisionToPlacement, commitRefresh, pageHead, pageLinesFromSpotlightConfirmation, pageRevisionHash,
  pinNewPlacement, readPageHistory, readPagePlacementPin, readPageRevision, refreshConfirmationDigest,
  resolvePinnedRevision, type PageHistory, type RefreshCommit, type RefreshReview,
} from "../src/page-revision.js";
import { buildBaseHistory, ids } from "./page-revision-scenario.js";

const T = "2026-12-02T09:00:00.000Z";

function refreshFixture() {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/page-revision/normal-refresh.json", import.meta.url), "utf8")) as {
    history: PageHistory; review: RefreshReview; commit: RefreshCommit;
  };
  return { ...fixture, history: readPageHistory(fixture.history) };
}

function expectRefreshRefused(history: PageHistory, review: RefreshReview, commit: RefreshCommit) {
  const result = commitRefresh(history, review, commit, T);
  expect(result.ok).toBe(false);
  expect(result.history).toBe(history);
}

function swappedConfirmation(blankDecision: boolean) {
  const { history, review, commit } = refreshFixture();
  const qualification = review.regions.find((region) => region.regionId === ids.rQual);
  if (!qualification || !("confirmation" in qualification)) throw new Error("Fixture needs the Qualification confirmation");
  const swapped = { ...review, regions: review.regions.map((region) => {
    if (region.regionId !== ids.rRevenueText || !("confirmation" in region)) return region;
    return { ...region, confirmation: { ...qualification.confirmation,
      remapDecisionId: blankDecision ? "" : qualification.confirmation.remapDecisionId } };
  }) };
  expectRefreshRefused(history, swapped, { ...commit,
    confirmationDigest: refreshConfirmationDigest(swapped, commit.decisions) });
}

// Finding 1: a trusted accept_remap must link this old region to this new confirmation.
it("S-1 refuses Qualification's confirmation under Revenue's ID with a blank decision", () => {
  swappedConfirmation(true);
});

// Finding 1: a nonempty decision for a different region is still not this region's decision.
it("A1-1 refuses Qualification's actual confirmation and decision under Revenue's ID", () => {
  swappedConfirmation(false);
});

// Finding 2: the typed boundary accepts the real SpotlightEvidenceService.confirm return without a cast.
// Compile a virtual consumer so the deliberately red type assertion does not break the package's
// own typecheck. The compiler resolves both real source modules, not a reconstructed interface.
it("S-2 assigns the service's actual confirm result to a found refresh outcome without a cast", () => {
  const virtual = fileURLToPath(new URL("./page-revision-adversary-conformance.mts", import.meta.url));
  const source = `
    import { SpotlightEvidenceService } from "../../spotlight-evidence/src/index.js";
    import type { RegionOutcome } from "../src/page-revision.js";
    const service = new SpotlightEvidenceService();
    const confirmation = service.confirm({
      proposalId: "00000000-0000-4000-8000-000000004111",
      actorId: "editor-1", actorKind: "editor",
      authorizationDigest: "sha256:" + "c".repeat(64), expectedBindingSequence: 0,
    });
    export const outcome: RegionOutcome = {
      regionId: "00000000-0000-4000-8000-000000000200",
      outcome: "carried_over", confirmation,
    };
  `;
  const options: ts.CompilerOptions = {
    noEmit: true, strict: true, exactOptionalPropertyTypes: true, skipLibCheck: true,
    target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.NodeNext, types: ["node"],
  };
  const host = ts.createCompilerHost(options);
  const readSource = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) =>
    name === virtual ? ts.createSourceFile(name, source, languageVersion, true)
      : readSource(name, languageVersion, onError, shouldCreateNewSourceFile);
  const program = ts.createProgram([virtual], options, host);
  const probe = program.getSourceFile(virtual);
  if (!probe) throw new Error("Compiler did not load the consumer probe");
  const diagnostics = program.getSemanticDiagnostics(probe).map((d) =>
    ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  expect(diagnostics).toEqual([]);
}, 30_000);

// Finding 3: Research persistence must atomically condition the append on its stored head.
it("S-3 requires atomic conditional persistence and preserves the first writer's revision 9 pin", () => {
  const base = buildBaseHistory();
  const expected = pageHead(base);
  const first = applyPageEdit(base, expected, { kind: "rename_group", groupId: ids.revenue, name: "First writer" }, T);
  const second = applyPageEdit(base, expected, { kind: "rename_group", groupId: ids.qualification, name: "Second writer" }, T);
  if (!first.ok || !second.ok) throw new Error("Both edits from revision 8 must be valid proposals");
  expect(first.revision.revision).toBe(9);
  expect(second.revision.revision).toBe(9);
  expect(first.revision.revisionHash).not.toBe(second.revision.revisionHash);
  const firstPin = pinNewPlacement(first.history, { placementId: ids.placementA });
  // An unconditional replacement strands the first writer's committed pin.
  expect(resolvePinnedRevision(second.history, firstPin)).toBeUndefined();

  // Reference consumer: compare and publish in one synchronous operation on the stored head.
  let stored = base;
  function conditionalAppend(candidate: PageHistory) {
    const next = candidate.revisions.at(-1)!;
    const head = pageHead(stored);
    if (next.parentRevision !== head.revision || next.parentHash !== head.revisionHash) return false;
    stored = candidate;
    return true;
  }
  expect(conditionalAppend(first.history)).toBe(true);
  expect(conditionalAppend(second.history)).toBe(false);
  expect(stored).toBe(first.history);
  expect(resolvePinnedRevision(stored, firstPin)).toBe(first.revision);

  // The pure contract has no storage implementation; its normative consumer contract must require
  // the above comparison and append to be one atomic operation, not merely an advisory head check.
  const contract = readFileSync(new URL("../PAGE-REVISIONS.md", import.meta.url), "utf8");
  expect(contract).toMatch(/atomic[\s\S]{0,120}(?:compare.and.swap|conditional append)|(?:compare.and.swap|conditional append)[\s\S]{0,120}atomic/iu);
  expect(contract).toMatch(/stored head/iu);
});

// Finding 4: approval must cover the cues the author saw, not just revision and version.
it("S-4 rejects an old approval after the missing cue is removed without advancing its version", () => {
  const base = buildBaseHistory();
  const dropped = applyPageEdit(base, pageHead(base), { kind: "remove_group", groupId: ids.topComment }, T);
  if (!dropped.ok) throw new Error(dropped.reason);
  const pin = pinNewPlacement(base, { placementId: ids.placementA, cuedGroupIds: [ids.topComment] });
  const approval = { kind: "explicit_apply" as const, placementId: pin.placementId, authorized: true,
    expectedPin: { ...pin }, toRevision: dropped.revision.revision };
  expect(applyRevisionToPlacement(dropped.history, pin, approval)).toMatchObject({ ok: false, reason: "cued_group_missing" });
  const uncued = { ...pin, cuedGroupIds: [] };
  expect(applyRevisionToPlacement(dropped.history, uncued, approval)).toMatchObject({ ok: false, reason: "stale_pin" });
});

// Finding 4: cue addition at the same placement version also invalidates the old approval.
it("A1-2 rejects an old approval after adding a cue that exists in the target", () => {
  const history = buildBaseHistory();
  const pin = pinNewPlacement(history, { placementId: ids.placementA });
  const approval = { kind: "explicit_apply" as const, placementId: pin.placementId, authorized: true,
    expectedPin: { ...pin }, toRevision: 7 };
  const cued = { ...pin, cuedGroupIds: [ids.revenue] };
  expect(applyRevisionToPlacement(history, cued, approval)).toMatchObject({ ok: false, reason: "stale_pin" });
});

// Finding 5: malformed serialized expected head must refuse, preserving the identical history.
it("S-5 refuses a serialized commit with expected null without throwing", () => {
  const { history, review, commit } = refreshFixture();
  const malformed = JSON.parse(JSON.stringify({ ...commit, expected: null })) as RefreshCommit;
  expectRefreshRefused(history, review, malformed);
});

// Finding 5: the other nested head must be checked before dereferencing.
it("A1-3 refuses a serialized review with baseHead null without throwing", () => {
  const { history, review, commit } = refreshFixture();
  const malformed = JSON.parse(JSON.stringify({ ...review, baseHead: null })) as RefreshReview;
  expectRefreshRefused(history, malformed, commit);
});

// Finding 5: a malformed reviewed capture must not throw.
it("A1-4 refuses a serialized review with capture null without throwing", () => {
  const { history, review, commit } = refreshFixture();
  const malformed = JSON.parse(JSON.stringify({ ...review, capture: null })) as RefreshReview;
  expectRefreshRefused(history, malformed, commit);
});

// Finding 5: the corresponding confirmed capture must be validated before comparison.
it("A1-5 refuses a serialized commit with capture null without throwing", () => {
  const { history, review, commit } = refreshFixture();
  const malformed = JSON.parse(JSON.stringify({ ...commit, capture: null })) as RefreshCommit;
  expectRefreshRefused(history, review, malformed);
});

// Finding 6: a stored cue must name a group in the exact revision the pin resolves.
it("S-6 refuses a stored pin cue naming the capture UUID rather than a group", () => {
  const history = buildBaseHistory();
  const pin = pinNewPlacement(history, { placementId: ids.placementA });
  const stored = readPagePlacementPin({ ...pin, cuedGroupIds: [pin.captureId] });
  expect(resolvePinnedRevision(history, stored)).toBeUndefined();
});

// Finding 7: the safe-integer limit is readable but cannot be incremented.
it("S-7 refuses apply at Number.MAX_SAFE_INTEGER instead of producing an unreadable pin", () => {
  const history = buildBaseHistory();
  const pin = readPagePlacementPin({ ...pinNewPlacement(history, { placementId: ids.placementA }),
    placementVersion: Number.MAX_SAFE_INTEGER });
  const approval = { kind: "explicit_apply" as const, placementId: pin.placementId, authorized: true,
    expectedPin: { ...pin }, toRevision: 7 };
  expect(applyRevisionToPlacement(history, pin, approval).ok).toBe(false);
});

// Finding 8: independent coverage of the existing adapter height guard; already green on main.
// This is a normal regression, not an expected failure: removing the guard must turn it red.
it("S-8 refuses a confirmation whose only changed field is raster height", () => {
  const { history, review, commit } = refreshFixture();
  const changed = { ...review, regions: review.regions.map((region) => {
    if (region.regionId !== ids.rRevenueText || !("confirmation" in region)) return region;
    const confirmation = { ...region.confirmation, raster: {
      ...region.confirmation.raster, height: region.confirmation.raster.height + 1,
    } };
    expect(pageLinesFromSpotlightConfirmation(region.confirmation, review.capture)).toBeDefined();
    expect(pageLinesFromSpotlightConfirmation(confirmation, review.capture)).toBeUndefined();
    return { ...region, confirmation };
  }) };
  expectRefreshRefused(history, changed, { ...commit,
    confirmationDigest: refreshConfirmationDigest(changed, commit.decisions) });
});

// PAGE-REVISIONS.md, Autosave: the head the editor saw is required; finding 5's malformed-head neighbor.
it("A3-1 refuses a serialized autosave with a null expected head", () => {
  const history = buildBaseHistory();
  const expected = JSON.parse("null") as ReturnType<typeof pageHead>;
  const result = applyPageEdit(history, expected, { kind: "rename_group", groupId: ids.revenue, name: "Changed" }, T);
  expect(result.ok).toBe(false);
  expect(result.history).toBe(history);
});

// PAGE-REVISIONS.md, Autosave: reorder is a committed edit of the complete ordered groups, not a malformed array.
it("A3-2 refuses a serialized reorder with a null order without losing the history", () => {
  const history = buildBaseHistory();
  const edit = JSON.parse('{"kind":"reorder_groups","order":null}') as Parameters<typeof applyPageEdit>[2];
  const result = applyPageEdit(history, pageHead(history), edit, T);
  expect(result.ok).toBe(false);
  expect(result.history).toBe(history);
});

// PAGE-REVISIONS.md, Existing placements: only an authorized explicit_apply can change a pin.
it("A3-3 refuses a serialized null apply envelope rather than throwing", () => {
  const history = buildBaseHistory();
  const pin = pinNewPlacement(history, { placementId: ids.placementA });
  const approval = JSON.parse("null") as Parameters<typeof applyRevisionToPlacement>[2];
  expect(applyRevisionToPlacement(history, pin, approval).ok).toBe(false);
});

// PAGE-REVISIONS.md, Versioning and Existing placements: revision is a numbered identity, not a coerced string.
it("A3-4 refuses an explicit apply with a string instead of a revision number", () => {
  const history = buildBaseHistory();
  const pin = pinNewPlacement(history, { placementId: ids.placementA });
  const approval = JSON.parse(JSON.stringify({ kind: "explicit_apply", authorized: true,
    placementId: pin.placementId, expectedPin: { ...pin }, toRevision: "7" })) as Parameters<typeof applyRevisionToPlacement>[2];
  expect(applyRevisionToPlacement(history, pin, approval).ok).toBe(false);
});

// PAGE-REVISIONS.md, Autosave: cue repair restores a removed group under its original id with valid geometry.
it("A5-1 refuses a serialized restore_group with a null group", () => {
  const history = buildBaseHistory();
  const edit = JSON.parse('{"kind":"restore_group","group":null}') as Parameters<typeof applyPageEdit>[2];
  const result = applyPageEdit(history, pageHead(history), edit, T);
  expect(result.ok).toBe(false);
  expect(result.history).toBe(history);
});

// PAGE-REVISIONS.md, Autosave: move into a new group is one committed edit, not a null destination.
it("A5-2 refuses a serialized move_region with a null newGroup", () => {
  const history = buildBaseHistory();
  const edit = JSON.parse(JSON.stringify({ kind: "move_region", groupId: ids.revenue,
    regionId: ids.rRevenueBox, newGroup: null })) as Parameters<typeof applyPageEdit>[2];
  const result = applyPageEdit(history, pageHead(history), edit, T);
  expect(result.ok).toBe(false);
  expect(result.history).toBe(history);
});

// PAGE-REVISIONS.md, Autosave and One box: restored geometry must be valid on the current capture.
it("A5-3 refuses a removed group's restore with a null region entry", () => {
  const base = buildBaseHistory();
  const removed = applyPageEdit(base, pageHead(base), { kind: "remove_group", groupId: ids.topComment }, T);
  if (!removed.ok) throw new Error(removed.reason);
  const edit = JSON.parse(JSON.stringify({ kind: "restore_group",
    group: { id: ids.topComment, name: "Restored", regions: [null] } })) as Parameters<typeof applyPageEdit>[2];
  const result = applyPageEdit(removed.history, pageHead(removed.history), edit, T);
  expect(result.ok).toBe(false);
  expect(result.history).toBe(removed.history);
});

// PAGE-REVISIONS.md, Versioning: a pin names a numbered revision, not a coercible string identity.
it("A5-4 does not resolve a serialized pin with a string revision", () => {
  const history = buildBaseHistory();
  const pin = pinNewPlacement(history, { placementId: ids.placementA });
  const malformed = JSON.parse(JSON.stringify({ ...pin, revision: String(pin.revision) })) as typeof pin;
  expect(resolvePinnedRevision(history, malformed)).toBe(undefined);
});

// PAGE-REVISIONS.md, Versioning: an unknown schema is refused, never read as v1.
it("A5-5 does not apply a revision to a pin with an unknown schema", () => {
  const history = buildBaseHistory();
  const pin = pinNewPlacement(history, { placementId: ids.placementA });
  const malformed = JSON.parse(JSON.stringify({ ...pin, schema: "vera.page-placement-pin.v2" })) as typeof pin;
  const approval = { kind: "explicit_apply" as const, placementId: pin.placementId, authorized: true,
    expectedPin: { ...pin }, toRevision: 7 };
  expect(applyRevisionToPlacement(history, malformed, approval).ok).toBe(false);
});

// PAGE-REVISIONS.md, Reviewed refresh: removing the last region keeps the empty group and its cue identity.
it("A7-1 refuses a stored capture change that deletes a group instead of retaining it empty", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const forged = structuredClone(refreshed.history);
  const next = forged.revisions[forged.revisions.length - 1]!;
  next.groups = next.groups.filter((g) => g.id !== ids.topComment);
  next.removals = next.removals.filter((r) => r.groupId !== ids.topComment);
  next.removals.push({ groupId: ids.topComment, reason: "author" });
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageHistory(forged)).toThrow();
});

// PAGE-REVISIONS.md, Reviewed refresh: accept, remove or redraw each saved region; move_region is a separate autosave.
it("A7-2 refuses a stored refresh that silently moves confirmed text to a different group", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const forged = structuredClone(refreshed.history);
  const next = forged.revisions[forged.revisions.length - 1]!;
  const from = next.groups.find((g) => g.id === ids.revenue)!;
  const to = next.groups.find((g) => g.id === ids.qualification)!;
  const region = from.regions.find((r) => r.id === ids.rRevenueText)!;
  from.regions = from.regions.filter((r) => r.id !== region.id);
  to.regions.push(region);
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageHistory(forged)).toThrow();
});

// PAGE-REVISIONS.md, Reviewed refresh: the adapter requires the exact new raster; malformed evidence is refused without throwing.
it("A7-3 refuses a null serialized capture at the confirmation adapter", () => {
  const { review } = refreshFixture();
  const found = review.regions.find((r) => r.regionId === ids.rRevenueText);
  if (!found || !("confirmation" in found)) throw new Error("Fixture needs a confirmed text region");
  const malformed = JSON.parse("null") as typeof review.capture;
  expect(pageLinesFromSpotlightConfirmation(found.confirmation, malformed)).toBeUndefined();
});

// PAGE-REVISIONS.md, Reviewed refresh: text without a saved confirmation binding cannot be accepted on a new capture.
it("A9-1 refuses stored refresh provenance when the parent text lost its confirmation binding", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const original = history.revisions.at(-1)!.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === ids.rRevenueText)!;
  const edited = applyPageEdit(history, pageHead(history), { kind: "set_region_geometry", groupId: ids.revenue,
    regionId: original.id, lineBoxes: original.lineBoxes! }, T);
  if (!edited.ok) throw new Error(edited.reason);
  const unbound = edited.revision.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === original.id)!;
  expect(unbound.confirmationId).toBeUndefined();
  expect(unbound.remap).toBeUndefined();
  const next = structuredClone(refreshed.revision);
  next.revision = edited.revision.revision + 1;
  next.parentRevision = edited.revision.revision;
  next.parentHash = edited.revision.revisionHash;
  for (const region of next.groups.flatMap((g) => g.regions)) {
    if (region.remap) region.remap.fromRevision = edited.revision.revision;
  }
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageHistory({ revisions: [...edited.history.revisions, next] })).toThrow();
});

// PAGE-REVISIONS.md, Autosave and Reviewed refresh: rename is a separate committed edit, not an accept/remove/redraw decision.
it("A9-2 refuses a stored capture change that silently renames a group", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const forged = structuredClone(refreshed.history);
  const next = forged.revisions.at(-1)!;
  next.groups.find((g) => g.id === ids.revenue)!.name = "Unapproved group name";
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageHistory(forged)).toThrow();
});

// PAGE-REVISIONS.md, Autosave and Reviewed refresh: reorder is a separate committed edit; refresh decisions concern regions.
it("A9-3 refuses a stored capture change that silently reorders groups", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const forged = structuredClone(refreshed.history);
  const next = forged.revisions.at(-1)!;
  next.groups.reverse();
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageHistory(forged)).toThrow();
});

// PAGE-REVISIONS.md, Reviewed refresh: the marker's evidenceId is the exact NEW raster's confirmation recordId.
it("A11-1 refuses a stored refresh marker that reuses the old raster confirmation id", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const old = history.revisions.at(-1)!.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === ids.rRevenueText)!;
  const forged = structuredClone(refreshed.history);
  const next = forged.revisions.at(-1)!;
  const region = next.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === old.id)!;
  expect(old.confirmationId).toBeDefined();
  expect(region.remap!.evidenceId).not.toBe(old.confirmationId);
  region.remap!.evidenceId = old.confirmationId!;
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageHistory(forged)).toThrow();
});

// PAGE-REVISIONS.md, Carried-over markers: drawn boxes carry none; the single revision reader validates stored geometry.
it("A11-2 refuses a standalone stored drawn box bearing a text remap marker", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const next = structuredClone(refreshed.revision);
  const region = next.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === ids.rRevenueBox)!;
  expect(region.kind).toBe("box");
  region.remap = { fromRevision: history.revisions.at(-1)!.revision, fromRegionId: region.id,
    outcome: "remapped", evidenceId: ids.evidence };
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageRevision(next)).toThrow();
});

// PAGE-REVISIONS.md, Autosave and Reviewed refresh: a shape change is a separate edit; accept replaces lines, word range and derived box.
it("A11-3 refuses a stored refresh that silently changes the accepted text's active shape", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const old = history.revisions.at(-1)!.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === ids.rRevenueText)!;
  const forged = structuredClone(refreshed.history);
  const next = forged.revisions.at(-1)!;
  const region = next.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === old.id)!;
  expect(region.shape).toBe(old.shape);
  region.shape = old.shape === "lines" ? "box" : "lines";
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageHistory(forged)).toThrow();
});

// page-revision.test.ts, "refuses malformed autosave envelopes": null is not a valid supplied region in an add_group edit.
it("A11-4 refuses a serialized add_group with a null region rather than saving an empty group", () => {
  const history = buildBaseHistory();
  const edit = JSON.parse(JSON.stringify({ kind: "add_group", groupId: ids.cap3,
    name: "Malformed selection", region: null })) as Parameters<typeof applyPageEdit>[2];
  const result = applyPageEdit(history, pageHead(history), edit, T);
  expect(result.ok).toBe(false);
  expect(result.history).toBe(history);
});

// PAGE-REVISIONS.md, Reviewed refresh: changing text geometry drops the old binding; a supplied confirmation must be newly verified.
it("A13-1 refuses reuse of a confirmation id for different line geometry on the same capture", () => {
  const history = buildBaseHistory();
  const old = history.revisions.at(-1)!.groups[0]!.regions[0]!;
  expect(old.confirmationId).toBeDefined();
  const lines = old.lineBoxes!.map((line) => ({ ...line, y: line.y + 10 }));
  const result = applyPageEdit(history, pageHead(history), { kind: "set_region_geometry",
    groupId: ids.revenue, regionId: old.id, lineBoxes: lines, confirmationId: old.confirmationId! }, T);
  expect(result.ok).toBe(false);
  expect(result.history).toBe(history);
});

// PAGE-REVISIONS.md, Carried-over markers: the marker names the same region id; later same-capture edits retain that marker.
it("A13-2 refuses a standalone revision with a remap marker naming a different region", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const next = structuredClone(refreshed.revision);
  const region = next.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === ids.rRevenueText)!;
  expect(region.remap!.fromRegionId).toBe(region.id);
  region.remap!.fromRegionId = ids.rQual;
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageRevision(next)).toThrow();
});

// PAGE-REVISIONS.md, Versioning and Carried-over markers: a remap originates from an earlier revision, never its own or a future revision.
it("A13-3 refuses a standalone revision with a remap marker pointing at itself", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const next = structuredClone(refreshed.revision);
  const region = next.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === ids.rRevenueText)!;
  expect(region.remap!.fromRevision).toBe(next.parentRevision);
  region.remap!.fromRevision = next.revision;
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageRevision(next)).toThrow();
});

// page-revision.test.ts, "region edits refuse geometry that does not fit the region's kind" and "refuses malformed autosave envelopes".
it("A13-4 refuses a supplied null word range rather than silently clearing it in a geometry edit", () => {
  const history = buildBaseHistory();
  const old = history.revisions.at(-1)!.groups[0]!.regions[0]!;
  expect(old.wordRange).toBeDefined();
  const edit = JSON.parse(JSON.stringify({ kind: "set_region_geometry", groupId: ids.revenue,
    regionId: old.id, lineBoxes: old.lineBoxes, wordRange: null })) as Parameters<typeof applyPageEdit>[2];
  const result = applyPageEdit(history, pageHead(history), edit, T);
  expect(result.ok).toBe(false);
  expect(result.history).toBe(history);
});

// page-revision.test.ts, "move_region refuses an index outside the target group": a supplied index must be a valid integer.
it("A13-5 refuses a supplied null move index instead of silently appending the region", () => {
  const history = buildBaseHistory();
  const edit = JSON.parse(JSON.stringify({ kind: "move_region", groupId: ids.revenue,
    regionId: ids.rRevenueBox, toGroupId: ids.qualification, index: null })) as Parameters<typeof applyPageEdit>[2];
  const result = applyPageEdit(history, pageHead(history), edit, T);
  expect(result.ok).toBe(false);
  expect(result.history).toBe(history);
});

// Finding 1 and PAGE-REVISIONS.md, Reviewed refresh: the accept_remap must link this region's old binding to its exact new confirmation.
it("A15-1 refuses a stored refresh sharing a new confirmation between distinct old confirmation bindings", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const old = history.revisions.at(-1)!;
  const oldRevenue = old.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === ids.rRevenueText)!;
  const oldQual = old.groups.find((g) => g.id === ids.qualification)!.regions.find((r) => r.id === ids.rQual)!;
  expect(oldRevenue.confirmationId).toBeDefined();
  expect(oldQual.confirmationId).toBeDefined();
  expect(oldRevenue.confirmationId).not.toBe(oldQual.confirmationId);
  const forged = structuredClone(refreshed.history);
  const next = forged.revisions.at(-1)!;
  const revenue = next.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === ids.rRevenueText)!;
  const qual = next.groups.find((g) => g.id === ids.qualification)!.regions.find((r) => r.id === ids.rQual)!;
  expect(revenue.remap!.evidenceId).not.toBe(qual.remap!.evidenceId);
  qual.remap!.evidenceId = revenue.remap!.evidenceId;
  qual.lineBoxes = structuredClone(revenue.lineBoxes!);
  qual.box = structuredClone(revenue.box);
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageHistory(forged)).toThrow();
});

// Finding 1 and PAGE-REVISIONS.md, Reviewed refresh: each fresh confirmation is produced by accepting a remap of its parent confirmation.
it("A17-1 refuses cyclic confirmation ancestry when a refresh returns to an earlier raster", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const old = history.revisions.at(-1)!;
  const parent = refreshed.revision;
  const original = old.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === ids.rRevenueText)!;
  const carried = parent.groups.find((g) => g.id === ids.revenue)!.regions.find((r) => r.id === original.id)!;
  expect(original.confirmationId).toBeDefined();
  expect(carried.remap!.evidenceId).not.toBe(original.confirmationId);
  const next = structuredClone(parent);
  next.revision = parent.revision + 1;
  next.parentRevision = parent.revision;
  next.parentHash = parent.revisionHash;
  next.capture = structuredClone(old.capture);
  next.removals = parent.groups.flatMap((g) => g.regions.filter((r) => r.id !== original.id)
    .map((r) => ({ groupId: g.id, regionId: r.id, reason: "author" as const })));
  const returned = structuredClone(original);
  delete returned.confirmationId;
  returned.remap = { fromRevision: parent.revision, fromRegionId: original.id, outcome: "remapped",
    evidenceId: ids.evidence };
  next.groups = parent.groups.map((g) => ({ ...g, regions: g.id === ids.revenue ? [returned] : [] }));
  next.revisionHash = pageRevisionHash(next);
  // A return to the same immutable raster with a fresh confirmation is structurally valid.
  expect(readPageHistory({ revisions: [...refreshed.history.revisions, next] }).revisions.length).toBe(next.revision);
  // Reusing the original confirmation instead creates A -> B -> A: neither record can precede the other.
  returned.remap.evidenceId = original.confirmationId!;
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageHistory({ revisions: [...refreshed.history.revisions, next] })).toThrow();
});

// PAGE-REVISIONS.md, Autosave and Reviewed refresh: move_region is an explicit edit; refresh decisions only accept, remove or redraw.
it("A19-1 refuses a stored refresh that silently reorders surviving regions within a group", () => {
  const { history, review, commit } = refreshFixture();
  const refreshed = commitRefresh(history, review, commit, T);
  if (!refreshed.ok) throw new Error(refreshed.reason);
  const forged = structuredClone(refreshed.history);
  const next = forged.revisions.at(-1)!;
  const revenue = next.groups.find((g) => g.id === ids.revenue)!;
  expect(revenue.regions.length).toBe(2);
  expect(revenue.regions[0]!.id).toBe(ids.rRevenueText);
  expect(revenue.regions[1]!.id).toBe(ids.rRevenueBox);
  revenue.regions.reverse();
  next.revisionHash = pageRevisionHash(next);
  expect(() => readPageHistory(forged)).toThrow();
});

// PAGE-REVISIONS.md, New placements; pinNewPlacement's optional cue list and the existing invalid-cue tests: supplied cues must be a distinct list of existing groups, not null.
it("A21-1 refuses a serialized new placement with null cues instead of silently creating an uncued pin", () => {
  const history = buildBaseHistory();
  expect(pinNewPlacement(history, { placementId: ids.placementA }).cuedGroupIds.length).toBe(0);
  expect(pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [] }).cuedGroupIds.length).toBe(0);
  expect(pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] }).cuedGroupIds[0]).toBe(ids.revenue);
  const malformed = JSON.parse(JSON.stringify({ placementId: ids.placementA, cuedGroupIds: null })) as Parameters<typeof pinNewPlacement>[1];
  expect(() => pinNewPlacement(history, malformed)).toThrow();
});

// PAGE-REVISIONS.md, Versioning: revisionHash is SHA-256 of key-sorted JSON of all other fields.
it("A23-1 refuses a stored revision with an unbound extra field and its original hash", () => {
  const original = buildBaseHistory().revisions[0]!;
  expect(readPageRevision(original).revisionHash).toBe(original.revisionHash);
  const changed = { ...original, unexpected: "not in the original hash" };
  expect(pageRevisionHash(changed)).not.toBe(original.revisionHash);
  expect(() => readPageRevision(changed)).toThrow();
});

// PAGE-REVISIONS.md, Versioning and Immutability: the hash binds the complete revision, including nested geometry.
it("A23-2 refuses a stored history with an unbound extra geometry field and its original hash", () => {
  const history = buildBaseHistory();
  const changed = structuredClone(history);
  const revision = changed.revisions.at(-1)!;
  expect(readPageHistory(history).revisions.at(-1)!.revisionHash).toBe(revision.revisionHash);
  const region = revision.groups[0]!.regions[0]!;
  region.box = Object.assign(region.box, { unexpected: 1 });
  expect(pageRevisionHash(revision)).not.toBe(revision.revisionHash);
  expect(() => readPageHistory(changed)).toThrow();
});

// Independent review of PR #1094: a saved v1 pin must survive the stronger refresh rules.
it("retains the original v1 normal-refresh history and revision 9 pin without rewriting hashes", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/page-revision/legacy-pinned-refresh.json", import.meta.url), "utf8")) as {
    history: PageHistory; pin: ReturnType<typeof pinNewPlacement>;
  };
  const history = readPageHistory(fixture.history);
  expect(history).toEqual(fixture.history);
  expect(resolvePinnedRevision(history, fixture.pin)).toEqual(fixture.history.revisions[8]);
});
