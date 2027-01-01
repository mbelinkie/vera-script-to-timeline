import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { presenterWordMarkV2 } from "@vera/contracts/presenter-choices";
import type { PresenterStatusView } from "@vera/project-documents";
import { chromium, type Browser, type Page } from "playwright";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NOTE, pickupScript } from "./pickup-script-fixture.js";
import { readAll, recordedScript } from "./presenter-recording-fixture.js";

// #2012: Pickups only, on really saved scripts, recordings and pickup marks.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });
type Host = Awaited<ReturnType<typeof recordedScript>>;
let chosen: Host, undecided: Host, done: Host, unshot: Host, live: Host, browser: Browser;
beforeAll(async () => {
  [chosen, undecided, done, unshot, browser] = await Promise.all([pickupScript(), pickupScript({ undecided: true }), recordedScript("done"),
    // Grey text edges and no hinting, as the design's pictures were drawn.
    recordedScript("unshot"), chromium.launch({ args: ["--disable-gpu", "--disable-lcd-text", "--force-color-profile=srgb", "--font-render-hinting=none"] })]);
});
afterAll(async () => {
  // Close live browser connections before stopping the hosts, even after a failed assertion.
  await browser?.close();
  await Promise.all([chosen, undecided, done, unshot, live].map(h => h?.stop()));
});

async function open(h: Host, { width = 1400, who = "owner", query = "&float=prompter" } = {}) {
  const context = await browser.newContext({ viewport: { width, height: width === 1024 ? 768 : 1000 }, reducedMotion: "reduce",
    timezoneId: "America/New_York", permissions: ["clipboard-read", "clipboard-write"] });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.clock.setFixedTime(new Date("2026-12-13T14:40:00Z"));
  await page.goto(h.origin + "/next/?project=" + h.projectId + query);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  return page;
}
const passages = (page: Page) => page.locator(".z77-passage");
const passage = (page: Page, words: string) => passages(page).filter({ hasText: words });
const count = (page: Page) => page.locator(".z77-date").innerText();
const create = (page: Page) => page.getByRole("button", { name: "Create pickup script" });
const copy = (page: Page) => page.getByRole("button", { name: "Copy prompter text" });
const copied = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const focus = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent);
const scrollTo = (page: Page, words: string) => passage(page, words).evaluate(node => {
  node.parentElement!.scrollTop += node.getBoundingClientRect().top - node.parentElement!.getBoundingClientRect().top;
});
const MAINTENANCE = "We still need a closer view", ENTRY = "This entry was written";

/** The rows of the paper that hold text or edges, from its top, as [first, last]. */
function lines(png: PNG, left: number, top: number, bottom: number): [number, number][] {
  const found: [number, number][] = [];
  const at = (x: number, y: number) => { const i = (y * png.width + left + x) * 4; return [png.data[i]!, png.data[i + 1]!, png.data[i + 2]!]; };
  for (let y = top; y < bottom; y++) {
    let ink = false;
    for (let x = 14; x < 745 && !ink; x++) ink = at(x, y).some(value => value < 200);
    if (!ink) continue;
    const last = found.at(-1), row = y - top;
    // A dashed edge can break into dots, so a gap of two pixels is not a new line.
    if (last && last[1] >= row - 3) last[1] = row;
    else found.push([row, row]);
  }
  return found;
}

