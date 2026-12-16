import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "vitest";
import * as page from "../src/page-revision.js";
import { ids } from "./page-revision-scenario.js";
import { commitWithEvidence, trustedEvidence } from "./fixtures/page-revision/trusted-refresh.js";

const T = "2026-12-02T09:00:00.000Z";
const fixture = () => JSON.parse(readFileSync(new URL("./fixtures/page-revision/normal-refresh.json", import.meta.url), "utf8")) as {
  history: page.PageHistory; review: page.RefreshReview; commit: page.RefreshCommit;
};

// Deterministic xorshift32; bounded random trees plus explicit adversarial JSON shapes.
function corpus(): unknown[] {
  let state = 0x5eeda109;
  const next = () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return state >>> 0;
  };
  const atoms: unknown[] = [null, true, false, "", "x", "9", 0, -1, 1.5,
    Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, 1e300, -1e300, ids.cap1,
    { toString: null, valueOf: null }, { toString: {}, valueOf: {} }];
  const generate = (depth: number): unknown => {
    const kind = next() % 4;
    if (!depth || kind < 2) return atoms[next() % atoms.length];
    if (kind === 2) return Array.from({ length: next() % 4 }, () => generate(depth - 1));
    return Object.fromEntries(Array.from({ length: next() % 4 }, (_, i) =>
      [["schema", "regionId", "toString", "valueOf", "extra"][next() % 5] ?? String(i), generate(depth - 1)]));
  };
  let nested: unknown = null;
  for (let i = 0; i < 6000; i++) nested = { next: nested };
  return [...atoms, [], {}, [null], [1, {}], { extra: [null, {}] }, nested,
    ...Array.from({ length: 48 }, () => generate(4))];
}

type Probe = { family: string; run: () => unknown; history?: unknown; mustRefuse?: boolean };

