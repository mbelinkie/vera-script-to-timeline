"""Trusted, byte-exact inputs for a frozen #507 build submission.

Transport-supplied source pins are claims, not paths or accepted media records.
The caller must inject an authority backed by accepted source records and
explicit compiler-dependencies/v2 authoring metadata. Nothing is synthesized.
"""

from __future__ import annotations

import hashlib
import json
import os
import stat
import tempfile
from collections.abc import Mapping
from contextlib import suppress
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, Protocol

import jsonschema  # type: ignore[import-untyped]
from referencing import Registry, Resource

from .local_media_import import IMAGE_SUFFIXES
from .v2_package import _compiler_hash

_SOURCE_LIMIT = 8 * 1024**3
_CHUNK = 1024 * 1024
DEFAULT_IMAGE_BACKGROUND = {"mode": "black"}
DEFAULT_PRESENTER_FRAMING = {
    "wide": {"zoomPercent": 100, "centerX": 0.5, "centerY": 0.5},
    "tight": {"zoomPercent": 240, "centerX": 0.48, "centerY": 0.27},
}


class FrozenInputRefusal(RuntimeError):
    """Never expose the media locator or private metadata in transport errors."""


DEFAULT_VIDEO_FORMAT = {
    "frameRate": "23.976",
    "resolution": "1920x1080",
    "audioSampleRateHz": 48000,
}
_VIDEO_RATES = {
    "23.976": (24000, 1001),
    "25": (25, 1),
    "29.97": (30000, 1001),
    "30": (30, 1),
}
_VIDEO_SIZES = {"1920x1080": (1920, 1080), "3840x2160": (3840, 2160)}
_QUALIFICATION_RECORD = (
    Path(__file__).resolve().parents[2]
    / "docs/verification/video-formats/qualified-formats.json"
)


def _format_key(fmt: object) -> tuple[str, str, int]:
    if not isinstance(fmt, dict) or set(fmt) != {
        "frameRate",
        "resolution",
        "audioSampleRateHz",
    }:
        raise FrozenInputRefusal("invalid frozen video format")
    rate, size, hz = fmt["frameRate"], fmt["resolution"], fmt["audioSampleRateHz"]
    if (
        not isinstance(rate, str)
        or rate not in _VIDEO_RATES
        or not isinstance(size, str)
        or size not in _VIDEO_SIZES
        or type(hz) is not int
        or hz != 48000
    ):
        raise FrozenInputRefusal("invalid frozen video format")
    return rate, size, hz


def video_format_timeline(fmt: object) -> dict[str, Any]:
    rate, size, hz = _format_key(fmt)
    numerator, denominator = _VIDEO_RATES[rate]
    width, height = _VIDEO_SIZES[size]
    return {
        "frameRate": {"numerator": numerator, "denominator": denominator},
        "width": width,
        "height": height,
        "audioSampleRate": hz,
    }


def _qualified_video_formats() -> set[tuple[str, str, int]]:
    """Reload native evidence at every frozen-input check, including resume."""
    root = Path(__file__).resolve().parents[2]
    try:
        records = json.loads(_QUALIFICATION_RECORD.read_bytes())
        if not isinstance(records, list):
            raise ValueError
        seen: set[tuple[str, str, int]] = set()
        passed: set[tuple[str, str, int]] = set()
        for row in records:
            if not isinstance(row, dict):
                raise ValueError
            key = _format_key(row["format"])
            if key in seen:
                raise ValueError
            seen.add(key)
            status = row["status"]
            if status not in ("passed", "failed"):
                raise ValueError
            if not all(
                isinstance(row.get(k), str) and row[k].strip()
                for k in ("resolveVersion", "recordedAt", "evidence")
            ):
                raise ValueError
            if date.fromisoformat(row["recordedAt"]).isoformat() != row["recordedAt"]:
                raise ValueError
            path = Path(row["evidence"])
            if path.is_absolute() or ".." in path.parts:
                raise ValueError
            resolved = (root / path).resolve()
            if not resolved.is_relative_to(root) or not resolved.is_file():
                raise ValueError
            if status == "passed":
                passed.add(key)
        return passed
    except (OSError, ValueError, TypeError, KeyError, RuntimeError):
        raise FrozenInputRefusal(
            "video format qualification record unavailable"
        ) from None


