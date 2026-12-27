import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";

import type { LocalFileRelinkVerifier } from "@vera/project-documents";

/** Canonical absolute folders of the #381 import worker (`local_media_import.py`). */
export interface LocalRelinkRoots {
  projectRoot: string;
  /** The worker's private state folder, holding `receipts/` and `relinks/`. */
  stateRoot: string;
}

const MAX_RECORD_BYTES = 16_384; // same cap as the Python reader
const LOCATOR = /^Media\/Local (?:Images|Clips)\/[0-9a-f-]{36}\/[^/\\\0]+$/u;
const HASH = /^sha256:[a-f0-9]{64}$/u;
// Nonblocking, so a FIFO planted in the state folder cannot hang the host.
const READ = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/**
 * Proves a #945 pick from the worker's own records: the receipt gives the
 * expected SHA-256, size and locator; the relink record named for this request
 * gives the exact file it published. Every path is resolved without links.
 */
export function createLocalRelinkVerifier(roots: LocalRelinkRoots): LocalFileRelinkVerifier {
  return {
    async confirm(projectId, mediaReferenceId, relinkId) {
      try {
        const receipt = await findReceipt(roots.stateRoot, projectId, mediaReferenceId, relinkId);
        if (!receipt) return null;
        const { expected, locator, importId, fingerprint } = receipt;
        const copy = await measure(roots.projectRoot, locator);
        if (!copy) return null;
        const suffix = createHash("sha256").update(`[${copy.identity}]`).digest("hex").slice(0, 32);
        const record = await readRecord(join(roots.stateRoot, "relinks", `${importId}.${relinkId}.${suffix}.json`));
        if (record?.importId !== importId || record.relinkId !== relinkId || record.receiptFingerprint !== fingerprint) return null;
        // Last, after every other read: the locator still names the file that was hashed.
        if (await identityAt(roots.projectRoot, locator) !== copy.identity) return null;
        return { expected, measured: copy.measured };
      } catch {
        return null;
      }
    },
  };
}

async function readRecord(path: string): Promise<Record<string, unknown> | null> {
  try {
    const handle = await open(path, READ);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_RECORD_BYTES) return null;
      return JSON.parse(await handle.readFile("utf8")) as Record<string, unknown> | null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/**
 * The import this pick restored. Several imports may share a media reference
 * (#1016): the relink record's name says which one. If they hold different
 * content, the clip's reference cannot say which it used, so none is trusted.
 */
async function findReceipt(stateRoot: string, projectId: string, mediaReferenceId: string, relinkId: string) {
  const folder = join(stateRoot, "receipts");
  const matches = [];
  for (const name of (await readdir(folder)).filter((item) => /^[0-9a-f-]{36}\.json$/u.test(item))) {
    const record = await readRecord(join(folder, name));
    const result = record?.result as Record<string, unknown> | undefined;
    if (result?.projectId !== projectId || result.mediaReferenceId !== mediaReferenceId.toLowerCase()) continue;
    const { projectRelativeLocator: locator, importId, contentHash, sizeBytes } = result;
    if (typeof locator !== "string" || !LOCATOR.test(locator) || `${String(importId)}.json` !== name ||
        typeof contentHash !== "string" || !HASH.test(contentHash) || typeof sizeBytes !== "number") return null;
    matches.push({ locator, importId: String(importId), fingerprint: record?.fingerprint, expected: { contentHash, sizeBytes } });
  }
  const [any] = matches;
  if (!any || matches.some(({ expected }) => expected.contentHash !== any.expected.contentHash ||
      expected.sizeBytes !== any.expected.sizeBytes)) return null;
  const relinks = await readdir(join(stateRoot, "relinks"));
  const restored = matches.filter(({ importId }) => relinks.some((name) => name.startsWith(`${importId}.${relinkId}.`)));
  return restored.length === 1 ? restored[0]! : null; // each pick has its own ID and restores one import
}

/** The worker's `ino,size,mtime_ns` as exact decimal text; BigInt, never a lossy number. */
function identityText(info: { ino: bigint; size: bigint; mtimeNs: bigint }): string {
  return [info.ino, info.size, info.mtimeNs].map(String).join(",");
}

/** Walk below the project root one segment at a time, refusing any link on the way. */
async function identityAt(root: string, locator: string): Promise<string | null> {
  let path = root;
  const segments = locator.split("/");
  for (const [index, segment] of segments.entries()) {
    path = join(path, segment);
    const info = await lstat(path, { bigint: true });
    if (index === segments.length - 1) return info.isFile() ? identityText(info) : null;
    if (!info.isDirectory()) return null;
  }
  return null;
}

async function measure(root: string, locator: string) {
  const handle = await open(join(root, locator), READ);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n) return null;
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(1 << 20);
    let sizeBytes = 0;
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, sizeBytes);
      if (bytesRead === 0) break;
      hash.update(chunk.subarray(0, bytesRead));
      sizeBytes += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (identityText(after) !== identityText(before) || after.ctimeNs !== before.ctimeNs) return null;
    return { identity: identityText(before), measured: { contentHash: `sha256:${hash.digest("hex")}`, sizeBytes } };
  } finally {
    await handle.close();
  }
}
