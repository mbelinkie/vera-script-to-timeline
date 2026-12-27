"""Read the host's immutable countdown sequence manifest."""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

MAX_FRAME_BYTES = 128 * 1024 * 1024
MAX_SEQUENCE_BYTES = 1_000_000_000
MAX_MANIFEST_BYTES = 16 * 1024 * 1024
SHA = re.compile(r"sha256:[a-f0-9]{64}")


def has_wall_of_text(document: dict[str, Any]) -> bool:
    return any(
        row["type"] == "visual_only" and row["payload"]["pictureKind"] == "wall_of_text"
        for row in document["activeDraft"]["blocks"]
    )


def countdown_digest(raw: bytes) -> str:
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def countdown_frames(
    raw: bytes, descriptor: dict[str, Any], project_id: str
) -> list[tuple[str, int, str]]:
    if (
        len(raw) > MAX_MANIFEST_BYTES
        or countdown_digest(raw) != descriptor["contentHash"]
    ):
        raise ValueError("Countdown manifest differs from the frozen project setting.")
    manifest = json.loads(raw)
    if (
        not isinstance(manifest, dict)
        or manifest.get("projectId") != project_id
        or manifest.get("assetId") != descriptor["assetId"]
        or manifest.get("frameCount") != descriptor["frameCount"]
        or any(
            manifest.get(key) != descriptor[key]
            for key in ("width", "height")
            if key in descriptor
        )
    ):
        raise ValueError("Countdown manifest identity differs from the frozen setting.")
    frames = manifest.get("frames")
    if not isinstance(frames, list) or len(frames) != descriptor["frameCount"]:
        raise ValueError("Countdown manifest does not contain every frame.")
    checked: list[tuple[str, int, str]] = []
    for ordinal, frame in enumerate(frames, 1):
        name = f"{ordinal:016d}.png"
        if (
            not isinstance(frame, dict)
            or frame.get("file") != name
            or type(frame.get("length")) is not int
            or not 0 < frame["length"] <= MAX_FRAME_BYTES
            or not isinstance(frame.get("hash"), str)
            or not SHA.fullmatch(frame["hash"])
        ):
            raise ValueError("Countdown manifest has an invalid frame entry.")
        checked.append((name, frame["length"], frame["hash"]))
    if sum(length for _, length, _ in checked) > MAX_SEQUENCE_BYTES:
        raise ValueError("Countdown sequence exceeds the project asset size limit.")
    return checked
