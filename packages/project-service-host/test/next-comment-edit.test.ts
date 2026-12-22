import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { approvedDesign, commentDesignFixture, differences, look, openThread, ready, SIZES,
  type DesignFixture, type Size } from "./comment-design.js";

// #1075: editing your own comments on /next/, against the approved TL1278 r2.
let f: DesignFixture, browser: Browser;
beforeAll(async () => { [f, browser] = await Promise.all([commentDesignFixture(), chromium.launch()]); }, 60_000);
afterAll(async () => { await browser?.close(); await f?.h.stop(); });

// At rest: nothing focused or hovered.
const blur = async (page: Page) => {
  await page.mouse.move(0, 0);
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
};
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttributeNames().find(name => name.startsWith("data-cmt-")));

it.each(Object.keys(SIZES) as Size[])("matches the approved edit states and earlier versions at %s", async size => {
  const design = await approvedDesign(browser), page = await f.open(browser, "editor", size);
  try {
    const found: Record<string, string[]> = {};
    const [, , mine] = f.messages.t4 as [string, string, string], dana = f.messages.t1![0]!;
    const part = async (state: string, selector: string, options?: { text?: boolean; box?: boolean }, ids: [string, string] = ["m6", mine]) => {
      const result = differences(await look(design.page, `[data-cmt-panel] [data-cmt-msg="${ids[0]}"] ${selector}`),
        await look(page, `[data-cmt-panel] [data-cmt-msg="${ids[1]}"] ${selector}`), options);
      if (result.length) found[state + ": " + selector] = result;
    };
    await openThread(page, f.threads.t4!);
    await design.scene("Edit · earlier versions", size);
    await page.locator(`[data-cmt-edited="${mine}"]`).click();
    await blur(page);
    if (process.env.TL1278_SHOTS) await page.screenshot({ path: `${process.env.TL1278_SHOTS}/versions-${size}.png` });
    for (const selector of ["[data-cmt-edited]", "[data-cmt-editbtn]", "[data-cmt-versions]", "[data-cmt-versions] > span", "[data-cmt-version]",
      "[data-cmt-version] > span:first-child", "[data-cmt-version] > span:last-child"]) await part("versions", selector);
    expect(await page.locator(`[data-cmt-edited="${mine}"]`).getAttribute("aria-label"))
      .toBe(await design.page.locator('[data-cmt-edited="m6"]').getAttribute("aria-label"));
    // Only your own messages have Edit.
    expect(await page.locator("[data-cmt-editbtn]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-cmt-editbtn")))).toEqual([mine]);

    const text = "Leaving this open until @wren hears it read back on Thursday.";
    const box = ["[data-cmt-editbox]", "[data-cmt-edit]", "[data-cmt-editsave]", "[data-cmt-editcancel]", "[data-cmt-editbox] > span:last-child"];
    await page.locator(`[data-cmt-edited="${mine}"]`).click();
    await page.locator(`[data-cmt-editbtn="${mine}"]`).click();
    expect(await focused(page)).toBe("data-cmt-edit");
    // Nothing to save until the text differs.
    expect(await page.locator("[data-cmt-editsave]").getAttribute("aria-disabled")).toBe("true");
    await page.locator("[data-cmt-edit]").fill(text);
    await design.scene("Edit · editing", size); await blur(page);
    for (const selector of box) await part("editing", selector);

    let release = () => {};
    const held = new Promise<void>(done => { release = done; });
    await page.route("**/comments/operations", async route => { await held; await route.abort(); }, { times: 1 });
    await page.locator("[data-cmt-editsave]").click();
    await page.locator("[data-cmt-editsave]", { hasText: "Saving…" }).waitFor();
    await design.scene("Edit · saving", size); await blur(page);
    for (const selector of box) await part("saving", selector);
    expect(await page.locator("[data-cmt-edit]").evaluate(node => (node as HTMLTextAreaElement).readOnly)).toBe(true);
    release();
    await page.locator("[data-cmt-editerr]").waitFor();
    expect(await focused(page)).toBe("data-cmt-editsave");
    await design.scene("Edit · save failed", size); await blur(page);
    for (const selector of [...box, "[data-cmt-editerr]"]) await part("failed", selector);
    expect(await page.locator("[data-cmt-edit]").inputValue()).toBe(text);
    await page.locator("[data-cmt-edit]").press("Escape");
    expect(await focused(page)).toBe("data-cmt-editbtn");
    expect(await page.locator(`[data-cmt-msg="${mine}"] p`).innerText()).toBe("Leaving this open until @wren hears it read back.");

    await design.scene("Edit · someone else’s versions", size);
    await page.locator("[data-cmt-close]").click();
    await openThread(page, f.threads.t1!);
    await page.locator(`[data-cmt-edited="${dana}"]`).click();
    await blur(page);
    for (const selector of ["[data-cmt-edited]", "[data-cmt-versions]", "[data-cmt-version]"]) await part("someone else", selector, {}, ["m1", dana]);
    expect(await page.locator("[data-cmt-editbtn]").count()).toBe(0);
    expect(found).toEqual({});
  } finally { await page.context().close(); await design.close(); }
}, 110_000);

