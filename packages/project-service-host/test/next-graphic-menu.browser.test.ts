// #2428: the ⋯ menu on a graphic card, on the real page and saved by the real host.
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { applyRowEditV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, opened, prose, type Fixture, type Studio } from "./next-live-studio.js";

const poll = { timeout: 20_000 };
const evidence = process.env.VERA_2428_CAPTURE_DIR;
async function capture(page: Page, name: string) {
  if (!evidence) return;
  const folder = join(evidence, String(page.viewportSize()!.width));
  await mkdir(folder, { recursive: true });
  await page.screenshot({ path: join(folder, name + ".png"), animations: "disabled" });
}

const picture = () => ({ kind: "visual" as const, payloadId: randomUUID(), pictureKind: "graphic" as const,
  source: { kind: "graphic_revision" as const, graphicId: randomUUID(), revisionId: randomUUID() },
  audioPolicy: "mute" as const, framingPolicy: "contain" as const });
const graphic = () => ({ ...picture(), sourceUsage: null });
const wordless = (extra: boolean): VisualOnlyBlockV2 => {
  const id = randomUUID();
  return { type: "visual_only", id, orderKey: "row-" + id, payload: picture(), visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
    version: 1,
    ...(extra ? { additionalVisuals: [{ payload: picture(), visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } }] } : {}) };
};

/** One saved graphic of every kind: over a picture, full frame, waiting, and in rows with no words. */
async function graphics(work: (s: Studio) => Promise<void>) {
  const h = await accountFixture();
  try {
    const head = await h.documents.getDocument(h.projectId, h.actors.owner!), document = structuredClone(head.document);
    const title = narration("Nemo sang The Code"), full = narration("The harbor map fills the screen");
    const slot = full.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content") throw new Error("Missing picture");
    slot.payload = graphic();
    const waiting = narration("This picture still needs its words");
    waiting.unattachedVisuals = [{ slotId: randomUUID(), payload: graphic(), version: 1 }];
    const word = title.tokens[0]!;
    title.overlayEvents = [{ id: randomUUID(), version: 1, payload: graphic(),
      timing: { kind: "timed", durationMs: 1000, start: { kind: "word", anchor: { blockId: title.id, tokenId: word.id,
        affinity: "before", quotedWord: word.value, anchorVersion: 1 } } } }];
    document.activeDraft.blocks = [title, full, waiting, wordless(false), wordless(true)];
    const checked = validateScriptDocumentV2(document);
    expect(checked.valid, JSON.stringify(checked)).toBe(true);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: head.revision, clientMutationId: randomUUID(), document });
  } catch (error) { await h.stop(); throw error; }
  await opened(h, work);
}

const head = (h: Fixture) => h.documents.getDocument(h.projectId, h.actors.owner!);
const blocks = async (h: Fixture) => (await head(h)).document.activeDraft.blocks;
async function narrated(h: Fixture, id: string): Promise<NarrationBlockV2> {
  const row = (await blocks(h)).find(block => block.id === id);
  if (row?.type !== "narration") throw new Error("Missing narration");
  return row;
}
const threads = async (h: Fixture) => (await (await h.request(`/authoring/projects/${h.projectId}/comments`)).json() as {
  threads: { attachment: { status: string; anchor: unknown } }[] }).threads;
const card = (page: Page, id: string) => page.locator(`#z20-script [data-z33-card="${id}"]`);
const more = (page: Page, id: string) => card(page, id).locator("[data-vmore]");
const popup = (page: Page) => page.locator('[data-menu-pop][aria-label="Graphic actions"]');
const undo = (page: Page) => page.locator("[data-undo]").click();
async function reload(page: Page) {
  await page.reload();
  await page.locator('#next-frame[data-state="ready"]').waitFor();
}

