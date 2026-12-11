"""Synthetic pixel proof of the versioned solid contain recipe."""

from io import BytesIO
from pathlib import Path
from typing import cast

import pytest
from PIL import Image
from vera_timeline_agent.generated.contracts.compiler_dependencies_v2_schema import (
    PreparedStillBackgroundV1,
)
from vera_timeline_agent.media_preparation import MediaPreparationError
from vera_timeline_agent.prep_media_inputs import _normalize_still, _solid_contain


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
        PreparedStillBackgroundV1,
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
