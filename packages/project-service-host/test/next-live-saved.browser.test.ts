import { randomUUID } from "node:crypto";
import type { SectionBlock } from "@vera/contracts/v2";
import { ProjectDocumentError, ProjectDocumentService } from "@vera/project-documents";
import type { Page } from "playwright";
import { expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { researchRangeFixture } from "./research-range-fixture.js";

import { overTheLimit, refuseOverTheLimit } from "./over-the-limit.js";
import { failRestoreDraftReadsOnReload, restoreDraftReadAttempts, storedRestoreDrafts } from "./restore-draft-read-fixture.js";
import { caret, narration, opened, place, prose, savedTexts, shows, status, studio, texts, undoFocused, type Fixture } from "./next-live-studio.js";

// #1979: edits the host saves itself (Stash placement, Restore) and Sorting, with
// two signed-in people on /next/. Each arrives on the other page without a reload.

async function stashRow(page: Page, rowId: string) {
  await prose(page, rowId).hover();
  await page.locator(`[data-rowmenu="${rowId}"]`).click();
  await page.locator('[data-cmt-rm-item="stash"]').click();
  await undoFocused(page);
}
/** Place or copy a Stash item at the first place offered whose label has `where`. */
async function fromStash(page: Page, rowId: string, act: "place" | "copy", where: RegExp) {
  await page.locator(`[data-more="${rowId}"]`).click();
  await page.locator(`[data-sact="${act}"]`).click();
  await page.locator("[data-place] [data-gap]").filter({ hasText: where }).first().click();
  await page.locator("[data-placego]").click();
  await page.locator("[data-place]").first().waitFor({ state: "detached" });
}

it("returns and copies Stash material while the other person types, and undoes only that", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&panel=stash"), open("editor", "&panel=stash")]);
    await stashRow(a, rows[1]!);
    await shows(b, ["alpha one", "gamma three"]);
    await b.locator(`[data-more="${rows[1]!}"]`).waitFor();

    // B types all the way through A's Return.
    await caret(b, rows[0]!, 9);
    const typing = b.keyboard.type(" and B keeps typing here", { delay: 60 });
    await fromStash(a, rows[1]!, "place", /^After .alpha/u);
    await typing;
    expect(await status(a)).toBe("");
    const returned = ["alpha one and B keeps typing here", "beta two", "gamma three"];
    await shows(b, returned);
    await shows(a, returned);
    expect(await status(a)).toBe("");
    expect(await b.locator(`[data-more="${rows[1]!}"]`).count()).toBe(0);

    // Undo puts back only the Return; B's words stay. Redo returns it again.
    await a.locator("[data-undo]").click();
    await shows(b, ["alpha one and B keeps typing here", "gamma three"]);
    await shows(a, ["alpha one and B keeps typing here", "gamma three"]);
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await shows(b, returned);
    await shows(a, returned);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(returned);

    // A copy leaves the Stash item where it is.
    await stashRow(a, rows[2]!);
    await b.locator(`[data-more="${rows[2]!}"]`).waitFor();
    await fromStash(b, rows[2]!, "copy", /^After .alpha/u);
    await expect.poll(async () => (await texts(a)).filter(text => text === "gamma three").length).toBe(1);
    expect(await a.locator(`[data-more="${rows[2]!}"]`).count()).toBe(1);
    await expect.poll(() => texts(a)).toEqual(await texts(b));
  });
}, 90_000);

// Research #890: the front door refuses a save over a person's allowance in its own words.
it("says why a save over the usage limit was refused, keeps the words, and saves once it may", async () => {
  await studio(["alpha one", "beta two"], async ({ h, rows, open }) => {
    const a = await open("owner", "&panel=stash");
    await stashRow(a, rows[1]!);
    await refuseOverTheLimit(a, "**/extras-operations");
    await fromStash(a, rows[1]!, "place", /^After .alpha/u);
    await expect.poll(() => status(a)).toBe(overTheLimit);
    // Not done, not lost: it is still in the Stash, and the script is as it was.
    expect(await a.locator(`[data-more="${rows[1]!}"]`).count()).toBe(1);
    expect(await texts(a)).toEqual(["alpha one"]);
    await a.unroute("**/extras-operations");
    await fromStash(a, rows[1]!, "place", /^After .alpha/u);
    await shows(a, ["alpha one", "beta two"]);

    // Typing itself is never refused. If joining again is, the words stay and are sent later.
    await refuseOverTheLimit(a, "**/collaboration-ticket");
    await a.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
    await caret(a, rows[0]!, 9);
    await a.keyboard.type(" and more");
    await expect.poll(() => status(a)).toBe("Couldn’t save the script. Your unsaved changes are still here.");
    expect(await texts(a)).toEqual(["alpha one and more", "beta two"]);
    await a.unroute("**/collaboration-ticket");
    await expect.poll(() => savedTexts(h), { timeout: 45_000 }).toEqual(["alpha one and more", "beta two"]);
  });
}, 90_000);

