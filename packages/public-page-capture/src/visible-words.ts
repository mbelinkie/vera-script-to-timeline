import type { Page } from "playwright";
import type { PageRect } from "@vera/contracts/pdf-page-representation";

/** One word (or line part of a wrapped word) the settled page draws, in CSS pixels. */
export type VisibleWord = PageRect & Readonly<{
  text: string;
  /** The page may draw only part of it: a clip edge or an ellipsis touches it. */
  clipped: boolean;
}>;

/** Reads only text drawn inside the viewport. Text in frames or shadow trees is
 * not listed, so a PDF that contains any is refused rather than trusted.
 */
export async function visibleWords(page: Page): Promise<VisibleWord[]> {
  return await page.evaluate(() => {
    type Box = { left: number; top: number; right: number; bottom: number };
    type Clip = Box & { ellipsis: boolean };
    const clips = new Map<Element | null, Clip>();
    function containing(element: Element, position: string): Element | null {
      let parent = element.parentElement;
      if (position !== "absolute" && position !== "fixed") return parent;
      while (parent) {
        const style = getComputedStyle(parent);
        if (style.transform !== "none" || style.contain.includes("paint") ||
            (position === "absolute" && style.position !== "static")) return parent;
        parent = parent.parentElement;
      }
      return null;
    }
    function clipFor(element: Element | null): Clip {
      const known = clips.get(element);
      if (known) return known;
      if (!element) return { left: 0, top: 0, right: innerWidth, bottom: innerHeight, ellipsis: false };
      const style = getComputedStyle(element);
      let clip = clipFor(containing(element, style.position));
      if (style.overflowX !== "visible" || style.overflowY !== "visible") {
        const box = element.getBoundingClientRect();
        const cut = element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight;
        clip = {
          left: Math.max(clip.left, box.left), top: Math.max(clip.top, box.top),
          right: Math.min(clip.right, box.right), bottom: Math.min(clip.bottom, box.bottom),
          ellipsis: clip.ellipsis || (cut && (style.textOverflow === "ellipsis" ||
            style.getPropertyValue("-webkit-line-clamp") !== "none")),
        };
      }
      clips.set(element, clip);
      return clip;
    }
    const words: { text: string; x: number; y: number; width: number; height: number; clipped: boolean }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.parentElement;
      const value = node.nodeValue ?? "";
      if (!element || !value.trim() ||
          !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const clip = clipFor(element);
      let run: (Box & { text: string; clipped: boolean }) | null = null;
      const finish = (): void => {
        if (run) words.push({ text: run.text, clipped: run.clipped,
          x: run.left, y: run.top, width: run.right - run.left, height: run.bottom - run.top });
        run = null;
      };
      let offset = 0;
      for (const character of value) {
        range.setStart(node, offset);
        range.setEnd(node, offset += character.length);
        if (!character.trim()) { finish(); continue; }
        const box = [...range.getClientRects()].find(rect => rect.width > 0 && rect.height > 0);
        // A combining mark or joined glyph has no box of its own.
        if (!box) { if (run) (run as { text: string }).text += character; continue; }
        const seenWidth = Math.min(box.right, clip.right) - Math.max(box.left, clip.left);
        const seenHeight = Math.min(box.bottom, clip.bottom) - Math.max(box.top, clip.top);
        if (seenWidth <= 0.5 || seenHeight <= 0.5) {
          if (run) (run as { clipped: boolean }).clipped = true;
          finish();
          continue;
        }
        const partial = clip.ellipsis || seenWidth < box.width - 0.5 || seenHeight < box.height - 0.5;
        const open = run;
        if (open && Math.abs(open.top - box.top) <= box.height / 2) {
          open.text += character;
          open.left = Math.min(open.left, box.left);
          open.right = Math.max(open.right, box.right);
          open.top = Math.min(open.top, box.top);
          open.bottom = Math.max(open.bottom, box.bottom);
          open.clipped ||= partial;
        } else {
          finish();
          run = { text: character, clipped: partial, left: box.left, top: box.top, right: box.right, bottom: box.bottom };
        }
      }
      finish();
    }
    return words;
  });
}
