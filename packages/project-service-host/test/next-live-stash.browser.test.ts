import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";
import { decodeMessage } from "@vera/project-collaboration";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { applyVisualSequenceEditV2, projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { originalVisualCueV2 } from "../../contracts/src/authoring-v2-coverage.js";
import { creditStill } from "./research-still-credit-fixture.js";
import { researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import { loggedRange, researchRangeFixture } from "./research-range-fixture.js";
import { actAndHold, caret, interceptable, narration, place, prose, savedTexts, shows, studio, undoFocused, type Fixture, type Studio } from "./next-live-studio.js";
import { shareChromium } from "./shared-chromium.js";

const launchShared = shareChromium();
const sharedStudio = (texts: string[], work: (s: Studio) => Promise<void>) =>
  studio(texts, work, undefined, launchShared);

// #2229: a Stash item's own actions in a signed-in session, with someone else writing.
async function stashRow(page: Page, rowId: string) {
  await prose(page, rowId).hover();
  await page.locator(`[data-rowmenu="${rowId}"]`).click();
  await page.locator('[data-cmt-rm-item="stash"]').click();
  await undoFocused(page);
}

it("#2519 Stash credit stages privately, Cancel discards, Save persists and one Undo restores", async () => {
  await studio(["first words", "saved still words"], async ({ h, rows, open }) => {
    const id = rows[1]!, saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const initial = await saved(), document = structuredClone(initial.document);
    const row = document.activeDraft.blocks[1];
    if (row?.type !== "narration") throw new Error("Missing narration");
    const slot = row.primaryVisualSequence!.slots[0];
    if (slot?.kind !== "content") throw new Error("Missing content slot");
    const payload = slot.payload = creditStill();
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: initial.revision, clientMutationId: randomUUID(), document });
    const page = await open("editor", "&panel=stash");
    await stashRow(page, id);
    const stashed = async () => (await saved()).document.stash?.flatMap(bundle => bundle.rows).find(row => row.id === id);
    const current = async () => {
      const row = await stashed();
      const slot = row?.type === "narration" ? row.primaryVisualSequence?.slots[0] : undefined;
      return slot?.kind === "content" ? slot.payload : undefined;
    };
    const poll = { timeout: 20_000 };
    await expect.poll(current, poll).toEqual(payload);
    const before = await saved();
    const dialog = page.locator("dialog.stash-row-editor");
    const checkbox = dialog.getByRole("checkbox", { name: "Show credit on screen", exact: true });
    const edit = async () => {
      await page.locator(`[data-cmt-stash] [data-more="${id}"]`).click();
      await page.locator('[data-smenu] [data-sact="edit"]').click();
      await checkbox.waitFor();
    };
    const stage = async () => {
      expect(await checkbox.isChecked()).toBe(false);
      await checkbox.check();
      await expect.poll(() => dialog.locator(".stash-row-editor__status").innerText(), poll)
        .toContain("Show still credit staged");
      expect(await checkbox.isChecked()).toBe(true);
      expect(await saved()).toEqual(before);
    };
    await edit();
    await stage();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    expect(await saved()).toEqual(before);
    await edit();
    await stage();
    await dialog.locator(".stash-row-editor__save").click();
    await dialog.waitFor({ state: "detached" });
    await expect.poll(current, poll).toEqual({ ...payload, showResearchStillCredit: true });
    expect((await saved()).revision).toBe(before.revision + 1);
    await edit();
    expect(await checkbox.isChecked()).toBe(true);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.locator("[data-undo]").click();
    await expect.poll(current, poll).toEqual(payload);
    const after = await saved();
    expect(after.revision).toBe(before.revision + 2);
    expect(after.document.activeDraft.blocks).toEqual(before.document.activeDraft.blocks);
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await edit();
    expect(await checkbox.isChecked()).toBe(false);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  });
}, 120_000);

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

it.each(["signed in", "local"] as const)("#2239 restores the same spoken cue and Research trim, or asks for new words without saving, %s", async mode => {
  const f = await researchRangeFixture({ signedIn: mode === "signed in", singleUse: true });
  const browser = await launchShared().catch(async error => { await f.stop(); throw error; });
  try {
    const viewport = process.env.VERA_2239_CAPTURE_VIEWPORT === "1024x768" ? { width: 1024, height: 768 } : { width: 1280, height: 800 };
    const context = await browser.newContext({ viewport });
    const page = await context.newPage(), errors: string[] = [];
    page.setDefaultTimeout(15_000);
    page.on("pageerror", error => errors.push(error.message));
    const capture = async (name: string) => {
      if (!process.env.VERA_2239_CAPTURE_DIR) return;
      const folder = join(process.env.VERA_2239_CAPTURE_DIR, mode, `${viewport.width}x${viewport.height}`);
      await mkdir(folder, { recursive: true });
      await page.screenshot({ path: join(folder, name + ".png"), animations: "disabled" });
    };
    if (mode === "signed in") await context.addCookies([{ name: "qa_account", value: f.host.cookies.owner!.slice(11),
      url: f.host.origin, httpOnly: true, sameSite: "Strict" }]);
    else await f.open(page);
    const address = `${f.host.origin}/next/?project=${f.host.projectId}&panel=stash&stash-view=script`;
    const ready = async () => { await page.goto(address); await page.locator('#next-frame[data-state="ready"]').waitFor(); };
    const initial = await f.head();
    const original = initial.document.activeDraft.blocks.find(row => row.id === f.rowId);
    if (original?.type !== "narration") throw new Error("Missing original narration");
    const slot = original.primaryVisualSequence?.slots.find(slot => slot.kind === "content" && slot.payload.kind === "visual");
    if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing original clip");
    const payload = slot.payload;
    // This fixture's base clip covers the entire row. Derive the expected
    // identity from its known spoken words, not from the cue capture helper.
    const tokenIds = original.tokens.filter(token => token.spoken !== false).map(token => token.id);
    const cue = { rowId: original.id, sectionId: null, startTokenId: tokenIds[0]!,
      endTokenId: tokenIds.at(-1)!, tokenIds };
    expect(originalVisualCueV2(original, slot.id, null)).toEqual(cue);
    const parked = async () => (await f.head()).document.stash?.find(bundle => bundle.rows.some(row =>
      row.type === "visual_only" && row.payload.payloadId === payload.payloadId));
    const placement = async (rowId = f.rowId) => {
      const row = (await f.head()).document.activeDraft.blocks.find(row => row.id === rowId);
      if (row?.type !== "narration") return null;
      const slot = row.primaryVisualSequence?.slots.find(slot => slot.kind === "content" && slot.payload.kind === "visual" &&
        slot.payload.payloadId === payload.payloadId);
      return slot?.kind === "content" && slot.payload.kind === "visual"
        ? { cue: originalVisualCueV2(row, slot.id, null), payload: slot.payload } : null;
    };
    const poll = { timeout: 20_000 };
    await ready();
    const card = page.locator(`[data-z31-footage][data-z31-row="${f.rowId}"]`);
    await card.hover();
    await card.locator("[data-vmore]").click();
    await page.locator('[data-menu-pop] [data-z51-action="stash"]').click();
    await expect.poll(parked, poll).toMatchObject({ originalVisualCue: cue });
    const savedRow = (await parked())?.rows[0];
    if (!savedRow) throw new Error("Missing stashed visual after save");
    const id = savedRow.id;
    await expect.poll(() => placement(), poll).toBeNull();
    await ready();
    const restore = page.locator(`[data-xrestore="${id}"]`);
    await restore.waitFor();
    expect(await restore.innerText()).toBe("Restore");
    await capture("01-exact-cue");
    const stashed = await f.head();
    await restore.press("Enter");
    await expect.poll(() => placement(), poll).toEqual({ cue, payload });
    await expect.poll(parked, poll).toBeUndefined();
    expect((await f.head()).revision).toBe(stashed.revision + 1);
    await capture("02-restored");
    const reader = await context.newPage();
    try {
      await reader.goto(address);
      await reader.locator('#next-frame[data-state="ready"]').waitFor();
      await reader.locator(`[data-z31-footage][data-z31-row="${f.rowId}"]`).waitFor();
      expect(await reader.locator(`[data-xrestore="${id}"]`).count()).toBe(0);
      expect(await placement()).toEqual({ cue, payload });
    } finally { await reader.close(); }
    await page.locator("[data-undo]").click();
    await expect.poll(parked, poll).toMatchObject({ originalVisualCue: cue });
    await expect.poll(() => placement(), poll).toBeNull();
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => placement(), poll).toEqual({ cue, payload });
    await page.locator("[data-undo]").click();
    await expect.poll(parked, poll).toMatchObject({ originalVisualCue: cue });
    await ready();

    // Changed Research is an explicit choice before this exact visual is restored.
    f.change();
    const beforeChoice = await f.head();
    await restore.click();
    await page.locator("[data-z68-research-notice]").waitFor();
    await capture("03-changed-research");
    await page.locator('[data-z68-research-choice="cancel"]').click();
    expect(await f.head()).toEqual(beforeChoice);
    await restore.click();
    await page.locator('[data-z68-research-choice="keep"]').click();
    await expect.poll(() => placement(), poll).toEqual({ cue, payload });
    await page.locator("[data-undo]").click();
    await expect.poll(parked, poll).toMatchObject({ originalVisualCue: cue });
    await restore.click();
    await page.locator('[data-z68-research-choice="update"]').click();
    await expect.poll(() => placement(), poll).toMatchObject({ cue, payload: { researchClip: { clipVersion: 4 } } });
    await page.locator("[data-undo]").click();
    await expect.poll(parked, poll).toMatchObject({ originalVisualCue: cue });
    await ready();

    // Remove the exact original row using the fixture's authorized document
    // store. The historic cue is retained, and the next mount must not guess.
    const beforeLoss = await f.head(), lost = structuredClone(beforeLoss.document);
    lost.activeDraft.blocks = lost.activeDraft.blocks.filter(row => row.id !== f.rowId);
    await f.host.documents.putDocument(f.host.projectId, f.host.actors.owner!, {
      expectedRevision: beforeLoss.revision, clientMutationId: randomUUID(), document: lost,
    });
    await ready();
    expect(await restore.innerText()).toBe("Restore in Sorting…");
    await capture("04-missing-cue");
    const afterLoss = await f.head();
    const destination = lost.activeDraft.blocks.find(row => row.type === "narration");
    if (destination?.type !== "narration") throw new Error("Missing alternative row");
    const dialog = page.locator("[data-z56-dialog][open]");
    const stage = async () => {
      await restore.click();
      await page.locator('[data-z68-research-choice="keep"]').click();
      await dialog.locator("[data-extra-attach-row]").filter({ hasText: destination.text }).click();
      const selects = dialog.locator("[data-extra-word-picker] select");
      await selects.nth(0).selectOption(destination.tokens[0]!.id);
      await selects.nth(1).selectOption(destination.tokens[1]!.id);
      await capture("05-choose-words");
      await dialog.getByRole("button", { name: "Attach to these words" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(await f.head()).toEqual(afterLoss);
      await capture("06-private-preview");
      await page.locator("[data-oback]").click();
    };
    await stage();
    page.once("dialog", prompt => prompt.accept());
    await page.locator("[data-odiscardall]").click();
    await restore.waitFor();
    expect(await f.head()).toEqual(afterLoss);
    await stage();
    await page.locator("[data-oaccept]").click();
    // Keep saved is checked again before the durable Sorting acceptance.
    await page.locator('[data-z68-research-choice="keep"]').click();
    await expect.poll(() => placement(destination.id), poll).toMatchObject({
      cue: { rowId: destination.id, tokenIds: destination.tokens.slice(0, 2).map(token => token.id) },
      payload,
    });
    expect((await f.head()).revision).toBe(afterLoss.revision + 1);
    await capture("07-accepted");
    await page.locator("[data-undo]").click();
    await expect.poll(parked, poll).toMatchObject({ originalVisualCue: cue });
    await ready();
    if (mode === "signed in") {
      const viewerContext = await browser.newContext();
      await viewerContext.addCookies([{ name: "qa_account", value: f.host.cookies.viewer!.slice(11),
        url: f.host.origin, httpOnly: true, sameSite: "Strict" }]);
      const viewer = await viewerContext.newPage();
      await viewer.goto(address);
      await viewer.locator('#next-frame[data-state="ready"]').waitFor();
      expect(await viewer.locator("[data-xrestore], [data-z68-menu]").count()).toBe(0);
      await viewerContext.close();
    }
    expect(errors).toEqual([]);
  } finally { await browser.close(); await f.stop(); }
}, 120_000);

it.each([["another picture", "signed in"], ["On Camera", "local"]] as const)("#2239 restores a visual under its %s cutaway, and asks when the pictures there changed, %s", async (kind, mode) => {
  const f = await researchRangeFixture({ signedIn: mode === "signed in", singleUse: true });
  const browser = await launchShared().catch(async error => { await f.stop(); throw error; });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage(), errors: string[] = [];
    page.setDefaultTimeout(15_000);
    page.on("pageerror", error => errors.push(error.message));
    if (mode === "signed in") await page.context().addCookies([{ name: "qa_account", value: f.host.cookies.owner!.slice(11),
      url: f.host.origin, httpOnly: true, sameSite: "Strict" }]);
    else await f.open(page);
    const poll = { timeout: 20_000 };
    const put = async (change: (document: ScriptDocumentV2) => ScriptDocumentV2) => {
      const head = await f.head();
      await f.host.documents.putDocument(f.host.projectId, f.host.actors.owner!, {
        expectedRevision: head.revision, clientMutationId: randomUUID(), document: change(structuredClone(head.document)) });
    };
    const rowOf = (document: ScriptDocumentV2) => {
      const row = document.activeDraft.blocks.find(row => row.id === f.rowId);
      if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("Missing original narration");
      return { ...row, primaryVisualSequence: row.primaryVisualSequence };
    };
    const cover = (from: number, to: number, visualType: "onscreen_placeholder" | "on_camera") => put(document => {
      const row = rowOf(document), words = row.tokens.filter(token => token.spoken !== false);
      const result = applyVisualSequenceEditV2(document, row.primaryVisualSequence.version, { kind: "add_visual_on_selection",
        blockId: row.id, slotId: randomUUID(), payloadId: randomUUID(), visualType,
        startTokenId: words[from]!.id, endTokenId: words[to]!.id });
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      return result.document;
    });
    // What shows on which words. A restored visual keeps its payload, not its slot.
    const cards = async () => projectPrimarySequenceV2((await f.head()).document).rows.find(row => row.blockId === f.rowId)!.cards
      .map(card => [card.kind, card.payloadId, card.framing, card.startTokenIndex, card.endTokenIndexExclusive]);

    await cover(3, 5, kind === "On Camera" ? "on_camera" : "onscreen_placeholder");
    const before = await cards(), clipId = before[0]![1] as string;
    expect(before.map(card => card.slice(3))).toEqual([[0, 3], [3, 6], [6, expect.any(Number)]]);
    expect(before[2]![1]).toBe(clipId);
    const address = `${f.host.origin}/next/?project=${f.host.projectId}&panel=stash&stash-view=script`;
    const ready = async () => { await page.goto(address); await page.locator('#next-frame[data-state="ready"]').waitFor(); };
    await ready();
    const card = page.locator(`[data-z31-footage][data-z31-row="${f.rowId}"]`).first();
    await card.hover();
    await card.locator("[data-vmore]").click();
    await page.locator('[data-menu-pop] [data-z51-action="stash"]').click();
    const restore = page.locator("[data-xrestore]");
    await expect.poll(async () => (await cards()).some(card => card[1] === clipId), poll).toBe(false);
    await ready();
    const stashed = await f.head();
    expect(await restore.innerText()).toBe("Restore");
    await restore.click();
    await expect.poll(cards, poll).toEqual(before);
    expect(rowOf((await f.head()).document).unattachedVisuals ?? []).toEqual([]);
    expect((await f.head()).revision).toBe(stashed.revision + 1);
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await cards()).some(card => card[1] === clipId), poll).toBe(false);

    // With Use current, the cutaway is kept in the same saved step.
    await ready();
    f.change();
    const changed = await f.head();
    await restore.click();
    await page.locator('[data-z68-research-choice="update"]').click();
    await expect.poll(cards, poll).toEqual(before);
    expect((await f.head()).revision).toBe(changed.revision + 1);
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await cards()).some(card => card[1] === clipId), poll).toBe(false);

    // A picture has since taken the first words: Restore asks in Sorting and saves nothing.
    await cover(0, 1, "onscreen_placeholder");
    const taken = await f.head(), dialog = page.locator("[data-z56-dialog][open]");
    for (const choice of ["keep", "update"]) {
      await ready();
      await restore.click();
      await page.locator(`[data-z68-research-choice="${choice}"]`).click();
      await dialog.locator("[data-extra-attach-row]").first().waitFor();
      expect(await f.head()).toEqual(taken);
    }
    expect(errors).toEqual([]);
  } finally { await browser.close(); await f.stop(); }
}, 120_000);

