// DF-75 (#1179): adding a page and following its capture on the real page, against the real host,
// its capture queue and its verified immutable pictures. Only the capture browser is generated.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { expect, it, vi } from "vitest";
import type { LocalPageCaptureIdentityV2 } from "@vera/contracts/v2";
import { EV24_QUOTE_BOX_TEMPLATE_REVISION } from "@vera/contracts/compiler-core-v2";
import { PageAuthoringService, type PageAuthoringPort, type ProjectDocumentService } from "@vera/project-documents";
import type { PageAuthoringInfrastructure } from "../src/page-authoring.js";
import { accountFixture } from "./account-fixture.js";
import { caret, prose, savedTexts, studio, type Studio } from "./next-live-studio.js";
import { openPanel, panel } from "./script-preview-panel-fixture.js";
import { createPageCaptureSeed } from "./page-capture-seed-fixture.js";

// Set to keep a picture of each state at both sizes, for comparing with the approved design.
const evidence = process.env.VERA_PAGE_CAPTURE_EVIDENCE;
// Each change verifies whole 4K pictures again, which takes the host a moment.
const patient = { timeout: 20_000 };
const page$ = (page: Page, name: string) => page.locator(`[data-z32-page="${name}"]`);
async function shot(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  for (const [width, height] of [[1024, 768], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: join(evidence, `${name}-${width}.png`) });
  }
}

async function capturing(texts: string[], work: (s: Studio, seed: ReturnType<typeof createPageCaptureSeed>) => Promise<void>) {
  const infrastructure: PageAuthoringInfrastructure = {};
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, infrastructure);
  const seed = createPageCaptureSeed(h.pool);
  await seed.migrate(h.db);
  Object.assign(infrastructure, seed.infrastructure);
  await studio(texts, s => work(s, seed), h);
}
const identities = async ({ h }: Studio) => {
  const found: LocalPageCaptureIdentityV2[] = [];
  for (const block of (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.activeDraft.blocks) {
    for (const slot of block.type === "narration" ? block.primaryVisualSequence?.slots ?? [] : [])
      if (slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.source.kind === "capture_revision" && slot.payload.source.identity)
        found.push(slot.payload.source.identity);
  }
  return found;
};
const jobs = async ({ h }: Studio) => (await h.db.query<{ job_id: string; state: string }>(
  "SELECT job_id,state FROM capture_jobs WHERE project_id=$1 ORDER BY requested_at, job_id", [h.projectId])).rows;
const queuedJob = async (s: Studio) => {
  let id = "";
  await expect.poll(async () => id = (await jobs(s)).find(job => job.state === "queued")?.job_id ?? "", patient).not.toBe("");
  return id;
};
async function addCard(page: Page, row: string, end = 17) {
  await caret(page, row, 0, end);
  await prose(page, row).dispatchEvent("mouseup");
  await page.locator('[data-cmt-selbtn="visual"]').click();
  await page.locator('[data-z51-selection-menu] [data-z51-action="select:capture"]').click();
  await page$(page, "toggle").waitFor();
}

/** Draws a highlight box on the page picture for one word, each further right and down than the last. */
async function drawHighlight(page: Page, word: string, i: number) {
  const editor = page.getByRole("dialog", { name: "Page presentation editor" });
  const canvas = editor.getByLabel("YouTube source page", { exact: true });
  await editor.getByLabel("Words", { exact: true }).getByRole("button", { name: word, exact: true }).click();
  await editor.getByRole("group", { name: "Word actions" }).getByRole("button", { name: "Add highlight" }).click();
  await expect.poll(() => canvas.getAttribute("data-mode"), patient).toBe("draw");
  await editor.getByText("Text selection is unavailable for this saved picture. You can still draw a highlight box.").waitFor();
  const image = canvas.locator(".yt-viewport__image");
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth), patient).toBeGreaterThan(0);
  const pageBox = (await image.boundingBox())!, viewBox = (await canvas.boundingBox())!;
  const left = Math.max(pageBox.x, viewBox.x), top = Math.max(pageBox.y, viewBox.y);
  const width = Math.min(pageBox.x + pageBox.width, viewBox.x + viewBox.width) - left;
  const height = Math.min(pageBox.y + pageBox.height, viewBox.y + viewBox.height) - top;
  expect(width).toBeGreaterThan(100);
  expect(height).toBeGreaterThan(60);
  const x = left + width * (.2 + .25 * i), y = top + height * (.25 + .2 * i);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + width * .16, y + height * .12, { steps: 6 });
  await page.mouse.up();
}

