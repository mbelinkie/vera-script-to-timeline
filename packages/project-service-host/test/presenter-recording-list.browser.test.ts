import { readFileSync } from "node:fs";
import type { NarrationBlockV2 } from "@vera/contracts/v2";
import { chromium, type Browser, type Page } from "playwright";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { recordedScript, type RecordedState } from "./presenter-recording-fixture.js";
import { continueRecordedEdit, narration } from "./next-live-studio.js";

// #1929: the Recording list in the real page, on really saved scripts and recordings.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Host = Awaited<ReturnType<typeof recordedScript>>;
const hosts = {} as Record<RecordedState, Host>;
let browser: Browser;
beforeAll(async () => {
  await Promise.all([
    ...(["unshot", "some", "done"] as const).map(async state => { hosts[state] = await recordedScript(state); }),
    // Grey text edges and no hinting, as the design's pictures were drawn.
    chromium.launch({ args: ["--disable-gpu", "--disable-lcd-text", "--force-color-profile=srgb", "--font-render-hinting=none"] })
      .then(launched => { browser = launched; }),
  ]);
});
afterAll(async () => { await browser?.close(); await Promise.all(Object.values(hosts).map(h => h.stop())); });

async function open(h: Host, { width = 1400, who = "owner", query = "&panel=recording", dated = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height: width === 1024 ? 768 : 1000 }, reducedMotion: "reduce", timezoneId: "America/New_York" });
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  if (dated) await page.clock.setFixedTime(new Date("2026-12-20T12:00:00Z"));
  await page.goto(h.origin + "/next/?project=" + h.projectId + query);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  return page;
}
const entries = (page: Page) => page.locator("[data-z75-entry]");
const pick = async (page: Page, filter: string, option: string) => {
  await page.locator(`[data-z75-filter="${filter}"]`).click();
  await page.locator(`[data-z75-option="${option}"]`).click();
};
/** Each entry as its lines read. */
const shown = (page: Page) => entries(page).evaluateAll(nodes => nodes.map(node => [...node.children].map(line => line.textContent).join(" / ")));

/** The rows of the panel that hold text or edges, as [first, last]. */
function lines(png: PNG, left: number, top: number, height: number): [number, number][] {
  const found: [number, number][] = [];
  const at = (x: number, y: number) => { const i = ((top + y) * png.width + left + x) * 4; return [png.data[i]!, png.data[i + 1]!, png.data[i + 2]!]; };
  for (let y = 0; y < height; y++) {
    const ground = at(26, y);
    let ink = false;
    for (let x = 27; x < 330 && !ink; x++) ink = at(x, y).some((value, i) => Math.abs(value - ground[i]!) > 40);
    if (!ink) continue;
    const last = found.at(-1);
    if (last && last[1] === y - 1) last[1] = y;
    else found.push([y, y]);
  }
  return found;
}

