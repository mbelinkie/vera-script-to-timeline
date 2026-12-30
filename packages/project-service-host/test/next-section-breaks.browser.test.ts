import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "playwright";
import { expect, it } from "vitest";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { startQaServer } from "../src/serve.js";
import { accountFixture } from "./account-fixture.js";
import { unusedLoopbackPort } from "./loopback-port.js";

// #1854: section breaks in the running rebuilt editor, against the real host and
// its saved documents. An enrolled Editor writes; a second gateway on the same
// database opens the same project for a signed-in Viewer.
type Fixture = Awaited<ReturnType<typeof accountFixture>>;
type Block = ScriptDocumentV2["activeDraft"]["blocks"][number];
const sizes = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }] as const;
const words = ["Morning at the harbor", "The ferry leaves early", "A bell on the pier", "Fog over the channel"];

async function open(size: { width: number; height: number }, texts = words) {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, true);
  try {
    const first = h.document.activeDraft.blocks.find(block => block.type === "narration");
    if (first?.type !== "narration") throw new Error("Expected saved narration");
    const rows = texts.map((text): Block => ({ type: "narration", id: randomUUID(), orderKey: "row-" + text.length + text, text,
      tokens: [...text.matchAll(/\S+/gu)].map(match => ({ id: randomUUID(), value: match[0], startOffset: match.index,
        endOffset: match.index + match[0].length })),
      primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{ id: randomUUID(), kind: "content", relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
        playoutPolicy: "match_structural_interval", version: 1 }] },
      overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1 }));
    const opening: Block = { type: "section", id: randomUUID(), orderKey: "section-opening", title: "Opening", version: 1 };
    const document: ScriptDocumentV2 = { ...h.document, activeDraft: { ...h.document.activeDraft, supportingItems: [], blocks: [opening, ...rows] } };
    delete document.rowAudioSpans;
    delete document.rowTransitions;
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document });
    const browser = await chromium.launch();
    const context = await browser.newContext({ viewport: size, deviceScaleFactor: process.env.VERA_SECTION_SHOTS ? 2 : 1 });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${h.origin}/#launch=${h.host.authoringLaunchCode!}`);
    await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
    const address = `${h.origin}/next/?project=${h.projectId}`;
    await page.goto(address);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    const rowIds = rows.map(row => row.id);
    return { h, browser, page, errors, rowIds, openingId: opening.id, address,
      stop: async () => { try { await browser.close(); } finally { await h.stop(); } } };
  } catch (error) { await h.stop(); throw error; }
}

