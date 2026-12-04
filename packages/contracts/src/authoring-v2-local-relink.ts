import type {
  NarratedVisualPayloadV2, ScriptDocumentV2, StandaloneVisualPayloadV2,
} from "./generated/contracts-v2.js";

/**
 * Find original for a local import (#945, S03 D156).
 *
 * A Stash or script clip that uses a #381 local import keeps its
 * `media_reference`, payload identity and trim in the document. When the
 * project-owned copy has gone missing, the writer picks the file again. The
 * only identity evidence is the import receipt's SHA-256 and size: no original
 * file location is stored anywhere (privacy), and a filename never counts.
 *
 * A match is recorded as one row revision (one Undo entry) that leaves the
 * clip's identity and trim byte-identical. A different file, even with the
 * same name, is refused and the document is returned unchanged.
 *
 * Research clips (#84) are not handled here; they relink through Research.
 */

/** Fingerprint from the #381 `vera-local-import-result/v1` receipt. Never a path. */
export interface LocalImportFingerprintV2 {
  mediaReferenceId: string;
  contentHash: string;
  sizeBytes: number;
}

/** What the local companion measured from the bytes of the file the writer picked. */
export interface LocalFileCandidateV2 {
  contentHash: string;
  sizeBytes: number;
}

/** The top-level row (script or Stash) that owns the clip, and the clip's payload. */
export interface LocalFileRelinkTargetV2 {
  rowId: string;
  rowVersion: number;
  payloadId: string;
}

export interface LocalFileRelinkV2 {
  target: LocalFileRelinkTargetV2;
  fingerprint: LocalImportFingerprintV2;
  candidate: LocalFileCandidateV2;
}

export type LocalFileRelinkRefusalCodeV2 =
  | "content_mismatch"
  | "clip_not_found"
  | "not_a_local_file"
  | "stale_row";

export type LocalFileRelinkResultV2 =
  | { ok: true; document: ScriptDocumentV2; location: "script" | "stash" }
  | { ok: false; code: LocalFileRelinkRefusalCodeV2; message: string };

const HASH = /^sha256:[a-f0-9]{64}$/u;

export const LOCAL_FILE_MISMATCH_MESSAGE =
  "That file isn't the original: its content is different, even if the name matches. Nothing changed.";

const MESSAGES: Record<Exclude<LocalFileRelinkRefusalCodeV2, "content_mismatch">, string> = {
  clip_not_found: "That clip is no longer in the script or Stash. Nothing changed.",
  not_a_local_file: "That clip doesn't use this imported file. Nothing changed.",
  stale_row: "That clip changed since you started. Nothing changed; try again.",
};

type Visual = NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;
type Row = ScriptDocumentV2["activeDraft"]["blocks"][number];

function refuse(code: LocalFileRelinkRefusalCodeV2): LocalFileRelinkResultV2 {
  return { ok: false, code, message: code === "content_mismatch" ? LOCAL_FILE_MISMATCH_MESSAGE : MESSAGES[code] };
}

/** True when the single base slot is the exact mirror of an attached clip (the clip row stays authoritative). */
function isAttachedMirror(row: Row, slotPayload: unknown): boolean {
  if (row.type !== "narration" || !row.attachedFootage) return false;
  const slots = row.primaryVisualSequence?.slots ?? [];
  const only = slots.length === 1 ? slots[0] : undefined;
  if (!only || only.kind !== "content" || only.payload !== slotPayload) return false;
  const clip = row.attachedFootage.clip.payload;
  return only.payload.kind === "visual" && JSON.stringify(only.payload.source) === JSON.stringify(clip.source) &&
    only.payload.pictureKind === clip.pictureKind;
}

