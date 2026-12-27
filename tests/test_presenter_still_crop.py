from typing import Any

import pytest
from vera_timeline_agent.presenter_still_crop import crop_transform


@pytest.mark.parametrize(
    ("crop", "dimensions", "expected"),
    [
        (
            {"framing": "wide", "zoomPercent": 100, "centerX": 0.5, "centerY": 0.5},
            (1920, 1080, 1920, 1080),
            (1, 1, 0, 0),
        ),
        (
            {"framing": "tight", "zoomPercent": 240, "centerX": 0.48, "centerY": 0.27},
            (1920, 1080, 1920, 1080),
            (2.4, 2.4, 92.16, -596.16),
        ),
        (
            {"framing": "tight", "zoomPercent": 150, "centerX": 0.25, "centerY": 0.75},
            (900, 1600, 1920, 1080),
            (128 / 27, 128 / 27, 720, 1280),
        ),
    ],
)
def test_presenter_crop_geometry(
    crop: dict[str, Any],
    dimensions: tuple[int, int, int, int],
    expected: tuple[float, ...],
) -> None:
    result = crop_transform(crop, *dimensions)
    assert result == pytest.approx(
        dict(zip(("ZoomX", "ZoomY", "Pan", "Tilt"), expected, strict=True))
    )


@pytest.mark.parametrize(
    "patch",
    [
        {"zoomPercent": 99},
        {"zoomPercent": 301},
        {"zoomPercent": 100.5},
        {"zoomPercent": True},
        {"centerX": float("nan")},
        {"centerY": 1.01},
        {"framing": "unknown"},
        {"extra": 0},
    ],
)
def test_presenter_crop_rejects_bad_values(patch: dict[str, Any]) -> None:
    crop = {
        "framing": "wide",
        "zoomPercent": 100,
        "centerX": 0.5,
        "centerY": 0.5,
        **patch,
    }
    with pytest.raises(ValueError, match="invalid presenter crop"):
        crop_transform(crop, 1920, 1080, 1920, 1080)


def test_presenter_crop_rejects_zero_dimensions() -> None:
    crop = {"framing": "wide", "zoomPercent": 100, "centerX": 0.5, "centerY": 0.5}
    with pytest.raises(ValueError, match="dimensions"):
        crop_transform(crop, 0, 1080, 1920, 1080)
