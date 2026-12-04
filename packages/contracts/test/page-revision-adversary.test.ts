import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { it } from "vitest";
import {
  applyPageEdit, applyRevisionToPlacement, commitRefresh, pageHead, pinNewPlacement,
  readPagePlacementPin, refreshConfirmationDigest, resolvePinnedRevision,
  type PageHistory, type PagePlacementPin, type RefreshCommit, type RefreshReview, type RegionOutcome,
} from "../src/page-revision.js";
import { ids } from "./page-revision-scenario.js";
import { commitWithEvidence, trustedEvidence } from "./fixtures/page-revision/trusted-refresh.js";

const T = "2026-12-02T09:00:00.000Z";
const fixture = () => JSON.parse(readFileSync(new URL("./fixtures/page-revision/normal-refresh.json", import.meta.url), "utf8")) as {
  history: PageHistory; review: RefreshReview; commit: RefreshCommit;
};
const found = (review: RefreshReview, id: string) => {
  const outcome = review.regions.find((o) => o.regionId === id);
  assert.ok(outcome && "confirmation" in outcome);
  return outcome;
};
function saveReview(history: PageHistory, review: RefreshReview, commit: RefreshCommit) {
  return commitWithEvidence(history, review, { ...commit, confirmationDigest: refreshConfirmationDigest(review, commit.decisions) }, T, trustedEvidence(history, commit.capture));
}
function replaceOutcome(review: RefreshReview, replacement: RegionOutcome): RefreshReview {
  return { ...review, regions: review.regions.map((o) => o.regionId === replacement.regionId ? replacement : o) };
}
function refusesSave(history: PageHistory, result: ReturnType<typeof commitRefresh>) {
  assert.equal(result.ok, false);
  assert.equal(result.history, history);
}

// Finding 1: the trusted accept_remap must link the old region to its new confirmation.
it.fails("S-1 [in] swapped Qualification evidence under Revenue with an empty remap decision", () => {
  const { history, review, commit } = fixture();
  const revenue = found(review, ids.rRevenueText);
  const qualification = found(review, ids.rQual);
  const swapped = replaceOutcome(review, { ...revenue, confirmation: { ...qualification.confirmation, remapDecisionId: "" } });
  refusesSave(history, saveReview(history, swapped, commit));
});
it("S-1-ok original reviewed Revenue and Qualification confirmations save their own geometry", () => {
  const { history, review, commit } = fixture();
  const result = saveReview(history, review, commit);
  assert.ok(result.ok);
  const regions = result.revision.groups.flatMap((g) => g.regions);
  for (const id of [ids.rRevenueText, ids.rQual]) {
    const region = regions.find((r) => r.id === id);
    assert.equal(region?.remap?.evidenceId, found(review, id).confirmation.recordId);
  }
});

// Finding 1 neighbour: a nonempty but unrelated decision must not authorize swapped evidence either.
it.fails("A2-1 [in] swapped same-raster confirmation with its nonempty unrelated decision", () => {
  const { history, review, commit } = fixture();
  const revenue = found(review, ids.rRevenueText);
  const qualification = found(review, ids.rQual);
  assert.ok(qualification.confirmation.remapDecisionId);
  refusesSave(history, saveReview(history, replaceOutcome(review, { ...revenue, confirmation: qualification.confirmation }), commit));
});
it("A2-1-ok the nonempty decision on its original region is accepted", () => {
  const { history, review, commit } = fixture();
  const result = saveReview(history, review, commit);
  assert.ok(result.ok);
  assert.equal(result.revision.groups.find((g) => g.id === ids.qualification)?.regions[0]?.remap?.evidenceId,
    found(review, ids.rQual).confirmation.recordId);
});

// Finding 1 neighbour: distinct valid confirmation ids do not prove their region correspondence.
it.fails("A2-3 [in] exchanging both confirmations preserves uniqueness but not region binding", () => {
  const { history, review, commit } = fixture();
  const revenue = found(review, ids.rRevenueText);
  const qualification = found(review, ids.rQual);
  assert.notEqual(revenue.confirmation.recordId, qualification.confirmation.recordId);
  assert.ok(revenue.confirmation.remapDecisionId && qualification.confirmation.remapDecisionId);
  const swapped = replaceOutcome(replaceOutcome(review, { ...revenue, confirmation: qualification.confirmation }),
    { ...qualification, confirmation: revenue.confirmation });
  refusesSave(history, saveReview(history, swapped, commit));
});
it("A2-3-ok distinct confirmations in their original region correspondence save", () => {
  const { history, review, commit } = fixture();
  assert.equal(saveReview(history, review, commit).ok, true);
});

