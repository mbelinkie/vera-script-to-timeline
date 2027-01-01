/* global document */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { withViewerSession } from "./measure-seed.mjs";
import { assertNamedFocus } from "./z81-focus-order.mjs";
import { playedRange } from "../../packages/project-service-host/browser/next/z36-range-model.js";

const frame = "#next-frame";

// Fixture creation and readback go through the enrolled seed page, never /next/.
export async function fixture(page, pathname, method = "GET", body) {
  const result = await page.evaluate(async ({ pathname, method, body }) => {
    const headers = { "X-VERA-Authoring": "1",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method, headers, cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status + " " + JSON.stringify(result.body));
  return result.body;
}

const menuItems = next => next.locator("#next-page-scroller [data-cmt-rm] [data-cmt-rm-item]").evaluateAll(items =>
  items.map(item => [item.getAttribute("data-cmt-rm-item"), item.children[0].textContent, item.children[1]?.textContent ?? "",
    item.hasAttribute("data-z57-unwired")]));
const focused = next => next.evaluate(() => document.activeElement?.getAttribute("data-cmt-rm-item") ??
  document.activeElement?.id ?? document.activeElement?.getAttribute("data-undo"));
// Settled: the writer is idle on a saved revision newer than `from`.
export async function savedAfter(next, from) {
  await next.waitForFunction(from => {
    const state = globalThis.z57Edits();
    return state.message || state.save === "saved" && state.revision > from;
  }, from, { timeout: 15_000 });
  assert.equal(await next.evaluate(() => globalThis.z57Edits().message), "");
}

// Read the saved state in a reloaded second tab, leaving the original
// writer's one-step Undo history intact.
async function reopenedReceipt(next, expected, label) {
  const probe = await next.context().newPage();
  try {
    await probe.setViewportSize(next.viewportSize());
    await probe.goto(next.url());
    await probe.reload({ waitUntil: "commit" });
    await probe.locator(frame + '[data-state="ready"]').waitFor();
    assert.deepEqual(await probe.evaluate(async () => (await import("/next/app.js")).currentProject().head), expected);
    console.log("TL2229 reload PASS: " + label);
  } finally { await probe.close(); }
}

// #1876: a redraw that restyles the page once per bracketed word (about 190 times
// for this script) holds it for seconds, and the save receipt goes unread. A
// count, not a time, so it does not depend on the runner's speed. A healthy Stash
// measures 79 or 80 in CI, so the limit sits between that and the defect's 190+.
async function countRestyles(next) {
  const cdp = await next.context().newCDPSession(next);
  await cdp.send("Performance.enable");
  const read = async () => (await cdp.send("Performance.getMetrics")).metrics.find(metric => metric.name === "RecalcStyleCount").value;
  const before = await read();
  return async label => {
    const count = await read() - before;
    await cdp.detach();
    console.log("Z57 " + label + " redraw restyles:", count);
    assert.ok(count < 120, label + " restyled the page " + count + " times");
  };
}

export default {
  id: "z57-stash-actions",
  async afterLoad({ next }) {
    // The seeded session is an enrolled local Producer: every row's ⋯ is wired, none is open.
    assert.equal(await next.locator("#z20-script [data-rowmenu][data-z20-unwired]").count(), 0);
    assert.ok(await next.locator('#z20-script [data-rowmenu][aria-expanded="false"]').count() > 0);
    assert.equal(await next.locator("[data-cmt-rm]").count(), 0);
  },
  // Stashing writes, so it runs on a copy of the seeded script; the seed itself stays unchanged.
  async afterStates(ctx) {
    for (const [width, height] of [[1280, 800], [1024, 768]]) {
      await runDeleteRangeActions(ctx, { width, height });
      await runSavedActions(ctx, { width, height });
      await runNoteClipActions(ctx, { width, height });
      await assertAccountReadOnly(ctx, { width, height });
      await assertViewerReadOnly(ctx, { width, height });
    }
  },
  async empty({ next, origin, emptyId, emptySaved }) {
    const originalUrl = next.url();
    try {
      await next.goto(origin + "/next/?project=" + emptyId + "&panel=stash");
      await next.locator(frame + '[data-state="ready"]').waitFor();
      await next.locator("[data-cmt-stash] [data-empty]").waitFor();
      assert.equal(await next.locator("[data-cmt-stash] [data-more], [data-smenu], [data-place]").count(), 0);
      assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), emptySaved);
    } finally {
      await next.goto(originalUrl);
      await next.locator(frame + '[data-state="ready"]').waitFor();
    }
  },
  async denied({ denied }) {
    assert.equal(await denied.locator("[data-smenu], [data-place], [data-cmt-rm]").count(), 0);
  },
};

export async function createSavedCopy(page, seed) {
  const copyId = randomUUID();
  assert.notEqual(copyId, seed.document.projectId);
  const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
  copy.id = randomUUID();
  await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
    clientRequestId: randomUUID(), document: copy });
  const original = await fixture(page, `/authoring/projects/${copyId}/document`);
  assert.equal(original.document.projectId, copyId);
  return { copyId, original };
}

