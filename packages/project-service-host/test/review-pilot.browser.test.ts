import { chromium, type Browser, type Page } from "playwright";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SLOTS } from "./review-pilot/c09.js";
import { startReviewPilot } from "./review-pilot/server.js";

let browser: Browser, server: Server, origin: string;
beforeAll(async () => {
  ({ origin, server } = await startReviewPilot());
  browser = await chromium.launch(process.platform === "darwin" ? { channel: "chrome" } : {});
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

const sizes = { "1280": [1280, 800], "1024": [1024, 768] } as const;
async function open(direction: string, size: keyof typeof sizes = "1280"): Promise<Page> {
  const [width, height] = sizes[size];
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(15_000);
  await page.goto(`${origin}/?direction=${direction}`);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  return page;
}
const view = async (page: Page, surface: string) => {
  await page.getByRole("tab", { name: surface }).click();
  await page.evaluate(() => (window as unknown as { review: { settled(): Promise<void> } }).review.settled());
};
const marks = (page: Page) => page.locator("[data-review-mark]").evaluateAll(nodes =>
  nodes.map(node => node.getAttribute("data-review-mark")).sort());
const drawn = ["card", "chip", "edge", "edge", "edge", "edge", "time"];

describe("review pilot, C09 on the live script rows", () => {
  it.each([["inbound", "RESOLVE", "SCRIPT"], ["outbound", "SCRIPT", "RESOLVE"]])(
    "%s marks only the newer side, at both sizes", async (direction, newer, older) => {
      for (const size of ["1280", "1024"] as const) {
        const page = await open(direction, size);
        expect(await marks(page)).toEqual(drawn);
        await view(page, older);
        expect(await marks(page)).toEqual([]);
        expect(await page.locator(`[data-z31-placement="${SLOTS.cutaway}"]`).count()).toBe(0);
        await view(page, newer);
        expect(await marks(page)).toEqual(drawn);
        const fit = await page.locator(".review-scroller").evaluate(node => node.scrollWidth <= node.clientWidth);
        expect(fit).toBe(true);
        await page.close();
      }
    }, 60_000);

  it("records an outcome, shows the matching side and leaves the choice alone when viewing", async () => {
    const page = await open("inbound");
    const primary = page.getByRole("button", { name: "Reconcile script" });
    expect(await primary.getAttribute("aria-disabled")).toBe("true");
    await page.getByRole("button", { name: "Keep current script" }).click();
    expect(await page.getByRole("tab", { name: "SCRIPT" }).getAttribute("aria-selected")).toBe("true");
    expect(await page.locator("#review-totals").innerText()).toContain("0 to decide");
    expect(await primary.getAttribute("aria-disabled")).toBe("false");
    await view(page, "RESOLVE");
    expect(await page.getByRole("button", { name: "Keep current script" }).getAttribute("aria-pressed")).toBe("true");
    await page.close();
  });

  it("starts an outbound update selected and refuses an empty selection", async () => {
    const page = await open("outbound");
    const primary = page.getByRole("button", { name: "Update timeline" });
    expect(await page.getByRole("checkbox").isChecked()).toBe(true);
    await page.getByRole("button", { name: "Clear all" }).click();
    expect(await page.locator(".review-status").innerText()).toContain("Skipped");
    expect(await primary.getAttribute("aria-disabled")).toBe("true");
    await page.getByRole("button", { name: "Select all safe" }).click();
    expect(await primary.getAttribute("aria-disabled")).toBe("false");
    await page.close();
  });

  it("offers no editing, and shows neighbouring rows on request", async () => {
    const page = await open("inbound");
    expect(await page.locator("[data-rowband]").count()).toBe(1);
    await page.getByRole("button", { name: "↑ Show row before" }).click();
    await page.getByRole("button", { name: "↓ Show row after" }).click();
    await expect.poll(() => page.locator("[data-rowband]").count()).toBe(3);
    expect(await marks(page)).toEqual(drawn);
    const editing = '[contenteditable="true"], [draggable="true"], [data-rowmenu], [data-vmore], [data-secmore], [data-addvisual], [data-cmt-addrow]';
    expect(await page.locator("#review-stage").locator(editing).count()).toBe(0);
    await page.close();
  });

  it("removes its marks without leaving anything on the script rows", async () => {
    const page = await open("inbound");
    const same = await page.evaluate(() => {
      const { marks: { found, mountMarks } } = (window as unknown as { review: { marks: {
        found: unknown[]; mountMarks: (root: HTMLElement, marks: unknown[]) => () => void } } }).review;
      const root = document.getElementById("z20-script")!;
      for (const node of root.querySelectorAll(".review-new, .review-edge")) node.remove();
      for (const node of root.querySelectorAll("[data-review-mark]")) node.removeAttribute("data-review-mark");
      const before = root.outerHTML;
      const undo = mountMarks(root, found);
      const during = root.outerHTML;
      undo();
      return { marked: during !== before, clean: root.outerHTML === before, count: found.length };
    });
    expect(same).toEqual({ marked: true, clean: true, count: 1 });
    await page.close();
  });
});
