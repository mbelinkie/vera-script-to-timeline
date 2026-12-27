import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createResearchClipOccurrenceV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import type { FootageReplacementRequest } from "@vera/project-documents";
import type { Page } from "playwright";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { researchCandidate } from "../../contracts/test/issue-367-fixture.js";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, opened, prose, savedTexts, status, texts, type Fixture, type Studio } from "./next-live-studio.js";
import { overTheLimit, refuseOverTheLimit } from "./over-the-limit.js";
import { writeReplacementWorker } from "./research-binding-proof-media.js";
import { createPresentationSeed, presentationSeedCatalog, presentationSeedDocument } from "./youtube-presentation-seed-fixture.js";

// #1979: footage edits checked by the host, with two signed-in people on /next/ and
// real verified media. Each person has their own Research catalog here; a host that
// gives a person none refuses these, as the last test shows.

const clipOf = (document: ScriptDocumentV2) => {
  const row = document.activeDraft.blocks.find(block => block.type === "visual_only");
  if (row?.type !== "visual_only") throw new Error("Missing footage row");
  return row;
};
const saved = async (h: Fixture) => clipOf((await h.documents.getDocument(h.projectId, h.actors.owner!)).document);
const panel = (page: Page) => page.locator("[data-next-occurrence-footage]");
const openFootage = async (page: Page) => {
  await page.locator("[data-z31-footage]").first().click();
  await panel(page).waitFor();
};
/** The range the script page itself shows for the footage. */
const range = (page: Page) => panel(page).locator("[data-occurrence-range]").innerText();

const quoteText = "A quiet clue surfaced.";
const citationText = 'Vale, Mara. "A quiet clue surfaced." The Harbor Ledger, 25 Nov. 2026.';
const quote = { itemId: randomUUID(), sourceId: randomUUID(), itemVersion: 3, text: quoteText, displayText: quoteText,
  speakerName: "Mara Vale", speakerTitle: "Reporter", sourceTitle: "The Harbor Ledger", citationText,
  italicSpan: { start: citationText.indexOf("The Harbor"), end: citationText.indexOf("The Harbor") + "The Harbor Ledger".length },
  createdAt: "2026-11-25T16:00:00.000Z", logger: randomUUID(), topics: ["Harbor"], credit: "Synthetic quote credit",
  sourceKind: "web_page" as const };

let granted = true;
async function footage(bound: boolean, work: (s: Studio) => Promise<void>, said = quoteText,
  configure?: (document: ScriptDocumentV2) => void) {
  const root = await mkdtemp(join(tmpdir(), "vera-live-footage-"));
  try {
    const seed = await createPresentationSeed(root), { researchCatalog, ...infrastructure } = seed.infrastructure;
    seed.document.activeDraft.blocks.push(narration("Another row"));
    const [project] = await researchCatalog!.projects();
    const quotes = [{ ...quote, text: said, displayText: said, researchProjectId: project!.id }];
    const catalog = { ...researchCatalog!, quotes: (_project: string, offset: number) => Promise.resolve({ quotes: quotes.slice(offset), nextOffset: null }),
      quote: () => Promise.resolve(structuredClone(quotes[0]!)), quotePicture: () => Promise.resolve(null) };
    if (!bound) {
      const { id: rowId, orderKey, payload: { payloadId } } = clipOf(seed.document);
      seed.document.activeDraft.blocks[1] = createResearchClipOccurrenceV2({ rowId, orderKey, payloadId: payloadId, candidate: researchCandidate() });
    }
    configure?.(seed.document);
    await opened(await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false,
      undefined, undefined, { ...infrastructure, accountResearchCatalog: () => granted ? catalog : undefined }, seed.document), work);
  } finally { await rm(root, { recursive: true, force: true }); }
}

