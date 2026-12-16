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

## Native acceptance still required

On Resolve 21.2, build a disposable synthetic timeline with narration, two
sections and a local video. Trim a clip, move a passage, add a visual and
change another clip's zoom. Save, close and reopen. Check the original UIDs,
one card per edit, no downstream ripple cards and the zoom before/after.
Repeat with the disposable source temporarily unavailable. Check that the
clip stays present and its UID appears in the offline list. Restore the
source. No render or audio comparison is needed.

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

The compiler emits `resolve_clip` events marked for manual completion.
These IDs are not portable source files. Native delivery needs a binding
from the saved Resolve project to Media Pool items before placing them.
On a disposable timeline, check media identity, source out points, inspector
framing and covered track order after save, close and reopen. No render is
needed. The offline tests compare compiler events with the observed edit,
excluding unanswered blocked changes and checking refreshed narration
identity separately for Combine.

## Review memory (#1432)

A successful `--reconciled-script` write remembers just the deferred row
IDs under `~/.local/state/vera/inbound-review/`. The key covers the script,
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
