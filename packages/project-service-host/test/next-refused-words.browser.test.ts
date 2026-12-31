import { randomUUID } from "node:crypto";
import { applyRootChange, ProjectCollaborationService, readRoot, type JsonObject } from "@vera/project-collaboration";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, opened, savedTexts, shows, status, studio, type Fixture } from "./next-live-studio.js";

// #2503: reproduce a persisted merge from before #2501 blocked new orphaned Stash entries.
// The saved revision is intact, but even an ordinary typing command now fails.
async function breakStash(h: Fixture, liveText?: string) {
  const service = new ProjectCollaborationService(h.pool, h.auth, h.documents);
  const owner = h.actors.owner!;
  const { writeSessionId } = await service.open(h.projectId, owner);
  try {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, await service.encodeState(h.projectId));
    const before = readRoot(doc), after = structuredClone(before);
    if (liveText) {
      const row = (after.document as unknown as Fixture["document"]).activeDraft.blocks[0]!;
      Object.assign(row, { text: liveText, tokens: narration(liveText).tokens });
    }
    (after.document as JsonObject).stashOutline = [{ rowId: randomUUID(), kind: "row", sectionId: null, parentRowId: null }];
    doc.transact(() => applyRootChange(doc, before, after));
    await h.db.query("UPDATE stt_live_heads SET state_base64=$2, live_sequence=live_sequence+1," +
      " materialization='pending' WHERE project_id=$1", [h.projectId, Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64")]);
    const live = (await service.flush(h.projectId))!;
    expect(live.materialization).toBe("unstorable");
    expect(live.diagnostics).toContainEqual(expect.objectContaining({ code: "ROW_REFERENCE_INVALID" }));
    return live;
  } finally {
    await service.closeWriteSession(h.projectId, writeSessionId!);
    await service.close();
  }
}

const ready = (page: Page) => page.locator('#next-frame[data-state="ready"]').waitFor();
const warning = "Live changes cannot be saved yet";
async function refuse(page: Page, row: string, words: string, original = ["nobody"]) {
  page.on("dialog", dialog => { void dialog.accept(); });
  await expect.poll(() => status(page)).toBe(warning);
  await caret(page, row, 6);
  await page.keyboard.insertText(words);
  await expect.poll(() => status(page)).toContain(words);
  await shows(page, original);
}

async function selectWords(page: Page, words: string) {
  await page.locator("#next-status").evaluate((strip, words) => {
    const text = strip.lastChild!;
    const end = text.textContent!.length;
    document.getSelection()!.setBaseAndExtent(text, end - words.length, text, end);
  }, words);
  await page.keyboard.press("Control+c");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(words);
}

it("#2503 lets the writer read, scroll, select and copy the entire refusal at any width", async () => {
  await studio(["nobody"], async ({ h, rows, open }) => {
    await breakStash(h);
    const page = await open("owner");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const words = " " + "lighthouse".repeat(180) + " end";
    await refuse(page, rows[0]!, words);
    for (const width of [1280, 1024, 480]) {
      await page.setViewportSize({ width, height: 720 });
      const strip = page.locator("#next-status");
      await expect.poll(() => strip.evaluate(node => {
        const box = node.getBoundingClientRect();
        node.scrollTop = node.scrollHeight;
        return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
          node.scrollWidth <= node.clientWidth && node.clientHeight > 32 &&
          document.elementFromPoint(box.left + 20, box.bottom - 10) === node;
      })).toBe(true);
    }
    await selectWords(page, "nobody" + words);
  });
}, 60_000);

it("#2503 keeps one draft per row when typing refused words key by key", async () => {
  await studio(["nobody", "listen here"], async ({ h, rows, open }) => {
    await breakStash(h);
    const page = await open("owner");
    page.on("dialog", dialog => { void dialog.accept(); });
    await expect.poll(() => status(page)).toBe(warning);
    await caret(page, rows[0]!, 6);
    await page.keyboard.type(" The");
    const prefix = warning + " Input not applied; copy your pending text here: ";
    await expect.poll(() => status(page)).toBe(prefix + "nobody The");
    await caret(page, rows[1]!, 7);
    await page.keyboard.type("right ");
    await caret(page, rows[0]!, 6);
    await page.keyboard.type(" buoy rang.");
    const expected = prefix + "nobody The buoy rang.\nlisten right here";
    await expect.poll(() => status(page)).toBe(expected);
    await shows(page, ["nobody", "listen here"]);
    await page.reload();
    await ready(page);
    await expect.poll(() => status(page)).toBe(expected);
    expect(await savedTexts(h)).toEqual(["nobody", "listen here"]);
  });
}, 60_000);

async function editDraft(edit: (page: Page, row: string) => Promise<void>, expected: string, original = "nobody") {
  await studio([original], async ({ h, rows, open }) => {
    await breakStash(h);
    const page = await open("owner");
    page.on("dialog", dialog => { void dialog.accept(); });
    await expect.poll(() => status(page)).toBe(warning);
    await caret(page, rows[0]!, 6);
    await edit(page, rows[0]!);
    const notice = warning + " Input not applied; copy your pending text here: " + expected;
    await expect.poll(() => status(page)).toBe(notice);
    await shows(page, [original]);
    await page.reload();
    await ready(page);
    await expect.poll(() => status(page)).toBe(notice);
  });
}

it("#2503 draft selection extends left from the draft caret", () => editDraft(async page => {
  await page.keyboard.type(" The buoi");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.type("y rang.");
}, "nobody The buoy rang."), 60_000);

it("#2503 draft selection leaves adjacent new words intact", () => editDraft(async (page, row) => {
  await page.keyboard.type(" else");
  await page.locator(`[data-prose="${row}"]`).dblclick({ position: { x: 12, y: 10 } });
  expect(await page.evaluate(() => document.getSelection()?.toString())).toBe("nobody");
  await page.keyboard.type("no one");
}, "no one else saw it", "nobody saw it"), 60_000);

it("#2503 draft caret keeps a corrected word in order", () => editDraft(async page => {
  await page.keyboard.type(" The buoi");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("y rang.");
}, "nobody The buoy rang."), 60_000);

it("#2503 draft caret backspaces through new words into the original", () => editDraft(async page => {
  await page.keyboard.type(" saw");
  for (let i = 0; i < 8; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type(" one heardd");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(" it.");
}, "no one heard it."), 60_000);

it("#2503 draft caret follows a click earlier in the row and a return to the end", () => editDraft(async (page, row) => {
  await page.keyboard.type(" heard");
  await page.locator(`[data-prose="${row}"]`).click({ position: { x: 1, y: 10 } });
  await page.keyboard.type("Soo");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(" ");
  await page.keyboard.press("End");
  await page.keyboard.type(" it.");
}, "So nobody heard it."), 60_000);

it("#2503 draft caret keeps Return between the new words", () => editDraft(async page => {
  await page.keyboard.type(" listened,");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(".");
  await page.keyboard.press("Enter");
  await page.keyboard.type("The buoy rang.");
}, "nobody listened.\nThe buoy rang."), 60_000);

it("#2503 draft caret handles word deletion, paste and forward Delete", () => editDraft(async (page, row) => {
  await page.keyboard.type(" heard bells");
  await page.keyboard.press("Control+Backspace");
  await page.context().grantPermissions(["clipboard-write"]);
  await page.evaluate(() => navigator.clipboard.writeText("the buoy."));
  await page.keyboard.press("Control+v");
  await caret(page, row, 2);
  await page.keyboard.type(" ");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Delete");
  await page.keyboard.type("one");
}, "no one heard the buoy."), 60_000);

async function seedDrafts(page: Page, h: Fixture, legacy: boolean) {
  await page.evaluate(({ projectId, actorId, documentId, legacy }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("vera-authoring-waiting-edits");
    open.onerror = () => reject(new Error("Could not open draft storage", { cause: open.error }));
    open.onsuccess = () => {
      const tx = open.result.transaction("edits", "readwrite");
      for (const scope of legacy ? [{ projectId, documentId }] : [{ projectId, documentId: crypto.randomUUID() }, { projectId: crypto.randomUUID(), documentId }]) {
        tx.objectStore("edits").put({ ...scope, actorId, id: crypto.randomUUID(), stamp: crypto.randomUUID(),
          ...(!legacy && { refused: true }), copyOnly: true, counted: true, items: [{ text: legacy ? "Earlier words" : "Other script" }] });
      }
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onabort = () => reject(new Error("Could not seed drafts", { cause: tx.error }));
    };
  }), { legacy, projectId: h.projectId, actorId: h.actors.owner!.principalId, documentId: h.document.id });
}

it("#2503 keeps older copyOnly drafts through a keypress and another reload until copied", async () => {
  await studio(["nobody"], async ({ h, open }) => {
    await breakStash(h);
    const page = await open("owner");
    page.on("dialog", dialog => { void dialog.accept(); });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await seedDrafts(page, h, true);
    for (let visit = 0; visit < 2; visit++) {
      await page.reload();
      await ready(page);
      await expect.poll(() => status(page)).toContain("Earlier words");
      await page.keyboard.press("Shift");
    }
    await selectWords(page, "Earlier words");
    await expect.poll(() => status(page)).toBe(warning);
    await page.reload();
    await ready(page);
    expect(await status(page)).toBe(warning);
  });
}, 60_000);

it("#2503 keeps refused input across reload for its author only until a full copy", async () => {
  await studio(["nobody"], async ({ h, rows, open }) => {
    await breakStash(h);
    const page = await open("owner");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const words = " The buoy rang.";
    await refuse(page, rows[0]!, words);
    await page.reload();
    await ready(page);
    await expect.poll(() => status(page)).toContain(words);
    await selectWords(page, "rang.");
    // The same writer left copy-only drafts in a different script and project.
    await seedDrafts(page, h, false);
    const signIn = async (who: string) => {
      await page.context().addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      await page.reload();
      await ready(page);
    };
    await signIn("editor");
    expect(await status(page)).toBe(warning);
    await signIn("owner");
    await expect.poll(() => status(page)).toContain(words);
    expect(await status(page)).not.toContain("Other script");
    await selectWords(page, "nobody" + words);
    await expect.poll(() => status(page)).toBe(warning);
    await page.reload();
    await ready(page);
    expect(await status(page)).toBe(warning);
    expect(await savedTexts(h)).toEqual(["nobody"]);
  });
}, 60_000);

it.each([false, true])("#2503 a Producer restores an unstorable Stash and saves again (additional refused typing: %s)", async typed => {
  await studio(["nobody"], async ({ h, rows, open }) => {
    const owner = h.actors.owner!, checkpointId = randomUUID();
    const before = await h.documents.getDocument(h.projectId, owner);
    await h.documents.createCheckpoint(h.projectId, owner, { checkpointId, sourceRevision: before.revision,
      name: "Before", clientMutationId: randomUUID() });
    const changed = structuredClone(before.document);
    changed.activeDraft.blocks.push(narration("later"));
    const head = await h.documents.putDocument(h.projectId, owner, {
      expectedRevision: before.revision, clientMutationId: randomUUID(), document: changed });
    const live = await breakStash(h, "nobody heard the foghorn");
    const attempt = async (who: string, liveSequence: number) => h.request(
      `/authoring/projects/${h.projectId}/checkpoints/${checkpointId}/restore`, who, {
        method: "POST", headers: { "Content-Type": "application/json",
          "X-VERA-Write-Session": await h.auth.openWriteSession(h.projectId, h.actors[who]!) },
        body: JSON.stringify({ expectedRevision: head.revision, clientMutationId: randomUUID(),
          liveHead: { digest: head.digest, liveSequence } }),
      });
    expect((await attempt("editor", live.liveSequence)).status).toBe(409);
    expect((await attempt("owner", live.liveSequence - 1)).status).toBe(409);
    const page = await open("owner");
    await shows(page, ["nobody heard the foghorn", "later"]);
    if (typed) await refuse(page, rows[0]!, " The buoy rang.", ["nobody heard the foghorn", "later"]);
    await page.locator("[data-r32hist-btn]").click();
    const history = page.locator('[data-z62-history="available"]');
    await history.locator(`[data-r32cp-restore="${checkpointId}"]:enabled`).click();
    expect(await history.locator("[data-r32cp-save]:enabled").count()).toBe(0);
    await Promise.all([page.waitForEvent("load"), history.locator("[data-z62-restore-confirm]").click()]);
    await ready(page);
    const restored = await h.documents.getDocument(h.projectId, owner);
    expect(restored.revision).toBe(head.revision + 1);
    expect(restored.digest).toBe(before.digest);
    if (typed) await expect.poll(() => status(page)).toContain("The buoy rang.");
    await expect.poll(() => status(page)).toContain("nobody heard the foghorn");
    expect(await status(page)).not.toContain("later");
    expect(await status(page)).not.toContain(warning);
    await shows(page, ["nobody"]);
    await caret(page, rows[0]!, 6);
    await page.keyboard.insertText(" heard");
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["nobody heard"]);
  });
}, 60_000);