it("opens the exact additional wordless logged footage by click and keyboard without editing its range (#2246)", async () => {
  await footage(true, async ({ h, open }) => {
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const row = clipOf(before.document);
    const [first, second] = row.additionalVisuals!;
    // This is a placement/role regression, not a concurrent startup test. Keep
    // both roles mounted, but avoid competing Chromium launches and first loads.
    const page = await open("editor");
    const viewer = await open("viewer");
    const card = (page: Page, placement: string) => page.locator(
      `[data-z31-footage][data-z31-row="${row.id}"][data-z31-placement="${placement}"]`);
    const actual = panel(page);
    const inspect = async (visual: typeof first, keyboard?: string) => {
      const node = card(page, visual.payload.payloadId);
      expect(await node.getAttribute("data-z31-clip")).toBe(visual.researchClip!.clipId);
      const described = page.waitForResponse(response => {
        const request = response.request();
        if (!response.url().endsWith("/authoring/research-media") || request.method() !== "POST") return false;
        const body = request.postDataJSON() as { action?: string; additionalPayloadId?: string };
        return body.action === "describe" && body.additionalPayloadId === visual.payload.payloadId;
      });
      void described.catch(() => undefined); // The panel assertion may fail before the response arrives.
      if (keyboard) { await node.focus(); await page.keyboard.press(keyboard); }
      else await node.click();
      await actual.waitFor({ state: "visible" });
      expect(await node.getAttribute("data-z31-unwired")).toBeNull();
      expect(await node.getAttribute("aria-expanded")).toBe("true");
      const reply = await described;
      expect(reply.status()).toBe(200);
      expect(await reply.json()).toMatchObject({ bound: true, bindable: false, binding: visual.frameBinding,
        savedRange: visual.visualOnlyTiming.selectedSourceRange });
      const { startFrame, durationFrames } = visual.visualOnlyTiming.selectedSourceRange!;
      expect(await range(page)).toContain(`Frames ${startFrame}–${startFrame + durationFrames}`);
      expect(await actual.locator("[data-occurrence-toggle]").isVisible()).toBe(false);
      expect(await actual.locator("[data-occurrence-bind]").isVisible()).toBe(false);
      await expect.poll(() => actual.locator("[data-occurrence-play]").isEnabled(), { timeout: 20_000 }).toBe(true);
      const played = page.waitForResponse(response => {
        const request = response.request();
        if (!response.url().endsWith("/authoring/research-media") || request.method() !== "POST") return false;
        const body = request.postDataJSON() as { action?: string; additionalPayloadId?: string };
        return body.action === "saved" && body.additionalPayloadId === visual.payload.payloadId;
      });
      void played.catch(() => undefined); // Retain the response assertion if the click succeeds.
      await actual.locator("[data-occurrence-play]").click();
      const playback = await played;
      expect(playback.status()).toBe(200);
      expect(playback.headers()["content-type"]).toBe("video/mp4");
      await actual.locator('video[aria-label="Saved range video"]').waitFor({ state: "visible" });
      await actual.locator("[data-occurrence-preview-close]").click();
      expect(await node.evaluate(element => element === document.activeElement)).toBe(true);
    };
    await inspect(first);
    await inspect(second!, "Enter");
    await inspect(first, "Space");
    // Keep the existing Viewer capability boundary. No writer/player controls
    // are mounted on this read-only Script surface.
    const viewerCard = card(viewer, first.payload.payloadId);
    await viewerCard.click();
    await viewerCard.focus();
    await viewer.keyboard.press("Enter");
    expect(await panel(viewer).count()).toBe(0);
    expect(await viewerCard.getAttribute("data-z31-unwired")).not.toBeNull();

    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const basis = { timelineProjectId: h.projectId, expectedRevision: before.revision, expectedDigest: before.digest,
      expectedRowEditRevision: before.document.rowEditRevision ?? 0 };
    const post = (body: object, who = "editor") => h.request("/authoring/research-media", who, {
      method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": lease }, body: JSON.stringify(body) });
    expect((await post({ ...basis, additionalPayloadId: row.payload.payloadId, action: "describe" })).status).toBe(404);
    expect((await post({ ...basis, additionalPayloadId: randomUUID(), action: "describe" })).status).toBe(404);
    expect((await post({ ...basis, additionalPayloadId: first.payload.payloadId, clipRowId: row.id, action: "describe" })).status).toBe(400);
    expect((await post({ ...basis, expectedRevision: before.revision + 1, additionalPayloadId: first.payload.payloadId, action: "describe" })).status).toBe(409);
    expect((await post({ ...basis, additionalPayloadId: first.payload.payloadId, action: "bind" })).status).toBe(422);
    expect((await post({ ...basis, additionalPayloadId: first.payload.payloadId, action: "bind" }, "viewer")).status).toBe(403);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  }, quoteText, document => {
    const row = clipOf(document);
    const additional = (startFrame: number, durationFrames: number) => ({
      payload: { ...structuredClone(row.payload), payloadId: randomUUID() },
      researchClip: structuredClone(row.researchClip!), frameBinding: structuredClone(row.frameBinding!),
      visualOnlyTiming: { kind: "visual_only" as const, selectedSourceRange: { startFrame, durationFrames } },
    });
    row.additionalVisuals = [additional(3, 2), additional(5, 2)];
    expect(validateScriptDocumentV2(document).valid).toBe(true);
  });
}, 180_000);

it("decodes actual PNG, JPEG and WebP bytes before publishing either picture route (#1332)", async () => {
  await footage(true, async ({ open }) => {
    const page = await open("owner");
    // A string, because the test runner rewrites an import() inside a function.
    await page.evaluate(`import("/next/card-pictures.js").then(module => { window.testCardPictures = module; })`);
    const results = await page.evaluate(async () => {
      const { createCardPictures } = (window as unknown as { testCardPictures: {
        createCardPictures: (options: { headers: object; request: () => Promise<Response> }) => {
          load(path: string, body: object): Promise<string | null>;
          loadClipPicture(path: string): Promise<string | null>;
          dispose(): void;
        };
      } }).testCardPictures;
      const canvas = document.createElement("canvas");
      canvas.width = 24;
      canvas.height = 16;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#cc8844";
      context.fillRect(0, 0, canvas.width, canvas.height);
      const getPath = "/authoring/research/00000000-0000-4000-8000-000000000001/projects/00000000-0000-4000-8000-000000000002/clips/00000000-0000-4000-8000-000000000003/picture?version=2";
      const results = [];
      for (const type of ["image/png", "image/jpeg", "image/webp"]) {
        const valid = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("No raster")), type));
        if (valid.type !== type) throw new Error("Browser did not encode " + type);
        const bytes = new Uint8Array(await valid.arrayBuffer());
        const expected = `data:${type};base64,${btoa(String.fromCharCode(...bytes))}`;
        for (const [kind, raster] of [["valid", valid], ["corrupt", new Blob([new Uint8Array([1, 2, 3])], { type })],
          ["truncated", valid.slice(0, 12, type)]] as const) {
          let requests = 0;
          const pictures = createCardPictures({ headers: {}, request: () => {
            requests++;
            return Promise.resolve(new Response(raster, { headers: { "Content-Type": type } }));
          } });
          try {
            const post = () => pictures.load("/authoring/research-media", { action: "frame" });
            const get = () => pictures.loadClipPicture(getPath);
            const wanted = kind === "valid" ? expected : null;
            const first = await Promise.all([post(), get()]);
            const second = await Promise.all([post(), get()]);
            results.push({ type, kind, exact: [...first, ...second].every(value => value === wanted), requests });
          } finally { pictures.dispose(); }
        }
      }
      return results;
    });
    expect(results).toEqual(["image/png", "image/jpeg", "image/webp"].flatMap(type =>
      ["valid", "corrupt", "truncated"].map(kind => ({ type, kind, exact: true, requests: 2 }))));
  });
}, 120_000);