// Independent synthetic rows with no references, plus a separate section.
async function runDeleteRangeActions({ next, page, origin, saved: seed, evidence }, size) {
  const copyId = randomUUID();
  const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
  copy.id = randomUUID();
  const heading = title => ({ type: "section", id: randomUUID(), orderKey: randomUUID(), title, version: 1 });
  const row = text => ({ type: "narration", id: randomUUID(), orderKey: randomUUID(), text, version: 1,
    tokens: [...text.matchAll(/\S+/gu)].map(match => ({ id: randomUUID(), value: match[0],
      startOffset: match.index, endOffset: match.index + match[0].length })),
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
      id: randomUUID(), version: 1, kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval",
    }] }, overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [] });
  const [blank, a, b, c, outside] = ["", "Range first", "Range second", "Range third", "Outside section"].map(row);
  const otherHeading = heading("Z57 other section");
  copy.activeDraft.blocks.push(heading("Z57 range fixture"), blank, a, b, c, otherHeading, outside);
  // Preserve a real saved restore boundary so deletion of this otherwise
  // ordinary outside row must be refused by the existing contract.
  const protectedStash = row("Protected saved row");
  assert.ok(Array.isArray(copy.stash) && Array.isArray(copy.stashOutline));
  copy.stash.push({ id: randomUUID(), rows: [protectedStash], supportingItems: [],
    originalGap: { sectionId: otherHeading.id, afterRowId: null, beforeRowId: outside.id } });
  copy.stashOutline.push({ rowId: protectedStash.id, kind: "row", sectionId: null, parentRowId: null });
  await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
    clientRequestId: randomUUID(), document: copy });
  const url = origin + "/next/?project=" + copyId + "&panel=stash";
  const read = () => fixture(page, "/authoring/projects/" + copyId + "/document");
  const original = await read();
  const writes = [];
  const traffic = req => {
    const pathname = new URL(req.url()).pathname;
    if (req.method() === "POST" && pathname === "/authoring/command")
      writes.push(JSON.parse(req.postData()).command);
    if (req.method() === "PUT" && pathname === "/authoring/projects/" + copyId + "/document")
      writes.push("save");
  };
  next.on("request", traffic);
  const open = async () => {
    await next.goto(url);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    await next.evaluate(async () => { globalThis.z57Edits = (await import("/next/app.js")).currentEdits; });
  };
  const button = row => next.locator('[data-rowmenu="' + row.id + '"]');
  const menu = async (row, key) => {
    await button(row).click();
    await next.locator('[data-cmt-rm-item="' + key + '"]').click();
  };
  const toolbar = next.locator("[data-z57-range]");
  const action = key => toolbar.locator('[data-z57-range-action="' + key + '"]');
  const selected = () => next.locator("[data-z57-range-selected]").evaluateAll(nodes =>
    nodes.map(node => node.getAttribute("data-rowband")));
  const unchanged = async (head, count) => {
    assert.deepEqual(await read(), head);
    assert.equal(writes.length, count);
  };
  const dialog = async (click, accept, message) => {
    const pending = next.waitForEvent("dialog");
    const clicking = click();
    const prompt = await pending;
    assert.equal(prompt.type(), "confirm");
    assert.equal(prompt.message(), message);
    await (accept ? prompt.accept() : prompt.dismiss());
    await clicking;
  };
  const history = () => next.evaluate(() => ({ undo: globalThis.z57Edits().undo, redo: globalThis.z57Edits().redo }));
  const saved = async (before, ids, kind) => {
    await savedAfter(next, before.revision);
    const head = await read();
    assert.equal(head.revision, before.revision + 1);
    assert.deepEqual(writes.slice(-2).map(item => item === "save" ? item : item.kind), [kind, "save"]);
    assert.deepEqual(writes.at(-2).rowIds, ids);
    assert.deepEqual(head.document.activeDraft.blocks.map(block => block.id),
      before.document.activeDraft.blocks.filter(block => !ids.includes(block.id)).map(block => block.id));
    for (const id of ids) await next.locator('[data-rowband="' + id + '"]').waitFor({ state: "detached" });
    return head;
  };
  const undo = async (before, fromKeyboard = false) => {
    if (fromKeyboard) await next.keyboard.press("ControlOrMeta+z");
    else await next.locator("#next-z11-row2 [data-undo]").click();
    await savedAfter(next, before.revision);
    const head = await read();
    assert.deepEqual(head.document, original.document);
    if (!fromKeyboard) await next.waitForFunction(() =>
      document.activeElement?.matches("#next-z11-row2 [data-undo]"));
    return head;
  };
  const redo = async (before, expected) => {
    await next.keyboard.press("ControlOrMeta+Shift+z");
    await savedAfter(next, before.revision);
    const head = await read();
    assert.deepEqual(head.document, expected.document);
    return head;
  };
  try {
    await next.setViewportSize(size);
    await open();
    await button(blank).click();
    assert.deepEqual((await menuItems(next)).find(item => item[0] === "delete"),
      ["delete", "Delete row", "Empty row. Undo stays available.", false]);
    await next.screenshot({ path: path.join(evidence, "z57-row-menu-" + size.width + ".png") });
    await next.locator('[data-cmt-rm-item="delete"]').click();
    const deletedBlank = await saved(original, [blank.id], "delete_rows");
    assert.deepEqual((await history()).undo, [{ label: "Delete row" }]);
    assert.equal(writes.length, 2);
    assert.deepEqual(deletedBlank.document.stash, original.document.stash);
    // Keyboard Undo returns to the restored row; toolbar Undo deliberately
    // retains toolbar focus (including for repeated Undo).
    let head = await undo(deletedBlank, true);
    await next.waitForFunction(id => document.activeElement?.id === "rm-" + id, blank.id);
    const redone = await redo(head, deletedBlank);
    await next.waitForFunction(() => document.activeElement?.matches("#next-z11-row2 [data-undo]"));
    head = await undo(redone);

    const beforeCancel = writes.length;
    await button(a).click();
    await dialog(() => next.locator('[data-cmt-rm-item="delete"]').click(), false, "Delete this row?");
    await unchanged(head, beforeCancel);
    assert.equal(await focused(next), "rm-" + a.id);
    await button(a).click();
    await dialog(() => next.locator('[data-cmt-rm-item="delete"]').click(), true, "Delete this row?");
    const deletedA = await saved(head, [a.id], "delete_rows");
    assert.deepEqual((await history()).undo, [{ label: "Delete row" }]);
    head = await undo(deletedA);

    const beforeRefusal = writes.length;
    const historyBeforeRefusal = await history();
    await button(outside).click();
    await dialog(() => next.locator('[data-cmt-rm-item="delete"]').click(), true, "Delete this row?");
    await next.waitForFunction(() => /restore boundary/u.test(globalThis.z57Edits().message));
    assert.deepEqual(writes.slice(beforeRefusal), [{ kind: "delete_rows", rowIds: [outside.id] }]);
    assert.deepEqual(await read(), head);
    assert.deepEqual(await history(), historyBeforeRefusal);
    await button(outside).waitFor();

    const start = async row => { await menu(row, "range"); await toolbar.waitFor(); };
    const count = writes.length;
    await start(a);
    assert.deepEqual(await selected(), [a.id]);
    assert.ok(await action("delete").isDisabled());
    await button(outside).click();
    assert.match(await toolbar.locator('[role="status"]').innerText(), /one section/);
    assert.deepEqual(await selected(), [a.id]);
    assert.ok(await action("delete").isDisabled());
    await button(c).click();
    assert.deepEqual(await selected(), [a.id, b.id, c.id]);
    assert.match(await toolbar.locator('[role="status"]').innerText(), /3 rows selected/);
    assert.equal(await action("delete").innerText(), "Delete group");
    assert.ok(await action("stash-group").isEnabled());
    const toolbarBox = await toolbar.boundingBox();
    assert.ok(toolbarBox && toolbarBox.x >= 0 && toolbarBox.y >= 0 &&
      toolbarBox.x + toolbarBox.width <= size.width && toolbarBox.y + toolbarBox.height <= size.height,
      "range toolbar must be within viewport");
    for (const key of ["delete", "stash-group", "cancel"]) {
      const box = await action(key).boundingBox();
      assert.ok(box && box.x >= 0 && box.y >= 0 &&
        box.x + box.width <= size.width && box.y + box.height <= size.height, "visible range action " + key);
    }
    await next.screenshot({ path: path.join(evidence, "z57-active-range-" + size.width + ".png") });
    await next.keyboard.press("Escape");
    await toolbar.waitFor({ state: "detached" });
    await unchanged(head, count);
    await start(a);
    // Row 2's structural wrapper is display: contents, so it has no
    // pointer target. Click the visible, non-action project title instead.
    await next.locator("[data-toptitle]").click();
    await toolbar.waitFor({ state: "detached" });
    assert.deepEqual(await selected(), []);
    await unchanged(head, count);

    await start(c);
    await next.keyboard.press("ArrowUp");
    await next.keyboard.press("ArrowUp");
    await next.keyboard.press("Enter");
    assert.deepEqual(await selected(), [a.id, b.id, c.id]);
    await dialog(() => action("delete").click(), false, "Delete 3 selected rows?");
    await unchanged(head, count);
    await start(a);
    await button(c).click();
    await dialog(() => action("delete").click(), true, "Delete 3 selected rows?");
    const deletedGroup = await saved(head, [a.id, b.id, c.id], "delete_rows");
    assert.deepEqual((await history()).undo, [{ label: "Delete group" }]);
    head = await undo(deletedGroup);
    const groupRedone = await redo(head, deletedGroup);
    head = await undo(groupRedone);

    await start(a);
    await button(c).click();
    await action("stash-group").click();
    const stashed = await saved(head, [a.id, b.id, c.id], "stash_group_rows");
    const groupCommand = writes.at(-2);
    assert.notEqual(groupCommand.bundleId, groupCommand.groupId);
    assert.deepEqual(stashed.document.stash.find(item => item.id === groupCommand.bundleId)?.rows.map(row => row.id),
      [a.id, b.id, c.id]);
    assert.deepEqual(stashed.document.stashGroups.find(group => group.id === groupCommand.groupId)?.rowIds,
      [a.id, b.id, c.id]);
    await next.locator('[data-z44-group="' + groupCommand.groupId + '"]').waitFor();
    const fold = next.locator('[data-z44-group-fold="' + groupCommand.groupId + '"]');
    const members = next.locator('[data-z44-group-id="' + groupCommand.groupId + '"]');
    assert.equal(await members.count(), 3);
    await fold.click();
    assert.equal(await fold.getAttribute("aria-expanded"), "false");
    assert.equal(await members.count(), 1);
    await fold.press("Enter");
    assert.equal(await members.count(), 3);
    assert.deepEqual(await fixture(page, "/authoring/projects/" + copyId + "/document"), stashed);
    assert.deepEqual((await history()).undo, [{ label: "Stash group" }]);
    head = await undo(stashed);
    await start(a);
    await button(a).click();
    assert.ok(await action("stash-group").isDisabled());
    await action("cancel").click();
    await toolbar.waitFor({ state: "detached" });

    // Reload proves the acknowledged head, independently of session-local Undo.
    await button(blank).click();
    await next.locator('[data-cmt-rm-item="delete"]').click();
    const final = await saved(head, [blank.id], "delete_rows");
    await next.reload();
    await next.locator(frame + '[data-state="ready"]').waitFor();
    assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), final);
    assert.deepEqual(await read(), final);
    assert.equal(await button(blank).count(), 0);
    console.log("Z57 #1855 delete/range/Undo/Redo/reopen " + size.width + "x" + size.height +
      " synthetic project " + copyId + " revision " + final.revision);
  } finally {
    next.off("request", traffic);
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame + '[data-state="ready"]').waitFor();
  }
}

