# S17 single audio cue contract (#1035)

Authority: S17 r10 (`docs/prototypes/issue-61/final/`, S17 handoff and decision
log). Backend: the role-routed `rowAudioSpans` from #804. Code:
`src/row-audio-cue.ts`. Nothing saved changes: old records load and compile as
before (`test/compiler-v2.test.ts`, "#1035 saved audio compatibility").

## One cue, role kept for routing

The writer sees one ♪ cue. Saved `role` (music, ambience, effects, dialogue)
stays and picks the lane (A5–A8) and rules. The source decides the kind:
`researchClipAudio` present = footage audio, otherwise audio file
(`rowAudioSourceKindV2`). Footage that plays its own audio is a picture, not a
cue; its Full/Low/Off is the existing `audioPolicy` / source-audio level policy.

## Defaults and levels

| Source | Full (normal level) |
| --- | --- |
| Audio file, Music / Effects | -12 dB |
| Audio file, Ambience | -18 dB |
| Audio file, Dialogue | -6 dB |
| Footage audio (logged clip, routes as Dialogue) | the Dialogue level above; no separate target |

`gainDb` absent means Full, the compiler's role nominal. A saved `gainDb` is
that record's own Full and loads unchanged. Footage playing on its own plays at
Full. A new `allow_overlap` footage use saves no `gainDb`; the
writer-acknowledged use saves what the unchanged `place_row_audio` saves.

**Low** is a relative attenuation below Full, the same for audio cues and
footage audio. Producer decision (#1035, 2026-12-03): **-15 dB by default**,
changeable by the user in the gear (settings) menu. The setting is one numeric
field, `-60..0` dB (`ROW_AUDIO_LOW_ATTENUATION_DB_*`,
`validateRowAudioLowAttenuationDb`); out-of-range values are refused, not
clamped. `rowAudioLevelOffsetV2` gives Full = 0, Low = the setting, Off = none
(footage only); `rowAudioLevelGainDbV2` applies it to a cue's own Full. Audio
cues offer Full / Low; footage offers Full / Low / Off and defaults to Off
under narration. Where the setting is stored (a user preference, not a saved
cue field) is for package 2.

## Timing and fades

All cues use the shared three-of-four model: pin exactly three of Source In,
Source Out, Script In, Script Out; VERA calculates the fourth
(`planAnchoredMusicFrames`). Script points are saved as word anchors. Footage
uses the same model as intended behaviour, not built.

Fades are off by default (r8), independent per cue (fade in, fade out). Today
the compiler applies a fixed ramp (Music/Ambience 6 f, Dialogue 2 f, Effects
1 f), and delivers a saved `fadeOutMs` for Music only
(`ROW_AUDIO_FADE_SUPPORT`). A fade-in duration is not saved anywhere. The
audio-file and footage-audio cases share this table; a Footage picture's own
audio has no fade fields in 5a.

## Overlap and acknowledgment

Provenance is read, never invented (`rowAudioOverlapProvenanceV2`):
`narrationOverlapAcknowledged: true` means the writer confirmed it (old and new
Dialogue). A new explicit `overlapPolicy: "allow_overlap"` records a permitted
overlap and never writes an acknowledgment. `planDirectClipAudioV2` builds a
direct audio-only use from the trusted host source (identity is copied, never
caller-supplied), the word placement, a fixed source window and the Full
level. A writer-acknowledged plan is the existing `place_row_audio` command.
`PlaceDirectClipAudioV2` is the command shape; it is not in `RowEditCommandV2`
yet.

## Not supported yet (exact case and proof)

1. **A record with `overlapPolicy` and no acknowledgment does not compile.** The
   Dialogue compiler requires `narrationOverlapAcknowledged === true` and
   blocks anything else (tested). Needs a compiler change plus a Resolve
   proof of overlapping A8 over narration without ducking, and the same clip
   twice (S17 handoff, "Overlap and mix").
2. **Custom fade lengths.** Only #100's fixed 6 f is proved. Fade-out for
   Ambience/Effects/Dialogue and any fade-in need compiler support and a Resolve
   proof that the saved duration, quantised to frames, is delivered.
3. **Footage-audio extraction** of logged clips in a real build (#646).

#646 keeps the real-application qualification. #961 queue protection and
accepted mixer proofs are untouched (no command, host or compiler change).

## Downstream work packages (Zodex-sized)

1. **Browser: one ♪ cue.** Show every role as one cue; place Audio file and
   Place audio only (logged clip) at once and open Trim and timing. Role
   chooser only for an unassigned item. Calls `planDirectClipAudioV2` through
   the host, keeping #961's acquire-outside-queue. Test: both viewports, one
   Undo per use, cancel places nothing.
2. **Browser: level and fades fields.** Full/Low (Off for footage) and fade
   fields, each edit one Undo. Unblocked by the Low decision (-15 dB, gear-menu setting); fade fields still wait on package 4.
3. **Compiler: `allow_overlap` policy.** Accept `overlapPolicy` for Dialogue,
   keep the acknowledgment rule for old records, add `place_direct_clip_audio`
   to `RowEditCommandV2`. Test: golden unchanged for old records.
4. **Compiler: per-role fade-in/out.** Save and deliver `fadeInMs`/`fadeOutMs`
   for all roles, quantised to whole frames. Test: ramp frames per role.
5. **Resolve proof (#646 session).** Overlap and mix, custom fades, footage-audio
   extraction, Full/Low/Off at build, via #520's short save/reopen loop.