it("keeps the real Footage card empty on corrupt frame replies at both sizes (#1332)", async () => {
  await footage(true, async ({ open, rows }) => {
    const row = rows[1]!;
    const selector = `[data-z31-footage][data-z31-placement="${row}"]`;
    let requests = 0;
    // Both replies are supplied here, so the two pages differ only in their bytes. (The host
    // refuses a signed-in person's card frame: the page sends it without a write session.)
    const replyWith = (page: Page, bytes: Buffer) => page.route("**/authoring/research-media", async route => {
      const request = route.request();
      const body = request.method() === "POST" ? request.postDataJSON() as { action?: string; clipRowId?: string } : null;
      if (body?.action !== "frame" || body.clipRowId !== row) return route.continue();
      requests++;
      await route.fulfill({ status: 200, contentType: "image/png", body: bytes });
    });
    // A fresh context for the corrupt response: the loader deliberately caches
    // both a good raster and null for the life of the project.
    const good = await open("owner", "", async page => { await replyWith(page, PNG.sync.write(new PNG({ width: 16, height: 9 }))); });
    const bad = await open("owner", "", async page => {
      // Observe native completion without replacing the browser's decoder or
      // changing its result. This distinguishes settled failure from loading.
      await page.addInitScript(() => {
        window.createImageBitmap = new Proxy(window.createImageBitmap.bind(window), {
          apply(target, receiver, args: unknown[]) {
            const result = Reflect.apply(target, receiver, args) as Promise<ImageBitmap>;
            if (!(args[0] instanceof Blob) || args[0].size !== 3) return result;
            return result.finally(() => { document.documentElement.dataset.testCorruptDecodeSettled = "yes"; });
          },
        });
      });
      await replyWith(page, Buffer.from([1, 2, 3]));
    });
    await good.locator(selector + '[data-z31-media="frame"]').waitFor({ timeout: 60_000 });
    await bad.locator("html[data-test-corrupt-decode-settled=yes]").waitFor({ state: "attached", timeout: 60_000 });
    expect(requests).toBeGreaterThanOrEqual(2);
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      for (const page of [good, bad]) {
        await page.setViewportSize(viewport);
        await page.locator(selector + `[data-df-variant="${viewport.width}x${viewport.height}"]`).waitFor();
      }
      await good.locator(selector + '[data-z31-media="frame"]').waitFor({ timeout: 20_000 });
      // Let the settled loader's continuation paint (if it incorrectly does).
      await bad.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const state = (page: Page) => page.locator(selector).evaluate(node => {
        const slot = node.querySelector<HTMLElement>('[data-df-node="0.1.0"]')!;
        const box = node.getBoundingClientRect();
        return { media: node.getAttribute("data-z31-media"), image: slot.style.backgroundImage,
          label: slot.getAttribute("aria-label"), text: node.textContent,
          width: box.width, height: box.height };
      });
      const positive = await state(good), negative = await state(bad);
      expect(positive.image).toMatch(/^url\("data:image\//u);
      expect(negative).toMatchObject({ media: "unavailable", image: "", text: positive.text,
        width: positive.width, height: positive.height });
      // The standalone empty template keeps the card's own headline as its name.
      expect(negative.label).toBe(await bad.locator(selector + ' [data-df-node="0.1.1.0.0"]').innerText());
    }
  });
}, 180_000);

it("explains Library search and filter misses and clears them at both viewports (#2068)", async () => {
  await footage(true, async ({ open }) => {
    const page = await open("owner", "&panel=library");
    const search = page.locator("[data-fp-q]");
    const none = page.locator("[data-fp-none]");
    const clear = none.getByRole("button", { name: "Clear search and filters" });
    const card = page.locator(`[data-z42-card="${quote.itemId}"]`);
    await card.waitFor({ state: "visible", timeout: 20_000 });
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(viewport);
      await page.locator('[data-fpanel][data-df-variant="' + viewport.width + "x" + viewport.height + '"]').waitFor();
      await page.locator('[data-q30kind="all"]').click();
      await search.click();
      await page.keyboard.type("zzzz");
      await none.waitFor({ state: "visible" });
      expect(await none.locator("span").innerText()).toBe("Nothing in the Library matches “zzzz”. Search looks at clip titles and transcripts, quote text, speakers and source titles.");
      expect(await card.isVisible()).toBe(false);
      await clear.click();
      await none.waitFor({ state: "hidden" });
      await card.waitFor({ state: "visible" });
      expect(await search.inputValue()).toBe("");
      expect(await search.evaluate(node => node === document.activeElement)).toBe(true);

      await page.locator('[data-q30kind="quotes"]').click();
      await page.locator('[data-fp-use="used"]').click();
      await none.waitFor({ state: "visible" });
      expect(await none.locator("span").innerText()).toBe("Nothing matches these filters.");
      expect(await card.isVisible()).toBe(false);
      await clear.focus();
      await page.keyboard.press(viewport.width === 1280 ? "Enter" : "Space");
      await none.waitFor({ state: "hidden" });
      await card.waitFor({ state: "visible" });
      expect(await page.locator('[data-fp-use="all"]').getAttribute("aria-checked")).toBe("true");
      expect(await page.locator('[data-q30kind="quotes"]').getAttribute("aria-checked")).toBe("true");
      expect(await search.evaluate(node => node === document.activeElement)).toBe(true);
    }
  });
}, 120_000);