it("refuses to undo a Return once the other person has written in the row", async () => {
  await studio(["alpha one", "beta two"], async ({ rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&panel=stash"), open("editor")]);
    await caret(a, rows[0]!, 9);
    await a.keyboard.type(" mine");
    await stashRow(a, rows[1]!);
    await fromStash(a, rows[1]!, "place", /^After .alpha/u);
    await expect.poll(async () => (await texts(b)).length).toBe(2);
    await caret(b, rows[1]!, 8);
    await b.keyboard.type(" kept");
    await expect.poll(async () => (await texts(a)).includes("beta two kept")).toBe(true);
    await a.locator("[data-undo]").click();
    await expect.poll(() => status(a)).toContain("could not be applied because the affected edit changed.");
    expect((await texts(b)).includes("beta two kept")).toBe(true);
    // A's earlier typing is not stuck behind the refused step.
    await a.locator("[data-undo]").click();
    await a.locator("[data-undo]").click();
    await expect.poll(async () => (await texts(b)).includes("alpha one")).toBe(true);
    expect((await texts(b)).includes("beta two kept")).toBe(true);
  });
}, 90_000);

it("#2274 recovers from a refused live Undo and saves later typing without reloading", async () => {
  await studio(["alpha one", "beta two"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(a, rows[0]!, 9);
    await a.keyboard.type("!");
    await shows(b, ["alpha one!", "beta two"]);
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one!", "beta two"]);
    // Refuse exactly the next live update at the actual host's Page-write
    // integrity check, after the first edit is durably saved.
    const guard = vi.spyOn(ProjectDocumentService.prototype, "assertLivePageWrites")
      .mockRejectedValueOnce(new ProjectDocumentError("invalid_request", 400, { operationCode: "PAGE_COMMAND_REQUIRED" }));
    try {
      await a.locator("[data-undo]").click();
      await expect.poll(() => guard.mock.calls.length).toBeGreaterThan(0);
      await expect.poll(() => status(a)).toMatch(/change (?:couldn’t be|wasn’t) saved/i);
      await expect.poll(() => texts(a), { timeout: 15_000 }).toEqual(["alpha one!", "beta two"]);
      expect(await texts(b)).toEqual(["alpha one!", "beta two"]);
      await caret(a, rows[1]!, 8);
      await a.keyboard.type(" next");
      await shows(b, ["alpha one!", "beta two next"]);
      await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["alpha one!", "beta two next"]);
    } finally { guard.mockRestore(); }
  });
}, 90_000);

const sortOrder = (page: Page) => page.locator("[data-orow]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-orow")));
const sortStatus = (page: Page) => page.locator("#next-frame").innerText();
async function moveBefore(page: Page, rowId: string, beforeRowId: string) {
  await page.locator(`[data-ohandle="${rowId}"]`).click();
  await page.locator(`[data-z56-dialog] [data-before-row-id="${beforeRowId}"]`).click();
}
async function acceptSorting(page: Page) {
  await page.locator("[data-oback]").click();
  await page.locator("[data-z56-dialog] [data-oaccept]").click();
  await page.locator("#z20-script [data-prose]").first().waitFor();
}

it("sorts rows under the other person's typing, and accepting keeps their words", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&z56-state=sorting"), open("editor")]);
    await expect.poll(() => sortOrder(a)).toEqual(rows);
    await caret(b, rows[0]!, 9);
    const typing = b.keyboard.type(" typed during sorting", { delay: 60 });
    await moveBefore(a, rows[2]!, rows[0]!);
    const sorted = [rows[2], rows[0], rows[1]];
    await expect.poll(() => sortOrder(a), { timeout: 15_000 }).toEqual(sorted);
    await typing;
    // The open list takes B's newer words, and B sees nothing until A accepts.
    await expect.poll(() => a.locator(`[data-orow="${rows[0]!}"]`).innerText(), { timeout: 10_000 }).toContain("during sorting");
    expect(await sortOrder(a)).toEqual(sorted);
    expect(await texts(b)).toEqual(["alpha one typed during sorting", "beta two", "gamma three"]);
    await acceptSorting(a);
    const after = ["gamma three", "alpha one typed during sorting", "beta two"];
    await shows(b, after);
    await shows(a, after);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(after);
  });
}, 90_000);

