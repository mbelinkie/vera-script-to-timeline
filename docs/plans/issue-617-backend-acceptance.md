# #617 — backend acceptance and DF-71 / DF-74 handoff

Scope: Producer decision 2026-12-04; no browser implementation. The following is
the existing supported contract, not a new UI design. Both controls use the
revisioned authoring command followed by the existing document save (storage
revision CAS) and reload. A successful command returns a candidate, not a save.
Never conflate storage revision, row-edit revision, live head sequence or row version.

## DF-71: Music cues

- Use the authenticated Research Music picker and exact selection DTO, not a
  client-generated source pin. The host resolves authorized named Music to
  verified retained bytes and an exact source identity. Create starts with a
  row-bounded cue and -12 dB; it does not invent timing or extend a hold.
- Move explicit start/end endpoints using stable token IDs/affinity or row
  edges; three pins determine the fourth at 1x. Refuse reversed/missing anchors
  and stale revisions without changing the document or adding Undo.
- Project settings with get_music_cue_settings. Submit set_music_cue_source_trim
  and set_music_cue_fade_out with expected revision; host obtains current
  compiler inputs and rechecks saved head. A derived trim is read-only.
- Match only an eligible spanning fixed-source cue on an eligible visual-only
  hold; deletion clears the matching association and restores the prior fixed
  hold. Each successful user edit is one Undo; no separate UI undo stack.
- Compiler tests use exact 24-fps generated timing, source sample counts,
  repeated-word IDs and A5 Music; phase-one host regression uses the real
  revisioned project API and a generated WAV. Keep source pin immutable.

## DF-74: Transition dividers

- Cut is absence of an effect. Add an explicit occurrence keyed by divider ID,
  adjacent actual picture row IDs and their expected versions. A section
  heading is not a picture row. Opening omits fromRowId and expectedFromVersion.
- Ordinary Cross Dissolve logical default is 12 centered or the longest legal
  shorter even duration; explicit edits are not silently clamped. Opening is
  24 right at frame zero. The compiler resolves source handles from trusted
  frozen evidence and preserves narration and picture program lengths.
- The chooser projects saved menu order (absent defaults to Cross Dissolve;
  empty means Cut only). Gear menu removal requires exact expected order and
  complete use/version snapshots. Omitted actions keep occurrences; explicit
  Cut removes only selected IDs; replacements require the proposed menu,
  active divider and qualified final candidate. Reorder changes order only.
- Use saved-head admission; the live collaboration route cannot confirm the
  atomic menu operation and refuses it. No client-supplied geometry or native
  capability attestation. Stale or unsupported requests must not mutate saved
  state. 21.2.0.6 Studio at 24 fps fresh Local CLI: exact 24 centered dissolve
  or 24 right opening; Edge Wipe uses its separate qualified seeded OTIO route,
  fixed settings and no applied effect mixing. The logical 12-frame default
  does not imply native 21.2 qualification.
- Phase-two compiler regression composes a cue and a section-divider dissolve
  with exact independent ranges. HTTP regression uses the real project save
  and reload plus generated frozen source/timing geometry; it does not claim
  prepared media delivery or native execution.

## Verification boundaries

Existing separate native evidence: #574/#586 Music and #587/#590/#769
transition delivery (Resolve Knowledge Guide RK-41/RK-42); #1033/#1034 menu
qualification. Separate native proofs do not prove a combined native build.
Final phase records focused and aggregate checks and any authorized native
delta or explicit limitation. DF-71/DF-74 own the approved viewport/control
checks on rebuilt front end; #692 owns integrated visual acceptance. #646/#658
remain separate role/rate scope. No deferred browser Build/Delivery/Preview
routes are required by this backend ticket.

## Phase-three evidence (2026-12-09)

