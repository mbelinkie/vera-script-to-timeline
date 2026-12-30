import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import type { SavedPage } from "@vera/contracts/saved-page";
import { SavedPagePicture } from "../src/saved-page-picture.js";

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
/** A noisy page cut at the given rows, and the same page in one piece. */
function noisyPage(width: number, cuts: number[], jpegStrip = -1) {
  const height = cuts.at(-1)!, whole = new Uint8Array(width * height * 3);
  let seed = 11;
  for (let i = 0; i < whole.length; i++) { seed = Math.imul(seed, 1103515245) + 12345 & 0x7fffffff; whole[i] = seed >> 16; }
  const files: Buffer[] = [], strips = cuts.slice(0, -1).map((top, index) => {
    const tall = cuts[index + 1]! - top, png = new PNG({ width, height: tall });
    for (let i = 0; i < width * tall; i++) {
      for (let c = 0; c < 3; c++) png.data[i * 4 + c] = whole[(top * width + i) * 3 + c]!;
      png.data[i * 4 + 3] = 255;
    }
    files.push(index === jpegStrip ? jpeg.encode({ width, height: tall, data: png.data }, 92).data : PNG.sync.write(png));
    return { index, top, height: tall, width, mimeType: index === jpegStrip ? "image/jpeg" as const : "image/png" as const,
      sha256: sha(files[index]!), byteCount: files[index]!.length };
  });
  return { whole, height, files, page: { raster: { width, height }, strips } as unknown as SavedPage };
}

describe("a saved page's picture", () => {
  it("gives the same pixels as one unbroken picture, wherever the joins are", async () => {
    const width = 37, { page, files, whole, height } = noisyPage(width, [0, 13, 14, 40, 71]);
    const picture = new SavedPagePicture(page, index => Promise.resolve(files[index]!));
    for (const step of [1, 2, 3, 5]) for (const [x, y] of [[0, 0], [step, 2 * step], [3 * step, 11]] as const) {
      const w = Math.ceil((width - x) / step), h = Math.ceil((height - y) / step);
      const crop = await picture.crop({ x, y, width: w, height: h, step });
      for (let row = 0; row < h; row++) for (let column = 0; column < w; column++) for (let c = 0; c < 3; c++) {
        let sum = 0, count = 0;
        for (let j = y + row * step; j < Math.min(height, y + (row + 1) * step); j++)
          for (let i = x + column * step; i < Math.min(width, x + (column + 1) * step); i++) { sum += whole[(j * width + i) * 3 + c]!; count++; }
        if (crop.data[(row * w + column) * 4 + c] !== Math.round(sum / count)) throw new Error(`step ${step} at ${column},${row}`);
      }
    }
    await expect(picture.crop({ x: 0, y: 0, width: width + 1, height: 1, step: 1 })).rejects.toThrow("Invalid saved page crop");
  });

  it("decodes only the strips a crop touches, and keeps them for the next frame", async () => {
    const { page, files } = noisyPage(8, [0, 10, 20, 30]), read: number[] = [];
    const picture = new SavedPagePicture(page, index => { read.push(index); return Promise.resolve(files[index]!); });
    await picture.crop({ x: 0, y: 12, width: 8, height: 4, step: 1 });
    await picture.crop({ x: 0, y: 14, width: 8, height: 10, step: 1 });
    expect(read).toEqual([1, 2]);
  });

  it("refuses a strip that isn't the saved one or can't be decoded", async () => {
    const { page, files } = noisyPage(8, [0, 10, 26], 1);
    const swapped = new SavedPagePicture(page, () => Promise.resolve(files[0]!));
    await expect(swapped.crop({ x: 0, y: 10, width: 8, height: 1, step: 1 })).rejects.toThrow("exact pinned version");
    // The right digest for a JPEG that stops halfway.
    const cut = files[1]!.subarray(0, files[1]!.length >> 1);
    const broken = { ...page, strips: page.strips.map(s => s.index === 1 ? { ...s, sha256: sha(cut), byteCount: cut.length } : s) } as SavedPage;
    await expect(new SavedPagePicture(broken, () => Promise.resolve(cut)).crop({ x: 0, y: 10, width: 8, height: 1, step: 1 }))
      .rejects.toThrow("exact pinned version");
  });

  it("makes the same small overview every time", async () => {
    const fixture = JSON.parse(readFileSync(new URL("../../contracts/test/fixtures/research-saved-page-v1.json", import.meta.url), "utf8")) as
      { details: SavedPage; strips: string[] };
    const overview = await new SavedPagePicture(fixture.details, index => Promise.resolve(Buffer.from(fixture.strips[index]!, "base64"))).overview();
    // Scripts store this digest. If it changes, saved scripts stop building.
    expect(overview.digest).toMatchInlineSnapshot(`"sha256:1acc4c7ecee620b07a38d472c4095545d4439bdb6a7f5c2b3818b115de7208da"`);
    const decoded = PNG.sync.read(overview.bytes);
    expect([decoded.width, decoded.height, overview.width, overview.height]).toEqual([150, 150, 150, 150]);
    expect([...decoded.data.subarray(0, 4)]).toEqual([255, 255, 255, 255]);
  });
});
