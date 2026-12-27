# #380 — Backend project setup and durable typed document storage

Scope: new `@vera/project-documents` workspace. No browser UI, hosted API server,
identity provider, Research access, local companion, Resolve, media, or migration
of existing v1 projects. #379's `ProjectAuthorizationService` owns identity,
membership, roles and write-session revocation; this service shares its **same**
PostgreSQL pool. Deployed Postgres, backups and secrets remain with #159.

## Contract and endpoint boundary (package-local HTTP v1)

All requests use JSON with a hard 512 KiB request-body limit, and all responses
use JSON, `Cache-Control: no-store`, and `X-Content-Type-Options: nosniff`.
Trusted suite authentication is checked **before** any request-body parsing;
without a configured `SuiteIdentityPort`, even syntactically correct requests
fail 401. The adapter must never trust issuer, subject, actor, role, or Research
IDs from user-controlled JSON/headers. Unknown input properties are rejected.

| Method | Route | JSON input | JSON output |
| --- | --- | --- | --- |
| POST | `/v1/projects` | `{clientRequestId: UUID, projectId: UUID, title: string, document: ScriptDocumentV2, settings?: AuthoringProjectSettingsV1 or V2}` | `{project, documentRevision, documentDigest, duplicateDelivery}` (201 new, 200 replay) |
| GET | `/v1/projects/{id}` | none | `{project}` |
| PATCH | `/v1/projects/{id}` | `{expectedProjectVersion,clientMutationId:UUID,title}` | `{project,clientMutationId,duplicateDelivery}` |
| GET | `/v1/projects/{id}/document` | none | `{projectId,revision,digest,document}` |
| PUT | `/v1/projects/{id}/document` | `{expectedRevision,clientMutationId:UUID,document,writeSessionId?:UUID}` | `{projectId,clientMutationId,revision,digest,duplicateDelivery}` |
| GET | `/v1/projects/{id}/settings` | none | `{projectId,settingsRevision,digest,settings,effective}` (200 even when absent) |
| PATCH | `/v1/projects/{id}/settings` | `{clientMutationId:UUID,baseSettingsRevision,setting,value}` | `{projectId,clientMutationId,settingsRevision,digest,setting,value,duplicateDelivery}` |
| PUT | `/v1/projects/{id}/settings` | `{expectedSettingsRevision,clientMutationId:UUID,settings}` | `{projectId,clientMutationId,revision,digest,duplicateDelivery}` |

`project` contains only `{projectId,title,projectVersion,linkedResearchProjectIds:[]}`.
The API does not link a Research project or add any Research permission. `id`
in routes is the STT project UUID. New projects require a complete *caller*
provided v2 document; the backend never fabricates a collaboration hash or a
new blank typed document. Existing v1 documents are not converted.

Successful saves and idempotent replays are HTTP 200. Auth failures are 401
(untrusted/missing identity) or 403 (membership, role, disabled actor or
revoked session), invalid JSON/schema/IDs/revision keys are 400, unknown
resources after a membership check are 404, stale CAS or key reuse are 409,
and database outages/exhausted serialization retries are 503. Conflict
metadata includes only current revision/version and digest (or the selected
setting and its current value for PATCH) **after** authorization; error responses never leak SQL, provider details or media paths.
Unauthorised requests to both unknown and existing project IDs are equally
refused without exposing the document.

## Transactions and invariants

Migration ordering: existing #379 `applyProjectAuthorizationMigration`, then
`applyProjectDocumentsMigration`, under an independent advisory transaction
lock with a verified SHA-256 entry in `vera_schema_migrations`. No old
migration files or membership foreign keys change. The new forward-only
tables are `stt_projects`, `stt_document_heads`, `stt_document_revisions`,
`stt_project_settings`, `stt_settings_revisions`, and
`stt_project_title_mutations`. Revisions and title history have database
triggers forbidding UPDATE/DELETE. All persisted snapshots are **text**, not
JSONB (which can reorder normalized JSON); each has a separate server-side
SHA-256 of the exact UTF-8 text.

Create: authenticate; validate the complete v2 document, project and optional
settings; begin SERIALIZABLE; inspect `(creator_actor_id, clientRequestId)`;
recheck the creator's enabled identity under a `FOR SHARE` row lock so a
post-authentication disable cannot race the first-Producer bootstrap;
an identical replay must recheck current membership, while a changed payload
gets 409; otherwise INSERT new project, revision-0 head and immutable genesis,
optional settings head/history, then call #379's
`provisionFirstProducerInProjectTransaction` on the **same** SQL connection,
and commit. A duplicate `projectId` is a 409 rather than a grant/invite.