const saved = async (h: Fixture) => await h.documents.getDocument(h.projectId, h.actors.owner!);
/** The script's shape: a heading's title, or a row's id. */
const shape = (document: ScriptDocumentV2) => document.activeDraft.blocks.map(block => block.type === "section" ? "# " + block.title : block.id);
/** Settled on exactly this revision: saved by the host, acknowledged and redrawn by the page. */
async function settled(h: Fixture, page: Page, revision: number) {
  await expect.poll(() => page.locator("#next-frame").getAttribute("data-revision"), { timeout: 10_000 }).toBe(String(revision));
  // The page names a save state only once something has changed.
  await expect.poll(async () => await page.locator("#next-frame").getAttribute("data-save") ?? "saved").toBe("saved");
  const head = await saved(h);
  expect(head.revision).toBe(revision);
  // The page draws the saved blocks, in the saved order.
  await expect.poll(() => page.locator("#z20-script > [data-z20-block]").evaluateAll(blocks => blocks.map(block =>
    block.getAttribute("data-z20-kind") === "heading" ? "# " + block.querySelector("h2")!.textContent : block.getAttribute("data-z20-block")!)))
    .toEqual(shape(head.document));
  return head;
}
const focused = (target: Locator) => expect.poll(() => target.evaluate(node => node === document.activeElement)).toBe(true);
const more = (page: Page, name: string) => page.getByRole("button", { name: `Section actions for ${name}: Rename, Delete break`, exact: true });
const field = (page: Page) => page.getByRole("textbox", { name: "Section title. Enter saves, Escape cancels." });
const gap = (page: Page, from: string, to: string) => page.locator(`[data-z20-gap-from="${from}"][data-z20-gap-to="${to}"]`);
const caret = (page: Page, from: string, to: string) => gap(page, from, to).getByRole("button", { name: "More ways to add here: Add section" });
async function shot(page: Page, name: string, size: { width: number }) {
  const directory = process.env.VERA_SECTION_SHOTS;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}-${size.width}.png`) });
}

it.each(sizes)("adds, renames and deletes a section break by mouse at $width", async size => {
  const { h, page, errors, rowIds, address, stop } = await open(size);
  try {
    const [a, b, c, d] = rowIds as [string, string, string, string];
    const start = await settled(h, page, 1);
    // Nowhere to break above the first row or after the last one.
    expect(await page.locator("[data-z20-gap-more]").count()).toBe(3);
    await caret(page, b, c).hover();
    await shot(page, "1-divider", size);
    await caret(page, b, c).click();
    const menu = page.getByRole("menu", { name: "More ways to add here" });
    expect(await menu.innerText()).toBe("Add section\nStarts a new section at the next row. Sections become markers in Resolve.");
    expect(await menu.evaluate(node => {
      const { left, top, width, height } = node.getBoundingClientRect();
      return [0.1, 0.9].every(at => node.contains(document.elementFromPoint(left + width * at, top + height * at)));
    }), "nothing covers the menu").toBe(true);
    await shot(page, "2-add-menu", size);
    await menu.getByRole("menuitem", { name: /^Add section/u }).click();
    await focused(field(page));
    await page.keyboard.type("  The   crossing ");
    // The unnamed heading already has a named one's height, so the next row never covers the field.
    const heights = await page.locator("[data-sechead]").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
    expect(heights[1]).toBeCloseTo(heights[0]!, 0);
    await shot(page, "3-new-name", size);
    expect((await saved(h)).revision, "nothing is saved before it has a name").toBe(1);
    await page.keyboard.press("Enter");
    const added = await settled(h, page, 2);
    expect(shape(added.document)).toEqual(["# Opening", a, b, "# The crossing", c, d]);
    await focused(more(page, "The crossing"));
    // Rows are untouched, and Add section is gone where the next row now starts a section.
    expect(added.document.activeDraft.blocks.filter(block => block.type !== "section"))
      .toEqual(start.document.activeDraft.blocks.filter(block => block.type !== "section"));
    expect(await caret(page, b, c).count()).toBe(0);
    await page.keyboard.press("Control+z");
    expect((await settled(h, page, 3)).document.activeDraft).toEqual(start.document.activeDraft);
    await page.keyboard.press("Control+Shift+z");
    expect((await settled(h, page, 4)).document.activeDraft).toEqual(added.document.activeDraft);

    const heading = page.locator("[data-sechead]").nth(1);
    await page.mouse.move(1, 1);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    expect(await more(page, "The crossing").evaluate(node => getComputedStyle(node).opacity)).toBe("0");
    await heading.hover();
    await more(page, "The crossing").click();
    const actions = page.locator("[data-secmenu]");
    expect(await actions.innerText()).toBe("Rename\nEdit the title in place.\nDelete break\nIts rows join the section above. Undo restores it.");
    await shot(page, "4-heading-menu", size);
    await actions.getByRole("menuitem", { name: /^Rename/u }).click();
    await focused(field(page));
    expect(await field(page).evaluate(node => { const input = node as HTMLInputElement; return input.value.slice(input.selectionStart!, input.selectionEnd!); }))
      .toBe("The crossing");
    await shot(page, "5-rename", size);
    await page.keyboard.type("Fog");
    await page.keyboard.press("Enter");
    const renamed = await settled(h, page, 5);
    expect(shape(renamed.document)).toEqual(["# Opening", a, b, "# Fog", c, d]);
    await shot(page, "6-renamed", size);
    await page.keyboard.press("Control+z");
    expect((await settled(h, page, 6)).document.activeDraft).toEqual(added.document.activeDraft);
    await page.keyboard.press("Control+Shift+z");
    await settled(h, page, 7);

    // A reload keeps it.
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await settled(h, page, 7);
    await heading.hover();
    await more(page, "Fog").click();
    await actions.getByRole("menuitem", { name: /^Delete break/u }).click();
    const removed = await settled(h, page, 8);
    expect(removed.document.activeDraft).toEqual(start.document.activeDraft);
    await page.locator("#next-z11-row2 [data-undo]").click();
    expect((await settled(h, page, 9)).document.activeDraft).toEqual(renamed.document.activeDraft);

    // The script's first heading can be renamed, but it is not a break to delete.
    await page.locator("[data-sechead]").first().hover();
    await more(page, "Opening").click();
    expect(await actions.getByRole("menuitem").count()).toBe(1);
    await page.mouse.click(5, size.height - 5);
    expect(await page.getByRole("menu").count()).toBe(0);
    expect(page.url()).toBe(address);
    expect((await saved(h)).revision).toBe(9);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 120_000);

it.each(sizes)("adds, renames and deletes a section break by keyboard at $width", async size => {
  const { h, page, errors, rowIds, stop } = await open(size);
  try {
    const [a, b, c, d] = rowIds as [string, string, string, string];
    const start = await settled(h, page, 1);
    const addRow = gap(page, a, b).getByRole("button", { name: "Add row", exact: true });
    await addRow.focus();
    await page.keyboard.press("Tab");
    await focused(caret(page, a, b));
    expect(await caret(page, a, b).evaluate(node => [getComputedStyle(node).opacity, getComputedStyle(node).outlineStyle])).toEqual(["1", "solid"]);
    // Escape backs out one step at a time and returns to the ▾.
    await page.keyboard.press("Enter");
    await focused(page.getByRole("menuitem", { name: /^Add section/u }));
    await page.keyboard.press("Escape");
    expect(await page.getByRole("menu").count()).toBe(0);
    await focused(caret(page, a, b));
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await focused(field(page));
    await page.keyboard.type("Not this");
    await page.keyboard.press("Escape");
    await focused(caret(page, a, b));
    expect(await page.locator("[data-sechead]").count()).toBe(1);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Act one");
    await page.keyboard.press("Enter");
    const added = await settled(h, page, 2);
    expect(shape(added.document)).toEqual(["# Opening", a, "# Act one", b, c, d]);
    await focused(more(page, "Act one"));

    await page.keyboard.press("Enter");
    await focused(page.getByRole("menuitem", { name: /^Rename/u }));
    await page.keyboard.press("Enter");
    await page.keyboard.type("Changed my mind");
    await page.keyboard.press("Escape");
    await focused(more(page, "Act one"));
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Act two");
    await page.keyboard.press("Enter");
    const renamed = await settled(h, page, 3);
    expect(shape(renamed.document)).toEqual(["# Opening", a, "# Act two", b, c, d]);
    await focused(more(page, "Act two"));
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await focused(page.getByRole("menuitem", { name: /^Delete break/u }));
    await page.keyboard.press("Enter");
    expect((await settled(h, page, 4)).document.activeDraft).toEqual(start.document.activeDraft);
    // Three edits are three Undo steps.
    await focused(page.locator("#next-z11-row2 [data-undo]"));
    await page.keyboard.press("Enter");
    expect((await settled(h, page, 5)).document.activeDraft).toEqual(renamed.document.activeDraft);
    await page.keyboard.press("Control+z");
    expect((await settled(h, page, 6)).document.activeDraft).toEqual(added.document.activeDraft);
    await page.keyboard.press("Control+z");
    expect((await settled(h, page, 7)).document.activeDraft).toEqual(start.document.activeDraft);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 120_000);

it("treats an empty name as the old editor does, and saves a name the writer clicks away from", async () => {
  const { h, page, errors, rowIds, stop } = await open(sizes[0]);
  try {
    const [a, b, c, d] = rowIds as [string, string, string, string];
    await settled(h, page, 1);
    const add = async (from: string, to: string) => {
      await caret(page, from, to).click();
      await page.getByRole("menuitem", { name: /^Add section/u }).click();
      await focused(field(page));
    };
    // No name: no section, no save and nothing to undo.
    await add(b, c);
    await page.keyboard.press("Enter");
    expect(await page.locator("[data-sechead]").count()).toBe(1);
    await add(b, c);
    await page.keyboard.type("   ");
    // The click that leaves it still reaches the row below, although that row then moves up.
    const below = (await page.locator(`[data-prose="${c}"]`).boundingBox())!;
    await page.mouse.click(below.x + 20, below.y + below.height / 2, { delay: 60 });
    await expect.poll(() => page.locator("[data-sechead]").count()).toBe(1);
    await focused(page.locator(`[data-prose="${c}"]`));
    const rename = async () => {
      await page.locator("[data-sechead]").first().hover();
      await more(page, "Opening").click();
      await page.getByRole("menuitem", { name: /^Rename/u }).click();
    };
    await rename();
    await page.keyboard.press("Delete");
    await page.keyboard.press("Enter");
    expect(await page.locator("[data-sechead] h2").innerText()).toBe("Opening");
    await rename();
    await page.keyboard.press("Enter");
    expect((await saved(h)).revision).toBe(1);
    expect(await page.locator("#next-z11-row2 [data-undo]").isEnabled()).toBe(false);

    // Clicking into a row saves the name; the caret stays in that row and typing lands there.
    await add(b, c);
    await page.keyboard.type("Crossing");
    await page.locator(`[data-prose="${d}"]`).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" again", { delay: 15 });
    await expect.poll(async () => shape((await saved(h)).document)).toEqual(["# Opening", a, b, "# Crossing", c, d]);
    await expect.poll(async () => (await saved(h)).document.activeDraft.blocks.find(block => block.id === d))
      .toMatchObject({ text: words[3] + " again" });
    await focused(page.locator(`[data-prose="${d}"]`));
    expect(await page.locator(`[data-prose="${d}"]`).innerText()).toBe(words[3] + " again");
    expect(await page.locator("[data-sechead] h2").allInnerTexts()).toEqual(["Opening", "Crossing"]);
    // Leaving the row draws the rest of the page from what was saved.
    await page.keyboard.press("Escape");
    await more(page, "Crossing").waitFor({ state: "attached" });

    // Clicking Undo with a typed name undoes that name, not the edit before it.
    await page.locator("[data-sechead]").nth(1).hover();
    await more(page, "Crossing").click();
    await page.getByRole("menuitem", { name: /^Rename/u }).click();
    await page.keyboard.type("Return");
    await page.locator("#next-z11-row2 [data-undo]").click();
    await expect.poll(() => page.locator("#next-frame").getAttribute("data-save")).toBe("saved");
    await expect.poll(() => page.evaluate(async () => {
      const app = await (0, eval)('import("/next/app.js")') as { currentEdits(): { redo: { label: string }[] } };
      return app.currentEdits().redo.map(step => step.label);
    })).toEqual(["Rename section"]);
    expect(shape((await saved(h)).document)).toEqual(["# Opening", a, b, "# Crossing", c, d]);

    // A refused name stays in the field to copy or try again.
    await page.locator("[data-sechead]").nth(1).hover();
    await more(page, "Crossing").click();
    await page.getByRole("menuitem", { name: /^Rename/u }).click();
    await page.route("**/authoring/command", route => route.fulfill({ status: 422, contentType: "application/json",
      body: JSON.stringify({ ok: false, diagnostics: [{ message: "Synthetic refusal." }] }) }), { times: 1 });
    await page.keyboard.type("Kept");
    await page.keyboard.press("Enter");
    await expect.poll(() => page.locator("#next-status").innerText()).toContain("Synthetic refusal.");
    expect(await field(page).inputValue()).toBe("Kept");
    await focused(field(page));
    await page.keyboard.press("Enter");
    await expect.poll(async () => shape((await saved(h)).document)[3]).toBe("# Kept");
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 120_000);

// The page is not redrawn while the writer is in a row's text, so these headings are the ones already on it.
it("renames back a heading whose new name was saved by clicking into a row", async () => {
  const { h, page, errors, rowIds, stop } = await open(sizes[0]);
  try {
    const [a, b, c, d] = rowIds as [string, string, string, string];
    await settled(h, page, 1);
    const titles = async () => shape((await saved(h)).document);
    const rename = async () => {
      await page.locator("[data-sechead]").first().hover();
      await page.locator("[data-secmore]").first().click();
      await page.getByRole("menuitem", { name: /^Rename/u }).click();
      await focused(field(page));
    };
    await rename();
    await page.keyboard.type("Act two");
    await page.locator(`[data-prose="${c}"]`).click();
    await expect.poll(titles).toEqual(["# Act two", a, b, c, d]);
    await expect.poll(() => field(page).count()).toBe(0);
    await focused(page.locator(`[data-prose="${c}"]`));
    await rename();
    expect(await field(page).inputValue()).toBe("Act two");
    expect(await more(page, "Act two").count(), "its button has the new name too").toBe(1);
    await page.keyboard.type("Opening");
    await page.keyboard.press("Enter");
    await expect.poll(titles).toEqual(["# Opening", a, b, c, d]);
    await settled(h, page, 3);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 120_000);

it("renames and deletes a break that was just added by clicking into a row", async () => {
  const { h, page, errors, rowIds, stop } = await open(sizes[0]);
  try {
    const [a, b, c, d] = rowIds as [string, string, string, string];
    await settled(h, page, 1);
    const titles = async () => shape((await saved(h)).document);
    const add = async (name: string) => {
      await caret(page, b, c).click();
      await page.getByRole("menuitem", { name: /^Add section/u }).click();
      await focused(field(page));
      await page.keyboard.type(name);
      await page.locator(`[data-prose="${d}"]`).click();
      await expect.poll(titles).toEqual(["# Opening", a, b, "# " + name, c, d]);
      await expect.poll(() => field(page).count()).toBe(0);
      await focused(page.locator(`[data-prose="${d}"]`));
      await page.locator("[data-sechead]").nth(1).hover();
      await more(page, name).click();
    };
    await add("Crossing");
    await page.getByRole("menuitem", { name: /^Rename/u }).click();
    expect(await field(page).inputValue()).toBe("Crossing");
    await page.keyboard.type("Fog");
    await page.keyboard.press("Enter");
    await settled(h, page, 3);
    expect(await titles()).toEqual(["# Opening", a, b, "# Fog", c, d]);
    await page.locator("[data-sechead]").nth(1).hover();
    await more(page, "Fog").click();
    await page.getByRole("menuitem", { name: /^Delete break/u }).click();
    await settled(h, page, 4);
    // Deleting redraws the script and moves focus to Undo last.
    await focused(page.locator("#next-z11-row2 [data-undo]"));
    await add("Return");
    await page.getByRole("menuitem", { name: /^Delete break/u }).click();
    await settled(h, page, 6);
    expect(await titles()).toEqual(["# Opening", a, b, c, d]);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 120_000);

// An earlier edit's redraw rebuilds these controls and moves focus last, at whatever moment its save
// returns. The writer may already be in another heading by then, and keeps their place and their words.
it("keeps a heading's menu and a typed name through an earlier edit's redraw", async () => {
  const { h, page, errors, rowIds, stop } = await open(sizes[0]);
  try {
    const [a, b, c, d] = rowIds as [string, string, string, string];
    await settled(h, page, 1);
    const add = async (name: string) => {
      await caret(page, b, c).click();
      await page.getByRole("menuitem", { name: /^Add section/u }).click();
      await focused(field(page));
      await page.keyboard.type(name);
      await page.keyboard.press("Enter");
    };
    /** Deletes the break, and returns what lets that save finish and waits out its redraw. */
    const deleteHeld = async (name: string) => {
      let release!: () => void;
      const held = new Promise<void>(done => { release = done; });
      await page.route("**/authoring/command", async route => { await held; await route.continue(); }, { times: 1 });
      await page.locator("[data-sechead]").nth(1).hover();
      await more(page, name).click();
      await page.getByRole("menuitem", { name: /^Delete break/u }).click();
      await page.evaluate(() => {
        const seen = window as unknown as { undoFocused: boolean };
        seen.undoFocused = false;
        document.addEventListener("focusin", event => {
          if ((event.target as Element).closest("#next-z11-row2 [data-undo]")) seen.undoFocused = true;
        });
      });
      return async () => {
        release();
        // Focus on Undo is the last thing the redraw does.
        await expect.poll(() => page.evaluate(() => (window as unknown as { undoFocused: boolean }).undoFocused)).toBe(true);
        expect(await page.locator("[data-sechead]").count()).toBe(1);
      };
    };
    const openMenu = async (name = "Opening") => {
      await page.locator("[data-sechead]").first().hover();
      await more(page, name).click();
    };

    // The menu stays open on the item in use.
    await add("Crossing");
    await settled(h, page, 2);
    let finish = await deleteHeld("Crossing");
    await openMenu();
    await focused(page.getByRole("menuitem", { name: /^Rename/u }));
    await finish();
    await focused(page.getByRole("menuitem", { name: /^Rename/u }));
    expect(await more(page, "Opening").getAttribute("aria-expanded")).toBe("true");
    await page.keyboard.press("Escape");
    await focused(more(page, "Opening"));
    await settled(h, page, 3);

    // A half-typed name keeps its caret, so the next key adds to it.
    await add("Return");
    await settled(h, page, 4);
    finish = await deleteHeld("Return");
    await openMenu();
    await page.getByRole("menuitem", { name: /^Rename/u }).click();
    await page.keyboard.type("Kpt");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await finish();
    await focused(field(page));
    await page.keyboard.type("e");
    expect(await field(page).inputValue()).toBe("Kept");
    await page.keyboard.press("Enter");
    expect(shape((await settled(h, page, 6)).document)).toEqual(["# Kept", a, b, c, d]);

    // The press that opens the title field may not have ended when the redraw moves focus.
    await add("Fog");
    await settled(h, page, 7);
    let release!: () => void;
    const reads = new Promise<void>(done => { release = done; });
    await page.route("**/authoring/research/*/projects", async route => { await reads; await route.continue(); });
    finish = await deleteHeld("Fog");
    const finished = finish();
    await expect.poll(() => page.locator("[data-sechead]").count()).toBe(1);
    await openMenu("Kept");
    await page.getByRole("menuitem", { name: /^Rename/u }).evaluate(node => {
      node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true, pointerId: 1 }));
      (node as HTMLElement).click();
    });
    await focused(field(page));
    release();
    await finished;
    await focused(field(page));
    expect(await field(page).inputValue()).toBe("Kept");
    await page.keyboard.press("Escape");
    await settled(h, page, 8);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 120_000);

it("shows a second writer and a Viewer the saved headings, and gives the Viewer no edit control", async () => {
  const { h, browser, page, rowIds, address, stop } = await open(sizes[0]);
  const cookie = randomBytes(32).toString("hex"), port = await unusedLoopbackPort();
  const session = { authorization: h.bearers.viewer!, sessionId: cookie, csrfToken: randomBytes(32).toString("hex") };
  const directory = await mkdtemp(join(tmpdir(), "vera-section-breaks-")), identityFile = join(directory, "identity.json");
  await writeFile(identityFile, JSON.stringify({ version: 1, credentials: [{ issuer: "urn:vera:stt:development-qa", subject: "editor",
    tokenSha256: createHash("sha256").update(h.qaToken).digest("hex") }] }), { mode: 0o600 });
  const gateway = await startQaServer({ deploymentMode: "development-qa", bindHost: "127.0.0.1", port, sourceSha: "a".repeat(40),
    databaseUrl: "postgresql://qa:synthetic@127.0.0.1:5432/vera_stt_qa_account", databaseName: "vera_stt_qa_account", databaseUser: "qa",
    identityFile, authoringToken: h.qaToken }, {
    createPool: () => ({ ...h.pool, close: () => Promise.resolve() }), migrate: () => Promise.resolve([]),
    accountMode: { scriptPresence: false,
      identity: { authenticate: request => request.headers.get("authorization") === session.authorization
        ? Promise.resolve({ issuer: "urn:vera:stt:development-qa", subject: "viewer" }) : Promise.reject(new Error("unverified")) },
      sessions: { session: request => Promise.resolve(request.headers.get("cookie") === "qa_account=" + cookie ? session : null),
        signIn: () => Promise.resolve(new Response(null, { status: 403 })), signOut: () => Promise.resolve(Response.json({ signedOut: true })) } },
  });
  try {
    const [a, b, c, d] = rowIds as [string, string, string, string];
    const second = await page.context().newPage();
    await second.goto(address);
    await second.locator('#next-frame[data-state="ready"]').waitFor();
    await caret(page, b, c).click();
    await page.getByRole("menuitem", { name: /^Add section/u }).click();
    await page.keyboard.type("Act two");
    await page.keyboard.press("Enter");
    await settled(h, page, 2);
    // The rebuilt editor has no live script updates yet: another open page reads the saved script when it loads.
    await second.reload();
    await second.locator('#next-frame[data-state="ready"]').waitFor();
    await settled(h, second, 2);

    for (const size of sizes) {
      const context = await browser.newContext({ viewport: size, deviceScaleFactor: process.env.VERA_SECTION_SHOTS ? 2 : 1 });
      await context.addCookies([{ name: "qa_account", value: cookie, url: `http://127.0.0.1:${port}`, httpOnly: true, sameSite: "Strict" }]);
      const viewer = await context.newPage();
      await viewer.goto(`http://127.0.0.1:${port}/next/?project=${h.projectId}`);
      await viewer.locator('#next-frame[data-state="ready"]').waitFor();
      expect(await viewer.locator("[data-chip]").innerText()).toContain("Viewer");
      expect(await viewer.locator("[data-sechead] h2").allInnerTexts()).toEqual(["Opening", "Act two"]);
      expect(await viewer.locator("#z20-script > [data-z20-block]").evaluateAll(blocks => blocks.filter(block =>
        block.getAttribute("data-z20-kind") === "row").map(block => block.getAttribute("data-z20-block")))).toEqual([a, b, c, d]);
      await viewer.locator("[data-sechead]").nth(1).hover();
      expect(await viewer.locator("[data-secmore], [data-secedit], [data-z20-gap-more], [data-z20-gap-action], .z20-section-menu").count()).toBe(0);
      await shot(viewer, "7-viewer", size);
      await context.close();
    }
  } finally { try { await gateway.stop(); } finally { await stop(); await rm(directory, { recursive: true, force: true }); } }
}, 120_000);

