/** #319: record one authorized, byte-verified capture per page visual for Prep Media. */
import { randomUUID } from "node:crypto";
import { lstat, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import type { ScriptDocumentV2 } from "@vera/contracts/v2";

import { preparePublicWebpageVisuals, type WebpageCaptureResult, type WebpagePrepMediaOptions } from "./prep-media.js";

export const PAGE_CAPTURE_HANDOFF_FILE = "page-captures.json";

/** Remove an earlier handoff, so a refused read can't leave its authorization usable. */
export async function withdrawPageCaptureHandoff(inputDirectory: string): Promise<void> {
  await rm(join(inputDirectory, PAGE_CAPTURE_HANDOFF_FILE), { force: true });
}

/**
 * Every legacy capture pin is reauthorized and reread at its exact saved revision; there
 * is no latest-revision fallback. Each entry pins the visual's saved source, so
 * Prep Media refuses it after the script or that visual's selection changes.
 * Supplied pictures keep their own path and are not accepted here.
 */
export async function writePageCaptureHandoff(
  document: ScriptDocumentV2,
  options: Omit<WebpagePrepMediaOptions, "suppliedPictures" | "researchPdf" | "ordinaryPdf" | "savedPages">,
  inputDirectory: string,
): Promise<readonly WebpageCaptureResult[]> {
  if (!isAbsolute(inputDirectory) || !(await lstat(inputDirectory)).isDirectory()) {
    throw new Error("The build input folder must be an existing local directory.");
  }
  const target = join(inputDirectory, PAGE_CAPTURE_HANDOFF_FILE);
  await withdrawPageCaptureHandoff(inputDirectory);
  const { captures } = await preparePublicWebpageVisuals(document, options, "capture_handoff");
  const handoff = {
    schemaVersion: "page-capture-handoff/v1",
    projectId: document.projectId,
    documentId: document.id,
    contentHash: document.liveContentHash,
    captures: captures.map(capture => ({
      payloadId: capture.payloadId, label: capture.label, status: capture.status, reason: capture.reason,
      captureId: capture.captureId, revisionId: capture.revisionId, rasterPath: capture.rasterPath,
      rasterDigest: capture.artifactDigest, authoredSourceDigest: capture.authoredSourceDigest,
      ...(capture.spotlight && { spotlight: capture.spotlight }),
    })),
  };
  const staging = join(inputDirectory, `.${PAGE_CAPTURE_HANDOFF_FILE}.${randomUUID()}`);
  try {
    await writeFile(staging, JSON.stringify(handoff), { flag: "wx", mode: 0o600 });
    await rename(staging, target);
  } finally {
    await rm(staging, { force: true });
  }
  return captures;
}
