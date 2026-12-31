import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { BROWSER_COLLABORATION_PROTOCOL, BROWSER_TICKET_PREFIX } from "@vera/project-collaboration";
import { chromium, type Browser, type Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { actAndHold, interceptable } from "./next-live-studio.js";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { placePreparedRowAudioV2 } from "../src/authoring.js";
import { captureResearchStashItemV2 } from "@vera/contracts/authoring-v2";

import { shareChromium, type ContextBrowser } from "./shared-chromium.js";

const launchShared = shareChromium();

type Fixture = Awaited<ReturnType<typeof accountFixture>>;

async function editorPage(browser: ContextBrowser, h: Fixture, who: string, beforeLoad?: (page: Page) => Promise<void>): Promise<Page> {
  const context = await browser.newContext();
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
    url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  await context.addInitScript(() => {
    const NativeSocket = window.WebSocket;
    window.WebSocket = class extends NativeSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        window.addEventListener("test-network-disconnect", () => { this.close(); }, { once: true });
      }
    };
  });
  const page = await context.newPage();
  await beforeLoad?.(page);
  await page.goto(h.origin + `/classic?project=${h.projectId}`);
  await expect.poll(() => page.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
  await page.locator("[data-narration-editor]").first().waitFor();
  return page;
}

function firstNarration(page: Page) {
  return page.locator("[data-narration-editor]").first();
}

async function setOffsets(page: Page, anchor: number, focus = anchor, insertText?: string) {
  // A saved head can be visible before Chromium can focus the newly mounted
  // editor (for example immediately after Stash Redo). Locator.evaluate does
  // not wait for an actionable editing surface. Wait for native editability
  // and selection in the same task as insertion, without retrying an edit.
  const result = await page.waitForFunction((offsets) => {
    const root = document.querySelector<HTMLElement>("[data-narration-editor]");
    if (!root?.isContentEditable || root.closest("[inert]")) return false;
    root.focus();
    if (document.activeElement !== root) return false;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const point = (offset: number) => {
      walker.currentNode = root;
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        if (offset <= node.length) return [node, offset] as const;
        offset -= node.length;
      }
      return null;
    };
    const aPoint = point(offsets.anchor);
    const bPoint = point(offsets.focus);
    if (!aPoint || !bPoint) return { error: "Selection is outside the fixture row" };
    const [a, start] = aPoint;
    const [b, end] = bPoint;
    document.getSelection()!.setBaseAndExtent(a, start, b, end);
    // Keep fixture placement and this native input in one browser task, so
    // an unrelated projection refresh cannot intervene in the test setup.
    if (offsets.insertText !== undefined) {
      if (!document.queryCommandEnabled("insertText")) return false;
      if (!document.execCommand("insertText", false, offsets.insertText)) {
        return { error: "Chromium could not insert edit at the fixture selection" };
      }
    }
    return { error: null };
  }, { anchor, focus, insertText }, { timeout: 15_000 });
  try {
    expect(await result.jsonValue()).toEqual({ error: null });
  } finally {
    await result.dispose();
  }
}

