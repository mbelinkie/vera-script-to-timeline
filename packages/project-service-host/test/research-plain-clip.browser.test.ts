import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";

import { plainOccurrence, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";

const browserFile = (name: string) => JSON.stringify(fileURLToPath(new URL(`../browser/${name}`, import.meta.url)));

it("shows plain Research metadata and reports missing or changed local previews without offering transcript trim", async () => {
  const bundle = await build({ bundle: true, write: false, format: "iife", globalName: "fixture", stdin: {
    resolveDir: fileURLToPath(new URL("../browser", import.meta.url)),
    contents: `export { renderRows } from ${browserFile("view.js")};
      export { mountOccurrenceFootage } from ${browserFile("research-panel.js")};
      export { footageOccurrences } from ${browserFile("next/z31-footage-model.js")};
      export { createFootageCard } from ${browserFile("next/z31-footage.js")};
      export { clipPresentation } from ${browserFile("next/z44-stash-model.js")};
      export { sortingView, rowName } from ${browserFile("next/z56-sort-model.js")};
      export { projectZ68 } from ${browserFile("next/z68-extras-model.js")};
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
    const cards = await page.evaluate(({ blocks, stashRow }) => {
      const { renderRows, footageOccurrences, createFootageCard, clipPresentation, sortingView, rowName, projectZ68 } =
        (window as unknown as { fixture: {
          renderRows: (root: Element, model: object) => void;
          footageOccurrences: (model: object) => object[];
          createFootageCard: (document: Document, card: object, viewport: string, role: string) => Element;
          clipPresentation: (row: object) => { duration: string; title: string };
          sortingView: (model: object) => { sections: { rows: object[] }[] };
          rowName: (row: object) => string;
          projectZ68: (model: object) => { extras: { text: string; duration: string }[] };
        } }).fixture;
      const rows = document.createElement("div");
      document.body.append(rows);
      const model = { schemaVersion: "script-document/v2", activeDraft: { blocks, supportingItems: [] },
        stash: [{ id: "saved", rows: [stashRow], supportingItems: [],
          originalGap: { sectionId: null, afterRowId: blocks[0]!.id, beforeRowId: blocks[1]!.id } }],
        stashOutline: [{ rowId: stashRow.id, kind: "clip", parentRowId: null, sectionId: null }] };
      renderRows(rows, model);
      const classic = blocks.map(({ id }) => {
        const card = rows.querySelector(`[data-footage-placement="${id}"]`)!;
        return { text: card.textContent, inspect: card.querySelectorAll("[data-inspect-footage]").length,
          preview: card.querySelectorAll("[data-preview-research-source]").length };
      });
      const next = createFootageCard(document, footageOccurrences(model)[0]!, "1280x800", "editor");
      return { classic, next: next.textContent, sorting: rowName(sortingView(model).sections[0]!.rows[0]!),
        stash: clipPresentation(stashRow), extras: projectZ68(model).extras[0] };
    }, { blocks: [plain, logged], stashRow: plainOccurrence(800200) });
    const range = "1.000–2.500 s";
    const words = "Boats leave the harbor.";
    expect(cards.classic).toMatchObject([
      { inspect: 0, preview: 1, text: expect.stringContaining(words) as string },
      { inspect: 1, preview: 0, text: expect.stringContaining("Playback unavailable") as string },
    ]);
    for (const text of [cards.classic[0]!.text, cards.next, cards.sorting]) {
      expect(text).toContain("Boats leave");
      expect(text).toContain(range);
      expect(text).toContain(words);
    }
    const duration = range + " · " + words;
    expect(cards.stash).toMatchObject({ title: "Boats leave", duration });
    expect(cards.extras).toMatchObject({ text: "Boats leave", duration });

    const html = await readFile(new URL("../browser/index.html", import.meta.url), "utf8");
    await page.evaluate(({ html, row }) => {
      const { mountOccurrenceFootage } = (window as unknown as { fixture: {
        mountOccurrenceFootage: (ports: object) => { show: (rowId: string, placementId: string) => void };
      } }).fixture;
      const markup = new DOMParser().parseFromString(html, "text/html");
      const root = markup.querySelector<HTMLElement>("#occurrence-footage")!;
      document.body.append(root);
      let reads = 0;
      const model = { activeDraft: { blocks: [row] } };
      mountOccurrenceFootage({ root, getDocument: () => model, getBasis: () => ({ document: model }),
        mediaRequest: (_basis: object, owner: object, action: string) => {
          const expected = action === "saved" && "clipRowId" in owner && owner.clipRowId === row.id;
          const code = !expected ? "unexpected_request" : reads++ === 0 ? "relink_required" : "research_pin_changed";
          return Promise.reject(Object.assign(new Error(code), { body: { error: code } }));
        },
      }).show(row.id, row.id);
    }, { html, row: plain });
    expect(await page.locator("[data-occurrence-toggle]").isHidden()).toBe(true);
    const play = page.getByRole("button", { name: "Play source preview" });
    const playerStatus = page.locator("[data-occurrence-player-status]");
    await play.click();
    await expect.poll(() => playerStatus.textContent()).toBe("Relink the original in Research before use.");
    await play.click();
    await expect.poll(() => playerStatus.textContent()).toBe("This Research clip changed. Your placed version is still saved.");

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