describe.each([1400, 1024])("the approved pictures at %i wide", width => {
  const panelTop = 104, height = 580;
  // The pictures came before the strip a Producer has above the script (#2046), which moves the panel down 33 px.
  async function openAsDrawn(h: Host) {
    const page = await open(h, { width });
    await page.locator("#next-script-lock").evaluate(strip => { strip.style.display = "none"; });
    return page;
  }
  async function compare(page: Page, picture: string) {
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await page.mouse.move(5, 5);
    const locked = PNG.sync.read(readFileSync(new URL(`../../../docs/prototypes/issue-1531/r6.3/assets/rs63/${picture}-${width}.png`, import.meta.url)));
    const app = PNG.sync.read(await page.screenshot());
    const panel = (await page.locator("#next-side-panel").boundingBox())!;
    expect(panel.width).toBe(340);
    // The pictures also draw a 30 px window bar, which the app leaves to the real window.
    const design = lines(locked, locked.width - 341, panelTop + 30, height), drawn = lines(app, Math.round(panel.x), panelTop, height);
    expect(drawn.length, JSON.stringify({ design, drawn })).toBe(design.length);
    // Every line of text and every edge, to one pixel.
    drawn.forEach(([from, to], i) => {
      expect(Math.abs(from - design[i]![0]), `${picture} line ${i}`).toBeLessThanOrEqual(1);
      expect(Math.abs(to - design[i]![1]), `${picture} line ${i}`).toBeLessThanOrEqual(1);
    });
  }

  it("F1 to F3: all passages, On camera with the first selected, and no matches", async () => {
    const page = await openAsDrawn(hosts.some);
    await entries(page).nth(10).waitFor();
    expect(await shown(page)).toEqual([
      "Rewritten· Voice only / “From the end of the pier, you can watch it slide past the pilings.” / Changed 9 Dec",
      "Rewritten· Voice only / “A ferry wake can push water into the housing for only a few seconds.” / Changed 10 Dec · original recording offline",
      "Presenter video needed· On camera / “and the buildup around the sensor opening sits just below it.” / Voice recorded · cutaway ends earlier",
      "Rewritten· On camera / “Across the channel, the keeper checks the same instrument against a third gauge.” / Changed 13 Dec",
      "Rewritten· Voice only / “For a moment, the two readings drift apart.” / Changed 13 Dec",
      "Rewritten· Voice only / “At first, the flow looks steady enough to account for the normal readings.” / Changed 11 Dec",
      expect.stringMatching(/^Not recorded· Voice only \/ “The first line shows the water level predicted.* … .*to the footage\.” \/ 5 sentences$/u),
      "Rewritten· Voice only / “In its first three months, the video attracted more than 50,000 views.” / Changed 12 Dec",
      "Not recorded· On camera / “We still need a closer view … stand-in without changing the surrounding narration.” / Added 2 Dec, after the shoot",
      "Not recorded· On camera / “The lesson is simple: before treating a number … look closely at how it was measured.” / No usable take",
      expect.stringMatching(/^Not recorded· Visual not chosen \/ “The final maintenance report .* … .*” \/ 5 sentences$/u),
    ]);
    await compare(page, "A1");

    await pick(page, "picture", "on_camera");
    await entries(page).first().click();
    expect(await page.locator(".z75-count").innerText()).toBe("4 of 11");
    expect(await page.locator(".z75-title").allInnerTexts()).toEqual(["WHY THE SIGNAL CHANGES\n2", "FOLLOWING THE EVIDENCE\n1", "CLOSING THE LOOP\n1"]);
    await compare(page, "A2");
    // Its row is at the top of the script, and only the words with no video are marked.
    const row = (await page.locator("#z20-script [data-rowband='00000000-0000-4000-8000-000000000006']").boundingBox())!;
    expect(Math.abs(row.y - panelTop - 22)).toBeLessThanOrEqual(1);
    const words = await page.evaluate(() => [...document.querySelectorAll(".z75-words > span")].map(node => {
      const { left, right, top, bottom } = node.getBoundingClientRect(), y = (top + bottom) / 2;
      const at = (x: number) => { const caret = document.caretPositionFromPoint(x, y)!; return caret.offsetNode.textContent!.slice(caret.offset); };
      return [at(left + 4).trim().split(" ")[0], right > left && bottom > top];
    }));
    expect(words[0]).toEqual(["and", true]);
    expect(words.every(([, drawn]) => drawn)).toBe(true);

    // Filtering the selected entry away takes its mark out of the script too.
    await pick(page, "picture", "undecided");
    await pick(page, "needs", "changed");
    expect(await page.locator(".z75-list").innerText()).toBe("No passages match these filters");
    await compare(page, "none");
    await page.context().close();
  });

  it("F4 and F5: everything recorded, and before the first shoot", async () => {
    const [done, unshot] = await Promise.all([openAsDrawn(hosts.done), openAsDrawn(hosts.unshot)]);
    await done.getByText("Everything is recorded").waitFor();
    expect(await done.locator(".z75-filters").isVisible()).toBe(false);
    await compare(done, "done");
    await entries(unshot).nth(17).waitFor();
    expect((await shown(unshot)).slice(0, 7).map(text => text.split(" / ")[1])).toEqual([
      "“Today we're at the mouth of Harbor Lights … pattern becomes much easier to understand.”",
      "“The tide has just turned, and the water … instrument is recording that change faithfully.”",
      "“Down at the piling, the sensor housing sits directly … back into the pattern we expect.”",
      "“From here, you can see how close the housing sits … not a sudden change in the harbor.”",
      "“Across the channel, the keeper checks the same … both readings begin to agree again.”",
      "“From the western pier, the first camera watches … same event moving through the harbor.”",
      "“The camera holds on the narrow opening where water enters … sudden change in the data.”",
    ]);
    await compare(unshot, "unshot");
    await Promise.all([done.context().close(), unshot.context().close()]);
  });
});