describe.each([1400, 1024])("the approved pictures at %i wide", width => {
  /** The app's paper beside the picture's, line by line. The project's name is the fixture's own, so its line is not compared. */
  async function compare(page: Page, picture: string, paperTop: number) {
    const shot = await page.screenshot(process.env.VERA_PICTURES ? { path: `${process.env.VERA_PICTURES}/${picture}-${width}.png` } : {});
    const app = PNG.sync.read(shot), design = PNG.sync.read(readFileSync(
      new URL(`../../../docs/prototypes/issue-153/r3/assets/${picture}-${width}.png`, import.meta.url)));
    const paper = (await page.locator(".z77-paper").boundingBox())!, bar = (await page.locator(".z77-actions").boundingBox())!;
    expect(paper.width).toBe(760);
    // The paper starts as far below the page's name as in the picture, so nothing above it is squeezed or missing.
    const name = (await page.locator(".z77-intro h1").boundingBox())!, designName = width === 1024 ? 146 : 150;
    expect(Math.abs(paper.y - name.y - (paperTop - designName)), "above the paper").toBeLessThanOrEqual(2);
    const top = Math.round(paper.y), height = Math.min(Math.round(bar.y) - top, design.height - 48 - paperTop) - 12;
    const from = width === 1024 ? 36 : 38;
    const mine = lines(app, Math.round(paper.x), top + from, top + height), theirs = lines(design, width === 1024 ? 12 : 16, paperTop + from, paperTop + height);
    // A line cut off at the bottom of the window may be cut at another pixel.
    if (theirs.at(-1)![1] >= height - from - 2) { theirs.pop(); mine.length = Math.min(mine.length, theirs.length); }
    expect(mine.length, JSON.stringify({ theirs, mine })).toBe(theirs.length);
    mine.forEach(([first, last], i) => {
      expect(Math.abs(first - theirs[i]![0]), `${picture} line ${i}: ${JSON.stringify({ theirs, mine })}`).toBeLessThanOrEqual(1);
      expect(Math.abs(last - theirs[i]![1]), `${picture} line ${i}: ${JSON.stringify({ theirs, mine })}`).toBeLessThanOrEqual(1);
    });
  }
  const paperAt = width === 1024 ? 280 : 290;

  it("4, 5, 5b and 7: everything chosen, one left out, one added, and created", async () => {
    const page = await open(chosen, { width });
    await passages(page).nth(11).waitFor();
    expect(await count(page)).toBe("Pickups · 12 of 12 passages");
    expect(await page.getByRole("button", { name: "Pickups only, 12 passages" }).getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator(".z77-pill").allInnerTexts()).toEqual([expect.stringMatching(/✓\s*Non-spoken annotations/u), "Section labels", expect.stringMatching(/✓\s*Lines before and after/u)]);
    expect(await page.locator(".z77-intro > p").innerText()).toBe("Only what still needs recording, in script order. Grey lines are for context and aren’t read.");
    expect((await page.locator(".z77-passage-head").allInnerTexts()).map(text => text.replace(/\s+/gu, " "))).toEqual([
      "Rewritten · Voice only · Changed 9 Dec", "Rewritten · Voice only · Changed 10 Dec · original recording offline",
      "Presenter video needed · On camera · Voice recorded · cutaway ends earlier", "Rewritten · On camera · Changed 13 Dec",
      "Rewritten · Voice only · Changed 13 Dec", "Rewritten · Voice only · Changed 11 Dec", "Not recorded · Voice only · 5 sentences",
      "Rewritten · Voice only · Changed 12 Dec", "Not recorded · On camera · Added 2 Dec, after the shoot",
      "Marked for pickup · On camera · Recorded 14 Nov", "Not recorded · On camera · No usable take", "Not recorded · Voice only · 5 sentences"]);
    await page.mouse.move(5, 5);
    await compare(page, "04-pickups-only", paperAt);

    await page.getByRole("checkbox", { name: "Read “" + MAINTENANCE }).uncheck();
    await expect.poll(() => count(page), { timeout: 10_000 }).toBe("Pickups · 11 of 12 passages");
    expect(await passage(page, MAINTENANCE).innerText()).toMatch(/Not recorded\s+· On camera · Added 2 Dec, after the shoot\s+“We still need a closer view of the maintenance …”$/u);
    await scrollTo(page, MAINTENANCE);
    const after = passage(page, ENTRY).locator('[data-z77-side="after"]');
    await after.hover();
    await compare(page, "05-choose-lines", paperAt);
    await after.getByRole("button", { name: /^\+ Read this too/u }).click();
    await passage(page, ENTRY).locator(".z77-added").first().waitFor();
    await page.mouse.move(5, 5);
    const words = await passage(page, ENTRY).locator(".z77-added").first().evaluate(node => {
      const { left, top, width, height } = node.getClientRects()[0]!;
      return { x: left + width / 2, y: top + height / 2 };
    });
    await page.mouse.move(words.x, words.y);
    await compare(page, "05b-line-added", paperAt);

    await passage(page, ENTRY).getByRole("button", { name: /^Don’t read this/u }).click();
    await page.getByRole("button", { name: "Choose all" }).click();
    await expect.poll(() => count(page), { timeout: 10_000 }).toBe("Pickups · 12 of 12 passages");
    await chosen.db.query("UPDATE test_clock SET at=$1", ["2026-12-13T14:40:00Z"]);
    await create(page).click();
    await copy(page).waitFor();
    await page.locator(".z77-text").evaluate(node => { node.scrollTop = 0; });
    expect(await page.locator(".z77-created").innerText()).toMatch(/^✓\s*Created 13 Dec, 9:40 am\s+Pickups · 12 passages$/u);
    await page.mouse.move(5, 5);
    await compare(page, "07-created", paperAt);
    await page.context().close();
  });

  it("9 and 10: no camera choice, and nothing left", async () => {
    const page = await open(undecided, { width });
    const alert = page.getByRole("alert");
    expect((await alert.innerText()).split(/\n+/u)).toEqual(["1 passage has no OC or VO yet",
      "If you include “The final maintenance report arrived …”, it’ll be labeled OC (on camera) for safety.", "Go to this passage in the script", "Leave it out"]);
    const last = passage(page, "The final maintenance report");
    expect(await last.locator(".z77-safety").innerText()).toBe("Labeled OC for safety");
    expect(await last.locator('[data-z77-cue="unresolved"]').innerText()).toBe("OC");
    // The picture is scrolled until its first passage is at the top, which at 1024 is past the list's own end.
    await page.locator(".z77-text").evaluate((node: HTMLElement) => { node.style.paddingBottom = "400px"; });
    await scrollTo(page, width === 1024 ? "The lesson is simple" : ENTRY);
    await page.mouse.move(5, 5);
    await compare(page, "09-missing-camera", width === 1024 ? 391 : 403);
    expect(await create(page).getAttribute("aria-disabled")).toBe("false");
    await page.getByRole("button", { name: /^Leave it out/u }).click();
    await alert.waitFor({ state: "detached" });
    expect(await count(page)).toBe("Pickups · 11 of 12 passages");
    expect(await focus(page)).toMatch(/^Read “The final maintenance/u);
    await page.context().close();

    const empty = await open(done, { width });
    await empty.getByText("Everything is recorded").waitFor();
    expect(await empty.getByRole("button", { name: "Pickups only, 0 passages" }).count()).toBe(1);
    expect(await empty.locator(".z77-options").isVisible()).toBe(false);
    expect(await create(empty).getAttribute("aria-disabled")).toBe("true");
    expect(await empty.locator(".z77-actions").innerText()).toMatch(/^Create pickup script\s+Nothing to record\.$/u);
    await compare(empty, "10-nothing-left", width === 1024 ? 244 : 252);
    await empty.getByRole("button", { name: "Full script" }).click();
    await empty.locator('[data-z77-prompter="base"], [data-z77-prompter="missing-camera"]').waitFor();
    expect(await empty.getByRole("button", { name: "Create prompter script" }).getAttribute("aria-disabled")).toBe("false");
    await empty.context().close();
  });
});

