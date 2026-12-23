import { promisify } from "node:util";
import { constants, zstdCompress, zstdDecompress } from "node:zlib";

import type { SqlClient } from "@vera/project-authorization";

import { ProjectDocumentError, sha256 } from "./model.js";

/** See docs/design/2031-version-storage.md. */
export interface StoredVersion {
  readonly content_digest: string;
  /** The whole script, or null when this version is stored as a difference. */
  readonly document_json: string | null;
  readonly document_delta: Uint8Array | null;
  readonly base_revision: string | null;
}
export type OpenedVersion<R extends StoredVersion> = Omit<R, "document_json"> & { document_json: string };

/** Select these from `stt_document_revisions r` for anything passed to SavedVersions. */
export const STORED_VERSION_COLUMNS =
  "r.content_digest,r.document_json,r.document_delta,r.base_revision::text AS base_revision";

/** Larger scripts are always stored in full. */
export const MAX_UNPACKED_BYTES = 32 * 1024 * 1024;

export const damagedVersion = (): ProjectDocumentError =>
  new ProjectDocumentError("service_unavailable", 503, { operationCode: "SAVED_VERSION_DAMAGED" });

const decompress = promisify(zstdDecompress) as (
  frame: Uint8Array, options: { dictionary: Uint8Array; maxOutputLength: number }) => Promise<Buffer>;

const compress = promisify(zstdCompress) as (
  text: Uint8Array, options: { dictionary: Uint8Array; params: Record<number, number> }) => Promise<Buffer>;

/** The text as its difference from a full copy, or undefined when a full copy should be stored instead:
 * the difference is large, or does not give back exactly this text. */
export async function packVersion(text: string, base: string, digest: string): Promise<Buffer | undefined> {
  const bytes = Buffer.from(text), dictionary = Buffer.from(base);
  // zstd's default tables cover only about the last 1 MB of the full copy, so longer scripts would hardly shrink.
  const size = Math.min(27, Math.max(18, Math.ceil(Math.log2(bytes.length + dictionary.length + 1))));
  try {
    const delta = await compress(bytes, { dictionary, params: {
      [constants.ZSTD_c_compressionLevel]: 3, [constants.ZSTD_c_windowLog]: size,
      [constants.ZSTD_c_hashLog]: size - 2, [constants.ZSTD_c_chainLog]: size - 2,
    } });
    return delta.length <= bytes.length / 16 && await unpackVersion(delta, dictionary, digest) === text ? delta : undefined;
  } catch { return undefined; }
}

/** The packed text, or undefined when it is not exactly the text with this digest.
 * zstd accepts most damaged frames, so only the digest proves the result. */
export async function unpackVersion(delta: Uint8Array, base: Uint8Array, digest: string): Promise<string | undefined> {
  try {
    const text = (await decompress(delta, { dictionary: base, maxOutputLength: MAX_UNPACKED_BYTES })).toString("utf8");
    return sha256(text) === digest ? text : undefined;
  } catch { return undefined; }
}

/** Opens one project's stored versions inside the caller's authorized transaction.
 * Reads at most one other row per version, and only once for neighbours that share it. */
export class SavedVersions {
  private base: { readonly revision: string; readonly bytes: Buffer } | undefined;
  constructor(private readonly db: SqlClient, private readonly projectId: string) {}

  /** A full copy is returned as stored and its caller checks the digest. A difference is always checked here. */
  async open<R extends StoredVersion>(row: R): Promise<OpenedVersion<R>> {
    if (row.document_json !== null) return { ...row, document_json: row.document_json };
    if (!row.document_delta || row.base_revision === null) throw damagedVersion();
    const text = await unpackVersion(row.document_delta, await this.fullCopy(row.base_revision), row.content_digest);
    if (text === undefined) throw damagedVersion();
    return { ...row, document_json: text };
  }

  private async fullCopy(revision: string): Promise<Buffer> {
    if (this.base?.revision !== revision) {
      const { rows } = await this.db.query<{ document_json: string | null; content_digest: string }>(
        "SELECT document_json,content_digest FROM stt_document_revisions WHERE project_id=$1 AND revision=$2",
        [this.projectId, revision],
      );
      const text = rows[0]?.document_json;
      if (typeof text !== "string" || sha256(text) !== rows[0]?.content_digest) throw damagedVersion();
      this.base = { revision, bytes: Buffer.from(text) };
    }
    return this.base.bytes;
  }
}
