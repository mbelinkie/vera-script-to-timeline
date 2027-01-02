import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createResearchClipOccurrenceV2, indexResearchClipUsageV2, insertResearchClipBrowserV2, projectPrimarySequenceV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import { buildPreviewPlanV2 } from "@vera/contracts/preview-plan-v2";
import { sha256CanonicalJson } from "@vera/contracts/compiler-core";
import * as Y from "yjs";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { ResearchReadError, type ResearchImportProvenance, type ResearchLabelAction } from "@vera/contracts/research-clip-client";
import type { FootageReplacementRequest, ProjectQuoteTemplates } from "@vera/project-documents";
import type { Locator, Page, Response as PlaywrightResponse } from "playwright";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { researchCandidate, researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import { preparedFrom } from "../browser/next/gap-clip-preparation.js";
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

// #2476: ordinary selected-word Library placement is a single action. The
// explicit EV24 picker tests below still open and confirm their own dialog.
async function attachLibraryQuoteDirect(page: Page, button: Locator) {
  await expect.poll(() => button.innerText()).toBe("Add to selected words");
  await button.click();
  expect(await page.locator("[data-q30dlg]").count()).toBe(0);
}

const longTranscript = "A documentary transcript about the harbor. ".repeat(12) + "Hidden lighthouse discovery.";
let granted = true;
async function footage(bound: boolean, work: (s: Studio) => Promise<void>, said = quoteText, metadata = false,
  configure?: (document: ScriptDocumentV2) => void, imported?: ResearchImportProvenance,
  quoteTemplates?: ProjectQuoteTemplates, moreQuotes: readonly (typeof quote)[] = [],
  reviewState?: { version: number; text: string; removed: boolean },
  rangeState?: { current: ReturnType<typeof researchCandidate> }) {
  const root = await mkdtemp(join(tmpdir(), "vera-live-footage-"));
  try {
    const seed = await createPresentationSeed(root), { researchCatalog, ...infrastructure } = seed.infrastructure;
    seed.document.activeDraft.blocks.push(narration("Another row"));
    const [project] = await researchCatalog!.projects();
    const quotes = [{ ...quote, text: said, displayText: said }, ...moreQuotes].map(item => ({ ...item, researchProjectId: project!.id,
      ...(imported ? { importProvenance: imported } : {}) }));
    const metadataClips = metadata ? (await researchCatalog!.clips(project!.id))
      .map(clip => ({ ...clip, englishText: longTranscript, notes: "Original notes", tags: ["Harbor", "Fog"],
        ...(imported ? { importProvenance: imported } : {}) })) : [];
    const readMetadataClips = (projectId: string) => structuredClone(metadataClips.filter(clip => clip.projectId === projectId));
    const catalog = { ...researchCatalog!, quotes: (_project: string, offset: number) => Promise.resolve({ quotes: quotes.slice(offset), nextOffset: null }),
      quote: (_project: string, id: string) => Promise.resolve(structuredClone(quotes.find(item => item.itemId === id) ?? quotes[0]!)), quotePicture: () => Promise.resolve(null),
      ...(reviewState ? { quoteForReview: (projectId: string, id: string) => {
        const item = quotes.find(candidate => candidate.itemId === id && candidate.researchProjectId === projectId);
        if (!item) return Promise.reject(new ResearchReadError(403, "Unknown fixture quote."));
        return Promise.resolve(reviewState.removed ? null : { ...structuredClone(item), itemVersion: reviewState.version,
          text: reviewState.text, displayText: reviewState.text });
      } } : {}),
      ...(imported ? { audioSelections: () => Promise.resolve({ audio: [undefined, imported].map((importProvenance, index) => ({
        status: "candidate" as const, ...(importProvenance ? { importProvenance } : {}),
        selection: { researchProjectId: project!.id, itemId: randomUUID(), itemVersion: 1, sourceId: randomUUID(), sourceVersion: 1,
          playbackHash: "a".repeat(64), role: "music" as const, title: index ? "Ferry horn" : "Harbor bell", startMs: 0, endMs: 60_000 },
      })), nextOffset: null }) } : {}),
      ...(metadata ? {
        clips: (projectId: string) => Promise.resolve(readMetadataClips(projectId)),
        placementCatalog: (projectId: string) => Promise.resolve({ clips: readMetadataClips(projectId), plainClips: [] }),
        setClipLabel: async (projectId: string, clipId: string, version: number, action: ResearchLabelAction,
          label: string, beforeWrite?: () => Promise<void>) => {
          await beforeWrite?.();
          const clip = metadataClips.find(item => item.projectId === projectId && item.id === clipId);
          if (!clip || clip.version !== version || (action === "add" ? clip.tags.includes(label) : !clip.tags.includes(label)))
            throw new ResearchReadError(409, "Clip changed.");
          clip.tags = action === "add" ? [...clip.tags, label] : clip.tags.filter(tag => tag !== label);
          return { version: ++clip.version, label };
        },
        members: () => Promise.resolve([{ userId: researchCandidate().createdBy!, displayName: "Clip Logger" },
          { userId: quote.logger, displayName: "Quote Logger" }]),
      } : {}) };
    if (!bound) {
      const { id: rowId, orderKey, payload: { payloadId } } = clipOf(seed.document);
      seed.document.activeDraft.blocks[1] = createResearchClipOccurrenceV2({ rowId, orderKey, payloadId: payloadId, candidate: researchCandidate() });
    }
    configure?.(seed.document);
    await opened(await accountFixture(false, undefined,
      rangeState ? { readCurrentClip: (_principal, projectId, clipId) => {
        if (projectId !== rangeState.current.projectId || clipId !== rangeState.current.id)
          return Promise.reject(new Error("Unexpected fixture clip."));
        return Promise.resolve(structuredClone(rangeState.current));
      } } : undefined, undefined, undefined, undefined, undefined, undefined, false,
      undefined, undefined, { ...infrastructure, ...(quoteTemplates ? { quoteTemplates } : {}), accountResearchCatalog: () => granted ? catalog : undefined }, seed.document), work);
  } finally { await rm(root, { recursive: true, force: true }); }
}

it("keeps the script on screen while the Library arrives (#2605)", async () => {
  await footage(true, async ({ open }) => {
    const page = await open("editor", "", async tab => { await tab.addInitScript(() => {
      const seen = { shown: 0, lost: 0 };
      Object.assign(window, { veraSeen: seen });
      const sample = () => {
        const script = !!document.querySelector("#z20-script [data-prose]");
        if (script) seen.shown += 1;
        else if (seen.shown) seen.lost += 1;
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    }); });
    await page.getByText(quoteText).first().waitFor();
    const seen = await page.evaluate(() => (window as unknown as { veraSeen: { shown: number; lost: number } }).veraSeen);
    expect(seen.shown).toBeGreaterThan(0);
    expect(seen.lost).toBe(0);
  });
}, 90_000);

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
  }, quoteText, false, document => {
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

it("shows the signed-in Viewer a Footage picture and refuses the same frame to a non-member (#2291)", async () => {
  await footage(true, async ({ h, open, rows }) => {
    const row = rows[1]!;
    let frameReply: PlaywrightResponse | undefined;
    const page = await open("viewer", "", page => {
      page.on("response", response => {
        const request = response.request();
        if (!response.url().endsWith("/authoring/research-media") || request.method() !== "POST") return;
        const body = request.postDataJSON() as { action?: string; clipRowId?: string };
        if (body.action === "frame" && body.clipRowId === row) frameReply = response;
      });
      return Promise.resolve();
    });
    await expect.poll(() => frameReply?.status(), { timeout: 20_000 }).toBe(200);
    const request = frameReply!.request();
    expect(await request.headerValue("x-vera-write-session")).toBeNull();
    const card = page.locator(`[data-z31-footage][data-z31-placement="${row}"][data-z31-media="frame"]`);
    await card.waitFor({ state: "visible" });
    expect(await card.locator('[data-df-node="0.1.0"]').evaluate(slot => (slot as HTMLElement).style.backgroundImage))
      .toMatch(/^url\("data:image\/png;base64,/u);

    const denied = await h.request("/authoring/research-media", "outsider", {
      method: "POST", headers: { "content-type": "application/json" }, body: request.postData(),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: "action_not_allowed" });
  });
}, 60_000);

it("keeps the real Footage card empty on corrupt frame replies at both sizes (#1332)", async () => {
  await footage(true, async ({ open, rows }) => {
    const row = rows[1]!;
    const selector = `[data-z31-footage][data-z31-placement="${row}"]`;
    let requests = 0;
    // Supply both replies so the two pages differ only in their bytes.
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

it("becomes ready with each Library catalog read once, and also when Research refuses it (#2227)", async () => {
  await footage(true, async ({ open }) => {
    const page = await open("owner", "&panel=library"), clip = page.locator("[data-z41-card]");
    const reads: string[] = [], dropped: string[] = [];
    const catalog = (address: string) => /\/authoring\/research\/[^/]+\/projects(?:\/[^/]+\/clips)?$/u.exec(new URL(address).pathname);
    page.on("request", request => { if (new URL(request.url()).pathname.endsWith("/clips")) reads.push(request.url()); });
    page.on("requestfailed", request => { if (catalog(request.url())) dropped.push(request.url()); });
    const load = async () => {
      reads.length = 0;
      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
      return page.locator("[data-fp-count]").innerText();
    };
    expect(await load()).toContain("1 clips");
    expect(await clip.count()).toBe(1);
    expect(new Set(reads).size).toBe(reads.length);
    expect(dropped).toEqual([]);
    for (const status of [403, 503]) {
      await page.route(url => !!catalog(url.href), route => route.fulfill({ status, contentType: "application/json", body: '{"error":"research_unavailable"}' }));
      expect(await load(), String(status)).toBe("Library count unavailable");
      expect([await clip.count(), await page.locator("[data-fplace], [data-flabadd]").count()]).toEqual([0, 0]);
      expect(await page.locator("[data-fp-label] > option").count()).toBeGreaterThan(0);
      expect(await prose(page, await page.locator("[data-prose]").first().getAttribute("data-prose") ?? "").isVisible()).toBe(true);
      await page.unrouteAll();
    }
    expect(await load()).toContain("1 clips");
  }, quoteText, true);
}, 120_000);

// docs/evidence/issue-1259 holds these beside the approved TL1258 r3 pictures.
const evidence = async (part: Locator, name: string) => {
  const folder = process.env.VERA_IMPORT_EVIDENCE;
  if (!folder) return;
  await part.evaluate(node => { node.scrollTop = 0; });
  await part.screenshot({ path: join(folder, name + ".png"), animations: "disabled" });
};

it("marks imported Library items, filters by where they came from, and lets a Researcher or Viewer only read them (#1259)", async () => {
  const origin = "Ferry Strike Timeline", mark = `From ${origin} · Quote Logger · 8 Dec 2025`;
  await footage(true, async ({ h, open }) => {
    await h.addResearcher();
    for (const who of ["owner", "researcher", "viewer"]) {
      const page = await open(who, "&panel=library");
      const library = page.locator("#next-side-panel");
      const clip = page.locator(`[data-z41-card="${researchCandidate().id}"]`);
      const cited = page.locator(`[data-z42-card="${quote.itemId}"]`);
      const from = page.locator("[data-fp-from]"), filters = page.locator("[data-fp-filters-btn]");
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
        await page.setViewportSize(viewport);
        await clip.waitFor();
        await cited.waitFor();
        expect([await clip.locator("[data-amark]").innerText(), await cited.locator("[data-amark]").innerText()]).toEqual([mark, mark]);
        expect(await library.innerText()).not.toMatch(/Logged by Quote|logged \d/u);
        const sound = page.locator("[data-z71-audio-item]", { hasText: "Ferry horn" });
        const own = page.locator("[data-z71-audio-item]", { hasText: "Harbor bell" });
        await sound.waitFor();
        expect(await sound.locator("[data-amark]").innerText()).toBe(mark);
        expect(await own.locator("[data-amark]").count()).toBe(0);
        // #2518: an editor can also send the sound to Stash; nobody else gets either button.
        expect(await sound.getByRole("button").allTextContents())
          .toEqual(who === "owner" ? ["Place on selected words", "Add audio to Stash"] : []);
        await clip.locator("[data-ftitle]").click();
        const preview = page.locator(".z55-player");
        expect(await preview.locator("[data-amark]").innerText()).toBe(mark);
        if (who === "owner") await evidence(preview, `preview-${viewport.width}`);
        await page.keyboard.press("Escape");
        await preview.waitFor({ state: "detached" });
        // No shared import dialog yet (Research #292), so no way in that leads nowhere.
        expect(await page.locator("[data-imp-entry]").count()).toBe(0);
        const places = library.locator("[data-fplace], [data-q30place]");
        if (who === "owner") expect(await places.count()).toBeGreaterThan(1);
        else expect(await places.count()).toBe(0);
        const narrow = viewport.width === 1024;
        expect(await filters.count()).toBe(narrow ? 1 : 0);
        if (who === "owner") await evidence(library, `library-${viewport.width}`);
        if (narrow) await filters.click();
        if (who === "owner" && narrow) await evidence(library, "filters-open-1024");
        await from.selectOption("this");
        await expect.poll(() => clip.isVisible()).toBe(false);
        expect(await cited.isVisible()).toBe(false);
        expect([await sound.isVisible(), await own.isVisible()]).toEqual([false, true]);
        await from.selectOption({ label: "From: " + origin });
        await expect.poll(() => clip.isVisible()).toBe(true);
        expect(await cited.isVisible()).toBe(true);
        expect([await sound.isVisible(), await own.isVisible()]).toEqual([true, false]);
        if (narrow) expect(await filters.innerText()).toBe("Filters (1)");
        await page.locator("[data-fp-showall]").click();
        expect(await from.inputValue()).toBe("");
      }
    }
  }, quoteText, true, undefined, { originProjectId: randomUUID(), originProjectName: origin, originItemId: randomUUID(),
    originVersion: 2, importedBy: quote.logger, importedAt: "2025-12-08T16:00:00.000Z", operationId: randomUUID() });
}, 120_000);

it("filters real Library metadata and keeps display preferences private to the actor (#2227)", async () => {
  await footage(true, async ({ h, open }) => {
    const page = await open("owner", "&panel=library");
    const clip = page.locator(`[data-z41-card="${researchCandidate().id}"]`);
    const cited = page.locator(`[data-z42-card="${quote.itemId}"]`);
    const logger = page.locator("[data-fp-logger]"), label = page.locator("[data-fp-label]");
    const search = page.locator("[data-fp-q]"), short = page.locator("[data-fp-shortcb]");
    const thumb = page.locator("[data-fp-thumb]"), sort = page.locator("[data-fp-sort]");
    const transcript = clip.locator("[data-ftr]");
    const pictures = [clip.locator("[data-fthumb]"), cited.locator("[data-q30cardpic]")];
    const original = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const visible = async (c: boolean, q: boolean) => {
      await expect.poll(() => clip.isVisible()).toBe(c);
      await expect.poll(() => cited.isVisible()).toBe(q);
    };
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(viewport);
      await visible(true, true);
      await logger.selectOption({ label: "Clip Logger" });
      await visible(true, false);
      await logger.selectOption({ label: "Quote Logger" });
      await visible(false, true);
      await label.selectOption("Fog");
      await page.locator("[data-fp-none]").getByRole("button", { name: "Clear search and filters" }).click();
      expect([await logger.inputValue(), await label.inputValue()]).toEqual(["", ""]);
      await visible(true, true);
      await clip.locator('[data-flabfilter="Fog"]').click();
      expect(await label.inputValue()).toBe("Fog");
      await visible(true, false);
      await label.selectOption("Harbor");
      await visible(true, true);
      await label.selectOption("");
      expect(await transcript.innerText()).toContain("Hidden lighthouse discovery.");
      await short.check();
      expect(await transcript.innerText()).not.toContain("Hidden lighthouse discovery.");
      await search.fill("Hidden lighthouse");
      await visible(true, false);
      await search.fill("");
      await clip.locator("[data-fexp]").press("Enter");
      expect(await transcript.innerText()).toContain("Hidden lighthouse discovery.");
      await clip.locator("[data-fexp]").press("Enter");
      expect(await transcript.innerText()).not.toContain("Hidden lighthouse discovery.");
      await short.uncheck();
      const defaultWidths = await Promise.all(pictures.map(async pic => (await pic.boundingBox())!.width));
      await thumb.press("Home");
      expect(await thumb.inputValue()).toBe("0");
      for (const pic of pictures) expect(await pic.isVisible()).toBe(false);
      await thumb.press("End");
      expect(await thumb.inputValue()).toBe("100");
      for (const [i, pic] of pictures.entries()) {
        expect((await pic.boundingBox())!.width).toBeGreaterThan(defaultWidths[i]!);
      }
      await thumb.press("Home");
      for (let i = 0; i < 8; i++) await thumb.press("ArrowRight");
      expect(await thumb.inputValue()).toBe("40");
    }
    await short.check();
    await thumb.press("End");
    await sort.selectOption("old");
    await logger.selectOption({ label: "Clip Logger" });
    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await visible(true, true);
    expect([await short.isChecked(), await thumb.inputValue(), await sort.inputValue(), await logger.inputValue()]).toEqual([true, "100", "old", ""]);
    // Same storage, different verified identity; a reload cannot inherit another actor's settings.
    const signIn = async (who: string) => {
      await page.context().addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      await page.goto(h.origin + "/next/?project=" + h.projectId + "&panel=library");
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      await visible(true, true);
    };
    await signIn("viewer");
    expect([await short.isChecked(), await thumb.inputValue()]).toEqual([false, "40"]);
    const close = page.locator("#next-side-panel [data-cmt-side-close]");
    await close.press("Enter");
    await expect.poll(() => page.locator("#next-side-panel").isVisible()).toBe(false);
    await expect.poll(() => page.locator("[data-foot-btn]").evaluate(node => node === document.activeElement)).toBe(true);
    expect(await page.locator("[data-otosort]").count()).toBe(0);
    await signIn("owner");
    expect([await short.isChecked(), await thumb.inputValue()]).toEqual([true, "100"]);
    expect((await h.documents.getDocument(h.projectId, h.actors.owner!)).revision).toBe(original.revision);
  }, quoteText, true);
}, 120_000);


it("writes shared Library labels with one-step history and refuses stale collaborator history (#2227)", async () => {
  await footage(true, async ({ h, open }) => {
    const owner = await open("owner", "&panel=library");
    const selector = `[data-z41-card="${researchCandidate().id}"]`;
    const card = owner.locator(selector);
    const add = async (page: Page, label: string) => {
      const clip = page.locator(selector);
      await clip.locator("[data-flabadd]").press("Enter");
      await clip.locator("[data-flabnew]").fill(label);
      await clip.locator("[data-flabnew]").press("Enter");
      await clip.locator(`[data-flabfilter="${label}"]`).waitFor();
    };
    const original = await h.documents.getDocument(h.projectId, h.actors.owner!);
    await card.waitFor();
    await add(owner, "Lighthouse");
    expect(await owner.locator("[data-fp-label] option").allTextContents()).toContain("Lighthouse");
    await owner.locator("[data-undo]").click();
    await card.locator('[data-flabfilter="Lighthouse"]').waitFor({ state: "hidden" });
    await owner.keyboard.press("ControlOrMeta+Shift+z");
    await card.locator('[data-flabfilter="Lighthouse"]').waitFor();
    const editor = await open("editor", "&panel=library");
    await add(editor, "Other actor");
    await owner.locator("[data-undo]").click();
    await card.locator('[data-flabfilter="Other actor"]').waitFor();
    expect(await card.locator('[data-flabfilter="Lighthouse"]').count()).toBe(1);
    const viewer = await open("viewer", "&panel=library");
    await viewer.locator(selector).waitFor();
    expect(await viewer.locator(selector + " [data-flabadd]").count()).toBe(0);
    expect(await viewer.locator(selector + " [data-flabrm]").count()).toBe(0);
    await owner.reload();
    await card.locator('[data-flabfilter="Other actor"]').waitFor();
    await card.locator('[data-flabrm="Lighthouse"]').click();
    await card.locator('[data-flabfilter="Lighthouse"]').waitFor({ state: "hidden" });
    expect((await h.documents.getDocument(h.projectId, h.actors.owner!)).revision).toBe(original.revision);
  }, quoteText, true);
}, 120_000);

it("leaves the caret with the writer while a label saves, and undoes past a label that can't be undone (#2227)", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=library"), row = rows[2]!;
    const selector = `[data-z41-card="${researchCandidate().id}"]`;
    const chip = (label: string) => page.locator(selector).locator(`[data-flabfilter="${label}"]`);
    let answer!: () => void;
    const held = new Promise<void>(resolve => { answer = resolve; });
    await page.route("**/authoring/research-clip-label", async route => { await held; await route.continue(); });
    const sent = page.waitForRequest("**/authoring/research-clip-label");
    await page.locator(selector).locator("[data-flabadd]").press("Enter");
    await page.locator(selector).locator("[data-flabnew]").fill("Lighthouse");
    await page.keyboard.press("Enter");
    await sent;
    await caret(page, row, "Another row".length);
    await page.keyboard.type(" is");
    answer();
    await chip("Lighthouse").waitFor();
    await page.keyboard.type(" here");
    expect(await prose(page, row).innerText()).toBe("Another row is here");
    expect(await page.evaluate(() => document.activeElement?.closest("[data-prose]")?.getAttribute("data-prose"))).toBe(row);
    await expect.poll(() => savedTexts(h), { timeout: 15_000 }).toContain("Another row is here");
    await page.unroute("**/authoring/research-clip-label");

    // The label is the last step now; then someone else changes the same clip.
    await chip("Lighthouse").locator("xpath=..").locator("[data-flabrm]").click();
    await chip("Lighthouse").waitFor({ state: "hidden" });
    const editor = await open("editor", "&panel=library");
    await editor.locator(selector).locator("[data-flabadd]").press("Enter");
    await editor.locator(selector).locator("[data-flabnew]").fill("Other actor");
    await editor.keyboard.press("Enter");
    await editor.locator(selector).locator('[data-flabfilter="Other actor"]').waitFor();
    const undo = page.locator("[data-undo]");
    await undo.click();
    await chip("Other actor").waitFor();
    expect(await chip("Lighthouse").count()).toBe(0);
    // The refused label steps are gone; the words typed before them can still be undone.
    await expect.poll(async () => {
      await undo.click();
      return prose(page, row).innerText();
    }, { timeout: 20_000, interval: 1_000 }).not.toBe("Another row is here");
    expect(await chip("Other actor").count()).toBe(1);
  }, quoteText, true);
}, 120_000);

// #2476: the real Library and verified player, not the approved prototype.
for (const edge of ["in", "out"] as const) {
  it(`adds the selected words directly after previewing and setting ${edge} (#2476)`, async () => {
    await footage(true, async ({ h, rows, open }) => {
      const page = await open("owner", "&panel=library");
      const card = page.locator(`[data-z41-card="${researchCandidate().id}"]`);
      const place = card.locator("[data-fplace]");
      const documentNow = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
      const before = await documentNow();
      const row = before.activeDraft.blocks.find(block => block.id === rows[2]);
      if (row?.type !== "narration") throw new Error("Missing target narration");
      const [word, nextWord] = row.tokens;
      if (!word || !nextWord) throw new Error("Missing fixture words");
      const highlight = () => page.evaluate(() => {
        const ranges = CSS.highlights.get("vera-library-words");
        return [...ranges ?? []].map(range => {
          if (!(range instanceof Range)) throw new Error("Expected a live Library highlight range");
          return range.toString();
        });
      });
      await caret(page, row.id, word.startOffset, word.endOffset);
      await expect.poll(highlight).toEqual([word.value]);
      await card.locator("[data-ftitle]").click();
      const player = page.getByRole("dialog", { name: "Clip player" });
      await expect.poll(() => player.getAttribute("data-z55-frame"), { timeout: 20_000 }).toBe("0");
      await expect.poll(() => player.locator(".z55-selected-words").innerText()).toBe(`Selected words: “${word.value}”`);
      const point = edge === "in" ? 1 : 7;
      for (let frame = 1; frame <= (edge === "in" ? point : point - 1); frame++) {
        await player.press("ArrowRight");
        await expect.poll(() => player.getAttribute("data-z55-frame")).toBe(String(frame));
      }
      await player.getByRole("button", { name: edge === "in" ? "Set in" : "Set out", exact: true }).click();
      await expect.poll(() => player.getAttribute(`data-z55-${edge === "in" ? "start" : "end"}-frame`)).toBe(String(point));
      await player.getByRole("button", { name: "Close the clip player" }).click();
      await expect.poll(highlight).toEqual([word.value]);
      await expect.poll(() => place.innerText()).toMatch(/Add to selected words|too short/);
      await place.click();
      expect(await page.getByRole("dialog", { name: "Place in script" }).count()).toBe(0);
      const attached = async () => {
        const doc = await documentNow();
        const target = doc.activeDraft.blocks.find(block => block.id === row.id);
        return target?.type === "narration" ? target.primaryVisualSequence?.slots.find(slot =>
          slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.researchClip?.clipId === researchCandidate().id) : undefined;
      };
      await expect.poll(attached, { timeout: 20_000 }).toBeDefined();
      const slot = await attached();
      if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Missing inserted visual");
      const { payload } = slot;
      const after = await documentNow();
      const projected = projectPrimarySequenceV2(after).rows.find(entry => entry.blockId === row.id);
      expect(projected?.brackets.find(bracket => bracket.slotId === slot.id)).toMatchObject({
        startTokenIndex: 0, endTokenIndexExclusive: 1, startTokenId: word.id, lastTokenId: word.id,
      });
      const plan = buildPreviewPlanV2({ document: after, frameRate: { numerator: 24, denominator: 1 },
        wordsPerMinute: 150, visualOnlyStillDurationMs: 4000 });
      const previewRow = plan.rows.find(entry => entry.rowId === row.id);
      const selected = previewRow?.words.find(entry => entry.tokenId === word.id);
      const following = previewRow?.words.find(entry => entry.tokenId === nextWord.id);
      if (!selected || !following) throw new Error("Missing preview word times");
      const picture = plan.pictures.find(entry => entry.payloadId === payload.payloadId);
      expect(picture).toMatchObject({ startFrame: selected.startFrame, endFrame: following.startFrame });
      expect(payload.frameBinding).toMatchObject({ loggedStartFrame: 0, loggedEndFrame: 8 });
      if (edge === "in") {
        expect(payload.sourceUsage).toEqual({ sourceInFrame: point });
        expect(payload.selectedSourceRange).toEqual({ startFrame: point, durationFrames: 8 - point });
        expect(picture?.clip?.sourceInFrame).toBe(point);
      } else {
        expect(payload.sourceUsage).toEqual({ sourceOutFrame: point });
        expect(payload.selectedSourceRange).toEqual({ startFrame: 0, durationFrames: point });
        expect(picture?.clip?.sourceOutFrame).toBe(point);
      }
      await expect.poll(highlight).toEqual([word.value]);
      await expect.poll(() => place.innerText()).toMatch(/Add to selected words|too short/);
      await page.locator("[data-undo]").click();
      await expect.poll(attached, { timeout: 20_000 }).toBeUndefined();
      // Undo restores the entire script, not its historical collaboration stamp.
      // The collaboration service stamps a fresh sequence, vector and canonical
      // digest when materializing an edit, including an Undo.
      const scriptContent = (document: ScriptDocumentV2) => Object.fromEntries(Object.entries(document).filter(([field]) =>
        !["liveHeadSequence", "liveStateVector", "liveContentHash"].includes(field)));
      const assertRevisionAdvance = (prior: ScriptDocumentV2, next: ScriptDocumentV2) => {
        expect(next.liveHeadSequence).toBeGreaterThan(prior.liveHeadSequence);
        expect(Number.isSafeInteger(next.liveHeadSequence)).toBe(true);
        const vector = Y.decodeStateVector(Buffer.from(next.liveStateVector, "base64"));
        const previous = prior.liveStateVector ? Y.decodeStateVector(Buffer.from(prior.liveStateVector, "base64")) : new Map<number, number>();
        expect(vector.size).toBeGreaterThan(0);
        for (const [client, clock] of previous) expect(vector.get(client) ?? 0).toBeGreaterThanOrEqual(clock);
        // A CRDT delete can advance the acknowledged sequence without adding
        // a new struct, so its state-vector clocks must not regress, but need
        // not strictly increase. The vector must be a valid canonical encoding.
        expect(Buffer.from(next.liveStateVector, "base64").toString("base64")).toBe(next.liveStateVector);
        const { liveContentHash, ...stamped } = next;
        expect(liveContentHash).toBe(sha256CanonicalJson(stamped));
        expect(liveContentHash).not.toBe(prior.liveContentHash);
      };
      await expect.poll(async () => scriptContent(await documentNow())).toEqual(scriptContent(before));
      const undone = await documentNow();
      // rowEditRevision belongs to the locally edited document, not the
      // collaboration clock. Undo restores it along with the other content.
      expect(after.rowEditRevision).toBe((before.rowEditRevision ?? 0) + 1);
      expect(undone.rowEditRevision).toBe(before.rowEditRevision);
      assertRevisionAdvance(before, after);
      assertRevisionAdvance(after, undone);
      await expect.poll(highlight).toEqual([word.value]);
    });
  }, 120_000);
}

it("keeps verified standalone sound and the personal trim in a new Draft gap (#2476/#2569)", async () => {
  await footage(true, async ({ h, open }) => {
    const page = await open("owner", "&panel=library");
    const card = page.locator(`[data-z41-card="${researchCandidate().id}"]`);
    const place = card.locator("[data-fplace]");
    const documentNow = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    const before = await documentNow();
    await card.locator("[data-ftitle]").click();
    const player = page.getByRole("dialog", { name: "Clip player" });
    await expect.poll(() => player.getAttribute("data-z55-frame"), { timeout: 20_000 }).toBe("0");
    await player.press("ArrowRight");
    await expect.poll(() => player.getAttribute("data-z55-frame")).toBe("1");
    await player.getByRole("button", { name: "Set in", exact: true }).click();
    await expect.poll(() => player.getAttribute("data-z55-start-frame")).toBe("1");
    await player.getByRole("button", { name: "Close the clip player" }).click();
    await expect.poll(() => place.innerText()).toBe("Place in script…");
    await place.click();
    const dialog = page.getByRole("dialog", { name: "Place in script" });
    await dialog.getByRole("radio", { name: /^After / }).first().check();
    await dialog.locator("[data-placego]").click();
    const inserted = async () => (await documentNow()).activeDraft.blocks.find(row => !before.activeDraft.blocks.some(old => old.id === row.id));
    await expect.poll(inserted, { timeout: 20_000 }).toMatchObject({ type: "visual_only",
      payload: { audioPolicy: "full", pictureKind: "clip" }, frameBinding: { loggedStartFrame: 0, loggedEndFrame: 8 },
      visualOnlyTiming: { selectedSourceRange: { startFrame: 1, durationFrames: 7 } } });
    expect(await inserted()).not.toHaveProperty("researchGapAudioDefaultPending");
    const after = await documentNow();
    expect(after.activeDraft.blocks[1]?.id).toBe((await inserted())?.id);
    expect(after.activeDraft.blocks.filter(row => before.activeDraft.blocks.some(old => old.id === row.id)).map(row => row.id))
      .toEqual(before.activeDraft.blocks.map(row => row.id));
  });
}, 120_000);

it("undoes a placed clip the host prepared before its answer arrived, and redoes it (#2605)", async () => {
  await footage(true, async ({ h, open }) => {
    // The host prepares the clip, but the page doesn't hear so before Undo is pressed.
    const page = await open("owner", "&panel=library", async tab => { await tab.addInitScript(() => {
      const send = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        if (typeof init?.body !== "string" || !init.body.includes('"action":"bind"')) return send(input, init);
        const { signal, ...rest } = init;
        const answer = await send(input, rest);
        document.documentElement.setAttribute("data-test-prepared", String(answer.status));
        return new Promise((_resolve, reject) => {
          const stop = () => { reject(new DOMException("Stopped", "AbortError")); };
          if (signal?.aborted) stop();
          else signal?.addEventListener("abort", stop, { once: true });
        });
      };
    }); });
    const documentNow = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    const before = (await documentNow()).activeDraft.blocks.map(row => row.id);
    const added = async () => (await documentNow()).activeDraft.blocks.filter(row => !before.includes(row.id));
    const place = page.locator(`[data-z41-card="${researchCandidate().id}"] [data-fplace]`);
    await place.click();
    const dialog = page.getByRole("dialog", { name: "Place in script" });
    await dialog.getByRole("radio", { name: /At the start, before/ }).check();
    await dialog.locator("[data-placego]").click();
    await expect.poll(() => page.locator("html").getAttribute("data-test-prepared"), { timeout: 20_000 }).toBe("200");
    const bound = await added();
    expect(bound).toMatchObject([{ type: "visual_only", version: 2, payload: { pictureKind: "clip" } }]);
    await page.locator("[data-undo]").click();
    await expect.poll(added, { timeout: 15_000 }).toEqual([]);
    expect((await documentNow()).activeDraft.blocks.map(row => row.id)).toEqual(before);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(added, { timeout: 15_000 }).toEqual(bound);
  });
}, 120_000);

it("takes only the host's own preparation for the placed clip, never a later edit (#2605)", () => {
  const pending = createResearchClipOccurrenceV2({ rowId: randomUUID(), payloadId: randomUUID(), orderKey: "a",
    candidate: researchCandidate(), defaultAudioOnVerifiedGapBind: true });
  const kept = structuredClone(pending);
  delete kept.researchGapAudioDefaultPending;
  const row = { ...kept, version: 2, frameBinding: { clipId: pending.researchClip!.clipId,
    clipVersion: (pending.researchClip as { clipVersion: number }).clipVersion, mediaReferenceId: randomUUID(), loggedStartFrame: 0, loggedEndFrame: 8 },
  payload: { ...pending.payload, pictureKind: "clip", audioPolicy: "full", source: { kind: "media_reference", mediaReferenceId: "" } },
  visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 8 } } };
  row.payload.source.mediaReferenceId = row.frameBinding.mediaReferenceId;
  expect(preparedFrom(pending, row, isDeepStrictEqual)).toBe(true);
  for (const edited of [pending, undefined, { ...row, version: 3, payload: { ...row.payload, audioPolicy: "mute" } },
    { ...row, visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 1, durationFrames: 7 } } },
    { ...row, clearedNarration: {} }]) expect(preparedFrom(pending, edited, isDeepStrictEqual)).toBe(false);
});

