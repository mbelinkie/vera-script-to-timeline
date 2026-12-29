import { randomUUID } from "node:crypto";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";
import { decodeMessage } from "@vera/project-collaboration";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";
import { researchRangeFixture } from "./research-range-fixture.js";
import { caret, narration, prose, savedTexts, shows, studio, undoFocused } from "./next-live-studio.js";

// #2229: a Stash item's own actions in a signed-in session, with someone else writing.
async function stashRow(page: Page, rowId: string) {
  await prose(page, rowId).hover();
  await page.locator(`[data-rowmenu="${rowId}"]`).click();
  await page.locator('[data-cmt-rm-item="stash"]').click();
  await undoFocused(page);
}

it("#2229 edits, moves and deletes a Stash row while the other person writes, one Undo step each", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const id = rows[1]!;
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    // A named Stash section to move to.
    const start = await saved(), sectionId = randomUUID();
    const document = structuredClone(start.document);
    document.stashSections = [{ id: sectionId, title: "Later", rowIds: [] }];
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document });
    const [a, b] = await Promise.all([open("owner", "&panel=stash"), open("editor", "&panel=stash")]);
    const stashed = async () => (await saved()).document.stash?.flatMap(bundle => bundle.rows).find(row => row.id === id);
    const section = async () => (await saved()).document.stashOutline?.find(entry => entry.rowId === id)?.sectionId ?? null;
    const words = async () => { const row = await stashed(); return row?.type === "narration" ? row.text : null; };
    const act = async (key: string) => {
      await a.locator(`[data-cmt-stash] [data-more="${id}"]`).click();
      await a.locator(`[data-smenu] [data-sact="${key}"]`).click();
    };
    await stashRow(a, id);
    await shows(b, ["alpha one", "gamma three"]);
    await expect.poll(words).toBe("beta two");

    // Cancel with typed words drops them. studio() fails on any page error.
    const editor = a.locator("dialog.stash-row-editor");
    await act("edit");
    await editor.locator("[data-narration-editor]").first().press("End");
    await a.keyboard.type(" dropped");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await editor.waitFor({ state: "detached" });
    expect(await words()).toBe("beta two");

    // The other person types between opening the editor and Save.
    await act("edit");
    await editor.locator("[data-narration-editor]").first().press("End");
    await a.keyboard.type(" again");
    await caret(b, rows[0]!, 9);
    await b.keyboard.type(" peer");
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one peer", "gamma three"]);
    await editor.locator(".stash-row-editor__save").click();
    await editor.waitFor({ state: "detached" });
    await expect.poll(words).toBe("beta two again");
    await b.locator(`[data-sitem="${id}"]`).filter({ hasText: "beta two again" }).waitFor();
    await a.locator("[data-undo]").click();
    await expect.poll(words).toBe("beta two");

    await act("move");
    const dialog = a.locator("dialog.z57-stash-dialog");
    await dialog.getByRole("radio", { name: "Later", exact: true }).check();
    await b.keyboard.type(" more");
    await shows(a, ["alpha one peer more", "gamma three"]);
    await dialog.getByRole("button", { name: "Move", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await expect.poll(section).toBe(sectionId);
    await b.reload({ waitUntil: "commit" });
    await b.locator(`[data-sitem="${id}"]`).waitFor();
    await a.locator("[data-undo]").click();
    await expect.poll(section).toBe(null);

    await act("delete");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await expect.poll(stashed).toBeUndefined();
    await b.locator(`[data-sitem="${id}"]`).waitFor({ state: "detached" });
    await a.locator("[data-undo]").click();
    await expect.poll(words).toBe("beta two");
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one peer more", "gamma three"]);
  });
}, 90_000);

