import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";

import { plainOccurrence, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";

const browserFile = (name: string) => JSON.stringify(fileURLToPath(new URL(`../browser/${name}`, import.meta.url)));

it("shows a clip without transcript evidence without offering the transcript inspector or playback", async () => {
  const bundle = await build({ bundle: true, write: false, format: "iife", globalName: "fixture", stdin: {
    resolveDir: fileURLToPath(new URL("../browser", import.meta.url)),
    contents: `export { renderRows } from ${browserFile("view.js")};`,
  } });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
    const plain = plainOccurrence(800000);
    const logged = researchOccurrence(800100, false);
    const inspectors = await page.evaluate((blocks) => {
      const { renderRows } = (window as unknown as { fixture: { renderRows: (root: Element, model: object) => void } }).fixture;
      const rows = document.createElement("div");
      document.body.append(rows);
      renderRows(rows, { activeDraft: { blocks, supportingItems: [] } });
      return blocks.map(({ id }) => {
        const card = rows.querySelector(`[data-footage-placement="${id}"]`)!;
        return [card.querySelectorAll("[data-inspect-footage]").length, card.textContent.includes("Playback unavailable")];
      });
    }, [plain, logged]);
    expect(inspectors).toEqual([[0, true], [1, true]]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