async function offsets(page: Page) {
  return firstNarration(page).evaluate((root) => {
    const selection = document.getSelection()!;
    if (document.activeElement !== root || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return null;
    const offset = (node: Node, length: number) => {
      const range = document.createRange();
      range.selectNodeContents(root);
      range.setEnd(node, length);
      return range.toString().length;
    };
    return [offset(selection.anchorNode!, selection.anchorOffset), offset(selection.focusNode!, selection.focusOffset)];
  });
}

async function insertOnPeerUpdate(page: Page, peerText: string, inserted: string) {
  // A synchronous browser input on receipt exercises the window before
  // the app's queued repaint, without delaying or replacing the socket.
  await page.evaluate(`import('/app.js').then(({ currentLiveAuthoring }) => {
    const binding = currentLiveAuthoring();
    const stop = binding.subscribe(() => {
      if (binding.read().document.activeDraft.blocks[0].text !== ${JSON.stringify(peerText)}) return;
      stop();
      const root = document.querySelector('[data-narration-editor]');
      if (document.activeElement !== root) throw new Error('Editor lost focus');
      document.execCommand('insertText', false, ${JSON.stringify(inserted)});
    });
  })`);
}

it("#826 accepts a second live edit before a peer's update has painted", async () => {
  const h = await accountFixture();
  let ownerBrowser: Browser | undefined;
  let editorBrowser: Browser | undefined;
  try {
    // Separate Chromium processes keep both native editing surfaces focused.
    ownerBrowser = await chromium.launch();
    editorBrowser = await chromium.launch();
    const owner = await editorPage(ownerBrowser, h, "owner");
    const editor = await editorPage(editorBrowser, h, "editor");
    const original = await firstNarration(owner).innerText();
    await setOffsets(editor, original.length);
    await editor.keyboard.insertText(" Editor");
    await expect.poll(() => firstNarration(owner).innerText()).toBe(original + " Editor");

    await insertOnPeerUpdate(editor, "Owner " + original + " Editor", "!");
    await setOffsets(owner, 0, 0, "Owner ");
    const combined = "Owner " + original + " Editor!";
    await expect.poll(() => firstNarration(editor).innerText()).toBe(combined);
    await expect.poll(() => offsets(editor)).toEqual([combined.length, combined.length]);
    await expect.poll(() => firstNarration(owner).innerText()).toBe(combined);
    await owner.keyboard.insertText("next ");
    const final = "Owner next " + original + " Editor!";
    await expect.poll(() => firstNarration(editor).innerText()).toBe(final);
    await expect.poll(() => offsets(editor)).toEqual([final.length, final.length]);
    expect(await editor.locator("#discard-edit").isHidden()).toBe(true);

    await setOffsets(editor, final.length, final.indexOf("Editor"));
    await setOffsets(owner, 0, 0, "Start ");
    await expect.poll(() => offsets(editor)).toEqual([final.length + 6, final.indexOf("Editor") + 6]);
    const beforeRepeat = "Start " + final;
    const repeatAt = beforeRepeat.indexOf("hello") + 2;
    await setOffsets(editor, repeatAt + 1);
    await insertOnPeerUpdate(editor, beforeRepeat.slice(0, repeatAt) + "l" + beforeRepeat.slice(repeatAt), "?");
    await setOffsets(owner, repeatAt, repeatAt, "l");
    const repeated = beforeRepeat.slice(0, repeatAt) + "ll?" + beforeRepeat.slice(repeatAt + 1);
    for (const page of [owner, editor]) await expect.poll(() => firstNarration(page).innerText()).toBe(repeated);
    await expect.poll(() => offsets(editor)).toEqual([repeatAt + 3, repeatAt + 3]);
    await expect.poll(async () => (await h.documents.getDocument(h.projectId, h.actors.owner!))
      .document.activeDraft.blocks[0], { timeout: 15_000 }).toMatchObject({ text: repeated });
  } finally {
    await Promise.all([ownerBrowser?.close(), editorBrowser?.close()]);
    await h.stop();
  }
}, 60_000);

it("#826 keeps a Chromium IME composition alive across accepted same-row edits", async () => {
  const h = await accountFixture();
  let ownerBrowser: Browser | undefined;
  let editorBrowser: Browser | undefined;
  try {
    ownerBrowser = await chromium.launch();
    editorBrowser = await chromium.launch();
    const owner = await editorPage(ownerBrowser, h, "owner");
    const editor = await editorPage(editorBrowser, h, "editor");
    const original = await firstNarration(owner).innerText();
    const start = 2;
    const end = start;
    await setOffsets(editor, start);
    const cdp = await editor.context().newCDPSession(editor);
    const mounted = await firstNarration(editor).elementHandle();
    await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
    await expect.poll(() => firstNarration(editor).innerText()).toBe(original.slice(0, start) + "に" + original.slice(end));

    await setOffsets(owner, 0);
    await owner.keyboard.insertText("Owner ");
    await setOffsets(owner, "Owner ".length + original.length);
    await owner.keyboard.insertText(" suffix");
    await expect.poll(() => owner.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
    await expect.poll(() => editor.evaluate<string>(`import('/app.js').then(app =>
      app.currentLiveAuthoring().read().document.activeDraft.blocks[0].text)`)).toBe("Owner " + original + " suffix");
    expect(await mounted.evaluate((node) => node.isConnected && document.activeElement === node)).toBe(true);
    expect(await firstNarration(editor).innerText()).toBe(original.slice(0, start) + "に" + original.slice(end));

    await cdp.send("Input.insertText", { text: "日本" });
    const before = "Owner " + original.slice(0, start) + "日本";
    const expected = before + original.slice(end) + " suffix";
    await expect.poll(() => firstNarration(editor).innerText()).toBe(expected);
    await expect.poll(() => offsets(editor)).toEqual([before.length, before.length]);
    await expect.poll(() => firstNarration(owner).innerText()).toBe(expected);
    await editor.keyboard.insertText("!");
    await expect.poll(() => firstNarration(owner).innerText()).toBe(before + "!" + original.slice(end) + " suffix");
    await editor.locator("#undo").click();
    await expect.poll(() => firstNarration(owner).innerText()).toBe(expected);
    await editor.locator("#undo").click();
    const beforeOverlap = "Owner " + original + " suffix";
    for (const page of [owner, editor]) {
      await expect.poll(() => firstNarration(page).innerText()).toBe(beforeOverlap);
      await expect.poll(() => page.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
    }

    // An insertion inside a peer's removed range has no surviving basis.
    const overlapAt = "Owner ".length + start;
    const composingDraft = beforeOverlap.slice(0, overlapAt) + "に" + beforeOverlap.slice(overlapAt);
    await setOffsets(editor, overlapAt);
    await expect.poll(() => offsets(editor)).toEqual([overlapAt, overlapAt]);
    const overlapEditor = await firstNarration(editor).elementHandle();
    await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
    await expect.poll(() => firstNarration(editor).innerText()).toBe(composingDraft);
    // No characters from the old row can survive this peer replacement.
    await firstNarration(owner).fill("ZZZ");
    await expect.poll(() => editor.evaluate<string>(`import('/app.js').then(app =>
      app.currentLiveAuthoring().read().document.activeDraft.blocks[0].text)`)).toBe("ZZZ");
    expect(await overlapEditor.evaluate((node) => node.isConnected && document.activeElement === node)).toBe(true);
    expect(await firstNarration(editor).innerText()).toBe(composingDraft);
    await cdp.send("Input.insertText", { text: "日本" });
    await expect.poll(() => editor.locator("#save-status").innerText()).toBe(
      "The script changed while you were typing. Your unsaved text is still here; copy it or discard it to continue.");
    expect(await firstNarration(editor).innerText()).toBe(expected);
    expect(await firstNarration(owner).innerText()).toBe("ZZZ");

    // A later accepted peer edit requests a forced redraw while refusal is
    // active, even though the local draft must stay available for copying.
    await expect.poll(() => editor.locator("#discard-edit").isEnabled()).toBe(true);
    const latestPeerText = "ZZZ peer";
    await firstNarration(owner).fill(latestPeerText);
    await firstNarration(owner).blur();
    await expect.poll(() => owner.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
    await expect.poll(() => editor.evaluate<string>(`import('/app.js').then(app =>
      app.currentLiveAuthoring().read().document.activeDraft.blocks[0].text)`)).toBe(latestPeerText);
    // The observed peer update queued scheduleRender's zero-delay task before
    // this browser task; let it run before inspecting the mounted draft.
    await editor.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    expect(await firstNarration(editor).innerText(), "refused draft survives forced peer redraw").toBe(expected);

    // #872/#911: the refused draft must be selectable through actual browser input.
    await editor.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: h.origin });
    await editor.bringToFront();
    const refused = firstNarration(editor);
    await refused.click();
    await editor.keyboard.press("ControlOrMeta+a");
    await expect.poll(() => refused.evaluate((root) => {
      const selection = document.getSelection();
      return Boolean(selection && !selection.isCollapsed &&
        root.contains(selection.anchorNode) && root.contains(selection.focusNode));
    })).toBe(true);
    expect(await editor.evaluate(() => document.getSelection()!.toString())).toBe(expected);
    await editor.keyboard.press("ControlOrMeta+c");
    await expect.poll(() => editor.evaluate(() => navigator.clipboard.readText())).toBe(expected);
    await expect.poll(() => editor.locator("#discard-edit").isEnabled()).toBe(true);
    editor.once("dialog", (dialog) => dialog.accept());
    await editor.locator("#discard-edit").click();
    await expect.poll(() => firstNarration(editor).innerText(), { timeout: 15_000 }).toBe(latestPeerText);
    await expect.poll(() => editor.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
    expect(await editor.locator("#discard-edit").isHidden()).toBe(true);
    expect(await firstNarration(editor).getAttribute("contenteditable")).toBe("true");
    expect((await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks[0])
      .toMatchObject({ text: latestPeerText });
  } finally {
    await Promise.all([ownerBrowser?.close(), editorBrowser?.close()]);
    await h.stop();
  }
}, 60_000);

it("#827 orders narration and Stash history and preserves peer edits and moves", async () => {
  const h = await accountFixture();
  let ownerBrowser: Browser | undefined;
  let editorBrowser: Browser | undefined;
  try {
    // Like the adjacent live editing fixtures, keep each actor's native
    // editing surface focused independently of the other actor's page.
    ownerBrowser = await chromium.launch();
    editorBrowser = await chromium.launch();
    const owner = await editorPage(ownerBrowser, h, "owner");
    const editor = await editorPage(editorBrowser, h, "editor", interceptable);
    const rows = (page: Page) => page.locator("[data-narration-editor]");
    const saved = (page: Page) => expect.poll(() => page.locator("#open-prompter").isEnabled(),
      { timeout: 15_000 }).toBe(true);
    const row = (page: Page, text: string) => page.locator("#script-rows [data-row-id]").filter({ hasText: text });
    const stash = async (page: Page, text: string) => {
      const target = row(page, text);
      await target.hover();
      await target.locator("[data-row-action-trigger]").click();
      await target.getByRole("menuitem", { name: "Stash row" }).click();
    };
    const type = async (page: Page, at: number, text: string) => {
      await setOffsets(page, at, at, text);
      await firstNarration(page).blur();
      await saved(page);
    };
    for (const [index, text] of ["Row to stash.", "Peer's movable row."].entries()) {
      await owner.getByRole("button", { name: "Add row", exact: true }).last().click();
      await expect.poll(() => rows(owner).count()).toBe(index + 2);
      await rows(owner).last().fill(text);
      await rows(owner).last().blur();
      await saved(owner);
      await expect.poll(() => rows(editor).last().innerText()).toBe(text);
    }
    const targetId = await row(editor, "Row to stash.").getAttribute("data-row-id");
    const peerId = await row(editor, "Peer's movable row.").getAttribute("data-row-id");
    const original = await firstNarration(editor).innerText();
    await type(editor, original.length, " Editor.");
    await stash(editor, "Row to stash.");
    await expect.poll(() => rows(owner).count()).toBe(2);
    await saved(owner);
    await type(owner, 0, "Peer. ");
    await stash(owner, "Peer's movable row.");
    await expect.poll(() => rows(editor).count()).toBe(1);
    await saved(editor);
    const peer = "Peer. " + original;
    const earlier = peer + " Editor.";
    const later = earlier + " Later.";
    await expect.poll(() => firstNarration(editor).innerText()).toBe(earlier);

    const verify = async (text: string, targetInDraft: boolean) => {
      const count = targetInDraft ? 2 : 1;
      for (const page of [owner, editor]) {
        await expect.poll(() => rows(page).allTextContents()).toEqual(targetInDraft ? [text, "Row to stash."] : [text]);
        await saved(page);
      }
      const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
      expect(document.activeDraft.blocks).toHaveLength(count);
      expect(document.activeDraft.blocks[0]).toMatchObject({ text });
      const stashed = document.stash?.flatMap((bundle) => bundle.rows.map(({ id }) => id));
      expect(stashed).toContain(peerId);
      if (targetInDraft) {
        expect(document.activeDraft.blocks[1]?.id).toBe(targetId);
        expect(stashed).not.toContain(targetId);
      } else expect(stashed).toContain(targetId);
    };

    // Reproduce the wrong Undo target before checking any history labels.
    await editor.locator("#undo").click();
    await verify(earlier, true);
    await editor.keyboard.press("Control+Shift+z");
    await verify(earlier, false);
    await type(editor, earlier.length, " Later.");
    expect(await editor.locator("#undo-history li").allTextContents()).toEqual([
      "Edit narration", "Stash row", "Edit narration",
    ]);

    const undo = async (label: string) => {
      await expect.poll(() => editor.locator("#undo").getAttribute("aria-label")).toBe(label);
      await editor.locator("#undo").click();
    };
    await undo("Undo Edit narration");
    await verify(earlier, false);
    await undo("Undo Stash row");
    await verify(earlier, true);
    await undo("Undo Edit narration");
    await verify(peer, true);
    await editor.keyboard.press("Control+Shift+z");
    await verify(earlier, true);
    await editor.keyboard.press("Control+Shift+z");
    await verify(earlier, false);
    await editor.keyboard.press("Control+Shift+z");
    await verify(later, false);
    await undo("Undo Edit narration");
    await verify(earlier, false);

    // Move the affected row as a peer while the editor's Undo is already in flight.
    const path = `/authoring/projects/${h.projectId}/document/extras-operations`;
    const staleResponse = editor.waitForResponse((response) =>
      response.url().endsWith(path) && response.request().method() === "POST");
    const undoing = await actAndHold(editor, "extras-operations", "the Undo", () => undo("Undo Stash row"));
    try {
      const head = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const destination = { sectionId: null, afterRowId: head.document.activeDraft.blocks[0]?.id, beforeRowId: null };
      expect(await owner.evaluate<boolean>(`import('/app.js').then(app => app.queueExtrasOperation(
        () => (${JSON.stringify({ kind: "place_stash_rows", rowIds: [targetId], destination })}),
        'Place Stash row'))`)).toBe(true);
      await saved(owner);
    } finally {
      await undoing.continue();
    }
    const refusal = await staleResponse;
    expect(refusal.status(), await refusal.text()).toBe(409);
    expect(await refusal.json()).toMatchObject({ error: "version_conflict", liveHead: "conflict" });
    await expect.poll(() => editor.locator("#save-status").innerText()).toContain("could not be applied to the current saved head");
    await expect.poll(() => rows(editor).count()).toBe(2);
    await saved(editor);
    const advanced = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const incompatibleResponse = editor.waitForResponse((response) =>
      response.url().endsWith(path) && response.request().method() === "POST");
    await undo("Undo Stash row");
    const incompatible = await incompatibleResponse;
    expect(incompatible.status(), await incompatible.text()).toBe(409);
    expect(await incompatible.json()).toMatchObject({ operationCode: "EXTRAS_HISTORY_INCOMPATIBLE" });
    await expect.poll(() => editor.locator("#save-status").innerText()).toContain("affected rows or Stash placement changed");
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(advanced);
    expect(await firstNarration(editor).innerText()).toBe(earlier);
    expect(await editor.locator("#undo").getAttribute("aria-label")).toBe("Undo Stash row");
  } finally {
    await Promise.all([ownerBrowser?.close(), editorBrowser?.close()]);
    await h.stop();
  }
}, 120_000);

// #868 covers stale/incompatible Undo; #825 covers uncertain initial Stash.
// This fixture exercises history recovery rather than duplicating those cases.
async function recoveryRow(owner: Page, editor: Page) {
  const rows = (page: Page) => page.locator("[data-narration-editor]");
  const saved = (page: Page) => expect.poll(() => page.locator("#open-prompter").isEnabled(),
    { timeout: 15_000 }).toBe(true);
  await owner.getByRole("button", { name: "Add row", exact: true }).last().click();
  await expect.poll(() => rows(owner).count()).toBe(2);
  await rows(owner).last().fill("Recovery row.");
  await rows(owner).last().blur();
  await saved(owner);
  await expect.poll(() => rows(editor).last().innerText()).toBe("Recovery row.");
  await saved(editor);
  const target = editor.locator("#script-rows [data-row-id]").filter({ hasText: "Recovery row." });
  const id = await target.getAttribute("data-row-id");
  expect(id).toBeTruthy();
  return { id, rows, saved, stash: async () => {
    await target.hover();
    await target.locator("[data-row-action-trigger]").click();
    await target.getByRole("menuitem", { name: "Stash row" }).click();
    for (const page of [owner, editor]) {
      await expect.poll(() => rows(page).count()).toBe(1);
      await saved(page);
    }
    await expect.poll(() => editor.locator("#undo").getAttribute("aria-label")).toBe("Undo Stash row");
  } };
}

it.each([false, true])("#872 settles interrupted Extras Undo after reconnect (committed: %s)", async (committed) => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const owner = await editorPage(browser, h, "owner");
    const editor = await editorPage(browser, h, "editor");
    const { id, rows, saved, stash } = await recoveryRow(owner, editor);
    const original = await firstNarration(owner).innerText();
    await stash();
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(before.document.stash?.flatMap((bundle) => bundle.rows).filter((row) => row.id === id)).toHaveLength(1);
    const path = `/authoring/projects/${h.projectId}/document/extras-operations`;
    const bodies: Array<string | null> = [];
    await editor.route(`**${path}`, async (route) => {
      const request = route.request();
      bodies.push(request.postData());
      if (bodies.length !== 1) return await route.continue();
      if (committed) {
        const response = await h.request(path, "editor", { method: "POST", body: request.postData(),
          headers: { "content-type": "application/json",
            "x-vera-write-session": request.headers()["x-vera-write-session"]! } });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ revision: before.revision + 1 });
      }
      await route.abort();
    });
    const status = editor.locator("#save-status");
    const locked = () => editor.locator("#script-rows").evaluate((el) => (el as HTMLElement).inert);
    await editor.locator("#undo").click();
    await expect.poll(() => status.innerText()).toContain("delivery is unconfirmed");
    expect(await locked()).toBe(true);
    expect(JSON.parse(bodies[0]!)).toMatchObject({ operation: { kind: "extras_history", direction: "undo" } });
    await editor.context().setOffline(true);
    await editor.evaluate(() => window.dispatchEvent(new Event("test-network-disconnect")));
    const state = () => editor.evaluate<string>("import('/app.js').then(app => app.currentLiveAuthoring().read().state)");
    await expect.poll(state).toBe("offline");
    await editor.context().setOffline(false);
    await expect.poll(state, { timeout: 15_000 }).toBe("synced");
    // Synced transport alone does not guarantee the saved basis has moved.
    // In the lost-receipt case Retry must replay across the advanced head.
    await expect.poll(() => editor.evaluate<number | null>(`import('/app.js').then(app =>
      app.acknowledgedSavedHead().head?.revision ?? null)`), { timeout: 15_000 })
      .toBe(before.revision + (committed ? 1 : 0));
    const reply = editor.waitForResponse((response) => response.url().endsWith(path) && response.request().method() === "POST")
      .catch(() => null);
    await editor.locator("#retry-save").click();
    await expect.poll(() => bodies.length, { message: "Retry must send the frozen Undo request again" }).toBe(2);
    const response = await reply;
    if (!response) throw new Error("Retry sent the Undo request but no response arrived");
    expect(response.status(), await response.text()).toBe(200);
    expect(await response.json()).toMatchObject({ revision: before.revision + 1, duplicateDelivery: committed });
    expect(bodies).toEqual([bodies[0], bodies[0]]);
    await expect.poll(locked).toBe(false);
    for (const page of [owner, editor]) {
      await expect.poll(() => rows(page).allTextContents()).toEqual([original, "Recovery row."]);
      await saved(page);
    }
    const after = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(after.revision).toBe(before.revision + 1);
    expect(after.document.activeDraft.blocks.map((row) => row.id)).toEqual([before.document.activeDraft.blocks[0]!.id, id]);
    expect(after.document.stash?.flatMap((bundle) => bundle.rows).filter((row) => row.id === id) ?? []).toHaveLength(0);
    expect(await editor.locator("#retry-save").isHidden()).toBe(true);
    expect(await editor.locator("#undo").isDisabled()).toBe(true);
    await rows(editor).last().fill("Edited after recovered Undo.");
    await rows(editor).last().blur();
    await expect.poll(() => rows(owner).last().innerText()).toBe("Edited after recovered Undo.");
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 120_000);

it.each([false, true])("#872 clears Extras history across checkpoint restore (demoted: %s)", async (demoted) => {
  const h = await accountFixture();
  let browser: ContextBrowser | undefined;
  try {
    browser = await launchShared();
    const owner = await editorPage(browser, h, "owner");
    const editor = await editorPage(browser, h, "editor");
    let ownerLease: string | undefined;
    owner.on("request", (request) => {
      const lease = request.headers()["x-vera-write-session"];
      if (lease) ownerLease = lease;
    });
    const { id, rows, saved, stash } = await recoveryRow(owner, editor);
    const checkpoint = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const checkpointId = randomUUID();
    await h.documents.createCheckpoint(h.projectId, h.actors.owner!, {
      checkpointId, clientMutationId: randomUUID(), name: "Before Stash", sourceRevision: checkpoint.revision,
    });
    await stash();
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(before.document.stash?.flatMap((bundle) => bundle.rows).filter((row) => row.id === id)).toHaveLength(1);
    const writes: string[] = [];
    editor.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/document") ||
          request.method() === "POST" && request.url().endsWith("/document/extras-operations")) writes.push(request.url());
    });
    if (demoted) {
      const change = await h.request(`/authoring/projects/${h.projectId}/members/${h.actors.editor!.principalId}`, "owner", {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "viewer" }),
      });
      expect(change.status).toBe(200);
      await expect.poll(() => editor.locator("#account-panel").innerText()).toContain("Viewer");
      await expect.poll(() => editor.locator("#undo").isHidden()).toBe(true);
    }
    await saved(owner);
    const head = await owner.evaluate<{ head: { digest: string; liveSequence: number; revision: number } | null }>(
      "import('/app.js').then(app => app.acknowledgedSavedHead())");
    expect(head.head).toMatchObject({ revision: before.revision, digest: before.digest });
    expect(ownerLease).toBeTruthy();
    const response = await h.request(`/authoring/projects/${h.projectId}/checkpoints/${checkpointId}/restore`, "owner", {
      method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": ownerLease! },
      body: JSON.stringify({ expectedRevision: before.revision, clientMutationId: randomUUID(),
        liveHead: { digest: head.head!.digest, liveSequence: head.head!.liveSequence } }),
    });
    expect(response.status, await response.text()).toBe(200);
    if (demoted) {
      // Membership changes hold the old view until the account notice is
      // acknowledged. Reopen the authoritative script as the Viewer.
      await editor.locator("#account-notice").waitFor({ state: "visible" });
      await editor.locator("#account-discard").click();
      await editor.locator("#account-notice").waitFor({ state: "hidden" });
    }
    await expect.poll(() => rows(owner).count(), { timeout: 15_000 }).toBe(2);
    // Viewers render plain narration paragraphs, not mounted narration editors.
    const restoredRows = demoted
      ? editor.locator('#script-rows .script-row[data-row-kind="narration"] .narration-text')
      : rows(editor);
    await expect.poll(() => restoredRows.count(), { timeout: 15_000 }).toBe(2);
    expect(await restoredRows.last().innerText()).toBe("Recovery row.");
    if (demoted) {
      expect(await rows(editor).count()).toBe(0);
      expect(await editor.locator('#script-rows [contenteditable="true"]').count()).toBe(0);
      expect(await editor.locator("#undo").isHidden()).toBe(true);
    } else {
      await saved(editor);
      await expect.poll(() => editor.evaluate(`import('/app.js').then(app =>
        app.acknowledgedSavedHead().head)`)).toMatchObject({ revision: before.revision + 1, digest: checkpoint.digest });
      await expect.poll(() => editor.locator("#undo").isDisabled()).toBe(true);
      expect(await editor.locator("#undo-history li").allTextContents()).toEqual(["Nothing to undo in this session"]);
    }
    await editor.keyboard.press("ControlOrMeta+z");
    if (!demoted) await saved(editor);
    const after = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(after.revision).toBe(before.revision + 1);
    expect(after.digest).toBe(checkpoint.digest);
    expect(after.document).toEqual(checkpoint.document);
    expect(writes).toEqual([]);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 120_000);