async function assertViewerReadOnly({ browser, viewer, origin, projectId, saved }, size) {
  await withViewerSession(browser, { viewer, origin, projectId, saved }, async session => {
    const next = await session.context.newPage();
    try {
      const writes = [];
      next.on("request", req => {
        const pathname = new URL(req.url()).pathname;
        if (pathname === "/authoring/command" || req.method() === "PUT") writes.push(req.method());
      });
      await next.setViewportSize(size);
      await next.goto(session.origin + "/next/?project=" + projectId);
      await next.locator(frame + '[data-state="ready"]').waitFor();
      const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
      assert.equal(receipt.headerContext.role, "viewer");
      assert.deepEqual(receipt.head, saved);
      assert.equal(await next.locator("[data-rowmenu], [data-cmt-rm], [data-z57-range]").count(), 0);
      assert.deepEqual(writes, []);
    } finally { await next.close(); }
  });
}

async function runSavedActions({ next, page, origin, saved: seed }, size) {
    const { copyId, original } = await createSavedCopy(page, seed);
    const row = original.document.activeDraft.blocks.find(block => block.type === "narration" && !block.plainDirection && block.text.length > 20);
    await next.setViewportSize(size);
    await next.goto(origin + "/next/?project=" + copyId + "&panel=stash");
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    await next.evaluate(async () => { globalThis.z57Edits = (await import("/next/app.js")).currentEdits; });
    const button = next.locator(`#z20-script [data-rowmenu="${row.id}"]`);
    const rowMenuId = "rm-" + row.id.replace(/[^A-Za-z0-9_-]/gu, "_");

    // The ⋯ opens r36's menu with Stash first and focused.
    await button.focus();
    await next.keyboard.press("Enter");
    assert.equal(await button.getAttribute("aria-expanded"), "true");
    assert.deepEqual(await menuItems(next), [
      ["stash", "Stash", "Leaves the script and build. Returns as a row (edited).", false],
      ["music", "Add audio bed starting in this row", "", false],
      ["delete", "Delete row", "Asks first.", false],
      ["range", "Select range", "This row starts the range; the next row you choose in this section ends it.", false],
    ]);
    assert.equal(await focused(next), "stash");
    await next.keyboard.press("ArrowUp");
    assert.equal(await focused(next), "range");
    await next.keyboard.press("ArrowDown");
    assert.equal(await focused(next), "stash");

    // Keyboard and pointer both open the picker. Cancelling restores the row trigger.
    const picker = next.getByRole("dialog", { name: /Add audio bed at the start of/u });
    const audio = next.getByRole("menuitem", { name: /Add audio bed starting in this row/u });
    for (const activation of ["Enter", "Space", "pointer"]) {
      if (activation !== "Enter") await button.click();
      await next.keyboard.press("ArrowDown");
      assert.equal(await focused(next), "music");
      assert.equal(await audio.count(), 1);
      if (activation === "pointer") await audio.click();
      else await next.keyboard.press(activation);
      await picker.waitFor();
      assert.equal(await next.locator("[data-cmt-rm]").count(), 0);
      await next.keyboard.press("Escape");
      await picker.waitFor({ state: "detached" });
      assert.equal(await focused(next), rowMenuId);
    }
    assert.deepEqual(await fixture(page, `/authoring/projects/${copyId}/document`), original);
    await button.click();
    await next.keyboard.press("Escape");
    assert.equal(await next.locator("[data-cmt-rm]").count(), 0);
    assert.equal(await button.getAttribute("aria-expanded"), "false");
    assert.equal(await focused(next), rowMenuId);

    // Leaving the menu for editable prose must release the arrow keys.
    const prose = next.locator(`[data-prose="${row.id}"]`);
    await button.click();
    await prose.focus();
    await next.keyboard.press("ArrowDown");
    assert.ok(await prose.evaluate(element => element === document.activeElement));
    assert.equal(await button.getAttribute("aria-expanded"), "false");

    // Clicking the trigger a second time closes the menu without reopening it.
    await button.click();
    await button.click();
    assert.equal(await next.locator("[data-cmt-rm]").count(), 0);

    // A press outside closes it too.
    await button.click();
    assert.equal(await next.locator("[data-cmt-rm]").count(), 1);
    await next.mouse.click(600, 120);
    assert.equal(await next.locator("[data-cmt-rm]").count(), 0);

    // Stash: the row leaves the script for Stash, saved as one Undo step.
    const from = await next.evaluate(() => globalThis.z57Edits().revision);
    await button.click();
    const restyles = await countRestyles(next);
    await next.locator('[data-cmt-rm-item="stash"]').click();
    await savedAfter(next, from);
    await restyles("Stash");
    let head = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.ok(!head.document.activeDraft.blocks.some(block => block.id === row.id));
    assert.ok(head.document.stash.some(bundle => bundle.rows.some(saved => saved.id === row.id)));
    await next.locator(`#z20-script [data-rowmenu="${row.id}"]`).waitFor({ state: "detached" });
    await next.locator(`[data-df-family="z44-stash"] [data-sitem="${row.id}"]`).waitFor();
    const title = await next.locator("#next-z11-row2 [data-undo]").getAttribute("title");
    assert.match(title, /^Undo Stash “.+” \(Cmd\/Ctrl\+Z\)$/u);
    await next.waitForFunction(() => document.activeElement?.hasAttribute("data-undo"));

    // All return actions use this synthetic copy, never the common seed.
    const trigger = next.locator(`[data-cmt-stash] [data-more="${row.id}"]`);
    const edit = async () => {
      await trigger.click();
      await next.locator('[data-smenu] [data-sact="edit"]').click();
      const modal = next.locator("dialog.stash-row-editor");
      await modal.waitFor();
      await next.waitForFunction(() => {
        const save = document.querySelector("dialog.stash-row-editor .stash-row-editor__save");
        return save && !save.disabled;
      });
      const prose = modal.locator("[data-narration-editor]").first();
      await prose.waitFor();
      await prose.press("End");
      await next.keyboard.type(" extra words");
      return modal;
    };
    let editor = await edit();
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await editor.waitFor({ state: "detached" });
    assert.deepEqual(await fixture(page, "/authoring/projects/" + copyId + "/document"), head);
    // The footer Cancel discards immediately; closing a dirty editor prompts.
    editor = await edit();
    await editor.getByRole("button", { name: "Close saved row editor", exact: true }).click();
    await editor.getByRole("button", { name: "Don’t save", exact: true }).click();
    await editor.waitFor({ state: "detached" });
    assert.deepEqual(await fixture(page, "/authoring/projects/" + copyId + "/document"), head);
    editor = await edit();
    await editor.locator(".stash-row-editor__save").click();
    await savedAfter(next, head.revision);
    const edited = await fixture(page, "/authoring/projects/" + copyId + "/document");
    const changedRow = edited.document.stash.flatMap(bundle => bundle.rows).find(saved => saved.id === row.id);
    assert.ok(changedRow.text.includes(" extra words"));
    assert.deepEqual(edited.document.activeDraft, head.document.activeDraft);
    await reopenedReceipt(next, edited, "Edit row");
    await next.locator("#next-z11-row2 [data-undo]").click();
    await savedAfter(next, edited.revision);
    const editUndone = await fixture(page, "/authoring/projects/" + copyId + "/document");
    assert.deepEqual(editUndone.document, head.document);
    head = editUndone;
    const dialog = next.locator("[data-place]");
    const openChooser = async action => {
      await trigger.focus();
      await next.keyboard.press("Enter");
      const item = next.locator(`[data-smenu] [data-sact="${action}"]`);
      assert.equal(await item.and(next.getByRole("menuitem")).count(), 1);
      await item.focus();
      await next.keyboard.press("Enter");
      await dialog.waitFor();
      assert.equal(await dialog.getAttribute("aria-modal"), "true");
    };
    await openChooser("place");
    assert.equal(await dialog.and(next.getByRole("dialog", { name: "Place in script", exact: true })).count(), 1);
    const checked = dialog.getByRole("radio", { checked: true });
    assert.equal(await checked.evaluate(el => el === document.activeElement), true);
    await next.keyboard.press("ArrowDown");
    assert.equal(await dialog.getByRole("radio", { checked: true }).evaluate(el => el === document.activeElement), true);
    const go = dialog.locator("[data-placego]");
    const search = dialog.locator("[data-placeq]");
    await go.focus();
    await next.keyboard.press("Tab");
    await assertNamedFocus(next, { locator: search, role: "searchbox", name: "Filter destinations by row or section text" },
      "Stash chooser forward wrap");
    await next.keyboard.press("Shift+Tab");
    await assertNamedFocus(next, { locator: go, role: "button", name: "Place here" }, "Stash chooser reverse wrap");
    await dialog.locator("[data-placeq]").fill("zzzz-no-such-destination-1164");
    assert.equal(await dialog.locator("[data-placenone]").count(), 1);
    assert.ok(await dialog.locator("[data-placego]").isDisabled());
    await next.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    assert.deepEqual(await fixture(page, `/authoring/projects/${copyId}/document`), head);

    // Restore a saved row through a real selectable gap and undo the restore.
    await openChooser("place");
    await dialog.locator("[data-placego]").click();
    await savedAfter(next, head.revision);
    const placed = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.ok(placed.document.activeDraft.blocks.some(block => block.id === row.id));
    assert.ok(!placed.document.stash.some(bundle => bundle.rows.some(saved => saved.id === row.id)));
    await dialog.waitFor({ state: "detached" });
    await button.waitFor();
    await next.locator("#next-z11-row2 [data-undo]").click();
    await savedAfter(next, placed.revision);
    const restashed = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.deepEqual(restashed.document, head.document);
    await trigger.waitFor();

    // Copy into script creates a fresh row and leaves the original in Stash.
    await openChooser("copy");
    const copyCount = await dialog.locator("[data-placecount]").textContent();
    assert.equal(copyCount.trim(), "Places 1 new row. The original stays in Stash.");
    await dialog.locator("[data-placego]").click();
    await savedAfter(next, restashed.revision);
    const copied = await fixture(page, `/authoring/projects/${copyId}/document`);
    const oldIds = new Set(head.document.activeDraft.blocks.map(block => block.id));
    const added = copied.document.activeDraft.blocks.filter(block => !oldIds.has(block.id));
    assert.equal(added.length, Number(copyCount.match(/Places (\d+) new row/u)[1]));
    assert.notEqual(added[0].id, row.id);
    assert.equal(added[0].text, row.text);
    assert.deepEqual(copied.document.stash, head.document.stash);
    await dialog.waitFor({ state: "detached" });
    await next.locator("#next-z11-row2 [data-undo]").click();
    await savedAfter(next, copied.revision);
    const copyUndone = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.deepEqual(copyUndone.document, head.document);
    await trigger.waitFor();

    // Undo puts it back exactly, with focus on its ⋯ again.
    await next.keyboard.press("ControlOrMeta+z");
    await savedAfter(next, copyUndone.revision);
    const restored = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.deepEqual(restored.document, original.document);
    await next.locator(`#z20-script [data-rowmenu="${row.id}"]`).waitFor();
    await next.waitForFunction(id => document.activeElement?.id === id, rowMenuId);

    // Crossing the breakpoint rebuilds the page scroller; every ⋯ still opens its menu there.
    const alternate = size.width === 1280 ? { width: 1024, height: 768 } : { width: 1280, height: 800 };
    await next.setViewportSize(alternate);
    await next.locator(`#z20-script [data-df-variant="${alternate.width}x${alternate.height}"]`).first().waitFor();
    await button.click();
    assert.equal(await next.locator("#next-page-scroller [data-cmt-rm]").count(), 1);
    assert.equal(await focused(next), "stash");
    await next.keyboard.press("Escape");
    // A menu open while the viewport changes closes rather than being left behind.
    await button.click();
    await next.setViewportSize(size);
    await next.locator(`#z20-script [data-df-variant="${size.width}x${size.height}"]`).first().waitFor();
    assert.equal(await next.locator("[data-cmt-rm]").count(), 0);
    assert.equal(await button.getAttribute("aria-expanded"), "false");

    // Typing, then clicking a ⋯: leaving the prose redraws the page under the press,
    // and the menu still opens on the redrawn ⋯ with Stash focused.
    const typed = await next.evaluate(() => globalThis.z57Edits().revision);
    await prose.focus();
    await prose.evaluate(element => {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      range.collapse(false);
      element.ownerDocument.getSelection().removeAllRanges();
      element.ownerDocument.getSelection().addRange(range);
    });
    await next.keyboard.type(" ahoy");
    await savedAfter(next, typed);
    await next.locator(`#z20-script [data-rowmenu="${row.id}"]`).click();
    await next.locator("#next-page-scroller [data-cmt-rm]").waitFor({ timeout: 5_000 });
    await next.waitForFunction(() => document.activeElement?.getAttribute("data-cmt-rm-item") === "stash");
    assert.equal(await next.locator(`#z20-script [data-rowmenu="${row.id}"]`).getAttribute("aria-expanded"), "true");
    await next.keyboard.press("Escape");

    // A fresh saved return must survive reload (Undo history is session-local).
    const preReturn = await fixture(page, `/authoring/projects/${copyId}/document`);
    const beforeBlocks = preReturn.document.activeDraft.blocks;
    const sourceIndex = beforeBlocks.findIndex(block => block.id === row.id);
    assert.ok(sourceIndex >= 0, "typed row is still in the saved Draft before Stash");
    assert.equal(beforeBlocks[sourceIndex].text, row.text + " ahoy", "all queued typing reached the saved GET");
    assert.equal(preReturn.revision, await next.evaluate(() => globalThis.z57Edits().revision), "saved GET matches the settled writer revision");
    const sourceSection = beforeBlocks.slice(0, sourceIndex).findLast(block => block.type === "section")?.id ?? null;
    const originalGap = { sectionId: sourceSection,
      afterRowId: beforeBlocks[sourceIndex - 1]?.type === "section" ? null : beforeBlocks[sourceIndex - 1]?.id ?? null,
      beforeRowId: beforeBlocks[sourceIndex + 1]?.type === "section" ? null : beforeBlocks[sourceIndex + 1]?.id ?? null };
    await button.click();
    await next.locator('[data-cmt-rm-item="stash"]').click();
    await savedAfter(next, preReturn.revision);
    const savedStash = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.equal(savedStash.revision, preReturn.revision + 1, "second Stash has its own saved revision");
    assert.ok(!savedStash.document.activeDraft.blocks.some(block => block.id === row.id), "second Stash removed the typed row from saved Draft");
    const bundle = savedStash.document.stash.find(item => item.rows.some(saved => saved.id === row.id));
    assert.ok(bundle, "second Stash saved the typed row in a bundle");
    assert.deepEqual(bundle.originalGap, originalGap, "bundle records the real source gap");
    assert.equal(bundle.rows.find(saved => saved.id === row.id).text, beforeBlocks[sourceIndex].text);
    await trigger.waitFor();
    await openChooser("place");
    const gaps = await dialog.locator("[data-gap]").evaluateAll(nodes =>
      nodes.map(node => JSON.parse(node.getAttribute("data-gap"))));
    const selectedIndex = gaps.findIndex(([sectionId]) => sectionId !== sourceSection);
    assert.ok(selectedIndex >= 0, "fixture supplies a different destination section");
    await dialog.locator("[data-gap]").nth(selectedIndex).locator("input").check();
    const [sectionId, afterRowId, beforeRowId] = gaps[selectedIndex];
    await dialog.locator("[data-placego]").click();
    await savedAfter(next, savedStash.revision);
    const returned = await fixture(page, `/authoring/projects/${copyId}/document`);
    const blocks = returned.document.activeDraft.blocks;
    const index = blocks.findIndex(block => block.id === row.id);
    assert.ok(index >= 0);
    assert.equal(blocks.filter(block => block.id === row.id).length, 1);
    assert.equal(blocks[index].text, preReturn.document.activeDraft.blocks.find(block => block.id === row.id).text);
    const heading = blocks.slice(0, index).findLast(block => block.type === "section");
    assert.equal(heading?.id ?? null, sectionId);
    assert.equal(blocks[index - 1]?.type === "section" ? null : blocks[index - 1]?.id ?? null, afterRowId);
    assert.equal(blocks[index + 1]?.type === "section" ? null : blocks[index + 1]?.id ?? null, beforeRowId);
    assert.ok(!returned.document.stash.some(item => item.rows.some(saved => saved.id === row.id)));
    await next.reload();
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    await button.waitFor();
    assert.equal(await trigger.count(), 0);
    const reloaded = await next.evaluate(async () => (await import("/next/app.js")).currentProject().head);
    assert.deepEqual(reloaded, returned);
    assert.deepEqual(await fixture(page, `/authoring/projects/${copyId}/document`), returned);
    console.log("Z57 saved return and reopen " + size.width + "x" + size.height + " revision " + returned.revision);

    // The common synthetic seed also has saved Stash items. A single physical
    // click after typing must open the menu on the live (redrawn) trigger.
    await next.evaluate(async () => { globalThis.z57Edits = (await import("/next/app.js")).currentEdits; });
    const otherTrigger = next.locator("[data-cmt-stash] [data-more]:not([data-z44-unwired])").first();
    await otherTrigger.waitFor();
    const otherId = await otherTrigger.getAttribute("data-more");
    const liveTrigger = next.locator(`[data-cmt-stash] [data-more="${otherId}"]`);
    await prose.focus();
    await prose.evaluate(element => {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      range.collapse(false);
      element.ownerDocument.getSelection().removeAllRanges();
      element.ownerDocument.getSelection().addRange(range);
    });
    await next.keyboard.type(" again");
    await savedAfter(next, returned.revision);
    const typedHead = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.equal(typedHead.document.activeDraft.blocks.find(block => block.id === row.id).text, row.text + " ahoy again");
    assert.ok(await prose.evaluate(el => el === document.activeElement));
    await liveTrigger.evaluate(el => { globalThis.z57PriorTrigger = el; });
    await liveTrigger.click();
    const liveMenu = next.locator(`[data-smenu="${otherId}"]`);
    await next.waitForFunction(() => !globalThis.z57PriorTrigger.isConnected);
    await liveMenu.waitFor();
    assert.equal(await next.locator("[data-smenu]").count(), 1);
    assert.equal(await liveTrigger.getAttribute("aria-expanded"), "true");
    await next.waitForFunction(() => document.activeElement?.getAttribute("data-sact") === "delete");
    assert.deepEqual(await fixture(page, `/authoring/projects/${copyId}/document`), typedHead);
    await next.keyboard.press("Escape");
    await liveMenu.waitFor({ state: "detached" });
    assert.ok(await liveTrigger.evaluate(el => el === document.activeElement));
    await liveTrigger.click();
    await liveMenu.waitFor();
    await liveTrigger.click();
    await liveMenu.waitFor({ state: "detached" });
    assert.deepEqual(await fixture(page, `/authoring/projects/${copyId}/document`), typedHead);


    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
}

