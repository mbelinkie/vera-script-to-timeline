import { execFile } from "node:child_process";
import { PNG } from "pngjs";

import type { PageRect, PageSize } from "@vera/contracts/pdf-page-representation";
import type { PdfInspection, PdfObservationQualification } from "./pdf-observation.js";
import type { VisibleWord } from "./visible-words.js";

/*
 * Reads the PDF's own bytes with Poppler and compares them with the paired PNG
 * and the words the settled page drew. Nothing installs this by default.
 * Time and output are bounded here. A deployment that prints pages it does not
 * control must also run it in the renderer sandbox (#1810).
 */
const TOOL_MILLISECONDS = 10_000;
const TOOL_OUTPUT_BYTES = 32 * 1024 * 1024;
const POINTS_PER_PIXEL = 0.75;
/** Horizontal difference allowed between a drawn word and its PDF word, in CSS pixels. */
const WORD_TOLERANCE = 1.5;
/** Characters an ellipsis or a clip edge may hide or half show. */
const CLIPPED_CHARACTERS = 4;
/** Mean channel difference (of 255) in one tile, after averaging blocks of 4 CSS
 * pixels so glyph antialiasing cancels out. Measured on the synthetic layouts:
 * at most 12 for a faithful print and at least 30 for one that changed. */
const TILE = 16;
const BLOCK = 4;
export const TILE_TOLERANCE = 20;
/** Stricter on the player's outline, where a one-pixel shift must show. An
 * ordinary page has no player: its outline is the page's own edge, where text may
 * sit. Chromium hints screen glyphs but not PDF glyphs, so a faithful word there
 * measured up to 70. Those tiles alone are averaged like the rest of the page
 * (at most 15 measured); every other tile on the edge stays strict. */
const EDGE_TILE = 4;
export const EDGE_TOLERANCE = 20;

export class PdfInspectorUnavailable extends Error {}

function poppler(tool: string, args: readonly string[], bytes: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(tool, args, {
      encoding: "buffer", timeout: TOOL_MILLISECONDS, killSignal: "SIGKILL", maxBuffer: TOOL_OUTPUT_BYTES,
      env: { PATH: process.env.PATH ?? "", LANG: "C.UTF-8" },
    }, (error, stdout) => {
      if (error) reject(new PdfInspectorUnavailable(`${tool} could not read the PDF.`));
      else resolve(stdout);
    });
    // A parser may refuse the file and exit before reading all of it.
    child.stdin?.on("error", () => {});
    child.stdin?.end(bytes);
  });
}

function pageStructure(info: string, bytes: Buffer) {
  const field = (name: string) => new RegExp(`^${name}:\\s+(.*?)\\s*$`, "mu").exec(info)?.[1];
  const box = (name: string): PageRect => {
    const [left, bottom, right, top] = (field(name) ?? "").split(/\s+/u).map(Number);
    return { x: left ?? NaN, y: bottom ?? NaN, width: right! - left!, height: top! - bottom! };
  };
  return {
    pageCount: Number(field("Pages")),
    encrypted: field("Encrypted") !== "no",
    rotation: Number(field("Page rot")),
    // Poppler does not report a user unit. Chromium writes plain page objects;
    // a compressed object stream could hide one, so it is refused too.
    userUnit: bytes.includes("/UserUnit") || bytes.includes("/ObjStm") ? NaN : 1,
    mediaBox: box("MediaBox"), cropBox: box("CropBox"),
  };
}

type Word = PageRect & { readonly text: string };
function pdfWords(xml: string): Word[] {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
  return [...xml.matchAll(/<word xMin="([^"]+)" yMin="([^"]+)" xMax="([^"]+)" yMax="([^"]+)">([^<]*)<\/word>/gu)]
    .map(([, ...values]) => {
      const [left, top, right, bottom] = values.slice(0, 4).map(value => Number(value) / POINTS_PER_PIXEL);
      return { x: left!, y: top!, width: right! - left!, height: bottom! - top!,
        text: values[4]!.replace(/&(amp|lt|gt|quot|apos);/gu, (_, name: string) => entities[name]!) };
    });
}

const plain = (text: string) => text.normalize("NFKC").toLowerCase();
const lettersOnly = (text: string) => plain(text).replace(/[^\p{L}\p{N}]/gu, "");
function sameWordArea(a: PageRect, b: PageRect): boolean {
  const across = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const down = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return across > 0.5 && down >= 0.6 * Math.min(a.height, b.height);
}

/** Match drawn and PDF words by where they are. Poppler may join or split
 * neighbouring words, so each overlapping group is compared as a whole.
 */