it("warns before placing too-short footage without moving any Library controls (#2476)", async () => {
  const passage = "The entire passage is far longer than this logged clip even at the fastest available reading pace in the project.";
  await footage(true, async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=library");
    const card = page.locator(`[data-z41-card="${researchCandidate().id}"]`);
    const place = card.locator("[data-fplace]");
    const geometry = () => page.locator("#next-side-panel :is([data-z41-card], [data-z42-card], button, input, select)")
      .evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
    expect(await place.isVisible()).toBe(true);
    await expect.poll(() => place.innerText()).toBe("Place in script…");
    await expect.poll(() => card.locator("[data-fpill]").innerText()).toBe("Used once");
    expect(await place.evaluate(node => { const r = node.getBoundingClientRect(); return [r.width, r.height]; })).toEqual([158, 28]);
    // Position the Library as a person would before the workflow. The target
    // footer is low in this fixture; a Playwright click otherwise scrolls it
    // into view. From here every comparison still uses absolute rectangles.
    await place.scrollIntoViewIfNeeded();
    const scroll = () => page.locator("#next-side-panel").evaluate(node => ({
      page: [window.scrollX, window.scrollY], panel: [node.scrollLeft, node.scrollTop],
      nested: [...node.querySelectorAll("*")].filter(n => n.scrollTop || n.scrollLeft)
        .map(n => [n.getAttribute("data-df-node"), n.scrollLeft, n.scrollTop]),
    }));
    const beforeScroll = await scroll();
    const before = await geometry();
    await caret(page, rows[2]!, 0, passage.length);
    await expect.poll(() => place.innerText()).toMatch(/^⚠ Add · [\d.]+s too short$/u);
    expect(await geometry()).toEqual(before);
    expect(await scroll()).toEqual(beforeScroll);
    await card.locator("[data-ftitle]").click();
    const player = page.getByRole("dialog", { name: "Clip player" });
    await expect.poll(() => player.getAttribute("data-z55-frame"), { timeout: 20_000 }).toBe("0");
    const playerWarning = player.getByText(/^⚠ [\d.]+s too short for selected words$/u);
    await expect.poll(() => playerWarning.isVisible()).toBe(true);
    const shortage = await playerWarning.innerText();
    await player.press("ArrowRight");
    await expect.poll(() => player.getAttribute("data-z55-frame")).toBe("1");
    await player.getByRole("button", { name: "Set in", exact: true }).click();
    await expect.poll(() => player.getAttribute("data-z55-start-frame")).toBe("1");
    await expect.poll(() => playerWarning.isVisible()).toBe(true);
    const updatedShortage = await playerWarning.innerText();
    expect(Number.parseFloat(updatedShortage.slice(2))).toBeGreaterThanOrEqual(Number.parseFloat(shortage.slice(2)));
    await player.getByRole("button", { name: "Close the clip player" }).click();
    await expect.poll(() => place.innerText()).toBe(updatedShortage.replace("⚠ ", "⚠ Add · ").replace(" for selected words", ""));
    expect(await geometry()).toEqual(before);
    expect(await scroll()).toEqual(beforeScroll);
    expect(await place.isEnabled()).toBe(true);
    await place.click();
    await expect.poll(async () => {
      const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const row = document.activeDraft.blocks.find(block => block.id === rows[2]);
      return row?.type === "narration" && row.primaryVisualSequence?.slots.some(slot =>
        slot.kind === "content" && slot.payload.kind === "visual" &&
        slot.payload.researchClip?.clipId === researchCandidate().id &&
        slot.payload.sourceUsage?.sourceInFrame === 1);
    }, { timeout: 20_000 }).toBe(true);
    await expect.poll(() => card.locator("[data-fpill]").innerText()).toBe("Used 2 times");
    expect(await scroll()).toEqual(beforeScroll);
    expect(await geometry()).toEqual(before);
  }, quoteText, false, document => {
    const row = document.activeDraft.blocks[2]!;
    document.activeDraft.blocks[2] = { ...narration(passage), id: row.id, orderKey: row.orderKey };
  });
}, 120_000);

