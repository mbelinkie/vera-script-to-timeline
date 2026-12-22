import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { changedRange, researchRangeFixture } from "./research-range-fixture.js";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
type Fixture = Awaited<ReturnType<typeof researchRangeFixture>>;
let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser.close(); });

const sizes = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }];
const flag = '[data-z36-control="flag"]', dialog = "[data-z36-dialog]";
const card = (page: Page, f: Fixture) => page.locator(`[data-z31-row="${f.rowId}"]`);
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("data-z36-control") ??
  document.activeElement?.getAttribute("data-z36-close") ?? document.activeElement?.id ?? "");
const cardFocused = (page: Page, f: Fixture) => page.waitForFunction(row =>
  document.activeElement?.getAttribute("data-z31-row") === row, f.rowId);

async function opened(viewport: { width: number; height: number }, run: (page: Page, f: Fixture) => Promise<void>,
  before?: (f: Fixture) => unknown) {
  const f = await researchRangeFixture();
  const page = await browser.newPage({ viewport });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    f.change();
    await before?.(f);
    await f.open(page);
    await run(page, f);
    expect(errors).toEqual([]);
  } finally { await page.close(); await f.stop(); }
}
async function compare(page: Page, f: Fixture) {
  await card(page, f).locator(flag).click();
  await page.locator(dialog).waitFor();
}

describe.each(sizes)("changed Research range at $width×$height", size => {
  it("previews without touching the script, uses the new range for one use, and undoes it once", async () => {
    await opened(size, async (page, f) => {
      const before = await f.head();
      expect(await card(page, f).locator("[data-z36-card]").innerText()).toContain("Plays 00:26–00:30");
      await compare(page, f);
      const box = (await page.locator(dialog).boundingBox())!;
      expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height).toBe(true);
      expect(await page.locator('[data-z36-panel="saved"]').innerText()).toMatch(/Saved in this script[\s\S]*00:26–00:30/iu);
      expect(await page.locator('[data-z36-panel="changed"]').innerText()).toMatch(/Changed in Research[\s\S]*02:14–02:22/iu);
      for (const [side, text] of [["saved", "Saved in this script · 00:26–00:30"], ["changed", "Changed in Research · 02:14–02:22"]]) {
        await page.locator(`[data-z36-preview="${side}"]`).click();
        await page.locator("[data-z36-label]", { hasText: "Playing: " + text }).waitFor();
        expect(await page.locator("[data-z36-player] video").count()).toBe(1);
      }
      const full = (await page.locator(dialog).boundingBox())!;
      expect(full.y >= 0 && full.y + full.height <= size.height).toBe(true);
      // Undo keys never reach the script behind the dialog.
      await page.keyboard.press("Control+z");
      expect(await f.head()).toEqual(before);

      await page.locator('[data-z36-choice="update"]').click();
      await card(page, f).locator('[data-z36-message="ok"]', { hasText: "Clip range updated to match Research." }).waitFor();
      await cardFocused(page, f);
      expect(await page.locator(dialog).count()).toBe(0);
      expect(await card(page, f).locator("[data-z36-card]").innerText()).toMatch(/Plays 02:14–02:22\s+Full logged range/u);
      expect(await card(page, f).locator(flag).count()).toBe(0);
      // The other use of the same clip keeps its own flag, range and trim.
      expect(await page.locator(`[data-z31-row="${f.otherId}"] ${flag}`).count()).toBe(1);
      const used = await f.head();
      expect(used.revision).toBe(before.revision + 1);
      expect(used.document.activeDraft.blocks.at(-1)).toEqual(before.document.activeDraft.blocks.at(-1));

      await page.locator("#next-z11-row2 [data-undo]").click();
      await card(page, f).locator(flag).waitFor();
      const undone = await f.head();
      expect([undone.revision, undone.document]).toEqual([before.revision + 2, before.document]);
      expect(await page.locator("[data-z36-message]").count()).toBe(0);
      expect(await page.locator("#next-status").textContent()).toBe("");
    });
  });

  it("works by keyboard: open, stay inside, Escape, and Keep", async () => {
    await opened(size, async (page, f) => {
      const before = await f.head();
      await card(page, f).locator(flag).focus();
      await page.keyboard.press("Enter");
      await page.locator(dialog).waitFor();
      expect(await focused(page)).toBe("z36-title");
      const stops: string[] = [];
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Tab");
        stops.push(await page.evaluate(() => document.activeElement!.getAttribute("aria-label") ?? document.activeElement!.textContent));
      }
      expect(stops).toEqual(["Close without changes", "Preview saved in this script range, 00:26–00:30", "Keep this range",
        "Preview changed in research range, 02:14–02:22", "Use this range", "Close without changes"]);
      await page.keyboard.press("Shift+Tab");
      expect(await page.evaluate(() => document.activeElement!.textContent)).toBe("Use this range");
      await page.keyboard.press("Escape");
      expect([await page.locator(dialog).count(), await focused(page)]).toEqual([0, "flag"]);

      await page.keyboard.press("Enter");
      await page.locator(dialog).waitFor();
      for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await card(page, f).locator('[data-z36-message="ok"]', { hasText: "Kept the saved range. You can update later." }).waitFor();
      // Keeping is not a dismissal: the flag stays, and nothing was written.
      expect(await focused(page)).toBe("flag");
      expect(await f.head()).toEqual(before);
      expect(await page.locator("#next-z11-row2 [data-undo]").getAttribute("aria-disabled")).toBe("true");
    });
  });
});

