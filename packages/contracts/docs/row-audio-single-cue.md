# S17 single audio cue contract (#1035)

Authority: S17 r11 (`docs/prototypes/issue-1194/`), which is r10 with its
unreachable role markup removed. "Audio is just audio" (#1194). Backend: the role-routed `rowAudioSpans` from #804. Code:
`src/row-audio-cue.ts`. Old records load and compile as before
(`test/compiler-v2.test.ts`, "#1035 saved audio compatibility").

## One cue, role kept for routing

The writer sees one ♪ cue and is never asked for, or shown, a type. Saved `role`
(music, ambience, effects, dialogue) stays internal. It comes from the Library
label, and an unlabelled sound saves none, which reads as music. It picks the
first-choice lane (A5–A8), the starting level and the default fades. The source decides the kind:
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
cues offer Full / Low only (`rowAudioLevelOffsetV2` refuses Off for a ♪ cue,
whatever its source); in r10 pictured Footage offers Full / Low / Off and
defaults to Off under narration. A cue's Low is refused when it would fall
below the saved -60 dB floor (for example nominal Music at Low -60 dB). Today
the saved narrated-Footage `audioPolicy` has only `mute` (Off) and `quiet`
(the fixed -18 dB Quiet), so Full under narration and an adjustable Low both
need package 2b below; this setting does not reach pictured Footage. Builds freeze the preference as `rowAudioLowAttenuationDb` in compiler
dependencies. Signed verification recomputes the effective gain. DF-71 owns the
browser preference. [DF-71](https://github.com/mbelinkie/vera-script-to-timeline/issues/1124)

### Saved cue level

`settings.gainDb` stores the cue's Full gain. If it is absent, Full uses the
role nominal. Save Low as `settings.level: "low"`. Selecting Full removes
`settings.level`, restoring the legacy shape. Existing cues have no level
field and require no migration. Selecting Low again writes the same value.
Undo can restore the prior settings exactly.

With no explicit level argument, `rowAudioLevelGainDbV2` reads the saved
choice and computes the effective gain using the current Low attenuation.
For example, a cue with `gainDb: -9` resolves to -24 dB in Low at the
default setting and to -9 dB in Full. Changing the preference changes the effective
Low and requires no cue edits.

## Timing and fades

S17 r10's shared timing rule (D191) for every cue with a script lane: pin
exactly three of Source In, Source Out, Script In, Script Out; VERA calculates
the fourth. Script points are saved as word anchors. Footage has two modes:

- **With a script lane** (a clip over narration): the three-of-four rule above.
- **Source-only** (a Footage-only row, no narration): no script lane and no
  Script pins. The writer sets only Source In and Source Out, and the row lasts
  as long as the clip (S03 decisions, Footage-only rows, 2026-11-30). It never
  needs a Script pin.

The compiler and signed verifier accept these timing shapes. A cue with no
timing spans whole rows for legacy Music.

| Role | Saved pins | Result |
| --- | --- | --- |
| Music | Source In + Source Out + Script In | builds |
| Music | Source In + Source Out + Script Out | builds |
| Music | Source In + Script In + Script Out | builds |
| Music | Source Out + Script In + Script Out | builds |
| Music | all four | schema |
| Effects | Source In + Source Out + Script In | builds |
| Effects | Source In + Source Out + Script Out | builds |
| Effects | Source In + Script In + Script Out | builds |
| Effects | Source Out + Script In + Script Out | builds |
| Effects | all four | schema |
| Ambience | Source In + Source Out + Script In | builds |
| Ambience | Source In + Source Out + Script Out | builds |
| Ambience | Source In + Script In + Script Out | builds |
| Ambience | Source Out + Script In + Script Out | builds |
| Ambience | all four | schema |
| Dialogue | Source In + Source Out + Script In | builds |
| Dialogue | Source In + Source Out + Script Out | builds |
| Dialogue | Source In + Script In + Script Out | builds |
| Dialogue | Source Out + Script In + Script Out | builds |
| Dialogue | all four | builds for legacy writer-acknowledged placements |

For ranges with a short source, a pinned Source In leaves a gap at the end,
and a pinned Source Out leaves a gap at the start. Fixed-length windows keep
their script pin and trim the calculated edge at the program boundary. The
compiler emits a diagnostic and a marker at the affected edge. A saved exact
Ambience end still blocks a short source. An Effects one-shot crossing into
another section still blocks. Legacy four-pin Dialogue keeps its requested
word range and delivers the saved source window at 1x.

A direct logged-clip cue defaults to Source In and both Script pins. The
compiler calculates Source Out from the selected words and verified audio.
The revisioned row command saves the plan from the authorized source, and the
host keeps preparation outside the placement queue.

Cues save explicit `fadeInMs` and `fadeOutMs`. Zero turns that fade off. Each
duration is at most half the playable cue or eight seconds and rounds up to a
frame within the midpoint. Legacy records keep their role's ramps when they
omit explicit fades. Music records with a saved fade-out alone keep the
original duration limit and rounding. New fade edits save both durations.
A pictured Footage use has no fade fields.

### Frozen default treatment (#646)

The optional `rowAudioTreatment` compiler dependency carries the Producer's
December 21 sound defaults. A build without it compiles exactly as before.

- `defaultFadeMs` supplies the fade for each edge that saves none: music
  1000 ms, ambience 500 ms, effects and dialogue 0. A saved fade always wins,
  including 0 and the legacy `fadeInFrames` / `fadeOutFrames` value. A default
  rounds up to whole frames, then shortens to half the cue, or to the room left
  by a longer saved fade on the other edge. It never blocks a Build.
  One exception: the two fades together are at most the cue's length minus one
  frame, because Resolve holds no more. The fade-out is shortened to fit.
- `speechOverNarration: "warn"` builds speech with no saved acknowledgment and
  reports `SPEECH_OVER_NARRATION` once for each speech cue whose placed range
  meets a placed narration clip, with a timeline marker when that frame has no
  other marker. Neither sound is
  muted. The warning also appears for acknowledged cues. Contradictory overlap
  fields are still refused.

Prep Media freezes this treatment for every script with placed sounds, at every
frame rate (`music_input.freeze_row_audio_treatment`). Build uses what its
prepared inputs carry, so building earlier inputs again changes nothing. An
in-place Update and the offline compare use whatever the finished build froze,
so new defaults never look like script edits.

The package check recomputes both the fades and the exact set of warned cues.
The levels and ducking rules from the same decision are not part of this input.

### Fades that no longer fit

New words or a shorter source can leave a saved fade longer than half the cue.
The Build refuses it. The rebuilt panel still opens the cue, names the limit and
holds a new value to it. A timing edit that would cause this is refused until the
fades are shorter, so a fade is never changed silently (#1124). The one
exception is the length minus one frame limit above.

## Overlap and acknowledgment

Provenance is read, never invented (`rowAudioOverlapProvenanceV2`), and only
after cue validation succeeds (`validateRowAudioCueV2` returns no problems);
otherwise the reader returns `conflict` with those problems, whatever the
overlap fields say. For example, a Dialogue cue with
`narrationOverlapAcknowledged: true` and `gainDb: 3` is a `conflict` (tested).
On a valid cue, `narrationOverlapAcknowledged: true` means the writer confirmed
the overlap (old and new Dialogue), and a new explicit
`overlapPolicy: "allow_overlap"` records a permitted overlap and never writes
an acknowledgment. Since #1194 it is also what a placed speech file saves, so
no confirmation is asked. `planDirectClipAudioV2` copies the verified source pin from the host and
returns `place_direct_clip_audio` for the three-pin placement. The four-pin
writer-acknowledged plan uses the legacy `place_row_audio` command.

## Which track a sound plays on (#1194)

`assignSoundLanes` picks from the emitted frame ranges, in start order, with
saved order breaking ties. A sound takes its role's lane when that is free,
otherwise the lowest free one of A5–A8. Ranges that only touch do not overlap.
Scripts without an overlap therefore build exactly as before.

- A lane no saved role uses is added to the manifest as `sound-a<n>`. The
  frozen dependencies and `roles` do not change. A lane that another track
  already holds is never used.
- A fifth sound at the same moment has no free lane. The Build is refused before
  Resolve opens, and the message names the file and the frame.
- `music_input.assign_sound_lanes` recomputes the choice for the signed package,
  and delivery checks each sound against its signed track.
- The browser has no measured timing. It estimates overlaps
  (`next/z23-music-model.js`) to draw the second rail and to warn the writer about
  a fifth sound before a Build.

## Not supported yet

- Resolve delivery of A6–A8, which every overlap needs, is admitted only for a new 24 fps project on Studio
  21.2.0 build 6, and is not yet proven there (RK-42, #646 check A). Other rates,
  existing projects, other builds and in-place updates are refused by name.
- The panel's Transcript view: logged clips have no word timings here (#1124).

## Downstream work packages

1. **Browser: one ♪ cue.** The host exposes authorized audio-only placement
   with explicit `overlapPolicy: "allow_overlap"` in both prepare and insert.
   Music and unassigned audio still use `create_row_audio_span`.
   Effects, Ambience and Dialogue files use `place_row_audio`, which refuses Music.
   Place on an unassigned Library file opens no role chooser and saves one Music cue, on any row and over any other sound (#1194). A selection
   of part of a row pins the cue to those words.
   The browser test "#804 places named and per-use audio" covers this route.
   Add to Stash asks
   nothing either. The revisioned
   `edit_saved_row_audio` command accepts three-pin timing and Full/Low and
   fade edits for each role. The browser follow-up wires those operations,
   playback and Undo to the approved screens.
2. **Browser: level and fades fields.** The gear menu stores the Low
   preference and supplies it as a frozen build input.
2b. **Footage Full and Low delivery.** Add Full for pictured Footage under
   narration, and replace the fixed -18 dB Quiet with adjustable Low.
5. **Resolve proof (#646 session).** Prove overlap and mix, custom fades,
   footage-audio extraction, and three-of-four built ranges. Source-only
   Footage uses Source In and Source Out, with no Script pin. Use #520's
   save/reopen loop.
