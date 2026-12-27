import { randomUUID } from "node:crypto";

import type { AuthorizationDecisionRef, PrincipalRef } from "@vera/contracts";

import { allowedWhileArchived, canPerformProjectAction, type ProjectRole } from "./policy.js";

export interface SqlResult<R> { readonly rows: readonly R[] }
export interface SqlClient {
  query<R = Record<string, unknown>>(
    sql: string, parameters?: readonly unknown[],
  ): Promise<SqlResult<R>>;
  exec?(sql: string): Promise<unknown>;
  release?(): void;
}
export interface SqlPool { connect(): Promise<SqlClient> }

// Implemented by the existing suite identity, NOT by this package.
// Never implement authenticate() by trusting a user-submitted issuer/subject.
export interface SuiteIdentityPort {
  authenticate(request: Request): Promise<{
    readonly issuer: string;
    readonly subject: string;
  }>;
  /** Optional trusted directory; call only for identities from verified actor records.
   * Names are presentation metadata, never an authentication or authorization input. */
  displayNameFor?(issuer: string, subject: string): string | undefined | Promise<string | undefined>;
}

/** Shared presentation boundary for trusted identity directory values. */
export function normalizeTrustedDisplayName(value: unknown): string | undefined {
  if (typeof value !== "string" || /[\p{Cc}\p{Cf}]/u.test(value)) return undefined;
  const name = value.trim();
  if (!name || name.length > 100 ||
      /@|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/iu.test(name)) return undefined;
  return name;
}

/** Optional lookup only; callers must first authorize and select the exact actor records. */
export async function resolveTrustedDisplayName(
  identity: SuiteIdentityPort | undefined, issuer: string, subject: string,
): Promise<string | undefined> {
  try {
    return normalizeTrustedDisplayName(await identity?.displayNameFor?.(issuer, subject));
  } catch {
    // A directory failure must not disclose private identity details or prevent reads.
    return undefined;
  }
}

export class ProjectAuthError extends Error {
  override readonly name = "ProjectAuthError";
  constructor(
    readonly code: "authentication_required" | "action_not_allowed" | "script_locked" |
      "authorization_unavailable" | "version_conflict" |
      // Never 403: a build agent takes that to mean its pairing is dead.
      "project_archived",
    readonly status: 401 | 403 | 409 | 503,
  ) {
    super(code);
  }
}
// Raised when a SERIALIZABLE transaction is aborted (40001) or a deadlock
// victim is chosen (40P01). Consumers must retry the whole operation with
// bounded attempts and idempotent side effects.
export class ProjectSerializationConflictError extends Error {
  override readonly name = "ProjectSerializationConflictError";
  readonly retryable = true;
  constructor() {
    super("serialization_conflict");
  }
}
const denied = (): ProjectAuthError =>
  new ProjectAuthError("action_not_allowed", 403);
const unavailable = (error: unknown): ProjectAuthError =>
  error instanceof ProjectAuthError ? error :
    new ProjectAuthError("authorization_unavailable", 503);
function isSerializationConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === "40001" || code === "40P01";
}
const UUID = /^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/u;
function validUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}
function validIdentityPart(value: unknown): value is string {
  return typeof value === "string" &&
    value.length > 0 && value.length <= 1024 && value.trim() === value;
}
function userId(principal: PrincipalRef): string {
  if (principal.principalKind !== "user" || !validUuid(principal.principalId)) {
    throw denied();
  }
  return principal.principalId;
}
interface MembershipRow {
  role: ProjectRole;
  active: boolean;
  version: number;
  disabled_at: Date | string | null;
}
interface SessionRow {
  membership_version: number;
  catalog_generation?: number | null;
  admission_generation?: string | null;
  revoked_at: Date | string | null;
}

export function catalogProjectRole(role: unknown): ProjectRole | null {
  switch (role) {
    case "owner":
    case "administrator": return "producer";
    case "editor":
    case "researcher":
    case "viewer": return role;
    default: return null;
  }
}

interface CatalogMembershipRow {
  stored_role: string;
  generation: number;
  admission_generation: string;
}

/** A lock that is on. The name is there only while its owner is still a named member. */
export interface ScriptLock {
  readonly lockedBy: string;
  readonly lockedByName?: string;
  readonly lockedAt: string;
}
export interface ScriptLockState { readonly version: number; readonly lock?: ScriptLock }

