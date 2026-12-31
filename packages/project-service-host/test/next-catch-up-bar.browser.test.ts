import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, opened, prose, savedTexts, studio, type Fixture } from "./next-live-studio.js";
import { createPresentationSeed } from "./youtube-presentation-seed-fixture.js";

// #793: the same catch-up as next-catch-up.browser.test.ts, but worked only with what is on
// screen: r36's bar (#1186), and the real clip player with its trim controls beside it. Each
// person is signed in to the real host in their own Chromium.
vi.setConfig({ testTimeout: 180_000 });
const sizes = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }];
const signingKey = () => new Uint8Array(randomBytes(32));
const button = (page: Page) => page.locator("[data-cxbtn]");
const bar = (page: Page) => page.locator('#next-contributions [data-cxbar="B"]');
const control = (page: Page, name: string) => page.locator(`#next-contributions [data-contribution-control="${name}"]`);
const said = (page: Page) => page.locator("#next-contributions .contributions-panel > [role=status]").last();
const positions = async (h: Fixture) => (await h.db.query("SELECT * FROM stt_contribution_review ORDER BY actor_id")).rows;
/** The page looks by itself every 20 seconds; this only saves the wait. */
const look = (page: Page) => page.evaluate('import("/next/app.js").then(app => app.currentCatchUp()?.look())');
/** What the toolbar says is waiting: a number, 0 without a badge, or null when it is unknown. */
async function pending(page: Page) {
  const badge = await button(page).locator("[data-cxpend]").allInnerTexts();
  return badge.length === 0 ? 0 : badge[0] === "—" ? null : Number(badge[0]);
}
const ready = (page: Page) => expect.poll(() =>
  page.evaluate('import("/next/app.js").then(app => app.currentCatchUp().state.status)')).toBe("ready");
async function type(h: Fixture, page: Page, rowId: string, words: string) {
  await caret(page, rowId, (await prose(page, rowId).textContent())!.length);
  await page.keyboard.type(words);
  await expect.poll(async () => (await savedTexts(h)).join("\n")).toContain(words);
}
/** Pictures for the Producer's review (#356), kept only when a folder is named. */
async function picture(page: Page, name: string) {
  const directory = process.env.VERA_DESIGN_EVIDENCE_DIR, size = page.viewportSize()!;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `793-${name}-${size.width}x${size.height}.png`) });
}
/** A pointer at the middle of this control lands on it, once it is scrolled to. */
async function reachable(locator: Locator, name: string) {
  await locator.scrollIntoViewIfNeeded();
  expect(await locator.evaluate(node => {
    const box = node.getBoundingClientRect(), hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return node === hit || node.contains(hit) ? "reached" : "covered by " + (hit?.outerHTML.slice(0, 160) ?? "nothing");
  }), name).toBe("reached");
}