def _check_frozen_video_format(
    settings: Mapping[str, Any], timeline: Mapping[str, Any]
) -> None:
    fmt = settings.get("videoFormat", DEFAULT_VIDEO_FORMAT)
    want = video_format_timeline(fmt)
    if _format_key(fmt) not in _qualified_video_formats():
        raise FrozenInputRefusal("video format is not qualified for native builds")
    if any(timeline.get(key) != value for key, value in want.items()):
        raise FrozenInputRefusal("compiler metadata differs from frozen video format")


@dataclass(frozen=True)
class AcceptedSourceFile:
    project_id: str
    source_id: str
    revision: str
    sha256: str
    path: Path


class TrustedBuildInputAuthority(Protocol):
    """Server-side accepted store and explicitly qualified authoring adapter.

    Implementations must recheck acceptance and project scope at each lookup;
    the manifest is never the source of an accepted file locator or metadata.
    """

    def accepted_source(
        self, project_id: str, source_id: str, revision: str
    ) -> AcceptedSourceFile | None: ...

    def frozen_dependencies(
        self, project_id: str, job_id: str
    ) -> Mapping[str, Any] | None: ...


def _dependencies_validator() -> jsonschema.Draft202012Validator:
    contracts = Path(__file__).resolve().parents[2] / "contracts"
    schemas = [
        json.loads((contracts / name).read_bytes())
        for name in (
            "script-document-v2.schema.json",
            "compiler-dependencies-v2.schema.json",
        )
    ]
    registry: Registry[Any] = Registry().with_resources(
        (item["$id"], Resource.from_contents(item)) for item in schemas
    )
    return jsonschema.Draft202012Validator(
        schemas[1], registry=registry, format_checker=jsonschema.FormatChecker()
    )


def bound_ordinary_pdf_dependencies(checked: bytes, deliveries: Any) -> bytes:
    """Add only locally prepared, verified PDF deliveries to checked metadata."""
    try:
        bound = {**json.loads(checked), "ordinaryPdfDeliveries": deliveries}
        if not deliveries or (
            next(_dependencies_validator().iter_errors(bound), None) is not None
        ):
            raise FrozenInputRefusal("invalid ordinary PDF delivery")
        return json.dumps(
            bound, sort_keys=True, separators=(",", ":"), allow_nan=False
        ).encode()
    except (OSError, ValueError, TypeError, KeyError, jsonschema.SchemaError):
        raise FrozenInputRefusal("invalid ordinary PDF delivery") from None


