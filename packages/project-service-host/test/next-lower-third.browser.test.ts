// DF-72 (#1176): placing and editing a lower third on the real page, saved by the real host.
import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { actAndHold, caret, interceptable, prose, savedTexts, status, studio, type Studio } from "./next-live-studio.js";

const panel = "[data-z72-panel]";
const field = (page: Page, name: string) => page.locator(`${panel} [data-f="${name}"]`);
const saved = async ({ h, rows }: Studio) => {
  const block = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.find(({ id }) => id === rows[0]);
  return block?.type === "narration" ? block.overlayEvents.map(event => event.lowerThird?.values) : [];
};
const focused = (page: Page) => page.evaluate(() => {
  const at = document.activeElement!;
  return at.getAttribute("data-f") ?? (at.hasAttribute("data-z33-card") ? "card" : at.tagName);
});
async function choose(page: Page, row: string) {
  await caret(page, row, 0, 9);
  await prose(page, row).dispatchEvent("mouseup");
  await page.locator('[data-cmt-selbtn="visual"]').click();
  await page.locator('[data-z51-selection-menu] [data-z51-action="select:graphic"]').click();
  await page.locator('[data-z73-graphic-menu] [data-z51-action="select:lower-third"]').click();
  await page.locator(panel).waitFor();
}

it("a lower third is placed on words, then each change saves by itself, and Undo follows in the open panel", async () => {
  await studio(["Nemo sang The Code"], async (s) => {
    const page = await s.open("editor");
    await choose(page, s.rows[0]!);
    expect(await page.locator(panel).innerText()).toContain("V4 over “Nemo sang”");

    // Nothing is placed until there is a Country and a Year.
    await page.locator("[data-z72-place]").click();
    expect(await page.locator("[data-z72-status]").innerText()).toBe("Choose a Country.");
    expect(await focused(page)).toBe("country");
    await field(page, "country").selectOption("switzerland");
    await page.locator("[data-z72-place]").click();
    expect(await focused(page)).toBe("year");
    expect(await saved(s)).toEqual([]);
    await field(page, "year").fill("2024");
    expect(await field(page, "top").inputValue()).toBe("“The Code”");
    await page.locator("[data-z72-place]").click();
    const first = { country: "switzerland", year: 2024, topLineOverride: null, bottomLineOverride: null, badgeOverrideAssetId: null };
    await expect.poll(() => saved(s)).toEqual([first]);
    await page.locator(panel).waitFor({ state: "detached" });
    await expect.poll(() => focused(page)).toBe("card");

    // The card opens it again. There is no Save button: a change saves as it is made.
    await page.keyboard.press("Enter");
    await page.locator(panel).waitFor();
    expect(await page.locator(`${panel} button`).count()).toBe(1);
    await field(page, "year").fill("2023");
    await page.keyboard.press("Tab");
    await expect.poll(() => saved(s)).toEqual([{ ...first, year: 2023 }]);
    expect(await focused(page)).toBe("ovr-top");
    expect(await field(page, "ovr-top").evaluate(el => [getComputedStyle(el).outlineWidth, getComputedStyle(el).outlineColor]))
      .toEqual(["2px", "rgb(244, 225, 185)"]);
    await page.locator("[data-undo]").click();
    await expect.poll(() => saved(s)).toEqual([first]);
    await expect.poll(() => field(page, "year").inputValue()).toBe("2024");

    // An override starts from the automatic words. Typing goes on while the save redraws the script.
    await field(page, "ovr-top").check();
    await expect.poll(() => saved(s)).toEqual([{ ...first, topLineOverride: "“The Code”" }]);
    await field(page, "top").fill("The winner");
    await page.keyboard.press("Enter");
    await page.keyboard.type("!");
    await expect.poll(async () => (await saved(s))[0]?.topLineOverride).toBe("The winner");
    expect(await field(page, "top").inputValue()).toBe("The winner!");
    expect(await focused(page)).toBe("top");

    // Closing keeps the last words, and focus goes back to the card.
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await saved(s))[0]?.topLineOverride).toBe("The winner!");
    expect(await page.locator(panel).count()).toBe(0);
    await expect.poll(() => focused(page)).toBe("card");

    // Otis has no Year; the next country gets it back. Without one, the panel asks and saves nothing.
    await page.locator("[data-z33-card]").click();
    await field(page, "country").selectOption("otis");
    await expect.poll(async () => (await saved(s))[0]).toMatchObject({ country: "otis" });
    expect((await saved(s))[0]).not.toHaveProperty("year");
    expect(await field(page, "year").isDisabled()).toBe(true);
    await field(page, "country").selectOption("croatia");
    await expect.poll(async () => (await saved(s))[0]).toMatchObject({ country: "croatia", year: 2024 });
    await field(page, "year").fill("");
    await page.keyboard.press("Tab");
    expect(await page.locator("[data-z72-status]").innerText()).toBe("Enter a Year as a whole number.");
    await field(page, "fclose").click();
    expect(await page.locator(panel).count()).toBe(0);
    expect((await saved(s))[0]?.year).toBe(2024);
    expect(await status(page)).not.toMatch(/could not|couldn’t/iu);
  });
}, 60_000);