// #979: one editor's text Undo/Redo recreates the characters, which used to give the
// row's words new token IDs and made the later Redo Stash look like a peer change.
async function sameRowStash(peer: "none" | "text" | "token") {
  const peerEdit = peer !== "none";
  const h = await accountFixture();
  let browser: ContextBrowser | undefined;
  try {
    browser = await launchShared();
    const owner = await editorPage(browser, h, "owner");
    const editor = await editorPage(browser, h, "editor");
    const rows = (page: Page) => page.locator("[data-narration-editor]");
    const saved = (page: Page) => expect.poll(() => page.locator("#open-prompter").isEnabled(),
      { timeout: 15_000 }).toBe(true);
    const read = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const check = async (texts: string[]) => {
      for (const page of [owner, editor]) {
        await expect.poll(() => rows(page).allTextContents(), { timeout: 15_000 }).toEqual(texts);
        await saved(page);
      }
    };
    const undoLabel = (label: string) => expect.poll(() => editor.locator("#undo").getAttribute("aria-label")).toBe(label);
    const original = await firstNarration(editor).innerText();
    await owner.getByRole("button", { name: "Add row", exact: true }).last().click();
    await expect.poll(() => rows(owner).count()).toBe(2);
    await rows(owner).last().fill("Independent row.");
    await rows(owner).last().blur();
    await check([original, "Independent row."]);
    const text = original + " Auditword.";
    await setOffsets(editor, original.length, original.length, " Auditword.");
    await firstNarration(editor).blur();
    await check([text, "Independent row."]);
    const typed = (await read()).document.activeDraft.blocks[0]!;
    const target = editor.locator(`#script-rows [data-row-id="${typed.id}"]`);
    await target.hover();
    await target.locator("[data-row-action-trigger]").click();
    await target.getByRole("menuitem", { name: "Stash row" }).click();
    await check(["Independent row."]);
    await undoLabel("Undo Stash row");
    await editor.locator("#undo").click();
    await check([text, "Independent row."]);
    await undoLabel("Undo Edit narration");
    await editor.locator("#undo").click();
    await check([original, "Independent row."]);
    await editor.keyboard.press("Control+Shift+z");
    await check([text, "Independent row."]);
    const redone = (await read()).document.activeDraft.blocks[0]!;
    if (!("tokens" in typed) || !("tokens" in redone)) throw new Error("Expected a narration row");
    expect(redone.tokens).toEqual(typed.tokens);
    const headBefore = (await read()).revision;
    if (peer === "text") {
      await setOffsets(owner, text.length, text.length, " Peer.");
      await firstNarration(owner).blur();
      await check([text + " Peer.", "Independent row."]);
    } else if (peer === "token") {
      // Only the ID of the last word changes, never its text or position.
      const peerId = randomUUID();
      const lastId = (page: Page) => page.evaluate(`import('/app.js').then(app => {
        const tokens = app.currentLiveAuthoring().read().document.activeDraft.blocks[0].tokens;
        return tokens[tokens.length - 1].id;
      })`);
      expect(await owner.evaluate(`import('/app.js').then(app => {
        const binding = app.currentLiveAuthoring();
        const basis = binding.read().document;
        const next = structuredClone(basis);
        next.activeDraft.blocks[0].tokens.at(-1).id = ${JSON.stringify(peerId)};
        return binding.change(basis, next, { label: "Fixture token edit" });
      })`)).toBe(true);
      await expect.poll(() => lastId(editor), { timeout: 15_000 }).toBe(peerId);
      await check([text, "Independent row."]);
      expect((await read()).document.activeDraft.blocks[0]).toMatchObject({ text });
    }
    const headPeer = (await read()).revision;
    expect(headPeer).toBeGreaterThanOrEqual(headBefore);
    const path = `/authoring/projects/${h.projectId}/document/extras-operations`;
    const reply = editor.waitForResponse((response) =>
      response.url().endsWith(path) && response.request().method() === "POST", { timeout: 15_000 });
    await editor.keyboard.press("Control+Shift+z");
    const response = await reply;
    if (peerEdit) {
      expect(response.status(), await response.text()).toBe(409);
      expect(await response.json()).toMatchObject({ operationCode: "EXTRAS_HISTORY_INCOMPATIBLE" });
      expect((await read()).document.stash?.flatMap((bundle) => bundle.rows).map(({ id }) => id) ?? [])
        .not.toContain(typed.id);
      expect((await read()).revision).toBe(headPeer);
    } else {
      expect(response.status(), await response.text()).toBe(200);
      await check(["Independent row."]);
      expect((await read()).document.stash?.flatMap((bundle) => bundle.rows).map(({ id }) => id))
        .toContain(typed.id);
    }
  } finally {
    await browser?.close();
    await h.stop();
  }
}

it("#979 redoes a Stash after undoing and redoing text in the same row", async () => {
  await sameRowStash("none");
}, 120_000);

it("#979 still refuses a redone Stash after a peer edits the same row", async () => {
  await sameRowStash("text");
}, 120_000);

it("#979 still refuses a redone Stash after a peer changes only a word's token ID", async () => {
  await sameRowStash("token");
}, 120_000);