it("trims footage while the other person types, shows it to them, and undoes only the trim", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await openFootage(a);
    await openFootage(b);
    await expect.poll(() => range(b)).toContain("Frames 1–3");
    await a.locator("[data-occurrence-toggle]").click();
    await expect.poll(() => a.locator("#occurrence-out").isEnabled(), { timeout: 20_000 }).toBe(true);
    await a.locator("#occurrence-out").focus();
    await a.keyboard.press("ArrowRight");
    await a.keyboard.press("Tab");
    await expect.poll(() => range(b), { timeout: 15_000 }).toContain("Frames 1–4");
    // B is shown the trim before the host has written it into the saved script.
    await expect.poll(async () => (await saved(h)).visualOnlyTiming.selectedSourceRange, { timeout: 15_000 })
      .toMatchObject({ startFrame: 1, durationFrames: 3 });
    // B's words meanwhile, then A's Undo.
    await b.locator("[data-occurrence-preview-close]").click();
    await caret(b, rows[0]!, 0);
    await b.keyboard.type("Oh ");
    await a.locator("[data-occurrence-preview-close]").click();
    await a.locator("[data-undo]").click();
    await expect.poll(async () => (await saved(h)).visualOnlyTiming.selectedSourceRange, { timeout: 15_000 })
      .toMatchObject({ startFrame: 1, durationFrames: 2 });
    await expect.poll(async () => (await savedTexts(h))[0], { timeout: 10_000 }).toMatch(/^Oh /u);
    expect(await status(a)).toBe("");
  });
}, 120_000);

