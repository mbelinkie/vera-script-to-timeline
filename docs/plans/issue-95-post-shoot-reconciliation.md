# #95 — Safe script changes after a shoot: implementation and acceptance plan

**Status:** partial, plan-first scope, 2026-12-28. Source inspected: freshly
fetched `origin/main` at `6e2178ab9c8e4363d6d106ec1effaa0b9bf6af61`.
No existing #95 plan or retained worktree was found at dispatch; the assigned
locked branch starts at that exact commit. Line references below refer to that
source, not to a proposed implementation. This is not a new design or approval.

## Authority and scope

The author must see which recording still matches, which words need recording
again, and what was kept; no edit may silently transfer an old approval or
erase a prior build. [Product spec](../Script-to-Timeline%20Product%20Spec%20-%20Fable%20Rev2.md)
§6.14–6.15 (lines 769–836) is the baseline: one explicit timing source per beat,
immutable prior conform, preserved source identity. Slice 7.5 (2067–2075)
explicitly requires the Producer to change wording in one beat and punctuation
in another after approving takes, see only the wording beat go stale, and
rebuild only that beat’s dependents using verified full-input hash reuse.
The mixed-edit offline test does not establish the rebuild/reuse proof. #95's original backend
was separated into #392 (Producer, Nov 1). The canonical dependencies are
[#62](https://github.com/mbelinkie/vera-script-to-timeline/issues/62),
[#47](https://github.com/mbelinkie/vera-script-to-timeline/issues/47) and
[#392](https://github.com/mbelinkie/vera-script-to-timeline/issues/392);
the Dec 28 prep records all closed, #62 superseded by DF-83/#692 rather than
accepted, #47 and #392 completed (#392 via #1438). Do not reinterpret this as
full visual acceptance or add dependencies. #95's Dec 21 release of old defer
wording preserves all approval requirements. The Dec 28 11:29 Producer scope
authorizes a checked-in plan then only already-approved cloud/offline work;
the 13:00 Director hold prohibits push and PR creation until cleared.
Use Refs #95, not Closes, while any acceptance box remains.

Pre-work: the user-facing gain is reliable disclosure without losing recordings.
The smallest useful slice is this map and a focused synthetic regression only
if a distinct approved gap remains; it fits one day, no new harness, product
design, schema or service. Finish visibly with a local committed plan and
recorded evidence; no real Resolve check is authorized or needed for this slice.
Later native structural acceptance follows #520 with generated data, separately
authorized. No new dependency or child issue is proposed.

### Approved surface and existing owners

[Recording status r6.3 written rules](../prototypes/issue-1531/r6.3/rules.md)
(approved Dec 22) and its paired 1400×1000 / 1024×768 assets and SHA256SUMS:
C1–C5 hold first spoken-word edit, show evolving edit, Continue applies once,
Cancel discards, personal reversible warning setting, margin tint/marker;
F1–F5 ordered Recording panel, filters, first/last words and quiet states;
N/W1/W2 missing **picture**, not missing voice. Part 4 governs punctuation,
case, spacing, split/join, deleted sentences, typed-back words, jump cuts,
keyboard and offline restore. No presenter name. The asset images themselves
have not been visually inspected in this Linux phase.

| Scope | Existing owner / authority | Current disposition |
|---|---|---|
| Sentence status and retained choices | #1928, technical | Landed calculation; verify contracts, do not duplicate |
| Recording list, saved-revision refresh | #1929, technical/design | Landed region; existing browser suite; visual acceptance not rerun |
| Held input, Continue/Cancel, live quote, marker, project warning preference, compare/restore | #1930, Producer tries feel in running app | Prep records open; touched helper exists but grep shows no production caller. r5.1 comparison/restoration absent per Dec 27 comment; wait for accepted design, not a replacement |
| Missing-picture chip, take access | #1931 / #1150 / #90 | Shared status helper already present; remaining approved chip/takes UI stays with owners |
| Design fidelity | DF-83 / #692, design authority | #62 supersession is not a pass; exact-size independent visual review remains |
| Offline approval and conform | #392/#47, deterministic technical evidence | Existing implementation; no backend rewrite |
| Recorded build integration, cache/reuse and native delivery | Existing recorded-conform/build owners and Phase 10 for manual timelines; Producer where consent is needed | No accepted V2→offline approval bridge demonstrated; identify authority before work, not a new dependency |

Issue dispositions/comments above are from the supplied current issue/prep
snapshot; no remote issue or PR metadata was changed.

## Two separate paths; neither is authority for the other

### A. Offline Python: explicit choice → verified performance → fresh preview

1. `python/vera_timeline_agent/presenter_approvals_cli.py:main` (54–87)
   loads generated `takes.json`, observed video identity, and separate
   `approvals.json`. Choices/choose/undo/list are explicit; list derives
   JSON/text reports without altering takes or approval sidecar. Report
   row-N identifiers are current positional IDs, not V2 stable row UUIDs.
2. `presenter_approvals.py`: `validate_takes` (174), `row_context`
   (213), `passage_signature` (218), `matched_context_rows` (269) match
   normalized spoken passages and occurrence context, not position or fuzzy
   transfer. `freeze_read` (440), `match_frozen_read` (480) retain exact
   source, words/said evidence and frame cuts including alternates. Numeric
   punctuation can change meaning. `validate_approvals` (755),
   `load_approvals` (888), `_record` (902), `_locked` (944),
   `_atomic_save` (969), `choose_approval` (1063), `undo_approval`
   (1147) maintain separate revisioned audit history, logical keys,
   serialized writes and atomic replacement; repeated/undo choices cannot
   be retargeted by reused row positions.
3. `project_decisions` (1259) / `_project_context` (1288) classify current
   keys, changes, review and orphaned decisions. `approved_performance`
   (1626–1729) projects current order, checks pinned source SHA/fps/duration,
   rematches active **and every alternate**; any failure yields
   `needs_another_look` with diagnostic saved reference, never usable cuts.
   `approved-performance/1` carries revision, source, rows, possible
   abrupt joins, orphan history. Explicit temp_voice, needs_pickup and
   no_spoken_line are separate choices; new speech is undecided until chosen.
   Prep notes #392 diagnostic limitations (mixed B→B' may label new rather
   than changed; nearby reapproval can classify removed history superseded).
   No relaxed guard or backend rewrite here.
4. `recorded_conform.py:approval_blockers` (232) refuses missing/reordered
   rows, undecided/pickup/stale/unknown choice, missing active range or
   unclassified orphan; proven removed/superseded history is not a blocker.
   `conform_snapshot` (261 onward) revalidates takes and approvals, then
   calls performance, blockers and projection, verifies exact
   `take-word-marks/1` script bytes/text/hash, camera SHA, FPS/duration,
   ordered passage roster, frozen V2 document and compiler metadata/digest.
   `_spoken_token_binding` (117), `_block_binding` (178) bind actual
   current words and approved frames, not proportional old timing.
5. `recorded_conform_cli.py:build_preview` (197), `main` (330) fingerprint
   inputs, require separate new output, derive dependencies and impact,
   run the exact V2 compiler on private staging, recheck changed inputs
   before publish. Output includes immutable snapshot, script-document,
   compiler-dependencies, impact JSON/text and preview-only silent carriers.
   Exit 0 verified preview, 1 refusal/no snapshot, 2 reconciliation
   required (not compiler-ready). Never overwrite prior directories or treat
   silent carriers as delivery audio. No Resolve mutation or provider action.
   See [presenter takes instructions](../presenter-takes.md) for local workflow.

### B. V2 saved script + immutable catalogue → status read → Recording list

1. `packages/project-documents/migrations/007_stt_presenter_recordings.sql`
   stores project-scoped immutable recordings (source SHA identity), analysis
   revisions/digests and readings/takes; no raw media/local paths or choices
   in that catalogue. Choice IDs and word anchors are in the V2 document,
   separately from local sidecar. `packages/contracts/src/presenter-sentences.ts`
   (`spokenWords`, `sameSpokenWords`, `presenterWords`, `presenterScript`,
   `matchPresenterSentence`) owns V2 stable-word and spoken-content matching.
2. `packages/contracts/src/presenter-choices.ts:applyPresenterChoicesV2`
   (459), `presenterRunTokenIdsV2` (266), `settlePresenterChoicesV2`
   (684), `lostPresenterChoicesV2` (793), called by
   `authoring-v2-rows.ts` (~4030) and `authoring-v2-stash.ts` (~111),
   preserve choices through normal edit/move/removal commands (the explicit
   `edit_presenter_choices` branch at 2583 and ordinary settlement at 4030) and guard
   lost decisions, with documented deleted-Stash/last-row exceptions.
   Use the normal saved-document edit path and existing revision/conflict
   controls; never directly edit the catalogue or invent a second choice store.
3. `packages/contracts/src/presenter-recording-status.ts:presenterRecordingStatusV2`
   (799) → `readStatus` (803) → catalogue, historical saved scripts,
   `readScript`, `sentenceStatus` (~871), `rowEntries` (~922). Walks
   readable active narration in script order, keeps removed evidence and
   names unreadable rows. Separates recorded/changed/never_recorded,
   chosen/partly/suspended/none, available/offline/unknown, and picture
   not_needed/undecided/present/missing. New candidate can satisfy status
   without releasing an original suspended choice. `recordedSentencesTouchedV2`
   (990) compares existing/proposed script via same stable-word matcher;
   currently only tests call it (git grep at source SHA). It is an input to
   #1930, not an implemented confirmation. `presenter-recording-list.ts`
   provides `presenterEntryWordsV2` and `presenterEntryQuestionsV2`.
4. `packages/project-documents/src/presenter-recordings.ts:PresenterRecordingsService`
   (329): `authorized` (337) uses project-scoped
   `withAuthorizedMutation`, action view_document for reads vs
   work_beside_script for publication, bounded serialization retries.
   `status` (401) reads current saved head, immutable first-analysis
   revisions, recordings and readings in authorized transaction; verifies
   saved document digests, asks optional availability port outside it
   (failure/no answer = unknown), loads earlier history for offline
   recordings, computes status/entry dates and returns document ID, revision,
   digest, project ID, entries and last shot date. `entryDates` (~456)
   can return null on damaged history. Status is calculated, never persisted.
   Read permission is not permission to change script, import, approve or build.
5. `packages/project-documents/src/api.ts` (~365–386) exposes
   GET /v1/projects/:id/presenter-recordings/status and existing authorized
   POST analysis publication (bounded payload / optional write lease).
   Service missing = 503. `packages/project-service-host/src/authoring.ts`
   (~172/1258) allowlists same-origin GET; `serve.ts` (~143) excludes
   dynamic status from immutable cache. No local approval-file API.
6. `packages/project-service-host/browser/next/recording-read.js:startRecordingRead`
   (13) requests /authoring/projects/:id/presenter-recordings/status,
   validates arrays/revision, coalesces refresh, rejects older revisions,
   backs off on failure and stops automatic retry on auth refusal. Last good
   status may remain; never use it to approve a newer edit or build.
   `98-z75-recording.region.js:read/mount` (21–52) starts nonblocking read,
   refreshes saved newer revision or visibility, using current session headers
   and no-store, timeout; `mark/goTo` (63–94) use row/token anchors and
   current DOM, not numeric position. `z75-recording-model.js` supplies
   labels, filters, sections and quote parts; `z75-recording.js:createRecordingList`
   (30), entryNode/render (~182–264) display counts, changed words, quiet
   states, retry, keyboard selection and scrolling without mutation. No client
   re-matcher or new fetch path.
7. Separate import boundary:
   `packages/project-service-host/src/presenter-import.ts:presenterScriptInput`
   (145), `PresenterImport.prepare` (603) → `pair` → `find` (639)
   reads authorized saved head, writes private script input with revision
   and digest, invokes local step and holds unreadable/empty/no match;
   `publish` (670) checks sync evidence, refuses out-of-range nudge,
   calls `services.recordings.publish` with existing submission;
   `createPresenterImportHandler` (762) is the authorized import handler.
   Publication records analysis and reading identities, not a human
   approval or conform. No new import, transcription, paid/provider call,
   native media, or permission changes are authorized here.

No evidence of a stable-ID/word/frame approval mapping from V2 into CLI
sidecar or immutable recorded build was established. In particular, a
`recorded` candidate, a status view, or a suspended choice must not become a
CLI take. Temporary voice preview after a changed sentence is not per-build
consent to use temp voice. If needed, agree an explicit mapping and per-build
authority contract with recorded-build owners before implementation; do not
invent schema or implicitly share data. On revision race, stale status is
disclosure only; recompute against the saved revision before any future
authorized action.

## §6.15 reconciliation case crosswalk

Evidence below is existing checked-in test coverage at the source SHA;
execution status is separately recorded below. Python test names refer to
`tests/test_presenter_approvals.py` (PA),
`tests/test_recorded_conform.py` (RC), and
`tests/test_recorded_conform_cli.py` (CLI).
V2 status tests are `packages/contracts/test/presenter-recording-status.test.ts`
(V2). These are distinct evidence systems, not end-to-end linkage.

| Requirement | Existing evidence / exact test | Remaining authority / acceptance |
|---|---|---|
| Unchanged normalized speech retains chosen take | PA `test_reanalysis_preserves_bytes_and_freezes_saved_cut`; RC `test_three_row_approved_snapshot_freezes_exact_source_tokens`; V2 "a moved row keeps its status and choice" | Verify preserved frame/word and choice identity, not just count; #392/#47 and #1928 |
| Formatting/case/punctuation/spacing retains assignment; meaningful spoken number edits do not | PA `test_projection_move_all_states_punctuation_and_current_order_joins`, `test_frozen_read_refuses_changed_wording_numeric_and_occurrence_count`; V2 "punctuation only", "meaningful number punctuation counts", "says nothing for punctuation, a split, a join, new sentences or lines that need recording anyway" | #1930 must prove no held warning for these edits, exact r6.3 |
| Wording changes stale, no silent approval transfer, unaffected neighbors stay | PA `test_projection_reword_one_row_punctuation_another`, `test_reworded_region_requires_independent_choices`; RC `test_changed_current_wording_refuses_even_with_fresh_prepared_inputs`; CLI `test_edited_script_preview_refuses_changed_wording_and_stale_evidence`; V2 "a partly deleted sentence is changed; its neighbour is not", "a newer take of the new words makes a changed sentence recorded again, with the old choice waiting", "a word inside the chosen words makes the choice wait; one beside them does not" | #1930 held edit and lossless Cancel/Continue, undo, collaborative recheck; compare/restore with approved r5.1 |
| New spoken beat needs recording, explicit per-build temp voice | PA `test_moved_neighbor_with_unrelated_insertion`, `test_projection_insert_and_middle_delete`; RC `test_collects_unresolved_and_orphan_row_ids`; V2 "before the first shoot: one entry a row, by section, on camera if any part is", "unrecorded sentences either side of a recorded one are two entries, in script order with the rest" | Existing offline explicit choices/refusal; browser-to-build consent not established, recorded build owner |
| Deleted beat excluded next conform, old approvals/builds kept | PA `test_projection_insert_and_middle_delete`; RC `test_confirmed_middle_deletion_does_not_insert_timing_row`; V2 "a whole deleted sentence adds nothing to the list and keeps its text, place and readings", "a sentence typed again after it was deleted is never recorded; undo brings it back" | #1930 removed row menu, r5.1 restore, #124 jump-cut policy; previous build integration proof |
| Split/merge requires explicit mapping where speech changes | PA `test_projection_split_or_merge_never_suggests_old_take` (accepted #392 no-guess rule); V2 "split: one reading spans two sentences", "join, two takes: one recorded sentence fed by both", "a join or split since the recording is no change, even to a line nobody recorded" | Distinct semantics: r6.3 unchanged spoken words need no warning; do not infer an approved cross-system mapping or new mapping UI |
| Move unchanged: preserve source, change order and downstream timing | PA `test_projection_move_all_states_punctuation_and_current_order_joins`; RC `test_moved_punctuated_passages_use_original_approved_cut_and_current_tokens`; CLI `test_edited_script_preview_preserves_approvals_and_uses_current_order`; V2 "a moved row keeps its status and choice" | #47 impact preview and native build evidence, no claim of browser linkage |
| Immutable timing spine and prior builds; no source mutation | RC `test_identity_mutations_are_not_silently_accepted`, `test_edited_roster_does_not_relax_evidence_guards`; CLI `test_immutable_output_same_inputs_are_byte_identical_in_two_destinations`, `test_source_changed_during_compiler_preview_refuses_publication`, `test_approval_changed_during_compiler_preview_refuses_publication` | #47/recorded build owner; real timeline preservation/metadata and incremental full-input hash reuse not proved by separate fixtures |
| Timing policies and impact (follow text, stretchable still, fixed excerpt, clip-led, protected manual) | RC frozen tokens/cumulative shifts; CLI exact V2 compiler preview, `test_real_v2_compiler_accepts_valid_preview_narration_without_resolve`; source shortages and protected timing remain explicit | Existing compiler/Phase 10 owners; no new event policy or Resolve writes, separately verify impact for each accepted policy before native acceptance |
| Honest missing/offline/unknown and explicit refusal | PA `test_stale_alternate_source_and_orphans_never_expose_build_ready_range`; RC `test_unresolved_orphans_still_block_even_with_resolved_current_rows`; V2 "a choice whose reading the catalogue does not have is changed, never recorded or a crash", "is passed in, and unknown is its own answer", "typing the original back does not restore an offline recording, until it is back", "a row whose stage direction is damaged is named, not guessed at" | #1930 offline marker/restore and #1931 picture-only disclosure; status read is not authority for build |

Additional evidence: V2 `presenter-choices-v2.test.ts` and property suite
exercise preservation; status "is only read: its saved bytes stay the same",
touched helper "names the recorded sentences the edit would change or remove".
`packages/project-documents/test/presenter-recording-status.test.ts` covers
synthetic owner save / Viewer read, reword/restore, history and unknown
availability, project isolation/read-only; `packages/project-service-host/test/
presenter-recording-status.test.ts` covers all member roles/outsider refusal;
`presenter-recording-list.test.ts` exercises display model and
`presenter-recording-list.browser.test.ts` covers saved-edit refresh, refusal,
retry, keyboard, filter, quiet and long-list states. PA concurrency and
atomic failure tests (1655 onward) protect old audit evidence. No source
mutations, provider or DB migrations in #95.

## Issue acceptance boxes and remaining steps

| Box | Status for bounded phase | Evidence / owner |
|---|---|---|
| Detailed plan before code | This document, pending review | Exact source SHA, call chains and safety/authority above; technical reviewer |
| Primary success and safety/failure focused automation | Existing tests mapped; execution below | #392/#47/#1928/#1929 tests; #1930/#1931 still own remaining UI-specific automation |
| Retained evidence demonstrates whole Phase 7.5 without scope creep | Partial only | Synthetic isolated path tests do not prove integration, design, incremental cache or native preservation; recorded build and design owners |
| Named acceptance authority completes issue-specific review/deterministic check | Pending | Independent technical review + required CI (held); Producer feels #1930 in real app, independent design/DF-83 exact assets, separate native owner only with authority |

Implementation order after this plan: do not rebuild existing matcher,
persistence or Recording list. Existing tests cover the proposed mixed
edit invariants separately (Python mixed punctuation/reword,
V2 neighbor unaffected, chosen and suspended IDs, touched helper and read-only
bytes). A combined V2 two-row punctuation + wording edit test would strengthen
evidence but is not necessary to introduce product behavior; final phase may
add it only if inspection identifies a genuinely missing regression, using
real edit commands, generated fixtures and existing test helpers.
No new guard is currently added; mutation check N/A for docs-only changes.
Later held-edit acceptance must use seeded Editor and Viewer, another
collaborator, rapid typing/paste/cut/autocorrect, cancel, continue once,
undo/redo, project-personal warnings on/off, punctuation only, typed-back
available vs offline, remove/restore, no guessed split/merge. Compare exact
r6.3 C/F/N/W assets at both sizes, without real recordings; use accepted
r5.1 before restore interaction. Re-run offline synthetic conform in separate
new output, verify old bytes/frames unchanged, refuse stale/ambiguous evidence,
new temp-voice choice explicitly authorized, only changed timing recomputed
where a verified build contract permits reuse. Native Resolve/manual timeline
acceptance is a separately authorized #520 structural loop, not this task.

## Verification

Phase 1 is plan-only; no product source, schema, UI or design changes. No
aggregate gate, browser comparison, live service or real media in this phase.

### Phase 1 executed evidence

All focused tests ran against the exact source SHA above, with only this
untracked Markdown plan present. Linux Zodex, Node 24.19.0/npm 11.17.0,
CPython 3.12.14/uv 0.13.7; generated fixtures only. The shared
`validation-slot/run.sh` was acquired immediately with
`VERA_VALIDATION_WAIT_SECONDS=60`. No competing aggregate command was started.
Bootstrap used the existing caches and locked dependencies; no lockfiles
changed. Terminal log: ticket folder `phase1-focused.log` (13:19:20–13:20:26
UTC; wrapper exit 0, session a9J3G2zK). Individual command outcomes:

- `uv sync --frozen --offline`: exit 0.
- `uv run --frozen --offline pytest -q tests/test_presenter_approvals.py tests/test_recorded_conform.py -k "projection or reanalysis_preserves or stale_alternate or moved_punctuated or confirmed_middle_deletion or changed_current_wording or historical_orphans or unresolved_orphans or edited_roster or identity_mutations"`:
  **30 passed, 90 deselected**, 3.69 s, exit 0.
- `npm ci --offline --no-audit --no-fund`: exit 0, 195 packages installed;
  npm warned of two esbuild postinstall scripts not covered by allowScripts.
  No dependency or install-script policy change made.
- `npm run test -w @vera/contracts -- test/presenter-recording-status.test.ts test/presenter-choices-v2.test.ts test/presenter-sentences.test.ts`:
  **315 passed in three files** (61 status, 45 choices, 209 sentences),
  18.28 s, exit 0.

No product code was changed; these are focused existing-source results, not
full compilation/validation or issue acceptance. Phase 2: full focused
Python including CLI, project-documents and host service/model tests, any
appropriate synthetic browser test and the managed `validate:fast` gate are
deferred to final phase; independent review and required CI remain pending.
No separate visual/native evidence, full gate, provider or real media check
was attempted. Preserve the local-only publication hold.

### Phase 2 recovery and bounded decision (2026-12-28)

Recovered the committed phase-1 head
`bb3e053aee11e61b6eb8ee7a351d9e857bc4a926` without uncommitted work.
The archived handoff records phase 1 done; the new assignment names phase 2
and explicitly authorizes recovery. No prior phase-2 gate receipt or published
PR association is present in the ticket records; no matching remote-tracking
branch was observed. The inspected main ref remains
`6e2178ab9c8e4363d6d106ec1effaa0b9bf6af61`.
Phase-1 results above are retained evidence, not new phase-2 executions.

**Decision: keep the authorized slice documentation-only.** Read the actual
existing assertions, not only the test names. The Python
`test_projection_reword_one_row_punctuation_another` checks formatting-only
classification, preserved take state, stale wording, no usable old cut or
alternate, and orphan reporting. The V2 "punctuation only" test checks both
chosen reading IDs and ranges; "change word h after the split, then type it
back" checks retained and suspended ranges simultaneously, then restoration.
The touched-helper suite distinguishes untouched punctuation/join from changed
spoken words; saved-service coverage checks exact revision/digest, changed
entry and restoration, while host coverage checks read-only role/project
boundaries. A second synthetic mixed V2 case would repeat those existing
invariants without proving the missing browser-to-build authority or
incremental conform integration. No independently authorized missing product
behavior was established. Do not add a redundant regression or edit another
owner's matcher, UI, contract, or schema. Mutation testing is **N/A**: no
production/test guard is added or modified.

**Author review:** reviewed the plan and complete docs-only diff for source
identity, dependency/owner attribution, stale vs current authority, permission
and read/write separation, retained evidence, unknown vs offline, explicit
consent and the no-publication boundary. Existing tests cited above support
the bounded decision. No material finding in the documentation-only slice;
the absence of accepted V2-to-recorded-build linkage, exact approved
held-edit/restore UI and verified selective-rebuild proof remains explicit.
This is author review, not independent acceptance. The repo's code-change
review threshold is not triggered by this Markdown-only change; independent
technical/issue-specific acceptance remains required before delivery/closure.

**Exact-head verification intent:** Conductor runs the immutable candidate
through the managed Linux checkout, including these existing focused suites:

- `npm run lint:typescript`
- `npm run test -w @vera/contracts -- test/presenter-recording-status.test.ts test/presenter-choices-v2.test.ts test/presenter-sentences.test.ts`
- `uv run --frozen pytest -q tests/test_presenter_approvals.py tests/test_recorded_conform.py tests/test_recorded_conform_cli.py`
- `npm run test -w @vera/project-documents -- test/presenter-recording-status.test.ts`
- `npm run test -w @vera/project-service-host -- test/presenter-recording-status.test.ts test/presenter-recording-list.test.ts`
- `npm run test -w @vera/project-service-host -- test/presenter-recording-list.browser.test.ts`
- Standard exact-SHA preflight and `npm run validate:fast`.

The browser suite uses generated local fixtures; this is functional automation,
not independent visual acceptance. No design region is changed or locked by
this Markdown-only diff, so no targeted design-seed gate is applicable.
No new failing assertion or baseline comparison is known. These commands
are **pending**, not passed, at author handoff; Conductor owns terminal
receipts and final handoff. No aggregate gate is started from this chat.
The Director's hold still prohibits push or PR creation; later PR text must
use Refs #95, not Closes, and leave the outstanding acceptance work visible.