function validAdmissionGeneration(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9][0-9]*)$/u.test(value) &&
    value.length <= 19 && BigInt(value) <= 9223372036854775807n;
}

/** A decision, and whether the catalog has archived the project (Research #286). */
export type ProjectDecision = AuthorizationDecisionRef & { readonly archived?: true };

export class ProjectAuthorizationService {
  constructor(private readonly pool: SqlPool, private readonly identity?: SuiteIdentityPort,
    readonly authorityMode: "development-qa" | "shared-catalog" = "development-qa") {}

  get sharedCatalog(): boolean { return this.authorityMode === "shared-catalog"; }

  private async resolveCatalogActor(subject: string): Promise<PrincipalRef> {
    // A person's first requests may arrive together and insert the same row.
    for (let attempt = 0; ; attempt++) {
      try { return await this.enrollCatalogActor(subject); }
      catch (error) {
        if (!(error instanceof ProjectSerializationConflictError) || attempt >= 2) throw error;
      }
    }
  }

  private async enrollCatalogActor(subject: string): Promise<PrincipalRef> {
    if (!validUuid(subject) || subject !== subject.toLowerCase()) {
      throw new ProjectAuthError("authentication_required", 401);
    }
    return await this.transaction(db => this.guard(async () => {
      const user = await db.query<{ id: string }>(
        "SELECT id FROM public.users WHERE id=$1 AND admission_disabled=false", [subject],
      );
      if (!user.rows[0]) throw denied();
      return await this.insertCatalogActor(db, subject);
    }));
  }

  private async insertCatalogActor(db: SqlClient, subject: string): Promise<PrincipalRef> {
    // No UPDATE, no bare-subject matching, and no adoption of even an exact
    // triple that existed before cutover.
    await db.query(
      "INSERT INTO vera_identity_actors(id,issuer,subject) VALUES($1,'vera-catalog',$1::uuid::text) " +
      "ON CONFLICT DO NOTHING", [subject],
    );
    const row = await db.query<{ id: string }>(
      "SELECT a.id FROM vera_identity_actors a WHERE a.id=$1 AND a.issuer='vera-catalog' " +
      "AND a.subject=a.id::text AND a.disabled_at IS NULL " +
      "AND NOT EXISTS (SELECT 1 FROM vera_archived_actors x WHERE x.actor_id=a.id)", [subject],
    );
    if (!row.rows[0]) throw denied();
    return { principalKind: "user", principalId: subject };
  }

  /** Called by an authorized build-request send holding both roster entries. */
  async resolveBuildRequestEditor(db: SqlClient, projectId: string, actorId: string): Promise<void> {
    let principal: PrincipalRef = { principalKind: "user", principalId: actorId };
    if (this.sharedCatalog) {
      const [member] = await this.activeMemberProjection(db, projectId, [actorId]);
      if (member?.role !== "editor") throw denied();
      principal = await this.insertCatalogActor(db, member.actorId);
    }
    const decision = await this.authorizeInTransaction(db, projectId, principal, "preview_build");
    if (decision.role !== "editor") throw denied();
  }

  private async catalogMembership(db: SqlClient, projectId: string, actorId: string,
    lock: boolean, participantIds: readonly string[], allowMissingParticipants: boolean): Promise<CatalogMembershipRow> {
    // Old actors and projects are never implicitly admitted on UUID equality.
    const eligible = await db.query<{ id: string }>(
      "SELECT a.id FROM vera_identity_actors a WHERE a.id=$1 AND a.issuer='vera-catalog' " +
      "AND a.subject=a.id::text AND a.disabled_at IS NULL " +
      "AND NOT EXISTS (SELECT 1 FROM vera_archived_actors x WHERE x.actor_id=a.id) " +
      "AND NOT EXISTS (SELECT 1 FROM vera_archived_projects x WHERE x.project_id=$2)",
      [actorId, projectId],
    );
    if (!eligible.rows[0]) throw denied();
    if (participantIds.length > 0) {
      if (!lock || participantIds.length > 100 || participantIds.some(id => !validUuid(id))) throw denied();
      const ids = [...new Set([actorId, ...participantIds])];
      const result = await db.query<CatalogMembershipRow & { user_id: string }>(
        "SELECT user_id,stored_role,generation,admission_generation::text FROM public.lock_authoring_memberships($1,$2::uuid[])",
        [projectId, ids],
      );
      const member = result.rows.find(row => row.user_id === actorId);
      if (!member || (!allowMissingParticipants && result.rows.length !== ids.length)) throw denied();
      return member;
    }
    const result = lock ? await db.query<CatalogMembershipRow>(
      "SELECT stored_role,generation,admission_generation::text FROM public.lock_authoring_membership($1,$2)",
      [projectId, actorId],
    ) : await db.query<CatalogMembershipRow>(
      "SELECT m.role AS stored_role,m.version AS generation,u.admission_generation::text " +
      "FROM public.project_members m JOIN public.users u ON u.id=m.user_id " +
      "JOIN public.projects p ON p.id=m.project_id " +
      "WHERE m.project_id=$1 AND m.user_id=$2 AND u.admission_disabled=false",
      [projectId, actorId],
    );
    const row = result.rows[0];
    if (!row) throw denied();
    return row;
  }

