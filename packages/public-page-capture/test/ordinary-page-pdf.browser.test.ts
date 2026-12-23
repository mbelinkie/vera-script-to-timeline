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

const url = "https://capture.example.org/ordinary";
const resolver: DnsResolver = { resolve: () => Promise.resolve([{ address: "8.8.8.8", family: 4 }]) };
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
});
