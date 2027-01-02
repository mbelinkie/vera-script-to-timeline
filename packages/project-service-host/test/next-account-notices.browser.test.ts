import { randomBytes } from "node:crypto";
import { decodeMessage } from "@vera/project-collaboration";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, place, prose, savedTexts, shows, status, studio, texts, type Fixture, type Studio } from "./next-live-studio.js";

// #1184: the three account notices drawn in shell r3, on the ordinary editor with the real host.
const names = { owner: "Mira Chen", editor: "Jonah Lind", viewer: "Dana Reyes" };
const named = () => accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, names);
const people = async (rows: string[], work: (s: Studio) => Promise<void>) => studio(rows, work, await named());

const notice = (page: Page) => page.locator('[data-pop="notice"]');
const kind = (page: Page) => notice(page).getAttribute("data-notice");
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("data-notice-btn") ?? null);
const unsaved = "Couldn’t save the script. Your unsaved changes are still here.";
const reader = "You can still read this script, its comments and its history";

async function cutOff(page: Page) {
  await page.route("**/collaboration-ticket", route => route.abort());
  await page.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
}
const reconnect = (page: Page) => page.unroute("**/collaboration-ticket");
/** Close the script while still cut off, so that it cannot reconnect before it is opened again. */
async function closeAway(page: Page) {
  await page.goto("about:blank");
  await reconnect(page);
}
const become = (h: Fixture, role: "viewer" | "researcher" | "editor" | "producer") =>
  h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, role);
/** Type at the end of a row with the connection already cut, and wait until the page says so. */
async function typeAway(page: Page, row: string, at: number, words: string) {
  await caret(page, row, at);
  await page.keyboard.type(words);
  await expect.poll(() => status(page)).toBe(unsaved);
}
/** What this browser holds for later, by account. Read as a test only: the page never reads another account's. */
const held = (page: Page) => page.evaluate(() => new Promise<{
  actorId: string; items: { text: string }[]; unapplied?: string;
}[]>((resolve, reject) => {
  const open = indexedDB.open("vera-authoring-waiting-edits");
  open.onerror = () => { reject(new Error("closed")); };
  open.onsuccess = () => {
    const db = open.result;
    if (!db.objectStoreNames.contains("edits")) { db.close(); resolve([]); return; }
    const all = db.transaction("edits").objectStore("edits").getAll();
    all.onsuccess = () => { db.close(); resolve(all.result as {
      actorId: string; items: { text: string }[]; unapplied?: string;
    }[]); };
  };
}));
const heldWords = async (page: Page) => (await held(page)).flatMap(({ items }) => items.map(({ text }) => text));
const signInAs = async (h: Fixture, page: Page, who: string) => {
  await page.context().clearCookies();
  await page.context().addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
};
async function load(h: Fixture, page: Page) {
  await page.goto(h.origin + "/next/?project=" + h.projectId);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
}
/** Let a test make this browser's storage of waiting edits answer late, as a busy disk does. */
const slowStorage = async (page: Page) => { await page.addInitScript(() => {
  const open = IDBFactory.prototype.open.bind(indexedDB);
  IDBFactory.prototype.open = (name, version) => {
    const request = open(name, version), ms = Number(localStorage.getItem("test-slow-storage") ?? 0);
    if (!ms || name !== "vera-authoring-waiting-edits") return request;
    let opened: ((event: Event) => void) | null = null;
    Object.defineProperty(request, "onsuccess", { get: () => opened, set: (handler: typeof opened) => { opened = handler; } });
    request.addEventListener("success", event => { setTimeout(() => opened?.call(request, event), ms); });
    return request;
  };
}); };
const storageTakes = (page: Page, ms: number) => page.evaluate(value => { localStorage.setItem("test-slow-storage", String(value)); }, ms);
/** Leaving with unsent words still brings up the browser's own warning; this person leaves anyway. */
const leaves = (page: Page) => { page.on("dialog", dialog => { void dialog.accept(); }); };
const setLock = async (h: Fixture, locked: boolean) => {
  const response = await h.request(`/authoring/projects/${h.projectId}/script-lock`, "owner", {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locked }),
  });
  expect(response.status).toBe(200);
};
const unapplied = (page: Page) => page.getByRole("alertdialog", { name: "A kept edit couldn’t be applied" });
async function deleteLastRow(page: Page, row: string) {
  await prose(page, row).hover();
  await page.locator(`[data-rowmenu="${row}"]`).click();
  await page.locator('[data-cmt-rm-item="delete"]').click();
}
async function clearLastRow(page: Page, row: string) {
  await caret(page, row, 0, 10);
  await page.keyboard.press("Delete");
}
async function keepRowEdit(page: Page, row: string, edit = deleteLastRow, beforeClose?: () => Promise<void>) {
  leaves(page);
  await cutOff(page);
  await edit(page, row);
  await expect.poll(() => status(page)).toBe(unsaved);
  await expect.poll(() => held(page)).toEqual([expect.objectContaining({ items: [] })]);
  await beforeClose?.();
  await closeAway(page);
}