it("the panel moves by its header and a menu opened elsewhere closes it", async () => {
  await studio(["Nemo sang The Code"], async (s) => {
    const page = await s.open("editor");
    await choose(page, s.rows[0]!);
    const before = (await page.locator(panel).boundingBox())!;
    await page.mouse.move(before.x + 60, before.y + 15);
    await page.mouse.down();
    await page.mouse.move(before.x - 140, before.y + 65, { steps: 4 });
    await page.mouse.up();
    const after = (await page.locator(panel).boundingBox())!;
    expect([after.x - before.x, after.y - before.y].map(Math.round)).toEqual([-200, 50]);
    await field(page, "fclose").click();
    expect(await page.locator(panel).count()).toBe(0);
    expect(await saved(s)).toEqual([]);
    await choose(page, s.rows[0]!);
    await page.locator(`[data-rowmenu="${s.rows[0]!}"]`).click({ force: true });
    await expect.poll(() => page.locator(panel).count()).toBe(0);
  });
}, 60_000);

it("a saved template VERA doesn't have is named beside the script, and choosing revision 2 or removing it is one step", async () => {
  await studio(["Nemo sang The Code"], async (s) => {
    const { h, rows } = s;
    let page = await s.open("editor");
    await choose(page, rows[0]!);
    await field(page, "country").selectOption("otis");
    await page.locator("[data-z72-place]").click();
    await expect.poll(async () => (await saved(s)).length).toBe(1);
    const revision = async () => {
      const block = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks[0];
      return block?.type === "narration" ? block.overlayEvents[0]?.lowerThird?.templateRevision : undefined;
    };
    const pinned = await revision();
    await page.close();

    const head = await h.documents.getDocument(h.projectId, h.actors.owner!), document = structuredClone(head.document);
    const row = document.activeDraft.blocks[0]!;
    if (row.type !== "narration") throw new Error("Expected the narration row");
    row.overlayEvents[0]!.lowerThird!.templateRevision = `sha256:${"0".repeat(64)}`;
    const second = structuredClone(row.overlayEvents[0]!);
    second.id = randomUUID(); second.payload.payloadId = randomUUID();
    row.overlayEvents.push(second);
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: head.revision, clientMutationId: randomUUID(), document });

    page = await s.open("editor");
    const alert = page.locator("[data-z72-template-missing]");
    expect(await alert.innerText()).toContain("This lower third uses a template VERA doesn’t have");
    // Opening a card changes nothing: it shows the alert for that graphic.
    await page.locator(`[data-z33-card="${second.id}"]`).click();
    expect(await alert.getAttribute("data-z72-template-missing")).toBe(second.id);
    expect(await revision()).not.toBe(pinned);
    await alert.getByRole("button", { name: "Remove" }).click();
    await expect.poll(async () => (await saved(s)).length).toBe(1);
    await alert.getByRole("button", { name: "Choose template" }).click();
    await expect.poll(revision).toBe(pinned);
    await expect.poll(() => alert.count()).toBe(0);
    expect((await saved(s))[0]).toMatchObject({ country: "otis" });
    await page.keyboard.press("Escape");

    // One Undo brings the old template, and its alert, back; Remove takes the graphic off.
    await page.locator("[data-undo]").click();
    await alert.waitFor();
    await alert.getByRole("button", { name: "Remove" }).click();
    await expect.poll(() => saved(s)).toEqual([]);
    await expect.poll(() => alert.count()).toBe(0);
  });
}, 60_000);

