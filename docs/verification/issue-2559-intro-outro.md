# Replaying the #2559 Intro and Outro in Resolve Studio

**Status: passed on December 31, 2026**

It needs Studio **21.2.1 build 7**, the show title named in the issue installed, External scripting set to Local, and no other Resolve job.

```sh
case_dir="$HOME/.local/share/vera/issue-2559/replay-$(date +%Y%m%d-%H%M%S)"
uv run --frozen python scripts/issue2559_intro_outro_case.py "$case_dir" \
  --resolve-app "/Applications/DaVinci Resolve/DaVinci Resolve.app"
```

It makes its own counting animations at 30 fps, stereo music with one click at each hit, and a bubble picture. It sets them up the way
[the show's files](../operations/intro-outro.md) are, runs Prep Media and the Build, then saves, closes, reopens and reads back one throwaway project.

| Frames | Must read back |
| --- | --- |
| 72 to 167 | the Intro's own timeline (animation frames 0 to 119 at 30 fps, title above) |
| 164 to 170 | `Pan Left [1.0, 24.0, 360.0]` |
| 167 to 229 | the second shot |
| 221 to 237 | `Pan Left [1.0, 24.0, 360.0]`, into On Camera |
| 373 to 613 | the closing animation, then its held last frame |
| A5, 47 to 263 | opening music from its first frame, 0 dB, no fades |
| A6, 229 to 565 | ending music from frame 96, 0 dB, a 24-frame fade in |

**Measured in a render of the first passing build:** the clicks were at frames 72.6 and 373.18, inside the first frames of the two new
pictures. Both sides of the music matched the files to 0.00 dB, alone and under narration. The fade rose evenly over one second. No frame was black.

## Quote background replays

With Resolve on a blank project and the EV24 Quote Box installed, add
`--quote-background away` to the command above. Use a new case directory for
`--quote-background outro-only`. The script reads back the saved project and
leaves it open.

| Case | Reopened quote and V3 copy | Other verified clips |
| --- | --- | --- |
| Intro and Outro | 301–337 | Swishes at 164–170 and 221–237, Intro and Outro, music on A5 and A6 |
| Outro only | 144–180 | Outro at 216–456, A5 music at 72–408 with a 24-frame fade |

On Studio 21.2.1 build 7 at 1080p24, both linked copies read video source
frames 8–44, matched the base clip's static framing, and read Gaussian blur
16.2 and gain 0.6 at the quote's center. The first native pass took about
41 seconds and the Outro-only pass about 15 seconds, including
save, close, reopen and Build verification. Both used generated media
and structural readback.

The normal compiler rejects an explicit Swish into a row with the quote
before creating a Resolve project. The delivery regression covers the
defensive overlap check and its warning for a supplied plan.
