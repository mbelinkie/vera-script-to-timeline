import type { Locator, Page } from "playwright";
import { expect, it } from "vitest";
import { isPresenceTicket } from "./account-fixture.js";
import { caret, prose, savedTexts, studio, undoFocused } from "./next-live-studio.js";
import { openScript, photo, sizes, toggle } from "./script-preview-panel-fixture.js";

const ready = (page: Page) => page.locator('#next-frame[data-state="ready"]').waitFor();
const range = (page: Page, marker: string) => page.locator("[" + marker + "]");
async function keyRange(slider: Locator, key: string, expected: number) {
  await slider.focus();
  await slider.press(key);
  expect(await slider.inputValue()).toBe(String(expected));
  expect(await slider.evaluate(node => document.activeElement === node)).toBe(true);
}
async function reset(slider: Locator, expected: number) {
  await slider.dblclick();
  expect(await slider.inputValue()).toBe(String(expected));
}
async function openSettings(page: Page) {
  await page.locator("[data-vs-btn]").click();
  await page.locator("[data-r33view-pop]").waitFor();
}
async function closeSettings(page: Page) {
  await page.keyboard.press("Escape");
  await page.locator("[data-r33view-pop]").waitFor({ state: "detached" });
}
const width = (locator: Locator) => locator.evaluate(node => node.getBoundingClientRect().width);
const height = (locator: Locator) => locator.evaluate(node => node.getBoundingClientRect().height);
// Computed font-size alone does not include ancestor CSS zoom. Measure actual
// glyph geometry, independent of wrapping and row height.
const glyphHeight = (locator: Locator) => locator.evaluate(node => {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const at = text.textContent!.search(/\S/u);
    if (at < 0) continue;
    const r = document.createRange();
    r.setStart(text, at);
    r.setEnd(text, at + 1);
    if (r.getBoundingClientRect().height > 0) return r.getBoundingClientRect().height;
  }
  throw Error("No visible glyph");
});

async function assertConnector(page: Page, scale: number) {
  // One real saved placeholder range, not an arbitrary card or simulated cap.
  await expect.poll(() => page.locator("[data-z34-lane]").evaluateAll((lanes, zoom) => {
    return lanes.map(lane => {
      const slot = lane.getAttribute("data-z34-lane");
      const row = lane.closest("[data-rowband]")!;
      const card = [...row.querySelectorAll("[data-next-card-slot]")].find(n => n.getAttribute("data-next-card-slot") === slot)!;
      const cap = [...row.querySelectorAll('[data-z22-cap="start"]')].find(n => n.getAttribute("data-z22-slot") === slot)!;
      const dot = lane.children[5]!.getBoundingClientRect(), box = card.getBoundingClientRect();
      return { aligned: Math.abs(box.left - dot.left - 6 * zoom) <= 3, overlap: dot.right >= box.left - 2,
        vertical: dot.top >= box.top - 12 * zoom && dot.bottom <= box.bottom + 2,
        cap: cap.getBoundingClientRect().height > 0 };
    });
  }, scale), { timeout: 5_000 }).toEqual([{
    aligned: true, overlap: true, vertical: true, cap: true,
  }]);
}

