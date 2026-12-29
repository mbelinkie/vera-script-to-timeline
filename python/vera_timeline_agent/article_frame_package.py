"""Exact article sequence file layout, shared by package copy and readback.

This maps verified captured article frames, not PDF pictures or a bare still.
It does not grant native delivery admission.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from .article_frame_stage import MAX_BUILD_BYTES, MAX_BUILD_FRAMES
from .build_jobs import BuildJobError
from .build_stage_receipt import hash_file
from .native_image_motion import MAX_STILL_PNG_BYTES

INVENTORY_KEY = "article:inventory"
BASE_KEY = "article:base-dependencies"
SEQUENCE_KIND = "article_sequence"
NATIVE_REFUSAL = "Article frame sequences await exact-clock native qualification"
_HEX = re.compile(r"[0-9a-f]{64}\Z")


def _digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise BuildJobError("article package: " + message)


def _raw(path: Path, expected: str, limit: int) -> bytes:
    _require(
        path.is_absolute()
        and not any(p.is_symlink() for p in (path, *path.parents))
        and path.is_file()
        and path.stat().st_size <= limit,
        "untrusted input or byte limit exceeded",
    )
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    _require(
        len(data) <= limit and "sha256:" + _digest(data) == expected,
        "input bytes differ from frozen digest",
    )
    return data


def is_article_event(event: Mapping[str, Any]) -> bool:
    return "articleFrameComposite" in event


def sequence_frame_location(event_id: str, offset: int) -> tuple[str, str]:
    stem = _digest(event_id.encode())
    return (
        f"article:{stem}:{offset}",
        f"Media/Article/{stem}/article-{stem}-{offset:06d}.png",
    )


def sequence_source_range(
    event: Mapping[str, Any], timeline: Mapping[str, Any]
) -> dict[str, int]:
    """A complete precomposited shot, indexed from zero on the output clock."""
    shot = event["articleFrameComposite"]["shot"]
    record = event["recordRange"]
    start, end = record["startFrame"], record["endFrame"]
    _require(
        event["kind"] in ("primary_visual", "overlay_visual")
        and shot["eventId"] == event["eventId"]
        and shot["recordRange"] == record
        and shot["frameRate"] == timeline["frameRate"]
        and type(start) is int
        and type(end) is int
        and 0 <= start < end
        and end - start == shot["frameCount"]
        and end - start <= MAX_BUILD_FRAMES,
        "sequence clock differs from exact event",
    )
    return {"startFrame": 0, "durationFrames": end - start}


def _layout(
    manifest: Mapping[str, Any],
    dependencies: Mapping[str, Any],
    inventory: Path,
    base: Path,
) -> dict[str, tuple[str, str, str, int | None]]:
    """key -> staged relative name, package relative name, digest, frame size."""
    delivery = dependencies["articleFrameDelivery"]
    build = manifest["buildId"]
    _require(
        isinstance(build, str)
        and build not in ("", ".", "..")
        and not any(c in build for c in "/\\\0"),
        "unsafe build id",
    )
    raw = _raw(inventory, delivery["inventoryHash"], 8_000_000)
    base_raw = _raw(base, delivery["baseDependenciesHash"], 64 * 1024 * 1024)
    frozen = json.loads(base_raw)
    _require(
        frozen
        == {k: v for k, v in dependencies.items() if k != "articleFrameDelivery"},
        "base dependencies differ from derived inputs",
    )
    index = json.loads(raw)
    _require(
        index["schemaVersion"] == "vera-article-frame-inventory/v1"
        and "sha256:" + index["documentSha256"] == delivery["documentBytesHash"]
        and "sha256:" + index["dependenciesSha256"] == delivery["baseDependenciesHash"]
        and all(
            index[k] == delivery[k] == manifest["timeline"][k]
            for k in ("width", "height")
        ),
        "inventory identity or dimensions differ",
    )
    events = [e for e in manifest["events"] if "articleFrameComposite" in e]
    rows = index["shots"]
    shots = delivery["shots"]
    _require(
        isinstance(rows, list) and 0 < len(rows) == len(shots) == len(events),
        "article occurrence coverage differs",
    )
    _require(
        len({e["eventId"] for e in events}) == len(events)
        and len({s["payloadId"] for s in shots}) == len(shots)
        and len({r["payloadId"] for r in rows}) == len(rows),
        "duplicate article occurrence",
    )
    prefix = f"Builds/{build}/Article"
    files: dict[str, tuple[str, str, str, int | None]] = {
        INVENTORY_KEY: (
            "inventory.json",
            f"{prefix}/inventory.json",
            delivery["inventoryHash"],
            None,
        ),
        BASE_KEY: (
            "",
            f"{prefix}/base-dependencies.json",
            delivery["baseDependenciesHash"],
            None,
        ),
    }
    total_frames = total_bytes = 0
    for row in rows:
        payload = row["payloadId"]
        matched = [s for s in shots if s["payloadId"] == payload]
        _require(len(matched) == 1, "missing article shot")
        shot = matched[0]
        start, end = (row["recordRange"][k] for k in ("startFrame", "endFrame"))
        _require(
            type(start) is int
            and type(end) is int
            and 0 <= start < end
            and end - start == len(row["frames"]) == shot["frameCount"]
            and row["frameRate"] == manifest["timeline"]["frameRate"],
            "article frame range differs",
        )
        _require(
            shot
            == {
                **{
                    k: row[k]
                    for k in (
                        "payloadId",
                        "eventId",
                        "mediaReferenceId",
                        "recordRange",
                        "frameRate",
                    )
                },
                **row["pin"],
                "frameCount": end - start,
            },
            "article shot pin differs",
        )
        match = [e for e in events if e["eventId"] == shot["eventId"]]
        _require(len(match) == 1, "article event missing")
        event = match[0]
        source = [
            s for s in manifest["sources"] if s["id"] == event["provenance"]["sourceId"]
        ]
        _require(
            event["kind"] in ("primary_visual", "overlay_visual")
            and event["provenance"]["payloadId"] == payload
            and event["recordRange"] == shot["recordRange"]
            and len(source) == 1
            and source[0].get("mediaReferenceId") == shot["mediaReferenceId"]
            and event["articleFrameComposite"]
            == {"inventoryHash": delivery["inventoryHash"], "shot": shot},
            "article sequence differs from its exact event",
        )
        folder = _digest(payload.encode())
        _require(row["directory"] == folder, "unexpected article frame directory")
        total_frames += end - start
        _require(total_frames <= MAX_BUILD_FRAMES, "frame budget exceeded")
        for offset, frame in enumerate(row["frames"]):
            size, digest = frame["bytes"], frame["sha256"]
            _require(
                frame["recordFrame"] == start + offset
                and type(size) is int
                and 0 < size <= MAX_STILL_PNG_BYTES
                and isinstance(digest, str)
                and _HEX.fullmatch(digest) is not None,
                "article frame clock or digest differs",
            )
            total_bytes += size
            _require(total_bytes <= MAX_BUILD_BYTES, "frame byte budget exceeded")
            key, relative = sequence_frame_location(shot["eventId"], offset)
            files[key] = (
                f"{folder}/frame-{offset:06d}.png",
                relative,
                "sha256:" + digest,
                size,
            )
    return files


def article_package_files(
    manifest: Mapping[str, Any],
    dependencies: Mapping[str, Any],
    inventory: Path,
    base: Path,
    *,
    package_root: Path | None = None,
) -> dict[str, tuple[Path, str, str]]:
    """Independently hash the exact source or package files; never trust a receipt.

    The returned map is suitable for the existing immutable artifact copier.
    Native delivery is separately gated.
    """
    try:
        files = _layout(manifest, dependencies, inventory, base)
        result = {}
        for key, (staged, relative, digest, size) in files.items():
            path = (
                package_root / relative
                if package_root is not None
                else base
                if key == BASE_KEY
                else inventory.parent / staged
            )
            _require(
                (size is None or (path.is_file() and path.stat().st_size == size))
                and "sha256:" + hash_file(path) == digest,
                "sequence file bytes differ",
            )
            result[key] = (path, relative, digest)
        return result
    except (KeyError, TypeError, ValueError, OSError, AttributeError) as error:
        raise BuildJobError(
            "article package: malformed or missing sequence input"
        ) from error
