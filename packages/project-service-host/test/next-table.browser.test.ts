// DF-73 (#1177): placing and editing a Table on the real page, saved by the real host.
import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { wordAnchor } from "../../contracts/test/support/generate-v2.js";
import { actAndHold, caret, interceptable, prose, savedTexts, status, studio, type Studio } from "./next-live-studio.js";

const panel = "[data-z73-panel]";
const at = (page: Page, key: string) => page.locator(`${panel} [data-z73-key="${key}"]`);
const saved = async ({ h, rows }: Studio) => {
  const block = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.find(({ id }) => id === rows[0]);
  return block?.type === "narration" ? block.overlayEvents.flatMap(event => event.table ? [event.table.values] : []) : [];
};
const sheet = [["PLACE", "COUNTRY", "TOTAL"], ["1", "Switzerland", "591"], ["2", "Croatia", "547"], ["3", "Ukraine", "453"]];
const paste = (page: Page, rows: string[][]) => page.locator(`${panel} h3`).evaluate((zone, text) => {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  zone.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
}, rows.map(row => row.join("\t")).join("\n"));
async function open(page: Page, row: string) {
  await caret(page, row, 0, 17);
  await prose(page, row).dispatchEvent("mouseup");
  await page.locator('[data-cmt-selbtn="visual"]').click();
  await page.locator('[data-z51-selection-menu] [data-z51-action="select:graphic"]').click();
  await page.locator('[data-z73-graphic-menu] [data-z51-action="select:table"]').click();
  await page.locator(panel).waitFor();
}

it("opens the exact saved Table card by mouse or keyboard, not another occurrence or a reader's card (#2247)", async () => {
  await studio(["The jury and the public disagreed", "The second table has other words", "Another graphic has no editor"], async s => {
    const unsupportedId = randomUUID();
    const original = await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!);
    const document = structuredClone(original.document), row = document.activeDraft.blocks[2]!;
    if (row.type !== "narration") throw Error("Expected a narration fixture");
    row.overlayEvents.push({ id: unsupportedId, version: 1,
      payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "graphic", source: { kind: "graphic_revision", graphicId: randomUUID(), revisionId: randomUUID() },
        sourceUsage: null, framingPolicy: "native", audioPolicy: "mute" },
      timing: { kind: "timed", start: { kind: "word", anchor: wordAnchor(row, 0) }, end: { kind: "audible_word_end", anchor: { ...wordAnchor(row, 2), affinity: "after" } } } });
    await s.h.documents.putDocument(s.h.projectId, s.h.actors.owner!, { expectedRevision: original.revision, clientMutationId: randomUUID(), document });
    const page = await s.open("editor");
    for (const [index, rowId] of s.rows.slice(0, 2).entries()) {
      await open(page, rowId);
      await at(page, "title").fill(`Table ${index + 1}`);
      await paste(page, sheet);
      await at(page, "place").click();
      await page.locator(panel).waitFor({ state: "detached" });
    }
    const cards = s.rows.slice(0, 2).map(rowId => page.locator(`[data-z73-row="${rowId}"]`));
    const ids = await Promise.all(cards.map(card => card.getAttribute("data-z33-card")));
    expect(ids[0]).not.toBe(ids[1]);
    await cards[1]!.locator(".z73-card-summary").click();
    await expect.poll(() => at(page, "title").inputValue()).toBe("Table 2");
    expect(await cards[1]!.getAttribute("data-z73-selected")).toBe("");
    expect(await cards[0]!.getAttribute("data-z73-selected")).toBeNull();
    await page.keyboard.press("Escape");
    await page.locator(panel).waitFor({ state: "detached" });
    for (const key of ["Enter", "Space"]) {
      await cards[0]!.focus();
      await page.keyboard.press(key);
      await expect.poll(() => at(page, "title").inputValue()).toBe("Table 1");
      await page.keyboard.press("Escape");
      await page.locator(panel).waitFor({ state: "detached" });
      await expect.poll(() => cards[0]!.evaluate(node => node === node.ownerDocument.activeElement)).toBe(true);
    }
    // The original explicit Edit button still opens the same editor.
    await cards[1]!.locator("[data-z73-edit]").click();
    await expect.poll(() => at(page, "title").inputValue()).toBe("Table 2");
    await page.keyboard.press("Escape");
    const unsupported = page.locator(`[data-z33-card="${unsupportedId}"]`);
    expect(await unsupported.getAttribute("data-z33-note")).toBe("This graphic has no fields to edit.");
    await unsupported.click();
    await unsupported.press("Enter");
    expect(await page.locator(`${panel}, [data-z72-panel]`).count()).toBe(0);
    expect(await unsupported.getAttribute("data-z33-note")).toBe("This graphic has no fields to edit.");
    await s.h.addResearcher();
    for (const role of ["viewer", "researcher"]) {
      const reader = await s.open(role);
      const card = reader.locator(`[data-z33-card="${ids[1]}"]`);
      expect(await card.locator("[data-z73-edit]").count()).toBe(0);
      expect(await card.getAttribute("data-z73-open")).toBeNull();
      await card.locator(".z73-card-summary").click();
      expect(await reader.locator(panel).count()).toBe(0);
    }
    // A real script lock turns the editor's card into a read-only card.
    const locked = await s.h.request(`/authoring/projects/${s.h.projectId}/script-lock`, "owner", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locked: true }) });
    expect(locked.status).toBe(200);
    await expect.poll(() => cards[1]!.getAttribute("data-z73-open")).toBeNull();
    await cards[1]!.locator(".z73-card-summary").click();
    expect(await page.locator(panel).count()).toBe(0);
    expect(await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!).then(result =>
      result.document.activeDraft.blocks.flatMap(row => row.type === "narration" ? row.overlayEvents.flatMap(event => event.table ? [[event.id, event.table.values.title]] : []) : [])))
      .toEqual([[ids[0], "Table 1"], [ids[1], "Table 2"]]);
  });
}, 60_000);

