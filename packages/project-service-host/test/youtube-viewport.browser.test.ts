import { PNG } from "pngjs";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";
import { serveNextAsset } from "../src/next-assets.js";
import type { YouTubeViewport, YouTubeViewportEditIntent, YouTubeViewportProps, YouTubeViewportSelection } from "../browser/next/youtube-viewport.js";

declare global {
  interface Window {
    viewportFixture: {
      controller: YouTubeViewport;
      props: YouTubeViewportProps;
      intents: YouTubeViewportEditIntent[];
      selections: YouTubeViewportSelection[];
      authored: unknown;
    };
  }
}

const origin = "http://youtube-viewport.test";
const fixture = {
  pageWidth: 1280, pageHeight: 2880, imageSrc: "/capture.svg", sourceId: "generated",
  frames: [
    { id: "early", rect: { x: 320, y: 800, width: 96, height: 54 }, label: "Earlier frame" },
    { id: "late", rect: { x: 640, y: 1920, width: 80, height: 45 }, label: "Selected camera frame" },
    { id: "bad", rect: { x: 1300, y: 10, width: 40, height: 30 } },
  ],
  highlights: [{ id: "box", rect: { x: 650, y: 1930, width: 30, height: 20 }, label: "<b>Highlight</b>", inactive: false }],
  selectedFrameId: "late", liveRect: { x: 640, y: 1920, width: 80, height: 45 },
  editable: true, mode: "select",
} satisfies YouTubeViewportProps;