// Compile a virtual consumer, not an intentionally ill-typed checked-in .ts file.
// The expression is the real service method's return value, not a fixture assertion or a cast.
function consumerDiagnostics(expression: string): string[] {
  const file = fileURLToPath(new URL("./page-revision-virtual-consumer.ts", import.meta.url));
  const source = `
import { SpotlightEvidenceService } from "../../spotlight-evidence/src/service.js";
import { pageLinesFromSpotlightConfirmation, type RegionOutcome, type PageCaptureRef } from "../src/page-revision.js";
export function consume(service: SpotlightEvidenceService, input: Parameters<SpotlightEvidenceService["confirm"]>[0], capture: PageCaptureRef) {
  const confirmation = service.confirm(input);
  ${expression}
}
`;
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true, exactOptionalPropertyTypes: true, noEmit: true, skipLibCheck: true, types: ["node"],
  };
  const host = ts.createCompilerHost(options);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) => name === file
    ? ts.createSourceFile(name, source, languageVersion, true)
    : original(name, languageVersion, onError, shouldCreateNewSourceFile);
  const program = ts.createProgram([file], options, host);
  return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

// Finding 2: the upstream Confirmation returned by confirm is a pass-through, without a cast.
it("S-2 typed conformance: actual confirm return fits a found RegionOutcome", () => {
  assert.deepEqual(consumerDiagnostics('const outcome: RegionOutcome = { regionId: "region", outcome: "remapped", confirmation }; return outcome;'), []);
}, 20_000);
it("S-2-ok typed conformance: actual confirm return fits the existing unknown-input adapter", () => {
  assert.deepEqual(consumerDiagnostics("return pageLinesFromSpotlightConfirmation(confirmation, capture);"), []);
}, 20_000);

// Finding 3: two tabs may calculate divergent revision 9s from the same revision 8.
// The model illustrates the consumer obligation; the prose assertion is the actual missing contract.
function twoWriters() {
  const { history } = fixture();
  const head = pageHead(history);
  const a = applyPageEdit(history, head, { kind: "rename_group", groupId: ids.revenue, name: "Writer A" }, T);
  const b = applyPageEdit(history, head, { kind: "rename_group", groupId: ids.qualification, name: "Writer B" }, T);
  assert.ok(a.ok && b.ok);
  assert.equal(a.revision.revision, b.revision.revision);
  assert.notEqual(a.revision.revisionHash, b.revision.revisionHash);
  const pin = pinNewPlacement(a.history, { placementId: ids.placementA });
  return { history, head, a: a.history, b: b.history, pin };
}
it("S-3 [in] consumer contract requires atomic conditional append against stored head", () => {
  const { history, head, a, b, pin } = twoWriters();
  // Blind replacement loses A's committed revision and strands its pin.
  assert.equal(resolvePinnedRevision(b, pin), undefined);
  let stored = history;
  const conditionalAppend = (expected: typeof head, next: PageHistory) => {
    const actual = pageHead(stored);
    if (actual.revision !== expected.revision || actual.revisionHash !== expected.revisionHash) return false;
    stored = next;
    return true;
  };
  assert.equal(conditionalAppend(head, a), true);
  assert.equal(conditionalAppend(head, b), false);
  assert.equal(stored, a);
  assert.ok(resolvePinnedRevision(stored, pin));
  const prose = readFileSync(new URL("../PAGE-REVISIONS.md", import.meta.url), "utf8");
  assert.match(prose, /compare[-\s]+and[-\s]+swap|\bCAS\b|atomic(?:ally)?[^.]{0,180}conditional|conditional[^.]{0,180}atomic/iu);
  assert.match(prose, /(?:stored|persisted|durable)[\s\S]{0,100}head|head[\s\S]{0,100}(?:stored|persisted|durable)/iu);
});
it("S-3-ok a second writer recomputed against the winning head appends without stranding its pin", () => {
  const { head, a, pin } = twoWriters();
  const edit = { kind: "rename_group" as const, groupId: ids.qualification, name: "Writer B" };
  const stale = applyPageEdit(a, head, edit, T);
  assert.equal(stale.ok, false);
  assert.equal(stale.history, a);
  const retry = applyPageEdit(a, pageHead(a), edit, T);
  assert.ok(retry.ok);
  assert.equal(retry.revision.revision, head.revision + 2);
  assert.ok(resolvePinnedRevision(retry.history, pin));
});

