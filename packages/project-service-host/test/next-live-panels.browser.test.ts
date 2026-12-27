import { randomUUID } from "node:crypto";
import { ProjectCommentService } from "@vera/project-documents";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { caret, place, prose, savedTexts, shows, status, studio, undoFocused, type Fixture } from "./next-live-studio.js";

// #1979: the script is redrawn for this person's own edits and for everyone else's.
// Whatever else is open beside it (Comments, a discussion, Library, Stash, History,
// Project settings) keeps its focus, its unsent words and its place through that,
// and never holds the other person's edits back.

/** Saved threads, each on a whole row. */
async function threads(h: Fixture, notes: [rowId: string, body: string][]) {
  const service = new ProjectCommentService(h.pool, h.auth);
  const ids: string[] = [];
  for (const [index, [blockId, body]] of notes.entries()) {
    const threadId = randomUUID();
    await service.applyOperation(h.projectId, h.actors.owner!, { expectedCommentRevision: index, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId, messageId: randomUUID(), body, mentionActorIds: [], anchor: { kind: "block", blockId } } });
    ids.push(threadId);
  }
  return ids;
}
const comments = async (h: Fixture) => await (await h.request("/authoring/projects/" + h.projectId + "/comments")).json() as
  { threads: { id: string; messages: { body: string }[] }[] };
const composer = (page: Page) => page.locator("[data-cmt-composer]");
/** The reply being written, with its caret, only while the reply box has focus. */
const writing = (page: Page) => page.evaluate(() => {
  const box = document.activeElement;
  return box instanceof HTMLTextAreaElement && box.hasAttribute("data-cmt-composer")
    ? [box.value, box.selectionStart, box.selectionEnd] : null;
});
/** Mark an element, to tell later whether it is still the same one. */
const mark = (page: Page, selector: string) => page.locator(selector).first().evaluate(node => { (node as { kept?: boolean }).kept = true; });
const kept = (page: Page, selector: string) => page.locator(selector).first().evaluate(node => (node as { kept?: boolean }).kept === true);
/** Every time focus lands on something matching `selector` from now on. */
async function countFocus(page: Page, selector: string) {
  await page.evaluate(selector => {
    const seen = window as unknown as { focused: number };
    seen.focused = 0;
    document.addEventListener("focusin", event => { if ((event.target as Element).closest(selector)) seen.focused++; }, true);
  }, selector);
  return () => page.evaluate(() => (window as unknown as { focused: number }).focused);
}
/** Split a row, as one person's structural edit that everyone else's page has to be redrawn for. */
async function split(page: Page, rowId: string, at: number) {
  await caret(page, rowId, at);
  await page.keyboard.press("Tab");
}

it("keeps the caret in the script while the Comments tab is open, whoever's edit redraws it", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    await threads(h, [[rows[0]!, "First note"], [rows[2]!, "Second note"]]);
    const [a, b] = await Promise.all([open("owner", "&panel=comments"), open("editor")]);
    await a.locator("[data-cmt-item]").nth(1).waitFor();
    await caret(a, rows[0]!, 9);
    const jumps = await countFocus(a, "#next-side-panel");
    const typing = a.keyboard.type(" and A goes on typing", { delay: 60 });
    await split(b, rows[2]!, 5);
    await typing;
    const mine = "alpha one and A goes on typing";
    await shows(b, [mine, "beta two", "gamma", "three"]);
    await shows(a, [mine, "beta two", "gamma", "three"]);
    expect(await place(a)).toEqual([rows[0], mine.length, mine.length]);

    // A's own split, typing straight on into the new row: Space and Enter are only words here.
    await caret(a, rows[1]!, 4);
    await a.keyboard.press("Tab");
    await a.keyboard.type("so it goes ");
    await shows(a, [mine, "beta", "so it goes two", "gamma", "three"]);
    await shows(b, [mine, "beta", "so it goes two", "gamma", "three"]);
    expect(await jumps()).toBe(0);
    expect(await a.locator("[data-z58-discussion]").count()).toBe(0);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual([mine, "beta", "so it goes two", "gamma", "three"]);
    expect(await status(a)).toBe("");
  });
}, 90_000);

