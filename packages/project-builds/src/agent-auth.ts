import {
  ProjectAuthError,
  type ProjectAuthorizationService,
  type SqlClient, type SqlPool,
} from "@vera/project-authorization";

import {
  AGENT_PROTOCOL_VERSION,
  currentCredentialStamp, type CredentialStamp,
  type BuildClock,
  isAgentToken,
  sameDigest,
  tokenDigest,
  validProjectUuid,
} from "./pairing.js";

export class AgentAuthenticationError extends Error {
  override readonly name = "AgentAuthenticationError";
  readonly code = "agent_authentication_required";
  readonly status = 401;
  constructor() { super("agent_authentication_required"); }
}

export interface AgentPairingRow extends CredentialStamp {
  offer_generation: number | null;
  offer_admission: string | null;
  created_by: string;
  protocol_version: string;
  revoked_at: Date | string | null;
}

interface AgentRow extends AgentPairingRow {
  id: string;
  credential_digest: string;
  credential_version: string | number;
}

/** Pairing validity common to live agent requests and stored inventory selection. */
export function isCurrentAgentPairing(
  authorization: ProjectAuthorizationService, agent: AgentPairingRow,
  decision: Awaited<ReturnType<ProjectAuthorizationService["authorizeInTransaction"]>>,
): boolean {
  return agent.revoked_at === null && agent.protocol_version === AGENT_PROTOCOL_VERSION &&
    currentCredentialStamp(authorization, agent, decision) &&
    (!authorization.sharedCatalog || (agent.catalog_generation === agent.offer_generation &&
      agent.admission_generation === agent.offer_admission));
}

/** Not a SuiteIdentityPort and never an authorization to edit a project. */
export interface AgentCredentialInput {
  readonly supportsUpdatePlan?: true;
  readonly supportsUpdateApply?: true;
  readonly projectId: unknown;
  readonly agentToken: unknown;
  readonly credentialVersion: unknown;
}

export interface AssignedJobNotice {
  readonly jobId: string;
  readonly status: "queued" | "leased" | "running" | "waiting_reconcile";
  readonly leaseEpoch: number;
  readonly leaseExpiresAt: string | null;
}

export class ProjectAgentAuthenticationService {
  constructor(
    private readonly pool: SqlPool,
    private readonly authorization: ProjectAuthorizationService,
    private readonly clock: BuildClock = () => new Date(),
  ) {}

