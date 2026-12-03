import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";

import type { LocalFileCandidateV2 } from "@vera/contracts/authoring-v2-local-relink";
import type { LocalCopyVerifier } from "@vera/project-documents";

/** Where the #381 worker keeps its private receipts and publishes project copies. */
export interface LocalCopyRoots {
  projectRoot: string;
  /** The worker's private state folder; its `receipts/` hold the import receipts. */
  stateRoot: string;
}

const MAX_RECEIPT_BYTES = 16_384; // same cap as the Python reader
const LOCATOR = /^Media\/Local (?:Images|Clips)\/[0-9a-f-]{36}\/[^/\\\0]+$/u;

/**
 * Measures the project-owned copy of a #381 import the same way the Python
 * worker does: SHA-256 over every byte of the regular, single-link file at the
 * receipt's own project locator, opened without following links. The location
 * comes only from the private receipt (matched by project and media-reference
 * ID); nothing a caller sends is used. Returns null when no receipt or no
 * usable published copy exists.
 */
export function createLocalCopyVerifier(roots: LocalCopyRoots): LocalCopyVerifier {
  return {
    async measure(projectId: string, mediaReferenceId: string): Promise<LocalFileCandidateV2 | null> {
      const receipts = join(roots.stateRoot, "receipts");
      let names: string[];
      try { names = await readdir(receipts); } catch { return null; }
      for (const name of names.filter((item) => item.endsWith(".json")).sort()) {
        const locator = await receiptLocator(join(receipts, name), projectId, mediaReferenceId);
        if (locator) return await hashCopy(join(roots.projectRoot, ...locator.split("/")));
      }
      return null;
    },
  };
}

async function receiptLocator(path: string, projectId: string, mediaReferenceId: string): Promise<string | null> {
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_RECEIPT_BYTES) return null;
      const record = JSON.parse(await handle.readFile("utf8")) as { result?: Record<string, unknown> };
      const result = record.result;
      if (!result || result.projectId !== projectId ||
          String(result.mediaReferenceId).toLowerCase() !== mediaReferenceId.toLowerCase()) return null;
      const locator = result.projectRelativeLocator;
      return typeof locator === "string" && LOCATOR.test(locator) ? locator : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function hashCopy(path: string): Promise<LocalFileCandidateV2 | null> {
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const before = await handle.stat();
      if (!before.isFile() || before.nlink !== 1) return null;
      const sha = createHash("sha256");
      let size = 0;
      const chunk = Buffer.allocUnsafe(1 << 20);
      for (;;) {
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, size);
        if (bytesRead === 0) break;
        sha.update(chunk.subarray(0, bytesRead));
        size += bytesRead;
      }
      const after = await handle.stat();
      if (after.size !== size || after.mtimeMs !== before.mtimeMs) return null;
      return { contentHash: `sha256:${sha.digest("hex")}`, sizeBytes: size };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