it("merges offline and disjoint editor changes and refuses a stale structural command", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    const seed = structuredClone(h.document);
    const firstRow = seed.activeDraft.blocks[0];
    const base = firstRow?.type === "narration" ? firstRow.primaryVisualSequence?.slots[0] : undefined;
    if (base?.kind !== "content") throw new Error("Expected the fixture’s base card");
    base.payload = { kind: "on_camera", presenterChoiceId: null, framing: "wide" };
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: seed,
    });
    browser = await chromium.launch();
    const owner = await editorPage(browser, h, "owner");
    const editor = await editorPage(browser, h, "editor", interceptable);
    const first = (page: Page) => page.locator("[data-narration-editor]").first();
    const original = await first(owner).innerText();
    const puts: string[] = [];
    for (const page of [owner, editor]) {
      page.on("request", (request) => {
        if (request.method() === "PUT" && request.url().endsWith("/document")) puts.push(request.url());
      });
    }

    // Block upgrade ticket renewal and close the editor's real socket
    // through Chromium's offline emulation.
    await editor.context().setOffline(true);
    await editor.evaluate(() => { window.dispatchEvent(new Event("test-network-disconnect")); });
    await expect.poll(() => editor.locator("#save-status").innerText()).toBe("offline");
    await first(editor).fill(original + " Editor draft.");
    await first(owner).fill("Owner draft. " + original);
    await first(owner).blur();
    await first(editor).blur();
    await editor.context().setOffline(false);
    for (const page of [owner, editor]) {
      await expect.poll(() => first(page).innerText(), { timeout: 15_000 }).toContain("Owner draft.");
      await expect.poll(() => first(page).innerText(), { timeout: 15_000 }).toContain("Editor draft.");
    }
    await editor.locator("#undo").click();
    await expect.poll(() => first(owner).innerText()).toContain("Owner draft.");
    await expect.poll(() => first(owner).innerText()).not.toContain("Editor draft.");
    await editor.keyboard.press("Control+Shift+z");
    await expect.poll(() => first(owner).innerText()).toContain("Editor draft.");
    const addRow = (page: Page) => page.getByRole("button", { name: "Add row", exact: true }).last();
    await addRow(owner).click();
    const rows = (page: Page) => page.locator("[data-narration-editor]");
    await expect.poll(() => rows(editor).count()).toBe(2);
    await rows(editor).last().fill("Second row by editor.");
    await first(owner).fill((await first(owner).innerText()) + " First row by owner.");
    await first(owner).blur();
    await rows(editor).last().blur();
    await expect.poll(() => rows(owner).last().innerText()).toContain("Second row by editor.");
    await expect.poll(() => first(editor).innerText()).toContain("First row by owner.");

    await owner.getByRole("button", { name: "Tight", exact: true }).first().click();
    await expect.poll(() => editor.getByRole("button", { name: "Tight", exact: true }).first()
      .getAttribute("aria-pressed")).toBe("true");
    expect(await rows(owner).last().innerText()).toContain("Second row by editor.");

    const adding = await actAndHold(editor, "command", "the added row", () => addRow(editor).click());
    try {
      await first(owner).fill((await first(owner).innerText()) + " Accepted while command waited.");
      await first(owner).blur();
      await expect.poll(() => owner.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
    } finally { await adding.continue(); }
    await expect.poll(() => editor.locator("#save-status").innerText()).toContain("script changed");
    expect(await rows(editor).count()).toBe(2);
    expect(await first(editor).innerText()).toContain("Accepted while command waited.");
    const movedId = await rows(owner).last().locator("xpath=ancestor::*[@data-row-id][1]").getAttribute("data-row-id");
    const moved = owner.locator(`#script-rows [data-row-id="${movedId}"]`);
    await expect.poll(() => owner.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
    await editor.context().setOffline(true);
    await editor.evaluate(() => { window.dispatchEvent(new Event("test-network-disconnect")); });
    await expect.poll(() => editor.locator("#save-status").innerText()).toBe("offline");
    await rows(editor).last().fill("Second row by editor. Offline across the move.");
    await rows(editor).last().blur();
    await moved.hover();
    await moved.locator("[data-row-action-trigger]").click();
    await moved.getByRole("menuitem", { name: "Stash row" }).click();
    await expect.poll(() => moved.count(), { timeout: 15_000 }).toBe(0);
    await editor.context().setOffline(false);
    await expect.poll(() => rows(editor).count(), { timeout: 15_000 }).toBe(1);
    await expect.poll(async () => (await h.documents.getDocument(h.projectId, h.actors.owner!))
      .document.stash?.flatMap((entry) => entry.rows).find((row) => row.id === movedId), { timeout: 15_000 })
      .toMatchObject({ id: movedId, text: "Second row by editor. Offline across the move." });

    const nextProject = randomUUID();
    const nextDocument = { ...h.document, id: randomUUID(), projectId: nextProject, title: "Second live project" };
    await h.documents.createProject(h.actors.editor!, { projectId: nextProject, title: nextDocument.title,
      clientRequestId: randomUUID(), document: nextDocument });
    await editor.evaluate((id) => {
      const input = document.querySelector<HTMLInputElement>("#open-script-link")!;
      input.value = id;
      input.form!.requestSubmit();
    }, nextProject);
    await expect.poll(() => editor.locator("#script-title").innerText(), { timeout: 15_000 }).toBe(nextDocument.title);
    expect(await first(editor).innerText()).not.toContain("Owner draft.");
    expect(puts).toEqual([]);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 120_000);

it.each([false, true])("#825 settles an uncertain Stash retry (original committed: %s)", async (committed) => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    // Begin with two already-storable narration rows. The compiler fixture's
    // external footage and a live Add row are not part of this retry scenario.
    const seed = structuredClone(h.document);
    const first = seed.activeDraft.blocks[0];
    if (first?.type !== "narration") throw new Error("Expected a narration row");
    const base = first.primaryVisualSequence?.slots[0];
    if (base?.kind !== "content") throw new Error("Expected the fixture's base card");
    base.payload = { kind: "on_camera", presenterChoiceId: null, framing: "wide" };
    const second = structuredClone(first);
    second.id = randomUUID();
    second.orderKey = "a1";
    second.tokens = second.tokens.map((token) => ({ ...token, id: randomUUID() }));
    const sequence = second.primaryVisualSequence;
    if (!sequence) throw new Error("Expected the fixture's visual sequence");
    sequence.id = randomUUID();
    sequence.slots = sequence.slots.map((slot) => ({ ...slot, id: randomUUID() }));
    seed.activeDraft.blocks.push(second);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: seed,
    });
    browser = await chromium.launch();
    const owner = await editorPage(browser, h, "owner");
    const editor = await editorPage(browser, h, "editor");
    const rows = (page: Page) => page.locator("[data-narration-editor]");
    for (const page of [owner, editor]) {
      await expect.poll(() => rows(page).count()).toBe(2);
      await expect.poll(() => page.locator("#open-prompter").isEnabled(), { timeout: 15_000 }).toBe(true);
    }
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const id = before.document.activeDraft.blocks.find((block) => block.type === "narration")!.id;
    const target = editor.locator(`#script-rows [data-row-id="${id}"]`);
    const path = `/authoring/projects/${h.projectId}/document/extras-operations`;
    const bodies: Array<string | null> = [];
    type Receipt = { projectId: string; clientMutationId: string; revision: number; digest: string; duplicateDelivery: boolean };
    let original: Receipt | undefined;
    await editor.route(`**${path}`, async (route) => {
      const request = route.request();
      bodies.push(request.postData());
      if (bodies.length === 1) {
        if (committed) {
          // Deliver through the disposable account fixture, then lose the response.
          const result = await h.request(path, "editor", { method: "POST", body: request.postData(),
            headers: { "content-type": "application/json",
              "x-vera-write-session": request.headers()["x-vera-write-session"]! } });
          expect(result.status).toBe(200);
          original = await result.json() as Receipt;
        }
        await route.abort();
      } else if (bodies.length === 2) {
        // An untyped conflict does not establish whether the original committed.
        await route.fulfill({ status: 409, json: { error: "version_conflict" } });
      } else await route.continue();
    });
    const locked = () => editor.locator("#script-rows").evaluate((el) => (el as HTMLElement).inert);
    const status = editor.locator("#save-status");
    const retry = editor.locator("#retry-save");
    await target.hover();
    await target.locator("[data-row-action-trigger]").click();
    await target.getByRole("menuitem", { name: "Stash row" }).click();
    await expect.poll(() => status.innerText()).toContain("delivery is unconfirmed");
    expect(await locked()).toBe(true);
    await retry.click();
    await expect.poll(() => bodies.length).toBe(2);
    await expect.poll(() => status.innerText()).toContain("delivery is unconfirmed");
    expect(await locked()).toBe(true);

    // Advance the real saved head while the editor retains the original request.
    if (committed) await expect.poll(() => rows(owner).count()).toBe(1);
    await rows(owner).last().fill("Independent row changed while Stash was uncertain.");
    await rows(owner).last().blur();
    await expect.poll(() => owner.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
    await expect.poll(() => owner.locator("#open-prompter").isEnabled(), { timeout: 15_000 }).toBe(true);
    await expect.poll(async () => (await h.documents.getDocument(h.projectId, h.actors.owner!))
      .document.activeDraft.blocks.some((block) => block.type === "narration" &&
        block.text === "Independent row changed while Stash was uncertain.")).toBe(true);
    const advanced = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(advanced.revision).toBeGreaterThan(before.revision);
    const reply = editor.waitForResponse((response) => response.url().endsWith(path) && response.request().method() === "POST");
    await retry.click();
    const response = await reply;
    expect(bodies).toEqual([bodies[0], bodies[0], bodies[0]]);
    if (committed) {
      expect(response.status()).toBe(200);
      expect(await response.json()).toEqual({ ...original, duplicateDelivery: true });
      expect(advanced.document.stash?.flatMap((entry) => entry.rows).filter((row) => row.id === id)).toHaveLength(1);
    } else {
      expect(response.status()).toBe(409);
      expect(await response.json()).toMatchObject({ error: "version_conflict", liveHead: "conflict" });
      await expect.poll(() => status.innerText()).toContain("script changed before that Stash edit");
      expect(advanced.document.stash).toEqual(before.document.stash);
    }
    await expect.poll(locked).toBe(false);
    expect(await retry.isHidden()).toBe(true);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(advanced);
    await expect.poll(() => target.count()).toBe(committed ? 0 : 1);
    // The released lane must allow another ordinary edit.
    await rows(editor).last().fill("Edited after the retry settled.");
    await rows(editor).last().blur();
    await expect.poll(() => rows(owner).last().innerText()).toContain("Edited after the retry settled.");
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 120_000);

