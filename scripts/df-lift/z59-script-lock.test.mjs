import assert from "node:assert/strict";
import { test } from "node:test";
import { scriptLockView } from "../../packages/project-service-host/browser/next/z59-script-lock.js";

test("only Producers see the checkbox, regardless of the lock state", () => {
  for (const on of [false, true]) {
    assert.deepEqual(scriptLockView({ role: "producer", on }), { checkbox: true, checked: on });
  }
  assert.equal(scriptLockView(null), null);
});

test("other roles see who locked the script only while it is locked", () => {
  for (const role of ["editor", "researcher", "viewer"]) {
    assert.equal(scriptLockView({ role, on: false }), null);
    assert.deepEqual(scriptLockView({ role, on: true, by: "Dana Reyes" }), {
      strong: "Locked by Dana Reyes.", text: " You can read and comment.",
    });
    assert.equal(scriptLockView({ role, on: true }).strong, "Locked by a Producer.");
  }
});