it("leaves the saved use alone when access is lost or the range changes again", async () => {
  await opened(sizes[0]!, async (page, f) => {
    const before = await f.head();
    await compare(page, f);
    f.change({ ...changedRange, version: 5 });
    await page.locator('[data-z36-choice="update"]').click();
    await card(page, f).locator('[data-z36-message="deny"]', { hasText: "Nothing was updated." }).waitFor();
    expect([await page.locator(dialog).count(), await focused(page)]).toEqual([0, "flag"]);
    expect(await f.head()).toEqual(before);

    f.change();
    await compare(page, f);
    f.allow(false);
    await page.locator('[data-z36-choice="keep"]').click();
    await card(page, f).locator('[data-z36-message="deny"]', { hasText: "Couldn't confirm your access. Nothing changed." }).waitFor();
    expect(await focused(page)).toBe("flag");

    f.allow(true);
    await compare(page, f);
    f.allow(false);
    await page.locator('[data-z36-choice="update"]').click();
    await card(page, f).locator('[data-z36-message="deny"]', { hasText: "You no longer have access to this Research project." }).waitFor();
    await cardFocused(page, f);
    // Nothing fetched from Research is left: no dialog, no new range, no flag on either use.
    expect(await page.locator(`${dialog}, ${flag}`).count()).toBe(0);
    expect(await page.locator("#next-frame").innerText()).not.toContain("02:14");
    expect(await f.head()).toEqual(before);
  });
});

it("offers Try again after a failed preparation, without another revision", async () => {
  await opened(sizes[0]!, async (page, f) => {
    await compare(page, f);
    await page.locator('[data-z36-choice="update"]').click();
    const failed = card(page, f).locator('[data-z36-media="failed"]');
    await failed.waitFor();
    expect(await failed.innerText()).toContain("Media for 02:14–02:22 couldn’t be prepared. The clip range is saved.");
    const { revision } = await f.head();
    // The same block names a cut that is ready here but that a build still refuses (#1962).
    await f.media("sound-first");
    await failed.locator("button").click();
    const refused = card(page, f).locator('[data-z36-media="unbuildable"]');
    await refused.waitFor();
    expect(await refused.innerText()).toContain("can’t be built yet");
    expect(await refused.locator("button").count()).toBe(0);
    expect((await f.head()).revision).toBe(revision);
  }, f => f.media("missing"));
});

