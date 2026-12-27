// Looking at a review without changing it (#138, #128): which words a visual covers, the panel and footer while
// scrolling, the same rows in both reviews, and the results of an update that left out a newer script version.
import { chromium, type Browser, type Page } from "playwright";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { id } from "./review-pilot/harbor.js";
import { notIncluded } from "./review-pilot/r14.js";
import { startReviewPilot } from "./review-pilot/server.js";

let browser: Browser, server: Server, origin: string;
beforeAll(async () => {
  ({ origin, server } = await startReviewPilot());
  browser = await chromium.launch(process.platform === "darwin" ? { channel: "chrome" } : {});
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

const sizes = { "1280": [1280, 800], "1024": [1024, 768] } as const;
async function open(example: string, direction = "inbound", state = "", size: keyof typeof sizes = "1280"): Promise<Page> {
  const [width, height] = sizes[size];
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(20_000);
  await page.goto(`${origin}/?${new URLSearchParams({ example, direction, ...(state ? { state } : {}) }).toString()}`);
  await page.locator('#next-frame[data-state="ready"], body[data-failed]').first().waitFor();
  expect(await page.evaluate(() => document.body.dataset.failed ?? "")).toBe("");
  return page;
}
// The words lit now, by kind: { "review-dashed": "I'm Wren … doing." }. Each unbroken run of words is one entry.
const lit = (page: Page) => page.evaluate(() => Object.fromEntries([...(CSS.highlights as unknown as Map<string, Set<Range>>)].filter(([name, ranges]) => name.startsWith("review-") && ranges.size)
  .map(([name, ranges]) => [name, [...ranges].map(range => range.toString()).join("").trim().replace(/\s+/gu, " ").replace(/^(\S+ \S+).* (\S+)$/u, "$1 … $2")])));
const card = (page: Page, slot: number) => page.locator(`[data-next-card-slot="${id(slot)}"][data-slot]`).first();

describe("the words a visual covers", () => {
  it.concurrent.each(["1280", "1024"] as const)("light up on pointing at or tabbing to it, and never otherwise, at %s", async size => {
    const page = await open("C09", "inbound", "", size), before = await page.locator("#review-stage").innerHTML();
    expect(await lit(page)).toEqual({});
    // r5's first clip plays either side of the new cutaway, so two runs of words light up.
    const first = page.locator('#review-stage [data-next-card-slot][data-slot]').first();
    await first.hover();
    const hovered = await lit(page);
    expect(Object.keys(hovered)).toEqual(["review-clip"]);
    expect(hovered["review-clip"]).toMatch(/^Down at … /u);
    await page.keyboard.press("Escape"); // Also while focus is somewhere else.
    expect(await lit(page)).toEqual({});
    await page.mouse.move(2, 2);
    expect(await lit(page)).toEqual({});
    await page.getByRole("button", { name: "↑ Show row before" }).focus();
    await page.keyboard.press("Tab");
    expect(await lit(page)).toEqual(hovered); // The keyboard shows what the pointer shows.
    await page.keyboard.press("Escape");
    expect(await lit(page)).toEqual({});
    expect(await first.evaluate(node => node === document.activeElement)).toBe(true); // Escape leaves focus where it was.
    await page.keyboard.press("Tab");
    expect(await lit(page)).not.toEqual({});
    await page.getByRole("button", { name: "Defer" }).focus();
    expect(await lit(page)).toEqual({});
    expect(await page.locator("#review-stage").innerHTML()).toBe(before); // Looking changes nothing on the page.
    await page.close();
  }, 60_000);

  it.concurrent("are underlined with dashes for a transparent Graphic and a solid line for a full-frame one, never both", async () => {
    let page = await open("C10");
    await card(page, 9022).hover();
    expect(await lit(page)).toEqual({ "review-dashed-new": "I'm Wren … doing." });
    await page.mouse.move(2, 2);
    await page.locator(`[data-z34-cap="${id(9022)}"]`).first().hover(); // Its bracket does the same as its card.
    expect(await lit(page)).toEqual({ "review-dashed-new": "I'm Wren … doing." });
    await page.close();
    page = await open("C17a");
    await card(page, 152).hover();
    expect(await lit(page)).toEqual({ "review-solid": "The signal … not." });
    await card(page, 151).hover();
    expect(Object.keys(await lit(page))).toEqual(["review-dashed"]);
    const styles = await page.evaluate(() => ["review-dashed", "review-solid", "review-dotted"].map(name => getComputedStyle(document.querySelector("#review-stage [data-prose]")!, `::highlight(${name})`).textDecorationStyle));
    expect(styles).toEqual(["dashed", "solid", "dotted"]);
    await page.close();
  }, 60_000);

  it.concurrent("leave out words the change struck through", async () => {
    const page = await open("C02");
    await card(page, 82).hover();
    const words = await page.evaluate(() => [...(CSS.highlights as unknown as Map<string, Set<Range>>).get("review-clip")!].map(range => range.toString()).join(""));
    expect(words).toContain("the top of the probe disappears");
    expect(words).not.toContain("beneath the surface");
    await page.close();
  }, 60_000);

  it.concurrent("are dotted for music, across every row it covers", async () => {
    const page = await open("C15a");
    await page.locator(`[data-z23-face="${id(2001)}"] > *`).first().hover();
    expect(await lit(page)).toEqual({ "review-dotted": "From the … footage." });
    await page.close();
  }, 60_000);

  it.concurrent("light up in each change of a combined review, one at a time", async () => {
    const page = await open("CR-I");
    const pick = async (index: number, slot: number) => { await page.locator(".review-change").nth(index).locator(`[data-next-card-slot="${id(slot)}"][data-slot]`).first().hover(); return lit(page); };
    expect(Object.keys(await pick(2, 31))).toEqual(["review-clip-new"]);
    expect(Object.keys(await pick(3, 151))).toEqual(["review-dashed"]);
    await page.close();
  }, 60_000);

  it.concurrent("never come with the script page's \"Not available yet\"", async () => {
    for (const example of ["C10", "C12", "C15a", "C16", "C14", "I03", "C04"]) {
      const page = await open(example);
      // Rows folded away only hold music in place.
      for (const mark of await page.locator("#review-stage [data-z20-block]:not([data-review-folded]) :is([data-slot][tabindex], [data-z23-face] > *)").all()) {
        if (await mark.evaluate(node => node.getRootNode() !== document)) continue; // A removed card's sealed copy can't be pointed at.
        await mark.hover();
        expect(await mark.evaluate(node => ["::after", "::before"].map(part => getComputedStyle(node, part)).filter(style => /not available/iu.test(style.content) && style.display !== "none").length), example).toBe(0);
      }
      expect(await page.locator("#review-stage :is([data-slot][tabindex], [data-z23-face] > *)").count()).toBeGreaterThan(0);
      await page.close();
    }
  }, 60_000);

  it.concurrent("go back to the focused visual when the pointer leaves another change", async () => {
    const page = await open("CR-I"), at = (index: number, slot: number) => page.locator(".review-change").nth(index).locator(`[data-next-card-slot="${id(slot)}"][data-slot]`).first();
    await at(3, 151).focus();
    const focused = await lit(page);
    expect(Object.keys(focused)).toEqual(["review-dashed"]);
    await at(2, 31).hover();
    expect(Object.keys(await lit(page))).toEqual(["review-clip-new"]); // Only one visual at a time.
    await at(3, 152).hover();
    expect(Object.keys(await lit(page))).toEqual(["review-solid"]);
    await page.mouse.move(2, 2);
    expect(await lit(page)).toEqual(focused);
    await page.close();
  }, 60_000);

  it.concurrent("stop being lit when the other side is shown", async () => {
    const page = await open("C08");
    await card(page, 31).hover();
    expect(Object.keys(await lit(page))).toEqual(["review-clip-new"]);
    await page.getByRole("tab", { name: "SCRIPT" }).focus();
    await page.keyboard.press("ArrowRight");
    await page.evaluate(() => (window as unknown as { review: { settled(): Promise<void> } }).review.settled());
    expect(await page.evaluate(() => [...(CSS.highlights as unknown as Map<string, Set<Range>>).values()].flatMap(ranges => [...ranges]).filter(range => !range.startContainer.isConnected).length)).toBe(0);
    await page.close();
  }, 60_000);
});

describe("the frame around the rows", () => {
  it.concurrent.each(["1280", "1024"] as const)("keeps the panel and footer in view through the whole scroll, at %s", async size => {
    for (const [example, direction] of [["C05", "inbound"], ["C12", "outbound"], ["CR-I", "inbound"], ["CR-O", "outbound"], ["T5", "outbound"]] as const) {
      const page = await open(example, direction, "", size);
      const seen = await page.evaluate(() => {
        const scroller = document.querySelector(".review-scroller")!, footer = document.querySelector(".review-footer")!, view = scroller.getBoundingClientRect();
        const bad: string[] = [], end = scroller.scrollHeight - scroller.clientHeight;
        for (let step = 0; step <= 10; step++) {
          scroller.scrollTop = end * step / 10;
          const bar = footer.getBoundingClientRect(), buttons = [...footer.querySelectorAll("button")].filter(node => node.getClientRects().length && !node.closest("[hidden]"));
          if (bar.top < view.bottom - 1 || bar.bottom > innerHeight + 1) bad.push(`footer ${step}`);
          if (buttons.some(node => { const box = node.getBoundingClientRect(); return !node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)); })) bad.push(`button ${step}`);
          // The panel starts below its section's separator, sticks at the viewport,
          // and leaves when its own rows can no longer contain it.
          for (const change of document.querySelectorAll(".review-change:not([data-review-plain])")) {
            const rows = change.getBoundingClientRect(), rail = change.querySelector(".review-rail")!.getBoundingClientRect();
            const start = rows.top + parseFloat(getComputedStyle(change).borderTopWidth);
            const expected = Math.max(start, Math.min(view.top, rows.bottom - rail.height));
            if (Math.abs(rail.top - expected) > 1) bad.push(`panel ${step}: ${change.getAttribute("aria-label")}`);
          }
        }
        return { bad, scrolls: end > 0 };
      });
      expect(seen, example).toEqual({ bad: [], scrolls: true });
      await page.close();
    }
  }, 90_000);

  // One example of each kind of change: added, removed, moved, replaced, Graphic, joined, music, retimed, transition.
  it.concurrent.each(["1280", "1024"] as const)("puts every row, card and mark in the same place in both reviews, at %s", async size => {
    for (const example of ["C04", "C05", "C07", "C08", "C10", "C12", "C15c", "C18", "T2", "T5"]) {
      const places: string[] = [];
      for (const direction of ["inbound", "outbound"]) {
        const page = await open(example, direction, "", size);
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        places.push(await page.evaluate(() => { const stage = document.querySelector(".review-stage")!.getBoundingClientRect();
          return [...document.querySelectorAll("#review-stage #z20-script *")].map(node => { const box = node.getBoundingClientRect();
            return [node.localName, ...[box.left - stage.left, box.top - stage.top, box.width, box.height].map(Math.round)].join(" "); }).join("\n"); }));
        await page.close();
      }
      expect(places[0] === places[1], example).toBe(true);
    }
  }, 120_000);
});