  /** Research #286. Always a statement of its own, after any catalog lock: the lock may
   * have waited for an archive, and only a new statement sees what that wrote. An older
   * SERIALIZABLE snapshot cannot get here, because archiving touches every member row. */
  private async catalogArchived(db: SqlClient, projectId: string): Promise<boolean> {
    const { rows } = await db.query<{ state: string }>(
      "SELECT state FROM public.projects WHERE id=$1", [projectId]);
    if (rows[0]?.state === "archived") return true;
    if (rows[0]?.state !== "active") throw denied();
    return false;
  }

  /** Project-scoped mention reads do not require Authoring actor enrollment. */
  async mentionTargetRows(db: SqlClient, projectId: string, after: string | null, limit: number):
    Promise<readonly { actor_id: string }[]> {
    const { rows } = await db.query<{ actor_id: string }>(
      this.sharedCatalog ?
        "SELECT m.user_id AS actor_id FROM public.project_members m JOIN public.users u ON u.id=m.user_id " +
        "WHERE m.project_id=$1 AND u.admission_disabled=false " +
        "AND ($2::uuid IS NULL OR m.user_id>$2) ORDER BY m.user_id LIMIT $3" :
        "SELECT m.actor_id FROM vera_project_members m JOIN vera_identity_actors a ON a.id=m.actor_id " +
        "WHERE m.project_id=$1 AND m.active=true AND a.disabled_at IS NULL " +
        "AND ($2::uuid IS NULL OR m.actor_id>$2) ORDER BY m.actor_id LIMIT $3",
      [projectId, after, limit],
    );
    return rows;
  }


  // Only pool acquisition failures are wrapped here; work() errors propagate
  // unchanged so consumer operations keep their own error contracts.
  private async withClient<T>(
    work: (db: SqlClient) => Promise<T>,
  ): Promise<T> {
    let db: SqlClient | undefined;
    try {
      db = await this.pool.connect();
    } catch (error) {
      throw unavailable(error);
    }
    try {
      return await work(db);
    } finally {
      db?.release?.();
    }
  }

