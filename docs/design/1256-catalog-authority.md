# #1256 — shared catalog authority (Tier H design for review)

Status: **proposal; independent design PASS required before product code**. No
production migration, grants, restore, identity mapping, or deployment authorized.
Baseline 2026-12-18: Timeline `cb6901561e906d771c8300df41fe8a5437ccd315`,
Research `df8e5e6a79ab3ad6c65ac3374c634a16f290f783`. Rebase both and check
migration numbering/overlap before implementation. Research migration 0085
already carries the five stored roles. The December 17 release supersedes the
old hold; no new issue dependency asserted. Research is a required companion,
not a substitute second membership service.

## Goal, boundaries and inventory

An admitted catalog Editor can save only the shared project; a removed member
cannot save, receive a new live message, or use an old agent, even after rejoin
or historical restore. Viewers and Researchers read/comment; Editors add edit
rights; Producers have existing Producer authoring rights. Stored Owner and
Administrator map to Producer but Owner-only operations remain catalog-side.
Remove `link_research` as an action; preserve the unused old field. No new UI,
Resolve, paid service, actual cutover or real-data movement. F3 owns one project
creation/name/permanent closure action, F4 the verified front door, F6 archive
opening and real migration. Synthetic interfaces and evidence for those
boundaries are required here; external shared mode remains disabled until
integrated. No new product decision is assumed. The issue is large, not a
one-day promise; use five bounded phases, with an explicit review gate now.

Mac inventory: a read-only metadata probe of the default local PostgreSQL
instance was performed. It did not locate the Authoring schema or establish
an actual service database. This does **not** establish empty or nonexistent
Authoring data. Private discovery counts and receipt identifiers are in the
Conductor ticket folder, not Git. An operator-confirmed target is still needed
before design signoff: repeatable-read READ ONLY transaction with database,
role, server endpoint/major version, namespace/table/sequence/function
inventory, migration receipts, exact per-table counts (no row payloads), and
presence of the retained-file roots. Do not guess the target from a DB name,
print URLs or inspect credentials, start a service, or migrate a real DB. Keep
private counts/identities outside commits. A confirmed empty or decommissioned
old service must be documented as such; never substitute a synthetic DB for
inventory. Default old actor mapping is empty until issuer+subject pairs are
explicitly confirmed by the Producer.

## 1. Schema and privileges

One loopback PostgreSQL database (explicit operator-pinned database identity,
not inferred from the existing QA URL); catalog stays in `public`. All
Timeline tables, migration receipts, sequences, trigger functions, indexes and
FKs are in `stt_authoring`. No cross-schema FK to membership, users or projects:
removal/deletion must never be held hostage by a session, document or archive.
Existing auth migration 001 and other pinned migration files/checksums stay
unchanged. On a synthetic restored copy, relocate old authoring objects using
an enumerated dependency-aware schema move/restore; verify table/sequence
ownership, constraints, trigger dependencies, sequence state, receipts and
sorted typed row digests (including timestamp/null/bytea, history and actor
references) before enabling shared mode. New forward migrations only. Preserve
old project IDs and records, classify old projects in an explicit immutable
archive registry; do not automatically activate an existing project just because
its UUID matches a catalog ID. F3 explicit creation/activation refuses collision;
F6 separately handles read-only archive opening. Keep old local roster and
membership audit unchanged, no grants/changes/revokes or bootstrap into them.
Old write-session and offer/agent records remain archived and are not accepted.
Do not update old actor rows, attribution or digests; new actors append only.

Proposed fixed role names, provisioned by an operator/migration identity in one
controlled transaction (not runtime `CREATE ROLE`; no secrets in SQL or Git):

| Role | Allowed |
| --- | --- |
| `vera_catalog_owner` (NOLOGIN) | owns public catalog objects; separate migration capability |
| `vera_catalog_runtime` (LOGIN) | existing catalog DML and necessary sequence access; no authoring objects, no role/DDL authority |
| `vera_authoring_owner` (NOLOGIN) | owns stt_authoring schema and objects; migration only through explicit maintenance role |
| `vera_authoring_runtime` (LOGIN) | schema USAGE, required active Authoring table DML/sequence use/function execution; archived tables read-only; catalog column SELECT and the one lock function |
| `vera_catalog_lock_owner` (NOLOGIN) | owns only hardened authority lock function; SELECT listed columns and UPDATE(id) on users/projects and UPDATE(user_id) on members solely to permit PostgreSQL row locks; no membership in catalog owner |