it("a page is captured, previewed, placed, reloaded, refreshed, compared, switched and undone", async () => {
  await capturing(["The jury and the public disagreed", "A second row"], async (s, seed) => {
    const page = await s.open("editor");
    await addCard(page, s.rows[0]!);
    await page$(page, "toggle").click();
    expect(await page$(page, "capture").isDisabled()).toBe(true);
    await page$(page, "url").fill("http://127.0.0.1/private");
    await page$(page, "url").press("Enter");
    await page.locator(".z32-page-failed").waitFor();
    expect(await page.locator(".z32-page-failed").innerText()).toContain("public web page");
    // What was typed is still there to correct.
    expect(await page$(page, "url").inputValue()).toBe("http://127.0.0.1/private");
    expect(await jobs(s)).toEqual([]);
    await page$(page, "url").fill("https://capture.example.org/story?edition=public");
    await shot(page, "add");
    await page$(page, "capture").click();
    const first = await queuedJob(s);
    await page.getByText("Capturing page…").waitFor();
    await shot(page, "capturing");

    // Typing goes on, is saved, and the drawing it causes does not lose the capture.
    await caret(page, s.rows[1]!, 12);
    await page.keyboard.type(" typed meanwhile");
    await expect.poll(() => savedTexts(s.h)).toEqual(["The jury and the public disagreed", "A second row typed meanwhile"]);
    await seed.complete(first);
    await page$(page, "place").waitFor();
    // The writer's caret stays in the script.
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-prose"))).toBe(s.rows[1]);
    await expect.poll(() => page.locator(".z32-page-picture").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(1000);
    expect(await identities(s)).toEqual([]);
    await shot(page, "picture");
    await page$(page, "place").click();
    await expect.poll(async () => (await identities(s)).length, patient).toBe(1);
    const [placed] = await identities(s);

    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await page.locator(".z32-page-thumb img").waitFor();
    expect(await page$(page, "toggle").innerText()).toMatch(/^Capture 1 · /u);
    await shot(page, "placed");
    await page$(page, "toggle").click();
    expect(await page.locator(".z32-page-info").innerText()).toContain("capture.example.org");
    await shot(page, "details");

    await page$(page, "refresh").click();
    const second = await queuedJob(s);
    await page.getByText("Refreshing capture…").waitFor();
    await shot(page, "refreshing");
    await seed.complete(second);
    await page$(page, "compare").waitFor();
    expect(await page.locator(".z32-page-newer").innerText()).toContain("The page changed. This placement keeps capture 1");
    expect(await identities(s)).toEqual([placed]);
    await page$(page, "toggle").click();
    await shot(page, "newer");
    await page$(page, "compare").click();
    await page.locator("dialog.z32-page-compare").waitFor();
    expect(await page.locator("dialog.z32-page-compare").evaluate(node => node.matches(":modal"))).toBe(true);
    await shot(page, "compare");
    expect(await page.locator("dialog.z32-page-compare").evaluate(node => node.matches(":modal"))).toBe(true);
    await page.keyboard.press("Escape");
    await page.locator("dialog.z32-page-compare").waitFor({ state: "detached" });
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-z32-page"))).toBe("compare");
    await page$(page, "compare").click();
    await page$(page, "keep").click();
    expect(await page.locator(".z32-page-quiet").innerText()).toContain("Capture 2 available · not used here");
    expect(await identities(s)).toEqual([placed]);
    await shot(page, "kept");

    await page$(page, "compare").click();
    await page$(page, "use").click();
    await expect.poll(async () => (await identities(s))[0]?.revisionId, patient).not.toBe(placed!.revisionId);
    const [switched] = await identities(s);
    expect(switched!.captureId).toBe(placed!.captureId);
    await expect.poll(() => page$(page, "toggle").innerText(), patient).toMatch(/^Capture 2 · /u);
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await identities(s))[0]?.revisionId, patient).toBe(placed!.revisionId);
    await expect.poll(() => page$(page, "toggle").innerText(), patient).toMatch(/^Capture 1 · /u);

    // Undo of a type change brings the exact page back, and what is typed next is saved.
    const card = page.locator('[data-z32-kind="web-capture"]');
    await card.hover();
    await card.locator("[data-vmore]").click();
    await page.locator('[data-z51-action="type"]').click();
    await page.locator('[data-z51-action="change:placeholder"]').click();
    await expect.poll(async () => (await identities(s)).length, patient).toBe(0);
    await page.locator("[data-undo]").click();
    await expect.poll(async () => (await identities(s))[0], patient).toEqual(placed);
    await caret(page, s.rows[1]!, 28);
    await page.keyboard.type(" and after");
    await expect.poll(async () => (await savedTexts(s.h))[1], patient).toBe("A second row typed meanwhile and after");
    await page$(page, "toggle").waitFor();

    // A second refresh starts from what the host has now, not from what this page last read.
    if (await page$(page, "toggle").getAttribute("aria-expanded") === "false") await page$(page, "toggle").click();
    await page$(page, "refresh").click();
    await seed.complete(await queuedJob(s));
    await page$(page, "compare").waitFor();
    expect((await savedTexts(s.h))[1]).toBe("A second row typed meanwhile and after");
  });
}, 120_000);