/** Every visual payload a row owns: attached clip, primary slots, overlays, extra wordless visuals and visuals waiting for Attach to words. */
function* rowVisuals(row: Row): Generator<{ payload: Visual; research: boolean; attachedClip?: true }> {
  if (row.type === "visual_only") {
    yield { payload: row.payload, research: Boolean(row.researchClip || row.frameBinding) };
    for (const extra of row.additionalVisuals ?? []) {
      yield { payload: extra.payload, research: Boolean(extra.researchClip || extra.frameBinding) };
    }
    return;
  }
  if (row.type !== "narration") return;
  const clip = row.attachedFootage?.clip;
  if (clip) {
    yield { payload: clip.payload, research: Boolean(clip.researchClip || clip.frameBinding), attachedClip: true };
    for (const extra of clip.additionalVisuals ?? []) {
      yield { payload: extra.payload, research: Boolean(extra.researchClip || extra.frameBinding) };
    }
  }
  for (const slot of row.primaryVisualSequence?.slots ?? []) {
    if (slot.kind === "content" && slot.payload.kind === "visual" && !isAttachedMirror(row, slot.payload)) {
      yield { payload: slot.payload, research: Boolean(slot.payload.researchClip || slot.payload.frameBinding) };
    }
  }
  for (const waiting of row.unattachedVisuals ?? []) {
    yield { payload: waiting.payload, research: Boolean(waiting.payload.researchClip || waiting.payload.frameBinding) };
  }
  for (const overlay of row.overlayEvents) {
    yield { payload: overlay.payload, research: Boolean(overlay.payload.researchClip || overlay.payload.frameBinding) };
  }
}

/** Regenerate the primary-slot mirror of an attached clip from the authoritative clip row. */
function syncAttachedMirror(row: Row): void {
  if (row.type !== "narration" || !row.attachedFootage) return;
  const slots = row.primaryVisualSequence?.slots ?? [];
  const slot = slots.length === 1 ? slots[0] : undefined;
  if (!slot || slot.kind !== "content" || slot.payload.kind !== "visual") return;
  const clip = row.attachedFootage.clip;
  const selected = clip.visualOnlyTiming.selectedSourceRange;
  const mirror = slot.payload as Record<string, unknown>;
  mirror.pictureKind = clip.payload.pictureKind;
  mirror.source = structuredClone(clip.payload.source);
  if (clip.payload.framingPolicy === undefined) delete mirror.framingPolicy; else mirror.framingPolicy = clip.payload.framingPolicy;
  mirror.audioPolicy = clip.payload.audioPolicy === "quiet" ? "quiet" : "mute";
  for (const [key, value] of [["researchClip", clip.researchClip], ["frameBinding", clip.frameBinding]] as const) {
    if (value === undefined) delete mirror[key]; else mirror[key] = structuredClone(value);
  }
  if (selected) mirror.selectedSourceRange = structuredClone(selected); else delete mirror.selectedSourceRange;
  mirror.sourceUsage = selected ? { sourceInFrame: selected.startFrame } : null;
}

function findRow(document: ScriptDocumentV2, rowId: string): { row: Row; location: "script" | "stash" } | null {
  const active = document.activeDraft.blocks.find((row) => row.id === rowId);
  if (active) return { row: active, location: "script" };
  for (const bundle of document.stash ?? []) {
    const saved = bundle.rows.find((row) => row.id === rowId);
    if (saved) return { row: saved as Row, location: "stash" };
  }
  return null;
}

/** True only for exact receipt bytes: same SHA-256 and same size. */
export function localFileMatchesFingerprintV2(
  fingerprint: LocalImportFingerprintV2, candidate: LocalFileCandidateV2,
): boolean {
  return HASH.test(fingerprint.contentHash) && HASH.test(candidate.contentHash) &&
    Number.isSafeInteger(fingerprint.sizeBytes) && fingerprint.sizeBytes > 0 &&
    candidate.sizeBytes === fingerprint.sizeBytes && candidate.contentHash === fingerprint.contentHash;
}

/**
 * Relink one local-import clip to the file the writer found again. Pure: the
 * input document is never mutated, and every refusal leaves it untouched.
 */
export function relinkLocalFileV2(document: ScriptDocumentV2, relink: LocalFileRelinkV2): LocalFileRelinkResultV2 {
  const { target, fingerprint, candidate } = relink;
  const found = findRow(document, target.rowId);
  if (!found) return refuse("clip_not_found");
  const owned = [...rowVisuals(found.row)].find((item) => item.payload.payloadId === target.payloadId);
  if (!owned) return refuse("clip_not_found");
  const { payload, research } = owned;
  if (research || payload.source.kind !== "media_reference" ||
      (payload.pictureKind !== "clip" && payload.pictureKind !== "image") ||
      payload.source.mediaReferenceId.toLowerCase() !== fingerprint.mediaReferenceId.toLowerCase()) {
    return refuse("not_a_local_file");
  }
  if (found.row.version !== target.rowVersion || !Number.isSafeInteger(found.row.version + 1)) {
    return refuse("stale_row");
  }
  // Content is the only proof of identity; the name of the picked file is never consulted.
  if (!localFileMatchesFingerprintV2(fingerprint, candidate)) return refuse("content_mismatch");

  const updated = structuredClone(document);
  const row = findRow(updated, target.rowId)!.row;
  // One row revision is the single Undo entry. The clip's source, payload
  // identity and trim (sourceUsage, selectedSourceRange) are kept exactly.
  row.version++;
  return { ok: true, document: updated, location: found.location };
}