it("says who changed the role and keeps unsaved words to copy until they are discarded", async () => {
  await people(["one two", "three four"], async ({ h, rows, open }) => {
    const b = await open("editor");
    leaves(b);
    await b.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: h.origin });
    await cutOff(b);
    await typeAway(b, rows[1]!, 10, " five");
    await typeAway(b, rows[0]!, 7, " offline");
    await become(h, "viewer");
    await reconnect(b);
    await notice(b).waitFor({ timeout: 45_000 });
    const drawn = async () => {
      expect(await kind(b)).toBe("demoted");
      expect(await b.getByRole("alertdialog", { name: "Mira Chen changed your role to Viewer" }).count()).toBe(1);
      expect(await notice(b).locator("#tl-nb > span").innerText()).toBe(reader + ", but you can’t edit it now, so these 2 edits weren’t saved " +
        "or sent. These edits are kept in this browser. You can copy them before discarding them.");
      expect(await notice(b).locator("li").allInnerTexts()).toEqual(["Row 1 · “one two offline”", "Row 2 · “three four five”"]);
    };
    await drawn();
    // The words are offered here and nowhere else, and Escape cannot throw them away.
    expect(await status(b)).not.toContain("copy your pending text");
    await b.keyboard.press("Escape");
    await drawn();
    // Everything from the keyboard: Tab stays inside, Copy leaves the notice open.
    await expect.poll(() => b.evaluate(() => !!document.activeElement?.closest('[data-pop="notice"]'))).toBe(true);
    while (await focused(b) !== "copy") await b.keyboard.press("Tab");
    await b.keyboard.press("Enter");
    await expect.poll(() => notice(b).getByRole("status").innerText())
      .toBe("Copied 2 edits. They stay in this browser until you discard them.");
    expect(await b.evaluate(() => navigator.clipboard.readText())).toBe("one two offline\nthree four five");
    expect((await heldWords(b)).sort()).toEqual(["one two offline", "three four five"]);
    // They are still there after a reload.
    await load(h, b);
    await notice(b).waitFor();
    await drawn();
    await b.keyboard.press("Tab");
    expect(await focused(b)).toBe("discard");
    await b.keyboard.press("Tab");
    expect(await focused(b)).toBe("copy");
    await b.keyboard.press("Shift+Tab");
    await b.keyboard.press("Enter");
    await notice(b).waitFor({ state: "detached" });
    await expect.poll(() => heldWords(b)).toEqual([]);
    await load(h, b);
    await b.waitForTimeout(500);
    expect(await notice(b).count()).toBe(0);
    expect(await savedTexts(h)).toEqual(["one two", "three four"]);
  });
}, 120_000);

it("says who made someone a Researcher when nothing was unsaved, and Escape or OK closes it", async () => {
  await people(["one two"], async ({ h, rows, open }) => {
    const b = await open("editor");
    await caret(b, rows[0]!, 7);
    await become(h, "researcher");
    await b.getByRole("alertdialog", { name: "Mira Chen changed your role to Researcher" }).waitFor();
    expect(await notice(b).locator("#tl-nb").innerText()).toBe(reader + ".");
    // They were typing: the next key must not close a notice they have not read.
    await b.keyboard.press("Space");
    expect(await notice(b).count()).toBe(1);
    await b.keyboard.press("Tab");
    expect(await focused(b)).toBe("ok");
    await b.keyboard.press("Escape");
    await notice(b).waitFor({ state: "detached" });
    // The page is not left without a focus target.
    expect(await b.evaluate(() => document.activeElement !== document.body)).toBe(true);
    await become(h, "viewer");
    await b.getByRole("alertdialog", { name: "Mira Chen changed your role to Viewer" }).waitFor();
    // Given back the right to edit, there is nothing left to say.
    await become(h, "editor");
    await notice(b).waitFor({ state: "detached" });
  });
}, 90_000);

it("names nobody when the host cannot say who changed the role", async () => {
  await studio(["one two"], async ({ h, open }) => {
    const b = await open("editor");
    await become(h, "viewer");
    await b.getByRole("alertdialog", { name: "A Producer changed your role to Viewer" }).waitFor();
  });
}, 60_000);

it.each(["reconnect", "reload"])("#2501 offers the original offline line after a split on %s", async how => {
  await people(["one two three", "next"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await cutOff(b);
    await typeAway(b, rows[0]!, 13, " four");
    await caret(b, rows[1]!, 0);
    await caret(a, rows[0]!, 3);
    await a.keyboard.press("Tab");
    const split = ["one", "two three", "next"];
    await expect.poll(() => savedTexts(h)).toEqual(split);
    if (how === "reload") {
      leaves(b);
      await expect.poll(() => heldWords(b)).toEqual(["one two three four"]);
      await closeAway(b);
      await load(h, b);
    } else await reconnect(b);
    await expect.poll(() => texts(b), { timeout: 45_000 }).toHaveLength(3);
    await shows(b, split);
    // A live refusal and an earlier visit's held edit use different copy prompts.
    await expect.poll(() => status(b)).toBe(how === "reload"
      ? "Input not applied; copy your pending text here: one two three four"
      : "This change wasn’t saved. Copy it here: one two three four");
    await shows(a, split);
    expect(await savedTexts(h)).toEqual(split);
  });
}, 90_000);

it.each(["silent", "detected"])("#2501 reload keeps the last burst exactly once after a %s drop", async drop => {
  await people(["one two"], async ({ h, rows, open }) => {
    const page = await open("editor");
    let warned = false;
    page.on("dialog", dialog => { warned = dialog.type() === "beforeunload"; void dialog.accept(); });
    await caret(page, rows[0]!, 7);
    // Cut only this document's connection. Page routes survive reload and can
    // block the new document's first ticket or handshake before we reconnect.
    await page.evaluate(mode => {
      if (mode === "silent") {
        WebSocket.prototype.send = () => undefined;
        return;
      }
      const request = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        if (typeof input === "string" && input.endsWith("/collaboration-ticket")) throw new TypeError("Failed to fetch");
        return request(input, init);
      };
      window.dispatchEvent(new Event("test-cut-sockets"));
    }, drop);
    await page.keyboard.type(" three!");
    await page.reload({ waitUntil: "commit" });
    expect(warned).toBe(true);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one two three!"]);
    await shows(page, ["one two three!"]);
    await page.reload();
    await shows(page, ["one two three!"]);
    await expect.poll(() => held(page)).toEqual([]);
    const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(document.activeDraft.blocks).toMatchObject([{ id: rows[0], text: "one two three!" }]);
  });
}, 60_000);

