import type { LeaseAssignment } from "@vera/contracts";
import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";
import { sha256 } from "../src/crypto.js";
import { ordinaryPagePdfAdapter } from "../src/ordinary-page-pdf.js";
import { popplerPdfInspector } from "../src/pdf-inspector.js";
import type { PdfObservationQualification } from "../src/pdf-observation.js";
import type { DnsResolver, PinnedTransport } from "../src/policy.js";
import { CAPTURE_PROFILE_V2 } from "../src/profile.js";
import { captureViewport } from "./support/capture-viewport.js";
import { colorTile } from "./support/watch-service.js";

const url = "https://capture.example.org/ordinary";
const resolver: DnsResolver = { resolve: () => Promise.resolve([{ address: "8.8.8.8", family: 4 }]) };
const picture = colorTile([180, 60, 40], 64);
const passage = { kind: "passage", exact: "A short public passage." } as const;

function fixture(extra = "", css = "", script = ""): string {
  return `<!doctype html><html><head><title>Ordinary public fixture</title><style>
    html, body { margin:0; width:100%; height:100%; background:white; color:black; }
    body { font:20px/28px Arial; }
    header { position:sticky; top:0; height:48px; background:#eeeeee; }
    #passage { position:absolute; left:120px; top:120px; width:380px; margin:0; }
    @media print { header { display:none } }
    ${css}
    </style></head><body><header>Ordinary header</header>
    <p id="passage">A short public passage.</p>${extra}<script>${script}</script></body></html>`;
}

function transport(html: string): PinnedTransport {
  return { request: ({ url: requested, method, pinnedAddress }) => {
    expect(method).toBe("GET");
    expect(requested.href).toBe(url);
    return Promise.resolve({
      status: 200, headers: { "content-type": "text/html; charset=utf-8" },
      body: Buffer.from(html), remoteAddress: pinnedAddress,
      tls: { availability: "not_applicable", protocol: null, cipher: null,
        peerCertificateSha256: null, unavailableReason: "Synthetic fixture opened no socket." },
    });
  } };
}

function qualified() {
  const inspect = vi.fn<PdfObservationQualification["inspect"]>(popplerPdfInspector);
  const adapter = ordinaryPagePdfAdapter({ authorizeScope: page => Promise.resolve(page.url() === url), inspect });
  return { adapter, inspect };
}

function capture(html: string, region?: LeaseAssignment["regionIntent"], adapter?: ReturnType<typeof ordinaryPagePdfAdapter>) {
  return captureViewport(url, CAPTURE_PROFILE_V2, resolver, transport(html), adapter, region);
}