Runtime logins NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
NOINHERIT; no membership (including SET ROLE) in privileged roles, no ownership
of protected objects or database, no grant option, no PUBLIC CREATE or TEMP on
the shared DB for runtime logins. Revoke PUBLIC CREATE on public, PUBLIC access
on stt_authoring, PUBLIC EXECUTE on the authority function and any other
catalog SECURITY DEFINER function that runtime could otherwise invoke. Audit
all existing PUBLIC/default ACLs and role memberships; refuse rather than
assume revocation of a named grant removes an inherited grant. Grant
CONNECT on the exact DB, USAGE on public and stt_authoring as required, no
other application schema usage. No grant on verified emails, invitation,
tombstone, journal, generation clock, admission clock or Research object
metadata. Authoring runtime may SELECT `users(id, admission_disabled,
admission_generation, handle, display_name)`, `projects(id)` (and canonical
closure marker when present), `project_members(project_id,user_id,role,version)`.
Only the roster fields needed by mentions/Producer roster may be returned by
service endpoints; no external subject or email. Narrow grants further if code
needs fewer columns. A normal read requires project scope plus current admitted
actor; raw table access is not the client authorization boundary.

Example provisioning contract (schema/object existence and roles verified first):

```sql
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA stt_authoring FROM PUBLIC;
GRANT USAGE ON SCHEMA public, stt_authoring TO vera_authoring_runtime;
GRANT SELECT (id, admission_disabled, admission_generation, handle, display_name)
  ON public.users TO vera_authoring_runtime;
GRANT SELECT (id) ON public.projects TO vera_authoring_runtime;
GRANT SELECT (project_id, user_id, role, version)
  ON public.project_members TO vera_authoring_runtime;
GRANT USAGE ON SCHEMA public TO vera_catalog_lock_owner;
GRANT SELECT (id, admission_disabled, admission_generation), UPDATE (id)
  ON public.users TO vera_catalog_lock_owner;
GRANT SELECT (id), UPDATE (id) ON public.projects TO vera_catalog_lock_owner;
GRANT SELECT (project_id, user_id, role, version), UPDATE (user_id)
  ON public.project_members TO vera_catalog_lock_owner;
```

Column UPDATE is required for `FOR SHARE`, never granted to Authoring runtime;
only a NOLOGIN, non-inheritable function owner has it. The function contains
no DML. Verify exact privileges and function ownership/definition hash after
restore. `ALTER FUNCTION ... OWNER TO` is a maintenance action; use temporary
schema CREATE for the new owner if PostgreSQL requires it and revoke before
commit. Never leave PUBLIC EXECUTE between creation and revoke. The catalog
migration creates function and revokes PUBLIC even in standalone Research;
operator provisions the named role/ACL at shared activation, not a dependency
on creating global roles in PGlite or regular catalog migrations. No access
until ownership and grants verified. Authoring runtime DML grant is an explicit
allowlist from current migrations (not blanket future-table default grants):
no DML to legacy roster/audit/receipts, actor INSERT only with namespace guard,
immutable archive project/actor/history rows protected at DB boundary. Existing
new-project history append and live log append retain their pinned triggers.
Migration role runs DDL offline; runtime startup checks receipts only, never
silently runs migrations with extra privileges. Use trusted per-connection
`search_path = pg_catalog, stt_authoring, pg_temp` and explicitly qualify
catalog names; pg_temp last, no runtime TEMP. Migration search path must name
creation schema first (`stt_authoring, pg_catalog, pg_temp`) on trusted offline
connection, not runtime. Inspect all `regclass`, trigger lookup and migration
queries before porting. Separate shared target guard checks exact DB, roles,
ACLs, schema inventory (only approved two schemas/extensions), known Authoring
tables/functions and receipts. Retain old QA guard unchanged for test mode;
shared mode never falls back to QA identity, local roster, default DB URL,
missing grants, or another schema.

## 2. Catalog generation and lock function

Research main: 0001 defines positive `integer` member version; 0008 stores
per-pair revoked last_version; 0073 guards user admission with a user-row lock;
0085 widens roles. `grantMember` currently uses tombstone+1; `mutateMember`
role changes and both `swapOwnership` updates use `version+1`;
`createProject` inserts owner. Accepted invitation and self-join use
`grantMember`; `changePilotPerson` locks project/user and updates admission
clock and may grant/revoke. `memberWrite` locks project FOR UPDATE then actor
user FOR SHARE then member FOR UPDATE. Audit all other SQL (including admin
and migration paths) before implementing.