it("observes acknowledged saved heads without forcing materialization while typing", async () => {
  const h = await accountFixture();
  let browser: ContextBrowser | undefined;
  try {
    browser = await launchShared();
    const owner = await editorPage(browser, h, "owner");
    const editor = await editorPage(browser, h, "editor");
    console.log("saved-head fixture actors ready");
    const first = owner.locator("[data-narration-editor]").first();
    const original = await first.innerText();
    const baseline = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const readbacks: string[] = [];
    for (const page of [owner, editor]) {
      await page.route("**/authoring/projects/*/document", async (route) => {
        if (route.request().method() === "GET") {
          readbacks.push(route.request().url());
          // Exercise the race between the status notification and HTTP read.
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        await route.continue();
      });
    }
    const started = Date.now();
    let edits = 0;
    while (Date.now() - started < 7_000) {
      await first.fill(original + " " + "word ".repeat(++edits).trimEnd());
      await new Promise((resolve) => setTimeout(resolve, 180));
    }
    const elapsed = Date.now() - started;
    const during = await h.documents.getDocument(h.projectId, h.actors.owner!);
    console.log("saved-head cadence", { elapsed, edits, revisions: during.revision - baseline.revision, readbacks: readbacks.length });

    type SavedHead = { revision: number; digest: string; liveSequence: number };
    // Evaluate a browser expression, not a Vite-transformed Node import.
    const head = (page: Page) => page.evaluate<SavedHead | null>(
      "import('/app.js').then(app => app.acknowledgedSavedHead().head)");
    const expectedText = "word ".repeat(edits).trimEnd();
    await expect.poll(async () => {
      const [a, b] = await Promise.all([head(owner), head(editor)]);
      const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const row = saved.document.activeDraft.blocks.find((block) => block.type === "narration");
      return a !== null && b !== null && a.revision === b.revision && a.digest === b.digest &&
        a.liveSequence === b.liveSequence && a.revision === saved.revision && a.digest === saved.digest &&
        a.liveSequence === saved.document.liveHeadSequence && row?.text.includes(expectedText) === true;
    }, { timeout: Math.max(1, 3_000 - (Date.now() - started - elapsed)) }).toBe(true);
    console.log("saved-head acknowledgement", { elapsedAfterTyping: Date.now() - started - elapsed });
    expect(await editor.locator("[data-narration-editor]").first().innerText()).toContain("word ".repeat(edits).trimEnd());
    expect(edits).toBeGreaterThan(7);
    expect(during.revision - baseline.revision).toBeLessThanOrEqual(Math.ceil(elapsed / 2_000) + 2);
    expect(readbacks).toEqual([]);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 120_000);

it("#785 previews the typed words promptly after typing stops, on the scheduled save alone", async () => {
  // The host keeps its own two-second save delay, and nothing here flushes it.
  const h = await accountFixture();
  let browser: ContextBrowser | undefined;
  try {
    await h.documents.putSettings(h.projectId, h.actors.owner!, { expectedSettingsRevision: 0,
      clientMutationId: randomUUID(), settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(),
        projectId: h.projectId, version: 1, settingsHash: "sha256:" + "a".repeat(64) } });
    browser = await launchShared();
    const editor = await editorPage(browser, h, "editor");
    const original = await firstNarration(editor).innerText();
    const baseline = await h.documents.getDocument(h.projectId, h.actors.owner!);

    await setOffsets(editor, original.length);
    // Most project requests save pending words early, the page's own build poll
    // included, so that poll is cut off here and no other one may be sent.
    const buildPoll = "/builds/latest-display";
    await editor.route("**" + buildPoll, (route) => route.abort());
    // The spelling dictionary skips the host's flush-before-read, like comments (serve.ts).
    const neverSave = ["/access", "/comments", "/dictionary", buildPoll];
    const forcedSaves: string[] = [];
    editor.on("request", (sent) => {
      const { pathname } = new URL(sent.url());
      if (pathname.startsWith("/authoring/projects/") && !neverSave.some((path) => pathname.endsWith(path))) {
        forcedSaves.push(pathname);
      }
    });
    const typed = original + " Preview these exact words.";
    await editor.keyboard.type(typed.slice(original.length), { delay: 40 });
    const stopped = Date.now();
    expect(await firstNarration(editor).innerText()).toBe(typed);

    // What the person's own page has been told is saved, not a server read.
    type SavedHead = { revision: number; digest: string; liveSequence: number; text: string } | null;
    const savedHead = () => editor.evaluate<SavedHead>(`import('/app.js').then(app => {
      const { head } = app.acknowledgedSavedHead();
      return head && { revision: head.revision, digest: head.digest, liveSequence: head.liveSequence,
        text: app.currentLiveAuthoring().read().document.activeDraft.blocks[0].text };
    })`);
    let head: SavedHead = null;
    await expect.poll(async () => {
      head = await savedHead();
      const live = await h.db.query<{ materialization: string }>(
        "SELECT materialization FROM stt_live_heads WHERE project_id=$1", [h.projectId]);
      return head !== null && head.text === typed && live.rows[0]?.materialization === "current";
    }, { timeout: 3_000, interval: 50 }).toBe(true);
    const { revision, digest, liveSequence } = head!;
    expect(revision).toBeGreaterThan(baseline.revision);
    expect(forcedSaves).toEqual([]);

    const request = (path: string, body?: unknown) => fetch(`${h.origin}/v1/projects/${h.projectId}${path}`, {
      method: body ? "POST" : "GET", headers: { authorization: h.bearers.editor!, "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }) });
    const response = await request("/builds", { buildClass: "preview", mode: "free", expectedRevision: revision,
      expectedDigest: digest, expectedLiveSequence: liveSequence, idempotencyKey: randomUUID(), selectedSources: [],
      render: false, delivery: false });
    const built = await response.json() as { jobId: string };
    expect({ status: response.status, body: built }).toMatchObject({ status: 202, body: { status: "queued" } });
    expect(Date.now() - stopped).toBeLessThan(5_000);

    // The build froze the acknowledged save, and that save holds the typed words.
    expect(await (await request(`/builds/${built.jobId}`)).json()).toMatchObject({ buildClass: "preview",
      source: { kind: "saved_head", documentId: h.document.id, revision, digest, checkpointId: null } });
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(saved).toMatchObject({ revision, digest });
    expect(saved.document.activeDraft.blocks[0]).toMatchObject({ text: typed });
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 60_000);

it("#785 names the live edit in the page's own Preview, which a client outside the editor need not", async () => {
  // Nothing is saved on a schedule here, so typed words stay unsaved until a request needs them.
  const h = await accountFixture(false, 3_600_000);
  let browser: ContextBrowser | undefined;
  try {
    await h.documents.putSettings(h.projectId, h.actors.owner!, { expectedSettingsRevision: 0,
      clientMutationId: randomUUID(), settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(),
        projectId: h.projectId, version: 1, settingsHash: "sha256:" + "a".repeat(64) } });
    const live = async () => (await h.db.query<{ live_sequence: string | number; materialization: string }>(
      "SELECT live_sequence,materialization FROM stt_live_heads WHERE project_id=$1", [h.projectId])).rows[0]!;
    const call = async (path: string, body?: string) => {
      const response = await fetch(`${h.origin}/v1/projects/${h.projectId}${path}`, { method: body ? "POST" : "GET",
        headers: { authorization: h.bearers.editor!, "content-type": "application/json" }, ...(body && { body }) });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
    const saved = async () => (await call("/document")).body as { revision: number; digest: string };
    const outside = (head: { revision: number; digest: string }) => call("/builds", JSON.stringify({
      buildClass: "preview", mode: "free", expectedRevision: head.revision, expectedDigest: head.digest,
      idempotencyKey: randomUUID(), selectedSources: [], render: false, delivery: false }));

    browser = await launchShared();
    const first = await editorPage(browser, h, "editor");
    await first.context().close();
    // Opened and closed without an edit: the saved script is still all there is to name.
    expect(await outside(await saved())).toMatchObject({ status: 202, body: { status: "queued" } });

    const page = await editorPage(browser, h, "editor");
    await page.route("**/builds/latest-display", (route) => route.abort());
    const sent: Record<string, unknown>[] = [];
    await page.route(`**/authoring/projects/${h.projectId}/builds`, async (route) => {
      const raw = route.request().postData()!;
      sent.push(JSON.parse(raw) as Record<string, unknown>);
      const answer = await call("/builds", raw);
      await route.fulfill({ status: answer.status, json: answer.body });
    });
    const preview = () => page.evaluate<Record<string, unknown>>("import('/app.js').then(app => app.submitPreview())");
    expect(await preview()).toMatchObject({ status: "queued" });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.expectedLiveSequence).toBe(Number((await live()).live_sequence));

    // Unsaved words are saved first, so a request for the script before them is out of date.
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    await setOffsets(page, (await firstNarration(page).innerText()).length);
    await page.keyboard.type(" unsaved");
    await expect.poll(async () => (await live()).materialization).toBe("pending");
    expect(await outside(before)).toEqual({ status: 409, body: { error: "stale_snapshot" } });
    expect(await outside(await saved())).toMatchObject({ status: 202, body: { status: "queued" } });

    // The page's next request names the newer edit.
    expect(await preview()).toMatchObject({ status: "queued" });
    expect(sent).toHaveLength(2);
    expect(sent[1]!.expectedLiveSequence).toBe(Number((await live()).live_sequence));
    expect(sent[1]!.expectedLiveSequence).toBeGreaterThan(sent[0]!.expectedLiveSequence as number);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 60_000);

it("#785 asks again by itself, once, when a colleague types just before Preview arrives", async () => {
  const h = await accountFixture();
  let browser: ContextBrowser | undefined;
  try {
    await h.documents.putSettings(h.projectId, h.actors.owner!, { expectedSettingsRevision: 0,
      clientMutationId: randomUUID(), settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(),
        projectId: h.projectId, version: 1, settingsHash: "sha256:" + "a".repeat(64) } });
    browser = await launchShared();
    const editor = await editorPage(browser, h, "editor");
    const colleague = await editorPage(browser, h, "owner");
    const original = await firstNarration(colleague).innerText();
    await setOffsets(colleague, original.length);

    type Sent = { expectedLiveSequence: number; idempotencyKey: string };
    type Answer = { status: number; body: { jobId?: string; error?: string } };
    const sent: Sent[] = [], answers: Answer[] = [];
    // Shared mode sends a page's build requests to the build service as they are.
    // This test host has no such route, so the test carries each one over itself.
    const typeFirst = { times: 1 };
    await editor.route(`**/authoring/projects/${h.projectId}/builds`, async (route) => {
      const raw = route.request().postData()!;
      const text = await firstNarration(colleague).innerText();
      if (typeFirst.times-- > 0) {
        await colleague.keyboard.type(" again");
        // The words have reached the host, so this request is now out of date.
        await firstNarration(editor).filter({ hasText: text + " again" }).waitFor();
      }
      sent.push(JSON.parse(raw) as Sent);
      const response = await fetch(`${h.origin}/v1/projects/${h.projectId}/builds`, { method: "POST", body: raw,
        headers: { authorization: h.bearers.editor!, "content-type": "application/json" } });
      const answer = { status: response.status, body: await response.json() as Answer["body"] };
      answers.push(answer);
      await route.fulfill({ status: answer.status, json: answer.body });
    });
    const preview = () => editor.evaluate<{ jobId?: string; refused?: string }>(`import('/app.js')
      .then(app => app.submitPreview()).catch(error => ({ refused: error.body?.error ?? String(error) }))`);
    const jobs = async () => (await h.db.query("SELECT id FROM stt_build_submissions")).rows.length;

    // The person gets their build, of the script their page now shows. No refusal reaches them.
    const built = await preview();
    expect(answers).toMatchObject([{ status: 409, body: { error: "stale_snapshot" } }, { status: 202 }]);
    expect(built).toMatchObject({ jobId: answers[1]!.body.jobId });
    expect(sent[1]!.expectedLiveSequence).toBeGreaterThan(sent[0]!.expectedLiveSequence);
    expect(sent[1]!.idempotencyKey).toBe(sent[0]!.idempotencyKey);
    const frozen = (await h.db.query<{ document_json: string }>("SELECT document_json FROM stt_build_submissions")).rows;
    expect(frozen).toHaveLength(1);
    expect(JSON.parse(frozen[0]!.document_json)).toMatchObject({ activeDraft: { blocks: [{ text: original + " again" }] } });

    // It asks once more, not for ever: a second change in a row is reported.
    typeFirst.times = 2;
    sent.length = answers.length = 0;
    expect(await preview()).toEqual({ refused: "stale_snapshot" });
    expect(answers.map(({ status }) => status)).toEqual([409, 409]);
    expect(await jobs()).toBe(1);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 60_000);

it("#910 retains an unstorable warning when reconnect is refused", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    const seed = structuredClone(h.document);
    const row = seed.activeDraft.blocks[0];
    if (row?.type !== "narration") throw new Error("Expected the fixture's narration row");
    const picture = row.primaryVisualSequence?.slots[0];
    if (picture?.kind !== "content" || picture.payload.kind !== "visual") {
      throw new Error("Expected the fixture's base picture");
    }
    row.text = "hello world";
    row.tokens = [
      { id: randomUUID(), value: "hello", startOffset: 0, endOffset: 5 },
      { id: randomUUID(), value: "world", startOffset: 6, endOffset: 11 },
    ];
    const waiting = { slotId: randomUUID(), payload: { ...picture.payload, payloadId: randomUUID() }, version: 1 };
    row.unattachedVisuals = [waiting];
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: seed,
    });
    browser = await chromium.launch();
    const owner = await editorPage(browser, h, "owner");
    const editor = await editorPage(browser, h, "editor");
    const read = (page: Page) => page.evaluate(`import('/app.js').then(app => {
      const live = app.currentLiveAuthoring().read();
      const row = live.document.activeDraft.blocks[0];
      return { state: live.state, connectionRefused: live.connectionRefused,
        materialization: live.status?.materialization, text: row.text,
        waiting: row.unattachedVisuals, savedHead: app.acknowledgedSavedHead().head };
    })`);
    // Use the real browser binding and its Y.Text merge, as in the shared
    // collaboration regression. This avoids selection normalization hiding a
    // complementary deletion; no status frame or materialization is mocked.
    const changeText = async (page: Page, text: string) => {
      expect(await page.evaluate(`import('/app.js').then(app => {
        const binding = app.currentLiveAuthoring();
        const basis = binding.read().document;
        const next = structuredClone(basis);
        next.activeDraft.blocks[0].text = ${JSON.stringify(text)};
        return binding.change(basis, next, { label: "Fixture narration edit" });
      })`)).toBe(true);
    };
    // Bound the fixture's automatic reconnect delay even if the offline merge
    // takes long enough to reach the backoff cap.
    await editor.evaluate(() => { Math.random = () => 0.1; });
    await editor.context().setOffline(true);
    await editor.evaluate(() => window.dispatchEvent(new Event("test-network-disconnect")));
    await expect.poll(() => read(editor)).toMatchObject({ state: "offline", text: "hello world" });
    await changeText(editor, "hello ");
    await expect.poll(() => read(editor)).toMatchObject({ text: "hello " });
    await changeText(owner, "world");
    await expect.poll(() => read(owner), { timeout: 15_000 }).toMatchObject({ state: "synced", materialization: "current", text: "world" });
    const lastGood = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(lastGood.document.activeDraft.blocks[0]).toMatchObject({ text: "world", unattachedVisuals: [waiting] });

    await editor.context().setOffline(false);
    const status = editor.locator("#save-status");
    const warning = "Live changes cannot be saved yet";
    await expect.poll(() => read(editor), { timeout: 15_000 }).toMatchObject({
      state: "synced", materialization: "unstorable", text: "", waiting: [waiting], savedHead: null,
    });
    await expect.poll(() => status.innerText()).toBe(warning);
    expect(await editor.locator("#retry-save").isHidden()).toBe(true);

    let allowed = 0;
    await editor.evaluate(() => {
      Math.random = () => 0.99;
      let clicking = false;
      const button = document.querySelector("#retry-save")!;
      button.addEventListener("click", () => { clicking = true; }, { capture: true });
      button.addEventListener("click", () => { clicking = false; });
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        if (clicking && typeof input === "string" && input.endsWith("/collaboration-ticket")) {
          performance.mark("test-toolbar-retry-request");
        }
        return nativeFetch(input, init);
      };
    });
    const clicked = () => editor.evaluate(() =>
      performance.getEntriesByName("test-toolbar-retry-request").length > 0);
    await editor.route("**/authoring/projects/*/collaboration-ticket", async (route) => {
      if (!await clicked()) await route.fulfill({ status: 503, json: { error: "collaboration_unavailable" } });
      else {
        allowed++;
        await route.continue();
      }
    });
    await editor.evaluate(() => window.dispatchEvent(new Event("test-network-disconnect")));
    await expect.poll(() => read(editor), { timeout: 15_000 }).toMatchObject({
      state: "sync failed", connectionRefused: true, materialization: "unstorable", text: "", waiting: [waiting], savedHead: null,
    });
    await expect.poll(() => status.innerText()).toBe(`sync failed · ${warning}`);
    expect(await editor.locator("#retry-save").isVisible()).toBe(true);
    expect(await editor.locator(".collaboration-panel__sync").innerText()).toBe("Sync failed");
    expect(await editor.locator(".collaboration-panel__retry").isHidden()).toBe(true);
    const held = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(held.revision).toBe(lastGood.revision);
    expect(held.digest).toBe(lastGood.digest);

    await expect.poll(async () => {
      if (await clicked()) return true;
      await editor.locator("#retry-save").click();
      return clicked();
    }, { timeout: 15_000 }).toBe(true);
    await expect.poll(() => read(editor), { timeout: 15_000 }).toMatchObject({
      state: "synced", connectionRefused: false, materialization: "unstorable", savedHead: null,
    });
    expect(allowed).toBe(1);
    await expect.poll(() => status.innerText()).toBe(warning);
    expect(await editor.locator("#retry-save").isHidden()).toBe(true);
    await changeText(editor, "Recovered narration.");
    await expect.poll(() => status.innerText(), { timeout: 15_000 }).toBe("Saved");
    await expect.poll(() => read(owner)).toMatchObject({ materialization: "current", text: "Recovered narration.", waiting: [waiting] });
    expect((await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks[0])
      .toMatchObject({ text: "Recovered narration.", unattachedVisuals: [waiting] });
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 90_000);

it("#910 shows connection refusal after a valid ticket hits the real session connection limit", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  let holder: Page | undefined;
  let releaseFirst = () => {};
  let releaseLater = () => {};
  try {
    browser = await chromium.launch();
    const owner = await editorPage(browser, h, "owner");
    const editor = await editorPage(browser, h, "editor");
    const editorCount = () => owner.evaluate<number>(`import('/app.js').then(app =>
      app.currentLiveAuthoring().read().roster.filter(member => member.actorId === ${JSON.stringify(h.actors.editor!.principalId)}).length)`);
    const read = () => editor.evaluate(`import('/app.js').then(app => {
      const { state, connectionRefused, hold } = app.currentLiveAuthoring().read();
      return { state, connectionRefused, hold };
    })`);
    await expect.poll(editorCount).toBe(1);
    const firstMayReply = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const laterMayReply = new Promise<void>((resolve) => { releaseLater = resolve; });
    let arrivals = 0;
    const ticketPath = `/authoring/projects/${h.projectId}/collaboration-ticket`;
    await editor.route("**/authoring/projects/*/collaboration-ticket", async (route) => {
      if (++arrivals === 1) {
        await firstMayReply;
        await route.continue();
      } else {
        // Keep the first refusal observable, even if another retry starts.
        await laterMayReply;
        await route.abort();
      }
    });
    await editor.evaluate(() => window.dispatchEvent(new Event("test-network-disconnect")));
    await expect.poll(read).toMatchObject({ state: "offline", connectionRefused: false, hold: false });
    // The peer's server roster proves the original connection has left; the
    // server releases its session slot before broadcasting that removal.
    await expect.poll(editorCount).toBe(0);
    await expect.poll(() => arrivals).toBe(1);

    // One lightweight page, the editor's actual cookie/session, and sixteen
    // independent clients. Mint and redeem sequentially, not sixteen tickets
    // at once (that would exercise the separate outstanding-ticket limit).
    holder = await editor.context().newPage();
    await holder.goto(h.origin + "/");
    await holder.evaluate(`(async () => {
      const module = await import('/collaboration-client.js');
      const headers = { 'X-Vera-Authoring': '1' };
      const account = await fetch('/authoring/account', { headers });
      if (!account.ok) throw new Error('Holder account request failed: ' + account.status);
      const { csrfToken } = await account.json();
      const projectId = ${JSON.stringify(h.projectId)};
      const response = await fetch('/authoring/projects/' + projectId + '/access', {
        headers: { ...headers, 'X-Vera-CSRF': csrfToken },
      });
      if (!response.ok) throw new Error('Holder access request failed: ' + response.status);
      const access = { ...await response.json(), projectId, csrfToken };
      window.testHolders = [];
      for (let i = 0; i < 16; i++) {
        const client = new module.CollaborationClient();
        try {
          const connection = await module.connectBrowserCollaboration(client, access);
          const entry = { client, connection, open: true };
          window.testHolders.push(entry);
          void connection.closed.then(() => { entry.open = false; });
          await client.whenSynced();
        } catch (error) {
          client.destroy();
          throw new Error('Holder ' + (i + 1) + ' failed: ' + error.message);
        }
      }
    })()`);
    const openHolders = () => holder!.evaluate<number>(`window.testHolders.filter(entry =>
      entry.open && entry.client.state === 'synced').length`);
    expect(await openHolders()).toBe(16);
    await expect.poll(editorCount).toBe(16);

    // Chromium's WebSocket API conceals the upgrade HTTP status. Independently
    // demonstrate the actual limit with a fresh valid same-session ticket and
    // a real HTTP upgrade while all sixteen holder connections remain open.
    const accessResponse = await h.request(`/authoring/projects/${h.projectId}/access`, "editor");
    expect(accessResponse.status).toBe(200);
    const { actorId, membershipVersion } = await accessResponse.json() as { actorId: string; membershipVersion: number };
    const mint = await h.request(ticketPath, "editor", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ actorId, membershipVersion }),
    });
    expect(mint.status).toBe(200);
    const { ticket } = await mint.json() as { ticket: string };
    const upgradeStatus = await new Promise<number | undefined>((resolve, reject) => {
      const incoming = request(h.origin + ticketPath.replace(/-ticket$/u, ""), { headers: {
        connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13",
        "sec-websocket-key": randomBytes(16).toString("base64"), origin: h.origin,
        "sec-fetch-site": "same-origin", cookie: h.cookies.editor!,
        "sec-websocket-protocol": `${BROWSER_COLLABORATION_PROTOCOL}, ${BROWSER_TICKET_PREFIX}${ticket}`,
      } });
      incoming.on("upgrade", (response, socket) => { socket.destroy(); resolve(response.statusCode); });
      incoming.on("response", (response) => { response.resume(); resolve(response.statusCode); });
      incoming.on("error", reject);
      incoming.setTimeout(10_000, () => incoming.destroy(new Error("Limit upgrade timed out")));
      incoming.end();
    });
    expect(upgradeStatus).toBe(503);

    const ticketResponse = editor.waitForResponse((response) => new URL(response.url()).pathname === ticketPath);
    releaseFirst();
    expect((await ticketResponse).status()).toBe(200);
    await expect.poll(() => editor.locator("#save-status").innerText()).toBe("sync failed");
    await expect.poll(read).toMatchObject({ state: "sync failed", connectionRefused: true, hold: false });
    const panelSync = editor.locator(".collaboration-panel__sync");
    expect(await panelSync.isVisible()).toBe(true);
    expect(await panelSync.getAttribute("data-state")).toBe("sync failed");
    expect(await panelSync.innerText()).toBe("Sync failed");
    expect(await editor.locator("#retry-save").isVisible()).toBe(true);
    expect(await editor.locator(".collaboration-panel__retry").isHidden()).toBe(true);
    expect(await openHolders()).toBe(16);
    expect(await editorCount()).toBe(16);
  } finally {
    releaseFirst();
    releaseLater();
    try {
      // Closing the holder page releases even partially initialized sockets;
      // closing the browser also releases the subject and peer connections.
      await holder?.close();
    } finally {
      try { await browser?.close(); } finally { await h.stop(); }
    }
  }
}, 90_000);

it.each([false, true])("#957 grows and caps reconnect delay (upgrades open: %s), resets only after handshake, and retries immediately", async (opens) => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const source = readFileSync(new URL("../browser/live-authoring.js", import.meta.url), "utf8");
    await page.route("https://reconnect.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/live-authoring.js") await route.fulfill({ contentType: "text/javascript", body: source });
      else if (path === "/comment-model.js") await route.fulfill({ contentType: "text/javascript",
        body: readFileSync(new URL("../browser/comment-model.js", import.meta.url), "utf8") });
      else if (path === "/collaboration-client.js") await route.fulfill({ contentType: "text/javascript", body: `
        export function browserRestoreDraftStore() {}
        export class CollaborationClient {
          state = "offline";
          hasCompletedHandshake = false;
          awareness = { getStates: () => new Map() };
          roster = [];
          undoManager = { canUndo: () => false, canRedo: () => false };
          listeners = new Set();
          onChange(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
          notify() { for (const listener of this.listeners) listener(); }
          read() { return {}; }
          retry() {}
          destroy() {}
        }
        export async function connectBrowserCollaboration(client) {
          window.attempts++;
          if (!window.allowOpen) throw Object.assign(new Error("collaboration_unavailable"), { status: 503 });
          window.opens++;
          client.state = "syncing";
          client.hasCompletedHandshake = false;
          client.notify();
          const closed = new Promise(resolve => {
            window.disconnect = () => {
              client.state = "offline";
              client.hasCompletedHandshake = false;
              client.notify();
              resolve({ code: 1011 });
            };
          });
          window.handshake = () => {
            client.hasCompletedHandshake = true;
            // Deliberately still syncing: a valid initial document update need
            // not mean every buffered edit has been acknowledged.
            client.notify();
          };
          return { closed };
        }
      ` });
      else await route.fulfill({ contentType: "text/html", body: "<html></html>" });
    });
    await page.goto("https://reconnect.test/");
    const actual = await page.evaluate(`(async () => {
      const { openLiveAuthoring } = await import("/live-authoring.js");
      let timerId = 0;
      const timers = new Map();
      const delays = [];
      const values = [0, 0.25, 0.999, 0.5, 0.5, 0.125, 0.9375, 0.5, 0.5];
      Math.random = () => {
        if (!values.length) throw new Error("Unexpected jitter sample");
        return values.shift();
      };
      window.setTimeout = (fn, delay) => { delays.push(delay); timers.set(timerId, fn); return timerId++; };
      window.clearTimeout = id => timers.delete(id);
      const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
      const fire = async () => {
        if (timers.size !== 1) throw new Error("Expected exactly one reconnect timer");
        const [id, fn] = timers.entries().next().value;
        timers.delete(id);
        fn();
        await flush();
      };
      window.attempts = 0;
      window.opens = 0;
      window.allowOpen = ${opens};
      const binding = await openLiveAuthoring({ role: "editor" }, 1, {
        signal: new AbortController().signal, onAccessEnded: () => { throw new Error("Unexpected access hold"); }
      });
      await flush();
      const firstState = binding.read().state;
      for (let i = 0; i < 7; i++) {
        if (i) await fire();
        if (window.allowOpen) {
          if (binding.read().state !== "syncing" || timers.size !== 0) throw new Error("Expected open, unready connection");
          window.disconnect();
          await flush();
        }
      }
      const beforeRetry = window.attempts;
      const initialOpens = window.opens;
      const failedDelays = delays.slice();
      window.allowOpen = true;
      binding.retry();
      await flush();
      const afterRetry = window.attempts;
      const afterOpen = binding.read().state;
      const staleTimers = timers.size;
      window.disconnect();
      await flush();
      const cappedAfterManualOpenFailure = delays.at(-1);
      await fire();
      window.handshake();
      // Confirmed readiness must win even if it is followed immediately by close.
      const stateAfterHandshake = binding.read().state;
      window.disconnect();
      await flush();
      const resetDelay = delays.at(-1);
      const afterRecovery = window.attempts;
      binding.close();
      return { failedDelays, firstState, beforeRetry, initialOpens, afterRetry,
        afterOpen, staleTimers, cappedAfterManualOpenFailure, stateAfterHandshake,
        resetDelay, afterRecovery, remaining: timers.size };
    })()`);
    expect(actual).toEqual({
      failedDelays: [0, 500, 3996, 4000, 8000, 3750, 28125],
      firstState: opens ? "syncing" : "sync failed",
      beforeRetry: 7, initialOpens: opens ? 7 : 0,
      afterRetry: 8, afterOpen: "syncing", staleTimers: 0,
      cappedAfterManualOpenFailure: 15000, stateAfterHandshake: "syncing",
      resetDelay: 500, afterRecovery: 9, remaining: 0,
    });
  } finally { await browser.close(); }
}, 30_000);

