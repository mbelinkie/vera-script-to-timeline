import { randomUUID } from "node:crypto";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";
import { loggedRange, researchRangeFixture } from "./research-range-fixture.js";
import { caret, prose, savedTexts, shows, studio, undoFocused } from "./next-live-studio.js";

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

it("#2267 creates Stash notes and logged clips at the approved top and section controls", async () => {
  const f = await researchRangeFixture({ signedIn: true });
  const browser = await chromium.launch();
  try {
    const owner = f.host.actors.owner!, start = await f.head(), sectionId = randomUUID();
    const document = structuredClone(start.document);
    document.stashSections = [{ id: sectionId, title: "Later", rowIds: [] }];
    await f.host.documents.putDocument(f.host.projectId, owner, {
      expectedRevision: start.revision, clientMutationId: randomUUID(), document });
    const address = f.host.origin + "/next/?project=" + f.host.projectId + "&panel=stash";
    const errors: string[] = [];
    const open = async (who: "owner" | "viewer") => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await context.addCookies([{ name: "qa_account", value: f.host.cookies[who]!.slice(11),
        url: f.host.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(address);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      return page;
    };
    const page = await open("owner");
    const top = page.locator("[data-addnote]"), menu = page.locator("[data-addnotemenu]");
    const sectionNote = page.locator('[data-secnote="' + sectionId + '"]');
    const sectionClip = page.locator('[data-secclip="' + sectionId + '"]');
    const input = page.locator("[data-noteedit]");
    const outline = async () => (await f.head()).document.stashOutline ?? [];
    const notes = async () => {
      const saved = (await f.head()).document;
      const rows = saved.stash?.flatMap(bundle => bundle.rows) ?? [];
      return (saved.stashOutline ?? []).filter(entry => entry.kind === "note").map(entry => {
        const row = rows.find(row => row.id === entry.rowId);
        return { id: entry.rowId, sectionId: entry.sectionId, text: row?.type === "narration" ? row.text : null };
      });
    };
    const before = await f.head();
    await top.click();
    await input.fill("Not saved");
    await input.press("Escape");
    await input.waitFor({ state: "detached" });
    expect(await f.head()).toEqual(before);

    async function addNote(trigger: typeof top, text: string, count: number) {
      await trigger.click();
      await input.fill(text);
      await input.press("Enter");
      await expect.poll(async () => (await notes()).length).toBe(count);
      // Enter starts a fresh note; Escape discards that blank draft.
      await expect.poll(() => input.inputValue()).toBe("");
      await input.press("Escape");
      await input.waitFor({ state: "detached" });
    }
    const initialNotes = (await notes()).length;
    await addNote(top, "First thought", initialNotes + 1);
    await addNote(top, "New first thought", initialNotes + 2);
    await addNote(sectionNote, "Later thought", initialNotes + 3);
    const created = await notes();
    expect(created.slice(0, 2).map(row => [row.sectionId, row.text])).toEqual([
      [null, "New first thought"], [null, "First thought"],
    ]);
    expect(created.at(-1)).toMatchObject({ sectionId, text: "Later thought" });

    const picker = page.locator("[data-picker]");
    const choices = picker.locator("[data-lib]");
    const openTopPicker = async () => { await menu.click(); await page.locator("[data-addclip]").click(); };
    const beforeCancel = await f.head();
    await openTopPicker();
    await choices.first().waitFor();
    await picker.locator("[data-pickerx]").click();
    await picker.waitFor({ state: "detached" });
    expect(await f.head()).toEqual(beforeCancel);

    const beforeClips = await outline();
    await openTopPicker();
    await choices.first().click();
    await picker.waitFor({ state: "detached" });
    await expect.poll(async () => (await outline()).length).toBe(beforeClips.length + 1);
    const topClip = (await outline())[0]!;
    expect(topClip).toMatchObject({ kind: "clip", sectionId: null });
    await sectionClip.click();
    await choices.first().click();
    await picker.waitFor({ state: "detached" });
    await expect.poll(async () => (await outline()).length).toBe(beforeClips.length + 2);
    const last = (await outline()).at(-1)!;
    expect(last).toMatchObject({ kind: "clip", sectionId });
    expect(last.rowId).not.toBe(topClip.rowId);
    const persisted = await f.head();
    const clips = persisted.document.stash!.flatMap(bundle => bundle.rows)
      .filter(row => [topClip.rowId, last.rowId].includes(row.id));
    expect(clips).toHaveLength(2);
    for (const row of clips) {
      expect(row).toMatchObject({ type: "visual_only", researchClip: { clipId: loggedRange.id, researchProjectId: loggedRange.projectId, clipVersion: 3,
        loggedSelection: { exportStartMs: 24_000, exportEndMs: 32_000 } } });
    }
    expect(persisted.document.activeDraft).toEqual(before.document.activeDraft);
    const reader = await open("viewer");
    for (const id of [...created.map(row => row.id), topClip.rowId, last.rowId])
      await reader.locator('[data-sitem="' + id + '"]').waitFor();
    expect(await reader.locator("[data-addnote], [data-addnotemenu], [data-secnote], [data-secclip]").count()).toBe(0);
    expect(await f.head()).toEqual(persisted);
    await page.locator("[data-undo]").click();
    await expect.poll(outline).toEqual([topClip, ...beforeClips]);
    expect(await notes()).toEqual(created);
    await page.locator("[data-undo]").click();
    await expect.poll(outline).toEqual(beforeClips);
    await page.locator("[data-undo]").click();
    await expect.poll(notes).toEqual(created.slice(0, -1));
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await f.stop();
  }
}, 90_000);