export function compareWords(drawn: readonly VisibleWord[], printed: readonly Word[], viewport: PageSize) {
  let scopeVerified = true, textLayerVerified = true, registrationVerified = true;
  const freeDrawn = new Set(drawn), freePrinted = new Set(printed);
  const order = (a: PageRect, b: PageRect) => a.x - b.x;
  const group = (firstDrawn: readonly VisibleWord[], firstPrinted: readonly Word[]) => {
    const page = [...firstDrawn], pdf = [...firstPrinted];
    for (const word of page) freeDrawn.delete(word);
    for (const word of pdf) freePrinted.delete(word);
    for (let i = 0, j = 0; i < page.length || j < pdf.length;) {
      if (i < page.length) {
        const from = page[i++]!;
        for (const word of freePrinted) if (sameWordArea(from, word)) { pdf.push(word); freePrinted.delete(word); }
      } else {
        const from = pdf[j++]!;
        for (const word of freeDrawn) if (sameWordArea(word, from)) { page.push(word); freeDrawn.delete(word); }
      }
    }
    return { page: page.sort(order), pdf: pdf.sort(order) };
  };
  const join = (words: readonly { text: string }[]) => words.map(word => word.text).join("");
  const extent = (words: readonly PageRect[]) =>
    [Math.min(...words.map(word => word.x)), Math.max(...words.map(word => word.x + word.width))] as const;
  for (const start of drawn) {
    if (!freeDrawn.has(start)) continue;
    const { page, pdf } = group([start], []);
    const expected = lettersOnly(join(page)), actual = lettersOnly(join(pdf));
    // Poppler leaves out a line that is mostly past the page edge.
    if (pdf.length === 0 && page.every(word => word.clipped && (word.y + word.height / 2 >= viewport.height ||
        word.x + word.width / 2 >= viewport.width || word.x + word.width / 2 <= 0 || word.y + word.height / 2 <= 0))) continue;
    if (expected !== actual) {
      const [short, long] = expected.length < actual.length ? [expected, actual] : [actual, expected];
      if (!page.some(word => word.clipped) || !long.startsWith(short) ||
          long.length - short.length > CLIPPED_CHARACTERS) textLayerVerified = false;
    } else if (expected && !page.some(word => word.clipped) && plain(join(page)) === plain(join(pdf))) {
      const [left, right] = extent(page), [pdfLeft, pdfRight] = extent(pdf);
      if (Math.abs(left - pdfLeft) > WORD_TOLERANCE || Math.abs(right - pdfRight) > WORD_TOLERANCE)
        registrationVerified = false;
    }
  }
  // Readable text left over moved here, or was never drawn in this region at all.
  const known = new Set(drawn.map(word => lettersOnly(word.text)));
  for (const word of freePrinted) {
    const letters = lettersOnly(word.text);
    if (letters && known.has(letters)) registrationVerified = false;
    else if (letters) scopeVerified = false;
  }
  return { scopeVerified, textLayerVerified, registrationVerified };
}

type Pixels = Readonly<{ width: number; height: number; channels: 3 | 4; data: Buffer }>;
function readPpm(bytes: Buffer): Pixels {
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/u.exec(bytes.subarray(0, 64).toString("latin1"));
  if (!header) throw new PdfInspectorUnavailable("The rendered page could not be read.");
  const width = Number(header[1]), height = Number(header[2]);
  const data = bytes.subarray(header[0].length);
  if (data.length !== width * height * 3) throw new PdfInspectorUnavailable("The rendered page is incomplete.");
  return { width, height, channels: 3, data };
}

/** Averages squares of this many output pixels. */
function averaged(image: Pixels, scale: number): Uint8Array {
  const width = Math.floor(image.width / scale), height = Math.floor(image.height / scale);
  const result = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) for (let c = 0; c < 3; c += 1) {
    let sum = 0;
    for (let row = 0; row < scale; row += 1) {
      const start = ((y * scale + row) * image.width + x * scale) * image.channels + c;
      for (let column = 0; column < scale; column += 1) sum += image.data[start + column * image.channels]!;
    }
    result[(y * width + x) * 3 + c] = Math.round(sum / (scale * scale));
  }
  return result;
}

function largestTileDifference(a: Uint8Array, b: Uint8Array, pageWidth: number, area: PageRect, tile: number,
  skip: (tile: PageRect) => boolean = () => false): number {
  let largest = 0;
  for (let top = area.y; top < area.y + area.height; top += tile) {
    for (let left = area.x; left < area.x + area.width; left += tile) {
      const right = Math.min(left + tile, area.x + area.width), bottom = Math.min(top + tile, area.y + area.height);
      if (skip({ x: left, y: top, width: right - left, height: bottom - top })) continue;
      const sums = [0, 0, 0];
      for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) for (let c = 0; c < 3; c += 1) {
        const index = (y * pageWidth + x) * 3 + c;
        sums[c]! += Math.abs(a[index]! - b[index]!);
      }
      largest = Math.max(largest, ...sums.map(sum => sum / ((right - left) * (bottom - top))));
    }
  }
  return largest;
}

