import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";

import { plainOccurrence, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";

const browserFile = (name: string) => JSON.stringify(fileURLToPath(new URL(`../browser/${name}`, import.meta.url)));

it("shows a clip without transcript evidence without offering the transcript inspector or playback", async () => {
  const bundle = await build({ bundle: true, write: false, format: "iife", globalName: "fixture", stdin: {
    resolveDir: fileURLToPath(new URL("../browser", import.meta.url)),
    contents: `export { renderRows } from ${browserFile("view.js")};
      export { mountStashPanel } from ${browserFile("stash-panel.js")};`,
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

    const html = await readFile(new URL("../browser/index.html", import.meta.url), "utf8");
    const status = await page.evaluate(async ({ html, row }) => {
      const { mountStashPanel } = (window as unknown as { fixture: {
        mountStashPanel: (ports: object) => { open: () => void } } }).fixture;
      const markup = new DOMParser().parseFromString(html, "text/html");
      const root = markup.querySelector<HTMLElement>("#stash-panel")!;
      document.body.append(markup.querySelector("#open-stash")!, root);
      const loaded: unknown[] = [];
      mountStashPanel({ root, onOpen: () => undefined, script: document.body, readOnly: () => true, getDocument: () => ({ projectId: "p", id: "d" }),
        loadClip: (clip: unknown) => { loaded.push(clip); return Promise.resolve(null); },
        actions: { view: () => [{ id: null, title: "Stash", entries: [{ kind: "clip", rowId: row.id, row, parentRowId: null, originalDraft: { label: "Intro", available: true } }] }] },
      }).open();
      [...root.querySelectorAll("button")].find((button) => button.textContent === "Preview clip")!.click();
      await Promise.resolve();
      return { text: root.querySelector("[data-stash-status]")!.textContent, loaded };
    }, { html, row: plain });
    expect(status).toEqual({ text: "Boats leave · Logged range 1.000–2.500 s · Playback unavailable here.", loaded: [] });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
