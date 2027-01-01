import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { boundPrimaryFixture, researchId } from "../../contracts/test/issue-367-fixture.js";
import { buildPreviewPlanV2 } from "@vera/contracts/preview-plan-v2";
import { narrationAuthored, narrationEditorProjection, withAuthoredPresentation } from "../browser/next/youtube-presentation-model.js";
import { chromium, type Locator, type Page } from "playwright";
import { expect, it } from "vitest";
import type { mountYouTubePresentationEditor } from "../browser/next/youtube-presentation-editor.js";
import type { PresentationEvidence } from "../src/youtube-presentation-projection.js";
import { projectYouTubePresentation } from "../src/youtube-presentation-projection.js";
import { anchor, captureFixture, evidence, fixture, full, state, trimmedEvidence, twelveWords } from "./youtube-presentation-fixture.js";

type Mount = typeof mountYouTubePresentationEditor;
type Commit = NonNullable<Parameters<Mount>[0]["commit"]>;
type History = NonNullable<Parameters<Mount>[0]["history"]>;
type Authored = { frames: Parameters<Commit>[1]; groups: Parameters<Commit>[2] };
type Acknowledgement = Awaited<ReturnType<Commit>> & { available: { undo: boolean; redo: boolean } };
declare global {
  interface Window {
    mountCameraEditor: Mount;
    cameraEditor: ReturnType<Mount>;
    saveCamera: (...args: Parameters<Commit>) => Promise<Acknowledgement>;
    stepCameraHistory: (...args: Parameters<History>) => Promise<Acknowledgement>;
  }
}

async function mount(page: Page, size: "full" | "bounded" | "short" = "full", trim?: { start: number; end: number; extendFirst?: boolean },
  options: { cropWidth?: number; outputRaster?: { width: number; height: number }; captureWidth?: number; captureHeight?: number; throughEnd?: boolean;
    /** A blank presentation over twelve words, on a page measured with this player and comment. */
    blank?: { playerHeight: number; comment?: { y: number; height: number; textRight?: number } };
    untimed?: boolean; narrated?: boolean } = {}) {
  const { head, row, card } = fixture();
  const raster = captureFixture(options.captureWidth, options.captureHeight);
  const initial = state();
  if (size === "bounded") {
    initial.frames = [{ ...initial.frames[0]!, crop: { x: 0, y: 0, width: 1280 } }];
    initial.groups = [];
  }
  if (options.cropWidth !== undefined && initial.frames[0]) {
    initial.frames[0] = { ...initial.frames[0], crop: { x: 0, y: 0, width: options.cropWidth } };
  }
  if (options.blank) {
    const { revisionId } = raster.pin, { playerHeight, comment } = options.blank;
    Object.assign(initial, { frames: [], groups: [], player: { measured: { revisionId, x: 0, y: 112, width: 1280, height: playerHeight } },
      ...(comment && { topComment: { revisionId, x: 32, width: 1216, ...comment } }) });
  }
  if (options.throughEnd) delete initial.groups[0]!.off;
  if (trim) {
    row.visualOnlyTiming.selectedSourceRange = { startFrame: trim.start, durationFrames: trim.end - trim.start };
    if (trim.extendFirst) initial.frames[0]!.last = anchor(2);
  }
  let payload: Pick<typeof row.payload, "youtubePresentation"> = row.payload;
  let advanceVersion = () => { row.version++; };
  if (options.narrated) {
    const primary = boundPrimaryFixture();
    if (primary.slot.kind !== "content" || primary.slot.payload.kind !== "visual") throw new Error("Expected visual");
    primary.row.text = "same same then end";
    primary.row.tokens = ["same", "same", "then", "end"].map((value, i) => {
      const startOffset = [0, 5, 10, 15][i]!;
      return { id: researchId(879000 + i), value, startOffset, endOffset: startOffset + value.length, spoken: true };
    });
    head.document = primary.doc;
    Object.assign(card, { kind: "primary", rowId: primary.row.id, placementId: primary.slot.id, payloadId: primary.slot.payload.payloadId });
    payload = primary.slot.payload;
    advanceVersion = () => { primary.row.version++; };
  }
  payload.youtubePresentation = { ...initial, capture: raster.pin };
  const fullEvidence: PresentationEvidence = options.untimed ?
    { timing: { status: "unavailable", reason: "missing_clock" }, footage: null, durationSeconds: 1.5 } : options.blank ? twelveWords : trim ? trimmedEvidence(trim.start, trim.end) : size === "short" ? evidence : { ...evidence, timing: {
    status: "word", sourceTrackRole: "english_only", sourceBasis: full,
  } };
  const project = () => {
    const preview = options.narrated ? buildPreviewPlanV2({ document: head.document, frameRate: { numerator: 24, denominator: 1 },
      wordsPerMinute: 150, visualOnlyStillDurationMs: 3000 }) : undefined;
    const projection = projectYouTubePresentation(head, card.rowId, card.payloadId, fullEvidence, undefined, raster, preview)!;
    return options.outputRaster ? { ...projection, outputRaster: options.outputRaster } : projection;
  };
  const calls: Parameters<Commit>[] = [];
  const assets = new Map<string, string>();
  const base = "/packages/project-service-host/browser/next/";
  for (const name of [
    "youtube-presentation-editor.js", "youtube-presentation-editor.css", "youtube-presentation-model.js", "article-presentation-player.js",
    "youtube-highlight-editor-model.js", "youtube-highlight-box.js", "youtube-highlight-timing.js",
    "youtube-camera-editor-model.js", "youtube-camera-holds.js", "youtube-camera-crop.js",
    "youtube-timeline.js", "youtube-timeline-model.js", "youtube-timeline.css", "youtube-trim-projection.js", "youtube-trim-impact.js",
    "youtube-viewport.js", "youtube-viewport-model.js", "youtube-viewport.css",
  ]) assets.set(base + name, await readFile(new URL("../browser/next/" + name, import.meta.url), "utf8"));
  assets.set("/packages/contracts/browser/authoring-v2-json.js",
    await readFile(new URL("../../contracts/browser/authoring-v2-json.js", import.meta.url), "utf8"));
  await page.route("https://camera-editor.test/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") await route.fulfill({ contentType: "text/html", body:
      '<!doctype html><meta charset="utf-8">' +
      [...assets.keys()].filter(path => path.endsWith(".css")).map(path => '<link rel="stylesheet" href="' + path + '">').join("") +
      `<main id="next-page-scroller" style="position:fixed;${size === "full" ? "inset:0" : `top:120px;left:40px;width:620px;height:${size === "short" ? 360 : 510}px`}"></main><script type="module" src="/entry.js"></script>` });
    else if (path === "/entry.js") await route.fulfill({ contentType: "text/javascript", body:
      'import { mountYouTubePresentationEditor } from "' + base + 'youtube-presentation-editor.js";' +
      'import { createArticlePreviewClock, paintArticleFrame } from "' + base + 'article-presentation-player.js";' +
      'window.mountCameraEditor = args => mountYouTubePresentationEditor({...args, articlePreview: args.projection.narrationClock ? { createClock: createArticlePreviewClock, paint: paintArticleFrame } : undefined});' });
    else if (assets.has(path)) await route.fulfill({ contentType: path.endsWith(".css") ? "text/css" : "text/javascript", body: assets.get(path)! });
    else await route.abort();
  });
  // The actual mounted parent uses the shared asynchronous commit port; the
  // fixture acknowledges immutable authored candidates through real projection.
  // Authorization and trusted persistence themselves have separate service tests.
  // Model the shared writer's acknowledged immutable history: one successful
  // commit is one entry; history steps re-project a fresh revision. This fixture
  // tests mounted integration, not the shared writer's own persistence.
  type Canonical = NonNullable<typeof payload.youtubePresentation>;
  const canonical = (): Canonical => structuredClone(payload.youtubePresentation!);
  const undo: Canonical[] = [], redo: Canonical[] = [];
  const authored = (): Authored => {
    const saved = narrationEditorProjection(project()).saved!;
    return structuredClone({ frames: saved.frames, groups: saved.groups });
  };
  const available = () => ({ undo: undo.length > 0, redo: redo.length > 0 });
  const commitAuthored = (next: Authored): Canonical => {
    if (options.narrated) {
      const edit = narrationAuthored(project(), next.frames, next.groups);
      if (!edit) throw new Error("Expected canonical narration anchors");
      return withAuthoredPresentation(payload.youtubePresentation!, edit);
    }
    return { ...payload.youtubePresentation!, ...structuredClone(next) };
  };
  const acknowledge = (next: Canonical): Acknowledgement => {
    payload.youtubePresentation = structuredClone(next);
    advanceVersion(); head.revision++; head.document.rowEditRevision = (head.document.rowEditRevision ?? 0) + 1;
    return { ok: true, projection: project(), available: available() };
  };
  await page.exposeFunction("saveCamera", (...args: Parameters<Commit>) => {
    const [basis, frames, groups] = args;
    expect(basis.identity).toEqual(project().identity);
    expect({ frames, groups }).not.toEqual(authored());
    calls.push(args);
    const next = commitAuthored({ frames, groups });
    undo.push(canonical()); redo.length = 0;
    return acknowledge(next);
  });
  await page.exposeFunction("stepCameraHistory", (basis: Parameters<History>[0], direction: Parameters<History>[1]) => {
    expect(basis.identity).toEqual(project().identity);
    const [from, to] = direction === "undo" ? [undo, redo] : [redo, undo];
    const next = from.pop();
    if (!next) throw new Error("History unavailable");
    to.push(canonical());
    return acknowledge(next);
  });
  await page.goto("https://camera-editor.test/");
  await page.waitForFunction(() => typeof window.mountCameraEditor === "function");
  await page.evaluate(projection => {
    let available = { undo: false, redo: false };
    const receive = async (pending: Promise<Acknowledgement>) => {
      const result = await pending;
      available = result.available;
      return result;
    };
    window.cameraEditor = window.mountCameraEditor({
      frame: document.querySelector<HTMLElement>("#next-page-scroller")!,
      card: { title: "Synthetic repeated words" }, projection, current: () => true,
      onDone: () => window.cameraEditor(),
      commit: (...args) => receive(window.saveCamera(...args)),
      history: (...args) => receive(window.stepCameraHistory(...args)),
      historyAvailable: direction => available[direction],
    });
  }, project());
  return { calls, row, authored, canonical, historyDepth: () => ({ undo: undo.length, redo: redo.length }) };
}

