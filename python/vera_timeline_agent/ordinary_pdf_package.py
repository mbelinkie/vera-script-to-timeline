"""How a v2 package carries the pictures and masks of an ordinary PDF shot (#1871).

Standard library only: the package writer, its verifier and the injected Resolve
reader all derive the same file names and picture list from the frozen manifest
event. Nothing here draws, authorizes or writes to Resolve.

A PDF shot is one delivery event whose source is its picture list, not a media
file. Readers that do not know the kind refuse it, so none can show the
registered page picture in its place.
"""

from __future__ import annotations

import json
import struct
import zlib
from collections.abc import Mapping
from functools import lru_cache
from math import ceil
from typing import Any

from .native_image_motion import native_still_stem

PICTURES_KIND = "pdf_pictures"
PICTURES_SCHEMA = "ordinary-pdf-pictures/v1"
NATIVE_REFUSAL = "PDF pictures in Resolve await separate #1873 qualification"
_VISUAL = frozenset({"primary_visual", "overlay_visual"})


class PdfPackageError(ValueError):
    """The frozen PDF pictures cannot stand for this event."""


def is_pdf_event(event: Mapping[str, Any]) -> bool:
    return "ordinaryPdfComposite" in event


def shows_pdf_pictures(view: Mapping[str, Any]) -> bool:
    return any(is_pdf_event(event.get("v2Event") or {}) for event in view["events"])


def soft_saved_pages(manifest: Mapping[str, Any]) -> dict[str, str]:
    """The one warning each shot past its saved page's own pixels must carry."""
    found: dict[str, str] = {}
    for event in filter(is_pdf_event, manifest["events"]):
        delivery = event["ordinaryPdfComposite"]["delivery"]
        if delivery["pin"]["selectedPage"].get("kind") != "research_saved_page":
            continue
        enlarged = max(
            (
                frame["geometry"]["compositor"][side]
                / frame["geometry"]["source"][side]
                for segment in delivery["segments"]
                if segment["kind"] != "fill"
                for frame in segment["frames"]
                for side in ("width", "height")
            ),
            default=0.0,
        )
        if enlarged > 1 + 1e-9:
            found[delivery["payloadId"]] = (
                f"This shot enlarges its saved page to {ceil(enlarged * 100 - 1e-6)}%, "
                "so it may look soft. For a tighter shot, add a PDF of this page."
            )
    return found


def replaced_source_ids(manifest: Mapping[str, Any]) -> frozenset[str]:
    """Registered page pictures that no event shows. They stay out of Media."""
    shown: set[str] = set()
    replaced: set[str] = set()
    for event in manifest["events"]:
        source_id = event["provenance"].get("sourceId")
        if event["kind"] in _VISUAL and isinstance(source_id, str):
            (
                replaced
                if is_pdf_event(event) or "articleFrameComposite" in event
                else shown
            ).add(source_id)
    return frozenset(replaced - shown)


def _letters(number: int) -> str:
    """Resolve reads any digits in a PNG name as an image sequence number."""
    name = ""
    number += 1
    while number:
        number, digit = divmod(number - 1, 26)
        name = chr(ord("a") + digit) + name
    return name


def _folder(event: Mapping[str, Any]) -> str:
    return f"Media/Pdf/{native_still_stem(event['eventId'])}"


def pictures_path(event: Mapping[str, Any]) -> str:
    return f"{_folder(event)}/{native_still_stem(event['eventId'])}-pictures.json"


def _segments(event: Mapping[str, Any]) -> list[tuple[dict[str, Any], str, str]]:
    """Every segment with its frozen locator prefix and its package file stem.

    Resolve can match a relative reference by file name alone, so no two files
    of a package share a name, even in different folders.
    """
    delivery = event["ordinaryPdfComposite"]["delivery"]
    stem = native_still_stem(event["eventId"])
    return [
        (
            segment,
            f"ordinary-pdf:{delivery['payloadId']}:{segment['firstFrame']}",
            f"{_folder(event)}/{_letters(index)}/{stem}-{_letters(index)}",
        )
        for index, segment in enumerate(delivery["segments"])
    ]


