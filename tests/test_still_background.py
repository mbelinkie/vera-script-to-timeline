"""Synthetic pixel proof of the versioned solid contain recipe."""

from copy import deepcopy
from io import BytesIO
from pathlib import Path
from typing import Any, cast

import pytest
from PIL import Image, ImageChops, ImageStat
from vera_timeline_agent.generated.contracts.compiler_dependencies_v2_schema import (
    PreparedBlurredCopyStillBackgroundV1,
    PreparedSolidStillBackgroundV1,
    PreparedStillBackgroundV1,
)
from vera_timeline_agent.media_preparation import MediaPreparationError
from vera_timeline_agent.narration.models import identity_hash
from vera_timeline_agent.prep_media_inputs import (
    _blurred_contain,
    _normalize_still,
    _solid_contain,
    _still_preparation_key,
)
from vera_timeline_agent.v2_package import V2PackageError, _validate_still_preparation


def test_solid_identity_includes_color_and_canvas() -> None:
    base = {
        "stillInterpretation": "one_solid_contain_png_frame_held_at_timeline_rate/v1"
    }
    background: PreparedStillBackgroundV1 = {
        "mode": "solid",
        "color": "#336699",
        "width": 64,
        "height": 36,
    }
    inputs: dict[str, Any] = dict(base)
    key = _still_preparation_key(inputs, reuse_original=False, background=background)
    assert key == identity_hash(inputs)
    for change in ({"color": "#000000"}, {"width": 65}, {"height": 37}):
        changed = cast(PreparedStillBackgroundV1, {**background, **change})
        assert (
            _still_preparation_key(dict(base), reuse_original=False, background=changed)
            != key
        )
    assert inputs["stillBackground"] == background
    legacy = {"stillInterpretation": "one_png_frame_held_at_timeline_rate/v1"}
    assert _still_preparation_key(
        legacy, reuse_original=True, background=None
    ) == identity_hash(legacy)
    assert set(legacy) == {"stillInterpretation"}


def test_solid_receipt_refuses_mismatched_evidence_color() -> None:
    version = "one_solid_contain_png_frame_held_at_timeline_rate/v1"
    background = {"mode": "solid", "color": "#336699", "width": 64, "height": 36}
    rate = {"numerator": 25, "denominator": 1}
    source = {
        "kind": "image",
        "demuxer": "image2pipe",
        "codec": "png",
        "width": 32,
        "height": 24,
        "frames": 1,
    }
    delivered = {**source, "width": 64, "height": 36}
    inputs = {
        "stillInterpretation": version,
        "normalizerVersion": "test",
        "stillBackground": background,
        "authorizationReference": "synthetic",
    }
    binding = {
        "mode": "derived_cfr",
        "stillBackground": background,
        "authorizationReference": "synthetic",
        "targetRate": rate,
        "originalSource": {"probeHash": "probe"},
        "verification": {
            "deliveredHash": "delivered",
            "decodedFrameCount": 1,
            "decodedFrameRate": rate,
            "videoTimeBase": {"numerator": 1, "denominator": 25},
        },
    }
    evidence = {
        "version": version,
        "orientation": 1,
        "sourceProbeHash": "probe",
        "stillBackground": background,
        "strictPng": {
            "sourceHash": "delivered",
            "width": 64,
            "height": 36,
            "decodedFrameCount": 1,
        },
    }
    record: dict[str, Any] = {
        "inputs": inputs,
        "stillEvidence": evidence,
        "commands": [
            [
                "Pillow",
                "test",
                "EXIF transpose",
                "RGB to sRGB if profiled",
                "RGB PNG",
                "solid contain LANCZOS centered/v1",
                "#336699",
                "64",
                "36",
            ]
        ],
    }
    key = identity_hash(inputs)
    _validate_still_preparation(key, record, binding, source, delivered)
    damaged = deepcopy(record)
    damaged["stillEvidence"]["stillBackground"] = {**background, "color": "#ffffff"}
    with pytest.raises(V2PackageError, match="invalid solid still receipt"):
        _validate_still_preparation(key, damaged, binding, source, delivered)