it.each(["signed in", "local"] as const)("#2229 plays a Stash clip's own trim, and creates its visual-only row in one Undo step, %s", async mode => {
  const f = await researchRangeFixture({ signedIn: mode === "signed in" });
  const browser = await chromium.launch();
  try {
    // The trimmed clip left the script as its own row and is a clip in Stash.
    const owner = f.host.actors.owner!, id = f.otherId, start = await f.head();
    const document = structuredClone(start.document), blocks = document.activeDraft.blocks;
    const clip = blocks.pop()!;
    if (clip.type !== "visual_only") throw new Error("Missing the trimmed clip");
    document.stash = [{ id: randomUUID(), rows: [clip], supportingItems: [],
      originalGap: { sectionId: null, afterRowId: blocks.at(-1)!.id, beforeRowId: null } }];
    document.stashOutline = [{ rowId: id, kind: "clip", parentRowId: null, sectionId: null }];
    await f.host.documents.putDocument(f.host.projectId, owner, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    // The player only takes a well-formed video ID, which the synthetic clip lacks.
    await page.addInitScript(() => {
      const read = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const reply = await read(input, init);
        if (!reply.ok || !/\/authoring\/research\/.+\/clips\/[0-9a-f-]{36}$/u.test(new URL(reply.url).pathname)) return reply;
        const body = await reply.json() as { clip: { video: { youtubeVideoId: string } } };
        body.clip.video.youtubeVideoId = "synthetic01";
        return Response.json(body);
      };
    });
    page.on("pageerror", error => errors.push(error.message));
    const ready = () => page.locator('#next-frame[data-state="ready"]').waitFor();
    if (mode === "signed in") await context.addCookies([{ name: "qa_account", value: f.host.cookies.owner!.slice(11), url: f.host.origin, httpOnly: true, sameSite: "Strict" }]);
    else await f.open(page);
    const address = `${f.host.origin}/next/?project=${f.host.projectId}&panel=stash`;
    await page.goto(address);
    await ready();

    // Research logs 24–32 s. This saved use plays 26–30 s of it.
    const more = page.locator(`[data-more="${id}"]`);
    await more.click();
    await page.locator('[data-sact="open"]').click();
    await expect.poll(() => page.locator("[data-z55-stash-player] [data-footage-preview-range]").innerText())
      .toBe("Saved range: 26.000–30.000 s");
    await page.keyboard.press("Escape");

    await page.goto(address + "&stash-view=script");
    await ready();
    const restore = page.locator(`[data-xrestore="${id}"]`), dialog = page.locator("[data-z56-dialog][open]");
    const createRow = async () => {
      await dialog.getByRole("button", { name: /^Create visual-only row · / }).last().click();
      await dialog.waitFor({ state: "detached" });
      await page.locator("[data-oback]").click();
      await page.locator("[data-oaccept]").click();
      await dialog.waitFor({ state: "detached" });
    };
    const placed = async () => {
      const { document: now } = await f.head();
      return [now.activeDraft.blocks.map(row => row.id), now.stash?.length ?? 0];
    };
    const rows = blocks.map(row => row.id), parked = await f.head();
    expect(await restore.innerText()).toBe("Restore in Sorting…");
    await restore.click();
    await createRow();
    await expect.poll(placed).toEqual([[...rows, id], 0]);
    const created = await f.head();
    expect(created.revision).toBe(parked.revision + 1);
    // The same clip with its trim, not a copy or the whole logged range.
    expect(created.document.activeDraft.blocks.at(-1)).toMatchObject({ id, type: "visual_only", researchClip: clip.researchClip,
      visualOnlyTiming: { selectedSourceRange: { startFrame: 48, durationFrames: 96 } } });
    const reader = await context.newPage();
    await reader.goto(address);
    await reader.locator('#next-frame[data-state="ready"]').waitFor();
    await reader.locator(`[data-rowid="${id}"]`).first().waitFor();
    expect(await reader.locator(`[data-more="${id}"]`).count()).toBe(0);
    await reader.close();
    await page.locator("[data-undo]").click();
    await expect.poll(placed).toEqual([rows, 1]);

    // Research re-logs it: Use current goes with the same Accept, as one revision and one Undo.
    f.change();
    const before = await f.head();
    await restore.click();
    await page.locator('[data-z68-research-choice="update"]').click();
    await dialog.waitFor();
    expect(await f.head()).toEqual(before);
    await createRow();
    await expect.poll(placed).toEqual([[...rows, id], 0]);
    const used = await f.head();
    expect(used.revision).toBe(before.revision + 1);
    expect(used.document.activeDraft.blocks.at(-1)).toMatchObject({ id, researchClip: { clipVersion: 4 } });
    await page.locator("[data-undo]").click();
    await expect.poll(placed).toEqual([rows, 1]);
    expect((await f.head()).document).toEqual(before.document);
    expect(errors).toEqual([]);
  } finally { await browser.close(); await f.stop(); }
}, 90_000);

