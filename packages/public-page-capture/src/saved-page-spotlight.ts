/** Lets #1871's frame pipeline draw from a saved page's strips as well as from a
 * PDF (#2141). Pictures and masks keep one position source: a page point times
 * the saved scale is a picture pixel, and both pass through the same evaluated
 * frame geometry. Nothing here opens a PDF, so it needs no PDF renderer. */
import type { DraftOccurrenceReference, PrincipalRef } from "@vera/contracts";
import type { PageAffine, PageRect, PageSize } from "@vera/contracts/pdf-page-representation";
import type { SavedPage, SavedPagePinV1 } from "@vera/contracts/saved-page";
import { cropSourcePin, inspectPinnedPdfCropSource, snapshotCropAuthority,
  type AnyPdfCropAuthority, type CropSourcePin, type QualifiedPdfCropManifest } from "./pdf-crop-worker.js";
import type { PdfCropSandbox } from "./pdf-crop-sandbox.js";
import { attachSavedPage, type SavedPageAttachmentOptions } from "./saved-page-attachment.js";
import { SavedPagePicture, type PixelBlock, type SavedPageCrop } from "./saved-page-picture.js";

export interface SavedPageAuthority {
  readonly projectRoot: string;
  readonly reference: DraftOccurrenceReference;
  readonly principal: PrincipalRef;
  readonly savedPage: Omit<SavedPageAttachmentOptions, "projectRoot" | "reference" | "principal" | "signal">;
  readonly sandbox?: PdfCropSandbox;
  readonly signal?: AbortSignal;
}
export type SpotlightAuthority = AnyPdfCropAuthority | SavedPageAuthority;
export type SpotlightPin = CropSourcePin | { readonly projectId: string; readonly savedPagePin: SavedPagePinV1 };
/** The page as the pipeline sees a PDF: here one "PDF point" is one page point. */
export interface SavedPageManifest {
  readonly savedPage: SavedPage;
  readonly logicalRegion: PageRect;
  readonly raster: PageSize;
  readonly pdf: { readonly digest: string; readonly pageIndex: 1; readonly pageBox: PageRect;
    readonly logicalToPdf: PageAffine; readonly logicalToRaster: PageAffine };
}
export type SpotlightManifest = QualifiedPdfCropManifest | SavedPageManifest;

export const isSavedPageAuthority = (value: SpotlightAuthority): value is SavedPageAuthority => "savedPage" in value;
export const spotlightPin = (authority: SpotlightAuthority): SpotlightPin => isSavedPageAuthority(authority)
  ? { projectId: authority.savedPage.projectId, savedPagePin: authority.savedPage.pin } : cropSourcePin(authority);
export const snapshotSpotlightAuthority = <T extends SpotlightAuthority>(authority: T): SpotlightAuthority =>
  isSavedPageAuthority(authority) ? { ...authority, reference: structuredClone(authority.reference),
    principal: structuredClone(authority.principal), savedPage: { ...authority.savedPage, pin: structuredClone(authority.savedPage.pin) } }
    : snapshotCropAuthority(authority);

const attached = ({ savedPage, projectRoot, reference, principal, signal }: SavedPageAuthority) =>
  attachSavedPage({ ...savedPage, projectRoot, reference, principal, ...(signal && { signal }) });

function savedPageManifest(page: SavedPage, digest: string): SavedPageManifest {
  const uniform = (scale: number): PageAffine => ({ scaleX: scale, scaleY: scale, translateX: 0, translateY: 0 });
  const region = { x: 0, y: 0, ...page.captured };
  return { savedPage: page, logicalRegion: region, raster: { ...page.raster },
    // Research may round a word up to 0.01 points past the picture's edge.
    pdf: { digest, pageIndex: 1, pageBox: { x: 0, y: 0, width: region.width + .01, height: region.height + .01 },
      logicalToPdf: uniform(1), logicalToRaster: uniform(page.scale) } };
}

/** Checks access and every kept byte, for either kind of page. */
export async function inspectSpotlightSource(authority: SpotlightAuthority): Promise<SpotlightManifest> {
  if (!isSavedPageAuthority(authority)) return inspectPinnedPdfCropSource(authority);
  return savedPageManifest((await attached(authority)).page, authority.savedPage.pin.digest);
}

/** Draws crops for one run of frames, keeping decoded strips between them. */
export async function openSavedPagePicture(authority: SavedPageAuthority):
  Promise<(crop: SavedPageCrop) => Promise<{ crop: PixelBlock; effective: PageRect }>> {
  const { page, readStrip } = await attached(authority), picture = new SavedPagePicture(page, readStrip);
  const { savedPage, reference, principal, signal } = authority;
  return async request => {
    const crop = await picture.crop(request);
    // Access can be withdrawn during a long move.
    signal?.throwIfAborted();
    await savedPage.authorize(structuredClone(principal), structuredClone(reference), structuredClone(savedPage.pin), savedPage.mode);
    const { x, y, width, height, step } = request;
    return { crop, effective: { x: x / page.scale, y: y / page.scale, width: width * step / page.scale, height: height * step / page.scale } };
  };
}