const shell = ".yt-viewport";
const image = ".yt-viewport__image";
const canvas = ".yt-viewport__canvas";
const overlay = (part: string, id: string) => `.yt-viewport__${part}[data-overlay-id="${id}"]`;
const view = (page: Page) => page.evaluate(() => window.viewportFixture.controller.getView()!);
const intents = (page: Page) => page.evaluate(() => window.viewportFixture.intents);
const settle = (page: Page) => page.evaluate(() => new Promise<void>(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
const near = (actual: { x: number; y: number }, x: number, y: number) => {
  expect(actual.x).toBeCloseTo(x, 0);
  expect(actual.y).toBeCloseTo(y, 0);
};
async function rect(page: Page, selector: string) {
  const result = await page.locator(selector).boundingBox();
  expect(result, selector).not.toBeNull();
  return result!;
}
// Measure the rendered image itself, not the viewport's projection helper.
async function screenPoint(page: Page, x: number, y: number) {
  const r = await rect(page, image);
  return { x: r.x + x * r.width / 1280, y: r.y + y * r.height / 2880 };
}
async function update(page: Page, changes: Partial<YouTubeViewportProps>) {
  await page.evaluate(next => {
    const f = window.viewportFixture;
    f.controller.update(Object.freeze({ ...f.props, ...next }));
  }, changes);
  await settle(page);
}
async function mount(page: Page, mutateModule?: (source: string) => string) {
  const methods: string[] = [], unexpected: string[] = [], errors: string[] = [];
  let imageReads = 0;
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  const shellResponse = await serveNextAsset(new Request(origin + "/next/"));
  const csp = shellResponse!.headers.get("content-security-policy")!;
  await page.route("**/*", async route => {
    const request = route.request();
    methods.push(request.method());
    const url = new URL(request.url());
    if (url.origin !== origin || request.method() !== "GET") {
      unexpected.push(request.url());
      return route.abort();
    }
    if (url.pathname === "/") return route.fulfill({
      contentType: "text/html", headers: { "content-security-policy": csp },
      body: '<!doctype html><html><head><link rel="icon" href="data:,"><link rel="stylesheet" href="/fixture.css"><link rel="stylesheet" href="/next/youtube-viewport.css"></head><body><main id="root"></main><aside id="inspector">Inspector</aside><script type="module" src="/fixture.js"></script></body></html>',
    });
    if (url.pathname === "/fixture.css") return route.fulfill({ contentType: "text/css", body:
      "body{margin:0}#root{position:absolute;left:47px;top:31px;width:calc(100vw - 330px);height:calc(100vh - 100px)}body.narrow #root{width:calc(100vw - 450px)}#inspector{position:absolute;right:0;top:31px;width:200px;height:400px}" });
    if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: `
      import { mountYouTubeViewport } from "/next/youtube-viewport.js";
      const freeze = x => { if (x && typeof x === "object") { Object.values(x).forEach(freeze); Object.freeze(x); } return x; };
      const props = freeze(${JSON.stringify(fixture)});
      const authored = freeze({ props, playhead: 123, audienceCrop: props.liveRect, history: ["saved"] });
      const intents = [], selections = [];
      const controller = mountYouTubeViewport(document.getElementById("root"), props, {
        onEditIntent: e => intents.push(e), onSelect: s => selections.push(s)
      });
      window.viewportFixture = { controller, props, authored, intents, selections };
    ` });
    if (url.pathname === "/capture.svg") {
      imageReads++;
      // Synthetic capture has a 1.5x sampling density and landmarks in capture pixels.
      return route.fulfill({ contentType: "image/svg+xml", body:
        '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="4320" viewBox="0 0 1920 4320"><rect width="1920" height="4320" fill="#ddd"/><rect x="480" y="1200" width="144" height="81" fill="#267"/><rect x="960" y="2880" width="120" height="67.5" fill="#827"/><path d="M1020 2880v67.5M960 2913.75h120" stroke="white"/></svg>' });
    }
    if (["/next/youtube-viewport.js", "/next/youtube-viewport-model.js", "/next/youtube-viewport.css", "/next/capture-pdf-selection.js"].includes(url.pathname)) {
      const response = await serveNextAsset(new Request(request.url()));
      const body = url.pathname === "/next/youtube-viewport.js" && mutateModule
        ? mutateModule(await response!.text()) : Buffer.from(await response!.arrayBuffer());
      return route.fulfill({ status: response!.status, headers: Object.fromEntries(response!.headers), body });
    }
    unexpected.push(request.url());
    return route.fulfill({ status: 404 });
  });
  await page.goto(origin);
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>(".yt-viewport__image")?.naturalWidth === 1920);
  await settle(page);
  return { methods, unexpected, errors, imageReads: () => imageReads };
}
async function fitAndCheck(page: Page) {
  await page.getByRole("button", { name: "Show all frames" }).click();
  await settle(page);
  const root = await rect(page, shell);
  for (const selector of [overlay("outline", "early"), overlay("outline", "late"),
    overlay("badge", "early"), overlay("badge", "late"),
    ...["nw", "ne", "sw", "se"].map(role => overlay("handle", "late") + `[data-hit-role="${role}"]`)]) {
    const b = await rect(page, selector);
    expect(b.x).toBeGreaterThanOrEqual(root.x + 32 - .1);
    expect(b.y).toBeGreaterThanOrEqual(root.y + 8 - .1);
    expect(b.x + b.width).toBeLessThanOrEqual(root.x + root.width - 14 + .1);
    expect(b.y + b.height).toBeLessThanOrEqual(root.y + root.height - 58 + .1);
  }
}

