"""Translate an authored presenter crop into Resolve Fit inspector properties."""

from collections.abc import Mapping
from math import isfinite
from typing import cast


def valid_crop(crop: object) -> bool:
    if not isinstance(crop, Mapping) or set(crop) != {
        "framing",
        "zoomPercent",
        "centerX",
        "centerY",
    }:
        return False
    zoom = crop["zoomPercent"]
    return (
        crop["framing"] in ("wide", "tight")
        and isinstance(zoom, (int, float))
        and not isinstance(zoom, bool)
        and 100 <= zoom <= 300
        and zoom % 1 == 0
        and all(
            isinstance(value, (int, float))
            and not isinstance(value, bool)
            and 0 <= value <= 1
            for value in (crop["centerX"], crop["centerY"])
        )
    )


def crop_transform(
    crop: Mapping[str, object],
    still_w: int,
    still_h: int,
    timeline_w: int,
    timeline_h: int,
) -> dict[str, float]:
    """Fit, then place the selected still point at the timeline centre.

    Pan/Tilt are timeline pixels, with positive Tilt moving the picture up;
    this convention requires native Studio confirmation.
    """
    if not valid_crop(crop):
        raise ValueError("invalid presenter crop")
    if any(
        type(value) is not int or value <= 0
        for value in (still_w, still_h, timeline_w, timeline_h)
    ):
        raise ValueError("invalid presenter crop dimensions")
    z = cast(float, crop["zoomPercent"]) / 100
    center_x = cast(float, crop["centerX"])
    center_y = cast(float, crop["centerY"])
    fit = min(timeline_w / still_w, timeline_h / still_h)
    zoom = z * (timeline_w / still_w) / fit
    result = {
        "ZoomX": zoom,
        "ZoomY": zoom,
        "Pan": (0.5 - center_x) * timeline_w * z,
        "Tilt": (center_y - 0.5) * timeline_w * z * still_h / still_w,
    }
    if not all(isfinite(value) for value in result.values()):
        raise ValueError("nonfinite presenter crop transform")
    return result
