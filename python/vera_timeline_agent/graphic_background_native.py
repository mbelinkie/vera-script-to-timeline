"""Resolve-only picture copies driven by the owning graphic's Fusion timing."""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from .native_image_motion import native_endpoint_from_focus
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


def plan(view: Mapping[str, Any]) -> Placement | None:
    events = view["events"]
    graphics = sorted(
        (
            event
            for event in events
            if (event.get("v2Event") or {}).get("backgroundEffect", {}).get("enabled")
        ),
        key=lambda event: event["recordRange"]["startFrame"],
    )
    if not graphics:
        return None

    lanes = {
        track["id"]: track["index"]
        for track in view["tracks"]
        if track["kind"] == "video"
    }
    graphic_lane = min(lanes[event["trackId"]] for event in graphics)
    pictures = [
        event
        for event in events
        if lanes.get(event["trackId"], graphic_lane) < graphic_lane
    ]
    lane = graphic_lane - 1
    reserved = [picture for picture in pictures if lanes[picture["trackId"]] == lane]
    if any(
        _overlap(_bounds(picture), _bounds(graphic))
        for picture in reserved
        for graphic in graphics
    ):
        raise GraphicBackgroundError("No free video track directly below the graphic")

    groups: list[list[Mapping[str, Any]]] = []
    group_end = 0
    for graphic in graphics:
        start, end = _bounds(graphic)
        if not groups or start > group_end:
            groups.append([])
        elif start < group_end:
            raise GraphicBackgroundError(
                "Background graphics overlap on the graphics track"
            )
        groups[-1].append(graphic)
        group_end = end

    segments = []
    for group in groups:
        group_start = _bounds(group[0])[0]
        group_end = _bounds(group[-1])[1]
        for graphic in group:
            start, end = _bounds(graphic)
            boundaries = {start, end}
            for picture in pictures:
                boundaries.update(
                    frame for frame in _bounds(picture) if start < frame < end
                )
            cuts = sorted(boundaries)
            for first, last in zip(cuts, cuts[1:]):
                active = [
                    picture
                    for picture in pictures
                    if _bounds(picture)[0] <= first < _bounds(picture)[1]
                ]
                if active:
                    picture = max(active, key=lambda event: lanes[event["trackId"]])
                    previous = segments[-1] if segments else None
                    if (
                        previous
                        and previous.graphic is graphic
                        and previous.picture is picture
                        and previous.end == first
                    ):
                        segments[-1] = replace(previous, end=last)
                    else:
                        segments.append(
                            Segment(
                                graphic, picture, first, last, group_start, group_end
                            )
                        )
    return Placement(lane, tuple(segments))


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


def composition(seed: str, segment: Segment, render_start: int, height: int) -> str:
    """Keep Resolve's own MediaIn binding and insert the picture processing."""
    effect = segment.graphic["v2Event"]["backgroundEffect"]
    amount = envelope(segment)
    blur = effect["blur"] * height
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
    start, end = source_trim(
        segment,
        picture.GetSourceStartFrame(),
        source_rate,
        Fraction(rate["numerator"], rate["denominator"]),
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
                    view["timeline"]["height"],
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
        comp = item.GetFusionCompByIndex(1) if item.GetFusionCompCount() == 1 else None
        if (
            item.GetDuration(False) != segment.end - segment.start
            or media is None
            or media.GetMediaId() != picture.GetMediaPoolItem().GetMediaId()
            or (not still and item.GetSourceStartFrame() != start)
            or comp is None
            or comp.FindTool("VERABackgroundDarken") is None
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
