import { randomUUID } from "node:crypto";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { approvedDesign, commentDesignFixture, differences, look, openThread, ready, SIZES,
  type DesignFixture, type Size } from "./comment-design.js";

// #1351: deleting your own comments on /next/, against the approved TL1278 r2.
let f: DesignFixture, browser: Browser;
beforeAll(async () => { [f, browser] = await Promise.all([commentDesignFixture(), chromium.launch()]); }, 60_000);
afterAll(async () => { await browser?.close(); await f?.h.stop(); });

const blur = async (page: Page) => {
  await page.mouse.move(0, 0);
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
};
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttributeNames().find(name => name.startsWith("data-cmt-")));

it.each(Object.keys(SIZES) as Size[])("matches the approved confirmation, placeholder and toast at %s", async size => {
  const design = await approvedDesign(browser), page = await f.open(browser, "editor", size);
  try {
    const found: Record<string, string[]> = {};
    const same = async (name: string, reference: string, app: string, options?: { text?: boolean; box?: boolean }) => {
      const result = differences(await look(design.page, reference), await look(page, app), options);
      if (result.length) found[name] = result;
    };
    const first = f.messages.t6![0]!;
    await openThread(page, f.threads.t6!);
    await design.scene("Production note · open", size); await blur(page);
    await same("link", '[data-cmt-delbtn="m8"]', `[data-cmt-delbtn="${first}"]`);
    // Only your own message has Delete.
    expect(await page.locator("[data-cmt-delbtn]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-cmt-delbtn")))).toEqual([first]);
    await page.locator(`[data-cmt-delbtn="${first}"]`).click();
    expect(await focused(page)).toBe("data-cmt-delcancel");
    await design.scene("Delete · confirm", size); await blur(page);
    if (process.env.TL1278_SHOTS) await page.screenshot({ path: `${process.env.TL1278_SHOTS}/confirm-${size}.png` });
    for (const part of ["", " > span:first-child", " > span:nth-child(2)", " [data-cmt-delok]", " [data-cmt-delcancel]"]) {
      await same("confirm" + part, "[data-cmt-delconfirm]" + part, "[data-cmt-delconfirm]" + part);
    }
    await page.locator("[data-cmt-delcancel]").press("Escape");
    expect(await focused(page)).toBe("data-cmt-delbtn");
    expect(await page.locator("[data-cmt-delconfirm]").count()).toBe(0);

    // The saved comments after the deletion, without changing them for the other size.
    const view = await f.read("editor");
    const thread = view.threads.find(item => item.id === f.threads.t6)!;
    Object.assign(thread, { messages: [{ id: first, actorId: thread.messages[0]!.actorId, body: "", mentionActorIds: [], deleted: true }, thread.messages[1]] });
    await page.route("**/comments", route => route.fulfill({ json: { ...view, commentRevision: view.commentRevision + 1 } }));
    await page.locator("[data-cmt-deleted]").waitFor();
    await design.scene("Delete · Comment deleted", size); await blur(page);
    await same("placeholder", "[data-cmt-deleted]", "[data-cmt-deleted]");
    await same("placeholder pill", "[data-cmt-panel] [data-cmt-pill]", "[data-cmt-panel] [data-cmt-pill]");
    expect(found).toEqual({});
  } finally { await page.context().close(); await design.close(); }
}, 90_000);