it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
  "Chromium: logical geometry, overlays and navigation at $width x $height", async viewport => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
      const evidence = await mount(page);
      const authored = await page.evaluate(() => JSON.stringify(window.viewportFixture.authored));
      const initial = await rect(page, shell);
      expect((await view(page)).scale).toBeCloseTo((initial.width - 46) / 1280, 9);
      expect(await page.locator(image).evaluate(node => (node as HTMLImageElement).naturalHeight)).toBe(4320);
      expect(await page.locator(overlay("outline", "bad")).count()).toBe(0);
      await fitAndCheck(page);
      const selected = page.locator(overlay("outline", "late"));
      expect(await selected.evaluate(node => getComputedStyle(node).borderTopColor)).toBe("rgb(245, 196, 81)");
      expect(await page.locator(overlay("outline", "early")).evaluate(node => getComputedStyle(node).borderTopStyle)).toBe("dashed");
      await update(page, { frames: fixture.frames.map(frame => ({ ...frame,
        trimStatus: frame.id === "late" ? "inactive" as const : "clipped" as const })) });
      expect(await selected.getAttribute("data-state")).toBe("selected");
      expect(await selected.evaluate(node => getComputedStyle(node).borderTopStyle)).toBe("dotted");
      expect(await page.locator(overlay("outline", "early")).getAttribute("data-trim-status")).toBe("clipped");
      await page.getByRole("button", { name: "Hide inactive overlays" }).click();
      expect(await selected.isVisible()).toBe(true);
      expect(await page.locator(overlay("outline", "early")).isVisible()).toBe(true);
      await page.getByRole("button", { name: "Hide inactive overlays" }).click();
      await update(page, { frames: fixture.frames });
      expect(await page.locator(overlay("outline", "box")).evaluate(node => getComputedStyle(node).borderTopColor)).toBe("rgb(183, 138, 255)");
      expect(await page.locator(overlay("badge", "box")).textContent()).toBe("<b>Highlight</b>");
      expect(await page.locator(overlay("badge", "box") + " b").count()).toBe(0);
      expect(await page.locator(".yt-viewport__live").evaluate(node => getComputedStyle(node).pointerEvents)).toBe("none");
      expect(await page.locator(".yt-viewport__live").boundingBox()).toEqual(await selected.boundingBox());
      const handle = overlay("handle", "late") + '[data-hit-role="nw"]';
      const beforeHandle = await rect(page, handle);
      expect([beforeHandle.width, beforeHandle.height]).toEqual([12, 12]);
      const earlyBadge = page.locator(overlay("badge", "early"));
      const earlyHit = await rect(page, overlay("badge", "early"));
      await earlyBadge.click();
      expect(await page.evaluate(() => window.viewportFixture.selections)).toEqual([{ id: "early", kind: "frame" }]);
      await page.evaluate(() => { window.viewportFixture.selections.length = 0; });
      await page.getByRole("button", { name: "Hide inactive overlays" }).click();
      await settle(page);
      expect(await page.locator(overlay("outline", "early")).isVisible()).toBe(false);
      expect(await page.locator(overlay("badge", "early")).isVisible()).toBe(false);
      await page.mouse.click(earlyHit.x + earlyHit.width / 2, earlyHit.y + earlyHit.height / 2);
      expect(await page.evaluate(() => window.viewportFixture.selections)).toEqual([]);
      expect(await selected.isVisible()).toBe(true);
      expect(await page.locator(overlay("badge", "box")).isVisible()).toBe(true);
      await page.getByRole("button", { name: "Hide inactive overlays" }).click();
      await page.evaluate(() => window.viewportFixture.controller.revealSelection());
      await page.getByRole("button", { name: "Zoom in" }).click();
      await settle(page);
      const centered = await screenPoint(page, 680, 1942.5);
      near(centered, initial.x + (32 + initial.width - 14) / 2, initial.y + (8 + initial.height - 58) / 2);
      // Chromium CDP wheel deltas are divided by the emulated deviceScaleFactor (2).
      for (const scale of [3, 4]) {
        const centerPoint = await screenPoint(page, 680, 1942.5);
        // CDP rounds client positions; use the exact integer pointer position,
        // not the fractional center of the selected rect.
        const p = { x: Math.round(centerPoint.x), y: Math.round(centerPoint.y) };
        const beforeImage = await rect(page, image);
        const anchor = { x: (p.x - beforeImage.x) * 1280 / beforeImage.width,
          y: (p.y - beforeImage.y) * 2880 / beforeImage.height };
        const previous = await view(page);
        await page.mouse.move(p.x, p.y);
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, -2 * Math.log(scale / previous.scale) / .002);
        await expect.poll(async () => Math.round((await view(page)).scale * 100)).toBe(scale * 100);
        await page.keyboard.up("Control");
        await settle(page);
        near(await screenPoint(page, anchor.x, anchor.y), p.x, p.y);
        const beforePan = await view(page);
        await page.mouse.wheel(74, 58);
        await expect.poll(async () => (await view(page)).tx).toBeCloseTo(beforePan.tx - 37, 5);
        await settle(page);
        expect((await view(page)).ty).toBeCloseTo(beforePan.ty - 29, 5);
        // Resize an inspector, without resetting the manual zoom.
        await page.evaluate(() => document.body.classList.toggle("narrow"));
        await expect.poll(async () => (await rect(page, shell)).width).toBe(initial.width - (scale === 3 ? 120 : 0));
        await settle(page);
        expect((await view(page)).scale).toBeCloseTo(scale, 2);
        const im = await rect(page, image);
        expect(im.width / 1280).toBeCloseTo(scale, 2);
        expect(im.height / 2880).toBeCloseTo(scale, 2);
        const nw = await rect(page, handle);
        expect([nw.width, nw.height]).toEqual([12, 12]);
        const expected = await screenPoint(page, 640, 1920);
        near({ x: nw.x + 6, y: nw.y + 6 }, expected.x, expected.y);
        expect(await intents(page)).toEqual([]);
        await page.mouse.move(expected.x, expected.y);
        await page.mouse.down();
        await page.mouse.move(expected.x + scale * 8, expected.y + scale * 5);
        // Modifiers must update a stationary, already captured camera drag.
        const moved = (await intents(page)).at(-1)!;
        await page.keyboard.down("Alt");
        const option = (await intents(page)).at(-1)!;
        expect(option.phase).toBe("move");
        expect(option.altKey).toBe(true);
        expect(option.point).toEqual(moved.point);
        expect(option.pointerId).toBe(moved.pointerId);
        await page.keyboard.down("Meta");
        expect((await intents(page)).at(-1)).toMatchObject({ phase: "move", altKey: true, metaKey: true, point: moved.point });
        await page.keyboard.up("Meta");
        expect((await intents(page)).at(-1)).toMatchObject({ phase: "move", altKey: true, metaKey: false, point: moved.point });
        await page.keyboard.up("Alt");
        expect((await intents(page)).at(-1)).toMatchObject({ phase: "move", altKey: false, metaKey: false, point: moved.point });
        await page.mouse.up();
        const samples = await intents(page);
        expect(samples.map(s => s.phase)).toEqual(["start", "move", "move", "move", "move", "move", "end"]);
        expect(samples[0]!.hit).toEqual({ id: "late", kind: "frame", role: "nw" });
        near(samples[0]!.start, 640, 1920);
        near(samples.at(-1)!.point, 648, 1925);
        await page.evaluate(() => { window.viewportFixture.intents.length = 0; });
        // Recenter for next zoom; button-based reveal leaves authored state intact.
        await page.evaluate(() => window.viewportFixture.controller.revealSelection());
        await settle(page);
      }
      const p = await screenPoint(page, 680, 1942.5);
      await page.mouse.move(p.x, p.y);
      const shifted = await view(page);
      await page.keyboard.down("Shift");
      await page.mouse.wheel(0, 96);
      await expect.poll(async () => (await view(page)).tx).toBeCloseTo(shifted.tx - 48, 5);
      await page.keyboard.up("Shift");
      expect((await view(page)).ty).toBeCloseTo(shifted.ty, 5);
      // Wheel outside the component cannot change local navigation.
      const outside = await view(page);
      await page.mouse.move(viewport.width - 50, 150);
      await page.mouse.wheel(50, 50);
      await settle(page);
      expect(await view(page)).toEqual(outside);
      await page.mouse.move(p.x, p.y);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, 5000);
      await expect.poll(async () => (await view(page)).scale).toBe(.15);
      await page.keyboard.up("Control");
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, -5000);
      await expect.poll(async () => (await view(page)).scale).toBe(4);
      await page.keyboard.up("Control");
      await page.mouse.wheel(-1e6, 1e6);
      await expect.poll(async () => (await view(page)).tx).toBeCloseTo(initial.width - 14 - 80, 5);
      await settle(page);
      const edge = await rect(page, image);
      const root = await rect(page, shell);
      expect(root.x + root.width - 14 - edge.x).toBeCloseTo(80, 0);
      expect(edge.y + edge.height - root.y - 8).toBeCloseTo(80, 0);
      await update(page, { frames: [], highlights: [], selectedFrameId: null, liveRect: null });
      await page.getByRole("button", { name: "Show all frames" }).click();
      await settle(page);
      const whole = await rect(page, image);
      expect(whole.y).toBeGreaterThanOrEqual(root.y + 8);
      expect(whole.y + whole.height).toBeLessThanOrEqual(root.y + root.height - 58 + .1);
      expect(await page.evaluate(() => JSON.stringify(window.viewportFixture.authored))).toBe(authored);
      expect(await intents(page)).toEqual([]);
      expect(await page.evaluate(() => window.viewportFixture.selections)).toEqual([]);
      expect(evidence.imageReads()).toBe(1);
      expect(evidence.methods.every(method => method === "GET")).toBe(true);
      expect(evidence.unexpected).toEqual([]);
      expect(evidence.errors).toEqual([]);
    } finally { await browser.close(); }
  }, 60_000);

