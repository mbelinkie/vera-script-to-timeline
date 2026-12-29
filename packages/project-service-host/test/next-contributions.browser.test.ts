import { randomBytes, randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, prose, savedTexts, studio, type Fixture } from "./next-live-studio.js";

// #1186: the whole of Show contributions as an Editor meets it, on what another signed-in person
// really did: r36's bar, the tags and tint, the row that was removed, Stash, Comments and Sorting.
vi.setConfig({ testTimeout: 180_000 });
const fixture = () => accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  undefined, undefined, undefined, undefined, undefined, undefined, undefined, new Uint8Array(randomBytes(32)));
const texts = Array.from({ length: 8 }, (_, i) => `Row ${i} keeps a small paper notebook beside the lantern.`);
const control = (page: Page, name: string) => page.locator(`#next-contributions [data-contribution-control="${name}"]`);
const place = (page: Page) => page.locator("#next-contributions .contributions-panel__place").innerText();
const reviewed = async (h: Fixture) => (await h.db.query("SELECT * FROM stt_contribution_review ORDER BY actor_id")).rows;
const visits = { ready: (page: Page) => expect.poll(() => page.evaluate('import("/next/app.js").then(app => app.currentCatchUp().state.status)'), { timeout: 15_000 }).toBe("ready") };
async function rowMenu(page: Page, row: string, item: string) {
  await prose(page, row).hover();
  await page.locator(`[data-rowmenu="${row}"]`).click();
  await page.locator(`[data-cmt-rm-item="${item}"]`).click();
  await prose(page, row).waitFor({ state: "detached" });
}
const saved = (h: Fixture, expected: string[]) => expect.poll(() => savedTexts(h), { timeout: 15_000 }).toEqual(expected);
async function goTo(page: Page, where: RegExp) {
  for (let i = 0; i < 40 && !where.test(await place(page)); i++) await control(page, "next").click();
  expect(await place(page)).toMatch(where);
}
/** The lowest point of one box is at least `gap` above the top of the other. */
const clear = (page: Page, upper: string, lower: string) => page.evaluate(([upper, lower]) =>
  document.querySelector(lower!)!.getBoundingClientRect().top - document.querySelector(upper!)!.getBoundingClientRect().bottom, [upper, lower]);