it("saves waiting words after the page is opened again, and only then says so", async () => {
  await people(["one two", "three four"], async ({ h, rows, open }) => {
    let hold = false;
    const waiting: (() => void)[] = [];
    const b = await open("editor", "", page => page.routeWebSocket(/collaboration/u, ws => {
      const server = ws.connectToServer();
      ws.onMessage(message => { if (hold) waiting.push(() => { server.send(message); }); else server.send(message); });
    }));
    leaves(b);
    await cutOff(b);
    await typeAway(b, rows[0]!, 7, " offline");
    await typeAway(b, rows[1]!, 10, " too");
    await expect.poll(async () => (await heldWords(b)).length).toBe(2);
    // Somebody else goes on working meanwhile.
    const a = await open("owner");
    await caret(a, rows[0]!, 0);
    await a.keyboard.type("Meanwhile ");
    await expect.poll(async () => (await savedTexts(h))[0]).toBe("Meanwhile one two");
    await closeAway(b);
    await load(h, b);
    const merged = ["Meanwhile one two offline", "three four too"];
    await expect.poll(() => kind(b), { timeout: 20_000 }).toBe("saved");
    expect(await b.getByRole("dialog", { name: "Your edits were saved" }).count()).toBe(1);
    expect(await notice(b).locator("#tl-nb").innerText())
      .toBe("You’re signed in as Jonah Lind and can still edit this script, so VERA saved your 2 edits.");
    await shows(a, merged);
    await shows(b, merged);
    await expect.poll(() => heldWords(b)).toEqual([]);
    expect(await focused(b)).toBe("ok");
    await b.keyboard.press("Enter");
    await notice(b).waitFor({ state: "detached" });

    // The same again, with the host not answering yet: nothing is claimed.
    await cutOff(b);
    await typeAway(b, rows[1]!, 14, " again");
    // #2604: all of it is kept while still offline, not only once the connection is back.
    await expect.poll(() => heldWords(b)).toEqual(["three four too again"]);
    await b.waitForTimeout(3_200);
    hold = true;
    await reconnect(b);
    await expect.poll(() => waiting.length, { timeout: 45_000 }).toBeGreaterThan(0);
    await b.waitForTimeout(1_500);
    expect(await notice(b).count()).toBe(0);
    expect(await heldWords(b)).toEqual(["three four too again"]);
    hold = false;
    for (const send of waiting.splice(0)) send();
    await expect.poll(() => kind(b)).toBe("saved");
    expect(await notice(b).locator("#tl-nb").innerText())
      .toBe("VERA is back. You’re still signed in as Jonah Lind and can edit this script, so VERA saved your edit.");
    expect((await savedTexts(h))[1] ?? "").toContain("three four too");
    await shows(a, [merged[0]!, "three four too again"]);
  });
}, 150_000);

const recordingStatus = "**/presenter-recordings/status";
/** Type in this row so that the saved script is newer than the recording status this page has read. */
async function outrunRecordingStatus(h: Fixture, page: Page, row: string) {
  await caret(page, row, 7);
  await page.keyboard.type(" now");
  await expect.poll(() => savedTexts(h)).toEqual(["one two now"]);
  await page.locator('#next-frame[data-save="saved"]').waitFor();
}

// #2604: the page reads whether anything was recorded again only after each save. Typing just then was
// held for the recorded-sentence question, in this page's memory alone, though nothing was ever recorded.
it("keeps every word typed offline in an unrecorded script while its recording status is a save behind", async () => {
  await people(["one two"], async ({ h, rows, open }) => {
    const b = await open("editor");
    leaves(b);
    // Opened on a script that changes as it opens, so no status was ever read for what it shows.
    await cutOff(b);
    await typeAway(b, rows[0]!, 7, " now");
    await expect.poll(() => heldWords(b)).toEqual(["one two now"]);
    await closeAway(b);
    let release!: () => void, reads = 0;
    const later = new Promise<void>(resolve => { release = resolve; });
    await b.route(recordingStatus, async route => { if (++reads > 1) await later; await route.continue(); });
    await load(h, b);
    await expect.poll(() => savedTexts(h)).toEqual(["one two now"]);
    await expect.poll(() => reads).toBeGreaterThan(1);
    await cutOff(b);
    await typeAway(b, rows[0]!, 11, " and again");
    await expect.poll(() => heldWords(b)).toEqual(["one two now and again"]);
    release();
    await closeAway(b);
    await load(h, b);
    await expect.poll(() => savedTexts(h)).toEqual(["one two now and again"]);
  });
}, 60_000);

