import assert from "node:assert/strict";
import { test } from "node:test";
import { createSaveStatus, savePresentation } from "../../packages/project-service-host/browser/next/z10-save-status.js";
import { collaborationRetryKind } from "../../packages/project-service-host/browser/collaboration-panel.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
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

test("retry completion is not evidence of persistence; only writer notifications change the projection", async () => {
  let state = { save: "failed", writable: true }, finish;
  const edits = createEdits({ document: {}, status: {}, remount: () => assert.fail("Retry must not redraw") });
  const owner = { read: () => state, retry: () => new Promise(resolve => { finish = resolve; }) };
  const observed = [];
  const unsubscribe = edits.subscribe(snapshot => observed.push(savePresentation(snapshot)));
  edits.attach(owner);
  const retry = edits.retrySave();
  assert.equal(observed.at(-1).tone, "failed");
  state = { save: "saving", writable: true };
  edits.changed();
  assert.equal(observed.at(-1).tone, "saving");
  finish(); await retry;
  assert.equal(observed.at(-1).tone, "saving");
  state = { save: "failed", writable: true };
  edits.changed();
  assert.equal(observed.at(-1).retry, true);
  state = { save: "saved", writable: true };
  edits.changed();
  assert.equal(observed.at(-1).tone, "saved");
  unsubscribe();
  edits.attach(null);
  assert.equal(observed.at(-1).tone, "saved");
});

test("a changed save label edits its text node instead of replacing it", () => {
  // Replacing the node is a tree change: the frame's :has() rules then restyle every script row
  // while the next key is handled (DF-80 typing budget).
  const text = { nodeValue: "Saved" };
  const label = {
    firstChild: text,
    get textContent() { return this.firstChild?.nodeValue ?? ""; },
    set textContent(value) { this.firstChild = { nodeValue: value }; },
  };
  const wrap = { getAttribute: () => null, setAttribute() {} };
  const status = { parentNode: wrap, querySelector: () => label };
  let state = { save: "saved", writable: true }, notify;
  const view = createSaveStatus({ state: () => state, subscribe: listener => { notify = listener; return () => {}; } });
  view.attach({ querySelector: selector => selector === "[data-sync]" ? status : null }, "1280x800");
  state = { save: "saving", writable: true };
  notify();
  assert.equal(label.firstChild, text);
  assert.equal(text.nodeValue, "Saving…");
});

test("Restore draft read recovery keeps saved tone and routes only the local read", async () => {
  let state = { save: "saved", writable: false, draftReadRetry: true,
    draftReadWarning: "Saved Restore drafts could not be loaded." };
  const calls = [], status = {};
  const edits = createEdits({ document: {}, status, remount: () => assert.fail("Retry must not redraw") });
  edits.attach({ read: () => state, retry: () => calls.push("write"),
    retryRestoreDraftLoad: () => calls.push("read") });
  assert.deepEqual(savePresentation(state), { label: "Saved", tone: "saved", retry: true });
  assert.equal(status.textContent, state.draftReadWarning);
  await edits.retrySave("draft-read");
  assert.deepEqual(calls, ["read"]);
  state = { ...state, draftReadRetry: false };
  edits.changed();
  assert.equal(savePresentation(state).retry, false);
  await edits.retrySave("draft-read");
  state = { ...state, draftReadRetry: true, save: "failed", writable: true, message: "Unsaved." };
  edits.changed();
  assert.equal(status.textContent, "Unsaved. Saved Restore drafts could not be loaded.");
  await edits.retrySave("draft-read");
  await edits.retrySave();
  assert.deepEqual(calls, ["read", "write"]);
  state = { save: "saved", writable: true, draftReadRetry: true, refused: true };
  await edits.retrySave("draft-read");
  assert.equal(savePresentation(state).retry, false);
  assert.deepEqual(calls, ["read", "write"]);
});

test("classic recovery gives a current scoped read its own retry, never a write grant", () => {
  const state = { state: "synced", role: "viewer", hold: false, hasUnsyncedChanges: false,
    restoreDraftReadState: "failed", canRetryRestoreDraftLoad: true };
  assert.equal(collaborationRetryKind(state), "draft-read");
  for (const patch of [{ restoreDraftReadState: "loading" }, { canRetryRestoreDraftLoad: false },
    { hold: true }, { connectionRefused: true }, { lockedOut: true },
    { state: "offline", hasUnsyncedChanges: true }, { state: "sync failed" }]) {
    assert.equal(collaborationRetryKind({ ...state, ...patch }), null);
  }
  assert.equal(collaborationRetryKind({ ...state, state: "offline" }), "draft-read");
  const failed = { ...state, state: "sync failed", hasUnsyncedChanges: true, recoverableFailure: true };
  assert.equal(collaborationRetryKind(failed), null);
  assert.equal(collaborationRetryKind({ ...failed, role: "editor" }), "write");
});

test("live writer forwards the local recovery only while the current writer is active", () => {
  const document = { id: "doc", projectId: "project", activeDraft: { blocks: [] } };
  const head = { document, revision: 3, digest: "digest" };
  let state = { ...head, save: "saved", writable: true, settled: true,
    restoreDraftReadState: "failed", draftReadRetry: true, draftReadWarning: "Saved Restore drafts could not be loaded." };
  const calls = [];
  const live = { state: () => state, document: () => document, labels: () => [],
    retry: () => calls.push("write"), retryRestoreDraftLoad: () => calls.push("read"), close: () => {} };
  const writer = createScriptWriter({ projectId: "project", head, headers: {}, live });
  assert.equal(writer.read().settled, true);
  assert.equal(writer.read().draftReadWarning, state.draftReadWarning);
  assert.equal(writer.read().draftReadRetry, true);
  writer.retryRestoreDraftLoad();
  state = { ...state, restoreDraftReadState: "loading", draftReadRetry: false, draftReadWarning: "" };
  assert.equal(writer.read().draftReadRetry, false);
  writer.retryRestoreDraftLoad();
  state = { ...state, restoreDraftReadState: "failed", draftReadRetry: true };
  const token = {};
  assert.equal(writer.beginRestore({ projectId: "project", documentId: "doc", revision: 3, digest: "digest" }, token), true);
  assert.equal(writer.read().draftReadRetry, false);
  writer.retryRestoreDraftLoad();
  assert.equal(writer.releaseRestore(token), true);
  writer.retryRestoreDraftLoad();
  writer.dispose();
  writer.retryRestoreDraftLoad();
  assert.deepEqual(calls, ["read", "read"]);
});

test("a read-only member is shown no save label and never a write retry (#1193)", () => {
  const label = { textContent: "" }, tones = [];
  const wrap = { getAttribute: () => null, setAttribute: (_name, tone) => tones.push(tone) };
  const status = { parentNode: wrap, querySelector: () => label };
  let state = { save: "saved", writable: false }, notify;
  const view = createSaveStatus({ state: () => state, subscribe: listener => { notify = listener; return () => {}; } });
  view.attach({ querySelector: selector => selector === "[data-sync]" ? status : null }, "1280x800", { draftReadsOnly: true });
  for (state of [{ save: "saving", writable: false }, { save: "failed", writable: true, draftReadRetry: false }]) notify();
  assert.equal(label.textContent, "");
  assert.deepEqual(tones, []);
});