/** Opens the menu by mouse, then by keyboard, and checks what it offers and that nothing says "Not available yet". */
async function offers(page: Page, id: string, expected: string[]) {
  await card(page, id).hover();
  expect(await more(page, id).evaluate(node => [node.hasAttribute("data-z33-unwired"), getComputedStyle(node, "::after").content]))
    .toEqual([false, "none"]);
  await more(page, id).click();
  const labels = () => popup(page).getByRole("menuitem").allInnerTexts();
  expect(await labels()).toEqual(expected);
  expect(await more(page, id).getAttribute("aria-label")).toBe("Visual actions: " + expected.join(", ").replace("…", ""));
  await page.keyboard.press("Escape");
  await popup(page).waitFor({ state: "detached" });
  const focused = () => more(page, id).evaluate(node => node === document.activeElement);
  expect(await focused()).toBe(true);
  for (const key of ["Enter", "Space"]) {
    await page.keyboard.press(key);
    expect(await labels()).toEqual(expected);
    await page.keyboard.press("Escape");
    await popup(page).waitFor({ state: "detached" });
    expect(await focused()).toBe(true);
  }
}
/** Picks an action with the keyboard alone, or with the mouse. */
async function pick(page: Page, id: string, action: string, keyboard = false) {
  const item = popup(page).locator(`[data-z51-action="${action}"]`);
  if (!keyboard) {
    await card(page, id).hover();
    await more(page, id).click();
    return item.click();
  }
  await more(page, id).focus();
  await page.keyboard.press("Enter");
  await popup(page).waitFor();
  for (let steps = 0; !await item.evaluate(node => node === document.activeElement); steps++) {
    if (steps > 6) throw new Error("The arrow keys never reached " + action);
    await page.keyboard.press("ArrowDown");
  }
  await page.keyboard.press("Enter");
}
/** Posts a comment from the menu, finds it again after a reload, then takes it back. */
async function comments(page: Page, h: Fixture, id: string, blockId: string, cardId = id) {
  await pick(page, id, "comment");
  await page.locator("[data-cmt-composer]").fill("Check this graphic");
  await page.locator("[data-cmt-post]").click();
  await expect.poll(() => threads(h), poll).toMatchObject([{ attachment: { status: "attached", anchor: { kind: "card", blockId, cardId } } }]);
  await reload(page);
  const marker = card(page, id).locator("[data-cmt-marker]");
  await marker.click();
  await page.locator("[data-cmt-msgs]").getByText("Check this graphic").waitFor();
  await page.locator("[data-cmt-delbtn]").click();
  await page.locator("[data-cmt-delok]").click();
  await expect.poll(() => threads(h), poll).toEqual([]);
  await marker.waitFor({ state: "hidden" });
}

const sizes = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }];

it.each(sizes)("#2428 a Lower third and another graphic over the same words: Comment and Delete act on that one only, at $width x $height", async size => {
  await graphics(async ({ h, rows, open }) => {
    const page = await open("editor", "", page => page.setViewportSize(size)), rowId = rows[0]!;
    await caret(page, rowId, 0, 9);
    await prose(page, rowId).dispatchEvent("mouseup");
    await page.locator('[data-cmt-selbtn="visual"]').click();
    await page.locator('[data-z51-selection-menu] [data-z51-action="select:graphic"]').click();
    await page.locator('[data-z73-graphic-menu] [data-z51-action="select:lower-third"]').click();
    await page.locator('[data-z72-panel] [data-f="country"]').selectOption("switzerland");
    await page.locator('[data-z72-panel] [data-f="year"]').fill("2024");
    await page.locator("[data-z72-place]").click();
    await expect.poll(async () => (await narrated(h, rowId)).overlayEvents.length, poll).toBe(2);
    await reload(page);

    const before = await narrated(h, rowId);
    const lower = before.overlayEvents.find(event => event.lowerThird)!, other = before.overlayEvents.find(event => !event.lowerThird)!;
    for (const [event, keyboard] of [[lower, true], [other, false]] as const) {
      await offers(page, event.id, ["Comment", "Delete"]);
      await card(page, event.id).hover();
      await more(page, event.id).click();
      await capture(page, event === lower ? "lower-third" : "overlay");
      await page.keyboard.press("Escape");
      await comments(page, h, event.id, rowId);
      const rest = before.overlayEvents.filter(item => item.id !== event.id);
      await pick(page, event.id, "delete", keyboard);
      await expect.poll(async () => (await narrated(h, rowId)).overlayEvents, poll).toEqual(rest);
      // The words and the picture underneath stay as they were.
      expect(await narrated(h, rowId)).toMatchObject({ text: before.text, tokens: before.tokens, primaryVisualSequence: before.primaryVisualSequence });
      await undo(page);
      await expect.poll(async () => (await narrated(h, rowId)).overlayEvents, poll).toEqual(before.overlayEvents);
      await pick(page, event.id, "delete", keyboard);
      await expect.poll(async () => (await narrated(h, rowId)).overlayEvents, poll).toEqual(rest);
      await reload(page);
      await card(page, rest[0]!.id).waitFor();
      expect(await card(page, event.id).count()).toBe(0);
      const now = await head(h), document = structuredClone(now.document);
      const row = document.activeDraft.blocks.find(block => block.id === rowId)!;
      if (row.type === "narration") row.overlayEvents = before.overlayEvents;
      await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: now.revision, clientMutationId: randomUUID(), document });
      await reload(page);
    }
  });
}, 180_000);

