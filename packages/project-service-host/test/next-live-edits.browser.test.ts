import { randomUUID } from "node:crypto";
import { decodeMessage } from "@vera/project-collaboration";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, opened, place, prose, savedTexts, shows, status, shareStudio, studio, texts, undoFocused, type Fixture } from "./next-live-studio.js";

const sharedStudio = shareStudio();

it("shows typing in another row, and in the same row keeps both people's words and carets", async () => {
  await studio(["one two three", "four five six"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(a, rows[0]!, 13);
    await a.keyboard.type(" from A");
    await shows(b, ["one two three from A", "four five six"]);

    // The same row, both at once, key by key.
    await caret(b, rows[0]!, 0);
    await Promise.all([a.keyboard.type(" and more", { delay: 25 }), b.keyboard.type("B says ", { delay: 30 })]);
    const both = "B says one two three from A and more";
    await shows(a, [both, "four five six"]);
    await shows(b, [both, "four five six"]);
    expect(await place(a)).toEqual([rows[0], both.length, both.length]);
    expect(await place(b)).toEqual([rows[0], 7, 7]);

    // A selection keeps the same words, in the direction it was made.
    await caret(a, rows[0]!, both.length, both.length - 4);
    await b.keyboard.type("now ");
    const later = "B says now one two three from A and more";
    await shows(a, [later, "four five six"]);
    expect(await place(a)).toEqual([rows[0], later.length, later.length - 4]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual([later, "four five six"]);
    expect([await status(a), await status(b)]).toEqual(["", ""]);
  });
}, 90_000);

// #2119: the joined words may already occur in the destination. B's caret must
// follow their original tokens, not the first equal substring or a lost row.
it.each([
  { label: "duplicate word", first: "river water and stones", offset: 26 },
  { label: "identical rows", first: "water", offset: 9 },
  { label: "distinct control", first: "river and stones", offset: 20 },
])("follows a collaborator's joined caret and saves the next keys ($label)", async ({ first, offset }) => {
  await studio([first, "water", "third row"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(b, rows[1]!, 3);
    expect(await place(b)).toEqual([rows[1], 3, 3]);
    await caret(a, rows[1]!, 0);
    await a.keyboard.press("Backspace");

    const joined = [first + "\nwater", "third row"];
    await shows(a, joined);
    await shows(b, joined);
    // No click or synthetic selection on B after the join: verify the actual
    // focused caret on the surviving row, before sending ordinary keys.
    await expect.poll(() => place(b)).toEqual([rows[0], offset, offset]);
    for (const page of [a, b]) {
      await expect.poll(() => prose(page, rows[1]!).count()).toBe(0);
      expect(await prose(page, rows[0]!).count()).toBe(1);
    }
    await b.keyboard.type("123");

    const typed = [first + "\nwat123er", "third row"];
    await shows(a, typed);
    await shows(b, typed);
    await expect.poll(() => place(b)).toEqual([rows[0], offset + 3, offset + 3]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(typed);
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(saved.document.activeDraft.blocks).toMatchObject([{ id: rows[0], text: typed[0] }, { id: rows[2], text: typed[1] }]);
    expect([await status(a), await status(b)]).toEqual(["", ""]);
  });
}, 90_000);

it("shows row edits while the other person keeps typing, with their caret, words and place on the page", async () => {
  const start = Array.from({ length: 24 }, (_, i) => `Row ${i + 1} has some words to read here`);
  await studio(start, async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    // B is reading and writing far down the page.
    await prose(b, rows[18]!).scrollIntoViewIfNeeded();
    await caret(b, rows[18]!, 6);
    const top = () => prose(b, rows[18]!).evaluate(node => Math.round(node.getBoundingClientRect().top));
    const before = await top();

    // Split, add a paragraph's worth of rows, and join, all above B, while B types.
    await caret(a, rows[0]!, 5);
    const typing = b.keyboard.type(" (B keeps on typing through every change)", { delay: 40 });
    await a.keyboard.press("Tab");
    await expect.poll(async () => (await texts(a)).slice(0, 2)).toEqual(["Row 1", "has some words to read here"]);
    await a.keyboard.type("It ");
    await typing;
    const mine = "Row 19 (B keeps on typing through every change) has some words to read here";
    const split = ["Row 1", "It has some words to read here", ...start.slice(1)].map(text => text === start[18] ? mine : text);
    await shows(b, split);
    await shows(a, split);
    const at = 6 + " (B keeps on typing through every change)".length;
    await expect.poll(() => place(b)).toEqual([rows[18], at, at]);
    await expect.poll(async () => Math.abs(await top() - before)).toBeLessThanOrEqual(2);

    // Backspace at the start joins the row again; B's caret and place stay.
    await caret(a, (await a.locator("#z20-script [data-prose]").nth(1).getAttribute("data-prose"))!, 0);
    await a.keyboard.press("Backspace");
    const joined = ["Row 1\nIt has some words to read here", ...split.slice(2)];
    await shows(a, joined);
    await shows(b, joined);
    await expect.poll(() => place(b)).toEqual([rows[18], at, at]);
    await expect.poll(async () => Math.abs(await top() - before)).toBeLessThanOrEqual(2);
    await b.keyboard.type("!");
    joined[18] = mine.slice(0, at) + "!" + mine.slice(at);
    await shows(a, joined);

    // Stash and delete rows from the row menu.
    const menu = async (rowId: string, item: string) => {
      await prose(a, rowId).hover();
      await a.locator(`[data-rowmenu="${rowId}"]`).click();
      await a.locator(`[data-cmt-rm-item="${item}"]`).click();
    };
    a.on("dialog", dialog => { void dialog.accept(); });
    await menu(rows[2]!, "stash");
    // As after a local Stash, focus lands on Undo when the action is done.
    await expect.poll(() => a.evaluate(() => document.activeElement?.hasAttribute("data-undo"))).toBe(true);
    await shows(b, joined.filter(text => text !== start[2]));
    await menu(rows[6]!, "delete");
    const left = joined.filter(text => text !== start[2] && text !== start[6]);
    await shows(b, left);
    await expect.poll(() => place(b)).toEqual([rows[18], at + 1, at + 1]);
    await expect.poll(async () => Math.abs(await top() - before)).toBeLessThanOrEqual(2);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(left);
    expect(await status(b)).toBe("");
  });
}, 120_000);

it("undoes only this person's own edits, and never a row someone else has written in", async () => {
  await studio(["alpha beta", "gamma delta"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(a, rows[0]!, 10);
    await a.keyboard.type(" mine");
    await shows(b, ["alpha beta mine", "gamma delta"]);
    await caret(b, rows[0]!, 0);
    await b.keyboard.type("Theirs ");
    await caret(b, rows[1]!, 11);
    await b.keyboard.type(" too");
    await shows(a, ["Theirs alpha beta mine", "gamma delta too"]);
    await a.keyboard.press("ControlOrMeta+z");
    await shows(a, ["Theirs alpha beta", "gamma delta too"]);
    await shows(b, ["Theirs alpha beta", "gamma delta too"]);
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await shows(b, ["Theirs alpha beta mine", "gamma delta too"]);
    await shows(a, ["Theirs alpha beta mine", "gamma delta too"]);
    // The button names this person's last step, not the last step of all.
    expect(await a.locator("[data-undo]").getAttribute("title")).toContain("Edit narration");

    // A splits a row, B writes in the new one: Undo must not take B's words away.
    await caret(a, rows[1]!, 5);
    await a.keyboard.press("Tab");
    await shows(b, ["Theirs alpha beta mine", "gamma", "delta too"]);
    const created = (await b.locator("#z20-script [data-prose]").nth(2).getAttribute("data-prose"))!;
    await caret(b, created, 9);
    await b.keyboard.type(" kept");
    const kept = ["Theirs alpha beta mine", "gamma", "delta too kept"];
    await shows(a, kept);
    await a.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => status(a)).toBe("Undo Split into new row could not be applied because the affected edit changed.");
    await shows(a, kept);
    await shows(b, kept);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(kept);
    // The refused step is gone, so A's earlier typing is next, not stuck behind it.
    expect(await a.locator("[data-undo]").getAttribute("title")).toContain("Edit narration");
    await a.keyboard.press("ControlOrMeta+z");
    const earlier = ["Theirs alpha beta", "gamma", "delta too kept"];
    await shows(a, earlier);
    await shows(b, earlier);
  });
}, 90_000);