it("Chromium: draws the center guide only while a camera frame drag is caught", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await mount(page);
    await fitAndCheck(page);
    const guide = page.locator('.yt-viewport__camera-guide[data-axis="x"]');
    const across = page.locator('.yt-viewport__camera-guide[data-axis="y"]');
    await update(page, { cameraGuideX: 640 });
    expect(await guide.isVisible()).toBe(false);
    const start = await screenPoint(page, 700, 1935);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 5, start.y);
    // The editor answers each move with new props; the guide is drawn from those.
    await update(page, { cameraGuideX: 640 });
    expect(await guide.isVisible()).toBe(true);
    const line = await rect(page, '.yt-viewport__camera-guide[data-axis="x"]');
    expect(Math.abs(line.x + line.width / 2 - (await screenPoint(page, 640, 0)).x)).toBeLessThanOrEqual(1);
    expect(await across.isVisible()).toBe(false);
    await update(page, { cameraGuideX: null, cameraGuideY: 1935 });
    expect([await guide.isVisible(), await across.isVisible()]).toEqual([false, true]);
    const level = await rect(page, '.yt-viewport__camera-guide[data-axis="y"]');
    expect(Math.abs(level.y + level.height / 2 - (await screenPoint(page, 0, 1935)).y)).toBeLessThanOrEqual(1);
    await update(page, { cameraGuideX: null });
    expect(await guide.isVisible()).toBe(false);
    await update(page, { cameraGuideX: 640 });
    expect(await guide.isVisible()).toBe(true);
    await page.mouse.up();
    await update(page, { cameraGuideX: 640 });
    expect(await guide.isVisible()).toBe(false);
  } finally { await browser.close(); }
});