it("copies and downloads exactly what was chosen: one passage left out and one line added", async () => {
  const page = await open(chosen);
  const before = await chosen.documents.getDocument(chosen.projectId, chosen.actors.owner!);
  await page.getByRole("checkbox", { name: "Read “" + MAINTENANCE }).uncheck();
  const after = passage(page, ENTRY).locator('[data-z77-side="after"]');
  await after.hover();
  await after.getByRole("button").click();
  await passage(page, ENTRY).locator(".z77-added").first().waitFor();
  await create(page).click();
  await copy(page).click();
  const text = await copied(page);
  expect(text).not.toContain(MAINTENANCE);
  // Picture 8, with the added line read as spoken words and the next one out after it.
  expect(text).toContain("[B: Together, those details explain why the apparent spike is not a sudden change in the harbor.]\n" +
    "[OC] Across the channel, the keeper checks the same instrument against a third gauge.\n" +
    "[A: The comparison matters because a single bad reading can look convincing on its own.]\n\n");
  expect(text).toContain("[B: Those notes tell us when the instrument was cleaned, moved, or exposed by the tide.]\n[NOTE: " + NOTE + "]\n" +
    "[OC] [holds up the field notebook, page toward camera] This entry was written the morning the signal changed. " +
    "The number alone looks alarming, but the note beside it explains exactly what happened.\n" +
    "[A: Once we compare the two, the pattern becomes ordinary again.]\n\n");
  expect(text).toContain("[OC] The band is the line left by repeated tides, and the buildup around the sensor opening sits just below it.\n");
  // What the page shows as read is what the file has.
  const read = await page.locator(".z77-read .z77-row").allInnerTexts();
  const letters = (value: string) => value.replace(/\[[^\]]*\]|\s+/gu, "");
  expect(await page.locator(".z77-read .z77-row").evaluateAll(rows => rows.map(row => [...row.childNodes]
    .filter(node => !(node instanceof HTMLElement && node.classList.contains("z77-cue"))).map(node => node.textContent).join("").replace(/\s+/gu, "")).join("")))
    .toBe(letters(text));
  expect(read).toHaveLength(11);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download prompter text" }).click()]);
  expect(download.suggestedFilename()).toBe(`vera-pickups-r${before.revision}.txt`);
  expect(await readFile(await download.path(), "utf8")).toBe(text);
  await page.getByRole("button", { name: "Technical details" }).click();
  expect(await page.locator(".z77-facts").innerText()).toMatch(/Passages\s+11 of 12 passages/u);
  expect(await page.getByRole("button", { name: "Download companion data" }).count()).toBe(0);

  // Any option makes it out of date until it is created again.
  await page.getByRole("checkbox", { name: "Lines before and after" }).click();
  await expect.poll(() => page.locator(".z77-context").count()).toBe(0);
  expect(await copy(page).count()).toBe(0);
  await page.getByRole("checkbox", { name: "Section labels" }).click();
  await page.getByRole("checkbox", { name: "Non-spoken annotations" }).click();
  await expect.poll(() => page.locator('[data-z77-cue="section"]').count()).toBe(3);
  await create(page).click();
  await copy(page).click();
  const plain = await copied(page);
  expect(plain).toMatch(/^\[SECTION: Why the Signal Changes\]\n\[VO\] From the end of the pier/u);
  expect(plain).not.toMatch(/\[(?:A|B|NOTE): |\[holds up|\[more quietly\]/u);

  // Making a script changed nothing, and opening the page again starts from everything.
  expect(await chosen.documents.getDocument(chosen.projectId, chosen.actors.owner!)).toEqual(before);
  await page.getByRole("button", { name: "Full script" }).click();
  await page.locator("[data-z77-prompter=base]").waitFor();
  expect(await page.locator(".z77-pill").allInnerTexts()).toContain("Simplify brief camera changes");
  await page.getByRole("button", { name: "Pickups only, 12 passages" }).click();
  await expect.poll(() => count(page), { timeout: 10_000 }).toBe("Pickups · 11 of 12 passages");
  await page.getByRole("button", { name: "← Back to script" }).click();
  await page.locator("[data-prompter-btn]").click();
  await expect.poll(() => count(page), { timeout: 10_000 }).toBe("Pickups · 12 of 12 passages");
  await page.context().close();
});

it("works from the keyboard and says what it did", async () => {
  const page = await open(chosen);
  const said = () => page.locator(".z77-page > [role=status]").innerText();
  const first = page.getByRole("checkbox", { name: "Read “From the end of the pier, you can watch …”" });
  await first.focus();
  await page.keyboard.press("Space");
  await expect.poll(() => count(page), { timeout: 10_000 }).toBe("Pickups · 11 of 12 passages");
  expect(await focus(page)).toMatch(/^Read “From the end/u);
  expect(await said()).toBe("11 of 12 passages chosen");
  expect(await page.getByRole("group", { name: "Rewritten: “From the end of the pier, you can watch …”" }).count()).toBe(1);
  await page.keyboard.press("Space");
  await expect.poll(() => count(page), { timeout: 10_000 }).toBe("Pickups · 12 of 12 passages");
  // Tab goes to the grey line's own button, which then shows.
  await page.keyboard.press("Tab");
  const too = page.getByRole("button", { name: "+ Read this too: The tide has just turned, and the water at the harbor mouth is already running the other way." });
  expect(await too.evaluate(node => node === document.activeElement && node.getBoundingClientRect().width > 50)).toBe(true);
  await page.keyboard.press("Enter");
  await expect.poll(() => focus(page), { timeout: 10_000 }).toMatch(/^Don’t read this: The tide has just turned/u);
  const undo = passages(page).first().getByRole("button", { name: /^Don’t read this/u });
  expect((await undo.boundingBox())!.width).toBeGreaterThan(50);
  expect(await passages(page).first().locator(".z77-added").first().getAttribute("data-on")).toBe("");
  await page.keyboard.press("Enter");
  await expect.poll(() => focus(page), { timeout: 10_000 }).toMatch(/^\+ Read this too: The tide has just turned/u);

  // Nothing chosen: Create is off, and says why.
  for (const box of await page.locator(".z77-check").all()) await box.click();
  await expect.poll(() => count(page), { timeout: 10_000 }).toBe("Pickups · 0 of 12 passages");
  expect(await create(page).getAttribute("aria-disabled")).toBe("true");
  expect(await page.locator("#s04-create-note > span").first().innerText()).toBe("Choose at least one passage to read.");
  await create(page).click({ force: true });
  expect(await copy(page).count()).toBe(0);
  await page.getByRole("button", { name: "Choose all" }).press("Enter");
  await expect.poll(() => count(page), { timeout: 10_000 }).toBe("Pickups · 12 of 12 passages");
  expect(await focus(page)).toMatch(/^Read “From the end/u);
  await page.context().close();
});

it("keeps both of two quick choices, and can be used while what is recorded is still being read", async () => {
  const page = await open(chosen);
  await passages(page).nth(11).waitFor();
  // Both sides of one passage, the second before the first is answered.
  await passages(page).first().evaluate(node => { for (const button of node.querySelectorAll<HTMLElement>(".z77-context > button")) button.click(); });
  await expect.poll(() => passages(page).first().locator(".z77-added").count(), { timeout: 10_000 }).toBe(2);
  // Two reasons merged into one passage aside, the switch says the same count from the full script.
  await page.getByRole("button", { name: "Full script" }).click();
  await page.locator("[data-z77-prompter=base]").waitFor();
  expect(await page.getByRole("button", { name: "Pickups only, 12 passages" }).count()).toBe(1);
  await page.context().close();

  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  await context.addCookies([{ name: "qa_account", value: chosen.cookies.owner!.slice(11), url: chosen.origin, httpOnly: true, sameSite: "Strict" }]);
  const slow = await context.newPage();
  let answer = () => {};
  const held = new Promise<void>(resolve => { answer = resolve; });
  await slow.route(/presenter-recordings\/status$/u, async route => { await held; await route.continue(); });
  await slow.goto(chosen.origin + "/next/?project=" + chosen.projectId);
  await slow.locator('#next-frame[data-state="ready"]').waitFor();
  await slow.locator("[data-prompter-btn]").click();
  await slow.locator(".z77-actions").getByText("Loading…").waitFor();
  expect(await slow.getByRole("button", { name: "Create prompter script" }).getAttribute("aria-disabled")).toBe("true");
  expect(await slow.locator(".z77-options").isVisible()).toBe(false);
  await slow.getByRole("button", { name: "Full script" }).click();
  await slow.locator(".z77-row").first().waitFor();
  await slow.locator('#next-frame[data-state="ready"]').waitFor();
  answer();
  await slow.getByRole("button", { name: "Pickups only, 12 passages" }).waitFor();
  // The answer never takes someone away from the script they chose.
  expect(await slow.getByRole("button", { name: "Full script" }).getAttribute("aria-pressed")).toBe("true");
  await context.close();
});

it("opens on the full script before the first shoot, and lists every row in Pickups only", async () => {
  const page = await open(unshot, { query: "" });
  await page.locator("[data-prompter-btn]").click();
  await page.locator("[data-z77-prompter=missing-camera], [data-z77-prompter=base]").waitFor();
  expect(await page.getByRole("button", { name: "Full script" }).getAttribute("aria-pressed")).toBe("true");
  await page.getByRole("button", { name: /^Pickups only/u }).click();
  await passages(page).first().waitFor();
  const { entries } = await (await fetch(`${unshot.origin}/v1/projects/${unshot.projectId}/presenter-recordings/status`,
    { headers: { authorization: unshot.bearers.editor! } })).json() as { entries: unknown[] };
  expect(await passages(page).count()).toBe(entries.length);
  await page.context().close();
});

it.each([1400, 1024])("opens the five on-camera pickups from Recording and returns to the same filter at %i wide", async width => {
  const page = await open(chosen, { width, query: "&panel=recording" });
  const picture = page.locator('[data-z75-filter="picture"]');
  const entries = page.locator("[data-z75-entry]");
  await entries.nth(11).waitFor();
  await picture.click();
  await page.getByRole("menuitemradio", { name: "On camera" }).click();
  expect(await page.locator(".z75-count").innerText()).toBe("5 of 12");
  const marked = entries.filter({ hasText: ENTRY });
  expect(await marked.innerText()).toContain("Note: " + NOTE);
  await marked.click();
  await page.getByRole("button", { name: "Pickup script", exact: true }).click();
  await expect.poll(() => count(page)).toBe("Pickups · 5 of 12 passages");
  expect(await page.locator(".z77-check:checked").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))))
    .toEqual([expect.stringMatching(/^Read “The band is the line/u), expect.stringMatching(/^Read “Across the channel/u),
      expect.stringMatching(/^Read “We still need a closer view/u), expect.stringMatching(/^Read “This entry was written/u),
      expect.stringMatching(/^Read “The lesson is simple/u)]);
  await page.getByRole("button", { name: "← Back to script" }).click();
  await page.getByRole("button", { name: "Picture: On camera" }).waitFor();
  const shortcut = page.getByRole("button", { name: "Pickup script", exact: true });
  await expect.poll(() => shortcut.evaluate(node => node === document.activeElement)).toBe(true);
  expect(await page.locator(".z75-count").innerText()).toBe("5 of 12");
  expect(await marked.getAttribute("aria-current")).toBe("true");
  await page.locator("[data-prompter-btn]").click();
  await expect.poll(() => count(page)).toBe("Pickups · 12 of 12 passages");
  await page.context().close();
});

