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
cues offer Full / Low only (`rowAudioLevelOffsetV2` refuses Off for a ♪ cue,
whatever its source); in r10 pictured Footage offers Full / Low / Off and
defaults to Off under narration. A cue's Low is refused when it would fall
below the saved -60 dB floor (for example nominal Music at Low -60 dB). Today
the saved narrated-Footage `audioPolicy` has only `mute` (Off) and `quiet`
(the fixed -18 dB Quiet), so Full under narration and an adjustable Low both
need package 2b below; this setting does not reach pictured Footage. Where the setting is stored (a user preference, not a saved
cue field) is for package 2.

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
the fourth. Script points are saved as word anchors. **Only Music ships that
model.** Footage has two modes, both intended behaviour and not built here:

- **With a script lane** (a clip over narration): the three-of-four rule above.
- **Source-only** (a Footage-only row, no narration): no script lane and no
  Script pins. The writer sets only Source In and Source Out, and the row lasts
  as long as the clip (S03 decisions, Footage-only rows, 2026-11-30). It never
  needs a Script pin.

Shipped today, per role. Each three-pin combination and the all-four case is
listed with the layer that decides it: **builds**, **schema** (saved schema,
`SCHEMA_INVALID`) or **compiler** (`MUSIC_SPAN_INVALID`, the cue is blocked).
Every row is pinned by the compiler test "accepts exactly the shipped timing
pins per role named in row-audio-single-cue.md, and refuses the rest"; a row
count and layer check is in `test/row-audio-cue.test.ts`. A cue with no timing
at all spans whole rows and builds for Music only. Music also needs a window
that fits the source and the timeline.

| Role | Saved pins | Result |
| --- | --- | --- |
| Music | Source In + Source Out + Script In | builds (`planAnchoredMusicFrames`) |
| Music | Source In + Source Out + Script Out | builds |
| Music | Source In + Script In + Script Out | builds |
| Music | Source Out + Script In + Script Out | builds |
| Music | all four | schema |
| Effects | Source In + Source Out + Script In | builds (fixed length) |
| Effects | Source In + Source Out + Script Out | compiler (Script In required, Script Out refused) |
| Effects | Source In + Script In + Script Out | compiler (Source Out required, Script Out refused) |
| Effects | Source Out + Script In + Script Out | compiler (Source In required, Script Out refused) |
| Effects | all four | schema |
| Ambience | Source In + Script In + Script Out | builds (play across a range) |
| Ambience | Source In + Source Out + Script In | compiler (Script Out required, Source Out refused) |
| Ambience | Source In + Source Out + Script Out | compiler (Script In required, Source Out refused) |
| Ambience | Source Out + Script In + Script Out | compiler (Source In required, Source Out refused) |
| Ambience | all four | schema |
| Dialogue | Source In + Source Out + Script In | schema (all four required) |
| Dialogue | Source In + Source Out + Script Out | schema |
| Dialogue | Source In + Script In + Script Out | schema (the r10 default) |
| Dialogue | Source Out + Script In + Script Out | schema |
| Dialogue | all four | builds (both source bounds and both word bounds) |

Every refused combination is unsupported until package 3c (Effects and
Ambience) or package 3 (Dialogue) lands.

The r10 default direct placement is three pins: Source In plus the two
Script pins, with Source Out calculated at build, so a nine-second excerpt
over a two-second selection would play two seconds. It does not save or build
today (below). `planDirectClipAudioV2` omits
`sourceOutFrame` for it. The legacy four-pin fixed window (all of Source In,
Source Out and both Script pins) stays for the existing acknowledged Dialogue
command. The saved schema requires all four Dialogue timing properties, so a
three-pin Dialogue record is refused with `SCHEMA_INVALID` (tested) before it
reaches the compiler. Package 3 includes that schema change.

Fades are off by default (r8), independent per cue (fade in, fade out). Today
the compiler applies a fixed ramp (Music/Ambience 6 f, Dialogue 2 f, Effects
1 f), and delivers a saved `fadeOutMs` for Music only
(`ROW_AUDIO_FADE_SUPPORT`). A fade-in duration is not saved anywhere. The r10 limits are separate from
that legacy delivery: 0 means Off, and each fade is at most half the cue or
eight seconds, whichever is shorter, so a five-second fade on a six-second cue
breaks r10. Nothing enforces these limits yet: the shipped Music compiler only
bounds a fade by the cue length and accepts that fade (package 4). The
audio-file and footage-audio cases share this table; a Footage picture's own
audio has no fade fields in 5a.

## Overlap and acknowledgment