function probes(value: unknown): Probe[] {
  const { history, review, commit } = fixture();
  const head = page.pageHead(history);
  const rev = history.revisions[history.revisions.length - 1]!;
  const region = rev.groups[0]!.regions[0]!;
  const capture = rev.capture;
  const pin = page.pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
  const apply = { kind: "explicit_apply" as const, authorized: true, placementId: pin.placementId,
    expectedPin: { ...pin, cuedGroupIds: [...pin.cuedGroupIds] }, toRevision: 7, toRevisionHash: history.revisions[6]!.revisionHash };
  const edit = { kind: "rename_group" as const, groupId: ids.revenue, name: "New name" };
  const confirmation = review.regions.find((o) => "confirmation" in o);
  assert.ok(confirmation && "confirmation" in confirmation);
  const evidence = confirmation.confirmation;
  // The upstream confirmation type also permits manual geometry; this fixture is OCR.
  assert.ok(Array.isArray(evidence.geometry));
  const rectangles = evidence.geometry as readonly object[];
  // Casts only simulate the untyped JSON boundary; no casts in the S-2 typed conformance case.
  const h = value as page.PageHistory;
  const p = value as page.PagePlacementPin;
  const r = value as page.RefreshReview;
  const c = value as page.RefreshCommit;
  const tests: Probe[] = [
    { family: "revision-reader", run: () => page.readPageRevision(value), mustRefuse: true },
    { family: "revision-schema-coercion", run: () => page.readPageRevision({ ...rev, schema: value }), mustRefuse: value !== rev.schema },
    { family: "history-reader", run: () => page.readPageHistory(value), mustRefuse: true },
    { family: "history-revisions", run: () => page.readPageHistory({ revisions: value }), mustRefuse: true },
    { family: "pin-reader", run: () => page.readPagePlacementPin(value), mustRefuse: true },
    { family: "pin-schema-coercion", run: () => page.readPagePlacementPin({ ...pin, schema: value }), mustRefuse: value !== pin.schema },
    { family: "stored-placement", run: () => page.classifyStoredPlacement(value, ids.placementA) },
    { family: "stored-placement-pin", run: () => page.classifyStoredPlacement({ pagePin: value }, ids.placementA), mustRefuse: true },
    { family: "revision-hash", run: () => page.pageRevisionHash(value as page.PageRevision) },
    { family: "revision-hash-depth", run: () => page.pageRevisionHash({ ...rev, extra: value } as page.PageRevision) },
    { family: "line-boxes", run: () => page.oneBoxFromLines(value as page.PageRect[], capture) },
    { family: "line-capture", run: () => page.oneBoxFromLines(region.lineBoxes!, value as page.PageCaptureRef) },
    { family: "active-region", run: () => page.activeRegionBoxes(value as page.PageRegion) },
    { family: "active-lines", run: () => page.activeRegionBoxes({ ...region, lineBoxes: value as page.PageRect[] }) },
    { family: "page-head", run: () => page.pageHead(h) },
    { family: "create-envelope", run: () => page.createPage(value as Parameters<typeof page.createPage>[0]), mustRefuse: true },
    { family: "create-capture", run: () => page.createPage({ pageId: ids.page, sourceId: ids.source, capture: value as page.PageCaptureRef, savedAt: T }), mustRefuse: true },
    { family: "edit-history", run: () => page.applyPageEdit(h, head, edit, T), history: h },
    { family: "edit-head", run: () => page.applyPageEdit(history, value as page.PageHead, edit, T), history, mustRefuse: true },
    { family: "edit-envelope", run: () => page.applyPageEdit(history, head, value as page.PageEdit, T), history, mustRefuse: true },
    { family: "edit-order", run: () => page.applyPageEdit(history, head, { kind: "reorder_groups", order: value as string[] }, T), history, mustRefuse: true },
    { family: "edit-restore-group", run: () => page.applyPageEdit(history, head, { kind: "restore_group", group: value as page.PageGroup }, T), history, mustRefuse: true },
    { family: "edit-restore-revision", run: () => page.applyPageEdit(history, head, { kind: "restore_revision", revision: value as number, revisionHash: rev.revisionHash }, T), history },
    { family: "edit-extra-depth", run: () => page.applyPageEdit(history, head, { kind: "add_region", groupId: ids.revenue,
      region: { ...region, id: ids.cap3, extra: value } as page.PageRegion }, T), history },
    { family: "confirmation-value", run: () => page.pageLinesFromSpotlightConfirmation(value, review.capture), mustRefuse: true },
    { family: "confirmation-capture", run: () => page.pageLinesFromSpotlightConfirmation(evidence, value as page.PageCaptureRef), mustRefuse: true },
    { family: "confirmation-geometry-depth", run: () => page.pageLinesFromSpotlightConfirmation({ ...evidence,
      geometry: rectangles.map((rect) => ({ ...rect, extra: value })) }, review.capture), mustRefuse: true },
    { family: "refresh-digest-review", run: () => page.refreshConfirmationDigest(r, commit.decisions) },
    { family: "refresh-digest-decisions", run: () => page.refreshConfirmationDigest(review, value as page.RefreshDecision[]) },
    { family: "refresh-digest-decision-fields", run: () => page.refreshConfirmationDigest(review, [...commit.decisions,
      { regionId: value as string, decision: "remove" }]) },
    { family: "refresh-history", run: () => page.commitRefresh(h, review, commit, T), history: h },
    { family: "refresh-review", run: () => page.commitRefresh(history, r, commit, T), history, mustRefuse: true },
    { family: "refresh-commit", run: () => page.commitRefresh(history, review, c, T), history, mustRefuse: true },
    { family: "refresh-head", run: () => page.commitRefresh(history, { ...review, baseHead: value as page.PageHead }, commit, T), history, mustRefuse: true },
    { family: "refresh-expected", run: () => page.commitRefresh(history, review, { ...commit, expected: value as page.PageHead }, T), history, mustRefuse: true },
    { family: "refresh-capture", run: () => page.commitRefresh(history, { ...review, capture: value as page.PageCaptureRef }, commit, T), history, mustRefuse: true },
    { family: "refresh-commit-capture", run: () => page.commitRefresh(history, review, { ...commit, capture: value as page.PageCaptureRef }, T), history, mustRefuse: true },
    { family: "refresh-decision-fields", run: () => page.commitRefresh(history, review, { ...commit, decisions: [...commit.decisions,
      { regionId: value as string, decision: "remove" }] }, T), history, mustRefuse: true },
    { family: "refresh-extra-depth", run: () => page.commitRefresh(history, { ...review, extra: value } as page.RefreshReview, commit, T), history, mustRefuse: true },
    { family: "resolve-history", run: () => page.resolvePinnedRevision(h, pin) },
    { family: "resolve-pin", run: () => page.resolvePinnedRevision(history, p), mustRefuse: true },
    { family: "resolve-revision-coercion", run: () => page.resolvePinnedRevision(history, { ...pin, revision: value as number }) },
    { family: "new-pin-history", run: () => page.pinNewPlacement(h, { placementId: ids.placementA }) },
    { family: "new-pin-envelope", run: () => page.pinNewPlacement(history, value as Parameters<typeof page.pinNewPlacement>[1]), mustRefuse: true },
    { family: "new-pin-cues", run: () => page.pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: value as string[] }) },
    { family: "apply-history", run: () => page.applyRevisionToPlacement(h, pin, apply) },
    { family: "apply-pin", run: () => page.applyRevisionToPlacement(history, p, apply), mustRefuse: true },
    { family: "apply-envelope", run: () => page.applyRevisionToPlacement(history, pin, value as page.ExplicitApply), mustRefuse: true },
    { family: "apply-expected", run: () => page.applyRevisionToPlacement(history, pin, { ...apply, expectedPin: value as typeof apply.expectedPin }), mustRefuse: true },
    { family: "apply-target-coercion", run: () => page.applyRevisionToPlacement(history, pin, { ...apply, toRevision: value as number }) },
    { family: "apply-pin-cues", run: () => page.applyRevisionToPlacement(history, { ...pin, cuedGroupIds: value as string[] }, apply) },
  ];
  return tests;
}