it("moves a section while the other person types in it, and both see it in its new place", async () => {
  const seed = await accountFixture();
  const saved = await seed.documents.getDocument(seed.projectId, seed.actors.owner!);
  const document = structuredClone(saved.document);
  const section = (title: string): SectionBlock => {
    const id = randomUUID();
    return { type: "section", id, orderKey: "section-" + id, title, version: 1 };
  };
  const [first, second] = [section("Opening"), section("Ending")];
  const [one, two, three] = ["alpha one", "beta two", "gamma three"].map(narration);
  document.activeDraft.blocks = [first, one!, two!, second, three!];
  await seed.documents.putDocument(seed.projectId, seed.actors.owner!, {
    expectedRevision: saved.revision, clientMutationId: randomUUID(), document });
  await opened(seed, async ({ h, open }) => {
    const [a, b] = await Promise.all([open("owner", "&z56-state=sorting"), open("editor")]);
    await expect.poll(() => sortOrder(a)).toEqual([one!.id, two!.id, three!.id]);
    await caret(b, three!.id, 11);
    const typing = b.keyboard.type(" typed while it moves", { delay: 60 });
    await a.locator(`[data-osechandle="${second.id}"]`).click();
    await a.locator(`[data-z56-dialog] [data-before-section-id="${first.id}"]`).click();
    await expect.poll(() => sortOrder(a), { timeout: 15_000 }).toEqual([three!.id, one!.id, two!.id]);
    await typing;
    const words = "gamma three typed while it moves";
    expect(await texts(b)).toEqual(["alpha one", "beta two", words]);
    await acceptSorting(a);
    for (const page of [b, a]) await shows(page, [words, "alpha one", "beta two"]);
    // B is still in the row that moved, and goes on writing there.
    expect(await place(b)).toEqual([three!.id, words.length, words.length]);
    await b.keyboard.type("!");
    await shows(a, [words + "!", "alpha one", "beta two"]);
    const order = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.map(block => block.id);
    await expect.poll(order, { timeout: 10_000 }).toEqual([second.id, three!.id, first.id, one!.id, two!.id]);
    await expect.poll(async () => (await savedTexts(h))[1], { timeout: 10_000 }).toBe(words + "!");
    expect([await status(a), await status(b)]).toEqual(["", ""]);
  });
}, 90_000);

it("adds, renames and undoes a section break while the other person writes, without losing the name being typed", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    const headings = (page: Page) => page.locator("#z20-script [data-sechead] h2").allInnerTexts();
    await caret(b, rows[0]!, 9);
    const typing = b.keyboard.type(" typed the whole time", { delay: 60 });
    await a.locator(`[data-z20-gap-from="${rows[1]!}"][data-z20-gap-to="${rows[2]!}"] [data-z20-gap-more]`).click();
    await a.locator('[data-z20-section-item="add"]').click();
    await a.keyboard.type("The crossing", { delay: 60 });
    await typing;
    // B adds a row too: the unfinished name stays where it is.
    await b.keyboard.press("Tab");
    await b.keyboard.type("new row");
    await expect.poll(async () => (await texts(b)).includes("new row")).toBe(true);
    expect(await a.locator("[data-secedit]").inputValue()).toBe("The crossing");
    await a.keyboard.press("Enter");
    const words = ["alpha one typed the whole time", "new row", "beta two", "gamma three"];
    for (const page of [a, b]) {
      await expect.poll(() => headings(page), { timeout: 5_000 }).toEqual(["The crossing"]);
      await shows(page, words);
    }
    await a.locator("[data-sechead]").hover();
    await a.locator("[data-secmore]").click();
    await a.locator('[data-z20-section-item="rename"]').click();
    await a.keyboard.type("Fog");
    await a.keyboard.press("Enter");
    await expect.poll(() => headings(b), { timeout: 5_000 }).toEqual(["Fog"]);
    await a.locator("[data-undo]").click();
    await expect.poll(() => headings(b), { timeout: 5_000 }).toEqual(["The crossing"]);
    await undoFocused(a);
    // Undoing the break takes nothing of B's with it.
    await a.locator("[data-undo]").click();
    for (const page of [a, b]) {
      await expect.poll(() => headings(page), { timeout: 5_000 }).toEqual([]);
      await shows(page, words);
    }
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(words);
    expect([await status(a), await status(b)]).toEqual(["", ""]);
  });
}, 90_000);