it("#870 backs off refused tickets and reconnects with buffered narration exactly once", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  let releaseThird = () => {};
  try {
    browser = await chromium.launch();
    const owner = await editorPage(browser, h, "owner");
    const editor = await editorPage(browser, h, "editor");
    const original = await firstNarration(editor).innerText();
    const expected = original + " Buffered during ticket refusal.";
    let arrivals = 0;
    const thirdMayReply = new Promise<void>((resolve) => { releaseThird = resolve; });
    await editor.route("**/authoring/projects/*/collaboration-ticket", async (route) => {
      const attempt = ++arrivals;
      if (attempt === 3) await thirdMayReply;
      if (attempt <= 3) await route.fulfill({ status: 503, json: { error: "collaboration_unavailable" } });
      else await route.continue();
    });
    // Measure actual ticket starts on the browser's monotonic clock, not
    // delivery of intercepted requests to the Node/Playwright process.
    // Fix only this fixture's jitter sample so request spacing is reproducible.
    await editor.evaluate(() => {
      Math.random = () => 0.5;
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        if (typeof input === "string" && input.endsWith("/collaboration-ticket")) {
          performance.mark("test-reconnect-ticket-start");
        }
        return nativeFetch(input, init);
      };
      window.dispatchEvent(new Event("test-network-disconnect"));
    });
    const ticketStarts = () => editor.evaluate(() => performance
      .getEntriesByName("test-reconnect-ticket-start", "mark").map((entry) => entry.startTime));
    const status = editor.locator("#save-status");
    try {
      await expect.poll(() => status.innerText()).toBe("sync failed");
      expect(await editor.locator("#retry-save").isVisible()).toBe(true);
      expect(await editor.locator(".collaboration-panel__retry").isHidden()).toBe(true);
      await firstNarration(editor).fill(expected);
      await firstNarration(editor).blur();
      await expect.poll(() => arrivals, { timeout: 10_000 }).toBe(3);
      const refusedStarts = await ticketStarts();
      expect(refusedStarts).toHaveLength(3);
      expect(refusedStarts[1]! - refusedStarts[0]!).toBeGreaterThanOrEqual(900);
      expect(refusedStarts[2]! - refusedStarts[1]!).toBeGreaterThanOrEqual(1900);
      expect(await firstNarration(editor).innerText()).toBe(expected);
      await expect.poll(() => editor.evaluate(`import('/app.js').then(app => {
        const live = app.currentLiveAuthoring().read();
        return { pending: live.hasUnsyncedChanges, text: live.document.activeDraft.blocks[0].text };
      })`)).toEqual({ pending: true, text: expected });
    } finally {
      releaseThird();
    }
    await expect.poll(() => status.innerText(), { timeout: 15_000 }).toBe("Saved");
    expect(await editor.locator("#retry-save").isHidden()).toBe(true);
    expect(arrivals).toBe(4);
    const recoveredStarts = await ticketStarts();
    expect(recoveredStarts).toHaveLength(4);
    expect(recoveredStarts[3]! - recoveredStarts[2]!).toBeGreaterThanOrEqual(3900);
    await expect.poll(() => firstNarration(owner).innerText()).toBe(expected);
    await expect.poll(async () => (await h.documents.getDocument(h.projectId, h.actors.owner!))
      .document.activeDraft.blocks[0], { timeout: 15_000 }).toMatchObject({ text: expected });
  } finally {
    releaseThird();
    await browser?.close();
    await h.stop();
  }
}, 60_000);