it("retries a failed Recording shortcut preview before allowing Create", async () => {
  const page = await open(chosen, { query: "&panel=recording" });
  await page.locator('[data-z75-filter="picture"]').click();
  await page.getByRole("menuitemradio", { name: "On camera" }).click();
  const requests: unknown[] = [];
  await page.route(/prompter-export$/u, async route => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) await route.abort();
    else await route.continue();
  });
  await page.getByRole("button", { name: "Pickup script", exact: true }).click();
  await page.getByText("Could not read the saved script.", { exact: false }).first().waitFor();
  expect(await create(page).isDisabled()).toBe(true);
  await page.getByRole("button", { name: "Retry preview" }).click();
  await expect.poll(() => count(page)).toBe("Pickups · 5 of 12 passages");
  expect(requests).toHaveLength(3);
  expect(requests.every(body => !Object.hasOwn(body as object, "make"))).toBe(true);
  await create(page).click();
  await copy(page).click();
  expect(await copied(page)).not.toContain("[VO] The final maintenance report arrived");
  expect(requests.at(-1)).toMatchObject({ make: true });
  await page.context().close();
});

it("keeps the Recording shortcut selection and return filter across reload", async () => {
  const page = await open(chosen, { query: "&panel=recording" });
  await page.locator('[data-z75-filter="picture"]').click();
  await page.getByRole("menuitemradio", { name: "On camera" }).click();
  await page.getByRole("button", { name: "Pickup script", exact: true }).click();
  await expect.poll(() => count(page)).toBe("Pickups · 5 of 12 passages");
  await page.reload();
  await expect.poll(() => count(page)).toBe("Pickups · 5 of 12 passages");
  await page.getByRole("button", { name: "← Back to script" }).click();
  await page.getByRole("button", { name: "Picture: On camera" }).waitFor();
  expect(await page.locator(".z75-count").innerText()).toBe("5 of 12");
  await page.locator("[data-prompter-btn]").click();
  await expect.poll(() => count(page)).toBe("Pickups · 12 of 12 passages");
  await page.context().close();
});