it("warns from a saved Library in point after reload while the clip player stays closed (#2476)", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=library");
    const clip = researchCandidate();
    const card = page.locator(`[data-z41-card="${clip.id}"]`);
    const place = card.locator("[data-fplace]");
    await expect.poll(() => place.innerText()).toBe("Place in script…");
    await card.locator("[data-ftitle]").click();
    const player = page.getByRole("dialog", { name: "Clip player" });
    await expect.poll(() => player.getAttribute("data-z55-frame"), { timeout: 20_000 }).toBe("0");
    for (let frame = 1; frame <= 6; frame++) {
      await player.press("ArrowRight");
      await expect.poll(() => player.getAttribute("data-z55-frame")).toBe(String(frame));
    }
    const setIn = player.getByRole("button", { name: "Set in", exact: true });
    await setIn.click();
    await expect.poll(() => player.getAttribute("data-z55-start-frame")).toBe("6");
    await expect.poll(() => setIn.isEnabled()).toBe(true);
    await player.getByRole("button", { name: "Close the clip player" }).click();
    await page.reload();
    await expect.poll(() => place.innerText(), { timeout: 20_000 }).toBe("Place in script…");
    await caret(page, rows[2]!, 0, "Another".length);
    await expect.poll(() => place.innerText()).toMatch(/^⚠ Add · [\d.]+s too short$/u);
    expect(await player.count()).toBe(0);
    await place.click();
    await expect.poll(async () => {
      const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const row = document.activeDraft.blocks.find(block => block.id === rows[2]);
      return row?.type === "narration" && row.primaryVisualSequence?.slots.some(slot =>
        slot.kind === "content" && slot.payload.kind === "visual" &&
        slot.payload.researchClip?.clipId === clip.id &&
        slot.payload.sourceUsage?.sourceInFrame === 6);
    }, { timeout: 20_000 }).toBe(true);
    expect(await player.count()).toBe(0);
  });
}, 120_000);

it("drags a pinned Library clip onto the exact retained words after Library search (#2476)", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=library");
    const clip = researchCandidate();
    const card = page.locator(`[data-z41-card="${clip.id}"]`);
    const { document: before } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const row = before.activeDraft.blocks.find(block => block.id === rows[2]);
    if (row?.type !== "narration" || !row.tokens[1]) throw new Error("Missing fixture words");
    const word = row.tokens[1];
    await caret(page, row.id, word.startOffset, word.endOffset);
    await card.locator("[data-ftitle]").click();
    const player = page.getByRole("dialog", { name: "Clip player" });
    await expect.poll(() => player.getAttribute("data-z55-frame"), { timeout: 20_000 }).toBe("0");
    await player.press("ArrowRight");
    await expect.poll(() => player.getAttribute("data-z55-frame")).toBe("1");
    await player.getByRole("button", { name: "Set out", exact: true }).click();
    await expect.poll(() => player.getAttribute("data-z55-end-frame")).toBe("2");
    await player.getByRole("button", { name: "Close the clip player" }).click();
    await page.locator("[data-fp-q]").fill("Frozen");
    await card.locator("[data-ftitle]").waitFor();
    const source = await card.locator("[data-ftitle]").boundingBox();
    const target = await page.evaluate(() => {
      document.getSelection()?.removeAllRanges();
      const range = CSS.highlights.get("vera-library-words")?.values().next().value;
      const rect = range instanceof Range ? range.getClientRects()[0] : null;
      return rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : null;
    });
    if (!source || !target) throw new Error("Missing source card or retained highlight");
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => {
      const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
      const placed = document.activeDraft.blocks.find(block => block.id === row.id);
      if (placed?.type !== "narration") return null;
      const slot = placed.primaryVisualSequence?.slots.find(candidate => candidate.kind === "content" &&
        candidate.payload.kind === "visual" && candidate.payload.researchClip?.clipId === clip.id);
      if (slot?.kind !== "content" || slot.payload.kind !== "visual") return null;
      return {
        sourceUsage: slot.payload.sourceUsage,
        bracket: projectPrimarySequenceV2(document).rows.find(entry => entry.blockId === row.id)?.brackets.find(entry => entry.slotId === slot.id),
      };
    }, { timeout: 20_000 }).toMatchObject({
      sourceUsage: { sourceOutFrame: 2 },
      bracket: { startTokenId: word.id, lastTokenId: word.id },
    });
  });
}, 120_000);

it("places Library footage at exact destinations and jumps to each saved use (#2227)", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=library");
    const candidate = researchCandidate();
    const card = page.locator(`[data-z41-card="${candidate.id}"]`);
    const place = card.locator("[data-fplace]"), pill = card.locator("[data-fpill]");
    const dialog = page.getByRole("dialog", { name: "Place in script" });
    const documentNow = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    const uses = async () => indexResearchClipUsageV2(await documentNow())
      .find(item => item.clipId === candidate.id && item.researchProjectId === candidate.projectId)!.scriptUses;
    const original = (await uses())[0]!;
    const choose = async (name: RegExp) => {
      await place.focus();
      await page.keyboard.press("Enter");
      await dialog.waitFor();
      await dialog.getByRole("radio", { name }).check();
      await dialog.locator("[data-placego]").click();
      await dialog.waitFor({ state: "hidden" });
    };
    const undo = async () => {
      await page.locator("[data-undo]").click();
      await expect.poll(async () => (await uses()).length, { timeout: 15_000 }).toBe(1);
    };
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(viewport);
      await card.waitFor();
      await place.focus();
      await page.keyboard.press("Enter");
      await dialog.locator("[data-placeq]").fill("no matching destination zzzz");
      await expect.poll(() => dialog.locator("[data-placego]").isDisabled()).toBe(true);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(await uses()).toEqual([original]);
      // A press on the dimmed script closes it too, places nothing and gives focus back (r36).
      await page.keyboard.press("Enter");
      await dialog.waitFor();
      await page.mouse.click(12, viewport.height - 12);
      await dialog.waitFor({ state: "hidden" });
      expect(await place.evaluate(node => node === document.activeElement)).toBe(true);
      expect(await uses()).toEqual([original]);

      await choose(/At the start, before/);
      await expect.poll(async () => (await uses()).length, { timeout: 15_000 }).toBe(2);
      const inserted = (await uses()).find(use => use.placementId !== original.placementId)!;
      expect((await documentNow()).activeDraft.blocks[0]!.id).toBe(inserted.rowId);
      expect((await uses()).find(use => use.placementId === original.placementId)).toEqual(original);
      await expect.poll(() => pill.innerText()).toContain("2");
      for (const use of [inserted, original]) {
        await pill.click();
        const menu = page.getByRole("menu", { name: /Script locations for/ });
        await expect.poll(() => menu.getByRole("menuitem").count()).toBe(2);
        await page.evaluate(() => {
          document.addEventListener("vera:footage-jump", event => {
            document.documentElement.setAttribute("data-test-library-jump", (event as CustomEvent<{ use: { placementId: string } }>).detail.use.placementId);
          }, { once: true });
        });
        await menu.locator(`[data-fuseitem="${use.placementId}"]`).click();
        await expect.poll(() => page.locator("html").getAttribute("data-test-library-jump")).toBe(use.placementId);
      }
      await undo();
    }
    await choose(/In “Another row”, waiting for words/);
    await expect.poll(async () => (await uses()).length, { timeout: 15_000 }).toBe(2);
    expect((await uses()).find(use => use.placementId !== original.placementId)?.rowId).toBe(rows[2]);
    const waiting = (await documentNow()).activeDraft.blocks.find(row => row.id === rows[2]);
    expect(waiting?.type === "narration" && waiting.unattachedVisuals?.length).toBe(1);
    await undo();
    await caret(page, rows[2]!, 0, 7);
    await place.click();
    expect(await dialog.count()).toBe(0);
    await expect.poll(async () => (await uses()).length, { timeout: 15_000 }).toBe(2);
    const attached = (await documentNow()).activeDraft.blocks.find(row => row.id === rows[2]);
    expect(attached?.type === "narration" && attached.text).toBe("Another row");
    expect(attached?.type === "narration" && attached.unattachedVisuals?.length || 0).toBe(0);
    expect((await uses()).find(use => use.placementId !== original.placementId)?.rowId).toBe(rows[2]);
    await undo();

    const viewer = await open("viewer", "&panel=library");
    const viewCard = viewer.locator(`[data-z41-card="${candidate.id}"]`);
    await viewCard.waitFor();
    expect(await viewCard.locator("[data-fplace]").count()).toBe(0);
    expect(await viewCard.locator("[data-fpill]").count()).toBe(1);
  });
}, 180_000);