it("#2503 pasting within a line keeps one separator on each side", async () => {
  await studio(["nobodylistened"], async ({ h, rows, open }) => {
    const page = await open("owner");
    await page.context().grantPermissions(["clipboard-write"]);
    await page.evaluate(() => navigator.clipboard.writeText("  The buoy rang.   "));
    await caret(page, rows[0]!, 6);
    await page.keyboard.press("Control+v");
    await shows(page, ["nobody The buoy rang. listened"]);
    await expect.poll(() => savedTexts(h)).toEqual(["nobody The buoy rang. listened"]);
  });
}, 60_000);

it.each(["bracket deletion", "extra space"])("#2503 saves the next edit after a refused %s", async action => {
  const original = "Hello [smiling] world";
  const h = await accountFixture();
  const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
  const document = structuredClone(saved.document);
  const row = narration(original);
  Object.assign(row.tokens[1]!, { value: "smiling", startOffset: 7, endOffset: 14, spoken: false });
  document.activeDraft.blocks = [row];
  await h.documents.putDocument(h.projectId, h.actors.owner!, {
    expectedRevision: saved.revision, clientMutationId: randomUUID(), document });
  await opened(h, async ({ rows, open }) => {
    const page = await open("owner");
    page.on("dialog", dialog => { void dialog.accept(); });
    await caret(page, rows[0]!, original.indexOf("]"));
    if (action === "bracket deletion") await page.keyboard.press("Delete");
    else await page.keyboard.type(" ");
    await expect.poll(() => status(page)).toContain(action === "bracket deletion" ? "Hello [smiling world" : "Hello [smiling ] world");
    await shows(page, [original]);
    const prose = page.locator(`[data-prose="${rows[0]}"]`);
    await prose.click({ position: { x: await prose.evaluate(node => node.clientWidth - 5), y: 10 } });
    await page.keyboard.type(" again");
    const expected = [original + " again"];
    await expect.poll(() => savedTexts(h)).toEqual(expected);
    await page.reload();
    await ready(page);
    await shows(page, expected);
  });
}, 60_000);

it("#2503 keeps every word after Shift+Up in the refused draft", () => editDraft(async page => {
  await page.keyboard.type(" waited. ");
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.type("Someone rang.");
}, "nobody waited. Someone rang."), 60_000);