it.each(["the page reloads", "another account signs in"])("offers back words held for the recorded-sentence question when %s", async how => {
  await people(["one two"], async ({ h, rows, open }) => {
    let fail = false;
    const b = await open("editor", "", async page => {
      await page.route(recordingStatus, route => fail ? route.abort() : route.continue());
    });
    leaves(b);
    // The status cannot be read after this save, so nobody can say whether the row was recorded.
    fail = true;
    const failed = b.waitForEvent("requestfailed", request => request.url().endsWith("/presenter-recordings/status"));
    await outrunRecordingStatus(h, b, rows[0]!);
    await failed;
    await cutOff(b);
    await caret(b, rows[0]!, 11);
    await b.keyboard.type(" and again");
    await b.getByRole("region", { name: "Recorded sentence edit" }).waitFor();
    await expect.poll(async () => (await heldWords(b)).includes("one two now and again")).toBe(true);
    if (how === "another account signs in") {
      await signInAs(h, b, "owner");
      await reconnect(b);
      await b.getByRole("alertdialog", { name: "Edits from another account weren’t sent" }).waitFor({ timeout: 45_000 });
      expect(await b.content()).not.toContain("and again");
      await signInAs(h, b, "editor");
    } else await closeAway(b);
    fail = false;
    for (let visit = 0; visit < 2; visit++) {
      await load(h, b);
      await expect.poll(() => status(b)).toBe("Input not applied; copy your pending text here: one two now and again");
    }
  });
}, 90_000);

it("keeps no copy of held words once they are in the script", async () => {
  await people(["one two"], async ({ h, rows, open }) => {
    let fail = false;
    const b = await open("editor", "", async page => {
      await page.route(recordingStatus, route => fail ? route.abort() : route.continue());
    });
    leaves(b);
    fail = true;
    const failed = b.waitForEvent("requestfailed", request => request.url().endsWith("/presenter-recordings/status"));
    await outrunRecordingStatus(h, b, rows[0]!);
    await failed;
    await caret(b, rows[0]!, 11);
    await b.keyboard.type(" and again");
    await expect.poll(() => savedTexts(h)).toEqual(["one two now and again"]);
    await expect.poll(() => held(b)).toEqual([]);
    await load(h, b);
    await b.waitForTimeout(500);
    expect(await status(b)).toBe("");
  });
}, 60_000);

// #2604: storage can answer after the page stopped waiting for it and drew the script.
it("saves waiting words, and says so, when this browser's storage answers after the script is drawn", async () => {
  await people(["one two", "three four"], async ({ h, rows, open }) => {
    const b = await open("editor", "", slowStorage);
    leaves(b);
    await cutOff(b);
    await typeAway(b, rows[0]!, 7, " offline");
    await expect.poll(() => heldWords(b)).toEqual(["one two offline"]);
    await storageTakes(b, 3_500);
    await closeAway(b);
    await load(h, b);
    expect(await texts(b)).toEqual(["one two", "three four"]);
    // They may have gone on writing by then.
    await caret(b, rows[1]!, 10);
    await b.keyboard.type(" five");
    await expect.poll(() => kind(b), { timeout: 20_000 }).toBe("saved");
    await shows(b, ["one two offline", "three four five"]);
    await expect.poll(() => savedTexts(h)).toEqual(["one two offline", "three four five"]);
    await storageTakes(b, 0);
    await expect.poll(() => heldWords(b)).toEqual([]);
  });
}, 90_000);

it("adds words found late to those already waiting, when the connection was lost again meanwhile", async () => {
  await people(["one two", "three four"], async ({ h, rows, open }) => {
    const b = await open("editor", "", slowStorage);
    leaves(b);
    await cutOff(b);
    await typeAway(b, rows[0]!, 7, " offline");
    await expect.poll(() => heldWords(b)).toEqual(["one two offline"]);
    await storageTakes(b, 3_500);
    await closeAway(b);
    await load(h, b);
    await cutOff(b);
    await typeAway(b, rows[1]!, 10, " five");
    await storageTakes(b, 0);
    await expect.poll(async () => (await heldWords(b)).sort()).toEqual(["one two offline", "three four five"]);
    await b.waitForTimeout(3_500);
    await reconnect(b);
    await expect.poll(() => savedTexts(h), { timeout: 45_000 }).toEqual(["one two offline", "three four five"]);
    await shows(b, ["one two offline", "three four five"]);
    await expect.poll(() => heldWords(b)).toEqual([]);
  });
}, 90_000);

// #2604: after a reconnection the host may take a while to answer. What is typed then waits as well.
it.each(["kept in storage", "typed while storage is slow"])("keeps the last words typed after reconnecting but before the host answers, when their row is deleted and the page reloads (%s)", async how => {
  await people(["one two", "three four too"], async ({ h, rows, open }) => {
    let hold = false;
    const [a, b] = await Promise.all([open("owner"), open("editor", "", async page => {
      await slowStorage(page);
      await page.routeWebSocket(/collaboration/u, ws => {
        const server = ws.connectToServer();
        // Edits stop here while held, so the other person's changes still arrive.
        ws.onMessage(message => { if (!hold || typeof message === "string" || decodeMessage(message)?.type !== "clientUpdate") server.send(message); });
      });
    })]);
    for (const page of [a, b]) leaves(page);
    const whole = ["three four too again"];
    await cutOff(b);
    await typeAway(b, rows[1]!, 14, " ");
    await expect.poll(() => heldWords(b)).toEqual(["three four too "]);
    hold = true;
    await reconnect(b);
    await b.locator('#next-frame[data-save="saving"]').waitFor({ timeout: 45_000 });
    if (how !== "kept in storage") await storageTakes(b, 4_000);
    await b.keyboard.type("again");
    expect(await texts(b)).toEqual(["one two", ...whole]);
    if (how === "kept in storage") await expect.poll(() => heldWords(b)).toEqual(whole);
    await deleteLastRow(a, rows[1]!);
    await expect.poll(() => savedTexts(h)).toEqual(["one two"]);
    await shows(b, ["one two"]);
    await expect.poll(() => status(b)).toBe("Input not applied; copy your pending text here: " + whole[0]);
    await storageTakes(b, 0);
    await b.goto("about:blank");
    hold = false;
    await load(h, b);
    await expect.poll(() => status(b)).toBe("Input not applied; copy your pending text here: " + whole[0]);
    expect(await savedTexts(h)).toEqual(["one two"]);
  });
}, 90_000);