it.each(sizes)("lets A put B's changes off, fail to save, lose the connection and mark them reviewed from the bar ($width x $height)", async size => {
  await studio(["one two", "three four", "five six"], async ({ h, rows, open }) => {
    const at = async (page: Page) => { await page.setViewportSize(size); };
    const first = await open("editor", "", at), other = h.actors.owner!.principalId;
    await ready(first);
    expect(await pending(first)).toBe(0);
    expect(await bar(first).count()).toBe(0);
    await first.close();
    const b = await open("owner", "", at);
    await type(h, b, rows[0]!, " seven");

    // The bar opens by itself, on what B did.
    const a = await open("editor", "", at);
    await bar(a).waitFor();
    const waiting = (await pending(a))!;
    expect(waiting).toBeGreaterThan(0);
    const before = await positions(h);

    // A comment A has started and not sent stays as it is through all of this.
    await caret(a, rows[1]!, 0, 5);
    await prose(a, rows[1]!).dispatchEvent("mouseup");
    await a.locator('[data-cmt-selbtn="comment"]').click();
    await a.locator('[data-cmt-typeopt="citation"]').waitFor();
    const draft = a.locator("[data-cmt-composer]");
    await draft.fill("Not sent yet");

    // Put off: every other timeframe, B alone, removals hidden, then the bar closed.
    for (const range of ["visit", "d1", "d7", "all", "rev"]) {
      if (await control(a, "timeframe").getAttribute("aria-expanded") === "false") await control(a, "timeframe").click();
      await control(a, "range:" + range).check();
      await expect.poll(() => bar(a).innerText()).not.toContain("Loading contributions…");
      await control(a, "actor:" + other).waitFor();
      // Only "Since last reviewed" can be marked reviewed.
      expect(await control(a, "review").count(), range).toBe(range === "rev" ? 1 : 0);
    }
    await control(a, "timeframe").click();
    await control(a, "actor:" + other).click();
    await control(a, "removed").uncheck();
    await picture(a, "bar");
    await control(a, "close").click();
    expect(await bar(a).count()).toBe(0);
    expect(await pending(a)).toBe(waiting);
    expect(await draft.inputValue()).toBe("Not sent yet");
    expect(await positions(h)).toEqual(before);
    await button(a).click();
    await bar(a).waitFor();

    // The save is refused: the bar says so, and nothing is reviewed.
    await a.route("**/contributions/review", route => route.fulfill({ status: 503, json: { error: "service_unavailable" } }));
    await control(a, "review").click();
    await expect.poll(() => said(a).innerText()).toBe("Couldn’t save your review. Nothing was marked reviewed. Try again.");
    await a.unroute("**/contributions/review");
    expect(await pending(a)).toBe(waiting);
    expect(await positions(h)).toEqual(before);

    // Offline: the save cannot be confirmed. B goes on working while the bar holds its cutoff.
    await a.context().setOffline(true);
    await control(a, "review").click();
    await expect.poll(() => said(a).innerText()).toBe("Couldn’t confirm your review. You can try again.");
    expect(await pending(a)).toBe(waiting);
    await type(h, b, rows[2]!, " eight");
    await a.context().setOffline(false);
    await expect.poll(() => pending(a)).toBeGreaterThan(waiting);
    const later = (await pending(a))! - waiting;
    // What the bar showed is back too, though B has written more since.
    await control(a, "actor:" + other).waitFor();
    expect(await positions(h)).toEqual(before);

    // Saved, up to what the bar showed. B's later words stay, and still do after a reload.
    await control(a, "review").click();
    await expect.poll(() => said(a).innerText()).toBe("Marked reviewed. Anything later stays pending.");
    await expect.poll(() => pending(a)).toBe(later);
    expect(await draft.inputValue()).toBe("Not sent yet");
    expect(await positions(h)).not.toEqual(before);
    expect(await savedTexts(h)).toEqual(["one two seven", "three four", "five six eight"]);
    a.on("dialog", dialog => { void dialog.accept(); });
    await a.reload();
    await bar(a).waitFor();
    expect(await pending(a)).toBe(later);

    // Another tab marks the rest. This one learns of it, and has nothing left to mark,
    // though its bar was closed, opened again and is on B's changes.
    await control(a, "close").click();
    await button(a).click();
    await control(a, "actor:" + other).click();
    await bar(a).getByText(" · change 1 of ").waitFor();
    const tab = await a.context().newPage();
    await tab.setViewportSize(size);
    await tab.goto(a.url());
    await bar(tab).waitFor();
    await control(tab, "review").click();
    await expect.poll(() => pending(tab)).toBe(0);
    await look(a);
    await expect.poll(() => pending(a)).toBe(0);
    expect(await control(a, "review").count()).toBe(0);
    expect(await control(a, "actor:" + other).count()).toBe(0);
    expect(await bar(a).getByText(" · change ").count()).toBe(0);
    await tab.close();

    // Removed from the project: the bar goes, with everything it showed.
    await type(h, b, rows[2]!, " nine");
    await look(a);
    await expect.poll(() => pending(a)).toBeGreaterThan(0);
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, null);
    await look(a);
    await expect.poll(() => bar(a).count()).toBe(0);
    expect(await a.locator("[data-cx-note]").count()).toBe(0);
  }, await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, signingKey()));
});

it("brings people back after a lost connection with no newer work", async () => {
  await studio(["one two"], async ({ h, rows, open }) => {
    const first = await open("editor");
    await ready(first);
    await first.close();
    await type(h, await open("owner"), rows[0]!, " seven");
    const a = await open("editor"), person = control(a, "actor:" + h.actors.owner!.principalId);
    await person.waitFor();
    const failure = a.locator("#next-contributions").getByText("Couldn’t load contributions");

    await a.context().setOffline(true);
    await person.click();
    await failure.waitFor();
    expect(await person.count()).toBe(0);

    await a.context().setOffline(false);
    await person.waitFor();
    await expect.poll(() => failure.count()).toBe(0);
  }, await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, signingKey()));
});