// The actual seed contains a parent note with footage, a completed child note,
// an unfinished grandchild and an unfinished clip. Each viewport uses its own
// disposable copy, and the measured common seed is untouched.
async function runNoteClipActions({ next, page, origin, saved: seed }, size) {
  const { copyId, original } = await createSavedCopy(page, seed);
  const path = "/authoring/projects/" + copyId + "/document";
  const rows = doc => new Map(doc.stash.flatMap(bundle => bundle.rows).map(row => [row.id, row]));
  const sourceRows = rows(original.document);
  const parent = [...sourceRows.values()].find(row => row.attachedFootage?.clip);
  assert.ok(parent, "seed has an attached-footage note");
  const outline = original.document.stashOutline;
  const children = outline.filter(entry => entry.parentRowId === parent.id);
  const child = children.find(entry => entry.kind === "note");
  const clip = children.find(entry => entry.kind === "clip");
  const grandchild = outline.find(entry => entry.parentRowId === child?.rowId);
  assert.ok(child && clip && grandchild, "seed has the real descendant branch");
  assert.equal(sourceRows.get(child.rowId).stashChecklist?.completed, true);
  assert.notEqual(sourceRows.get(grandchild.rowId).stashChecklist?.completed, true);
  assert.notEqual(sourceRows.get(clip.rowId).stashChecklist?.completed, true);
  const existing = new Set(original.document.activeDraft.blocks.map(row => row.id));
  await next.setViewportSize(size);
  await next.goto(origin + "/next/?project=" + copyId + "&panel=stash");
  await next.locator(frame + '[data-state="ready"]').waitFor();
  await next.evaluate(async () => { globalThis.z57Edits = (await import("/next/app.js")).currentEdits; });
  const dialog = next.locator("[data-place]");
  const open = async id => {
    await next.locator('[data-cmt-stash] [data-more="' + id + '"]').click();
    await next.locator('[data-smenu] [data-sact="place"]').click();
    await dialog.waitFor();
  };
  const undo = async revision => {
    await next.locator("#next-z11-row2 [data-undo]").click();
    await savedAfter(next, revision);
    const restored = await fixture(page, path);
    assert.deepEqual(restored.document, original.document);
    return restored;
  };
  // #2429: use the measured seed's actual nested note/clip branch; the
  // disposable copy must be unchanged by mouse and native keyboard disclosure.
  const stashRoot = next.locator("[data-cmt-stash]");
  const foldNote = id => stashRoot.locator('button[data-z44-note-fold="' + id + '"]');
  const noteItem = id => stashRoot.locator('[data-sitem="' + id + '"]');
  const visibleIds = () => stashRoot.locator("[data-sitem]").evaluateAll(nodes =>
    nodes.map(node => node.getAttribute("data-sitem")));
  const expandedIds = await visibleIds();
  const descendants = id => new Set(outline.filter(entry => {
    for (let ancestor = entry.parentRowId; ancestor; ancestor = outline.find(item => item.rowId === ancestor)?.parentRowId)
      if (ancestor === id) return true;
    return false;
  }).map(entry => entry.rowId));
  const without = (ids, hidden) => ids.filter(id => !hidden.has(id));
  const parentDescendants = descendants(parent.id), childDescendants = descendants(child.rowId);
  assert.ok(parentDescendants.has(grandchild.rowId) && parentDescendants.has(clip.rowId));
  const breakdown = await stashRoot.locator("[data-breakdown]").innerText();
  const checkFold = async (id, expanded) => {
    const button = foldNote(id);
    assert.equal(await button.count(), 1);
    assert.equal(await button.getAttribute("data-z44-unwired"), null);
    assert.equal(await button.getAttribute("data-unavailable-control"), null);
    assert.equal(await button.getAttribute("aria-expanded"), String(expanded));
    assert.equal(await noteItem(id).getAttribute("aria-expanded"), String(expanded));
    assert.equal(await button.innerText(), expanded ? "▾" : "▸");
    assert.match(await button.getAttribute("aria-label"), expanded ? /^Collapse items under /u : /^Expand items under /u);
    assert.notEqual(await button.evaluate(node => getComputedStyle(node, "::after").content), '"Not available yet"');
  };
  await checkFold(parent.id, true);
  await checkFold(child.rowId, true);
  await foldNote(child.rowId).click();
  await checkFold(child.rowId, false);
  assert.deepEqual(await visibleIds(), without(expandedIds, childDescendants));
  await foldNote(parent.id).click();
  await checkFold(parent.id, false);
  assert.deepEqual(await visibleIds(), without(expandedIds, parentDescendants));
  assert.equal(await noteItem(parent.id).locator("[data-foot]").count(), 1);
  assert.equal(await stashRoot.locator("[data-breakdown]").innerText(), breakdown);
  assert.ok(await foldNote(parent.id).evaluate(node => node === document.activeElement));
  await next.keyboard.press("Enter");
  await checkFold(parent.id, true);
  await checkFold(child.rowId, false);
  assert.deepEqual(await visibleIds(), without(expandedIds, childDescendants));
  await next.keyboard.press("Space");
  await checkFold(parent.id, false);
  assert.deepEqual(await visibleIds(), without(expandedIds, parentDescendants));
  await next.keyboard.press("Space");
  await checkFold(parent.id, true);
  await foldNote(child.rowId).focus();
  await next.keyboard.press("Enter");
  await checkFold(child.rowId, true);
  assert.deepEqual(await visibleIds(), expandedIds);
  assert.deepEqual(await fixture(page, path), original);
  console.log("TL2429 note fold/unfold and saved receipt PASS " + size.width + "x" + size.height);
  // #2229: the other Stash menu actions operate on the same disposable saved
  // model, and cancellation and folding must not create a revision.
  const menuAction = async (id, action) => {
    await next.locator('[data-cmt-stash] [data-more="' + id + '"]').click();
    await next.locator('[data-smenu] [data-sact="' + action + '"]').click();
    const auxiliary = next.locator(action === "open" ? ".z55-player[data-z55-stash-player]" : "dialog.z57-stash-dialog");
    await auxiliary.waitFor();
    return auxiliary;
  };
  let auxiliary = await menuAction(parent.id, "detach");
  await auxiliary.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.deepEqual(await fixture(page, path), original);
  assert.ok(await next.locator('[data-more="' + parent.id + '"]').evaluate(el => el === document.activeElement));
  auxiliary = await menuAction(parent.id, "detach");
  await auxiliary.getByRole("button", { name: "Detach footage", exact: true }).click();
  await savedAfter(next, original.revision);
  const detached = await fixture(page, path);
  assert.equal(rows(detached.document).get(parent.id).attachedFootage, undefined);
  assert.ok(rows(detached.document).has(parent.attachedFootage.clip.id));
  for (const id of [child.rowId, grandchild.rowId, clip.rowId]) assert.deepEqual(rows(detached.document).get(id), sourceRows.get(id));
  await reopenedReceipt(next, detached, "Detach footage");
  let commandHead = await undo(detached.revision);
  const clipTitle = sourceRows.get(clip.rowId).payload?.displayName || sourceRows.get(clip.rowId).researchClip?.video?.title || sourceRows.get(clip.rowId).title;
  assert.ok(clipTitle, "independent saved clip has a title");
  const chooseClip = async (id, action, confirm) => {
    const modal = await menuAction(id, action);
    await modal.getByRole("radio", { name: clipTitle, exact: true }).check();
    await modal.getByRole("button", { name: confirm, exact: true }).click();
    await savedAfter(next, commandHead.revision);
    return fixture(page, path);
  };
  const added = await chooseClip(grandchild.rowId, "footage", "Attach");
  assert.equal(rows(added.document).get(grandchild.rowId).attachedFootage.clip.id, clip.rowId);
  assert.ok(!rows(added.document).has(clip.rowId));
  assert.deepEqual(added.document.activeDraft, original.document.activeDraft);
  await reopenedReceipt(next, added, "Add footage");
  commandHead = await undo(added.revision);
  const replaced = await chooseClip(parent.id, "replace", "Replace");
  assert.equal(rows(replaced.document).get(parent.id).attachedFootage.clip.id, clip.rowId);
  assert.ok(rows(replaced.document).has(parent.attachedFootage.clip.id));
  assert.deepEqual(replaced.document.activeDraft, original.document.activeDraft);
  await reopenedReceipt(next, replaced, "Replace footage");
  commandHead = await undo(replaced.revision);
  const savedClip = sourceRows.get(clip.rowId);
  const pin = savedClip.researchClip;
  assert.ok(pin?.clipId && pin.clipVersion, "seed has a versioned Research clip");
  const catalogURL = "/authoring/research/" + copyId + "/projects/" + pin.researchProjectId + "/clips/" + pin.clipId;
  const catalogResponse = next.waitForResponse(response => new URL(response.url()).pathname === catalogURL);
  auxiliary = await menuAction(clip.rowId, "open");
  const response = await catalogResponse;
  const source = response.ok() ? (await response.json()).clip : null;
  if (source?.id === pin.clipId && source.projectId === pin.researchProjectId && source.version === pin.clipVersion) {
    await auxiliary.locator("[data-footage-preview-title]").waitFor();
    assert.equal(await auxiliary.locator("[data-footage-preview-title]").innerText(), "Preview: " + source.video.title);
    const range = source.selection;
    // The player plays this saved use's own trim, not always all that Research logged.
    const played = playedRange({ pin, binding: savedClip.frameBinding ?? null,
      range: savedClip.visualOnlyTiming?.selectedSourceRange ?? null });
    if (/^[A-Za-z0-9_-]{11}$/u.test(source.video?.youtubeVideoId ?? "") &&
        Number.isSafeInteger(range?.exportStartMs) && Number.isSafeInteger(range?.exportEndMs) &&
        range.exportStartMs >= 0 && range.exportEndMs > range.exportStartMs && range.exportEndMs <= 86400000) {
      assert.equal(await auxiliary.locator("[data-footage-preview-range]").innerText(),
        "Saved range: " + (played.startMs / 1000).toFixed(3) + "–" + (played.endMs / 1000).toFixed(3) + " s");
      // Research media is configured for the original seed, so this saved
      // copy can play its catalog range but cannot verify frames for a trim.
      await auxiliary.getByText("Trim is unavailable without verified frames for this saved clip.", { exact: true }).waitFor();
    } else {
      assert.equal(await auxiliary.locator("[data-footage-preview-range]").innerText(), "No supported YouTube video and saved export range.");
      assert.equal(await auxiliary.locator("[data-footage-play]").isDisabled(), true);
    }
  } else {
    await auxiliary.getByText(response.ok() ? "The saved clip version is unavailable from Research." : "Research could not load this saved clip.", { exact: true }).waitFor();
    assert.equal(await auxiliary.locator("[data-footage-play]").isVisible(), false);
  }
  assert.equal(await auxiliary.getByRole("button", { name: /close/i }).count(), 1);
  assert.equal(await auxiliary.getByRole("button", { name: /^(Set in|Set out|Clear out|Save trim)$/u }).count(), 0);
  await auxiliary.getByRole("button", { name: "Close the clip player", exact: true }).click();
  assert.deepEqual(await fixture(page, path), commandHead);
  auxiliary = await menuAction(parent.id, "move");
  const radios = auxiliary.getByRole("radio");
  await radios.first().check();
  await auxiliary.getByRole("button", { name: "Move", exact: true }).click();
  await savedAfter(next, commandHead.revision);
  const relocated = await fixture(page, path);
  const newOutline = relocated.document.stashOutline;
  const newParent = newOutline.find(entry => entry.rowId === parent.id);
  assert.notEqual(newParent.sectionId, outline.find(entry => entry.rowId === parent.id).sectionId);
  for (const id of [child.rowId, grandchild.rowId, clip.rowId]) {
    const entry = newOutline.find(item => item.rowId === id);
    assert.equal(entry.sectionId, newParent.sectionId);
    assert.equal(entry.parentRowId, outline.find(item => item.rowId === id).parentRowId);
  }
  await reopenedReceipt(next, relocated, "Move to section");
  commandHead = await undo(relocated.revision);
  auxiliary = await menuAction(parent.id, "delete");
  await auxiliary.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.deepEqual(await fixture(page, path), commandHead);
  auxiliary = await menuAction(parent.id, "delete");
  await auxiliary.getByRole("button", { name: "Delete", exact: true }).click();
  await savedAfter(next, commandHead.revision);
  const deleted = await fixture(page, path);
  for (const id of [parent.id, child.rowId, clip.rowId, grandchild.rowId]) assert.ok(!rows(deleted.document).has(id));
  assert.deepEqual(deleted.document.activeDraft, original.document.activeDraft);
  await reopenedReceipt(next, deleted, "Delete");
  commandHead = await undo(deleted.revision);
  const group = original.document.stashGroups?.[0];
  if (group) {
    const fold = next.locator('[data-z44-group-fold="' + group.id + '"]');
    const members = next.locator('[data-z44-group-id="' + group.id + '"]');
    assert.equal(await members.count(), group.rowIds.length);
    await fold.click();
    assert.equal(await fold.getAttribute("aria-expanded"), "false");
    assert.equal(await members.count(), 1);
    assert.ok(await fold.evaluate(el => el === document.activeElement));
    await fold.press("Enter");
    assert.equal(await members.count(), group.rowIds.length);
    assert.deepEqual(await fixture(page, path), commandHead);
  }
  const sectionFold = next.locator('[data-z44-section-fold="' + outline.find(entry => entry.rowId === parent.id).sectionId + '"]');
  await sectionFold.click();
  assert.equal(await sectionFold.getAttribute("aria-expanded"), "false");
  assert.equal(await next.locator('[data-cmt-stash] [data-more="' + parent.id + '"]').count(), 0);
  await sectionFold.click();
  assert.equal(await sectionFold.getAttribute("aria-expanded"), "true");
  await next.locator('[data-cmt-stash] [data-more="' + parent.id + '"]').waitFor();
  assert.deepEqual(await fixture(page, path), commandHead);
  console.log("TL2229 section fold/unfold PASS");
  await open(parent.id);
  assert.ok(await dialog.locator("[data-incl]").isChecked());
  await dialog.locator("[data-incl]").uncheck();
  await dialog.locator("[data-placego]").click();
  await savedAfter(next, commandHead.revision);
  const noteOnly = await fixture(page, path);
  const copied = noteOnly.document.activeDraft.blocks.filter(row => !existing.has(row.id));
  assert.equal(copied.length, 1);
  assert.equal(copied[0].text, parent.text);
  assert.notEqual(copied[0].id, parent.id);
  assert.equal(copied[0].stashOrigin.sourceNoteRowId, parent.id);
  assert.ok(copied[0].attachedFootage?.clip);
  assert.notEqual(copied[0].attachedFootage.clip.id, parent.attachedFootage.clip.id);
  assert.deepEqual(copied[0].attachedFootage.clip.researchClip, parent.attachedFootage.clip.researchClip);
  const retained = rows(noteOnly.document);
  assert.equal(retained.get(parent.id).stashChecklist.completed, true);
  assert.deepEqual(retained.get(parent.id).attachedFootage, parent.attachedFootage);
  for (const id of [child.rowId, grandchild.rowId, clip.rowId]) assert.deepEqual(retained.get(id), sourceRows.get(id));
  const restored = await undo(noteOnly.revision);
  await open(parent.id);
  assert.ok(await dialog.locator("[data-incl]").isChecked());
  await dialog.locator("[data-placego]").click();
  await savedAfter(next, restored.revision);
  const branch = await fixture(page, path);
  const placed = branch.document.activeDraft.blocks.filter(row => !existing.has(row.id));
  assert.equal(placed.length, 3, "parent and unfinished grandchild copied, clip moved; checked child skipped");
  assert.ok(placed.some(row => row.stashOrigin?.sourceNoteRowId === parent.id));
  assert.ok(placed.some(row => row.stashOrigin?.sourceNoteRowId === grandchild.rowId));
  assert.ok(placed.some(row => row.id === clip.rowId));
  const afterBranch = rows(branch.document);
  assert.ok(afterBranch.get(parent.id).stashChecklist.completed);
  assert.ok(afterBranch.get(grandchild.rowId).stashChecklist.completed);
  assert.deepEqual(afterBranch.get(child.rowId), sourceRows.get(child.rowId));
  assert.ok(!afterBranch.has(clip.rowId));
  await reopenedReceipt(next, branch, "Place branch");
  const again = await undo(branch.revision);
  await open(clip.rowId);
  assert.equal(await dialog.locator("[data-incl]").count(), 0);
  await dialog.locator("[data-placego]").click();
  await savedAfter(next, again.revision);
  const moved = await fixture(page, path);
  const movedRows = moved.document.activeDraft.blocks.filter(row => !existing.has(row.id));
  assert.equal(movedRows.length, 1);
  assert.equal(movedRows[0].id, clip.rowId);
  assert.deepEqual(movedRows[0].researchClip, sourceRows.get(clip.rowId).researchClip);
  assert.ok(!rows(moved.document).has(clip.rowId));
  await next.reload();
  await next.locator(frame + '[data-state="ready"]').waitFor();
  assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), moved);
  assert.deepEqual(await fixture(page, path), moved);
  await next.goto(origin + "/next/?project=" + seed.document.projectId);
  await next.locator(frame + '[data-state="ready"]').waitFor();
  console.log("Z57 note, descendants and clip saved/reopened " + size.width + "x" + size.height);
}

