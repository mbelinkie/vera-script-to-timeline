import type { PageSize, PdfFallbackReason } from "@vera/contracts/pdf-page-representation";
import { sha256 } from "./crypto.js";
import {
  PageCaptureLimits, PageCaptureMaxRasterSide, PageCaptureMaxRasterPixels,
  PageCaptureRequestSchema, PageCaptureRefusalSchema, findCaptureQuote,
  validatePageCaptureObservation, type PageCaptureEngine, type PageCaptureInput,
  type PageCaptureObservation, type PageCaptureRefusal,
} from "./page-capture-engine-contract.js";
import { pdfInspectionRefusal, type PdfObservation, type PdfObservationQualification } from "./pdf-observation.js";
import { inspectPublicUrl } from "./policy.js";
import { verifyPng } from "./raster.js";

export type OrdinaryPageGeometry = Readonly<{ viewport: PageSize; deviceScaleFactor: number }>;
export type OrdinaryPageEngineCapture =
  | Readonly<{ kind: "chrome"; reason: PdfFallbackReason }>
  | Readonly<{ kind: "refused"; reason: PageCaptureRefusal }>
  | Readonly<{ kind: "engine"; raster: Buffer; geometry: OrdinaryPageGeometry;
      pdfObservation: PdfObservation; title: string; warnings: readonly string[]; highlightRects: readonly {
        x: number; y: number; width: number; height: number;
      }[]; engine: { name: string; version: string } }>;

export interface OrdinaryPageEngineQualification {
  readonly engine?: PageCaptureEngine;
  /** Positive printable-scope qualification of the exact isolated observation.
   * The engine's word list and image comparisons alone cannot prove this. */
  readonly authorizeScope: (observation: PageCaptureObservation) => Promise<boolean>;
  readonly inspect: PdfObservationQualification["inspect"];
}

export function isOrdinaryPageEngineUrl(url: string): boolean {
  const host = new URL(url).hostname.toLowerCase().replace(/\.$/u, "");
  return !["youtube.com", "youtu.be", "youtube-nocookie.com"].some(domain => host === domain || host.endsWith("." + domain));
}

const chrome = (reason: PdfFallbackReason): OrdinaryPageEngineCapture => ({ kind: "chrome", reason });
const refuse = (reason: PageCaptureRefusal): OrdinaryPageEngineCapture => ({ kind: "refused", reason });

/** Qualification-only bridge to the #867 engine. No engine is installed or
 * invoked by default. The original guarded Chrome adapter is the fallback.
 * A denial/timeout is terminal; it is never retried with another engine.
 * Timeline's existing zero-origin manifest cannot identify a detached passage
 * page, so a deep selection uses the existing Chrome passage capture. */