it("keeps a pending order when the other person removes a row it moves, and goes on if they undo that", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&z56-state=sorting"), open("editor")]);
    await moveBefore(a, rows[2]!, rows[0]!);
    const sorted = [rows[2], rows[0], rows[1]];
    await expect.poll(() => sortOrder(a), { timeout: 15_000 }).toEqual(sorted);
    await stashRow(b, rows[2]!);
    await expect.poll(() => sortStatus(a), { timeout: 15_000 }).toContain("Someone else changed a row you are also moving.");
    expect(await sortOrder(a)).toEqual(sorted);
    await b.locator("[data-undo]").click();
    await expect.poll(() => sortStatus(a), { timeout: 15_000 }).toContain("Sorting changes pending.");
    await acceptSorting(a);
    await shows(b, ["gamma three", "alpha one", "beta two"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["gamma three", "alpha one", "beta two"]);
  });
}, 90_000);

async function restore(page: Page, checkpointId: string) {
  await page.locator("[data-r32hist-btn]").click();
  const history = page.locator('[data-z62-history="available"]');
  await history.locator(`[data-r32cp="${checkpointId}"] [data-r32cp-restore]:not([disabled])`).click();
  await history.locator("[data-z62-restore-confirm]").click();
}
async function checkpoint(h: Fixture, name: string) {
  const checkpointId = randomUUID();
  const { revision } = await h.documents.getDocument(h.projectId, h.actors.owner!);
  await h.documents.createCheckpoint(h.projectId, h.actors.owner!, { checkpointId, clientMutationId: randomUUID(), sourceRevision: revision, name });
  return checkpointId;
}

