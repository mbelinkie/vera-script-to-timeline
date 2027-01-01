import { randomUUID } from "node:crypto";
import { ProjectCommentService } from "@vera/project-documents";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { boundPrimaryFixture } from "../../contracts/test/issue-367-fixture.js";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, opened, place, prose, savedTexts, shows, status, studio, undoFocused, type Fixture } from "./next-live-studio.js";

// #1278, #1075 and #1351 with #1979: the comment features while two people have the same
// script open and it is redrawn under them, by the other person's edit and by their own Undo.

type Saved = { commentRevision: number; threads: { id: string; type: string; messages: { id: string; body: string }[] }[] };
const saved = async (h: Fixture) => await (await h.request("/authoring/projects/" + h.projectId + "/comments")).json() as Saved;
/** A saved thread, by whoever `who` is: on a whole row, or on some of its words. */
async function thread(h: Fixture, rowId: string, bodies: [who: string, body: string][], words?: { quote: string; type?: string }) {
  const service = new ProjectCommentService(h.pool, h.auth), threadId = randomUUID(), messages: string[] = [];
  const row = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.find(block => block.id === rowId)!;
  if (row.type !== "narration") throw new Error("Not a spoken row");
  const start = words ? row.text.indexOf(words.quote) : 0;
  const tokens = row.tokens.filter(token => words && token.startOffset >= start && token.endOffset <= start + words.quote.length);
  for (const [index, [who, body]] of bodies.entries()) {
    const messageId = randomUUID(), common = { threadId, messageId, body, mentionActorIds: [] };
    await service.applyOperation(h.projectId, h.actors[who]!, { expectedCommentRevision: (await saved(h)).commentRevision, clientMutationId: randomUUID(),
      operation: index ? { kind: "reply", ...common } : { kind: "create", ...common, ...(words?.type && { type: words.type }),
        anchor: words ? { kind: "text", blockId: rowId, startTokenId: tokens[0]!.id, endTokenId: tokens.at(-1)!.id } : { kind: "block", blockId: rowId } } });
    messages.push(messageId);
  }
  return { threadId, messages };
}
const split = async (page: Page, rowId: string, at: number) => {
  await caret(page, rowId, at);
  await page.keyboard.press("Tab");
};
const undo = async (page: Page) => {
  await page.locator("[data-undo]").click();
  await undoFocused(page);
};
const composer = (page: Page) => page.locator("[data-cmt-composer]");
const openItem = async (page: Page, threadId: string) => {
  await page.locator(`[data-cmt-item="${threadId}"]`).click();
  await page.locator(`[data-cmt-panel="${threadId}"]`).waitFor();
};
/** Mark an element, to tell later whether it is still the same one. */
const mark = (page: Page, selector: string) => page.locator(selector).first().evaluate(node => { (node as { kept?: boolean }).kept = true; });
const kept = (page: Page, selector: string) => page.locator(selector).first().evaluate(node => (node as { kept?: boolean }).kept === true);
/** The marked words of a row, and the look they have now. */
const marked = (page: Page, rowId: string) => prose(page, rowId).locator("[data-z22-highlight]").evaluateAll(nodes =>
  [nodes.map(node => node.textContent).join(""), nodes.length ? getComputedStyle(nodes[0]!).backgroundColor : ""]);
const citation = { wash: "rgb(230, 231, 240)", open: "rgb(211, 214, 229)" };

// #2189: the same lifecycle events as the browser's back/forward cache, which a test browser may not use.
const leave = (page: Page) => page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
const back = (page: Page) => page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
const write = async (page: Page, rowId: string, from: number, to: number, body: string) => {
  await caret(page, rowId, from, to);
  await prose(page, rowId).dispatchEvent("mouseup");
  await page.locator('[data-cmt-selbtn="comment"]').click();
  // The new comment's own box, which alone has types: a thread already open has a reply box until then.
  await page.locator("[data-cmt-typeopt]").first().waitFor();
  await composer(page).fill(body);
};

it("posts comments after every return with Back, without reloading (#2189)", async () => {
  await studio(["hello wide world", "second row here"], async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=comments");
    const expected: string[][] = [];
    for (const [index, body] of ["After Back", "After Back again"].entries()) {
      await leave(page);
      await back(page);
      await write(page, rows[index]!, 0, 5, body);
      await page.locator("[data-cmt-post]").click();
      expected.push([body]);
      await expect.poll(async () => (await saved(h)).threads.map(entry => entry.messages.map(message => message.body)).sort())
        .toEqual(expected);
      expect(await status(page)).toBe("");
    }
  });
}, 90_000);

it("keeps someone who lost access while away from commenting after Back (#2189)", async () => {
  await studio(["hello wide world"], async ({ h, rows, open }) => {
    const page = await open("editor", "&panel=comments"), access = "/authoring/projects/" + h.projectId + "/access";
    await write(page, rows[0]!, 6, 10, "Not posted yet");
    await leave(page);
    expect((await h.request("/authoring/projects/" + h.projectId + "/members/" + h.actors.editor!.principalId, "owner", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: null }) })).status).toBe(200);
    const checked = page.waitForResponse(h.origin + access);
    await back(page);
    expect((await checked).ok()).toBe(false);
    await page.evaluate(() => new Promise(resolve => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
    // Coming back has already ended commenting: Post does not even ask again, and the words stay to be copied.
    const sent: string[] = [];
    page.on("request", request => { if (/\/(?:access|comments\/operations)$/u.test(request.url())) sent.push(request.url()); });
    expect(await status(page)).toBe("Your access to this script changed. Copy anything you want to keep, then reload the page.");
    await page.locator("[data-cmt-post]").dispatchEvent("click");
    await page.locator("[data-z58-discussion]").getByText("Comment access changed. Reload before trying again.").waitFor();
    expect(await composer(page).inputValue()).toBe("Not posted yet");
    expect(sent).toEqual([]);
    expect((await saved(h)).threads).toEqual([]);
  });
}, 90_000);