async function assertAccountReadOnly({ browser, account, projectId, saved, page }, size) {
  // Real synthetic signed-in owner gateway, not a fabricated Viewer role.
  // Account editing is explicitly out of scope in /next/.
  assert.ok(account);
  const context = await browser.newContext({ storageState: account.storageState, viewport: size });
  try {
    const next = await context.newPage();
    const writes = [];
    next.on("request", req => {
      if (req.method() === "GET") return;
      if (req.url() === account.origin + "/authoring/research-media" && req.method() === "POST" &&
          JSON.parse(req.postData() ?? "{}").action === "frame") return;
      writes.push(req.method());
    });
    await next.goto(account.origin + "/next/?project=" + projectId + "&panel=stash");
    await next.locator(frame + '[data-state="ready"]').waitFor();
    const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
    assert.equal(receipt.headerContext.mode, "account");
    assert.equal(receipt.headerContext.role, "producer");
    assert.deepEqual(receipt.head, saved);
    const control = next.locator("[data-cmt-stash] [data-more]").first();
    assert.notEqual(await control.getAttribute("data-z44-unwired"), null);
    await control.focus();
    await next.keyboard.press("Enter");
    assert.equal(await next.locator("[data-smenu], [data-place]").count(), 0);
    const menu = next.locator("#z20-script [data-rowmenu]").first();
    assert.notEqual(await menu.getAttribute("data-z20-unwired"), null);
    await menu.focus();
    await next.keyboard.press("Enter");
    assert.equal(await next.locator("[data-cmt-rm]").count(), 0);
    assert.deepEqual(writes, []);
    assert.deepEqual(await fixture(page, "/authoring/projects/" + projectId + "/document"), saved);
  } finally { await context.close(); }
}