it("never removes the other person's words with Undo or Redo, however the row came back", async () => {
  await studio(["first row", "second row"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    a.on("dialog", dialog => { void dialog.accept(); });
    const undo = (page: Page) => page.locator("[data-undo]").click();
    const settled = () => expect.poll(() => a.evaluate(() => document.activeElement?.hasAttribute("data-undo"))).toBe(true);
    const refused = (action: string) => expect.poll(() => status(a))
      .toBe(action + " could not be applied because the affected edit changed.");

    // A deletes a row and undoes it. B writes in it. A's Redo would delete it again.
    await prose(a, rows[1]!).hover();
    await a.locator(`[data-rowmenu="${rows[1]!}"]`).click();
    await a.locator('[data-cmt-rm-item="delete"]').click();
    await shows(b, ["first row"]);
    await settled();
    await undo(a);
    await shows(b, ["first row", "second row"]);
    await caret(b, rows[1]!, 10);
    await b.keyboard.type(" by B");
    await shows(a, ["first row", "second row by B"]);
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await refused("Redo Delete row");
    await shows(a, ["first row", "second row by B"]);

    // A splits a row, B writes in the new one, A deletes that and undoes twice.
    await caret(a, rows[0]!, 5);
    await a.keyboard.press("Tab");
    await shows(b, ["first", "row", "second row by B"]);
    const created = (await b.locator("#z20-script [data-prose]").nth(1).getAttribute("data-prose"))!;
    await caret(b, created, 3);
    await b.keyboard.type(" also B");
    const kept = ["first", "row also B", "second row by B"];
    await shows(a, kept);
    await prose(a, created).hover();
    await a.locator(`[data-rowmenu="${created}"]`).click();
    await a.locator('[data-cmt-rm-item="delete"]').click();
    await shows(b, ["first", "second row by B"]);
    await settled();
    await undo(a);
    await shows(b, kept);
    await undo(a);
    await refused("Undo Split into new row");
    await shows(a, kept);
    await shows(b, kept);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(kept);
  });
}, 90_000);

it.each([false, true])("#2501 refuses Undo Join when a collaborator has continued the joined paragraph (delayed: %s)", async delayed => {
  await studio(["first row", "second row"], async ({ h, rows, open }) => {
    let hold = false;
    const [a, b] = await Promise.all([open("owner", "", delayed ? page =>
      page.routeWebSocket(/\/collaboration/u, socket => {
        const server = socket.connectToServer();
        const pending: (string | Buffer)[] = [];
        server.onMessage(bytes => {
          if (hold) pending.push(bytes);
          else socket.send(bytes);
        });
        socket.onMessage(bytes => {
          server.send(bytes);
          if (hold && typeof bytes !== "string" && decodeMessage(bytes)?.type === "clientUpdate") {
            hold = false;
            for (const frame of pending) socket.send(frame);
          }
        });
      }) : undefined), open("editor")]);
    await caret(a, rows[1]!, 0);
    await a.keyboard.press("Backspace");
    const joined = "first row\nsecond row";
    await shows(b, [joined]);
    await a.locator('#next-frame[data-save="saved"]').waitFor();
    hold = delayed;
    await caret(b, rows[0]!, joined.length);
    await b.keyboard.type(". BELL-76.");
    const kept = [joined + ". BELL-76."];
    await shows(a, delayed ? [joined] : kept);
    await expect.poll(() => savedTexts(h)).toEqual(kept);
    await a.keyboard.press("ControlOrMeta+z");
    await shows(a, kept);
    await expect.poll(() => status(a)).toBe("Undo Join to previous row could not be applied because the affected edit changed.");
    await shows(b, kept);
    const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(document.activeDraft.blocks).toMatchObject([{ id: rows[0], text: kept[0] }]);
  });
}, 90_000);

it.each(["Undo", "Redo"])("#2501 %s protects a collaborator's words in Stash", async direction => {
  await studio(["first row", "second row"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    if (direction === "Undo") {
      await caret(a, rows[0]!, 5);
      await a.keyboard.press("Tab");
      await shows(b, ["first", "row", "second row"]);
    } else {
      a.on("dialog", dialog => { void dialog.accept(); });
      await rowMenu(a, rows[1]!, "delete");
      await shows(b, ["first row"]);
      await undoFocused(a);
      await a.locator("[data-undo]").click();
      await shows(b, ["first row", "second row"]);
    }
    const id = (await b.locator("#z20-script [data-prose]").nth(1).getAttribute("data-prose"))!;
    const initial = direction === "Undo" ? "row" : "second row";
    await caret(b, id, initial.length);
    await b.keyboard.type(" by B");
    await rowMenu(b, id, "stash");
    const left = direction === "Undo" ? ["first", "second row"] : ["first row"];
    await shows(a, left);
    await a.keyboard.press(direction === "Undo" ? "ControlOrMeta+z" : "ControlOrMeta+Shift+z");
    const action = direction === "Undo" ? "Undo Split into new row" : "Redo Delete row";
    await expect.poll(() => status(a)).toBe(action + " could not be applied because the affected edit changed.");
    await shows(b, left);
    for (const [page, suffix] of [[a, " A"], [b, " B"]] as const) {
      await caret(page, rows[0]!, left[0]!.length);
      await page.keyboard.type(suffix);
      left[0] += suffix;
      await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(left);
      await shows(a, left);
      await shows(b, left);
    }
    const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect(document.stashOutline).toMatchObject([{ rowId: id }]);
    expect(document.stash?.flatMap(bundle => bundle.rows)).toMatchObject([{ id, text: initial + " by B" }]);
  });
}, 90_000);

it("keeps typing made while disconnected and ends with the same script on both pages", async () => {
  await studio(["one two", "three four", "five six"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(b, rows[0]!, 7);
    await b.keyboard.type(" before");
    await shows(a, ["one two before", "three four", "five six"]);
    // Cut B off: its sockets close and it cannot get a new ticket.
    await b.route("**/collaboration-ticket", route => route.abort());
    await b.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
    await b.keyboard.type(" offline");
    await expect.poll(() => status(b)).toBe("Couldn’t save the script. Your unsaved changes are still here.");
    expect(await b.locator("[data-sync]").innerText()).toBe("Sync failed");
    await caret(a, rows[0]!, 0);
    await a.keyboard.type("Meanwhile ");
    await caret(a, rows[1]!, 5);
    await a.keyboard.press("Tab");
    await shows(a, ["Meanwhile one two before", "three", "four", "five six"]);
    await a.waitForTimeout(500);
    // Really cut off: neither page has the other's words.
    expect(await texts(b)).toEqual(["one two before offline", "three four", "five six"]);
    expect((await texts(a))[0]).toBe("Meanwhile one two before");
    await b.unroute("**/collaboration-ticket");
    const merged = ["Meanwhile one two before offline", "three", "four", "five six"];
    await expect.poll(() => texts(b), { timeout: 45_000 }).toEqual(merged);
    await shows(a, merged);
    await expect.poll(() => place(b)).toEqual([rows[0], merged[0]!.length, merged[0]!.length]);
    await expect.poll(() => status(b)).toBe("");
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(merged);
  });
}, 90_000);

/** Cut a page off: its sockets close and it cannot get a new ticket until `reconnect`. */
async function cutOff(page: Page) {
  await page.route("**/collaboration-ticket", route => route.abort());
  await page.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
}
const reconnect = (page: Page) => page.unroute("**/collaboration-ticket");
const unsaved = "Couldn’t save the script. Your unsaved changes are still here.";
const offered = (words: string) => "Input not applied; copy your pending text here: " + words;

