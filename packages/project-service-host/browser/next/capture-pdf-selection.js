// Shared capture-viewer selection. The registered PNG stays the displayed
// observation; this layer contributes text and logical page geometry only.
// The caller owns authorization, the bundled PDF.js runtime and saving edits.
const finite = (...values) => values.every(Number.isFinite);
const near = (a, b) => finite(a, b) && Math.abs(a - b) <= 1e-7;
const safeText = text => typeof text === "string" && text.length <= 100_000 &&
  !!text.trim() && !/[\u0000\uFFFD\p{Co}\p{Cs}]/u.test(text);
const validBounds = b => b && finite(b.left, b.top, b.right, b.bottom) &&
  b.right > b.left && b.bottom > b.top;

// Two boxes sit on one printed line: they share most of their height and
// there is no gutter (a gap wider than the text is tall) between them. A drop
// cap is far taller than the lines beside it and is not part of any of them.
const sameLine = (a, b) => {
  const short = Math.min(a.height, b.height), tall = Math.max(a.height, b.height);
  return tall <= 2 * short && sharedHeight(a, b) >= .65 * short && gapBetween(a, b) <= tall;
};
const sharedHeight = (a, b) => Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
const gapBetween = (a, b) => Math.max(b.x - a.x - a.width, a.x - b.x - b.width, 0);
const extendLine = (line, box) => {
  const right = Math.max(line.x + line.width, box.x + box.width);
  const bottom = Math.max(line.y + line.height, box.y + box.height);
  line.x = Math.min(line.x, box.x); line.y = Math.min(line.y, box.y);
  line.width = right - line.x; line.height = bottom - line.y;
};

/** Range fragment bounds, not the bounding box of the whole DOM selection.
 * Map to the existing logical page grid, independently of display zoom/DPR.
 * Keep disjoint columns separate even when they share a vertical baseline. */
export function capturePdfSelection(text, pageBounds, fragments, page) {
  if (!safeText(text) || !validBounds(pageBounds) || !page ||
      !finite(page.width, page.height) || page.width <= 0 || page.height <= 0 ||
      !Array.isArray(fragments) || !fragments.length || fragments.length > 200) return null;
  const sx = page.width / (pageBounds.right - pageBounds.left);
  const sy = page.height / (pageBounds.bottom - pageBounds.top);
  if (!finite(sx, sy) || Math.abs(sx / sy - 1) > .01) return null;
  const boxes = [];
  for (const rect of fragments) {
    if (!rect || !finite(rect.left, rect.top, rect.right, rect.bottom) ||
        rect.right < rect.left || rect.bottom < rect.top) return null;
    if (!validBounds(rect)) continue; // e.g. a PDF.js end-of-line node
    if (rect.left < pageBounds.left - .5 || rect.top < pageBounds.top - .5 ||
        rect.right > pageBounds.right + .5 || rect.bottom > pageBounds.bottom + .5) return null;
    const x = (Math.max(rect.left, pageBounds.left) - pageBounds.left) * sx;
    const y = (Math.max(rect.top, pageBounds.top) - pageBounds.top) * sy;
    const right = (Math.min(rect.right, pageBounds.right) - pageBounds.left) * sx;
    const bottom = (Math.min(rect.bottom, pageBounds.bottom) - pageBounds.top) * sy;
    if (right > x && bottom > y) boxes.push({ x, y, width: right - x, height: bottom - y });
  }
  if (!boxes.length) return null;
  boxes.sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const box of boxes) {
    const line = lines.find(other => sameLine(box, other));
    if (line) extendLine(line, box); else lines.push({ ...box });
  }
  return { text, rectangles: lines.sort((a, b) => a.y - b.y || a.x - b.x) };
}

const textSpans = layer => [...layer.querySelectorAll("span:not(.markedContent)")]
  .filter(span => span.textContent.trim())
  .map(span => ({ span, box: span.getBoundingClientRect() })).filter(({ box }) => validBounds(box));