it("#2239 restores either of two cutaways that sit side by side in one clip", async () => {
  const f = await researchRangeFixture({ signedIn: true, singleUse: true });
  const browser = await launchShared().catch(async error => { await f.stop(); throw error; });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage(), errors: string[] = [];
    page.setDefaultTimeout(15_000);
    page.on("pageerror", error => errors.push(error.message));
    await page.context().addCookies([{ name: "qa_account", value: f.host.cookies.owner!.slice(11),
      url: f.host.origin, httpOnly: true, sameSite: "Strict" }]);
    const ids = [randomUUID(), randomUUID()];
    for (const [at, payloadId] of ids.entries()) {
      const head = await f.head();
      const row = head.document.activeDraft.blocks.find(row => row.id === f.rowId);
      if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("Missing original narration");
      const words = row.tokens.filter(token => token.spoken !== false);
      const result = applyVisualSequenceEditV2(head.document, row.primaryVisualSequence.version, { kind: "add_visual_on_selection",
        blockId: row.id, slotId: randomUUID(), payloadId, visualType: "onscreen_placeholder",
        startTokenId: words[at + 2]!.id, endTokenId: words[at + 2]!.id });
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      await f.host.documents.putDocument(f.host.projectId, f.host.actors.owner!, {
        expectedRevision: head.revision, clientMutationId: randomUUID(), document: result.document });
    }
    const cards = async () => projectPrimarySequenceV2((await f.head()).document).rows.find(row => row.blockId === f.rowId)!.cards
      .map(card => [card.kind, card.payloadId, card.startTokenIndex, card.endTokenIndexExclusive]);
    const before = await cards(), clipId = before[0]![1];
    expect(before.map(card => card.slice(1))).toEqual([[clipId, 0, 2], [ids[0], 2, 3], [ids[1], 3, 4],
      [clipId, 4, expect.any(Number)]]);
    const poll = { timeout: 20_000 };
    for (const [at, payloadId] of ids.entries()) {
      await page.goto(`${f.host.origin}/next/?project=${f.host.projectId}&panel=stash&stash-view=script`);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      const card = page.locator(`[data-z32-row="${f.rowId}"][data-z32-kind="placeholder"]`).nth(at);
      await card.hover();
      await card.locator("[data-vmore]").click();
      await page.locator('[data-menu-pop] [data-z51-action="stash"]').click();
      await expect.poll(async () => (await cards()).some(card => card[1] === payloadId), poll).toBe(false);
      const stashed = await f.head();
      const restore = page.locator("[data-xrestore]");
      expect(await restore.innerText()).toBe("Restore");
      await restore.click();
      await expect.poll(cards, poll).toEqual(before);
      expect((await f.head()).revision).toBe(stashed.revision + 1);
    }
    expect(errors).toEqual([]);
  } finally { await browser.close(); await f.stop(); }
}, 90_000);

it.each(["signed in", "local"] as const)("#2229 plays a Stash clip's own trim, and creates its visual-only row in one Undo step, %s", async mode => {
  const f = await researchRangeFixture({ signedIn: mode === "signed in" });
  const browser = await launchShared().catch(async error => { await f.stop(); throw error; });
  try {
    // The trimmed clip left the script as its own row and is a clip in Stash.
    const owner = f.host.actors.owner!, id = f.otherId, start = await f.head();
    const document = structuredClone(start.document), blocks = document.activeDraft.blocks;
    const clip = blocks.pop()!;
    if (clip.type !== "visual_only") throw new Error("Missing the trimmed clip");
    document.stash = [{ id: randomUUID(), rows: [clip], supportingItems: [],
      originalGap: { sectionId: null, afterRowId: blocks.at(-1)!.id, beforeRowId: null } }];
    document.stashOutline = [{ rowId: id, kind: "clip", parentRowId: null, sectionId: null }];
    await f.host.documents.putDocument(f.host.projectId, owner, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    // The player only takes a well-formed video ID, which the synthetic clip lacks.
    await page.addInitScript(() => {
      const read = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const reply = await read(input, init);
        if (!reply.ok || !/\/authoring\/research\/.+\/clips\/[0-9a-f-]{36}$/u.test(new URL(reply.url).pathname)) return reply;
        const body = await reply.json() as { clip: { video: { youtubeVideoId: string } } };
        body.clip.video.youtubeVideoId = "synthetic01";
        return Response.json(body);
      };
    });
    page.on("pageerror", error => errors.push(error.message));
    const ready = () => page.locator('#next-frame[data-state="ready"]').waitFor();
    if (mode === "signed in") await context.addCookies([{ name: "qa_account", value: f.host.cookies.owner!.slice(11), url: f.host.origin, httpOnly: true, sameSite: "Strict" }]);
    else await f.open(page);
    const address = `${f.host.origin}/next/?project=${f.host.projectId}&panel=stash`;
    await page.goto(address);
    await ready();

    // Research logs 24–32 s. This saved use plays 26–30 s of it.
    const more = page.locator(`[data-more="${id}"]`);
    await more.click();
    await page.locator('[data-sact="open"]').click();
    await expect.poll(() => page.locator("[data-z55-stash-player] [data-footage-preview-range]").innerText())
      .toBe("Saved range: 26.000–30.000 s");
    await page.keyboard.press("Escape");

    await page.goto(address + "&stash-view=script");
    await ready();
    const restore = page.locator(`[data-xrestore="${id}"]`), dialog = page.locator("[data-z56-dialog][open]");
    const createRow = async () => {
      await dialog.getByRole("button", { name: /^Create visual-only row · / }).last().click();
      await dialog.waitFor({ state: "detached" });
      await page.locator("[data-oback]").click();
      await page.locator("[data-oaccept]").click();
      await dialog.waitFor({ state: "detached" });
    };
    const placed = async () => {
      const { document: now } = await f.head();
      return [now.activeDraft.blocks.map(row => row.id), now.stash?.length ?? 0];
    };
    const rows = blocks.map(row => row.id), parked = await f.head();
    expect(await restore.innerText()).toBe("Restore in Sorting…");
    await restore.click();
    await createRow();
    await expect.poll(placed).toEqual([[...rows, id], 0]);
    const created = await f.head();
    expect(created.revision).toBe(parked.revision + 1);
    // The same clip with its trim, not a copy or the whole logged range.
    expect(created.document.activeDraft.blocks.at(-1)).toMatchObject({ id, type: "visual_only", researchClip: clip.researchClip,
      visualOnlyTiming: { selectedSourceRange: { startFrame: 48, durationFrames: 96 } } });
    const reader = await context.newPage();
    await reader.goto(address);
    await reader.locator('#next-frame[data-state="ready"]').waitFor();
    await reader.locator(`[data-rowid="${id}"]`).first().waitFor();
    expect(await reader.locator(`[data-more="${id}"]`).count()).toBe(0);
    await reader.close();
    await page.locator("[data-undo]").click();
    await expect.poll(placed).toEqual([rows, 1]);

    // Research re-logs it: Use current goes with the same Accept, as one revision and one Undo.
    f.change();
    const before = await f.head();
    await restore.click();
    await page.locator('[data-z68-research-choice="update"]').click();
    await dialog.waitFor();
    expect(await f.head()).toEqual(before);
    await createRow();
    await expect.poll(placed).toEqual([[...rows, id], 0]);
    const used = await f.head();
    expect(used.revision).toBe(before.revision + 1);
    expect(used.document.activeDraft.blocks.at(-1)).toMatchObject({ id, researchClip: { clipVersion: 4 } });
    await page.locator("[data-undo]").click();
    await expect.poll(placed).toEqual([rows, 1]);
    expect((await f.head()).document).toEqual(before.document);
    expect(errors).toEqual([]);
  } finally { await browser.close(); await f.stop(); }
}, 90_000);