it.each(["unsaved", "acknowledged", "ack lost"])("offers a deleted section title only if the offline rename was unsaved (%s)", async save => {
  await studio(["Before", "After"], async ({ h, open }) => {
    const owner = h.actors.owner!;
    const { document, revision } = await h.documents.getDocument(h.projectId, owner);
    const sectionId = randomUUID();
    document.activeDraft.blocks.splice(1, 0, { id: sectionId, orderKey: "middle", type: "section", title: "Middle", version: 1 });
    await h.documents.putDocument(h.projectId, owner, { document, expectedRevision: revision, clientMutationId: randomUUID() });
    let lostAck = false;
    const [a, b] = await Promise.all([open("owner"), open("editor", "", save === "ack lost" ? page =>
      page.routeWebSocket(/\/collaboration/u, socket => {
        const server = socket.connectToServer();
        server.onMessage(bytes => {
          const message = typeof bytes === "string" ? null : decodeMessage(bytes);
          if (message?.type === "status" && message.body.ackedSeq > 0) {
            // Drop the receipts, keeping the shared updates and the initial live-head broadcast.
            lostAck = true;
          } else socket.send(bytes);
        });
      }) : undefined)]);
    const heading = (page: Page) => page.locator(`[data-z20-block="${sectionId}"]`);
    const action = async (page: Page, name: "Rename" | "Delete break") => {
      await heading(page).hover();
      await heading(page).getByRole("button", { name: /^Section actions for /u }).click();
      await page.getByRole("menuitem", { name: new RegExp("^" + name, "u") }).click();
    };
    await cutOff(b);
    await action(b, "Rename");
    await b.locator("[data-secedit]").fill("Typed offline");
    await b.locator("[data-secedit]").press("Enter");
    await heading(b).getByRole("heading", { name: "Typed offline" }).waitFor();
    await expect.poll(() => status(b)).toBe(unsaved);
    if (save !== "unsaved") {
      await reconnect(b);
      await heading(a).getByRole("heading", { name: "Typed offline" }).waitFor({ timeout: 45_000 });
      await expect.poll(async () => {
        const saved = await h.documents.getDocument(h.projectId, owner);
        return saved.document.activeDraft.blocks.find(row => row.id === sectionId);
      }).toMatchObject({ title: "Typed offline" });
      if (save === "acknowledged") await b.locator('#next-frame[data-save="saved"]').waitFor();
      else {
        await expect.poll(() => lostAck).toBe(true);
        await b.locator('#next-frame[data-save="saving"]').waitFor();
      }
    }
    await action(a, "Delete break");
    await heading(a).waitFor({ state: "detached" });
    await expect.poll(() => savedTexts(h)).toEqual(["Before", "After"]);
    if (save === "unsaved") await reconnect(b);
    await heading(b).waitFor({ state: "detached", timeout: 45_000 });
    await expect.poll(() => status(b)).toBe(save === "unsaved" ? offered("Typed offline") : "");
    expect(await status(a)).toBe("");
  });
}, 90_000);

async function rowMenu(page: Page, rowId: string, item: "delete" | "stash") {
  await prose(page, rowId).hover();
  await page.locator(`[data-rowmenu="${rowId}"]`).click();
  await page.locator(`[data-cmt-rm-item="${item}"]`).click();
}
async function joinUp(page: Page, rowId: string) {
  await caret(page, rowId, 0);
  await page.keyboard.press("Backspace");
}

// #2273: the person has moved on to another row, so nothing on screen still holds the words.
it.each([
  { how: "joins", left: ["zero\none two", "three four", "five six"], act: joinUp },
  { how: "deletes", left: ["zero", "three four", "five six"], act: (a: Page, rowId: string) => rowMenu(a, rowId, "delete") },
])("offers words typed while disconnected in a row the other person $how", async ({ left, act }) => {
  await studio(["zero", "one two", "three four", "five six"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    a.on("dialog", dialog => { void dialog.accept(); });
    await cutOff(b);
    await caret(b, rows[1]!, 7);
    await b.keyboard.type(" offline");
    await caret(b, rows[2]!, 10);
    await expect.poll(() => status(b)).toBe(unsaved);
    await act(a, rows[1]!);
    await shows(a, left);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(left);
    expect(await texts(b)).toEqual(["zero", "one two offline", "three four", "five six"]);
    await reconnect(b);
    await expect.poll(() => texts(b), { timeout: 45_000 }).toEqual(left);
    await expect.poll(() => status(b)).toBe(offered("one two offline"));
    expect(await savedTexts(h)).toEqual(left);
    expect(await status(a)).toBe("");
  });
}, 90_000);

it("offers every lost row on its own line, and none that was saved", async () => {
  await studio(["zero yesterday", "one", "y", "three"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    a.on("dialog", dialog => { void dialog.accept(); });
    await cutOff(b);
    // Not in script order. "yes" also stands inside other words, which must not pass for it.
    await caret(b, rows[2]!, 1);
    await b.keyboard.type("es");
    await caret(b, rows[1]!, 3);
    await b.keyboard.type(" offline");
    await caret(b, rows[3]!, 5);
    await b.keyboard.type(" kept");
    await expect.poll(() => status(b)).toBe(unsaved);
    expect(await warnsOnLeaving(b)).toBe(true);
    await caret(a, rows[0]!, 14);
    await a.keyboard.type(" yesterday");
    await joinUp(a, rows[1]!);
    await shows(a, ["zero yesterday yesterday\none", "y", "three"]);
    await rowMenu(a, rows[2]!, "delete");
    await shows(a, ["zero yesterday yesterday\none", "three"]);
    await reconnect(b);
    const left = ["zero yesterday yesterday\none", "three kept"];
    await expect.poll(() => texts(b), { timeout: 45_000 }).toEqual(left);
    await shows(a, left);
    await expect.poll(() => status(b)).toBe(offered("one offline\nyes"));
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(left);
    expect(await warnsOnLeaving(b)).toBe(true);
  });
}, 90_000);

it("offers words typed while disconnected when the other person joins the row and undoes the join", async () => {
  await studio(["zero", "one two", "three four"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await cutOff(b);
    await caret(b, rows[1]!, 7);
    await b.keyboard.type(" offline");
    await caret(b, rows[2]!, 10);
    await joinUp(a, rows[1]!);
    await shows(a, ["zero\none two", "three four"]);
    await a.keyboard.press("ControlOrMeta+z");
    const left = ["zero", "one two", "three four"];
    await shows(a, left);
    // The row is back under its own ID, but with new text that the typing here was never part of.
    await reconnect(b);
    await expect.poll(() => texts(b), { timeout: 45_000 }).toEqual(left);
    await expect.poll(() => status(b)).toBe(offered("one two offline"));
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(left);
  });
}, 90_000);

/** Keep this page's confirmations from it while `hold`, so it cannot know what the host has stored. */
function heldConfirmations() {
  const held = { hold: false, highest: 0, dropped: 0, beforeLoad: (page: Page) => page.routeWebSocket(/\/collaboration/u, socket => {
    const server = socket.connectToServer();
    server.onMessage(bytes => {
      const message = typeof bytes === "string" ? null : decodeMessage(bytes);
      if (message?.type === "status") {
        if (held.hold && message.body.ackedSeq > held.highest) { held.dropped++; return; }
        held.highest = Math.max(held.highest, message.body.ackedSeq);
      }
      socket.send(bytes);
    });
  }) };
  return held;
}
/** B types " again" and undoes it. The host stores both, but B hears only of the typing. */
async function undoUnconfirmed(a: Page, b: Page, rowId: string, link: ReturnType<typeof heldConfirmations>, others: string[]) {
  await caret(b, rowId, 4);
  await b.keyboard.type(" again");
  await shows(a, [...others, "four again"]);
  await expect.poll(() => link.highest).toBeGreaterThan(0);
  await b.locator('#next-frame[data-save="saved"]').waitFor();
  link.hold = true;
  await b.keyboard.press("ControlOrMeta+z");
  await shows(a, [...others, "four"]);
  await expect.poll(() => link.dropped).toBeGreaterThan(0);
  await b.locator('#next-frame[data-save="saving"]').waitFor();
}
const redo = async (page: Page, row: number) => {
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(async () => (await texts(page))[row]).toBe("four again");
};
async function openAgain(h: Fixture, page: Page) {
  await page.goto(h.origin + "/next/?project=" + h.projectId);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
}