it("works from the keyboard, and says the counts, filters and entries", async () => {
  const page = await open(hosts.some, { query: "" });
  const tab = page.getByRole("button", { name: "Recording, 11 passages to record. Opens the recording list in the sidebar." });
  await tab.focus();
  await page.keyboard.press("Enter");
  await entries(page).nth(10).waitFor();
  await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute("data-rec-btn"))).toBe(true);
  expect(await page.locator("[data-rec-btn]").getAttribute("aria-pressed")).toBe("true");
  expect(await page.getByRole("heading", { name: "Why the Signal Changes, 6 passages" }).count()).toBe(1);
  expect(await page.getByRole("region", { name: "Closing the Loop, 2 passages" }).getByRole("button").count()).toBe(2);
  expect(await page.getByRole("button", { name: /^Rewritten · Voice only .*past the pilings.* Changed 9 Dec$/u }).count()).toBe(1);

  // One tab stop for the whole list; arrows, Home and End move in it.
  expect(await page.locator('[data-z75-entry][tabindex="0"]').count()).toBe(1);
  await entries(page).first().focus();
  const at = () => page.evaluate(() => [...document.querySelectorAll("[data-z75-entry]")].indexOf(document.activeElement!));
  for (const [key, index] of [["ArrowDown", 1], ["End", 10], ["ArrowDown", 10], ["ArrowUp", 9], ["Home", 0], ["ArrowDown", 1]] as const) {
    await page.keyboard.press(key);
    expect(await at(), key).toBe(index);
  }
  await page.keyboard.press("Enter");
  expect(await entries(page).nth(1).getAttribute("aria-current")).toBe("true");
  expect(await page.locator('[aria-current="true"][data-z75-entry]').count()).toBe(1);
  // It does not open or grow, and the reader stays in the list.
  expect(await at()).toBe(1);

  await page.locator('[data-z75-filter="needs"]').focus();
  await page.keyboard.press("ArrowDown");
  expect(await page.getByRole("menu", { name: "Needs" }).getByRole("menuitemradio").allInnerTexts())
    .toEqual(["Any need", "Rewritten", "Not recorded", "Presenter video needed"]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  expect(await page.getByRole("button", { name: "Needs: Rewritten" }).evaluate(node => node === document.activeElement)).toBe(true);
  expect(await page.locator(".z75-recording [role=status]").innerText()).toBe("6 of 11 passages");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  expect(await page.getByRole("menu").count()).toBe(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  expect(await entries(page).count()).toBe(11);
  expect(await page.locator(".z75-recording [role=status]").innerText()).toBe("11 passages");
  await page.getByRole("button", { name: "Close the sidebar." }).click();
  await page.waitForURL(/panel=closed/u);
  await page.context().close();
});

it("a Viewer sees the same list", async () => {
  const [viewer, owner] = await Promise.all([open(hosts.some, { who: "viewer" }), open(hosts.some)]);
  await Promise.all([viewer, owner].map(page => entries(page).nth(10).waitFor()));
  expect(await shown(viewer)).toEqual(await shown(owner));
  expect(await viewer.locator("[data-rec-btn]").getAttribute("aria-pressed")).toBe("true");
  expect(await viewer.locator("[data-foot-btn]").getAttribute("aria-pressed")).toBe("false");
  // Comments opens from here as it does from the Library.
  await viewer.locator("[data-cmt-view-btn]").click();
  await viewer.waitForURL(/panel=comments/u, { timeout: 10_000 });
  await Promise.all([viewer, owner].map(page => page.context().close()));
});