it("restores a checkpoint for both people, and both go on editing the restored script", async () => {
  await studio(["alpha one", "beta two"], async ({ h, rows, open }) => {
    const checkpointId = await checkpoint(h, "Before");
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(b, rows[0]!, 9);
    await b.keyboard.type(" later words");
    await shows(a, ["alpha one later words", "beta two"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["alpha one later words", "beta two"]);
    await restore(a, checkpointId);
    await expect.poll(() => texts(b), { timeout: 15_000 }).toEqual(["alpha one", "beta two"]);
    await expect.poll(() => texts(a), { timeout: 15_000 }).toEqual(["alpha one", "beta two"]);
    await a.locator('#next-frame[data-state="ready"]').waitFor();
    // Nothing from before the Restore can be undone back into it.
    expect(await b.locator("[data-undo]").getAttribute("aria-disabled")).toBe("true");
    await caret(b, rows[1]!, 8);
    await b.keyboard.type(" after");
    await shows(a, ["alpha one", "beta two after"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["alpha one", "beta two after"]);
    expect(await status(b)).toBe("");
  });
}, 90_000);

it("tells someone who was offline during a Restore that their edits were kept as a draft", async () => {
  await studio(["alpha one", "beta two"], async ({ h, rows, open }) => {
    const checkpointId = await checkpoint(h, "Before");
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(a, rows[1]!, 8);
    await a.keyboard.type(" more");
    await shows(b, ["alpha one", "beta two more"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["alpha one", "beta two more"]);
    await b.route("**/collaboration-ticket", route => route.abort());
    await b.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
    await caret(b, rows[0]!, 9);
    await b.keyboard.type(" written offline");
    await expect.poll(() => status(b)).toBe("Couldn’t save the script. Your unsaved changes are still here.");
    await restore(a, checkpointId);
    await expect.poll(() => savedTexts(h), { timeout: 15_000 }).toEqual(["alpha one", "beta two"]);
    await b.unroute("**/collaboration-ticket");
    await expect.poll(() => status(b), { timeout: 45_000 })
      .toBe("A checkpoint was restored while you were offline. Your edits were kept as a draft.");
    await expect.poll(() => texts(b), { timeout: 10_000 }).toEqual(["alpha one", "beta two"]);
    expect(await savedTexts(h)).toEqual(["alpha one", "beta two"]);

    // #1193: fail reads of the real retained record on the next opening.
    // Saving the live script is independent of reading that local record.
    const records = await storedRestoreDrafts(b);
    expect(records).toHaveLength(1);
    expect(JSON.stringify(records)).toContain("written offline");
    await failRestoreDraftReadsOnReload(b);
    let tickets = 0;
    b.on("request", request => { if (request.url().endsWith("/collaboration-ticket")) tickets++; });
    await b.reload();
    await b.locator('#next-frame[data-state="ready"]').waitFor();
    const warning = "Saved Restore drafts could not be loaded.";
    const retry = b.locator("[data-sync-retry]");
    await expect.poll(() => status(b)).toBe(warning);
    await expect.poll(() => b.locator("[data-sync]").innerText()).toBe("Saved");
    const readState = () => b.evaluate<{ settled: boolean; restoreDraftReadState: string }>(
      'import("/next/app.js").then(app => app.currentEdits())');
    await expect.poll(readState).toMatchObject({ settled: true, restoreDraftReadState: "failed" });
    await expect.poll(() => retry.isVisible()).toBe(true);
    expect(await restoreDraftReadAttempts(b)).toBe(1);
    const connectedTickets = tickets;
    await retry.click();
    await expect.poll(() => restoreDraftReadAttempts(b)).toBe(2);
    await expect.poll(() => retry.isVisible()).toBe(true);
    expect(await status(b)).toBe(warning);
    await retry.click();
    await expect.poll(() => status(b)).toBe("");
    expect(await retry.count()).toBe(0);
    await expect.poll(readState).toMatchObject({ settled: true, restoreDraftReadState: "ready" });
    expect(await restoreDraftReadAttempts(b)).toBe(3);
    expect(tickets).toBe(connectedTickets);
    expect(await storedRestoreDrafts(b)).toEqual(records);
    expect(await b.locator("[data-sync]").innerText()).toBe("Saved");
    expect(await savedTexts(h)).toEqual(["alpha one", "beta two"]);
    await caret(b, rows[0]!, 9);
    await b.keyboard.type(" after recovery");
    await shows(a, ["alpha one after recovery", "beta two"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["alpha one after recovery", "beta two"]);

    // A member who may now only read has no save state, but can still load the drafts kept here.
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "viewer");
    await b.reload();
    await b.locator('#next-frame[data-state="ready"]').waitFor();
    await expect.poll(() => status(b)).toBe(warning);
    const label = await b.locator("[data-sync]").innerText();
    await expect.poll(() => retry.isVisible()).toBe(true);
    await retry.click();
    await expect.poll(() => restoreDraftReadAttempts(b)).toBe(2);
    await expect.poll(() => retry.isVisible()).toBe(true);
    await retry.click();
    await expect.poll(() => status(b)).toBe("");
    expect(await retry.count()).toBe(0);
    expect(await b.locator("[data-sync]").innerText()).toBe(label);
    expect(label).not.toContain("Saved");
    expect(await storedRestoreDrafts(b)).toEqual(records);
    expect(await savedTexts(h)).toEqual(["alpha one after recovery", "beta two"]);
  });
}, 120_000);


it("#2229 direct original-gap Restore persists exact row identity and reverses only its own change", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&panel=stash&stash-view=script"), open("editor")]);
    await stashRow(a, rows[1]!);
    await shows(b, ["alpha one", "gamma three"]);
    const restore = a.locator(`[data-xrestore="${rows[1]!}"]`);
    await restore.waitFor();
    expect(await restore.innerText()).toBe("Restore");
    await caret(b, rows[0]!, 9);
    await b.keyboard.type(" kept");
    await shows(a, ["alpha one kept", "gamma three"]);
    await restore.click();
    const restored = ["alpha one kept", "beta two", "gamma three"];
    await shows(a, restored);
    await shows(b, restored);
    const savedIds = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.map(block => block.id);
    await expect.poll(savedIds).toEqual(rows);
    await b.reload({ waitUntil: "commit" });
    await b.locator('#next-frame[data-state="ready"]').waitFor();
    await shows(b, restored);
    expect(await b.locator("#z20-script [data-prose]").evaluateAll(nodes =>
      nodes.map(node => node.getAttribute("data-prose")))).toEqual(rows);
    await a.locator("[data-undo]").click();
    await shows(b, ["alpha one kept", "gamma three"]);
    await restore.waitFor();
    await expect.poll(savedIds).toEqual([rows[0], rows[2]]);
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await shows(b, restored);
    await expect.poll(savedIds).toEqual(rows);
    await expect.poll(() => savedTexts(h)).toEqual(restored);
  });
}, 90_000);


