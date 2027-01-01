import { readFile } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { expect, test } from "vitest";

// Count style work, independent of machine speed. Chromium shares invalidation
// sets between :has() selectors, even across otherwise unrelated regions.
async function restyledOnInput(page: Page) {
  const session = await page.context().newCDPSession(page);
  const counts: number[] = [];
  session.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value) {
      if (event.name !== "UpdateLayoutTree") continue;
      const args: unknown = event.args;
      if (args && typeof args === "object" && "elementCount" in args && typeof args.elementCount === "number")
        counts.push(args.elementCount);
    }
  });
  await session.send("Tracing.start", { categories: "devtools.timeline" });
  await page.evaluate(() => {
    const row = document.querySelector<HTMLElement>("[data-prose]")!;
    row.focus();
    // A word arrives inside its own span.
    const word = document.createElement("span");
    word.textContent = " more";
    row.append(word);
    void row.getBoundingClientRect();
  });
  const done = new Promise<void>(resolve => session.once("Tracing.tracingComplete", () => resolve()));
  await session.send("Tracing.end");
  await done;
  await session.detach();
  expect(counts.length).toBeGreaterThan(0);
  return Math.max(...counts);
}

const rows = 60;
for (const stash of [false, true]) {
  test(`typing in one row keeps style work local ${stash ? "with Stash open" : "with section dividers"}`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const styles = ["frame", "z20-row-frame", "z20-section-controls", "z32-cards", "z51-visual-menus",
        "z57-stash-actions", "z63-contributions", "z33-graphics", "z83-intro-outro", ...(stash ? ["z44-stash"] : [])];
      const css = await Promise.all(styles.map(file => readFile(new URL(`../browser/next/${file}.css`, import.meta.url), "utf8")));
      const row = `<div data-rowband><p data-prose contenteditable>words</p>
        <div class="z20-gap"><button data-z20-gap-action="add-row">Add row</button>
        <button data-z20-gap-more aria-expanded="false">▾</button>
        <button data-z20-gap-action="add-transition">Add transition</button></div></div>`;
      await page.setContent(`<style>${css.join("\n")}</style><div id="next-frame"><div id="next-body-row">
        <div id="z20-script"><span data-z31-unwired></span>${row.repeat(rows)}</div>
        ${stash ? "<div data-cmt-stash><div data-stashctl></div><div data-empty></div><div data-ostashdrop></div><div data-tree></div></div>" : ""}
        </div><p id="next-status"></p></div>`);
      const gap = page.locator(".z20-gap").first();
      const more = gap.locator("[data-z20-gap-more]");
      expect(await gap.locator("button").first().evaluate(el => getComputedStyle(el).borderTopRightRadius)).toBe("0px");
      await more.evaluate(el => el.setAttribute("aria-expanded", "true"));
      expect(await gap.locator("button").evaluateAll(nodes => nodes.map(el => getComputedStyle(el).opacity)))
        .toEqual(["1", "1", "1"]);
      await more.evaluate(el => el.setAttribute("aria-expanded", "false"));
      if (stash) {
        const panel = page.locator("[data-cmt-stash]");
        await panel.evaluate(el => {
          const picker = document.createElement("div");
          picker.setAttribute("data-picker", "");
          el.append(picker);
        });
        expect(await panel.evaluate(el => Array.from(el.children, item => getComputedStyle(item).display === "none")))
          .toEqual([true, true, true, true, false]);
        await panel.locator("[data-picker]").evaluate(el => el.remove());
      }
      await page.evaluate(() => document.body.offsetHeight);
      expect(await restyledOnInput(page)).toBeLessThan(rows);
    } finally { await browser.close(); }
  });
}