def test_portrait_solid_contain_pixels(tmp_path: Path) -> None:
    image = Image.new("RGB", (900, 1600), (200, 30, 10))
    raw = BytesIO()
    image.save(raw, format="PNG")
    path = tmp_path / "picture.png"
    _normalize_still(
        raw.getvalue(),
        path,
        {
            "mode": "solid",
            "color": "#336699",
            "width": 1920,
            "height": 1080,
        },
    )
    with Image.open(path) as result:
        assert result.mode == "RGB"
        assert result.size == (1920, 1080)
        for point in ((0, 0), (1919, 0), (0, 1079), (1919, 1079)):
            assert result.getpixel(point) == (51, 102, 153)
        # 900*1080/1600 rounds to 608; the entire source is centered.
        assert result.getpixel((655, 540)) == (51, 102, 153)
        assert result.getpixel((656, 0)) == (200, 30, 10)
        assert result.getpixel((1263, 1079)) == (200, 30, 10)
        assert result.getpixel((1264, 540)) == (51, 102, 153)


def test_solid_contain_odd_padding_and_no_resize() -> None:
    image = Image.new("RGB", (2, 3), "red")
    result = _solid_contain(
        image,
        {
            "mode": "solid",
            "color": "#000000",
            "width": 5,
            "height": 3,
        },
    )
    assert [result.getpixel((x, 0)) for x in range(5)] == [
        (0, 0, 0),
        (255, 0, 0),
        (255, 0, 0),
        (0, 0, 0),
        (0, 0, 0),
    ]


@pytest.mark.parametrize(
    "change",
    [
        {"color": "#ABCDEF"},
        {"width": 0},
        {"height": True},
        {"width": 8192, "height": 8192},
        {"mode": "black"},
        {"extra": 1},
    ],
)
def test_solid_canvas_rejects_invalid_inputs(change: dict[str, object]) -> None:
    background = cast(
        PreparedSolidStillBackgroundV1,
        {
            "mode": "solid",
            "color": "#336699",
            "width": 5,
            "height": 3,
            **change,
        },
    )
    with pytest.raises(MediaPreparationError, match="invalid solid canvas"):
        _solid_contain(Image.new("RGB", (2, 3)), background)


def test_solid_canvas_applies_exif_before_fit(tmp_path: Path) -> None:
    image = Image.new("RGB", (6, 2), "red")
    image.paste((0, 255, 0), (0, 0, 3, 2))
    exif = Image.Exif()
    exif[274] = 6
    raw = BytesIO()
    image.save(raw, format="PNG", exif=exif)
    path = tmp_path / "oriented.png"
    _normalize_still(
        raw.getvalue(),
        path,
        {"mode": "solid", "color": "#336699", "width": 8, "height": 6},
    )
    with Image.open(path) as result:
        assert result.size == (8, 6)
        assert result.getpixel((2, 0)) == (51, 102, 153)
        assert result.getpixel((3, 0)) == (0, 255, 0)
        assert result.getpixel((4, 5)) == (255, 0, 0)
        assert result.getpixel((5, 5)) == (51, 102, 153)
        assert not result.getexif()


def _blur(
    width: int = 1920, height: int = 1080
) -> PreparedBlurredCopyStillBackgroundV1:
    return {"mode": "blurred_copy", "width": width, "height": height}