Use one singleton `public.authoring_membership_clock(singleton boolean PRIMARY
KEY CHECK(singleton), generation integer NOT NULL, ceiling integer NOT NULL)`
with `0 <= generation <= ceiling <= 2147483647`. Initialize generation above
or equal to max of existing member and tombstone versions, no re-numbering
existing rows and no legacy credential admission. Allocate positive next via
`UPDATE ... SET generation=generation+1 WHERE singleton AND generation<ceiling
RETURNING generation`, missing row/overflow refuses. Ordinary standalone
Research before shared activation may use INT_MAX ceiling; shared mode
requires a durable external ceiling reservation as in §5 before any credential
is issued. The singleton UPDATE is transactional, serialized; rolled-back
unexposed numbers need not be unique; no number of a committed admission/change
may ever be reused. Keep integer/JS safe integer wire compatibility; fail closed
at exhaustion rather than wrapping or silently widening contracts.

Database-enforced BEFORE INSERT / UPDATE OF role,version trigger allocates
and sets NEW.version on insertion or real role change; reject a version-only
change outside fenced maintenance reseeding. No-op role writes preserve stamp;
legacy tests that require exact `+1` across unrelated members must assert
strictly greater instead, preserving stale-command checks. Existing version
precondition stays in WHERE and all returned version values come from DB;
remove per-pair increment logic in `grantMember`, `mutateMember`, `swapOwnership`
and owner insertion. Delete trigger allocates a generation and records the
high-water tombstone (retain existing optimistic DELETE precondition and
revokeMemberRow upsert semantics; keep tombstones monotonic, handle cascades
explicitly). Never let cascade or TRUNCATE bypass journal or allocator in
shared mode. Trigger order after `pilot_member_admission` user lock, not before;
project/user/member locks before allocator. Ownership transfer locks both
members before allocating twice. For other transactions touching multiple
projects/users require deterministic UUID order; deadlock/serialization abort
is safe, retry only whole idempotent transaction before any externally visible
effect. Verify migration and PGlite coverage, real PG privilege and concurrency
coverage separately. If trigger/ceiling compatibility requires a change, return
to design review rather than shipping an unenforced allocator.

Exact proposed lock function contract: `public.lock_authoring_membership(p_project
uuid, p_user uuid) RETURNS TABLE(stored_role text, generation integer,
admission_generation bigint)`; returns zero rows for missing project, disabled
user or missing membership; never returns another person's record, and no
identity or email details. At present permanent closure action is not implemented
in Research main; project existence is the authority. F3 must either delete
under the same project lock with permanent UUID tombstone, or introduce the
canonical closed marker on `projects` and add its predicate to this function and
all Research authorization/admission paths. F2 supplies a synthetic permanent
closure applier/replay interface; no real promotion with unresolved closure or
unwired closure action. A restored closure must not be reopened by join or new
project creation. The reviewed F3 closure predicate must be included in ACL and
function hash before actual activation.

```sql
CREATE FUNCTION public.lock_authoring_membership(p_project uuid, p_user uuid)
RETURNS TABLE(stored_role text, generation integer, admission_generation bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $lock$
DECLARE a_disabled boolean; a_gen bigint;
BEGIN
  PERFORM p.id FROM public.projects AS p WHERE p.id=p_project FOR SHARE OF p;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT u.admission_disabled, u.admission_generation INTO a_disabled, a_gen
    FROM public.users AS u WHERE u.id=p_user FOR SHARE OF u;
  IF NOT FOUND OR a_disabled IS DISTINCT FROM false THEN RETURN; END IF;
  RETURN QUERY SELECT m.role, m.version, a_gen
    FROM public.project_members AS m
    WHERE m.project_id=p_project AND m.user_id=p_user FOR SHARE OF m;
END;
$lock$;
REVOKE ALL ON FUNCTION public.lock_authoring_membership(uuid,uuid) FROM PUBLIC;
-- During verified shared provisioning only:
-- ALTER FUNCTION ... OWNER TO vera_catalog_lock_owner;
-- GRANT EXECUTE ON FUNCTION ... TO vera_authoring_runtime;
```