it("calls the Recording shortcut Prompter script before the first shoot and opens the full script", async () => {
  const page = await open(unshot, { query: "&panel=recording" });
  await page.getByRole("button", { name: "Prompter script", exact: true }).click();
  await page.locator(".z77-row").first().waitFor();
  expect(await page.getByRole("button", { name: "Full script" }).getAttribute("aria-pressed")).toBe("true");
  await page.getByRole("button", { name: "← Back to script" }).click();
  await page.getByRole("button", { name: "Prompter script", exact: true }).waitFor();
  await page.context().close();
});

it("dates pickup exports, labels missing words and counts a new pickup without changing what is recorded", async () => {
  const h = await pickupScript();
  try {
    const page = await open(h);
    await passages(page).nth(11).waitFor();
    await page.getByRole("checkbox", { name: "Read “" + MAINTENANCE }).uncheck();
    await expect.poll(() => count(page)).toBe("Pickups · 11 of 12 passages");
    await h.db.query("UPDATE test_clock SET at=$1", ["2026-12-12T21:10:00Z"]);
    await create(page).click();
    await copy(page).waitFor();
    const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const row = document.activeDraft.blocks.find(block => block.id === "00000000-0000-4000-8000-000000000018");
    if (row?.type !== "narration" || !row.presenterPickups?.length) throw Error("Fixture needs a marked pickup");
    const status = await (await fetch(`${h.origin}/v1/projects/${h.projectId}/presenter-recordings/status`,
      { headers: { authorization: h.bearers.editor! } })).json() as PresenterStatusView;
    const markedStart = row.presenterPickups[0]?.words.startTokenId;
    const sentence = status.sentences.find(line => line.rowId === row.id && line.state === "recorded" &&
      line.startTokenId !== markedStart);
    if (!sentence) throw Error("Fixture needs another recorded sentence");
    const { startTokenId, endTokenId } = sentence;
    const from = row.tokens.findIndex(token => token.id === startTokenId);
    const to = row.tokens.findIndex(token => token.id === endTokenId);
    row.presenterPickups.push({ id: randomUUID(), note: "Read this more slowly.",
      words: { startTokenId, endTokenId, wordMarks: row.tokens.slice(from, to + 1)
        .filter(token => token.spoken !== false).map(token => presenterWordMarkV2(token.id)).join("") } });
    await h.save(document, "2026-12-13T14:40:00Z");
    await page.reload();
    await page.getByText("The last one was made 12 Dec, 4:10 pm. 1 line has changed since then.").waitFor();
    await passage(page, MAINTENANCE).getByText("Not in the 12 Dec script").waitFor();
    expect(await passage(page, ENTRY).getByText(NOTE, { exact: false }).count()).toBe(1);
    await page.getByRole("button", { name: "← Back to script" }).click();
    const prompter = page.locator("[data-prompter-btn]");
    expect(await prompter.locator("[data-prompter-count]").innerText()).toBe("1");

    await prompter.click();
    await passage(page, MAINTENANCE).getByText("Not in the 12 Dec script").waitFor();
    await create(page).click();
    await copy(page).click();
    expect(await copied(page)).toContain(MAINTENANCE);
    expect(await copied(page)).not.toContain("Not in the 12 Dec script");
    expect(await count(page)).toBe("Pickups · 13 of 13 passages");
    await page.getByRole("button", { name: "← Back to script" }).click();
    await expect.poll(() => prompter.locator("[data-prompter-count]").count()).toBe(0);
    await page.context().close();
  } finally { await h.stop(); }
});

