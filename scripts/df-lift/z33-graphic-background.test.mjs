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
test("turning the effect on turns a highlighted passage off in the same edit; changing it while off does not", () => {
  const doc = fixture(), event = doc.activeDraft.blocks[0].overlayEvents[0], off = { ...effect, enabled: false };
  event.quoteBox.highlightPassage = true;
  event.backgroundEffect = off;
  assert.deepEqual(graphicBackgroundCommand(doc, { basis, was: off, value: effect }).row.overlayEvents[0].quoteBox, { title: "Keep sharp" });
  assert.equal(graphicBackgroundCommand(doc, { basis, was: off, value: { ...off, darken: .6 } }).row.overlayEvents[0].quoteBox.highlightPassage, true);
  assert.equal(event.quoteBox.highlightPassage, true);
});
test("invalid amount, wrong document, and unsupported graphics refuse", () => {
  for (const value of [{ ...effect, blur: -1 }, { ...effect, darken: 1.01 }, { ...effect, enabled: "true" }, { ...effect, time: 1 }]) {
    assert.equal(graphicBackgroundCommand(fixture(), { basis, was: null, value }), null);
  }
  assert.equal(graphicBackgroundCommand(fixture("lowerThird"), { basis, was: null, value: effect }), null);
  assert.equal(graphicBackgroundCommand(fixture(), { basis: { ...basis, draftId: "stale" }, was: null, value: effect }), null);
});


test("identity, active occurrence, safe revision and stale amount guards preserve current edits", () => {
  for (const field of Object.keys(basis)) {
    assert.equal(graphicBackgroundCommand(fixture(), { basis: { ...basis, [field]: "other" }, was: null, value: effect }), null, field);
  }
  for (const alter of [row => { row.state = "excluded"; }, row => { row.type = "visual_only"; },
    row => { row.plainDirection = true; }, row => { row.overlayEvents = []; },
    row => { row.overlayEvents[0].version = Number.MAX_SAFE_INTEGER; }]) {
    const doc = fixture(); alter(doc.activeDraft.blocks[0]);
    assert.equal(graphicBackgroundCommand(doc, { basis, was: null, value: effect }), null);
  }
  const doc = fixture(), row = doc.activeDraft.blocks[0];
  row.text = "A collaborator's words";
  row.overlayEvents[0].quoteBox.title = "A collaborator's graphic";
  row.overlayEvents[0].backgroundEffect = { ...effect, darken: .6 };
  const wanted = { ...effect, blur: .025 };
  assert.equal(graphicBackgroundCommand(doc, { basis, was: effect, value: wanted }), null);
  const command = graphicBackgroundCommand(doc, { basis, was: row.overlayEvents[0].backgroundEffect, value: wanted });
  assert.equal(command.row.text, row.text);
  assert.deepEqual(command.row.overlayEvents[0].quoteBox, row.overlayEvents[0].quoteBox);
  assert.deepEqual(command.row.overlayEvents[0].backgroundEffect, wanted);
  assert.equal(row.overlayEvents[0].backgroundEffect.darken, .6);
});