it("says why a trim, a YouTube presentation and a binding over the usage limit were refused, and changes nothing", async () => {
  await footage(true, async ({ h, open }) => {
    const a = await open("owner"), before = (await saved(h)).visualOnlyTiming;
    await refuseOverTheLimit(a, "**/authoring/research-trim");
    await openFootage(a);
    await a.locator("[data-occurrence-toggle]").click();
    await expect.poll(() => a.locator("#occurrence-out").isEnabled(), { timeout: 20_000 }).toBe(true);
    await a.locator("#occurrence-out").focus();
    await a.keyboard.press("ArrowRight");
    await a.keyboard.press("Tab");
    await expect.poll(() => status(a), { timeout: 15_000 }).toBe(overTheLimit);
    expect((await saved(h)).visualOnlyTiming).toEqual(before);
    const b = await open("editor");
    await refuseOverTheLimit(b, "**/authoring/youtube-presentation");
    await openFootage(b);
    const toggle = panel(b).getByLabel("Present on YouTube page");
    await expect.poll(() => toggle.isEnabled(), { timeout: 20_000 }).toBe(true);
    await toggle.click();
    await expect.poll(() => status(b), { timeout: 15_000 }).toBe(overTheLimit);
    expect((await saved(h)).payload.youtubePresentation).toBeUndefined();
  });
  await footage(false, async ({ h, open }) => {
    const a = await open("owner");
    await refuseOverTheLimit(a, "**/authoring/research-media", ({ action }) => action === "bind");
    await openFootage(a);
    await a.locator("[data-occurrence-bind]").click({ timeout: 20_000 });
    await expect.poll(() => status(a), { timeout: 15_000 }).toBe(overTheLimit);
    expect((await saved(h)).frameBinding).toBeUndefined();
  });
}, 180_000);

it("binds verified footage for both people", async () => {
  await footage(false, async ({ h, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await openFootage(b);
    await openFootage(a);
    await a.locator("[data-occurrence-bind]").click({ timeout: 20_000 });
    await expect.poll(async () => (await saved(h)).frameBinding, { timeout: 20_000 }).toBeTruthy();
    await expect.poll(() => range(b), { timeout: 15_000 }).toContain("Frames ");
    expect(await status(a)).toBe("");
  });
}, 120_000);

it("turns the YouTube presentation on and off for both people, with Undo and Redo", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    await openFootage(a);
    await openFootage(b);
    const toggle = (page: Page) => panel(page).getByLabel("Present on YouTube page");
    await expect.poll(() => toggle(a).isEnabled(), { timeout: 20_000 }).toBe(true);
    await toggle(a).click();
    await expect.poll(() => toggle(b).isChecked(), { timeout: 20_000 }).toBe(true);
    expect((await saved(h)).payload.youtubePresentation).toMatchObject({ enabled: true, frames: [], groups: [] });
    await b.locator("[data-occurrence-preview-close]").click();
    await caret(b, rows[0]!, 0);
    await b.keyboard.type("Oh ");
    await expect.poll(() => toggle(a).isEnabled(), { timeout: 20_000 }).toBe(true);
    await a.locator("[data-occurrence-preview-close]").click();
    await a.locator("[data-undo]").click();
    const enabled = async () => (await saved(h)).payload.youtubePresentation?.enabled;
    await expect.poll(enabled, { timeout: 20_000 }).toBe(false);
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(enabled, { timeout: 20_000 }).toBe(true);
    expect(await status(a)).toBe("");
  });
}, 120_000);