it("follows someone else's change and a new shoot, and takes the older script away", async () => {
  live = await pickupScript();
  const page = await open(live, { who: "viewer", query: "" });
  await page.locator("[data-prompter-btn]").click();
  await passages(page).nth(11).waitFor();
  await page.getByRole("checkbox", { name: "Read “" + MAINTENANCE }).uncheck();
  await expect.poll(() => count(page), { timeout: 10_000 }).toBe("Pickups · 11 of 12 passages");
  await create(page).click();
  await copy(page).waitFor();
  // Looking away and back asks what is recorded again. The same answer takes nothing away.
  const asked = page.waitForResponse(/presenter-recordings\/status$/u);
  await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await asked;
  await page.waitForTimeout(300);
  expect(await copy(page).count()).toBe(1);

  const editor = await open(live, { who: "editor", query: "" });
  const row = editor.locator('[data-prose="00000000-0000-4000-8000-000000000003"]');
  await row.click();
  await editor.keyboard.press("Control+End");
  await editor.keyboard.type(" Again.");
  await expect.poll(() => count(page), { timeout: 15_000 }).toBe("Pickups · 12 of 13 passages");
  expect(await copy(page).count()).toBe(0);
  expect(await page.getByRole("checkbox", { name: "Read “" + MAINTENANCE }).isChecked()).toBe(false);
  await create(page).click();
  await copy(page).waitFor();

  // A shoot of everything: nothing is left but the line marked for pickup.
  await live.publish(document => readAll(document));
  await page.bringToFront();
  await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await expect.poll(() => count(page), { timeout: 10_000 }).toBe("Pickups · 1 of 1 passage");
  expect(await copy(page).count()).toBe(0);
  await Promise.all([page.context().close(), editor.context().close()]);
});

