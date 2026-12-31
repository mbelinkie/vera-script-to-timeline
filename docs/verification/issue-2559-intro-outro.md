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