it("keeps text inserted in one go into an untouched row after reconnecting but before the host answers, when that row is deleted before a reload", async () => {
  await people(["one two", "three four", "five"], async ({ h, rows, open }) => {
    let hold = false;
    const [a, b] = await Promise.all([open("owner"), open("editor", "", page => page.routeWebSocket(/collaboration/u, ws => {
      const server = ws.connectToServer();
      ws.onMessage(message => { if (!hold || typeof message === "string" || decodeMessage(message)?.type !== "clientUpdate") server.send(message); });
    }))]);
    for (const page of [a, b]) leaves(page);
    await cutOff(b);
    await typeAway(b, rows[0]!, 7, " offline");
    await expect.poll(() => heldWords(b)).toEqual(["one two offline"]);
    hold = true;
    await reconnect(b);
    await b.locator('#next-frame[data-save="saving"]').waitFor({ timeout: 45_000 });
    await caret(b, rows[1]!, 10);
    // One change and no key after it: nothing later can make up for leaving this one out.
    await b.keyboard.insertText(" pasted");
    await expect.poll(() => texts(b)).toEqual(["one two offline", "three four pasted", "five"]);
    await expect.poll(() => heldWords(b)).toEqual(["one two offline", "three four pasted"]);
    await b.goto("about:blank");
    await a.bringToFront();
    await deleteLastRow(a, rows[1]!);
    await expect.poll(() => savedTexts(h)).toEqual(["one two", "five"]);
    hold = false;
    await load(h, b);
    await expect.poll(() => status(b)).toBe("Input not applied; copy your pending text here: three four pasted");
    await expect.poll(() => savedTexts(h)).toEqual(["one two offline", "five"]);
  });
}, 90_000);

it("never takes the keys of someone still typing when the connection comes back", async () => {
  await people(["one two"], async ({ h, rows, open }) => {
    const b = await open("editor");
    await cutOff(b);
    await typeAway(b, rows[0]!, 7, " off");
    await b.waitForTimeout(3_200);
    await reconnect(b);
    await notice(b).waitFor({ timeout: 45_000 });
    await b.keyboard.type("line now");
    expect(await texts(b)).toEqual(["one two offline now"]);
    expect(await place(b)).toEqual([rows[0], 19, 19]);
    expect(await notice(b).count()).toBe(1);
    // It is read out without taking focus, and leaving the text goes to it.
    expect(await b.locator("[data-notice-spoken]").getAttribute("aria-live")).toBe("polite");
    await expect.poll(() => b.locator("[data-notice-spoken]").textContent()).toContain("Your edits were saved. VERA is back.");
    await b.keyboard.press("Escape");
    await expect.poll(() => focused(b)).toBe("ok");
    await b.keyboard.press("Escape");
    await notice(b).waitFor({ state: "detached" });
    await expect.poll(() => savedTexts(h)).toEqual(["one two offline now"]);
  });
}, 90_000);

it("confirms a kept visual type change after the host saves it", async () => {
  await people(["Camera passage"], async ({ h, open }) => {
    const page = await open("editor");
    const payload = async () => {
      const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const row = document.activeDraft.blocks[0];
      const slot = row?.type === "narration" ? row.primaryVisualSequence?.slots[0] : undefined;
      return slot?.kind === "content" ? slot.payload : undefined;
    };
    leaves(page);
    await cutOff(page);
    const camera = page.locator("[data-z30-card]");
    await camera.hover();
    await camera.locator("[data-vmore]").click();
    await page.locator('[data-menu-pop] [data-z51-action="type"]').click();
    await page.locator('[data-menu-pop] [data-z51-action="change:placeholder"]').click();
    await expect.poll(() => status(page)).toBe(unsaved);
    await expect.poll(() => held(page)).toEqual([expect.objectContaining({ items: [] })]);
    expect(await payload()).toMatchObject({ kind: "on_camera" });
    await closeAway(page);

    await load(h, page);
    await expect.poll(payload).toMatchObject({ kind: "visual", pictureKind: "intentional_placeholder" });
    await expect.poll(() => kind(page)).toBe("saved");
    await page.getByRole("dialog", { name: "Your edits were saved" }).waitFor();
    await expect.poll(() => held(page)).toEqual([]);
  });
}, 60_000);

it("says when a kept edit without words cannot be applied", async () => {
  await people(["one two", "three four"], async ({ h, rows, open }) => {
    const page = await open("editor");
    await keepRowEdit(page, rows[1]!, clearLastRow);
    await setLock(h, true);
    await load(h, page);
    const refused = unapplied(page);
    await refused.waitFor();
    expect(await refused.locator("#tl-nb").innerText()).toBe("VERA couldn’t save a change kept in this browser. There are no words to copy from it.");
    await refused.getByRole("button", { name: "OK" }).click();
    await refused.waitFor({ state: "detached" });
    await expect.poll(() => held(page)).toEqual([]);
    expect(await savedTexts(h)).toEqual(["one two", "three four"]);
  });
}, 60_000);

