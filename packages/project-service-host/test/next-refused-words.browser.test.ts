import { randomUUID } from "node:crypto";
import { applyRootChange, ProjectCollaborationService, readRoot, type JsonObject } from "@vera/project-collaboration";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { caret, narration, savedTexts, shows, status, studio, type Fixture } from "./next-live-studio.js";

// #2503: reproduce a persisted merge from before #2501 blocked new orphaned Stash entries.
// The saved revision is intact, but even an ordinary typing command now fails.
async function breakStash(h: Fixture) {
  const service = new ProjectCollaborationService(h.pool, h.auth, h.documents);
  const owner = h.actors.owner!;
  const { writeSessionId } = await service.open(h.projectId, owner);
  try {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, await service.encodeState(h.projectId));
    const before = readRoot(doc), after = structuredClone(before);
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
    await page.evaluate(({ projectId, actorId, documentId }) => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("vera-authoring-waiting-edits");
      open.onerror = () => reject(new Error("Could not open draft storage", { cause: open.error }));
      open.onsuccess = () => {
        const tx = open.result.transaction("edits", "readwrite");
        for (const scope of [{ projectId, documentId: crypto.randomUUID() }, { projectId: crypto.randomUUID(), documentId }]) {
          tx.objectStore("edits").put({ ...scope, actorId, id: crypto.randomUUID(), stamp: crypto.randomUUID(),
            refused: true, copyOnly: true, counted: true, items: [{ text: "Other script" }] });
        }
        tx.oncomplete = () => { open.result.close(); resolve(); };
        tx.onabort = () => reject(new Error("Could not seed drafts", { cause: tx.error }));
      };
    }), { projectId: h.projectId, actorId: h.actors.owner!.principalId, documentId: h.document.id });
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

it("#2503 a Producer restores over an unstorable Stash, keeps refused words and can save again", async () => {
  await studio(["nobody"], async ({ h, rows, open }) => {
    const owner = h.actors.owner!, checkpointId = randomUUID();
    const before = await h.documents.getDocument(h.projectId, owner);
    await h.documents.createCheckpoint(h.projectId, owner, { checkpointId, sourceRevision: before.revision,
      name: "Before", clientMutationId: randomUUID() });
    const changed = structuredClone(before.document);
    changed.activeDraft.blocks.push(narration("later"));
    const head = await h.documents.putDocument(h.projectId, owner, {
      expectedRevision: before.revision, clientMutationId: randomUUID(), document: changed });
    const live = await breakStash(h);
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
    await refuse(page, rows[0]!, " The buoy rang.", ["nobody", "later"]);
    await page.locator("[data-r32hist-btn]").click();
    const history = page.locator('[data-z62-history="available"]');
    await history.locator(`[data-r32cp-restore="${checkpointId}"]:enabled`).click();
    expect(await history.locator("[data-r32cp-save]:enabled").count()).toBe(0);
    await Promise.all([page.waitForEvent("load"), history.locator("[data-z62-restore-confirm]").click()]);
    await ready(page);
    const restored = await h.documents.getDocument(h.projectId, owner);
    expect(restored.revision).toBe(head.revision + 1);
    expect(restored.digest).toBe(before.digest);
    await expect.poll(() => status(page)).toContain("The buoy rang.");
    expect(await status(page)).not.toContain(warning);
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
