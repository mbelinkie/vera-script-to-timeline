// Shared capture-viewer selection. The registered PNG stays the displayed
// observation; this layer contributes text and logical page geometry only.
// The caller owns authorization, the bundled PDF.js runtime and saving edits.
const finite = (...values) => values.every(Number.isFinite);
const near = (a, b) => finite(a, b) && Math.abs(a - b) <= 1e-7;
const safeText = text => typeof text === "string" && text.length <= 100_000 &&
  !!text.trim() && !/[\u0000\uFFFD\p{Co}\p{Cs}]/u.test(text);
const validBounds = b => b && finite(b.left, b.top, b.right, b.bottom) &&
  b.right > b.left && b.bottom > b.top;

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
    const line = lines.find(other => {
      const overlap = Math.min(box.y + box.height, other.y + other.height) - Math.max(box.y, other.y);
      const gap = Math.max(box.x - other.x - other.width, other.x - box.x - box.width, 0);
      return overlap >= .65 * Math.min(box.height, other.height) && gap <= Math.max(box.height, other.height);
    });
    if (!line) { lines.push({ ...box }); continue; }
    const right = Math.max(line.x + line.width, box.x + box.width);
    const bottom = Math.max(line.y + line.height, box.y + box.height);
    line.x = Math.min(line.x, box.x); line.y = Math.min(line.y, box.y);
    line.width = right - line.x; line.height = bottom - line.y;
  }
  return { text, rectangles: lines.sort((a, b) => a.y - b.y || a.x - b.x) };
}

/** Both endpoints must be inside this exact layer. Retain DOM selection
 * order (including bidi text); measure only selected text-node fragments. */
export function readCapturePdfSelection(pageElement, layer, page) {
  const doc = layer.ownerDocument;
  const selection = doc.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1 ||
      !selection.anchorNode || !selection.focusNode ||
      !layer.contains(selection.anchorNode) || !layer.contains(selection.focusNode)) return null;
  const range = selection.getRangeAt(0);
  const walker = doc.createTreeWalker(layer, 4 /* SHOW_TEXT */);
  const fragment = doc.createRange();
  const rects = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.textContent.length;
    if (end <= start) continue;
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
  pageElement.append(layer);
  const abort = new AbortController();
  let loading, textLayer, workerHandle, status = "loading", enabled = false, disposed = false, released = false;
  const notify = value => { if (!disposed) { status = value; options.onStatus?.(value); } };
  const clear = () => {
    const selection = doc.getSelection();
    if (selection?.anchorNode && layer.contains(selection.anchorNode)) selection.removeAllRanges();
  };
  const sync = () => { layer.hidden = status === "loading" ? !textLayer : status !== "ready" || !enabled; };
  const selected = () => {
    if (enabled && status === "ready" && !disposed) onSelection(readCapturePdfSelection(pageElement, layer, options.page));
  };
  // PDF.js TextLayerBuilder normally provides an unselectable backing element
  // while dragging, so Chromium resolves margin hits to the nearby text
  // rather than jumping to another absolutely positioned text node.
  let dragging = false;
  const startDrag = event => {
    if (enabled && status === "ready" && event.button === 0) {
      dragging = true;
      layer.classList.add("selecting");
    }
  };
  const stopDrag = () => { dragging = false; layer.classList.remove("selecting"); };
  const finishDrag = event => {
    if (!dragging) return;
    stopDrag();
    const selection = doc.getSelection();
    if (!selection?.anchorNode || selection.isCollapsed || !layer.contains(selection.anchorNode)) return;
    const { clientX: x, clientY: y } = event;
    const bounds = layer.getBoundingClientRect();
    if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) { clear(); return; }
    // Chromium can stop a selection at a stale caret when the drag leaves
    // the glyph boxes. Resolve horizontal margins on the actual text row;
    // a blank row has no trustworthy endpoint and must not quote other text.
    let nearest, distance = Infinity;
    for (const span of layer.querySelectorAll("span:not(.markedContent)")) {
      if (!span.textContent) continue;
      const rect = span.getBoundingClientRect();
      if (y < rect.top || y > rect.bottom || !validBounds(rect)) continue;
      if (x >= rect.left && x <= rect.right) return;
      const gap = Math.min(Math.abs(x - rect.left), Math.abs(x - rect.right));
      if (gap < distance) { nearest = { span, rect }; distance = gap; }
    }
    if (!nearest) { clear(); return; }
    const { span, rect } = nearest;
    const inset = Math.min(.25, rect.width / 2);
    const caretX = x < rect.left ? rect.left + inset : rect.right - inset;
    const caretY = (rect.top + rect.bottom) / 2;
    const caret = doc.caretPositionFromPoint?.(caretX, caretY);
    const legacy = caret ? null : doc.caretRangeFromPoint?.(caretX, caretY);
    const node = caret?.offsetNode ?? legacy?.startContainer;
    const offset = caret?.offset ?? legacy?.startOffset;
    if (!node || !span.contains(node) || !Number.isInteger(offset)) { clear(); return; }
    selection.extend(node, offset);
  };
  layer.addEventListener("pointerdown", startDrag);
  doc.addEventListener("pointerup", finishDrag);
  doc.addEventListener("pointercancel", stopDrag);
  doc.defaultView.addEventListener("blur", stopDrag);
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
    setEnabled(value) { if (!disposed) { enabled = !!value; if (!enabled) { stopDrag(); clear(); } sync(); } },
    dispose() {
      if (disposed) return;
      disposed = true; abort.abort(); clear(); doc.removeEventListener("selectionchange", selected);
      layer.removeEventListener("pointerdown", startDrag);
      doc.removeEventListener("pointerup", finishDrag);
      doc.removeEventListener("pointercancel", stopDrag);
      doc.defaultView.removeEventListener("blur", stopDrag);
      layer.remove(); void release();
    } };
}
