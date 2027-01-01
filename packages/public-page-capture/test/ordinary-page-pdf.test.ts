import type { Page } from "playwright";
import { describe, expect, it, vi } from "vitest";
import { sha256 } from "../src/crypto.js";
import { ordinaryPagePdfAdapter } from "../src/ordinary-page-pdf.js";
import type { PdfInspection, PdfObservationQualification } from "../src/pdf-observation.js";
import { verifyOptionalPdf } from "../src/pdf-representation-store.js";
import { CAPTURE_PROFILE_V2 } from "../src/profile.js";

// Contract fixtures for the browser and independent inspection ports. These
// exercise the real print/registration seam, not a real Chromium/Poppler run.
const viewport = { width: 1920, height: 1080 };
const registrationRect = { x: 0, y: 0, ...viewport };
const pageBox = { x: 0, y: 0, width: 1440, height: 810 };
const words = [{ text: "Passage", x: 20, y: 20, width: 70, height: 16, clipped: false }];
const layout = {
  viewport, deviceScaleFactor: 2, scrollX: 0, scrollY: 0,
  playerRect: registrationRect, text: "Passage", anchors: [],
};
const verified: PdfInspection = {
  pageCount: 1, encrypted: false, rotation: 0, userUnit: 1,
  mediaBox: pageBox, cropBox: pageBox,
  scopeVerified: true, registrationVerified: true, textLayerVerified: true,
};
const raster = Buffer.from("paired raster contract fixture");
const bytes = Buffer.from("%PDF-contract fixture (not a real PDF)");

/** What a PDF that was printed and then refused had cost. */
const spent = { byteLength: bytes.length, printMilliseconds: expect.any(Number) as number };

function browserPort(scope: boolean) {
  // The two scope checks, then the layout reads around the print.
  const evaluate = vi.fn()
    .mockResolvedValueOnce(scope).mockResolvedValueOnce(true)
    .mockResolvedValueOnce(layout).mockResolvedValueOnce(words)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(layout).mockResolvedValueOnce(words)
    .mockResolvedValueOnce(layout).mockResolvedValueOnce(words);
  const pdf = vi.fn().mockResolvedValue(bytes);
  const page = {
    evaluate, pdf,
    context: () => ({ newCDPSession: () => Promise.resolve({
      send: () => Promise.resolve({ root: { children: [] }, documents: [] }), detach: () => Promise.resolve() }) }),
    addStyleTag: vi.fn().mockResolvedValue({ evaluate: vi.fn().mockResolvedValue(undefined) }),
    emulateMedia: vi.fn().mockResolvedValue(undefined),
  } as unknown as Page;
  return { page, pdf, evaluate };
}