// #2241: exercise the two private Stash surfaces and the real signed-in save boundary.
it("#2241 stashes Sorting rows by drag and keyboard, puts one back, discards, then accepts in one Undo with peer text", async () => {
  await studio(["alpha one", "beta two", "gamma three", "delta four"], async ({ h, rows, open }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const parked = async () => (await saved()).document.stash?.flatMap(bundle => bundle.rows).map(row => row.id) ?? [];
    const initial = await saved();
    const a = await open("owner", "&panel=stash&z56-state=sorting");
    const b = await open("editor");
    const row = (id: string) => a.locator(`[data-orow="${id}"]`);
    const pending = (id: string) => a.locator(`[data-z56-pending-out="${id}"]`);
    const order = () => a.locator("[data-orow]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-orow")));
    const selectFirstTwo = async () => {
      await row(rows[0]!).focus();
      await a.keyboard.press("Space");
      await a.keyboard.press("Shift+ArrowDown");
      await expect.poll(() => a.locator("[data-ostashsel]").getAttribute("aria-disabled")).toBe("false");
    };
    const back = async (action: "data-oaccept" | "data-odiscardall") => {
      await a.locator("[data-oback]").click();
      // Discard asks once more; Playwright answers No unless told otherwise.
      if (action === "data-odiscardall") a.once("dialog", dialog => {
        expect(dialog.message()).toBe("Discard all Sorting changes?");
        void dialog.accept();
      });
      await a.locator(`[${action}]`).click();
      await a.locator("[data-oback]").waitFor({ state: "detached" });
    };
    await selectFirstTwo();
    await row(rows[0]!).locator("[data-ohandle]").dragTo(a.locator("[data-ostashdrop]"));
    await expect.poll(order).toEqual(rows.slice(2));
    await pending(rows[0]!).waitFor();
    await pending(rows[1]!).waitFor();
    expect(await saved()).toEqual(initial);
    await shows(b, ["alpha one", "beta two", "gamma three", "delta four"]);

    // The words say which row to put back, so they must be readable on the light Stash.
    const contrast = () => pending(rows[0]!).locator("[data-z56-pending-text]").evaluate(node => {
      const parts = (color: string) => color.match(/[\d.]+/gu)!.map(Number);
      const light = (color: string) => {
        const [r, g, b] = parts(color).slice(0, 3).map(value => value / 255)
          .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) as [number, number, number];
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      let behind: Element | null = node;
      while (behind && parts(getComputedStyle(behind).backgroundColor)[3] === 0) behind = behind.parentElement;
      const [low, high] = [getComputedStyle(node).color, getComputedStyle(behind!).backgroundColor].map(light)
        .sort((x, y) => x - y) as [number, number];
      return (high + 0.05) / (low + 0.05);
    });
    expect(await contrast()).toBeGreaterThan(4.5);

    // Changing the Stash view does not accept or discard the trial.
    await a.getByRole("button", { name: "From the script", exact: true }).click();
    await a.waitForURL(/stash-view=script/u);
    await expect.poll(contrast).toBeGreaterThan(4.5);
    await pending(rows[0]!).locator("[data-more]").click();
    const menu = a.locator("[data-z56-pending-menu]");
    expect(await menu.getByRole("menuitem").allTextContents()).toEqual(["Put back in the list"]);
    await menu.getByRole("menuitem", { name: "Put back in the list" }).press("Enter");
    await expect.poll(order).toEqual([rows[0], ...rows.slice(2)]);
    await expect.poll(() => a.evaluate(() => document.activeElement?.getAttribute("data-orow"))).toBe(rows[0]);
    await pending(rows[1]!).waitFor();
    expect(await saved()).toEqual(initial);
    await back("data-odiscardall");
    expect(await saved()).toEqual(initial);
    await shows(a, ["alpha one", "beta two", "gamma three", "delta four"]);

    await a.locator("[data-otosort]").click();
    await selectFirstTwo();
    await a.keyboard.press("s");
    await expect.poll(order).toEqual(rows.slice(2));
    await pending(rows[0]!).waitFor();
    await pending(rows[1]!).waitFor();
    expect(await saved()).toEqual(initial);
    // Another collaborator edits a row outside the selected run.
    await caret(b, rows[3]!, "delta four".length);
    await b.keyboard.type(" peer");
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one", "beta two", "gamma three", "delta four peer"]);
    expect(await parked()).toEqual([]);
    await back("data-oaccept");
    await expect.poll(() => savedTexts(h)).toEqual(["gamma three", "delta four peer"]);
    await expect.poll(parked).toEqual(rows.slice(0, 2));
    await a.locator("[data-undo]").click();
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one", "beta two", "gamma three", "delta four peer"]);
    await expect.poll(parked).toEqual([]);
    await shows(b, ["alpha one", "beta two", "gamma three", "delta four peer"]);

    const viewer = await open("viewer", "&panel=stash&stash-view=script&z56-state=sorting");
    expect(await viewer.locator("[data-oback], [data-ostashdrop], [data-z56-pending-out], [data-ostashsel]").count()).toBe(0);
  });
}, 90_000);

// #2241 with #2266: an opened row still goes to Stash, and Escape closes only the opened row.
it("#2241 stashes a row opened from its summary, and Escape keeps the pending Sorting changes", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const initial = await saved();
    const a = await open("owner", "&panel=stash&z56-state=sorting");
    const row = (id: string) => a.locator(`[data-orow="${id}"]`);
    const detail = (id: string) => a.locator(`[data-z56-detail="${id}"]`);
    const pending = a.locator("[data-z56-pending-out]");
    const order = () => a.locator("[data-orow]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-orow")));
    const [first, second, third] = rows as [string, string, string];

    await row(second).locator("[data-obody]").click();
    await detail(second).waitFor();
    await row(second).locator("[data-ohandle]").dragTo(a.locator("[data-ostashdrop]"));
    await expect.poll(order).toEqual([first, third]);
    expect(await pending.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-z56-pending-out")))).toEqual([second]);
    expect(await a.locator("[data-z56-detail]").count()).toBe(0);

    // Escape closes the opened row, and leaves the pending row and Undo alone.
    await row(third).focus();
    await a.keyboard.press("Enter");
    await detail(third).waitFor();
    await a.keyboard.press("Escape");
    await expect.poll(() => detail(third).count()).toBe(0);
    expect(await a.evaluate(() => document.activeElement?.getAttribute("data-orow"))).toBe(third);
    await a.keyboard.press("Escape");
    expect(await order()).toEqual([first, third]);
    expect(await pending.count()).toBe(1);
    expect(await a.locator("[data-oundo]").getAttribute("aria-disabled")).toBe("false");

    // The keyboard path stashes an opened row too, and one Undo returns it.
    await a.keyboard.press("Enter");
    await detail(third).waitFor();
    await a.keyboard.press("s");
    await expect.poll(order).toEqual([first]);
    await expect.poll(() => pending.count()).toBe(2);
    await a.locator("[data-oundo]").click();
    await expect.poll(order).toEqual([first, third]);
    expect(await pending.count()).toBe(1);
    expect(await saved()).toEqual(initial);
  });
}, 90_000);

// #2241: two people. What the other person does to Stash or to section breaks must not end this person's Sorting.
const sortingPage = (page: Page) => {
  const row = (id: string) => page.locator(`[data-orow="${id}"]`);
  return {
    row,
    order: () => page.locator("[data-orow]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-orow"))),
    pending: () => page.locator("[data-z56-pending-out]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-z56-pending-out"))),
    async stash(id: string) {
      await row(id).focus();
      await page.keyboard.press("s");
      await page.locator(`[data-z56-pending-out="${id}"]`).waitFor();
    },
    async moveToTop(id: string) {
      const first = (await page.locator("[data-orow]").first().getAttribute("data-orow"))!;
      await row(id).focus();
      await page.keyboard.press("m");
      await page.locator(`[data-z56-destination][data-before-row-id="${first}"]`).click();
      await expect.poll(() => page.locator("[data-orow]").first().getAttribute("data-orow")).toBe(id);
    },
    async accept() {
      await page.locator("[data-oback]").click();
      await page.locator("[data-oaccept]").click();
      await page.locator("[data-oback]").waitFor({ state: "detached" });
    },
  };
};

it("#2241 keeps pending Stash rows while the other person stashes, deletes and puts back Stash rows", async () => {
  await sharedStudio(["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], async ({ h, rows, open }) => {
    const [alpha, beta, gamma, delta, epsilon, zeta] = rows as [string, string, string, string, string, string];
    const outline = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.stashOutline?.map(entry => entry.rowId) ?? [];
    const a = await open("owner", "&panel=stash&z56-state=sorting"), b = await open("editor", "&panel=stash");
    const sorting = sortingPage(a);

    // Into an empty Stash: both people stash a row.
    await sorting.moveToTop(zeta);
    await sorting.stash(alpha);
    await stashRow(b, gamma);
    await expect.poll(outline).toEqual([gamma]);
    await expect.poll(sorting.order).toEqual([zeta, beta, delta, epsilon]);
    expect(await sorting.pending()).toEqual([alpha]);
    // The trial is still usable, and a second row follows the first.
    await sorting.stash(delta);

    // The bottom saved item goes, by Delete and then by Undo and Put back.
    const act = async (id: string, key: string) => {
      await b.locator(`[data-cmt-stash] [data-more="${id}"]`).click();
      await b.locator(`[data-smenu] [data-sact="${key}"]`).click();
    };
    await act(gamma, "delete");
    await b.locator("dialog.z57-stash-dialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect.poll(outline).toEqual([]);
    await caret(b, beta, "beta".length);
    await b.keyboard.type(" peer");
    await a.locator(`[data-orow="${beta}"]`).filter({ hasText: "beta peer" }).waitFor();
    expect(await sorting.order()).toEqual([zeta, beta, epsilon]);
    expect(await sorting.pending()).toEqual([alpha, delta]);
    // One Undo returns only the last stashed row, on the script as it is now.
    await a.locator("[data-oundo]").click();
    await expect.poll(sorting.order).toEqual([zeta, beta, delta, epsilon]);
    expect(await sorting.pending()).toEqual([alpha]);
    await sorting.stash(delta);

    await sorting.accept();
    await expect.poll(() => savedTexts(h)).toEqual(["zeta", "beta peer", "epsilon"]);
    expect(await outline()).toEqual([alpha, delta]);
    await shows(b, ["zeta", "beta peer", "epsilon"]);
    await a.locator("[data-undo]").click();
    await expect.poll(() => savedTexts(h)).toEqual(["alpha", "beta peer", "delta", "epsilon", "zeta"]);
    expect(await outline()).toEqual([]);
  });
}, 90_000);

it("#2241 a row selected with the mouse can be stashed with S", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const initial = await savedTexts(h), a = await open("owner", "&panel=stash&z56-state=sorting");
    const sorting = sortingPage(a), [first, second, third] = rows as [string, string, string];
    const focusedRow = () => a.evaluate(() => document.activeElement?.getAttribute("data-orow"));
    await sorting.row(first).locator("[data-ogutter]").click();
    expect(await focusedRow()).toBe(first);
    await sorting.row(second).locator("[data-ogutter]").click();
    expect(await focusedRow()).toBe(second);
    await a.keyboard.press("s");
    await expect.poll(sorting.order).toEqual([third]);
    expect(await sorting.pending()).toEqual([first, second]);
    expect(await savedTexts(h)).toEqual(initial);
  });
}, 60_000);

it("#2241 a plain move follows a section break the other person adds or deletes above it", async () => {
  await sharedStudio(["alpha", "beta", "gamma", "delta"], async ({ h, rows, open }) => {
    const [, beta, gamma, delta] = rows as [string, string, string, string];
    const shape = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks
      .map(block => block.type === "section" ? "# " + block.title : block.type === "narration" ? block.text : block.type);
    const a = await open("owner", "&panel=stash&z56-state=sorting"), b = await open("editor");
    const sorting = sortingPage(a);

    await sorting.moveToTop(delta);
    await b.locator(`[data-z20-gap-from="${beta}"][data-z20-gap-to="${gamma}"]`)
      .getByRole("button", { name: "More ways to add here: Add section" }).click();
    await b.getByRole("menuitem", { name: /^Add section/u }).click();
    await b.keyboard.type("Later");
    await b.keyboard.press("Enter");
    await expect.poll(shape).toEqual(["alpha", "beta", "# Later", "gamma", "delta"]);
    await a.locator("[data-ohead]").filter({ hasText: "Later" }).waitFor();
    await sorting.accept();
    await expect.poll(shape).toEqual(["delta", "alpha", "beta", "# Later", "gamma"]);

    await a.locator("[data-otosort]").click();
    await sorting.moveToTop(gamma);
    const heading = b.locator("[data-sechead]").filter({ hasText: "Later" });
    await heading.hover();
    await heading.locator("[data-secmore]").click();
    await b.locator("[data-secmenu]").getByRole("menuitem", { name: /^Delete break/u }).click();
    await expect.poll(shape).toEqual(["delta", "alpha", "beta", "gamma"]);
    await a.locator("[data-ohead]").filter({ hasText: "Later" }).waitFor({ state: "detached" });
    await sorting.accept();
    await expect.poll(shape).toEqual(["gamma", "delta", "alpha", "beta"]);
  });
}, 90_000);