it("shows the default camera and says when timing will be ready for a clip whose words are not timed", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await mount(page, "full", undefined, { blank: { playerHeight: 720 }, untimed: true });
    await page.getByAltText("Static audience camera view").waitFor();
    expect(await page.getByLabel("Presentation inspector").innerText()).toContain("Timing will be ready in about a day.");
    expect(await page.getByText("Timing will be ready in about a day", { exact: true }).isVisible()).toBe(true);
    expect(await page.getByRole("button", { name: "Add camera frame" }).getAttribute("aria-disabled")).toBe("true");
  } finally { await browser.close(); }
}, 60_000);

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
  it(`edits exact narration-clock camera and highlight cues on untimed footage at ${viewport.width}×${viewport.height}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport });
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const { canonical, calls } = await mount(page, "full", undefined, { narrated: true, untimed: true, blank: { playerHeight: 720 } });
      const words = page.getByLabel("Words", { exact: true });
      const menu = page.getByRole("group", { name: "Word actions" });
      const settled = () => page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
      await page.getByLabel("Narration camera and highlight preview").waitFor();
      expect(await page.getByText("Estimated narration timing · silent page preview", { exact: true }).isVisible()).toBe(true);
      await words.getByRole("button", { name: "same", exact: true }).nth(1).click();
      await menu.getByRole("button", { name: "Whole player" }).click();
      await settled();
      expect(canonical().frames).toEqual([]);
      expect(canonical().narration?.frames[0]?.first).toMatchObject({ tokenId: researchId(879001), quotedWord: "same" });
      await words.getByRole("button", { name: "then", exact: true }).click();
      await menu.getByRole("button", { name: "Add highlight" }).click();
      const image = (await page.locator(".yt-viewport__image").boundingBox())!;
      const canvas = (await page.getByLabel("YouTube source page").boundingBox())!;
      const x = Math.max(image.x, canvas.x) + 12, y = Math.max(image.y, canvas.y) + 12;
      await page.mouse.move(x, y); await page.mouse.down();
      await page.mouse.move(x + 40, y + 35, { steps: 4 }); await page.mouse.up();
      await settled();
      expect(calls).toHaveLength(2);
      const saved = canonical();
      expect(saved.groups).toEqual([]);
      expect(saved.narration?.groups[0]?.on).toMatchObject({ tokenId: researchId(879002), quotedWord: "then" });
      expect(await page.getByText(/about a day/u).count()).toBe(0);
      const press = async (name: "Undo" | "Redo") => { await page.getByRole("button", { name, exact: true }).click(); await settled(); };
      await press("Undo");
      expect(canonical().narration).toEqual({ frames: saved.narration?.frames, groups: [] });
      await press("Undo");
      expect(canonical().narration).toBeUndefined();
      await press("Redo"); await press("Redo");
      expect(canonical()).toEqual(saved);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  }, 60_000);
}

it("warns for the selected 160-unit crop and ignores source-canvas zoom and pan", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const { calls, row } = await mount(page, "full", undefined, { cropWidth: 160,
      captureWidth: 1920, captureHeight: 4320, outputRaster: { width: 1920, height: 1080 } });
    const frame = row.payload.youtubePresentation!.frames[0]!;
    await page.getByLabel("Camera lane", { exact: true }).locator(`[data-item-id="${frame.id}"]`).click();
    const warning = page.getByLabel("Crop softness warning");
    await expect.poll(() => warning.isVisible()).toBe(true);
    expect(await warning.textContent()).toContain("This crop may look soft at 1920 × 1080 output.");
    expect(await warning.textContent()).toContain("240 × 135 pixels for this frame.");
    const initialWarning = await warning.textContent();

    const image = page.locator(".yt-viewport__image");
    const beforeZoom = await image.getAttribute("style");
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(() => image.getAttribute("style")).not.toBe(beforeZoom);
    const afterZoom = await image.getAttribute("style");
    const canvas = page.getByLabel("YouTube source page");
    const bounds = (await canvas.boundingBox())!;
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(bounds.x + bounds.width / 2 - 40, bounds.y + bounds.height / 2 - 20, { steps: 3 });
    await page.mouse.up({ button: "middle" });
    await expect.poll(() => image.getAttribute("style")).not.toBe(afterZoom);
    expect(await warning.textContent()).toBe(initialWarning);
    expect(calls).toHaveLength(0);
  } finally { await browser.close(); }
}, 15_000);

it("clears the warning at a crop with one source pixel per output pixel", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const { row } = await mount(page, "bounded", undefined, { captureWidth: 1920, captureHeight: 4320,
      outputRaster: { width: 1920, height: 1080 } });
    const frame = row.payload.youtubePresentation!.frames[0]!;
    await page.getByLabel("Camera lane", { exact: true }).locator(`[data-item-id="${frame.id}"]`).click();
    const warning = page.getByLabel("Crop softness warning");
    expect(await warning.textContent()).toBe("");
  } finally { await browser.close(); }
}, 15_000);

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
  it(`mounts hold and directed transition edits at ${viewport.width}×${viewport.height}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport });
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const { calls, row, authored, historyDepth } = await mount(page);
      const a = row.payload.youtubePresentation!.frames[0]!, b = row.payload.youtubePresentation!.frames[1]!;
      const lane = page.getByLabel("Camera lane", { exact: true });
      const pair = lane.locator(`[data-from="${a.id}"][data-to="${b.id}"]`);
      await pair.click();
      const details = page.getByLabel("Camera transition", { exact: true });
      await details.getByRole("button", { name: "Linear", exact: true }).click();
      await page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
      expect(calls).toHaveLength(1);
      expect(await pair.getAttribute("data-type")).toBe("linear");
      expect(await pair.getAttribute("data-trim-status")).toBe("active");
      expect(await details.textContent()).not.toContain("Inactive");
      await lane.locator(`[data-item-id="${a.id}"]`).click();
      const inspector = page.locator(".yt-editor__inspector");
      const choices = details.getByRole("button", { name: /^(Eased|Linear|Cut)$/ });
      expect(await choices.count()).toBe(3);
      const inspectorBounds = (await inspector.boundingBox())!;
      for (const choice of await choices.all()) {
        const bounds = (await choice.boundingBox())!;
        expect(bounds.y).toBeGreaterThanOrEqual(inspectorBounds.y);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(inspectorBounds.y + inspectorBounds.height);
      }
      expect(await inspector.evaluate(node => node.scrollTop)).toBe(0);
      if (process.env.VERA_2004_SCREENSHOTS) await page.screenshot({
        path: `${process.env.VERA_2004_SCREENSHOTS}/candidate-${viewport.width}x${viewport.height}.png`,
      });
      await lane.getByRole("button", { name: "Frame A end edge" }).press("ArrowRight");
      await page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
      expect(calls).toHaveLength(2);
      expect(await pair.getAttribute("data-type")).toBe("touching");
      expect(await details.getByRole("button", { name: "Linear", exact: true }).isDisabled()).toBe(true);
      expect(row.payload.youtubePresentation!.frames[0]!.last).toEqual(anchor(2));
      expect(row.payload.youtubePresentation!.frames[0]!.outgoing).toBe("linear");
      await lane.getByRole("button", { name: "Frame A end edge" }).press("ArrowLeft");
      await page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
      expect(await pair.getAttribute("data-type")).toBe("linear");
      expect(calls).toHaveLength(3);
      await lane.locator(`[data-item-id="${a.id}"]`).click();
      const edge = lane.getByRole("button", { name: "Frame A end edge" });
      await edge.scrollIntoViewIfNeeded();
      const box = await edge.boundingBox();
      const word = await page.locator(`[data-word-id="${anchor(2).ref.tokenId}"]`).boundingBox();
      if (!box || !word) throw new Error("Missing full source edge or word");
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const preDrag = authored(), preHistory = historyDepth();
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(word.x + word.width, y);
      expect(calls).toHaveLength(3);
      expect(await pair.getAttribute("data-type")).toBe("touching");
      await page.mouse.move(x, y);
      await page.mouse.up();
      expect(calls).toHaveLength(3);
      expect(await pair.getAttribute("data-type")).toBe("linear");
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(word.x + word.width, y);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      expect(calls).toHaveLength(3);
      expect(await pair.getAttribute("data-type")).toBe("linear");
      expect(authored()).toEqual(preDrag);
      expect(historyDepth()).toEqual(preHistory);
      // A connector selection leaves the frame unselected. A direct edge
      // press must select the frame and retain capture across that redraw.
      await pair.click();
      expect(await lane.locator(`[data-item-id="${a.id}"]`).getAttribute("aria-pressed")).toBe("false");
      const unselectedEdge = (await edge.boundingBox())!;
      const startX = unselectedEdge.x + unselectedEdge.width / 2;
      const startY = unselectedEdge.y + unselectedEdge.height / 2;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      expect(await lane.locator(`[data-item-id="${a.id}"]`).getAttribute("aria-pressed")).toBe("true");
      const targetWord = (await page.locator(`[data-word-id="${anchor(2).ref.tokenId}"]`).boundingBox())!;
      await page.mouse.move(targetWord.x + targetWord.width, startY);
      expect(calls).toHaveLength(3);
      expect(await pair.getAttribute("data-type")).toBe("touching");
      await page.mouse.up();
      await expect.poll(() => calls.length).toBe(4);
      await page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
      expect(row.payload.youtubePresentation!.frames[0]!.last).toEqual(anchor(2));
      expect(row.payload.youtubePresentation!.frames[0]!.outgoing).toBe("linear");
      const postDrag = authored();
      expect(historyDepth()).toEqual({ undo: preHistory.undo + 1, redo: 0 });
      const undo = page.getByRole("button", { name: "Undo", exact: true });
      const redo = page.getByRole("button", { name: "Redo", exact: true });
      await undo.click();
      await expect.poll(authored).toEqual(preDrag);
      await expect.poll(() => redo.isEnabled()).toBe(true);
      expect(historyDepth()).toEqual({ undo: preHistory.undo, redo: 1 });
      expect(await pair.getAttribute("data-type")).toBe("linear");
      await redo.click();
      await expect.poll(authored).toEqual(postDrag);
      await expect.poll(() => undo.isEnabled()).toBe(true);
      expect(historyDepth()).toEqual({ undo: preHistory.undo + 1, redo: 0 });
      expect(await pair.getAttribute("data-type")).toBe("touching");
      await page.getByRole("button", { name: "Done", exact: true }).click();
      expect(await page.getByRole("dialog", { name: "YouTube presentation editor" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  });
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
  it(`undoes each easing choice inside the editor from the keyboard at ${viewport.width}×${viewport.height}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport });
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const { calls, row, authored, historyDepth } = await mount(page);
      const [a, b] = row.payload.youtubePresentation!.frames;
      // Hold each save open, and count undo keys the script behind the editor would take (z50-typing.js mountUndoKeys).
      await page.evaluate(() => {
        const save = window.saveCamera;
        const held = window as unknown as { releaseSave: () => void; scriptUndo: number };
        held.scriptUndo = 0;
        window.saveCamera = async (...args) => {
          await new Promise<void>(resolve => { held.releaseSave = resolve; });
          return save(...args);
        };
        document.addEventListener("keydown", event => {
          if (event.key === "z" && !(event.target as Element).closest(".yt-editor")) held.scriptUndo++;
        }, true);
      });
      const release = () => page.evaluate(() => (window as unknown as { releaseSave: () => void }).releaseSave());
      const settled = () => page.waitForFunction(() =>
        document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
      const editor = page.getByRole("dialog", { name: "YouTube presentation editor" });
      const details = page.getByLabel("Camera transition", { exact: true });
      const focused = () => page.evaluate(() => document.activeElement?.textContent);
      await page.getByLabel("Camera lane", { exact: true }).locator(`[data-from="${a!.id}"][data-to="${b!.id}"]`).click();
      expect(await page.getByRole("heading", { name: "Preview", exact: true })
        .evaluate(node => node.nextElementSibling?.className)).toBe("yt-editor__preview");

      // The move starts eased, so Linear and Cut come first; Eased then follows a saved Linear.
      const choose = async (name: string, type: string, again?: string) => {
        const before = calls.length;
        await details.getByRole("button", { name, exact: true }).click();
        expect(await editor.getAttribute("aria-busy")).toBe("true");
        const choices = details.getByRole("button", { name: /^(Eased|Linear|Cut)$/ });
        for (const choice of await choices.all()) expect(await choice.getAttribute("aria-disabled")).toBe("true");
        expect(await focused()).toBe(name);
        if (again) {
          // Neither the keyboard nor the mouse can choose again while this one saves.
          await page.keyboard.press("Enter");
          const other = (await details.getByRole("button", { name: again, exact: true }).boundingBox())!;
          await page.mouse.click(other.x + other.width / 2, other.y + other.height / 2);
        }
        await release();
        await settled();
        expect(calls).toHaveLength(before + 1);
        expect(authored().frames[0]!.outgoing).toBe(type);
        expect(await focused()).toBe(again ?? name);
      };
      const undoes = async (name: string, type: string) => {
        const before = authored(), depth = historyDepth();
        await choose(name, type);
        await page.keyboard.press("Meta+z");
        await expect.poll(authored).toEqual(before);
        await settled();
        expect(historyDepth()).toEqual({ undo: depth.undo, redo: 1 });
        expect(await editor.isVisible()).toBe(true);
        expect(await focused()).toBe(name);
      };
      await undoes("Linear", "linear");
      await undoes("Cut", "cut");
      await choose("Linear", "linear", "Cut");
      await undoes("Eased", "ease");
      // Deleting a frame removes its button; keyboard undo still belongs to the editor.
      const beforeDelete = authored();
      await page.getByLabel("Camera lane", { exact: true }).locator(`[data-item-id="${a!.id}"]`).click();
      await details.getByRole("button", { name: "Linear", exact: true }).waitFor();
      await page.getByRole("button", { name: "Delete camera frame", exact: true }).click();
      await release();
      await settled();
      expect(authored().frames.some(frame => frame.id === a!.id)).toBe(false);
      await page.keyboard.press("Meta+z");
      await expect.poll(authored).toEqual(beforeDelete);
      await settled();
      expect(await editor.isVisible()).toBe(true);
      expect(await page.evaluate(() => (window as unknown as { scriptUndo: number }).scriptUndo)).toBe(0);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  });
}

type Behind = { release?: () => void; mountScriptKeys: (document: Document, edits: object) => void };

// The script behind the editor, with its own Undo keys (z50-typing.js mountUndoKeys) and text they change.
// Every save and history step stays open until release().
async function scriptBehindEditor(page: Page) {
  const bundle = await build({ bundle: true, write: false, format: "iife", stdin: {
    contents: 'import { mountUndoKeys } from "./z50-typing.js"; window.mountScriptKeys = mountUndoKeys;',
    resolveDir: fileURLToPath(new URL("../browser/next/", import.meta.url)),
  } });
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
  await page.evaluate(() => {
    const behind = window as unknown as Behind;
    const script = document.createElement("p");
    script.id = "script-text";
    script.textContent = "Script";
    document.body.prepend(script);
    behind.mountScriptKeys(document, { writable: true, writingTarget: () => false,
      undo: () => { script.textContent += " undone"; }, redo: () => { script.textContent += " redone"; } });
    const save = window.saveCamera, step = window.stepCameraHistory;
    const held = () => new Promise<void>(resolve => { behind.release = resolve; });
    window.saveCamera = async (...args) => { await held(); return save(...args); };
    window.stepCameraHistory = async (...args) => { await held(); return step(...args); };
  });
  const busy = () => page.locator(".yt-editor").getAttribute("aria-busy");
  return {
    busy,
    scriptText: () => page.locator("#script-text").textContent(),
    inEditor: () => page.evaluate(() => !!document.activeElement?.closest(".yt-editor")),
    release: async () => {
      expect(await busy()).toBe("true");
      await page.evaluate(() => (window as unknown as Behind).release!());
      await page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
    },
  };
}

for (const kind of ["camera", "highlight"] as const) for (const input of ["mouse", "keyboard"] as const) {
  it(`keeps Undo, Redo and Escape in the editor after a ${kind} edge edit by ${input}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const { calls, authored, historyDepth } = await mount(page);
      const { busy, scriptText, release } = await scriptBehindEditor(page);
      const initial = authored();
      const item = kind === "camera" ? initial.frames[1]! : initial.groups[0]!;
      const lane = page.getByLabel(kind === "camera" ? "Camera lane" : "Highlight lane", { exact: true });
      const edge = lane.locator(`[data-${kind === "camera" ? "hold" : "highlight"}-id="${item.id}"][data-edge="start"]`);
      const focused = () => edge.evaluate(node => node === document.activeElement);
      await lane.locator(`[data-item-id="${item.id}"]`).click();
      if (input === "keyboard") await edge.press("ArrowLeft");
      else {
        const box = (await edge.boundingBox())!;
        const word = (await page.locator(`[data-word-id="${anchor(kind === "camera" ? 2 : 0).ref.tokenId}"]`).boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(word.x + 2, box.y + box.height / 2, { steps: 3 });
        await page.mouse.up();
      }
      await release();
      const edited = authored();
      expect(edited).not.toEqual(initial);
      expect(calls).toHaveLength(1);
      expect(await focused()).toBe(true);

      for (const [first, target, depth] of [["Meta+z", initial, { undo: 0, redo: 1 }],
        ["Meta+Shift+z", edited, { undo: 1, redo: 0 }], ["Meta+z", initial, { undo: 0, redo: 1 }]] as const) {
        await page.keyboard.press(first);
        expect(await busy()).toBe("true");
        // Still saving: none of these may reach the script or start another step.
        for (const key of ["Meta+z", "Meta+Shift+z", "Escape"]) await page.keyboard.press(key);
        expect(await scriptText()).toBe("Script");
        expect(await focused()).toBe(true);
        expect(await edge.getAttribute("aria-disabled")).toBe("true");
        await release();
        expect(authored()).toEqual(target);
        expect(historyDepth()).toEqual(depth);
        expect(await focused()).toBe(true);
      }
      // Nothing is left to undo. The key still belongs to the editor, and Escape closes it.
      await page.keyboard.press("Meta+z");
      expect(await scriptText()).toBe("Script");
      expect(calls).toHaveLength(1);
      await page.keyboard.press("Escape");
      expect(await page.locator(".yt-editor").count()).toBe(0);
      expect(await scriptText()).toBe("Script");
    } finally { await browser.close(); }
  });
}

