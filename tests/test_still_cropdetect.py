from __future__ import annotations

import numpy as np
import pytest
from numpy.typing import NDArray
from vera_timeline_agent.cropdetect import (
    BAR_GUARD_PX,
    INFORMATIVE_LUMA_DELTA,
    MAX_BAR_LUMA_DELTA,
    MIN_BAR_SIZE_PX,
    CropRect,
)
from vera_timeline_agent.still_cropdetect import (
    StillCropAssessment,
    detect_still_crop,
)

LETTERBOX = CropRect(0, 8, 160, 86)


def _still(
    rect: CropRect = LETTERBOX,
    *,
    size: tuple[int, int] = (160, 100),
    bar: int = 0,
    picture: int = 128,
) -> NDArray[np.uint8]:
    width, height = size
    pixels = np.full((height, width), bar, dtype=np.uint8)
    pixels[rect.y : rect.bottom, rect.x : rect.right] = picture
    return pixels


@pytest.mark.parametrize(
    ("rect", "black", "color_range", "rgb"),
    [
        (CropRect(0, 8, 160, 84), 0, "pc", False),
        (LETTERBOX, 16, "tv", False),
        (CropRect(10, 0, 140, 100), 16, "tv", True),
        (CropRect(6, 0, 140, 100), 0, "pc", True),
        (CropRect(0, 9, 160, 84), 0, "pc", False),
    ],
    ids=[
        "symmetric-letterbox",
        "asymmetric-letterbox",
        "symmetric-pillarbox",
        "asymmetric-pillarbox",
        "odd-edge-offset",
    ],
)
def test_detects_exact_still_bounds(
    rect: CropRect, black: int, color_range: str, rgb: bool
) -> None:
    pixels = _still(rect, bar=black + MAX_BAR_LUMA_DELTA)
    pixels[rect.y : rect.bottom, rect.x : rect.right : 2] = 168
    if rgb:
        pixels = np.repeat(pixels[..., None], 3, axis=2)
        pixels[rect.y : rect.bottom, rect.x : rect.right, 0] = 35
    before = pixels.copy()
    pixels.setflags(write=False)

    result = detect_still_crop(pixels, color_range)

    assert result == StillCropAssessment(rect, None)
    assert detect_still_crop(pixels, color_range) == result
    np.testing.assert_array_equal(pixels, before)


@pytest.mark.parametrize("channels", [2, 4])
def test_refuses_even_opaque_alpha(channels: int) -> None:
    pixels = np.repeat(_still()[..., None], channels, axis=2)
    pixels[..., -1] = 255

    assert detect_still_crop(pixels, "pc") == StillCropAssessment(None, "alpha_channel")


def test_refuses_a_bright_image_without_bars() -> None:
    pixels = np.full((100, 160), 128, dtype=np.uint8)
    pixels[:, ::2] = 168

    assert detect_still_crop(pixels, "pc") == StillCropAssessment(
        None, "no_bars_detected"
    )


@pytest.mark.parametrize("bar", [0, 16])
def test_refuses_noisy_or_over_limit_bars(bar: int) -> None:
    if bar == 0:
        pixels = _still()
        pixels[: LETTERBOX.y, ::2] = 4  # Standard deviation 2, with legal luma.
    else:
        pixels = _still(bar=bar + MAX_BAR_LUMA_DELTA + 1)

    result = detect_still_crop(pixels, "tv" if bar else "pc")

    assert result == StillCropAssessment(None, "not_flat_black")


def test_refuses_a_colored_border_with_near_black_luma() -> None:
    pixels = np.repeat(_still()[..., None], 3, axis=2)
    pixels[: LETTERBOX.y, :, 2] = 110  # Rec. 709 luma rounds to 8.

    assert detect_still_crop(pixels, "pc") == StillCropAssessment(
        None, "not_flat_black"
    )


@pytest.mark.parametrize(
    ("rect", "size"),
    [
        (CropRect(0, MIN_BAR_SIZE_PX - 1, 160, 91), (160, 100)),
        (CropRect(0, MIN_BAR_SIZE_PX, 160, 486), (160, 500)),
    ],
    ids=["pixel-minimum", "relative-minimum"],
)
def test_refuses_thin_bars(rect: CropRect, size: tuple[int, int]) -> None:
    assert detect_still_crop(_still(rect, size=size), "pc") == StillCropAssessment(
        None, "bars_too_thin"
    )


def test_refuses_windowboxing() -> None:
    pixels = _still(CropRect(10, 8, 140, 86))

    assert detect_still_crop(pixels, "pc") == StillCropAssessment(None, "windowboxed")


def test_refuses_one_sided_padding() -> None:
    pixels = _still(CropRect(0, 8, 160, 92))

    assert detect_still_crop(pixels, "pc") == StillCropAssessment(
        None, "invalid_geometry"
    )