it("deletes a first message, a reply and a whole thread for good, live for everyone else", async () => {
  const [editor, viewer] = await Promise.all([f.open(browser, "editor"), f.open(browser, "viewer")]);
  const design = await approvedDesign(browser);
  const errors: string[] = [];
  for (const page of [editor, viewer]) page.on("pageerror", error => errors.push(error.message));
  try {
    const thread = f.threads.t6!, [first, reply] = f.messages.t6 as [string, string];
    await Promise.all([openThread(editor, thread), openThread(viewer, thread)]);
    // A failed deletion says so, keeps the message and can be tried again.
    await editor.locator(`[data-cmt-delbtn="${first}"]`).click();
    await editor.route("**/comments/operations", route => route.abort(), { times: 1 });
    await editor.locator("[data-cmt-delok]").click();
    await editor.locator("[data-cmt-delerr]").waitFor();
    expect((await f.read()).threads.find(item => item.id === thread)!.messages[0]!.body).toMatch(/^Record a clean/u);
    // Leaving while a deletion fails must not look like it worked.
    let release = () => {};
    const held = new Promise<void>(done => { release = done; });
    await editor.route("**/comments/operations", async route => { await held; await route.abort(); }, { times: 1 });
    await editor.locator("[data-cmt-delok]").click();
    await editor.locator('[data-cmt-delok][aria-disabled="true"]').waitFor();
    await editor.locator("[data-cmt-close]").click();
    // Nothing else of theirs can be changed until that settles, or the failure would have nowhere to show.
    await openThread(editor, f.threads.t5!);
    await editor.locator("[data-cmt-editbtn]").click();
    expect(await editor.locator("[data-cmt-edit]").count()).toBe(0);
    await editor.locator("[data-cmt-close]").click();
    release();
    await editor.locator("[data-cmt-toast]", { hasText: "Couldn’t delete your comment" }).waitFor();
    await openThread(editor, thread);
    await editor.locator("[data-cmt-delerr]").waitFor();
    await editor.locator("[data-cmt-delok]").click();
    await editor.locator(`[data-cmt-deleted="${first}"]`).waitFor();
    expect(await focused(editor)).toBe("data-cmt-deleted");
    // The other person sees it go without a reload; the thread, its type and its words stay.
    await viewer.locator(`[data-cmt-deleted="${first}"]`).waitFor({ timeout: 10_000 });
    expect(await viewer.locator("[data-cmt-msgs]").innerText()).not.toContain("Record a clean");
    expect(await viewer.locator("[data-cmt-panel] [data-cmt-pill]").innerText()).toBe("Production note");
    expect(await viewer.locator(`[data-cmt-hl="${thread}"]`).count()).toBeGreaterThan(0);

    // The Viewer's reply is now the last message, so the thread goes with it.
    await editor.locator("[data-cmt-composer]").fill("Typing a reply");
    // A reply they have not sent would go too, so the question says so for as long as that is true.
    const asks = "This can’t be undone. Earlier versions are deleted too. The thread has no replies, so it goes too.";
    const question = viewer.locator("[data-cmt-delconfirm] > span:nth-child(2)"), typed = viewer.locator("[data-cmt-composer]");
    await typed.fill("One more thought");
    await viewer.locator(`[data-cmt-delbtn="${reply}"]`).click();
    expect(await question.innerText()).toBe(asks + " Your unsent reply will be lost.");
    // Esc in the reply answers the question, and keeps the reply.
    await typed.press("Escape");
    expect(await viewer.locator("[data-cmt-delconfirm]").count()).toBe(0);
    expect(await focused(viewer)).toBe("data-cmt-delbtn");
    expect(await typed.inputValue()).toBe("One more thought");
    await viewer.locator(`[data-cmt-delbtn="${reply}"]`).click();
    await typed.fill("");
    expect(await question.innerText()).toBe(asks);
    await viewer.locator("[data-cmt-delok]").click();
    const toast = viewer.locator("[data-cmt-toast]");
    await toast.waitFor();
    expect(await toast.locator("span").innerText()).toBe("Comment deleted.");
    await design.scene("Citation · open", "1280x800");
    await design.page.locator('[data-cmt-delbtn="m7"]').click();
    await design.page.locator('[data-cmt-delok="m7"]').click();
    expect(differences(await look(design.page, "[data-cmt-toast]"), await look(viewer, "[data-cmt-toast]"))).toEqual([]);
    expect(await focused(viewer)).toBe("data-cmt-item");
    expect(await viewer.locator(`[data-cmt-item="${thread}"], [data-cmt-hl~="${thread}"]`).count()).toBe(0);
    await toast.waitFor({ state: "detached" });
    // It leaves the Editor's rail and script too, and says why their reply cannot be posted.
    await editor.locator("[data-cmt-toast]", { hasText: "your reply can’t be posted" }).waitFor({ timeout: 10_000 });
    expect(await editor.locator(`[data-cmt-item="${thread}"], [data-cmt-hl~="${thread}"], [data-cmt-panel]`).count()).toBe(0);

    // A reply in a longer thread simply disappears, with its earlier versions.
    const mine = f.messages.t4![2]!;
    await openThread(editor, f.threads.t4!);
    await editor.locator("[data-cmt-composer]").fill("Still typing");
    await editor.locator(`[data-cmt-delbtn="${mine}"]`).click();
    // Esc also answers it after a look at the earlier versions.
    await editor.locator(`[data-cmt-edited="${mine}"]`).click();
    await editor.locator(`[data-cmt-edited="${mine}"]`).press("Escape");
    expect(await editor.locator("[data-cmt-delconfirm]").count()).toBe(0);
    expect(await focused(editor)).toBe("data-cmt-delbtn");
    await editor.locator(`[data-cmt-delbtn="${mine}"]`).click();
    expect(await editor.locator("[data-cmt-delconfirm] > span:nth-child(2)").innerText()).toBe("This can’t be undone. Earlier versions are deleted too.");
    await editor.locator("[data-cmt-delok]").click();
    await editor.locator(`[data-cmt-msg="${mine}"]`).waitFor({ state: "detached" });
    // This thread stays, and so does the reply being typed in it.
    expect(await editor.locator("[data-cmt-composer]").inputValue()).toBe("Still typing");
    expect(await focused(editor)).toBe("data-cmt-composer");

    // Nothing the browser can ask for still holds the words, for any role, after a reload.
    for (const who of ["owner", "editor", "viewer"] as const) {
      for (const path of [f.commentPath, "/authoring/projects/" + f.h.projectId + "/history", "/authoring/projects/" + f.h.projectId + "/document"]) {
        expect(await (await f.h.request(path, who)).text()).not.toMatch(/Record a clean|Thursday morning works|until Wren hears|until @wren hears/u);
      }
    }
    await editor.reload();
    await ready(editor);
    const panel = await openThread(editor, f.threads.t4!);
    expect(await panel.locator("[data-cmt-msg]").count()).toBe(2);
    expect(await editor.content()).not.toMatch(/Record a clean|until Wren hears|until @wren hears/u);
    // The Producer still cannot delete the others' words.
    expect((await f.post("owner", { kind: "delete", threadId: f.threads.t5!, messageId: f.messages.t5![0]! })).status).toBe(403);
    expect(errors).toEqual([]);
  } finally { await design.close(); await Promise.all([editor.context().close(), viewer.context().close()]); }
}, 100_000);