// #2604: the host can have stored an Undo that this page never heard was stored. The words read the
// same after Redo as before the Undo, and still are in no saved script.
it.each(["confirmed", "unconfirmed"])("offers words this person joined into another row or redid while disconnected, when the other person deletes that row (Undo %s)", async undo => {
  await studio(["zero", "one", "two", "three", "four"], async ({ h, rows, open }) => {
    const link = heldConfirmations();
    const [a, b] = await Promise.all([open("owner"), open("editor", "", link.beforeLoad)]);
    a.on("dialog", dialog => { void dialog.accept(); });
    if (undo === "unconfirmed") await undoUnconfirmed(a, b, rows[4]!, link, ["zero", "one", "two", "three"]);
    else {
      await caret(b, rows[4]!, 4);
      await b.keyboard.type(" again");
      await shows(a, ["zero", "one", "two", "three", "four again"]);
      await b.keyboard.press("ControlOrMeta+z");
      await shows(a, ["zero", "one", "two", "three", "four"]);
    }
    await expect.poll(() => status(b)).toBe("");
    await cutOff(b);
    await b.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(async () => (await texts(b))[4]).toBe("four again");
    await caret(b, rows[2]!, 3);
    await b.keyboard.type(" offline");
    await joinUp(b, rows[2]!);
    await expect.poll(() => texts(b)).toEqual(["zero", "one\ntwo offline", "three", "four again"]);
    await caret(b, rows[3]!, 5);
    await rowMenu(a, rows[1]!, "delete");
    await shows(a, ["zero", "two", "three", "four"]);
    await undoFocused(a);
    await rowMenu(a, rows[4]!, "delete");
    await shows(a, ["zero", "two", "three"]);
    link.hold = false;
    await reconnect(b);
    await expect.poll(() => texts(b), { timeout: 45_000 }).toEqual(["zero", "three"]);
    await expect.poll(() => status(b)).toBe(offered("one\ntwo offline\nfour again"));
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["zero", "three"]);
    // The offer is kept in this browser, and not only on the screen.
    await openAgain(h, b);
    await expect.poll(() => status(b)).toBe(offered("one\ntwo offline\nfour again"));
    expect(await savedTexts(h)).toEqual(["zero", "three"]);
  });
}, 90_000);

it("offers words redone after an unconfirmed Undo when the page is closed before it reconnects, and the row is deleted", async () => {
  await studio(["zero", "four"], async ({ h, rows, open }) => {
    const link = heldConfirmations();
    const [a, b] = await Promise.all([open("owner"), open("editor", "", link.beforeLoad)]);
    for (const page of [a, b]) page.on("dialog", dialog => { void dialog.accept(); });
    await undoUnconfirmed(a, b, rows[1]!, link, ["zero"]);
    await cutOff(b);
    await redo(b, 1);
    await expect.poll(() => status(b)).toBe(unsaved);
    await rowMenu(a, rows[1]!, "delete");
    await shows(a, ["zero"]);
    await expect.poll(() => savedTexts(h)).toEqual(["zero"]);
    await b.goto("about:blank");
    link.hold = false;
    await reconnect(b);
    for (let visit = 0; visit < 2; visit++) {
      await openAgain(h, b);
      await expect.poll(() => status(b)).toBe(offered("four again"));
      expect(await texts(b)).toEqual(["zero"]);
    }
    expect(await savedTexts(h)).toEqual(["zero"]);
  });
}, 90_000);

it("offers words redone after an unconfirmed Undo when the script is locked first", async () => {
  await studio(["zero", "four"], async ({ h, rows, open }) => {
    const link = heldConfirmations();
    const [a, b] = await Promise.all([open("owner"), open("editor", "", link.beforeLoad)]);
    b.on("dialog", dialog => { void dialog.accept(); });
    await undoUnconfirmed(a, b, rows[1]!, link, ["zero"]);
    await cutOff(b);
    await redo(b, 1);
    const response = await h.request(`/authoring/projects/${h.projectId}/script-lock`, "owner", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locked: true }) });
    expect(response.status).toBe(200);
    link.hold = false;
    await reconnect(b);
    await expect.poll(() => texts(b), { timeout: 45_000 }).toEqual(["zero", "four"]);
    await expect.poll(() => status(b)).toContain("four again");
    await openAgain(h, b);
    await expect.poll(() => status(b)).toContain("four again");
    expect(await savedTexts(h)).toEqual(["zero", "four"]);
  });
}, 90_000);

it("says nothing when typing the host stored without confirming was undone while disconnected and its row deleted", async () => {
  await studio(["zero", "four"], async ({ h, rows, open }) => {
    const link = heldConfirmations();
    const [a, b] = await Promise.all([open("owner"), open("editor", "", link.beforeLoad)]);
    a.on("dialog", dialog => { void dialog.accept(); });
    link.hold = true;
    await caret(b, rows[1]!, 4);
    await b.keyboard.type(" again");
    await shows(a, ["zero", "four again"]);
    await expect.poll(() => link.dropped).toBeGreaterThan(0);
    await cutOff(b);
    await b.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => texts(b)).toEqual(["zero", "four"]);
    await rowMenu(a, rows[1]!, "delete");
    await shows(a, ["zero"]);
    link.hold = false;
    await reconnect(b);
    await expect.poll(() => texts(b), { timeout: 45_000 }).toEqual(["zero"]);
    await b.locator('#next-frame[data-save="saved"]').waitFor();
    await b.waitForTimeout(500);
    expect(await status(b)).toBe("");
    expect(await savedTexts(h)).toEqual(["zero"]);
  });
}, 90_000);

it("says nothing when words typed while disconnected reached the script or Stash, or were undone", async () => {
  await studio(["zero", "one two", "three four", "five six"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    a.on("dialog", dialog => { void dialog.accept(); });
    await cutOff(b);
    await caret(b, rows[3]!, 8);
    await b.keyboard.type(" undone");
    await b.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => texts(b)).toEqual(["zero", "one two", "three four", "five six"]);
    await caret(b, rows[1]!, 7);
    await b.keyboard.type(" offline");
    await caret(b, rows[2]!, 10);
    await b.keyboard.type(" stashed");
    await caret(b, rows[0]!, 4);
    await expect.poll(() => status(b)).toBe(unsaved);
    await rowMenu(a, rows[3]!, "delete");
    await shows(a, ["zero", "one two", "three four"]);
    await undoFocused(a);
    // Changed in the middle too, so the row in Stash never reads exactly as it did here.
    await caret(a, rows[2]!, 5);
    await a.keyboard.type(" and");
    await rowMenu(a, rows[2]!, "stash");
    await shows(a, ["zero", "one two"]);
    await reconnect(b);
    await expect.poll(() => texts(b), { timeout: 45_000 }).toEqual(["zero", "one two offline"]);
    await expect.poll(() => status(b)).toBe("");
    // Saved now, so joining or deleting the row is an ordinary change.
    await shows(a, ["zero", "one two offline"]);
    await joinUp(a, rows[1]!);
    await shows(b, ["zero\none two offline"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["zero\none two offline"]);
    const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect((document.stash ?? []).flatMap(bundle => bundle.rows).map(row => row.type === "narration" ? row.text : row.type))
      .toEqual(["three and four stashed"]);
    await b.waitForTimeout(500);
    expect(await status(b)).toBe("");
  });
}, 90_000);

