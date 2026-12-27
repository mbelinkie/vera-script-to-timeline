/** Per-person Research reads for Compare, Keep and Update (#688). */
import type { PrincipalRef } from "@vera/contracts";
import { createResearchClient, ResearchReadError } from "@vera/contracts/research-clip-client";
import type { SqlPool } from "@vera/project-authorization";
import { ResearchReadDeniedError, type ResearchAuthorizedReadPort } from "@vera/project-documents";

import { readPrivateFile } from "./qa-identity.js";

/** One signed-in person and the credential Research itself issued to that person. */
export interface ResearchReader {
  readonly issuer: string;
  readonly subject: string;
  readonly bearer: string;
}
export interface ResearchReaders {
  readonly readers: readonly ResearchReader[];
  readonly url?: string;
}

export class ResearchReadersRefusal extends Error {
  override readonly name = "ResearchReadersRefusal";
  // Never name the path, a person or a credential.
  constructor() { super("unsafe Research readers configuration"); }
}

const MAX_READERS = 32;
const FIELDS = ["bearer", "issuer", "subject"];

function parseReader(value: unknown): ResearchReader {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ResearchReadersRefusal();
  const item = value as Record<string, unknown>;
  const text = (key: string): string => {
    const field = item[key];
    if (typeof field !== "string" || !/^[\x21-\x7e]{1,4096}$/u.test(field)) throw new ResearchReadersRefusal();
    return field;
  };
  if (Object.keys(item).sort().join() !== FIELDS.join()) throw new ResearchReadersRefusal();
  return { issuer: text("issuer"), subject: text("subject"), bearer: text("bearer") };
}

/** Load the private `{ version: 1, readers: [{ issuer, subject, bearer }] }` file once, at startup. */
export async function loadResearchReaders(
  path: string, repositoryRoots?: string | readonly string[],
): Promise<ResearchReader[]> {
  let root: unknown;
  try { root = JSON.parse(await readPrivateFile(path, repositoryRoots)) as unknown; }
  catch { throw new ResearchReadersRefusal(); }
  const value = root as { version?: unknown; readers?: unknown } | null;
  if (!value || typeof value !== "object" || Object.keys(value).sort().join() !== "readers,version" ||
      value.version !== 1 || !Array.isArray(value.readers) ||
      value.readers.length < 1 || value.readers.length > MAX_READERS) throw new ResearchReadersRefusal();
  const readers = (value.readers as unknown[]).map(parseReader);
  // Two people on one credential would let Research authorize the wrong person.
  if (new Set(readers.map(({ bearer }) => bearer)).size !== readers.length ||
      new Set(readers.map(({ issuer, subject }) => JSON.stringify([issuer, subject]))).size !== readers.length) {
    throw new ResearchReadersRefusal();
  }
  return readers;
}

/**
 * Every read is a fresh Research GET with the asking person's own credential, so
 * Research decides access each time. Nobody ever borrows another credential:
 * a person without one is refused before Research is contacted.
 */
/** Each person's own Research client, never another person's and never the host's. */
export function researchClientFor(config: ResearchReaders, pool: SqlPool, request?: typeof fetch):
  (principal: PrincipalRef) => Promise<ReturnType<typeof createResearchClient>> {
  const clients = config.readers.map(({ issuer, subject, bearer }) => ({
    issuer, subject, client: createResearchClient({
      bearer, ...(config.url === undefined ? {} : { url: config.url }), ...(request ? { request } : {}),
    }),
  }));
  return async (principal: PrincipalRef) => {
    if (principal.principalKind !== "user") throw new ResearchReadDeniedError();
    const db = await pool.connect();
    try {
      const { rows } = await db.query<{ issuer: string; subject: string }>(
        "SELECT issuer,subject FROM vera_identity_actors WHERE id=$1 AND disabled_at IS NULL",
        [principal.principalId],
      );
      const person = rows[0];
      const match = person && clients.find(item => item.issuer === person.issuer && item.subject === person.subject);
      if (!match) throw new ResearchReadDeniedError();
      return match.client;
    } finally {
      db.release?.();
    }
  };
}

export function createResearchReaderPort(
  config: ResearchReaders, pool: SqlPool, request?: typeof fetch,
): ResearchAuthorizedReadPort {
  const clientFor = researchClientFor(config, pool, request);
  return {
    async readCurrentClip(principal, researchProjectId, clipId) {
      const client = await clientFor(principal);
      try {
        return await client.clip(researchProjectId, clipId);
      } catch (error) {
        if (error instanceof ResearchReadError && (error.status === 401 || error.status === 403)) {
          throw new ResearchReadDeniedError();
        }
        throw error;
      }
    },
  };
}