it("offers a Researcher Delete on their own comments only, and does what it says", async () => {
  const row = f.rows.s05!, [from, to] = [row.tokens[0]!.id, row.tokens[1]!.id];
  const say = async (who: "researcher" | "viewer", operation: Record<string, unknown>) => {
    const messageId = randomUUID();
    await f.service.applyOperation(f.h.projectId, f.h.actors[who]!, { expectedCommentRevision: (await f.read()).commentRevision,
      clientMutationId: randomUUID(), operation: { messageId, mentionActorIds: [], ...operation } });
    return messageId;
  };
  const start = async (body: string) => {
    const threadId = randomUUID();
    return { threadId, first: await say("researcher", { kind: "create", threadId, body,
      anchor: { kind: "text", blockId: row.id, startTokenId: from, endTokenId: to } }) };
  };
  // Their reply under the Producer's note, a thread of theirs the Viewer answered, and one nobody did.
  const theirs = f.threads.t3!, note = f.messages.t3![0]!;
  const reply = await say("researcher", { kind: "reply", threadId: theirs, body: "I can check the year." });
  const answered = await start("Is this the right morning?"), alone = await start("Check the ferry times.");
  const answer = await say("viewer", { kind: "reply", threadId: answered.threadId, body: "Yes, the first one." });
  const page = await f.open(browser, "researcher");
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const offered = () => page.locator("[data-cmt-delbtn]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-cmt-delbtn")));
    const shown = () => page.locator("[data-cmt-panel] [data-cmt-msg]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-cmt-msg")));
    const asks = page.locator("[data-cmt-delconfirm] > span:nth-child(2)"), forGood = "This can’t be undone. Earlier versions are deleted too.";
    const ask = async (messageId: string, words: string) => {
      await page.locator(`[data-cmt-delbtn="${messageId}"]`).click();
      expect(await asks.innerText()).toBe(words);
      expect(await focused(page)).toBe("data-cmt-delcancel");
    };

    // A reply: Delete is on theirs, not on the Producer's, and Esc changes nothing.
    await openThread(page, theirs);
    expect(await shown()).toEqual([note, reply]);
    expect(await offered()).toEqual([reply]);
    await ask(reply, forGood);
    await page.keyboard.press("Escape");
    expect(await page.locator("[data-cmt-delconfirm]").count()).toBe(0);
    expect(await offered()).toEqual([reply]);
    await ask(reply, forGood);
    await page.locator("[data-cmt-delok]").click();
    await page.locator(`[data-cmt-msg="${reply}"]`).waitFor({ state: "detached" });
    expect(await shown()).toEqual([note]);
    expect(await offered()).toEqual([]);
    await page.locator("[data-cmt-close]").click();

    // A first message with a reply: the thread stays, and the Viewer's answer never has Delete.
    await openThread(page, answered.threadId);
    expect(await offered()).toEqual([answered.first]);
    await ask(answered.first, forGood + " The replies stay.");
    await page.locator("[data-cmt-delok]").click();
    expect(await page.locator(`[data-cmt-deleted="${answered.first}"]`).innerText()).toBe("Comment deleted");
    expect(await shown()).toEqual([answered.first, answer]);
    expect(await offered()).toEqual([]);
    await page.locator("[data-cmt-close]").click();

    // A thread nobody answered goes with its only message.
    await openThread(page, alone.threadId);
    await ask(alone.first, forGood + " The thread has no replies, so it goes too.");
    await page.locator("[data-cmt-delok]").click();
    await page.locator("[data-cmt-toast]", { hasText: "Comment deleted." }).waitFor();
    expect(await page.locator(`[data-cmt-item="${alone.threadId}"], [data-cmt-hl~="${alone.threadId}"]`).count()).toBe(0);

    // The server says the same as the page.
    expect((await f.post("researcher", { kind: "delete", threadId: theirs, messageId: note })).status).toBe(403);
    const saved = (await f.read("researcher")).threads;
    expect(saved.find(item => item.id === theirs)!.messages.map(message => message.id)).toEqual([note]);
    expect(saved.some(item => item.id === alone.threadId)).toBe(false);
    expect(errors).toEqual([]);
  } finally { await page.context().close(); }
}, 60_000);