it("says nothing when a saved row is deleted while words in another row are still on their way", async () => {
  await studio(["zero", "one", "two"], async ({ h, rows, open }) => {
    // A slow link: B's messages wait here until the test lets them go.
    type Slow = Window & { slow?: (() => void)[] };
    const slowLink = async (page: Page) => {
      await page.addInitScript(() => {
        window.WebSocket = class extends window.WebSocket {
          override send(data: string | Blob | BufferSource) {
            const { slow } = window as Slow;
            if (slow) slow.push(() => { super.send(data); });
            else super.send(data);
          }
        };
      });
    };
    const [a, b] = await Promise.all([open("owner"), open("editor", "", slowLink)]);
    a.on("dialog", dialog => { void dialog.accept(); });
    await b.evaluate(() => { (window as Slow).slow = []; });
    await caret(b, rows[1]!, 3);
    await b.keyboard.type(" saved");
    const first = await b.evaluate(() => (window as Slow).slow!.length);
    await caret(b, rows[2]!, 3);
    await b.keyboard.type(" waiting");
    await b.evaluate(count => { for (const go of (window as Slow).slow!.splice(0, count)) go(); }, first);
    await shows(a, ["zero", "one saved", "two"]);
    await rowMenu(a, rows[1]!, "delete");
    await shows(b, ["zero", "two waiting"]);
    await b.evaluate(() => { const { slow } = window as Slow; delete (window as Slow).slow; for (const go of slow!) go(); });
    await shows(a, ["zero", "two waiting"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["zero", "two waiting"]);
    expect(await status(b)).toBe("");
  });
}, 90_000);

it("ends with one script after the host itself restarts while both people type", async () => {
  await studio(["one two", "three four"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(a, rows[0]!, 7);
    await caret(b, rows[1]!, 10);
    // Stopping waits for open sockets, so they are cut while it stops; the pages
    // then find nothing listening until the new host is up.
    const restarted = h.restart();
    const cut = () => { window.dispatchEvent(new Event("test-cut-sockets")); };
    await Promise.all([a.evaluate(cut), b.evaluate(cut)]);
    await Promise.all([a.keyboard.type(" through a restart of the host", { delay: 60 }),
      b.keyboard.type(" and so does this one", { delay: 80 }), restarted]);
    const both = ["one two through a restart of the host", "three four and so does this one"];
    for (const page of [a, b]) await expect.poll(() => texts(page), { timeout: 45_000 }).toEqual(both);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(both);
  });
}, 90_000);

it("lets a Viewer watch edits arrive and send none", async () => {
  await sharedStudio(["one two", "three four"], async ({ h, rows, open }) => {
    const [a, viewer] = await Promise.all([open("owner"), open("viewer")]);
    expect(await viewer.locator("#z20-script [contenteditable]").count()).toBe(0);
    await caret(a, rows[0]!, 7);
    await a.keyboard.type(" three");
    await shows(viewer, ["one two three", "three four"]);
    await caret(a, rows[1]!, 6);
    await a.keyboard.press("Tab");
    await shows(viewer, ["one two three", "three", "four"]);
    expect(await viewer.locator("#z20-script [contenteditable], [data-undo], [data-z20-gap-action]:visible").count()).toBe(0);
    await viewer.keyboard.type("nothing");
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one two three", "three", "four"]);
  });
}, 90_000);

it("shows a divider's new row and a visual change without a reload", async () => {
  await sharedStudio(["one two", "three four"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    // Add row from the divider.
    const gap = a.locator(`[data-z20-gap-from="${rows[0]!}"][data-z20-gap-to="${rows[1]!}"]`);
    await gap.hover();
    await gap.locator('[data-z20-gap-action="add-row"]').click();
    await shows(b, ["one two", "", "three four"]);
    await expect.poll(async () => (await place(a))?.[1]).toBe(0);
    await a.keyboard.type("between");
    await shows(b, ["one two", "between", "three four"]);
    // Attach a visual to words, from the selection toolbar.
    await caret(a, rows[0]!, 0, 3);
    await prose(a, rows[0]!).dispatchEvent("mouseup");
    const cards = (page: Page) => page.locator(`[data-rowband="${rows[0]!}"] [data-next-card-slot]`).evaluateAll(nodes =>
      nodes.map(node => node.getAttribute("data-next-card-slot")));
    // The row already shows its on-camera card, so wait for one more than that.
    const before = await cards(a);
    await a.locator('[data-cmt-selbtn="visual"]').click();
    await a.locator('[data-z51-selection-menu] [data-z51-action="select:placeholder"]').click();
    await expect.poll(async () => (await cards(a)).length).toBeGreaterThan(before.length);
    const mine = await cards(a);
    await expect.poll(() => cards(b), { timeout: 5_000 }).toEqual(mine);
    // One Undo takes the visual away on both pages.
    await a.locator("[data-undo]").click();
    await expect.poll(async () => (await cards(b)).length, { timeout: 5_000 }).toBeLessThan(mine.length);
    await expect.poll(() => cards(a)).toEqual(await cards(b));
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one two", "between", "three four"]);
  });
}, 90_000);

// #1178: the host saves typing after a pause, so the page is briefly ahead of the saved script.
it("opens the transition panel right after typing, once the shared script is saved", async () => {
  const h = await accountFixture();
  const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
  const document = structuredClone(saved.document);
  // Only a cut between two clips can take a transition.
  document.activeDraft.blocks = ["one two", "three four"].map(text => {
    const row = narration(text), slot = row.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content") throw new Error("Missing base picture");
    slot.payload = { kind: "visual", payloadId: randomUUID(), pictureKind: "clip", audioPolicy: "mute", framingPolicy: "contain",
      source: { kind: "media_reference", mediaReferenceId: randomUUID() }, sourceUsage: { sourceInFrame: 30 } };
    return row;
  });
  await h.documents.putDocument(h.projectId, h.actors.owner!, {
    expectedRevision: saved.revision, clientMutationId: randomUUID(), document });
  await opened(h, async ({ rows, open }) => {
    const a = await open("owner");
    await caret(a, rows[1]!, 10);
    await a.keyboard.type(" five");
    const gap = a.locator(`[data-z20-gap-from="${rows[0]!}"][data-z20-gap-to="${rows[1]!}"]`);
    await gap.hover();
    await gap.locator('[data-z20-gap-action="add-transition"]').click();
    const panel = a.locator("[data-z74-transition-panel]");
    await panel.locator('[data-z74-choice="cut"]').waitFor();
    expect(await panel.locator("[data-z74-choice]").count()).toBeGreaterThan(1);
    expect(await savedTexts(h)).toEqual(["one two", "three four five"]);
  });
}, 90_000);

it("finishes an input method's composition while the row changes under it", async () => {
  await studio(["hello world"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(b, rows[0]!, 5);
    const cdp = await b.context().newCDPSession(b);
    await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
    expect(await texts(b)).toEqual(["helloに world"]);
    await caret(a, rows[0]!, 0);
    await a.keyboard.type("Oh ");
    await caret(a, rows[0]!, 14);
    await a.keyboard.type("!");
    await shows(a, ["Oh hello world!"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["Oh hello world!"]);
    // Still composing, still untouched.
    expect(await texts(b)).toEqual(["helloに world"]);
    await cdp.send("Input.insertText", { text: "日本" });
    await shows(b, ["Oh hello日本 world!"]);
    await shows(a, ["Oh hello日本 world!"]);
    expect(await place(b)).toEqual([rows[0], 10, 10]);
  });
}, 90_000);

it("keeps the words someone was typing in a row the other person removes", async () => {
  await studio(["one two", "three four"], async ({ rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(b, rows[1]!, 10);
    await b.keyboard.type(" unsaved thought");
    await shows(a, ["one two", "three four unsaved thought"]);
    a.on("dialog", dialog => { void dialog.accept(); });
    await prose(a, rows[1]!).hover();
    await a.locator(`[data-rowmenu="${rows[1]!}"]`).click();
    await a.locator('[data-cmt-rm-item="delete"]').click();
    await shows(b, ["one two"]);
    await expect.poll(() => status(b)).toBe("Input not applied; copy your pending text here: three four unsaved thought");
  });
}, 90_000);

it("leaves an open menu alone, then catches up when it closes", async () => {
  await sharedStudio(["one two", "three four"], async ({ rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await prose(b, rows[1]!).hover();
    await b.locator(`[data-rowmenu="${rows[1]!}"]`).click();
    await b.locator('[data-cmt-rm-item="stash"]').waitFor();
    await caret(a, rows[0]!, 3);
    await a.keyboard.press("Tab");
    await expect.poll(() => texts(a)).toEqual(["one", "two", "three four"]);
    await b.waitForTimeout(1_500);
    expect(await b.locator('[data-cmt-rm-item="stash"]').isVisible()).toBe(true);
    await b.keyboard.press("Escape");
    await shows(b, ["one", "two", "three four"]);
  });
}, 90_000);

it("starts a comment on words just typed, and keeps its highlight through the other person's edits", async () => {
  await studio(["hello wide world", "second row"], async ({ rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(a, rows[0]!, 16);
    await a.keyboard.type(" again");
    await caret(a, rows[0]!, 17, 22);
    await prose(a, rows[0]!).dispatchEvent("mouseup");
    await a.locator('[data-cmt-selbtn="comment"]').click();
    await a.locator("[data-cmt-composer]").fill("About again");
    expect(await a.locator("[data-cmt-echo]").innerText()).toBe("“again”");
    // An edit arriving now must not take the unsent comment away.
    await caret(b, rows[0]!, 0);
    await b.keyboard.type("Oh ");
    await shows(a, ["Oh hello wide world again", "second row"]);
    await a.waitForTimeout(1_000);
    expect(await a.locator("[data-cmt-composer]").inputValue()).toBe("About again");
    await a.locator("[data-cmt-discard]").click();

    // Post one on the script as it now stands. Its highlight stays on its word while B types.
    await caret(a, rows[0]!, 20, 25);
    await prose(a, rows[0]!).dispatchEvent("mouseup");
    await a.locator('[data-cmt-selbtn="comment"]').click();
    await a.locator("[data-cmt-composer]").fill("Posted");
    await a.locator("[data-cmt-post]").click();
    await expect.poll(() => a.locator("[data-cmt-msgs]").innerText(), { timeout: 10_000 }).toContain("Posted");
    const highlight = () => prose(a, rows[0]!).locator("[data-z22-highlight]").allTextContents().then(all => all.join(""));
    await expect.poll(highlight).toBe("again");
    await a.locator("[data-cmt-close]").click();
    await caret(b, rows[1]!, 6);
    await b.keyboard.press("Tab");
    await shows(a, ["Oh hello wide world again", "second", "row"]);
    await expect.poll(highlight, { timeout: 8_000 }).toBe("again");
    await caret(b, rows[0]!, 0);
    await b.keyboard.type("So ");
    await shows(a, ["So Oh hello wide world again", "second", "row"]);
    await a.waitForTimeout(3_000);
    await expect.poll(highlight).toBe("again");
  });
}, 90_000);

it("stops an Editor who becomes a Viewer, and leaves their words on screen to copy", async () => {
  await studio(["one two"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(b, rows[0]!, 7);
    await b.keyboard.type(" three");
    await shows(a, ["one two three"]);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "viewer");
    await expect.poll(() => status(b), { timeout: 15_000 })
      .toBe("Your access to this script changed. Copy anything you want to keep, then reload the page.");
    await b.keyboard.type(" four");
    // The notice about their role (#1184) takes them out of the row, which redraws the page.
    await shows(b, ["one two three"]);
    await b.waitForTimeout(500);
    expect(await texts(b)).toEqual(["one two three"]);
    await a.waitForTimeout(500);
    expect(await texts(a)).toEqual(["one two three"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one two three"]);
  });
}, 90_000);

it("resumes writing on the same saved page after Editor becomes Viewer and then Editor", async () => {
  await studio(["one two", "marker"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    const chip = b.locator("[data-topline1] [data-chip]");
    const change = (role: "viewer" | "editor") =>
      h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, role);
    const originalUrl = b.url();
    let navigations = 0;
    b.on("framenavigated", frame => { if (frame === b.mainFrame()) navigations++; });
    const editable = () => prose(b, rows[0]!).evaluate(el => (el as HTMLElement).isContentEditable);
    await caret(b, rows[0]!, 7);
    await expect.poll(() => savedTexts(h)).toEqual(["one two", "marker"]);
    await expect.poll(() => status(b)).toBe("");
    const tickets: number[] = [];
    b.on("response", response => {
      if (response.url().endsWith("/collaboration-ticket")) tickets.push(response.status());
    });
    await change("viewer");
    await expect.poll(() => chip.getAttribute("aria-label"), { timeout: 15_000 }).toBe("Your role: Viewer, read only");
    await expect.poll(() => tickets.includes(200), { timeout: 15_000 }).toBe(true);
    // Leave the prose so the ordinary guarded redraw can mount read-only rows.
    await prose(b, rows[0]!).evaluate(el => (el as HTMLElement).blur());
    await caret(a, rows[1]!, 6);
    await a.keyboard.type(" V");
    await shows(b, ["one two", "marker V"]);
    await expect.poll(() => savedTexts(h)).toEqual(["one two", "marker V"]);
    await expect.poll(() => status(b)).toBe(
      "Your access to this script changed. Copy anything you want to keep, then reload the page.");
    await expect.poll(editable, { timeout: 15_000 }).toBe(false);
    await prose(b, rows[0]!).click();
    await b.keyboard.type(" refused");
    expect(await texts(b)).toEqual(["one two", "marker V"]);
    await expect.poll(() => savedTexts(h)).toEqual(["one two", "marker V"]);

    const beforePromotion = tickets.length;
    let waiting = false, release!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; });
    await b.route("**/collaboration-ticket", async route => {
      waiting = true;
      await released;
      await route.continue();
    });
    try {
      await change("editor");
      await expect.poll(() => chip.getAttribute("aria-label"), { timeout: 15_000 }).toBe("Your role: Editor");
      await expect.poll(() => waiting, { timeout: 15_000 }).toBe(true);
      // Hold the real replacement ticket beyond live-script's 2.5s initial
      // readiness wait. The verified role alone must not restore editing.
      await b.waitForTimeout(3_000);
      expect(await editable()).toBe(false);
      expect(await status(b)).toContain("Your access to this script changed");
    } finally { release(); }
    await expect.poll(() => tickets.slice(beforePromotion).includes(200), { timeout: 15_000 }).toBe(true);
    // No document edit since the Viewer redraw: readiness itself must mount
    // editable rows, rather than relying on the next collaborator's change.
    await expect.poll(() => status(b), { timeout: 15_000 }).toBe("");
    await expect.poll(editable, { timeout: 15_000 }).toBe(true);
    expect(await texts(b)).toEqual(["one two", "marker V"]);
    await expect.poll(() => savedTexts(h)).toEqual(["one two", "marker V"]);
    await caret(a, rows[1]!, 8);
    await a.keyboard.type(" E");
    await shows(b, ["one two", "marker V E"]);
    await expect.poll(() => savedTexts(h)).toEqual(["one two", "marker V E"]);
    await caret(b, rows[0]!, 7);
    expect(await place(b)).toEqual([rows[0], 7, 7]);
    await b.keyboard.type(" three");
    await shows(a, ["one two three", "marker V E"]);
    await expect.poll(() => savedTexts(h)).toEqual(["one two three", "marker V E"]);
    expect(b.url()).toBe(originalUrl);
    expect(navigations).toBe(0);
  });
}, 90_000);

it("resumes writing after a restored Editor had typed, then left the row while a Viewer", async () => {
  await studio(["one two", "marker"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    const change = (role: "viewer" | "editor") =>
      h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, role);
    const editable = () => prose(b, rows[0]!).evaluate(el => (el as HTMLElement).isContentEditable);
    await caret(b, rows[0]!, 7);
    await b.keyboard.type(" three");
    await expect.poll(() => savedTexts(h)).toEqual(["one two three", "marker"]);
    await change("viewer");
    await expect.poll(() => status(b), { timeout: 15_000 })
      .toBe("Your access to this script changed. Copy anything you want to keep, then reload the page.");
    // Leaving the row after typing redraws the whole page, this time without editable rows.
    await b.evaluate(() => { (document.activeElement as HTMLElement).blur(); });
    await expect.poll(editable).toBe(false);
    // Nobody changes the script, so only the restored access can bring the editable rows back.
    await b.waitForTimeout(1_000);
    await change("editor");
    await expect.poll(() => status(b), { timeout: 15_000 }).toBe("");
    await expect.poll(editable, { timeout: 5_000 }).toBe(true);
    await caret(b, rows[0]!, 13);
    await b.keyboard.type(" four");
    await shows(a, ["one two three four", "marker"]);
    await expect.poll(() => savedTexts(h)).toEqual(["one two three four", "marker"]);
  });
}, 90_000);

it("keeps unsent words to copy when the role changes twice while reconnecting", async () => {
  await studio(["one two"], async ({ h, rows, open }) => {
    const b = await open("editor");
    const change = (role: "editor" | "producer") =>
      h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, role);
    await b.route("**/collaboration-ticket", route => route.abort());
    await b.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
    await caret(b, rows[0]!, 7);
    await b.keyboard.type(" offline");
    await expect.poll(() => status(b)).toBe("Couldn’t save the script. Your unsaved changes are still here.");
    await change("producer");
    await b.unroute("**/collaboration-ticket");
    let changed = false;
    await b.route("**/collaboration-ticket", async route => {
      const asked = route.request().postDataJSON() as { membershipVersion: number };
      if (!changed && asked.membershipVersion === 2) { changed = true; await change("editor"); }
      await route.continue();
    });
    await b.waitForResponse(response => response.url().endsWith("/collaboration-ticket") && response.ok(), { timeout: 40_000 });
    expect(changed).toBe(true);
    await expect.poll(() => status(b)).toContain("copy your pending text here: one two offline");
    expect(await savedTexts(h)).toEqual(["one two"]);
  });
}, 90_000);

/** Type while disconnected, then change the role twice as the page reconnects. The shared script waits for `release`. */
async function heldThroughTwoChanges(h: Fixture, b: Page, typing: () => Promise<void>, meanwhile = async () => {}) {
  const change = (role: "editor" | "producer") =>
    h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, role);
  await b.route("**/collaboration-ticket", route => route.abort());
  await b.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
  await typing();
  await expect.poll(() => status(b)).toBe("Couldn’t save the script. Your unsaved changes are still here.");
  await meanwhile();
  await change("producer");
  await b.unroute("**/collaboration-ticket");
  let changed = false, waiting = false, release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  await b.route("**/collaboration-ticket", async route => {
    const { membershipVersion } = route.request().postDataJSON() as { membershipVersion: number };
    if (!changed && membershipVersion === 2) { changed = true; await change("editor"); }
    else if (membershipVersion === 3) { waiting = true; await released; }
    await route.continue();
  });
  await expect.poll(() => waiting, { timeout: 40_000 }).toBe(true);
  expect(changed).toBe(true);
  return release;
}
/** Whether closing the page brings up the browser's own leave warning. The page stays open if it does. */
async function warnsOnLeaving(page: Page) {
  const warned = page.waitForEvent("dialog", { timeout: 5_000 });
  await page.close({ runBeforeUnload: true });
  const dialog = await warned;
  const type = dialog.type();
  await dialog.dismiss();
  return type === "beforeunload";
}