def _photo(width: int, height: int) -> Image.Image:
    """A detailed synthetic picture: gradients plus hard-edged stripes."""
    across = Image.linear_gradient("L").rotate(90).resize((width, height))
    down = Image.linear_gradient("L").resize((width, height))
    stripes = across.point([255 if value // 8 % 2 else 60 for value in range(256)])
    return Image.merge("RGB", (across, down, stripes))


def _outside(result: Image.Image, sharp: tuple[int, int]) -> Image.Image:
    """Mask of the canvas around the centered sharp picture."""
    mask = Image.new("L", result.size, 255)
    left = (result.width - sharp[0]) // 2
    top = (result.height - sharp[1]) // 2
    mask.paste(0, (left, top, left + sharp[0], top + sharp[1]))
    return mask


@pytest.mark.parametrize(
    ("source", "sharp"),
    [
        ((900, 1600), (608, 1080)),  # portrait
        ((8000, 40), (1920, 10)),  # very wide
        ((40, 8000), (5, 1080)),  # very tall
        ((8192, 1), (1920, 1)),
        ((1, 8192), (1, 1080)),
        ((1920, 1079), (1920, 1079)),  # one line short
        ((640, 360), (640, 360)),  # frame-shaped but small
        ((32, 24), (32, 24)),
        ((1, 1), (1, 1)),
    ],
)
def test_blurred_copy_covers_frame_without_enlarging(
    source: tuple[int, int], sharp: tuple[int, int]
) -> None:
    # A flat bright picture shows any black corner, dark rim or bright rim: all
    # of the background must be exactly the darkened color.
    flat = _blurred_contain(Image.new("RGB", source, (200, 150, 100)), _blur())
    assert flat.size == (1920, 1080)
    assert ImageStat.Stat(flat, _outside(flat, sharp)).extrema == [
        (120, 120),
        (90, 90),
        (60, 60),
    ]
    picture = _photo(*source)
    result = _blurred_contain(picture, _blur())
    left, top = (1920 - sharp[0]) // 2, (1080 - sharp[1]) // 2
    shown = result.crop((left, top, left + sharp[0], top + sharp[1]))
    expected = (
        picture if sharp == source else picture.resize(sharp, Image.Resampling.LANCZOS)
    )
    assert shown.tobytes() == expected.tobytes()


@pytest.mark.parametrize("source", [(1920, 1080), (3840, 2160)])
def test_blurred_copy_leaves_a_full_frame_picture_alone(
    source: tuple[int, int],
) -> None:
    picture = _photo(*source)
    result = _blurred_contain(picture, _blur())
    expected = picture.resize((1920, 1080), Image.Resampling.LANCZOS)
    assert result.tobytes() == expected.tobytes()


def test_blurred_copy_has_no_rim_and_no_detail() -> None:
    # White border around a black picture: a blur that repeats or drops edge
    # pixels would leave a bright or dark line at the frame's own edge.
    picture = Image.new("RGB", (900, 1600), "white")
    picture.paste((0, 0, 0), (4, 4, 896, 1596))
    result = _blurred_contain(picture, _blur()).crop((0, 0, 656, 1080))
    assert max(high for _, high in ImageStat.Stat(result).extrema) <= 8
    # Neighbouring background pixels never step visibly.
    detailed = _blurred_contain(_photo(900, 1600), _blur()).crop((0, 0, 656, 1080))
    step = ImageChops.difference(
        detailed.crop((0, 0, 655, 1080)), detailed.crop((1, 0, 656, 1080))
    )
    assert max(high for _, high in ImageStat.Stat(step).extrema) <= 3


def test_blurred_copy_is_repeatable_and_keyed_apart(tmp_path: Path) -> None:
    raw = BytesIO()
    _photo(300, 500).save(raw, format="PNG")
    outputs = []
    for name in ("one.png", "two.png"):
        _normalize_still(raw.getvalue(), tmp_path / name, _blur(640, 360))
        outputs.append((tmp_path / name).read_bytes())
    assert outputs[0] == outputs[1]
    backgrounds: list[PreparedStillBackgroundV1 | None] = [
        None,
        _blur(640, 360),
        _blur(1280, 720),
        {"mode": "solid", "color": "#000000", "width": 640, "height": 360},
    ]
    keys = {
        _still_preparation_key({}, reuse_original=False, background=item)
        for item in backgrounds
    }
    assert len(keys) == 4


@pytest.mark.parametrize(
    "change", [{"color": "#336699"}, {"width": 0}, {"height": True}, {"extra": 1}]
)
def test_blurred_canvas_rejects_invalid_inputs(change: dict[str, object]) -> None:
    background = cast(PreparedBlurredCopyStillBackgroundV1, {**_blur(5, 3), **change})
    with pytest.raises(MediaPreparationError, match="invalid blurred canvas"):
        _blurred_contain(Image.new("RGB", (2, 3)), background)


@pytest.mark.parametrize("mode", [["blurred_copy"], {}, None, "other"])
def test_background_mode_of_the_wrong_type_is_refused(mode: object) -> None:
    background = cast(
        PreparedBlurredCopyStillBackgroundV1, {**_blur(5, 3), "mode": mode}
    )
    with pytest.raises(MediaPreparationError, match="invalid solid canvas"):
        _blurred_contain(Image.new("RGB", (2, 3)), background)
