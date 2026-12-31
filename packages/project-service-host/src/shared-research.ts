import { createHmac } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PrincipalRef } from "@vera/contracts";
import { createResearchClient, ResearchReadError } from "@vera/contracts/research-clip-client";
import type { SqlPool } from "@vera/project-authorization";
import { ResearchReadDeniedError, type ResearchAuthorizedReadPort } from "@vera/project-documents";
import type { AuthoringResearchCatalog } from "./authoring.js";
import { readRetainedResearchQuotePicture, retainResearchQuotePassage, retainResearchQuotePicture } from "./research-quote-picture-cache.js";

export const RESEARCH_CREDENTIAL_PATH = "/internal/authoring/v1/credential";
type SharedResearchCatalog = AuthoringResearchCatalog & Omit<ReturnType<typeof createResearchClient>, "setQuoteDisplayText">;

const proofWindowMs = 5_000;
const lastIssuedAt = new Map<string, number>();

async function nextIssuedAt(personId: string, admissionGeneration: string): Promise<number> {
  const key = JSON.stringify([personId, admissionGeneration]);
  for (;;) {
    const now = Date.now();
    const issuedAt = Math.max(now, (lastIssuedAt.get(key) ?? -1) + 1);
    const waitMs = issuedAt - now - proofWindowMs;
    if (waitMs <= 0) {
      lastIssuedAt.set(key, issuedAt);
      // Research also rejects proofs dated after its current clock.
      let untilIssued = issuedAt - Date.now();
      while (untilIssued > 0) {
        await delay(Math.min(untilIssued, proofWindowMs));
        untilIssued = issuedAt - Date.now();
      }
      if (untilIssued >= -proofWindowMs) return issuedAt;
    } else {
      await delay(Math.min(waitMs, proofWindowMs));
    }
  }
}

/** A numeric loopback origin also works in the Python cut worker and should be dedicated to this API. */
export function sharedResearchOrigin(value: string): string {
  const port = Number(/^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})$/u.exec(value)?.[1]);
  if (!(port >= 1024 && port <= 65535)) throw new Error("Invalid private Research origin.");
  return value;
}

export function createSharedResearchAccess(pool: SqlPool, url: string, secret: string) {
  const origin = sharedResearchOrigin(url);
  const unavailable = () => new ResearchReadError(503, "Private Research service is unavailable.");
  const denied = () => new ResearchReadError(403, "Research access was refused.");
  const generationFor = async (principal: PrincipalRef) => {
    if (principal.principalKind !== "user") return undefined;
    const db = await pool.connect();
    try {
      const { rows } = await db.query<{ generation: string }>(
        "SELECT u.admission_generation::text AS generation FROM public.users u " +
        "WHERE u.id=$1 AND NOT u.admission_disabled AND EXISTS " +
        "(SELECT 1 FROM public.project_members m WHERE m.user_id=u.id)", [principal.principalId],
      );
      return rows[0]?.generation;
    } finally { db.release?.(); }
  };
  const createCatalog = (personId: string, admissionGeneration: string): SharedResearchCatalog => {
    const currentBearer = async () => {
      if (await generationFor({ principalKind: "user", principalId: personId }) !== admissionGeneration) throw denied();
      const issuedAt = await nextIssuedAt(personId, admissionGeneration);
      const body = JSON.stringify({ personId, admissionGeneration, issuedAt });
      const proof = createHmac("sha256", secret).update("vera-authoring-research/v1\n").update(body).digest("base64url");
      const response = await fetch(origin + RESEARCH_CREDENTIAL_PATH, {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(3_000), body,
        headers: { "Content-Type": "application/json", "X-Vera-Authoring-Proof": proof },
      }).catch(() => { throw unavailable(); });
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401 || response.status === 403) throw denied();
      const bearer = response.headers.get("x-vera-research-credential");
      if (response.status !== 204 || !bearer || !/^[A-Za-z0-9._~-]{1,4096}$/u.test(bearer)) throw unavailable();
      return bearer;
    };
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Authoring has only Research reads and the exact-cut worker.
    const { setQuoteDisplayText, ...client } = createResearchClient({ url: origin, bearer: currentBearer });
    return {
      ...client,
      async quotePicture(projectId: string, quote: Parameters<typeof client.readQuotePicture>[1]) {
        const retained = await client.readQuotePicture(projectId, quote);
        if (!retained) return null;
        await retainResearchQuotePicture(retained.picture, retained.bytes);
        return retained.picture;
      },
      quoteThumbnail: (projectId: string, quote: Parameters<typeof client.readQuotePicture>[1], signal?: AbortSignal) =>
        client.readQuotePicture(projectId, quote, true, signal),
      async quotePassage(projectId: string, quote: Parameters<typeof client.readQuotePassage>[1]) {
        return retainResearchQuotePassage(await client.readQuotePassage(projectId, quote));
      },
      retainedQuotePicture: readRetainedResearchQuotePicture,
      clipAudioCredentials: { origin, currentBearer },
    };
  };
  const people = new Map<string, { generation: string; catalog: ReturnType<typeof createCatalog> }>();
  const accountResearchCatalog = async (principal: PrincipalRef) => {
    const generation = await generationFor(principal);
    if (generation === undefined) return undefined;
    const prior = people.get(principal.principalId);
    if (prior?.generation === generation) return prior.catalog;
    // An overlapping lookup from an older admission cannot replace the current catalog.
    if (prior && BigInt(prior.generation) > BigInt(generation)) return undefined;
    const catalog = createCatalog(principal.principalId, generation);
    people.set(principal.principalId, { generation, catalog });
    return catalog;
  };
  const researchFor = async (principal: PrincipalRef) => {
    const catalog = await accountResearchCatalog(principal);
    if (!catalog) throw denied();
    return catalog;
  };
  const researchChoiceReadPort: ResearchAuthorizedReadPort = {
    async readCurrentClip(principal, projectId, clipId) {
      try {
        return await (await researchFor(principal)).clip(projectId, clipId);
      } catch (error) {
        if (error instanceof ResearchReadError && (error.status === 401 || error.status === 403)) {
          throw new ResearchReadDeniedError();
        }
        throw error;
      }
    },
  };
  const readRoleChangedBy = async (projectId: string, principal: PrincipalRef, membershipVersion: number) =>
    (await researchFor(principal)).myRoleChangedBy(projectId, membershipVersion);
  return { accountResearchCatalog, researchChoiceReadPort, researchFor, readRoleChangedBy };
}