it("Chromium: draws a frame past the page over white, without hiding the page", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await mount(page);
    const past = { x: -300, y: -100, width: 1880, height: 1057.5 };
    await update(page, { frames: [{ id: "past", rect: past, label: "A", trimStatus: "active" }], selectedFrameId: "past", liveRect: past });
    await page.getByRole("button", { name: "Show all frames" }).click();
    await settle(page);
    const outline = await rect(page, overlay("outline", "past"));
    const mats = page.locator(".yt-viewport__mat");
    expect(await mats.count()).toBe(2); // the frame, and the live view that is the same frame
    expect(await mats.first().evaluate(node => getComputedStyle(node).backgroundColor)).toBe("rgb(255, 255, 255)");
    expect(await mats.first().boundingBox()).toEqual(outline);
    // Beside the page the white shows; on the page its own picture does (the capture is #ddd).
    const picture = await rect(page, image);
    expect(picture.x).toBeGreaterThan(outline.x + 20);
    const colorAt = async (x: number, y: number) => [...PNG.sync.read(await page.screenshot({ clip: { x, y, width: 1, height: 1 } })).data.subarray(0, 3)];
    expect(await colorAt(outline.x + 10, outline.y + outline.height / 2)).toEqual([255, 255, 255]);
    expect(await colorAt(picture.x + 10, picture.y + 10)).toEqual([221, 221, 221]);
    await update(page, { frames: [], liveRect: null, selectedFrameId: null });
    expect(await mats.count()).toBe(0);
  } finally { await browser.close(); }
});