it("a refused page offers no Retry, a page that didn’t load does, and a viewer can only look", async () => {
  await capturing(["The jury and the public disagreed"], async (s, seed) => {
    const page = await s.open("editor");
    const service = seed.infrastructure.capture!;
    await addCard(page, s.rows[0]!);
    await page$(page, "toggle").click();
    const getJob = service.getJob.bind(service);
    const known: string[] = [];
    let recovery: "supplied_picture" | "retry" = "supplied_picture";
    const outcome = vi.spyOn(service, "getJob").mockImplementation(async (...args) => {
      const view = await getJob(...args);
      if (known.length && !known.includes(args[1])) return view;
      return { ...view, job: { ...view.job, state: "failed", failureRecovery: recovery, terminalAt: "2026-09-08T16:00:05.000Z" } };
    });
    await page$(page, "url").fill("https://capture.example.org/refused");
    await page$(page, "capture").click();
    await page.getByText("Capture refused by the site").waitFor();
    expect(await page$(page, "retry").count()).toBe(0);
    await shot(page, "refused");
    recovery = "retry";
    await page$(page, "capture").click();
    await page$(page, "retry").waitFor();
    expect(await page.locator(".z32-page-failed").innerText()).toContain("didn’t finish loading");
    await shot(page, "failed");
    expect(await identities(s)).toEqual([]);

    // With no capture service the script is untouched and the card says so.
    const off = vi.spyOn(service, "createCapture").mockRejectedValue(new Error(randomUUID()));
    await page$(page, "capture").click();
    await expect.poll(() => page.locator(".z32-page-failed").innerText()).toContain("isn’t set up here");
    off.mockRestore();

    await page$(page, "capture").click();
    await page$(page, "retry").waitFor();
    known.push(...(await jobs(s)).map(job => job.job_id));
    await page$(page, "retry").click();
    await page.getByText("Capturing page…").waitFor();
    await expect.poll(async () => (await jobs(s)).length, patient).toBe(known.length + 1);
    outcome.mockRestore();

    const viewer = await s.open("viewer");
    await viewer.locator('[data-z32-kind="web-capture"]').waitFor();
    expect(await viewer.locator(".z32-page-capture").count()).toBe(0);
  });
}, 120_000);