it.each(sizes)("keeps the real clip player's playback, trim and scrolling reachable beside the bar ($width x $height)", async size => {
  const root = await mkdtemp(join(tmpdir(), "vera-793-player-"));
  try {
    const seed = await createPresentationSeed(root), { researchCatalog, ...infrastructure } = seed.infrastructure;
    seed.document.activeDraft.blocks.push(narration("Another row"));
    await opened(await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false,
      undefined, undefined, { ...infrastructure, accountResearchCatalog: () => researchCatalog }, seed.document,
      undefined, undefined, undefined, signingKey()), async ({ h, rows, open }) => {
      const at = async (page: Page) => { await page.setViewportSize(size); };
      const first = await open("editor", "", at);
      await ready(first);
      await first.close();
      const b = await open("owner", "", at);
      await type(h, b, rows[2]!, " typed");
      await b.close();

      const a = await open("editor", "", at), player = a.locator(".z55-player");
      await bar(a).waitFor();
      const waiting = await pending(a), before = await positions(h);
      const { document: script } = await h.documents.getDocument(h.projectId, h.actors.owner!);
      await a.locator("[data-z55-preview] [data-ftitle]").first().click();
      await expect.poll(() => player.getAttribute("data-z55-frame"), { timeout: 20_000 }).toBe("0");
      const apart = () => a.evaluate(() => document.querySelector("[data-cxbar]")!.getBoundingClientRect().top -
        document.querySelector(".z55-player")!.getBoundingClientRect().bottom);
      const trim = (edge: string) => player.getByRole("slider", { name: "Trim " + edge });
      const everything = async (when: string) => {
        await expect.poll(apart).toBeGreaterThanOrEqual(8);
        for (const name of ["▶ Play", "Hide trim", "Set in", "Set out", "Clear out"])
          await reachable(player.getByRole("button", { name, exact: true }), when + ": " + name);
        for (const edge of ["in", "out"]) await reachable(trim(edge), when + ": Trim " + edge);
        await reachable(player.getByRole("button", { name: "Resize the clip player; arrow keys adjust width" }), when + ": resize");
        await reachable(player.getByRole("button", { name: "Close the clip player" }), when + ": close");
        for (const name of ["close", "timeframe", "review"]) await reachable(control(a, name), when + ": bar " + name);
      };
      await everything("bar open");
      await picture(a, "player");

      // The bar grows when its timeframes and a person's changes show, and the player makes room.
      await control(a, "actor:" + h.actors.owner!.principalId).click();
      await control(a, "timeframe").click();
      await everything("bar at its tallest");
      await picture(a, "player-tallest");
      await control(a, "timeframe").click();

      // Trimmed by keyboard and by dragging, then played, with the bar still there.
      await trim("in").press("ArrowRight");
      await expect.poll(() => player.getAttribute("data-z55-start-frame")).toBe("1");
      const play = player.getByRole("button", { name: "▶ Play" });
      await expect.poll(() => play.isEnabled(), { timeout: 20_000 }).toBe(true);
      const end = Number(await player.getAttribute("data-z55-end-frame"));
      await trim("out").scrollIntoViewIfNeeded();
      const handle = (await trim("out").boundingBox())!, track = (await player.locator("[data-trimtrack]").boundingBox())!;
      await a.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
      await a.mouse.down();
      await a.mouse.move(track.x + track.width * 0.75, handle.y + handle.height / 2, { steps: 5 });
      await a.mouse.up();
      await expect.poll(async () => Number(await player.getAttribute("data-z55-end-frame"))).toBeLessThan(end);
      await expect.poll(() => play.isEnabled(), { timeout: 20_000 }).toBe(true);
      await play.click();
      await expect.poll(async () => Number(await player.getAttribute("data-z55-frame")), { timeout: 20_000 }).toBeGreaterThan(1);
      expect(await apart()).toBeGreaterThanOrEqual(8);

      // Without the bar the player may use its place, and gives it back.
      await control(a, "close").click();
      await expect.poll(() => bar(a).count()).toBe(0);
      await reachable(player.getByRole("button", { name: "Close the clip player" }), "bar closed: close");
      await button(a).click();
      await expect.poll(apart).toBeGreaterThanOrEqual(8);
      await player.getByRole("button", { name: "Close the clip player" }).click();
      await expect.poll(() => player.count()).toBe(0);

      // The Inspector of footage placed in the script keeps clear of the bar too, wherever it is dragged.
      await control(a, "close").click();
      await a.locator("[data-z31-footage]").first().click();
      const inspector = a.locator("[data-next-occurrence-footage]");
      await inspector.waitFor();
      const inspectorApart = () => a.evaluate(() => document.querySelector("[data-cxbar]")!.getBoundingClientRect().top -
        document.querySelector("[data-next-occurrence-footage]")!.getBoundingClientRect().bottom);
      const dragDown = async () => {
        const heading = (await inspector.locator(".footage-panel__preview-heading").boundingBox())!;
        await a.mouse.move(heading.x + 12, heading.y + heading.height / 2);
        await a.mouse.down();
        await a.mouse.move(size.width / 2 - 200, size.height - 20, { steps: 8 });
        await a.mouse.up();
      };
      await inspector.locator("[data-occurrence-toggle]").click();
      await expect.poll(() => inspector.locator("#occurrence-out").isEnabled(), { timeout: 20_000 }).toBe(true);
      await dragDown();
      // Opening the bar moves it out of the way, and dragging it back stops above the bar.
      await button(a).click();
      await bar(a).waitFor();
      await expect.poll(inspectorApart).toBeGreaterThanOrEqual(8);
      await dragDown();
      expect(await inspectorApart()).toBeGreaterThanOrEqual(8);
      await control(a, "actor:" + h.actors.owner!.principalId).click();
      await control(a, "timeframe").click();
      await expect.poll(inspectorApart).toBeGreaterThanOrEqual(8);
      for (const name of ["close", "timeframe", "review"]) await reachable(control(a, name), "Inspector open: bar " + name);
      for (const name of ["toggle", "play", "set-in", "set-out", "preview-close"])
        await reachable(inspector.locator(`[data-occurrence-${name}]`), "Inspector: " + name);
      await picture(a, "inspector-tallest");
      await control(a, "timeframe").click();

      await inspector.locator("[data-occurrence-play]").click();
      const video = inspector.locator('video[aria-label="Logged cut video"]');
      await video.waitFor({ timeout: 20_000 });
      await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).currentTime), { timeout: 20_000 }).toBeGreaterThan(0);
      expect(await inspectorApart()).toBeGreaterThanOrEqual(8);
      // The Library preview trim and Inspector playback leave the saved script alone.
      expect((await h.documents.getDocument(h.projectId, h.actors.owner!)).document).toEqual(script);

      const out = inspector.locator("#occurrence-out");
      await expect.poll(() => out.isEnabled(), { timeout: 20_000 }).toBe(true);
      await out.press("ArrowRight");
      await out.press("Tab");
      const savedRange = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!))
        .document.activeDraft.blocks.find(row => row.type === "visual_only")?.visualOnlyTiming.selectedSourceRange;
      await expect.poll(savedRange, { timeout: 15_000 }).toEqual({ startFrame: 1, durationFrames: 3 });
      await expect.poll(inspectorApart).toBeGreaterThanOrEqual(8);
      await inspector.locator("[data-occurrence-preview-close]").click();
      await inspector.waitFor({ state: "detached" });
      await a.locator("[data-undo]").click();
      await expect.poll(savedRange, { timeout: 15_000 }).toEqual({ startFrame: 1, durationFrames: 2 });

      // The last row scrolls clear of the bar.
      const last = prose(a, rows[2]!);
      await a.locator("#next-frame [data-scroller]").first().evaluate(node => { node.scrollTop = node.scrollHeight; });
      await reachable(last, "last row");

      // Playing, trimming and undoing footage reviewed nothing and restored the script content.
      expect(await pending(a)).toBe(waiting);
      expect(await positions(h)).toEqual(before);
      const { document: undone } = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const originalClip = script.activeDraft.blocks.find(row => row.type === "visual_only")!;
      const restoredClip = undone.activeDraft.blocks.find(row => row.id === originalClip.id)!;
      const expected = { ...script.activeDraft, blocks: script.activeDraft.blocks.map(row =>
        row.id === originalClip.id ? { ...row, version: restoredClip.version } : row) };
      expect(undone.activeDraft).toEqual(expected);
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});
