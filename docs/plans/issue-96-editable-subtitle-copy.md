# #96 — Editable subtitle copy: browser authority and implementation plan

**2026-12-28 · Phase 1 · plan only.** Checked against fetched origin/main
`6e2178ab9c8e4363d6d106ec1effaa0b9bf6af61` (test: preserve unrelated
Research occurrence when deleting Stash group, #2401). The retained worktree
did not exist and neither local nor remote matching branch was found; created
and locked the named branch from this SHA. No prior progress/handoff was
present. Do not confuse this plan with delivered UI or release acceptance.

## Pre-work check

1. The future author can read and independently edit the English words shown
   to viewers for a particular saved non-English clip use. Today this plan
   lets the next authorized implementer avoid rediscovering the backend.
2. Authority: [#96](https://github.com/mbelinkie/vera-script-to-timeline/issues/96)
   and [spec Rev2 §6.12, Slice 8.1](../Script-to-Timeline%20Product%20Spec%20-%20Fable%20Rev2.md).
   The December 28 11:29 UTC Producer comment authorizes a plan plus only
   already-approved cloud pieces. The December 22 comment removes milestone
   deferral, not required approvals.
3. Simplest future implementation uses the existing versioned sidecar API,
   a narrow authenticated browser adapter and exact approved rebuilt regions.
   No new database, contract, provider or compiler.
4. Plan fits a session; future UI needs its separately bounded approved states.
5. Reuse existing fixtures and tests; no new checking infrastructure or
   additional product code in this phase.
6. Visible finish for this run: committed plan and later verification report,
   not a completed screen. Actual finish: saved copy persists on reload,
   original and second occurrence unchanged, exact design and role checks.
7. No Resolve check for 8.1; delivery belongs to #98.
8. No new dependency invented. #96 explicitly names #62 and #393; record
   authority gaps below, not an added blocker or a decision to reopen #62.

## Authority and scope crosswalk

| Source / accepted boundary | Evidence and owner | Remaining #96 question |
| --- | --- | --- |
| Rev2 §6.12 (667–699), §8.1 (2086 onward) | Primary English copy on card, source-language label (example Spanish · English subtitles), original and baseline in inspector, occurrence-specific attribution, refinement and segment-level mixed-language treatment. | Exact current presentation, interaction and honest incomplete states. |
| [#393](https://github.com/mbelinkie/vera-script-to-timeline/issues/393) | Closed completed; Producer backend split Nov 1, readiness Nov 14. Merge #570 (`8311a75cb`); existing immutable sidecar and strict service/API tests. #862/#887 adds CRLF preservation. | Do not redo backend. V1 one segment is not full mixed-language cue/clamp evidence. |
| [#97](https://github.com/mbelinkie/vera-script-to-timeline/issues/97) | Closed completed; Dec 10 release limited to offline compiler/style. Merge #1440 (`940d3bd87`). | No project preset persistence, UI, manifest or native delivery under that release. |
| [#98](https://github.com/mbelinkie/vera-script-to-timeline/issues/98) | Separate edition-aware Studio/Free delivery. | No build or delivery changes here. |
| [#62](https://github.com/mbelinkie/vera-script-to-timeline/issues/62#issuecomment-7426528351) | Closed NOT_PLANNED Dec 4, explicitly superseded by DF-83 under #692. | Cancellation is not acceptance. |
| [#692](https://github.com/mbelinkie/vera-script-to-timeline/issues/692) | Open; current M4 umbrella and DF-83 final conformance, both 1280×800 and 1024×768; original register retains feature-specific owners. #125 r29, #642 r30, #59 r36 for adopted surfaces; later one-VERA changes supersede old shell/project links. #60/#61 separate later design verification. | Obtain exact accepted subtitle state/interaction, role and data disclosure decision through existing owner, not a speculative prototype or additional dependency. |

Current source anchors: [r29 handoff](../prototypes/issue-125/r29/README.md),
[r36 handoff](../prototypes/issue-59/r36/README.md) (accepted #59 comment
7083616680, archive SHA-256
`ba77cbe66de9e19941164d5105b6c6a292a0eb9bc6e000df0e7528d11127`),
`design/fidelity/references.json` (s03-r36 carries r29/r30 cards),
`scripts/df-lift/regions/z31.lift.json` (narrated, Viewer narrated, wordless
comment and Viewer states), `design/fidelity/regions/z36.json` (F19 flag and
compare, authority f19-compare-r3, still pending), and the
[design story playbook](../CLAUDE_DESIGN_STORY_PLAYBOOK.md). The old
`docs/DESIGN-FIDELITY-PLAN.md` path cited in #692 is absent at this SHA;
use the current register and checked-in reference manifests. Text search of
the r29/r36 handoff Markdown, region/state manifests and prototype
Markdown/JSON for subtitle-copy/English-subtitle states did not establish a
specific accepted subtitle edit/inspector state. The archived
`docs/prototypes/issue-26/README.md` treats subtitle-copy authoring as later
scope. This is a bounded source audit, not a visual inspection of every
archived export; no screenshot comparison or independent design acceptance
claimed. Existing footage and range states are not authority for a new
subtitle editor. Do not treat the prep brief as design approval.

**Disposition:** no production piece qualifies on the verified current
authority. A browser adapter would add access to saved private transcript
and history data; no exact approved browser presentation/disclosure boundary
was established. A region-only helper without an approved consuming state
would be speculative. Stop at this plan under the Dec 28 cloud-only scope.

## Existing backend and identity (verified code map)

Paths below are relative to repository root at the pinned main SHA.

- `packages/contracts/src/subtitle-copy.ts` (9–35, 37–140, 142–227):
  SubtitleCopyTrackV1 stores an exact canonical ResearchClipSnapshotV2,
  distinct track/occurrence/segment UUIDs, positive track and segment versions,
  sourceLanguage, reviewState and reviewerId. One source-spanning segment
  has source first/last segment IDs, transcript-clock start/end ms, precision
  word/cue/estimated, englishText, and timingOverride strictly null.
  pinnedSource reconstructs canonical snapshot with snapshotResearchCandidateV2
  and sameAuthoringJsonV2; languageFor normalizes language, absent to und,
  refuses en and en-*; mixed/mul/und follow subtitle-required path. Text
  nonblank, <=16000 UTF-16 code units, tabs/LF/CRLF allowed, lone CR/control/DEL
  refused. deriveSubtitleCopyV1 returns v1 needs_review; reviseSubtitleCopyV1
  requires unchanged full pin and expected version, changes only English
  text, increments both versions and records reviewer; approveSubtitleCopyV1
  increments track only, refuses already reviewed. No unapprove/delete.
- `packages/project-documents/src/research-choices.ts` savedVisualOwners
  (197–261), enumerateResearchOccurrences (263–275), assertFrozenResearchPinsOnPut
  (279 onward): traverse active draft and Stash; primary standalone row.id,
  additional standalone payloadId, narrated primary/waiting/overlay payloadId,
  attachment clip.id. The active return-eligible note's single base row_start
  slot is an exact schema-validated mirror and excluded as duplicate owner.
  Reject duplicate persistent IDs; filter to transcript evidence and bound
  enumeration. Never use clipId, slot/event ID, title, repeated-use ordinal
  or row ID for a different owner. Generic PUT cannot retarget frozen owners;
  authorized Research choice changes saved source explicitly.
- `packages/project-documents/src/subtitle-copy.ts`: DTOs 22–80,
  verifiedRevision 131–157 checks track/content/source/request digests,
  identity and persisted provenance; savedDocument 159–175 verifies durable
  head; savedPin 177–180 uses enumeration; currentCopy 205–212 checks head
  versus revision. SubtitleCopyService.authorized 232–250 uses
  ProjectAuthorizationService.withAuthorizedMutation, bounded serialization
  retry. get 252–265 returns not_derived, current, stale or orphan; current
  means saved Timeline pin, not latest Research. history 267–289 uses
  view_history, descending exclusive cursor. derive 291–300, edit/approve/
  rederive 302–312 call write 314–410.
- write validates UUID, digest, expected version and operation, fingerprints
  request, checks cross-operation mutation receipt
  (`packages/project-documents/src/service.ts` assertNoForeignMutation),
  locks saved document head, checks exact pin digest, then actor/mutation
  replay. New derive requires document revision/digest CAS and no sidecar;
  other writes require version CAS, stale source refused except explicit
  rederive on changed pin. Rederive retains track/segment IDs, increments
  versions, resets review and preserves prior revisions. Insert immutable
  history then advance sidecar head atomically; unrelated ordinary document
  saves do not increment sidecar version. No automatic translation.
- Existing migration `packages/project-documents/migrations/005_stt_subtitle_copies.sql`
  owns heads/revisions and immutable/contiguous history guards;
  `src/migration.ts` applies it. `packages/project-service-host/src/serve.ts:503`
  installs service; `src/migrate.ts:100–101,277–278` enrolls head/append tables.
  No additional storage or migration. Source, baseline, reviewer and mutation
  history remain in Timeline; never change Research, media, or build records.
- `packages/contracts/src/subtitle-captions.ts` currentReviewedCopy (224),
  effectiveTiming (256), compileSubtitleCaptionsV1 (312 onward) consume exact
  current reviewed copy and a frozen versioned preset. Compiler tests cover
  deterministic output, preserved words/timing, warnings, stale/missing
  refusal and explicit export-bounded override. The latter is not permission
  to add a timing editor here. No source-to-translated-word mapping or
  segment-level mixed-language/clamp proof follows from these tests.

## Wire boundary

`packages/project-documents/src/api.ts:295–360`, under
`/v1/projects/:projectId/subtitle-copies/:occurrenceId`:

| Method/resource | Exact allowed payload/query | Result |
| --- | --- | --- |
| GET base | No query | 200 SubtitleCopyView: projectId, occurrenceId, documentRevision, documentDigest, binding, currentSourceDigest, track, digest. |
| GET revisions | limit, beforeVersion only | 200 history, revisions (actorId, operation, version, clientMutationId, createdAt, digest, sourceDigest, track), nextBeforeVersion; absent history 404. |
| POST derive | expectedSourceDigest, expectedDocumentRevision, expectedDocumentDigest, clientMutationId, optional writeSessionId | 201 new, 200 identical replay. |
| PATCH base | operation edit or approve, expectedSourceDigest, expectedVersion, clientMutationId, optional writeSessionId; englishText required only for edit | 200 receipt. |
| POST rederive | expectedSourceDigest, expectedVersion, clientMutationId, optional writeSessionId | 200 receipt. |

All writes return projectId, occurrenceId, version, digest, clientMutationId,
duplicateDelivery. No caller-supplied source, actor, timing, track or provider.
400 malformed, 401 unauthenticated, 403 denied, 404 missing/unsupported,
409 stale/conflict/domain refusal, 503 unavailable. A not_derived response
means a saved transcript-backed pin without copy, not that derive will
necessarily succeed (English-only or invalid baseline may be refused).

### Browser/route chain (future, only after approval)

1. `packages/project-service-host/src/account-session.ts:246–284` resolves
   /authoring path, blocks non-allowlisted query, checks sameOriginBrowser,
   verifiedSession, CSRF. 285–320 direct routing for enumerated features,
   not subtitle. 321–359 resolves project, uses x-vera-write-session for
   ordinary writes and authorizeRequest(edit_document). It overwrites
   body session only for document/extras/restore, not arbitrary routes.
   361–386 creates per-session authoring handler with session.authorization
   and no-store/referrer protections. Do not expose arbitrary /v1 proxy,
   caller bearer, or forged body session.
2. `src/authoring.ts:1230–1283` explicit method/path allowlist,
   query restrictions, same-origin and local launch/session proof guards;
   1327–1335 dispatch existing research-range adapter.
   `src/research-range-authoring.ts` isResearchRangeRoute/savedResearchUse/
   handleResearchRange demonstrates exact server-origin project calls and
   narrow response; its range view intentionally omits transcript details.
   Neither allowlist has subtitle-copies at current SHA. Proposed exact
   matching browser route only after approval, using same project API and
   session credentials, strictly rejecting unknown fields, query and method.
   Inject trusted lease from gateway for writes, reject client-specified
   conflicting session, preserve downstream transactional reauthorization
   even for replay. For history allow only bounded existing query keys at
   both gateway layers; no general query bypass. In enrolled local mode
   retain proof and existing authorization; do not invent fallback when
   account mode denies access. Limit returned provenance to approved needs;
   no broad transcript/history prefetch or logging, no live Research read.
3. `packages/project-service-host/browser/next/authoring-role.js`
   canEditAuthoring and scriptPageRole. `z31-footage-model.js:97–159`
   footageOccurrences traverses active rows, emits placementId/payloadId/
   clipId, pin transcript fallback, selected range, repeated-use badge;
   excludes hidden attachment owners and Stash as card sources.
   `z36-range-model.js:8–40` savedRangeUse/cardForUse maps occurrence IDs
   to pins and cards, but attachment cardForUse uses row+clip heuristic:
   instead verify the exact mirror predicate in savedVisualOwners and
   unique mapping, refuse ambiguity. Use saved source identity not working
   draft projection; selectedRange/selectedSeconds (27–48) use logged
   frame binding and ms; playedRange (60–68) is approximate display,
   not subtitle cue alignment.
4. `z31-footage.js:28–49` footageText uses displayName or transcript for
   standalone, title for narrated; createFootageCard 74 onward,
   paintFootageFrame 162, mountFootage 209. `81-z31-footage.region.js`
   read loads saved comment evidence, styleStates picks existing templates,
   mount supplies saved document, role, picture and writability, disposes
   listeners. Add separate approved viewer-English text and language label,
   not rewrite pin transcript, title, label, comments, sound, repeated-use
   or source card fallback. Keep keyboard/focus, drag boundaries, compact
   geometry and existing actions. Do not manually edit generated CSS.
5. `82-z36-range-update.region.js` project-lifetime controller skips
   Sorting and disposes on release; `z36-range-update.js` createRangeUpdate,
   uses, paint, read (22–138) demonstrates lifecycle, saved head and
   authorized calls. Future subtitle controller should deduplicate bounded
   lazy reads keyed by project/occurrence/full saved pin/head, discard late
   replies on project, role, head or source change, cancel on disposal,
   avoid per-render N+1/polling. For primary card text agree a bounded
   read strategy before enabling feature; no invented bulk API or stale
   presentation as current. Preserve draft through ordinary rerender.
6. `z50-script-writer.js` acknowledged (630), rangeWrite (868–882),
   adoptRange (884–896), request:live?.send (1411), `live-script.js:728`
   lease acquisition. Wait for settled saved head and writable session,
   use authenticated request. Sidecar write does NOT advance script head:
   never call adoptRange or generic PUT for it. Retain exact body and UUID
   for one lost-response replay, validate receipt identity/version/digest/
   mutation ID; GET readback must match receipt and current binding, or
   present conflict/uncertain and preserve draft. A later concurrent head
   is not proof of current saved text; verify history where allowed without
   auto-retrying CAS with new tokens. On revoke/lock cancel pending action,
   never automatically replay after promotion. Generic script Undo/history
   must not pretend to revert append-only subtitle sidecar.

## State and role matrix (behavior requirements, not approved UI copy)

| Saved state | Display/proposed action with valid write session | Required refusal / transition |
| --- | --- | --- |
| English-only / local / no transcript evidence | Existing card; no translated-copy action. | No fake translation/identity. |
| Eligible not_derived | Distinguish baseline from reviewed viewer copy; explicit derive. | Missing/invalid translation refuses; no provider fallback. |
| Current needs_review | Exact English, original/baseline distinct; explicit approve or edit. | Derive v1, approve track v2, edit increments track+segment and records actor. No auto approval. |
| Current reviewed | Exact reviewed words; explicit changed-text edit. | Unchanged/blank/oversized/control refused. |
| Stale | Historical old copy marked stale, explicit rederive against current pin after review. | No old edit/approve; rederive increments versions, needs_review. |
| Orphan | Historical data only if approved for history display. | No write or attach to a different use. |
| Loading/error/uncertain/conflict | Preserve draft, distinguish absence from failed read; reread exact saved identity. | No phantom saved label, automatic write, silent overwrite or guessed caption. |

Roles (verified `packages/project-authorization/src/policy.ts`,
`src/service.ts:388–439`): Producer and Editor have view_document,
view_history and edit_document; Viewer and Researcher have read/history
only; unknown/nonmember denied. Archived projects read only. Revoked
membership/session or stale membership/admission generation denied/conflict
even on replay. The server lock rejects edit_document for non-lock-authority
roles, so Producer has a service-level exemption; browser scriptPageRole
currently maps any locked receipt to Viewer. Do not expand UI permission on
that basis: future locked-script presentation follows accepted browser
behavior, test Producer/Editor separately and record server/UI distinction.
All writes require authenticated current browser lease and service recheck;
do not weaken optional-session API compatibility or invent new role.
Read only and history disclosure still require explicit approved browser
scope; no automatic wider Research access.

## Verification plan and remaining acceptance

Existing executable evidence, not run in phase 1: #393 contract tests cover
two uses, exact immutable source, approval, missing/mixed/English language,
invalid text, stale CAS and forged timing; service tests cover unrelated
save, stale/orphan, history, cross-op IDs and revoked editor replay;
API tests at 77–166,168–215,217–225 cover two-use reorder/Stash/rederive,
strict route/body/query/role, unavailable refusal. #97 tests cover exact
reviewed timing, warnings, deterministic versioned compilation and stale/
missing refusal. Baseline commands for final phase (shared managed slot for
heavy tests; no concurrent installs or aggregate checks):

- `npx vitest run packages/contracts/test/subtitle-copy.test.ts packages/contracts/test/subtitle-captions.test.ts --maxWorkers=1`
- `npx vitest run packages/project-documents/test/subtitle-copy.api.test.ts packages/project-documents/test/subtitle-copy.service.test.ts packages/project-documents/test/migration.test.ts --maxWorkers=1`
- `npx vitest run packages/project-service-host/test/research-choices.host.test.ts --maxWorkers=1`
- `node --test scripts/df-lift/z31-footage-model.test.mjs scripts/df-lift/z36-range-update.test.mjs scripts/df-lift/z50-script-writer.test.mjs`
- Final managed `npm run validate:fast` at clean committed SHA; not this
  phase. No new code or guard to mutate; N/A, not a passing mutation claim.

Future approved implementation: extend account-session.test.ts /
account-session-direct.test.ts, research-choices.host.test.ts patterns,
z31-footage-model/mount/r36, z36-range-update and z50 writer/live-script
tests with exact route, trusted lease, no extra read fields, role/lock,
wrong identity, repeated occurrence, stale late read, same-ID retry and
receipt mismatch tests. Mutate each newly changed auth/identity/CAS/
readback guard in separate scratch, require appropriate focused test fail,
restore and rerun. No changed guard in this plan.

| Future acceptance fixture | Evidence required |
| --- | --- |
| Two uses of synthetic Spanish clip, plus English, mixed, und and missing translation | Approved card/inspector states at 1280×800 and 1024×768; original/baseline clearly distinct; no unsupported derive. |
| Derive first, edit, reload; approve second independently | Exact receipt + GET version/digest/reviewer, unchanged second copy and Research pin/other script contents; compare immutable source bytes. |
| Move/reorder/Stash/restore and explicit Research update | Stable authoritative identity, copy survives moves; stale old revision marked; edit refused; explicit rederive retains history. |
| Trim and mixed-language segmentation | Exact segment evidence, correct clamp/rebase without rewriting source times. V1 one source-spanning segment and approximate range UI do not prove this: record gap, separately approved contract/evidence needed, no proportional word slicing. |
| Viewer/Researcher, demoted/revoked Editor, lock/archived, project switch | Read-only controls, server denial, no stale response adopted or data leaked. Producer lock exemption separately tested. |
| Transport lost/duplicate, stale CAS, unavailable service, missing source | Same mutation replay at most once, draft retained, exact receipt/readback, honest unresolved result, no automatic retries on conflict. |
| Keyboard/drag/focus, repeat badge/comments, compact layout | Same accepted design/app state at both sizes; non-color states, no accidental drag or general Undo mutation, no first paint regression. |

Use generated offline fixtures only, exact approved immutable design and
actual browser, named Producer or delegated deterministic review under
#692/playbook. No real data, native Resolve, paid calls or deployment.
No visual acceptance was performed.

Out of scope: new design or lookalike mockup, unaccepted schema/API/permission
changes, provider acquisition or translation generation, Research service
changes, external accounts, destructive migrations, retention/sharing
changes, local/native agent operations, Resolve, new caption style/compiler
or preset persistence (#97/adjacent scope), manifest/build/delivery (#98),
new bulk endpoint, auto-approval/retiming/undo. These are exclusions and
acceptance gaps, not invented Dependencies.

## Phase and delivery disposition

Acceptance box 1: plan written; final verification/review still pending.
Box 2: existing backend evidence identified, no new UI tests or delivered
behavior. Box 3: no retained user-facing outcome or clamp evidence.
Box 4: no named acceptance review yet. **Do not close #96.** Final phase
should verify the documentation-only candidate, retain exact test results
and PR text **Refs #96**, explicitly suppress automatic Closes. Director
Dec 28 13:00 UTC hold prohibits push/open PR until cleared; retain local
branch. No aggregate gate, browser comparison or native evidence in phase 1.