// Strict mode starts only on a printed word, not the span's whitespace.
function wordAt(layer, x, y) {
  const range = layer.ownerDocument.createRange();
  const words = new Intl.Segmenter(undefined, { granularity: "word" });
  for (const { span, box } of textSpans(layer)) {
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
    const node = span.firstChild;
    if (node?.nodeType !== 3) continue;
    for (const word of words.segment(node.data)) {
      if (!word.isWordLike) continue;
      const start = word.index, end = start + word.segment.length;
      range.setStart(node, start); range.setEnd(node, end);
      if ([...range.getClientRects()].some(r => validBounds(r) &&
          x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return { node, start, end };
    }
  }
  return null;
}

function textLines(layer) {
  const lines = [];
  for (const { span, box } of textSpans(layer).sort((a, b) => a.box.x - b.box.x)) {
    let line = lines.find(other => sameLine(box, other));
    if (line) extendLine(line, box);
    else lines.push(line = { x: box.x, y: box.y, width: box.width, height: box.height, spans: [] });
    line.spans.push({ span, box });
  }
  return lines;
}

// How far a coordinate lies outside [start, start + size]; zero inside it.
const outside = (value, start, size) => Math.max(start - value, value - start - size, 0);

/** The column of `start`: read up and down from it, keeping each line that
 * lies under or over the column so far. Where a line spanning the page meets
 * several columns, follow the one nearest to where the drag began. */
function columnOf(lines, start, startX) {
  const column = [start];
  const middle = line => line.y + line.height / 2;
  const sorted = lines.filter(line => line !== start).sort((a, b) => middle(a) - middle(b));
  const below = sorted.filter(line => middle(line) >= middle(start));
  const above = sorted.filter(line => middle(line) < middle(start)).reverse();
  for (const direction of [below, above]) {
    let band = { x: start.x, width: start.width };
    const inBand = line => line.x < band.x + band.width && line.x + line.width > band.x;
    for (const line of direction) {
      if (!inBand(line)) continue;
      const beside = lines.filter(other => sharedHeight(line, other) > 0 &&
        gapBetween(line, other) > Math.min(line.height, other.height) && inBand(other));
      const reach = outside(startX, line.x, line.width);
      if (beside.some(other => outside(startX, other.x, other.width) < reach)) continue;
      column.push(line);
      if (beside.length) band = { x: line.x, width: line.width };
      else {
        const right = Math.max(band.x + band.width, line.x + line.width);
        band.x = Math.min(band.x, line.x); band.width = right - band.x;
      }
    }
  }
  return column;
}

const nearestTo = ({ x, y }, items) => items.reduce((best, item) => {
  const nearer = outside(y, item.y, item.height) - outside(y, best.y, best.height) ||
    outside(x, item.x, item.width) - outside(x, best.x, best.width);
  return nearer < 0 ? item : best;
});

/** The caret between two letters of `line` closest to x. Measured, not hit
 * tested: a hit test can find a neighbouring space or a control on top. */
function caretOn(line, x) {
  const { span } = line.spans.reduce((best, item) =>
    outside(x, item.box.x, item.box.width) < outside(x, best.box.x, best.box.width) ? item : best);
  const node = span.firstChild, range = span.ownerDocument.createRange();
  const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(node.data);
  let offset = 0, distance = Infinity;
  for (const at of [...Array.from(letters, letter => letter.index), node.length]) {
    range.setStart(node, at); range.collapse(true);
    const away = Math.abs(range.getBoundingClientRect().x - x);
    if (away < distance) { offset = at; distance = away; }
  }
  return { node, offset };
}

const inReach = (point, line) => outside(point.y, line.y, line.height) <= line.height;

// A line across a gutter from every line of the column. A footnote marker or
// drop cap right beside one of its lines belongs with it.
const isApart = (line, column) => !column.includes(line) && !column.some(other =>
  sharedHeight(line, other) > 0 && gapBetween(line, other) <= Math.min(line.height, other.height));

/** The line a point in blank space clearly belongs to, or null: none is
 * within reach, or another column is just as plausible because it lies on the
 * point's other side or between the point and the line. */
function clearLine(lines, point) {
  const reach = lines.filter(line => inReach(point, line));
  if (!reach.length) return null;
  const away = line => outside(point.x, line.x, line.width);
  const side = line => away(line) && Math.sign(line.x - point.x);
  const column = columnOf(lines, reach.reduce((best, line) => away(line) < away(best) ? line : best), point.x);
  const line = nearestTo(point, column);
  const rival = other => isApart(other, column) &&
    (side(other) === side(line) ? away(other) < away(line) : reach.includes(other));
  return inReach(point, line) && !(side(line) && lines.some(rival)) ? line : null;
}

/** Finish a drag; false means it is not clear what was meant, so there is no
 * quote. An end on letters (one with a `caret`) stays there. The first
 * end that clearly landed sets the column, and an end in blank space goes to the
 * nearest line of that column, at the letter closest to the pointer, if that
 * line is within one line height. */
function finishSelection(selection, layer, press, release) {
  const lines = textLines(layer);
  if (!lines.length) return false;
  const [start, stop] = [press, release].map(end => end.caret ? nearestTo(end, lines) : clearLine(lines, end));
  const home = start ?? stop;
  if (!home) return false;
  const column = columnOf(lines, home, (start ? press : release).x);
  const elsewhere = stop && !column.includes(stop);
  if (elsewhere && !press.caret && !release.caret) return false;
  if (!press.caret || !release.caret) {
    const [from, to] = [press, release].map(end => {
      if (end.caret) return end.caret;
      const line = nearestTo(end, column);
      // The smaller of the two lines, so a drop cap or headline has no long reach.
      return outside(end.y, line.y, line.height) > Math.min(line.height, home.height) ? null : caretOn(line, end.x);
    });
    if (!from || !to) return false;
    selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
  }
  if (elsewhere && release.caret) return true; // a deliberate drag into another column
  // The PDF may store its text across columns: refuse words from another one.
  const chosen = new Set(selectedText(selection.getRangeAt(0), layer).map(({ node }) => node));
  return !lines.some(line => line.spans.some(({ span }) => chosen.has(span.firstChild)) && isApart(line, column));
}

/** The part of each text node that a range covers. */
function selectedText(range, layer) {
  const walker = layer.ownerDocument.createTreeWalker(layer, 4 /* SHOW_TEXT */);
  const parts = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.textContent.length;
    if (end > start) parts.push({ node, start, end });
  }
  return parts;
}

/** Both endpoints must be inside this exact layer. Retain DOM selection
 * order (including bidi text); measure only selected text-node fragments. */
export function readCapturePdfSelection(pageElement, layer, page) {
  const doc = layer.ownerDocument;
  const selection = doc.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1 ||
      !selection.anchorNode || !selection.focusNode ||
      !layer.contains(selection.anchorNode) || !layer.contains(selection.focusNode)) return null;
  const fragment = doc.createRange();
  const rects = [];
  for (const { node, start, end } of selectedText(selection.getRangeAt(0), layer)) {
    fragment.setStart(node, start); fragment.setEnd(node, end);
    rects.push(...fragment.getClientRects());
    if (rects.length > 200) return null;
  }
  return capturePdfSelection(selection.toString(), pageElement.getBoundingClientRect(), rects, page);
}