No dynamic SQL, no unqualified relations, no role changes in function, no
untrusted temp lookup, no user-supplied action names in SQL. Verify the actual
SQL compiles under PG and both lock owner/runtime grants; column-specific
UPDATE suffices or revise the reviewed least-privilege design (never grant
runtime catalog UPDATE). Locks last to outer transaction end, not function
return. Project lock matches memberWrite ordering and closure; user lock
contends with admission disable, member lock contends with role changes and
DELETE. In a stale SERIALIZABLE transaction a conflicting row change must abort
or deny; never fallback to stale unlocked query. A read/write operation calls
this function on the *same* connection and transaction as the persistence
mutation, then checks mapped role, person, project and exact generation. Direct
SQL with no locking is not a write authority. Never acquire a catalog lock while
holding an Authoring lock that another path can acquire after catalog lock;
standardize catalog project/user/member first, then Authoring session/document/
room/agent rows. Pairing consumption/agent auth must read candidate immutable
issuer without lock, acquire catalog locks, then lock/re-read offer/agent and
validate unchanged issuer, token digest, status, generation. Mentions acquire
current target authority locks in stable order within comment mutation, not
local actor existence. No network or pooled nested call under lock.

## 3. Identity and durable permissions

Shared host configuration explicitly selects trusted verified catalog UUID
adapter from F4. The verified front-door person, not raw header/subject or
local token, must exist and be admitted. `vera_identity_actors` append new row
with `id=person UUID`, `issuer='vera-catalog'`, `subject=canonical UUID text`;
exact existing triple may be reused only if verified namespace is active and
not disabled. Any UUID/issuer-subject collision with a legacy row refuses;
never overwrite, remap or match bare subject. At cutover an explicit catalog
actor registry/guard separates new actors from archived records, including
legacy rows that happen to use reserved issuer. Confirmed old mappings are
attribution-only, not credentials. Shared archive opening is F6; fail closed
until explicit archive read grant. Legacy development QA stays isolated in
original DB/config; no shared mode direct QA sign-in, token or websocket bypass.

Use the existing closed permission union in `policy.ts`; add Researcher with
Viewer rights (including comment, intentional); Editor adds document/visual
edit, checkpoint, preview and capture authoring rights; Producer adds existing
approval/release, settings, destination/regeneration, release capture/pin and
catalog member-management permission (not local mutation). Remove `link_research`.
Explicitly enumerate every action and four role outcomes in a completeness test;
unknown role/action deny. All authorization answer validators, browser role
checks (`browser/next/read-project.js`), collaboration clients and mention
reads use the same boundary. Do not imply Research write authorization.

New write sessions retain project/person and exact catalog version with a
separate shared-mode namespace (e.g. new nullable `catalog_generation` field,
CHECK and guard for new leases; old NULL invalid). Drop only session FK to
legacy local membership via forward migration, no catalog member FK. Session
and credentials also bind `admission_generation` to handle disable/enable even
if membership version remains; parse bigint as canonical decimal string, never
unsafe Number. Old local session stamp cannot equal a valid catalog stamp by
coincidence. Local membership command endpoints explicitly refuse; direct
provision/change methods refuse too. Roster/mention lookup joins catalog
project membership and admitted users, scope checked under caller membership;
mentioned members need not have signed into Authoring. Historical mentions and
attribution stay unchanged.

## 4. Live delivery and build agents

`project-authorization/service.ts` already has `withAuthorizedMutation` and
`authorizeInTransaction`; shared mode replaces its local FOR SHARE query,
keeps transaction affinity and error mapping. The existing SERIALIZABLE path
must guard saves, collaboration materialization, comment/checkpoint/restore,
capture, build and callback writes. Materialization of accepted-before-removal
operations is service-owned recovery, not permission to admit another edit;
prove it drains before fence. `account-session.ts` one-use expiring tickets,
write session and browser admission keep generation/admission stamp immutable;
check at issue and consume, bind to session/project/person, close old ticket or
socket on change. Never refresh old stamp on reconnect/regrant. `hub.ts` has
multiple direct sends (initial stateVector/status, updates, awareness, roster,
refusals and replies). Route **all payload-bearing sends** through one outbound
authority gate; no raw transport escape except close control frame. For each
recipient, fresh short READ COMMITTED transaction, same lock function, compare
connection's original stamps, current role and session validity. Then synchronously
call transport enqueue while locks held and release after enqueue; no async
transport wait, no deferred send after release, no auto retry after enqueue.
Removal or demotion either waits for previously authorized enqueue to finish,
or commits first and recipient is denied. Cannot retract bytes already enqueued
before removal; invariant is no new enqueue after removal commit. On auth or
DB failure close connection without sending project payload. Bound fanout and
backpressure; never hold catalog locks while awaiting another pooled connection
or client. Do not substitute timer, NOTIFY, or check-then-send. Existing event
publication stays after durable write commit. If COMMIT fails after enqueue,
close and log sanitized uncertainty; do not resend.