it("follows an edit once it is saved, and keeps the reader's filter, selection and place", async () => {
  const h = await recordedScript("some");
  try {
    const page = await open(h);
    await entries(page).nth(10).waitFor();
    await pick(page, "needs", "changed");
    await entries(page).nth(3).click();
    const { document: script } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const row = script.activeDraft.blocks.find((block): block is NarrationBlockV2 => block.type === "narration" && block.text.startsWith("Three stations"))!;
    const prose = page.locator(`[data-prose="${row.id}"]`);
    await prose.scrollIntoViewIfNeeded();
    // A word inside a recorded sentence.
    await prose.evaluate(node => {
      (node as HTMLElement).focus();
      const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let last = text.nextNode()!;
      let offset = "Three stations".length;
      while (offset > last.textContent!.length) { offset -= last.textContent!.length; last = text.nextNode()!; }
      document.getSelection()!.setPosition(last, offset);
    });
    await page.keyboard.type(" quietly");
    await continueRecordedEdit(page);
    await expect.poll(() => page.locator("[data-rec-btn]").innerText(), { timeout: 10_000 }).toMatch(/12/u);
    expect(await page.locator(".z75-count").innerText()).toBe("7 of 12");
    expect((await shown(page)).at(-1)).toMatch(/“Three stations quietly recorded the tide during the same hour\.”/u);
    expect(await page.locator('[aria-current="true"][data-z75-entry]').innerText()).toMatch(/drift apart/u);
    expect(await prose.evaluate(node => node === document.activeElement)).toBe(true);
    await page.context().close();
  } finally { await h.stop(); }
});

it("marks the right words with small text, and stops asking when it is refused", async () => {
  const page = await open(hosts.some, { query: "&panel=recording&text=small" });
  await page.locator('[data-z75-kind="video_missing"]').click();
  const [first, last] = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll(".z75-words > span")].map(node => node.getBoundingClientRect());
    const at = (x: number, y: number) => { const caret = document.caretPositionFromPoint(x, y)!; return [caret.offsetNode.textContent!, caret.offset] as const; };
    const from = at(boxes[0]!.left + 3, (boxes[0]!.top + boxes[0]!.bottom) / 2), to = at(boxes.at(-1)!.right - 3, (boxes.at(-1)!.top + boxes.at(-1)!.bottom) / 2);
    return [from[0].slice(from[1]).trim(), to[0].slice(0, to[1]).trim()];
  });
  expect(first).toMatch(/^and/u);
  expect(last).toMatch(/below it\.?$/u);

  let asked = 0;
  await page.route("**/presenter-recordings/status", route => { asked += 1; return route.fulfill({ status: 403, body: "{}" }); });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(() => asked).toBe(1);
  // What it last read stays on the page.
  expect(await entries(page).count()).toBe(11);
  await page.context().close();
});

it("in Sorting it finds the row in the Sorting list, and resizing keeps the reader's place", async () => {
  const sorting = await open(hosts.unshot, { query: "&panel=recording&z56-state=sorting" });
  await entries(sorting).nth(15).click();
  const row = sorting.locator('[data-orow="00000000-0000-4000-8000-000000000018"]').first();
  await row.waitFor();
  const seen = () => row.evaluate(node => { const { top, bottom } = node.getBoundingClientRect(); return top > 100 && bottom < innerHeight; });
  await expect.poll(seen).toBe(true);
  await entries(sorting).nth(15).click();
  await expect.poll(seen).toBe(true);

  const page = await open(hosts.unshot);
  await entries(page).nth(12).focus();
  const list = page.locator("[data-z75-list]"), before = await list.evaluate(node => node.scrollTop);
  expect(before).toBeGreaterThan(100);
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll("[data-z75-entry]")].indexOf(document.activeElement!))).toBe(12);
  expect(await list.evaluate(node => node.scrollTop)).toBe(before);
  await Promise.all([sorting, page].map(one => one.context().close()));
});

it("a first read that fails says so, and Try again keeps the keyboard's place until it works", async () => {
  const page = await open(hosts.some, { query: "" });
  let works = false;
  await page.route("**/presenter-recordings/status", route => works ? route.continue() : route.fulfill({ status: 503, body: "{}" }));
  await page.goto(page.url() + "&panel=recording");
  const again = page.getByRole("button", { name: "Try again" });
  await again.focus();
  const failed = page.waitForResponse(reply => reply.url().endsWith("/status"));
  await page.keyboard.press("Enter");
  await failed;
  await expect.poll(() => again.evaluate(node => node === document.activeElement)).toBe(true);
  expect(await page.locator(".z75-list").innerText()).toMatch(/^Couldn’t load what still needs recording\./u);
  works = true;
  await page.keyboard.press("Enter");
  await entries(page).nth(10).waitFor();
  await page.context().close();
});