export function createOrdinaryPageEngineCapture(qualification: OrdinaryPageEngineQualification) {
  let active = false;
  return async (input: PageCaptureInput, remainingMilliseconds: number = PageCaptureLimits.wallMs, beforeCapture: () => Promise<void> = async () => {}): Promise<OrdinaryPageEngineCapture> => {
    let requested: ReturnType<typeof inspectPublicUrl>;
    try { requested = inspectPublicUrl(input.url); }
    catch { return refuse("blocked_address"); }
    if (!isOrdinaryPageEngineUrl(requested.canonicalUrl)) return refuse("page_refused");
    const parsed = PageCaptureRequestSchema.safeParse(input);
    if (!parsed.success) return refuse("page_refused");
    const engine = qualification.engine;
    if (!engine) return chrome("not_qualified");
    if (active) return refuse("engine_unavailable");
    const milliseconds = Math.min(PageCaptureLimits.wallMs, remainingMilliseconds);
    if (!Number.isFinite(milliseconds) || milliseconds <= 0) return refuse("timed_out");
    active = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const operation = (async (): Promise<OrdinaryPageEngineCapture> => {
      if (!engine.available()) return chrome("not_qualified");
      const { name, version } = engine;
      if (!name.trim() || name.length > 100 || !version.trim() || version.length > 100)
        return refuse("page_refused");
      await beforeCapture();
      controller.signal.throwIfAborted();
      const start = performance.now();
      const result = await engine.capture(parsed.data, { signal: controller.signal, limits: PageCaptureLimits });
      controller.signal.throwIfAborted();
      if (result.status === "refused") {
        const reason = PageCaptureRefusalSchema.safeParse(result.reason);
        return reason.success && reason.data === "engine_unavailable" ? chrome("not_qualified") :
          refuse(reason.success ? reason.data : "page_refused");
      }
      const checked = validatePageCaptureObservation(parsed.data, result.observation);
      if (checked.status === "refused") return refuse(checked.reason);
      const observation = structuredClone(checked.observation);
      // Until native acceptance the fixture bridge admits only the same URL.
      // Never pass a new destination back to the fallback browser.
      let finalUrl: ReturnType<typeof inspectPublicUrl>;
      try { finalUrl = inspectPublicUrl(observation.finalUrl); }
      catch { return refuse("blocked_address"); }
      if (requested.canonicalUrl !== finalUrl.canonicalUrl) return refuse("page_refused");
      if (observation.passage) return chrome("unsupported_geometry");
      const piece = observation.top;
      const { pageBox, logicalToRaster } = piece.geometry;
      const viewport = { width: pageBox.width / 0.75, height: pageBox.height / 0.75 };
      const deviceScaleFactor = logicalToRaster.scaleX;
      const raster = Buffer.from(piece.png);
      const bytes = Buffer.from(piece.pdf);
      try {
        const verified = verifyPng(raster, { expectedWidth: piece.rasterWidth, expectedHeight: piece.rasterHeight,
          maxBytes: PageCaptureLimits.pngBytes, maxPixels: PageCaptureMaxRasterPixels });
        if (verified.alpha !== "opaque" || verified.width > PageCaptureMaxRasterSide || verified.height > PageCaptureMaxRasterSide)
          return refuse("page_refused");
      } catch { return refuse("page_refused"); }
      const geometry = { viewport, deviceScaleFactor };
      if (deviceScaleFactor > 4) return refuse("page_refused");
      const words = piece.words.map(({ text, box }) => ({ text, x: box.x / 0.75, y: box.y / 0.75,
        width: box.width / 0.75, height: box.height / 0.75, clipped: false }));
      const highlightRects: { x: number; y: number; width: number; height: number }[] = [];
      if (parsed.data.quote) {
        const match = findCaptureQuote(piece.words, parsed.data.quote)[0];
        if (!match) return refuse("page_refused");
        for (const word of words.slice(match.start, match.end)) {
          const x = Math.floor(word.x * deviceScaleFactor), y = Math.floor(word.y * deviceScaleFactor);
          const right = Math.min(piece.rasterWidth, Math.ceil((word.x + word.width) * deviceScaleFactor));
          const bottom = Math.min(piece.rasterHeight, Math.ceil((word.y + word.height) * deviceScaleFactor));
          if (right <= x || bottom <= y) return refuse("page_refused");
          highlightRects.push({ x, y, width: right - x, height: bottom - y });
        }
        if (!highlightRects.length || highlightRects.length > 64) return chrome("unsupported_geometry");
      }
      const base = { kind: "engine" as const, raster, geometry, title: observation.title, highlightRects,
        engine: { name, version }, warnings: observation.warnings.length || observation.hidden.length ? ["page_engine_warnings"] : [] };
      const printMilliseconds = Math.max(0, Math.round(performance.now() - start));
      const printed = { byteLength: bytes.length, printMilliseconds };
      const pngOnly = (reason: PdfFallbackReason): OrdinaryPageEngineCapture =>
        ({ ...base, pdfObservation: { outcome: "raster_only", reason, printed } });
      try {
        if (!await qualification.authorizeScope(structuredClone(observation))) return pngOnly("scope_unproven");
      } catch { return pngOnly("scope_unproven"); }
      controller.signal.throwIfAborted();
      if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) return pngOnly("unsupported_geometry");
      const playerRect = { x: 0, y: 0, ...viewport }; // registration rectangle, not a player
      try {
        const inspected = await qualification.inspect({ bytes: Buffer.from(bytes), raster: Buffer.from(raster),
          viewport, deviceScaleFactor, playerRect, words: structuredClone(words) });
        controller.signal.throwIfAborted();
        const reason = pdfInspectionRefusal(inspected, viewport);
        if (reason) return pngOnly(reason);
        return { ...base, pdfObservation: { outcome: "pdf", bytes, digest: sha256(bytes), byteLength: bytes.length,
          rasterDigest: sha256(raster), pageBox: inspected.cropBox, playerRect, viewport,
          deviceScaleFactor, printMilliseconds, words } };
      } catch {
        if (controller.signal.aborted) return refuse("timed_out");
        return pngOnly("verification_unavailable");
      }
    })().catch((): OrdinaryPageEngineCapture => refuse(controller.signal.aborted ? "timed_out" : "page_refused"))
      .finally(() => { active = false; });
    try {
      return await Promise.race([operation, new Promise<OrdinaryPageEngineCapture>(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(refuse("timed_out")); }, milliseconds);
      })]);
    } finally { clearTimeout(timer); }
  };
}