it("saves a Viewer's edit once after a lost receipt, shows it live to someone else, and keeps it after a reload", async () => {
  const [viewer, producer] = await Promise.all([f.open(browser, "viewer"), f.open(browser, "owner")]);
  const errors: string[] = [];
  for (const page of [viewer, producer]) page.on("pageerror", error => errors.push(error.message));
  try {
    const threadId = f.threads.t6!, messageId = f.messages.t6![1]!, original = "Thursday morning works. I’ve asked the terminal manager.";
    await Promise.all([openThread(viewer, threadId), openThread(producer, threadId)]);
    // The Producer sees no way to change it, and is refused if they try.
    expect(await producer.locator("[data-cmt-editbtn]").count()).toBe(0);
    expect((await f.post("owner", { kind: "edit", threadId, messageId, body: "Not yours", mentionActorIds: [] })).status).toBe(403);
    const producerDraft = producer.locator("[data-cmt-composer]");
    await producerDraft.fill("Half a reply");
    await producerDraft.evaluate(node => { (node as HTMLTextAreaElement).setSelectionRange(2, 6); });

    await viewer.locator(`[data-cmt-editbtn="${messageId}"]`).click();
    await viewer.locator("[data-cmt-edit]").fill("Friday morning works.");
    // The server saves it, but the answer never arrives.
    await viewer.route("**/comments/operations", async route => { await route.fetch(); await route.abort(); }, { times: 1 });
    await viewer.keyboard.press("Control+Enter");
    await viewer.locator("[data-cmt-editsave]", { hasText: "Try again" }).waitFor();
    await viewer.locator("[data-cmt-editsave]").click();
    await viewer.locator(`[data-cmt-editbtn="${messageId}"]`).waitFor();
    expect(await focused(viewer)).toBe("data-cmt-editbtn");
    const saved = (await f.read()).threads.find(thread => thread.id === threadId)!.messages[1]!;
    expect(saved).toMatchObject({ body: "Friday morning works.", versions: [{ body: original }] });

    // Without a reload, and without disturbing what the Producer is typing.
    const message = producer.locator(`[data-cmt-msg="${messageId}"]`);
    await expect.poll(() => message.locator("p").innerText(), { timeout: 10_000 }).toBe("Friday morning works.");
    expect(await producerDraft.evaluate(node => { const field = node as HTMLTextAreaElement;
      return [field === document.activeElement, field.value, field.selectionStart, field.selectionEnd]; })).toEqual([true, "Half a reply", 2, 6]);
    await message.locator("[data-cmt-edited]").click();
    expect(await message.locator("[data-cmt-version] > span:last-child").allInnerTexts()).toEqual([original]);

    // The script moves on underneath both pages; the next edit still arrives.
    const head = await f.h.documents.getDocument(f.h.projectId, f.h.actors.owner!);
    await f.h.documents.putDocument(f.h.projectId, f.h.actors.owner!, { expectedRevision: head.revision, clientMutationId: crypto.randomUUID(),
      document: { ...head.document, title: "Renamed meanwhile" } });
    // A reply and a status change work on the older script too, and do not stop the page refreshing.
    await producerDraft.press("Control+Enter");
    await producer.locator("[data-cmt-msgs]", { hasText: "Half a reply" }).waitFor();
    await producer.locator("[data-cmt-resolve]").click();
    await producer.locator("[data-cmt-resolve]", { hasText: "Reopen" }).waitFor();
    expect(await producer.locator("[data-z58-discussion] [role=alert]").count()).toBe(0);
    await viewer.locator(`[data-cmt-editbtn="${messageId}"]`).click();
    await viewer.locator("[data-cmt-edit]").fill("Friday at nine works.");
    await viewer.locator("[data-cmt-editsave]").click();
    await expect.poll(() => message.locator("p").innerText(), { timeout: 10_000 }).toBe("Friday at nine works.");

    await producer.reload();
    await ready(producer);
    await openThread(producer, threadId);
    await message.locator("[data-cmt-edited]").click();
    expect(await message.locator("[data-cmt-version] > span:last-child").allInnerTexts()).toEqual(["Friday morning works.", original]);
    expect(errors).toEqual([]);
  } finally { await Promise.all([viewer.context().close(), producer.context().close()]); }
}, 90_000);

