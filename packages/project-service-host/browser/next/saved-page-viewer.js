// A page saved in Research, as Authoring's capture viewer shows it (#2141): its
// picture in strips, with every word in place and invisible on top. The caller
// owns access, the exact pinned read and saving. This contributes the picture,
// the exact words and their line boxes in page points, like the PDF text layer.
import { cropResolution } from "./youtube-presentation-model.js";
import { indexSavedPage, isMoveKey, moveWord, selectedBoxes, selectedText, wordAt, wordMiddle, wordRange } from "./saved-page-selection.js";

/** The existing softness rule, for a shot of a saved page: "" when it is sharp.
 * `crop` is in page points and `output` in the project's pixels. */
export function savedPageSoftness(page, crop, output) {
  const quality = cropResolution(crop, page.captured.width, page.captured.height, page.raster, output);
  if (!quality) return "This shot’s sharpness could not be checked.";
  return quality.warning
    ? `This crop may look soft at ${Math.round(quality.outputWidth)} × ${Math.round(quality.outputHeight)} output. ` +
      `The capture provides ${Math.round(quality.sourceWidth)} × ${Math.round(quality.sourceHeight)} pixels for this frame. ` +
      "For a tighter shot, add a PDF of this page."
    : "";
}

/** Mounts inside the page's own wrapper, which has the page's shape at any size
 * or zoom. `readStrip` returns verified bytes for one strip of the pinned page. */
