"""How a v2 package carries a clip that plays inside its YouTube page (#165).

Nothing here draws or writes to Resolve. The clip and its sound keep their
ordinary files. Beside them go the exact saved page picture and one Fusion
composition derived from the compiled rectangles.
"""

from __future__ import annotations

import struct
from collections.abc import Mapping
from typing import Any

from .native_image_motion import native_still_stem

PAGE_WIDTH, PAGE_HEIGHT = 1280, 2880
_TEMPLATE_PLAYER = {"x": 0, "y": 112, "width": 1280, "height": 720}
_SIDES = ("x", "y", "width", "height")
# Known only on the Mac, when the composition is imported onto its clip.
PAGE_TOKEN = "@PAGE@"  # The packaged picture's absolute path.
SOURCE_TOKEN = "@SOURCE@"  # The MediaIn1 tool Resolve wrote for this clip.


class PagePackageError(ValueError):
    """The frozen page cannot stand for this event."""


def is_page_event(event: Mapping[str, Any]) -> bool:
    return "youtubePageComposite" in event


def _chosen_player(state: Mapping[str, Any]) -> tuple[str, Mapping[str, Any], bool]:
    """resolveYouTubePlayer: which saved rectangle wins, and whether to check it."""
    saved = state.get("player") or {}
    measured, correction = saved.get("measured"), saved.get("correction")
    current = state["capture"]["revisionId"]
    if correction and correction["revisionId"] == current:
        return "correction", correction, False
    if measured and measured["revisionId"] == current:
        return "measured", measured, correction is not None
    if correction:
        return "correction", correction, True
    return "template", _TEMPLATE_PLAYER, True


def _inside_page(rect: Mapping[str, Any]) -> bool:
    return bool(
        rect["x"] >= 0
        and rect["y"] >= 0
        and rect["x"] + rect["width"] <= PAGE_WIDTH
        and rect["y"] + rect["height"] <= PAGE_HEIGHT
    )


def _same(left: Mapping[str, Any], right: Mapping[str, Any]) -> bool:
    return all(abs(left[side] - right[side]) < 1e-6 for side in _SIDES)


def _fitted(player: Mapping[str, Any], clip: Mapping[str, Any]) -> dict[str, float]:
    """fitClipInPlayer: the whole clip, centered."""
    scale = min(player["width"] / clip["width"], player["height"] / clip["height"])
    width, height = clip["width"] * scale, clip["height"] * scale
    return {
        "x": player["x"] + (player["width"] - width) / 2,
        "y": player["y"] + (player["height"] - height) / 2,
        "width": width,
        "height": height,
    }


def check_page_events(
    payloads: Mapping[str, Mapping[str, Any]],
    dependencies: Mapping[str, Any],
    manifest: Mapping[str, Any],
) -> None:
    """Every enabled page is on exactly its own clip, as the script saved it."""

    def require(ok: bool, message: str) -> None:
        if not ok:
            raise PagePackageError(message)

    prepared = dependencies.get("youtubePages", [])
    pages = {page["payloadId"]: page for page in prepared}
    events = [event for event in manifest["events"] if is_page_event(event)]
    shown = [event["provenance"].get("payloadId") for event in events]
    require(
        len(pages) == len(prepared) and set(shown) == set(pages),
        "prepared pages and the clips that play in them differ",
    )
    for event in manifest["events"]:
        if event["kind"] not in {"primary_visual", "overlay_visual"}:
            continue
        saved = payloads.get(event["provenance"].get("payloadId") or "", {})
        state = saved.get("youtubePresentation") or {}
        label = f"visual event {event['eventId']}"
        require(
            (state.get("enabled") is True) == is_page_event(event),
            f"{label} plays inside a YouTube page it was not built with",
        )
        if not is_page_event(event):
            continue
        composite = event["youtubePageComposite"]
        page = pages[event["provenance"]["payloadId"]]
        player, capture = composite["player"], state["capture"]
        require(event["kind"] == "primary_visual", f"{label} is an overlay")
        require(
            composite["page"]["capture"] == page["capture"] == capture
            and composite["page"]["raster"] == page["raster"]
            and composite["template"] == state["template"]
            and composite["framing"] == page.get("framing"),
            f"{label} shows a different page, template or framing",
        )
        framing = composite["framing"]
        saved_crops = [frame["crop"] for frame in state["frames"]]
        beyond = not _inside_page({**framing, "height": framing["width"] * 9 / 16})
        require(
            framing in [{"x": 0, "y": 0, "width": PAGE_WIDTH}, *saved_crops]
            and composite.get("beyondPage") == ("#FFFFFF" if beyond else None),
            f"{label} is framed in a way the script did not save",
        )
        origin, rect, review = _chosen_player(state)
        require(
            (player["origin"], player["reviewRequired"]) == (origin, review)
            and _inside_page(player)
            and _same(player, rect)
            and _same(composite["clip"], _fitted(player, page["clip"])),
            f"{label} puts the clip somewhere the script did not",
        )
    # The composition has only been tried on frames inside the cut.
    placed = {event["eventId"] for event in events}
    for transition in manifest.get("transitions", []):
        require(
            transition["disposition"] != "apply"
            or placed.isdisjoint(
                {transition.get("outgoingEventId"), transition.get("incomingEventId")}
            ),
            "a clip inside its YouTube page cannot take part in a transition yet",
        )


def page_key(event: Mapping[str, Any]) -> str:
    """The frozen locator of the event's page picture."""
    return f"youtube-page:{event['provenance']['payloadId']}"


def page_digest(event: Mapping[str, Any]) -> str:
    digest: str = event["youtubePageComposite"]["page"]["capture"]["rasterDigest"]
    return digest


