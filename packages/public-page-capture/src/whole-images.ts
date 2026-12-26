import type { CDPSession, Page } from "playwright";

/*
 * Chromium puts a whole image in the PDF even when the page crops or covers
 * part of it, whichever element or CSS property paints it. One rule therefore
 * applies to every painted image: its whole area must be proven to lie inside
 * every clip, with nothing painted over it. Anything this file cannot place
 * exactly is unproven, so the page keeps only its PNG.
 */

/** These paint an image in pieces, through a mask or at a place not reported. */
const UNPLACED_IMAGE_STYLES = [
  "border-image-source", "mask-image", "-webkit-mask-box-image-source", "-webkit-box-reflect", "content",
] as const;
const STYLES = [
  ...UNPLACED_IMAGE_STYLES, "list-style-image", "display", "visibility", "opacity", "filter", "mix-blend-mode",
  "transform", "rotate", "scale", "offset-path", "zoom", "clip", "clip-path", "contain", "content-visibility",
  "overflow-x", "overflow-y", "column-count", "column-width", "border-collapse",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border-top-left-radius", "border-top-right-radius", "border-bottom-left-radius", "border-bottom-right-radius",
  "box-shadow", "text-shadow", "outline-style", "outline-width", "outline-offset", "border-image-outset",
  "background-image", "background-size", "background-position", "background-repeat", "background-origin",
  "background-clip", "background-attachment", "background-blend-mode",
  "object-fit", "object-position", "object-view-box",
] as const;
type StyleName = typeof STYLES[number];

type Snapshot = Readonly<{
  strings: readonly string[];
  documents: readonly Readonly<{
    nodes: Readonly<{ nodeName: readonly number[]; parentIndex: readonly number[];
      attributes: readonly (readonly number[])[];
      currentSourceURL: Readonly<{ index: readonly number[]; value: readonly number[] }> }>;
    layout: Readonly<{ nodeIndex: readonly number[]; styles: readonly (readonly number[])[];
      bounds: readonly (readonly number[])[]; paintOrders?: readonly number[] }>;
  }>[];
}>;
type Box = Readonly<{ left: number; top: number; right: number; bottom: number }>;
type Size = Readonly<{ width: number; height: number }>;
type Painted = Readonly<{ node: number; name: string; box: Box; order: number; style: (name: StyleName) => string }>;

/** Subpixel layout rounding, in CSS pixels. */
const ROUNDING = 0.5;
const inside = (inner: Box, outer: Box) => inner.left >= outer.left - ROUNDING && inner.top >= outer.top - ROUNDING &&
  inner.right <= outer.right + ROUNDING && inner.bottom <= outer.bottom + ROUNDING;
const touches = (a: Box, b: Box, reach: number) =>
  Math.min(a.right, b.right + reach) - Math.max(a.left, b.left - reach) > ROUNDING &&
  Math.min(a.bottom, b.bottom + reach) - Math.max(a.top, b.top - reach) > ROUNDING;