it("script preview reads the saved article raster as a viewer and falls back when its cue is removed", async () => {
  const text = "The jury and the public disagreed about the evidence today";
  await capturing([text], async (s, seed) => {
    const page = await s.open("editor");
    await addCard(page, s.rows[0]!, text.length);
    await page$(page, "toggle").click();
    await page$(page, "url").fill("https://capture.example.org/article");
    await page$(page, "capture").click();
    await seed.complete(await queuedJob(s));
    await page$(page, "place").click();
    await expect.poll(async () => (await identities(s)).length, patient).toBe(1);
    await page$(page, "presentation").click();
    const editor = page.getByRole("dialog", { name: "Page presentation editor" });
    await expect.poll(() => editor.getAttribute("aria-busy"), patient).toBe("false");
    await drawHighlight(page, "jury", 0);
    await expect.poll(() => editor.getAttribute("aria-busy"), patient).toBe("false");
    await editor.getByRole("button", { name: "Done", exact: true }).click();
    await editor.waitFor({ state: "detached" });
    await expect.poll(async () => {
      const { document } = await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!);
      return document.activeDraft.blocks.some(row => row.type === "narration" && row.primaryVisualSequence?.slots.some(slot =>
        slot.kind === "content" && slot.payload.kind === "visual" && (slot.payload.articlePresentation?.groups.length ?? 0) > 0));
    }, patient).toBe(true);
    const viewer = await s.open("viewer");
    const raster = viewer.waitForResponse(response => response.url().endsWith("/article-raster"), patient);
    await openPanel(viewer);
    expect((await raster).status()).toBe(200);
    const canvas = panel(viewer).locator("canvas.script-preview-article");
    await expect.poll(() => canvas.isVisible(), patient).toBe(true);
    const wide = await canvas.evaluate(node => (node as HTMLCanvasElement).toDataURL());
    const slider = panel(viewer).getByRole("slider");
    await slider.evaluate(node => {
      const input = node as HTMLInputElement;
      input.value = String(Math.max(0, Number(input.max) - 2));
      for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, { bubbles: true }));
    });
    await expect.poll(() => canvas.evaluate(node => (node as HTMLCanvasElement).toDataURL()), patient).not.toBe(wide);
    await caret(page, s.rows[0]!, 4, 9);
    await page.keyboard.press("Backspace");
    await expect.poll(() => savedTexts(s.h), patient).toEqual(["The and the public disagreed about the evidence today"]);
    const stale = await s.open("viewer");
    await openPanel(stale);
    await panel(stale).getByText(/Words this article's camera or highlights use were removed/).waitFor(patient);
    await expect.poll(() => panel(stale).locator(".script-preview-stage img").evaluateAll(nodes => nodes.some(node => (node as HTMLImageElement).complete && (node as HTMLImageElement).naturalWidth > 0 && (node as HTMLElement).style.zIndex === "1")), patient).toBe(true);
    expect(await panel(stale).locator("canvas.script-preview-article").isVisible()).toBe(false);
  });
}, 120_000);