describe("ordinary capture qualification contract", () => {
  it.each(["capturePdf", "capturePassagePdf"] as const)(
    "uses the same bounded print and independent registration for %s", async method => {
      const { page, pdf } = browserPort(true);
      const inspect = vi.fn<PdfObservationQualification["inspect"]>().mockResolvedValue(verified);
      const authorizeScope = vi.fn<PdfObservationQualification["authorizeScope"]>().mockResolvedValue(true);
      const adapter = ordinaryPagePdfAdapter({ authorizeScope, inspect });
      const candidate = await adapter[method]!(page, raster);
      expect(authorizeScope).toHaveBeenCalledWith(page);
      expect(pdf).toHaveBeenCalledTimes(1);
      expect(inspect).toHaveBeenCalledWith({
        bytes, raster, viewport, playerRect: registrationRect, deviceScaleFactor: 2, words,
      });
      expect(candidate).toMatchObject({ outcome: "pdf", rasterDigest: sha256(raster), digest: sha256(bytes), pageBox });
      expect(await verifyOptionalPdf(candidate, raster, CAPTURE_PROFILE_V2, inspect)).toMatchObject({ outcome: "pdf" });
      expect(await verifyOptionalPdf(candidate, Buffer.from("other observation"), CAPTURE_PROFILE_V2, inspect))
        .toEqual({ outcome: "raster_only", reason: "unsupported_geometry", printed: spent });
    });

  it.each([{ admitted: false, bounded: true }, { admitted: true, bounded: false }])(
    "does not print without both positive scope decisions ($admitted/$bounded)", async ({ admitted, bounded }) => {
      const { page, pdf, evaluate } = browserPort(bounded);
      const inspect = vi.fn<PdfObservationQualification["inspect"]>();
      const adapter = ordinaryPagePdfAdapter({ authorizeScope: () => Promise.resolve(admitted), inspect });
      const fallback = await adapter.capturePassagePdf!(page, raster);
      expect(fallback).toEqual({ outcome: "raster_only", reason: "scope_unproven" });
      expect(pdf).not.toHaveBeenCalled();
      expect(inspect).not.toHaveBeenCalled();
      if (!admitted) expect(evaluate).not.toHaveBeenCalled();
      expect(await verifyOptionalPdf(fallback, raster, CAPTURE_PROFILE_V2, inspect)).toEqual(fallback);
    });

  it.each([
    { verdict: { scopeVerified: false }, reason: "scope_unproven" },
    { verdict: { registrationVerified: false }, reason: "layout_changed" },
    { verdict: { textLayerVerified: false }, reason: "layout_changed" },
    { verdict: { pageCount: 2 }, reason: "unsupported_geometry" },
  ])("retains the PNG if inspection refuses $verdict", async ({ verdict, reason }) => {
    const { page } = browserPort(true);
    const inspect = vi.fn<PdfObservationQualification["inspect"]>().mockResolvedValue({ ...verified, ...verdict });
    const adapter = ordinaryPagePdfAdapter({ authorizeScope: () => Promise.resolve(true), inspect });
    expect(await adapter.capturePdf!(page, raster)).toEqual({ outcome: "raster_only", reason, printed: spent });
  });

  it.each(["document scroll", "root overflow", "nested scroll", "clipped child", "off-region child", "unsupported element", "element budget"])(
    "refuses %s using the actual scope callback before printing", async reason => {
      // A minimal DOM-port fixture executes the real scope predicate. Chromium
      // coverage of the same cases lives in ordinary-page-pdf.browser.test.ts.
      const child = {
        scrollLeft: 0, scrollTop: reason === "nested scroll" ? 10 : 0,
        clientWidth: 100, clientHeight: 100, scrollWidth: 100,
        scrollHeight: reason === "clipped child" ? 200 : 100,
        getClientRects: () => [{ left: 0, top: 0, right: 100,
          bottom: reason === "off-region child" ? 1200 : 100, width: 100, height: 100 }],
      };
      const root = { scrollWidth: 1920, scrollHeight: reason === "root overflow" ? 2000 : 1080,
        getBoundingClientRect: () => registrationRect };
      const body = { scrollWidth: 1920, scrollHeight: 1080,
        querySelectorAll: () => reason === "element budget" ? Array.from({ length: 5001 }, () => child) : [child] };
      const { page, pdf, evaluate } = browserPort(true);
      evaluate.mockReset().mockImplementation((callback: () => unknown) => Promise.resolve(callback()));
      vi.stubGlobal("document", { documentElement: root, body,
        querySelector: () => reason === "unsupported element" ? child : null });
      vi.stubGlobal("scrollX", 0);
      vi.stubGlobal("scrollY", reason === "document scroll" ? 200 : 0);
      vi.stubGlobal("innerWidth", 1920);
      vi.stubGlobal("innerHeight", 1080);
      try {
        const inspect = vi.fn<PdfObservationQualification["inspect"]>();
        const adapter = ordinaryPagePdfAdapter({ authorizeScope: () => Promise.resolve(true), inspect });
        expect(await adapter.capturePassagePdf!(page, raster)).toEqual({ outcome: "raster_only", reason: "scope_unproven" });
        expect(evaluate).toHaveBeenCalledTimes(1);
        expect(pdf).not.toHaveBeenCalled();
        expect(inspect).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });
});