it("warns before reloading with an unsent comment and keeps it private when staying", async () => {
  await studio(["hello wide world"], async ({ h, rows, open }) => {
    const a = await open("owner", "&panel=comments");
    const b = await open("editor", "&panel=comments");
    await caret(a, rows[0]!, 6, 10);
    await prose(a, rows[0]!).dispatchEvent("mouseup");
    await a.locator('[data-cmt-selbtn="comment"]').click();
    await composer(a).click();
    await a.keyboard.type("Private unsent note");
    expect(await a.locator("#next-frame").getAttribute("data-save")).toBe("saved");
    expect(await status(a)).toBe("");
    expect(await a.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(false);

    // A real reload must ask, and choosing Stay keeps the draft.
    const warned = a.waitForEvent("dialog", { timeout: 5_000 });
    await a.evaluate(() => { setTimeout(() => location.reload(), 0); });
    const dialog = await warned;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    expect(await composer(a).inputValue()).toBe("Private unsent note");
    expect(await b.locator("body").innerText()).not.toContain("Private unsent note");
    expect((await saved(h)).threads).toEqual([]);

    // After posting, an ordinary reload no longer warns.
    await a.locator("[data-cmt-post]").click();
    await expect.poll(async () => (await saved(h)).threads[0]?.messages[0]?.body).toBe("Private unsent note");
    await expect.poll(() => composer(a).inputValue()).toBe("");
    expect(await a.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);
  });
}, 90_000);

it("keeps the chosen type of an unsent comment, and its words' look, through both people's edits", async () => {
  await studio(["hello wide world", "second row"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&panel=comments"), open("editor", "&panel=comments")]);
    await caret(a, rows[0]!, 6, 10);
    await prose(a, rows[0]!).dispatchEvent("mouseup");
    await a.locator('[data-cmt-selbtn="comment"]').click();
    await a.locator('[data-cmt-typeopt="citation"]').click();
    await composer(a).fill("Atlas, p. 4");
    const unsent = async () => {
      expect(await composer(a).inputValue()).toBe("Atlas, p. 4");
      expect(await a.locator('[data-cmt-typeopt][aria-checked="true"]').getAttribute("data-cmt-typeopt")).toBe("citation");
      await expect.poll(() => marked(a, rows[0]!)).toEqual(["wide", citation.open]);
    };
    await unsent();
    await split(b, rows[1]!, 6);
    await shows(a, ["hello wide world", "second", "row"]);
    await unsent();
    await caret(a, rows[0]!, 16);
    await a.keyboard.type(" again");
    await shows(b, ["hello wide world again", "second", "row"]);
    await undo(a);
    await shows(b, ["hello wide world", "second", "row"]);
    await unsent();

    await a.locator("[data-cmt-post]").click();
    await expect.poll(async () => (await saved(h)).threads.map(item => [item.type, item.messages[0]?.body])).toEqual([["citation", "Atlas, p. 4"]]);
    expect(await status(a)).toBe("");
  });
}, 90_000);

it("keeps an open thread's words marked as open, and its panel untouched, when the script is redrawn", async () => {
  await studio(["hello wide world", "second row"], async ({ h, rows, open }) => {
    const { threadId } = await thread(h, rows[0]!, [["owner", "Atlas, p. 4"]], { quote: "wide", type: "citation" });
    const [a, b] = await Promise.all([open("owner", "&panel=comments"), open("editor")]);
    await openItem(a, threadId);
    await expect.poll(() => marked(a, rows[0]!)).toEqual(["wide", citation.open]);
    await mark(a, "[data-z58-discussion]");
    // Later the same day: "Just now" has become a time, which is no reason to draw the thread again.
    await a.clock.setFixedTime(Date.now() + 600_000);
    await split(b, rows[1]!, 6);
    await shows(a, ["hello wide world", "second", "row"]);
    await expect.poll(() => marked(a, rows[0]!)).toEqual(["wide", citation.open]);
    expect(await kept(a, "[data-z58-discussion]")).toBe(true);
    await a.locator("[data-cmt-close]").click();
    await expect.poll(() => marked(a, rows[0]!)).toEqual(["wide", citation.wash]);
  });
}, 90_000);

const editBox = (page: Page) => page.locator("[data-cmt-edit]");
/** The text box being written in, with its caret, only while it has focus. */
const writing = (page: Page) => page.evaluate(() => {
  const box = document.activeElement;
  return box instanceof HTMLTextAreaElement ? [box.value, box.selectionStart, box.selectionEnd] : null;
});
/** One change to the saved comments, by that person's own page elsewhere. */
const operate = async (h: Fixture, who: string, operation: Record<string, unknown>) =>
  await new ProjectCommentService(h.pool, h.auth).applyOperation(h.projectId, h.actors[who]!, {
    expectedCommentRevision: (await saved(h)).commentRevision, clientMutationId: randomUUID(), operation });
const item = (page: Page, threadId: string) => page.locator(`[data-cmt-item="${threadId}"]`);
const message = (page: Page, id: string) => page.locator(`[data-cmt-msg="${id}"]`);

it("keeps an open edit box and an unsent reply through the other person's edits and this person's own Undo", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const { threadId, messages } = await thread(h, rows[1]!, [["owner", "First note"], ["editor", "An answer"]]);
    const [a, b] = await Promise.all([open("owner", "&panel=comments"), open("editor")]);
    await openItem(a, threadId);
    await composer(a).fill("Not sent yet");
    await a.locator(`[data-cmt-editbtn="${messages[0]!}"]`).click();
    await editBox(a).fill("First note, ");
    await a.keyboard.press("End");
    await mark(a, "[data-cmt-edit]");
    // The other person splits a row while this one is typing: no letter and no focus is lost.
    const typing = a.keyboard.type("changed while the script moves", { delay: 60 });
    await split(b, rows[0]!, 5);
    await shows(a, ["alpha", "one", "beta two", "gamma three"]);
    await typing;
    const text = "First note, changed while the script moves";
    expect(await writing(a)).toEqual([text, text.length, text.length]);
    expect(await kept(a, "[data-cmt-edit]")).toBe(true);
    // Someone else's answer arrives in the same thread meanwhile. The caret stays where it was.
    await operate(h, "editor", { kind: "edit", threadId, messageId: messages[1], body: "A better answer", mentionActorIds: [] });
    await expect.poll(() => message(a, messages[1]!).locator("p").innerText(), { timeout: 8_000 }).toBe("A better answer");
    expect(await writing(a)).toEqual([text, text.length, text.length]);

    // This person's own split, of the row the thread is on, and its Undo.
    await split(a, rows[1]!, 4);
    await shows(b, ["alpha", "one", "beta", "two", "gamma three"]);
    await undo(a);
    await shows(b, ["alpha", "one", "beta two", "gamma three"]);
    expect(await editBox(a).inputValue()).toBe(text);
    expect(await composer(a).inputValue()).toBe("Not sent yet");

    // Both can still be sent.
    await a.locator("[data-cmt-editsave]").click();
    await message(a, messages[0]!).locator("p", { hasText: text }).waitFor();
    await a.locator("[data-cmt-post]").click();
    await expect.poll(async () => (await saved(h)).threads[0]!.messages.map(entry => entry.body)).toEqual([text, "A better answer", "Not sent yet"]);
    expect(await status(a)).toBe("");
  });
}, 120_000);