it("warns before leaving while unsent words are held, then offers each row on its own line in script order", async () => {
  await studio(["one", "two"], async ({ h, rows, open }) => {
    const b = await open("editor");
    const saves = await b.evaluateHandle(() => {
      const seen: (string | undefined)[] = [], frame = document.getElementById("next-frame")!;
      new MutationObserver(() => { seen.push(frame.dataset.save); }).observe(frame, { attributeFilter: ["data-save"] });
      return seen;
    });
    // The later row first: the notice follows the script, not the order of typing.
    const release = await heldThroughTwoChanges(h, b, async () => {
      await caret(b, rows[1]!, 3);
      await b.keyboard.type(" Second line");
      await caret(b, rows[0]!, 3);
      await b.keyboard.type(" First line");
    });
    // The shared script has not arrived, so nothing can say yet which words it has.
    await b.waitForTimeout(3_000);
    expect(await status(b)).toBe("Your access to this script changed. Copy anything you want to keep.");
    expect(await warnsOnLeaving(b)).toBe(true);
    release();
    await expect.poll(() => status(b)).toContain("copy your pending text here: one First line\ntwo Second line");
    expect(await warnsOnLeaving(b)).toBe(true);
    // At no moment since the first key did the page count as saved.
    const seen = await saves.jsonValue();
    expect(seen.slice(seen.indexOf("failed"), seen.lastIndexOf("failed") + 1)).not.toContain("saved");
    expect(await savedTexts(h)).toEqual(["one", "two"]);
  });
}, 90_000);