it("attaches a quote to words while the other person types in another row", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    const card = a.locator(`[data-z42-card="${quote.itemId}"]`);
    await card.waitFor({ state: "attached", timeout: 20_000 });
    const before = (await prose(a, rows[0]!).textContent())!, first = before.split(" ")[0]!;
    await caret(a, rows[0]!, 0, first.length);
    await card.locator("[data-q30place]").click();
    await caret(b, rows[2]!, 11);
    const typing = b.keyboard.type(" and B types on", { delay: 40 });
    await a.locator("[data-q30go]").click();
    await typing;
    const boxes = async () => {
      const row = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks[0]!;
      return row.type === "narration" ? [row.text, row.overlayEvents.filter(event => event.quoteBox).length, (await savedTexts(h))[2]] : null;
    };
    await expect.poll(boxes, { timeout: 15_000 }).toEqual([before, 1, "Another row and B types on"]);
    // What each page was last drawn from. As text, so the module loads in the page.
    const drawn = (page: Page) => page.evaluate(`import("/next/app.js").then(app => app.currentProject().head.document
      .activeDraft.blocks.find(row => row.id === "${rows[0]!}").overlayEvents.length)`);
    for (const page of [a, b]) await expect.poll(() => drawn(page), { timeout: 10_000 }).toBe(1);
    await a.locator("[data-undo]").click();
    await expect.poll(boxes, { timeout: 15_000 }).toEqual([before, 0, "Another row and B types on"]);
    expect(await status(a)).toBe("");
  });
}, 120_000);

it("spell checks the narration around a quote, never the quote (#1888)", async () => {
  await footage(true, async ({ rows, open }) => {
    const page = await open("owner");
    const card = page.locator(`[data-z42-card="${quote.itemId}"]`);
    await card.waitFor({ state: "attached", timeout: 20_000 });
    await caret(page, rows[0]!, 0, (await prose(page, rows[0]!).textContent())!.split(" ")[0]!.length);
    await card.locator("[data-q30place]").click();
    await page.locator("[data-q30go]").click();
    // The quote is drawn in the script with its slip as it was spoken.
    const spoken = page.locator("#z20-script").getByText("surfacedd").first();
    await spoken.waitFor({ timeout: 15_000 });
    await caret(page, rows[2]!, 11);
    await page.keyboard.type(" harbr here");
    const words = () => page.evaluate(() => [...CSS.highlights.get("vera-spelling") ?? []].map(range => ({
      word: (range as Range).toString(), typed: !!(range as Range).startContainer.parentElement?.closest("[data-prose][contenteditable]") })));
    await expect.poll(words, { timeout: 10_000 }).toContainEqual({ word: "harbr", typed: true });
    expect((await words()).filter(({ word, typed }) => !typed || word === "surfacedd")).toEqual([]);
    await spoken.click({ button: "right" });
    expect(await page.getByRole("menu", { name: "Spelling suggestions" }).count()).toBe(0);
  }, "A quiet clue surfacedd.");
}, 120_000);