it("shows an edit and a new type of comment to the other person without a reload, whatever the script did meanwhile", async () => {
  await studio(["hello wide world", "second row"], async ({ h, rows, open }) => {
    const { threadId, messages } = await thread(h, rows[0]!, [["editor", "A plain note"]], { quote: "wide" });
    const [a, reader, elsewhere, b] = await Promise.all([open("owner", "&panel=comments"), open("viewer", "&panel=comments"),
      open("owner", "&panel=library"), open("editor", "&panel=comments")]);
    await openItem(reader, threadId);
    // Everyone's page shows B's typed words before the script is saved under its next number.
    await caret(b, rows[1]!, 10);
    await b.keyboard.type(" typed");
    for (const page of [a, reader, elsewhere]) await shows(page, ["hello wide world", "second row typed"]);
    await expect.poll(async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.at(-1))
      .toMatchObject({ text: "second row typed" });
    await a.waitForTimeout(3_000);

    await openItem(b, threadId);
    await b.locator(`[data-cmt-editbtn="${messages[0]!}"]`).click();
    await editBox(b).fill("A better note");
    await b.locator("[data-cmt-editsave]").click();
    await expect.poll(() => message(reader, messages[0]!).locator("p").innerText(), { timeout: 8_000 }).toBe("A better note");

    // The same words now also have a citation: a new thread, on pages whose script is not drawn again.
    await b.locator("[data-cmt-close]").click();
    await caret(b, rows[0]!, 6, 10);
    await prose(b, rows[0]!).dispatchEvent("mouseup");
    await b.locator('[data-cmt-selbtn="comment"]').click();
    await b.locator('[data-cmt-typeopt="citation"]').click();
    await composer(b).fill("Atlas, p. 4");
    await b.locator("[data-cmt-post]").click();
    await expect.poll(async () => (await saved(h)).threads.map(entry => entry.type)).toEqual(["ordinary", "citation"]);
    const cited = (await saved(h)).threads[1]!.id;
    for (const page of [a, reader, elsewhere]) await expect.poll(() =>
      prose(page, rows[0]!).locator(`[data-cmt-hl~="${cited}"]`).count(), { timeout: 8_000 }).toBe(1);
    await expect.poll(() => item(a, cited).locator('[data-cmt-pill="citation"]').count()).toBe(1);
    // The reader still has their thread open, and it now links to the other one.
    expect(await reader.locator(`[data-cmt-panel="${threadId}"] [data-cmt-also-go="${cited}"]`).count()).toBe(1);
  });
}, 120_000);