it.each(["search and retry", "late insert refusal", "Research denial", "account denial"] as const)(
  "#953 handles %s through the collaborator's classic Library", async scenario => {
    const h = await accountFixture();
    let browser: ContextBrowser | undefined;
    let release = () => {};
    try {
      const seed = structuredClone(h.document);
      const row = seed.activeDraft.blocks[0];
      if (row?.type !== "narration") throw new Error("Expected a narration row");
      row.text = "hello world";
      const nextToken = { id: randomUUID(), value: "world", startOffset: 6, endOffset: 11 };
      row.tokens.push(nextToken);
      await h.documents.putDocument(h.projectId, h.actors.owner!, {
        expectedRevision: 0, clientMutationId: randomUUID(), document: seed,
      });
      const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
      const before = await saved();
      browser = await launchShared();
      await editorPage(browser, h, "owner");
      const researchId = randomUUID(), clipId = randomUUID();
      const root = `**/authoring/research/${h.projectId}/projects`;
      const prepare = "research-clip-audio-prepare";
      const insert = "research-clip-audio-insert";
      const cutDenied = { code: "denied", error: "Research cut authorization was refused." };
      const held = new Promise<void>(resolve => { release = resolve; });
      const editor = await editorPage(browser, h, "editor", async page => {
        await page.route(root, route => route.fulfill({ json: { projects: [{ id: researchId, name: "Synthetic Research" }] } }));
        await page.route(`${root}/${researchId}/**`, route => {
          const path = new URL(route.request().url()).pathname;
          return route.fulfill({ json: path.endsWith("/clips")
            ? { clips: [{ id: clipId, projectId: researchId, version: 1, video: { title: "Synthetic clip" } }] }
            : { quotes: [], stills: [], audio: [], nextOffset: null } });
        });
        await page.route(`**/authoring/${prepare}`, route => {
          if (scenario === "late insert refusal") return route.fulfill({ json: { ok: true, preparedReceipt: "synthetic-receipt" } });
          if (scenario === "search and retry") return route.fulfill({ status: 422, json: { error: "Synthetic audio unavailable." } });
          return route.fulfill({ status: 403, json: scenario === "Research denial" ? cutDenied : { error: "action_not_allowed" } });
        });
        await page.route(`**/authoring/${insert}`, async route => {
          await held;
          await route.fulfill({ status: 403, json: cutDenied });
        });
      });
      editor.setDefaultTimeout(5_000);
      const library = editor.locator("#footage-panel");
      const search = library.locator("[data-footage-search]");
      const place = library.getByRole("button", { name: "Place audio only: Synthetic clip" });
      const status = editor.locator("#save-status");
      const notice = editor.locator("#account-notice");
      const clickPlace = async () => {
        editor.once("dialog", dialog => void dialog.accept());
        await place.click();
      };
      const preparation = () => editor.waitForResponse(response => response.url().endsWith(`/${prepare}`), { timeout: 5_000 });
      await setOffsets(editor, 0, 5);
      await editor.keyboard.press("Control+Shift+F");
      if (scenario === "search and retry") {
        await search.waitFor();
        for (const [index, tokenId] of [row.tokens[0]!.id, row.tokens[0]!.id, nextToken.id].entries()) {
          if (index === 2) await setOffsets(editor, 6, 11);
          await search.click();
          await search.fill(index % 2 ? "clip" : "Synthetic");
          const [response] = await Promise.all([preparation(), clickPlace()]);
          expect(response.request().postDataJSON()).toMatchObject({
            placement: { startTokenId: tokenId, endTokenId: tokenId },
          });
          await expect.poll(() => status.innerText()).toBe("Synthetic audio unavailable.");
          expect(await library.isVisible()).toBe(true);
        }
      } else if (scenario === "late insert refusal") {
        await Promise.all([editor.waitForRequest(request => request.url().endsWith(`/${insert}`)), clickPlace()]);
        await library.locator("[data-footage-close]").click();
        await editor.locator("#open-footage").click();
        await place.waitFor();
        const reported = await status.evaluateHandle(node => {
          const values: string[] = [];
          new MutationObserver(records => {
            for (const record of records) {
              for (const added of record.addedNodes) values.push(added.textContent ?? "");
            }
          }).observe(node, { childList: true });
          return values;
        });
        const response = editor.waitForResponse(response => response.url().endsWith(`/${insert}`));
        release();
        expect((await response).status()).toBe(403);
        await expect.poll(() => place.isEnabled()).toBe(true);
        expect(await status.innerText()).toBe("Saved");
        const messages = await reported.jsonValue();
        expect(messages).not.toContain(cutDenied.error);
        expect(messages).not.toContain("Permission to acquire logged clip audio was denied.");
        expect(await notice.isHidden()).toBe(true);
      } else {
        const [response] = await Promise.all([preparation(), clickPlace()]);
        expect(response.status()).toBe(403);
        if (scenario === "Research denial") {
          await expect.poll(() => status.innerText()).toBe("Permission to acquire logged clip audio was denied.");
          expect(await library.isVisible()).toBe(true);
          expect(await notice.isHidden()).toBe(true);
          expect(await firstNarration(editor).isEditable()).toBe(true);
        } else {
          await notice.waitFor();
          expect(await notice.locator("#account-notice-title").innerText()).toBe("Access could not be verified");
          expect(await library.isHidden()).toBe(true);
          expect(await editor.locator("#open-footage").isHidden()).toBe(true);
        }
      }
      expect(await saved()).toEqual(before);
    } finally {
      release();
      await browser?.close();
      await h.stop();
    }
  }, 35_000);

/** The fixture's script with a second narration row, so an edit can miss the selected words. */
function twoRowSeed(h: Fixture): ScriptDocumentV2 {
  const seed = structuredClone(h.document);
  const first = seed.activeDraft.blocks[0];
  if (first?.type !== "narration") throw new Error("Expected a narration row");
  const base = first.primaryVisualSequence?.slots[0];
  if (base?.kind !== "content") throw new Error("Expected the fixture's base card");
  base.payload = { kind: "on_camera", presenterChoiceId: null, framing: "wide" };
  const second = structuredClone(first);
  second.id = randomUUID();
  second.orderKey = "a1";
  second.tokens = second.tokens.map((token) => ({ ...token, id: randomUUID() }));
  const sequence = second.primaryVisualSequence;
  if (!sequence) throw new Error("Expected the fixture's visual sequence");
  sequence.id = randomUUID();
  sequence.slots = sequence.slots.map((slot) => ({ ...slot, id: randomUUID() }));
  seed.activeDraft.blocks.push(second);
  return seed;
}

