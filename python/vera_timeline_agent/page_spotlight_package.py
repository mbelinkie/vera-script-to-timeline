"""How a v2 package carries the word-timed highlights of a page (#169).

The script pins the hash of its page revision, and that revision holds every
highlighted box. The pictures are drawn here from it and the page's own bytes,
so the verifier can draw them again. Nothing here writes to Resolve.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from fractions import Fraction
from io import BytesIO
from math import ceil
from typing import Any

from PIL import Image, ImageDraw, ImageFilter

from .build_jobs import NeedsAction
from .narration.models import identity_hash
from .native_image_motion import native_still_stem
from .quote_spotlight import highlighted_quotes, quote_passage_revision
from .youtube_page_package import SOURCE_TOKEN, _background, media_out, picture_loader

Json = dict[str, Any]
# Feather is saved in page units: a full page is this wide.
_PAGE_WIDTH = 1280
_FOLDER = "Media/Spotlight"
MEDIA_TOKEN = "@MEDIA@"  # The packaged highlight folder's absolute path.


class SpotlightPackageError(ValueError):
    """The frozen highlights cannot stand for this event."""


def is_spotlight_event(event: Mapping[str, Any]) -> bool:
    return "pageSpotlight" in event


def checked_revision(value: Any, source: Mapping[str, Any]) -> Json:
    """The page revision this script pinned, proved by its own hash."""
    if not isinstance(value, dict):
        raise SpotlightPackageError("the highlighted page version is missing")
    content = {key: item for key, item in value.items() if key != "revisionHash"}
    if not (
        identity_hash(content) == value.get("revisionHash") == source["revisionHash"]
        and value["capture"]["rasterDigest"] == source["rasterDigest"]
    ):
        raise SpotlightPackageError("the highlights are from a different page version")
    return value


def _boxes(revision: Json, group_ids: list[str]) -> list[Json]:
    """activeRegionBoxes for every region of these groups."""
    return [
        box
        for group in revision["groups"]
        if group["id"] in group_ids
        for region in group["regions"]
        for box in (
            region["lineBoxes"]
            if region["shape"] == "lines" and "lineBoxes" in region
            else [region["box"]]
        )
    ]


def _replayed(
    cues: list[Json], words: Mapping[str, int]
) -> list[tuple[str, list[str]]]:
    """The bright groups after each saved cue that changes something."""
    bright: set[str] = set()
    shown = []
    for cue in sorted(cues, key=lambda item: words[item["anchor"]["tokenId"]]):
        before = set(bright)
        for change in cue["changes"]:
            (bright.add if change["direction"] == "on" else bright.discard)(
                change["groupId"]
            )
        if bright != before:
            shown.append((cue["id"], sorted(bright)))
    return shown


def check_page_spotlights(
    payloads: Mapping[str, Mapping[str, Any]],
    document: Mapping[str, Any],
    dependencies: Mapping[str, Any],
    manifest: Mapping[str, Any],
    word_frame: Callable[[Json], int],
) -> None:
    """Every page with saved cues shows exactly those, on their words' own frames.

    ``word_frame`` gives a word's timeline frame from the frozen narration timing.
    """

    def require(ok: bool, message: str) -> None:
        if not ok:
            raise SpotlightPackageError(message)

    prepared = dependencies.get("pageSpotlights", [])
    inputs = {item["payloadId"]: item for item in prepared}
    words = {
        token["id"]: index
        for block in document["activeDraft"]["blocks"]
        for index, token in enumerate(block.get("tokens", []))
    }
    rate = manifest["timeline"]["frameRate"]
    shown: list[str] = []
    quotes = {}
    for _, boxes in highlighted_quotes(dict(document)):
        require(len(boxes) == 1, "a highlighted quote background is shared")
        box = boxes[0]
        quotes[box["backgroundPayloadId"]] = box
    for event in manifest["events"]:
        payload_id = event["provenance"].get("payloadId")
        payload = payloads.get(payload_id or "", {})
        visual = event["kind"] in {"primary_visual", "overlay_visual"}
        if visual and payload_id in quotes:
            box = quotes[payload_id]
            label = f"quote background {payload_id}"
            try:
                revision = quote_passage_revision(box)
            except NeedsAction as error:
                raise SpotlightPackageError(str(error)) from error
            given = inputs.get(payload_id)
            if given is None:
                raise SpotlightPackageError(f"{label} has no prepared matte")
            require(
                is_spotlight_event(event) and given["revision"] == revision,
                f"{label} does not show its saved passage highlight",
            )
            group_id = box["researchQuoteUseId"]
            require(
                event["pageSpotlight"]
                == {
                    "version": 1,
                    "revisionHash": revision["revisionHash"],
                    "appearance": given["appearance"],
                    "fadeFrames": ceil(
                        Fraction(3 * rate["numerator"], 10 * rate["denominator"])
                    ),
                    "cues": [{"cueId": group_id, "frame": 0, "groupIds": [group_id]}],
                }
                and event["provenance"]["originalSourceHash"]
                == revision["capture"]["rasterDigest"]
                and "background" not in event["pictureTreatment"],
                f"{label} shows different highlights from the saved passage",
            )
            shown.append(payload_id)
            continue
        # Article frames supersede the old masks without deleting the authored cues
        # or their frozen revision. Validate the revision but do not draw it again.
        if (
            visual
            and payload.get("articlePresentation")
            and "articleFrameComposite" in event
        ):
            require(
                not is_spotlight_event(event), "article must not repeat legacy masks"
            )
            if payload.get("pageCues"):
                require(
                    payload_id in inputs, "article has no retained highlight revision"
                )
                checked_revision(inputs[payload_id]["revision"], payload["source"])
                shown.append(payload_id)
            continue
        # The PDF route draws its own masks.
        cues = payload.get("pageCues") if "ordinaryPdfComposite" not in event else None
        label = f"visual event {event['eventId']}"
        require(
            is_spotlight_event(event) == bool(visual and cues),
            f"{label} does not show its page's saved highlights",
        )
        if not is_spotlight_event(event):
            continue
        shown.append(payload_id)
        require(payload_id in inputs, f"{label} has no prepared highlights")
        spotlight, given = event["pageSpotlight"], inputs[payload_id]
        revision = checked_revision(given["revision"], payload["source"])
        record = event["recordRange"]
        frames = [cue["frame"] for cue in spotlight["cues"]]
        anchors = {cue["id"]: cue["anchor"] for cue in payload["pageCues"]}
        fade = Fraction(3 * rate["numerator"], 10 * rate["denominator"])
        require(
            spotlight["revisionHash"] == revision["revisionHash"]
            and spotlight["appearance"] == given["appearance"]
            and [(cue["cueId"], cue["groupIds"]) for cue in spotlight["cues"]]
            == _replayed(payload["pageCues"], words)
            and spotlight["fadeFrames"] == ceil(fade)
            and frames
            == [
                word_frame(anchors[cue["cueId"]]) - record["startFrame"]
                for cue in spotlight["cues"]
            ]
            and all(
                0 <= frame < record["endFrame"] - record["startFrame"]
                for frame in frames
            ),
            f"{label} shows different highlights from the script",
        )
        require(
            event["provenance"]["deliveredSourceHash"]
            == revision["capture"]["rasterDigest"]
            and "background" not in event["pictureTreatment"],
            f"{label} does not show the page its highlights were marked on",
        )
    require(
        all(payload_id in shown for payload_id in quotes),
        "a saved passage highlight has no picture",
    )
    require(
        len(inputs) == len(prepared) and sorted(shown) == sorted(inputs),
        "prepared highlights and the pages that show them differ",
    )


def _draw(page: Image.Image, boxes: list[Json], appearance: Json) -> bytes:
    """The page dimmed everywhere except these softly edged boxes."""
    bright = Image.new("L", page.size, 0)
    draw = ImageDraw.Draw(bright)
    for box in boxes:
        right, bottom = box["x"] + box["width"] - 1, box["y"] + box["height"] - 1
        draw.rectangle((box["x"], box["y"], right, bottom), fill=255)
    sigma = appearance["featherPageUnits"] * page.width / _PAGE_WIDTH
    if sigma:
        bright = bright.filter(ImageFilter.GaussianBlur(sigma))
    kept = 100 - appearance["dimPercent"]
    dimmed = page.point([round(level * kept / 100) for level in range(256)] * 3)
    output = BytesIO()
    Image.composite(page, dimmed, bright).save(output, format="PNG")
    return output.getvalue()


def _letters(index: int) -> str:
    # Resolve reads a digit in a picture's name as a numbered sequence.
    return chr(ord("a") + index // 26) + chr(ord("a") + index % 26)


def spotlight_files(
    event: Json, given: Json, page_png: bytes, output: tuple[int, int] | None = None
) -> dict[str, bytes]:
    """Package paths and exact bytes: one picture per highlight state, one recipe."""
    spotlight = event["pageSpotlight"]
    states: list[list[str]] = []
    for cue in spotlight["cues"]:
        if cue["groupIds"] and cue["groupIds"] not in states:
            states.append(cue["groupIds"])
    if len(states) > 26 * 26:
        raise SpotlightPackageError("a page has too many different highlights")
    stem = native_still_stem(event["eventId"])
    with Image.open(BytesIO(page_png), formats=["PNG"]) as image:
        page = image.convert("RGB")
    capture = given["revision"]["capture"]
    if page.size != (capture["width"], capture["height"]):
        raise SpotlightPackageError("the page picture is not the size it was marked at")
    files = {
        f"{_FOLDER}/{stem}-{_letters(index)}.png": _draw(
            page, _boxes(given["revision"], groups), given["appearance"]
        )
        for index, groups in enumerate(states)
    }
    # Quote revisions carry exact picture coordinates without a Page capture ID.
    passage = (
        (_boxes(given["revision"], states[0]), page.size, output)
        if output is not None and "captureId" not in capture
        else None
    )
    files[f"{_FOLDER}/{stem}.comp"] = spotlight_composition(
        event, states, stem, passage
    ).encode()
    return files


def _passage_frame(
    event: Json,
    foreground: str,
    last: int,
    boxes: list[Json],
    source: tuple[int, int],
    output: tuple[int, int],
) -> str:
    """Frame the saved passage once, then apply the same camera to base and matte."""
    left = min(box["x"] for box in boxes)
    top = min(box["y"] for box in boxes)
    right = max(box["x"] + box["width"] for box in boxes)
    bottom = max(box["y"] + box["height"] for box in boxes)
    width, height = source
    out_width, out_height = output
    treatment = event["pictureTreatment"]
    ratios = (out_width / width, out_height / height)
    base = min(ratios) if treatment["framingPolicy"] == "contain" else max(ratios)
    fit_width, fit_height = out_width / (right - left), out_height / (bottom - top)
    # Keep a passage that fits at the base scale inside even the tightest zoom.
    # For a taller passage, keep its first line at the top of the view.
    limit = (
        min(fit_width, fit_height) if fit_height >= min(base, fit_width) else fit_width
    )

    def origin(first: int, end: int, full: int, visible: float) -> float:
        if visible >= full:
            return (full - visible) / 2
        target = first if end - first > visible else (first + end - visible) / 2
        return min(max(0, target), full - visible)

    def endpoint(zoom: float) -> tuple[float, float, float]:
        scale = min(base * zoom, limit)
        x = origin(left, right, width, out_width / scale)
        y = origin(top, bottom, height, out_height / scale)
        return (
            (width / 2 - x) * scale / out_width,
            1 - (height / 2 - y) * scale / out_height,
            scale,
        )

    motion = treatment.get("imageMotion", {})
    zooming = motion.get("mode") == "native_dynamic_zoom"
    start = endpoint(motion["start"]["scale"] if zooming else 1)
    end = endpoint(motion["end"]["scale"] if zooming else 1) if last else start
    progress = f"(time / {max(1, last)})"

    def interpolate(a: float, b: float) -> str:
        return f"({a!r} + {b - a!r} * {progress})"

    x, y, size = (interpolate(a, b) for a, b in zip(start, end, strict=True))
    # In screen pixels a point is affine in Center and Size, so checking the
    # two endpoints also bounds the passage on the frames between them.
    canvas = _background("PassageCanvas", *output, last, 0)
    return (
        canvas
        + f"""
        PassageFrame = Merge {{ Inputs = {{
            Background = Input {{ SourceOp = "PassageCanvas", Source = "Output", }},
            Foreground = Input {{ SourceOp = "{foreground}", Source = "Output", }},
            Center = Input {{
                Value = {{ {start[0]!r}, {start[1]!r} }},
                Expression = "Point({x}, {y})",
            }},
            Size = Input {{ Value = {start[2]!r}, Expression = "{size}", }},
            PerformDepthMerge = Input {{ Value = 0, }},
        }}, }},"""
    )


def spotlight_composition(
    event: Json,
    states: list[list[str]],
    stem: str,
    passage: tuple[list[Json], tuple[int, int], tuple[int, int]] | None = None,
) -> str:
    """The page, then one dissolve per cue over whatever already shows.

    Each fade starts from the previous fade's own output, so a cue that lands
    inside an earlier fade continues from what is on screen.
    """
    spotlight, record = event["pageSpotlight"], event["recordRange"]
    duration = record["endFrame"] - record["startFrame"]
    pictures = "".join(
        picture_loader(
            f"Highlight{index + 1}",
            f"{MEDIA_TOKEN}/{stem}-{_letters(index)}.png",
            duration - 1,
        )
        for index in range(len(states))
    )
    fades, showing = "", "MediaIn1"
    for index, cue in enumerate(spotlight["cues"]):
        groups = cue["groupIds"]
        target = f"Highlight{states.index(groups) + 1}" if groups else "MediaIn1"
        name = f"Fade{index + 1}"
        mix = f"min(1, max(0, (time - {cue['frame']}) / {spotlight['fadeFrames']}))"
        fades += f"""
        {name} = Dissolve {{ Transitions = {{ [0] = "DFTDissolve" }}, Inputs = {{
            Mix = Input {{ Value = 0, Expression = "{mix}", }},
            Background = Input {{ SourceOp = "{showing}", Source = "Output", }},
            Foreground = Input {{ SourceOp = "{target}", Source = "Output", }},
        }}, }},"""
        showing = name
    framing = ""
    if passage is not None:
        framing = _passage_frame(event, showing, duration - 1, *passage)
        showing = "PassageFrame"
    return f"""Composition {{
    CurrentTime = 0, RenderRange = {{ 0, {duration - 1} }},
    GlobalRange = {{ 0, {duration - 1} }}, HiQ = true,
    Tools = {{
        {SOURCE_TOKEN}{pictures}{fades}{framing}{media_out(showing)}
    }}
}}
"""