// #2241: exercise the two private Stash surfaces and the real signed-in save boundary.
it("#2241 stashes Sorting rows by drag and keyboard, puts one back, discards, then accepts in one Undo with peer text", async () => {
  await studio(["alpha one", "beta two", "gamma three", "delta four"], async ({ h, rows, open }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const parked = async () => (await saved()).document.stash?.flatMap(bundle => bundle.rows).map(row => row.id) ?? [];
    const initial = await saved();
    const a = await open("owner", "&panel=stash&z56-state=sorting");
    const b = await open("editor");
    const row = (id: string) => a.locator(`[data-orow="${id}"]`);
    const pending = (id: string) => a.locator(`[data-z56-pending-out="${id}"]`);
    const order = () => a.locator("[data-orow]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-orow")));
    const selectFirstTwo = async () => {
      await row(rows[0]!).focus();
      await a.keyboard.press("Space");
      await a.keyboard.press("Shift+ArrowDown");
      await expect.poll(() => a.locator("[data-ostashsel]").getAttribute("aria-disabled")).toBe("false");
    };
    const back = async (action: "data-oaccept" | "data-odiscardall") => {
      await a.locator("[data-oback]").click();
      // Discard asks once more; Playwright answers No unless told otherwise.
      if (action === "data-odiscardall") a.once("dialog", dialog => {
        expect(dialog.message()).toBe("Discard all Sorting changes?");
        void dialog.accept();
      });
      await a.locator(`[${action}]`).click();
      await a.locator("[data-oback]").waitFor({ state: "detached" });
    };
    await selectFirstTwo();
    await row(rows[0]!).locator("[data-ohandle]").dragTo(a.locator("[data-ostashdrop]"));
    await expect.poll(order).toEqual(rows.slice(2));
    await pending(rows[0]!).waitFor();
    await pending(rows[1]!).waitFor();
    expect(await saved()).toEqual(initial);
    await shows(b, ["alpha one", "beta two", "gamma three", "delta four"]);

    // The words say which row to put back, so they must be readable on the light Stash.
    const contrast = () => pending(rows[0]!).locator("[data-z56-pending-text]").evaluate(node => {
      const parts = (color: string) => color.match(/[\d.]+/gu)!.map(Number);
      const light = (color: string) => {
        const [r, g, b] = parts(color).slice(0, 3).map(value => value / 255)
          .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) as [number, number, number];
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      let behind: Element | null = node;
      while (behind && parts(getComputedStyle(behind).backgroundColor)[3] === 0) behind = behind.parentElement;
      const [low, high] = [getComputedStyle(node).color, getComputedStyle(behind!).backgroundColor].map(light)
        .sort((x, y) => x - y) as [number, number];
      return (high + 0.05) / (low + 0.05);
    });
    expect(await contrast()).toBeGreaterThan(4.5);

    // Changing the Stash view does not accept or discard the trial.
    await a.getByRole("button", { name: "From the script", exact: true }).click();
    await a.waitForURL(/stash-view=script/u);
    await expect.poll(contrast).toBeGreaterThan(4.5);
    await pending(rows[0]!).locator("[data-more]").click();
    const menu = a.locator("[data-z56-pending-menu]");
    expect(await menu.getByRole("menuitem").allTextContents()).toEqual(["Put back in the list"]);
    await menu.getByRole("menuitem", { name: "Put back in the list" }).press("Enter");
    await expect.poll(order).toEqual([rows[0], ...rows.slice(2)]);
    await expect.poll(() => a.evaluate(() => document.activeElement?.getAttribute("data-orow"))).toBe(rows[0]);
    await pending(rows[1]!).waitFor();
    expect(await saved()).toEqual(initial);
    await back("data-odiscardall");
    expect(await saved()).toEqual(initial);
    await shows(a, ["alpha one", "beta two", "gamma three", "delta four"]);

    await a.locator("[data-otosort]").click();
    await selectFirstTwo();
    await a.keyboard.press("s");
    await expect.poll(order).toEqual(rows.slice(2));
    await pending(rows[0]!).waitFor();
    await pending(rows[1]!).waitFor();
    expect(await saved()).toEqual(initial);
    // Another collaborator edits a row outside the selected run.
    await caret(b, rows[3]!, "delta four".length);
    await b.keyboard.type(" peer");
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one", "beta two", "gamma three", "delta four peer"]);
    expect(await parked()).toEqual([]);
    await back("data-oaccept");
    await expect.poll(() => savedTexts(h)).toEqual(["gamma three", "delta four peer"]);
    await expect.poll(parked).toEqual(rows.slice(0, 2));
    await a.locator("[data-undo]").click();
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one", "beta two", "gamma three", "delta four peer"]);
    await expect.poll(parked).toEqual([]);
    await shows(b, ["alpha one", "beta two", "gamma three", "delta four peer"]);

    const viewer = await open("viewer", "&panel=stash&stash-view=script&z56-state=sorting");
    expect(await viewer.locator("[data-oback], [data-ostashdrop], [data-z56-pending-out], [data-ostashsel]").count()).toBe(0);
  });
}, 90_000);