// #2227 visual verdict: only the four changed picture states and the
// corresponding live geometry/copy, not the earlier accepted journeys.
it("matches the five Library screenshot verdict corrections (#2227 verdict)", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=library");
    const candidate = researchCandidate();
    const card = page.locator(`[data-z41-card="${candidate.id}"]`);
    const side = page.locator("#next-side-panel");
    const script = page.locator("#next-page-scroller");
    const thumb = page.locator("[data-fp-thumb]");
    const picture = card.locator("[data-fthumb]");
    const place = card.locator("[data-fplace]");
    const pill = card.locator("[data-fpill]");
    const dialog = page.getByRole("dialog", { name: "Place in script" });
    const summary = dialog.locator("[data-placecount]");
    const gapCopy = "Places 1 Footage row with no narration, using the logged range.";
    const menu = page.getByRole("menu", { name: /Script locations for/ });
    const documentNow = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    const used = async () => indexResearchClipUsageV2(await documentNow())
      .find(item => item.clipId === candidate.id && item.researchProjectId === candidate.projectId)!.scriptUses;
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(viewport);
      await page.locator(`[data-fpanel][data-df-variant="${viewport.width}x${viewport.height}"]`).waitFor();
      await card.waitFor();
      await thumb.press("Home");
      for (let i = 0; i < 12; i++) await thumb.press("ArrowRight");
      expect(await thumb.inputValue()).toBe("60");
      const stackedGeometry = () => picture.evaluate(node => {
        const parent = node.parentElement!;
        const style = getComputedStyle(parent);
        const width = parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const box = node.getBoundingClientRect();
        return { widthError: Math.abs(box.width - width), ratioError: Math.abs(box.width / box.height - 16 / 9) };
      });
      await expect.poll(async () => (await stackedGeometry()).widthError).toBeLessThanOrEqual(1);
      expect((await stackedGeometry()).ratioError).toBeLessThan(0.03);
      await thumb.press("End");
      expect(await thumb.inputValue()).toBe("100");
      await expect.poll(async () => (await stackedGeometry()).widthError).toBeLessThanOrEqual(1);
      expect((await stackedGeometry()).ratioError).toBeLessThan(0.03);
      // evidence: thumb-100
      await thumb.press("Home");
      for (let i = 0; i < 8; i++) await thumb.press("ArrowRight");
      await side.evaluate(node => { node.scrollTop = 0; });
      await script.evaluate(node => { node.scrollTop = Math.min(80, node.scrollHeight - node.clientHeight); });
      const scriptTop = await script.evaluate(node => node.scrollTop);
      await card.locator("[data-flabadd]").evaluate(node => (node as HTMLElement).focus({ preventScroll: true }));
      await page.keyboard.press("Enter");
      const picker = card.locator("[data-flabpop]");
      await picker.waitFor();
      const clipped = () => picker.evaluate(node => {
        const panel = node.closest("#next-side-panel")!;
        const bounds = panel.getBoundingClientRect();
        const top = bounds.top + panel.clientTop;
        const rect = node.getBoundingClientRect();
        return Math.max(top - rect.top, rect.bottom - top - panel.clientHeight, 0);
      });
      await expect.poll(clipped).toBeLessThanOrEqual(1);
      expect(await script.evaluate(node => node.scrollTop)).toBe(scriptTop);
      expect(await picker.locator("[data-flabnew]").evaluate(node => node === document.activeElement)).toBe(true);
      // evidence: label
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });

      await caret(page, rows[2]!, 0, 0);
      await place.focus();
      await page.keyboard.press("Enter");
      await dialog.waitFor();
      expect(await dialog.getByText("Footage “Original notes”", { exact: true }).count()).toBe(1);
      const before = dialog.getByRole("radio", { name: /At the start, before/ });
      await before.check();
      expect(await summary.innerText()).toBe(gapCopy);
      expect(await before.evaluate(node => getComputedStyle(node).accentColor)).toBe("rgb(196, 155, 80)");
      // evidence: place
      await dialog.getByRole("radio", { name: /After/ }).first().check();
      expect(await summary.innerText()).toBe(gapCopy);
      await dialog.getByRole("radio", { name: "In “Another row”, waiting for words" }).check();
      expect(await summary.innerText()).toBe("Places footage in this row, waiting for words, using the logged range.");
      expect(await dialog.getByRole("radio", { name: /Attach to selected words.*Another/ }).count()).toBe(0);
      if ((await used()).length === 1) {
        await before.check();
        await dialog.locator("[data-placego]").click();
        await expect.poll(async () => (await used()).length, { timeout: 15_000 }).toBe(2);
      } else {
        await page.keyboard.press("Escape");
      }
      await dialog.waitFor({ state: "hidden" });
      await expect.poll(() => pill.innerText()).toContain("2");
      await pill.click();
      const blocks = (await documentNow()).activeDraft.blocks.filter(row => row.type !== "section");
      const actualUses = await used();
      await expect.poll(() => menu.getByRole("menuitem").count()).toBe(actualUses.length);
      for (const [i, use] of actualUses.entries()) {
        const rowNumber = blocks.findIndex(row => row.id === use.rowId) + 1;
        const item = menu.locator(`[data-fuseitem="${use.placementId}"]`);
        expect(await item.locator("span").first().innerText()).toBe(`Use ${i + 1} · row ${rowNumber}`);
        expect(await item.locator("span").last().innerText()).toBe("Visuals-only row");
      }
      // evidence: uses
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
    }
  }, quoteText, true);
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

it("saves a frame range when a clip is placed on words, so clicking it trims, and one Undo removes it (#2594)", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const [page, other] = await Promise.all([open("owner", "&panel=library"), open("editor")]);
    const documentNow = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    const row = (await documentNow()).activeDraft.blocks.find(block => block.id === rows[2]);
    if (row?.type !== "narration" || !row.tokens[0]) throw new Error("Missing fixture words");
    const placed = async () => {
      const target = (await documentNow()).activeDraft.blocks.find(block => block.id === row.id);
      const slot = target?.type === "narration" ? target.primaryVisualSequence?.slots.find(candidate =>
        candidate.kind === "content" && candidate.payload.kind === "visual" && candidate.payload.researchClip) : undefined;
      return slot?.kind === "content" && slot.payload.kind === "visual" ? slot.payload : undefined;
    };
    await caret(page, row.id, row.tokens[0].startOffset, row.tokens[0].endOffset);
    const place = page.locator(`[data-z41-card="${researchCandidate().id}"] [data-fplace]`);
    await expect.poll(() => place.innerText()).toMatch(/Add to selected words|too short/);
    await place.click();
    await expect.poll(async () => (await placed())?.frameBinding, { timeout: 30_000 })
      .toMatchObject({ loggedStartFrame: 0, loggedEndFrame: 8 });
    const payload = (await placed())!;
    expect(payload.selectedSourceRange).toEqual({ startFrame: 0, durationFrames: 8 });
    const card = `[data-z31-footage][data-z31-payload="${payload.payloadId}"]`;
    for (const viewer of [other, page]) {
      await viewer.locator(card).first().click({ timeout: 20_000 });
      await panel(viewer).waitFor();
      await expect.poll(() => range(viewer), { timeout: 20_000 }).toContain("Frames 0–8");
      expect(await panel(viewer).locator("[data-occurrence-bind]").isVisible()).toBe(false);
      await expect.poll(() => panel(viewer).locator("[data-occurrence-toggle]").isEnabled(), { timeout: 20_000 }).toBe(true);
    }
    await panel(page).locator("[data-occurrence-preview-close]").click();
    await panel(other).locator("[data-occurrence-preview-close]").click();
    await page.locator("[data-undo]").click();
    await expect.poll(placed, { timeout: 20_000 }).toBeUndefined();
    await expect.poll(() => other.locator(card).count(), { timeout: 20_000 }).toBe(0);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(async () => (await placed())?.frameBinding, { timeout: 30_000 }).toBeTruthy();
  });
}, 120_000);
it("prepares an unprepared clip on words when it is clicked, with no Bind step (#2594)", async () => {
  let payloadId = "";
  await footage(true, async ({ h, open }) => {
    const page = await open("owner");
    await page.locator(`[data-z31-footage][data-z31-payload="${payloadId}"]`).first().click({ timeout: 20_000 });
    await panel(page).waitFor();
    await expect.poll(() => range(page), { timeout: 30_000 }).toContain("Frames 0–8");
    expect(await panel(page).locator("[data-occurrence-bind]").isVisible()).toBe(false);
    const row = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks
      .find(block => block.type === "narration" && block.primaryVisualSequence?.slots.some(slot =>
        slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.payloadId === payloadId && slot.payload.frameBinding));
    expect(row).toBeDefined();
  }, quoteText, false, document => {
    const target = document.activeDraft.blocks.findLast(block => block.type === "narration" && block.tokens.length > 0);
    if (target?.type !== "narration") throw new Error("Missing narration");
    const inserted = insertResearchClipBrowserV2(document, researchCandidate(), {
      researchProjectId: researchCandidate().projectId, clipId: researchCandidate().id, clipVersion: researchCandidate().version,
      placement: { kind: "selected_words", rowId: target.id, expectedRowVersion: target.version,
        expectedSequenceVersion: target.primaryVisualSequence?.version ?? 0,
        startTokenId: target.tokens[0]!.id, endTokenId: target.tokens[0]!.id },
      expectedDocumentRevision: document.rowEditRevision ?? 0,
    });
    if (!inserted.ok) throw new Error(JSON.stringify(inserted.diagnostics));
    Object.assign(document, inserted.document);
    const slot = (document.activeDraft.blocks.find(block => block.id === target.id) as typeof target)
      .primaryVisualSequence!.slots.find(item => item.kind === "content" && item.payload.kind === "visual" && item.payload.researchClip);
    payloadId = slot?.kind === "content" && slot.payload.kind === "visual" ? slot.payload.payloadId : "";
  });
}, 120_000);
// A clip placed on the first word of the third row, as Library places it.
function placingOnWords(h: Fixture, page: Page, rowId: string) {
  const documentNow = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
  const narrated = async () => {
    const row = (await documentNow()).activeDraft.blocks.find(block => block.id === rowId);
    if (row?.type !== "narration") throw new Error("Missing fixture words");
    return row;
  };
  const onWords = async () => ((await narrated()).primaryVisualSequence?.slots ?? []).flatMap(slot =>
    slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.researchClip ? [slot.payload] : []);
  const place = async () => {
    const token = (await narrated()).tokens[0]!;
    await caret(page, rowId, token.startOffset, token.endOffset);
    const button = page.locator(`[data-z41-card="${researchCandidate().id}"] [data-fplace]`);
    await expect.poll(() => button.innerText()).toMatch(/Add to selected words|too short/);
    await button.click();
  };
  return { narrated, onWords, place };
}

it("Undo of a second clip over the same words brings the first back once (#2594)", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=library");
    const { narrated, onWords, place } = placingOnWords(h, page, rows[2]!);
    await place();
    await expect.poll(async () => (await onWords())[0]?.frameBinding, { timeout: 30_000 }).toBeTruthy();
    const first = (await onWords())[0]!.payloadId;
    await place();
    await expect.poll(async () => (await onWords()).filter(item => item.payloadId !== first && item.frameBinding).length,
      { timeout: 30_000 }).toBe(1);
    expect((await narrated()).unattachedVisuals?.map(item => item.payload.payloadId)).toContain(first);
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await onWords()).map(item => item.payloadId), { timeout: 20_000 }).toEqual([first]);
    expect((await narrated()).unattachedVisuals ?? []).toEqual([]);
    expect(await status(page)).toBe("");
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(async () => (await onWords()).filter(item => item.payloadId !== first && item.frameBinding).length,
      { timeout: 30_000 }).toBe(1);
  });
}, 120_000);

it("Undo still removes a placement whose preparation failed and was then bound by pressing Bind (#2594)", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=library");
    let failing = true, refused = 0;
    await page.route("**/authoring/research-media", route => {
      if (!failing || (route.request().postDataJSON() as { action?: string }).action !== "bind") return route.fallback();
      refused++;
      return route.fulfill({ status: 422, contentType: "application/json", body: '{"error":"research_media_unavailable"}' });
    });
    const { onWords, place } = placingOnWords(h, page, rows[2]!);
    await place();
    await expect.poll(() => refused, { timeout: 30_000 }).toBe(1);
    const payloadId = (await onWords())[0]!.payloadId;
    await page.locator(`[data-z31-footage][data-z31-payload="${payloadId}"]`).first().click({ timeout: 20_000 });
    await panel(page).waitFor();
    // Opening Footage tries once more by itself; that one fails too.
    await expect.poll(() => refused, { timeout: 30_000 }).toBe(2);
    const bind = panel(page).locator("[data-occurrence-bind]");
    await expect.poll(() => bind.isEnabled(), { timeout: 20_000 }).toBe(true);
    failing = false;
    await bind.click();
    await expect.poll(async () => (await onWords())[0]?.frameBinding, { timeout: 30_000 }).toBeTruthy();
    await expect.poll(() => range(page), { timeout: 20_000 }).toContain("Frames 0–8");
    await panel(page).locator("[data-occurrence-preview-close]").click();
    await page.locator("[data-undo]").click();
    await expect.poll(onWords, { timeout: 20_000 }).toEqual([]);
  });
}, 120_000);

it("Undo removes a placement whose footage was saved but whose answer never arrived (#2594)", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=library");
    let lost = 0;
    const replies: string[] = [];
    await page.route("**/authoring/research-media", async route => {
      if ((route.request().postDataJSON() as { action?: string }).action !== "bind") return route.fallback();
      // The browser adds these itself; a request replayed by the test needs them said.
      const asked = route.request();
      const reply = await route.fetch({ headers: { ...await asked.allHeaders(), origin: new URL(asked.url()).origin,
        "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" } });
      replies.push(`${reply.status()} ${await reply.text()}`.slice(0, 200));
      lost++;
      return route.abort();
    });
    const { onWords, place } = placingOnWords(h, page, rows[2]!);
    await place();
    await expect.poll(() => lost, { timeout: 30_000 }).toBe(1);
    expect(replies[0]).toMatch(/^200 /u);
    await expect.poll(async () => (await onWords())[0]?.frameBinding, { timeout: 20_000 }).toBeTruthy();
    await page.locator("[data-undo]").click();
    await expect.poll(onWords, { timeout: 20_000 }).toEqual([]);
  });
}, 120_000);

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

