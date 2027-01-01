import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

type Color = readonly [number, number, number, number];

/** A small picture made here: the show's own artwork is never in this repository. */
export function standIn(width: number, height: number, color: (x: number, y: number) => Color): Buffer {
  const rows = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(color(x, y), y * (1 + width * 4) + 1 + x * 4);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), crc = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

export const flat = (color: Color) => standIn(160, 90, () => color);
/** Solid, with a round hole where the picture shows through. */
const holed = () => standIn(160, 90, (x, y) => Math.hypot(x - 99, (y - 38) * 1.4) < 36 ? [0, 0, 0, 0] : [205, 212, 236, 255]);

/** A private asset root with one made-up show, as scripts/set-up-intro-outro.mjs leaves it. */
export async function showFolder(change: (show: Record<string, unknown>) => void = () => undefined): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vera-2558-")), folder = join(root, "intro-outro");
  await mkdir(folder, { mode: 0o700 });
  const save = async (file: string, bytes: Buffer) => {
    await writeFile(join(folder, file), bytes);
    return { file, sha256: "sha256:" + createHash("sha256").update(bytes).digest("hex") };
  };
  const show = { current: "made-up-show-1", versions: [{ id: "made-up-show-1", name: "Made-up Show 2025",
    intro: { seconds: 6.6, musicLeadSeconds: 1.0667, musicSeconds: 8.6,
      bubble: { ...await save("bubble.png", holed()), left: 60, top: 40, width: 50 }, second: await save("second.png", flat([90, 140, 110, 255])) },
    outro: { musicSeconds: 130, hitSeconds: 96.0075, startSeconds: 23, closing: await save("closing.png", flat([190, 170, 90, 255])) },
    resolve: { private: "never sent to a browser" } }] };
  change(show);
  await writeFile(join(folder, "versions.json"), JSON.stringify(show));
  return root;
}