it("changes real authoring, thumbnails and shared Stash size locally, with native keys and no document writes", async () => {
  await studio(["alpha one two three four five six seven eight nine ten", "Stashed note from the script"], async ({ h, rows, open }) => {
    // Arrange through the actual editor; start the no-write observation only
    // after these intentional fixture edits are durably saved.
    const editor = await open("editor");
    await caret(editor, rows[0]!, 6, 13);
    await prose(editor, rows[0]!).dispatchEvent("mouseup");
    await editor.locator('[data-cmt-selbtn="visual"]').click();
    await editor.locator('[data-z51-selection-menu] [data-z51-action="select:placeholder"]').click();
    // The aria-hidden lane itself has absolutely positioned children and no height.
    // Wait for the actual painted connector endpoint, then check its geometry below.
    await editor.locator('[data-z34-lane] > [data-df-node="0.5"]').waitFor();
    await prose(editor, rows[1]!).hover();
    await editor.locator(`[data-rowmenu="${rows[1]!}"]`).click();
    await editor.locator('[data-cmt-rm-item="stash"]').click();
    await undoFocused(editor);
    await expect.poll(() => savedTexts(h)).toEqual(["alpha one two three four five six seven eight nine ten"]);
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const unexpected: string[] = [];
    const owner = await open("owner", "&panel=stash", page => {
      page.on("request", request => {
        if (request.method() !== "GET" && !["owner", "editor", "viewer"].some(actor =>
          isPresenceTicket(request, h, actor as "owner" | "editor" | "viewer"))) unexpected.push(request.method() + " " + request.url());
      });
      return Promise.resolve();
    });
    const stash = range(owner, "data-strel");
    const authoring = range(owner, "data-topaa"), thumbs = range(owner, "data-topthumb");
    const item = owner.locator("[data-tree] [data-sbox]").first();
    const toolbar = owner.locator("[data-stashctl]");
    const panel = owner.locator("#next-side-panel");
    const words = prose(owner, rows[0]!);
    const camera = owner.locator("[data-z30-card][data-view-thumbnail-card]").first();
    const media = camera.locator("[data-view-thumbnail]");
    const undo = owner.locator("[data-undo]");
    const undoBefore = await undo.getAttribute("aria-disabled");
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await owner.setViewportSize(viewport);
      await owner.locator(`#next-side-panel[data-df-variant="${viewport.width}x${viewport.height}"]`).waitFor();
      await openSettings(owner);
      expect(await authoring.inputValue()).toBe("100");
      expect(await thumbs.inputValue()).toBe("22");
      expect(await stash.inputValue()).toBe("100");
      const baseWords = await glyphHeight(words), baseItem = await glyphHeight(item);
      const baseToolbar = await height(toolbar), basePanel = await width(panel);
      await keyRange(authoring, "Home", 80);
      expect(await glyphHeight(words)).toBeLessThan(baseWords * .9);
      await assertConnector(owner, .8);
      await keyRange(authoring, "End", 150);
      expect(await glyphHeight(words)).toBeGreaterThan(baseWords * 1.35);
      await assertConnector(owner, 1.5);
      // Real card borders must remain inside the row at both physical widths.
      // Check the card column as well as each actual card, so an overflowing
      // column cannot conceal a matching overflow of its own children.
      const edges = await owner.locator("[data-rowband] [data-next-card-slot]").evaluateAll(cards =>
        cards.map(card => {
          const row = card.closest("[data-rowband]")!.getBoundingClientRect();
          const column = card.closest("[data-rowid]")!.getBoundingClientRect();
          const box = card.getBoundingClientRect();
          return { kind: card.getAttribute("data-next-card-slot"), width: box.width,
            overflow: Math.max(column.right - row.right, box.right - column.right, box.right - row.right) };
        }));
      expect(edges.length).toBeGreaterThanOrEqual(3);
      for (const edge of edges) {
        expect(edge.width, `${viewport.width}: ${edge.kind} visible width`).toBeGreaterThan(0);
        expect(edge.overflow, `${viewport.width}: ${edge.kind} right edge`).toBeLessThanOrEqual(1);
      }
      for (const slider of [authoring, thumbs]) {
        expect(await slider.evaluate(node => getComputedStyle(node).accentColor)).toBe("rgb(196, 155, 80)");
      }
      expect(Math.abs(await width(panel) - basePanel)).toBeLessThan(3);
      await reset(authoring, 100);
      const baseMedia = await width(media);
      await keyRange(thumbs, "End", 100);
      expect(await width(media)).toBeGreaterThan(baseMedia);
      await keyRange(thumbs, "Home", 0);
      expect(await width(media)).toBe(0);
      await closeSettings(owner);
      await camera.scrollIntoViewIfNeeded();
      await camera.hover();
      const preview = owner.locator("[data-view-thumbnail-preview]");
      await preview.waitFor();
      expect(await preview.evaluate(node => getComputedStyle(node).backgroundImage))
        .toBe(await media.evaluate(node => getComputedStyle(node).backgroundImage));
      await owner.keyboard.press("Escape");
      await preview.waitFor({ state: "detached" });
      await owner.mouse.move(1, 1);
      await camera.focus();
      await preview.waitFor();
      await owner.keyboard.press("Escape");
      await preview.waitFor({ state: "detached" });
      await openSettings(owner);
      await reset(thumbs, 22);
      await keyRange(authoring, "ArrowRight", 105);
      await closeSettings(owner);
      await keyRange(stash, "Home", 80);
      expect(await glyphHeight(item)).toBeLessThan(baseItem);
      const scaledToolbar = await height(toolbar);
      await keyRange(stash, "End", 200);
      expect(await glyphHeight(item)).toBeGreaterThan(baseItem * 1.8);
      expect(Math.abs(await height(toolbar) - scaledToolbar)).toBeLessThan(1);
      expect(Math.abs(await width(panel) - basePanel)).toBeLessThan(3);
      expect(scaledToolbar).toBeGreaterThanOrEqual(baseToolbar);
      await reset(stash, 100);
      await openSettings(owner);
      await reset(authoring, 100);
      await closeSettings(owner);
    }
    await openSettings(owner);
    await keyRange(authoring, "End", 150);
    await keyRange(thumbs, "Home", 0);
    await closeSettings(owner);
    await keyRange(stash, "End", 200);
    await owner.reload();
    await ready(owner);
    expect(await stash.inputValue()).toBe("200");
    await openSettings(owner);
    expect(await authoring.inputValue()).toBe("150");
    expect(await thumbs.inputValue()).toBe("0");
    await closeSettings(owner);
    const address = h.origin + "/next/?project=" + h.projectId;
    await owner.goto(address + "&panel=stash&stash-view=script");
    await ready(owner);
    expect(await stash.inputValue()).toBe("200");
    const filter = owner.locator("[data-xsec]");
    await filter.selectOption({ index: 1 });
    const section = await filter.inputValue();
    const extraItem = owner.locator("[data-tree] [data-sbox]").first();
    const extraLarge = await glyphHeight(extraItem);
    const extraToolbar = await height(toolbar);
    await keyRange(stash, "Home", 80);
    expect(await glyphHeight(extraItem)).toBeLessThan(extraLarge * .5);
    expect(Math.abs(await height(toolbar) - extraToolbar)).toBeLessThan(1);
    expect(await filter.inputValue()).toBe(section);
    await reset(stash, 100);
    await keyRange(stash, "End", 200);
    await keyRange(stash, "ArrowLeft", 195);
    expect(await filter.inputValue()).toBe(section);
    await owner.goto(address + "&panel=stash");
    await ready(owner);
    expect(await stash.inputValue()).toBe("195");
    expect(await undo.getAttribute("aria-disabled")).toBe(undoBefore);

    // Same storage, different verified account: no query-injected role or
    // cleared browser storage can mask an actor-scoping defect.
    async function switchActor(who: "owner" | "editor" | "viewer") {
      await owner.context().addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11),
        url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      await owner.goto(address + "&panel=stash");
      await ready(owner);
    }
    await switchActor("editor");
    expect(await owner.locator("[data-chip]").innerText()).toBe("Editor");
    expect(await stash.inputValue()).toBe("100");
    await openSettings(owner);
    expect(await authoring.inputValue()).toBe("100");
    expect(await thumbs.inputValue()).toBe("22");
    await keyRange(authoring, "Home", 80);
    await closeSettings(owner);
    await switchActor("viewer");
    expect(await owner.locator("[data-chip]").innerText()).toContain("Viewer");
    // #2229: a Viewer reads Stash at their own text size, never the owner's, and can't edit anything.
    expect(await owner.locator("[data-prose][contenteditable], [data-undo], [data-vmore], [data-cmt-stash] [data-more], [data-cmt-stash] [data-done]").count()).toBe(0);
    expect(await stash.inputValue()).toBe("100");
    await openSettings(owner);
    expect(await authoring.inputValue()).toBe("100");
    expect(await thumbs.inputValue()).toBe("22");
    await keyRange(authoring, "Home", 80);
    await keyRange(thumbs, "Home", 0);
    await closeSettings(owner);
    await switchActor("owner");
    expect(await stash.inputValue()).toBe("195");
    await openSettings(owner);
    expect(await authoring.inputValue()).toBe("150");
    expect(await thumbs.inputValue()).toBe("0");
    await closeSettings(owner);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
    expect(unexpected).toEqual([]);
  });
}, 180_000);