it("keeps the reader on their thread, and an opened group open, when the script is redrawn", async () => {
  await studio(["alpha one", "beta two"], async ({ h, rows, open }) => {
    const [, second] = await threads(h, [[rows[0]!, "First note"], [rows[1]!, "Second note"]]);
    const service = new ProjectCommentService(h.pool, h.auth), done = randomUUID();
    await service.applyOperation(h.projectId, h.actors.owner!, { expectedCommentRevision: 2, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId: done, messageId: randomUUID(), body: "Settled", mentionActorIds: [], anchor: { kind: "block", blockId: rows[0]! } } });
    await service.applyOperation(h.projectId, h.actors.owner!, { expectedCommentRevision: 3, clientMutationId: randomUUID(),
      operation: { kind: "resolve", threadId: done } });
    const [a, b] = await Promise.all([open("viewer", "&panel=comments"), open("editor")]);
    await a.locator('[data-cmt-grp="res"]').click();
    await a.locator(`[data-cmt-item="${second!}"]`).focus();
    await split(b, rows[0]!, 5);
    await shows(a, ["alpha", "one", "beta two"]);
    expect(await a.locator(`[data-cmt-item="${done}"]`).count()).toBe(1);
    expect(await a.evaluate(() => document.activeElement?.getAttribute("data-cmt-item"))).toBe(second);
  });
}, 90_000);

it("keeps an open discussion and an unsent reply through this person's own edits", async () => {
  await studio(["alpha one", "beta two"], async ({ h, rows, open }) => {
    const [thread, other] = await threads(h, [[rows[0]!, "First note"], [rows[1]!, "Second note"]]);
    const [a, b] = await Promise.all([open("owner", "&panel=comments"), open("editor")]);
    await a.locator(`[data-cmt-item="${thread!}"]`).click();
    await composer(a).fill("Not sent yet");
    await a.locator("[data-cmt-close]").click();
    await a.locator(`[data-cmt-item="${other!}"]`).click();
    await composer(a).fill("Another unsent reply");
    await mark(a, "[data-z58-discussion]");

    // Type a word in the script, then click back into the reply and go on writing it.
    await caret(a, rows[0]!, 9);
    await a.keyboard.type(" more");
    await composer(a).click();
    await a.keyboard.press("End");
    await a.keyboard.type(", with more to say", { delay: 40 });
    await a.waitForTimeout(1_000);
    const reply = "Another unsent reply, with more to say";
    expect(await writing(a)).toEqual([reply, reply.length, reply.length]);
    expect(await kept(a, "[data-z58-discussion]")).toBe(true);

    // Split the row it is about, and undo that. What it says follows; the reply stays.
    await split(a, rows[1]!, 4);
    await shows(a, ["alpha one more", "beta", "two"]);
    await shows(b, ["alpha one more", "beta", "two"]);
    expect(await composer(a).inputValue()).toBe(reply);
    await a.locator("[data-undo]").click();
    await undoFocused(a);
    await shows(a, ["alpha one more", "beta two"]);
    expect(await composer(a).inputValue()).toBe(reply);

    // The other thread's draft is there too, and both can still be posted.
    await a.locator("[data-cmt-post]").click();
    await expect.poll(() => a.locator("[data-cmt-msgs]").innerText(), { timeout: 10_000 }).toContain(reply);
    await a.locator("[data-cmt-close]").click();
    // One click opens it, straight from typing in the script.
    await caret(a, rows[0]!, 0);
    await a.keyboard.type("So ");
    await a.locator(`[data-cmt-item="${thread!}"]`).click();
    expect(await composer(a).inputValue()).toBe("Not sent yet");
    const saved = (await comments(h)).threads.find(item => item.id === other);
    expect(saved?.messages.map(message => message.body)).toEqual(["Second note", reply]);
    expect(await status(a)).toBe("");
  });
}, 90_000);