`pairing.ts` create/consume/rotate/readiness and `agent-auth.ts` authenticate
heartbeat/poll/write/report all carry original issuer project/person plus both
stamps, exact guard on every use under same lock. Old unstamped offers and
agents refuse, including rotation; do not rewrite old digests/attribution.
New valid offer required after regrant. Agent writes and transport replies are
ordered against removal, not just login. Preserve existing TTL, one-use,
protocol, token digest and job lease checks.

## 5. Durable recovery journal and shared maintenance fence

A DB-local tombstone or sequence is not recovery evidence: rollback to snapshot
can erase a removal and reuse a generation. Use one host-private authority
journal outside database/object snapshot and rollback roots, paired with an
independently durable authenticated checkpoint/mirror. Threat model accidental
crash, stale backup, truncation, partial copy and wrong DB; not a hostile root
that can replace all keys/copies. No keys/raw tokens in logs or repo. Local
private path/owner 0700, regular exclusive 0600 files, no symlinks or shared
backup rollback; append-only canonical records with deployment UUID, journal
format, strictly increasing sequence, previous record digest, HMAC and op UUID.
HMAC key and last authenticated sequence/hash/floor anchor stored independently
of DB and journal copy; both primary and independent anchor/mirror must agree
before promotion. fsync file and parent directory on creation/rename; no
success receipt until all durability steps acknowledged. Missing, corrupt,
truncated, mismatched, stale or inaccessible anchor/mirror => keep fence closed;
no auto-repair by trusting shorter copy. No external paid service required;
operator must configure independently durable storage, not merely a second file
in the restored directory. Backups before journal activation have no trusted
checkpoint and are not eligible for shared promotion.

Journal authority change protocol (one shared journal writer lock, no competing
operator or multiple service writers):

1. Under admitted operation fence and catalog locks, before DB COMMIT append and
   durably anchor `deny-intent(op_id, project_id, user_id?, kind, prior stamps)`
   for remove, role change (including ownership transfer/demotion), account
   disable and permanent closure; all paths including operator/cascade use this
   protocol or refuse in shared mode. Include affected subjects/projects only
   as canonical UUIDs; closure record no re-admit, account disable global.
   Store an immutable `op_id` DB receipt in same transaction as actual change.
2. Commit DB change. Append/anchor `committed(op_id, resulting stamps)` before
   acknowledging client. If DB transaction provably rolled back, append/anchor
   `aborted(op_id)`; uncertain commit, write/anchor error or process crash
   leaves pending intent. Close admissions, require reconciliation using
   authoritative original DB receipt or conservative deny; old snapshot
   cannot establish abort. Never convert uncertainty to grant. No removal can
   commit unless durable intent already exists. If the journal append fails
   before commit, roll back. Direct DML/old process bypass is disallowed by
   shared deployment fence; verify all authority writers/DB guards and refuse
   uninstrumented closure/cascade path. Journal lock ordering: operation fence
   then catalog locks then journal append lock; no other writer holding journal
   lock may wait for catalog locks. Reservation/maintenance holds exclusive
   fence before touching either, and never holds journal lock while waiting on
   DB authority locks.
3. For generation reuse, reserve bounded positive integer ranges under exclusive
   maintenance fence. Append/anchor `reserve_ceiling(new_ceiling)` before
   increasing DB clock ceiling; DB never allocates beyond recorded reservation.
   At initial shared activation record floor >= current max, reserve next range
   before enabling. If near exhaustion, fence and reserve next range or fail
   closed at INT_MAX. Never lower externally anchored ceiling even if SQL
   transaction fails; wasting numbers is safe. Restore advances generation to
   at least greatest *reserved* ceiling (not just last observed issued value),
   reserves fresh range and restamps every surviving membership under fence;
   old credentials all become invalid, including snapshot-local old agents.
   Preserve legacy archived rows/digests; only live catalog authority reseeded.