it("shows what a reload was asked for as soon as it can be read, and goes on showing other people's changes until then", async () => {
  await studio(["alpha one"], async ({ h, rows, open }) => {
    const { threadId, messages } = await thread(h, rows[0]!, [["owner", "First note"], ["editor", "An answer"]]);
    const a = await open("owner", "&panel=comments");
    await openItem(a, threadId);
    // The edit is saved, but the comments cannot be read again just then.
    const comments = "**/authoring/projects/*/comments";
    await a.route(comments, route => route.abort());
    await a.locator(`[data-cmt-editbtn="${messages[0]!}"]`).click();
    await editBox(a).fill("Changed note");
    await a.locator("[data-cmt-editsave]").click();
    await a.locator("[role=alert]", { hasText: "Edit saved. Reload to see it." }).waitFor();
    await a.unroute(comments);
    await operate(h, "editor", { kind: "edit", threadId, messageId: messages[1], body: "Less to say", mentionActorIds: [] });
    await expect.poll(() => a.locator("[data-cmt-msg] > p").allInnerTexts(), { timeout: 8_000 }).toEqual(["Changed note", "Less to say"]);
    expect(await a.locator("[data-z58-discussion] [role=alert]").count()).toBe(0);
    await composer(a).fill("And on we go");
    await a.locator("[data-cmt-post]").click();
    await expect.poll(async () => (await saved(h)).threads[0]!.messages.length).toBe(3);
  });
}, 90_000);

const html = (page: Page) => page.evaluate(() => document.documentElement.outerHTML);
const focusedOn = (page: Page) => page.evaluate(() => {
  const name = document.activeElement?.getAttributeNames().find(attribute => attribute.startsWith("data-cmt-"));
  return name && [name, document.activeElement!.getAttribute(name)];
});

it("keeps a delete confirmation open through both people's edits, and takes the words off the other person's page", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const { threadId, messages } = await thread(h, rows[1]!, [["owner", "Secret first words"], ["editor", "An answer"]]);
    await operate(h, "owner", { kind: "edit", threadId, messageId: messages[0], body: "Secret second words", mentionActorIds: [] });
    const [a, b] = await Promise.all([open("owner", "&panel=comments"), open("editor", "&panel=comments")]);
    await Promise.all([a, b].map(page => openItem(page, threadId)));
    // The reader has the earlier versions open, and an unsent reply.
    await b.locator(`[data-cmt-edited="${messages[0]!}"]`).click();
    await expect.poll(() => html(b)).toContain("Secret first words");
    await composer(b).fill("Half a reply");

    await a.locator(`[data-cmt-delbtn="${messages[0]!}"]`).click();
    await mark(a, "[data-cmt-delconfirm]");
    await split(b, rows[0]!, 5);
    await shows(a, ["alpha", "one", "beta two", "gamma three"]);
    expect(await kept(a, "[data-cmt-delconfirm]")).toBe(true);
    expect(await focusedOn(a)).toEqual(["data-cmt-delcancel", messages[0]]);
    await split(a, rows[1]!, 4);
    await shows(b, ["alpha", "one", "beta", "two", "gamma three"]);
    await undo(a);
    await shows(b, ["alpha", "one", "beta two", "gamma three"]);
    expect((await saved(h)).threads[0]!.messages[0]!.body).toBe("Secret second words");

    await a.locator(`[data-cmt-delok="${messages[0]!}"]`).click();
    for (const page of [a, b]) {
      await expect.poll(() => message(page, messages[0]!).innerText(), { timeout: 8_000 }).toContain("Comment deleted");
      expect(await html(page)).not.toMatch(/Secret (?:first|second) words/u);
    }
    expect(await composer(b).inputValue()).toBe("Half a reply");
  });
}, 120_000);

it("never draws deleted words again, even when the script is redrawn before the comments are read again", async () => {
  await studio(["alpha one", "beta two"], async ({ h, rows, open }) => {
    const gone = await thread(h, rows[0]!, [["owner", "Secret words"]]);
    await thread(h, rows[1]!, [["owner", "Another note"]]);
    const [a, b] = await Promise.all([open("owner", "&panel=comments"), open("viewer", "&panel=comments")]);
    // The page reads about the deletion once; every later read is slow.
    await b.addInitScript(() => {
      const native = window.fetch.bind(window);
      let known = false;
      window.fetch = async (input, options) => {
        const held = known, response = await native(input, options);
        if (!response.url.endsWith("/comments")) return response;
        known ||= !(await response.clone().text()).includes("Secret words");
        if (held) await new Promise(resolve => setTimeout(resolve, 5_000));
        return response;
      };
    });
    await b.reload();
    await item(b, gone.threadId).waitFor();
    expect(await html(b)).toContain("Secret words");
    await openItem(a, gone.threadId);
    await a.locator(`[data-cmt-delbtn="${gone.messages[0]!}"]`).click();
    await a.locator("[data-cmt-delok]").click();
    await expect.poll(() => html(b), { timeout: 8_000 }).not.toContain("Secret words");
    await b.evaluate(() => {
      const seen = window as unknown as { secret: number };
      seen.secret = 0;
      new MutationObserver(() => { if (document.documentElement.outerHTML.includes("Secret words")) seen.secret++; })
        .observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    });
    await split(a, rows[0]!, 5);
    await shows(b, ["alpha", "one", "beta two"]);
    await b.waitForTimeout(2_000);
    expect(await b.evaluate(() => (window as unknown as { secret: number }).secret)).toBe(0);
    expect(await b.locator("[data-cmt-item]").count()).toBe(1);
  });
}, 90_000);

