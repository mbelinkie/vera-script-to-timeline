from fractions import Fraction

import pytest

from vera_timeline_agent.graphic_background_native import (
    GraphicBackgroundError,
    composition,
    envelope,
    plan,
    source_trim,
    zoom_inputs,
)
from vera_timeline_agent.native_image_motion import DEFAULT_IMAGE_MOTION
from vera_timeline_agent.v2_package import V2PackageError, _compiler_hash


def test_background_amounts_can_be_hashed_in_authored_and_compiled_events():
    enabled = {"backgroundEffect": {"enabled": True, "blur": 1e-7, "darken": 0.4}}
    assert _compiler_hash(enabled) == (
        "sha256:5c52033b67141edfbba19448fd3179341f0cfa45e3dce9516639128d6ca6a175"
    )
    with pytest.raises(V2PackageError, match="schema-supported safe integer"):
        _compiler_hash({"blur": 0.015})


def event(name, track, start, end, *, graphic=False):
    value = {
        "id": name,
        "trackId": track,
        "recordRange": {"startFrame": start, "durationFrames": end - start},
    }
    if graphic:
        value["v2Event"] = {
            "backgroundEffect": {"enabled": True, "blur": 0.015, "darken": 0.4}
        }
    return value


def view(*events):
    return {
        "tracks": [
            {"id": name, "kind": "video", "index": index}
            for name, index in [("picture", 1), ("overlay", 2), ("graphic", 4)]
        ],
        "events": events,
    }


def test_picture_cut_and_touching_boxes_share_outer_animation():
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


def test_highest_picture_wins_and_gap_restarts_envelope():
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
    with pytest.raises(GraphicBackgroundError, match="free video track"):
        plan(blocked)
    blocked["events"] = (base, first, event("other", "other", 99, 120))
    assert plan(blocked) is not None


def test_a_cut_under_a_visible_overlay_does_not_split_its_copy():
    before = event("article", "picture", 0, 100)
    after = event("video", "picture", 100, 200)
    overlay = event("overlay", "overlay", 75, 125)
    quote = event("quote", "graphic", 80, 120, graphic=True)
    placement = plan(view(before, after, overlay, quote))
    assert placement is not None
    assert [(s.picture["id"], s.start, s.end) for s in placement.segments] == [
        ("overlay", 80, 120),
    ]


def test_comp_keeps_source_binding_and_separates_zoom_from_trimmed_envelope():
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
    result = composition(seed, segment, 3, 1080)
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
        composition("Composition {}", segment, 3, 1080)
