import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applyPageEdit, applyRevisionToPlacement, classifyStoredPlacement, commitRefresh, createPage,
  pageHead, pageLinesFromSpotlightConfirmation, pageRevisionHash, pinNewPlacement, readPageHistory,
  readPagePlacementPin, readPageRevision, resolvePinnedRevision,
  type PageEdit, type PageHistory, type PagePlacementPin, type PageRevision,
} from "../src/page-revision.js";

import { commitWithEvidence, trustedEvidence } from "./fixtures/page-revision/trusted-refresh.js";

const frozen = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/page-revision/frozen-main/${name}`, import.meta.url), "utf8"));
type SaveResult = ReturnType<typeof applyPageEdit>;
type Case =
  | { kind: "create"; name: string; input: Parameters<typeof createPage>[0]; expected: PageHistory }
  | { kind: "edit"; name: string; from: string; head: Parameters<typeof applyPageEdit>[1]; input: PageEdit; savedAt: string; expected: SaveResult }
  | { kind: "refresh"; name: string; from: string; review: Parameters<typeof commitRefresh>[1]; commit: Parameters<typeof commitRefresh>[2]; savedAt: string; expected: ReturnType<typeof commitRefresh> }
  | { kind: "pin"; name: string; from: string; input: Parameters<typeof pinNewPlacement>[1]; expected: PagePlacementPin }
  | { kind: "resolve"; name: string; from: string; pinName: string; expected: PageRevision }
  | { kind: "apply"; name: string; from: string; pinName: string; input: Parameters<typeof applyRevisionToPlacement>[2]; expected: ReturnType<typeof applyRevisionToPlacement> };

const { cases } = frozen("operations.json") as { base: string; cases: Case[] };
const histories = new Map<string, PageHistory>();
const pins = new Map<string, PagePlacementPin>();
for (const c of cases) {
  if (c.kind === "create") histories.set(c.name, c.expected);
  if ((c.kind === "edit" || c.kind === "refresh") && c.expected.ok) histories.set(c.name, c.expected.history);
  if (c.kind === "pin") pins.set(c.name, c.expected);
  if (c.kind === "apply" && c.expected.ok) pins.set(c.name, c.expected.pin);
}
const storedHistory = (name: string) => histories.get(name)!;
const history = (name: string) => readPageHistory(storedHistory(name));
const pin = (name: string) => readPagePlacementPin(pins.get(name));
const T = "2026-12-02T09:10:00.000Z";
const latest = (h: PageHistory) => h.revisions[h.revisions.length - 1]!;

describe("frozen origin/main compatibility", () => {
  for (const [name, stored] of histories) {
    it(`reads every saved field and hash: ${name}`, () => {
      const read = readPageHistory(stored);
      expect(read).toEqual(stored);
      expect(readPageHistory(JSON.parse(JSON.stringify(read)))).toEqual(stored);
      for (const revision of read.revisions) {
        expect(readPageRevision(revision)).toEqual(revision);
        expect(pageRevisionHash(revision)).toBe(revision.revisionHash);
      }
    });
  }
  for (const [name, stored] of pins) {
    it(`reads the unchanged pin: ${name}`, () => {
      expect(readPagePlacementPin(stored)).toEqual(stored);
    });
  }
  // X4-1/X4-2: findings 1 and 4 intentionally refuse legacy *requests*, not stored outputs.
  // Preserve every frozen case and result; replay with the newly required trusted context/snapshot.
  // A4-1 and A4-4 independently require refusal of the unamended request.
  const expectedRefusals = new Set(["refresh", "refresh-after-edit", "explicit-apply", "same-capture-apply"]);
  // Replay each operation independently against its recorded input, not a result from a previous test.
  for (const c of cases) {
    it(`replays origin/main: ${c.name}`, () => {
      switch (c.kind) {
        case "create": expect(createPage(c.input)).toEqual(c.expected); break;
        case "edit": expect(applyPageEdit(history(c.from), c.head, c.input, c.savedAt)).toEqual(c.expected); break;
        case "refresh": {
          const before = history(c.from);
          const result = expectedRefusals.has(c.name)
            ? commitWithEvidence(before, c.review, c.commit, c.savedAt, trustedEvidence(before, c.commit.capture))
            : commitRefresh(before, c.review, c.commit, c.savedAt);
          expect(result).toEqual(c.expected);
          break;
        }
        case "pin": expect(pinNewPlacement(history(c.from), c.input)).toEqual(c.expected); break;
        case "resolve": expect(resolvePinnedRevision(history(c.from), pin(c.pinName))).toEqual(c.expected); break;
        case "apply": {
          const before = pin(c.pinName);
          const input = expectedRefusals.has(c.name)
            ? { ...c.input, expectedPin: { ...c.input.expectedPin, cuedGroupIds: [...before.cuedGroupIds] } }
            : c.input;
          const h = history(c.from);
          const toRevisionHash = h.revisions[input.toRevision - 1]?.revisionHash ?? "";
          expect(applyRevisionToPlacement(h, before, { ...input, toRevisionHash })).toEqual(c.expected);
          break;
        }
      }
    });
  }

  it("retains the original saved Build and legacy placement", () => {
    const build = frozen("saved-build.json") as { history: PageHistory; build: { pagePin: PagePlacementPin } };
    const saved = readPageHistory(build.history);
    expect(saved).toEqual(build.history);
    const savedPin = readPagePlacementPin(build.build.pagePin);
    expect(savedPin).toEqual(build.build.pagePin);
    expect(resolvePinnedRevision(history("refresh"), savedPin)).toEqual(latest(saved));
    const legacy = frozen("legacy-placement.json") as Record<string, unknown>;
    // The fixture is an old placement record with no Page pin (or an envelope holding that record).
    expect(classifyStoredPlacement(legacy, savedPin.placementId)).toEqual({ kind: "legacy", placement: legacy });
  });

  it("reads frozen confirmation geometry on its exact raster", () => {
    const confirmations = frozen("spotlight-confirmations.json") as Record<string, unknown>;
    const saved = latest(history("refresh"));
    for (const region of saved.groups.flatMap((g) => g.regions)) {
      if (!region.remap) continue;
      const evidence = Object.values(confirmations).find((c) =>
        c !== null && typeof c === "object" && "recordId" in c && c.recordId === region.remap!.evidenceId);
      expect(pageLinesFromSpotlightConfirmation(evidence, saved.capture)).toEqual({
        evidenceId: region.remap.evidenceId, lineBoxes: region.lineBoxes,
      });
    }
  });
});

function unchangedEdit(name: string, edit: PageEdit) {
  const before = history(name);
  const result = applyPageEdit(before, pageHead(before), edit, T);
  if (!result.ok) throw new Error(result.reason);
  const previous = latest(before);
  expect(result.history.revisions.slice(0, -1)).toEqual(before.revisions);
  expect(result.revision.groups).toEqual(previous.groups);
  expect(result.revision.capture).toEqual(previous.capture);
  expect(result.revision.sourceId).toBe(previous.sourceId);
  expect(result.revision.pageId).toBe(previous.pageId);
  expect(result.revision.removals).toEqual([]);
  expect(result.revision.restores).toEqual([]);
  const reread = readPageHistory(JSON.parse(JSON.stringify(result.history)));
  expect(reread).toEqual(result.history);
  const group = previous.groups[0]!;
  const later: PageEdit = { kind: "rename_group", groupId: group.id, name: "Later valid edit" };
  const savedAt = "2026-12-02T09:11:00.000Z";
  const follow = applyPageEdit(reread, pageHead(reread), later, savedAt);
  const direct = applyPageEdit(result.history, pageHead(result.history), later, savedAt);
  expect(follow.ok).toBe(true);
  expect(follow).toEqual(direct);
}

function sameGeometry(name: string) {
  const group = latest(history(name)).groups[0]!;
  const region = group.regions[0]!;
  unchangedEdit(name, { kind: "set_region_geometry", groupId: group.id, regionId: region.id,
    lineBoxes: region.lineBoxes!, ...(region.wordRange ? { wordRange: region.wordRange } : {}) });
}

describe("no-op and round-trip rules", () => {
  it("identical text geometry before refresh preserves all saved region fields", () => sameGeometry("base"));
  // A1-1: brief's no-op rule; main deletes remap even when the geometry and word range are identical.
  it("A1-1 identical text geometry after refresh preserves reviewed provenance", () => sameGeometry("refresh"));
  for (const name of ["base", "refresh", "refresh-after-edit"]) {
    it(`identical box geometry preserves stored fields: ${name}`, () => {
      const group = latest(history(name)).groups[0]!;
      const region = group.regions.find((r) => r.kind === "box")!;
      unchangedEdit(name, { kind: "set_region_geometry", groupId: group.id, regionId: region.id, box: region.box });
    });
    it(`same-name rename preserves stored fields: ${name}`, () => {
      const group = latest(history(name)).groups[0]!;
      unchangedEdit(name, { kind: "rename_group", groupId: group.id, name: group.name });
    });
    it(`restoring current revision preserves stored fields: ${name}`, () => {
      unchangedEdit(name, { kind: "restore_revision", ...pageHead(history(name)) });
    });
  }
});