it("Chromium: draw, pan, resume, cancel, read-only, source swap and dispose", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const evidence = await mount(page);
    await page.evaluate(() => window.viewportFixture.controller.revealSelection());
    await page.getByRole("button", { name: "Zoom in" }).click();
    await settle(page);
    await update(page, { mode: "draw" });
    const start = await screenPoint(page, 675, 1940);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    expect((await intents(page)).map(s => s.phase)).toEqual(["start"]);
    await page.keyboard.down("Space");
    await page.mouse.move(start.x + 40, start.y + 30);
    await page.keyboard.up("Space");
    await settle(page);
    expect((await intents(page)).map(s => s.phase)).toEqual(["start"]);
    const end = await screenPoint(page, 700, 1955);
    await page.mouse.move(end.x, end.y);
    await page.mouse.up();
    const samples = await intents(page);
    expect(samples.map(s => s.phase)).toEqual(["start", "move", "end"]);
    expect(samples[0]!.hit).toBeNull();
    near(samples[2]!.start, 675, 1940);
    near(samples[2]!.point, 700, 1955);
    await page.mouse.move(end.x, end.y);
    await page.mouse.down();
    await page.mouse.wheel(25, 30);
    await settle(page);
    await page.mouse.up();
    expect((await intents(page)).slice(-2).map(s => s.phase)).toEqual(["start", "cancel"]);
    const p = await screenPoint(page, 680, 1940);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x + 2, p.y + 2);
    await page.evaluate(() => {
      const f = window.viewportFixture;
      const last = f.intents.at(-1)!;
      document.querySelector(".yt-viewport__canvas")!.releasePointerCapture(last.pointerId);
    });
    await page.mouse.move(p.x + 3, p.y + 3);
    await page.mouse.up();
    expect((await intents(page)).slice(-3).map(s => s.phase)).toEqual(["start", "move", "cancel"]);
    await update(page, { mode: "draw", editable: false });
    const count = (await intents(page)).length;
    const before = await view(page);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(p.x + 25, p.y + 35);
    await page.mouse.up({ button: "middle" });
    expect((await view(page)).tx).toBeCloseTo(before.tx + 25, 5);
    expect((await view(page)).ty).toBeCloseTo(before.ty + 35, 5);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x + 10, p.y + 10);
    await page.mouse.up();
    expect((await intents(page)).length).toBe(count);
    await update(page, { pageWidth: 0 });
    expect(await page.evaluate(() => window.viewportFixture.controller.getView())).toBeNull();
    expect(await page.getByRole("button", { name: "Zoom in" }).isDisabled()).toBe(true);
    await update(page, { sourceId: "new", mode: "draw" });
    expect((await view(page)).ty).toBe(8);
    const q = await screenPoint(page, 400, 300);
    await page.mouse.move(q.x, q.y);
    await page.mouse.down();
    await update(page, { sourceId: "replacement", mode: "draw" });
    await page.mouse.up();
    expect((await intents(page)).slice(-2).map(s => s.phase)).toEqual(["start", "cancel"]);
    // A captured gesture crossing the canvas edge still ends exactly once.
    const root = await rect(page, shell);
    const im = await rect(page, image);
    const outside = { x: root.x + root.width + 10, y: root.y + root.height - 20 };
    await page.mouse.move(q.x, q.y);
    await page.mouse.down();
    await page.mouse.move(outside.x, outside.y);
    await page.mouse.up();
    const captured = (await intents(page)).slice(-3);
    expect(captured.map(sample => sample.phase)).toEqual(["start", "move", "end"]);
    expect(new Set(captured.map(sample => sample.pointerId)).size).toBe(1);
    near(captured[2]!.point, (outside.x - im.x) * 1280 / im.width, (outside.y - im.y) * 2880 / im.height);
    await page.mouse.move(q.x, q.y);
    await page.mouse.down();
    await page.evaluate(() => window.viewportFixture.controller.dispose());
    await page.mouse.up();
    expect((await intents(page)).slice(-2).map(s => s.phase)).toEqual(["start", "cancel"]);
    expect(await page.locator(shell).count()).toBe(0);
    expect(await page.locator(canvas).count()).toBe(0);
    expect(evidence.unexpected).toEqual([]);
    expect(evidence.errors).toEqual([]);
  } finally { await browser.close(); }
}, 60_000);