describe("what each review offers", () => {
  it.concurrent("shows SCRIPT and RESOLVE only, and keeps the other review's controls out", async () => {
    for (const [example, direction, order, changes] of [["C17a", "outbound", ["SCRIPT", "RESOLVE"], 1], ["CR-O", "outbound", ["SCRIPT", "RESOLVE"], 10], ["C17a", "inbound", ["RESOLVE", "SCRIPT"], 1], ["CR-I", "inbound", ["RESOLVE", "SCRIPT"], 11]] as const) {
      const page = await open(example, direction);
      expect(await page.getByRole("tab").allInnerTexts()).toEqual(Array.from({ length: changes }, () => order).flat());
      const outcomes = await page.getByRole("button", { name: /^(Accept Resolve|Keep current script|Combine both changes|Defer|Reconcile script)$/u }).count();
      const includes = await page.getByRole("checkbox").count() + await page.getByRole("button", { name: /^(Update timeline|Select all safe|Clear all)$/u }).count();
      expect(direction === "outbound" ? [outcomes, includes > 0] : [outcomes > 0, includes], `${example} ${direction}`).toEqual(direction === "outbound" ? [0, true] : [true, 0]);
      await page.close();
    }
  }, 60_000);
});

describe("an update that left out a newer script version (O03)", () => {
  it.concurrent.each([["Built", 0], ["Rendered", 1]] as const)("%s: says so in r14's words", async (state, index) => {
    for (const size of ["1280", "1024"] as const) {
      const page = await open("O03", "outbound", state, size);
      expect(await page.locator(".review-status").innerText()).toContain("Verified in v4");
      expect(await page.locator("#review-after").innerText()).toBe(notIncluded[index]);
      expect(await page.locator("#review-totals strong").innerText()).toBe("v4 verified · 1 update");
      expect(await page.locator(".review-scroller").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.close();
    }
  }, 60_000);
});
