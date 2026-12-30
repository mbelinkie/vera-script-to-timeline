"""Pixel-level synthetic article composite regressions (no native delivery)."""

import hashlib
from io import BytesIO
from typing import Any

import pytest
from PIL import Image
from vera_timeline_agent.article_frame_render import ArticleFrameRenderer
from vera_timeline_agent.build_jobs import BuildJobError


def _fixture() -> tuple[bytes, dict[str, Any]]:
    page = Image.new("RGB", (128, 192), (200, 200, 200))
    page.paste((100, 100, 100), (0, 72, 128, 192))
    buffer = BytesIO()
    page.save(buffer, format="PNG")
    raw = buffer.getvalue()
    plan = {
        "pin": {"rasterDigest": "sha256:" + hashlib.sha256(raw).hexdigest()},
        "raster": {"width": 128, "height": 192},
    }
    return raw, plan


def _sample(**changes: Any) -> dict[str, Any]:
    return {
        "recordFrame": 10,
        "crop": {"x": 0, "y": 0, "width": 1280},
        "dimOpacity": 0,
        "featherPageUnits": 0,
        "boxes": [],
        **changes,
    }


def test_exact_capture_crop_white_margin_and_camera_motion() -> None:
    raw, plan = _fixture()
    renderer = ArticleFrameRenderer(raw, plan, (128, 72))
    wide = Image.open(
        BytesIO(renderer.render(_sample(crop={"x": -320, "y": 0, "width": 1280})))
    )
    top = Image.open(BytesIO(renderer.render(_sample())))
    lower = Image.open(
        BytesIO(renderer.render(_sample(crop={"x": 0, "y": 720, "width": 1280})))
    )
    assert wide.size == (128, 72)
    assert wide.getpixel((10, 10)) == (255, 255, 255)
    assert top.getpixel((64, 30)) == (200, 200, 200)
    assert lower.getpixel((64, 30)) == (100, 100, 100)


def test_highlight_strength_overlap_fade_and_feather() -> None:
    raw, plan = _fixture()
    renderer = ArticleFrameRenderer(raw, plan, (128, 72))
    boxes = [
        {"x": 200, "y": 200, "width": 400, "height": 300, "strength": 0.5},
        {"x": 400, "y": 200, "width": 400, "height": 300, "strength": 1},
    ]
    result = Image.open(BytesIO(renderer.render(_sample(dimOpacity=0.5, boxes=boxes))))
    assert result.getpixel((10, 30)) == (100, 100, 100)
    assert result.getpixel((30, 30)) == (150, 150, 150)
    assert result.getpixel((50, 30)) == (200, 200, 200)
    faded = Image.open(BytesIO(renderer.render(_sample(dimOpacity=0.25, boxes=boxes))))
    assert faded.getpixel((10, 30)) == (150, 150, 150)
    soft = Image.open(
        BytesIO(
            renderer.render(_sample(dimOpacity=0.5, featherPageUnits=40, boxes=boxes))
        )
    )
    pixel = soft.getpixel((19, 30))
    assert isinstance(pixel, tuple)
    assert 100 < pixel[0] < 150


def test_stale_bytes_dimensions_or_unbounded_output_refused() -> None:
    raw, plan = _fixture()
    with pytest.raises(BuildJobError, match="frozen capture"):
        ArticleFrameRenderer(raw + b"changed", plan, (128, 72))
    with pytest.raises(BuildJobError, match="dimensions"):
        ArticleFrameRenderer(
            raw, {**plan, "raster": {"width": 128, "height": 193}}, (128, 72)
        )
    with pytest.raises(BuildJobError, match="bounded"):
        ArticleFrameRenderer(raw, plan, (16000, 9000))