it("#2229 duplicates and deletes Extras durably, with peer-safe Undo and Viewer refusal", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&panel=stash&stash-view=script"), open("editor")]);
    const id = rows[1]!;
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const stashIds = async () => (await saved()).document.stash?.flatMap(bundle => bundle.rows.map(row => row.id)) ?? [];
    const menu = async (key: string) => {
      await a.locator(`[data-more="${id}"]`).click();
      await a.locator(`[data-sact="${key}"]`).click();
    };
    await stashRow(a, id);
    await expect.poll(stashIds).toEqual([id]);
    const original = (await saved()).document.stash![0]!;
    await menu("duplicate-extra");
    await expect.poll(async () => (await stashIds()).length).toBe(2);
    const duplicateIds = await stashIds();
    expect(duplicateIds).toContain(id);
    expect(new Set(duplicateIds).size).toBe(2);
    expect((await saved()).document.stash!.find(bundle => bundle.rows.some(row => row.id === id))).toEqual(original);
    await caret(b, rows[0]!, 9);
    await b.keyboard.type(" peer");
    await shows(a, ["alpha one peer", "gamma three"]);
    await a.locator("[data-undo]").click();
    await expect.poll(stashIds).toEqual([id]);
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(stashIds).toEqual(duplicateIds);
    await b.goto(a.url());
    await b.reload({ waitUntil: "commit" });
    await b.locator('#next-frame[data-state="ready"]').waitFor();
    for (const duplicateId of duplicateIds) await b.locator(`[data-more="${duplicateId}"]`).waitFor();
    const beforeDelete = await saved();
    a.once("dialog", dialog => dialog.dismiss());
    await menu("delete");
    expect(await saved()).toEqual(beforeDelete);
    a.once("dialog", dialog => dialog.accept());
    await menu("delete");
    await expect.poll(stashIds).toEqual(duplicateIds.filter(row => row !== id));
    await b.reload({ waitUntil: "commit" });
    await b.locator('#next-frame[data-state="ready"]').waitFor();
    expect(await b.locator(`[data-more="${id}"]`).count()).toBe(0);
    for (const duplicateId of duplicateIds.filter(row => row !== id)) await b.locator(`[data-more="${duplicateId}"]`).waitFor();
    await a.locator("[data-undo]").click();
    await expect.poll(stashIds).toEqual(duplicateIds);
    await a.reload();
    await a.locator('#next-frame[data-state="ready"]').waitFor();
    await a.locator(`[data-more="${id}"]`).waitFor();
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one peer", "gamma three"]);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "viewer");
    await b.goto(a.url());
    await b.locator('#next-frame[data-state="ready"]').waitFor();
    expect(await b.locator("[data-z68-menu], [data-xrestore]").count()).toBe(0);
    expect(await stashIds()).toEqual(duplicateIds);
  });
}, 90_000);

it("#2229 elsewhere placement can be held, cancelled, discarded or accepted without premature writes", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&panel=stash&stash-view=script"), open("editor")]);
    const id = rows[1]!;
    await stashRow(a, id);
    await shows(b, ["alpha one", "gamma three"]);
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    // A live repaint can precede the durable checkpoint. Establish the
    // actual saved Stash receipt before asserting that Sorting writes nothing.
    await expect.poll(async () => {
      const { document } = await saved();
      return { active: document.activeDraft.blocks.map(row => row.id),
        stash: document.stash?.flatMap(bundle => bundle.rows.map(row => row.id)) ?? [] };
    }, { timeout: 10_000 }).toEqual({ active: [rows[0], rows[2]], stash: [id] });
    const more = a.locator(`[data-more="${id}"]`);
    await more.click();
    await a.locator('[data-sact="restore-extra"]').click();
    await shows(b, ["alpha one", "beta two", "gamma three"]);
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one", "beta two", "gamma three"]);
    await a.locator("[data-undo]").click();
    await shows(b, ["alpha one", "gamma three"]);
    await expect.poll(async () => (await saved()).document.stash?.flatMap(bundle => bundle.rows.map(row => row.id))).toEqual([id]);
    const parked = await saved();
    const elsewhere = async () => {
      await more.click();
      await a.locator('[data-sact="elsewhere"]').click();
      await a.locator("[data-z56-dialog][open]").waitFor();
    };
    await elsewhere();
    await a.keyboard.press("Escape");
    await a.locator("[data-z56-dialog][open]").waitFor({ state: "detached" });
    expect(await saved()).toEqual(parked);
    await more.click();
    await a.locator('[data-sact="choose"]').click();
    await a.locator("[data-extra-gap]").filter({ hasText: /gamma three/u }).last().click();
    await expect.poll(() => sortOrder(a)).toEqual([rows[0], rows[2], id]);
    expect(await saved()).toEqual(parked);
    await more.click();
    await a.locator('[data-sact="cancel-extra"]').click();
    await expect.poll(() => sortOrder(a)).toEqual([rows[0], rows[2]]);
    expect(await saved()).toEqual(parked);
    await more.click();
    await a.locator('[data-sact="add-extra"]').click();
    await a.locator("[data-extra-gap]").filter({ hasText: /gamma three/u }).last().click();
    await expect.poll(() => sortOrder(a)).toEqual([rows[0], rows[2], id]);
    await a.locator("[data-oback]").click();
    a.once("dialog", dialog => dialog.accept());
    await a.locator("[data-odiscardall]").click();
    await shows(a, ["alpha one", "gamma three"]);
    expect(await saved()).toEqual(parked);
    await elsewhere();
    await a.locator("[data-extra-gap]").filter({ hasText: /gamma three/u }).last().click();
    await expect.poll(() => sortOrder(a)).toEqual([rows[0], rows[2], id]);
    await caret(b, rows[0]!, 9);
    await b.keyboard.type(" peer");
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one peer", "gamma three"]);
    await acceptSorting(a);
    await shows(b, ["alpha one peer", "gamma three", "beta two"]);
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one peer", "gamma three", "beta two"]);
    await b.reload({ waitUntil: "commit" });
    await b.locator('#next-frame[data-state="ready"]').waitFor();
    await shows(b, ["alpha one peer", "gamma three", "beta two"]);
    expect(await b.locator("#z20-script [data-prose]").evaluateAll(nodes =>
      nodes.map(node => node.getAttribute("data-prose")))).toEqual([rows[0], rows[2], id]);
    await a.locator("[data-undo]").click();
    await shows(b, ["alpha one peer", "gamma three"]);
    await expect.poll(async () => (await saved()).document.stash?.flatMap(bundle => bundle.rows.map(row => row.id))).toEqual([id]);
  });
}, 90_000);