it("says the outcome of an older kept edit without words could not be confirmed", async () => {
  await people(["one two", "three four"], async ({ h, rows, open }) => {
    const page = await open("editor");
    await keepRowEdit(page, rows[1]!, clearLastRow, () => page.evaluate(() => new Promise<void>((resolve, reject) => {
      const db = indexedDB.open("vera-authoring-waiting-edits");
      db.onerror = () => reject(new Error(db.error?.message ?? "Could not open the kept edits"));
      db.onsuccess = () => {
        const transaction = db.result.transaction("edits", "readwrite"), store = transaction.objectStore("edits");
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
          const entry = cursor.result;
          if (!entry) return;
          const record = entry.value as { wordlessRows?: unknown };
          delete record.wordlessRows;
          entry.update(record);
        };
        transaction.oncomplete = () => { db.result.close(); resolve(); };
        transaction.onabort = () => {
          db.result.close();
          reject(new Error(transaction.error?.message ?? "Could not update the kept edit"));
        };
      };
    })));
    await setLock(h, true);
    await load(h, page);
    const unknown = page.getByRole("alertdialog", { name: "A kept edit couldn’t be confirmed" });
    await unknown.waitFor();
    expect(await unapplied(page).count()).toBe(0);
    await unknown.getByRole("button", { name: "OK" }).click();
    await expect.poll(() => held(page)).toEqual([]);
    expect(await savedTexts(h)).toEqual(["one two", "three four"]);
  });
}, 60_000);

it("does not call an offline deletion saved when the owner deleted and restored the same row first", async () => {
  await people(["one two", "three four"], async ({ h, rows, open }) => {
    const editor = await open("editor");
    await keepRowEdit(editor, rows[1]!);
    const owner = await open("owner");
    leaves(owner);
    await deleteLastRow(owner, rows[1]!);
    await expect.poll(() => savedTexts(h)).toEqual(["one two"]);
    await owner.locator("[data-undo]").click();
    await expect.poll(() => savedTexts(h)).toEqual(["one two", "three four"]);
    await load(h, editor);
    await unapplied(editor).getByRole("button", { name: "OK" }).click();
    await expect.poll(() => held(editor)).toEqual([]);
    expect(await editor.getByRole("dialog", { name: "Your edits were saved" }).count()).toBe(0);
    expect(await savedTexts(h)).toEqual(["one two", "three four"]);
  });
}, 60_000);

it("checks a kept deletion against the saved script when the host's confirmation was lost before a lock", async () => {
  await people(["one two", "three four"], async ({ h, rows, open }) => {
    let loseConfirmation = false;
    const editor = await open("editor", "", page => page.routeWebSocket(/collaboration/u, ws => {
      const server = ws.connectToServer();
      server.onMessage(message => { if (!loseConfirmation) ws.send(message); });
    }));
    leaves(editor);
    loseConfirmation = true;
    await deleteLastRow(editor, rows[1]!);
    await expect.poll(() => savedTexts(h)).toEqual(["one two"]);
    await cutOff(editor);
    await expect.poll(() => held(editor)).toEqual([expect.objectContaining({ items: [] })]);
    await closeAway(editor);
    await setLock(h, true);
    loseConfirmation = false;
    await load(h, editor);
    await editor.getByRole("dialog", { name: "Your edits were saved" }).waitFor();
    await expect.poll(() => held(editor)).toEqual([]);
    expect(await unapplied(editor).count()).toBe(0);
    expect(await savedTexts(h)).toEqual(["one two"]);
  });
}, 60_000);

it("keeps a failed deletion until dismissed even if another account notice was first and the page reloads", async () => {
  await people(["one two", "three four"], async ({ h, rows, open }) => {
    const page = await open("editor");
    await keepRowEdit(page, rows[1]!);
    await signInAs(h, page, "owner");
    await load(h, page);
    const other = page.getByRole("alertdialog", { name: "Edits from another account weren’t sent" });
    await other.getByRole("button", { name: "OK" }).click();
    await cutOff(page);
    await typeAway(page, rows[0]!, 7, " owner");
    await expect.poll(() => heldWords(page)).toEqual(["one two owner"]);
    await closeAway(page);
    await setLock(h, true);
    await signInAs(h, page, "editor");
    await load(h, page);
    await other.waitFor();
    await expect.poll(async () => (await held(page)).find(edit => edit.actorId === h.actors.editor!.principalId))
      .toMatchObject({ items: [], unapplied: "failed" });
    await setLock(h, false);
    await load(h, page);
    await other.getByRole("button", { name: "OK" }).click();
    await unapplied(page).getByRole("button", { name: "OK" }).click();
    await expect.poll(() => heldWords(page)).toEqual(["one two owner"]);
    await expect.poll(async () => (await held(page)).map(edit => edit.actorId)).toEqual([h.actors.owner!.principalId]);
    expect(await savedTexts(h)).toEqual(["one two", "three four"]);
  });
}, 90_000);