// #2322: a shoot this close behind a colleague's edit left the page on the list from between the two, with its old script still offered.
it.each(["after the edit is drawn", "while the edit is being drawn"])("follows a shoot whose answer brings the edit too, %s", async when => {
  const h = await pickupScript();
  try {
    const page = await open(h, { who: "viewer", query: "" });
    await page.locator("[data-prompter-btn]").click();
    await passages(page).nth(11).waitFor();
    const drawing = when.startsWith("while");
    // The page's own read after the edit is slow, so it is answered only after the shoot.
    let shoot = () => {};
    const shot = new Promise<void>(resolve => { shoot = resolve; });
    await page.route(/presenter-recordings\/status$/u, async route => { await shot; await route.continue(); });
    // The list drawn for the edit is worked out before the shoot, and arrives after that answer.
    if (drawing) await page.evaluate(() => {
      const real = window.fetch.bind(window), hold = window as unknown as { held: number; answer: () => void };
      const answered = new Promise<void>(resolve => { hold.answer = resolve; });
      hold.held = 0;
      window.fetch = async (...asked) => {
        const response = await real(...asked);
        if (typeof asked[0] === "string" && asked[0].endsWith("/prompter-export") && response.ok) { hold.held++; await answered; }
        return response;
      };
    });
    const editor = await open(h, { who: "editor", query: "" });
    const rowId = "00000000-0000-4000-8000-000000000003";
    const savedRowText = async () => {
      const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const row = document.activeDraft.blocks.find(block => block.id === rowId);
      if (row?.type !== "narration") throw new Error("Missing pickup fixture narration");
      return row.text;
    };
    const before = await savedRowText();
    await editor.locator(`[data-prose="${rowId}"]`).click();
    await editor.keyboard.press("Control+End");
    await editor.keyboard.type(" Again.");
    if (drawing) await expect.poll(() => page.evaluate(() => (window as unknown as { held: number }).held), { timeout: 15_000 }).toBeGreaterThan(0);
    else {
      await expect.poll(() => count(page), { timeout: 15_000 }).toBe("Pickups · 13 of 13 passages");
      await create(page).click();
      await copy(page).waitFor();
    }
    // A held viewer response may come from an intermediate keystroke.
    // Record the completed edit while the viewer's earlier response stays held.
    await expect.poll(savedRowText, { timeout: 15_000 }).toBe(before + " Again.");
    await h.publish(document => readAll(document));
    const status = page.waitForResponse(/presenter-recordings\/status$/u);
    shoot();
    await (await status).finished();
    if (drawing) {
      await page.waitForTimeout(300);
      await page.evaluate(() => { (window as unknown as { answer: () => void }).answer(); });
    }
    await expect.poll(() => count(page), { timeout: 10_000 }).toBe("Pickups · 1 of 1 passage");
    expect(await copy(page).count()).toBe(0);
    await Promise.all([page.context().close(), editor.context().close()]);
  } finally { await h.stop(); }
});