it.each(sizes)("#2428 full-frame and waiting graphics: Change type, Stash, Comment and Delete each save, reload and undo, at $width x $height", async size => {
  await graphics(async ({ h, rows, open }) => {
    const page = await open("editor", "", page => page.setViewportSize(size));
    for (const [rowId, where] of [[rows[1]!, "full"], [rows[2]!, "waiting"]] as const) {
      const before = await narrated(h, rowId);
      const id = where === "full" ? before.primaryVisualSequence!.slots[0]!.id : before.unattachedVisuals![0]!.slotId;
      const pictures = async () => {
        const row = await narrated(h, rowId);
        return { slots: row.primaryVisualSequence?.slots, waiting: row.unattachedVisuals ?? [] };
      };
      const original = await pictures();
      await offers(page, id, ["Change type…", "Stash", "Comment", "Delete"]);
      await card(page, id).hover();
      await more(page, id).click();
      await capture(page, where);
      await page.keyboard.press("Escape");
      await comments(page, h, id, rowId);

      const act = {
        type: async () => {
          await pick(page, id, "type", true);
          const types = page.locator('[data-menu-pop][aria-label="Change type"]');
          expect(await types.getByRole("menuitem").allInnerTexts()).not.toContain("Graphic");
          await types.locator('[data-z51-action="change:needfind"]').click();
        },
        stash: () => pick(page, id, "stash"),
        delete: () => pick(page, id, "delete", true),
      };
      const stashed = async () => ((await head(h)).document.stash ?? []).length;
      for (const [name, run] of Object.entries(act)) {
        await run();
        await expect.poll(async () => JSON.stringify(await pictures()).includes("graphic_revision"), poll).toBe(false);
        const changed = await pictures();
        if (name === "type") expect(JSON.stringify(changed)).toContain("Need to Find");
        expect(await stashed()).toBe(name === "stash" ? 1 : 0);
        const second = await page.context().newPage();
        await second.goto(page.url());
        await second.locator('#next-frame[data-state="ready"]').waitFor();
        expect(await card(second, id).count(), name).toBe(0);
        await second.close();
        await page.bringToFront();
        await undo(page);
        await expect.poll(pictures, poll).toEqual(original);
        expect(await stashed()).toBe(0);
        expect((await narrated(h, rowId)).text).toBe(before.text);
        await reload(page);
        await card(page, id).waitFor();
      }
    }
  });
}, 240_000);

it.each(sizes)("#2428 graphics in rows with no words offer only what works there, at $width x $height", async size => {
  await graphics(async ({ h, rows, open }) => {
    const page = await open("editor", "", page => page.setViewportSize(size));
    const before = await blocks(h), alone = before[3]!, pair = before[4]!;
    if (alone.type !== "visual_only" || pair.type !== "visual_only") throw new Error("Missing wordless rows");
    await offers(page, alone.id, ["Stash", "Comment"]);
    await card(page, alone.id).hover();
    await more(page, alone.id).click();
    await capture(page, "wordless");
    await page.keyboard.press("Escape");
    // One of two pictures can't be stashed without the other.
    const second = pair.additionalVisuals![0].payload.payloadId;
    await offers(page, pair.id, ["Comment"]);
    await offers(page, second, ["Comment"]);
    await comments(page, h, second, pair.id);
    await comments(page, h, alone.id, alone.id, alone.payload.payloadId);
    await pick(page, alone.id, "stash", true);
    const ids = async () => (await blocks(h)).map(block => block.id);
    await expect.poll(ids, poll).toEqual(rows.filter(id => id !== alone.id));
    await undo(page);
    await expect.poll(() => blocks(h), poll).toEqual(before);
    await reload(page);
    await card(page, alone.id).waitFor();
  });
}, 180_000);