it("leaves the reader in the list when the thread they have open is deleted after the script was redrawn", async () => {
  await studio(["alpha one", "beta two"], async ({ h, rows, open }) => {
    const gone = await thread(h, rows[0]!, [["owner", "A note"]]), other = await thread(h, rows[1]!, [["owner", "Another note"]]);
    const [a, b] = await Promise.all([open("viewer", "&panel=comments"), open("editor")]);
    await split(b, rows[1]!, 4);
    await shows(a, ["alpha one", "beta", "two"]);
    await openItem(a, gone.threadId);
    await composer(a).fill("Half a reply");
    await operate(h, "owner", { kind: "delete", threadId: gone.threadId, messageId: gone.messages[0] });
    await a.locator("[data-z58-discussion]").waitFor({ state: "detached" });
    await expect.poll(() => focusedOn(a)).toEqual(["data-cmt-item", other.threadId]);
    expect(await a.locator("body").innerText()).toContain("This comment was deleted, so your reply can’t be posted.");
  });
}, 90_000);

it("takes a comment or a reply as posted once it is seen saved, when only its answer was lost", async () => {
  await studio(["hello wide world"], async ({ h, rows, open }) => {
    const { threadId } = await thread(h, rows[0]!, [["owner", "First note"]]);
    const a = await open("owner", "&panel=comments");
    // The server saves the next one, but the page never hears back.
    await a.addInitScript(() => {
      const native = window.fetch.bind(window), page = window as unknown as { lose: boolean };
      window.fetch = async (input, options) => {
        const response = await native(input, options);
        if (!page.lose || !response.url.endsWith("/comments/operations")) return response;
        page.lose = false;
        throw new TypeError("network");
      };
    });
    await a.reload();
    await item(a, threadId).waitFor();
    const lose = () => a.evaluate(() => { (window as unknown as { lose: boolean }).lose = true; });
    const lost = () => expect.poll(() => a.evaluate(() => (window as unknown as { lose: boolean }).lose)).toBe(false);
    const settled = async (body: string) => {
      await expect.poll(() => a.locator("[data-cmt-msg] > p").allInnerTexts().then(all => all.at(-1)), { timeout: 8_000 }).toBe(body);
      await expect.poll(() => a.locator("[data-z58-discussion] [role=alert]").count()).toBe(0);
      expect(await composer(a).inputValue()).toBe("");
    };
    await openItem(a, threadId);
    await composer(a).fill("A reply");
    await lose();
    await a.locator("[data-cmt-post]").click();
    await lost();
    await settled("A reply");
    await a.locator("[data-cmt-close]").click();

    await caret(a, rows[0]!, 6, 10);
    await prose(a, rows[0]!).dispatchEvent("mouseup");
    await a.locator('[data-cmt-selbtn="comment"]').click();
    await composer(a).fill("About wide");
    await lose();
    await a.locator("[data-cmt-post]").click();
    await lost();
    await settled("About wide");
    expect((await saved(h)).threads.map(entry => entry.messages.map(({ body }) => body))).toEqual([["First note", "A reply"], ["About wide"]]);
  });
}, 90_000);

/** A point between two letters of a row, at a saved-text offset. */
function pointAt(page: Page, rowId: string, at: number) {
  return prose(page, rowId).evaluate((root, at) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let offset = at;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (offset < node.length) {
        const range = document.createRange();
        range.setStart(node, offset); range.setEnd(node, offset + 1);
        const box = range.getBoundingClientRect();
        return { x: box.left + 1, y: box.top + box.height / 2 };
      }
      offset -= node.length;
    }
    throw new Error("Outside the row");
  }, at);
}
async function clickAt(page: Page, rowId: string, at: number, clickCount = 1) {
  const point = await pointAt(page, rowId, at);
  await page.mouse.click(point.x, point.y, { clickCount });
}

it("lets a Viewer tab to Add comment after selecting words with the mouse", async () => {
  await studio(["hello wide world"], async ({ rows, open }) => {
    const page = await open("viewer");
    const start = await pointAt(page, rows[0]!, 0);
    const end = await pointAt(page, rows[0]!, 10);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 5 });
    await page.mouse.up();
    const add = page.getByRole("button", { name: "Add comment", exact: true });
    await add.waitFor();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-cmt-selbtn"))).toBe("comment");
    await page.keyboard.press("Enter");
    await composer(page).waitFor();
  });
}, 60_000);
const focusedControl = (page: Page) => page.evaluate(() => ["data-cmt-composer", "data-cmt-close", "data-cmt-item"]
  .find(name => document.activeElement?.hasAttribute(name)) ?? null);