it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])("shows who changed what, where it is, and what was removed ($width x $height)", async size => {
  await studio(texts, async ({ h, rows, open }) => {
    const at = async (page: Page) => { await page.setViewportSize(size); page.on("dialog", dialog => { void dialog.accept(); }); };
    const first = await open("editor", "", at);
    await visits.ready(first);
    await first.close();
    const b = await open("owner", "", at), who = h.actors.owner!.principalId, name = "Member " + who.slice(0, 8);
    await caret(b, rows[0]!, 12, 25);
    await b.keyboard.type("holds one big");
    const changed = texts.with(0, "Row 0 keeps holds one big notebook beside the lantern.");
    await saved(h, changed);
    await rowMenu(b, rows[2]!, "delete");
    await saved(h, changed.toSpliced(2, 1));
    await rowMenu(b, rows[5]!, "stash");
    const now = changed.toSpliced(2, 1).toSpliced(4, 1);
    await saved(h, now);

    const a = await open("editor", "", at);
    await visits.ready(a);
    const button = a.locator("[data-cxbtn]"), bar = a.locator('#next-contributions [data-cxbar="B"]');
    await bar.waitFor();
    expect(await button.getAttribute("aria-label")).toMatch(/unreviewed changes by others\. Hides the contributions bar\.$/u);
    // Nobody chosen yet: nothing in the script is marked.
    expect(await a.locator("[data-cx-note]").count()).toBe(0);
    const chip = control(a, "actor:" + who);
    expect(await chip.innerText()).toContain(name);
    await chip.click();

    const tag = a.locator(`#z20-script [data-cxrow="${rows[0]}"]`);
    await expect.poll(() => tag.innerText()).toMatch(new RegExp(`^Edited by ${name} · \\d{1,2} [A-Z][a-z]{2} \\d\\d:\\d\\d$`, "u"));
    // One tint over the phrase, not one for each word.
    await expect.poll(() => a.evaluate(() => {
      const css = CSS as unknown as { highlights: Map<string, Iterable<Range>> };
      return [...(css.highlights.get("vera-contribution") ?? [])].map(range => range.toString());
    })).toEqual(["holds one big"]);
    // The words that went, once and whole: not the half-typed ones, and never inside the editable words.
    expect(await a.locator("[data-cxdel] del").allInnerTexts()).toEqual(["a small paper"]);
    expect(await prose(a, rows[0]!).textContent()).toBe(changed[0]);
    // The removed row stands after the one it followed, below that row's own content.
    const former = a.locator(`[data-z20-block="${rows[1]}"] > [data-cxformer="${rows[2]}"]`);
    expect(await former.innerText()).toMatch(new RegExp(`^REMOVED · 1 ROW\\s+${name} · [^\\n]+\\s+${texts[2]}\\s+On Camera$`, "u"));
    expect(await clear(a, `[data-rowid="${rows[1]}"]`, `[data-cxformer="${rows[2]}"]`)).toBeGreaterThanOrEqual(0);

    // Next goes down the script, then to Stash, and marks nothing reviewed on the way.
    const before = await reviewed(h);
    expect(await place(a)).toBe("In script · “Row 0 keeps holds one…”");
    await goTo(a, /^In script · former row$/u);
    await control(a, "removed").click();
    await expect.poll(() => a.locator("[data-cxformer], [data-cxdel]").count()).toBe(0);
    await control(a, "removed").click();
    await former.waitFor();
    await goTo(a, /^In Stash$/u);
    await expect.poll(() => a.locator(`#next-side-panel [data-cxst="${rows[5]}"]`).innerText()).toContain("Moved by " + name);

    // The bar stays above the footer, and the clip player above the bar until it closes.
    expect(await clear(a, "[data-cxbar]", "#next-footer")).toBeGreaterThanOrEqual(8);
    await a.evaluate(`import("/next/z55-library-player.js").then(({ clipPlayerShell, positionClipPlayer }) => {
      const frame = document.getElementById("next-frame"), shell = clipPlayerShell(document, "Test clip", () => {});
      const resize = shell.button("", shell.panel), opener = document.getElementById("next-side-panel");
      shell.node("div", "", "Trim").style.height = "2000px";
      shell.panel.id = "test-player";
      document.getElementById("next-dialogs")?.append(shell.panel) ?? frame.append(shell.panel);
      positionClipPlayer({ frame, panel: shell.panel, header: shell.header, resize, viewport: () => innerWidth > 1024 ? "1280x800" : "1024x768",
        anchor: opener, opener, alive: () => shell.panel.isConnected });
    })`);
    expect(await clear(a, "#test-player", "[data-cxbar]")).toBeGreaterThanOrEqual(8);
    const short = await a.locator("#test-player").evaluate(node => node.getBoundingClientRect().height);
    await control(a, "close").click();
    await expect.poll(() => a.locator("#test-player").evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThan(short);
    expect(await button.getAttribute("aria-label")).toMatch(/Shows the contributions bar\.$/u);
    expect(await a.locator("[data-cx-note]").count()).toBe(0);
    await button.press("Enter");
    await bar.waitFor();
    expect(await clear(a, "#test-player", "[data-cxbar]")).toBeGreaterThanOrEqual(8);
    await a.locator("#test-player").evaluate(node => { node.remove(); });
    expect(await savedTexts(h)).toEqual(now);
    expect(await reviewed(h)).toEqual(before);

    // The reader replaces one of those words, and is told so only while that person is chosen.
    await caret(a, rows[0]!, 22, 25);
    await a.keyboard.type("red");
    await saved(h, now.with(0, now[0]!.replace("big", "red")));
    const line = a.locator("#next-contributions .contributions-panel__summary");
    await a.evaluate('import("/next/app.js").then(app => app.currentCatchUp().look())');
    await expect.poll(() => control(a, "actor:" + who).getAttribute("aria-pressed")).toBe("true");
    await expect.poll(() => line.allInnerTexts()).toEqual([`Your later edit replaced 1 unreviewed change by ${name} in “Row 0 keeps holds one…”.`]);
    await chip.click();
    expect(await line.count()).toBe(0);
  }, await fixture());
});

it("draws each of several removed rows where it stood, and Next reaches a card whose property changed", async () => {
  const many = Array.from({ length: 14 }, (_, i) => `Row ${i} keeps a small paper notebook beside the lantern.`);
  await studio(many, async ({ h, rows, open }) => {
    const accepts = async (page: Page) => { page.on("dialog", dialog => { void dialog.accept(); }); await Promise.resolve(); };
    const first = await open("editor", "", accepts);
    await visits.ready(first);
    await first.close();
    const b = await open("owner", "", accepts);
    // The later row first, then ones above it: its old position now counts too far.
    const left = [...many];
    for (const index of [6, 2, 3]) {
      await rowMenu(b, rows[index]!, "delete");
      left.splice(left.indexOf(many[index]!), 1);
      await saved(h, left);
    }
    await b.close();
    // Which presenter it is has no control of its own on the page, so only the card can be gone to.
    const now = await h.documents.getDocument(h.projectId, h.actors.owner!), document = structuredClone(now.document);
    const changed = document.activeDraft.blocks.find(row => row.id === rows[12]);
    const slot = changed?.type === "narration" ? changed.primaryVisualSequence?.slots[0] : undefined;
    if (slot?.kind !== "content" || slot.payload.kind !== "on_camera") throw new Error("Expected a card");
    slot.payload.presenterChoiceId = randomUUID();
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: now.revision, clientMutationId: randomUUID(), document });

    const a = await open("editor", "", accepts), who = h.actors.owner!.principalId;
    await visits.ready(a);
    await control(a, "actor:" + who).click();
    await expect.poll(() => a.locator("[data-cxformer]").count()).toBe(3);
    expect(await a.locator("[data-cxformer]").evaluateAll(nodes => nodes.map(node =>
      [node.getAttribute("data-cxformer"), node.parentElement!.getAttribute("data-z20-block")])))
      .toEqual([[rows[2], rows[1]], [rows[3], rows[1]], [rows[6], rows[5]]]);
    const target = a.locator(`[data-z20-block="${rows[12]}"]`);
    const inView = () => target.evaluate(node => {
      const box = node.getBoundingClientRect(), view = node.closest("[data-scroller]")!.getBoundingClientRect();
      return box.top < view.bottom && box.bottom > view.top;
    });
    expect(await inView()).toBe(false);
    for (let i = 0; i < 3; i++) await control(a, "next").click();
    expect(await place(a)).toBe("In script · “Row 12 keeps a small…”");
    await expect.poll(inView).toBe(true);
  }, await fixture());
});