async function placed(page: Page, row: string) {
  await choose(page, row);
  await field(page, "country").selectOption("switzerland");
  await field(page, "year").fill("2024");
  await page.locator("[data-z72-place]").click();
  await page.locator(panel).waitFor({ state: "detached" });
  await expect.poll(() => focused(page)).toBe("card");
}

it("words typed in the script while a field saves are kept, and typing in the row doesn't stop the next change", async () => {
  await studio(["Nemo sang The Code", "Second row"], async (s) => {
    const page = await s.open("editor", "", interceptable);
    await placed(page, s.rows[0]!);
    await page.keyboard.press("Enter");
    await field(page, "year").fill("2023");
    // Leaving the field for another row starts the save, which is held while the writer goes on.
    const save = await actAndHold(page, "command", "the Year", () => caret(page, s.rows[1]!, 10));
    await page.keyboard.type(" keeps every");
    await save.continue();
    await page.keyboard.type(" word typed here", { delay: 25 });
    await expect.poll(() => savedTexts(s.h)).toEqual(["Nemo sang The Code", "Second row keeps every word typed here"]);
    await expect.poll(async () => (await saved(s))[0]?.year).toBe(2023);

    // The graphic didn't change when its row did.
    await caret(page, s.rows[0]!, 18);
    await page.keyboard.type(" live");
    await expect.poll(async () => (await savedTexts(s.h))[0]).toBe("Nemo sang The Code live");
    if (!await page.locator(panel).count()) await page.locator("[data-z33-card]").click();
    await field(page, "year").fill("2022");
    await page.keyboard.press("Tab");
    await expect.poll(async () => (await saved(s))[0]?.year).toBe(2022);
    expect(await focused(page)).toBe("ovr-top");
  });
}, 60_000);

it("a refused save brings the closed panel back with what was typed, and Otis doesn't lose the Year", async () => {
  await studio(["Nemo sang The Code"], async (s) => {
    const page = await s.open("editor", "", interceptable);
    await placed(page, s.rows[0]!);
    await page.keyboard.press("Enter");
    await field(page, "country").selectOption("otis");
    await expect.poll(async () => (await saved(s))[0]?.country).toBe("otis");
    await field(page, "country").selectOption("switzerland");
    await expect.poll(() => saved(s)).toMatchObject([{ country: "switzerland", year: 2024 }]);

    await field(page, "ovr-top").check();
    await expect.poll(async () => (await saved(s))[0]?.topLineOverride).toBe("“The Code”");
    await field(page, "top").fill("My own line");
    const save = await actAndHold(page, "command", "the Top line", () => page.keyboard.press("Escape"));
    expect(await page.locator(panel).count()).toBe(0);
    await save.fulfill({ status: 500, json: { error: "test" } });
    await page.locator(panel).waitFor();
    expect(await field(page, "top").inputValue()).toBe("My own line");
    // Closing again gives up without trapping anyone, and leaves the words on the page.
    await page.keyboard.press("Escape");
    expect(await page.locator(panel).count()).toBe(0);
    await expect.poll(() => page.locator("body").innerText()).toContain("My own line");
    expect((await saved(s))[0]?.topLineOverride).toBe("“The Code”");
    await page.locator("[data-z33-card]").click();
    await field(page, "top").fill("My own line");
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await saved(s))[0]?.topLineOverride).toBe("My own line");
  });
}, 60_000);