it("offers both rows of an offline split after access changes", async () => {
  await studio(["one", "two"], async ({ h, rows, open }) => {
    const b = await open("editor");
    await caret(b, rows[1]!, 3);
    await b.keyboard.type(" saved");
    await expect.poll(() => savedTexts(h)).toEqual(["one", "two saved"]);
    await b.locator('#next-frame[data-save="saved"]').waitFor();
    const release = await heldThroughTwoChanges(h, b, async () => {
      await caret(b, rows[0]!, 3);
      await b.keyboard.type(" alpha beta");
      await caret(b, rows[0]!, 10);
      await b.keyboard.press("Tab");
      await shows(b, ["one alpha", "beta", "two saved"]);
    });
    release();
    await shows(b, ["one", "two saved"]);
    await expect.poll(() => status(b)).toMatch(/copy your pending text here: one alpha\nbeta$/u);
    expect(await savedTexts(h)).toEqual(["one", "two saved"]);
  });
}, 90_000);

it("offers no words from an offline split undone before access changes", async () => {
  await studio(["one alpha beta", "two"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    const release = await heldThroughTwoChanges(h, b, async () => {
      await caret(b, rows[0]!, 10);
      await b.keyboard.press("Tab");
      await shows(b, ["one alpha", "beta", "two"]);
      await b.keyboard.press("ControlOrMeta+z");
      await shows(b, ["one alpha beta", "two"]);
    }, async () => {
      await caret(a, rows[0]!, 0);
      await a.keyboard.type("Peer: ");
      await expect.poll(() => savedTexts(h)).toEqual(["Peer: one alpha beta", "two"]);
    });
    release();
    await shows(b, ["Peer: one alpha beta", "two"]);
    expect(await status(b)).toBe("Your access to this script changed. Copy anything you want to keep, then reload the page.");
    expect(await savedTexts(h)).toEqual(["Peer: one alpha beta", "two"]);
  });
}, 90_000);

it("offers held words unless the shared row is exactly the same, even when a longer row has them", async () => {
  await studio(["Meet", "Bring"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    const release = await heldThroughTwoChanges(h, b, async () => {
      await caret(b, rows[0]!, 4);
      await b.keyboard.type(" at noon");
      await caret(b, rows[1]!, 5);
      await b.keyboard.type(" lunch");
    }, async () => {
      await caret(a, rows[0]!, 4);
      await a.keyboard.type(" at noon by the entrance");
      await caret(a, rows[1]!, 5);
      await a.keyboard.type(" lunch");
      await expect.poll(() => savedTexts(h)).toEqual(["Meet at noon by the entrance", "Bring lunch"]);
    });
    release();
    // The identical row is not offered; the longer one is, though nothing was lost.
    await expect.poll(() => status(b)).toMatch(/copy your pending text here: Meet at noon$/u);
    expect(await savedTexts(h)).toEqual(["Meet at noon by the entrance", "Bring lunch"]);
  });
}, 90_000);

/** The words between a visual's two brackets, as this page draws them. */
const bracketed = (page: Page, rowId: string, slot: string) => prose(page, rowId).evaluate((root, id) => {
  const cap = (edge: string) => root.querySelector(`[data-z22-cap="${edge}"][data-z22-slot="${id}"]`);
  const start = cap("start"), end = cap("end");
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStartAfter(start);
  range.setEndBefore(end);
  return range.toString().trim();
}, slot);
const cardsIn = (page: Page, rowId: string) => page.locator(`[data-rowband="${rowId}"] [data-next-card-slot]`)
  .evaluateAll(nodes => nodes.map(node => node.getAttribute("data-next-card-payload")));
async function dragTo(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}
const middle = async (page: Page, selector: string) => {
  const box = (await page.locator(selector).first().boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

it("shows a dragged bracket and a dragged card while the other person types", async () => {
  await studio(["one two three four five", "six seven eight", "nine ten"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(a, rows[0]!, 0, 3);
    await prose(a, rows[0]!).dispatchEvent("mouseup");
    await a.locator('[data-cmt-selbtn="visual"]').click();
    await a.locator('[data-z51-selection-menu] [data-z51-action="select:placeholder"]').click();
    const cap = prose(a, rows[0]!).locator('[data-z22-cap="end"]').first();
    const slot = (await cap.getAttribute("data-z22-slot"))!;
    await expect.poll(() => bracketed(b, rows[0]!, slot)).toBe("one");

    // Pull the closing bracket out to the third word.
    await caret(b, rows[2]!, 8);
    let typing = b.keyboard.type(" and on", { delay: 50 });
    const word = await prose(a, rows[0]!).evaluate(root => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        const at = node.data.indexOf("three");
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 5);
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
      throw new Error("Missing word");
    });
    await dragTo(a, await middle(a, `[data-z22-cap="end"][data-z22-slot="${slot}"]`), word);
    await expect.poll(() => bracketed(b, rows[0]!, slot), { timeout: 5_000 }).toBe("one two three");
    await typing;
    expect(await bracketed(a, rows[0]!, slot)).toBe("one two three");
    await a.locator("[data-undo]").click();
    await expect.poll(() => bracketed(b, rows[0]!, slot), { timeout: 5_000 }).toBe("one");

    await expect.poll(() => bracketed(a, rows[0]!, slot)).toBe("one");
    await undoFocused(a);

    // Drag its card onto the next row.
    const payload = (await a.locator(`[data-next-card-slot="${slot}"]`).getAttribute("data-next-card-payload"))!;
    expect(await cardsIn(b, rows[1]!)).not.toContain(payload);
    await caret(b, rows[2]!, 0);
    typing = b.keyboard.type("Then ", { delay: 50 });
    await dragTo(a, await middle(a, `[data-next-card-slot="${slot}"]`), await middle(a, `[data-rowband="${rows[1]!}"] [data-rowid]`));
    await typing;
    await expect.poll(() => cardsIn(b, rows[1]!), { timeout: 5_000 }).toContain(payload);
    expect(await cardsIn(b, rows[0]!)).not.toContain(payload);
    await expect.poll(() => cardsIn(a, rows[1]!)).toContain(payload);
    const kept = ["one two three four five", "six seven eight", "Then nine ten and on"];
    await shows(a, kept);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(kept);
    expect(await status(a)).toBe("");
  });
}, 90_000);