it("a first read that fails while another tab is open is asked again by itself", async () => {
  const page = await open(hosts.some, { query: "&panel=library", dated: false });
  let failures = 0;
  await page.route("**/presenter-recordings/status", route => failures ? route.continue() : (failures += 1, route.fulfill({ status: 503, body: "{}" })));
  await page.reload();
  await expect.poll(() => page.locator("[data-rec-btn]").innerText(), { timeout: 10_000 }).toMatch(/11/u);
  expect(failures).toBe(1);
  await page.context().close();
});

it.each([1400, 1024])("every filter menu is whole at %i wide, also with the longest names chosen", async width => {
  const page = await open(hosts.some, { width });
  await entries(page).nth(10).waitFor();
  const inside = async (filter: string) => {
    await page.locator(`[data-z75-filter="${filter}"]`).click();
    const edges = await page.evaluate(() => {
      const menu = document.querySelector(".z75-menu")!.getBoundingClientRect(), panel = document.querySelector(".z75-recording")!.getBoundingClientRect();
      return { left: menu.left - panel.left, right: panel.right - menu.right };
    });
    await page.keyboard.press("Escape");
    expect(Math.min(edges.left, edges.right), filter + JSON.stringify(edges)).toBeGreaterThanOrEqual(-0.5);
  };
  for (const filter of ["picture", "needs", "more"]) await inside(filter);
  await pick(page, "picture", "undecided");
  await pick(page, "needs", "video_missing");
  await pick(page, "more", "offline");
  for (const filter of ["picture", "needs", "more"]) await inside(filter);
  await page.context().close();
});

it("the page's saved project can be copied, and Recording offline is offered only where it can be answered", async () => {
  const options = async (page: Page) => {
    await entries(page).first().waitFor();
    await page.locator('[data-z75-filter="more"]').click();
    return page.locator(".z75-menu [data-z75-option]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-z75-option")));
  };
  const [some, unshot] = await Promise.all([open(hosts.some), open(hosts.unshot)]);
  expect(await options(some)).toEqual(["any", "pickup", "takes", "offline"]);
  // Nothing was recorded, so nothing can be offline.
  expect(await options(unshot)).toEqual(["any", "pickup", "takes"]);
  for (const page of [some, unshot]) {
    // As text, because Vitest rewrites import() in a function sent to the page.
    expect(await page.evaluate('import("/next/app.js").then(app => structuredClone(app.currentProject()).project.projectId)')).toMatch(/^[0-9a-f-]{36}$/u);
    await page.context().close();
  }
});

it("a list of 100 entries stays quick to scroll and filter", async () => {
  const h = await recordedScript("unshot");
  try {
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const sentence = "This passage is long enough to be shortened, so its first and last words are what the list has to find.";
    await h.save({ ...saved.document, rowAudioSpans: [], activeDraft: { ...saved.document.activeDraft,
      blocks: Array.from({ length: 100 }, (_, index) => narration(`Row ${index + 1}. ${sentence} ${sentence}`)) } });
    // A fixed clock would also stop the one this measures with.
    const page = await open(h, { dated: false });
    await entries(page).nth(99).waitFor();
    const times = await page.evaluate(async () => {
      const frame = () => new Promise(done => requestAnimationFrame(done));
      const timed = async (work: () => void) => { const start = performance.now(); work(); document.body.getBoundingClientRect(); const spent = performance.now() - start; await frame(); return spent; };
      const list = document.querySelector("[data-z75-list]")!, option = async (filter: string, value: string) => {
        document.querySelector<HTMLElement>(`[data-z75-filter="${filter}"]`)!.click();
        return await timed(() => document.querySelector<HTMLElement>(`[data-z75-option="${value}"]`)!.click());
      };
      const scrolls: number[] = [];
      for (let top = 0; top < list.scrollHeight; top += 400) scrolls.push(await timed(() => { list.scrollTop = top; }));
      return { filter: [await option("picture", "voice_only"), await option("picture", "on_camera"), await option("picture", "any")], scroll: Math.max(...scrolls) };
    });
    expect(await entries(page).count()).toBe(100);
    // About 70 ms here. It took 550 ms when each change to the list restyled and laid out the whole script.
    expect(Math.max(...times.filter), JSON.stringify(times)).toBeLessThan(250);
    expect(times.scroll, JSON.stringify(times)).toBeLessThan(50);
    await entries(page).last().click();
    expect(await page.locator("#z20-script [data-rowband]").last().isVisible()).toBe(true);
    await page.context().close();
  } finally { await h.stop(); }
});