it("prepares media again on Redo and on a second Use, once each, and previews the untrimmed saved range", async () => {
  await opened(sizes[0]!, async (page, f) => {
    const prepared: string[] = [];
    page.on("request", request => { if (request.url().endsWith("/prepare")) prepared.push(request.postData()!); });
    const failed = card(page, f).locator('[data-z36-media="failed"]');
    const undo = () => page.locator("#next-z11-row2 [data-undo]").click();
    await compare(page, f);
    await page.locator('[data-z36-choice="update"]').click();
    await failed.waitFor();
    await undo();
    await card(page, f).locator(flag).waitFor();
    expect(prepared).toEqual(['{"clipVersion":4}']);
    await f.media("ok");
    // Redo has no button; it is the keyboard's.
    await page.keyboard.press("Control+Shift+z");
    await card(page, f).locator(flag).waitFor({ state: "detached" });
    await expect.poll(() => prepared.length, { timeout: 10_000 }).toBe(2);
    // The earlier failure no longer applies, and preparing wrote nothing: Use, Undo and Redo are the only revisions.
    await failed.waitFor({ state: "detached" });
    expect((await f.head()).revision).toBe(4);

    await undo();
    await compare(page, f);
    await page.locator('[data-z36-choice="update"]').click();
    await card(page, f).locator('[data-z36-message="ok"]').waitFor();
    await page.waitForLoadState("networkidle");
    expect(prepared).toHaveLength(3);

    // Use left the clip untrimmed and unbound, as the Library adds one.
    f.change({ ...changedRange, version: 5, selection: { ...changedRange.selection, exportEndMs: 140_000, transcriptEndMs: 140_000 } });
    await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 6000; window.dispatchEvent(new Event("focus")); });
    await card(page, f).locator(flag).waitFor();
    await compare(page, f);
    await page.locator('[data-z36-preview="saved"]').click();
    await page.locator("[data-z36-label]", { hasText: "Playing: Saved in this script · 02:14–02:22" }).waitFor();
  }, f => f.media("missing"));
});

it("warns when the changed range is shorter than its narration", async () => {
  await opened(sizes[1]!, async (page, f) => {
    await compare(page, f);
    expect(await page.locator("[data-z36-short]").innerText()).toMatch(/^About 3\.4s shorter than the narration it covers\./u);
  }, f => f.change({ ...changedRange, selection: { ...changedRange.selection, exportEndMs: 136_000, transcriptEndMs: 136_000 } }));
});

it.each(["researcher", "viewer"] as const)("lets a %s compare and preview but not choose, by keyboard", async role => {
  await opened(sizes[1]!, async (page, f) => {
    const before = await f.head();
    const writes: string[] = [];
    page.on("request", request => { if (request.method() !== "GET") writes.push(new URL(request.url()).pathname); });
    // The page says it is read-only, as it does for every read-only role.
    expect(await page.locator("[data-r32ro-note]").innerText()).toContain("You can browse, preview and comment.");
    await card(page, f).locator(flag).focus();
    await page.keyboard.press("Enter");
    await page.locator(dialog).waitFor();
    expect(await page.locator("[data-z36-choice]").count()).toBe(0);
    const stops: string[] = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab");
      stops.push(await page.evaluate(() => document.activeElement!.getAttribute("aria-label")!));
    }
    expect(stops).toEqual(["Close without changes", "Preview saved in this script range, 00:26–00:30",
      "Preview changed in research range, 02:14–02:22", "Close without changes"]);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await page.locator("[data-z36-label]", { hasText: "Playing: Changed in Research" }).waitFor();
    await page.keyboard.press("Escape");
    expect([await page.locator(dialog).count(), await focused(page)]).toEqual([0, "flag"]);
    // Previewing is the only request that is not a plain read, and nothing is saved.
    expect(writes).toEqual([`${f.path}/${f.occurrenceId}/preview`]);
    expect(await f.head()).toEqual(before);
  }, f => f.setRole(role));
});

