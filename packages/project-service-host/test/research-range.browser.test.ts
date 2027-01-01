import { transcriptResearchClipV2 } from "@vera/contracts/research-plain-clip";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { overTheLimit, refuseOverTheLimit } from "./over-the-limit.js";
import { caret, opened as signedIn, savedTexts, status, type Studio } from "./next-live-studio.js";
import { changedRange, loggedRange, researchRangeFixture, timedRange } from "./research-range-fixture.js";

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
  before?: (f: Fixture) => unknown, options?: Parameters<typeof researchRangeFixture>[0]) {
  const f = await researchRangeFixture(options);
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
      // F19 r3 is a centered light modal, not the S17 right-hand dark floating panel.
      expect(await page.locator(dialog).evaluate(element => {
        const style = getComputedStyle(element);
        return [style.width, style.backgroundColor, style.borderRadius];
      })).toEqual(["560px", "rgb(251, 251, 250)", "10px"]);
      expect(await page.locator('[data-z36-panel="saved"]').innerText()).toMatch(/Saved in this script[\s\S]*00:26–00:30/iu);
      expect(await page.locator('[data-z36-panel="changed"]').innerText()).toMatch(/Changed in Research[\s\S]*02:14–02:22/iu);
      for (const [side, text] of [["saved", "Saved in this script · 00:26–00:30"], ["changed", "Changed in Research · 02:14–02:22"]]) {
        await page.locator(`[data-z36-preview="${side}"]`).click();
        await page.locator("[data-z36-label]", { hasText: "Playing: " + text }).waitFor();
        expect(await page.locator("[data-z36-player] video").count()).toBe(1);
        expect(await page.locator("[data-z36-player-spacer]").evaluate(element => [
          getComputedStyle(element).flexGrow,
          element.previousElementSibling?.hasAttribute("data-z36-label"),
          element.nextElementSibling?.hasAttribute("data-z36-clock"),
        ])).toEqual(["1", true, true]);
        // r3 rings the button that was clicked, not only one reached by keyboard.
        expect(await page.locator(`[data-z36-preview="${side}"]`).evaluate(element => {
          const style = getComputedStyle(element);
          return [element === document.activeElement, style.outlineStyle, style.outlineColor];
        })).toEqual([true, "solid", "rgb(196, 155, 80)"]);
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
      expect(await focused(page)).toBe("cmp-title");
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

it("takes up a version that only timed the words without asking, and still asks when a trim would move", async () => {
  await opened(sizes[0]!, async (page, f) => {
    const versions = async () => (await f.head()).document.activeDraft.blocks.flatMap(row => row.type === "visual_only"
      ? [transcriptResearchClipV2(row.researchClip)?.clipVersion] : row.type === "narration"
        ? (row.primaryVisualSequence?.slots ?? []).flatMap(slot => slot.kind === "content" && slot.payload.kind === "visual"
          ? [transcriptResearchClipV2(slot.payload.researchClip)?.clipVersion] : []) : []);
    await expect.poll(versions, { timeout: 20_000 }).toEqual([4, 4]);
    expect(await page.locator(flag).count()).toBe(0);
    expect(await page.locator(dialog).count()).toBe(0);
    expect((await f.head()).revision).toBe(3);
  }, f => f.change(timedRange()));
  await opened(sizes[0]!, async (page, f) => {
    await card(page, f).locator(flag).waitFor();
    expect((await f.head()).revision).toBe(1);
  }, f => f.change(timedRange(24_100, 31_900)));
});

async function confirmTimedFootage(page: Page, f: Fixture) {
  expect(await pinned(f)).toEqual([3, 96]);
  expect(f.cutRequests).toEqual([]);
  const update = page.getByRole("button", { name: "Use this range" });
  expect(await update.isEnabled()).toBe(false);
  await page.getByRole("checkbox", { name: "I confirm I am authorized to process this exact YouTube source for export." }).check();
  const saved = page.waitForResponse(response => response.url().endsWith("/timed"), { timeout: 20_000 });
  await update.click();
  const response = await saved;
  expect(response.status(), JSON.stringify(await response.json())).toBe(200);
  await expect.poll(() => pinned(f)).toEqual([4, 96]);
  await card(page, f).locator('[data-z36-message="ok"]').waitFor({ timeout: 20_000 });
  expect(f.cutRequests).toHaveLength(1);
}

it("confirms missing timed footage after a rights-basis change with the Footage panel open", async () => {
  await opened(sizes[0]!, async (page, f) => {
    const before = await f.head();
    await card(page, f).locator(flag).waitFor();
    await card(page, f).click();
    const panel = page.locator("[data-next-occurrence-footage]");
    await panel.waitFor();
    await compare(page, f);
    expect(await panel.count()).toBe(1);
    await confirmTimedFootage(page, f);
    expect((await f.head()).revision).toBe(before.revision + 1);
  }, async f => {
    f.change(timedRange(), "rights_basis_changed");
    await f.media("missing");
  }, { confirmFootage: true, singleUse: true });
});

it("a signed-in editor can confirm pre-record footage once for both uses of the same timed clip", async () => {
  const f = await researchRangeFixture({ signedIn: true, confirmFootage: true });
  f.change(timedRange(), "confirmation_missing");
  await f.media("missing");
  await signedIn({ ...f.host, stop: () => f.stop() }, async ({ open }) => {
    const page = await open("editor", "", page => {
      page.setDefaultTimeout(30_000);
      return Promise.resolve();
    });
    const other = page.locator(`[data-z31-row="${f.otherId}"] ${flag}`);
    await other.waitFor();
    await compare(page, f);
    await confirmTimedFootage(page, f);
    await expect.poll(async () => (await f.head()).document.activeDraft.blocks.at(-1), { timeout: 15_000 }).toMatchObject({
      id: f.otherId, researchClip: { clipVersion: 4 }, frameBinding: { clipVersion: 4 },
    });
    expect(await other.count()).toBe(0);
    expect(f.cutRequests).toHaveLength(1);
  });
});

it("takes up timed words for a clip placed without footage, while the one with footage waits for its cut", async () => {
  await opened(sizes[0]!, async (page, f) => {
    await expect.poll(async () => (await f.head()).document.activeDraft.blocks.at(-1), { timeout: 20_000 })
      .toMatchObject({ id: f.otherId, researchClip: { clipVersion: 4 } });
    expect(await pinned(f)).toEqual([3, 96]);
    expect(await page.locator(flag).count()).toBe(0);
  }, async f => { f.change(timedRange()); await f.media("missing"); }, { noFootage: true });
});

it("doesn't tell a viewer about a version that only timed the words", async () => {
  await opened(sizes[0]!, async (page, f) => {
    const listed = page.waitForResponse(response => response.url().endsWith("/research-choices"));
    await page.reload();
    await listed;
    await card(page, f).waitFor();
    await page.waitForTimeout(500);
    expect(await page.locator(flag).count()).toBe(0);
    expect((await f.head()).revision).toBe(1);
  }, async f => {
    f.change(timedRange(), "rights_basis_changed");
    await f.media("missing");
    await f.setRole("viewer");
  }, { confirmFootage: true });
});

it("asks for no timed footage while a local script has Undo steps", async () => {
  await opened(sizes[0]!, async (page, f) => {
    let prepared = 0;
    page.on("request", request => { if (request.url().endsWith("/prepare")) prepared++; });
    await caret(page, (await f.head()).document.activeDraft.blocks[1]!.id, 0);
    await page.keyboard.type("Truly, ", { delay: 40 });
    await expect.poll(async () => (await f.head()).revision, { timeout: 10_000 }).toBeGreaterThan(1);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    f.change(timedRange());
    const listed = page.waitForResponse(response => response.url().endsWith("/research-choices"));
    await page.waitForTimeout(5100);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    expect(await (await listed).json()).toMatchObject({ occurrences: [{ timed: true }, { timed: true }] });
    await page.waitForTimeout(1500);
    expect(prepared).toBe(0);
    expect(await pinned(f)).toEqual([3, 96]);
  }, f => f.change(loggedRange));
}, 60_000);

it("waits to take up timed words while someone is typing in a local script", async () => {
  await opened(sizes[0]!, async (page, f) => {
    const row = (await f.head()).document.activeDraft.blocks[1]!.id;
    await caret(page, row, 0);
    f.change(timedRange());
    // Coming back to the page reads Research again, with the caret still in the row.
    const listed = page.waitForResponse(response => response.url().endsWith("/research-choices"));
    await page.waitForTimeout(5100);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await listed;
    await page.keyboard.type("Truly, ", { delay: 40 });
    await expect.poll(async () => (await f.head()).document.activeDraft.blocks[1], { timeout: 10_000 })
      .toMatchObject({ text: expect.stringMatching(/^Truly, Crews/u) as unknown });
    expect(await pinned(f)).toEqual([3, 96]);
  }, f => f.change(loggedRange));
}, 60_000);

it("takes up timed words by itself once the caret leaves a local script", async () => {
  await opened(sizes[0]!, async (page, f) => {
    await caret(page, (await f.head()).document.activeDraft.blocks[1]!.id, 0);
    f.change(timedRange());
    const listed = page.waitForResponse(response => response.url().endsWith("/research-choices"));
    await page.waitForTimeout(5100);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await listed;
    expect(await pinned(f)).toEqual([3, 96]);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await expect.poll(() => pinned(f), { timeout: 30_000 }).toEqual([4, 96]);
  }, f => f.change(loggedRange));
}, 60_000);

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

it("reports a Research refusal when opening Compare", async () => {
  await opened(sizes[0]!, async (page, f) => {
    const before = await f.head();
    await card(page, f).locator(flag).waitFor();
    f.allow(false);
    await card(page, f).locator(flag).click();

    const message = card(page, f).locator('[data-z36-message="deny"]');
    await message.waitFor();
    expect(await message.innerText()).toContain("You no longer have access to this Research project.");
    expect(await page.locator(`${dialog}, ${flag}`).count()).toBe(0);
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
    const saved = await f.head();
    // More than one source frame is still a deterministic build refusal (#1962).
    await f.media("sound-too-early");
    await failed.locator("button").click();
    const refused = card(page, f).locator('[data-z36-media="unbuildable"]');
    await refused.waitFor();
    expect(await refused.innerText()).toContain("can’t be built because its sound starts more than one video frame before its picture. The clip range is saved.");
    expect(await refused.locator("button").count()).toBe(0);
    expect(await f.head()).toEqual(saved);
  }, f => f.media("missing"));
});

it("clears a failed preparation after retrying a supported one-frame sound lead", async () => {
  await opened(sizes[0]!, async (page, f) => {
    const before = await f.head();
    await compare(page, f);
    await page.locator('[data-z36-choice="update"]').click();
    const failed = card(page, f).locator('[data-z36-media="failed"]');
    await failed.waitFor();
    const saved = await f.head();
    expect(saved.revision).toBe(before.revision + 1);
    await f.media("sound-first");
    const completed = page.waitForResponse(response => response.url().endsWith("/prepare") &&
      response.request().postData() === '{"clipVersion":4}');
    await failed.locator("button").click();
    const response = await completed;
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ clipVersion: 4, buildable: true });
    await page.waitForLoadState("networkidle");
    // Retry clears the transient update note as well as the media warning.
    // The underlying footage card and its full, updated saved range remain.
    const footage = card(page, f);
    await footage.locator("[data-z36-card]").waitFor({ state: "detached" });
    expect(await footage.getAttribute("data-z31-clip-version")).toBe("4");
    expect(await footage.getAttribute("data-z31-start-frame")).toBeNull();
    expect(await footage.getAttribute("data-z31-end-frame")).toBeNull();
    const row = saved.document.activeDraft.blocks.find(block => block.id === f.rowId);
    if (row?.type !== "narration") throw new Error("Expected the saved narrated use");
    const slot = row.primaryVisualSequence?.slots[0];
    if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected the saved visual");
    expect(transcriptResearchClipV2(slot.payload.researchClip)?.loggedSelection).toMatchObject({ exportStartMs: 134_000, exportEndMs: 142_000 });
    expect(slot.payload.selectedSourceRange).toBeUndefined();
    expect(await f.head()).toEqual(saved);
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
    // Reselect is now the next keyboard stop on an eligible narrated Footage card.
    // Reach both controls by real Tab presses, not by focusing the flag directly.
    await card(page, f).locator("[data-vmore]").focus();
    const reselect = card(page, f).getByRole("button", { name: "Reselect the words this footage covers in “By six it is back…”", exact: true });
    await page.keyboard.press("Tab");
    expect(await reselect.evaluate(element => element === document.activeElement)).toBe(true);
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
    await page.locator("#cmp-clip").click();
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

// #1979: the same script open live for two signed-in people.
async function together(run: (f: Fixture, s: Studio) => Promise<void>) {
  const f = await researchRangeFixture({ signedIn: true });
  f.change();
  await signedIn(f.host, s => run(f, s));
}
const plays = (page: Page, f: Fixture) => card(page, f).locator("[data-z36-plays]").innerText();
const pinned = async (f: Fixture) => {
  const row = (await f.head()).document.activeDraft.blocks.find(block => block.id === f.rowId);
  const slot = row?.type === "narration" ? row.primaryVisualSequence?.slots[0] : undefined;
  return slot?.kind === "content" && slot.payload.kind === "visual"
    ? [slot.payload.researchClip?.clipVersion, slot.payload.selectedSourceRange?.durationFrames] : null;
};
const undoButton = (page: Page) => page.locator("#next-z11-row2 [data-undo]");

it("compares, previews, uses, undoes and redoes a changed range in a shared script while the other person types", async () => {
  await together(async (f, { h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    const refused: string[] = [];
    a.on("response", response => {
      if (response.url().includes("/research-choices") && response.status() === 403) refused.push(response.url());
    });
    const other = (await f.head()).document.activeDraft.blocks.at(-1);
    await compare(a, f);
    // The script moves on under the open dialog; the two ranges on show do not.
    await caret(b, rows[1]!, 0);
    await b.keyboard.type("Truly, ");
    await expect.poll(async () => (await savedTexts(h))[1], { timeout: 10_000 }).toMatch(/^Truly, Crews/u);
    for (const [side, text] of [["saved", "Saved in this script · 00:26–00:30"], ["changed", "Changed in Research · 02:14–02:22"]]) {
      await a.locator(`[data-z36-preview="${side}"]`).click();
      await a.locator("[data-z36-label]", { hasText: "Playing: " + text }).waitFor({ timeout: 20_000 });
    }
    const typing = b.keyboard.type("and always, ", { delay: 60 });
    await a.locator('[data-z36-choice="update"]').click();
    await card(a, f).locator('[data-z36-message="ok"]', { hasText: "Clip range updated to match Research." }).waitFor({ timeout: 20_000 });
    await typing;
    // The other person sees the new range too, and their words are all kept.
    expect(await plays(a, f)).toBe("Plays 02:14–02:22");
    await expect.poll(() => card(b, f).locator(flag).count(), { timeout: 15_000 }).toBe(0);
    expect(await pinned(f)).toEqual([4, undefined]);
    await expect.poll(async () => (await savedTexts(h))[1], { timeout: 10_000 }).toMatch(/^Truly, and always, Crews/u);
    // One use changed, not the other use of the same clip.
    expect((await f.head()).document.activeDraft.blocks.at(-1)).toEqual(other);

    // Nothing has been saved since a second Use, so Undo and Redo are exact.
    const second = a.locator(`[data-z31-row="${f.otherId}"]`);
    const otherVersion = async () => {
      const row = (await f.head()).document.activeDraft.blocks.at(-1);
      return row?.type === "visual_only" ? [row.researchClip?.clipVersion, row.visualOnlyTiming.selectedSourceRange?.durationFrames] : null;
    };
    await second.locator(flag).click();
    await a.locator('[data-z36-choice="update"]').click();
    await second.locator('[data-z36-message="ok"]').waitFor({ timeout: 20_000 });
    expect(await otherVersion()).toEqual([4, undefined]);
    await undoButton(a).click();
    await expect.poll(otherVersion, { timeout: 15_000 }).toEqual([3, 96]);
    await expect.poll(() => b.locator(`[data-z31-row="${f.otherId}"] ${flag}`).count(), { timeout: 15_000 }).toBe(1);
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(otherVersion, { timeout: 15_000 }).toEqual([4, undefined]);
    expect(await pinned(f)).toEqual([4, undefined]);
    expect([await status(a), refused]).toEqual(["", []]);
  });
}, 150_000);

it("takes up timed words once in a shared script two people have open, and keeps what they type", async () => {
  await together(async (f, { h, rows, open }) => {
    f.change(timedRange());
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await caret(b, rows[1]!, 0);
    await b.keyboard.type("Truly, ", { delay: 40 });
    await expect.poll(() => pinned(f), { timeout: 30_000 }).toEqual([4, 96]);
    await expect.poll(async () => (await savedTexts(h))[1], { timeout: 10_000 }).toMatch(/^Truly, Crews/u);
    expect([await a.locator(flag).count(), await b.locator(flag).count(), await status(a), await status(b)]).toEqual([0, 0, "", ""]);
    // Nobody made this change, so nobody has it to undo.
    expect(await undoButton(a).getAttribute("aria-disabled")).toBe("true");
  });
}, 90_000);

it("says why a changed range over the usage limit was refused, and keeps the saved range", async () => {
  await together(async (f, { open }) => {
    const a = await open("owner");
    await compare(a, f);
    await refuseOverTheLimit(a, "**/research-choices/*");
    await a.locator('[data-z36-choice="update"]').click();
    await card(a, f).locator('[data-z36-message="deny"]', { hasText: overTheLimit }).waitFor({ timeout: 20_000 });
    expect(await pinned(f)).toEqual([3, 96]);
  });
}, 90_000);

it("keeps a saved range in a shared script, and never undoes a Use over someone else's later words", async () => {
  await together(async (f, { h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await compare(a, f);
    await caret(b, rows[1]!, 0);
    await b.keyboard.type("Oh ");
    await a.locator('[data-z36-choice="keep"]').click();
    await card(a, f).locator('[data-z36-message="ok"]', { hasText: "Kept the saved range." }).waitFor({ timeout: 20_000 });
    expect(await pinned(f)).toEqual([3, 96]);
    expect(await card(a, f).locator(flag).count()).toBe(1);
    expect(await undoButton(a).getAttribute("aria-disabled")).toBe("true");

    await compare(a, f);
    await a.locator('[data-z36-choice="update"]').click();
    await card(a, f).locator('[data-z36-message="ok"]', { hasText: "updated" }).waitFor({ timeout: 20_000 });
    await b.keyboard.type("yes ");
    await expect.poll(async () => (await savedTexts(h))[1], { timeout: 10_000 }).toMatch(/^Oh yes Crews/u);
    await undoButton(a).click();
    await expect.poll(() => status(a), { timeout: 15_000 }).toContain("Undo Use changed range could not be applied");
    expect(await pinned(f)).toEqual([4, undefined]);
    expect((await savedTexts(h))[1]).toMatch(/^Oh yes Crews/u);
  });
}, 150_000);

it("gives a signed-in Viewer no choice buttons, and leaves the choice alone when Research access ends", async () => {
  await together(async (f, { open }) => {
    const [a, viewer] = await Promise.all([open("owner"), open("viewer")]);
    await compare(viewer, f);
    expect(await viewer.locator("[data-z36-choice]").count()).toBe(0);
    await compare(a, f);
    const before = await f.head();
    f.allow(false);
    await a.locator('[data-z36-choice="update"]').click();
    await card(a, f).locator('[data-z36-message="deny"]', { hasText: "You no longer have access to this Research project." }).waitFor();
    expect(await f.head()).toEqual(before);
  });
}, 120_000);