Provenance is read, never invented (`rowAudioOverlapProvenanceV2`), and only
after cue validation succeeds (`validateRowAudioCueV2` returns no problems);
otherwise the reader returns `conflict` with those problems, whatever the
overlap fields say. For example, a Dialogue cue with
`narrationOverlapAcknowledged: true` and `gainDb: 3` is a `conflict` (tested).
On a valid cue, `narrationOverlapAcknowledged: true` means the writer confirmed
the overlap (old and new Dialogue), and a new explicit
`overlapPolicy: "allow_overlap"` records a permitted overlap and never writes
an acknowledgment. `planDirectClipAudioV2` builds a
direct audio-only use from the trusted host source (identity is copied, never
caller-supplied), the word placement, Source In with an optional Source Out,
and the Full level. Only a writer-acknowledged four-pin plan returns a
command (the existing `place_row_audio`); every other plan returns
`command: null`. `PlaceDirectClipAudioV2` is the command shape; it is not in
`RowEditCommandV2` yet, so the row editor refuses it with
`ROW_COMMAND_INVALID` and saves nothing (tested: "has no save path for the
default placement until package 3 adds the command").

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
4. **Three-of-four timing for Effects, Ambience and Dialogue.** The shapes
   marked schema or compiler in the table above. Needs the saved-schema and compiler
   change (packages 3 and 3c) with a fixture per shape, then the Resolve
   save/reopen proof of the built range (package 5).

5. **Delivery gates besides the compiler.** Signed-package verification
   refuses `allow_overlap` records, intersecting A8 cues still collide, and
   even compiler-ready A6-A8 events are refused before Resolve opens. The
   native guard stays until #646's mixed-role save/reopen proof.

#646 keeps the real-application qualification. #961 queue protection and
accepted mixer proofs are untouched: no command or compiler change, and the
only host change is the browser Place path for an unassigned audio file (it
sends Music through the existing route instead of opening a role chooser).

## Downstream work packages (Zodex-sized)

1. **Browser: one ♪ cue.** Immediate Place audio only (logged clip) depends
   on package 3: until `place_direct_clip_audio` exists, the default
   three-pin request returns `command: null`, the row editor refuses the
   command, and nothing is saved or Undone. The only logged-clip use that
   saves today is the writer-acknowledged four-pin `place_row_audio`. Audio
   file placement is routed by the file's saved role, one command per route.
   **Effects, Ambience and Dialogue** files save through the existing
   `place_row_audio` with only the role's shipped pins (table above).
   **Music and every unassigned file** save through the existing
   `create_row_audio_span` (no `role` is saved; `rowAudioRoleV2` reads an absent
   role as Music) and are placed at once. `place_row_audio` refuses Music with
   `ROW_COMMAND_INVALID` and saves nothing, so a host must never send Music or
   an unassigned file to it (tested: "place_row_audio refuses Music" and
   "create_row_audio_span saves a role-less file as a Music cue"). Place audio
   on an unassigned Library file opens no role chooser and saves one Music cue
   (#1100: if that row already has a Music bed, the host saves an Effects cue
   instead; the Library file stays role-less and no role chooser appears; a row counts as
   occupied when it lies in the bed's saved row range; rows reached only by
   moving the bed's end bracket are not covered yet, tracked separately)
   (built; the browser test "#804 places named and per-use audio" drives the
   real Place button and counts zero chooser calls). Show every
   role as one cue; place and open Trim and timing. There is no role chooser,
   for an unassigned item or any other (S17 r10, 3e); Add to Stash still asks
   for a role for an unassigned file until this package removes it. Writers change
   the cue's behaviour through its trim and timing fields, never by picking a backend
   role. Calls `planDirectClipAudioV2` through
   the host, keeping #961's acquire-outside-queue. Test: both viewports, one
   Undo per use, cancel places nothing.
2. **Browser: level and fades fields.** Full/Low (Off for footage) and fade
   fields, each edit one Undo. Unblocked by the Low decision (-15 dB, gear-menu setting); fade fields still wait on package 4.
2a. **Saved cue level delivery (#1038).** Package 2 depends on this for the
   cue level controls. Accept `settings.level` in the compiler's per-role
   allowlists and deliver the effective gain. Bind the Low attenuation used
   for compilation to the signed build inputs. Update Python signed-package
   verification (`v2_package.py`, `_validate_music_event`) to accept the same
   saved shape and independently verify the effective gain. Test all cue
   roles and legacy package compatibility. The current delivery gates
   refuse a cue carrying the new field until this package lands.
2b. **Footage Full and Low delivery.** Add Full for pictured Footage under
   narration, replace the fixed -18 dB Quiet policy with the adjustable Low,
   and test Full, Low, Off and the -60..0 limits through build.
3. **Compiler: `allow_overlap` and three-pin Dialogue.** Accept `overlapPolicy`,
   and in the saved schema and compiler accept all four three-pin Dialogue
   shapes the table refuses today: Source In + Source Out + Script In,
   Source In + Source Out + Script Out, Source In + Script In + Script Out (the
   r10 default) and Source Out + Script In + Script Out. Keep the acknowledgment
   rule for old records, add `place_direct_clip_audio` to `RowEditCommandV2`.
   Test: one compiled fixture per shape (four), the per-role table test
   updated, and the golden unchanged for old records.
3b. **Signed verification and lanes.** Teach signed-package verification the
   policy, define A8 collision handling, keep the native guard.
3c. **Compiler: three-of-four for Effects and Ambience.** Accept the
   three refused three-pin combinations per role in the table (each role
   lists all four three-pin combinations, with its layer), keep old
   records' output byte-identical. Test: one fixture per shape, the per-role
   table test updated.
4. **Compiler: per-role fade-in/out.** Save and deliver `fadeInMs`/`fadeOutMs`
   for all roles, quantised to whole frames, with r10's 0 = Off and half-cue /
   eight-second cap. Test: boundary cases (5 s fade on a 6 s cue refused).
5. **Resolve proof (#646 session).** Overlap and mix, custom fades, footage-audio
   extraction, three-of-four built ranges, source-only Footage (Source In and Source Out, no Script pin), Full/Low/Off at build, via #520's short save/reopen loop.