it("article presentation opens from a saved card, preserves presets and highlight framing through reload and one-step Undo", async () => {
  const text = "The jury and the public disagreed about the evidence today";
  await capturing([text], async (s, seed) => {
    const page = await s.open("editor");
    await addCard(page, s.rows[0]!, text.length);
    await page$(page, "toggle").click();
    await page$(page, "url").fill("https://capture.example.org/article");
    await page$(page, "capture").click();
    await seed.complete(await queuedJob(s));
    await page$(page, "place").click();
    await expect.poll(async () => (await identities(s)).length, patient).toBe(1);
    const [pin] = await identities(s);
    const saved = async (revisionId: string = pin!.revisionId) => {
      const { document } = await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!);
      for (const row of document.activeDraft.blocks) {
        if (row.type !== "narration") continue;
        for (const slot of row.primaryVisualSequence?.slots ?? []) {
          if (slot.kind === "content" && slot.payload.kind === "visual" &&
              slot.payload.source.kind === "capture_revision" && slot.payload.source.identity?.revisionId === revisionId)
            return slot.payload.articlePresentation;
        }
      }
      return undefined;
    };
    const editor = page.getByRole("dialog", { name: "Page presentation editor" });
    const camera = editor.getByLabel("Camera lane", { exact: true });
    const frames = camera.locator("button[data-item-id]");
    const settled = () => expect.poll(() => editor.getAttribute("aria-busy"), patient).toBe("false");
    const action = (name: string) => editor.getByRole("button", { name, exact: true });
    const open = async () => {
      await page$(page, "presentation").click();
      await editor.waitFor();
      await settled();
    };
    const card = page.locator('[data-z32-kind="web-capture"]');
    await card.press("Enter");
    const player = page.getByRole("dialog", { name: "Article shot preview" });
    await player.waitFor();
    await player.getByText(/Estimated timing/).waitFor();
    await player.getByText(/choose Done/).waitFor();
    await player.getByRole("button", { name: "Close", exact: true }).click();
    await player.waitFor({ state: "detached" });
    await card.locator("[data-view-thumbnail-body]").click();
    await player.getByText(/Estimated timing/).waitFor();
    await player.getByRole("button", { name: "Close", exact: true }).click();
    await player.waitFor({ state: "detached" });
    // Escape only looks: the editor closes and the offered zoom is not saved.
    const contents = async () => (await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!)).document.liveContentHash;
    const before = await contents();
    await open();
    await page.keyboard.press("Escape");
    await editor.waitFor({ state: "detached" });
    // Opening again waits for any save the close had started.
    await open();
    expect(await saved()).toBeUndefined();
    expect(await contents()).toBe(before);
    // Done keeps the zoom that was offered, as one step.
    await action("Done").click();
    await editor.waitFor({ state: "detached" });
    await expect.poll(async () => (await saved())?.frames.map(frame => frame.preset), patient).toEqual(["wide", "top_center"]);
    await page.locator("[data-undo]").click();
    await expect.poll(() => saved(), patient).toBeUndefined();
    await open();
    await expect.poll(() => frames.count(), patient).toBe(2);
    await expect.poll(() => camera.locator('[data-from][data-type="ease"]').count()).toBe(1);
    // The article card supplies this preview; the shared editor has none of its own.
    await editor.getByLabel("Estimated article camera and highlight preview").waitFor();
    await frames.first().click();
    await expect.poll(() => action("Wide").getAttribute("aria-pressed"), patient).toBe("true");
    await shot(page, "article-default");
    await action("Top center").click();
    await settled();
    await expect.poll(async () => (await saved())?.frames[0]?.preset, patient).toBe("top_center");
    await action("Wide").click();
    await settled();
    await expect.poll(async () => (await saved())?.frames[0]?.preset, patient).toBe("wide");

    for (const [i, word] of ["jury", "public"].entries()) {
      await drawHighlight(page, word, i);
      await settled();
      await expect.poll(async () => (await saved())?.groups.length, patient).toBe(i + 1);
    }
    await frames.first().click();
    await action("Highlight 1").click();
    await settled();
    const groups = (await saved())!.groups.map(group => group.id);
    await expect.poll(async () => (await saved())?.frames[0]?.matchedGroupIds, patient).toEqual([groups[0]]);
    const one = (await saved())!;
    await action("All highlights").click();
    await settled();
    await expect.poll(async () => (await saved())?.frames[0]?.matchedGroupIds, patient).toEqual(groups);
    const all = (await saved())!;
    expect(all.frames[0]!.crop).not.toEqual(one.frames[0]!.crop);
    await shot(page, "article-all-highlights");
    await action("Undo").click();
    await settled();
    await expect.poll(() => saved(), patient).toEqual(one);
    await action("Redo").click();
    await settled();
    await expect.poll(() => saved(), patient).toEqual(all);
    await action("Done").click();
    await editor.waitFor({ state: "detached" });

    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await open();
    await expect.poll(() => saved(), patient).toEqual(all);
    await frames.first().click();
    await action("Top center").click();
    await settled();
    await expect.poll(async () => (await saved())?.frames[0]?.preset, patient).toBe("top_center");
    await action("Undo").click();
    await settled();
    await expect.poll(() => saved(), patient).toEqual(all);
    expect(await identities(s)).toEqual([pin]);
    await action("Done").click();
    await editor.waitFor({ state: "detached" });

    // A newer capture keeps the camera and highlights, and one Undo brings the old one back.
    await page$(page, "toggle").click();
    await page$(page, "refresh").click();
    await seed.complete(await queuedJob(s));
    await page$(page, "compare").click();
    await page$(page, "use").click();
    await expect.poll(async () => (await identities(s))[0]?.revisionId, patient).not.toBe(pin!.revisionId);
    const [newer] = await identities(s);
    const moved = await saved(newer!.revisionId);
    expect(moved).toEqual({ ...all, captureVersion: newer!.revisionId, rasterDigest: newer!.rasterDigest });
    await page.locator("[data-undo]").click();
    await expect.poll(() => saved(), patient).toEqual(all);
  });
}, 180_000);