// #1768: a status message lies over the script instead of pushing it down, so it must stay
// off the line being typed, wherever that line is, and must never move the text itself.
it.each(sizes)("a status message never covers the line being typed at $width", async size => {
  const { page, errors, rowIds, stop } = await open(size, Array.from({ length: 24 }, (_, index) => `Row ${index} ` + "keeps talking about the harbor ".repeat(6)));
  const say = (text: string) => page.locator("#next-status").evaluate((node, value) => { node.textContent = value; }, text);
  const place = () => page.evaluate(async () => {
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const active = document.activeElement as HTMLElement;
    const line = (active.isContentEditable ? getSelection()!.getRangeAt(0).getClientRects()[0] : undefined) ?? active.getBoundingClientRect();
    const node = document.getElementById("next-status")!;
    const message = node.getBoundingClientRect();
    // Clicks go through a short message; make it catch this one look to prove nothing is drawn over it.
    node.style.pointerEvents = "auto";
    const onTop = document.elementFromPoint(message.left + 30, message.top + message.height / 2)?.id;
    node.style.pointerEvents = "";
    const scroller = document.getElementById("next-page-scroller")!;
    const page = scroller.getBoundingClientRect();
    return { line: line.top, covered: message.height > 0 && line.top < message.bottom && line.bottom > message.top,
      inPage: message.height === 32 && message.top >= page.top - 1 && message.bottom <= page.bottom + 1,
      edge: message.top < page.top + page.height / 2 ? "top" : "bottom", scroll: scroller.scrollTop, onTop };
  });
  /** The message appears and clears: always readable, never on the line, and the text stays put. */
  const check = async (label: string, edge: string) => {
    const before = await place();
    for (const text of ["Your unsaved changes are still here.", "A much longer message. ".repeat(30)]) {
      await say(text);
      expect(await place(), label).toEqual({ ...before, covered: false, inPage: true, edge, onTop: "next-status" });
    }
    return before;
  };
  try {
    // The very top of the page: the first section's title is the first thing anyone can type in.
    await more(page, "Opening").focus();
    await page.keyboard.press("Enter");
    await page.locator("[data-secmenu]").getByRole("menuitem", { name: /^Rename/u }).click();
    await focused(field(page));
    expect((await check("section title at the very top", "bottom")).scroll).toBe(0);
    await page.keyboard.type("Dawn");
    expect(await place()).toMatchObject({ covered: false, scroll: 0, edge: "bottom" });
    await page.keyboard.press("Escape");
    await say("");

    // A line scrolled up to the page's top edge, then typing on it, then moving away from it.
    const prose = page.locator(`[data-prose="${rowIds[8]!}"]`);
    await prose.click({ position: { x: 20, y: 10 } });
    for (const above of [0, 14, 28]) {
      await page.evaluate(gap => {
        const scroller = document.getElementById("next-page-scroller")!;
        const line = getSelection()!.getRangeAt(0).getClientRects()[0]!;
        scroller.scrollTop += line.top - scroller.getBoundingClientRect().top - gap;
      }, above);
      const before = await check(`script line ${above} px below the top edge`, "bottom");
      if (above === 14) {
        await page.keyboard.type("x");
        expect(await place(), "typing under a message").toMatchObject({ covered: false, line: before.line, scroll: before.scroll });
      }
      await say("");
    }
    await say("Your unsaved changes are still here.");
    expect((await place()).edge).toBe("bottom");
    // Down the page and past its end: the message goes back to the top and never meets the line.
    for (let press = 0; press < 30; press += 1) {
      await page.keyboard.press("ArrowDown");
      expect((await place()).covered, `after ${press + 1} lines down`).toBe(false);
    }
    expect((await place()).edge).toBe("top");
    // Scrolling the line under a message that is already showing moves the message, too.
    await page.evaluate(() => {
      const scroller = document.getElementById("next-page-scroller")!;
      scroller.scrollTop += getSelection()!.getRangeAt(0).getClientRects()[0]!.top - scroller.getBoundingClientRect().top - 4;
    });
    expect(await place()).toMatchObject({ covered: false, edge: "bottom" });
    await page.setViewportSize({ width: size.width, height: size.height - 100 });
    expect(await place()).toMatchObject({ covered: false, inPage: true });
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 120_000);

// #1768: a message that stays up, such as a failed save, must not block the row scrolled under it.
it.each(sizes)("a click goes through a message that stays up at $width", async size => {
  const { page, errors, rowIds, stop } = await open(size, Array.from({ length: 24 }, (_, index) => `Row ${index} ` + "keeps talking about the harbor ".repeat(6)));
  const message = page.locator("#next-status");
  /** Puts a line of row 8 in the middle of the strip the message covers, and returns that point. */
  const under = () => page.evaluate(async id => {
    const scroller = document.getElementById("next-page-scroller")!;
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(`[data-prose="${id}"]`)!);
    const top = scroller.getBoundingClientRect().top;
    scroller.scrollTop += range.getClientRects()[0]!.top - top - 6;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const line = range.getClientRects()[0]!;
    const strip = document.getElementById("next-status")!.getBoundingClientRect();
    const point = { x: line.left + 40, y: line.top + line.height / 2 };
    return { ...point, covered: strip.top <= point.y && strip.bottom >= point.y && strip.left <= point.x && strip.right >= point.x,
      hit: document.elementFromPoint(point.x, point.y)?.closest("#next-status, [data-prose]")?.getAttribute("data-prose") ?? "next-status" };
  }, rowIds[8]!);
  try {
    // A real failed save, retried once and refused again, so its message stays.
    let finishedWrites = 0;
    page.on("requestfinished", request => {
      if (request.method() === "PUT" && request.url().endsWith("/document")) finishedWrites += 1;
    });
    await page.route("**/authoring/projects/*/document", route => route.request().method() === "PUT"
      ? route.fulfill({ status: 503, contentType: "application/json", body: "{}" }) : route.continue());
    await page.locator(`[data-prose="${rowIds[0]!}"]`).click();
    await page.keyboard.type("x");
    await expect.poll(() => finishedWrites).toBe(2);
    await expect.poll(() => message.innerText()).toContain("Your unsaved changes are still here.");
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    const at = await under();
    expect(at).toMatchObject({ covered: true, hit: rowIds[8] });
    await page.mouse.click(at.x, at.y);
    await focused(page.locator(`[data-prose="${rowIds[8]!}"]`));
    // The line is being typed now, so the message has moved off it, and it still says the save failed.
    await expect.poll(() => message.evaluate(node => node.hasAttribute("data-low"))).toBe(true);
    expect(await message.innerText()).toContain("Your unsaved changes are still here.");

    // A message too long for its strip keeps the pointer, so it can still be scrolled.
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await message.evaluate(node => { node.textContent = "A much longer message. ".repeat(30); });
    const long = await under();
    expect(long).toMatchObject({ covered: true, hit: "next-status" });
    await page.mouse.move(long.x, long.y);
    await page.mouse.wheel(0, 20);
    await expect.poll(() => message.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 120_000);

it.each(sizes)("a short message that offers words to copy can still be selected at $width", async size => {
  const { page, errors, rowIds, stop } = await open(size);
  const message = page.locator("#next-status");
  try {
    await page.route("**/authoring/command", route => route.fulfill({ status: 422, contentType: "application/json",
      body: JSON.stringify({ ok: false, diagnostics: [{ message: "Refused." }] }) }));
    await page.locator(`[data-prose="${rowIds[0]!}"]`).click();
    await page.keyboard.type("x");
    await expect.poll(() => message.innerText()).toContain("copy your pending text here: ");
    const seen = await message.evaluate(node => {
      const { left, top, height } = node.getBoundingClientRect();
      return { short: node.scrollHeight <= node.clientHeight, hit: document.elementFromPoint(left + 30, top + height / 2) === node };
    });
    expect(seen).toEqual({ short: true, hit: true });
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 120_000);
