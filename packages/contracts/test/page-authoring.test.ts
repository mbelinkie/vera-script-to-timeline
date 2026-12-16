import { expect, it } from "vitest";
import { advancePageCuePin } from "../src/authoring-v2-page.js";
import { applyPageEdit, applyRevisionToPlacement, pageHead, pinNewPlacement, type ExplicitApply } from "../src/page-revision.js";
import type { SpotlightCue } from "../src/authoring-v2-spotlight-cues.js";
import { buildBaseHistory, ids } from "./page-revision-scenario.js";

it("refuses a different immutable target at the same revision number", () => {
  const base = buildBaseHistory();
  const pin = pinNewPlacement(base, { placementId: ids.placementA });
  const a = applyPageEdit(base, pageHead(base), { kind: "rename_group", groupId: ids.revenue, name: "A" }, "2026-12-02T10:00:00.000Z");
  const b = applyPageEdit(base, pageHead(base), { kind: "rename_group", groupId: ids.revenue, name: "B" }, "2026-12-02T10:00:00.000Z");
  if (!a.ok || !b.ok) throw new Error("fixture");
  const approval: ExplicitApply = { kind: "explicit_apply", placementId: pin.placementId, expectedPin: pin,
    toRevision: a.revision.revision, toRevisionHash: a.revision.revisionHash, authorized: true };
  expect(applyRevisionToPlacement(b.history, pin, approval)).toEqual({ ok: false, reason: "unknown_revision" });
  expect(applyRevisionToPlacement(a.history, pin, approval)).toMatchObject({ ok: true, pin: { revisionHash: a.revision.revisionHash } });
  const { toRevisionHash: _hash, ...legacy } = approval;
  void _hash;
  expect(applyRevisionToPlacement(a.history, pin, legacy as ExplicitApply)).toEqual({ ok: false, reason: "unknown_revision" });
});

it("advances cue versions even on same-group edits and remove/readd ABA", () => {
  const history = buildBaseHistory();
  const revision = history.revisions.at(-1)!;
  const pin = pinNewPlacement(history, { placementId: ids.placementA, cuedGroupIds: [ids.revenue] });
  const approval: ExplicitApply = { kind: "explicit_apply", placementId: pin.placementId, expectedPin: pin,
    toRevision: 7, toRevisionHash: history.revisions[6]!.revisionHash, authorized: true };
  const cue: SpotlightCue = { id: ids.evidence, anchor: { tokenId: ids.rRevenueText } as SpotlightCue["anchor"],
    changes: [{ groupId: ids.revenue, direction: "off" }] };
  const changed = advancePageCuePin(pin, revision, [cue]);
  expect(changed.cuedGroupIds).toEqual(pin.cuedGroupIds);
  expect(changed.placementVersion).toBe(pin.placementVersion + 1);
  expect(applyRevisionToPlacement(history, changed, approval)).toEqual({ ok: false, reason: "stale_pin" });
  const restored = advancePageCuePin(advancePageCuePin(changed, revision, []), revision, [cue]);
  expect(restored.cuedGroupIds).toEqual(pin.cuedGroupIds);
  expect(applyRevisionToPlacement(history, restored, approval)).toEqual({ ok: false, reason: "stale_pin" });
  expect(() => advancePageCuePin({ ...pin, placementVersion: Number.MAX_SAFE_INTEGER }, revision, [])).toThrow("exhausted");
  expect(() => advancePageCuePin(pin, revision, [{ ...cue, changes: [{ groupId: ids.cap3, direction: "off" }] }])).toThrow("missing");
});