// #2241 with #2266: an opened row still goes to Stash, and Escape closes only the opened row.
it("#2241 stashes a row opened from its summary, and Escape keeps the pending Sorting changes", async () => {
  await studio(["alpha one", "beta two", "gamma three"], async ({ h, rows, open }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const initial = await saved();
    const a = await open("owner", "&panel=stash&z56-state=sorting");
    const row = (id: string) => a.locator(`[data-orow="${id}"]`);
    const detail = (id: string) => a.locator(`[data-z56-detail="${id}"]`);
    const pending = a.locator("[data-z56-pending-out]");
    const order = () => a.locator("[data-orow]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-orow")));
    const [first, second, third] = rows as [string, string, string];

    await row(second).locator("[data-obody]").click();
    await detail(second).waitFor();
    await row(second).locator("[data-ohandle]").dragTo(a.locator("[data-ostashdrop]"));
    await expect.poll(order).toEqual([first, third]);
    expect(await pending.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-z56-pending-out")))).toEqual([second]);
    expect(await a.locator("[data-z56-detail]").count()).toBe(0);

    // Escape closes the opened row, and leaves the pending row and Undo alone.
    await row(third).focus();
    await a.keyboard.press("Enter");
    await detail(third).waitFor();
    await a.keyboard.press("Escape");
    await expect.poll(() => detail(third).count()).toBe(0);
    expect(await a.evaluate(() => document.activeElement?.getAttribute("data-orow"))).toBe(third);
    await a.keyboard.press("Escape");
    expect(await order()).toEqual([first, third]);
    expect(await pending.count()).toBe(1);
    expect(await a.locator("[data-oundo]").getAttribute("aria-disabled")).toBe("false");

    // The keyboard path stashes an opened row too, and one Undo returns it.
    await a.keyboard.press("Enter");
    await detail(third).waitFor();
    await a.keyboard.press("s");
    await expect.poll(order).toEqual([first]);
    await expect.poll(() => pending.count()).toBe(2);
    await a.locator("[data-oundo]").click();
    await expect.poll(order).toEqual([first, third]);
    expect(await pending.count()).toBe(1);
    expect(await saved()).toEqual(initial);
  });
}, 90_000);