@pytest.mark.parametrize(
    "rect", [LETTERBOX, CropRect(10, 0, 140, 100)], ids=["letterbox", "pillarbox"]
)
def test_accepts_picture_at_the_informative_luma_threshold(rect: CropRect) -> None:
    pixels = _still(rect, picture=INFORMATIVE_LUMA_DELTA)

    assert detect_still_crop(pixels, "pc") == StillCropAssessment(rect, None)


@pytest.mark.parametrize("transpose", [False, True], ids=["letterbox", "pillarbox"])
def test_detects_bars_when_half_the_picture_is_dim(transpose: bool) -> None:
    rect = CropRect(0, 8, 160, 84)
    pixels = _still(rect)
    pixels[rect.y : rect.bottom, :80] = 28
    if transpose:
        pixels = pixels.T
        rect = CropRect(rect.y, rect.x, rect.height, rect.width)

    assert detect_still_crop(pixels, "pc") == StillCropAssessment(rect, None)


@pytest.mark.parametrize("gradient", [False, True], ids=["dark", "near-black-gradient"])
def test_refuses_dark_active_picture(gradient: bool) -> None:
    pixels = _still(picture=INFORMATIVE_LUMA_DELTA - 1)
    if gradient:
        pixels[LETTERBOX.y : LETTERBOX.bottom] = np.linspace(
            0, INFORMATIVE_LUMA_DELTA, LETTERBOX.width, dtype=np.uint8
        )

    assert detect_still_crop(pixels, "pc") == StillCropAssessment(None, "too_dark")


@pytest.mark.parametrize("depth", [1, BAR_GUARD_PX])
def test_refuses_picture_content_in_bar_guard(depth: int) -> None:
    pixels = _still()
    pixels[LETTERBOX.y - depth : LETTERBOX.y, 30:34] = 128

    assert detect_still_crop(pixels, "pc") == StillCropAssessment(
        None, "edge_content_in_guard"
    )


def test_refuses_picture_content_in_pillarbox_guard() -> None:
    rect = CropRect(10, 0, 140, 100)
    pixels = _still(rect)
    pixels[30:34, rect.right] = 128

    assert detect_still_crop(pixels, "pc") == StillCropAssessment(
        None, "edge_content_in_guard"
    )


@pytest.mark.parametrize("transpose", [False, True], ids=["letterbox", "pillarbox"])
@pytest.mark.parametrize("trailing", [False, True], ids=["leading", "trailing"])
@pytest.mark.parametrize("depth", [1, 4], ids=["touching", "separated"])
@pytest.mark.parametrize("width", [29, 30, 40], ids=["below", "at", "above-threshold"])
def test_refuses_partial_line_intrusions(
    transpose: bool, trailing: bool, depth: int, width: int
) -> None:
    rect = CropRect(0, 8, 160, 84)
    pixels = _still(rect)
    # At 128 luma, 30 of 160 pixels reach the line-mean threshold of 24.
    row = rect.bottom + depth - 1 if trailing else rect.y - depth
    pixels[row, :width] = 128
    if transpose:
        pixels = pixels.T

    if width >= 30:
        reason = "mixed_picture_boundary"
    else:
        reason = "edge_content_in_guard" if depth == 1 else "not_flat_black"
    assert detect_still_crop(pixels, "pc") == StillCropAssessment(None, reason)


@pytest.mark.parametrize(
    "rect",
    [CropRect(0, 16, 160, 68), CropRect(0, 8, 160, 70), CropRect(0, 55, 160, 36)],
    ids=["symmetric", "asymmetric", "off-center"],
)
def test_refuses_excessive_zoom_with_any_bar_symmetry(rect: CropRect) -> None:
    assert detect_still_crop(_still(rect), "pc") == StillCropAssessment(
        None, "zoom_exceeds_limit"
    )


def test_accepts_exact_zoom_limit() -> None:
    rect = CropRect(0, 4, 160, 100)

    assert detect_still_crop(_still(rect, size=(160, 140)), "pc") == (
        StillCropAssessment(rect, None)
    )


@pytest.mark.parametrize("value", [0, 16, 128], ids=["black", "dark", "bright"])
def test_never_returns_bounds_for_flat_images(value: int) -> None:
    pixels = np.full((32, 32, 3), value, dtype=np.uint8)
    result = detect_still_crop(pixels, "pc")

    assert result.active_rect is None
    assert result.refusal_reason


def test_refuses_empty_image_and_unsupported_encoding() -> None:
    assert detect_still_crop(np.empty((0, 160), dtype=np.uint8), "pc") == (
        StillCropAssessment(None, "unsupported_image")
    )
    assert detect_still_crop(_still(), "unknown") == StillCropAssessment(
        None, "unsupported_color_range"
    )
