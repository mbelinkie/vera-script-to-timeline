import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";

import { insertResearchClipBrowserV2 } from "@vera/contracts/authoring-v2";
import { createResearchClient, ResearchReadError } from "@vera/contracts/research-clip-client";
import type { VisualOnlyBlockV2 } from "@vera/contracts/v2";

import { libraryResearchCandidate, plainLibraryClip, plainOccurrence, plainPlayerClip, researchId, researchOccurrence, researchStashFixture } from "../../contracts/test/issue-367-fixture.js";

import { accountFixture } from "./account-fixture.js";
import { narration, opened } from "./next-live-studio.js";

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
    await page.evaluate(`(async () => {
      const url = URL.createObjectURL(new Blob([${JSON.stringify(bundle.outputFiles[0]!.text)}], { type: "text/javascript" }));
      try { window.fixture = await import(url); }
      finally { URL.revokeObjectURL(url); }
    })()`);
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

it("shows each plain clip's title and times on the pending Sorting Stash card", async () => {
  const bundle = await build({ bundle: true, write: false, format: "esm", stdin: {
    resolveDir: fileURLToPath(new URL("../browser", import.meta.url)),
    contents: `export { renderPendingStash } from ${browserFile("next/z56-pending-stash.js")};`,
  } });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const player = { ...plainPlayerClip(), title: "Hand-marked harbor" };
    const rows = [plainOccurrence(800400), plainOccurrence(800500, player)];
    await page.evaluate(`(async () => {
      const url = URL.createObjectURL(new Blob([${JSON.stringify(bundle.outputFiles[0]!.text)}], { type: "text/javascript" }));
      try {
        const { renderPendingStash } = await import(url);
        const rows = ${JSON.stringify(rows)};
        document.body.append(renderPendingStash(document, {
          document: { stash: [{ id: "pending", rows }] },
          pendingOut: [{ bundleId: "pending", rowIds: rows.map(row => row.id) }],
        }, false));
      } finally { URL.revokeObjectURL(url); }
    })()`);
    expect(await page.locator("[data-z56-pending-text]").allTextContents()).toEqual([
      "Boats leave · 1.000–2.500 s · Boats leave the harbor.",
      "Hand-marked harbor · 0.000–0.900 s",
    ]);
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
      const placed = await page.evaluate<boolean>(
        `import("/app.js").then(app => app.queueResearchClipInsert(${JSON.stringify(insertion)}))`,
      );
      expect(placed).toBe(true);
      // Account edits materialize after the host's save delay.
      await expect.poll(async () => (await saved()).document.activeDraft.blocks[1], { timeout: 10_000 })
        .toMatchObject({ type: "visual_only", researchClip: pin });
      const added = await saved();
      const row = added.document.activeDraft.blocks[1] as VisualOnlyBlockV2;
      expect(added.revision).toBe(head.revision + 1);
      await fresh.goto(url);
      await fresh.locator(`[data-footage-placement="${row.id}"]`).waitFor();
      await undo.click();
      await expect.poll(async () => (await saved()).document.activeDraft.blocks, { timeout: 10_000 })
        .toEqual(head.document.activeDraft.blocks);
      expect((await saved()).revision).toBe(added.revision + 1);
      expect(await undo.isDisabled()).toBe(true);
    }
  } finally {
    await browser.close();
    await h.stop();
  }
}, 60_000);

