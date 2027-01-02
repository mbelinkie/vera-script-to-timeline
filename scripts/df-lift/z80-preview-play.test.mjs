import assert from "node:assert/strict";
import { test } from "node:test";
import { previewPlayFrom } from "../../packages/project-service-host/browser/next/script-preview-panel.js";

const plan = { rows: [{ rowId: "first" }, { rowId: "edited" }, { rowId: "last" }] };

test("a new Play starts at the writer's row without a row-only limit", () => {
  assert.deepEqual(previewPlayFrom(plan, "edited", false), { rowId: "edited" });
  assert.equal(previewPlayFrom(plan, null, false), undefined);
  assert.equal(previewPlayFrom(plan, "deleted", false), undefined);
});

test("paused or scrubbed playback retains the player's position instead of restarting the row", () => {
  assert.equal(previewPlayFrom(plan, "edited", true), undefined);
});
