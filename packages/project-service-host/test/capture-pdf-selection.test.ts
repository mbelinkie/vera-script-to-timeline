import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { pdfPageManifestDigest, verifyPdfPagePin, type PdfPagePinV1, type PdfPageRepresentationManifestV1 } from "@vera/contracts/pdf-page-representation";
import { capturePdfDocumentOptions, capturePdfSelection, mountCapturePdfTextLayer, readCapturePdfSelection, registeredCapturePdf,
  type CapturePdfDocumentOptions, type CapturePdfViewport, type CapturePdfWorker, type ClientBounds, type RegisteredCapturePage } from "../browser/next/capture-pdf-selection.js";

const digest = (bytes: Uint8Array) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const bytes = new TextEncoder().encode("%PDF-1.7\nsynthetic byte-port fixture\n%%EOF");
const sha = digest(bytes);
const map = (scale: number) => ({ scaleX: scale, scaleY: scale, translateX: 0, translateY: 0 });
const page: RegisteredCapturePage = Object.freeze({ width: 1280, height: 720, rasterWidth: 1920, rasterHeight: 1080,
  rasterArtifactId: id(4), rasterDigest: sha });
const manifest = {
  schema: "vera.pdf-page-representation-manifest.v1", sourceDigest: sha, projectId: id(1), captureId: id(2), revisionId: id(3),
  raster: { width: page.rasterWidth, height: page.rasterHeight, artifactId: page.rasterArtifactId, digest: sha, byteLength: 20 },
  profile: { id: id(5), version: 1, digest: sha }, logicalRegion: { x: 0, y: 0, width: page.width, height: page.height },
  viewport: { width: page.width, height: page.height }, scrollOrigin: { x: 0, y: 0 }, deviceScaleFactor: 1.5, outcome: "pdf",
  pdf: { version: 1, mimeType: "application/pdf", artifactId: id(6), digest: sha, byteLength: bytes.byteLength,
    pageIndex: 1, rotation: 0, userUnit: 1, pageBox: { x: 0, y: 0, width: 960, height: 540 },
    logicalToPdf: map(.75), logicalToRaster: map(1.5), playerRect: { x: 16, y: 20, width: 640, height: 360 } },
} as const satisfies PdfPageRepresentationManifestV1;
const pin: PdfPagePinV1 = { projectId: manifest.projectId, captureId: manifest.captureId, revisionId: manifest.revisionId,
  rasterArtifactId: page.rasterArtifactId, rasterDigest: sha, manifestDigest: pdfPageManifestDigest(manifest), pdfArtifactId: manifest.pdf.artifactId, pdfDigest: sha };

