"""Refusals, file safety and the qualification gate for media preparation.

Nothing here chooses prepared pictures, sound or timing, so this file is outside
the tool fingerprint. Code that does belongs in media_preparation.py.
"""

from __future__ import annotations

import hashlib
import json
import os
from fractions import Fraction
from pathlib import Path
from typing import Any

import jsonschema  # type: ignore[import-untyped]
from referencing import Registry, Resource

from vera_timeline_agent.narration.models import canonical_json_bytes

Json = dict[str, Any]


class MediaPreparationError(RuntimeError):
    def __init__(self, code: str, detail: str) -> None:
        self.code = code
        super().__init__(f"{code}: {detail}")


def _validate(value: object, definition: str) -> None:
    directory = Path(__file__).resolve().parents[2] / "contracts"
    schemas = [
        json.loads((directory / name).read_bytes())
        for name in (
            "script-document-v2.schema.json",
            "compiler-dependencies-v2.schema.json",
        )
    ]
    registry: Registry[Any] = Registry().with_resources(
        (schema["$id"], Resource.from_contents(schema)) for schema in schemas
    )
    schema = {
        "$id": schemas[1]["$id"],
        "$defs": schemas[1]["$defs"],
        "$ref": f"#/$defs/{definition}",
    }
    error = next(
        jsonschema.Draft202012Validator(
            schema, registry=registry, format_checker=jsonschema.FormatChecker()
        ).iter_errors(value),
        None,
    )
    if error:
        raise MediaPreparationError(
            "invalid_mapping", f"{definition} at {error.json_path}: {error.message}"
        )


def sound_starts_too_early(
    logged_video: Fraction, logged_audio: Fraction, rate: Fraction
) -> bool:
    """Whether sound opens before the logged clock by more than one source frame.

    Research cuts sound at the exact millisecond and picture at the next frame.
    ffmpeg's passthrough output then rounds the first picture to a whole frame,
    so the measured lead is 0 or one frame: exactly 40 ms at 25 fps, and just
    under a frame at 23.976, 24, 29.97 and 30 (MP4 edit lists round down). More
    than one frame is a missing picture, not cut rounding. Sound whose logged time
    is not negative was always accepted and is not judged here. The compiler
    applies the same limit in sourceMappingProblem.
    """
    return logged_audio < 0 and logged_video - logged_audio > 1 / rate


def sound_ends_too_early(
    picture_end: Fraction, sound_end: Fraction, rate: Fraction
) -> bool:
    """Whether a cut's pictures outlast its sound by more than one source frame.

    Research keeps sound for the exact saved length and every picture that begins
    inside it, so the last picture overhangs by ceil(D) - D frames for a cut D
    frames long: always less than one frame. The most measured, in 400 cuts at the
    five supported rates including the worst lengths, was 0.999 of a frame (41.6 ms
    at 23.976). Decoded AAC padding can only shorten the gap. A longer one is a file
    that was really cut short.
    """
    return picture_end - sound_end > 1 / rate


def file_hash(path: Path) -> str:
    if path.is_symlink() or not path.is_file():
        raise MediaPreparationError(
            "missing_media", f"regular immutable file required: {path}"
        )
    before = path.stat()
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    after = path.stat()
    if (before.st_ino, before.st_size, before.st_mtime_ns) != (
        after.st_ino,
        after.st_size,
        after.st_mtime_ns,
    ):
        raise MediaPreparationError("changed_media", f"changed while hashing: {path}")
    return "sha256:" + digest.hexdigest()


def _assert_under(path: Path, roots: tuple[Path, ...]) -> Path:
    resolved = path.resolve()
    if not any(resolved.is_relative_to(root.resolve()) for root in roots):
        raise MediaPreparationError("unauthorized_path", str(path))
    # Refuse symlinks on source and managed path components, even inside the root.
    if any(part.is_symlink() for part in (path, *path.parents)):
        raise MediaPreparationError(
            "unauthorized_path", "symbolic links are not authorized"
        )
    return resolved


def _fsync_directory(path: Path) -> None:
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _write_record(path: Path, record: Json) -> None:
    with path.open("xb") as stream:
        stream.write(canonical_json_bytes(record))
        stream.flush()
        os.fsync(stream.fileno())


def require_qualification(
    tool_hash: str, *, profile_hash: str, policy_hash: str
) -> None:
    record = (
        Path(__file__).resolve().parents[2]
        / "docs/verification/issue-174/qualified-tools.json"
    )
    try:
        qualified = json.loads(record.read_bytes())["qualifiedTools"]
        proof = record.with_name("qualification.json")
        proof_hash = file_hash(proof)
        if not any(
            entry["toolHash"] == tool_hash
            and entry["profileHash"] == profile_hash
            and entry["policyHash"] == policy_hash
            and entry["qualificationRecordHash"] == proof_hash
            for entry in qualified
        ):
            raise ValueError("unqualified build")
    except (OSError, KeyError, TypeError, ValueError) as error:
        raise MediaPreparationError(
            "unqualified_tools", "run and retain the installed-build qualification"
        ) from error