def checked_compiler_dependencies(
    raw: Mapping[str, Any] | None,
    manifest: Mapping[str, Any],
    pins: Mapping[str, tuple[str, str]],
) -> bytes:
    """Validate supplied complete v2 metadata, never add missing fields."""
    if raw is None or not isinstance(raw, dict):
        raise FrozenInputRefusal("trusted compiler metadata required")
    try:
        validator = _dependencies_validator()
        if next(validator.iter_errors(raw), None) is not None:
            raise FrozenInputRefusal("invalid compiler-dependencies/v2 metadata")
        doc = json.loads(manifest["documentJson"])
        settings = json.loads(manifest["settingsJson"])
        binding = raw["document"]
        if (
            not isinstance(doc, dict)
            or not isinstance(settings, dict)
            or doc.get("projectId") != manifest["projectId"]
            or settings.get("projectId") != manifest["projectId"]
            or binding["projectId"] != manifest["projectId"]
            or binding["documentId"] != doc.get("id")
            or binding["revision"] != manifest["documentRevision"]
            or doc.get("liveContentHash")
            != _compiler_hash(
                {key: value for key, value in doc.items() if key != "liveContentHash"}
            )
            or binding["contentHash"] != doc.get("liveContentHash")
            or binding["settingsHash"] != manifest["settingsDigest"]
            or raw["authoringDefaults"]["settingsHash"] != manifest["settingsDigest"]
            or raw["build"]["buildId"] != manifest["jobId"]
            or raw["build"]["buildClass"] != manifest["buildClass"]
        ):
            raise FrozenInputRefusal("compiler metadata differs from frozen submission")
        for item in raw["occurrenceResolutions"]:
            source_id = item["mediaReferenceId"]
            if (
                source_id not in pins
                or item["sourceSnapshot"]["contentHash"] != pins[source_id][1]
            ):
                raise FrozenInputRefusal("compiler source identity not accepted")
        if raw["preparedMedia"]:
            raise FrozenInputRefusal("unverified prepared media in frozen metadata")
        if "ordinaryPdfDeliveries" in raw:
            # Only the local PDF step may bind these, after verifying the bytes.
            raise FrozenInputRefusal("unverified PDF pictures in frozen metadata")
        if "youtubePages" in raw:
            raise FrozenInputRefusal("unverified YouTube pages in frozen metadata")
        # The submitted project settings own the opt-in. Compiler metadata
        # may be supplied separately but cannot change that decision.
        defaults = dict(raw["authoringDefaults"])
        if settings.get("hideEncodedBars") is True:
            defaults["hideEncodedBars"] = True
        else:
            defaults.pop("hideEncodedBars", None)
        _check_frozen_video_format(settings, raw["timeline"])
        # Defaults deliberately have no still hash: only a stored profile is
        # bound to one specific image. Raw compiler metadata cannot override
        # the frozen settings, including when those settings are legacy v1.
        defaults["imageBackground"] = settings.get(
            "imageBackground", DEFAULT_IMAGE_BACKGROUND
        )
        defaults["presenterFraming"] = settings.get(
            "framingProfile", DEFAULT_PRESENTER_FRAMING
        )
        projected = {**raw, "authoringDefaults": defaults}
        # The frozen project setting owns Low, not supplied compiler metadata.
        if "rowAudioLowAttenuationDb" in settings:
            projected["rowAudioLowAttenuationDb"] = settings["rowAudioLowAttenuationDb"]
        else:
            projected.pop("rowAudioLowAttenuationDb", None)
        # Only the lease-scoped inventory projection can attest absence.
        projected.pop("missingResolveTransitions", None)
        if "missingResolveTransitions" in manifest:
            projected["missingResolveTransitions"] = manifest[
                "missingResolveTransitions"
            ]
        # Only the submission says which production notes this build has.
        projected.pop("productionNotes", None)
        if manifest.get("productionNotesJson") is not None:
            projected["productionNotes"] = json.loads(manifest["productionNotesJson"])
        if next(validator.iter_errors(projected), None) is not None:
            raise FrozenInputRefusal("invalid frozen compiler defaults")
        return json.dumps(
            projected,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
        ).encode()
    except FrozenInputRefusal:
        raise
    except (OSError, ValueError, TypeError, KeyError, jsonschema.SchemaError):
        raise FrozenInputRefusal("invalid trusted compiler metadata") from None


