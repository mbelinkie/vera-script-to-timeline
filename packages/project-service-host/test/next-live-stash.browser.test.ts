import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { caret, prose, savedTexts, shows, studio, undoFocused } from "./next-live-studio.js";

// #2229: a Stash item's own actions in a signed-in session, with someone else writing.
async function stashRow(page: Page, rowId: string) {
  await prose(page, rowId).hover();
  await page.locator(`[data-rowmenu="${rowId}"]`).click();
  await page.locator('[data-cmt-rm-item="stash"]').click();
  await undoFocused(page);
}

it("#2229 edits, moves and deletes a Stash row while the other person writes, one Undo step each", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const id = rows[1]!;
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    // A named Stash section to move to.
    const start = await saved(), sectionId = randomUUID();
    const document = structuredClone(start.document);
    document.stashSections = [{ id: sectionId, title: "Later", rowIds: [] }];
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document });
    const [a, b] = await Promise.all([open("owner", "&panel=stash"), open("editor", "&panel=stash")]);
    const stashed = async () => (await saved()).document.stash?.flatMap(bundle => bundle.rows).find(row => row.id === id);
    const section = async () => (await saved()).document.stashOutline?.find(entry => entry.rowId === id)?.sectionId ?? null;
    const words = async () => { const row = await stashed(); return row?.type === "narration" ? row.text : null; };
    const act = async (key: string) => {
      await a.locator(`[data-cmt-stash] [data-more="${id}"]`).click();
      await a.locator(`[data-smenu] [data-sact="${key}"]`).click();
    };
    await stashRow(a, id);
    await shows(b, ["alpha one", "gamma three"]);
    await expect.poll(words).toBe("beta two");

    // Cancel with typed words drops them. studio() fails on any page error.
    const editor = a.locator("dialog.stash-row-editor");
    await act("edit");
    await editor.locator("[data-narration-editor]").first().press("End");
    await a.keyboard.type(" dropped");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await editor.waitFor({ state: "detached" });
    expect(await words()).toBe("beta two");

    // The other person types between opening the editor and Save.
    await act("edit");
    await editor.locator("[data-narration-editor]").first().press("End");
    await a.keyboard.type(" again");
    await caret(b, rows[0]!, 9);
    await b.keyboard.type(" peer");
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one peer", "gamma three"]);
    await editor.locator(".stash-row-editor__save").click();
    await editor.waitFor({ state: "detached" });
    await expect.poll(words).toBe("beta two again");
    await b.locator(`[data-sitem="${id}"]`).filter({ hasText: "beta two again" }).waitFor();
    await a.locator("[data-undo]").click();
    await expect.poll(words).toBe("beta two");

    await act("move");
    const dialog = a.locator("dialog.z57-stash-dialog");
    await dialog.getByRole("radio", { name: "Later", exact: true }).check();
    await b.keyboard.type(" more");
    await shows(a, ["alpha one peer more", "gamma three"]);
    await dialog.getByRole("button", { name: "Move", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await expect.poll(section).toBe(sectionId);
    await b.reload({ waitUntil: "commit" });
    await b.locator(`[data-sitem="${id}"]`).waitFor();
    await a.locator("[data-undo]").click();
    await expect.poll(section).toBe(null);

    await act("delete");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await expect.poll(stashed).toBeUndefined();
    await b.locator(`[data-sitem="${id}"]`).waitFor({ state: "detached" });
    await a.locator("[data-undo]").click();
    await expect.poll(words).toBe("beta two");
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one peer more", "gamma three"]);
  });
}, 90_000);
