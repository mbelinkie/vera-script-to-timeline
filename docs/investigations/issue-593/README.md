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
| 9 | A clip cut with the blade keeps the VERA marker on both halves, and VERA can replace that marker on a half whose first frame is not the clip's | a row with a blade cut slides |
| 10 | The editor's own ruler markers can be deleted and added back at another frame with their colour, name, note and length | a row he marked slides |
| 11 | A transition on one end of a clip, such as a fade out, travels with the clip | a row with one slides |

| 12 | Closing the project without saving drops the edits of an update that stopped partway, so it can be run again | an update stops partway |

If 5 is wrong, a move cannot be done this way, and the update stops as
"could not be confirmed". Most of the others are caught by the read-back after
reopening, in the same way. A lost speed change or audio fade is not: VERA does
not read those, and the report says so. The way back is then 12: close without saving, open
the project again and rerun. If Live Save already kept the partial edit, the
rerun is refused and the timeline has to be built afresh; the archive still
holds the hand work, but VERA cannot update that copy.

## The rule these checks are for

A row that did not change in the script since the last build keeps everything
done to it in Resolve: cut timing, volume, effects and grade (the Producer,
December 23, 2026). `tests/test_update_keeps_unchanged_rows.py` holds the rule
on the fake Resolve.

VERA compares what Resolve lets a script read: position, length, source,
Inspector settings, markers, and how many colour nodes and Fusion compositions
a clip has. It cannot read what is inside a grade, or the settings inside an
effect or Fusion composition. Only a person can check those, in step 7.

## Checks to run on the Mac

Studio 21.2.0 build 6 only, with disposable test projects only. Never open a
real project during these steps. Stop at the first failure; nothing is retried.

1. Close every project in Resolve, so that nothing real is open.
2. In the repository folder, get this branch and its tools:

   ```bash
   git fetch origin && git switch --detach origin/claude/593-5-apply-in-place
   npm ci && uv sync --frozen
   ```

3. Make the test media (this needs the Mac's qualified ffmpeg):

   ```bash
   export PYTHONPATH="$PWD"
   export RESOLVE_APP="/absolute/path/DaVinci Resolve.app"
   HERE=docs/investigations/issue-593
   uv run --frozen python $HERE/prepare_three_rows.py /tmp/vera-593 --rows-in-place
   ```

4. Run the six scripted cases. Each builds its own project, finishes row D by
   script (Orange, zoom 1.3, a saturation-0 grade, narration at -6, a 12-frame
   trim and a red ruler marker), updates, reopens, and prints `PASS` or what
   differed. They cover 2, 3, 5, 6 and 10. `mixed` expects row D's own move to be
   refused, because Resolve changed that row, while the rest is applied.

   ```bash
   for CASE in longer shorter added removed moved mixed; do
     uv run --frozen python $HERE/check_rows_in_place.py /tmp/vera-593 $CASE || break
   done
   ```

5. Build one more disposable project for the hand check:

   ```bash
   uv run --frozen python -m vera_timeline_agent.build_timeline_cli \
     --script /tmp/vera-593/original/script-document.json \
     --inputs /tmp/vera-593/original \
     --output /tmp/vera-593/hand-0 --resolve-app "$RESOLVE_APP"
   ```

6. In Resolve, by hand, on row D (the fourth picture) of that project:
   - cut the picture in two with the blade, then trim 10 frames off its end;
   - set the narration level to -9;
   - add any effect from the Effects library to the first half;
   - make a visible grade on the Color page;
   - put a clip on V2 over the row, and a red marker on the ruler above it;
   - add a fade out to the end of the last picture.

   Take a screenshot of the timeline and one of the graded frame. Save.
7. Update, then compare with the screenshots:

   ```bash
   uv run --frozen python -m vera_timeline_agent.update_timeline_cli \
     --baseline-output /tmp/vera-593/hand-0 \
     --script /tmp/vera-593/added/script-document.json \
     --inputs /tmp/vera-593/added \
     --output /tmp/vera-593/hand-1 --resolve-app "$RESOLVE_APP" --all-safe-rows
   ```

   Pass: a new row F sits after row A. Everything after it is 24 frames later.
   Row D still has its cut, trim, level, effect, grade, V2 clip and red marker.
   The timeline named in the report as the archive looks like the screenshot.
8. Repeat steps 5 to 7 with `removed`, `longer`, `shorter` and `moved` in place
   of `added`, and new `hand-` folder names. Later rows then sit 48 frames
   earlier, 24 later and 24 earlier. In `moved`, rows D and E change places with
   B and C, so also finish row B: it steps past the end of the timeline and
   comes back (5).
9. Check what the scripts do not cover, one disposable build each: a later row
   with a still, a placeholder and a sound effect (1); a new row with a still
   (7); a later row whose picture you slowed down and whose sound you gave a
   fade (1); a later row whose picture you trimmed at its start; a dissolve you
   made on a cut that opens, which must be refused before anything changes; an
   audio crossfade on a later row, and a locked track, to see whether VERA
   refuses before it edits; a row that keeps its file and changes only its in
   point (8); the last row removed, with and without a clip of yours after it
   (4); a music bed with a fade over a row that gets longer, over a removed row
   and over a new row.
10. Check the way back after a stopped update (12), once with Live Save on and
    once with it off (Resolve's Preferences, User, Project Save and Load). Set
    it, then:

    ```bash
    uv run --frozen python $HERE/check_stopped_update.py /tmp/vera-593 stop on
    ```

    The update is made to stop after its edits and before VERA saves. In
    Resolve, wait one minute, close the project and choose not to save, and open
    it again. Note whether Resolve asked about saving. Then:

    ```bash
    uv run --frozen python $HERE/check_stopped_update.py /tmp/vera-593 rerun on
    ```

    Repeat both commands with `off`. `PASS` means the way back works with that
    setting. `REFUSED` means Resolve had kept the partial edit: VERA was right
    not to go on, but the message must then say that closing without saving does
    not help with that setting. Anything else is a failure.
11. Close the project. In the Project Manager, delete only the projects these
    steps named (they start with `VERA-327-`), by exact name.
12. Write the result on #593: each step, pass or what differed, and the
    versions. Add what was measured to the Resolve guide.

Also note how long the plan takes on a script with about 40 changed rows. It
checks each change against the open timeline.