it("#2569/#2570 changes verified standalone sound for two signed-in writers without undoing the other writer's words", async () => {
  await footage(true, async ({ h, rows, open, errors }) => {
    const [a, b] = await Promise.all([open("owner"), open("editor")]);
    const selector = `[data-z31-footage][data-z31-placement="${rows[1]}"]`;
    const sound = (page: Page) => page.locator(selector).locator("[data-z31-sound]").innerText();
    const trigger = (page: Page) => page.locator(selector).locator("[data-vmore]");
    const choose = async (page: Page, name: "Full sound" | "No sound") => {
      await page.locator(selector).hover();
      await trigger(page).click();
      const menu = page.locator("[data-menu-pop]");
      const choice = menu.getByRole("menuitemradio", { name, exact: true });
      await expect.poll(() => choice.getAttribute("aria-disabled"), { timeout: 30_000 }).not.toBe("true");
      await choice.click();
      await menu.waitFor({ state: "hidden" });
    };
    const policy = async () => (await saved(h)).payload.audioPolicy;
    expect(await policy()).toBe("full");
    await choose(a, "No sound");
    await expect.poll(policy, { timeout: 20_000 }).toBe("mute");
    await expect.poll(() => sound(b), { timeout: 20_000 }).toBe("No sound");
    // Change the clip back while another signed-in writer edits a different row.
    await caret(b, rows[0]!, 0);
    await Promise.all([choose(a, "Full sound"), b.keyboard.type("Oh ")]);
    await expect.poll(policy, { timeout: 30_000 }).toBe("full");
    await expect.poll(() => sound(b), { timeout: 20_000 }).toBe("Full sound");
    await expect.poll(async () => (await savedTexts(h))[0], { timeout: 20_000 }).toMatch(/^Oh /u);
    await a.locator("[data-undo]").click();
    await expect.poll(policy, { timeout: 30_000 }).toBe("mute");
    await expect.poll(() => sound(b), { timeout: 20_000 }).toBe("No sound");
    await expect.poll(async () => (await savedTexts(h))[0], { timeout: 20_000 }).toMatch(/^Oh /u);
    await a.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(policy, { timeout: 30_000 }).toBe("full");
    await b.reload();
    await expect.poll(() => sound(b), { timeout: 20_000 }).toBe("Full sound");
    const viewer = await open("viewer");
    await expect.poll(() => sound(viewer), { timeout: 20_000 }).toBe("Full sound");
    expect(await trigger(viewer).count()).toBe(0);
    expect(errors).toEqual([]);
  });
}, 180_000);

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
    const adding = card.locator("[data-q30place]").click();
    await caret(b, rows[2]!, 11);
    const typing = b.keyboard.type(" and B types on", { delay: 40 });
    await adding;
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

// #2240: real signed-in authoring, the protected review endpoint, and durable
// document reads. Only the Research catalog is synthetic and mutable.
it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
  "#2240 restores an exact quote cue, requires changed wording choices, and marks removal ($width x $height)", async viewport => {
    const review = { version: quote.itemVersion, text: quoteText, removed: false };
    await footage(true, async ({ h, rows, open }) => {
      const a = await open("owner", "&panel=library", page => page.setViewportSize(viewport));
      const read = () => h.documents.getDocument(h.projectId, h.actors.owner!);
      const rowOf = (document: ScriptDocumentV2) => {
        const row = document.activeDraft.blocks.find(block => block.id === rows[0]);
        if (row?.type !== "narration") throw new Error("Missing original narration");
        return row;
      };
      const initial = rowOf((await read()).document);
      const word = initial.tokens[0]!;
      const poll = { timeout: 20_000 };
      const box = async () => rowOf((await read()).document).overlayEvents.find(event => event.quoteBox);
      const parked = async () => (await read()).document.stashResearchItems?.find(item => item.kind === "quote");
      const capture = async (name: string) => {
        if (!process.env.VERA_2240_CAPTURE_DIR) return;
        const folder = join(process.env.VERA_2240_CAPTURE_DIR, viewport.width + "x" + viewport.height);
        await mkdir(folder, { recursive: true });
        await a.screenshot({ path: join(folder, name + ".png"), animations: "disabled" });
      };
      const ready = async () => {
        await a.goto(h.origin + "/next/?project=" + h.projectId + "&panel=stash&stash-view=script");
        await a.locator('#next-frame[data-state="ready"]').waitFor();
      };
      await caret(a, initial.id, word.startOffset, word.endOffset);
      const libraryQuote = a.locator(`[data-z42-card="${quote.itemId}"]`);
      await attachLibraryQuoteDirect(a, libraryQuote.locator("[data-q30place]"));
      await expect.poll(async () => !!await box(), poll).toBe(true);
      const original = (await box())!;
      const graphic = a.locator(`[data-z33-card="${original.id}"]`);
      await graphic.hover();
      await graphic.locator("[data-vmore]").click();
      await a.locator('[data-menu-pop] [data-z51-action="stash"]').click();
      await expect.poll(parked, poll).toMatchObject({
        originalQuoteCue: { rowId: initial.id, startTokenId: word.id, endTokenId: word.id, tokenIds: [word.id] },
        quote: { displayText: quoteText, speakerName: quote.speakerName, speakerTitle: quote.speakerTitle, citationText },
      });
      expect(await box()).toBeUndefined();
      const item = await parked();
      if (item?.kind !== "quote") throw new Error("Missing compact quote");
      await ready();
      const restore = a.locator(`[data-xrestore="${item.id}"]`);
      await restore.waitFor();
      expect(await restore.innerText()).toBe("Restore");
      await capture("01-original-cue");
      const assertPlaced = async (text: string, version: number, removed = false) => {
        await expect.poll(async () => (await box())?.quoteBox, poll).toMatchObject({
          researchQuoteId: quote.itemId, researchQuoteVersion: version, displayText: text,
          speakerName: quote.speakerName, speakerTitle: quote.speakerTitle, citationText,
        });
        const placed = (await box())!;
        expect(placed.quoteBox?.sourceRemoved === true).toBe(removed);
        expect(placed.timing).toMatchObject({
          start: { anchor: { tokenId: word.id } }, end: { anchor: { tokenId: word.id } },
        });
        expect(rowOf((await read()).document).tokens).toEqual(initial.tokens);
        expect((await read()).document.activeDraft.blocks.map(row => row.id)).toEqual(rows);
        expect(await parked()).toBeUndefined();
      };
      const undo = async () => {
        const beforeUndo = await read();
        await a.locator("[data-undo]").click();
        await expect.poll(parked, poll).toEqual(item);
        expect(await box()).toBeUndefined();
        expect((await read()).revision).toBe(beforeUndo.revision + 1);
      };
      const before = await read();
      await restore.click();
      await assertPlaced(quoteText, quote.itemVersion);
      expect((await read()).revision).toBe(before.revision + 1);
      await undo();
      // A second mount sees the same original cue, not a browser-only cache.
      await ready();
      const stashed = await read();
      review.version++;
      review.text = "Research revised the wording.";
      await restore.click();
      const notice = a.locator("[data-z68-research-notice]");
      await notice.waitFor();
      expect(await notice.innerText()).toContain(review.text);
      expect(await notice.innerText()).toContain(quoteText);
      await capture("02-changed-before-choice");
      await notice.getByRole("button", { name: "Cancel", exact: true }).click();
      expect(await read()).toEqual(stashed);
      await restore.click();
      await notice.getByRole("button", { name: "Keep this text", exact: true }).click();
      await assertPlaced(quoteText, quote.itemVersion);
      await capture("03-keep");
      await undo();
      await restore.click();
      await notice.waitFor();
      const placeRequest = a.waitForRequest(request => request.url().endsWith("/authoring/research-stash") &&
        request.method() === "POST" && (request.postDataJSON() as { action?: string } | null)?.action === "place");
      void placeRequest.catch(() => undefined);
      await notice.getByRole("button", { name: "Use current text", exact: true }).click();
      const validBody = (await placeRequest).postDataJSON() as Record<string, unknown> & { placement: Record<string, unknown> };
      await assertPlaced(review.text, review.version);
      await capture("04-current");
      await undo();
      const viewer = await open("viewer", "&panel=stash&stash-view=script", page => page.setViewportSize(viewport));
      await viewer.locator(`[data-sitem="${item.id}"]`).waitFor();
      expect(await viewer.locator("[data-xrestore], [data-z68-menu]").count()).toBe(0);
      const viewerHead = await read();
      const refusal = await h.request("/authoring/research-stash", "viewer", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...validBody, document: viewerHead.document,
          expectedDocumentRevision: viewerHead.document.rowEditRevision ?? 0,
          placement: { ...validBody.placement, expectedRowVersion: rowOf(viewerHead.document).version,
            expectedSequenceVersion: rowOf(viewerHead.document).primaryVisualSequence!.version } }),
      });
      expect(refusal.status).toBe(403);
      expect(await read()).toEqual(viewerHead);
      review.removed = true;
      await restore.click();
      await notice.waitFor();
      expect(await notice.innerText()).toContain("Removed from Research");
      await capture("05-removed-notice");
      await notice.getByRole("button", { name: "Restore", exact: true }).click();
      await assertPlaced(quoteText, quote.itemVersion, true);
      await ready();
      await a.locator("[data-z33-removed-marker]").waitFor();
      expect(await a.locator("[data-z33-removed-marker]").innerText()).toBe("Removed from Research");
      await assertPlaced(quoteText, quote.itemVersion, true);
      await capture("06-removed-restored-reloaded");
    }, quoteText, false, undefined, undefined, undefined, [], review);
  }, 180_000);

it("#2240 places a Library quote saved in Stash from the signed-in classic editor", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const a = await open("owner");
    const head = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    await a.goto(h.origin + "/classic?project=" + h.projectId);
    // A live edit puts collaboration stamps on the saved head that the page's own copy does not have.
    const editor = a.locator(`[data-row-id="${rows[0]}"] [data-narration-editor]`);
    await editor.click();
    await editor.press("End");
    await editor.press("!");
    await expect.poll(async () => (await head()).liveHeadSequence, { timeout: 20_000 }).toBeGreaterThan(0);
    await a.getByRole("button", { name: "Stash", exact: true }).click();
    await a.locator("[data-stash-research-id]").getByRole("button", { name: "Place quote at gap" }).click();
    await expect.poll(async () => (await head()).stashResearchItems?.length ?? 0, { timeout: 20_000 }).toBe(0);
    expect((await head()).activeDraft.blocks.some(row => row.type === "narration" &&
      row.overlayEvents.some(event => event.quoteBox?.researchQuoteId === quote.itemId))).toBe(true);
  }, quoteText, false, document => {
    document.stashResearchItems = [{ id: randomUUID(), kind: "quote", sectionId: null, noteRowId: null, background: null,
      quote: { researchProjectId: researchCandidate().projectId, researchSourceId: quote.sourceId, researchQuoteId: quote.itemId,
        researchQuoteVersion: quote.itemVersion, spokenText: quote.text, displayText: quote.displayText, speakerName: quote.speakerName,
        speakerTitle: quote.speakerTitle, citationText: quote.citationText, italicSpan: quote.italicSpan, templateRevision: "ev24-quote-box/v1" } }];
  });
}, 120_000);

it("#2240 Sorting requires a reviewed quote choice, keeps preview private, and rejects a changed source at Accept", async () => {
  const review = { version: quote.itemVersion, text: quoteText, removed: false };
  await footage(true, async ({ h, rows, open }) => {
    const a = await open("owner", "&panel=library");
    const read = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const initial = (await read()).document.activeDraft.blocks[0];
    if (initial?.type !== "narration") throw new Error("Missing original narration");
    const word = initial.tokens[0]!, poll = { timeout: 20_000 };
    const parked = async () => (await read()).document.stashResearchItems?.find(item => item.kind === "quote");
    await caret(a, initial.id, word.startOffset, word.endOffset);
    await attachLibraryQuoteDirect(a, a.locator(`[data-z42-card="${quote.itemId}"] [data-q30place]`));
    const graphic = a.locator("[data-z33-card][data-z33-kind=overlay]").first();
    await graphic.hover();
    await graphic.locator("[data-vmore]").click();
    await a.locator('[data-menu-pop] [data-z51-action="stash"]').click();
    await expect.poll(parked, poll).toMatchObject({ originalQuoteCue: { rowId: initial.id, tokenIds: [word.id] } });
    const item = (await parked())!;
    const ready = async () => {
      await a.goto(h.origin + "/next/?project=" + h.projectId + "&panel=stash&stash-view=script");
      await a.locator('#next-frame[data-state="ready"]').waitFor();
    };
    // An authorized fixture edit removes the historical row, not the saved quote.
    const old = await read(), lost = structuredClone(old.document);
    lost.activeDraft.blocks = lost.activeDraft.blocks.filter(row => row.id !== initial.id);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: old.revision, clientMutationId: randomUUID(), document: lost,
    });
    await ready();
    const restore = a.locator(`[data-xrestore="${item.id}"]`);
    await restore.waitFor();
    expect(await restore.innerText()).toBe("Restore in Sorting…");
    const destination = lost.activeDraft.blocks.find(row => row.id === rows[2]);
    if (destination?.type !== "narration") throw new Error("Missing destination");
    const peer = await open("editor", "&panel=stash&stash-view=script");
    review.version++;
    review.text = "Changed after stashing.";
    const notice = a.locator("[data-z68-research-notice]");
    const dialog = a.locator("[data-z56-dialog][open]");
    const stage = async (choice: "Use current text" | "Keep this text") => {
      const before = await read();
      await restore.click();
      await notice.waitFor();
      expect(await read()).toEqual(before);
      await notice.getByRole("button", { name: choice, exact: true }).click();
      await dialog.locator("[data-extra-attach-row]").filter({ hasText: destination.text }).click();
      const selects = dialog.locator("[data-extra-word-picker] select");
      await selects.nth(0).selectOption(destination.tokens[0]!.id);
      await selects.nth(1).selectOption(destination.tokens[1]!.id);
      await dialog.getByRole("button", { name: "Attach to these words" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(await read()).toEqual(before);
      await a.locator("[data-oback]").click();
    };
    const discard = async () => {
      a.once("dialog", prompt => prompt.accept());
      await a.locator("[data-odiscardall]").click();
      await restore.waitFor();
    };
    const before = await read();
    await stage("Keep this text");
    await discard();
    expect(await read()).toEqual(before);
    await stage("Use current text");
    review.version++;
    review.text = "Changed again during preview.";
    const denied = a.waitForResponse(response => response.url().endsWith("/sorting-trial") &&
      (response.request().postDataJSON() as { action?: string } | null)?.action === "accept");
    void denied.catch(() => undefined);
    await a.locator("[data-oaccept]").click();
    expect((await denied).status()).toBe(409);
    expect(await read()).toEqual(before);
    // Return to a fresh trial only after explicitly discarding the refused one.
    await a.locator("[data-odiscardall]").waitFor();
    await discard();
    const placed = async () => {
      const row = (await read()).document.activeDraft.blocks.find(block => block.id === destination.id);
      return row?.type === "narration" ? row.overlayEvents.find(event => event.quoteBox) : undefined;
    };
    await stage("Use current text");
    await a.locator("[data-oaccept]").click();
    await expect.poll(placed, poll).toMatchObject({
      quoteBox: { displayText: review.text, researchQuoteVersion: review.version },
      timing: { start: { anchor: { tokenId: destination.tokens[0]!.id } }, end: { anchor: { tokenId: destination.tokens[1]!.id } } },
    });
    expect(await parked()).toBeUndefined();
    await a.locator("[data-undo]").click();
    await expect.poll(parked, poll).toEqual(item);
    await restore.waitFor();
    await stage("Keep this text");
    await caret(peer, rows[3]!, 9);
    await peer.keyboard.type(" peer");
    await expect.poll(() => savedTexts(h), poll).toContain("Peer text peer");
    await a.locator("[data-oaccept]").click();
    await expect.poll(placed, poll).toMatchObject({
      quoteBox: { displayText: quoteText, researchQuoteVersion: quote.itemVersion },
      timing: { start: { anchor: { tokenId: destination.tokens[0]!.id } }, end: { anchor: { tokenId: destination.tokens[1]!.id } } },
    });
    expect(await parked()).toBeUndefined();
    expect(await savedTexts(h)).toContain("Peer text peer");
    await a.locator("[data-undo]").click();
    await expect.poll(parked, poll).toEqual(item);
    expect(await placed()).toBeUndefined();
    expect(await savedTexts(h)).toContain("Peer text peer");
    await restore.waitFor();
    await stage("Keep this text");
    // A peer editing the chosen destination invalidates this private trial,
    // rather than allowing the earlier reviewed transfer to land on new words.
    await caret(peer, destination.id, 0, destination.tokens[0]!.endOffset);
    await peer.keyboard.type("Different");
    await expect.poll(() => savedTexts(h), poll).toContain("Different row");
    // A choice made on the open exit dialog must re-check the latest trial
    // state. If a collaborator's change arrived after it opened, the existing
    // guard replaces Accept with Abandon; it must not accept the old choice.
    if (await a.locator("[data-oaccept]").count()) await a.locator("[data-oaccept]").click();
    await a.locator("[data-odiscardall]").filter({ hasText: "Abandon and reload" }).waitFor();
    expect(await a.locator("[data-oaccept]").count()).toBe(0);
    expect(await parked()).toEqual(item);
    expect(await placed()).toBeUndefined();
    await discard();
  }, quoteText, false, document => { document.activeDraft.blocks.push(narration("Peer text")); },
  undefined, undefined, [], review);
}, 180_000);

