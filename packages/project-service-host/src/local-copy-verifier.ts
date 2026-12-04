import { createHash } from "node:crypto";
import { constants, type BigIntStats, type Stats } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";

import type { LocalCopyVerifier, LocalCopyMeasurement } from "@vera/project-documents";

/** Where the #381 worker keeps its private receipts and publishes project copies. */
export interface LocalCopyRoots {
  projectRoot: string;
  /** The worker's private state folder; its `receipts/` hold the import receipts. */
  stateRoot: string;
}

/** Test seam only: runs after the bytes are hashed and before the locator is re-resolved. */
export interface LocalCopyVerifierHooks {
  afterHash?: () => Promise<void>;
}

const MAX_RECEIPT_BYTES = 16_384; // same cap as the Python reader
const LOCATOR = /^Media\/Local (?:Images|Clips)\/[0-9a-f-]{36}\/[^/\\\0]+$/u;
const HASH = /^sha256:[a-f0-9]{64}$/u;
const IDENTITY = /"destinationIdentity":\[(\d+(?:,\d+){4})\]/u;

interface ReceiptFacts {
  locator: string;
  kind: "image" | "clip";
  importId: string;
  receiptFingerprint: unknown;
  expected: { contentHash: string; sizeBytes: number };
  /** Exact decimal text of the worker's `[dev, ino, size, mtime_ns, ctime_ns]`, never a lossy number. */
  destinationIdentity: string | null;
}

/**
 * Measures the project-owned copy of a #381 import the same way the Python
 * worker does: SHA-256 over every byte of the regular, single-link file at the
 * receipt's own project locator, opened without following links. Both the
 * expected SHA-256/size and the location come only from the private receipt
 * (matched by project and media-reference ID); nothing a caller sends is used.
 * The copy counts only if it is the worker's own publication (the receipt's
 * recorded file identity, or a write-once relink record for it), and only if,
 * after hashing, the locator still resolves without links to the very file
 * (device and inode) that was hashed. Returns null otherwise.
 */
export function createLocalCopyVerifier(roots: LocalCopyRoots, hooks: LocalCopyVerifierHooks = {}): LocalCopyVerifier {
  return {
    async receiptKind(projectId: string, mediaReferenceId: string): Promise<"image" | "clip" | null> {
      const receipts = join(roots.stateRoot, "receipts");
      let names: string[];
      try { names = await readdir(receipts); } catch { return null; }
      for (const name of names.filter((item) => item.endsWith(".json")).sort()) {
        const facts = await receiptFacts(join(receipts, name), projectId, mediaReferenceId);
        if (facts) return facts.kind;
      }
      return null;
    },
    async measure(projectId: string, mediaReferenceId: string): Promise<LocalCopyMeasurement | null> {
      const receipts = join(roots.stateRoot, "receipts");
      let names: string[];
      try { names = await readdir(receipts); } catch { return null; }
      for (const name of names.filter((item) => item.endsWith(".json")).sort()) {
        const facts = await receiptFacts(join(receipts, name), projectId, mediaReferenceId);
        if (!facts) continue;
        const measured = await hashCopy(roots, facts, hooks);
        return measured && { expected: facts.expected, measured };
      }
      return null;
    },
  };
}

async function receiptFacts(path: string, projectId: string, mediaReferenceId: string): Promise<ReceiptFacts | null> {
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_RECEIPT_BYTES) return null;
      const text = await handle.readFile("utf8");
      const record = JSON.parse(text) as { result?: Record<string, unknown>; fingerprint?: unknown };
      const result = record.result;
      if (!result || result.projectId !== projectId ||
          String(result.mediaReferenceId).toLowerCase() !== mediaReferenceId.toLowerCase()) return null;
      const { projectRelativeLocator: locator, importId, contentHash, sizeBytes } = result;
      if (typeof locator !== "string" || !LOCATOR.test(locator) || typeof importId !== "string" ||
          typeof contentHash !== "string" || !HASH.test(contentHash) ||
          typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) return null;
      const kind = locator.startsWith("Media/Local Images/") ? "image" : "clip";
      return { locator, kind, importId, receiptFingerprint: record.fingerprint, expected: { contentHash, sizeBytes }, destinationIdentity: IDENTITY.exec(text)?.[1] ?? null };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** Walk the locator below the project root one segment at a time, refusing any link on the way. */
async function resolveWithoutLinks(root: string, locator: string): Promise<{ dev: number | bigint; ino: number | bigint } | null> {
  let current = root;
  let last: Stats | BigIntStats | undefined;
  for (const segment of locator.split("/")) {
    current = join(current, segment);
    last = await lstat(current, { bigint: true });
    if (last.isSymbolicLink()) return null;
  }
  return last?.isFile() ? { dev: last.dev, ino: last.ino } : null;
}

async function hashCopy(
  roots: LocalCopyRoots, facts: ReceiptFacts, hooks: LocalCopyVerifierHooks,
): Promise<LocalCopyMeasurement["measured"] | null> {
  try {
    if (!await resolveWithoutLinks(roots.projectRoot, facts.locator)) return null;
    const handle = await open(join(roots.projectRoot, ...facts.locator.split("/")), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.nlink !== 1n) return null;
      const sha = createHash("sha256");
      let size = 0;
      const chunk = Buffer.allocUnsafe(1 << 20);
      for (;;) {
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, size);
        if (bytesRead === 0) break;
        sha.update(chunk.subarray(0, bytesRead));
        size += bytesRead;
      }
      await hooks.afterHash?.();
      const after = await handle.stat({ bigint: true });
      if (BigInt(size) !== after.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) return null;
      // The path must still name the file that was hashed, not a replacement put there meanwhile.
      const named = await resolveWithoutLinks(roots.projectRoot, facts.locator);
      if (!named || named.dev !== after.dev || named.ino !== after.ino) return null;
      const identity = [after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs].map(String).join(",");
      if (!await workerPublished(roots.stateRoot, facts, identity)) return null;
      return { contentHash: `sha256:${sha.digest("hex")}`, sizeBytes: size };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** True for the receipt's own recorded copy or a worker-journaled relink; a same-bytes stranger is not. */
async function workerPublished(stateRoot: string, facts: ReceiptFacts, identity: string): Promise<boolean> {
  if (facts.destinationIdentity === identity) return true;
  const name = `${facts.importId}.${createHash("sha256").update(`[${identity}]`).digest("hex").slice(0, 32)}.json`;
  try {
    const handle = await open(join(stateRoot, "relinks", name), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_RECEIPT_BYTES) return false;
      const text = await handle.readFile("utf8");
      const record = JSON.parse(text) as { importId?: unknown; receiptFingerprint?: unknown };
      return record.importId === facts.importId && record.receiptFingerprint === facts.receiptFingerprint && IDENTITY.exec(text)?.[1] === identity;
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}
