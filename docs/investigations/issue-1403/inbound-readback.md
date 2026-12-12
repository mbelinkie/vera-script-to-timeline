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
comparison stays available for clip-level evidence. Neither command applies edits.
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