  /** Reauthenticate every call, holding a lock through the scoped operation. */
  /** Internal server-side transactional seam. Never expose the SQL callback on HTTP. */
  async withAuthenticatedAgent<T>(
    input: AgentCredentialInput,
    action: (db: SqlClient, agentId: string, now: string) => Promise<T>,
    options: { jobId?: string; delivery?: boolean } = {},
  ): Promise<T> {
    if (!validProjectUuid(input.projectId) || !isAgentToken(input.agentToken, "sttag_") ||
        typeof input.credentialVersion !== "number" ||
        !Number.isSafeInteger(input.credentialVersion) || input.credentialVersion <= 0) {
      throw new AgentAuthenticationError();
    }
    const digest = tokenDigest(input.agentToken);
    const now = this.clock();
    if (!Number.isFinite(now.getTime())) throw new Error("invalid_service_clock");
    const db = await this.pool.connect();
    try {
      await db.query(options.delivery ? "BEGIN ISOLATION LEVEL READ COMMITTED" : "BEGIN ISOLATION LEVEL SERIALIZABLE");
      try {
        const readAgent = (lock: boolean) => db.query<AgentRow>(
          "SELECT a.id,o.created_by,a.credential_digest,a.credential_version," +
            "a.protocol_version,a.revoked_at,a.catalog_generation,a.admission_generation::text," +
            "o.catalog_generation AS offer_generation,o.admission_generation::text AS offer_admission " +
            "FROM stt_project_build_agents a " +
            "JOIN stt_build_pairing_offers o ON o.id=a.pairing_offer_id " +
            "AND o.project_id=a.project_id " +
            "WHERE a.project_id=$1 AND a.credential_digest=$2" + (lock ? (options.delivery ? " FOR SHARE OF a" : " FOR UPDATE OF a") : ""),
          [input.projectId, digest],
        );
        const candidate = (await readAgent(false)).rows[0];
        if (!candidate) throw new AgentAuthenticationError();
        if (this.authorization.sharedCatalog && options.jobId !== undefined) {
          // Discover the immutable submitter before locking either participant
          // or any dispatch/agent row; catalog writers use the same order.
          const submitter = (await db.query<{ submitted_by: string }>(
            "SELECT submitted_by FROM stt_build_submissions WHERE project_id=$1 AND id=$2",
            [input.projectId, options.jobId],
          )).rows[0];
          const ids = [...new Set([candidate.created_by, ...(submitter ? [submitter.submitted_by] : [])])];
          await db.query("SELECT user_id FROM public.lock_authoring_memberships($1,$2::uuid[])", [input.projectId, ids]);
        }
        let decision;
        try {
          decision = await this.authorization.authorizeInTransaction(db, input.projectId,
            { principalKind: "user", principalId: candidate.created_by }, "manage_settings");
        } catch (error) {
          if (error instanceof ProjectAuthError && error.status === 403) {
            throw new AgentAuthenticationError();
          }
          throw error;
        }
        const agent = (await readAgent(true)).rows[0];
        if (!agent || agent.id !== candidate.id || agent.created_by !== candidate.created_by ||
            !sameDigest(digest, agent.credential_digest) ||
            Number(agent.credential_version) !== input.credentialVersion ||
            !isCurrentAgentPairing(this.authorization, agent, decision)) {
          throw new AgentAuthenticationError();
        }
        const result = await action(db, agent.id, now.toISOString());
        await db.query("COMMIT");
        return result;
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    } finally {
      db.release?.();
    }
  }

  /** Gate actual HTTP enqueue, not merely creation of a Response object. */
  async deliver(input: AgentCredentialInput, enqueue: () => void): Promise<void> {
    await this.withAuthenticatedAgent(input, () => {
      enqueue();
      return Promise.resolve();
    }, { delivery: true });
  }

  /** Reconnecting with a current credential needs no new offer or impersonation. */
  async heartbeat(input: AgentCredentialInput): Promise<{
    agentId: string; projectId: string; credentialVersion: number; authenticated: true;
  }> {
    return await this.withAuthenticatedAgent(input, async (db, agentId, now) => {
      await db.query(
        "UPDATE stt_project_build_agents SET last_heartbeat_at=$3 " +
          "WHERE project_id=$1 AND id=$2 AND revoked_at IS NULL",
        [input.projectId, agentId, now],
      );
      return {
        agentId, projectId: input.projectId as string,
        credentialVersion: input.credentialVersion as number, authenticated: true as const,
      };
    });
  }

  /** Poll is observational: assignment/epoch claims and stage effects belong to later phases. */
  async pollAssignedJobs(input: AgentCredentialInput): Promise<readonly AssignedJobNotice[]> {
    return await this.withAuthenticatedAgent(input, async (db, agentId, now) => {
      const rows = await db.query<{
        job_id: string; status: AssignedJobNotice["status"];
        lease_epoch: number | string; lease_expires_at: Date | string | null;
      }>(
        "SELECT job_id,status,lease_epoch,lease_expires_at FROM stt_build_dispatches " +
          "WHERE project_id=$1 AND assigned_agent_id=$2 " +
          "AND status IN ('queued','leased','running','waiting_reconcile') " +
          "AND (lease_expires_at IS NULL OR lease_expires_at > $3) " +
          "ORDER BY updated_at,job_id LIMIT 50",
        [input.projectId, agentId, now],
      );
      return rows.rows.map((row) => ({
        jobId: row.job_id,
        status: row.status,
        leaseEpoch: Number(row.lease_epoch),
        leaseExpiresAt: row.lease_expires_at === null ? null : new Date(row.lease_expires_at).toISOString(),
      }));
    });
  }
}