def _matte_path(segment: Mapping[str, Any], stem: str, index: int) -> str:
    matte = segment["mattes"][index]
    if segment["kind"] == "still":
        return f"{stem}-mask-{_letters(index)}.png"
    # A moving frame and its mask share one number.
    return f"{stem}-mask-{matte['firstFrame'] - segment['firstFrame'] + 1:06d}.png"


def pdf_files(event: Mapping[str, Any]) -> dict[str, tuple[str, str]]:
    """Each frozen locator with its exact digest and its path in the package."""
    files: dict[str, tuple[str, str]] = {}
    for segment, prefix, stem in _segments(event):
        if segment["kind"] == "still":
            files[f"{prefix}:picture"] = (
                segment["picture"]["digest"],
                f"{stem}-picture.png",
            )
        elif segment["kind"] == "sequence":
            files[f"{prefix}:manifest"] = (
                segment["manifestDigest"],
                f"{stem}-manifest.json",
            )
            for index, frame in enumerate(segment["frames"]):
                files[f"{prefix}:frame:{frame['frame']}"] = (
                    frame["picture"]["digest"],
                    f"{stem}-frame-{index + 1:06d}.png",
                )
        for index, matte in enumerate(segment.get("mattes", [])):
            files[f"{prefix}:matte:{matte['firstFrame']}"] = (
                matte["artifact"]["digest"],
                _matte_path(segment, stem, index),
            )
    return files


def fill_paths(event: Mapping[str, Any]) -> list[str]:
    """Pictures VERA draws for frames where the camera has left the page."""
    return [
        f"{stem}-fill.png"
        for segment, _, stem in _segments(event)
        if segment["kind"] == "fill"
    ]


@lru_cache(maxsize=4)
def fill_png(width: int, height: int, boundary_fill: str) -> bytes:
    """One flat output-sized picture: opaque black, or fully transparent."""
    alpha = {"black": b"\xff", "transparent": b"\x00"}[boundary_fill]
    row = b"\x00" + (b"\x00" + alpha) * width
    compressor = zlib.compressobj(level=9, wbits=15, strategy=zlib.Z_FIXED)
    data = b"".join(compressor.compress(row) for _ in range(height))

    def chunk(kind: bytes, body: bytes) -> bytes:
        size, check = len(body), zlib.crc32(kind + body)
        return struct.pack(">I", size) + kind + body + struct.pack(">I", check)

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 4, 0, 0, 0))
        + chunk(b"IDAT", data + compressor.flush())
        + chunk(b"IEND", b"")
    )


def pdf_pictures(event: Mapping[str, Any], fill_hash: str) -> dict[str, Any]:
    """The clips that show this shot, with every frame's picture and mask.

    Clip frames are timeline frames. ``fill_hash`` is the digest of the flat
    picture used by any ``fill`` clip.
    """
    start = event["recordRange"]["startFrame"]
    delivery = event["ordinaryPdfComposite"]["delivery"]

    def file(path: str, digest: str) -> dict[str, str]:
        return {"path": path, "contentHash": digest}

    def span(item: Mapping[str, Any]) -> dict[str, int]:
        return {
            "startFrame": start + item["firstFrame"],
            "durationFrames": item["endFrame"] - item["firstFrame"],
        }

    clips: list[dict[str, Any]] = []
    for segment, _, stem in _segments(event):
        clip = {"kind": segment["kind"], **span(segment)}
        masks = {
            matte["firstFrame"]: file(
                _matte_path(segment, stem, index), matte["artifact"]["digest"]
            )
            for index, matte in enumerate(segment.get("mattes", []))
        }
        if segment["kind"] == "fill":
            clip["picture"] = file(f"{stem}-fill.png", fill_hash)
        elif segment["kind"] == "still":
            clip["picture"] = file(f"{stem}-picture.png", segment["picture"]["digest"])
            clip["masks"] = [
                {**span(matte), **masks[matte["firstFrame"]]}
                for matte in segment["mattes"]
            ]
        else:
            clip["manifest"] = file(f"{stem}-manifest.json", segment["manifestDigest"])
            clip["frames"] = [
                {
                    "picture": file(
                        f"{stem}-frame-{index + 1:06d}.png",
                        frame["picture"]["digest"],
                    ),
                    "mask": masks.get(frame["frame"]),
                }
                for index, frame in enumerate(segment["frames"])
            ]
        clips.append(clip)
    return {
        "schemaVersion": PICTURES_SCHEMA,
        "eventId": event["eventId"],
        "payloadId": delivery["payloadId"],
        "output": delivery["output"],
        "clips": clips,
    }


