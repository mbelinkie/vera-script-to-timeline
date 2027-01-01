from __future__ import annotations

from collections.abc import Mapping
from fractions import Fraction
from typing import Any

import pytest
from vera_timeline_agent.graphic_background_native import (
    GraphicBackgroundError,
    composition,
    envelope,
    is_copy,
    observed_plan,
    plan,
    select,
    source_trim,
    supports,
    verify,
    zoom_inputs,
)
from vera_timeline_agent.native_image_motion import DEFAULT_IMAGE_MOTION
from vera_timeline_agent.v2_package import V2PackageError, _compiler_hash


def test_background_amounts_can_be_hashed_in_authored_and_compiled_events() -> None:
    enabled = {"backgroundEffect": {"enabled": True, "blur": 1e-7, "darken": 0.4}}
    assert _compiler_hash(enabled) == (
        "sha256:5c52033b67141edfbba19448fd3179341f0cfa45e3dce9516639128d6ca6a175"
    )
    with pytest.raises(V2PackageError, match="schema-supported safe integer"):
        _compiler_hash({"blur": 0.015})


def event(
    name: str, track: str, start: int, end: int, *, graphic: bool = False
) -> dict[str, Any]:
    value: dict[str, Any] = {
        "id": name,
        "trackId": track,
        "recordRange": {"startFrame": start, "durationFrames": end - start},
    }
    if graphic:
        value["v2Event"] = {
            "backgroundEffect": {"enabled": True, "blur": 0.015, "darken": 0.4}
        }
    return value


def view(*events: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "tracks": [
            {"id": name, "kind": "video", "index": index}
            for name, index in [("picture", 1), ("overlay", 2), ("graphic", 4)]
        ],
        "events": events,
    }


def test_picture_cut_and_touching_boxes_share_outer_animation() -> None:
    picture = event("article", "picture", 0, 100)
    video = event("clip", "picture", 100, 200)
    first = event("quote-a", "graphic", 50, 104, graphic=True)
    second = event("quote-b", "graphic", 104, 145, graphic=True)
    placement = plan(view(second, first, video, picture))
    assert placement is not None
    assert placement.lane == 3
    assert [
        (s.picture["id"], s.graphic["id"], s.start, s.end, s.group_start, s.group_end)
        for s in placement.segments
    ] == [
        ("article", "quote-a", 50, 100, 50, 145),
        ("clip", "quote-a", 100, 104, 50, 145),
        ("clip", "quote-b", 104, 145, 50, 145),
    ]
    _, split, touching = placement.segments
    assert "time-comp.RenderStart+50-2" in envelope(split)
    assert "comp.RenderEnd-time+41" in envelope(split)
    assert "time-comp.RenderStart+54-2" in envelope(touching)
    assert source_trim(touching, 12, Fraction(24), Fraction(24)) == (16, 57)


def test_highest_picture_wins_and_gap_restarts_envelope() -> None:
    base = event("article", "picture", 0, 200)
    overlay = event("clip", "overlay", 80, 100)
    first = event("quote-a", "graphic", 50, 99, graphic=True)
    second = event("quote-b", "graphic", 100, 150, graphic=True)
    placement = plan(view(base, overlay, first, second))
    assert placement is not None
    assert [
        (s.picture["id"], s.start, s.end, s.group_start) for s in placement.segments
    ] == [
        ("article", 50, 80, 50),
        ("clip", 80, 99, 50),
        ("article", 100, 150, 100),
    ]
    assert plan(view(base, overlay)) is None
    blocked = view(base, first)
    blocked["tracks"].append({"id": "other", "kind": "video", "index": 3})
    blocked["events"] += (event("other", "other", 50, 100),)
    assert plan(blocked) is None
    blocked["events"] = (base, first, event("other", "other", 99, 120))
    assert plan(blocked) is not None


