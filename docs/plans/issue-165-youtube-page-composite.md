# Issue 165: play a logged clip inside its YouTube page

Bounded plan for [#165](https://github.com/mbelinkie/vera-script-to-timeline/issues/165), December 22, 2026.
It covers the still page-plus-clip composite. Camera moves and highlights stay with #1523 and #1524, the
refresh and correction screen with #1521, and PDF output with #1809 to #1813.

## Pre-work check

1. **Who gains what.** A writer's logged clip plays inside its YouTube watch page in the Build.
2. **Source.** #165; accepted #61 S16 r1 and r2 (`docs/prototypes/issue-61`); Producer go-ahead December 22.
3. **Simplest version.** Annotate the ordinary clip event with one frozen page part. Clip, trim and sound
   keep their existing path.
4. **Size.** Over a day in full. The first slice is the contract, compiler, page measurement and media
   preparation, which is what #1521 and #1523 consume.
5. **New checks.** Unit tests only. No new gate.
6. **Finish.** A compiled synthetic Build naming the page, clip, player and framing it used.
7. **Resolve.** One throwaway save, close and reopen check, run separately.
8. **Blockers.** None open. PR #1883 is not needed first.

## Source revisions

| Input | Revision |
| --- | --- |
| Timeline main | `5013af8c` |
| Accepted composite design | #61 S16 r1 README and `issue-61-final-handoff.zip` (S16 capture extent r2) |
| Watch-page capture | #1032: 640 × 1440 viewport at 3×, giving 1920 × 4320 |
| Saved presentation and evaluator | #1511 and #1512, 1280 × 2880 page units |
| Resolve evidence | #1509, `docs/investigations/issue-1509-moving-page.md` |
| PDF representation | PR #1883, merged as #1996 (#1809) |

## Interfaces

**Page units.** Everything saved or compiled uses the existing 1280 × 2880 page. Capture pixels are page units
times raster width over 1280 (1.5 for the current capture). Nothing is rounded before rendering.

**Player rectangle.** The capture adapter reports `playerRect` with the same name, selector, logical-pixel units
and `{ x, y, width, height }` shape as PR #1883. `youTubePlayerFromLogical` converts it to page units once. The
saved presentation gains an optional `player`:

- `measured`: read from the page, supplied by the trusted host with the capture pin.
- `correction`: the writer's own rectangle.

Each names the capture revision it was checked against. Order of use: a correction for this revision, then a
measurement for this revision, then an older correction, then the template default. The last two are flagged for
review, and so is a refresh that leaves an older correction behind. The template default is the full-width 16:9
player at y 112, matching the retained live capture.

**Clip fit.** The whole clip, at its display shape, centered in the player over black. Never cropped or stretched.
"Hide baked-in black bars" doesn't apply inside a composite.

**Framing.** One still 16:9 crop. The default is the top of the page. End framing is a saved camera frame around the
view count and the top of the description; `youTubeEndFraming` proposes it from the measured bounds.

**Compiler input.** `youtubePages[]` in the compiler dependencies: payload, capture pin, raster size, clip display
size and still framing. **Compiler output.** `youtubePageComposite` on the ordinary visual event: page identity,
template, player and where it came from, clip rectangle, fill and framing. Its source, range, time mapping and
source-audio event are exactly what plain Footage produces.

**Media preparation.** `prepareYouTubePageComposites` reads the pinned page through an authorized host port,
verifies and stores the bytes, and returns the compiler input. It never captures or fetches a page.

## Contract change

All additive and optional; documents, dependencies and manifests without the new fields validate and compile
byte for byte as before.

- `script-document-v2`: `YouTubePresentationV2.player`.
- `compiler-dependencies-v2`: `youtubePages`.
- `timeline-manifest-v2`: `TimelineEventV2.youtubePageComposite`.
- `build-report-v2`: codes `YOUTUBE_PAGE_UNAVAILABLE` (blocking) and `YOUTUBE_PLAYER_REVIEW_REQUIRED` (warning).

An enabled presentation used to compile silently as plain Footage. It now compiles as a composite or is blocked
with a reason. **This needs the high-risk independent review.**

## Evidence

| Case | Expected |
| --- | --- |
| Success | 16:9 and 4:3 clips fit whole; page, clip and player are recorded; sound matches plain Footage |
| Refusal | Missing or mismatched page input, or moves and highlights, block the Build with a reason |
| Placeholder | A missing page picture or a denied clip becomes a slate naming the clip and the cause |
| Recovery | A refresh changes only the page part. The earlier manifest recompiles identically from retained inputs |
| Off | A disabled or absent presentation gives the unchanged ordinary manifest |

## Native or derived

**Recommendation: native, as a Fusion composition on the clip itself**, not a compound clip. #1509 kept the
clip's picture, trim and linked audio while drawing the page around it, and all 50 stills matched after reopening.
Dynamic Zoom on a nested timeline refused off-center endpoints, so a compound would not carry #1524's camera.
The fallback is a rendered movie, which loses editability.

The compiled record holds rectangles, not Resolve controls, so either can consume it. #1509 also saw the inset
start a frame early after reopening, so the Mac check must test a nonzero In.

## Real Resolve check

Not run yet. `docs/investigations/issue-165/probe.py` uses only synthetic media and a new throwaway project. Use one
Resolve driver at a time, with Resolve Studio 21.2.1 open and Local scripting on.

1. `uv run --frozen python docs/investigations/issue-165/probe.py prepare` makes the page, three clips with sound, the
   compositions and independently drawn reference pictures in `~/.local/share/vera/issue-165/resolve-check`. This step
   doesn't use Resolve.
2. Set `RESOLVE_SCRIPT_API`, `RESOLVE_SCRIPT_LIB` and `PYTHONPATH` for Resolve scripting. Set `VERA_165_PROJECT` to an
   unused name such as `VERA-165-throwaway-1222a`. Run the same script with `run`.
3. It passes when it prints `PASS`. For each case (16:9 from the top; 4:3 with side fill, cropped, In at 47; End framing),
   at frames 0, 1, 59 and 119, the still shows the right source frame and is within a mean of 4 levels of the reference.
   Clip and sound keep the same In and length. Everything matches again after save, close and reopen.
4. Look at the `after` pictures. The clip should be whole and centered, with black only beside the 4:3 clip and no red.
   Red means the player isn't covered. Play a few seconds and listen for the tone.
5. Delete the throwaway project. Keep `result.json` with the ticket.

If a case is a frame off, the source clock needs a different rule for that In. If the clip is the wrong size, Fusion
isn't giving the clip at its own size. Either would change only the renderer, not the compiled record.

## Not in this slice

- Packaging the page bytes and applying the composition in the real Resolve delivery. Until then, a package containing a
  page composite is refused with a reason.
- The host ports that select and read a production watch-page capture. The capture service now
  accepts profile 4, but only a synthetic worker takes it. That worker saves the measured player with a printed PDF only,
  not with a page kept as PNG.
- Calling `prepareYouTubePageComposites` from the production Build.
- The Resolve check above, and Producer acceptance.

## What later tickets can rely on

- **#1523:** the event boundary, page-to-pixel mapping, player and clip rectangles, and framing. It replaces the
  single framing with a compiled path and lifts the moves-and-highlights refusal.
- **#1521:** revision-bound `measured` and `correction` rectangles, the `set_player` edit (one Undo entry; `null`
  resets), and `reviewRequired`. It still owns changing the selected revision and all UI.
