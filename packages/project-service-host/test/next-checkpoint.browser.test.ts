import { randomUUID } from "node:crypto";
import { chromium, type Page, type Request, type Route } from "playwright";
import type { CheckpointCreateReceipt } from "@vera/project-documents";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, savedTexts, shows, studio, type Fixture } from "./next-live-studio.js";

// #2060: a named checkpoint saved from History on /next/, by a signed-in Producer
// or Editor and in the local editor, against the real host and its saved documents.
const lines = ["The harbour opens at dawn", "Boats leave before the fog"];
const history = (page: Page) => page.locator("[data-z62-history]");
const nameField = (page: Page) => page.locator("#r32-cp-name");
const head = (h: Fixture) => h.documents.getDocument(h.projectId, h.actors.owner!);
const checkpoints = async (h: Fixture) =>
  (await h.documents.listCheckpoints(h.projectId, h.actors.owner!, { limit: 20 })).checkpoints;
const names = async (h: Fixture) => (await checkpoints(h)).map(row => row.name).sort();
const isCreate = (request: Request) => request.method() === "POST" && new URL(request.url()).pathname.endsWith("/checkpoints");
/** Every checkpoint this page tries to save, in order. */
function creates(page: Page) {
  const bodies: { checkpointId: string; clientMutationId: string; name: string; sourceRevision: number }[] = [];
  page.on("request", request => { if (isCreate(request)) bodies.push(request.postDataJSON() as typeof bodies[number]); });
  return bodies;
}
async function openHistory(page: Page) {
  await page.locator("button[data-r32hist-btn]").click();
  await page.locator('[data-z62-history="available"]').waitFor();
}
/** The open panel shows this saved revision, and nothing is loading. */
const settled = (page: Page, revision: number) => page.locator(
  `[data-z62-history="available"] [data-z62-revision="${revision}"]:first-child`).waitFor();
const saidNamed = (page: Page, name: string, revision: number) =>
  history(page).getByText(`Named checkpoint “${name}” (revision ${revision}).`).waitFor();

/** Type a name and save it. The checkpoint is of the saved revision on screen, and is listed. */
async function save(h: Fixture, page: Page, who: string, name: string, how: "Enter" | "Save") {
  const source = await head(h);
  await settled(page, source.revision);
  await expect.poll(() => nameField(page).isEnabled()).toBe(true);
  await nameField(page).click();
  await page.keyboard.type(name);
  const answer = page.waitForResponse(response => isCreate(response.request()));
  if (how === "Enter") await page.keyboard.press("Enter");
  else await history(page).locator("[data-r32cp-save]").click();
  expect((await answer).status()).toBe(201);
  const created = await (await answer).json() as CheckpointCreateReceipt;
  expect(created).toMatchObject({ name, sourceRevision: source.revision, sourceDigest: source.digest,
    createdBy: h.actors[who]!.principalId, approval: null, duplicateDelivery: false });
  await saidNamed(page, name, source.revision);
  const card = history(page).locator(`[data-r32cp="${created.checkpointId}"]`);
  expect(await card.innerText()).toContain(name);
  expect(await nameField(page).inputValue()).toBe("");
  return { source, card };
}
/** Restore it from its own card: the script on screen and the saved script are the checkpoint's again. */
async function restore(h: Fixture, page: Page, { source, card }: Awaited<ReturnType<typeof save>>, texts: string[]) {
  const before = await head(h);
  await settled(page, before.revision);
  await expect.poll(() => card.locator("[data-r32cp-restore]").isEnabled()).toBe(true);
  await card.locator("[data-r32cp-restore]").click();
  await page.locator("[data-z62-restore-confirm]").click();
  await expect.poll(async () => (await head(h)).revision).toBe(before.revision + 1);
  expect((await head(h)).digest).toBe(source.digest);
  await settled(page, before.revision + 1);
  await shows(page, texts);
}
// #2108: page.route() can resolve before a busy page's requests really go through it. A route added
// just before the key that sends the request then never sees it, and its test waits for nothing.
// So these pages have their route from before they load, and a test only says which request it wants.
const wanted = new WeakMap<Page, Map<string, (route: Route) => void>>();
async function interceptable(page: Page) {
  const next = new Map<string, (route: Route) => void>();
  wanted.set(page, next);
  await page.route(/\/(?:checkpoints|document)$/u, async route => {
    const path = new URL(route.request().url()).pathname.split("/").at(-1)!, take = next.get(path);
    if (!take) return route.continue();
    next.delete(path);
    take(route);
  });
}
/** Press Enter and hold the next request to `path` that follows. The caller lets it go on, or ends it. */
async function enterAndHold(page: Page, path: "checkpoints" | "document", what: string) {
  const held = new Promise<Route>(resolve => { wanted.get(page)!.set(path, resolve); });
  await page.keyboard.press("Enter");
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(new Error(`Waited 10 s after Enter, and the page never sent ${what} (…/${path}).`)); }, 10_000);
  });
  try { return await Promise.race([held, late]); } finally { clearTimeout(timer); }
}
/** Enter saves the named checkpoint: the host stores it, and its answer never arrives. `before` runs in between. */
async function enterAndLoseAnswer(page: Page, before: () => Promise<void> = () => Promise.resolve()) {
  const route = await enterAndHold(page, "checkpoints", "the named checkpoint");
  const response = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
  expect(response.status()).toBe(201);
  await before();
  await route.abort();
}
/** The panel says it does not know, keeps the name, and Retry repeats the same request: one checkpoint. */
async function retry(h: Fixture, page: Page, sent: ReturnType<typeof creates>, name: string, revision: number) {
  await history(page).getByText("Checkpoint delivery is uncertain. Retry the same checkpoint.").waitFor();
  expect(await nameField(page).inputValue()).toBe(name);
  const again = history(page).getByRole("button", { name: "Retry save", exact: true });
  await expect.poll(() => again.isEnabled()).toBe(true);
  const from = sent.length;
  await again.click();
  await saidNamed(page, name, revision);
  expect(sent.slice(from)).toEqual([sent[from - 1]]);
  expect((await names(h)).filter(value => value === name)).toEqual([name]);
  expect(await history(page).getByText("uncertain").count()).toBe(0);
  expect(await history(page).locator("[data-r32cp]").filter({ hasText: name }).count()).toBe(1);
}

