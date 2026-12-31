"""The Intro's first shot in Resolve: its animation with the installed title above it.

The two sit in a small timeline of their own, and that timeline is placed as one clip.
A Swish then moves both as one picture, and has spare frames at the cut (#2559).
The title is keyed frame for frame to the animation, so its timeline runs at the
animation's own rate and Resolve keeps the real speed in the Build.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Any

TIMELINE_NAME = "Intro bubble"
_SUPPORT = Path("Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion")
TEMPLATE_ROOTS = (
    Path.home() / _SUPPORT / "Templates",
    Path("/") / _SUPPORT / "Templates",
)


class IntroBubbleError(ValueError):
    """The bubble can't be made as saved. Nothing else is put in its place."""


@dataclass(frozen=True)
class BubbleShot:
    """One bubble: its saved values, its picture and the animation under it."""

    event_id: str
    source_id: str
    values: Mapping[str, Any]
    animation: Path
    picture: Path
    rate: Fraction
    frames: int

    def source_frames(self, record_frames: int, timeline_rate: Fraction) -> int:
        """Whole animation frames that cover this many timeline frames."""
        return (Fraction(record_frames) * self.rate / timeline_rate).__ceil__()


def controls(values: Mapping[str, Any]) -> tuple[tuple[str, str, Any], ...]:
    """Each title control, as (tool, input, value)."""
    return (
        ("PhotoAdjust", "Size", values["size"]),
        ("PhotoAdjust", "Center", (values["centerX"], values["centerY"])),
        ("PhotoAdjust", "Angle", values["angle"]),
        ("PhotoBoost", "Blend", values["photoBoost"]),
    )


def require_installed_title(
    title: str, roots: Sequence[Path] = TEMPLATE_ROOTS
) -> list[str]:
    """Refuse a missing title or title file by name. Returns the fonts it asks for."""
    found = [
        path
        for root in roots
        if (root / "Edit/Titles").is_dir()
        for path in (root / "Edit/Titles").rglob("*.setting")
        if path.stem == title
    ]
    if not found:
        raise IntroBubbleError(
            f'The installed title "{title}" is missing. Install it in Resolve, '
            "then build again."
        )
    text = found[0].read_text(encoding="utf-8", errors="replace")
    for name in sorted(set(re.findall(r'"Templates:/([^"]+)"', text))):
        if not any((root / name).is_file() for root in roots):
            raise IntroBubbleError(
                f'The installed title "{title}" is missing its file {Path(name).name}.'
            )
    return sorted(set(re.findall(r'\bFont = Input \{\s*Value = "([^"]+)"', text)))


def require_fonts(resolve: Any, title: str, fonts: Sequence[str]) -> None:
    if not fonts:
        return
    installed = resolve.Fusion().FontManager.GetFontList()
    for font in fonts:
        if font not in installed:
            raise IntroBubbleError(
                f'The font "{font}" used by the title "{title}" is missing.'
            )


def _same(actual: Any, wanted: Any) -> bool:
    if isinstance(wanted, tuple):
        return isinstance(actual, Mapping) and all(
            _same(actual.get(index), value) for index, value in enumerate(wanted, 1)
        )
    return (
        type(actual) in (int, float)
        and not isinstance(actual, bool)
        and abs(actual - wanted) < 1e-5
    )


def _tool(item: Any, name: str) -> Any:
    comp = item.GetFusionCompByIndex(1) if item.GetFusionCompCount() == 1 else None
    tool = comp.FindTool(name) if comp is not None else None
    if tool is None:
        raise IntroBubbleError(f"The installed title has no {name} control")
    return tool


def create_bubble_timeline(
    resolve: Any, project: Any, pool: Any, media: Any, shot: BubbleShot, needed: int
) -> Any:
    """Make the small timeline. ``needed`` frames must be there, spare ones included."""
    title_name = shot.values["title"]
    if not resolve.OpenPage("edit"):
        raise IntroBubbleError("Resolve could not open the Edit page")
    timeline = pool.CreateEmptyTimeline(TIMELINE_NAME)
    if timeline is None or not project.SetCurrentTimeline(timeline):
        raise IntroBubbleError("Resolve could not make the Intro's own timeline")
    rate = shot.rate
    label = str(rate.numerator) if rate.denominator == 1 else f"{float(rate):.3f}"
    for key, value in (("useCustomSettings", "1"), ("timelineFrameRate", label)):
        if not timeline.SetSetting(key, value):
            raise IntroBubbleError("Resolve refused the Intro animation's frame rate")
    if not timeline.SetStartTimecode("00:00:00:00"):
        raise IntroBubbleError("Resolve refused the Intro timeline's start")
    # The title always lands on V1, so make it first and slide a track in below it.
    title = timeline.InsertFusionTitleIntoTimeline(title_name)
    if not title:
        raise IntroBubbleError(
            f'Resolve could not add the installed title "{title_name}".'
        )
    if not timeline.AddTrack("video", {"index": 1}):
        raise IntroBubbleError("Resolve could not add a track under the title")
    length = min(shot.frames, title.GetDuration(False))
    if length < needed:
        raise IntroBubbleError(
            f'The title "{title_name}" lasts {length} frames. The Intro needs {needed}.'
        )
    placed = pool.AppendToTimeline(
        [
            {
                "mediaPoolItem": media,
                "startFrame": 0,
                "endFrame": length,
                "mediaType": 1,
                "trackIndex": 1,
                "recordFrame": 0,
            }
        ]
    )
    if not isinstance(placed, (list, tuple)) or len(placed) != 1:
        raise IntroBubbleError("Resolve could not place the Intro animation")
    _tool(title, "PhotoLoader").SetInput("Clip", str(shot.picture))
    for tool, name, value in controls(shot.values):
        _tool(title, tool).SetInput(
            name, dict(enumerate(value, 1)) if isinstance(value, tuple) else value
        )
    # What Resolve reports back is the proof, not what each call returned.
    if problem := bubble_problem(timeline, media.GetMediaId(), shot, needed):
        raise IntroBubbleError(f"Resolve did not keep the Intro bubble ({problem})")
    return timeline


def bubble_problem(
    timeline: Any, media_id: str, shot: BubbleShot, needed: int
) -> str | None:
    """Name the first thing that differs from the saved Intro, or None."""
    if abs(float(timeline.GetSetting("timelineFrameRate")) - float(shot.rate)) > 0.001:
        return "intro-frame-rate"
    if timeline.GetTrackCount("video") != 2:
        return "intro-layers"
    under, over = (timeline.GetItemListInTrack("video", track) for track in (1, 2))
    if len(under) != 1 or len(over) != 1:
        return "intro-layers"
    animation, title = under[0], over[0]
    source = animation.GetMediaPoolItem()
    if (
        source is None
        or source.GetMediaId() != media_id
        or animation.GetStart(False) != 0
        or animation.GetDuration(False) < needed
        or animation.GetSourceStartFrame() != 0
    ):
        return "intro-animation"
    if (
        title.GetName() != shot.values["title"]
        or title.GetStart(False) != 0
        or title.GetDuration(False) < needed
    ):
        return "intro-title"
    clip = _tool(title, "PhotoLoader").GetInput("Clip")
    if not isinstance(clip, str) or Path(clip).resolve() != shot.picture.resolve():
        return "intro-picture"
    for tool, name, value in controls(shot.values):
        if not _same(_tool(title, tool).GetInput(name), value):
            return "intro-picture-place"
    return None
