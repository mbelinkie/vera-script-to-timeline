import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { it } from "vitest";
import {
  applyPageEdit, applyRevisionToPlacement, commitRefresh, createPage, pageHead, pageLinesFromSpotlightConfirmation, pinNewPlacement,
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
it("S-1 [in] swapped Qualification evidence under Revenue with an empty remap decision", () => {
  const { history, review, commit } = fixture();
  const revenue = found(review, ids.rRevenueText);
  const qualification = found(review, ids.rQual);
  const swapped = replaceOutcome(review, { ...revenue, confirmation: { ...qualification.confirmation, remapDecisionId: "" } });
  refusesSave(history, saveReview(history, swapped, commit));
  // The empty ID is independently refused by the review/confirmation provenance comparison.
  // Also preserve the genuine, nonempty provenance so only the old-to-new region link can refuse.
  const linkedToOtherRegion = replaceOutcome(review, { ...revenue, confirmation: qualification.confirmation });
  refusesSave(history, saveReview(history, linkedToOtherRegion, commit));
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
it("A2-1 [in] swapped same-raster confirmation with its nonempty unrelated decision", () => {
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
it("A2-3 [in] exchanging both confirmations preserves uniqueness but not region binding", () => {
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
  // The pure contract cannot implement storage; the consumer obligation must be in Research's
  // ownership section, not accidentally satisfied by Timeline's separate pin CAS.
  const prose = readFileSync(new URL("../PAGE-REVISIONS.md", import.meta.url), "utf8");
  const research = prose.split("## Ownership")[1]?.split("Timeline stores")[0] ?? "";
  assert.match(research, /compare[-\s]+and[-\s]+swap|\bCAS\b|atomic(?:ally)?[^.]{0,180}conditional|conditional[^.]{0,180}atomic/iu);
  assert.match(research, /(?:stored|persisted|durable)[\s\S]{0,100}head|head[\s\S]{0,100}(?:stored|persisted|durable)/iu);
  assert.match(research, /head revision number and hash/iu);
  // Independently exercise the real edit boundary with competing heads of equal number.
  const wrong = pageHead(b);
  const actual = pageHead(a);
  assert.equal(wrong.revision, actual.revision);
  assert.notEqual(wrong.revisionHash, actual.revisionHash);
  refusesSave(a, applyPageEdit(a, wrong, { kind: "rename_group", groupId: ids.qualification, name: "Writer B" }, T));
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

function approval(pin: PagePlacementPin, toRevision: number, history: PageHistory) {
  return { kind: "explicit_apply" as const, placementId: pin.placementId, authorized: true, toRevision, toRevisionHash: history.revisions[toRevision - 1]!.revisionHash,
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
it("S-4 [in] removing a missing cue cannot revive the same approval", () => {
  const { pin, history, toRevision } = missingCue();
  const old = approval(pin, toRevision, history);
  assert.equal(applyRevisionToPlacement(history, pin, old).ok, false);
  const uncued = { ...pin, cuedGroupIds: [] };
  assert.equal(applyRevisionToPlacement(history, uncued, old).ok, false);
});
it("S-4-ok a newly approved uncued pin can apply", () => {
  const { pin, history, toRevision } = missingCue();
  const uncued = { ...pin, cuedGroupIds: [], placementVersion: pin.placementVersion + 1 };
  assert.equal(applyRevisionToPlacement(history, uncued, approval(uncued, toRevision, history)).ok, true);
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
  return { history, pin, input: approval(pin, pin.revision - 1, history) };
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
it("A4-1 [in] a remapped refresh without trusted correspondence refuses unchanged", () => {
  const { history, review, commit } = fixture();
  refusesSave(history, commitRefresh(history, review, commit, T));
  // The confirmation lookup now independently refuses absent evidence; isolate the correspondence guard.
  const trusted = trustedEvidence(history, commit.capture);
  refusesSave(history, commitWithEvidence(history, review, commit, T, { ...trusted, oldConfirmationByRegion: {} }));
});
it("A4-1-ok the same reviewed refresh with trusted correspondence saves", () => {
  const { history, review, commit } = fixture();
  assert.ok(saveReview(history, review, commit).ok);
});

// Finding 1: a carried_over label cannot bypass linkage for evidence produced by a remap.
it("A4-2 [in] relabeling swapped remap evidence as carried_over does not authorize it", () => {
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
it("A4-3 [in] trusted redraw decision cannot authorize a remapped confirmation", () => {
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
it("A4-4 [in] snapshot-less approval cannot authorize even an uncued pin", () => {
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
it("A4-5 [in] apply refuses duplicate cues instead of emitting an unreadable pin", () => {
  const { history } = fixture();
  const pin = pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
  const duplicate = { ...pin, cuedGroupIds: [ids.revenue, ids.revenue] };
  const result = applyRevisionToPlacement(history, duplicate, approval(duplicate, pin.revision - 1, history));
  assert.equal(result.ok, false);
});
it("A4-5-ok a single present cue applies to a readable pin", () => {
  const { history } = fixture();
  const pin = pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
  const result = applyRevisionToPlacement(history, pin, approval(pin, pin.revision - 1, history));
  assert.ok(result.ok);
  assert.deepEqual(readPagePlacementPin(result.pin), result.pin);
});

// Finding 3: initial creation is the conditional append from absence, not an overwrite.
function createRace() {
  const { history } = fixture();
  const first = history.revisions[0]!;
  const input = { pageId: first.pageId, sourceId: first.sourceId, capture: first.capture };
  const a = createPage({ ...input, savedAt: first.savedAt });
  const b = createPage({ ...input, savedAt: T });
  assert.notEqual(pageHead(a).revisionHash, pageHead(b).revisionHash);
  return { a, b, input };
}
const persistenceProse = () => readFileSync(new URL("../PAGE-REVISIONS.md", import.meta.url), "utf8");
it("P-1 [in] initial Research creation must conditionally insert a previously absent Page", () => {
  const { a, b } = createRace();
  const pin = pinNewPlacement(a, { placementId: ids.placementA });
  assert.equal(resolvePinnedRevision(b, pin), undefined);
  let stored: PageHistory | undefined;
  const insert = (next: PageHistory) => {
    if (stored !== undefined) return false;
    stored = next;
    return true;
  };
  assert.equal(insert(a), true);
  assert.equal(insert(b), false);
  assert.equal(stored, a);
  assert.ok(resolvePinnedRevision(a, pin));
  const prose = persistenceProse();
  assert.match(prose, /(?:createPage|initial (?:Page|creation))[^.]{0,240}(?:absen|not exist|insert.if.absent)/iu);
  assert.match(prose, /(?:createPage|initial (?:Page|creation))[\s\S]{0,500}(?:refuse|reject|conflict|preserve)/iu);
});
it("P-1-ok creating a distinct Page does not compete with an existing Page id", () => {
  const { a, input } = createRace();
  const other = createPage({ ...input, pageId: ids.placementC, savedAt: T });
  const stored = new Map([[input.pageId, a]]);
  assert.equal(stored.has(other.revisions[0]!.pageId), false);
  stored.set(other.revisions[0]!.pageId, other);
  assert.equal(stored.size, 2);
});

// Finding 3/4: creation of a Timeline pin must not replace a competing placement.
it("P-2 [in] new pin writes must conditionally create the placement rather than overwrite it", () => {
  const { history } = fixture();
  const a = pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
  const edit = applyPageEdit(history, pageHead(history), { kind: "rename_group", groupId: ids.revenue, name: "New head" }, T);
  assert.ok(edit.ok);
  const b = pinNewPlacement(edit.history, { placementId: ids.placementA, cuedGroupIds: [ids.qualification] });
  assert.notEqual(a.revisionHash, b.revisionHash);
  assert.ok(resolvePinnedRevision(edit.history, a));
  assert.ok(resolvePinnedRevision(edit.history, b));
  let stored: PagePlacementPin | undefined;
  const insert = (next: PagePlacementPin) => {
    if (stored !== undefined) return false;
    stored = next;
    return true;
  };
  assert.equal(insert(a), true);
  assert.equal(insert(b), false);
  assert.deepEqual(stored, a);
  const prose = persistenceProse();
  assert.match(prose, /(?:pinNewPlacement|new placements?)[^.]{0,280}(?:absen|not exist|insert.if.absent)/iu);
  assert.match(prose, /(?:pinNewPlacement|new placements?)[\s\S]{0,500}(?:refuse|reject|conflict|preserve)/iu);
});
it("P-2-ok distinct placements can pin committed revisions independently across a Page append", () => {
  const { history, head, a, pin } = twoWriters();
  const first = pinNewPlacement(history, { placementId: ids.placementB });
  assert.equal(first.revision, head.revision);
  assert.equal(pin.revision, head.revision + 1);
  assert.ok(resolvePinnedRevision(a, first));
  assert.ok(resolvePinnedRevision(a, pin));
});

function pinRace() {
  const { history } = fixture();
  const pin = pinNewPlacement(history, { placementId: ids.placementA });
  const a = applyRevisionToPlacement(history, pin, approval(pin, 1, history));
  const b = applyRevisionToPlacement(history, pin, approval(pin, 2, history));
  assert.ok(a.ok && b.ok);
  return { history, pin, a: a.pin, b: b.pin };
}
function conditionalPinStore(initial: PagePlacementPin) {
  let stored = initial;
  return {
    read: () => stored,
    write(expected: PagePlacementPin, next: PagePlacementPin) {
      if (expected.placementId !== stored.placementId || expected.revision !== stored.revision ||
        expected.revisionHash !== stored.revisionHash || expected.placementVersion !== stored.placementVersion ||
        expected.cuedGroupIds.length !== stored.cuedGroupIds.length ||
        !expected.cuedGroupIds.every((id, i) => id === stored.cuedGroupIds[i])) return false;
      stored = next;
      return true;
    },
  };
}

// Finding 4: checking expectedPin in memory is not enough to serialize two committed applies.
it("P-3 [in] explicit apply requires atomic conditional write against the stored pin", () => {
  const { history, pin, a, b } = pinRace();
  assert.equal(a.placementVersion, b.placementVersion);
  assert.notEqual(a.revisionHash, b.revisionHash);
  const store = conditionalPinStore(pin);
  assert.equal(store.write(pin, a), true);
  assert.equal(store.write(pin, b), false);
  assert.deepEqual(store.read(), a);
  assert.ok(resolvePinnedRevision(history, store.read()));
  const prose = persistenceProse();
  assert.match(prose, /(?:applyRevisionToPlacement|explicit apply)[\s\S]{0,700}(?:atomic|compare.and.swap|CAS)[\s\S]{0,250}(?:stored|persisted|durable) pin/iu);
  assert.match(prose, /(?:stored|persisted|durable) pin[\s\S]{0,450}(?:stale|refuse|reject|conflict)[\s\S]{0,200}(?:reload|re.read|reapprove|recompute|preserve)/iu);
});
it("P-3-ok reapproval against the winning pin can apply the second target", () => {
  const { history, pin, a, b } = pinRace();
  const store = conditionalPinStore(pin);
  assert.equal(store.write(pin, a), true);
  const retry = applyRevisionToPlacement(history, store.read(), approval(store.read(), b.revision, history));
  assert.ok(retry.ok);
  assert.equal(store.write(a, retry.pin), true);
  assert.equal(store.read().placementVersion, pin.placementVersion + 2);
});

// Finding 4: cue-only writes share the same conditional boundary with explicit apply and other cues.
it("P-4 [in] cue changes and applies must compete on the same stored pin including ordered cues", () => {
  const { history, pin, a } = pinRace();
  // Caller-owned cue edits have no exported write operation; the contract must specify their storage boundary.
  const cueA = { ...pin, cuedGroupIds: [ids.revenue] };
  const cueB = { ...pin, cuedGroupIds: [ids.qualification] };
  assert.ok(resolvePinnedRevision(history, cueA));
  assert.ok(resolvePinnedRevision(history, cueB));
  const cueFirst = conditionalPinStore(pin);
  assert.equal(cueFirst.write(pin, cueA), true);
  assert.equal(cueFirst.write(pin, a), false);
  assert.equal(cueFirst.write(pin, cueB), false);
  assert.deepEqual(cueFirst.read(), cueA);
  const applyFirst = conditionalPinStore(pin);
  assert.equal(applyFirst.write(pin, a), true);
  assert.equal(applyFirst.write(pin, cueA), false);
  assert.deepEqual(applyFirst.read(), a);
  const prose = persistenceProse();
  assert.match(prose, /cue(?:.only)? (?:changes?|edits?|writes?|updates?)[\s\S]{0,400}(?:atomic|compare.and.swap|CAS|same conditional)/iu);
  assert.match(prose, /(?:atomic|compare.and.swap|CAS|conditional)[\s\S]{0,500}(?:placementVersion|placement version)[\s\S]{0,180}(?:cuedGroupIds|ordered cues|cue snapshot)/iu);
  assert.match(prose, /cue(?:.only)? (?:changes?|edits?|writes?|updates?)[\s\S]{0,600}(?:stale|refuse|reject|conflict)[\s\S]{0,200}(?:reload|re.read|reapprove|recompute|preserve)/iu);
});
it("P-4-ok a fresh cue edit on the winning pin can be stored without losing the applied revision", () => {
  const { history, pin, b } = pinRace();
  const store = conditionalPinStore(pin);
  assert.equal(store.write(pin, b), true);
  const fresh = { ...store.read(), cuedGroupIds: [ids.revenue] };
  assert.ok(resolvePinnedRevision(history, fresh));
  assert.equal(store.write(b, fresh), true);
  assert.equal(store.read().revisionHash, b.revisionHash);
});

// Finding 3: a pin must not expose a speculative revision that lost the conditional append.
it("P-5 [in] new and updated pins reference only committed Research revisions", () => {
  const { history, a, b } = twoWriters();
  const old = pinNewPlacement(history, { placementId: ids.placementB });
  const speculative = pinNewPlacement(b, { placementId: ids.placementA });
  const applied = applyRevisionToPlacement(b, old, approval(old, speculative.revision, b));
  assert.ok(applied.ok);
  assert.ok(resolvePinnedRevision(b, speculative));
  assert.ok(resolvePinnedRevision(b, applied.pin));
  // A won; B's local result never became part of the durable history.
  assert.equal(resolvePinnedRevision(a, speculative), undefined);
  assert.equal(resolvePinnedRevision(a, applied.pin), undefined);
  const store = conditionalPinStore(old);
  const persistApply = (next: PagePlacementPin) => !!resolvePinnedRevision(a, next) && store.write(old, next);
  assert.equal(persistApply(applied.pin), false);
  assert.deepEqual(store.read(), old);
  const prose = persistenceProse();
  assert.match(prose, /(?:new|creat)[^.]{0,100}pin[s\s\S]{0,500}(?:committed|durable|persisted) (?:Research |Page )?revision/iu);
  assert.match(prose, /(?:apply|updated? pin)[\s\S]{0,500}(?:committed|durable|persisted) (?:Research |Page )?revision/iu);
});
it("P-5-ok creation and apply from the winning committed history both resolve", () => {
  const { history, a, pin } = twoWriters();
  const old = pinNewPlacement(history, { placementId: ids.placementB });
  const applied = applyRevisionToPlacement(a, old, approval(old, pin.revision, a));
  assert.ok(applied.ok);
  assert.ok(resolvePinnedRevision(a, pin));
  assert.ok(resolvePinnedRevision(a, applied.pin));
});

// Mid-loop review C-1/C-2: independently load the immutable confirmation records from
// the generated fixture, never from the review passed to the write. The extra field is
// the proposed trusted-read seam; phase 5 currently ignores it.
function evidenceWithConfirmations(history: PageHistory, capture: RefreshReview["capture"]) {
  const independent = fixture().review;
  return { ...trustedEvidence(history, capture), confirmations: independent.regions.flatMap(
    (o) => "confirmation" in o ? [o.confirmation] : []) };
}
function saveWithConfirmations(history: PageHistory, review: RefreshReview, commit: RefreshCommit) {
  return commitWithEvidence(history, review, { ...commit, confirmationDigest: refreshConfirmationDigest(review, commit.decisions) },
    T, evidenceWithConfirmations(history, commit.capture));
}
it("C-1 [in] clearing review remap metadata cannot disguise a trusted remap as carry-over", () => {
  const { history, review, commit } = fixture();
  const revenue = found(review, ids.rRevenueText);
  const qualification = found(review, ids.rQual);
  const disguised = { ...qualification.confirmation, remapDecisionId: null, remapProposalId: null };
  const swapped = replaceOutcome(review, { ...revenue, outcome: "carried_over", confirmation: disguised });
  refusesSave(history, saveWithConfirmations(history, swapped, commit));
  // A swapped record also fails the independent region link. Keep the genuine region and
  // geometry so the provenance equality guard alone must refuse the erased decision.
  const erased = replaceOutcome(review, { ...revenue, outcome: "carried_over", confirmation: {
    ...revenue.confirmation, remapDecisionId: null,
  } });
  refusesSave(history, saveWithConfirmations(history, erased, commit));
});
it("C-1-ok original independently loaded carry-over and remap records save", () => {
  const { history, review, commit } = fixture();
  assert.ok(saveWithConfirmations(history, review, commit).ok);
});
it("C-2 [in] genuine confirmation IDs do not authorize substituted geometry and digest", () => {
  const { history, review, commit } = fixture();
  const revenue = found(review, ids.rRevenueText);
  const qualification = found(review, ids.rQual);
  assert.notDeepEqual(revenue.confirmation.geometry, qualification.confirmation.geometry);
  const substituted = replaceOutcome(review, { ...revenue, confirmation: {
    ...revenue.confirmation, geometry: qualification.confirmation.geometry, geometryDigest: qualification.confirmation.geometryDigest,
  } });
  refusesSave(history, saveWithConfirmations(history, substituted, commit));
});
it("C-2-ok independently loaded geometry saves under its genuine confirmation ID", () => {
  const { history, review, commit } = fixture();
  const saved = saveWithConfirmations(history, review, commit);
  assert.ok(saved.ok);
  const revenue = found(review, ids.rRevenueText);
  const actual = saved.revision.groups.flatMap((g) => g.regions).find((r) => r.id === revenue.regionId);
  assert.equal(actual?.remap?.evidenceId, revenue.confirmation.recordId);
  const geometry = revenue.confirmation.geometry;
  // Narrow the readonly OCR array without Array.isArray widening its elements to any.
  assert.ok(!("x" in geometry));
  assert.equal(Array.isArray(geometry), true);
  assert.deepEqual(actual?.lineBoxes, geometry.map(({ x, y, width, height }) => ({ x, y, width, height })));
});

// C-3: already-implemented guards need individually discriminating plain tests and mutants,
// not expected-failure markers that would fail the healthy baseline.
it("C-3a [in] trusted decision kind alone must be accept_remap", () => {
  const { history, review, commit } = fixture();
  const trusted = evidenceWithConfirmations(history, commit.capture);
  trusted.decisions[0] = { ...trusted.decisions[0]!, decision: "redraw" };
  refusesSave(history, commitWithEvidence(history, review, commit, T, trusted));
});
it("C-3b [in] trusted destination confirmation ID alone must match", () => {
  const { history, review, commit } = fixture();
  const trusted = evidenceWithConfirmations(history, commit.capture);
  trusted.decisions[0] = { ...trusted.decisions[0]!, newConfirmationId: trusted.decisions[1]!.newConfirmationId };
  refusesSave(history, commitWithEvidence(history, review, commit, T, trusted));
});
it("C-3-ok unchanged trusted decision kind and destination authorize the refresh", () => {
  const { history, review, commit } = fixture();
  assert.ok(saveWithConfirmations(history, review, commit).ok);
});

// C-4: vary exactly one trusted scope/raster field at a time, with the review unchanged.
const scopeChanges: [string, (trusted: ReturnType<typeof evidenceWithConfirmations>) => void][] = [
  ["page", (t) => { t.pageId = ids.placementA; }],
  ["head-number", (t) => { t.baseHead = { ...t.baseHead, revision: t.baseHead.revision - 1 }; }],
  ["head-hash", (t) => { t.baseHead = { ...t.baseHead, revisionHash: "sha256:" + "0".repeat(64) }; }],
  ["raster-id", (t) => { t.proposals[0]!.newRaster.captureRevisionId = ids.placementA; }],
  ["raster-digest", (t) => { t.proposals[0]!.newRaster.rasterDigest = "sha256:" + "0".repeat(64); }],
  ["raster-width", (t) => { t.proposals[0]!.newRaster.width += 1; }],
  ["raster-height", (t) => { t.proposals[0]!.newRaster.height += 1; }],
];
for (const [field, change] of scopeChanges) {
  it("C-4 " + field + " [in] trusted scope or proposal raster must match independently", () => {
    const { history, review, commit } = fixture();
    const trusted = evidenceWithConfirmations(history, commit.capture);
    change(trusted);
    refusesSave(history, commitWithEvidence(history, review, commit, T, trusted));
  });
}
it("C-4-ok unchanged trusted scope and raster authorize the original review", () => {
  const { history, review, commit } = fixture();
  assert.ok(saveWithConfirmations(history, review, commit).ok);
});

// C-5: target revision 7 contains both groups and shares the current capture; no other refusal masks the cue check.
function cueChange(before: string[], after: string[]) {
  const { history } = fixture();
  const pin = pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: before });
  const changed = { ...pin, cuedGroupIds: after };
  assert.ok(resolvePinnedRevision(history, changed));
  return { history, pin, changed, target: pin.revision - 1 };
}
it("C-5a [in] same-length cue replacement invalidates approval", () => {
  const { history, pin, changed, target } = cueChange([ids.revenue], [ids.qualification]);
  assert.deepEqual(applyRevisionToPlacement(history, changed, approval(pin, target, history)), { ok: false, reason: "stale_pin" });
});
it("C-5b [in] order-only cue change invalidates approval", () => {
  const { history, pin, changed, target } = cueChange([ids.revenue, ids.qualification], [ids.qualification, ids.revenue]);
  assert.deepEqual(applyRevisionToPlacement(history, changed, approval(pin, target, history)), { ok: false, reason: "stale_pin" });
});
it("C-5-ok fresh approvals with the replacement or reordered cues apply", () => {
  for (const [before, after] of [
    [[ids.revenue], [ids.qualification]],
    [[ids.revenue, ids.qualification], [ids.qualification, ids.revenue]],
  ] as [string[], string[]][]) {
    const { history, changed, target } = cueChange(before, after);
    const applied = applyRevisionToPlacement(history, changed, approval(changed, target, history));
    assert.ok(applied.ok);
    assert.deepEqual(applied.pin.cuedGroupIds, after);
  }
});

// C-6: a competing result with the same revision number but a different hash must not overwrite
// the winner. Check the consumer's conditional append model AND the real edit boundary.
it("C-6 [in] matching stored head number with a different hash refuses and preserves the winner", () => {
  const { a, b, pin } = twoWriters();
  const wrong = pageHead(b);
  const actual = pageHead(a);
  assert.equal(wrong.revision, actual.revision);
  assert.notEqual(wrong.revisionHash, actual.revisionHash);
  const edit = { kind: "rename_group" as const, groupId: ids.qualification, name: "Retry B" };
  const candidate = applyPageEdit(b, wrong, edit, T);
  assert.ok(candidate.ok);
  let stored = a;
  const conditionalAppend = (expected: typeof actual, next: PageHistory) => {
    const head = pageHead(stored);
    if (head.revision !== expected.revision || head.revisionHash !== expected.revisionHash) return false;
    stored = next;
    return true;
  };
  assert.equal(conditionalAppend(wrong, candidate.history), false);
  assert.equal(stored, a);
  const refusal = applyPageEdit(stored, wrong, edit, T);
  assert.equal(refusal.ok, false);
  assert.equal(refusal.history, a);
  assert.ok(resolvePinnedRevision(stored, pin));
});
it("C-6-ok exact winning number and hash permit the next edit and preserve its pin", () => {
  const { a, pin } = twoWriters();
  const saved = applyPageEdit(a, pageHead(a), { kind: "rename_group", groupId: ids.qualification, name: "Retry B" }, T);
  assert.ok(saved.ok);
  assert.ok(resolvePinnedRevision(saved.history, pin));
});

// PAGE-REVISIONS.md: rectangles must have one granularity; isolate the adapter from trusted lookup.
it("A10-1 [in] mixed granularity is refused by the adapter with a matching digest", () => {
  const { review } = fixture();
  const original = found(review, ids.rRevenueText).confirmation;
  const rects = original.geometry;
  assert.ok(Array.isArray(rects) && rects.length > 1);
  const geometry = (rects as readonly { granularity: "word" | "line"; id: string; x: number; y: number; width: number; height: number }[]).map((g, i) => i === 0 ? { ...g, granularity: "word" } : g);
  const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(",")}]`
    : v !== null && typeof v === "object" ? `{${Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, c]) => `${JSON.stringify(k)}:${canon(c)}`).join(",")}}`
      : JSON.stringify(v);
  const geometryDigest = `sha256:${createHash("sha256").update(`${canon(geometry)}\n`, "utf8").digest("hex")}`;
  assert.notEqual(geometry[0]!.granularity, geometry[1]!.granularity);
  assert.equal(pageLinesFromSpotlightConfirmation({ ...original, geometry, geometryDigest }, review.capture), undefined);
  assert.ok(pageLinesFromSpotlightConfirmation(original, review.capture)); // A10-1-ok
});

// PAGE-REVISIONS.md: only a linked remap can be reviewed as remapped, and drawn boxes are not found text.
// Observe the already-existing early review validation, before the independent records are read.
function checkEarlyReviewRefusal(replacement: RegionOutcome) {
  const { history, review, commit } = fixture();
  const trusted = trustedEvidence(history, commit.capture);
  let reads = 0;
  const observed = { ...trusted, get confirmations() { reads++; return trusted.confirmations; } };
  const invalid = replaceOutcome(review, replacement);
  refusesSave(history, commitWithEvidence(history, invalid,
    { ...commit, confirmationDigest: refreshConfirmationDigest(invalid, commit.decisions) }, T, observed));
  assert.equal(reads, 0);
  assert.ok(commitWithEvidence(history, review, commit, T, observed).ok); // accept control
  assert.ok(reads > 0);
}

it("A10-2 [in] remapped outcome lacking decision is refused before trusted record lookup", () => {
  const { review } = fixture();
  const revenue = found(review, ids.rRevenueText);
  checkEarlyReviewRefusal({ ...revenue, confirmation: { ...revenue.confirmation, remapDecisionId: null } });
});

it("A10-3 [in] drawn box labeled as found is refused before trusted record lookup", () => {
  const { review } = fixture();
  const revenue = found(review, ids.rRevenueText);
  checkEarlyReviewRefusal({ ...revenue, regionId: ids.rRevenueBox });
});