it("a Table is pasted, placed, edited and undone, and quick changes are not lost while one saves", async () => {
  await studio(["The jury and the public disagreed"], async (s) => {
    const page = await s.open("editor");
    await open(page, s.rows[0]!);
    expect(await at(page, "place").isDisabled()).toBe(true);
    await at(page, "title").fill("Top three");

    // A paste that is too big changes nothing and says what fits.
    await paste(page, Array.from({ length: 31 }, () => Array<string>(7).fill("x")));
    expect(await page.locator(`${panel} [role=alert]`).innerText()).toContain("It has 7 columns and 30 rows.");
    expect(await at(page, "title").inputValue()).toBe("Top three");
    await paste(page, sheet);
    await at(page, "row-2").check({ force: true });
    await at(page, "place").click();
    await expect.poll(() => saved(s)).toMatchObject([{ title: "Top three", tableData: sheet, highlightRows: [2], layout: "auto" }]);
    await page.locator(panel).waitFor({ state: "detached" });
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe("Edit table");
    expect(await page.locator("[data-z73-row]").innerText()).toContain("3 rows × 3 columns · row 2 highlighted");

    // Three changes in a row: each is its own Undo step, and none is dropped while the first saves.
    await page.keyboard.press("Enter");
    await page.locator(panel).waitFor();
    await at(page, "title").fill("The top three");
    await at(page, "row-1").check({ force: true });
    await at(page, "layout-two_groups").click();
    await expect.poll(() => saved(s)).toMatchObject([{ title: "The top three", highlightRows: [1, 2], layout: "two_groups" }]);
    await page.locator("[data-undo]").click();
    await expect.poll(() => saved(s)).toMatchObject([{ title: "The top three", highlightRows: [1, 2], layout: "auto" }]);
    await expect.poll(() => at(page, "layout-auto").getAttribute("aria-pressed")).toBe("true");

    // #2549: the Table card has the same background row; each change saves and is its own Undo step.
    const effect = async () => {
      const block = (await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!)).document.activeDraft.blocks.find(({ id }) => id === s.rows[0]);
      return block?.type === "narration" ? block.overlayEvents.find(event => event.table)?.backgroundEffect : undefined;
    };
    const blur = page.locator(panel).getByRole("checkbox", { name: "Blur and darken the background" });
    // A new Table starts with it on, at the project's starting amounts.
    expect(await effect()).toEqual({ enabled: true, blur: .015, darken: .4 });
    expect(await blur.isChecked()).toBe(true);
    await blur.uncheck();
    await expect.poll(effect).toEqual({ enabled: false, blur: .015, darken: .4 });
    await blur.check();
    await expect.poll(effect).toEqual({ enabled: true, blur: .015, darken: .4 });
    await page.locator(panel).getByRole("slider", { name: "Darken", exact: true }).fill("60");
    await expect.poll(effect).toEqual({ enabled: true, blur: .015, darken: .6 });
    await page.locator("[data-undo]").click();
    await expect.poll(effect).toEqual({ enabled: true, blur: .015, darken: .4 });
    await page.locator("[data-undo]").click();
    await expect.poll(effect).toEqual({ enabled: false, blur: .015, darken: .4 });
    await expect.poll(() => blur.isChecked()).toBe(false);
    await page.locator("[data-undo]").click();
    await expect.poll(effect).toEqual({ enabled: true, blur: .015, darken: .4 });
    await expect.poll(() => blur.isChecked()).toBe(true);

    // The highlight word: from the script with the mouse, or from the panel with the keyboard.
    await at(page, "pick").click();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await saved(s))[0]?.highlightWord?.quotedWord).toBe("jury");
    await at(page, "pick").click();
    await page.locator('[data-z73-pickable]').filter({ hasText: "The" }).first().click();
    await expect.poll(async () => (await saved(s))[0]?.highlightWord?.quotedWord).toBe("The");
    expect(await prose(page, s.rows[0]!).textContent()).toBe("The jury and the public disagreed");

    // Expand, then Escape back to the fields, then Escape to the card; the last typing is kept.
    await at(page, "expand").click();
    expect(await page.locator(panel).getAttribute("aria-label")).toBe("Table preview, full size");
    await page.keyboard.press("Escape");
    await at(page, "title").fill("Final top three");
    await page.keyboard.press("Escape");
    expect(await page.locator(panel).count()).toBe(0);
    await expect.poll(async () => (await saved(s))[0]?.title).toBe("Final top three");

    await page.locator("[data-z73-edit]").click();
    await at(page, "delete").click();
    await expect.poll(() => saved(s)).toEqual([]);
    await page.locator(panel).waitFor({ state: "detached" });
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await saved(s)).length).toBe(1);
    expect(await status(page)).not.toMatch(/could not|couldn’t|invalid/iu);
  });
}, 60_000);