it("#2240 accepts a reviewed quote and changed Research clip range atomically in one Sorting trial", async () => {
  const review = { version: quote.itemVersion, text: quoteText, removed: false };
  const rangeState = { current: researchCandidate() };
  let clipId = "";
  await footage(true, async ({ h, rows, open }) => {
    // Register before navigation; installing a route on a busy live page can race the POST.
    let lateChange: (() => void) | undefined;
    const page = await open("owner", "&panel=library", async page => {
      await page.route("**/research-choices/" + clipId, async route => {
        if (route.request().method() === "POST" && lateChange) {
          const change = lateChange;
          lateChange = undefined;
          change();
        }
        await route.continue();
      });
    });
    const read = () => h.documents.getDocument(h.projectId, h.actors.owner!);
    const initial = (await read()).document.activeDraft.blocks[0];
    if (initial?.type !== "narration") throw new Error("Missing original narration");
    const word = initial.tokens[0]!, poll = { timeout: 20_000 };
    const parked = async () => (await read()).document.stashResearchItems?.find(item => item.kind === "quote");
    await caret(page, initial.id, word.startOffset, word.endOffset);
    await attachLibraryQuoteDirect(page, page.locator(`[data-z42-card="${quote.itemId}"] [data-q30place]`));
    const graphic = page.locator("[data-z33-card][data-z33-kind=overlay]").first();
    await graphic.hover();
    await graphic.locator("[data-vmore]").click();
    await page.locator('[data-menu-pop] [data-z51-action="stash"]').click();
    await expect.poll(parked, poll).toMatchObject({ originalQuoteCue: { rowId: initial.id, tokenIds: [word.id] } });
    const item = (await parked())!;
    const old = await read(), lost = structuredClone(old.document);
    lost.activeDraft.blocks = lost.activeDraft.blocks.filter(row => row.id !== initial.id);
    await h.documents.putDocument(h.projectId, h.actors.owner!, {
      expectedRevision: old.revision, clientMutationId: randomUUID(), document: lost,
    });
    const destination = lost.activeDraft.blocks.find(row => row.id === rows[1]);
    if (destination?.type !== "narration") throw new Error("Missing quote destination");
    const address = h.origin + "/next/?project=" + h.projectId + "&panel=stash&stash-view=script";
    const ready = async () => {
      await page.goto(address);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
    };
    await ready();
    review.version++;
    review.text = "The newly reviewed quote.";
    const oldRange = rangeState.current;
    rangeState.current = { ...oldRange, version: oldRange.version + 1,
      selection: { ...oldRange.selection, transcriptStartMs: 11000, transcriptEndMs: 14000,
        exportStartMs: 10500, exportEndMs: 14500 } };
    const changed = rangeState.current;
    const before = await read();
    const quoteRestore = page.locator(`[data-xrestore="${item.id}"]`);
    const clipRestore = page.locator(`[data-xrestore="${clipId}"]`);
    const dialog = page.locator("[data-z56-dialog][open]");
    const stage = async () => {
      await quoteRestore.click();
      await page.locator("[data-z68-research-notice]").getByRole("button", { name: "Use current text", exact: true }).click();
      await dialog.locator("[data-extra-attach-row]").filter({ hasText: destination.text }).click();
      const selects = dialog.locator("[data-extra-word-picker] select");
      await selects.nth(0).selectOption(destination.tokens[0]!.id);
      await selects.nth(1).selectOption(destination.tokens[1]!.id);
      await dialog.getByRole("button", { name: "Attach to these words" }).click();
      await dialog.waitFor({ state: "detached" });
      await clipRestore.click();
      await page.locator('[data-z68-research-choice="update"]').click();
      await dialog.getByRole("button", { name: /^Create visual-only row · / }).last().click();
      await dialog.waitFor({ state: "detached" });
      expect(await read()).toEqual(before);
      await page.locator("[data-oback]").click();
    };
    const accept = page.locator("[data-oaccept]");
    const discard = async () => {
      page.once("dialog", prompt => prompt.accept());
      await page.locator("[data-odiscardall]").click();
      await quoteRestore.waitFor();
      expect(await read()).toEqual(before);
    };
    const rangeSave = (response: PlaywrightResponse) => response.url().endsWith("/research-choices/" + clipId) &&
      response.request().method() === "POST";
    // Change the quote AFTER the stateless Sorting accept replay, just before
    // the trusted clip-range transaction. Neither transfer may be committed.
    await stage();
    const reviewedText = review.text;
    // Keep the version unchanged: the proof must bind the reviewed content too.
    lateChange = () => { review.text = "Changed between replay and the durable save."; };
    const refusedQuote = page.waitForResponse(rangeSave);
    void refusedQuote.catch(() => undefined);
    await accept.click();
    expect((await refusedQuote).status()).toBe(409);
    await accept.waitFor();
    await expect.poll(() => accept.isEnabled(), poll).toBe(true);
    expect(await read()).toEqual(before);
    await discard();
    // New quote choice is now required. The clip changes at the same late
    // boundary on the next attempt, which must refuse the entire transaction.
    review.text = reviewedText;
    await stage();
    lateChange = () => { rangeState.current = { ...changed, version: changed.version + 1 }; };
    const refusedRange = page.waitForResponse(rangeSave);
    void refusedRange.catch(() => undefined);
    await accept.click();
    expect((await refusedRange).status()).toBe(409);
    await expect.poll(() => accept.isEnabled(), poll).toBe(true);
    expect(await read()).toEqual(before);
    await discard();
    // Review the current versions again and land both transfers in one revision.
    await stage();
    const accepted = page.waitForResponse(rangeSave);
    void accepted.catch(() => undefined);
    await accept.click();
    expect((await accepted).status()).toBe(200);
    await dialog.waitFor({ state: "detached" });
    await expect.poll(async () => (await read()).revision, poll).toBe(before.revision + 1);
    const saved = await read();
    expect(saved.document.stashResearchItems ?? []).toEqual([]);
    expect(saved.document.stash ?? []).toEqual([]);
    const row = saved.document.activeDraft.blocks.find(block => block.id === destination.id);
    expect(row?.type === "narration" && row.overlayEvents.find(event => event.quoteBox)).toMatchObject({
      quoteBox: { displayText: review.text, researchQuoteVersion: review.version },
      timing: { start: { anchor: { tokenId: destination.tokens[0]!.id } },
        end: { anchor: { tokenId: destination.tokens[1]!.id } } },
    });
    expect(saved.document.activeDraft.blocks.find(block => block.id === clipId)).toMatchObject({
      type: "visual_only", researchClip: { clipVersion: rangeState.current.version,
        loggedSelection: { exportStartMs: 10500, exportEndMs: 14500 } },
    });
    const reader = await open("editor", "&panel=stash&stash-view=script");
    await reader.locator(`[data-rowid="${clipId}"]`).first().waitFor();
    expect(await reader.locator(`[data-xrestore="${item.id}"], [data-xrestore="${clipId}"]`).count()).toBe(0);
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await read()).document.stashResearchItems, poll).toEqual(before.document.stashResearchItems);
    const undone = await read();
    expect(undone.revision).toBe(saved.revision + 1);
    expect(undone.document.activeDraft).toEqual(before.document.activeDraft);
    expect(undone.document.stash).toEqual(before.document.stash);
    await ready();
    await quoteRestore.waitFor();
    await clipRestore.waitFor();
  }, quoteText, false, document => {
    const clip = document.activeDraft.blocks.splice(1, 1)[0];
    if (clip?.type !== "visual_only") throw new Error("Missing fixture clip");
    clipId = clip.id;
    expect(clip.visualOnlyTiming?.selectedSourceRange).toBeDefined();
    document.stash = [{ id: randomUUID(), rows: [clip], supportingItems: [],
      originalGap: { sectionId: null, afterRowId: document.activeDraft.blocks[0]!.id, beforeRowId: document.activeDraft.blocks[1]!.id } }];
    document.stashOutline = [{ rowId: clip.id, kind: "clip", parentRowId: null, sectionId: null }];
  }, undefined, undefined, [], review, rangeState);
}, 180_000);

it("#2249 Graphic > EV24 Quote Box picks a saved quote for the original words, with cancel, Undo and unavailable template", async () => {
  const projectRevisionId = "revision_" + "b".repeat(24);
  const settingSha256 = "sha256:" + "c".repeat(64);
  let templateAvailable = true;
  await footage(true, async ({ h, rows, open, errors }) => {
    await h.documents.putSettings(h.projectId, h.actors.owner!, { expectedSettingsRevision: 0, clientMutationId: randomUUID(),
      settings: { schemaVersion: "authoring-project-settings/v2", id: randomUUID(), projectId: h.projectId,
        version: 1, settingsHash: "sha256:" + "a".repeat(64), quoteTemplateProjectRevisionId: projectRevisionId } });
    // Closed-Library startup waits for the hidden count read (whose own
    // deadline is 60 s). This workflow test is not a startup speed test.
    // Allow that bounded setup to settle, then restore the ordinary 10 s
    // interaction default. Explicit assertion/poll deadlines stay unchanged.
    let openingPage: Page | undefined;
    let countRead = "not observed";
    const page = await open("editor", "&panel=closed", opening => {
      openingPage = opening;
      opening.setDefaultTimeout(75_000);
      opening.on("request", request => {
        if (new URL(request.url()).pathname.endsWith("/library-counts")) countRead = "pending";
      });
      opening.on("response", response => {
        if (new URL(response.url()).pathname.endsWith("/library-counts")) countRead = `HTTP ${response.status()}`;
      });
      opening.on("requestfailed", request => {
        if (new URL(request.url()).pathname.endsWith("/library-counts")) countRead = request.failure()?.errorText ?? "failed";
      });
      return Promise.resolve();
    }).catch(async (error: unknown) => {
      const state = await openingPage?.locator("#next-frame").getAttribute("data-state", { timeout: 1_000 }).catch(() => "unavailable");
      throw new Error(`Closed Library startup: frame=${state ?? "missing"}; count read=${countRead}; page errors=${JSON.stringify(errors)}`, { cause: error });
    });
    page.setDefaultTimeout(10_000);
    const before = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    const row = before.activeDraft.blocks.find(block => block.id === rows[0])!;
    if (row.type !== "narration") throw new Error("Missing narration");
    const token = row.tokens[0]!;
    const read = async () => {
      const document = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
      const current = document.activeDraft.blocks.find(block => block.id === row.id);
      if (current?.type !== "narration") throw new Error("Missing narration");
      return { text: current.text, tokens: current.tokens, boxes: current.overlayEvents.filter(event => event.quoteBox) };
    };
    const choose = async () => {
      await caret(page, row.id, token.startOffset, token.endOffset);
      await prose(page, row.id).dispatchEvent("mouseup");
      await page.locator('[data-cmt-selbtn="visual"]').click();
      await page.locator('[data-z51-selection-menu] [data-z51-action="select:graphic"]').click();
      // Before #2249 this exact menu item is absent.
      await page.getByRole("menuitem", { name: /EV24 Quote Box/ }).click();
      await page.locator("[data-z51-quote-picker]").waitFor();
    };
    const card = page.locator(`[data-z42-card="${quote.itemId}"]`);
    await choose();
    await page.locator("[data-z51-quote-picker]").getByRole("button", { name: "Cancel" }).click();
    expect(await read()).toEqual({ text: row.text, tokens: row.tokens, boxes: [] });
    await choose();
    // Moving the native caret to a different row must not retarget the picker.
    await caret(page, rows[2]!, 0);
    await card.locator("[data-q30place]").click();
    expect(await page.locator("[data-q30destlabel]").innerText()).toBe("Attach quote · narration unchanged");
    await page.locator("[data-q30cancel]").click();
    await page.locator("[data-z51-quote-picker]").waitFor({ state: "hidden" });
    expect(await read()).toEqual({ text: row.text, tokens: row.tokens, boxes: [] });
    await choose();
    await caret(page, rows[2]!, 0);
    await card.locator("[data-q30place]").click();
    await page.locator("[data-q30go]").click();
    await expect.poll(async () => (await read()).boxes.length, { timeout: 15_000 }).toBe(1);
    const placed = await read();
    expect(placed.text).toBe(row.text);
    expect(placed.tokens).toEqual(row.tokens);
    expect(placed.boxes[0]).toMatchObject({
      timing: { start: { anchor: { tokenId: token.id } }, end: { anchor: { tokenId: token.id } } },
      quoteBox: { researchQuoteId: quote.itemId, displayText: quoteText, speakerName: quote.speakerName,
        speakerTitle: quote.speakerTitle, citationText, templateProjectRevisionId: projectRevisionId, templateRevision: settingSha256 },
    });
    const backgroundId = placed.boxes[0]!.quoteBox!.backgroundPayloadId;
    const savedRow = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.find(block => block.id === row.id);
    expect(savedRow?.type === "narration" && savedRow.primaryVisualSequence?.slots.some(slot =>
      slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.payloadId === backgroundId)).toBe(true);
    await page.locator("[data-undo]").click();
    await expect.poll(read, { timeout: 15_000 }).toEqual({ text: row.text, tokens: row.tokens, boxes: [] });
    templateAvailable = false;
    await choose();
    await card.locator("[data-q30place]").click();
    await page.locator("[data-q30go]").click();
    await expect.poll(() => status(page)).toContain("The saved quote template is unavailable");
    expect(await read()).toEqual({ text: row.text, tokens: row.tokens, boxes: [] });
    const viewer = await open("viewer", "&panel=library");
    const viewCard = viewer.locator(`[data-z42-card="${quote.itemId}"]`);
    await viewCard.waitFor();
    expect(await viewCard.locator("[data-q30place]").count()).toBe(0);
    expect(await prose(viewer, row.id).getAttribute("contenteditable")).not.toBe("true");
    expect(await viewer.locator("[data-z51-quote-picker]").count()).toBe(0);
  }, quoteText, false, undefined, undefined, { listSelectableQuoteTemplates: (_actor, projectId) => ({ ok: true,
    value: templateAvailable ? [{ projectId, projectRevisionId, settingSha256, displayName: "Synthetic configured quote",
      revisionLabel: "2", attribution: "separate" }] : [] }) });
}, 120_000);