const types = ["ordinary", "citation", "productionNote"] as const;
it.each(types)("leaves the caret where an Editor clicks in commented words (%s), and typing goes into the script", async type => {
  const text = "hello wide world", at = text.indexOf("wide") + 2;
  await studio(Array.from({ length: 4 }, () => text), async ({ h, rows, open }) => {
    const threads: string[] = [];
    for (const row of rows) threads.push((await thread(h, row, [["owner", "Atlas, p. 4"]], { quote: "wide", type })).threadId);
    const panel = (index: number) => page.locator(`[data-cmt-panel="${threads[index]!}"]`);
    const page = await open("editor", "&panel=comments");
    const expected = rows.map(() => text), typed = "hello wiXYde world";
    const typeHere = async (index: number) => {
      await page.keyboard.type("XY");
      expected[index] = typed;
      await shows(page, expected);
      await expect.poll(() => savedTexts(h)).toEqual(expected);
      expect(await place(page)).toEqual([rows[index], at + 2, at + 2]);
    };
    // One click opens the thread and leaves the caret there.
    await clickAt(page, rows[0]!, at);
    await panel(0).waitFor();
    expect(await place(page)).toEqual([rows[0], at, at]);
    await typeHere(0);

    // A second click only moves the caret: the thread stays open.
    await clickAt(page, rows[1]!, at - 1);
    await panel(1).waitFor();
    await page.waitForTimeout(600); // Not a double click.
    await clickAt(page, rows[1]!, at);
    expect(await place(page)).toEqual([rows[1], at, at]);
    expect(await panel(1).count()).toBe(1);
    await typeHere(1);

    // A double click still selects the word to type over.
    await clickAt(page, rows[2]!, at, 2);
    await panel(2).waitFor();
    expect(await page.evaluate(() => getSelection()!.toString().trim())).toBe("wide");
    await page.keyboard.type("XY");
    expected[2] = "hello XY world";
    await shows(page, expected);
    await expect.poll(() => savedTexts(h)).toEqual(expected);

    // The keyboard opens a thread to work in it, and closes it, as before.
    await page.locator(`[data-cmt-hl="${threads[3]!}"][role="button"]`).focus();
    await page.keyboard.press("Enter");
    await panel(3).waitFor();
    expect(await focusedControl(page)).toBe(type === "citation" ? "data-cmt-close" : "data-cmt-composer");
    await page.locator(`[data-cmt-hl="${threads[3]!}"][role="button"]`).focus();
    await page.keyboard.press("Enter");
    await page.locator("[data-cmt-panel]").waitFor({ state: "detached" });
    expect(await focusedControl(page)).toBe("data-cmt-item");
    // So does the list.
    await openItem(page, threads[3]!);
    expect(await focusedControl(page)).toBe(type === "citation" ? "data-cmt-close" : "data-cmt-composer");
    expect(await status(page)).toBe("");
  });
}, 90_000);

it.each(types)("with another panel showing, a click in commented words (%s) only places the caret", async type => {
  const text = "hello wide world", at = text.indexOf("wide") + 2;
  await studio([text], async ({ h, rows, open }) => {
    const { threadId } = await thread(h, rows[0]!, [["owner", "Atlas, p. 4"]], { quote: "wide", type });
    const page = await open("editor"), address = page.url();
    await page.locator(`[data-cmt-hl="${threadId}"]`).first().waitFor();
    await mark(page, "#next-side-panel");
    await mark(page, `[data-prose="${rows[0]!}"]`);
    for (const offset of [at - 1, at]) {
      await clickAt(page, rows[0]!, offset);
      // Long enough for the page to have been rebuilt.
      await page.waitForTimeout(600);
      expect(await place(page)).toEqual([rows[0], offset, offset]);
    }
    expect(await kept(page, "#next-side-panel")).toBe(true);
    expect(await kept(page, `[data-prose="${rows[0]!}"]`)).toBe(true);
    expect(page.url()).toBe(address);
    await page.keyboard.type("XY");
    await shows(page, ["hello wiXYde world"]);
    await expect.poll(() => savedTexts(h)).toEqual(["hello wiXYde world"]);
    expect(await status(page)).toBe("");
  });
}, 60_000);

it("still opens and closes a thread by clicking its words for someone who can only read the script", async () => {
  await studio(["hello wide world"], async ({ h, rows, open }) => {
    const { threadId } = await thread(h, rows[0]!, [["owner", "Is this right?"]], { quote: "wide" });
    const page = await open("viewer");
    // From another panel, this switches to Comments.
    await clickAt(page, rows[0]!, 8);
    await page.locator(`[data-cmt-panel="${threadId}"]`).waitFor();
    expect(await focusedControl(page)).toBe("data-cmt-composer");
    await clickAt(page, rows[0]!, 8);
    await page.locator("[data-cmt-panel]").waitFor({ state: "detached" });
    expect(await focusedControl(page)).toBe("data-cmt-item");
  });
}, 60_000);