it("leaves someone where they went to write while another change was still being drawn", async () => {
  await studio(["three four", "one two"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    // B is on a control. A's change replaces the script, and B goes into the row the
    // moment it is back, before the redraw has finished and returned focus.
    await b.locator(`[data-rowmenu="${rows[0]!}"]`).focus();
    await b.evaluate(id => {
      const find = () => document.querySelector<HTMLElement>(`[data-prose="${id}"][contenteditable]`);
      const before = find();
      new MutationObserver((_changes, observer) => {
        const now = find();
        if (!now || now === before) return;
        observer.disconnect();
        now.focus();
        document.getSelection()!.selectAllChildren(now);
        document.getSelection()!.collapseToEnd();
        document.body.dataset.went = "1";
      }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["contenteditable"] });
    }, rows[0]!);
    await caret(a, rows[1]!, 3);
    await a.keyboard.press("Tab");
    await b.locator("body[data-went]").waitFor();
    await b.keyboard.type(" five", { delay: 60 });
    await shows(a, ["three four five", "one", "two"]);
    await shows(b, ["three four five", "one", "two"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["three four five", "one", "two"]);
  });
}, 90_000);

// #2251: a minimal browser red/green oracle, independent of the visual and
// comment fixture below. On unwired main the click leaves the row unchanged.
it("#2251 trailing selection really splits into the following row", async () => {
  await sharedStudio(["one two three", "after row"], async ({ h, rows, open }) => {
    const a = await open("owner");
    await caret(a, rows[0]!, 8, 13);
    await prose(a, rows[0]!).dispatchEvent("mouseup");
    const button = a.locator('[data-cmt-selbtn="split"]');
    await button.click();
    await shows(a, ["one two", "three", "after row"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one two", "three", "after row"]);
  });
}, 90_000);

// #2251: real selected-word controls, not keyboard caret split/join, preserve
// original token IDs and visuals. Moved comments retain their thread and quote;
// automatic relocation of their highlight is deferred to #2391.
it("#2251 splits selected words and joins either edge with stable anchors, Undo/Redo and reload", async () => {
  await sharedStudio(["before row", "one two three four", "after row"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    const source = rows[1]!;
    const read = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks;
    const initial = (await read()).find(row => row.id === source);
    if (initial?.type !== "narration") throw new Error("Expected source narration");
    const tokenIds = initial.tokens.map(token => token.id);
    const select = async (id: string, from: number, to: number) => {
      await caret(a, id, from, to);
      await prose(a, id).dispatchEvent("mouseup");
    };
    const action = async (key: "split" | "joinprev" | "joinnext", keyboard = false) => {
      const button = a.locator(`[data-cmt-selbtn="${key}"]`);
      await button.waitFor();
      expect(await button.getAttribute("data-z51-unwired")).toBeNull();
      expect(await button.getAttribute("aria-disabled")).not.toBe("true");
      if (keyboard) await button.press("Enter");
      else await button.click();
    };

    await select(source, 0, 7);
    await a.locator('[data-cmt-selbtn="visual"]').click();
    await a.locator('[data-z51-selection-menu] [data-z51-action="select:placeholder"]').click();
    const picture = async (id: string) => {
      const row = (await read()).find(item => item.id === id);
      if (row?.type !== "narration") return null;
      const slot = row.primaryVisualSequence?.slots.find(slot => slot.kind === "content" &&
        slot.payload.kind === "visual" && slot.payload.pictureKind === "intentional_placeholder");
      return slot?.kind === "content" ? slot.id : null;
    };
    await expect.poll(() => picture(source), { timeout: 10_000 }).not.toBeNull();
    const originalPicture = await picture(source);
    await select(source, 4, 7);
    await a.locator('[data-cmt-selbtn="comment"]').click();
    await a.locator("[data-cmt-composer]").fill("Keep this on two");
    await a.locator("[data-cmt-post]").click();
    await expect.poll(() => a.locator("[data-cmt-msgs]").innerText(), { timeout: 10_000 }).toContain("Keep this on two");
    await a.locator("[data-cmt-close]").click();

    await select(source, 14, 18);
    await a.locator('[data-cmt-selbtn="comment"]').click();
    await a.locator("[data-cmt-composer]").fill("Keep this on four");
    await a.locator("[data-cmt-post]").click();
    await expect.poll(() => a.locator("[data-cmt-msgs]").innerText(), { timeout: 10_000 }).toContain("Keep this on four");
    await a.locator("[data-cmt-close]").click();

    const movedThreadSurvives = async (page: Page) => {
      if (!await page.locator("[data-cmt-list]").isVisible())
        await page.getByRole("button", { name: /^Comments/u }).first().click();
      await page.locator("[data-cmt-list]").waitFor();
      const orphaned = page.locator('[data-cmt-grp="orph"]');
      await orphaned.waitFor();
      if (await orphaned.getAttribute("aria-expanded") === "false") await orphaned.click();
      const thread = page.locator('[data-cmt-group="orph"] [data-cmt-item]').filter({ hasText: "“two”" });
      await expect.poll(() => thread.count()).toBe(1);
      const threadId = await thread.getAttribute("data-cmt-item");
      await thread.click();
      const panel = page.locator(`[data-cmt-panel="${threadId}"]`);
      await expect.poll(() => panel.locator("[data-cmt-echo]").innerText()).toContain("“two”");
      await expect.poll(() => panel.locator("[data-cmt-msgs]").innerText()).toContain("Keep this on two");
      await expect.poll(() => panel.getByRole("button", { name: "Reattach…" }).isVisible()).toBe(true);
      await panel.locator("[data-cmt-close]").click();
    };

    // Leading selection: the selected words become the new row ABOVE the
    // original, unlike Tab's caret split. Keyboard activation works too.
    await select(source, 0, 7);
    await action("split", true);
    const split = ["before row", "one two", "three four", "after row"];
    await shows(a, split);
    await shows(b, split);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(split);
    const created = (await read())[1]!.id;
    expect(created).not.toBe(source);
    const ids = async (id: string) => {
      const row = (await read()).find(item => item.id === id);
      return row?.type === "narration" ? row.tokens.map(token => token.id) : [];
    };
    expect(await ids(created)).toEqual(tokenIds.slice(0, 2));
    expect(await ids(source)).toEqual(tokenIds.slice(2));
    expect(await picture(created)).toBe(originalPicture);
    await expect.poll(() => prose(b, source).locator("[data-z22-highlight]").allTextContents().then(all => all.join("")))
      .toBe("four");
    await movedThreadSurvives(b);

    await a.keyboard.press("ControlOrMeta+z");
    await shows(b, ["before row", "one two three four", "after row"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["before row", "one two three four", "after row"]);
    expect(await ids(source)).toEqual(tokenIds);
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await shows(b, split);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(split);
    expect(await ids(created)).toEqual(tokenIds.slice(0, 2));

    // Join just the leading word, leaving the source row and its last token.
    await select(source, 0, 5);
    await action("joinprev");
    const partial = ["before row", "one two three", "four", "after row"];
    await shows(b, partial);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(partial);
    expect(await ids(created)).toEqual(tokenIds.slice(0, 3));
    expect(await ids(source)).toEqual(tokenIds.slice(3));

    // Whole-row selection to the following row uses a space, not the caret
    // Backspace paragraph rule, and removes the now-empty source row.
    await select(source, 0, 4);
    await action("joinnext");
    const final = ["before row", "one two three", "four after row"];
    await shows(b, final);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(final);
    expect((await read()).some(row => row.id === source)).toBe(false);
    expect((await ids(rows[2]!))[0]).toBe(tokenIds[3]);
    await a.reload();
    await a.locator('#next-frame[data-state="ready"]').waitFor();
    await shows(a, final);
    expect(await picture(created)).toBe(originalPicture);
    await movedThreadSurvives(a);

    const viewer = await open("viewer");
    await prose(viewer, created).evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
    });
    await prose(viewer, created).dispatchEvent("mouseup");
    await viewer.locator("[data-cmt-selbar]").waitFor();
    expect(await viewer.locator('[data-cmt-selbtn="split"], [data-cmt-selbtn="joinprev"], [data-cmt-selbtn="joinnext"]').count()).toBe(0);
    expect(await savedTexts(h)).toEqual(final);
  });
}, 120_000);