4. Historical promotion: validate encrypted manifest and exact database/object
   identity, checkpoint and journal chain through independently anchored latest
   head; reject any pending intent until reconciled. Apply committed denies
   after snapshot checkpoint in sequence to staged DB, idempotently using
   typed operation UUIDs (no arbitrary SQL). Conservatively remove membership
   for role changes/demotions, disable account, permanently close project
   regardless of later admission unless independently authorized new grant.
   Never replay grants from a stale snapshot; require explicit fresh admission.
   Closure uses the reviewed F3 applier; until available, synthetic adapter
   only and real promotion refused on closure record. Record replay receipt,
   verify no closed project can be joined/recreated and no removed member or
   agent can access, raise/reserve clock as above, validate both schema grants
   and asset bytes. Persist authenticated promotion proof bound to exact DB
   identity, snapshot/checkpoint/head, clock ceiling, fence epoch, both app
   release SHAs and both role ACL digests; recheck under exclusive fence just
   before opening. No promotion on missing receipt, stale head or incomplete
   file inventory. Operator authorization needed for real historical promotion.

Shared fence is one persistent, fail-closed host state checked by both services
before startup and at every ingress/worker/materializer/agent admission. Default
closed if missing/corrupt/wrong epoch. Use existing Research pilot update and
backup operation lock as single maintenance owner; replace separate QA backup
in shared mode, retain QA-only path. Use atomic admission lease acquisition under
fence (not check then later start); exclusive close prevents new leases and
waits for both services' in-flight leases and sockets/build work. Fence owner
writes/fsyncs CLOSED with monotonic epoch and operation UUID before drain;
start both services only behind closed external admission in candidate/check
mode. Stop intake/live sockets, drain accepted writes and background materialization,
agent and worker activity, record terminal drain receipts for both, then stop
both processes; no unresolved/late DB transactions. If any drain fails, no
snapshot, no automatic unfence, recover under same operation UUID. Use one
consistent DB dump of both schemas, explicit allowlist/ownership ACL manifest,
sequence state/receipts and exact referenced retained object/picture bytes
(including archived quote picture from `research-quote-picture-cache.ts` by
revision+digest, not current Research picture). Encrypt/authenticate through
existing pilot mechanism; verify before candidate mutation. Rollback uses
both schemas and roles in supported restore transaction (not public only),
restores both releases and checks previous last acknowledged save. No candidate
external writes before release commit; therefore failed update rollback does
not lose admitted saves. Journal/anchor never rolled back; recovery reconciles
if authority state/clock could have advanced. Verify closed fence survives
crash/restart, partial stop, bad ACL/receipt and failed candidate; no `finally`
unfence. Promotion after all proofs only, one durable OPEN(epoch, proof) for both.

## 6. Review and verification checkpoints

Review design *before* product code: independent Tier H Opus reviewer on exact
committed design SHA, including lock function SQL/privileges, admission and
transfer/cascade ordering, stale SERIALIZABLE snapshot, archive protections,
reservation and journal crash matrix, closure interface and two-service fence.
Record reviewer, SHA, verdict and fixes; no self-review substitution. Inventory
remains open as described above. On PASS create coordinated Research companion
worktree from fresh main (next free migration, currently main ends 0087), and
record exact companion SHA/order. If PASS unavailable, stop with design-only
commit, no product code and no automatic phase 2.

Phase 1 tests after PASS: fresh/upgrade migration and existing version/tombstone
preservation, owner create, invite accept, self join, pilot grant/remove,
role/no-op, ownership transfer both stamps, stale expectedVersion, disabled
account, regrant, overflow/ceiling fail closed; independent PostgreSQL
connections with actual restricted Authoring runtime, direct catalog DML and
other function/column access denied, lock function callable and locks survive
function return. `membership.postgres.integration.test.ts` uses
`VERA49_TEST_PG_URL` + `VERA49_TEST_PG_ALLOW_SCHEMA_CREATE=1`, empty local
`vera49_test_*` only; PGlite is not proof of locks/ACL. Focused guards mutated
in disposable test checkout then restored, no weakening. Later phases prove
closed role matrix, cross-project refusal, archive byte/digest equality, mention
scope, stale identity and all generation-bound session/ticket/offer/agent paths.
Use deterministic two-connection barriers (not sleeps): authorized save/send
holds lock, removal cannot commit until release; inverse removal commits first,
next save denied and zero new transport enqueue even same second; regrant old
credential stays dead, fresh credential succeeds. Test account disable/enable,
transfer and closure; fake transport exact event ordering and real PG locks.
Final Mac phase: synthetic two-role shared startup, real Chromium, archived
script history and replaced original picture, encrypted both-schema backup,
failed-update rollback with no acknowledged lost save, old snapshot removal/
closure replay and old-agent denial, malicious/truncated journal and incomplete
fence negatives. Full gates on both exact final SHAs and final independent Tier H
review plus fix check, protected coordinated PRs. No full aggregate or browser
comparison in this intermediate phase. No completion claim until evidence.