/** What the #381 `vera-local-import-result/v1` receipt reports for a finished import. */
export interface LocalImportReceiptV2 {
  mediaReferenceId: string;
  kind: "image" | "clip";
}

export interface LocalImportPlacementV2 {
  target: LocalFileRelinkTargetV2;
  receipt: LocalImportReceiptV2;
}

export type LocalImportPlacementResultV2 =
  | { ok: true; document: ScriptDocumentV2; location: "script" | "stash" }
  | { ok: false; code: Exclude<LocalFileRelinkRefusalCodeV2, "content_mismatch">; message: string };

/**
 * Place a #381 local import on a script or Stash visual (#945): the visual's
 * source becomes the receipt's `media_reference`, which is the binding a later
 * relink needs. It is the only way a local import enters a clip, so every
 * relinkable clip carries its receipt's media-reference ID. One row revision,
 * pure, and refused (document untouched) for Research, capture and graphic
 * visuals, or a stale row.
 */
export function placeLocalImportV2(
  document: ScriptDocumentV2, placement: LocalImportPlacementV2,
): LocalImportPlacementResultV2 {
  const { target, receipt } = placement;
  const found = findRow(document, target.rowId);
  const owned = found && [...rowVisuals(found.row)].find((item) => item.payload.payloadId === target.payloadId);
  if (!found || !owned) return refuse("clip_not_found") as LocalImportPlacementResultV2;
  // Only a footage clip can occupy an explicit note attachment.
  const placeable = owned.attachedClip
    ? ["unresolved_visual", "clip"] : ["unresolved_visual", "intentional_placeholder", "clip", "image"];
  if (owned.research || !placeable.includes(owned.payload.pictureKind) ||
      (owned.attachedClip && receipt.kind !== "clip")) {
    return refuse("not_a_local_file") as LocalImportPlacementResultV2;
  }
  if (found.row.version !== target.rowVersion || !Number.isSafeInteger(found.row.version + 1)) {
    return refuse("stale_row") as LocalImportPlacementResultV2;
  }
  const updated = structuredClone(document);
  const row = findRow(updated, target.rowId)!.row;
  const payload = [...rowVisuals(row)].find((item) => item.payload.payloadId === target.payloadId)!.payload;
  payload.pictureKind = receipt.kind === "image" ? "image" : "clip";
  payload.source = { kind: "media_reference", mediaReferenceId: receipt.mediaReferenceId };
  // A placeholder has no trim yet; a clip starts at the beginning of its file.
  const usage = payload as { sourceUsage?: { sourceInFrame: number } | null };
  if (receipt.kind === "clip" && "sourceUsage" in usage && !usage.sourceUsage) usage.sourceUsage = { sourceInFrame: 0 };
  syncAttachedMirror(row);
  row.version++;
  return { ok: true, document: updated, location: found.location };
}

/**
 * True when `relinked` is exactly what a successful relink of `original`
 * produces: one script or Stash row's revision advanced by one and nothing
 * else changed. The service checks this before it accepts an Undo.
 */
export function isLocalFileRelinkOfV2(original: ScriptDocumentV2, relinked: ScriptDocumentV2): boolean {
  const rows = (document: ScriptDocumentV2): Row[] => [
    ...document.activeDraft.blocks, ...(document.stash ?? []).flatMap((bundle) => bundle.rows as Row[]),
  ];
  const before = rows(original);
  const after = rows(relinked);
  if (before.length !== after.length) return false;
  const changed = after.filter((row, index) => before[index]?.id === row.id && before[index].version + 1 === row.version);
  if (changed.length !== 1) return false;
  const restored = structuredClone(relinked);
  const row = rows(restored).find((item) => item.id === changed[0]!.id)!;
  row.version--;
  return JSON.stringify(restored) === JSON.stringify(original);
}