it("keeps the Library's clip player and quotes open through both people's edits", async () => {
  await footage(true, async ({ rows, open }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    const card = a.locator(`[data-z42-card="${quote.itemId}"]`);
    await card.waitFor({ state: "attached", timeout: 20_000 });
    // Never without its quotes from here on, however often the script is redrawn.
    await a.evaluate(id => {
      const seen = window as unknown as { missing: number };
      seen.missing = 0;
      const look = () => {
        if (!document.querySelector(`[data-z42-card="${id}"]`)) seen.missing++;
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, quote.itemId);
    await a.locator("[data-z55-preview] [data-ftitle]").first().click();
    const player = a.locator(".z55-player");
    await player.waitFor();
    await player.evaluate(node => { (node as { kept?: boolean }).kept = true; });
    await caret(b, rows[2]!, 7);
    await b.keyboard.press("Tab");
    await expect.poll(async () => (await texts(a)).slice(-2), { timeout: 5_000 }).toEqual(["Another", "row"]);
    await caret(a, rows[2]!, 7);
    await a.keyboard.type(" typed");
    await player.locator("button").first().focus();
    await expect.poll(async () => (await texts(b)).slice(-2)).toEqual(["Another typed", "row"]);
    await a.waitForTimeout(1_000);
    expect(await player.evaluate(node => (node as { kept?: boolean }).kept === true && node.contains(document.activeElement))).toBe(true);
    expect(await a.evaluate(() => (window as unknown as { missing: number }).missing)).toBe(0);
    // Still the same clip, and its card still opens it.
    await player.locator('[aria-label="Close the clip player"]').click();
    await a.locator("[data-z55-preview] [data-ftitle]").first().click();
    await player.waitFor();
  });
}, 120_000);

it("stops a signed-in session's Research at once when the host takes it away", async () => {
  await footage(true, async ({ h }) => {
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const { document, revision, digest } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const describe = async () => (await h.request("/authoring/research-media", "editor", { method: "POST",
      headers: { "content-type": "application/json", "x-vera-write-session": lease }, body: JSON.stringify({ timelineProjectId: h.projectId,
        expectedRevision: revision, expectedDigest: digest, expectedRowEditRevision: document.rowEditRevision ?? 0,
        clipRowId: clipOf(document).id, action: "describe" }) })).status;
    expect(await describe()).toBe(200);
    granted = false;
    try { expect(await describe()).toBe(404); } finally { granted = true; }
    expect(await describe()).toBe(200);
  });
}, 60_000);

it("refuses footage and quotes for a person the host gives no Research access", async () => {
  const h = await accountFixture();
  try {
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const post = async (path: string, body: object) => (await h.request("/authoring" + path, "editor", { method: "POST",
      headers: { "content-type": "application/json", "x-vera-write-session": lease }, body: JSON.stringify(body) })).status;
    const { document, revision, digest } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const basis = { timelineProjectId: h.projectId, expectedRevision: revision, expectedDigest: digest, expectedRowEditRevision: 0 };
    expect(await post("/research-media", { ...basis, clipRowId: randomUUID(), action: "describe" })).toBe(404);
    expect(await post("/research-quote-insert", { timelineProjectId: h.projectId, document, researchProjectId: randomUUID(),
      quoteId: randomUUID(), quoteVersion: 1, expectedDocumentRevision: 0,
      placement: { kind: "row_gap", sectionId: null, afterRowId: null, beforeRowId: document.activeDraft.blocks[0]!.id } })).toBeGreaterThanOrEqual(400);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toMatchObject({ revision, digest });
  } finally { await h.stop(); }
}, 60_000);

it("refuses a Researcher's and a Viewer's footage, quote and Sorting writes on the server, even with an Editor's write session", async () => {
  await footage(true, async ({ h }) => {
    await h.addResearcher();
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const { document, revision, digest } = before, clip = clipOf(document);
    const basis = { timelineProjectId: h.projectId, expectedRevision: revision, expectedDigest: digest, expectedRowEditRevision: document.rowEditRevision ?? 0 };
    const writes: [string, object][] = [
      ["/research-media", { ...basis, clipRowId: clip.id, action: "bind" }],
      ["/research-trim", { ...basis, command: { kind: "trim_research_clip", clipRowId: clip.id, edge: "reset" } }],
      ["/youtube-presentation", { ...basis, clientMutationId: randomUUID(), command: { kind: "edit_youtube_presentation", rowId: clip.id,
        payloadId: clip.payload.payloadId, expectedRowVersion: clip.version, expectedSequenceVersion: null, expectedSlotVersion: null,
        edit: { kind: "set_enabled", enabled: true } } }],
      ["/research-quote-insert", { timelineProjectId: h.projectId, document, researchProjectId: randomUUID(), quoteId: quote.itemId, quoteVersion: 3,
        expectedDocumentRevision: 0, placement: { kind: "gap", destination: { sectionId: null, afterRowId: null, beforeRowId: clip.id } } }],
      [`/projects/${h.projectId}/sorting-trial`, { expectedRevision: revision, expectedDigest: digest, operations: [], action: "preview" }],
    ];
    for (const who of ["researcher", "viewer"]) for (const [path, body] of writes) for (const session of [undefined, lease]) {
      const response = await h.request("/authoring" + path, who, { method: "POST", body: JSON.stringify(body),
        headers: { "content-type": "application/json", ...(session && { "x-vera-write-session": session }) } });
      expect(response.status, who + " " + path).toBe(403);
    }
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  });
}, 60_000);

it("replaces footage from a normal signed-in project link and keeps Undo after a lost response", async () => {
  const root = await mkdtemp(join(tmpdir(), "vera-live-replacement-"));
  try {
    const original = researchCandidate();
    const incoming = { ...original, id: randomUUID(), video: { ...original.video, title: "Incoming footage" } };
    const document = presentationSeedDocument({
      clipId: original.id, clipVersion: original.version, mediaReferenceId: randomUUID(),
      loggedStartFrame: 0, loggedEndFrame: 96,
    });
    const placed = clipOf(document);
    const target = createResearchClipOccurrenceV2({ rowId: placed.id, payloadId: placed.payload.payloadId,
      orderKey: placed.orderKey, candidate: original });
    target.visualOnlyTiming.durationOverrideMs = 250;
    document.activeDraft.blocks[1] = target;
    const python = join(root, "worker");
    await writeReplacementWorker(python);
    const catalog = presentationSeedCatalog([original, incoming]);
    const host = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false,
      undefined, undefined, { accountResearchCatalog: () => catalog,
        researchMedia: { projectId: document.projectId, mediaRoot: root, cwd: root, python } }, document);
    await opened(host, async ({ open }) => {
      const attempts: FootageReplacementRequest[] = [];
      const replies: unknown[] = [];
      let firstProof: string | undefined, replayProof: string | undefined;
      const editor = await open("editor", "", async page => {
        await page.route("**/authoring/research-replace", async route => {
          attempts.push(route.request().postDataJSON() as FootageReplacementRequest);
          const response = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" }, maxRetries: 0 });
          const receipt = await response.json() as { undoProof?: string; duplicateDelivery?: boolean };
          replies.push({ status: response.status(), receipt });
          if (attempts.length === 1) {
            firstProof = receipt.undoProof;
            await route.abort();
          } else {
            if (receipt.duplicateDelivery) replayProof = receipt.undoProof;
            await route.fulfill({ response });
          }
        });
      });
      await editor.goto(host.origin + "/?project=" + host.projectId + "&panel=library");
      const source = editor.locator(`[data-z41-card="${incoming.id}"] [data-ftitle]`);
      const card = editor.locator(`[data-next-card-payload="${target.payload.payloadId}"]`);
      await source.scrollIntoViewIfNeeded();
      await card.scrollIntoViewIfNeeded();
      await expect.poll(() => editor.locator("[data-undo]").count()).toBe(1);
      const before = await host.documents.getDocument(host.projectId, host.actors.owner!);
      const from = (await source.boundingBox())!, to = (await card.boundingBox())!;
      await editor.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await editor.mouse.down();
      await editor.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
      await editor.locator("[data-z53-replace]").waitFor();
      await editor.mouse.up();
      await expect.poll(async () => ({ replies, status: await status(editor) })).toMatchObject({
        replies: [{ status: 200 }, { status: 200, receipt: { duplicateDelivery: true } }],
      });
      expect(firstProof).toMatch(/^[a-f0-9]{64}$/u);
      expect(replayProof).toBe(firstProof);
      const request = attempts[0]!;
      expect(attempts).toEqual([request, request]);
      const replayAs = async (who: string, body: FootageReplacementRequest) => {
        const lease = await host.request(`/authoring/projects/${host.projectId}/write-session`, who, { method: "POST", body: "{}",
          headers: { "content-type": "application/json" } });
        expect(lease.status).toBe(200);
        const { writeSessionId } = await lease.json() as { writeSessionId: string };
        return host.request("/authoring/research-replace", who, { method: "POST", body: JSON.stringify(body),
          headers: { "content-type": "application/json", "x-vera-write-session": writeSessionId } });
      };
      expect((await replayAs("owner", request)).status).toBe(409);
      expect((await replayAs("editor", { ...request, clipVersion: request.clipVersion + 1 })).status).toBe(409);
      const replaced = await host.documents.getDocument(host.projectId, host.actors.owner!);
      expect(replaced.revision).toBe(before.revision + 1);
      expect(clipOf(replaced.document).researchClip?.clipId).toBe(incoming.id);
      const undo = editor.locator("[data-undo]");
      await expect.poll(() => undo.getAttribute("aria-disabled")).toBe("false");
      await undo.click();
      await expect.poll(async () => {
        const head = await host.documents.getDocument(host.projectId, host.actors.owner!);
        return { revision: head.revision, clip: clipOf(head.document).researchClip?.clipId };
      }).toEqual({ revision: before.revision + 2, clip: original.id });
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);