it("shows the other person's row and visual edits while a discussion is open, and keeps the reply being typed", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const [thread] = await threads(h, [[rows[1]!, "First note"]]);
    const [viewer, a, b] = await Promise.all([open("viewer", "&panel=comments"), open("owner", "&panel=comments"), open("editor")]);
    for (const page of [viewer, a]) {
      await page.locator(`[data-cmt-item="${thread!}"]`).click();
      await composer(page).waitFor();
    }
    await composer(a).click();
    // A row splits while A is writing a reply: no letter of it is lost.
    const typing = a.keyboard.type("A reply typed while the script changes", { delay: 60 });
    await split(b, rows[0]!, 5);
    const now = ["alpha", "one", "beta two", "gamma three"];
    for (const page of [viewer, a]) await shows(page, now);
    await typing;
    const reply = "A reply typed while the script changes";
    expect(await writing(a)).toEqual([reply, reply.length, reply.length]);

    // A visual added to words.
    const visuals = (page: Page) => page.locator(`[data-rowband="${rows[2]!}"] [data-next-card-slot]`).count();
    const before = await visuals(viewer);
    // Mid-page first: a click that scrolls the page closes the menu it opens.
    await prose(b, rows[2]!).evaluate(node => { node.scrollIntoView({ block: "center" }); });
    await caret(b, rows[2]!, 0, 5);
    await prose(b, rows[2]!).dispatchEvent("mouseup");
    await b.locator('[data-cmt-selbtn="visual"]').click();
    await b.locator('[data-z51-selection-menu] [data-z51-action="select:placeholder"]').click();
    await expect.poll(() => visuals(b)).toBeGreaterThan(before);
    await expect.poll(() => visuals(viewer), { timeout: 5_000 }).toBeGreaterThan(before);

    // Stash a row, then the row the discussion is about.
    const stash = async (rowId: string) => {
      await prose(b, rowId).hover();
      await b.locator(`[data-rowmenu="${rowId}"]`).click();
      await b.locator('[data-cmt-rm-item="stash"]').click();
      await undoFocused(b);
    };
    await stash(rows[2]!);
    for (const page of [viewer, a]) await shows(page, ["alpha", "one", "beta two"]);
    await stash(rows[1]!);
    for (const page of [viewer, a]) {
      await shows(page, ["alpha", "one"]);
      await expect.poll(() => page.locator("[data-cmt-loc]").innerText()).toContain("Its row was stashed.");
    }
    expect(await composer(viewer).isVisible()).toBe(true);
    expect(await writing(a)).toEqual([reply, reply.length, reply.length]);
    await a.locator("[data-cmt-post]").click();
    await expect.poll(async () => (await comments(h)).threads[0]!.messages.map(message => message.body)).toEqual(["First note", reply]);
  });
}, 120_000);

it("keeps an unsent new comment through both people's edits, and posts it on the same words", async () => {
  await studio(["hello wide world", "second row"], async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&panel=comments"), open("editor")]);
    await caret(a, rows[0]!, 6, 10);
    await prose(a, rows[0]!).dispatchEvent("mouseup");
    await a.locator('[data-cmt-selbtn="comment"]').click();
    await composer(a).fill("About wide");
    await split(b, rows[1]!, 6);
    await shows(a, ["hello wide world", "second", "row"]);
    await caret(a, rows[0]!, 16);
    await a.keyboard.type(" again");
    await composer(a).click();
    await a.keyboard.press("End");
    await a.keyboard.type("!");
    await shows(b, ["hello wide world again", "second", "row"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["hello wide world again", "second", "row"]);
    expect(await composer(a).inputValue()).toBe("About wide!");
    expect(await a.locator("[data-cmt-echo]").innerText()).toBe("“wide”");

    // The script was saved several times since the words were chosen. They have not changed.
    await a.locator("[data-cmt-post]").click();
    await expect.poll(async () => (await comments(h)).threads.map(thread => thread.messages[0]?.body), { timeout: 10_000 }).toEqual(["About wide!"]);
    await expect.poll(() => prose(a, rows[0]!).locator("[data-z22-highlight]").allTextContents().then(all => all.join(""))).toBe("wide");

    // Words that did change are refused, and the draft is kept to copy.
    await a.locator("[data-cmt-close]").click();
    await caret(a, rows[0]!, 0, 5);
    await prose(a, rows[0]!).dispatchEvent("mouseup");
    await a.locator('[data-cmt-selbtn="comment"]').click();
    await composer(a).fill("About hello");
    await caret(b, rows[0]!, 0, 5);
    await b.keyboard.type("Goodbye");
    await shows(a, ["Goodbye wide world again", "second", "row"]);
    await a.locator("[data-cmt-post]").click();
    await expect.poll(() => a.locator("[data-z58-discussion] [role=alert]").allInnerTexts().then(all => all.join(" ")), { timeout: 15_000 })
      .toContain("These words changed. Copy your draft and select the words again.");
    expect(await composer(a).inputValue()).toBe("About hello");
    expect((await comments(h)).threads).toHaveLength(1);
  });
}, 120_000);

