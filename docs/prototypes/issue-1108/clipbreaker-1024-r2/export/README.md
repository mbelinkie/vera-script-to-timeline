# TL1108 · Clip Breaker at 1024 × 768 · r2

Ticket: mbelinkie/vera-script-to-timeline#1108 · packaged 2026-12-09.

Status: r2 fixes the one fault found in r1 (Clip Breaker modal 6 px narrower at 1024). The brick fix and the Timeline-ready stats-column fix are approved at both sizes, including the 1280 before/after. No open questions.

## Contents
- `TL1108 Clip Breaker 1024 r2.dc.html`: the five Clip Breaker screens at 1280 × 800 and 1024 × 768, with the review harness (viewport toggle, screen picker, Run checks). The harness is not part of the app; only the frame below the window strip is measured.
- `support.js`: the same support.js as the approved files (byte-identical).
- `approved-clipbreaker/`: the five approved files and their support.js, byte-identical to the attached originals. Run checks loads them to compare the 1280 renders.
- `DESIGN DECISIONS.md`: the TL1108 Clip Breaker decision log and spec entries, verbatim.
- `SHA256SUMS`: SHA-256 for every other file in this package (`shasum -a 256 -c SHA256SUMS`).

## Screens
State names (`?screen=…&viewport=1280|1024`): main, play-empty, play-short, play-long, timeline-ready.

## Change in r2
At 1024 the dimmed backdrop keeps 24 px top and bottom and 21 px left and right, so the Clip Breaker modal is 982 wide (940 inside), identical to 1280. It was 976 (934 inside) in r1. 1280 is unchanged. Nothing else changes.

## Approved 1280 changes (2026-12-09)
- Play-empty-script, Play-short-script, Play-long-script, Timeline-ready: each brick starts from its own text width (`flex: N 1 auto`), so no brick label is cut.
- Timeline-ready: Score, Best and Reached columns are never narrower than their values (`repeat(3, minmax(max-content, 1fr))`), so "2,480 new" stays on one line.

## Left for the app build
- Hidden ("gone") bricks keep their text for screen readers, as in the approved files.
- The progress bars have no progress role, as in the approved files.

## External loads
support.js's own React load only, as in the approved files.

## Run checks (r2, 2026-12-09)
TL1108 Clip Breaker r2 · Run checks · 95 passed, 0 failed, 4 notes
- NOTE · Play-empty-script @ 1280×800: approved brick fix (2026-12-09) changes the 1280 render (12 elements moved); before/after shown side by side.
- NOTE · Play-short-script @ 1280×800: approved brick fix (2026-12-09) changes the 1280 render (102 elements moved); before/after shown side by side.
- NOTE · Play-long-script @ 1280×800: approved brick fix (2026-12-09) changes the 1280 render (46 elements moved); before/after shown side by side.
- NOTE · Timeline-ready @ 1280×800: approved brick and stats-column fixes (2026-12-09) changes the 1280 render (45 elements moved); before/after shown side by side.