const hasArea = (box: Box) => box.right > box.left && box.bottom > box.top;
const paintsImage = (value: string) => /(?:url|image-set|cross-fade|element|image|paint)\(/iu.test(value);

function inset(painted: Painted, edges: readonly ("border" | "padding")[]): Box {
  const edge = (side: "top" | "right" | "bottom" | "left") => edges.reduce((sum, kind) =>
    sum + parseFloat(painted.style(kind === "border" ? `border-${side}-width` : `padding-${side}`)), 0);
  const { left, top, right, bottom } = painted.box;
  return { left: left + edge("left"), top: top + edge("top"), right: right - edge("right"), bottom: bottom - edge("bottom") };
}

/** Whether a box's round corners leave the area alone. */
function clearOfCorners(area: Box, painted: Painted): boolean {
  const { box } = painted;
  const longest = Math.max(box.right - box.left, box.bottom - box.top);
  const radius = Math.max(...(["top-left", "top-right", "bottom-left", "bottom-right"] as const).flatMap(corner =>
    painted.style(`border-${corner}-radius`).split(" ").map(value =>
      /^[\d.]+px$/u.test(value) ? parseFloat(value) : /^[\d.]+%$/u.test(value) ? parseFloat(value) / 100 * longest : Infinity)));
  return radius === 0 || area.left >= box.left + radius && area.right <= box.right - radius ||
    area.top >= box.top + radius && area.bottom <= box.bottom - radius;
}

/** How far shadows, outlines and filters may paint outside a box. */
function reach(painted: Painted): number {
  const { style } = painted;
  if (!/^0(?:px)?$/u.test(style("border-image-outset"))) return Infinity;
  const pixels = [style("box-shadow"), style("text-shadow"), style("filter"),
    ...style("outline-style") === "none" ? [] : [style("outline-width"), style("outline-offset")]].join(" ");
  return [...pixels.matchAll(/([\d.]+)px/gu)].reduce((sum, [, value]) => sum + Number(value), 0);
}

/** A length or percentage in one dimension. Anything else is not placed. */
function length(value: string | undefined, whole: number): number {
  const match = /^(-?[\d.]+)(px|%)$/u.exec(value ?? "");
  return match ? Number(match[1]) * (match[2] === "%" ? whole / 100 : 1) : NaN;
}

function backgroundUrl(painted: Painted): string | null {
  return /^url\("((?:[^"\\]|\\.)*)"\)/u.exec(painted.style("background-image"))?.[1]?.replace(/\\(["\\])/gu, "$1") ?? null;
}

/** Where one whole copy of the top background layer is drawn, or null when that
 * cannot be told, or when less than one copy fits. */
function backgroundArea(painted: Painted, natural: Size | undefined): Box | null {
  const { name, style } = painted;
  const layers = style("background-image").replace(/"(?:[^"\\]|\\.)*"/gu, "");
  const first = (property: StyleName) => style(property).split(",")[0]!.trim();
  // An image in a lower layer may be under the ones above it. The page's own
  // background moves to the canvas, and a replaced element paints over its own.
  if (!backgroundUrl(painted) || paintsImage(layers.replace(/^url\(\)/u, "")) ||
      ["HTML", "BODY", "FIELDSET", "IMG", "INPUT", "TEXTAREA", "SELECT", "METER", "PROGRESS", "svg"].includes(name) ||
      style("display") === "inline" || style("display") === "contents" ||
      style("display").startsWith("table") && style("border-collapse") === "collapse" ||
      first("background-attachment") !== "scroll" || /round|space/u.test(style("background-repeat")) ||
      /[^, ]/u.test(style("background-blend-mode").replaceAll("normal", "")) || style("box-shadow").includes("inset") ||
      style("outline-style") !== "none" && parseFloat(style("outline-offset")) < 0) return null;
  const boxes: Record<string, Box> = {
    "border-box": painted.box, "padding-box": inset(painted, ["border"]), "content-box": inset(painted, ["border", "padding"]),
  };
  const origin = boxes[first("background-origin")];
  // The border is painted over the background, so it never counts as shown.
  const shown = boxes[first("background-clip") === "border-box" ? "padding-box" : first("background-clip")];
  if (!origin || !shown) return null;
  const across = origin.right - origin.left, down = origin.bottom - origin.top;
  const [sizeX = "auto", sizeY = "auto"] = first("background-size").split(" ");
  let width = length(sizeX, across), height = length(sizeY, down);
  if (Number.isNaN(width) || Number.isNaN(height)) {
    if (!natural) return null;
    const ratio = natural.width / natural.height;
    if (sizeX === "contain" || sizeX === "cover") {
      width = (sizeX === "contain" ? Math.min : Math.max)(across, down * ratio);
      height = width / ratio;
    } else if (sizeX === "auto" && sizeY === "auto") ({ width, height } = natural);
    else if (sizeX === "auto") width = height * ratio;
    else if (sizeY === "auto") height = width / ratio;
  }
  const [x, y] = first("background-position").split(" ");
  const left = origin.left + length(x, across - width), top = origin.top + length(y, down - height);
  const area = { left, top, right: left + width, bottom: top + height };
  return hasArea(area) && inside(area, shown) ? area : null;
}