it("words typed in the script while a Table saves are kept, and a refused save brings the panel back", async () => {
  await studio(["The jury and the public disagreed", "Second row"], async (s) => {
    const page = await s.open("editor", "", interceptable);
    await open(page, s.rows[0]!);
    await paste(page, sheet);
    await at(page, "place").click();
    await expect.poll(async () => (await saved(s)).length).toBe(1);
    await page.locator(panel).waitFor({ state: "detached" });
    await page.locator("[data-z73-edit]").click();
    await at(page, "title").fill("First title");
    const save = await actAndHold(page, "command", "the title", () => caret(page, s.rows[1]!, 10));
    await page.keyboard.type(" keeps every");
    await save.continue();
    await page.keyboard.type(" word typed here", { delay: 25 });
    await expect.poll(() => savedTexts(s.h)).toEqual(["The jury and the public disagreed", "Second row keeps every word typed here"]);
    await expect.poll(async () => (await saved(s))[0]?.title).toBe("First title");

    // Typing in the Table's own row doesn't stop its next change.
    await caret(page, s.rows[0]!, 33);
    await page.keyboard.type(" live");
    await expect.poll(async () => (await savedTexts(s.h))[0]).toBe("The jury and the public disagreed live");
    if (!await page.locator(panel).count()) await page.locator("[data-z73-edit]").click();
    await at(page, "row-3").check({ force: true });
    await expect.poll(async () => (await saved(s))[0]?.highlightRows).toEqual([3]);

    await at(page, "title").fill("Second title");
    const refused = await actAndHold(page, "command", "the title", () => page.keyboard.press("Escape"));
    await refused.fulfill({ status: 500, json: { error: "test" } });
    await page.locator(panel).waitFor();
    expect(await at(page, "title").inputValue()).toBe("Second title");
    await page.keyboard.press("Escape");
    expect(await page.locator(panel).count()).toBe(0);
    await expect.poll(() => page.locator("body").innerText()).toContain("Second title");
    expect((await saved(s))[0]?.title).toBe("First title");
  });
}, 60_000);