// The host's readPinnedLocalPdfCapture is the authority for manifest digest,
// artifact bytes and occurrence access. Refuse a mismatched viewer snapshot
// as well: a separately authorized PDF is not necessarily this displayed PNG.
export function registeredCapturePdf(manifest, pin, page, bytes) {
  const pdf = manifest?.pdf, region = manifest?.logicalRegion, raster = manifest?.raster;
  if (!pin || !page || !pdf || !region || !raster || manifest.outcome !== "pdf" ||
      manifest.projectId !== pin.projectId || manifest.captureId !== pin.captureId ||
      manifest.revisionId !== pin.revisionId || raster.artifactId !== pin.rasterArtifactId ||
      raster.digest !== pin.rasterDigest || page.rasterArtifactId !== raster.artifactId ||
      page.rasterDigest !== raster.digest || page.rasterWidth !== raster.width || page.rasterHeight !== raster.height ||
      pdf.artifactId !== pin.pdfArtifactId || pdf.digest !== pin.pdfDigest || !(bytes instanceof Uint8Array) ||
      bytes.byteLength !== pdf.byteLength || bytes.byteLength < 1 || bytes.byteLength > 16 * 1024 * 1024 ||
      !finite(page.width, page.height) || page.width <= 0 || page.height <= 0 ||
      region.x !== 0 || region.y !== 0 || region.width !== page.width || region.height !== page.height ||
      !finite(manifest.deviceScaleFactor) || manifest.deviceScaleFactor <= 0 ||
      !near(raster.width, page.width * manifest.deviceScaleFactor) ||
      !near(raster.height, page.height * manifest.deviceScaleFactor) ||
      pdf.pageIndex !== 1 || pdf.rotation !== 0 || pdf.userUnit !== 1 ||
      pdf.pageBox?.x !== 0 || pdf.pageBox?.y !== 0 ||
      !near(pdf.pageBox.width, page.width * .75) || !near(pdf.pageBox.height, page.height * .75) ||
      !near(pdf.logicalToPdf?.scaleX, .75) || !near(pdf.logicalToPdf?.scaleY, .75) ||
      pdf.logicalToPdf.translateX !== 0 || pdf.logicalToPdf.translateY !== 0 ||
      !near(pdf.logicalToRaster?.scaleX, manifest.deviceScaleFactor) ||
      !near(pdf.logicalToRaster?.scaleY, manifest.deviceScaleFactor) ||
      pdf.logicalToRaster.translateX !== 0 || pdf.logicalToRaster.translateY !== 0) return null;
  return pdf;
}