it("#2229 undoes Restore with Use current around the other person's edit, and refuses once they change that row", async () => {
  const f = await researchRangeFixture({ signedIn: true });
  await opened(f.host, async ({ open }) => {
    const [a, b] = await Promise.all([open("owner", "&panel=stash&stash-view=script"), open("editor")]);
    const id = f.rowId, first = (await f.head()).document.activeDraft.blocks[0]!.id;
    const restore = a.locator(`[data-xrestore="${id}"]`);
    /** Whether the row is in Stash, its saved clip version, and the words of the first row and of this one. */
    const saved = async () => {
      const { document } = await f.head();
      const stashed = (document.stash ?? []).flatMap(bundle => bundle.rows).find(row => row.id === id);
      const row = stashed ?? document.activeDraft.blocks.find(block => block.id === id);
      const slot = row?.type === "narration" ? row.primaryVisualSequence?.slots[0] : undefined;
      const pin = slot?.kind === "content" && slot.payload.kind === "visual" ? slot.payload.researchClip : undefined;
      const words = [document.activeDraft.blocks[0], row].map(block => block?.type === "narration" ? block.text : null);
      return [Boolean(stashed), pin?.clipVersion, ...words];
    };
    const [, , firstWords, words] = await saved() as [boolean, number, string, string];
    await stashRow(a, id);
    await restore.waitFor();
    f.change();
    await restore.click();
    await a.locator('[data-z68-research-choice="update"]').click();
    await expect.poll(saved).toEqual([false, 4, firstWords, words]);

    // B's edit to another row is saved after the Restore. Undo reverses only the Restore, range included.
    await prose(b, id).waitFor();
    await caret(b, first, firstWords.length);
    await b.keyboard.type(" B adds this.");
    const theirs = firstWords + " B adds this.";
    await expect.poll(saved).toEqual([false, 4, theirs, words]);
    await expect.poll(() => prose(a, first).textContent()).toBe(theirs);
    await a.locator("[data-undo]").click();
    await expect.poll(saved).toEqual([true, 3, theirs, words]);
    await restore.waitFor();
    await prose(b, id).waitFor({ state: "detached" });
    expect(await status(a)).toBe("");
    expect(await prose(b, first).textContent()).toBe(theirs);

    // Redo brings both back; once B has written in that row, Undo is refused and B's words stay.
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(saved).toEqual([false, 4, theirs, words]);
    await prose(b, id).waitFor();
    await caret(b, id, words.length);
    await b.keyboard.type(" B kept.");
    const kept = [false, 4, theirs, words + " B kept."];
    await expect.poll(saved).toEqual(kept);
    await expect.poll(() => prose(a, id).textContent()).toBe(words + " B kept.");
    const head = await f.head();
    await a.locator("[data-undo]").click();
    await expect.poll(() => status(a)).toContain("could not be applied because the affected edit changed.");
    expect(await saved()).toEqual(kept);
    expect(await f.head()).toEqual(head);
  });
}, 120_000);

