# Finding the takes in a presenter recording

Issue #45. One command takes a presenter recording and its script and lists
every take: for each passage of the script, each attempt at it, where it
starts and ends, what was said, and how that differs from the script.

## The command

Run it from the repository root:

```sh
uv run --frozen python -m vera_timeline_agent.presenter_takes \
  "/path/to/recording.mp4" \
  --script "/path/to/prompter script.rtf" \
  --out "/path/to/a new folder"
```

When the sound was recorded separately, add `--audio "/path/to/sound.wav"`.
The separate file is lined up with the camera's own sound first, the offset
is printed, and the words are taken from the separate file. To line up only:

```sh
uv run --frozen python -m vera_timeline_agent.presenter_takes \
  "/path/to/recording.mov" --audio "/path/to/sound.wav" --sync-only
```

To find out which sound belongs to which clip, give a shoot's files in any
order. Each clip is paired, "check sync" or without separate sound. When
multiple sound files match equally well, it says "check sync" without choosing
one. Nothing is changed or saved:

```sh
uv run --frozen python -m vera_timeline_agent.presenter_pairing /path/to/files/*
```

## The script

Three kinds of script file work:

- **A Word export of the script document** (`.docx`; in Google Docs, File,
  Download, Microsoft Word). The script is the document's first table. Each
  table row is a script row, and its first column is what the presenter says.
  **Bold is on camera; plain text is covered by footage.** If nothing in the
  table is bold, the report says the script does not give the camera state.
- **A prompter file** (RTF or plain text). Each paragraph is a script row.
  `(on)` and `(off)` mark what is on camera and what is covered by footage.
  VERA's own prompter export works too: it uses `[OC]` and `[VO]`, and
  everything else in square brackets is a direction or a note, not spoken.
- `[guide]` pronunciations are understood in the others.

**The row is the unit.** A take is matched against a whole script row. The
on-camera and voiceover marks inside a row are recorded word by word, but
they never split it: a change between presenter and footage is a change of
picture, not a cut in the presenter's take.

## What it suggests

Every row gets the best coverage the recording offers:

1. **One clip.** The last read of the whole row that reaches both ends and
   can be cut cleanly. Other whole reads are alternates. The clip covers just
   the row, so a countdown or stumble before it is left out.
