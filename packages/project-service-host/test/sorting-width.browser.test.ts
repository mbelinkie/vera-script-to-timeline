import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";

import { researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import { narration } from "./next-live-studio.js";

it("fits Sorting rows once at the same width and refits a changed text column", async () => {
  const { doc } = researchStashFixture(false);
  doc.activeDraft.blocks = [narration("A long row with enough words to show that the excerpt changes with the available space")];
  const bundle = await build({ entryPoints: [fileURLToPath(new URL("../browser/next/z56-sorting.js", import.meta.url))],
    bundle: true, write: false, format: "esm" });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.evaluate(`(async () => {
      const url = URL.createObjectURL(new Blob([${JSON.stringify(bundle.outputFiles[0]!.text)}], { type: "text/javascript" }));
      try { window.sorting = await import(url); }
      finally { URL.revokeObjectURL(url); }
    })()`);
    await page.addStyleTag({ content: "[data-otext] { display:block!important; width:var(--column)!important }" });
    const results = await page.evaluate(model => {
      const { mountSorting } = (window as unknown as { sorting: {
        mountSorting(this: void, root: Element, project: object, viewport: string, pictures: () => null,
          collapsed: undefined, interaction: undefined, previous?: number): { columnWidth(): number; dispose(): void };
      } }).sorting;
      const draw = (width: number, previous?: number) => {
        document.body.style.setProperty("--column", width + "px");
        const changes = new MutationObserver(() => {});
        changes.observe(document.body, { childList: true, subtree: true });
        const mounted = mountSorting(document.body, { head: { document: model } }, "1280x800", () => null,
          undefined, undefined, previous);
        const passes = changes.takeRecords().filter(record => record.target === document.getElementById("next-sort-body")
          && Array.from(record.addedNodes).some(node => node instanceof Element && node.hasAttribute("data-orow"))).length;
        changes.disconnect();
        const result = { passes, width: mounted.columnWidth(), text: document.querySelector("[data-otext]")?.textContent };
        mounted.dispose();
        return result;
      };
      const initial = draw(620);
      const repeat = draw(620, initial.width);
      const narrower = draw(180, repeat.width);
      return { initial, repeat, narrower, fresh: draw(180) };
    }, doc);
    expect(results.initial).toMatchObject({ passes: 2, width: 620 });
    expect(results.repeat).toEqual({ ...results.initial, passes: 1 });
    expect(results.narrower).toEqual(results.fresh);
    expect(results.narrower.width).toBe(180);
    expect(results.narrower.text).not.toBe(results.initial.text);
  } finally {
    await browser.close();
  }
});