it("Chromium: real two-finger pinch cancels draw and anchors the moving centroid", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch: true });
    const evidence = await mount(page);
    await page.evaluate(() => window.viewportFixture.controller.revealSelection());
    await page.getByRole("button", { name: "Zoom in" }).click();
    await settle(page);
    await update(page, { mode: "draw" });
    const center = await screenPoint(page, 680, 1942.5);
    const initial = await view(page);
    const cdp = await page.context().newCDPSession(page);
    const point = (id: number, x: number, y: number) => ({ id, x, y });
    // First touch is on the drawable page, second cancels that edit.
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(1, center.x - 100, center.y)] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [
      point(1, center.x - 100, center.y), point(2, center.x + 100, center.y)] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [
      point(1, center.x - 170, center.y + 25), point(2, center.x + 230, center.y + 25)] });
    await expect.poll(async () => (await view(page)).scale).toBeCloseTo(initial.scale * 2, 2);
    await settle(page);
    near(await screenPoint(page, 680, 1942.5), center.x + 30, center.y + 25);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    expect((await intents(page)).map(s => s.phase)).toEqual(["start", "cancel"]);
    await update(page, { sourceId: "touch-cancel", mode: "draw" });
    const q = await screenPoint(page, 400, 300);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(3, q.x, q.y)] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    expect((await intents(page)).slice(-2).map(s => s.phase)).toEqual(["start", "cancel"]);
    expect(await page.evaluate(() => window.viewportFixture.selections)).toEqual([]);
    expect(evidence.errors).toEqual([]);
  } finally { await browser.close(); }
}, 60_000);

// The shared validation checkout runs these temporary response-only mutations
// with the same browser fixture. No authored data or tracked file is changed.
// Each probe must accept the real module and reject a specific weakened guard.
it("Chromium: source dimensions and edit-intent guards reject temporary mutations", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const cases: { name: string; from: string; to: string; all?: boolean; probe: (page: Page) => Promise<boolean> }[] = [
      { name: "logical dimensions", from: "image.style.width = px(page.width);",
        to: "image.style.width = px(page.width * 1.5);", probe: async page =>
          Math.abs((await rect(page, image)).width / 1280 - (await view(page)).scale) < .001 },
      { name: "read-only edit suppression", from: "props.editable", to: "true", all: true,
        probe: async page => {
          await update(page, { editable: false, mode: "draw" });
          const p = await screenPoint(page, 400, 300);
          await page.mouse.move(p.x, p.y);
          await page.mouse.down();
          await page.mouse.move(p.x + 20, p.y + 20);
          await page.mouse.up();
          return (await intents(page)).length === 0;
        } },
      { name: "draw within source page", from: "const inPage = p => p && page && p.x >= 0 && p.y >= 0 && p.x <= page.width && p.y <= page.height;",
        to: "const inPage = p => !!p;", probe: async page => {
          await update(page, { mode: "draw" });
          const root = await rect(page, shell);
          // The initial 32px left margin is outside the logical source page.
          await page.mouse.click(root.x + 5, root.y + 100);
          return (await intents(page)).length === 0;
        } },
      { name: "paused draw cannot commit", from: "|| g.paused ||", to: "||",
        probe: async page => {
          await update(page, { mode: "draw" });
          const p = await screenPoint(page, 400, 300);
          await page.mouse.move(p.x, p.y);
          await page.mouse.down();
          const before = await view(page);
          await page.mouse.wheel(0, 30);
          await expect.poll(async () => (await view(page)).ty).toBeCloseTo(before.ty - 30, 5);
          await page.mouse.up();
          return (await intents(page)).at(-1)?.phase === "cancel";
        } },
      { name: "lost capture cannot commit", from: 'listen(canvas, "lostpointercapture", e => finish(e, true));', to: "",
        probe: async page => {
          await update(page, { mode: "draw" });
          const p = await screenPoint(page, 400, 300);
          await page.mouse.move(p.x, p.y);
          await page.mouse.down();
          await page.mouse.move(p.x + 2, p.y + 2);
          await page.evaluate(() => {
            const last = window.viewportFixture.intents.at(-1)!;
            document.querySelector(".yt-viewport__canvas")!.releasePointerCapture(last.pointerId);
          });
          await page.mouse.move(p.x + 3, p.y + 3);
          await page.mouse.up();
          return (await intents(page)).at(-1)?.phase === "cancel";
        } },
    ];
    for (const test of cases) {
      for (const mutated of [false, true]) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        try {
          const evidence = await mount(page, mutated ? source => {
            const next = test.all ? source.replaceAll(test.from, test.to) : source.replace(test.from, test.to);
            expect(next, test.name).not.toBe(source);
            return next;
          } : undefined);
          expect(await test.probe(page), test.name + (mutated ? " (mutated)" : " (original)")).toBe(!mutated);
          expect(evidence.unexpected).toEqual([]);
          expect(evidence.errors).toEqual([]);
        } finally { await page.close(); }
      }
    }
  } finally { await browser.close(); }
}, 60_000);
