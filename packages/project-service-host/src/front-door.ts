import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { ProjectAuthError } from "@vera/project-authorization";
import type { BrowserAccountPort } from "./account-session.js";
import { readPrivateFile, type VerifiedCatalogIdentityPort } from "./qa-identity.js";

/**
 * Research #287: the only way a person reaches shared Authoring. Research checks the
 * browser and signs one short statement about it; the front door's design there
 * has the reasons. Nothing the browser wrote is ever read as an identity here.
 */
export const FRONT_DOOR_HEADER = "x-vera-front-door";
export const FRONT_DOOR_SESSION_ENDED_PATH = "/front-door/session-ended";
/** Research #1058: "does any script use this Library item?", with `?item=<id>`. */
export const FRONT_DOOR_ITEM_USE_PATH = "/front-door/library-item-use";
/** Research #1103: "who last changed the scripts this person may see?", with `?person=<id>`. */
export const FRONT_DOOR_LAST_CHANGES_PATH = "/front-door/last-changes";
export const FRONT_DOOR_WINDOW_MS = 30_000;

/** Proves to Research that this really is Authoring answering, not another program on its port. */
export const FRONT_DOOR_ANSWER_HEADER = "x-vera-front-door-answer";

/** `asset` is a page file and `control` is Research itself (a session ended, is an item used, or who changed what); neither speaks for a person. */
export type HandoverKind = "http" | "upgrade" | "asset" | "control";
export interface Handover {
  kind: HandoverKind;
  method: string;
  /** Exact request target, query included. */
  path: string;
  issuedAt: number;
  sessionId: string;
  /** The session's last possible moment, whatever happens. */
  expiresAt: number;
  /** Absent from `asset` and `control`. */
  personId?: string;
  csrfToken?: string;
}

const SECRET = /^[A-Za-z0-9_-]{43,128}$/u;
const PERSON = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const SESSION = /^[A-Za-z0-9_-]{43,64}$/u;
const CSRF = /^[A-Za-z0-9_-]{32,256}$/u;
const HEADER = /^v1\.([A-Za-z0-9_-]{1,8192})\.([A-Za-z0-9_-]{43})$/u;
const ITEM_USE = new RegExp(`^${FRONT_DOOR_ITEM_USE_PATH}\\?item=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$`, "iu");
const LAST_CHANGES = new RegExp(`^${FRONT_DOOR_LAST_CHANGES_PATH}\\?person=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$`, "u");
const isQuestion = (path = "") => [FRONT_DOOR_ITEM_USE_PATH, FRONT_DOOR_LAST_CHANGES_PATH].some(known => path.startsWith(known + "?"));
const KEYS = new Set(["kind", "method", "path", "issuedAt", "sessionId", "expiresAt", "personId", "csrfToken"]);

export class FrontDoorRefusal extends Error {
  override readonly name = "FrontDoorRefusal";
  constructor() { super("unsafe front-door configuration"); }
}

const signature = (secret: string, claims: string) =>
  createHmac("sha256", secret).update("vera-front-door/v1\n").update(claims).digest();
const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

/** Used by tests here; Research has its own copy of this format in apps/cloud-api/src/front-door/handover.ts. */
export function signHandover(secret: string, handover: Handover): string {
  const claims = Buffer.from(JSON.stringify(handover)).toString("base64url");
  return `v1.${claims}.${signature(secret, claims).toString("base64url")}`;
}

function openHandover(secret: string, header: string | null | undefined): Handover | undefined {
  const match = HEADER.exec(header ?? "");
  if (!match || !same(Buffer.from(match[2]!, "base64url"), signature(secret, match[1]!))) return undefined;
  let value: Partial<Handover>;
  try { value = JSON.parse(Buffer.from(match[1]!, "base64url").toString("utf8")) as Partial<Handover>; } catch { return undefined; }
  if (!value || typeof value !== "object" || Object.keys(value).some(key => !KEYS.has(key)) ||
      typeof value.method !== "string" || typeof value.path !== "string" ||
      !Number.isSafeInteger(value.issuedAt) || !Number.isSafeInteger(value.expiresAt) ||
      typeof value.sessionId !== "string" || !SESSION.test(value.sessionId)) return undefined;
  if (value.kind === "asset" || value.kind === "control") {
    if (value.personId !== undefined || value.csrfToken !== undefined) return undefined;
  } else if ((value.kind !== "http" && value.kind !== "upgrade") ||
      typeof value.personId !== "string" || !PERSON.test(value.personId) ||
      typeof value.csrfToken !== "string" || !CSRF.test(value.csrfToken)) return undefined;
  return value as Handover;
}

/** One owner-only file outside the checkout, holding nothing but the secret. */
export async function readFrontDoorSecret(path: string, repositoryRoots: readonly string[]): Promise<string> {
  const secret = (await readPrivateFile(path, repositoryRoots).catch(() => { throw new FrontDoorRefusal(); })).trim();
  if (!SECRET.test(secret)) throw new FrontDoorRefusal();
  return secret;
}

/** #793: its own key for contribution tokens, so the host needs no second secret. A changed
 * front-door secret only ends the views that are open; what each person reviewed is stored. */
export function contributionKey(secret: string): Uint8Array {
  return createHmac("sha256", secret).update("vera-contributions/v1").digest();
}

