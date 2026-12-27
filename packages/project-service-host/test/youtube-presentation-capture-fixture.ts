import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import type { YouTubePresentationV2 } from "@vera/contracts/v2";

export function captureFixture(capture: YouTubePresentationV2["capture"], width = 1280, height = 2880) {
  // Actual encoded synthetic image, only in the test; the product does not
  // create a fallback or accept browser-supplied capture bytes.
  const { PNG } = createRequire(import.meta.url)("pngjs") as {
    PNG: { new(options: { width: number; height: number }): { data: Buffer };
      sync: { write(png: { data: Buffer }, options?: { deflateLevel?: number }): Buffer } };
  };
  const image = new PNG({ width, height });
  image.data.fill(255);
  const png = PNG.sync.write(image, { deflateLevel: 1 });
  const pin = { ...capture, rasterDigest: "sha256:" + createHash("sha256").update(png).digest("hex") };
  return { pin, png };
}