def test_a_cut_under_a_visible_overlay_does_not_split_its_copy() -> None:
    before = event("article", "picture", 0, 100)
    after = event("video", "picture", 100, 200)
    overlay = event("overlay", "overlay", 75, 125)
    quote = event("quote", "graphic", 80, 120, graphic=True)
    placement = plan(view(before, after, overlay, quote))
    assert placement is not None
    assert [(s.picture["id"], s.start, s.end) for s in placement.segments] == [
        ("overlay", 80, 120),
    ]


def test_comp_keeps_source_binding_and_separates_zoom_from_trimmed_envelope() -> None:
    picture = event("article", "picture", 10, 210)
    picture["pictureTreatment"] = {"imageMotion": DEFAULT_IMAGE_MOTION}
    quote = event("quote", "graphic", 60, 85, graphic=True)
    placement = plan(view(picture, quote))
    assert placement is not None
    (segment,) = placement.segments
    seed = """Composition { Tools = {
        MediaIn1 = Loader { CustomData = { Binding = "original" } },
        MediaOut1 = Saver { Inputs = {
            Input = Input { SourceOp = "MediaIn1", Source = "Output" }
        } },
    } }"""
    result = composition(seed, segment, 3)
    assert 'Binding = "original"' in result
    assert 'SourceOp = "VERABackgroundDarken"' in result
    assert 'XBlurSize = Input { Expression = "16.2*' in result
    assert 'Gain = Input { Expression = "1-0.4*' in result
    zoom = zoom_inputs(segment, 3)
    assert zoom is not None
    assert "(time-(3)+50)/200" in zoom[0]
    assert "RenderStart" not in result.split("VERABackgroundBlur =", 1)[0]
    assert "comp.RenderStart" in result.split("VERABackgroundBlur =", 1)[1]
    with pytest.raises(GraphicBackgroundError, match="unrecognized MediaIn"):
        composition("Composition {}", segment, 3)


@pytest.mark.parametrize(
    ("rate", "size"),
    [
        ((24, 1), (1920, 1080)),
        ((24000, 1001), (1920, 1080)),
        ((25, 1), (1920, 1080)),
        ((30000, 1001), (1920, 1080)),
        ((30, 1), (1920, 1080)),
        ((24000, 1001), (3840, 2160)),
    ],
)
def test_measured_formats(rate: tuple[int, int], size: tuple[int, int]) -> None:
    numerator, denominator = rate
    width, height = size
    timeline = dict(
        width=width,
        height=height,
        frameRate=dict(numerator=numerator, denominator=denominator),
    )
    assert supports(timeline, ("21.2.1", "7"), "Local")
    assert not supports(timeline, ("21.2.0", "6"), "Local")


def test_only_deliverable_boxes_are_counted_as_placed() -> None:
    base = event("clip", "picture", 0, 80)
    mixed_rate = event("mixed clip", "picture", 80, 200)
    mixed_rate["v2Event"] = {
        "sourceTimeMapping": {"deliveredRate": {"numerator": 30, "denominator": 1}}
    }
    good = event("good", "graphic", 52, 80, graphic=True)
    fractional = event("partial frame", "graphic", 81, 96, graphic=True)
    aligned_mixed = event("aligned but mixed", "graphic", 96, 100, graphic=True)
    occupied = event("occupied lane", "graphic", 100, 132, graphic=True)
    overlap_a = event("overlap a", "graphic", 140, 160, graphic=True)
    overlap_b = event("overlap b", "graphic", 152, 172, graphic=True)
    blocked = view(
        base,
        mixed_rate,
        good,
        fractional,
        aligned_mixed,
        occupied,
        overlap_a,
        overlap_b,
        event("other", "reserved", 115, 116),
    )
    blocked["tracks"].append({"id": "reserved", "kind": "video", "index": 3})
    blocked["timeline"] = dict(
        width=1920, height=1080, frameRate={"numerator": 24, "denominator": 1}
    )

    placement, skipped = select(blocked, ("21.2.1", "7"), "Local")
    assert skipped == 5
    assert placement is not None
    (segment,) = placement.segments
    assert segment.graphic is good
    assert source_trim(segment, 2, Fraction(30), Fraction(24)) == (67, 102)
    assert select(blocked, ("21.2.0", "6"), "Local") == (None, 6)


