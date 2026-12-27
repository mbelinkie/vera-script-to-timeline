"""Conservatively assess encoded bars in one decoded still image."""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray

from .cropdetect import (
    BAR_GUARD_PX,
    INFORMATIVE_LUMA_DELTA,
    MAX_BAR_LUMA_DELTA,
    MAX_BAR_STDDEV,
    MAX_ZOOM,
    MIN_BAR_SIZE_PX,
    MIN_BAR_SIZE_RATIO,
    CropRect,
    _black_level,
    crop_to_fill_transform,
)


@dataclass(frozen=True)
class StillCropAssessment:
    """Measured active bounds or a reason to keep the whole image."""

    active_rect: CropRect | None = None
    refusal_reason: str | None = None


def detect_still_crop(
    image: NDArray[np.uint8], color_range: str
) -> StillCropAssessment:
    """Assess a grayscale or RGB array with sample levels in the given range."""
    if color_range not in {"tv", "pc"}:
        return StillCropAssessment(refusal_reason="unsupported_color_range")
    if image.dtype != np.uint8 or image.ndim not in (2, 3) or not image.size:
        return StillCropAssessment(refusal_reason="unsupported_image")
    channels = image.shape[2] if image.ndim == 3 else 1
    if channels in (2, 4):
        return StillCropAssessment(refusal_reason="alpha_channel")
    if channels not in (1, 3):
        return StillCropAssessment(refusal_reason="unsupported_image")

    if channels == 3:
        # Rec. 709 luma in the supplied sample range.
        weights = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
        luma = np.rint(image @ weights).astype(np.uint8)
    else:
        luma = image.reshape(image.shape[:2])

    height, width = luma.shape
    black = _black_level(color_range)
    picture_threshold = black + INFORMATIVE_LUMA_DELTA
    # Use line means for the candidate, then inspect every pixel in the bars.
    # A small intrusion into a bar should be visible to the guard check.
    rows = np.flatnonzero(np.mean(luma, axis=1) >= picture_threshold)
    columns = np.flatnonzero(np.mean(luma, axis=0) >= picture_threshold)
    # Bars can pull dim picture lines below the threshold even when brighter
    # lines pass. Use the initial spans so either orientation is treated alike.
    initial_rows = rows
    if columns.size and (columns[0] > 0 or columns[-1] < width - 1):
        rows = np.flatnonzero(
            np.mean(luma[:, columns[0] : columns[-1] + 1], axis=1) >= picture_threshold
        )
    if initial_rows.size and (initial_rows[0] > 0 or initial_rows[-1] < height - 1):
        columns = np.flatnonzero(
            np.mean(luma[initial_rows[0] : initial_rows[-1] + 1], axis=0)
            >= picture_threshold
        )
    if not rows.size or not columns.size:
        return StillCropAssessment(refusal_reason="too_dark")

    top, bottom = int(rows[0]), int(rows[-1]) + 1
    left, right = int(columns[0]), int(columns[-1]) + 1
    if np.mean(luma[top:bottom, left:right]) < picture_threshold:
        return StillCropAssessment(refusal_reason="too_dark")

    horizontal = (top, height - bottom)
    vertical = (left, width - right)
    if any(horizontal) and any(vertical):
        reason = "windowboxed" if all(horizontal + vertical) else "invalid_geometry"
        return StillCropAssessment(refusal_reason=reason)
    if any(horizontal):
        first_bar, last_bar = horizontal
        pixels = image
        dimension = height
    elif any(vertical):
        first_bar, last_bar = vertical
        luma = luma.T
        pixels = image.swapaxes(0, 1)
        dimension = width
    else:
        return StillCropAssessment(refusal_reason="no_bars_detected")

    if not (first_bar and last_bar):
        return StillCropAssessment(refusal_reason="invalid_geometry")
    minimum_bar = max(MIN_BAR_SIZE_PX, math.ceil(dimension * MIN_BAR_SIZE_RATIO))
    if min(first_bar, last_bar) < minimum_bar:
        return StillCropAssessment(refusal_reason="bars_too_thin")

    bars = (
        (luma[:first_bar], pixels[:first_bar]),
        (luma[-last_bar:][::-1], pixels[-last_bar:][::-1]),
    )
    bar_limit = black + MAX_BAR_LUMA_DELTA
    for bar_luma, bar_pixels in bars:
        if not _flat_black(
            bar_luma[:-BAR_GUARD_PX], bar_pixels[:-BAR_GUARD_PX], bar_limit
        ):
            return StillCropAssessment(refusal_reason="not_flat_black")
    for bar_luma, bar_pixels in bars:
        if not _flat_black(
            bar_luma[-BAR_GUARD_PX:], bar_pixels[-BAR_GUARD_PX:], bar_limit
        ):
            return StillCropAssessment(refusal_reason="edge_content_in_guard")
        if not _flat_black(bar_luma, bar_pixels, bar_limit):
            return StillCropAssessment(refusal_reason="not_flat_black")

    # A partial intrusion can pass the line-mean threshold and move the
    # candidate edge, putting the intrusion beyond the bar and guard checks.
    # Require the first picture line beside each bar to be above bar luma
    # across its full length.
    picture_edges = luma[[first_bar, dimension - last_bar - 1]]
    if np.any(picture_edges <= bar_limit):
        return StillCropAssessment(refusal_reason="mixed_picture_boundary")

    rect = CropRect(left, top, right - left, bottom - top)
    size = (width, height)
    if crop_to_fill_transform(size, size, rect).zoom > MAX_ZOOM:
        return StillCropAssessment(refusal_reason="zoom_exceeds_limit")
    return StillCropAssessment(active_rect=rect)


def _flat_black(luma: NDArray[np.uint8], pixels: NDArray[np.uint8], limit: int) -> bool:
    # A dark luma value can hide a visibly colored RGB border.
    return int(np.max(pixels)) <= limit and float(np.std(luma)) <= MAX_BAR_STDDEV