it("#2249 keeps the words chosen for EV24 Quote Box while switching between quotes, until cancel, Escape or a placement", async () => {
  // Logged later, so it is listed above the first quote and clear of its confirmation.
  const other = { ...quote, itemId: randomUUID(), sourceId: randomUUID(), text: "The harbor kept its secret.",
    displayText: "The harbor kept its secret.", createdAt: "2026-11-26T16:00:00.000Z" };
  const projectRevisionId = "revision_" + "b".repeat(24), settingSha256 = "sha256:" + "c".repeat(64);
  let templateAvailable = true;
  await footage(true, async ({ h, rows, open }) => {
    await h.documents.putSettings(h.projectId, h.actors.owner!, { expectedSettingsRevision: 0, clientMutationId: randomUUID(),
      settings: { schemaVersion: "authoring-project-settings/v2", id: randomUUID(), projectId: h.projectId,
        version: 1, settingsHash: "sha256:" + "a".repeat(64), quoteTemplateProjectRevisionId: projectRevisionId } });
    const page = await open("editor", "&panel=library");
    page.on("dialog", dialog => { void dialog.accept(); });
    const chosen = rows[0]!, elsewhere = rows[2]!;
    const picker = page.locator("[data-z51-quote-picker]"), dialog = page.locator("[data-q30dlg]");
    const label = page.locator("[data-q30destlabel]"), describes = page.locator("[data-z54-destination]");
    const press = (id: string) => page.locator(`[data-z42-card="${id}"] [data-q30place]`).click();
    await page.locator(`[data-z42-card="${other.itemId}"]`).waitFor({ timeout: 20_000 });
    const read = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks
      .map(row => row.type !== "narration" ? row.type : { id: row.id, text: row.text, boxes: row.overlayEvents.flatMap(event =>
        event.quoteBox ? [[event.quoteBox.researchQuoteId, event.timing.start, event.timing.end]] : []) });
    const word = async () => {
      const row = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.find(item => item.id === chosen);
      if (row?.type !== "narration") throw new Error("Missing narration");
      return row.tokens[0]!;
    };
    const before = await read(), token = await word();
    /** Choose the words, open the picker, then leave the caret at the start of another row. */
    const choose = async () => {
      const { startOffset, endOffset } = await word();
      await caret(page, chosen, startOffset, endOffset);
      await prose(page, chosen).dispatchEvent("mouseup");
      await page.locator('[data-cmt-selbtn="visual"]').click();
      await page.locator('[data-z51-selection-menu] [data-z51-action="select:graphic"]').click();
      await page.getByRole("menuitem", { name: /EV24 Quote Box/ }).click();
      await picker.waitFor();
      await caret(page, elsewhere, 0);
    };
    const onChosenWords = async (value = token.value) => {
      await dialog.waitFor();
      expect(await label.innerText()).toBe("Attach quote · narration unchanged");
      expect(await describes.innerText()).toContain(`on “${value}” (1 word)`);
      expect(await picker.count()).toBe(1);
    };

    // The picker shows every saved quote, even when the Library's From filter (#1259) was hiding them.
    await page.locator("[data-fp-from]").selectOption("this");
    await page.locator(`[data-z42-card="${other.itemId}"]`).waitFor({ state: "hidden" });

    // The review finding: a second visible quote closes the first confirmation.
    await choose();
    await press(quote.itemId);
    await onChosenWords();
    await press(other.itemId);
    await onChosenWords();
    expect(await dialog.innerText()).toContain(other.displayText);
    await press(quote.itemId);
    await onChosenWords();

    // Clicking elsewhere closes only the confirmation.
    await prose(page, elsewhere).click();
    await dialog.waitFor({ state: "detached" });
    expect(await picker.count()).toBe(1);
    await caret(page, elsewhere, 0);
    await press(other.itemId);
    await onChosenWords();

    // Cancel and Escape let the words go: the next quote is an ordinary one for the caret.
    for (const leave of [() => page.locator("[data-q30cancel]").click(), () => page.keyboard.press("Escape")]) {
      await leave();
      await dialog.waitFor({ state: "detached" });
      await picker.waitFor({ state: "detached" });
      await caret(page, elsewhere, 0);
      await press(quote.itemId);
      await dialog.waitFor();
      expect(await label.innerText()).toBe("Insert quote");
      await page.locator("[data-q30cancel]").click();
      await choose();
      await press(other.itemId);
      await onChosenWords();
    }
    expect(await read()).toEqual(before);

    // Closing the Library closes the picker, so opening it again does not bring the words back.
    await prose(page, elsewhere).click();
    await page.locator("#next-side-panel [data-cmt-side-close]").click();
    await expect.poll(() => page.locator("#next-side-panel").isVisible()).toBe(false);
    await page.goBack();
    await page.locator(`[data-z42-card="${quote.itemId}"]`).waitFor();
    expect(await picker.count()).toBe(0);
    await choose();

    // A refused placement is not a placement: the words stay for another try.
    templateAvailable = false;
    await press(other.itemId);
    await onChosenWords();
    await page.locator("[data-q30go]").click();
    await expect.poll(() => status(page)).toContain("The saved quote template is unavailable");
    await dialog.waitFor({ state: "detached" });
    expect(await read()).toEqual(before);
    templateAvailable = true;
    await caret(page, elsewhere, 0);
    await press(quote.itemId);
    await onChosenWords();
    await press(other.itemId);
    await onChosenWords();

    // The second quote lands on the chosen words, and one Undo takes it away.
    await page.locator("[data-q30go]").click();
    await expect.poll(async () => JSON.stringify(await read()), { timeout: 15_000 }).toContain(other.itemId);
    const placed = await read();
    expect(placed).toEqual(before.map(row => typeof row === "string" || row.id !== chosen ? row : { ...row, boxes: [[other.itemId,
      expect.objectContaining({ anchor: expect.objectContaining({ tokenId: token.id }) as unknown }),
      expect.objectContaining({ anchor: expect.objectContaining({ tokenId: token.id }) as unknown })]] }));
    await picker.waitFor({ state: "detached" });
    await page.locator("[data-undo]").click();
    await expect.poll(read, { timeout: 15_000 }).toEqual(before);

    // Changed words, then a deleted row: neither quote may fall back to the caret.
    const refusesBoth = async () => {
      for (const id of [quote.itemId, other.itemId]) {
        await press(id);
        await dialog.waitFor();
        expect(await label.innerText()).toBe("No place chosen in the script");
        expect(await describes.innerText()).toContain("The selected words changed");
        expect(await page.locator("[data-q30go]").count()).toBe(0);
        expect(await dialog.innerText()).toContain(id === quote.itemId ? quote.displayText : other.displayText);
      }
      await page.locator("[data-q30cancel]").click();
      await picker.waitFor({ state: "detached" });
    };
    await choose();
    await caret(page, chosen, 0);
    await page.keyboard.type("Now ");
    await expect.poll(async () => (await savedTexts(h))[0], { timeout: 15_000 }).toMatch(/^Now /u);
    await caret(page, elsewhere, 0);
    await refusesBoth();
    await choose();
    await prose(page, chosen).hover();
    await page.locator(`[data-rowmenu="${chosen}"]`).click();
    await page.locator('[data-cmt-rm-item="delete"]').click();
    await expect.poll(async () => (await savedTexts(h)).length, { timeout: 15_000 }).toBe(before.length - 1);
    await prose(page, chosen).waitFor({ state: "detached" });
    await caret(page, elsewhere, 0);
    await refusesBoth();
    expect((await read()).every(row => typeof row === "string" || !row.boxes.length)).toBe(true);
  }, quoteText, false, undefined, { originProjectId: randomUUID(), originProjectName: "Ferry Strike Timeline", originItemId: randomUUID(),
    originVersion: 2, importedBy: quote.logger, importedAt: "2025-12-08T16:00:00.000Z", operationId: randomUUID() }, { listSelectableQuoteTemplates: (_actor, projectId) => ({ ok: true,
    value: templateAvailable ? [{ projectId, projectRevisionId, settingSha256, displayName: "Synthetic configured quote",
      revisionLabel: "2", attribution: "separate" }] : [] }) }, [other]);
}, 120_000);

it("#2461 a placed Quote Box opens its saved fields; each change saves, survives a reload and undoes, and a Viewer changes nothing", async () => {
  await footage(true, async ({ h, rows, open, errors }) => {
    const page = await open("editor", "&panel=library");
    const read = async () => {
      const row = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.find(block => block.id === rows[0]);
      if (row?.type !== "narration") throw new Error("Missing narration");
      return { text: row.text, box: row.overlayEvents.find(event => event.quoteBox)?.quoteBox };
    };
    const { text } = await read();
    await caret(page, rows[0]!, 0, text.split(" ")[0]!.length);
    await attachLibraryQuoteDirect(page, page.locator(`[data-z42-card="${quote.itemId}"] [data-q30place]`));
    await expect.poll(async () => (await read()).box?.displayText, { timeout: 15_000 }).toBe(quoteText);
    const placed = (await read()).box!;
    const effect = async () => {
      const row = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.find(block => block.id === rows[0]);
      return row?.type === "narration" ? row.overlayEvents.find(event => event.quoteBox)?.backgroundEffect : undefined;
    };
    const card = (on: Page) => on.locator("#z20-script [data-z33-quote]");
    const field = (on: Page, name: string) => card(on).locator(`[data-q30ed-f="${name}"]`);
    const focused = (on: Page) => on.evaluate(() => document.activeElement?.getAttribute("data-q30ed-f") ??
      (document.activeElement?.hasAttribute("data-z33-quote") ? "card" : document.activeElement?.tagName));
    const note = (on: Page) => card(on).evaluate(node => getComputedStyle(node, "::after").content);

    // Before #2461 the card said "Not available yet" and opened nothing.
    await card(page).hover();
    expect(await note(page)).toBe("none");
    await card(page).click({ position: { x: 12, y: 12 } });
    expect(await card(page).getAttribute("aria-expanded")).toBe("true");
    expect(await Promise.all(["text", "name", "title", "cite"].map(name => field(page, name).inputValue())))
      .toEqual([quoteText, quote.speakerName, quote.speakerTitle, citationText]);
    expect(await card(page).innerText()).toContain("Quote box · this use only");
    // The script's range lines follow the taller card, and nothing in it reaches past its edge.
    expect(await card(page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    const slot = (await card(page).getAttribute("data-z33-card"))!;
    const lane = page.locator(`[data-z34-lane="${slot}"]`).first();
    // The lane itself has no height: its drawn parts carry the line to the card's left edge.
    await expect.poll(() => lane.evaluate((node, cardId) => {
      const box = document.querySelector(`[data-z33-card="${cardId}"]`)!.getBoundingClientRect();
      return [...node.querySelectorAll("*")].map(part => part.getBoundingClientRect()).some(part =>
        part.height > 0 && part.top <= box.bottom && part.bottom >= box.top && part.left <= box.left + 1 && part.right >= box.left - 1);
    }, slot)).toBe(true);

    // Leaving a field saves it. Typing goes on in the next one while the script is drawn again.
    await field(page, "text").fill("A shorter quote.");
    await page.keyboard.press("Tab");
    await page.keyboard.press("End");
    await page.keyboard.type(", MD", { delay: 25 });
    await expect.poll(async () => (await read()).box?.displayText).toBe("A shorter quote.");
    await expect.poll(() => focused(page)).toBe("name");
    expect(await field(page, "name").inputValue()).toBe(quote.speakerName + ", MD");
    // Escape saves the last words, closes the fields and goes back to the card. Enter opens them again.
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await read()).box?.speakerName).toBe(quote.speakerName + ", MD");
    expect(await field(page, "text").count()).toBe(0);
    await expect.poll(() => focused(page)).toBe("card");
    await page.keyboard.press("Enter");
    expect(await field(page, "text").inputValue()).toBe("A shorter quote.");
    // Only this box changed: not the narration, the picture, the template or the quote's identity.
    expect(await read()).toEqual({ text, box: { ...placed, displayText: "A shorter quote.", speakerName: quote.speakerName + ", MD" } });
    await field(page, "cite").fill("The Harbor Ledger, 1932.");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await read()).box).toMatchObject({ citationText: "The Harbor Ledger, 1932.", citationOverridden: true });
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await read()).box?.citationText).toBe(citationText);
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await read()).box?.speakerName).toBe(quote.speakerName);

    await page.reload();
    await card(page).focus();
    await page.keyboard.press("Space");
    expect(await field(page, "text").inputValue()).toBe("A shorter quote.");
    expect(await field(page, "name").inputValue()).toBe(quote.speakerName);
    const switcher = card(page).getByRole("checkbox", { name: "Blur and darken the background" });
    expect(await switcher.isChecked()).toBe(true);
    const other = await open("owner");
    const otherSwitch = card(other).getByRole("checkbox", { name: "Blur and darken the background" });
    const otherBlur = card(other).getByRole("slider", { name: "Blur", exact: true });
    // As on main (#1979), an open card holds back a collaborator's redraw: close it, then reopen until the change has arrived.
    const reopened = async <T>(shows: () => Promise<T>) => {
      if (await otherSwitch.count()) await card(other).press("Escape");
      await otherSwitch.waitFor({ state: "detached" });
      await card(other).click({ position: { x: 12, y: 12 } });
      return shows();
    };
    expect(await reopened(() => otherSwitch.isChecked())).toBe(true);
    await switcher.uncheck();
    await expect.poll(effect).toEqual({ enabled: false, blur: .015, darken: .4 });
    await expect.poll(() => reopened(() => otherSwitch.isChecked())).toBe(false);
    await page.locator("[data-undo]").click();
    await expect.poll(effect).toEqual({ enabled: true, blur: .015, darken: .4 });
    await expect.poll(() => reopened(() => otherSwitch.isChecked())).toBe(true);
    if (!await switcher.count()) await card(page).click({ position: { x: 12, y: 12 } });
    await card(page).getByRole("slider", { name: "Blur", exact: true }).fill("2.5");
    await expect.poll(effect).toEqual({ enabled: true, blur: .025, darken: .4 });
    await expect.poll(() => reopened(() => otherBlur.inputValue())).toBe("2.5");
    await page.reload();
    await card(page).click({ position: { x: 12, y: 12 } });
    expect(await switcher.isChecked()).toBe(true);
    expect(await card(page).getByRole("slider", { name: "Blur", exact: true }).inputValue()).toBe("2.5");
    await page.keyboard.press("Escape");

    const saved = await read();
    await h.addResearcher();
    for (const role of ["viewer", "researcher"]) {
      const reader = await open(role);
      await card(reader).hover();
      expect(await note(reader)).toBe('"You can view this graphic but not edit it."');
      await card(reader).click();
      await card(reader).press("Enter");
      expect(await card(reader).getAttribute("aria-expanded")).toBe("false");
      expect(await reader.locator("[data-q30ed-f]").count()).toBe(0);
      expect(await card(reader).getByRole("checkbox", { name: "Blur and darken the background" }).count()).toBe(0);
    }
    expect(await read()).toEqual(saved);
    expect(errors).toEqual([]);
  });
}, 120_000);

async function openPlacedQuote({ h, rows, open }: Studio) {
  const page = await open("editor", "&panel=library");
  const read = async () => {
    const head = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const row = head.document.activeDraft.blocks.find(block => block.id === rows[0]);
    if (row?.type !== "narration") throw new Error("Missing narration");
    return { text: row.text, box: row.overlayEvents.find(event => event.quoteBox)?.quoteBox };
  };
  const { text } = await read();
  await caret(page, rows[0]!, 0, text.split(" ")[0]!.length);
  await attachLibraryQuoteDirect(page, page.locator(`[data-z42-card="${quote.itemId}"] [data-q30place]`));
  const card = page.locator("#z20-script [data-z33-quote]");
  await card.click({ position: { x: 12, y: 12 } });
  return { page, card, read };
}