/** The loader accepts only retained bytes. Packaged data is supplied by a
 * trusted local bundle map; PDF.js never receives a URL or fetch factory. */
export function capturePdfDocumentOptions(data, worker, assets = new Map()) {
  class BundledData {
    async fetch({ filename }) {
      const load = assets.get(filename);
      if (!load) throw new Error("PDF renderer asset is not bundled.");
      const bytes = await load();
      if (!(bytes instanceof Uint8Array)) throw new Error("Invalid PDF renderer asset.");
      return bytes;
    }
  }
  return { data, worker, BinaryDataFactory: BundledData, useWorkerFetch: false,
    disableWorkerRendering: true, useSystemFonts: false, isEvalSupported: false,
    maxImageSize: 16_000_000, canvasMaxAreaInBytes: 64_000_000, stopAtErrors: true };
}

/** Mount beside the registered image within its exact logical page wrapper.
 * A caller-supplied isolated local PDF.js worker and authorized exact read
 * make this reusable by both article and watch-page views. Never render
 * annotations, links, document actions, attachments or a replacement image.
 * The caller retains manual/OCR, anchors, history and persistence. */
export function mountCapturePdfTextLayer(pageElement, options, onSelection = () => {}) {
  const doc = pageElement.ownerDocument;
  const layer = doc.createElement("div");
  layer.className = "capture-pdf-text-layer";
  layer.hidden = true;
  if (options.strictStart) layer.classList.add("strict-start");
  pageElement.append(layer);
  const abort = new AbortController();
  let loading, textLayer, workerHandle, status = "loading", enabled = false, disposed = false, released = false;
  const notify = value => { if (!disposed) { status = value; options.onStatus?.(value); } };
  const clear = () => {
    const selection = doc.getSelection();
    if (selection?.anchorNode && layer.contains(selection.anchorNode)) selection.removeAllRanges();
  };
  const sync = () => { layer.hidden = status === "loading" ? !textLayer : status !== "ready" || !enabled; };
  let press = null;
  const strict = options.strictStart === true;
  const selected = () => {
    if (enabled && status === "ready" && !disposed && (!strict || press))
      onSelection(readCapturePdfSelection(pageElement, layer, options.page));
  };
  // PDF.js TextLayerBuilder normally provides an unselectable backing element
  // while dragging, so Chromium resolves margin hits to the nearby text
  // rather than jumping to another absolutely positioned text node.
  const onLetters = ({ clientX: x, clientY: y }) => textSpans(layer).some(({ box }) =>
    x >= box.left && x <= box.right && y >= box.top && y <= box.bottom);
  const stopDrag = () => { press = null; layer.classList.remove("selecting"); };
  const cancelDrag = event => {
    if (strict && press && event?.pointerId !== undefined && event.pointerId !== press.pointerId) return;
    stopDrag();
    if (strict) { clear(); onSelection(null); }
  };
  const escape = event => {
    if (strict && press && event.key === "Escape") cancelDrag();
  };
  const startDrag = event => {
    if (enabled && status === "ready" && event.button === 0) {
      const page = layer.getBoundingClientRect(); // the page may scroll during a drag
      const word = strict ? wordAt(layer, event.clientX, event.clientY) : null;
      if (strict) {
        if (event.isPrimary === false || press) return;
        clear();
        if (!word || event.shiftKey) { event.preventDefault(); return; }
      }
      press = { x: event.clientX - page.left, y: event.clientY - page.top,
        clientX: event.clientX, clientY: event.clientY, pointerId: event.pointerId,
        word, onLetters: strict ? true : onLetters(event), extending: event.shiftKey };
      layer.classList.add("selecting");
    }
  };
  const moveDrag = event => {
    if (press && event.pointerId === press.pointerId &&
        Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) > 4) press.moved = true;
  };
  const finishDrag = event => {
    if (!press || (strict && event.pointerId !== press.pointerId)) return;
    const { onLetters: pressedLetters, extending: shift, word } = press;
    const click = strict && !press.moved && Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) <= 4;
    const releasedLetters = onLetters(event);
    const page = layer.getBoundingClientRect();
    let start = { x: page.left + press.x, y: page.top + press.y };
    stopDrag();
    const selection = doc.getSelection();
    if (strict) {
      let result = null;
      if (selection && enabled && status === "ready" && !disposed) {
        if (click) {
          const hit = wordAt(layer, event.clientX, event.clientY);
          if (hit && hit.node === word.node && hit.start === word.start && hit.end === word.end) {
            selection.setBaseAndExtent(word.node, word.start, word.node, word.end);
            result = readCapturePdfSelection(pageElement, layer, options.page);
          }
        } else if (selection.rangeCount === 1 && layer.contains(selection.anchorNode) &&
            selection.anchorNode === word.node && selection.anchorOffset >= word.start && selection.anchorOffset <= word.end) {
          // Use the shared column-aware landing rule for real drags. A native
          // range that started somewhere other than the pressed word is stale.
          start.caret = { node: selection.anchorNode, offset: selection.anchorOffset };
          const release = { x: Math.min(Math.max(event.clientX, page.left), page.right),
            y: Math.min(Math.max(event.clientY, page.top), page.bottom) };
          if (releasedLetters && layer.contains(selection.focusNode))
            release.caret = { node: selection.focusNode, offset: selection.focusOffset };
          if (finishSelection(selection, layer, start, release))
            result = readCapturePdfSelection(pageElement, layer, options.page);
        }
      }
      clear();
      onSelection(null);
      if (result && enabled && !disposed) options.onTerminal?.(result);
      return;
    }
    if (!selection) return;
    const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
    const anchored = layer.contains(anchorNode) && (shift || pressedLetters);
    if (anchored && shift) { // Shift+click continues from the existing selection.
      const caret = doc.createRange();
      caret.setStart(anchorNode, anchorOffset);
      const box = caret.getBoundingClientRect();
      start = { x: box.x, y: box.y + box.height / 2 };
    }
    // Just outside the page counts as its edge.
    const release = { x: Math.min(Math.max(event.clientX, page.left), page.right),
      y: Math.min(Math.max(event.clientY, page.top), page.bottom) };
    if (anchored) start.caret = { node: anchorNode, offset: anchorOffset };
    if (releasedLetters && layer.contains(focusNode)) release.caret = { node: focusNode, offset: focusOffset };
    if (!finishSelection(selection, layer, start, release)) clear();
  };
  layer.addEventListener("pointerdown", startDrag);
  doc.addEventListener("pointerup", finishDrag);
  doc.addEventListener("pointercancel", cancelDrag);
  doc.defaultView.addEventListener("blur", cancelDrag);
  if (strict) { doc.addEventListener("keydown", escape); doc.addEventListener("pointermove", moveDrag); }
  doc.addEventListener("selectionchange", selected);
  async function release() {
    if (released) return;
    released = true;
    try { textLayer?.cancel(); } catch { /* best-effort cleanup */ }
    try { await loading?.destroy(); } catch { /* best-effort cleanup */ }
    try { workerHandle?.dispose(); } catch { /* best-effort cleanup */ }
  }
  const ready = (async () => {
    try {
      if (!options.pin) { notify("unavailable"); return; }
      const read = await options.readPinned(options.pin, abort.signal);
      abort.signal.throwIfAborted();
      const pdfInfo = registeredCapturePdf(read?.manifest, options.pin, options.page, read?.bytes);
      if (!pdfInfo) throw new Error("Unregistered capture PDF.");
      const data = new Uint8Array(read.bytes);
      const digest = new Uint8Array(await doc.defaultView.crypto.subtle.digest("SHA-256", data));
      const hex = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
      if ("sha256:" + hex !== options.pin.pdfDigest) throw new Error("Capture PDF bytes changed.");
      abort.signal.throwIfAborted();
      workerHandle = options.createWorker();
      loading = options.pdfjs.getDocument(capturePdfDocumentOptions(data, workerHandle.worker, options.assets));
      const pdf = await loading.promise;
      abort.signal.throwIfAborted();
      if (pdf.numPages !== 1) throw new Error("Capture PDF must be one page.");
      const page = await pdf.getPage(1);
      abort.signal.throwIfAborted();
      const natural = page.getViewport({ scale: 1 });
      if (page.rotate !== 0 || page.userUnit !== 1 || !near(natural.width, pdfInfo.pageBox.width) ||
          !near(natural.height, pdfInfo.pageBox.height)) throw new Error("Capture PDF geometry changed.");
      const viewport = page.getViewport({ scale: options.page.width / natural.width });
      layer.style.setProperty("--total-scale-factor", String(viewport.scale * viewport.userUnit));
      textLayer = new options.pdfjs.TextLayer({ container: layer, viewport,
        textContentSource: page.streamTextContent({ disableNormalization: true }) });
      // PDF.js measures text with layout; keep the layer in layout while
      // rendering, but non-interactive and invisible until it is ready.
      layer.dataset.loading = "true";
      layer.hidden = false;
      await textLayer.render();
      abort.signal.throwIfAborted();
      delete layer.dataset.loading;
      if (safeText(layer.textContent)) {
        const end = doc.createElement("div");
        end.className = "endOfContent";
        layer.append(end);
        notify("ready");
      }
      else { layer.replaceChildren(); notify("image-or-unmapped"); await release(); }
    } catch {
      if (!disposed) { layer.replaceChildren(); notify("unavailable"); await release(); }
    } finally { if (!disposed) sync(); }
  })();
  return { ready, getStatus: () => status,
    setEnabled(value) { if (!disposed) { enabled = !!value; if (!enabled) { if (strict && press) cancelDrag(); else { stopDrag(); clear(); } } sync(); } },
    dispose() {
      if (disposed) return;
      disposed = true; abort.abort(); clear(); doc.removeEventListener("selectionchange", selected);
      layer.removeEventListener("pointerdown", startDrag);
      doc.removeEventListener("pointerup", finishDrag);
      doc.removeEventListener("pointercancel", cancelDrag);
      doc.defaultView.removeEventListener("blur", cancelDrag);
      if (strict) { doc.removeEventListener("keydown", escape); doc.removeEventListener("pointermove", moveDrag); }
      layer.remove(); void release();
    } };
}
