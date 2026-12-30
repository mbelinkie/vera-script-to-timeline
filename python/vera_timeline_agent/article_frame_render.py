"""Rasterize one trusted, recorded-clock article sample onto an output canvas.

This renderer consumes the original pinned capture, not a legacy normalized
still or a freshly fetched page. It produces PNG bytes, not a delivery receipt.
"""

from __future__ import annotations

import hashlib
import math
from io import BytesIO
from typing import Any

from PIL import Image, ImageDraw, ImageFilter

from .build_jobs import BuildJobError
from .native_image_motion import MAX_STILL_PIXELS, MAX_STILL_PNG_BYTES


class ArticleFrameRenderer:
    def __init__(
        self, raw: bytes, plan: dict[str, Any], output: tuple[int, int]
    ) -> None:
        width, height = output
        if (
            width <= 0
            or height <= 0
            or width * 9 != height * 16
            or width * height > MAX_STILL_PIXELS
        ):
            raise BuildJobError("article output must be a bounded 16:9 canvas")
        if (
            len(raw) > MAX_STILL_PNG_BYTES
            or "sha256:" + hashlib.sha256(raw).hexdigest()
            != plan["pin"]["rasterDigest"]
        ):
            raise BuildJobError("article raster differs from its frozen capture")
        size = plan["raster"]
        try:
            with Image.open(BytesIO(raw), formats=["PNG"]) as picture:
                if (
                    picture.size != (size["width"], size["height"])
                    or picture.width * picture.height > MAX_STILL_PIXELS
                ):
                    raise BuildJobError("article raster dimensions differ from its pin")
                rgba = picture.convert("RGBA")
                page = Image.new("RGBA", rgba.size, "white")
                page.alpha_composite(rgba)
                self.page = page.convert("RGB")
        except (OSError, ValueError, Image.DecompressionBombError) as error:
            raise BuildJobError("article raster could not be decoded") from error
        self.output = output

    def render(self, sample: dict[str, Any]) -> bytes:
        """Use evaluator geometry exactly once, including relative box strengths."""
        width, height = self.output
        crop = sample["crop"]
        x, y, crop_width = crop["x"], crop["y"], crop["width"]
        dim = sample["dimOpacity"]
        feather = sample["featherPageUnits"]
        if (
            not all(math.isfinite(v) for v in (x, y, crop_width, dim, feather))
            or crop_width < 160
            or not 0 <= dim <= 1
            or not 0 <= feather <= 40
            or len(sample["boxes"]) > 2000
        ):
            raise BuildJobError("invalid article frame geometry")
        logical_to_raster = self.page.width / 1280
        units_per_pixel = crop_width / width
        factor = logical_to_raster * units_per_pixel
        visible = self.page.transform(
            self.output,
            Image.Transform.AFFINE,
            (factor, 0, x * logical_to_raster, 0, factor, y * logical_to_raster),
            resample=Image.Resampling.BICUBIC,
            fillcolor=(255, 255, 255),
        )
        if dim:
            sigma = feather / units_per_pixel
            pad = math.ceil(4 * sigma)
            mask_size = (width + 2 * pad, height + 2 * pad)
            if mask_size[0] * mask_size[1] > MAX_STILL_PIXELS:
                raise BuildJobError("article highlight mask exceeds the raster budget")
            bright = Image.new("L", mask_size, 0)
            draw = ImageDraw.Draw(bright)
            # Draw weaker boxes first. Overlaps preserve the strongest box,
            # rather than adding opacity multiple times. Pad before blur so
            # highlights just outside the shot can feather onto its edge.
            for box in sorted(sample["boxes"], key=lambda b: b["strength"]):
                bx, by, bw, bh, strength = (
                    box[key] for key in ("x", "y", "width", "height", "strength")
                )
                if (
                    not all(math.isfinite(v) for v in (bx, by, bw, bh, strength))
                    or bw <= 0
                    or bh <= 0
                    or not 0 <= strength <= 1
                ):
                    raise BuildJobError("invalid article highlight sample")
                left = max(0, math.floor((bx - x) / units_per_pixel) + pad)
                top = max(0, math.floor((by - y) / units_per_pixel) + pad)
                right = min(
                    mask_size[0], math.ceil((bx + bw - x) / units_per_pixel) + pad
                )
                bottom = min(
                    mask_size[1], math.ceil((by + bh - y) / units_per_pixel) + pad
                )
                if left < right and top < bottom:
                    draw.rectangle(
                        (left, top, right - 1, bottom - 1), fill=round(strength * 255)
                    )
            if sigma:
                bright = bright.filter(ImageFilter.GaussianBlur(sigma))
            bright = bright.crop((pad, pad, pad + width, pad + height))
            dimmed = visible.point(
                [round(level * (1 - dim)) for level in range(256)] * 3
            )
            visible = Image.composite(visible, dimmed, bright)
        buffer = BytesIO()
        visible.save(buffer, format="PNG")
        return buffer.getvalue()
