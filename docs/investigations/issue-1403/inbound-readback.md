# Inbound review after a Resolve edit (#1430)

Use a VERA build with a v2 row map. With the original timeline open, run
`uv run python -m vera_timeline_agent.observe_timeline_cli --output "$BUILD" > "$OBSERVATION"`.
Then run the offline comparison using the current script and its prepared dependencies.

```sh
uv run python -m vera_timeline_agent.three_way_compare_cli --inbound \
  --baseline-output "$BUILD" --observation "$OBSERVATION" \
  --script "$SCRIPT" --dependencies "$DEPENDENCIES"
```

The extra `inboundReview.cards` list groups editor decisions. The existing
comparison stays available for clip-level evidence. Both comparisons leave Resolve untouched.
`inboundReview.offline` lists Resolve item IDs whose local source file was
missing. An empty list cannot prove all media online. Unreadable paths and
unsupported media can leave availability unknown. Framing compares only
inspector values readable both at build time and on observation. Rebuild
to establish a framing baseline if the original map lacks one.

A clip whose zoom, crop, scaling or Dynamic Zoom changed has the status
`reframed`. Older row maps lack scaling and Dynamic Zoom, so changes to
those cannot be reported for them. `inboundReview.cannotTell` lists clips
and transitions whose place Resolve would not give; they make no card,
and they block reconciling and outbound review input. Prepared files
missing from the package's `Media` folder no longer stop the review. Changed
or extra package files still do.

## Native acceptance (#1553)

Run on 2026-12-21 with generated 24 fps media: nine narrated rows, two
sections, and one video per row. VERA built with Resolve Studio 21.2.0 build
6 into an open disposable project. Edits went through the scripting API, not
the mouse. The project was saved, closed and reopened before each review.

| Edit | Result after reopen |
| --- | --- |
| Trim narration and picture on one row, closing the gap | one edited-row card |
| Zoom 1.0 to 1.25 on another | one card showing both values |
| Add a visual on V2 over a third | one card |
| Move a two-row passage | one card for both rows |
| None on the other four rows, which only slid | no cards |

All 18 original UIDs survived. With three source files moved away, their
clips stayed present, exactly their UIDs were listed as offline and the four
cards did not change. Restoring the files emptied the offline list.

A second timeline covered the review follow-ups. Scaling and Dynamic Zoom
each gave one card, and accepting them wrote a script that passes the v2
schema. Three touching clips across V1 and V2 in a gap gave one new row.

Both edited timelines gave the same cards when reopened in Studio 21.2.1
build 7. The two versions report the source end of an uncut clip differently
(RK-46), which the review now treats as the same frames.

Narration that ends inside a frame reads two frames short in 21.2.0. All 144
measured clips (four frame rates, uncut and trimmed at either end) compare as
unchanged across the two versions, and every trim reads as trimmed. This used
generated tones and the comparison step alone, not a full build.

The review does not read clip speed. A slowdown that uses one or two fewer
source frames in the same length can look like the same frames.

An added clip with unreadable timing has only a unit test: Resolve did not
produce one. Edits by hand in the Resolve window were not tested.

## Reconcile a frozen script (#1431)

Use the same four offline inputs and add `--inbound --answers "$ANSWERS"`.
The answers file is a JSON object. Each key is the **first** row ID of a
decidable card. Each value must be one of its displayed choices. For example,
C07 has a single answer `{"r5":"Accept Resolve"}`. Omit blocked cards.
An incomplete review returns decisions and `canReconcile: false`.

Add `--reconciled-script "$NEW_SCRIPT"` to write a new file after all
decidable cards are answered. The output path must be unused. Keep and Defer
alone copy the exact input bytes. This command does not edit a live room.
Prepare fresh dependencies against the saved result before compiling.

An accepted row's optional `resolveCut` stores frame offsets relative to
the row, source bounds, track coordinates, framing and project-local media
IDs. Its pictures supersede the authoring sequence during compilation.
Covered alternatives stay on their lower tracks with `dormant` set. A
fulfilled request keeps the physical underlay but sets `fulfilsRequest`.
Combine uses the current narration tokens and audio timing. Accept uses
the baseline words when both sides edited the row.
A saved narration trim names the recording it was measured on in
`narrationAudioHash`. The compiler applies it to that recording only. For any
other recording, or a trim saved before the field existed, the narration plays
in full and the build report carries a warning.

The observation records whether each clip is turned on (`enabled`, null when
Resolve won't say). Narration that is turned off or unreadable is Blocked. An
observation saved before this field existed still loads, but trimmed narration
in it is Blocked until Resolve is read again. Any other clip that is turned off
or unreadable blocks its row too (#2100). An observation saved before the field
existed offers Keep and Defer on its row cards, not Accept. When two rows traded clips by
dragging, or one row gave a clip to another, each row's `resolveCut` holds the
clip now in it.

The compiler emits `resolve_clip` events marked for manual completion.
These IDs are not portable source files. Native delivery needs a binding
from the saved Resolve project to Media Pool items before placing them.
On a disposable timeline, check media identity, source out points, inspector
framing and covered track order after save, close and reopen. No render is
needed. The offline tests compare compiler events with the observed edit,
excluding unanswered blocked changes and checking refreshed narration
identity separately for Combine.

## Checks before reconciling (#2067)

- **Resolve changed again.** Observe the timeline once more just before saving,
  and pass the new file as `--latest-observation`. If Resolve changed since the
  first read, nothing is written and the changed rows are named.
- **Presenter visibility.** Resolve can't say who is in a clip. After looking,
  pass `--presenter-visible MEDIA_ID` or `--presenter-not-visible MEDIA_ID`.
- **Cut words.** Accepting a narration cut removes the words listed in the
  card's `cutWords`. The row needs a new recording before the next build.
- **In the live app.** `acceptReviewedScript` in `packages/project-collaboration`
  writes the reconciled script into the shared document as one Undo step. It
  refuses if anybody changed those rows since the review opened. No screen
  calls it yet.

## Review memory (#1432)

A successful `--reconciled-script` write remembers the deferred row IDs, the
Resolve corrections queued by Keep, and the presenter answers under `~/.local/state/vera/inbound-review/`. The key covers the script,
VERA project, Resolve project and timeline. Reopening `--inbound` reads the
last completed review even after a restart. The badge follows a row across
further edits, including a split passage. It never creates a card on its own.
A new completed review replaces the list, including with an empty list.
Previewing answers leaves it alone.

For outbound review, pass the script shown at opening and the latest script
to `flagNewerScriptRows(cards, openedDocument, latestDocument)`. This returns
fresh cards with the original selections, IDs and block reasons. The original
plan stays frozen. The initial card builder also accepts a later document as
its second argument. In Python, pass `latest_document` to `outbound_cards`.
Affected cards supply
`newerRows`, the badge “Newer script version available” and the action
“Update row”. Continuing uses the frozen version. The caller can refresh
the indicated rows explicitly. This comparison never runs a timeline update.
