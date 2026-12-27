import type { ProjectAuthError } from "@vera/project-authorization";
import type { ProjectDocumentError } from "@vera/project-documents";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";

import type { AcceptedEdit, CollaborationError, LiveStatus } from "./service.js";

/**
 * Wire format: one binary message, a type number then its payload.
 * It carries the same Yjs sync and awareness payloads as y-websocket, plus an
 * explicit acknowledgement so a client can tell "sent" from "safely stored".
 */
export const MESSAGE = {
  /** Either side: "here is what I have" (a Yjs state vector). */
  stateVector: 0,
  /** Server to client: Yjs update to apply. */
  update: 1,
  /** Client to server: numbered Yjs update to store. */
  clientUpdate: 2,
  /** Either side: presence (y-protocols awareness update). Never stored. */
  awareness: 3,
  /** Server to client: sync status, and the highest client update number stored. */
  status: 4,
  /** Server to client: a client update was not stored. */
  refused: 5,
  /** Server to client: who is connected. */
  roster: 6,
  // 7 is the browser socket's heartbeat (browser-socket.ts).
  /** Server to client: a lock is about to take hold (true), or that is over (false). */
  lockPending: 8,
  /** Client to server: every edit made here has been sent, and no more will be. */
  lockReady: 9,
} as const;

export interface StatusMessage {
  status: LiveStatus;
  actorId: string;
  /** False for a read-only role, and for an Editor while the script is locked. */
  canEdit: boolean;
  /** Highest numbered update from this connection that is durably stored. */
  ackedSeq: number;
  /** A visible Draft row changed in the update just accepted by the service. */
  acceptedEdit?: AcceptedEdit;
}

export interface RefusedMessage {
  code: CollaborationError["code"] | ProjectAuthError["code"] | ProjectDocumentError["code"];
  seq: number;
}

export interface RosterEntry { actorId: string; canEdit: boolean; awarenessClientIds: number[] }

export type Message =
  | { type: "stateVector"; stateVector: Uint8Array; restoreRevision?: number }
  | { type: "update"; update: Uint8Array; restoreRevision?: number }
  | { type: "clientUpdate"; seq: number; update: Uint8Array; restoreRevision: number }
  | { type: "awareness"; update: Uint8Array }
  | { type: "status"; body: StatusMessage }
  | { type: "refused"; body: RefusedMessage }
  | { type: "roster"; body: RosterEntry[] }
  | { type: "lockPending"; body: { pending: boolean } }
  | { type: "lockReady" };

export function encodeMessage(message: Message): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE[message.type]);
  switch (message.type) {
    case "stateVector":
      encoding.writeVarUint8Array(encoder, message.stateVector);
      if (message.restoreRevision !== undefined) encoding.writeVarUint(encoder, message.restoreRevision);
      break;
    case "update":
      encoding.writeVarUint8Array(encoder, message.update);
      encoding.writeVarUint(encoder, message.restoreRevision ?? 0);
      break;
    case "clientUpdate":
      encoding.writeVarUint(encoder, message.seq);
      encoding.writeVarUint8Array(encoder, message.update);
      encoding.writeVarUint(encoder, message.restoreRevision);
      break;
    case "lockReady": break;
    case "awareness": encoding.writeVarUint8Array(encoder, message.update); break;
    default: encoding.writeVarString(encoder, JSON.stringify(message.body));
  }
  return encoding.toUint8Array(encoder);
}

function readRestoreRevision(decoder: decoding.Decoder): number {
  // Frames from older clients belong to the generation before the first Restore.
  const revision = decoding.hasContent(decoder) ? decoding.readVarUint(decoder) : 0;
  if (!Number.isSafeInteger(revision)) throw new Error("Invalid restore revision");
  return revision;
}

/** Returns null for anything malformed; callers drop it. */
export function decodeMessage(bytes: Uint8Array): Message | null {
  try {
    const decoder = decoding.createDecoder(bytes);
    const type = decoding.readVarUint(decoder);
    switch (type) {
      case MESSAGE.stateVector: {
        const stateVector = decoding.readVarUint8Array(decoder);
        return { type: "stateVector", stateVector, restoreRevision: readRestoreRevision(decoder) };
      }
      case MESSAGE.update: {
        const update = decoding.readVarUint8Array(decoder);
        return { type: "update", update, restoreRevision: readRestoreRevision(decoder) };
      }
      case MESSAGE.clientUpdate: {
        const seq = decoding.readVarUint(decoder);
        const update = decoding.readVarUint8Array(decoder);
        return { type: "clientUpdate", seq, update, restoreRevision: readRestoreRevision(decoder) };
      }
      case MESSAGE.awareness: return { type: "awareness", update: decoding.readVarUint8Array(decoder) };
      case MESSAGE.status: return { type: "status", body: JSON.parse(decoding.readVarString(decoder)) as StatusMessage };
      case MESSAGE.refused: return { type: "refused", body: JSON.parse(decoding.readVarString(decoder)) as RefusedMessage };
      case MESSAGE.roster: return { type: "roster", body: JSON.parse(decoding.readVarString(decoder)) as RosterEntry[] };
      case MESSAGE.lockPending: return { type: "lockPending", body: JSON.parse(decoding.readVarString(decoder)) as { pending: boolean } };
      case MESSAGE.lockReady: return { type: "lockReady" };
      default: return null;
    }
  } catch {
    return null;
  }
}

/** The Yjs client IDs named in a y-protocols awareness update. */
export function awarenessClientIds(update: Uint8Array): number[] | null {
  try {
    const decoder = decoding.createDecoder(update);
    const count = decoding.readVarUint(decoder);
    const ids: number[] = [];
    for (let index = 0; index < count; index += 1) {
      ids.push(decoding.readVarUint(decoder));
      decoding.readVarUint(decoder);
      decoding.readVarString(decoder);
    }
    return ids;
  } catch {
    return null;
  }
}