it("#2267 creates Stash notes and logged clips at the approved top and section controls", async () => {
  const f = await researchRangeFixture({ signedIn: true });
  const browser = await launchShared().catch(async error => { await f.stop(); throw error; });
  try {
    const owner = f.host.actors.owner!, start = await f.head(), sectionId = randomUUID();
    const document = structuredClone(start.document);
    document.stashSections = [{ id: sectionId, title: "Later", rowIds: [] }];
    await f.host.documents.putDocument(f.host.projectId, owner, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document });
    const address = f.host.origin + "/next/?project=" + f.host.projectId + "&panel=stash";
    const errors: string[] = [];
    const open = async (who: "owner" | "viewer") => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await context.addCookies([{ name: "qa_account", value: f.host.cookies[who]!.slice(11),
        url: f.host.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(address);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      return page;
    };
    const page = await open("owner");
    const top = page.locator("[data-addnote]"), menu = page.locator("[data-addnotemenu]");
    const sectionNote = page.locator('[data-secnote="' + sectionId + '"]');
    const sectionClip = page.locator('[data-secclip="' + sectionId + '"]');
    const input = page.locator("[data-noteedit]");
    const outline = async () => (await f.head()).document.stashOutline ?? [];
    const notes = async () => {
      const saved = (await f.head()).document;
      const rows = saved.stash?.flatMap(bundle => bundle.rows) ?? [];
      return (saved.stashOutline ?? []).filter(entry => entry.kind === "note").map(entry => {
        const row = rows.find(row => row.id === entry.rowId);
        return { id: entry.rowId, sectionId: entry.sectionId, text: row?.type === "narration" ? row.text : null };
      });
    };
    const before = await f.head();
    await top.click();
    await input.fill("Not saved");
    await input.press("Escape");
    await input.waitFor({ state: "detached" });
    expect(await f.head()).toEqual(before);

    async function addNote(trigger: typeof top, text: string, count: number) {
      await trigger.click();
      await input.fill(text);
      await input.press("Enter");
      await expect.poll(async () => (await notes()).length).toBe(count);
      // Enter starts a fresh note; Escape discards that blank draft.
      await expect.poll(() => input.inputValue()).toBe("");
      await input.press("Escape");
      await input.waitFor({ state: "detached" });
    }
    const initialNotes = (await notes()).length;
    await addNote(top, "First thought", initialNotes + 1);
    await addNote(top, "New first thought", initialNotes + 2);
    await addNote(sectionNote, "Later thought", initialNotes + 3);
    const created = await notes();
    expect(created.slice(0, 2).map(row => [row.sectionId, row.text])).toEqual([
      [null, "New first thought"], [null, "First thought"],
    ]);
    expect(created.at(-1)).toMatchObject({ sectionId, text: "Later thought" });

    const picker = page.locator("[data-picker]");
    const choices = picker.locator("[data-lib]");
    const openTopPicker = async () => { await menu.click(); await page.locator("[data-addclip]").click(); };
    const beforeCancel = await f.head();
    await openTopPicker();
    await choices.first().waitFor();
    await picker.locator("[data-pickerx]").click();
    await picker.waitFor({ state: "detached" });
    expect(await f.head()).toEqual(beforeCancel);

    const beforeClips = await outline();
    await openTopPicker();
    await choices.first().click();
    await picker.waitFor({ state: "detached" });
    await expect.poll(async () => (await outline()).length).toBe(beforeClips.length + 1);
    const topClip = (await outline())[0]!;
    expect(topClip).toMatchObject({ kind: "clip", sectionId: null });
    await sectionClip.click();
    await choices.first().click();
    await picker.waitFor({ state: "detached" });
    await expect.poll(async () => (await outline()).length).toBe(beforeClips.length + 2);
    const last = (await outline()).at(-1)!;
    expect(last).toMatchObject({ kind: "clip", sectionId });
    expect(last.rowId).not.toBe(topClip.rowId);
    const persisted = await f.head();
    const clips = persisted.document.stash!.flatMap(bundle => bundle.rows)
      .filter(row => [topClip.rowId, last.rowId].includes(row.id));
    expect(clips).toHaveLength(2);
    for (const row of clips) {
      expect(row).toMatchObject({ type: "visual_only", researchClip: { clipId: loggedRange.id, researchProjectId: loggedRange.projectId, clipVersion: 3,
        loggedSelection: { exportStartMs: 24_000, exportEndMs: 32_000 } } });
    }
    expect(persisted.document.activeDraft).toEqual(before.document.activeDraft);
    const reader = await open("viewer");
    for (const id of [...created.map(row => row.id), topClip.rowId, last.rowId])
      await reader.locator('[data-sitem="' + id + '"]').waitFor();
    expect(await reader.locator("[data-addnote], [data-addnotemenu], [data-secnote], [data-secclip]").count()).toBe(0);
    expect(await f.head()).toEqual(persisted);
    await page.locator("[data-undo]").click();
    await expect.poll(outline).toEqual([topClip, ...beforeClips]);
    expect(await notes()).toEqual(created);
    await page.locator("[data-undo]").click();
    await expect.poll(outline).toEqual(beforeClips);
    await page.locator("[data-undo]").click();
    await expect.poll(notes).toEqual(created.slice(0, -1));
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await f.stop();
  }
}, 90_000);

const noteBox = (page: Page) => page.locator("[data-noteedit]");
const savedNotes = async (h: Fixture) => {
  const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
  const rows = document.stash?.flatMap(bundle => bundle.rows) ?? [];
  return (document.stashOutline ?? []).map(entry => rows.find(row => row.id === entry.rowId))
    .map(row => row?.type === "narration" ? row.text : null);
};
const shownNotes = (page: Page) => page.locator("[data-cmt-stash] [data-sitem]").count();

it("#2267 leaving a blank note leaves the caret where the writer clicked", async () => {
  await studio(["alpha beta"], async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=stash");
    await page.locator("[data-addnote]").click();
    await noteBox(page).fill("Kept");
    await page.keyboard.press("Enter");
    await expect.poll(() => savedNotes(h)).toEqual(["Kept"]);
    expect(await noteBox(page).inputValue()).toBe("");
    await prose(page, rows[0]!).click();
    await noteBox(page).waitFor({ state: "detached" });
    // The click's own caret, not one the test puts back.
    await expect.poll(async () => (await place(page))?.[0]).toBe(rows[0]);
    await page.keyboard.press("End");
    await page.keyboard.type(" gamma");
    await expect.poll(() => savedTexts(h)).toEqual(["alpha beta gamma"]);
    expect(await savedNotes(h)).toEqual(["Kept"]);
    // Leaving the script draws the saved note as an ordinary Stash item.
    await page.keyboard.press("Escape");
    await expect.poll(() => shownNotes(page)).toBe(1);
    expect(await page.locator("[data-z44-note-line]").count()).toBe(0);
  });
}, 60_000);

it("#2267 a note saved by clicking away leaves the caret in the script", async () => {
  await studio(["alpha beta"], async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=stash", interceptable);
    await page.locator("[data-addnote]").click();
    await noteBox(page).fill("Clicked away");
    const save = await actAndHold(page, "command", "the note", () => prose(page, rows[0]!).click());
    await caret(page, rows[0]!, 10);
    await page.keyboard.type(" ga");
    await save.continue();
    await expect.poll(() => savedNotes(h)).toEqual(["Clicked away"]);
    await page.keyboard.type("mma");
    // A redraw after the pause above holds typing in a hidden box for a moment, then puts the caret back.
    await expect.poll(() => place(page), { timeout: 10_000 }).toEqual([rows[0], 16, 16]);
    await expect.poll(() => savedTexts(h)).toEqual(["alpha beta gamma"]);
    await page.keyboard.press("Escape");
    await expect.poll(() => shownNotes(page)).toBe(1);
  });
}, 60_000);

it("#2267 words typed straight after Enter reach the next note", async () => {
  await studio(["alpha beta"], async ({ h, open }) => {
    const page = await open("owner", "&panel=stash", interceptable);
    await page.locator("[data-addnote]").click();
    await page.keyboard.type("First");
    const save = await actAndHold(page, "command", "the note", () => page.keyboard.press("Enter"));
    await page.keyboard.type("Sec");
    await save.continue();
    await expect.poll(() => savedNotes(h)).toEqual(["First"]);
    await page.keyboard.type("ond");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Third");
    await page.keyboard.press("Enter");
    await expect.poll(() => savedNotes(h)).toEqual(["First", "Second", "Third"]);
    await page.keyboard.press("Escape");
    await noteBox(page).waitFor({ state: "detached" });
    await expect.poll(() => shownNotes(page)).toBe(3);
  });
}, 60_000);

it("#2267 a refused note keeps its words, and a collaborator's own Stash note does not refuse it", async () => {
  await studio(["alpha beta"], async ({ h, open }) => {
    const page = await open("owner", "&panel=stash", interceptable), peer = await open("editor", "&panel=stash");
    await page.locator("[data-addnote]").click();
    await page.keyboard.type("Mine");
    const save = await actAndHold(page, "command", "the note", () => page.keyboard.press("Enter"));
    await page.keyboard.type("More");
    await save.abort();
    await expect.poll(() => noteBox(page).inputValue()).toBe("Mine\nMore");
    expect(await savedNotes(h)).toEqual([]);
    expect(await noteBox(page).evaluate(node => node === document.activeElement)).toBe(true);
    await peer.locator("[data-addnote]").click();
    await peer.keyboard.type("Theirs");
    await peer.keyboard.press("Enter");
    await expect.poll(() => savedNotes(h)).toEqual(["Theirs"]);
    // Whether or not their note has arrived here yet, the next Enter keeps or saves the words.
    await expect.poll(async () => {
      if (await noteBox(page).inputValue()) await noteBox(page).press("Enter");
      return (await savedNotes(h)).sort();
    }).toEqual(["Mine\nMore", "Theirs"]);
  });
}, 60_000);

it("#2267 switching windows keeps a half-written note open and unsaved", async () => {
  await studio(["alpha beta"], async ({ h, open }) => {
    const page = await open("owner", "&panel=stash");
    await page.locator("[data-addnote]").click();
    await page.keyboard.type("Half ");
    // What Chromium sends when the window loses focus: the box stays the active element.
    await noteBox(page).evaluate(node => { node.dispatchEvent(new FocusEvent("blur")); });
    await page.evaluate(() => new Promise(done => { setTimeout(done, 500); }));
    expect(await savedNotes(h)).toEqual([]);
    await page.keyboard.type("written");
    expect(await noteBox(page).inputValue()).toBe("Half written");
    await page.keyboard.press("Enter");
    await expect.poll(() => savedNotes(h)).toEqual(["Half written"]);
  });
}, 60_000);

const withSection = async (h: Fixture) => {
  const { document, revision } = await h.documents.getDocument(h.projectId, h.actors.owner!), id = randomUUID();
  await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: revision, clientMutationId: randomUUID(),
    document: { ...document, stashSections: [{ id, title: "Later", rowIds: [] }] } });
  return id;
};
const longNote = "A longer thought that runs on for several lines in the narrow Stash panel, ".repeat(3).trim();

it.each(["+ Note", "+ Clip"])("#2267 one click on %s below a long unsaved note saves it and opens", async label => {
  await sharedStudio(["alpha beta"], async ({ h, open }) => {
    const id = await withSection(h), page = await open("owner", "&panel=stash");
    await page.locator(`[data-secnote="${id}"]`).click();
    await page.keyboard.type(longNote);
    const next = page.locator(label === "+ Note" ? `[data-secnote="${id}"]` : `[data-secclip="${id}"]`);
    const box = (await next.boundingBox())!;
    // A person holds the button for a moment: nothing may move before they let go.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.evaluate(() => new Promise(done => { setTimeout(done, 150); }));
    expect(await next.boundingBox()).toEqual(box);
    await page.mouse.up();
    if (label === "+ Note") await expect.poll(() => noteBox(page).inputValue()).toBe("");
    else await page.locator("[data-picker]").waitFor();
    await expect.poll(() => savedNotes(h)).toEqual([longNote]);
    if (label === "+ Note") {
      await page.keyboard.type("Next");
      await page.keyboard.press("Enter");
      await expect.poll(() => savedNotes(h)).toEqual([longNote, "Next"]);
    }
  });
}, 60_000);

it("#2267 clicking another panel's tab saves the note being written", async () => {
  await sharedStudio(["alpha beta"], async ({ h, open }) => {
    const page = await open("owner", "&panel=stash");
    await page.locator("[data-addnote]").click();
    await page.keyboard.type("Before I go");
    await page.locator('[data-z11-tab="comments"]').click();
    await page.locator("[data-cmt-stash]").waitFor({ state: "hidden" });
    await expect.poll(() => savedNotes(h)).toEqual(["Before I go"]);
  });
}, 60_000);

// #2252: minimal red/green oracle. The old selection button was inert.
it("#2252 stashes only the selected repeated word as a note, saves and undoes", async () => {
  await studio(["alpha beta alpha delta", "whole row"], async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=stash");
    const saved = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    const source = (await saved()).activeDraft.blocks[0];
    if (source?.type !== "narration") throw new Error("Expected narration");
    const ids = source.tokens.map(token => token.id);
    await caret(page, rows[0]!, 11, 16);
    await prose(page, rows[0]!).dispatchEvent("mouseup");
    const button = page.locator('[data-cmt-selbtn="stash"]');
    await button.waitFor();
    expect(await button.getAttribute("data-z51-unwired"), "selected-word Stash is still unwired").toBeNull();
    await button.click();
    await shows(page, ["alpha beta delta", "whole row"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["alpha beta delta", "whole row"]);
    const after = await saved();
    const retained = after.activeDraft.blocks[0];
    const entry = after.stashOutline?.[0];
    const note = after.stash?.flatMap(bundle => bundle.rows).find(row => row.id === entry?.rowId);
    expect(entry).toMatchObject({ kind: "note", sectionId: null, parentRowId: null });
    expect(retained).toMatchObject({ id: source.id, tokens: [source.tokens[0], source.tokens[1],
      { ...source.tokens[3], startOffset: 11, endOffset: 16 }] });
    expect(note).toMatchObject({ type: "narration", text: "alpha", plainDirection: true,
      tokens: [{ id: ids[2], value: "alpha", startOffset: 0, endOffset: 5, spoken: false }] });
    await page.locator(`[data-cmt-stash] [data-more="${entry!.rowId}"]`).waitFor();
    await undoFocused(page);
    await page.locator("[data-undo]").click();
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["alpha beta alpha delta", "whole row"]);
    expect((await saved()).activeDraft.blocks[0]).toMatchObject({ id: source.id, tokens: source.tokens });
    expect((await saved()).stashOutline?.some(item => item.rowId === entry!.rowId) ?? false).toBe(false);
  });
}, 90_000);