it("never loses an edit or the reader's place while a save or a refresh settles", async () => {
  const page = await f.open(browser, "editor");
  try {
    const threadId = f.threads.t5!, messageId = f.messages.t5![0]!;
    const failSlowly = async (operations = 1) => {
      let release = () => {};
      const held = new Promise<void>(done => { release = done; });
      await page.route("**/comments/operations", async route => { await held; await route.abort(); }, { times: operations });
      return release;
    };
    await openThread(page, threadId);
    await page.locator(`[data-cmt-editbtn="${messageId}"]`).click();
    await page.locator("[data-cmt-edit]").fill("A long correction");
    let release = await failSlowly();
    await page.locator("[data-cmt-editsave]").click();
    await page.locator("[data-cmt-editsave]", { hasText: "Saving…" }).waitFor();
    // Leaving while it saves keeps the text, says it failed, and shows it again on return.
    await page.locator("[data-cmt-close]").click();
    release();
    await page.locator("[data-cmt-toast]", { hasText: "Couldn’t save your edit" }).waitFor();
    await openThread(page, threadId);
    expect(await page.locator("[data-cmt-edit]").inputValue()).toBe("A long correction");
    await page.locator("[data-cmt-editerr]").waitFor();
    await page.locator("[data-cmt-editcancel]").click();
    await page.locator("[data-cmt-close]").click();

    // Moving on to the reply box while an edit saves: focus and typing stay there.
    const other = f.threads.t4!, mine = f.messages.t4![2]!;
    await openThread(page, other);
    await page.locator(`[data-cmt-editbtn="${mine}"]`).click();
    await page.locator("[data-cmt-edit]").fill("Another correction");
    release = await failSlowly();
    await page.locator("[data-cmt-editsave]").click();
    await page.locator("[data-cmt-editsave]", { hasText: "Saving…" }).waitFor();
    await page.locator("[data-cmt-composer]").click();
    await page.keyboard.type("Meanwhile");
    release();
    await page.locator("[data-cmt-editerr]").waitFor();
    expect(await focused(page)).toBe("data-cmt-composer");
    await page.keyboard.type(", more");
    expect(await page.locator("[data-cmt-composer]").inputValue()).toBe("Meanwhile, more");
    // The failed edit was saved after all, from another tab: the box closes by itself.
    expect((await f.post("editor", { kind: "edit", threadId: other, messageId: mine, body: "Another correction", mentionActorIds: [] })).status).toBe(200);
    await page.locator("[data-cmt-editbox]").waitFor({ state: "detached", timeout: 10_000 });
    expect(await page.locator(`[data-cmt-msg="${mine}"] p`).innerText()).toBe("Another correction");
    expect(await focused(page)).toBe("data-cmt-composer");

    // An edit that failed after they left keeps its text, even once they have started another one.
    await page.locator("[data-cmt-close]").click();
    await openThread(page, threadId);
    await page.locator(`[data-cmt-editbtn="${messageId}"]`).click();
    await page.locator("[data-cmt-edit]").fill("A second long correction");
    release = await failSlowly();
    await page.locator("[data-cmt-editsave]").click();
    await page.locator("[data-cmt-editsave]", { hasText: "Saving…" }).waitFor();
    await page.locator("[data-cmt-close]").click();
    release();
    await page.locator("[data-cmt-toast]", { hasText: "Couldn’t save your edit" }).waitFor();
    await openThread(page, other);
    await page.locator(`[data-cmt-editbtn="${mine}"]`).click();
    await page.locator("[data-cmt-editcancel]").click();
    await page.locator("[data-cmt-close]").click();
    await openThread(page, threadId);
    await page.locator(`[data-cmt-editbtn="${messageId}"]`).click();
    expect(await page.locator("[data-cmt-edit]").inputValue()).toBe("A second long correction");
    await page.locator("[data-cmt-editcancel]").click();

    // In the list, a refresh leaves a keyboard reader on the same thread.
    await page.locator("[data-cmt-close]").click();
    const item = page.locator(`[data-cmt-item="${threadId}"]`);
    await item.focus();
    expect((await f.post("viewer", { kind: "reply", threadId: other, messageId: crypto.randomUUID(), body: "One more", mentionActorIds: [] })).status).toBe(200);
    await expect.poll(() => page.locator(`[data-cmt-item="${other}"]`).innerText(), { timeout: 10_000 }).toContain("4 comments");
    expect(await item.evaluate(node => node === document.activeElement)).toBe(true);
  } finally { await page.context().close(); }
}, 90_000);
