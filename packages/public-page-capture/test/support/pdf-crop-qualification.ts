import { existsSync, readFileSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";

import { LinuxPdfCropSandbox, type LinuxPdfCropSandboxOptions } from "../../src/pdf-crop-sandbox.js";

/*
 * The real renderer runs only where runtime/qualify.sh has provided the pinned
 * Poppler tree, bubblewrap and a delegated cgroup. Elsewhere these tests skip,
 * and a skip is not acceptance.
 */
export const QUALIFY = process.env.VERA_PDF_CROP_QUALIFY === "1";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing qualification setting ${name}`);
  return value;
}

export function linuxSandbox(changes: Partial<LinuxPdfCropSandboxOptions> = {}): LinuxPdfCropSandbox {
  return new LinuxPdfCropSandbox({ runtimeRoot: required("VERA_PDF_CROP_RUNTIME_ROOT"), runtimeDigest: required("VERA_PDF_CROP_RUNTIME_DIGEST"),
    bubblewrapPath: required("VERA_PDF_CROP_BWRAP"), delegatedCgroup: required("VERA_PDF_CROP_CGROUP"), ...changes });
}

const lane = () => join(required("VERA_PDF_CROP_CGROUP"), "vera-pdf-active");
/** Every process still in the render lane; empty once the lane is gone. */
export function laneProcesses(): string[] {
  return existsSync(lane()) ? readFileSync(join(lane(), "cgroup.procs"), "utf8").split("\n").filter(Boolean) : [];
}
export const laneExists = () => existsSync(lane());

/** One JSON line per measurement, kept with the run. */
export async function record(evidence: Record<string, unknown>): Promise<void> {
  await appendFile(required("VERA_PDF_CROP_EVIDENCE"), `${JSON.stringify(evidence)}\n`);
}