it.each([false, true])("#961 leaves live edits and Undo free during acquisition (stale=%s)", async (stale) => {
  const h = await accountFixture();
  let browser: ContextBrowser | undefined;
  let release = () => {};
  try {
    const seed = twoRowSeed(h);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: seed,
    });
    browser = await launchShared();
    const owner = await editorPage(browser, h, "owner");
    const editor = await editorPage(browser, h, "editor");
    const rows = (page: Page) => page.locator("[data-narration-editor]");
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const researchProjectId = randomUUID(), clipId = randomUUID();
    type Intent = { document: ScriptDocumentV2; expectedDocumentRevision: number; cueId: string;
      placement: { kind: string; rowId: string; expectedRowVersion: number; expectedSequenceVersion: number;
        startTokenId: string; endTokenId: string }; preparedReceipt?: string };
    let initial: Intent | undefined;
    let unavailable = false;
    const placements: Intent[] = [];
    let arrived = () => {};
    const started = new Promise<void>(resolve => { arrived = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    await editor.route("**/authoring/research-clip-audio-prepare", async route => {
      if (unavailable) {
        await route.fulfill({ status: 503, json: { error: "Synthetic audio preparation unavailable." } });
        return;
      }
      initial = route.request().postDataJSON() as Intent;
      arrived();
      await held;
      await route.fulfill({ json: { ok: true, preparedReceipt: "synthetic-prepared-receipt" } });
    });
    await editor.route("**/authoring/research-clip-audio-insert", async route => {
      const body = route.request().postDataJSON() as Intent;
      placements.push(body);
      const row = body.document.activeDraft.blocks.find(block => block.id === body.placement.rowId);
      if (row?.type !== "narration") throw new Error("Expected a narration row");
      const anchor = (tokenId: string, affinity: "before" | "after") => ({
        kind: "word" as const, anchor: { blockId: row.id, tokenId,
          quotedWord: row.tokens.find(token => token.id === tokenId)!.value, anchorVersion: row.version, affinity },
      });
      const hash = "sha256:" + "a".repeat(64);
      const result = placePreparedRowAudioV2(body.document, body.expectedDocumentRevision, {
        kind: "place_row_audio", role: "dialogue", cueId: body.cueId, expectedRevision: body.expectedDocumentRevision,
        point: anchor(body.placement.startTokenId, "before"), endPoint: anchor(body.placement.endTokenId, "after"),
        sourceInFrame: 0, sourceOutFrame: 24, acknowledgeNarrationOverlap: true,
      }, { mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1, contentHash: hash,
        researchClipAudio: { snapshot: { researchProjectId, clipId, clipVersion: 1, catalogVideoId: randomUUID(),
          video: { youtubeVideoId: "dQw4w9WgXcQ", canonicalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", title: "Synthetic" },
          loggedSelection: { trackId: randomUUID(), transcriptVersion: 1, firstSegmentId: randomUUID(),
            lastSegmentId: randomUUID(), transcriptStartMs: 0, transcriptEndMs: 1000, exportStartMs: 0,
            exportEndMs: 1000, text: "Synthetic", timingPrecision: "cue" }, englishText: "Synthetic" },
          cutHash: hash, probeHash: hash, sourceAudioHash: hash, streamIndex: 0, firstSample: 0, endSample: 48000 } });
      await route.fulfill({ json: result });
    });
    const original = await rows(editor).last().innerText();
    const before = await saved();
    const basis = before.document.activeDraft.blocks[0];
    if (basis?.type !== "narration" || !basis.primaryVisualSequence) throw new Error("Expected selected words");
    const placement = { kind: "selected_words", rowId: basis.id, expectedRowVersion: basis.version,
      expectedSequenceVersion: basis.primaryVisualSequence.version,
      startTokenId: basis.tokens[0]!.id, endTokenId: basis.tokens[0]!.id };
    const insert = () => editor.evaluate<{ ok: boolean; reason?: string }>(`import('/app.js').then(app =>
      app.queueResearchClipAudioInsert(${JSON.stringify({ researchProjectId, clipId, clipVersion: 1, placement })}))`);
    if (!stale) {
      editor.once("dialog", dialog => void dialog.dismiss());
      expect(await insert()).toEqual({ ok: false, reason: "cancelled" });
      expect(initial).toBeUndefined();
      unavailable = true;
      editor.once("dialog", dialog => void dialog.accept());
      expect(await insert()).toEqual({ ok: false, reason: "unavailable-audio", detail: "Synthetic audio preparation unavailable." });
      expect(placements).toHaveLength(0);
      expect((await saved()).document.rowAudioSpans ?? []).toHaveLength(0);
      unavailable = false;
    }
    editor.once("dialog", dialog => void dialog.accept());
    const pending = insert();
    // Prevent a rejected evaluation from escaping cleanup if an assertion fails while held.
    void pending.catch(() => {});
    await Promise.race([started, pending.then(result => {
      throw new Error("Acquisition returned before the held prepare request: " + JSON.stringify(result));
    })]);
    await rows(editor).last().fill(original + " changed");
    await rows(editor).last().blur();
    await expect.poll(() => rows(owner).last().innerText()).toBe(original + " changed");
    await expect.poll(() => editor.locator("#undo").isEnabled()).toBe(true);
    await editor.locator("#undo").click();
    await expect.poll(() => rows(owner).last().innerText()).toBe(original);
    // Leave another accepted edit on the latest basis before releasing acquisition.
    const target = stale ? rows(editor).first() : rows(editor).last();
    const text = await target.innerText() + " retained";
    await target.fill(text);
    await target.blur();
    await expect.poll(async () => (await saved()).document.activeDraft.blocks[stale ? 0 : 1])
      .toMatchObject({ text });
    await expect.poll(() => editor.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
    expect(placements).toHaveLength(0);
    const latest = await saved();
    expect(latest.document.rowAudioSpans ?? []).toHaveLength(0);
    release();
    expect(await pending).toEqual(stale ? { ok: false, reason: "stale-selection" } : { ok: true });
    if (stale) {
      expect(placements).toHaveLength(0);
      expect((await saved()).document.rowAudioSpans ?? []).toHaveLength(0);
    } else {
      expect(placements).toHaveLength(1);
      expect(placements[0]?.preparedReceipt).toBe("synthetic-prepared-receipt");
      expect(placements[0]?.cueId).toBe(initial?.cueId);
      expect(placements[0]?.placement).toEqual(initial?.placement);
      expect(placements[0]?.document.activeDraft.blocks[1]).toMatchObject({ text });
      expect(placements[0]?.expectedDocumentRevision).toBe(placements[0]?.document.rowEditRevision ?? 0);
      await expect.poll(async () => (await saved()).document.rowAudioSpans).toMatchObject([
        { id: initial?.cueId, role: "dialogue", startRowId: basis.id, endRowId: basis.id },
      ]);
      expect((await saved()).document.activeDraft.blocks[1]).toMatchObject({ text });
      await expect.poll(() => editor.locator("#undo").isEnabled()).toBe(true);
      await editor.locator("#undo").click();
      await expect.poll(async () => (await saved()).document.rowAudioSpans ?? []).toHaveLength(0);
      expect((await saved()).document.activeDraft.blocks[1]).toMatchObject({ text });
    }
  } finally {
    release();
    await browser?.close();
    await h.stop();
  }
}, 60_000);

// #1024: a stand-in for AbortSignal.timeout lets the page "wait" past 12 s
// without sleeping: the test aborts every signal whose budget has elapsed.
it("#1024 lets slow Stash audio preparation finish while edits and Undo stay free", async () => {
  const h = await accountFixture();
  let browser: ContextBrowser | undefined;
  let release = () => {};
  try {
    browser = await launchShared();
    const editor = await editorPage(browser, h, "editor");
    await editor.evaluate(() => {
      const budgets: { ms: number; controller: AbortController }[] = [];
      Object.assign(window, { simulatedBudgets: budgets, simulateElapsed: (elapsed: number) => {
        for (const entry of budgets) if (entry.ms <= elapsed) entry.controller.abort(new DOMException("timeout", "TimeoutError"));
      } });
      AbortSignal.timeout = (ms: number) => {
        const controller = new AbortController();
        budgets.push({ ms, controller });
        return controller.signal;
      };
    });
    const rows = editor.locator("[data-narration-editor]");
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const researchProjectId = randomUUID(), itemId = randomUUID();
    let arrived = () => {};
    const started = new Promise<void>(resolve => { arrived = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const commits: { document: ScriptDocumentV2; expectedDocumentRevision: number; preparedReceipt?: string }[] = [];
    await editor.route("**/authoring/research-stash-audio-prepare", async route => {
      arrived();
      await held;
      await route.fulfill({ json: { ok: true, preparedReceipt: "synthetic-stash-receipt" } });
    });
    await editor.route("**/authoring/research-stash", async route => {
      const body = route.request().postDataJSON() as (typeof commits)[number];
      commits.push(body);
      const hash = "sha256:" + "a".repeat(64);
      const result = captureResearchStashItemV2(body.document, body.expectedDocumentRevision, {
        id: randomUUID(), kind: "audio", role: "effects", sectionId: null, noteRowId: null,
        source: { mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1, contentHash: hash,
          researchSelection: { researchProjectId, sourceId: randomUUID(), sourceVersion: 1, itemId, itemVersion: 1,
            title: "Synthetic", startMs: 0, endMs: 1000, playbackHash: hash } },
      }, null);
      await route.fulfill({ json: result });
    });
    const original = await rows.last().innerText();
    const capture = editor.evaluate(`import('/app.js').then(app => app.captureLibraryResearch(
      ${JSON.stringify({ kind: "audio", role: "sound_effect", researchProjectId, itemId, itemVersion: 1, sourceVersion: 1 })},
      { sectionId: null, noteRowId: null, afterItemId: null }))`);
    void capture.catch(() => {});
    await Promise.race([started, capture.then(async result => { throw new Error("Capture ended early: " + JSON.stringify(result) + " " + await editor.locator("#save-status").innerText()); })]);
    // Preparation holds past the old 12 s limit: nothing was aborted.
    await editor.evaluate("window.simulateElapsed(13_000)");
    await rows.last().fill(original + " changed");
    await rows.last().blur();
    await expect.poll(async () => (await saved()).document.activeDraft.blocks.at(-1)).toMatchObject({ text: original + " changed" });
    await expect.poll(() => editor.locator("#undo").isEnabled()).toBe(true);
    await editor.locator("#undo").click();
    await expect.poll(async () => (await saved()).document.activeDraft.blocks.at(-1)).toMatchObject({ text: original });
    expect(commits).toHaveLength(0);
    release();
    expect(await capture).toBe(true);
    expect(commits).toHaveLength(1);
    expect(commits[0]?.preparedReceipt).toBe("synthetic-stash-receipt");
    await expect.poll(async () => (await saved()).document.stashResearchItems).toHaveLength(1);
    await editor.locator("#undo").click();
    await expect.poll(async () => (await saved()).document.stashResearchItems ?? []).toHaveLength(0);
  } finally {
    release();
    await browser?.close();
    await h.stop();
  }
}, 60_000);

it.each([false, true])("#2444 leaves live edits and Undo free while a saved Library file prepares (stale=%s)", async (stale) => {
  const h = await accountFixture();
  let browser: ContextBrowser | undefined;
  let release = () => {};
  try {
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: twoRowSeed(h),
    });
    browser = await launchShared();
    const editor = await editorPage(browser, h, "editor");
    const rows = editor.locator("[data-narration-editor]");
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const researchProjectId = randomUUID(), itemId = randomUUID();
    type Intent = { document: ScriptDocumentV2; expectedDocumentRevision: number; cueId: string; preparedReceipt?: string;
      placement: { rowId: string; startTokenId: string } };
    const prepares: Intent[] = [], commits: Intent[] = [];
    let arrived = () => {};
    const started = new Promise<void>(resolve => { arrived = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    await editor.route("**/authoring/research-audio-prepare", async route => {
      prepares.push(route.request().postDataJSON() as Intent);
      arrived();
      await held;
      await route.fulfill({ json: { ok: true, preparedReceipt: "synthetic-file-receipt" } });
    });
    await editor.route("**/authoring/research-audio-insert", async route => {
      const body = route.request().postDataJSON() as Intent;
      commits.push(body);
      const row = body.document.activeDraft.blocks.find(block => block.id === body.placement.rowId);
      if (row?.type !== "narration") throw new Error("Expected a narration row");
      const hash = "sha256:" + "a".repeat(64);
      await route.fulfill({ json: placePreparedRowAudioV2(body.document, body.expectedDocumentRevision, {
        kind: "place_row_audio", role: "effects", cueId: body.cueId, expectedRevision: body.expectedDocumentRevision,
        point: { kind: "word", anchor: { blockId: row.id, tokenId: body.placement.startTokenId,
          quotedWord: row.tokens.find(token => token.id === body.placement.startTokenId)!.value,
          anchorVersion: row.version, affinity: "before" } },
        sourceInFrame: 0, sourceOutFrame: 24,
      }, { mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1, contentHash: hash,
        researchSelection: { researchProjectId, sourceId: randomUUID(), sourceVersion: 1, itemId, itemVersion: 1,
          title: "Synthetic", startMs: 0, endMs: 1000, playbackHash: hash } }) });
    });
    const original = await rows.last().innerText();
    const basis = (await saved()).document.activeDraft.blocks[0];
    if (basis?.type !== "narration" || !basis.primaryVisualSequence) throw new Error("Expected selected words");
    const item = { researchProjectId, itemId, itemVersion: 1, sourceVersion: 1, role: "sound_effect" };
    const placement = { kind: "selected_words", rowId: basis.id, expectedRowVersion: basis.version,
      expectedSequenceVersion: basis.primaryVisualSequence.version,
      startTokenId: basis.tokens[0]!.id, endTokenId: basis.tokens[0]!.id };
    const pending = editor.evaluate<boolean>(`import('/app.js').then(app =>
      app.queueResearchAudioInsert(${JSON.stringify(item)}, ${JSON.stringify(placement)}))`);
    void pending.catch(() => {});
    await Promise.race([started, pending.then(result => {
      throw new Error("Placement returned before the held prepare request: " + JSON.stringify(result));
    })]);
    await rows.last().fill(original + " changed");
    await rows.last().blur();
    await expect.poll(async () => (await saved()).document.activeDraft.blocks[1]).toMatchObject({ text: original + " changed" });
    await expect.poll(() => editor.locator("#undo").isEnabled()).toBe(true);
    await editor.locator("#undo").click();
    await expect.poll(async () => (await saved()).document.activeDraft.blocks[1]).toMatchObject({ text: original });
    // Leave another accepted edit on the latest basis before the file is ready.
    const target = stale ? rows.first() : rows.last();
    const text = await target.innerText() + " retained";
    await target.fill(text);
    await target.blur();
    await expect.poll(async () => (await saved()).document.activeDraft.blocks[stale ? 0 : 1]).toMatchObject({ text });
    await expect.poll(() => editor.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");
    expect(commits).toHaveLength(0);
    release();
    expect(await pending).toBe(!stale);
    if (stale) {
      expect(await editor.locator("#save-status").innerText()).toBe("The selected narration changed. Select the words again.");
      expect(commits).toHaveLength(0);
      expect((await saved()).document.rowAudioSpans ?? []).toHaveLength(0);
    } else {
      expect(prepares).toHaveLength(1);
      expect(commits).toHaveLength(1);
      expect(commits[0]).toMatchObject({ preparedReceipt: "synthetic-file-receipt", cueId: prepares[0]!.cueId,
        placement: prepares[0]!.placement });
      await expect.poll(async () => (await saved()).document.rowAudioSpans).toMatchObject([{ id: prepares[0]!.cueId, role: "effects" }]);
      await expect.poll(() => editor.locator("#undo").isEnabled()).toBe(true);
      await editor.locator("#undo").click();
      await expect.poll(async () => (await saved()).document.rowAudioSpans ?? []).toHaveLength(0);
      expect((await saved()).document.activeDraft.blocks[1]).toMatchObject({ text });
    }
  } finally {
    release();
    await browser?.close();
    await h.stop();
  }
}, 60_000);