it("a quote opens framing for its own saved page with mouse and keyboard, and Preview uses the saved zoom", async () => {
  const text = "The jury and the public disagreed about the evidence today";
  await capturing([text], async (s, seed) => {
    // Seed an ordinary placed quote over the unresolved Web Capture placement.
    // All subsequent capture, framing and quote changes go through the real UI and host.
    const head = await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!);
    const document = structuredClone(head.document), row = document.activeDraft.blocks[0]!;
    if (row.type !== "narration") throw new Error("Expected narration");
    const slot = row.primaryVisualSequence?.slots[0];
    if (slot?.kind !== "content") throw new Error("Expected a base placement");
    const backgroundId = randomUUID(), eventId = randomUUID(), first = row.tokens[0]!, last = row.tokens.at(-1)!;
    slot.payload = { kind: "visual", payloadId: backgroundId, pictureKind: "unresolved_visual", sourceUsage: null,
      audioPolicy: "mute", framingPolicy: "contain", source: { kind: "unresolved_visual", wantedPictureKind: "capture", description: "Web Capture to choose" } };
    row.overlayEvents.push({ id: eventId, version: 1,
      payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "graphic", sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
        source: { kind: "graphic_revision", graphicId: randomUUID(), revisionId: randomUUID() } },
      timing: { kind: "timed", start: { kind: "word", anchor: { blockId: row.id, tokenId: first.id, affinity: "before", quotedWord: first.value, anchorVersion: row.version } },
        end: { kind: "audible_word_end", anchor: { blockId: row.id, tokenId: last.id, affinity: "after", quotedWord: last.value, anchorVersion: row.version } } },
      quoteBox: { researchQuoteId: randomUUID(), displayText: "A quote", speakerName: "", speakerTitle: "", citationText: "", italicSpan: null,
        templateRevision: EV24_QUOTE_BOX_TEMPLATE_REVISION, backgroundPayloadId: backgroundId } });
    await s.h.documents.putDocument(s.h.projectId, s.h.actors.owner!, { expectedRevision: head.revision, clientMutationId: randomUUID(), document });
    const page = await s.open("editor");
    const reload = async () => { await page.reload(); await page.locator('#next-frame[data-state="ready"]').waitFor(); };
    const card = page.locator(`[data-z33-card="${eventId}"]`);
    const button = card.getByRole("button", { name: "Cues and framing for quote background" });
    const editor = page.getByRole("dialog", { name: "Page presentation editor" });
    const camera = editor.getByLabel("Camera lane", { exact: true });
    const settled = () => expect.poll(() => editor.getAttribute("aria-busy"), patient).toBe("false");
    const action = (name: string) => editor.getByRole("button", { name, exact: true });
    const saved = async () => {
      const { document: current } = await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!);
      const live = current.activeDraft.blocks.find(block => block.id === row.id);
      if (live?.type !== "narration") throw new Error("Missing quote row");
      const background = live.primaryVisualSequence?.slots.find(item => item.kind === "content" && item.payload.kind === "visual" && item.payload.payloadId === backgroundId);
      if (background?.kind !== "content" || background.payload.kind !== "visual") throw new Error("Missing quote background");
      return { presentation: background.payload.articlePresentation, quote: live.overlayEvents.find(event => event.id === eventId) };
    };
    await card.getByText(/No saved page behind this quote box.*Add a page/).waitFor();
    expect(await button.count()).toBe(0);
    await page$(page, "toggle").click();
    await page$(page, "url").fill("https://capture.example.org/quote-article");
    await page$(page, "capture").click();
    await seed.complete(await queuedJob(s));
    await page$(page, "place").click();
    await expect.poll(async () => (await identities(s)).length, patient).toBe(1);
    await button.click();
    await settled();
    await action("Done").click();
    await editor.waitFor({ state: "detached" });
    await expect.poll(async () => (await saved()).presentation?.frames[0]?.preset, patient).toBe("wide");
    const wide = (await saved()).presentation!.frames[0]!.crop;
    const preview = async () => {
      const viewer = await s.open("viewer");
      expect(await viewer.getByRole("button", { name: "Cues and framing for quote background" }).count()).toBe(0);
      expect(await page$(viewer, "presentation").count()).toBe(0);
      const raster = viewer.waitForResponse(response => response.url().endsWith("/article-raster"), patient);
      await openPanel(viewer);
      expect((await raster).status()).toBe(200);
      const canvas = panel(viewer).locator("canvas.script-preview-article");
      await expect.poll(() => canvas.isVisible(), patient).toBe(true);
      await expect.poll(() => canvas.evaluate(node => (node as HTMLCanvasElement).getContext("2d")!.getImageData(480, 270, 1, 1).data[3]), patient).toBe(255);
      const pixels = await canvas.evaluate(node => (node as HTMLCanvasElement).toDataURL());
      await viewer.close();
      return pixels;
    };
    const before = await preview();
    await page.setViewportSize({ width: 1024, height: 768 });
    await button.press("Enter");
    await settled();
    await camera.locator("button[data-item-id]").first().click();
    await action("Top center").click();
    await settled();
    await expect.poll(async () => (await saved()).presentation?.frames[0]?.preset, patient).toBe("top_center");
    const zoomed = (await saved()).presentation!;
    expect(zoomed.frames[0]!.crop).not.toEqual(wide);
    await action("Done").click();
    await editor.waitFor({ state: "detached" });
    await reload();
    expect((await saved()).presentation).toEqual(zoomed);
    await button.press("Space");
    await settled();
    await camera.locator("button[data-item-id]").first().click();
    await expect.poll(() => action("Top center").getAttribute("aria-pressed"), patient).toBe("true");
    await page.keyboard.press("Escape");
    await editor.waitFor({ state: "detached" });
    expect(await preview()).not.toBe(before);

    await card.click({ position: { x: 12, y: 12 } });
    const field = card.getByLabel("Display text", { exact: true });
    await field.fill("Edited quote");
    await field.press("Tab");
    await expect.poll(async () => (await saved()).quote?.quoteBox?.displayText, patient).toBe("Edited quote");
    expect(await editor.count()).toBe(0);
    const blur = card.getByRole("checkbox", { name: "Blur and darken the background" });
    await blur.check();
    await expect.poll(async () => (await saved()).quote?.backgroundEffect?.enabled, patient).toBe(true);
    expect(await editor.count()).toBe(0);
    expect((await saved()).presentation).toEqual(zoomed);
  });
}, 180_000);