function approval(pin: PagePlacementPin, toRevision: number) {
  return { kind: "explicit_apply" as const, placementId: pin.placementId, authorized: true, toRevision,
    expectedPin: { ...pin, cuedGroupIds: [...pin.cuedGroupIds] } };
}
function missingCue() {
  const { history } = fixture();
  const pin = pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.topComment] });
  const removed = applyPageEdit(history, pageHead(history), { kind: "remove_group", groupId: ids.topComment }, T);
  assert.ok(removed.ok);
  return { pin, history: removed.history, toRevision: removed.revision.revision };
}

// Finding 4: the pin the author saw must include its cues, or cue changes must advance version.
it.fails("S-4 [in] removing a missing cue cannot revive the same approval", () => {
  const { pin, history, toRevision } = missingCue();
  const old = approval(pin, toRevision);
  assert.equal(applyRevisionToPlacement(history, pin, old).ok, false);
  const uncued = { ...pin, cuedGroupIds: [] };
  assert.equal(applyRevisionToPlacement(history, uncued, old).ok, false);
});
it("S-4-ok a newly approved uncued pin can apply", () => {
  const { pin, history, toRevision } = missingCue();
  const uncued = { ...pin, cuedGroupIds: [], placementVersion: pin.placementVersion + 1 };
  assert.equal(applyRevisionToPlacement(history, uncued, approval(uncued, toRevision)).ok, true);
});

// Finding 5: malformed serialized head/capture records return the identical previous history.
it("S-5 [in] null nested refresh envelopes refuse without throwing", () => {
  const { history, review, commit } = fixture();
  const cases: [RefreshReview, RefreshCommit][] = [
    [review, { ...commit, expected: null } as unknown as RefreshCommit],
    [{ ...review, baseHead: null } as unknown as RefreshReview, commit],
    [review, { ...commit, capture: null } as unknown as RefreshCommit],
    [{ ...review, capture: null } as unknown as RefreshReview, commit],
  ];
  const failures: string[] = [];
  for (const [r, c] of cases) {
    try { refusesSave(history, commitRefresh(history, r, c, T)); }
    catch (error) { failures.push(String(error)); }
  }
  assert.deepEqual(failures, []);
});
it("S-5-ok intact serialized refresh envelopes save", () => {
  const { history, review, commit } = fixture();
  assert.equal(commitWithEvidence(history, review, commit, T, trustedEvidence(history, commit.capture)).ok, true);
});

// Finding 6: a stored cue must belong to the pinned revision, not just be a UUID.
it("S-6 [in] a stored pin cueing its capture UUID does not resolve", () => {
  const { history } = fixture();
  const pin = pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
  const stored = readPagePlacementPin({ ...pin, cuedGroupIds: [pin.captureId] });
  assert.equal(resolvePinnedRevision(history, stored), undefined);
});
it("S-6-ok a stored pin cueing a present group resolves", () => {
  const { history } = fixture();
  const pin = readPagePlacementPin(pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] }));
  assert.equal(resolvePinnedRevision(history, pin)?.revisionHash, pin.revisionHash);
});

// Finding 7: apply must never produce a pin its own reader refuses.
function versionCase(version: number) {
  const { history } = fixture();
  const pin = readPagePlacementPin({ ...pinNewPlacement(history, { placementId: ids.placementA }), placementVersion: version });
  return { history, pin, input: approval(pin, pin.revision - 1) };
}
it("S-7 [in] applying at MAX_SAFE_INTEGER is refused", () => {
  const { history, pin, input } = versionCase(Number.MAX_SAFE_INTEGER);
  assert.equal(applyRevisionToPlacement(history, pin, input).ok, false);
});
it("S-7-ok applying one below the limit produces a readable maximum-version pin", () => {
  const { history, pin, input } = versionCase(Number.MAX_SAFE_INTEGER - 1);
  const result = applyRevisionToPlacement(history, pin, input);
  assert.ok(result.ok);
  assert.equal(readPagePlacementPin(result.pin).placementVersion, Number.MAX_SAFE_INTEGER);
});

