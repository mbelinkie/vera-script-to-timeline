# Replaying #1034 Edge Wipe in Resolve Studio

Run from a checkout with `npm ci` and `uv sync --frozen` complete. Put Node
24.19.0, ffmpeg and ffprobe on PATH. Start Resolve Studio 21.2.0 build 6
with External scripting set to Local and use a disposable project library.
Open the Edit page before starting the replay. Keep the host free of other
Resolve jobs.

```sh
case_dir="$HOME/.local/share/vera/issue-1034/replay-$(date +%Y%m%d-%H%M%S)"
uv run --frozen python scripts/issue1034_edge_wipe_case.py "$case_dir" \
  --resolve-app "/Applications/DaVinci Resolve 21.2/DaVinci Resolve.app"
```

The fixture generates four 120-frame, 320×180 picture sources and four mono
48 kHz WAVs with distinct tones. Each row is 72 frames at 24 fps. The picture
source starts are 24, 24, 8 and 24, so the middle cut is intentionally short
of a 12-frame incoming handle. The fixture uses the preparation qualification
entry point for this generated media. The ordinary CLI still verifies the
signed package and its preparation receipts before delivery.

The normal fresh Build saves, closes and reopens the one disposable project.
Its verifier checks the transition UIDs across reopen. The replay then checks
the receipt-bound project and timeline, compares the stamped row map, verifies
the narration ranges, settings, channel routing and source hashes, and exports
the reopened OTIO. This is a structural check with no renders or audio
comparisons.

| Cut frame | Requested Angle | Reopened result |
| --- | --- | --- |
| 72 | 90° | Native/simple Edge Wipe type 13, frames `[60,84)` |
| 144 | 180° | Named Cut due to insufficient handles |
| 216, at the section marker | 180° | Native/simple Edge Wipe type 13, frames `[204,228)` |

The replay closes the same project after checking it and writes
`built/reopened-readback.json` and `built/reopened.otio` inside the case
directory. If Build reports an uncertain write, inspect the retained disposable
target before another attempt. Use `--prepare-only` in place of `--resolve-app`
to generate the inputs offline.
