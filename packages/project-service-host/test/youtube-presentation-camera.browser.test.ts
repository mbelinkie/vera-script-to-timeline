import { readFile } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";
import type { mountYouTubePresentationEditor } from "../browser/next/youtube-presentation-editor.js";
import type { PresentationEvidence } from "../src/youtube-presentation-projection.js";
import { projectYouTubePresentation } from "../src/youtube-presentation-projection.js";
import { anchor, captureFixture, evidence, fixture, full, state, trimmedEvidence } from "./youtube-presentation-fixture.js";

type Mount = typeof mountYouTubePresentationEditor;
type Commit = NonNullable<Parameters<Mount>[0]["commit"]>;
declare global {
  interface Window {
    mountCameraEditor: Mount;
    cameraEditor: ReturnType<Mount>;
    saveCamera: (...args: Parameters<Commit>) => ReturnType<Commit>;
  }
}

async function mount(page: Page, size: "full" | "bounded" | "short" = "full", trim?: { start: number; end: number; extendFirst?: boolean }) {
  const { head, row, card } = fixture();
  const raster = captureFixture();
  const initial = state();
  if (size === "bounded") {
    initial.frames = [{ ...initial.frames[0]!, crop: { x: 0, y: 0, width: 1280 } }];
    initial.groups = [];
  }
  if (trim) {
    row.visualOnlyTiming.selectedSourceRange = { startFrame: trim.start, durationFrames: trim.end - trim.start };
    if (trim.extendFirst) initial.frames[0]!.last = anchor(2);
  }
  row.payload.youtubePresentation = { ...initial, capture: raster.pin };
  const fullEvidence: PresentationEvidence = trim ? trimmedEvidence(trim.start, trim.end) : size === "short" ? evidence : { ...evidence, timing: {
    status: "word", sourceTrackRole: "english_only", sourceBasis: full,
  } };
  const project = () => projectYouTubePresentation(head, card.rowId, card.payloadId, fullEvidence, undefined, raster)!;
  const calls: Parameters<Commit>[] = [];
  const assets = new Map<string, string>();
  const base = "/packages/project-service-host/browser/next/";
  for (const name of [
    "youtube-presentation-editor.js", "youtube-presentation-editor.css", "youtube-presentation-model.js",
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
      'import { mountYouTubePresentationEditor } from "' + base + 'youtube-presentation-editor.js"; window.mountCameraEditor = mountYouTubePresentationEditor;' });
    else if (assets.has(path)) await route.fulfill({ contentType: path.endsWith(".css") ? "text/css" : "text/javascript", body: assets.get(path)! });
    else await route.abort();
  });
  // The actual mounted parent uses the shared asynchronous commit port; the
  // fixture acknowledges immutable authored candidates through real projection.
  // Authorization and trusted persistence themselves have separate service tests.
  await page.exposeFunction("saveCamera", (...args: Parameters<Commit>) => {
    const [basis, frames, groups] = args;
    expect(basis.identity).toEqual(project().identity);
    calls.push(args);
    row.payload.youtubePresentation = { ...row.payload.youtubePresentation!, frames, groups };
    row.version++; head.revision++; head.document.rowEditRevision = (head.document.rowEditRevision ?? 0) + 1;
    return { ok: true, projection: project() };
  });
  await page.goto("https://camera-editor.test/");
  await page.waitForFunction(() => typeof window.mountCameraEditor === "function");
  await page.evaluate(projection => {
    window.cameraEditor = window.mountCameraEditor({
      frame: document.querySelector<HTMLElement>("#next-page-scroller")!,
      card: { title: "Synthetic repeated words" }, projection, current: () => true,
      onDone: () => window.cameraEditor(),
      commit: (...args) => window.saveCamera(...args),
    });
  }, project());
  return { calls, row };
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
  it(`mounts hold and directed transition edits at ${viewport.width}×${viewport.height}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport });
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const { calls, row } = await mount(page);
      const a = row.payload.youtubePresentation!.frames[0]!, b = row.payload.youtubePresentation!.frames[1]!;
      const lane = page.getByLabel("Camera lane", { exact: true });
      const pair = lane.locator(`[data-from="${a.id}"][data-to="${b.id}"]`);
      await pair.click();
      const details = page.getByLabel("Presentation inspector");
      await details.getByRole("button", { name: "Linear", exact: true }).click();
      await page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
      expect(calls).toHaveLength(1);
      expect(await pair.getAttribute("data-type")).toBe("linear");
      expect(await pair.getAttribute("data-trim-status")).toBe("active");
      expect(await details.textContent()).not.toContain("Inactive");
      await details.getByRole("button", { name: "Frame A end later" }).click();
      await page.waitForFunction(() => document.querySelector(".yt-editor")?.getAttribute("aria-busy") === "false");
      expect(calls).toHaveLength(2);
      expect(await pair.getAttribute("data-type")).toBe("touching");
      expect(await details.getByRole("button", { name: "Linear", exact: true }).isDisabled()).toBe(true);
      expect(row.payload.youtubePresentation!.frames[0]!.last).toEqual(anchor(2));
      expect(row.payload.youtubePresentation!.frames[0]!.outgoing).toBe("linear");
      await details.getByRole("button", { name: "Frame A end earlier" }).click();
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
      await page.getByRole("button", { name: "Done", exact: true }).click();
      expect(await page.getByRole("dialog", { name: "YouTube presentation editor" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  });
}

// The editor is bounded by the script workspace, not the entire browser.
// Check the actual four corner hit targets after Fit all in a compact workspace.
it("keeps a full-page-width camera frame editable when the timeline crowds a bounded workspace", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const { calls, row } = await mount(page, "bounded");
    const frame = row.payload.youtubePresentation!.frames[0]!;
    await page.getByLabel("Camera lane", { exact: true }).locator(`[data-item-id="${frame.id}"]`).click();
    await page.getByRole("button", { name: "Fit all frames" }).click();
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
      const details = page.getByLabel("Presentation inspector");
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

it("snaps a clipped camera start to the actual source word and preserves the authored edge on click or return", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const { calls, row } = await mount(page, "full", { start: 24, end: 96, extendFirst: true });
    const a = row.payload.youtubePresentation!.frames[0]!;
    const lane = page.getByLabel("Camera lane", { exact: true });
    const hold = lane.locator(`[data-item-id="${a.id}"]`);
    expect(await hold.getAttribute("data-trim-status")).toBe("clipped");
    await hold.click();
    const edge = lane.getByRole("button", { name: "Frame A start edge" });
    await edge.scrollIntoViewIfNeeded();
    const box = (await edge.boundingBox())!;
    const word = (await page.locator(`[data-word-id="${anchor(2).ref.tokenId}"]`).boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.click(x, y);
    expect(calls).toHaveLength(0);
    expect(row.payload.youtubePresentation!.frames[0]).toEqual(a);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(word.x, y);
    await page.mouse.move(x, y);
    await page.mouse.up();
    expect(calls).toHaveLength(0);
    expect(row.payload.youtubePresentation!.frames[0]).toEqual(a);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(word.x, y);
    expect(calls).toHaveLength(0);
    await page.mouse.up();
    await expect.poll(() => calls.length).toBe(1);
    expect(row.payload.youtubePresentation!.frames[0]).toEqual({ ...a, first: anchor(2) });
  } finally { await browser.close(); }
});
