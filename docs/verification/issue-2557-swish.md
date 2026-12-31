# Replaying #2557 Swish in Resolve Studio

**Status: not run yet.** The effect itself was measured on December 31, 2026 (see the Resolve guide, RK-41). This checks VERA's
own Build of it. It needs Studio **21.2.1 build 7**, External scripting set to Local, the Edit page open, and no other Resolve job.

```sh
case_dir="$HOME/.local/share/vera/issue-2557/replay-$(date +%Y%m%d-%H%M%S)"
uv run --frozen python scripts/issue2557_swish_case.py "$case_dir" \
  --resolve-app "/Applications/DaVinci Resolve/DaVinci Resolve.app"
```

Builds sent from the app use Swish only when this computer's last **Check Resolve** found Studio 21.2.1 build 7. Before the first
check, or in any other version, they use a named Cut.

It makes its own colored clips and a gray On Camera picture, and builds, saves, closes and reopens one throwaway project.

| Cut frame | Rows | Asked for | Must read back after reopening |
| --- | --- | --- | --- |
| 72 | red to blue | 6 frames | `Pan Left 69 75 [1.0, 24.0, 360.0]` |
| 144 | blue to green | 16 frames, too few spare | nothing: a named Cut |
| 216 | green to On Camera | 16 frames | `Pan Left 208 224 [1.0, 24.0, 360.0]` |

It ends with "Swish matches after reopen." Then open the project and play across frames 60 to 80 and 200 to 230: the picture should
slide left with a smooth smear, no stepping, and no black at either edge.

The cut at 216 is the open question: nobody has measured a transition beside a still picture. If the Build stops there with
`swish-not-placed`, clip-to-clip Swish still works and On Camera needs a different picture source.