it("#2252 preserves selected visual ownership, whole-row identity, reload and Viewer refusal", async () => {
  await studio(["one two three four", "whole row", "after row"], async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=stash");
    const saved = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    const select = async (id: string, from: number, to: number) => {
      await caret(page, id, from, to);
      await prose(page, id).dispatchEvent("mouseup");
    };
    const stash = async () => {
      const button = page.locator('[data-cmt-selbtn="stash"]');
      await button.waitFor();
      expect(await button.getAttribute("data-z51-unwired")).toBeNull();
      expect(await button.getAttribute("aria-disabled")).not.toBe("true");
      await button.click();
    };
    await select(rows[0]!, 4, 7);
    await page.locator('[data-cmt-selbtn="visual"]').click();
    await page.locator('[data-z51-selection-menu] [data-z51-action="select:placeholder"]').click();
    const visual = async () => {
      const row = (await saved()).activeDraft.blocks.find(item => item.id === rows[0]);
      return row?.type === "narration" ? row.primaryVisualSequence?.slots.find(slot =>
        slot.kind === "content" && slot.payload.kind === "visual" &&
        slot.payload.pictureKind === "intentional_placeholder") : undefined;
    };
    await expect.poll(visual, { timeout: 10_000 }).toBeDefined();
    const original = await visual();
    const before = await saved();
    const source = before.activeDraft.blocks[0];
    const whole = before.activeDraft.blocks[1];
    if (source?.type !== "narration" || whole?.type !== "narration" || original?.kind !== "content")
      throw new Error("Missing fixture");
    await select(rows[0]!, 4, 7);
    await stash();
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one three four", "whole row", "after row"]);
    const cut = await saved();
    const entry = cut.stashOutline?.[0];
    const moved = cut.stash?.flatMap(bundle => bundle.rows).find(row => row.id === entry?.rowId);
    expect(entry).toMatchObject({ kind: "row" });
    expect(moved).toMatchObject({ type: "narration", text: "two", tokens: [{ id: source.tokens[1]!.id }] });
    if (moved?.type !== "narration") throw new Error("Missing saved row");
    expect(moved.primaryVisualSequence?.slots).toEqual(expect.arrayContaining([expect.objectContaining({
      id: original.id, payload: original.payload,
    })]));
    expect(await visual()).toBeUndefined();

    await select(rows[1]!, 0, 9);
    await stash();
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one three four", "after row"]);
    const complete = await saved();
    expect(complete.stash?.flatMap(bundle => bundle.rows).find(row => row.id === whole.id))
      .toMatchObject({ id: whole.id, text: whole.text, tokens: whole.tokens });
    await page.locator("[data-undo]").click();
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one three four", "whole row", "after row"]);
    expect((await saved()).stash?.flatMap(bundle => bundle.rows).some(row => row.id === whole.id) ?? false).toBe(false);
    await select(rows[1]!, 0, 9);
    await stash();
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one three four", "after row"]);
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await shows(page, ["one three four", "after row"]);
    await page.locator(`[data-cmt-stash] [data-more="${whole.id}"]`).waitFor();
    await page.locator(`[data-cmt-stash] [data-more="${moved.id}"]`).waitFor();

    const viewer = await open("viewer");
    await prose(viewer, rows[0]!).evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
    });
    await prose(viewer, rows[0]!).dispatchEvent("mouseup");
    await viewer.locator("[data-cmt-selbar]").waitFor();
    expect(await viewer.locator('[data-cmt-selbtn="stash"]').count()).toBe(0);
    const unchanged = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const current = unchanged.document.activeDraft.blocks[0];
    if (current?.type !== "narration") throw new Error("Missing active narration");
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const denied = await h.request("/authoring/command", "viewer", {
      method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": lease },
      body: JSON.stringify({ document: unchanged.document, command: { kind: "stash_selected_words",
        rowId: current.id, words: { startTokenId: current.tokens[0]!.id, endTokenId: current.tokens[0]!.id },
        bundleId: randomUUID(), stashRowId: randomUUID() } }),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(unchanged);
  });
}, 120_000);

// #2429: saved preorder, real native keyboard activation, and personal disclosure
// for both signed-in roles. No document/command write is needed to view a branch.
it("#2429 folds only a note's descendants with click, Enter and Space, independently for Editor and Viewer", async () => {
  await studio(["group first", "group second", "script stays"], async ({ h, rows, open }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const start = await saved(), sectionId = randomUUID(), groupId = randomUUID();
    const parent = narration("Outer note"), child = narration("Inner note"), deep = narration("Deep note");
    const leaf = narration("Deep leaf"), sibling = narration("Sibling note");
    const other = narration("Other branch"), otherLeaf = narration("Other leaf");
    let edited = start.document;
    const apply = (command: Parameters<typeof applyRowEditV2>[2]) => {
      const result = applyRowEditV2(edited, edited.rowEditRevision ?? 0, command);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      edited = result.document;
    };
    apply({ kind: "create_stash_section", sectionId, title: "Saved outline" });
    const note = (row: ReturnType<typeof narration>, parentRowId: string | null, afterRowId: string | null) =>
      apply({ kind: "create_stash_note", row, bundleId: randomUUID(), sectionId, parentRowId, afterRowId });
    note(parent, null, null);
    note(child, parent.id, null);
    note(deep, child.id, null);
    note(leaf, deep.id, null);
    note(sibling, parent.id, child.id);
    apply({ kind: "stash_group_rows", rowIds: [rows[0]!, rows[1]!], bundleId: randomUUID(),
      groupId, sectionId, parentRowId: parent.id, afterRowId: sibling.id });
    note(other, null, parent.id);
    note(otherLeaf, other.id, null);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document: edited });
    const before = await saved();
    const all = [parent.id, child.id, deep.id, leaf.id, sibling.id, rows[0]!, rows[1]!, other.id, otherLeaf.id];
    expect(before.document.stashOutline?.map(entry => entry.rowId)).toEqual(all);
    const writes: string[] = [];
    const watch = (page: Page) => {
      page.on("request", request => {
        const url = new URL(request.url());
        if (url.origin === h.origin && !["GET", "HEAD", "OPTIONS"].includes(request.method()) &&
            /\/(?:document|command|extras-operations|checkpoints|row-operations|comment-operations)$/u.test(url.pathname))
          writes.push(request.method() + " " + url.pathname);
      });
      page.on("websocket", socket => {
        if (new URL(socket.url()).pathname !== `/authoring/projects/${h.projectId}/collaboration`) return;
        socket.on("framesent", ({ payload }) => {
          if (typeof payload !== "string" && decodeMessage(payload)?.type === "clientUpdate")
            writes.push("collaboration clientUpdate");
        });
      });
      return Promise.resolve();
    };
    const editor = await open("editor", "&panel=stash", watch);
    const viewer = await open("viewer", "&panel=stash", watch);
    await expect.poll(() => editor.locator("[data-topline1] [data-chip]").getAttribute("aria-label")).toBe("Your role: Editor");
    await expect.poll(() => viewer.locator("[data-topline1] [data-chip]").getAttribute("aria-label")).toBe("Your role: Viewer, read only");
    const root = (page: Page) => page.locator("[data-cmt-stash]");
    const fold = (page: Page, id: string) => root(page).locator(`button[data-z44-note-fold="${id}"]`);
    const item = (page: Page, id: string) => root(page).locator(`[data-sitem="${id}"]`);
    const visible = (page: Page, ids: string[]) => expect.poll(() => root(page).locator("[data-sitem]")
      .evaluateAll(nodes => nodes.map(node => node.getAttribute("data-sitem")))).toEqual(ids);
    const state = async (page: Page, id: string, title: string, expanded: boolean) => {
      const button = fold(page, id);
      await expect.poll(() => button.count()).toBe(1);
      expect(await button.getAttribute("data-z44-unwired")).toBeNull();
      expect(await button.getAttribute("data-unavailable-control")).toBeNull();
      expect(await button.getAttribute("aria-disabled")).not.toBe("true");
      expect(await button.getAttribute("aria-expanded")).toBe(String(expanded));
      expect(await item(page, id).getAttribute("aria-expanded")).toBe(String(expanded));
      expect(await button.getAttribute("aria-label")).toBe((expanded ? "Collapse" : "Expand") + " items under “" + title + "”");
      expect(await button.innerText()).toBe(expanded ? "▾" : "▸");
    };
    const counts = await root(editor).locator("[data-breakdown]").innerText();
    for (const page of [editor, viewer]) {
      await visible(page, all);
      // Exercise the pre-existing chevron first: the pinned baseline must fail
      // because clicking it leaves descendants visible, not because a new
      // data-z44-note-fold test selector is absent.
      const existingArrow = item(page, parent.id).locator(`button[data-chev="${parent.id}"]`);
      expect(await existingArrow.count()).toBe(1);
      await existingArrow.click();
      await visible(page, [parent.id, other.id, otherLeaf.id]);
      await state(page, parent.id, parent.text, false);
      await existingArrow.click();
      await visible(page, all);
      await state(page, parent.id, parent.text, true);
      expect(await fold(page, leaf.id).count()).toBe(0);
    }
    for (const [page, peer] of [[editor, viewer], [viewer, editor]] as const) {
      const parentFold = fold(page, parent.id);
      await fold(page, child.id).click();
      await visible(page, all.filter(id => id !== deep.id && id !== leaf.id));
      await state(page, child.id, child.text, false);
      await parentFold.click();
      await visible(page, [parent.id, other.id, otherLeaf.id]);
      await state(page, parent.id, parent.text, false);
      expect(await parentFold.evaluate(node => node === document.activeElement)).toBe(true);
      expect(await root(page).locator("[data-breakdown]").innerText()).toBe(counts);
      await visible(peer, all);
      expect(await saved()).toEqual(before);
      // Reopening the outer note restores the nested note's own folded state.
      await page.keyboard.press("Enter");
      await visible(page, all.filter(id => id !== deep.id && id !== leaf.id));
      await state(page, parent.id, parent.text, true);
      await state(page, child.id, child.text, false);
      expect(await parentFold.evaluate(node => node === document.activeElement)).toBe(true);
      await page.keyboard.press("Space");
      await visible(page, [parent.id, other.id, otherLeaf.id]);
      await state(page, parent.id, parent.text, false);
      await page.keyboard.press("Space");
      await visible(page, all.filter(id => id !== deep.id && id !== leaf.id));
      await fold(page, child.id).focus();
      await page.keyboard.press("Enter");
      await visible(page, all);
      await state(page, child.id, child.text, true);
      expect(await saved()).toEqual(before);
    }
    expect(writes).toEqual([]);
    expect(await saved()).toEqual(before);
  });
}, 120_000);

// Keep the same commit-to-ready bound on both the ordinary reload control and
// the action journey. If it expires, distinguish an error page from an app still loading.
async function reloadStashSection(page: Page, sectionId: string, errors: string[]) {
  const began = Date.now();
  await page.reload({ waitUntil: "commit" });
  try {
    await page.locator('#next-frame[data-state="ready"]').waitFor();
  } catch (error) {
    const state = await page.evaluate(() => ({
      frame: document.querySelector("#next-frame")?.getAttribute("data-state"),
      status: document.querySelector("#next-status")?.textContent,
      readyState: document.readyState,
    })).catch(() => null);
    throw new Error(`Stash reload after ${Date.now() - began}ms: ${JSON.stringify({ state, errors })}`, { cause: error });
  }
  await page.locator(`[data-sechead="${sectionId}"]`).filter({ hasText: "Ideas" }).waitFor();
}

// #2268: a saved named section must also reload on the unwired baseline.
// This control uses the same persisted section shape without depending on the new UI.
it("#2268 reloads a previously saved named Stash section", async () => {
  await sharedStudio(["Script stays"], async ({ h, open, errors }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const before = await saved(), sectionId = randomUUID();
    const result = applyRowEditV2(before.document, before.document.rowEditRevision ?? 0,
      { kind: "create_stash_section", sectionId, title: "Ideas" });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: before.revision, clientMutationId: randomUUID(), document: result.document });
    const persisted = await saved();
    const page = await open("owner", "&panel=stash");
    await page.locator(`[data-sechead="${sectionId}"]`).filter({ hasText: "Ideas" }).waitFor();
    await reloadStashSection(page, sectionId, errors);
    expect(await saved()).toEqual(persisted);
  });
}, 90_000);