it("#2229 changed Research in Stash offers Use, Keep and Cancel before Restore, with durable Undo and reload", async () => {
  const f = await researchRangeFixture({ signedIn: true });
  await opened(f.host, async ({ open }) => {
    const a = await open("owner", "&panel=stash&stash-view=script");
    const id = f.rowId;
    const restore = a.locator(`[data-xrestore="${id}"]`);
    const notice = a.locator("[data-z68-research-notice]");
    const choice = (key: string) => notice.locator(`[data-z68-research-choice="${key}"]`);
    const savedPin = async () => {
      const { document } = await f.head();
      const stashed = (document.stash ?? []).flatMap(bundle => bundle.rows).find(row => row.id === id);
      const row = stashed ?? document.activeDraft.blocks.find(block => block.id === id);
      const slot = row?.type === "narration" ? row.primaryVisualSequence?.slots[0] : undefined;
      const pin = slot?.kind === "content" && slot.payload.kind === "visual" ? slot.payload.researchClip : undefined;
      return [Boolean(stashed), pin?.clipVersion];
    };
    await stashRow(a, id);
    await restore.waitFor();
    expect(await restore.innerText()).toBe("Restore");
    expect(await savedPin()).toEqual([true, 3]);
    const parked = await f.head();
    f.change();

    await restore.click();
    await notice.waitFor();
    expect(await notice.innerText()).toMatch(/Research now logs 02:14–02:22. Stash keeps 00:24–00:32/u);
    await choice("cancel").click();
    expect(await f.head()).toEqual(parked);

    // Loss of Research access never offers an update, even with the old pin.
    f.allow(false);
    await restore.click();
    await notice.waitFor();
    expect(await choice("update").count()).toBe(0);
    await choice("cancel").click();
    expect(await f.head()).toEqual(parked);
    f.allow(true);

    await restore.click();
    await choice("keep").click();
    await expect.poll(savedPin).toEqual([false, 3]);
    expect((await f.head()).revision).toBe(parked.revision + 1);
    await a.locator("[data-undo]").click();
    await restore.waitFor();
    await expect.poll(savedPin).toEqual([true, 3]);

    const parkedAgain = await f.head();

    // Place elsewhere in Sorting: Use is remembered with the item, and nothing is saved until Accept.
    await a.locator(`[data-more="${id}"]`).click();
    await a.locator('[data-sact="elsewhere"]').click();
    await choice("update").click();
    await a.locator("[data-z56-dialog][open]").waitFor();
    expect(await f.head()).toEqual(parkedAgain);
    await a.keyboard.press("Escape");
    await a.locator("[data-z56-dialog][open]").waitFor({ state: "detached" });
    await a.locator("[data-oback]").click();
    a.once("dialog", dialog => dialog.accept());
    await a.locator("[data-odiscardall]").click();
    await restore.waitFor();
    expect(await f.head()).toEqual(parkedAgain);

    // Direct Restore with Use: the range and the placement are one saved revision and one Undo.
    await restore.click();
    await choice("update").click();
    await expect.poll(savedPin).toEqual([false, 4]);
    const restored = await f.head();
    expect(restored.revision).toBe(parkedAgain.revision + 1);
    // It does not replace the separate active use of the same Research clip.
    expect(restored.document.activeDraft.blocks.find(block => block.id === f.otherId))
      .toEqual(parked.document.activeDraft.blocks.find(block => block.id === f.otherId));
    await a.locator("[data-undo]").click();
    await expect.poll(savedPin).toEqual([true, 3]);
    expect((await f.head()).document).toEqual(parkedAgain.document);
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(savedPin).toEqual([false, 4]);
    expect((await f.head()).document).toEqual(restored.document);
    await a.locator("[data-undo]").click();
    await expect.poll(savedPin).toEqual([true, 3]);

    // Add to Sorting from inside Sorting: the same choice, asked once, saved with Accept as one Undo.
    const beforeSorting = await f.head();
    await a.locator("[data-otosort]").click();
    await restore.filter({ hasText: "Add to Sorting" }).click();
    await choice("update").click();
    await a.locator("[data-z56-dialog] [data-extra-gap]").first().click();
    await a.locator("[data-z56-dialog][open]").waitFor({ state: "detached" });
    expect(await f.head()).toEqual(beforeSorting);
    await a.locator("[data-oback]").click();
    await a.locator("[data-oaccept]").click();
    await a.locator("[data-z56-dialog][open]").waitFor({ state: "detached" });
    await expect.poll(savedPin).toEqual([false, 4]);
    const sorted = await f.head();
    expect(sorted.revision).toBe(beforeSorting.revision + 1);
    expect(sorted.document.activeDraft.blocks[0]!.id).toBe(id);
    await a.locator("[data-undo]").click();
    await expect.poll(savedPin).toEqual([true, 3]);
    expect((await f.head()).document).toEqual(beforeSorting.document);
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(savedPin).toEqual([false, 4]);
    const after = await f.head();
    // The app's ready marker, not unrelated assets' load event, proves that
    // the restored document was read and rendered from the saved head.
    await a.reload({ waitUntil: "commit", timeout: 30_000 });
    await a.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
    await prose(a, id).waitFor();
    expect(await savedPin()).toEqual([false, 4]);
    expect(await f.head()).toEqual(after);
  });
}, 120_000);