def pictures_bytes(event: Mapping[str, Any], fill_hash: str) -> bytes:
    return (
        json.dumps(
            pdf_pictures(event, fill_hash),
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
        )
        + "\n"
    ).encode()


def check_pdf_events(
    manifest: Mapping[str, Any], dependencies: Mapping[str, Any]
) -> None:
    """Every frozen delivery is shown once, exactly, and covers its whole event."""

    def require(ok: bool, message: str) -> None:
        if not ok:
            raise PdfPackageError(message)

    deliveries = dependencies.get("ordinaryPdfDeliveries", [])
    by_payload = {item["payloadId"]: item for item in deliveries}
    events = [event for event in manifest["events"] if is_pdf_event(event)]
    if not deliveries and not events:
        return
    shown = [event["provenance"].get("payloadId") for event in events]
    require(
        len(by_payload) == len(deliveries) and sorted(shown) == sorted(by_payload),
        "frozen PDF pictures and their timeline events differ",
    )
    pages = {
        item["payloadId"]: item.get("selectedPage")
        for item in dependencies["occurrenceResolutions"]
    }
    timeline = manifest["timeline"]
    size = {"width": timeline["width"], "height": timeline["height"]}
    full = {"x": 0, "y": 0, **size}
    for event in events:
        label = f"PDF event {event['eventId']}"
        composite, payload = event["ordinaryPdfComposite"], shown[events.index(event)]
        delivery = composite["delivery"]
        rate, fps = timeline["frameRate"], delivery["clock"]["fps"]
        require(event["kind"] in _VISUAL, f"{label} is not a picture")
        require(
            delivery == by_payload[payload],
            f"{label} differs from its frozen delivery",
        )
        require(
            delivery["pin"]["selectedPage"] == pages.get(payload),
            f"{label} shows a different page",
        )
        # The PDF camera is already in the pixels, on a black or clear canvas.
        require(
            "background" not in (event.get("pictureTreatment") or {}),
            f"{label} has a background its PDF pictures do not carry",
        )
        require(
            delivery["output"] == size
            and fps["numerator"] * rate["denominator"]
            == rate["numerator"] * fps["denominator"],
            f"{label} was drawn for a different timeline size or rate",
        )
        record = event["recordRange"]
        duration = record["endFrame"] - record["startFrame"]
        following = 0
        expected: list[dict[str, Any]] = []
        for segment in delivery["segments"]:
            first, end, frames = (
                segment["firstFrame"],
                segment["endFrame"],
                segment["frames"],
            )
            require(
                first == following
                and end > first
                and [frame["frame"] for frame in frames] == list(range(first, end)),
                f"{label} has missing or repeated frames",
            )
            following = end
            flat = segment["kind"] == "fill"
            geometry = {"source": full, "compositor": full, "footprint": full}
            expected += [
                {"frame": frame["frame"], "geometry": None if flat else geometry}
                for frame in frames
            ]
            if flat:
                continue
            still = segment["kind"] == "still"
            pictures = [segment["picture"] if still else f["picture"] for f in frames]
            require(
                all({k: p[k] for k in size} == size for p in pictures)
                and (
                    not still
                    or all(f["geometry"] == frames[0]["geometry"] for f in frames)
                ),
                f"{label} has a picture that is not the whole output frame",
            )
            masked = first
            for matte in segment["mattes"]:
                begin, stop, artifact = (
                    matte["firstFrame"],
                    matte["endFrame"],
                    matte["artifact"],
                )
                require(
                    masked <= begin < stop <= end
                    and (still or stop == begin + 1)
                    and matte["pictureDigest"] == pictures[begin - first]["digest"]
                    and {k: artifact[k] for k in size} == size,
                    f"{label} has a mask that does not match its picture",
                )
                masked = stop
        require(
            following == duration and composite["backgroundFrames"] == expected,
            f"{label} does not cover its whole time on the timeline",
        )