it("#2228: selected Still Image and Web Capture show their existing tiles on hover and focus at 0%", async () => {
  const { page, stop } = await openScript(sizes[0], {
    texts: ["A chosen still.", "A chosen page."],
    build: (id, rows) => {
      const still = rows[0]!.primaryVisualSequence!.slots[0]!;
      const capture = rows[1]!.primaryVisualSequence!.slots[0]!;
      if (still.kind !== "content" || capture.kind !== "content") throw Error("Missing visual fixture");
      still.payload = photo(id, "Chosen still");
      capture.payload = { kind: "visual", payloadId: id(), pictureKind: "capture",
        source: { kind: "url", url: "https://example.invalid/chosen-page" },
        sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" };
      return rows;
    },
  });
  try {
    await openSettings(page);
    await keyRange(range(page, "data-topthumb"), "Home", 0);
    await closeSettings(page);
    const preview = page.locator("[data-view-thumbnail-preview]");
    for (const kind of ["still", "web-capture"]) {
      const card = page.locator(`[data-z32-kind="${kind}"][data-z32-selected="true"]`);
      const tile = card.locator("[data-view-thumbnail]");
      expect(await card.getAttribute("data-z32-media")).toBe("unavailable");
      expect(await width(tile)).toBe(0);
      const art = await tile.evaluate(node => ({ background: getComputedStyle(node).backgroundImage, label: node.textContent.trim() }));
      expect(art.background).not.toBe("none");
      expect(art.label).not.toBe("");
      await card.scrollIntoViewIfNeeded();
      await card.hover();
      await expect.poll(() => preview.count()).toBe(1);
      expect(await preview.evaluate(node => getComputedStyle(node).backgroundImage)).toBe(art.background);
      expect(await preview.textContent()).toBe(art.label);
      await page.keyboard.press("Escape");
      await preview.waitFor({ state: "detached" });
      await page.mouse.move(1, 1);
      await card.focus();
      await expect.poll(() => preview.count()).toBe(1);
      expect(await preview.textContent()).toBe(art.label);
      await page.keyboard.press("Escape");
      await preview.waitFor({ state: "detached" });
    }
  } finally { await stop(); }
}, 60_000);

it("#2228: docked script preview meets the sidebar at every authoring zoom", async () => {
  const { page, stop } = await openScript(sizes[0], { query: "&panel=stash" });
  try {
    const gap = () => page.evaluate(() => {
      const side = document.querySelector("#next-side-panel")!.getBoundingClientRect();
      const preview = document.querySelector(".preview-box")!.getBoundingClientRect();
      return Math.abs(preview.top - side.bottom);
    });
    for (const viewport of sizes) {
      await page.setViewportSize(viewport);
      await page.locator(`#next-side-panel[data-df-variant="${viewport.width}x${viewport.height}"]`).waitFor();
      for (const [key, expected] of [["Home", 80], ["End", 150]] as const) {
        await openSettings(page);
        await keyRange(range(page, "data-topaa"), key, expected);
        await closeSettings(page);
        await toggle(page).click();
        await page.locator('#next-frame[data-preview="docked"] .preview-box').waitFor();
        await expect.poll(gap, { message: `${viewport.width}px at ${expected}%: no gap or overlap` }).toBeLessThanOrEqual(1);
        await page.getByRole("button", { name: "Close preview", exact: true }).click();
      }
      await openSettings(page);
      await reset(range(page, "data-topaa"), 100);
      await closeSettings(page);
    }
  } finally { await stop(); }
}, 60_000);

it("#2228: a divider's Add section menu opens under its button at every authoring zoom", async () => {
  const { page, stop } = await openScript(sizes[0], { texts: ["The first row.", "The second row."] });
  try {
    const more = page.locator("[data-z20-gap-more]").first(), menu = page.locator("[data-addsecmenu]");
    const offset = async () => {
      await more.focus();
      await more.press("Enter");
      await menu.waitFor();
      const [b, m] = [(await more.boundingBox())!, (await menu.boundingBox())!];
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      return Math.abs(b.x + b.width - (m.x + m.width));
    };
    expect(await offset()).toBeLessThanOrEqual(1);
    for (const [key, expected] of [["Home", 80], ["End", 150]] as const) {
      await openSettings(page);
      await keyRange(range(page, "data-topaa"), key, expected);
      await closeSettings(page);
      expect(await offset(), `at ${expected}%`).toBeLessThanOrEqual(1.5);
    }
  } finally { await stop(); }
}, 60_000);
