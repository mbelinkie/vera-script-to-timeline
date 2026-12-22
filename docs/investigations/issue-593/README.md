# Updating rows of a finished timeline in place

**Nothing on this page has been run in Resolve yet**, except choosing one of
several length changes (RK-51 in the [Resolve guide](../../RESOLVE_KNOWLEDGE_GUIDE.md),
Studio 21.2.0 build 6, December 2, 2026). The rest runs against the repo's fake
Resolve, on synthetic media.

## What the update assumes about Resolve

| # | Assumption | Used when |
| --- | --- | --- |
| 1 | `MoveItems` moves stills, placeholders, speed-changed clips and sound effect, ambience or speech clips like video clips, and keeps their settings | any later row slides |
| 2 | `MoveItems` moves a clip trimmed, zoomed or replaced by hand as it stands | a finished later row slides |
| 3 | `DeleteClips(items, False)` leaves every other clip where it is on a timeline that is not being conformed | a row is removed |
| 4 | The timeline's end follows its last clip after a removal | the last row is removed |
| 5 | `MoveItems` can put clips past the end of the timeline and bring them back, with grade, effects and markers kept | rows change places |
| 6 | `AppendToTimeline` with `recordFrame` fills a gap between clips without pushing or overwriting anything | a row is added |
| 7 | A still placed that way keeps its length and scaling on 21.2 | a row with a still is added |
| 8 | Importing the same media file again gives a separate Media Pool item | a clip keeps its file and only its in point changes |

If 5 is wrong, a move cannot be done this way, and the update stops as
"could not be confirmed" with the archive as the way back. The others are
caught by the read-back after reopening, in the same way.

## Checks to run on the Mac

Use Studio 21.2.0 build 6 with throwaway projects only. The media step needs the
Mac's qualified ffmpeg.

```bash
export PYTHONPATH="$PWD"
export RESOLVE_APP="/absolute/path/DaVinci Resolve.app"
HERE=docs/investigations/issue-593
uv run --frozen python $HERE/prepare_three_rows.py /tmp/vera-593 --rows-in-place
for CASE in added removed moved mixed; do
  uv run --frozen python $HERE/check_rows_in_place.py /tmp/vera-593 $CASE || break
done
```

Each case builds its own project, finishes row D by script (Orange, zoom 1.3,
a saturation-0 grade and a 12-frame trim), updates, reopens and prints `PASS`
or what differed. They cover assumptions 2 to 6. `mixed` expects row D's move
to be refused, because Resolve changed that row, while the other changes are
applied. Delete the projects it names afterwards, by exact name.

Still to do by hand on a throwaway build, because the script does not cover them:

1. Later rows holding a still, a placeholder and a sound effect slide (1).
2. A new row holding a still (7).
3. A row whose clip keeps its file and changes only its in point (8).
4. Remove the last row, with and without a clip of your own after it (4).
5. A grade and a Fusion effect made in the app, not by script, on a row that
   steps aside when rows change places (5).
6. A music bed over a removed row and over an added row.
7. How long the plan takes on a script with about 40 changed rows. It checks
   each change against the open timeline.
