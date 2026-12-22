import { chromium, type Browser, type Page } from "playwright";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { id } from "./review-pilot/harbor.js";
import { startReviewPilot } from "./review-pilot/server.js";

let browser: Browser, server: Server, origin: string;
beforeAll(async () => {
  ({ origin, server } = await startReviewPilot());
  browser = await chromium.launch(process.platform === "darwin" ? { channel: "chrome" } : {});
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

const sizes = { "1280": [1280, 800], "1024": [1024, 768] } as const;
async function open(example: string, direction: string, size: keyof typeof sizes = "1280"): Promise<Page> {
  const [width, height] = sizes[size];
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(15_000);
  await page.goto(`${origin}/?example=${example}&direction=${direction}`);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  return page;
}
const settled = (page: Page) => page.evaluate(() => (window as unknown as { review: { settled(): Promise<void> } }).review.settled());
const view = async (page: Page, surface: string) => { await page.getByRole("tab", { name: surface }).click(); await settled(page); };
// What the stage shows from top to bottom. Rows at the old place are listed inside brackets.
const order = (page: Page) => page.evaluate(() => {
  const row = (node: Element) => Number(node.getAttribute("data-z20-block")?.slice(-4));
  return [...document.querySelector("#review-stage #z20-script")!.children].flatMap((node): (string | number | number[])[] => {
    if (node.hasAttribute("data-review-folded")) return node.getBoundingClientRect().height ? ["fold is showing"] : [];
    if (node.matches(".review-band-header")) return [(node as HTMLElement).innerText.split("\n")[0]!.toUpperCase()];
    if (!node.matches(".review-old-place")) return [row(node)];
    const old = node.querySelector(".review-old-rows")!;
    return [node.querySelector<HTMLElement>(".review-band-header span")!.innerText.toUpperCase(),
      [...old.shadowRoot!.querySelectorAll("[data-rowband]")].map(row)];
  });
});
const marks = (page: Page) => page.locator("[data-review-mark]").evaluateAll(nodes =>
  nodes.map(node => node.getAttribute("data-review-mark")).sort());

const examples = {
  C07: { newer: [4, "MOVED FROM HERE", [5], 6, 7, "MOVED HERE", 5, 8], older: [4, 5, 6, 7, 8], marks: ["edge", "edge", "time", "time"] },
  C05: { newer: [3001, 10, "REMOVED · 3 ROWS", [11, 12, 13], 14], older: [3001, 10, 11, 12, 13, 14], marks: [] },
};
const directions = [["inbound", "RESOLVE", "SCRIPT"], ["outbound", "SCRIPT", "RESOLVE"]] as const;
const cases = Object.keys(examples).flatMap(example => directions.map(item => [example as keyof typeof examples, ...item] as const));

describe("review of moved and removed rows on the live script rows", () => {
  it.each(cases)("%s %s shows both places on the newer side only, at both sizes", async (example, direction, newer, older) => {
    const expected = examples[example];
    for (const size of ["1280", "1024"] as const) {
      const page = await open(example, direction, size);
      expect(await order(page)).toEqual(expected.newer);
      expect(await marks(page)).toEqual(expected.marks);
      await view(page, older);
      expect(await order(page)).toEqual(expected.older);
      expect(await marks(page)).toEqual([]);
      expect(await page.locator("#review-stage [data-review-moved]").count()).toBe(0);
      await view(page, newer);
      expect(await order(page)).toEqual(expected.newer);
      expect(await page.locator(".review-scroller").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.close();
    }
  }, 60_000);

  it.each([["C07", [5]], ["C05", [11, 12, 13]]] as const)("%s draws the old place exactly as the script page draws those rows", async (example, rows) => {
    for (const size of ["1280", "1024"] as const) {
      const page = await open(example, "inbound", size);
      const measure = (old: boolean) => page.evaluate(({ ids, old }) => {
        const root: ParentNode = old ? document.querySelector(".review-old-rows")!.shadowRoot! : document.querySelector("#review-stage")!;
        return ids.map(rowId => {
          const band = root.querySelector(`[data-rowband="${rowId}"]`)!, box = band.getBoundingClientRect();
          return [...band.querySelectorAll("*")].map(node => {
            const at = node.getBoundingClientRect(), style = getComputedStyle(node);
            return [node.localName, ...[at.left - box.left, at.top - box.top, at.width, at.height].map(Math.round), style.color, style.backgroundColor, style.font].join(" ");
          });
        });
      }, { ids: rows.map(id), old });
      await expect.poll(async () => {
        const old = await measure(true);
        await view(page, "SCRIPT");
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        const same = JSON.stringify(old) === JSON.stringify(await measure(false));
        await view(page, "RESOLVE");
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        return same;
      }).toBe(true);
      await page.close();
    }
  }, 60_000);

  it("marks the moved row's new cut point at its new place, by saved identity", async () => {
    const page = await open("C07", "inbound");
    const marked = await page.locator("#review-stage [data-review-mark]").evaluateAll(nodes => nodes.map(node => [
      node.closest("[data-rowband]")!.getAttribute("data-rowband"), node.closest("[data-review-moved]") !== null,
      node.getAttribute("data-z22-slot") ?? node.closest("[data-z31-placement]")!.getAttribute("data-z31-placement"),
      node.getAttribute("data-z22-cap") ?? "time"].join(" ")));
    expect(marked.sort()).toEqual([[51, "end"], [51, "time"], [52, "start"], [52, "time"]]
      .map(([slot, part]) => `${id(5)} true ${id(slot as number)} ${part}`).sort());
    await page.close();
  });

  it("repeats no element id, offers no editing, and keeps the old place out of reach", async () => {
    for (const example of ["C07", "C05"]) {
      const page = await open(example, "outbound");
      const result = await page.evaluate(() => {
        const repeated = (root: ParentNode) => { const ids = [...root.querySelectorAll("[id]")].map(node => node.id);
          return ids.filter((value, index) => ids.indexOf(value) !== index); };
        const old = document.querySelector<HTMLElement>(".review-old-rows")!;
        return { ids: [...repeated(document), ...repeated(old.shadowRoot!)], inert: old.inert };
      });
      expect(result).toEqual({ ids: [], inert: true });
      const editing = '[contenteditable="true"], [draggable="true"], [data-rowmenu], [data-vmore], [data-secmore], [data-addvisual], [data-cmt-addrow]';
      expect(await page.locator("#review-stage").locator(editing).count()).toBe(0);
      expect(await page.getByRole("button", { name: /Show row/u }).count()).toBe(0);
      await page.close();
    }
  }, 30_000);

  it("says what each answer does, as r14 words it", async () => {
    let page = await open("C07", "outbound");
    expect(await page.locator(".review-line").allInnerTexts()).toEqual(["Same section · two rows apart · one move", "Row updated · 2 edits"]);
    await page.close();
    page = await open("C07", "inbound");
    expect(await page.locator(".review-line").allInnerTexts()).toEqual(["Same section · two rows apart · one move"]);
    expect(await page.getByRole("group", { name: /^Choose outcome/u }).getByRole("button").allInnerTexts()).toEqual(["Accept Resolve", "Keep current script", "Defer"]);
    await page.close();
    page = await open("C05", "inbound");
    await page.getByRole("button", { name: "Accept Resolve" }).click();
    expect(await page.locator(".review-status").innerText()).toContain("Script removes these 3 verified rows on Reconcile.");
    await page.close();
    page = await open("C05", "outbound");
    await page.getByRole("checkbox").uncheck();
    await settled(page);
    expect(await page.locator("#review-after span").allInnerTexts()).toEqual(["Kept — skipped.", "Resolve keeps current. Difference stays outstanding."]);
    expect(await order(page)).toEqual(examples.C05.older);
    await page.close();
  }, 30_000);

  it("redraws both places when the window crosses the compact width", async () => {
    const page = await open("C07", "inbound");
    await page.setViewportSize({ width: 1024, height: 768 });
    const variants = () => page.locator("[data-rowband]").evaluateAll(nodes => [...new Set(nodes.map(node => node.getAttribute("data-df-variant")))]);
    await expect.poll(variants).toEqual(["1024x768"]);
    expect(await order(page)).toEqual(examples.C07.newer);
    await page.close();
  });

  it("refuses a change it cannot mark, and leaves nothing behind when a target is missing", async () => {
    const page = await open("C07", "inbound");
    const result = await page.evaluate(async () => {
      type Block = { id: string; text?: string };
      type Doc = { activeDraft: { blocks: Block[] } };
      const { reviewChange, mountMarks } = (window as unknown as { review: { marks: {
        reviewChange: (a: Doc, b: Doc) => { marks: { edges: { slotId: string }[] }[] };
        mountMarks: (root: Element, marks: unknown[]) => () => void } } }).review.marks;
      const { older, newer } = await (await fetch("/C07.json")).json() as { older: Doc; newer: Doc };
      const refused = (change: (blocks: Block[]) => Block[]) => {
        const next = structuredClone(older);
        next.activeDraft.blocks = change(next.activeDraft.blocks);
        try { reviewChange(older, next); return "accepted"; } catch (error) { return (error as Error).message.split(":")[0]; }
      };
      const root = document.querySelector<HTMLElement>("#review-stage #z20-script")!, before = root.outerHTML;
      const marks = structuredClone(reviewChange(older, newer).marks);
      marks[0]!.edges.at(-1)!.slotId = "gone";
      let missing = "drawn";
      const clean = root.cloneNode(true) as HTMLElement;
      for (const node of clean.querySelectorAll("[data-review-mark]")) node.removeAttribute("data-review-mark");
      const start = clean.outerHTML;
      try { mountMarks(clean, marks); } catch (error) { missing = (error as Error).message.split(":")[0]!; }
      return { swap: refused(([a, b, ...rest]) => [b!, a!, ...rest]), split: refused(blocks => blocks.filter((_, i) => i !== 0 && i !== 2)),
        added: refused(blocks => [{ ...blocks[0]!, id: "new" }, ...blocks, { ...blocks[0]!, id: "newer" }]),
        words: refused(blocks => blocks.map((row, i) => i === 1 ? { ...row, text: "Different" } : row)),
        missing, untouched: clean.outerHTML === start && root.outerHTML === before };
    });
    const structure = "This kind of row change is not built yet";
    expect(result).toEqual({ swap: structure, split: structure, added: structure, words: "A change in this row is not built yet",
      missing: "Review mark target missing or repeated", untouched: true });
    await page.close();
  }, 30_000);
});
