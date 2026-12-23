import type { Page } from "playwright";
import { captureQualifiedPdfObservation, type PdfObservationQualification } from "./pdf-observation.js";
import type { CapturePageAdapter } from "./worker.js";

/**
 * Ordinary HTML qualification, not an admission or publication switch.
 *
 * V1 of the shared HTML representation admits only an unscrolled full
 * viewport. Even a visually correct print of a scrolled passage is not a
 * registered PDF for that observation. A caller must independently establish
 * positive printable scope (currently only controlled fixtures); DOM bounds
 * and the inspector are additional refusal checks, not proof of scope.
 *
 * The shared inspector's required registration rectangle is named playerRect.
 * Here it is the full document viewport, not a player. This internal candidate
 * is NOT passed to the leased worker's watch-only publication path.
 */
export function ordinaryPagePdfAdapter(
  qualification: PdfObservationQualification,
): CapturePageAdapter {
  const capture = (page: Page, raster: Buffer) =>
    captureQualifiedPdfObservation(page, raster, ["html"], {
      authorizeScope: async (candidate) =>
        await qualification.authorizeScope(candidate) && await boundedOrdinaryViewport(candidate),
      inspect: qualification.inspect,
    });
  return {
    prepareViewport: async (page) => {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(() => new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    },
    capturePdf: capture,
    capturePassagePdf: capture,
  };
}

async function boundedOrdinaryViewport(page: Page): Promise<boolean> {
  return await page.evaluate(() => {
    const root = document.documentElement;
    if (!root || !document.body || scrollX !== 0 || scrollY !== 0 ||
        root.scrollWidth > innerWidth || root.scrollHeight > innerHeight ||
        document.body.scrollWidth > innerWidth || document.body.scrollHeight > innerHeight ||
        document.querySelector("canvas, iframe, frame, object, embed, video")) return false;

    // Unsettled or scrolled subregions and off-region boxes cannot be admitted
    // merely because print clipping makes their pixels disappear.
    const elements = document.body.querySelectorAll("*");
    if (elements.length > 5000) return false;
    for (const element of elements) {
      // A shadow tree can hold a canvas, frame or clipped text this walk never sees.
      if (element.shadowRoot) return false;
      if (element.scrollLeft !== 0 || element.scrollTop !== 0) return false;
      if (element.clientWidth > 0 && element.scrollWidth > element.clientWidth ||
          element.clientHeight > 0 && element.scrollHeight > element.clientHeight) return false;
      for (const rect of element.getClientRects()) {
        if (rect.width > 0 && rect.height > 0 &&
            (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight)) return false;
      }
    }
    const bounds = root.getBoundingClientRect();
    return bounds.x === 0 && bounds.y === 0 &&
      bounds.width === innerWidth && bounds.height === innerHeight;
  });
}