// #2268: named Stash sections use the real saved writer, not a local-only heading.
it("#2268 creates, renames and removes empty Stash sections with cancellation and one Undo each", async () => {
  await studio(["Script stays"], async ({ h, open, errors }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const sections = async () => (await saved()).document.stashSections ?? [];
    const page = await open("owner", "&panel=stash");
    const add = page.locator("[data-addsec]"), draft = page.locator("[data-secnew]");
    const before = await saved();
    await add.click();
    await draft.fill("Discard this");
    await draft.press("Escape");
    await draft.waitFor({ state: "detached" });
    expect(await saved()).toEqual(before);
    await add.click();
    await draft.fill("  ");
    await draft.press("Enter");
    await draft.waitFor({ state: "detached" });
    expect(await saved()).toEqual(before);

    await add.click();
    await draft.fill("  Ideas  ");
    await draft.press("Enter");
    await expect.poll(async () => (await sections()).map(s => s.title)).toEqual(["Ideas"]);
    const id = (await sections())[0]!.id;
    const heading = page.locator(`[data-sechead="${id}"]`);
    const menu = page.locator(`[data-secmorest="${id}"]`);
    await heading.waitFor();
    await page.locator("[data-undo]").click();
    await expect.poll(sections).toEqual([]);
    await heading.waitFor({ state: "detached" });

    await add.click();
    await draft.fill("Ideas");
    await draft.press("Enter");
    await expect.poll(async () => (await sections()).map(s => s.title)).toEqual(["Ideas"]);
    const renamedId = (await sections())[0]!.id;
    const act = async (action: string) => {
      await page.locator(`[data-secmorest="${renamedId}"]`).click();
      await page.locator(`[data-secact="${action}"]`).click();
    };
    const title = page.locator(`[data-secren="${renamedId}"]`);
    const sectionMenu = page.locator(`[data-secmorest="${renamedId}"]`);
    await sectionMenu.click();
    await page.locator('[data-secact="rename"]').waitFor();
    await page.keyboard.press("ArrowDown");
    expect(await page.locator('[data-secact="delete"]').evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press("Escape");
    await page.locator("[data-secmenust]").waitFor({ state: "detached" });
    expect(await sectionMenu.evaluate(node => node === document.activeElement)).toBe(true);
    await act("rename");
    await title.fill("Discard rename");
    await title.press("Escape");
    await title.waitFor({ state: "detached" });
    expect((await sections())[0]!.title).toBe("Ideas");
    await act("rename");
    await title.fill("Next steps");
    await title.press("Enter");
    await expect.poll(sections).toEqual([{ id: renamedId, title: "Next steps", rowIds: [] }]);
    await title.waitFor({ state: "detached" });
    await page.locator("[data-undo]").click();
    await expect.poll(sections).toEqual([{ id: renamedId, title: "Ideas", rowIds: [] }]);
    await page.locator(`[data-sechead="${renamedId}"]`).filter({ hasText: "Ideas" }).waitFor();
    await act("rename");
    await title.fill("Saved on blur");
    await title.press("Tab");
    await expect.poll(sections).toEqual([{ id: renamedId, title: "Saved on blur", rowIds: [] }]);
    await title.waitFor({ state: "detached" });
    await page.locator("[data-undo]").click();
    await expect.poll(sections).toEqual([{ id: renamedId, title: "Ideas", rowIds: [] }]);
    await page.locator(`[data-sechead="${renamedId}"]`).filter({ hasText: "Ideas" }).waitFor();

    // A single click on the next Stash control must survive both a no-op blur
    // and an acknowledged rename that remounts the panel.
    await act("rename");
    await add.click();
    await draft.waitFor();
    expect(await title.count()).toBe(0);
    expect((await sections())[0]!.title).toBe("Ideas");
    await draft.press("Escape");
    await act("rename");
    await title.fill("Saved on click");
    await add.click();
    await draft.waitFor();
    await expect.poll(sections).toEqual([{ id: renamedId, title: "Saved on click", rowIds: [] }]);
    await draft.press("Escape");
    await page.locator("[data-undo]").click();
    await expect.poll(sections).toEqual([{ id: renamedId, title: "Ideas", rowIds: [] }]);
    await page.locator(`[data-sechead="${renamedId}"]`).filter({ hasText: "Ideas" }).waitFor();

    await act("delete");
    await expect.poll(sections).toEqual([]);
    expect(await page.locator("[data-z44-section-confirm]").count()).toBe(0);
    await undoFocused(page);
    await page.locator("[data-undo]").click();
    await expect.poll(sections).toEqual([{ id: renamedId, title: "Ideas", rowIds: [] }]);
    // A server-side revision can become visible before the Undo redraw finishes.
    // Reload the acknowledged, rendered heading, not a page still doing Undo work.
    await page.locator(`[data-sechead="${renamedId}"]`).filter({ hasText: "Ideas" }).waitFor();
    await page.locator('#next-frame[data-save="saved"]').waitFor();
    const beforeReload = await saved();
    await reloadStashSection(page, renamedId, errors);
    await sectionMenu.waitFor();
    expect(await menu.count()).toBe(0);
    expect(await saved()).toEqual(beforeReload);

    // A refused blur must release the overlay and preserve the unsaved title
    // in the existing pending-input status rather than hide the heading.
    await page.route("**/authoring/command", async route => {
      const body = route.request().postDataJSON() as { command?: { kind?: string } };
      if (body.command?.kind === "rename_stash_section")
        await route.fulfill({ status: 403, json: { error: "action_not_allowed" } });
      else await route.continue();
    });
    await act("rename");
    await title.fill("Keep this refused title");
    await title.press("Tab");
    await title.waitFor({ state: "detached" });
    await expect.poll(() => page.locator("#next-status").innerText()).toContain("Keep this refused title");
    expect((await sections())[0]!.title).toBe("Ideas");
    await page.unroute("**/authoring/command");
    await sectionMenu.click();
    await page.locator("[data-secmenust]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("[data-secmenust]").waitFor({ state: "detached" });
  });
}, 90_000);

it("#2268 confirms populated deletion even when folded, preserves nesting and IDs, and refuses Viewer commands", async () => {
  await studio(["Script stays"], async ({ h, open }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const start = await saved(), sectionId = randomUUID();
    const loose = narration("Loose"), parent = narration("Parent"), child = narration("Child");
    let edited = start.document;
    const apply = (command: Parameters<typeof applyRowEditV2>[2]) => {
      const result = applyRowEditV2(edited, edited.rowEditRevision ?? 0, command);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      edited = result.document;
    };
    apply({ kind: "create_stash_section", sectionId, title: "Later" });
    apply({ kind: "create_stash_note", row: loose, bundleId: randomUUID(), sectionId: null, parentRowId: null, afterRowId: null });
    apply({ kind: "create_stash_note", row: parent, bundleId: randomUUID(), sectionId, parentRowId: null, afterRowId: null });
    apply({ kind: "create_stash_note", row: child, bundleId: randomUUID(), sectionId, parentRowId: parent.id, afterRowId: null });
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document: edited });
    const before = await saved();
    const page = await open("owner", "&panel=stash");
    const viewer = await open("viewer", "&panel=stash");
    expect(await viewer.locator("[data-addsec], [data-secmorest]").count()).toBe(0);
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    for (const command of [
      { kind: "create_stash_section", sectionId: randomUUID(), title: "Not allowed" },
      { kind: "rename_stash_section", sectionId, title: "Not allowed" },
      { kind: "delete_stash_section", sectionId },
    ]) {
      const denied = await h.request("/authoring/command", "viewer", {
        method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": lease },
        body: JSON.stringify({ document: before.document, command }),
      });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
    }
    expect(await saved()).toEqual(before);
    await page.locator(`[data-sechead="${sectionId}"]`).click();
    await page.locator(`[data-sitem="${parent.id}"]`).waitFor({ state: "detached" });
    const remove = async () => {
      await page.locator(`[data-secmorest="${sectionId}"]`).click();
      await page.locator('[data-secact="delete"]').click();
    };
    const confirm = page.locator("[data-z44-section-confirm]");
    await remove();
    await confirm.waitFor();
    expect(await confirm.innerText()).toContain("2 items will move to the top of Stash");
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    await confirm.waitFor({ state: "detached" });
    expect(await saved()).toEqual(before);

    await remove();
    await confirm.locator("[data-z44-confirm-delete]").click();
    await expect.poll(async () => (await saved()).document.stashSections ?? []).toEqual([]);
    const after = (await saved()).document;
    expect(after.stash).toEqual(before.document.stash);
    expect(after.stashOutline?.map(e => [e.rowId, e.parentRowId, e.sectionId])).toEqual([
      [parent.id, null, null], [child.id, parent.id, null], [loose.id, null, null],
    ]);
    await undoFocused(page);
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await saved()).document.stashOutline).toEqual(before.document.stashOutline);
    expect((await saved()).document.stashSections).toEqual(before.document.stashSections);
    expect((await saved()).document.stash).toEqual(before.document.stash);
  });
}, 90_000);

it("#2270 opens saved note text and saved row text, saves or cancels, and undoes without moving either", async () => {
  await studio(["Script stays", "Saved row text", "Group first", "Group second"], async ({ h, rows, open }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const start = await saved(), sectionId = randomUUID(), note = narration("A saved note");
    let model = start.document;
    const commands: Parameters<typeof applyRowEditV2>[2][] = [
      { kind: "create_stash_section", sectionId, title: "Ideas" },
      { kind: "create_stash_note", row: note, bundleId: randomUUID(), sectionId, parentRowId: null, afterRowId: null },
      { kind: "set_stash_completion", rowId: note.id, completed: true },
      { kind: "stash_group_rows", rowIds: [rows[2]!, rows[3]!], bundleId: randomUUID(), groupId: randomUUID(), sectionId, parentRowId: null, afterRowId: note.id },
    ];
    for (const command of commands) {
      const result = applyRowEditV2(model, model.rowEditRevision ?? 0, command);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      model = result.document;
    }
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document: model });
    const page = await open("owner", "&panel=stash");
    const rowId = rows[1]!;
    await stashRow(page, rowId);
    const before = (await saved()).document;
    const savedRow = async (id: string) => (await saved()).document.stash?.flatMap(bundle => bundle.rows).find(row => row.id === id);
    const body = (id: string) => page.locator('[data-cmt-stash] [data-open="' + id + '"]');
    expect(await body(note.id).getAttribute("data-z44-unwired")).toBeNull();
    await body(note.id).click();
    const form = page.locator("[data-z44-edit-note]");
    const input = form.getByRole("textbox");
    expect(await input.inputValue()).toBe("A saved note");
    await input.fill("Cancelled");
    await form.getByRole("button", { name: "Cancel" }).click();
    await form.waitFor({ state: "detached" });
    expect((await saved()).document).toEqual(before);
    await body(note.id).press("Enter");
    await input.fill("Edited [literal] note");
    await form.getByRole("button", { name: "Save note" }).click();
    await form.waitFor({ state: "detached" });
    await expect.poll(() => savedRow(note.id)).toMatchObject({
      id: note.id, text: "Edited [literal] note", plainDirection: true, stashChecklist: { completed: true, manualRevision: 1 },
    });
    expect((await saved()).document.stashOutline).toEqual(before.stashOutline);
    expect((await saved()).document.activeDraft).toEqual(before.activeDraft);
    await page.locator("[data-undo]").click();
    await expect.poll(() => savedRow(note.id)).toEqual(before.stash?.flatMap(bundle => bundle.rows).find(row => row.id === note.id));
    await body(rowId).click();
    const editor = page.locator("dialog.stash-row-editor");
    await editor.locator("[data-narration-editor]").first().press("End");
    await page.keyboard.type(" revised");
    await editor.locator(".stash-row-editor__save").click();
    await editor.waitFor({ state: "detached" });
    await expect.poll(() => savedRow(rowId)).toMatchObject({ id: rowId, text: "Saved row text revised" });
    await body(rows[2]!).click();
    await expect.poll(() => editor.locator("[data-narration-editor]").count()).toBe(2);
    await editor.locator("[data-narration-editor]").first().press("End");
    await page.keyboard.type(" revised");
    await editor.locator(".stash-row-editor__save").click();
    await editor.waitFor({ state: "detached" });
    await expect.poll(() => savedRow(rows[2]!)).toMatchObject({ id: rows[2]!, text: "Group first revised" });
    expect((await saved()).document.stashGroups).toEqual(before.stashGroups);
    expect((await saved()).document.stashOutline).toEqual(before.stashOutline);
    await page.reload({ waitUntil: "commit" });
    await body(rowId).waitFor();
    expect(await body(rowId).textContent()).toContain("Saved row text revised");
    const viewer = await open("viewer", "&panel=stash");
    expect(await viewer.locator("[data-cmt-stash] [data-open]").count()).toBe(0);
    expect(await viewer.locator("[data-z44-readonly-content]").count()).toBeGreaterThanOrEqual(2);
  });
}, 90_000);