it("keeps the keyboard in the editor when a save blocks or removes the focused control", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const { authored } = await mount(page);
    const { busy, scriptText, inEditor, release } = await scriptBehindEditor(page);
    const [a, b] = authored().frames;
    const camera = page.getByLabel("Camera lane", { exact: true });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const pair = camera.locator(`[data-from="${a!.id}"][data-to="${b!.id}"]`);
    const edge = button("Frame A end edge");
    const word = page.locator(`[data-word-id="${anchor(2).ref.tokenId}"]`);
    const staysInside = async (control: string) => {
      expect(await busy(), control).toBe("true");
      await page.keyboard.press("Meta+z");
      expect(await scriptText(), control).toBe("Script");
      expect(await inEditor(), control).toBe(true);
      await release();
      expect(await inEditor(), control).toBe(true);
    };
    const undoFrom = async (control: string) => { await page.keyboard.press("Meta+z"); await staysInside(control); };
    // One saved edit to undo: frame A's end moves right by a word, so its move to B becomes a touching cut.
    const edit = async () => {
      await camera.locator(`[data-item-id="${a!.id}"]`).click();
      await edge.press("ArrowRight");
      await release();
    };
    const initial = authored();

    await edit();
    await pair.click();
    await undoFrom("transition");
    await edit();
    await button("Done").focus();
    await undoFrom("Done");
    await edit();
    await button("Undo").click();
    await staysInside("Undo");
    await button("Redo").click();
    await staysInside("Redo");
    await word.click();
    expect(await button("Add highlight").last().evaluate(node => node === document.activeElement)).toBe(true);
    await undoFrom("word menu");
    await edit();
    await button("Add highlight").first().click();
    await button("Cancel").focus();
    await undoFrom("Cancel choosing a word");
    await edit();
    await button("Add highlight").first().click();
    await word.click();
    await page.getByLabel("Presentation inspector").getByRole("button", { name: "Cancel" }).focus();
    await undoFrom("Cancel drawing");
    expect(authored()).toEqual(initial);

    // An easing button is ruled out when Redo makes the two frames touch.
    await pair.click();
    await button("Linear").focus();
    await page.keyboard.press("Meta+Shift+z");
    await staysInside("easing");
    expect(await pair.getAttribute("data-type")).toBe("touching");
    await undoFrom("inspector");

    // Adding a frame from the menu or the toolbar, then undoing it while its block has focus.
    for (const from of ["menu", "toolbar"]) {
      if (from === "toolbar") {
        await button("Add camera frame").first().click();
        await page.getByRole("group", { name: "Choose a framing" }).getByRole("button", { name: "Details" }).click();
      }
      await word.click();
      if (from === "menu") await page.getByRole("group", { name: "Word actions" }).getByRole("button", { name: "Details" }).click();
      await staysInside(`add from ${from}`);
      const added = authored().frames.find(frame => frame.id !== a!.id && frame.id !== b!.id)!;
      await camera.locator(`[data-item-id="${added.id}"]`).focus();
      await undoFrom("removed block");
      expect(authored()).toEqual(initial);
    }
    await page.keyboard.press("Escape");
    expect(await page.locator(".yt-editor").count()).toBe(0);
    expect(await scriptText()).toBe("Script");
  } finally { await browser.close(); }
});