/** Where a picture element draws, or null when it may crop its picture. */
function pictureArea(painted: Painted, natural: Size | undefined): Box | null {
  const { style } = painted;
  const area = inset(painted, ["border", "padding"]);
  if (style("object-view-box") !== "none") return null;
  if (style("object-fit") === "fill") return area;
  if (style("object-fit") === "cover") {
    if (!natural) return null;
    const across = area.right - area.left, down = area.bottom - area.top, ratio = natural.width / natural.height;
    return Math.abs(across - down * ratio) <= ROUNDING && Math.abs(across / ratio - down) <= ROUNDING ? area : null;
  }
  const kept = /^(\d+(?:\.\d+)?)% (\d+(?:\.\d+)?)%$/u.exec(style("object-position"));
  return ["contain", "scale-down"].includes(style("object-fit")) && kept &&
    Number(kept[1]) <= 100 && Number(kept[2]) <= 100 ? area : null;
}

/** The images' own sizes. The settled page already holds them. If one had to be
 * requested instead, the worker sees the request and keeps only the PNG. */
async function naturalSizes(page: Page, urls: readonly string[]): Promise<Map<string, Size>> {
  if (urls.length === 0) return new Map();
  return new Map(await page.evaluate(async (sources) => await Promise.all(sources.map(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    return [source, { width: image.naturalWidth, height: image.naturalHeight }] as const;
  })), urls));
}

type DomNode = Readonly<{ nodeId: number; nodeType: number; pseudoType?: string;
  children?: readonly DomNode[]; shadowRoots?: readonly DomNode[]; pseudoElements?: readonly DomNode[] }>;
/** The snapshot leaves out the parts of a form control, such as a slider's
 * thumb, and the backdrop that a dialog paints over the whole page. The page
 * can style an image onto either. */
async function outsideSnapshot(session: CDPSession): Promise<{ image: boolean; backdrop: boolean }> {
  await session.send("DOM.enable");
  await session.send("CSS.enable");
  const { root } = await session.send("DOM.getDocument", { depth: -1, pierce: true }) as { root: DomNode };
  const parts: number[] = [];
  let backdrop = false;
  const walk = (node: DomNode, part: boolean): void => {
    if (part && node.nodeType === 1) parts.push(node.nodeId);
    for (const child of node.children ?? []) walk(child, part);
    for (const shadow of node.shadowRoots ?? []) walk(shadow, true);
    for (const pseudo of node.pseudoElements ?? []) if (pseudo.pseudoType === "backdrop") {
      backdrop = true;
      walk(pseudo, true);
    }
  };
  walk(root, false);
  const styles = await Promise.all(parts.map(async nodeId =>
    (await session.send("CSS.getComputedStyleForNode", { nodeId })).computedStyle));
  const image = styles.some(style => style.some(({ name, value }) =>
    name !== "cursor" && !name.startsWith("--") && paintsImage(value)));
  return { image, backdrop };
}