/** The worst local difference on the whole page, and along the player's outline
 * (or the page's edge, when the registered rectangle is the whole page). */
export function compareRasters(printed: Pixels, raster: Pixels, scale: number, player: PageRect,
  words: readonly PageRect[] = []) {
  if (!Number.isInteger(scale) || printed.width !== raster.width || printed.height !== raster.height ||
      raster.width % scale !== 0 || raster.height % scale !== 0) return { page: Infinity, player: Infinity };
  const width = raster.width / scale, height = raster.height / scale;
  const a = averaged(printed, scale), b = averaged(raster, scale);
  const clip = (x: number, y: number, right: number, bottom: number): PageRect => {
    const left = Math.max(0, x), top = Math.max(0, y);
    return { x: left, y: top, width: Math.min(width, right) - left, height: Math.min(height, bottom) - top };
  };
  const left = Math.round(player.x), top = Math.round(player.y);
  const right = Math.round(player.x + player.width), bottom = Math.round(player.y + player.height);
  const outline = [
    clip(left - 2, top - 2, right + 2, top + 2), clip(left - 2, bottom - 2, right + 2, bottom + 2),
    clip(left - 2, top - 2, left + 2, bottom + 2), clip(right - 2, top - 2, right + 2, bottom + 2),
  ];
  // A viewport that is not a whole number of blocks leaves its last few pixels
  // to the text and outline checks.
  const blocks = (pixels: Uint8Array) => averaged({ width, height, channels: 3, data: Buffer.from(pixels) }, BLOCK);
  const blockArea = { x: 0, y: 0, width: Math.floor(width / BLOCK), height: Math.floor(height / BLOCK) };
  const blocksA = blocks(a), blocksB = blocks(b);
  const page = largestTileDifference(blocksA, blocksB, blockArea.width, blockArea, TILE / BLOCK);
  const strict = (skip?: (tile: PageRect) => boolean) =>
    Math.max(...outline.map(edge => largestTileDifference(a, b, width, edge, EDGE_TILE, skip)));
  if (player.x !== 0 || player.y !== 0 || player.width !== width || player.height !== height ||
      width % BLOCK !== 0 || height % BLOCK !== 0) return { page, player: strict() };
  // A glyph's ink may reach a little past its measured box.
  const onWord = (tile: PageRect) => words.some(word =>
    tile.x < word.x + word.width + 2 && word.x - 2 < tile.x + tile.width &&
    tile.y < word.y + word.height + 2 && word.y - 2 < tile.y + tile.height);
  const edgeBlocks = [
    { ...blockArea, height: 1 }, { ...blockArea, y: blockArea.height - 1, height: 1 },
    { ...blockArea, width: 1 }, { ...blockArea, x: blockArea.width - 1, width: 1 },
  ].map(edge => largestTileDifference(blocksA, blocksB, blockArea.width, edge, TILE / BLOCK));
  return { page, player: Math.max(strict(onWord), ...edgeBlocks) };
}

export const popplerPdfInspector: PdfObservationQualification["inspect"] = async (input) => {
  const { bytes, raster, playerRect, deviceScaleFactor, words } = input;
  const structure = pageStructure((await poppler("pdfinfo", ["-box", "-"], bytes)).toString("utf8"), bytes);
  const unproven = { ...structure, scopeVerified: false, registrationVerified: false, textLayerVerified: false };
  // Do not render a page of another size or a document with more of them.
  if (structure.pageCount !== 1 || structure.encrypted ||
      structure.mediaBox.width !== input.viewport.width * POINTS_PER_PIXEL ||
      structure.mediaBox.height !== input.viewport.height * POINTS_PER_PIXEL) return unproven;
  const [layer, rendered] = await Promise.all([
    poppler("pdftotext", ["-bbox", "-enc", "UTF-8", "-", "-"], bytes),
    poppler("pdftoppm", ["-r", String(96 * deviceScaleFactor), "-singlefile", "-"], bytes),
  ]);
  const text = compareWords(words, pdfWords(layer.toString("utf8")), input.viewport);
  const paired = PNG.sync.read(raster);
  const pixels = compareRasters(readPpm(rendered),
    { width: paired.width, height: paired.height, channels: 4, data: paired.data }, deviceScaleFactor, playerRect, words);
  return {
    ...structure, ...text,
    registrationVerified: text.registrationVerified &&
      pixels.page <= TILE_TOLERANCE && pixels.player <= EDGE_TOLERANCE,
  } satisfies PdfInspection;
};