// On the trimmed clip the highlight runs through the end, so its right edge is drawn at Out, away from any word.
for (const trim of [undefined, { start: 24, end: 84, extendFirst: true }]) {
  it(`saves nothing when an editable edge is clicked without dragging${trim ? " on a trimmed clip" : ""}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
      const { calls, authored, historyDepth } = await mount(page, "full", trim, { throughEnd: !!trim });
      const before = authored();
      const edges = page.locator(".youtube-timeline__edge");
      const count = await edges.count();
      expect(count).toBe(4); // A's end, B's start and both highlight edges
      for (let i = 0; i < count; i++) {
        const edge = edges.nth(i);
        await edge.scrollIntoViewIfNeeded();
        const box = (await edge.boundingBox())!;
        // Aim inside the edge's own block: where two blocks touch, the selected one owns the shared boundary.
        const inside = await edge.getAttribute("data-edge") === "start" ? box.width - 2 : 2;
        await page.mouse.click(box.x + inside, box.y + box.height / 2);
        // The click did reach the edge: it selected the block and left focus on the handle.
        expect(await edge.evaluate(node => node === document.activeElement)).toBe(true);
        expect(await page.locator(".yt-editor").getAttribute("aria-busy")).toBe("false");
      }
      expect(calls).toHaveLength(0);
      expect(authored()).toEqual(before);
      expect(historyDepth()).toEqual({ undo: 0, redo: 0 });
    } finally { await browser.close(); }
  });
}

it("restores both authored lanes with one Undo and Redo per unselected edge drag", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const { calls, authored, historyDepth } = await mount(page);
    const camera = page.getByLabel("Camera lane", { exact: true });
    const highlight = page.getByLabel("Highlight lane", { exact: true });
    const initial = authored();
    const first = camera.locator(`[data-item-id="${initial.frames[0]!.id}"]`);
    const group = highlight.locator(`[data-item-id="${initial.groups[0]!.id}"]`);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    const redo = page.getByRole("button", { name: "Redo", exact: true });
    const idle = () => page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
    const word = (index: number) => page.locator(`[data-word-id="${anchor(index).ref.tokenId}"]`).boundingBox();
    const drag = async (edge: ReturnType<Page["locator"]>, target: number, cancel = false) => {
      await edge.scrollIntoViewIfNeeded();
      const box = (await edge.boundingBox())!;
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(target, y, { steps: 3 });
      if (cancel) await page.keyboard.press("Escape");
      await page.mouse.up();
      await idle();
    };
    const verify = async (edge: ReturnType<Page["locator"]>, target: number, expected: Authored) => {
      const before = authored(), depth = historyDepth(), writes = calls.length;
      await drag(edge, target, true);
      expect(authored()).toEqual(before);
      expect(historyDepth()).toEqual(depth);
      expect(calls).toHaveLength(writes);
      // Re-select a different block so the terminal drag also starts unselected.
      await first.click();
      await drag(edge, target);
      await expect.poll(authored).toEqual(expected);
      await idle();
      expect(calls).toHaveLength(writes + 1);
      expect(historyDepth()).toEqual({ undo: depth.undo + 1, redo: 0 });
      await undo.click();
      await expect.poll(authored).toEqual(before);
      await idle();
      expect(historyDepth()).toEqual({ undo: depth.undo, redo: 1 });
      await redo.click();
      await expect.poll(authored).toEqual(expected);
      await idle();
      expect(historyDepth()).toEqual({ undo: depth.undo + 1, redo: 0 });
    };
    await first.click();
    const w2 = (await word(2))!;
    const movedCamera = { ...initial, frames: [initial.frames[0]!, { ...initial.frames[1]!, first: anchor(2) }] };
    await verify(camera.getByRole("button", { name: "Frame B start edge" }), w2.x, movedCamera);
    const w0 = (await word(0))!;
    const movedHighlight = { ...movedCamera, groups: [{ ...initial.groups[0]!, on: anchor(0) }] };
    await first.click();
    expect(await group.getAttribute("aria-pressed")).toBe("false");
    await verify(highlight.locator(`[data-highlight-id="${initial.groups[0]!.id}"][data-edge="start"]`), w0.x + 2, movedHighlight);
    const track = (await page.locator(".youtube-timeline__track").boundingBox())!;
    const throughEnd = structuredClone(movedHighlight);
    delete throughEnd.groups[0]!.off;
    await first.click();
    await verify(highlight.locator(`[data-highlight-id="${initial.groups[0]!.id}"][data-edge="end"]`), track.x + track.width - 12, throughEnd);
    expect(await highlight.getByRole("button", { name: "Highlight fade-out start · Through end" }).count()).toBe(1);
  } finally { await browser.close(); }
});

/** Every save lets the page render, when a disabled control loses focus. `press` fails if the script behind the editor would take the key (z50-typing.js mountUndoKeys). */
async function mountKeyboardHistory(page: Page) {
  const { authored, historyDepth } = await mount(page);
  await page.evaluate(() => {
    const rendered = () => new Promise(resolve => setTimeout(resolve, 60));
    const { saveCamera, stepCameraHistory } = window;
    window.saveCamera = async (...args) => { await rendered(); return saveCamera(...args); };
    window.stepCameraHistory = async (...args) => { await rendered(); return stepCameraHistory(...args); };
    const counted = window as unknown as { scriptUndo: number };
    counted.scriptUndo = 0;
    document.addEventListener("keydown", event => {
      if (/^z$/iu.test(event.key) && !(event.target as Element).closest(".yt-editor")) counted.scriptUndo++;
    }, true);
  });
  const idle = () => page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
  const press = async (key: string, expected: Authored) => {
    await page.keyboard.press(key);
    expect(await page.evaluate(() => (window as unknown as { scriptUndo: number }).scriptUndo)).toBe(0);
    await expect.poll(authored).toEqual(expected);
    await idle();
  };
  const nudge = async () => {
    const before = authored();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(authored).not.toEqual(before);
    await idle();
    return authored();
  };
  return { authored, historyDepth, idle, press, nudge };
}

for (const { name, kind, target } of [
  { name: "camera", kind: "camera", target: 2 }, { name: "highlight", kind: "highlight", target: 0 },
] as const) {
  it(`keeps repeated undo and redo keys in the editor after a ${name} edge moves`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const { authored, historyDepth, idle, press, nudge } = await mountKeyboardHistory(page);
      const initial = authored();
      const id = kind === "camera" ? initial.frames[1]!.id : initial.groups[0]!.id;
      const lane = page.getByLabel(kind === "camera" ? "Camera lane" : "Highlight lane", { exact: true });
      const edge = lane.locator(`[data-${kind === "camera" ? "hold" : "highlight"}-id="${id}"][data-edge="start"]`);
      const focused = () => edge.evaluate(node => node === document.activeElement);
      // Undo, Redo, Undo, then one more Undo with nothing left to undo.
      const cycle = async () => {
        const after = authored();
        expect(after).not.toEqual(initial);
        expect(await focused()).toBe(true);
        await press("Meta+z", initial);
        await press("Meta+Shift+z", after);
        await press("Meta+z", initial);
        await press("Meta+z", initial);
        expect(historyDepth()).toEqual({ undo: 0, redo: 1 });
        expect(await focused()).toBe(true);
      };
      await lane.locator(`[data-item-id="${id}"]`).click();
      const box = (await edge.boundingBox())!;
      const word = (await page.locator(`[data-word-id="${anchor(target).ref.tokenId}"]`).boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(word.x + 1, box.y + box.height / 2, { steps: 3 });
      await page.mouse.up();
      await expect.poll(authored).not.toEqual(initial);
      await idle();
      await cycle();
      await nudge();
      await cycle();
    } finally { await browser.close(); }
  });
}

it("keeps undo and redo keys in the editor after its Undo button and on a selected connector", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const { authored, idle, press, nudge } = await mountKeyboardHistory(page);
    const initial = authored();
    const [a, b] = initial.frames;
    const camera = page.getByLabel("Camera lane", { exact: true });
    await camera.locator(`[data-item-id="${b!.id}"]`).click();
    await camera.getByRole("button", { name: "Frame B start edge" }).focus();
    const nudged = await nudge();
    // The button is disabled while saving and once nothing is left to undo.
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(authored).toEqual(initial);
    await idle();
    await press("Meta+Shift+z", nudged);
    const connector = camera.locator(`[data-from="${a!.id}"][data-to="${b!.id}"]`);
    await connector.click();
    await press("Meta+z", initial);
    expect(await connector.evaluate(node => node === document.activeElement)).toBe(true);
    await press("Meta+Shift+z", nudged);
  } finally { await browser.close(); }
});

// The editor is bounded by the script workspace, not the entire browser.
// Check the actual four corner hit targets after Fit all in a compact workspace.
it("keeps a full-page-width camera frame editable when the timeline crowds a bounded workspace", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const { calls, row } = await mount(page, "bounded");
    const frame = row.payload.youtubePresentation!.frames[0]!;
    await page.getByLabel("Camera lane", { exact: true }).locator(`[data-item-id="${frame.id}"]`).click();
    await page.getByRole("button", { name: "Show all frames" }).click();
    for (const role of ["nw", "ne", "sw", "se"]) {
      const corner = page.locator(`[data-overlay-id="${frame.id}"][data-hit-role="${role}"]`);
      await expect.poll(() => corner.evaluate(node => {
        const r = node.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === node;
      })).toBe(true);
    }
    const corner = page.locator(`[data-overlay-id="${frame.id}"][data-hit-role="se"]`);
    const outline = page.locator(`[data-overlay-id="${frame.id}"][data-hit-role="body"]`);
    const handle = (await corner.boundingBox())!, original = (await outline.boundingBox())!;
    const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - original.width / 4, y - original.height / 4, { steps: 4 });
    await expect.poll(async () => (await outline.boundingBox())?.width ?? Infinity).toBeLessThan(original.width);
    expect(calls).toHaveLength(0);
    await page.mouse.up();
    await expect.poll(() => calls.length).toBe(1);
    await page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
    expect(row.payload.youtubePresentation!.frames[0]!.crop.width).toBeLessThan(frame.crop.width);
  } finally { await browser.close(); }
});

it("keeps retained camera and highlight items clickable below the pinned words in a short workspace", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const { calls, row } = await mount(page, "short");
    const editor = page.getByRole("dialog", { name: "YouTube presentation editor" });
    const frame = row.payload.youtubePresentation!.frames[1]!;
    const camera = editor.getByLabel("Camera lane", { exact: true }).locator(`[data-item-id="${frame.id}"]`);
    const highlight = editor.getByLabel("Highlight lane", { exact: true }).locator(`[data-item-id="${row.payload.youtubePresentation!.groups[0]!.id}"]`);
    const scroll = editor.getByLabel("Scroll word timeline");
    expect(await camera.getAttribute("data-trim-status")).toBe("inactive");
    await camera.click();
    expect(await camera.getAttribute("aria-pressed")).toBe("true");
    expect(await editor.getByLabel("Presentation inspector").textContent()).toContain("Outside the current trim");
    await highlight.click();
    expect(await highlight.getAttribute("aria-pressed")).toBe("true");
    expect(await scroll.evaluate(node => {
      const strip = node.querySelector(".youtube-timeline__pinned")!.getBoundingClientRect();
      const bounds = node.getBoundingClientRect();
      return strip.top >= bounds.top - 1 && bounds.bottom - strip.bottom >= 22;
    })).toBe(true);
    expect(calls).toHaveLength(0);
    await editor.getByRole("button", { name: "Done", exact: true }).click();
    expect(await editor.count()).toBe(0);
  } finally { await browser.close(); }
});

// The source gap is 3.7–4.5 seconds. Trim can clip either or both ends,
// without changing the authored pair or silently inventing a touching cut.
for (const trim of [{ start: 60, end: 96 }, { start: 0, end: 60 }, { start: 60, end: 66 }]) {
  it(`keeps the intersecting transition selectable with trim ${trim.start}–${trim.end}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
      const { calls, row } = await mount(page, "full", trim);
      const [a, b] = row.payload.youtubePresentation!.frames;
      const lane = page.getByLabel("Camera lane", { exact: true });
      const pair = lane.locator(`[data-from="${a!.id}"][data-to="${b!.id}"]`);
      expect(await pair.count()).toBe(1);
      await pair.click();
      expect(await pair.getAttribute("aria-pressed")).toBe("true");
      expect(await pair.getAttribute("data-type")).toBe("ease");
      expect(await pair.getAttribute("data-trim-status")).toBe("inactive");
      expect(await pair.getAttribute("aria-label")).toBe("Transition A to B: Eased · Inactive");
      expect(await pair.evaluate(n => getComputedStyle(n).borderTopStyle)).toBe("dotted");
      const details = page.getByLabel("Camera transition", { exact: true });
      expect(await details.textContent()).toContain("Inactive");
      expect(await details.textContent()).toContain("Both neighboring holds");
      expect(await details.getByRole("button", { name: "Eased", exact: true }).getAttribute("aria-pressed")).toBe("true");
      expect(calls).toHaveLength(0);
      await details.getByRole("button", { name: "Cut", exact: true }).click();
      await page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
      expect(calls).toHaveLength(1);
      expect(await pair.getAttribute("data-type")).toBe("cut");
      expect(row.payload.youtubePresentation!.frames).toEqual([{ ...a, outgoing: "cut" }, b]);
    } finally { await browser.close(); }
  });
}

