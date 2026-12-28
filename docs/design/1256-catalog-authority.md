# #1256 — shared catalog authority (Tier H design for review)

Status: **design passed its fix check on 2026-12-18; built, awaiting independent
review of the code**. See [As built](#7-as-built). No production migration,
grants, restore, identity mapping, or deployment authorized.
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
| `vera_catalog_owner` (NOLOGIN) | owns ordinary public catalog objects (except protected state and lock functions); separate migration capability |
| `vera_catalog_runtime` (LOGIN) | existing catalog DML and necessary sequence access; no authoring objects, no role/DDL authority |
| `vera_authoring_owner` (NOLOGIN) | owns stt_authoring schema and objects; migration only through explicit maintenance role |
| `vera_authoring_runtime` (LOGIN) | schema USAGE, required active Authoring table DML/sequence use/function execution; archived tables read-only; catalog column SELECT and reviewed lock-only entry points |
| `vera_catalog_lock_owner` (NOLOGIN) | owns only hardened authority lock functions; SELECT listed columns and UPDATE(id) on users and UPDATE(user_id) on members solely to permit PostgreSQL row locks; no membership in catalog owner |
| `vera_authority_state_owner` (NOLOGIN) | owns protected authority tables and allocator/permit/receipt functions; no general catalog DML |
| `vera_authority_journal_broker` (LOGIN) | only CONNECT, public USAGE and register/revoke function EXECUTE |
| `vera_authority_maintenance` (LOGIN only while fenced) | separately authenticated offline migration/replay/reseed login; SET ROLE to the four NOLOGIN owners, not INHERIT or ADMIN |
| `vera_authority_candidate` (NOLOGIN by default) | enabled only on isolated staged DB for read-only checks; CONNECT, schema USAGE, SELECT as specified below; no live DB access |

All nine roles have NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
NOBYPASSRLS NOINHERIT and no database ownership. Only maintenance has role
memberships, explicit SET OPTION on PG16+ to the four owners; no other
memberships or grant options. The external cluster operator (not an application
role or credential) alone provisions roles, fences LOGIN/CONNECT and stops
verified sessions. Revoke PUBLIC CONNECT/TEMP on the live database; CONNECT
only for runtime and broker while OPEN, maintenance while CLOSED. Candidate
has no live CONNECT, even when enabled on a separate staged DB. Catalog
owner owns public; Authoring owner owns stt_authoring. State/lock owners
and broker get public USAGE only; temporary CREATE for owner transfer revoked before
commit. Revoke PUBLIC schema USAGE/CREATE and default PUBLIC function
EXECUTE; no default grants to logins.

Runtime logins NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
NOINHERIT; no membership (including SET ROLE) in privileged roles, no ownership
of protected objects or database, no grant option, no PUBLIC CREATE or TEMP on
the shared DB for runtime logins. Revoke PUBLIC CREATE on public, PUBLIC access
on stt_authoring, PUBLIC EXECUTE on the authority function and any other
catalog SECURITY DEFINER function that runtime could otherwise invoke. Audit
all existing PUBLIC/default ACLs and role memberships; refuse rather than
assume revocation of a named grant removes an inherited grant. Grant
CONNECT on the exact DB, USAGE on public and stt_authoring as required, no
other application schema usage. No Authoring runtime grant on verified emails, invitation,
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
GRANT SELECT (id) ON public.projects TO vera_catalog_lock_owner;
-- When F3 introduces the canonical closure column, grant SELECT on that
-- exact column only to both Authoring runtime and catalog lock owner;
-- pin its name, type, predicate and ACL in the reviewed F3 manifest.
GRANT SELECT (project_id, user_id, role, version), UPDATE (user_id)
  ON public.project_members TO vera_catalog_lock_owner;
```

Exact authority-specific object/ACL manifest for the new objects (all in
public). Every listed function is SECURITY DEFINER with pinned
`SET search_path = pg_catalog, pg_temp`, fully qualified references,
no dynamic SQL, no PUBLIC EXECUTE:

| Object/signature | Owner | Non-owner privileges on live DB |
| --- | --- | --- |
| `authoring_membership_clock`, `authority_journal_permits`, `authority_journal_receipts`, `authority_enforcement_state` (singleton enforcement flag/epoch) | vera_authority_state_owner | none |
| `lock_authoring_membership(uuid,uuid)` | vera_catalog_lock_owner | EXECUTE to vera_authoring_runtime |
| `lock_authoring_memberships(uuid,uuid[])` (phase 2 batch variant, same output plus user_id) | vera_catalog_lock_owner | EXECUTE to vera_authoring_runtime only after phase 2 installation/verification |
| `register_authority_permit(uuid,bigint,text,jsonb,bigint,timestamptz)` (op, anchored seq/hash, typed actions, epoch, expiry), RETURNS void | vera_authority_state_owner | EXECUTE to vera_authority_journal_broker |
| `revoke_authority_permit(uuid,bigint)` (op, epoch), RETURNS boolean | vera_authority_state_owner | EXECUTE to vera_authority_journal_broker |
| `guard_authority_permit()`, `allocate_authoring_membership_generation()`, `record_authority_receipt()`, `check_authority_receipt_set()` (RETURNS trigger) | vera_authority_state_owner | EXECUTE to vera_catalog_owner solely to install pinned triggers |
| `guard_pilot_member_admission()`, `guard_pilot_invitation_admission()` (RETURNS trigger; hardened by forward migration) | vera_catalog_owner | none |

No additional grants on these objects; the four new trigger functions execute as state owner,
not invoker, so runtime DML fires them without any protected table access.
State owner gets SELECT (project_id,user_id,last_version), INSERT
(project_id,user_id,last_version), UPDATE (last_version) on
public.revoked_project_member_versions for delete allocation only; no other
ordinary catalog DML. Permit/receipt functions use OLD/NEW and protected
rows only. Maintenance accesses protected tables via SET ROLE to owner;
reseed additionally requires authenticated
`session_user = 'vera_authority_maintenance'` and closed fence/epoch.
Candidate gets staged-only SELECT on protected tables and the union of
the enumerated runtime read allowlists, no other table/column or sequence
privileges, no function EXECUTE, DML or owner membership; write testing
uses separate synthetic DB, never candidate credentials.
Broker register checks unique op, typed exact action set, epoch and expiry;
revoke conditionally marks an unused pending permit aborted for exact op
and epoch, returns false for busy (NOWAIT), consumed, committed, missing or
wrong-epoch permit; no generic SQL or authority DML. One permit per writer
transaction covers all deny actions and is registered before either clock
is locked. No runtime login can invoke trigger functions directly. After broker fencing
maintenance may use the same revoke function as state owner, under CLOSED
and authoritative no-writer proof; a false result is not abort proof.

Promotion manifest compares exact role attributes/memberships, effective
CONNECT/USAGE, per-object/per-column grants, owners, signatures, SECURITY
DEFINER flags, proconfig/search_path, function/trigger digests and default
ACLs. Existing app table/sequence ACLs remain separately enumerated
migration-derived allowlists (pin exact synthetic inventory before activation,
no wildcard future grants); exclude every protected table from catalog
runtime grants. Any unexpected ACL, ownership or membership refuses promotion.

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
and sets NEW.version on insertion or real role change; runtime version-only
changes refuse. The sole maintenance reseed path verifies `session_user` is
the separately authenticated maintenance login (not a runtime-accessible
role, custom GUC or SET ROLE); it always sets NEW.version from the same
allocator, never accepts a caller-supplied stamp on live DML or reseed; offline dump
load may restore historical stamps only under CLOSED, never for admission. No-op
role writes preserve stamp;
legacy tests that require exact `+1` across unrelated members must assert
strictly greater instead, preserving stale-command checks. Existing version
precondition stays in WHERE and all returned version values come from DB;
remove per-pair increment logic in `grantMember`, `mutateMember`, `swapOwnership`
and owner insertion. Delete trigger allocates a generation and records the
high-water tombstone (retain existing optimistic DELETE precondition and
revokeMemberRow upsert semantics; keep tombstones monotonic, handle cascades
explicitly). Never let cascade or TRUNCATE bypass journal or allocator in
shared mode. Canonical lock order (verified baseline Research df8e5e6:
`0073_pilot_subject_admission.sql` uses FOR UPDATE on user in both BEFORE
INSERT triggers; `memberWrite` locks actor member before discovering target;
`grantMember`, `mutateMember`, `swapOwnership` use target user FOR SHARE;
`lockedPilotPeopleState` locks project then target user FOR UPDATE).
The forward migration replaces both admission guard functions' user locks
with **FOR SHARE**, retaining admission checks and pinned search_path.
FOR SHARE is compatible with Authoring's FOR SHARE, but conflicts with
account UPDATE including non-key updates (FOR KEY SHARE is insufficient).
No SHARE-to-UPDATE upgrade: actual disable/enable/delete takes FOR UPDATE
on target from outset. Preserve existing migration checksum.

For existing project writes: lock all affected projects FOR UPDATE in UUID
order, then all affected users (actor, target, inviter, closure/cascade
subjects) in UUID order FOR SHARE, or FOR UPDATE for admission-state
change/delete, then all affected memberships FOR UPDATE in (project_id,
user_id) order (FOR SHARE for read-only checks). Discover IDs without row
locks under project lock and revalidate complete set and authorization,
before-values, invitation identity and expected versions after locking;
changed set aborts, no out-of-order acquisition. Refactor memberWrite to
discover all target IDs before any member lock; mutateMember, swapOwnership,
grant, invitation create/accept/revoke, governance and self-join reuse
ordered user locks, never acquire a new user after member locks. Transfer
takes both users FOR SHARE and both memberships FOR UPDATE before either
role UPDATE. Creation of a new project UUID has no existing project row to
lock; creator FOR SHARE before owner INSERT. For changePilotPerson take
project first, then producer FOR SHARE and target FOR UPDATE in UUID order
before member locks; revalidate producer, target and other memberships.
New user insertion has no existing row to lock; concurrent conflict aborts.
Account-wide disable/delete pre-discovers affected projects and locks them
first, then target FOR UPDATE and any other users FOR SHARE, rechecks
complete membership set and aborts if changed. No project acquisition
after a user lock. Closure takes all affected users FOR SHARE then all
members FOR UPDATE. Audit all Research paths/cascades including readers
that subsequently acquire project locks; unconverted authority writers
refuse shared mode. Deadlock/serialization failure is fail-closed, not a
substitute for the order; retry only whole idempotent transaction before
external effects.

After authority locks register one anchored permit for all affected actions
before either clock write (permit required only for authority-denying actions).
Alphabetical BEFORE order:
`a10_pilot_member_admission` / `a10_pilot_invitation_admission` (forward
rename), `a20_authority_permit`, `a30_authority_allocator`; AFTER ROW
`a40_authority_receipt` records allocated NEW.version, deferred
`a50_authority_receipt_set` checks completeness. Apply relative order per
relation/event. Admission clock before membership clock, both after
authority and permit locks; no additional authority lock or broker/network
I/O after either clock. Real PG tests cover grant vs disable, transfer,
invitation vs disable and closure vs recipient with deterministic barriers
and stale snapshots. Verify migration and PGlite coverage, real PG privilege
and concurrency
coverage separately. If trigger/ceiling compatibility requires a change, return
to design review rather than shipping an unenforced allocator.

Exact proposed lock function contract: `public.lock_authoring_membership(p_project
uuid, p_user uuid) RETURNS TABLE(stored_role text, generation integer,
admission_generation bigint)`; returns zero rows for missing project, disabled
user or missing membership; never returns another person's record, and no
identity or email details. At present permanent closure action is not implemented
in Research main; project existence is the authority. F3 must either delete
under its project lock with permanent UUID tombstone (membership cascade
conflicts with recipient row locks), or introduce the canonical closed marker
on `projects` and add its predicate to this function and all Research
authorization/admission paths. In the marker case closure **must delete every
membership row**, including
Owner, in the same transaction as setting the permanent marker; no runtime
version-only restamp exception. Project lock prevents concurrent admission.
Prelock all users/members in canonical order; anchor one closure permit
covering marker plus every member DELETE, use delete allocator/tombstone
and receipt triggers, and require deferred exact-set check plus zero
remaining memberships before commit. Invalidate pending invitations and
refuse join/recreate. Exactly-one-Owner invariant applies only to open
projects; closed marker requires zero memberships. Hard-delete variant
uses the same prelocked, permitted member deletions before project DELETE
and retains permanent UUID tombstone. Maintenance replay uses identical
deletion semantics, never restamps or revives closed-project members. A mere
marker write or merely locking unchanged member rows is
insufficient under stale SERIALIZABLE snapshots. This is mandatory even for
closure with no connected clients. F2 supplies a synthetic permanent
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
  SELECT u.admission_disabled, u.admission_generation INTO a_disabled, a_gen
    FROM public.users AS u WHERE u.id=p_user FOR SHARE OF u;
  IF NOT FOUND OR a_disabled IS DISTINCT FROM false THEN RETURN; END IF;
  RETURN QUERY SELECT m.role, m.version, a_gen
    FROM public.project_members AS m
    JOIN public.projects AS p ON p.id=m.project_id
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
return. No project row lock on the Authoring side: catalog writers retain
their project lock, but a recipient takes only user then member share locks
so unrelated recipients do not keep the project authority row hot or starve
its writer. Project existence is checked in the membership query; closure
must conflict on the recipient member row as specified above. User lock
contends with admission disable, member lock contends with role changes and
DELETE. Test bounded removal latency with continuous awareness and fanout,
including a user with many tabs across several projects competing with account disable;
if a writer can starve even with per-recipient locking and bounded drain
batches, revise the gate to an independently reviewed writer-priority scheme
before activation. In a stale SERIALIZABLE transaction a conflicting row change must abort
or deny; never fallback to stale unlocked query. A read/write operation calls
this function on the *same* connection and transaction as the persistence
mutation, then checks mapped role, person, project and exact generation. Direct
SQL with no locking is not a write authority. Never acquire a catalog lock while
holding an Authoring lock that another path can acquire after catalog lock;
standardize catalog user/member first (Research writers keep project first),
then Authoring session/document/room/agent rows. Multi-person operations
use the phase 2 lock-only batch function listed in §1: accepts one project
and distinct bounded user UUIDs; locks all requested users FOR SHARE in
UUID order, then memberships FOR SHARE in (project_id,user_id) order;
returns only admitted members with user ID and same stamps/role as single
function. Missing/disabled/closed entries absent; caller checks exact
required set and refuses missing targets before mutation. Never loop over
the single-pair function after a member lock. Single-pair function remains
the sole runtime lock entry point in phase 1. Authoring must never acquire
a project row lock after these locks. Pairing consumption/agent auth must read candidate immutable
issuer without lock, acquire catalog locks, then lock/re-read offer/agent and
validate unchanged issuer, token digest, status, generation. Mentions acquire
current target authority locks in stable order within comment mutation, not
local actor existence. No network or pooled nested call under Authoring
authority locks. The separate catalog journal permit protocol below permits
only bounded local broker/anchor I/O before allocating DML, with no broker
access to locked authority rows.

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
authority gate; no raw transport escape except close control frame. One
bounded serialized FIFO per connection is populated synchronously in original
event order (including stateVector/status/awareness/roster greeting and all
update/status pairs). Exactly one drain per connection; a fresh short READ
COMMITTED transaction per bounded contiguous batch, same lock function, compare
connection's original stamps, current role and session validity. Never let a
newer restoreRevision/ackedSeq overtake an older message. On restore preserve
FIFO and never discard queued frames server-side, including status and refusal
frames; on queue overflow or denial close and require fresh sync. Then
synchronously call transport enqueue in FIFO order while locks held and release after enqueue; no async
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
operator or multiple service writers). In shared mode enforce the journal at
the database boundary, not just in cooperating TS endpoints:

- Separate narrow `vera_authority_journal_broker` LOGIN, no role membership in
  either runtime or migration role, owns no authority tables and can only
  execute only the fixed SECURITY DEFINER registration and revocation functions
  listed in §1. The trusted
  host broker has this credential separately from runtime credentials. It
  durably anchors the typed intent first, then registers a one-use permit in
  a protected `public.authority_journal_permits` table (deployment, op UUID,
  anchored sequence/hash, exact affected rows and before/after action tuple,
  expiry/fence epoch, pending/consumed/aborted). No FK to locked authority
  rows, no generic SQL, no runtime SELECT/INSERT/UPDATE/DELETE on permits,
  receipts or clock; revoke PUBLIC access and EXECUTE. A permit selector
  supplied by the runtime (transaction-local op UUID) is not proof: triggers
  must read the protected permit and verify every affected row, prior stamps,
  intended action, exact new role or disable/closure transition, and epoch.
- BEFORE triggers on member DELETE/role UPDATE, user admission change and
  user/project DELETE or canonical permanent closure UPDATE require and consume
  an exact permitted row action in the same transaction. Include all cascaded
  member rows and both ownership transfer rows in the permit; record typed
  immutable `authority_journal_receipts` rows (op UUID, row action, old/new
  stamps, transaction identity) atomically with authority DML. A DEFERRABLE
  INITIALLY DEFERRED constraint trigger checks the complete permit action set
  matches the committed receipt set (no partial transfer, extra row, replay,
  unrelated permit or missing receipt). Permit consumption rolls back on abort;
  a unique op/action key prevents committed reuse. No grant of trigger-disable,
  TRUNCATE, session_replication_role, ownership, permit forgery or maintenance
  bypass to runtime. Shared-mode enforcement flag/epoch is protected state
  writable only by maintenance; no session setting can disable it. Standalone
  mode is explicitly separate and cannot admit shared credentials.
- Authority-changing catalog operations use READ COMMITTED and acquire authority
  locks before broker registration, then a subsequent statement observes the
  independently committed permit. Broker touches only protected permit rows,
  never project/user/member/clock rows or a connection held by the caller.
  If a path uses higher isolation, restructure it to acquire the permit before
  its snapshot and revalidate locked before-values, or refuse; do not bypass
  the trigger. Broker/anchor timeout is bounded and rolls back the writer;
  no allocator DML until permit is visible. The trusted broker serializes
  registration/revocation (one permit per transaction, NOWAIT revoke as in §1);
  never treat an unanchored or expired permit as valid.
- Maintenance replay/reseed uses a separately authenticated login checked via
  `session_user`, while runtime roles cannot connect; it applies only verified
  replay receipts and allocator output, not arbitrary version writes or GUC
  exemptions. Snapshot/replay proof includes protected permit/receipt tables,
  enforcement flag, exact trigger definitions and ACLs.

1. Under admitted operation fence and catalog locks, before DB COMMIT append and
   durably anchor `deny-intent(op_id, project_id, user_id?, kind, prior stamps)`
   for remove, role change (including ownership transfer/demotion), account
   disable and permanent closure; all paths including operator/cascade use this
   protocol or refuse in shared mode. Include affected subjects/projects only
   as canonical UUIDs; closure record no re-admit, account disable global.
   Register the protected exact permit only after anchoring; execute allocating
   DML afterward and consume/record the receipt in the same transaction as
   the actual change, per the trigger protocol above.
2. Commit DB change. Append/anchor `committed(op_id, resulting stamps)` before
   acknowledging client. If DB transaction provably rolled back, append/anchor
   `aborted(op_id)`; uncertain commit, write/anchor error or process crash
   leaves pending intent. Close admissions, require reconciliation using
   authoritative original DB receipt or conservative deny; old snapshot
   cannot establish abort. Absence of a receipt is NOT proof of rollback:
   under the closed fence disable runtime login/connect, drain or terminate
   verified runtime and broker sessions, prove no writer backend or prepared
   transaction can still commit, revoke the exact unused permit and verify
   the authoritative original DB state. Only then may an absent receipt plus
   unchanged before-state establish abort. Otherwise retain/commit a
   conservative deny and keep promotion fenced until reconciled. A committed
   receipt after an aborted record is a contradiction: close fence and refuse
   recovery. Never convert uncertainty to grant. No removal can commit unless
   durable intent already exists (enforced triggers above). If the journal
   append fails before commit, roll back. Cross-check original DB post-checkpoint
   receipts, tombstones, membership/admission generations and closure state
   against anchored committed records before any historical restore when the
   original DB is available; unexplained mutations/receipts refuse promotion.
   If original DB is lost, require the independently anchored journal and
   exact verified enforcement release, never infer abort from the snapshot.
   Journal lock ordering: operation fence then catalog locks then journal
   append/permit registration lock then allocator clock; no other writer holding journal
   lock may wait for catalog locks. Reservation/maintenance holds exclusive
   fence before touching either, and never holds journal lock while waiting on
   DB authority locks.
3. For generation reuse, reserve bounded positive integer ranges under exclusive
   maintenance fence. Append/anchor `reserve_ceiling(new_ceiling)` before
   increasing DB clock ceiling; DB never allocates beyond recorded reservation.
   At initial shared activation record floor >= current max, reserve next range
   before enabling. If near exhaustion, fence and reserve next range or fail
   closed at INT_MAX. Never lower externally anchored ceiling even if SQL
   transaction fails; wasting numbers is safe. Restore loads historical rows
   only under CLOSED with no runtime access, raises DB generation and ceiling
   together to the greatest previously anchored *reserved* ceiling (not just
   last observed issued value), anchors a fresh higher reservation before
   raising DB ceiling, restamps every surviving membership under fence and
   verifies before OPEN;
   old credentials all become invalid, including snapshot-local old agents.
   Preserve legacy archived rows/digests; only live catalog authority reseeded.
4. Historical promotion: validate encrypted manifest and exact database/object
   identity, checkpoint and journal chain through independently anchored latest
   head; reject any pending intent until reconciled. Apply committed denies
   after snapshot checkpoint in sequence to staged DB, idempotently using
   typed operation UUIDs (no arbitrary SQL). Conservatively remove membership
   for ordinary role changes/demotions (except ownership transfer below),
   disable account, permanently close project regardless of later admission
   unless independently authorized new grant. Ownership transfer is a typed
   atomic pair: remove old Owner's authority, never silently replay a promotion
   or remove both then claim healthy catalog. Require explicit independently
   authorized replacement Owner designation in the staged DB while fenced;
   verify exactly one Owner and catalog invariants before OPEN. If prior or
   replacement Owner missing/disabled, keep fenced pending authorization; do
   not guess an owner or restore the old Owner's access. Test transfer after
   snapshot, transfer followed by removal/closure, and crash between paired
   changes; closed project does not require replacement owner. Never replay
   grants from a stale snapshot; require explicit fresh admission.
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
both processes. Enforce a DB-level fence in addition to host leases: use a
separate operator control connection to set both runtime roles (and journal
broker) NOLOGIN and revoke CONNECT for them (including inherited/PUBLIC
CONNECT; verify effective privilege), terminate remaining runtime/broker
backends after graceful drain and verify `pg_stat_activity` has none and
`pg_prepared_xacts` has no outstanding writer transactions for the target DB.
No runtime may SET ROLE into maintenance. If a backend cannot be stopped or
there is an unresolved transaction, no snapshot/promotion; never kill another
unrelated database's job. Maintenance-only credentials, not runtime roles,
perform snapshot/restore and read-only candidate checks. Candidate testing that requires writes uses an isolated disposable synthetic
DB with synthetic runtime roles, not the read-only staged candidate role or
reopened live runtime credentials. Record both role/connection fences and exact DB identity
in drain receipt. Restore login/CONNECT only at verified OPEN under exclusive
fence, with new epoch and verified release; on partial grant/open failure
close DB access again, refuse admission and recover. If any drain fails, no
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
Record reviewer, SHA, verdict and fixes; no self-review substitution. Initial
independent Opus review of a032975a17f58f653781840b6cadde93c5016028 returned
2 high, 5 medium and 1 low findings (private review log). This revision
addresses receipt proof/DB enforcement, FIFO and project hot-row locking,
ownership replay, DB fence, privileged reseed and clock/anchor lock order;
the fix-check of f2682842bbb5591b5ea2cc918518bb56587213d2 returned NOT PASS
(0 high, 3 medium, 5 low). Per Producer re-brief 19:50 UTC this follow-up
specifies the exact authority principal/ACL/function manifest, canonical
user/member lock modes/order and mandatory deletion for marker closure.
The five lows are also addressed in the proposal: no FIFO discard,
one permit/NOWAIT revoke, pinned trigger ordering and pre-clock permit,
explicit fenced dump-load order, cross-project user-disable latency test.
Focused independent check of the three mediums is required; no automatic
repeat of spent full fix-check. Inventory remains open; Producer deferred
it for draft publication/final rehearsal, not permission to infer empty
archive or promote an unidentified DB. Reconcile inventory timing explicitly
before implementation/signoff under the current phase plan. On PASS create
coordinated Research companion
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

## 7. As built

Claude took the build over from Zodex on 2026-12-21. Running it under the real
restricted logins, instead of a superuser, changed these details. None relaxes an
identity, removal or migration rule.

- **Write sessions are not row-locked in shared mode.** `FOR SHARE` needs UPDATE,
  which the Authoring login must not have, so every save failed. The catalog lock
  already orders a save against a removal; a session is immutable and only its own
  connection deletes it.
- **Authoring's grants are one exact table** (`SHARED_RUNTIME_GRANTS` in
  `project-service-host/src/migrate.ts`). The offline migration resets to it and
  startup refuses any difference, in either direction.
- **`vera_authority_state_owner` also gets `SELECT (id)` on `users` and
  `projects`.** The delete allocator checks that the pair still exists before it
  writes a tombstone.
- **The shared step is authorization migration 003.** `main` took 002 for the
  Researcher role (#1184), so the old member table and the catalog accept the same roles.
- **Old records move by copying.** `relocateAuthoringArchive` reads the old
  database, refuses one with live edits still waiting to be saved, and compares
  every row afterwards.
- **An update migrates a restored copy**, not the running database. Undoing a
  failed update is reopening the original, so no accepted save can be lost.
- **People may join between a backup and a restore.** Joining is not journaled, so
  the comparison with the backup recognises it by its number, which the clock can
  only have issued later. Every other difference still refuses.
- **A backup stays usable after an update or restore moved to a new database.** The
  running database is then compared from its own recorded opening.
- **A restore also cancels unanswered invitations and switches off "open to join".**
  Withdrawing either leaves no journal record, so keeping them could let a removed
  person back in.
- **Replacement owner:** the operator names one per project. Without a name, or
  with a name for a project that did not lose its owner, the copy stays closed.
- **Finished work never blocks a shutdown, however it ended.** A cancelled
  request, a server error, a dropped connection or a failed background save used
  to stop the service for good. The proof that nothing still runs is the closed
  database. For scripts it is the stored edit log, which also accounts for a script
  that cannot be saved yet. Work that has not finished still blocks.
- **A crash can be recovered.** Leases of a process that is proved gone are
  retired, with a permanent note. A service that dies during its own drain still
  keeps both closed until the operator recovers that same operation.
- **A restore also disconnects every paired Chrome.**
- **Permanent closure** (#286) is journaled as the removal of everyone. With the
  journal, both restores replay it: a project deleted since the backup is closed again.

Host wiring (launchd entries for Authoring and the broker, the host configuration
and the scheduled commands) belongs to #287: Authoring cannot start in shared mode
without the front door. When the original database is lost entirely, `restore`
refuses and `restore-lost` is used instead: it lets in only the Owner the operator
names for each project (Research `docs/design/1256-lost-original.md`).