  // Wraps failures of THIS service's own database work as 503 while letting
  // ProjectAuthError refusals pass through unchanged.
  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ProjectSerializationConflictError) throw error;
      if (isSerializationConflict(error)) {
        throw new ProjectSerializationConflictError();
      }
      throw unavailable(error);
    }
  }

  private async transaction<T>(
    work: (db: SqlClient) => Promise<T>,
  ): Promise<T> {
    return await this.withClient(async (db) => {
      try {
        await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      } catch (error) {
        throw unavailable(error);
      }
      try {
        const result = await work(db);
        try {
          await db.query("COMMIT");
        } catch (error) {
          if (isSerializationConflict(error)) {
            throw new ProjectSerializationConflictError();
          }
          throw unavailable(error);
        }
        return result;
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        if (isSerializationConflict(error)) {
          throw new ProjectSerializationConflictError();
        }
        throw error;
      }
    });
  }

  // Call ONLY with the trusted SuiteIdentityPort result; never with raw JSON.
  async resolveActor(verified: {
    readonly issuer: string;
    readonly subject: string;
  }): Promise<PrincipalRef> {
    if (!validIdentityPart(verified.issuer) ||
        !validIdentityPart(verified.subject)) {
      throw new ProjectAuthError("authentication_required", 401);
    }
    if (this.sharedCatalog) {
      if (verified.issuer !== "vera-catalog") throw new ProjectAuthError("authentication_required", 401);
      return await this.resolveCatalogActor(verified.subject);
    }
    // Reserved issuer can never be enrolled in isolated QA.
    if (verified.issuer === "vera-catalog") throw new ProjectAuthError("authentication_required", 401);
    return await this.withClient(async (db) =>
      await this.guard(async () => {
        const result = await db.query<{ id: string; disabled_at: string | null }>(
          "INSERT INTO vera_identity_actors(id,issuer,subject) VALUES($1,$2,$3) " +
          "ON CONFLICT(issuer,subject) DO UPDATE SET issuer=EXCLUDED.issuer " +
          "RETURNING id,disabled_at",
          [randomUUID(), verified.issuer, verified.subject],
        );
        const actor = result.rows[0];
        if (!actor || actor.disabled_at !== null) throw denied();
        return { principalKind: "user", principalId: actor.id };
      }));
  }

  async authenticateRequest(
    request: Request,
    identity: SuiteIdentityPort,
  ): Promise<PrincipalRef> {
    let verified: Awaited<ReturnType<SuiteIdentityPort["authenticate"]>>;
    try {
      verified = await identity.authenticate(request);
    } catch {
      throw new ProjectAuthError("authentication_required", 401);
    }
    return await this.resolveActor(verified);
  }

  private async check(
    db: SqlClient,
    projectId: string,
    principal: PrincipalRef,
    action: string,
    sessionId?: string,
    lock = false,
    participantIds: readonly string[] = [],
    allowMissingParticipants = false,
  ): Promise<ProjectDecision> {
    if (!validUuid(projectId)) throw denied();
    const actorId = userId(principal);
    let member: MembershipRow;
    let admissionGeneration: string | undefined;
    let archived = false;
    if (this.sharedCatalog) {
      const current = await this.catalogMembership(db, projectId, actorId, lock, participantIds, allowMissingParticipants);
      const role = catalogProjectRole(current.stored_role);
      if (!role || !Number.isSafeInteger(current.generation) || current.generation < 1 ||
          !validAdmissionGeneration(current.admission_generation)) throw denied();
      member = { role, active: true, version: current.generation, disabled_at: null };
      admissionGeneration = current.admission_generation;
      archived = await this.catalogArchived(db, projectId);
    } else {
      const result = await db.query<MembershipRow>(
        "SELECT m.role,m.active,m.version,a.disabled_at FROM vera_project_members m " +
        "JOIN vera_identity_actors a ON a.id=m.actor_id " +
        "WHERE m.project_id=$1 AND m.actor_id=$2" +
        (lock ? " FOR SHARE OF m, a" : ""),
        [projectId, actorId],
      );
      const local = result.rows[0];
      if (!local) throw denied();
      member = local;
      if (member.active !== true || member.disabled_at !== null) throw denied();
    }
    if (!canPerformProjectAction(member.role, action)) throw denied();
    if (archived && !allowedWhileArchived(action)) throw new ProjectAuthError("project_archived", 409);
    if (sessionId !== undefined) {
      if (!validUuid(sessionId)) throw denied();
      const session = await db.query<SessionRow>(
        (this.sharedCatalog ? "SELECT membership_version,revoked_at,catalog_generation,admission_generation::text " :
          "SELECT membership_version,revoked_at ") + "FROM vera_project_write_sessions " +
        "WHERE id=$1 AND project_id=$2 AND actor_id=$3" +
        // The shared login has no UPDATE on leases, so it cannot row-lock one.
        // Its removal authority is the catalog lock taken above; a lease is
        // immutable and is only ever deleted by the connection that owns it.
        (lock && !this.sharedCatalog ? " FOR SHARE" : ""),
        [sessionId, projectId, actorId],
      );
      const s = session.rows[0];
      if (!s || s.revoked_at !== null) throw denied();
      if (Number(s.membership_version) !== Number(member.version) ||
          (this.sharedCatalog && (s.catalog_generation !== member.version ||
            s.admission_generation !== admissionGeneration))) {
        // A real session whose membership changed since it was opened is a
        // recoverable conflict: the client should close it and open a fresh
        // one. Missing or revoked sessions are plain refusals.
        throw new ProjectAuthError("version_conflict", 409);
      }
    }
    // #2046: the one place every change to a script passes through.
    if (action === "edit_document" && !canPerformProjectAction(member.role, "lock_script")) {
      const { rows } = await db.query<{ locked: boolean }>(
        "SELECT locked FROM vera_script_locks WHERE project_id=$1" + (lock ? " FOR SHARE" : ""), [projectId]);
      if (rows[0]?.locked === true) throw new ProjectAuthError("script_locked", 403);
    }
    return {
      decisionId: randomUUID(),
      action,
      principal,
      projectId,
      role: member.role,
      membershipVersion: Number(member.version),
      ...(admissionGeneration !== undefined && { admissionGeneration }),
      ...(archived && { archived }),
      decidedAt: new Date().toISOString(),
      recheckMode: "every_request",
    };
  }

  // Structurally implements existing public-page-capture ProjectAuthorizationPort.
  // The API boundary MUST reauthenticate each request before calling this method.
  async authorize(
    projectId: string,
    principal: PrincipalRef,
    action: string,
  ): Promise<AuthorizationDecisionRef> {
    return await this.authorizeRequest(projectId, principal, action);
  }

  async authorizeRequest(
    projectId: string,
    principal: PrincipalRef,
    action: string,
    sessionId?: string,
  ): Promise<ProjectDecision> {
    return await this.withClient(async (db) =>
      await this.guard(async () =>
        await this.check(db, projectId, principal, action, sessionId)));
  }

  /** Hold the catalog locks through synchronous outbound enqueue. Never retry
   * after enqueue, even when COMMIT fails. The callback must not await I/O. */
  async withAuthorizedDelivery(
    projectId: string, principal: PrincipalRef, expected: Pick<ProjectDecision,
      "membershipVersion" | "admissionGeneration" | "role" | "archived">, enqueue: () => void,
    sessionId?: string,
  ): Promise<void> {
    await this.withClient(async (db) => {
      await this.guard(async () => { await db.query("BEGIN ISOLATION LEVEL READ COMMITTED"); });
      try {
        const current = await this.guard(() => this.check(db, projectId, principal,
          sessionId === undefined ? "view_document" : "work_beside_script", sessionId, true));
        if (current.membershipVersion !== expected.membershipVersion ||
            current.admissionGeneration !== expected.admissionGeneration ||
            current.role !== expected.role || current.archived !== expected.archived) throw new ProjectAuthError("version_conflict", 409);
        enqueue();
        await this.guard(async () => { await db.query("COMMIT"); });
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    });
  }

  // Same-transaction variant for consumers whose publish transaction runs on
  // the same PostgreSQL database (e.g. the capture commit flow). The check
  // takes FOR SHARE locks on the membership row inside the caller's
  // transaction, so a concurrent role change serializes after the caller's
  // publish commits instead of racing it.
  async authorizeInTransaction(
    db: SqlClient,
    projectId: string,
    principal: PrincipalRef,
    action: string,
  ): Promise<AuthorizationDecisionRef> {
    return await this.guard(async () =>
      await this.check(db, projectId, principal, action, undefined, true));
  }

  // Every persistence mutation in #380 must use the SAME db transaction.
  // The actor ID is explicit so consumers can stamp immutable attribution.
  // Failures of the consumer operation propagate unchanged; only this
  // service's own database failures become authorization_unavailable (503).
  async withAuthorizedMutation<T>(
    projectId: string,
    principal: PrincipalRef,
    action: string,
    operation: (db: SqlClient, actorId: string, decision: AuthorizationDecisionRef) => Promise<T>,
    sessionId?: string,
    participantIds: readonly string[] = [],
    // Used when an exact receipt may be replayed after a participant leaves.
    // The callback must authorize that participant before doing new work.
    options?: { allowMissingParticipants: boolean },
  ): Promise<T> {
    return await this.transaction(async (db) => {
      // #2046: this must be the transaction's first statement. Every Editor's save holds this table
      // (the check below), so the ones under way finish, later ones queue, and only then does this
      // transaction see the script. Any later, and a steady stream of saves makes it stale every time.
      if (action === "lock_script") await this.guard(() => db.query("LOCK TABLE vera_script_locks IN EXCLUSIVE MODE"));
      const decision = await this.guard(() =>
        this.check(db, projectId, principal, action, sessionId, true, participantIds,
          options?.allowMissingParticipants));
      return await operation(db, userId(principal), decision);
    });
  }

  // The same project/active/identity projection serves the confidential roster
  // and the bounded author attribution read. No identity claims leave this service.
  private async activeMemberProjection(db: SqlClient, projectId: string,
    actorIds?: readonly string[]): Promise<Array<{
      actorId: string; role: ProjectRole; membershipVersion: number; displayName?: string;
    }>> {
    if (this.sharedCatalog) {
      const { rows } = await db.query<{
        actor_id: string; role: string; version: number; display_name: string | null;
      }>(
        "SELECT m.user_id AS actor_id,m.role,m.version,u.display_name FROM public.project_members m " +
        "JOIN public.users u ON u.id=m.user_id WHERE m.project_id=$1 AND u.admission_disabled=false" +
        (actorIds === undefined ? "" : " AND m.user_id = ANY($2::uuid[])") + " ORDER BY m.user_id",
        actorIds === undefined ? [projectId] : [projectId, actorIds],
      );
      return rows.map(m => {
        const role = catalogProjectRole(m.role);
        if (!role) throw denied();
        const displayName = normalizeTrustedDisplayName(m.display_name);
        return { actorId: m.actor_id, role, membershipVersion: Number(m.version),
          ...(displayName !== undefined ? { displayName } : {}) };
      });
    }
    const result = await db.query<{
      actor_id: string; role: ProjectRole; version: number; issuer: string; subject: string;
    }>(
      "SELECT m.actor_id,m.role,m.version,a.issuer,a.subject FROM vera_project_members m " +
      "JOIN vera_identity_actors a ON a.id=m.actor_id " +
      "WHERE m.project_id=$1 AND m.active=true AND a.disabled_at IS NULL" +
      (actorIds === undefined ? "" : " AND m.actor_id = ANY($2::uuid[])") + " ORDER BY m.actor_id",
      actorIds === undefined ? [projectId] : [projectId, actorIds],
    );
    return await Promise.all(result.rows.map(async (m) => {
      const displayName = await resolveTrustedDisplayName(this.identity, m.issuer, m.subject);
      return { actorId: m.actor_id, role: m.role, membershipVersion: Number(m.version),
        ...(displayName !== undefined ? { displayName } : {}) };
    }));
  }

  /** Roster is confidential: authorize and read in the same transaction. */
  async listActiveProjectMembers(projectId: string, principal: PrincipalRef): Promise<Array<{
    actorId: string; role: ProjectRole; membershipVersion: number; displayName?: string;
  }>> {
    return await this.withAuthorizedMutation(projectId, principal, "manage_members", async (db) =>
      await this.activeMemberProjection(db, projectId));
  }

  /** Internal History projection ONLY. The caller must already have authorized
   * view_history in this transaction and verified the displayed page's authors.
   * Never expose this as a roster route or pass IDs supplied by the browser. */
  async historyAuthorNamesInTransaction(db: SqlClient, projectId: string,
    actorIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const ids = [...new Set(actorIds)];
    if ((!this.sharedCatalog && !this.identity?.displayNameFor) || ids.length === 0) return new Map();
    const members = await this.activeMemberProjection(db, projectId, ids);
    const names = new Map<string, string>();
    for (const member of members) {
      if (member.displayName !== undefined) names.set(member.actorId, member.displayName);
    }
    return names;
  }

  /** #1184: this member's own name, and who gave them the role they have now. The caller must
   * already have authorized the member. The shared catalog keeps no record of who changed a role
   * that this service may read yet (mbelinkie/vera-research-video-clips#1064), so there the second
   * name is left out and the notice says "A Producer". */
  async memberNames(projectId: string, principal: PrincipalRef, membershipVersion: number):
    Promise<{ displayName?: string; roleChangedBy?: string }> {
    const actorId = userId(principal);
    return await this.withClient(async (db) => await this.guard(async () => {
      const changed = this.sharedCatalog ? undefined : (await db.query<{ actor_id: string }>(
        "SELECT actor_id FROM vera_project_membership_audit WHERE project_id=$1 AND target_actor_id=$2 " +
        "AND membership_version=$3 AND change_kind='change'", [projectId, actorId, membershipVersion])).rows[0]?.actor_id;
      const names = await this.historyAuthorNamesInTransaction(db, projectId, [actorId, ...(changed ? [changed] : [])]);
      const displayName = names.get(actorId), roleChangedBy = changed && names.get(changed);
      return { ...(displayName !== undefined && { displayName }), ...(roleChangedBy !== undefined && { roleChangedBy }) };
    }));
  }

  /** Whether a script is locked, and by whom. The caller must already have authorized
   * view_document in this transaction, or deliver the answer only to people who may view. */
  async scriptLockInTransaction(db: SqlClient, projectId: string): Promise<ScriptLockState> {
    const { rows } = await db.query<{ locked: boolean; changed_by: string; changed_at: Date | string; version: number }>(
      "SELECT locked,changed_by,changed_at,version FROM vera_script_locks WHERE project_id=$1", [projectId]);
    const row = rows[0];
    if (!row) return { version: 0 };
    const version = Number(row.version);
    if (!row.locked) return { version };
    const name = (await this.historyAuthorNamesInTransaction(db, projectId, [row.changed_by])).get(row.changed_by);
    return { version, lock: { lockedBy: row.changed_by, lockedAt: new Date(row.changed_at).toISOString(),
      ...(name !== undefined && { lockedByName: name }) } };
  }

  /** Hold the lock row against every edit in flight before anything else in the transaction
   * is locked, so an edit is either stored before the change or refused after it. */
  async holdScriptLock(db: SqlClient, projectId: string): Promise<boolean> {
    const { rows } = await db.query<{ locked: boolean }>(
      "SELECT locked FROM vera_script_locks WHERE project_id=$1 FOR UPDATE", [projectId]);
    return rows[0]?.locked === true;
  }

  /** Only inside a transaction authorized for lock_script. */
  async changeScriptLock(db: SqlClient, projectId: string, actorId: string, locked: boolean): Promise<void> {
    await db.query("INSERT INTO vera_script_locks(project_id,locked,changed_by) VALUES($1,$2,$3) " +
      "ON CONFLICT(project_id) DO UPDATE SET locked=EXCLUDED.locked,changed_by=EXCLUDED.changed_by," +
      "changed_at=now(),version=vera_script_locks.version+1", [projectId, locked, actorId]);
  }

  // Trusted internal #380 new-project transaction ONLY. Never expose this
  // as an unauthenticated endpoint or use it against an existing project.
  async provisionFirstProducerInProjectTransaction(
    db: SqlClient,
    projectId: string,
    principal: PrincipalRef,
  ): Promise<void> {
    if (this.sharedCatalog || !validUuid(projectId)) throw denied();
    const actorId = userId(principal);
    await this.guard(async () => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [projectId]);
      const anyMember = await db.query<{ actor_id: string }>(
        "SELECT actor_id FROM vera_project_members WHERE project_id=$1 LIMIT 1",
        [projectId],
      );
      if (anyMember.rows.length) throw denied();
      await db.query(
        "INSERT INTO vera_project_members(project_id,actor_id,role) " +
        "VALUES($1,$2,'producer')",
        [projectId, actorId],
      );
      await db.query(
        "INSERT INTO vera_project_membership_audit" +
        "(id,project_id,actor_id,target_actor_id,old_role,new_role,change_kind,membership_version) " +
        "VALUES($1,$2,$3,$3,NULL,'producer','bootstrap',1)",
        [randomUUID(), projectId, actorId],
      );
    });
  }

  async openWriteSession(
    projectId: string,
    principal: PrincipalRef,
  ): Promise<string> {
    return await this.transaction(async (db) =>
      await this.guard(async () => {
        const decision = await this.check(
          db, projectId, principal, "work_beside_script", undefined, true,
        );
        const id = randomUUID();
        if (this.sharedCatalog) {
          await db.query(
            "INSERT INTO vera_project_write_sessions(id,project_id,actor_id,membership_version,catalog_generation,admission_generation) " +
            "VALUES($1,$2,$3,$4,$4,$5)",
            [id, projectId, userId(principal), decision.membershipVersion, decision.admissionGeneration],
          );
          return id;
        }
        await db.query(
          "INSERT INTO vera_project_write_sessions" +
          "(id,project_id,actor_id,membership_version) VALUES($1,$2,$3,$4)",
          // check() always stamps the version; the fallback can never be stored
          // because the column CHECK (membership_version > 0) rejects it.
          [id, projectId, userId(principal), decision.membershipVersion ?? 0],
        );
        return id;
      }));
  }

  /** Release a write session owned by a server-side connection. */
  async closeWriteSession(id: string): Promise<void> {
    await this.withClient(async (db) => {
      await db.query("DELETE FROM vera_project_write_sessions WHERE id=$1" +
        (this.sharedCatalog ? " AND catalog_generation IS NOT NULL" : ""), [id]);
    });
  }

  async changeMembership(
    projectId: string,
    principal: PrincipalRef,
    targetActorId: string,
    newRole: ProjectRole | null,
  ): Promise<number | null> {
    if (this.sharedCatalog || !validUuid(projectId) || !validUuid(targetActorId) ||
        (newRole !== null && !["producer","editor","researcher","viewer"].includes(newRole))) {
      throw denied();
    }
    return await this.transaction(async (db) =>
      await this.guard(async () => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [projectId]);
      await this.check(db, projectId, principal, "manage_members", undefined, true);
      const prior = await db.query<{
        role: ProjectRole; active: boolean; version: number;
      }>(
        "SELECT role,active,version FROM vera_project_members " +
        "WHERE project_id=$1 AND actor_id=$2 FOR UPDATE",
        [projectId, targetActorId],
      );
      const old = prior.rows[0];
      if ((!old || !old.active) && newRole === null) return null;
      if (old?.active === true && newRole === old.role) {
        return Number(old.version);
      }
      if (!old && newRole !== null) {
        // Granting requires a known actor; an unknown UUID is a refusal, not
        // a foreign-key failure.
        const target = await db.query<{ id: string }>(
          "SELECT id FROM vera_identity_actors WHERE id=$1",
          [targetActorId],
        );
        if (!target.rows[0]) throw denied();
      }
      if (old?.role === "producer" && old.active &&
          newRole !== "producer") {
        const count = await db.query<{ total: string }>(
          "SELECT count(*)::text AS total FROM vera_project_members " +
          "WHERE project_id=$1 AND role='producer' AND active=true",
          [projectId],
        );
        if (Number(count.rows[0]?.total) <= 1) throw denied();
      }
      let version: number;
      if (newRole === null) {
        const result = await db.query<{ version: number }>(
          "UPDATE vera_project_members SET active=false,version=version+1," +
          "changed_at=now() WHERE project_id=$1 AND actor_id=$2 " +
          "RETURNING version",
          [projectId, targetActorId],
        );
        version = Number(result.rows[0]?.version);
      } else {
        const result = await db.query<{ version: number }>(
          "INSERT INTO vera_project_members(project_id,actor_id,role) " +
          "VALUES($1,$2,$3) ON CONFLICT(project_id,actor_id) " +
          "DO UPDATE SET role=EXCLUDED.role,active=true," +
          "version=vera_project_members.version+1,changed_at=now() " +
          "RETURNING version",
          [projectId, targetActorId, newRole],
        );
        version = Number(result.rows[0]?.version);
      }
      // Invalidate already-open editing sessions in the SAME transaction.
      await db.query(
        "UPDATE vera_project_write_sessions SET revoked_at=now() " +
        "WHERE project_id=$1 AND actor_id=$2 AND revoked_at IS NULL",
        [projectId, targetActorId],
      );
      await db.query(
        "INSERT INTO vera_project_membership_audit" +
        "(id,project_id,actor_id,target_actor_id,old_role,new_role," +
        "change_kind,membership_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          randomUUID(), projectId, userId(principal), targetActorId,
          old?.active ? old.role : null, newRole,
          newRole === null ? "revoke" : old?.active ? "change" : "grant",
          version,
        ],
      );
      // PostgreSQL delivers this only after commit; socket gateways LISTEN
      // and close sessions, while DB checks still independently deny them.
      await db.query(
        "SELECT pg_notify('vera_membership_changed', $1)",
        [JSON.stringify({ projectId, actorId: targetActorId, version })],
      );
      return version;
      }));
  }
}