def check_page_size(event: Mapping[str, Any], header: bytes) -> None:
    """The picture's own size, from the first 24 bytes of its PNG."""
    raster = event["youtubePageComposite"]["page"]["raster"]
    if header[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" or struct.unpack(
        ">II", header[16:24]
    ) != (raster["width"], raster["height"]):
        raise PagePackageError("the page picture is not the size it was prepared at")


def page_paths(event: Mapping[str, Any]) -> tuple[str, str]:
    """Package paths of the page picture and the composition."""
    stem = f"Media/Page/{native_still_stem(event['eventId'])}-page"
    return f"{stem}.png", f"{stem}.comp"


def picture_loader(name: str, filename: str, last: int) -> str:
    """One still file, held for the whole composition."""
    return f"""
        {name} = Loader {{ Clips = {{ Clip {{
            ID = "Clip1", Filename = "{filename}", FormatID = "PNGFormat",
            Length = 1, LengthSetManually = true, TrimIn = 0, TrimOut = 0,
            ExtendFirst = 0, ExtendLast = {last}, Loop = 0, AspectMode = 0, Depth = 0,
            TimeCode = 0, GlobalStart = 0, GlobalEnd = {last}
        }} }}, Inputs = {{
            ["Clip1.PNGFormat.PostMultiply"] = Input {{ Value = 1, }},
        }}, }},"""


def media_out(source: str) -> str:
    return f"""
        MediaOut1 = MediaOut {{ Inputs = {{
            Index = Input {{ Value = "0", }},
            Input = Input {{ SourceOp = "{source}", Source = "Output", }},
        }}, }},"""


def _merge(
    name: str,
    background: str,
    foreground: str,
    rect: tuple[float, float, float, float],
    native_width: int,
    output: tuple[int, int],
) -> str:
    x, y, width, height = rect
    # Fusion centers a picture and counts height from the bottom.
    center = (x + width / 2) / output[0], 1 - (y + height / 2) / output[1]
    return f"""
        {name} = Merge {{ Inputs = {{
            Background = Input {{ SourceOp = "{background}", Source = "Output", }},
            Foreground = Input {{ SourceOp = "{foreground}", Source = "Output", }},
            Center = Input {{ Value = {{ {center[0]!r}, {center[1]!r} }}, }},
            Size = Input {{ Value = {width / native_width!r}, }},
            PerformDepthMerge = Input {{ Value = 0, }},
        }}, }},"""


def _background(name: str, width: int, height: int, last: int, level: int) -> str:
    return f"""
        {name} = Background {{ Inputs = {{
            GlobalOut = Input {{ Value = {last}, }},
            UseFrameFormatSettings = Input {{ Value = 0, }},
            Width = Input {{ Value = {width}, }},
            Height = Input {{ Value = {height}, }},
            TopLeftRed = Input {{ Value = {level}, }},
            TopLeftGreen = Input {{ Value = {level}, }},
            TopLeftBlue = Input {{ Value = {level}, }},
            TopLeftAlpha = Input {{ Value = 1, }},
        }}, }},"""


def page_composition(
    event: Mapping[str, Any], clip_size: tuple[int, int], output: tuple[int, int]
) -> str:
    """The page, a black player and the whole clip, at the saved framing."""
    composite = event["youtubePageComposite"]
    framing, player = composite["framing"], composite["player"]
    clip, raster = composite["clip"], composite["page"]["raster"]
    first = event["sourceRange"]["startFrame"]
    record = event["recordRange"]
    duration = record["endFrame"] - record["startFrame"]
    last = duration - 1
    if output[0] * 9 != output[1] * 16:
        raise PagePackageError("a YouTube page needs a 16:9 timeline")
    if abs(clip_size[0] * clip["height"] / (clip_size[1] * clip["width"]) - 1) > 1e-6:
        raise PagePackageError("the delivered clip changed shape since its page")

    scale = output[0] / framing["width"]

    def place(rect: Mapping[str, Any]) -> tuple[float, float, float, float]:
        return (
            (rect["x"] - framing["x"]) * scale,
            (rect["y"] - framing["y"]) * scale,
            rect["width"] * scale,
            rect["height"] * scale,
        )

    whole = {"x": 0, "y": 0, "width": PAGE_WIDTH, "height": PAGE_HEIGHT}
    # Merge has one size for both sides, so the fill needs the player's shape.
    fill_height = max(1, round(PAGE_WIDTH * player["height"] / player["width"]))
    beyond = 1 if composite.get("beyondPage") == "#FFFFFF" else 0
    canvas = _background("Canvas", *output, last, beyond)
    fill = _background("PlayerFill", PAGE_WIDTH, fill_height, last, 0)
    layers = "".join(
        _merge(name, under, over, place(rect), width, output)
        for name, under, over, rect, width in (
            ("PageMerge", "Canvas", "PagePicture", whole, raster["width"]),
            ("FillMerge", "PageMerge", "PlayerFill", player, PAGE_WIDTH),
            ("ClipMerge", "FillMerge", "SourceClock", clip, clip_size[0]),
        )
    )
    return f"""Composition {{
    CurrentTime = 0, RenderRange = {{ 0, {last} }},
    GlobalRange = {{ {-first}, {duration} }}, HiQ = true,
    Tools = {{{picture_loader("PagePicture", PAGE_TOKEN, last)}
        {SOURCE_TOKEN}
        SourceClock = TimeStretcher {{ Inputs = {{
            SourceTime = Input {{ Expression = "time + MediaIn1.GlobalIn + {first}", }},
            InterpolateBetweenFrames = Input {{ Value = 0, }},
            Input = Input {{ SourceOp = "MediaIn1", Source = "Output", }},
        }}, }},{canvas}{fill}{layers}{media_out("ClipMerge")}
    }}
}}
"""