Document write: #379's `withAuthorizedMutation(...,'edit_document', operation,
writeSessionId?)` checks role and session under lock inside the transaction.
Only *then* look up the scoped `(project,actor,clientMutationId)` receipt;
same canonical request fingerprint returns its original revision/digest,
changed payload or expected revision is a 409. Otherwise compare the server
revision and immutable document.id/projectId, INSERT the revision snapshot,
then conditional `UPDATE head WHERE revision = expectedRevision`, and COMMIT.
Rollback on any error; retry only the complete SERIALIZABLE transaction up to
three times for SQLSTATE 40001/40P01. No optimistic retry of stale CAS or
silent overwrite. `liveHeadSequence`, `liveStateVector`, and `liveContentHash`
belong to the existing collaboration contract and are preserved verbatim;
they are **not** storage-revision values.

Project title and settings write: #379's `manage_settings` check shares the
same serializable write transaction. Both use a server CAS/version, scoped
idempotency key and immutable audit history. `settings.id` is immutable once
created. Optional settings start absent; first PUT with
`expectedSettingsRevision:0` creates server settings revision 1. The typed
`settings.version` and `settingsHash` remain as **supplied** and validated by
the existing schema for create and PUT, which do not recompute or assert that
the supplied hash represents the current settings bytes. PATCH computes a new
hash as described below. All writes separately compute `digest` over exact
saved text; `settingsHash` cannot grant permissions or override that
digest. This avoids falsely claiming a caller hash was independently verified.

## Acceptance evidence and boundaries

Use isolated PGlite for schema, typed validation, create/replay, CAS,
attribution/history counts, permission loss/session invalidation, malformed
HTTP inputs and rollback; read data after constructing a new service instance
against the retained DB. Run a two-connection disposable PostgreSQL test for
true concurrent CAS/role-write serialization (not possible to prove with a
single PGlite connection). Focused tests and typecheck/lint must pass in phase
1; phase 2 runs `npm run validate:fast`, mutation tests and whole-diff review.
No local-agent/Resolve or media manipulation is a valid check for #380.

## Phase 2 verification evidence (2026-11-05)

- Focused PGlite HTTP/service/model/migration tests cover create and reload,
  concurrency retry, CAS, receipt replay, permissions, rollback, creator
  disable between authentication and bootstrap, and actual streamed body size.
- A disposable PostgreSQL 16 test with independent connections passed the
  competing-writer CAS, editor revocation, and persisted-head checks.
- Seven deliberate mutations of authorization, revision/identity checks,
  idempotency, bootstrap provisioning and Research-link isolation **each
  caused its targeted test to fail**. The disabled-actor regression also
  failed before the creator-row lock was added, and passed afterward.
- `npm run validate:fast` completed the TypeScript checks and Python lint/
  mypy, but its Python fast suite reported 20 failures (2,148 passed, 43
  skipped), all in untouched older Python/Resolve/identity/word-timing areas.
  A separate checkout at `origin/main` reproduced 24 failures in the selected
  overlapping Python test files (191 passed). These are baseline/environment
  failures, not evidence that #380 broke Python. The complete GitHub CI gate
  remains unverified until the PR is opened.

## #1314 — Project settings v2 and per-setting saves

GET requires `view_document`; PATCH and PUT require Producer `manage_settings`.
GET returns revision 0, null digest and null settings for an unconfigured project.
Otherwise `settings` is the saved document represented as v2, including old v1
fields but not materialized defaults. Historical v1 rows are not rewritten.
The separate `effective` object supplies the new defaults:

- Narration pace: manual 150 words/minute; narrator voice: `inworld-arthur-tts-2-en-us-v1`.
- Video format: 23.976 fps, 1920x1080, 48000 Hz; image background: black.
- Still framing: Wide (100%, 0.5, 0.5), Tight (240%, 0.48, 0.27);
  default crops acquire the saved still's content hash when a still exists.
  Existing v1 optional fields retain their original absence semantics.

PATCH accepts exactly the four body fields in the table. Its eight keys are
`narrationPace`, `narratorVoice`, `videoFormat`, `imageBackground`,
`presenterImage`, `visualOnlyStillDurationMs`, `imageMotionDefault`, and
`hideEncodedBars`. Presenter image is one atomic value with `presenterStill`
and optional `framingProfile`; null removes the whole selected setting.
Null resets to the effective default (or absence for legacy optional fields).
Comparisons use canonical **stored** values, not effective defaults: absence
is null, and an explicit default is still a stored value. A stale base is
accepted if that setting has not changed (including A→B→A). Otherwise HTTP 409
returns exactly `{error:"setting_conflict",setting,currentValue,currentSettingsRevision}`.
A future base is 400. Identical mutation IDs and request bodies from the same
actor/project replay the original receipt, even after subsequent writes;
a changed body with the same ID returns `idempotency_conflict`.

PATCH merges into the locked current head, creates an immutable revision and
sets document `version` to that revision and `settingsHash` to the canonical
fingerprint of the document without `settingsHash`. The server digest is SHA-256
of the saved JSON text. For a legacy read the returned digest still identifies
the original stored v1 bytes, not the v2 read representation or the effective
defaults. Treat digest and settingsHash as opaque pins; do not recompute the
legacy digest from GET. Whole-document PUT/create still accept v1 or v2 and
preserve supplied hash/version; PUT retains whole-document revision CAS.
No build or screen behavior changes in this ticket.