it("#2270 a saved note or row opened over an unsaved new note stays open when that note saves", async () => {
  await studio(["Script stays", "Saved row text"], async ({ h, rows, open }) => {
    const saved = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!));
    const start = await saved(), note = narration("A saved note");
    const made = applyRowEditV2(start.document, start.document.rowEditRevision ?? 0,
      { kind: "create_stash_note", row: note, bundleId: randomUUID(), sectionId: null, parentRowId: null, afterRowId: null });
    expect(made.ok, JSON.stringify(made.diagnostics)).toBe(true);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document: made.document });
    const page = await open("owner", "&panel=stash");
    await stashRow(page, rows[1]!);
    const texts = async () => (await saved()).document.stash?.flatMap(bundle => bundle.rows)
      .map(row => row.type === "narration" ? row.text : row.type) ?? [];
    const body = (text: string) => page.locator("[data-cmt-stash] [data-open]", { hasText: text });
    const write = async (text: string) => {
      await page.locator("[data-addnote]").click();
      await page.locator("[data-z44-new-note] [data-noteedit]").fill(text);
    };
    const input = page.locator("[data-z44-edit-note] textarea");
    for (const key of ["mouse", "keyboard"]) {
      await write("New by " + key);
      if (key === "mouse") await body("A saved note").click();
      else await body("A saved note").press("Enter");
      await input.fill("Typed while saving by " + key);
      await body("New by " + key).waitFor();
      await expect.poll(texts).toContain("New by " + key);
      // The save's redraw has replaced the panel, so the new note's box is gone.
      await page.locator("[data-z44-new-note]").waitFor({ state: "detached" });
      await expect.poll(() => input.inputValue()).toBe("Typed while saving by " + key);
      expect(await input.evaluate(node => node === document.activeElement)).toBe(true);
      await page.keyboard.press("Escape");
      await input.waitFor({ state: "detached" });
      expect(await texts()).toContain("A saved note");
    }
    await write("New before the row");
    await body("Saved row text").click();
    const editor = page.locator("dialog.stash-row-editor");
    await body("New before the row").waitFor({ state: "attached" });
    await page.locator("[data-z44-new-note]").waitFor({ state: "detached" });
    await editor.locator("[data-narration-editor]").first().press("End");
    await page.keyboard.type(" revised");
    await editor.locator(".stash-row-editor__save").click();
    await editor.waitFor({ state: "detached" });
    await expect.poll(texts).toContain("Saved row text revised");
  });
}, 90_000);

it("#2270 emptying a note keeps its footage as a clip, as r36 does, and one Undo restores the completed note", async () => {
  await studio(["Script stays"], async ({ h, open }) => {
    const saved = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!));
    const start = await saved(), note = narration("Note with footage"), clip = researchStashFixture(false).clip;
    let model = start.document;
    for (const command of [
      { kind: "create_stash_note", row: { ...note, attachedFootage: { clip } }, bundleId: randomUUID(), sectionId: null, parentRowId: null, afterRowId: null },
      { kind: "set_stash_completion", rowId: note.id, completed: true },
    ] as Parameters<typeof applyRowEditV2>[2][]) {
      const result = applyRowEditV2(model, model.rowEditRevision ?? 0, command);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      model = result.document;
    }
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document: model });
    const stash = async () => { const { document } = await saved(); return { stash: document.stash, outline: document.stashOutline }; };
    const before = await stash();
    const page = await open("owner", "&panel=stash");
    await page.locator(`[data-cmt-stash] [data-open="${note.id}"]`).click();
    const form = page.locator("[data-z44-edit-note]");
    await form.getByRole("textbox").fill("");
    await form.getByRole("button", { name: "Save note" }).click();
    await expect.poll(async () => (await stash()).outline).toEqual([
      { rowId: clip.id, kind: "clip", parentRowId: null, sectionId: null }]);
    expect((await stash()).stash?.flatMap(bundle => bundle.rows).map(row => row.id)).toEqual([clip.id]);
    await page.locator("[data-undo]").click();
    await expect.poll(stash).toEqual(before);
  });
}, 90_000);

it("#2269 completes and reopens saved notes, filters without deleting, reloads, undoes and refuses viewer edits", async () => {
  await sharedStudio(["Script stays"], async ({ h, open, errors }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const start = await saved(), sectionId = randomUUID();
    const parent = narration("Parent idea"), child = narration("Child idea"), loose = narration("Loose idea");
    let edited = start.document;
    const apply = (command: Parameters<typeof applyRowEditV2>[2]) => {
      const result = applyRowEditV2(edited, edited.rowEditRevision ?? 0, command);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      edited = result.document;
    };
    apply({ kind: "create_stash_section", sectionId, title: "Ideas" });
    for (const [row, parentRowId] of [[parent, null], [child, parent.id], [loose, null]] as const) {
      apply({ kind: "create_stash_note", row, bundleId: randomUUID(), sectionId, parentRowId, afterRowId: null });
    }
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document: edited });
    const before = await saved();
    const page = await open("owner", "&panel=stash");
    const box = (id: string) => page.locator('[data-done="' + id + '"]');
    const item = (id: string) => page.locator('[data-sitem="' + id + '"]');
    const hide = page.locator("[data-hidedone]");
    const ids = () => page.locator("[data-sitem]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-sitem")));
    const checklist = async (id: string) => {
      const row = (await saved()).document.stash?.flatMap(bundle => bundle.rows).find(row => row.id === id);
      return row?.type === "narration" ? row.stashChecklist : undefined;
    };
    const complete = async (id: string, checked: boolean, revision: number) => {
      await box(id).click();
      await expect.poll(() => checklist(id)).toMatchObject({ completed: checked, manualRevision: revision });
      await page.locator('#next-frame[data-save="saved"]').waitFor();
      if (!checked || !(await hide.isChecked())) await expect.poll(() => box(id).isChecked()).toBe(checked);
    };
    expect(await box(parent.id).getAttribute("data-z44-unwired")).toBeNull();
    expect(await hide.getAttribute("data-z44-unwired")).toBeNull();
    expect(await box(parent.id).isEnabled()).toBe(true);
    expect(await hide.isEnabled()).toBe(true);
    expect(await hide.isChecked()).toBe(false);
    const initialIds = await ids(), breakdown = await page.locator("[data-breakdown]").innerText();
    const initialChildChecklist = await checklist(child.id);
    expect(initialChildChecklist).toEqual({ completed: false, manualRevision: 0 });
    await complete(parent.id, true, 1);
    expect(await checklist(child.id)).toEqual(initialChildChecklist);
    const beforeFilter = await saved();
    await hide.click();
    await expect.poll(() => hide.isChecked()).toBe(true);
    expect(await ids()).toEqual(initialIds); // unfinished child keeps the parent
    expect(await saved()).toEqual(beforeFilter);
    await complete(child.id, true, 1);
    await item(parent.id).waitFor({ state: "detached" });
    await item(child.id).waitFor({ state: "detached" });
    expect(await ids()).toEqual([loose.id]);
    expect(await page.locator("[data-breakdown]").innerText()).toBe(breakdown);
    expect((await saved()).document.stashOutline).toEqual(before.document.stashOutline);
    await page.locator("[data-undo]").click();
    await item(child.id).waitFor();
    await expect.poll(() => checklist(child.id)).toEqual(initialChildChecklist);
    expect(await checklist(parent.id)).toMatchObject({ completed: true, manualRevision: 1 });
    expect(await ids()).toEqual(initialIds);
    await complete(loose.id, true, 1);
    await item(loose.id).waitFor({ state: "detached" });
    const persisted = await saved();
    await reloadStashSection(page, sectionId, errors);
    expect(await hide.isChecked()).toBe(true);
    expect(await ids()).toEqual(initialIds.filter(id => id !== loose.id));
    expect(await saved()).toEqual(persisted);
    await hide.click();
    await item(loose.id).waitFor();
    expect(await box(loose.id).isChecked()).toBe(true);
    await complete(loose.id, false, 2);
    expect(await ids()).toEqual(initialIds);
    expect((await saved()).document.activeDraft).toEqual(before.document.activeDraft);
    const viewer = await open("viewer", "&panel=stash");
    expect(await viewer.locator("[data-done]").count()).toBe(0);
    const beforeRefusal = await saved();
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const denied = await h.request("/authoring/command", "viewer", {
      method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": lease },
      body: JSON.stringify({ document: beforeRefusal.document,
        command: { kind: "set_stash_completion", rowId: loose.id, completed: true } }),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
    expect(await saved()).toEqual(beforeRefusal);
  });
}, 90_000);