it("a newer capture too short for a saved highlight is refused on the card, and the article keeps its capture", async () => {
  const text = "The jury and the public disagreed about the evidence today";
  await capturing([text], async (s, seed) => {
    const page = await s.open("editor");
    await addCard(page, s.rows[0]!, text.length);
    await page$(page, "toggle").click();
    await page$(page, "url").fill("https://capture.example.org/article");
    await page$(page, "capture").click();
    await seed.complete(await queuedJob(s));
    await page$(page, "place").click();
    await expect.poll(async () => (await identities(s)).length, patient).toBe(1);
    const [pin] = await identities(s);
    const presentations = async () => (await s.h.documents.getDocument(s.h.projectId, s.h.actors.owner!)).document.activeDraft.blocks
      .flatMap(row => row.type === "narration" ? row.primaryVisualSequence?.slots ?? [] : [])
      .flatMap(slot => slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.articlePresentation
        ? [slot.payload.articlePresentation] : []);
    await page$(page, "presentation").click();
    const editor = page.getByRole("dialog", { name: "Page presentation editor" });
    await expect.poll(() => editor.getAttribute("aria-busy"), patient).toBe("false");
    await drawHighlight(page, "jury", 1);
    await expect.poll(async () => (await presentations())[0]?.groups.length, patient).toBe(1);
    await expect.poll(() => editor.getAttribute("aria-busy"), patient).toBe("false");
    await editor.getByRole("button", { name: "Done", exact: true }).click();
    await editor.waitFor({ state: "detached" });
    const kept = await presentations();
    expect(kept[0]!.frames).toHaveLength(2);
    // The new picture ends where the highlight starts. Positions are saved at a third of its pixels.
    const height = Math.floor(kept[0]!.groups[0]!.boxes[0].y) * 3;
    expect(height).toBeGreaterThan(0);

    // Today's capture browser always saves 3840×2160, so the shorter height is supplied where
    // the verified capture enters the document. The refusal, its reply and the card are real.
    const apply = Reflect.get(PageAuthoringService.prototype, "apply");
    const shorter = vi.spyOn(PageAuthoringService.prototype, "apply").mockImplementation(function (this: PageAuthoringService, ...args) {
      const port = Reflect.get(this, "port") as PageAuthoringPort;
      const stageLocal: PageAuthoringPort["stageLocal"] = async (...given) => {
        const local = await port.stageLocal(...given);
        return { ...local, height, region: { ...local.region, height } };
      };
      return apply.apply(new PageAuthoringService(Reflect.get(this, "documents") as ProjectDocumentService, { ...port, stageLocal }), args);
    });
    if (await page$(page, "toggle").getAttribute("aria-expanded") === "false") await page$(page, "toggle").click();
    await page$(page, "refresh").click();
    await seed.complete(await queuedJob(s));
    await page$(page, "compare").click();
    await page$(page, "use").click();
    await page.locator(".z32-page-failed").waitFor();
    expect(await page.locator(".z32-page-failed").innerText()).toContain(
      "A highlight or camera move falls outside the new capture. Move or delete it in Cues and framing, then try again.");
    expect(shorter).toHaveBeenCalledOnce();
    shorter.mockRestore();
    expect(await identities(s)).toEqual([pin]);
    expect(await presentations()).toEqual(kept);
    // The writer can still open the shot that was kept.
    await page$(page, "presentation").click();
    await expect.poll(() => editor.getAttribute("aria-busy"), patient).toBe("false");
  });
}, 120_000);
