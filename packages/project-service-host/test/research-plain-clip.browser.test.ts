import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";

import { insertResearchClipBrowserV2 } from "@vera/contracts/authoring-v2";
import { ResearchReadError } from "@vera/contracts/research-clip-client";
import type { VisualOnlyBlockV2 } from "@vera/contracts/v2";

import { plainLibraryClip, plainOccurrence, plainPlayerClip, researchId, researchOccurrence, researchStashFixture } from "../../contracts/test/issue-367-fixture.js";

import { accountFixture } from "./account-fixture.js";
import { narration } from "./next-live-studio.js";

const browserFile = (name: string) => JSON.stringify(fileURLToPath(new URL(`../browser/${name}`, import.meta.url)));

it("shows plain Research metadata and reports missing or changed local previews without offering transcript trim", async () => {
  const bundle = await build({ bundle: true, write: false, format: "esm", stdin: {
    resolveDir: fileURLToPath(new URL("../browser", import.meta.url)),
    contents: `export { renderRows } from ${browserFile("view.js")};
      export { mountOccurrenceFootage } from ${browserFile("research-panel.js")};
      export { footageOccurrences } from ${browserFile("next/z31-footage-model.js")};
      export { createFootageCard } from ${browserFile("next/z31-footage.js")};
      export { clipPresentation } from ${browserFile("next/z44-stash-model.js")};
      export { sortingView, rowName } from ${browserFile("next/z56-sort-model.js")};
      export { projectZ68 } from ${browserFile("next/z68-extras-model.js")};
      export { mountSorting } from ${browserFile("next/z56-sorting.js")};`,
  } });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.evaluate(async (source) => {
      const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
      try { Object.assign(window, { fixture: await import(url) as unknown }); }
      finally { URL.revokeObjectURL(url); }
    }, bundle.outputFiles[0]!.text);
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

    const { doc } = researchStashFixture(false);
    const narrated = narration("Some spoken words");
    doc.activeDraft.blocks = [narrated];
    const pin = plainLibraryClip();
    const sorted = insertResearchClipBrowserV2(doc, pin, {
      researchProjectId: pin.researchProjectId, clipId: pin.clipId, clipVersion: pin.clipVersion, form: pin.form,
      expectedDocumentRevision: 0,
      placement: { kind: "selected_words", rowId: narrated.id, expectedRowVersion: narrated.version,
        expectedSequenceVersion: narrated.primaryVisualSequence!.version,
        startTokenId: narrated.tokens[0]!.id, endTokenId: narrated.tokens[0]!.id },
    });
    expect(sorted.ok, JSON.stringify(sorted.diagnostics)).toBe(true);
    for (const css of ["z56-sort-row-base.generated.css", "z56-sort-tile-base.generated.css", "z56-sorting.css"]) {
      await page.addStyleTag({ content: await readFile(new URL("../browser/next/" + css, import.meta.url), "utf8") });
    }
    await page.evaluate((documentModel) => {
      const { mountSorting } = (window as unknown as { fixture: {
        mountSorting: (root: Element, project: object, viewport: string, pictures: () => null) => void;
      } }).fixture;
      mountSorting(document.body, { head: { document: documentModel } }, "1280x800", () => null);
    }, sorted.document);
    const tile = page.locator("#next-sort-body [data-othumb]").filter({ hasText: range });
    expect(await tile.innerText()).toBe("Boats leave · " + range + " · " + words);
    expect(await tile.evaluate(element => element.scrollHeight <= element.clientHeight)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

it("places each plain clip through the host, reloads it in a fresh tab, and undoes it once", async () => {
  const { doc } = researchStashFixture(false);
  const anchor = narration("Start the script here");
  doc.activeDraft.blocks = [anchor];
  const library = plainLibraryClip();
  const player = plainPlayerClip();
  const pins = [library, player];
  const catalog = {
    projects: () => Promise.resolve([{ id: library.researchProjectId, name: "Fixture Research" }]),
    clips: () => Promise.resolve([]),
    clip: () => Promise.reject(new Error("Expected the plain clip read")),
    plainClip: (_projectId: string, clipId: string) => {
      const clip = pins.find(pin => pin.clipId === clipId);
      if (!clip) throw new Error("Unexpected fixture clip");
      return Promise.resolve(clip);
    },
  };
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    false, undefined, undefined, { accountResearchCatalog: () => catalog }, doc);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.addCookies([{ name: "qa_account", value: h.cookies.owner!.slice(11),
      url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    const fresh = await context.newPage();
    const url = h.origin + "/classic?project=" + h.projectId;
    await page.goto(url);
    const undo = page.locator("#undo");
    const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);

    for (const pin of pins) {
      const insertion = { researchProjectId: pin.researchProjectId, clipId: pin.clipId,
        clipVersion: pin.clipVersion, form: pin.form, placement: { kind: "gap",
          destination: { sectionId: null, afterRowId: anchor.id, beforeRowId: null } } };
      const head = await saved();
      await page.locator("[data-narration-editor][contenteditable=true]").first().waitFor();
      const placed = await page.evaluate(async input => {
        const entry = "/app.js";
        const { queueResearchClipInsert } = await import(/* @vite-ignore */ entry) as {
          queueResearchClipInsert: (request: typeof input) => Promise<boolean>;
        };
        return queueResearchClipInsert(input);
      }, insertion);
      expect(placed).toBe(true);
      await expect.poll(async () => (await saved()).document.activeDraft.blocks[1])
        .toMatchObject({ type: "visual_only", researchClip: pin });
      const added = await saved();
      const row = added.document.activeDraft.blocks[1] as VisualOnlyBlockV2;
      expect(added.revision).toBe(head.revision + 1);
      await fresh.goto(url);
      await fresh.locator(`[data-footage-placement="${row.id}"]`).waitFor();
      await undo.click();
      await expect.poll(async () => (await saved()).document.activeDraft.blocks).toEqual(head.document.activeDraft.blocks);
      expect((await saved()).revision).toBe(added.revision + 1);
      expect(await undo.isDisabled()).toBe(true);
    }
  } finally {
    await browser.close();
    await h.stop();
  }
}, 60_000);

it("plays a stored local preview from classic Stash and shows relink when it is absent", async () => {
  const { doc } = researchStashFixture(false);
  const stashed = plainOccurrence(800300);
  const pin = plainLibraryClip();
  doc.activeDraft.blocks = [narration("Start the script here")];
  doc.stash!.push({ id: researchId(800302), rows: [stashed], supportingItems: [] });
  doc.stashOutline!.push({ rowId: stashed.id, kind: "clip", parentRowId: null, sectionId: null });
  const bytes = await readFile(new URL("../../../fixtures/media/clip-detail-green.mp4", import.meta.url));
  let previewReads = 0;
  const catalog = {
    projects: () => Promise.resolve([{ id: pin.researchProjectId, name: "Fixture Research" }]),
    clips: () => Promise.resolve([]),
    clip: () => Promise.reject(new Error("Expected the plain clip read")),
    plainClip: () => Promise.resolve(pin),
    localClipPreview: (projectId: string, sourceId: string) => {
      expect([projectId, sourceId]).toEqual([pin.researchProjectId, pin.sourceId]);
      if (previewReads++) return Promise.reject(new ResearchReadError(404, "Missing copy"));
      return Promise.resolve(bytes);
    },
  };
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    false, undefined, undefined, { accountResearchCatalog: () => catalog }, doc);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.addCookies([{ name: "qa_account", value: h.cookies.viewer!.slice(11),
      url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    await page.goto(h.origin + "/classic?project=" + h.projectId);
    await page.locator("#open-stash").click();
    const preview = page.locator(`[data-stash-row-id="${stashed.id}"]`).getByRole("button", { name: "Preview clip" });
    await preview.click();
    const panel = page.locator("#occurrence-footage");
    const play = panel.getByRole("button", { name: "Play source preview" });
    const playback = page.waitForResponse(response => response.url().endsWith("/authoring/research-media"));
    await play.click();
    expect((await playback).status()).toBe(200);
    await expect.poll(() => panel.locator("video").evaluate(video => (video as HTMLVideoElement).currentTime))
      .toBeGreaterThan(0);
    await panel.getByRole("button", { name: "Close occurrence footage" }).click();
    expect(await preview.evaluate(button => button === document.activeElement)).toBe(true);
    await preview.click();
    await play.click();
    await expect.poll(() => panel.locator("[data-occurrence-player-status]").textContent())
      .toBe("Relink the original in Research before use.");
    expect(previewReads).toBe(2);
  } finally {
    await browser.close();
    await h.stop();
  }
}, 45_000);