it("#2269 standalone logged clip completion preserves the clip identity and source", async () => {
  const f = await researchRangeFixture({ signedIn: true });
  const browser = await launchShared().catch(async error => { await f.stop(); throw error; });
  try {
    const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
    await context.addCookies([{ name: "qa_account", value: f.host.cookies.owner!.slice(11),
      url: f.host.origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(f.host.origin + "/next/?project=" + f.host.projectId + "&panel=stash");
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await page.locator("[data-addnotemenu]").click();
    await page.locator("[data-addclip]").click();
    await page.locator("[data-picker] [data-lib]").first().click();
    await page.locator("[data-picker]").waitFor({ state: "detached" });
    const outline = async () => (await f.head()).document.stashOutline ?? [];
    await expect.poll(async () => (await outline()).some(entry => entry.kind === "clip")).toBe(true);
    const clip = (await outline()).find(entry => entry.kind === "clip")!;
    const row = async () => (await f.head()).document.stash?.flatMap(bundle => bundle.rows).find(row => row.id === clip.rowId);
    const original = await row(), originalOutline = await outline();
    expect(original).toMatchObject({ type: "visual_only", researchClip: { clipId: loggedRange.id } });
    const box = page.locator('[data-done="' + clip.rowId + '"]');
    const hide = page.locator("[data-hidedone]");
    expect(await box.getAttribute("data-z44-unwired")).toBeNull();
    expect(await box.isEnabled()).toBe(true);
    await box.click();
    await expect.poll(row).toMatchObject({ ...original, stashChecklist: { completed: true, manualRevision: 1 } });
    await expect.poll(() => box.isChecked()).toBe(true);
    await hide.click();
    await box.waitFor({ state: "detached" });
    expect(await outline()).toEqual(originalOutline);
    await hide.click();
    await box.waitFor();
    expect(await box.isChecked()).toBe(true);
    await page.locator("[data-undo]").click();
    await expect.poll(row).toEqual(original);
    await expect.poll(() => box.isChecked()).toBe(false);
    expect(await outline()).toEqual(originalOutline);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await f.stop();
  }
}, 90_000);

// #2581: preserve only the refusing writer's changed members, without replay.
it.each(["same row", "different row", "group", "stale before typing", "late refusal"] as const)("#2581 recovers refused Stash words after reload (%s)", async scenario => {
  await studio(["Owner row", "Editor row", "Second member", "Unchanged member", "Script stays"], async ({ h, rows, open }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const start = await saved();
    const note = narration("Note with footage"), clip = researchStashFixture(false).clip;
    const group = scenario === "group";
    const same = scenario === "same row";
    const late = scenario === "late refusal";
    let model = start.document;
    const commands: Parameters<typeof applyRowEditV2>[2][] = [
      { kind: "stash_rows", rowIds: [rows[0]!], bundleId: randomUUID() },
      group
        ? { kind: "stash_group_rows", rowIds: rows.slice(1, 4), bundleId: randomUUID(), groupId: randomUUID(),
          sectionId: null, parentRowId: null, afterRowId: rows[0]! }
        : { kind: "stash_rows", rowIds: [rows[1]!], bundleId: randomUUID() },
      { kind: "create_stash_note", row: { ...note, attachedFootage: { clip } }, bundleId: randomUUID(),
        sectionId: null, parentRowId: null, afterRowId: null },
    ];
    for (const command of commands) {
      const result = applyRowEditV2(model, model.rowEditRevision ?? 0, command);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      model = result.document;
    }
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document: model });
    const before = (await saved()).document;
    let peerRevision = -1;
    const a = await open("owner", "&panel=stash");
    const b = await open("editor", "&panel=stash", async page => {
      // Playwright routing disables HTTP caching for the page. Only the
      // deliberate late-command race needs it; ordinary reloads should not
      // carry this unrelated fixture overhead.
      if (late) await interceptable(page);
      page.on("websocket", socket => {
        if (new URL(socket.url()).pathname !== `/authoring/projects/${h.projectId}/collaboration`) return;
        socket.on("framereceived", ({ payload }) => {
          const message = typeof payload === "string" ? null : decodeMessage(payload);
          if (message?.type === "status" && message.body.status.materialization === "current")
            peerRevision = Math.max(peerRevision, message.body.status.documentRevision);
        });
      });
    });
    b.on("dialog", dialog => { void dialog.accept(); });
    const editor = (page: Page) => page.locator("dialog.stash-row-editor");
    const openRow = async (page: Page, id: string) => {
      await page.locator(`[data-cmt-stash] [data-open="${id}"]`).click();
      await editor(page).locator("[data-narration-editor]").first().waitFor();
    };
    const type = async (page: Page, index: number, suffix: string, staged = true) => {
      const input = editor(page).locator("[data-narration-editor]").nth(index);
      // Leaving the first member refreshes the detached group's projection
      // and replaces all narration DOM nodes. Let that redraw finish before
      // positioning the caret in the next member, not after pressing End.
      if (index > 0) {
        const previous = await input.elementHandle();
        await input.focus();
        await previous.waitForElementState("hidden");
      }
      const original = await input.textContent();
      await input.press("End");
      await expect.poll(() => input.evaluate(el => {
        const selection = el.ownerDocument.getSelection();
        if (el.ownerDocument.activeElement !== el || !selection?.isCollapsed ||
            !el.contains(selection.anchorNode)) return null;
        const range = el.ownerDocument.createRange();
        range.selectNodeContents(el);
        range.setEnd(selection.anchorNode!, selection.anchorOffset);
        return range.toString().length;
      })).toBe(original!.length);
      await editor(page).locator(".stash-row-editor__status").evaluate(el => { el.textContent = ""; });
      await page.keyboard.insertText(suffix);
      await expect.poll(() => input.textContent()).toBe(original + suffix);
      await expect.poll(() => editor(page).locator(".stash-row-editor__status").textContent())
        .toContain(staged ? "staged. Save to keep the changes." : "Reopen them before continuing.");
    };
    const firstId = rows[0]!, secondId = same ? firstId : rows[1]!;
    await openRow(a, firstId);
    await openRow(b, secondId);
    await type(a, 0, " LANTERN");
    const stageLate = scenario === "stale before typing";
    if (!stageLate) await type(b, 0, " HARBOUR");
    if (group) await type(b, 1, " SECOND-HARBOUR");
    // Hold the detached transform, not the writer's actual commit. The other
    // writer wins after B passed its local Save guard.
    const held = late ? await actAndHold(b, "command", "the saved-row transform", () =>
      editor(b).locator(".stash-row-editor__save").click()) : null;
    await editor(a).locator(".stash-row-editor__save").click();
    await editor(a).waitFor({ state: "detached" });
    const savedRow = (doc: ScriptDocumentV2, id: string) => doc.stash?.flatMap(bundle => bundle.rows).find(row => row.id === id);
    await expect.poll(async () => savedRow((await saved()).document, firstId)).toMatchObject({ id: firstId, text: "Owner row LANTERN" });
    const winner = await saved();
    expect(winner.document.stashGroups).toEqual(before.stashGroups);
    expect(winner.document.stashOutline).toEqual(before.stashOutline);
    expect(winner.document.stashSections).toEqual(before.stashSections);
    expect(winner.document.activeDraft).toEqual(before.activeDraft);
    expect(savedRow(winner.document, note.id)).toEqual(savedRow(before, note.id));
    expect(winner.document.stash?.map(bundle => [bundle.id, bundle.rows.map(row => row.id)]))
      .toEqual(before.stash?.map(bundle => [bundle.id, bundle.rows.map(row => row.id)]));
    // Wait for the real peer status, not for the deferred Stash DOM redraw.
    await expect.poll(() => peerRevision, { timeout: 10_000 }).toBeGreaterThanOrEqual(winner.revision);
    if (stageLate) await type(b, 0, " HARBOUR", false);
    const pending = (same ? "Owner row" : "Editor row") + " HARBOUR" + (group ? "\nSecond member SECOND-HARBOUR" : "");
    expect(await editor(b).locator("[data-narration-editor]").first().textContent()).toContain("HARBOUR");
    const refuse = async () => {
      // Require a new guard execution, not the status from the first click.
      await editor(b).locator(".stash-row-editor__status").evaluate(el => { el.textContent = ""; });
      await editor(b).locator(".stash-row-editor__save").click();
      await expect.poll(() => editor(b).locator(".stash-row-editor__status").textContent())
        .toBe("The saved rows changed while you were editing. Reopen them before saving.");
    };
    if (held) {
      await held.continue();
      // The only held command is released. Remove the test-only route before
      // awaiting the refusal, so subsequent reloads use ordinary networking.
      await b.unrouteAll({ behavior: "wait" });
      await expect.poll(() => editor(b).locator(".stash-row-editor__status").textContent())
        .toBe("The saved rows were not changed. Review the save status and try again.");
    } else await refuse();
    if (group) await refuse(); // same open session must not duplicate a version
    let reloadCount = 0;
    const navigationEvents: string[] = [];
    const recordNavigation = (event: string) => {
      navigationEvents.push(event);
      if (navigationEvents.length > 40) navigationEvents.shift();
    };
    b.on("response", response => {
      const path = new URL(response.url()).pathname;
      if (path.startsWith("/authoring/") || response.request().isNavigationRequest())
        recordNavigation(`${response.status()} ${path}`);
    });
    b.on("requestfailed", request => recordNavigation(`failed ${new URL(request.url()).pathname}: ${request.failure()?.errorText}`));
    b.on("pageerror", error => recordNavigation(`pageerror: ${error.message}`));
    const reload = async () => {
      reloadCount++;
      navigationEvents.length = 0;
      const started = Date.now();
      try {
        const response = await b.reload({ waitUntil: "commit" });
        expect(response?.status()).toBe(200);
        await b.locator('#next-frame[data-state="ready"]').waitFor();
      } catch (error) {
        const frameState = await b.locator("#next-frame").getAttribute("data-state", { timeout: 500 }).catch(() => null);
        const strip = await b.locator("#next-status").textContent({ timeout: 500 }).catch(() => null);
        console.error("#2581 reload diagnostic", { scenario, reloadCount, elapsedMs: Date.now() - started,
          frameState, strip, navigationEvents });
        throw error;
      }
    };
    const status = (page: Page) => page.locator("#next-status").textContent();
    const offered = "Input not applied; copy your pending text here: ";
    // A positive, same-scope marker proves asynchronous recovery loading
    // completed before testing that no other scope/draft words were shown.
    const seedScope = async (projectId: string, actorId: string, documentId: string, text: string) => {
      await b.evaluate(scope => new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("vera-authoring-waiting-edits");
        request.onerror = () => reject(new Error(request.error?.message ?? "Could not open waiting edits database"));
        request.onsuccess = () => {
          const db = request.result, tx = db.transaction("edits", "readwrite");
          tx.objectStore("edits").put({ projectId: scope.projectId, actorId: scope.actorId, documentId: scope.documentId,
            id: crypto.randomUUID(), stamp: crypto.randomUUID(), refused: true, copyOnly: true, counted: true, items: [{ text: scope.text }] });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => { db.close(); reject(new Error(tx.error?.message ?? "Waiting edits transaction aborted")); };
        };
      }), { projectId, actorId, documentId, text });
    };
    // No wait for IDB or for the status strip before the first reload.
    await reload();
    for (let visit = 0; visit < 2; visit++) {
      await expect.poll(() => status(b)).toBe(offered + pending);
      expect(await status(a)).not.toContain("HARBOUR");
      const actual = (await saved()).document;
      expect(actual.stash).toEqual(winner.document.stash);
      expect(actual.stashGroups).toEqual(winner.document.stashGroups);
      expect(actual.stashOutline).toEqual(winner.document.stashOutline);
      expect(actual.stashSections).toEqual(winner.document.stashSections);
      expect(actual.activeDraft).toEqual(winner.document.activeDraft);
      if (visit === 0) await reload();
    }
    if (group) {
      // Reuse the same browser storage, with a different real synthetic actor.
      const signIn = async (who: string) => {
        await b.context().addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
          url: h.origin, httpOnly: true, sameSite: "Strict" }]);
        await reload();
      };
      const ownerMarker = "OWNER-SCOPE-2581";
      await seedScope(h.projectId, h.actors.owner!.principalId, winner.document.id, ownerMarker);
      await signIn("owner");
      await expect.poll(() => status(b)).toBe(offered + ownerMarker);
      await signIn("editor");
      await expect.poll(() => status(b)).toBe(offered + pending);

      // Scope the actual persisted refusal to the original script, not just
      // its project. Like #2503, seed a foreign script's copy-only record in
      // the same account/project namespace; it must never join these words.
      const actorId = h.actors.editor!.principalId, documentId = winner.document.id;
      const records = await b.evaluate(({ projectId, actorId, documentId }) => new Promise<unknown[]>((resolve, reject) => {
        const request = indexedDB.open("vera-authoring-waiting-edits");
        request.onerror = () => reject(new Error(request.error?.message ?? "Could not open waiting edits database"));
        request.onsuccess = () => {
          const db = request.result, tx = db.transaction("edits", "readwrite"), store = tx.objectStore("edits");
          const read = store.getAll(IDBKeyRange.bound([projectId, actorId], [projectId, actorId, []]));
          read.onsuccess = () => store.put({ projectId, actorId, documentId: crypto.randomUUID(), id: crypto.randomUUID(),
            stamp: crypto.randomUUID(), refused: true, copyOnly: true, counted: true, items: [{ text: "OTHER-SCRIPT-2581" }] });
          tx.oncomplete = () => {
            db.close();
            const records: unknown[] = read.result;
            resolve(records.filter(record => typeof record === "object" && record !== null &&
              "documentId" in record && record.documentId === documentId));
          };
          tx.onabort = () => { db.close(); reject(new Error(tx.error?.message ?? "Waiting edits transaction aborted")); };
        };
      }), { projectId: h.projectId, actorId, documentId });
      expect(records).toEqual([expect.objectContaining({ projectId: h.projectId, actorId, documentId,
        refused: true, copyOnly: true, items: [{ text: pending }] })]);
      await reload();
      await expect.poll(() => status(b)).toBe(offered + pending);

      // Navigate the same signed-in browser (and the same storage) to a
      // different real project, then return to the originating script.
      const otherProject = randomUUID(), originalUrl = b.url();
      const otherDocument = { ...h.document, id: randomUUID(), projectId: otherProject, title: "Other script 2581" };
      await h.documents.createProject(h.actors.owner!, { projectId: otherProject, title: otherDocument.title,
        clientRequestId: randomUUID(), document: otherDocument });
      await h.auth.changeMembership(otherProject, h.actors.owner!, actorId, "editor");
      const projectMarker = "OTHER-PROJECT-2581";
      await seedScope(otherProject, actorId, otherDocument.id, projectMarker);
      await b.goto(`${h.origin}/next/?project=${otherProject}&panel=stash`);
      await b.locator('#next-frame[data-state="ready"]').waitFor();
      await expect.poll(() => status(b)).toBe(offered + projectMarker);
      await b.goto(originalUrl);
      await b.locator('#next-frame[data-state="ready"]').waitFor();
      await expect.poll(() => status(b)).toBe(offered + pending);
    }
    await b.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: h.origin });
    const copySuffix = async (words: string) => {
      await b.locator("#next-status").evaluate((strip, words) => {
        const text = strip.lastChild!, end = text.textContent!.length;
        document.getSelection()!.setBaseAndExtent(text, end - words.length, text, end);
      }, words);
      await b.keyboard.press("Control+c");
      await expect.poll(() => b.evaluate(() => navigator.clipboard.readText())).toBe(words);
    };
    await copySuffix("HARBOUR");
    expect(await status(b)).toBe(offered + pending);
    await copySuffix(pending);
    await expect.poll(() => status(b)).not.toContain("HARBOUR");
    const clearedMarker = "CLEARED-SCOPE-2581";
    await seedScope(h.projectId, h.actors.editor!.principalId, winner.document.id, clearedMarker);
    await reload();
    await expect.poll(() => status(b)).toBe(offered + clearedMarker);
    await copySuffix(clearedMarker);
    await expect.poll(() => status(b)).not.toContain(clearedMarker);
    // Explicit Cancel after stale input but before Save creates no refused record.
    await openRow(b, secondId);
    await openRow(a, firstId);
    await type(a, 0, " SECOND-WINNER");
    await editor(a).locator(".stash-row-editor__save").click();
    await editor(a).waitFor({ state: "detached" });
    await expect.poll(async () => savedRow((await saved()).document, firstId)).toMatchObject({ id: firstId, text: "Owner row LANTERN SECOND-WINNER" });
    const afterCancelPeer = await saved();
    await expect.poll(() => peerRevision, { timeout: 10_000 }).toBeGreaterThanOrEqual(afterCancelPeer.revision);
    await type(b, 0, " CANCELLED-2581", false);
    await editor(b).getByRole("button", { name: "Cancel", exact: true }).click();
    await editor(b).waitFor({ state: "detached" });
    const cancelMarker = "CANCEL-SCOPE-2581";
    await seedScope(h.projectId, h.actors.editor!.principalId, winner.document.id, cancelMarker);
    await reload();
    await expect.poll(() => status(b)).toBe(offered + cancelMarker);
    expect((await saved()).document).toEqual(afterCancelPeer.document);
  });
}, 90_000);