it("keeps an unsaved edit of a message when another thread's words are clicked or opened", async () => {
  const text = "hello wide world", at = text.indexOf("wide") + 2;
  await studio([text, text, text], async ({ h, rows, open }) => {
    const first = await thread(h, rows[0]!, [["editor", "First note"], ["editor", "And another"]], { quote: "wide" });
    await thread(h, rows[1]!, [["owner", "On the typo"]], { quote: "wide" });
    const second = await thread(h, rows[2]!, [["owner", "Second note"]], { quote: "wide" });
    const page = await open("editor", "&panel=comments");
    const panel = ({ threadId }: { threadId: string }) => page.locator(`[data-cmt-panel="${threadId}"]`);
    const edit = (index: number) => page.locator(`[data-cmt-editbtn="${first.messages[index]!}"]`).click();
    await openItem(page, first.threadId);
    await edit(0);
    await editBox(page).fill("First note, corrected");

    // Fixing a typo in other commented words: the caret goes there, and the edit stays on screen.
    await clickAt(page, rows[1]!, at);
    expect(await place(page)).toEqual([rows[1], at, at]);
    await page.keyboard.type("XY");
    await expect.poll(() => savedTexts(h)).toEqual([text, "hello wiXYde world", text]);
    expect(await panel(first).count()).toBe(1);
    expect(await editBox(page).inputValue()).toBe("First note, corrected");

    // Opened from the keyboard, the other thread does open. The edit is there again on return.
    await page.locator(`[data-cmt-hl="${second.threadId}"][role="button"]`).first().focus();
    await page.keyboard.press("Enter");
    await panel(second).waitFor();
    expect(await editBox(page).count()).toBe(0);
    await page.locator("[data-cmt-close]").click();
    await openItem(page, first.threadId);
    expect(await editBox(page).inputValue()).toBe("First note, corrected");

    // Closing the thread first, or editing another message in it, keeps it too.
    await page.locator("[data-cmt-close]").click();
    await openItem(page, second.threadId);
    await page.locator("[data-cmt-close]").click();
    await openItem(page, first.threadId);
    expect(await editBox(page).inputValue()).toBe("First note, corrected");
    await edit(1);
    expect(await editBox(page).inputValue()).toBe("And another");
    await page.locator("[data-cmt-editcancel]").click();
    await edit(0);
    expect(await editBox(page).inputValue()).toBe("First note, corrected");
    await page.locator("[data-cmt-editsave]").click();
    await message(page, first.messages[0]!).locator("p", { hasText: "First note, corrected" }).waitFor();

    // Cancel still drops it, and with nothing being edited a click opens the other thread again.
    await edit(1);
    await editBox(page).fill("Never mind");
    await page.locator("[data-cmt-editcancel]").click();
    await edit(1);
    expect(await editBox(page).inputValue()).toBe("And another");
    await page.locator("[data-cmt-editcancel]").click();
    await clickAt(page, rows[2]!, at);
    await panel(second).waitFor();
    expect((await saved(h)).threads[0]!.messages.map(({ body }) => body)).toEqual(["First note, corrected", "And another"]);
    expect(await status(page)).toBe("");
  });
}, 90_000);

it("starts a whole-row discussion on the exact row, including read-only roles (#2250)", async () => {
  await studio(["same words", "same words"], async ({h, rows, open}) => {
    await h.addResearcher();
    for (const [index, who] of ["owner", "viewer", "researcher"].entries()) {
      const page = await open(who);
      const rowId = rows[index % rows.length]!;
      const button = page.locator(`[data-cmt-addrow="${rowId}"]`);
      await button.waitFor();
      if (who === "owner") await button.click();
      else {
        await button.focus();
        await page.keyboard.press(who === "viewer" ? "Enter" : "Space");
      }
      const panel = page.locator('[data-cmt-panel="new"]');
      await panel.waitFor(); // On main the owner's actual click is inert.
      expect(await button.getAttribute("data-z20-unwired")).toBeNull();
      expect(await panel.getAttribute("aria-label")).toContain("Whole row");
      await expect.poll(() => composer(page).evaluate(node => node === document.activeElement)).toBe(true);
      if (who === "researcher") await page.locator('[data-cmt-typeopt="productionNote"]').click();
      await composer(page).fill("Whole row from " + who);
      await page.locator("[data-cmt-post]").click();
      const body = "Whole row from " + who;
      const read = async () => (await (await h.request("/authoring/projects/" + h.projectId + "/comments")).json()) as {
        threads: {id: string; attachment: {anchor: unknown; quotedText: string | null; status: string}; messages: {body: string}[]}[];
      };
      await expect.poll(async () => (await read()).threads.find(t => t.messages[0]?.body === body)?.attachment)
        .toMatchObject({anchor:{kind:"block",blockId:rowId},quotedText:null,status:"attached"});
      const threadId = (await read()).threads.find(t => t.messages[0]?.body === body)!.id;
      await page.locator(`[data-cmt-panel="${threadId}"]`).waitFor();
      await page.reload();
      await openItem(page,threadId);
      expect(await page.locator(`[data-cmt-panel="${threadId}"]`).innerText()).toContain(body);
    }
  });
}, 120_000);

it("does not claim a whole-row comment was posted when the operation is refused (#2250)", async () => {
  await studio(["first row","other row"], async ({h,rows,open}) => {
    const page = await open("viewer");
    await page.locator(`[data-cmt-addrow="${rows[1]}"]`).click();
    await composer(page).fill("Keep this refused draft");
    await page.route("**/comments/operations", route => route.fulfill({status:403,json:{error:"action_not_allowed"}}));
    await page.locator("[data-cmt-post]").click();
    await page.locator("[data-z58-discussion]").getByText("Comment access changed. Reload before trying again.").waitFor();
    expect(await composer(page).inputValue()).toBe("Keep this refused draft");
    expect((await saved(h)).threads).toEqual([]);
  });
}, 90_000);

// #1199
const attached = async (h: Fixture) => Object.fromEntries((await (await h.request("/authoring/projects/" + h.projectId + "/comments"))
  .json() as { threads: { id: string; attachment: { status: string } }[] }).threads.map(({ id, attachment }) => [id, attachment.status]));
