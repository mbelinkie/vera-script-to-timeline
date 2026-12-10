# Stand-in footage and music (DF-03, #1111)

**These are stand-ins.** The media list (`DESIGN-MEDIA-LIST.md`, sections A, C and D) asks
for footage and music that have not been supplied yet. Until the Producer's files replace
them in **DF-82**, the seed uses labelled stand-ins:

- **Footage**: each source video is a still video of its locked design thumbnail, with silent
  sound, at 23.976 fps and 1280x720. Its file name is exactly the media list's (for example
  `channel-light-dusk_0809.mov`) and its length is the length the design lists.
- **Music**: each bed the script uses (Harbor Tide Bed, Harbor Lights Theme) is a quiet sine
  tone (-30 dB) of the length the design's music menu lists.

Nothing here is committed: `scripts/design-seed-standins.mjs` generates them deterministically
from the design media that `scripts/design-seed-extract.mjs --media <dir>` cuts out of the
locked design. They are test fixtures only and are never shipped.

```bash
node scripts/design-seed-extract.mjs --media /tmp/vera-design-media
node scripts/seed-design-script.mjs --start-host --research-standin --timed \
  --media /tmp/vera-design-media --standins /tmp/vera-design-standins
```

`--standins <dir>` generates the files there if they are missing. Each logged clip is then cut
from its stand-in into a Research cut package and bound through the real research-media worker
(`python/vera_timeline_agent/research_authoring_media.py`), so the frame binding is real.

`--research-standin` starts `scripts/design-research-standin.mjs`, a test-only stand-in for the
Research routes the seed and the host use (shapes from Research's contracts; see its header).
CI runs the whole flow with `npm run fidelity:seed`.