// Finding 8: existing raster height guard, independently exercised (no other raster or digest changes).
it("S-8 [in] confirmation height alone mismatches the destination raster", () => {
  const { history, review, commit } = fixture();
  const revenue = found(review, ids.rRevenueText);
  const bad = replaceOutcome(review, { ...revenue, confirmation: { ...revenue.confirmation,
    raster: { ...revenue.confirmation.raster, height: review.capture.height + 1 } } });
  refusesSave(history, saveReview(history, bad, commit));
});
it("S-8-ok same confirmation with unchanged raster height is accepted", () => {
  const { history, review, commit } = fixture();
  assert.equal(saveReview(history, review, commit).ok, true);
});


// Finding 1: legacy request envelopes lack the trusted old-to-new linkage, not stored history.
it.fails("A4-1 [in] a remapped refresh without trusted correspondence refuses unchanged", () => {
  const { history, review, commit } = fixture();
  refusesSave(history, commitRefresh(history, review, commit, T));
});
it("A4-1-ok the same reviewed refresh with trusted correspondence saves", () => {
  const { history, review, commit } = fixture();
  assert.ok(saveReview(history, review, commit).ok);
});

// Finding 1: a carried_over label cannot bypass linkage for evidence produced by a remap.
it.fails("A4-2 [in] relabeling swapped remap evidence as carried_over does not authorize it", () => {
  const { history, review, commit } = fixture();
  const revenue = found(review, ids.rRevenueText);
  const qualification = found(review, ids.rQual);
  refusesSave(history, saveReview(history, replaceOutcome(review, { ...revenue,
    outcome: "carried_over", confirmation: qualification.confirmation }), commit));
});
it("A4-2-ok original carried-over confirmation and original remapped confirmation save", () => {
  const { history, review, commit } = fixture();
  assert.ok(saveReview(history, review, commit).ok);
});

// Finding 1 and #41 RemapDecision: only accept_remap naming the actual new confirmation is authority.
it.fails("A4-3 [in] trusted redraw decision cannot authorize a remapped confirmation", () => {
  const { history, review, commit } = fixture();
  const trusted = trustedEvidence(history, commit.capture);
  trusted.decisions[0] = { ...trusted.decisions[0]!, decision: "redraw", newConfirmationId: null };
  refusesSave(history, commitWithEvidence(history, review, commit, T, trusted));
});
it("A4-3-ok trusted accept_remap decision for the same evidence saves", () => {
  const { history, review, commit } = fixture();
  assert.ok(saveReview(history, review, commit).ok);
});

// Finding 4: an approval with no cue snapshot cannot establish what the author saw.
it.fails("A4-4 [in] snapshot-less approval cannot authorize even an uncued pin", () => {
  const { history, pin, input } = versionCase(1);
  const legacy = { ...input, expectedPin: { revision: pin.revision, revisionHash: pin.revisionHash,
    placementVersion: pin.placementVersion } };
  // The serialized legacy envelope deliberately omits the required snapshot.
  assert.equal(applyRevisionToPlacement(history, pin, legacy as Parameters<typeof applyRevisionToPlacement>[2]).ok, false);
});
it("A4-4-ok explicit approval with the empty cue snapshot applies", () => {
  const { history, pin, input } = versionCase(1);
  assert.ok(applyRevisionToPlacement(history, pin, input).ok);
});

// Finding 7 neighbour: apply may not emit a pin its own reader refuses (duplicate cue ids).
it.fails("A4-5 [in] apply refuses duplicate cues instead of emitting an unreadable pin", () => {
  const { history } = fixture();
  const pin = pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
  const duplicate = { ...pin, cuedGroupIds: [ids.revenue, ids.revenue] };
  const result = applyRevisionToPlacement(history, duplicate, approval(duplicate, pin.revision - 1));
  assert.equal(result.ok, false);
});
it("A4-5-ok a single present cue applies to a readable pin", () => {
  const { history } = fixture();
  const pin = pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
  const result = applyRevisionToPlacement(history, pin, approval(pin, pin.revision - 1));
  assert.ok(result.ok);
  assert.deepEqual(readPagePlacementPin(result.pin), result.pin);
});