const deleteRow = async (page: Page, rowId: string) => {
  await prose(page, rowId).hover();
  await page.locator(`[data-rowmenu="${rowId}"]`).click();
  await page.locator('[data-cmt-rm-item="delete"]').click();
};

it("Undo of Delete row puts the row's comments back on the row, its words and its card (#1199)", async () => {
  const { doc, row, slot } = boundPrimaryFixture();
  const other = narration("second row here"), gone = narration("a row nobody brings back");
  doc.activeDraft.blocks.push(other, gone);
  await opened(await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false,
    undefined, undefined, undefined, doc), async ({ h, open }) => {
    const [a, b] = await Promise.all([open("editor", "&panel=comments"), open("owner", "&panel=comments")]);
    for (const page of [a, b]) page.on("dialog", dialog => { void dialog.accept(); });
    // Two written in the page: one on selected words, one on the card.
    await write(a, row.id, row.text.indexOf(" ") + 1, row.text.length, "Typed on words");
    await a.locator("[data-cmt-post]").click();
    await a.locator("[data-cmt-msgs]").getByText("Typed on words").waitFor();
    await a.locator("[data-cmt-close]").click();
    const trigger = a.locator(`[data-vmore="${slot.id}"]`);
    await trigger.hover();
    await trigger.click();
    await a.locator('[data-menu-pop] [data-z51-action="comment"]').click();
    await composer(a).fill("On the card");
    await a.locator("[data-cmt-post]").click();
    await a.locator("[data-cmt-msgs]").getByText("On the card").waitFor();
    await a.locator("[data-cmt-close]").click();
    const old = (await thread(h, gone.id, [["owner", "Lost before"]])).threadId;
    const whole = (await thread(h, row.id, [["owner", "On the whole row"], ["editor", "And a reply"]])).threadId;
    await thread(h, row.id, [["owner", "On some words"]], { quote: row.text.split(" ")[0]! });
    const elsewhere = (await thread(h, other.id, [["owner", "On the other row"]])).threadId;
    const before = await saved(h);
    const all = Object.fromEntries(before.threads.map(({ id }) => [id, "attached"]));
    expect(before.threads).toHaveLength(6);
    expect(await attached(h)).toEqual(all);

    await deleteRow(b, gone.id);
    await expect.poll(() => attached(h)).toEqual({ ...all, [old]: "stale" });
    await deleteRow(a, row.id);
    const deleted = Object.fromEntries(before.threads.map(({ id }) => [id, id === elsewhere ? "attached" : "stale"]));
    await expect.poll(() => attached(h)).toEqual(deleted);
    // Someone else goes on writing meanwhile, and it is saved.
    await caret(b, other.id, 15);
    await b.keyboard.type(" too");
    await expect.poll(() => savedTexts(h)).toEqual(["second row here too"]);
    expect(await attached(h)).toEqual(deleted);

    await undo(a);
    await expect.poll(() => savedTexts(h)).toEqual([row.text, "second row here too"]);
    const returned = { ...all, [old]: "stale" };
    await expect.poll(() => attached(h)).toEqual(returned);
    expect((await saved(h)).threads).toEqual(before.threads.map(({ id }) => expect.objectContaining({ id,
      messages: before.threads.find(item => item.id === id)!.messages }) as unknown));
    await b.reload();
    await b.locator('#next-frame[data-state="ready"]').waitFor();
    await openItem(b, whole);
    await b.locator("[data-cmt-msgs]").getByText("And a reply").waitFor();

    // Redo takes the row away again, and Undo brings its comments back again.
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => attached(h)).toEqual(deleted);
    await undo(a);
    await expect.poll(() => attached(h)).toEqual(returned);
  });
}, 120_000);

it("keeps typing in the selected row when a comment finishes posting after Back (#2494)", async () => {
  await studio(["first row", "other row"], async ({ h, rows, open }) => {
    // Let the server save the comment, but hold its response until after Back.
    let release!: () => void;
    const reply = new Promise<void>(resolve => { release = resolve; });
    const page = await open("owner", "", async browser => {
      await browser.exposeFunction("waitForReply", () => reply);
      await browser.addInitScript(() => {
        const native = window.fetch.bind(window);
        window.fetch = async (input, options) => {
          const response = await native(input, options);
          if (response.url.endsWith("/comments/operations")) {
            await (window as unknown as { waitForReply(): Promise<void> }).waitForReply();
          }
          return response;
        };
      });
    });
    await page.locator(`[data-cmt-addrow="${rows[0]}"]`).dispatchEvent("click");
    await composer(page).fill("Check this row");
    await page.locator("[data-cmt-post]").dispatchEvent("click");
    await expect.poll(async () => (await saved(h)).threads.length).toBe(1);
    await page.locator("[data-cmt-close]").dispatchEvent("click");
    await caret(page, rows[1]!, 5);
    release();
    await page.locator("[data-cmt-msg]").first().waitFor();
    await page.keyboard.insertText(" draftword2z");
    expect(await composer(page).inputValue()).toBe("");
    await shows(page, ["first row", "other draftword2z row"]);
    await expect.poll(() => savedTexts(h)).toEqual(["first row", "other draftword2z row"]);
  });
}, 90_000);