export function mountSavedPage(pageElement, { page, text, readStrip }, onSelection = () => {}) {
  const doc = pageElement.ownerDocument, win = doc.defaultView;
  const index = indexSavedPage(text);
  const make = (tag, className, parent) => {
    const element = doc.createElement(tag);
    element.className = className; parent?.append(element);
    return element;
  };
  const root = make("div", "saved-page", pageElement);
  root.tabIndex = 0; root.setAttribute("role", "document"); root.setAttribute("aria-label", "Saved page");
  const abort = new AbortController(), urls = new Set();
  let enabled = false, disposed = false, selection = null, caret, goal, drag = false;

  // Strips are placed by whole picture pixels, as shares of the whole picture,
  // so neither the page's size on screen nor its zoom can open a gap.
  const strips = page.strips.map(({ index: at, top, height }) => {
    const box = make("div", "saved-page__strip", root);
    box.style.top = 100 * top / page.raster.height + "%";
    box.style.height = 100 * height / page.raster.height + "%";
    return { at, box, started: false };
  });
  async function load(strip) {
    if (strip.started || disposed) return;
    strip.started = true;
    strip.box.replaceChildren();
    try {
      const { bytes, mimeType } = await readStrip(strip.at, abort.signal);
      if (disposed) return;
      const url = win.URL.createObjectURL(new win.Blob([bytes], { type: mimeType }));
      urls.add(url);
      const image = make("img", "saved-page__picture");
      image.alt = ""; image.draggable = false; image.src = url; // the words say what it shows
      await image.decode();
      if (!disposed) strip.box.replaceChildren(image);
    } catch {
      if (disposed) return;
      const note = make("p", "saved-page__missing", strip.box);
      note.setAttribute("role", "alert");
      note.append("This part of the page couldn’t be loaded. Its words still work. ");
      const again = make("button", "", note);
      again.type = "button"; again.textContent = "Try again";
      again.onpointerdown = event => event.stopPropagation();
      again.onclick = () => { strip.started = false; void load(strip); };
    }
  }
  const seen = new win.IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      seen.unobserve(entry.target);
      void load(strips.find(strip => strip.box === entry.target));
    }
  }, { rootMargin: "100% 0px" });
  for (const strip of strips) seen.observe(strip.box);

  // Real text in reading order, for screen readers and the browser's Find.
  const layer = make("div", "saved-page__words", root);
  for (let at = 0; at < index.lines.length;) {
    const { paragraph } = index.words[index.lines[at].start];
    const block = make("p", "", layer);
    block.dir = index.paragraphs[paragraph].rtl ? "rtl" : "ltr";
    for (; at < index.lines.length && index.words[index.lines[at].start].paragraph === paragraph; at++) {
      const line = index.lines[at], span = make("span", "", block);
      span.textContent = selectedText(index, line) + " ";
      Object.assign(span.style, { left: line.left + "px", top: line.top + "px", width: line.right - line.left + "px",
        height: line.bottom - line.top + "px", fontSize: .8 * (line.bottom - line.top) + "px", lineHeight: line.bottom - line.top + "px" });
    }
  }
  const marks = make("div", "saved-page__marks", root);
  // The words' own unit is a point. One transform turns points into the wrapper's size.
  // Never clientWidth: it is rounded, and the error grows down a long page.
  const fit = () => {
    const scale = parseFloat(win.getComputedStyle(root).width) / page.captured.width;
    for (const element of [layer, marks]) element.style.transform = `scale(${scale})`;
  };
  const resized = new win.ResizeObserver(fit);
  resized.observe(root); fit();

  function draw() {
    marks.replaceChildren();
    const add = (box, className) => {
      const mark = make("div", className, marks);
      Object.assign(mark.style, { left: box.x + "px", top: box.y + "px", width: box.width + "px", height: box.height + "px" });
    };
    if (selection) for (const box of selectedBoxes(index, wordRange(selection))) add(box, "saved-page__selected");
    if (caret !== undefined) add(index.words[caret], "saved-page__caret");
  }
  const current = () => selection && { text: selectedText(index, wordRange(selection)),
    rectangles: selectedBoxes(index, wordRange(selection)), words: wordRange(selection) };
  function select(next) {
    if (selection?.anchor === next?.anchor && selection?.focus === next?.focus) { draw(); return; }
    selection = next; draw(); onSelection(current());
  }
  // The rectangle on screen already includes any zoom, scroll or transform.
  const pointed = event => {
    const box = root.getBoundingClientRect();
    return wordAt(index, (event.clientX - box.left) * page.captured.width / box.width,
      (event.clientY - box.top) * page.captured.height / box.height);
  };
  root.addEventListener("pointerdown", event => {
    // A finger scrolls the page. It can still reach the words as text.
    if (!enabled || event.button !== 0 || event.pointerType === "touch") return;
    const word = pointed(event);
    if (word === undefined) return;
    event.preventDefault();
    root.focus({ preventScroll: true });
    root.setPointerCapture(event.pointerId);
    const anchor = event.shiftKey ? selection?.anchor ?? caret ?? word : word;
    drag = true; caret = word; goal = undefined;
    select({ anchor, focus: word });
  });
  root.addEventListener("pointermove", event => {
    if (!drag || !selection) return;
    const word = pointed(event);
    if (word === undefined || word === selection.focus) return;
    caret = word; select({ anchor: selection.anchor, focus: word });
  });
  const stop = () => { drag = false; };
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) root.addEventListener(name, stop);
  root.addEventListener("keydown", event => {
    if (!enabled || !index.words.length || event.target !== root || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") { if (selection) { event.preventDefault(); select(null); } return; }
    if (!isMoveKey(event.key)) return;
    event.preventDefault();
    const from = caret ?? 0;
    goal ??= wordMiddle(index.words[from]);
    const anchor = event.shiftKey ? selection?.anchor ?? from : undefined;
    caret = caret === undefined && !event.shiftKey ? 0 : moveWord(index, from, event.key, goal, anchor);
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") goal = undefined;
    select(anchor === undefined ? null : { anchor, focus: caret });
    marks.querySelector(".saved-page__caret")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  const copy = event => {
    if (!selection || doc.activeElement !== root) return;
    event.preventDefault();
    event.clipboardData?.setData("text/plain", current().text);
  };
  doc.addEventListener("copy", copy);
  return {
    hasWords: index.words.length > 0,
    getSelection: current,
    /** Show saved words again. They must be on this page. */
    setSelection({ start, end }) {
      if (![start, end].every(at => Number.isInteger(at) && index.words[at]) || start > end) throw new RangeError("Those words aren’t on this saved page.");
      caret = end; goal = undefined; select({ anchor: start, focus: end });
    },
    /** Leaving the tool clears the marks. It is not the person clearing their
     * quote, so the caller is not told of a new selection. */
    setEnabled(value) {
      if (disposed) return;
      enabled = !!value; root.classList.toggle("saved-page--selecting", enabled);
      if (!enabled) { stop(); caret = goal = undefined; selection = null; draw(); }
    },
    dispose() {
      if (disposed) return;
      disposed = true; enabled = false; abort.abort(); seen.disconnect(); resized.disconnect();
      doc.removeEventListener("copy", copy);
      for (const url of urls) win.URL.revokeObjectURL(url);
      root.remove();
    },
  };
}