describe("ordinary guarded browser PDF qualification", () => {
  it.each([{ name: "top", region: undefined }, { name: "short passage", region: passage }])(
    "prints the same zero-origin $name observation with screen styles and sticky header", async ({ region }) => {
      const { adapter, inspect } = qualified();
      const result = await capture(fixture(), region, adapter);
      expect(result.pdfObservation).toMatchObject({ outcome: "pdf", rasterDigest: sha256(result.raster),
        viewport: { width: 1920, height: 1080 }, pageBox: { x: 0, y: 0, width: 1440, height: 810 } });
      expect(inspect).toHaveBeenCalledTimes(1);
      const input = inspect.mock.calls[0]![0];
      expect(input.words.map(word => word.text).join(" ")).toContain("Ordinary header A short public passage.");
      expect(input.raster).toEqual(result.raster);
      if (region) {
        expect(result.highlightRects).toHaveLength(1);
        const rect = result.highlightRects[0]!;
        const first = input.words.find(word => word.text === "A")!;
        expect(rect.x).toBe(Math.floor(first.x * 2));
        expect(rect.y).toBe(Math.floor(first.y * 2));
      } else expect(result.highlightRects).toEqual([]);
    }, 60_000);

  it("keeps the paired text and line geometry for a tall, wrapped passage within the viewport", async () => {
    const { adapter, inspect } = qualified();
    const text = "A longer public passage wraps across several lines while remaining entirely inside the registered viewport.";
    const html = fixture("", "#passage {width:220px}").replace(passage.exact, text);
    const result = await capture(html, { kind: "passage", exact: text }, adapter);
    expect(result.pdfObservation).toMatchObject({ outcome: "pdf", rasterDigest: sha256(result.raster) });
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(result.highlightRects.length).toBeGreaterThan(3);
    const words = inspect.mock.calls[0]![0].words.filter(word => word.y >= 100);
    expect(words.map(word => word.text).join(" ")).toBe(text);
    for (const rect of result.highlightRects) {
      expect(words.some(word => Math.floor(word.y * 2) === rect.y)).toBe(true);
    }
  }, 60_000);

  it("keeps the registered legacy PNG and highlight for a below-fold passage", async () => {
    const { adapter, inspect } = qualified();
    const html = fixture("", "body {height:2800px} #passage {top:1800px}");
    const legacy = await capture(html, passage);
    const result = await capture(html, passage, adapter);
    expect(result.pdfObservation).toEqual({ outcome: "raster_only", reason: "scope_unproven" });
    expect(inspect).not.toHaveBeenCalled();
    expect(legacy.pdfObservation).toBeUndefined();
    expect(result.receipt.output.digest).toBe(sha256(result.raster));
    expect(result.receipt.output.digest).toBe(legacy.receipt.output.digest);
    expect(result.highlightRects).toEqual(legacy.highlightRects);
    expect(result.highlightRects).toHaveLength(1);
    const png = PNG.sync.read(result.raster);
    expect({ width: png.width, height: png.height }).toEqual({ width: 3840, height: 2160 });
  }, 90_000);

  it.each([
    { name: "off-region text", html: fixture('<p style="position:absolute;top:1500px">Off-region text</p>') },
    { name: "canvas", html: fixture('<canvas width="40" height="40"></canvas>', "", 'document.querySelector("canvas").getContext("2d").fillRect(0,0,40,40)') },
    { name: "iframe", html: fixture('<iframe srcdoc="<p>Frame text</p>"></iframe>') },
    ...["open", "closed"].map(mode => ({ name: `a canvas inside a shadow tree, ${mode}`, html: fixture('<div id="host"></div>', "", `
      const root = document.querySelector("#host").attachShadow({ mode: "${mode}" });
      root.innerHTML = '<canvas width="40" height="40"></canvas>';
      root.firstChild.getContext("2d").fillRect(0, 0, 40, 40);`) })),
    // Chromium embeds the whole picture for each of these, not the part shown.
    { name: "a picture clipped on the left", html: fixture(`<div style="position:absolute;left:300px;top:300px;width:200px;height:200px;overflow:hidden">
      <img src="${picture}" style="position:absolute;left:-100px;top:0;width:300px;height:200px"></div>`) },
    { name: "a picture cut by a clip path", html: fixture(`<img src="${picture}" style="position:absolute;left:300px;top:300px;width:300px;height:200px;clip-path:inset(0 0 0 50%)">`) },
    { name: "a picture under a panel", html: fixture(`<img src="${picture}" style="position:absolute;left:300px;top:300px;width:300px;height:200px">
      <div style="position:absolute;left:280px;top:280px;width:200px;height:300px;background:white"></div>`) },
    { name: "text under a panel that ignores the pointer", html: fixture(`<p style="position:absolute;left:300px;top:300px;margin:0">Covered words</p>
      <div style="position:absolute;left:280px;top:280px;width:300px;height:100px;background:white;pointer-events:none"></div>`) },
  ])("refuses $name before optional print, not the PNG", async ({ html }) => {
    const { adapter, inspect } = qualified();
    const result = await capture(html, undefined, adapter);
    expect(result.pdfObservation).toEqual({ outcome: "raster_only", reason: "scope_unproven" });
    expect(inspect).not.toHaveBeenCalled();
    expect(result.receipt.output.digest).toBe(sha256(result.raster));
  }, 60_000);

  it("rejects a print-only font change even when screen geometry is restored", async () => {
    const { adapter, inspect } = qualified();
    const html = fixture("", "", `
      addEventListener("beforeprint", () => { document.querySelector("#passage").style.fontFamily = "monospace" });
      addEventListener("afterprint", () => { document.querySelector("#passage").style.fontFamily = "" });
    `);
    const result = await capture(html, undefined, adapter);
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(result.pdfObservation).toEqual({ outcome: "raster_only", reason: "layout_changed" });
    expect(result.receipt.output.digest).toBe(sha256(result.raster));
  }, 60_000);

  it("does not widen the print seam to a rectangle intent", async () => {
    const { adapter, inspect } = qualified();
    const result = await capture(fixture(), { kind: "rectangle", x: 10, y: 10, width: 100, height: 100 }, adapter);
    expect(result.pdfObservation).toBeUndefined();
    expect(inspect).not.toHaveBeenCalled();
  }, 60_000);

  it("prints a page with a whole picture, links and a scroll-free panel", async () => {
    const { adapter } = qualified();
    const result = await capture(fixture(`<div style="position:absolute;left:300px;top:300px;width:400px;height:260px;overflow:hidden">
      <img src="${picture}" style="display:block;width:300px;height:200px"><p style="margin:0">Caption with <a href="#x">a <b>linked</b> phrase</a>.</p></div>`), undefined, adapter);
    expect(result.pdfObservation).toMatchObject({ outcome: "pdf", rasterDigest: sha256(result.raster) });
  }, 60_000);

  it("prints small text that touches the page edge", async () => {
    // Chromium hints screen glyphs but not PDF glyphs, so edge text differs by
    // subpixels in every faithful print. That must not read as a moved page.
    const { adapter, inspect } = qualified();
    const line = "Illicit mill hill HHH lllll MMM dense body text, 1234567890 www. ";
    const result = await capture(fixture(
      `<p style="position:absolute;left:0;top:300px;width:500px;margin:0;font:12px/14px Arial">${line.repeat(12)}</p>`,
    ), undefined, adapter);
    expect(result.pdfObservation).toMatchObject({ outcome: "pdf", rasterDigest: sha256(result.raster) });
    expect(inspect.mock.calls[0]![0].words.some(word => word.x === 0 && word.text === "Illicit")).toBe(true);
  }, 60_000);

  // Each defect exists only while printing and is too faint for the whole-page
  // comparison. Only the page-edge comparison can see it.
  it.each([
    { name: "a one-pixel line missing from the left edge", css: "left:0;top:200px;width:1px;height:400px",
      during: 'box.style.visibility = "hidden"', after: 'box.style.visibility = ""' },
    { name: "a faint line missing from the left edge", css: "left:0;top:200px;width:1px;height:400px;background:#ccc",
      during: 'box.style.visibility = "hidden"', after: 'box.style.visibility = ""' },
    { name: "a box moved one pixel from the left edge", css: "left:0;top:200px;width:200px;height:200px",
      during: 'box.style.left = "1px"', after: 'box.style.left = ""' },
    { name: "a box moved one pixel from the top edge", css: "left:300px;top:0;width:400px;height:60px",
      during: 'box.style.top = "1px"', after: 'box.style.top = ""' },
  ])("keeps only the PNG when the PDF has $name", async ({ css, during, after }) => {
    const { adapter, inspect } = qualified();
    const result = await capture(fixture('<div id="box"></div>', `#box {position:absolute;background:black;${css}}`, `
      const box = document.querySelector("#box");
      addEventListener("beforeprint", () => { ${during} });
      addEventListener("afterprint", () => { ${after} });
    `), undefined, adapter);
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(result.pdfObservation).toEqual({ outcome: "raster_only", reason: "layout_changed" });
    expect(result.receipt.output.digest).toBe(sha256(result.raster));
  }, 60_000);

  it("keeps the legacy PNG when a passage had to scroll inside its own panel", async () => {
    const { adapter, inspect } = qualified();
    const html = fixture("", "#panel {position:absolute;left:100px;top:100px;width:500px;height:200px;overflow:auto} #passage {position:static;margin:900px 0}")
      .replace('<p id="passage">', '<div id="panel"><p id="passage">').replace("passage.</p>", "passage.</p></div>");
    const legacy = await capture(html, passage);
    const result = await capture(html, passage, adapter);
    expect(result.pdfObservation).toEqual({ outcome: "raster_only", reason: "scope_unproven" });
    expect(inspect).not.toHaveBeenCalled();
    expect(result.highlightRects).toHaveLength(1);
    expect(result.highlightRects).toEqual(legacy.highlightRects);
    expect(result.receipt.output.digest).toBe(legacy.receipt.output.digest);
  }, 90_000);

  it("leaves text parked outside the region out of the PDF bytes", async () => {
    // Text left of the page adds no scrollable size, so the scope check cannot
    // see it. The PDF must be the same file as when that text does not exist.
    const printed = async (extra: string) => {
      const { adapter, inspect } = qualified();
      const result = await capture(fixture(extra), undefined, adapter);
      expect(result.pdfObservation).toMatchObject({ outcome: "pdf" });
      const input = inspect.mock.calls[0]![0];
      expect(input.words.map(word => word.text).join(" ")).toBe("Ordinary header A short public passage.");
      return input.bytes.toString("latin1").replaceAll(/D:\d{14}[^)]*/gu, "date");
    };
    const box = "position:absolute;left:300px;top:300px;width:200px;height:30px;margin:0;text-indent:-9999px";
    expect(await printed(`<p style="${box}">Zebra quota</p>`)).toBe(await printed(""));
  }, 90_000);
});