it("names its controls, keeps the page behind out of reach, and never strands the keyboard", async () => {
  await opened(sizes[0]!, async (page, f) => {
    const opener = card(page, f).getByRole("button", { name: "Update available for this clip. Research has a changed range.", exact: true });
    const ring = () => page.evaluate(() => {
      const style = getComputedStyle(document.activeElement!);
      return [document.activeElement!.matches(":focus-visible"), style.outlineStyle, style.outlineWidth];
    });
    // Reached by a real key press from the control before it, not only by script.
    await card(page, f).locator("[data-vmore]").focus();
    await page.keyboard.press("Tab");
    expect(await opener.evaluate(element => element === document.activeElement)).toBe(true);
    expect(await ring()).toEqual([true, "solid", "2px"]);
    await page.keyboard.press("Space");
    const box = page.getByRole("dialog", { name: "Which range should this clip use?", exact: true });
    await box.waitFor();
    expect(await box.getAttribute("aria-modal")).toBe("true");
    expect(await page.getByRole("heading", { name: "Which range should this clip use?" }).evaluate(element => element === document.activeElement)).toBe(true);
    // Everything else on the page is gone for a screen reader too.
    expect(await page.locator("#next-frame > :not([data-z36-overlay])").evaluateAll(nodes => nodes.filter(node => !(node as HTMLElement).inert).length)).toBe(0);
    const cdp = await page.context().newCDPSession(page);
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    const buttons = nodes.filter(item => !item.ignored && item.role?.value === "button").map(item => item.name?.value as string);
    expect(buttons).toEqual(["Close without changes", "Preview saved in this script range, 00:26–00:30", "Keep this range",
      "Preview changed in research range, 02:14–02:22", "Use this range"]);
    for (const name of ["Saved in this script", "Changed in Research"]) expect(await box.getByRole("group", { name, exact: true }).count()).toBe(1);

    // A preview that can't load is said aloud, and its button keeps the keyboard while it tries again.
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    let tries = 0;
    await page.route("**/preview", async route => {
      if (++tries > 1) await held;
      await route.fulfill({ status: 422, json: { error: "research_media_unavailable" } });
    });
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    const said = box.getByRole("status");
    await said.getByText("Preview unavailable: Saved in this script · 00:26–00:30").waitFor();
    const toggle = page.locator("[data-z36-toggle]");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await said.getByText("Loading: Saved in this script").waitFor();
    expect(await toggle.evaluate(element => [element === document.activeElement, element.getAttribute("aria-disabled")])).toEqual([true, "true"]);
    await page.keyboard.press("Enter");
    release();
    await said.getByText("Preview unavailable").waitFor();
    expect(tries).toBe(2);
    await page.unroute("**/preview");

    // Playing says one thing once, not again on every frame.
    await page.keyboard.press("Enter");
    await said.getByText("Playing: Saved in this script").waitFor();
    expect(await said.evaluate(async element => {
      let changes = 0;
      const observer = new MutationObserver(records => { changes += records.length; });
      observer.observe(element, { childList: true, characterData: true, subtree: true });
      await new Promise(resolve => setTimeout(resolve, 500));
      observer.disconnect();
      return changes;
    })).toBe(0);

    // A click on plain text, then Tab or Escape, still belongs to the dialog.
    await page.locator("#z36-clip").click();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("");
    expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-z36-close"))).toBe(true);
    await page.locator("[data-z36-overlay]").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("Escape");
    expect([await page.locator(dialog).count(), await focused(page)]).toEqual([0, "flag"]);
    expect(await ring()).toEqual([true, "solid", "2px"]);
    expect(await page.locator("#next-frame > *").evaluateAll(nodes => nodes.filter(node => (node as HTMLElement).inert).length)).toBe(0);
  });
});

it("flags a range changed while the script is open, when the writer returns to the page", async () => {
  await opened(sizes[0]!, async (page, f) => {
    expect(await page.locator(flag).count()).toBe(0);
    f.change();
    await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 6000; window.dispatchEvent(new Event("focus")); });
    await card(page, f).locator(flag).waitFor();
  }, async f => { f.change((await import("./research-range-fixture.js")).loggedRange); });
});

it("asks Research nothing in Sorting, which has no clip cards, and flags again on the script", async () => {
  await opened(sizes[1]!, async (page, f) => {
    const asked: string[] = [];
    page.on("request", request => { if (request.url().includes("/research-choices")) asked.push(request.url()); });
    await page.locator("#next-z11-row2 [data-otosort]").click();
    await page.waitForURL(/z56-state=sorting/u);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await page.locator("#next-sort-body").waitFor();
    // Tabbing out to the browser and back also fires focus on the window.
    await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 6000; window.dispatchEvent(new Event("focus")); });
    await page.waitForLoadState("networkidle");
    expect(asked).toEqual([]);
    await page.locator("#next-z11-row2 [data-oback]").click();
    await card(page, f).locator(flag).waitFor();
    expect(asked).toHaveLength(1);
  });
});
