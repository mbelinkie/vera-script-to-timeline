import { test } from "node:test";
import assert from "node:assert/strict";
import { graphicBackgroundCommand } from "../../packages/project-service-host/browser/next/z33-graphic-background-action.js";

const effect = { enabled: true, blur: .015, darken: .4 };
const basis = { projectId: "p", documentId: "d", draftId: "draft", rowId: "row", eventId: "graphic" };
function fixture(kind = "quoteBox") {
  return { projectId: "p", id: "d", activeDraft: { id: "draft", blocks: [{
    id: "row", type: "narration", state: "active", version: 3, text: "Keep this",
    overlayEvents: [{ id: "graphic", version: 1, timing: { start: 12, end: 42 }, [kind]: { title: "Keep sharp" } }],
  }] } };
}
test("quote and table own the setting, without changing words, timing or artwork", () => {
  for (const kind of ["quoteBox", "table"]) {
    const doc = fixture(kind);
    const command = graphicBackgroundCommand(doc, { basis, was: null, value: effect });
    assert.equal(command.kind, "edit_row");
    assert.deepEqual(command.row.overlayEvents[0], {
      ...doc.activeDraft.blocks[0].overlayEvents[0], version: 2, backgroundEffect: effect,
    });
    assert.equal(command.row.text, "Keep this");
    assert.equal(doc.activeDraft.blocks[0].overlayEvents[0].backgroundEffect, undefined);
    doc.activeDraft.blocks[0] = command.row;
    assert.equal(graphicBackgroundCommand(doc, { basis, was: null, value: effect }), null);
    assert.equal(graphicBackgroundCommand(doc, { basis, was: effect, value: effect }), null);
    assert.equal(graphicBackgroundCommand(doc, { basis, was: effect, value: { ...effect, enabled: false } }).row.overlayEvents[0].backgroundEffect.enabled, false);
  }
});
test("invalid amount, wrong document, and unsupported graphics refuse", () => {
  for (const value of [{ ...effect, blur: -1 }, { ...effect, darken: 1.01 }, { ...effect, enabled: "true" }, { ...effect, time: 1 }]) {
    assert.equal(graphicBackgroundCommand(fixture(), { basis, was: null, value }), null);
  }
  assert.equal(graphicBackgroundCommand(fixture("lowerThird"), { basis, was: null, value: effect }), null);
  assert.equal(graphicBackgroundCommand(fixture(), { basis: { ...basis, draftId: "stale" }, was: null, value: effect }), null);
});
