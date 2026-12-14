import assert from "node:assert/strict";
import { test } from "node:test";
import { canSort, scriptAddress, sortingBarModel, noteCompletionDelta } from
  "../../packages/project-service-host/browser/next/z56-sort-bar-model.js";
import { sortingAddress } from "../../packages/project-service-host/browser/next/z56-sorting.js";

test("only saved editor and producer sessions can sort", () => {
  for (const role of ["editor", "producer", "viewer", "researcher", "administrator", undefined]) {
    assert.equal(canSort({ head: { document: {} }, headerContext: { role } }), ["editor", "producer"].includes(role));
  }
  assert.equal(canSort({ headerContext: { role: "producer" } }), false);
  assert.equal(canSort(undefined), false);
});
test("Back removes only the sorting address, idempotently", () => {
  const url = "https://local.example/next/?project=p&z11-state=stash&other=1#row";
  assert.equal(scriptAddress(sortingAddress(url)), url);
  assert.equal(scriptAddress(scriptAddress(sortingAddress(url))), url);
});
test("normal presentation has no pending changes or selection", () => {
  const view = sortingBarModel();
  assert.equal(view.pending, false);
  assert.equal(view.changeLine, "No changes yet");
  assert.equal(view.selectionLine, "No rows selected");
  assert.equal(view.noUndo, true);
  assert.equal(view.statusUndo, false);
});
test("explicit pending projection counts unique IDs and separates selection", () => {
  const view = sortingBarModel({ changedIds: ["a", "a"], undoDepth: 1, status: "Checked note", statusUndo: true });
  assert.equal(view.changeLine, "1 row changed · Not applied until you accept");
  assert.equal(view.selectionLine, "No rows selected");
  assert.equal(view.noUndo, false);
  assert.equal(view.statusUndo, true);
  assert.equal(sortingBarModel({ changedIds: ["a", "b"], selectedIds: ["a", "a"] }).selectionLine, "1 row selected");
  assert.equal(sortingBarModel({ changedIds: ["a", "b"] }).changeLine, "2 rows changed · Not applied until you accept");
  assert.equal(sortingBarModel({ statusUndo: true }).statusUndo, false);
});
test("only a changed saved note counts, never an already checked note", () => {
  const before = { stash: [{ rows: [{ id: "a", stashChecklist: { completed: true } },
    { id: "b", stashChecklist: { completed: false } }] }],
    stashOutline: [{ rowId: "a", kind: "note" }, { rowId: "b", kind: "note" }] };
  const original = structuredClone(before);
  assert.deepEqual(noteCompletionDelta(before, before, ""), {});
  const proposed = structuredClone(before);
  proposed.stash[0].rows[1].stashChecklist.completed = true;
  const delta = noteCompletionDelta(before, proposed, "Checked test note");
  assert.deepEqual(delta.changedIds, ["b"]);
  assert.equal(sortingBarModel(delta).changeLine, "1 row changed · Not applied until you accept");
  assert.deepEqual(before, original);
});

test("both lifted chrome variants bind every slot at each viewport without sample data", async () => {
  const { renderSortToolbar, renderSortStatus, renderSortBack, sortBarStyles } =
    await import("../../packages/project-service-host/browser/next/z56-sort-bar.js");
  // The generated templates only need these DOM primitives; no browser or action.
  const doc = {
    createTextNode: text => text,
    createElementNS: (_namespace, tag) => ({
      tag, attrs: {}, children: [],
      setAttribute(key, value) { this.attrs[key] = value; },
      append(child) { this.children.push(child); },
    }),
  };
  const text = node => typeof node === "string" ? node : node.children.map(text).join("");
  const buttons = node => typeof node === "string" ? [] :
    [...(node.tag === "button" ? [node] : []), ...node.children.flatMap(buttons)];
  assert.equal(sortBarStyles.length, 5);
  for (const viewport of ["1280x800", "1024x768"]) {
    const normal = renderSortToolbar(doc, viewport);
    const pending = renderSortToolbar(doc, viewport, { changedIds: ["a"], undoDepth: 1 });
    assert.equal(normal.id, "next-sort-toolbar");
    assert.equal(normal.attrs["data-df-variant"], viewport);
    assert.match(text(normal), /SortingNo changes yetNo rows selected/u);
    assert.match(text(pending), /1 row changed · Not applied until you accept/u);
    assert.deepEqual(buttons(normal).map(text), ["Move to…", "Stash selected", "↶ Undo", "Discard all"]);
    assert.equal(buttons(normal)[2].attrs["aria-disabled"], "true");
    assert.equal(buttons(pending)[2].attrs["aria-disabled"], "false");
    const status = renderSortStatus(doc, viewport);
    assert.equal(status.id, "next-sort-status");
    assert.equal(status.attrs["role"], "status");
    assert.equal(status.attrs["aria-live"], "polite");
    assert.match(text(status), /Sorting\. Moves, Stash changes and edits stay pending/u);
    assert.equal(buttons(status).length, 0);
    const pendingStatus = renderSortStatus(doc, viewport, {
      changedIds: ["a"], undoDepth: 1, status: "Checked actual note", statusUndo: true,
    });
    assert.match(text(pendingStatus), /Checked actual noteUndoSpace select/u);
    assert.equal(buttons(pendingStatus).length, 1);
    assert.equal(text(renderSortBack(doc, viewport)), "← Back to script");
  }
});