it("keeps a Library search, its filters and its caret, and shows edits while it has focus", async () => {
  await studio(["alpha one", "beta two"], async ({ rows, open }) => {
    const [a, b] = await Promise.all([open("owner", "&panel=library"), open("editor")]);
    const search = a.locator("[data-fp-q]");
    await a.locator('[data-q30kind="quotes"]').click();
    await search.click();
    const typing = a.keyboard.type("harbor ledger", { delay: 60 });
    await split(b, rows[0]!, 5);
    await shows(a, ["alpha", "one", "beta two"]);
    await typing;
    const at = () => a.evaluate(() => {
      const box = document.activeElement as HTMLInputElement;
      return box.hasAttribute("data-fp-q") ? [box.value, box.selectionStart] : null;
    });
    expect(await at()).toEqual(["harbor ledger", 13]);

    // A's own words, then straight back to the search.
    await caret(a, rows[1]!, 8);
    await a.keyboard.type(" more");
    await search.click();
    await a.keyboard.press("End");
    await a.keyboard.type(" page", { delay: 40 });
    await a.waitForTimeout(800);
    expect(await at()).toEqual(["harbor ledger page", 18]);
    expect(await a.locator('[data-q30kind="quotes"]').getAttribute("aria-checked")).toBe("true");
    await shows(b, ["alpha", "one", "beta two more"]);
  });
}, 90_000);

it("keeps the place and the section filter in Stash", async () => {
  await studio(["alpha one", ...Array.from({ length: 14 }, (_, i) => `stashed row ${i + 1}`)], async ({ h, rows, open }) => {
    const b = await open("editor");
    for (const id of rows.slice(1)) {
      await prose(b, id).hover();
      await b.locator(`[data-rowmenu="${id}"]`).click();
      await b.locator('[data-cmt-rm-item="stash"]').click();
      await undoFocused(b);
    }
    await expect.poll(async () => (await savedTexts(h)).length, { timeout: 10_000 }).toBe(1);
    const [notes, script] = await Promise.all([open("owner", "&panel=stash"), open("owner", "&panel=stash&stash-view=script")]);
    // The furthest item, with the keyboard, in both views of Stash.
    const last = { notes: `[data-more="${rows[1]!}"]`, script: `[data-sitem="${rows[1]!}"]` };
    const scrolled = (page: Page) => page.locator("#next-side-panel").evaluate(panel =>
      Math.max(...[panel, ...panel.querySelectorAll("*")].map(node => node.scrollTop)));
    await notes.locator(last.notes).focus();
    await script.locator("[data-xsec]").evaluate((node: HTMLSelectElement) => {
      node.value = node.options[1]!.value;
      node.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const section = await script.locator("[data-xsec]").inputValue();
    await script.locator(last.script).focus();
    const before = [await scrolled(notes), await scrolled(script)];
    expect(Math.min(...before)).toBeGreaterThan(0);
    await split(b, rows[0]!, 5);
    for (const page of [notes, script]) await shows(page, ["alpha", "one"]);
    await notes.waitForTimeout(500);
    expect(await script.locator("[data-xsec]").inputValue()).toBe(section);
    expect([await scrolled(notes), await scrolled(script)]).toEqual(before);
    for (const [page, selector] of [[notes, last.notes], [script, last.script]] as const)
      expect(await page.locator(selector).evaluate(node => node === document.activeElement)).toBe(true);
  });
}, 120_000);

it("keeps a long saved row to one line without losing its text or crowding Stash actions", async () => {
  const long = "W".repeat(200);
  const shared = "Environmental commissioners investigating the harbor ";
  await studio(["alpha one", long, "short row", shared + "collapse", shared + "closure",
    "The neighborhood transportation committee approved it", "The neighborhood transportation committee rejected it"], async ({ h, rows, open }) => {
    const editor = await open("editor");
    for (const id of rows.slice(1)) {
      await prose(editor, id).hover();
      await editor.locator(`[data-rowmenu="${id}"]`).click();
      await editor.locator('[data-cmt-rm-item="stash"]').click();
      await undoFocused(editor);
    }
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["alpha one"]);
    const page = await open("owner", "&panel=stash");
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(viewport);
      const region = page.locator(`[data-df-family="z44-stash"][data-df-variant="${viewport.width}x${viewport.height}"]`);
      const row = region.locator(`[data-sitem="${rows[1]!}"]`);
      const name = row.locator("[data-z44-saved-row] > [data-open]");
      const more = row.locator("[data-more]");
      await name.waitFor();
      expect(await name.textContent()).toBe("Saved row · " + "W".repeat(79) + "…");
      const geometry = await name.evaluate(node => {
        const style = getComputedStyle(node);
        const box = node.getBoundingClientRect();
        const line = parseFloat(style.lineHeight);
        const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
        const menu = node.closest("[data-sitem]")!.querySelector("[data-more]")!.getBoundingClientRect();
        const panel = node.closest("#next-side-panel")!.getBoundingClientRect();
        return { whiteSpace: style.whiteSpace, overflow: style.overflowX, ellipsis: style.textOverflow,
          oneLine: box.height <= line + padding + 1, clipped: node.scrollWidth > node.clientWidth,
          actionsFit: box.right <= menu.left + 1 && menu.right <= panel.right + 1 };
      });
      expect(geometry).toEqual({ whiteSpace: "nowrap", overflow: "hidden", ellipsis: "ellipsis",
        oneLine: true, clipped: true, actionsFit: true });
      expect(await region.locator(`[data-sitem="${rows[2]!}"] [data-open]`).textContent()).toBe("Saved row · short row");
      // Similar rows still show the words that tell them apart, however many they share.
      for (const [at, name] of [[3, "Environmental commissioners investigating… collapse"], [4, "Environmental commissioners investigating… closure"],
        [5, "The neighborhood transportation committee approved…"], [6, "The neighborhood transportation committee rejected…"]] as const) {
        const similar = region.locator(`[data-sitem="${rows[at]!}"] [data-open]`);
        expect(await similar.textContent()).toBe("Saved row · " + name);
        expect(await similar.evaluate(node => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth &&
          node.scrollHeight <= node.clientHeight), name + " is shown whole").toBe(true);
      }
      await more.click();
      await page.locator('[data-smenu] [data-sact="place"]').waitFor();
      await page.keyboard.press("Escape");
      await page.locator("[data-smenu]").waitFor({ state: "detached" });
    }
    await page.locator(`[data-more="${rows[1]!}"]`).click();
    await page.locator('[data-smenu] [data-sact="place"]').click();
    await page.locator("[data-place] [data-gap]").filter({ hasText: /^After .alpha/u }).first().click();
    await page.locator("[data-placego]").click();
    await page.locator("[data-place]").first().waitFor({ state: "detached" });
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["alpha one", long]);
  });
}, 90_000);