it.each(["classic", "rebuilt"])("plays a stored local preview from %s Stash and shows relink when it is absent", async (editor) => {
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
    await context.addCookies([{ name: "qa_account", value: h.cookies.editor!.slice(11),
      url: h.origin, httpOnly: true, sameSite: "Strict" }]);
    const page = await context.newPage();
    const classic = editor === "classic";
    await page.goto(h.origin + (classic ? "/classic?project=" : "/?project=") + h.projectId + (classic ? "" : "&panel=stash"));
    if (classic) await page.locator("#open-stash").click();
    const opener = classic ? page.locator(`[data-stash-row-id="${stashed.id}"]`).getByRole("button", { name: "Preview clip" })
      : page.locator(`[data-cmt-stash] [data-more="${stashed.id}"]`);
    const open = async () => {
      await opener.click();
      if (!classic) await page.locator("[data-smenu] [data-sact=open]").click();
    };
    await open();
    const panel = page.locator(classic ? "#occurrence-footage" : "[data-z55-stash-player]");
    const play = panel.getByRole("button", { name: "Play source preview" });
    expect(await play.isVisible()).toBe(true);
    if (!classic) expect(await panel.locator("[data-footage-preview-title]").textContent()).toBe(pin.title);
    const [playback] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/authoring/research-media")),
      play.click(),
    ]);
    expect(playback.status()).toBe(200);
    await expect.poll(() => panel.locator("video").evaluate(video => (video as HTMLVideoElement).currentTime))
      .toBeGreaterThan(0);
    await panel.getByRole("button", { name: classic ? "Close occurrence footage" : "Close the clip player" }).click();
    expect(await opener.evaluate(button => button === document.activeElement)).toBe(true);
    await open();
    await play.click();
    await expect.poll(() => panel.locator(classic ? "[data-occurrence-player-status]" : "[data-footage-player-status]").textContent())
      .toBe("Relink the original in Research before use.");
    expect(previewReads).toBe(2);
  } finally {
    await browser.close();
    await h.stop();
  }
}, 45_000);

