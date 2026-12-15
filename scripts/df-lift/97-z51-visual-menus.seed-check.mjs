/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { selectText } from "./select-text.mjs";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { randomUUID } from "node:crypto";

// DF-51 (#1158): the visual menus on the seeded /next/ page, as an enrolled local Producer.
const frame = "#next-frame";
const menu = "#next-frame > [data-menu-pop]";

async function fixture(page, pathname, method = "GET", body) {
  const result = await page.evaluate(async ({ pathname, method, body }) => {
    const headers = { "X-VERA-Authoring": "1",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status + " " + JSON.stringify(result.body));
  return result.body;
}

const shown = next => next.locator(menu).evaluate(node => ({
  label: node.getAttribute("aria-label"), role: node.getAttribute("role"), template: node.getAttribute("data-df-lift"),
  heading: node.children[0].textContent,
  items: [...node.querySelectorAll("[role=menuitem]")].map(item => [item.children[0].children[0].textContent,
    item.getAttribute("data-z51-action") ?? (item.hasAttribute("data-z51-unwired") ? "unwired" : "?")]),
}));
const undoTitle = next => next.locator("#next-z11-row2 [data-undo]").getAttribute("title");
// One menu pick: wait for a new saved revision, failing with the writer's message if refused.
async function act(next, run) {
  await next.evaluate(async () => { globalThis.z51Edits = (await import("/next/app.js")).currentEdits; });
  const from = await next.evaluate(() => globalThis.z51Edits().revision);
  await run();
  await next.waitForFunction(from => {
    const state = globalThis.z51Edits();
    return state.message || state.save === "saved" && state.revision > from;
  }, from, { timeout: 15_000 });
  assert.equal(await next.evaluate(() => globalThis.z51Edits().message), "");
}

// The seed's first row (On Camera and a pinned Research footage cutaway) and the
// next row with a Still Image of its own, found by content, never by sample IDs.
const cameraRow = saved => saved.document.activeDraft.blocks.find(block => block.type === "narration" &&
  block.primaryVisualSequence?.slots.some(slot => slot.payload?.kind === "on_camera") &&
  block.primaryVisualSequence.slots.some(slot => slot.payload?.pictureKind === "clip" && slot.payload.researchClip));
const stillRow = saved => saved.document.activeDraft.blocks.find(block => block.type === "narration" &&
  block.primaryVisualSequence?.slots[0]?.payload?.pictureKind === "image" && !block.primaryVisualSequence.slots[0].payload.researchClip);

const toolbar = "[data-cmt-selbar]";
const proseOf = (page, row) => page.locator(`#z20-script [data-prose="${row.id}"]`);
const toolbarKeys = page => page.locator(toolbar + " [data-cmt-selbtn]").evaluateAll(nodes =>
  nodes.map(node => node.getAttribute("data-cmt-selbtn")));
const spoken = row => row.tokens.filter(token => token.spoken !== false);
async function selectWords(next, row, first, last) {
  const words = spoken(row);
  await selectText(next, proseOf(next, row), words[first].startOffset, words[last].endOffset);
  await next.locator(toolbar).waitFor();
}
async function openSelectionMenu(next) {
  await next.locator(toolbar + ' [data-cmt-selbtn="visual"]').click();
  await next.locator(menu).waitFor();
  assert.equal(await next.locator(toolbar).count(), 0);
  assert.equal(await next.evaluate(() => document.getSelection().isCollapsed), true);
  assert.equal(await next.locator(menu).count(), 1);
}
function projectedCards(document, rowId) {
  const rows = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
    console.log(JSON.stringify(projectPrimarySequenceV2(JSON.parse(readFileSync(0, "utf8"))).rows));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(document), encoding: "utf8" }));
  return rows.find(row => row.blockId === rowId).cards;
}