it("pressing another lower third's card straight from a changed field saves the first and opens the second", async () => {
  await studio(["Nemo sang The Code", "Second row here"], async (s) => {
    const page = await s.open("editor");
    await placed(page, s.rows[0]!);
    await placed(page, s.rows[1]!);
    const card = (row: number) => page.locator(`[data-rowband="${s.rows[row]!}"] [data-z33-card]`);
    await card(0).click();
    await field(page, "year").fill("2023");
    await card(1).click();
    await expect.poll(async () => (await saved(s))[0]?.year).toBe(2023);
    await expect.poll(() => page.locator(panel).getAttribute("data-z72-panel")).toBe(await card(1).getAttribute("data-z33-card"));
  });
}, 60_000);

it("the lower third menu deletes only its saved occurrence, and Undo restores it", async () => {
  await studio(["Nemo sang The Code"], async (s) => {
    const page = await s.open("editor");
    await placed(page, s.rows[0]!);
    const current = async () => {
      const row = (await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!)).document.activeDraft.blocks.find(({ id }) => id === s.rows[0]);
      if (row?.type !== "narration") throw new Error("Expected narration");
      return row;
    };
    await expect.poll(async () => (await current()).overlayEvents.length).toBe(1);
    const before = await current();
    const event = before.overlayEvents[0]!;
    const card = page.locator(`[data-z33-card="${event.id}"]`);
    const trigger = card.locator("[data-vmore]");
    await card.hover();
    await trigger.click();
    const menu = page.locator('[data-menu-pop][aria-label="Graphic actions"]');
    await menu.waitFor();
    expect(await page.locator(panel).count()).toBe(0);
    expect(await trigger.getAttribute("data-z33-unwired")).toBeNull();
    await page.keyboard.press("Escape");
    await trigger.focus();
    await page.keyboard.press("Enter");
    await menu.waitFor();
    await menu.locator('[data-z51-action="delete"]').click();
    await expect.poll(async () => (await current()).overlayEvents).toEqual([]);
    expect((await current()).primaryVisualSequence).toEqual(before.primaryVisualSequence);
    expect((await current()).text).toBe(before.text);
    await expect.poll(() => card.count()).toBe(0);
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await current()).overlayEvents).toEqual(before.overlayEvents);
    await page.reload();
    await card.waitFor();
  });
}, 60_000);

it("opens a lower third discussion from its menu and persists the exact card marker", async () => {
  await studio(["Nemo sang The Code"], async (s) => {
    const page = await s.open("editor");
    await placed(page, s.rows[0]!);
    await expect.poll(async () => (await saved(s)).length).toBe(1);
    const { document } = await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!);
    const row = document.activeDraft.blocks.find(block => block.id === s.rows[0]);
    if (row?.type !== "narration") throw new Error("Expected narration");
    const event = row.overlayEvents[0]!;
    const card = page.locator(`[data-z33-card="${event.id}"]`);
    const trigger = card.locator("[data-vmore]");
    await card.hover();
    await trigger.click();
    await page.locator('[data-menu-pop] [data-z51-action="comment"]').click();
    await page.locator("[data-cmt-composer]").fill("Check this lower third");
    await page.locator("[data-cmt-post]").click();
    const read = async () => await (await s.h.request(`/authoring/projects/${s.h.projectId}/comments`, "owner")).json() as {
      threads: { id: string; attachment: { status: string; anchor: unknown }; messages: { body: string }[] }[];
    };
    const anchor = { kind: "card", blockId: row.id, cardId: event.id };
    await expect.poll(async () => (await read()).threads.map(({ attachment }) => attachment)).toMatchObject([
      { status: "attached", anchor },
    ]);
    const thread = (await read()).threads[0]!;
    expect(thread.messages[0]?.body).toBe("Check this lower third");
    const marker = card.locator(`[data-cmt-marker="${event.id}"]`);
    await marker.waitFor();
    await page.reload();
    await marker.waitFor();
    await marker.click();
    await page.locator(`[data-cmt-panel="${thread.id}"]`).waitFor();
    expect(await page.locator(`[data-cmt-panel="${thread.id}"]`).innerText()).toContain("Check this lower third");
    const viewer = await s.open("viewer");
    const viewerCard = viewer.locator(`[data-z33-card="${event.id}"]`);
    await viewerCard.locator("[data-cmt-marker]").waitFor();
    expect(await viewerCard.locator("[data-vmore]").count()).toBe(0);
  });
}, 90_000);