it("lists Library-only and hand-marked clips in the Library panel and places them for both people (#1015)", async () => {
  const { doc } = researchStashFixture(false);
  doc.activeDraft.blocks = [narration("Start the script here")];
  const original = libraryResearchCandidate();
  const project = doc.projectId;
  // Research owns the import. Its fixture exposes the original in A and the completed copy in B.
  const kept = { ...original, id: randomUUID(), projectId: project, version: 1,
    source: { ...original.source, id: randomUUID() },
    importProvenance: { originProjectId: original.projectId, originProjectName: "Source Research",
      originItemId: original.id, originVersion: original.version, importedBy: original.createdBy,
      importedAt: original.updatedAt, operationId: randomUUID() } };
  const hidden = { ...kept, id: randomUUID(), title: "Hidden reel", hidden: true };
  const player = plainPlayerClip();
  const marked = { id: player.clipId, projectId: project, version: player.clipVersion, catalogVideoId: player.sourceId,
    video: { youtubeVideoId: "synthetic", canonicalUrl: "https://youtu.be/synthetic", title: "Pier interview" },
    selection: { selectionType: "player_time_range", sourceStartMs: 0, sourceEndMs: 900, exportStartMs: 0, exportEndMs: 900,
      origin: "manual_player", speechStatus: "transcript_unavailable" }, notes: "Marked by hand", tags: [] };
  // Research over HTTP, read by the product's own client.
  const research = createServer((request, response) => {
    const { pathname } = new URL(request.url!, "http://research.test");
    const target = `/api/authoring/projects/${project}`, source = `/api/authoring/projects/${original.projectId}`;
    const body = pathname === "/api/projects" ? [
      { id: original.projectId, name: "Source Research" }, { id: project, name: "Destination Research" },
    ] : pathname === target + "/clip-catalog" ? { projectId: project, clips: [kept, hidden, marked], nextCursor: null, syncCursor: "1" } :
      pathname === source + "/clip-catalog" ? { projectId: original.projectId, clips: [original], nextCursor: null, syncCursor: "1" } :
        pathname === target + "/library-clips/" + kept.id ? kept : pathname === source + "/library-clips/" + original.id ? original :
          pathname === `/api/projects/${project}/clips/${marked.id}` ? marked : pathname.endsWith("/items") ? [] : null;
    response.writeHead(body ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(body));
  }).listen(0, "127.0.0.1");
  await once(research, "listening");
  try {
    const client = createResearchClient({ url: `http://127.0.0.1:${(research.address() as AddressInfo).port}`, bearer: "synthetic" });
    const catalog = { ...client, quotes: () => Promise.resolve({ quotes: [], nextOffset: null }),
      quotePicture: () => Promise.resolve(null), quoteThumbnail: () => Promise.resolve(null), retainedQuotePicture: () => Promise.resolve(null) };
    const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      false, undefined, undefined, { accountResearchCatalog: () => catalog }, doc);
    await opened(h, async ({ open }) => {
      const page = await open("editor", "&panel=library");
      const other = await open("owner", "&panel=library");
      const card = (id: string, on = page) => on.locator(`[data-z41-card="${id}"]`);
      const clips = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks
        .flatMap(row => row.type === "visual_only" && row.researchClip ? [row.researchClip] : []);
      const shots = process.env.VERA_TEST_SCREENSHOTS;
      if (shots) await mkdir(shots, { recursive: true });
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
        await page.setViewportSize(viewport);
        await card(kept.id).waitFor();
        expect(await page.locator("[data-z41-card]").count()).toBe(2);
        expect(await card(original.id).count()).toBe(0);
        expect(await page.getByText("Hidden reel").count()).toBe(0);
        const text = await card(kept.id).innerText();
        for (const words of ["Boats leave", "1.5s · 1.000–2.500 s", "Boats leave the harbor."]) expect(text).toContain(words);
        const byHand = await card(marked.id).innerText();
        for (const words of ["Pier interview", "0.9s · 0.000–0.900 s", "No saved transcript"]) expect(byHand).toContain(words);
        // Labels, sound and cutting need a logged transcript clip.
        for (const id of [kept.id, marked.id]) {
          expect(await card(id).locator("[data-flabadd]").count()).toBe(0);
          expect(await card(id).getByRole("button", { name: "Place audio only" }).count()).toBe(0);
        }
        if (shots) await page.screenshot({ path: join(shots, `library-plain-${viewport.width}.png`) });
        for (const [id, form] of [[kept.id, "library_item"], [marked.id, "player_range"]] as const) {
          await card(id).locator("[data-fplace]").click();
          const dialog = page.getByRole("dialog", { name: "Place in script" });
          await dialog.getByRole("radio", { name: /At the start, before/ }).check();
          await dialog.locator("[data-placego]").click();
          await dialog.waitFor({ state: "hidden" });
          await expect.poll(clips, { timeout: 15_000 }).toMatchObject([{ researchProjectId: project, clipId: id, form, transcriptEvidence: "none" }]);
          await expect.poll(() => card(id).locator("[data-fpill]").innerText()).toBe("Used once");
          await other.locator("[data-z31-footage]").first().waitFor({ timeout: 15_000 });
          if (shots && id === kept.id) await page.screenshot({ path: join(shots, `library-plain-placed-${viewport.width}.png`) });
          await page.locator("[data-undo]").click();
          await expect.poll(clips, { timeout: 15_000 }).toEqual([]);
        }
      }
      const viewer = await open("viewer", "&panel=library");
      await card(kept.id, viewer).waitFor();
      expect(await viewer.locator("[data-z41-card]").count()).toBe(2);
      expect(await viewer.locator("[data-fplace]").count()).toBe(0);
      const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
      const denied = await h.request("/authoring/research-insert", "viewer", { method: "POST",
        headers: { "content-type": "application/json", "x-vera-write-session": lease },
        body: JSON.stringify({ timelineProjectId: h.projectId, document, researchProjectId: project, clipId: kept.id,
          clipVersion: kept.version, form: "library_item", expectedDocumentRevision: document.rowEditRevision ?? 0,
          placement: { kind: "gap", destination: { sectionId: null, afterRowId: null, beforeRowId: document.activeDraft.blocks[0]!.id } } }) });
      expect(denied.status).toBe(403);
      expect(await clips()).toEqual([]);
    });
  } finally {
    await new Promise(done => research.close(done));
  }
}, 150_000);
