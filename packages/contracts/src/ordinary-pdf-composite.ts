/** Compiler-side rebasing of a trusted frozen ordinary PDF delivery. The
 * original camera is retained independently of the delivered background. */
import type { OrdinaryPdfDeliveryV1, OrdinaryPdfCompositeV1, OrdinaryPdfGeometryV1,
  OrdinaryPdfRectV1 } from "./generated/contracts-v2.js";
import { pagePictureSize, type SelectedPageIdentity } from "./authoring-v2-page.js";
import { canonicalJson } from "./compiler-core.js";

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const rect = (r: OrdinaryPdfRectV1) => [r.x, r.y, r.width, r.height, r.x + r.width, r.y + r.height]
  .every(Number.isFinite) && r.width > 0 && r.height > 0;
const validGeometry = (g: OrdinaryPdfGeometryV1) => [g.source, g.compositor, g.footprint].every(rect);
const frameCount = (c: OrdinaryPdfDeliveryV1["clock"]): bigint => {
  const n = (BigInt(c.out.numerator) * BigInt(c.in.denominator) - BigInt(c.in.numerator) * BigInt(c.out.denominator)) * BigInt(c.fps.numerator);
  const d = BigInt(c.out.denominator) * BigInt(c.in.denominator) * BigInt(c.fps.denominator);
  return (n + d - 1n) / d;
};

export function ordinaryPdfComposite(delivery: OrdinaryPdfDeliveryV1,
  selected: SelectedPageIdentity,
  projectId: string, output: { width: number; height: number; frameRate: { numerator: number; denominator: number } },
  duration: number): OrdinaryPdfCompositeV1 {
  const bad = (message: string): never => { throw new Error("Ordinary PDF delivery: " + message); };
  const { pin, clock } = delivery;
  if (pin.projectId !== projectId || !same(pin.selectedPage, selected) ||
      ("pdfDigest" in pin) === ("savedPageId" in selected) ||
      ("revisionId" in selected && "pdfDigest" in pin && (pin.rasterArtifactId !== selected.artifactId || pin.pageIndex !== 1)))
    bad("the frozen pin does not identify the selected Page.");
  if (delivery.output.width !== output.width || delivery.output.height !== output.height ||
      clock.in.numerator < 0 ||
      BigInt(clock.fps.numerator) * BigInt(output.frameRate.denominator) !== BigInt(output.frameRate.numerator) * BigInt(clock.fps.denominator) ||
      frameCount(clock) !== BigInt(duration) || duration <= 0)
    bad("camera clock or output does not match the compiled occurrence.");
  const frames: OrdinaryPdfCompositeV1["backgroundFrames"] = [];
  const page = pagePictureSize(selected);
  const full = { x: 0, y: 0, width: output.width, height: output.height };
  let next = 0;
  for (const segment of delivery.segments) {
    if (segment.firstFrame !== next || segment.endFrame <= next || segment.endFrame > duration ||
        segment.frames.length !== segment.endFrame - next)
      bad("segment coverage is not contiguous and exact.");
    if (segment.kind === "still") {
      // One output-sized picture stands for the whole segment, so the camera
      // may not move inside it.
      if (segment.picture.width !== output.width || segment.picture.height !== output.height ||
          segment.frames.some(sample => !same(sample.geometry, segment.frames[0]!.geometry)))
        bad("a held picture needs the output size and one unmoving camera.");
    } else if (segment.kind === "sequence" && (segment.frames.length > 600 || output.width > 3840 || output.height > 2160))
      bad("the sequence exceeds the qualified envelope.");
    for (const sample of segment.frames) {
      if (sample.frame !== next++ || !validGeometry(sample.geometry)) bad("invalid original camera sample.");
      const { source, compositor, footprint } = sample.geometry;
      const x = compositor.width / source.width, y = compositor.height / source.height;
      const support = {
        x: source.x + (footprint.x - compositor.x) / x, y: source.y + (footprint.y - compositor.y) / y,
        width: footprint.width / x, height: footprint.height / y,
      };
      if (!rect(support) || !Number.isFinite(x) || !Number.isFinite(y)) bad("invalid camera support.");
      const left = Math.max(0, support.x), top = Math.max(0, support.y);
      const right = Math.min(page.width, support.x + support.width), bottom = Math.min(page.height, support.y + support.height);
      if (segment.kind === "fill") {
        if (left < right && top < bottom) bad("fill cannot replace visible Page pixels.");
        frames.push({ frame: sample.frame, geometry: null });
      } else {
        if (segment.kind === "sequence" && (!("picture" in sample) || sample.picture.width !== output.width ||
            sample.picture.height !== output.height)) bad("sequence frame is not output-sized.");
        // Background is already composited into output pixels; overlays keep
        // sample.geometry in the independently retained delivery.
        frames.push({ frame: sample.frame, geometry: { source: full, compositor: full, footprint: full } });
      }
    }
    if (segment.kind !== "fill") {
      let previousEnd = segment.firstFrame;
      for (const matte of segment.mattes) {
        if (matte.firstFrame < previousEnd || matte.endFrame <= matte.firstFrame || matte.endFrame > segment.endFrame)
          bad("matte range is outside or overlaps its delivered picture.");
        const picture = segment.kind === "still" ? segment.picture : segment.frames[matte.firstFrame - segment.firstFrame]?.picture;
        if (!picture || (segment.kind === "sequence" && matte.endFrame !== matte.firstFrame + 1) ||
            matte.pictureDigest !== picture.digest || matte.artifact.width !== picture.width || matte.artifact.height !== picture.height)
          bad("matte does not match the exact delivered picture.");
        previousEnd = matte.endFrame;
      }
    }
  }
  if (next !== duration) bad("missing delivered frames.");
  return { delivery: structuredClone(delivery), backgroundFrames: frames };
}

/** How far the closest frame enlarges a saved page's own pixels: above 1 it must
 * look soft. Undefined for a PDF, which has no pixels of its own. */
export function savedPageEnlargement({ pin, segments }: OrdinaryPdfDeliveryV1): number | undefined {
  if (!("savedPageId" in pin.selectedPage)) return undefined;
  return segments.reduce((most, segment) => segment.kind === "fill" ? most : segment.frames.reduce((most, { geometry }) =>
    Math.max(most, geometry.compositor.width / geometry.source.width, geometry.compositor.height / geometry.source.height), most), 0);
}

/** The package checks this wording again, so it uses whole numbers only. */
export const savedPageSoftMessage = (enlargement: number): string =>
  `This shot enlarges its saved page to ${Math.ceil(enlargement * 100 - 1e-6)}%, so it may look soft. For a tighter shot, add a PDF of this page.`;