export interface FrontDoor {
  sessions: BrowserAccountPort;
  verifiedIdentity: VerifiedCatalogIdentityPort;
  /** Read before a body or a lease: does this exact request carry a current handover? */
  admits(incoming: IncomingMessage, kind: "http" | "upgrade", pageFile: boolean): boolean;
  /** Headers that answer the statement an admitted request arrived with. */
  answer(incoming: IncomingMessage): Record<string, string>;
  /** The session a signed control message ends, or undefined for anything else. */
  endedSession(request: Request): string | undefined;
  /** The Library item a signed control message asks about, or undefined for anything else. */
  askedItem(request: Request): string | undefined;
  /** The person whose Home a signed control message asks for, or undefined for anything else. */
  askedLastChanges(request: Request): string | undefined;
}

export function createFrontDoor(secret: string, now: () => number = Date.now): FrontDoor {
  if (!SECRET.test(secret) || new Set(secret).size < 16) throw new FrontDoorRefusal();
  // Never leaves this process, so no request can carry a bearer made with it.
  const internal = randomBytes(32);
  const bearerFor = (personId: string, sessionId: string) => `Bearer fd1.${personId}.${sessionId}.` +
    createHmac("sha256", internal).update(`${personId}\n${sessionId}`).digest("base64url");
  const ended = new Map<string, number>();
  const live = (handover: Handover) => handover.expiresAt > now() && !ended.has(handover.sessionId);
  const current = (header: string | null | undefined, kinds: readonly HandoverKind[], method: string, path: string) => {
    const handover = openHandover(secret, header);
    if (!handover || !kinds.includes(handover.kind) || handover.method !== method || handover.path !== path ||
        Math.abs(now() - handover.issuedAt) > FRONT_DOOR_WINDOW_MS) return undefined;
    return handover;
  };
  const asked = (request: Request, question: RegExp) => {
    const path = target(request), id = question.exec(path)?.[1];
    return request.method === "POST" && id && current(request.headers.get(FRONT_DOOR_HEADER), ["control"], "POST", path)
      ? id.toLowerCase() : undefined;
  };
  const target = (request: Request) => { const url = new URL(request.url); return url.pathname + url.search; };
  // A live connection asks again on every frame, long after its window. The
  // signature was checked when this exact upgrade arrived; only liveness can change.
  const upgrades = new WeakMap<Request, Handover>();
  const handoverOf = (request: Request): Handover | undefined => {
    const known = upgrades.get(request);
    if (known) return known;
    const handover = current(request.headers.get(FRONT_DOOR_HEADER), ["http", "upgrade"], request.method, target(request));
    if (handover?.kind === "upgrade") upgrades.set(request, handover);
    return handover;
  };
  const frontDoorOnly = () => Promise.reject(new ProjectAuthError("action_not_allowed", 403));
  return {
    sessions: {
      session: (request) => {
        const handover = handoverOf(request);
        return Promise.resolve(handover && live(handover) ? { sessionId: handover.sessionId,
          authorization: bearerFor(handover.personId!, handover.sessionId), csrfToken: handover.csrfToken! } : null);
      },
      signIn: frontDoorOnly,
      signOut: frontDoorOnly,
    },
    verifiedIdentity: {
      verifyCatalogPerson: (request) => {
        const bearer = request.headers.get("authorization") ?? "";
        const [, personId, sessionId] = /^Bearer fd1\.([0-9a-f-]{36})\.([A-Za-z0-9_-]{43,64})\.[A-Za-z0-9_-]{43}$/u.exec(bearer) ?? [];
        if (!personId || !sessionId || !same(Buffer.from(bearer), Buffer.from(bearerFor(personId, sessionId))) || ended.has(sessionId)) {
          return Promise.reject(new ProjectAuthError("authentication_required", 401));
        }
        return Promise.resolve({ personId });
      },
    },
    answer: (incoming) => ({ [FRONT_DOOR_ANSWER_HEADER]: createHmac("sha256", secret)
      .update("vera-front-door-answer/v1\n").update(String(incoming.headers[FRONT_DOOR_HEADER])).digest("base64url") }),
    admits: (incoming, kind, pageFile) => {
      const header = incoming.headers[FRONT_DOOR_HEADER];
      const kinds: HandoverKind[] = kind === "upgrade" ? ["upgrade"] :
        incoming.url === FRONT_DOOR_SESSION_ENDED_PATH || isQuestion(incoming.url) ? ["control"] : pageFile ? ["asset", "http"] : ["http"];
      const handover = typeof header === "string" ?
        current(header, kinds, incoming.method ?? "", incoming.url ?? "") : undefined;
      return handover !== undefined && (handover.kind === "control" || live(handover));
    },
    endedSession: (request) => {
      if (request.method !== "POST" || target(request) !== FRONT_DOOR_SESSION_ENDED_PATH) return undefined;
      const handover = current(request.headers.get(FRONT_DOOR_HEADER), ["control"], "POST", FRONT_DOOR_SESSION_ENDED_PATH);
      if (!handover) return undefined;
      for (const [id, until] of ended) if (until <= now()) ended.delete(id);
      // Kept until no handover for it could still be in date.
      ended.set(handover.sessionId, handover.expiresAt + FRONT_DOOR_WINDOW_MS);
      return handover.sessionId;
    },
    askedItem: (request) => asked(request, ITEM_USE),
    askedLastChanges: (request) => asked(request, LAST_CHANGES),
  };
}