export default {
  id: "z51-visual-menus",
  async afterLoad({ next, saved }) {
    const row = cameraRow(saved);
    const camera = row.primaryVisualSequence.slots.find(slot => slot.payload?.kind === "on_camera");
    const trigger = next.locator(`#z20-script [data-rowid="${row.id}"] [data-vmore="${camera.id}"]`);
    // The card's ⋯ and + Visual are wired: no "Not available yet" marker.
    assert.deepEqual(await trigger.evaluate(button => [...button.attributes].map(a => a.name).filter(name => /unwired/u.test(name))), []);
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");
    const add = next.locator(`#z20-script [data-addvisual="${row.id}"]`);
    assert.equal(await add.getAttribute("data-z35-unwired"), null);
    // r36's + Visual carries no aria-expanded, closed or open (the locked Z35 add zone's markup).
    assert.equal(await add.getAttribute("aria-expanded"), null);

    // On Camera: the model neither changes nor deletes it, so r36's items are shown unwired.
    await trigger.click();
    assert.equal(await trigger.getAttribute("aria-expanded"), "true");
    assert.deepEqual(await shown(next), { label: "On Camera actions", role: "menu", template: "z51-menu",
      heading: "On Camera actions",
      items: [["Change type…", "unwired"], ["Comment", "unwired"], ["Delete", "unwired"]] });
    // Not wired yet: the note shows only on hover.
    const comment = next.locator(menu + " [data-z51-unwired]").nth(1);
    assert.equal(await comment.evaluate(item => getComputedStyle(item, "::after").display), "none");
    await comment.hover();
    assert.deepEqual(await comment.evaluate(item => [getComputedStyle(item, "::after").display, getComputedStyle(item, "::after").content]),
      ["block", '"Not available yet"']);
    await next.keyboard.press("Escape");
    assert.equal(await next.locator(menu).count(), 0);
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");
    assert.equal(await trigger.evaluate(button => document.activeElement === button), true);

    // A pinned Research clip can be deleted but not changed in place by a plain save.
    await next.locator(`#z20-script [data-rowid="${row.id}"] [data-vmore]`).nth(1).click();
    assert.deepEqual((await shown(next)).items, [["Rename…", "unwired"], ["Reselect range", "unwired"], ["Trim", "unwired"],
      ["Change type…", "unwired"], ["Stash", "unwired"], ["Comment", "unwired"], ["Delete", "delete"]]);
    await next.keyboard.press("Escape");

    // A Still Image: Change type… swaps in r36's type list without saving anything.
    const still = stillRow(saved);
    await next.locator(`#z20-script [data-rowid="${still.id}"] [data-vmore]`).first().click();
    assert.equal((await shown(next)).label, "Still Image actions");
    await next.locator(menu + ' [data-z51-action="type"]').click();
    assert.deepEqual(await shown(next), { label: "Change type", role: "menu", template: "z51-menu", heading: "Change type",
      items: [["Footage", "unwired"], ["On Camera", "unwired"], ["Web Capture", "unwired"], ["Graphic", "unwired"],
        ["Onscreen Placeholder", "change:placeholder"], ["Need to Find", "change:needfind"], ["Visual Undefined", "change:undefined"]] });
    // Keyboard: arrows move between items.
    await next.keyboard.press("ArrowDown");
    assert.equal(await next.evaluate(() => document.activeElement?.textContent), "Footage");
    await next.keyboard.press("End");
    assert.equal(await next.evaluate(() => document.activeElement?.textContent), "Visual Undefined");
    await next.keyboard.press("Escape");

    await add.hover();
    await add.click();
    const added = await shown(next);
    assert.equal(added.label, "Add a visual");
    assert.deepEqual(added.items.map(([label]) => label), ["Footage", "On Camera", "Still Image", "Web Capture", "Graphic",
      "Onscreen Placeholder", "Need to Find", "Visual Undefined"]);
    // A press outside closes it.
    await next.mouse.click(5, 795);
    assert.equal(await next.locator(menu).count(), 0);
    // So does scrolling the script (r36 onScroll), rather than leaving it floating.
    await add.click();
    assert.equal(await next.locator(menu).count(), 1);
    await next.evaluate(() => { const scroller = document.getElementById("next-page-scroller"); scroller.scrollTop += 40; });
    await next.waitForFunction(selector => !document.querySelector(selector), menu);
    await next.evaluate(() => document.getElementById("next-page-scroller").scrollTo(0, 0));
    // The native gesture selects actual model words, not fabricated UI state.
    await selectWords(next, row, 1, 2);
    assert.deepEqual(await toolbarKeys(next), ["visual", "comment", "stash"]);
    assert.equal(await next.locator(toolbar).getAttribute("aria-label"), "Selected words");
    const inert = next.locator(toolbar + ' [data-cmt-selbtn="comment"]');
    await inert.click();
    assert.equal(await next.locator(toolbar).count(), 1);
    assert.equal(await next.locator(menu).count(), 0);
    await openSelectionMenu(next);
    assert.equal((await shown(next)).label, "Add a visual on “the” … “channel”");
    assert.deepEqual((await shown(next)).items, [
      ["Footage", "unwired"], ["On Camera", "unwired"], ["Still Image", "unwired"],
      ["Web Capture", "unwired"], ["Graphic", "unwired"], ["Onscreen Placeholder", "select:placeholder"],
      ["Need to Find", "select:needfind"], ["Visual Undefined", "select:undefined"]]);
    await next.locator(menu + " [data-z51-unwired]").nth(1).click();
    assert.equal(await next.locator(menu).count(), 1);
    await next.keyboard.press("Home");
    await next.keyboard.press("End");
    assert.equal(await next.evaluate(() => document.activeElement?.textContent), "Visual Undefined");
    await next.keyboard.press("Escape");
    assert.equal(await next.locator(menu).count(), 0);
    await selectWords(next, row, 1, 1);
    await next.keyboard.press("Tab");
    assert.equal(await next.evaluate(() => document.activeElement?.getAttribute("data-cmt-selbtn")), "visual");
    await next.keyboard.press("Enter");
    assert.equal((await shown(next)).label, "Add a visual on “the”");
    await next.keyboard.press("Tab");
    assert.equal(await next.locator(menu).count(), 0);
    await next.mouse.click(5, 795);

    await next.mouse.move(0, 0);
    await next.evaluate(() => document.getElementById("next-page-scroller").scrollTo(0, 0));
  },
  // Changing and deleting write, so they run on a copy of the seeded script.
  async afterStates({ next, page, origin, saved: seed }) {
    const copyId = randomUUID();
    const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
    copy.id = randomUUID();
    await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
      clientRequestId: randomUUID(), document: copy });
    const original = await fixture(page, `/authoring/projects/${copyId}/document`);
    const row = stillRow(original);
    const still = row.primaryVisualSequence.slots[0];
    await next.setViewportSize({ width: 1280, height: 800 });
    await next.goto(origin + "/next/?project=" + copyId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    const head = () => fixture(page, `/authoring/projects/${copyId}/document`);
    const slotOf = async (rowId, slotId) => (await head()).document.activeDraft.blocks.find(block => block.id === rowId)
      .primaryVisualSequence.slots.find(slot => slot.id === slotId);
    const trigger = next.locator(`#z20-script [data-rowid="${row.id}"] [data-vmore="${still.id}"]`);

    // Still Image ⋯ → Change type… → Need to Find: the model keeps the slot and its words.
    await trigger.click();
    await next.locator(menu + ' [data-z51-action="type"]').click();
    await act(next, () => next.locator(menu + ' [data-z51-action="change:needfind"]').click());
    assert.equal((await slotOf(row.id, still.id)).payload.pictureKind, "unresolved_visual");
    assert.equal(await undoTitle(next), "Undo Change type to Need to Find (Cmd/Ctrl+Z)");
    await next.waitForFunction(id => document.activeElement?.getAttribute("data-vmore") === id, still.id);

    // Its ⋯ now names the new type; Delete removes it.
    await trigger.click();
    assert.equal((await shown(next)).label, "Need to Find actions");
    await act(next, () => next.locator(menu + ' [data-z51-action="delete"]').click());
    assert.equal(await slotOf(row.id, still.id), undefined);
    assert.equal(await undoTitle(next), "Undo Delete Need to Find (Cmd/Ctrl+Z)");
    assert.equal(await next.locator(`#z20-script [data-vmore="${still.id}"]`).count(), 0);
    await next.waitForFunction(id => document.activeElement?.getAttribute("data-addvisual") === id, row.id);

    // Undo twice puts the exact saved script back.
    await act(next, () => next.keyboard.press("ControlOrMeta+z"));
    await act(next, () => next.keyboard.press("ControlOrMeta+z"));
    assert.deepEqual((await head()).document, original.document);
    assert.equal(await undoTitle(next), "Nothing to undo in this session");

    // A pinned Research clip deletes, and Undo brings it back. It was the row's last
    // visual, so the model leaves Visual Undefined on its words (D100).
    const camera = cameraRow(original);
    const clip = camera.primaryVisualSequence.slots.find(slot => slot.payload?.researchClip);
    await next.locator(`#z20-script [data-rowid="${camera.id}"] [data-vmore="${clip.id}"]`).click();
    await act(next, () => next.locator(menu + ' [data-z51-action="delete"]').click());
    assert.equal((await slotOf(camera.id, clip.id))?.payload.kind ?? "undefined", "undefined");
    assert.equal(await undoTitle(next), "Undo Delete Footage (Cmd/Ctrl+Z)");
    await act(next, () => next.keyboard.press("ControlOrMeta+z"));
    assert.deepEqual((await head()).document, original.document);

    // Add on real selected words and verify the canonical saved coverage,
    // including the return to the surrounding base; Undo restores all metadata.
    const words = spoken(camera);
    const first = 1, last = 2;
    const before = await head();
    // The saved revision can advance before the asynchronous region redraw and
    // focus restoration finish. Do not start a native drag on the old prose.
    await next.waitForFunction(async revision => {
      const { currentProject } = await import("/next/app.js");
      return currentProject()?.head.revision === revision;
    }, before.revision);
    // Hit the interiors of the target words, not a shared caret boundary where
    // native hit-testing can choose the previous run. The product must snap the
    // partial selection to the exact whole words. afterLoad still tests edges.
    await selectText(next, proseOf(next, camera), words[first].startOffset + 1, words[last].endOffset - 1);
    await next.locator(toolbar).waitFor();
    const selected = await next.evaluate(async () => {
      const { readSelection } = await import("/next/z51-selection-toolbar.js");
      return readSelection(document.getElementById("z20-script"), document.getSelection())?.target;
    });
    assert.deepEqual(selected, { rowId: camera.id, text: camera.text,
      selection: { start: words[first].startOffset, end: words[last].endOffset } }, "native selection snapped to the exact intended words");
    await openSelectionMenu(next);
    assert.equal((await shown(next)).label, "Add a visual on “the” … “channel”");
    const [request] = await Promise.all([
      next.waitForRequest(request => request.method() === "POST" && request.url() === origin + "/authoring/command" &&
        request.postDataJSON()?.command?.kind === "add_visual_on_selection"),
      act(next, () => next.locator(menu + ' [data-z51-action="select:needfind"]').click()),
    ]);
    const sent = request.postDataJSON().command;
    assert.equal(sent.blockId, camera.id);
    assert.equal(sent.startTokenId, words[first].id, "command starts on the first selected word");
    assert.equal(sent.endTokenId, words[last].id, "command ends on the last selected word");
    const changed = await head();
    const beforeRow = before.document.activeDraft.blocks.find(block => block.id === camera.id);
    const afterRow = changed.document.activeDraft.blocks.find(block => block.id === camera.id);
    const oldIds = new Set(beforeRow.primaryVisualSequence.slots.map(slot => slot.id));
    const additions = afterRow.primaryVisualSequence.slots.filter(slot => !oldIds.has(slot.id) &&
      slot.kind === "content" && slot.payload.pictureKind === "unresolved_visual");
    assert.equal(additions.length, 1);
    assert.equal(additions[0].id, sent.slotId);
    assert.equal(additions[0].boundaryBefore.anchor?.tokenId, words[first].id, "saved slot starts on the selected token");
    const projected = projectedCards(changed.document, camera.id).find(card => card.slotId === additions[0].id);
    assert.ok(projected, "saved selection has canonical coverage");
    assert.equal(projected.startTokenIndex, first);
    assert.equal(projected.endTokenIndexExclusive, last + 1);
    assert.equal(spoken(afterRow)[projected.startTokenIndex].id, words[first].id);
    assert.equal(spoken(afterRow)[projected.endTokenIndexExclusive - 1].id, words[last].id);
    assert.equal(await undoTitle(next), "Undo Add Need to Find on selected words (Cmd/Ctrl+Z)");
    await act(next, () => next.keyboard.press("ControlOrMeta+z"));
    assert.deepEqual((await head()).document, before.document);
    assert.equal(await undoTitle(next), "Nothing to undo in this session");

    // A row with no words adds a source-free visual from + Visual.
    const wordless = original.document.activeDraft.blocks.find(block => block.type === "visual_only" && block.state !== "excluded");
    assert.ok(wordless, "the seed has a visuals-only row");
    const add = next.locator(`#z20-script [data-addvisual="${wordless.id}"]`);
    await add.scrollIntoViewIfNeeded();
    await add.click();
    await act(next, () => next.locator(menu + ' [data-z51-action="add:placeholder"]').click());
    const after = (await head()).document.activeDraft.blocks.find(block => block.id === wordless.id);
    assert.notDeepEqual(after, wordless);
    assert.equal(await undoTitle(next), "Undo Add Placeholder (Cmd/Ctrl+Z)");
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  },
};