// #2252: minimal red/green oracle. The old selection button was inert.
it("#2252 stashes only the selected repeated word as a note, saves and undoes", async () => {
  await studio(["alpha beta alpha delta", "whole row"], async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=stash");
    const saved = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    const source = (await saved()).activeDraft.blocks[0];
    if (source?.type !== "narration") throw new Error("Expected narration");
    const ids = source.tokens.map(token => token.id);
    await caret(page, rows[0]!, 11, 16);
    await prose(page, rows[0]!).dispatchEvent("mouseup");
    const button = page.locator('[data-cmt-selbtn="stash"]');
    await button.waitFor();
    expect(await button.getAttribute("data-z51-unwired"), "selected-word Stash is still unwired").toBeNull();
    await button.click();
    await shows(page, ["alpha beta delta", "whole row"]);
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["alpha beta delta", "whole row"]);
    const after = await saved();
    const retained = after.activeDraft.blocks[0];
    const entry = after.stashOutline?.[0];
    const note = after.stash?.flatMap(bundle => bundle.rows).find(row => row.id === entry?.rowId);
    expect(entry).toMatchObject({ kind: "note", sectionId: null, parentRowId: null });
    expect(retained).toMatchObject({ id: source.id, tokens: [source.tokens[0], source.tokens[1],
      { ...source.tokens[3], startOffset: 11, endOffset: 16 }] });
    expect(note).toMatchObject({ type: "narration", text: "alpha", plainDirection: true,
      tokens: [{ id: ids[2], value: "alpha", startOffset: 0, endOffset: 5, spoken: false }] });
    await page.locator(`[data-cmt-stash] [data-more="${entry!.rowId}"]`).waitFor();
    await undoFocused(page);
    await page.locator("[data-undo]").click();
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["alpha beta alpha delta", "whole row"]);
    expect((await saved()).activeDraft.blocks[0]).toMatchObject({ id: source.id, tokens: source.tokens });
    expect((await saved()).stashOutline?.some(item => item.rowId === entry!.rowId) ?? false).toBe(false);
  });
}, 90_000);

it("#2252 preserves selected visual ownership, whole-row identity, reload and Viewer refusal", async () => {
  await studio(["one two three four", "whole row", "after row"], async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=stash");
    const saved = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    const select = async (id: string, from: number, to: number) => {
      await caret(page, id, from, to);
      await prose(page, id).dispatchEvent("mouseup");
    };
    const stash = async () => {
      const button = page.locator('[data-cmt-selbtn="stash"]');
      await button.waitFor();
      expect(await button.getAttribute("data-z51-unwired")).toBeNull();
      expect(await button.getAttribute("aria-disabled")).not.toBe("true");
      await button.click();
    };
    await select(rows[0]!, 4, 7);
    await page.locator('[data-cmt-selbtn="visual"]').click();
    await page.locator('[data-z51-selection-menu] [data-z51-action="select:placeholder"]').click();
    const visual = async () => {
      const row = (await saved()).activeDraft.blocks.find(item => item.id === rows[0]);
      return row?.type === "narration" ? row.primaryVisualSequence?.slots.find(slot =>
        slot.kind === "content" && slot.payload.kind === "visual" &&
        slot.payload.pictureKind === "intentional_placeholder") : undefined;
    };
    await expect.poll(visual, { timeout: 10_000 }).toBeDefined();
    const original = await visual();
    const before = await saved();
    const source = before.activeDraft.blocks[0];
    const whole = before.activeDraft.blocks[1];
    if (source?.type !== "narration" || whole?.type !== "narration" || original?.kind !== "content")
      throw new Error("Missing fixture");
    await select(rows[0]!, 4, 7);
    await stash();
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one three four", "whole row", "after row"]);
    const cut = await saved();
    const entry = cut.stashOutline?.[0];
    const moved = cut.stash?.flatMap(bundle => bundle.rows).find(row => row.id === entry?.rowId);
    expect(entry).toMatchObject({ kind: "row" });
    expect(moved).toMatchObject({ type: "narration", text: "two", tokens: [{ id: source.tokens[1]!.id }] });
    if (moved?.type !== "narration") throw new Error("Missing saved row");
    expect(moved.primaryVisualSequence?.slots).toEqual(expect.arrayContaining([expect.objectContaining({
      id: original.id, payload: original.payload,
    })]));
    expect(await visual()).toBeUndefined();

    await select(rows[1]!, 0, 9);
    await stash();
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one three four", "after row"]);
    const complete = await saved();
    expect(complete.stash?.flatMap(bundle => bundle.rows).find(row => row.id === whole.id))
      .toMatchObject({ id: whole.id, text: whole.text, tokens: whole.tokens });
    await page.locator("[data-undo]").click();
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one three four", "whole row", "after row"]);
    expect((await saved()).stash?.flatMap(bundle => bundle.rows).some(row => row.id === whole.id) ?? false).toBe(false);
    await select(rows[1]!, 0, 9);
    await stash();
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["one three four", "after row"]);
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await shows(page, ["one three four", "after row"]);
    await page.locator(`[data-cmt-stash] [data-more="${whole.id}"]`).waitFor();
    await page.locator(`[data-cmt-stash] [data-more="${moved.id}"]`).waitFor();

    const viewer = await open("viewer");
    await prose(viewer, rows[0]!).evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
    });
    await prose(viewer, rows[0]!).dispatchEvent("mouseup");
    await viewer.locator("[data-cmt-selbar]").waitFor();
    expect(await viewer.locator('[data-cmt-selbtn="stash"]').count()).toBe(0);
    const unchanged = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const current = unchanged.document.activeDraft.blocks[0];
    if (current?.type !== "narration") throw new Error("Missing active narration");
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const denied = await h.request("/authoring/command", "viewer", {
      method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": lease },
      body: JSON.stringify({ document: unchanged.document, command: { kind: "stash_selected_words",
        rowId: current.id, words: { startTokenId: current.tokens[0]!.id, endTokenId: current.tokens[0]!.id },
        bundleId: randomUUID(), stashRowId: randomUUID() } }),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "action_not_allowed" });
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(unchanged);
  });
}, 120_000);

