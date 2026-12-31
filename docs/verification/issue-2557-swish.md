# Replaying #2557 Swish in Resolve Studio

**Status: passed on December 31, 2026**, Studio 21.2.1 build 7, at `46f1d9d1`: built, saved, reopened and verified with exactly the
read-back below. The first run that day, at `ed18c901`, placed the same Swishes but was refused for how this version reports
narration (Resolve guide, RK-41). **Not checked:** smooth playback, or a recorded On Camera take.

This checks VERA's own Build of the effect. It needs Studio **21.2.1 build 7**, External scripting set to Local, the Edit page open, and no other Resolve job.

```sh
case_dir="$HOME/.local/share/vera/issue-2557/replay-$(date +%Y%m%d-%H%M%S)"
uv run --frozen python scripts/issue2557_swish_case.py "$case_dir" \
  --resolve-app "/Applications/DaVinci Resolve/DaVinci Resolve.app"
```

This command-line Build is the only route into Resolve today. **An app Build doesn't reach Resolve yet, for any script** (#70). When
it does, its Swish needs its own Resolve check, and the route has to be cleared in `_require_native_transition_build`. The server side
is ready: it asks for a named Cut unless this computer's last **Check Resolve** found Studio 21.2.1 build 7.

On another Resolve version this command refuses a Swish and says to change it to Cut. It can't cut by itself: the prepared clips are
signed for the Swish's spare frames, so the compiler refuses them for a Cut. That choice has to come before preparation.

It makes its own colored clips and a gray On Camera picture, and builds, saves, closes and reopens one throwaway project.

| Cut frame | Rows | Asked for | Must read back after reopening |
| --- | --- | --- | --- |
| 72 | red to blue | 6 frames | `Pan Left 69 75 [1.0, 24.0, 360.0]` |
| 144 | blue to green | 16 frames, too few spare | nothing: a named Cut |
| 216 | green to On Camera | 16 frames | `Pan Left 208 224 [1.0, 24.0, 360.0]` |

It ends with "Swish matches after reopen." Then open the project and play across frames 60 to 80 and 200 to 230: the picture should
slide left with a smooth smear, no stepping, and no black at either edge.

If a Build is refused at the read-back, the error names the clip and what Resolve reported. To print the same numbers for every clip
in a kept project, open it and run the command above on its directory with `--inspect`. It only reads.