it("does not say saved when one waiting edit had no place left, and keeps those words until copied", async () => {
  await people(["zero", "one two", "three four"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    leaves(b);
    a.on("dialog", dialog => { void dialog.accept(); });
    const remove = async (row: string) => {
      await a.locator(`[data-prose="${row}"]`).hover();
      await a.locator(`[data-rowmenu="${row}"]`).click();
      await a.locator('[data-cmt-rm-item="delete"]').click();
    };
    const offered = "Input not applied; copy your pending text here: ";
    await b.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const copyNotice = async (words: string) => {
      await b.locator("#next-status").evaluate(strip => document.getSelection()!.selectAllChildren(strip));
      await b.keyboard.press("Control+c");
      await expect.poll(() => b.evaluate(() => navigator.clipboard.readText())).toBe(offered + words);
      await expect.poll(() => heldWords(b)).toEqual([]);
    };
    // On the page that stayed open.
    await cutOff(b);
    await typeAway(b, rows[0]!, 4, " kept");
    await typeAway(b, rows[1]!, 7, " lost");
    await b.waitForTimeout(3_200);
    await remove(rows[1]!);
    await expect.poll(() => savedTexts(h)).toEqual(["zero", "three four"]);
    await reconnect(b);
    await expect.poll(() => status(b), { timeout: 45_000 }).toBe(offered + "one two lost");
    await expect.poll(() => savedTexts(h)).toEqual(["zero kept", "three four"]);
    await b.waitForTimeout(500);
    expect(await notice(b).count()).toBe(0);
    await copyNotice("one two lost");
    // And on one opened again.
    await load(h, b);
    await cutOff(b);
    await typeAway(b, rows[2]!, 10, " gone");
    await expect.poll(() => heldWords(b)).toEqual(["three four gone"]);
    await remove(rows[2]!);
    await expect.poll(() => savedTexts(h)).toEqual(["zero kept"]);
    await closeAway(b);
    await load(h, b);
    await expect.poll(() => status(b)).toBe(offered + "three four gone");
    expect(await notice(b).count()).toBe(0);
    expect(await savedTexts(h)).toEqual(["zero kept"]);
    // Neither a reload nor a keypress dismisses the words.
    await load(h, b);
    await expect.poll(() => status(b)).toBe(offered + "three four gone");
    await caret(b, rows[0]!, 9);
    await b.keyboard.press("ArrowLeft");
    await load(h, b);
    await expect.poll(() => status(b)).toBe(offered + "three four gone");
    await copyNotice("three four gone");
    await load(h, b);
    await b.waitForTimeout(500);
    expect([await status(b), await notice(b).count()]).toEqual(["", 0]);
  });
}, 150_000);

it("never sends or shows one account's words to another, and keeps them for the first", async () => {
  await people(["one two"], async ({ h, rows, open }) => {
    const b = await open("editor");
    leaves(b);
    await cutOff(b);
    await typeAway(b, rows[0]!, 7, " private words");
    await expect.poll(() => heldWords(b)).toEqual(["one two private words"]);
    await closeAway(b);
    // Somebody else, who may edit too, signs in on the same browser.
    await signInAs(h, b, "owner");
    await load(h, b);
    const told = async () => {
      await b.getByRole("alertdialog", { name: "Edits from another account weren’t sent" }).waitFor();
      expect(await notice(b).locator("#tl-nb").innerText()).toBe("This browser has unsaved edits from a different VERA account. " +
        "You’re signed in as Mira Chen, so they weren’t sent and aren’t shown here. They stay in this browser for that account.");
      expect(await b.content()).not.toContain("private words");
    };
    await told();
    expect(await focused(b)).toBe("ok");
    await b.keyboard.press("Escape");
    await notice(b).waitFor({ state: "detached" });
    await caret(b, rows[0]!, 7);
    await b.keyboard.type(" mine");
    await expect.poll(() => savedTexts(h)).toEqual(["one two mine"]);
    expect(await heldWords(b)).toEqual(["one two private words"]);
    // Said once for the same edits.
    await load(h, b);
    await b.waitForTimeout(500);
    expect(await notice(b).count()).toBe(0);
    // The person who wrote them gets them saved.
    await signInAs(h, b, "editor");
    await load(h, b);
    await expect.poll(() => kind(b)).toBe("saved");
    await expect.poll(async () => (await savedTexts(h))[0]).toMatch(/^one two( mine private words| private words mine)$/u);
    await expect.poll(() => heldWords(b)).toEqual([]);
  });
}, 120_000);

it("takes the words off a page left open when another account signs in, and saves them when their writer is back", async () => {
  await people(["one two"], async ({ h, rows, open }) => {
    const b = await open("editor");
    await cutOff(b);
    await typeAway(b, rows[0]!, 7, " private words");
    await expect.poll(() => heldWords(b)).toEqual(["one two private words"]);
    await signInAs(h, b, "owner");
    await reconnect(b);
    // No reload by the test: the page notices by itself, and asks nothing first.
    await b.getByRole("alertdialog", { name: "Edits from another account weren’t sent" }).waitFor({ timeout: 45_000 });
    expect(await b.content()).not.toContain("private words");
    expect(await savedTexts(h)).toEqual(["one two"]);

    // The session ends under someone with unsent words, and they sign in again in another tab.
    await signInAs(h, b, "editor");
    await load(h, b);
    await expect.poll(() => kind(b)).toBe("saved");
    await b.keyboard.press("Enter");
    await cutOff(b);
    await typeAway(b, rows[0]!, 21, " more");
    await expect.poll(async () => (await heldWords(b)).length).toBe(1);
    const session = h.sessions.get(h.cookies.editor!)!;
    h.sessions.delete(h.cookies.editor!);
    // The ended session's probe can still be on the wire when the writer returns.
    let sawRefusal!: (status: number) => void;
    let releaseRefusal!: () => void;
    const refused = new Promise<number>(resolve => { sawRefusal = resolve; });
    const deliverRefusal = new Promise<void>(resolve => { releaseRefusal = resolve; });
    await b.route("**/authoring/account", async route => {
      const response = await h.request("/authoring/account", "editor");
      sawRefusal(response.status);
      await deliverRefusal;
      await route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
    }, { times: 1 });
    try {
      await reconnect(b);
      await expect.poll(() => status(b), { timeout: 45_000 }).toContain("Your access to this script changed");
      expect(await texts(b)).toEqual(["one two private words more"]);
      expect(await refused).toBe(401);
      h.sessions.set(h.cookies.editor!, { ...session, sessionId: randomBytes(32).toString("hex"), csrfToken: randomBytes(32).toString("hex") });
      await b.evaluate(() => { window.dispatchEvent(new Event("focus")); });
    } finally { releaseRefusal(); }
    await expect.poll(() => kind(b).catch(() => null), { timeout: 20_000 }).toBe("saved");
    await expect.poll(() => savedTexts(h)).toEqual(["one two private words more"]);
  });
}, 150_000);

