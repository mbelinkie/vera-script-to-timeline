import assert from "node:assert/strict";
import { test } from "node:test";
import { savePresentation } from "../../packages/project-service-host/browser/next/z10-save-status.js";
import { createEdits } from "../../packages/project-service-host/browser/next/z50-typing.js";

test("save projection separates persisted, pending, retriable and blocked", () => {
  const p = (save, writable = true, message = "") => savePresentation({ save, writable, message });
  assert.deepEqual(p("saved", true, "Refused."), { label: "Saved", tone: "saved", retry: false });
  assert.deepEqual(p("saving"), { label: "Saving…", tone: "saving", retry: false });
  assert.deepEqual(p("failed"), { label: "Sync failed", tone: "failed", retry: true });
  for (const state of ["conflict", "uncertain"]) {
    assert.deepEqual(p(state, true), { label: "Sync failed", tone: "failed", retry: false });
  }
  assert.deepEqual(p("failed", false), { label: "Sync failed", tone: "failed", retry: false });
  assert.equal(savePresentation({ save: "failed" }).retry, false);
  assert.deepEqual(savePresentation(undefined, "Saved"), { label: "Saved", tone: "saved", retry: false });
  assert.deepEqual(savePresentation(undefined), { label: "", tone: "none", retry: false });
  assert.deepEqual(p("unexpected"), { label: "", tone: "none", retry: false });
});

test("retry adapter delegates only an explicitly writable failed writer", async () => {
  let state, calls = 0;
  const edits = createEdits({ document: {}, status: {}, remount: () => assert.fail("Retry must not remount") });
  await edits.retrySave();
  const owner = { read: () => state, retry: () => { calls++; return Promise.resolve(); } };
  state = { save: "saved", writable: true };
  edits.attach(owner);
  for (state of [
    { save: "saved", writable: true }, { save: "saving", writable: true },
    { save: "conflict", writable: true }, { save: "uncertain", writable: true },
    { save: "failed", writable: false }, { save: "failed" },
  ]) await edits.retrySave();
  assert.equal(calls, 0);
  state = { save: "failed", writable: true };
  await edits.retrySave();
  assert.equal(calls, 1);
  edits.attach(null);
  await edits.retrySave();
  assert.equal(calls, 1);
});