it("#2060 a signed-in Producer and Editor each save, see and restore a checkpoint; a Researcher and a Viewer cannot", async () => {
  const started = await accountFixture();
  await started.addResearcher();
  await studio(lines, async ({ h, rows, open }) => {
    let texts = [...lines];
    const everyone = await Promise.all(["owner", "editor", "researcher", "viewer"].map(who => open(who)));
    const [producer, editor, researcher, viewer] = everyone as [Page, Page, Page, Page];
    for (const page of everyone) await openHistory(page);
    for (const [who, page, colleague, how] of [["owner", producer, editor, "Save"], ["editor", editor, producer, "Enter"]] as const) {
      const cut = await save(h, page, who, "Cut by " + who, how);
      const kept = texts;
      await caret(colleague, rows[1]!, texts[1]!.length);
      await colleague.keyboard.type(" after " + who);
      texts = [texts[0]!, texts[1]! + " after " + who];
      await expect.poll(() => savedTexts(h)).toEqual(texts);
      await restore(h, page, cut, kept);
      texts = kept;
      for (const other of everyone) await shows(other, texts);
    }
    expect(await names(h)).toEqual(["Cut by editor", "Cut by owner"]);

    const before = await head(h);
    for (const [who, page] of [["researcher", researcher], ["viewer", viewer]] as const) {
      await settled(page, before.revision);
      // They see both checkpoints, and nothing to save one with.
      expect(await history(page).locator("[data-r32cp]").count(), who).toBe(2);
      expect(await history(page).locator("input, [data-r32cp-form], [data-r32cp-save], [data-r32cp-restore]").count(), who).toBe(0);
      const forced = await h.request("/authoring/projects/" + h.projectId + "/checkpoints", who, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ checkpointId: randomUUID(),
          clientMutationId: randomUUID(), name: "Forced by " + who, sourceRevision: before.revision }) });
      expect(forced.status, who).toBe(403);
      expect(await forced.json()).toEqual({ error: "action_not_allowed" });
    }
    expect(await names(h)).toEqual(["Cut by editor", "Cut by owner"]);
    expect(await head(h)).toEqual(before);
  }, started);
}, 180_000);

it("#2060 a lost answer, a colleague's save and Retry still make one checkpoint, of the revision that was named", async () => {
  await studio(lines, async ({ h, rows, open }) => {
    const [editor, producer] = await Promise.all([open("editor", "", interceptable), open("owner")]);
    const sent = creates(editor);
    await openHistory(editor);
    const source = await head(h);
    await settled(editor, source.revision);
    await expect.poll(() => nameField(editor).isEnabled()).toBe(true);
    await nameField(editor).click();
    await editor.keyboard.type("Cut for Dana");
    // The checkpoint is stored, the Producer's words are saved and shown, and only then is the answer lost.
    await enterAndLoseAnswer(editor, async () => {
      await caret(producer, rows[1]!, lines[1]!.length);
      await producer.keyboard.type(" at noon");
      await expect.poll(() => savedTexts(h)).toEqual([lines[0], lines[1] + " at noon"]);
      await settled(editor, (await head(h)).revision);
    });
    await retry(h, editor, sent, "Cut for Dana", source.revision);
    expect(sent).toHaveLength(2);
    expect(await checkpoints(h)).toMatchObject([{ name: "Cut for Dana", sourceRevision: source.revision,
      sourceDigest: source.digest, createdBy: h.actors.editor!.principalId }]);
  });
}, 120_000);