2. **Several clips, only when nobody read the whole row.** The row may be
   joined at sentence ends and where the picture changes. For each stretch
   the last read is used, and stretches from the same read stay one clip.
   A join is marked *hidden* when footage is on screen on at least one side
   of it, *JUMP CUT ON CAMERA* when both sides are on camera, and *CHECK*
   when the script does not say. A read in hand is never left where the join
   would show if it carries on.

   Some editors are happy with jump cuts. Add `--allow-jump-cuts` (the
   project's **Allow Jump Cuts** box, off by default) and the same clips are
   suggested at the same cut points, but an on-camera join is no longer
   flagged in the report or on the timeline. `takes.json` records the
   setting as `allowJumpCuts`, and each join still records what it is.

   Allowing jump cuts opens one more choice, `--jump-cut-choice`:
   `long-takes` (the default) works exactly as above: a whole read stays
   whole and jump cuts are still avoided where a read carries on.
   `last-take` always uses the latest read of every stretch, so a
   one-sentence pickup recorded after a whole read replaces that sentence,
   however much that chops the row up. Whichever is chosen, nothing is
   thrown away: each clip
   lists its alternates (other reads of the whole clip) and `otherReads`
   (other reads of part of it, "Also read" in the report), so the producer
   can overrule the suggestion when takes are chosen (#46).
3. Only a stretch that nobody read through is reported as a gap, and only
   the words nobody said are reported as NOT COVERED.

`takes.json` also holds `suggestedEdit`: the clips in script order, each with
its row, cut times, the voiceover ranges inside it (where a slate or footage
covers the presenter), its join, and its wording differences.

**Small wording changes are allowed.** A read covers a row (or a stretch)
when it says at least three quarters of the words as written and is missing
at most one word at either end. Whatever differs is listed under "Differs"
(said X for Y, added, left out) and saved in `takes.json`, so the timeline
can carry a marker for it. It is not treated as missing script.

A read that the take rules split at one or two unmatched words ("kinda" for
"kind of") is put back together when the pause is short and the second part
carries on where the first stopped.

The command prints the time taken. A four-minute recording takes about four
minutes on the 2019 Intel Mac; nearly all of it is the aligner.

## What it writes

- `report.txt`: the readable report. Each passage, its takes in the order
  they were recorded, each take's cut points, what was said, differences from
  the script, and the suggested take (the last complete one). Then everything
  said that matches no passage, under OFF-SCRIPT.
- `takes.json`: the same content for the take-approval work (#46, #47).
  `"approved"` is always `false`: a suggestion is not an approval.
- `work/`: the engine's own files (the 16 kHz sound, recognition,
  reconciliation and alignment records).

## Approving a performance (issue #46)

The analysis above **only suggests** reads. It never approves one, even when
`suggested` is nonempty. A human makes decisions using a separate local CLI.
Use the **original video** (not the derived 16 kHz sound) each time: decisions
are pinned to its SHA-256, rational source-video frame rate, duration, passage
wording and original source-frame cut. A file can move or be renamed after the
first approval if its content hash is unchanged. Run from the repository root:

```sh
# Review eligible complete, clean whole-row reads and their frame keys.
uv run --frozen python -m vera_timeline_agent.presenter_approvals_cli choices \
  --takes "/path/to/a new folder/takes.json"

# Examples: use keys actually printed by choices for your own recording.
uv run --frozen python -m vera_timeline_agent.presenter_approvals_cli choose \
  --takes "/path/to/a new folder/takes.json" \
  --video "/path/to/recording.mp4" \
  --row row-1 --state take --take 60:120 --alternate 150:210 \
  --start-frame 70 --end-frame 110

uv run --frozen python -m vera_timeline_agent.presenter_approvals_cli choose \
  --takes "/path/to/a new folder/takes.json" \
  --video "/path/to/recording.mp4" --row row-2 --state temp-voice

uv run --frozen python -m vera_timeline_agent.presenter_approvals_cli choose \
  --takes "/path/to/a new folder/takes.json" \
  --video "/path/to/recording.mp4" --row row-3 --state needs-pickup

uv run --frozen python -m vera_timeline_agent.presenter_approvals_cli choose \
  --takes "/path/to/a new folder/takes.json" \
  --video "/path/to/recording.mp4" --row row-4 --state no-spoken-line

# Undo the most recent change for that passage (keeps the audit history).
uv run --frozen python -m vera_timeline_agent.presenter_approvals_cli undo \
  --takes "/path/to/a new folder/takes.json" \
  --video "/path/to/recording.mp4" --row row-4

# Print the ordered report AND write its JSON/text versions beside takes.json.
uv run --frozen python -m vera_timeline_agent.presenter_approvals_cli list \
  --takes "/path/to/a new folder/takes.json" \
  --video "/path/to/recording.mp4"
```

The frame keys, row IDs and trims in this example are **fictional**; copy a
real eligible key from `choices`, not these numbers. `choices` does not require
the video and never approves a suggestion. `choose`, `undo` and `list` require
the video. A chosen `take` can have repeated `--alternate` values for distinct
whole-row reads; the argument can be a printed frame key or an ephemeral take
ID shown by `choices`. That ID is *not* stored as the lasting identity.

**Trim rules:** `--start-frame` and `--end-frame` use integer frames of the
original camera recording, not time in a separate audio track. An omitted end
retains the original end (and vice versa). Trims can only tighten an existing
clean cut, cannot leave the video or include more than the proposed quiet
handles, and must leave both measured speech edges **strictly inside** the
new range. If either speech edge is approximate or unmeasured, manual trim is
refused. Invalid requests leave the previous approval intact. An identical
repeat of `choose` is a byte-for-byte no-op, including revision and history;
`undo` adds a new timestamped before/after entry rather than erasing history.
Repeated `undo` commands walk backward through still-active explicit choices;
they never redo an earlier undo. Once all choices for that passage have been
undone, another `undo` refuses without writing. The first approval verifies
the recording's source hash and frame rate; up to one source frame of difference
between the probed picture duration and the shorter decoded-audio duration
recorded by #45 is allowed.

The files beside `takes.json` are:

- **`approvals.json`** (`presenter-approvals/1` or `/2`): human-only decisions and an
  append-only UTC history of revisions, stored separately from analysis. Even
  temporary-voice, pickup and no-spoken-line decisions pin the script wording
  and complete row roster so a later inserted passage cannot inherit a choice.
  Existing v1 files remain readable without migration. Explicit choices after
  edits can upgrade the local sidecar to v2, using logical decision keys so
  reused positional row IDs cannot overwrite another passage. Prior events
  and snapshots are preserved; undo targets the proven current passage.
  Older state-only non-take decisions remain readable but require an explicit
  reapproval before being trusted by `list`.
- **`approved-performance.json`** (`approved-performance/1`): versioned,
  script-ordered preview for future #47 consumption, regenerated by `list`.
- **`approved-performance.txt`**: human-readable version of the same ordered
  preview, including unresolved passages and possible abrupt joins.

The JSON preview has this shape (illustrative values, abbreviated rows):

```json
{
  "schemaVersion": "approved-performance/1",
  "approvalRevision": 3,
  "source": {
    "sha256": "sha256:<64 lowercase hex characters>",
    "file": "recording.mp4",
    "fps": [30, 1],
    "durationS": "12"
  },
  "rows": [
    {
      "rowId": "row-1",
      "rowNumber": 1,
      "script": "First line",
      "state": "take",
      "active": {
        "file": "recording.mp4",
        "startFrame": 70,
        "endFrame": 110,
        "startS": "7/3",
        "endS": "11/3",
        "said": "First line"
      },
      "alternates": []
    },
    {
      "rowId": "row-2",
      "rowNumber": 2,
      "script": "Second line",
      "state": "needs_another_look",
      "previousState": "take",
      "reason": "active: approved read missing, shifted, changed words or ambiguous",
      "savedApproval": {
        "originalFile": "recording.mp4",
        "originalCut": {"startFrame": 150, "endFrame": 200},
        "effectiveCut": {"startFrame": 155, "endFrame": 195},
        "said": "Second line"
      }
    }
  ],
  "possibleAbruptJoins": [],
  "orphanedDecisions": []
}
```

`rows` always contains **every current script passage, in script order**.
Each row has `rowId`, `rowNumber`, `script`, and `state`: `take`, `undecided`,
`temp_voice`, `needs_pickup`, `no_spoken_line`, or `needs_another_look`.
Only verified `take` rows expose build-ready `active` and `alternates`
source ranges. `startS`/`endS` are exact rational-second strings (e.g. `7/3`),
not rounded decimal timestamps; source-video frames are authoritative.
Other states have no usable cut. A stale row includes `previousState`,
`reason`, and for saved takes `savedApproval` **for review only**. A decision
whose row disappeared is still shown under `orphanedDecisions`, never
silently attached to a different row. Changes to the script or source, missing
or shifted reads, changed speech timing, invalid saved trims or ambiguous
matches mark affected takes `needs_another_look`. An alternate becoming stale
also blocks the whole approval until reviewed. For every decision state,
unchanged lexical wording retains its choice across moves, capitalization,
spacing and ordinary punctuation edits. Significant punctuation (such as
`3.5` versus `35`) remains distinct. Identical repeated passages retain choices
by occurrence order only when their full-roster count stays the same. Changed
wording requires a new explicit choice; new rows need recording or another
explicit timing choice. Split/merged passages are never mapped by guesswork.
`scriptChange` identifies moves, formatting-only edits, new or changed rows,
and orphan classifications; old cuts in orphan diagnostics are review-only.

`possibleAbruptJoins` lists adjacent verified takes when the measured clear
space on either side of the cut is under ten source-video frames. This is a
**check-by-ear warning**, not a claim that a jump cut sounds bad. Unapproved
passages between takes prevent a join check across that gap. Rerunning the
analysis may change `takes.json`, but does not touch `approvals.json`; rerun
`list` to refresh both preview files. The preview never auto-chooses a
suggested take or builds a Resolve timeline.

## What the report's flags mean

- **`<- SUGGESTED`**: the suggested coverage for the passage (see above).
- **`(alternate)`**: another take that also covers the whole passage.
- **`tight`**: the quiet gap next to the take is short, so the cut is fewer
  than ten frames clear of speech. The frames clear on each side are shown.
- **`CHECK BY EAR`**: the two timing engines disagreed about where that edge
  word is by more than 0.4 seconds, so the rougher recogniser time was used.
  The aligner is known to drag a word onto a sniff, laugh or stammer next to
  it; the recogniser is not.
- **`NO CLEAN CUT`**: no cut is offered, with the reason: the presenter runs
  straight on (usually the camera state changes mid-read), there is no
  measured quiet next to the speech, or the edge word has no time. The speech
  times are still given.
- **`NOT COVERED`**: nothing in the recording matches the passage, or the
  listed words of it.

## Rules it keeps

- Everything said is kept. Speech that matches no passage is off-script,
  never dropped.
- No match or time is invented. A word that cannot be placed has no time.
  Speech counts as an attempt at a passage only when more of its words match
  the script than differ from it; otherwise it is off-script.
- If a separate audio file does not clearly match the camera sound, or the
  two drift apart, the command stops and says so.
- The take rules are the ones accepted in #53 (`experiments/issue53`, refined
  in `experiments/issue45/take_rules.py`). This command adds none, apart from
  the two guards above (the timing cross-check and the match guard).

## Recorded timing from approved takes (#47)

After running #45 and explicitly choosing the complete reads with #46, use
the following **offline preview** command. It never opens Resolve or builds a
timeline. `--take-script` is the **exact prompter script given to #45**, not a
freshly edited copy; `--script` is the frozen v2 structured script JSON. `--prepared`
holds the original `compiler-dependencies.json` from the one-command workflow.

```sh
uv run --frozen python -m vera_timeline_agent.recorded_conform_cli \
  --takes "/absolute/path/to/takes/takes.json" \
  --video "/absolute/path/to/original-camera.mov" \
  --take-script "/absolute/path/to/prompter.txt" \
  --script "/absolute/path/to/script-document.json" \
  --prepared "/absolute/path/to/prepared-inputs" \
  --out "/absolute/path/to/new-recorded-preview"
```

The #45 analysis now also writes `take-word-marks.json` beside `takes.json`.
Its versioned full-read word evidence records each script word, actual
recorded-word index, measured source-video time and timing precision, pinned
to the original camera file's SHA-256.
**Old analyses without this sidecar must be re-run through #45.** The saved
human `approvals.json` is a separate file, never silently changed by #47;
after a script edit rerun #45 against the exact current script and prepare
current V2 inputs. Unchanged passages can retain their choices, but changed
wording or unsafe recording evidence requires review using #46. No
approximate or substituted word is assigned invented timing.

The command requires an exact, unambiguous correspondence between each
analyzed `row-N` passage and one active **spoken** V2 narration block and its
frozen token UUIDs/UTF-16 offsets. Camera markers `(on)/(off)` and
`[OC]/[VO]` (or `(OC)/(VO)` in older exports) are recognized; directions,
`[SECTION:]`, `[BEAT]` and prompter annotation cues are not extra passages. If a section, extra cue, beat split,
duplicate wording, token discrepancy or reordering prevents proving the
mapping, the command **refuses instead of guessing**. Multiple unresolved
approval rows (`undecided`, `needs_pickup`, `needs_another_look`) and unresolved
orphaned saved decisions are named together before any output is written.
Proven deletions and explicitly superseded choices remain visible in approval
history but are not timing inputs or conform blockers; no deleted row is
inserted into the snapshot. Unclassified or ambiguous orphans still block.

The immutable output folder is required to **not exist** yet. It contains:

- `snapshot.json`: `recorded-conform-snapshot/1`, the source camera SHA-256,
  approved effective integer-frame cuts, measured word times, frozen V2
  block/token identities, source/audio/dependency pins, and explicit `wide`
  (default) or `tight` framing, plus `previewOnly`/`notDeliverable`.
- `compiler-dependencies.json`: normal frozen V2 narration timing maps with
  exact recorded word marks and **new verified audio durations**; locked
  temporary-voice maps are unchanged. `script-document.json` is the frozen
  compiler input.
- `impact.json` and `impact.txt`: old/new row starts and durations, accumulated
  following-row shifts, word-anchored picture movements and named sources
  too short for the requested intervals. Short clips require reconciliation,
  never looping, slowing, freezing or stretching. Complex visuals must pass
  the real compiler's media requirements before use.
- `preview-only/preview-only-*.wav` and `NOT_DELIVERABLE.txt`: deterministic
  hash-verified **silent duration carriers**, not the presenter's recorded
  sound and not audio masters. The presenter timeline command
  ([presenter-conform.md](presenter-conform.md)) uses them only to hold each
  row's length while the normal build runs, then removes them and places the
  cleaned recorded sound.

The optional `--framing-map /absolute/path/to/map.json` accepts an object
like `{"row-1":"tight","row-2":"wide"}`. Unspecified rows are frozen as
`wide`; unsupported framing or unknown row IDs are rejected. This records
the choice only—it does not apply a Resolve zoom.

Two runs with unchanged sources into **different fresh folders** produce
byte-identical output. Original analyses, saved approvals and old snapshots
are not overwritten. If the existing compiler reports insufficient visual
source or prepared-media mismatch, the preview is marked
`requires_reconciliation` (command exit status **2**), not compiler-ready.
Unresolved approvals, bad identities or missing acoustic word evidence refuse
without a snapshot (status **1**). A verified ready preview returns **0**;
even then, its silent carrier is deliberately **not deliverable** as audio.


## Freeze the script's saved presenter choices (#2355)

With a saved VERA script and its project's published presenter catalogue on
disk, use the same offline command in catalogue mode:

```sh
uv run --frozen python -m vera_timeline_agent.recorded_conform_cli \
  --script script-document.json --catalogue presenter-recordings.json \
  --analysis first-shoot-analysis.json --analysis pickup-analysis.json \
  --out new-snapshot-folder
```

Supply the full published analysis for each recording's latest analysis ID
with `--analysis`. For a saved reading absent from those analyses, also supply
the analysis that published it. Its recording facts establish the clock for
the saved reading. If a newer analysis corrected the sync of the same sound
file, the snapshot moves the picture timing to preserve the audio in-point.
The command uses the pinned Node version in `.nvmrc`.

The new folder holds `snapshot.json` in `recorded-conform-snapshot/2`.
Its ordered plays reference source hashes and use the main recording's clock.
A recorded play has an inclusive start frame, exclusive end frame and exact
length in frames. Its pieces name script rows, words and saved readings,
with catalogue word timing and On Camera framing at each picture span.
A single continuous play can span rows. Temporary narration entries carry the
text and word range for a later build. Flags carry their note and the cut's
word and sentence location. The script pin is the SHA-256 of its canonical JSON.
Keep the matching script for the build.

The command writes the same bytes to fresh folders given the same inputs. It
refuses mixed frame rates among the chosen sources and names any unmeasured
word needed at a cut. Media relinking, temp voice generation and Resolve
placement happen after this snapshot step.

## Engine settings

The engines are the ones chosen in #51 and packaged in #183. They run in
their own environments, named by environment variables (see
`packages/word-timing/src/vera_word_timing/adapters/local_engines.py`). On
the Producer's Mac:

```sh
export VERA_TOOLS_PYTHON="$HOME/.local/share/vera/word-timing-v2/venv/bin/python"
export VERA_PARAKEET_PYTHON="$HOME/.local/share/vera/issue-51-preflight/run-a/autosubs/parakeet-env/bin/python"
export VERA_PARAKEET_MODEL_GLOB="$HOME/.local/share/vera/issue-51-preflight/run-a/autosubs/app-caches/models/models--istupakov--parakeet-tdt-0.6b-v3-onnx/snapshots/8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce"
export VERA_MFA_COMMAND="micromamba run -n mfa python"
export MAMBA_ROOT_PREFIX="$HOME/.local/share/micromamba"
export VERA_MFA_HOME="$HOME/.local/share/vera/word-timing-v2"
```

`ffmpeg` and `ffprobe` must be on the path. A missing engine stops the
command with the reason; nothing falls back to another engine.

## Every take's reading of every sentence (#1961)

The command above suggests one read of each passage. This one reads VERA's own
script and reports everything it found, for the Presenter takes screen. It uses
the same engines, take rules and cuts, and suggests nothing.

```sh
uv run --frozen python -m vera_timeline_agent.presenter_readings \
  "/path/to/recording.mov" --script "/path/to/script.json" --out "/path/to/folder"
```

Add `--audio` for separate sound, and `--shot-on` / `--shot-at` when the shoot
date and time are known (they are never read from the file or guessed). Sound on
its own is accepted, but needs `--frame-rate`, such as `24000/1001`: its cuts are
counted on that grid, and VERA refuses to change it for a recording later.

The script is a `presenter-script/v1`. Whoever writes it decides the sentences
and camera states, so there is no second sentence rule here:

```json
{
  "schemaVersion": "presenter-script/v1",
  "projectId": "<uuid>",
  "script": {"documentId": "<uuid>", "revision": 4, "digest": "sha256:<hex>"},
  "rows": [
    {
      "rowId": "<uuid>",
      "words": [{"id": "<uuid>", "text": "Hello.", "camera": "on"}],
      "sentences": [{"from": 0, "to": 1}]
    }
  ]
}
```

`words` are the row's spoken words, in order; `camera` is `on`, `off` or
`unknown`. `sentences` cover every word once, and `to` is not included.

It prints one JSON object a line: `progress` (`stage`, `step`, `steps`), then
`finished`. A reason for stopping goes to standard error. It writes:

- `presenter-analysis.json`: a `presenter-analysis-submission/v1`, checked
  against the contract before it is written.
- `analysis-notes.json`: what that format has no place for. Sentences nobody
  read, takes that fit another row equally well, ambiguous repeated sentences,
  sentences skipped because most words were different, script words with nothing
  to say, and off-script speech. `takesThatFitOtherSentences` lists the take's
  `order`, `rowId`, possible global `sentenceIndices` (zero-based), and
  `heardRanges` (half-open recording word-index ranges of the withheld readings).

How to read the result:

- A **take** is one attempt at a row. It has a reading for each sentence it said
  any of, as long as more words were the script's than were replaced. An
  abandoned start or a late pickup counts from two words, whatever came next.
  When sentences in one row have identical normalized spoken words, a take
  retains definite readings for those sentences only if every occurrence has
  its own reading, in order, at separate nonoverlapping heard ranges in that
  take. The readings need not match the script word for word.
  Otherwise the ambiguous readings are withheld; the take and its source span
  remain, as do any distinct sentence readings. Independent pickups do not
  establish which occurrence was intended.
- **Times** come only from the engines: `measured` from the aligner, `estimated`
  where only the recogniser placed the word, `missing` otherwise. When several
  changed words cannot be told apart ("kinda" for "kind of"), none gets a time.
- One changed word at either end of a sentence belongs to the reading. If more
  differ, the reading stops at the last word said as written.
- A take's `span` holds the whole take. If its first or last word has no time,
  the span runs to the nearest timed word outside the take.
- **No clean cut** always has a reason. `word_not_placed` also covers a cut that
  might take in a neighbouring word with no time.
- **Quiet gaps** lie between two timed words. None is given beside a word with
  no time, because the quiet might be that word.
- A dash standing on its own is a word in VERA's script. Nobody can say it, so
  it is listed as `omitted` with no time, even in a perfect read.

## Importing recordings (#1966)

VERA does the whole job from chosen files: checks each one, makes previews,
pairs separate sound, finds the takes and lists them in the project. The local
authoring service runs it, one step of one file at a time. Editors and producers
only; viewers are refused, for looking too. In Presenter takes, open
**Recordings → Add recordings** and choose the local files.

**Where things are.** Originals are read in place and never copied, changed or
uploaded. A private folder beside the identity file
(`presenter-imports-<database>`, or `VERA_PRESENTER_IMPORT_ROOT`) holds the list
with each file's location, the previews, each analysis and a `worker.log` per
file. No reply and nothing published contains a location. If the folder cannot
be used, importing is unavailable and writing still works.

**Routes**, all under `/authoring/projects/<id>/presenter-import`:

| Request | What it does |
|---|---|
| `GET` | Every file with its status, progress, time left and sync. `working` marks files running or queued for a worker step. A sound file waiting for pairing can report `waiting` with `working: false`. Project-level `busy` stays true while a step is finishing, including after cancellation. |
| `POST /choose` | Opens this Mac's file chooser; answers when it closes |
| `POST /files/<id>/choose` | Opens the chooser for one separate sound file and pairs the clip with that selection only |
| `POST /cancel`, `/files/<id>/cancel` | Stops everything unfinished, or one file |
| `POST /files/<id>/retry` | Carries on from the step that stopped |
| `POST /files/<id>/sync` | Send `sound` (`separate` or `camera`), `nudgeFrames` (the whole amount, positive is later), and `syncVersion` (the displayed `sync.version`). A stale version returns `409 sync_changed`. |
| `POST /files/<id>/pair` | Compares a clip with every sound file listed |
| `POST /files/<id>/use-as-recording` | Treats a sound file no clip uses as a recording |
| `POST /files/<id>/remove` | Removes an unreadable or unmatched entry from the import list, keeping the original file in place |
| `POST /files/<id>/keep` | Keeps an unmatched entry in the list without takes or a warning |

**Statuses.** `waiting`, `checking`, `preparing`, `lining_up_sound`,
`finding_takes`, `publishing`, `done` and `kept` need nobody. These wait for a person,
while other files carry on:

- `cant_read`: missing, damaged, not a recording, or without sound. Retry, choose another file or remove the entry.
- `check_sync`: no sound file could be trusted, or one chosen with the clip could
  not be read. Set the sync, use the camera sound, choose a different sound file
  or search again. Nothing is listed until then.
- `not_matched`: nobody says any of this script. Retry, remove the entry or keep it without takes.
- `unused_sound`: there are clips in the list and none uses it. It is not read as
  a recording by itself, because that could list the same takes twice. Pair it
  with its clip, or use it as a recording.
- `failed`, with a reason such as `engine_missing`, `uneven_frame_rate`,
  `changed` or `not_allowed`; and `cancelled`. Retry.

**Rules worth knowing**

- The same bytes are one recording, whatever the file is called.
- After a restart it carries on by itself. The step that was interrupted runs
  again; finished steps and files do not.
- Access is checked again before every step, for the person who added the file.
- A nudge moves the published times by whole frames and recognises nothing
  again. Readings keep their IDs. It is refused if speech would fall outside the
  recording. Changing to the camera sound does run the engines again.
- Speech heard on the camera's sound, where the separate sound did not reach,
  does not move with a nudge. Such a reading can get a new ID after a nudge of
  more than two frames; a saved choice still finds the old one.
- Phone recordings with an uneven frame rate are refused, because cuts are
  counted in frames.
- A picture the preview maker cannot take still has its takes found;
  `previewProblem` says why there is no preview.
- The shoot date and time come only from Apple's tag that states local time.
  Other files have none, because their usual tag may be UTC or local.
- A recording of sound only is counted on the project's frame rate.
- Time left uses the speed measured in this project. Before the first file is
  done it assumes 1.5 times the recording's length (#45), and
  `remainingBasis` is `earlier_measurement`.

### Private recording previews

Project members can read `GET /authoring/projects/<projectId>/presenter-recordings/<recordingId>/preview`
through the authoring session. The same resource is available through the local
bearer API at `/v1/projects/…`. Append `/video`, `/audio` or `/waveform` for the
media, with ordinary HTTP `Range` headers for byte seeking. Audio-only
recordings have no video. Responses use `Cache-Control: no-store`.

The metadata gives the recording's exact `frameRate`, `frameCount`,
`atFrameZero` for picture and sound, and `audioDuration`. Add
`?startFrame=N&endFrame=M` for the exact endpoints of a zero-based, half-open
reading range. Times are seconds as fractions with decimal-string numerator
and denominator. Each frame adds the inverse frame rate to the time at frame
zero. The separate sound clock includes the picture's start on the pairing
clock, the measured offset, and the whole-frame nudge.

Recordings with picture also serve `/camera-audio` and `/camera-waveform`.
Read `cameraAudio` at frame zero and at the range endpoints for the camera
track's times, and `cameraAudioDuration` for its length. Use these when a
reading extends before zero or past `audioDuration` on the separate track.
Publishing a newer analysis keeps the local preview available when the source
and selected sound timing still match.

A known recording with unavailable local media returns `409 offline` or the
import's preview problem. A host without imports returns
`503 presenter_media_unavailable`. Retry on the import file can generate receipts
for older sound-only previews or make a missing private proxy without finding
the takes again. Original recording bytes stay on the import host.

### Mac checks: not yet done

**None of this is proven.** It was built where there is no Mac file chooser and
no speech engine; tests use stand-ins for both. Use a test project and synthetic
speech first, not private footage.

1. Set the engine variables from "Engine settings" above in the shell that
   starts VERA, with `ffmpeg` and `ffprobe` on the path. Start `npm run
   serve:authoring` as usual. In a second Terminal window, set `P` to the
   project's ID and `VERA_STT_QA_AUTHORING_TOKEN` to the same value, then:

   ```sh
   vera() { curl -sS -H "Authorization: Bearer $VERA_STT_QA_AUTHORING_TOKEN" "$@"; }
   API="http://127.0.0.1:38429/v1/projects/$P/presenter-import"
   vera "$API" | python3 -m json.tool        # empty list, canChooseFiles true
   ```

2. **File chooser.** Make synthetic speech from the project's own script and a
   clip that holds it:

   ```sh
   say -o /tmp/line.aiff "the first two rows of the script, word for word"
   ffmpeg -f lavfi -i color=gray:s=1280x720:r=25 -i /tmp/line.aiff -shortest \
     -c:v libx264 -pix_fmt yuv420p -colorspace bt709 -color_primaries bt709 \
     -color_trc bt709 -color_range tv -c:a pcm_s16le "$HOME/Desktop/take 1.mov"
   vera -X POST "$API/choose"
   ```

   Check that the chooser opens **in front of** other windows, allows several
   files, and that the answer holds names and no folders. Run it again and press
   Cancel: it should answer with `"added": 0`. Run it again and press Ctrl-C in
   Terminal: the chooser should close. Note any permission macOS asks for, and
   try a file on an external drive and one in iCloud Drive.
3. **Real engines.** Repeat the `GET` until the clip is `done`, with
   `"takes": 1`. Then open the analysis named there with
   `vera "http://127.0.0.1:38429/v1/projects/$P/presenter-recordings/analyses/<id>"`
   and check that the words and times are right. If it is `failed`, read
   `worker.log` in the private folder.
4. **Cancel and restart.** Choose a second clip. While it says `finding_takes`,
   run `vera -X POST "$API/cancel"`, wait 15 seconds, and check in Activity
   Monitor that no `python`, `micromamba` or `mfa` process from it is left.
   Retry it, quit VERA with Ctrl-C part-way, start it again, and check that it
   finishes by itself and `vera "http://127.0.0.1:38429/v1/projects/$P/presenter-recordings"`
   lists each recording once.
5. **Speed.** Write down the recording's length, the time from `choose` to
   `done`, and what `remainingMs` said at the start and half-way. The only
   earlier measurement is 5 to 6 minutes for a 4-minute recording. Do it with a
   recording of 20 minutes or more as well: nothing that long has been run.
6. Only then, one import of each `test files/presenter sample*`, which stay on
   the Mac. Compare each original's `shasum -a 256` before and after.

## The project catalogue (#1956)

VERA keeps its own record of recordings, takes and readings, separate from the
files above. The format is `contracts/presenter-recordings-v1.schema.json`, and
`tests/data/presenter_recordings/example.v1.json` is the shared example to test
against. The take finder hands over a `presenter-analysis-submission/v1`; VERA
checks it against the saved script and gives out every permanent ID.

- Nothing published is ever edited. Publishing the same content again returns
  the first result.
- A reading keeps its ID when a later analysis finds the same source, within two
  frames, with the same words said for the same script words. It is always
  compared with its first record, so small moves cannot add up. If its own
  sentence was reworded it is a new reading, and the old one stays. A reading
  with no cut and no timed words must start at the same heard word instead.
- So one ID always means the same `words` at the same positions. Look for a saved
  reading in its recording's latest analysis first; if it is not there, ask for
  it by ID.
- Take numbers belong to a row and are never reused.
- File names only. The Mac keeps where each file is.