describe("registered capture PDF selection geometry", () => {
  it.each([{ width: 1280, height: 800, scale: .75 }, { width: 1024, height: 768, scale: .55 }, { width: 1024, height: 768, scale: 4 }])(
    "retains exact multiline multilingual text and logical line boxes at $width x $height, scale $scale", ({ width, height, scale }) => {
      const rect = (x: number, y: number, w: number, h: number): ClientBounds => ({ left: width / 10 + x * scale,
        top: height / 10 + y * scale, right: width / 10 + (x + w) * scale, bottom: height / 10 + (y + h) * scale });
      const text = "  Café 日本語\nالعربية שלום  ";
      const result = capturePdfSelection(text, rect(0, 0, page.width, page.height),
        [rect(130, 100, 40, 18), rect(80, 100, 45, 18), rect(80, 124, 96, 18)], page);
      expect(result?.text).toBe(text);
      expect(result?.rectangles).toHaveLength(2);
      for (const [index, expected] of [{ x: 80, y: 100, width: 90, height: 18 }, { x: 80, y: 124, width: 96, height: 18 }].entries()) {
        const actual = result!.rectangles[index]!;
        expect(actual.x).toBeCloseTo(expected.x, 9); expect(actual.y).toBeCloseTo(expected.y, 9);
        expect(actual.width).toBeCloseTo(expected.width, 9); expect(actual.height).toBeCloseTo(expected.height, 9);
      }
      // Selection emits no mutation, word timing, or replacement of existing anchors.
      expect(Object.keys(result!).sort()).toEqual(["rectangles", "text"]);
      expect(manifest.pdf.playerRect).toEqual({ x: 16, y: 20, width: 640, height: 360 });
    });

  it("does not bridge columns or accept unusable Unicode, missing, clipped, nonfinite or distorted mapping", () => {
    const bounds = { left: 0, top: 0, right: page.width, bottom: page.height };
    const a = { left: 20, top: 50, right: 80, bottom: 70 };
    const b = { left: 220, top: 50, right: 280, bottom: 70 };
    expect(capturePdfSelection("two columns", bounds, [a, b], page)?.rectangles).toHaveLength(2);
    for (const text of ["", "  ", "unmapped \uFFFD", "private \uE000", "unpaired \uD800"]) expect(capturePdfSelection(text, bounds, [a], page)).toBeNull();
    expect(capturePdfSelection("text", bounds, [], page)).toBeNull();
    expect(capturePdfSelection("text", bounds, [{ ...a, left: -3 }], page)).toBeNull();
    expect(capturePdfSelection("text", bounds, [a, { ...b, right: NaN }], page)).toBeNull();
    expect(capturePdfSelection("text", { ...bounds, right: 800 }, [a], page)).toBeNull();
    expect(capturePdfSelection("text", bounds, Array.from({ length: 201 }, () => a), page)).toBeNull();
  });

  type Box = [x: number, y: number, width: number, height: number];
  const linesOf = (...boxes: Box[]) => capturePdfSelection("text", { left: 0, top: 0, right: page.width, bottom: page.height },
    boxes.map(([x, y, w, h]) => ({ left: x, top: y, right: x + w, bottom: y + h })), page)
    ?.rectangles.map(({ x, y, width, height }): Box => [x, y, width, height]);

  it.each<[name: string, boxes: Box[], lines: Box[]]>([
    ["tightly set lines that share an edge", [[200, 100, 200, 20], [80, 117, 120, 20]], [[200, 100, 200, 20], [80, 117, 120, 20]]],
    ["a smaller line from the headline it is tucked under", [[80, 100, 200, 30], [80, 121, 180, 18]], [[80, 100, 200, 30], [80, 121, 180, 18]]],
    ["a drop cap from the lines beside it", [[80, 100, 60, 81], [142, 104, 300, 20], [142, 131, 300, 20], [142, 158, 300, 20]],
      [[80, 100, 60, 81], [142, 104, 300, 20], [142, 131, 300, 20], [142, 158, 300, 20]]],
    ["a small initial from the second line beside it", [[80, 100, 24, 36], [106, 128, 300, 20]], [[80, 100, 24, 36], [106, 128, 300, 20]]],
    ["a headline from a label across a narrow gutter", [[80, 100, 200, 20], [296, 93, 60, 12]], [[296, 93, 60, 12], [80, 100, 200, 20]]],
    ["small text across a gutter", [[80, 100, 200, 20], [310, 93, 90, 12]], [[310, 93, 90, 12], [80, 100, 200, 20]]],
  ])("keeps %s apart", (_name, boxes, lines) => {
    expect(linesOf(...boxes)).toEqual(lines);
  });

  it("consumes the exact verified PDF port manifest and refuses a different registered PNG, revision, geometry or byte length", () => {
    expect(verifyPdfPagePin(manifest, pin, bytes)).toEqual(manifest.pdf);
    expect(registeredCapturePdf(manifest, pin, page, bytes)).toEqual(manifest.pdf);
    expect(registeredCapturePdf(manifest, { ...pin, revisionId: id(9) }, page, bytes)).toBeNull();
    expect(registeredCapturePdf(manifest, pin, { ...page, rasterDigest: "sha256:" + "0".repeat(64) }, bytes)).toBeNull();
    expect(registeredCapturePdf(manifest, pin, { ...page, width: page.width + 1 }, bytes)).toBeNull();
    expect(registeredCapturePdf({ ...manifest, pdf: { ...manifest.pdf, logicalToPdf: { ...map(.75), translateX: 1 } } }, pin, page, bytes)).toBeNull();
    expect(registeredCapturePdf(manifest, pin, page, bytes.subarray(1))).toBeNull();
    expect(registeredCapturePdf(null, pin, page, bytes)).toBeNull();
  });
});