def _source_descriptor(
    record: AcceptedSourceFile | None,
    project_id: str,
    source_id: str,
    revision: str,
    digest: str,
    roots: tuple[Path, ...],
) -> int:
    if (
        not isinstance(record, AcceptedSourceFile)
        or (record.project_id, record.source_id, record.revision, record.sha256)
        != (project_id, source_id, revision, digest)
        or not isinstance(record.path, Path)
        or not record.path.is_absolute()
        or ".." in record.path.parts
        or not roots
    ):
        raise FrozenInputRefusal("source is not in the accepted versioned store")
    path = record.path
    try:
        for root in roots:
            if not root.is_absolute() or any(
                p.is_symlink() for p in (root, *root.parents)
            ):
                raise FrozenInputRefusal("untrusted accepted source root")
            facts = root.stat()
            if (
                not stat.S_ISDIR(facts.st_mode)
                or facts.st_uid != os.getuid()
                or facts.st_mode & 0o077
            ):
                raise FrozenInputRefusal("accepted source root must be private")
    except OSError:
        raise FrozenInputRefusal("accepted source root unavailable") from None
    if not any(path.is_relative_to(root) for root in roots) or any(
        p.is_symlink() for p in (path, *path.parents)
    ):
        raise FrozenInputRefusal("source outside trusted accepted roots")
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        facts = os.fstat(fd)
        if (
            not stat.S_ISREG(facts.st_mode)
            or facts.st_nlink != 1
            or facts.st_size < 1
            or facts.st_size > _SOURCE_LIMIT
        ):
            os.close(fd)
            raise FrozenInputRefusal("accepted source is not a bounded regular file")
        return fd
    except OSError:
        raise FrozenInputRefusal("accepted source unavailable") from None


def frozen_source_file(
    authority: TrustedBuildInputAuthority,
    project_id: str,
    source_id: str,
    revision: str,
    digest: str,
    roots: tuple[Path, ...],
    destination: Path | None,
    *,
    preserve_image_suffix: bool = False,
) -> Path | None:
    """Recheck accepted record and bytes; optionally create an immutable copy.

    An existing copy is verified, never overwritten. The accepted source is
    opened without following symlinks and hashed from the same descriptor read.
    """
    try:
        record = authority.accepted_source(project_id, source_id, revision)
    except (OSError, ValueError, KeyError):
        raise FrozenInputRefusal("accepted source lookup failed") from None
    fd = _source_descriptor(record, project_id, source_id, revision, digest, roots)
    if (
        preserve_image_suffix
        and destination is not None
        and record is not None
        and record.path.suffix.lower() in IMAGE_SUFFIXES
        and not destination.exists()
    ):
        destination = destination.with_suffix(record.path.suffix.lower())
    output_fd: int | None = None
    staged: Path | None = None
    try:
        if destination is not None:
            if destination.is_symlink():
                raise FrozenInputRefusal("unsafe frozen source destination")
            if not destination.exists():
                # Never expose a partial accepted file at the final locator.
                # A killed process may leave a harmless orphan staging file,
                # but a fresh run can still publish the complete copy.
                output_fd, name = tempfile.mkstemp(
                    prefix=f".{destination.name}-", dir=destination.parent
                )
                staged = Path(name)
        digest_state = hashlib.sha256()
        with os.fdopen(fd, "rb") as source:
            fd = -1
            while part := source.read(_CHUNK):
                digest_state.update(part)
                if output_fd is not None:
                    remaining = memoryview(part)
                    while remaining:
                        remaining = remaining[os.write(output_fd, remaining) :]
        if "sha256:" + digest_state.hexdigest() != digest:
            raise FrozenInputRefusal("accepted source bytes changed")
        if output_fd is not None:
            os.fsync(output_fd)
            os.close(output_fd)
            output_fd = None
            assert staged is not None and destination is not None
            with suppress(FileExistsError):
                os.link(staged, destination, follow_symlinks=False)
            staged.unlink()
            staged = None
        if destination is not None:
            facts = destination.stat(follow_symlinks=False)
            with os.fdopen(
                os.open(destination, os.O_RDONLY | os.O_NOFOLLOW), "rb"
            ) as saved:
                saved_hash = hashlib.file_digest(saved, "sha256").hexdigest()
            if (
                not stat.S_ISREG(facts.st_mode)
                or facts.st_nlink != 1
                or facts.st_mode & 0o777 != 0o600
                or saved_hash != digest[7:]
            ):
                raise FrozenInputRefusal("frozen accepted source copy changed")
        return destination
    finally:
        if fd != -1:
            os.close(fd)
        if output_fd is not None:
            os.close(output_fd)
        if staged is not None:
            staged.unlink(missing_ok=True)