it("keeps History open where the reader is, and shows edits behind it", async () => {
  await studio(["alpha one", "beta two"], async ({ h, rows, open }) => {
    const { revision } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const checkpointId = randomUUID();
    await h.documents.createCheckpoint(h.projectId, h.actors.owner!, { checkpointId, clientMutationId: randomUUID(), sourceRevision: revision, name: "Before" });
    const [a, b] = await Promise.all([open("owner", "&float=history"), open("editor")]);
    const history = a.locator('[data-z62-history="available"]');
    await history.waitFor();
    // Whether History has ever gone from the page, even for a moment.
    await a.evaluate(() => {
      const seen = window as unknown as { gone: number };
      seen.gone = 0;
      const look = () => {
        if (!document.querySelector("[data-z62-history]")) seen.gone++;
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    const focused = () => a.evaluate(() => document.activeElement?.closest("[data-z62-history]")
      ? [...document.activeElement.attributes].map(({ name }) => name).find(name => name.startsWith("data-r32")) : null);
    await history.locator("[data-r32hist-close]").focus();
    await split(b, rows[0]!, 5);
    await shows(a, ["alpha", "one", "beta two"]);
    await a.waitForTimeout(500);
    expect(await focused()).toBe("data-r32hist-close");
    // A's own split too, and the saved list goes on to the newest revision by itself.
    await split(a, rows[1]!, 4);
    await shows(b, ["alpha", "one", "beta", "two"]);
    await shows(a, ["alpha", "one", "beta", "two"]);
    const newest = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).revision;
    await expect.poll(async () => await history.locator("[data-z62-revision]").first().getAttribute("data-z62-revision") === String(await newest()),
      { timeout: 10_000 }).toBe(true);
    expect(await history.locator(`[data-r32cp="${checkpointId}"]`).count()).toBe(1);
    expect(await a.evaluate(() => (window as unknown as { gone: number }).gone)).toBe(0);
  });
}, 90_000);

it("shows edits while Project settings are open, and leaves them open", async () => {
  await studio(["alpha one", "beta two"], async ({ rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await a.locator("[data-gear]").click();
    const field = a.locator('#next-z10-header [role="dialog"] :is(input, select, button):not([disabled])').first();
    await field.focus();
    await mark(a, '#next-z10-header [role="dialog"]');
    await split(b, rows[0]!, 5);
    await shows(a, ["alpha", "one", "beta two"]);
    expect(await kept(a, '#next-z10-header [role="dialog"]')).toBe(true);
    expect(await field.evaluate(node => node === document.activeElement)).toBe(true);
  });
}, 90_000);