it("#2461 warns on reload with unsaved Display text still in the focused field", async () => {
  await footage(true, async studio => {
    const { page, card, read } = await openPlacedQuote(studio);
    const display = card.locator('[data-q30ed-f="text"]');
    const edited = "An unfinished edit.";
    await display.click();
    await display.fill(edited);
    expect(await display.evaluate(input => input === document.activeElement)).toBe(true);

    let warning: string | undefined;
    page.once("dialog", async dialog => { warning = dialog.type(); await dialog.dismiss(); });
    await page.reload().catch((error: unknown) => { if (warning !== "beforeunload") throw error; });
    expect(warning).toBe("beforeunload");
    expect(await display.inputValue()).toBe(edited);
    expect((await read()).box?.displayText).toBe(quoteText);

    await page.keyboard.press("Tab");
    await expect.poll(async () => (await read()).box?.displayText).toBe(edited);
    await page.reload();
    await card.click({ position: { x: 12, y: 12 } });
    expect(await display.inputValue()).toBe(edited);
  });
}, 120_000);

it("#2461 closing the card after Undo keeps the original citation when the edit ended in a space", async () => {
  await footage(true, async studio => {
    const { page, card, read } = await openPlacedQuote(studio);
    const citation = card.locator('[data-q30ed-f="cite"]');
    const original = await read();
    const edited = "The Harbor Ledger, 1932.";
    await citation.fill(edited + " ");
    await page.keyboard.press("Tab");
    await expect.poll(async () => (await read()).box).toMatchObject({ citationText: edited, citationOverridden: true });
    await page.locator('#next-frame[data-save="saved"]').waitFor();

    const previous = await card.elementHandle();
    await page.locator("[data-undo]").click();
    await expect.poll(read).toEqual(original);
    await page.waitForFunction(node => !node.isConnected, previous);
    const shown = await citation.inputValue();
    await citation.press("Escape");
    await citation.waitFor({ state: "detached" });
    expect(shown).toBe(original.box?.citationText);
    await page.reload();
    await card.click({ position: { x: 12, y: 12 } });
    expect(await citation.inputValue()).toBe(original.box?.citationText);
    expect(await read()).toEqual(original);
  });
}, 120_000);

it("navigates every Library quote use with keyboard and read-only access (#2245)", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const page = await open("owner", "&panel=library");
    const card = page.locator(`[data-z42-card="${quote.itemId}"]`);
    const pill = card.locator("[data-q30used]");
    await card.waitFor();
    expect(await pill.count()).toBe(0);
    const placements = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document
      .activeDraft.blocks.flatMap(row => row.type === "narration" ? row.overlayEvents
        .filter(event => event.quoteBox?.researchQuoteId === quote.itemId).map(event => event.id) : []);
    const place = async (rowId: string) => {
      const first = (await prose(page, rowId).textContent())!.split(" ")[0]!;
      await caret(page, rowId, 0, first.length);
      await card.locator("[data-q30place]").click();
    };
    // Observe the actual landing animation, without replacing scrolling or animation.
    const observe = (target: Page) => target.evaluate(() => {
      // Save the original implementation; the wrapper forwards its actual receiver.
      const animate = Object.getOwnPropertyDescriptor(Element.prototype, "animate")!.value as Element["animate"];
      Element.prototype.animate = function (...args: Parameters<typeof animate>) {
        const id = this.getAttribute("data-z33-card");
        if (id) document.documentElement.setAttribute("data-test-quote-landing", id);
        return animate.apply(this, args);
      };
    });
    const landing = (target: Page) => target.locator("html").getAttribute("data-test-quote-landing");
    await observe(page);
    await place(rows[0]!);
    await expect.poll(async () => (await placements()).length, { timeout: 15_000 }).toBe(1);
    const first = (await placements())[0]!;
    await expect.poll(() => pill.innerText()).toBe("Used once");
    expect(await pill.getAttribute("data-z42-unwired")).toBeNull();
    await pill.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => landing(page)).toBe(first);
    expect(await page.locator("[data-q30uselist]").count()).toBe(0);

    await place(rows[2]!);
    await expect.poll(async () => (await placements()).length, { timeout: 15_000 }).toBe(2);
    const second = (await placements())[1]!;
    await expect.poll(() => pill.innerText()).toBe("Used 2 times");
    await pill.focus();
    await page.keyboard.press("Space");
    const menu = page.locator("[data-q30uselist]");
    await menu.waitFor();
    const items = menu.getByRole("menuitem");
    expect(await items.count()).toBe(2);
    expect(await items.nth(0).innerText()).toContain("Use 1 · row 1");
    expect(await items.nth(1).innerText()).toContain("Another row");
    await page.keyboard.press("End");
    expect(await items.nth(1).evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    expect(await pill.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    await menu.waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect.poll(() => landing(page)).toBe(second);

    const viewer = await open("viewer", "&panel=library");
    await viewer.setViewportSize({ width: 1024, height: 768 });
    const viewCard = viewer.locator(`[data-z42-card="${quote.itemId}"]`);
    await viewCard.waitFor();
    expect(await viewCard.locator("[data-q30place]").count()).toBe(0);
    await observe(viewer);
    await viewCard.locator("[data-q30used]").click();
    const viewMenu = viewer.locator("[data-q30uselist]");
    await viewMenu.getByRole("menuitem").first().click();
    await expect.poll(() => landing(viewer)).toBe(first);
    expect(await placements()).toEqual([first, second]);
  });
}, 120_000);

it("spell checks the narration around a quote, never the quote (#1888)", async () => {
  await footage(true, async ({ rows, open }) => {
    const page = await open("owner");
    const card = page.locator(`[data-z42-card="${quote.itemId}"]`);
    await card.waitFor({ state: "attached", timeout: 20_000 });
    await caret(page, rows[0]!, 0, (await prose(page, rows[0]!).textContent())!.split(" ")[0]!.length);
    await card.locator("[data-q30place]").click();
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
    const candidate = researchCandidate();
    const writes: [string, object][] = [
      ["/research-insert", { timelineProjectId: h.projectId, document, researchProjectId: candidate.projectId, clipId: candidate.id, clipVersion: candidate.version,
        expectedDocumentRevision: document.rowEditRevision ?? 0, placement: { kind: "gap", destination: { sectionId: null, afterRowId: null, beforeRowId: document.activeDraft.blocks[0]!.id } } }],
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

it("#2518 adds a Research quote to Stash without selected words, reloads and undoes once", async () => {
  const { doc } = researchStashFixture(false);
  doc.activeDraft.blocks = [narration("Choose these spoken words")];
  delete doc.stash;
  delete doc.stashOutline;
  const base = presentationSeedCatalog();
  const selected = { ...quote, researchProjectId: researchCandidate().projectId };
  const catalog = { ...base, quotes: () => Promise.resolve({ quotes: [selected], nextOffset: null }),
    quote: () => Promise.resolve(selected), quotePicture: () => Promise.resolve(null) };
  const host = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false,
    undefined, undefined, { accountResearchCatalog: () => catalog }, doc);
  await opened(host, async ({ h, open, rows }) => {
    let opening: Page | undefined;
    const pending = new Set<string>();
    // Exercise capture from the normal Library tab after the editor has
    // finished starting. The deep-link bootstrap also waits for optional
    // thumbnail reads; do not race that separate path against this Stash test.
    const page = await open("owner", "&panel=stash", page => {
      opening = page;
      page.on("request", request => pending.add(new URL(request.url()).pathname));
      page.on("requestfinished", request => pending.delete(new URL(request.url()).pathname));
      page.on("requestfailed", request => pending.delete(new URL(request.url()).pathname));
      page.on("pageerror", error => console.error("#2518 startup page error:", error.message));
      page.on("response", response => {
        if (response.status() >= 400) console.error("#2518 HTTP:", response.status(), new URL(response.url()).pathname);
      });
      return Promise.resolve();
    }).catch(async error => {
      console.error("#2518 startup pending paths:", [...pending]);
      console.error("#2518 startup DOM:", await opening?.evaluate(() => ({
        readyState: document.readyState, frame: document.querySelector("#next-frame")?.getAttribute("data-state"),
        status: document.querySelector("#next-status")?.textContent?.slice(0, 200),
        rendered: !!document.querySelector("[data-prose]"),
      })).catch(() => null));
      throw error;
    });
    const card = page.locator(`[data-z42-card="${quote.itemId}"]`);
    await page.locator("[data-foot-btn]").click();
    await card.waitFor();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    const read = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
    const before = await read();
    await card.getByRole("button", { name: "Add quote to Stash", exact: true }).click();
    await expect.poll(async () => (await read()).stashResearchItems?.length ?? 0)
      .toBe((before.stashResearchItems?.length ?? 0) + 1);
    const after = await read();
    const added = after.stashResearchItems!.find(item => !before.stashResearchItems?.some(old => old.id === item.id))!;
    expect(added).toMatchObject({ kind: "quote", sectionId: null, noteRowId: null,
      quote: { researchQuoteId: quote.itemId, researchQuoteVersion: quote.itemVersion } });
    expect(after.activeDraft).toEqual(before.activeDraft);
    // Prove direct server denial before opening another browser context.
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const response = await h.request("/authoring/research-stash", "viewer", { method: "POST",
      headers: { "content-type": "application/json", "x-vera-write-session": lease },
      body: JSON.stringify({ action: "capture_quote", timelineProjectId: h.projectId, document: after,
        expectedDocumentRevision: after.rowEditRevision ?? 0, researchProjectId: researchCandidate().projectId,
        itemId: quote.itemId, itemVersion: quote.itemVersion, location: { sectionId: null, noteRowId: null, afterItemId: added.id } }) });
    expect(response.status).toBe(403);
    expect(await read()).toEqual(after);

    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await read()).stashResearchItems ?? []).toEqual(before.stashResearchItems ?? []);
    await card.getByRole("button", { name: "Add quote to Stash", exact: true }).click();
    await expect.poll(async () => (await read()).stashResearchItems?.length ?? 0).toBe(1);
    const kept = (await read()).stashResearchItems![0]!;
    await page.locator("[data-stash-btn]").click();
    const saved = page.locator(`[data-z44-research-id="${kept.id}"]`);
    await saved.waitFor();
    // The editor's ready frame and the restored card, not the window load
    // event for every incidental Library resource, are the reload contract.
    // Keep the existing readiness timeout and require a successful navigation.
    try {
      expect((await page.reload({ waitUntil: "commit" }))?.status()).toBe(200);
      await page.locator('#next-frame[data-state="ready"]').waitFor();
      await saved.waitFor();
    } catch (error) {
      console.error("#2518 reload pending paths:", [...pending]);
      console.error("#2518 reload DOM:", await page.evaluate(() => ({
        readyState: document.readyState, frame: document.querySelector("#next-frame")?.getAttribute("data-state"),
        status: document.querySelector("#next-status")?.textContent?.slice(0, 200),
      })).catch(() => null));
      throw error;
    }
    expect((await read()).stashResearchItems).toEqual([kept]);
    await caret(page, rows[0]!, 0, 6);
    const placeQuote = saved.getByRole("button", { name: "Place on selected words", exact: true });
    // An abandoned mouse press on Choose, then keyboard activation on these,
    // must not reuse the old first-word selection.
    await placeQuote.dispatchEvent("pointerdown", { button: 0, pointerId: 1 });
    await caret(page, rows[0]!, 7, 12);
    const currentRow = (await read()).activeDraft.blocks[0]!;
    if (currentRow.type !== "narration") throw new Error("Missing narration");
    await placeQuote.press("Enter");
    await expect.poll(async () => (await read()).stashResearchItems ?? []).toEqual([]);
    const placed = (await read()).activeDraft.blocks[0]!;
    expect(placed).toMatchObject({ type: "narration", overlayEvents: [{ quoteBox: {
      researchQuoteId: quote.itemId, researchQuoteVersion: quote.itemVersion }, timing: {
      start: { anchor: { tokenId: currentRow.tokens[1]!.id } },
      end: { anchor: { tokenId: currentRow.tokens[1]!.id } } } }] });
    // Restore the frozen item, then close the owner's tab before opening a
    // separate Viewer. This keeps the permission assertion, not two live loads.
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await read()).stashResearchItems).toEqual([kept]);
    const browser = page.context().browser()!;
    await page.close();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      await context.addCookies([{ name: "qa_account", value: h.cookies.viewer!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      const viewer = await context.newPage();
      viewer.setDefaultTimeout(10_000);
      const url = h.origin + "/next/?project=" + h.projectId;
      await viewer.goto(url + "&panel=stash");
      await viewer.locator('#next-frame[data-state="ready"]').waitFor();
      await viewer.locator("[data-foot-btn]").click();
      const viewerCard = viewer.locator(`[data-z42-card="${quote.itemId}"]`);
      await viewerCard.waitFor();
      await viewer.locator('#next-frame[data-state="ready"]').waitFor();
      expect(await viewerCard.getByRole("button", { name: "Add quote to Stash", exact: true }).count()).toBe(0);
      await viewer.locator("[data-stash-btn]").click();
      const visible = viewer.locator(`[data-z44-research-id="${kept.id}"]`);
      await visible.waitFor();
      expect(await visible.getByRole("button", { name: "Place on selected words", exact: true }).count()).toBe(0);
    } finally { await context.close(); }
  });
}, 90_000);

it("#2428 a Quote Box's menu deletes that box and the empty picture made for it, survives a reload and undoes in one step", async () => {
  await footage(true, async ({ h, rows, open }) => {
    const page = await open("editor", "&panel=library"), rowId = rows[0]!;
    const read = async () => {
      const row = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks.find(block => block.id === rowId);
      if (row?.type !== "narration") throw new Error("Missing narration");
      return { text: row.text, tokens: row.tokens, boxes: row.overlayEvents, pictures: row.primaryVisualSequence?.slots.map(slot =>
        slot.kind === "content" && slot.payload.kind === "visual" ? slot.payload.payloadId : slot.kind) };
    };
    const { text, tokens, pictures } = await read();
    await caret(page, rowId, 0, text.split(" ")[0]!.length);
    await attachLibraryQuoteDirect(page, page.locator(`[data-z42-card="${quote.itemId}"] [data-q30place]`));
    await expect.poll(async () => (await read()).boxes.length, { timeout: 15_000 }).toBe(1);
    const placed = await read(), box = placed.boxes[0]!;
    expect(placed.pictures).toContain(box.quoteBox!.backgroundPayloadId);
    const card = page.locator(`#z20-script [data-z33-card="${box.id}"]`), more = card.locator("[data-vmore]");
    const menu = page.locator('[data-menu-pop][aria-label="Quote actions"]');
    // The host can see the box before the editor finishes refreshing the card.
    await page.locator('#next-frame[data-save="saved"]').waitFor();
    await card.hover();
    await more.click();
    await menu.waitFor();
    expect(await menu.getByRole("menuitem").allInnerTexts()).toEqual(["Stash", "Comment", "Delete"]);
    expect(await more.evaluate(node => getComputedStyle(node, "::after").content)).toBe("none");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await menu.locator('[data-z51-action="delete"]').click();
    await expect.poll(async () => (await read()).boxes).toEqual([]);
    expect((await read()).pictures).not.toContain(box.quoteBox!.backgroundPayloadId);
    await page.locator("[data-undo]").click();
    await expect.poll(read).toEqual(placed);
    await page.reload();
    await card.hover();
    await more.click();
    await menu.locator('[data-z51-action="delete"]').click();
    await expect.poll(async () => (await read()).boxes).toEqual([]);
    await page.reload();
    await prose(page, rowId).waitFor();
    expect(await card.count()).toBe(0);
    expect(await read()).toMatchObject({ text, tokens });
    expect(pictures).not.toContain(box.quoteBox!.backgroundPayloadId);
  });
}, 120_000);