/** A real press: the button goes down, time passes, then it comes up. */
async function press(page: Page, key: string) {
  const box = (await at(page, key).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(150);
  await page.mouse.up();
}

it("the first press after typing works, a refused title stays in its field, and a table that doesn't fit can't be placed", async () => {
  await studio(["The jury and the public disagreed"], async (s) => {
    const page = await s.open("editor", "", interceptable);
    await open(page, s.rows[0]!);
    await paste(page, sheet);

    // Too wide names the cell that is; too tall says so. Both keep Place table off until they are fixed.
    await paste(page, [["PLACE", "COUNTRY", "TOTAL"], ["1", "The very long name of one country ".repeat(5), "591"]]);
    expect(await page.locator(`${panel} [role=alert]`).innerText()).toContain("“The very long name");
    expect(await at(page, "place").isDisabled()).toBe(true);
    await paste(page, Array.from({ length: 13 }, (_, row) => ["A", String(row)]));
    await at(page, "size").fill("120");
    await press(page, "row-1");
    await expect.poll(() => page.locator(`${panel} [role=alert]`).innerText()).toContain("too tall for the frame at size 120");
    expect(await at(page, "row-1").isChecked()).toBe(true);
    expect(await at(page, "place").isDisabled()).toBe(true);
    await press(page, "fit-shrink");
    await expect.poll(() => at(page, "place").isEnabled()).toBe(true);
    await at(page, "title").fill("Typed just before");
    await press(page, "place");
    await expect.poll(() => saved(s)).toMatchObject([{ title: "Typed just before", tableTextSize: 120, shrinkToFit: true, highlightRows: [1] }]);
    await page.locator(panel).waitFor({ state: "detached" });

    await page.locator("[data-z73-edit]").click();
    await at(page, "title").fill("Refused title");
    const refused = await actAndHold(page, "command", "the title", () => page.keyboard.press("Tab"));
    await refused.fulfill({ status: 500, json: { error: "test" } });
    await page.locator(`${panel} [role=alert]`).waitFor();
    expect(await at(page, "title").inputValue()).toBe("Refused title");
    await at(page, "title").fill("Second try");
    await press(page, "row-2");
    await expect.poll(() => saved(s)).toMatchObject([{ title: "Second try", highlightRows: [1, 2] }]);
    await press(page, "close");
    await expect.poll(() => page.locator(panel).count()).toBe(0);
  });
}, 60_000);

it("a pasted table waits when its words change before it is placed", async () => {
  await studio(["The jury and the public disagreed"], async (s) => {
    const page = await s.open("editor");
    await open(page, s.rows[0]!);
    await paste(page, sheet);
    await caret(page, s.rows[0]!, 4);
    await page.keyboard.type("whole ");
    await expect.poll(async () => (await savedTexts(s.h))[0]).toBe("The whole jury and the public disagreed");
    if (await page.locator(panel).count()) {
      await at(page, "place").click();
      await expect.poll(() => page.locator(`${panel} [role=alert]`).innerText()).toContain("Your table will still be here.");
      await page.keyboard.press("Escape");
      await open(page, s.rows[0]!);
      expect(await page.locator(`${panel} .z73-data`).innerText()).toContain("3 rows × 3 columns");
      await at(page, "place").click();
    }
    await expect.poll(async () => (await saved(s)).length).toBe(1);
  });
}, 60_000);

it("a stalled connection while placing never puts the Table in twice", async () => {
  await studio(["The jury and the public disagreed"], async (s) => {
    let stalled = false;
    const page = await s.open("editor", "", async loading => {
      await loading.routeWebSocket(/.*/u, socket => {
        const server = socket.connectToServer();
        socket.onMessage(message => { if (!stalled) server.send(message); });
        server.onMessage(message => { if (!stalled) socket.send(message); });
      });
    });
    await open(page, s.rows[0]!);
    await paste(page, sheet);
    stalled = true;
    await at(page, "place").click();
    // The page gives up waiting for the confirmation after 12 s. The Table is in the script, so the panel has done its work.
    await page.locator(panel).waitFor({ state: "detached", timeout: 20_000 });
    expect(await page.locator("[data-z73-row]").count()).toBe(1);
    stalled = false;
    await page.evaluate(() => window.dispatchEvent(new Event("test-cut-sockets")));
    await expect.poll(async () => (await saved(s)).length, { timeout: 15_000 }).toBe(1);
    expect(await page.locator("[data-z73-row]").count()).toBe(1);
  });
}, 60_000);

it("Tab goes on from a changed field, quick ticks all count, and Escape in the script leaves the panel alone", async () => {
  await studio(["The jury and the public disagreed"], async (s) => {
    const page = await s.open("editor", "", interceptable);
    await open(page, s.rows[0]!);
    await paste(page, sheet);
    await at(page, "cancel").click();
    await open(page, s.rows[0]!);
    expect(await at(page, "row-1").count()).toBe(0); // Cancel gave it up.
    await paste(page, sheet);
    await at(page, "place").click();
    await page.locator(panel).waitFor({ state: "detached" });
    await page.locator("[data-z73-edit]").click();

    await at(page, "title").fill("Tabbed");
    await page.keyboard.press("Tab");
    await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement).dataset.z73Key)).toBe("paste");
    await expect.poll(async () => (await saved(s))[0]?.title).toBe("Tabbed");

    // Each tick can redraw the panel. Let Playwright wait for the current checkbox to be actionable.
    const first = await actAndHold(page, "command", "row 1", () => at(page, "row-1").check());
    await at(page, "row-2").check();
    const second = actAndHold(page, "command", "row 2", () => first.continue());
    const held = await second;
    expect(await at(page, "row-2").isChecked()).toBe(true);
    await at(page, "row-3").check();
    await held.continue();
    await expect.poll(async () => (await saved(s))[0]?.highlightRows).toEqual([1, 2, 3]);

    await caret(page, s.rows[0]!, 3);
    await page.keyboard.press("Escape");
    expect(await page.locator(panel).count()).toBe(1);
  });
}, 60_000);