/** False unless every image the page paints is proven to be wholly visible. */
export async function everyPaintedImageIsWhole(page: Page): Promise<boolean> {
  const session = await page.context().newCDPSession(page);
  let snapshot: Snapshot, unseen: Awaited<ReturnType<typeof outsideSnapshot>>;
  try {
    snapshot = await session.send("DOMSnapshot.captureSnapshot", {
      computedStyles: [...STYLES], includePaintOrder: true,
    }) as Snapshot;
    unseen = await outsideSnapshot(session);
  } finally {
    await session.detach().catch(() => undefined);
  }
  if (unseen.image) return false;
  const text = (index: number | undefined) => index === undefined || index < 0 ? "" : snapshot.strings[index] ?? "";
  for (const { nodes, layout } of snapshot.documents) {
    const names = nodes.nodeName.map(text);
    // SVG can crop, repeat or filter an image without giving it a box.
    if (names.some(name => /^(?:svg:)?(?:image|feImage)$/u.test(name))) return false;

    const all = layout.nodeIndex.map((node, index): Painted => {
      const [x, y, width, height] = layout.bounds[index]!;
      const styles = layout.styles[index]!;
      return { node, name: names[node]!, order: layout.paintOrders![index]!,
        box: { left: x!, top: y!, right: x! + width!, bottom: y! + height! },
        style: name => text(styles[STYLES.indexOf(name)]) };
    });
    const boxOf = new Map<number, Painted>();
    // A node's first entry is its box. Later ones are its lines of text.
    for (const painted of all) if (!boxOf.has(painted.node)) boxOf.set(painted.node, painted);
    const ancestors = (painted: Painted): Painted[] => {
      const found: Painted[] = [];
      for (let node = nodes.parentIndex[painted.node]!; node >= 0; node = nodes.parentIndex[node]!) {
        const parent = boxOf.get(node);
        if (parent) found.push(parent);
      }
      return found;
    };
    // Chromium leaves fully transparent content out of the PDF.
    const drawn = all.filter(painted => painted.name === "#document" || painted.style("visibility") === "visible" &&
      ![painted, ...ancestors(painted)].some(box => box.style("opacity") === "0"));
    const viewport = all.find(painted => painted.name === "HTML")?.box;
    const chosen = new Map(nodes.currentSourceURL.index.map((node, index) => [node, text(nodes.currentSourceURL.value[index])]));
    const attribute = (node: number, name: string) => {
      const found = nodes.attributes[node]!.findIndex((key, index) => index % 2 === 0 && text(key) === name);
      return found < 0 ? "" : text(nodes.attributes[node]![found + 1]);
    };

    const images: { painted: Painted; url: string | null; picture: boolean }[] = [];
    for (const painted of drawn) {
      if (painted.name.startsWith("#") || boxOf.get(painted.node) !== painted) continue;
      if (UNPLACED_IMAGE_STYLES.some(name => paintsImage(painted.style(name))) ||
          painted.style("display").includes("list-item") && paintsImage(painted.style("list-style-image"))) return false;
      if (!hasArea(painted.box)) continue;
      if (paintsImage(painted.style("background-image"))) {
        images.push({ painted, url: backgroundUrl(painted), picture: false });
      }
      if (painted.name === "IMG" || painted.name === "INPUT" && attribute(painted.node, "type").toLowerCase() === "image") {
        images.push({ painted, url: chosen.get(painted.node) || attribute(painted.node, "src"), picture: true });
      }
    }
    if (images.length === 0) continue;
    if (!viewport || unseen.backdrop) return false;
    const natural = await naturalSizes(page, [...new Set(images.flatMap(({ painted, url, picture }) =>
      url && (picture ? painted.style("object-fit") === "cover" : /auto|contain|cover|^[^ ,]+(?:,|$)/u.test(painted.style("background-size")))
        ? [url] : []))]);

    for (const { painted, url, picture } of images) {
      const size = natural.get(url ?? "");
      const area = picture ? pictureArea(painted, size) : backgroundArea(painted, size);
      if (!area || !inside(area, viewport) || !clearOfCorners(area, painted)) return false;
      const parents = ancestors(painted);
      for (const box of [painted, ...parents]) {
        const { style } = box;
        // A box drawn turned, resized, faded or split no longer matches its styles.
        if (box.name === "#document") continue;
        if (!/^(?:none|matrix\(1, 0, 0, 1, [^)]*\))$/u.test(style("transform")) ||
            (["rotate", "scale", "offset-path", "filter", "clip-path"] as const).some(name => style(name) !== "none") ||
            style("opacity") !== "1" || style("mix-blend-mode") !== "normal" || style("zoom") !== "1" ||
            style("clip") !== "auto" || style("column-count") !== "auto" || style("column-width") !== "auto") return false;
        const clips = style("overflow-x") !== "visible" || style("overflow-y") !== "visible" ||
          style("content-visibility") !== "visible" || /paint|strict|content/u.test(style("contain"));
        if (box !== painted && clips && !(inside(area, inset(box, ["border"])) && clearOfCorners(area, box))) return false;
      }
      // Boxes painted together share an order, and which is on top is not told.
      const under = new Set(parents.filter(parent => parent.order <= painted.order));
      if (drawn.some(other => other !== painted && !under.has(other) && other.order >= painted.order &&
          hasArea(other.box) && touches(area, other.box, reach(other)))) return false;
    }
  }
  return true;
}
