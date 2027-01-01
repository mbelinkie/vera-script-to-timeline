import assert from "node:assert/strict";
import { test } from "node:test";
import { preparationPlan, preparedForPlay, gettingClipReady, clipNeedsFootage } from "../../packages/project-service-host/browser/next/gap-clip-preparation.js";

test("#2569 only the exact missing occurrence shows preparation; failure and refreshed binding replace it", () => {
  const item = { rowId: "row", payloadId: "payload", status: "pending" };
  const missing = { ...item, kind: "unresolved_visual", status: "missing", card: clipNeedsFootage };
  const other = { ...missing, payloadId: "other" };
  const initial = { pictures: [missing, other] };
  const pending = preparationPlan(initial, [item]);
  assert.equal(pending.pictures[0].card, gettingClipReady);
  assert.equal(pending.pictures[1], other);
  assert.equal(initial.pictures[0].card, clipNeedsFootage);
  assert.equal(preparedForPlay(pending, [item]), false);
  assert.equal(preparationPlan(initial, [{ ...item, status: "failed" }]).pictures[0].card, clipNeedsFootage);
  const playable = { ...missing, kind: "clip", status: "available", source: { kind: "media_reference" }, card: null };
  const refreshed = { pictures: [playable, other] };
  assert.equal(preparationPlan(refreshed, [item]).pictures[0], playable);
  assert.equal(preparedForPlay(refreshed, [item]), true);
  assert.equal(preparedForPlay({ pictures: [{ ...playable, rowId: "moved" }] }, [item]), false);
  assert.equal(preparedForPlay({ pictures: [{ ...playable, payloadId: "replacement" }] }, [item]), false);
  assert.equal(preparedForPlay({ pictures: [{ ...playable, status: "offline" }] }, [item]), false);
});