// #2429: saved preorder, real native keyboard activation, and personal disclosure
// for both signed-in roles. No document/command write is needed to view a branch.
it("#2429 folds only a note's descendants with click, Enter and Space, independently for Editor and Viewer", async () => {
  await studio(["group first", "group second", "script stays"], async ({ h, rows, open }) => {
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const start = await saved(), sectionId = randomUUID(), groupId = randomUUID();
    const parent = narration("Outer note"), child = narration("Inner note"), deep = narration("Deep note");
    const leaf = narration("Deep leaf"), sibling = narration("Sibling note");
    const other = narration("Other branch"), otherLeaf = narration("Other leaf");
    let edited = start.document;
    const apply = (command: Parameters<typeof applyRowEditV2>[2]) => {
      const result = applyRowEditV2(edited, edited.rowEditRevision ?? 0, command);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      edited = result.document;
    };
    apply({ kind: "create_stash_section", sectionId, title: "Saved outline" });
    const note = (row: ReturnType<typeof narration>, parentRowId: string | null, afterRowId: string | null) =>
      apply({ kind: "create_stash_note", row, bundleId: randomUUID(), sectionId, parentRowId, afterRowId });
    note(parent, null, null);
    note(child, parent.id, null);
    note(deep, child.id, null);
    note(leaf, deep.id, null);
    note(sibling, parent.id, child.id);
    apply({ kind: "stash_group_rows", rowIds: [rows[0]!, rows[1]!], bundleId: randomUUID(),
      groupId, sectionId, parentRowId: parent.id, afterRowId: sibling.id });
    note(other, null, parent.id);
    note(otherLeaf, other.id, null);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document: edited });
    const before = await saved();
    const all = [parent.id, child.id, deep.id, leaf.id, sibling.id, rows[0]!, rows[1]!, other.id, otherLeaf.id];
    expect(before.document.stashOutline?.map(entry => entry.rowId)).toEqual(all);
    const writes: string[] = [];
    const watch = (page: Page) => {
      page.on("request", request => {
        const url = new URL(request.url());
        if (url.origin === h.origin && !["GET", "HEAD", "OPTIONS"].includes(request.method()) &&
            /\/(?:document|command|extras-operations|checkpoints|row-operations|comment-operations)$/u.test(url.pathname))
          writes.push(request.method() + " " + url.pathname);
      });
      page.on("websocket", socket => {
        if (new URL(socket.url()).pathname !== `/authoring/projects/${h.projectId}/collaboration`) return;
        socket.on("framesent", ({ payload }) => {
          if (typeof payload !== "string" && decodeMessage(payload)?.type === "clientUpdate")
            writes.push("collaboration clientUpdate");
        });
      });
      return Promise.resolve();
    };
    const editor = await open("editor", "&panel=stash", watch);
    const viewer = await open("viewer", "&panel=stash", watch);
    await expect.poll(() => editor.locator("[data-topline1] [data-chip]").getAttribute("aria-label")).toBe("Your role: Editor");
    await expect.poll(() => viewer.locator("[data-topline1] [data-chip]").getAttribute("aria-label")).toBe("Your role: Viewer, read only");
    const root = (page: Page) => page.locator("[data-cmt-stash]");
    const fold = (page: Page, id: string) => root(page).locator(`button[data-z44-note-fold="${id}"]`);
    const item = (page: Page, id: string) => root(page).locator(`[data-sitem="${id}"]`);
    const visible = (page: Page, ids: string[]) => expect.poll(() => root(page).locator("[data-sitem]")
      .evaluateAll(nodes => nodes.map(node => node.getAttribute("data-sitem")))).toEqual(ids);
    const state = async (page: Page, id: string, title: string, expanded: boolean) => {
      const button = fold(page, id);
      await expect.poll(() => button.count()).toBe(1);
      expect(await button.getAttribute("data-z44-unwired")).toBeNull();
      expect(await button.getAttribute("data-unavailable-control")).toBeNull();
      expect(await button.getAttribute("aria-disabled")).not.toBe("true");
      expect(await button.getAttribute("aria-expanded")).toBe(String(expanded));
      expect(await item(page, id).getAttribute("aria-expanded")).toBe(String(expanded));
      expect(await button.getAttribute("aria-label")).toBe((expanded ? "Collapse" : "Expand") + " items under “" + title + "”");
      expect(await button.innerText()).toBe(expanded ? "▾" : "▸");
    };
    const counts = await root(editor).locator("[data-breakdown]").innerText();
    for (const page of [editor, viewer]) {
      await visible(page, all);
      // Exercise the pre-existing chevron first: the pinned baseline must fail
      // because clicking it leaves descendants visible, not because a new
      // data-z44-note-fold test selector is absent.
      const existingArrow = item(page, parent.id).locator(`button[data-chev="${parent.id}"]`);
      expect(await existingArrow.count()).toBe(1);
      await existingArrow.click();
      await visible(page, [parent.id, other.id, otherLeaf.id]);
      await state(page, parent.id, parent.text, false);
      await existingArrow.click();
      await visible(page, all);
      await state(page, parent.id, parent.text, true);
      expect(await fold(page, leaf.id).count()).toBe(0);
    }
    for (const [page, peer] of [[editor, viewer], [viewer, editor]] as const) {
      const parentFold = fold(page, parent.id);
      await fold(page, child.id).click();
      await visible(page, all.filter(id => id !== deep.id && id !== leaf.id));
      await state(page, child.id, child.text, false);
      await parentFold.click();
      await visible(page, [parent.id, other.id, otherLeaf.id]);
      await state(page, parent.id, parent.text, false);
      expect(await parentFold.evaluate(node => node === document.activeElement)).toBe(true);
      expect(await root(page).locator("[data-breakdown]").innerText()).toBe(counts);
      await visible(peer, all);
      expect(await saved()).toEqual(before);
      // Reopening the outer note restores the nested note's own folded state.
      await page.keyboard.press("Enter");
      await visible(page, all.filter(id => id !== deep.id && id !== leaf.id));
      await state(page, parent.id, parent.text, true);
      await state(page, child.id, child.text, false);
      expect(await parentFold.evaluate(node => node === document.activeElement)).toBe(true);
      await page.keyboard.press("Space");
      await visible(page, [parent.id, other.id, otherLeaf.id]);
      await state(page, parent.id, parent.text, false);
      await page.keyboard.press("Space");
      await visible(page, all.filter(id => id !== deep.id && id !== leaf.id));
      await fold(page, child.id).focus();
      await page.keyboard.press("Enter");
      await visible(page, all);
      await state(page, child.id, child.text, true);
      expect(await saved()).toEqual(before);
    }
    expect(writes).toEqual([]);
    expect(await saved()).toEqual(before);
  });
}, 120_000);
