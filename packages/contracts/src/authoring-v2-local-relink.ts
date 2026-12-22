import type {
  NarratedVisualPayloadV2, NarrationBlockV2, ScriptDocumentV2, StandaloneVisualPayloadV2, VisualOnlyBlockV2,
} from "./generated/contracts-v2.js";

/**
 * Relink a local import (#945, S03 D156). A clip keeps its `media_reference`,
 * payload identity and trim while its project-owned copy is missing, so a
 * relink records one row revision (one Undo) and changes nothing else. The only
 * evidence is the import receipt's SHA-256 and size; names and locations are
 * never consulted. Research clips relink through Research (#84), not here.
 */
export interface LocalFileFingerprintV2 {
  contentHash: string;
  sizeBytes: number;
}

export interface LocalFileRelinkV2 {
  /** The top-level script or Stash row that owns the clip, and the clip's payload. */
  target: { rowId: string; rowVersion: number; payloadId: string };
  mediaReferenceId: string;
}

export type LocalFileRelinkResultV2 =
  | { ok: true; document: ScriptDocumentV2 }
  | { ok: false; code: keyof typeof LOCAL_FILE_RELINK_MESSAGES; message: string };

export const LOCAL_FILE_RELINK_MESSAGES = {
  content_mismatch: "That file isn't the original: its content is different, even if the name matches. Nothing changed.",
  not_restored: "That file wasn't accepted as the original. Nothing changed.",
  clip_not_found: "That clip is no longer in the script or Stash. Nothing changed.",
  not_a_local_file: "That clip doesn't use this imported file. Nothing changed.",
  stale_row: "That clip changed since you started. Nothing changed; try again.",
} as const;

type Row = ScriptDocumentV2["activeDraft"]["blocks"][number];
type Payload = NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;
/** Research provenance sits on the payload or, for wordless visuals, beside it. */
type Provenance = { researchClip?: unknown; frameBinding?: unknown; researchStill?: unknown; researchQuotePicture?: unknown };
interface OwnedVisual { payload: Payload; provenance: Provenance }

function wordless(row: VisualOnlyBlockV2): OwnedVisual[] {
  return [row, ...(row.additionalVisuals ?? [])].map((visual) => ({ payload: visual.payload, provenance: visual }));
}

function narrated(row: NarrationBlockV2): OwnedVisual[] {
  const payloads = [
    ...(row.primaryVisualSequence?.slots ?? []).flatMap((slot) =>
      slot.kind === "content" && slot.payload.kind === "visual" ? [slot.payload] : []),
    ...(row.unattachedVisuals ?? []).map((visual) => visual.payload),
    ...row.overlayEvents.map((overlay) => overlay.payload),
  ];
  return [
    ...(row.attachedFootage ? wordless(row.attachedFootage.clip) : []),
    ...payloads.map((payload) => ({ payload, provenance: payload })),
  ];
}

function findRow(document: ScriptDocumentV2, rowId: string): Row | undefined {
  const stashed = (document.stash ?? []).flatMap((bundle) => bundle.rows as Row[]);
  return [...document.activeDraft.blocks, ...stashed].find((row) => row.id === rowId);
}

const HASH = /^sha256:[a-f0-9]{64}$/u;

function sameContent(expected: LocalFileFingerprintV2, measured: LocalFileFingerprintV2): boolean {
  return HASH.test(expected.contentHash) && Number.isSafeInteger(expected.sizeBytes) && expected.sizeBytes > 0 &&
    measured.contentHash === expected.contentHash && measured.sizeBytes === expected.sizeBytes;
}

function refuse(code: keyof typeof LOCAL_FILE_RELINK_MESSAGES): LocalFileRelinkResultV2 {
  return { ok: false, code, message: LOCAL_FILE_RELINK_MESSAGES[code] };
}

/** Pure: the input document is never mutated, and a refusal returns no document. */
export function relinkLocalFileV2(
  document: ScriptDocumentV2, relink: LocalFileRelinkV2,
  /** From the private import receipt. */ expected: LocalFileFingerprintV2,
  /** Measured from the restored bytes. */ measured: LocalFileFingerprintV2,
): LocalFileRelinkResultV2 {
  const { target, mediaReferenceId } = relink;
  const row = findRow(document, target.rowId);
  if (row?.type !== "narration" && row?.type !== "visual_only") return refuse("clip_not_found");
  const visual = (row.type === "visual_only" ? wordless(row) : narrated(row))
    .find((item) => item.payload.payloadId === target.payloadId);
  if (!visual) return refuse("clip_not_found");
  const { payload, provenance } = visual;
  if (provenance.researchClip || provenance.frameBinding || provenance.researchStill || provenance.researchQuotePicture ||
      (payload.pictureKind !== "clip" && payload.pictureKind !== "image") || payload.source.kind !== "media_reference" ||
      payload.source.mediaReferenceId.toLowerCase() !== mediaReferenceId.toLowerCase()) {
    return refuse("not_a_local_file");
  }
  if (row.version !== target.rowVersion || !Number.isSafeInteger(row.version + 1)) return refuse("stale_row");
  if (!sameContent(expected, measured)) return refuse("content_mismatch");

  const updated = structuredClone(document);
  (findRow(updated, target.rowId) as NarrationBlockV2 | VisualOnlyBlockV2).version++;
  return { ok: true, document: updated };
}
