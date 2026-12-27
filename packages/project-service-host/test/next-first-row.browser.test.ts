import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { accountFixture } from "./account-fixture.js";
import { savedTexts, shows, status, studio, type Fixture } from "./next-live-studio.js";

// #2034: the first row of an empty script, against the real host and its saved script.
// An enrolled Editor on this computer, then signed-in people on the shared script.
const sizes = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }] as const;
const add = (page: Page) => page.getByRole("button", { name: "Add row", exact: true });
const focusedProse = (page: Page) => expect.poll(() =>
  page.evaluate(() => document.activeElement?.hasAttribute("data-prose") && document.activeElement.isConnected)).toBe(true);

/** One enrolled browser on a script that has only these blocks. */
async function enrolled(size: { width: number; height: number }, blocks: ScriptDocumentV2["activeDraft"]["blocks"],
  work: (h: Fixture, page: Page) => Promise<void>) {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, true);
  const browser = await chromium.launch(), errors: string[] = [];
  try {
    const document: ScriptDocumentV2 = { ...h.document, activeDraft: { ...h.document.activeDraft, supportingItems: [], blocks } };
    delete document.rowAudioSpans;
    delete document.rowTransitions;
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document });
    const page = await (await browser.newContext({ viewport: size })).newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("dialog", dialog => { void dialog.accept(); });
    await page.goto(`${h.origin}/#launch=${h.host.authoringLaunchCode!}`);
    await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
    await page.goto(`${h.origin}/next/?project=${h.projectId}`);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await work(h, page);
    expect(errors).toEqual([]);
  } finally { await browser.close(); await h.stop(); }
}
const saves = (h: Fixture, expected: string[]) => expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(expected);

it.each(sizes)("adds, undoes and types in the first row of an empty script at $width", async size => {
  await enrolled(size, [], async (h, page) => {
    if (process.env.VERA_FIRST_ROW_SHOTS) {
      mkdirSync(process.env.VERA_FIRST_ROW_SHOTS, { recursive: true });
      await page.screenshot({ path: join(process.env.VERA_FIRST_ROW_SHOTS, `empty-${size.width}.png`) });
    }
    // By mouse, then type at once.
    await add(page).click();
    await focusedProse(page);
    await page.keyboard.type("Hello");
    await saves(h, ["Hello"]);
    expect(await add(page).count()).toBe(0);

    // Undo takes the words, then the row, and gives the control back with focus on it.
    await page.keyboard.press("ControlOrMeta+z");
    await saves(h, [""]);
    await page.keyboard.press("ControlOrMeta+z");
    await saves(h, []);
    await expect.poll(() => add(page).evaluate(node => node === document.activeElement)).toBe(true);

    // By keyboard, from that focus.
    await page.keyboard.press("Enter");
    await focusedProse(page);
    await page.keyboard.type("Again");
    await saves(h, ["Again"]);

    // Deleting the last row brings the control back.
    const row = page.locator("#z20-script [data-prose]");
    const id = (await row.getAttribute("data-prose"))!;
    await row.hover();
    await page.locator(`[data-rowmenu="${id}"]`).click();
    await page.locator('[data-cmt-rm-item="delete"]').click();
    await saves(h, []);
    await add(page).waitFor();
    await page.reload();
    await add(page).waitFor();
  });
}, 90_000);

it.each(sizes)("lets a signed-in Editor start a shared script and shows a Viewer a plain page at $width", async size => {
  await studio([], async ({ h, open }) => {
    const [viewer, editor] = await Promise.all([open("viewer"), open("editor")]);
    for (const page of [viewer, editor]) await page.setViewportSize(size);
    await add(editor).waitFor();
    expect(await viewer.locator("#z20-script > *, [data-z20-first-row]").count()).toBe(0);
    expect(await add(viewer).count()).toBe(0);
    await add(editor).focus();
    await editor.keyboard.press("Space");
    await focusedProse(editor);
    await editor.keyboard.type("Shared start");
    await shows(viewer, ["Shared start"]);
    await saves(h, ["Shared start"]);
    expect(await add(editor).count()).toBe(0);
    await editor.keyboard.press("ControlOrMeta+z");
    await editor.keyboard.press("ControlOrMeta+z");
    await add(editor).waitFor();
    await saves(h, []);
    expect(await status(editor)).toBe("");
    expect(await viewer.locator("#z20-script > *, [data-z20-first-row]").count()).toBe(0);
  });
}, 90_000);

it("adds the first row under the last heading when a script has only headings", async () => {
  await enrolled(sizes[0], [{ type: "section", id: randomUUID(), orderKey: "a", title: "Opening", version: 1 }], async (h, page) => {
    await add(page).click();
    await focusedProse(page);
    await page.keyboard.type("Under it");
    await saves(h, ["section", "Under it"]);
  });
}, 60_000);
