import type { Page } from "playwright";
import { captureQualifiedPdfObservation, type PdfObservationQualification } from "./pdf-observation.js";
import { everyPaintedImageIsWhole } from "./whole-images.js";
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
        await qualification.authorizeScope(candidate) && await boundedOrdinaryViewport(candidate) &&
        await everythingPrintedIsShown(candidate) && !await hasShadowTree(candidate) &&
        await everyPaintedImageIsWhole(candidate),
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

/** Chromium leaves text outside the page out of a PDF, but it embeds a whole
 * image behind a clip or a cover, and it keeps covered text selectable. The
 * paired PNG shows none of that, so such a page is refused.
 */
async function everythingPrintedIsShown(page: Page): Promise<boolean> {
  return await page.evaluate(() => {
    for (const element of document.body.querySelectorAll("*")) {
      const style = getComputedStyle(element);
      if (style.clipPath !== "none" || style.maskImage !== "none") return false;
      for (const pseudo of ["::before", "::after"]) {
        if (getComputedStyle(element, pseudo).content.includes("url(")) return false;
      }
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const clip = element.getBoundingClientRect();
      for (const inner of element.querySelectorAll("*")) for (const rect of inner.getClientRects()) {
        if (rect.width > 0 && rect.height > 0 && (rect.left < clip.left - 0.5 || rect.top < clip.top - 0.5 ||
            rect.right > clip.right + 0.5 || rect.bottom > clip.bottom + 0.5)) return false;
      }
    }

    // Hit testing finds what is on top. Covers that ignore the pointer count too.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("*, *::before, *::after { pointer-events: auto !important }");
    const sheets = [...document.adoptedStyleSheets];
    document.adoptedStyleSheets = [...sheets, sheet];
    try {
      let points = 0;
      const onTop = (owner: Element, rects: DOMRectList, step: number): boolean => {
        for (const rect of rects) {
          const across = Math.ceil(rect.width / step), down = Math.ceil(rect.height / step);
          if ((points += across * down) > 40_000) return false;
          for (let row = 0; row < down; row += 1) for (let column = 0; column < across; column += 1) {
            const x = rect.left + rect.width * (column + 0.5) / across;
            const y = rect.top + rect.height * (row + 0.5) / down;
            // Text parked outside the page is not printed.
            if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
            const hit = document.elementFromPoint(x, y);
            if (hit !== owner && !(owner instanceof SVGElement && owner.contains(hit))) return false;
          }
        }
        return true;
      };
      const shown = (element: Element) =>
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      for (const image of document.body.querySelectorAll("img, svg, input[type=image]")) {
        if (shown(image) && !onTop(image, image.getClientRects(), 16)) return false;
      }
      const range = document.createRange();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const owner = node.parentElement;
        if (!owner || !node.nodeValue?.trim() || !shown(owner)) continue;
        range.selectNodeContents(node);
        if (!onTop(owner, range.getClientRects(), 8)) return false;
      }
      return true;
    } finally {
      document.adoptedStyleSheets = sheets;
    }
  });
}

type DomNode = Readonly<{ shadowRootType?: string; children?: readonly DomNode[]; shadowRoots?: readonly DomNode[] }>;
/** A page's own shadow tree can hold a canvas, frame or text that no check above
 * sees. Page script cannot see a closed one, so the browser is asked.
 */
async function hasShadowTree(page: Page): Promise<boolean> {
  const session = await page.context().newCDPSession(page);
  try {
    const { root } = await session.send("DOM.getDocument", { depth: -1, pierce: true }) as { root: DomNode };
    const nodes = [root];
    for (let node = nodes.pop(); node; node = nodes.pop()) {
      if (node.shadowRoots?.some(shadow => shadow.shadowRootType !== "user-agent")) return true;
      nodes.push(...node.children ?? []);
    }
    return false;
  } finally {
    await session.detach().catch(() => undefined);
  }
}
