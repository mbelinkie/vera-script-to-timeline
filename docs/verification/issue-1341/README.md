# Issue 1341: music cue panel body, measured against the design

Measured at `7ece02684b6f9e0b6d7e952cad8fed22ed4f4f7e`, the last commit that changes code on this branch. The commit
that adds this file changes nothing else. This is the same table as in the description of pull request #1772.

| Region | Size | Changed pixels | Size difference (design → app) | Structure differences |
|---|---|---|---|---:|
| `s17.dfz-z71-music-body.range-to-end` (2a) | 1280×800 | not comparable, sizes differ | 538×483 → 558×498 (+20 × +15) | 326 |
| `s17.dfz-z71-music-body.range-to-end` (2a) | 1024×768 | not comparable, sizes differ | 478×480 → 518×513 (+40 × +33) | 326 |
| `s17.dfz-z71-music-body.estimated-shortfall` (2b) | both | not reachable | not reachable | not reachable |
| `s17.dfz-z71-music-body.file-missing` (2c) | both | not reachable | not reachable | not reachable |
| `s17.dfz-z71-music-body.measured-shortfall` (2d) | both | not reachable | not reachable | not reachable |

Changed pixels: the tool gives a pixel count only when the two images are the same size, so there is none for 2a.

Why 2b to 2d were not reached (the tool prints `state not reachable`; these are the reasons declared in `design/fidelity/regions/z71.json`):
- **2b** `estimated-shortfall`: Seed writer saves one Harbor Tide Bed range and a Research selection interval, not a prepared timing estimate establishing an audio shortfall; the Scoreboard sting shortfall fixture is not seeded.
- **2c** `file-missing`: The seed creates a candidate stand-in Research audio selection and a saved cue, not the moved-file or missing-file state; no saved missing-file evidence exists in the seed recipe.
- **2d** `measured-shortfall`: The seed writer has no prepared timeline inputs/build and saves row-edge timing rather than a measured shortfall; no locked presenter timing and measured file shortage fixture is seeded.

## Command

```sh
node scripts/df-lift/measure.mjs --region s17.dfz-z71-music-body.range-to-end,s17.dfz-z71-music-body.estimated-shortfall,s17.dfz-z71-music-body.file-missing,s17.dfz-z71-music-body.measured-shortfall --viewport 1280x800,1024x768
```

Measured on Linux with the pinned Playwright 1.63.0 Chromium, the bundled `design/fidelity/fonts/Inter.ttc` and the no-hinting setting CI uses. The machine's own copy of Inter was hidden so the bundled one was used. The command finished with exit code 0.

## Full output

The tool prints the first ten differences for each measured size.

```text
design/fidelity/seed/harbor-lights.json matches the design.
The cut media match design/fidelity/seed/media.json (33 files).
Seeded "Harbor Lights Explainer" as 9a9300de-433d-5a55-8f79-ef64c0953798: 21 narration rows, 124 commands, revision 124.
s17.dfz-z71-music-body.range-to-end [s17.2a] 1280x800 (live saved music cue range (read-only))
Geometry differs: design 538x483; app 558x498
Structure differences: 326
div | box.height | design 482.64 | app 497.58
div | box.width | design 538 | app 558
div>div:0 | box.width | design 514 | app 534
div>div:0>span:0 | box.width | design 426.89 | app 446.89
div>div:0>span:0>span:0 | text | design "Plays from “The scoreboard…” to End of video, ~12s of audio ending at End of file." | app "Start of The amber lantern… marker for a shared moment. → End of We built this… every light is a message."
div>div:0>span:0>span:0 | box.width | design 422.61 | app 424.34
div>div:0>button:1 | aria.aria-disabled | design (undefined) | app "true"
div>div:0>button:1 | box.x | design 446.89 | app 466.89
div>div:0>button:1>span:0 | box.x | design 446.89 | app 466.89
div>div:1 | box.height | design 282.88 | app 297.81
s17.dfz-z71-music-body.range-to-end [s17.2a] 1024x768 (live saved music cue range (read-only))
Geometry differs: design 478x480; app 518x513
Structure differences: 326
div | box.height | design 480.11 | app 512.52
div | box.width | design 478 | app 518
div>div:0 | box.width | design 454 | app 494
div>div:0>span:0 | box.width | design 366.89 | app 406.89
div>div:0>span:0>span:0 | text | design "Plays from “The scoreboard…” to End of video, ~12s of audio ending at End of file." | app "Start of The amber lantern… marker for a shared moment. → End of We built this… every light is a message."
div>div:0>span:0>span:0 | box.width | design 363.59 | app 401.77
div>div:0>button:1 | aria.aria-disabled | design (undefined) | app "true"
div>div:0>button:1 | box.x | design 386.89 | app 426.89
div>div:0>button:1>span:0 | box.x | design 386.89 | app 426.89
div>div:1 | box.height | design 282.88 | app 312.75
s17.dfz-z71-music-body.estimated-shortfall [s17.2b] 1280x800: state not reachable
s17.dfz-z71-music-body.estimated-shortfall [s17.2b] 1024x768: state not reachable
s17.dfz-z71-music-body.file-missing [s17.2c] 1280x800: state not reachable
s17.dfz-z71-music-body.file-missing [s17.2c] 1024x768: state not reachable
s17.dfz-z71-music-body.measured-shortfall [s17.2d] 1280x800: state not reachable
s17.dfz-z71-music-body.measured-shortfall [s17.2d] 1024x768: state not reachable

real	3m34.239s
user	3m48.605s
sys	0m19.817s
```