function refusal(result: unknown): boolean {
  return result === undefined || (result !== null && typeof result === "object" && "ok" in result && result.ok === false);
}

// Findings 5–7 and the brief's public-input property: malformed JSON must never escape as
// a native exception; save refusals retain identity. Legitimate legacy objects and pure hash/
// geometry results may succeed where the contract permits them; known-invalid records may not.
it("A2-2 [in] seeded serialized input sweep returns refusals or PageRevisionError, never native crashes", () => {
  const failures = new Map<string, Set<string>>();
  const add = (family: string, problem: string) => {
    const seen = failures.get(family) ?? new Set<string>();
    seen.add(problem);
    failures.set(family, seen);
  };
  for (const value of corpus()) {
    for (const probe of probes(value)) {
      try {
        const result = probe.run();
        if (probe.mustRefuse && !refusal(result)) add(probe.family, "invalid input accepted");
        if ("history" in probe && result !== null && typeof result === "object" && "ok" in result && result.ok === false &&
            (!("history" in result) || result.history !== probe.history)) add(probe.family, "refusal replaced history");
      } catch (error) {
        if (!(error instanceof page.PageRevisionError)) add(probe.family, error instanceof Error ? error.name + ": " + error.message : String(error));
      }
    }
  }
  assert.deepEqual([...failures].map(([family, problems]) => [family, [...problems]]), []);
});

// Accept controls exercise the exact valid counterparts and legitimate legacy passthrough.
it("A2-2-ok valid serialized records, geometry, edit, refresh, and apply remain accepted", () => {
  const { history, review, commit } = fixture();
  const head = page.pageHead(history);
  const rev = history.revisions[history.revisions.length - 1]!;
  const region = rev.groups[0]!.regions[0]!;
  const pin = page.pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
  assert.deepEqual(page.readPageHistory(history), history);
  assert.deepEqual(page.readPageRevision(rev), rev);
  assert.equal(page.pageRevisionHash(rev), rev.revisionHash);
  assert.deepEqual(page.pageHead(history), head);
  assert.deepEqual(page.readPagePlacementPin(pin), pin);
  assert.deepEqual(page.resolvePinnedRevision(history, pin), rev);
  assert.deepEqual(page.classifyStoredPlacement({ pagePin: pin }, pin.placementId), { kind: "pinned", pin });
  const legacy = { extra: [1, null] };
  const classified = page.classifyStoredPlacement(legacy, pin.placementId);
  assert.ok(classified.kind === "legacy");
  assert.equal(classified.placement, legacy);
  assert.deepEqual(page.oneBoxFromLines(region.lineBoxes!, rev.capture), region.box);
  assert.deepEqual(page.activeRegionBoxes(region), region.lineBoxes);
  assert.equal(page.createPage({ pageId: ids.page, sourceId: ids.source, capture: rev.capture, savedAt: T }).revisions.length, 1);
  assert.ok(page.applyPageEdit(history, head, { kind: "rename_group", groupId: ids.revenue, name: "New name" }, T).ok);
  const found = review.regions.find((o) => "confirmation" in o);
  assert.ok(found && "confirmation" in found);
  assert.ok(page.pageLinesFromSpotlightConfirmation(found.confirmation, review.capture));
  assert.equal(page.refreshConfirmationDigest(review, commit.decisions), commit.confirmationDigest);
  const saved = commitWithEvidence(history, review, commit, T, trustedEvidence(history, commit.capture));
  assert.ok(saved.ok);
  const approval = { kind: "explicit_apply" as const, authorized: true, placementId: pin.placementId,
    expectedPin: { ...pin, cuedGroupIds: [...pin.cuedGroupIds] }, toRevision: saved.revision.revision, toRevisionHash: saved.revision.revisionHash,
    comparison: { fromCaptureId: pin.captureId, toCaptureId: review.capture.captureId } };
  assert.ok(page.applyRevisionToPlacement(saved.history, pin, approval).ok);
});


// Finding 5 neighbour: nested malformed serialized histories must not throw native exceptions.
// Extend the same deterministic corpus to a valid outer history containing a bad capture record.
it("A4-6 [in] malformed nested capture in refresh history refuses or raises only PageRevisionError", () => {
  const { history, review, commit } = fixture();
  const failures: string[] = [];
  for (const value of corpus().filter((entry) => entry === null || typeof entry === "string" || typeof entry === "number")) {
    const malformed = { revisions: history.revisions.map((rev) => ({ ...rev, capture: value as unknown as page.PageCaptureRef })) };
    try {
      const result = page.commitRefresh(malformed, review, commit, T);
      assert.equal(result.ok, false);
      assert.equal(result.history, malformed);
    } catch (error) {
      if (!(error instanceof page.PageRevisionError)) failures.push(String(error));
    }
  }
  assert.deepEqual(failures, []);
});
it("A4-6-ok the same outer history with valid nested captures saves", () => {
  const { history, review, commit } = fixture();
  assert.ok(commitWithEvidence(history, review, commit, T, trustedEvidence(history, commit.capture)).ok);
});