// DOM Range contract fixture: element boxes would be larger than the glyph
// fragments. Reverse anchor/focus does not reverse Selection.toString().
it("reads only selected text fragments and rejects cross-layer selections", () => {
  const first = { textContent: "abc" }, last = { textContent: "日本語" }, outside = { textContent: "outside" };
  const nodes = [first, last];
  const bounds = { left: 0, top: 0, right: 1280, bottom: 720 };
  const current = { isCollapsed: false, rangeCount: 1, anchorNode: last, focusNode: first,
    toString: () => "bc日本", getRangeAt: () => ({ startContainer: first, startOffset: 1, endContainer: last, endOffset: 2,
      intersectsNode: (node: unknown) => nodes.includes(node as typeof first), getClientRects: () => [bounds] }) };
  let start: number, end: number, selectedNode: typeof first;
  const doc = { getSelection: () => current, createTreeWalker: () => { let index = 0; return { nextNode: () => nodes[index++] }; },
    createRange: () => ({ setStart: (node: typeof first, offset: number) => { selectedNode = node; start = offset; },
      setEnd: (_node: typeof first, offset: number) => { end = offset; }, getClientRects: () => [{ left: 100 + start * 10,
        top: selectedNode === first ? 50 : 75, right: 100 + end * 10, bottom: selectedNode === first ? 66 : 91 }] }) };
  const layer = { ownerDocument: doc, contains: (node: unknown) => nodes.includes(node as typeof first) } as unknown as HTMLElement;
  const wrapper = { getBoundingClientRect: () => bounds } as unknown as HTMLElement;
  expect(readCapturePdfSelection(wrapper, layer, page)).toEqual({ text: "bc日本", rectangles: [
    { x: 110, y: 50, width: 20, height: 16 }, { x: 100, y: 75, width: 20, height: 16 },
  ] });
  current.focusNode = outside;
  expect(readCapturePdfSelection(wrapper, layer, page)).toBeNull();
});

