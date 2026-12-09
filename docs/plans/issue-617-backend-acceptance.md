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