/** Takes the graphics off a row over a new live connection, signed in as this page is. Says how the server answered. */
async function deleteLive(page: Page, projectId: string, rowId: string): Promise<string> {
  // Chromium's own import, not Vitest's transform of one.
  await page.evaluate("import('/collaboration-client.js').then(module => { window.live2428 = module; })");
  return page.evaluate(async ({ projectId, rowId }) => {
    const module = (window as unknown as { live2428: typeof import("@vera/project-collaboration/client") }).live2428;
    const headers = { "X-Vera-Authoring": "1" };
    const { csrfToken } = await (await fetch("/authoring/account", { headers })).json() as { csrfToken: string };
    const access = await (await fetch(`/authoring/projects/${projectId}/access`, { headers: { ...headers, "X-Vera-CSRF": csrfToken } })).json() as
      Parameters<typeof module.connectBrowserCollaboration>[1];
    const client = new module.CollaborationClient();
    const connection = await module.connectBrowserCollaboration(client, { ...access, projectId, csrfToken });
    await client.whenSynced();
    client.change(root => {
      const { document } = root as unknown as { document: ScriptDocumentV2 };
      const row = document.activeDraft.blocks.find(block => block.id === rowId)!;
      if (row.type === "narration") row.overlayEvents = [];
    });
    const until = Date.now() + 10_000;
    while (!client.failure && client.unsentUpdate() && Date.now() < until) await new Promise(done => setTimeout(done, 50));
    const answer = client.failure ?? (client.unsentUpdate() ? "no answer" : "saved");
    connection.close();
    return answer;
  }, { projectId, rowId });
}

it("#2428 a Viewer has no menu on any graphic card, and the server refuses the same changes sent directly", async () => {
  await graphics(async ({ h, rows, open }) => {
    const before = await head(h), all = before.document.activeDraft.blocks;
    const title = await narrated(h, rows[0]!), full = await narrated(h, rows[1]!);
    for (const size of sizes) {
      const page = await open("viewer", "", page => page.setViewportSize(size));
      const cards = page.locator("#z20-script [data-z33-card]");
      expect(await cards.count()).toBe(6);
      expect(await page.locator("#z20-script [data-z33-card] [data-vmore], [data-undo]").count()).toBe(0);
      for (let at = 0; at < 6; at++) {
        await cards.nth(at).click();
        for (const key of ["Enter", "Space"]) await cards.nth(at).press(key);
        expect(await page.locator("[data-menu-pop]").count()).toBe(0);
      }
      await cards.first().hover();
      await capture(page, "viewer");
    }
    expect(await head(h)).toEqual(before);

    // Even holding an Editor's write session.
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const send = (who: string, method: string, path: string, body: object) => h.request("/authoring" + path, who, { method,
      headers: { "content-type": "application/json", "x-vera-write-session": lease }, body: JSON.stringify(body) });
    const commands = [
      { kind: "edit_row", rowId: title.id, row: { ...title, overlayEvents: [] } },
      { kind: "stash_rows", rowIds: [all[3]!.id], bundleId: randomUUID() },
      { kind: "delete_visual", blockId: full.id, slotId: full.primaryVisualSequence!.slots[0]!.id },
      { kind: "change_visual_type", blockId: full.id, slotId: full.primaryVisualSequence!.slots[0]!.id, to: { type: "need_to_find" } },
    ];
    for (const command of commands) {
      const ask = (who: string) => send(who, "POST", "/command", { document: before.document, command,
        ...("slotId" in command ? { expectedSequenceVersion: full.primaryVisualSequence!.version } : {}) });
      // The request is a good one: an Editor's is answered with the changed script.
      const allowed = await ask("editor");
      expect(allowed.status, command.kind).toBe(200);
      expect(await allowed.json(), command.kind).toMatchObject({ ok: true });
      const denied = await ask("viewer");
      expect(denied.status, command.kind).toBe(403);
      expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
    }
    const removed = applyRowEditV2(before.document, before.document.rowEditRevision ?? 0,
      { kind: "edit_row", rowId: title.id, row: { ...title, overlayEvents: [] } });
    expect(removed.ok, JSON.stringify(removed.diagnostics)).toBe(true);
    const save = (who: string) => send(who, "PUT", `/projects/${h.projectId}/document`,
      { expectedRevision: before.revision, clientMutationId: randomUUID(), document: removed.document });
    const denied = await save("viewer");
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
    expect(await head(h)).toEqual(before);

    // The page itself saves over its live connection, so the same Delete goes over a Viewer's own.
    expect(await deleteLive(await open("viewer"), h.projectId, title.id)).toBe("action_not_allowed");
    expect(await head(h)).toEqual(before);
    expect(await deleteLive(await open("editor"), h.projectId, title.id)).toBe("saved");
    await expect.poll(async () => (await narrated(h, title.id)).overlayEvents, poll).toEqual([]);
  });
}, 120_000);