function viewer(text: string, suppliedPin: PdfPagePinV1 | undefined = pin) {
  const layer = { className: "", hidden: true, dataset: {} as Record<string, string>, textContent: "",
    style: { setProperty: vi.fn() }, replaceChildren: vi.fn(), contains: vi.fn(() => false), remove: vi.fn(), ownerDocument: {},
    append: vi.fn(), classList: { add: vi.fn(), remove: vi.fn() }, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  const end = { className: "" };
  const doc = { createElement: vi.fn().mockReturnValueOnce(layer).mockReturnValue(end), getSelection: vi.fn(() => null), defaultView: { crypto: globalThis.crypto, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    addEventListener: vi.fn(), removeEventListener: vi.fn() };
  layer.ownerDocument = doc;
  const root = { ownerDocument: doc, append: vi.fn() } as unknown as HTMLElement;
  const worker = { destroy: vi.fn(() => {}) };
  const destroy = vi.fn(() => Promise.resolve());
  const getViewport = vi.fn(({ scale }: { scale: number }): CapturePdfViewport => ({ width: 960 * scale, height: 540 * scale, scale, userUnit: 1 }));
  const streamTextContent = vi.fn(() => ({}));
  const getPage = vi.fn(() => Promise.resolve({ rotate: 0, userUnit: 1, getViewport, streamTextContent }));
  const getDocument = vi.fn((options: CapturePdfDocumentOptions<CapturePdfWorker>) => {
    void options;
    return { promise: Promise.resolve({ numPages: 1, getPage }), destroy };
  });
  const cancel = vi.fn();
  class TextLayer {
    constructor(readonly input: { container: HTMLElement; viewport: CapturePdfViewport; textContentSource: object }) {}
    render() { this.input.container.textContent = text; return Promise.resolve(); }
    cancel() { cancel(); }
  }
  const readPinned = vi.fn((requested: PdfPagePinV1, signal: AbortSignal) => {
    signal.throwIfAborted(); verifyPdfPagePin(manifest, requested, bytes); return Promise.resolve({ manifest, bytes });
  });
  const createWorker = vi.fn(() => ({ worker, dispose: () => { worker.destroy(); } }));
  const options = { ...(suppliedPin && { pin: suppliedPin }), page, readPinned, createWorker, pdfjs: { getDocument, TextLayer } };
  return { root, doc, layer, worker, destroy, getDocument, getPage, getViewport, streamTextContent, readPinned, createWorker, options };
}

describe("capture PDF viewer port contract", () => {
  it("reads a pinned byte response, creates text only using an isolated worker, and disables interaction for manual mode", async () => {
    const f = viewer("Café 日本語 العربية");
    const controller = mountCapturePdfTextLayer(f.root, f.options);
    await controller.ready;
    expect(f.readPinned).toHaveBeenCalledWith(pin, expect.any(AbortSignal));
    expect(f.getDocument).toHaveBeenCalledTimes(1);
    const opts = f.getDocument.mock.calls[0]![0];
    expect(opts.data).toEqual(bytes); expect(opts.data).not.toBe(bytes);
    expect(opts.worker).toBe(f.worker);
    expect(opts.useWorkerFetch).toBe(false); expect(opts.isEvalSupported).toBe(false);
    expect(opts.useSystemFonts).toBe(false); expect(opts.disableWorkerRendering).toBe(true);
    expect(opts).not.toHaveProperty("url"); expect(opts).not.toHaveProperty("cMapUrl");
    expect(f.getPage).toHaveBeenCalledWith(1); expect(f.getViewport).toHaveBeenLastCalledWith({ scale: 4 / 3 });
    expect(f.streamTextContent).toHaveBeenCalledWith({ disableNormalization: true });
    expect(f.doc.createElement).toHaveBeenCalledTimes(2);
    expect(f.layer.append).toHaveBeenCalledExactlyOnceWith({ className: "endOfContent" });
    expect(controller.getStatus()).toBe("ready"); expect(f.layer.hidden).toBe(true);
    controller.setEnabled(true); expect(f.layer.hidden).toBe(false);
    controller.setEnabled(false); expect(f.layer.hidden).toBe(true);
    controller.dispose(); await vi.waitFor(() => expect(f.worker.destroy).toHaveBeenCalledTimes(1));
    expect(f.destroy).toHaveBeenCalledTimes(1); expect(f.layer.remove).toHaveBeenCalledTimes(1);
    expect(f.doc.removeEventListener).toHaveBeenCalledWith("selectionchange", expect.any(Function));
    expect(f.doc.removeEventListener).toHaveBeenCalledWith("pointerup", expect.any(Function));
    expect(f.doc.removeEventListener).toHaveBeenCalledWith("pointercancel", expect.any(Function));
    expect(f.doc.defaultView.removeEventListener).toHaveBeenCalledWith("blur", expect.any(Function));
    expect(f.layer.removeEventListener).toHaveBeenCalledWith("pointerdown", expect.any(Function));
  });

  it("allows only packaged renderer assets, never a URL fallback", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      const data = new Uint8Array([4, 2]), worker = { destroy() {} };
      const options = capturePdfDocumentOptions(bytes, worker, new Map([["font.pfb", () => Promise.resolve(data)]]));
      const factory = new options.BinaryDataFactory();
      expect(await factory.fetch({ filename: "font.pfb" })).toBe(data);
      await expect(factory.fetch({ filename: "https://example.invalid/font" })).rejects.toThrow("not bundled");
      await expect(factory.fetch({ filename: "../font.pfb" })).rejects.toThrow("not bundled");
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });

  it.each(["", "\uFFFD"]) ("keeps image/manual fallback available for absent or unmapped glyphs: %j", async text => {
    const f = viewer(text);
    const controller = mountCapturePdfTextLayer(f.root, f.options);
    await controller.ready; controller.setEnabled(true);
    expect(controller.getStatus()).toBe("image-or-unmapped"); expect(f.layer.hidden).toBe(true);
    expect(f.worker.destroy).toHaveBeenCalledTimes(1); controller.dispose();
  });

  it("does not start a worker on missing pin, read refusal or changed bytes", async () => {
    const missing = viewer("unused");
    const { pin: omittedPin, ...withoutPin } = missing.options;
    expect(omittedPin).toBe(pin);
    const a = mountCapturePdfTextLayer(missing.root, withoutPin);
    await a.ready; expect(a.getStatus()).toBe("unavailable"); expect(missing.readPinned).not.toHaveBeenCalled(); a.dispose();
    const refused = viewer("unused"); refused.readPinned.mockRejectedValueOnce(new Error("refused"));
    const b = mountCapturePdfTextLayer(refused.root, refused.options);
    await b.ready; expect(b.getStatus()).toBe("unavailable"); expect(refused.createWorker).not.toHaveBeenCalled(); b.dispose();
    const tampered = viewer("unused"); const changed = new Uint8Array(bytes); changed[0] = changed[0]! ^ 1;
    tampered.readPinned.mockResolvedValueOnce({ manifest, bytes: changed });
    const c = mountCapturePdfTextLayer(tampered.root, tampered.options);
    await c.ready; expect(c.getStatus()).toBe("unavailable"); expect(tampered.createWorker).not.toHaveBeenCalled(); c.dispose();
  });

  it("cancels stale reads on disposal before rendering any glyphs", async () => {
    const f = viewer("stale");
    let resolve!: (value: { manifest: typeof manifest; bytes: typeof bytes }) => void;
    f.readPinned.mockReturnValueOnce(new Promise(r => { resolve = r; }));
    const controller = mountCapturePdfTextLayer(f.root, f.options);
    controller.dispose(); resolve({ manifest, bytes }); await controller.ready;
    expect(f.readPinned.mock.calls[0]![1].aborted).toBe(true);
    expect(f.createWorker).not.toHaveBeenCalled(); expect(f.layer.remove).toHaveBeenCalledTimes(1);
  });
});

// A small Range/Selection fixture with actual per-character bounds. This
// exercises event ownership without a browser comparison or PDF renderer.
function gestureViewer() {
  const f = viewer("one two");
  const node = { nodeType: 3, data: "one two", textContent: "one two", length: 7 };
  const box = { x: 20, y: 40, left: 20, right: 90, top: 40, bottom: 50, width: 70, height: 10 };
  const bounds = { left: 0, right: page.width, top: 0, bottom: page.height };
  const span = { textContent: node.data, firstChild: node, getBoundingClientRect: () => box, ownerDocument: f.doc };
  let from = 0, to = 0, anchor: unknown = null, focus: unknown = null;
  const selection = {
    get anchorNode() { return anchor; }, get focusNode() { return focus; },
    get anchorOffset() { return from; }, get focusOffset() { return to; },
    get rangeCount() { return anchor ? 1 : 0; }, get isCollapsed() { return from === to; },
    toString: () => node.data.slice(Math.min(from, to), Math.max(from, to)),
    getRangeAt: () => ({ startContainer: node, endContainer: node, startOffset: Math.min(from, to),
      endOffset: Math.max(from, to), intersectsNode: (n: unknown) => n === node }),
    setBaseAndExtent: (a: unknown, x: number, b: unknown, y: number) => { anchor = a; focus = b; from = x; to = y; },
    removeAllRanges: () => { anchor = focus = null; from = to = 0; },
  };
  Object.assign(f.layer, { querySelectorAll: () => [span], getBoundingClientRect: () => bounds,
    contains: (n: unknown) => n === node });
  Object.assign(f.root, { getBoundingClientRect: () => bounds });
  Object.assign(f.doc, { getSelection: () => selection,
    createTreeWalker: () => { let pending = true; return { nextNode: () => { if (!pending) return null; pending = false; return node; } }; },
    createRange: () => { let start = 0, end = 0; return {
      setStart: (_n: unknown, n: number) => { start = n; }, setEnd: (_n: unknown, n: number) => { end = n; },
      collapse: () => { end = start; }, getBoundingClientRect: () => ({ x: 20 + start * 10, y: 40, height: 10 }),
      getClientRects: () => [{ left: 20 + start * 10, right: 20 + end * 10, top: 40, bottom: 50 }],
    }; } });
  const invoke = (mock: typeof f.doc.addEventListener, type: string, event: object) => {
    const entries = mock.mock.calls as unknown as [string, (event: object) => void][];
    entries.find(([name]) => name === type)?.[1](event);
  };
  const pointer = (x: number, pointerId = 1) => ({ clientX: x, clientY: 45, pointerId, button: 0,
    shiftKey: false, isPrimary: true, preventDefault: vi.fn() });
  return { ...f, node, selection, pointer,
    down: (event: object) => invoke(f.layer.addEventListener, "pointerdown", event),
    up: (event: object) => invoke(f.doc.addEventListener, "pointerup", event),
    move: (event: object) => invoke(f.doc.addEventListener, "pointermove", event),
    change: () => invoke(f.doc.addEventListener, "selectionchange", {}),
    cancel: (event: object) => invoke(f.doc.addEventListener, "pointercancel", event),
    key: (key: string) => invoke(f.doc.addEventListener, "keydown", { key }),
    blur: () => invoke(f.doc.defaultView.addEventListener, "blur", {}),
  };
}

it("strict text mode requires an actual word, emits one word on click and only one terminal result", async () => {
  const f = gestureViewer(), onTerminal = vi.fn(), preview = vi.fn();
  const layer = mountCapturePdfTextLayer(f.root, { ...f.options, strictStart: true, onTerminal }, preview);
  await layer.ready; layer.setEnabled(true);
  const off = f.pointer(55); // whitespace within the span
  f.down(off); expect(off.preventDefault).toHaveBeenCalled();
  f.selection.setBaseAndExtent(f.node, 0, f.node, 7); f.change(); f.up(f.pointer(75));
  expect(onTerminal).not.toHaveBeenCalled(); expect(preview).not.toHaveBeenCalled();
  f.down(f.pointer(35)); f.up(f.pointer(35, 2));
  expect(onTerminal).not.toHaveBeenCalled();
  f.up(f.pointer(35)); f.up(f.pointer(35)); f.change();
  expect(onTerminal).toHaveBeenCalledExactlyOnceWith({ text: "one", rectangles: [{ x: 20, y: 40, width: 30, height: 10 }] });
  expect(f.selection.rangeCount).toBe(0);
  onTerminal.mockClear();
  f.down(f.pointer(85)); f.selection.setBaseAndExtent(f.node, 7, f.node, 0); f.change();
  expect(preview).toHaveBeenLastCalledWith({ text: "one two", rectangles: [{ x: 20, y: 40, width: 70, height: 10 }] });
  expect(onTerminal).not.toHaveBeenCalled();
  f.up(f.pointer(25));
  expect(onTerminal).toHaveBeenCalledExactlyOnceWith({ text: "one two", rectangles: [{ x: 20, y: 40, width: 70, height: 10 }] });
  layer.dispose();
});

it("strict cancellation, disable, and a range starting on another word never emit a terminal selection", async () => {
  const f = gestureViewer(), onTerminal = vi.fn();
  const layer = mountCapturePdfTextLayer(f.root, { ...f.options, strictStart: true, onTerminal });
  await layer.ready; layer.setEnabled(true);
  for (const cancel of [() => f.key("Escape"), () => f.cancel(f.pointer(25)), () => f.blur(),
    () => { layer.setEnabled(false); layer.setEnabled(true); }]) {
    f.down(f.pointer(25)); f.selection.setBaseAndExtent(f.node, 0, f.node, 7);
    cancel(); f.up(f.pointer(85)); expect(onTerminal).not.toHaveBeenCalled();
  }
  f.down(f.pointer(25)); f.selection.setBaseAndExtent(f.node, 4, f.node, 7); f.up(f.pointer(85));
  expect(onTerminal).not.toHaveBeenCalled();
  f.down(f.pointer(25)); f.up(f.pointer(85)); expect(onTerminal).not.toHaveBeenCalled();
  f.down(f.pointer(25)); f.move(f.pointer(85)); f.up(f.pointer(25)); expect(onTerminal).not.toHaveBeenCalled();
  layer.dispose();
});

it("default quote mode still accepts near-line starts and live range updates without strict commits", async () => {
  const f = gestureViewer(), onTerminal = vi.fn(), preview = vi.fn();
  const layer = mountCapturePdfTextLayer(f.root, { ...f.options, onTerminal }, preview);
  await layer.ready; layer.setEnabled(true);
  const off = f.pointer(10); f.down(off); expect(off.preventDefault).not.toHaveBeenCalled();
  f.selection.setBaseAndExtent(f.node, 0, f.node, 7); f.change();
  expect(preview).toHaveBeenLastCalledWith({ text: "one two", rectangles: [{ x: 20, y: 40, width: 70, height: 10 }] });
  f.up(f.pointer(85)); expect(onTerminal).not.toHaveBeenCalled();
  layer.dispose();
});