it("pins a clipped first camera start without rewriting its authored anchor", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const { calls, row } = await mount(page, "full", { start: 24, end: 96, extendFirst: true });
    const a = row.payload.youtubePresentation!.frames[0]!;
    const lane = page.getByLabel("Camera lane", { exact: true });
    const hold = lane.locator(`[data-item-id="${a.id}"]`);
    expect(await hold.getAttribute("data-trim-status")).toBe("clipped");
    await hold.click();
    expect(await lane.getByRole("button", { name: "Frame A start edge" }).count()).toBe(0);
    expect(await lane.getByRole("button", { name: "Frame A end edge" }).count()).toBe(1);
    expect(calls).toHaveLength(0);
    expect(row.payload.youtubePresentation!.frames[0]).toEqual(a);
  } finally { await browser.close(); }
});

// Player and comment sizes of the two captures in the approved design (#2004).
const pages = { "16:9": { playerHeight: 720, comment: { y: 1510, height: 270, textRight: 460 } },
  "4:3": { playerHeight: 960, comment: { y: 1750, height: 324, textRight: 968 } } };
const framed = {
  "16:9": { whole_player: [-579.05, 0, 2438.1], video: [0, 112, 1280], details: [0, 650, 1280], top_comment: [-102.86, 1414.86, 731.43] },
  "4:3": { whole_player: [-579.05, 0, 2438.1], video: [-213.33, 112, 1706.67], details: [0, 890, 1280], top_comment: [-102.86, 1654.86, 1118.86] },
};
const names = { whole_player: "Whole player", video: "Video", details: "Details", top_comment: "Top comment" };
for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) for (const shape of ["16:9", "4:3"] as const) {
  it(`sets a framing on the first word and another on the tenth of a ${shape} page at ${viewport.width}×${viewport.height}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport });
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const { calls, authored, historyDepth } = await mount(page, "full", undefined, { blank: pages[shape] });
      const settled = () => page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
      const painted = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const word = (n: number) => page.getByLabel("Words", { exact: true }).getByRole("button", { name: "word" + n, exact: true });
      const menu = page.getByRole("group", { name: "Word actions" }), bar = page.getByRole("group", { name: "Choose a framing" });
      const near = (crop: { x: number; y: number; width: number }, key: keyof typeof names) =>
        [crop.x, crop.y, crop.width].forEach((value, i) => { expect(value, key).toBeCloseTo(framed[shape][key][i]!, 2); });
      const onScreen = async (node: Locator) => {
        const box = (await node.boundingBox())!;
        expect(Math.min(box.x, box.y)).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      };

      // One click on the word and one on the framing.
      await word(1).click();
      expect(await menu.getByRole("button").allTextContents()).toEqual(["Whole player", "Video", "Details", "Top comment", "Add highlight"]);
      await onScreen(menu);
      if (process.env.VERA_2004_SCREENSHOTS) await page.screenshot({ path: `${process.env.VERA_2004_SCREENSHOTS}/menu-${shape.replace(":", "x")}-${viewport.width}.png` });
      await menu.getByRole("button", { name: "Whole player" }).click();
      await settled();
      // From the toolbar the framing comes first, then the word; Escape and Cancel leave.
      const add = page.locator(".youtube-timeline__toolbar").getByRole("button", { name: "Add camera frame" });
      await add.click();
      await onScreen(bar);
      await page.keyboard.press("Escape");
      expect(await bar.isVisible()).toBe(false);
      expect(await add.evaluate(node => node === document.activeElement)).toBe(true);
      await add.click();
      await bar.getByRole("button", { name: "Video" }).click();
      expect(await page.locator(".youtube-timeline__guidance").textContent()).toBe("Choose a word for Video.");
      await page.getByRole("button", { name: "Cancel" }).click();
      expect(await page.locator(".youtube-timeline__guidance").isVisible()).toBe(false);
      await add.click();
      await bar.getByRole("button", { name: "Top comment" }).click();
      await word(10).click();
      await settled();

      expect(calls.map(([, , , label]) => label)).toEqual(["Add camera frame", "Add camera frame"]);
      expect(historyDepth()).toEqual({ undo: 2, redo: 0 });
      const [first, second] = authored().frames;
      near(first!.crop, "whole_player"); near(second!.crop, "top_comment");
      expect([first!.preset, first!.first.ordinal, first!.outgoing]).toEqual(["whole_player", 0, "ease"]);
      expect([second!.preset, second!.first.ordinal]).toEqual(["top_comment", 9]);
      const pair = page.getByLabel("Camera lane", { exact: true }).locator("[data-from]");
      expect(await pair.getAttribute("data-type")).toBe("ease");
      // The last frame holds to the end: its block reaches Out.
      const block = (await page.locator(`[data-item-id="${second!.id}"]`).boundingBox())!, out = (await page.locator(".youtube-timeline__trim.is-out").boundingBox())!;
      expect(Math.abs(block.x + block.width - out.x - out.width)).toBeLessThanOrEqual(2);

      // The word already has a frame, so it offers none and says why.
      await word(10).click();
      for (const name of Object.values(names)) expect(await menu.getByRole("button", { name }).isDisabled()).toBe(true);
      expect(await menu.textContent()).toContain("Camera frame overlaps an existing hold");
      await page.keyboard.press("Escape");

      // Every framing can be swapped in from the inspector, each one saved step, with white where it passes the page.
      const inspector = page.locator(".yt-editor__inspector");
      await page.locator(`[data-item-id="${second!.id}"]`).click();
      const grid = (await inspector.locator(".yt-presets").boundingBox())!;
      const previewBounds = (await inspector.locator(".yt-editor__preview").boundingBox())!;
      if (viewport.width === 1024) {
        const panel = (await inspector.boundingBox())!;
        expect(await inspector.evaluate(node => node.scrollTop)).toBe(0);
        expect(grid.y).toBeGreaterThanOrEqual(panel.y);
        expect(grid.y + grid.height).toBeLessThanOrEqual(panel.y + panel.height);
        expect(grid.y + grid.height).toBeLessThanOrEqual(previewBounds.y);
      } else {
        expect(grid.y).toBeGreaterThanOrEqual(previewBounds.y + previewBounds.height);
      }
      for (const key of ["video", "details", "whole_player", "top_comment"] as const) {
        const depth = historyDepth().undo;
        await page.getByRole("button", { name: "Zoom in" }).click();
        const choice = inspector.getByRole("button", { name: names[key], exact: true });
        await choice.click();
        await settled();
        expect(historyDepth().undo).toBe(depth + 1);
        near(authored().frames[1]!.crop, key);
        expect(authored().frames[1]!.preset).toBe(key);
        expect(await choice.getAttribute("aria-pressed")).toBe("true");
        expect(await choice.evaluate(node => node === document.activeElement), "Cmd+Z stays in the editor").toBe(true);
        // It comes back into view on the source page.
        await painted();
        const canvas = (await page.getByLabel("YouTube source page").boundingBox())!;
        const outline = (await page.locator(`.yt-viewport__outline[data-overlay-id="${second!.id}"]`).boundingBox())!;
        expect(outline.x).toBeGreaterThanOrEqual(canvas.x);
        expect(outline.y).toBeGreaterThanOrEqual(canvas.y);
        expect(outline.x + outline.width).toBeLessThanOrEqual(canvas.x + canvas.width);
        expect(outline.y + outline.height).toBeLessThanOrEqual(canvas.y + canvas.height);
        // The preview is the same framing over the same white.
        const preview = page.locator(".yt-editor__preview");
        expect(await preview.evaluate(node => getComputedStyle(node).backgroundColor)).toBe("rgb(255, 255, 255)");
        const box = (await preview.boundingBox())!, shot = (await page.locator(".yt-editor__shot").boundingBox())!;
        const [x, , width] = framed[shape][key];
        expect(shot.x - box.x).toBeCloseTo(-x! / width! * box.width, 0);
        expect(shot.width).toBeCloseTo(1280 / width! * box.width, 0);
      }
      if (process.env.VERA_2004_SCREENSHOTS) await page.screenshot({ path: `${process.env.VERA_2004_SCREENSHOTS}/inspector-${shape.replace(":", "x")}-${viewport.width}.png` });

      // Adjust by hand, reset to the framing, then undo everything.
      await page.getByRole("button", { name: "Show all frames" }).click();
      await painted();
      const outline = (await page.locator(`.yt-viewport__outline[data-overlay-id="${second!.id}"]`).boundingBox())!;
      await page.mouse.move(outline.x + outline.width / 2, outline.y + outline.height / 2);
      await page.mouse.down();
      await page.mouse.move(outline.x + outline.width / 2 + 30, outline.y + outline.height / 2 + 25, { steps: 3 });
      await page.mouse.up();
      await settled();
      expect(authored().frames[1]!.preset).toBe("top_comment");
      expect(await inspector.textContent()).toContain("Framing · Top comment (adjusted)");
      await inspector.getByRole("button", { name: "Reset to Top comment" }).click();
      await settled();
      near(authored().frames[1]!.crop, "top_comment");
      expect(await inspector.getByRole("button", { name: /^Reset/ }).count()).toBe(0);
      const steps = historyDepth().undo;
      expect(steps).toBe(2 + 4 + 2);
      for (let i = steps; i > 0; i--) { await page.keyboard.press("Meta+z"); await settled(); expect(historyDepth().undo).toBe(i - 1); }
      expect(authored().frames).toEqual([]);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  }, 60_000);
}

it("keeps Top comment unavailable, with the reason, on a page where none was measured", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const { calls } = await mount(page, "full", undefined, { blank: { playerHeight: 720 } });
    const reason = "Top comment isn’t available. No comment was measured on this page.";
    await page.getByLabel("Words", { exact: true }).getByRole("button", { name: "word1", exact: true }).click();
    const menu = page.getByRole("group", { name: "Word actions" });
    expect(await menu.getByRole("button", { name: "Top comment" }).isDisabled()).toBe(true);
    expect(await menu.getByText(reason).isVisible()).toBe(true);
    await menu.getByRole("button", { name: "Video" }).click();
    await expect.poll(() => calls.length).toBe(1);
    const inspector = page.locator(".yt-editor__inspector");
    await expect.poll(() => inspector.getByRole("button", { name: "Top comment" }).count()).toBe(1);
    expect(await inspector.getByRole("button", { name: "Top comment" }).isDisabled()).toBe(true);
    expect(await inspector.getByText(reason).isVisible()).toBe(true);
  } finally { await browser.close(); }
});