it("a read of what is recorded that fails takes nothing away, and breaks nothing before the first answer", async () => {
  const h = await pickupScript();
  try {
    const page = await open(h, { who: "viewer", query: "" });
    await page.locator("[data-prompter-btn]").click();
    await passages(page).nth(11).waitFor();
    // The page has not read about this shoot itself, only made its script from it.
    await h.publish(document => readAll(document));
    await create(page).click();
    await copy(page).waitFor();
    expect(await count(page)).toBe("Pickups · 1 of 1 passage");
    await page.route(/presenter-recordings\/status$/u, route => route.fulfill({ status: 503, body: "{}" }));
    const failed = page.waitForResponse(/presenter-recordings\/status$/u);
    await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await failed;
    await page.waitForTimeout(300);
    expect(await copy(page).count()).toBe(1);

    const errors: string[] = [];
    page.on("pageerror", error => { errors.push(error.message); });
    await page.route(/prompter-export$/u, route => route.fulfill({ status: 503, body: "{}" }));
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await page.getByRole("button", { name: "Pickups only" }).click();
    await page.getByText("Could not read the saved script.").first().waitFor();
    const again = page.waitForResponse(/presenter-recordings\/status$/u);
    await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await again;
    await page.waitForTimeout(300);
    expect(errors).toEqual([]);
    await page.context().close();
  } finally { await h.stop(); }
});
