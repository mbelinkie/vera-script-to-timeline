import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasPostgres } from "./disposable-postgres.js";
import { caret, prose, status, texts } from "./next-live-studio.js";
import { sharedNextHost, type CatalogPerson, type SharedNextHost } from "./shared-next-host.js";

// #1979 with #1256: who may write and restore on /next/ when the VERA catalog holds the members.
describe.skipIf(!hasPostgres)("live edits for people from the VERA catalog", () => {
  let h: SharedNextHost;
  beforeAll(async () => { h = await sharedNextHost(); }, 120_000);
  afterAll(async () => { await h?.stop(); }, 60_000);
  const saved = async () => (await h.documents.getDocument(h.projectId, h.as("owner"))).document
    .activeDraft.blocks.flatMap(row => row.type === "narration" ? [row.text] : []);
  const type = async (page: Page, row: string, words: string) => {
    const end = (await prose(page, row).textContent())!.length;
    await caret(page, row, end);
    await page.keyboard.type(words);
  };

  it("lets the owner, an administrator and an Editor type and restore; a Researcher and a Viewer only watch", async () => {
    const { document, revision } = await h.documents.getDocument(h.projectId, h.as("owner"));
    const row = document.activeDraft.blocks.find(block => block.type === "narration")!;
    const before = await saved(), checkpointId = randomUUID();
    await h.documents.createCheckpoint(h.projectId, h.as("owner"), { checkpointId, clientMutationId: randomUUID(),
      sourceRevision: revision, name: "Before" });
    const people: CatalogPerson[] = ["owner", "administrator", "editor", "researcher", "viewer"];
    const pages = Object.fromEntries(await Promise.all(people.map(async who =>
      [who, await h.open(who)] as const))) as Record<CatalogPerson, Page>;
    const all = Object.values(pages);
    for (const who of ["owner", "administrator", "editor"] as const) {
      const now = (await texts(pages[who]))[0]!, words = " from " + who;
      await type(pages[who], row.id, words);
      for (const page of all) await expect.poll(async () => (await texts(page))[0]).toBe(now + words);
    }
    await expect.poll(async () => (await saved())[0]).toBe(before[0] + " from owner from administrator from editor");

    for (const who of ["researcher", "viewer"] as const) {
      expect(await pages[who].locator("#z20-script [contenteditable], [data-undo]").count(), who).toBe(0);
    }
    const checkpointCard = async (page: Page) => {
      const history = page.locator('[data-z62-history="available"]');
      if (!await history.count()) await page.locator("[data-r32hist-btn]").click();
      const card = history.locator(`[data-r32cp="${checkpointId}"]`);
      await card.locator("[data-r32cp-compare]").waitFor();
      return card;
    };
    // #896: the approved design gives read-only roles Compare only, not a disabled Restore.
    for (const who of ["researcher", "viewer"] as const) {
      expect(await (await checkpointCard(pages[who])).getByRole("button").allTextContents(), who).toEqual(["Compare with now"]);
    }
    for (const who of ["editor", "administrator"] as const) {
      if ((await saved())[0] === before[0]) {
        await type(pages.owner, row.id, " again");
        await expect.poll(async () => (await saved())[0]).toBe(before[0] + " again");
      }
      const button = (await checkpointCard(pages[who])).locator("[data-r32cp-restore]");
      await expect.poll(() => button.isEnabled()).toBe(true);
      await button.click();
      await pages[who].locator("[data-z62-restore-confirm]").click();
      for (const page of all) await expect.poll(() => texts(page)).toEqual(before);
      await expect.poll(saved).toEqual(before);
    }
    await Promise.all(all.map(page => page.context().close()));
    expect(h.errors).toEqual([]);
  }, 120_000);

  it("goes on writing when only the person's catalog admission was renewed while their page was away", async () => {
    const [owner, editor] = await Promise.all([h.open("owner"), h.open("editor")]);
    const { document } = await h.documents.getDocument(h.projectId, h.as("owner"));
    const row = document.activeDraft.blocks.find(block => block.type === "narration")!;
    await type(editor, row.id, " one");
    await expect.poll(async () => (await texts(owner))[0]).toContain(" one");
    await expect.poll(async () => (await saved())[0]).toContain(" one");
    // The browser keeps the page and closes its connection; the role and version stay as they were.
    await editor.evaluate(() => { window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
    await h.admin.query("UPDATE public.users SET admission_generation=admission_generation+1 WHERE id=$1", [h.ids.editor]);
    const ticket = editor.waitForResponse(response => response.url().endsWith("/collaboration-ticket"));
    await editor.evaluate(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
    expect((await ticket).status()).toBe(200);
    // Nothing can be typed until the new connection has the script.
    await expect.poll(async () => {
      if (!(await texts(editor))[0]!.includes(" two")) await type(editor, row.id, " two");
      return (await texts(owner))[0];
    }).toContain(" one two");
    await expect.poll(async () => (await saved())[0]).toContain(" one two");
    expect(await status(editor)).toBe("");
    await Promise.all([owner, editor].map(page => page.context().close()));
    expect(h.errors).toEqual([]);
  }, 90_000);

  it("goes on keeping unsent words while the project is archived, and saves them once it is back (#1184)", async () => {
    const page = await h.open("editor");
    page.on("dialog", dialog => { void dialog.accept(); });
    const { document } = await h.documents.getDocument(h.projectId, h.as("owner"));
    const row = document.activeDraft.blocks.find(block => block.type === "narration")!;
    const address = page.url();
    await page.route("**/collaboration-ticket", route => route.abort());
    await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
    await type(page, row.id, " kept through it");
    await page.waitForTimeout(1_000);
    await page.goto("about:blank");
    await page.unroute("**/collaboration-ticket");
    const archive = async (state: string) => {
      await h.admin.query("UPDATE public.projects SET state=$2,version=version+1 WHERE id=$1", [h.projectId, state]);
    };
    const load = async () => {
      await page.goto(address);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
    };
    await archive("archived");
    await load();
    await page.waitForTimeout(1_000);
    // Everyone only reads an archived project. Nobody changed this person's role.
    expect(await page.locator('[data-pop="notice"]').count()).toBe(0);
    expect(await page.locator("[data-rowmenu]:not([data-z20-unwired]), .row-music-picker").count()).toBe(0);
    expect((await h.documents.getDocument(h.projectId, h.as("owner"))).document.rowAudioSpans).toEqual(document.rowAudioSpans);
    await archive("active");
    await load();
    await page.locator('[data-notice="saved"]').waitFor();
    expect(await page.locator("#tl-nb").innerText()).toContain("signed in as Synthetic editor and can still edit");
    await expect.poll(async () => (await saved())[0]).toContain(" kept through it");
    await page.context().close();
    expect(h.errors).toEqual([]);
  }, 90_000);
});