class NativeClip:
    """The Resolve clip reads that identify and verify a background copy."""

    def __init__(
        self, uid: str, start: int, end: int, media: str, *, source: int = 0
    ) -> None:
        self.uid, self.start, self.end, self.media = uid, start, end, media
        self.source = source
        self.tools: set[str] = set()
        self.links: list[NativeClip] = []

    def GetUniqueId(self) -> str:
        return self.uid

    def GetType(self) -> str:
        return "clip"

    def GetStart(self, _subframe: bool) -> int:
        return self.start

    def GetDuration(self, _subframe: bool) -> int:
        return self.end - self.start

    def GetSourceStartFrame(self) -> int:
        return self.source

    def GetMediaPoolItem(self) -> NativeClip:
        return self

    def GetMediaId(self) -> str:
        return self.media

    def GetClipProperty(self, name: str) -> str:
        assert name == "FPS"
        return "24"

    def GetFusionCompCount(self) -> int:
        return 1 if self.tools else 0

    def GetFusionCompByIndex(self, _index: int) -> NativeClip:
        return self

    def FindTool(self, name: str) -> str | None:
        return name if name in self.tools else None

    def GetLinkedItems(self) -> list[NativeClip]:
        return self.links


class NativeTimeline:
    def __init__(self, lanes: dict[int, list[NativeClip]]) -> None:
        self.lanes = lanes

    def GetTrackCount(self, _kind: str) -> int:
        return 4

    def GetItemListInTrack(self, _kind: str, index: int) -> list[NativeClip]:
        return self.lanes.get(index, [])


def delivered() -> tuple[dict[str, Any], NativeTimeline, NativeClip, NativeClip]:
    picture = {**event("clip", "picture", 0, 100), "sourceId": "video"}
    authored = view(picture, event("quote", "graphic", 30, 70, graphic=True))
    authored["sources"] = [{"id": "video", "kind": "video"}]
    authored["timeline"] = {"frameRate": {"numerator": 24, "denominator": 1}}
    quote = NativeClip("quote", 30, 70, "title")
    copy = NativeClip("copy", 30, 70, "video", source=42)
    copy.tools = {"VERABackgroundDarken"}
    quote.links, copy.links = [copy], [quote]
    lanes = {1: [NativeClip("clip", 0, 100, "video", source=12)], 3: [copy], 4: [quote]}
    return authored, NativeTimeline(lanes), quote, copy


def test_readback_identifies_the_linked_copy() -> None:
    authored, timeline, quote, copy = delivered()
    assert is_copy(copy)
    assert not is_copy(quote)
    placement = observed_plan(authored, timeline)
    assert placement is not None
    assert verify(placement, authored, timeline) == {"copy"}
    copy.tools = {"SomeoneElsesEffect"}
    assert not is_copy(copy)
    assert observed_plan(authored, timeline) is None


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ("missing", "inventory differs"),
        ("duplicate", "inventory differs"),
        ("trimmed", "source, range or comp differs"),
        ("other media", "source, range or comp differs"),
        ("other source frame", "source, range or comp differs"),
        ("no effect", "source, range or comp differs"),
        ("unlinked", "links differ"),
    ],
)
def test_verification_refuses_a_changed_copy(change: str, message: str) -> None:
    authored, timeline, quote, copy = delivered()
    placement = observed_plan(authored, timeline)
    assert placement is not None
    if change == "missing":
        timeline.lanes[3] = []
    elif change == "duplicate":
        timeline.lanes[3] = [copy, copy]
    elif change == "trimmed":
        copy.end -= 1
    elif change == "other media":
        copy.media = "another video"
    elif change == "other source frame":
        copy.source += 1
    elif change == "no effect":
        copy.tools = set()
    else:
        quote.links = copy.links = []
    with pytest.raises(GraphicBackgroundError, match=message):
        verify(placement, authored, timeline)