it("only offers to copy a kept edit the host refuses, so it cannot stop later saving", async () => {
  await people(["one two"], async ({ h, rows, open }) => {
    const b = await open("editor");
    leaves(b);
    // The host knows this page's edits as the Editor's from the first one it stores.
    await caret(b, rows[0]!, 0);
    await b.keyboard.type("So ");
    await expect.poll(() => savedTexts(h)).toEqual(["So one two"]);
    await cutOff(b);
    await typeAway(b, rows[0]!, 10, " refused");
    await expect.poll(() => heldWords(b)).toEqual(["So one two refused"]);
    // Damaged storage: the record claims to be somebody else's. The host still knows who wrote it.
    const owner = h.actors.owner!.principalId;
    await b.evaluate(actorId => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("vera-authoring-waiting-edits");
      open.onsuccess = () => {
        const change = open.result.transaction("edits", "readwrite"), store = change.objectStore("edits"), all = store.getAll();
        all.onsuccess = () => { store.clear(); store.put({ ...(all.result as object[])[0], actorId }); };
        change.oncomplete = () => { open.result.close(); resolve(); };
        change.onabort = () => { reject(new Error("aborted")); };
      };
    }), owner);
    await closeAway(b);
    await signInAs(h, b, "owner");
    await load(h, b);
    await expect.poll(() => status(b)).toBe(unsaved);
    await b.waitForTimeout(500);
    expect(await notice(b).count()).toBe(0);
    expect(await savedTexts(h)).toEqual(["So one two"]);
    await load(h, b);
    await expect.poll(() => status(b)).toBe("Input not applied; copy your pending text here: So one two refused");
    await caret(b, rows[0]!, 10);
    await b.keyboard.type(" fine");
    await expect.poll(() => savedTexts(h)).toEqual(["So one two fine"]);
  });
}, 90_000);

it("keeps what a second tab goes on typing while the first tab's edits go through, and never says saved for part of them", async () => {
  await people(["one two", "three four"], async ({ h, rows, open }) => {
    const b = await open("editor");
    leaves(b);
    await cutOff(b);
    await typeAway(b, rows[0]!, 7, " first");
    await expect.poll(() => heldWords(b)).toEqual(["one two first"]);
    const second = await b.context().newPage();
    let hold = true;
    const waiting: (() => void)[] = [];
    await second.routeWebSocket(/collaboration/u, ws => {
      const server = ws.connectToServer();
      ws.onMessage(message => { if (hold) waiting.push(() => { server.send(message); }); else server.send(message); });
      ws.onClose(() => undefined);
      setTimeout(() => { /* the first messages open the script */ if (hold) { hold = false; for (const send of waiting.splice(0)) send(); } }, 1_500);
    });
    await load(h, second);
    // Meanwhile the first tab, still cut off, has more.
    await caret(b, rows[1]!, 10);
    await b.keyboard.type(" later");
    await expect.poll(async () => (await heldWords(b)).includes("three four later")).toBe(true);
    await expect.poll(() => savedTexts(h)).toEqual(["one two first", "three four"]);
    await b.waitForTimeout(500);
    expect(await heldWords(b)).toEqual(["one two first", "three four later"]);
    await closeAway(b);
    await second.close();
    await load(h, b);
    await expect.poll(() => savedTexts(h)).toEqual(["one two first", "three four later"]);
    await expect.poll(() => heldWords(b)).toEqual([]);
  });
}, 90_000);

it("forgets discarded words even when the role changed again meanwhile, and says when a change had no words", async () => {
  await people(["one two", "three four"], async ({ h, rows, open }) => {
    const b = await open("editor");
    leaves(b);
    await cutOff(b);
    await typeAway(b, rows[0]!, 7, " offline");
    await become(h, "viewer");
    await reconnect(b);
    await notice(b).waitFor({ timeout: 45_000 });
    await become(h, "researcher");
    await b.getByRole("alertdialog", { name: "Mira Chen changed your role to Researcher" }).waitFor();
    expect(await notice(b).locator("li").allInnerTexts()).toEqual(["Row 1 · “one two offline”"]);
    await notice(b).locator('[data-notice-btn="discard"]').click();
    await expect.poll(() => heldWords(b)).toEqual([]);
    expect(await held(b)).toEqual([]);

    await become(h, "editor");
    await load(h, b);
    await cutOff(b);
    await caret(b, rows[1]!, 0, 10);
    await b.keyboard.press("Delete");
    await expect.poll(() => status(b)).toBe(unsaved);
    await become(h, "viewer");
    await reconnect(b);
    await notice(b).waitFor({ timeout: 45_000 });
    expect(await notice(b).locator("#tl-nb").innerText()).toBe(reader + ", but you can’t edit it now, so these edits weren’t saved or sent.");
    await b.keyboard.press("Escape");
    await expect.poll(() => held(b)).toEqual([]);
    expect(await savedTexts(h)).toEqual(["one two", "three four"]);
  });
}, 120_000);
