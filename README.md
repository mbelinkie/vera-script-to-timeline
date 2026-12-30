# VERA Script to Timeline

VERA Script to Timeline is the authoring and timeline-compilation companion to
[VERA Research Video Clips](https://github.com/mbelinkie/vera-research-video-clips).
It owns structured script authoring, narrative order, per-video media usage,
voiceover and graphics intent, deterministic timeline compilation, build
history, and DaVinci Resolve delivery.

For established Resolve behavior and the limits of earlier experiments, start
with the [Resolve knowledge guide](docs/RESOLVE_KNOWLEDGE_GUIDE.md).

The two products remain independently deployable. They integrate through
versioned, authorized APIs and verified artifact descriptors rather than shared
databases or UI dependencies.

## Current status

The repository is in Phase 0 foundation work. The current build sequence and
acceptance ladder are documented in
[`docs/Script-to-Timeline Product Spec - Fable Rev2.md`](./docs/Script-to-Timeline%20Product%20Spec%20-%20Fable%20Rev2.md).

Earlier product specifications are retained under [`docs/archive`](./docs/archive)
for decision history. Revision 2 is authoritative when those documents differ.

## Prerequisites

The checked-in version files and CI use:

- Node.js `24.19.0` (see `.nvmrc`)
- npm `11.17.0` (also pinned by `packageManager`)
- [uv](https://docs.astral.sh/uv/) `0.12.5`
- CPython `3.12.14` (managed by uv from `.python-version`)
- FFmpeg and FFprobe `8.1.2` for canonical fixture regeneration and the
  producer's required media-metadata acceptance check

Git and a POSIX-compatible terminal are also required. Repository scripts use
portable npm/Node/Python commands and run on macOS as well as the Ubuntu CI
runner.

With `nvm` and uv installed, prepare the pinned runtimes:

```sh
nvm install
nvm use
npm install --global npm@11.17.0
uv python install 3.12.14
```

## Fresh-clone bootstrap

Install exactly the dependency graphs recorded in both lockfiles:

```sh
npm ci
uv sync --frozen
```

Use `npm install` only when intentionally changing JavaScript dependencies and
`uv lock` only when intentionally changing Python dependencies. Commit the
corresponding lockfile change with the dependency change.

## One command: build a VERA v2 script in Resolve Studio

Browser authoring uses the local PostgreSQL service. Set
`VERA_STT_QA_DATABASE_URL` to a database provisioned as described in the
[development-QA setup](docs/verification/issue-159-development-qa.md).
Set `VERA_STT_QA_IDENTITY_FILE` to the absolute path of its private
mode-`0600` identity file outside the checkout. The file uses version `1` and a
`credentials` array with a `tokenSha256` hex digest, issuer
`urn:vera:stt:development-qa`, and stable `subject` for your local identity.
The raw token is 32 random bytes encoded as hex. The host command uses
`127.0.0.1:38429` by default and needs a clean checkout.

To compare a script's clips with later Research changes, set
`VERA_RESEARCH_READERS_FILE` to another private mode-`0600` file outside the
checkout: `{"version": 1, "readers": [{"issuer", "subject", "bearer"}]}`. Each entry
pairs one person in the identity file with that person's own Research credential,
sent to `VERA_RESEARCH_URL`. Research checks it on every read. Without the file, or
for a person not listed in it, Compare, Keep and Update are refused;
`VERA_RESEARCH_BEARER` is never used in its place.

To capture web pages from a script, make a separate PostgreSQL database named
`vera_page_capture` (or `vera_page_capture_<name>`) with its own login, and have the
database administrator run `CREATE ROLE ... NOLOGIN` once for `vera_capture_reader`,
`vera_capture_api` and `vera_capture_worker`. Make a private folder (mode `0700`) and a
private mode-`0600` file, both outside the checkout:
`{"version": 1, "databaseUrl", "objectRoot", "secret"}`. The address must be on
`127.0.0.1`, and `secret` is 32 random bytes as hex. Then run `npm run page-capture:setup
--workspace @vera/project-service-host` once with `VERA_PAGE_CAPTURE_FILE` set to that
file, and start the host with it set. The shared host takes the same file as
`VERA_STT_SHARED_PAGE_CAPTURE_FILE`. The host then opens public pages in a clean
Chromium and refuses private and local addresses. Keep the database, folder and secret
together, and back them up: the script database backup does not include them. Without the
file, writing works as before and the card says page capture isn't set up.

Project countdown PNG sequences are copied into a private, persistent directory
named `countdowns-<database name>` beside the QA identity file. The host creates
it with mode `0700` if needed. Keep this directory with the database when backing
up or moving the host; replacing or removing a countdown does not delete earlier
accepted assets. One countdown clip can hold at most 1 GB of frames. To choose another location, set `VERA_STT_COUNTDOWN_ROOT` to an
existing absolute directory owned by the host user, mode `0700`, outside both
checkout trees. Use a dedicated root for each host/database. An unsafe root
refuses startup rather than weakening its permissions.

In-app problem reports are filed in the private `mbelinkie/vera-intake`
repository (`VERA_INTAKE_REPOSITORY` overrides it). To turn them on, export
`VERA_INTAKE_GITHUB_TOKEN` before starting the host: a fine-grained GitHub token
for that repository only, with Issues read and write. With the token saved in the
macOS Keychain:

```sh
export VERA_INTAKE_GITHUB_TOKEN="$(security find-generic-password -s vera-intake-github-token -w)"
```

Shared mode (Research #287) reads the same token from a private file instead; see
Research's shared catalog runbook.

Reports are accepted from the project's Authoring members (Viewer and up). A
person who is only a Research member gets 403 for now; that is cut to #1411.

Start the host in one terminal:

```sh
printf 'Authoring token: '
read -r -s VERA_STT_QA_AUTHORING_TOKEN
printf '\n'
export VERA_STT_QA_AUTHORING_TOKEN
npm run serve:authoring
```

Open the private URL printed by the host to connect your browser to this local
identity. Keep that launch link private. In the browser address, the project ID is the
UUID after `?project=`. In a second terminal, write the current saved document
to a new JSON file. The exporter reads the authenticated project document,
validates it as `ScriptDocumentV2`, and creates the output file exclusively.
Relative output paths resolve from the directory where you run the command.

```sh
printf 'Authoring token: '
read -r -s VERA_STT_QA_AUTHORING_TOKEN
printf '\n'
export VERA_STT_QA_AUTHORING_TOKEN
printf 'Project ID from the browser address: '
IFS= read -r PROJECT_ID
npm run export:script -- "$PROJECT_ID" "/absolute/path/to/script-document.json"
```

Every saved edit is kept, so the database keeps growing. To see how much space that
takes, how fast it is growing and how much disk is free, run this on the computer that
runs the service, with `VERA_STT_QA_DATABASE_URL` set as above. It only reads sizes, and
the service can stay running:

```sh
npm run history:size
```

The service makes the same check when it starts and, while people use it, once a day. It
prints a `WARNING` line in its own window when history reaches 10 GB, when less than 20 GB of
disk is free, or when the last week's pace would fill the disk within 60 days. A finished
backup prints the size too. Free space is read on the disk with your home folder; if the
database is elsewhere, set `VERA_STT_DATABASE_DISK` to a folder on that disk.
The shared service makes the same check. For its database, set `VERA_STT_SHARED_DATABASE_URL`
to the address it uses, instead of `VERA_STT_QA_DATABASE_URL`, and run the same command.
[How the limits were chosen](docs/verification/issue-540-history-size.md).

For scripts with Research quote boxes, set `VERA_RESEARCH_BEARER` for the local
Research service. Refresh their on-screen citations in the exported script and
print a source list for the YouTube description. The Research project can be a
name or ID.

```sh
npm run research:refresh-citations -- "$RESEARCH_PROJECT" "$SCRIPT_JSON"
npm run --silent export:source-list -- "$RESEARCH_PROJECT" "$SCRIPT_JSON"
```

To edit the citation shared by all uses of a quote, run
`research:edit-quote-citation -- <project> <Research quote ID> <text>` and then
refresh the exported script. To edit one box, run
`research:edit-use-citation -- <project> <script.json> <overlay event ID> <text>`.
Both commands accept `--reset` in place of the text. A per-use edit survives
refreshes. Source lists use the Library's bibliography for each used source.

To prepare narration and standalone logged Research clip rows ahead of the build, use
`prep_media`. It takes the v2 script and its frozen compiler settings and
prints the prepared script and input directory to pass to the build command.
Resolve can stay closed during preparation.

```sh
uv run --frozen python -m vera_timeline_agent.prep_media \
  --script "/absolute/path/to/script-document.json" \
  --inputs "/absolute/path/to/compiler-settings" \
  --project-root "/absolute/path/to/authoring-project" \
  --research-export-root "/absolute/path/to/research/exports" \
  --confirm-source-rights
```

For a missing Research cut, the command uses the authenticated local Research
cutter. Set `VERA_RESEARCH_BEARER` for the project and use the export directory
configured in Research. The command copies verified cuts into the authoring
project's `Media` folder; it leaves Research's package and the original
script in place. A verified project copy is available offline on the next run.
Other types of source media need their existing prepared inputs.

To replace a Library Footage card on narration words, start the local Authoring
host with `VERA_AUTHORING_PREPARED_INPUTS` set to the absolute path of the
prepared inputs directory for that project. Authoring uses the prepared
narration timing and checks the audio against its saved hash. Refresh the
prepared inputs after changing the narration. A replacement also needs a
verified Research cut in the configured project media or export root.

The script preview plays that same prepared narration while it matches a row's
words. On a Mac, other spoken rows use the built-in `say` voice, made and kept
on that computer; elsewhere they are silent for their estimated length. The
computer voice is never used in a build.

Narration uses the selected voice profile and the same project-local cache on
each run. If the script needs narration, pass the matching `--data-policy`.
To generate audio missing from the cache, also pass `--confirm-provider-call`
and an explicit `--max-cost-usd` limit. Omit provider confirmation to use
cached narration only.

Before building from approved presenter footage, use the **offline recorded
conform timing preview** described in [Presenter takes and recorded conform](docs/presenter-takes.md#recorded-timing-from-approved-takes-47).
It freezes exact source and word timing and reports picture movement and
short source clips. Then build the timeline with
[Presenter timeline from approved takes](docs/presenter-conform.md): each
take's picture and cleaned sound are cut from the recording's graded source
onto V1 and A1 of a new timeline, and the preview's silent timing WAVs are
removed from it.

Prepare a **v2 structured script JSON**, local media and narration in advance.
The input directory must contain `compiler-dependencies.json` (prepared media
and narration timing), `preparation-paths.json`, and `media-paths.json`, with
absolute paths to local assets. Optional matching `media-needs.json` and
`media-needs.dependencies.json` may be included. The command **does not**
interpret prose, download footage or call a paid narration provider.

For a Wall of Text countdown, give Prep Media the frozen project
`settings.json` alongside `compiler-dependencies.json`. Map the selected
sequence manifest in `media-paths.json` as `countdown:manifest.json`. Prep Media
looks for frames alongside it or at explicit `countdown:<frame filename>`
paths and checks them against the frozen setting before publishing build inputs.

To hide black bars already encoded in video, set `hideEncodedBars` to
`true` in the saved project settings. For standalone CLI inputs, set it in
`authoringDefaults` in `compiler-dependencies.json` instead. The default is
off. On Studio 21.2.0 build 6, VERA applies an editable zoom to eligible video
with stable, centered bars and the same aspect ratio as the timeline. Explicit
framing and uncertain detections keep their original framing. Timelines that
use native OTIO for still motion or music are covered by the
[mixed timeline follow-up](https://github.com/mbelinkie/vera-script-to-timeline/issues/635).

With **DaVinci Resolve Studio 21.2.0 build 6** or **21.1.1 build 10** running, External Scripting set
to **Local**, and an existing project open on a timeline page, run from the
repository checkout after the bootstrap commands above:

```sh
uv run --frozen python -m vera_timeline_agent.build_timeline_cli \
  --script "/absolute/path/to/script-document.json" \
  --inputs "/absolute/path/to/prepared-inputs" \
  --output "/absolute/path/to/unused-result-directory"
```

Keep the authoring host running and use the same terminal where
`VERA_STT_QA_AUTHORING_TOKEN` was exported for script export. The build publishes
only its music warnings to the local project service, where they appear under
**Latest build** in VERA. If Resolve finishes but the host cannot accept the
report, the command says the timeline was built and gives a `--publish-report`
retry command. The report matches the saved version of the script that was
built. Standalone builds without the authoring token print music warnings
in the terminal.

For a versioned installation, open that copy of Resolve and add
`--resolve-app "/absolute/path/to/DaVinci Resolve.app"` to the command, using
the actual installed bundle path. The selected bundle identity must match the
running Studio edition and exact build. With the option omitted, VERA uses the
standard app bundle path. Studio 21.2 still refuses the separately unqualified
native image-motion/OTIO and native Cross Dissolve routes.

**Optional row-spanning music (#100):** Put a `rowAudioSpans` entry in the v2
script, naming its `startRowId`, `endRowId`, `source` (with pinned SHA-256
`contentHash`) and optional `settings: {"gainDb": -12}`. In prepared
`media-paths.json`, map `"event:<music-event-uuid>"` to the absolute local
`.wav` path for that span; the event UUID is the deterministic
`music_event_id(documentId, spanId, artifactId)` (see
`vera_timeline_agent.music_input`). The source must be a regular, local,
hash-matching **48 kHz mono PCM16 WAV** without symlink components. The native
music route is qualified at **24 fps**, and at **23.976, 25 and 30 fps** beside prepared stills on Studio 21.2.0 build 6 (RK-42). The compiler
positions one nonlooping bed on **A5** across the selected consecutive program
rows and stops early if the WAV runs out. A fade the script does not save
defaults to one second in and out, shortened to fit a short cue; Prep Media
freezes that rule, and inputs without it keep their earlier six-frame fades. The level defaults to −12 dB. The command reports
`MUSIC_SOURCE_SHORTER` when truncated, or `MUSIC_FILE_MISSING` with the filename
when an optional file is absent **before** binding. Missing music does not
block picture/narration delivery; a changed hash, invalid WAV or swapped path
is an error, never a silently skipped cue. Music requires a **new project** and
Studio **21.1.1 build 10** through the signed whole-timeline OTIO import;
existing-project mode and mixed unqualified plain stills refuse before writes.
Empty intermediate audio slots are materialized as verified OTIO gap tracks,
not silently compacted into A2.
The native check validates A5, source identity, exact timing, gain and fades
again after save/close/reopen. See the separate standalone source audio profile below.

The build command reuses unchanged prepared source media through a disposable
per-user package cache. By default it lives at
`~/Library/Caches/vera-script-to-timeline/` on macOS, or
`$XDG_CACHE_HOME/vera-script-to-timeline/` (otherwise
`~/.cache/vera-script-to-timeline/`) on Linux. Override it with
`--package-cache "/absolute/path/to/cache"`. You can delete this folder at any
time to reclaim space; the next build copies and checks source media again.
Every package is independently verified regardless of cache use and has the
same bytes as a cache-free package. The build prints
`package cache: reused=N processed=M` for unique input files; use
`--package-timings` for detailed copy, hash and verification timings. Cached
media is copied (or cloned when supported), never linked into a package.

**Picture transitions (#88):** Author a `rowTransitions` item on the v2 script
document with `state: "active"`, `fromRowId` and `toRowId` naming two adjacent
active rows, `effect: "Cross Dissolve"`, and `settings: {"durationFrames": 24,
"alignment": "center"}`. Alternatively use exact rational seconds as
`durationSeconds: {"numerator": 1, "denominator": 1}` at 24 fps, not both
duration units. A transition uses only the explicitly qualified **native/simple
Cross Dissolve** on Resolve Studio **21.1.1 build 10**. It requires single
muted full-row picture clips, independently verified delivered source handles,
and the exact adjacent cut; narration/audio/markers remain unchanged. The
build refuses unknown effects, unknown handles, ambiguous identity and native
OTIO mixing *before* writes. For known-short source handles, it keeps a normal
cut and prints the named row-pair/frame `cut_insufficient_handles` warning.
An omitted `rowTransitions` field remains cut-only. Native writes are one-shot:
a failed or mis-sized effect leaves the partial target for inspection, never a
silent shorter dissolve or automatic retry. Portable OTIO remains cut-only.

By default, this builds a uniquely named **new project and timeline**. To add
only a new timeline to a named **existing project**, first open that precise
project in Resolve, then add:

```sh
  --existing-project "Name of already open Resolve project"
```

The named project must be uniquely listed in the current Project Manager folder
and its frame rate, resolution and audio sample rate must match the script.
Any existing timeline-name or new-media-bin collision is refused before writes.
Old timelines are never selected for editing; their UID/name inventory must
remain unchanged across the save/close/reopen check. Each run requires a fresh
`--output` directory and creates a distinct new timeline, leaving older ones
intact. **Save or back up any unrelated in-progress edits first**: existing mode
saves and briefly closes/reopens the named project as part of verification.
**Whole-timeline native OTIO imports** are refused in existing-project
mode because they cannot safely target a nonempty project using this SDK route.

If importing media fails before the timeline exists, the build may write
`failed-assembly-recovery.json` in its output directory. Inspect the project
and retry explicitly with the same project and timeline name, a fresh
`--output` directory, and `--recover-assembly /path/to/failed-assembly-recovery.json`.
The retry checks the recorded project, timeline inventory, bin IDs and media
inventory before moving the failed assembly into a new recovery bin. It does
not delete media or overwrite an existing timeline. A changed or ambiguous
inventory refuses recovery; inspect the retained target instead.

The command prints `preparation`, `media needs`, `compile`, `package`,
`attest`, `connect`, `preflight`, `build`, `save/reopen`, and `verify` with
elapsed seconds, plus `Resolve step + check` for the entire locked native route
(connect, preflight, build, save/close/reopen, structural read-back and in-route
integrity checks), including on failure. This aggregate excludes compilation,
package creation and attestation, which are shown separately; the final total
still covers the whole command. It then prints the timeline frame count,
duration and overall PASS/FAIL. It exits nonzero if Resolve is closed, media is
missing, the project is incompatible or any structural check fails. A possibly
partial native write is retained, never retried or deleted automatically. No
render or audio comparison is performed. A new project can use VERA's exact
default rate of **24000/1001** (Resolve displays **23.976**). The Studio
check covered prepared same-rate picture and 48 kHz narration. Fractional
rates require a new project.

**Standalone source audio (#594):** Studio **21.2.0 build 6** can build
complete prepared standalone clips into a new 23.976 fps project. The
picture and its verified WAV start at frame zero of their prepared media
and cover the same timeline interval. Resolve verifies the placed ranges
and gain after reopening. This uses direct placement and does not mix
with the whole-timeline OTIO route.

To compare two prepared scripts with their verified timeline durations, run
`uv run --frozen python scripts/check_timeline_speed.py` with the short and long
script/input paths, each case's `--*-preparation-seconds`, and a fresh `--output`
root. The preparation seconds are measured offline before this command and shown
in the results table; they are not included in the speed gate. Each case uses
the command above and creates a new Resolve project. The runner prints the
command's stage output and one summary table with preparation time, timeline
duration, full build-plus-check command time, and PASS/FAIL. The gate compares
only that full command time with the verified timeline duration, including CLI
compilation, packaging, save/close/reopen, and structural verification. It runs
both cases when a build verifies but misses the speed bar, then exits nonzero;
it stops after any build or verification failure. Inputs must be prepared at
24 fps beforehand.

```sh
# Set the script/input paths, measured preparation seconds, and new output root first.
uv run --frozen python scripts/check_timeline_speed.py \
  --short-script "$SHORT_SCRIPT" \
  --short-inputs "$SHORT_INPUTS" \
  --short-preparation-seconds "$SHORT_PREPARATION_SECONDS" \
  --long-script "$LONG_SCRIPT" \
  --long-inputs "$LONG_INPUTS" \
  --long-preparation-seconds "$LONG_PREPARATION_SECONDS" \
  --output "$ISSUE520_OUTPUT_ROOT"
```

This check does not cover the default 23.976 fps route.


After a checked build, its result directory contains
`row-timeline-map.json` (version 2), mapping script block IDs and v2 event IDs
to the reopened Resolve timeline and clip IDs, tracks, frame bounds, clip
names, media IDs, and readable source bounds. It includes the script revision,
script content hash, and build ID.
This file is published **only after** the native save/close/reopen structural
check succeeds. To inspect the **already open** project and timeline again
without saving, switching targets, or making any native edits:

```sh
uv run --frozen python -m vera_timeline_agent.readback_timeline_cli \
  --output "/absolute/path/to/previous-result-directory"
```

It prints `PASS` when the current timeline's stamped events, ranges, tracks,
markers and saved item UIDs match, or `MISMATCH` with a nonzero exit code on a
different current target or structural change. If the map is absent, it still
checks the attested v2 package against fresh live SDK observations, but reports
**structural-only** compatibility; it does not claim the old item UIDs survived.
For a versioned Resolve install, pass the same `--resolve-app` when you run
readback or observe. Presenter source preparation also accepts `--resolve-app`.
For a build made with `--existing-project`, an absent map also requires
`--project "Exact already open project name"`. An existing but malformed map
is an error, not a reason to fall back to mapless mode. The readback is not an
edit-diff report, render check, or substitute for the original delivery check.

### List the script rows an edit changed

After editing the original VERA timeline in Resolve, leave it open and run:

```sh
uv run --frozen python -m vera_timeline_agent.changed_rows_cli \
  --output "/absolute/path/to/previous-result-directory"
```

It prints one line per script row: `unchanged`, `changed` with the proposed
script change, or `edit not understood`. It recognizes a moved boundary between
two pictures, a trimmed clip and words cut from the narration, one per row.
Any other edit is `edit not understood` on its own row, and a clip lying outside
or across rows gets its own line. The command changes neither the script nor the
timeline. It does not check volume, effects, grades, transitions or markers.

### See what changed after editing

Save and reopen the project in Resolve and select the original VERA timeline.
Point `observe` at the result directory from that build:

```sh
uv run --frozen python -m vera_timeline_agent.observe_timeline_cli \
  --output "/absolute/path/to/previous-result-directory"
```

The JSON report lists moved, trimmed, removed, added and unchanged clips by
script row. It uses the saved Resolve clip IDs and reports unreadable fields
as `cannot tell`. An added clip is assigned to a row only if its full range
fits within one current row's managed clips and overlaps no other row's clips.
This follows surviving clip IDs after moves or ripple edits. Spanning music
beds are excluded from row attribution. Gaps and ambiguous coverage stay unassigned. Grades
and effects are outside the readback. The command reads the current timeline
without saving or changing it. A matching media ID describes the clip's
reference. It does not verify that the media is online or that its bytes match.

If you duplicate the timeline as an archive, keep editing the original.
In the recorded Studio test, Resolve gave the duplicate fresh timeline and
clip IDs. The baseline requires the original timeline ID even when the
duplicate inherits VERA's clip markers. The command also
refuses a missing baseline, a version 1 row map, or conflicting clip IDs.

### Compare the saved build with today's script (offline)

After saving an `observe` JSON report from the **original** Resolve timeline,
compare it to the attested previous build and a prepared current script. The
second command **does not open or connect to Resolve** and cannot edit a timeline:

```sh
uv run --frozen python -m vera_timeline_agent.observe_timeline_cli \
  --output "/absolute/path/to/previous-result-directory" \
  > /tmp/vera-observation.json

uv run --frozen python -m vera_timeline_agent.three_way_compare_cli \
  --baseline-output "/absolute/path/to/previous-result-directory" \
  --observation /tmp/vera-observation.json \
  --script "/absolute/path/to/current-script-document.json" \
  --dependencies "/absolute/path/to/current-compiler-dependencies.json" \
  > /tmp/vera-three-way.json
```

`--baseline-output` needs its checked v2 attestation and v2 row-timeline-map;
`--dependencies` is the current script's prepared v2 compiler input. The
offline command re-verifies the immutable package and original script, pins a
fresh local Node 24.19 compiler result, checks build/document/Resolve identities,
and prints deterministic one-line JSON. Invalid, stale, or unreadable inputs
exit **2** without producing a comparison; no outbound update is authorized.
The reported `unchanged`, `script_changed`, `resolve_changed`, and
`both_conflict` states include reasons, downstream shifts, and editor additions.
`both_compatible` exists only for a synthetic qualified-field unit test: real
preservation is **not yet qualified** and both-changed rows remain conflicts.

To inspect a fabricated example without any files from Resolve or prepared
media, run this from the repository root (the sample is not a verified build):

```sh
uv run --frozen python -m vera_timeline_agent.three_way_compare_cli --example
```

It reads `tests/data/three_way_compare/example.json`, demonstrates the four
currently permitted states, and explicitly identifies the empty compatibility
allow-list. Running it twice emits byte-identical JSON.

### Update only the changed rows of a finished timeline

With the built timeline open in Resolve Studio on the Edit page, and the
script changed since that build:

```sh
uv run --frozen python -m vera_timeline_agent.update_timeline_cli \
  --baseline-output "/absolute/path/to/previous-result-directory" \
  --script "/absolute/path/to/current-script-document.json" \
  --inputs "/absolute/path/to/current-prepared-inputs" \
  --output "/absolute/path/to/new-unused-update-directory" \
  --resolve-app "/Applications/DaVinci Resolve 21.2/DaVinci Resolve.app"
```

`--resolve-app` is only needed when Resolve is not at the standard path.

It prints which rows are safe to update, which are in conflict, and which it
refuses and why, then asks. Press Return and nothing in Resolve changes. Type
`all safe rows`, or row numbers, to go ahead; `--all-safe-rows` and
`--rows 2 5` do the same without the prompt. A row in conflict is updated only
when it is named.

Before any change it duplicates the timeline and keeps the copy, named
`<timeline> archive <date time>`, as the archive. After the change it saves,
closes and reopens the project and checks that every clip it did not mean to
change, every transition, every clip you added and the archive read back as
expected.

Production notes are green markers. Changed, new and removed ones are listed as
`Production notes`; to choose that line alone, type `notes`. Markers you made
yourself stay as they are. Notes are updated only when `compiler-dependencies.json`
has a `productionNotes` list; an empty list removes every note marker.

What it can do depends on the Resolve version:

- **Studio 21.2.0 build 6.** Rows can get longer or shorter. Later rows move
  in place and keep their clips and finishing; clips you added over a row
  move with it. A picture is resized or swapped in place. A new narration
  recording replaces the old clip, with its level, fades, EQ, audio effects,
  colour, flags and markers carried over. When the timeline's length changes,
  every changed row is updated together or not at all. It refuses added,
  removed and reordered rows, stills and placeholders that would have to
  move, a clip you moved or trimmed by hand, and a transition you made by
  hand on a cut that has to open (Resolve would drop it). A transition the
  script wrote on such a cut is put back from the script.
- **Studio 21.1.1 build 10.** Only a same-length video picture swap. Anything
  that would move or resize a clip is refused with the reason, because that
  version can only do it by recreating clips and losing their finishing.

Exit **0** means updated or nothing to do, **2** refused before any change, and
**3** that a change could not be confirmed. VERA saved the project just before
that update changed anything. If it has not been saved since, close it in
Resolve without saving, open it again and run the update again before changing
anything else. This may not undo that update: Live Save may already have kept
part of it. If VERA then says that an earlier update stopped partway, build the
timeline afresh. The archive timeline still has your work, but VERA cannot
update that copy. These recovery steps haven't been tried in real Resolve yet.
Use the update directory as `--baseline-output` for the next
`observe`, compare or update, and keep the earlier directories: an update
that left rows out builds on them.

## Validation

Testing, review and merge rules are in [AGENTS.md](AGENTS.md) and
[the verification policy](docs/VERIFICATION_POLICY.md).

During development, run:

```sh
npm run validate:fast
```

Fast validation selects Node from `.nvmrc` for the runner and its subprocesses.
npm caches the pinned runtime after the first download.

This keeps generated-currentness, all lint and type checks, fast TypeScript
unit coverage, and Python tests that are non-slow or explicitly marked as fast
unit coverage inside a slow module, on eight workers with work stealing to keep uneven tests balanced. Contracts
fast tests use four Vitest workers to limit contention on the Mac. Long compiler CLI,
media-probing, browser, and embedded-database integration coverage stays in
the complete GitHub Actions gate; run an affected integration file directly
while working. `slow` marks real or synthetic media analysis, repeated
external-process integration, and other tests taking more than about five
seconds.
Classification and timing evidence are in [the #184 plan](docs/plans/issue-184-fast-validation.md).

The full gate is:

```sh
npm run validate
```

It first proves that checked-in contract types are byte-current, then runs
TypeScript lint, strict typechecking, and tests in every npm workspace, followed
by Python Ruff lint/format checks, strict mypy, and pytest. Pytest validates the
fixture descriptor, exact media inventory, sizes, hashes, and (when FFprobe is
available) metadata. GitHub Actions runs the same checks for every pull
request and every push to `main`, with the Python tests split across six
parallel runners; the required check is `TypeScript and Python`. Pull requests
that change only allowlisted plain Markdown files at the repository root or
under `docs/` take the `Docs only` route (`git diff --check`) instead.
Don't run the full command on the reference Intel Mac during normal work,
because it takes one to three hours there.

An environment without FFprobe does **not** claim metadata verification: the
FFprobe-specific pytest checks are reported as skipped, and the standalone
verifier prints `FFprobe unavailable; metadata skipped`. The producer
acceptance path must require metadata rather than permit that skip:

```sh
uv run --frozen python fixtures/validate_fixtures.py --require-ffprobe
```

Canonical fixture regeneration additionally requires FFmpeg. The generator
fails explicitly if either executable is absent or if FFmpeg/FFprobe is not the
recorded `8.1.2` version; see [`fixtures/README.md`](./fixtures/README.md) for
the byte-reproduction caveat.

### Contract schemas and generated types

The JSON Schema Draft 2020-12 files in [`contracts/`](./contracts) are the
single source of truth for the shared V1 contracts, including
`ScriptDocument`, compiler dependencies, timeline/build output, and the
deterministic prompter sidecar. Their checked-in, schema-derived language types
live at:

- `packages/contracts/src/generated/contracts.ts`
- `python/vera_timeline_agent/generated/contracts/`

Regenerate both language outputs with the pinned npm and uv dependency graphs:

```sh
npm run generate:contracts
```

Do not edit generated files by hand. To verify that checked-in output is an
exact byte-for-byte regeneration without changing the worktree, run:

```sh
npm run check:contracts-generated
```

The currentness check runs first in `npm run validate`. The contract test
workspace also compiles all schemas together, resolves their explicit
cross-schema references offline, accepts representative Phase 1 instances,
and rejects focused invalid instances. Cross-record semantics such as complete
OC/VO token coverage and VO visual coverage intentionally remain the Slice 1.1
semantic validator's responsibility; JSON Schema validates structure rather
than pretending to enforce those comparisons.

`TimelineManifest v1` track IDs are bounded opaque identities. Track media kind
and positive ordering index are separate structural fields; consumers must not
infer either from names such as `V1` or `A1`. The section 9.2 track labels are
representative sample/default values only while D-P004 remains pending.
D-0004's 24000/1001 rate, 1920x1080 dimensions, and 48 kHz sample rate are
schema defaults, not constants; explicit positive alternatives are valid.

Create the prompter text (spoken words, with stage directions in square brackets)
and canonical beat sidecar with:

```sh
npm run export:prompter -- script.json \
  --text prompter.txt \
  --sidecar prompter.json \
  --include-section-navigation \
  --include-beat-numbers
```

The two inclusion flags are optional and default off. An unreadable script writes
neither artifact; an unfinished one is exported with warnings. Success reports
the SHA-256 of the exact text and sidecar bytes. Output paths must be new,
distinct files in existing directories; the CLI refuses to overwrite an existing
output. See the
[bounded prompter plan](docs/plans/issue-37-prompter-export.md) for compatibility,
default beat segmentation, mixed-state recording semantics, and verification.

Individual groups are available for diagnosis:

```sh
npm run check:typescript
npm run check:python
npm run lint:typescript
npm run typecheck:typescript
npm run test:typescript
npm run lint:python
npm run typecheck:python
npm run test:python
npm run test:otio-package
npm run test:free-trial
```

The full Python test discovery used by `npm run validate` includes the Slice
0.2 OTIO package tests; `test:otio-package` is only the faster focused form.

## Prep Board

`npm run prep` (or double-click `Open VERA Prep Board.command`) opens the local
board showing progress across both VERA GitHub Projects and the ticket
pipeline: To groom → DeepSeek running → Ready for Codex. See
[.github/deepseek/README.md](.github/deepseek/README.md).

For reusable project-management and safety patterns proven in this repository,
see [the project operating playbook](docs/PROJECT_OPERATING_PLAYBOOK.md).

## Slice 0.2 producer package

Slice 0.2 consumes the handcrafted schema-valid manifest under
`tests/data/slice_0_2/` and the frozen synthetic fixture bytes. From a locked
install at the repository root, generate and parse-verify the producer package
with:

```sh
uv run --frozen python -m vera_timeline_agent.otio_package \
  tests/data/slice_0_2/timeline-manifest.json \
  --media-root fixtures \
  --output out/slice-0.2-package
```

The exact output location is `out/slice-0.2-package/`. Repeating the
command safely re-verifies and reuses an identical package; it refuses to
replace an unrelated, invalid, or different-manifest path. A successful
command has already verified the canonical manifest, schema-valid build
report, exact package inventory, copied-media hashes, OTIO parseability, event
and source/record ranges, track metadata, one marker, and the absence of OTIO
transition objects.

Open `IMPORT_INSTRUCTIONS.md` in the output folder first. It explains how to
inspect `build-report.json`, keep the project-relative media paths intact, and
manually import `timeline.otio` in DaVinci Resolve. V3 contains three trimmed
synthetic video clips followed by one still; A1 contains the frozen ambient WAV
used explicitly as **synthetic test narration**; and the timeline has one blue
producer marker and hard cuts only. The command proves package consistency,
not Resolve behavior—actual Resolve Free import fidelity is the producer-run
Slice 0.3 trial.

## Slice 0.3 Resolve Free dual-input trial

Generate deterministic, independently self-contained OTIO and FCPXML inputs
from the exact accepted Slice 0.2 manifest/media with:

```sh
uv run --frozen python -m vera_timeline_agent.free_trial \
  tests/data/slice_0_2/timeline-manifest.json \
  --media-root fixtures \
  --output out/slice-0.3-free-trial
```

The command schema/semantic-verifies both formats against the manifest, checks
media hashes and self-containment, and refuses to replace different output.
It does not launch Resolve or prove import behavior. Follow
[`docs/slice-0.3-resolve-free-trial.md`](docs/slice-0.3-resolve-free-trial.md)
to manually import both files into separate fresh Resolve Free projects and
record the comparison. FCPXML remains a trial artifact unless that evidence
supports and the producer records a maintained-fallback decision.

## Slice 0.4 Studio scripting spike

The Slice 0.4 CLI always consumes and re-verifies the accepted Slice 0.2
package. First inspect local facts without importing or connecting to Resolve:

```sh
uv run --frozen python -m vera_timeline_agent.studio_spike_cli detect
```

Prove the Free safety boundary (this never imports, connects to, or invokes
the Resolve API):

```sh
uv run --frozen python -m vera_timeline_agent.studio_spike_cli run \
  out/slice-0.2-package --mode free
```

For producer acceptance only, manually start the supported standard desktop
Resolve Studio installation and enable local external scripting in Resolve
preferences. Open a current project and leave Resolve on the Edit page (Cut,
Color, Fairlight, or Deliver also exposes the documented playhead API). Run the
nonmutating connected preflight:

```sh
uv run --frozen python -m vera_timeline_agent.studio_spike_cli run \
  out/slice-0.2-package --mode studio --action preflight
```

After reviewing its detected and connected facts, authorize one uniquely
named spike project build (replace the name for each attempt; existing projects
are never reused or overwritten):

```sh
uv run --frozen python -m vera_timeline_agent.studio_spike_cli run \
  out/slice-0.2-package --mode studio --action build \
  --project-name "VERA Slice 0.4 Producer Acceptance 2026-08-24"
```

The build path creates bins/tracks from the adjustable manifest, imports and
places its three trimmed videos, still, and synthetic narration at exact
record/source frames, imports the hash-pinned `Text+` template bin, appends one
title on the resolved destination track, adds marker custom data, saves,
closes/reopens, and verifies project, timeline, setting, bin, track,
media-identity, item-range, title fingerprint, marker data, and exact event
accounting through documented public APIs. `--fusion-title` is retained for CLI
compatibility but accepts only `Text+`; `--fusion-title-track-id` defaults to
`video-graphics`, and `--fusion-title-duration-frames` defaults to the manifest
timeline duration. There is no fallback to nondeterministic stock insertion.
The public API still cannot enumerate stock Fusion titles or report the
connected executable path, and nonmutating preflight cannot prove mutation-only
calls, so the CLI reports those bounded manual-completion items.
Do not record a Studio capability
until the producer performs and inspects this real run; automated doubles are
not Resolve evidence. A failure after the build is authorized can leave a
partial project; the CLI reports `mutation_failed` and the project must be
inspected manually rather than treated as a nonmutating safety stop.

## Production Studio assembly from a verified package

For the retained synthetic acceptance run, use these exact commands. Replace
only the first path with your VERA checkout; the package path is then fixed and
printed as `projectRoot` when it is created:

```sh
VERA_PROJECT="/absolute/path/to/VERA Script to Timeline"
ACCEPTANCE_PACKAGE="$VERA_PROJECT/out/issue-34-producer-acceptance-final"

uv run --directory "$VERA_PROJECT" --frozen \
  python -m vera_timeline_agent.studio_assembly_acceptance_cli \
  --output "$ACCEPTANCE_PACKAGE"
```

The outer `ACCEPTANCE_PACKAGE` folder contains both `Media/` and
`Builds/<build-id>/`; never pass its inner `Builds/<build-id>` directory. The
Studio command re-verifies the package manifest, report, receipt, OTIO, media,
and hashes without rewriting them. With supported standard desktop Resolve
Studio already open, external scripting enabled, and a timeline page selected,
run the nonmutating preflight:

```sh
uv run --directory "$VERA_PROJECT" --frozen \
  python -m vera_timeline_agent.studio_assembly_cli \
  "$ACCEPTANCE_PACKAGE" --action preflight
```

If it reports `preflight_passed`, run this once and retain the JSON output
outside the package as the Studio discrepancy report:

```sh
uv run --directory "$VERA_PROJECT" --frozen \
  python -m vera_timeline_agent.studio_assembly_cli \
  "$ACCEPTANCE_PACKAGE" --action build \
  > "/absolute/path/to/acceptance-evidence/studio-assembly.json"
```

The adapter creates a new project and timeline named from the verified build
ID, imports only the package-local media, saves and reopens the target, then
compares tracks, ranges, markers, and media identities with the canonical
manifest. It refuses a name collision before mutation, retains any partial
target after a post-mutation failure, and never falls back to UI automation.
`TimelineManifest v1` does not represent a Fusion graphics event, so this flow
does not manufacture one; the accepted pinned-template capability remains a
separate, fail-closed boundary until its product contract exists.

### Injected Workflow Integration delivery

The repository-owned [v1 installation and operator runbook](docs/resolve-workflow-integration-v1.md)
provides the injected alternative with External Scripting set to None. A locked
external verifier prepares an immutable package attestation; the versioned
launcher rechecks it before each mutating assembly stage, creates a unique new
nonproduction target, then saves, reopens and compares it with the manifest.
Reports retain failures, partial-target identity and exact version/hash evidence.
Real installed-version calibration and Producer acceptance remain the #109 gate.

### Pinned Text+ destination-track validation

VERA versions the producer-authored `Text+` media-pool generator template and
its SHA-256 provenance under `vera_timeline_agent/assets`. Before using it in a
Studio build, run the isolated, nonmutating capability preflight from the Edit
page of the producer-authored template project, whose timeline must still
contain the original stock Text+ item:

```sh
uv run --frozen python -m vera_timeline_agent.text_plus_validation_cli \
  --action preflight \
  --project-name "VERA TextPlus Template Validation YYYYMMDD-HHMMSS"
```

Only after that command reports `preflight_passed`, run the same unique name
with `--action build`. The build creates and retains one audit project, compares
the stock and template Fusion tool-registration fingerprints, measures the
generator end-frame rule around 24 frames, confirms it at 72 frames on V4,
saves, closes, reopens, and verifies the result. It never deletes a project,
timeline, imported bin, or template clip. Any post-creation failure reports
`mutation_failed` and names the retained partial project.

The producer accepted validation project
`VERA TextPlus Template Validation 20260825-230705` and integrated project
`VERA TextPlus Integrated Acceptance 20260825-234847` on 2026-08-25. The
shipped pinned-template path is therefore the supported Text+ destination-track
and duration solution for the tested Resolve Studio 21.0.4 build 5 baseline.
This does not claim stock-title catalog enumeration or arbitrary Fusion-title
support.

## Durable build-job core demonstration (Slice 1.7)

The local job CLI demonstrates the Free/Studio stage state machine and recovery
with fake output under `out/issue-35-demo/`. It does not call a voice provider,
compiler, Resolve, or delivery service. A stage adapter must check its stable
stage key before performing an effect and publish an immutable receipt; the
core fences late workers with lease epochs and verifies completed receipts.

Submit a Free test job and copy the printed `jobId`:

```sh
rtk uv run --frozen python -m vera_timeline_agent.build_jobs_cli \
  --root out/issue-35-demo submit --project demo --snapshot frozen-1 \
  --key demo-1 --mode free
```

Run its worker, replacing `JOB_ID` with the printed ID:

```sh
rtk uv run --frozen python -m vera_timeline_agent.build_jobs_cli \
  --root out/issue-35-demo run --project demo --job JOB_ID \
  --lease-seconds 15 --delay-speech-block 10
```

After `speech block 1 verified` appears, force-quit that worker process. Restart
it with the same job ID; `--wait-for-lease` waits for the first worker's lease
to expire:

```sh
rtk uv run --frozen python -m vera_timeline_agent.build_jobs_cli \
  --root out/issue-35-demo run --project demo --job JOB_ID --wait-for-lease
```

Inspect the stage states, artifact hashes, progress events, and expired/new
attempts with `status`:

```sh
rtk uv run --frozen python -m vera_timeline_agent.build_jobs_cli \
  --root out/issue-35-demo status --project demo --job JOB_ID
```

Submitting `demo-1` again returns the same job ID. The first speech block's
hash and file stay unchanged; the Free job ends at `ready_to_import` until an
explicit `confirm-import` command records user confirmation. The automated
force-kill version of this exercise is in `tests/test_build_jobs.py`.
## EV24 Fusion semantic-input capability spike

Issue #3 operates only on the immutable EV24 package registered by #12. It
refuses a changed setting or test badge, unknown graph/control identity,
unapproved badge identity, a non-21.1.0/build-14 Studio connection, or any
duration other than the retained 64/120-frame cases. It creates one uniquely
named audit project only after a nonmutating preflight; it does not touch a
production project or overwrite prior evidence.

With Resolve Studio 21.1.0 build 14 open on a timeline page and external
scripting enabled, run:

```sh
uv run --frozen python -m vera_timeline_agent.ev24_fusion_spike_cli \
  --action preflight \
  --project-name "VERA EV24 Capability YYYYMMDD-HHMMSS"
```

After the preflight succeeds, use the same unused project name for the retained
audit project and report:

```sh
uv run --frozen python -m vera_timeline_agent.ev24_fusion_spike_cli \
  --action build \
  --project-name "VERA EV24 Capability YYYYMMDD-HHMMSS" \
  --report out/ev24-capability-YYYYMMDD-HHMMSS.json
```

The report records the four declared configurations, their semantic snapshots,
the pinned graph hash, V4 placement, duration, and control readback before and
after save/reopen. Open the four retained timelines in Resolve to review the
64- and 120-frame animation; producer acceptance remains required.

## Slice workflow

Agent guardrails live in [`AGENTS.md`](./AGENTS.md). Decisions and unresolved
producer choices are tracked in [`DECISIONS.md`](./DECISIONS.md); only observed,
version-stamped Resolve behavior belongs in
[`CAPABILITIES.md`](./CAPABILITIES.md).
