import { standaloneClipSoundOwnerV2 } from "@vera/contracts/authoring-v2-rows";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { fingerprint, ProjectDocumentError } from "./model.js";

// Proof is process-local, short lived and scoped to one exact saved revision and
// candidate. It is never a browser-supplied flag. CAS still checks the current
// head and normal service authorization still checks the writer's permissions.
const admissions = new Map<string, number>();
const ttlMs = 120_000;
const maximumAdmissions = 512;

function content(document: ScriptDocumentV2) {
  const rest: Partial<ScriptDocumentV2> = { ...document };
  delete rest.liveHeadSequence;
  delete rest.liveStateVector;
  delete rest.liveContentHash;
  return rest;
}

function key(revision: number, previous: ScriptDocumentV2, next: ScriptDocumentV2): string {
  return fingerprint({ revision, previous: content(previous), next: content(next) });
}

/** Existing bound standalone owners can only become audible through verified
 * command preparation. Initial binding and transfers are separate operations. */
export function enablesStandaloneClipSound(previous: ScriptDocumentV2, next: ScriptDocumentV2): boolean {
  for (const row of next.activeDraft.blocks) {
    if (row.type !== "visual_only" || row.payload.audioPolicy === "mute") continue;
    const before = standaloneClipSoundOwnerV2(previous, row.id, row.payload.payloadId);
    if (before && before.payload.audioPolicy !== row.payload.audioPolicy) return true;
  }
  return false;
}

export function admitVerifiedStandaloneClipSound(revision: number, previous: ScriptDocumentV2, next: ScriptDocumentV2): void {
  if (!enablesStandaloneClipSound(previous, next)) return;
  const now = Date.now();
  for (const [id, expiry] of admissions) if (expiry <= now) admissions.delete(id);
  while (admissions.size >= maximumAdmissions) admissions.delete(admissions.keys().next().value!);
  admissions.set(key(revision, previous, next), now + ttlMs);
}

export function assertStandaloneClipSoundWrite(revision: number, previous: ScriptDocumentV2, next: ScriptDocumentV2): void {
  if (!enablesStandaloneClipSound(previous, next)) return;
  if ((admissions.get(key(revision, previous, next)) ?? 0) <= Date.now())
    throw new ProjectDocumentError("invalid_request", 400, { operationCode: "CLIP_SOUND_COMMAND_REQUIRED" });
}
