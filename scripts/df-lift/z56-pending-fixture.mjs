/* global document */
// Test-only projection: a real authorized seed receipt supplies the baseline.
// Never write the receipt, change a checkbox, or expose a product pending URL.
// The callback is self-contained for page.evaluate; injected dependencies are
// used only by focused Node tests.
export async function pendingFixtureInPage({ action, viewport }, deps) {
  const { currentProject, canSort, noteCompletionDelta, sortingBarModel,
    renderSortToolbar, renderSortStatus, guardSortChrome, doc } = deps ?? {
    ...await import("/next/app.js"),
    ...await import("/next/z56-sort-bar-model.js"),
    ...await import("/next/z56-sort-bar.js"),
    ...await import("/next/z56-sorting.js"),
    doc: document,
  };
  const key = Symbol.for("vera.test.z56-pending");
  const fixture = doc[key];
  const check = (condition, message) => {
    if (!condition) throw Error("wrong seeded state: " + message);
  };
  if (action === "restore" && !fixture) return;
  const saved = currentProject();
  const head = JSON.stringify(saved?.head);
  const body = doc.getElementById("next-sort-body");
  const toolbar = doc.getElementById("next-sort-toolbar");
  const status = doc.getElementById("next-sort-status");
  const variant = node => node.getAttribute("data-df-variant");
  if (action !== "restore") {
    check(canSort(saved), "Sorting requires an authorized editor or producer");
    check(body?.getAttribute("data-z56-state") === "sorting" && toolbar && status, "Sorting chrome missing");
  }
  if (action === "setup") {
    check(!fixture, "pending fixture already installed");
    check(variant(toolbar) === viewport && variant(status) === viewport, "Sorting viewport");
    check(toolbar.querySelector("[data-osub]").textContent === "No changes yet", "expected normal Sorting");
    const before = saved.head.document;
    const proposed = structuredClone(before);
    const rows = new Map((proposed.stash ?? []).flatMap(bundle => bundle.rows ?? []).map(row => [row.id, row]));
    const row = (proposed.stashOutline ?? []).filter(entry => entry.kind === "note")
      .map(entry => rows.get(entry.rowId)).find(note => note && note.stashChecklist?.completed !== true &&
        typeof note.text === "string" && note.text.trim());
    check(row, "saved fixture has no unchecked named note");
    row.stashChecklist = { ...row.stashChecklist, completed: true };
    // r36 stName(e, 40), cmQ and srtCommit: derive the preview copy from the
    // actual saved note, not from the reference sample.
    const note = row.text.replace(/\s+/gu, " ").trim();
    const label = note.length > 40 ? note.slice(0, 39).trimEnd() + "…" : note;
    const delta = noteCompletionDelta(before, proposed, `Checked “${label}”. Pending until you accept.`);
    check(delta.changedIds?.length === 1 && delta.changedIds[0] === row.id, "expected exactly one saved note delta");
    const model = sortingBarModel(delta);
    const pendingToolbar = renderSortToolbar(doc, viewport, delta);
    const pendingStatus = renderSortStatus(doc, viewport, delta);
    const unguardToolbar = guardSortChrome(pendingToolbar);
    const unguardStatus = guardSortChrome(pendingStatus);
    // Keep the original live nodes and their handlers; don't mount a second
    // shell or change footer display ownership. Restore before resizing.
    doc[key] = { head, body, list: body.innerHTML, toolbar, status, pendingToolbar, pendingStatus,
      unguardToolbar, unguardStatus, model, viewport };
    toolbar.replaceWith(pendingToolbar);
    status.replaceWith(pendingStatus);
    return { changedId: row.id, status: model.status };
  }
  check(fixture, "pending fixture not installed");
  const sameMount = body === fixture.body && toolbar === fixture.pendingToolbar && status === fixture.pendingStatus;
  if (action === "restore") {
    // Always release test-owned handlers, even if verification failed.
    fixture.unguardToolbar();
    fixture.unguardStatus();
    if (toolbar === fixture.pendingToolbar) toolbar.replaceWith(fixture.toolbar);
    else fixture.pendingToolbar.remove();
    if (status === fixture.pendingStatus) status.replaceWith(fixture.status);
    else fixture.pendingStatus.remove();
    delete doc[key];
    check(sameMount, "pending fixture mount changed before restore");
    check(canSort(saved) && head === fixture.head, "saved receipt or role changed");
    check(body.innerHTML === fixture.list, "Sorting list changed");
    return;
  }
  check(action === "verify", "unknown pending fixture action");
  check(sameMount && fixture.viewport === viewport && variant(toolbar) === viewport && variant(status) === viewport,
    "pending mount or viewport changed");
  check(head === fixture.head && body.innerHTML === fixture.list, "saved receipt or Sorting list changed");
  check(toolbar.querySelector("[data-osub]").textContent === fixture.model.changeLine, "pending change line");
  check(toolbar.querySelector("[data-oundo]").getAttribute("aria-disabled") === "false", "pending Undo");
  check(status.querySelector("[data-ostatus]").textContent === fixture.model.status &&
    status.querySelector("[data-ostatusundo]"), "pending status/Undo");
}

export const setupPending = ({ page, viewport }) => page.evaluate(pendingFixtureInPage, { action: "setup", viewport });
export const verifyPending = ({ page, viewport }) => page.evaluate(pendingFixtureInPage, { action: "verify", viewport });
export const restorePending = ({ page, viewport }) => page.evaluate(pendingFixtureInPage, { action: "restore", viewport });
