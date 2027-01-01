"""Resolve-only picture copies driven by the owning graphic's Fusion timing."""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from fractions import Fraction
from itertools import pairwise
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from .native_image_motion import (
    native_endpoint_from_focus,
    quote_background_motion_format,
)
from .resolve_studio_versions import STUDIO_21_2_1
from .studio_spike import _still_source_frame_duration


class GraphicBackgroundError(ValueError):
    """The graphic background cannot be delivered or verified exactly."""


@dataclass(frozen=True)
class Segment:
    graphic: Mapping[str, Any]
    picture: Mapping[str, Any]
    start: int
    end: int
    group_start: int
    group_end: int


@dataclass(frozen=True)
class Placement:
    lane: int
    segments: tuple[Segment, ...]


def enabled_graphics(view: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    return sorted(
        (
            event
            for event in view["events"]
            if (event.get("v2Event") or {}).get("backgroundEffect", {}).get("enabled")
        ),
        key=lambda event: event["recordRange"]["startFrame"],
    )


def overlays_clear_of_graphics(view: Mapping[str, Any]) -> bool:
    """Ordinary muted overlays may play outside the measured blur intervals."""
    ranges = [_bounds(graphic) for graphic in enabled_graphics(view)]
    return all(
        not any(_overlap(_bounds(event), graphic_range) for graphic_range in ranges)
        for event in view["events"]
        if event["kind"] == "overlay_visual"
    )


def supports(
    timeline: Mapping[str, Any], identity: tuple[object, object], route: str | None
) -> bool:
    rate = timeline["frameRate"]
    clock = rate["numerator"], rate["denominator"]
    size = timeline["width"], timeline["height"]
    return (
        identity == STUDIO_21_2_1
        and route == "Local"
        and (
            (
                size == (1920, 1080)
                and clock in {(24, 1), (24000, 1001), (25, 1), (30, 1)}
            )
            or quote_background_motion_format(*size, clock)
        )
    )


def select(
    view: Mapping[str, Any],
    identity: tuple[object, object],
    route: str | None,
    *,
    accept_segments: Callable[[Sequence[Segment]], bool] | None = None,
) -> tuple[Placement | None, int]:
    graphics = enabled_graphics(view)
    if not graphics:
        return None, 0
    if not supports(view["timeline"], identity, route):
        return None, len(graphics)
    try:
        placement = plan(view, accept_segments=accept_segments)
    except GraphicBackgroundError:
        return None, len(graphics)
    delivered = (
        {segment.graphic["id"] for segment in placement.segments}
        if placement
        else set()
    )
    return placement, len(graphics) - len(delivered)


def plan(
    view: Mapping[str, Any],
    *,
    accept_segments: Callable[[Sequence[Segment]], bool] | None = None,
) -> Placement | None:
    graphics = enabled_graphics(view)
    if not graphics:
        return None

    lanes = {
        track["id"]: track["index"]
        for track in view["tracks"]
        if track["kind"] == "video"
    }
    graphic_lane = min(lanes[event["trackId"]] for event in graphics)
    lane = graphic_lane - 1
    if lane < 1:
        return None
    pictures = [
        event
        for event in view["events"]
        if lanes.get(event["trackId"], graphic_lane) < graphic_lane
    ]
    reserved = [picture for picture in pictures if lanes[picture["trackId"]] == lane]
    eligible = []
    for graphic in graphics:
        start, end = _bounds(graphic)
        if (
            lanes[graphic["trackId"]] != graphic_lane
            or any(_overlap((start, end), _bounds(other)) for other in reserved)
            or any(
                other is not graphic and _overlap((start, end), _bounds(other))
                for other in graphics
            )
        ):
            continue
        segments = _picture_segments(graphic, pictures, lanes)
        if any(not _uses_timeline_clock(segment.picture, view) for segment in segments):
            continue
        if segments and (accept_segments is None or accept_segments(segments)):
            eligible.append((graphic, segments))

    groups: list[list[Segment]] = []
    for graphic, segments in eligible:
        start, _ = _bounds(graphic)
        if not groups or start != _bounds(groups[-1][-1].graphic)[1]:
            groups.append([])
        groups[-1].extend(segments)
    if not groups:
        return None
    return Placement(
        lane,
        tuple(
            replace(
                segment,
                group_start=_bounds(group[0].graphic)[0],
                group_end=_bounds(group[-1].graphic)[1],
            )
            for group in groups
            for segment in group
        ),
    )


def direct_music_background_filter(
    view: Mapping[str, Any],
    transitions: Sequence[Mapping[str, Any]],
    bookend_rows: set[str],
) -> Callable[[Sequence[Segment]], bool]:
    """Admit a full quote over one untreated video, clear of native effects."""
    video_sources = {
        source["id"] for source in view["sources"] if source["kind"] == "video"
    }
    transition_ranges = [(plan["startFrame"], plan["endFrame"]) for plan in transitions]

    def accepts(segments: Sequence[Segment]) -> bool:
        if len(segments) != 1:
            return False
        (segment,) = segments
        interval = _bounds(segment.graphic)
        provenance = segment.picture["v2Event"]["provenance"]
        return (
            (segment.start, segment.end) == interval
            and segment.picture["kind"] == "primary_visual"
            and segment.picture["sourceId"] in video_sources
            and not segment.picture.get("pictureTreatment")
            and provenance.get("sequenceId") is not None
            and provenance["blockId"] not in bookend_rows
            and not any(_overlap(interval, effect) for effect in transition_ranges)
        )

    return accepts


def _uses_timeline_clock(picture: Mapping[str, Any], view: Mapping[str, Any]) -> bool:
    mapping = picture.get("v2Event", {}).get("sourceTimeMapping")
    # A raw mixed-rate copy can repeat the same processed frame across two
    # timeline frames. Prep's conformed deliverable has the timeline clock.
    return mapping is None or _rate(mapping["deliveredRate"]) == _rate(
        view["timeline"]["frameRate"]
    )


def _picture_segments(
    graphic: Mapping[str, Any],
    pictures: Sequence[Mapping[str, Any]],
    lanes: Mapping[str, int],
) -> list[Segment]:
    start, end = _bounds(graphic)
    boundaries = {start, end}
    for picture in pictures:
        boundaries.update(frame for frame in _bounds(picture) if start < frame < end)
    cuts = sorted(boundaries)
    segments: list[Segment] = []
    for first, last in pairwise(cuts):
        active = [
            picture
            for picture in pictures
            if _bounds(picture)[0] <= first < _bounds(picture)[1]
        ]
        if active:
            picture = max(active, key=lambda event: lanes[event["trackId"]])
            previous = segments[-1] if segments else None
            if previous and previous.picture is picture and previous.end == first:
                segments[-1] = replace(previous, end=last)
            else:
                segments.append(Segment(graphic, picture, first, last, start, end))
    return segments


def _rate(rate: Mapping[str, int]) -> Fraction:
    return Fraction(rate["numerator"], rate["denominator"])


def is_copy(item: Any) -> bool:
    """Recognize a VERA copy by its comp, wherever an editor moved or trimmed it."""
    if item.GetType() == "transition" or item.GetFusionCompCount() != 1:
        return False
    comp = item.GetFusionCompByIndex(1)
    return comp is not None and comp.FindTool("VERABackgroundDarken") is not None


def observed_plan(view: Mapping[str, Any], timeline: Any) -> Placement | None:
    """Find delivered groups by copy comps; verify every segment and link."""
    try:
        placement = plan(view)
    except GraphicBackgroundError:
        return None
    if placement is None or timeline.GetTrackCount("video") < placement.lane:
        return None
    candidate_starts = {segment.start for segment in placement.segments}
    starts = set()
    for item in timeline.GetItemListInTrack("video", placement.lane):
        start = item.GetStart(False)
        if start in candidate_starts and is_copy(item):
            starts.add(start)
    delivered = {
        segment.graphic["id"]
        for segment in placement.segments
        if segment.start in starts
    }
    segments = tuple(
        segment for segment in placement.segments if segment.graphic["id"] in delivered
    )
    return replace(placement, segments=segments) if segments else None


def _bounds(event: Mapping[str, Any]) -> tuple[int, int]:
    record = event["recordRange"]
    return record["startFrame"], record["startFrame"] + record["durationFrames"]


def _overlap(a: tuple[int, int], b: tuple[int, int]) -> bool:
    return a[0] < b[1] and b[0] < a[1]


def source_trim(
    segment: Segment, source_start: int, source_rate: Fraction, timeline_rate: Fraction
) -> tuple[int, int]:
    """At equal rates the duplicate keeps exactly the original source clock."""
    start, _ = _bounds(segment.picture)
    ratio = source_rate / timeline_rate
    first = (segment.start - start) * ratio
    last = (segment.end - start) * ratio
    if first.denominator != 1 or last.denominator != 1:
        raise GraphicBackgroundError(
            "Graphic background crosses a partial source frame"
        )
    return source_start + int(first), source_start + int(last)


def envelope(segment: Segment) -> str:
    """Both sides of an internal cut continue the same EV24 panel envelope."""
    intro = segment.start - segment.group_start
    outro = segment.group_end - segment.end
    return (
        f"min(1-(1-min(1,max(0,(time-comp.RenderStart+{intro}-2)/12)))^3,"
        f"1-(1-min(1,max(0,(comp.RenderEnd-time+{outro})/9)))^3)"
    )


def zoom_inputs(segment: Segment, render_start: int) -> tuple[str, str] | None:
    picture = segment.picture.get("pictureTreatment") or {}
    motion = picture.get("imageMotion") or {}
    if motion.get("mode") != "native_dynamic_zoom":
        return None
    start, end = _bounds(segment.picture)
    first_center, first_scale = native_endpoint_from_focus(motion["start"])
    last_center, last_scale = native_endpoint_from_focus(motion["end"])
    # Comp time is source-relative. Freeze the build-time clock origin so a
    # linked start trim changes the envelope but never restarts picture motion.
    # Studio interpolates across the full native clip duration. Its final
    # displayed frame is one frame before the end of that interval.
    clock = (
        f"min(1,max(0,(time-({render_start})+{segment.start - start})/{end - start}))"
    )

    def interpolate(first: float, last: float) -> str:
        return f"({first:.12g}+({last - first:.12g})*{clock})"

    x, y = (interpolate(a, b) for a, b in zip(first_center, last_center, strict=True))
    return (
        f"1/{interpolate(first_scale, last_scale)}",
        f"Point(0.5-{x}*VERABackgroundZoom.Size,0.5-{y}*VERABackgroundZoom.Size)",
    )


def composition(seed: str, segment: Segment, render_start: int) -> str:
    """Keep Resolve's own MediaIn binding and insert the picture processing."""
    effect = segment.graphic["v2Event"]["backgroundEffect"]
    amount = envelope(segment)
    # Fusion scales Blur's HD units with the output resolution. Converting to
    # UHD pixels here as well doubled the normalized radius in rendered frames.
    blur = effect["blur"] * 1080
    darken = effect["darken"]
    source = "MediaIn1"
    nodes = ""
    zoom = zoom_inputs(segment, render_start)
    if zoom is not None:
        size, center = zoom
        nodes = f"""VERABackgroundZoom = Transform {{ Inputs = {{
            Input = Input {{ SourceOp = "MediaIn1", Source = "Output" }},
            Size = Input {{ Expression = "{size}" }},
            Center = Input {{ Expression = "{center}" }},
        }} }},
        """
        source = "VERABackgroundZoom"
    nodes += f"""VERABackgroundBlur = Blur {{ Inputs = {{
            Input = Input {{ SourceOp = "{source}", Source = "Output" }},
            Filter = Input {{ Value = FuID {{ "Gaussian" }} }},
            XBlurSize = Input {{ Expression = "{blur:.12g}*{amount}" }},
        }} }},
        VERABackgroundDarken = BrightnessContrast {{ Inputs = {{
            Input = Input {{ SourceOp = "VERABackgroundBlur", Source = "Output" }},
            Gain = Input {{ Expression = "1-{darken:.12g}*{amount}" }},
        }} }},
        """
    # Resolve serializes its timeline MediaOut as a Saver in exported seeds.
    pattern = r'(MediaOut1\s*=\s*(?:Saver|MediaOut)\s*\{.*?SourceOp\s*=\s*")MediaIn1(")'
    result, changed = re.subn(
        pattern,
        lambda match: nodes + match[1] + "VERABackgroundDarken" + match[2],
        seed,
        count=1,
        flags=re.DOTALL,
    )
    if changed != 1:
        raise GraphicBackgroundError(
            "Resolve exported an unrecognized MediaIn connection"
        )
    return result


def _item(view: Mapping[str, Any], timeline: Any, event: Mapping[str, Any]) -> Any:
    track = next(track for track in view["tracks"] if track["id"] == event["trackId"])
    start, end = _bounds(event)
    matches = [
        item
        for item in timeline.GetItemListInTrack("video", track["index"])
        if item.GetStart(False) == start
        and item.GetDuration(False) == end - start
        and item.GetType() != "transition"
    ]
    if len(matches) != 1:
        raise GraphicBackgroundError(
            "Graphic background has no unique picture or graphic"
        )
    return matches[0]


def _copy_trim(
    segment: Segment, picture: Any, view: Mapping[str, Any]
) -> tuple[int, int, bool]:
    source = next(
        source
        for source in view["sources"]
        if source["id"] == segment.picture["sourceId"]
    )
    rate = view["timeline"]["frameRate"]
    media = picture.GetMediaPoolItem()
    if source["kind"] == "still":
        fps = media.GetClipProperty("FPS")
        offset = segment.start - _bounds(segment.picture)[0]
        first = _still_source_frame_duration(offset, fps, rate) if offset else 0
        duration = _still_source_frame_duration(segment.end - segment.start, fps, rate)
        return first, first + duration, True
    source_rate = Fraction(str(media.GetClipProperty("FPS")))
    if source_rate == Fraction("23.976"):
        source_rate = Fraction(24000, 1001)
    elif source_rate == Fraction("29.97"):
        source_rate = Fraction(30000, 1001)
    timeline_rate = _rate(rate)
    if source_rate != timeline_rate:
        raise GraphicBackgroundError(
            "Resolve imported the background video at a different frame rate"
        )
    start, end = source_trim(
        segment,
        picture.GetSourceStartFrame(),
        source_rate,
        timeline_rate,
    )
    return start, end, False


def place(
    placement: Placement,
    view: Mapping[str, Any],
    timeline: Any,
    pool: Any,
    scratch: Path,
    guard: Callable[[], None],
) -> None:
    lane = placement.lane
    if timeline.GetTrackCount("video") < lane:
        raise GraphicBackgroundError("Graphic background track is missing")
    occupied = [
        (item.GetStart(False), item.GetEnd(False))
        for item in timeline.GetItemListInTrack("video", lane)
    ]
    if any(
        _overlap((segment.start, segment.end), item)
        for segment in placement.segments
        for item in occupied
    ):
        raise GraphicBackgroundError("Graphic background range is occupied")
    groups: dict[str, list[Any]] = {}
    with TemporaryDirectory(dir=scratch, prefix="graphic-background-") as temporary:
        directory = Path(temporary)
        for segment in placement.segments:
            guard()
            picture = _item(view, timeline, segment.picture)
            media = picture.GetMediaPoolItem()
            start, end, still = _copy_trim(segment, picture, view)
            if still and not media.SetMarkInOut(start, end, "video"):
                raise GraphicBackgroundError(
                    "Resolve rejected the background still range"
                )
            try:
                items = pool.AppendToTimeline(
                    [
                        {
                            "mediaPoolItem": media,
                            "mediaType": 1,
                            "trackIndex": lane,
                            "startFrame": start,
                            "endFrame": end,
                            "recordFrame": segment.start,
                        }
                    ]
                )
            finally:
                if still and not media.ClearMarkInOut("video"):
                    raise GraphicBackgroundError(
                        "Resolve did not clear the background still range"
                    )
            if not items or len(items) != 1:
                raise GraphicBackgroundError(
                    "Resolve did not place one background copy"
                )
            item = items[0]
            if (
                item.GetStart(False) != segment.start
                or item.GetDuration(False) != segment.end - segment.start
            ):
                raise GraphicBackgroundError(
                    "Resolve changed the background copy's duration or position"
                )
            properties = picture.GetProperties()
            keys = (
                "Scaling",
                "TransformEnabled",
                "Pan",
                "Tilt",
                "ZoomX",
                "ZoomY",
                "RotationAngle",
                "AnchorPointX",
                "AnchorPointY",
                "FlipX",
                "FlipY",
            )
            if not item.SetProperties(
                {key: properties[key] for key in keys if key in properties}
            ):
                raise GraphicBackgroundError(
                    "Resolve rejected the copied picture framing"
                )
            seed = item.AddFusionComp()
            seed_path = directory / "seed.comp"
            if seed is None or not item.ExportFusionComp(str(seed_path), 1):
                raise GraphicBackgroundError(
                    "Resolve did not export the background source binding"
                )
            render_start = int(seed.GetAttrs("COMPN_RenderStart"))
            seed_path.write_text(
                composition(
                    seed_path.read_text(),
                    segment,
                    render_start,
                )
            )
            # Import replaces the active seed comp on an ordinary timeline clip.
            imported = item.ImportFusionComp(str(seed_path))
            if (
                imported is None
                or item.GetFusionCompCount() != 1
                or imported.FindTool("VERABackgroundDarken") is None
            ):
                raise GraphicBackgroundError(
                    "Resolve rejected the graphic background comp"
                )
            graphic_id = segment.graphic["id"]
            if graphic_id not in groups:
                groups[graphic_id] = [_item(view, timeline, segment.graphic)]
            groups[graphic_id].append(item)
        for items in groups.values():
            guard()
            if timeline.SetClipsLinked(items, True) is not True:
                raise GraphicBackgroundError(
                    "Resolve did not link the graphic to its background"
                )


def verify(placement: Placement, view: Mapping[str, Any], timeline: Any) -> set[str]:
    """Authenticate the derived copies before filtering authored event readback."""
    by_start: dict[int, list[Any]] = {}
    for item in timeline.GetItemListInTrack("video", placement.lane):
        by_start.setdefault(item.GetStart(False), []).append(item)
    copies: set[str] = set()
    groups: dict[str, list[Any]] = {}
    for segment in placement.segments:
        matches = by_start.get(segment.start, [])
        if len(matches) != 1:
            raise GraphicBackgroundError("Graphic background inventory differs")
        (item,) = matches
        picture = _item(view, timeline, segment.picture)
        media = item.GetMediaPoolItem()
        start, _, still = _copy_trim(segment, picture, view)
        if (
            item.GetDuration(False) != segment.end - segment.start
            or media is None
            or media.GetMediaId() != picture.GetMediaPoolItem().GetMediaId()
            or (not still and item.GetSourceStartFrame() != start)
            or not is_copy(item)
        ):
            raise GraphicBackgroundError(
                "Graphic background source, range or comp differs"
            )
        graphic_id = segment.graphic["id"]
        if graphic_id not in groups:
            groups[graphic_id] = [_item(view, timeline, segment.graphic)]
        groups[graphic_id].append(item)
        copies.add(item.GetUniqueId())
    for items in groups.values():
        uids = {item.GetUniqueId() for item in items}
        for item in items:
            # Some Resolve link readbacks include the queried item itself.
            linked = {other.GetUniqueId() for other in item.GetLinkedItems() or ()}
            if linked - {item.GetUniqueId()} != uids - {item.GetUniqueId()}:
                raise GraphicBackgroundError("Graphic background links differ")
    return copies