it("hides for Sorting, and neither Discard nor Accept marks anything reviewed", async () => {
  await studio(texts.slice(0, 4), async ({ h, rows, open }) => {
    const accepts = async (page: Page) => { page.on("dialog", dialog => { void dialog.accept(); }); await Promise.resolve(); };
    const first = await open("editor", "", accepts);
    await visits.ready(first);
    await first.close();
    const b = await open("owner", "", accepts);
    await caret(b, rows[1]!, texts[1]!.length);
    await b.keyboard.type(" Now");
    await saved(h, texts.slice(0, 4).with(1, texts[1] + " Now"));
    await b.close();

    const a = await open("editor", "", accepts), bar = a.locator('#next-contributions [data-cxbar="B"]');
    await bar.waitFor();
    const before = await reviewed(h), order = await savedTexts(h);
    const choices: [string, string[]][] = [["data-odiscardall", order], ["data-oaccept", [...order.slice(1), order[0]!]]];
    for (const [choice, expected] of choices) {
      await a.locator("[data-otosort]").click();
      await a.locator("#next-sort-body").waitFor();
      await expect.poll(() => bar.count()).toBe(0);
      expect(await a.locator("[data-cx-note]").count()).toBe(0);
      await a.locator(`[data-ohandle="${rows[0]}"]`).click();
      await a.locator("[data-z56-dialog] [data-z56-destination]").last().click();
      await a.locator("[data-z56-dialog][open]").waitFor({ state: "detached" });
      expect(await bar.count()).toBe(0);
      await a.locator("[data-oback]").click();
      await a.locator(`[${choice}]`).click();
      await a.locator("[data-z56-dialog][open]").waitFor({ state: "detached" });
      await saved(h, expected);
      // Back on the script the same changes are still waiting.
      await bar.waitFor();
      expect(await a.locator("[data-cxbtn] [data-cxpend]").count()).toBe(1);
      expect(await reviewed(h)).toEqual(before);
    }
  }, await fixture());
});
