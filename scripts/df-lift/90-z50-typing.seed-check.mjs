/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const frame = "#next-frame";
const hint = "Return: paragraph · Tab: split row · Esc: leave text";

// Fixture creation and readback go through the enrolled seed page, never /next/.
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

const undoState = next => next.locator("#next-z11-row2 [data-undo]").evaluate(button => ({
  title: button.getAttribute("title"), label: button.getAttribute("aria-label"),
  disabled: button.getAttribute("aria-disabled"), unwired: button.hasAttribute("data-z11-unwired"),
}));
const footNote = next => next.locator('#next-footer [data-zone="2"] [role="status"] .z50-foot-note').count();
// Settled: the writer is idle and its saved row holds the expected text.
const settledAs = async (next, rowId, text) => {
  await next.evaluate(async () => { globalThis.z50Edits = (await import("/next/app.js")).currentEdits; });
  await next.waitForFunction(({ rowId, text }) => {
    const state = globalThis.z50Edits();
    return state?.save === "saved" && state.document.activeDraft.blocks.find(block => block.id === rowId)?.text === text;
  }, { rowId, text }, { timeout: 15_000 }).catch(async error => {
    const state = await next.evaluate(rowId => {
      const state = globalThis.z50Edits();
      return state && { save: state.save, message: state.message, undo: state.undo, revision: state.revision,
        text: state.document.activeDraft.blocks.find(block => block.id === rowId)?.text.slice(-40) };
    }, rowId);
    throw new Error("Z50 not settled as " + JSON.stringify(text.slice(-40)) + ": " + JSON.stringify(state), { cause: error });
  });
};

export default {
  id: "z50-typing",
  async afterLoad({ next }) {
    // The seeded session is an enrolled local Producer: Undo is wired and starts empty.
    assert.deepEqual(await undoState(next), { title: "Nothing to undo in this session",
      label: "Nothing to undo in this session", disabled: "true", unwired: false });
    assert.ok(await next.locator("#z20-script [data-prose][contenteditable=true]").count() > 0);
    assert.equal(await footNote(next), 0);
  },
  // Typing writes, so it runs on a copy of the seeded script; the seed itself stays unchanged.
  async afterStates({ next, page, origin, saved: seed }) {
    const copyId = randomUUID();
    const document = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
    document.id = randomUUID();
    await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: document.title,
      clientRequestId: randomUUID(), document });
    const original = await fixture(page, `/authoring/projects/${copyId}/document`);
    const row = original.document.activeDraft.blocks.find(block => block.type === "narration" &&
      !block.plainDirection && block.text.length > 20);
    await next.setViewportSize({ width: 1280, height: 800 });
    await next.goto(origin + "/next/?project=" + copyId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    const prose = next.locator(`[data-prose="${row.id}"]`);
    assert.match(await prose.getAttribute("aria-label"), /^Narration, editable: ./u);

    // Focus: r36's ring and the footer's keyboard note.
    await prose.focus();
    await prose.evaluate(el => {
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      el.ownerDocument.getSelection().removeAllRanges();
      el.ownerDocument.getSelection().addRange(range);
    });
    assert.equal(await footNote(next), 1);
    assert.equal(await next.locator("#next-footer .z50-foot-note").textContent(), hint);
    assert.deepEqual(await prose.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.outlineStyle, style.outlineWidth, style.outlineColor, style.outlineOffset];
    }), ["solid", "2px", "rgb(184, 147, 63)", "3px"]);

    // Typing: one saved edit, and one Undo step for the word.
    await next.keyboard.type(" ahoy");
    await settledAs(next, row.id, row.text + " ahoy");
    let head = await fixture(page, `/authoring/projects/${copyId}/document`);
    const text = () => head.document.activeDraft.blocks.find(block => block.id === row.id).text;
    assert.equal(text(), row.text + " ahoy");
    assert.ok(head.revision > original.revision);
    assert.equal(await prose.textContent(), row.text + " ahoy");
    assert.deepEqual(await undoState(next), { title: "Undo Edit narration (Cmd/Ctrl+Z)",
      label: "Undo Edit narration (Cmd/Ctrl+Z)", disabled: "false", unwired: false });

    // Return is a paragraph break in the saved text.
    await next.waitForTimeout(1100);
    await next.keyboard.press("Enter");
    await next.keyboard.type("x");
    await settledAs(next, row.id, row.text + " ahoy\nx");
    head = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.equal(text(), row.text + " ahoy\nx");

    // Esc leaves the text; the page redraws from the saved document.
    await next.keyboard.press("Escape");
    await next.locator("#next-footer .z50-foot-note").waitFor({ state: "detached" });
    await next.waitForFunction(id => !document.activeElement?.closest?.(`[data-prose="${id}"]`), row.id);
    // Redrawn from the saved document: the typed word has its own token.
    await next.waitForFunction(id => [...document.querySelectorAll(`[data-prose="${id}"] [data-w]`)].at(-1)?.textContent === "x", row.id, { timeout: 15_000 });
    assert.equal(await next.locator(`[data-prose="${row.id}"]`).textContent(), row.text + " ahoy\nx");
    assert.equal(await next.locator(`[data-prose="${row.id}"] [data-w]`).last().textContent(), "x");

    // Undo from the button: "x" goes; focus stays on Undo, which now names the break.
    await next.locator("#next-z11-row2 [data-undo]").click();
    await settledAs(next, row.id, row.text + " ahoy\n");
    head = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.equal(text(), row.text + " ahoy\n");
    await next.waitForFunction(() => document.activeElement?.hasAttribute("data-undo"), null, { timeout: 15_000 });
    assert.equal((await undoState(next)).title, "Undo Paragraph break (Cmd/Ctrl+Z)");

    // Undo from the keyboard: the break, then the word, back to the exact original.
    await next.keyboard.press("ControlOrMeta+z");
    await settledAs(next, row.id, row.text + " ahoy");
    await next.waitForFunction(([id, text]) => document.querySelector(`[data-prose="${id}"]`)?.textContent === text, [row.id, row.text + " ahoy"]);
    await next.keyboard.press("ControlOrMeta+z");
    await settledAs(next, row.id, row.text);
    await next.waitForFunction(([id, text]) => document.querySelector(`[data-prose="${id}"]`)?.textContent === text, [row.id, row.text]);
    head = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.deepEqual(head.document, original.document);
    assert.equal(await next.locator(`[data-prose="${row.id}"]`).textContent(), row.text);
    assert.equal((await undoState(next)).title, "Nothing to undo in this session");
    assert.equal((await undoState(next)).disabled, "true");
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  },
};