- At candidate `897524a47d3a6dbb5a15dfe8b7f2a47742799991` (main
  `35c46258f7868d1b3494ab64a32477a26862a9b8`), Node 24.19.0 /
  npm 11.17.0, locked dependencies in a Linux-local disposable tracked-source
  checkout: `npm -w @vera/contracts test -- test/compiler-v2.test.ts test/row-edits-v2.test.ts test/transition-menu-v2.test.ts -t '#617'`
  passed all five selected tests, both before and after mutation restoration.
  The combined compiler regression proves logical geometry, not native output.
- Four isolated mutations in that disposable checkout were detected by the
  added tests: changed binding identity admitted (source refusal assertion),
  stale bracket revision ignored (wrong diagnostic, no-change instead of stale),
  reversed anchor order accepted, stale menu order accepted. Each selected
  test exited 1 with the expected assertion failure; source bytes restored
  and compared with the retained branch. No mutant is committed.
- Separate existing native readbacks (RK-41/RK-42): #574 reopened A5 source
  [72,192) / record [24,144) over cut 72 with exact gain/fades; #586
  reopened matched still and Music at [0,96), A5 source [24,120).
  #769 reopened the section dissolve [60,84) at cut/marker 72 and
  opening [0,24), on Studio 21.2.0 build 6 Local at 24 fps; #1034
  qualified separate Edge Wipe seeded OTIO import. These are retained
  observations, not tests rerun here. Combined native Music + Cross Dissolve
  save/close/reopen is **not verified** in this Linux phase. No actual
  applicable separate native operation approval was established, and no
  Resolve writes were attempted. Smallest remaining native delta: on an
  authorized sole-operator Mac, prepare a disposable two-picture + mono
  PCM WAV script, exact 24 fps, explicit centered 24-frame dissolve and
  A5 cue crossing the cut. Use the normal fresh-project build CLI with
  verified inputs and explicit installed Studio app, compare reopened A5
  source/record/gain/fades and exact transition, picture, narration and
  marker geometry; preserve any admission refusal without bypass or retry.
- Whole diff self-reviewed against saved-head/revision, source, anchor and
  transition/menu requirements. No production or browser file changed.
  The separate review CLI is unavailable in this Pipeline environment.
  Both saved-project host regressions, full affected suites, mandatory
  exact-SHA preflight and unchanged `validate:fast` remain queued for
  Conductor, not passed here: the shared Linux validation slot was occupied.
  Protected delivery must wait for their terminal green receipts.

## Final-gate recovery (2026-12-09)

- The published receipt at `6a32d8e49673c2cfa7f229e3506e7744dadbf558`
  recorded all mandatory preflight checks green and 309/309 focused contract
  tests green. Host suite: 85 passed, two new #617 tests failed; aggregate
  gate did not start.
- Root causes were test inputs, not relaxed production admission. Real project
  creation stores revision zero, whereas frozen compiler evidence requires
  a positive revision. The transition test now explicitly proves refusal at
  zero, saves a revised script through the authenticated PUT, prepares at
  revision one, and retains all subsequent save/history/CAS assertions.
  Music deletion uses the existing structural command envelope (without
  expectedRowEditRevision), not the endpoint-edit envelope; the test proves
  the wrong envelope is refused without storage mutation, then deletes and
  saves using the correct route.
- Fresh main `0c495e09ecd904171b63af479230c6501bb34b92` merged.
  On candidate `f42d261882eb62e2348472ca05660b39b96a02a5`, the existing
  locked Linux-local scratch was refreshed with tracked changes, and
  `npm run test --workspace @vera/project-service-host -- test/http.test.ts test/research-music-authoring.test.ts -t '#617'`
  ran via the shared slot: **2 passed**, 10 skipped, terminal exit 0
  (22.7 s command, 16.71 s Vitest). Log: phase3-recovery-focused.log.
  Reviewed the recovery diff and retained earlier mutation results. No
  production/browser change or new native operation. Full affected suites,
  standard preflight and unchanged aggregate gate must be rerun at the new
  exact committed SHA by Conductor; no aggregate pass is claimed.