it("#2060 a checkpoint named right after typing keeps the words on screen, though the host had not saved them yet", async () => {
  // The host writes a shared script down some time after the typing; here that is well after the name is sent.
  await studio(lines, async ({ h, rows, open }) => {
    const [editor, producer] = await Promise.all([open("editor", "", interceptable), open("owner", "", interceptable)]);
    let texts = [...lines];
    for (const [who, page, words] of [["editor", editor, " every day"], ["owner", producer, " in winter"]] as const) {
      const sent = creates(page), name = "With words of " + who;
      await openHistory(page);
      const before = await head(h);
      await settled(page, before.revision);
      await expect.poll(() => nameField(page).isEnabled()).toBe(true);
      await caret(page, rows[0]!, texts[0]!.length);
      await page.keyboard.type(words);
      texts = [texts[0]! + words, texts[1]!];
      await nameField(page).click();
      await page.keyboard.type(name);
      // The live service has the words, and the host has not written them down.
      await expect.poll(() => history(page).locator("[data-r32cp-save]").isEnabled()).toBe(true);
      expect((await head(h)).revision, "still unsaved").toBe(before.revision);
      const saving = await enterAndHold(page, "document", "the request that has the host save the words");
      // Impatient keys while the words are being saved neither close History nor name it twice.
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      expect(await history(page).count()).toBe(1);
      expect(await nameField(page).inputValue()).toBe(name);
      expect(sent).toEqual([]);
      await saving.continue();
      await saidNamed(page, name, before.revision + 1);
      const row = (await checkpoints(h)).find(value => value.name === name)!;
      const stored = await h.documents.getCheckpoint(h.projectId, h.actors.owner!, row.checkpointId);
      expect(stored.document.activeDraft.blocks.map(block => block.type === "narration" ? block.text : block.type)).toEqual(texts);
      expect(stored.createdBy).toBe(h.actors[who]!.principalId);
      expect(sent).toHaveLength(1);
      await expect.poll(() => nameField(page).evaluate(node => node === document.activeElement)).toBe(true);
      for (const other of [editor, producer]) await shows(other, texts);
      await expect.poll(() => savedTexts(h)).toEqual(texts);
    }
    expect(await names(h)).toEqual(["With words of editor", "With words of owner"]);
  }, await accountFixture(false, 60_000));
}, 120_000);

it("#2060 the local editor still saves, retries and restores a checkpoint, as an Editor and as a Producer", async () => {
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, true);
  const browser = await chromium.launch();
  try {
    const document = { ...h.document, activeDraft: { ...h.document.activeDraft, supportingItems: [], blocks: lines.map(narration) } };
    delete document.rowAudioSpans;
    delete document.rowTransitions;
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document });
    const row = document.activeDraft.blocks[1]!.id;
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [], sent = creates(page);
    page.on("pageerror", error => errors.push(error.message));
    await interceptable(page);
    await page.goto(`${h.origin}/#launch=${h.host.authoringLaunchCode!}`);
    await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
    // The local browser is the Editor's identity; the second time that person is a Producer.
    for (const role of ["editor", "producer"] as const) {
      if (role === "producer") await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, role);
      await page.goto(`${h.origin}/next/?project=${h.projectId}`);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      await openHistory(page);
      const cut = await save(h, page, "editor", "Local cut by " + role, "Enter");
      await caret(page, row, lines[1]!.length);
      await page.keyboard.type(" today");
      await expect.poll(() => savedTexts(h)).toEqual([lines[0], lines[1] + " today"]);
      const later = await head(h);
      await settled(page, later.revision);

      await nameField(page).click();
      await page.keyboard.type("Lost answer for " + role);
      await enterAndLoseAnswer(page);
      await retry(h, page, sent, "Lost answer for " + role, later.revision);
      await restore(h, page, cut, lines);
    }
    expect(await names(h)).toEqual(["Local cut by editor", "Local cut by producer", "Lost answer for editor", "Lost answer for producer"]);
    expect(errors).toEqual([]);
  } finally { try { await browser.close(); } finally { await h.stop(); } }
}, 120_000);
