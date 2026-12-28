# Presenter source: grade a recording once (#94)

One command puts a presenter recording and its cleaned audio
([presenter-audio.md](presenter-audio.md)) into a single source clip in
Resolve, at the recording's own size. The edit is cut from that clip, so a
grade made inside it reaches every piece.

```sh
uv run --frozen python -m vera_timeline_agent.presenter_source \
  "/path/to/video.mp4" --audio "/path/to/clean.wav" --sample
```

Resolve Studio must be running. By default this makes a new project named
`<video> presenter source`; use `--project NAME` to choose the name, or
`--existing-project NAME` to add to the project that is open in Resolve (it
must be at the recording's frame rate). `--sample` also cuts one tight and one
wide piece into a `<video> FRAMING SAMPLE` timeline to try a grade on.

It creates, then saves, closes, reopens and checks:

- `<video> SOURCE`: a compound clip holding the whole video on V1 and the
  cleaned audio on a mono A1, starting together and the same length.
- `<video> GRADE HERE`: a timeline at the recording's size holding that clip.

**To grade:** open `<video> GRADE HERE`, right-click the clip, choose **Open
in Timeline**, and grade the video there. Nothing is baked into a file.

## Framing

The sample and edit pieces cut from `<video> SOURCE` start from these
framings when you start a shoot day:

- **Wide** is zoom 1: the source fitted to the frame, showing all of it.
- **Tight** is zoom 2 for a 4K recording in a 1080p edit (source width ÷ edit
  width): pixel for pixel.

A recording smaller than 4K is built at its own size and the command says so.
If it is no larger than the edit, tight and wide are the same picture.

## Capture one recording's setup and share a shoot-day default (#558)

Use one local setup file per Resolve project. Keep it in an existing private
folder. Start a shoot day explicitly, using its calendar date:

```sh
uv run --frozen python -m vera_timeline_agent.presenter_source \
  "/path/to/first.mp4" --audio "/path/to/first.wav" --project "Presenter" \
  --setup "/path/to/setup.json" --shoot-day 2026-12-23 --new-shoot-day
```

For another new shoot day in the same project, use `--existing-project "Presenter"`.
The setup command creates a framing sample with Tight first and Wide second.
Adjust Zoom, Position and Rotation in the Resolve Inspector. Keep the anchor
and flips neutral and Dynamic Zoom off. Grade the video inside the recording's
compound clip. To share the grade, save a Resolve Gallery still with a distinct
name and keep that still for reuse. Save the project, then capture both pieces:

```sh
uv run --frozen python -m vera_timeline_agent.presenter_source \
  "/path/to/first.mp4" --audio "/path/to/first.wav" --existing-project "Presenter" \
  --setup "/path/to/setup.json" --capture --set-day-default \
  --grade-status confirmed --day-grade-still "Dec 23 base"
```

You can also promote framing while the grade is pending by omitting the grade
options. The next recording of that day starts with a copy of the saved Wide
and Tight:

```sh
uv run --frozen python -m vera_timeline_agent.presenter_source \
  "/path/to/second.mp4" --audio "/path/to/second.wav" --existing-project "Presenter" \
  --setup "/path/to/setup.json" --shoot-day 2026-12-23
```

If the day has a confirmed grade reference, the command names the Gallery
still to apply inside the new recording's compound in Resolve. Its grade
status stays pending until you capture with `--grade-status confirmed`.
You can explicitly return a recording to pending with `--grade-status pending`.
Adjust the second recording's sample and run `--capture` for that recording
to save its own compositions. Use `--set-day-default` only to change what
future recordings inherit. Earlier framings and other recordings keep their
saved values. Conform uses the recording's settings when run with
[`--setup`](presenter-conform.md#the-command).

Capture reads Resolve and writes the local file only after it has both valid
compositions from the expected source and sample. A missing day default or
different source or edit raster stops inheritance. Add `--fresh-setup` to the
second command to start from neutral framing and a pending grade on that same
shoot date. The stored day default remains available for other recordings.

If the recording was saved and the setup file could not be published, fix
the local write error and retry the ingest with `--existing-project` and the
same recording, audio, setup file, shoot date and setup options. The command
checks the saved source and sample against its local receipt before publishing
the setup.

The original command without `--setup` still builds an unconfigured source
with neutral framing.
The configured workflow has been exercised with a fake Resolve. Studio
readback, transform persistence and visual grade reuse still need a native
check.

## What Resolve would not let a script do

Checked on Studio 21.1.1 build 10; details are in
[RK-19](RESOLVE_KNOWLEDGE_GUIDE.md#rk-19--transparent-presenter-proof-is-not-continuous-presenter-reframing).

- **A nested 4K timeline is not pixel for pixel.** Resolve shrinks a timeline
  placed inside a 1080p timeline to 1080p before any zoom. A compound clip
  keeps its full size, so the source is a compound clip.
- **Open the compound clip to grade it.** A script can put a grade on the
  video before the compound clip is made, but cannot reach inside it
  afterwards. Opening it (**Open in Timeline**) and grading is done by hand.
- **Move or trim a piece that is already placed** (vendor answer on #490). The
  script places new pieces only.
